'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.dirname(__dirname);
const survival = require(path.join(ROOT, 'scripts', 'survival_policy'));
const thievingPolicy = require(path.join(ROOT, 'scripts', 'thieving_policy'));
const planner = require(path.join(ROOT, 'scripts', 'planner'));
const PLANS = planner.loadPlans();
const UI = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'ui_map.json'), 'utf8'));
const SURVIVAL_DATA = JSON.parse(fs.readFileSync(
  path.join(ROOT, 'scripts', 'game_data', 'survival.json'), 'utf8'));

function baseState(extra = {}) {
  return {
    alive: true,
    age_s: 1,
    active: { entity: '', action: '' },
    skills: {
      Attack: { level: 37, xp: 0 },
      Strength: { level: 23, xp: 0 },
      Defence: { level: 39, xp: 0 },
      Hitpoints: { level: 43, xp: 0 },
      Ranged: { level: 36, xp: 0 },
      Thieving: { level: 57, xp: 0 },
      Agility: { level: 41, xp: 0 },
      Cooking: { level: 43, xp: 0 },
      Fishing: { level: 62, xp: 0 },
      Fletching: { level: 30, xp: 0 },
      Smithing: { level: 36, xp: 0 },
      Mining: { level: 60, xp: 0 },
    },
    bank: {
      MoonlightMinnow: 1000,
      RawMoonlightMinnow: 200,
      IronArrows: 1000,
    },
    equipment: {
      Equipment: {
        Weapon: 'Steel2HSword', Offhand: 'Steel2HSword',
        Helmet: 'SteelHelmet', Torso: 'IronPlatebody', Legs: 'SteelPlatelegs',
        Boots: 'SteelBoots', Gloves: 'SteelGloves', Cape: 'HobgolbinChiefCape',
        Amulet: 'AmuletOfMelee', RingSlot1: 'SilverTopazRing',
      },
      Loadout1: {},
      Loadout2: {},
    },
    equipment_counts: { Equipment: { Ammo: 0 } },
    food: {
      default: 'MoonlightMinnow',
      loadouts: {},
      skills: { Thieving: 'MoonlightMinnow', Agility: 'MoonlightMinnow' },
    },
    toolbelts: {
      Thieving: { Helmet: 'Balaclava', Tool: 'Lockpick', Utility1: 'ThugChiefRing' },
    },
    thieving_item_gained: {},
    ...extra,
  };
}

