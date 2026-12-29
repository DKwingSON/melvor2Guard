'use strict';
/**
 * Generate the compact per-target Thieving loot tables from the installed
 * game's MelvorBase.json. The website's thieving data has target stats but not
 * the drop tables, so loot completeness is derived from the game package.
 *
 * Read-only with respect to the game installation. The generated file
 * scripts/game_data/thieving_loot.json lists only item ids; the save's
 * Thieving.Statistics.ThievingItemGained (parsed by core.readState) tells
 * which of them have already been obtained.
 *
 * Usage:
 *   node scripts/sync_thieving_loot.js --game "<Melvor Idle 2 install dir>"
 *   node scripts/sync_thieving_loot.js --melvorbase "<path to MelvorBase.json>"
 *   node scripts/sync_thieving_loot.js           (auto-detects Melvor2.exe)
 */
const fs = require('node:fs');
const path = require('node:path');
const { nowStr } = require('./util');
const {
  extractFromExe, findGameExe,
} = require('./sync_completion_data');

const DATA_DIR = path.join(__dirname, 'game_data');
const OUT_FILE = path.join(DATA_DIR, 'thieving_loot.json');
const PREFIX = 'MelvorBase:';

function strip(ref) {
  if (ref === null || ref === undefined) return ref;
  const s = String(ref);
  const i = s.indexOf(':');
  return i >= 0 ? s.slice(i + 1) : s;
}

function listOf(value) {
  return Array.isArray(value) ? value : Object.values(value || {});
}

function itemIds(rows) {
  const out = [];
  for (const row of rows || []) {
    const id = strip(row && typeof row === 'object' ? row.Item : row);
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}

function buildLoot(raw) {
  const objects = raw.Objects || {};
  const recipes = listOf(objects.ThievingRecipe);
  if (!recipes.length) throw new Error('MelvorBase.json has no ThievingRecipe objects');
  const targets = {};
  for (const recipe of recipes) {
    if (!recipe || !recipe.Id) continue;
    const common = itemIds(recipe.CommonDropTable);
    const rare = itemIds(recipe.RareDropTable);
    const completion = itemIds(recipe.CompletionDropTable);
    const all = [];
    for (const id of [...common, ...rare, ...completion]) {
      if (!all.includes(id)) all.push(id);
    }
    targets[recipe.Id] = { common, rare, completion, all };
  }
  return {
    schema: 1,
    source: 'Data/Packages/MelvorBase.json (Melvor Idle 2 game package)',
    synced_at: nowStr(),
    targets,
  };
}

async function main(argv = process.argv.slice(2)) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--game') args.game = argv[++i];
    else if (argv[i] === '--melvorbase') args.melvorbase = argv[++i];
    else if (argv[i] === '--help' || argv[i] === '-h') {
      console.log('usage: node scripts/sync_thieving_loot.js --game <dir> | --melvorbase <file>');
      return 0;
    }
  }
  let raw;
  try {
    if (args.melvorbase) raw = JSON.parse(fs.readFileSync(args.melvorbase, 'utf8'));
    else {
      const exe = findGameExe(args.game);
      if (!exe) {
        console.error('未找到 Melvor2.exe：请用 --game <安装目录> 或 --melvorbase <MelvorBase.json> 指定');
        return 2;
      }
      raw = JSON.parse(extractFromExe(exe).toString('utf8'));
    }
  } catch (e) {
    console.error('读取游戏数据失败：' + (e && e.message ? e.message : e));
    return 1;
  }
  const loot = buildLoot(raw);
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(OUT_FILE, JSON.stringify(loot, null, 1) + '\n', 'utf8');
  const targets = Object.values(loot.targets);
  console.log(`thieving loot -> ${path.relative(process.cwd(), OUT_FILE)}`);
  console.log(`targets ${targets.length}, with loot ${targets.filter(t => t.all.length).length}, ` +
    `total item refs ${targets.reduce((n, t) => n + t.all.length, 0)}`);
  return 0;
}

module.exports = { OUT_FILE, strip, itemIds, buildLoot, main };

if (require.main === module) {
  main().then(rc => { process.exitCode = rc; }).catch(e => {
    console.error(e && e.stack ? e.stack : e);
    process.exitCode = 1;
  });
}
