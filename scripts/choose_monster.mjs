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
 *   { target, levels, equipment, ammo_count, bank, food, stance?, known_monsters? }
 * stdout: JSON with ranking + recommended monster.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(HERE, 'game_data');
const manifest = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'manifest.json'), 'utf8'));
const mod = await import(pathToFileURL(path.join(DATA_DIR, manifest.combat_module)).href);

// Exports of the site's minified combat module (stable within a build; verified
// by sync_game_data.js manifest). Names below reference exported symbols only.
const simulate = mod.T;   // Ue(levels, equipment, stanceId, monster, options, maxIterations)
const stances = mod.a;    // all combat stances, including per-skill XP ratios
const foods = mod.n;      // all food items with healing
const items = mod.s;      // all equipment definitions

// Embedded official game data JSON blocks (monsters / areas / items-recipes).
const source = fs.readFileSync(path.join(DATA_DIR, manifest.combat_module), 'utf8');
const blocks = [...source.matchAll(/JSON\.parse\(`(\[.*?\])`\)/gs)].map(m => JSON.parse(m[1]));
const monsters = blocks.find(a => a.length && a[0].combatLevel !== undefined);
const areas = blocks.find(a => a.length && a[0].enemies !== undefined);
if (!monsters || !areas) throw new Error('official monsters/areas JSON blocks not found');
const monsterById = new Map(monsters.map(m => [m.id, m]));
const foodById = new Map(foods.map(f => [f.id, f]));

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

  // Choose the stance with the highest official XP-per-damage ratio for target skill.
  const targetStances = stances.filter(s => (s.experience || []).some(e => e.skill === target));
  if (!targetStances.length) throw new Error('no stance grants ' + target + ' XP in official game data');
  const bestStance = targetStances.map(s => ({
    id: s.id,
    ratio: (s.experience || []).find(e => e.skill === target)?.perDamage || 0,
  })).sort((a, b) => b.ratio - a.ratio)[0].id;
  const stance = inp.stance && stances.some(s => s.id === inp.stance) ? inp.stance : bestStance;

  // Strip unknown equipment ids (e.g. entries not in this upstream build).
  const cleanEq = {};
  for (const [slot, id] of Object.entries(equipment)) {
    if (!id) continue;
    if (items[id]) cleanEq[slot] = id;
  }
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
    if (!areaUnlocked(area)) { skipped.push({ area: area.id, reason: 'locked' }); continue; }
    for (let idx = 0; idx < area.enemies.length; idx++) {
      const mon = monsterById.get(area.enemies[idx].enemy);
      if (!mon || mon.demoLocked) continue;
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
      const ammoStock = (ammoId ? (bank[ammoId] || 0) + (Number(inp.ammo_count) || 0) : 0);
      const foodStock = (foodId ? (bank[foodId] || 0) : 0);
      rows.push({
        monster_id: mon.id,
        monster_name: mon.name,
        combat_level: mon.combatLevel,
        max_hp: mon.maxHitpoints,
        area_id: area.id,
        area_name: area.name,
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
        can_idle: r.canIdle,
        idle_verdict: r.idleVerdict,
        estimates: r.estimates?.length ? r.estimates.map(e => e.name || e) : [],
      });
    }
  }

  rows.sort((a, b) => b.xp_per_hour - a.xp_per_hour || a.enemy_dps - b.enemy_dps);
  const unsafe = rows.filter(r => !r.can_idle);
  const safe = rows.filter(r => r.can_idle);
  const ranked = safe.length ? safe : rows;
  const best = ranked[0] || null;
  return {
    source: manifest.source,
    build: manifest.build,
    target,
    stance,
    stance_reason: 'highest official per-damage XP ratio for ' + target,
    best,
    ranking: ranked.slice(0, 20),
    unsafe: unsafe.slice(0, 10),
    evaluated: rows.length,
    skipped_count: skipped.length,
  };
}

const isMain = Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const inp = JSON.parse(fs.readFileSync(0, 'utf8') || '{}');
  process.stdout.write(JSON.stringify(evaluateMonsters(inp), null, 2) + '\n');
}
