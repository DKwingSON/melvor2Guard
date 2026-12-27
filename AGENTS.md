# AGENTS.md

本仓库是 Melvor Idle 2（Windows）的脚本值守工作区。**脚本值守**（内部代码仍称 guard 模式）是一套目标驱动的游戏自动操作流程：只读解析本地存档，按官网游戏数据决定下一个动作，通过 `PostMessage` 操作游戏窗口，缺料时沿官网配方自动补齐；同时支持按自然语言查询进度，以及设置或修改目标。**没有 Windows 计划任务**；脚本值守由 `scripts/scheduler.js` 使用 Node.js 内置定时器每 60 秒驱动一次。另有 DSH 原生的 **定时Agent汇报**，每 30 分钟检查并保存汇报；按用户明确授权，在值守被异常停止且目标存在、游戏在线、当前空闲或正在训练目标时自动调用 `melvor_scheduler_control(action="start")` 恢复值守（会立即运行一轮 tick），其余时间只读。发现其他异常时按 MCP guide 的排障流程检查，确认为系统设计问题后直接在本地 `main` 工作区修复并提交 Commit（不推送远端、不创建 MR）。完整使用手册见 [references/manual.md](references/manual.md)；数据结构、坐标校准与机制笔记见 [references/](references/)。

**Agent 操作入口**：所有 Melvor 操作只通过 MCP 工具（裸名 `melvor_*`，DSH 中显示为 `mcp__melvor__melvor_*`）。流程或领域概念不确定时先调用 `melvor_guide`。仓库里的 CLI 仍保留，但只作内部实现与人工应急，不是 Agent 接口。

MCP 服务启动时执行确定性前置校验（Windows、Node ≥ 20、交互会话、窗口站 `WinSta0`、当前用户 Melvor 存档可读；发现游戏窗口时要求其与服务同 Windows 会话，无窗口时若发现 Melvor 进程运行在其他会话也拒绝启动），不满足直接拒绝启动；实现见 `scripts/mcp/preflight.js`。

## 速览

- 仓库根目录即工作区（`main` 分支，远端 `origin`）；所有路径相对仓库根或运行时自定位。
- 仅支持 Windows。运行时为 Node.js LTS（≥20）；依赖 `koffi`、`sharp` 见 `package.json` / `package-lock.json`，首次使用在仓库根执行 `npm ci`（安装 `node_modules/`，不入库）。`recommend_monster.js` 用当前 Node 运行 `choose_monster.mjs`；`sync_game_data.js` 和官方图标下载用 `curl`；图标下载失败时复用上次有效缓存。无构建步骤。
- 脚本值守主循环：`core.readState()` → `planner.decide()`（`data/plans.json`、`data/ui_map.json`）→ `winio.runSteps()` → 等下一次自动存档校验结果 → 写 `.runtime/`；常驻运行由脚本值守进程提供（Agent 用 `melvor_scheduler_control` 启停），Node.js `setTimeout` 每 60 秒串行启动一次 `runner.js tick --quiet`，每个 tick 最多 3 个动作。**定时Agent汇报**每 30 分钟检查并保存汇报，除按授权条件恢复被停止的值守外不执行真实游戏操作；异常时按 MCP guide 排障、直接在本地 `main` 工作区修复并提交 Commit（不推送远端、不创建 MR）。

## 硬约束

