'use strict';
/**
 * Decision logic: goals + current state -> next action. Node.js port of
 * scripts/planner.py. One goal = one primary skill + an explicit target level
 * + a guaranteed fallback task once that level is reached (.runtime/goals.json).
 * Legacy goals without a level / fallback are still read (train the skill, as
 * before) but new goals must be set through
 * `node scripts/runner.js set-goals <Skill> --to <level> --then <fallback>`.
 */
const fs = require('node:fs');
const path = require('node:path');
const recipeData = require('./recipe_data');
const foodPolicy = require('./food_policy');
const skillPlaybooks = require('./skill_playbook_driver');
const weaponTypes = require('./weapon_types');
const survivalPolicy = require('./survival_policy');
const thievingPolicy = require('./thieving_policy');
const supplyPolicy = require('./supply_policy');

const HERE = __dirname;
const SKILL_DIR = path.dirname(HERE);
const DATA_DIR = path.join(SKILL_DIR, 'data');
const STATE_DIR = path.join(SKILL_DIR, '.runtime');
const SKILL_LEVEL_CAP = 99; // melvor2.com meta: levelCap 99 (xpTableMaxLevel 120)

function loadFile(file, def) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    return def;
  }
}

function loadPlans() {
  return loadFile(path.join(DATA_DIR, 'plans.json'), {});
}

function loadUiMap() {
  let base = loadFile(path.join(DATA_DIR, 'ui_map.json'), { playbooks: {} });
  const over = loadFile(path.join(STATE_DIR, 'ui_map.json'), null);
  if (over) {
    const merged = { ...base, ...over };
    merged.playbooks = { ...(base.playbooks || {}), ...(over.playbooks || {}) };
    if (base.loadouts || over.loadouts) {
      merged.loadouts = { ...(base.loadouts || {}), ...(over.loadouts || {}) };
    }
    base = merged;
  }
  return base;
}

function loadGoals() {
  return loadFile(path.join(STATE_DIR, 'goals.json'), null);
}

/** Python-style truthiness for JSON values (empty arrays/objects are falsy there). */
function truthy(v) {
  if (Array.isArray(v)) return v.length > 0;
  if (v && typeof v === 'object') return Object.keys(v).length > 0;
  return Boolean(v);
}

function resolvedSkill(name) {
  try {
    const core = require('./core');
    return core.resolveSkill(name) || name;
  } catch (e) {
    return name;
  }
}

function skillOf(state, skill) {
  const v = ((state.skills || {})[skill]) || {};
  return [v.level, v.xp];
}

function xpTable() {
  try {
    return require('./core').XP_TABLE;
  } catch (e) {
    return [];
  }
}

/** XP progress of a skill node from its start snapshot to target_level. */
function progressInfo(state, skill, targetLevel, startLevel = null, startXp = null) {
  const [lvl, xp] = skillOf(state, skill);
  const info = {
    skill, level: lvl, xp,
    target_level: targetLevel,
    start_level: startLevel !== null && startLevel !== undefined ? startLevel : lvl,
    start_xp: startXp,
    percent: null, done: false,
  };
  if (targetLevel === null || targetLevel === undefined) return info;
  const n = Number(targetLevel);
  if (!Number.isFinite(n)) return info;
  const tl = Math.trunc(n);
  info.target_level = tl;
  if (lvl === null || lvl === undefined || xp === null || xp === undefined) return info;
  if (lvl >= tl) {
    info.percent = 100.0;
    info.done = true;
    return info;
  }
  const table = xpTable();
  if (!table.length || tl >= table.length) return info;
  let sx;
  try {
    const sl = startLevel !== null && startLevel !== undefined ? Math.trunc(Number(startLevel)) : Math.trunc(Number(lvl));
    sx = startXp !== null && startXp !== undefined
      ? Number(startXp)
      : Number(table[Math.max(1, Math.min(sl, table.length - 1))]);
  } catch (e) {
    sx = 0.0;
  }
  const tx = Number(table[tl]);
  info.target_xp = tx;
  if (tx <= sx) {
    info.percent = lvl >= tl ? 100.0 : 0.0;
    return info;
  }
  const pct = Math.max(0.0, Math.min(100.0, (Number(xp) - sx) / (tx - sx) * 100.0));
  info.percent = Math.round(pct * 100) / 100;
  return info;
}

/** Total skill-level progress (official Completion 'Skills' pillar only). */
function saveProgress(state) {
  const skills = state.skills || {};
  let total = 0;
  for (const v of Object.values(skills)) {
    total += Math.trunc(Number((v || {}).level || 0));
  }
  const maxTotal = Object.keys(skills).length * SKILL_LEVEL_CAP;
  return {
    total_level: total,
    max_total_level: maxTotal,
    percent: maxTotal ? Math.round(100.0 * total / maxTotal * 100) / 100 : 0.0,
    note: '仅技能总等级（官方六项完成度中的 Skills 项）',
  };
}

function withRaw(node, raw) {
  Object.defineProperty(node, '_raw', {
    value: raw, enumerable: false, configurable: true, writable: true,
  });
  return node;
}

function monsterKillsOf(state, monster) {
  const n = Number((((state || {}).monster_kills || {})[String(monster || '')]) ?? 0);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
}

function itemCountOf(state, item) {
  const n = Number((((state || {}).bank || {})[item]) ?? 0);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
}

function fallbackNode(fb) {
  if (!fb || typeof fb !== 'object' || Array.isArray(fb)) return null;
  const kind = fb.type;
  if (kind === 'skill') {
    const target = fb.target;
    if (!target || fb.target_level === null || fb.target_level === undefined) return null;
    return withRaw({
      kind: 'skill', target, target_level: fb.target_level,
      start_level: fb.start_level, start_xp: fb.start_xp,
      fallback: fb.fallback, label: fb.label || target,
      from_fallback: true,
    }, fb);
  }
  if (kind === 'kill') {
    if (!fb.monster || fb.count === null || fb.count === undefined) return null;
    const count = Math.trunc(Number(fb.count));
    if (!(count > 0)) return null;
    return withRaw({
      kind: 'kill', target: fb.target || '', monster: fb.monster,
      monster_name: fb.monster_name || fb.monster, count,
      start_count: fb.start_count === null || fb.start_count === undefined
        ? null : Number(fb.start_count),
      fallback: fb.fallback,
      label: fb.label || `击杀 ${fb.monster_name || fb.monster} ×${count}`,
      from_fallback: true,
    }, fb);
  }
  if (kind === 'produce') {
    if (!fb.item || fb.count === null || fb.count === undefined) return null;
    const count = Math.trunc(Number(fb.count));
    if (!(count > 0)) return null;
    return withRaw({
      kind: 'produce', target: fb.target || '', item: fb.item, count,
      start_count: fb.start_count === null || fb.start_count === undefined
        ? null : Number(fb.start_count),
      fallback: fb.fallback,
      label: fb.label || `制作 ${fb.item} ×${count}`,
      from_fallback: true,
    }, fb);
  }
  if (kind === 'playbook' || kind === 'supply') {
    return withRaw({ ...fb, kind, from_fallback: true }, fb);
  }
  return null;
}

/** Root goal stage: legacy skill goal, or a kill / produce quantity goal. */
function rootNodeOf(goals) {
  const g = goals || {};
  const target = g.target || (g.targets || []).find(Boolean) || '';
  if (!target) return null;
  const base = {
    target, fallback: g.fallback, label: g.label || target, from_fallback: false,
  };
  const kind = g.goal_type || 'skill';
  if (kind === 'kill') {
    return withRaw({
      ...base, kind: 'kill', monster: g.monster || '',
      monster_name: g.monster_name || g.monster || '',
      count: g.target_count, start_count: g.start_count,
    }, g);
  }
  if (kind === 'produce') {
    return withRaw({
      ...base, kind: 'produce', item: g.item || '',
      count: g.target_count, start_count: g.start_count,
    }, g);
  }
  return withRaw({
    ...base, kind: 'skill', target_level: g.target_level,
    start_level: g.start_level, start_xp: g.start_xp,
  }, g);
}

/**
 * True when a finite stage is met: skill level reached, or kill / produce
 * count advanced by the required amount from the stage's start snapshot.
 * A quantity stage whose start snapshot is still pending (null) never counts
 * as complete; the runner anchors it on the first tick it becomes active.
 */
function stageReached(state, node) {
  if (!node) return false;
  if (node.kind === 'skill') {
    const [lvl] = skillOf(state, node.target);
    const tl = node.target_level;
    if (tl === null || tl === undefined) return false;
    try {
      return lvl !== null && lvl !== undefined && lvl >= Math.trunc(Number(tl));
    } catch (e) {
      return false;
    }
  }
  if (node.kind === 'kill') {
    if (!node.monster || !(Number(node.count) > 0)) return false;
    if (node.start_count === null || node.start_count === undefined) return false;
    return monsterKillsOf(state, node.monster) - Number(node.start_count) >=
      Math.trunc(Number(node.count));
  }
  if (node.kind === 'produce') {
    if (!node.item || !(Number(node.count) > 0)) return false;
    if (node.start_count === null || node.start_count === undefined) return false;
    return itemCountOf(state, node.item) - Number(node.start_count) >=
      Math.trunc(Number(node.count));
  }
  return false;
}

/**
 * Walk the goal chain to the first stage not yet reached, or to the terminal
 * playbook/supply fallback. Legacy goals (no target_level) stay at their skill
 * node forever. A finite kill/produce stage without a fallback completes the
 * goal (done=true, active=null).
 */
function resolveGoal(state, goals, plans = null) {
  const g = goals || {};
  const target = g.target || (g.targets || []).find(Boolean) || '';
  const out = { root_target: target, active: null, completed: [], chain: [], error: null, done: false };
  const root = rootNodeOf(goals);
  if (!root) {
    out.error = 'no_goal';
    return out;
  }
  let node = root;
  for (let n = 0; n < 32; n++) {
    out.chain.push(node);
    if (node.kind === 'playbook' || node.kind === 'supply') {
      out.active = node;
      return out;
    }
    if (node.kind === 'skill' && (node.target_level === null || node.target_level === undefined)) {
      out.active = node; // legacy goal: train forever
      return out;
    }
    if (!stageReached(state, node)) {
      out.active = node;
      return out;
    }
    out.completed.push(node);
    const fb = node.fallback;
    if (!truthy(fb)) {
      if (node.kind === 'skill') {
        out.error = 'missing_fallback';
        out.failed_after = node;
        return out;
      }
      // Finite kill/produce goal without another fallback: completed, idle.
      out.done = true;
      return out;
    }
    const nxt = fallbackNode(fb);
    if (nxt === null) {
      out.error = 'bad_fallback';
      out.failed_after = node;
      return out;
    }
    node = nxt;
  }
  out.error = 'fallback_loop';
  return out;
}

function supplyLabel(plans, skill, rid) {
  const rules = (((plans || {}).skills || {})[skill] || {}).supplies || [];
  for (const r of rules) {
    if (r.id === rid) return r.label || rid;
  }
  return rid;
}

function describeFallback(fb, plans = null, uiMap = null, depth = 0) {
  if (!fb || typeof fb !== 'object' || Array.isArray(fb)) return '';
  if (depth > 16) return '...';
  const t = fb.type;
  if (t === 'playbook') {
    const name = fb.playbook || '';
    const pb = (((uiMap || {}).playbooks || {})[name]) || {};
    const suffix = fb.item ? `:${fb.item}` : '';
    return `保底任务：${fb.label || pb.label || name}（playbook:${name}${suffix}）`;
  }
  if (t === 'supply') {
    const sk = fb.skill;
    const rid = fb.rule;
    return `保底任务：维持 ${fb.label || supplyLabel(plans, sk, rid)}（supply:${sk}:${rid}）`;
  }
  if (t === 'skill') {
    const sk = fb.target;
    const lv = fb.target_level;
    const label = fb.label || ((((plans || {}).skills || {})[sk] || {}).label) || sk;
    const nxt = describeFallback(fb.fallback, plans, uiMap, depth + 1);
    return `保底目标：${label}（${sk}）lv${lv}${nxt ? ' → ' + nxt : ''}`;
  }
  if (t === 'kill') {
    const label = fb.label || `击杀 ${fb.monster_name || fb.monster} ×${fb.count}`;
    const nxt = describeFallback(fb.fallback, plans, uiMap, depth + 1);
    return `保底目标：${label}${nxt ? ' → ' + nxt : ''}`;
  }
  if (t === 'produce') {
    const label = fb.label || `制作 ${fb.item} ×${fb.count}`;
    const nxt = describeFallback(fb.fallback, plans, uiMap, depth + 1);
    return `保底目标：${label}${nxt ? ' → ' + nxt : ''}`;
  }
  return '';
}

