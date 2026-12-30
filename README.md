# Melvor Idle 2 Guard

Windows 下的 Melvor Idle 2 guard 工作区：只读解析本地存档，按官网游戏数据决定下一个动作，通过 `PostMessage` 后台操作游戏窗口；缺料时沿官网配方自动补齐，支持自然语言查询进度，以及设置“目标等级 + 保底任务”。

## 快速开始

- 仅支持 Windows；需要 Node.js ≥26.4.0。在仓库根执行 `npm ci` 安装依赖（`koffi`、`sharp`、`@opentui/core`，见 `package.json` / `package-lock.json`）。无构建步骤。
- `sync_game_data.js` 使用 `curl`，失败时回退 Node `fetch`；所有脚本直接使用 PATH 上的 `node`。
- 开发回归命令（仓库根执行）：

```powershell
npm ci

node tests/test_planner.js            # 离线决策回归
node tests/test_advisor.mjs           # 效率顾问回归
```

只读 TUI 值守观察台独立于定时 Agent 汇报：在 Windows Terminal 中执行 `node scripts/tui.js`（或 `npm run tui`；PowerShell 若禁止 `npm.ps1`，用 `npm.cmd run tui`）。它只读展示值守/tick 状态、实时存档进度与上次 tick 快照、完整目标链、补给和历史错误，不启停值守、不改目标、不触发 tick。详见 [references/tui.md](references/tui.md)。

### Agent 接口（CLI）

- Agent 操作统一通过仓库根目录的 CLI 脚本：`node scripts/runner.js status|tick|play|loadout|set-goals|clear-goals|repair|shot`、`node scripts/scheduler.js start|run|stop|status`、`node scripts/hourly_report.js context|save`、`node scripts/advisor.mjs <Skill>`、`node scripts/sync_game_data.js`。
- 三套配装「射手/战士/法师」的切换模板在 `data/ui_map.json → loadouts`：战斗训练前按目标技能所需配装整套切换，用 Windows 自带中文 OCR 动态识别下拉菜单中的配装名与位置（不写死行号/坐标），切换后按存档武器类型校验。也可手动执行 `node scripts/runner.js loadout 法师`。
- 仓库提供 9 个操作 skill（`.agents/skills/melvor-*`）：status 查询进度、report 定时汇报与本地修复、goals 目标管理、scheduler 值守进程、run 单次真实执行、troubleshoot 预演排障、playbook 方案/代码维护、game-data 官网数据同步、advisor 效率顾问。流程不确定时先按对应 skill 操作。
- 只读命令（`status`、`tick --dry-run`、`play <name> --dry-run`、`scheduler.js status`、`advisor.mjs`、`hourly_report.js context`）可随时运行；真实执行（`tick`/`play` 不带 `--dry-run`、`scheduler.js start`/`stop`）、改目标、数据同步只在用户明确要求时执行。已获用户明确授权的定时汇报值守恢复是启停调度的例外，按 `melvor-report` 的条件执行。
- 完整手册与排障见 [references/manual.md](references/manual.md)，定时汇报流程见 [references/hourly-report.md](references/hourly-report.md)。

每次调用 tick 时会自动预检新异常日志：发现旧的固定首格盲选或蓝格覆盖会恢复为默认的官方图标识别装弹方案；`pick_icon_cell` 抓图/匹配失败只记录并等待重试/人工排查，不再降级为颜色猜测或固定首格盲选。动作异常会记录并刷新状态，连续失败两次暂停而不是崩溃刷屏。需要手动执行同一预检（不点击游戏）时运行 `node scripts/runner.js repair`。

消耗品按统一规则自动选择：`scripts/choose_monster.mjs` 用官网战斗模拟器比较当前已拥有且等级达标的候选项，取 XP/h 最高者；`scripts/winio.js` 的 `pick_icon` 用官网道具图标做模板匹配定位物品格；装备后由存档精确校验物品 ID 与数量，并确认除弹药外的装备槽未变化。非消耗的武器、工具、护甲不会被自动切换。当前只校准了 Ranged 的弹药槽自动装弹，其他技能/槽位复用同一套选择与图标机制时需要各自的装备 playbook。

