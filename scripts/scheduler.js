#!/usr/bin/env node
'use strict';
/**
 * Node.js-native scheduler for the guard tick.
 *
 * No Windows Task Scheduler and no schtasks/CMD/VBS wrapper: a Node.js process
 * uses built-in timers (setTimeout) to run `runner.js tick --quiet` every
 * interval (default 60 seconds), sequentially and without overlap. Each tick
 * is a child Node.js process whose stdout/stderr appends to state/tick.log.
 *
 * Commands:
 *   node scripts/scheduler.js start [--interval-sec 60]  start detached scheduler
 *   node scripts/scheduler.js run [--interval-sec 60]    run scheduler in foreground
 *   node scripts/scheduler.js stop                       stop detached scheduler
 *   node scripts/scheduler.js status                     show PID/heartbeat/next run
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { nowStr, readJson, writeJson } = require('./util');

const HERE = __dirname;
const ROOT = path.dirname(HERE);
const STATE = path.join(ROOT, 'state');
const STATE_FILE = path.join(STATE, 'scheduler.json');
const TICK_LOG = path.join(STATE, 'tick.log');
const RUNNER = path.join(HERE, 'runner.js');
const SELF = path.join(HERE, 'scheduler.js');
const DEFAULT_INTERVAL_SEC = 60;
const DEFAULT_INTERVAL_MS = DEFAULT_INTERVAL_SEC * 1000;

function timestamp(ms) {
  return nowStr(new Date(ms));
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e && e.code === 'EPERM';
  }
}

function getStatus(options = {}) {
  const statePath = options.statePath || STATE_FILE;
  const state = readJson(statePath, null);
  if (!state || state.type !== 'nodejs-native') {
    return {
      running: false, type: 'none', state: null,
      legacy_type: state && state.type ? state.type : null,
    };
  }
  const alive = pidAlive(state.pid);
  return {
    ...state,
    running: Boolean(alive && state.status === 'running'),
    pid_alive: alive,
  };
}

function spawnTick(options = {}) {
  const runnerPath = options.runnerPath || RUNNER;
  const logPath = options.logPath || TICK_LOG;
  const cwd = options.cwd || ROOT;
  const spawnImpl = options.spawnImpl || spawn;
  return new Promise((resolve) => {
    let fd;
    try {
      fs.mkdirSync(path.dirname(logPath), { recursive: true });
      fd = fs.openSync(logPath, 'a');
    } catch (e) {
      resolve({ ok: false, exit_code: null, error: String(e && e.message ? e.message : e) });
      return;
    }
    let child;
    try {
      child = spawnImpl(options.nodePath || process.execPath, [runnerPath, 'tick', '--quiet'], {
        cwd,
        stdio: ['ignore', fd, fd],
        windowsHide: true,
      });
    } catch (e) {
      try { fs.closeSync(fd); } catch (_) { /* ignore */ }
      resolve({ ok: false, exit_code: null, error: String(e && e.message ? e.message : e) });
      return;
    }
    try { fs.closeSync(fd); } catch (_) { /* ignore */ }
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    child.once('error', (e) => finish({
      ok: false, exit_code: null,
      error: String(e && e.message ? e.message : e),
    }));
    child.once('close', (code, signal) => finish({
      ok: code === 0, exit_code: code, signal: signal || null,
    }));
  });
}

