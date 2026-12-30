---
name: melvor-report
description: 执行 Melvor Idle 2 的定时Agent汇报（DSH 原生定时，检查并保存固定五字段汇报，含必选“修复 Commit”段，没有修复提交时填“无”）。用于按 `references/dsh-scheduled-task.md` 当前分时调度触发的定时Agent汇报，或用户明确要求“汇报/报告当前状态、保存汇报/写一份汇报记录”时；运行 scripts/hourly_report.js context，读取 references/report-template.md，写中文汇报后用 hourly_report.js save 写入 .runtime/hourly_reports.jsonl。若用户明确说“看全局状态 / 全体技能等级 / 游戏完成度”或类似话语，改用按需全局模板（scripts/global_report.js render，不写入五字段记录）。正常时只读；仅在非用户主动停止且用户已授权条件下可用 node scripts/scheduler.js start 恢复异常停止的值守（用户要求停止或 scheduler.json status=stopped 时禁止自动恢复）；发现其他异常时用 melvor-troubleshoot skill 排障，确认为系统设计问题时在本地 main 工作区修复、运行 node tests/test_planner.js 并本地提交 Commit（不推送、不创建 MR）。仅需即时查询进度、不保存记录时用 melvor-status。
---

# 定时Agent汇报与异常自修复

**定时Agent汇报**由 DSH 原生定时任务按当前分时调度触发（工作日高峰每 2 小时、其余含周末每 30 分钟；只看工作日/周末，不处理中国法定节假日与调休，详见 `references/dsh-scheduled-task.md`），检查 [脚本值守](../melvor-scheduler/SKILL.md) 上报的状态并保存汇报。正常时只读；唯一允许的真实操作是用户已明确授权时恢复被异常停止的脚本值守：`scheduler.running=false`、目标存在、游戏在线，且当前空闲或明确正在训练该目标时运行 `node scripts/scheduler.js start`（会立即执行一轮 tick），其余时间不驱动脚本值守、不点击游戏。**用户主动停止的保护**：若用户已明确要求停止值守，或 `.runtime/scheduler.json` 的 `status` 为 `stopped`（正常停止），不得运行 `start` 自动恢复；保持停止并在汇报中说明“用户主动停止，未自动恢复”。其他异常按需使用 `melvor-troubleshoot` skill 只读排障；确认为系统设计问题时直接在本地 `main` 工作区修复并本地提交 Commit（不推送、不创建 MR）。命令都在仓库根执行。

