'use strict';
/**
 * Read-only helper for the periodic progress check. Node.js port of
 * scripts/hourly_report.py.
 *
 * It never clicks, edits goals, runs tick, or installs schedulers. It reads the
 * current save/status and appends agent-written reports to the gitignored
 * .runtime/hourly_reports.jsonl runtime file.
 */
const fs = require('node:fs');
const path = require('node:path');
const core = require('./core');
const { nowStr, round } = require('./util');

const H = module.exports = {};
H.HERE = __dirname;
H.ROOT = path.dirname(H.HERE);
H.STATE = path.join(H.ROOT, '.runtime');
H.REPORTS = path.join(H.STATE, 'hourly_reports.jsonl');
H.GOALS = path.join(H.STATE, 'goals.json');
H.STATUS = path.join(H.STATE, 'status.json');
H.HISTORY = path.join(H.STATE, 'history.md');
H.FAIL = path.join(H.STATE, 'fail.json');
H.TS_FMT = 'YYYY-MM-DD HH:MM:SS';
H.STATUS_STALE_MINUTES = 15;
const HISTORY_TS = /^- (\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}) \|/;

function nowDt() {
  const d = new Date();
  d.setMilliseconds(0);
  return d;
}

function parseTs(value) {
  if (typeof value !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(value);
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number);
  const dt = new Date(y, mo - 1, d, h, mi, s);
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d ||
      dt.getHours() !== h || dt.getMinutes() !== mi || dt.getSeconds() !== s) return null;
  return dt;
}

function readJson(file, def = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    return def;
  }
}

