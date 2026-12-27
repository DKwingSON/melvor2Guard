'use strict';
/**
 * Sync Melvor Idle 2 game data modules from melvor2.com (derived from game files).
 * Node.js port of scripts/sync_game_data.py.
 *
 * No monster, recipe or XP table is hardcoded here: we download the site's own
 * compiled data bundle (which embeds the game's monsters/areas/items/combat
 * formulas) and keep a manifest with the upstream build number.
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { nowStr } = require('./util');

const BASE = 'https://melvor2.com';
const HOME_ZH = BASE + '/zh/';
const CALC_ZH = BASE + '/zh/calculators/';
const DATA_DIR = path.join(__dirname, 'game_data');
const MANIFEST = path.join(DATA_DIR, 'manifest.json');
const RECIPES = path.join(DATA_DIR, 'recipes.json');
const SKILL_ACTIONS = path.join(DATA_DIR, 'skill_actions.json');

const RECIPE_SKILLS = ['farming', 'firemaking', 'cooking', 'smithing', 'crafting',
  'fletching', 'runecrafting', 'beastcrafting', 'herblore'];
// All official skill-calculator pages (slug -> skill id). Their action tables
// carry data-level / data-xp (and data-action-ms when the site has a fixed
// action duration) for the non-combat skills.
const CALC_SLUGS = [
  ['woodcutting', 'Woodcutting'], ['fishing', 'Fishing'], ['mining', 'Mining'],
  ['thieving', 'Thieving'], ['farming', 'Farming'], ['ranching', 'Ranching'],
  ['hunting', 'Hunting'], ['astrology', 'Astrology'], ['agility', 'Agility'],
  ['firemaking', 'Firemaking'], ['cooking', 'Cooking'], ['smithing', 'Smithing'],
  ['crafting', 'Crafting'], ['fletching', 'Fletching'], ['runecrafting', 'Runecrafting'],
  ['beastcrafting', 'Beastcrafting'], ['herblore', 'Herblore'],
  ['attack', 'Attack'], ['strength', 'Strength'], ['defence', 'Defence'],
  ['hitpoints', 'Hitpoints'], ['ranged', 'Ranged'], ['magic', 'Magic'],
  ['prayer', 'Prayer'], ['slayer', 'Slayer'],
];
const REQUIRED_RECIPE_OUTPUTS = ['CopperArrows', 'HeadlessArrows', 'ArrowShaft',
  'CopperArrowtips', 'CopperBar', 'NormalBow',
  'Perch', 'Mackerel', 'Beef'];

function runCurl(url, timeout) {
  const r = spawnSync('curl', ['-sSL', '--fail', '--max-time', String(timeout), url], {
    encoding: null, windowsHide: true, maxBuffer: 128 * 1024 * 1024,
  });
  if (r.error) return { ok: false, err: String(r.error.message || r.error) };
  if (r.status === 0) return { ok: true, data: r.stdout };
  const err = r.stderr ? r.stderr.toString('utf8') : `curl exit ${r.status}`;
  return { ok: false, err };
}

async function fetchData(url, timeout = 40, tries = 3) {
  // curl honours the system proxy on this host more reliably than Node fetch.
  let last = null;
  for (let i = 0; i < tries; i++) {
    const r = runCurl(url, timeout);
    if (r.ok) return r.data;
    last = r.err.slice(0, 200);
  }
  // Fallback: Node's own fetch (different TLS stack), mirroring the urllib fallback.
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(timeout * 1000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  } catch (e) {
    throw new Error(`fetch failed for ${url}: curl=${last}; fetch=${e.message || e}`);
  }
}

function unescapeHtml(s) {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };
  return String(s).replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (m, body) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X'
        ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return body in named ? named[body] : m;
  });
}

function rowAttrs(tag) {
  const out = {};
  for (const m of String(tag).matchAll(/(data-[\w-]+)="([^"]*)"/g)) {
    out[unescapeHtml(m[1])] = unescapeHtml(m[2]);
  }
  return out;
}

/** English item name -> item id, from the synced official items block. */
function itemNames() {
  for (const fn of fs.readdirSync(DATA_DIR).sort()) {
    if (!fn.endsWith('.js')) continue;
    const src = fs.readFileSync(path.join(DATA_DIR, fn), 'utf8');
    for (const m of src.matchAll(/JSON\.parse\(`(\[.*?\])`\)/gs)) {
      let block;
      try {
        block = JSON.parse(m[1]);
      } catch (e) {
        continue;
      }
      if (block && block.length && typeof block[0] === 'object' &&
          'sellsFor' in block[0] && 'tags' in block[0]) {
        const names = {};
        for (const it of block) {
          if (it.name && it.id) names[it.name] = it.id;
        }
        return names;
      }
    }
  }
  throw new Error('official items block not found in synced modules');
}

