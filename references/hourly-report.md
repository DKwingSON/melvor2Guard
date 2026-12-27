# guard 模式每 30 分钟进度巡检

guard 模式由 Windows 计划任务每 5 分钟执行 `tick` 操作游戏；DSH 原生定时任务每 30 分钟触发，只做只读巡检和汇报，不点击游戏。脚本与记录文件名沿用 `hourly_report` 前缀。

## 记录位置

- 汇报记录：仓库根目录 `hourly_reports.jsonl`（已被 gitignore，不入库）。DSH 的 workspace-write 沙箱可能拒绝写入 `state/` 子目录，而工作区根目录可正常新建和追加，因此汇报记录放在根目录，避免每次巡检都请求授权。
- 每行一条记录：`reported_at`（上次汇报时间）、`summary`（完整汇报）、`problems`、`snapshot`（目标技能等级/经验、当前动作、补给快照）。
- “上一次”指上一条记录的 `reported_at`，不是固定的 30 分钟前。
- 记录保存在本地仓库状态中，不依赖 GitHub Issue、网络或额外权限。

## 辅助命令（仓库根）

```powershell
# 只读获取：上次汇报、当前状态、自上次汇报的等级/经验/补给变化、最近历史、问题标记
python scripts/hourly_report.py context

# 保存一份汇报（正文可来自 stdin；下例为 PowerShell here-string）
@'
<汇报正文>
'@ | python scripts/hourly_report.py save
```

`context` 会自动标记：`no_goal`（未设目标）、`idle`（当前动作空闲）、`game_offline`（存档超过 75 秒未更新）、`blocked`、`failure`、`status_stale`（状态超过 15 分钟未更新，Windows 轮询可能停摆）。

## DSH 原生定时任务

- 目标会话：专用 `new_once` 会话。
- 周期：每 30 分钟（`FREQ=MINUTELY;INTERVAL=30`，在每小时 :00 与 :30 触发）。
- 每次提示 agent：读取 `context`，先判断是否空闲/有问题，再按上次汇报时间总结进度（等级/经验、补给、主要动作/错误），用中文 Markdown 写清结论并通过 `hourly_report.py save` 保存；即使正常也要保存并更新汇报时间。
- 该巡检脚本只读游戏状态，不运行 `tick`、不点击窗口、不改目标或计划任务。

## 与 Windows 计划的关系

核心 guard 模式仍完全由 Windows 计划任务和本地确定性脚本运行；DSH 定时任务只是可选的只读观察者，停掉它不影响 Windows 每 5 分钟的执行。