function test_survival_damage_data_and_hit_rules() {
  assert.equal(SURVIVAL_DATA.schema, 1);
  assert.equal(Object.keys(SURVIVAL_DATA.thieving).length, 44);
  assert.equal(SURVIVAL_DATA.thieving.BanditLeader, 165);
  assert.equal(SURVIVAL_DATA.thieving.Farmer, 72);
  assert.equal(SURVIVAL_DATA.agility.paths.Jump1SimplePath.max_damage, 42);
  assert.equal(SURVIVAL_DATA.agility.paths.Jump1SimplePath.obstacle_count, 2);
  assert.equal(SURVIVAL_DATA.agility.paths.Jump1AdvancedPath.max_damage, 42);

  const st = baseState();
  assert.equal(survival.maxHitpoints(st), 430);
  assert.equal(survival.autoEatThreshold(st), 108);

  // Strictly below 25% max HP is safe; at or above the threshold is lethal.
  const unsafe = survival.hitVerdict({ state: st, maxHit: 165, foodSkill: 'Thieving' });
  assert.equal(unsafe.safe, false);
  assert.ok(unsafe.reasons.includes('one_hit_exceeds_auto_eat'));
  assert.equal(survival.hitVerdict({ state: st, maxHit: 107, foodSkill: 'Thieving' }).safe, true);
  const boundary = survival.hitVerdict({ state: st, maxHit: 108, foodSkill: 'Thieving' });
  assert.equal(boundary.safe, false);
  assert.ok(boundary.reasons.includes('one_hit_exceeds_auto_eat'));

  // The reserve window (3 minutes by default) rejects barely-stocked food.
  const starved = baseState();
  starved.bank.MoonlightMinnow = 10;
  const low = survival.hitVerdict({
    state: starved, maxHit: 100, foodSkill: 'Thieving', foodPerHour: 600,
  });
  assert.equal(low.safe, false);
  assert.equal(low.required_food, 30);
  assert.ok(low.reasons.includes('food_reserve_low'));
  assert.equal(survival.foodFloor(600), 30);

  const noFood = baseState();
  noFood.bank.MoonlightMinnow = 0;
  assert.ok(survival.hitVerdict({ state: noFood, maxHit: 72, foodSkill: 'Thieving' })
    .reasons.includes('no_food'));
  const noHp = baseState();
  delete noHp.skills.Hitpoints;
  assert.ok(survival.hitVerdict({ state: noHp, maxHit: 72, foodSkill: 'Thieving' })
    .reasons.includes('hitpoints_unknown'));
  assert.ok(survival.hitVerdict({ state: st, maxHit: null, foodSkill: 'Thieving' })
    .reasons.includes('damage_unknown'));

  const ev = (id, success, attemptMs) => ({
    id, name: id, success_chance: success, failure_chance: 1 - success,
    expected_attempt_ms: attemptMs,
  });
  const leader = survival.thievingVerdict(st, ev('BanditLeader', 0.35, 4300));
  assert.equal(leader.safe, false);
  assert.ok(leader.reasons.includes('one_hit_exceeds_auto_eat'));
  assert.ok(leader.food_per_hour > 0);
  assert.equal(survival.thievingVerdict(st, ev('Farmer', 0.6, 3600)).safe, true);
}

function test_survival_thieving_and_agility_verdicts() {
  const st = baseState();
  const calm = survival.agilityVerdict(st, 'Jump1Easy', UI);
  assert.equal(calm.safe, true, JSON.stringify(calm));
  assert.equal(calm.path_id, 'Jump1SimplePath');
  assert.equal(calm.obstacle_max_damage, 42);
  assert.equal(survival.agilityVerdict(st, 'Jump1Hard', UI).path_id, 'Jump1AdvancedPath');

  // Hitpoints Lv10 => 100 max HP, auto-eat threshold 25; 42 damage can kill.
  const lowHp = baseState();
  lowHp.skills.Hitpoints = { level: 10, xp: 0 };
  const risky = survival.agilityVerdict(lowHp, 'Jump1Easy', UI);
  assert.equal(risky.safe, false);
  assert.ok(risky.reasons.includes('one_hit_exceeds_auto_eat'));
  assert.equal(risky.auto_eat_threshold, 25);

  const missing = structuredClone(UI);
  delete missing.playbooks.agility.actions.Jump1Easy.path_id;
  const unknown = survival.agilityVerdict(st, 'Jump1Easy', missing);
  assert.equal(unknown.safe, false);
  assert.ok(unknown.reasons.includes('damage_unknown'));

  const noFood = baseState();
  noFood.bank.MoonlightMinnow = 0;
  assert.equal(survival.agilityVerdict(noFood, 'Jump1Easy', UI).safe, false);

  // Thieving target selection excludes the high-damage target automatically.
  const calibrated = new Set(Object.keys(UI.playbooks.thieving.actions));
  const rows = thievingPolicy.rankTargets(st, { calibrated });
  const byId = Object.fromEntries(rows.map(r => [r.id, r]));
  assert.equal(byId.BanditLeader.survival.safe, false);
  assert.equal(byId.BanditWoodcutter.survival.safe, false);
  assert.equal(byId.Herbalist.survival.safe, true);
  assert.equal(byId.Farmer.survival.safe, true);
  assert.equal(byId.BanditFletcher.survival.safe, true);
  assert.ok(byId.BanditLeader.xp_per_hour > byId.Herbalist.xp_per_hour);
}

