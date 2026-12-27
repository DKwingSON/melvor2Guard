# 定时Agent汇报与异常自修复（DSH 原生，MCP 版）

本文件是仓库内保存的 **定时Agent汇报** 提示词与操作说明，与当前 DSH 原生任务保持一致。它每 30 分钟检查脚本值守进度并保存汇报；正常时只读，发现异常时按 MCP `melvor_guide(topic="report"/"troubleshoot")` 排障，确认为系统设计问题后直接在本地 `main` 工作区修复并提交 Commit（不推送远端、不创建 MR）。不操作游戏。实际调度由 DSH 的 `schedule_edit` 修改；调整提示词时需同时更新本文件与 DSH 任务。

## 调度

- 周期：每 30 分钟，在 Asia/Shanghai 时区的每小时 `:00` 与 `:30` 触发。
- 会话：专用巡检会话。
- 工具入口：DSH 中的 Melvor MCP 工具（`mcp__melvor__melvor_*`）：`melvor_guide(topic="report")`、`melvor_report_context`、`melvor_report_save`，必要时用只读的 `melvor_status`、`melvor_diagnose`、`melvor_preview`。异常排障按 guide 执行；修复按 [hourly-report.md](hourly-report.md) 与 `AGENTS.md` 的数据驱动约束、测试与本地提交规则。
- 读写边界：
  - 正常时主工作区、游戏与脚本值守状态只读：不调用真实执行类工具（`melvor_tick` / `melvor_playbook_run`），不点击或修改游戏，不改游戏内目标、运行态或脚本值守调度器。`.runtime/` 唯一允许的写入是用 `melvor_report_save` 追加 `.runtime/hourly_reports.jsonl`。
  - 仅系统设计问题（脚本 bug、planner/配置/playbook 缺陷、测试缺失等）才自动修复；修复直接在本地 `main` 工作区进行，只改与本问题相关的文件，精确暂存，不混入或覆盖工作区中他人未提交的改动。
  - 修复验证通过后只做本地 `git commit`（提交到本地 `main`）；不推送任何分支，不创建或合并 MR，不启用 auto-merge，不做 force push。这是用户对定时任务的预先明确授权边界。
- 汇报格式：严格使用 [report-template.md](report-template.md) 与 `melvor_guide(topic="report")` 的五个字段，全部必选、不增删、不写额外说明；“修复 Commit”段始终保留，本轮自动修复并提交到本地 `main` 时写明 Commit 短哈希与提交说明（本地 `main`，未推送），没有发现可疑问题或本轮没有提交时内容填“无”。最终回复只输出这份五字段汇报正文，不添加任何前言、过程说明、检查步骤、工具或命令输出、标题或结尾总结。

## 提示词

```text
每 30 分钟执行一次 Melvor Idle 2 定时 Agent 汇报。所有 Melvor 操作只使用 DSH 中的 MCP 工具（工具名以 mcp__melvor__ 开头），不要调用旧 CLI 或旧 melvor-* skill。

1. 先调用 mcp__melvor__melvor_guide(topic="report") 获取最新汇报与自修复流程，严格按该流程执行。
2. 调用 mcp__melvor__melvor_report_context 获取上下文；出现 status_stale、idle、game_offline、blocked、failure、no_goal 等异常或需要最新动作时，再调用 mcp__melvor__melvor_status 核实。
3. 需要排障或预演时，只使用只读工具 mcp__melvor__melvor_diagnose、mcp__melvor__melvor_preview；不要调用真实执行、改目标或启停调度器的工具。确认是系统设计问题时，按 guide 与仓库 AGENTS.md 在本地 main 工作区修复，运行 node tests/test_planner.js 通过后精确暂存并本地提交 Commit；不推送任何分支、不创建 MR、不启用 auto-merge。不是系统设计问题则不改代码，并在汇报中说明结论。不改游戏内目标、运行态、.runtime/（保存汇报除外）或脚本值守调度器，不混入或覆盖无关改动。
4. 无论是否正常都必须用 mcp__melvor__melvor_report_save 保存五字段中文汇报正文（格式见 guide 与 references/report-template.md，第五段为“修复 Commit”）。保存后确认输出。最终回复只输出与已保存内容完全一致的五字段汇报正文，不要输出前言、过程说明、检查步骤、工具输出、标题或结尾总结。
```
