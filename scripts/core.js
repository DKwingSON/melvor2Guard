'use strict';
/**
 * Melvor Idle 2 read-only save parser (Node.js port of scripts/core.py).
 *
 * Reads the newest local .sav (Brotli stream, .NET BrotliStream without final
 * marker), decodes SaveHeader, skill levels/XP, bank records, equipment
 * loadouts. Never writes to the game directory.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { formatTimestamp, round } = require('./util');

const APPDATA = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
const SAVE_ROOTS = [
  path.join(APPDATA, 'Games By Malcs', 'Melvor Idle 2', 'steam'),
  path.join(APPDATA, 'Games By Malcs', 'Melvor Idle 2', 'local'),
];
const ALIVE_AGE_S = 75.0; // game autosaves every 10s; older than this => game paused/closed

// ---------------------------------------------------------------- save search

function findSave() {
  const cands = [];
  for (const root of SAVE_ROOTS) {
    let steamIds;
    try {
      steamIds = fs.readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory());
    } catch (e) {
      continue;
    }
    for (const d of steamIds) {
      const savesDir = path.join(root, d.name, 'saves');
      let files;
      try {
        files = fs.readdirSync(savesDir);
      } catch (e) {
        continue;
      }
      for (const f of files) {
        if (f.toLowerCase().endsWith('.sav')) cands.push(path.join(savesDir, f));
      }
    }
  }
  if (!cands.length) return null;
  const mtime = p => { try { return fs.statSync(p).mtimeMs; } catch (e) { return 0; } };
  cands.sort((a, b) => mtime(b) - mtime(a));
  return cands[0];
}

// ---------------------------------------------------------------- decompress

function decompressBytes(d) {
  // The .NET BrotliStream does not write the final marker; flush-mode decoding
  // (same as the old streaming brotli.Decompressor) accepts the truncated tail.
  return zlib.brotliDecompressSync(d, { finishFlush: zlib.constants.BROTLI_OPERATION_FLUSH });
}

function decompress(filePath) {
  return decompressBytes(fs.readFileSync(filePath));
}

// ---------------------------------------------------------------- header

class Reader {
  constructor(data) {
    this.d = data;
    this.pos = 0;
  }
  u8() { const v = this.d[this.pos]; this.pos += 1; return v; }
  i32() { const v = this.d.readInt32LE(this.pos); this.pos += 4; return v; }
  i64() { const v = this.d.readBigInt64LE(this.pos); this.pos += 8; return v; }
  read7() {
    let val = 0;
    let shift = 0;
    for (;;) {
      const b = this.u8();
      val |= (b & 0x7f) << shift;
      if (!(b & 0x80)) return val;
      shift += 7;
    }
  }
  rstr() {
    const n = this.read7();
    const s = this.d.subarray(this.pos, this.pos + n).toString('utf8');
    this.pos += n;
    return s;
  }
}

const YEAR1_MS = Date.parse('0001-01-01T00:00:00Z'); // -62135596800000; do not use Date.UTC(1,...)

function formatDotNetTicks(ticks) {
  // ticks = 100ns units since 0001-01-01; Python used datetime(1,1,1)+timedelta.
  const ms = Number(BigInt(ticks) / 10000n);
  const d = new Date(YEAR1_MS + ms);
  if (Number.isNaN(d.getTime())) return formatTimestamp(Date.now());
  return require('./util').nowStr(d);
}

function parseHeader(data) {
  const r = new Reader(data);
  const version = r.i32();
  const uidRaw = data.subarray(r.pos, r.pos + 16);
  r.pos += 16;
  const h = uidRaw.toString('hex');
  const uid = [h.slice(0, 8), h.slice(8, 12), h.slice(12, 16), h.slice(16, 20), h.slice(20)].join('-');
  const name = r.rstr();
  const gamemode = r.rstr();
  const rawts = r.i64();
  const ticks = rawts & 0x3fffffffffffffffn;
  const timestamp = formatDotNetTicks(ticks);
  const entity = r.rstr();
  const entityIcon = r.rstr();
  const action = r.rstr();
  const actionIcon = r.rstr();
  const totalLevel = r.i32();
  const gp = Number(r.i64());
  const slayer = Number(r.i64());
  const isDemo = Boolean(r.u8());
  const basename = s => path.win32.basename(String(s).replaceAll('res://', ''));
  return {
    Version: version, UUID: uid, CharacterName: name,
    Gamemode: gamemode, Timestamp: timestamp,
    ActiveEntityName: entity, ActiveActionName: action,
    ActiveEntityIcon: basename(entityIcon),
    ActiveActionIcon: basename(actionIcon),
    TotalLevel: totalLevel, GP: gp, SlayerCoins: slayer,
    IsDemo: isDemo, header_end: r.pos,
  };
}

// ---------------------------------------------------------------- skills

const SCALING = 0.25;
const EXP_SCALING = 300.0;
const BASE = 2.0 ** (1.0 / 7.0);
const SKILL_ZH = {
  Attack: '攻击', Strength: '力量', Defence: '防御', Hitpoints: '生命值',
  Ranged: '远程', Magic: '魔法', Prayer: '祝祭', Slayer: '屠杀者',
  Farming: '农务', Ranching: '畜牧', Woodcutting: '伐木', Firemaking: '生火',
  Fishing: '钓鱼', Cooking: '烹饪', Mining: '采矿', Smithing: '锻造',
  Fletching: '弓匠', Crafting: '制造', Runecrafting: '符文锻造',
  Hunting: '狩猎', Beastcrafting: '猎物加工', Astrology: '星象学',
  Herblore: '草药学', Thieving: '扒窃', Agility: '灵巧',
};
const SKILL_ALIASES = {};
for (const [k, v] of Object.entries(SKILL_ZH)) {
  SKILL_ALIASES[v] = k;
  SKILL_ALIASES[k.toLowerCase()] = k;
}
Object.assign(SKILL_ALIASES, {
  '远程攻击': 'Ranged', range: 'Ranged', smith: 'Smithing',
  fletch: 'Fletching', woodcut: 'Woodcutting', wc: 'Woodcutting',
});

function resolveSkill(name) {
  if (name in SKILL_ZH) return name;
  const key = String(name).trim();
  if (key in SKILL_ALIASES) return SKILL_ALIASES[key];
  if (key.toLowerCase() in SKILL_ALIASES) return SKILL_ALIASES[key.toLowerCase()];
  return null;
}

function buildXpTable(maxLevel = 120) {
  const cache = new Array(maxLevel).fill(0.0);
  let xpSum = 0.0;
  for (let level = 1; level < maxLevel; level++) {
    xpSum += Math.floor(level + EXP_SCALING * (BASE ** level));
    cache[level] = Math.floor(SCALING * xpSum);
  }
  return cache;
}

const XP_TABLE = buildXpTable();

function levelFromXp(xp) {
  if (xp <= 0) return 1;
  for (let n = 1; n < XP_TABLE.length; n++) {
    if (XP_TABLE[n] > xp) return n;
  }
  return XP_TABLE.length - 1;
}

// The save contains more than one `Experience` field per skill-like record
// (for example combat structures also mention Magic/Defence experience). Only
// the contiguous skill block, in the game's canonical skill order, is the
// character's real skill table. Parsing by order prevents unrelated duplicate
// keys later in the save from overwriting a valid skill value.
const SKILL_ORDER = [
  'Woodcutting', 'Mining', 'Fishing', 'Firemaking', 'Smithing', 'Cooking',
  'Crafting', 'Runecrafting', 'Fletching', 'Farming', 'Ranching', 'Hunting',
  'Beastcrafting', 'Attack', 'Strength', 'Defence', 'Ranged', 'Magic',
  'Hitpoints', 'Prayer', 'Agility', 'Herblore', 'Thieving', 'Slayer',
  'Astrology',
];

function readSkills(d) {
  const pat = Buffer.from('\nExperience\x08\x00\x00\x00', 'latin1');
  const candidates = [];
  let start = 0;
  for (;;) {
    const i = d.indexOf(pat, start);
    if (i < 0) break;
    start = i + 1;
    const xp = d.readDoubleLE(i + pat.length);
    const needle = Buffer.from('MelvorBase:', 'latin1');
    const winStart = Math.max(0, i - 100);
    const jRel = d.subarray(winStart, i).lastIndexOf(needle);
    const j = jRel < 0 ? -1 : winStart + jRel;
    if (j < 1) continue;
    const n = d[j - 1];
    const key = d.subarray(j, j + n).toString('utf8').split(':').pop();
    if (!Number.isFinite(xp) || xp < 0 || xp > 1e12) continue;
    candidates.push({ key, xp });
  }
  const rows = {};
  let next = 0;
  for (const candidate of candidates) {
    if (candidate.key !== SKILL_ORDER[next]) continue;
    rows[candidate.key] = {
      xp: round(candidate.xp, 2),
      level: levelFromXp(candidate.xp),
    };
    next += 1;
    if (next === SKILL_ORDER.length) break;
  }
  return rows;
}

// ---------------------------------------------------------------- bank

function read7At(d, pos) {
  let val = 0;
  let shift = 0;
  for (;;) {
    if (pos >= d.length) return [null, null];
    const b = d[pos];
    pos += 1;
    val |= (b & 0x7f) << shift;
    if (!(b & 0x80)) return [val, pos];
    shift += 7;
    if (shift > 21) return [null, null];
  }
}

/** Record: [6B LE qty][7-bit len][UTF-8 item id starting with MelvorBase:] */
function parseBankRec(d, pos) {
  if (pos + 7 > d.length) return null;
  let qty = 0;
  for (let k = 0; k < 6; k++) qty += d[pos + k] * (2 ** (8 * k));
  const [n, j] = read7At(d, pos + 6);
  if (n === null || !(n >= 6 && n <= 80) || j + n > d.length) return null;
  const key = d.subarray(j, j + n);
  const prefix = Buffer.from('MelvorBase:', 'latin1');
  if (!key.subarray(0, prefix.length).equals(prefix)) return null;
  for (const c of key) {
    if (!(c >= 32 && c < 127)) return null;
  }
  return { start: pos, id: key.toString('utf8').slice('MelvorBase:'.length), qty, end: j + n };
}

