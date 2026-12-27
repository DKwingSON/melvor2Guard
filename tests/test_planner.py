"""Offline decision tests for planner.decide (no game/save access needed).

Run: python tests/test_planner.py
Asserts the recursive supply graph (needs derived from official recipes),
busy handling and the "never blocked when idle with a configured chain"
invariant.
"""
import copy
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'scripts'))

import planner  # noqa: E402
import recipe_data  # noqa: E402

GOALS = {'target': 'Ranged', 'interrupt_unrelated': True}
PLANS = planner.load_plans()
UI = planner.load_ui_map()
PBS = UI['playbooks']

GOOD_BANK = {
    'CopperArrows': 0, 'HeadlessArrows': 1271, 'Feathers': 1090, 'ArrowShaft': 425,
    'NormalLog': 1196, 'CopperArrowtips': 726, 'CopperBar': 4449, 'CopperOre': 9126,
    'NormalBow': 26, 'OakBow': 34, 'Perch': 860, 'RawPerch': 421, 'Bowstring': 132,
}


def base_state(bank=None, active=None, quiver=300, ammo_item='CopperArrows'):
    b = copy.deepcopy(GOOD_BANK)
    b.update(bank or {})
    return {
        'alive': True, 'age_s': 3.0,
        'active': active or {'entity': '', 'action': ''},
        'bank': b,
        'equipment': {'Equipment': {'Ammo': ammo_item, 'Weapon': 'NormalBow'},
                      'Loadout1': {}, 'Loadout2': {}},
        'equipment_counts': {'Equipment': {'Ammo': float(quiver)}},
        'skills': {'Ranged': {'level': 20, 'xp': 5000.0}},
        'food': {'default': 'Perch', 'loadouts': {}},
    }


def decide(state, plans=None):
    return planner.decide(state, GOALS, plans or PLANS, UI)


def action_of(state, plans=None):
    d = decide(state, plans)
    return d['mode'], (d.get('action') or {}).get('playbook')


def test_plan_integrity():
    for tname, t in PLANS['skills'].items():
        for r in t.get('supplies', []):
            rid = r['id']
            assert 'needs' not in r, \
                '%s/%s still has a hand-written needs list; it must come from official recipes' % (tname, rid)
            if r.get('playbook'):
                assert r['playbook'] in PBS, '%s/%s missing playbook %s' % (tname, rid, r['playbook'])
            if r.get('stop_playbook'):
                assert r['stop_playbook'] in PBS, '%s/%s missing stop %s' % (tname, rid, r['stop_playbook'])
            if r.get('kind') == 'food':
                for food, rec in (r.get('recipes') or {}).items():
                    for k in ('cook', 'fish'):
                        if rec.get(k):
                            assert rec[k] in PBS, 'food %s missing %s' % (food, rec[k])
                    assert 'raw' not in rec, 'food %s raw ingredient must come from the official recipe' % food
    tr = PLANS['skills']['Ranged']['train']
    assert tr['playbook'] == 'train_Ranged_auto', 'train must use data-driven playbook'
    assert not tr.get('tiers'), 'hardcoded monster tiers must be removed'
    assert tr['playbook'] in PBS
    for name, pb in PBS.items():
        if pb.get('_dynamic'):
            continue  # generated at runtime from official game data
        assert pb.get('steps'), 'empty playbook %s' % name
        for st in pb['steps']:
            if st.get('op') in ('click', 'move', 'wheel', 'longpress'):
                x, y = st['xy']
                assert 0 <= x <= 1920 and 0 <= y <= 1080, '%s step out of screen: %s' % (name, st)
        if pb.get('expect_idle'):
            assert pb.get('steps'), name


