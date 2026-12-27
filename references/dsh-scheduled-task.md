# 定时Agent汇报与异常自修复（DSH 原生，MCP 版）

本文件是仓库内保存的 **定时Agent汇报** 提示词与操作说明，与当前 DSH 原生任务保持一致。它每 30 分钟检查脚本值守进度并保存汇报，并在**用户明确授权的条件下**恢复被停止的脚本值守（`melvor_scheduler_control action="start"`，会立即执行一轮真实 tick）。其余时间保持只读；发现异常时按 MCP `melvor_guide(topic="report"/"troubleshoot")` 排障，确认为系统设计问题后直接在本地 `main` 工作区修复并提交 Commit（不推送远端、不创建 MR）。实际调度由 DSH 的 `schedule_edit` 修改；调整提示词时需同时更新本文件与 DSH 任务。

## 调度

- 周期：每 30 分钟，在 Asia/Shanghai 时区的每小时 `:00` 与 `:30` 触发。
- 会话：专用巡检会话。
- 工具入口：DSH 中的 Melvor MCP 工具（`mcp__melvor__melvor_*`）：`melvor_guide(topic="report")`、`melvor_report_context`、`melvor_report_save`，每次调用 `melvor_status`；必要时用只读的 `melvor_diagnose`、`melvor_preview`。仅在第 3 步的授权条件下调用 `melvor_scheduler_control(action="start", interval_sec=60)`。异常排障按 guide 执行；修复按 [hourly-report.md](hourly-report.md) 与 `AGENTS.md` 的数据驱动约束、测试与本地提交规则。
- 读写边界：
  - 默认只读；不得调用 `melvor_tick` / `melvor_playbook_run`，不点击或修改游戏，不改游戏内目标，不直接编辑运行态文件。唯一例外是用户预先授权的值守恢复：`scheduler.running=false`、目标存在、游戏在线，且当前空闲或明确正在训练该目标时，调用 `melvor_scheduler_control(action="start", interval_sec=60)`。若当前动作属于其他技能/校准任务，不抢占。`.runtime/` 的写入仅限该恢复所写调度状态和 `melvor_report_save` 追加 `.runtime/hourly_reports.jsonl`。
  - 仅系统设计问题（脚本 bug、planner/配置/playbook 缺陷、测试缺失等）才自动修复；修复直接在本地 `main` 工作区进行，只改与本问题相关的文件，精确暂存，不混入或覆盖工作区中他人未提交的改动。
  - 修复验证通过后只做本地 `git commit`（提交到本地 `main`）；不推送任何分支，不创建或合并 MR，不启用 auto-merge，不做 force push。这是用户对定时任务的预先明确授权边界。
- 汇报格式：严格使用 [report-template.md](report-template.md) 与 `melvor_guide(topic="report")` 的五个字段，全部必选、不增删、不写额外说明；“修复 Commit”段始终保留，本轮自动修复并提交到本地 `main` 时写明 Commit 短哈希与提交说明（本地 `main`，未推送），没有发现可疑问题或本轮没有提交时内容填“无”。最终回复只输出这份五字段汇报正文，不添加任何前言、过程说明、检查步骤、工具或命令输出、标题或结尾总结。

## 提示词

```text
每 30 分钟执行一次 Melvor Idle 2 定时 Agent 汇报，并按用户已明确授权的条件恢复被停止的脚本值守。所有 Melvor 操作只使用 DSH 中的 MCP 工具（工具名以 mcp__melvor__ 开头），不要调用旧 CLI 或旧 melvor-* skill。

1. 先调用 mcp__melvor__melvor_guide(topic="report") 获取最新汇报、值守恢复与自修复流程，严格按该流程执行。
2. 调用 mcp__melvor__melvor_report_context 获取上下文，并每次调用 mcp__melvor__melvor_status 核实当前动作与 scheduler 状态。
3. 值守恢复（用户已授权的唯一真实操作）：若 scheduler.running 为 false，且目标存在、game_alive 为 true，并且 active.action 为空或当前状态明确正在训练该目标技能，则调用 mcp__melvor__melvor_scheduler_control(action="start", interval_sec=60) 恢复值守，然后用 mcp__melvor__melvor_status 确认。start 会立即真实执行一轮 tick，这是允许的。若目标为空、游戏离线、或当前动作属于其他技能/校准任务，则不抢占，在汇报第 4 段写明未恢复原因。不要调用 stop、melvor_tick 或 melvor_playbook_run；除值守恢复外，不直接编辑运行态文件，不改或清空游戏内目标。
4. 需要排障或预演时，只使用只读工具 mcp__melvor__melvor_diagnose、mcp__melvor__melvor_preview；确认是系统设计问题时，按 guide 与仓库 AGENTS.md 在本地 main 工作区修复，运行 node tests/test_planner.js 通过后精确暂存并本地提交 Commit；不推送任何分支、不创建 MR、不启用 auto-merge。不是系统设计问题则不改代码，并在汇报中说明结论。除第 3 步的值守恢复外，不执行任何真实游戏操作，不混入或覆盖无关改动。
5. 无论是否正常都必须用 mcp__melvor__melvor_report_save 保存五字段中文汇报正文（格式见 guide 与 references/report-template.md，第五段为“修复 Commit”；值守恢复本身不是修复 Commit，除非本轮确有系统设计修复提交，否则该段填“无”）。保存后确认输出。最终回复只输出与已保存内容完全一致的五字段汇报正文，不要输出前言、过程说明、检查步骤、工具输出、标题或结尾总结。
```
