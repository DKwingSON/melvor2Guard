'use strict';
/**
 * Generate the compact completion metadata used by scripts/completion.js.
 *
 * The game's official six-pillar Completion Log is computed from the save plus
 * the registry embedded in the installed game package
 * (Data/Packages/MelvorBase.json). The website exposes the combat/recipe data
 * but not this completion registry, so this script reads the game package
 * directly in read-only mode. It never writes to the game installation.
 *
 * Usage:
 *   node scripts/sync_completion_data.js --game "<Melvor Idle 2 install dir>"
 *   node scripts/sync_completion_data.js --melvorbase "<path to MelvorBase.json>"
 *   node scripts/sync_completion_data.js           (auto-detects running Melvor2.exe)
 */
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const core = require('./core');
const { nowStr } = require('./util');

const DATA_DIR = path.join(__dirname, 'game_data');
const OUT_FILE = path.join(DATA_DIR, 'completion.json');
const PACK_FILE = 'Data/Packages/MelvorBase.json';
const PREFIX = 'MelvorBase:';

function strip(ref) {
  if (ref === null || ref === undefined) return ref;
  const s = String(ref);
  const i = s.indexOf(':');
  return i >= 0 ? s.slice(i + 1) : s;
}

function listOf(value) {
  return Array.isArray(value) ? value : Object.values(value || {});
}

// ---------------------------------------------------------------- Godot pack

function readAt(fd, pos, len) {
  const buf = Buffer.alloc(len);
  let read = 0;
  while (read < len) {
    const n = fs.readSync(fd, buf, read, len - read, pos + read);
    if (!n) break;
    read += n;
  }
  return buf;
}