def test_idle_chain_never_blocked():
    # Each deficiency must map to a concrete playbook (never blocked).
    cases = [
        ({'quiver': 150, 'bank': {'CopperArrows': 0}}, 'craft_CopperArrows'),
        ({'quiver': 150, 'bank': {'CopperArrows': 0, 'HeadlessArrows': 0}}, 'craft_HeadlessArrows'),
        ({'quiver': 150, 'bank': {'CopperArrows': 0, 'HeadlessArrows': 0, 'ArrowShaft': 0}}, 'craft_ArrowShafts'),
        ({'quiver': 150, 'bank': {'CopperArrows': 0, 'HeadlessArrows': 0, 'ArrowShaft': 0, 'NormalLog': 0}}, 'cut_NormalLog'),
        ({'quiver': 150, 'bank': {'CopperArrows': 0, 'CopperArrowtips': 0}}, 'craft_CopperArrowtips'),
        ({'quiver': 150, 'bank': {'CopperArrows': 0, 'CopperArrowtips': 0, 'CopperBar': 0}}, 'craft_CopperBar'),
        ({'quiver': 150, 'bank': {'CopperArrows': 0, 'CopperArrowtips': 0, 'CopperBar': 0, 'CopperOre': 0}}, 'mine_CopperOre'),
        ({'quiver': 300, 'bank': {'Feathers': 0}}, 'hunt_Feathers'),
        ({'quiver': 300, 'bank': {'HeadlessArrows': 0, 'Feathers': 0}}, 'hunt_Feathers'),
        ({'quiver': 300, 'bank': {'ArrowShaft': 0, 'NormalLog': 0}}, 'cut_NormalLog'),
        ({'quiver': 150, 'bank': {'CopperArrows': 200}}, 'equip_ammo'),
        ({'quiver': 300}, 'train_Ranged_auto'),
    ]
    for kw, expected in cases:
        kw = dict(kw)
        st = base_state(bank=kw.pop('bank', None), quiver=kw.pop('quiver', 300))
        mode, pb = action_of(st)
        assert mode == 'idle_action', (kw, mode, pb)
        assert pb == expected, 'expected %s got %s (%s)' % (expected, pb, mode)


def test_official_recipe_dependencies():
    # The graph comes from the synced official calculator tables, not plans.json.
    recipes = recipe_data.load_recipes()
    assert recipes, 'scripts/game_data/recipes.json is missing recipes'
    idx = recipe_data.index_by_output(recipes)
    assert [(i['item'], i['quantity']) for i in idx['CopperArrows']['ingredients']] == [
        ('CopperArrowtips', 4), ('HeadlessArrows', 4)], idx['CopperArrows']
    assert [(i['item'], i['quantity']) for i in idx['NormalBow']['ingredients']] == [
        ('NormalLog', 2), ('Bowstring', 1)], idx['NormalBow']

    d = decide(base_state())
    needs = {s['id']: s['needs'] for s in d['supplies']}
    assert needs['arrows'] == ['copper_arrowtips', 'headless_arrows'], needs['arrows']
    assert needs['headless_arrows'] == ['arrow_shafts', 'feathers'], needs['headless_arrows']
    assert needs['arrow_shafts'] == ['normal_logs'], needs['arrow_shafts']
    assert needs['feathers'] == [], needs['feathers']
    assert needs['normal_logs'] == [], needs['normal_logs']
    assert needs['copper_arrowtips'] == ['copper_bar'], needs['copper_arrowtips']
    assert needs['copper_bar'] == ['copper_ore'], needs['copper_bar']
    assert needs['copper_ore'] == [], needs['copper_ore']
    # Bowstring has no supply rule in the plan; only covered ingredients link.
    assert needs['bow'] == ['normal_logs'], needs['bow']
    food = next(s for s in d['supplies'] if s['id'] == 'food')
    assert food['raw'] == 'RawPerch', food  # derived from official Cooking recipe

    # Every derived edge must point to a real rule of the same skill.
    for tname, t in PLANS['skills'].items():
        rules = t.get('supplies', [])
        ids = {r['id'] for r in rules}
        derived = recipe_data.derive_supply_needs(rules, recipes)
        for rid, deps in derived.items():
            for dep in deps:
                assert dep in ids, '%s/%s derived unknown dependency %s' % (tname, rid, dep)


