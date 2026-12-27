# guard 模式每 30 分钟进度巡检

Windows 计划任务已移除；guard tick 由 **Node.js 原生调度器**每 60 秒自动驱动。DSH 原生定时任务每 30 分钟触发，独立做只读巡检和汇报，不点击游戏。脚本与记录文件名沿用 `hourly_report` 前缀。

## 记录位置

- 汇报记录：`state/hourly_reports.jsonl`（随 `state/` 被 gitignore，不入库；由 `hourly_report.js save` 自动追加）。
- 每行一条记录：`reported_at`（上次汇报时间）、`summary`（完整汇报）、`problems`、`snapshot`（目标技能等级/经验、当前动作、补给快照）。
- “上一次”指上一条记录的 `reported_at`，不是固定的 30 分钟前。
- 记录保存在本地仓库状态中，不依赖 GitHub Issue、网络或额外权限。

## 报告格式

状态查询与定时巡检共用 [report-template.md](report-template.md)：正文只含四个字段，不增删、不写额外说明；当前动作用日常语言，历史动作取上次汇报至今并归并，每条一行且不超过 50 字。

## 辅助命令（仓库根）

```powershell
# 只读获取：上次汇报、当前状态、自上次汇报的等级/经验/补给变化、最近历史、问题标记
node scripts/hourly_report.js context

# 保存一份汇报（PowerShell here-string 作为 --summary 参数；也支持从 stdin 读取）
$report = @'
<汇报正文>
'@
node scripts/hourly_report.js save --summary $report
```

`context` 会自动标记：`no_goal`（未设目标）、`idle`（当前动作空闲）、`game_offline`（存档超过 75 秒未更新）、`blocked`、`failure`、`status_stale`（状态超过 15 分钟未更新，最近没有新的 tick 写入状态）。

## DSH 原生定时任务

- 目标会话：专用 `new_once` 会话。
- 周期：每 30 分钟（`FREQ=MINUTELY;INTERVAL=30`，在每小时 :00 与 :30 触发）。
- 每次提示 agent：读取 `context` 与 `references/report-template.md`，按四个字段写中文汇报；历史动作取上次汇报至今，空闲、阻塞、异常写入“当前动作”与“下一个报告周期预期动作”，不另加字段；通过 `hourly_report.js save` 保存，即使正常也要保存并更新汇报时间。
- 与 DSH 实际调度保持一致的提示词副本见 [dsh-scheduled-task.md](dsh-scheduled-task.md)；修改提示词或摘要流程时需同步更新该副本。
- 该巡检脚本只读游戏状态，不运行 `tick`、不点击窗口、不改目标或计划任务。

## 调度边界

- 仓库不注册任何 Windows 计划任务；guard 的常驻节拍由 Node.js 原生调度器 [scheduler.js](../scripts/scheduler.js) 提供：默认每 60 秒串行启动一次 `runner.js tick --quiet`，PID、心跳、上次结果和下次运行时间写入 `state/scheduler.json`。启停：`node scripts/scheduler.js start|stop|status`。
- DSH 原生任务是只读观察者：读取 `hourly_report.js context`（必要时 `runner.js status`）并保存四字段汇报，不运行 `tick` / `play`、不修改 goals、配置或运行态。
- DSH 巡检不控制 Node.js 调度器：若 `status_stale`、`idle` 或心跳不更新，用 `node scripts/scheduler.js status` 检查原生调度器是否运行，再按需用 `melvor-scheduler` 启停；DSH 汇报本身不会启动或停止 tick。
