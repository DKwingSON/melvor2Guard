#!/usr/bin/env node
/**
 * Compute the genuinely best monster to train a target combat skill.
 *
 * All game data (monsters, areas, items, stances, foods, combat formulas) comes
 * from the melvor2.com bundle synced by scripts/sync_game_data.js, which is
 * derived from the game's own data files. No monster names, levels, XP rates
 * or "best monster" tables are hardcoded here.
 *
 * stdin: JSON with the character state read from the local .sav file:
 *   { target, levels, equipment, ammo_count, ammo_stock?, ammo_min?, bank,
 *     food, stance?, known_monsters?, area_categories?, area_ids?,
 *     monster_ids? }
 *   `ammo_stock` is the explicit total owned ammo for one simulated loadout
 *   (used by evaluateConsumables so bank + quiver are not counted twice).
 *   `ammo_min` is the refill floor from plans.json (config, not a game table).
 *   `monster_ids` restricts the evaluation to an explicit monster goal
 *   (kill-count stages); without it every unlocked area/monster is compared.
 * stdout: JSON with ranking + recommended monster.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import itemIcons from './item_icons.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(HERE, 'game_data');
const manifest = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'manifest.json'), 'utf8'));
const COMBAT_PATH = path.join(DATA_DIR, manifest.combat_module);
const OFFICIAL_SOURCE = fs.readFileSync(COMBAT_PATH, 'utf8');
let survivalConfigCache = null;
function survivalConfig() {
  if (!survivalConfigCache) {
    try {
      survivalConfigCache = JSON.parse(
        fs.readFileSync(path.join(HERE, '..', 'data', 'survival.json'), 'utf8'));
    } catch (e) {
      survivalConfigCache = {};
    }
  }
  return survivalConfigCache;
}

/**
 * The synced site build (27559172) has the Armour subtraction condition
 * inverted in its damage helper: a hit at or above Armour is left untouched,
 * while a hit below Armour gets Armour subtracted. The live game does the
 * opposite (subtract Armour from every hit, floor at 1). This makes armoured
 * monsters look several times faster than they are. Patch only that known
 * operator in memory; keep scripts/game_data byte-for-byte unchanged. If a new
 * build contains an unknown `>=i?` formula, fail loudly instead of silently
 * recommending with a known-wrong damage model.
 */
function loadCombatModule() {
  let patched = OFFICIAL_SOURCE
    .replaceAll('t>=i?t:t-i', 't-i')
    .replaceAll('o>=i?o:o-i', 'o-i');
  if (/>=\s*i\s*\?/.test(patched)) {
    throw new Error('combat simulator has an unrecognized armour subtraction formula; ' +
      'revalidate the upstream damage model before recommending targets');
  }
  if (patched === OFFICIAL_SOURCE) return pathToFileURL(COMBAT_PATH).href;
  // The corrected source is imported from a data: URL, so relative upstream
  // imports have to become absolute file URLs. No generated file is modified.
  patched = patched.replace(/from"\.\/([^"]+)"/g, (_m, file) =>
    `from"${pathToFileURL(path.join(DATA_DIR, file)).href}"`);
  return 'data:text/javascript;base64,' + Buffer.from(patched, 'utf8').toString('base64');
}

const mod = await import(loadCombatModule());

// Exports of the site's minified combat module (stable within a build; verified
// by sync_game_data.js manifest). Names below reference exported symbols only.
const simulate = mod.T;   // Ue(levels, equipment, stanceId, monster, options, maxIterations)
const stances = mod.a;    // all combat stances, including per-skill XP ratios
const foods = mod.n;      // all food items with healing
const items = mod.s;      // all equipment definitions
const weaponTypes = mod.m; // weapon types and the stances each type can actually use

