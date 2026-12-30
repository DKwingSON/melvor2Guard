# 定时Agent汇报与异常自修复（DSH 原生定时）

本文件是仓库内保存的 **定时Agent汇报** 提示词与操作说明。它在定时调度触发时检查脚本值守进度并保存汇报；**全程只读巡检**，不启动 TUI、不恢复或停止值守、不触发 tick。值守未运行（通常只是 TUI 未打开）在汇报中如实说明即可。发现异常时按 `melvor-troubleshoot` skill 排障，确认为系统设计问题后直接在本地 `main` 工作区修复并提交 Commit（不推送远端、不创建 MR）。实际调度由 DSH 的 `schedule_edit` 修改；调整提示词时需同时更新本文件与 DSH 任务。

## 用户偏好（长期有效）

- **只看星期，不看节假日**：工作日指周一至周五，非工作日指周六、周日；**不处理中国法定节假日与调休**。不要安装或依赖 `dsh-cn-workday-schedule` 等节假日调度插件，也不要因为法定节假日临时改变汇报频率；除非用户再次明确要求，否则保持这一口径。
- **时区与时段**：`Asia/Shanghai`；工作日 `09:00–12:00`、`14:00–18:00` 为高峰，每 2 小时一次（`09:00`、`11:00`、`14:00`、`16:00`）；`12:00`、`18:00` 起按空闲时段处理。其余时间（含周末全天）为空闲时段，每 30 分钟一次。
- **实现方式**：DSH 单条定时任务只能有一条 RRULE，因此拆成多条原生任务实现。当前为 3 条活动任务：每天非白天时段的空闲基准任务、周六日的白天周末任务、周一至周五的高峰任务。修改调度偏好须有用户明确指示。

## 调度

- 调度：由 3 条 DSH 原生定时任务组成，只按星期区分工作日（周一至周五）与非工作日（周六、周日），不考虑中国法定节假日与调休。时区为 Asia/Shanghai。
  - 空闲时段基准：每天 00:00–08:30、12:00–13:30、18:00–23:30，每 30 分钟一次。
  - 周末白天：周六、周日 09:00–11:30、14:00–17:30，每 30 分钟一次。
  - 工作日高峰：周一至周五 09:00、11:00、14:00、16:00，每 2 小时一次。
- 会话：本会话。
- 工具入口：仓库根目录的 CLI 脚本。`node scripts/hourly_report.js context|save`（读取上下文、保存汇报）；`node scripts/runner.js status|tick --dry-run|play <name> --dry-run`（核实状态、只读预演）；`node scripts/scheduler.js status`（查看值守）。只读巡检：不启动 TUI，不运行 `scheduler.js start/run/stop`，不触发 tick。排障用 `melvor-troubleshoot` skill，汇报流程用 `melvor-report` skill；修复按 [hourly-report.md](hourly-report.md) 与 `AGENTS.md` 的数据驱动约束、测试与本地提交规则。
- 读写边界：
  - 全程只读；不得运行 `runner.js tick` / `runner.js play`、`scheduler.js start/run/stop`，不启动 TUI，不点击或修改游戏，不改游戏内目标，不恢复或停止值守，不直接编辑运行态文件。`.runtime/` 的写入仅限 `hourly_report.js save` 追加 `.runtime/hourly_reports.jsonl`。值守未运行（`scheduler.running=false`、`status=stopped` 或没有 `host:"tui"`）通常只是 TUI 未打开；在汇报中如实说明即可，不尝试恢复。
  - 仅系统设计问题（脚本 bug、planner/配置/playbook 缺陷、测试缺失等）才自动修复；修复直接在本地 `main` 工作区进行，只改与本问题相关的文件，精确暂存，不混入或覆盖工作区中他人未提交的改动。
  - 修复验证通过后只做本地 `git commit`（提交到本地 `main`）；不推送任何分支，不创建或合并 MR，不启用 auto-merge，不做 force push。这是用户对定时任务的预先明确授权边界。
- 汇报格式：严格使用 [report-template.md](report-template.md) 的五个字段，全部必选、不增删、不写额外说明；“修复 Commit”段始终保留，本轮自动修复并提交到本地 `main` 时写明 Commit 短哈希与提交说明（本地 `main`，未推送），没有发现可疑问题或本轮没有提交时内容填“无”。最终回复只输出这份五字段汇报正文，不添加任何前言、过程说明、检查步骤、工具或命令输出、标题或结尾总结。

## 提示词

```text
执行一次 Melvor Idle 2 定时 Agent 汇报（只读巡检，不启动 TUI、不恢复或停止值守、不触发 tick）。所有 Melvor 操作使用仓库根目录的 CLI 脚本（node scripts/...），不要使用 MCP 工具。

1. 加载 melvor-report skill（仓库 .agents/skills/melvor-report/SKILL.md），严格按该流程执行。
2. 运行 node scripts/hourly_report.js context 获取上下文，并运行 node scripts/runner.js status 核实当前动作、目标与 scheduler 状态；读取 .runtime/scheduler.json 的 status 与 host，判断是否由 TUI 托管、是否停止或心跳异常。
3. 值守状态检查（只读）：记录 scheduler 是否运行、是否 host="tui"、PID/心跳是否正常。运行停止或未运行时，通常表示 TUI 未打开或已退出，在汇报“当前动作/下一个报告周期预期动作”中如实说明需用户打开 TUI 后才会自动 tick。不要启动 TUI，不要运行 scheduler.js start/run/stop，不要运行 runner.js tick 或 runner.js play，不要恢复或停止值守，不直接编辑运行态文件，不改或清空游戏内目标。
4. 需要排障或预演时，加载 melvor-troubleshoot skill，只运行只读命令（node scripts/runner.js status、node scripts/runner.js tick --dry-run、node scripts/runner.js play <name> --dry-run、node scripts/scheduler.js status、读取 .runtime/ 日志）；确认是系统设计问题时，按仓库 AGENTS.md 与 skill 在本地 main 工作区修复，运行 node tests/test_planner.js 通过后精确暂存并本地提交 Commit；不推送任何分支、不创建 MR、不启用 auto-merge。不是系统设计问题则不改代码，并在汇报中说明结论。不执行任何真实游戏操作，不混入或覆盖无关改动。
5. 无论是否正常都必须保存五字段中文汇报正文（格式见 references/report-template.md，第五段为“修复 Commit”；本轮没有系统设计修复提交时该段填“无”）。用 PowerShell here-string 保存：

$report = @'
<汇报正文>
'@
node scripts/hourly_report.js save --summary $report

保存后确认输出。最终回复只输出与已保存内容完全一致的五字段汇报正文，不要输出前言、过程说明、检查步骤、工具输出、标题或结尾总结。
```
