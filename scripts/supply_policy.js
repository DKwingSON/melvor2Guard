'use strict';
/**
 * Dynamic supply water levels.
 *
 * Top-level consumed supplies (food, ammunition, runes) target a configurable
 * time buffer of their real consumption rate, never below the configured
 * safety floor.  Dependency targets are derived top-down from the official
 * recipe graph and the calibrated producer batch yields, so every layer is
 * sized for the same finished-product buffer instead of every layer sharing
 * one arbitrary item count.
 */
const recipeData = require('./recipe_data');
const thievingPolicy = require('./thieving_policy');

const DEFAULT_TARGET_MINUTES = 60;
const MAX_RECIPE_DEPTH = 16;

function targetMinutes(plans) {
  const cfg = ((plans || {}).supply_policy || {});
  const minutes = Number(cfg.target_minutes);
  if (Number.isFinite(minutes) && minutes >= 5) {
    return Math.min(1440, Math.trunc(minutes));
  }
  return DEFAULT_TARGET_MINUTES;
}

function combatRec(uiMap, target) {
  const map = (uiMap || {}).combatRecommendations || {};
  if (map[target]) return map[target];
  if (target === 'Ranged') return (uiMap || {}).rangedRecommendation || null;
  return null;
}

function thievingFoodRate(state, uiMap) {
  try {
    const calibrated = new Set(Object.keys(((((uiMap || {}).playbooks || {})
      .thieving || {}).actions) || {}));
    const rows = thievingPolicy.rankTargets(state, { calibrated })
      .filter(r => r.ui_calibrated);
    const best = thievingPolicy.pickTrainingTarget(rows);
    return best && Number(best.food_per_hour) > 0 ? Number(best.food_per_hour) : null;
  } catch (e) {
    return null;
  }
}

/**
 * Collect the live consumption rates that the dynamic targets are based on.
 * Missing rates simply keep the configured safety floor (e.g. Agility food or
 * Magic before a staff recommendation exists).
 */
function consumptionContext(state, uiMap, plans, target, ammoSupply) {
  const ctx = {
    targetMinutes: targetMinutes(plans),
    foodPerHour: null,
    ammoPerHour: null,
    runesPerHour: {},
  };
  const rec = combatRec(uiMap, target);
  if (target === 'Thieving') {
    ctx.foodPerHour = thievingFoodRate(state, uiMap);
  } else if (rec && rec.best && Number(rec.best.food_per_hour) > 0) {
    ctx.foodPerHour = Number(rec.best.food_per_hour);
  }
  if (ammoSupply && ammoSupply.candidate &&
      Number(ammoSupply.candidate.ammo_per_hour) > 0) {
    ctx.ammoPerHour = Number(ammoSupply.candidate.ammo_per_hour);
  }
  if (rec && rec.best && Array.isArray(rec.best.runes_per_hour)) {
    for (const r of rec.best.runes_per_hour) {
      if (!r || !r.item) continue;
      const rate = Number(r.per_hour);
      if (Number.isFinite(rate) && rate > 0) ctx.runesPerHour[r.item] = rate;
    }
  }
  return ctx;
}

function findRecipe(rule, recipes) {
  try {
    return recipeData.recipeForRule(rule, recipes) || null;
  } catch (e) {
    return null;
  }
}

/**
 * Batch yield of the calibrated producer for `item`. Returns null when the
 * calibrated action has no recorded yield; callers must not invent a default.
 */
function producerYield(uiMap, rule, item) {
  const meta = (((uiMap || {}).playbooks || {})[rule.playbook]) || null;
  if (!meta) return null;
  let found = null;
  for (const entry of Object.values(meta.actions || {})) {
    if (!entry || entry.item !== item) continue;
    if (Array.isArray(rule.action_match) && Array.isArray(entry.match) &&
        rule.action_match.length && entry.match.length &&
        JSON.stringify(rule.action_match) === JSON.stringify(entry.match)) {
      found = entry;
      break;
    }
    if (!found) found = entry;
  }
  if (!found) return null;
  const y = Number(found.yield);
  return Number.isFinite(y) && y > 0 ? Math.trunc(y) : null;
}

/**
 * Mutate expanded item/ammo/rune rules with effective water levels.  Non-auto
 * top-level rules use the configured floor raised to the time-buffer target;
 * auto dependency rules are replaced by the quantity required to feed their
 * parent's target through the actual recipe yield and ingredient quantities.
 */
