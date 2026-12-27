# 定时Agent汇报与异常自修复（DSH 原生，MCP 版）

本文件是仓库内保存的 **定时Agent汇报** 提示词与操作说明，与当前 DSH 原生任务保持一致。它每 30 分钟检查脚本值守进度并保存汇报；正常时只读，发现异常时按 MCP `melvor_guide(topic="report"/"troubleshoot")` 排障，确认为系统设计问题后只在独立 Git worktree 中修复并向 `main` 提交待人工评审的 MR（不自动合并）。不操作游戏。实际调度由 DSH 的 `schedule_edit` 修改；调整提示词时需同时更新本文件与 DSH 任务。

## 调度

- 周期：每 30 分钟，在 Asia/Shanghai 时区的每小时 `:00` 与 `:30` 触发。
- 会话：专用巡检会话。
- 工具入口：DSH 中的 Melvor MCP 工具（`mcp__melvor__melvor_*`）：`melvor_guide(topic="report")`、`melvor_report_context`、`melvor_report_save`，必要时用只读的 `melvor_status`、`melvor_diagnose`、`melvor_preview`。异常排障按 guide 执行；修复按 [hourly-report.md](hourly-report.md) 与 `AGENTS.md` 的 worktree、测试、MR 规则。
- 读写边界：
  - 主工作区、游戏与脚本值守状态只读：不调用真实执行类工具（`melvor_tick` / `melvor_playbook_run`），不点击或修改游戏，不改目标、主工作区配置、运行态 `.runtime/` 或调度器。主工作区唯一允许的写入是用 `melvor_report_save` 追加 `.runtime/hourly_reports.jsonl`。
  - 仅系统设计问题（脚本 bug、planner/配置/playbook 缺陷、测试缺失等）才自动修复；修复只在独立 worktree（`.worktrees/fix-<slug>`，分支 `fix/<slug>`）内进行，不触碰主工作区。
  - 只允许推送 `fix/*` 修复分支并创建以 `main` 为目标分支的 MR（GitHub 上为 PR）；MR 仅提交待人工评审，不自动合并（不得启用 auto-merge、不得自行合并或绕过评审）；不得直接推送 `main`、不得 force push。这是用户对定时任务的预先明确授权。
- 汇报格式：严格使用 [report-template.md](report-template.md) 与 `melvor_guide(topic="report")` 的五个字段，全部必选、不增删、不写额外说明；“修复 MR”段始终保留，本轮创建或更新了修复 MR 时写明 MR 编号/链接、目标分支 `main` 和“待人工评审，未自动合并”，没有发现可疑问题或没有 MR 时内容填“无”。最终回复只输出这份五字段汇报正文，不添加任何前言、过程说明、检查步骤、工具或命令输出、标题或结尾总结。

## 提示词

```text
每 30 分钟执行一次 Melvor Idle 2 定时 Agent 汇报。所有 Melvor 操作只使用 DSH 中的 MCP 工具（工具名以 mcp__melvor__ 开头），不要调用旧 CLI 或旧 melvor-* skill。

1. 先调用 mcp__melvor__melvor_guide(topic="report") 获取最新汇报与自修复流程，严格按该流程执行。
2. 调用 mcp__melvor__melvor_report_context 获取上下文；出现 status_stale、idle、game_offline、blocked、failure、no_goal 等异常或需要最新动作时，再调用 mcp__melvor__melvor_status 核实。
3. 需要排障或预演时，只使用只读工具 mcp__melvor__melvor_diagnose、mcp__melvor__melvor_preview；不要调用真实执行、改目标或启停调度器的工具。确认是系统设计问题时，按 guide 与仓库 AGENTS.md 在独立 worktree（.worktrees/fix-<slug>）修复，运行 node tests/test_planner.js 通过后精确暂存并本地提交；只推送 fix/<slug> 分支并创建面向 main 的 MR/PR（待人工评审，未自动合并），不得推送 main、force push 或启用 auto-merge。不是系统设计问题则不改代码，并在汇报中说明结论。不修改主工作区的目标、配置、.runtime/ 或调度器。
4. 无论是否正常都必须用 mcp__melvor__melvor_report_save 保存五字段中文汇报正文（格式见 guide 与 references/report-template.md）。保存后确认输出。最终回复只输出与已保存内容完全一致的五字段汇报正文，不要输出前言、过程说明、检查步骤、工具输出、标题或结尾总结。
```
