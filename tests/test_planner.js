'use strict';
/**
 * Offline decision tests for planner.decide (no game/save access needed).
 * Node.js port of tests/test_planner.py.
 *
 * Run: node tests/test_planner.js
 * Asserts the recursive supply graph (needs derived from official recipes),
 * busy handling and the "never blocked when idle with a configured chain"
 * invariant.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.dirname(__dirname);
const planner = require(path.join(ROOT, 'scripts', 'planner'));
const recipeData = require(path.join(ROOT, 'scripts', 'recipe_data'));
const core = require(path.join(ROOT, 'scripts', 'core'));

const GOALS = { target: 'Ranged', interrupt_unrelated: true };
const PLANS = planner.loadPlans();
const UI = planner.loadUiMap();
const PBS = UI.playbooks;

const GOOD_BANK = {
  CopperArrows: 0, HeadlessArrows: 1271, Feathers: 1090, ArrowShaft: 425,
  NormalLog: 1196, CopperArrowtips: 726, CopperBar: 4449, CopperOre: 9126,
  NormalBow: 26, OakBow: 34, Perch: 860, RawPerch: 421, Bowstring: 132,
};

function baseState({ bank = null, active = null, quiver = 300, ammoItem = 'CopperArrows' } = {}) {
  const b = { ...GOOD_BANK, ...(bank || {}) };
  return {
    alive: true, age_s: 3.0,
    active: active || { entity: '', action: '' },
    bank: b,
    equipment: {
      Equipment: { Ammo: ammoItem, Weapon: 'NormalBow' },
      Loadout1: {}, Loadout2: {},
    },
    equipment_counts: { Equipment: { Ammo: quiver } },
    skills: { Ranged: { level: 20, xp: 5000.0 } },
    food: { default: 'Perch', loadouts: {} },
  };
}

function decide(state, plans) {
  return planner.decide(state, GOALS, plans || PLANS, UI);
}

function actionOf(state, plans) {
  const d = decide(state, plans);
  return [d.mode, (d.action || {}).playbook ?? null];
}

function levelGoals(fallback, target = 'Ranged', targetLevel = 60) {
  return {
    target, target_level: targetLevel,
    start_level: 20, start_xp: 5000.0,
    fallback, interrupt_unrelated: true,
  };
}

function makeErr(name, msg) {
  const e = new Error(msg);
  e.name = name;
  return e;
}

function mkTmp(prefix) {
  const p = path.join(ROOT, prefix + crypto.randomBytes(4).toString('hex'));
  fs.mkdirSync(p, { recursive: true });
  return p;
}

function test_plan_integrity() {
  for (const [tname, t] of Object.entries(PLANS.skills)) {
    for (const r of t.supplies || []) {
      const rid = r.id;
      assert.ok(!('needs' in r),
        `${tname}/${rid} still has a hand-written needs list; it must come from official recipes`);
      if (r.playbook) {
        assert.ok(PBS[r.playbook], `${tname}/${rid} missing playbook ${r.playbook}`);
      }
      if (r.stop_playbook) {
        assert.ok(PBS[r.stop_playbook], `${tname}/${rid} missing stop ${r.stop_playbook}`);
      }
      if (r.kind === 'food') {
        for (const [food, rec] of Object.entries(r.recipes || {})) {
          for (const k of ['cook', 'fish']) {
            if (rec[k]) assert.ok(PBS[rec[k]], `food ${food} missing ${rec[k]}`);
          }
          assert.ok(!('raw' in rec),
            `food ${food} raw ingredient must come from the official recipe`);
        }
      }
    }
  }
  const tr = PLANS.skills.Ranged.train;
  assert.equal(tr.playbook, 'train_Ranged_auto', 'train must use data-driven playbook');
  assert.ok(!tr.tiers, 'hardcoded monster tiers must be removed');
  assert.ok(PBS[tr.playbook]);
  for (const [name, pb] of Object.entries(PBS)) {
    if (pb._dynamic) continue; // generated at runtime from official game data
    assert.ok(pb.steps && pb.steps.length, `empty playbook ${name}`);
    for (const st of pb.steps) {
      if (['click', 'move', 'wheel', 'longpress'].includes(st.op)) {
        const [x, y] = st.xy;
        assert.ok(x >= 0 && x <= 1920 && y >= 0 && y <= 1080,
          `${name} step out of screen: ${JSON.stringify(st)}`);
      }
    }
    if (pb.expect_idle) assert.ok(pb.steps && pb.steps.length, name);
  }
}

function test_idle_chain_never_blocked() {
  // Each deficiency must map to a concrete playbook (never blocked).
  const cases = [
    [{ quiver: 150, bank: { CopperArrows: 0 } }, 'craft_CopperArrows'],
    [{ quiver: 150, bank: { CopperArrows: 0, HeadlessArrows: 0 } }, 'craft_HeadlessArrows'],
    [{ quiver: 150, bank: { CopperArrows: 0, HeadlessArrows: 0, ArrowShaft: 0 } }, 'craft_ArrowShafts'],
    [{ quiver: 150, bank: { CopperArrows: 0, HeadlessArrows: 0, ArrowShaft: 0, NormalLog: 0 } }, 'cut_NormalLog'],
    [{ quiver: 150, bank: { CopperArrows: 0, CopperArrowtips: 0 } }, 'craft_CopperArrowtips'],
    [{ quiver: 150, bank: { CopperArrows: 0, CopperArrowtips: 0, CopperBar: 0 } }, 'craft_CopperBar'],
    [{ quiver: 150, bank: { CopperArrows: 0, CopperArrowtips: 0, CopperBar: 0, CopperOre: 0 } }, 'mine_CopperOre'],
    [{ quiver: 300, bank: { Feathers: 0 } }, 'hunt_Feathers'],
    [{ quiver: 300, bank: { HeadlessArrows: 0, Feathers: 0 } }, 'hunt_Feathers'],
    [{ quiver: 300, bank: { ArrowShaft: 0, NormalLog: 0 } }, 'cut_NormalLog'],
    [{ quiver: 150, bank: { CopperArrows: 200 } }, 'equip_ammo'],
    [{ quiver: 300 }, 'train_Ranged_auto'],
  ];
  for (const [kw, expected] of cases) {
    const st = baseState({ bank: kw.bank || null, quiver: kw.quiver ?? 300 });
    const [mode, pb] = actionOf(st);
    assert.equal(mode, 'idle_action', JSON.stringify({ kw, mode, pb }));
    assert.equal(pb, expected, `expected ${expected} got ${pb} (${mode})`);
  }
}

function test_official_recipe_dependencies() {
  // The graph comes from the synced official calculator tables, not plans.json.
  const recipes = recipeData.loadRecipes();
  assert.ok(recipes.length, 'scripts/game_data/recipes.json is missing recipes');
  const idx = recipeData.indexByOutput(recipes);
  assert.deepEqual(
    idx.CopperArrows.ingredients.map(i => [i.item, i.quantity]),
    [['CopperArrowtips', 4], ['HeadlessArrows', 4]]);
  assert.deepEqual(
    idx.NormalBow.ingredients.map(i => [i.item, i.quantity]),
    [['NormalLog', 2], ['Bowstring', 1]]);

  const d = decide(baseState());
  const needs = {};
  for (const s of d.supplies) needs[s.id] = s.needs;
  assert.deepEqual(needs.arrows, ['copper_arrowtips', 'headless_arrows']);
  assert.deepEqual(needs.headless_arrows, ['arrow_shafts', 'feathers']);
  assert.deepEqual(needs.arrow_shafts, ['normal_logs']);
  assert.deepEqual(needs.feathers, []);
  assert.deepEqual(needs.normal_logs, []);
  assert.deepEqual(needs.copper_arrowtips, ['copper_bar']);
  assert.deepEqual(needs.copper_bar, ['copper_ore']);
  assert.deepEqual(needs.copper_ore, []);
  // Bowstring has no supply rule in the plan; only covered ingredients link.
  assert.deepEqual(needs.bow, ['normal_logs']);
  const food = d.supplies.find(s => s.id === 'food');
  assert.equal(food.raw, 'RawPerch'); // derived from official Cooking recipe

  // Every derived edge must point to a real rule of the same skill.
  for (const [tname, t] of Object.entries(PLANS.skills)) {
    const rules = t.supplies || [];
    const ids = new Set(rules.map(r => r.id));
    const derived = recipeData.deriveSupplyNeeds(rules, recipes);
    for (const [rid, deps] of Object.entries(derived)) {
      for (const dep of deps) {
        assert.ok(ids.has(dep), `${tname}/${rid} derived unknown dependency ${dep}`);
      }
    }
  }
}

function test_busy_supply_actions() {
  const cases = [
    [{ entity: 'Woodcutting', action: 'Normal Tree' }, { NormalLog: 10 }, 'busy_ok', null],
    [{ entity: 'Woodcutting', action: 'Normal Tree' }, { NormalLog: 500 }, 'idle_action', 'stop_woodcutting'],
    [{ entity: 'Mining', action: 'Copper Ore' }, { CopperOre: 10 }, 'busy_ok', null],
    [{ entity: 'Mining', action: 'Copper Ore' }, { CopperOre: 500 }, 'idle_action', 'stop_mining'],
    [{ entity: 'Fletching', action: 'Copper Arrowtips' }, { CopperArrowtips: 100 }, 'busy_ok', null],
    [{ entity: 'Fletching', action: 'Copper Arrowtips' }, { CopperArrowtips: 500 }, 'idle_action', 'stop_smithing'],
    [{ entity: 'Smithing', action: 'Copper Bar' }, { CopperBar: 10 }, 'busy_ok', null],
    [{ entity: 'Fletching', action: 'Copper Arrows', quiver: 150 }, { CopperArrows: 0 }, 'busy_ok', null],
    [{ entity: 'Fletching', action: 'Arrow Shaft' }, { ArrowShaft: 50 }, 'busy_ok', null],
    [{ entity: 'Fletching', action: 'Headless Arrow' }, { HeadlessArrows: 50 }, 'busy_ok', null],
    [{ entity: 'Combat', action: 'Giant Chicken', quiver: 300 }, { Feathers: 100 }, 'busy_ok', null],
    [{ entity: 'Combat', action: 'Giant Chicken', quiver: 300 }, { Feathers: 500 }, 'idle_action', 'flee_combat'],
    [{ entity: 'Combat', action: 'Hobgolbin' }, {}, 'busy_ok', null],
  ];
  for (const [active, bank, expMode, expPb] of cases) {
    const st = baseState({ bank });
    st.active = { entity: active.entity, action: active.action };
    if ('quiver' in active) st.equipment_counts.Equipment.Ammo = active.quiver;
    const [mode, pb] = actionOf(st);
    assert.ok(mode === expMode && pb === expPb,
      JSON.stringify({ active, mode, pb }));
    if (expMode === 'busy_ok' && active.action === 'Giant Chicken' &&
        (bank.Feathers === undefined ? 240 : bank.Feathers) < 240) {
      const d = decide(st);
      assert.ok(d.message.includes('正在补齐 羽毛'), d.message);
    }
  }
}

function test_no_blocked_anywhere() {
  // Sweep each single-resource shortage on the live-shaped state: no 'blocked'.
  const keys = ['CopperArrows', 'HeadlessArrows', 'Feathers', 'ArrowShaft', 'NormalLog',
    'CopperArrowtips', 'CopperBar', 'CopperOre', 'Perch', 'RawPerch'];
  for (const k of keys) {
    const st = baseState({ bank: { [k]: 0 }, quiver: k === 'CopperArrows' ? 150 : 300 });
    const d = decide(st);
    assert.ok(['idle_action', 'busy_ok'].includes(d.mode),
      JSON.stringify({ k, mode: d.mode, message: d.message }));
    assert.ok(d.action && PBS[d.action.playbook], JSON.stringify({ k, action: d.action }));
  }
  // bow missing and no logs: woodcutting first, never blocked
  const st = baseState({ bank: { NormalBow: 0, OakBow: 0, NormalLog: 0 }, quiver: 300 });
  for (const g of Object.values(st.equipment)) delete g.Weapon;
  delete st.equipment_counts.Equipment.Weapon;
  let d = decide(st);
  assert.ok(d.mode === 'idle_action' && d.action.playbook === 'cut_NormalLog', JSON.stringify(d));
  // food missing: cook if raw exists, fish otherwise
  let s2 = baseState({ bank: { Perch: 0, RawPerch: 50 }, quiver: 300 });
  assert.deepEqual(actionOf(s2), ['idle_action', 'cook_Perch']);
  s2 = baseState({ bank: { Perch: 0, RawPerch: 0 }, quiver: 300 });
  assert.deepEqual(actionOf(s2), ['idle_action', 'fish_Perch']);
  s2 = baseState({
    active: { entity: 'Fishing', action: 'Dock Waters' },
    bank: { Perch: 0, RawPerch: 10 }, quiver: 300,
  });
  assert.equal(decide(s2).mode, 'busy_ok');
}

function test_ammo_guard_flees_only_while_fighting() {
  const st = baseState({ bank: { CopperArrows: 0 }, quiver: 150 });
  st.active = { entity: 'Combat', action: 'Hobgolbin' };
  let d = decide(st);
  assert.ok(d.mode === 'idle_action' && d.action.playbook === 'flee_combat', JSON.stringify(d));
  // same ammo, idle: goes crafting instead of fleeing
  st.active = { entity: '', action: '' };
  assert.deepEqual(actionOf(st), ['idle_action', 'craft_CopperArrows']);
}

function test_preferred_monster_switch() {
  const pref = {
    monster_id: 'JackOLantern', monster_name: 'Jack O Lantern',
    area_name: 'Corrupted Farmlands', xp_per_hour: 8338,
  };
  const st = baseState();
  st.active = { entity: 'Combat', action: 'Hobgolbin' };
  let d = planner.decide(st, GOALS, PLANS, UI, pref);
  assert.ok(d.mode === 'idle_action' && d.action.playbook === 'flee_combat', JSON.stringify(d));
  assert.equal(d.action.then.playbook, 'train_Ranged_auto');
  // Save uses the display name with spaces; normalized match must avoid loops.
  st.active = { entity: 'Combat', action: 'Jack O Lantern' };
  d = planner.decide(st, GOALS, PLANS, UI, pref);
  assert.equal(d.mode, 'busy_ok');
  st.active = { entity: 'Combat', action: 'JackOLantern' };
  d = planner.decide(st, GOALS, PLANS, UI, pref);
  assert.equal(d.mode, 'busy_ok');
}

function test_goal_chain_specs_and_progress() {
  const st = baseState();
  let [fb, err] = planner.buildFallback(['playbook:cut_NormalLog'], st, PLANS, UI);
  assert.ok(err === null && fb.type === 'playbook' && fb.playbook === 'cut_NormalLog', JSON.stringify(fb));
  // a leveling requirement without a fallback task must be rejected
  [, err] = planner.buildFallback([], st, PLANS, UI);
  assert.ok(err, 'missing fallback must be rejected');
  // another leveling goal alone cannot terminate the chain
  [, err] = planner.buildFallback(['skill:Fletching:40'], st, PLANS, UI);
  assert.ok(err, 'skill fallback without terminal task must be rejected');
  // chain: another skill to a level, then a terminal task
  [fb, err] = planner.buildFallback(['skill:Fletching:40', 'playbook:cut_NormalLog'], st, PLANS, UI);
  assert.ok(err === null && fb.type === 'skill' && fb.target === 'Fletching', JSON.stringify(fb));
  assert.ok(fb.fallback.type === 'playbook' && fb.fallback.playbook === 'cut_NormalLog');
  // supply maintenance fallback
  [fb, err] = planner.buildFallback(['supply:Ranged:arrows'], st, PLANS, UI);
  assert.ok(err === null && fb.type === 'supply' && fb.rule === 'arrows', JSON.stringify(fb));
  for (const bad of [['playbook:nope'], ['supply:Ranged:nope'],
    ['skill:Nope:40', 'playbook:cut_NormalLog'],
    ['playbook:cut_NormalLog', 'supply:Ranged:arrows']]) {
    [, err] = planner.buildFallback(bad, st, PLANS, UI);
    assert.ok(err, JSON.stringify(bad));
  }
  const p = planner.progressInfo(st, 'Ranged', 60, 20, 5000.0);
  assert.ok(p.percent !== null && p.percent >= 0 && p.percent <= 100, JSON.stringify(p));
  st.skills.Ranged = { level: 60, xp: core.XP_TABLE[60] };
  assert.equal(planner.progressInfo(st, 'Ranged', 60, 20, 5000.0).percent, 100.0);
  const sp = planner.saveProgress(st);
  assert.ok(sp.max_total_level === Object.keys(st.skills).length * 99 && sp.percent > 0,
    JSON.stringify(sp));
}

function test_target_level_switches_to_playbook_fallback() {
  const goals = levelGoals({
    type: 'playbook', playbook: 'cut_NormalLog', label: '持续砍普通树',
  });
  const st = baseState();
  st.skills.Ranged = { level: 59, xp: 1.0 };
  let d = planner.decide(st, goals, PLANS, UI);
  assert.ok(d.mode === 'idle_action' && d.action.playbook === 'train_Ranged_auto', JSON.stringify(d));
  assert.ok(d.goal.stage === 'skill' && d.goal.percent !== null, JSON.stringify(d.goal));

  st.skills.Ranged = { level: 60, xp: 2.0 };
  d = planner.decide(st, goals, PLANS, UI);
  assert.ok(d.mode === 'idle_action' && d.action.playbook === 'cut_NormalLog', JSON.stringify(d));
  assert.ok(d.target === '' && d.goal.stage === 'playbook', JSON.stringify(d.goal));
  assert.equal(d.goal.completed[0].target, 'Ranged');

  st.active = { entity: 'Woodcutting', action: 'Normal Tree' };
  d = planner.decide(st, goals, PLANS, UI);
  assert.ok(d.mode === 'busy_ok' && d.message.includes('保底任务执行中'), JSON.stringify(d));
}

function test_target_level_stops_running_training() {
  const goals = levelGoals({ type: 'playbook', playbook: 'cut_NormalLog' });
  const st = baseState();
  st.skills.Ranged = { level: 60, xp: 2.0 };
  st.active = { entity: 'Combat', action: 'Jack O Lantern' };
  let d = planner.decide(st, goals, PLANS, UI);
  assert.ok(d.mode === 'idle_action' && d.action.playbook === 'flee_combat', JSON.stringify(d));
  assert.equal(d.pending.playbook, 'cut_NormalLog');
  st.active = { entity: '', action: '' };
  d = planner.decide(st, goals, PLANS, UI);
  assert.ok(d.mode === 'idle_action' && d.action.playbook === 'cut_NormalLog', JSON.stringify(d));
}

function test_fallback_skill_chain() {
  const goals = levelGoals({
    type: 'skill', target: 'Fletching', target_level: 30,
    fallback: { type: 'playbook', playbook: 'cut_NormalLog' },
  });
  const st = baseState();
  st.skills.Ranged = { level: 60, xp: 2.0 };
  st.skills.Fletching = { level: 10, xp: 0.0 };
  let d = planner.decide(st, goals, PLANS, UI);
  assert.ok(d.mode === 'idle_action' && d.action.playbook === 'craft_HeadlessArrows', JSON.stringify(d));
  assert.ok(d.target === 'Fletching' && d.goal.is_fallback, JSON.stringify(d.goal));

  st.skills.Fletching = { level: 30, xp: 0.0 };
  d = planner.decide(st, goals, PLANS, UI);
  assert.ok(d.mode === 'idle_action' && d.action.playbook === 'cut_NormalLog', JSON.stringify(d));
}

function test_supply_fallback() {
  const goals = levelGoals({ type: 'supply', skill: 'Ranged', rule: 'arrows' });
  let st = baseState();
  st.skills.Ranged = { level: 60, xp: 2.0 };
  let d = planner.decide(st, goals, PLANS, UI);
  assert.equal(d.mode, 'maintenance_ok', JSON.stringify(d));
  assert.ok(d.goal.stage === 'supply' && d.goal.rule === 'arrows', JSON.stringify(d.goal));

  st = baseState({ bank: { CopperArrows: 0 }, quiver: 150 });
  st.skills.Ranged = { level: 60, xp: 2.0 };
  d = planner.decide(st, goals, PLANS, UI);
  assert.ok(d.mode === 'idle_action' && d.action.playbook === 'craft_CopperArrows', JSON.stringify(d));
  st.active = { entity: 'Fletching', action: 'Copper Arrows' };
  d = planner.decide(st, goals, PLANS, UI);
  assert.ok(d.mode === 'busy_ok' && d.message.includes('正在补齐'), JSON.stringify(d));
  st.active = { entity: 'Fletching', action: 'Copper Arrows' };
  st.equipment_counts.Equipment.Ammo = 300;
  d = planner.decide(st, goals, PLANS, UI);
  assert.ok(d.mode === 'idle_action' && d.action.playbook === 'stop_fletching', JSON.stringify(d));
}

function test_legacy_goal_still_trains_without_level() {
  const st = baseState();
  st.skills.Ranged = { level: 60, xp: 2.0 };
  let d = planner.decide(st, GOALS, PLANS, UI);
  assert.ok(d.mode === 'idle_action' && d.action.playbook === 'train_Ranged_auto', JSON.stringify(d));
  assert.ok(d.goal.stage === 'skill' && (d.goal.target_level === null), JSON.stringify(d.goal));
  // legacy/corrupt goal without fallback reaching its level is an explicit error,
  // never silent idle and never a loop
  d = planner.decide(st, { target: 'Ranged', target_level: 60 }, PLANS, UI);
  assert.ok(d.mode === 'blocked' && d.blocked.kind === 'fallback_config', JSON.stringify(d));
}

async function test_native_scheduler_uses_node_timers_and_persists_status() {
  const scheduler = require(path.join(ROOT, 'scripts', 'scheduler'));
  const tmp = mkTmp('_native_sched_test_');
  const statePath = path.join(tmp, 'scheduler.json');
  const timers = [];
  let now = 1000000;
  let ticks = 0;
  const sched = scheduler.createScheduler({
    intervalMs: 60000,
    statePath,
    logPath: path.join(tmp, 'tick.log'),
    pid: process.pid,
    now: () => now,
    setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimer: () => {},
    tickRunner: async () => { ticks += 1; now += 5000; return { ok: true, exit_code: 0 }; },
  });
  try {
    await sched.start();
    assert.equal(ticks, 1, 'scheduler runs first tick immediately');
    assert.equal(timers.length, 1);
    assert.equal(timers[0].ms, 55000, 'next tick stays aligned to a 60s start-to-start cadence');
    let st = scheduler.getStatus({ statePath });
    assert.ok(st.running && st.type === 'nodejs-native');
    assert.ok(st.launcher.includes('setTimeout'));
    assert.equal(st.interval_sec, 60);
    assert.equal(st.last_run.ok, true);
    assert.equal(st.last_run.exit_code, 0);
    assert.ok(st.next_run_at);
    now += 55000;
    await timers[0].fn();
    assert.equal(ticks, 2, 'native timer callback runs the next tick');
    assert.equal(timers.length, 2);
    assert.equal(timers[1].ms, 55000);
    sched.stop();
    st = scheduler.getStatus({ statePath });
    assert.equal(st.running, false);
    assert.equal(st.status, 'stopped');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function test_native_scheduler_keeps_timer_after_tick_failure() {
  const scheduler = require(path.join(ROOT, 'scripts', 'scheduler'));
  const tmp = mkTmp('_native_sched_fail_test_');
  const statePath = path.join(tmp, 'scheduler.json');
  const timers = [];
  const sched = scheduler.createScheduler({
    intervalMs: 60000,
    statePath,
    pid: process.pid,
    now: () => 2000000,
    setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimer: () => {},
    tickRunner: async () => { throw new Error('simulated tick failure'); },
  });
  try {
    await sched.start();
    const st = scheduler.getStatus({ statePath });
    assert.equal(st.last_run.ok, false);
    assert.ok(st.last_run.error.includes('simulated tick failure'));
    assert.equal(timers.length, 1, 'failed tick must not stop the native timer loop');
    assert.ok(st.running);
    sched.stop();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function test_legacy_windows_scheduler_removed() {
  const runner = require(path.join(ROOT, 'scripts', 'runner'));
  const source = fs.readFileSync(path.join(ROOT, 'scripts', 'runner.js'), 'utf8');
  assert.equal(runner.cmdInstallScheduler, undefined);
  assert.equal(runner.cmdUninstallScheduler, undefined);
  assert.equal(runner.runSchtasks, undefined);
  assert.ok(!/schtasks|install-scheduler|uninstall-scheduler|run_tick\.cmd|run_tick_hidden/.test(source));
  assert.ok(fs.existsSync(path.join(ROOT, 'scripts', 'scheduler.js')));
}

function test_equip_ammo_uses_blue_pixel_selection() {
  const pb = PBS.equip_ammo;
  const ops = pb.steps.map(s => s.op);
  assert.ok(ops.includes('pick_blue'), 'equip_ammo must identify the blue arrow result cell');
  assert.ok(pb.steps.some(s => s.op === 'type' && s.text === '铜制箭'));
  const pick = pb.steps.find(s => s.op === 'pick_blue');
  assert.deepEqual(pick.boxes, [[222, 225, 308, 295], [308, 225, 388, 295]]);
  assert.ok(!pb.steps.some(s => s.op === 'click' && s.xy && s.xy[0] === 265 && s.xy[1] === 260),
    'equip_ammo must not blindly click the first bank result cell');
}

function test_self_repair_restores_visual_equip_and_records_capture_failure() {
  const runner = require(path.join(ROOT, 'scripts', 'runner'));
  const selfRepair = require(path.join(ROOT, 'scripts', 'self_repair'));
  const tmp = mkTmp('_repair_test_');
  const saved = [selfRepair.STATE, selfRepair.TICK_LOG, selfRepair.REPAIR_STATE, selfRepair.FAIL];
  selfRepair.STATE = tmp;
  selfRepair.TICK_LOG = path.join(tmp, 'tick.log');
  selfRepair.REPAIR_STATE = path.join(tmp, 'auto_repair.json');
  selfRepair.FAIL = path.join(tmp, 'fail.json');
  const tracebackText = [
    'Error: pick_blue_cell: 未识别到蓝羽箭矢单元格 scores=[0, 0]',
    '    at pickBlueCell (scripts/winio.js:240:11)',
    '',
  ].join('\n');
  try {
    fs.writeFileSync(selfRepair.TICK_LOG, tracebackText, 'utf8');
    fs.writeFileSync(selfRepair.FAIL, JSON.stringify({
      playbook: 'equip_ammo', count: 2, sig: 'equip_ammo||',
      reason: '执行异常 Error: pick_blue_cell: 未识别到蓝羽箭矢单元格',
    }), 'utf8');
    const staleUi = structuredClone(UI);
    staleUi.playbooks.equip_ammo = {
      label: 'unsafe fixed first-cell fallback',
      steps: [{ op: 'type', text: '铜制箭矢', wait: 1.2 }, { op: 'click', xy: [265, 260], wait: 0.8 }],
    };
    const result = selfRepair.preflight(staleUi, '2026-12-27 23:40:00');
    assert.deepEqual(staleUi.playbooks.equip_ammo, UI.playbooks.equip_ammo);
    const kinds = result.repairs.map(r => r.kind);
    assert.ok(kinds.includes('equip_ammo_visual_pick'), JSON.stringify(result));
    assert.ok(!kinds.includes('pick_blue_capture'), 'capture failures are not auto-fixed by a blind fallback');
    assert.ok(fs.existsSync(selfRepair.FAIL), 'capture failure marker is not cleared without a safe fix');
    assert.ok(!fs.existsSync(selfRepair.FAIL + '.repaired'));
    const state = selfRepair.loadState();
    assert.equal(state.tick_log_offset, fs.statSync(selfRepair.TICK_LOG).size);
    assert.equal(state.last_detection.kind, 'pick_blue_capture');
    assert.equal(state.last_detection.ok, false);
    assert.equal(state.last_detection.action, 'record_only');
    assert.equal(state.needs_attention_total, 1);
    const again = selfRepair.preflight(staleUi, '2026-12-27 23:45:00');
    assert.deepEqual(again.detected, []);
    assert.deepEqual(again.repairs, []);
  } finally {
    [selfRepair.STATE, selfRepair.TICK_LOG, selfRepair.REPAIR_STATE, selfRepair.FAIL] = saved;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function test_self_repair_records_unknown_error_without_blind_reset() {
  const runner = require(path.join(ROOT, 'scripts', 'runner'));
  const selfRepair = require(path.join(ROOT, 'scripts', 'self_repair'));
  const tmp = mkTmp('_repair_test_');
  const saved = [selfRepair.STATE, selfRepair.TICK_LOG, selfRepair.REPAIR_STATE, selfRepair.FAIL];
  selfRepair.STATE = tmp;
  selfRepair.TICK_LOG = path.join(tmp, 'tick.log');
  selfRepair.REPAIR_STATE = path.join(tmp, 'auto_repair.json');
  selfRepair.FAIL = path.join(tmp, 'fail.json');
  try {
    fs.writeFileSync(selfRepair.TICK_LOG, 'TypeError: unexpected state\n', 'utf8');
    fs.writeFileSync(selfRepair.FAIL,
      '{"playbook":"craft_CopperArrows","count":1,"reason":"动作未变化"}', 'utf8');
    const uiMap = structuredClone(UI);
    const result = selfRepair.preflight(uiMap, '2026-12-27 23:40:00');
    assert.equal(result.detected.length, 1);
    assert.equal(result.detected[0].kind, 'unhandled_exception');
    assert.equal(result.detected[0].action, 'record_only');
    assert.deepEqual(result.repairs, []);
    assert.ok(fs.existsSync(selfRepair.FAIL), 'unknown errors must not reset failure guards');
    const state = selfRepair.loadState();
    assert.equal(state.last_detection.ok, false);
    assert.equal(state.needs_attention_total, 1);
  } finally {
    [selfRepair.STATE, selfRepair.TICK_LOG, selfRepair.REPAIR_STATE, selfRepair.FAIL] = saved;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function test_self_repair_archives_one_time_legacy_equip_failure() {
  const runner = require(path.join(ROOT, 'scripts', 'runner'));
  const selfRepair = require(path.join(ROOT, 'scripts', 'self_repair'));
  const tmp = mkTmp('_repair_legacy_fail_test_');
  const saved = [selfRepair.STATE, selfRepair.TICK_LOG, selfRepair.REPAIR_STATE, selfRepair.FAIL];
  selfRepair.STATE = tmp;
  selfRepair.TICK_LOG = path.join(tmp, 'tick.log');
  selfRepair.REPAIR_STATE = path.join(tmp, 'auto_repair.json');
  selfRepair.FAIL = path.join(tmp, 'fail.json');
  const marker = {
    playbook: 'equip_ammo', count: 2, sig: 'equip_ammo||',
    reason: '弹药未增加（当前 CopperArrows ×185，之前 CopperArrows ×185）',
  };
  try {
    fs.writeFileSync(selfRepair.TICK_LOG, '', 'utf8');
    fs.writeFileSync(selfRepair.FAIL, JSON.stringify(marker), 'utf8');
    const uiMap = structuredClone(UI);
    const first = selfRepair.preflight(uiMap, '2026-12-28 00:40:00');
    assert.ok(first.repairs.some(r => r.kind === 'legacy_bad_equip_failure'), JSON.stringify(first));
    assert.ok(!fs.existsSync(selfRepair.FAIL));
    assert.ok(fs.existsSync(selfRepair.FAIL + '.pre-visual-pick-fix.bak'));
    const state = selfRepair.loadState();
    assert.equal(state.legacy_equip_failure_archived, true);
    fs.writeFileSync(selfRepair.FAIL, JSON.stringify(marker), 'utf8');
    const second = selfRepair.preflight(uiMap, '2026-12-28 00:41:00');
    assert.deepEqual(second.repairs, [], 'legacy failure marker is archived at most once');
    assert.ok(fs.existsSync(selfRepair.FAIL), 'a repeat failure must still count toward the pause guard');
  } finally {
    [selfRepair.STATE, selfRepair.TICK_LOG, selfRepair.REPAIR_STATE, selfRepair.FAIL] = saved;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function test_tick_catches_action_exception_and_persists_error_state() {
  const runner = require(path.join(ROOT, 'scripts', 'runner'));
  const tmp = mkTmp('_tick_err_test_');
  const names = ['STATE', 'GOALS', 'STATUS', 'FAIL', 'LOG', 'SUMMARY', 'HISTORY', 'LOCK'];
  const saved = {};
  for (const n of names) saved[n] = runner[n];
  const oldRun = runner.runPlaybook;
  const oldPick = runner.preferredMonster;
  const oldRefresh = runner.refreshDecisionView;
  const oldPreflight = runner.selfRepair.preflight;
  const oldInject = runner.gameDataDriver.injectDynamicTrain;
  const oldReadState = runner.core.readState;
  const oldPrintWindow = runner.winio.printWindow;
  try {
    for (const n of names) runner[n] = path.join(tmp, n.toLowerCase());
    fs.writeFileSync(runner.GOALS, JSON.stringify({ target: 'Ranged', interrupt_unrelated: true }));
    const st = baseState({ quiver: 150, bank: { CopperArrows: 385 } });
    const fakeDec = {
      mode: 'idle_action', message: '需要补装弹药', goal: {},
      supplies: [], action: null, blocked: null,
      save_progress: {}, ammo: { min: 200 },
    };
    const fakeStatus = {
      mode: 'idle_action', message: '需要补装弹药', goal: {},
      supplies: [], active: st.active, blocked: null,
      pending: null, save_progress: {}, ammo: { min: 200 },
    };
    const boom = () => { throw makeErr('RuntimeError', 'simulated action failure'); };
    runner.preferredMonster = () => null;
    runner.gameDataDriver.injectDynamicTrain = () => {};
    runner.core.readState = () => baseState({ quiver: 150, bank: { CopperArrows: 385 } });
    runner.selfRepair.preflight = () => ({ detected: [], repairs: [] });
    runner.runPlaybook = boom;
    runner.refreshDecisionView = (state, goals) => [structuredClone(fakeDec), structuredClone(fakeStatus)];
    runner.winio.printWindow = () => null;
    const oldErr = console.error;
    console.error = () => {};
    let rc;
    try {
      rc = runner._tick(false, true);
    } finally {
      console.error = oldErr;
    }
    assert.equal(rc, 1);
    const status = runner.readJson(runner.STATUS) || {};
    assert.equal(status.last_result.ok, false);
    assert.equal(status.last_result.playbook, 'equip_ammo');
    assert.equal(status.last_error.type, 'RuntimeError');
    assert.ok(status.last_error.message.includes('simulated action failure'));
    const fail = runner.readJson(runner.FAIL) || {};
    assert.equal(fail.count, 1);
    assert.equal(fail.playbook, 'equip_ammo');
    const events = fs.readFileSync(runner.LOG, 'utf8').split('\n')
      .filter(l => l.trim()).map(l => JSON.parse(l));
    assert.ok(events.some(e => e.event === 'action_error' && e.playbook === 'equip_ammo'));
    assert.ok(fs.readFileSync(runner.HISTORY, 'utf8').includes('FAIL equip_ammo'));
  } finally {
    for (const n of names) runner[n] = saved[n];
    runner.runPlaybook = oldRun;
    runner.preferredMonster = oldPick;
    runner.refreshDecisionView = oldRefresh;
    runner.selfRepair.preflight = oldPreflight;
    runner.gameDataDriver.injectDynamicTrain = oldInject;
    runner.core.readState = oldReadState;
    runner.winio.printWindow = oldPrintWindow;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function test_tick_outer_exception_updates_status_and_releases_lock() {
  const runner = require(path.join(ROOT, 'scripts', 'runner'));
  const tmp = mkTmp('_tick_outer_test_');
  const names = ['STATE', 'GOALS', 'STATUS', 'FAIL', 'LOG', 'SUMMARY', 'HISTORY', 'LOCK'];
  const saved = {};
  for (const n of names) saved[n] = runner[n];
  const oldTick = runner._tick;
  const oldReadState = runner.core.readState;
  const oldRefresh = runner.refreshDecisionView;
  try {
    for (const n of names) runner[n] = path.join(tmp, n.toLowerCase());
    fs.writeFileSync(runner.GOALS, JSON.stringify({ target: 'Ranged', interrupt_unrelated: true }));
    const st = baseState();
    const fakeDec = {
      mode: 'error', message: 'blocked', goal: {},
      supplies: [], action: null, blocked: null,
      save_progress: {}, ammo: {},
    };
    const fakeStatus = {
      mode: 'idle_action', message: '', goal: {},
      supplies: [], active: st.active, blocked: null,
      pending: null, save_progress: {}, ammo: {},
    };
    runner.core.readState = () => st;
    runner.refreshDecisionView = (state, goals) => [structuredClone(fakeDec), structuredClone(fakeStatus)];
    runner._tick = () => { throw makeErr('ValueError', 'outer boom'); };
    const oldErr = console.error;
    console.error = () => {};
    let rc;
    try {
      rc = runner.tick(false, true);
    } finally {
      console.error = oldErr;
    }
    assert.equal(rc, 1);
    assert.ok(!fs.existsSync(runner.LOCK), 'lock must be released after an exception');
    const status = runner.readJson(runner.STATUS) || {};
    assert.equal(status.mode, 'error');
    assert.equal(status.blocked.kind, 'tick_exception');
    assert.equal(status.last_error.type, 'ValueError');
    assert.ok(status.last_error.message.includes('outer boom'));
    assert.ok(fs.readFileSync(runner.SUMMARY, 'utf8').includes('tick 异常'));
    assert.ok(fs.readFileSync(runner.HISTORY, 'utf8').includes('[error]'));
    const events = fs.readFileSync(runner.LOG, 'utf8').split('\n')
      .filter(l => l.trim()).map(l => JSON.parse(l));
    assert.ok(events.some(e => e.event === 'tick_error'));
  } finally {
    for (const n of names) runner[n] = saved[n];
    runner._tick = oldTick;
    runner.core.readState = oldReadState;
    runner.refreshDecisionView = oldRefresh;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

const TESTS = {
  test_ammo_guard_flees_only_while_fighting,
  test_busy_supply_actions,
  test_equip_ammo_uses_blue_pixel_selection,
  test_fallback_skill_chain,
  test_goal_chain_specs_and_progress,
  test_idle_chain_never_blocked,
  test_legacy_goal_still_trains_without_level,
  test_legacy_windows_scheduler_removed,
  test_native_scheduler_keeps_timer_after_tick_failure,
  test_native_scheduler_uses_node_timers_and_persists_status,
  test_no_blocked_anywhere,
  test_official_recipe_dependencies,
  test_plan_integrity,
  test_preferred_monster_switch,
  test_self_repair_archives_one_time_legacy_equip_failure,
  test_self_repair_records_unknown_error_without_blind_reset,
  test_self_repair_restores_visual_equip_and_records_capture_failure,
  test_supply_fallback,
  test_target_level_stops_running_training,
  test_target_level_switches_to_playbook_fallback,
  test_tick_catches_action_exception_and_persists_error_state,
  test_tick_outer_exception_updates_status_and_releases_lock,
};

if (require.main === module) {
  (async () => {
    const names = Object.keys(TESTS).sort();
    let failed = 0;
    for (const name of names) {
      try {
        await TESTS[name]();
        console.log('PASS', name);
      } catch (e) {
        failed += 1;
        console.error('FAIL', name);
        console.error(e && e.stack ? e.stack : e);
      }
    }
    if (failed) {
      console.error(`${failed} TESTS FAILED (${names.length} total)`);
      process.exitCode = 1;
    } else {
      console.log(`ALL ${names.length} TESTS PASSED`);
    }
  })();
}
