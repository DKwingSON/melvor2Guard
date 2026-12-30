import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

export const LIVE_REFRESH_MS = 5000;
export const CLOCK_REFRESH_MS = 1000;
export const LIVE_TIMEOUT_MS = 20000;
export const HISTORY_DETAIL_LINES = 50;
export const HISTORY_PREVIEW_LINES = 3;
export const MIN_HEARTBEAT_TIMEOUT_MS = 150000;
export const TICK_LOCK_STALE_MS = 150000;

/** Parse the repository's local "YYYY-MM-DD HH:mm:ss" timestamps. */
export function parseClock(value) {
  if (typeof value !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(value.trim());
  if (!m) return null;
  const date = new Date(
    Number(m[1]), Number(m[2]) - 1, Number(m[3]),
    Number(m[4]), Number(m[5]), Number(m[6]),
  );
  const ms = date.getTime();
  return Number.isFinite(ms) ? ms : null;
}

/** Missing files are normal. Malformed files are reported, never thrown. */
export function readJsonDetailed(file) {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    return { exists: true, value: JSON.parse(raw), error: null };
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { exists: false, value: null, error: null };
    }
    return {
      exists: true,
      value: null,
      error: String(err && err.message ? err.message : err),
    };
  }
}

export function readJsonOptional(file) {
  return readJsonDetailed(file).value;
}

export function readTextOptional(file, maxChars = 16000) {
  try {
    const text = fs.readFileSync(file, 'utf8');
    return { exists: true, text: text.slice(-maxChars), error: null };
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { exists: false, text: null, error: null };
    }
    return {
      exists: true,
      text: null,
      error: String(err && err.message ? err.message : err),
    };
  }
}

export function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err && err.code === 'EPERM';
  }
}

export function readTickLock(file, nowMs = Date.now()) {
  try {
    const st = fs.statSync(file);
    const ageMs = Math.max(0, nowMs - st.mtimeMs);
    return {
      exists: true,
      ageMs,
      active: ageMs <= TICK_LOCK_STALE_MS,
      stale: ageMs > TICK_LOCK_STALE_MS,
      error: null,
    };
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { exists: false, ageMs: null, active: false, stale: false, error: null };
    }
    return {
      exists: false,
      ageMs: null,
      active: false,
      stale: false,
      error: String(err && err.message ? err.message : err),
    };
  }
}

/** Last `limit` non-empty lines, keeping file order. */
export function readHistoryTail(file, limit = HISTORY_DETAIL_LINES) {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const lines = raw.split(/\r?\n/).filter(line => line.trim() !== '');
    return { exists: true, lines: lines.slice(-limit), error: null };
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { exists: false, lines: [], error: null };
    }
    return {
      exists: true,
      lines: [],
      error: String(err && err.message ? err.message : err),
    };
  }
}

/**
 * history.md lines look like:
 * - 2026-12-31 02:05:07 | [busy_ok] message | 当前 ... | 操作 ...
 */
export function parseHistoryLine(raw) {
  const line = String(raw || '').trim().replace(/^-\s+/, '');
  const parts = line.split(' | ');
  const time = parts[0] || '';
  const summary = parts[1] || '';
  const modeMatch = /^\[([^\]]+)\]\s*(.*)$/.exec(summary);
  const mode = modeMatch ? modeMatch[1] : '';
  const message = modeMatch ? modeMatch[2] : summary;
  const active = parts[2] ? parts[2].replace(/^当前\s*/, '') : '';
  const operation = parts[3] ? parts[3].replace(/^操作\s*/, '') : '';
  return { time, mode, message, active, operation, raw: line };
}

export function schedulerHeartbeatTimeout(intervalMs) {
  const interval = Number(intervalMs) > 0 ? Number(intervalMs) : 60000;
  return Math.max(interval * 2, MIN_HEARTBEAT_TIMEOUT_MS);
}

/**
 * Derive a trustworthy tick-state view. A "running" label is only reported
 * when the state says running, the PID is alive, and the heartbeat is fresh.
 */
