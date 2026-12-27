---
name: melvor-report
description: 执行 Melvor Idle 2 的定时Agent汇报（DSH 原生定时，检查并保存固定五字段汇报，含必选“修复 MR”段，没有待修复问题时填“无”）。用于每 30 分钟的定时Agent汇报，或用户明确要求“保存汇报/写一份汇报记录”时；运行 scripts/hourly_report.js context，读取 references/report-template.md，写中文汇报后用 hourly_report.js save 写入 .runtime/hourly_reports.jsonl。正常时只读；发现异常时用 melvor-troubleshoot skill 排障，确认为系统设计问题后在独立 Git worktree（.worktrees/fix-<slug>）修复并运行 node tests/test_planner.js，只推送 fix/* 分支并向 main 提交待人工评审的 MR（不自动合并）。不操作游戏、不运行 tick/play、不改主工作区的目标/配置/调度器。仅需即时查询进度、不保存记录时用 melvor-status。
---

# 定时Agent汇报与异常自修复

**定时Agent汇报**由 DSH 原生定时任务每 30 分钟触发，检查 [脚本值守](../melvor-scheduler/SKILL.md) 上报的状态并保存汇报，不点击游戏、不驱动脚本值守。正常时只读；发现异常时按需使用 `melvor-troubleshoot` skill 排障，系统设计问题在独立 worktree 修复并向 `main` 提交待人工评审的 MR（不自动合并）。命令都在仓库根执行。

1. 运行 `node scripts/hourly_report.js context`，读取上次汇报时间、自上次汇报以来的等级/经验/补给/历史变化、当前状态与 `problems`。若出现 `status_stale`、`idle`、`game_offline`、`blocked`、`failure`、`no_goal` 等异常，或需要最新动作，再运行 `node scripts/runner.js status` 核实。汇报与排障阶段只读。
2. 检查问题：若出现异常（如 `status_stale`、长时间 `idle`、心跳不更新、游戏离线、`blocked`、`failure`、调度器状态异常，或系统疑似卡住），额外加载 `melvor-troubleshoot` skill 检查当前问题（`node scripts/scheduler.js status`、日志、`runner.js status`、`--dry-run` 等），确认是运行环境/游戏状态问题还是系统设计问题。排障保持只读，不真实点击。
3. 自动修复：根因确认为系统设计问题（如脚本 bug、planner/配置/playbook 缺陷、测试缺失）时，自动创建独立 worktree 修复：`git fetch origin` 后 `git worktree add .worktrees/fix-<slug> -b fix/<slug> origin/main`（不可用时用本地 `main`）；只在 `.worktrees/fix-<slug>` 内修改，不改主工作区及其 goals/配置/`.runtime/`/调度器。按 `AGENTS.md` 与 `melvor-playbook` 约束修复，必要的话补充回归断言，在 worktree 内跑通 `node tests/test_planner.js`，精确暂存并提交（`<type>: <简短描述>`）。非系统设计问题不改代码，在汇报中写明结论。
4. 提交 MR：只推送 `fix/<slug>` 分支（`git push -u origin fix/<slug>`）并创建以 `main` 为目标的 MR/PR（`gh pr create --base main --head fix/<slug> --title "<标题>" --body "<问题、根因、修复、验证>"`；无 `gh` 时用已有 GitHub 凭据经 API，或输出 compare 链接并标注“分支已推送，MR 待创建”）。MR 仅提交待人工评审，不自动合并；不得推送 `main`、force push、启用 auto-merge、自行合并或绕过评审；创建/更新后保持打开；失败时保留本地提交并写明阻塞。完整流程见 [references/hourly-report.md](../../../references/hourly-report.md)。
5. 读取 [references/report-template.md](../../../references/report-template.md)，严格按其中五个字段写中文 Markdown 汇报：字段不增删、不写额外说明，整份尽量短；“修复 MR”段必须保留，没有待修复问题时填“无”。
   - 当前目标与进度：主目标与保底、当前等级/目标等级与 XP 进度；旧目标如实写“未设目标等级与保底”。
   - 当前动作：用日常语言写清此刻在做什么；空闲、阻塞、异常如实写，不写 `busy_ok` 等状态码。
   - 过去一个时间周期的历史动作：从 `context` 的 `last_report_at`（首次汇报用可得历史）到现在，把 `recent_lines` 与补给增减归并成简单序列；每条一行、不超过 50 字，无变化写“无”。
   - 下一个报告周期预期动作：按当前阶段与下一动作写明下一周期预计自动做什么；异常时写明预计的恢复动作或需人工关注的事项；若触发排障或修复，写明排障结论、后续动作或阻塞原因。
   - 修复 MR：本轮创建或更新了修复 MR 时，写明 MR 编号/链接、目标分支 `main`、状态“待人工评审，未自动合并”；没有发现可疑问题或没有 MR 时保留该段标题、内容填“无”。
6. 无论是否正常都必须保存（正文用 `--summary` 传入）：

```powershell
node scripts/hourly_report.js save --summary "<汇报正文>"
```

7. 保存后确认命令输出。最终回复只输出与已保存内容完全一致的五字段汇报正文（含“修复 MR”段）；不要输出任何前言、过程说明、检查步骤、工具或命令输出、标题或结尾总结。不要省略保存步骤。

记录位置为 `.runtime/hourly_reports.jsonl`（随 `.runtime/` 被 gitignore）。流程说明见 [references/hourly-report.md](../../../references/hourly-report.md)。实际 DSH 任务的提示词与摘要流程副本见 [references/dsh-scheduled-task.md](../../../references/dsh-scheduled-task.md)。

边界：不操作游戏，不运行 `tick`/`play`、不点击或修改游戏，不改主工作区的 goals/配置/`.runtime/`/脚本值守调度器；正常时只读，异常时仅按上述流程在独立 worktree 修复并提交 MR。即时进度问答用 `melvor-status`；排障与预演用 `melvor-troubleshoot`。
