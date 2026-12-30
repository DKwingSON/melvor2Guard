'use strict';
/**
 * Build the training playbook at runtime from official game data + save state.
 * Node.js port of scripts/game_data_driver.py.
 *
 * No monster choice, monster level gate or per-monster coordinate is stored in
 * plans.json. This module asks recommend_monster (which evaluates every monster
 * with the combat formulas synced from melvor2.com) for the optimal safe target,
 * then maps its official area/monster list index onto the combat selector UI.
 */
const fs = require('node:fs');
const path = require('node:path');
const recommendMonster = require('./recommend_monster');
const { nowStr, deepCopy } = require('./util');

const HERE = __dirname;
const ROOT = path.dirname(HERE);
const STATE = path.join(ROOT, '.runtime');
const PLANS = path.join(ROOT, 'data', 'plans.json');
const SKILL_ACTIONS = path.join(HERE, 'game_data', 'skill_actions.json');
const COMBAT_UI_ZH = path.join(ROOT, 'data', 'combat_ui_zh.json');

function officialTables() {
  return recommendMonster.officialTables();
}

let combatUiCache = null;

/** Chinese UI labels used only to locate area/monster cards by OCR. */
function combatUiLabels() {
  if (!combatUiCache) combatUiCache = JSON.parse(fs.readFileSync(COMBAT_UI_ZH, 'utf8'));
  return combatUiCache;
}

/**
 * Resolve a monster goal argument (official id, localized UI label or English
 * display name) against the synced official monster table. The returned UI
 * label is what the combat selector OCR clicks; null means that monster card
 * cannot be located safely.
 */
function resolveMonster(input) {
  const want = String(input || '').trim();
  if (!want) return null;
  const labels = combatUiLabels().monsters || {};
  const list = recommendMonster.officialMonsters();
  let mon = list.find(x => x.id === want);
  if (!mon) mon = list.find(x => labels[x.id] === want);
  if (!mon) mon = list.find(x => String(x.name || '').toLowerCase() === want.toLowerCase());
  if (!mon) return null;
  return {
    monster_id: mon.id,
    monster_name: mon.name,
    monster_zh: labels[mon.id] || null,
    combat_level: mon.combat_level,
    demo_locked: Boolean(mon.demo_locked),
  };
}

/**
 * Build the combat-opening steps from the recommended monster. The area and
 * monster lists are ordered by the local UI (not by the official data arrays)
 * and vary in height when locked areas show requirements, so never derive a
 * row coordinate from an array index. Select the calibrated category tab and
 * the visible Chinese area/monster labels instead.
 */
