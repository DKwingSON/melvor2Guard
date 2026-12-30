import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const schedulerLib = require('./scheduler.js');

export const TUI_HOST_LAUNCHER = 'tui:opentui';
export const TUI_HOST_KIND = 'tui';

/**
 * Under the strict TUI-only model there is exactly one scheduler owner. A
 * second TUI must not start a competing timer, and an old detached scheduler
 * must be stopped explicitly so an in-flight tick is not killed blindly.
 */
export function preflightHostedScheduler({ status, pid = process.pid } = {}) {
  const current = status === undefined ? schedulerLib.getStatus() : status;
  if (current && current.host === TUI_HOST_KIND && current.pid_alive && current.pid !== pid) {
    return {
      ok: false,
      error: `已有 TUI 托管的值守在运行（PID ${current.pid}）。请先退出那个 TUI，再重新打开。`,
    };
  }
  if (!current || !current.running) return { ok: true };
  if (current.pid === pid) return { ok: true };
  return {
    ok: false,
    error: `检测到旧的独立脚本值守进程（PID ${current.pid}）。当前版本只允许 TUI 托管：请先运行 node scripts/scheduler.js stop 停止旧进程，再重新打开 TUI。`,
  };
}

/**
 * Wrap the shared scheduler loop for the TUI process. Starting the TUI starts
 * the timer immediately; stopping it clears the timer and waits for any
 * in-flight tick child before the caller tears down the terminal.
 */
export function createTuiHost({
  intervalMs = schedulerLib.DEFAULT_INTERVAL_MS,
  pid = process.pid,
  statePath,
  logPath,
  schedulerFactory = schedulerLib.createScheduler,
  tickRunner,
  status,
} = {}) {
  const preflight = preflightHostedScheduler({
    status: status === undefined
      ? schedulerLib.getStatus(statePath ? { statePath } : {})
      : status,
    pid,
  });
  if (!preflight.ok) return { ok: false, error: preflight.error };

  const scheduler = schedulerFactory({
    intervalMs,
    pid,
    launcher: TUI_HOST_LAUNCHER,
    host: TUI_HOST_KIND,
    ...(statePath ? { statePath } : {}),
    ...(logPath ? { logPath } : {}),
    ...(tickRunner ? { tickRunner } : {}),
  });

  let startError = null;
  let startPromise = null;
  let stopPromise = null;

  function start() {
    if (startPromise) return startPromise;
    let raw;
    try {
      raw = scheduler.start();
    } catch (err) {
      startError = String(err && err.message ? err.message : err);
      return Promise.reject(err);
    }
    startPromise = Promise.resolve(raw).catch((err) => {
      startError = String(err && err.message ? err.message : err);
      throw err;
    });
    // Keep an unobserved start failure from becoming an unhandled rejection;
    // main() attaches its own handler to show the failure in the TUI.
    startPromise.catch(() => {});
    return startPromise;
  }

  function stopAndWait() {
    if (stopPromise) return stopPromise;
    stopPromise = (async () => {
      try {
        if (typeof scheduler.stopAndWait === 'function') return await scheduler.stopAndWait();
        if (typeof scheduler.stop === 'function') scheduler.stop();
        if (typeof scheduler.waitForIdle === 'function') await scheduler.waitForIdle();
        return typeof scheduler.getState === 'function' ? scheduler.getState() : null;
      } catch (err) {
        if (!startError) startError = String(err && err.message ? err.message : err);
        return typeof scheduler.getState === 'function' ? scheduler.getState() : null;
      }
    })();
    return stopPromise;
  }

  return {
    ok: true,
    scheduler,
    start,
    stopAndWait,
    getStartError: () => startError,
  };
}
