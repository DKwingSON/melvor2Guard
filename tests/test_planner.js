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
const os = require('node:os');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');

const ROOT = path.dirname(__dirname);
const planner = require(path.join(ROOT, 'scripts', 'planner'));
const recipeData = require(path.join(ROOT, 'scripts', 'recipe_data'));
const core = require(path.join(ROOT, 'scripts', 'core'));
const skillPlaybooks = require(path.join(ROOT, 'scripts', 'skill_playbook_driver'));
const thievingPolicy = require(path.join(ROOT, 'scripts', 'thieving_policy'));
const uiTemplates = require(path.join(ROOT, 'scripts', 'ui_templates'));
const completionTests = require(path.join(ROOT, 'tests', 'test_completion'));

const GOALS = { target: 'Ranged', interrupt_unrelated: true };
const PLANS = planner.loadPlans();
// Offline tests must not depend on a live .runtime/ui_map.json calibration
// scratchpad owned by other running agents. Test the committed UI map.
const UI = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'ui_map.json'), 'utf8'));
const PBS = UI.playbooks;

const GOOD_BANK = {
  CopperArrows: 0, HeadlessArrows: 1271, Feathers: 1090, ArrowShaft: 425,
  NormalLog: 1196, CopperArrowtips: 726, CopperBar: 4449, CopperOre: 9126,
  NormalBow: 26, OakBow: 34, Perch: 860, RawPerch: 1000, Bowstring: 132,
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
    skills: {
      Ranged: { level: 20, xp: 5000.0 },
      // Below the Steel tier: the shared fixture keeps exercising the Copper
      // chain; the dedicated auto-ammo test raises these to Lv25+.
      Fletching: { level: 24, xp: 0.0 },
      Smithing: { level: 24, xp: 0.0 },
      Mining: { level: 24, xp: 0.0 },
      Hitpoints: { level: 43, xp: 0.0 },
    },
    food: { default: 'Perch', loadouts: {} },
  };
}

function decide(state, plans) {
  return planner.decide(state, GOALS, plans || PLANS, UI);
}

/** Map a high-level skill playbook request to the old concrete macro name for legacy assertions. */
function legacyAction(a) {
  if (!a) return null;
  const stop = {
    cutting: 'stop_woodcutting', mining: 'stop_mining', fishing: 'stop_fish',
    cooking: 'stop_cook', smithing: 'stop_smithing', fletching: 'stop_fletching',
    thieving: 'stop_thieving', ranged: 'flee_combat',
  };
  if (a.intent === 'stop') return stop[a.playbook] || a.playbook;
  if (a.playbook === 'ranged') {
    if (a.intent === 'equip') return 'equip_ammo';
    if (a.item === 'Feathers') return 'hunt_Feathers';
    return 'train_Ranged_auto';
  }
  if (a.playbook === 'fletching') {
    return ({ CopperArrows: 'craft_CopperArrows', HeadlessArrows: 'craft_HeadlessArrows',
      ArrowShaft: 'craft_ArrowShafts', NormalBow: 'craft_NormalBow' })[a.item] || 'fletching';
  }
  if (a.playbook === 'smithing') {
    return ({ CopperBar: 'craft_CopperBar', CopperArrowtips: 'craft_CopperArrowtips' })[a.item] || 'smithing';
  }
  if (a.playbook === 'cutting') {
    return ({ NormalLog: 'cut_NormalLog', OakLog: 'cut_OakLog', MapleLog: 'cut_MapleLog' })[a.item] ||
      (a.item ? 'cutting' : 'cutting:auto');
  }
  if (a.playbook === 'mining') return a.item === 'CopperOre' ? 'mine_CopperOre' : 'mining';
  if (a.playbook === 'fishing') {
    return ({ RawPerch: 'fish_Perch', RawMackerel: 'fish_Mackerel' })[a.item] || 'fishing';
  }
  if (a.playbook === 'cooking') {
    return ({ Perch: 'cook_Perch', Mackerel: 'cook_Mackerel', Beef: 'cook_Beef' })[a.item] || 'cooking';
  }
  if (a.playbook === 'thieving') return 'train_Thieving_auto';
  return a.playbook;
}

function actionOf(state, plans) {
  const d = decide(state, plans);
  return [d.mode, legacyAction(d.action)];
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
    if (t.train && t.train.playbook) {
      assert.ok(PBS[t.train.playbook], `${tname} missing train playbook ${t.train.playbook}`);
    }
    if (t.train && t.train.stop_playbook) {
      assert.ok(PBS[t.train.stop_playbook], `${tname} missing train stop ${t.train.stop_playbook}`);
    }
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
  assert.equal(tr.playbook, 'ranged', 'range training must use the skill-level dynamic playbook');
  assert.ok(!tr.tiers, 'hardcoded monster tiers must be removed');
  assert.ok(PBS[tr.playbook]);
  for (const required of ['cutting', 'mining', 'fishing', 'cooking', 'smithing',
    'fletching', 'thieving', 'ranged']) {
    assert.ok(PBS[required], `missing core skill-level playbook: ${required}`);
  }
  for (const [name, pb] of Object.entries(PBS)) {
    assert.ok(pb.handler && pb.skill, `skill playbook ${name} needs handler + skill`);
    const sets = [];
    for (const [key, entry] of Object.entries(pb.actions || {})) {
      assert.ok(Array.isArray(entry.steps) && entry.steps.length,
        `${name}.${key} has empty steps`);
      sets.push([`${name}.${key}`, entry.steps]);
    }
    if (pb.stop) sets.push([`${name}.stop`, pb.stop.steps || []]);
    if (pb.equip) sets.push([`${name}.equip`, pb.equip.steps || []]);
    assert.ok(sets.length, `skill playbook ${name} has no action/stop/equip templates`);
    for (const [label, steps] of sets) {
      assert.ok(Array.isArray(steps) && steps.length, `${label} has empty steps`);
      for (const st of steps) {
        if (['click', 'move', 'wheel', 'longpress'].includes(st.op)) {
          const [x, y] = st.xy;
          assert.ok(x >= 0 && x <= 1920 && y >= 0 && y <= 1080,
            `${label} step out of screen: ${JSON.stringify(st)}`);
        }
      }
    }
  }
}

function test_remaining_explicit_choices_are_allowlisted() {
  const supplyItems = [];
  const trainItems = [];
  const ammoFallbacks = [];
  for (const [skill, plan] of Object.entries(PLANS.skills)) {
    if (plan.train && plan.train.item) trainItems.push(`${skill}:${plan.train.item}`);
    if (plan.ammo && plan.ammo.equip_item) {
      ammoFallbacks.push(`${skill}:${plan.ammo.equip_item}`);
    }
    for (const rule of plan.supplies || []) {
      if (Array.isArray(rule.items)) {
        for (const item of rule.items) supplyItems.push(`${skill}:${rule.id}:${item}`);
      }
      if (rule.kind === 'food') {
        assert.equal(rule.selection, 'auto', `${skill}/${rule.id} must select food dynamically`);
        assert.equal(rule.recipes, undefined, `${skill}/${rule.id} must not hardcode recipes`);
      }
    }
  }
  // Every remaining explicit item is a reviewed safety fallback or a
  // documented data gap. New deps should be derived automatically instead.
  assert.deepEqual(supplyItems.sort(), [
    'Magic:water_rune:WaterRune',
  ]);
  assert.deepEqual(trainItems.sort(), ['Agility:Jump1Easy', 'Fishing:RawPerch']);
  assert.deepEqual(ammoFallbacks, []);
  const arrows = PLANS.skills.Ranged.supplies.find(r => r.id === 'arrows');
  assert.equal(arrows.kind, 'ammo');
  assert.equal(arrows.selection, 'auto');
  assert.equal(arrows.items, undefined, 'ammo supply must not hardcode an arrow item');
  const bow = PLANS.skills.Ranged.supplies.find(r => r.id === 'bow');
  assert.equal(bow.items, undefined);
  assert.equal(bow.items_from, 'weapon:Bow');
  assert.deepEqual(PLANS.skills.Fletching.supplies, []);
  assert.deepEqual(PLANS.skills.Smithing.supplies, []);
  assert.deepEqual(PLANS.skills.Cooking.supplies, []);
}

function test_auto_equipment_is_limited_to_whole_loadouts_and_ammo() {
  // User constraint: never auto-replace one weapon, armour piece or jewellery.
  const loadouts = Object.entries(UI.loadouts || {});
  assert.ok(loadouts.length > 0);
  for (const [name, meta] of loadouts) {
    assert.ok(meta.weapon_kind, `${name} loadout must declare its weapon kind`);
    assert.ok(Array.isArray(meta.steps) && meta.steps.length,
      `${name} loadout must be a calibrated whole-loadout switch`);
  }
  const equipTemplates = Object.entries(UI.playbooks || {}).filter(([, pb]) => pb.equip);
  assert.ok(equipTemplates.length > 0);
  for (const [name, pb] of equipTemplates) {
    assert.equal(pb.equip.expect_ammo, true,
      `${name}.equip must only equip ammunition, never a single weapon/armour/jewellery item`);
    assert.ok(/弹药|箭袋/.test(String(pb.equip.label || '')),
      `${name}.equip label must state that it equips ammunition`);
    assert.ok((pb.equip.steps || []).some(st => st.op === 'bank_equip_all'),
      `${name}.equip must target the calibrated ammo equip control`);
  }
}

function test_skill_parser_ignores_duplicate_experience_blocks() {
  const exp = Buffer.from('\nExperience\x08\x00\x00\x00', 'latin1');
  const entry = (skill, xp) => {
    const key = Buffer.from(`MelvorBase:${skill}`, 'latin1');
    const value = Buffer.alloc(8);
    value.writeDoubleLE(xp, 0);
    return Buffer.concat([Buffer.from([key.length]), key, exp, value]);
  };
  const parts = [];
  for (let i = 0; i < core.SKILL_ORDER.length; i++) {
    const skill = core.SKILL_ORDER[i];
    parts.push(entry(skill, skill === 'Magic' ? 9651.76 : skill === 'Beastcrafting' ? 2352.16 : (i + 1) * 1000));
    // The real save has additional Experience-shaped blocks (combat/action
    // structures) that must not overwrite the contiguous skill table.
    if (skill === 'Beastcrafting') parts.push(entry('Beastcrafting', 316.2));
    if (skill === 'Prayer') parts.push(entry('Magic', 50000));
  }
  const parsed = core.readSkills(Buffer.concat(parts));
  assert.deepEqual(Object.keys(parsed), core.SKILL_ORDER);
  assert.equal(parsed.Magic.level, 26);
  assert.equal(parsed.Magic.xp, 9651.76);
  assert.equal(parsed.Beastcrafting.level, 14);
  assert.equal(parsed.Beastcrafting.xp, 2352.16);
}

function test_unfinished_target_recovers_from_stale_fallback() {
  const st = baseState({
    bank: {
      WaterRune: 1000, RuneEssence: 10000,
      MoonlightMinnow: 500, RawMoonlightMinnow: 1000,
    },
  });
  st.active = { entity: 'Mining', action: 'Topaz Vein' };
  st.skills.Magic = { level: 26, xp: 9651.76 };
  const goals = {
    target: 'Magic', target_level: 40, start_level: 12, start_xp: 1600.64,
    interrupt_unrelated: false,
    fallback: { type: 'playbook', playbook: 'mining', item: 'Topaz', label: 'Topaz' },
  };
  let d = planner.decide(st, goals, PLANS, UI);
  assert.equal(d.mode, 'idle_action', JSON.stringify({ mode: d.mode, message: d.message }));
  assert.equal(d.action.playbook, 'mining');
  assert.equal(d.action.intent, 'stop');
  assert.match(d.message, /尚未完成/);
  assert.ok(d.action.then && d.action.then.type === 'playbook' &&
    !String(d.action.then.playbook).startsWith('mining'),
    JSON.stringify(d.action.then));

  st.skills.Magic = { level: 40, xp: 41170 };
  d = planner.decide(st, goals, PLANS, UI);
  assert.equal(d.mode, 'busy_ok', JSON.stringify({ mode: d.mode, message: d.message }));
  assert.match(d.message, /保底任务执行中/);
}

function test_runtime_files_use_gitignored_runtime_dir() {
  const { execFileSync } = require('node:child_process');
  const gitignore = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8');
  const ignored = gitignore.split(/\r?\n/).map(s => s.trim());
  assert.ok(ignored.includes('.runtime/'), '.runtime/ must be in .gitignore');
  assert.ok(!ignored.includes('state/'), 'the obsolete state/ entry must be removed');
  const check = execFileSync('git', ['check-ignore', '.runtime/probe.png'], {
    cwd: ROOT, encoding: 'utf8',
  }).trim();
  assert.equal(check, '.runtime/probe.png');
  const tracked = execFileSync('git', ['ls-files', '.runtime'], {
    cwd: ROOT, encoding: 'utf8',
  }).trim();
  assert.equal(tracked, '', 'runtime artifacts must never be tracked');

  const runner = require(path.join(ROOT, 'scripts', 'runner'));
  const scheduler = require(path.join(ROOT, 'scripts', 'scheduler'));
  const itemIcons = require(path.join(ROOT, 'scripts', 'item_icons'));
  const hourlyReport = require(path.join(ROOT, 'scripts', 'hourly_report'));
  const selfRepair = require(path.join(ROOT, 'scripts', 'self_repair'));
  const runtime = path.join(ROOT, '.runtime');
  assert.equal(runner.STATE, runtime);
  assert.equal(runner.SUMMARY_REL, '.runtime/summary.md');
  assert.equal(runner.HISTORY_REL, '.runtime/history.md');
  assert.equal(scheduler.STATE_FILE, path.join(runtime, 'scheduler.json'));
  assert.equal(scheduler.TICK_LOG, path.join(runtime, 'tick.log'));
  assert.equal(itemIcons.CACHE_DIR, path.join(runtime, 'icon_cache'));
  assert.equal(hourlyReport.REPORTS, path.join(runtime, 'hourly_reports.jsonl'));
  assert.equal(selfRepair.STATE, runtime);
}