function applyItemRules(rules, uiMap, recipes, ctx) {
  const byItem = new Map();
  for (const r of rules || []) {
    for (const item of r.items || []) if (!byItem.has(item)) byItem.set(item, r);
  }
  const propagatedActions = new Map();
  const propagate = (rule, need, depth = 0) => {
    const eff = Math.max(1, Math.trunc(Number(need) || 1));
    rule.effectiveNeed = Math.max(Math.trunc(Number(rule.effectiveNeed) || 0), eff);
    if (depth > MAX_RECIPE_DEPTH) return;
    const rec = findRecipe(rule, recipes);
    if (!rec) return;
    const item = rec.output || (rule.items || [])[0];
    const y = producerYield(uiMap, rule, item);
    if (!(y > 0)) {
      // An uncalibrated producer was never executable anyway; a calibrated
      // producer without a recorded batch yield is a configuration error and
      // must fail loudly instead of silently assuming 1 output per action.
      if (rule.playbook) {
        rule.water_level_error = `已校准生产动作缺少每批产量 yield：` +
          `${rule.playbook}/${item}`;
      }
      return;
    }
    const actions = Math.ceil(rule.effectiveNeed / y);
    if ((propagatedActions.get(rule.id) || 0) >= actions) return;
    propagatedActions.set(rule.id, actions);
    for (const ing of rec.ingredients || []) {
      if (!ing || !ing.item) continue;
      const dep = byItem.get(ing.item);
      if (!dep || dep === rule) continue;
      const qty = Math.max(1, Math.trunc(Number(ing.quantity) || 1));
      propagate(dep, actions * qty, depth + 1);
    }
  };
  for (const r of rules || []) {
    if (r.kind === 'food' || r.auto) continue;
    let need = Math.max(1, Math.trunc(Number(r.min) || 0));
    let basis = null;
    if (r.kind === 'ammo' && Number(ctx.ammoPerHour) > 0) {
      const dyn = Math.ceil(Number(ctx.ammoPerHour) * ctx.targetMinutes / 60);
      if (dyn > need) need = dyn;
      basis = `弹药 ${ctx.ammoPerHour.toFixed(1)}/h × ${ctx.targetMinutes} 分钟 → ${need}`;
    } else {
      for (const item of r.items || []) {
        const rate = Number(ctx.runesPerHour && ctx.runesPerHour[item]);
        if (!(rate > 0)) continue;
        const dyn = Math.ceil(rate * ctx.targetMinutes / 60);
        if (dyn > need) need = dyn;
        basis = `符文 ${rate.toFixed(1)}/h × ${ctx.targetMinutes} 分钟 → ${need}`;
        break;
      }
    }
    r.effectiveNeed = Math.max(Math.trunc(Number(r.effectiveNeed) || 0), need);
    if (basis) r.dynamic_basis = basis;
    propagate(r, r.effectiveNeed);
  }
}

/** Raise the food/raw floors from the live food consumption rate. */
function applyFoodRule(rule, uiMap, recipes, ctx) {
  if (!rule || rule.kind !== 'food' || rule.food_error) return;
  if (!(Number(ctx.foodPerHour) > 0)) return;
  const dyn = Math.ceil(Number(ctx.foodPerHour) * ctx.targetMinutes / 60);
  const need = Math.max(Math.trunc(Number(rule.need) || 0), dyn);
  let rawMin = Math.trunc(Number(rule.raw_min) || 0);
  const cooked = rule.current || rule.food;
  if (rule.raw && cooked) {
    const rec = (recipes || []).find(r => r.skill === 'cooking' &&
      r.output === cooked &&
      (r.ingredients || []).some(i => i && i.item === rule.raw));
    if (rec) {
      const ing = (rec.ingredients || []).find(i => i && i.item === rule.raw);
      const qty = Math.max(1, Math.trunc(Number(ing && ing.quantity) || 1));
      const y = producerYield(uiMap, {
        playbook: 'cooking', items: [cooked],
        action_match: rule.cook_action_match || [],
      }, cooked);
      if (y > 0) rawMin = Math.max(rawMin, Math.ceil(need * qty / y));
    }
  }
  rule.need = need;
  rule.raw_min = rawMin;
  const deficit = Number(rule.have) < rule.need;
  const rawLow = Boolean(rule.fish_playbook) &&
    Number(rule.raw_have) < rule.raw_min;
  rule.ok = !deficit && !rawLow;
  rule.dynamic_basis = `食物 ${Number(ctx.foodPerHour).toFixed(1)}/h × ` +
    `${ctx.targetMinutes} 分钟 → ${rule.need}，生料 ${rule.raw_min}`;
}

module.exports = {
  targetMinutes, consumptionContext, applyItemRules, applyFoodRule,
  producerYield,
};
