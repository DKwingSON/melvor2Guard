#!/usr/bin/env node
/**
 * Melvor Idle 2 MCP server (stdio).
 *
 * This is the only agent-facing interface. The legacy CLI entry points remain
 * internal/manual adapters and are never invoked by the MCP tool handlers.
 */
import { createRequire } from 'node:module';
import { format } from 'node:util';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const require = createRequire(import.meta.url);

// stdout is the MCP transport: never let engine/legacy console.log reach it.
const toStderr = (...args) => process.stderr.write(format(...args) + '\n');
console.log = toStderr;
console.info = toStderr;
console.debug = toStderr;

const preflight = require('./mcp/preflight.js');
let startup;
try {
  startup = preflight.requireStartup();
} catch (e) {
  process.stderr.write(`[melvor-mcp] ${e && e.message ? e.message : e}\n`);
  process.exit(1);
}
for (const warning of startup.warnings || []) {
  process.stderr.write(`[melvor-mcp] preflight warning: ${warning}\n`);
}

const service = require('./mcp/service.js');
const guide = require('./mcp/guide.js');
const planner = require('./planner.js');

const server = new McpServer({ name: 'melvor', version: '1.0.0' });

function jsonResult(value, isError = false) {
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 1);
  const result = { content: [{ type: 'text', text }] };
  if (isError) {
    result.isError = true;
  } else if (value && typeof value === 'object' && !Array.isArray(value)) {
    result.structuredContent = value;
  }
  return result;
}

function wrap(handler) {
  return async (args = {}, extra) => {
    try {
      const value = await handler(args || {}, extra);
      const failed = value && typeof value === 'object' && value.ok === false;
      return jsonResult(value, Boolean(failed));
    } catch (e) {
      const message = String(e && e.message ? e.message : e);
      return jsonResult({ ok: false, error: message, code: e && e.code ? e.code : null }, true);
    }
  };
}

const READ = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};
const READ_UNSTABLE = Object.assign({}, READ, { idempotentHint: false });
const WRITE = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: false,
};
const WRITE_LOCAL = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
};
const WRITE_NETWORK = Object.assign({}, WRITE, { openWorldHint: true });

const guideTopic = z.enum(['overview', 'goals', 'report', 'troubleshoot']);

// ---------------------------------------------------------------- read-only

server.registerTool('melvor_status', {
  title: 'Melvor status',
  description: '只读：读取当前存档、目标与进度、当前动作、判定、补给、失败和调度器状态，以及下一步动作。用户问进度或“现在在干嘛”时先调用它，不要猜。',
  inputSchema: {},
  annotations: READ_UNSTABLE,
}, wrap(async () => service.status()));

server.registerTool('melvor_preview', {
  title: 'Melvor preview',
  description: '只读预演，不点击游戏：不传 playbook 时返回下一轮 tick 的计划；传 playbook 时只对该 playbook 做 dry-run。',
  inputSchema: {
    playbook: z.string().optional().describe('要预演的 playbook 名称；省略则预演下一轮 tick'),
    item: z.string().optional().describe('动态生产 playbook 的目标物品 ID'),
    stop: z.boolean().optional().describe('预演停止当前动作'),
    equip: z.boolean().optional().describe('预演装备动作'),
  },
  annotations: READ_UNSTABLE,
}, wrap(async (args) => service.preview(args)));

server.registerTool('melvor_advise', {
  title: 'Melvor advisor',
  description: '只读：计算指定训练技能当前最有效率的动作/怪物，以及唯一的下一个进阶阈值；不修改目标。',
  inputSchema: {
    skill: z.string().describe('技能名，英文或中文均可，例如 Ranged、Farming、远程、农务'),
  },
  annotations: READ_UNSTABLE,
}, wrap(async (args) => service.advise(args)));

server.registerTool('melvor_report_context', {
  title: 'Melvor report context',
  description: '只读：读取定时汇报所需的上下文，包括上次汇报、当前状态、问题列表、历史动作与补给变化。',
  inputSchema: {},
  annotations: READ_UNSTABLE,
}, wrap(async () => service.reportContext()));