function readLastReport() {
  if (!fs.existsSync(H.REPORTS)) return null;
  let last = null;
  for (const raw of fs.readFileSync(H.REPORTS, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    try {
      last = JSON.parse(line);
    } catch (e) {
      // skip corrupt line
    }
  }
  return last;
}

function historyEntries() {
  if (!fs.existsSync(H.HISTORY)) return [];
  const out = [];
  for (const line of fs.readFileSync(H.HISTORY, 'utf8').split(/\r?\n/)) {
    const m = HISTORY_TS.exec(line);
    if (m) out.push([m[1], line]);
  }
  return out;
}

function buildContext() {
  const now = nowDt();
  const goals = readJson(H.GOALS, {}) || {};
  const status = readJson(H.STATUS, {}) || {};
  const fail = readJson(H.FAIL);
  const target = goals.target || '';

  let st;
  try {
    st = core.readState();
  } catch (e) {
    st = {
      alive: false, error: String(e && e.message ? e.message : e),
      active: { entity: '', action: '' }, skills: {}, bank: {},
    };
  }
  const active = st.active || {};
  const skill = target ? (st.skills || {})[target] : null;
  const level = skill && typeof skill === 'object' ? skill.level : null;
  const xp = skill && typeof skill === 'object' ? skill.xp : null;
  const statusUpdated = status.updated;
  let statusAge = null;
  const updatedDt = parseTs(statusUpdated);
  if (updatedDt) statusAge = round((now - updatedDt) / 60000, 1);

  const prev = readLastReport();
  const lastAt = prev && typeof prev === 'object' ? prev.reported_at : null;
  const lastDt = parseTs(lastAt);
  const elapsed = lastDt ? round((now - lastDt) / 60000, 1) : null;

  let prevSnap = prev && typeof prev === 'object' ? prev.snapshot : null;
  prevSnap = prevSnap && typeof prevSnap === 'object' ? prevSnap : {};
  const prevSupplies = prevSnap.supplies && typeof prevSnap.supplies === 'object'
    ? prevSnap.supplies : {};
  const supplies = [];
  for (const s of status.supplies || []) {
    const sid = s.id;
    const have = s.have;
    const oldHave = prevSupplies[sid];
    supplies.push({
      id: sid, label: s.label, have, need: s.need, ok: s.ok,
      prev_have: oldHave,
      delta: (typeof have === 'number' && typeof oldHave === 'number') ? have - oldHave : null,
    });
  }

  const supplySnapshot = {};
  for (const s of supplies) {
    if (s.id) supplySnapshot[s.id] = s.have;
  }
  const snapshot = {
    target, level, xp,
    active: { entity: active.entity || '', action: active.action || '' },
    save_time: st.save_time ?? null,
    save_age_s: st.age_s ?? null,
    game_alive: Boolean(st.alive),
    status_updated: statusUpdated ?? null,
    mode: status.mode ?? null,
    supplies: supplySnapshot,
  };

  const problems = [];
  const problem = (code, detail) => problems.push({ code, detail });

  if (!target) problem('no_goal', '未设置目标技能（.runtime/goals.json 缺少 target）');
  if (!st.alive) {
    let detail;
    if (st.error) detail = `游戏存档不可用：${st.error}`;
    else detail = `存档 ${st.save_time}，${st.age_s} 秒前未更新（阈值 75 秒）`;
    problem('game_offline', detail);
  }
  const action = String(active.action || '').trim();
  if (!action) {
    problem('idle', `当前没有任何动作（active.action 为空）：${active.entity || '-'}/${action || '空闲'}`);
  }
  if (status.mode === 'blocked' || status.blocked) {
    const b = status.blocked || {};
    problem('blocked', b.message || status.message || '状态为 blocked');
  }
  if (fail) {
    problem('failure', `存在失败记录：${fail.playbook} x${fail.count}（${fail.reason}）`);
  }
  if (statusAge === null) {
    problem('status_missing', '找不到 .runtime/status.json 或缺少 updated 时间，脚本值守可能未运行或最近没有检查');
  } else if (statusAge > H.STATUS_STALE_MINUTES) {
    problem('status_stale', `最近一次 tick 状态更新于 ${statusUpdated}，距今 ${statusAge} 分钟` +
      `（>${H.STATUS_STALE_MINUTES}），脚本值守可能未运行或最近没有检查`);
  }

  const entries = historyEntries();
  const sinceEntries = [];
  for (const [ts, line] of entries) {
    if (lastDt && parseTs(ts) && parseTs(ts) <= lastDt) continue;
    sinceEntries.push(line);
  }
  const recent = sinceEntries.slice(-30);

  let levelDelta = null;
  let xpDelta = null;
  const targetChanged = Object.keys(prevSnap).length > 0 && prevSnap.target !== target;
  if (typeof level === 'number' && typeof prevSnap.level === 'number' && !targetChanged) {
    levelDelta = level - prevSnap.level;
  }
  if (typeof xp === 'number' && typeof prevSnap.xp === 'number' && !targetChanged) {
    xpDelta = round(xp - prevSnap.xp, 2);
  }

  return {
    now: nowStr(now),
    report_file: '.runtime/hourly_reports.jsonl',
    first_report: prev === null,
    last_report_at: lastAt,
    elapsed_minutes_since_last_report: elapsed,
    last_report: (prev && typeof prev === 'object') ? {
      reported_at: lastAt,
      summary: prev.summary ?? null,
      problems: prev.problems ?? null,
    } : null,
    problems,
    current: snapshot,
    supplies,
    delta_since_last_report: {
      target_changed: targetChanged,
      level: levelDelta,
      xp: xpDelta,
    },
    history: {
      entries_since_last_report: sinceEntries.length,
      idle_entries_since_last_report: sinceEntries.filter(x => x.includes('当前 -/空闲')).length,
      blocked_entries_since_last_report: sinceEntries.filter(x => x.includes('[blocked]')).length,
      failed_action_entries_since_last_report: sinceEntries.filter(x => x.includes('FAIL')).length,
      recent_lines: recent,
    },
  };
}

function saveReport(summary) {
  summary = String(summary || '').trim();
  if (!summary) throw new Error('汇报正文为空，未保存');
  const ctx = buildContext();
  const record = {
    reported_at: ctx.now,
    summary,
    problems: ctx.problems,
    snapshot: ctx.current,
  };
  fs.mkdirSync(H.STATE, { recursive: true });
  fs.appendFileSync(H.REPORTS, JSON.stringify(record) + '\n', 'utf8');
  return record;
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

async function main(argv = process.argv.slice(2)) {
  const cmd = argv[0];
  if (cmd === 'context') {
    console.log(JSON.stringify(buildContext(), null, 1));
    return 0;
  }
  if (cmd === 'save') {
    let summary = null;
    for (let i = 1; i < argv.length; i++) {
      if (argv[i] === '--summary') summary = argv[++i] ?? '';
      else if (argv[i].startsWith('--summary=')) summary = argv[i].slice('--summary='.length);
    }
    if (summary === null) summary = await readStdin();
    try {
      const record = saveReport(summary);
      console.log(`已保存汇报：.runtime/hourly_reports.jsonl @ ${record.reported_at}`);
      return 0;
    } catch (e) {
      console.error(e.message || String(e));
      return 1;
    }
  }
  console.log('usage: node scripts/hourly_report.js context | save [--summary TEXT]');
  return 2;
}

Object.assign(H, {
  nowDt, parseTs, readLastReport, historyEntries, buildContext, saveReport, main,
});

if (require.main === module) {
  main().then(rc => { process.exitCode = rc; }).catch(e => {
    console.error(e && e.stack ? e.stack : e);
    process.exitCode = 1;
  });
}