/** JSON-safe description of the currently active goal stage (for status). */
function goalView(state, resolved, plans = null, uiMap = null) {
  if (!resolved || !resolved.chain || !resolved.chain.length) return null;
  const active = resolved.active;
  const completed = resolved.completed || [];
  const view = {
    completed: completed.map(c => {
      if (c.kind === 'kill') {
        return {
          kind: 'kill', target: c.target, monster: c.monster,
          monster_name: c.monster_name || c.monster, count: c.count,
          kills: monsterKillsOf(state, c.monster),
          label: c.label || `击杀 ${c.monster_name || c.monster} ×${c.count}`,
        };
      }
      if (c.kind === 'produce') {
        return {
          kind: 'produce', target: c.target, item: c.item, count: c.count,
          have: itemCountOf(state, c.item),
          label: c.label || `制作 ${c.item} ×${c.count}`,
        };
      }
      return {
        kind: 'skill', target: c.target, target_level: c.target_level,
        label: c.label || c.target,
        level: skillOf(state, c.target)[0],
      };
    }),
  };
  if (resolved.error && resolved.error !== 'no_goal') view.error = resolved.error;
  if (!active) {
    if (resolved.done) {
      view.stage = 'done';
      view.done = true;
    } else {
      view.stage = 'error';
    }
    return view;
  }
  const kind = active.kind;
  const isFallback = Boolean(active.from_fallback);
  if (kind === 'skill') {
    const t = active.target;
    const p = progressInfo(state, t, active.target_level, active.start_level, active.start_xp);
    const label = active.label || ((((plans || {}).skills || {})[t] || {}).label) || t;
    Object.assign(view, {
      stage: 'skill', kind: 'train', target: t, label,
      target_level: p.target_level ?? null, level: p.level ?? null,
      xp: p.xp ?? null, start_level: p.start_level ?? null,
      start_xp: p.start_xp ?? null, target_xp: p.target_xp ?? null,
      percent: p.percent ?? null, done: p.done || false,
      is_fallback: isFallback,
      fallback: describeFallback(active.fallback, plans, uiMap),
    });
  } else if (kind === 'supply') {
    const sk = active.skill;
    const rid = active.rule;
    Object.assign(view, {
      stage: 'supply', kind: 'supply', target: sk, rule: rid,
      label: active.label || supplyLabel(plans, sk, rid),
      is_fallback: isFallback,
    });
  } else if (kind === 'playbook') {
    const name = active.playbook;
    const pb = (((uiMap || {}).playbooks || {})[name]) || {};
    Object.assign(view, {
      stage: 'playbook', kind: 'playbook', target: '',
      playbook: name,
      label: active.label || pb.label || name,
      is_fallback: isFallback,
    });
  } else if (kind === 'kill') {
    const kills = monsterKillsOf(state, active.monster);
    const need = Math.trunc(Number(active.count) || 0);
    const start = active.start_count === null || active.start_count === undefined
      ? kills : Number(active.start_count);
    const progress = Math.max(0, kills - start);
    Object.assign(view, {
      stage: 'kill', kind: 'kill', target: active.target,
      monster: active.monster, monster_name: active.monster_name || active.monster,
      label: active.label || `击杀 ${active.monster_name || active.monster} ×${need}`,
      count: need, start_count: start, kills, progress,
      percent: need > 0 ? Math.min(100.0, Math.round(progress * 10000.0 / need) / 100) : 0,
      done: progress >= need, is_fallback: isFallback,
      fallback: describeFallback(active.fallback, plans, uiMap),
    });
  } else if (kind === 'produce') {
    const have = itemCountOf(state, active.item);
    const need = Math.trunc(Number(active.count) || 0);
    const start = active.start_count === null || active.start_count === undefined
      ? have : Number(active.start_count);
    const progress = Math.max(0, have - start);
    Object.assign(view, {
      stage: 'produce', kind: 'produce', target: active.target, item: active.item,
      label: active.label || `制作 ${active.item} ×${need}`,
      count: need, start_count: start, have, progress,
      percent: need > 0 ? Math.min(100.0, Math.round(progress * 10000.0 / need) / 100) : 0,
      done: progress >= need, is_fallback: isFallback,
      fallback: describeFallback(active.fallback, plans, uiMap),
    });
  }
  return view;
}

function activeSkillTarget(state, goals, plans = null) {
  const node = (resolveGoal(state, goals, plans) || {}).active || {};
  if (node.kind === 'skill' || node.kind === 'kill' || node.kind === 'produce') {
    return node.target || '';
  }
  if (node.kind === 'supply') return node.skill || '';
  return '';
}

/**
 * Combat injection request for the active stage: its skill plus, for a
 * kill-count stage, the single monster the official simulator may evaluate.
 */
function activeInjectOptions(state, goals, plans = null) {
  const node = (resolveGoal(state, goals, plans) || {}).active || {};
  let target = '';
  if (node.kind === 'skill' || node.kind === 'kill' || node.kind === 'produce') {
    target = node.target || '';
  } else if (node.kind === 'supply') {
    target = node.skill || '';
  } else if (node.kind === 'playbook') {
    const name = node.playbook || '';
    if (name === 'ranged' || (name.startsWith('train_') && name.endsWith('_auto'))) {
      target = 'Ranged';
    } else {
      for (const [sk, plan] of Object.entries((plans || {}).skills || {})) {
        if (plan && plan.train && plan.train.playbook === name) { target = sk; break; }
      }
    }
  }
  const monsterIds = node.kind === 'kill' && node.monster ? [node.monster] : [];
  return { target, monster_ids: monsterIds };
}

function activeInjectTarget(state, goals, plans = null) {
  return activeInjectOptions(state, goals, plans).target;
}

/**
 * Persist the start snapshot of an active kill/produce stage on first use.
 * Intermediate quantity stages store start_count:null when the goal is set,
 * so pre-stage progress (e.g. items made while training the previous skill)
 * is not counted. Mutates `goals` in place; returns true when it changed.
 */
function anchorGoalSnapshots(goals, state, plans = null) {
  if (!goals || typeof goals !== 'object') return false;
  const resolved = resolveGoal(state, goals, plans);
  const active = resolved.active;
  if (!active || (active.kind !== 'kill' && active.kind !== 'produce')) return false;
  if (active.start_count !== null && active.start_count !== undefined) return false;
  const raw = active._raw;
  if (!raw || typeof raw !== 'object') return false;
  raw.start_count = active.kind === 'kill'
    ? monsterKillsOf(state, active.monster)
    : itemCountOf(state, active.item);
  return true;
}

function parsePositiveCount(text, label, spec) {
  if (!/^\s*\d+\s*$/.test(String(text ?? ''))) {
    return [null, `${label}不是正整数：${spec}`];
  }
  const n = parseInt(text, 10);
  if (!Number.isSafeInteger(n) || n < 1 || n > 1000000000) {
    return [null, `${label}必须是 1..1000000000 的整数：${spec}`];
  }
  return [n, null];
}

/** Parse one stage spec (no existence validation yet). */
function parseStageSpec(s) {
  if (s.startsWith('playbook:')) {
    const parts = s.slice('playbook:'.length).split(':');
    const name = (parts[0] || '').trim();
    const item = parts.slice(1).join(':').trim() || null;
    if (!name) return [null, `保底 playbook 名字为空：${s}`];
    const node = { type: 'playbook', playbook: name };
    if (item) node.item = item;
    return [node, null];
  }
  if (s.startsWith('supply:')) {
    const parts = s.split(':');
    if (parts.length !== 3 || !parts[1].trim() || !parts[2].trim()) {
      return [null, `保底 supply 格式应为 supply:<Skill>:<rule>：${s}`];
    }
    return [{ type: 'supply', skill: parts[1].trim(), rule: parts[2].trim() }, null];
  }
  if (s.startsWith('skill:')) {
    const parts = s.split(':');
    if (parts.length !== 3 || !parts[1].trim()) {
      return [null, `保底技能格式应为 skill:<Skill>:<level>：${s}`];
    }
    if (!/^\s*[+-]?\d+\s*$/.test(parts[2])) {
      return [null, `保底技能等级不是整数：${s}`];
    }
    const lv = parseInt(parts[2], 10);
    if (lv < 2 || lv > SKILL_LEVEL_CAP) {
      return [null, `保底技能目标等级必须在 2..${SKILL_LEVEL_CAP}：${s}`];
    }
    return [{ type: 'skill', target: parts[1].trim(), target_level: lv }, null];
  }
  if (s.startsWith('kill:')) {
    const parts = s.split(':').map(x => x.trim());
    let target = null;
    let monster = null;
    let countText = null;
    if (parts.length === 3) {
      monster = parts[1];
      countText = parts[2];
    } else if (parts.length === 4) {
      target = parts[1];
      monster = parts[2];
      countText = parts[3];
    } else {
      return [null, `保底 kill 格式应为 kill:<Monster>:<count> 或 ` +
        `kill:<Skill>:<Monster>:<count>：${s}`];
    }
    if (!monster) return [null, `保底 kill 缺少怪物名：${s}`];
    if (target !== null && !target) return [null, `保底 kill 缺少技能名：${s}`];
    const [count, err] = parsePositiveCount(countText, '击杀数量', s);
    if (err) return [null, err];
    const node = { type: 'kill', monster, count };
    if (target) node.target = target;
    return [node, null];
  }
  if (s.startsWith('produce:')) {
    const parts = s.split(':').map(x => x.trim());
    let target = null;
    let item = null;
    let countText = null;
    if (parts.length === 3) {
      item = parts[1];
      countText = parts[2];
    } else if (parts.length === 4) {
      target = parts[1];
      item = parts[2];
      countText = parts[3];
    } else {
      return [null, `保底 produce 格式应为 produce:<Skill>:<item>:<count> 或 ` +
        `produce:<item>:<count>：${s}`];
    }
    if (!item) return [null, `保底 produce 缺少物品 ID：${s}`];
    if (target !== null && !target) return [null, `保底 produce 缺少技能名：${s}`];
    const [count, err] = parsePositiveCount(countText, '制作数量', s);
    if (err) return [null, err];
    const node = { type: 'produce', item, count };
    if (target) node.target = target;
    return [node, null];
  }
  return [null, `无法解析 --then 参数：${s}（格式：playbook:<name> / supply:<Skill>:<rule> / ` +
    `skill:<Skill>:<level> / kill:<Monster>:<count> / kill:<Skill>:<Monster>:<count> / ` +
    `produce:<Skill>:<item>:<count> / produce:<item>:<count>）`];
}

/** Parse --then values into fallback node specs (no validation yet). */
function parseThenSpecs(specs) {
  const nodes = [];
  for (const raw of (specs || [])) {
    const s = String(raw || '').trim();
    if (!s) continue;
    const [node, err] = parseStageSpec(s);
    if (err) return [null, err];
    nodes.push(node);
  }
  if (!nodes.length) return [null, '没有保底任务：--then 至少给出一个保底任务'];
  if (nodes[nodes.length - 1].type === 'skill') {
    return [null, '保底链的最后一环必须是可执行任务（playbook:... / supply:...）' +
      '或有限数量目标（kill:... / produce:...），不能只写另一个练级目标'];
  }
  for (const n of nodes.slice(0, -1)) {
    if (n.type === 'playbook' || n.type === 'supply') {
      return [null, `保底链中 playbook/supply 任务必须是最后一环，` +
        `不能在其后继续追加 --then（${n.type}）`];
    }
  }
  return [nodes, null];
}

function defaultKillSkill(state) {
  const weapon = String(((((state || {}).equipment || {}).Equipment || {}).Weapon) || '');
  if (weaponTypes.isMagicWeapon(weapon)) return 'Magic';
  if (weaponTypes.isRangedWeapon(weapon)) return 'Ranged';
  if (weaponTypes.isMeleeWeapon(weapon)) return 'Attack';
  return 'Ranged';
}

