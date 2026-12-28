---
name: melvor-status
description: 只读查询 Melvor Idle 2 脚本值守的当前状态与进度。用户问“现在在干嘛、进度多少、目标到哪了、脚本值守状态、补给多少”时使用；运行 scripts/runner.js status（需要历史变化时再运行 scripts/hourly_report.js context），直接回答当前进度、动作、判定、补给与下一动作。只读，不点游戏、不改目标/配置/脚本值守、不保存汇报；“汇报/报告当前状态”或保存定时Agent汇报用 melvor-report，异常排障用 melvor-troubleshoot。
---

# Melvor 进度查询（只读）

本 skill 用于回答“现在在干嘛 / 进度多少 / 目标到哪了 / 脚本值守状态”。命令都在仓库根执行。

1. 运行 `node scripts/runner.js status`（机器读取可加 `--json`），获取实时目标、阶段、等级/XP、当前动作、判定、补给与下一动作。
2. 用户只问“现在在干嘛 / 进度多少”时，直接把 `status` 的真实结果告诉用户：目标与等级/XP 进度、当前动作、判定（在练/在补货/空闲已开始/阻塞）、补给水位、下一动作，以及脚本值守是否运行；不要保存汇报，也不强制套用五字段模板。需要补充历史动作或补给变化时再运行 `node scripts/hourly_report.js context`。
3. 用户要求“汇报 / 报告当前状态”时，改走 `melvor-report` 流程：先用 `hourly_report.js context` 与 `runner.js status` 取上下文，按 [references/report-template.md](../../../references/report-template.md) 的五个字段输出并用 `hourly_report.js save` 保存，最终只输出已保存的五字段正文。

口径：

- `save_progress` 是技能总等级 /（技能数×99），只对应官方六项完成度的 **Skills 项**，不要称为游戏总完成度；官方六项总完成度当前未解析，用户问起要如实说明。
- 不确定时重跑 `status`，不要只读可能过期的 `.runtime/summary.md`。

边界：只做实时状态查询与回答；不要运行真实 `tick`/`play`、不要点击游戏、不要改目标/配置/脚本值守，也不要保存汇报。需要保存定时Agent汇报或用户要求“汇报当前状态”用 `melvor-report`；排查异常或预演下一步用 `melvor-troubleshoot`；设置/清空目标用 `melvor-goals`；真实执行用 `melvor-run`；启停脚本值守用 `melvor-scheduler`。完整判定见 [references/manual.md](../../../references/manual.md)。