// Embedded official game data JSON blocks (monsters / areas / items-recipes).
const source = OFFICIAL_SOURCE;
const blocks = [...source.matchAll(/JSON\.parse\(`(\[.*?\])`\)/gs)].map(m => JSON.parse(m[1]));
const monsters = blocks.find(a => a.length && a[0].combatLevel !== undefined);
const areas = blocks.find(a => a.length && a[0].enemies !== undefined);
if (!monsters || !areas) throw new Error('official monsters/areas JSON blocks not found');
const monsterById = new Map(monsters.map(m => [m.id, m]));
const foodById = new Map(foods.map(f => [f.id, f]));

/** Pick the best supported stance for the target skill and equipped weapon type. */
export function pickStance(target, stanceList, weaponType) {
  const targetStances = stanceList.filter(s =>
    (s.experience || []).some(e => e.skill === target));
  if (!targetStances.length) throw new Error('no stance grants ' + target + ' XP in official game data');
  const allowed = weaponType && Array.isArray(weaponType.stances)
    ? new Set(weaponType.stances) : null;
  const usable = allowed ? targetStances.filter(s => allowed.has(s.id)) : targetStances;
  if (!usable.length) {
    throw new Error(`weapon type ${weaponType?.id || 'unknown'} has no stance granting ${target} XP`);
  }
  return usable.map(s => ({
    id: s.id,
    ratio: (s.experience || []).find(e => e.skill === target)?.perDamage || 0,
  })).sort((a, b) => b.ratio - a.ratio || a.id.localeCompare(b.id))[0].id;
}

/**
 * Evaluate every monster for the given input state.
 * `inp` is the JSON object described at the top of this file.
 */
