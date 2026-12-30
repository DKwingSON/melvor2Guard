'use strict';
/**
 * Dynamic ammunition supply selection.
 *
 * Candidate ammunition comes from the official simulator (owned + currently
 * calibrated producers, filtered by the official ammo type and requirements).
 * A candidate is eligible as a supply target only when its complete official
 * recipe graph is executable with currently calibrated, level-qualified
 * producers; recipe-less raw leaves may instead be covered by current stock.
 * The chosen target is the feasible candidate with the best official XP/h.
 *
 * No arrow item id is hardcoded here: adding/calibrating a producer for a new
 * arrow tier automatically makes it a candidate.
 */
const fs = require('node:fs');
const path = require('node:path');
const recipeData = require('./recipe_data');

let skillActionsCache = null;
function skillActions() {
  if (!skillActionsCache) {
    skillActionsCache = JSON.parse(
      fs.readFileSync(path.join(__dirname, 'game_data', 'skill_actions.json'), 'utf8'));
  }
  return skillActionsCache;
}

function skillLevel(state, skill) {
  return Number((((state || {}).skills || {})[skill] || {}).level) || 1;
}

function bankStock(state, item) {
  return Math.max(0, Math.trunc(Number((((state || {}).bank || {})[item]) || 0)));
}

function finalArrowRecipe(item, recipes) {
  return (recipes || []).find(r =>
    r && r.output === item && r.skill === 'fletching' && r.category === 'Arrows' &&
    (r.ingredients || []).some(i => i && i.item === 'HeadlessArrows')) || null;
}

function calibratedProducers(uiMap, recipes) {
  const out = new Map();
  for (const [playbook, meta] of Object.entries((uiMap || {}).playbooks || {})) {
    for (const [actionId, entry] of Object.entries((meta && meta.actions) || {})) {
      if (!entry || !entry.item) continue;
      const recipe = finalArrowRecipe(entry.item, recipes);
      if (!recipe) continue;
      const list = out.get(entry.item) || [];
      list.push({ playbook, actionId, entry, recipe });
      out.set(entry.item, list);
    }
  }
  return out;
}

function ruleProducerInfo(state, uiMap, recipes, rule) {
  if (!rule || !rule.playbook) return null;
  const meta = (((uiMap || {}).playbooks || {})[rule.playbook]) || null;
  if (!meta) return null;
  const item = (rule.items || [])[0];
  let found = null;
  for (const [actionId, entry] of Object.entries(meta.actions || {})) {
    if (!entry || entry.item !== item) continue;
    if (!found) found = { actionId, entry };
    if (Array.isArray(rule.action_match) && Array.isArray(entry.match) &&
        JSON.stringify(entry.match) === JSON.stringify(rule.action_match)) {
      found = { actionId, entry };
      break;
    }
  }
  if (!found) return null;
  const skill = meta.skill;
  const official = (((skillActions().skills || {})[skill] || {}).actions || [])
    .find(a => a.id === found.actionId);
  let level = official ? Number(official.level) || 1 : 1;
  if (!official) {
    const rec = (recipes || []).find(r => r.output === item &&
      (r.id === found.actionId || r.skill === String(skill || '').toLowerCase()));
    level = rec ? Number(rec.level) || 1 : 1;
  }
  return {
    skill, actionId: found.actionId, level,
    levelOk: skillLevel(state, skill) >= level,
    match: Array.isArray(found.entry.match) ? found.entry.match.slice() : [item],
  };
}

/**
 * Expand one candidate's official recipe graph and check whether every
 * recipe-bearing node has a calibrated, level-qualified producer. A raw leaf
 * without a producer is only allowed while its bank stock covers its floor.
 */
