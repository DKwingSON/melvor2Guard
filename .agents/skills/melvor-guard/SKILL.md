---
name: melvor-guard
description: 本仓库专用：查询 Melvor Idle 2 guard 模式进度，或按自然语言设置/修改 guard 目标。用户问“现在在干嘛 / 进度多少 / 目标到哪了”时，用 scripts/runner.py status 汇报当前动作、当前阶段、目标等级与 XP 进度、保底任务、技能总等级进度和补给水位；用户要求练某技能、启动或修改 guard 模式时，必须先确认主练技能、目标等级、达标后的保底任务三要素，再调用 scripts/runner.py set-goals --to ... --then ...；缺项要追问，不写入半截目标。还涵盖保底任务映射、启动/停止计划任务与只读预演。
---

# Melvor Guard（仅本仓库的 guard 交互入口）

本 skill 只服务于本仓库的 Melvor Idle 2 **guard 模式**（Windows 计划任务每 5 分钟运行一次 `tick`）。完整判定、补给树、坐标校准和排障见 [references/manual.md](../../../references/manual.md) 与 [references/](../../../references/)；命令都在仓库根执行。

硬约束：只通过仓库脚本操作；绝不写 `.sav`、改游戏文件、注入 DLL 或改内存；判定以存档为准，截图只用于坐标校准与失败排查；`state/` 与生成的 `scripts/run_tick.cmd` 等运行态文件不入库、不手改。

## 1. 查询进度（只读）

用户问“现在在干嘛 / 进度多少 / 目标到哪了 / guard 状态”时：

1. 运行 `python scripts/runner.py status`（机器读取加 `--json`），获取实时目标、阶段、等级/XP、当前动作、补给与下一动作；再运行 `python scripts/hourly_report.py context`，获取上次汇报时间、自上次汇报以来的历史动作与补给增减。
2. 回复严格按 [references/report-template.md](../../../references/report-template.md) 的四个字段，不增删字段、不写额外说明，整份越短越好：
   - **当前目标与进度**：主目标与保底、当前等级/目标等级与 XP 进度；旧目标如实写“未设目标等级与保底”。
   - **当前动作**：把 `active.entity / active.action` 用日常语言说清；空闲、阻塞、异常也如实写，不写 `busy_ok` 等状态码。
   - **过去一个时间周期的历史动作**：取 `context.history.recent_lines` 与补给增减（上次汇报至今），按动作归并成简单序列，每条一行、≤50 字；没有变化写“无”，无上次汇报时取可得历史。
   - **下一个报告周期预期动作**：按当前阶段与 status 的下一动作写明接下来会做什么。
3. 口径说明：
   - `save_progress` 是技能总等级 /（技能数×99），只对应官方六项完成度中的 **Skills 项**；**不要称它为游戏总完成度**。官方六项总完成度当前未解析，用户若问要如实说明。
   - 旧目标（`goal.target_level` 为空）仍按旧逻辑无限训练；用户若想明确练到某级再保底，引导其设置完整新目标。
4. 不确定时重跑 `status`；查询只回复，不保存汇报记录（`state/hourly_reports.jsonl` 只由定时巡检写入）；不要手动点击游戏或运行真实 `tick`。

## 2. 设置 / 修改目标（写操作，先确认）

用户说“练 X”“练 X 到 N 级”“练 X 到 N 级然后去干 Y”“启动 / 改动 guard 模式”时：

1. **先确认三要素，缺任何一项只提问、不写入**：
   - 主练技能（一次只练一个；报两个就先问先练哪个）；
   - 目标等级（必须高于当前等级，且在 2..99）；
   - 达标后的保底任务（至少一个；最终必须是持续任务）。
   不要替用户臆造保底。示例追问：“练到多少级？达标后保底做什么（持续干某个活 / 维持某条补给 / 再练另一个技能到几级）？”若保底是“再练另一个技能”，还要问清它之后的最终保底。
2. **把保底映射为 `--then`**（可重复，按顺序组成链）：
   - 持续干某个已有 playbook：`playbook:<name>`，如 `playbook:cut_NormalLog`、`playbook:hunt_Feathers`；
   - 维持某技能某条补给规则：`supply:<Skill>:<rule>`，如 `supply:Ranged:arrows`（缺料沿官网配方自动补，达标时 `maintenance_ok` 待命）；
   - 再练另一个技能到某级：`skill:<Skill>:<level>`，后面必须继续跟 `--then`；**最后一环只能是 playbook 或 supply**。
   已配置的技能、补给规则和 playbook 见 [data/plans.json](../../../data/plans.json) 与 [data/ui_map.json](../../../data/ui_map.json)；没有对应方案/playbook 时先按 [references/plan-authoring.md](../../../references/plan-authoring.md) 补，或告诉用户暂不支持。
3. **写入**（覆盖旧目标并清失败计数）：
   `python scripts/runner.py set-goals <Skill> --to <level> --then <fallback> [--then ...] [--interrupt]`
   - 缺 `--to` / `--then`、目标等级不高于当前等级、playbook / 补给规则 / 技能方案不存在时，命令以退出码 2 拒绝写入并打印原因；按提示向用户确认。
   - 只有用户说“直接接管 / 别管现在在干嘛”才加 `--interrupt`。
4. **保证 guard 运行**：用 `python scripts/runner.py install-scheduler` 安装/覆盖每 5 分钟的 Windows 计划任务（已安装也安全）。随后先 `python scripts/runner.py tick --dry-run` 只读预演；真实 `tick` 或等待计划任务需在用户明确要求/确认目标后执行。
5. **汇报**：目标、保底链、当前判定、补给水位、计划任务名与节拍（每 5 分钟）。

## 3. 停止 / 清理

- 只停操作、保留计划任务空跑：`python scripts/runner.py clear-goals`（写操作，用户明确要求时执行）。
- 彻底停止：`python scripts/runner.py uninstall-scheduler`，必要时再 `clear-goals`。
- 停止/清理同样属于写操作，不要主动执行。

## 4. 修改代码或配置

改决策、规则、playbook 或脚本后先运行 `python tests/test_planner.py`；提交按仓库规范（`<type>: <简短描述>`，按语义拆分，精确暂存）；任何远端推送（`git push`）必须先得到用户明确确认。