async function test_survival_combat_rejects_unsafe_without_fallback() {
  const { evaluateMonsters } = await import(
    pathToFileURL(path.join(ROOT, 'scripts', 'choose_monster.mjs')).href);
  const melee = {
    Weapon: 'Steel2HSword', Offhand: 'Steel2HSword', Helmet: 'SteelHelmet',
    Torso: 'IronPlatebody', Legs: 'SteelPlatelegs', Boots: 'SteelBoots',
    Gloves: 'SteelGloves', Cape: 'HobgolbinChiefCape', Amulet: 'AmuletOfMelee',
    RingSlot1: 'SilverTopazRing',
  };
  const noFood = {
    target: 'Attack',
    levels: { Attack: 37, Strength: 23, Defence: 39, Hitpoints: 40 },
    equipment: melee, bank: {}, food: null, known_monsters: [],
    monster_ids: ['Golbin'],
  };
  const strict = evaluateMonsters(noFood);
  assert.equal(strict.best, null, 'no safe option must block instead of picking an unsafe monster');
  assert.equal(strict.ranking.length, 0);
  assert.equal(strict.survival.enforced, true);
  assert.equal(strict.survival.blocked, true);
  assert.ok(strict.survival.message.includes('生存门槛'));
  const legacy = evaluateMonsters({ ...noFood, enforce_safety: false });
  assert.equal(legacy.best.monster_id, 'Golbin');
  assert.equal(legacy.survival.enforced, false);

  const bow = {
    Weapon: 'MapleBow', Offhand: 'MapleBow', Ammo: 'IronArrows',
    Helmet: 'StuddedLeatherCowl', Cape: 'HobgolbinChiefCape',
    Amulet: 'AmuletOfRanged', Torso: 'HardLeatherBody', Legs: 'HardLeatherChaps',
    RingSlot1: 'SilverTopazRing', Gloves: 'StuddedLeatherVambraces', Boots: 'StuddedLeatherBoots',
  };
  const risky = evaluateMonsters({
    target: 'Ranged',
    levels: { Ranged: 36, Defence: 39, Hitpoints: 43 },
    equipment: bow, ammo_count: 1000, ammo_min: 200,
    bank: { IronArrows: 1000, MoonlightMinnow: 400 }, food: 'MoonlightMinnow',
    known_monsters: ['SpiritStag'], monster_ids: ['SpiritStag'],
  });
  assert.equal(risky.best, null, 'food is not enough to make a risky monster safe');
  assert.equal(risky.ranking.length, 0);
  assert.equal(risky.survival.blocked, true);
  assert.equal(risky.evaluated, 1);
  const unsafeRow = risky.unsafe.find(r => r.monster_id === 'SpiritStag');
  assert.ok(unsafeRow);
  assert.equal(unsafeRow.enemy_max_hit, 142);
  assert.equal(unsafeRow.player_hitpoints, 430);
  assert.ok(unsafeRow.survival_reasons.includes('official_risky'));
}

