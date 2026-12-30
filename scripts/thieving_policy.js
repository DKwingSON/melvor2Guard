'use strict';
/**
 * Data-driven Thieving target selection.
 *
 * Inputs:
 *   - scripts/game_data/thieving.json: target level/XP/perception/interval/
 *     stages + the official tooltip bonuses of Thieving toolbelt gear.
 *   - scripts/game_data/thieving_loot.json: each target's common/rare/
 *     completion drop-table items, generated from the game package.
 *   - the current save: Thieving level and the equipped Thieving toolbelt
 *     plus lifetime `ThievingItemGained` loot counts (parsed read-only by
 *     scripts/core.js), so targets with uncollected loot can be preferred.
 *   - optional state.thieving observations/overrides for effects the save does
 *     not yet expose (for example a value read from the in-game Stealth line).
 *
 * The module contains no NPC preference. Candidates are ranked by expected
 * XP/hour: success probability * XP per success / (interval + expected stun).
 */
const fs = require('node:fs');
const path = require('node:path');
const survivalPolicy = require('./survival_policy');

const DATA = path.join(__dirname, 'game_data', 'thieving.json');
const LOOT_DATA = path.join(__dirname, 'game_data', 'thieving_loot.json');
let cache = null;
let lootCache = null;

function data() {
  if (!cache) cache = JSON.parse(fs.readFileSync(DATA, 'utf8'));
  return cache;
}

function reload() {
  cache = null;
  lootCache = null;
  return data();
}

function lootData() {
  if (!lootCache) lootCache = JSON.parse(fs.readFileSync(LOOT_DATA, 'utf8'));
  return lootCache;
}

function lootFor(targetId) {
  const entry = (lootData().targets || {})[targetId];
  return entry && Array.isArray(entry.all) ? entry.all : null;
}

/**
 * Compare a target's drop-table items with the lifetime ThievingItemGained
 * statistic. Without the gained map (offline tests / older saves) the status
 * is unknown, so callers keep the legacy pure-XP ordering.
 */
function lootStatus(targetId, state) {
  const ids = lootFor(targetId);
  if (!ids) return { known: false, complete: null, total: 0, obtained: null, missing: [] };
  const gained = state && state.thieving_item_gained;
  if (!gained || typeof gained !== 'object') {
    return { known: false, complete: null, total: ids.length, obtained: null, missing: [] };
  }
  const missing = ids.filter(id => !(Number(gained[id]) > 0));
  return {
    known: true,
    complete: missing.length === 0,
    total: ids.length,
    obtained: ids.length - missing.length,
    missing,
  };
}

const BONUS_KEYS = [
  'stealth_flat', 'stealth_percent', 'xp_flat', 'xp_percent',
  'interval_percent', 'stun_percent', 'stun_avoid_percent',
  'target_perception_flat', 'target_perception_percent',
];

function emptyBonuses() {
  const out = {};
  for (const key of BONUS_KEYS) out[key] = 0;
  return out;
}

function addBonuses(into, from) {
  for (const key of BONUS_KEYS) {
    const n = Number((from || {})[key]);
    if (Number.isFinite(n)) into[key] += n;
  }
  return into;
}

function toolbeltOf(state) {
  return (((state || {}).toolbelts || {}).Thieving) || {};
}

/**
 * Combine the equipped toolbelt with optional observed bonuses. Fields on
 * state.thieving are additive extras; state.thieving.stealth is an absolute
 * observed Stealth value (and is therefore not recomputed from the level).
 */
function effectiveStats(state) {
  const db = data();
  const target = (state || {}).skills || {};
  const level = Math.trunc(Number((target.Thieving || {}).level) || 1);
  const toolbelt = toolbeltOf(state);
  const bonuses = emptyBonuses();
  const unknownItems = [];
  for (const item of Object.values(toolbelt)) {
    const gear = (db.gear || {})[item];
    if (!gear) {
      unknownItems.push(item);
      continue;
    }
    addBonuses(bonuses, gear.bonuses);
  }
  const observed = (state || {}).thieving || {};
  const extras = emptyBonuses();
  for (const key of BONUS_KEYS) {
    const n = Number(observed[key]);
    if (Number.isFinite(n)) {
      extras[key] = n;
      bonuses[key] += n;
    }
  }
  const observedStealth = Number(observed.stealth);
  const authoritative = Number.isFinite(observedStealth);
  const stealth = authoritative
    ? Math.trunc(observedStealth)
    : Math.floor((level + bonuses.stealth_flat) * (1 + bonuses.stealth_percent / 100));
  return {
    level,
    stealth,
    stealth_source: authoritative ? 'state.thieving.stealth' : 'level+toolbelt',
    bonuses,
    extras,
    toolbelt,
    unknown_items: unknownItems,
  };
}

