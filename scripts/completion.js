'use strict';
/**
 * Read the official six-category completion state from a Melvor Idle 2 save.
 *
 * The game stores its progress in length-delimited components. This module
 * parses only the fields needed for the Completion Log and computes:
 *   Skills, Items, Mastery Guild, Pets, Monsters, Quests
 * with the game's equal-weight average (each category 1/6).
 *
 * It is read-only: the caller passes decompressed save bytes, never a path
 * that this module would write. The compact registry (item/enemy/pet/quest
 * ids, mastery task points and the small amount of condition metadata) lives
 * in scripts/game_data/completion.json and is generated from the installed
 * game's MelvorBase.json by scripts/sync_completion_data.js.
 */
const fs = require('node:fs');
const path = require('node:path');
const core = require('./core');
const { round } = require('./util');

const REGISTRY_FILE = path.join(__dirname, 'game_data', 'completion.json');
const PREFIX = Buffer.from('MelvorBase:');
let cachedRegistry = null;

function loadRegistry(file = REGISTRY_FILE) {
  if (file === REGISTRY_FILE && cachedRegistry) return cachedRegistry;
  const registry = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!registry || registry.schema !== 1) {
    throw new Error('completion.json schema mismatch; rerun node scripts/sync_completion_data.js');
  }
  if (file === REGISTRY_FILE) cachedRegistry = registry;
  return registry;
}

function strip(ref) {
  if (ref === null || ref === undefined) return ref;
  const s = String(ref);
  const i = s.indexOf(':');
  return i >= 0 ? s.slice(i + 1) : s;
}

function percent(done, total) {
  return total > 0 ? (done / total) * 100 : 100;
}

// ------------------------------------------------------------- save reader

class Reader {
  constructor(buf, pos = 0, end = buf.length) {
    this.b = buf;
    this.pos = pos;
    this.end = end;
  }
  take(n) {
    const pos = this.pos;
    if (n < 0 || pos + n > this.end) throw new Error('save data ends unexpectedly');
    this.pos = pos + n;
    return pos;
  }
  get left() { return this.end - this.pos; }
  u8() { return this.b[this.take(1)]; }
  i32() { return this.b.readInt32LE(this.take(4)); }
  u32() { return this.b.readUInt32LE(this.take(4)); }
  f64() { return this.b.readDoubleLE(this.take(8)); }
  str() {
    let n = 0;
    let shift = 0;
    for (;;) {
      const c = this.u8();
      n |= (c & 0x7f) << shift;
      shift += 7;
      if (c < 0x80) break;
      if (shift > 28) throw new Error('bad string length in save');
    }
    const pos = this.take(n);
    return this.b.toString('utf8', pos, pos + n);
  }
  sub(n) {
    const pos = this.take(n);
    return new Reader(this.b, pos, pos + n);
  }
  bytes(n) {
    const pos = this.take(n);
    return this.b.subarray(pos, pos + n);
  }
}

function componentsAt(buf, pos) {
  const r = new Reader(buf, pos);
  try {
    const count = r.i32();
    if (!(count > 0 && count < 1000)) return null;
    const out = {};
    for (let c = 0; c < count; c++) {
      const id = strip(r.str());
      const body = r.sub(r.u32());
      const fields = {};
      const fieldCount = body.i32();
      for (let f = 0; f < fieldCount; f++) {
        const name = body.str();
        fields[name] = body.bytes(body.u32());
      }
      out[id] = fields;
    }
    return out;
  } catch (e) {
    return null;
  }
}

/** Parse the component table from decompressed save bytes. */
function parseSaveComponents(buf) {
  const stop = Math.min(buf.length - 16, 8192);
  for (let pos = 0; pos < stop; pos++) {
    if (buf[pos + 1] !== 0 || buf[pos + 2] !== 0 || buf[pos + 3] !== 0) continue;
    if (buf.compare(PREFIX, 0, PREFIX.length, pos + 5, pos + 5 + PREFIX.length) !== 0) continue;
    const components = componentsAt(buf, pos);
    if (components) return components;
  }
  return null;
}

function readExperience(components) {
  const out = {};
  for (const [id, fields] of Object.entries(components)) {
    const field = fields.Experience;
    if (field && field.length === 8) out[id] = field.readDoubleLE(0);
  }
  return out;
}

