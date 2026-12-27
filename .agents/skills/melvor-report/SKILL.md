---
name: melvor-report
description: 执行 Melvor Idle 2 guard 的定时进度巡检并按固定四字段模板保存汇报。用于每 30 分钟的 DSH 巡检，或用户明确要求“保存/写一份进度汇报、巡检记录”时；运行 scripts/hourly_report.js context，读取 references/report-template.md，写中文汇报后用 hourly_report.js save 写入 state/hourly_reports.jsonl；只读游戏，不运行 tick/play，不改目标、配置或调度器。仅需即时查询进度、不保存记录时用 melvor-status。
---

# 进度巡检与汇报

命令都在仓库根执行。

1. 运行 `node scripts/hourly_report.js context`，读取上次汇报时间、自上次汇报以来的等级/经验/补给/历史变化、当前状态与 `problems`。若出现 `status_stale`、`idle`、`game_offline`、`blocked`、`failure`、`no_goal` 等异常，或需要最新动作，再运行 `node scripts/runner.js status` 核实。
2. 读取 [references/report-template.md](../../../references/report-template.md)，严格按其中四个字段写中文 Markdown 汇报：不增删字段，不写额外说明，整份尽量短。
   - 当前目标与进度：主目标与保底、当前等级/目标等级与 XP 进度；旧目标如实写“未设目标等级与保底”。
   - 当前动作：用日常语言写清此刻在做什么；空闲、阻塞、异常如实写，不写 `busy_ok` 等状态码。
   - 过去一个时间周期的历史动作：从 `context` 的 `last_report_at`（首次汇报用可得历史）到现在，把 `recent_lines` 与补给增减归并成简单序列；每条一行、不超过 50 字，无变化写“无”。
   - 下一个报告周期预期动作：按当前阶段与下一动作写明下一周期预计自动做什么；异常时写明预计的恢复动作或需人工关注的事项。
3. 无论是否正常都必须保存（正文用 `--summary` 传入）：

```powershell
node scripts/hourly_report.js save --summary "<汇报正文>"
```

4. 保存后确认命令输出，最后回复同一份汇报，不要省略保存步骤。

记录位置为 `state/hourly_reports.jsonl`（随 `state/` 被 gitignore）。定时任务配置见 [references/hourly-report.md](../../../references/hourly-report.md)。
DSH 实际定时任务的提示词与摘要流程副本见 [references/dsh-scheduled-task.md](../../../references/dsh-scheduled-task.md)。

边界：只读游戏；只负责巡检并保存汇报（`context` → 四字段正文 → `save`），不要运行 `tick`/`play`、不要点击或修改游戏、不要改 goals/配置/调度器。即时进度问答用 `melvor-status`；异常排查用 `melvor-troubleshoot`。