function createScheduler(options = {}) {
  const intervalMs = Number(options.intervalMs ?? DEFAULT_INTERVAL_MS);
  if (!Number.isFinite(intervalMs) || intervalMs < 1000) {
    throw new Error('intervalMs 必须 ≥ 1000 毫秒');
  }
  const statePath = options.statePath || STATE_FILE;
  const logPath = options.logPath || TICK_LOG;
  const runnerPath = options.runnerPath || RUNNER;
  const pid = options.pid ?? process.pid;
  const now = options.now || Date.now;
  const setTimer = options.setTimer || setTimeout;
  const clearTimer = options.clearTimer || clearTimeout;
  const tickRunner = options.tickRunner || (() => spawnTick({
    runnerPath, logPath, cwd: ROOT,
  }));

  let timer = null;
  let running = false;
  let stopping = false;
  let nextDue = null;
  let state = null;

  const persist = () => {
    fs.mkdirSync(path.dirname(statePath), { recursive: true });
    writeJson(statePath, state);
  };

  async function runCycle() {
    if (running || stopping) return null;
    running = true;
    const started = now();
    let result;
    try {
      result = await tickRunner();
    } catch (e) {
      result = { ok: false, exit_code: null, error: String(e && e.message ? e.message : e) };
    }
    const finished = now();
    const lastRun = {
      started_at: timestamp(started),
      finished_at: timestamp(finished),
      duration_ms: Math.max(0, finished - started),
      ok: Boolean(result && result.ok),
      exit_code: result && result.exit_code !== undefined ? result.exit_code : null,
    };
    if (result && result.error) lastRun.error = result.error;
    state.heartbeat = timestamp(finished);
    state.last_run = lastRun;
    try {
      persist();
    } catch (e) {
      state.last_state_error = String(e && e.message ? e.message : e);
    }
    running = false;
    return result;
  }

  async function loop() {
    await runCycle();
    if (stopping) return;
    let delay = intervalMs;
    try {
      const t = now();
      nextDue += intervalMs;
      while (nextDue <= t) nextDue += intervalMs;
      delay = Math.max(0, nextDue - t);
      state.next_run_at = timestamp(nextDue);
      state.status = 'running';
      persist();
    } catch (e) {
      state.last_state_error = String(e && e.message ? e.message : e);
    }
    if (stopping) return;
    timer = setTimer(() => {
      timer = null;
      return loop();
    }, delay);
  }

  async function start() {
    if (stopping) throw new Error('调度器已停止，不能重新 start');
    const existing = getStatus({ statePath });
    if (existing.running && existing.pid !== pid) {
      throw new Error(`Node.js 调度器已在运行（PID ${existing.pid}）`);
    }
    const startedAt = now();
    nextDue = startedAt;
    state = {
      type: 'nodejs-native',
      status: 'running',
      pid,
      interval_ms: intervalMs,
      interval_sec: Math.round(intervalMs / 1000),
      started_at: timestamp(startedAt),
      heartbeat: timestamp(startedAt),
      next_run_at: null,
      last_run: null,
      launcher: 'node:timers/setTimeout',
      runner: 'scripts/runner.js tick --quiet',
      log: 'state/tick.log',
    };
    persist();
    await loop();
    return state;
  }

  function stop() {
    if (stopping) return state;
    stopping = true;
    if (timer !== null) {
      clearTimer(timer);
      timer = null;
    }
    if (state) {
      state.status = 'stopped';
      state.stopped_at = timestamp(now());
      state.next_run_at = null;
      try { persist(); } catch (_) { /* best effort */ }
    }
    return state;
  }

  return {
    start, stop, runCycle,
    getState: () => state,
    isRunning: () => Boolean(state && state.status === 'running' && !stopping),
    intervalMs,
  };
}

function waitUntil(predicate, timeoutMs = 5000, stepMs = 100) {
  const sab = new Int32Array(new SharedArrayBuffer(4));
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    Atomics.wait(sab, 0, 0, stepMs);
  }
  return Boolean(predicate());
}

function startDetached(options = {}) {
  const intervalMs = Number(options.intervalMs ?? DEFAULT_INTERVAL_MS);
  if (!Number.isFinite(intervalMs) || intervalMs < 1000) {
    return { ok: false, error: 'intervalMs 必须 ≥ 1000 毫秒' };
  }
  const statePath = options.statePath || STATE_FILE;
  const existing = getStatus({ statePath });
  if (existing.running) return { ok: true, already: true, pid: existing.pid };
  const spawnImpl = options.spawnImpl || spawn;
  let spawnError = null;
  let child;
  try {
    child = spawnImpl(options.nodePath || process.execPath,
      [options.schedulerPath || SELF, 'run', '--interval-sec', String(Math.round(intervalMs / 1000))],
      { cwd: ROOT, detached: true, stdio: 'ignore', windowsHide: true });
  } catch (e) {
    return { ok: false, error: String(e && e.message ? e.message : e) };
  }
  child.once('error', (e) => { spawnError = e; });
  child.unref();
  if (!child.pid) {
    return { ok: false, error: '无法启动 Node.js 调度器子进程（可能被当前沙箱或权限策略限制）' };
  }
  const confirmed = waitUntil(() => {
    const st = getStatus({ statePath });
    return Boolean(st.running && st.pid === child.pid);
  }, options.timeoutMs ?? 5000, options.stepMs ?? 100);
  if (!confirmed) {
    return {
      ok: false, pid: child.pid || null,
      error: spawnError ? String(spawnError.message || spawnError) : '调度器进程未能确认启动',
    };
  }
  return { ok: true, already: false, pid: child.pid };
}

function stopDetached(options = {}) {
  const statePath = options.statePath || STATE_FILE;
  const status = getStatus({ statePath });
  if (!status.type || status.legacy_type) {
    return { ok: true, stopped: false, detail: '没有 Node.js 原生调度器在运行' };
  }
  if (!status.running && !status.pid_alive) {
    try {
      const st = readJson(statePath, null);
      if (st && st.type === 'nodejs-native' && st.status !== 'stopped') {
        st.status = 'stopped';
        st.stopped_at = timestamp(Date.now());
        st.next_run_at = null;
        writeJson(statePath, st);
      }
    } catch (_) { /* best effort */ }
    return { ok: true, stopped: false, detail: 'Node.js 原生调度器未运行' };
  }
  try {
    process.kill(status.pid, 'SIGTERM');
  } catch (e) {
    if (!e || e.code !== 'ESRCH') {
      return { ok: false, error: String(e && e.message ? e.message : e) };
    }
  }
  const exited = waitUntil(() => !pidAlive(status.pid), options.timeoutMs ?? 5000, options.stepMs ?? 100);
  if (!exited) return { ok: false, error: `调度器 PID ${status.pid} 仍在运行` };
  try {
    const st = readJson(statePath, null);
    if (st && st.type === 'nodejs-native') {
      st.status = 'stopped';
      st.stopped_at = timestamp(Date.now());
      st.next_run_at = null;
      writeJson(statePath, st);
    }
  } catch (_) { /* best effort */ }
  return { ok: true, stopped: true, pid: status.pid };
}