function keyedStat(body) {
  try {
    const count = body.i32();
    const per = {};
    for (let i = 0; i < count; i++) {
      const value = body.f64();
      const key = strip(body.str());
      per[key] = value;
    }
    return body.left === 0 ? per : null;
  } catch (e) {
    return null;
  }
}

/** Decode one component's Statistics field. */
function readStatistics(field) {
  const stats = {};
  const r = new Reader(field);
  try {
    while (r.pos < r.end) {
      const count = r.i32();
      for (let i = 0; i < count; i++) {
        const id = strip(r.str());
        const body = r.sub(r.u32());
        if (body.left === 8) {
          stats[id] = body.f64();
          continue;
        }
        const per = keyedStat(body);
        if (per) stats[id] = per;
      }
    }
  } catch (e) {
    // An unknown statistics layout must not hide the statistics already read.
  }
  return stats;
}

function readAllStatistics(components) {
  const stats = {};
  for (const fields of Object.values(components)) {
    if (fields.Statistics) Object.assign(stats, readStatistics(fields.Statistics));
  }
  return stats;
}

function readPetState(components) {
  const out = {};
  for (const fields of Object.values(components)) {
    const field = fields.Pets;
    if (!field) continue;
    const r = new Reader(field);
    try {
      const count = r.i32();
      for (let i = 0; i < count; i++) {
        const id = strip(r.str());
        const body = r.sub(r.u32());
        out[id] = body.left >= 1 && body.u8() === 1;
      }
    } catch (e) {
      // keep the parsed pets
    }
  }
  return out;
}

function readQuests(components) {
  const out = {};
  const field = components.Quests && components.Quests.Quests;
  if (!field) return out;
  const r = new Reader(field);
  try {
    const count = r.i32();
    for (let i = 0; i < count; i++) {
      const id = strip(r.str());
      const body = r.sub(r.u32());
      out[id] = body.left >= 4 ? body.i32() : 0;
    }
  } catch (e) {
    // keep the parsed quests
  }
  return out;
}

/** MasteryGuild task records: goal progress/complete + trigger flag. */
function readMasteryTasks(field) {
  const out = {};
  if (!field) return out;
  const r = new Reader(field);
  try {
    if (r.u8()) r.str();
    const count = r.i32();
    for (let i = 0; i < count; i++) {
      const id = strip(r.str());
      const rec = r.sub(r.u32());
      const length = rec.left;
      let goal = null;
      let trigger = false;
      try {
        if (rec.u8()) {
          rec.str();
          const g = rec.sub(rec.u32());
          const gl = g.left;
          const progress = gl >= 8 ? g.f64() : 0;
          goal = { progress, complete: gl >= 10 ? g.b[g.end - 2] === 1 : false };
        }
        trigger = rec.u8() === 1;
      } catch (e) {
        const data = rec.b.subarray(rec.end - length, rec.end);
        goal = {
          progress: 0,
          complete: data.length >= 3 && data[data.length - 3] === 1,
        };
        trigger = data.length >= 1 && data[data.length - 1] === 1;
      }
      out[id] = { goal, trigger };
    }
  } catch (e) {
    // keep the parsed task records
  }
  return out;
}

function readTechniqueXp(components) {
  const out = {};
  const field = components.Agility && components.Agility.Techniques;
  if (!field) return out;
  const r = new Reader(field);
  try {
    const count = r.i32();
    for (let i = 0; i < count; i++) {
      const id = strip(r.str());
      const body = r.sub(r.u32());
      out[id] = body.left === 8 ? body.f64() : 0;
    }
  } catch (e) {
    // keep the parsed techniques
  }
  return out;
}

/** Every "MelvorBase:<Id>" reference contained in a field payload. */
function extractRefs(buf) {
  const out = [];
  let i = buf.indexOf(PREFIX, 1);
  while (i !== -1) {
    const n = buf[i - 1];
    const end = i + n;
    if (n > PREFIX.length && n < 0x80 && end <= buf.length) {
      const id = buf.toString('latin1', i + PREFIX.length, end);
      if (/^[A-Za-z0-9_]+$/.test(id)) {
        out.push(id);
        i = buf.indexOf(PREFIX, end);
        continue;
      }
    }
    i = buf.indexOf(PREFIX, i + 1);
  }
  return out;
}