function walkBankBackToStart(d, anchorKey = Buffer.from('\x14MelvorBase:CopperOre', 'latin1')) {
  const i = d.indexOf(anchorKey);
  if (i < 0) return -1;
  let cur = i - 6;
  const prefix = Buffer.from('MelvorBase:', 'latin1');
  for (let n = 0; n < 800; n++) {
    let prev = null;
    for (let p = cur - 1; p > Math.max(-1, cur - 110); p--) {
      if (p + 7 > d.length || p + 7 + 10 > cur) continue;
      const len = d[p + 6];
      if (!(len >= 11 && len <= 80) || p + 7 + len !== cur) continue;
      const key = d.subarray(p + 7, cur);
      if (!key.subarray(0, prefix.length).equals(prefix)) continue;
      let ascii = true;
      for (const c of key) {
        if (!(c >= 32 && c < 127)) { ascii = false; break; }
      }
      if (ascii) { prev = p; break; }
    }
    if (prev === null) break;
    cur = prev;
  }
  return cur;
}

const BANK_TAB_HDR = Buffer.from(
  '0000000000ffffff7f00000000ffffff7f0100', 'hex');

function parseBankBlock(d, pos) {
  const out = {};
  for (;;) {
    const rec = parseBankRec(d, pos);
    if (!rec) break;
    out[rec.id] = rec.qty;
    pos = rec.end;
  }
  return [out, pos];
}

