#!/usr/bin/env node
/**
 * "What is the most efficient thing to do right now for this goal?"
 *
 * Goal = one skill to train (English id or Chinese name, e.g. Ranged / 远程,
 * Farming / 农务, Ranching / 畜牧). Read-only: parses the local save and the
 * official melvor2.com data already synced under scripts/game_data/. It never
 * clicks, changes goals/config, or talks to the network.
 *
 * Combat skills are evaluated by the official combat simulator
 * (choose_monster.mjs). Other skills use the action tables scraped from the
 * official skill calculator pages (game_data/skill_actions.json):
 *   - action_ms present  -> rank by XP/hour
 *   - action_ms absent   -> rank by XP/action (duration unknown officially)
 * It also returns the single next level threshold at which a newly unlocked
 * action/monster improves on the current best, if one exists <= skill cap.
 *
 * Usage: node scripts/advisor.mjs <Skill> [--json]
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const core = require('./core');
const recommendMonster = require('./recommend_monster');
const thievingPolicy = require('./thieving_policy');
const { nowStr } = require('./util');
const MAX_LEVEL = require('./planner').SKILL_LEVEL_CAP || 99;
const { evaluateMonsters } = await import('./choose_monster.mjs');

const ACTIONS_PATH = path.join(HERE, 'game_data', 'skill_actions.json');
const THIEVING_UI_PATH = path.join(HERE, '..', 'data', 'ui_map.json');
const COMBAT_SKILLS = new Set(['Attack', 'Strength', 'Defence', 'Hitpoints', 'Ranged', 'Magic']);
let actionDocCache = null;

function loadActions() {
  if (actionDocCache === null) {
    actionDocCache = JSON.parse(fs.readFileSync(ACTIONS_PATH, 'utf8'));
  }
  return actionDocCache;
}

function pctChange(next, current) {
  if (!current) return null;
  return Math.round((next / current - 1) * 10000) / 100;
}

function fmtNum(n) {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return '?';
  const x = Number(n);
  return Number.isInteger(x) ? String(x) : x.toFixed(2);
}

function isQuestAction(a) {
  return /quest/i.test(String(a.category || ''));
}

function metricOf(a, timed) {
  return timed ? (a.xp * 3600000) / a.action_ms : a.xp;
}

function decorateAction(a, timed, bank) {
  const ingredients = (a.ingredients || []).map(i => {
    const quantity = Number(i.quantity) || 1;
    const have = Number((bank || {})[i.item] || 0);
    return { item: i.item, quantity, have, ok: have >= quantity };
  });
  const missing = ingredients.filter(i => !i.ok)
    .map(i => `${i.item} ×${fmtNum(i.quantity - i.have)}`);
  return {
    ...a,
    metric: metricOf(a, timed),
    metric_unit: timed ? 'xp_per_hour' : 'xp_per_action',
    ingredients,
    materials_ok: ingredients.every(i => i.ok),
    missing,
  };
}

function cmpAction(a, b) {
  return (b.metric - a.metric) || (b.xp - a.xp) || (a.level - b.level) ||
    String(a.id).localeCompare(String(b.id));
}

function thievingAction(row) {
  return {
    ...row,
    id: row.id,
    name: row.name_zh || row.name || row.id,
    level: row.level_required,
    action_ms: row.expected_attempt_ms,
    xp: row.xp_per_success,
    product: null,
    ingredients: [],
    materials_ok: true,
    missing: [],
    metric: row.xp_per_hour,
    metric_unit: 'xp_per_hour',
  };
}

/**
 * Thieving is duration-less in the calculator HTML, but the official
 * money-making data carries perception/interval/stages and the official
 * skill-rates module exposes the 2s stun. Combine those with the save's
 * toolbelt-derived Stealth for expected XP/hour.
 */