function packDirectory(fd, size, base) {
  const h = readAt(fd, base, 40);
  if (h.toString('latin1', 0, 4) !== 'GDPC') throw new Error('not a pack header');
  const fmt = h.readUInt32LE(4);
  const major = h.readUInt32LE(8);
  if (major !== 4 || fmt < 2) throw new Error('not a Godot 4 pack');
  const flags = h.readUInt32LE(20);
  if (flags & 1) throw new Error('pack directory is encrypted');
  const fileBase = Number(h.readBigUInt64LE(24));
  const dirStart = fmt >= 3 ? base + Number(h.readBigUInt64LE(32)) : base + 32 + 64;
  if (dirStart + 4 > size) throw new Error('bad directory offset');
  const count = readAt(fd, dirStart, 4).readUInt32LE(0);
  if (!(count > 0 && count < 1000000)) throw new Error('implausible file count');
  const d = readAt(fd, dirStart + 4, Math.min(size - dirStart - 4, count * 512 + 4096));
  const rel = Boolean(flags & 2);
  const out = new Map();
  let p = 0;
  for (let i = 0; i < count; i++) {
    if (p + 4 > d.length) throw new Error('truncated pack directory');
    const n = d.readUInt32LE(p);
    p += 4;
    if (n > 4096 || p + n + 36 > d.length) throw new Error('bad pack entry');
    const name = d.toString('utf8', p, p + n).replace(/\0+$/, '').replace(/^res:\/\//, '');
    p += n;
    const off = Number(d.readBigUInt64LE(p));
    const fsize = Number(d.readBigUInt64LE(p + 8));
    p += 16 + 16 + 4;
    out.set(name, [(rel ? base + fileBase : fileBase) + off, fsize]);
  }
  return out;
}

/** Extract one file from the Godot pack embedded in Melvor2.exe, read-only. */
function extractFromExe(exe, wanted = PACK_FILE) {
  const fd = fs.openSync(exe, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const CHUNK = 64 << 20;
    const buf = Buffer.alloc(CHUNK);
    const hits = [];
    let pos = 0;
    let tail = Buffer.alloc(0);
    while (pos < size) {
      const n = fs.readSync(fd, buf, 0, CHUNK, pos);
      if (!n) break;
      const block = Buffer.concat([tail, buf.subarray(0, n)]);
      let i = block.indexOf('GDPC');
      while (i !== -1) {
        hits.push(pos - tail.length + i);
        i = block.indexOf('GDPC', i + 1);
      }
      tail = block.subarray(Math.max(0, block.length - 3));
      pos += n;
    }
    for (const base of hits.reverse()) {
      try {
        const dir = packDirectory(fd, size, base);
        if (!dir.has(wanted)) continue;
        const [start, len] = dir.get(wanted);
        return readAt(fd, start, len);
      } catch (e) {
        // Not a pack header; keep scanning the remaining GDPC hits.
      }
    }
    throw new Error(`Could not find ${wanted} inside ${exe}`);
  } finally {
    fs.closeSync(fd);
  }
}

/** Locate Melvor2.exe from an explicit path, env var, or the running process. */
function findGameExe(explicit) {
  if (explicit) {
    const st = fs.statSync(explicit);
    return st.isDirectory() ? path.join(explicit, 'Melvor2.exe') : explicit;
  }
  if (process.env.MELVOR_GAME_DIR) {
    return path.join(process.env.MELVOR_GAME_DIR, 'Melvor2.exe');
  }
  if (process.platform === 'win32') {
    const r = spawnSync('powershell', ['-NoProfile', '-Command',
      '(Get-Process Melvor2 -ErrorAction SilentlyContinue | Select-Object -First 1).Path'],
    { encoding: 'utf8', windowsHide: true });
    const found = (r.stdout || '').trim();
    if (found && fs.existsSync(found)) return found;
  }
  return null;
}

// ------------------------------------------------------------ registry build

function normalizeCondition(goal) {
  if (!goal) return null;
  const type = strip(goal.Type) || 'Unknown';
  const d = goal.Data || {};
  if (type === 'Level') {
    return {
      type,
      skill: strip((d.Component || {}).Entity),
      level: Number(d.Level ?? 1),
    };
  }
  if (type === 'PetUnlocked') return { type, pet: strip(d.Pet) };
  if (type === 'AstrologyMinorNodeUnlockCount' ||
      type === 'AstrologyMajorNodeUnlockCount') {
    return { type, constellation: strip(d.Constellation), count: Number(d.Count ?? 1) };
  }
  if (type === 'AgilityTechniqueLevel') {
    return { type, technique: strip(d.Technique), level: Number(d.Level ?? 1) };
  }
  if (type === 'AgilityNumTechniquesLevel') {
    return { type, level: Number(d.Level ?? 1), count: Number(d.NumTechniques ?? 1) };
  }
  const statistic = strip(d.Statistic);
  if (statistic) {
    const keys = Object.entries(d)
      .filter(([key, value]) => !['Statistic', 'Value', 'IsOr'].includes(key) &&
        typeof value === 'string' && value.startsWith(PREFIX))
      .map(([, value]) => strip(value));
    return { type: 'Statistic', statistic, value: Number(d.Value ?? 1), keys };
  }
  // Hunting journal conditions are not decoded from the save. They stay an
  // explicit unknown type so the runtime can report them as undecoded instead
  // of silently counting the task as met.
  return { type };
}

function buildRegistry(raw) {
  const objects = {};
  for (const [kind, value] of Object.entries(raw.Objects || {})) {
    const map = {};
    for (const o of listOf(value)) {
      if (o && typeof o === 'object' && o.Id) map[o.Id] = o;
    }
    objects[kind] = map;
  }
  const config = {};
  for (const [entity, value] of Object.entries(raw.EntityConfig || {})) {
    config[strip(entity)] = value;
  }

  const skills = core.SKILL_ORDER.slice();
  for (const skill of skills) {
    if (!config[skill]) throw new Error(`MelvorBase.json has no skill config for ${skill}`);
  }

  const itemIds = listOf(objects.Item)
    .filter(o => !o.IgnoreCompletion).map(o => o.Id);
  const enemyIds = listOf(objects.Enemy)
    .filter(o => !o.IgnoreCompletion).map(o => o.Id);

  const petIds = [];
  for (const cfg of Object.values(config)) {
    for (const ref of cfg.Pets || []) {
      const id = strip(ref && typeof ref === 'object' ? ref.Id : ref);
      if (objects.Pet && objects.Pet[id] && !petIds.includes(id)) petIds.push(id);
    }
  }

  const questConfig = (config.Quests || {}).Quests || [];
  const questIds = questConfig
    .map(ref => strip(ref && typeof ref === 'object' ? ref.Id : ref))
    .filter(id => objects.Quest && objects.Quest[id] && !objects.Quest[id].IgnoreCompletion);

  const agilityTechniques = {};
  for (const tech of listOf(objects.AgilityTechnique)) {
    agilityTechniques[tech.Id] = Number(tech.LevelCap || 99);
  }

  const nodeType = {};
  for (const [id, node] of Object.entries(objects.AstrologyNode || {})) {
    nodeType[id] = strip(node.NodeType) || 'Minor';
  }
  for (const id of Object.keys(objects.AstrologyStarNode || {})) nodeType[id] = 'Star';
  const astrologyConstellations = {};
  for (const con of listOf(objects.AstrologyConstellation)) {
    const groups = { Minor: [], Major: [], Star: [] };
    for (const key of ['MinorNodes', 'MajorNodes', 'StarNodes']) {
      for (const ref of con[key] || []) {
        const nodeId = strip(ref && typeof ref === 'object' ? ref.Id : ref);
        const kind = nodeType[nodeId] || key.replace(/Nodes$/, '');
        if (!groups[kind]) groups[kind] = [];
        if (!groups[kind].includes(nodeId)) groups[kind].push(nodeId);
      }
    }
    astrologyConstellations[con.Id] = groups;
  }

  const taskDefs = objects.MasteryGuildTask || {};
  const categories = objects.MasteryGuildCategory || {};
  const entities = Object.keys(config).filter(e =>
    Array.isArray(config[e].MasteryGuildTasks) && config[e].MasteryGuildTasks.length);
  const masteryTasks = {};
  let totalPoints = 0;
  let totalTasks = 0;
  for (const entity of entities) {
    const out = [];
    for (const ref of config[entity].MasteryGuildTasks) {
      const id = strip(ref && typeof ref === 'object' ? ref.Id : ref);
      const task = taskDefs[id];
      if (!task) throw new Error(`Mastery Guild task ${entity}/${id} missing from MelvorBase.json`);
      const cat = categories[strip(task.Category)] || {};
      const points = Number(cat.BasePoints || 0);
      out.push({
        id,
        points,
        goal: Boolean(task.Goal),
        trigger: Boolean(task.TriggerGoal),
        condition: normalizeCondition(task.ConditionGoal),
      });
      totalPoints += points;
      totalTasks += 1;
    }
    masteryTasks[entity] = out;
  }

  return {
    schema: 1,
    source: 'Data/Packages/MelvorBase.json (Melvor Idle 2 game package)',
    synced_at: nowStr(),
    level_cap: 99,
    skills,
    items: itemIds,
    enemies: enemyIds,
    pets: petIds,
    quests: questIds,
    agility_techniques: agilityTechniques,
    astrology_constellations: astrologyConstellations,
    mastery: {
      total_points: totalPoints,
      total_tasks: totalTasks,
      entities: masteryTasks,
    },
  };
}

async function main(argv = process.argv.slice(2)) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--game') args.game = argv[++i];
    else if (argv[i] === '--melvorbase') args.melvorbase = argv[++i];
    else if (argv[i] === '--help' || argv[i] === '-h') {
      console.log('usage: node scripts/sync_completion_data.js --game <dir> | --melvorbase <file>');
      return 0;
    }
  }
  let raw;
  try {
    if (args.melvorbase) raw = JSON.parse(fs.readFileSync(args.melvorbase, 'utf8'));
    else {
      const exe = findGameExe(args.game);
      if (!exe) {
        console.error('未找到 Melvor2.exe：请用 --game <安装目录> 或 --melvorbase <MelvorBase.json> 指定');
        return 2;
      }
      raw = JSON.parse(extractFromExe(exe).toString('utf8'));
    }
  } catch (e) {
    console.error('读取游戏数据失败：' + (e && e.message ? e.message : e));
    return 1;
  }
  const registry = buildRegistry(raw);
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(OUT_FILE, JSON.stringify(registry, null, 1) + '\n', 'utf8');
  console.log(`completion data -> ${path.relative(process.cwd(), OUT_FILE)}`);
  console.log(`skills ${registry.skills.length}, items ${registry.items.length}, ` +
    `enemies ${registry.enemies.length}, pets ${registry.pets.length}, quests ${registry.quests.length}`);
  console.log(`mastery tasks ${registry.mastery.total_tasks}, points ${registry.mastery.total_points}`);
  return 0;
}

module.exports = {
  strip, listOf, packDirectory, extractFromExe, findGameExe,
  normalizeCondition, buildRegistry, main,
};

if (require.main === module) {
  main().then(rc => { process.exitCode = rc; }).catch(e => {
    console.error(e && e.stack ? e.stack : e);
    process.exitCode = 1;
  });
}
