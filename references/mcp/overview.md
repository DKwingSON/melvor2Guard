# Melvor MCP 总览

你通过 Melvor Idle 2 的 MCP 工具操作这台机器上的脚本值守。工具都以 `melvor_` 开头；流程不确定时先调用 `melvor_guide`。

## 基本概念

- **脚本值守（guard）**：独立的 Node.js 进程，每 60 秒读取本地存档、判断下一步，并通过 `PostMessage` 操作游戏窗口。MCP 服务只负责控制和查询，不内嵌调度器；MCP 服务或 host 关闭后，脚本值守继续运行。没有 Windows 计划任务。
- **接入前提**：MCP 服务由 host 在本机以 stdio 启动，启动时核验 Windows、交互式桌面会话（`WinSta0`）与当前用户的 Melvor 存档；发现游戏窗口时还要求窗口和 MCP 服务在同一 Windows 会话，否则服务直接启动失败。当前会话没有可见窗口时会检查 Melvor 进程：若进程运行在其他会话仍拒绝启动；只有完全找不到 Melvor 进程（游戏未运行）时才允许启动用于诊断。
- **目标**：一个主练技能、一个目标等级，以及达标后的保底链。三项缺任何一项都必须先问用户，不能臆造。详见 `melvor_guide(topic="goals")`。
- **运行态**：`.runtime/` 保存目标、状态、摘要、日志和汇报记录，不手改（校准用的 `.runtime/ui_map.json` 除外）。

## 常用操作

- 查询进度 / 当前动作：`melvor_status`。排查“为什么没动”：`melvor_diagnose`。
- 决定下一步前先预演：`melvor_preview`。它会只读计算下一轮计划，或对指定 playbook 做 dry-run，不点击游戏。
- 只有用户明确要求才真实执行：`melvor_tick`（单轮）或 `melvor_playbook_run`（单个 playbook）。它们是异步 job，立即返回 job id，用 `melvor_job_status` 或 `melvor_job_wait` 获取结果。
- 启动 / 停止自动值守：`melvor_scheduler_control`。`start` 会立即真实执行一轮，之后按间隔自动检查；`stop` 只停止调度，不清空目标。只有用户明确要求，或已获用户授权的定时汇报按 `report` 条件恢复值守时使用。
- 设置 / 修改目标：`melvor_goals_set`；清空目标：`melvor_goals_clear`。
- 技能效率与下一个进阶阈值：`melvor_advise`。
- 同步官网数据：`melvor_game_data_sync`（异步 job）。
- 定时汇报：先 `melvor_report_context` 与 `melvor_status`，按 `melvor_guide(topic="report")` 的流程生成五字段正文；若值守异常停止且满足用户预授权条件，先调用 `melvor_scheduler_control(action="start")` 恢复值守，再 `melvor_report_save`。

## 安全与操作边界

- 本系统只读游戏：绝不写 `.sav`、改游戏文件、注入 DLL 或改内存；只解析存档并向游戏窗口 `PostMessage`。
- 只读工具可以随时调用。真实执行、改目标、启停调度器、同步官网数据只在用户明确要求时调用；用户预先授权的定时汇报值守恢复是启停调度器的明确例外。MCP 工具注解和描述只是约定，不会在服务端强制拦截。
- 排障和预演阶段保持只读；不要为了诊断而真实点击游戏或启动调度器（授权恢复流程除外）。
- 仓库代码/方案维护不属于 MCP 工具职责，按仓库的 `AGENTS.md` 和开发流程进行。
- 汇报格式、保底链、排障判断等概念不清楚时，先取对应的 guide，而不是猜参数。