function analyzeThieving(st) {
  const level = Number((((st.skills || {}).Thieving) || {}).level ?? 1);
  let data;
  let ui;
  try {
    data = thievingPolicy.data();
    ui = JSON.parse(fs.readFileSync(THIEVING_UI_PATH, 'utf8'));
  } catch (e) {
    return {
      skill: 'Thieving', label: core.SKILL_ZH.Thieving || 'Thieving', level,
      supported: false, category: 'skilling',
      reason: `缺少官方盗窃目标/装备数据或 UI 校准表：${e.message || e}`,
    };
  }
  const calibrated = new Set(Object.keys((((ui.playbooks || {}).thieving || {}).actions) || {}));
  const rows = thievingPolicy.rankTargets(st, { calibrated });
  const stats = thievingPolicy.effectiveStats(st);
  const best = thievingPolicy.pickBest(rows);
  const guardBest = thievingPolicy.pickBest(rows.filter(r => r.ui_calibrated));
  const current = best ? { ...thievingAction(best), ui_calibrated: Boolean(best.ui_calibrated) } : null;
  const guarded = guardBest
    ? { ...thievingAction(guardBest), ui_calibrated: Boolean(guardBest.ui_calibrated) } : null;
  let nextThreshold = null;
  if (current) {
    for (let L = level + 1; L <= MAX_LEVEL; L++) {
      const at = {
        ...st,
        skills: { ...(st.skills || {}), Thieving: { ...((st.skills || {}).Thieving || {}), level: L } },
      };
      const b = thievingPolicy.pickBest(thievingPolicy.rankTargets(at, { calibrated }));
      if (b && b.id !== current.id && b.xp_per_hour > current.metric + 1e-9) {
        nextThreshold = {
          level: L, action: thievingAction(b), metric: b.xp_per_hour,
          metric_unit: 'xp_per_hour', gain_percent: pctChange(b.xp_per_hour, current.metric),
        };
        break;
      }
    }
  }
  return {
    skill: 'Thieving', label: core.SKILL_ZH.Thieving || 'Thieving', level,
    supported: true, category: 'skilling',
    metric: 'xp_per_hour', metric_basis: 'official_target_stats_and_current_stealth',
    current_best: current,
    guard_best: guarded,
    stealth: stats.stealth,
    stealth_source: stats.stealth_source,
    toolbelt: stats.toolbelt,
    target_stats: data.formulas,
    next_threshold: nextThreshold,
    page: data.source,
    guide: data.guide_source,
    source: data.source,
    build: data.build,
    synced_at: data.synced_at,
    notes: [
      `按官方目标数据（等级、感知、基础间隔、XP、阶段数）和当前隐匿 ${stats.stealth} ` +
      `（${stats.stealth_source === 'state.thieving.stealth' ? '界面观测值' : '等级 + 工具带'}）` +
      '计算期望 XP/h；失败按官网公式计入眩晕，工具带的 XP/间隔/眩晕修正已应用。' +
      '地点干扰等未进入存档的加成需通过 state.thieving 提供，否则未计入。',
      'next_threshold 只改变 Thieving 等级，其他技能、装备/工具带和地点状态保持不变。',
      'guard_best 只比较 data/ui_map.json 中已经有动作模板的目标；current_best 是全部官方目标中的效率最高者。',
    ],
  };
}

