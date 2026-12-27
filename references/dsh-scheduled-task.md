# DSH 定时巡检任务（每 30 分钟）

本文件是仓库内保存的 DSH 原生定时任务提示词，与当前实际调度保持一致。实际调度由 DSH 的 `schedule_edit` 修改；如果调整提示词，需要同时更新本文件与 DSH 任务。

## 调度

- 周期：每 30 分钟，在 Asia/Shanghai 时区的每小时 `:00` 与 `:30` 触发。
- 会话：专用巡检会话（`new_once` 创建）。
- 工具入口：`node scripts/hourly_report.js`（读取上下文、保存汇报）与 `node scripts/runner.js status`（异常或需要最新动作时核实）。
- 读写边界：只读游戏与运行状态；仅通过 `hourly_report.js save` 追加 `state/hourly_reports.jsonl`。不运行 `tick` / `play`，不点击游戏，不改目标、配置或计划任务。
- 汇报格式：严格使用 [report-template.md](report-template.md) 的四个字段，不增删字段、不写额外说明。

## 提示词

```text
每30分钟只读巡检 Melvor2Guard 的 guard 模式进度并保存汇报（在当前工作区根目录操作，使用 Node.js）。

1. 运行 `node scripts/hourly_report.js context`，读取上次汇报时间、自上次汇报以来的等级/经验/补给/历史变化、当前状态与 problems。若出现 status_stale、idle、game_offline、blocked、failure、no_goal 等异常，或需要最新动作，再运行 `node scripts/runner.js status` 核实。只读：不要运行 tick/play，不要点击或修改游戏，不要修改 goals、配置或计划任务。
2. 读取 `references/report-template.md`，严格按其中四个字段写中文 Markdown 汇报：不增删字段，不写额外说明，整份尽量短。
   - 当前目标与进度：主目标与保底、当前等级/目标等级与 XP 进度；旧目标如实写“未设目标等级与保底”。
   - 当前动作：用日常语言写清此刻在做什么；空闲、阻塞、异常如实写，不写 `busy_ok` 等状态码。
   - 过去一个时间周期的历史动作：从 context 的 `last_report_at`（首次汇报用可得历史）到现在，把 `recent_lines` 与补给增减归并成简单序列；每条一行、不超过50字，无变化写“无”。
   - 下一个报告周期预期动作：按当前阶段与下一动作写明下一周期预计自动做什么；异常时写明预计的恢复动作或需人工关注的事项。
3. 无论是否正常都必须按模板保存汇报。用 PowerShell 把正文放入 here-string，并作为 `--summary` 参数传给 Node.js：

$report = @'
<汇报正文>
'@
node scripts/hourly_report.js save --summary $report

4. 保存后确认输出（应显示“已保存汇报：state/hourly_reports.jsonl @ ...”），最后输出同一份汇报作为回复。不要省略保存步骤。
```
