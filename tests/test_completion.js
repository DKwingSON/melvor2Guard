'use strict';
/**
 * Offline regression for the official six-pillar completion calculator and
 * the on-demand global-state report renderer. No live save is read.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const ROOT = path.dirname(__dirname);
const core = require(path.join(ROOT, 'scripts', 'core'));
const completion = require(path.join(ROOT, 'scripts', 'completion'));
const globalReport = require(path.join(ROOT, 'scripts', 'global_report'));

function str(value) {
  const s = Buffer.from(String(value), 'utf8');
  assert.ok(s.length < 0x80, 'fixture strings are short');
  return Buffer.concat([Buffer.from([s.length]), s]);
}

function i32(value) {
  const b = Buffer.alloc(4);
  b.writeInt32LE(value, 0);
  return b;
}

function u32(value) {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(value, 0);
  return b;
}

function f64(value) {
  const b = Buffer.alloc(8);
  b.writeDoubleLE(value, 0);
  return b;
}

function encodeComponents(components) {
  const parts = [i32(Object.keys(components).length)];
  for (const [id, fields] of Object.entries(components)) {
    const fieldParts = [i32(Object.keys(fields).length)];
    for (const [name, payload] of Object.entries(fields)) {
      fieldParts.push(str(name), u32(payload.length), payload);
    }
    const body = Buffer.concat(fieldParts);
    parts.push(str('MelvorBase:' + id), u32(body.length), body);
  }
  return Buffer.concat(parts);
}

function statsField(stats) {
  const parts = [i32(stats.length)];
  for (const stat of stats) {
    let body;
    if (stat.kind === 'scalar') {
      body = f64(stat.value);
    } else {
      const entries = Object.entries(stat.value).map(([key, value]) =>
        Buffer.concat([f64(value), str('MelvorBase:' + key)]));
      body = Buffer.concat([i32(entries.length), ...entries]);
    }
    parts.push(str('MelvorBase:' + stat.id), u32(body.length), body);
  }
  return Buffer.concat(parts);
}

function petsField(pets) {
  const parts = [i32(pets.length)];
  for (const pet of pets) {
    const body = Buffer.from([pet.unlocked ? 1 : 0, 0, 0]);
    parts.push(str('MelvorBase:' + pet.id), u32(body.length), body);
  }
  return Buffer.concat(parts);
}

function questsField(quests) {
  const parts = [i32(quests.length)];
  for (const quest of quests) {
    parts.push(str('MelvorBase:' + quest.id), u32(4), i32(quest.state));
  }
  return Buffer.concat(parts);
}

function masteryField(records) {
  const parts = [Buffer.from([0]), i32(records.length)];
  for (const record of records) {
    const rec = [];
    if (record.goal) {
      rec.push(Buffer.from([1]), str(record.goal.id || 'Goal'));
      const goal = Buffer.alloc(10);
      goal.writeDoubleLE(record.goal.progress || 0, 0);
      goal[8] = record.goal.complete ? 1 : 0;
      goal[9] = 0;
      rec.push(u32(goal.length), goal);
    } else {
      rec.push(Buffer.from([0]));
    }
    rec.push(Buffer.from([record.trigger ? 1 : 0]));
    const body = Buffer.concat(rec);
    parts.push(str(record.id), u32(body.length), body);
  }
  return Buffer.concat(parts);
}

function miniRegistry() {
  return {
    schema: 1,
    level_cap: 99,
    skills: ['Woodcutting', 'Mining'],
    items: ['NormalLog', 'CopperOre'],
    enemies: ['Goblin'],
    pets: ['Woody'],
    quests: ['MQ1', 'MQ2'],
    agility_techniques: {},
    astrology_constellations: {},
    mastery: {
      total_points: 7,
      total_tasks: 3,
      entities: {
        Woodcutting: [
          { id: 'T1', points: 1, goal: true, trigger: false, condition: null },
          {
            id: 'T2', points: 2, goal: false, trigger: false,
            condition: { type: 'Level', skill: 'Mining', level: 5 },
          },
          {
            id: 'T3', points: 4, goal: false, trigger: false,
            condition: { type: 'HuntingMaxLevelAnimals' },
          },
        ],
      },
    },
  };
}

function syntheticComponents() {
  const miningXp = core.XP_TABLE[10];
  return {
    Woodcutting: {
      Experience: f64(0),
      Pets: petsField([{ id: 'Woody', unlocked: true }]),
      MasteryGuild: masteryField([
        { id: 'T1', goal: { id: 'Goal', progress: 1, complete: true }, trigger: false },
      ]),
    },
    Mining: { Experience: f64(miningXp) },
    Bank: {
      Statistics: statsField([
        { id: 'BankItemFound', kind: 'keyed', value: { NormalLog: 3, CopperOre: 0, Extra: 9 } },
      ]),
    },
    Combat: {
      Statistics: statsField([
        { id: 'CombatEnemyKilled', kind: 'keyed', value: { Goblin: 2, Extra: 5 } },
      ]),
    },
    Quests: {
      Quests: questsField([
        { id: 'MQ1', state: 3 },
        { id: 'MQ2', state: 1 },
      ]),
    },
  };
}

function testRegistry() {
  const registry = completion.loadRegistry();
  assert.equal(registry.schema, 1);
  assert.equal(registry.skills.length, 25);
  assert.equal(registry.level_cap, 99);
  for (const skill of registry.skills) {
    assert.ok(core.SKILL_ZH[skill], `missing zh name for ${skill}`);
  }
  assert.ok(registry.items.length > 0);
  assert.ok(registry.enemies.length > 0);
  assert.ok(registry.pets.length > 0);
  assert.ok(registry.quests.length > 0);
  let tasks = 0;
  let points = 0;
  for (const list of Object.values(registry.mastery.entities)) {
    for (const task of list) {
      assert.ok(task.id && Number.isFinite(task.points));
      tasks += 1;
      points += task.points;
    }
  }
  assert.equal(tasks, registry.mastery.total_tasks);
  assert.equal(points, registry.mastery.total_points);
  assert.ok(tasks > 0);
  assert.ok(Object.keys(registry.mastery.entities).length > 0);
}

function testConditionEvaluation() {
  const ctx = {
    levels: { Mining: 5 },
    pets: new Set(['Woody']),
    constellations: { C1: { Minor: ['N1', 'N2'], Major: ['M1'] } },
    techniques: { T1: 10, T2: 3 },
    stats: { Scalar: 7, PerItem: { NormalLog: 4, CopperOre: 1 } },
  };
  assert.equal(completion.evaluateCondition({ type: 'Level', skill: 'Mining', level: 5 }, ctx), true);
  assert.equal(completion.evaluateCondition({ type: 'Level', skill: 'Mining', level: 6 }, ctx), false);
  assert.equal(completion.evaluateCondition({ type: 'PetUnlocked', pet: 'Woody' }, ctx), true);
  assert.equal(completion.evaluateCondition({ type: 'PetUnlocked', pet: 'Bruno' }, ctx), false);
  assert.equal(completion.evaluateCondition({
    type: 'AstrologyMinorNodeUnlockCount', constellation: 'C1', count: 2,
  }, ctx), true);
  assert.equal(completion.evaluateCondition({
    type: 'AstrologyMajorNodeUnlockCount', constellation: 'C1', count: 2,
  }, ctx), false);
  assert.equal(completion.evaluateCondition({
    type: 'AgilityTechniqueLevel', technique: 'T1', level: 10,
  }, ctx), true);
  assert.equal(completion.evaluateCondition({
    type: 'AgilityNumTechniquesLevel', level: 10, count: 1,
  }, ctx), true);
  assert.equal(completion.evaluateCondition({
    type: 'Statistic', statistic: 'Scalar', value: 7, keys: [],
  }, ctx), true);
  assert.equal(completion.evaluateCondition({
    type: 'Statistic', statistic: 'PerItem', value: 4, keys: ['NormalLog'],
  }, ctx), true);
  assert.equal(completion.evaluateCondition({
    type: 'HuntingMaxLevelAnimals', level: 5, count: 1,
  }, ctx), null);
  assert.equal(completion.evaluateCondition(null, ctx), false);
}

function testComponentTableParsing() {
  const table = encodeComponents({
    Woodcutting: { Experience: f64(1234.5) },
    Mining: { Experience: f64(0) },
  });
  const save = Buffer.concat([Buffer.alloc(64), table]);
  const parsed = completion.parseSaveComponents(save);
  assert.ok(parsed && parsed.Woodcutting && parsed.Mining);
  assert.equal(parsed.Woodcutting.Experience.readDoubleLE(0), 1234.5);
  assert.equal(parsed.Mining.Experience.readDoubleLE(0), 0);
  assert.equal(completion.parseSaveComponents(Buffer.alloc(64)), null);
}

function testCompletionFormula() {
  const registry = miniRegistry();
  const components = syntheticComponents();
  const result = completion.computeFromComponents(components, registry);
  const miningLevel = Math.min(99, core.levelFromXp(core.XP_TABLE[10]));
  assert.equal(result.skills[0].level, 1);
  assert.equal(result.skills[1].level, miningLevel);
  assert.equal(result.total_level, 1 + miningLevel);
  assert.equal(result.max_total_level, 2 * 99);

  const byId = Object.fromEntries(result.completion.categories.map(c => [c.id, c]));
  assert.equal(byId.skills.done, 1 + miningLevel);
  assert.equal(byId.skills.total, 198);
  assert.equal(byId.items.done, 1);
  assert.equal(byId.items.total, 2);
  assert.equal(byId.items.percent, 50);
  assert.equal(byId.enemies.done, 1);
  assert.equal(byId.enemies.total, 1);
  assert.equal(byId.enemies.percent, 100);
  assert.equal(byId.pets.done, 1);
  assert.equal(byId.pets.total, 1);
  assert.equal(byId.pets.percent, 100);
  assert.equal(byId.quests.done, 1);
  assert.equal(byId.quests.total, 2);
  assert.equal(byId.quests.percent, 50);
  assert.equal(byId.mastery.done, 3);
  assert.equal(byId.mastery.total, 7);
  assert.equal(byId.mastery.tasks_done, 2);
  assert.equal(byId.mastery.tasks_total, 3);
  assert.equal(result.completion.mastery.undecoded_tasks, 1);
  assert.equal(result.completion.notes.length, 1);
  assert.match(result.completion.notes[0], /无法从存档解析/);
  const overallRaw = [
    byId.skills.percent, byId.items.percent, byId.mastery.percent,
    byId.pets.percent, byId.enemies.percent, byId.quests.percent,
  ].reduce((a, b) => a + b, 0) / 6;
  assert.equal(result.completion.overall_percent, Math.round(overallRaw * 100) / 100);
}

function testGlobalReportRender() {
  const result = completion.computeFromComponents(syntheticComponents(), miniRegistry());
  const text = globalReport.render({
    skills: result.skills,
    total_level: result.total_level,
    max_total_level: result.max_total_level,
    completion: result.completion,
  });
  assert.match(text, /^## 全体技能等级\n/);
  assert.match(text, /\n\n## 游戏完成度\n/);
  assert.match(text, /官方六项完成度（等权平均）：/);
  assert.match(text, /- 伐木（Woodcutting）：Lv1 \/ 99/);
  assert.match(text, /- 采矿（Mining）：Lv\d+ \/ 99/);
  assert.match(text, /技能（Skills）：/);
  assert.match(text, /注：精通公会有 1 项条件无法从存档解析/);
  assert.equal(text.includes('修复 Commit'), false,
    'the global template must stay independent from the five-field report');
}

function run() {
  testRegistry();
  testConditionEvaluation();
  testComponentTableParsing();
  testCompletionFormula();
  testGlobalReportRender();
}

module.exports = { run, encodeComponents, statsField, petsField, questsField, masteryField };

if (require.main === module) {
  try {
    run();
    console.log('ALL COMPLETION TESTS PASSED');
  } catch (e) {
    console.error(e && e.stack ? e.stack : e);
    process.exitCode = 1;
  }
}