function requirementStatus(target, state) {
  const unmet = [];
  const unverified = [];
  for (const req of target.requirements || []) {
    if (req.skill && req.level) {
      const lv = Math.trunc(Number((((state || {}).skills || {})[req.skill] || {}).level) || 1);
      if (lv < Number(req.level)) unmet.push(req);
    } else if (String(req.text || '').trim()) {
      unverified.push(req);
    }
  }
  return { unmet, unverified, ok: !unmet.length, verified: !unverified.length };
}

function evaluateTarget(target, stats, state, options = {}) {
  const db = data();
  const b = stats.bonuses;
  const loot = lootStatus(target.id, state);
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const perception = Math.max(0, Math.floor(
    (Number(target.perception) + b.target_perception_flat) *
    (1 + b.target_perception_percent / 100)));
  const intervalMs = Math.max(1, Math.floor(
    Number(target.base_interval_ms) * (1 + clamp(b.interval_percent, -100, 10000) / 100)));
  const stunMs = Math.max(0, Math.floor(
    Number(db.formulas.stun_ms) * (1 + clamp(b.stun_percent, -100, 10000) / 100)));
  const success = Math.min(1, (100 + stats.stealth) / (100 + perception));
  const stunAvoid = clamp(b.stun_avoid_percent, 0, 100) / 100;
  const expectedAttemptMs = intervalMs + (1 - success) * stunMs * (1 - stunAvoid);
  const stages = Math.max(1, Number(target.stages) || 1);
  const xpPerSuccess = ((Number(target.xp) + b.xp_flat) *
    (1 + b.xp_percent / 100)) / stages;
  const xpPerHour = expectedAttemptMs > 0
    ? success * xpPerSuccess * 3600000 / expectedAttemptMs : 0;
  const maxHit = Number.isFinite(Number(target.max_hit)) ? Number(target.max_hit) : null;
  const expectedDamagePerHour = maxHit === null || expectedAttemptMs <= 0 ? null
    : (1 - success) * maxHit * 3600000 / expectedAttemptMs;
  const level = Math.trunc(Number((((state || {}).skills || {}).Thieving || {}).level) || 1);
  const req = requirementStatus(target, state);
  const quest = /quest/i.test(String(target.category || ''));
  const eligible = level >= Number(target.level) && req.ok && req.verified && !quest &&
    Number(target.base_interval_ms) > 0 && Number(target.perception) > 0 && !stats.unknown_items.length;
  const evaluation = {
    id: target.id,
    name: target.name,
    name_zh: target.name_zh || null,
    category: target.category || null,
    level_required: Number(target.level),
    xp: Number(target.xp),
    xp_per_success: xpPerSuccess,
    base_interval_ms: Number(target.base_interval_ms),
    interval_ms: intervalMs,
    stun_ms: stunMs,
    expected_attempt_ms: expectedAttemptMs,
    stages,
    base_perception: Number(target.perception),
    perception,
    success_chance: success,
    failure_chance: 1 - success,
    xp_per_hour: xpPerHour,
    max_hit: maxHit,
    expected_damage_per_hour: expectedDamagePerHour,
    eligible,
    reason: eligible ? null
      : (level < Number(target.level) ? `requires level ${target.level}`
        : (!req.ok ? 'unmet requirement'
          : (!req.verified ? 'requirement cannot be verified from save'
            : (quest ? 'quest action' : (stats.unknown_items.length ? 'unknown toolbelt item' : 'invalid target data'))))),
    requirements_met: req.ok,
    requirements_verified: req.verified,
    unmet_requirements: req.unmet,
    unverified_requirements: req.unverified,
    loot_known: loot.known,
    loot_complete: loot.complete,
    loot_total: loot.total,
    loot_obtained: loot.obtained,
    missing_loot: loot.missing,
    ui_calibrated: options.calibrated ? options.calibrated.has(target.id) : undefined,
  };
  evaluation.survival = survivalPolicy.thievingVerdict(state, evaluation);
  evaluation.food_per_hour = evaluation.survival.food_per_hour;
  return evaluation;
}

