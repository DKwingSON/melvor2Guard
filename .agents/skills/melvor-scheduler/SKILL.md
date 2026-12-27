---
name: melvor-scheduler
description: 启停或查看 Melvor Idle 2 guard 的 Node.js 原生每分钟调度器。用户明确要求启动/暂停/停止 guard 自动运行或查看调度状态时使用：运行 node scripts/scheduler.js start|run|stop|status。只负责调度器进程生命周期，不设置/修改/清空目标（用 melvor-goals），不执行单轮 playbook（用 melvor-run）。没有 Windows 计划任务，不使用 schtasks；写操作只在用户明确要求时执行。
---

# guard 的 Node.js 原生调度

命令都在仓库根执行。guard tick 由 [scripts/scheduler.js](../../../scripts/scheduler.js) 使用 Node.js 内置定时器每 60 秒驱动一次；不使用 Windows 任务计划程序，也没有 CMD/VBS 包装器。

- 后台启动调度器（立即运行第一轮 tick，之后每 60 秒串行运行；已在运行时不会重复启动）：
  `node scripts/scheduler.js start`
- 前台运行调度器（便于观察或调试）：
  `node scripts/scheduler.js run`
- 查看 PID、心跳、上次结果、下次运行时间：
  `node scripts/scheduler.js status`
- 停止后台调度器：
  `node scripts/scheduler.js stop`

调度器是普通 Node.js 进程：关闭终端/注销/重启后不保证存活，重启后按需再次执行 `start`。`start` 会立即真实执行一轮 tick，因此只在用户明确要求启动 guard 自动运行后使用。需要单轮真实执行用 `melvor-run`；设置/修改/清空目标用 `melvor-goals`；查询进度用 `melvor-status`；只读排障用 `melvor-troubleshoot`。

边界：只负责调度器进程生命周期（启动/前台运行/停止/查看状态）；不设置、修改或清空目标（用 `melvor-goals`），不执行单轮 playbook（用 `melvor-run`）；只通过仓库脚本操作；不改游戏文件、存档或内存；运行态文件 `state/scheduler.json`、`state/tick.log` 不手改、不入库。说明见 [references/manual.md](../../../references/manual.md)。