export function evaluateMonsters(inp) {
  const target = inp.target || 'Ranged';
  const levels = inp.levels || {};
  const equipment = inp.equipment || {};
  const bank = inp.bank || {};
  const known = new Set(inp.known_monsters || []);
  const onlyMonsters = Array.isArray(inp.monster_ids) && inp.monster_ids.length
    ? new Set(inp.monster_ids) : null;
  const enforceSafety = inp.enforce_safety !== false;
  const cfgMinutes = Number(survivalConfig().min_food_minutes);
  const minFoodHours = Number.isFinite(Number(inp.min_food_hours)) &&
    inp.min_food_hours !== null && inp.min_food_hours !== undefined
    ? Math.max(0, Number(inp.min_food_hours))
    : (Number.isFinite(cfgMinutes) && cfgMinutes > 0 ? cfgMinutes / 60 : 0);

  // Strip unknown equipment ids (e.g. entries not in this upstream build).
  const cleanEq = {};
  for (const [slot, id] of Object.entries(equipment)) {
    if (!id) continue;
    if (items[id]) cleanEq[slot] = id;
  }
  // The simulator must use a stance the equipped weapon type can actually
  // select. Picking the global highest ratio can otherwise invent a stance
  // (e.g. Stab on a 2H sword that only supports Slash/Block/Crush).
  const weaponTypeId = cleanEq.Weapon && items[cleanEq.Weapon]?.weapon?.type;
  const weaponType = weaponTypeId ? weaponTypes.find(w => w.id === weaponTypeId) : null;
  const weaponStances = Array.isArray(weaponType?.stances) ? weaponType.stances.slice() : [];
  const bestStance = pickStance(target, stances, weaponType);
  const stance = inp.stance && stances.some(s => s.id === inp.stance) ? inp.stance : bestStance;

  const ammoId = equipment.Ammo && items[equipment.Ammo]?.ammoType ? equipment.Ammo : null;
  const foodId = inp.food && foodById.has(inp.food) ? inp.food : null;

  function areaUnlocked(area) {
    const reqs = area.unlock || [];
    if (!reqs.length) return true;
    const allLevels = reqs.every(r => r.type === 'level' && (levels[r.skill] || 1) >= r.level);
    if (allLevels) return true;
    // Non-level gates (shop purchase, dungeon stats): accept only if the save
    // already records kills in this area (data-driven evidence of unlock).
    return (area.enemies || []).some(e => known.has(e.enemy));
  }

  const rows = [];
  const skipped = [];
  for (const area of areas) {
    if (area.type !== 'CombatArea' || !(area.enemies || []).length) continue;
    if (Array.isArray(inp.area_categories) && inp.area_categories.length &&
        !inp.area_categories.includes(area.category)) {
      skipped.push({ area: area.id, reason: 'category' });
      continue;
    }
    if (Array.isArray(inp.area_ids) && inp.area_ids.length && !inp.area_ids.includes(area.id)) {
      skipped.push({ area: area.id, reason: 'uncalibrated-area' });
      continue;
    }
    if (!areaUnlocked(area)) { skipped.push({ area: area.id, reason: 'locked' }); continue; }
    for (let idx = 0; idx < area.enemies.length; idx++) {
      const mon = monsterById.get(area.enemies[idx].enemy);
      if (!mon || mon.demoLocked) continue;
      if (onlyMonsters && !onlyMonsters.has(mon.id)) {
        skipped.push({ area: area.id, monster: mon.id, reason: 'monster-filter' });
        continue;
      }
      const build = {
        areaId: area.id,
        foodId,
        potionId: null,
        toolbelt: [null, null],
        prayers: [],
        prayerLevel: levels.Prayer || 1,
        bonuses: {},
        enemyBonuses: {},
      };
      let r;
      try {
        r = simulate(levels, cleanEq, stance, mon, build, 2e5);
      } catch (e) {
        skipped.push({ area: area.id, monster: mon.id, reason: 'sim:' + e.message });
        continue;
      }
      const xp = Math.round(r.player.xpPerHour[target] || 0);
      if (xp <= 0) continue;
      const foodPerHour = Number(r.foodPerHour) || 0;
      const ammoPerHour = Number(r.consumables?.ammo?.perHour || 0) ||
        (mon.stances?.length ? 0 : 0);
      const ammoStock = inp.ammo_stock !== undefined && inp.ammo_stock !== null
        ? Math.max(0, Number(inp.ammo_stock) || 0)
        : (ammoId ? (bank[ammoId] || 0) + (Number(inp.ammo_count) || 0) : 0);
      const foodStock = (foodId ? (bank[foodId] || 0) : 0);
      rows.push({
        monster_id: mon.id,
        monster_name: mon.name,
        combat_level: mon.combatLevel,
        max_hp: mon.maxHitpoints,
        area_id: area.id,
        area_name: area.name,
        area_category: area.category,
        area_index: idx,
        xp_per_hour: xp,
        kill_time_s: r.player.killTimeSeconds,
        kills_per_hour: r.player.killsPerHour,
        player_dps: r.player.dps,
        enemy_dps: r.enemy.dps,
        enemy_max_hit: r.enemy.biggestHit,
        player_hitpoints: r.player.hitpoints,
        food_per_hour: r.foodPerHour,
        food_hours: foodPerHour > 0 ? +(foodStock / foodPerHour).toFixed(2) : null,
        ammo_per_hour: ammoPerHour,
        ammo_hours: ammoPerHour > 0 ? +(ammoStock / ammoPerHour).toFixed(2) : null,
        runes_per_hour: (r.consumables && Array.isArray(r.consumables.runes)
          ? r.consumables.runes : []).map(x => ({
          item: x.id || x.item || null,
          per_hour: Number(x.perHour) || 0,
        })).filter(x => x.item),
        can_idle: r.canIdle,
        idle_verdict: r.idleVerdict,
        estimates: r.estimates?.length ? r.estimates.map(e => e.name || e) : [],
      });
    }
  }

  // Survival gate: a candidate is usable only when the official simulator
  // says it is safe to idle (a single enemy hit cannot cross the auto-eat
  // threshold) AND the selected food stock covers the reserve window. When
  // enforcement is on, never fall back to an unsafe monster.
  for (const row of rows) {
    const reasons = [];
    if (!row.can_idle) reasons.push('official_' + (row.idle_verdict || 'unsafe'));
    if (row.enemy_max_hit > 0 && minFoodHours > 0 &&
        (row.food_hours === null || row.food_hours === undefined ||
          Number(row.food_hours) < minFoodHours)) {
      reasons.push('food_reserve_low');
    }
    row.survival_reasons = reasons;
    row.survival_safe = reasons.length === 0;
  }
  rows.sort((a, b) => b.xp_per_hour - a.xp_per_hour || a.enemy_dps - b.enemy_dps);
  const officialSafe = rows.filter(r => r.can_idle);
  const safe = enforceSafety ? rows.filter(r => r.survival_safe) : officialSafe;
  const unsafe = enforceSafety
    ? rows.filter(r => !r.survival_safe)
    : rows.filter(r => !r.can_idle);
  const ranked = enforceSafety ? safe : (officialSafe.length ? officialSafe : rows);
  const best = ranked[0] || null;
  const minFoodMinutes = Math.round(minFoodHours * 60);
  const survivalBlocked = Boolean(enforceSafety && rows.length > 0 && safe.length === 0);
  const survival = {
    enforced: enforceSafety,
    safe_count: safe.length,
    rejected_count: rows.length - safe.length,
    evaluated: rows.length,
    min_food_hours: minFoodHours,
    min_food_minutes: minFoodMinutes,
    blocked: survivalBlocked,
    message: survivalBlocked
      ? `生存门槛：${rows.length} 个候选怪物均不安全（官方 idleVerdict 必须为 safe，` +
        `且食物库存需覆盖至少 ${minFoodMinutes} 分钟；不会退回不安全目标）`
      : null,
  };
  return {
    source: manifest.source,
    build: manifest.build,
    target,
    stance,
    weapon_stances: weaponStances,
    stance_reason: 'highest official per-damage XP ratio for ' + target,
    best,
    ranking: ranked.slice(0, 20),
    unsafe: unsafe.slice(0, 10),
    evaluated: rows.length,
    skipped_count: skipped.length,
    survival,
  };
}