def test_busy_supply_actions():
    cases = [
        ({'entity': 'Woodcutting', 'action': 'Normal Tree'}, {'NormalLog': 10}, 'busy_ok', None),
        ({'entity': 'Woodcutting', 'action': 'Normal Tree'}, {'NormalLog': 500}, 'idle_action', 'stop_woodcutting'),
        ({'entity': 'Mining', 'action': 'Copper Ore'}, {'CopperOre': 10}, 'busy_ok', None),
        ({'entity': 'Mining', 'action': 'Copper Ore'}, {'CopperOre': 500}, 'idle_action', 'stop_mining'),
        ({'entity': 'Fletching', 'action': 'Copper Arrowtips'}, {'CopperArrowtips': 100}, 'busy_ok', None),
        ({'entity': 'Fletching', 'action': 'Copper Arrowtips'}, {'CopperArrowtips': 500}, 'idle_action', 'stop_smithing'),
        ({'entity': 'Smithing', 'action': 'Copper Bar'}, {'CopperBar': 10}, 'busy_ok', None),
        ({'entity': 'Fletching', 'action': 'Copper Arrows', 'quiver': 150}, {'CopperArrows': 0}, 'busy_ok', None),
        ({'entity': 'Fletching', 'action': 'Arrow Shaft'}, {'ArrowShaft': 50}, 'busy_ok', None),
        ({'entity': 'Fletching', 'action': 'Headless Arrow'}, {'HeadlessArrows': 50}, 'busy_ok', None),
        ({'entity': 'Combat', 'action': 'Giant Chicken', 'quiver': 300}, {'Feathers': 100}, 'busy_ok', None),
        ({'entity': 'Combat', 'action': 'Giant Chicken', 'quiver': 300}, {'Feathers': 500}, 'idle_action', 'flee_combat'),
        ({'entity': 'Combat', 'action': 'Hobgolbin'}, {}, 'busy_ok', None),
    ]
    for active, bank, exp_mode, exp_pb in cases:
        st = base_state(bank=bank)
        st['active'] = {'entity': active['entity'], 'action': active['action']}
        if 'quiver' in active:
            st['equipment_counts']['Equipment']['Ammo'] = float(active['quiver'])
        mode, pb = action_of(st)
        assert mode == exp_mode and pb == exp_pb, (active, mode, pb)
        if exp_mode == 'busy_ok' and active['action'] == 'Giant Chicken' and bank.get('Feathers', 240) < 240:
            d = decide(st)
            assert '正在补齐 羽毛' in d['message'], d['message']


def test_no_blocked_anywhere():
    # Sweep each single-resource shortage on the live-shaped state: no 'blocked'.
    keys = ['CopperArrows', 'HeadlessArrows', 'Feathers', 'ArrowShaft', 'NormalLog',
            'CopperArrowtips', 'CopperBar', 'CopperOre', 'Perch', 'RawPerch']
    for k in keys:
        st = base_state(bank={k: 0}, quiver=150 if k == 'CopperArrows' else 300)
        d = decide(st)
        assert d['mode'] in ('idle_action', 'busy_ok'), (k, d['mode'], d['message'])
        assert d.get('action') and d['action'].get('playbook') in PBS, (k, d.get('action'))
    # bow missing and no logs: woodcutting first, never blocked
    st = base_state(bank={'NormalBow': 0, 'OakBow': 0, 'NormalLog': 0}, quiver=300)
    for g in st['equipment'].values():
        g.pop('Weapon', None)
    st['equipment_counts']['Equipment'].pop('Weapon', None)
    d = decide(st)
    assert d['mode'] == 'idle_action' and d['action']['playbook'] == 'cut_NormalLog', d
    # food missing: cook if raw exists, fish otherwise
    st = base_state(bank={'Perch': 0, 'RawPerch': 50}, quiver=300)
    assert action_of(st) == ('idle_action', 'cook_Perch')
    st = base_state(bank={'Perch': 0, 'RawPerch': 0}, quiver=300)
    assert action_of(st) == ('idle_action', 'fish_Perch')
    st = base_state(active={'entity': 'Fishing', 'action': 'Dock Waters'}, bank={'Perch': 0, 'RawPerch': 10}, quiver=300)
    assert decide(st)['mode'] == 'busy_ok'