function test_survival_planner_blocks_unsafe_and_guards_food() {
  // Thieving at very low Hitpoints: every calibrated target exceeds the
  // auto-eat threshold, so the planner must block instead of training.
  const thState = baseState();
  thState.skills.Hitpoints = { level: 4, xp: 0 };
  let d = planner.decide(thState, {
    target: 'Thieving', target_level: 60, start_level: 57, start_xp: 0,
    fallback: { type: 'playbook', playbook: 'cutting', item: 'MapleLog' },
  }, PLANS, UI);
  assert.equal(d.mode, 'blocked');
  assert.equal(d.blocked.kind, 'train_unavailable');
  assert.ok(d.message.includes('生存门槛'), d.message);

  // Agility likewise blocks when the obstacle damage exceeds the threshold.
  const agState = baseState();
  agState.skills.Hitpoints = { level: 10, xp: 0 };
  d = planner.decide(agState, {
    target: 'Agility', target_level: 50, start_level: 41, start_xp: 0,
    fallback: { type: 'playbook', playbook: 'mining', item: 'Topaz' },
  }, PLANS, UI);
  assert.equal(d.mode, 'blocked');
  assert.equal(d.blocked.kind, 'train_unavailable');
  assert.ok(d.message.includes('灵巧') && d.message.includes('生存门槛'), d.message);

  // Dynamic combat with no safe recommendation is blocked, not failed over
  // to the previous/unsafe target.
  const combatUi = structuredClone(UI);
  combatUi.combatRecommendations = {
    ...(combatUi.combatRecommendations || {}),
    Attack: {
      target: 'Attack', best: null, ranking: [], evaluated: 1,
      survival: { enforced: true, blocked: true, message: '生存门槛：测试用不安全候选' },
    },
  };
  d = planner.decide(baseState(), {
    target: 'Attack', target_level: 40, start_level: 37, start_xp: 0,
    fallback: { type: 'playbook', playbook: 'mining', item: 'Topaz' },
  }, PLANS, combatUi);
  assert.equal(d.mode, 'blocked');
  assert.equal(d.blocked.kind, 'train_unavailable');
  assert.ok(d.message.includes('生存门槛'), d.message);

  // Unverified fixed-entry combat (Slayer task jump) is blocked by default.
  const slayerUi = structuredClone(UI);
  slayerUi.combatRecommendations = {};
  const slayerState = baseState();
  slayerState.equipment.Equipment = {
    Weapon: 'MapleBow', Offhand: 'MapleBow', Ammo: 'IronArrows',
    Helmet: 'StuddedLeatherCowl', Cape: 'HobgolbinChiefCape',
    Amulet: 'AmuletOfRanged', Torso: 'HardLeatherBody', Legs: 'HardLeatherChaps',
    RingSlot1: 'SilverTopazRing', Gloves: 'StuddedLeatherVambraces',
    Boots: 'StuddedLeatherBoots',
  };
  d = planner.decide(slayerState, {
    target: 'Slayer', target_level: 40, start_level: 29, start_xp: 0,
    fallback: { type: 'playbook', playbook: 'mining', item: 'Topaz' },
  }, PLANS, slayerUi);
  assert.equal(d.mode, 'blocked');
  assert.ok(d.message.includes('Slayer') || d.message.includes('屠杀者'), d.message);

  // Busy combat consumes food faster than the static combat_min=20: the
  // dynamic floor from the simulator's food_per_hour must stop the fight.
  const busyUi = structuredClone(UI);
  const best = {
    monster_id: 'Golbin', monster_name: 'Golbin',
    area_id: 'Cove', area_name: 'Cove', area_category: 'Combat Areas', area_index: 0,
    xp_per_hour: 1000, kill_time_s: 10, enemy_dps: 1, food_per_hour: 600,
    ammo_per_hour: 0, can_idle: true, idle_verdict: 'safe',
  };
  busyUi.combatRecommendations = {
    ...(busyUi.combatRecommendations || {}),
    Attack: {
      target: 'Attack', stance: 'Slash', weapon_stances: ['Slash', 'Block', 'Crush'],
      best, ranking: [best], evaluated: 1,
      survival: { enforced: true, blocked: false, safe_count: 1 },
    },
  };
  const busy = baseState();
  busy.active = { entity: 'Combat', action: 'Golbin' };
  busy.bank.MoonlightMinnow = 29;
  d = planner.decide(busy, {
    target: 'Attack', target_level: 40, start_level: 37, start_xp: 0,
    fallback: { type: 'playbook', playbook: 'mining', item: 'Topaz' },
  }, PLANS, busyUi);
  assert.equal(d.mode, 'idle_action');
  assert.equal(d.action.intent, 'stop');
  assert.ok(d.action.why.includes('安全线 30'), d.action.why);
  assert.ok(d.action.why.includes('食物'), d.action.why);
}

module.exports = {
  test_survival_damage_data_and_hit_rules,
  test_survival_thieving_and_agility_verdicts,
  test_survival_combat_rejects_unsafe_without_fallback,
  test_survival_planner_blocks_unsafe_and_guards_food,
};
