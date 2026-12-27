# AGENTS.md

本仓库是 Melvor Idle 2（Windows）的脚本值守工作区。**脚本值守**（内部代码仍称 guard 模式）是一套目标驱动的游戏自动操作流程：只读解析本地存档，按官网游戏数据决定下一个动作，通过 `PostMessage` 操作游戏窗口，缺料时沿官网配方自动补齐；同时支持按自然语言查询进度，以及设置或修改目标。**没有 Windows 计划任务**；脚本值守由 `scripts/scheduler.js` 使用 Node.js 内置定时器每 60 秒驱动一次。另有 DSH 原生的 **定时Agent汇报**，每 30 分钟检查并保存汇报；发现异常时用排障 skill 检查，确认为系统设计问题后在独立 worktree 修复并向 `main` 提交待人工评审的 MR（不自动合并）。完整使用手册见 [references/manual.md](references/manual.md)；数据结构、坐标校准与机制笔记见 [references/](references/)。

## 速览

- 仓库根目录即工作区（`main` 分支，远端 `origin`）；所有路径相对仓库根或运行时自定位。
- 仅支持 Windows。运行时为 Node.js LTS（≥20）；依赖 `koffi`、`sharp` 见 `package.json` / `package-lock.json`，首次使用在仓库根执行 `npm ci`（安装 `node_modules/`，不入库）。`recommend_monster.js` 用当前 Node 运行 `choose_monster.mjs`；`sync_game_data.js` 和官方图标下载用 `curl`；图标下载失败时复用上次有效缓存。无构建步骤。
- 脚本值守主循环：`core.readState()` → `planner.decide()`（`data/plans.json`、`data/ui_map.json`）→ `winio.runSteps()` → 等下一次自动存档校验结果 → 写 `.runtime/`；常驻运行由 `node scripts/scheduler.js start` 启动，Node.js `setTimeout` 每 60 秒串行启动一次 `runner.js tick --quiet`，每个 tick 最多 3 个动作。**定时Agent汇报**每 30 分钟检查并保存汇报，不操作游戏；异常时按 [references/hourly-report.md](references/hourly-report.md) 排障、在独立 worktree 修复并向 `main` 提交待人工评审的 MR（不自动合并）。

## 硬约束

- **自包含**：运行和开发不依赖其他 agent 宿主或其功能，不写死外部绝对路径；缺少的依赖文件必须放进本仓库。文档、代码、生成脚本与状态只用相对仓库根的路径或运行时自定位（`__dirname`/`%~dp0`），不得硬编码盘符或用户目录。
- **只读游戏**：绝不写 `.sav`、改游戏文件、注入 DLL 或改内存；只解析存档并向游戏窗口 `PostMessage`。最终动作校验基于存档；截图用于按官方道具图标定位候选物品格、坐标校准和失败排查。
- **目标必须完整**：用户要求练级、启动或修改 guard 模式时，必须先确认三件事：主练技能、目标等级（`--to`，且高于当前等级）、达标后的保底任务（`--then`，至少一个）。缺任一项时 `set-goals` 会拒绝写入；不要替用户臆造目标或保底，先问清楚。保底链可用 `skill:<Skill>:<level>` 继续练另一个技能，但最后一环必须是 `playbook:<name>` 或 `supply:<Skill>:<rule>`；不能把“再练一个技能”当作最终保底。
- **保底执行**：达到目标等级后由 `planner.resolveGoal()` 自动进入保底阶段，并先用该技能的 `train.stop_playbook` 停掉仍在进行的旧训练。`playbook` 保底持续执行该任务；`supply` 保底沿现有补料链维持该规则（达标时 `maintenance_ok` 待命）。旧目标（`goals.json` 中没有 `target_level`/`fallback`）仍按原逻辑无限训练，保持兼容；新 `set-goals` 必须带等级与保底。
- **进度查询**：先用 `node scripts/runner.js status`（`--json` 给机器）读取当前动作、当前阶段、目标等级与 XP 进度、已完成阶段、技能总等级进度（`save_progress`，仅官方六项完成度的 Skills 项，不等于六项总完成度）、判定与补给水位，再回答用户“现在在干嘛 / 进度多少”，不要靠猜。
- **数据驱动**：不写死怪物表/等级阈值；Ranged 训练必须用 `ranged`。`plans.json` 禁止手写 `needs` 或食物 `raw`，补料依赖由 `recipe_data.deriveSupplyNeeds()` 从官网 `scripts/game_data/recipes.json` 自动推导（商店商品表不是配方）。所有补给规则都应有 playbook，方案已配置时应全自动，`blocked` 仅作异常兜底。
- **消耗品贪心、非消耗不动**：消耗品（当前已校准 Ranged 的弹药槽）由官网模拟器在“当前已拥有且等级达标”的候选中按目标技能 XP/h 贪心选择；库存为 0 或等级不够的候选被排除，平局取更低消耗。银行有更优候选时，即使箭袋高于 `ammo.min` 也先 `ranged --stop` 再切换；箭袋低于 `ammo.min` 且当前候选无法续装时选下一个可装候选。装弹必须通过官方图标模板匹配选中精确物品格，并由存档校验 `Equipment.Ammo == expect_item`、数量增加、其他装备槽不变。武器、工具、护甲等非消耗装备绝不自动切换。`equip_item`/`equip_playbook` 只是无动态推荐时的安全回退；不能把不同箭种混入同一个补给统计里冒充目标物品。
- **运行态不手改**：`.runtime/` 为运行时生成物（校准用 `.runtime/ui_map.json` 除外），已 gitignore；`.runtime/scheduler.json` 记录脚本值守的 PID、心跳、上次结果与下次运行时间。
- **坐标脆弱**：所有点击坐标基于 1920×1080 无边框窗口与 Melvor Idle 2 `v0.11.9-alpha.7`；分辨率/UI/版本变化需重新校准（见 `references/ui-playbook.md`）。
- **动作校验**：点击后 0.8 秒内写入的存档可能仍是旧状态，必须等下一次自动存档再判定，不能“首帧即失败”。
- 改决策/规则/playbook/脚本后先跑 `node tests/test_planner.js`；校准截图不入库。

