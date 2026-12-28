'use strict';
/**
 * Read weapon type metadata (Sword / Bow / Wand / Staff ...) from the synced
 * official combat data. The game data module is an ES module with backtick
 * strings, so we only scan its item definitions with a narrow text match.
 */
const fs = require('node:fs');
const path = require('node:path');

const MAGIC = new Set(['Staff', 'Wand']);
const RANGED = new Set([
  'Bow', 'ThrowHammer', 'Boomerang', 'Crossbow', 'Crossbow2H', 'Javelin',
]);
const RANGED_OR_MAGIC = new Set([...RANGED, ...MAGIC]);

let cache = null;

function loadWeaponTypes() {
  if (cache) return cache;
  const dir = path.join(__dirname, 'game_data');
  const map = {};
  let file = null;
  try {
    file = fs.readdirSync(dir).find(name => /^combat\..*\.js$/.test(name)) || null;
  } catch (e) {
    file = null;
  }
  if (file) {
    const text = fs.readFileSync(path.join(dir, file), 'utf8');
    const idRe = /id:`([^`]+)`/g;
    let match;
    while ((match = idRe.exec(text))) {
      const start = match.index;
      const next = text.indexOf('id:`', start + 4);
      const chunk = text.slice(start, Math.min(next > 0 ? next : text.length, start + 1600));
      const weapon = chunk.match(/type:`Weapon`[\s\S]{0,600}?weapon:\{type:`([^`]+)`/);
      if (weapon) map[match[1]] = weapon[1];
    }
  }
  cache = map;
  return map;
}

function weaponTypeOf(itemId) {
  return loadWeaponTypes()[String(itemId || '')] || '';
}

function isMeleeWeapon(itemId) {
  const type = weaponTypeOf(itemId);
  return Boolean(type) && !RANGED_OR_MAGIC.has(type);
}

function isMagicWeapon(itemId) {
  return MAGIC.has(weaponTypeOf(itemId));
}

function isRangedWeapon(itemId) {
  return RANGED.has(weaponTypeOf(itemId));
}

/** Official weapon ids of one concrete weapon type (for example Bow). */
function idsOfType(type) {
  const wanted = String(type || '');
  return Object.entries(loadWeaponTypes())
    .filter(([, value]) => value === wanted)
    .map(([id]) => id);
}

module.exports = { weaponTypeOf, isMeleeWeapon, isMagicWeapon, isRangedWeapon, idsOfType };