// ------------------------------------------------------- condition checks

/** true / false, or null when the condition cannot be decoded from the save. */
function evaluateCondition(condition, ctx) {
  if (!condition) return false;
  const type = condition.type;
  if (type === 'Level') {
    return (ctx.levels[condition.skill] ?? 1) >= condition.level;
  }
  if (type === 'PetUnlocked') return ctx.pets.has(condition.pet);
  if (type === 'AstrologyMinorNodeUnlockCount' ||
      type === 'AstrologyMajorNodeUnlockCount') {
    const kind = type.includes('Minor') ? 'Minor' : 'Major';
    const con = ctx.constellations[condition.constellation] || {};
    return (con[kind] || []).length >= condition.count;
  }
  if (type === 'AgilityTechniqueLevel') {
    return (ctx.techniques[condition.technique] ?? 0) >= condition.level;
  }
  if (type === 'AgilityNumTechniquesLevel') {
    const count = Object.values(ctx.techniques)
      .filter(level => level >= condition.level).length;
    return count >= condition.count;
  }
  if (type === 'Statistic') {
    let value = ctx.stats[condition.statistic];
    if (value && typeof value === 'object') {
      value = condition.keys && condition.keys.length
        ? (value[condition.keys[0]] ?? 0)
        : Object.values(value).reduce((a, b) => a + b, 0);
    }
    return Number(value || 0) >= condition.value;
  }
  return null;
}

function buildContext(components, registry, skills, allStats, petState) {
  const levels = {};
  for (const skill of skills) levels[skill.id] = skill.level;

  const petSet = new Set(Object.keys(petState).filter(id => petState[id]));

  const unlockedNodes = new Set(
    extractRefs((components.Astrology && components.Astrology.Action) || Buffer.alloc(0)));
  const constellations = {};
  for (const [id, groups] of Object.entries(registry.astrology_constellations || {})) {
    constellations[id] = {};
    for (const [kind, nodeIds] of Object.entries(groups || {})) {
      constellations[id][kind] = (nodeIds || []).filter(nodeId => unlockedNodes.has(nodeId));
    }
  }

  const techniques = {};
  const techCap = registry.agility_techniques || {};
  for (const [id, xp] of Object.entries(readTechniqueXp(components))) {
    techniques[id] = Math.min(Number(techCap[id] || 99), core.levelFromXp(xp));
  }

  return { levels, pets: petSet, constellations, techniques, stats: allStats };
}

// --------------------------------------------------------------- compute

/**
 * Compute the Completion Log state from an already parsed component table.
 * Exported separately so the formulas can be tested with small fixtures.
 */
