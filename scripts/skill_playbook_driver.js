'use strict';
/**
 * Skill-level playbook resolver.
 *
 * `data/ui_map.json → playbooks` contains one high-level playbook per skill
 * (cutting, mining, fishing, cooking, smithing, fletching, thieving, ranged).
 * Concrete UI templates (which tree / recipe / NPC to click, stop steps,
 * equip steps) live inside that skill's `actions` / `stop` / `equip` catalog.
 *
 * The planner asks for a high-level playbook plus an intent
 * (train / produce / stop / equip) and optional item. This module resolves
 * that request against the official skill action table + save state and
 * returns the concrete playbook (steps + save verification) for the runner.
 */
const fs = require('node:fs');
const path = require('node:path');
const weaponTypes = require('./weapon_types');
const COMBAT_UI_ZH = require('../data/combat_ui_zh.json');

const SKILL_ACTIONS = path.join(__dirname, 'game_data', 'skill_actions.json');
let skillActionsCache = null;

function skillActions() {
  if (!skillActionsCache) {
    skillActionsCache = JSON.parse(fs.readFileSync(SKILL_ACTIONS, 'utf8'));
  }
  return skillActionsCache.skills || {};
}

function stopPlaybook(meta, name, state = null) {
  const stop = meta.stop;
  if (!stop || !Array.isArray(stop.steps) || !stop.steps.length) {
    throw new Error(`${name} 没有配置 stop 模板`);
  }
  const steps = stop.steps.map(step => ({
    ...step,
    ...(Array.isArray(step.xy) ? { xy: [...step.xy] } : {}),
  }));
  const active = String((((state || {}).active || {}).action) || '');
  // A skill page may need a different navigation (for example scrolling a
  // target list) for one action. `overrides` replaces the complete stop step
  // list for that active action instead of only swapping the final click.
  const override = stop.overrides && typeof stop.overrides === 'object'
    ? stop.overrides[active] : undefined;
  if (override !== undefined) {
    if (!Array.isArray(override) || !override.length) {
      throw new Error(`${name} 的 ${active} 停止步骤必须是非空数组`);
    }
    return {
      label: `${meta.label || name}·停止`,
      expect_idle: true,
      steps: override.map(step => ({
        ...step,
        ...(Array.isArray(step.xy) ? { xy: [...step.xy] } : {}),
      })),
    };
  }
  // Some skills keep several locations in one skill page (e.g. thieving's
  // Seashade Port vs Farmer's Market). `routes` lets an action override every
  // click of the stop template (location navigation AND the final stop button)
  // instead of only the last click like `buttons` does.
  const route = stop.routes && typeof stop.routes === 'object' ? stop.routes[active] : undefined;
  if (route !== undefined) {
    if (!Array.isArray(route)) throw new Error(`${name} 的 ${active} 停止路线必须是坐标数组`);
    const clickSteps = steps.filter(step => step.op === 'click' && Array.isArray(step.xy));
    if (route.length !== clickSteps.length) {
      throw new Error(`${name} 的 ${active} 停止路线点击次数(${route.length})与 stop 模板(${clickSteps.length})不一致`);
    }
    route.forEach((xy, n) => {
      if (!Array.isArray(xy) || xy.length !== 2 || !xy.every(Number.isFinite)) {
        throw new Error(`${name} 的 ${active} 停止路线第 ${n + 1} 个坐标无效`);
      }
      clickSteps[n].xy = [xy[0], xy[1]];
    });
    return {
      label: `${meta.label || name}·停止`,
      expect_idle: true,
      steps,
    };
  }
  if (stop.buttons && typeof stop.buttons === 'object') {
    if (active && !Array.isArray(stop.buttons[active])) {
      throw new Error(`${name} 未配置当前动作 ${active} 的停止按钮`);
    }
    if (Array.isArray(stop.buttons[active])) {
      let lastClick = -1;
      for (let i = steps.length - 1; i >= 0; i--) {
        if (steps[i].op === 'click' && Array.isArray(steps[i].xy)) {
          lastClick = i;
          break;
        }
      }
      if (lastClick < 0) throw new Error(`${name} 的 stop 模板缺少停止点击步骤`);
      steps[lastClick].xy = [...stop.buttons[active]];
    }
  }
  return {
    label: `${meta.label || name}·停止`,
    expect_idle: true,
    steps,
  };
}

