'use strict';
/** MCP-facing service layer. Existing CLI handlers and engine modules stay the source of truth. */
const fs = require('node:fs');
const path = require('node:path');
const runner = require('../runner');
const scheduler = require('../scheduler');
const hourlyReport = require('../hourly_report');
const core = require('../core');
const planner = require('../planner');
const selfRepair = require('../self_repair');
const util = require('../util');
const { captureOutput } = require('./capture');
const controlLock = require('./control_lock');
const jobs = require('./job_store');
const guide = require('./guide');

function relative(file) {
  return path.relative(runner.ROOT, file).replace(/\\/g, '/');
}

function sanitizeCliHints(text) {
  return String(text || '')
    .replace(/node scripts\/runner\.js[^\r\n]*/g, '（使用对应 MCP 工具）')
    .replace(/node scripts\/scheduler\.js[^\r\n]*/g, 'melvor_scheduler_control');
}

function parseJsonOutput(output, label) {
  const text = String(output || '').trim();
  try {
    return JSON.parse(text);
  } catch (e) {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(text.slice(start, end + 1));
      } catch (_) { /* report the original error below */ }
    }
    throw new Error(`${label}输出不是合法 JSON：${e && e.message ? e.message : e}`);
  }
}

function status() {
  const captured = captureOutput(() => runner.cmdStatus({ json: true }));
  if (captured.value !== 0) throw new Error(`读取状态失败（退出码 ${captured.value}）`);
  const full = parseJsonOutput(captured.output, '状态');
  const sf = full.status_file && typeof full.status_file === 'object' ? full.status_file : {};
  const out = {
    updated: full.updated,
    goals: full.goals,
    target: full.target,
    target_level: full.target_level,
    target_progress: full.target_progress,
    goal: full.goal,
    save_progress: full.save_progress,
    mode: full.mode,
    message: full.message,
    active: full.active,
    supplies: full.supplies,
    ammo: full.ammo,
    action: full.action,
    blocked: full.blocked,
    fail: full.fail,
    auto_repair: full.auto_repair,
    scheduler: full.scheduler,
    summary_file: full.summary_file,
    history_file: full.history_file,
  };
  for (const key of ['last_result', 'last_error']) {
    if (sf[key] !== undefined) out[key] = sf[key];
  }
  try {
    const live = core.readState();
    out.save_time = live.save_time ?? null;
    out.save_age_s = live.age_s ?? null;
    out.game_alive = live.alive ?? null;
  } catch (e) {
    out.save_state_error = String(e && e.message ? e.message : e);
  }
  return out;
}

function buildPlaybookRequest(args) {
  const request = {
    intent: args.stop ? 'stop' : (args.equip ? 'equip' : (args.item ? 'produce' : 'train')),
  };
  if (args.item) request.item = args.item;
  return request;
}

function preview(args = {}) {
  const uiMap = planner.loadUiMap();
  const st = core.readState();
  const goals = util.readJson(runner.GOALS, {}) || {};
  if (!args.playbook) {
    const plans = planner.loadPlans();
    const dec = runner.decisionNow(st, goals, plans, uiMap);
    return {
      kind: 'tick',
      mode: dec.mode,
      message: dec.message,
      target: dec.target ?? null,
      goal: dec.goal || {},
      action: dec.action ?? null,
      blocked: dec.blocked ?? null,
      supplies: dec.supplies || [],
      ammo: dec.ammo ?? null,
      active: st.active || {},
      game_alive: st.alive ?? null,
      save_age_s: st.age_s ?? null,
    };
  }
  const request = buildPlaybookRequest(args);
  const res = runner.runPlaybook(args.playbook, uiMap, st, true, true, request);
  const ok = Boolean(res && res[0]);
  const detail = res && res[1] !== undefined ? String(res[1]) : '';
  return { kind: 'playbook', playbook: args.playbook, ok, detail, dry_run: true };
}

let advisorPromise = null;
async function advise(args) {
  if (!advisorPromise) advisorPromise = import('../advisor.mjs');
  const mod = await advisorPromise;
  try {
    return mod.analyze(args.skill);
  } catch (e) {
    return {
      skill: args.skill,
      supported: false,
      category: 'error',
      reason: String(e && e.message ? e.message : e),
    };
  }
}

function reportContext() {
  return hourlyReport.buildContext();
}

function reportSave(args) {
  const record = hourlyReport.saveReport(args.summary);
  return {
    ok: true,
    reported_at: record.reported_at,
    report_file: '.runtime/hourly_reports.jsonl',
    problems: record.problems || [],
  };
}

async function goalsSet(args) {
  const fallback = Array.isArray(args.fallback) ? args.fallback : [];
  const captured = await controlLock.withLock(() => captureOutput(() => runner.cmdSetGoals({
    skills: [args.skill],
    level: args.target_level,
    then: fallback.length ? fallback : null,
    interrupt: Boolean(args.interrupt),
    note: args.note || '',
  })));
  const code = captured.value;
  const message = sanitizeCliHints(String(captured.output || '').trim());
  if (code !== 0) {
    return {
      ok: false,
      exit_code: code,
      message: message || `设置目标失败（退出码 ${code}）`,
      goals: null,
    };
  }
  return {
    ok: true,
    exit_code: code,
    message,
    goals: util.readJson(runner.GOALS, null),
  };
}

