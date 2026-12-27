# AGENTS.md

本仓库是 Melvor Idle 2（Windows）的 guard 模式工作区。**guard 模式**指由 Windows 计划任务每 5 分钟触发的定时自动运行：只读解析本地存档，按官网游戏数据决定下一个动作，通过 `PostMessage` 操作游戏窗口，缺料时沿官网配方自动补齐；同时支持按自然语言查询进度，以及启动或修改 guard 模式目标。完整使用手册见 [references/manual.md](references/manual.md)；数据结构、坐标校准与机制笔记见 [references/](references/)。

## 速览

- 仓库根目录即工作区（`main` 分支，远端 `origin`）；所有路径相对仓库根或运行时自定位。
- 仅支持 Windows。Python 3 依赖见 `requirements.txt`；`recommend_monster.py` 调用 PATH 上的 `node` 运行 `choose_monster.mjs`；`sync_game_data.py` 用 `curl`，失败回退 `urllib`。无构建步骤。可选在仓库根建 `.venv` 并安装 `requirements.txt`，调度脚本会优先使用它。
- guard 模式主循环：`core.read_state()` → `planner.decide()`（`data/plans.json`、`data/ui_map.json`）→ `winio.run_steps()` → 等下一次自动存档校验结果 → 写 `state/`；Windows 计划任务每 5 分钟跑一次 `runner.py tick --quiet`，每个 tick 最多 3 个动作。

## 硬约束

- **自包含**：运行和开发不依赖其他 agent 宿主或其功能，不写死外部绝对路径；缺少的依赖文件必须放进本仓库。文档、代码、生成脚本与状态只用相对仓库根的路径或运行时自定位（`__file__`/`%~dp0`），不得硬编码盘符或用户目录。
- **只读游戏**：绝不写 `.sav`、改游戏文件、注入 DLL 或改内存；只解析存档并向游戏窗口 `PostMessage`。判定基于存档而非截图，截图只用于坐标校准和失败排查。
- **目标必须完整**：用户要求练级、启动或修改 guard 模式时，必须先确认三件事：主练技能、目标等级（`--to`，且高于当前等级）、达标后的保底任务（`--then`，至少一个）。缺任一项时 `set-goals` 会拒绝写入；不要替用户臆造目标或保底，先问清楚。保底链可用 `skill:<Skill>:<level>` 继续练另一个技能，但最后一环必须是 `playbook:<name>` 或 `supply:<Skill>:<rule>`；不能把“再练一个技能”当作最终保底。
- **保底执行**：达到目标等级后由 `planner.resolve_goal()` 自动进入保底阶段，并先用该技能的 `train.stop_playbook` 停掉仍在进行的旧训练。`playbook` 保底持续执行该任务；`supply` 保底沿现有补料链维持该规则（达标时 `maintenance_ok` 待命）。旧目标（`goals.json` 中没有 `target_level`/`fallback`）仍按原逻辑无限训练，保持兼容；新 `set-goals` 必须带等级与保底。
- **进度查询**：先用 `python scripts/runner.py status`（`--json` 给机器）读取当前动作、当前阶段、目标等级与 XP 进度、已完成阶段、技能总等级进度（`save_progress`，仅官方六项完成度的 Skills 项，不等于六项总完成度）、判定与补给水位，再回答用户“现在在干嘛 / 进度多少”，不要靠猜。
- **数据驱动**：不写死怪物表/等级阈值；Ranged 训练必须用 `train_Ranged_auto`。`plans.json` 禁止手写 `needs` 或食物 `raw`，补料依赖由 `recipe_data.derive_supply_needs()` 从官网 `scripts/game_data/recipes.json` 自动推导（商店商品表不是配方）。所有补给规则都应有 playbook，方案已配置时应全自动，`blocked` 仅作异常兜底。
- **Ranged 弹药守卫**：箭袋低于 `ammo.min`（200）时，战斗中先 `flee_combat`；空闲时有铜箭就 `equip_ammo`，否则沿官网配方派生的依赖链生产；箭袋统计只含 `CopperArrows`+箭袋，不混入其他箭。
- **运行态不手改**：`state/` 与生成的 `scripts/run_tick.cmd`、`scripts/run_tick_hidden.vbs` 均为运行时生成物（校准用 `state/ui_map.json` 除外），已 gitignore。
- **坐标脆弱**：所有点击坐标基于 1920×1080 无边框窗口与 Melvor Idle 2 `v0.11.9-alpha.7`；分辨率/UI/版本变化需重新校准（见 `references/ui-playbook.md`）。
- **动作校验**：点击后 0.8 秒内写入的存档可能仍是旧状态，必须等下一次自动存档再判定，不能“首帧即失败”。
- 改决策/规则/playbook/脚本后先跑 `python tests/test_planner.py`；校准截图不入库。

