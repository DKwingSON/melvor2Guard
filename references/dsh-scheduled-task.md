# 定时Agent汇报与异常自修复（DSH 原生定时）

本文件是仓库内保存的 **定时Agent汇报** 提示词与操作说明，与当前 DSH 原生定时任务保持一致。它在定时调度触发时检查脚本值守进度并保存汇报，并在**用户明确授权且非用户主动停止**的条件下恢复被异常停止的脚本值守（`node scripts/scheduler.js start`，会立即执行一轮真实 tick）。用户明确要求停止值守，或 `.runtime/scheduler.json` 的 `status` 为 `stopped`（正常停止）时，不得自动恢复，保持停止。其余时间保持只读；发现异常时按 `melvor-troubleshoot` skill 排障，确认为系统设计问题后直接在本地 `main` 工作区修复并提交 Commit（不推送远端、不创建 MR）。实际调度由 DSH 的 `schedule_edit` 修改；调整提示词时需同时更新本文件与 DSH 任务。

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
- 工具入口：仓库根目录的 CLI 脚本。`node scripts/hourly_report.js context|save`（读取上下文、保存汇报）；`node scripts/runner.js status|tick --dry-run|play <name> --dry-run`（核实状态、只读预演）；`node scripts/scheduler.js status`（查看值守）；仅在第 3 步的授权条件且非用户主动停止时运行 `node scripts/scheduler.js start`。排障用 `melvor-troubleshoot` skill，汇报流程用 `melvor-report` skill；修复按 [hourly-report.md](hourly-report.md) 与 `AGENTS.md` 的数据驱动约束、测试与本地提交规则。
- 读写边界：
  - 默认只读；不得运行 `runner.js tick` / `runner.js play`，不点击或修改游戏，不改游戏内目标，不直接编辑运行态文件。唯一例外是非用户主动停止时的值守恢复：`.runtime/scheduler.json` 的 `status` 不是 `stopped`（通常是 `running` 但进程/心跳已异常），`scheduler.running=false`、目标存在、游戏在线，且当前空闲或明确正在训练该目标时，运行 `node scripts/scheduler.js start`。若用户明确要求停止值守或 `status=stopped`，禁止自动恢复。若当前动作属于其他技能/校准任务，不抢占。`.runtime/` 的写入仅限该恢复所写调度状态和 `hourly_report.js save` 追加 `.runtime/hourly_reports.jsonl`。
  - 仅系统设计问题（脚本 bug、planner/配置/playbook 缺陷、测试缺失等）才自动修复；修复直接在本地 `main` 工作区进行，只改与本问题相关的文件，精确暂存，不混入或覆盖工作区中他人未提交的改动。
  - 修复验证通过后只做本地 `git commit`（提交到本地 `main`）；不推送任何分支，不创建或合并 MR，不启用 auto-merge，不做 force push。这是用户对定时任务的预先明确授权边界。
- 汇报格式：严格使用 [report-template.md](report-template.md) 的五个字段，全部必选、不增删、不写额外说明；“修复 Commit”段始终保留，本轮自动修复并提交到本地 `main` 时写明 Commit 短哈希与提交说明（本地 `main`，未推送），没有发现可疑问题或本轮没有提交时内容填“无”。最终回复只输出这份五字段汇报正文，不添加任何前言、过程说明、检查步骤、工具或命令输出、标题或结尾总结。

## 提示词

```text
执行一次 Melvor Idle 2 定时 Agent 汇报，并仅在非用户主动停止且用户已明确授权的条件下恢复被异常停止的脚本值守。所有 Melvor 操作使用仓库根目录的 CLI 脚本（node scripts/...），不要使用 MCP 工具。

1. 加载 melvor-report skill（仓库 .agents/skills/melvor-report/SKILL.md），严格按该流程执行。
2. 运行 node scripts/hourly_report.js context 获取上下文，并运行 node scripts/runner.js status 核实当前动作、目标与 scheduler 状态；读取 .runtime/scheduler.json 的 status 判断是否正常停止。
3. 值守恢复（用户已授权的唯一真实操作）：先判断是否主动停止。若用户已明确要求停止值守，或 .runtime/scheduler.json 的 status 为 stopped（正常停止），则不要运行 start，保持停止，并在汇报第 4 段写明“用户主动停止，未自动恢复”。仅当值守属于非预期停止（例如 status 仍为 running 但进程不存活或心跳过期）且用户没有要求保持停止时，才按以下条件恢复：若 scheduler.running 为 false，且目标存在、game_alive 为 true，并且 active.action 为空或当前状态明确正在训练该目标技能，则运行 node scripts/scheduler.js start 恢复值守，然后用 node scripts/scheduler.js status 或 node scripts/runner.js status 确认。start 会立即真实执行一轮 tick，这是允许的。若目标为空、游戏离线、或当前动作属于其他技能/校准任务，则不抢占，在汇报第 4 段写明未恢复原因。不要运行 scheduler.js stop、runner.js tick 或 runner.js play；除值守恢复外，不直接编辑运行态文件，不改或清空游戏内目标。
4. 需要排障或预演时，加载 melvor-troubleshoot skill，只运行只读命令（node scripts/runner.js status、node scripts/runner.js tick --dry-run、node scripts/runner.js play <name> --dry-run、node scripts/scheduler.js status、读取 .runtime/ 日志）；确认是系统设计问题时，按仓库 AGENTS.md 与 skill 在本地 main 工作区修复，运行 node tests/test_planner.js 通过后精确暂存并本地提交 Commit；不推送任何分支、不创建 MR、不启用 auto-merge。不是系统设计问题则不改代码，并在汇报中说明结论。除第 3 步的值守恢复外，不执行任何真实游戏操作，不混入或覆盖无关改动。
5. 无论是否正常都必须保存五字段中文汇报正文（格式见 references/report-template.md，第五段为“修复 Commit”；值守恢复本身不是修复 Commit，除非本轮确有系统设计修复提交，否则该段填“无”）。用 PowerShell here-string 保存：

$report = @'
<汇报正文>
'@
node scripts/hourly_report.js save --summary $report

保存后确认输出。最终回复只输出与已保存内容完全一致的五字段汇报正文，不要输出前言、过程说明、检查步骤、工具输出、标题或结尾总结。
```