function test_all_25_skills_have_plan_or_manual_hint() {
  const all = Object.keys(core.SKILL_ZH);
  assert.equal(all.length, 25);
  for (const skill of all) {
    const plan = PLANS.skills[skill];
    assert.ok(plan, `missing plan for ${skill}`);
    assert.ok(plan.train && plan.train.label, `${skill} missing train label`);
    if (plan.train.manual) {
      assert.ok(!plan.train.playbook, `${skill} manual plan must not pretend to be auto`);
      assert.ok(String(plan.train.hint || '').length > 10, `${skill} manual hint required`);
      const st = baseState();
      st.skills[skill] = { level: 1, xp: 0 };
      const d = planner.decide(st, {
        target: skill, target_level: 99, start_level: 1, start_xp: 0,
        fallback: { type: 'playbook', playbook: 'cutting', item: 'NormalLog' },
      }, PLANS, UI);
      assert.equal(d.mode, 'blocked', `${skill} manual idle must explain`);
      assert.equal(d.blocked.kind, 'train_manual', JSON.stringify(d.blocked));
      assert.ok(d.message.includes(skill), d.message);
    } else {
      assert.ok(plan.train.playbook && PBS[plan.train.playbook],
        `${skill} auto plan missing skill playbook`);
    }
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
    [{ quiver: 300, bank: { Feathers: 0 } }, 'train_Ranged_auto'],
    [{ quiver: 300, bank: { HeadlessArrows: 0, Feathers: 0 } }, 'train_Ranged_auto'],
    [{ quiver: 300, bank: { ArrowShaft: 0, NormalLog: 0 } }, 'train_Ranged_auto'],
    [{ quiver: 150, bank: { CopperArrows: 0, HeadlessArrows: 0, Feathers: 0 } }, 'hunt_Feathers'],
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
  assert.deepEqual(needs.headless_arrows, ['arrow_shaft', 'feathers']);
  assert.deepEqual(needs.arrow_shaft, ['normal_log']);
  assert.deepEqual(needs.feathers, []);
  assert.deepEqual(needs.normal_log, []);
  assert.deepEqual(needs.copper_arrowtips, ['copper_bar']);
  assert.deepEqual(needs.copper_bar, ['copper_ore']);
  assert.deepEqual(needs.copper_ore, []);
  // The recipe walk also discovers the next layer (Bowstring -> Flax) even
  // though neither is handwritten in plans.json.
  assert.deepEqual(needs.bow, ['normal_log', 'bowstring']);
  assert.deepEqual(needs.bowstring, ['flax']);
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

function test_supply_graph_expands_without_handwritten_intermediates() {
  const recipes = recipeData.loadRecipes();
  const expanded = recipeData.expandSupplyRules([
    { id: 'arrows', items: ['CopperArrows'], min: 300 },
    { id: 'bow', items: ['NormalBow'], min: 1 },
  ], recipes, UI);
  const byId = Object.fromEntries(expanded.map(r => [r.id, r]));
  const needs = recipeData.deriveSupplyNeeds(expanded, recipes);
  assert.equal(byId.arrows.auto, undefined);
  assert.deepEqual(needs.arrows, ['copper_arrowtips', 'headless_arrows']);
  assert.deepEqual(needs.headless_arrows, ['arrow_shaft', 'feathers']);
  assert.deepEqual(needs.arrow_shaft, ['normal_log']);
  assert.equal(byId.copper_arrowtips.auto, true);
  assert.equal(byId.copper_arrowtips.playbook, 'smithing');
  assert.equal(byId.normal_log.auto, true);
  assert.equal(byId.normal_log.playbook, 'cutting');
  assert.equal(byId.feathers.auto, true);
  assert.equal(byId.feathers.playbook, 'ranged');
  assert.equal(byId.bowstring.auto, true);
  assert.equal(byId.bowstring.ui_uncalibrated, true,
    'missing UI calibration is an execution-layer flag, not a dependency omission');
  assert.deepEqual(needs.bowstring, ['flax']);

  // Dependency structure comes from official recipes only. UI calibration is
  // an execution overlay that can be backfilled later and must not change
  // which nodes/recipes/edges exist.
  const uncalibrated = recipeData.expandSupplyRules([
    { id: 'arrows', items: ['CopperArrows'], min: 300 },
    { id: 'bow', items: ['NormalBow'], min: 1 },
  ], recipes, { playbooks: {} });
  const structure = rows => rows.map(r => ({
    id: r.id, items: r.items, min: r.min, auto: Boolean(r.auto),
    recipe_skill: r.recipe_skill || null, recipe_id: r.recipe_id || null,
  }));
  assert.deepEqual(structure(uncalibrated), structure(expanded),
    'UI calibration must not alter the official dependency graph');
  assert.deepEqual(recipeData.deriveSupplyNeeds(uncalibrated, recipes),
    recipeData.deriveSupplyNeeds(expanded, recipes));
  assert.equal(uncalibrated.find(r => r.id === 'normal_log').ui_uncalibrated, true);
  // Official direct recipe wins over by-product/pack recipes, independently of UI.
  const vial = recipeData.expandSupplyRules(
    [{ id: 'vial', items: ['EmptyVial'], min: 1 }], recipes, {})[0];
  assert.equal(vial.recipe_skill, 'crafting');
  assert.equal(vial.recipe_id, 'EmptyVial');
}

function test_ranged_bow_candidates_come_from_official_weapon_types() {
  const weaponTypes = require(path.join(ROOT, 'scripts', 'weapon_types'));
  const rule = PLANS.skills.Ranged.supplies.find(r => r.id === 'bow');
  assert.equal(rule.items, undefined, 'the bow list must not be hand-maintained in plans.json');
  assert.equal(rule.items_from, 'weapon:Bow');
  assert.equal(rule.playbook, undefined,
    'the producer playbook must be bound from the selected official recipe, not the plan');

  const officialBows = weaponTypes.idsOfType('Bow');
  assert.ok(officialBows.length > 8,
    'selector must include all official bows, not only the old hand-written subset');
  assert.ok(officialBows.includes('NormalBow') && officialBows.includes('RaptorBow'));
  assert.deepEqual(recipeData.resolveSupplyItems(rule), officialBows);

  const recipes = recipeData.loadRecipes();
  const expanded = recipeData.expandSupplyRules([rule], recipes, UI)
    .find(r => r.id === 'bow');
  assert.deepEqual(expanded.items, officialBows);
  assert.equal(expanded.playbook, 'fletching');
  assert.deepEqual(expanded.action_match, ['Normal Bow']);
  assert.ok(expanded.recipe_id, 'the first calibrated bow recipe must be bound automatically');
}

function test_training_inputs_are_derived_from_selected_recipe() {
  // No hand-written item list or fixed training product for these skills.
  for (const skill of ['Fletching', 'Smithing', 'Cooking']) {
    assert.deepEqual(PLANS.skills[skill].supplies, [],
      `${skill} must derive training inputs from the selected official recipe`);
  }
  for (const skill of ['Fletching', 'Smithing', 'Runecrafting', 'Crafting',
    'Herblore', 'Hunting', 'Beastcrafting']) {
    assert.equal(PLANS.skills[skill].train.item, undefined,
      `${skill} must select its training action from official level/XP data`);
  }

  // Fletching: the recipe changes with level, and so do the derived inputs.
  let st = baseState({ bank: { ArrowShaft: 1000, Feathers: 1000 } });
  st.skills.Fletching = { level: 1, xp: 0 };
  let goals = levelGoals({ type: 'playbook', playbook: 'cutting', item: 'NormalLog' }, 'Fletching', 99);
  let d = planner.decide(st, goals, PLANS, UI);
  assert.equal(d.action.playbook, 'fletching');
  assert.equal(d.action.item, 'HeadlessArrows');
  let arrowShaft = d.supplies.find(r => r.id === 'arrow_shaft');
  let feathers = d.supplies.find(r => r.id === 'feathers');
  assert.ok(arrowShaft && arrowShaft.derived, 'ArrowShaft must be derived from HeadlessArrows recipe');
  assert.equal(arrowShaft.need, 600, '10 ArrowShaft per action x the generic 60-action buffer');
  assert.ok(feathers && feathers.derived);
  assert.equal(feathers.need, 60);
  assert.ok(d.supplies.find(r => r.id === 'normal_log'),
    'recursive official recipe expansion must derive NormalLog from ArrowShaft');

  st = baseState({ bank: { CopperArrowtips: 1000, HeadlessArrows: 1000 } });
  st.skills.Fletching = { level: 10, xp: 0 };
  d = planner.decide(st, goals, PLANS, UI);
  assert.equal(d.action.playbook, 'fletching');
  assert.equal(d.action.item, 'CopperArrows', 'official XP/h selection picks the unlocked best recipe');
  let tips = d.supplies.find(r => r.id === 'copper_arrowtips');
  let heads = d.supplies.find(r => r.id === 'headless_arrows');
  assert.ok(tips && tips.derived && heads && heads.derived);
  assert.equal(tips.need, 240, '4 CopperArrowtips per action x the generic buffer');
  assert.equal(heads.need, 240);
  assert.deepEqual(tips.needs, ['copper_bar']);
  assert.deepEqual(heads.needs, ['arrow_shaft', 'feathers']);

  // A derived seed is bound to the calibrated producer without restating it.
  st = baseState({ bank: { CopperArrowtips: 0, HeadlessArrows: 1000 } });
  st.skills.Fletching = { level: 10, xp: 0 };
  d = planner.decide(st, goals, PLANS, UI);
  assert.equal(d.action.playbook, 'smithing');
  assert.equal(d.action.item, 'CopperArrowtips');
  assert.equal(d.mode, 'idle_action');

  // Cooking: the old raw_perch seed is gone; the selected MoonlightMinnow
  // recipe decides that RawMoonlightMinnow is the material to fish/cook with.
  st = baseState({ bank: { MoonlightMinnow: 0, RawMoonlightMinnow: 0 } });
  st.skills.Cooking = { level: 43, xp: 0 };
  goals = levelGoals({ type: 'playbook', playbook: 'mining', item: 'Topaz' }, 'Cooking', 99);
  d = planner.decide(st, goals, PLANS, UI);
  assert.equal(d.action.playbook, 'fishing');
  assert.equal(d.action.item, 'RawMoonlightMinnow');
  const raw = d.supplies.find(r => r.id === 'raw_moonlight_minnow');
  assert.ok(raw, 'Cooking must derive RawMoonlightMinnow from the official MoonlightMinnow recipe');

  st.bank.RawMoonlightMinnow = 100;
  d = planner.decide(st, goals, PLANS, UI);
  assert.equal(d.action.playbook, 'cooking');
  assert.equal(d.action.item, 'MoonlightMinnow');

  // Smithing: CopperBar's official input (CopperOre) is derived and bound to
  // the calibrated mining producer.
  st = baseState({ bank: { CopperBar: 1000, CopperOre: 0 } });
  st.skills.Smithing = { level: 30, xp: 0 };
  goals = levelGoals({ type: 'playbook', playbook: 'mining', item: 'Topaz' }, 'Smithing', 99);
  d = planner.decide(st, goals, PLANS, UI);
  assert.equal(d.action.playbook, 'mining');
  assert.equal(d.action.item, 'IronOre');

  // Herblore has no official action_ms, but its calibrated action is still
  // selected from the official level table and the inputs come from its recipe.
  st = baseState();
  st.skills.Herblore = { level: 2, xp: 0 };
  goals = levelGoals({ type: 'playbook', playbook: 'mining', item: 'Topaz' }, 'Herblore', 99);
  d = planner.decide(st, goals, PLANS, UI);
  const herbInputs = d.supplies.filter(r => r.derived).map(r => r.id);
  assert.ok(herbInputs.includes('empty_vial') && herbInputs.includes('penril_herb') &&
    herbInputs.includes('clay'), JSON.stringify(herbInputs));

  // If a skilling plan has no calibrated action unlocked at the current level,
  // block explicitly instead of letting the driver throw every tick.
  st = baseState();
  st.skills.Beastcrafting = { level: 1, xp: 0 };
  goals = levelGoals({ type: 'playbook', playbook: 'mining', item: 'Topaz' }, 'Beastcrafting', 99);
  d = planner.decide(st, goals, PLANS, UI);
  assert.equal(d.mode, 'blocked');
  assert.equal(d.blocked.kind, 'train_unavailable');
  st.skills.Beastcrafting = { level: 10, xp: 0 };
  const beast = skillPlaybooks.selectTrainAction(UI.playbooks.beastcrafting, st);
  assert.ok(beast && beast.key === 'RabbitFootNecklace',
    'Beastcrafting must select its calibrated recipe from official timing/level data');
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
    [{ entity: 'Combat', action: 'Giant Chicken', quiver: 300 }, { Feathers: 10 }, 'busy_ok', null],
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
      assert.ok(d.message.includes('正在补齐 Feathers'), d.message);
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
  // No weapon at all: ensure the archer Loadout first (dynamic UI template).
  const st = baseState({ bank: { NormalBow: 0, OakBow: 0, NormalLog: 0 }, quiver: 300 });
  for (const g of Object.values(st.equipment)) delete g.Weapon;
  delete st.equipment_counts.Equipment.Weapon;
  let d = decide(st);
  assert.ok(d.mode === 'idle_action' && d.action.playbook === 'loadout:射手',
    JSON.stringify({ mode: d.mode, action: d.action, message: d.message }));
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
  assert.ok(d.mode === 'idle_action' && legacyAction(d.action) === 'flee_combat', JSON.stringify(d));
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
  assert.ok(d.mode === 'idle_action' && legacyAction(d.action) === 'flee_combat', JSON.stringify(d));
  assert.equal(legacyAction(d.action.then), 'train_Ranged_auto');
  // Save uses the display name with spaces; normalized match must avoid loops.
  st.active = { entity: 'Combat', action: 'Jack O Lantern' };
  d = planner.decide(st, GOALS, PLANS, UI, pref);
  assert.equal(d.mode, 'busy_ok');
  st.active = { entity: 'Combat', action: 'JackOLantern' };
  d = planner.decide(st, GOALS, PLANS, UI, pref);
  assert.equal(d.mode, 'busy_ok');
}

function test_combat_playbook_uses_ocr_localized_area_and_monster() {
  const driver = require(path.join(ROOT, 'scripts', 'game_data_driver'));
  const best = {
    area_id: 'CorruptedFarmlands', area_name: 'Corrupted Farmlands',
    monster_id: 'GiantChicken', monster_name: 'Giant Chicken',
    combat_level: 7, xp_per_hour: 4068, area_index: 1,
    area_category: 'Combat Areas',
  };
  let pb = driver.buildTrainPlaybook(best, UI.playbooks.magic, UI.combat_selector, 'Crush');
  assert.ok(pb.steps.some(s => s.op === 'click' && s.xy[0] === 1160 && s.xy[1] === 995),
    'combat playbook must open the area selector');
  let tab = pb.steps.find(s => s.op === 'ocr_click_any');
  assert.ok(tab, 'category tab must be located by its visible label, not a fixed x');
  assert.deepEqual(tab.texts, ['战斗区域']);
  assert.equal(tab.contains, true, 'tab OCR must tolerate decorative prefixes');
  assert.deepEqual(tab.region, [600, 90, 900, 100]);
  let searches = pb.steps.filter(s => s.op === 'ocr_scroll_click');
  assert.equal(searches.length, 2, 'area and monster must both be selected by OCR');
  assert.ok(pb.steps.slice(0, pb.steps.indexOf(searches[0]))
    .filter(s => s.op === 'wheel' && s.notches > 0).length >= 3,
  'the modal remembers its scroll offset; a single wheel event is not enough to reach the top');
  assert.deepEqual(searches[0].texts, ['腐化农田']);
  assert.equal(searches[0].prefix, true,
    'area OCR lines can have an icon prefix, so match their leading label exactly after stripping it');
  assert.deepEqual(searches[1].texts, ['巨型鸡']);
  assert.equal(searches[1].prefix, true, 'monster title OCR also contains level/HP suffixes');
  assert.equal(searches[1].click_x, 1701, 'fight button keeps its calibrated column');
  assert.ok(!pb.steps.some(s => s.op === 'click' && Array.isArray(s.xy) &&
    s.xy[0] === 480 && s.xy[1] === 415),
    'the old fixed area row coordinate must not be used');
  assert.equal(pb.source.stance, 'Crush', 'source must expose the actual simulated stance');

  pb = driver.buildTrainPlaybook({
    area_id: 'StingingNest', area_name: 'Stinging Nest',
    monster_id: 'Bee', monster_name: 'Bee',
    combat_level: 23, xp_per_hour: 8737, area_index: 0,
    area_category: 'Slayer Zones',
  }, UI.playbooks.magic, UI.combat_selector, 'Crush');
  tab = pb.steps.find(s => s.op === 'ocr_click_any');
  assert.deepEqual(tab.texts, ['屠杀区域'],
    'Slayer Zone targets must use their own category tab instead of being excluded');
  searches = pb.steps.filter(s => s.op === 'ocr_scroll_click');
  assert.deepEqual(searches[0].texts, ['刺痛之巢']);
  assert.deepEqual(searches[1].texts, ['蜜蜂']);
}

async function test_combat_ui_localization_covers_all_evaluated_cards() {
  const manifest = JSON.parse(fs.readFileSync(
    path.join(ROOT, 'scripts', 'game_data', 'manifest.json'), 'utf8'));
  const src = fs.readFileSync(
    path.join(ROOT, 'scripts', 'game_data', manifest.combat_module), 'utf8');
  const blocks = [...src.matchAll(/JSON\.parse\(`(\[.*?\])`\)/gs)].map(m => JSON.parse(m[1]));
  const areas = blocks.find(b => b.length && b[0].enemies !== undefined);
  const monsters = blocks.find(b => b.length && b[0].combatLevel !== undefined);
  const byId = new Map(monsters.map(m => [m.id, m]));
  const labels = JSON.parse(fs.readFileSync(
    path.join(ROOT, 'data', 'combat_ui_zh.json'), 'utf8'));
  assert.ok(labels.categories && labels.areas && labels.monsters && labels.stances);
  const mod = await import(pathToFileURL(
    path.join(ROOT, 'scripts', 'game_data', manifest.combat_module)).href);
  for (const stance of mod.a) {
    assert.ok(labels.stances[stance.id],
      `missing Chinese UI label for official stance ${stance.id}`);
  }
  let checked = 0;
  for (const area of areas.filter(a => a.type === 'CombatArea' && (a.enemies || []).length)) {
    assert.ok(labels.categories[area.category],
      `missing Chinese tab label for category ${area.category}`);
    assert.ok(labels.areas[area.id], `missing Chinese area label for ${area.id}`);
    for (const enemy of area.enemies) {
      const monster = byId.get(enemy.enemy);
      if (!monster) continue;
      assert.ok(labels.monsters[monster.id],
        `missing Chinese monster label for ${monster.id}`);
      checked += 1;
    }
  }
  assert.ok(checked >= 36, `expected all official combat cards, checked ${checked}`);
}

function test_strength_recommendation_compares_all_areas() {
  const recommend = require(path.join(ROOT, 'scripts', 'recommend_monster'));
  const oldRecommend = recommend.recommend;
  const ui = JSON.parse(JSON.stringify(UI));
  const seen = [];
  const best = {
    monster_id: 'Treant', monster_name: 'Treant', combat_level: 36, max_hp: 250,
    area_id: 'MistyThicket', area_name: 'Misty Thicket',
    area_category: 'Combat Areas', area_index: 0,
    xp_per_hour: 9885, kill_time_s: 65.47, enemy_dps: 6.86, food_per_hour: 220.68,
    ammo_per_hour: 0, can_idle: true, idle_verdict: 'safe',
  };
  let stance = 'Crush';
  let weaponStances = ['Slash', 'Block', 'Crush'];
  recommend.recommend = (target, state, verbose, options) => {
    seen.push({ target, options });
    return {
      source: 'https://melvor2.com/zh/', build: 'test-build', target,
      stance, weapon_stances: weaponStances.slice(),
      best, ranking: [best], unsafe: [], evaluated: 36,
    };
  };
  try {
    const st = baseState();
    st.equipment.Equipment.Weapon = 'Steel2HSword';
    const pb = skillPlaybooks.resolve(ui, 'strength', { intent: 'train' }, st);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].target, 'Strength');
    assert.deepEqual(seen[0].options, {},
      'no area_ids/category whitelist may exclude the real optimum');
    assert.equal(pb.source.monster_id, 'Treant');
    assert.equal(pb.source.area_category, 'Combat Areas');
    assert.equal(pb.source.stance, 'Crush');
    assert.ok(pb.label.includes('Misty Thicket → Treant'), pb.label);
    let stanceStep = pb.steps.find(s => s.op === 'ocr_click');
    assert.ok(stanceStep, 'a dynamic stance step must be generated');
    assert.equal(stanceStep.text, '打击',
      'the driver must click the stance the solver actually returned (Crush)');
    assert.deepEqual(stanceStep.region, UI.combat_stance.region);
    assert.equal(pb.steps.filter(s => s.op === 'ocr_click_any').length, 1,
      'only the category tab may use a candidate list; the stance uses the solver-selected label');
    assert.ok(pb.label.includes('动态姿态：打击（Crush）'), pb.label);
    const searches = pb.steps.filter(s => s.op === 'ocr_scroll_click');
    assert.deepEqual(searches[0].texts, ['迷雾丛林']);
    assert.deepEqual(searches[1].texts, ['树人']);
    assert.equal(searches[1].click_x, 1701);
    assert.ok(!pb.steps.some(s => s.op === 'click' && Array.isArray(s.xy) &&
      s.xy[0] === 480 && s.xy[1] === 501),
      'Misty Thicket must not be clicked at the old index-derived row');

    // A short sword cannot use Crush. The same target must follow the newly
    // computed Slash stance instead of a stored "Crush first" policy.
    stance = 'Slash';
    weaponStances = ['Stab', 'Slash', 'Block'];
    st.equipment.Equipment.Weapon = 'SteelSword';
    const shortSword = skillPlaybooks.resolve(ui, 'strength', { intent: 'train' }, st);
    stanceStep = shortSword.steps.find(s => s.op === 'ocr_click');
    assert.ok(stanceStep, 'short sword Strength training must also use a stance step');
    assert.equal(stanceStep.text, '劈砍', 'Slash is the solver-selected stance for this weapon');
    assert.equal(shortSword.source.stance, 'Slash');
    assert.ok(shortSword.label.includes('动态姿态：劈砍（Slash）'), shortSword.label);
  } finally {
    recommend.recommend = oldRecommend;
  }
}

