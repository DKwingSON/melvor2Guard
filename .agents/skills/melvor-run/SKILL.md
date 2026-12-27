---
name: melvor-run
description: 在用户明确要求时真实执行 Melvor Idle 2 guard 动作：立即跑一轮 tick、运行单个 playbook 或保存截图。会向游戏窗口发送输入，执行前先只读确认状态，执行后用 status 验证；未获用户明确要求时不得使用。只做单次真实执行，不设置/清空目标（melvor-goals）、不启停调度器（melvor-scheduler）、不改配置（melvor-playbook）。
---

# 真实执行（会操作游戏）

命令在仓库根执行。执行前先只读确认：

```powershell
node scripts/runner.js status
```

确认当前目标已完整且执行不会违背用户意图。然后按用户要求选择：

- 立即执行一轮 guard（最多 3 个动作，等待下一次存档校验）：
  `node scripts/runner.js tick`
- 执行单个 playbook（测试/校准用；先看预演）：
  `node scripts/runner.js play <name> --dry-run`
  `node scripts/runner.js play <name>`
- 保存截图（坐标校准/失败排查）：
  `node scripts/runner.js shot state/shot.png`

执行后再次用 `node scripts/runner.js status` 核实结果。`tick`/`play` 不带 `--dry-run` 会实际点击游戏；只在用户明确要求时执行。绝不写 `.sav`、改游戏文件、注入 DLL 或改内存；不改目标（用 `melvor-goals`）、不启停调度器（用 `melvor-scheduler`）、不改配置/playbook（用 `melvor-playbook`）。常驻自动节拍由 Node.js 原生调度器提供；本 skill 只做用户明确要求的单轮/单个动作，不创建 Windows 计划任务。只读排障/预演用 `melvor-troubleshoot`。完整边界见 [references/manual.md](../../../references/manual.md)。