/** Non-combat skill: official calculator actions sorted by XP/h or XP/action. */
function analyzeSkilling(skill, st) {
  if (skill === 'Thieving') return analyzeThieving(st);
  const doc = loadActions();
  const page = (doc.skills || {})[skill];
  const level = Number((((st.skills || {})[skill]) || {}).level ?? 1);
  if (!page || !Array.isArray(page.actions) || !page.actions.length) {
    return {
      skill, label: core.SKILL_ZH[skill] || skill, level,
      supported: false, category: 'skilling',
      reason: '官网技能计算器没有可解析的动作表（0 行）；当前无法用官方数据评估这个技能。',
    };
  }
  const rankable = page.actions.filter(a =>
    a.level !== null && a.level !== undefined && a.level <= MAX_LEVEL &&
    a.xp !== null && a.xp !== undefined && a.xp > 0 && !isQuestAction(a));
  if (!rankable.length) {
    return {
      skill, label: core.SKILL_ZH[skill] || skill, level,
      supported: false, category: 'skilling',
      reason: '官网技能计算器没有可比较的非任务动作。',
    };
  }
  // Only compare like with like: XP/hour if every candidate has an official
  // fixed action duration, otherwise fall back to XP/action.
  const timed = rankable.every(a => a.action_ms !== null && a.action_ms !== undefined && a.action_ms > 0);
  const bank = st.bank || {};
  const unlocked = rankable.filter(a => a.level <= level)
    .map(a => decorateAction(a, timed, bank)).sort(cmpAction);
  const currentBest = unlocked[0] || null;
  const bestAffordable = unlocked.find(a => a.materials_ok) || null;

  let nextThreshold = null;
  const candidates = rankable.filter(a => a.level > level && a.level <= MAX_LEVEL)
    .map(a => ({ a, metric: metricOf(a, timed) }));
  if (currentBest) {
    const better = candidates.filter(x => x.metric > currentBest.metric + 1e-9)
      .sort((x, y) => (x.a.level - y.a.level) || (y.metric - x.metric));
    if (better.length) {
      const minLevel = better[0].a.level;
      const atLevel = better.filter(x => x.a.level === minLevel)
        .map(x => decorateAction(x.a, timed, bank)).sort(cmpAction);
      const target = atLevel[0];
      nextThreshold = {
        level: minLevel,
        action: target,
        metric: target.metric,
        metric_unit: target.metric_unit,
        gain_percent: pctChange(target.metric, currentBest.metric),
      };
    }
  } else if (candidates.length) {
    // No action unlocked yet: the first level with any action is the threshold.
    const minLevel = Math.min(...candidates.map(x => x.a.level));
    const atLevel = candidates.filter(x => x.a.level === minLevel)
      .map(x => decorateAction(x.a, timed, bank)).sort(cmpAction);
    const target = atLevel[0];
    nextThreshold = { level: minLevel, action: target, metric: target.metric,
      metric_unit: target.metric_unit, gain_percent: null };
  }

  return {
    skill, label: core.SKILL_ZH[skill] || skill, level,
    supported: true, category: 'skilling',
    metric: timed ? 'xp_per_hour' : 'xp_per_action',
    metric_basis: timed ? 'official_action_ms' : 'no_action_duration_in_official_calculator',
    current_best: currentBest,
    best_affordable: bestAffordable,
    next_threshold: nextThreshold,
    page: page.page,
    source: doc.source,
    build: doc.build,
    synced_at: doc.synced_at,
    notes: [
      '只比较官网技能计算器中已解锁、非任务类动作。',
      timed ? '按官网 data-action-ms 计算 XP/小时；未计经验加成、药水、道具、多产等。'
        : '官网计算器没有提供固定动作时长（data-action-ms 为空），无法换算 XP/小时，只能按 XP/次 比较。',
      'materials_ok 表示当前银行至少够执行 1 次该动作（只看 ingredients，未考虑装备/工具）。',
    ],
  };
}

/** Combat skill: official simulator, plus first future level where a different, better monster becomes best. */
function analyzeCombat(skill, st) {
  let base;
  try {
    base = recommendMonster.buildInput(skill, st);
  } catch (e) {
    return {
      skill, label: core.SKILL_ZH[skill] || skill,
      level: (((st.skills || {})[skill]) || {}).level ?? null,
      supported: false, category: 'combat',
      reason: `无法构建官方战斗模拟器输入（可能需要本地存档）：${e.message || e}`,
    };
  }
  const currentLevel = Number((((st.skills || {})[skill]) || {}).level ?? base.levels[skill] ?? 1);
  base.levels = { ...base.levels, [skill]: currentLevel };
  let out;
  try {
    out = evaluateMonsters(base);
  } catch (e) {
    return {
      skill, label: core.SKILL_ZH[skill] || skill, level: currentLevel,
      supported: false, category: 'combat',
      reason: `官方战斗模拟器无法计算 ${skill}：${e.message || e}`,
    };
  }
  const currentBest = out.best || null;
  let nextThreshold = null;
  if (currentBest && currentLevel < MAX_LEVEL) {
    for (let L = currentLevel + 1; L <= MAX_LEVEL; L++) {
      const inp = { ...base, levels: { ...base.levels, [skill]: L } };
      let o;
      try {
        o = evaluateMonsters(inp);
      } catch (e) {
        break;
      }
      const b = o.best;
      if (!b) continue;
      if (b.monster_id !== currentBest.monster_id && b.xp_per_hour > currentBest.xp_per_hour) {
        nextThreshold = {
          level: L,
          monster_id: b.monster_id,
          monster_name: b.monster_name,
          area_id: b.area_id,
          area_name: b.area_name,
          combat_level: b.combat_level,
          xp_per_hour: b.xp_per_hour,
          can_idle: b.can_idle,
          gain_percent: pctChange(b.xp_per_hour, currentBest.xp_per_hour),
        };
        break;
      }
    }
  }
  return {
    skill, label: core.SKILL_ZH[skill] || skill, level: currentLevel,
    supported: true, category: 'combat',
    metric: 'xp_per_hour',
    stance: out.stance,
    current_best: currentBest,
    next_threshold: nextThreshold,
    source: out.source,
    build: out.build,
    evaluated: out.evaluated,
    notes: [
      '目标技能 XP/小时来自官网战斗模拟器（当前存档的装备、食物、箭袋与银行库存；未计药水/祈祷/工具带/经验加成）。',
      '排序优先官网 canIdle === true 的安全怪，再按 XP/h。',
      '进阶阈值只把目标技能等级逐级提高到下一等级重算；其他技能等级、装备、食物与已解锁非等级区域保持不变。',
      '无更优切换目标时 next_threshold 为 null。',
    ],
  };
}