## 常用命令（仓库根）

| 目的 | 命令 |
|---|---|
| 离线决策回归（必跑） | `node tests/test_planner.js` |
| 只读判定预演 | `node scripts/runner.js tick --dry-run` |
| 自动修复预检（不点击游戏） | `node scripts/runner.js repair` |
| 启动 / 查看 / 停止脚本值守 | `node scripts/scheduler.js start` / `status` / `stop` |
| 查看进度/当前动作（机器可读加 `--json`） | `node scripts/runner.js status` |
| 单个 playbook 预演 | `node scripts/runner.js play <name> --dry-run` |
| 同步官网游戏数据（`--force` 强制） | `node scripts/sync_game_data.js` |
| 官网数据选怪评估 | `node scripts/recommend_monster.js Ranged -v` |
| 某技能当前最有效率 + 下一个进阶阈值（只读） | `node scripts/advisor.mjs <Skill> --json` |
| 设置目标（技能 + 目标等级 + 保底任务） | `node scripts/runner.js set-goals <Skill> --to <level> --then <fallback> [--interrupt]` |

`--then` 格式（可重复，按顺序组成保底链）：`playbook:<name>`（持续执行该任务）、`supply:<Skill>:<rule>`（维持某条补料规则）、`skill:<Skill>:<level>`（再练一个技能，后面必须继续跟 `--then`）。最后一环必须是 `playbook` 或 `supply`。示例：

```
node scripts/runner.js set-goals Ranged --to 60 --then playbook:cutting:NormalLog
node scripts/runner.js set-goals Ranged --to 60 --then supply:Ranged:arrows
node scripts/runner.js set-goals Ranged --to 60 --then skill:Fletching:40 --then playbook:ranged:Feathers
```

副作用：`tick`/`play` 不带 `--dry-run` 会实际点击游戏；`set-goals` 覆盖目标并清失败计数；`scheduler.js start` 会启动常驻 Node.js 进程并立即执行第一轮 tick，之后每 60 秒自动执行。这些只在用户明确要求且目标确认后执行；只读排查用 `--dry-run`/`status`/`scheduler.js status`。所有调度都是 Node.js 进程内定时器，不使用也不创建 Windows 计划任务。

## 代码地图

| 文件 | 职责 |
|---|---|
| `scripts/scheduler.js` | 脚本值守进程（Node.js 原生每分钟定时，PID/心跳/子进程管理） |
| `scripts/runner.js` | CLI、单轮 tick 循环与校验、失败计数、状态/摘要 |
| `scripts/self_repair.js` | 按需 tick 的日志预检、官方图标装弹方案恢复（禁止固定首格盲选和旧蓝格启发式） |
| `scripts/planner.js`、`scripts/recipe_data.js` | 决策与递归补料；从官网配方推导依赖 |
| `scripts/skill_playbook_driver.js` | 技能级 playbook 解析：按 intent/item + 官网 `skill_actions.json` + 存档等级解析为具体动作、停止或装弹模板 |
| `scripts/core.js`、`scripts/winio.js` | 只读存档解析；窗口截图、后台输入与图标选格 |
| `scripts/item_icons.js` | 官方道具图标下载、构建号/有效期缓存、多尺度 RGBA 模板匹配 |
| `scripts/game_data_driver.js`、`recommend_monster.js`、`choose_monster.mjs` | 官网数据评估怪物与消耗品候选；动态生成选怪/装弹 playbook |
| `scripts/sync_game_data.js` | 同步官网游戏数据/配方/技能计算器动作表（`skill_actions.json`）；`scripts/game_data/` 为生成文件，不手改 |
| `scripts/advisor.mjs` | 只读计算某技能当前最优动作/怪物与唯一的下一个进阶阈值（战斗走官方模拟器，其余走官网技能动作表） |
| `data/plans.json`、`data/ui_map.json`、`data/skills.json` | 方案/阈值、playbook 步骤、技能元数据 |
| `tests/test_planner.js` | 离线决策回归 |
| `references/` | 完整手册、定时Agent汇报模板、配置说明、坐标校准与存档/机制笔记 |