## 当前运行方式

- **脚本值守**（Node.js 原生调度）负责实际操作游戏：没有 Windows 计划任务，[scheduler.js](scripts/scheduler.js) 用 Node.js 内置 `setTimeout` 每 60 秒串行启动一次 `runner.js tick --quiet`，PID/心跳/上次结果/下次运行时间写入 `.runtime/scheduler.json`，输出追加到 `.runtime/tick.log`。不依赖 `schtasks`、CMD 或 VBS。
- 用 `node scripts/scheduler.js start|status|stop` 启停与查询脚本值守。调度器是独立 Node.js 进程，不会自动开机自启；终端/DSH 关闭后它继续运行。`start` 会立即真实执行一轮，只在用户明确要求时使用（定时汇报的授权恢复除外）。
- **定时Agent汇报**（DSH 原生分时调度：Asia/Shanghai 工作日 09:00–12:00、14:00–18:00 每 2 小时一次，其余时间含周末每 30 分钟一次；只看工作日/周末，不处理中国法定节假日与调休）通过 CLI 执行：运行 `node scripts/hourly_report.js context` 与 `node scripts/runner.js status`，按 `melvor-report` 流程生成固定五字段汇报（含必选“修复 Commit”段，没有修复提交时填“无”），用 `node scripts/hourly_report.js save --summary ...` 记录。默认只读；按用户明确授权的值守恢复条件，在 `scheduler.running=false` 且目标存在、游戏在线、当前空闲或正在训练目标时运行 `node scripts/scheduler.js start` 恢复值守（会立即运行一轮 tick）；当前是其他技能/校准任务、未设目标或游戏离线时不抢占并汇报原因。发现其他异常时按 `melvor-troubleshoot` skill 排障；确认为系统设计问题后直接在本地 `main` 工作区修复并运行 `node tests/test_planner.js`，精确暂存后本地提交 Commit（不推送远端、不创建 MR）。除授权的值守恢复外，不改游戏内目标、运行态或脚本值守调度器。提示词副本与流程见 [references/dsh-scheduled-task.md](references/dsh-scheduled-task.md) 与 [references/hourly-report.md](references/hourly-report.md)。

## 目录结构

| 路径 | 说明 |
|---|---|
| `scripts/` | CLI 脚本、决策、补给推导、官方图标缓存/匹配、窗口操作与定时Agent汇报脚本；`scripts/game_data/` 为官网同步产物，不手改 |
| `scripts/scheduler.js` | 脚本值守进程（Node.js 原生）：每分钟驱动 tick，维护 PID/心跳/上次结果 |
| `scripts/tui.js`、`scripts/tui_*.mjs` | 只读 TUI 观察台入口、数据刷新、格式化和 OpenTUI 界面 |
| `data/` | `plans.json`（方案与阈值）、`ui_map.json`（playbook 步骤）、`skills.json`（技能元数据） |
| `references/` | 完整手册、TUI 说明、定时Agent汇报模板、方案编写、UI 校准、存档机制与汇报流程说明 |
| `tests/` | 离线决策回归、效率顾问回归与 TUI 数据/界面回归测试 |
| `.agents/skills/` | 仓库操作 skill（9 个 `melvor-*`）与外部 skill；`skills-lock.json` 记录外部锁定来源 |
| `.runtime/` | 运行时生成的状态、日志、截图、临时目标与定时Agent汇报记录（gitignore，不手改） |
| `references/report-template.md` | 定时Agent汇报模板：固定五字段（含必选“修复 Commit”段，没有修复提交时填“无”），被汇报流程、脚本与文档直接引用 |
| `references/dsh-scheduled-task.md` | 定时Agent汇报与异常自修复（DSH 原生分时调度；只按工作日/周末，不管法定节假日）的提示词、流程与用户调度偏好 |
| `.runtime/hourly_reports.jsonl` | 定时Agent汇报记录（运行时生成，随 `.runtime/` 被 gitignore；由 `hourly_report.js save` 追加） |
| `LICENSE`、`package.json`、`package-lock.json`、`.gitignore`、`.gitattributes` | 许可证、依赖与仓库配置（`npm ci` 安装 `koffi`、`sharp`、`@opentui/core`，`node_modules/` 不入库） |

