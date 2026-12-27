#!/usr/bin/env python3
"""Sync Melvor Idle 2 game data modules from melvor2.com (derived from game files).

No monster, recipe or XP table is hardcoded here: we download the site's own
compiled data bundle (which embeds the game's monsters/areas/items/combat
formulas) and keep a manifest with the upstream build number.
"""
import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import urllib.request

BASE = 'https://melvor2.com'
HOME_ZH = BASE + '/zh/'
DATA_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'scripts', 'game_data')
MANIFEST = os.path.join(DATA_DIR, 'manifest.json')


def fetch(url, timeout=40, tries=3):
    # curl honours the system proxy on this host more reliably than urllib.
    last = None
    for i in range(tries):
        r = subprocess.run(['curl', '-sSL', '--fail', '--max-time', str(timeout), url],
                           capture_output=True)
        if r.returncode == 0:
            return r.stdout
        last = r.stderr.decode('utf-8', 'replace')[:200]
    raise RuntimeError('curl failed for %s: %s' % (url, last))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--force', action='store_true')
    args = ap.parse_args()
    os.makedirs(DATA_DIR, exist_ok=True)

    home = fetch(HOME_ZH).decode('utf-8', 'replace')
    m = re.search(r'抢先体验版本\s*(\d+)', home) or re.search(r'build\s*(\d+)', home, re.I)
    build = m.group(1) if m else 'unknown'
    sim_page = fetch(BASE + '/zh/combat-simulator/').decode('utf-8', 'replace')
    entry = re.search(r'/_astro/(combat-simulator\.astro_astro_type_script_index_0_lang\.[^"\']+\.js)', sim_page)
    if not entry:
        sys.exit('combat-simulator entry module not found on site')
    entry_file = entry.group(1)

    old = {}
    if os.path.exists(MANIFEST):
        try:
            old = json.load(open(MANIFEST, encoding='utf-8'))
        except Exception:
            old = {}
    if not args.force and old.get('build') == build and old.get('entry') == entry_file and os.path.exists(os.path.join(DATA_DIR, entry_file)):
        print('up-to-date build', build, entry_file)
        return

    # BFS over relative ES module imports starting from the simulator entry.
    queue = [entry_file]
    seen = set()
    while queue:
        name = queue.pop(0)
        if name in seen:
            continue
        seen.add(name)
        path = os.path.join(DATA_DIR, name)
        if not os.path.exists(path):
            data = fetch(BASE + '/_astro/' + name)
            with open(path, 'wb') as f:
                f.write(data)
        text = open(path, encoding='utf-8', errors='replace').read()
        for dep in set(re.findall(r'from"(\./[^"]+\.js)"', text)):
            queue.append(dep[2:])

    # Keep only files referenced by this build; drop stale hashed chunks.
    for fn in os.listdir(DATA_DIR):
        if fn.endswith('.js') and fn not in seen:
            os.remove(os.path.join(DATA_DIR, fn))

    combat = next((f for f in seen if f.startswith('combat.')), None)
    if not combat:
        sys.exit('combat data module not found in dependency closure')
    manifest = {
        'source': HOME_ZH,
        'build': build,
        'entry': entry_file,
        'combat_module': combat,
        'files': sorted(seen),
        'synced_at': __import__('datetime').datetime.now().strftime('%Y-%m-%d %H:%M:%S'),
    }
    with open(MANIFEST, 'w', encoding='utf-8') as f:
        json.dump(manifest, f, ensure_ascii=False, indent=2)
    print('synced build', build, '| modules', len(seen), '| combat', combat)


if __name__ == '__main__':
    main()