function test_strength_recommendation_is_written_for_preferred_monster_switch() {
  const driver = require(path.join(ROOT, 'scripts', 'game_data_driver'));
  const recommend = require(path.join(ROOT, 'scripts', 'recommend_monster'));
  const runner = require(path.join(ROOT, 'scripts', 'runner'));
  const oldRecommend = recommend.recommend;
  const oldState = runner.STATE;
  const ui = JSON.parse(JSON.stringify(UI));
  const tmp = mkTmp('_strength_recommend_');
  const seen = [];
  recommend.recommend = (target, state, verbose, options) => {
    seen.push({ target, options });
    return {
      source: 'https://melvor2.com/zh/', build: 'test-build', target,
      stance: 'Crush', weapon_stances: ['Slash', 'Block', 'Crush'], evaluated: 36,
      best: {
        monster_id: 'Bee', monster_name: 'Bee', area_id: 'StingingNest',
        area_name: 'Stinging Nest', area_category: 'Slayer Zones', xp_per_hour: 8737,
      },
      ranking: [],
    };
  };
  try {
    const result = driver.injectDynamicTrain(ui, baseState(), 'Strength', tmp);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].target, 'Strength');
    assert.deepEqual(seen[0].options, {});
    assert.equal(ui.combatRecommendations.Strength.best.monster_id, 'Bee');
    assert.equal(ui.rangedRecommendation, null);
    const rec = JSON.parse(fs.readFileSync(path.join(tmp, 'recommendation.json'), 'utf8'));
    assert.equal(rec.target, 'Strength');
    assert.equal(rec.best.monster_id, 'Bee');
    assert.equal(rec.stance, 'Crush');
    assert.deepEqual(rec.weapon_stances, ['Slash', 'Block', 'Crush']);
    assert.equal(result[1].target, 'Strength');
    runner.STATE = tmp;
    const preferred = runner.preferredMonster('Strength');
    assert.equal(preferred.monster_id, 'Bee',
      'a Strength tick must actually see its own recommendation for preferred-monster switching');
    assert.equal(runner.preferredMonster('Ranged'), null,
      'a Strength recommendation must not be reused as a Ranged recommendation');
  } finally {
    recommend.recommend = oldRecommend;
    runner.STATE = oldState;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function test_dynamic_stance_execution_uses_solver_result_and_localization() {
  const ui = structuredClone(UI);
  const best = {
    area_id: 'StingingNest', area_name: 'Stinging Nest', area_category: 'Slayer Zones',
    area_index: 0, monster_id: 'Bee', monster_name: 'Bee', combat_level: 23,
    xp_per_hour: 8737, kill_time_s: 20, enemy_dps: 7.3, can_idle: true,
    idle_verdict: 'safe',
  };
  const fakeOut = (target, stance, weaponStances) => ({
    target, stance, weapon_stances: weaponStances,
    best, ranking: [best], unsafe: [], evaluated: 1,
  });
  const st = baseState();
  // Bow: two official stances; the solver has already chosen Accurate.
  ui.combatRecommendations = {
    Ranged: fakeOut('Ranged', 'Accurate', ['Accurate', 'LongRange']),
  };
  let pb = skillPlaybooks.resolve(ui, 'ranged', { intent: 'train' }, st);
  let stanceStep = pb.steps.find(s => s.op === 'ocr_click');
  assert.ok(stanceStep, 'Ranged must click the computed stance label');
  assert.equal(stanceStep.text, '精准');
  assert.ok(pb.label.includes('动态姿态：精准（Accurate）'), pb.label);
  assert.equal(pb.steps.filter(s => s.op === 'ocr_click_any').length, 1,
    'only the category tab may use a candidate list; no preferred stance labels remain');

  // Wand: Offensive is the solver's best Magic stance, displayed as 赋能.
  st.equipment.Equipment.Weapon = 'WaterWand';
  ui.combatRecommendations = {
    Magic: fakeOut('Magic', 'Offensive', ['Offensive', 'Defensive']),
  };
  pb = skillPlaybooks.resolve(ui, 'magic', { intent: 'train' }, st);
  stanceStep = pb.steps.find(s => s.op === 'ocr_click');
  assert.ok(stanceStep, 'a multi-stance wand must select its computed magic stance');
  assert.equal(stanceStep.text, '赋能');
  assert.deepEqual(stanceStep.region, UI.combat_stance.region);

  // Staff: the weapon has only Offensive, so there is no choice to click.
  st.equipment.Equipment.Weapon = 'WaterStaff';
  ui.combatRecommendations = {
    Magic: fakeOut('Magic', 'Offensive', ['Offensive']),
  };
  pb = skillPlaybooks.resolve(ui, 'magic', { intent: 'train' }, st);
  assert.ok(!pb.steps.some(s => s.op === 'ocr_click'),
    'a single-stance weapon must not attempt to click a non-existent choice');
  assert.ok(!pb.label.includes('动态姿态'), pb.label);

  // A solver result without a UI localization fails closed, never guesses.
  const bad = structuredClone(ui);
  bad.combatRecommendations = {
    Magic: fakeOut('Magic', 'Imaginary', ['Offensive', 'Defensive']),
  };
  assert.throws(() => skillPlaybooks.resolve(bad, 'magic', { intent: 'train' }, st),
    /无法把动态计算的姿态 Imaginary 映射为 UI 标签/);

  const noCalibration = structuredClone(ui);
  noCalibration.combatRecommendations = {
    Magic: fakeOut('Magic', 'Offensive', ['Offensive', 'Defensive']),
  };
  delete noCalibration.combat_stance;
  assert.throws(() => skillPlaybooks.resolve(noCalibration, 'magic', { intent: 'train' }, st),
    /combat_stance 缺少校准区域/);

  // Guard against reintroducing a stance policy into configuration.
  for (const [name, meta] of Object.entries(UI.playbooks)) {
    for (const key of Object.keys(meta)) {
      assert.ok(!/^train_stance_(texts|xy|region|scale|label)$/.test(key),
        `${name}.${key} must not store a fixed stance policy`);
    }
  }
  assert.deepEqual(Object.keys(UI.combat_stance).sort(), ['_comment', 'region', 'scale'],
    'combat_stance may contain UI calibration only, not preferred labels or coordinates');
}

async function test_recommendation_stance_respects_weapon_type() {
  const { pathToFileURL } = require('node:url');
  const cm = await import(pathToFileURL(path.join(ROOT, 'scripts', 'choose_monster.mjs')).href);
  const stances = [
    { id: 'Stab', experience: [{ skill: 'Attack', perDamage: 0.4 }] },
    { id: 'Slash', experience: [{ skill: 'Attack', perDamage: 0.12 },
      { skill: 'Strength', perDamage: 0.28 }] },
    { id: 'Crush', experience: [{ skill: 'Strength', perDamage: 0.4 }] },
    { id: 'Block', experience: [{ skill: 'Defence', perDamage: 0.4 }] },
    { id: 'Accurate', experience: [{ skill: 'Ranged', perDamage: 0.4 }] },
    { id: 'LongRange', experience: [{ skill: 'Ranged', perDamage: 0.25 },
      { skill: 'Defence', perDamage: 0.25 }] },
  ];
  const sword2h = { id: 'Sword2H', stances: ['Slash', 'Block', 'Crush'] };
  const sword = { id: 'Sword', stances: ['Stab', 'Slash', 'Block'] };
  const bow = { id: 'Bow', stances: ['Accurate', 'LongRange'] };
  assert.equal(cm.pickStance('Strength', stances, sword2h), 'Crush',
    '2H sword Strength training must use Crush, not the lower-XP Slash');
  assert.equal(cm.pickStance('Strength', stances, sword), 'Slash',
    'a weapon without Crush must fall back to its best supported Strength stance');
  assert.equal(cm.pickStance('Attack', stances, sword2h), 'Slash',
    '2H sword cannot use Stab; the simulator must not invent that stance');
  assert.equal(cm.pickStance('Attack', stances, sword), 'Stab');
  assert.equal(cm.pickStance('Defence', stances, bow), 'LongRange');
  assert.throws(() => cm.pickStance('Strength', stances, bow),
    /has no stance granting Strength XP/);
}

async function test_combat_simulator_applies_enemy_armour() {
  const { pathToFileURL } = require('node:url');
  const cm = await import(pathToFileURL(path.join(ROOT, 'scripts', 'choose_monster.mjs')).href);
  const input = {
    target: 'Strength',
    levels: {
      Woodcutting: 64, Attack: 37, Strength: 23, Defence: 39, Hitpoints: 40,
      Slayer: 29, Agility: 41, Astrology: 63, Prayer: 31,
    },
    equipment: {
      Weapon: 'Steel2HSword', Offhand: 'Steel2HSword', Helmet: 'SteelHelmet',
      Torso: 'IronPlatebody', Legs: 'SteelPlatelegs', Boots: 'SteelBoots',
      Gloves: 'SteelGloves', Cape: 'HobgolbinChiefCape', Amulet: 'AmuletOfMelee',
      RingSlot1: 'SilverTopazRing',
    },
    bank: { MoonlightMinnow: 400 },
    food: 'MoonlightMinnow',
    known_monsters: [],
  };
  // No area filter: all unlocked CombatArea cards, including Slayer Zones.
  const all = cm.evaluateMonsters(input);
  assert.equal(all.stance, 'Crush', 'the optimizer must use a stance this weapon can select');
  assert.equal(all.best.monster_id, 'Bee',
    'after applying enemy Armour, the current best Strength target is Bee');
  assert.equal(all.best.area_category, 'Slayer Zones',
    'Slayer Zones must participate instead of the old two-area whitelist');
  assert.ok(all.best.xp_per_hour > 8000, `unexpected Bee XP/h: ${all.best.xp_per_hour}`);
  assert.deepEqual(all.weapon_stances, ['Slash', 'Block', 'Crush'],
    'the solver must expose the current weapon\'s available stances');

  // The stance part of the same solver is weapon-dependent, not a stored list.
  const shortSword = cm.evaluateMonsters({
    ...input,
    equipment: { ...input.equipment, Weapon: 'SteelSword', Offhand: undefined },
  });
  assert.equal(shortSword.stance, 'Slash',
    'when Crush is unavailable, Strength must fall back to the solver\'s next best supported stance');
  assert.deepEqual(shortSword.weapon_stances, ['Stab', 'Slash', 'Block']);
  const wand = cm.evaluateMonsters({
    ...input,
    target: 'Magic',
    levels: { ...input.levels, Magic: 31 },
    equipment: { Weapon: 'WaterWand' },
  });
  assert.equal(wand.stance, 'Offensive',
    'WaterWand Magic should dynamically choose Offensive rather than a stored magic preference');
  assert.deepEqual(wand.weapon_stances, ['Offensive', 'Defensive']);

  // Isolate the upstream Armour bug: unpatched, Treant would outrank Hobgolbin
  // by a wide margin; with the live-game subtraction it is much worse.
  const early = cm.evaluateMonsters({
    ...input, area_ids: ['MistyThicket', 'GolbinForest'],
  });
  const treant = early.ranking.find(r => r.monster_id === 'Treant');
  const hob = early.ranking.find(r => r.monster_id === 'Hobgolbin');
  assert.ok(treant && hob, 'both test candidates must be in the ranking');
  assert.equal(early.best.monster_id, 'Hobgolbin');
  assert.ok(treant.xp_per_hour < 3000,
    `Treant has 55 Armour and must not be credited with unpatched XP/h: ${treant.xp_per_hour}`);
  assert.ok(hob.xp_per_hour > treant.xp_per_hour * 2,
    'zero-Armour Hobgolbin must clearly beat armoured Treant');
}

function test_magic_food_supply_and_combat_safety() {
  const goals = {
    target: 'Magic', target_level: 40, start_level: 12, start_xp: 1600.64,
    fallback: { type: 'playbook', playbook: 'mining', item: 'Topaz' },
  };
  const st = baseState({
    bank: {
      Mackerel: 0, RawMackerel: 77, Perch: 0, RawPerch: 0, Beef: 0, RawBeef: 0,
      WaterRune: 150, RuneEssence: 1000,
    },
  });
  st.skills.Magic = { level: 12, xp: 1601 };
  st.equipment.Equipment.Weapon = 'WaterWand';
  st.food = { default: 'Mackerel', loadouts: {}, skills: {} };

  let d = planner.decide(st, goals, PLANS, UI);
  assert.equal(d.mode, 'idle_action');
  assert.equal(d.action.playbook, 'cooking', 'Magic must cook its selected food when raw stock exists');
  assert.equal(d.action.item, 'Mackerel');
  assert.equal(d.supplies[0].kind, 'food');
  assert.equal(d.supplies[0].need, 150);

  st.bank.RawMackerel = 0;
  d = planner.decide(st, goals, PLANS, UI);
  assert.equal(d.mode, 'idle_action');
  assert.equal(d.action.playbook, 'fishing', 'Magic must fish for its selected food when out of raw stock');
  assert.equal(d.action.item, 'RawMackerel');

  st.bank.RawMackerel = 77;
  st.bank.Mackerel = 10;
  st.active = { entity: 'Combat', action: 'Giant Chicken' };
  d = planner.decide(st, goals, PLANS, UI);
  assert.equal(d.mode, 'idle_action');
  assert.equal(d.action.playbook, 'magic');
  assert.equal(d.action.intent, 'stop', 'combat must leave before food is exhausted');
  assert.ok(d.action.why.includes('安全线 20'), d.action.why);
  assert.equal(d.action.then && d.action.then.playbook, 'cooking');

  st.bank.Mackerel = 30;
  d = planner.decide(st, goals, PLANS, UI);
  assert.equal(d.mode, 'busy_ok', 'above the safety floor Magic keeps training');
}

function test_magic_rune_supply_chain_and_safety() {
  const goals = {
    target: 'Magic', target_level: 40, start_level: 12, start_xp: 1600.64,
    fallback: { type: 'playbook', playbook: 'mining', item: 'Topaz' },
  };
  const makeState = () => {
    const st = baseState({
      bank: {
        Mackerel: 200, RawMackerel: 100, WaterRune: 50, RuneEssence: 1000,
      },
    });
    st.skills.Magic = { level: 12, xp: 1601 };
    st.equipment.Equipment.Weapon = 'WaterWand';
    st.food = { default: 'Mackerel', loadouts: {}, skills: {} };
    return st;
  };

  let st = makeState();
  let d = planner.decide(st, goals, PLANS, UI);
  assert.equal(d.mode, 'idle_action');
  assert.equal(d.action.playbook, 'runecrafting');
  assert.equal(d.action.item, 'WaterRune');
  assert.deepEqual(d.supplies.find(s => s.id === 'water_rune').needs, ['rune_essence']);

  st.bank.RuneEssence = 0;
  d = planner.decide(st, goals, PLANS, UI);
  assert.equal(d.mode, 'idle_action');
  assert.equal(d.action.playbook, 'mining', 'missing essence must mine RuneEssence first');
  assert.equal(d.action.item, 'RuneEssence');

  st = makeState();
  st.active = { entity: 'Combat', action: 'Giant Chicken' };
  d = planner.decide(st, goals, PLANS, UI);
  assert.equal(d.mode, 'idle_action');
  assert.equal(d.action.playbook, 'magic');
  assert.equal(d.action.intent, 'stop', 'combat must leave before runes run out');
  assert.equal(d.action.rule, 'water_rune');

  st.bank.WaterRune = 150;
  d = planner.decide(st, goals, PLANS, UI);
  assert.equal(d.mode, 'busy_ok', 'above the rune safety floor Magic keeps training');
  assert.deepEqual(UI.playbooks.runecrafting.actions.WaterRune.steps[2].xy, [946, 232]);
  assert.equal(UI.playbooks.fishing.actions.MoonlitStream.item, 'RawMoonlightMinnow');
  assert.equal(UI.playbooks.mining.actions.RuneEssence.item, 'RuneEssence');
}

function test_all_hp_consuming_skills_have_food_safety() {
  const required = [
    'Attack', 'Strength', 'Defence', 'Hitpoints', 'Ranged', 'Magic', 'Prayer', 'Slayer',
    'Thieving', 'Agility',
  ];
  for (const skill of required) {
    const rule = (PLANS.skills[skill].supplies || []).find(r => r.kind === 'food');
    assert.ok(rule, `${skill} must have a food supply rule`);
    assert.ok(rule.min > 0 && rule.combat_min > 0,
      `${skill} food rule must define refill and low-food safety thresholds`);
  }

  // Non-combat skills that damage HP must also stop their own training before
  // food runs out, not only combat skills with entity=Combat.
  const thieving = baseState({
    bank: { MoonlightMinnow: 10, RawMoonlightMinnow: 200 },
  });
  thieving.active = { entity: 'Thieving', action: 'Farmer' };
  thieving.skills.Thieving = { level: 56, xp: 0 };
  thieving.food = { default: 'Mackerel', loadouts: {}, skills: { Thieving: 'MoonlightMinnow' } };
  let d = planner.decide(thieving, {
    target: 'Thieving', target_level: 60, start_level: 56, start_xp: 0,
    fallback: { type: 'playbook', playbook: 'cutting', item: 'MapleLog' },
  }, PLANS, UI);
  assert.equal(d.mode, 'idle_action');
  assert.equal(d.action.playbook, 'thieving');
  assert.equal(d.action.intent, 'stop');
  assert.ok(d.action.why.includes('生存门槛') || d.action.why.includes('安全线'), d.action.why);

  const agility = baseState({ bank: { Perch: 10, RawPerch: 200 } });
  agility.active = { entity: 'Agility', action: 'Jump 1' };
  agility.skills.Agility = { level: 1, xp: 0 };
  agility.food = { default: 'Mackerel', loadouts: {}, skills: { Agility: 'Perch' } };
  d = planner.decide(agility, {
    target: 'Agility', target_level: 40, start_level: 1, start_xp: 0,
    fallback: { type: 'playbook', playbook: 'mining', item: 'Topaz' },
  }, PLANS, UI);
  assert.equal(d.mode, 'idle_action');
  assert.equal(d.action.playbook, 'agility');
  assert.equal(d.action.intent, 'stop');
  assert.ok(d.action.why.includes('安全线 20'), d.action.why);

  const attack = baseState({ bank: { Mackerel: 10, RawMackerel: 100 } });
  attack.active = { entity: 'Combat', action: 'Giant Chicken' };
  attack.equipment.Equipment.Weapon = 'Steel2HSword';
  attack.skills.Attack = { level: 37, xp: 0 };
  attack.food = { default: 'Mackerel', loadouts: {}, skills: {} };
  d = planner.decide(attack, {
    target: 'Attack', target_level: 40, start_level: 37, start_xp: 0,
    fallback: { type: 'playbook', playbook: 'mining', item: 'Topaz' },
  }, PLANS, UI);
  assert.equal(d.mode, 'idle_action');
  assert.equal(d.action.playbook, 'attack');
  assert.equal(d.action.intent, 'stop');
  assert.ok(d.action.why.includes('安全线 20'), d.action.why);
}

function test_food_policy_selects_best_and_switches_slot() {
  const foodPolicy = require(path.join(ROOT, 'scripts', 'food_policy'));
  const runner = require(path.join(ROOT, 'scripts', 'runner'));
  const recipes = recipeData.loadRecipes();
  const makeState = (cooking, fishing) => {
    const st = baseState({
      bank: {
        MoonlightMinnow: 557, RawMoonlightMinnow: 3449,
        Perch: 160, RawPerch: 1295, Mackerel: 150, RawMackerel: 100,
        Beef: 101, RawBeef: 830,
      },
    });
    st.skills.Cooking = { level: cooking, xp: 0 };
    st.skills.Fishing = { level: fishing, xp: 0 };
    st.skills.Agility = { level: 41, xp: 0 };
    st.food = { default: 'Mackerel', loadouts: {}, skills: {} };
    return st;
  };
  const goals = {
    target: 'Agility', target_level: 50, start_level: 41, start_xp: 0,
    fallback: { type: 'playbook', playbook: 'mining', item: 'Topaz' },
  };

  let st = makeState(43, 62);
  let pick = foodPolicy.bestFood(st, UI, recipes);
  assert.equal(pick.best.id, 'MoonlightMinnow');
  assert.equal(pick.best.healing, 107);
  assert.deepEqual(pick.candidates.map(c => c.healing),
    [99, 82, 21, 107], 'candidates must come from official food/healing data');

  let d = planner.decide(st, goals, PLANS, UI);
  assert.equal(d.mode, 'idle_action');
  assert.equal(d.action.playbook, 'food_select');
  assert.equal(d.action.item, 'MoonlightMinnow');
  assert.equal(d.action.selector, 'Agility');
  assert.equal(d.action.search_text, '月光鲦鱼');
  const food = d.supplies.find(s => s.id === 'food');
  assert.equal(food.food, 'MoonlightMinnow');
  assert.equal(food.slot_food, 'Mackerel');
  assert.equal(food.auto_selected, true);
  assert.equal(food.healing, 107);

  const pb = skillPlaybooks.resolve(UI, 'food_select', d.action, st);
  assert.equal(pb.expect_food, 'MoonlightMinnow');
  assert.ok(pb.steps.some(s => s.op === 'type' && s.text === '月光鲦鱼'));
  const before = { food: { default: 'Mackerel', skills: { Agility: 'Perch' } } };
  const after = { food: { default: 'Mackerel', skills: { Agility: 'MoonlightMinnow' } } };
  assert.equal(runner.verify(pb, before, after)[0], true);
  assert.equal(runner.verify(pb, before, before)[0], false);

  st = makeState(43, 30);
  pick = foodPolicy.bestFood(st, UI, recipes);
  assert.equal(pick.best.id, 'Perch', 'Fishing Lv30 cannot fish MoonlitStream Lv35');
  st = makeState(34, 62);
  pick = foodPolicy.bestFood(st, UI, recipes);
  assert.equal(pick.best.id, 'Perch', 'Cooking Lv34 cannot cook MoonlightMinnow Lv35');

  st = makeState(43, 62);
  st.food.skills.Agility = 'MoonlightMinnow';
  d = planner.decide(st, goals, PLANS, UI);
  assert.equal(d.mode, 'idle_action');
  assert.equal(d.action.playbook, 'agility', 'matching best food slot allows training');

  st.food.skills.Agility = 'Perch';
  st.active = { entity: 'Agility', action: 'Jump 1' };
  d = planner.decide(st, goals, PLANS, UI);
  assert.equal(d.mode, 'idle_action');
  assert.equal(d.action.playbook, 'food_select',
    'training with a worse food slot must switch to the computed best food');
  for (const skill of ['Ranged', 'Magic', 'Thieving', 'Agility']) {
    const rule = (PLANS.skills[skill].supplies || []).find(r => r.kind === 'food');
    assert.equal(rule.selection, 'auto');
    assert.equal(rule.recipes, undefined, `${skill} food must not be a fixed recipe list`);
  }
}

function test_fishing_actions_explicitly_select_subspots() {
  for (const action of ['DockWaters', 'WindsweptShores', 'MoonlitStream']) {
    const steps = PBS.fishing.actions[action].steps;
    const clicks = steps.filter(s => s.op === 'click').map(s => s.xy.join(','));
    assert.ok(clicks.includes('1090,105'),
      `${action} must close the location selector before choosing a subspot`);
    assert.ok(clicks.includes('1510,357'),
      `${action} must open the subspot dropdown`);
    assert.equal(clicks.filter(x => x === '1513,728').length, 1,
      `${action} must start fishing after selecting the subspot`);
  }
}

function test_goal_chain_specs_and_progress() {
  const st = baseState();
  let [fb, err] = planner.buildFallback(['playbook:cutting:NormalLog'], st, PLANS, UI);
  assert.ok(err === null && fb.type === 'playbook' && fb.playbook === 'cutting' &&
    fb.item === 'NormalLog', JSON.stringify(fb));
  // a leveling requirement without a fallback task must be rejected
  [, err] = planner.buildFallback([], st, PLANS, UI);
  assert.ok(err, 'missing fallback must be rejected');
  // another leveling goal alone cannot terminate the chain
  [, err] = planner.buildFallback(['skill:Fletching:40'], st, PLANS, UI);
  assert.ok(err, 'skill fallback without terminal task must be rejected');
  // chain: another skill to a level, then a terminal task
  [fb, err] = planner.buildFallback(['skill:Fletching:40', 'playbook:cutting:NormalLog'], st, PLANS, UI);
  assert.ok(err === null && fb.type === 'skill' && fb.target === 'Fletching', JSON.stringify(fb));
  assert.ok(fb.fallback.type === 'playbook' && fb.fallback.playbook === 'cutting' &&
    fb.fallback.item === 'NormalLog');
  // supply maintenance fallback
  [fb, err] = planner.buildFallback(['supply:Ranged:arrows'], st, PLANS, UI);
  assert.ok(err === null && fb.type === 'supply' && fb.rule === 'arrows', JSON.stringify(fb));
  for (const bad of [['playbook:nope'], ['supply:Ranged:nope'],
    ['skill:Nope:40', 'playbook:cutting:NormalLog'],
    ['playbook:cutting:UnknownItem'],
    ['playbook:cutting:NormalLog', 'supply:Ranged:arrows']]) {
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
    type: 'playbook', playbook: 'cutting', item: 'NormalLog', label: '持续砍普通树',
  });
  const st = baseState();
  st.skills.Ranged = { level: 59, xp: 1.0 };
  let d = planner.decide(st, goals, PLANS, UI);
  assert.ok(d.mode === 'idle_action' && legacyAction(d.action) === 'train_Ranged_auto', JSON.stringify(d));
  assert.ok(d.goal.stage === 'skill' && d.goal.percent !== null, JSON.stringify(d.goal));

  st.skills.Ranged = { level: 60, xp: 2.0 };
  d = planner.decide(st, goals, PLANS, UI);
  assert.ok(d.mode === 'idle_action' && legacyAction(d.action) === 'cut_NormalLog', JSON.stringify(d));
  assert.ok(d.target === '' && d.goal.stage === 'playbook', JSON.stringify(d.goal));
  assert.equal(d.goal.completed[0].target, 'Ranged');

  st.active = { entity: 'Woodcutting', action: 'Normal Tree' };
  d = planner.decide(st, goals, PLANS, UI);
  assert.ok(d.mode === 'busy_ok' && d.message.includes('保底任务执行中'), JSON.stringify(d));
}

function test_target_level_stops_running_training() {
  const goals = levelGoals({ type: 'playbook', playbook: 'cutting', item: 'NormalLog' });
  const st = baseState();
  st.skills.Ranged = { level: 60, xp: 2.0 };
  st.active = { entity: 'Combat', action: 'Jack O Lantern' };
  let d = planner.decide(st, goals, PLANS, UI);
  assert.ok(d.mode === 'idle_action' && legacyAction(d.action) === 'flee_combat', JSON.stringify(d));
  assert.equal(legacyAction(d.pending), 'cut_NormalLog');
  st.active = { entity: '', action: '' };
  d = planner.decide(st, goals, PLANS, UI);
  assert.ok(d.mode === 'idle_action' && legacyAction(d.action) === 'cut_NormalLog', JSON.stringify(d));
}

function test_fallback_skill_chain() {
  const goals = levelGoals({
    type: 'skill', target: 'Fletching', target_level: 30,
    fallback: { type: 'playbook', playbook: 'cutting', item: 'NormalLog' },
  });
  const st = baseState();
  st.skills.Ranged = { level: 60, xp: 2.0 };
  st.skills.Fletching = { level: 10, xp: 0.0 };
  let d = planner.decide(st, goals, PLANS, UI);
  assert.ok(d.mode === 'idle_action' && legacyAction(d.action) === 'craft_CopperArrows', JSON.stringify(d));
  assert.ok(d.target === 'Fletching' && d.goal.is_fallback, JSON.stringify(d.goal));

  st.skills.Fletching = { level: 30, xp: 0.0 };
  d = planner.decide(st, goals, PLANS, UI);
  assert.ok(d.mode === 'idle_action' && legacyAction(d.action) === 'cut_NormalLog', JSON.stringify(d));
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
  assert.ok(d.mode === 'idle_action' && legacyAction(d.action) === 'craft_CopperArrows', JSON.stringify(d));
  st.active = { entity: 'Fletching', action: 'Copper Arrows' };
  d = planner.decide(st, goals, PLANS, UI);
  assert.ok(d.mode === 'busy_ok' && d.message.includes('正在补齐'), JSON.stringify(d));
  st.active = { entity: 'Fletching', action: 'Copper Arrows' };
  st.equipment_counts.Equipment.Ammo = 300;
  d = planner.decide(st, goals, PLANS, UI);
  assert.ok(d.mode === 'idle_action' && legacyAction(d.action) === 'stop_fletching', JSON.stringify(d));
}

function test_food_uses_skill_specific_slot() {
  const core = require(path.join(ROOT, 'scripts', 'core'));
  const buf = Buffer.from([
    'General',
    '\x04Food{\x00\x00\x00\x01\x10MelvorBase:Perch\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x02\x00\x00\x00\x13MelvorBase:Loadout1\x13MelvorBase:Mackerel\x13MelvorBase:Loadout2\x1aMelvorBase:MoonlightMinnow\x00\x00\x00',
    'MelvorBase:Agility\x00\x00\x00\x00\x04Food\x10MelvorBase:Perch\x00\x00\x00',
    'MelvorBase:Thieving\x00\x00\x00\x00\x04Food\x1aMelvorBase:MoonlightMinnow\x00\x00\x00',
  ].join(''), 'latin1');
  const parsed = core.readFood(buf);
  assert.equal(parsed.default, 'Perch');
  assert.deepEqual(parsed.loadouts, { Loadout1: 'Mackerel', Loadout2: 'MoonlightMinnow' });
  assert.deepEqual(parsed.skills, { Agility: 'Perch', Thieving: 'MoonlightMinnow' });
  assert.equal(core.selectedFood({ food: parsed }, 'Thieving'), 'MoonlightMinnow');
  assert.equal(core.selectedFood({ food: parsed }, 'Ranged'), 'Perch');

  const goals = {
    target: 'Thieving', target_level: 60, start_level: 42, start_xp: 46352.81,
    fallback: { type: 'playbook', playbook: 'cutting', item: 'MapleLog', label: '砍枫树' },
    interrupt_unrelated: false,
  };
  const toolbelt = {
    Thieving: { Helmet: 'Balaclava', Tool: 'Lockpick', Utility1: 'ThugChiefRing' },
  };
  const st = baseState({
    bank: { Perch: 0, RawPerch: 0, MoonlightMinnow: 599, RawMoonlightMinnow: 3449 },
  });
  st.skills.Thieving = { level: 42, xp: 46352.81 };
  st.toolbelts = toolbelt;
  st.food = {
    default: 'Perch', loadouts: {},
    skills: { Agility: 'Perch', Thieving: 'MoonlightMinnow' },
  };
  let d = planner.decide(st, goals, PLANS, UI);
  let food = d.supplies.find(s => s.id === 'food');
  assert.equal(food.food, 'MoonlightMinnow', 'Thieving must use its own food slot');
  assert.equal(food.have, 599);
  assert.equal(food.ok, true);
  assert.ok(d.mode === 'idle_action' && legacyAction(d.action) === 'train_Thieving_auto',
    JSON.stringify({ mode: d.mode, action: d.action, message: d.message }));

  // MoonlightMinnow must be replenishable when its own food slot drops below
  // the floor; raw stock is cooked using the calibrated cooking card.
  st.bank.MoonlightMinnow = 399;
  d = planner.decide(st, goals, PLANS, UI);
  food = d.supplies.find(s => s.id === 'food');
  assert.equal(food.food, 'MoonlightMinnow');
  assert.equal(food.ok, false);
  assert.equal(d.mode, 'idle_action');
  assert.equal(d.action.playbook, 'cooking');
  assert.equal(d.action.item, 'MoonlightMinnow');
  const moonlightSteps = UI.playbooks.cooking.actions.MoonlightMinnow.steps;
  assert.ok(moonlightSteps.some(s => s.op === 'click' &&
    s.xy[0] === 940 && s.xy[1] === 590),
    'MoonlightMinnow recipe card must remain calibrated');
  assert.ok(moonlightSteps.some(s => s.op === 'click' &&
    s.xy[0] === 269 && s.xy[1] === 194),
    'must reset the cooking UI to the 基础食物 category instead of assuming the last category');
}