1. 运行 `node scripts/hourly_report.js context`，读取上次汇报时间、自上次汇报以来的等级/经验/补给/历史变化、当前状态与 `problems`。若出现 `status_stale`、`idle`、`game_offline`、`blocked`、`failure`、`no_goal` 等异常，或需要最新动作，再运行 `node scripts/runner.js status` 核实。汇报与排障阶段只读。
2. **值守恢复（用户已授权给定时汇报流程的唯一真实操作）**：查看 `node scripts/runner.js status`、`context` 与 `.runtime/scheduler.json` 的 `status`。**先判断是否主动停止**：若用户已明确要求停止值守（例如对话中说“停止值守”），或 `.runtime/scheduler.json` 的 `status` 为 `stopped`，则视为主动停止，禁止运行 `start`，保持停止并在汇报中写明“用户主动停止，未自动恢复”。仅当值守属于非预期停止（例如 `status` 仍为 `running` 但进程不存活/心跳过期）且用户没有要求保持停止时，才在 `scheduler.running=false`、目标存在、游戏在线（`game_alive=true`）、当前空闲或明确正在训练该目标的情况下运行 `node scripts/scheduler.js start`（会立即真实执行一轮 tick），再用 `node scripts/scheduler.js status` 或 `node scripts/runner.js status` 确认。若目标为空、游戏离线，或当前动作属于其他技能/校准任务，则不抢占，在汇报第 4 段写明未恢复原因。不要运行 `scheduler.js stop`，不运行真实的 `tick`/`play`。
3. 检查问题：若出现异常（如 `status_stale`、长时间 `idle`、心跳不更新、游戏离线、`blocked`、`failure`、调度器状态异常，或系统疑似卡住），加载 `melvor-troubleshoot` skill 检查当前问题（`node scripts/scheduler.js status`、日志、`runner.js status`、`--dry-run` 等），确认是运行环境/游戏状态问题还是系统设计问题。排障保持只读，不真实点击。
4. 自动修复与本地 Commit：根因确认为系统设计问题（如脚本 bug、planner/配置/playbook 缺陷、测试缺失）时，直接在本地 `main` 工作区修复：只改与本问题相关的文件，不改 goals/配置/`.runtime/`/脚本值守，不碰主工作区里无关的未提交改动。按 `AGENTS.md` 与 `melvor-playbook` 约束修复，必要的话补充回归断言，跑通 `node tests/test_planner.js`，精确暂存后本地 `git commit`（`<type>: <简短描述>`）；不推送任何分支、不创建 MR、不启用 auto-merge。非系统设计问题不改代码，在汇报中写明结论。完整流程见 [references/hourly-report.md](../../../references/hourly-report.md)。
5. 读取 [references/report-template.md](../../../references/report-template.md)，严格按其中五个字段写中文 Markdown 汇报：字段不增删、不写额外说明，整份尽量短；“修复 Commit”段必须保留，本轮没有修复提交时填“无”。
   - 当前目标与进度：主目标与保底、当前等级/目标等级与 XP 进度；旧目标如实写“未设目标等级与保底”。
   - 当前动作：用日常语言写清此刻在做什么；空闲、阻塞、异常如实写，不写 `busy_ok` 等状态码。
   - 过去一个时间周期的历史动作：从 `context` 的 `last_report_at`（首次汇报用可得历史）到现在，把 `recent_lines` 与补给增减归并成简单序列；每条一行、不超过 50 字，无变化写“无”。
   - 下一个报告周期预期动作：按当前阶段与下一动作写明下一周期预计自动做什么；异常时写明预计的恢复动作或需人工关注的事项；若触发排障或修复，写明排障结论、后续动作或阻塞原因。
   - 修复 Commit：本轮自动修复并本地提交到 `main` 时写明 Commit 短哈希与提交说明（本地 `main`，未推送）；没有发现可疑问题或没有修复提交时保留该段标题、内容填“无”。
6. 无论是否正常都必须保存（正文用 `--summary` 传入）：

```powershell
node scripts/hourly_report.js save --summary "<汇报正文>"
```

7. 保存后确认命令输出。最终回复只输出与已保存内容完全一致的五字段汇报正文（含“修复 Commit”段）；不要输出任何前言、过程说明、检查步骤、工具或命令输出、标题或结尾总结。不要省略保存步骤。

**独立按需的“全局状态”模板**：如果用户明确说“看全局状态”“看全体技能等级”“看游戏完成度”或类似话语，这不是五字段定时汇报。运行 `node scripts/global_report.js render`，最终只输出它的正文（模板见 [report-template-global.md](../../../references/report-template-global.md)）；不要套用五字段、不要保存到 `.runtime/hourly_reports.jsonl`、也不要用于定时任务。普通“汇报 / 报告当前状态”和定时任务始终仍按上面的五字段流程执行。

记录位置为 `.runtime/hourly_reports.jsonl`（随 `.runtime/` 被 gitignore）。流程说明见 [references/hourly-report.md](../../../references/hourly-report.md)。实际 DSH 任务的提示词与摘要流程副本见 [references/dsh-scheduled-task.md](../../../references/dsh-scheduled-task.md)。

边界：不操作游戏，不运行 `tick`/`play`、不点击或修改游戏，不改 goals/配置/`.runtime/`；正常时只读，唯一例外是非用户主动停止且已授权的值守恢复（仅 `scheduler.js start`，不得 stop）。异常时仅在本地 `main` 工作区修复并本地提交 Commit（不推送、不创建 MR）。即时进度问答用 `melvor-status`；排障与预演用 `melvor-troubleshoot`。
