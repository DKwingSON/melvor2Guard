---
name: melvor-troubleshoot
description: 只读预演和排查 Melvor Idle 2 guard 的异常与下一步动作。用户问“为什么没动/为什么阻塞/失败原因/下一步会做什么/预演 tick 或某个 playbook/计划任务是否正常”时使用；运行 status、tick --dry-run、play <name> --dry-run，读取 state/ 日志与 last_fail.png；不真实点击、不改目标/配置/计划任务。
---

# guard 只读预演与排障

命令都在仓库根执行。

1. 先读真实状态：`python scripts/runner.py status`（机器读取加 `--json`），查看当前动作、阶段、判定、失败计数、补给与下一动作。
2. 只读预演决策：
   - 整轮：`python scripts/runner.py tick --dry-run`
   - 单个 playbook：`python scripts/runner.py play <name> --dry-run`
3. 需要时只读查看 `state/tick.log`、`state/log.jsonl`、`state/summary.md`、`state/history.md`、`state/last_fail.png`，并运行 `python scripts/hourly_report.py context`。
4. 按输出现象定位（离线/存档不新鲜、缺少补给、计划未配置、失败/坐标问题等）；判定表、补给树与排障步骤见 [references/manual.md](../../../references/manual.md)，坐标校准见 [references/ui-playbook.md](../../../references/ui-playbook.md)。

边界：`--dry-run` 不点击游戏；本 skill 不运行真实 `tick`/`play`，不点击或修改游戏，不改 goals、plans、ui_map、计划任务或 state 文件（包括 `last_fail.png`）。需要真实执行用 `melvor-run`；需要改方案用 `melvor-playbook`。