function buildTrainPlaybook(best, base = null, selector = null, stance = null) {
  const ui = selector || {};
  const labels = combatUiLabels();
  const categoryLabel = labels.categories && labels.categories[best.area_category];
  const areaLabel = labels.areas && labels.areas[best.area_id];
  const monsterLabel = labels.monsters && labels.monsters[best.monster_id];
  if (!categoryLabel) {
    throw new Error(`战斗区域类别 ${best.area_category} 缺少中文界面标签`);
  }
  if (!areaLabel) throw new Error(`战斗区域 ${best.area_id} 缺少中文界面标签`);
  if (!monsterLabel) throw new Error(`怪物 ${best.monster_id} 缺少中文界面标签`);
  const need = ['category_region', 'area_region', 'monster_region',
    'area_scroll_xy', 'monster_scroll_xy'];
  for (const key of need) {
    if (!Array.isArray(ui[key]) || ui[key].length < 2) {
      throw new Error(`ui_map.combat_selector 缺少校准项 ${key}`);
    }
  }
  const textScale = ui.text_scale || 3;
  const scrollNotches = ui.scroll_notches || 6;
  const maxScrolls = ui.max_scrolls ?? 15;
  const topRepeats = Math.max(1, Math.trunc(Number(ui.scroll_top_repeats) || 3));
  const closeXY = Array.isArray(ui.close_xy) ? ui.close_xy.slice(0, 2) : [1808, 148];
  const eatXY = Array.isArray(ui.eat_xy) ? ui.eat_xy.slice(0, 2) : [795, 988];
  const areaXY = ui.area_scroll_xy.slice(0, 2);
  const monsterXY = ui.monster_scroll_xy.slice(0, 2);
  const fightX = Number.isFinite(Number(ui.fight_x)) ? Number(ui.fight_x) : 1701;
  const steps = [
    { op: 'click', xy: (ui.combat_page_xy || [45, 244]).slice(0, 2), wait: 1.0 },
  ];
  for (let i = 0; i < 5; i++) steps.push({ op: 'click', xy: eatXY.slice(), wait: 0.15 });
  steps.push(
    { op: 'click', xy: eatXY.slice(), wait: 0.4 },
    { op: 'click', xy: (ui.area_open_xy || [1160, 995]).slice(0, 2), wait: 1.2 },
    {
      op: 'ocr_click_any', texts: [categoryLabel],
      region: ui.category_region.slice(0, 4), scale: ui.category_scale || textScale,
      contains: true, wait: 0.8,
    },
    { op: 'move', xy: areaXY.slice(), wait: 0.1 },
  );
  // Do not assume a single wheel event reaches the top: the modal remembers
  // its previous scroll offset, and locked Slayer cards are much taller.
  for (let i = 0; i < topRepeats; i++) {
    steps.push({ op: 'wheel', xy: areaXY.slice(), notches: 20, gap: 0.04, wait: 0.35 });
  }
  steps.push(
    {
      op: 'ocr_scroll_click', texts: [areaLabel],
      region: ui.area_region.slice(0, 4), scale: textScale, prefix: true,
      scroll_xy: areaXY.slice(), scroll_notches: scrollNotches,
      max_scrolls: maxScrolls, wait: 0.8, fail_close_xy: closeXY.slice(),
    },
    { op: 'move', xy: monsterXY.slice(), wait: 0.1 },
  );
  for (let i = 0; i < Math.min(topRepeats, 2); i++) {
    steps.push({ op: 'wheel', xy: monsterXY.slice(), notches: 20, gap: 0.04, wait: 0.4 });
  }
  steps.push(
    {
      op: 'ocr_scroll_click', texts: [monsterLabel],
      region: ui.monster_region.slice(0, 4), scale: textScale, prefix: true,
      scroll_xy: monsterXY.slice(), scroll_notches: scrollNotches,
      max_scrolls: maxScrolls, click_x: fightX,
      click_y_offset: ui.fight_y_offset ?? 10,
      wait: 0.4, fail_close_xy: closeXY.slice(),
    },
  );
  const pb = { ...(base || {}) };
  Object.assign(pb, {
    label: `远程·数据驱动自动开战：${best.area_name} → ${best.monster_name} ` +
      `(lv${best.combat_level}, ${best.xp_per_hour} XP/h)`,
    expect_entity: 'Combat',
    match: [best.monster_id, best.monster_name],
    steps,
    source: {
      url: 'https://melvor2.com/zh/', build: officialTables()[0].build,
      monster_id: best.monster_id, area_id: best.area_id,
      area_category: best.area_category, area_index: best.area_index,
      xp_per_hour: best.xp_per_hour,
      kill_time_s: best.kill_time_s, enemy_dps: best.enemy_dps,
      can_idle: best.can_idle, idle_verdict: best.idle_verdict,
      stance: stance || 'Accurate',
    },
  });
  return pb;
}

let chineseNames = null;

/** Chinese item names available in the official skill-calculator action tables. */
function itemChineseNames() {
  if (chineseNames) return chineseNames;
  const out = {};
  try {
    const data = JSON.parse(fs.readFileSync(SKILL_ACTIONS, 'utf8'));
    for (const skill of Object.values(data.skills || {})) {
      for (const action of (skill.actions || [])) {
        const text = String(action.product || action.name || '');
        const m = /[\u3400-\u9fff]/u.exec(text);
        if (m && action.id) out[action.id] = text.slice(m.index).trim();
      }
    }
  } catch (e) {
    // A missing/invalid official action table must turn into a clear UI error
    // before any click, not a guessed search term.
  }
  chineseNames = out;
  return out;
}

