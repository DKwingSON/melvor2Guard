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

// Combat selector layout constants (measured UI geometry, not a monster table):
// area list: first area y=372, row step 43; monster list: first row y=328 (top),
// row step 208, 6 wheel notches shift ~374px (62.333px/notch), fight button x=1701.
const LAYOUT = {
  area_first_y: 372, area_step: 43,
  monster_first_y: 328, monster_step: 208,
  wheel_notches: 6, wheel_shift: 374.0, fight_x: 1701,
  // Center of the first category tab ("战斗区域") in the area selector.
  // The gap to the next tab starts at x≈909, so the old x=915 missed it.
  area_category_xy: [850, 148],
};

function officialTables() {
  return recommendMonster.officialTables();
}

/**
 * Combat areas that actually contain monsters, in official data order —
 * matches the in-game combat area selector order.
 */
function areaPositions() {
  const [manifest] = officialTables();
  const src = fs.readFileSync(path.join(HERE, 'game_data', manifest.combat_module), 'utf8');
  const blocks = [];
  for (const m of src.matchAll(/JSON\.parse\(`(\[.*?\])`\)/gs)) blocks.push(JSON.parse(m[1]));
  const areas = blocks.find(b => b.length && b[0].enemies !== undefined);
  const combat = areas.filter(a => a.type === 'CombatArea' && (a.enemies || []).length);
  const pos = {};
  combat.forEach((a, i) => { pos[a.id] = i; });
  return [pos, combat];
}

function buildTrainPlaybook(best, base = null) {
  const [pos] = areaPositions();
  const areaY = LAYOUT.area_first_y + (pos[best.area_id] ?? 0) * LAYOUT.area_step;
  const idx = Math.trunc(Number(best.area_index));
  const scroll = idx <= 1 ? 0 : LAYOUT.wheel_notches;
  const monsterY = Math.round(LAYOUT.monster_first_y + LAYOUT.monster_step * idx -
    (LAYOUT.wheel_shift / LAYOUT.wheel_notches) * scroll);
  const steps = [
    { op: 'click', xy: [45, 244], wait: 1.0 }, // sidebar: Ranged
  ];
  for (let i = 0; i < 5; i++) steps.push({ op: 'click', xy: [795, 988], wait: 0.15 });
  steps.push(
    { op: 'click', xy: [795, 988], wait: 0.4 }, // eat to full HP
    { op: 'click', xy: [1160, 995], wait: 1.2 }, // "No Area Selected"
    { op: 'click', xy: [...LAYOUT.area_category_xy], wait: 0.8 }, // Combat Areas tab
    { op: 'move', xy: [420, 600], wait: 0.1 },
    { op: 'wheel', xy: [420, 600], notches: 20, gap: 0.04, wait: 0.35 }, // area list to top
    { op: 'click', xy: [480, areaY], wait: 0.8 }, // target area
    { op: 'move', xy: [1400, 500], wait: 0.15 },
    { op: 'wheel', xy: [1400, 500], notches: 20, gap: 0.04, wait: 0.4 },
  );
  if (scroll) {
    steps.push({ op: 'wheel', xy: [1400, 500], notches: -scroll, gap: 0.08, wait: 0.5 });
  }
  steps.push({ op: 'click', xy: [LAYOUT.fight_x, monsterY], wait: 0.4 });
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
      area_index: best.area_index, xp_per_hour: best.xp_per_hour,
      kill_time_s: best.kill_time_s, enemy_dps: best.enemy_dps,
      can_idle: best.can_idle, idle_verdict: best.idle_verdict,
      stance: 'Accurate',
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
 * Compute the Ranged recommendation / greedy consumable choice for this tick
 * and write .runtime/recommendation.json. The concrete `ranged` steps are
 * resolved from that recommendation by scripts/skill_playbook_driver.js at
 * execution time; this function no longer replaces a top-level playbook.
 */
function injectDynamicTrain(uiMap, st, target = null) {
  const pbs = (uiMap || {}).playbooks || {};
  if (uiMap) {
    uiMap.consumableChoice = null;
    uiMap.rangedRecommendation = null;
  }
  const goalsPath = path.join(STATE, 'goals.json');
  if (target === null && fs.existsSync(goalsPath)) {
    try {
      target = JSON.parse(fs.readFileSync(goalsPath, 'utf8')).target;
    } catch (e) {
      target = null;
    }
  }
  target = target || 'Ranged';
  if (target !== 'Ranged' || !pbs.ranged) return [uiMap, null];
  try {
    const rangedMeta = pbs.ranged || {};
    const out = recommendMonster.recommend('Ranged', st, false, {
      area_categories: ['Combat Areas'],
      area_ids: rangedMeta.area_ids || ['GolbinForest', 'CorruptedFarmlands'],
    });
    const best = out.best;
    if (best) {
      if (out.consumable_choice) out.consumable_choice.target = target;
      const selected = out.consumable_choice && out.consumable_choice.selected;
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
        uiMap.consumableChoice = out.consumable_choice || null;
        uiMap.rangedRecommendation = out;
      }
      const rec = {
        updated: nowStr(), source: out.source, build: out.build, target,
        stance: out.stance, best,
        ranking: out.ranking.slice(0, 10), evaluated: out.evaluated,
        consumable_choice: out.consumable_choice || null,
      };
      fs.mkdirSync(STATE, { recursive: true });
      fs.writeFileSync(path.join(STATE, 'recommendation.json'), JSON.stringify(rec, null, 2), 'utf8');
      return [uiMap, rec];
    }
  } catch (e) {
    console.error('[WARN] dynamic train recommendation failed: %s', e && e.message ? e.message : e);
  }
  return [uiMap, null];
}

module.exports = {
  LAYOUT, officialTables, areaPositions, buildTrainPlaybook, buildEquipPlaybook,
  chineseNameForItem, searchTextForItem, injectDynamicTrain,
};
