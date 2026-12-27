---
name: melvor-goals
description: 设置或修改 Melvor Idle 2 guard 模式的目标。目标必须完整：主练技能、目标等级（--to）、达标后的保底任务（--then）。用户说“练某技能到某级然后做某事、启动或修改 guard”时使用；缺任一项只追问，不写入半截目标；映射 playbook/supply/skill 保底链并调用 scripts/runner.js set-goals，随后只读预演并启动/确认 Node.js 原生调度器。
---

# 设置 / 修改 guard 目标

本 skill 处理“练 X 到 N 级，然后做 Y”或“修改 guard 目标”。命令在仓库根执行。

硬约束：只通过仓库脚本操作；绝不写 `.sav`、改游戏文件、注入 DLL 或改内存；`state/` 为运行态目录，不手改。没有 Windows 计划任务，自动节拍由 Node.js 原生调度器提供。

## 1. 先确认三要素（缺一项只提问、不写入）

1. 读取当前状态：`node scripts/runner.js status`，确认当前等级（目标等级必须更高，且在 2..99）。
2. **主练技能**：一次只练一个；用户报两个就先问先练哪个。
3. **目标等级**：必须高于当前等级。
4. **达标后的保底任务**：至少一个；最终必须是持续任务。不要替用户臆造保底。示例追问：“练到多少级？达标后保底做什么（持续干某个活 / 维持某条补给 / 再练另一个技能到几级）？”若保底是再练另一个技能，继续问清它之后的最终保底。

## 2. 把保底映射为 `--then`（可重复，按顺序组成链）

- 持续干某个已有 playbook：`playbook:<name>`，如 `playbook:cut_NormalLog`、`playbook:hunt_Feathers`。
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

## 4. 预演、启动调度与汇报

- 先只读预演：`node scripts/runner.js tick --dry-run`。
- 用户要求启动 guard 自动运行时，用 `node scripts/scheduler.js start` 启动 Node.js 原生调度器（默认每 60 秒自动 tick，立即执行第一轮；已运行则幂等）。再用 `node scripts/scheduler.js status` 确认 PID/心跳。重启电脑或关闭进程后需重新 `start`。
- 向用户汇报：目标、保底链、当前判定、补给水位，以及 Node.js 原生调度器是否运行、PID 与周期。完整判定见 [references/manual.md](../../../references/manual.md)。

停止/清理目标不属于本 skill；用 `melvor-scheduler` skill。