/** First calibrated non-combat skill whose playbook can produce `item`. */
function findProduceSkillByItem(item, plans, uiMap) {
  const pbs = (uiMap || {}).playbooks || {};
  for (const [skill, plan] of Object.entries((plans || {}).skills || {})) {
    const pbName = plan && plan.train && plan.train.playbook;
    const pb = pbName ? pbs[pbName] : null;
    if (!pb || !pb.actions || pb.handler === 'combat') continue;
    if (skillPlaybooks.findEntryByItem(pb, item)) return skill;
  }
  return null;
}

/** Validate stage specs and build the nested fallback node. */
function buildFallback(specs, state, plans, uiMap, options = {}) {
  const [nodes, err] = parseThenSpecs(specs);
  if (err) return [null, err];
  const pbs = (uiMap || {}).playbooks || {};
  const sk = (plans || {}).skills || {};
  for (const n of nodes) {
    if (n.type === 'playbook') {
      if (!(n.playbook in pbs)) return [null, `保底 playbook 不存在：${n.playbook}`];
      const pb = pbs[n.playbook] || {};
      if (n.item) {
        const found = skillPlaybooks.findEntryByItem(pb, n.item);
        if (!found) return [null, `保底 playbook ${n.playbook} 没有已校准的目标：${n.item}`];
        n.label = `${pb.label || n.playbook}·${(found[1] || {}).label || n.item}`;
      } else {
        n.label = pb.label || n.playbook;
      }
    } else if (n.type === 'supply') {
      const skill = resolvedSkill(n.skill);
      n.skill = skill;
      const rules = ((sk[skill] || {}).supplies) || [];
      const rule = rules.find(r => r.id === n.rule) || null;
      if (rule === null) return [null, `技能 ${skill} 没有名为 ${n.rule} 的补给规则`];
      n.label = rule.label || rule.id;
    } else if (n.type === 'skill') {
      const target = resolvedSkill(n.target);
      n.target = target;
      const plan = sk[target];
      if (!plan) return [null, `保底技能 ${target} 没有方案（data/plans.json）`];
      const tr = plan.train || {};
      if (!tr.playbook || !(tr.playbook in pbs)) {
        return [null, `保底技能 ${target} 没有可执行的训练 playbook`];
      }
      const [lvl, xp] = skillOf(state, target);
      n.label = plan.label || target;
      n.start_level = lvl ?? null;
      n.start_xp = xp ?? null;
    } else if (n.type === 'kill') {
      const gameData = require('./game_data_driver');
      let target = n.target ? resolvedSkill(n.target) : defaultKillSkill(state);
      if (!target) return [null, `无法识别的击杀技能：${n.target}`];
      const plan = sk[target];
      if (!plan) return [null, `击杀目标技能 ${target} 没有方案（data/plans.json）`];
      const tr = plan.train || {};
      const pb = tr.playbook ? pbs[tr.playbook] : null;
      const combatOk = pb && pb.handler === 'combat' && pb._dynamic === true &&
        !pb.train_fixed && (pb.skill === target || pb.recommend_skill === target);
      if (!combatOk) {
        return [null, `击杀目标需要 ${target} 有已校准的动态战斗 playbook` +
          '（不能是固定目标、任务怪或非战斗 playbook）'];
      }
      const mon = gameData.resolveMonster(n.monster);
      if (!mon) return [null, `官网怪物数据里没有：${n.monster}`];
      if (!mon.monster_zh) {
        return [null, `怪物 ${mon.monster_id} 缺少中文界面标签，无法在战斗选择器定位`];
      }
      n.target = target;
      n.monster = mon.monster_id;
      n.monster_name = mon.monster_name;
      n.label = `击杀 ${mon.monster_zh}（${mon.monster_name}）×${n.count}`;
      n.start_count = options.root ? monsterKillsOf(state, n.monster) : null;
    } else if (n.type === 'produce') {
      let target = n.target ? resolvedSkill(n.target) : null;
      if (!target) {
        target = findProduceSkillByItem(n.item, plans, uiMap);
        if (!target) {
          return [null, `找不到产出 ${n.item} 的已校准非战斗生产技能` +
            '（战斗掉落请改用 kill 目标）；也可显式写成 produce:<Skill>:<item>:<count>'];
        }
      }
      const plan = sk[target];
      if (!plan) return [null, `制作目标技能 ${target} 没有方案（data/plans.json）`];
      const tr = plan.train || {};
      const pb = tr.playbook ? pbs[tr.playbook] : null;
      if (!pb || !pb.actions) {
        return [null, `技能 ${target} 没有可执行的已校准生产 playbook`];
      }
      if (pb.handler === 'combat') {
        return [null, `制作目标只支持非战斗生产 playbook；${target} 通过战斗产出，` +
          '请改用 kill 或技能等级目标'];
      }
      const found = skillPlaybooks.findEntryByItem(pb, n.item);
      if (!found) return [null, `技能 ${target} 没有已校准的产出动作：${n.item}`];
      n.target = target;
      n.label = `制作 ${n.item} ×${n.count}（${target}）`;
      n.start_count = options.root ? itemCountOf(state, n.item) : null;
    }
  }
  let fb = nodes[nodes.length - 1];
  for (let i = nodes.length - 2; i >= 0; i--) {
    nodes[i].fallback = fb;
    fb = nodes[i];
  }
  return [fb, null];
}

function matchesAction(action, words) {
  const a = String(action || '').toLowerCase();
  return (words || []).some(w => w && a.includes(String(w).toLowerCase()));
}

/** Find a completed goal node whose training action is still running. */
function completedTrainHit(state, plans, completed, entity, action) {
  const sk = (plans || {}).skills || {};
  for (const c of completed || []) {
    if (!c || !['skill', 'kill', 'produce'].includes(c.kind)) continue;
    const tr = ((sk[c.target] || {}).train) || {};
    const names = new Set([...(tr.actions || []), c.target || '']);
    if (names.has(entity) || names.has(action) || matchesAction(action, tr.actions || [])) {
      return [c, tr];
    }
  }
  return [null, null];
}

/**
 * A future goal stage should never run while the current skill stage is still
 * unfinished. If a stale/incorrect completion caused the guard to enter such a
 * fallback, identify it so the next tick can stop it and restore the target.
 */
function staleFallbackHit(resolved, pbs, entity, action) {
  const active = resolved && resolved.active;
  const chain = (resolved && resolved.chain) || [];
  if (!active || !['skill', 'kill', 'produce'].includes(active.kind)) return null;
  const idx = chain.indexOf(active);
  if (idx < 0) return null;
  const future = chain.slice(idx + 1);
  // resolveGoal() stops walking once it reaches the current stage, so future
  // stages for an unfinished skill still live in active.fallback. Collect both
  // forms without treating the current skill itself as a fallback.
  const stack = [...future];
  if (active.fallback) stack.push(active.fallback);
  while (stack.length) {
    const raw = stack.pop();
    if (!raw || typeof raw !== 'object') continue;
    if (['skill', 'kill', 'produce'].includes(raw.type) && raw.fallback) {
      stack.push(raw.fallback);
      continue;
    }
    if (raw.type === 'playbook' || raw.kind === 'playbook') {
      const node = raw.kind === 'playbook' ? raw : { ...raw, kind: 'playbook' };
      const pb = (pbs || {})[node.playbook];
      if (!pb || !pb.stop) continue;
      const [em, am] = skillPlaybooks.matchFor({ playbooks: pbs }, node.playbook, node);
      const byAction = action && matchesAction(action, am);
      const byEntity = !node.item && !node.action_id && entity &&
        (em || []).includes(entity);
      if (byAction || byEntity) return node;
    }
  }
  return null;
}

function stockOf(state, items, includeEquipment = false) {
  let total = 0;
  const bank = state.bank || {};
  for (const it of items || []) total += bank[it] || 0;
  if (includeEquipment) {
    const eq = state.equipment || {};
    const active = eq.Equipment || {};
    const counts = ((state.equipment_counts || {}).Equipment) || {};
    for (const it of items || []) {
      let found = false;
      for (const [slot, v] of Object.entries(active)) {
        if (v === it) {
          total += Math.max(1, Math.trunc(Number(counts[slot] || 1)));
          found = true;
        }
      }
      if (found) continue;
      for (const [name, g] of Object.entries(eq)) {
        if (name !== 'Equipment' && Object.values(g || {}).includes(it)) {
          total += 1;
          break;
        }
      }
    }
  }
  return total;
}

function selectedFoodFor(state, skill) {
  const food = (state || {}).food || {};
  return (skill && food.skills && food.skills[skill]) || food.default || '';
}

function actionMatchFor(uiMap, playbook, item) {
  const actions = ((((uiMap || {}).playbooks || {})[playbook] || {}).actions) || {};
  for (const entry of Object.values(actions)) {
    if (entry && entry.item === item) {
      return Array.isArray(entry.match) ? entry.match.slice() : [item];
    }
  }
  return [];
}

/**
 * Resolve the concrete training action the playbook driver will execute.
 * Keeping this in one place lets supply requirements follow the selected
 * action instead of duplicating its recipe/inputs in plans.json.
 */
function selectedTrainingAction(state, train, uiMap) {
  const meta = ((((uiMap || {}).playbooks || {})[train.playbook]) || null);
  if (!meta || !meta.actions) return null;
  let selected = null;
  if (train.action_id && meta.actions[train.action_id]) {
    selected = { key: train.action_id, entry: meta.actions[train.action_id] };
  } else if (train.item) {
    const found = skillPlaybooks.findEntryByItem(meta, train.item);
    if (found) selected = { key: found[0], entry: found[1] };
  } else {
    selected = skillPlaybooks.selectTrainAction(meta, state);
  }
  return selected ? { meta, ...selected } : null;
}

/**
 * Derive the direct consumables of the data-selected training recipe from the
 * official recipe table. The returned rules are ordinary supply seeds; the
 * recursive dependency expander then derives every intermediate material and
 * binds the calibrated producer actions.
 */
function trainingInputRules(state, train, uiMap, recipes) {
  if (!train || !train.playbook) return [];
  const selection = selectedTrainingAction(state, train, uiMap);
  if (!selection) return [];
  const recipe = recipeData.recipeForAction(
    recipes, selection.meta.skill, selection.key, selection.entry && selection.entry.item);
  if (!recipe) return [];
  const batches = Math.max(1, Math.trunc(Number(train.supply_batches) || 60));
  const out = [];
  const seen = new Set();
  for (const ing of recipe.ingredients || []) {
    if (!ing || !ing.item || seen.has(ing.item)) continue;
    seen.add(ing.item);
    const quantity = Math.max(1, Math.trunc(Number(ing.quantity) || 1));
    out.push({
      id: recipeData.snakeId(ing.item),
      label: `${ing.item}（训练耗材自动推导）`,
      items: [ing.item],
      min: quantity * batches,
      kind: 'item',
      derived: true,
      note: `由 ${selection.meta.skill} 当前训练动作 ${recipe.id} 的官网配方自动推导`,
    });
  }
  return out;
}

/**
 * Evaluate a food rule. With selection:"auto", the target food is computed
 * from official healing values, current Cooking/Fishing levels, calibrated
 * cooking/fishing actions and available ingredients. Legacy fixed recipes are
 * still accepted as a fallback for old plans and offline unit states.
 */