/** Analyze one goal (skill id or Chinese alias). Read-only. */
function analyze(rawSkill, opts = {}) {
  const doc = loadActions();
  const actionKeys = Object.keys(doc.skills || {});
  const raw = String(rawSkill || '').trim();
  const resolved = core.resolveSkill(raw) ||
    actionKeys.find(k => k.toLowerCase() === raw.toLowerCase()) || null;
  if (!resolved) {
    return {
      skill: raw, supported: false, category: 'unknown',
      reason: `未知技能：${rawSkill}。可用英文技能名或中文名（如 Ranged/远程、Farming/农务、Ranching/畜牧）。`,
      available_skills: actionKeys,
    };
  }
  const st = opts.state || core.readState();
  let res;
  if (COMBAT_SKILLS.has(resolved)) res = analyzeCombat(resolved, st);
  else res = analyzeSkilling(resolved, st);
  res.generated_at = nowStr();
  res.game = {
    alive: Boolean(st.alive),
    save_time: st.save_time ?? null,
    age_s: st.age_s ?? null,
  };
  return res;
}

function metricText(item, metric) {
  if (metric === 'xp_per_hour') {
    const success = Number(item.success_chance);
    const extra = Number.isFinite(success)
      ? `，成功率 ${fmtNum(success * 100)}%` : '';
    return `${fmtNum(item.metric)} XP/h（单次期望 ${fmtNum(item.xp)} XP，` +
      `${fmtNum((item.action_ms || 0) / 1000)} 秒${extra}）`;
  }
  return `${fmtNum(item.metric)} XP/次`;
}

function actionText(a) {
  const product = a.product && a.product !== a.name ? `（产物：${a.product}）` : '';
  return `${a.name}${product}`;
}