- **自包含**：运行和开发不依赖其他 agent 宿主或其功能，不写死外部绝对路径；缺少的依赖文件必须放进本仓库。文档、代码、生成脚本与状态只用相对仓库根的路径或运行时自定位（`__dirname`/`%~dp0`），不得硬编码盘符或用户目录。
- **只读游戏**：绝不写 `.sav`、改游戏文件、注入 DLL 或改内存；只解析存档并向游戏窗口 `PostMessage`。最终动作校验基于存档；截图用于按官方道具图标定位候选物品格、坐标校准和失败排查。
- **目标必须完整**：用户要求练级、启动或修改 guard 模式时，必须先确认三件事：主练技能、目标等级（`target_level`，且高于当前等级）、达标后的保底任务（`fallback`，至少一个）。缺任一项时 `melvor_goals_set` 会拒绝写入；不要替用户臆造目标或保底，先问清楚。保底链可用 `skill:<Skill>:<level>` 继续练另一个技能，但最后一环必须是 `playbook:<name>` 或 `supply:<Skill>:<rule>`；不能把“再练一个技能”当作最终保底。
- **保底执行**：达到目标等级后由 `planner.resolveGoal()` 自动进入保底阶段，并先用该技能的 `train.stop_playbook` 停掉仍在进行的旧训练。`playbook` 保底持续执行该任务；`supply` 保底沿现有补料链维持该规则（达标时 `maintenance_ok` 待命）。旧目标（`goals.json` 中没有 `target_level`/`fallback`）仍按原逻辑无限训练，保持兼容；新设置的目标必须带等级与保底。
- **进度查询**：先用 MCP `melvor_status` 读取当前动作、当前阶段、目标等级与 XP 进度、已完成阶段、技能总等级进度（`save_progress`，仅官方六项完成度的 Skills 项，不等于六项总完成度）、判定与补给水位，再回答用户“现在在干嘛 / 进度多少”，不要靠猜。
- **汇报触发**：只要用户要求“汇报/报告当前状态”（包括新会话直接说“汇报目前的状态”），必须按 `melvor_guide(topic="report")` 的完整流程执行：先用 `melvor_report_context` 取上下文，必要时用 `melvor_status` 核实，再用 `melvor_report_save` 保存；最终回复只输出与已保存内容完全一致的五字段正文，不写自由格式摘要或额外说明。仅询问“现在在干嘛 / 进度多少”时才按进度查询直接回答。
- **数据驱动**：不写死怪物表/等级阈值/训练 NPC；Ranged 训练必须用 `ranged`。Thieving 的目标参数来自官网 `scripts/game_data/thieving.json`，按当前等级、工具带/观测隐匿等状态计算期望 XP/h，只在实际已校准的 UI 动作中选优；`plans.json` 禁止写 `train_exclude`，也不要为动态训练固定 `train.action_id`。`plans.json` 禁止手写 `needs` 或食物 `raw`，补料依赖由 `recipe_data.deriveSupplyNeeds()` 从官网 `scripts/game_data/recipes.json` 自动推导（商店商品表不是配方）。所有补给规则都应有 playbook，方案已配置时应全自动，`blocked` 仅作异常兜底。
- **消耗品贪心、非消耗不动**：消耗品（当前已校准 Ranged 的弹药槽）由官网模拟器在“当前已拥有且等级达标”的候选中按目标技能 XP/h 贪心选择；库存为 0 或等级不够的候选被排除，平局取更低消耗。银行有更优候选时，即使箭袋高于 `ammo.min` 也先执行 `ranged` 的 stop 动作再切换；箭袋低于 `ammo.min` 且当前候选无法续装时选下一个可装候选。装弹必须通过官方图标模板匹配选中精确物品格，并由存档校验 `Equipment.Ammo == expect_item`、数量增加、其他装备槽不变。武器、工具、护甲等非消耗装备绝不自动切换。`equip_item`/`equip_playbook` 只是无动态推荐时的安全回退；不能把不同箭种混入同一个补给统计里冒充目标物品。
- **运行态不手改**：`.runtime/` 为运行时生成物（校准用 `.runtime/ui_map.json` 除外），已 gitignore；`.runtime/scheduler.json` 记录脚本值守的 PID、心跳、上次结果与下次运行时间。
- **坐标脆弱**：所有点击坐标基于 1920×1080 无边框窗口与 Melvor Idle 2 `v0.11.9-alpha.7`；分辨率/UI/版本变化需重新校准（见 `references/ui-playbook.md`）。
- **动作校验**：点击后 0.8 秒内写入的存档可能仍是旧状态，必须等下一次自动存档再判定，不能“首帧即失败”。
- 改决策/规则/playbook/脚本后先跑 `node tests/test_planner.js`；校准截图不入库。