async function goalsClear() {
  const messages = [];
  const scheduled = await controlLock.withLock(() => {
    const nativeSched = scheduler.getStatus();
    for (const p of [runner.GOALS, runner.STATUS, runner.FAIL]) {
      if (fs.existsSync(p)) fs.unlinkSync(p);
    }
    runner.logEvent('clear_goals');
    messages.push('已清除目标、当前状态与失败计数；之后的 tick 不再操作游戏。');
    messages.push(nativeSched.running
      ? `脚本值守仍在运行（PID ${nativeSched.pid}），之后只会写入“未设置目标”的摘要。停止自动调度用 melvor_scheduler_control(action="stop")。`
      : '脚本值守当前未运行。');
    try {
      captureOutput(() => runner._tick(false, true));
    } catch (e) {
      messages.push(`摘要刷新失败（不影响目标清除）：${e && e.message ? e.message : e}`);
    }
    return nativeSched;
  });
  return {
    ok: true,
    cleared: true,
    message: messages.join('\n'),
    scheduler_running: Boolean(scheduled && scheduled.running),
  };
}

let schedulerControlQueue = Promise.resolve();

function serializeSchedulerControl(fn) {
  const run = schedulerControlQueue.then(fn, fn);
  schedulerControlQueue = run.then(() => {}, () => {});
  return run;
}

async function schedulerControl(args) {
  // Serialize start/stop calls with each other. Starting deliberately does not
  // hold the tick lock, because the scheduler runs its first tick immediately.
  return serializeSchedulerControl(async () => {
    const action = args.action;
    const invoke = () => {
      if (action === 'start') {
        const intervalSec = Number(args.interval_sec ?? 60);
        return scheduler.startDetached({ intervalMs: intervalSec * 1000 });
      }
      return scheduler.stopDetached();
    };
    let result;
    if (action === 'stop') {
      result = await controlLock.withLock(invoke);
    } else {
      result = invoke();
    }
    const current = scheduler.getStatus();
    if (!result.ok) {
      return {
        ok: false,
        action,
        error: result.error || '脚本值守操作失败',
        result,
        status: current,
      };
    }
    return { ok: true, action, result, status: current };
  });
}

async function repair() {
  const captured = await controlLock.withLock(() => captureOutput(() => runner.cmdRepair({})));
  const code = captured.value;
  return {
    ok: code === 0,
    exit_code: code,
    message: sanitizeCliHints(String(captured.output || '').trim()),
  };
}

function shot() {
  const winio = require('../winio');
  const img = winio.printWindow();
  if (!img) return { ok: false, error: 'Melvor2 窗口未找到' };
  const out = path.join(runner.STATE, 'shot.png');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  img.save(out);
  return {
    ok: true,
    path: relative(out),
    size: img.size || null,
  };
}

function tailFile(file, maxLines, maxChars) {
  try {
    let lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
    if (maxLines) lines = lines.slice(-maxLines);
    let text = lines.join('\n');
    if (text.length > maxChars) text = text.slice(-maxChars);
    return text || null;
  } catch (_) {
    return null;
  }
}

function diagnose() {
  let statusData = null;
  let statusError = null;
  try {
    statusData = status();
  } catch (e) {
    statusError = String(e && e.message ? e.message : e);
  }
  const tickLog = path.join(runner.STATE, 'tick.log');
  const lastFail = path.join(runner.STATE, 'last_fail.png');
  return {
    generated_at: util.nowStr(),
    status: statusData,
    status_error: statusError,
    scheduler: scheduler.getStatus(),
    fail: util.readJson(runner.FAIL, null),
    auto_repair: selfRepair.loadState(),
    logs: {
      tick_log_tail: tailFile(tickLog, 80, 14000),
      log_jsonl_tail: tailFile(runner.LOG, 30, 12000),
      history_tail: tailFile(runner.HISTORY, 80, 12000),
    },
    files: {
      summary: runner.SUMMARY_REL,
      history: runner.HISTORY_REL,
      tick_log: relative(tickLog),
      log_jsonl: relative(runner.LOG),
      hourly_reports: '.runtime/hourly_reports.jsonl',
      last_fail_image: fs.existsSync(lastFail) ? relative(lastFail) : null,
    },
  };
}

function jobStatus(args) {
  let job;
  try {
    job = jobs.getJob(args.job_id);
  } catch (e) {
    return { ok: false, error: String(e && e.message ? e.message : e) };
  }
  if (!job) return { ok: false, error: `未找到 job ${args.job_id}` };
  return Object.assign({ ok: true }, jobs.view(job));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function jobWait(args) {
  const timeoutMs = Math.min(Math.max(Number(args.timeout_ms ?? 15000), 0), 30000);
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const current = jobStatus(args);
    if (!current.ok) return current;
    if (current.status === 'succeeded' || current.status === 'failed' || Date.now() >= deadline) {
      return Object.assign(current, { timed_out: current.status !== 'succeeded' && current.status !== 'failed' });
    }
    await sleep(250);
  }
}

function startTickJob() {
  return jobs.startJob('tick', {});
}

function startPlaybookJob(args) {
  return jobs.startJob('playbook', {
    playbook: args.playbook,
    item: args.item || null,
    stop: Boolean(args.stop),
    equip: Boolean(args.equip),
  });
}

function startSyncDataJob(args) {
  return jobs.startJob('sync_data', { force: Boolean(args.force) });
}

module.exports = {
  status,
  preview,
  advise,
  reportContext,
  reportSave,
  goalsSet,
  goalsClear,
  schedulerControl,
  repair,
  shot,
  diagnose,
  jobStatus,
  jobWait,
  startTickJob,
  startPlaybookJob,
  startSyncDataJob,
  guide,
};
