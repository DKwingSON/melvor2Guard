---
name: melvor-goals
description: 设置、修改或清空 Melvor Idle 2 脚本值守的目标。目标必须完整：主练技能、目标等级（--to）、达标后的保底任务（--then）。用户说“练某技能到某级然后做某事、修改或清空目标”时使用；缺任一项只追问，不写入半截目标；映射 playbook/supply/skill 保底链并调用 scripts/runner.js set-goals（清空用 clear-goals），随后只读预演。只负责目标生命周期，不启动/停止脚本值守；自动运行用 melvor-scheduler。
---

# 设置 / 修改脚本值守目标

本 skill 处理“练 X 到 N 级，然后做 Y”“修改脚本值守目标”或“清空脚本值守目标”。命令在仓库根执行。

硬约束：只通过仓库脚本操作；绝不写 `.sav`、改游戏文件、注入 DLL 或改内存；`.runtime/` 为运行态目录，不手改。没有 Windows 计划任务，自动节拍由脚本值守提供。

## 1. 先确认三要素（缺一项只提问、不写入）

1. 读取当前状态：`node scripts/runner.js status`，确认当前等级（目标等级必须更高，且在 2..99）。
2. **主练技能**：一次只练一个；用户报两个就先问先练哪个。
3. **目标等级**：必须高于当前等级。
4. **达标后的保底任务**：至少一个；最终必须是持续任务。不要替用户臆造保底。示例追问：“练到多少级？达标后保底做什么（持续干某个活 / 维持某条补给 / 再练另一个技能到几级）？”若保底是再练另一个技能，继续问清它之后的最终保底。

## 2. 把保底映射为 `--then`（可重复，按顺序组成链）

- 持续干某个已有 playbook：`playbook:<name>` 或指定技能 playbook 内目标 `playbook:<name>:<item>`，如 `playbook:cutting:NormalLog`、`playbook:ranged:Feathers`；`cutting` 等是技能级 playbook，`NormalLog` 只是其中的动作模板参数。
- 维持某技能某条补给规则：`supply:<Skill>:<rule>`，如 `supply:Ranged:arrows`（缺料沿官网配方自动补，达标时 `maintenance_ok` 待命）。
- 再练另一个技能到某级：`skill:<Skill>:<level>`，后面必须继续跟 `--then`；**最后一环只能是 `playbook` 或 `supply`**。

已配置的技能、补给规则与 playbook 见 [data/plans.json](../../../data/plans.json) 与 [data/ui_map.json](../../../data/ui_map.json)。没有对应方案/playbook 时，按 `melvor-playbook` skill 补齐，或告诉用户暂不支持。

## 3. 写入目标

```powershell
node scripts/runner.js set-goals <Skill> --to <level> --then <fallback> [--then ...] [--interrupt]
```

- 命令会覆盖旧目标并清空失败计数。
- 缺 `--to`/`--then`、目标等级不高于当前等级、方案/规则/playbook 不存在时，命令以退出码 2 拒绝写入；按提示向用户确认，不要绕过。
- 只有用户明确说“直接接管 / 别管现在在干嘛”才加 `--interrupt`。

## 4. 预演与汇报

- 先只读预演：`node scripts/runner.js tick --dry-run`。
- 向用户汇报：目标、保底链、当前判定、补给水位。完整判定见 [references/manual.md](../../../references/manual.md)。
- 本 skill 只写目标，不启动或停止脚本值守。用户还要求常驻自动执行时，按 `melvor-scheduler` skill 启动并确认状态；只要求单轮真实执行时用 `melvor-run`。

## 5. 清空目标（用户明确要求时）

- `node scripts/runner.js clear-goals`：删除 `.runtime/goals.json`、`status.json`、`fail.json` 并刷新摘要（脚本值守若仍在运行会空跑，只写“未设置目标”摘要）。
- 清空目标不会停止脚本值守；要彻底停止自动运行，用 `melvor-scheduler` 的 `stop`。

边界：目标生命周期（设置/修改/清空）属于本 skill；脚本值守启停与状态属于 `melvor-scheduler`；方案/playbook 不存在时用 `melvor-playbook`；目标效率建议用 `melvor-advisor`；真实执行用 `melvor-run`。
