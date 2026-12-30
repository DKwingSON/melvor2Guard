'use strict';
/**
 * Survival gates for every activity that can deal damage to the character.
 *
 * Two independent conditions must hold before starting or continuing an
 * HP-draining training activity:
 *
 *   1. A single maximum hit (official target/obstacle/monster damage) must be
 *      strictly below the auto-eat threshold (default 25% of max hitpoints).
 *      Otherwise one unlucky hit can kill before auto-eat reacts.
 *   2. Enough food must remain in the relevant food slot to cover at least the
 *      configured reserve window at the estimated consumption rate.
 *
 * Thresholds live in data/survival.json. Official damage numbers come from
 * scripts/game_data/survival.json, generated from the installed game package
 * by scripts/sync_survival_data.js.
 */
const fs = require('node:fs');
const path = require('node:path');
const foodPolicy = require('./food_policy');

const CONFIG_FILE = path.join(__dirname, '..', 'data', 'survival.json');
const DATA_FILE = path.join(__dirname, 'game_data', 'survival.json');
let configCache = null;
let dataCache = null;
let foodsCache = null;

function config() {
  if (!configCache) {
    configCache = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  }
  return configCache;
}

function gameData() {
  if (!dataCache) {
    dataCache = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  }
  return dataCache;
}

function foods() {
  if (!foodsCache) foodsCache = foodPolicy.loadFoods();
  return foodsCache;
}

function reload() {
  configCache = null;
  dataCache = null;
  foodsCache = null;
}

function minFoodMinutes() {
  const n = Number(config().min_food_minutes);
  return Number.isFinite(n) && n >= 0 ? n : 3;
}

function minFoodHours() {
  return minFoodMinutes() / 60;
}

function autoEatFraction() {
  const n = Number(config().auto_eat_hp_fraction);
  return Number.isFinite(n) && n > 0 && n < 1 ? n : 0.25;
}

/** Max hitpoints: official simulator uses 10 * Hitpoints level. */
function maxHitpoints(state) {
  const level = Math.trunc(Number((((state || {}).skills || {}).Hitpoints || {}).level) || 0);
  return level > 0 ? level * 10 : null;
}

function autoEatThreshold(state) {
  const hp = maxHitpoints(state);
  if (hp === null) return null;
  return Math.round(autoEatFraction() * hp);
}

function selectedFoodId(state, skill) {
  const food = (state || {}).food || {};
  if (skill && food.skills && food.skills[skill]) return food.skills[skill];
  return food.default || '';
}

function foodInfo(state, skill) {
  const item = selectedFoodId(state, skill);
  const food = item ? foods()[item] : null;
  const healing = food ? Math.max(0, Number(food.healing) || 0) : 0;
  const stock = item ? Math.max(0, Math.trunc(Number(((state || {}).bank || {})[item]) || 0)) : 0;
  return { item, healing, stock };
}

function describeReason(reason, verdict) {
  switch (reason) {
    case 'damage_unknown':
      return '缺少最大伤害数据';
    case 'hitpoints_unknown':
      return '读不到生命值等级，无法计算自动进食阈值';
    case 'one_hit_exceeds_auto_eat':
      return `单次最大伤害 ${verdict.max_hit} ≥ 自动进食阈值 ` +
        `${verdict.auto_eat_threshold}（满血 ${verdict.max_hp}），可能一击致死`;
    case 'no_food':
      return verdict.food.item
        ? `食物槽 ${verdict.food.item} 不足（库存 ${verdict.food.stock}，` +
          `疗效 ${verdict.food.healing}）`
        : '没有可用的食物槽';
    case 'food_reserve_low':
      return `食物 ${verdict.food.stock} 低于安全储备 ${verdict.required_food}` +
        `（约 ${verdict.min_food_minutes} 分钟消耗）`;
    default:
      return String(reason);
  }
}

function describeVerdict(verdict, subject) {
  if (!verdict || verdict.safe) return null;
  const parts = (verdict.reasons || []).map(r => describeReason(r, verdict));
  return `${subject}未满足生存门槛：${parts.join('；')}`;
}

/**
 * Core hit survivability check shared by all HP-draining skills.
 * Returns a structured verdict; `safe` is true only when every reason is clear.
 */