function inferObserve(steps) {
  // Generic control region around the final click. Entry-specific `observe`
  // wins when calibration wants a larger/name-bearing region.
  let click = null;
  for (let i = (steps || []).length - 1; i >= 0; i--) {
    if (steps[i] && steps[i].op === 'click' && Array.isArray(steps[i].xy)) {
      click = steps[i].xy;
      break;
    }
  }
  if (!click) return null;
  if (!Number.isFinite(Number(click[0])) || !Number.isFinite(Number(click[1]))) return null;
  const w = 180, h = 60;
  const x = Math.max(0, Math.min(1920 - w, Math.round(Number(click[0]) - w / 2)));
  const y = Math.max(0, Math.min(1080 - h, Math.round(Number(click[1]) - h / 2)));
  return { region: [x, y, w, h], search_margin: 8, min_score: 0.95, auto: true };
}

function concreteFromEntry(meta, name, key, entry, choice = null) {
  if (!entry || !Array.isArray(entry.steps) || !entry.steps.length) {
    throw new Error(`${name} 的动作模板 ${key} 缺少 steps`);
  }
  const out = {
    label: `${meta.label || name}·${entry.label || (entry.item ? `${entry.item}（${key}）` : key)}`,
    expect_entity: meta.expect_entity || meta.skill || '',
    match: entry.match || [],
    steps: entry.steps,
    source: { skill: meta.skill || '', action: key, item: entry.item || null },
  };
  if (entry.expect_skill_xp) out.expect_skill_xp = entry.expect_skill_xp;
  if (choice) {
    out.source.xp_per_hour = choice.xp_per_hour ?? null;
    out.source.success_chance = choice.success_chance ?? null;
    out.source.stealth = choice.stealth ?? null;
    out.source.selection = choice;
  }
  const observe = entry.observe && typeof entry.observe === 'object'
    ? entry.observe : inferObserve(entry.steps);
  if (observe) {
    out.ui_template = {
      skill: meta.skill || '',
      action: key,
      observe,
    };
  }
  return out;
}

function findEntryByItem(meta, item) {
  for (const [key, entry] of Object.entries(meta.actions || {})) {
    if (key === item || (entry && entry.item === item)) return [key, entry];
  }
  return null;
}

/**
 * Pick the best calibrated training action. Ordinary skills use the official
 * skill action table + current save level. Thieving additionally uses the
 * official target parameters and the character's real toolbelt-derived state:
 * expected XP/hour = success * XP per success / expected attempt time.
 *
 * There is no per-NPC preference and no train_exclude flag.
 */
function selectTrainAction(meta, state) {
  const skill = meta.skill;
  if (skill === 'Thieving') {
    const policy = require('./thieving_policy');
    const calibrated = new Set(Object.keys(meta.actions || {}));
    const ranking = policy.rankTargets(state, { calibrated })
      .filter(row => row.ui_calibrated);
    const best = policy.pickTrainingTarget(ranking);
    if (!best) return null;
    return {
      key: best.id,
      entry: meta.actions[best.id],
      act: best,
      score: best.xp_per_hour,
      metrics: { ...best, stealth: policy.effectiveStats(state).stealth },
    };
  }
  const official = (skillActions()[skill] || {}).actions || [];
  const level = Math.trunc(Number((((state || {}).skills || {})[skill] || {}).level) || 1);
  const candidates = [];
  for (const [key, entry] of Object.entries(meta.actions || {})) {
    const act = official.find(a => a.id === key);
    if (!act) continue;
    if (Number(act.level) > level) continue;
    if (/quest/i.test(String(act.category || ''))) continue;
    const xph = Number(act.action_ms) > 0
      ? (Number(act.xp) || 0) / Number(act.action_ms) * 3600000
      : (Number(act.xp) || 0);
    candidates.push({ key, entry, act, score: xph });
  }
  candidates.sort((a, b) => (b.score - a.score) || String(a.key).localeCompare(String(b.key)));
  return candidates[0] || null;
}

