'use strict';
/**
 * Cross-process control lock.
 *
 * Reuses the scheduler's tick lock so MCP tools, job workers and the resident
 * scheduler serialize every game-control operation through one lock file.
 */
const fs = require('node:fs');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const runner = require('../runner');

const DEFAULT_TIMEOUT_MS = 90000;
const POLL_MS = 200;
const HEARTBEAT_MS = 30000;
let heartbeat = null;
let heartbeatWorker = null;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function touchLock() {
  try {
    const now = new Date();
    fs.utimesSync(runner.LOCK, now, now);
  } catch (_) { /* lock was released or stolen after a long pause */ }
}

function startHeartbeat() {
  stopHeartbeat();
  try {
    heartbeatWorker = new Worker(path.join(__dirname, 'lock_heartbeat_worker.js'), {
      workerData: { lockPath: runner.LOCK, ownerPid: process.pid, intervalMs: HEARTBEAT_MS },
    });
    heartbeatWorker.unref();
    heartbeatWorker.on('error', () => {});
  } catch (_) {
    // Fallback for environments where worker_threads cannot be started.
    heartbeat = setInterval(touchLock, HEARTBEAT_MS);
    if (heartbeat.unref) heartbeat.unref();
  }
}

function stopHeartbeat() {
  if (heartbeatWorker) {
    const worker = heartbeatWorker;
    heartbeatWorker = null;
    worker.terminate().catch(() => {});
  }
  if (heartbeat) {
    clearInterval(heartbeat);
    heartbeat = null;
  }
}

async function acquire(options = {}) {
  const timeoutMs = Math.max(0, Number(options.timeoutMs ?? DEFAULT_TIMEOUT_MS));
  const deadline = Date.now() + timeoutMs;
  do {
    if (runner.acquireLock()) {
      startHeartbeat();
      return true;
    }
    if (Date.now() >= deadline) return false;
    await sleep(POLL_MS);
  } while (true);
}

function release() {
  stopHeartbeat();
  try {
    const owner = fs.readFileSync(runner.LOCK, 'utf8').trim();
    if (owner === String(process.pid)) fs.unlinkSync(runner.LOCK);
  } catch (_) { /* already released */ }
}

async function withLock(fn, options = {}) {
  const timeoutMs = Math.max(0, Number(options.timeoutMs ?? DEFAULT_TIMEOUT_MS));
  const ok = await acquire({ timeoutMs });
  if (!ok) {
    const err = new Error(`控制锁被占用，等待 ${Math.round(timeoutMs / 1000)} 秒后仍无法执行`);
    err.code = 'CONTROL_BUSY';
    throw err;
  }
  try {
    return await fn();
  } finally {
    release();
  }
}

module.exports = { acquire, release, withLock, DEFAULT_TIMEOUT_MS };