function chineseNameForItem(id) {
  return itemChineseNames()[id] || null;
}

/**
 * Bank search query for an item: the official Chinese display name without
 * its final character, so related results (e.g. arrows and arrowtips) are
 * both shown and the icon matcher has to identify the real item.
 */
function searchTextForItem(id) {
  const zh = chineseNameForItem(id);
  if (!zh) return null;
  const chars = Array.from(zh);
  return chars.length > 1 ? chars.slice(0, -1).join('') : zh;
}

/** Turn the calibrated base equip playbook into a data-driven item picker. */
function buildEquipPlaybook(selected, base, searchText) {
  if (!selected || !selected.item) throw new Error('缺少要装备的消耗品');
  if (!searchText) throw new Error(`官方技能动作表中没有 ${selected.item} 的中文名，无法填写银行搜索`);
  const pb = deepCopy(base || {});
  const steps = deepCopy(pb.steps || []);
  let sawType = false;
  let sawPick = false;
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    if (!step || typeof step !== 'object') continue;
    if (step.op === 'type' && !sawType) {
      step.text = searchText;
      step.wait = step.wait ?? 1.2;
      sawType = true;
    } else if (step.op === 'pick_icon' || step.op === 'pick_blue') {
      const pick = {
        op: 'pick_icon',
        item: selected.item,
        boxes: deepCopy(step.boxes),
        wait: step.wait ?? 0.8,
      };
      if (step.min_score !== undefined) pick.min_score = step.min_score;
      if (step.min_margin !== undefined) pick.min_margin = step.min_margin;
      steps[i] = pick;
      sawPick = true;
    }
  }
  if (!sawType) throw new Error('基础装备 playbook 缺少搜索文字步骤');
  if (!sawPick) throw new Error('基础装备 playbook 缺少官方图标识别步骤');
  Object.assign(pb, {
    label: `银行搜索「${searchText}」→ 官方图标识别 ${selected.item} → 装备至：弹药（不改变武器/护甲）`,
    expect_ammo: true,
    expect_item: selected.item,
    steps,
    source: {
      ...(pb.source || {}),
      url: 'https://melvor2.com/zh/', build: officialTables()[0].build,
      item_id: selected.item, xp_per_hour: selected.xp_per_hour,
      ammo_per_hour: selected.ammo_per_hour, monster_id: selected.monster_id,
      icon: 'official', icon_url: `https://melvor2.com/media/items/${selected.item}.webp`,
    },
    _dynamic_equip: true,
  });
  return pb;
}

/**
 * Compute the official-data recommendation for the current combat training
 * target and write .runtime/recommendation.json. The concrete steps (area,
 * monster, stance and, for Ranged, the greedy ammunition choice) are resolved
 * from that recommendation by scripts/skill_playbook_driver.js at execution
 * time; this function never replaces a top-level playbook.
 */
