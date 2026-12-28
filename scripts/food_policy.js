'use strict';
/**
 * Dynamic food selection.
 *
 * Food healing comes from the official item table synced with the game data;
 * cooking recipes and action levels come from the official recipe/skill tables.
 * A food is selectable only when the current levels and calibrated UI actions
 * can actually fish/produce its ingredients and cook it. The highest healing
 * sustainable food wins; this is not a fixed per-food list.
 */
const fs = require('node:fs');
const path = require('node:path');

const DATA_DIR = path.join(__dirname, 'game_data');
let foodsCache = null;
let skillActionsCache = null;

function loadManifest() {
  return JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'manifest.json'), 'utf8'));
}

function loadFoods() {
  if (foodsCache) return foodsCache;
  const manifest = loadManifest();
  const out = {};
  for (const file of manifest.files || []) {
    if (!/\.js$/.test(file)) continue;
    const src = fs.readFileSync(path.join(DATA_DIR, file), 'utf8');
    if (!src.includes('"food":{"healing"')) continue;
    const blocks = [...src.matchAll(/JSON\.parse\(`(\[.*?\])`\)/gs)];
    for (const m of blocks) {
      let arr;
      try { arr = JSON.parse(m[1]); } catch (e) { continue; }
      if (!Array.isArray(arr) || !arr.some(x => x && x.food && x.food.healing)) continue;
      for (const it of arr) {
        if (it && it.food && Number(it.food.healing) > 0) {
          out[it.id] = {
            id: it.id,
            name: it.name || it.id,
            healing: Number(it.food.healing) || 0,
            bonuses: it.food.bonuses || [],
          };
        }
      }
      foodsCache = out;
      return out;
    }
  }
  foodsCache = out;
  return out;
}

function loadSkillActions() {
  if (!skillActionsCache) {
    skillActionsCache = JSON.parse(
      fs.readFileSync(path.join(DATA_DIR, 'skill_actions.json'), 'utf8'));
  }
  return skillActionsCache;
}

function skillLevel(state, skill) {
  return Number((((state || {}).skills || {})[skill] || {}).level) || 1;
}

function officialAction(skillActions, skill, actionId) {
  const list = (((skillActions || {}).skills || {})[skill] || {}).actions || [];
  return list.find(a => a.id === actionId) || null;
}

function producerActions(state, uiMap, recipes, skillActions) {
  const byItem = new Map();
  for (const [playbook, meta] of Object.entries((uiMap || {}).playbooks || {})) {
    const skill = meta && meta.skill;
    for (const [actionId, entry] of Object.entries((meta && meta.actions) || {})) {
      if (!entry || !entry.item) continue;
      const off = officialAction(skillActions, skill, actionId);
      let level = off ? Number(off.level) || 1 : 1;
      if (skill === 'Cooking' && !off) {
        const rec = (recipes || []).find(r => r.skill === 'cooking' &&
          (r.id === actionId || r.output === entry.item));
        level = rec ? Number(rec.level) || 1 : 1;
      }
      if (skill && skillLevel(state, skill) < level) continue;
      const list = byItem.get(entry.item) || [];
      list.push({
        playbook, actionId, skill, level,
        match: Array.isArray(entry.match) ? entry.match.slice() : [entry.item],
      });
      byItem.set(entry.item, list);
    }
  }
  return byItem;
}

function chineseName(skillActions, actionId, fallback) {
  const off = officialAction(skillActions, 'Cooking', actionId);
  const text = String((off && (off.product || off.name)) || '');
  const zh = text.match(/[\u4e00-\u9fff]+/g);
  return zh && zh.length ? zh.join('') : fallback;
}

/**
 * Enumerate foods the current character can sustainably cook from currently
 * obtainable ingredients. Only calibrated UI actions are executable, so newly
 * calibrated cooking/fishing entries are picked up automatically.
 */
function candidates(state, uiMap, recipes, options = {}) {
  const skillActions = options.skillActions || loadSkillActions();
  const foods = options.foods || loadFoods();
  const producers = producerActions(state, uiMap, recipes, skillActions);
  const cookingActions = (((uiMap || {}).playbooks || {}).cooking || {}).actions || {};
  const fishingActions = (((uiMap || {}).playbooks || {}).fishing || {}).actions || {};
  const bank = (state || {}).bank || {};
  const out = [];
  for (const [actionId, entry] of Object.entries(cookingActions)) {
    if (!entry || !entry.item) continue;
    const cooked = entry.item;
    const food = foods[cooked];
    if (!food) continue;
    const rec = (recipes || []).find(r => r.skill === 'cooking' &&
      (r.id === actionId || r.output === cooked));
    if (!rec) continue;
    const cookLevel = Number(rec.level) || 1;
    if (skillLevel(state, 'Cooking') < cookLevel) continue;
    const ings = (rec.ingredients || []).filter(x => x && x.item);
    if (ings.length !== 1) continue;
    const raw = ings[0].item;
    const rawHave = Number(bank[raw]) || 0;
    const rawProducers = producers.get(raw) || [];
    const fishProducer = rawProducers.find(p => p.playbook === 'fishing') || null;
    if (rawHave <= 0 && !rawProducers.length) continue;
    const fishLevel = fishProducer ? fishProducer.level : null;
    out.push({
      id: cooked,
      name: food.name,
      searchText: chineseName(skillActions, actionId, entry.label || cooked),
      healing: food.healing,
      bonuses: food.bonuses,
      stock: Number(bank[cooked]) || 0,
      raw,
      rawHave,
      cookLevel,
      cookActionId: actionId,
      cookMatch: Array.isArray(entry.match) ? entry.match.slice() : [cooked],
      fishActionId: fishProducer ? fishProducer.actionId : null,
      fishMatch: fishProducer ? fishProducer.match.slice() : [],
      fishLevel,
      canFish: Boolean(fishProducer),
      canCook: true,
      replenishable: Boolean(fishProducer || rawProducers.length),
      rawProducers,
    });
  }
  return out;
}

/**
 * Pick the best currently sustainable food by official healing; ties prefer
 * more stock/raw stock then lower cooking requirement. If no food has a full
 * replenishable route, fall back to the highest-healing cookable food.
 */
function bestFood(state, uiMap, recipes, options = {}) {
  const all = candidates(state, uiMap, recipes, options);
  if (!all.length) return { best: null, candidates: all, reason: '没有可补给的已校准食物' };
  const sustainable = all.filter(c => c.replenishable);
  const pool = sustainable.length ? sustainable : all;
  pool.sort((a, b) =>
    (b.healing - a.healing) ||
    ((b.bonuses || []).length - (a.bonuses || []).length) ||
    ((b.stock + b.rawHave) - (a.stock + a.rawHave)) ||
    (a.cookLevel - b.cookLevel) ||
    String(a.id).localeCompare(String(b.id)));
  return {
    best: pool[0],
    candidates: all,
    sustainable: sustainable.length > 0,
    reason: `按官网疗效排序：${pool.slice(0, 5).map(c =>
      `${c.id}(${c.healing}${c.replenishable ? '' : '，当前原料库存'})`).join(' > ')}`,
  };
}

module.exports = { loadFoods, loadSkillActions, candidates, bestFood, skillLevel };