function hitVerdict({ state, maxHit, foodSkill = null, foodPerHour = null, minFoodMinutes: overrideMinutes = null }) {
  const damageKnown = maxHit !== null && maxHit !== undefined && Number.isFinite(Number(maxHit));
  const damage = damageKnown ? Number(maxHit) : null;
  const hp = maxHitpoints(state);
  const threshold = autoEatThreshold(state);
  const food = foodInfo(state, foodSkill);
  const reasons = [];
  const minutes = overrideMinutes === null || overrideMinutes === undefined
    ? minFoodMinutes() : Math.max(0, Number(overrideMinutes) || 0);
  const fph = foodPerHour !== null && foodPerHour !== undefined &&
    Number.isFinite(Number(foodPerHour)) ? Math.max(0, Number(foodPerHour)) : null;
  const requiredFood = fph !== null && fph > 0 ? Math.ceil(fph * minutes / 60) : 0;

  if (!damageKnown) {
    reasons.push('damage_unknown');
  } else if (damage > 0) {
    if (hp === null) reasons.push('hitpoints_unknown');
    else if (damage >= threshold) reasons.push('one_hit_exceeds_auto_eat');
    if (!food.item || food.healing <= 0 || food.stock <= 0) reasons.push('no_food');
    else if (requiredFood > 0 && food.stock < requiredFood) reasons.push('food_reserve_low');
  }

  const out = {
    safe: reasons.length === 0,
    reasons,
    max_hit: damage,
    max_hp: hp,
    auto_eat_threshold: threshold,
    food,
    food_per_hour: fph,
    required_food: requiredFood,
    min_food_minutes: minutes,
  };
  out.message = describeVerdict(out, '');
  out.message = out.message ? out.message.replace('未满足生存门槛：', '') : null;
  return out;
}

function thievingDamage(targetId) {
  const map = gameData().thieving || {};
  if (!Object.prototype.hasOwnProperty.call(map, targetId)) return null;
  const n = Number(map[targetId]);
  return Number.isFinite(n) ? n : null;
}

/** Estimate food eaten per hour: failures/hour * damage per failure / healing. */
function thievingFoodPerHour(state, evaluation) {
  const damage = thievingDamage(evaluation.id) ??
    (Number.isFinite(Number(evaluation.max_hit)) ? Number(evaluation.max_hit) : null);
  const healing = foodInfo(state, 'Thieving').healing;
  const attemptMs = Number(evaluation.expected_attempt_ms);
  const failure = Number(evaluation.failure_chance);
  if (damage === null || healing <= 0 || !(attemptMs > 0) || !Number.isFinite(failure)) return null;
  return failure * 3600000 / attemptMs * damage / healing;
}

function thievingVerdict(state, evaluation) {
  const damage = thievingDamage(evaluation.id) ??
    (Number.isFinite(Number(evaluation.max_hit)) ? Number(evaluation.max_hit) : null);
  const fph = thievingFoodPerHour(state, evaluation);
  const v = hitVerdict({ state, maxHit: damage, foodSkill: 'Thieving', foodPerHour: fph });
  const subject = `盗窃目标 ${evaluation.name || evaluation.id}`;
  return {
    ...v,
    target_id: evaluation.id,
    food_per_hour: fph,
    message: v.safe ? null : `${subject}未满足生存门槛：${v.message}`,
  };
}

function agilityPathIdFor(action, uiMap) {
  const meta = (((uiMap || {}).playbooks || {}).agility) || {};
  const actions = meta.actions || {};
  if (action && actions[action]) {
    return { key: action, entry: actions[action] };
  }
  for (const [key, entry] of Object.entries(actions)) {
    if (entry && entry.item === action) return { key, entry };
  }
  return null;
}

function agilityVerdict(state, action, uiMap) {
  const found = agilityPathIdFor(action, uiMap);
  const pathId = found && found.entry ? found.entry.path_id || null : null;
  const path = pathId ? ((((gameData().agility || {}).paths) || {})[pathId]) : null;
  if (!found || !path) {
    const food = foodInfo(state, 'Agility');
    return {
      safe: false,
      reasons: ['damage_unknown'],
      max_hit: null,
      max_hp: maxHitpoints(state),
      auto_eat_threshold: autoEatThreshold(state),
      food,
      food_per_hour: null,
      required_food: 0,
      min_food_minutes: minFoodMinutes(),
      action: found ? found.key : action || null,
      path_id: pathId,
      message: `灵巧动作 ${found ? found.key : action || '?'} 缺少官网障碍伤害映射，` +
        '无法验证生存门槛',
    };
  }
  const damage = Number(path.max_damage);
  const v = hitVerdict({ state, maxHit: damage, foodSkill: 'Agility', foodPerHour: null });
  return {
    ...v,
    action: found.key,
    path_id: pathId,
    obstacle_max_damage: damage,
    obstacles: path.obstacles || [],
    message: v.safe ? null : `灵巧路线 ${found.key} 未满足生存门槛：${v.message}`,
  };
}

/** Food reserve floor (count) implied by the survival window. */
function foodFloor(foodPerHour) {
  const fph = Number(foodPerHour);
  if (!Number.isFinite(fph) || fph <= 0) return 0;
  return Math.ceil(fph * minFoodMinutes() / 60);
}

module.exports = {
  CONFIG_FILE, DATA_FILE, config, gameData, reload, minFoodMinutes, minFoodHours,
  autoEatFraction, maxHitpoints, autoEatThreshold, foodInfo, hitVerdict,
  thievingDamage, thievingFoodPerHour, thievingVerdict,
  agilityPathIdFor, agilityVerdict, foodFloor, describeReason, describeVerdict,
};