## 常用命令（仓库根）

| 目的 | 命令 |
|---|---|
| 离线决策回归（必跑） | `python tests/test_planner.py` |
| 只读判定预演 | `python scripts/runner.py tick --dry-run` |
| 查看进度/当前动作（机器可读加 `--json`） | `python scripts/runner.py status` |
| 单个 playbook 预演 | `python scripts/runner.py play <name> --dry-run` |
| 同步官网游戏数据（`--force` 强制） | `python scripts/sync_game_data.py` |
| 官网数据选怪评估 | `python scripts/recommend_monster.py Ranged -v` |
| 设置目标（技能 + 目标等级 + 保底任务） | `python scripts/runner.py set-goals <Skill> --to <level> --then <fallback> [--interrupt]` |
| 安装/删除计划任务 | `python scripts/runner.py install-scheduler` / `uninstall-scheduler` |

`--then` 格式（可重复，按顺序组成保底链）：`playbook:<name>`（持续执行该任务）、`supply:<Skill>:<rule>`（维持某条补料规则）、`skill:<Skill>:<level>`（再练一个技能，后面必须继续跟 `--then`）。最后一环必须是 `playbook` 或 `supply`。示例：

```
python scripts/runner.py set-goals Ranged --to 60 --then playbook:cut_NormalLog
python scripts/runner.py set-goals Ranged --to 60 --then supply:Ranged:arrows
python scripts/runner.py set-goals Ranged --to 60 --then skill:Fletching:40 --then playbook:hunt_Feathers
```

副作用：`tick`/`play` 不带 `--dry-run` 会实际点击游戏；`set-goals` 覆盖目标并清失败计数；`install-scheduler` 创建/覆盖 Windows 计划任务并生成 `scripts/run_tick.cmd`、`scripts/run_tick_hidden.vbs`。这些只在用户明确要求且目标确认后执行；只读排查用 `--dry-run`/`status`。

## 代码地图

| 文件 | 职责 |
|---|---|
| `scripts/runner.py` | CLI、tick 循环与校验、失败计数、状态/摘要、计划任务管理 |
| `scripts/planner.py`、`scripts/recipe_data.py` | 决策与递归补料；从官网配方推导依赖 |
| `scripts/core.py`、`scripts/winio.py` | 只读存档解析；窗口截图与后台输入 |
| `scripts/game_data_driver.py`、`recommend_monster.py`、`choose_monster.mjs` | Ranged 动态选怪与 playbook 生成 |
| `scripts/sync_game_data.py` | 同步官网游戏数据/配方；`scripts/game_data/` 为生成文件，不手改 |
| `data/plans.json`、`data/ui_map.json`、`data/skills.json` | 方案/阈值、playbook 步骤、技能元数据 |
| `tests/test_planner.py` | 离线决策回归 |
| `references/` | 完整手册、巡检模板、配置说明、坐标校准与存档/机制笔记 |

## 修改指引

- 决策改 `scripts/planner.py`，同步在 `tests/test_planner.py` 加断言。
- 补给规则/阈值改 `data/plans.json`：禁止 `needs`/`raw`，配套 playbook 必须在 `data/ui_map.json`；详见 `references/plan-authoring.md`。
- UI/playbook 改 `data/ui_map.json`；本地校准可用 `state/ui_map.json` 覆盖；坐标流程见 `references/ui-playbook.md`。
- 新技能在 `plans.json` 添加 `skills.<Name>`（`train` + `supplies`）；不能自动化的标 `manual: true` 并写 `hint`。
- 官网数据用 `python scripts/sync_game_data.py` 更新，不手写怪物/配方/经验表。
- 摘要/状态在 `scripts/runner.py` 的 `build_summary`/`append_history`/`refresh_decision_view` 维护：`state/summary.md` 每轮覆盖，`state/history.md` 追加并保留最近 500 行。
- Git：可自由 `git commit`；消息为 `<type>: <简短描述>`（`type` 仅 `feat|hotfix|doc`，整条 ≤30 字）。按语义拆分提交，精确暂存（不要无差别 `git add -A`），不混入无关改动。**所有远端推送（`git push` 等）必须由用户手动确认后执行。**

## 仓库 skills（独立操作入口，自动加载）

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

## 相关文档

- [references/manual.md](references/manual.md)：完整使用手册（流程、判定、补给树、排障）
- [references/plan-authoring.md](references/plan-authoring.md)：配置 schema 与配方
- [references/ui-playbook.md](references/ui-playbook.md)：坐标与校准
- [references/melvor-notes.md](references/melvor-notes.md)：存档格式与游戏机制
- [references/hourly-report.md](references/hourly-report.md)：DSH 每 30 分钟巡检与汇报记录
