---
name: melvor-run
description: 在用户明确要求时真实执行 Melvor Idle 2 guard 动作：立即跑一轮 tick、运行单个 playbook 或保存截图。会向游戏窗口发送输入，执行前先只读确认状态，执行后用 status 验证；未获用户明确要求时不得使用，不用于设置目标或管理计划任务。
---

# 真实执行（会操作游戏）

命令在仓库根执行。执行前先只读确认：

```powershell
python scripts/runner.py status
```

确认当前目标已完整且执行不会违背用户意图。然后按用户要求选择：

- 立即执行一轮 guard（最多 3 个动作，等待下一次存档校验）：
  `python scripts/runner.py tick`
- 执行单个 playbook（测试/校准用；先看预演）：
  `python scripts/runner.py play <name> --dry-run`
  `python scripts/runner.py play <name>`
- 保存截图（坐标校准/失败排查）：
  `python scripts/runner.py shot state/shot.png`

执行后再次用 `python scripts/runner.py status` 核实结果。`tick`/`play` 不带 `--dry-run` 会实际点击游戏；只在用户明确要求时执行。绝不写 `.sav`、改游戏文件、注入 DLL 或改内存；不改目标或计划任务（分别用 `melvor-goals`、`melvor-scheduler`）。完整边界见 [references/manual.md](../../../references/manual.md)。
