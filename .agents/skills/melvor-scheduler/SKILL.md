---
name: melvor-scheduler
description: 启动、暂停、停止或清理 Melvor Idle 2 guard 的自动运行。用于用户明确要求安装/覆盖/删除 Windows 计划任务、清空目标但保留空跑、或彻底停止 guard 时；调用 scripts/runner.py install-scheduler、uninstall-scheduler、clear-goals；这些都是写操作，不得在用户未明确要求时执行。
---

# guard 自动运行控制

命令都在仓库根执行；以下均为写操作，只在用户明确要求时执行，不要主动运行。

- 安装/确认每 5 分钟计划任务（默认名 `MelvorIdleTrainer`，生成 `scripts/run_tick.cmd` 与 `scripts/run_tick_hidden.vbs` 隐藏启动器）：
  `python scripts/runner.py install-scheduler`
- 删除计划任务（彻底停止自动运行）：
  `python scripts/runner.py uninstall-scheduler`
- 只停操作、保留计划任务空跑：
  `python scripts/runner.py clear-goals`
- 彻底停止：先 `uninstall-scheduler`，必要时再 `clear-goals`。

用户只说“停止 guard”时，先区分是只想停当前操作（`clear-goals`）还是彻底停止自动运行（`uninstall-scheduler`），拿不准先问。修改目标用 `melvor-goals` skill；查询状态用 `melvor-status`。验证计划任务可只读运行 `schtasks /Query /TN MelvorIdleTrainer /V /FO LIST`。

边界：只通过仓库脚本操作；不改游戏文件、存档或内存；运行态文件不手改、不入库。计划任务说明见 [references/manual.md](../../../references/manual.md)。