function readBank(d) {
  const bank = {};
  const pos = walkBankBackToStart(d);
  if (pos >= 0) {
    const [inv] = parseBankBlock(d, pos);
    Object.assign(bank, inv);
  }
  let start = 0;
  for (;;) {
    const i = d.indexOf(BANK_TAB_HDR, start);
    if (i < 0) break;
    start = i + 1;
    const cnt = d.readInt32LE(i + BANK_TAB_HDR.length);
    if (!(cnt >= 0 && cnt <= 500)) continue;
    let p = i + BANK_TAB_HDR.length + 4;
    const tab = {};
    let ok = true;
    for (let n = 0; n < cnt; n++) {
      const rec = parseBankRec(d, p);
      if (!rec) { ok = false; break; }
      tab[rec.id] = rec.qty;
      p = rec.end;
    }
    if (ok) Object.assign(bank, tab);
  }
  return bank;
}

// ---------------------------------------------------------------- food selection

function readFood(d) {
  const out = { default: null, loadouts: {}, skills: {} };
  const marker = Buffer.from('\x04Food', 'latin1');
  const itemRe = /MelvorBase:([A-Za-z0-9_]+)/;
  const loadoutRe = /MelvorBase:(Loadout\d)[\x00-\x40]MelvorBase:([A-Za-z0-9_]+)/g;
  let i = d.indexOf(marker);
  while (i >= 0) {
    const chunk = d.subarray(i, i + 220).toString('latin1');
    const m = chunk.slice(0, 60).match(itemRe);
    if (chunk.includes('MelvorBase:Loadout')) {
      if (m && !out.default) out.default = m[1];
      for (const mm of chunk.matchAll(loadoutRe)) out.loadouts[mm[1]] = mm[2];
    } else if (m) {
      // Skilling states (e.g. Thieving, Agility) embed their own Food block
      // with the food they currently eat. The nearest MelvorBase key before
      // the block identifies the owning skill.
      const before = d.subarray(Math.max(0, i - 600), i).toString('latin1');
      const keys = [...before.matchAll(/MelvorBase:([A-Za-z0-9_]+)/g)];
      const skill = keys.length ? keys[keys.length - 1][1] : null;
      if (skill && Object.prototype.hasOwnProperty.call(SKILL_ZH, skill)) {
        out.skills[skill] = m[1];
      }
    }
    i = d.indexOf(marker, i + 1);
  }
  return out;
}