function requirementsMet(item, levels) {
  return (item.requirements || []).every(req =>
    req.type !== 'level' || (Number(levels[req.skill]) || 1) >= Number(req.level));
}

function requiredAmmoType(equipment) {
  for (const slot of ['Weapon', 'Offhand']) {
    const weapon = items[equipment[slot]] && items[equipment[slot]].weapon;
    if (weapon && weapon.requiredAmmoType) return weapon.requiredAmmoType;
  }
  return null;
}

/**
 * Rank consumable ammo candidates using the same official combat simulator.
 *
 * Only the Ammo slot is varied. The equipped weapon / armour / tools are read
 * from `inp.equipment` and never changed here or by the UI playbook. A
 * candidate must be owned (bank + currently equipped stack) and meet its
 * official level requirements. "Selected" is the highest-XP/h candidate that
 * can actually be used now: either it has bank stock to equip, or it is the
 * current stack and still has at least `ammo_min` rounds.
 * `ammo_candidate_ids` may add currently-unowned items for XP/h evaluation
 * only (the supply-chain policy decides whether they are craftable). They are
 * simulated with a virtual stock so they receive a comparable XP/h value, but
 * `selected` (the item that can actually be equipped right now) still only
 * uses owned stock or the current stack above `ammo_min`.
 */