function resolveCombat(uiMap, name, meta, request, st) {
  const intent = request.intent || 'run';
  if (intent === 'stop') return stopPlaybook(meta, name, st);
  if (meta.require_weapon_kind) {
    const weapon = String(((((st || {}).equipment || {}).Equipment || {}).Weapon) || '');
    const type = weaponTypes.weaponTypeOf(weapon);
    const ok = meta.require_weapon_kind === 'magic'
      ? weaponTypes.isMagicWeapon(weapon)
      : weaponTypes.isMeleeWeapon(weapon);
    if (!ok) {
      const need = meta.require_weapon_kind === 'magic' ? '法杖或魔杖（Staff/Wand）' : '近战武器';
      throw new Error(`${name} 需要 ${need}；当前武器 ${weapon || '空'}（类型 ${type || '未知'}）。` +
        '请先切换配装（node scripts/runner.js loadout <配装名>）；自动训练任务会按 UI 模板先切换。');
    }
  }
  if (intent === 'equip') {
    const gameDataDriver = require('./game_data_driver');
    const choice = uiMap.consumableChoice || null;
    let selected = choice && choice.selected ? { ...choice.selected } : null;
    if (request.item && (!selected || selected.item !== request.item)) {
      selected = { item: request.item };
    }
    if (!selected || !selected.item) {
      selected = { item: (request.item || 'CopperArrows') };
    }
    const base = meta.equip;
    if (!base || !Array.isArray(base.steps) || !base.steps.length) {
      throw new Error(`${name} 缺少 equip 模板`);
    }
    const searchText = request.search_text || gameDataDriver.searchTextForItem(selected.item) ||
      (selected.item === 'CopperArrows' ? '铜制箭' : null);
    if (!searchText) throw new Error(`官方技能动作表缺少 ${selected.item} 的中文名，无法装弹`);
    return gameDataDriver.buildEquipPlaybook(selected, base, searchText);
  }
  if (intent === 'produce' || (request.item && intent !== 'train')) {
    const found = findEntryByItem(meta, request.item || request.action_id);
    if (!found) throw new Error(`${name} 未校准产出 ${request.item || request.action_id || '?'}`);
    return concreteFromEntry(meta, name, found[0], found[1]);
  }
  if (request.item || request.action_id) {
    const found = request.action_id && meta.actions && meta.actions[request.action_id]
      ? [request.action_id, meta.actions[request.action_id]]
      : findEntryByItem(meta, request.item);
    if (!found) throw new Error(`${name} 未校准训练动作 ${request.action_id || request.item}`);
    return concreteFromEntry(meta, name, found[0], found[1]);
  }
  if (meta.train_fixed && meta.actions && meta.actions[meta.train_fixed]) {
    return concreteFromEntry(meta, name, meta.train_fixed, meta.actions[meta.train_fixed]);
  }
  const gameDataDriver = require('./game_data_driver');
  const recommendSkill = meta.recommend_skill || 'Ranged';
  let out = (uiMap.combatRecommendations || {})[recommendSkill] || null;
  if (!out && recommendSkill === 'Ranged') out = uiMap.rangedRecommendation || null;
  if (!out) {
    try {
      // Evaluate every unlocked combat area. The old area_ids whitelist
      // silently restricted melee training to two early zones and made the
      // displayed "optimal" monster incorrect.
      out = require('./recommend_monster').recommend(recommendSkill, st, false, {});
    } catch (e) {
      throw new Error(`${recommendSkill} 推荐计算失败：${e.message || e}`);
    }
  }
  if (!out || !out.best) throw new Error(`官方模拟没有给出可用的 ${recommendSkill} 训练目标`);
  const pb = gameDataDriver.buildTrainPlaybook(out.best, meta, uiMap.combat_selector, out.stance);
  if (meta.skill && meta.skill !== 'Ranged') {
    pb.label = pb.label.replace(/^远程/, meta.label || meta.skill);
    pb.source = { ...(pb.source || {}), skill: meta.skill };
  }
  const side = pb.steps.findIndex(s => s.op === 'click' && Array.isArray(s.xy) &&
    s.xy[0] === 45 && s.xy[1] === 244);
  let insertAt = side >= 0 ? side + 1 : 0;
  if (Array.isArray(meta.train_pre_steps) && meta.train_pre_steps.length) {
    const pre = meta.train_pre_steps.map(step => ({
      ...step,
      ...(Array.isArray(step.xy) ? { xy: [...step.xy] } : {}),
    }));
    pb.steps.splice(insertAt, 0, ...pre);
    insertAt += pre.length;
    pb.label = `${pb.label} · ${meta.train_pre_steps_label || '开战前步骤'}`;
  }
  // There is no stance policy in ui_map or in this driver: choose_monster has
  // already selected the best official stance for the target skill and the
  // currently equipped weapon. Here we only map that official stance id to
  // its localized UI label and click it when the weapon offers a real choice.
  // Single-stance weapons need no click (and may not expose a selectable row).
  const weaponStances = Array.isArray(out.weapon_stances) ? out.weapon_stances : [];
  if (weaponStances.length > 1) {
    const stanceId = out.stance;
    const stanceLabel = stanceId && COMBAT_UI_ZH.stances && COMBAT_UI_ZH.stances[stanceId];
    if (!stanceId || !stanceLabel) {
      throw new Error(`无法把动态计算的姿态 ${stanceId || '?'} 映射为 UI 标签`);
    }
    const stanceUi = uiMap.combat_stance;
    if (!stanceUi || !Array.isArray(stanceUi.region) || stanceUi.region.length !== 4) {
      throw new Error('ui_map.combat_stance 缺少校准区域，无法执行动态姿态');
    }
    pb.steps.splice(insertAt, 0, {
      op: 'ocr_click', text: stanceLabel, region: stanceUi.region.slice(0, 4),
      scale: stanceUi.scale || 3, wait: 0.3,
    });
    pb.label = `${pb.label} · 动态姿态：${stanceLabel}（${stanceId}）`;
    pb.source = { ...(pb.source || {}), stance: stanceId, stance_label: stanceLabel };
  }
  return pb;
}