function feasibleGraph(state, uiMap, recipes, item, min) {
  let graph;
  try {
    graph = recipeData.expandSupplyRules([{
      id: '__ammo_candidate', items: [item], min, kind: 'item',
    }], recipes, uiMap);
  } catch (e) {
    return { ok: false, missing: ['graph_error:' + (e.message || e)], producer: null };
  }
  let rootInfo = null;
  for (const r of graph) {
    const ruleItem = (r.items || [])[0] || r.id;
    const hasRecipe = Boolean(r.recipe_id && r.recipe_skill);
    const info = ruleProducerInfo(state, uiMap, recipes, r);
    if (info && info.levelOk) {
      if (r.id === '__ammo_candidate') rootInfo = info;
      continue;
    }
    if (hasRecipe) {
      return { ok: false, missing: [`${ruleItem}:producer`], producer: null };
    }
    if (bankStock(state, ruleItem) < Math.max(1, Math.trunc(Number(r.min) || 1))) {
      return { ok: false, missing: [`${ruleItem}:stock`], producer: null };
    }
  }
  if (!rootInfo) return { ok: false, missing: [`${item}:producer`], producer: null };
  return { ok: true, missing: [], producer: rootInfo };
}

/**
 * Pick the best ammunition whose supply chain can actually be executed now.
 * `uiMap.consumableChoice` is the official simulator output produced for this
 * tick. When it is absent (offline planner tests), calibrated final-arrow
 * producers are still considered using their official production level for
 * ordering.
 */
function selectSupply(state, uiMap, recipes, plans, target = 'Ranged') {
  const plan = (((plans || {}).skills || {})[target]) || {};
  const auto = (plan.supplies || []).find(r =>
    r && r.kind === 'ammo' && r.selection === 'auto');
  if (!auto) return null;
  const min = Math.max(1, Math.trunc(Number(auto.min) || 1));
  const choice = (uiMap || {}).consumableChoice || null;
  const candidates = new Map();
  if (choice && Array.isArray(choice.candidates) && choice.candidates.length) {
    for (const c of choice.candidates) {
      if (!c || !c.item) continue;
      candidates.set(String(c.item), { ...c });
    }
  } else {
    for (const [item, producers] of calibratedProducers(uiMap, recipes)) {
      candidates.set(item, {
        item, name: item, inventory: bankStock(state, item),
        owned: bankStock(state, item) > 0, xp_per_hour: null, ammo_per_hour: null,
        producer_level_hint: Math.max(...producers.map(p => Number(p.recipe.level) || 1)),
      });
    }
  }
  const viable = [];
  const rejected = [];
  for (const c of candidates.values()) {
    const item = String(c.item);
    const graph = feasibleGraph(state, uiMap, recipes, item, min);
    if (!graph.ok) {
      rejected.push({ item, missing: graph.missing });
      continue;
    }
    viable.push({
      item,
      name: c.name || item,
      xp_per_hour: Number.isFinite(Number(c.xp_per_hour)) ? Number(c.xp_per_hour) : null,
      ammo_per_hour: Number.isFinite(Number(c.ammo_per_hour)) ? Number(c.ammo_per_hour) : null,
      stock: Number.isFinite(Number(c.inventory)) ? Number(c.inventory) : bankStock(state, item),
      owned: Boolean(c.owned ?? (Number(c.inventory) > 0)),
      producer_skill: graph.producer.skill,
      producer_level: graph.producer.level,
      producer_action: graph.producer.actionId,
    });
  }
  viable.sort((a, b) =>
    ((b.xp_per_hour ?? -1) - (a.xp_per_hour ?? -1)) ||
    (b.producer_level - a.producer_level) ||
    ((a.ammo_per_hour ?? Number.MAX_SAFE_INTEGER) - (b.ammo_per_hour ?? Number.MAX_SAFE_INTEGER)) ||
    (b.stock - a.stock) ||
    a.item.localeCompare(b.item));
  const best = viable[0] || null;
  return {
    item: best ? best.item : null,
    candidate: best,
    candidates: viable,
    rejected,
    reason: best
      ? (best.xp_per_hour !== null
        ? `按官网模拟 XP/h 自动选择可补给弹药：${viable.slice(0, 5).map(c =>
          `${c.item}(${c.xp_per_hour} XP/h)`).join(' > ')}`
        : `未取得实时模拟结果，按官方生产等级选择可补给弹药：${best.item}（${best.producer_skill} Lv${best.producer_level}）`)
      : '没有可执行的已校准弹药补给路线',
  };
}

module.exports = { selectSupply, feasibleGraph, skillLevel };