export function evaluateConsumables(inp) {
  const levels = inp.levels || {};
  const equipment = inp.equipment || {};
  const bank = inp.bank || {};
  const currentItem = equipment.Ammo || null;
  const currentEquipped = currentItem ? Math.max(0, Math.trunc(Number(inp.ammo_count) || 0)) : 0;
  const ammoMin = Math.max(0, Math.trunc(Number(inp.ammo_min) || 0));
  const extraSupplyIds = new Set(Array.isArray(inp.ammo_candidate_ids)
    ? inp.ammo_candidate_ids.map(String) : []);
  const ammoType = requiredAmmoType(equipment);
  const base = {
    slot: 'Ammo',
    kind: 'ammo',
    required_ammo_type: ammoType,
    current_item: currentItem,
    current_equipped: currentEquipped,
    current_bank: currentItem ? Math.max(0, Number(bank[currentItem]) || 0) : 0,
    ammo_min: ammoMin,
    candidates: [],
    preferred: null,
    selected: null,
    icon_required: false,
    icon_ready: null,
    icon_status: null,
    skipped: [],
  };
  if (!ammoType) return base;
  const pool = Object.values(items).filter(it =>
    it && it.type === 'Ammo' && it.ammoType === ammoType &&
    requirementsMet(it, levels));
  for (const it of pool) {
    const equipped = it.id === currentItem ? currentEquipped : 0;
    const bankStock = Math.max(0, Math.trunc(Number(bank[it.id]) || 0));
    const total = equipped + bankStock;
    const supplyCandidate = total <= 0 && extraSupplyIds.has(it.id);
    if (total <= 0 && !supplyCandidate) continue;
    let out;
    try {
      out = evaluateMonsters({
        ...inp,
        // Ammunition ranking uses the same simulator, but when no food is
        // supplied (synthetic/legacy inputs) keep the historical ranking so
        // the ammo guard can still choose a usable stack. Real combat target
        // selection above is always survival-gated.
        enforce_safety: Boolean(inp.food),
        equipment: { ...equipment, Ammo: it.id },
        // Inventory is explicit here so bank stock is counted exactly once.
        // Unowned craftable candidates get virtual stock for the XP/h estimate;
        // they are never marked as currently equippable.
        ammo_stock: supplyCandidate ? Math.max(100000, ammoMin * 10) : total,
      });
    } catch (e) {
      base.skipped.push({ item: it.id, reason: 'sim:' + (e.message || e) });
      continue;
    }
    const best = out.best;
    if (!best) {
      base.skipped.push({ item: it.id, reason: 'no_safe_monster' });
      continue;
    }
    base.candidates.push({
      item: it.id,
      name: it.name,
      ammo_type: it.ammoType,
      strength_bonus: it.stats?.RangedStrengthBonus ?? null,
      equipped,
      bank: bankStock,
      inventory: total,
      owned: total > 0,
      craftable_candidate: supplyCandidate,
      can_equip_from_bank: bankStock > 0,
      xp_per_hour: Number(best.xp_per_hour) || 0,
      ammo_per_hour: Number(best.ammo_per_hour) || 0,
      ammo_hours: best.ammo_hours ?? null,
      monster_id: best.monster_id,
      monster_name: best.monster_name,
      area_id: best.area_id,
      area_name: best.area_name,
      can_idle: Boolean(best.can_idle),
    });
  }
  base.candidates.sort((a, b) =>
    b.xp_per_hour - a.xp_per_hour ||
    a.ammo_per_hour - b.ammo_per_hour ||
    String(a.item).localeCompare(String(b.item)));
  base.preferred = base.candidates[0] || null;
  const usableNow = base.candidates.filter(c =>
    c.can_equip_from_bank || (c.item === currentItem && c.equipped >= ammoMin));
  base.selected = usableNow[0] || null;
  if (base.selected) {
    base.icon_required = base.selected.item !== currentItem || base.selected.equipped < ammoMin;
    base.selected = {
      ...base.selected,
      requires_equip: base.icon_required,
    };
  }
  return base;
}

const isMain = Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const inp = JSON.parse(fs.readFileSync(0, 'utf8') || '{}');
  const out = evaluateMonsters(inp);
  out.consumable_choice = evaluateConsumables(inp);
  const selected = out.consumable_choice.selected;
  if (selected && out.consumable_choice.icon_required) {
    try {
      const prepared = await itemIcons.prepareIcon(selected.item);
      out.consumable_choice.icon_ready = true;
      out.consumable_choice.icon_status = prepared.status;
      if (prepared.warning) out.consumable_choice.icon_warning = prepared.warning;
    } catch (e) {
      out.consumable_choice.icon_ready = false;
      out.consumable_choice.icon_status = 'missing';
      out.consumable_choice.icon_error = String(e.message || e);
    }
  }
  process.stdout.write(JSON.stringify(out, null, 2) + '\n');
}
