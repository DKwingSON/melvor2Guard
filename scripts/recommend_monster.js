'use strict';
/**
 * Recommend the best monster for a target skill using official game data.
 * Node.js port of scripts/recommend_monster.py.
 *
 * Reads the character's levels/equipment/food/bank from the local .sav, then
 * runs scripts/choose_monster.mjs (which imports the melvor2.com official
 * combat module) to evaluate every monster against the official formulas.
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const core = require('./core');

const HERE = __dirname;
const DATA_DIR = path.join(HERE, 'game_data');

/** Load official monsters/areas ids embedded in the synced upstream bundle. */
function officialTables() {
  const manifest = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'manifest.json'), 'utf8'));
  const src = fs.readFileSync(path.join(DATA_DIR, manifest.combat_module), 'utf8');
  const blocks = [];
  const re = /JSON\.parse\(`(\[.*?\])`\)/gs;
  for (const m of src.matchAll(re)) blocks.push(JSON.parse(m[1]));
  const monsters = blocks.find(b => b.length && b[0].combatLevel !== undefined);
  const areas = blocks.find(b => b.length && b[0].enemies !== undefined);
  return [manifest, new Set(monsters.map(m => m.id)), new Set(areas.map(a => a.id))];
}

let monsterListCache = null;

/** Official monster definitions embedded in the synced upstream combat module. */
function officialMonsters() {
  if (monsterListCache) return monsterListCache;
  const manifest = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'manifest.json'), 'utf8'));
  const src = fs.readFileSync(path.join(DATA_DIR, manifest.combat_module), 'utf8');
  const blocks = [...src.matchAll(/JSON\.parse\(`(\[.*?\])`\)/gs)].map(m => JSON.parse(m[1]));
  const monsters = blocks.find(b => b.length && b[0].combatLevel !== undefined) || [];
  monsterListCache = monsters.map(m => ({
    id: m.id, name: m.name, combat_level: m.combatLevel,
    max_hp: m.maxHitpoints, demo_locked: Boolean(m.demoLocked),
  }));
  return monsterListCache;
}

/**
 * Extract (area, monster) kill-statistic pairs from the raw save as evidence
 * that an area has been reached (used only for non-level unlock gates).
 */
function readKnownMonsters(d, monsterIds, areaIds) {
  const txt = d.toString('latin1');
  const pairs = new Set();
  const re = /MelvorBase:([A-Za-z0-9_]+)([^\n]{0,4})MelvorBase:([A-Za-z0-9_]+)/g;
  for (const m of txt.matchAll(re)) {
    const a = m[1];
    const mon = m[3];
    if (areaIds.has(a) && monsterIds.has(mon)) pairs.add(mon);
  }
  return [...pairs].sort();
}

/** Build the official-simulator input from the local save/state. */
function buildInput(target = 'Ranged', state = null, options = {}) {
  const [manifest, monsterIds, areaIds] = officialTables();
  const st = state || core.readState();
  const d = core.decompress(core.findSave());
  const levels = {};
  for (const [k, v] of Object.entries(st.skills || {})) levels[k] = v.level;
  let ammoMin = 0;
  try {
    const plans = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'data', 'plans.json'), 'utf8'));
    ammoMin = Math.max(0, Math.trunc(Number((((plans.skills || {})[target] || {}).ammo || {}).min) || 0));
  } catch (e) {
    ammoMin = 0;
  }
  return {
    target,
    levels,
    equipment: (st.equipment || {}).Equipment || {},
    ammo_count: ((st.equipment_counts || {}).Equipment || {}).Ammo || 0,
    ammo_min: ammoMin,
    ammo_candidate_ids: (Array.isArray(options.ammo_candidate_ids) && options.ammo_candidate_ids.length)
      ? options.ammo_candidate_ids.map(String) : null,
    bank: st.bank || {},
    food: core.selectedFood(st, target),
    known_monsters: readKnownMonsters(d, monsterIds, areaIds),
    area_categories: (Array.isArray(options.area_categories) && options.area_categories.length)
      ? options.area_categories : null,
    area_ids: (Array.isArray(options.area_ids) && options.area_ids.length)
      ? options.area_ids : null,
    monster_ids: (Array.isArray(options.monster_ids) && options.monster_ids.length)
      ? options.monster_ids : null,
  };
}

function recommend(target = 'Ranged', state = null, verbose = false, options = {}) {
  const inp = buildInput(target, state, options);
  let stdout;
  try {
    // Use the current Node executable so the helper always runs on the same runtime.
    stdout = execFileSync(process.execPath, [path.join(HERE, 'choose_monster.mjs')], {
      input: JSON.stringify(inp), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
      windowsHide: true,
    });
  } catch (e) {
    const stderr = e.stderr ? String(e.stderr) : String(e.message || e);
    throw new Error('choose_monster.mjs failed: ' + stderr.slice(0, 500));
  }
  const out = JSON.parse(stdout);
  if (verbose) {
    console.log('source:', out.source, 'build:', out.build, 'stance:', out.stance);
    console.log('evaluated:', out.evaluated, 'safe:', out.ranking.length, 'unsafe:', out.unsafe.length);
    for (const x of out.ranking.slice(0, 15)) {
      console.log('  %s %s lv%s xp/h=%s kill=%ss edps=%s food/h=%s ammo/h=%s',
        String(x.monster_id).padEnd(22), String(x.area_id).padEnd(22),
        String(x.combat_level).padEnd(3), String(x.xp_per_hour).padEnd(7),
        x.kill_time_s.toFixed(1), Number(x.enemy_dps).toFixed(2),
        (Number(x.food_per_hour) || 0).toFixed(1), (Number(x.ammo_per_hour) || 0).toFixed(1));
    }
  }
  return out;
}

module.exports = { DATA_DIR, officialTables, officialMonsters, readKnownMonsters, buildInput, recommend };

if (require.main === module) {
  const args = process.argv.slice(2);
  const verbose = args.includes('--verbose') || args.includes('-v');
  const target = args.find(a => !a.startsWith('-')) || 'Ranged';
  const out = recommend(target, null, verbose);
  console.log(JSON.stringify(out.best, null, 2));
}
