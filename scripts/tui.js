#!/usr/bin/env node
'use strict';
/**
 * Melvor2Guard read-only terminal dashboard.
 *
 * Usage:
 *   node scripts/tui.js
 *   npm run tui        (PowerShell: npm.cmd run tui if npm.ps1 is blocked)
 *
 * This entry point is CommonJS only so `node scripts/tui.js` keeps working in
 * a package without "type": "module". The OpenTUI application itself is ESM.
 */
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { spawnSync } = require('node:child_process');

const HELP = [
  'Melvor2Guard 值守观察台（TUI 托管值守）',
  '',
  '用法:',
  '  node scripts/tui.js',
  '  npm run tui      （PowerShell 若禁止 npm.ps1，用 npm.cmd run tui）',
  '',
  '说明:',
  '  - 查看值守/tick 状态、当前进度、目标链、补给、历史与错误。',
  '  - 打开 TUI 即托管脚本值守：立即执行首轮 tick，之后每 60 秒串行一次。',
  '  - 按 q 退出时停止调度并等待正在执行的 tick 收尾；关闭 TUI 后不再自动 tick。',
  '  - 不再支持独立后台调度（scheduler.js start/run 已禁用）；只读查看请用 runner.js status。',
  '  - 左侧“实时存档”每 5 秒运行一次只读的 runner.js status --json；',
  '    右侧“上次 tick”读取 .runtime/status.json；tick 存活来自 scheduler.json 心跳与 PID。',
  '  - 需要 Node.js >= 26.4，在 Windows Terminal 中运行（推荐 120×30 以上）。',
  '',
  '按键:',
  '  Tab / Shift+Tab / 1-6   选择区域',
  '  Enter 或再次单击区域     打开完整详情',
  '  Esc                     从详情返回总览',
  '  ↑↓ / j k                滚动总览或详情',
  '  ←→ / h l                总览过宽时横向滚动',
  '  PgUp / PgDn / Space     按页滚动',
  '  r                       立即刷新实时快照',
  '  q / Ctrl+C              退出（停止后续 tick，等待本轮收尾）',
  '  鼠标左键                单击选中；再次点击/双击打开详情；滚轮滚动',
].join('\n');

function checkNodeVersion() {
  const parts = String(process.versions.node || '0.0.0').split('.').map(Number);
  const major = parts[0] || 0;
  const minor = parts[1] || 0;
  if (major < 26 || (major === 26 && minor < 4)) {
    console.error(`需要 Node.js >= 26.4 才能运行 TUI（当前 ${process.versions.node}）。`);
    console.error('@opentui/core 使用 Node.js 原生 FFI 与 ESM，较低版本无法加载。');
    return false;
  }
  return true;
}

async function run() {
  if (!checkNodeVersion()) {
    process.exitCode = 1;
    return;
  }
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    console.log(HELP);
    return;
  }
  if (args.length > 0) {
    console.error(`未知参数：${args[0]}\n`);
    console.error(HELP);
    process.exitCode = 2;
    return;
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.error('TUI 需要在交互式终端中运行（例如 Windows Terminal），不能在管道或重定向输出中使用。');
    process.exitCode = 1;
    return;
  }
  // @opentui/core uses Node's FFI. Re-exec with the documented flag and hide
  // the experimental warning so it does not leak onto the restored shell.
  if (!process.execArgv.includes('--no-warnings')) {
    const child = spawnSync(
      process.execPath,
      ['--no-warnings', '--experimental-ffi', __filename, ...args],
      { stdio: 'inherit', env: process.env },
    );
    if (child.error) {
      console.error(`TUI 启动失败：${child.error.message}`);
      process.exitCode = 1;
    } else {
      process.exitCode = child.status === null ? 1 : child.status;
    }
    return;
  }
  const mod = await import(pathToFileURL(path.join(__dirname, 'tui_app.mjs')).href);
  const code = await mod.main();
  if (Number.isInteger(code) && code !== 0) process.exitCode = code;
}

run().catch(err => {
  console.error(`TUI 启动失败：${err && err.message ? err.message : err}`);
  if (err && err.stack) console.error(err.stack);
  process.exitCode = 1;
});
