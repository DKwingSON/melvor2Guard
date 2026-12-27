'use strict';
/**
 * Offline tests for the advisor's skilling logic (synthetic state; no save or
 * network needed). Combat uses the official simulator and is checked manually
 * against a real save; its pure evaluator is exercised by choose_monster.mjs.
 *
 * Run: node tests/test_advisor.mjs
 */
import assert from 'node:assert/strict';
import { analyze, loadActions } from '../scripts/advisor.mjs';

const doc = loadActions();
const skills = doc.skills;

function bankInfiniteFor(skill) {
  const bank = {};
  for (const a of skills[skill].actions) {
    for (const i of a.ingredients || []) bank[i.item] = 100000;
  }
  return bank;
}

function test_farming_uses_xp_per_action() {
  const st = {
    alive: true, skills: { Farming: { level: 23 } },
    bank: bankInfiniteFor('Farming'),
  };
  const r = analyze('Farming', { state: st });
  assert.equal(r.supported, true);
  assert.equal(r.category, 'skilling');
  assert.equal(r.metric, 'xp_per_action');
  assert.equal(r.level, 23);
  assert.ok(r.current_best, 'must find an unlocked farming action');
  assert.ok(r.current_best.level <= 23);
  assert.equal(r.current_best.metric, r.current_best.xp);
  assert.ok(r.current_best.materials_ok);
  if (r.next_threshold) {
    assert.ok(r.next_threshold.level > 23);
    assert.ok(r.next_threshold.level <= 99);
    assert.ok(r.next_threshold.metric > r.current_best.metric);
    assert.equal(r.next_threshold.action.level, r.next_threshold.level);
  }
}

function test_ranching_uses_xp_per_action_and_no_materials() {
  const st = { alive: true, skills: { Ranching: { level: 32 } }, bank: {} };
  const r = analyze('Ranching', { state: st });
  assert.equal(r.supported, true);
  assert.equal(r.category, 'skilling');
  assert.equal(r.metric, 'xp_per_action');
  assert.ok(r.current_best && r.current_best.ingredients.length === 0);
  assert.ok(r.current_best.materials_ok);
  if (r.next_threshold) {
    assert.ok(r.next_threshold.level > 32);
    assert.ok(r.next_threshold.metric > r.current_best.metric);
  }
}

function test_timed_skill_uses_xp_per_hour() {
  const st = {
    alive: true, skills: { Woodcutting: { level: 64 } },
    bank: bankInfiniteFor('Woodcutting'),
  };
  const r = analyze('Woodcutting', { state: st });
  assert.equal(r.supported, true);
  assert.equal(r.metric, 'xp_per_hour');
  assert.ok(r.current_best.action_ms > 0);
  const expected = (r.current_best.xp * 3600000) / r.current_best.action_ms;
  assert.ok(Math.abs(r.current_best.metric - expected) < 1e-6);
  if (r.next_threshold) {
    assert.ok(r.next_threshold.level > 64);
    assert.ok(r.next_threshold.metric > r.current_best.metric);
  }
}

function test_chinese_alias_resolves_to_same_skill() {
  const st = { alive: true, skills: { Farming: { level: 23 } }, bank: {} };
  const a = analyze('农务', { state: st });
  const b = analyze('Farming', { state: st });
  assert.equal(a.skill, 'Farming');
  assert.equal(b.skill, 'Farming');
  assert.equal(a.current_best && a.current_best.id, b.current_best && b.current_best.id);
  assert.equal(a.metric, b.metric);
}

function test_unsupported_and_unknown_skills() {
  const st = { alive: true, skills: { Agility: { level: 10 } }, bank: {} };
  const agility = analyze('Agility', { state: st });
  assert.equal(agility.supported, false);
  assert.equal(agility.category, 'skilling');
  const unknown = analyze('NotARealSkill', { state: st });
  assert.equal(unknown.supported, false);
  assert.equal(unknown.category, 'unknown');
}

function test_next_threshold_never_lists_more_than_one() {
  const st = {
    alive: true, skills: { Smithing: { level: 36 } },
    bank: bankInfiniteFor('Smithing'),
  };
  const r = analyze('Smithing', { state: st });
  assert.equal(r.supported, true);
  assert.ok(r.next_threshold === null || typeof r.next_threshold === 'object');
  if (r.next_threshold) assert.ok(!Array.isArray(r.next_threshold));
}

function test_thieving_uses_expected_xp_per_hour_and_current_stealth() {
  const st = {
    alive: true,
    skills: { Thieving: { level: 42 } },
    toolbelts: {
      Thieving: { Helmet: 'Balaclava', Tool: 'Lockpick', Utility1: 'ThugChiefRing' },
    },
  };
  const r = analyze('Thieving', { state: st });
  assert.equal(r.supported, true);
  assert.equal(r.category, 'skilling');
  assert.equal(r.metric, 'xp_per_hour');
  assert.equal(r.metric_basis, 'official_target_stats_and_current_stealth');
  assert.equal(r.level, 42);
  assert.equal(r.stealth, 82);
  assert.ok(r.current_best && r.current_best.xp_per_hour > 0);
  assert.equal(r.current_best.metric, r.current_best.xp_per_hour);
  assert.ok(r.current_best.level_required <= 42);
  assert.ok(r.current_best.expected_attempt_ms > r.current_best.base_interval_ms - 1e-6);
  assert.ok(r.guard_best);
  assert.equal(r.guard_best.id, 'Herbalist');
  assert.equal(r.guard_best.ui_calibrated, true);
  // The pure official optimum may be uncalibrated; the guard offers what it
  // can safely click without claiming that it is the official optimum.
  assert.notEqual(r.current_best.id, 'Farmer');
  assert.ok(r.notes[0].includes('隐匿 82'));
  if (r.next_threshold) assert.ok(r.next_threshold.level > 42);
}

const TESTS = {
  test_farming_uses_xp_per_action,
  test_ranching_uses_xp_per_action_and_no_materials,
  test_timed_skill_uses_xp_per_hour,
  test_chinese_alias_resolves_to_same_skill,
  test_unsupported_and_unknown_skills,
  test_next_threshold_never_lists_more_than_one,
  test_thieving_uses_expected_xp_per_hour_and_current_stealth,
};

let failed = 0;
for (const name of Object.keys(TESTS).sort()) {
  try {
    TESTS[name]();
    console.log('PASS', name);
  } catch (e) {
    failed += 1;
    console.error('FAIL', name);
    console.error(e && e.stack ? e.stack : e);
  }
}
if (failed) {
  console.error(`${failed} TESTS FAILED (${Object.keys(TESTS).length} total)`);
  process.exitCode = 1;
} else {
  console.log(`ALL ${Object.keys(TESTS).length} TESTS PASSED`);
}