## Agent 操作入口与开发命令

Agent 操作 Melvor 只用 MCP 工具（裸名 `melvor_*`，DSH 中为 `mcp__melvor__melvor_*`）。流程说明由 `melvor_guide`（`overview` / `goals` / `report` / `troubleshoot`）与 MCP resources 提供。只读工具可随时调用；真实执行、改目标、启停调度、同步数据只在用户明确要求时调用。已获用户明确授权的定时汇报值守恢复是启停调度的例外，按 `report` 指南的条件执行。

CLI 仍保留在仓库中，但只是内部实现/人工应急，不是 Agent 接口；其用法见内部文档 [references/legacy-cli.md](references/legacy-cli.md)，不要写进 skill 或 Agent 流程。

开发与回归命令（仓库根，仅维护/测试用）：

| 目的 | 命令 |
|---|---|
| 离线决策回归（必跑） | `node tests/test_planner.js` |
| MCP 接口约定与 job 回归 | `node tests/test_mcp.mjs` |
| 全部离线测试 | `npm test` |
| 启动 MCP 服务（由 host 调用，不是 Agent 操作命令） | `node scripts/mcp_server.mjs` |

所有调度都是 Node.js 进程内定时器，不使用也不创建 Windows 计划任务。

## 代码地图

| 文件 | 职责 |
|---|---|
| `scripts/scheduler.js` | 脚本值守进程（Node.js 原生每分钟定时，PID/心跳/子进程管理） |
| `scripts/runner.js` | CLI、单轮 tick 循环与校验、失败计数、状态/摘要 |
| `scripts/mcp_server.mjs` | MCP stdio 入口：注册工具、resources、prompts |
| `scripts/mcp/*` | MCP 服务适配层、控制锁、持久化 job 与 worker、guide 加载 |
| `scripts/self_repair.js` | 按需 tick 的日志预检、官方图标装弹方案恢复（禁止固定首格盲选和旧蓝格启发式） |
| `scripts/planner.js`、`scripts/recipe_data.js` | 决策与递归补料；从官网配方推导依赖 |
| `scripts/skill_playbook_driver.js` | 技能级 playbook 解析：按 intent/item + 官网数据 + 存档等级/工具带解析为具体动作、停止或装弹模板；不固定训练 NPC |
| `scripts/thieving_policy.js` | 盗窃策略层：官网目标/装备数据 + 当前存档工具带/隐匿计算期望 XP/h，动态选优（无固定 NPC） |
| `scripts/ui_templates.js` | 运行时 UI 模板缓存：成功后增量采样、缓存优先匹配、缺失/低分回退到已校准坐标；不决定训练目标 |
| `scripts/core.js`、`scripts/winio.js` | 只读存档解析（含技能工具带）；窗口截图、后台输入与图标选格 |
| `scripts/item_icons.js` | 官方道具图标下载、构建号/有效期缓存、多尺度 RGBA 模板匹配 |
| `scripts/game_data_driver.js`、`recommend_monster.js`、`choose_monster.mjs` | 官网数据评估怪物与消耗品候选；动态生成选怪/装弹 playbook |
| `scripts/sync_game_data.js` | 同步官网游戏数据/配方/技能计算器动作表（`skill_actions.json`）及盗窃目标/工具带加成（`thieving.json`）；`scripts/game_data/` 为生成文件，不手改 |
| `scripts/advisor.mjs` | 只读计算某技能当前最优动作/怪物与唯一的下一个进阶阈值（战斗走官方模拟器，其余走官网技能动作表） |
| `data/plans.json`、`data/ui_map.json`、`data/skills.json` | 方案/阈值、playbook 步骤、技能元数据 |
| `tests/test_planner.js` | 离线决策回归 |
| `tests/test_mcp.mjs` | MCP 协议、工具 schema、guide 与 job 离线测试 |
| `references/` | 完整手册、定时Agent汇报模板、配置说明、坐标校准与存档/机制笔记 |
| `references/mcp/` | MCP 流程指南（overview / goals / report / troubleshoot） |

