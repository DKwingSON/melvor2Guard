# 定时Agent汇报与异常自修复（DSH 原生每 30 分钟）

> **Agent 操作入口已改为 MCP 工具。** 定时任务使用 `melvor_guide(topic="report")`、`melvor_report_context` 与 `melvor_report_save`；下文的 `node scripts/...` 命令只作内部/人工应急说明，不应作为 Agent 的操作方式。

Windows 计划任务已移除；**脚本值守**由 `scripts/scheduler.js` 使用 Node.js 内置定时器每 60 秒自动执行。**定时Agent汇报**由 DSH 原生任务每 30 分钟触发：检查并保存汇报（固定五字段，含必选“修复 MR”段；没有待修复问题时该段填“无”），正常时只读；发现异常时按 MCP `melvor_guide(topic="troubleshoot")` 排障，确认为系统设计问题后只在独立 Git worktree 中修复，并向 `main` 提交待人工评审的 MR（不自动合并）。不操作游戏。脚本与记录文件名沿用 `hourly_report` 前缀。

## 记录位置

- 汇报记录：`.runtime/hourly_reports.jsonl`（随 `.runtime/` 被 gitignore，不入库；由 `hourly_report.js save` 自动追加）。
- 每行一条记录：`reported_at`（上次汇报时间）、`summary`（完整汇报）、`problems`、`snapshot`（目标技能等级/经验、当前动作、补给快照）。
- “上一次”指上一条记录的 `reported_at`，不是固定的 30 分钟前。
- 记录保存在本地仓库状态中，不依赖 GitHub Issue、网络或额外权限。

## 报告格式

状态查询与定时Agent汇报共用 [report-template.md](report-template.md)：正文固定包含五个字段（含必选的“修复 MR”段），不增删、不写额外说明；当前动作用日常语言，历史动作取上次汇报至今并归并，每条一行且不超过 50 字。“修复 MR”段在本轮创建或更新了修复 MR 时写明 MR 编号/链接、目标分支 `main`、状态“待人工评审，未自动合并”；没有发现可疑问题或没有 MR 时保留该段标题、内容填“无”。定时任务的最终回复只输出这份五字段正文，不添加任何前言、过程说明、检查步骤、工具或命令输出、标题或结尾总结，并与保存到 `.runtime/hourly_reports.jsonl` 的正文一致。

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

## 异常检查、自动修复与提交 MR

定时任务在每次汇报时按需执行以下闭环；正常无异常时跳过。

1. **检查问题**：出现 `status_stale`、长时间 `idle`、心跳不更新、`game_offline`、`blocked`、`failure`、`no_goal`、调度器状态异常，或系统疑似卡住时，按 `melvor_guide(topic="troubleshoot")`，使用只读 MCP 工具 `melvor_diagnose` / `melvor_status` / `melvor_preview` 与 `.runtime/` 日志做只读排障，定位现象与根因。排障不真实点击、不改运行态；确认系统设计问题后按本流程在独立 worktree 修复、推送 `fix/*` 分支并提交待审 MR（不自动合并）。
2. **自动修复**：根因确认为系统设计问题（如脚本 bug、planner/配置/playbook 缺陷、测试缺失）时，自动在独立 worktree 中修复；运行环境、游戏状态、用户目标缺失等不属于系统设计问题，不自动改代码，按排障结论汇报或转交对应 skill。
3. **提交 MR**：修复验证通过后，只推送修复分支并创建以 `main` 为目标分支的 MR（GitHub 上为 PR）；MR 只提交待人工评审，不自动合并（禁止启用 auto-merge 或绕过评审）。

隔离与验证要求：

