# Melvor Idle 2 Guard

Windows 下的 Melvor Idle 2 guard 工作区：只读解析本地存档，按官网游戏数据决定下一个动作，通过 `PostMessage` 后台操作游戏窗口；缺料时沿官网配方自动补齐，支持自然语言查询进度，以及设置“目标等级 + 保底任务”。

## 快速开始

- 仅支持 Windows；需要 Node.js LTS（≥20）。在仓库根执行 `npm ci` 安装依赖（`koffi`，见 `package.json` / `package-lock.json`）。无构建步骤。
- `sync_game_data.js` 使用 `curl`，失败时回退 Node `fetch`；所有脚本直接使用 PATH 上的 `node`。
- 以下命令均在仓库根执行：

```powershell
npm ci

node tests/test_planner.js            # 离线决策回归
node scripts/runner.js status         # 只读查看当前目标、动作与进度
node scripts/runner.js tick --dry-run # 只读预演一轮决策
node scripts/scheduler.js status      # 查看 Node.js 原生调度器
node scripts/scheduler.js start       # 启动每 60 秒自动 tick 的后台调度器
```

`tick`（不带 `--dry-run`）、`play`、`set-goals` 都会产生副作用，只在用户明确要求并确认“主练技能 + 目标等级 + 保底任务”后执行。完整规则见 [references/manual.md](references/manual.md) 与 [AGENTS.md](AGENTS.md)。

每次调用 `tick` 时会自动预检新异常日志：`pick_blue_cell` 抓图失败自动切换到无截图装弹流程，动作异常会记录并刷新状态，连续失败两次暂停而不是崩溃刷屏。未知异常只留证据等待人工排查。可用 `node scripts/runner.js repair` 手动执行同一预检（不点击游戏）。

## 当前运行方式

- **没有 Windows 计划任务**。guard tick 的常驻节拍由 **Node.js 原生调度器**负责：[scheduler.js](scripts/scheduler.js) 用内置 `setTimeout` 定时器每 60 秒启动一次 `runner.js tick --quiet`，串行执行、不重叠，PID/心跳/上次结果/下次运行时间写入 `state/scheduler.json`，子进程输出追加到 `state/tick.log`。不依赖 `schtasks`、CMD 或 VBS。
- 调度器命令：`node scripts/scheduler.js start`（后台启动，立即跑第一轮，之后每分钟）、`run`（前台运行，便于观察）、`stop`（停止后台）、`status`（查看 PID/心跳/上次与下次运行）。`start` 可重复执行，已在运行时不会重复启动。调度器是普通 Node.js 进程，不会自动开机自启；重启后需要再次执行 `start`。
- **DSH 原生每 30 分钟只读巡检汇报任务**独立保留：只运行 `hourly_report.js`（必要时只读 `runner.js status`），通过 `hourly_report.js save` 记录四字段摘要，不点击游戏、不执行 tick、不改目标或配置。提示词与流程副本见 [references/dsh-scheduled-task.md](references/dsh-scheduled-task.md)。

## 目录结构

| 路径 | 说明 |
|---|---|
| `scripts/` | CLI、决策、补给推导、窗口操作与巡检汇报脚本；`scripts/game_data/` 为官网同步产物，不手改 |
| `scripts/scheduler.js` | Node.js 原生调度器：每分钟驱动 tick，维护 PID/心跳/上次结果 |
| `data/` | `plans.json`（方案与阈值）、`ui_map.json`（playbook 步骤）、`skills.json`（技能元数据） |
| `references/` | 完整手册、巡检模板、方案编写、UI 校准、存档机制与巡检流程说明 |
| `tests/` | 离线决策回归测试 |
| `.agents/skills/` | 仓库专用操作 skills（见下方列表）与外部 skill；`skills-lock.json` 记录外部锁定来源 |
| `state/` | 运行时生成的状态、日志、截图、临时目标与巡检记录（gitignore，不手改） |
| `references/report-template.md` | 进度巡检汇报的固定四段模板，被定时任务、脚本与文档直接引用 |
| `references/dsh-scheduled-task.md` | DSH 每 30 分钟定时巡检任务的提示词与摘要流程（Node.js） |
| `state/hourly_reports.jsonl` | 进度巡检记录（运行时生成，随 `state/` 被 gitignore；由 `hourly_report.js` 自动追加） |
| `LICENSE`、`package.json`、`package-lock.json`、`.gitignore`、`.gitattributes` | 许可证、依赖与仓库配置（`npm ci` 安装 `koffi`，`node_modules/` 不入库） |