def test_ammo_guard_flees_only_while_fighting():
    st = base_state(bank={'CopperArrows': 0}, quiver=150)
    st['active'] = {'entity': 'Combat', 'action': 'Hobgolbin'}
    d = decide(st)
    assert d['mode'] == 'idle_action' and d['action']['playbook'] == 'flee_combat', d
    # same ammo, idle: goes crafting instead of fleeing
    st['active'] = {'entity': '', 'action': ''}
    assert action_of(st) == ('idle_action', 'craft_CopperArrows')


def test_preferred_monster_switch():
    pref = {'monster_id': 'JackOLantern', 'monster_name': 'Jack O Lantern',
            'area_name': 'Corrupted Farmlands', 'xp_per_hour': 8338}
    st = base_state()
    st['active'] = {'entity': 'Combat', 'action': 'Hobgolbin'}
    d = planner.decide(st, GOALS, PLANS, UI, preferred_monster=pref)
    assert d['mode'] == 'idle_action' and d['action']['playbook'] == 'flee_combat', d
    assert d['action']['then']['playbook'] == 'train_Ranged_auto', d
    # Save uses the display name with spaces; normalized match must avoid loops.
    st['active'] = {'entity': 'Combat', 'action': 'Jack O Lantern'}
    d = planner.decide(st, GOALS, PLANS, UI, preferred_monster=pref)
    assert d['mode'] == 'busy_ok', d
    st['active'] = {'entity': 'Combat', 'action': 'JackOLantern'}
    d = planner.decide(st, GOALS, PLANS, UI, preferred_monster=pref)
    assert d['mode'] == 'busy_ok', d


def level_goals(fallback, target='Ranged', target_level=60):
    return {'target': target, 'target_level': target_level,
            'start_level': 20, 'start_xp': 5000.0,
            'fallback': fallback, 'interrupt_unrelated': True}


def test_goal_chain_specs_and_progress():
    st = base_state()
    fb, err = planner.build_fallback(['playbook:cut_NormalLog'], st, PLANS, UI)
    assert err is None and fb['type'] == 'playbook' and fb['playbook'] == 'cut_NormalLog', fb
    # a leveling requirement without a fallback task must be rejected
    _, err = planner.build_fallback([], st, PLANS, UI)
    assert err, 'missing fallback must be rejected'
    # another leveling goal alone cannot terminate the chain
    _, err = planner.build_fallback(['skill:Fletching:40'], st, PLANS, UI)
    assert err, 'skill fallback without terminal task must be rejected'
    # chain: another skill to a level, then a terminal task
    fb, err = planner.build_fallback(['skill:Fletching:40', 'playbook:cut_NormalLog'], st, PLANS, UI)
    assert err is None and fb['type'] == 'skill' and fb['target'] == 'Fletching', fb
    assert fb['fallback']['type'] == 'playbook' and fb['fallback']['playbook'] == 'cut_NormalLog', fb
    # supply maintenance fallback
    fb, err = planner.build_fallback(['supply:Ranged:arrows'], st, PLANS, UI)
    assert err is None and fb['type'] == 'supply' and fb['rule'] == 'arrows', fb
    for bad in (['playbook:nope'], ['supply:Ranged:nope'],
                ['skill:Nope:40', 'playbook:cut_NormalLog'],
                ['playbook:cut_NormalLog', 'supply:Ranged:arrows']):
        _, err = planner.build_fallback(bad, st, PLANS, UI)
        assert err, bad
    import core
    p = planner.progress_info(st, 'Ranged', 60, 20, 5000.0)
    assert p['percent'] is not None and 0 <= p['percent'] <= 100, p
    st['skills']['Ranged'] = {'level': 60, 'xp': core.XP_TABLE[60]}
    assert planner.progress_info(st, 'Ranged', 60, 20, 5000.0)['percent'] == 100.0
    sp = planner.save_progress(st)
    assert sp['max_total_level'] == len(st['skills']) * 99 and sp['percent'] > 0, sp


