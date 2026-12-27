# 定时Agent汇报与异常自修复（DSH 原生每 30 分钟）

> **Agent 操作入口已改为 MCP 工具。** 定时任务使用 `melvor_guide(topic="report")`、`melvor_report_context` 与 `melvor_report_save`；下文的 `node scripts/...` 命令只作内部/人工应急说明，不应作为 Agent 的操作方式。

Windows 计划任务已移除；**脚本值守**由 `scripts/scheduler.js` 使用 Node.js 内置定时器每 60 秒自动执行。**定时Agent汇报**由 DSH 原生任务每 30 分钟触发：检查并保存汇报（固定五字段，含必选“修复 Commit”段；没有修复提交时该段填“无”），正常时只读；发现异常时按 MCP `melvor_guide(topic="troubleshoot")` 排障，确认为系统设计问题后直接在主工作区修复并本地提交到 `main`（不推送远端、不创建 MR）。不操作游戏。脚本与记录文件名沿用 `hourly_report` 前缀。

## 记录位置

- 汇报记录：`.runtime/hourly_reports.jsonl`（随 `.runtime/` 被 gitignore，不入库；由 `hourly_report.js save` 自动追加）。
- 每行一条记录：`reported_at`（上次汇报时间）、`summary`（完整汇报）、`problems`、`snapshot`（目标技能等级/经验、当前动作、补给快照）。
- “上一次”指上一条记录的 `reported_at`，不是固定的 30 分钟前。
- 记录保存在本地仓库状态中，不依赖 GitHub Issue、网络或额外权限。

## 报告格式

状态查询与定时Agent汇报共用 [report-template.md](report-template.md)：正文固定包含五个字段（含必选的“修复 Commit”段），不增删、不写额外说明；当前动作用日常语言，历史动作取上次汇报至今并归并，每条一行且不超过 50 字。“修复 Commit”段在本轮自动修复并本地提交到 `main` 时写明 Commit 短哈希与提交说明，并注明本地 `main`、未推送；没有发现可疑问题或本轮没有提交时保留该段标题、内容填“无”。定时任务的最终回复只输出这份五字段正文，不添加任何前言、过程说明、检查步骤、工具或命令输出、标题或结尾总结，并与保存到 `.runtime/hourly_reports.jsonl` 的正文一致。

## 辅助命令（仓库根）

```powershell
# 只读获取：上次汇报、当前状态、自上次汇报的等级/经验/补给变化、最近历史、问题标记
node scripts/hourly_report.js context

# 保存一份汇报（PowerShell here-string 作为 --summary 参数；也支持从 stdin 读取）
$report = @'
<汇报正文>
'@
node scripts/hourly_report.js save --summary $report
```

`context` 会自动标记：`no_goal`（未设目标）、`idle`（当前动作空闲）、`game_offline`（存档超过 75 秒未更新）、`blocked`、`failure`、`status_stale`（状态超过 15 分钟未更新，最近没有新的 tick 写入状态）。

## 异常检查、自动修复与本地 Commit

定时任务在每次汇报时按需执行以下闭环；正常无异常时跳过。

1. **检查问题**：出现 `status_stale`、长时间 `idle`、心跳不更新、`game_offline`、`blocked`、`failure`、`no_goal`、调度器状态异常，或系统疑似卡住时，按 `melvor_guide(topic="troubleshoot")`，使用只读 MCP 工具 `melvor_diagnose` / `melvor_status` / `melvor_preview` 与 `.runtime/` 日志做只读排障，定位现象与根因。排障不真实点击、不改运行态；确认系统设计问题后按本流程在本地 `main` 工作区修复并提交 Commit（不推送、不创建 MR）。
2. **自动修复**：根因确认为系统设计问题（如脚本 bug、planner/配置/playbook 缺陷、测试缺失）时，自动在本地 `main` 工作区修复；运行环境、游戏状态、用户目标缺失等不属于系统设计问题，不自动改代码，按排障结论汇报或转交对应 skill。
3. **提交 Commit**：修复验证通过后，精确暂存本次修复相关文件并本地 `git commit` 到 `main`；不推送任何分支、不创建或合并 MR、不启用 auto-merge。

