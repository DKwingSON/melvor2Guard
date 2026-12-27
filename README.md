# Melvor Idle 2 Guard

Windows 下的 Melvor Idle 2 guard 工作区：只读解析本地存档，按官网游戏数据决定下一个动作，通过 `PostMessage` 后台操作游戏窗口；缺料时沿官网配方自动补齐，支持自然语言查询进度，以及设置“目标等级 + 保底任务”。

## 快速开始

- 仅支持 Windows；需要 Node.js LTS（≥20）。在仓库根执行 `npm ci` 安装依赖（`koffi`、`sharp`、MCP SDK 等，见 `package.json` / `package-lock.json`）。无构建步骤。
- `sync_game_data.js` 使用 `curl`，失败时回退 Node `fetch`；所有脚本直接使用 PATH 上的 `node`。
- 开发回归命令（仓库根执行）：

```powershell
npm ci

node tests/test_planner.js            # 离线决策回归
node tests/test_mcp.mjs               # MCP 接口约定、guide 与 job 回归
```

### Agent 接口（MCP）

- Agent 操作统一通过 MCP 工具（裸名 `melvor_*`，DSH 中显示为 `mcp__melvor__melvor_*`）。MCP 服务入口是 `node scripts/mcp_server.mjs`（stdio，由 host 启动，不是 Agent 操作命令）。
- DSH 已通过本机 profile 的 `@local/melvor-mcp` 配置包连接；配置包位于 `.dsh-bundles/melvor-mcp`，仅本机配置，不入库。其他 MCP host 用 stdio 启动同一入口、cwd 指向仓库根，并把工具调用超时设到至少 120 秒（写工具可能等待控制锁）。
- **启动前置校验**：MCP 服务启动时确定性校验 Windows、Node ≥ 20、当前进程处于交互式桌面会话（session ID > 0 且窗口站为 `WinSta0`）、当前用户能读取本地 Melvor 存档；若发现 Melvor 窗口，还要求该窗口进程与 MCP 服务在同一 Windows 会话。若当前会话没有可见窗口，则枚举 Melvor 进程：发现在其他 Windows 会话运行就拒绝启动，没有任何 Melvor 进程才按游戏未运行处理。任一失败则拒绝启动（DSH 的 `failOnStartupError: true` 会显示为插件启动失败）。
- 核心操作不依赖 skill：流程或概念不确定时调用 `melvor_guide`（`overview` / `goals` / `report` / `troubleshoot`）；仓库只保留一个极短的入口 skill。资源见 `references/mcp/`。
- 只读工具可随时调用；真实 tick/playbook、目标修改、调度器启停、数据同步只在用户明确要求时调用。真实执行与数据同步是异步 job：立即返回 job id，用 `melvor_job_status` / `melvor_job_wait` 查结果。
- CLI 仍保留在仓库中，但只是内部实现与人工应急，不再是 Agent 接口；用法见 [references/legacy-cli.md](references/legacy-cli.md)。

每次调用 tick 时会自动预检新异常日志：发现旧的固定首格盲选或蓝格覆盖会恢复为默认的官方图标识别装弹方案；`pick_icon_cell` 抓图/匹配失败只记录并等待重试/人工排查，不再降级为颜色猜测或固定首格盲选。动作异常会记录并刷新状态，连续失败两次暂停而不是崩溃刷屏。需要手动执行同一预检（不点击游戏）时调用 MCP `melvor_repair`。

消耗品按统一规则自动选择：`scripts/choose_monster.mjs` 用官网战斗模拟器比较当前已拥有且等级达标的候选项，取 XP/h 最高者；`scripts/winio.js` 的 `pick_icon` 用官网道具图标做模板匹配定位物品格；装备后由存档精确校验物品 ID 与数量，并确认除弹药外的装备槽未变化。非消耗的武器、工具、护甲不会被自动切换。当前只校准了 Ranged 的弹药槽自动装弹，其他技能/槽位复用同一套选择与图标机制时需要各自的装备 playbook。

## 当前运行方式

- **脚本值守**（Node.js 原生调度）负责实际操作游戏：没有 Windows 计划任务，[scheduler.js](scripts/scheduler.js) 用 Node.js 内置 `setTimeout` 每 60 秒串行启动一次 `runner.js tick --quiet`，PID/心跳/上次结果/下次运行时间写入 `.runtime/scheduler.json`，输出追加到 `.runtime/tick.log`。不依赖 `schtasks`、CMD 或 VBS。
- Agent 通过 MCP `melvor_scheduler_control` / `melvor_status` 启停与查询。调度器是独立 Node.js 进程，不会自动开机自启；MCP 服务或 host 关闭后它继续运行。`start` 会立即真实执行一轮，只在用户明确要求时使用。
- **定时Agent汇报**（DSH 原生，每 30 分钟）已迁移到 MCP：读取 `melvor_report_context` 并调用 `melvor_status`，用 `melvor_report_save` 记录固定五字段汇报（含必选“修复 Commit”段，没有修复提交时填“无”）。默认只读；按用户明确授权的值守恢复条件，在 `scheduler.running=false` 且目标存在、游戏在线、当前空闲或正在训练目标时调用 `melvor_scheduler_control(action="start", interval_sec=60)` 恢复值守（会立即运行一轮 tick）；当前是其他技能/校准任务、未设目标或游戏离线时不抢占并汇报原因。发现其他异常时按 `melvor_guide(topic="troubleshoot")` 排障；确认为系统设计问题后直接在本地 `main` 工作区修复并运行 `node tests/test_planner.js`，精确暂存后本地提交 Commit（不推送远端、不创建 MR）。除授权的值守恢复外，不改游戏内目标、运行态或脚本值守调度器。提示词副本与流程见 [references/dsh-scheduled-task.md](references/dsh-scheduled-task.md) 与 [references/hourly-report.md](references/hourly-report.md)。