def test_target_level_switches_to_playbook_fallback():
    goals = level_goals({'type': 'playbook', 'playbook': 'cut_NormalLog', 'label': '持续砍普通树'})
    st = base_state()
    st['skills']['Ranged'] = {'level': 59, 'xp': 1.0}
    d = planner.decide(st, goals, PLANS, UI)
    assert d['mode'] == 'idle_action' and d['action']['playbook'] == 'train_Ranged_auto', d
    assert d['goal']['stage'] == 'skill' and d['goal']['percent'] is not None, d['goal']

    st['skills']['Ranged'] = {'level': 60, 'xp': 2.0}
    d = planner.decide(st, goals, PLANS, UI)
    assert d['mode'] == 'idle_action' and d['action']['playbook'] == 'cut_NormalLog', d
    assert d['target'] == '' and d['goal']['stage'] == 'playbook', d
    assert d['goal']['completed'][0]['target'] == 'Ranged', d['goal']

    st['active'] = {'entity': 'Woodcutting', 'action': 'Normal Tree'}
    d = planner.decide(st, goals, PLANS, UI)
    assert d['mode'] == 'busy_ok' and '保底任务执行中' in d['message'], d


def test_target_level_stops_running_training():
    goals = level_goals({'type': 'playbook', 'playbook': 'cut_NormalLog'})
    st = base_state()
    st['skills']['Ranged'] = {'level': 60, 'xp': 2.0}
    st['active'] = {'entity': 'Combat', 'action': 'Jack O Lantern'}
    d = planner.decide(st, goals, PLANS, UI)
    assert d['mode'] == 'idle_action' and d['action']['playbook'] == 'flee_combat', d
    assert d['pending']['playbook'] == 'cut_NormalLog', d
    st['active'] = {'entity': '', 'action': ''}
    d = planner.decide(st, goals, PLANS, UI)
    assert d['mode'] == 'idle_action' and d['action']['playbook'] == 'cut_NormalLog', d


def test_fallback_skill_chain():
    goals = level_goals({
        'type': 'skill', 'target': 'Fletching', 'target_level': 30,
        'fallback': {'type': 'playbook', 'playbook': 'cut_NormalLog'},
    })
    st = base_state()
    st['skills']['Ranged'] = {'level': 60, 'xp': 2.0}
    st['skills']['Fletching'] = {'level': 10, 'xp': 0.0}
    d = planner.decide(st, goals, PLANS, UI)
    assert d['mode'] == 'idle_action' and d['action']['playbook'] == 'craft_HeadlessArrows', d
    assert d['target'] == 'Fletching' and d['goal']['is_fallback'], d['goal']

    st['skills']['Fletching'] = {'level': 30, 'xp': 0.0}
    d = planner.decide(st, goals, PLANS, UI)
    assert d['mode'] == 'idle_action' and d['action']['playbook'] == 'cut_NormalLog', d


def test_supply_fallback():
    goals = level_goals({'type': 'supply', 'skill': 'Ranged', 'rule': 'arrows'})
    st = base_state()
    st['skills']['Ranged'] = {'level': 60, 'xp': 2.0}
    d = planner.decide(st, goals, PLANS, UI)
    assert d['mode'] == 'maintenance_ok', d
    assert d['goal']['stage'] == 'supply' and d['goal']['rule'] == 'arrows', d['goal']

    st = base_state(bank={'CopperArrows': 0}, quiver=150)
    st['skills']['Ranged'] = {'level': 60, 'xp': 2.0}
    d = planner.decide(st, goals, PLANS, UI)
    assert d['mode'] == 'idle_action' and d['action']['playbook'] == 'craft_CopperArrows', d
    st['active'] = {'entity': 'Fletching', 'action': 'Copper Arrows'}
    d = planner.decide(st, goals, PLANS, UI)
    assert d['mode'] == 'busy_ok' and '正在补齐' in d['message'], d
    st['active'] = {'entity': 'Fletching', 'action': 'Copper Arrows'}
    st['equipment_counts']['Equipment']['Ammo'] = 300.0
    d = planner.decide(st, goals, PLANS, UI)
    assert d['mode'] == 'idle_action' and d['action']['playbook'] == 'stop_fletching', d