function evalFoodRule(state, r, cookingRecipes = null, skill = null, uiMap = null, recipes = null) {
  const bank = state.bank || {};
  const slotFood = selectedFoodFor(state, skill);
  const need = Math.trunc(Number(r.min || 0));
  const rawMin = Math.trunc(Number(r.raw_min || 0));
  const auto = r.selection === 'auto' || (!truthy(r.recipes) && Boolean(uiMap));
  const choice = auto && uiMap ? foodPolicy.bestFood(state, uiMap, recipes || []) : null;
  let current = slotFood;
  let raw = null;
  let rec = null;
  let autoSelected = false;
  if (choice && choice.best) {
    current = choice.best.id;
    raw = choice.best.raw;
    rec = {
      cook: choice.best.canCook ? 'cooking' : null,
      fish: choice.best.canFish ? 'fishing' : null,
    };
    autoSelected = true;
  } else {
    const legacy = r.recipes || {};
    rec = current ? (legacy[current] || null) : null;
    const cookRecipe = current ? (cookingRecipes || {})[current] : null;
    raw = ((cookRecipe || {}).ingredients || []).map(ing => ing.item).find(Boolean) || null;
    if (!rec && cookRecipe && uiMap) {
      const fishAction = Object.values((((uiMap.playbooks || {}).fishing || {}).actions) || {})
        .some(entry => entry && entry.item === raw);
      rec = {
        cook: ((uiMap.playbooks || {}).cooking) ? 'cooking' : null,
        fish: fishAction ? 'fishing' : null,
      };
    }
  }
  const info = {
    current,
    slot_food: slotFood,
    auto_selected: autoSelected,
    have: current ? (bank[current] || 0) : 0,
    need,
    raw,
    raw_have: raw ? (bank[raw] || 0) : 0,
    raw_min: rawMin,
    cook_playbook: (rec || {}).cook ?? null,
    fish_playbook: (rec || {}).fish ?? null,
    cook_action_match: choice && choice.best ? choice.best.cookMatch.slice()
      : actionMatchFor(uiMap, 'cooking', current),
    fish_action_match: choice && choice.best
      ? (choice.best.fishMatch || []).slice()
      : actionMatchFor(uiMap, 'fishing', raw),
    computed_action_match: [],
    food_error: null,
  };
  info.computed_action_match = [...new Set([
    ...info.cook_action_match, ...info.fish_action_match,
  ])];
  if (autoSelected) {
    info.food_healing = choice.best.healing;
    info.food_bonuses = choice.best.bonuses;
    info.search_text = choice.best.searchText;
    info.selection_reason = choice.reason;
    info.food_candidates = choice.candidates.slice(0, 6).map(c => ({
      id: c.id, healing: c.healing, stock: c.stock, raw_have: c.rawHave,
      replenishable: c.replenishable,
    }));
  }
  if (!current) {
    info.food_error = '存档里读不到战斗食物槽（Food），无法自动判断食物';
    info.ok = false;
    return info;
  }
  const deficit = info.have < need;
  const rawLow = Boolean(info.fish_playbook) && info.raw_have < rawMin;
  if (!deficit && !rawLow) {
    info.ok = true;
    return info;
  }
  if (!truthy(rec)) {
    info.food_error = `当前战斗食物是 ${current}，但没有可用的已校准烹饪/钓鱼路线`;
    info.ok = false;
    return info;
  }
  if (!raw) {
    info.food_error = `当前战斗食物是 ${current}，但官网数据里找不到它的烹饪配方/原料`;
    info.ok = false;
    return info;
  }
  info.ok = (!deficit) && (!rawLow);
  return info;
}

function ruleMatches(rule, entity, action) {
  if (matchesAction(action, rule.action_match)) return true;
  const em = rule.entity_match || [];
  if (entity && em.includes(entity)) return true;
  return false;
}

function weaponMatchesLoadoutKind(weapon, kind) {
  if (kind === 'magic') return weaponTypes.isMagicWeapon(weapon);
  if (kind === 'melee') return weaponTypes.isMeleeWeapon(weapon);
  if (kind === 'ranged') return weaponTypes.isRangedWeapon(weapon);
  return false;
}

function loadoutRequirement(uiMap, playbookMeta, state) {
  const name = playbookMeta && playbookMeta.loadout;
  if (!name) return null;
  const template = uiMap && uiMap.loadouts ? uiMap.loadouts[name] : null;
  const kind = template && template.weapon_kind ? String(template.weapon_kind) : '';
  if (!template || !Array.isArray(template.steps) || !template.steps.length || !kind) {
    return {
      name,
      error: `训练 ${playbookMeta.label || playbookMeta.skill || name} 需要配装 ${name}，` +
        '但 ui_map.loadouts 缺少完整的切换模板或 weapon_kind',
    };
  }
  const weapon = String(((((state || {}).equipment || {}).Equipment || {}).Weapon) || '');
  return {
    name,
    template,
    kind,
    weapon,
    ok: weaponMatchesLoadoutKind(weapon, kind),
  };
}

/** Recommendation computed by the runner for the active combat skill, if any. */
function combatRecommendationFor(uiMap, target) {
  const map = (uiMap || {}).combatRecommendations || {};
  if (map[target]) return map[target];
  if (target === 'Ranged') return (uiMap || {}).rangedRecommendation || null;
  return null;
}

