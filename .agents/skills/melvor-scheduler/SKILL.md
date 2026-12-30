---
name: melvor-scheduler
description: 打开/退出 TUI 托管并查看 Melvor Idle 2 的脚本值守（实际操作游戏）。用户明确要求启动/暂停/停止脚本值守或查看运行状态时使用：运行 node scripts/tui.js（打开即托管值守，立即执行首轮 tick，之后每 60 秒一次）或 node scripts/scheduler.js status（只读状态）。独立后台/前台调度 scheduler.js start/run 已禁用；关闭/退出 TUI 即停止后续 tick。只负责脚本值守生命周期，不设置/修改/清空目标（用 melvor-goals），不执行单轮 playbook（用 melvor-run）。没有 Windows 计划任务，不使用 schtasks；写操作只在用户明确要求时执行。
---

# 脚本值守（TUI 托管，Node.js 原生调度）

命令都在仓库根执行。**脚本值守**只能在 `scripts/tui.js` 打开的交互式 TUI 中运行：TUI 进程内的 `scripts/scheduler.js` 用 Node.js 内置定时器驱动，打开即立即执行首轮 `runner.js tick --quiet`，之后每 60 秒串行一次；实际读取存档、判断并操作游戏。关闭/退出 TUI（`q`、Ctrl+C 或关闭终端）后不再触发新的 tick；按 `q` 退出时还会等待正在执行的 tick 收尾。独立后台/前台调度（`node scripts/scheduler.js start|run`）已禁用，不使用 Windows 任务计划程序、`schtasks` 或 CMD/VBS 包装器。

- 启动脚本值守（打开 TUI 即启动，TUI 需保持打开）：
  `node scripts/tui.js` 或 `npm run tui`
- 停止脚本值守：在 TUI 内按 `q` / Ctrl+C（或关闭终端）；不要在命令行直接杀进程。
- 查看脚本值守状态（只读；PID、心跳、上次结果、下次运行时间）：
  `node scripts/scheduler.js status`
- `node scripts/scheduler.js stop` 仅用于清理旧版本遗留的独立后台进程；值守由 TUI 托管时该命令会拒绝并提示在 TUI 内退出。

脚本值守需要 Windows Terminal（或其他交互式终端）、Node.js ≥26.4 和 `npm ci` 安装的依赖。打开 `node scripts/tui.js` 会立即真实执行一轮 tick，因此只在用户明确要求启动/继续值守后打开。定时Agent汇报只读巡检，不会也不得启动 TUI 或恢复值守。需要单轮真实执行用 `melvor-run`；设置/修改/清空目标用 `melvor-goals`；查询进度用 `melvor-status`；排障与预演用 `melvor-troubleshoot`。

边界：只负责脚本值守生命周期（打开 TUI 启动、在 TUI 内退出停止、查看状态）；不设置、修改或清空目标（用 `melvor-goals`），不执行单轮 playbook（用 `melvor-run`）；只通过仓库脚本操作；不改游戏文件、存档或内存；运行态文件 `.runtime/scheduler.json`、`.runtime/tick.log` 不手改、不入库。说明见 [references/tui.md](../../../references/tui.md) 与 [references/manual.md](../../../references/manual.md)。