function resolveLoadout(uiMap, name) {
  const key = name.slice('loadout:'.length);
  const meta = ((uiMap || {}).loadouts || {})[key];
  if (!meta) throw new Error(`ui_map 缺少 loadout 模板: ${key}`);
  if (!Array.isArray(meta.steps) || !meta.steps.length) {
    throw new Error(`loadout ${key} 缺少切换步骤`);
  }
  const steps = meta.steps.map(step => ({
    ...step,
    ...(Array.isArray(step.xy) ? { xy: [...step.xy] } : {}),
  }));
  return {
    label: meta.label || `切换配装（${key}）`,
    steps,
    expect_loadout: key,
    expect_weapon_kind: meta.weapon_kind || null,
    source: { skill: 'Loadout', action: key },
  };
}

function resolveFoodSelect(uiMap, request) {
  const selector = request.selector || (request.skill && request.skill === 'Agility' ? 'Agility' :
    request.skill === 'Thieving' ? 'Thieving' : 'combat');
  const tpl = (((uiMap || {}).food_select) || {})[selector];
  if (!tpl) throw new Error(`ui_map.food_select 缺少 ${selector} 模板`);
  const item = request.item;
  const search = request.search_text || item;
  if (!item) throw new Error('food_select 缺少目标食物');
  const steps = [
    { op: 'click', xy: copyXy(tpl.page_xy), wait: 0.8 },
    { op: 'click', xy: copyXy(tpl.slot_xy), wait: 0.8 },
    { op: 'click', xy: copyXy(tpl.search_xy), wait: 0.3 },
    { op: 'type', text: String(search), gap: 0.08, wait: 0.7 },
    { op: 'click', xy: copyXy(tpl.result_xy), wait: 0.8 },
    { op: 'click', xy: copyXy(tpl.close_xy), wait: 0.5 },
  ];
  return {
    label: `切换食物槽（${request.skill || selector}）→ ${item}`,
    steps,
    expect_food: item,
    expect_food_skill: request.skill || null,
    source: { skill: 'Food', action: item, selector },
  };
}

