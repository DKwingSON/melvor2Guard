#!/usr/bin/env python3
"""Build the training playbook at runtime from official game data + save state.

No monster choice, monster level gate or per-monster coordinate is stored in
plans.json. This module asks recommend_monster (which evaluates every monster
with the combat formulas synced from melvor2.com) for the optimal safe target,
then maps its official area/monster list index onto the combat selector UI.
"""
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
import recommend_monster

STATE = os.path.join(ROOT, 'state')

# Combat selector layout constants (measured UI geometry, not a monster table):
# area list: first area y=372, row step 43; monster list: first row y=328 (top),
# row step 208, 6 wheel notches shift ~374px (62.333px/notch), fight button x=1701.
LAYOUT = {
    'area_first_y': 372, 'area_step': 43,
    'monster_first_y': 328, 'monster_step': 208,
    'wheel_notches': 6, 'wheel_shift': 374.0, 'fight_x': 1701,
}


def official_tables():
    return recommend_monster.official_tables()


def area_positions():
    """Combat areas that actually contain monsters, in official data order —
    matches the in-game combat area selector order."""
    manifest, _, _ = official_tables()
    src = open(os.path.join(HERE, 'game_data', manifest['combat_module']), encoding='utf-8').read()
    import re
    blocks = [json.loads(m.group(1)) for m in re.finditer(r'JSON\.parse\(`(\[.*?\])`\)', src, re.S)]
    areas = next(b for b in blocks if b and 'enemies' in b[0])
    combat = [a for a in areas if a.get('type') == 'CombatArea' and (a.get('enemies') or [])]
    return {a['id']: i for i, a in enumerate(combat)}, combat


def build_train_playbook(best, base=None):
    pos, _ = area_positions()
    area_y = LAYOUT['area_first_y'] + pos.get(best['area_id'], 0) * LAYOUT['area_step']
    idx = int(best['area_index'])
    scroll = 0 if idx <= 1 else LAYOUT['wheel_notches']
    monster_y = round(LAYOUT['monster_first_y'] + LAYOUT['monster_step'] * idx
                      - (LAYOUT['wheel_shift'] / LAYOUT['wheel_notches']) * scroll)
    steps = [
        {'op': 'click', 'xy': [45, 244], 'wait': 1.0},          # sidebar: Ranged
    ] + [
        {'op': 'click', 'xy': [795, 988], 'wait': 0.15} for _ in range(5)
    ] + [
        {'op': 'click', 'xy': [795, 988], 'wait': 0.4},         # eat to full HP
        {'op': 'click', 'xy': [1160, 995], 'wait': 1.2},        # "No Area Selected"
        {'op': 'click', 'xy': [915, 148], 'wait': 0.8},         # Combat Areas tab
        {'op': 'click', 'xy': [480, area_y], 'wait': 0.8},      # target area
        {'op': 'move', 'xy': [1400, 500], 'wait': 0.15},
        {'op': 'wheel', 'xy': [1400, 500], 'notches': 20, 'gap': 0.04, 'wait': 0.4},
    ]
    if scroll:
        steps.append({'op': 'wheel', 'xy': [1400, 500], 'notches': -scroll,
                      'gap': 0.08, 'wait': 0.5})
    steps.append({'op': 'click', 'xy': [LAYOUT['fight_x'], monster_y], 'wait': 0.4})
    pb = dict(base or {})
    pb.update({
        'label': '远程·数据驱动自动开战：%s → %s (lv%s, %s XP/h)' % (
            best['area_name'], best['monster_name'], best['combat_level'], best['xp_per_hour']),
        'expect_entity': 'Combat',
        'match': [best['monster_id'], best['monster_name']],
        'steps': steps,
        'source': {'url': 'https://melvor2.com/zh/', 'build': recommend_monster.official_tables()[0]['build'],
                   'monster_id': best['monster_id'], 'area_id': best['area_id'],
                   'area_index': best['area_index'], 'xp_per_hour': best['xp_per_hour'],
                   'kill_time_s': best['kill_time_s'], 'enemy_dps': best['enemy_dps'],
                   'can_idle': best['can_idle'], 'idle_verdict': best['idle_verdict'],
                   'stance': 'Accurate'},
    })
    return pb


def inject_dynamic_train(ui_map, st, target=None):
    """Populate `train_Ranged_auto` (and write state/recommendation.json)."""
    pbs = (ui_map or {}).get('playbooks', {})
    goals_path = os.path.join(STATE, 'goals.json')
    if target is None and os.path.exists(goals_path):
        try:
            target = json.load(open(goals_path, encoding='utf-8')).get('target')
        except Exception:
            target = None
    target = target or 'Ranged'
    key = 'train_%s_auto' % target
    if key not in pbs:
        return ui_map, None
    try:
        out = recommend_monster.recommend(target, st)
        best = out.get('best')
        if best:
            pbs[key] = build_train_playbook(best, pbs.get(key))
            rec = {'updated': __import__('datetime').datetime.now().strftime('%Y-%m-%d %H:%M:%S'),
                   'source': out['source'], 'build': out['build'], 'target': target,
                   'stance': out['stance'], 'best': best,
                   'ranking': out['ranking'][:10], 'evaluated': out['evaluated']}
            os.makedirs(STATE, exist_ok=True)
            with open(os.path.join(STATE, 'recommendation.json'), 'w', encoding='utf-8') as f:
                json.dump(rec, f, ensure_ascii=False, indent=2)
            return ui_map, rec
    except Exception as e:
        print('[WARN] dynamic train recommendation failed: %s' % e, file=sys.stderr)
    return ui_map, None