## 修改指引

- 决策改 `scripts/planner.js`，同步在 `tests/test_planner.js` 加断言。
- 补给规则/阈值改 `data/plans.json`：禁止 `needs`/`raw`，配套 playbook 必须在 `data/ui_map.json`；详见 `references/plan-authoring.md`。
- UI/playbook 改 `data/ui_map.json`（`playbooks` 只保留技能级条目；具体动作/停止/装弹模板放在该技能条目的 `actions`/`stop`/`equip` 内）；本地校准可用 `.runtime/ui_map.json` 覆盖；坐标流程见 `references/ui-playbook.md`。
- 新技能在 `plans.json` 添加 `skills.<Name>`（`train` + `supplies`）；不能自动化的标 `manual: true` 并写 `hint`。
- 官网数据用 `node scripts/sync_game_data.js` 更新，不手写怪物/配方/经验表。
- 摘要/状态在 `scripts/runner.js` 的 `buildSummary`/`appendHistory`/`refreshDecisionView` 维护：`.runtime/summary.md` 每轮覆盖，`.runtime/history.md` 追加并保留最近 500 行。
- Git：可自由 `git commit`；消息为 `<type>: <简短描述>`（`type` 仅 `feat|hotfix|doc`，整条 ≤30 字）。按语义拆分提交，精确暂存（不要无差别 `git add -A`），不混入无关改动。**所有远端推送（`git push` 等）必须由用户手动确认后执行。** 例外：定时Agent修复流程已获用户预先授权，只可推送 `fix/*` 修复分支并创建面向 `main` 的 MR（见 [references/hourly-report.md](references/hourly-report.md)）；MR 仅提交待人工评审，不得直接推送 `main`、force push、自动合并或启用 auto-merge。`melvor-troubleshoot` 直接修复时只做本地 commit，不执行 push。

## 仓库 skills（独立操作入口，自动加载）

| Skill | 职责 |
|---|---|
| [melvor-status](.agents/skills/melvor-status/SKILL.md) | 只读查询当前状态与进度（不保存汇报） |
| [melvor-report](.agents/skills/melvor-report/SKILL.md) | 定时Agent汇报、异常排障、独立 worktree 修复与 MR |
| [melvor-goals](.agents/skills/melvor-goals/SKILL.md) | 设置/修改/清空脚本值守目标（不启停脚本值守） |
| [melvor-scheduler](.agents/skills/melvor-scheduler/SKILL.md) | 启停/查看脚本值守 |
| [melvor-run](.agents/skills/melvor-run/SKILL.md) | 用户明确要求时执行单轮真实 tick/playbook/截图 |
| [melvor-troubleshoot](.agents/skills/melvor-troubleshoot/SKILL.md) | 预演与异常排障；确认系统设计问题后直接修复并本地 commit（不提 MR、不 push） |
| [melvor-playbook](.agents/skills/melvor-playbook/SKILL.md) | 方案/playbook/配置/代码维护与离线回归 |
| [melvor-game-data](.agents/skills/melvor-game-data/SKILL.md) | 官网游戏数据、配方与技能动作表同步 |
| [melvor-advisor](.agents/skills/melvor-advisor/SKILL.md) | 给定目标计算当前最优动作/怪物与唯一的下一个进阶阈值 |

分工边界：status 只做实时状态问答；report 负责定时Agent汇报、排障、独立 worktree 修复与 MR；troubleshoot 负责只读排障与预演，确认系统设计问题后直接修复并本地 commit（不提 MR、不 push）；goals 只管理目标生命周期（设置/修改/清空）；scheduler 只管理脚本值守进程；run 只在用户明确要求时做单次真实执行；playbook 只维护方案/playbook/配置/代码并跑离线回归；game-data 只同步官网数据与动作表；advisor 只计算给定目标的效率与下一个进阶阈值。跨领域需求转交对应 skill，不在多个 skill 重复实现。

## 相关文档

- [references/manual.md](references/manual.md)：完整使用手册（流程、判定、补给树、排障）
- [references/plan-authoring.md](references/plan-authoring.md)：配置 schema 与配方
- [references/ui-playbook.md](references/ui-playbook.md)：坐标与校准
- [references/melvor-notes.md](references/melvor-notes.md)：存档格式与游戏机制
- [references/hourly-report.md](references/hourly-report.md)：定时Agent汇报、异常排障、worktree 修复与 MR 流程（DSH 原生每 30 分钟）
- [references/dsh-scheduled-task.md](references/dsh-scheduled-task.md)：定时Agent汇报与异常自修复提示词副本
