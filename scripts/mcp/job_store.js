'use strict';
/** Persistent job records for long-running MCP tool calls. */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const runner = require('../runner');
const { nowStr, readJson, sleepSync } = require('../util');

const HERE = __dirname;
const JOBS_DIR = path.join(runner.STATE, 'mcp', 'jobs');
const WORKER = path.join(HERE, 'job_worker.js');
const JOB_ID_RE = /^[a-z0-9-]+$/;

function ensureDir() {
  fs.mkdirSync(JOBS_DIR, { recursive: true });
}

function validId(id) {
  return JOB_ID_RE.test(String(id || ''));
}

function jobPath(id) {
  if (!validId(id)) throw new Error('无效 job id');
  return path.join(JOBS_DIR, `${id}.json`);
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return Boolean(e && e.code === 'EPERM');
  }
}

function writeJob(job) {
  ensureDir();
  const file = jobPath(job.id);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(job, null, 1), 'utf8');
  let lastError = null;
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      fs.renameSync(tmp, file);
      return;
    } catch (e) {
      lastError = e;
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(e && e.code)) break;
      sleepSync(25);
    }
  }
  try {
    fs.copyFileSync(tmp, file);
    fs.unlinkSync(tmp);
  } catch (e) {
    throw lastError || e;
  }
}

function getJob(id) {
  if (!validId(id)) return null;
  const job = readJson(jobPath(id), null);
  if (!job) return null;
  if (job.status === 'running' && job.pid && !pidAlive(job.pid)) {
    job.status = 'failed';
    job.finished_at = job.finished_at || nowStr();
    job.error = job.error || 'job worker 已退出但没有写入结果';
    job.exit_code = job.exit_code ?? null;
    writeJob(job);
  }
  return job;
}

function updateJob(id, patch) {
  const job = getJob(id);
  if (!job) throw new Error(`未找到 job：${id}`);
  Object.assign(job, patch);
  writeJob(job);
  return job;
}

function createJob(type, params) {
  ensureDir();
  const job = {
    id: `${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`,
    type,
    params: params || {},
    status: 'queued',
    created_at: nowStr(),
    started_at: null,
    finished_at: null,
    pid: null,
    exit_code: null,
    result: null,
    error: null,
  };
  writeJob(job);
  return job;
}

function failQueued(jobId, message) {
  try {
    const job = getJob(jobId);
    if (job && (job.status === 'queued' || job.status === 'running')) {
      updateJob(jobId, { status: 'failed', finished_at: nowStr(), error: message });
    }
  } catch (_) { /* best effort */ }
}

function startJob(type, params) {
  const job = createJob(type, params);
  let child;
  try {
    child = spawn(process.execPath, [WORKER, job.id], {
      cwd: runner.ROOT,
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
  } catch (e) {
    const message = `无法启动 job worker：${e && e.message ? e.message : e}`;
    failQueued(job.id, message);
    return { ok: false, job_id: job.id, status: 'failed', error: message };
  }
  child.once('error', (e) => {
    failQueued(job.id, `job worker 启动失败：${e && e.message ? e.message : e}`);
  });
  child.unref();
  if (!child.pid) {
    const message = '无法启动 job worker（没有子进程 PID）';
    failQueued(job.id, message);
    return { ok: false, job_id: job.id, status: 'failed', error: message };
  }
  return { ok: true, job_id: job.id, status: 'queued', worker_pid: child.pid };
}

function view(job) {
  return {
    job_id: job.id,
    type: job.type,
    status: job.status,
    created_at: job.created_at,
    started_at: job.started_at,
    finished_at: job.finished_at,
    exit_code: job.exit_code ?? null,
    result: job.result ?? null,
    error: job.error ?? null,
  };
}

module.exports = {
  JOBS_DIR,
  WORKER,
  validId,
  pidAlive,
  getJob,
  updateJob,
  createJob,
  startJob,
  view,
};