/** Current food for a skill, falling back to the global/default food slot. */
function selectedFood(state, skill = null) {
  const food = state && state.food ? state.food : (state || {});
  const skills = food.skills || {};
  if (skill && skills[skill]) return skills[skill];
  return food.default || '';
}

// ---------------------------------------------------------------- toolbelt

const TOOLBELT_SLOTS = ['Helmet', 'Torso', 'Legs', 'Boots', 'Tool', 'Potion', 'Gloves',
  'Cape', 'Utility1', 'Utility2', 'Catalyst'];

/**
 * Read one skill's toolbelt from the save. The save stores each skill object
 * with a `Toolbelt` dictionary; empty slots are `-1` and occupied slots hold
 * an item array. We locate that dictionary by its short Godot string key and
 * then only accept the known `<Skill><Slot>` keys of the requested skill.
 */
function readToolbelt(d, skill = 'Thieving') {
  const marker = Buffer.from('\x08Toolbelt', 'latin1');
  let pos = d.indexOf(marker);
  while (pos >= 0) {
    let seg = d.subarray(pos, Math.min(d.length, pos + 2800)).toString('latin1');
    const blockEnd = seg.indexOf('ToolbeltEquipping');
    if (blockEnd >= 0) seg = seg.slice(0, blockEnd);
    const present = TOOLBELT_SLOTS.some(slot =>
      seg.includes(`MelvorBase:${skill}${slot}`));
    if (present) {
      const out = {};
      for (const slot of TOOLBELT_SLOTS) {
        const key = `MelvorBase:${skill}${slot}`;
        const k = seg.indexOf(key);
        if (k < 0) continue;
        const n = seg.indexOf('MelvorBase:', k + key.length);
        if (n < 0) continue;
        const m = seg.slice(n + 'MelvorBase:'.length).match(/^[A-Za-z0-9_]+/);
        if (!m) continue;
        const candidate = m[0];
        const isNextSlot = candidate.startsWith(skill) &&
          TOOLBELT_SLOTS.includes(candidate.slice(skill.length));
        if (!isNextSlot) out[slot] = candidate;
      }
      if (Object.keys(out).length) return out;
    }
    pos = d.indexOf(marker, pos + 1);
  }
  return {};
}

// ---------------------------------------------------------------- lifetime kills

/**
 * Read the lifetime per-monster kill statistics from the save.
 *
 * The CharacterStatistics dictionary stores `CombatEnemyKilled` as an inner
 * dictionary: [int32 byte-size][int32 entry count] then `count` pairs of
 * [double kills][7-bit length][MelvorBase:<MonsterId>]. Only the inner layout
 * is accepted; the record must be fully within the declared byte size. A save
 * without the statistic (nobody killed yet) simply yields {}.
 */
