'use strict';
/**
 * Dedicated worker thread that refreshes the control lock's mtime even while
 * the main thread is blocked in a synchronous tick/playbook run.
 */
const fs = require('node:fs');
const { workerData } = require('node:worker_threads');

const lockPath = workerData && workerData.lockPath;
const ownerPid = String(workerData && workerData.ownerPid);
const intervalMs = Math.max(10, Number(workerData && workerData.intervalMs) || 30000);
let timer = null;

function touch() {
  try {
    const owner = fs.readFileSync(lockPath, 'utf8').trim();
    if (owner !== ownerPid) {
      if (timer) clearInterval(timer);
      timer = null;
      return;
    }
    const now = new Date();
    fs.utimesSync(lockPath, now, now);
  } catch (_) {
    if (timer) clearInterval(timer);
    timer = null;
  }
}

if (lockPath) {
  timer = setInterval(touch, intervalMs);
  touch();
}