function parseIntervalSec(argv) {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    let raw = null;
    if (a === '--interval-sec') raw = argv[++i];
    else if (a.startsWith('--interval-sec=')) raw = a.slice('--interval-sec='.length);
    if (raw !== null) {
      if (!/^\d+$/.test(String(raw)) || Number(raw) < 1) return null;
      return Number(raw);
    }
  }
  return DEFAULT_INTERVAL_SEC;
}

function printStatus(options = {}) {
  const st = getStatus(options);
  if (st.running) {
    console.log(`Node.js 原生调度器：运行中（PID ${st.pid}，每 ${st.interval_sec ?? Math.round((st.interval_ms || 0) / 1000)} 秒）`);
    console.log(`启动时间：${st.started_at}    心跳：${st.heartbeat}    下次运行：${st.next_run_at || '计算中'}`);
    if (st.last_run) {
      console.log(`上次 tick：${st.last_run.started_at} -> ${st.last_run.finished_at}` +
        `（${st.last_run.duration_ms} ms，exit=${st.last_run.exit_code}，${st.last_run.ok ? 'OK' : 'FAIL'}）` +
        `${st.last_run.error ? ' ' + st.last_run.error : ''}`);
    }
    console.log(`触发方式：Node.js ${st.launcher || 'setTimeout'}；子进程：${st.runner || 'scripts/runner.js tick --quiet'}；日志：${st.log || 'state/tick.log'}`);
    return 0;
  }
  if (st.legacy_type) {
    console.log(`Node.js 原生调度器：未运行（检测到旧状态 ${st.legacy_type}，已忽略；启动：node scripts/scheduler.js start）`);
    return 1;
  }
  console.log('Node.js 原生调度器：未运行（启动：node scripts/scheduler.js start）');
  return 1;
}

async function main(argv = process.argv.slice(2)) {
  const cmd = argv[0];
  const intervalSec = parseIntervalSec(argv.slice(1));
  if (intervalSec === null) {
    console.error('参数错误：--interval-sec 需要 ≥1 的整数秒');
    return 2;
  }
  const intervalMs = intervalSec * 1000;
  if (!cmd || cmd === '--help' || cmd === '-h') {
    console.log('用法：node scripts/scheduler.js start|run|stop|status [--interval-sec 60]');
    return cmd ? 0 : 2;
  }
  if (cmd === 'start') {
    const r = startDetached({ intervalMs });
    if (!r.ok) {
      console.error(`启动 Node.js 原生调度器失败：${r.error}`);
      return 1;
    }
    console.log(r.already
      ? `Node.js 原生调度器已在运行（PID ${r.pid}）`
      : `已启动 Node.js 原生调度器（PID ${r.pid}，每 ${intervalSec} 秒执行 tick，立即跑第一轮）`);
    if (!r.already) printStatus();
    return 0;
  }
  if (cmd === 'run') {
    const sched = createScheduler({ intervalMs });
    const shutdown = () => { sched.stop(); process.exit(0); };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
    try {
      await sched.start();
    } catch (e) {
      console.error(`Node.js 原生调度器启动失败：${e && e.message ? e.message : e}`);
      return 1;
    }
    return 0;
  }
  if (cmd === 'stop') {
    const r = stopDetached();
    if (!r.ok) {
      console.error(`停止 Node.js 原生调度器失败：${r.error}`);
      return 1;
    }
    console.log(r.stopped
      ? `已停止 Node.js 原生调度器（PID ${r.pid}）`
      : r.detail || 'Node.js 原生调度器未运行');
    return 0;
  }
  if (cmd === 'status') return printStatus();
  console.error(`未知命令：${cmd}`);
  console.log('用法：node scripts/scheduler.js start|run|stop|status [--interval-sec 60]');
  return 2;
}

module.exports = {
  DEFAULT_INTERVAL_MS,
  STATE_FILE,
  TICK_LOG,
  RUNNER,
  pidAlive,
  timestamp,
  getStatus,
  spawnTick,
  createScheduler,
  startDetached,
  stopDetached,
  parseIntervalSec,
  printStatus,
  main,
};

if (require.main === module) {
  main().then((rc) => {
    if (rc !== undefined && rc !== null) process.exitCode = rc;
  }).catch((e) => {
    console.error(e && e.stack ? e.stack : e);
    process.exitCode = 1;
  });
}
