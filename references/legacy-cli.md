# 旧 CLI 用法（内部 / 人工应急）

> **不是 Agent 接口。** Agent 操作 Melvor 只使用 MCP 工具（裸名 `melvor_*`）。这里的命令保留给内部实现、人工应急和旧脚本兼容；不要在 skill、MCP guide 或其他 Agent 流程里把它们当作操作方式。

以下命令在仓库根执行，运行时为 Node.js LTS（≥20）。

| 目的 | 命令 |
|---|---|
| 只读判定预演 | `node scripts/runner.js tick --dry-run` |
| 自动修复预检（不点击游戏） | `node scripts/runner.js repair` |
| 启动 / 查看 / 停止脚本值守 | `node scripts/scheduler.js start` / `status` / `stop` |
| 查看进度/当前动作（机器可读加 `--json`） | `node scripts/runner.js status` |
| 单个 playbook 预演 | `node scripts/runner.js play <name> --dry-run` |
| 同步官网游戏数据（`--force` 强制） | `node scripts/sync_game_data.js` |
| 官网数据选怪评估 | `node scripts/recommend_monster.js Ranged -v` |
| 某技能当前最有效率 + 下一个进阶阈值（只读） | `node scripts/advisor.mjs <Skill> --json` |
| 设置目标（技能 + 目标等级 + 保底任务） | `node scripts/runner.js set-goals <Skill> --to <level> --then <fallback> [--interrupt]` |
| 保存定时汇报 | `node scripts/hourly_report.js save --summary "<汇报正文>"` |

`--then` 格式（可重复，按顺序组成保底链）：`playbook:<name>`（持续执行该任务）、`supply:<Skill>:<rule>`（维持某条补料规则）、`skill:<Skill>:<level>`（再练一个技能，后面必须继续跟 `--then`）。最后一环必须是 `playbook` 或 `supply`。示例：

```
node scripts/runner.js set-goals Ranged --to 60 --then playbook:cutting:NormalLog
node scripts/runner.js set-goals Ranged --to 60 --then supply:Ranged:arrows
node scripts/runner.js set-goals Ranged --to 60 --then skill:Fletching:40 --then playbook:ranged:Feathers
```

副作用：`tick`/`play` 不带 `--dry-run` 会实际点击游戏；`set-goals` 覆盖目标并清失败计数；`scheduler.js start` 会启动常驻 Node.js 进程并立即执行第一轮 tick，之后每 60 秒自动执行。只读排查用 `--dry-run`/`status`/`scheduler.js status`。所有调度都是 Node.js 进程内定时器，不使用也不创建 Windows 计划任务。
