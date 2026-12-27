#!/usr/bin/env python3
"""Recommend the best monster for a target skill using official game data.

Reads the character's levels/equipment/food/bank from the local .sav, then runs
scripts/choose_monster.mjs which evaluates every monster against the combat
formulas and data tables synced from https://melvor2.com/zh/.
"""
import argparse
import json
import os
import re
import shutil
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import core

DATA_DIR = os.path.join(HERE, 'game_data')


def find_node():
    """Locate the Node.js runtime without relying solely on PATH.

    Scheduled tasks may start with a stale or minimal PATH, so also check an
    explicit override, a repo-local runtime, and the standard Windows install
    locations before giving up.
    """
    cands = []
    override = os.environ.get('MELVOR_NODE')
    if override:
        cands.append(override)
    root = os.path.dirname(HERE)
    cands += [os.path.join(root, 'node', 'node.exe'),
              os.path.join(root, 'tools', 'node', 'node.exe')]
    which = shutil.which('node')
    if which:
        cands.append(which)
    for env_name in ('ProgramFiles', 'ProgramFiles(x86)'):
        base = os.environ.get(env_name)
        if base:
            cands.append(os.path.join(base, 'nodejs', 'node.exe'))
    local = os.environ.get('LOCALAPPDATA')
    if local:
        cands.append(os.path.join(local, 'Programs', 'nodejs', 'node.exe'))
    for c in cands:
        if os.path.isfile(c):
            return c
    return None


def official_tables():
    """Load official monsters/areas ids embedded in the synced upstream bundle."""
    manifest = json.load(open(os.path.join(DATA_DIR, 'manifest.json'), encoding='utf-8'))
    src = open(os.path.join(DATA_DIR, manifest['combat_module']), encoding='utf-8').read()
    blocks = [json.loads(m.group(1)) for m in re.finditer(r'JSON\.parse\(`(\[.*?\])`\)', src, re.S)]
    monsters = next(b for b in blocks if b and 'combatLevel' in b[0])
    areas = next(b for b in blocks if b and 'enemies' in b[0])
    return manifest, {m['id'] for m in monsters}, {a['id'] for a in areas}


def read_known_monsters(d, monster_ids, area_ids):
    """Extract (area, monster) kill-statistic pairs from the raw save as evidence
    that an area has been reached (used only for non-level unlock gates)."""
    txt = d.decode('latin1')
    pairs = set()
    for m in re.finditer(r'MelvorBase:([A-Za-z0-9_]+)(.{0,4})MelvorBase:([A-Za-z0-9_]+)', txt):
        a, mon = m.group(1), m.group(3)
        if a in area_ids and mon in monster_ids:
            pairs.add(mon)
    return sorted(pairs)


def recommend(target='Ranged', state=None, verbose=False):
    manifest, monster_ids, area_ids = official_tables()
    st = state or core.read_state()
    d = core.decompress(core.find_save())
    inp = {
        'target': target,
        'levels': {k: v['level'] for k, v in (st.get('skills') or {}).items()},
        'equipment': (st.get('equipment') or {}).get('Equipment', {}),
        'ammo_count': (st.get('equipment_counts') or {}).get('Equipment', {}).get('Ammo', 0),
        'bank': st.get('bank') or {},
        'food': (st.get('food') or {}).get('default'),
        'known_monsters': read_known_monsters(d, monster_ids, area_ids),
    }
    node = find_node()
    if not node:
        raise RuntimeError('未找到 Node.js 运行时：请安装 Node.js LTS，或设置 MELVOR_NODE 指向 node.exe')
    r = subprocess.run([node, os.path.join(HERE, 'choose_monster.mjs')],
                       input=json.dumps(inp), capture_output=True, text=True, encoding='utf-8')
    if r.returncode != 0:
        raise RuntimeError('choose_monster.mjs failed: ' + r.stderr[:500])
    out = json.loads(r.stdout)
    if verbose:
        print('source:', out['source'], 'build:', out['build'], 'stance:', out['stance'])
        print('evaluated:', out['evaluated'], 'safe:', len(out['ranking']), 'unsafe:', len(out['unsafe']))
        for x in out['ranking'][:15]:
            print('  %-22s %-22s lv%-3s xp/h=%-7s kill=%-7ss edps=%-6s food/h=%-7s ammo/h=%-7s' % (
                x['monster_id'], x['area_id'], x['combat_level'], x['xp_per_hour'],
                round(x['kill_time_s'], 1), round(x['enemy_dps'], 2),
                round(x['food_per_hour'] or 0, 1), round(x['ammo_per_hour'] or 0, 1)))
    return out


if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('target', nargs='?', default='Ranged')
    ap.add_argument('--verbose', '-v', action='store_true')
    args = ap.parse_args()
    out = recommend(args.target, verbose=args.verbose)
    print(json.dumps(out['best'], ensure_ascii=False, indent=2))