function computeFromComponents(components, registry) {
  const levelCap = Number(registry.level_cap || 99);
  const xp = readExperience(components);
  const skills = registry.skills.map(id => {
    const hasXp = typeof xp[id] === 'number';
    const xpValue = hasXp ? xp[id] : null;
    const level = hasXp ? Math.min(levelCap, core.levelFromXp(xpValue)) : 1;
    return {
      id,
      name_zh: core.SKILL_ZH[id] || id,
      level,
      xp: xpValue === null ? null : round(xpValue, 2),
      cap: levelCap,
    };
  });
  const totalLevel = skills.reduce((sum, skill) => sum + skill.level, 0);
  const maxTotalLevel = skills.length * levelCap;

  const allStats = readAllStatistics(components);
  const found = allStats.BankItemFound && typeof allStats.BankItemFound === 'object'
    ? allStats.BankItemFound : {};
  const killed = allStats.CombatEnemyKilled && typeof allStats.CombatEnemyKilled === 'object'
    ? allStats.CombatEnemyKilled : {};
  const petState = readPetState(components);
  const petSet = new Set(Object.keys(petState).filter(id => petState[id]));
  const questStates = readQuests(components);

  const itemsDone = registry.items.filter(id => Number(found[id] || 0) > 0).length;
  const enemiesDone = registry.enemies.filter(id => Number(killed[id] || 0) > 0).length;
  const petsDone = registry.pets.filter(id => petSet.has(id)).length;
  const questsDone = registry.quests.filter(id => questStates[id] === 3).length;

  const ctx = buildContext(components, registry, skills, allStats, petState);
  let pointsEarned = 0;
  let pointsTotal = 0;
  let tasksDone = 0;
  let tasksTotal = 0;
  let undecodedTasks = 0;
  const undecodedTypes = {};
  const taskCache = {};
  for (const [entity, tasks] of Object.entries(registry.mastery.entities || {})) {
    taskCache[entity] = readMasteryTasks(components[entity] && components[entity].MasteryGuild);
    for (const task of tasks) {
      tasksTotal += 1;
      pointsTotal += Number(task.points || 0);
      const rec = taskCache[entity][task.id];
      let done = true;
      if (task.goal) done = Boolean(rec && rec.goal && rec.goal.complete);
      if (done && task.condition) {
        const met = evaluateCondition(task.condition, ctx);
        if (met === null) {
          undecodedTasks += 1;
          undecodedTypes[task.condition.type] =
            (undecodedTypes[task.condition.type] || 0) + 1;
        }
        done = met === true;
      }
      if (done && task.trigger) done = Boolean(rec && rec.trigger);
      if (done) {
        pointsEarned += Number(task.points || 0);
        tasksDone += 1;
      }
    }
  }

  const categories = [
    {
      id: 'skills', name: '技能', name_en: 'Skills', unit: '级',
      done: totalLevel, total: maxTotalLevel,
      percent: percent(totalLevel, maxTotalLevel),
    },
    {
      id: 'items', name: '物品', name_en: 'Items', unit: '件',
      done: itemsDone, total: registry.items.length,
      percent: percent(itemsDone, registry.items.length),
    },
    {
      id: 'mastery', name: '精通公会', name_en: 'Mastery Guild', unit: '点',
      done: pointsEarned, total: pointsTotal,
      percent: percent(pointsEarned, pointsTotal),
      tasks_done: tasksDone, tasks_total: tasksTotal,
    },
    {
      id: 'pets', name: '宠物', name_en: 'Pets', unit: '只',
      done: petsDone, total: registry.pets.length,
      percent: percent(petsDone, registry.pets.length),
    },
    {
      id: 'enemies', name: '怪物图鉴', name_en: 'Monsters', unit: '种',
      done: enemiesDone, total: registry.enemies.length,
      percent: percent(enemiesDone, registry.enemies.length),
    },
    {
      id: 'quests', name: '任务', name_en: 'Quests', unit: '个',
      done: questsDone, total: registry.quests.length,
      percent: percent(questsDone, registry.quests.length),
    },
  ];
  const overallRaw = categories.reduce((sum, category) => sum + category.percent, 0) /
    categories.length;
  const roundedCategories = categories.map(category => ({
    ...category,
    percent: round(category.percent, 2),
  }));
  const notes = [];
  if (undecodedTasks > 0) {
    notes.push(`精通公会有 ${undecodedTasks} 项条件无法从存档解析（已按未完成计），实际完成度可能略高。`);
  }

  return {
    skills,
    total_level: totalLevel,
    max_total_level: maxTotalLevel,
    completion: {
      overall_percent: round(overallRaw, 2),
      categories: roundedCategories,
      mastery: {
        points_earned: pointsEarned,
        points_total: pointsTotal,
        tasks_done: tasksDone,
        tasks_total: tasksTotal,
        undecoded_tasks: undecodedTasks,
        undecoded_types: undecodedTypes,
      },
      notes,
    },
  };
}

/**
 * Compute the game's Completion Log state from decompressed save bytes.
 * Returns { skills, total_level, max_total_level, completion }.
 */
function computeCompletion(data, registry = loadRegistry()) {
  const components = parseSaveComponents(data);
  if (!components) throw new Error('无法解析存档组件表（不支持的存档版本？）');
  return computeFromComponents(components, registry);
}

module.exports = {
  REGISTRY_FILE, loadRegistry, parseSaveComponents, readExperience, readStatistics,
  readAllStatistics, readPetState, readQuests, readMasteryTasks, readTechniqueXp,
  extractRefs, evaluateCondition, computeFromComponents, computeCompletion, percent,
};
