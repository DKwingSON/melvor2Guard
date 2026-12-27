'use strict';
/**
 * Detached worker for a single persistent MCP job. It survives the MCP server
 * and host session that started it and writes its result to the job record.
 */
const runner = require('../runner');
const { nowStr } = require('../util');
const { getJob, updateJob } = require('./job_store');
const controlLock = require('./control_lock');
const { captureOutput, captureOutputAsync } = require('./capture');

function buildPlaybookArgs(params) {
  const args = { playbook: params.playbook, dry_run: false };
  if (params.item) args.item = params.item;
  if (params.stop) args.stop = true;
  if (params.equip) args.equip = true;
  return args;
}

async function runJob(job) {
  if (job.type === 'selftest') {
    return captureOutput(() => {
      console.log('selftest ok');
      return 0;
    });
  }
  if (job.type === 'tick') {
    return controlLock.withLock(() => captureOutput(() => {
      try {
        return runner._tick(false, true);
      } catch (exc) {
        const tb = exc && exc.stack ? exc.stack : String(exc);
        runner.recordUnexpectedTick(exc, tb, true);
        return 1;
      }
    }));
  }
  if (job.type === 'playbook') {
    return controlLock.withLock(() => captureOutput(() => runner.cmdPlay(buildPlaybookArgs(job.params || {}))));
  }
  if (job.type === 'sync_data') {
    const sync = require('../sync_game_data');
    return controlLock.withLock(() => captureOutputAsync(
      () => sync.main(job.params && job.params.force ? ['--force'] : []),
    ));
  }
  throw new Error(`未知 job 类型：${job.type}`);
}

async function main() {
  const id = process.argv[2];
  const job = getJob(id);
  if (!job) throw new Error(`未找到 job：${id}`);
  if (job.status !== 'queued') return;

  updateJob(id, { status: 'running', started_at: nowStr(), pid: process.pid });
  let captured = null;
  try {
    captured = await runJob(job);
    const exitCode = Number.isFinite(captured.value) ? captured.value : 0;
    const output = String(captured.output || '').slice(-20000);
    updateJob(id, {
      status: exitCode === 0 ? 'succeeded' : 'failed',
      finished_at: nowStr(),
      exit_code: exitCode,
      result: { exit_code: exitCode, output },
      error: exitCode === 0 ? null : `退出码 ${exitCode}`,
    });
  } catch (e) {
    const message = e && e.stack ? e.stack : String(e);
    updateJob(id, {
      status: 'failed',
      finished_at: nowStr(),
      exit_code: 1,
      result: captured ? {
        exit_code: 1,
        output: String(captured.output || '').slice(-20000),
      } : null,
      error: message,
    });
  }
}

main().catch((e) => {
  try {
    const id = process.argv[2];
    const job = getJob(id);
    if (job && job.status !== 'succeeded' && job.status !== 'failed') {
      updateJob(id, {
        status: 'failed',
        finished_at: nowStr(),
        exit_code: 1,
        error: e && e.stack ? e.stack : String(e),
      });
    }
  } catch (_) { /* nothing else to do */ }
  process.exitCode = 1;
});