本地工具目录 `.worktrees/` 与 `.acl-recovery/` 已加入 `.gitignore`：前者是临时 Git worktree，后者是文件权限修复的可回滚备份，确认无需回滚后再删除。

## 安全边界

- **只读游戏**：绝不写 `.sav`、改游戏文件、注入 DLL 或改内存；只向游戏窗口发送后台输入，判定基于存档而非截图。
- **目标完整**：主练技能、目标等级（`--to`）与达标后的保底任务（`--then`）缺一不可，不写入半截目标。
- **运行态不入库**：`state/` 与巡检记录均为本地运行时文件。
- **不依赖外部宿主**：代码与文档只使用相对仓库根的路径或运行时自定位。
- **坐标脆弱**：点击坐标基于 1920×1080 无边框窗口与 Melvor Idle 2 `v0.11.9-alpha.7`，分辨率、UI 或游戏版本变化后需重新校准。
- **推送需确认**：可本地提交，但所有 `git push` 必须由用户手动确认。

## 仓库 skills

| Skill | 职责 |
|---|---|
| [melvor-status](.agents/skills/melvor-status/SKILL.md) | 只读查询当前状态与进度（不保存汇报） |
| [melvor-report](.agents/skills/melvor-report/SKILL.md) | 巡检并按四字段模板保存汇报 |
| [melvor-goals](.agents/skills/melvor-goals/SKILL.md) | 设置/修改/清空 guard 目标（不启停调度器） |
| [melvor-scheduler](.agents/skills/melvor-scheduler/SKILL.md) | 启停/查看 Node.js 原生调度器 |
| [melvor-run](.agents/skills/melvor-run/SKILL.md) | 用户明确要求时执行单轮真实 tick/playbook/截图 |
| [melvor-troubleshoot](.agents/skills/melvor-troubleshoot/SKILL.md) | 只读预演与异常排障 |
| [melvor-playbook](.agents/skills/melvor-playbook/SKILL.md) | 方案/playbook/配置/代码维护与离线回归 |
| [melvor-game-data](.agents/skills/melvor-game-data/SKILL.md) | 官网游戏数据、配方与技能动作表同步 |
| [melvor-advisor](.agents/skills/melvor-advisor/SKILL.md) | 给定目标计算当前最优动作/怪物与唯一的下一个进阶阈值 |

分工边界：status 只做实时状态问答；report 只做巡检并保存汇报；troubleshoot 只做只读排障与预演；goals 只管理目标生命周期（设置/修改/清空）；scheduler 只管理 Node.js 调度器进程；run 只在用户明确要求时做单次真实执行；playbook 只维护方案/playbook/配置/代码并跑离线回归；game-data 只同步官网数据与动作表；advisor 只计算给定目标的效率与下一个进阶阈值。跨领域需求转交对应 skill，不在多个 skill 重复实现。

## 文档导航

- [AGENTS.md](AGENTS.md)：开发与协作约束、常用命令、代码地图
- [references/manual.md](references/manual.md)：完整使用手册（判定流程、补给树、排障）
- [references/report-template.md](references/report-template.md)：进度巡检汇报模板
- [references/plan-authoring.md](references/plan-authoring.md)：方案与 playbook 配置
- [references/ui-playbook.md](references/ui-playbook.md)：坐标校准
- [references/melvor-notes.md](references/melvor-notes.md)：存档格式与游戏机制
- [references/hourly-report.md](references/hourly-report.md)：定时巡检与汇报
- [references/dsh-scheduled-task.md](references/dsh-scheduled-task.md)：DSH 定时巡检提示词与摘要流程
