import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const require = createRequire(import.meta.url);
const EXPECTED_TOOLS = [
  'melvor_status', 'melvor_preview', 'melvor_advise', 'melvor_report_context',
  'melvor_guide', 'melvor_diagnose', 'melvor_job_status', 'melvor_job_wait',
  'melvor_goals_set', 'melvor_goals_clear', 'melvor_tick', 'melvor_playbook_run',
  'melvor_scheduler_control', 'melvor_game_data_sync', 'melvor_report_save',
  'melvor_repair', 'melvor_shot',
];
const EXPECTED_TOPICS = ['overview', 'goals', 'report', 'troubleshoot'];

const preflight = require('../scripts/mcp/preflight.js');
const startup = preflight.verifyStartup();
assert.equal(startup.ok, true, `preflight failed: ${JSON.stringify(startup, null, 2)}`);
assert.equal(startup.checks.platform, 'win32');
assert.ok(startup.checks.session_id > 0, 'MCP process is not in an interactive session');
assert.equal(startup.checks.window_station, 'WinSta0');
assert.ok(startup.checks.save, 'local Melvor save was not discovered');
if (startup.checks.game_window_found) {
  assert.equal(startup.checks.game_session_id, startup.checks.session_id);
}
assert.equal(preflight.parseCsvLine('"Melvor2.exe","123","Console","6","1,234 K"')[4], '1,234 K');
assert.equal(preflight.evaluateWindowlessProcesses(
  [{ name: 'Melvor2.exe', pid: 1, session_id: 2 }], 1,
).errors.length, 1);
assert.equal(preflight.evaluateWindowlessProcesses(
  [{ name: 'Melvor2.exe', pid: 1, session_id: 1 }], 1,
).errors.length, 0);
assert.equal(preflight.evaluateWindowlessProcesses([], 1).errors.length, 0);

const service = require('../scripts/mcp/service.js');
const core = require('../scripts/core.js');
const originalReadState = core.readState;
try {
  core.readState = (...args) => {
    const state = originalReadState(...args);
    return { ...state, save_time: '2099-01-01 00:00:00', age_s: 42.5, alive: true };
  };
  const status = service.status();
  assert.equal(status.save_time, '2099-01-01 00:00:00');
  assert.equal(status.save_age_s, 42.5);
  assert.equal(status.game_alive, true);
} finally {
  core.readState = originalReadState;
}

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [path.join(ROOT, 'scripts', 'mcp_server.mjs')],
  cwd: ROOT,
  env: { ...process.env },
  stderr: 'pipe',
});
const client = new Client({ name: 'melvor-contract-test', version: '1.0.0' });

try {
  await client.connect(transport);

  const listed = await client.listTools();
  const tools = new Map(listed.tools.map((tool) => [tool.name, tool]));
  for (const name of EXPECTED_TOOLS) {
    assert.ok(tools.has(name), `missing tool ${name}`);
  }
  assert.equal(tools.get('melvor_status').annotations?.readOnlyHint, true);
  assert.equal(tools.get('melvor_preview').annotations?.readOnlyHint, true);
  assert.equal(tools.get('melvor_guide').annotations?.readOnlyHint, true);
  assert.equal(tools.get('melvor_tick').annotations?.readOnlyHint, false);
  assert.equal(tools.get('melvor_goals_set').annotations?.readOnlyHint, false);
  assert.ok(tools.get('melvor_goals_set').inputSchema.required.includes('fallback'));
  assert.ok(tools.get('melvor_goals_set').inputSchema.required.includes('target_level'));
  assert.ok(tools.get('melvor_goals_set').inputSchema.required.includes('skill'));

  const resources = await client.listResources();
  const uris = new Set(resources.resources.map((resource) => resource.uri));
  for (const topic of EXPECTED_TOPICS) {
    assert.ok(uris.has(`melvor://guide/${topic}`), `missing resource melvor://guide/${topic}`);
  }

  const prompts = await client.listPrompts();
  const promptNames = new Set(prompts.prompts.map((prompt) => prompt.name));
  for (const name of ['melvor_operate', 'melvor_set_goals', 'melvor_report', 'melvor_troubleshoot']) {
    assert.ok(promptNames.has(name), `missing prompt ${name}`);
  }

  const guideResult = await client.callTool({ name: 'melvor_guide', arguments: { topic: 'overview' } });
  assert.notEqual(guideResult.isError, true);
  const guideText = guideResult.content?.[0]?.text || '';
  assert.ok(guideText.includes('# Melvor MCP 总览'));
  assert.ok(guideResult.structuredContent?.topic === 'overview');

  const liveStatus = await client.callTool({ name: 'melvor_status', arguments: {} });
  assert.notEqual(liveStatus.isError, true);
  const liveStatusObj = JSON.parse(liveStatus.content?.[0]?.text || '{}');
  assert.ok(liveStatusObj.updated, 'status handler returned no updated timestamp');
  assert.ok('mode' in liveStatusObj, 'status handler returned no mode');
  assert.ok(liveStatusObj.save_age_s === null || typeof liveStatusObj.save_age_s === 'number');

  const reportCtx = await client.callTool({ name: 'melvor_report_context', arguments: {} });
  assert.notEqual(reportCtx.isError, true);
  const reportCtxObj = JSON.parse(reportCtx.content?.[0]?.text || '{}');
  assert.ok(reportCtxObj.now, 'report_context handler returned no now timestamp');
  assert.ok(Array.isArray(reportCtxObj.problems), 'report_context handler returned no problems array');

  for (const topic of EXPECTED_TOPICS) {
    const result = await client.callTool({ name: 'melvor_guide', arguments: { topic } });
    assert.notEqual(result.isError, true, `guide topic ${topic} failed`);
    assert.ok((result.content?.[0]?.text || '').length > 50, `guide topic ${topic} is too short`);
  }

  const missingJob = await client.callTool({ name: 'melvor_job_status', arguments: { job_id: 'does-not-exist' } });
  assert.equal(missingJob.isError, true);

  const jobs = require('../scripts/mcp/job_store.js');
  const started = jobs.startJob('selftest', {});
  assert.equal(started.ok, true, 'selftest job failed to start');
  let finished = null;
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    finished = jobs.getJob(started.job_id);
    if (finished && (finished.status === 'succeeded' || finished.status === 'failed')) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.equal(finished?.status, 'succeeded', `selftest job did not succeed: ${JSON.stringify(finished)}`);
  assert.ok(String(finished.result?.output || '').includes('selftest ok'));

  const originalStartJob = jobs.startJob;
  const jobCalls = [];
  jobs.startJob = (...args) => {
    jobCalls.push(args);
    return { ok: true, job_id: 'stub-job' };
  };
  try {
    assert.equal(service.startTickJob().job_id, 'stub-job');
    assert.deepEqual(jobCalls[0], ['tick', {}]);
    assert.equal(service.startPlaybookJob({ playbook: 'cutting', item: 'MapleLog' }).job_id, 'stub-job');
    assert.deepEqual(jobCalls[1], ['playbook', { playbook: 'cutting', item: 'MapleLog', stop: false, equip: false }]);
    assert.equal(service.startSyncDataJob({ force: true }).job_id, 'stub-job');
    assert.deepEqual(jobCalls[2], ['sync_data', { force: true }]);
  } finally {
    jobs.startJob = originalStartJob;
  }

  console.log(`MCP contract OK: ${tools.size} tools, ${resources.resources.length} resources, ${prompts.prompts.length} prompts`);
} finally {
  await client.close();
}