function decide(state, goals, plans, uiMap = null, preferredMonster = null, recipes = null) {
  uiMap = uiMap || loadUiMap();
  const pbs = uiMap.playbooks || {};
  const g = goals || {};
  recipes = recipes !== null && recipes !== undefined ? recipes : recipeData.loadRecipes();
  const cookingRecipes = recipeData.indexByOutput(recipes, 'cooking');
  const hasPb = name => name !== null && name !== undefined &&
    Object.prototype.hasOwnProperty.call(pbs, name);
  const res = {
    mode: '', target: '', targets: [], supplies: [], pending: null,
    action: null, message: '', blocked: null,
    active: { entity: '', action: '' }, goal: null,
    save_progress: saveProgress(state),
  };
  if (truthy(state.active)) {
    res.active = { entity: state.active.entity || '', action: state.active.action || '' };
  }
  const resolved = resolveGoal(state, g, plans);
  res.goal = goalView(state, resolved, plans, uiMap);
  if (resolved.error === 'no_goal') {
    res.mode = 'no_goals';
    res.message = '未设置目标技能（.runtime/goals.json 缺少 target）';
    return res;
  }
  if (!state.alive) {
    res.mode = 'offline';
    res.message = `游戏未运行或存档超过 75s 未更新（age=${state.age_s}）`;
    return res;
  }
  if (['missing_fallback', 'bad_fallback', 'fallback_loop'].includes(resolved.error)) {
    const node = resolved.failed_after || {};
    const why = resolved.error === 'missing_fallback' ? '缺少保底任务'
      : (resolved.error === 'bad_fallback' ? '保底任务配置无法解析' : '保底任务链过长/存在循环');
    const msg = (node.kind === 'kill' || node.kind === 'produce')
      ? `${node.label || node.target || '?'} 已完成，但${why}；请重新 set-goals 并明确后续阶段`
      : `目标 ${node.target ?? '?'} 已达标（lv${node.target_level ?? '?'}），但${why}；请重新 set-goals 并明确保底任务`;
    res.mode = 'blocked';
    res.blocked = { kind: 'fallback_config', message: msg };
    res.message = msg;
    return res;
  }

  const active = resolved.active || {};
  if (resolved.done) {
    const [cNode, cTr] = completedTrainHit(
      state, plans, resolved.completed || [], res.active.entity, res.active.action);
    if (cNode && res.active.action) {
      const stopPb = cTr.stop_playbook;
      if (stopPb && hasPb(stopPb)) {
        const why = `${cNode.label || cNode.target} 已完成 → 停止当前动作，目标全部完成`;
        res.mode = 'idle_action';
        res.action = { type: 'playbook', playbook: stopPb, intent: 'stop', why };
        res.pending = null;
        res.message = why;
        return res;
      }
    }
    res.mode = 'goal_done';
    res.message = '所有目标阶段已完成' +
      (res.active.action ? `（当前仍在 ${res.active.entity} / ${res.active.action}，未干预）` : '');
    return res;
  }
  if (active.kind === 'playbook') {
    return decidePlaybookFallback(state, goals, active, resolved, plans, pbs, res);
  }

  const activeKind = active.kind || '';
  const supplyOnly = active.kind === 'supply' ? active.rule : null;
  let target = supplyOnly ? active.skill : active.target;
  target = target || '';
  const sk = (plans || {}).skills || {};
  res.target = target;
  res.targets = target ? [target] : [];
  if (!target || !(target in sk)) {
    res.mode = 'blocked';
    res.blocked = {
      kind: 'no_plan', targets: target ? [target] : [],
      message: `plans.json 里没有这些技能的方案：${target}`,
    };
    res.message = res.blocked.message;
    return res;
  }

  // 1) supply rules, top-down
  const rules = [];
  let declaredSupplies = sk[target].supplies || [];
  let ammoSupply = null;
  if (target === 'Ranged' && declaredSupplies.some(r =>
      r && r.kind === 'ammo' && r.selection === 'auto')) {
    ammoSupply = require('./ammo_policy').selectSupply(state, uiMap, recipes, plans, target);
    res.ammo_supply = ammoSupply ? {
      item: ammoSupply.item, reason: ammoSupply.reason,
      candidates: ammoSupply.candidates, rejected: ammoSupply.rejected,
    } : { item: null, reason: '没有可执行的已校准弹药补给路线', candidates: [], rejected: [] };
    if (ammoSupply && ammoSupply.item) {
      declaredSupplies = declaredSupplies.map(r =>
        r && r.kind === 'ammo' && r.selection === 'auto'
          ? { ...r, items: [ammoSupply.item] } : r);
    } else {
      declaredSupplies = declaredSupplies.filter(r =>
        !(r && r.kind === 'ammo' && r.selection === 'auto'));
    }
  }
  const declaredItems = new Set(declaredSupplies.flatMap(recipeData.resolveSupplyItems));
  // A produce stage consumes the ingredients of the chosen item's official
  // recipe, not the current best training recipe. Scale the seed batches by
  // the requested quantity so small orders do not gather 60 batches first.
  let trainCfg = sk[target].train;
  if (activeKind === 'produce') {
    trainCfg = { ...((sk[target] || {}).train || {}), item: active.item, action_id: null };
    const def = Math.max(1, Math.trunc(Number(trainCfg.supply_batches) || 60));
    trainCfg.supply_batches = Math.max(1, Math.min(def,
      Math.max(1, Math.trunc(Number(active.count) || 1))));
  }
  const derivedTrainingInputs = supplyOnly ? [] : trainingInputRules(
    state, trainCfg, uiMap, recipes).filter(r =>
    !(r.items || []).some(item => declaredItems.has(item)));
  const expandedSupplies = recipeData.expandSupplyRules(
    [...declaredSupplies, ...derivedTrainingInputs], recipes, uiMap);
  const supplyCtx = supplyPolicy.consumptionContext(state, uiMap, plans, target, ammoSupply);
  supplyPolicy.applyItemRules(expandedSupplies, uiMap, recipes, supplyCtx);
  for (const r of expandedSupplies) {
    const rule = {
      target, id: r.id, label: r.label ?? r.id,
      items: r.items ?? [], min: Math.trunc(Number(r.min || 0)),
      kind: r.kind || 'item', playbook: r.playbook ?? null,
      action_match: r.action_match ?? [],
      entity_match: r.entity_match ?? [],
      stop_playbook: r.stop_playbook || null,
      stop_when_met: 'stop_when_met' in r ? r.stop_when_met : true,
      combat_min: Math.trunc(Number(r.combat_min || 0)),
      auto: Boolean(r.auto),
      derived: Boolean(r.derived),
      ui_uncalibrated: Boolean(r.ui_uncalibrated),
      recipe_id: r.recipe_id || null,
      recipe_skill: r.recipe_skill || null,
      water_level_error: r.water_level_error || null,
      note: r.note ?? '',
    };
    if (rule.kind === 'food') {
      Object.assign(rule, evalFoodRule(state, r, cookingRecipes, target, uiMap, recipes));
      supplyPolicy.applyFoodRule(rule, uiMap, recipes, supplyCtx);
      if (rule.computed_action_match && rule.computed_action_match.length) {
        rule.action_match = [...rule.computed_action_match];
      }
      rule.cook_stop = r.cook_stop || 'cooking';
      rule.fish_stop = r.fish_stop || 'fishing';
    } else {
      const have = stockOf(state, rule.items, r.include_equipment ?? false);
      rule.have = have;
      const configuredMin = Math.trunc(Number(r.min || 0));
      const effective = Number.isFinite(Number(r.effectiveNeed))
        ? Math.trunc(Number(r.effectiveNeed)) : 0;
      rule.need = (r.auto && effective > 0)
        ? Math.max(1, effective)
        : Math.max(configuredMin, effective);
      rule.ok = have >= rule.need;
      if (r.dynamic_basis) rule.dynamic_basis = r.dynamic_basis;
    }
    rules.push(rule);
  }
  // dedupe by id, keep first occurrence order
  const seen = new Set();
  const uniq = [];
  for (const r of rules) {
    if (seen.has(r.id)) continue;
    seen.add(r.id);
    uniq.push(r);
  }
  const needsByRule = recipeData.deriveSupplyNeeds(uniq, recipes);
  for (const r of uniq) r.needs = needsByRule[r.id] || [];
  res.supplies = [];
  for (const r of uniq) {
    const item = {
      id: r.id, label: r.label, have: r.have,
      need: r.need, ok: r.ok, target: r.target, kind: r.kind,
      needs: [...r.needs],
    };
    if (r.kind === 'food') {
      Object.assign(item, {
        food: r.current ?? null, raw: r.raw ?? null,
        raw_have: r.raw_have ?? 0, raw_min: r.raw_min ?? 0,
        slot_food: r.slot_food ?? null, auto_selected: Boolean(r.auto_selected),
        healing: r.food_healing ?? null,
      });
      if (r.selection_reason) item.selection_reason = r.selection_reason;
      if (r.search_text) item.search_text = r.search_text;
      if (r.food_candidates) item.food_candidates = r.food_candidates;
    }
    if (r.auto || r.ui_uncalibrated) {
      item.auto = Boolean(r.auto);
      if (r.ui_uncalibrated) item.ui_uncalibrated = true;
    }
    if (r.derived) item.derived = true;
    if (r.dynamic_basis) item.dynamic_basis = r.dynamic_basis;
    if (r.water_level_error) item.water_level_error = r.water_level_error;
    res.supplies.push(item);
  }

  const byId = new Map(uniq.map(r => [r.id, r]));
  const closure = (rule) => {
    const ids = new Set();
    const stack = [rule];
    while (stack.length) {
      const r = stack.pop();
      if (ids.has(r.id)) continue;
      ids.add(r.id);
      for (const nid of r.needs || []) {
        const dep = byId.get(nid);
        if (dep) stack.push(dep);
      }
    }
    return ids;
  };

  let activeRules;
  let pendingRule;
  if (supplyOnly) {
    const sel = byId.get(supplyOnly);
    if (!sel) {
      res.mode = 'blocked';
      res.blocked = {
        kind: 'fallback_config',
        message: `保底任务 ${target}/${supplyOnly} 的补给规则不存在`,
      };
      res.message = res.blocked.message;
      return res;
    }
    const activeIds = closure(sel);
    activeRules = uniq.filter(r => activeIds.has(r.id));
    pendingRule = sel.ok ? null : sel;
    Object.assign(res.goal, {
      rule_have: sel.have, rule_need: sel.need,
      rule_ok: sel.ok, rule_kind: sel.kind,
    });
  } else {
    activeRules = uniq;
    // Auto-generated dependency nodes are demand-driven: only pull them in
    // through ensure() when an explicit supply/seed is actually short.
    pendingRule = uniq.find(r => !r.auto && !r.ok) || null;
  }

  // 2) training target (skill stages only; a supply fallback only maintains a rule)
  const trains = [];
  let trainInfo = null;
  let trainReady = false;
  let trainManual = false;
  if (!supplyOnly) {
    const tr = trainCfg;
    if (truthy(tr)) trains.push({ ...tr, target });
    trainInfo = trains.find(t => t.playbook && hasPb(t.playbook)) || null;
    if (trainInfo === null && trains.length) trainInfo = { ...trains[0] };
    trainReady = Boolean(trainInfo && trainInfo.playbook && hasPb(trainInfo.playbook));
    trainManual = Boolean(trainInfo && trainInfo.manual && !trainReady);
    if (trainReady && trainInfo && activeKind === 'produce') {
      // The requested item must be a calibrated action of this skill and the
      // character must already meet the official action level requirement.
      const selection = selectedTrainingAction(state, trainInfo, uiMap);
      if (!selection) {
        trainInfo.unavailable = true;
        trainInfo.unavailableMessage =
          `目标物品 ${active.item} 没有在 ${target} 中校准的产出动作`;
        trainReady = false;
      } else {
        const official = ((skillPlaybooks.skillActions()[selection.meta.skill] || {})
          .actions || []).find(a => a.id === selection.key);
        const lvl = Math.trunc(Number((((state.skills || {})[target] || {}).level) || 1));
        if (official && Number(official.level) > lvl) {
          trainInfo.unavailable = true;
          trainInfo.unavailableMessage =
            `制作 ${active.item} 需要 ${target} Lv${official.level}（当前 Lv${lvl}）`;
          trainReady = false;
        }
      }
    }
    // Pin the data-selected skilling action for this tick so the training
    // request and the derived input requirements describe the same recipe.
    if (activeKind !== 'produce' && trainReady && trainInfo &&
        !trainInfo.item && !trainInfo.action_id) {
      const meta = pbs[trainInfo.playbook];
      if (meta && meta.handler === 'skilling') {
        const selection = selectedTrainingAction(state, trainInfo, uiMap);
        if (selection) {
          trainInfo.item = selection.entry.item || selection.key;
        } else {
          trainInfo.unavailable = true;
          trainReady = false;
        }
      }
    }
    // Survival gate for every HP-draining skill: refuse dangerous targets
    // instead of only warning. Thieving picks among calibrated safe targets,
    // Agility checks official obstacle damage, and dynamic combat only fights
    // monsters the official simulator marked safe. No fallback to unsafe.
    if (activeKind !== 'produce' && trainReady && trainInfo) {
      const meta = pbs[trainInfo.playbook] || null;
      if (target === 'Thieving' && meta) {
        const calibrated = new Set(Object.keys(meta.actions || {}));
        const safeTarget = thievingPolicy.pickTrainingTarget(
          thievingPolicy.rankTargets(state, { calibrated })
            .filter(row => row.ui_calibrated));
        if (!safeTarget) {
          const message = thievingPolicy.unavailableMessage(state, calibrated) ||
            '盗窃生存门槛：没有满足安全条件的已校准目标';
          trainInfo.survival_blocked = true;
          trainInfo.survival = { skill: 'Thieving', message };
          if (activeKind === 'skill') {
            trainInfo.unavailable = true;
            trainInfo.unavailableMessage = message;
            trainReady = false;
          }
        }
      } else if (target === 'Agility' && meta) {
        const actionKey = trainInfo.action_id || trainInfo.item ||
          ((selectedTrainingAction(state, trainInfo, uiMap) || {}).key) || null;
        const verdict = survivalPolicy.agilityVerdict(state, actionKey, uiMap);
        if (!verdict.safe) {
          trainInfo.survival_blocked = true;
          trainInfo.survival = verdict;
          if (activeKind === 'skill') {
            trainInfo.unavailable = true;
            trainInfo.unavailableMessage = verdict.message;
            trainReady = false;
          }
        }
      } else if (meta && meta.handler === 'combat' && (meta._dynamic || meta.train_fixed)) {
        if (meta.train_fixed) {
          if (target === 'Slayer' &&
              survivalPolicy.config().block_unverified_combat !== false) {
            const message = '屠杀者（Slayer）使用「跳转至任务敌人」固定入口，' +
              '开战前无法从存档/官方模拟核对当前任务怪的最大伤害；生存门槛暂不允许自动开战';
            trainInfo.survival_blocked = true;
            trainInfo.survival = { skill: 'Slayer', message };
            if (activeKind === 'skill') {
              trainInfo.unavailable = true;
              trainInfo.unavailableMessage = message;
              trainReady = false;
            }
          }
        } else {
          const rec = combatRecommendationFor(uiMap, target);
          if (rec && !rec.best && rec.survival && rec.survival.blocked) {
            const message = rec.survival.message ||
              '战斗生存门槛：没有满足安全条件的怪物';
            trainInfo.survival_blocked = true;
            trainInfo.survival = rec.survival;
            if (activeKind === 'skill') {
              trainInfo.unavailable = true;
              trainInfo.unavailableMessage = message;
              trainReady = false;
            }
          }
        }
      }
    }
  }

  // ammo guard (e.g. Ranged quiver): combat training stage only
  let ammoCfg = null;
  if (!supplyOnly) {
    const cfg = sk[target].ammo;
    if (truthy(cfg)) ammoCfg = { ...cfg, target };
  }
  let ammoItem = null;
  let ammoCount = 0;
  let ammoGuard = null;
  if (ammoCfg) {
    const eq = ((state.equipment || {}).Equipment) || {};
    const it = eq.Ammo;
    if (it) {
      ammoItem = it;
      const counts = ((state.equipment_counts || {}).Equipment) || {};
      ammoCount = Math.trunc(Number(counts.Ammo ?? 1) || 1);
    }
    const minAmmo = Math.trunc(Number(ammoCfg.min || 0));
    const choice = (uiMap && uiMap.consumableChoice) || null;
    const choiceForTarget = choice && choice.target === target &&
      (!choice.slot || choice.slot === 'Ammo') ? choice : null;
    let selected = choiceForTarget && choiceForTarget.selected
      ? { ...choiceForTarget.selected } : null;
    if (selected) {
      const selectedBank = Math.max(0, Number((state.bank || {})[selected.item]) || 0);
      // Re-check usability against the save at decision time. Bank stock can
      // disappear between the recommendation and this decision.
      const usable = selectedBank > 0 ||
        (selected.item === ammoItem && ammoCount >= minAmmo);
      if (!usable) selected = null;
      else selected.bank_available = selectedBank;
    }
    const supplyItem = ammoSupply && ammoSupply.item ? ammoSupply.item : null;
    const targetItem = selected ? selected.item : (supplyItem || ammoCfg.equip_item || null);
    const bankHave = Math.max(0, Number((state.bank || {})[targetItem]) || 0);
    const needsEquip = selected
      ? (selected.item !== ammoItem || ammoCount < minAmmo)
      : ammoCount < minAmmo;
    const eqPb = ammoCfg.equip_playbook || 'ranged';
    const eqPbObj = ((uiMap || {}).playbooks || {})[eqPb] || null;
    ammoGuard = {
      choice: choiceForTarget, selected, targetItem, bankHave, needsEquip,
      eqPb, eqPbObj, minAmmo, supplyItem,
    };
    res.ammo = {
      item: ammoItem, count: ammoCount, min: minAmmo,
      selected_item: selected ? selected.item : null,
      selected_name: selected ? selected.name : null,
      selected_xp_per_hour: selected ? selected.xp_per_hour : null,
      selected_ammo_per_hour: selected ? selected.ammo_per_hour : null,
      selected_monster: selected ? selected.monster_name : null,
      greedy_preferred: choiceForTarget && choiceForTarget.preferred
        ? choiceForTarget.preferred.item : null,
      supply_item: supplyItem,
    };
  }

  // A better currently-usable owned stack may temporarily outrank the chosen
  // auto-supply target. Suppress only the auto-supply rule of that lower-ranked
  // target while the better owned stack is available. When no simulator choice
  // exists, retain the legacy configured-fallback suppression behaviour.
  if (ammoCfg && ammoGuard) {
    let suppressItem = null;
    if (ammoGuard.supplyItem) {
      const sel = ammoGuard.selected;
      const supplyXp = Number(ammoSupply && ammoSupply.candidate &&
        ammoSupply.candidate.xp_per_hour);
      if (sel && sel.item !== ammoGuard.supplyItem &&
          Number(sel.xp_per_hour || 0) > (Number.isFinite(supplyXp) ? supplyXp : 0)) {
        suppressItem = ammoGuard.supplyItem;
      }
    } else if (ammoGuard.selected && ammoCfg.equip_item &&
        ammoGuard.selected.item !== ammoCfg.equip_item) {
      suppressItem = ammoCfg.equip_item;
    }
    const chosenItem = ammoGuard.selected ? ammoGuard.selected.item : null;
    const suppressed = suppressItem ? new Set(activeRules.filter(r =>
      r.kind !== 'food' &&
      (r.items || []).includes(suppressItem) && !(r.items || []).includes(chosenItem)
    ).map(r => r.id)) : new Set();
    if (suppressed.size) {
      activeRules = activeRules.filter(r => !suppressed.has(r.id));
      if (pendingRule && suppressed.has(pendingRule.id)) {
        pendingRule = activeRules.find(r => !r.auto && !r.ok) || null;
      }
    }
  }

  const foodAction = (r) => {
    const cur = r.current;
    const raw = r.raw;
    const deficit = r.have < r.need;
    const cook = r.cook_playbook;
    const fish = r.fish_playbook;
    if (r.food_error) {
      return ['blocked', {
        kind: 'food_config', rule: r.id,
        message: `${r.label}：${r.food_error}`,
      }];
    }
    if (deficit && r.raw_have > 0 && cook && hasPb(cook)) {
      return ['supply', {
        type: 'playbook', playbook: cook, item: cur, intent: 'produce', skill: 'Cooking',
        rule: r.id, target: r.target,
        why: `食物不足：${cur} ${r.have}/${r.need} → 烹饪（${raw} x${r.raw_have}）`,
      }];
    }
    if (fish && hasPb(fish) && (deficit || r.raw_have < r.raw_min)) {
      const why = deficit ? `食物不足且没有生料 ${raw}`
        : `生料 ${raw} 储备偏低 ${r.raw_have}/${r.raw_min}`;
      return ['supply', {
        type: 'playbook', playbook: fish, item: raw, intent: 'produce', skill: 'Fishing',
        rule: r.id, target: r.target,
        why: `${why} → 去钓鱼（${raw}）`,
      }];
    }
    if (deficit) {
      return ['blocked', {
        kind: 'no_food_route', rule: r.id,
        message: `没食物了：${cur || '?'} ${r.have}/${r.need}，且缺生料 ${raw || '?'} 或没有可用的烹饪/钓鱼 playbook`,
      }];
    }
    return [null, null];
  };

  const ruleAction = (r) => {
    if (r.kind === 'food') return foodAction(r);
    if (r.water_level_error) {
      return ['blocked', {
        kind: 'supply_yield_missing', rule: r.id,
        message: `${r.label}：${r.water_level_error}`,
      }];
    }
    if (r.playbook && hasPb(r.playbook)) {
      return ['supply', {
        type: 'playbook', playbook: r.playbook,
        item: (r.items || [])[0] ?? null, intent: 'produce',
        why: `${r.label} 不足：${r.have}/${r.need} → ${r.playbook}`,
        rule: r.id, target: r.target,
      }];
    }
    return ['blocked', {
      kind: 'no_supply_route', rule: r.id,
      message: `缺 ${r.label}（${r.have}/${r.need}），且没有可自动执行的补货方案：` +
        `${r.note || '需要补充 plan/playbook'}`,
    }];
  };

  const ensure = (r, seenIds = []) => {
    if (r.ok) return [null, null];
    if (seenIds.includes(r.id)) return ruleAction(r);
    const seen2 = [...seenIds, r.id];
    for (const depId of r.needs || []) {
      const dep = byId.get(depId);
      if (!dep || dep.ok) continue;
      const [k2, p2] = ensure(dep, seen2);
      if (k2 === 'blocked') return [k2, p2];
      if (k2) {
        let payload = p2;
        if (payload.rule !== r.id) payload = { ...payload, for: r.id };
        return [k2, payload];
      }
    }
    return ruleAction(r);
  };

  const pendingStep = () => {
    if (supplyOnly) {
      if (pendingRule) {
        const [k, p] = ensure(pendingRule);
        if (k) return [k, p];
      }
      return ['maintenance_ok', null];
    }
    if (trainReady && trainInfo) {
      const req = loadoutRequirement(uiMap, pbs[trainInfo.playbook], state);
      if (req) {
        if (req.error) {
          return ['blocked', { kind: 'loadout_config', rule: 'loadout', message: req.error }];
        }
        if (!req.ok) {
          return ['supply', {
            type: 'playbook', playbook: `loadout:${req.name}`, rule: 'loadout',
            target: trainInfo.target,
            why: `当前武器 ${req.weapon || '空'} 不是 ${trainInfo.label || trainInfo.target} ` +
              `所需的 ${req.name} 配装 → 先切换到 ${req.name}`,
          }];
        }
      }
    }
    if (ammoCfg && ammoGuard && ammoGuard.needsEquip) {
      const g = ammoGuard;
      const minAmmo = g.minAmmo;
      if (g.selected) {
        if (g.bankHave <= 0) {
          return ['blocked', {
            kind: 'consumable_choice_stale', rule: 'ammo',
            message: `贪心消耗品 ${g.targetItem} 的银行库存已变化，本轮不装弹；下一轮会按最新存档重新计算`,
          }];
        }
        if (!g.choice || g.choice.icon_ready !== true) {
          return ['blocked', {
            kind: 'icon_unavailable', rule: 'ammo',
            message: `已选择更优消耗品 ${g.targetItem}（${g.selected.xp_per_hour ?? '?'} XP/h），` +
              `但官方图标未就绪${g.choice && g.choice.icon_error ? `：${g.choice.icon_error}` : ''}；` +
              '不会盲点物品格，下一轮会重试下载/识别',
          }];
        }
        if (g.selected.ui_ready !== true) {
          return ['blocked', {
            kind: 'consumable_ui_unavailable', rule: 'ammo',
            message: `已贪心选择 ${g.targetItem}，但无法安全生成装弹步骤` +
              `${g.selected.ui_error ? `：${g.selected.ui_error}` : ''}`,
          }];
        }
        if (g.eqPbObj && g.eqPbObj._dynamic_equip && g.eqPbObj.expect_item !== g.targetItem) {
          return ['blocked', {
            kind: 'consumable_choice_stale', rule: 'ammo',
            message: `动态装弹步骤目标是 ${g.eqPbObj.expect_item}，与当前选择 ${g.targetItem} 不一致；` +
              '为避免装错，等待下一轮重新计算',
          }];
        }
        if (!hasPb(g.eqPb) || !g.eqPbObj) {
          return ['blocked', {
            kind: 'consumable_equip_missing', rule: 'ammo',
            message: `银行有贪心选择的 ${g.targetItem} ×${g.bankHave}，但缺少可执行的装弹 playbook ${g.eqPb}`,
          }];
        }
        const better = g.selected.item !== ammoItem;
        const why = better
          ? `消耗品贪心选择 ${g.targetItem}（${g.selected.xp_per_hour} XP/h，` +
            `${g.selected.monster_name || '官方模拟'}，${g.selected.ammo_per_hour.toFixed(1)} 支/小时）` +
            `优于当前 ${ammoItem || '无'}；从银行装弹 ×${g.bankHave}，非消耗装备保持不变`
          : `箭袋不足（${ammoItem || '空'} ×${ammoCount}/${minAmmo}）→ ` +
            `从银行补装所选消耗品 ${g.targetItem} ×${g.bankHave}（官方模拟 ${g.selected.xp_per_hour} XP/h）`;
        return ['supply', {
          type: 'playbook', playbook: g.eqPb, rule: 'ammo', target: ammoCfg.target,
          item: g.targetItem, intent: 'equip', selected: g.selected, why,
        }];
      }
      // No usable dynamic selection (e.g. recommendation unavailable): retain
      // the calibrated legacy refill/craft chain and never switch other slots.
      const eqItem = g.supplyItem || ammoCfg.equip_item || null;
      if (!eqItem) {
        return ['blocked', {
          kind: 'ammo_no_supply_candidate', rule: 'ammo',
          message: `箭袋弹药 ${ammoItem || '空'} ×${ammoCount} 低于 ${minAmmo}，` +
            '但当前既没有可装备的已拥有弹药，也没有已校准的自动补给路线',
        }];
      }
      const eqPb = g.eqPb;
      const bankHave = Math.max(0, Number((state.bank || {})[eqItem]) || 0);
      if (g.eqPbObj && g.eqPbObj._dynamic_equip && g.eqPbObj.expect_item !== eqItem) {
        return ['blocked', {
          kind: 'consumable_choice_stale', rule: 'ammo',
          message: `动态装弹步骤目标是 ${g.eqPbObj.expect_item}，但当前没有可用选择；` +
            '为避免装错，等待下一轮重新计算',
        }];
      }
      if (bankHave > 0 && hasPb(eqPb)) {
        return ['supply', {
          type: 'playbook', playbook: eqPb, rule: 'ammo', target: ammoCfg.target,
          item: eqItem, intent: 'equip',
          why: `箭袋不足（${ammoItem || '空'} ×${ammoCount}/${minAmmo}）→ 从银行补装备 ${eqItem} ×${bankHave}`,
        }];
      }
      const ar = uniq.find(x => (x.items || []).includes(eqItem)) || null;
      if (ar !== null) {
        const [k, p] = ensure(ar);
        if (k) return [k, p];
      }
      if (pendingRule === null && bankHave <= 0 && !hasPb(eqPb)) {
        return ['blocked', {
          kind: 'ammo_no_route', rule: 'ammo',
          message: `箭袋弹药 ${ammoItem || '空'} ×${ammoCount} 低于 ${minAmmo}，` +
            `但银行没有可装备的 ${eqItem}（或缺少 ${eqPb} playbook）`,
        }];
      }
    }
    if (pendingRule) {
      const [k, p] = ensure(pendingRule);
      if (k) return [k, p];
    }
    const foodRule = activeRules.find(r => r.kind === 'food' && r.auto_selected);
    if (foodRule && foodRule.ok && foodRule.current && foodRule.current !== foodRule.slot_food) {
      const selector = (trainInfo && (trainInfo.actions || []).includes('Combat'))
        ? 'combat' : target;
      const tpl = uiMap && uiMap.food_select && uiMap.food_select[selector];
      if (tpl) {
        return ['supply', {
          type: 'playbook', playbook: 'food_select', rule: 'food',
          item: foodRule.current, target, skill: target, selector,
          search_text: foodRule.search_text,
          why: `当前食物槽 ${foodRule.slot_food || '空'} 不是当前等级可稳定补给的最高疗效食物 ` +
            `${foodRule.current}（+${foodRule.food_healing} 生命值）→ 切换食物槽`,
        }];
      }
    }
    if (trainInfo && trainInfo.unavailable) {
      return ['blocked', {
        kind: activeKind === 'produce' ? 'produce_unavailable'
          : (activeKind === 'kill' ? 'kill_unavailable' : 'train_unavailable'),
        target: trainInfo.target,
        message: trainInfo.unavailableMessage ||
          `${trainInfo.target} 当前没有已校准且满足官网等级门槛的训练动作` +
          '（请提升等级、校准新动作，或检查 skill_actions.json 是否缺该技能动作）',
      }];
    }
    if (activeKind === 'kill') {
      const rec = combatRecommendationFor(uiMap, target);
      if (!rec || !rec.best || rec.best.monster_id !== active.monster) {
        return ['blocked', {
          kind: 'kill_unavailable', target, monster: active.monster,
          message: (rec && rec.survival && rec.survival.blocked && rec.survival.message)
            ? rec.survival.message
            : `无法用当前装备/等级挑战 ${active.monster_name || active.monster}：` +
              `官方模拟没有给出能获得 ${target} 经验的可用目标` +
              '（可能区域未解锁、武器类型不符或等级不足）',
        }];
      }
    }
    if (trainReady) {
      const tier = trainInfo.tier;
      const intent = activeKind === 'produce' ? 'produce' : 'train';
      let why = `补给已满足，开始练 ${trainInfo.label ?? trainInfo.target}` +
        `${tier ? `（${tier}）` : ''}`;
      if (activeKind === 'produce') {
        why = `补给已满足，开始制作 ${active.item}（目标 ${active.count} 个）`;
      } else if (activeKind === 'kill') {
        why = `补给已满足，开始击杀 ${active.monster_name || active.monster}` +
          `（目标 ${active.count} 只）`;
      }
      return ['train', {
        type: 'playbook', playbook: trainInfo.playbook,
        item: trainInfo.item ?? null, action_id: trainInfo.action_id ?? null, intent,
        why,
        target: trainInfo.target,
      }];
    }
    if (activeKind === 'produce') {
      return ['blocked', {
        kind: 'produce_unavailable', target,
        message: `制作目标 ${active.item} 在 ${target} 没有可执行的已校准生产 playbook`,
      }];
    }
    if (activeKind === 'kill') {
      return ['blocked', {
        kind: 'kill_unavailable', target, monster: active.monster,
        message: `击杀目标需要 ${target} 有可执行的动态战斗 playbook`,
      }];
    }
    if (trainManual) {
      return ['blocked', {
        kind: 'train_manual', target: trainInfo.target,
        message: trainInfo.hint ||
          `练习 ${trainInfo.target} 需要手动开始或校准 ${trainInfo.playbook} playbook`,
      }];
    }
    return ['blocked', { kind: 'train_missing', message: '目标技能没有可用的训练动作' }];
  };

  const entity = res.active.entity;
  const action = res.active.action;

  // ---------------- idle
  if (!action) {
    const [kind, payload] = pendingStep();
    if (kind === 'supply' || kind === 'train') {
      res.mode = 'idle_action';
      res.action = payload;
      res.pending = payload;
      res.message = (supplyOnly ? '保底任务 → ' : '空闲 → ') + payload.why;
    } else if (kind === 'maintenance_ok') {
      res.mode = 'maintenance_ok';
      res.message = `保底任务已达标：维持 ${res.goal.label || supplyOnly}（${target} / ${supplyOnly}）`;
    } else {
      res.mode = 'blocked';
      res.blocked = payload;
      res.message = payload.message;
    }
    return res;
  }

  // ---------------- busy: ammo guard for combat training (never shoot/swing dry)
  if (ammoCfg && ammoGuard) {
    const minAmmo = ammoGuard.minAmmo;
    if (ammoGuard.needsEquip) {
      const tr0 = trains.find(tr => tr.target === ammoCfg.target) || null;
      if (tr0) {
        const trNames = new Set([...(tr0.actions || []), tr0.target || '']);
        if (trNames.has(entity) || entity === 'Combat' || matchesAction(action, tr0.actions || [])) {
          const fleePb = ammoCfg.flee_playbook || 'ranged';
          if (hasPb(fleePb)) {
            const switching = ammoGuard.selected &&
              ammoGuard.selected.item !== ammoItem && ammoGuard.bankHave > 0;
            const why = switching
              ? `发现更优消耗品 ${ammoGuard.targetItem}（${ammoGuard.selected.xp_per_hour} XP/h）` +
                `优于当前 ${ammoItem || '无'} → 先脱离战斗再切换，非消耗装备保持不变`
              : `箭袋弹药 ${ammoItem || '空'} ×${ammoCount} 低于 ${minAmmo} → 先脱离战斗，下步补箭/重装再续练`;
            res.mode = 'idle_action';
            res.action = {
              type: 'playbook', playbook: fleePb, rule: 'ammo', intent: 'stop',
              why,
            };
            res.pending = res.action;
            res.message = res.action.why;
            return res;
          }
        }
      }
    }
  }

  // ---------------- busy: is it a supply action of the plan?
  // (checked before training: combat-based supplies such as hunting Giant
  //  Chickens are entity=Combat and would otherwise look like Ranged training)
  // Survival: raise the food stop-line for fast-consuming targets so the next
  // tick always has enough stock to stop before the food can reach zero.
  const guardFood = activeRules.find(r => r.kind === 'food');
  if (guardFood) {
    let fph = null;
    const guardMeta = trainInfo ? pbs[trainInfo.playbook] : null;
    if (target === 'Thieving') {
      const calibrated = new Set(Object.keys((pbs.thieving && pbs.thieving.actions) || {}));
      const ev = thievingPolicy.pickTrainingTarget(
        thievingPolicy.rankTargets(state, { calibrated })
          .filter(row => row.ui_calibrated));
      if (ev) fph = ev.food_per_hour;
    } else if (guardMeta && guardMeta.handler === 'combat') {
      const rec = combatRecommendationFor(uiMap, target);
      if (rec && rec.best) fph = Number(rec.best.food_per_hour);
    }
    const needFloor = survivalPolicy.foodFloor(fph);
    if (needFloor > 0) {
      const cap = guardFood.need > 0 ? guardFood.need : needFloor;
      guardFood.combat_min = Math.max(Number(guardFood.combat_min) || 0,
        Math.min(needFloor, cap));
    }
  }
  let warn = '';
  const fr = activeRules.find(r => r.kind === 'food' && !r.ok) || null;
  if (fr) {
    warn = `；⚠ 食物不足（${fr.current || '?'} ${fr.have}/${fr.need}，生料 ${fr.raw || '?'} ` +
      `${fr.raw_have ?? 0}/${fr.raw_min ?? 0}），` +
      (fr.combat_min > 0 ? `低于安全线 ${fr.combat_min} 会先停止当前训练补料` : '战斗中不打断，结束后会自动补');
  }
  const ruleHit = activeRules.find(r => ruleMatches(r, entity, action)) || null;
  // Continuous target training does not end on its own, so waiting for it to
  // finish with no food can kill the character and block every subsequent
  // action behind the death modal. Stop before the food reaches zero, then
  // let the normal supply chain cook/fish and resume the same target.
  const trainNames = trainInfo
    ? new Set([...(trainInfo.actions || []), trainInfo.target || ''])
    : new Set();
  const isTargetTraining = Boolean(trainInfo) &&
    (trainNames.has(entity) || trainNames.has(action) ||
      matchesAction(action, trainInfo.actions || []));
  if (trainInfo && trainInfo.survival_blocked && isTargetTraining &&
      trainInfo.stop_playbook && hasPb(trainInfo.stop_playbook)) {
    const why = (trainInfo.survival && trainInfo.survival.message) ||
      '生存门槛未满足 → 先停止当前训练';
    res.mode = 'idle_action';
    res.action = {
      type: 'playbook', playbook: trainInfo.stop_playbook, intent: 'stop', why,
    };
    res.pending = null;
    res.message = why;
    return res;
  }
  const criticalSupply = activeRules.find(r =>
    r.combat_min > 0 && (Number(r.have) || 0) < r.combat_min) || null;
  if (criticalSupply && trainReady && trainInfo &&
      !ruleHit && isTargetTraining && trainInfo.stop_playbook && hasPb(trainInfo.stop_playbook)) {
    const [kind, payload] = pendingStep();
    const why = criticalSupply.kind === 'food'
      ? `食物过低：${criticalSupply.current || '?'} ${criticalSupply.have}/${criticalSupply.need}` +
        `（安全线 ${criticalSupply.combat_min}） → 先停止当前训练补食物，避免阵亡`
      : `${criticalSupply.label}过低：${criticalSupply.have}/${criticalSupply.need}` +
        `（安全线 ${criticalSupply.combat_min}） → 先停止当前训练补料，避免空耗`;
    const actionObj = {
      type: 'playbook', playbook: trainInfo.stop_playbook,
      intent: 'stop', why, rule: criticalSupply.id, target: criticalSupply.target,
    };
    if (kind === 'supply' || kind === 'train') actionObj.then = payload;
    res.mode = 'idle_action';
    res.action = actionObj;
    res.pending = (kind === 'supply' || kind === 'train') ? payload : null;
    res.message = why;
    return res;
  }
  if (ruleHit) {
    const r = ruleHit;
    let done;
    if (r.kind === 'food') {
      const expected = entity === 'Fishing' ? r.fish_action_match
        : (entity === 'Cooking' ? r.cook_action_match : null);
      if (expected && expected.length && !matchesAction(action, expected)) {
        const stopName = entity === 'Fishing' ? r.fish_stop : r.cook_stop;
        if (stopName && hasPb(stopName)) {
          const [kind, payload] = pendingStep();
          const why = `当前 ${entity}/${action} 不是为 ${r.current} 补料所需的动作` +
            `（期望 ${expected.join('/')}）→ 先停止错误补料，改做正确补料`;
          res.mode = 'idle_action';
          res.action = {
            type: 'playbook', playbook: stopName, intent: 'stop', why,
            ...(kind === 'supply' || kind === 'train' ? { then: payload } : {}),
          };
          res.pending = (kind === 'supply' || kind === 'train') ? payload : null;
          res.message = why;
          return res;
        }
      }
      // stop as soon as THIS activity has done its job (cooking fills cooked
      // floor; fishing fills raw floor) - the other half is the next step.
      if (entity === 'Fishing') done = (r.raw_have || 0) >= (r.raw_min || 0);
      else if (entity === 'Cooking') done = r.have >= r.need;
      else done = r.ok;
    } else {
      done = r.ok;
    }
    if (!done) {
      res.mode = 'busy_ok';
      if (r.kind === 'food') {
        const what = entity === 'Fishing' ? '钓鱼补充生料' : '烹饪补充食物';
        res.message = `正在${what}：${r.current} ${r.have}/${r.need}，生料 ${r.raw} ` +
          `${r.raw_have || 0}/${r.raw_min || 0}（${entity} / ${action}）`;
      } else {
        res.message = `正在补齐 ${r.label}：${r.have}/${r.need}（${entity} / ${action}）`;
      }
      return res;
    }
    // floors met for this activity -> stop overproduction and hand over to next step
    const [kind, payload] = pendingStep();
    const stopName = r.kind === 'food'
      ? (entity === 'Fishing' ? r.fish_stop : r.cook_stop)
      : r.stop_playbook;
    const sameRuleNext = Boolean(kind === 'supply' && payload && payload.rule === r.id && r.kind !== 'food');
    const canStop = Boolean(r.stop_when_met && stopName && hasPb(stopName) && !sameRuleNext);
    if (canStop) {
      res.mode = 'idle_action';
      res.action = {
        type: 'playbook', playbook: stopName,
        intent: 'stop',
        why: `${r.label} 已达标（${r.have}/${r.need}${r.kind === 'food'
          ? `，生料 ${r.raw_have || 0}/${r.raw_min || 0}` : ''}），停止并转入下一步`,
        then: payload,
      };
      res.pending = payload;
      res.message = res.action.why;
      return res;
    }
    res.mode = 'busy_ok';
    res.message = `正在执行 ${r.label}（库存已达标：${r.have}/${r.need}）`;
    return res;
  }

  // ---------------- busy: a completed goal stage is still training → switch stage
  const [cNode, cTr] = completedTrainHit(state, plans, resolved.completed || [], entity, action);
  if (cNode !== null) {
    const label = cNode.label || cNode.target;
    const doneTxt = (cNode.kind === 'kill' || cNode.kind === 'produce')
      ? `${label} 已完成` : `${label} 已达到目标 lv${cNode.target_level}`;
    const stopPb = cTr.stop_playbook;
    const [kind, payload] = pendingStep();
    if (stopPb && hasPb(stopPb)) {
      const actionObj = {
        type: 'playbook', playbook: stopPb,
        intent: 'stop',
        why: `${doneTxt} → 停止当前动作，转入下一阶段`,
      };
      if (kind === 'supply' || kind === 'train') actionObj.then = payload;
      res.mode = 'idle_action';
      res.action = actionObj;
      res.pending = (kind === 'supply' || kind === 'train') ? payload : null;
      res.message = actionObj.why;
      return res;
    }
    if (kind === 'supply' || kind === 'train') {
      res.mode = 'idle_action';
      res.action = payload;
      res.pending = payload;
      res.message = `${doneTxt} → 转入下一阶段：${payload.why}`;
      return res;
    }
    if (kind === 'maintenance_ok') {
      res.mode = 'maintenance_ok';
      res.message = `${doneTxt}，保底任务已达标：维持 ${target}`;
      return res;
    }
    res.mode = 'blocked';
    res.blocked = payload;
    res.message = payload.message;
    return res;
  }

  // ---------------- busy: target training needs a different Loadout
  if (trainReady && trainInfo) {
    const req = loadoutRequirement(uiMap, pbs[trainInfo.playbook], state);
    if (req && req.error) {
      res.mode = 'blocked';
      res.blocked = { kind: 'loadout_config', rule: 'loadout', message: req.error };
      res.message = req.error;
      return res;
    }
    if (req && !req.ok) {
      const names = new Set([...(trainInfo.actions || []), trainInfo.target || '']);
      const isTargetActivity = names.has(entity) || names.has(action) ||
        matchesAction(action, trainInfo.actions || []);
      if (isTargetActivity && trainInfo.stop_playbook && hasPb(trainInfo.stop_playbook)) {
        const [kind, payload] = pendingStep();
        const why = `当前武器 ${req.weapon || '空'} 与目标 ${trainInfo.target} 所需 ` +
          `${req.name} 配装不符 → 先停止当前动作并切换配装`;
        const actionObj = {
          type: 'playbook', playbook: trainInfo.stop_playbook,
          intent: 'stop', why,
        };
        if (kind === 'supply' || kind === 'train') actionObj.then = payload;
        res.mode = 'idle_action';
        res.action = actionObj;
        res.pending = (kind === 'supply' || kind === 'train') ? payload : null;
        res.message = why;
        return res;
      }
    }
  }

  // ---------------- busy: target training should use the best-calibrated food slot
  if (trainReady && trainInfo) {
    const foodRule = activeRules.find(r => r.kind === 'food' && r.auto_selected);
    if (foodRule && foodRule.ok && foodRule.current && foodRule.current !== foodRule.slot_food) {
      const names = new Set([...(trainInfo.actions || []), trainInfo.target || '']);
      const isTargetActivity = names.has(entity) || names.has(action) ||
        matchesAction(action, trainInfo.actions || []);
      const selector = (trainInfo.actions || []).includes('Combat') ? 'combat' : target;
      const tpl = uiMap && uiMap.food_select && uiMap.food_select[selector];
      if (isTargetActivity && tpl) {
        const why = `当前食物槽 ${foodRule.slot_food || '空'} 不是当前等级可稳定补给的最高疗效食物 ` +
          `${foodRule.current}（+${foodRule.food_healing} 生命值）→ 切换食物槽`;
        res.mode = 'idle_action';
        res.action = {
          type: 'playbook', playbook: 'food_select', rule: 'food',
          item: foodRule.current, target, skill: target, selector,
          search_text: foodRule.search_text, why,
        };
        res.pending = res.action;
        res.message = why;
        return res;
      }
    }
  }

  // ---------------- busy: a kill-count stage must fight the requested monster
  if (activeKind === 'kill' && trainReady && entity === 'Combat' && action) {
    const rec = combatRecommendationFor(uiMap, target);
    if (!rec || !rec.best || rec.best.monster_id !== active.monster) {
      const fleePb = (ammoCfg || {}).flee_playbook || trainInfo.stop_playbook;
      if (fleePb && hasPb(fleePb)) {
        const why = `官方模拟当前没有给出可用目标，无法定位 ${active.monster_name || active.monster}` +
          ' → 先脱离当前战斗，下一轮再判断';
        res.mode = 'idle_action';
        res.action = { type: 'playbook', playbook: fleePb, intent: 'stop', why };
        res.message = why;
        return res;
      }
      res.mode = 'blocked';
      res.blocked = {
        kind: 'kill_unavailable', target, monster: active.monster,
        message: `无法用当前装备/等级挑战 ${active.monster_name || active.monster}：` +
          '官方模拟没有给出可用目标',
      };
      res.message = res.blocked.message;
      return res;
    }
  }

  // ---------------- busy: training, but not the data-recommended monster?
  // preferred_monster comes from the official game-data simulator (not a
  // hardcoded table). If the current fight is a different monster, flee and
  // re-open the optimal one in the same tick.
  if (preferredMonster && trainReady && entity === 'Combat' && action) {
    const norm = (s) => Array.from(String(s || '').toLowerCase())
      .filter(ch => /[\p{L}\p{N}]/u.test(ch)).join('');
    const cur = norm(action);
    const wanted = new Set([norm(preferredMonster.monster_id), norm(preferredMonster.monster_name)]);
    if (cur && !wanted.has(cur)) {
      const fleePb = (ammoCfg || {}).flee_playbook || 'ranged';
      if (hasPb(fleePb)) {
        const then = {
          type: 'playbook', playbook: trainInfo.playbook,
          item: trainInfo.item ?? null, action_id: trainInfo.action_id ?? null, intent: 'train',
          why: `切换到数据推荐目标：${preferredMonster.area_name || ''} / ` +
            `${preferredMonster.monster_name || ''}（${preferredMonster.xp_per_hour ?? '?'} XP/h）`,
          target: trainInfo.target,
        };
        const why = `官方数据推荐 ${preferredMonster.monster_name || ''}` +
          `（${preferredMonster.xp_per_hour ?? '?'} XP/h），当前 ${action} 不是最优目标 → 脱离并切换`;
        res.mode = 'idle_action';
        res.action = { type: 'playbook', playbook: fleePb, intent: 'stop', why, then };
        res.pending = then;
        res.message = why;
        return res;
      }
    }
  }

  // ---------------- busy: dynamically selected training action differs
  // Auto-selected skill training (no explicit train.item/action_id) resolves
  // the current best calibrated action from official data + save state. If a
  // level-up or a state change makes another target better, stop the old
  // action first and let the next tick start the new one. This is deliberately
  // generic: no NPC/action preference is configured here.
  if (activeKind === 'skill' && trainReady && trainInfo && !trainInfo.item &&
      !trainInfo.action_id && entity && action) {
    const names = new Set([...(trainInfo.actions || []), trainInfo.target || '']);
    const meta = pbs[trainInfo.playbook];
    const selectableSkill = meta && meta.handler !== 'combat' && trainInfo.playbook !== 'ranged' &&
      meta.actions;
    if (names.has(entity) && selectableSkill) {
      let expectedPb = null;
      try {
        expectedPb = skillPlaybooks.resolve(
          { playbooks: pbs }, trainInfo.playbook,
          { item: null, action_id: null, intent: 'train' }, state);
      } catch (e) {
        expectedPb = null;
      }
      const expected = expectedPb && expectedPb.source && expectedPb.source.action
        ? (expectedPb.match || []) : [];
      if (expected.length && !matchesAction(action, expected) &&
          trainInfo.stop_playbook && hasPb(trainInfo.stop_playbook)) {
        const [kind, payload] = pendingStep();
        const xph = Number(expectedPb.source.xp_per_hour);
        const xphText = Number.isFinite(xph) ? `（期望 ${Math.round(xph)} XP/h）` : '';
        const why = `当前动作 ${action} 不是当前数据下的最优已校准目标 ` +
          `${expectedPb.source.action}${xphText} → 先停止旧动作，再切换到 ${expectedPb.source.action}`;
        const actionObj = {
          type: 'playbook', playbook: trainInfo.stop_playbook,
          intent: 'stop', why,
        };
        if (kind === 'supply' || kind === 'train') actionObj.then = payload;
        res.mode = 'idle_action';
        res.action = actionObj;
        res.pending = (kind === 'supply' || kind === 'train') ? payload : null;
        res.message = why;
        return res;
      }
    }
  }

  // ---------------- busy: is it training one of the targets?
  for (const tr of trains) {
    const names = new Set([...(tr.actions || []), tr.target || '']);
    if (names.has(entity) || names.has(action) || matchesAction(action, tr.actions || [])) {
      res.mode = 'busy_ok';
      const goal = res.goal || {};
      if (activeKind === 'kill') {
        res.message = `正在击杀目标怪物 ${active.monster_name || active.monster}：` +
          `${entity} / ${action}（${goal.progress ?? 0}/${goal.count ?? 0}，` +
          `累计 ${goal.kills ?? '?'}）${warn}`;
        return res;
      }
      if (activeKind === 'produce') {
        res.message = `正在制作目标物品 ${active.item}：${entity} / ${action}` +
          `（完成 ${goal.progress ?? 0}/${goal.count ?? 0}，库存 ${goal.have ?? '?'}）${warn}`;
        return res;
      }
      let prog = '';
      if (goal.percent !== null && goal.percent !== undefined) {
        prog = `（lv${goal.level}/${goal.target_level}，进度 ${Number(goal.percent).toFixed(2)}%）`;
      }
      res.message = `正在训练目标技能 ${tr.target}：${entity} / ${action}${prog}${warn}`;
      return res;
    }
  }

  // ---------------- busy: a future fallback was started before the current target
  const staleFallback = staleFallbackHit(resolved, pbs, entity, action);
  if (staleFallback) {
    const [kind, payload] = pendingStep();
    const goal = res.goal || {};
    const fallbackLabel = staleFallback.label || staleFallback.playbook;
    const goalDesc = activeKind === 'kill'
      ? `击杀 ${goal.monster || active.monster}（${goal.progress ?? 0}/${goal.count ?? 0}）尚未完成`
      : (activeKind === 'produce'
        ? `制作 ${goal.item || active.item}（${goal.progress ?? 0}/${goal.count ?? 0}）尚未完成`
        : `目标 ${goal.target || resolved.active.target} 尚未完成` +
          `（Lv${goal.level ?? '?'}/${goal.target_level ?? '?'}）`);
    const why = `${goalDesc}，` +
      `当前却在执行后续保底任务 ${fallbackLabel} → 先停止保底并恢复目标`;
    res.mode = 'idle_action';
    res.action = {
      type: 'playbook', playbook: staleFallback.playbook, intent: 'stop', why,
    };
    if (kind === 'supply' || kind === 'train') res.action.then = payload;
    res.pending = (kind === 'supply' || kind === 'train') ? payload : null;
    res.message = why;
    return res;
  }

  // ---------------- busy with something unrelated
  if (goals && goals.interrupt_unrelated) {
    const [kind, payload] = pendingStep();
    if (kind === 'supply' || kind === 'train') {
      res.mode = 'idle_action';
      res.action = payload;
      res.pending = payload;
      res.message = `接管当前无关动作（${entity} / ${action}）→ ${payload.why}`;
      return res;
    }
    if (kind === 'maintenance_ok') {
      res.mode = 'maintenance_ok';
      res.message = `保底任务已达标：维持 ${target}（当前无关动作 ${entity} / ${action} 未打断）`;
      return res;
    }
    res.mode = 'blocked';
    res.blocked = payload;
    res.message = payload.message;
    return res;
  }

  res.mode = 'busy_other';
  res.message = `正在做与目标无关的事：${entity} / ${action}` +
    '（未干预；如需接管在 goals.json 设 interrupt_unrelated=true）';
  return res;
}