server.registerTool('melvor_guide', {
  title: 'Melvor guide',
  description: '只读：获取操作流程与领域概念文档。遇到目标/保底链、定时汇报、排障等概念不确定时先调用本工具；topic 省略时为总览。',
  inputSchema: {
    topic: guideTopic.optional().describe('overview | goals | report | troubleshoot，默认 overview'),
  },
  annotations: READ,
}, wrap(async (args) => service.guide.getGuide(args.topic || 'overview')));

server.registerTool('melvor_diagnose', {
  title: 'Melvor diagnose',
  description: '只读：汇总当前状态、失败、调度器、自动修复状态及相关日志尾部，用于排查“为什么没动/阻塞/失败”。',
  inputSchema: {},
  annotations: READ_UNSTABLE,
}, wrap(async () => service.diagnose()));

server.registerTool('melvor_job_status', {
  title: 'Melvor job status',
  description: '只读：查询异步 job 的状态、退出码与输出。',
  inputSchema: {
    job_id: z.string().describe('melvor_tick、melvor_playbook_run 或 melvor_game_data_sync 返回的 job id'),
  },
  annotations: READ_UNSTABLE,
}, wrap(async (args) => service.jobStatus(args)));

server.registerTool('melvor_job_wait', {
  title: 'Melvor job wait',
  description: '只读：等待异步 job 完成或等待超时，返回当前状态；不会重复执行任务。',
  inputSchema: {
    job_id: z.string().describe('要等待的 job id'),
    timeout_ms: z.number().int().min(0).max(30000).optional().describe('最多等待毫秒数，默认 15000，最大 30000'),
  },
  annotations: READ_UNSTABLE,
}, wrap(async (args) => service.jobWait(args)));

// ------------------------------------------------------------------- writes

server.registerTool('melvor_goals_set', {
  title: 'Melvor set goals',
  description: '写入目标，覆盖旧目标并清空失败计数。必须同时提供 skill、target_level 和 fallback；缺任何一项先向用户确认，不能臆造。fallback 是按顺序组成的保底链，最后一项必须是 playbook:<name> 或 supply:<Skill>:<rule>，skill:<Skill>:<level> 只能出现在中间。',
  inputSchema: {
    skill: z.string().describe('唯一的主练技能，英文或中文'),
    target_level: z.number().int().min(2).max(planner.SKILL_LEVEL_CAP).describe('目标等级，必须高于当前等级'),
    fallback: z.array(z.string()).min(1).describe('保底链，例如 ["skill:Fletching:40","playbook:ranged:Feathers"]'),
    interrupt: z.boolean().optional().describe('仅当用户明确要求直接接管/别管当前动作时设为 true'),
    note: z.string().optional().describe('附注，可选'),
  },
  annotations: WRITE,
}, wrap(async (args) => service.goalsSet(args)));

server.registerTool('melvor_goals_clear', {
  title: 'Melvor clear goals',
  description: '清空当前目标、状态与失败计数；不会停止脚本值守。只在用户明确要求清空目标时使用。',
  inputSchema: {},
  annotations: WRITE,
}, wrap(async () => service.goalsClear()));

server.registerTool('melvor_tick', {
  title: 'Melvor real tick',
  description: '真实执行一轮 tick：启动异步 job 并立即返回 job id。会向游戏窗口发送输入（最多 3 个动作并等待自动存档校验），只在用户明确要求时使用。用 melvor_job_status / melvor_job_wait 查看结果。',
  inputSchema: {},
  annotations: WRITE,
}, wrap(async () => service.startTickJob()));

server.registerTool('melvor_playbook_run', {
  title: 'Melvor run playbook',
  description: '真实执行指定 playbook：启动异步 job 并立即返回 job id。会操作游戏，只在用户明确要求时使用。用 melvor_job_status / melvor_job_wait 查看结果。',
  inputSchema: {
    playbook: z.string().describe('要执行的 playbook 名称'),
    item: z.string().optional().describe('动态生产 playbook 的目标物品 ID'),
    stop: z.boolean().optional().describe('执行停止当前动作'),
    equip: z.boolean().optional().describe('执行装备动作'),
  },
  annotations: WRITE,
}, wrap(async (args) => service.startPlaybookJob(args)));