function test_cooking_actions_reset_category_and_scroll_before_recipe() {
  const cooking = UI.playbooks.cooking;
  const actions = Object.entries(cooking.actions);
  assert.ok(actions.length >= 4, 'expected all calibrated cooking actions');
  for (const [id, entry] of actions) {
    const steps = entry.steps;
    const category = steps.findIndex(s => s.op === 'click' &&
      Array.isArray(s.xy) && s.xy[0] === 269 && s.xy[1] === 194);
    assert.ok(category > 0,
      `${id} must explicitly select the 基础食物 category after opening Cooking`);
    const scroll = steps.findIndex((s, i) => i > category && s.op === 'wheel' &&
      Array.isArray(s.xy) && s.xy[0] === 800 && s.xy[1] === 500 && s.notches === 20);
    assert.ok(scroll > category,
      `${id} must reset the recipe list to the top after switching category`);
    const start = steps.findIndex((s, i) => i > scroll && s.op === 'click' &&
      Array.isArray(s.xy) && s.xy[0] === 1315 && s.xy[1] === 983);
    assert.equal(start, steps.length - 1,
      `${id} must click the calibrated recipe card before the final 制作 click`);
    assert.ok(steps.slice(scroll + 1, start).some(s => s.op === 'click' && Array.isArray(s.xy)),
      `${id} must click its recipe after the category and scroll reset`);
  }
}

function test_loadout_dynamic_templates_and_auto_switch() {
  const uiOcr = require(path.join(ROOT, 'scripts', 'ui_ocr'));
  const weaponTypes = require(path.join(ROOT, 'scripts', 'weapon_types'));
  assert.equal(weaponTypes.isRangedWeapon('WillowBow'), true);
  assert.equal(weaponTypes.isRangedWeapon('WaterWand'), false);
  assert.equal(weaponTypes.isMagicWeapon('WaterWand'), true);
  assert.equal(weaponTypes.isMeleeWeapon('Steel2HSword'), true);
  for (const [name, kind] of [['射手', 'ranged'], ['战士', 'melee'], ['法师', 'magic']]) {
    const t = UI.loadouts && UI.loadouts[name];
    assert.ok(t, `${name} loadout template missing`);
    assert.equal(t.weapon_kind, kind);
    const ocr = t.steps.find(s => s.op === 'ocr_click');
    assert.ok(ocr, `${name} must find its dropdown row by text`);
    assert.equal(ocr.text, name);
    assert.ok(Array.isArray(ocr.region) && ocr.region.length === 4);
    assert.ok(Array.isArray(ocr.open_xy), `${name} must handle a closed dropdown dynamically`);
    assert.ok(!t.steps.some(s => s.op === 'click' && Array.isArray(s.xy) && s.xy[0] === 390),
      `${name} must not hardcode a dropdown row coordinate`);
  }
  const hit = uiOcr.findTextInLines([
    { text: '战 士', words: [{ x: 0, y: 0, w: 20, h: 10 }] },
    { text: '战 士', words: [{ x: 0, y: 100, w: 20, h: 10 }] },
  ], '战士');
  assert.ok(hit && hit.cy === 105,
    'OCR must match by name and choose the dropdown row below the header');
  const prefixed = uiOcr.findTextInLines([
    { text: '树 人 36 V 250 一', words: [{ x: 0, y: 0, w: 20, h: 10 }] },
  ], '树人', { prefix: true });
  assert.ok(prefixed && prefixed.cy === 5,
    'monster-card OCR merges level/HP into the title line, so prefix matching is required');
  assert.equal(uiOcr.findTextInLines([
    { text: '橡 树 人 46 360 一', words: [{ x: 0, y: 0, w: 20, h: 10 }] },
  ], '树人', { prefix: true }), null,
  'prefix match for Treant must not select Oak Treant');
  const iconPrefixedArea = uiOcr.findTextInLines([
    { text: '， 刺 痛 之 巢', words: [{ x: 0, y: 0, w: 20, h: 10 }] },
  ], '刺痛之巢', { prefix: true });
  assert.ok(iconPrefixedArea,
    'Slayer area cards can OCR with a leading icon/comma that must not block the name');
  const contained = uiOcr.findTextInLines([
    { text: '《 黑 暗 区 域', words: [{ x: 0, y: 0, w: 20, h: 10 }] },
  ], '黑暗区域', { contains: true });
  assert.ok(contained, 'category-tab OCR must tolerate icon prefixes');

  let pb = skillPlaybooks.resolve(UI, 'loadout:法师', {}, baseState());
  assert.equal(pb.expect_weapon_kind, 'magic');
  assert.equal(pb.expect_loadout, '法师');
  assert.ok(pb.steps.some(s => s.op === 'ocr_click' && s.text === '法师'));
  assert.ok(!pb.steps.some(s => s.op === 'click' && Array.isArray(s.xy) && s.xy[0] === 390));

  const goals = {
    target: 'Magic', target_level: 30, start_level: 10, start_xp: 1321.2,
    fallback: { type: 'playbook', playbook: 'mining', item: 'Topaz', label: '矿' },
    interrupt_unrelated: false,
  };
  const st = baseState();
  st.skills.Magic = { level: 10, xp: 1321.2 };
  st.bank.WaterRune = 500;
  st.bank.RuneEssence = 600;
  let d = planner.decide(st, goals, PLANS, UI);
  assert.ok(d.mode === 'idle_action' && d.action.playbook === 'loadout:法师',
    JSON.stringify({ mode: d.mode, action: d.action, message: d.message }));
  st.equipment.Equipment.Weapon = 'WaterWand';
  d = planner.decide(st, goals, PLANS, UI);
  assert.ok(d.mode === 'idle_action' && d.action.playbook === 'magic',
    JSON.stringify({ mode: d.mode, action: d.action, message: d.message }));
}

function test_verify_loadout_requires_weapon_kind() {
  const runner = require(path.join(ROOT, 'scripts', 'runner'));
  const pb = { expect_weapon_kind: 'magic', expect_loadout: '法师' };
  const before = {};
  let [ok, detail] = runner.verify(pb, before, {
    equipment: { Equipment: { Weapon: 'WaterWand' } },
  });
  assert.equal(ok, true);
  assert.ok(detail.includes('WaterWand'));
  [ok, detail] = runner.verify(pb, before, {
    equipment: { Equipment: { Weapon: 'WillowBow' } },
  });
  assert.equal(ok, false);
  assert.ok(detail.includes('配装切换未生效'));
  [ok] = runner.verify({ expect_weapon_kind: 'ranged' }, before, {
    equipment: { Equipment: { Weapon: 'WillowBow' } },
  });
  assert.equal(ok, true);
}

function test_thieving_plan_trains_and_falls_back_to_maple() {
  assert.equal(PLANS.skills.Thieving.train.action_id, undefined,
    'training target must not be pinned in plans.json');
  assert.equal(PLANS.skills.Thieving.train.train_exclude, undefined);
  for (const [id, action] of Object.entries(PBS.thieving.actions)) {
    assert.equal(action.train_exclude, undefined, `${id} must not be excluded by policy`);
    assert.ok(Array.isArray(action.observe && action.observe.region),
      `${id} needs a reviewed observation region for runtime sampling`);
  }
  assert.ok(PBS.thieving.actions.Farmer, 'Farmer action must be calibrated');
  assert.deepEqual(PBS.thieving.stop.buttons.Farmer, [494, 368]);
  assert.deepEqual(PBS.thieving.stop.buttons.Herbalist, [493, 592]);
  assert.deepEqual(PBS.thieving.stop.routes.Chef,
    [[45, 920], [340, 108], [863, 380], [494, 818]],
    'Chef stop route must navigate to Seashade Port before clicking its stop button');
  const goals = {
    target: 'Thieving', target_level: 60, start_level: 42, start_xp: 46352.81,
    fallback: { type: 'playbook', playbook: 'cutting', item: 'MapleLog', label: '砍枫树' },
    interrupt_unrelated: false,
  };
  const toolbelt = {
    Thieving: { Helmet: 'Balaclava', Tool: 'Lockpick', Utility1: 'ThugChiefRing' },
  };
  let st = baseState();
  st.skills.Thieving = { level: 42, xp: 46352.81 };
  st.toolbelts = toolbelt;
  let d = planner.decide(st, goals, PLANS, UI);
  assert.ok(d.mode === 'idle_action' && legacyAction(d.action) === 'train_Thieving_auto',
    JSON.stringify(d));
  assert.equal(d.action.action_id, null, 'planner must leave target selection to the driver');
  assert.equal(d.goal.target, 'Thieving');
  assert.equal(d.goal.target_level, 60);

  // Official target metrics + level 42 + toolbelt (40 flat Stealth, +3% XP,
  // -5% stun) make Herbalist the highest expected XP/h among calibrated UI
  // templates (Farmer ~12,204 vs Herbalist ~12,278 XP/h).
  let pb = skillPlaybooks.resolve(UI, 'thieving', { intent: 'train' }, st);
  assert.equal(pb.source.action, 'Herbalist');
  assert.equal(pb.source.stealth, 82, 'Stealth must come from level + toolbelt bonuses');
  assert.ok(pb.source.xp_per_hour > 12000, JSON.stringify(pb.source));

  st.active = { entity: 'Thieving', action: 'Herbalist' };
  d = planner.decide(st, goals, PLANS, UI);
  assert.ok(d.mode === 'busy_ok' && d.message.includes('正在训练目标技能'), JSON.stringify(d));

  // A different same-skill action is no longer optimal → stop, then let the
  // pending high-level train request resolve the new best action next tick.
  st.active = { entity: 'Thieving', action: 'Farmer' };
  d = planner.decide(st, goals, PLANS, UI);
  assert.ok(d.mode === 'idle_action' && legacyAction(d.action) === 'stop_thieving',
    JSON.stringify(d));
  assert.ok(d.action.why.includes('Herbalist'), d.action.why);
  assert.equal(d.pending.playbook, 'thieving');
  assert.equal(d.pending.action_id, null);

  // Same level/toolbelt, higher observed Stealth: Farmer's capped success can
  // overtake Herbalist. This proves the result is computed, not configured.
  st.active = { entity: 'Thieving', action: 'Herbalist' };
  st.thieving = { stealth: 150 };
  pb = skillPlaybooks.resolve(UI, 'thieving', { intent: 'train' }, st);
  assert.equal(pb.source.action, 'Farmer');
  d = planner.decide(st, goals, PLANS, UI);
  assert.ok(d.mode === 'idle_action' && legacyAction(d.action) === 'stop_thieving',
    JSON.stringify(d));
  assert.ok(d.action.why.includes('Farmer'), d.action.why);

  st.active = { entity: 'Thieving', action: 'Farmer' };
  d = planner.decide(st, goals, PLANS, UI);
  assert.ok(d.mode === 'busy_ok' && d.message.includes('正在训练目标技能'), JSON.stringify(d));
  delete st.thieving;

  // Level gate: Herbalist (38) is not eligible at 30, so the same selector
  // falls back to the only other calibrated, unlocked action.
  st.skills.Thieving = { level: 30, xp: 0 };
  st.active = { entity: '', action: '' };
  pb = skillPlaybooks.resolve(UI, 'thieving', { intent: 'train' }, st);
  assert.equal(pb.source.action, 'Farmer');

  // Low cooked food but raw food available → cook first (no hand-written raw in plans).
  st = baseState({ bank: { Perch: 0 } });
  st.skills.Thieving = { level: 42, xp: 46352.81 };
  st.toolbelts = toolbelt;
  d = planner.decide(st, goals, PLANS, UI);
  assert.ok(d.mode === 'idle_action' && legacyAction(d.action) === 'cook_Perch', JSON.stringify(d));

  // Target reached while still pickpocketing → stop first, then run the Maple fallback.
  st = baseState();
  st.skills.Thieving = { level: 60, xp: 2.0 };
  st.toolbelts = toolbelt;
  st.active = { entity: 'Thieving', action: 'Herbalist' };
  d = planner.decide(st, goals, PLANS, UI);
  assert.ok(d.mode === 'idle_action' && legacyAction(d.action) === 'stop_thieving', JSON.stringify(d));
  assert.equal(legacyAction(d.pending), 'cut_MapleLog');

  st.active = { entity: '', action: '' };
  d = planner.decide(st, goals, PLANS, UI);
  assert.ok(d.mode === 'idle_action' && legacyAction(d.action) === 'cut_MapleLog', JSON.stringify(d));
  assert.equal(d.goal.stage, 'playbook');

  st.active = { entity: 'Woodcutting', action: 'Maple Tree' };
  d = planner.decide(st, goals, PLANS, UI);
  assert.ok(d.mode === 'busy_ok' && d.message.includes('保底任务执行中'), JSON.stringify(d));
}