/** Map a calculator `data-product` ("Copper Arrows 铜制箭矢") to item id. */
function resolveOutput(product, actionId, names) {
  const p = String(product || '').trim();
  if (!p) return actionId;
  if (p in names) return names[p];
  const cands = Object.keys(names).filter(n => p.startsWith(n + ' '));
  if (cands.length) {
    const longest = cands.reduce((a, b) => (b.length > a.length ? b : a));
    return names[longest];
  }
  return actionId;
}

/** Scrape official skill-calculator tables into a recipe graph. */
async function buildRecipes(build, names) {
  const recipes = [];
  for (const skill of RECIPE_SKILLS) {
    const doc = (await fetchData(CALC_ZH + skill + '/')).toString('utf8');
    const rows = [...doc.matchAll(/<tr\b[^>]*data-action-id="[^"]*"[^>]*>/g)].map(m => m[0]);
    if (!rows.length) throw new Error(`no recipe rows on calculator page: ${skill}`);
    let kept = 0;
    for (const tag of rows) {
      const a = rowAttrs(tag);
      const actionId = a['data-action-id'];
      if (!actionId) continue;
      let ingredients;
      try {
        ingredients = JSON.parse(a['data-ingredients'] || '[]');
      } catch (e) {
        throw new Error(`bad data-ingredients for ${skill}/${actionId}: ${e.message}`);
      }
      if (!ingredients.length) continue;
      const rec = {
        skill,
        id: actionId,
        output: resolveOutput(a['data-product'], actionId, names),
        ingredients: ingredients.filter(i => i.item).map(i => ({ item: i.item, quantity: i.quantity ?? 1 })),
      };
      for (const [key, field, cast] of [
        ['data-category', 'category', 'str'],
        ['data-level', 'level', 'int'],
        ['data-xp', 'xp', 'float'],
        ['data-action-ms', 'action_ms', 'int'],
      ]) {
        const val = a[key];
        if (val !== undefined && val !== '') {
          try {
            if (cast === 'int') {
              if (!/^\s*[+-]?\d+\s*$/.test(val)) throw new Error('not int');
              rec[field] = parseInt(val, 10);
            } else if (cast === 'float') {
              const n = Number(val);
              if (!Number.isFinite(n)) throw new Error('not float');
              rec[field] = n;
            } else {
              rec[field] = val;
            }
          } catch (e) {
            rec[field] = val;
          }
        }
      }
      recipes.push(rec);
      kept += 1;
    }
    console.log('recipes', skill, kept);
  }
  const outputs = new Set(recipes.map(r => r.output));
  const missing = REQUIRED_RECIPE_OUTPUTS.filter(o => !outputs.has(o));
  if (missing.length) throw new Error('required official recipes missing: ' + missing.join(', '));
  return {
    source: CALC_ZH,
    build,
    synced_at: nowStr(),
    recipes,
  };
}

/** Scrape one skill calculator page into a flat action list. */
async function buildSkillPage(slug, skillName) {
  const html = (await fetchData(CALC_ZH + slug + '/')).toString('utf8');
  const rows = [...html.matchAll(/<tr\b[^>]*data-action-id="[^"]*"[^>]*>/g)].map(m => m[0]);
  const actions = [];
  for (const tag of rows) {
    const a = rowAttrs(tag);
    const id = a['data-action-id'];
    if (!id) continue;
    let ingredients = [];
    try {
      ingredients = JSON.parse(a['data-ingredients'] || '[]');
    } catch (e) {
      ingredients = [];
    }
    const num = (v) => {
      if (v === undefined || v === null || v === '') return null;
      const n = Number(v);
      return Number.isFinite(n) ? n : null;
    };
    actions.push({
      id,
      name: a['data-name'] || id,
      product: a['data-product'] || null,
      category: a['data-category'] || null,
      level: num(a['data-level']),
      xp: num(a['data-xp']),
      action_ms: a['data-action-ms'] ? num(a['data-action-ms']) : null,
      sell_value: num(a['data-sell-value']),
      ingredients: ingredients.filter(i => i && i.item)
        .map(i => ({ item: i.item, quantity: i.quantity ?? 1 })),
    });
  }
  return { skill: skillName, slug, page: CALC_ZH + slug + '/', actions };
}

/** Scrape every official skill-calculator page (batched, curl-backed). */
async function buildSkillActions(build) {
  const skills = {};
  for (let i = 0; i < CALC_SLUGS.length; i += 5) {
    const batch = CALC_SLUGS.slice(i, i + 5);
    const pages = await Promise.all(batch.map(([slug, name]) => buildSkillPage(slug, name)));
    for (const p of pages) {
      skills[p.skill] = p;
      console.log('actions', p.skill, p.actions.length);
    }
  }
  return { source: CALC_ZH, build, synced_at: nowStr(), skills };
}

async function main(argv = process.argv.slice(2)) {
  const force = argv.includes('--force');
  fs.mkdirSync(DATA_DIR, { recursive: true });

  const home = (await fetchData(HOME_ZH)).toString('utf8');
  const m = home.match(/抢先体验版本\s*(\d+)/) || home.match(/build\s*(\d+)/i);
  const build = m ? m[1] : 'unknown';
  const simPage = (await fetchData(BASE + '/zh/combat-simulator/')).toString('utf8');
  const entry = simPage.match(/\/_astro\/(combat-simulator\.astro_astro_type_script_index_0_lang\.[^"']+\.js)/);
  if (!entry) {
    console.error('combat-simulator entry module not found on site');
    return 1;
  }
  const entryFile = entry[1];

  let old = {};
  if (fs.existsSync(MANIFEST)) {
    try {
      old = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
    } catch (e) {
      old = {};
    }
  }
  if (!force && old.build === build && old.entry === entryFile &&
      fs.existsSync(path.join(DATA_DIR, entryFile)) && fs.existsSync(RECIPES) &&
      fs.existsSync(SKILL_ACTIONS)) {
    console.log('up-to-date build', build, entryFile);
    return 0;
  }

  // BFS over relative ES module imports starting from the simulator entry.
  const queue = [entryFile];
  const seen = new Set();
  while (queue.length) {
    const name = queue.shift();
    if (seen.has(name)) continue;
    seen.add(name);
    const filePath = path.join(DATA_DIR, name);
    if (!fs.existsSync(filePath)) {
      const data = await fetchData(BASE + '/_astro/' + name);
      fs.writeFileSync(filePath, data);
    }
    const text = fs.readFileSync(filePath, 'utf8');
    const deps = new Set([...text.matchAll(/from"(\.\/[^"]+\.js)"/g)].map(x => x[1].slice(2)));
    for (const dep of deps) queue.push(dep);
  }

  // Keep only files referenced by this build; drop stale hashed chunks.
  for (const fn of fs.readdirSync(DATA_DIR)) {
    if (fn.endsWith('.js') && !seen.has(fn)) fs.unlinkSync(path.join(DATA_DIR, fn));
  }

  const combat = [...seen].find(f => f.startsWith('combat.'));
  if (!combat) {
    console.error('combat data module not found in dependency closure');
    return 1;
  }
  const names = itemNames();
  const bundleSame = old.build === build && old.entry === entryFile &&
    old.combat_module === combat;
  let recipeDoc;
  if (!force && bundleSame && fs.existsSync(RECIPES)) {
    recipeDoc = JSON.parse(fs.readFileSync(RECIPES, 'utf8'));
    console.log('recipes reused', (recipeDoc.recipes || []).length);
  } else {
    recipeDoc = await buildRecipes(build, names);
    fs.writeFileSync(RECIPES, JSON.stringify(recipeDoc, null, 1), 'utf8');
  }
  const actionDoc = await buildSkillActions(build);
  fs.writeFileSync(SKILL_ACTIONS, JSON.stringify(actionDoc, null, 1), 'utf8');
  const manifest = {
    source: HOME_ZH,
    build,
    entry: entryFile,
    combat_module: combat,
    recipes: 'recipes.json',
    recipe_skills: RECIPE_SKILLS,
    skill_actions: 'skill_actions.json',
    action_skills: CALC_SLUGS.map(([, name]) => name),
    files: [...seen].sort(),
    synced_at: nowStr(),
  };
  fs.writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2), 'utf8');
  console.log(`synced build ${build} | modules ${seen.size} | combat ${combat}`);
  console.log(`recipes total ${recipeDoc.recipes.length} -> ${RECIPES}`);
  const actionCount = Object.values(actionDoc.skills).reduce((n, s) => n + s.actions.length, 0);
  console.log(`skill actions total ${actionCount} -> ${SKILL_ACTIONS}`);
  return 0;
}

module.exports = {
  BASE, HOME_ZH, CALC_ZH, DATA_DIR, MANIFEST, RECIPES, RECIPE_SKILLS, SKILL_ACTIONS, CALC_SLUGS,
  REQUIRED_RECIPE_OUTPUTS, fetchData, rowAttrs, itemNames, resolveOutput, buildRecipes,
  buildSkillPage, buildSkillActions, main,
};

if (require.main === module) {
  main().then(rc => { process.exitCode = rc; }).catch(e => {
    console.error(e && e.message ? e.message : e);
    process.exitCode = 1;
  });
}