function readMonsterKills(d) {
  const out = {};
  const key = Buffer.from('MelvorBase:CombatEnemyKilled', 'latin1');
  const idx = d.indexOf(key);
  if (idx < 0) return out;
  let pos = idx + key.length;
  if (pos + 8 > d.length) return out;
  const size = d.readInt32LE(pos); pos += 4;
  const cnt = d.readInt32LE(pos); pos += 4;
  if (!(size >= 0 && size <= 2 * 1024 * 1024) || !(cnt >= 0 && cnt <= 1000)) return out;
  const end = pos + size;
  if (end > d.length) return out;
  const prefix = 'MelvorBase:';
  for (let i = 0; i < cnt; i++) {
    if (pos + 9 > end) return out;
    const kills = d.readDoubleLE(pos); pos += 8;
    const n = d[pos]; pos += 1;
    if (!(n > prefix.length && n <= 80) || pos + n > end) return out;
    const raw = d.subarray(pos, pos + n).toString('latin1');
    pos += n;
    if (!raw.startsWith(prefix)) return out;
    const id = raw.slice(prefix.length);
    if (!/^[A-Za-z0-9_]+$/.test(id)) return out;
    if (Number.isFinite(kills) && kills > 0) out[id] = Math.min(1e9, Math.trunc(kills));
  }
  return out;
}

// ------------------------------------------------------- thieving loot stats

/**
 * Read the lifetime per-item Thieving loot statistics from the save.
 *
 * Thieving.Statistics stores `ThievingItemGained` as an inner dictionary:
 * [int32 byte-size][int32 entry count] then `count` pairs of
 * [double quantity][7-bit length][MelvorBase:<ItemId>]. Only the inner layout
 * is accepted; a malformed record is rejected as a whole and yields {} so the
 * caller never mistakes a partial parse for "all loot obtained".
 */
function readThievingItemGained(d) {
  const out = {};
  const key = Buffer.from('MelvorBase:ThievingItemGained', 'latin1');
  const idx = d.indexOf(key);
  if (idx < 0) return out;
  let pos = idx + key.length;
  if (pos + 8 > d.length) return out;
  const size = d.readInt32LE(pos); pos += 4;
  const cnt = d.readInt32LE(pos); pos += 4;
  if (!(size >= 0 && size <= 2 * 1024 * 1024) || !(cnt >= 0 && cnt <= 5000)) return out;
  const end = pos + size;
  if (end > d.length) return out;
  const prefix = 'MelvorBase:';
  for (let i = 0; i < cnt; i++) {
    if (pos + 9 > end) return {};
    const gained = d.readDoubleLE(pos); pos += 8;
    const n = d[pos]; pos += 1;
    if (!(n > prefix.length && n <= 80) || pos + n > end) return {};
    const raw = d.subarray(pos, pos + n).toString('latin1');
    pos += n;
    if (!raw.startsWith(prefix)) return {};
    const id = raw.slice(prefix.length);
    if (!/^[A-Za-z0-9_]+$/.test(id)) return {};
    if (Number.isFinite(gained) && gained > 0) out[id] = Math.min(1e9, Math.trunc(gained));
  }
  return out;
}

// ---------------------------------------------------------------- equipment

const SLOTS = ['Helmet', 'Cape', 'Amulet', 'Ammo', 'Weapon', 'Torso', 'Offhand',
  'Legs', 'RingSlot1', 'Gloves', 'Boots'];

function readEquipment(d) {
  const i = d.indexOf('Equipment');
  if (i < 0) return {};
  let end = d.indexOf('Item', i);
  if (end < 0 || end - i > 4000) end = i + 3000;
  const text = d.subarray(i, Math.min(end, d.length)).toString('latin1');
  const keys = [...text.matchAll(/MelvorBase:[A-Za-z0-9_]+/g)].map(m => m[0].split(':').pop());
  const groups = {};
  let cur = 'Equipment';
  groups[cur] = [];
  for (const k of keys) {
    if (k.startsWith('Loadout')) {
      cur = k;
      if (!(cur in groups)) groups[cur] = [];
    } else {
      groups[cur].push(k);
    }
  }
  const out = {};
  for (const [g, toks] of Object.entries(groups)) {
    const slots = {};
    let curSlot = null;
    for (const t of toks) {
      if (SLOTS.includes(t)) {
        curSlot = t;
        slots[curSlot] = null;
      } else if (curSlot) {
        slots[curSlot] = t;
        curSlot = null;
      }
    }
    out[g] = {};
    for (const [k, v] of Object.entries(slots)) {
      if (v) out[g][k] = v;
    }
  }
  return out;
}