## 目录结构

| 路径 | 说明 |
|---|---|
| `scripts/` | CLI（内部/应急）、MCP 服务、决策、补给推导、官方图标缓存/匹配、窗口操作与定时Agent汇报脚本；`scripts/game_data/` 为官网同步产物，不手改 |
| `scripts/mcp_server.mjs`、`scripts/mcp/` | MCP stdio 入口、工具适配、控制锁、持久化 job/worker、guide 加载 |
| `scripts/scheduler.js` | 脚本值守进程（Node.js 原生）：每分钟驱动 tick，维护 PID/心跳/上次结果 |
| `data/` | `plans.json`（方案与阈值）、`ui_map.json`（playbook 步骤）、`skills.json`（技能元数据） |
| `references/` | 完整手册、MCP 流程指南（`references/mcp/`）、定时Agent汇报模板、方案编写、UI 校准、存档机制与汇报流程说明 |
| `tests/` | 离线决策回归、MCP 接口约定与 job 回归测试 |
| `.agents/skills/` | 仓库入口 skill（仅 `melvor`）与外部 skill；`skills-lock.json` 记录外部锁定来源 |
| `.runtime/` | 运行时生成的状态、日志、截图、临时目标与定时Agent汇报记录（gitignore，不手改） |
| `references/report-template.md` | 定时Agent汇报模板：固定五字段（含必选“修复 Commit”段，没有修复提交时填“无”），被汇报流程、脚本与文档直接引用 |
| `references/dsh-scheduled-task.md` | 定时Agent汇报与异常自修复（DSH 原生每 30 分钟）的提示词与流程 |
| `.runtime/hourly_reports.jsonl` | 定时Agent汇报记录（运行时生成，随 `.runtime/` 被 gitignore；由 MCP `melvor_report_save` 追加） |
| `LICENSE`、`package.json`、`package-lock.json`、`.gitignore`、`.gitattributes` | 许可证、依赖与仓库配置（`npm ci` 安装 `koffi`、`sharp`、MCP SDK 等，`node_modules/` 不入库） |

本地工具目录 `.worktrees/` 与 `.acl-recovery/` 已加入 `.gitignore`：前者是临时 Git worktree，后者是文件权限修复的可回滚备份，确认无需回滚后再删除。

## 安全边界

- **只读游戏**：绝不写 `.sav`、改游戏文件、注入 DLL 或改内存；只向游戏窗口发送后台输入。最终动作校验基于存档；截图仅用于按官方图标定位候选物品格与失败排查。
- **目标完整**：主练技能、目标等级（`target_level`）与达标后的保底任务（`fallback`）缺一不可，不写入半截目标。
- **运行态不入库**：`.runtime/` 与定时Agent汇报记录均为本地运行时文件。
- **不依赖外部宿主**：代码与文档只使用相对仓库根的路径或运行时自定位。
- **坐标脆弱**：点击坐标基于 1920×1080 无边框窗口与 Melvor Idle 2 `v0.11.9-alpha.7`，分辨率、UI 或游戏版本变化后需重新校准。
- **推送需确认**：可本地提交，但所有 `git push` 必须由用户手动确认。定时Agent修复流程也只做本地 Commit 到 `main`，不推送任何分支、不创建 MR。

## 仓库 skills

| Skill | 职责 |
|---|---|
| [melvor](.agents/skills/melvor/SKILL.md) | 极短入口：所有 Melvor 操作走 MCP 工具，概念不确定时先调用 melvor_guide |

原来的 9 个操作 skill 已收拢进 MCP 工具定义与 MCP resources/prompts（`references/mcp/`）；仓库只保留这一个入口 skill。核心操作不依赖 skill。

## 文档导航

- [AGENTS.md](AGENTS.md)：开发与协作约束、常用命令、代码地图
- [references/mcp/overview.md](references/mcp/overview.md)：MCP 操作总览
- [references/mcp/goals.md](references/mcp/goals.md)：目标与保底链
- [references/mcp/report.md](references/mcp/report.md)：定时汇报与自修复
- [references/mcp/troubleshoot.md](references/mcp/troubleshoot.md)：排障与预演
- [references/legacy-cli.md](references/legacy-cli.md)：内部/人工应急 CLI 用法（不是 Agent 接口）
- [references/manual.md](references/manual.md)：完整使用手册（判定流程、补给树、排障）
- [references/report-template.md](references/report-template.md)：定时Agent汇报模板
- [references/plan-authoring.md](references/plan-authoring.md)：方案与 playbook 配置
- [references/ui-playbook.md](references/ui-playbook.md)：坐标校准
- [references/melvor-notes.md](references/melvor-notes.md)：存档格式与游戏机制
- [references/hourly-report.md](references/hourly-report.md)：定时Agent汇报、异常排障与本地修复 Commit 流程
- [references/dsh-scheduled-task.md](references/dsh-scheduled-task.md)：定时Agent汇报与异常自修复提示词副本
