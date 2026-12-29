'use strict';
/**
 * On-demand "全局状态" report: all 25 skill levels + the game's official
 * six-pillar completion. This is intentionally separate from the fixed
 * five-field periodic report (scripts/hourly_report.js) and is only used
 * when the user explicitly asks for the global/account overview.
 *
 * Read-only: it decompresses the newest save, reads the completion fields,
 * and never clicks the game or writes any runtime file.
 */
const fs = require('node:fs');
const core = require('./core');
const completion = require('./completion');
const { nowStr, formatTimestamp, round } = require('./util');

function buildContext() {
  const savePath = core.findSave();
  if (!savePath) throw new Error('未找到 Melvor Idle 2 存档');
  const stat = fs.statSync(savePath);
  const age = Math.max(0, Date.now() / 1000 - stat.mtimeMs / 1000);
  const data = core.decompress(savePath);
  const registry = completion.loadRegistry();
  const result = completion.computeCompletion(data, registry);
  return {
    template: 'global',
    now: nowStr(new Date()),
    save_time: formatTimestamp(stat.mtimeMs),
    save_age_s: round(age, 1),
    game_alive: age <= core.ALIVE_AGE_S,
    skills: result.skills,
    total_level: result.total_level,
    max_total_level: result.max_total_level,
    completion: result.completion,
    completion_data: {
      source: registry.source,
      synced_at: registry.synced_at,
    },
  };
}

function fmtNum(n) {
  return Number(n).toLocaleString('en-US');
}

function fmtPct(n) {
  return Number(n).toFixed(2);
}

/** Render the exact Markdown body for the global-state report template. */
function render(ctx) {
  const lines = [];
  lines.push('## 全体技能等级');
  lines.push(`总等级：${fmtNum(ctx.total_level)} / ${fmtNum(ctx.max_total_level)}`);
  for (const skill of ctx.skills) {
    lines.push(`- ${skill.name_zh}（${skill.id}）：Lv${skill.level} / ${skill.cap}`);
  }
  lines.push('');
  lines.push('## 游戏完成度');
  lines.push(`官方六项完成度（等权平均）：${fmtPct(ctx.completion.overall_percent)}%`);
  for (const category of ctx.completion.categories) {
    let detail = `${fmtNum(category.done)} / ${fmtNum(category.total)}`;
    if (category.id === 'skills') detail += ' 级';
    else if (category.id === 'items') detail += ' 件';
    else if (category.id === 'mastery') {
      detail += ` 点；${fmtNum(category.tasks_done)} / ${fmtNum(category.tasks_total)} 项任务`;
    } else if (category.id === 'pets') detail += ' 只';
    else if (category.id === 'enemies') detail += ' 种';
    else if (category.id === 'quests') detail += ' 个';
    lines.push(`- ${category.name}（${category.name_en}）：${fmtPct(category.percent)}%（${detail}）`);
  }
  for (const note of ctx.completion.notes || []) lines.push(`- 注：${note}`);
  return lines.join('\n');
}

function main(argv = process.argv.slice(2)) {
  const cmd = argv[0] || 'context';
  try {
    const ctx = buildContext();
    if (cmd === 'context' || cmd === '--json') {
      console.log(JSON.stringify(ctx, null, 1));
      return 0;
    }
    if (cmd === 'render' || cmd === 'text') {
      console.log(render(ctx));
      return 0;
    }
    console.log('usage: node scripts/global_report.js context | render');
    return 2;
  } catch (e) {
    console.error(e && e.message ? e.message : e);
    return 1;
  }
}

module.exports = { buildContext, render, fmtNum, fmtPct, main };

if (require.main === module) {
  process.exitCode = main();
}