/** Terminal fallback: keep a playbook running (e.g. continuous woodcutting). */
function decidePlaybookFallback(state, goals, node, resolved, plans, pbs, res) {
  const name = node.playbook;
  const pb = pbs[name];
  if (!pb) {
    res.mode = 'blocked';
    res.blocked = {
      kind: 'fallback_playbook_missing', playbook: name,
      message: `保底任务的 playbook 不存在：${name}`,
    };
    res.message = res.blocked.message;
    return res;
  }
  const entity = res.active.entity;
  const action = res.active.action;
  const [em, am] = skillPlaybooks.matchFor({ playbooks: pbs }, name, node);
  const matched = Boolean(action) && (matchesAction(action, am) || Boolean(entity && (em || []).includes(entity)));
  const label = node.label || pb.label || name;
  const fallbackAction = (why) => {
    const act = {
      type: 'playbook', playbook: name,
      intent: node.item ? 'produce' : (node.intent || 'run'),
      why,
    };
    if (node.item) act.item = node.item;
    if (node.action_id) act.action_id = node.action_id;
    return act;
  };
  if (matched) {
    res.mode = 'busy_ok';
    res.message = `保底任务执行中：${label}（${entity} / ${action}）`;
    return res;
  }
  const [cNode, cTr] = completedTrainHit(state, plans, resolved.completed || [], entity, action);
  const cHit = cNode !== null;
  if (cHit) {
    const stopPb = cTr.stop_playbook;
    const doneTxt = (cNode.kind === 'kill' || cNode.kind === 'produce')
      ? `${cNode.label || cNode.target} 已完成` : `${cNode.label || cNode.target} 已达到目标 lv${cNode.target_level}`;
    if (stopPb && Object.prototype.hasOwnProperty.call(pbs, stopPb)) {
      res.mode = 'idle_action';
      res.action = {
        type: 'playbook', playbook: stopPb,
        intent: 'stop',
        why: `${doneTxt} → 停止当前动作，转入保底任务：${label}`,
      };
      res.pending = fallbackAction(`目标阶段已完成，执行保底任务：${label}`);
      res.message = res.action.why;
      return res;
    }
  }
  if (!action || (goals && goals.interrupt_unrelated) || cHit) {
    const why = `目标阶段已完成 → 执行保底任务：${label}`;
    res.mode = 'idle_action';
    res.action = fallbackAction(why);
    res.pending = res.action;
    res.message = why;
    return res;
  }
  res.mode = 'busy_other';
  res.message = `正在做与目标无关的事：${entity} / ${action}` +
    '（未干预；如需接管在 goals.json 设 interrupt_unrelated=true）';
  return res;
}

module.exports = {
  SKILL_LEVEL_CAP, DATA_DIR, STATE_DIR, truthy,
  loadPlans, loadUiMap, loadGoals, progressInfo, saveProgress,
  fallbackNode, resolveGoal, supplyLabel, describeFallback, goalView,
  activeSkillTarget, activeInjectTarget, activeInjectOptions, anchorGoalSnapshots,
  monsterKillsOf, itemCountOf, rootNodeOf, parseStageSpec,
  parseThenSpecs, buildFallback, findProduceSkillByItem,
  matchesAction, completedTrainHit, stockOf, evalFoodRule, decide,
  selectedTrainingAction, trainingInputRules,
  _skillOf: skillOf,
};

if (require.main === module) {
  const core = require('./core');
  const st = core.readState();
  const g = loadGoals() || { targets: [] };
  console.log(JSON.stringify(decide(st, g, loadPlans()), null, 1));
}