def test_legacy_goal_still_trains_without_level():
    st = base_state()
    st['skills']['Ranged'] = {'level': 60, 'xp': 2.0}
    d = planner.decide(st, GOALS, PLANS, UI)
    assert d['mode'] == 'idle_action' and d['action']['playbook'] == 'train_Ranged_auto', d
    assert d['goal']['stage'] == 'skill' and d['goal']['target_level'] is None, d['goal']
    # legacy/corrupt goal without fallback reaching its level is an explicit error,
    # never silent idle and never a loop
    d = planner.decide(st, {'target': 'Ranged', 'target_level': 60}, PLANS, UI)
    assert d['mode'] == 'blocked' and d['blocked']['kind'] == 'fallback_config', d


def test_scheduler_hidden_launcher():
    import runner
    wrapper = runner.build_scheduler_wrapper()
    assert '@echo off' in wrapper
    assert '"%PY%" "%ROOT%\\scripts\\runner.py" tick --quiet >> "%ROOT%\\state\\tick.log" 2>&1' in wrapper
    vbs = runner.build_hidden_launcher()
    vbs.encode('ascii')  # pure ASCII: repo root is resolved at runtime, not hardcoded
    assert 'WScript.ScriptFullName' in vbs
    assert 'run_tick.cmd' in vbs
    assert 'sh.Run cmd, 0, False' in vbs
    action = runner.build_scheduler_command(r'some dir\scripts\run_tick_hidden.vbs')
    assert action.startswith('wscript.exe //B //Nologo "')
    assert action.endswith(r'some dir\scripts\run_tick_hidden.vbs"')


def test_scheduler_install_uses_hidden_entry():
    import shutil
    import types
    import uuid
    import runner
    tmp = os.path.join(runner.ROOT, '_sched_test_' + uuid.uuid4().hex[:8])
    os.makedirs(tmp)
    scripts_dir = os.path.join(tmp, 'scripts')
    state_dir = os.path.join(tmp, 'state')
    os.makedirs(scripts_dir)
    os.makedirs(state_dir)
    calls = []
    saved = (runner.HERE, runner.SCHED, runner.LOG, runner._run_schtasks)
    runner.HERE = scripts_dir
    runner.SCHED = os.path.join(state_dir, 'scheduler.json')
    runner.LOG = os.path.join(state_dir, 'log.jsonl')
    runner._run_schtasks = lambda *a: (calls.append(a), (0, ''))[1]
    try:
        rc = runner.cmd_install_scheduler(types.SimpleNamespace(minutes='5', name='MelvorTest'))
        vbs_path = os.path.join(scripts_dir, 'run_tick_hidden.vbs')
        with open(vbs_path, encoding='ascii') as f:
            vbs = f.read()
        with open(os.path.join(scripts_dir, 'run_tick.cmd'), encoding='ascii') as f:
            cmd = f.read()
        info = runner.read_json(runner.SCHED) or {}
    finally:
        runner.HERE, runner.SCHED, runner.LOG, runner._run_schtasks = saved
        shutil.rmtree(tmp, ignore_errors=True)
    assert rc == 0
    assert calls
    create = calls[0]
    assert create[:4] == ('/Create', '/TN', 'MelvorTest', '/TR')
    assert create[4] == 'wscript.exe //B //Nologo "%s"' % vbs_path
    assert '/SC' in create and '/MO' in create and create[create.index('/MO') + 1] == '5'
    assert 'tick --quiet' in cmd and 'run_tick.cmd' in vbs
    assert info.get('command') == 'scripts/run_tick_hidden.vbs'
    assert info.get('wrapper') == 'scripts/run_tick.cmd'


if __name__ == '__main__':
    fns = [v for k, v in sorted(globals().items()) if k.startswith('test_') and callable(v)]
    for fn in fns:
        fn()
        print('PASS', fn.__name__)
    print('ALL %d TESTS PASSED' % len(fns))