## 修改指引

- 决策改 `scripts/planner.js`，同步在 `tests/test_planner.js` 加断言。
- 补给规则/阈值改 `data/plans.json`：禁止 `needs`/`raw`，配套 playbook 必须在 `data/ui_map.json`；详见 `references/plan-authoring.md`。
- UI/playbook 改 `data/ui_map.json`（`playbooks` 只保留技能级条目；具体动作/停止/装弹模板放在该技能条目的 `actions`/`stop`/`equip` 内；`actions.<id>.observe` 是可选的运行时模板观察区域，只服务采样/匹配）；本地校准可用 `.runtime/ui_map.json` 覆盖；坐标流程与模板缓存见 `references/ui-playbook.md`。
- 新技能在 `plans.json` 添加 `skills.<Name>`（`train` + `supplies`）；不能自动化的标 `manual: true` 并写 `hint`。
- 官网数据同步用 `melvor_game_data_sync`（内部脚本 `scripts/sync_game_data.js`）更新，不手写怪物/配方/经验表。
- 摘要/状态在 `scripts/runner.js` 的 `buildSummary`/`appendHistory`/`refreshDecisionView` 维护：`.runtime/summary.md` 每轮覆盖，`.runtime/history.md` 追加并保留最近 500 行。
- Git：可自由 `git commit`；消息为 `<type>: <简短描述>`（`type` 仅 `feat|hotfix|doc`，整条 ≤30 字）。按语义拆分提交，精确暂存（不要无差别 `git add -A`），不混入无关改动。**所有远端推送（`git push` 等）必须由用户手动确认后执行。** 定时Agent汇报中的自动修复只做本地 `git commit` 到 `main`，不推送任何分支、不创建 MR；排障流程直接修复时同样只做本地 commit，不执行 push。

## 仓库 skills（独立操作入口，自动加载）

| Skill | 职责 |
|---|---|
| [melvor](.agents/skills/melvor/SKILL.md) | 极短入口：所有 Melvor 操作走 MCP 工具，概念不确定时先调用 melvor_guide |

原来的 status/report/goals/scheduler/run/troubleshoot/playbook/game-data/advisor 操作 skill 已收拢进 MCP 工具定义与 MCP resources/prompts（`references/mcp/`）；仓库只保留这一个入口 skill。仓库代码维护流程仍按本 AGENTS.md。

## 相关文档

- [references/mcp/overview.md](references/mcp/overview.md)：MCP 操作总览
- [references/mcp/goals.md](references/mcp/goals.md)：目标与保底链流程
- [references/mcp/report.md](references/mcp/report.md)：定时汇报与自修复流程
- [references/mcp/troubleshoot.md](references/mcp/troubleshoot.md)：排障与预演流程
- [references/manual.md](references/manual.md)：内部实现完整手册（判定、补给树、排障；CLI 示例仅作内部参考）
- [references/plan-authoring.md](references/plan-authoring.md)：配置 schema 与配方
- [references/ui-playbook.md](references/ui-playbook.md)：坐标与校准
- [references/melvor-notes.md](references/melvor-notes.md)：存档格式与游戏机制
- [references/hourly-report.md](references/hourly-report.md)：定时Agent汇报、异常排障与本地修复 Commit 流程（DSH 原生每 30 分钟）
- [references/dsh-scheduled-task.md](references/dsh-scheduled-task.md)：定时Agent汇报与异常自修复提示词副本（MCP 版）
- [references/legacy-cli.md](references/legacy-cli.md)：内部/人工应急 CLI 用法，不是 Agent 接口