本地工具目录 `.worktrees/` 与 `.acl-recovery/` 已加入 `.gitignore`：前者是临时 Git worktree，后者是文件权限修复的可回滚备份，确认无需回滚后再删除。

## 安全边界

- **只读游戏**：绝不写 `.sav`、改游戏文件、注入 DLL 或改内存；只向游戏窗口发送后台输入。最终动作校验基于存档；截图仅用于按官方图标定位候选物品格与失败排查。
- **目标完整**：主练技能、目标等级（`--to`）与达标后的保底任务（`--then`）缺一不可，不写入半截目标。
- **运行态不入库**：`.runtime/` 与定时Agent汇报记录均为本地运行时文件。
- **不依赖外部宿主**：代码与文档只使用相对仓库根的路径或运行时自定位。
- **坐标脆弱**：点击坐标基于 1920×1080 无边框窗口与 Melvor Idle 2 `v0.11.9-alpha.7`，分辨率、UI 或游戏版本变化后需重新校准。
- **推送需确认**：可本地提交，但所有 `git push` 必须由用户手动确认。定时Agent修复流程也只做本地 Commit 到 `main`，不推送任何分支、不创建 MR。

## 仓库 skills

| Skill | 职责 |
|---|---|
| [melvor-status](.agents/skills/melvor-status/SKILL.md) | 只读查询当前状态与进度 |
| [melvor-report](.agents/skills/melvor-report/SKILL.md) | 定时Agent汇报、异常排障、本地修复与 Commit |
| [melvor-goals](.agents/skills/melvor-goals/SKILL.md) | 设置/修改/清空脚本值守目标 |
| [melvor-scheduler](.agents/skills/melvor-scheduler/SKILL.md) | 启停/查看脚本值守 |
| [melvor-run](.agents/skills/melvor-run/SKILL.md) | 用户明确要求时真实执行单次 tick/playbook/截图 |
| [melvor-troubleshoot](.agents/skills/melvor-troubleshoot/SKILL.md) | 预演与异常排障、系统设计问题修复 |
| [melvor-playbook](.agents/skills/melvor-playbook/SKILL.md) | 方案/playbook/配置/代码维护与离线回归 |
| [melvor-game-data](.agents/skills/melvor-game-data/SKILL.md) | 官网游戏数据、配方与技能动作表同步 |
| [melvor-advisor](.agents/skills/melvor-advisor/SKILL.md) | 当前最优动作/怪物与下一个进阶阈值 |

## 文档导航

- [AGENTS.md](AGENTS.md)：开发与协作约束、常用命令、代码地图
- [references/manual.md](references/manual.md)：完整使用手册（判定流程、补给树、排障）
- [references/report-template.md](references/report-template.md)：定时Agent汇报模板
- [references/plan-authoring.md](references/plan-authoring.md)：方案与 playbook 配置
- [references/ui-playbook.md](references/ui-playbook.md)：坐标校准
- [references/melvor-notes.md](references/melvor-notes.md)：存档格式与游戏机制
- [references/hourly-report.md](references/hourly-report.md)：定时Agent汇报、异常排障与本地修复 Commit 流程
- [references/dsh-scheduled-task.md](references/dsh-scheduled-task.md)：定时Agent汇报与异常自修复提示词副本
