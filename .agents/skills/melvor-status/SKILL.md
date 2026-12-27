---
name: melvor-status
description: 只读查询 Melvor Idle 2 guard 模式的当前状态与进度。用户问“现在在干嘛、进度多少、目标到哪了、guard 状态、补给多少”时使用；运行 scripts/runner.js status 和 scripts/hourly_report.js context，按 references/report-template.md 的四个字段回复。只读，不点游戏、不改目标/配置/调度、不保存巡检记录；保存巡检记录用 melvor-report，异常排障用 melvor-troubleshoot。
---

# Melvor 进度查询（只读）

本 skill 用于回答“现在在干嘛 / 进度多少 / 目标到哪了 / guard 状态”。命令都在仓库根执行。

1. 运行 `node scripts/runner.js status`（机器读取可加 `--json`），获取实时目标、阶段、等级/XP、当前动作、判定、补给与下一动作。
2. 运行 `node scripts/hourly_report.js context`，获取上次汇报时间、自上次汇报以来的历史动作与补给增减。
3. 严格按 [references/report-template.md](../../../references/report-template.md) 的四个字段回复，不增删字段、不写额外说明，整份越短越好：
   - **当前目标与进度**：主目标与保底、当前等级/目标等级与 XP 进度、已完成阶段；旧目标如实写“未设目标等级与保底”。
   - **当前动作**：用日常语言写清 `active.entity / active.action`；空闲、阻塞、异常也如实写，不写 `busy_ok` 等状态码。
   - **过去一个时间周期的历史动作**：取 `context` 的 `history.recent_lines` 与补给增减，按动作归并，每条一行且不超过 50 字；没有变化写“无”，无上次汇报时取可得历史。
   - **下一个报告周期预期动作**：按当前阶段与 status 给出的下一动作说明接下来会做什么。

口径：

- `save_progress` 是技能总等级 /（技能数×99），只对应官方六项完成度的 **Skills 项**，不要称为游戏总完成度；官方六项总完成度当前未解析，用户问起要如实说明。
- 不确定时重跑 `status`，不要只读可能过期的 `state/summary.md`。

边界：只做实时状态查询与回答；不要运行真实 `tick`/`play`、不要点击游戏、不要改目标/配置/调度器，也不要保存巡检记录。需要保存巡检记录用 `melvor-report`；排查异常或预演下一步用 `melvor-troubleshoot`；设置/清空目标用 `melvor-goals`；真实执行用 `melvor-run`；启停调度器用 `melvor-scheduler`。完整判定见 [references/manual.md](../../../references/manual.md)。