export function buildSchedulerView(state, {
  pidAliveFn = pidAlive,
  nowMs = Date.now(),
  lock = null,
  fileError = null,
} = {}) {
  const intervalMs = Number(state && state.interval_ms)
    || Number(state && state.interval_sec) * 1000
    || 60000;
  const timeoutMs = schedulerHeartbeatTimeout(intervalMs);
  const heartbeatMs = parseClock(state && state.heartbeat);
  const nextRunMs = parseClock(state && state.next_run_at);
  const base = {
    exists: Boolean(state),
    state,
    fileError,
    intervalMs,
    timeoutMs,
    heartbeatMs,
    heartbeatAgeMs: heartbeatMs === null ? null : Math.max(0, nowMs - heartbeatMs),
    nextRunMs,
    nextRunInMs: null,
    lock,
    intervalSec: Math.round(intervalMs / 1000),
    lastRun: state && state.last_run ? state.last_run : null,
    lastRunOk: state && state.last_run && state.last_run.ok === true
      ? true
      : state && state.last_run && state.last_run.ok === false ? false : null,
    lastRunDurationMs: state && state.last_run && Number.isFinite(state.last_run.duration_ms)
      ? state.last_run.duration_ms : null,
    running: false,
    pid: state && state.pid ? state.pid : null,
    pidAlive: false,
    stoppedAt: state && state.stopped_at ? state.stopped_at : null,
    startedAt: state && state.started_at ? state.started_at : null,
  };

  if (!state || state.type !== 'nodejs-native') {
    return {
      ...base,
      code: 'missing',
      label: fileError ? '值守状态读取失败' : '未发现值守状态',
      reason: fileError || (state ? `未知值守类型 ${state.type || '?'}` : '缺少 .runtime/scheduler.json'),
      severity: 'warn',
    };
  }

  const alive = Boolean(pidAliveFn(state.pid));
  base.pidAlive = alive;

  if (state.status === 'running') {
    if (!alive) {
      return {
        ...base,
        code: 'stale',
        label: '异常：进程不存在',
        reason: '状态标记为 running，但 PID 已不存在',
        severity: 'error',
      };
    }
    if (heartbeatMs === null) {
      return {
        ...base,
        code: 'stale',
        label: '异常：没有有效心跳',
        reason: '状态标记为 running，但 heartbeat 缺失或无法解析',
        severity: 'error',
      };
    }
    if (nowMs - heartbeatMs > timeoutMs) {
      return {
        ...base,
        code: 'stale',
        label: '异常：心跳超时',
        reason: `最近心跳距今超过 ${Math.round(timeoutMs / 1000)} 秒`,
        severity: 'error',
      };
    }
    return {
      ...base,
      running: true,
      nextRunInMs: nextRunMs === null ? null : Math.max(0, nextRunMs - nowMs),
      code: 'running',
      label: '运行中',
      reason: null,
      severity: 'ok',
    };
  }

  if (state.status === 'stopped') {
    if (alive) {
      return {
        ...base,
        code: 'stale',
        label: '异常：状态与进程不符',
        reason: '状态为 stopped，但 PID 仍然存活',
        severity: 'error',
      };
    }
    return {
      ...base,
      code: 'stopped',
      label: '已停止',
      reason: state.stopped_at ? null : '状态为 stopped，但没有 stopped_at，可能不是正常停止',
      severity: 'warn',
    };
  }

  return {
    ...base,
    code: 'stale',
    label: '异常：未知值守状态',
    reason: `scheduler.json 的 status=${JSON.stringify(state.status ?? null)}`,
    severity: 'error',
  };
}

/**
 * Run the read-only status command and return its JSON. This never calls tick,
 * never touches the game window, and is the only child process this TUI starts.
 */
export function fetchLiveSnapshot({
  root,
  nodePath = process.execPath,
  timeoutMs = LIVE_TIMEOUT_MS,
  spawnImpl = spawn,
} = {}) {
  return new Promise((resolve, reject) => {
    const runnerPath = path.join(root, 'scripts', 'runner.js');
    let child;
    try {
      child = spawnImpl(nodePath, [runnerPath, 'status', '--json'], {
        cwd: root,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      reject(new Error(`无法启动只读状态查询：${err.message || err}`));
      return;
    }

    let stdout = '';
    let stderr = '';
    let stdoutBytes = 0;
    let settled = false;
    let timer = null;

    const finish = (err, killFirst = false) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (killFirst && child && typeof child.kill === 'function') {
        try { child.kill(); } catch (_) { /* best effort */ }
      }
      if (err) {
        reject(err);
        return;
      }
      try {
        const data = JSON.parse(stdout);
        if (!data || typeof data !== 'object' || Array.isArray(data)) {
          throw new Error('返回内容不是 JSON 对象');
        }
        resolve(data);
      } catch (parseErr) {
        reject(new Error(`实时快照 JSON 解析失败：${parseErr.message}`));
      }
    };

    timer = setTimeout(() => {
      finish(new Error(`实时快照读取超时（${timeoutMs} ms）`), true);
    }, timeoutMs);

    if (child.stdout) {
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', chunk => {
        stdoutBytes += Buffer.byteLength(chunk, 'utf8');
        if (stdoutBytes > 8 * 1024 * 1024) {
          finish(new Error('实时快照输出超过 8 MB'), true);
          return;
        }
        stdout += chunk;
      });
    }
    if (child.stderr) {
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', chunk => {
        stderr = (stderr + chunk).slice(-4000);
      });
    }
    child.once('error', err => finish(new Error(`无法启动只读状态查询：${err.message || err}`)));
    child.once('close', (code, signal) => {
      if (code === 0) {
        finish(null);
        return;
      }
      const tail = stderr.trim().split(/\r?\n/).slice(-3).join(' / ');
      finish(new Error(`只读状态查询失败（退出码 ${code ?? 'null'}${signal ? `，信号 ${signal}` : ''}）${tail ? `：${tail}` : ''}`));
    });
  });
}