function test_legacy_goal_still_trains_without_level() {
  const st = baseState();
  st.skills.Ranged = { level: 60, xp: 2.0 };
  let d = planner.decide(st, GOALS, PLANS, UI);
  assert.ok(d.mode === 'idle_action' && legacyAction(d.action) === 'train_Ranged_auto', JSON.stringify(d));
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

async function test_headless_scheduler_start_and_run_disabled() {
  const scheduler = require(path.join(ROOT, 'scripts', 'scheduler'));
  assert.equal(scheduler.startDetached, undefined);
  const errors = [];
  const originalError = console.error;
  let startRc;
  let runRc;
  console.error = (...args) => { errors.push(args.map(String).join(' ')); };
  try {
    startRc = await scheduler.main(['start']);
    runRc = await scheduler.main(['run']);
  } finally {
    console.error = originalError;
  }
  assert.equal(startRc, 1);
  assert.equal(runRc, 1);
  assert.ok(errors.every(e => e.includes('node scripts/tui.js')), errors.join('\n'));
  const source = fs.readFileSync(path.join(ROOT, 'scripts', 'scheduler.js'), 'utf8');
  assert.ok(!/detached:\s*true/.test(source), 'scheduler must not spawn a detached daemon');
  assert.ok(!/function startDetached\s*\(/.test(source));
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

function test_skill_playbook_resolution_engine() {
  const st = baseState();
  st.skills.Woodcutting = { level: 64, xp: 0 };
  let pb = skillPlaybooks.resolve(UI, 'cutting', { intent: 'produce', item: 'MapleLog' }, st);
  assert.equal(pb.expect_entity, 'Woodcutting');
  assert.deepEqual(pb.match, ['Maple Tree']);
  assert.equal(pb.ui_template.observe.auto, true,
    'unreviewed actions get a conservative final-click observation region');
  assert.equal(pb.ui_template.observe.search_margin, 8);
  assert.equal(pb.ui_template.observe.region.length, 4);
  assert.ok(pb.steps.some(s => s.op === 'click' && s.xy[0] === 321 && s.xy[1] === 865),
    'cutting:MapleLog must resolve to the calibrated Maple click');

  // Training selection is data-driven from skill_actions.json and the save level.
  pb = skillPlaybooks.resolve(UI, 'cutting', { intent: 'train' }, st);
  assert.deepEqual(pb.match, ['Maple Tree'], 'lv64 should pick the calibrated highest XP/h tree');
  st.skills.Woodcutting.level = 10;
  pb = skillPlaybooks.resolve(UI, 'cutting', { intent: 'train' }, st);
  assert.deepEqual(pb.match, ['Oak Tree'], 'lv10 cannot use Maple (lv45) and picks Oak');
  pb = skillPlaybooks.resolve(UI, 'cutting', { intent: 'stop' }, st);
  assert.equal(pb.expect_idle, true);

  st.skills.Mining = { level: 55, xp: 0 };
  pb = skillPlaybooks.resolve(UI, 'mining', { intent: 'produce', item: 'Topaz' }, st);
  assert.equal(pb.expect_entity, 'Mining');
  assert.deepEqual(pb.match, ['Topaz Vein']);
  assert.deepEqual(
    pb.steps.filter(s => s.op === 'click' && Array.isArray(s.xy)).map(s => s.xy),
    [[45, 632], [643, 971]],
    'Topaz Vein template must click the mining tab then the Topaz start button');

  st.skills.Thieving = { level: 42, xp: 0 };
  pb = skillPlaybooks.resolve(UI, 'thieving', { intent: 'train' }, st);
  assert.equal(pb.expect_entity, 'Thieving');
  assert.deepEqual(pb.match, ['Herbalist'],
    'no toolbelt: level 42 Stealth still makes Herbalist the best expected XP/h');
  assert.equal(pb.source.stealth, 42);
  assert.ok(pb.source.xp_per_hour > 0);
  assert.deepEqual(pb.ui_template.observe.region,
    PBS.thieving.actions.Herbalist.observe.region);
  pb = skillPlaybooks.resolve(UI, 'thieving', { intent: 'train', action_id: 'Herbalist' }, st);
  assert.deepEqual(pb.match, ['Herbalist'], 'Herbalist remains available when explicitly requested');
  st.thieving = { stealth: 150 };
  pb = skillPlaybooks.resolve(UI, 'thieving', { intent: 'train' }, st);
  assert.deepEqual(pb.match, ['Farmer'],
    'a higher observed Stealth changes the dynamic expected-XP/h winner');
  delete st.thieving;
  const stopState = structuredClone(st);
  stopState.active = { entity: 'Thieving', action: 'Herbalist' };
  let stopPb = skillPlaybooks.resolve(UI, 'thieving', { intent: 'stop' }, stopState);
  assert.equal(stopPb.expect_idle, true);
  assert.deepEqual(stopPb.steps[stopPb.steps.length - 1].xy, [493, 592]);
  stopState.active = { entity: 'Thieving', action: 'Farmer' };
  stopPb = skillPlaybooks.resolve(UI, 'thieving', { intent: 'stop' }, stopState);
  assert.deepEqual(stopPb.steps[stopPb.steps.length - 1].xy, [494, 368]);
  stopState.active = { entity: 'Thieving', action: 'Chef' };
  stopPb = skillPlaybooks.resolve(UI, 'thieving', { intent: 'stop' }, stopState);
  assert.equal(stopPb.expect_idle, true);
  assert.deepEqual(
    stopPb.steps.filter(s => s.op === 'click' && Array.isArray(s.xy)).map(s => s.xy),
    [[45, 920], [340, 108], [863, 380], [494, 818]],
    'an action in another location must override the whole stop click route');
  const badUI = structuredClone(UI);
  badUI.playbooks.thieving.stop.routes.Chef = [[45, 920]];
  assert.throws(() => skillPlaybooks.resolve(badUI, 'thieving', { intent: 'stop' }, stopState),
    /点击次数\(1\)与 stop 模板\(4\)不一致/);
  stopState.active = { entity: 'Thieving', action: 'UnknownNpc' };
  assert.throws(() => skillPlaybooks.resolve(UI, 'thieving', { intent: 'stop' }, stopState),
    /未配置当前动作 UnknownNpc 的停止按钮/);

  pb = skillPlaybooks.resolve(UI, 'cooking', { intent: 'produce', item: 'Beef' }, st);
  assert.deepEqual(pb.match, ['Beef']);
  pb = skillPlaybooks.resolve(UI, 'fishing', { intent: 'produce', item: 'RawMackerel' }, st);
  assert.deepEqual(pb.match, ['Windswept']);
  pb = skillPlaybooks.resolve(UI, 'fletching', { intent: 'produce', item: 'CopperArrows' }, st);
  assert.deepEqual(pb.match, ['Copper Arrows']);
  pb = skillPlaybooks.resolve(UI, 'smithing', { intent: 'produce', item: 'CopperArrowtips' }, st);
  assert.deepEqual(pb.match, ['Copper Arrowtip']);

  pb = skillPlaybooks.resolve(UI, 'ranged', { intent: 'produce', item: 'Feathers' }, st);
  assert.equal(pb.expect_entity, 'Combat');
  assert.deepEqual(pb.match, ['Chicken']);
  assert.equal(skillPlaybooks.resolve(UI, 'ranged', { intent: 'stop' }, st).expect_idle, true);

  st.skills.Defence = { level: 35, xp: 0 };
  pb = skillPlaybooks.resolve(UI, 'defence', { intent: 'train' }, st);
  assert.equal(pb.expect_entity, 'Combat');
  assert.ok(pb.label.includes('动态姿态：长距（LongRange）'), pb.label);
  const defenceStance = pb.steps.find(s => s.op === 'ocr_click');
  assert.ok(defenceStance, 'Defence training must click the solver-selected stance');
  assert.equal(defenceStance.text, '长距',
    'the current bow supports LongRange, which is what the Defence solver selected');
  assert.ok(!pb.steps.some(s => s.op === 'click' && Array.isArray(s.xy) &&
    s.xy[0] === 447 && s.xy[1] === 756),
    'Defence must not use the old fixed LongRange coordinate');
  assert.deepEqual(pb.steps[0].xy, [45, 244],
    'the combat page must open before the stance OCR control');
  assert.equal(skillPlaybooks.resolve(UI, 'defence', { intent: 'stop' }, st).expect_idle, true);

  st.skills.Prayer = { level: 30, xp: 0 };
  pb = skillPlaybooks.resolve(UI, 'prayer', { intent: 'train' }, st);
  assert.equal(pb.expect_entity, 'Combat');
  assert.ok(pb.label.includes('选择守卫祝祭'), pb.label);
  assert.deepEqual(pb.steps[0].xy, [45, 244], 'must open the combat page first');
  assert.deepEqual(pb.steps.slice(1, 5).map(s => s.xy),
    [[346, 850], [551, 846], [480, 536], [1100, 300]],
    'prayer setup must clear old selection, pick Guard, then close the dialog');
  assert.equal(pb.steps[5].op, 'ocr_click',
    'the dynamically computed stance must follow the prayer setup');
  assert.equal(pb.steps[5].text, '精准',
    'Hitpoints/Prayer reuse the Ranged solver, whose current bow stance is Accurate');
  assert.deepEqual(pb.steps[6].xy, [795, 988],
    'ranged combat steps must follow prayer setup and stance selection');
  const prayerStop = skillPlaybooks.resolve(UI, 'prayer', { intent: 'stop' }, st);
  assert.equal(prayerStop.expect_idle, true);
  assert.deepEqual(prayerStop.steps.slice(2).map(s => s.xy),
    [[346, 850], [551, 846], [1100, 300]],
    'prayer stop must clear the quick prayer selection');

  st.skills.Slayer = { level: 27, xp: 0 };
  pb = skillPlaybooks.resolve(UI, 'slayer', { intent: 'train' }, st);
  assert.equal(pb.expect_entity, 'Combat');
  assert.deepEqual(pb.match, [], 'Slayer accepts whatever task monster the game assigns');
  assert.equal(pb.source.action, 'SlayerTask');
  assert.deepEqual(pb.steps.map(s => s.xy), [[45, 340], [751, 893]],
    'Slayer must open the combat page and click Jump to Enemy');
  const slayerStop = skillPlaybooks.resolve(UI, 'slayer', { intent: 'stop' }, st);
  assert.equal(slayerStop.expect_idle, true);
  assert.deepEqual(slayerStop.steps.map(s => s.xy), [[45, 340], [1513, 983]],
    'Slayer stop must leave combat');

  st.skills.Farming = { level: 23, xp: 0 };
  pb = skillPlaybooks.resolve(UI, 'farming', { intent: 'produce', item: 'Lettuce' }, st);
  assert.equal(pb.expect_skill_xp, 'Farming',
    'Farming harvest must be verified by XP gain (ActiveAction does not change)');
  assert.deepEqual(pb.steps.map(s => s.xy),
    [[45, 406], [310, 105], [856, 496], [856, 456], [1233, 496], [1233, 456]],
    'Lettuce harvests two mature allotments and replants both');
  pb = skillPlaybooks.resolve(UI, 'farming', { intent: 'produce', item: 'SourweedHerb' }, st);
  assert.equal(pb.expect_skill_xp, 'Farming');
  assert.deepEqual(pb.steps.map(s => s.xy),
    [[45, 406], [516, 105], [511, 496], [510, 456]],
    'Sourweed herb harvests and replants the herb plot');
  assert.equal(PLANS.skills.Farming.train.manual, true,
    'Farming stays manual until the multi-hour growth cycle can be automated');

  st.equipment.Equipment.Weapon = 'SteelSword';
  pb = skillPlaybooks.resolve(UI, 'attack', { intent: 'train' }, st);
  assert.equal(pb.expect_entity, 'Combat');
  assert.ok(pb.label.includes('攻击姿态'), pb.label);
  let stance = pb.steps.find(s => s.op === 'ocr_click');
  assert.ok(stance, 'Attack must locate its stance by weapon-dependent label');
  assert.equal(stance.text, '戳刺',
    'Sword/Attack dynamically selects the official best attack stance, Stab');
  assert.deepEqual(stance.region, UI.combat_stance.region);
  assert.equal(pb.steps.filter(s => s.op === 'ocr_click_any').length, 1,
    'Attack must not carry a hardcoded fallback stance list');
  pb = skillPlaybooks.resolve(UI, 'strength', { intent: 'train' }, st);
  assert.equal(pb.expect_entity, 'Combat');
  assert.ok(pb.label.includes('力量姿态'), pb.label);
  assert.ok(pb.label.includes('动态姿态：劈砍（Slash）'), pb.label);
  stance = pb.steps.find(s => s.op === 'ocr_click');
  assert.ok(stance, 'Strength must locate its stance by weapon-dependent label');
  assert.equal(stance.text, '劈砍',
    'this SteelSword cannot use Crush, so the solver dynamically selects Slash');
  assert.equal(pb.source.stance, 'Slash');
  assert.ok(!pb.steps.some(s => s.op === 'click' && Array.isArray(s.xy) &&
    s.xy[0] === 448 && s.xy[1] === 755),
    'Strength must not click the old fixed coordinate that is Block on a 2H sword layout');
  st.equipment.Equipment.Weapon = 'WillowBow';
  assert.throws(() => skillPlaybooks.resolve(UI, 'attack', { intent: 'train' }, st),
    /需要 近战武器/, 'a bow must not silently "train Attack" as Ranged');
  assert.equal(skillPlaybooks.resolve(UI, 'attack', { intent: 'stop' }, st).expect_idle, true,
    'stop must still work with the wrong weapon');
  st.equipment.Equipment.Weapon = 'WaterWand';
  pb = skillPlaybooks.resolve(UI, 'magic', { intent: 'train' }, st);
  assert.equal(pb.expect_entity, 'Combat');
  assert.ok(pb.label.includes('魔法'), pb.label);
  const magicStance = pb.steps.find(s => s.op === 'ocr_click');
  assert.ok(magicStance, 'a multi-stance wand must use the solver-selected magic stance');
  assert.equal(magicStance.text, '赋能',
    'WaterWand supports Offensive and Defensive; the Magic solver chooses Offensive');
  assert.ok(pb.label.includes('动态姿态：赋能（Offensive）'), pb.label);
  assert.equal(skillPlaybooks.resolve(UI, 'magic', { intent: 'stop' }, st).expect_idle, true);
  st.equipment.Equipment.Weapon = 'SteelSword';
  assert.throws(() => skillPlaybooks.resolve(UI, 'magic', { intent: 'train' }, st),
    /需要 法杖或魔杖/, 'melee gear must not silently "train Magic"');
  st.equipment.Equipment.Weapon = 'NormalBow';

  st.skills.Firemaking = { level: 41, xp: 0 };
  pb = skillPlaybooks.resolve(UI, 'firemaking', { intent: 'train' }, st);
  assert.equal(pb.expect_entity, 'Firemaking');
  assert.deepEqual(pb.match, ['Teak Log'], 'lv41 should pick Teak (highest calibrated XP/h)');
  assert.equal(skillPlaybooks.resolve(UI, 'firemaking', { intent: 'stop' }, st).expect_idle, true);

  st.skills.Astrology = { level: 63, xp: 0 };
  pb = skillPlaybooks.resolve(UI, 'astrology', { intent: 'train' }, st);
  assert.equal(pb.expect_entity, 'Astrology');
  assert.deepEqual(pb.match, ['Iridan']);
  assert.equal(skillPlaybooks.resolve(UI, 'astrology', { intent: 'stop' }, st).expect_idle, true);

  pb = skillPlaybooks.resolve(UI, 'agility', { intent: 'train', item: 'Jump1Easy' }, st);
  assert.equal(pb.expect_entity, 'Agility');
  assert.deepEqual(pb.match, ['Jump 1']);
  assert.equal(skillPlaybooks.resolve(UI, 'agility', { intent: 'stop' }, st).expect_idle, true);

  st.skills.Crafting = { level: 25, xp: 0 };
  pb = skillPlaybooks.resolve(UI, 'crafting', { intent: 'train', item: 'HardLeatherChaps' }, st);
  assert.equal(pb.expect_entity, 'Crafting');
  assert.deepEqual(pb.match, ['Hard Leather Chaps']);
  assert.equal(skillPlaybooks.resolve(UI, 'crafting', { intent: 'stop' }, st).expect_idle, true);

  st.skills.Runecrafting = { level: 35, xp: 0 };
  pb = skillPlaybooks.resolve(UI, 'runecrafting', { intent: 'train', item: 'ChaosRune' }, st);
  assert.equal(pb.expect_entity, 'Runecrafting');
  assert.deepEqual(pb.match, ['Chaos Rune']);
  assert.equal(skillPlaybooks.resolve(UI, 'runecrafting', { intent: 'stop' }, st).expect_idle, true);

  st.skills.Herblore = { level: 2, xp: 0 };
  pb = skillPlaybooks.resolve(UI, 'herblore', { intent: 'train', item: 'MiningPotionP1A' }, st);
  assert.equal(pb.expect_entity, 'Herblore');
  assert.deepEqual(pb.match, ['Mining Potion P1-A']);
  assert.equal(skillPlaybooks.resolve(UI, 'herblore', { intent: 'stop' }, st).expect_idle, true);

  st.skills.Beastcrafting = { level: 10, xp: 0 };
  pb = skillPlaybooks.resolve(UI, 'beastcrafting', { intent: 'train', item: 'RabbitFootNecklace' }, st);
  assert.equal(pb.expect_entity, 'Beastcrafting');
  assert.deepEqual(pb.match, ['Rabbit Foot Necklace']);
  assert.equal(skillPlaybooks.resolve(UI, 'beastcrafting', { intent: 'stop' }, st).expect_idle, true);

  st.skills.Hunting = { level: 32, xp: 0 };
  pb = skillPlaybooks.resolve(UI, 'hunting', { intent: 'train', item: 'WildChicken' }, st);
  assert.equal(pb.expect_entity, 'Hunting');
  assert.deepEqual(pb.match, ['Wild Chicken']);
  assert.equal(skillPlaybooks.resolve(UI, 'hunting', { intent: 'stop' }, st).expect_idle, true);

  const uiEquip = structuredClone(UI);
  uiEquip.consumableChoice = {
    target: 'Ranged', slot: 'Ammo',
    selected: {
      item: 'IronArrows', name: 'Iron Arrows', xp_per_hour: 9768,
      ammo_per_hour: 1012.1, monster_name: 'Jack O Lantern',
      ui_ready: true, requires_equip: true,
    },
    icon_ready: true,
  };
  const equipPb = skillPlaybooks.resolve(uiEquip, 'ranged', { intent: 'equip', item: 'IronArrows' }, st);
  assert.equal(equipPb.expect_ammo, true);
  assert.equal(equipPb.expect_item, 'IronArrows');
  assert.ok(equipPb.steps.some(s => s.op === 'pick_icon' && s.item === 'IronArrows'));
  assert.ok(equipPb.steps.some(s => s.op === 'type' && s.text === '铁制箭'));

  // Planner exposes the skill-level request; concrete steps are resolved later.
  const goals = {
    target: 'Thieving', target_level: 60, start_level: 41, start_xp: 41511.81,
    fallback: { type: 'playbook', playbook: 'cutting', item: 'MapleLog' },
    interrupt_unrelated: false,
  };
  st.skills.Thieving = { level: 41, xp: 41511.81 };
  const d = planner.decide(st, goals, PLANS, UI);
  assert.equal(d.action.playbook, 'thieving');
  assert.equal(d.action.intent, 'train');
}

function test_equip_ammo_uses_official_icon_selection() {
  const pb = PBS.ranged.equip;
  const ops = pb.steps.map(s => s.op);
  assert.ok(ops.includes('pick_icon'), 'equip_ammo must identify the result with the official item icon');
  assert.ok(!ops.includes('pick_blue'), 'the production path must not rely on blue-pixel heuristics');
  assert.ok(pb.steps.some(s => s.op === 'type' && s.text === '铜制箭'));
  const pick = pb.steps.find(s => s.op === 'pick_icon');
  assert.equal(pb.expect_item, 'CopperArrows');
  assert.equal(pick.item, 'CopperArrows');
  assert.deepEqual(pick.boxes, [[222, 225, 308, 295], [308, 225, 388, 295]]);
  const equipStep = pb.steps.find(s => s.op === 'bank_equip_all');
  assert.ok(equipStep, 'bank equip must locate the “全部” button from the live panel');
  assert.equal(equipStep.equip_dx, -311);
  assert.equal(equipStep.equip_dy, 58);
  assert.ok(!pb.steps.some(s => s.op === 'click' && s.xy &&
    (s.xy[0] === 1862 || s.xy[0] === 1550)),
  'bank equip buttons must not use fixed, item-height-dependent coordinates');
  assert.ok(!pb.steps.some(s => s.op === 'click' && s.xy && s.xy[0] === 265 && s.xy[1] === 260),
    'equip_ammo must not blindly click the first bank result cell');
}

function test_self_repair_restores_icon_equip_and_records_capture_failure() {
  const runner = require(path.join(ROOT, 'scripts', 'runner'));
  const selfRepair = require(path.join(ROOT, 'scripts', 'self_repair'));
  const tmp = mkTmp('_repair_test_');
  const saved = [selfRepair.STATE, selfRepair.TICK_LOG, selfRepair.REPAIR_STATE, selfRepair.FAIL];
  selfRepair.STATE = tmp;
  selfRepair.TICK_LOG = path.join(tmp, 'tick.log');
  selfRepair.REPAIR_STATE = path.join(tmp, 'auto_repair.json');
  selfRepair.FAIL = path.join(tmp, 'fail.json');
  const tracebackText = [
    'Error: pick_icon_cell: 未识别到官方图标 IronArrows scores=[0.1, 0] best=0.1 < 0.8',
    '    at pickIconCell (scripts/winio.js:300:11)',
    '',
  ].join('\n');
  try {
    fs.writeFileSync(selfRepair.TICK_LOG, tracebackText, 'utf8');
    fs.writeFileSync(selfRepair.FAIL, JSON.stringify({
      playbook: 'equip_ammo', count: 2, sig: 'equip_ammo||',
      reason: '执行异常 Error: pick_icon_cell: 未识别到官方图标 IronArrows scores=[0.1, 0] best=0.1 < 0.8',
    }), 'utf8');
    const staleUi = structuredClone(UI);
    staleUi.playbooks.ranged.equip = {
      label: 'unsafe legacy blue-pixel fallback',
      steps: [
        { op: 'type', text: '铜制箭', wait: 1.2 },
        { op: 'pick_blue', boxes: [[222, 225, 308, 295], [308, 225, 388, 295]], wait: 0.8 },
      ],
    };
    const result = selfRepair.preflight(staleUi, '2026-12-27 23:40:00');
    assert.deepEqual(staleUi.playbooks.ranged.equip, UI.playbooks.ranged.equip);
    const kinds = result.repairs.map(r => r.kind);
    assert.ok(kinds.includes('equip_ammo_visual_pick'), JSON.stringify(result));
    assert.ok(!kinds.includes('pick_icon_capture'), 'capture failures are not auto-fixed by a blind fallback');
    assert.ok(fs.existsSync(selfRepair.FAIL), 'capture failure marker is not cleared without a safe fix');
    assert.ok(!fs.existsSync(selfRepair.FAIL + '.repaired'));
    const state = selfRepair.loadState();
    assert.equal(state.tick_log_offset, fs.statSync(selfRepair.TICK_LOG).size);
    assert.equal(state.last_detection.kind, 'pick_icon_capture');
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

function test_dynamic_supply_water_levels() {
  assert.equal(PLANS.supply_policy && PLANS.supply_policy.target_minutes, 60);
  const st = baseState({
    bank: {
      ...GOOD_BANK, IronOre: 600, Coal: 900, SteelBar: 50, SteelArrowtips: 80,
    },
    quiver: 300, ammoItem: 'CopperArrows',
  });
  st.skills.Fletching = { level: 25, xp: 0 };
  st.skills.Smithing = { level: 36, xp: 0 };
  st.skills.Mining = { level: 60, xp: 0 };
  st.skills.Ranged = { level: 36, xp: 25000 };
  const ui = structuredClone(UI);
  ui.combatRecommendations = { Ranged: { best: { food_per_hour: 467 } } };
  ui.consumableChoice = {
    target: 'Ranged', required_ammo_type: 'Arrows', ammo_min: 200,
    candidates: [
      { item: 'SteelArrows', name: 'Steel Arrows', xp_per_hour: 22655,
        ammo_per_hour: 1129.2037522188007, inventory: 0, owned: false,
        craftable_candidate: true },
      { item: 'CopperArrows', name: 'Copper Arrows', xp_per_hour: 20511,
        ammo_per_hour: 1135.9, inventory: 300, owned: true },
    ],
    preferred: null, selected: null,
  };
  const goals = {
    target: 'Ranged', target_level: 50, start_level: 36, start_xp: 25000,
    interrupt_unrelated: true,
    fallback: { type: 'playbook', playbook: 'fishing', item: 'PebbleBank' },
  };
  const d = planner.decide(st, goals, PLANS, ui);
  const byId = Object.fromEntries(d.supplies.map(s => [s.id, s]));
  // 1129.2 arrows/h × 1h = 1130 arrows; Fletching yield 5 -> 226 batches
  // -> 904 tips/headless; tips yield 10 -> 91 bars; bars yield 1 -> 91 ore+coal;
  // headless yield 11 -> 83 batches -> 830 shafts + 83 feathers;
  // shafts yield 21 -> 40 logs.
  assert.equal(byId.arrows.need, 1130, JSON.stringify(byId.arrows));
  assert.equal(byId.steel_arrowtips.need, 904);
  assert.equal(byId.headless_arrows.need, 904);
  assert.equal(byId.steel_bar.need, 91);
  assert.equal(byId.iron_ore.need, 91);
  assert.equal(byId.coal.need, 91);
  assert.equal(byId.arrow_shaft.need, 830);
  assert.equal(byId.feathers.need, 83);
  assert.equal(byId.normal_log.need, 40);
  // Food: 467/h × 1h = 467 cooked; 1 raw -> 1 cooked means 467 raw.
  assert.equal(byId.food.need, 467, JSON.stringify(byId.food));
  assert.equal(byId.food.raw_min, 467);
  assert.ok(!d.supplies.some(s => s.water_level_error),
    JSON.stringify(d.supplies.filter(s => s.water_level_error)));

  // The same recursive policy covers the Magic rune chain: the official
  // simulator's rune consumption drives WaterRune and then its RuneEssence
  // ingredient (1 essence -> 1 rune), with no hardcoded SupplyRune level.
  const uiMagic = structuredClone(UI);
  uiMagic.combatRecommendations = {
    Magic: { best: {
      food_per_hour: 416.3,
      runes_per_hour: [{ item: 'WaterRune', per_hour: 3786.25 }],
    } },
  };
  const magicGoals = {
    target: 'Magic', target_level: 60, start_level: 29, start_xp: 0,
    interrupt_unrelated: true,
    fallback: { type: 'playbook', playbook: 'fishing', item: 'PebbleBank' },
  };
  const md = planner.decide(st, magicGoals, PLANS, uiMagic);
  const m = Object.fromEntries(md.supplies.map(s => [s.id, s]));
  assert.equal(m.water_rune.need, 3787, JSON.stringify(m.water_rune));
  assert.equal(m.rune_essence.need, 3787, JSON.stringify(m.rune_essence));
  assert.equal(m.food.need, 417, JSON.stringify(m.food));
}

function test_auto_ammo_supply_selection() {
  const ammoPolicy = require(path.join(ROOT, 'scripts', 'ammo_policy'));
  const recipes = recipeData.loadRecipes();
  const st = baseState({
    bank: {
      ...GOOD_BANK, IronOre: 600, Coal: 900, SteelBar: 50, SteelArrowtips: 80,
    },
    quiver: 300, ammoItem: 'CopperArrows',
  });
  st.skills.Fletching = { level: 25, xp: 0 };
  st.skills.Smithing = { level: 36, xp: 0 };
  st.skills.Mining = { level: 60, xp: 0 };
  st.skills.Ranged = { level: 36, xp: 25000 };
  const ui = structuredClone(UI);
  ui.consumableChoice = {
    target: 'Ranged',
    required_ammo_type: 'Arrows',
    ammo_min: 200,
    candidates: [
      { item: 'SteelArrows', name: 'Steel Arrows', xp_per_hour: 22655,
        ammo_per_hour: 1129.2, inventory: 0, owned: false, craftable_candidate: true },
      { item: 'CopperArrows', name: 'Copper Arrows', xp_per_hour: 20511,
        ammo_per_hour: 1135.9, inventory: 300, owned: true },
    ],
    preferred: null, selected: null,
  };
  // Current levels + calibrated producers make Steel Arrow production feasible;
  // it wins on official XP/h even with zero Steel Arrows currently owned.
  let sel = ammoPolicy.selectSupply(st, ui, recipes, PLANS, 'Ranged');
  assert.equal(sel.item, 'SteelArrows', JSON.stringify(sel));
  assert.deepEqual(sel.candidates.map(c => c.item), ['SteelArrows', 'CopperArrows']);

  const goals = {
    target: 'Ranged', target_level: 50, start_level: 36, start_xp: 25000,
    interrupt_unrelated: true,
    fallback: { type: 'playbook', playbook: 'fishing', item: 'PebbleBank' },
  };
  const d = planner.decide(st, goals, PLANS, ui);
  assert.equal(d.ammo_supply.item, 'SteelArrows', JSON.stringify(d.ammo_supply));
  assert.deepEqual(d.supplies.find(s => s.id === 'arrows').needs,
    ['steel_arrowtips', 'headless_arrows']);
  assert.ok(d.supplies.some(s => s.id === 'steel_bar'), 'SteelBar dependency must be derived');
  assert.ok(d.supplies.some(s => s.id === 'iron_ore'), 'IronOre dependency must be derived');
  assert.ok(d.supplies.some(s => s.id === 'coal'), 'Coal dependency must be derived');

  // Remove the Steel Arrowtips producer: Steel stops being a viable supply
  // candidate and the policy automatically falls back to Copper, without a
  // hardcoded arrow choice.
  const uiNoSteelTips = structuredClone(ui);
  delete uiNoSteelTips.playbooks.smithing.actions.SteelArrowtips;
  sel = ammoPolicy.selectSupply(st, uiNoSteelTips, recipes, PLANS, 'Ranged');
  assert.equal(sel.item, 'CopperArrows', JSON.stringify(sel));
  assert.ok(sel.rejected.some(r => r.item === 'SteelArrows' &&
    r.missing.includes('SteelArrowtips:producer')), JSON.stringify(sel.rejected));
}

async function test_consumable_greedy_uses_official_simulation() {
  const { evaluateConsumables } = await import(
    pathToFileURL(path.join(ROOT, 'scripts', 'choose_monster.mjs')).href);
  const makeInput = () => ({
    target: 'Ranged',
    levels: { Ranged: 35, Hitpoints: 35 },
    equipment: { Ammo: 'CopperArrows', Weapon: 'WillowBow', Offhand: 'WillowBow' },
    ammo_count: 207,
    ammo_min: 200,
    bank: { CopperArrows: 0, IronArrows: 668, StoneArrows: 518 },
    food: null,
    stance: 'Accurate',
    known_monsters: [],
  });
  const input = makeInput();
  const originalEquipment = structuredClone(input.equipment);
  const out = evaluateConsumables(input);
  assert.equal(out.required_ammo_type, 'Arrows');
  assert.deepEqual(out.candidates.map(c => c.item), ['IronArrows', 'CopperArrows', 'StoneArrows']);
  assert.equal(out.candidates[0].inventory, 668, 'bank stock is counted once, not duplicated');
  assert.equal(out.preferred.item, 'IronArrows');
  assert.equal(out.selected.item, 'IronArrows');
  assert.equal(out.icon_required, true);
  assert.deepEqual(input.equipment, originalEquipment, 'simulation must not mutate equipment');

  // The highest-XP item can become unusable once its bank is empty AND the
  // equipped stack is below the refill floor. Pick the next best usable one.
  const depleted = makeInput();
  depleted.equipment.Ammo = 'IronArrows';
  depleted.ammo_count = 199;
  depleted.bank = { CopperArrows: 0, IronArrows: 0, StoneArrows: 518 };
  const next = evaluateConsumables(depleted);
  assert.equal(next.preferred.item, 'IronArrows');
  assert.equal(next.selected.item, 'StoneArrows');

  // Official level requirements filter candidates (IronArrows needs Ranged 20).
  const lowLevel = makeInput();
  lowLevel.levels = { Ranged: 15, Hitpoints: 35 };
  lowLevel.equipment.Ammo = 'StoneArrows';
  lowLevel.ammo_count = 0;
  lowLevel.bank = { IronArrows: 668, CopperArrows: 100, StoneArrows: 518 };
  const low = evaluateConsumables(lowLevel);
  assert.ok(!low.candidates.some(c => c.item === 'IronArrows'), JSON.stringify(low.candidates));
  assert.ok(low.candidates.some(c => c.item === 'CopperArrows'));

  const empty = makeInput();
  empty.equipment.Ammo = 'StoneArrows';
  empty.ammo_count = 0;
  empty.bank = {};
  const none = evaluateConsumables(empty);
  assert.equal(none.candidates.length, 0);
  assert.equal(none.selected, null);

  // Unowned but calibrated-producer candidates can be evaluated for supply
  // planning; they get virtual stock for XP/h only and never become `selected`.
  const supply = makeInput();
  supply.ammo_candidate_ids = ['SteelArrows'];
  const withExtra = evaluateConsumables(supply);
  const steel = withExtra.candidates.find(c => c.item === 'SteelArrows');
  assert.ok(steel && steel.craftable_candidate === true && steel.owned === false,
    JSON.stringify(withExtra.candidates));
  assert.equal(withExtra.preferred.item, 'SteelArrows');
  assert.equal(withExtra.selected.item, 'IronArrows',
    'only owned usable ammunition may be selected for equipping');
}

function test_consumable_greedy_planner_and_icon_equip_playbook() {
  const driver = require(path.join(ROOT, 'scripts', 'game_data_driver'));
  const selected = {
    item: 'IronArrows', name: 'Iron Arrows', xp_per_hour: 9768,
    ammo_per_hour: 1012.1, monster_name: 'Jack O Lantern',
    ui_ready: true, requires_equip: true,
  };
  const search = driver.searchTextForItem('IronArrows');
  assert.equal(search, '铁制箭');
  const ui = structuredClone(UI);
  const pb = driver.buildEquipPlaybook(selected, ui.playbooks.ranged.equip, search);
  assert.equal(pb.expect_ammo, true);
  assert.equal(pb.expect_item, 'IronArrows');
  assert.equal(pb._dynamic_equip, true);
  assert.ok(pb.steps.some(s => s.op === 'type' && s.text === search));
  const pick = pb.steps.find(s => s.op === 'pick_icon');
  assert.ok(pick && pick.item === 'IronArrows', 'icon picker must target the chosen consumable');
  assert.ok(pb.steps.some(s => s.op === 'bank_equip_all'));
  assert.ok(!pb.steps.some(s => s.op === 'pick_blue'));
  assert.ok(!pb.steps.some(s => s.op === 'click' && s.xy &&
    s.xy[0] === 265 && s.xy[1] === 260), 'dynamic selection must not click the first result blindly');
  ui.playbooks.ranged.equip = pb;
  ui.consumableChoice = {
    target: 'Ranged', slot: 'Ammo', required_ammo_type: 'Arrows', ammo_min: 200,
    preferred: selected, selected, candidates: [selected],
    icon_required: true, icon_ready: true, icon_status: 'cached',
  };
  const st = baseState({
    bank: { ...GOOD_BANK, CopperArrows: 0, IronArrows: 668, StoneArrows: 518 },
    quiver: 300, ammoItem: 'CopperArrows',
  });
  st.skills.Ranged.level = 35;
  st.equipment.Equipment.Weapon = 'WillowBow';
  st.equipment.Equipment.Offhand = 'WillowBow';
  st.equipment.Equipment.Helmet = 'HardLeatherCowl';
  const beforeEquipment = structuredClone(st.equipment.Equipment);
  let d = planner.decide(st, GOALS, PLANS, ui);
  assert.equal(d.mode, 'idle_action', JSON.stringify(d));
  assert.equal(legacyAction(d.action), 'equip_ammo');
  assert.ok(d.action.why.includes('IronArrows') && d.action.why.includes('XP/h'), d.action.why);
  assert.equal(d.ammo.selected_item, 'IronArrows');
  assert.deepEqual(st.equipment.Equipment, beforeEquipment, 'planner decisions must not mutate equipment');

  // Even with a healthy quiver, a clearly better bank consumable is loaded.
  st.active = { entity: 'Combat', action: 'Jack O Lantern' };
  d = planner.decide(st, GOALS, PLANS, ui);
  assert.equal(d.mode, 'idle_action', JSON.stringify(d));
  assert.equal(legacyAction(d.action), 'flee_combat');
  assert.ok(d.action.why.includes('IronArrows'), d.action.why);
  assert.ok(d.action.why.includes('非消耗装备保持不变'));

  // Once IronArrows is equipped, the legacy CopperArrows supply rule must not
  // take priority and send the character crafting copper instead of training.
  st.active = { entity: '', action: '' };
  st.equipment.Equipment.Ammo = 'IronArrows';
  st.equipment_counts.Equipment.Ammo = 300;
  d = planner.decide(st, GOALS, PLANS, ui);
  assert.equal(d.mode, 'idle_action', JSON.stringify(d));
  assert.equal(legacyAction(d.action), 'train_Ranged_auto');

  // A missing official icon/template is a safe block, never a guessed click.
  const uiNoIcon = structuredClone(ui);
  uiNoIcon.consumableChoice = {
    ...uiNoIcon.consumableChoice,
    icon_ready: false, icon_error: 'offline',
  };
  st.equipment.Equipment.Ammo = 'CopperArrows';
  st.equipment_counts.Equipment.Ammo = 300;
  d = planner.decide(st, GOALS, PLANS, uiNoIcon);
  assert.equal(d.mode, 'blocked', JSON.stringify(d));
  assert.equal(d.blocked.kind, 'icon_unavailable');
  assert.equal(d.action, null);
}

function test_runner_verify_requires_exact_ammo_and_preserves_other_equipment() {
  const runner = require(path.join(ROOT, 'scripts', 'runner'));
  const state = (ammo, count, extra = {}) => ({
    equipment: {
      Equipment: {
        Ammo: ammo, Weapon: 'WillowBow', Offhand: 'WillowBow',
        Helmet: 'HardLeatherCowl', Torso: 'HardLeatherBody', ...extra,
      },
    },
    equipment_counts: { Equipment: { Ammo: count } },
  });
  const before = state('CopperArrows', 300);
  const iron = state('IronArrows', 668);
  const pb = { expect_ammo: true, expect_item: 'IronArrows' };
  let [ok, detail] = runner.verify(pb, before, iron);
  assert.equal(ok, true, detail);
  assert.ok(detail.includes('IronArrows') && detail.includes('×0 → ×668'), detail);

  const wrong = state('StoneArrows', 668);
  [ok, detail] = runner.verify(pb, before, wrong);
  assert.equal(ok, false, 'another valid arrow type must not count as success');
  assert.ok(detail.includes('装弹物品不符') && detail.includes('IronArrows'), detail);

  const noIncrease = state('IronArrows', 300);
  [ok, detail] = runner.verify(pb, state('IronArrows', 300), noIncrease);
  assert.equal(ok, false);
  assert.ok(detail.includes('弹药未增加'), detail);

  const changedWeapon = state('IronArrows', 668, { Weapon: 'OakBow' });
  [ok, detail] = runner.verify(pb, before, changedWeapon);
  assert.equal(ok, false, 'non-consumable equipment must remain untouched');
  assert.ok(detail.includes('非消耗装备发生变化') && detail.includes('Weapon'), detail);

  const noExpected = runner.verify({ expect_ammo: true }, before, iron);
  assert.equal(noExpected[0], false);
  assert.ok(noExpected[1].includes('expect_item'));

  const xpBefore = { skills: { Farming: { xp: 100.5 } }, active: { entity: 'Thieving', action: 'Herbalist' } };
  const xpAfter = { skills: { Farming: { xp: 177.75 } }, active: { entity: 'Thieving', action: 'Herbalist' } };
  let xpCheck = runner.verify({ expect_skill_xp: 'Farming' }, xpBefore, xpAfter);
  assert.equal(xpCheck[0], true, xpCheck[1]);
  assert.ok(xpCheck[1].includes('Farming XP +77.25'), xpCheck[1]);
  xpCheck = runner.verify({ expect_skill_xp: 'Farming' }, xpAfter, xpAfter);
  assert.equal(xpCheck[0], false, 'unchanged XP must not count as a successful instant action');

  const wrongMonster = runner.verify(
    { expect_entity: 'Combat', match: ['Scarecrow'] },
    { active: { entity: 'Thieving', action: 'Herbalist' } },
    { active: { entity: 'Combat', action: 'Giant Chicken' } });
  assert.equal(wrongMonster[0], false,
    'the right entity with the wrong action must not be accepted as a verified monster');
  assert.ok(wrongMonster[1].includes('动作名不符'), wrongMonster[1]);
}

async function test_icon_templates_pick_only_the_identified_item() {
  const sharp = require('sharp');
  const itemIcons = require(path.join(ROOT, 'scripts', 'item_icons'));
  const winio = require(path.join(ROOT, 'scripts', 'winio'));
  const W = 32;
  const H = 32;

  function makeIcon(kind) {
    const buf = Buffer.alloc(W * H * 4);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const dx = x - (W - 1) / 2;
        const dy = y - (H - 1) / 2;
        if (dx * dx + dy * dy > 13 * 13) continue;
        let r, g, b;
        if (kind === 'target') {
          r = (x * 8 + 30) & 255; g = (y * 8 + 70) & 255; b = ((x + y) * 5 + 20) & 255;
          if ((x + y) % 7 < 2) { r = 245; g = 220; b = 40; }
        } else if (kind === 'decoy') {
          r = 250 - x * 4; g = 50 + y * 3; b = 30 + x * 2;
          if ((x - y + 64) % 6 < 2) { r = 25; g = 205; b = 230; }
        } else {
          r = 30 + x * 2; g = 250 - y * 5; b = 100 + ((x * y) % 110);
          if (y % 7 < 3) { r = 230; g = 35; b = 180; }
        }
        const o = (y * W + x) * 4;
        buf[o] = r; buf[o + 1] = g; buf[o + 2] = b; buf[o + 3] = 255;
      }
    }
    return buf;
  }

  async function cacheIcon(id, raw) {
    const png = await sharp(raw, { raw: { width: W, height: H, channels: 4 } }).png().toBuffer();
    const record = await itemIcons.buildTemplatesFromBuffer(png, id, { scales: [32] });
    fs.writeFileSync(itemIcons.cacheFile(id), JSON.stringify(record), 'utf8');
    return raw;
  }

  function screenshot() {
    const bgra = Buffer.alloc(200 * 100 * 4);
    for (let i = 0; i < bgra.length; i += 4) {
      bgra[i] = 26; bgra[i + 1] = 30; bgra[i + 2] = 28; bgra[i + 3] = 255;
    }
    return bgra;
  }

  function draw(bgra, rgba, atX, atY) {
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const s = (y * W + x) * 4;
        const a = rgba[s + 3] / 255;
        if (!a) continue;
        const o = ((atY + y) * 200 + atX + x) * 4;
        bgra[o] = Math.round(rgba[s + 2] * a + bgra[o] * (1 - a));
        bgra[o + 1] = Math.round(rgba[s + 1] * a + bgra[o + 1] * (1 - a));
        bgra[o + 2] = Math.round(rgba[s] * a + bgra[o + 2] * (1 - a));
        bgra[o + 3] = 255;
      }
    }
  }

  function overlayCount(bgra, x, y) {
    for (let yy = y; yy < y + 6; yy++) {
      for (let xx = x; xx < x + 12; xx++) {
        const o = (yy * 200 + xx) * 4;
        bgra[o] = 240; bgra[o + 1] = 240; bgra[o + 2] = 240;
      }
    }
  }

  const oldCache = itemIcons.CACHE_DIR;
  const tmp = mkTmp('_icon_test_');
  itemIcons.CACHE_DIR = tmp;
  try {
    const target = await cacheIcon('Target', makeIcon('target'));
    const decoy = await cacheIcon('Decoy', makeIcon('decoy'));
    await cacheIcon('Other', makeIcon('other'));
    assert.equal(itemIcons.iconIsFresh(itemIcons.loadTemplates('Target')), true);
    const prepared = await itemIcons.prepareIcon('Target');
    assert.equal(prepared.status, 'cached', 'a fresh cached icon must not trigger a network refresh');
    const boxes = [[0, 0, 90, 90], [100, 0, 190, 90]];
    const bgra = screenshot();
    draw(bgra, decoy, 20, 25);
    draw(bgra, target, 120, 30);
    overlayCount(bgra, 141, 30);
    const image = { width: 200, height: 100, bgra };
    let clicked = null;
    const idx = winio.pickIconCell(boxes, 'Target', {
      image, record: false, min_score: 0.8, min_margin: 0.04,
      click: (x, y) => { clicked = [x, y]; },
    });
    assert.equal(idx, 1, 'must click the box containing the identified icon');
    assert.deepEqual(clicked, [145, 45], 'must click the matched cell, not a fixed first result');

    clicked = null;
    assert.throws(() => winio.pickIconCell(boxes, 'Other', {
      image, record: false, click: (x, y) => { clicked = [x, y]; },
    }), /pick_icon_cell:.*未识别到官方图标|pick_icon_cell:.*区分度不足/);
    assert.equal(clicked, null, 'a weak/missing match must never click');

    const same = screenshot();
    draw(same, target, 20, 25);
    draw(same, target, 120, 30);
    assert.throws(() => winio.pickIconCell(boxes, 'Target', {
      image: { width: 200, height: 100, bgra: same }, record: false,
      min_score: 0.5, min_margin: 0.04, click: () => { throw new Error('must not click'); },
    }), /区分度不足/);

    const black = Buffer.alloc(200 * 100 * 4);
    assert.throws(() => winio.pickIconCell(boxes, 'Target', {
      image: { width: 200, height: 100, bgra: black }, record: false,
      click: () => { throw new Error('must not click a black capture'); },
    }), /pick_icon_cell:/);

    let seen = null;
    winio.runSteps([
      { op: 'pick_icon', item: 'Target', boxes, wait: 0, min_score: 0.9 },
    ], null, {
      pickIconCell: (b, item, opts) => { seen = { b, item, opts }; return 1; },
    });
    assert.deepEqual(seen.b, boxes);
    assert.equal(seen.item, 'Target');
    assert.equal(seen.opts.min_score, 0.9);
  } finally {
    itemIcons.CACHE_DIR = oldCache;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function test_bank_equip_all_locates_label_and_equips_relative() {
  const winio = require(path.join(ROOT, 'scripts', 'winio'));
  const W = 240;
  const H = 200;
  const bgra = Buffer.alloc(W * H * 4);
  for (let i = 0; i < bgra.length; i += 4) {
    bgra[i] = 25; bgra[i + 1] = 30; bgra[i + 2] = 28; bgra[i + 3] = 255;
  }
  const labelRect = (x, y, w, h) => {
    for (let yy = y; yy < y + h; yy++) {
      for (let xx = x; xx < x + w; xx++) {
        const o = (yy * W + xx) * 4;
        bgra[o] = 190; bgra[o + 1] = 190; bgra[o + 2] = 190;
      }
    }
  };
  labelRect(110, 50, 70, 13); // wider unrelated label, must be ignored
  labelRect(150, 90, 12, 13); // the two glyphs of “全部”
  labelRect(164, 90, 12, 13);
  labelRect(150, 140, 26, 13); // a lower “全部” (sell section), must not win
  const img = new winio.ScreenImage(W, H, bgra);
  const region = { x0: 100, y0: 40, x1: 220, y1: 170 };
  const button = winio.findBankAllButton(img, region);
  assert.deepEqual(
    { cx: button.cx, cy: button.cy, width: button.width, height: button.height },
    { cx: 163, cy: 96, width: 26, height: 13 });
  const dark = Buffer.alloc(W * H * 4);
  assert.throws(() => winio.findBankAllButton({ width: W, height: H, bgra: dark }, region),
    /bank_equip_all: 未找到银行装备区的“全部”按钮/);

  const clicks = [];
  const step = {
    op: 'bank_equip_all', region, equip_dx: -40, equip_dy: 20,
    button_wait: 0, wait: 0,
  };
  const info = winio.bankEquipAll(step, {
    printWindow: () => img,
    click: (x, y) => clicks.push([x, y]),
  });
  assert.deepEqual(clicks, [[163, 96], [123, 116]]);
  assert.deepEqual(info.equip, [123, 116]);

  let seen = null;
  winio.runSteps([step], null, {
    bankEquipAll: s => { seen = s; return { button, equip: [123, 116] }; },
  });
  assert.deepEqual(seen, step);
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
  const oldRecover = runner.recoverDeathModal;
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
    runner.recoverDeathModal = () => false;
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
    assert.equal(status.last_result.playbook, 'ranged');
    assert.equal(status.last_error.type, 'RuntimeError');
    assert.ok(status.last_error.message.includes('simulated action failure'));
    const fail = runner.readJson(runner.FAIL) || {};
    assert.equal(fail.count, 1);
    assert.equal(fail.playbook, 'ranged');
    const events = fs.readFileSync(runner.LOG, 'utf8').split('\n')
      .filter(l => l.trim()).map(l => JSON.parse(l));
    assert.ok(events.some(e => e.event === 'action_error' && e.playbook === 'ranged'));
    assert.ok(fs.readFileSync(runner.HISTORY, 'utf8').includes('FAIL ranged'));
  } finally {
    for (const n of names) runner[n] = saved[n];
    runner.runPlaybook = oldRun;
    runner.preferredMonster = oldPick;
    runner.refreshDecisionView = oldRefresh;
    runner.selfRepair.preflight = oldPreflight;
    runner.gameDataDriver.injectDynamicTrain = oldInject;
    runner.core.readState = oldReadState;
    runner.winio.printWindow = oldPrintWindow;
    runner.recoverDeathModal = oldRecover;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function test_tick_retries_after_repeated_failure() {
  const runner = require(path.join(ROOT, 'scripts', 'runner'));
  const tmp = mkTmp('_tick_retry_test_');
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
  const oldRecover = runner.recoverDeathModal;
  try {
    for (const n of names) runner[n] = path.join(tmp, n.toLowerCase());
    fs.writeFileSync(runner.GOALS, JSON.stringify({ target: 'Ranged', interrupt_unrelated: true }));
    // Pretend this exact state already failed twice; the next tick must still
    // call the playbook instead of pausing automation.
    fs.writeFileSync(runner.FAIL, JSON.stringify({
      sig: 'ranged||', count: 2, playbook: 'ranged',
      t: '2026-12-29 00:00:00', reason: '动作仍为空（点击未生效）',
    }));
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
    let attempts = 0;
    const fail = () => {
      attempts += 1;
      throw makeErr('RuntimeError', 'simulated repeated failure');
    };
    runner.preferredMonster = () => null;
    runner.gameDataDriver.injectDynamicTrain = () => {};
    runner.core.readState = () => baseState({ quiver: 150, bank: { CopperArrows: 385 } });
    runner.selfRepair.preflight = () => ({ detected: [], repairs: [] });
    runner.runPlaybook = fail;
    runner.refreshDecisionView = (state, goals) => [structuredClone(fakeDec), structuredClone(fakeStatus)];
    runner.winio.printWindow = () => null;
    runner.recoverDeathModal = () => false;
    const oldErr = console.error;
    console.error = () => {};
    let rc;
    try {
      rc = runner._tick(false, true);
    } finally {
      console.error = oldErr;
    }
    assert.equal(rc, 1);
    assert.equal(attempts, 1, 'a previously failed state must still be retried');
    const failState = runner.readJson(runner.FAIL) || {};
    assert.equal(failState.count, 3, 'the failed attempt must still be counted for diagnostics');
    const status = runner.readJson(runner.STATUS) || {};
    assert.notEqual(status.mode, 'blocked', 'repeated failures must not pause the scheduler');
    assert.equal(status.last_result.ok, false);
  } finally {
    for (const n of names) runner[n] = saved[n];
    runner.runPlaybook = oldRun;
    runner.preferredMonster = oldPick;
    runner.refreshDecisionView = oldRefresh;
    runner.selfRepair.preflight = oldPreflight;
    runner.gameDataDriver.injectDynamicTrain = oldInject;
    runner.core.readState = oldReadState;
    runner.winio.printWindow = oldPrintWindow;
    runner.recoverDeathModal = oldRecover;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function test_death_modal_auto_revive() {
  const runner = require(path.join(ROOT, 'scripts', 'runner'));
  const tmp = mkTmp('_revive_test_');
  const oldFind = runner.uiOcr.findText;
  const oldRunSteps = runner.winio.runSteps;
  const oldLog = runner.LOG;
  try {
    runner.LOG = path.join(tmp, 'log.jsonl');
    const clicks = [];
    runner.winio.runSteps = (steps) => { clicks.push(...steps); };
    runner.uiOcr.findText = () => ({ ok: true, text: '你阵亡了', x: 900, y: 450 });
    assert.equal(runner.recoverDeathModal(false, true), true);
    assert.equal(clicks.length, 1, 'detected death overlay must trigger a respawn click');
    assert.deepEqual(clicks[0].xy, [1052, 682]);
    const events = fs.readFileSync(runner.LOG, 'utf8').split('\n')
      .filter(l => l.trim()).map(l => JSON.parse(l));
    assert.ok(events.some(e => e.event === 'revive'));

    clicks.length = 0;
    assert.equal(runner.recoverDeathModal(true, true), true,
      'dry-run still reports the detected death overlay');
    assert.equal(clicks.length, 0, 'dry-run must never click the game');

    runner.uiOcr.findText = () => ({ ok: false, error: 'OCR 未找到文字：你阵亡了' });
    assert.equal(runner.recoverDeathModal(false, true), false);
    assert.equal(clicks.length, 0, 'a normal screen must not be clicked');
  } finally {
    runner.uiOcr.findText = oldFind;
    runner.winio.runSteps = oldRunSteps;
    runner.LOG = oldLog;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function test_melee_stance_ocr_uses_visible_label_not_fixed_coordinate() {
  const runner = require(path.join(ROOT, 'scripts', 'runner'));
  const oldFind = runner.uiOcr.findText;
  const oldRunSteps = runner.winio.runSteps;
  const calls = [];
  const clicks = [];
  try {
    runner.winio.runSteps = (steps) => { clicks.push(...steps); };
    runner.uiOcr.findText = (text, region, opts) => {
      calls.push({ text, region, scale: opts && opts.scale });
      return text === '劈砍'
        ? { ok: true, text, x: 301, y: 756 }
        : { ok: false, error: `OCR 未找到文字：${text}` };
    };
    runner.runStepsDynamic([{
      op: 'ocr_click_any', texts: ['戳刺', '劈砍', '打击'],
      region: [220, 725, 330, 110], scale: 3, wait: 0.3,
    }], null);
    assert.deepEqual(calls.map(c => c.text), ['戳刺', '劈砍'],
      '2H sword has no Stab; OCR must fall through to the visible Slash label');
    assert.deepEqual(clicks, [{ op: 'click', xy: [301, 756], wait: 0.3 }]);
    assert.ok(!clicks.some(c => c.xy && c.xy[0] === 448 && c.xy[1] === 755),
      'the old fixed 448,755 coordinate is Block on the 2H sword layout');

    clicks.length = 0;
    runner.uiOcr.findText = () => ({ ok: false, error: 'missing' });
    assert.throws(() => runner.runStepsDynamic([{
      op: 'ocr_click_any', texts: ['劈砍', '打击'],
      region: [220, 725, 330, 110], scale: 3, wait: 0.3,
    }], null), /OCR 动态定位失败/);
    assert.equal(clicks.length, 0, 'unrecognized stance labels must fail closed, not click blindly');
  } finally {
    runner.uiOcr.findText = oldFind;
    runner.winio.runSteps = oldRunSteps;
  }
}

function test_ocr_scroll_click_finds_offscreen_label_and_fails_closed() {
  const runner = require(path.join(ROOT, 'scripts', 'runner'));
  const oldFind = runner.uiOcr.findText;
  const oldRunSteps = runner.winio.runSteps;
  const calls = [];
  const actions = [];
  let attempts = 0;
  const step = {
    op: 'ocr_scroll_click', texts: ['树人'], region: [740, 240, 1150, 780],
    scale: 3, prefix: true, scroll_xy: [1400, 500], scroll_notches: 6,
    max_scrolls: 2, click_x: 1701, click_y_offset: 10, wait: 0.4,
    fail_close_xy: [1808, 148],
  };
  try {
    runner.winio.runSteps = (steps) => { actions.push(...steps); };
    runner.uiOcr.findText = (text, region, opts) => {
      attempts += 1;
      calls.push({ text, region, opts });
      return attempts < 2
        ? { ok: false, error: `OCR 未找到文字：${text}` }
        : { ok: true, text, x: 938, y: 320 };
    };
    runner.runStepsDynamic([step], null);
    assert.equal(calls.length, 2, 'must scroll once then retry OCR');
    assert.equal(calls[0].opts.prefix, true);
    const wheel = actions.find(a => a.op === 'wheel');
    assert.ok(wheel, 'a hidden monster must trigger a downward wheel');
    assert.equal(wheel.notches, -6);
    const click = actions.find(a => a.op === 'click');
    assert.deepEqual(click.xy, [1701, 330],
      'right-click column must follow the OCR row y, not a fixed row index');
    assert.ok(!actions.some(a => a.op === 'click' && a.xy[0] === 938),
      'the monster title is not the Fight button');

    actions.length = 0;
    attempts = 0;
    runner.uiOcr.findText = () => ({ ok: false, error: 'missing' });
    assert.throws(() => runner.runStepsDynamic([{ ...step, max_scrolls: 1 }], null),
      /OCR 滚动定位失败/);
    assert.ok(actions.filter(a => a.op === 'wheel').length === 1,
      'scan must be bounded by max_scrolls');
    assert.ok(actions.some(a => a.op === 'click' && a.xy[0] === 1808 && a.xy[1] === 148),
      'a failed scan must close the modal');
    assert.ok(!actions.some(a => a.op === 'click' && a.xy[0] === 1701),
      'an unrecognized target must never click a Fight button');
  } finally {
    runner.uiOcr.findText = oldFind;
    runner.winio.runSteps = oldRunSteps;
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

function test_thieving_toolbelt_parse_and_dynamic_policy() {
  const raw = '\x08Toolbelt' + [
    'MelvorBase:ThievingHelmet', '\x00xx', 'MelvorBase:Balaclava', '\x00',
    'MelvorBase:ThievingTorso', '\x00xx', 'MelvorBase:ThievingLegs', '\x00xx',
    'MelvorBase:ThievingTool', '\x00xx', 'MelvorBase:Lockpick', '\x00',
    'MelvorBase:ThievingUtility1', '\x00xx', 'MelvorBase:ThugChiefRing', '\x00',
    'MelvorBase:ThievingUtility2', '\x00xx', 'ToolbeltEquipping',
  ].join('');
  const belt = core.readToolbelt(Buffer.from(raw, 'latin1'), 'Thieving');
  assert.deepEqual(belt, {
    Helmet: 'Balaclava', Tool: 'Lockpick', Utility1: 'ThugChiefRing',
  });

  const st = {
    skills: { Thieving: { level: 42, xp: 0 } },
    toolbelts: { Thieving: { ...belt } },
  };
  const stats = thievingPolicy.effectiveStats(st);
  assert.equal(stats.stealth, 82);
  assert.equal(stats.stealth_source, 'level+toolbelt');
  assert.equal(stats.bonuses.stealth_flat, 40);
  assert.equal(stats.bonuses.xp_percent, 3);
  assert.equal(stats.bonuses.stun_percent, -5);
  assert.deepEqual(stats.unknown_items, []);

  const rows = thievingPolicy.rankTargets(st, {
    calibrated: new Set(['Farmer', 'Herbalist']),
  });
  const farmer = rows.find(r => r.id === 'Farmer');
  const herbalist = rows.find(r => r.id === 'Herbalist');
  assert.equal(farmer.perception, 185);
  assert.equal(farmer.interval_ms, 3000);
  assert.equal(farmer.stun_ms, 1900);
  assert.equal(farmer.success_chance, (100 + 82) / (100 + 185));
  const expected = farmer.success_chance * farmer.xp_per_success * 3600000 /
    farmer.expected_attempt_ms;
  assert.ok(Math.abs(farmer.xp_per_hour - expected) < 1e-6);
  assert.ok(herbalist.xp_per_hour > farmer.xp_per_hour,
    'official target data + current toolbelt should put Herbalist slightly ahead');
  assert.equal(thievingPolicy.pickBest(rows.filter(r => r.ui_calibrated)).id, 'Herbalist');

  st.thieving = { stealth: 150 };
  assert.equal(thievingPolicy.effectiveStats(st).stealth, 150);
  assert.equal(thievingPolicy.pickBest(
    thievingPolicy.rankTargets(st, { calibrated: new Set(['Farmer', 'Herbalist']) })
      .filter(r => r.ui_calibrated)).id, 'Farmer');
  delete st.thieving;

  st.toolbelts.Thieving.Utility2 = 'NewUnknownGear';
  assert.deepEqual(thievingPolicy.effectiveStats(st).unknown_items, ['NewUnknownGear']);
  assert.ok(thievingPolicy.rankTargets(st).every(r => !r.eligible),
    'unknown Stealth gear must not be silently treated as zero bonus');

  const sync = require(path.join(ROOT, 'scripts', 'sync_game_data'));
  assert.deepEqual(sync.parseThievingBonuses(['+15 Stealth in Thieving']).bonuses.stealth_flat, 15);
  const ring = sync.parseThievingBonuses([
    '+3% Thieving XP', '-5% Thieving Stun interval', '+25 Stealth in Thieving',
  ]).bonuses;
  assert.equal(ring.xp_percent, 3);
  assert.equal(ring.stun_percent, -5);
  assert.equal(ring.stealth_flat, 25);
  const conditional = sync.parseThievingBonuses([
    '+500 Stealth in Thieving for Locked Bank Chest only',
  ]);
  assert.equal(conditional.bonuses.stealth_flat, 0,
    'target-specific key bonus must not become a universal Stealth bonus');
  assert.equal(conditional.conditional.length, 1);
}

class FakeUiImage {
  constructor(width, height, bgra) {
    this.width = width; this.height = height; this.bgra = bgra;
  }
  getPixel(x, y) {
    const o = (y * this.width + x) * 4;
    return [this.bgra[o + 2], this.bgra[o + 1], this.bgra[o]];
  }
}

function fakeUiFrame(region, options = {}) {
  const width = 640, height = 360;
  const bgra = Buffer.alloc(width * height * 4, 28);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      bgra[o] = 24 + ((x * 3 + y) % 17);
      bgra[o + 1] = 20 + ((x + y * 5) % 19);
      bgra[o + 2] = 18 + ((x * 2 + y * 3) % 23);
      bgra[o + 3] = 255;
    }
  }
  const [ox, oy, rw, rh] = region;
  const dx = options.dx || 0, dy = options.dy || 0;
  for (let y = 0; y < rh; y++) {
    for (let x = 0; x < rw; x++) {
      const u = ox + dx + x, v = oy + dy + y;
      if (u < 0 || v < 0 || u >= width || v >= height) continue;
      const o = (v * width + u) * 4;
      if (options.uniform) {
        bgra[o] = 90; bgra[o + 1] = 90; bgra[o + 2] = 90; bgra[o + 3] = 255;
      } else {
        const n = (x * 13 + y * 17 + ((x >> 2) * (y >> 1))) & 255;
        bgra[o] = n; bgra[o + 1] = (n * 37) & 255; bgra[o + 2] = (n * 91) & 255;
        bgra[o + 3] = 255;
      }
    }
  }
  return new FakeUiImage(width, height, bgra);
}

function test_ui_templates_only_cache_verified_controls() {
  const runner = require(path.join(ROOT, 'scripts', 'runner'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'melvor-ui-template-'));
  const region = [80, 90, 160, 60];
  const anchor = [160, 120];
  const image = fakeUiFrame(region);
  const afterOk = { active: { entity: 'Thieving', action: 'Farmer' } };
  const pb = {
    expect_entity: 'Thieving', match: ['Farmer'],
    ui_template: { skill: 'Thieving', action: 'Gated' },
  };
  try {
    // A failed verification or an entity-only verify (wrong action) is never
    // labelled as a successful sample.
    assert.equal(runner.maybeRecordUiTemplate(pb, afterOk, { image, region, anchor }, false,
      { root: tmp }), null);
    assert.equal(runner.maybeRecordUiTemplate(pb,
      { active: { entity: 'Thieving', action: 'Herbalist' } },
      { image, region, anchor }, true, { root: tmp }), null);
    assert.equal(fs.existsSync(uiTemplates.indexPath('Thieving', 'Gated', tmp)), false);

    const first = runner.maybeRecordUiTemplate(pb, afterOk, { image, region, anchor }, true,
      { root: tmp });
    assert.equal(first.added, true);
    const second = uiTemplates.record({
      skill: 'Thieving', action: 'Gated', image, region, anchor, root: tmp,
    });
    assert.equal(second.added, false, 'identical samples must be merged');
    assert.equal(second.count, 1);
    const index = uiTemplates.readIndex('Thieving', 'Gated', tmp);
    assert.equal(index.samples.length, 1);
    assert.equal(index.samples[0].confidence, 1);
    assert.equal(index.samples[0].validation, 'save-matched');
    assert.equal(index.samples[0].seen_count, 2);
    assert.ok(fs.existsSync(path.join(uiTemplates.dirFor('Thieving', 'Gated', tmp),
      index.samples[0].file)));

    const cached = uiTemplates.locate(image, 'Thieving', 'Gated', {
      root: tmp, fallback_anchor: anchor, fallback_region: region,
      search_margin: 16, min_score: 0.9,
    });
    assert.equal(cached.hit, true, JSON.stringify(cached));
    assert.ok(cached.score > 0.95, JSON.stringify(cached));
    assert.deepEqual(cached.xy, anchor);

    const shifted = fakeUiFrame(region, { dx: 5, dy: 4 });
    const moved = uiTemplates.locate(shifted, 'Thieving', 'Gated', {
      root: tmp, fallback_anchor: anchor, fallback_region: region,
      search_margin: 16, min_score: 0.9,
    });
    assert.equal(moved.hit, true, JSON.stringify(moved));
    assert.deepEqual(moved.offset, [5, 4]);
    assert.deepEqual(moved.xy, [anchor[0] + 5, anchor[1] + 4]);

    const wrong = fakeUiFrame(region, { uniform: true });
    const miss = uiTemplates.locate(wrong, 'Thieving', 'Gated', {
      root: tmp, fallback_anchor: [999, 888], fallback_region: region,
      search_margin: 16, min_score: 0.9,
    });
    assert.equal(miss.hit, false);
    assert.equal(miss.reason, 'low_score');
    assert.deepEqual(miss.xy, [999, 888]);
    const none = uiTemplates.locate(image, 'Thieving', 'Unknown', {
      root: tmp, fallback_anchor: [1, 2], fallback_region: region,
    });
    assert.equal(none.hit, false);
    assert.equal(none.reason, 'no_template');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function test_monster_kill_statistic_parser() {
  const rec = (id, kills) => {
    const key = Buffer.from(`MelvorBase:${id}`, 'latin1');
    const b = Buffer.alloc(8 + 1 + key.length);
    b.writeDoubleLE(kills, 0);
    b[8] = key.length;
    key.copy(b, 9);
    return b;
  };
  const entries = Buffer.concat([rec('Golbin', 12), rec('GiantChicken', 1136)]);
  const head = Buffer.from('xxMelvorBase:CombatEnemyKilled', 'latin1');
  const size = Buffer.alloc(4); size.writeInt32LE(entries.length, 0);
  const cnt = Buffer.alloc(4); cnt.writeInt32LE(2, 0);
  const buf = Buffer.concat([head, size, cnt, entries, Buffer.from('tail', 'latin1')]);
  assert.deepEqual(core.readMonsterKills(buf), { Golbin: 12, GiantChicken: 1136 });
  const badSize = Buffer.concat([head, Buffer.alloc(4), cnt, entries]);
  assert.deepEqual(core.readMonsterKills(badSize), {},
    'a corrupt byte-size must reject the whole record instead of half-reading it');
  assert.deepEqual(core.readMonsterKills(Buffer.from('no statistic here', 'latin1')), {});
}

function test_resolve_monster_and_ui_label() {
  const gd = require(path.join(ROOT, 'scripts', 'game_data_driver'));
  const zh = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'combat_ui_zh.json'), 'utf8')).monsters;
  const byId = gd.resolveMonster('Golbin');
  assert.equal(byId.monster_id, 'Golbin');
  assert.equal(byId.monster_zh, zh.Golbin);
  assert.equal(gd.resolveMonster(zh.Golbin).monster_id, 'Golbin');
  assert.equal(gd.resolveMonster('golbin').monster_id, 'Golbin');
  assert.equal(gd.resolveMonster('NoSuchMonster'), null);
}

function test_kill_goal_specs_and_progress() {
  const st = baseState();
  st.equipment.Equipment.Weapon = 'Steel2HSword'; // melee → default combat skill Attack
  st.monster_kills = { Golbin: 40 };
  let [node, err] = planner.buildFallback(['kill:Golbin:100'], st, PLANS, UI, { root: true });
  assert.ok(!err, err);
  assert.equal(node.type, 'kill');
  assert.equal(node.target, 'Attack');
  assert.equal(node.monster, 'Golbin');
  assert.equal(node.count, 100);
  assert.equal(node.start_count, 40, 'a root quantity stage snapshots its baseline immediately');

  // shorthand infers Ranged from a bow; fallback stages snapshot on activation
  const stR = baseState();
  stR.monster_kills = { Golbin: 40 };
  [node, err] = planner.buildFallback(['kill:Golbin:100'], stR, PLANS, UI);
  assert.ok(!err, err);
  assert.equal(node.target, 'Ranged');
  assert.equal(node.start_count, null);
  // explicit combat skill form
  [node, err] = planner.buildFallback(['kill:Ranged:Golbin:5'], stR, PLANS, UI);
  assert.ok(!err, err);
  assert.equal(node.target, 'Ranged');
  assert.equal(node.count, 5);
  for (const bad of [['kill:Golbin:0'], ['kill:Golbin:-3'], ['kill:Golbin:x'],
    ['kill:NoSuchMonster:5'], ['kill:Woodcutting:Golbin:5'], ['kill:Ranged']]) {
    const [, e] = planner.buildFallback(bad, stR, PLANS, UI);
    assert.ok(e, JSON.stringify(bad));
  }
  // a skill leveling stage still cannot be the final stage
  [, err] = planner.buildFallback(['kill:Golbin:5', 'skill:Fletching:40'], stR, PLANS, UI);
  assert.ok(err);

  // terminal kill goal completes without a fallback
  const killGoals = {
    target: 'Attack', goal_type: 'kill', monster: 'Golbin', monster_name: 'Golbin',
    target_count: 10, start_count: 40, label: '击杀 Golbin ×10', interrupt_unrelated: true,
  };
  let r = planner.resolveGoal(st, killGoals, PLANS);
  assert.equal(r.active.kind, 'kill');
  assert.equal(r.done, false);
  st.monster_kills.Golbin = 50;
  r = planner.resolveGoal(st, killGoals, PLANS);
  assert.equal(r.done, true);
  assert.equal(r.active, null);
  assert.equal(r.completed[0].kind, 'kill');
  let d = planner.decide(st, killGoals, PLANS, UI);
  assert.equal(d.mode, 'goal_done');
  st.active = { entity: 'Combat', action: 'Golbin' };
  d = planner.decide(st, killGoals, PLANS, UI);
  assert.ok(d.mode === 'idle_action' && d.action.intent === 'stop' &&
    d.action.playbook === 'attack', JSON.stringify(d));
  st.active = { entity: '', action: '' };

  // an active kill stage asks for the target monster's combat playbook
  const stK = baseState();
  stK.equipment.Equipment.Weapon = 'Steel2HSword';
  stK.skills = { Attack: { level: 37, xp: 1 }, Ranged: { level: 60, xp: 2 } };
  stK.monster_kills = { Golbin: 42 };
  const uiKill = structuredClone(UI);
  const best = {
    monster_id: 'Golbin', monster_name: 'Golbin', combat_level: 1, max_hp: 10,
    area_id: 'Cove', area_name: 'Cove', area_category: 'Combat Areas', area_index: 0,
    xp_per_hour: 100, can_idle: true,
  };
  uiKill.combatRecommendations = {
    Attack: { target: 'Attack', stance: 'Slash', weapon_stances: ['Slash', 'Block', 'Crush'],
      best, ranking: [best], unsafe: [], evaluated: 1 },
  };
  const activeKill = {
    target: 'Attack', goal_type: 'kill', monster: 'Golbin', monster_name: 'Golbin',
    target_count: 10, start_count: 40, label: '击杀 Golbin ×10', interrupt_unrelated: true,
  };
  let dk = planner.decide(stK, activeKill, PLANS, uiKill);
  assert.ok(dk.mode === 'idle_action' && dk.action.playbook === 'attack' &&
    dk.action.intent === 'train', JSON.stringify(dk));
  assert.equal(dk.goal.stage, 'kill');
  assert.equal(dk.goal.progress, 2);
  assert.equal(dk.goal.percent, 20);
  // without a recommendation for the exact monster, block instead of fighting another
  dk = planner.decide(stK, activeKill, PLANS, structuredClone(UI));
  assert.ok(dk.mode === 'blocked' && dk.blocked.kind === 'kill_unavailable', JSON.stringify(dk));
  const wrong = structuredClone(uiKill);
  wrong.combatRecommendations.Attack.best = { ...best, monster_id: 'GiantChicken', monster_name: 'GiantChicken' };
  dk = planner.decide(stK, activeKill, PLANS, wrong);
  assert.ok(dk.mode === 'blocked' && dk.blocked.kind === 'kill_unavailable', JSON.stringify(dk));
  // a kill stage needing another loadout switches the whole loadout first
  const killRanged = { ...activeKill, target: 'Ranged' };
  dk = planner.decide(stK, killRanged, PLANS, structuredClone(UI));
  assert.ok(dk.mode === 'idle_action' && dk.action.playbook === 'loadout:射手', JSON.stringify(dk));

  // intermediate kill stage: anchor the baseline when it becomes active, once
  const goals = {
    target: 'Ranged', target_level: 60, start_level: 20, start_xp: 5000,
    fallback: { type: 'kill', target: 'Attack', monster: 'Golbin', monster_name: 'Golbin',
      count: 10, start_count: null, label: '击杀 Golbin ×10' },
    interrupt_unrelated: true,
  };
  const st2 = baseState();
  st2.skills.Ranged = { level: 60, xp: 2.0 };
  st2.monster_kills = { Golbin: 70 };
  assert.equal(planner.anchorGoalSnapshots(goals, st2, PLANS), true);
  assert.equal(goals.fallback.start_count, 70);
  assert.equal(planner.anchorGoalSnapshots(goals, st2, PLANS), false,
    'anchoring must happen only once');
  st2.monster_kills.Golbin = 75;
  const view = planner.goalView(st2, planner.resolveGoal(st2, goals, PLANS), PLANS, UI);
  assert.equal(view.stage, 'kill');
  assert.equal(view.progress, 5);
  assert.equal(view.percent, 50);
  assert.equal(view.is_fallback, true);
}

function test_produce_goal_specs_and_progress() {
  const st = baseState();
  st.skills.Fletching = { level: 23, xp: 1 };
  st.bank.ArrowShaft = 425;
  let [node, err] = planner.buildFallback(
    ['produce:Fletching:ArrowShaft:100'], st, PLANS, UI, { root: true });
  assert.ok(!err, err);
  assert.equal(node.type, 'produce');
  assert.equal(node.target, 'Fletching');
  assert.equal(node.item, 'ArrowShaft');
  assert.equal(node.count, 100);
  assert.equal(node.start_count, 425);
  // short form derives the producer skill from the calibrated playbook
  [node, err] = planner.buildFallback(['produce:ArrowShaft:100'], st, PLANS, UI);
  assert.ok(!err, err);
  assert.equal(node.target, 'Fletching');
  assert.equal(node.start_count, null);
  for (const bad of [['produce:Fletching:ArrowShaft:0'], ['produce:Fletching:ArrowShaft:-1'],
    ['produce:Fletching:NoSuchItem:5'], ['produce:Ranged:Feathers:5'],
    ['produce:Fletching:ArrowShaft']]) {
    const [, e] = planner.buildFallback(bad, st, PLANS, UI);
    assert.ok(e, JSON.stringify(bad));
  }

  const goals = {
    target: 'Fletching', goal_type: 'produce', item: 'ArrowShaft',
    target_count: 100, start_count: 425, label: '制作 ArrowShaft ×100',
    interrupt_unrelated: true,
  };
  let d = planner.decide(st, goals, PLANS, UI);
  assert.ok(d.mode === 'idle_action' && d.action.playbook === 'fletching' &&
    d.action.item === 'ArrowShaft' && d.action.intent === 'produce', JSON.stringify(d));
  // ingredients come from the produced item's official recipe and scale with the order
  const logSupply = d.supplies.find(s => s.id === 'normal_log');
  assert.ok(logSupply && logSupply.need === 60, JSON.stringify(d.supplies));
  st.bank.ArrowShaft = 485;
  let view = planner.goalView(st, planner.resolveGoal(st, goals, PLANS), PLANS, UI);
  assert.equal(view.stage, 'produce');
  assert.equal(view.progress, 60);
  assert.equal(view.percent, 60);
  st.bank.ArrowShaft = 525;
  assert.equal(planner.resolveGoal(st, goals, PLANS).done, true);
  d = planner.decide(st, goals, PLANS, UI);
  assert.equal(d.mode, 'goal_done');
  // the producer action still running after completion must be stopped
  st.active = { entity: 'Fletching', action: 'Arrow Shaft' };
  d = planner.decide(st, goals, PLANS, UI);
  assert.ok(d.mode === 'idle_action' && d.action.intent === 'stop' &&
    d.action.playbook === 'fletching', JSON.stringify(d));

  // official level gate is checked at execution time, not goal-setting time
  const stLow = baseState();
  stLow.skills.Fletching = { level: 3, xp: 1 };
  stLow.bank.ArrowShaft = 0;
  const lowGoal = {
    target: 'Fletching', goal_type: 'produce', item: 'CopperArrows',
    target_count: 5, start_count: 0, interrupt_unrelated: true,
  };
  const low = planner.decide(stLow, lowGoal, PLANS, UI);
  assert.ok(low.mode === 'blocked' && low.blocked.kind === 'produce_unavailable' &&
    /Lv5/.test(low.blocked.message), JSON.stringify(low));

  // chain: completed skill → produce stage → terminal playbook
  const st2 = baseState();
  st2.skills.Ranged = { level: 60, xp: 2.0 };
  st2.skills.Fletching = { level: 30, xp: 1 };
  st2.bank.ArrowShaft = 100;
  const chain = {
    target: 'Ranged', target_level: 60, start_level: 20, start_xp: 5000,
    fallback: {
      type: 'produce', target: 'Fletching', item: 'ArrowShaft', count: 50,
      start_count: 100, label: '制作 ArrowShaft ×50',
      fallback: { type: 'playbook', playbook: 'cutting', item: 'NormalLog', label: '砍普通树' },
    },
    interrupt_unrelated: true,
  };
  let d2 = planner.decide(st2, chain, PLANS, UI);
  assert.ok(d2.mode === 'idle_action' && d2.action.playbook === 'fletching' &&
    d2.action.intent === 'produce', JSON.stringify(d2));
  assert.equal(d2.goal.completed[0].kind, 'skill');
  st2.bank.ArrowShaft = 150;
  st2.active = { entity: 'Fletching', action: 'Arrow Shaft' };
  d2 = planner.decide(st2, chain, PLANS, UI);
  assert.ok(d2.mode === 'idle_action' && d2.action.intent === 'stop' &&
    d2.action.playbook === 'fletching', JSON.stringify(d2));
  st2.active = { entity: '', action: '' };
  d2 = planner.decide(st2, chain, PLANS, UI);
  assert.ok(d2.mode === 'idle_action' && d2.action.playbook === 'cutting', JSON.stringify(d2));
}

function test_inject_dynamic_train_monster_filter() {
  const driver = require(path.join(ROOT, 'scripts', 'game_data_driver'));
  const recommend = require(path.join(ROOT, 'scripts', 'recommend_monster'));
  const oldRecommend = recommend.recommend;
  const ui = JSON.parse(JSON.stringify(UI));
  const tmp = mkTmp('_kill_recommend_');
  const seen = [];
  const best = {
    monster_id: 'Golbin', monster_name: 'Golbin', area_id: 'Cove', area_name: 'Cove',
    area_category: 'Combat Areas', area_index: 0, xp_per_hour: 10,
  };
  const fake = (target, options) => {
    seen.push({ target, options });
    return {
      source: 'x', build: 'b', target, stance: 'Slash',
      weapon_stances: ['Slash', 'Block', 'Crush'], best, ranking: [best],
    };
  };
  try {
    recommend.recommend = (target, state, verbose, options) => fake(target, options);
    const result = driver.injectDynamicTrain(
      ui, baseState(), 'Attack', tmp, { monster_ids: ['Golbin'] });
    assert.equal(seen.length, 1);
    assert.deepEqual(seen[0].options, { monster_ids: ['Golbin'] });
    assert.equal(result[1].best.monster_id, 'Golbin');
    assert.equal(ui.combatRecommendations.Attack.best.monster_id, 'Golbin');
    // reachable-filter miss must overwrite the previous recommendation
    recommend.recommend = (target) => ({
      source: 'x', build: 'b', target, stance: 'Slash', weapon_stances: [],
      best: null, ranking: [],
    });
    const none = driver.injectDynamicTrain(
      ui, baseState(), 'Attack', tmp, { monster_ids: ['Golbin'] });
    assert.equal(none[1].best, null);
    const rec = JSON.parse(fs.readFileSync(path.join(tmp, 'recommendation.json'), 'utf8'));
    assert.equal(rec.best, null);
    assert.equal(ui.combatRecommendations.Attack.best, null);
    // ordinary training keeps comparing every unlocked area/monster
    recommend.recommend = (target, state, verbose, options) => fake(target, options);
    driver.injectDynamicTrain(ui, baseState(), 'Attack', tmp);
    assert.deepEqual(seen[seen.length - 1].options, {});
  } finally {
    recommend.recommend = oldRecommend;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function test_combat_monster_filter_evaluates_only_requested_monster() {
  const { pathToFileURL } = require('node:url');
  const cm = await import(pathToFileURL(path.join(ROOT, 'scripts', 'choose_monster.mjs')).href);
  const input = {
    target: 'Attack',
    levels: { Attack: 37, Strength: 23, Defence: 39, Hitpoints: 40 },
    equipment: {
      Weapon: 'Steel2HSword', Offhand: 'Steel2HSword', Helmet: 'SteelHelmet',
      Torso: 'IronPlatebody', Legs: 'SteelPlatelegs', Boots: 'SteelBoots',
      Gloves: 'SteelGloves', Cape: 'HobgolbinChiefCape', Amulet: 'AmuletOfMelee',
      RingSlot1: 'SilverTopazRing',
    },
    bank: { MoonlightMinnow: 400 }, food: 'MoonlightMinnow', known_monsters: [],
    monster_ids: ['Golbin'],
  };
  const out = cm.evaluateMonsters(input);
  assert.ok(out.best && out.best.monster_id === 'Golbin', JSON.stringify(out.best));
  assert.ok(out.ranking.length >= 1 && out.ranking.every(r => r.monster_id === 'Golbin'),
    'monster_ids must filter every ranked row');
  const none = cm.evaluateMonsters({ ...input, monster_ids: ['NoSuchMonster'] });
  assert.equal(none.best, null);
}

function test_set_goals_cli_kill_and_produce() {
  const runner = require(path.join(ROOT, 'scripts', 'runner'));
  const scheduler = require(path.join(ROOT, 'scripts', 'scheduler'));
  const tmp = mkTmp('_set_goals_test_');
  const names = ['STATE', 'GOALS', 'STATUS', 'FAIL', 'LOG', 'SUMMARY', 'HISTORY', 'LOCK'];
  const saved = {};
  for (const n of names) saved[n] = runner[n];
  const oldInject = runner.gameDataDriver.injectDynamicTrain;
  const oldReadState = runner.core.readState;
  const oldSchedStatus = scheduler.getStatus;
  const oldLog = console.log;
  try {
    for (const n of names) runner[n] = path.join(tmp, n.toLowerCase());
    const st = baseState();
    st.equipment.Equipment.Weapon = 'Steel2HSword';
    st.skills.Fletching = { level: 20, xp: 1 };
    st.bank.ArrowShaft = 10;
    st.monster_kills = { Golbin: 7 };
    runner.core.readState = () => structuredClone(st);
    runner.gameDataDriver.injectDynamicTrain = () => {};
    scheduler.getStatus = () => ({ running: false });
    console.log = () => {};
    let rc = runner.main(['set-goals', '--kill', 'Golbin:5']);
    assert.equal(rc, 0);
    let goals = JSON.parse(fs.readFileSync(runner.GOALS, 'utf8'));
    assert.equal(goals.goal_type, 'kill');
    assert.equal(goals.target, 'Attack');
    assert.equal(goals.monster, 'Golbin');
    assert.equal(goals.target_count, 5);
    assert.equal(goals.start_count, 7);
    assert.equal(goals.fallback, null);
    rc = runner.main(['set-goals', '--produce', 'Fletching:ArrowShaft:20',
      '--then', 'playbook:cutting:NormalLog']);
    assert.equal(rc, 0);
    goals = JSON.parse(fs.readFileSync(runner.GOALS, 'utf8'));
    assert.equal(goals.goal_type, 'produce');
    assert.equal(goals.target, 'Fletching');
    assert.equal(goals.item, 'ArrowShaft');
    assert.equal(goals.target_count, 20);
    assert.equal(goals.start_count, 10);
    assert.equal(goals.fallback.type, 'playbook');
    // invalid or conflicting arguments are rejected without overwriting the goal
    rc = runner.main(['set-goals', '--kill', 'Golbin:0']);
    assert.equal(rc, 2);
    rc = runner.main(['set-goals', '--produce', 'Fletching:ArrowShaft:5',
      '--kill', 'Golbin:5']);
    assert.equal(rc, 2);
    rc = runner.main(['set-goals', 'Ranged', '--to', '50', '--kill', 'Golbin:5']);
    assert.equal(rc, 2);
    const after = JSON.parse(fs.readFileSync(runner.GOALS, 'utf8'));
    assert.equal(after.goal_type, 'produce');
    assert.equal(after.item, 'ArrowShaft');
  } finally {
    console.log = oldLog;
    for (const n of names) runner[n] = saved[n];
    runner.gameDataDriver.injectDynamicTrain = oldInject;
    runner.core.readState = oldReadState;
    scheduler.getStatus = oldSchedStatus;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function test_thieving_prefers_incomplete_loot_targets() {
  const loot = JSON.parse(fs.readFileSync(
    path.join(ROOT, 'scripts', 'game_data', 'thieving_loot.json'), 'utf8'));
  assert.equal(loot.schema, 1);
  assert.equal(Object.keys(loot.targets).length, 44);
  assert.deepEqual(loot.targets.Farmer.all,
    ['Potato', 'Onion', 'Lettuce', 'Wheat', 'Garlic', 'Corn', 'StrawHat', 'RanchersChestKeyHalfA']);
  assert.equal(loot.targets.BanditLeader.all.length, 14);

  const rec = (id, qty) => {
    const key = Buffer.from(`MelvorBase:${id}`, 'latin1');
    const b = Buffer.alloc(8 + 1 + key.length);
    b.writeDoubleLE(qty, 0);
    b[8] = key.length;
    key.copy(b, 9);
    return b;
  };
  const entries = Buffer.concat([rec('Potato', 12), rec('StrawHat', 1)]);
  const head = Buffer.from('xxMelvorBase:ThievingItemGained', 'latin1');
  const size = Buffer.alloc(4);
  size.writeInt32LE(entries.length, 0);
  const cnt = Buffer.alloc(4);
  cnt.writeInt32LE(2, 0);
  const buf = Buffer.concat([head, size, cnt, entries, Buffer.from('tail', 'latin1')]);
  assert.deepEqual(core.readThievingItemGained(buf), { Potato: 12, StrawHat: 1 });
  const badSize = Buffer.concat([head, Buffer.alloc(4), cnt, entries]);
  assert.deepEqual(core.readThievingItemGained(badSize), {},
    'a corrupt byte-size must reject the whole loot statistic');
  assert.deepEqual(core.readThievingItemGained(Buffer.from('no stat', 'latin1')), {});

  const belt = { Thieving: { Helmet: 'Balaclava', Tool: 'Lockpick', Utility1: 'ThugChiefRing' } };
  const st = {
    skills: {
      Thieving: { level: 57, xp: 0 },
      Hitpoints: { level: 43, xp: 0 },
    },
    toolbelts: belt,
    thieving_item_gained: {},
    bank: { MoonlightMinnow: 1000 },
    food: { default: 'MoonlightMinnow', loadouts: {}, skills: { Thieving: 'MoonlightMinnow' } },
  };
  const gained = {};
  for (const id of [...loot.targets.Farmer.all, ...loot.targets.Herbalist.all]) gained[id] = 1;
  st.thieving_item_gained = gained;
  const calibrated = new Set(Object.keys(UI.playbooks.thieving.actions));
  const pick = state => thievingPolicy.pickTrainingTarget(
    thievingPolicy.rankTargets(state, { calibrated }).filter(r => r.ui_calibrated));

  let best = pick(st);
  assert.equal(best.id, 'BanditFletcher',
    'the safe calibrated target with incomplete loot must beat completed-loot targets');
  assert.equal(best.loot_complete, false);
  assert.ok(best.missing_loot.length > 0);

  // High-damage targets are excluded by the survival gate even when their loot
  // is incomplete and their raw expected XP/h is higher.
  const ranked = thievingPolicy.rankTargets(st, { calibrated }).filter(r => r.ui_calibrated);
  for (const id of ['BanditLeader', 'BanditWoodcutter']) {
    const row = ranked.find(r => r.id === id);
    assert.equal(row.survival.safe, false, `${id} must be rejected by the survival gate`);
    assert.ok(row.survival.reasons.includes('one_hit_exceeds_auto_eat'),
      JSON.stringify(row.survival));
  }
  assert.ok(ranked.find(r => r.id === 'BanditLeader').xp_per_hour > best.xp_per_hour,
    'Bandit Leader still has the highest raw XP/h; only survival excludes it');

  // Once BanditFletcher's loot completes, every safe calibrated target is
  // complete; the fallback is the best safe target, never an unsafe one.
  for (const id of loot.targets.BanditFletcher.all) gained[id] = 2;
  best = pick(st);
  assert.equal(best.id, 'Farmer');
  assert.equal(best.loot_complete, true);
  assert.equal(best.survival.safe, true);

  // Without the lifetime gained map the legacy pure-XP ordering remains,
  // but still only among targets that pass the survival gate.
  const legacy = { ...st };
  delete legacy.thieving_item_gained;
  const legacyBest = pick(legacy);
  assert.equal(legacyBest.id, 'Farmer');
  assert.equal(legacyBest.loot_known, false);
  assert.equal(legacyBest.survival.safe, true);

  // Higher Hitpoints raises the auto-eat threshold above Bandit Leader's 165
  // damage (25% of 670 = 168), so the same target becomes selectable again.
  const tough = structuredClone(st);
  tough.skills.Hitpoints = { level: 67, xp: 0 };
  tough.thieving_item_gained = {};
  const toughBest = pick(tough);
  assert.equal(toughBest.id, 'BanditLeader');
  assert.equal(toughBest.survival.safe, true);
  assert.equal(toughBest.survival.auto_eat_threshold, 168);

  // Reset to all incomplete at normal HP for the action-resolution assertions.
  st.thieving_item_gained = {};
  const pb = skillPlaybooks.resolve(UI, 'thieving', { intent: 'train' }, st);
  assert.equal(pb.source.action, 'Farmer');
  assert.deepEqual(pb.match, ['Farmer']);

  const stopState = { ...st, active: { entity: 'Thieving', action: 'Bandit Leader' } };
  const stopPb = skillPlaybooks.resolve(UI, 'thieving', { intent: 'stop' }, stopState);
  assert.equal(stopPb.expect_idle, true);
  assert.deepEqual(
    stopPb.steps.filter(s => s.op === 'click').map(s => s.xy),
    [[45, 920], [340, 108], [527, 638], [493, 993]],
    'BanditLeader stop must navigate to the Bandit Encampment and scroll to its button');
}

function test_global_completion_report() {
  completionTests.run();
}

const TESTS = {
  ...require(path.join(ROOT, 'tests', 'test_survival')),
  test_global_completion_report,
  test_thieving_prefers_incomplete_loot_targets,
  test_monster_kill_statistic_parser,
  test_resolve_monster_and_ui_label,
  test_kill_goal_specs_and_progress,
  test_produce_goal_specs_and_progress,
  test_inject_dynamic_train_monster_filter,
  test_combat_monster_filter_evaluates_only_requested_monster,
  test_set_goals_cli_kill_and_produce,
  test_ammo_guard_flees_only_while_fighting,
  test_bank_equip_all_locates_label_and_equips_relative,
  test_all_25_skills_have_plan_or_manual_hint,
  test_busy_supply_actions,
  test_consumable_greedy_planner_and_icon_equip_playbook,
  test_consumable_greedy_uses_official_simulation,
  test_auto_ammo_supply_selection,
  test_dynamic_supply_water_levels,
  test_equip_ammo_uses_official_icon_selection,
  test_fallback_skill_chain,
  test_food_uses_skill_specific_slot,
  test_goal_chain_specs_and_progress,
  test_magic_food_supply_and_combat_safety,
  test_magic_rune_supply_chain_and_safety,
  test_all_hp_consuming_skills_have_food_safety,
  test_food_policy_selects_best_and_switches_slot,
  test_cooking_actions_reset_category_and_scroll_before_recipe,
  test_fishing_actions_explicitly_select_subspots,
  test_idle_chain_never_blocked,
  test_icon_templates_pick_only_the_identified_item,
  test_legacy_goal_still_trains_without_level,
  test_legacy_windows_scheduler_removed,
  test_loadout_dynamic_templates_and_auto_switch,
  test_native_scheduler_keeps_timer_after_tick_failure,
  test_native_scheduler_uses_node_timers_and_persists_status,
  test_headless_scheduler_start_and_run_disabled,
  test_no_blocked_anywhere,
  test_official_recipe_dependencies,
  test_supply_graph_expands_without_handwritten_intermediates,
  test_ranged_bow_candidates_come_from_official_weapon_types,
  test_training_inputs_are_derived_from_selected_recipe,
  test_plan_integrity,
  test_remaining_explicit_choices_are_allowlisted,
  test_auto_equipment_is_limited_to_whole_loadouts_and_ammo,
  test_skill_parser_ignores_duplicate_experience_blocks,
  test_unfinished_target_recovers_from_stale_fallback,
  test_preferred_monster_switch,
  test_combat_playbook_uses_ocr_localized_area_and_monster,
  test_combat_ui_localization_covers_all_evaluated_cards,
  test_strength_recommendation_compares_all_areas,
  test_strength_recommendation_is_written_for_preferred_monster_switch,
  test_dynamic_stance_execution_uses_solver_result_and_localization,
  test_recommendation_stance_respects_weapon_type,
  test_combat_simulator_applies_enemy_armour,
  test_runtime_files_use_gitignored_runtime_dir,
  test_runner_verify_requires_exact_ammo_and_preserves_other_equipment,
  test_self_repair_archives_one_time_legacy_equip_failure,
  test_self_repair_records_unknown_error_without_blind_reset,
  test_self_repair_restores_icon_equip_and_records_capture_failure,
  test_skill_playbook_resolution_engine,
  test_supply_fallback,
  test_target_level_stops_running_training,
  test_target_level_switches_to_playbook_fallback,
  test_thieving_plan_trains_and_falls_back_to_maple,
  test_thieving_toolbelt_parse_and_dynamic_policy,
  test_tick_catches_action_exception_and_persists_error_state,
  test_death_modal_auto_revive,
  test_melee_stance_ocr_uses_visible_label_not_fixed_coordinate,
  test_ocr_scroll_click_finds_offscreen_label_and_fails_closed,
  test_tick_retries_after_repeated_failure,
  test_tick_outer_exception_updates_status_and_releases_lock,
  test_ui_templates_only_cache_verified_controls,
  test_verify_loadout_requires_weapon_kind,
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
