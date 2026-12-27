---
name: melvor-troubleshoot
description: 只读预演和排查 Melvor Idle 2 脚本值守的异常与下一步动作。用户问“为什么没动/为什么阻塞/失败原因/下一步会做什么/预演 tick 或某个 playbook”时使用；运行 status、tick --dry-run、play <name> --dry-run，读取 state/ 日志与 last_fail.png。只读：不真实点击、不改目标/配置/脚本值守；单纯查询进度用 melvor-status，查看或启停脚本值守用 melvor-scheduler，改方案用 melvor-playbook，真实执行用 melvor-run。
---

# 脚本值守只读预演与排障

命令都在仓库根执行。

1. 先读真实状态：`node scripts/runner.js status`（机器读取加 `--json`），查看当前动作、阶段、判定、失败计数、补给与下一动作；再运行 `node scripts/scheduler.js status` 确认脚本值守是否在运行。
2. 只读预演决策：
   - 整轮：`node scripts/runner.js tick --dry-run`
   - 单个 playbook：`node scripts/runner.js play <name> --dry-run`
3. 需要时只读查看 `state/tick.log`、`state/log.jsonl`、`state/summary.md`、`state/history.md`、`state/last_fail.png`，并运行 `node scripts/hourly_report.js context`。
4. 按输出现象定位（离线/存档不新鲜、缺少补给、调度未启动、失败/坐标问题等）；判定表、补给树与排障步骤见 [references/manual.md](../../../references/manual.md)，坐标校准见 [references/ui-playbook.md](../../../references/ui-playbook.md)。

边界：只做只读排障与预演；`--dry-run` 不点击游戏；不运行真实 `tick`/`play`，不点击或修改游戏，不改 goals、plans、ui_map、state 文件（包括 `last_fail.png`），不改脚本值守状态。单纯查询进度用 `melvor-status`；保存定时Agent汇报用 `melvor-report`；改方案用 `melvor-playbook`；真实执行用 `melvor-run`；启停脚本值守用 `melvor-scheduler`。若脚本值守未运行，“没动”可能是没有自动检查，先看 `scheduler.js status` 与心跳。定时Agent汇报发现异常时也用本 skill 只读检查；确认系统设计问题后按 [references/hourly-report.md](../../../references/hourly-report.md) 由定时任务在独立 worktree 修复并提交待人工评审的 MR（不自动合并），本 skill 本身不改代码。