function injectDynamicTrain(uiMap, st, target = null, stateDir = STATE, options = {}) {
  const pbs = (uiMap || {}).playbooks || {};
  const onlyMonsters = options && Array.isArray(options.monster_ids)
    ? options.monster_ids.map(String).filter(Boolean) : [];
  const filtered = onlyMonsters.length > 0;
  if (uiMap) {
    uiMap.consumableChoice = null;
    uiMap.rangedRecommendation = null;
    uiMap.combatRecommendations = {};
  }
  const goalsPath = path.join(stateDir, 'goals.json');
  if (target === null && fs.existsSync(goalsPath)) {
    try {
      target = JSON.parse(fs.readFileSync(goalsPath, 'utf8')).target;
    } catch (e) {
      target = null;
    }
  }
  target = target || 'Ranged';
  const combatMeta = Object.values(pbs).find(pb =>
    pb && pb.handler === 'combat' && pb._dynamic && pb.skill === target);
  const supported = target === 'Ranged' || Boolean(combatMeta && combatMeta.recommend_skill === target);
  if (!supported) return [uiMap, null];
  const writeRec = (rec) => {
    fs.mkdirSync(stateDir, { recursive: true });
    fs.writeFileSync(path.join(stateDir, 'recommendation.json'),
      JSON.stringify(rec, null, 2), 'utf8');
    return rec;
  };
  try {
    // Deliberately no area whitelist/category filter for ordinary training:
    // the official simulator compares every unlocked combat area. A kill-count
    // stage passes its explicit monster filter instead.
    const recOptions = filtered ? { monster_ids: onlyMonsters } : {};
    if (target === 'Ranged') {
      // Give the official simulator every item that currently has a calibrated
      // producer. choose_monster.mjs keeps only real ammunition of the required
      // type whose requirements are met; the supply policy then decides which
      // of those have a viable recipe/production route. No arrow is hardcoded.
      const ids = new Set();
      for (const pb of Object.values(pbs)) {
        for (const entry of Object.values((pb && pb.actions) || {})) {
          if (entry && entry.item) ids.add(String(entry.item));
        }
      }
      if (ids.size) recOptions.ammo_candidate_ids = [...ids];
    }
    const out = recommendMonster.recommend(target, st, false, recOptions);
    const best = out.best || null;
    const survival = out.survival || null;
    if (best) {
      if (target === 'Ranged' && out.consumable_choice) out.consumable_choice.target = target;
      const selected = target === 'Ranged' &&
        out.consumable_choice && out.consumable_choice.selected;
      if (selected) {
        let plans = null;
        try { plans = JSON.parse(fs.readFileSync(PLANS, 'utf8')); } catch (e) { plans = null; }
        const ammoCfg = (((plans || {}).skills || {})[target] || {}).ammo || {};
        const equipPb = ammoCfg.equip_playbook || 'ranged';
        const searchText = searchTextForItem(selected.item);
        const basePb = equipPb === 'ranged' ? (pbs.ranged && pbs.ranged.equip) : pbs[equipPb];
        if (!searchText) {
          selected.ui_ready = false;
          selected.ui_error = `官方技能动作表缺少 ${selected.item} 的中文名`;
        } else if (!basePb || !Array.isArray(basePb.steps) || !basePb.steps.length) {
          selected.ui_ready = false;
          selected.ui_error = `缺少基础装备模板 ${equipPb}.equip`;
        } else {
          selected.equip_playbook = equipPb;
          selected.search_text = searchText;
          selected.ui_ready = true;
        }
      }
      if (uiMap) {
        if (target === 'Ranged') uiMap.consumableChoice = out.consumable_choice || null;
      }
    }
    if (uiMap && (best || filtered || survival)) {
      uiMap.combatRecommendations[target] = out;
      if ((best || survival) && target === 'Ranged') uiMap.rangedRecommendation = out;
    }
    const rec = {
      updated: nowStr(), source: out.source, build: out.build, target,
      stance: out.stance, weapon_stances: out.weapon_stances || [], best,
      ranking: Array.isArray(out.ranking) ? out.ranking.slice(0, 10) : [],
      evaluated: out.evaluated,
      consumable_choice: out.consumable_choice || null,
      survival,
    };
    if (best || filtered || survival) {
      writeRec(rec);
      return [uiMap, rec];
    }
  } catch (e) {
    console.error('[WARN] dynamic train recommendation failed: %s', e && e.message ? e.message : e);
    if (filtered) {
      // A kill-count stage must not inherit a previous stage's recommendation
      // file when the filtered evaluation fails.
      const rec = {
        updated: nowStr(), target, best: null, ranking: [], evaluated: 0,
        error: String(e && e.message ? e.message : e),
      };
      writeRec(rec);
      return [uiMap, rec];
    }
  }
  return [uiMap, null];
}

module.exports = {
  officialTables, buildTrainPlaybook, buildEquipPlaybook,
  resolveMonster,
  chineseNameForItem, searchTextForItem, injectDynamicTrain,
};