/** Human-readable Chinese report for the CLI. */
function formatResult(res) {
  const lines = [];
  const label = res.label ? `${res.label}（${res.skill}）` : String(res.skill || '');
  if (!res.supported) {
    lines.push(`目标：${label}`);
    lines.push(`当前无法计算：${res.reason}`);
    return lines.join('\n');
  }
  lines.push(`目标：${label}当前 Lv${res.level}`);
  if (res.category === 'combat') {
    const b = res.current_best;
    if (b) {
      lines.push(`当前最有效率：${b.monster_name}（${b.area_name}，Lv${b.combat_level}）— ` +
        `${fmtNum(b.xp_per_hour)} XP/h${b.can_idle ? '（可挂机安全）' : '（不可挂机，风险自负）'}`);
    } else {
      lines.push('当前最有效率：未找到可评估的目标');
    }
    const n = res.next_threshold;
    if (n) {
      lines.push(`下一个进阶阈值：Lv${n.level} 起 → ${n.monster_name}（${n.area_name}，Lv${n.combat_level}）` +
        ` — ${fmtNum(n.xp_per_hour)} XP/h${n.can_idle ? '（可挂机）' : ''}` +
        `${n.gain_percent !== null && n.gain_percent !== undefined ? `，约 +${fmtNum(n.gain_percent)}%` : ''}`);
    } else {
      lines.push('下一个进阶阈值：当前数据范围内没有更高效率的切换目标');
    }
    lines.push('口径：' + res.notes[0]);
    lines.push('假设：' + res.notes[2]);
    lines.push(`来源：${res.source}（build ${res.build}；本次评估 ${res.evaluated} 个目标）`);
    return lines.join('\n');
  }

  // skilling
  const timed = res.metric === 'xp_per_hour';
  const basisLabel = timed ? 'XP/h' : 'XP/次';
  const b = res.current_best;
  const thieving = res.metric_basis === 'official_target_stats_and_current_stealth';
  if (b) {
    lines.push(`当前最优（${basisLabel}，${thieving ? '结合当前隐匿与官方目标参数' : '按等级解锁'}）：` +
      `${actionText(b)} — ${metricText(b, res.metric)}`);
    if (res.guard_best && res.guard_best.id !== b.id) {
      lines.push(`值守可自动执行的最优（仅已校准模板）：${actionText(res.guard_best)} — ` +
        `${metricText(res.guard_best, res.metric)}`);
    } else if (res.guard_best) {
      lines.push('值守状态：当前最优已有已校准的动作模板，可直接执行。');
    } else if (res.skill === 'Thieving') {
      lines.push('值守状态：当前没有已校准的可用盗窃动作模板。');
    }
    const aff = res.best_affordable;
    if (!b.ingredients || !b.ingredients.length) {
      lines.push('材料：无需材料');
    } else if (aff && aff.id !== b.id) {
      lines.push(`按当前银行材料可立即执行：${actionText(aff)} — ${metricText(aff, res.metric)}`);
      lines.push(`（等级最优动作需要：${b.ingredients.map(i => `${i.item} ×${fmtNum(i.quantity)}`).join('、')}；` +
        `当前银行不足：${b.missing.join('、')}）`);
    } else if (b.materials_ok) {
      lines.push('材料：当前银行足够立即执行');
    } else if (!aff) {
      lines.push(`材料：当前银行没有任何已解锁动作所需的完整材料；等级最优动作缺少 ${b.missing.join('、')}`);
    }
  } else {
    lines.push('当前最优：当前等级还没有已解锁的可比较动作');
  }
  const n = res.next_threshold;
  if (n) {
    lines.push(`下一个进阶阈值（${basisLabel}）：Lv${n.level} ${thieving ? '起最优切换为' : '解锁'} ` +
      `${actionText(n.action)} — ` +
      `${metricText(n.action, res.metric)}` +
      `${n.gain_percent !== null && n.gain_percent !== undefined ? `（比当前的最优动作约 +${fmtNum(n.gain_percent)}%）` : ''}`);
  } else {
    lines.push(`下一个进阶阈值（${basisLabel}）：当前数据范围内没有更高效率的新动作`);
  }
  lines.push(timed
    ? '口径：按官网计算器 data-action-ms 计算 XP/h；只比较已解锁且非任务类动作；未计经验加成、道具、多产。'
    : '口径：官网计算器未提供固定动作时长（data-action-ms 为空），无法换算 XP/h，只能按 XP/次 排序；只比较已解锁且非任务类动作。');
  lines.push(`来源：${res.page}（build ${res.build}）`);
  return lines.join('\n');
}

function main(argv = process.argv.slice(2)) {
  const json = argv.includes('--json');
  const raw = argv.find(a => !a.startsWith('-'));
  if (!raw) {
    console.error('用法：node scripts/advisor.mjs <Skill> [--json]');
    console.error('示例：node scripts/advisor.mjs Ranged；node scripts/advisor.mjs 农务 --json');
    return 2;
  }
  let res;
  try {
    res = analyze(raw);
  } catch (e) {
    res = { skill: raw, supported: false, category: 'error',
      reason: String(e && e.message ? e.message : e) };
  }
  console.log(json ? JSON.stringify(res, null, 2) : formatResult(res));
  return res.category === 'unknown' ? 2 : 0;
}

export { analyze, formatResult, analyzeCombat, analyzeSkilling, loadActions, MAX_LEVEL };

const isMain = Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  process.exitCode = main(process.argv.slice(2));
}
