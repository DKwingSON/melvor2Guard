# Melvor Idle 2 Guard

Windows 下的 Melvor Idle 2 guard 工作区：只读解析本地存档，按官网游戏数据决定下一个动作，通过 `PostMessage` 后台操作游戏窗口；缺料时沿官网配方自动补齐，支持自然语言查询进度，以及设置“目标等级 + 保底任务”。

## 快速开始

- 仅支持 Windows；需要 Python 3，可选在仓库根创建 `.venv` 并安装 `requirements.txt`。
- `recommend_monster.py` 需要 PATH 上有 `node`；`sync_game_data.py` 使用 `curl`，失败时回退 `urllib`。无构建步骤。
- 以下命令均在仓库根执行：

```powershell
pip install -r requirements.txt

python tests/test_planner.py            # 离线决策回归
python scripts/runner.py status         # 只读查看当前目标、动作与进度
python scripts/runner.py tick --dry-run # 只读预演一轮决策
```

`tick`（不带 `--dry-run`）、`install-scheduler`、`set-goals` 都会产生副作用，只在用户明确要求并确认“主练技能 + 目标等级 + 保底任务”后执行。完整规则见 [references/manual.md](references/manual.md) 与 [AGENTS.md](AGENTS.md)。

## 目录结构

| 路径 | 说明 |
|---|---|
| `scripts/` | CLI、决策、补给推导、窗口操作与巡检汇报脚本；`scripts/game_data/` 为官网同步产物，不手改 |
| `data/` | `plans.json`（方案与阈值）、`ui_map.json`（playbook 步骤）、`skills.json`（技能元数据） |
| `references/` | 完整手册、巡检模板、方案编写、UI 校准、存档机制与巡检流程说明 |
| `tests/` | 离线决策回归测试 |
| `.agents/skills/` | 仓库专用操作 skills（见下方列表）与外部 skill；`skills-lock.json` 记录外部锁定来源 |
| `state/` | 运行时生成的状态、日志、截图、临时目标与巡检记录（gitignore，不手改） |
| `references/report-template.md` | 进度巡检汇报的固定四段模板，被定时任务、脚本与文档直接引用 |
| `state/hourly_reports.jsonl` | 进度巡检记录（运行时生成，随 `state/` 被 gitignore；由 `hourly_report.py` 自动追加） |
| `scripts/run_tick.cmd`、`scripts/run_tick_hidden.vbs` | 计划任务启动器（gitignore，由 `install-scheduler` 生成） |
| `LICENSE`、`requirements.txt`、`.gitignore`、`.gitattributes` | 许可证、依赖与仓库配置 |

本地工具目录 `.worktrees/` 与 `.acl-recovery/` 已加入 `.gitignore`：前者是临时 Git worktree，后者是文件权限修复的可回滚备份，确认无需回滚后再删除。

## 安全边界

- **只读游戏**：绝不写 `.sav`、改游戏文件、注入 DLL 或改内存；只向游戏窗口发送后台输入，判定基于存档而非截图。
- **目标完整**：主练技能、目标等级（`--to`）与达标后的保底任务（`--then`）缺一不可，不写入半截目标。
- **运行态不入库**：`state/`、生成的启动器与巡检记录均为本地运行时文件。
- **不依赖外部宿主**：代码与文档只使用相对仓库根的路径或运行时自定位。
- **坐标脆弱**：点击坐标基于 1920×1080 无边框窗口与 Melvor Idle 2 `v0.11.9-alpha.7`，分辨率、UI 或游戏版本变化后需重新校准。
- **推送需确认**：可本地提交，但所有 `git push` 必须由用户手动确认。

## 仓库 skills

| Skill | 职责 |
|---|---|
| [melvor-status](.agents/skills/melvor-status/SKILL.md) | 只读查询进度与状态 |
| [melvor-report](.agents/skills/melvor-report/SKILL.md) | 定时巡检并保存汇报 |
| [melvor-goals](.agents/skills/melvor-goals/SKILL.md) | 设置/修改完整目标 |
| [melvor-scheduler](.agents/skills/melvor-scheduler/SKILL.md) | 启停计划任务、清理目标 |
| [melvor-run](.agents/skills/melvor-run/SKILL.md) | 用户明确要求时真实执行 tick/playbook/截图 |
| [melvor-troubleshoot](.agents/skills/melvor-troubleshoot/SKILL.md) | 只读预演与排障 |
| [melvor-playbook](.agents/skills/melvor-playbook/SKILL.md) | 方案/playbook/UI 校准与回归 |
| [melvor-game-data](.agents/skills/melvor-game-data/SKILL.md) | 官网数据同步与 Ranged 选怪评估 |

## 文档导航

- [AGENTS.md](AGENTS.md)：开发与协作约束、常用命令、代码地图
- [references/manual.md](references/manual.md)：完整使用手册（判定流程、补给树、排障）
- [references/report-template.md](references/report-template.md)：进度巡检汇报模板
- [references/plan-authoring.md](references/plan-authoring.md)：方案与 playbook 配置
- [references/ui-playbook.md](references/ui-playbook.md)：坐标校准
- [references/melvor-notes.md](references/melvor-notes.md)：存档格式与游戏机制
- [references/hourly-report.md](references/hourly-report.md)：定时巡检与汇报