server.registerTool('melvor_scheduler_control', {
  title: 'Melvor scheduler control',
  description: '启动或停止脚本值守进程。start 会立即真实执行一轮 tick，之后按间隔自动检查；stop 只停止自动调度，不清目标。只在用户明确要求时使用；用户已明确授权的定时汇报按 melvor_guide(topic="report") 的条件可在值守异常停止时自动恢复（start），状态查询用 melvor_status。',
  inputSchema: {
    action: z.enum(['start', 'stop']).describe('start 或 stop'),
    interval_sec: z.number().int().min(1).max(3600).optional().describe('start 后的检查间隔秒数，默认 60'),
  },
  annotations: WRITE,
}, wrap(async (args) => service.schedulerControl(args)));

server.registerTool('melvor_game_data_sync', {
  title: 'Melvor sync game data',
  description: '启动异步 job 同步官网游戏数据、配方与技能动作表。会联网并改写 scripts/game_data 下的生成文件；用 melvor_job_status / melvor_job_wait 查询结果。',
  inputSchema: {
    force: z.boolean().optional().describe('即使官网构建未变化也强制刷新'),
  },
  annotations: WRITE_NETWORK,
}, wrap(async (args) => service.startSyncDataJob(args)));

server.registerTool('melvor_report_save', {
  title: 'Melvor save report',
  description: '保存一份中文汇报记录（追加到 .runtime/hourly_reports.jsonl）。先用 melvor_report_context 获取上下文，并遵守汇报流程中的五字段格式。',
  inputSchema: {
    summary: z.string().min(1).describe('汇报正文'),
  },
  annotations: WRITE_LOCAL,
}, wrap(async (args) => service.reportSave(args)));

server.registerTool('melvor_repair', {
  title: 'Melvor repair preflight',
  description: '执行自动修复预检（不点击游戏）：扫描近期错误记录并应用安全的自我修复。',
  inputSchema: {},
  annotations: WRITE,
}, wrap(async () => service.repair()));

server.registerTool('melvor_shot', {
  title: 'Melvor screenshot',
  description: '只读排查辅助：截取 Melvor 游戏窗口并保存到 .runtime/shot.png，用于坐标校准或失败排查；不点击游戏。',
  inputSchema: {},
  annotations: WRITE_LOCAL,
}, wrap(async () => service.shot()));

// --------------------------------------------------------------- resources

for (const topic of guide.topics()) {
  server.registerResource(
    `guide-${topic.id}`,
    `melvor://guide/${topic.id}`,
    { title: topic.title, description: topic.description, mimeType: 'text/markdown' },
    async (uri) => {
      const doc = guide.getGuide(topic.id);
      return {
        contents: [{ uri: uri.href, mimeType: 'text/markdown', text: doc.text }],
      };
    },
  );
}

// ----------------------------------------------------------------- prompts

const PROMPTS = [
  ['melvor_operate', 'Melvor 操作总览', 'overview'],
  ['melvor_set_goals', '设置 Melvor 目标', 'goals'],
  ['melvor_report', 'Melvor 定时汇报与自修复', 'report'],
  ['melvor_troubleshoot', 'Melvor 排障与预演', 'troubleshoot'],
];

for (const [name, title, topic] of PROMPTS) {
  server.registerPrompt(name, { title, description: title }, async () => ({
    description: title,
    messages: [{
      role: 'user',
      content: { type: 'text', text: guide.getGuide(topic).text },
    }],
  }));
}

// ------------------------------------------------------------------ start

try {
  const transport = new StdioServerTransport();
  await server.connect(transport);
} catch (e) {
  process.stderr.write(`[melvor-mcp] failed to start: ${e && e.stack ? e.stack : e}\n`);
  process.exitCode = 1;
}