/** Stack counts of equipped slots per loadout: {'Equipment': {'Ammo': 606}, ...}. */
function readEquipmentCounts(d) {
  const i = d.indexOf('Equipment');
  if (i < 0) return {};
  let end = d.indexOf('Item', i);
  if (end < 0 || end - i > 4000) end = i + 3000;
  end = Math.min(end, d.length);
  const text = d.subarray(i, end).toString('latin1');
  const slotRe = new RegExp('(?<![A-Za-z0-9_])MelvorBase:(' + SLOTS.join('|') + ')(?![A-Za-z0-9_])', 'g');
  const groupRe = /MelvorBase:(Loadout\d+)/g;
  const events = [];
  for (const m of text.matchAll(slotRe)) {
    events.push({ pos: i + m.index, kind: 'slot', slot: m[1], end: i + m.index + m[0].length });
  }
  for (const m of text.matchAll(groupRe)) {
    events.push({ pos: i + m.index, kind: 'group', group: m[1] });
  }
  events.sort((a, b) => a.pos - b.pos);
  const out = { Equipment: {} };
  let cur = 'Equipment';
  for (const ev of events) {
    if (ev.kind === 'group') {
      cur = ev.group;
      if (!(cur in out)) out[cur] = {};
      continue;
    }
    const vpos = ev.end;
    if (vpos + 8 > end) continue;
    const vlen = d.readInt32LE(vpos);
    if (!(vlen >= 0 && vlen <= 256)) continue;
    const cnt = d.readInt32LE(vpos + 4);
    if (cnt > 0) out[cur][ev.slot] = cnt;
  }
  return out;
}

function equippedItems(equipment) {
  const s = new Set();
  for (const g of Object.values(equipment || {})) {
    for (const v of Object.values(g || {})) {
      if (v) s.add(v);
    }
  }
  return s;
}

// ---------------------------------------------------------------- state

function readState() {
  const savePath = findSave();
  if (!savePath) {
    return {
      alive: false, error: 'save file not found',
      active: { entity: '', action: '' }, skills: {}, bank: {},
      equipment: {}, food: { default: null, loadouts: {}, skills: {} }, header: {}, toolbelts: {},
      monster_kills: {}, thieving_item_gained: {},
    };
  }
  const mtimeMs = fs.statSync(savePath).mtimeMs;
  const age = Math.max(0.0, Date.now() / 1000 - mtimeMs / 1000);
  const data = decompress(savePath);
  const header = parseHeader(data);
  const skills = readSkills(data);
  const bank = readBank(data);
  const equipment = readEquipment(data);
  const equipmentCounts = readEquipmentCounts(data);
  const food = readFood(data);
  const toolbelts = { Thieving: readToolbelt(data, 'Thieving') };
  const monsterKills = readMonsterKills(data);
  const thievingItemGained = readThievingItemGained(data);
  return {
    alive: age <= ALIVE_AGE_S,
    age_s: round(age, 1),
    save: savePath,
    save_time: formatTimestamp(mtimeMs),
    header,
    active: {
      entity: header.ActiveEntityName || '',
      action: header.ActiveActionName || '',
    },
    skills,
    bank,
    equipment,
    equipment_counts: equipmentCounts,
    equipped: [...equippedItems(equipment)].sort(),
    food,
    toolbelts,
    monster_kills: monsterKills,
    thieving_item_gained: thievingItemGained,
  };
}

module.exports = {
  SAVE_ROOTS, ALIVE_AGE_S, XP_TABLE, SKILL_ZH, SKILL_ALIASES, SKILL_ORDER, SLOTS, TOOLBELT_SLOTS,
  findSave, decompressBytes, decompress, parseHeader, resolveSkill,
  buildXpTable, levelFromXp, readSkills, readBank, readFood, readEquipment,
  selectedFood, readToolbelt, readEquipmentCounts, readMonsterKills,
  readThievingItemGained, equippedItems, readState,
};

if (require.main === module) {
  const st = readState();
  const brief = {};
  for (const [k, v] of Object.entries(st)) {
    if (k !== 'skills' && k !== 'bank') brief[k] = v;
  }
  console.log(JSON.stringify(brief, null, 1).slice(0, 3000));
  console.log('bank items:', Object.keys(st.bank || {}).length,
    'skills:', Object.keys(st.skills || {}).length);
}