- Worktree：`.worktrees/fix-<slug>`（已 gitignore），分支 `fix/<slug>`，`<slug>` 用简短英文 kebab-case。先 `git fetch origin`，再从最新 `origin/main` 创建（不可用时用本地 `main`）：`git worktree add .worktrees/fix-<slug> -b fix/<slug> origin/main`。已有同名分支/worktree/未合并 MR 时复用，不重复创建。
- 只在 worktree 内修改；主工作区未提交的改动不 `stash`/`reset`，不带入修复分支；不改主工作区的 goals、配置、`.runtime/` 或调度器。修复遵循 `AGENTS.md` 的数据驱动约束；必要的话补充回归断言，在 worktree 内运行 `node tests/test_planner.js` 并确保通过。
- 提交：按语义精确暂存，`git commit -m "<type>: <简短描述>"`（`type` 仅 `feat|hotfix|doc`，整条 ≤30 字），不混入无关改动；每个问题一个分支/一个 MR。
- MR：只推送 `fix/<slug>`（`git push -u origin fix/<slug>`），不得推送 `main`、force push、自动合并、自行合并或启用 auto-merge。优先 `gh pr create --base main --head fix/<slug> --title "<标题>" --body "<问题、根因、修复、验证>"`；没有 `gh`/未登录时，用已有 GitHub 凭据经 API 创建，或至少推送分支并输出 compare 链接（`https://github.com/<owner>/<repo>/compare/main...fix/<slug>?expand=1`，owner/repo 从 `git remote -v` 获取），在汇报中注明“分支已推送，MR 待创建”及原因。
- 推送或建 MR 失败（无权限/网络/审批）时保留本地提交与 worktree，在汇报中写明阻塞与下一步。MR 合并前保留 worktree 以便追加提交；合并后可 `git worktree remove .worktrees/fix-<slug>` 清理。
- 评审与合并：MR 创建/更新后保持打开，等待人工评审；定时任务不得执行合并、启用 auto-merge、强制关闭后绕过评审，也不得在 MR 之外把修复直接合入 `main`。
- 权限：本定时任务的提示词是用户对“仅推送 `fix/*` 修复分支并创建面向 `main` 的 MR”的预先明确授权；该授权不包含直接推送 `main`、force push、合并 MR 或启用 auto-merge。

## 定时Agent汇报（DSH 原生）

- 目标会话：专用 `new_once` 会话。
- 周期：每 30 分钟（`FREQ=MINUTELY;INTERVAL=30`，在每小时 :00 与 :30 触发）。
- 每次提示 agent：读取 `context` 与 `references/report-template.md`，按五个字段写中文汇报；历史动作取上次汇报至今，空闲、阻塞、异常写入“当前动作”与“下一个报告周期预期动作”，不另加字段；“修复 MR”段始终保留，本轮创建或更新修复 MR 时写明详情，否则填“无”；发现异常时按上一节流程检查问题、在独立 worktree 自动修复并提交待人工评审的 MR；通过 `hourly_report.js save` 保存，即使正常也要保存并更新汇报时间；最终回复只输出这份五字段正文，不带任何过程文本、前言或结尾。
- 与 DSH 实际调度保持一致的提示词副本见 [dsh-scheduled-task.md](dsh-scheduled-task.md)；修改提示词或摘要流程时需同步更新该副本。
- 该巡检不操作游戏：不运行 `tick`/`play`、不点击窗口、不改 goals、主工作区配置、运行态或脚本值守调度器；正常时只读，异常时只写汇报记录与独立 worktree/修复分支。

## 调度边界

- 仓库不注册任何 Windows 计划任务；**脚本值守**由 [scheduler.js](../scripts/scheduler.js) 使用 Node.js 内置定时器提供常驻节拍：默认每 60 秒串行启动一次 `runner.js tick --quiet`，PID、心跳、上次结果和下次运行时间写入 `.runtime/scheduler.json`。启停：`node scripts/scheduler.js start|stop|status`。
- **定时Agent汇报**正常时只读：读取 `hourly_report.js context`（必要时 `runner.js status`）并保存固定五字段汇报（含必选“修复 MR”段，没有待修复问题时填“无”）；异常时先只读排障，确认为系统设计问题后只在独立 worktree 修复并提交面向 `main` 的待审 MR（不自动合并）。不运行 `tick` / `play`、不修改主工作区的 goals、配置、运行态或脚本值守调度器。
- **定时Agent汇报**不控制脚本值守：若 `status_stale`、`idle` 或心跳不更新，用 `melvor_status` 检查脚本值守是否运行，再按当前场景的授权处理；定时Agent汇报本身不会启动或停止脚本值守。