修改、验证与提交要求：

- 工作区：在主工作区本地 `main` 直接修复，不新建 `fix/*` 分支或 worktree。主工作区可能同时存在用户或其他会话的未提交改动：只修改能证明与本次问题相关的文件，按文件/片段精确暂存；不得 `git add -A`，不得 `git stash`、`git reset`、`git checkout --` 或覆盖无关改动。
- 只改与本问题相关的代码/配置/测试/文档；不改游戏内目标、运行态文件、`.runtime/`（保存汇报除外）或脚本值守调度器。修复遵循 `AGENTS.md` 的数据驱动约束；必要的话补充回归断言，运行 `node tests/test_planner.js` 并确保通过。
- 提交：`git commit -m "<type>: <简短描述>"`（`type` 仅 `feat|hotfix|doc`，整条 ≤30 字），不混入无关改动；每个问题一个 Commit。
- 汇报：在第五段“修复 Commit”写明 Commit 短哈希与提交说明，并注明本地 `main`、未推送。
- 安全边界：不推送任何分支（所有 `git push` 仍需用户手动确认），不创建/合并 MR，不启用 auto-merge，不做 force push。
- 若工作区有冲突或无法安全精确暂存/提交：不得混入或覆盖无关改动，也不得把未提交的半成品当作已完成；保留修复并在汇报中写明阻塞与下一步，交由人工处理。

## 定时Agent汇报（DSH 原生）

- 目标会话：专用 `new_once` 会话。
- 周期：每 30 分钟（`FREQ=MINUTELY;INTERVAL=30`，在每小时 :00 与 :30 触发）。
- 每次提示 agent：读取 `context` 与 `references/report-template.md`，按五个字段写中文汇报；历史动作取上次汇报至今，空闲、阻塞、异常写入“当前动作”与“下一个报告周期预期动作”，不另加字段；“修复 Commit”段始终保留，本轮自动修复并本地提交到 `main` 时写明详情，否则填“无”；发现异常时按上一节流程检查问题、修复并在本地 `main` 提交修复 Commit（不推送、不创建 MR）；通过 `hourly_report.js save` 保存，即使正常也要保存并更新汇报时间；最终回复只输出这份五字段正文，不带任何过程文本、前言或结尾。
- 与 DSH 实际调度保持一致的提示词副本见 [dsh-scheduled-task.md](dsh-scheduled-task.md)；修改提示词或摘要流程时需同步更新该副本。
- 该巡检不操作游戏：不运行 `tick`/`play`、不点击窗口、不改游戏内目标、运行态或脚本值守调度器；正常时只读，异常时只写汇报记录、与修复相关的文件并做本地 Commit。

## 调度边界

- 仓库不注册任何 Windows 计划任务；**脚本值守**由 [scheduler.js](../scripts/scheduler.js) 使用 Node.js 内置定时器提供常驻节拍：默认每 60 秒串行启动一次 `runner.js tick --quiet`，PID、心跳、上次结果和下次运行时间写入 `.runtime/scheduler.json`。启停：`node scripts/scheduler.js start|stop|status`。
- **定时Agent汇报**正常时只读：读取 `hourly_report.js context`（必要时 `runner.js status`）并保存固定五字段汇报（含必选“修复 Commit”段，没有修复提交时填“无”）；异常时先只读排障，确认为系统设计问题后直接在本地 `main` 工作区修复并提交 Commit（不推送、不创建 MR）。不运行 `tick` / `play`、不修改游戏内目标、运行态或脚本值守调度器。
- **定时Agent汇报**不控制脚本值守：若 `status_stale`、`idle` 或心跳不更新，用 `melvor_status` 检查脚本值守是否运行，再按当前场景的授权处理；定时Agent汇报本身不会启动或停止脚本值守。
