---
name: melvor-goals
description: 设置、修改或清空 Melvor Idle 2 脚本值守的目标。支持练级（技能 + --to + --then 保底）、击杀指定怪物 N 次（--kill / kill:...）、制作指定物品 N 个（--produce / produce:...），以及它们组合的阶段链。用户说“练某技能到某级然后做某事、打某怪 N 只、制作 N 个某物品、修改或清空目标”时使用；缺关键信息只追问，不写入半截目标；调用 scripts/runner.js set-goals（清空用 clear-goals），随后只读预演。只负责目标生命周期，不启动/停止脚本值守；自动运行用 melvor-scheduler。
---

# 设置 / 修改脚本值守目标

本 skill 处理“练 X 到 N 级，然后做 Y”“打某怪 N 只”“制作 N 个某物品”“修改脚本值守目标”或“清空脚本值守目标”。命令在仓库根执行。

硬约束：只通过仓库脚本操作；绝不写 `.sav`、改游戏文件、注入 DLL 或改内存；`.runtime/` 为运行态目录，不手改。没有 Windows 计划任务，自动节拍由脚本值守提供。

## 1. 先确认目标要素（缺一项只提问、不写入）

1. 读取当前状态：`node scripts/runner.js status`（机器可读加 `--json`），确认当前等级、是否已有目标、怪物/物品是否可用。
2. **练级目标**需要：主练技能（一次只练一个）+ 目标等级（`--to`，必须高于当前等级且 2..99）+ 达标后的保底任务（`--then`，至少一个）。不要替用户臆造保底。
3. **击杀目标**需要：怪物（官网 id / 英文名 / `data/combat_ui_zh.json` 的中文标签）+ 数量（正整数，如 `Golbin:100`）。可额外指定战斗技能：`Ranged:Golbin:100`；不指定时按当前武器类型推断（法术武器→Magic、远程武器→Ranged、近战→Attack），并自动整套切换所需配装。
4. **制作目标**需要：物品（官方物品 id，如 `ArrowShaft`）+ 数量（正整数）；建议再指定生产技能（`Fletching:ArrowShaft:500`），省略技能时由已校准生产者自动匹配，匹配不到会拒绝写入。制作目标只支持非战斗生产 playbook。
5. **后续保底（可选）**：数量目标可以不写 `--then`（完成后停止当前动作并进入 `goal_done` 待命）；若用户要求做完继续干别的，再按下面语法追问并写入。练级目标的 `--then` 仍必填。

## 2. 把阶段映射为 `--then`（可重复，按顺序组成链）

- 持续干某个已有 playbook：`playbook:<name>` 或指定技能 playbook 内目标 `playbook:<name>:<item>`，如 `playbook:cutting:NormalLog`、`playbook:ranged:Feathers`；`cutting` 等是技能级 playbook，`NormalLog` 只是其中的动作模板参数。只能在链的最后一环。
- 维持某技能某条补给规则：`supply:<Skill>:<rule>`，如 `supply:Ranged:arrows`（缺料沿官网配方自动补，达标时 `maintenance_ok` 待命）。只能在链的最后一环。
- 再练另一个技能到某级：`skill:<Skill>:<level>`，后面必须继续跟 `--then`；不能作为最后一环。
- 击杀指定怪物 N 次：`kill:<Monster>:<count>` 或 `kill:<Skill>:<Monster>:<count>`。
- 制作指定物品 N 个：`produce:<Skill>:<item>:<count>` 或 `produce:<item>:<count>`。
- 链的最后一环可以是 `playbook`/`supply` 持续任务，也可以是 `kill`/`produce` 有限数量目标。阶段链最多 32 个节点（含主目标）。

已配置的技能、补给规则与 playbook 见 [data/plans.json](../../../data/plans.json) 与 [data/ui_map.json](../../../data/ui_map.json)。没有对应方案/playbook/已校准动作时，按 `melvor-playbook` skill 补齐，或告诉用户暂不支持。

## 3. 写入目标

练级目标：

```powershell
node scripts/runner.js set-goals <Skill> --to <level> --then <fallback> [--then ...] [--interrupt]
```

数量目标（直接作为主目标；不能同时给技能名或 `--to`）：

```powershell
node scripts/runner.js set-goals --kill <Monster>:<count> [--then <fallback> ...] [--interrupt]
node scripts/runner.js set-goals --kill <Skill>:<Monster>:<count> [--then <fallback> ...]
node scripts/runner.js set-goals --produce <Skill>:<item>:<count> [--then <fallback> ...]
node scripts/runner.js set-goals --produce <item>:<count> [--then <fallback> ...]
```

- 命令会覆盖旧目标并清空失败计数。
- 缺 `--to`/`--then`（技能目标）、目标等级不高于当前等级、方案/规则/playbook/怪物/物品/已校准动作不存在、数量不是正整数 → 命令以退出码 2 拒绝写入；按提示向用户确认，不要绕过。
- 计数起点：主数量目标在 `set-goals` 时记录（击杀累计数 / 银行库存）；作为保底的数量阶段在首次成为当前阶段时由 tick 固化，之前产生的击杀/库存不计入该阶段。
- 只有用户明确说“直接接管 / 别管现在在干嘛”才加 `--interrupt`。

## 4. 预演与汇报

- 先只读预演：`node scripts/runner.js tick --dry-run`。
- 向用户汇报：目标阶段、当前判定、计数/等级进度、补给水位。完整判定见 [references/manual.md](../../../references/manual.md)。
- 本 skill 只写目标，不启动或停止脚本值守。用户还要求自动执行时，按 `melvor-scheduler` skill 打开 TUI（关闭 TUI 即停止后续 tick）并确认状态；只要求单轮真实执行时用 `melvor-run`。

## 5. 清空目标（用户明确要求时）

- `node scripts/runner.js clear-goals`：删除 `.runtime/goals.json`、`status.json`、`fail.json` 并刷新摘要（脚本值守若仍在运行会空跑，只写“未设置目标”摘要）。
- 清空目标不会停止脚本值守；要彻底停止自动运行，请在 TUI 内按 `q` 退出（关闭 TUI 即停止后续 tick）。

边界：目标生命周期（设置/修改/清空）属于本 skill；脚本值守启停与状态属于 `melvor-scheduler`；方案/playbook 不存在时用 `melvor-playbook`；目标效率建议用 `melvor-advisor`；真实执行用 `melvor-run`。
