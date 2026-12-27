#!/usr/bin/env python3
"""Sync Melvor Idle 2 game data modules from melvor2.com (derived from game files).

No monster, recipe or XP table is hardcoded here: we download the site's own
compiled data bundle (which embeds the game's monsters/areas/items/combat
formulas) and keep a manifest with the upstream build number.
"""
import argparse
import datetime
import html as html_mod
import json
import os
import re
import shutil
import subprocess
import sys
import urllib.request

BASE = 'https://melvor2.com'
HOME_ZH = BASE + '/zh/'
CALC_ZH = BASE + '/zh/calculators/'
DATA_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'scripts', 'game_data')
MANIFEST = os.path.join(DATA_DIR, 'manifest.json')
RECIPES = os.path.join(DATA_DIR, 'recipes.json')

# Calculator pages whose action tables carry real `data-ingredients` recipes.
# (Combat calculators have no such rows; gathering pages only have empty
# ingredients and are therefore not needed for dependency derivation.)
RECIPE_SKILLS = ['farming', 'firemaking', 'cooking', 'smithing', 'crafting',
                 'fletching', 'runecrafting', 'beastcrafting', 'herblore']
REQUIRED_RECIPE_OUTPUTS = ['CopperArrows', 'HeadlessArrows', 'ArrowShaft',
                           'CopperArrowtips', 'CopperBar', 'NormalBow',
                           'Perch', 'Mackerel', 'Beef']


def fetch(url, timeout=40, tries=3):
    # curl honours the system proxy on this host more reliably than urllib.
    last = None
    for i in range(tries):
        r = subprocess.run(['curl', '-sSL', '--fail', '--max-time', str(timeout), url],
                           capture_output=True)
        if r.returncode == 0:
            return r.stdout
        last = r.stderr.decode('utf-8', 'replace')[:200]
    # Restricted shells can fail curl's TLS init (SEC_E_NO_CREDENTIALS);
    # urllib uses Python's own TLS stack and works there.
    try:
        req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'})
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.read()
    except Exception as e:  # noqa: BLE001
        raise RuntimeError('fetch failed for %s: curl=%s; urllib=%s' % (url, last, e))


def _row_attrs(tag):
    return {html_mod.unescape(k): html_mod.unescape(v)
            for k, v in re.findall(r'(data-[\w-]+)="([^"]*)"', tag)}


def _item_names():
    """English item name -> item id, from the synced official items block."""
    for fn in sorted(os.listdir(DATA_DIR)):
        if not fn.endswith('.js'):
            continue
        src = open(os.path.join(DATA_DIR, fn), encoding='utf-8', errors='replace').read()
        for m in re.finditer(r'JSON\.parse\(`(\[.*?\])`\)', src, re.S):
            try:
                block = json.loads(m.group(1))
            except Exception:  # noqa: BLE001
                continue
            if block and isinstance(block[0], dict) and 'sellsFor' in block[0] and 'tags' in block[0]:
                return {it['name']: it['id'] for it in block
                        if it.get('name') and it.get('id')}
    raise RuntimeError('official items block not found in synced modules')


def _resolve_output(product, action_id, names):
    """Map a calculator `data-product` ("Copper Arrows 铜制箭矢") to item id."""
    p = (product or '').strip()
    if not p:
        return action_id
    if p in names:
        return names[p]
    cands = [n for n in names if p.startswith(n + ' ')]
    if cands:
        return names[max(cands, key=len)]
    return action_id


def build_recipes(build, names):
    """Scrape official skill-calculator tables into a recipe graph.

    The combat module's 500-entry costItems/provides block is the shop
    catalogue (costCurrencies/buyLimit), not artisan recipes, so dependencies
    are built from the calculator pages' data-ingredients instead.
    """
    recipes = []
    for skill in RECIPE_SKILLS:
        doc = fetch(CALC_ZH + skill + '/').decode('utf-8', 'replace')
        rows = re.findall(r'<tr\b[^>]*data-action-id="[^"]*"[^>]*>', doc)
        if not rows:
            raise RuntimeError('no recipe rows on calculator page: %s' % skill)
        kept = 0
        for tag in rows:
            a = _row_attrs(tag)
            action_id = a.get('data-action-id')
            if not action_id:
                continue
            try:
                ingredients = json.loads(a.get('data-ingredients') or '[]')
            except json.JSONDecodeError as e:
                raise RuntimeError('bad data-ingredients for %s/%s: %s' % (skill, action_id, e))
            if not ingredients:
                continue
            rec = {
                'skill': skill,
                'id': action_id,
                'output': _resolve_output(a.get('data-product'), action_id, names),
                'ingredients': [{'item': i['item'], 'quantity': i.get('quantity', 1)}
                                for i in ingredients if i.get('item')],
            }
            for key, field, cast in (('data-category', 'category', str),
                                     ('data-level', 'level', int),
                                     ('data-xp', 'xp', float),
                                     ('data-action-ms', 'action_ms', int)):
                val = a.get(key)
                if val not in (None, ''):
                    try:
                        rec[field] = cast(val)
                    except ValueError:
                        rec[field] = val
            recipes.append(rec)
            kept += 1
        print('recipes', skill, kept)
    outputs = {r['output'] for r in recipes}
    missing = [o for o in REQUIRED_RECIPE_OUTPUTS if o not in outputs]
    if missing:
        raise RuntimeError('required official recipes missing: %s' % ', '.join(missing))
    return {
        'source': CALC_ZH,
        'build': build,
        'synced_at': datetime.datetime.now().strftime('%Y-%m-%d %H:%M:%S'),
        'recipes': recipes,
    }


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
    if (not args.force and old.get('build') == build and old.get('entry') == entry_file
            and os.path.exists(os.path.join(DATA_DIR, entry_file)) and os.path.exists(RECIPES)):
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
    names = _item_names()
    recipe_doc = build_recipes(build, names)
    with open(RECIPES, 'w', encoding='utf-8') as f:
        json.dump(recipe_doc, f, ensure_ascii=False, indent=1)
    manifest = {
        'source': HOME_ZH,
        'build': build,
        'entry': entry_file,
        'combat_module': combat,
        'recipes': 'recipes.json',
        'recipe_skills': RECIPE_SKILLS,
        'files': sorted(seen),
        'synced_at': datetime.datetime.now().strftime('%Y-%m-%d %H:%M:%S'),
    }
    with open(MANIFEST, 'w', encoding='utf-8') as f:
        json.dump(manifest, f, ensure_ascii=False, indent=2)
    print('synced build', build, '| modules', len(seen), '| combat', combat)
    print('recipes total', len(recipe_doc['recipes']), '->', RECIPES)


if __name__ == '__main__':
    main()