function rankTargets(state, options = {}) {
  const stats = effectiveStats(state);
  return Object.values(data().targets || {})
    .map(target => evaluateTarget(target, stats, state, options))
    .sort((a, b) => (Number(b.eligible) - Number(a.eligible)) ||
      (b.xp_per_hour - a.xp_per_hour) || String(a.id).localeCompare(String(b.id)));
}

/** Best eligible candidate; ties prefer lower expected damage when official data supplies it. */
function pickBest(evaluations) {
  const eligible = (evaluations || []).filter(e => e.eligible);
  if (!eligible.length) return null;
  const top = Math.max(...eligible.map(e => e.xp_per_hour));
  const close = eligible.filter(e => e.xp_per_hour >= top * 0.99);
  const damageKnown = close.length > 0 && close.every(e =>
    Number.isFinite(e.expected_damage_per_hour));
  return close.slice().sort((a, b) => {
    if (damageKnown) {
      const d = a.expected_damage_per_hour - b.expected_damage_per_hour;
      if (Math.abs(d) > 1e-9) return d;
    }
    return (b.xp_per_hour - a.xp_per_hour) ||
      (b.success_chance - a.success_chance) ||
      String(a.id).localeCompare(String(b.id));
  })[0];
}

/**
 * Training choice: among eligible candidates, prefer targets whose loot is
 * not yet complete, then use pickBest's expected-XP/hour ordering. If no
 * candidate has known incomplete loot, fall back to the normal best target.
 */
function pickTrainingTarget(evaluations) {
  const eligible = (evaluations || []).filter(e => e.eligible);
  const survivable = eligible.filter(e => e.survival && e.survival.safe === true);
  const incomplete = survivable.filter(e => e.loot_known === true && e.loot_complete === false);
  return pickBest(incomplete.length ? incomplete : survivable);
}

/**
 * Human-readable reason when no eligible calibrated target passes the
 * survival gate. Returns null when a safe target exists (or when the generic
 * level/calibration path should report the failure instead).
 */
function unavailableMessage(state, calibrated) {
  const rows = rankTargets(state, { calibrated })
    .filter(row => row.ui_calibrated);
  const eligible = rows.filter(row => row.eligible);
  if (!eligible.length) return null;
  if (eligible.some(row => row.survival && row.survival.safe)) return null;
  const sorted = eligible.slice().sort((a, b) => b.xp_per_hour - a.xp_per_hour);
  const first = sorted[0].survival || {};
  const details = sorted.slice(0, 4).map(row => {
    const v = row.survival || {};
    const why = (v.reasons || []).map(r => survivalPolicy.describeReason(r, v)).join('；');
    return `${row.name}（最大伤害 ${(v.max_hit ?? row.max_hit) ?? '?'}，${why || '未知'}）`;
  }).join('；');
  return `盗窃生存门槛：没有同时满足生存条件的已校准目标（单次最大伤害必须低于自动进食阈值 ` +
    `${first.auto_eat_threshold ?? '?'} HP，并保留至少 ${first.min_food_minutes ?? '?'} 分钟的食物储备）。` +
    `候选：${details}`;
}

module.exports = {
  DATA, LOOT_DATA, BONUS_KEYS, data, lootData, reload, effectiveStats, evaluateTarget,
  rankTargets, pickBest, pickTrainingTarget, unavailableMessage, lootFor, lootStatus,
};

if (require.main === module) {
  const core = require('./core');
  const st = core.readState();
  const stats = effectiveStats(st);
  const best = pickBest(rankTargets(st));
  const training = pickTrainingTarget(rankTargets(st));
  console.log(JSON.stringify({
    generated_at: new Date().toISOString(),
    stats,
    best,
    training_best: training,
    top: rankTargets(st).filter(e => e.eligible).slice(0, 8),
  }, null, 2));
}