export function createStatusService({
  root,
  now = () => Date.now(),
  liveFetcher = () => fetchLiveSnapshot({ root }),
  refreshIntervalMs = LIVE_REFRESH_MS,
  clockIntervalMs = CLOCK_REFRESH_MS,
  historyLimit = HISTORY_DETAIL_LINES,
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
  pidAliveFn = pidAlive,
} = {}) {
  const stateDir = path.join(root, '.runtime');
  const files = {
    scheduler: path.join(stateDir, 'scheduler.json'),
    status: path.join(stateDir, 'status.json'),
    history: path.join(stateDir, 'history.md'),
    autoRepair: path.join(stateDir, 'auto_repair.json'),
    fail: path.join(stateDir, 'fail.json'),
    lock: path.join(stateDir, 'tick.lock'),
  };

  let raw = emptyFiles();
  let live = null;
  let liveMeta = {
    status: 'loading',
    refreshing: false,
    lastAttemptAt: null,
    lastSuccessAt: null,
    error: null,
  };
  let liveInFlight = null;
  let clockTimer = null;
  let liveTimer = null;
  let stopped = false;
  const listeners = new Set();

  function emptyFiles() {
    return {
      scheduler: { exists: false, value: null, error: null },
      status: { exists: false, value: null, error: null },
      history: { exists: false, lines: [], error: null },
      autoRepair: { exists: false, value: null, error: null },
      fail: { exists: false, text: null, error: null },
      lock: { exists: false, ageMs: null, active: false, stale: false, error: null },
    };
  }

  function emit() {
    for (const listener of listeners) {
      try { listener(); } catch (_) { /* a listener must not stop the poller */ }
    }
  }

  function readFiles() {
    const currentMs = now();
    raw = {
      scheduler: readJsonDetailed(files.scheduler),
      status: readJsonDetailed(files.status),
      history: readHistoryTail(files.history, historyLimit),
      autoRepair: readJsonDetailed(files.autoRepair),
      fail: readTextOptional(files.fail),
      lock: readTickLock(files.lock, currentMs),
    };
  }

  async function refreshLive() {
    if (liveInFlight) return liveInFlight;
    const startedAt = now();
    liveMeta = { ...liveMeta, refreshing: true, lastAttemptAt: startedAt };
    emit();
    liveInFlight = (async () => {
      try {
        const value = await liveFetcher();
        if (!value || typeof value !== 'object') throw new Error('实时快照不是对象');
        live = value;
        liveMeta = {
          status: 'ok',
          refreshing: false,
          lastAttemptAt: startedAt,
          lastSuccessAt: now(),
          error: null,
        };
      } catch (err) {
        liveMeta = {
          ...liveMeta,
          status: 'error',
          refreshing: false,
          lastAttemptAt: startedAt,
          error: String(err && err.message ? err.message : err),
        };
      } finally {
        liveInFlight = null;
        emit();
      }
    })();
    return liveInFlight;
  }

  function start() {
    stopped = false;
    readFiles();
    emit();
    refreshLive();
    if (clockIntervalMs > 0) {
      clockTimer = setIntervalFn(() => {
        if (stopped) return;
        readFiles();
        emit();
      }, clockIntervalMs);
      if (clockTimer && typeof clockTimer.unref === 'function') clockTimer.unref();
    }
    if (refreshIntervalMs > 0) {
      liveTimer = setIntervalFn(() => {
        if (stopped) return;
        refreshLive();
      }, refreshIntervalMs);
      if (liveTimer && typeof liveTimer.unref === 'function') liveTimer.unref();
    }
  }

  function stop() {
    stopped = true;
    if (clockTimer) clearIntervalFn(clockTimer);
    if (liveTimer) clearIntervalFn(liveTimer);
    clockTimer = null;
    liveTimer = null;
  }

  function getRaw() {
    return { raw, live, liveMeta };
  }

  function onChange(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  return {
    start,
    stop,
    readFiles,
    refreshLive,
    getRaw,
    onChange,
    getModel: atMs => {
      const current = getRaw();
      return {
        raw: current.raw,
        live: current.live,
        liveMeta: current.liveMeta,
        nowMs: atMs ?? now(),
        pidAliveFn,
      };
    },
  };
}