function copyXy(xy) {
  if (!Array.isArray(xy) || xy.length !== 2) throw new Error('food_select 模板坐标无效');
  return [Number(xy[0]), Number(xy[1])];
}

function resolveSkilling(uiMap, name, meta, request, st) {
  const intent = request.intent || 'run';
  if (intent === 'stop') return stopPlaybook(meta, name, st);
  if (request.action_id && meta.actions && meta.actions[request.action_id]) {
    return concreteFromEntry(meta, name, request.action_id, meta.actions[request.action_id]);
  }
  if (request.item) {
    const found = findEntryByItem(meta, request.item);
    if (!found) throw new Error(`${name} 未校准产出 ${request.item}`);
    return concreteFromEntry(meta, name, found[0], found[1]);
  }
  const best = selectTrainAction(meta, st);
  if (!best) throw new Error(`${name} 没有当前等级可用且已校准的训练动作`);
  return concreteFromEntry(meta, name, best.key, best.entry, best.metrics || null);
}

/**
 * Resolve a high-level skill playbook name + action request into a concrete
 * playbook. A legacy concrete ui_map entry (explicit steps, no handler) is
 * returned as-is so tests/old local overrides keep working.
 */
function resolve(uiMap, name, request, state) {
  if (typeof name === 'string' && name.startsWith('loadout:')) {
    return resolveLoadout(uiMap, name);
  }
  if (name === 'food_select') return resolveFoodSelect(uiMap, request || {});
  const meta = ((uiMap || {}).playbooks || {})[name];
  if (!meta) throw new Error(`ui_map 缺少 playbook: ${name}`);
  const req = request && typeof request === 'object' ? request : {};
  if (!meta.handler && Array.isArray(meta.steps) && meta.steps.length) return meta;
  if (meta.handler === 'combat' || name === 'ranged') return resolveCombat(uiMap, name, meta, req, state);
  if (meta.handler === 'skilling' || meta.handler === 'thieving' || meta.actions) {
    return resolveSkilling(uiMap, name, meta, req, state);
  }
  throw new Error(`playbook ${name} 无法解析（缺少 handler/actions）`);
}

/** Expected action-match for a fallback playbook, optionally narrowed by item. */
function matchFor(uiMap, name, node = {}) {
  const pb = ((uiMap || {}).playbooks || {})[name] || {};
  const em = node.entity_match !== undefined
    ? node.entity_match
    : (pb.expect_entity ? [pb.expect_entity] : []);
  let am = node.action_match;
  if (am === undefined) {
    am = pb.match || [];
    if (node.action_id && pb.actions && pb.actions[node.action_id]) {
      am = (pb.actions[node.action_id] || {}).match || am;
    } else if (node.item) {
      const found = findEntryByItem(pb, node.item);
      if (found) am = (found[1] || {}).match || am;
    }
  }
  return [em || [], am || []];
}

module.exports = {
  resolve, selectTrainAction, findEntryByItem, matchFor, skillActions,
};
