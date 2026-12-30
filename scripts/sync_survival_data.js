'use strict';
/**
 * Generate survival metadata from the installed game's MelvorBase.json.
 *
 * The website exposes Thieving target stats but not the per-failure damage,
 * and Agility has no official skill-action table. The game package contains
 * both: ThievingRecipe.Damage and AgilityObstacle.Damage. They are needed to
 * prove a training target cannot kill the character in a single hit.
 *
 * Read-only with respect to the game installation.
 *
 * Usage:
 *   node scripts/sync_survival_data.js --game "<Melvor Idle 2 install dir>"
 *   node scripts/sync_survival_data.js --melvorbase "<path to MelvorBase.json>"
 *   node scripts/sync_survival_data.js           (auto-detects Melvor2.exe)
 */
const fs = require('node:fs');
const path = require('node:path');
const { nowStr } = require('./util');
const {
  extractFromExe, findGameExe,
} = require('./sync_completion_data');

const DATA_DIR = path.join(__dirname, 'game_data');
const OUT_FILE = path.join(DATA_DIR, 'survival.json');

function strip(ref) {
  if (ref === null || ref === undefined) return ref;
  const s = String(ref);
  const i = s.indexOf(':');
  return i >= 0 ? s.slice(i + 1) : s;
}

function listOf(value) {
  return Array.isArray(value) ? value : Object.values(value || {});
}

function buildSurvivalData(raw) {
  const objects = raw.Objects || {};
  const thieving = {};
  for (const recipe of listOf(objects.ThievingRecipe)) {
    if (!recipe || !recipe.Id) continue;
    thieving[recipe.Id] = Math.max(0, Number(recipe.Damage) || 0);
  }
  const obstacleById = new Map();
  for (const o of listOf(objects.AgilityObstacle)) {
    if (!o || !o.Id) continue;
    obstacleById.set(o.Id, {
      id: o.Id,
      damage: Math.max(0, Number(o.Damage) || 0),
      interval_ms: Math.max(0, Number(o.BaseInterval) || 0),
      difficulty: Number(o.Difficulty) || 0,
      is_trap: Boolean(o.IsTrap),
    });
  }
  const paths = {};
  for (const p of listOf(objects.AgilityCoursePath)) {
    if (!p || !p.Id) continue;
    const obstacles = (p.Obstacles || []).map(strip)
      .map(id => obstacleById.get(id))
      .filter(Boolean);
    paths[p.Id] = {
      id: p.Id,
      display_name: p.DisplayName || p.Id,
      obstacle_count: obstacles.length,
      max_damage: obstacles.reduce((m, o) => Math.max(m, o.damage), 0),
      total_damage: obstacles.reduce((n, o) => n + o.damage, 0),
      obstacles,
    };
  }
  return {
    schema: 1,
    source: 'Data/Packages/MelvorBase.json (Melvor Idle 2 game package)',
    synced_at: nowStr(),
    thieving,
    agility: { paths },
  };
}

async function main(argv = process.argv.slice(2)) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--game') args.game = argv[++i];
    else if (argv[i] === '--melvorbase') args.melvorbase = argv[++i];
    else if (argv[i] === '--help' || argv[i] === '-h') {
      console.log('usage: node scripts/sync_survival_data.js --game <dir> | --melvorbase <file>');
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
  const out = buildSurvivalData(raw);
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(OUT_FILE, JSON.stringify(out, null, 1) + '\n', 'utf8');
  console.log(`survival data -> ${path.relative(process.cwd(), OUT_FILE)}`);
  console.log(`thieving targets ${Object.keys(out.thieving).length}, ` +
    `agility paths ${Object.keys(out.agility.paths).length}`);
  return 0;
}

module.exports = { OUT_FILE, buildSurvivalData, main };

if (require.main === module) {
  main().then(rc => { process.exitCode = rc; }).catch(e => {
    console.error(e && e.stack ? e.stack : e);
    process.exitCode = 1;
  });
}
