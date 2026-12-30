# Melvor Idle 2 脚本值守（目标等级 + 保底任务）

**脚本值守**目标由**一个主练技能 + 目标等级 + 保底任务链**组成；说两个主练技能就先问先练哪个。只有用户明确给出了目标等级和保底任务，才写目标。**Windows 计划任务已移除；脚本值守由 TUI（`scripts/tui.js`）进程内的 `scripts/scheduler.js` 使用 Node.js 内置定时器每 60 秒自动驱动；打开 TUI 即立即执行首轮 tick，关闭 TUI 即停止后续 tick，没有独立后台调度**，每次 tick 读存档看游戏在干嘛：空闲就补下一个缺口（缺箭→造箭，缺箭头→熔锭锻造，缺弓→做弓…），补齐后去练目标技能（Ranged 自动选怪开战）；正在练目标就不打扰；**达到目标等级后自动停掉旧训练并进入保底任务**（持续干某个 playbook / 维持某条补给规则 / 再练下一个技能直到最终保底）。**每轮都把当前现状总结写入 `.runtime/summary.md`（最新覆盖）并追加一行到 `.runtime/history.md`**。状态全部来自解析存档（不靠截图识别），选怪依据来自 melvor2.com 同步的游戏数据表与战斗公式（不写死怪物表/等级阈值）；操作只是向游戏窗口投递鼠标消息（`PostMessage`），全程不写存档、不注入 DLL、不改内存。

所有命令用 `node`（Node.js ≥26.4.0；依赖 `koffi`、`sharp`、`@opentui/core` 见 `package.json` / `package-lock.json`，首次使用在仓库根执行 `npm ci`）。以下示例默认在仓库根目录执行（`node scripts/runner.js ...`）。TUI 观察台与托管说明见 [tui.md](tui.md)：在 Windows Terminal 中执行 `node scripts/tui.js` 会立即托管值守（真实执行首轮 tick，之后每 60 秒），查看 tick 状态、实时/上次 tick 双快照、目标链与补给；按 `q` 退出即停止后续 tick 并等待当前 tick 收尾。不依赖定时 Agent 汇报。

> **技能级 playbook（2026-12-28 重构）**：`data/ui_map.json → playbooks` 只保留每个技能一个高层 playbook：`cutting`（整个伐木：按目标选树）、`mining`、`fishing`、`cooking`、`smithing`、`fletching`、`thieving`、`ranged`。具体树/配方/NPC、停止和装弹步骤都在该技能的 `actions` / `stop` / `equip` 内部模板里，由 `scripts/skill_playbook_driver.js` 按 planner 的 `intent`（train/produce/stop/equip）+ `item` + 官网数据 + 存档等级运行时解析。Thieving 不固定 NPC：`scripts/thieving_policy.js` 用官方目标参数 + 当前工具带/隐匿算期望 XP/h，只有已校准 UI 动作可被选中；**训练时优先从战利品（掉落表全部物品）尚未集齐的已校准目标中选期望 XP/h 最高者，没有未集齐目标时才回退到全体已校准目标的最优**。掉落表来自 `scripts/game_data/thieving_loot.json`（由 `node scripts/sync_thieving_loot.js` 从游戏包生成），已获得记录来自存档 `ThievingItemGained`（`core.readState().thieving_item_gained`）。动作成功且存档匹配后，`scripts/ui_templates.js` 把观察区域增量采样到 `.runtime/ui_templates/`，下次优先用缓存匹配。文中 `cutting:NormalLog` 表示 `cutting` 里产出 NormalLog 的动作模板（命令写 `play cutting --item NormalLog`；保底写 `playbook:cutting:NormalLog`），`ranged --equip` / `ranged --stop` 表示 `ranged` 的 equip/stop 内部模板。

## 一、自然语言交互：查询进度 / 设置或修改目标

### 查询进度

- 用户问“现在在干嘛 / 进度多少 / 目标到哪了”时，先运行 `node scripts/runner.js status`（机器可读加 `--json`），用真实输出回答：当前动作（entity / action）、当前阶段（主练 / 保底 / 旧目标）、目标等级与 XP 进度、已完成阶段、技能总等级进度、判定与补给水位。不要靠猜，也不要只读可能过期的摘要。
- `target_progress`（`goal.percent`）是当前练级节点从设置目标时的 XP 快照到目标等级所需 XP 的进度；`save_progress` 是技能总等级 / (技能数×99)，只对应官方六项完成度的 Skills 项，**不是**六项总完成度。
- 用户明确说“看全局状态 / 全体技能等级 / 游戏完成度”或类似话语时，运行 `node scripts/global_report.js render`（机器读取用 `context`），按 [report-template-global.md](report-template-global.md) 只输出全体 25 项技能等级与官方六项完成度。该模板是按需的独立汇报，**不写入** `.runtime/hourly_reports.jsonl`，也不用于定时任务或普通“汇报当前状态”（后者仍用 `melvor-report` 的五字段模板）。六项完成度由存档 + `scripts/game_data/completion.json` 计算；可能无法解析的精通公会条件会在正文中注明。

### 查询某个训练目标“现在什么最有效率”

- 用户给出一个技能目标（如远程、农务、畜牧、伐木、锻造）并问“现在打什么/做什么最有效率、练到几级再换什么更好”时，运行 `node scripts/advisor.mjs <Skill>`（机器可读加 `--json`）。这是只读计算，不点击游戏、不改目标/配置/调度。
- 战斗技能（远程/攻击/力量/防御/生命值/魔法）由官网战斗模拟器给出当前最佳安全怪与 XP/h；非战斗技能用官网技能计算器动作表：有固定动作时长（`data-action-ms`）按 XP/h 排序，没有动作时长（农务、畜牧、采矿、烹饪等）只能按 XP/次 排序，回答时必须说明无法换算 XP/小时。**Thieving 是数据驱动例外**：按官网赚钱数据的感知/基础间隔/XP/阶段数、官方 `skill-rates` 的 2 秒眩晕和当前存档工具带/观测隐匿计算期望 XP/h；结果同时给出全部官方目标的最优（`current_best`）和仅已校准 UI 模板可执行的最优（`guard_best`）。`advisor` 仍按纯期望 XP/h 给出建议；**守卫实际训练**会优先选择战利品未集齐的已校准目标（见上）。
- 输出只给**唯一一个**下一个进阶阈值：练到哪个等级、切换到什么怪物/动作、效率提升多少；无更优目标时明确说没有。

### 设置 / 修改目标（必须完整）

1. **先确认三件事**：主练技能（一次只练一个）、目标等级（必须高于当前等级）、达标后的保底任务。缺任一项就先向用户提问补齐，**不要写入半截目标**，也不要替用户随意指定保底：
   - 用户只说“练远程”→ 问：“练到多少级？达标后保底做什么（继续某项干活 / 维持某条补给 / 再练另一个技能到几级）？”
   - 用户说“练远程到 60”但没提保底 → 问：“到 60 级后保底做什么？”
   - 保底是“再练伐木到 70”→ 继续问伐木 70 之后最终的保底干活任务（最后一环必须是持续任务）。
   技能名中英文均可（`远程→Ranged`、`锻造→Smithing`、`弓匠→Fletching`… 全表见 `data/skills.json`）。不在 `data/plans.json` 的 `skills` 里 → 先按 `references/plan-authoring.md` 加方案和 playbook；训练能做自动就用数据驱动 playbook（Ranged 为 `ranged`），不能就标 `manual: true` 写好 `hint` 并告诉用户哪一步必须手动。
2. **写入完整目标**：
   - 练级目标：`node scripts/runner.js set-goals Ranged --to 60 --then playbook:cutting:NormalLog`
   - `--then` 可重复，按顺序组成阶段链：`playbook:<name>`（持续执行该任务）、`supply:<Skill>:<rule>`（维持某条补料规则）、`skill:<Skill>:<level>`（再练另一个技能，后面必须继续跟 `--then`）、`kill:<Monster>:<count>`（击杀指定怪物 N 次，可写成 `kill:<Skill>:<Monster>:<count>` 指定战斗技能）、`produce:<Skill>:<item>:<count>`（制作指定物品 N 个，可省略技能写成 `produce:<item>:<count>` 自动匹配已校准生产者）。最后一环可以是持续任务（`playbook`/`supply`）或有限数量目标（`kill`/`produce`）；`skill` 不能作为最后一环，`playbook`/`supply` 只能在最后一环。
   - 数量目标也可直接作为主目标：`set-goals --kill Golbin:100 [--then ...]`、`set-goals --produce Fletching:ArrowShaft:500 [--then ...]`（不能同时给技能名或 `--to`）。不写 `--then` 时完成后停止当前动作并进入 `goal_done` 待命。
   - 计数从阶段开始时起算：主数量目标在 `set-goals` 时记录起点（`start_count`）；作为保底的数量阶段在首次成为当前阶段时由 tick 固化起点。击杀数来自存档 `CombatEnemyKilled` 统计，制作数来自银行库存差值（`start_count + count`）。
   - 缺 `--to` 或 `--then`（技能目标）、目标等级不高于当前等级、playbook/规则/技能方案/怪物/物品/已校准动作不存在 → 命令以退出码 2 拒绝写入并打印原因；按提示回去向用户确认。
   - 重复调用覆盖旧目标（换目标即此命令）；用户说"直接接管/别管现在在干嘛"→ 加 `--interrupt`；默认不打断别的动作。
   - 旧格式 `.runtime/goals.json`（无 `target_level`/`fallback`）仍按原逻辑训练，保持兼容；但新写入必须完整。
   - 脚本**不会**安装 Windows 计划任务，也不会自动启动脚本值守；`set-goals` 只写入 `.runtime/goals.json`。
3. **先只读预演**：`node scripts/runner.js tick --dry-run`（不点任何东西，只看判定）。
4. **启动/确认脚本值守**：用户明确要求启动自动运行时，运行 `node scripts/tui.js` 打开 TUI（需要 Windows Terminal、交互式终端；打开即托管值守并立即执行首轮 `runner.js tick --quiet`，之后每 60 秒串行一次，必须保持 TUI 打开）。用 `node scripts/scheduler.js status` 或 `runner.js status` 查看是否运行、PID、上次结果与下次运行。退出 TUI（`q`/Ctrl+C）即停止后续 tick 并等待当前 tick 收尾；独立 `node scripts/scheduler.js start`/`run` 已禁用。单次真实执行用 `node scripts/runner.js tick` 或 `node scripts/runner.js play <name>`（真实点击，只在用户明确要求时使用）。
5. **汇报给用户**（用 `runner.js status` 的真实输出）：目标技能与等级、当前在干嘛、判定结论（在练/在补货/空闲已开始/阻塞）、补给水位表、下一步会做什么、哪些步骤是 `manual`，以及每轮摘要写入 `.runtime/summary.md` 与 `.runtime/history.md`；同时汇报脚本值守是否运行、PID 与周期（TUI 未打开时说明不会自动 tick）。定时Agent汇报（DSH 原生分时调度）独立运行且只读巡检，不启动 TUI、不恢复值守、不触发 tick；值守未运行通常只是 TUI 未打开，如实说明即可。其他异常按 [hourly-report.md](hourly-report.md) 用 `melvor-troubleshoot` skill 检查，确认为系统设计问题后在本地 `main` 工作区修复并本地提交 Commit（不推送、不创建 MR）；汇报固定包含必选的“修复 Commit”段，没有修复提交时填“无”。

## 二、脚本值守的 tick 行为（Node.js 原生调度每 60 秒触发）

`tick` = 读 `.runtime/goals.json`（主练技能 + 目标等级 + 保底链；旧目标无等级/保底时按旧逻辑）→ `core.readState()`（存档头/技能/银行/装备/食物槽）→ `planner.resolveGoal()` 解析当前阶段 → `planner.decide()` → 需要时 `winio.runSteps()` → 等下一次自动存档（≤16s）校验 → 写 `.runtime/status.json`、`.runtime/log.jsonl`，并把现状摘要写入 `.runtime/summary.md`（覆盖）与 `.runtime/history.md`（追加一行，保留最近 500 行）。一次 tick 最多 3 个动作；`.runtime/tick.lock` 防止并发调用重叠（超过 150s 的锁视为残留）。**脚本值守**由 `scripts/tui.js` 打开的交互式 TUI 托管：TUI 进程内的 `scripts/scheduler.js` 用内置 `setTimeout` 立即执行首轮、之后每 60 秒串行启动 `runner.js tick --quiet` 子进程，子进程 stdout/stderr 追加到 `.runtime/tick.log`；一个 tick 完成后才排下一次，不重叠。脚本值守的 PID（TUI 进程）、`host:"tui"`、`launcher:"tui:opentui"`、心跳、上次结果、下次运行时间写在 `.runtime/scheduler.json`。`node scripts/scheduler.js status` 只读查看；`start`/`run` 已禁用；TUI 内按 `q`/Ctrl+C 退出即停止后续 tick 并等待当前 tick 收尾。关闭终端/重启电脑后需重新打开 TUI。

### 自动修复（`scripts/self_repair.js`）

- 每次调用 `runner.js tick` 在执行动作前自动预检：读取 `.runtime/tick.log` 上次游标之后的新异常（游标保存在 `.runtime/auto_repair.json`），不会重复处理旧日志。
- **方案自愈**：若本地 `.runtime/ui_map.json` 留有旧的固定首格盲选覆盖或蓝格启发式，tick 只在内存中恢复默认的 `ranged --equip`：搜索目标物品并用官方图标模板匹配物品格，绝不盲点第一个结果。每轮还会为贪心选中的消耗品动态生成带 `pick_icon` 的装弹步骤。
- **识别失败**：`pick_icon_cell` 的抓图、模板缺失、低分或区分度不足都会记录在 `.runtime/auto_repair.json` 并等待下一轮重试或人工排查；旧的 `pick_blue_cell` 也仅记录。两者都不会自动降级为颜色猜测或固定首格盲选，也不会仅因识别失败自动清除失败计数。
- **异常兜底**：动作抛异常时不再让整轮退出，会记录 `action_error`、失败计数、摘要和状态；重复失败不会暂停值守，下一 tick 仍会继续重试。未预期异常会记录 `tick_error` 并刷新 `status.json` / `summary.md` / `history.md`，下一轮自动重试；未知异常只记录在 `auto_repair.json`，不会盲目重置游戏 UI、目标或补给配置。
- 可单独运行只读预检：`node scripts/runner.js repair`（不点击游戏）；`runner.js status` 会显示最近一次自动修复，`status --json` 的 `auto_repair` 字段包含检测计数、最近错误与修复结果。修复能力有边界：游戏离线、配置缺失、UI 改版等未知/永久故障仍需人工处理，不会无限重试。

### 目标等级与保底阶段（`planner.resolveGoal()`）

- 每轮沿保底链解析：技能等级 < 目标等级 → 继续练该技能；≥ 目标等级 → 进入 `fallback`。`fallback` 是 `skill` 时继续判断它的等级，直到 `playbook` / `supply` 终端任务。
- 数量阶段：`kill`（击杀某怪 N 次）完成后进入下一阶段；执行时复用该战斗技能的动态开战 playbook，并只允许官方模拟器评估目标怪物（`monster_ids`），食物/弹药/整套配装安全逻辑不变；模拟器给不出该怪物可用结果（未解锁区域、武器不符等）→ `blocked/kill_unavailable`。`produce`（制作某物品 N 个）执行该技能已校准的产出动作，官网等级门槛在运行时校验（不足 → `blocked/produce_unavailable`），原料由该物品官网配方自动补；完成后若动作仍在跑先发 `stop_playbook`。最后一个阶段可以是 `kill`/`produce`，没有后续保底时两者都满足后进入 `goal_done`。
- 阶段切换时如果旧训练还在跑，先用该技能的 `train.stop_playbook` 停掉（Ranged → `ranged --stop`、Fletching → `fletching --stop`、Smithing → `smithing --stop`、Thieving → `thieving --stop`），下一次判定进入保底阶段。
- `playbook` 保底（如 `{"type":"playbook","playbook":"cutting","item":"NormalLog"}`）：空闲或接管时解析技能 playbook 的指定动作模板；存档动作命中该模板的 `expect_entity`/`match`（可用保底节点里的 `entity_match`/`action_match` 覆盖）时 `busy_ok`（“保底任务执行中”）；不自动停止，持续执行。
- `supply` 保底（如 `{"type":"supply","skill":"Ranged","rule":"arrows"}`）：只关注所选规则及其官网配方依赖；缺则沿现有补料链补齐；选中规则达标时 `maintenance_ok`（待命），不会 `blocked`。
- 没有 `target_level`/`fallback` 的旧 `goals.json` 仍按原逻辑无限练目标技能（向后兼容）；技能目标达标却缺保底会 `blocked/fallback_config`。
- 进度：`status`/摘要会显示当前阶段的等级/XP 进度或击杀数 `progress/count`、制作数 `progress/count`、已完成阶段、保底任务、技能总等级进度；`--json` 里对应 `goal`、`target_progress`、`save_progress`。按需的全局状态汇报（全体技能等级 + 官方六项完成度）使用 `node scripts/global_report.js render`，不属于定时五字段汇报。

判定表（实现在 `scripts/planner.js`）：

| 现状 | 判定 | 动作 |
|---|---|---|
| 存档 >75s 没更新 / 窗口不在 | `offline` | 不动作，记日志 |
| 空闲 | 第一条未达标的补给规则（`ensure` 按官网配方派生的依赖递归先补原料） | 执行链上第一个缺口的 playbook；全部达标 → 执行 `train` |
| 空闲，官网模拟选出与当前不同的更优可用弹药（例如当前 CopperArrows、银行有 IronArrows），或当前箭袋 < `ammo.min` 且银行有可补的选定弹药 | `idle_action` | `ranged --equip`：搜索该物品 → 官方图标 `pick_icon` 识别物品格 → 全部 → 装备至：弹药。非消耗装备不动；装后等待存档精确校验物品 ID 与数量 |
| 空闲，没有可立即装备的动态候选，且配置的目标弹药不足（如 `CopperArrows` 银行也没有） | `idle_action` | 回退到 `arrows` 规则按官网配方派生的依赖链补齐：缺无头箭→做无头箭（缺箭杆→做箭杆，缺原木→`cutting:NormalLog` 伐木；缺羽毛→`ranged:Feathers` 打巨型鸡）；缺铜制箭头→做箭头（缺铜锭→熔铜锭→缺铜矿石→`mining:CopperOre` 采矿）→ 造铜箭 → 下轮 `ranged --equip` 装箭 |
| 正在练目标技能（entity/action 命中 `train.actions`），箭袋弹药 ≥ `ammo.min` | `busy_ok` | 不打扰；食物不足会追加 ⚠ 警告，`kind=food` 规则设置了 `combat_min` 且熟食低于该安全线时先停止当前训练，交给补料链补足后再继续目标 |
| 正在练 Ranged，但箭袋弹药 < `ammo.min`，或官方模拟发现更优可用弹药 | `idle_action` | 先 `ranged --stop` 脱离战斗，随后同 tick 装弹/续练；不会在战斗中切换非消耗装备 |
| 正在做某条补给（伐木/采矿/熔炼/锻造/弓匠/烹饪/钓鱼/打巨型鸡）且该项仍未达标 | `busy_ok` | 让它继续，message 写“正在补齐 …” |
| 正在做补给但该项已达标（含烹饪熟食够了 / 钓鱼生料够了 / 羽毛≥240 / 原木≥60 / 铜矿≥120 …） | `idle_action` | 点停止（`stop_playbook` / `cutting --stop` / `mining --stop` / `smithing --stop` / `fletching --stop` / `cooking --stop` / `fishing --stop` / 打鸡用 `ranged --stop`），同 tick 继续判下一步，避免无限囤积 |
| 正在做与目标无关的事 | `busy_other` | 不干预；仅 `goals.interrupt_unrelated=true` 时接管 |
| `kind=food` 没食物（熟食<min）：有生料 | `idle_action` | 执行 `cook_*` 烹饪 |
| `kind=food` 没食物且没生料，或生料<raw_min | `idle_action` | 执行 `fish_*` 去钓鱼 |
| 同一 playbook 在同一状态下重复失败 | 继续重试 | 写入 `.runtime/fail.json` 与 `.runtime/last_fail.png` 供排障；下一 tick 仍执行，成功后自动清除 |

> 正常运行时**不会出现 `blocked`**：所有缺料都有官网配方派生的补料链可走（`tests/test_planner.js` 有全量断言）。`blocked` 仅剩异常兜底：`no_plan`（该技能没写方案）、`train_manual`（训练未校准）、`food_config`/`no_food_route`（食物需要补货但未配置补料路线，属配置错误）。重复失败不再暂停自动操作，仍每轮重试并保留失败记录。

补给规则按该目标 `supplies[]` 求值；**依赖链不在 `plans.json` 里逐项手写**：`plans.json` 只声明直接消耗种子和可选阈值覆盖，planner 调用 `recipe_data.expandRecipeGraph()` 从官网配方（`scripts/game_data/recipes.json`，由 `sync_game_data.js` 抓取）递归生成缺失中间节点；节点、配方选择与边只由官网数据决定，不读取 `ui_map`。展开后 `bindSupplyProducers()` 再把 `ui_map` 中 `item` 匹配的已校准动作作为执行层叠加绑定 playbook/action_match/stop_playbook，随后 `deriveSupplyNeeds()` 连边、`ensure()` 递归补料。自动节点带 `auto:true`，只在显式种子缺货时按需拉取，不独立常驻维护；尚无已校准生产动作的节点只带 `ui_uncalibrated:true`（采样可后补，不改变依赖结构），只有它真的缺货且没有可执行路线时才报出阻塞原因。食物规则用 `selection:"auto"` 根据等级、已校准动作与库存动态选目标，官方 Cooking 配方同时用于推导其生料（`raw`）。当前 Ranged 在 `plans.json` 只保留 `food`、`arrows`、`bow` 三个种子，自动展开结果：

```
food(动态最优食物≥150 且对应生料≥40；当前算出 MoonlightMinnow；缺→烹饪/钓鱼)
arrows(CopperArrows≥300，含箭袋)            原料: 4 CopperArrowtips + 4 HeadlessArrows
├─ copper_arrowtips(auto)                   原料: copper_bar(auto) → copper_ore(auto) → mining:CopperOre
└─ headless_arrows(auto)                    原料: arrow_shaft(auto) + feathers(auto)
   ├─ arrow_shaft(auto)                     原料: normal_log(auto) → cutting:NormalLog
   └─ feathers(auto)                        → ranged:Feathers（打巨型鸡）
bow(weapon:Bow 官方全部弓 ≥1，含装备)         官网顺序首把有配方的弓 → normal_log(auto) + bowstring(auto) → flax(auto，UI 未校准可后补)
```
自动节点阈值默认取 `max(父规则 min, 该原料单次用量)`，手工种子/覆盖规则优先。每条规则求值：`have >= min`（`include_equipment:true` 时加上已装备/箭袋堆叠）；未达标即沿官网配方依赖找第一个缺口执行对应 playbook；采完/造够后下一次 tick 自动停止并转入下一步。实测：`fletching:CopperArrows` 约 1.3 支/秒；打巨型鸡 20 秒 +113 羽毛 / 4 箭。注意：战斗模块里 500 条带 `costItems`/`provides` 的 JSON 是**商店商品表**（带 `costCurrencies`/`buyLimit`，如铜箭只花金币、没有物品输入），不是制作配方；真正的制作配方来自各技能计算器页。

`bow` 规则不再在 [data/plans.json](data/plans.json) 里列弓名：`items_from:"weapon:Bow"` 由 `weapon_types.idsOfType()` 从官网战斗物品数据解析全部 `weapon.type=Bow`（当前 20 种）；`expandRecipeGraph()` 按官网数据为首个有配方的弓确定依赖结构，`expandSupplyRules()` 再叠加已校准动作绑定（首个存在已校准生产者的弓自动绑定 `fletching` 与动作关键词）。新增官方弓会自动进入库存判定；若当前没有弓且第一把可造弓的配方链存在，自动沿该链补弓。

**训练配方输入也不再手写**：对能解析官网配方的训练技能，planner 先确定本轮要执行的动作（`skill_playbook_driver.selectTrainAction()` 按官网等级与 XP/h 从已校准动作选优，或使用显式 `train.item`），再用 `recipe_data.recipeForAction()` 取该动作的官网配方，把 `ingredients` 变成自动补给种子并继续沿依赖图递归。阈值=`原料数量 × train.supply_batches`（默认 60）；例如 Fletching 在 Lv1 选 HeadlessArrows 时推导 ArrowShaft≥600、Feathers≥60，Lv10 选 CopperArrows 时自动改为 CopperArrowtips≥240、HeadlessArrows≥240。Fletching、Smithing、Cooking 的 `plans.json` 已无手写 `supplies`，Fletching、Smithing、Runecrafting、Crafting、Herblore、Hunting、Beastcrafting 已无固定 `train.item`；Cooking 不再固定 `raw_perch`，而是随当前选中的 MoonlightMinnow 配方推导 RawMoonlightMinnow。Herblore/Hunting 官方缺 `action_ms`，暂以每次动作 XP 排序；只有 Fishing（饵料约束）与 Agility（无官方动作表）保留固定训练动作。当前等级没有已校准动作时返回 `blocked/train_unavailable`，不会反复抛异常。缺少已校准生产者只标记 `ui_uncalibrated`（执行层，采样可后补），依赖结构仍按官网配方完整展开；真正缺货且无可执行路线时明确报出。

### 消耗品贪心与装弹守卫（当前已校准 Ranged 的 Ammo 槽）

箭矢必须装进**箭袋（装备栏的 弹药/Ammo 槽）**才能射击：槽空或箭打光时角色仍处于 `Combat / <怪>` 但一次伤害都打不出（站着挨打），所以不能只看 `ActiveActionName`。
- **用户人工约束（不可移除）**：不自动更换单件武器、护甲、饰品；允许自动切换整套 loadout（射手/战士/法师）和自动选择/装填 Ranged 弹药，食物槽切换不属于装备。当前自动装备只有 `ui_map.loadouts` 整套切换和 `*.equip` 弹药装填两条路径，任何新增功能都不得增加单件武器/护甲/饰品的替换。
- `state['equipment']['Equipment']['Ammo']` = 箭袋里的箭种，`state['equipment_counts']['Equipment']['Ammo']` = 堆叠数量（解析槽值前 4 字节 int32）。
- `plans.json` 的 `skills.Ranged.ammo = {min: 200, equip_item: "CopperArrows", equip_playbook: "ranged", flee_playbook: "ranged"}`；`equip_item`/`equip_playbook` 现在是动态推荐不可用时的安全回退，不再决定正常情况用哪种箭。
- **统一贪心规则**：`choose_monster.mjs` 按当前装备的武器所需弹药类型（弓→Arrows、弩→Bolts）枚举**银行+当前箭袋中实际拥有**、且满足官网等级要求的同类型弹药；对每种候选分别用官网模拟器算最优安全怪与目标 XP/h，按 XP/h 降序、平局按更低弹药/小时排序。只有能立即使用的候选才可被选中：银行有库存，或当前已装备且箭袋 ≥ `ammo.min`。因此箭袋还有 200+ 支铜箭但银行有 668 支铁箭时，会选更高 XP/h 的铁箭（当前存档实测 IronArrows 9768 XP/h > CopperArrows 9311 > StoneArrows 8945）。库存为 0 或等级不够的候选自动剔除。
- **不消耗装备不动**：模拟只替换副本中的 `Ammo`；计划器和动态 playbook 只生成弹药槽装弹步骤；`runner.verify()` 还要求装弹前后除 `Ammo` 外的所有 `Equipment` 槽一致。武器、工具、护甲永远不会因为“贪心”被自动替换。
- **装弹选择与精确校验**：`game_data_driver.js` 为目标物品生成动态 `ranged --equip`，搜索词来自官网技能动作表的官方中文名（例如 IronArrows→「铁制箭」），`pick_icon` 用 `.runtime/icon_cache/<物品ID>.json` 的官方图标模板匹配候选格；按钮区高度随物品详情变化且按钮颜色会随数量变灰/变绿，`bank_equip_all` 从当前截图定位两字“全部”标签，再按相对偏移点击装备按钮，不使用固定 y，也不靠按钮填充颜色。点击后必须从存档读到 `Equipment.Ammo == expect_item` 且该物品数量增加、其他装备槽不变，否则本轮失败，不会把“装进另一种箭”当成功。
- **图标模板**：从 `https://melvor2.com/media/items/<物品ID>.webp` 下载；缓存按官网 `manifest.build` 和 7 天有效期刷新，刷新失败时使用上次有效缓存。模板保留 RGBA 颜色与透明通道，忽略右上/右下数量文字区域，在 24–80px 多个尺度匹配；默认要求最高分 ≥0.75 且领先第二名 ≥0.08，分数不足或区分度不足就报错并保存 `.runtime/icon_match.json`、`.runtime/icon_match_fail.png`，**不会盲点**。真实银行截图校准：选中高亮的 IronArrows 得分 0.8165，同屏 IronArrowtips 误配 0.6360（分差 0.1805）。手动预热：`node scripts/item_icons.js fetch IronArrows`。
- **战斗中**：如果箭袋低于 `ammo.min`，或官方模拟选出更优且银行有库存的其他弹药，立刻 `ranged --stop`，同 tick 继续装弹/续练（一次 tick 最多 3 动作）。
- **补给回退**：没有可装备的动态候选时，仍走 `arrows` 铜箭规则及其官网配方依赖造箭。`arrows` 统计只含 `CopperArrows` + 箭袋（`include_equipment: true`），不混入其他箭种冒充目标物品；已经实际选中其他更好弹药时，旧铜箭规则不会被用来抢占训练，只有当铜箭重新成为选中/回退目标时才恢复。
- **适用范围**：贪心选择、官方图标选择器、精确存档校验是通用机制；当前已校准并接入自动流程的只有 Ranged 的弹药槽。其他技能/药水/符文等若要自动切换，必须为对应槽位提供已校准的装备 playbook 并接入同一候选评估入口，不能直接复用 Ranged 的坐标或食物/符文库存假设。

### 远程自动训练（官网游戏数据计算最优怪，无写死表）

`plans.json` 的 `skills.Ranged.train.playbook = "ranged"`，**没有 `tiers`、没有怪物名/等级阈值**。每轮按以下真实数据计算下一步该打什么：
1. `node scripts/sync_game_data.js` 从 `https://melvor2.com/zh/` 同步官网基于游戏文件（build 27559172）编译的数据模块到 `scripts/game_data/`（含 192 怪物、78 区域、741 装备、57 食物、9 姿态及完整战斗公式），同时把 9 个技能计算器页的配方数据抓成 `scripts/game_data/recipes.json`（1000+ 条 `data-ingredients` 配方）。监测到上游构建号变化（或 `recipes.json` 缺失）时自动更新。
2. `scripts/recommend_monster.js` 从本地 `.sav` 读角色等级、当前装备（含武器/箭袋）、战斗食物、银行库存与已击杀怪物证据，调用 `scripts/choose_monster.mjs`（同一 Node 运行时）执行官网模拟器 `Ue()` 逐一评估所有已解锁区域的怪物：先从当前武器实际支持的姿态中按目标技能的官方经验数据算出 `out.stance`（同时返回 `weapon_stances`），再算目标技能 XP/小时、击杀时间、敌人 DPS、食物/小时、弹药/小时，并取官网 `canIdle === true` 的安全怪按 XP/h 排序。不在代码或配置里保存姿态优先级列表。随后对每个已拥有且等级达标的同类型弹药重复官方评估，输出 `consumable_choice.candidates/preferred/selected`。结果写入 `.runtime/recommendation.json`。
3. `scripts/game_data_driver.js` + `scripts/skill_playbook_driver.js` 按推荐怪的官方 `area_category`/`area_id`/`monster_id` 与当前 UI 校准动态生成步骤：区域/怪物用 `ui_map.combat_selector` 和 `data/combat_ui_zh.json` 做分类页签、本地化名称的 OCR 滚动查找；若当前武器支持多个姿态，则把 `out.stance` 经 `data/combat_ui_zh.json.stances` 映射成界面标签，在 `ui_map.combat_stance` 区域做 OCR 点击；单姿态武器跳过。同时为贪心选中的消耗品生成动态 `ranged --equip`（官方图标 `pick_icon`、预期物品 ID、精确校验），两者都不落盘覆盖 ui_map。
4. 开战步骤：侧栏远程/对应战斗页 → （需要时）动态姿态 OCR → 连点 6 次 `进食` 补满血 → 点击区域按钮 → 按类别页签 OCR → 滚到顶并向下查找区域中文名 → 查怪物中文名 → 点 `[1701, 标题y+10]` 的战斗按钮，以存档 `Combat / <官方怪名或 ID>` 校验成功。具体校准和失败关闭规则见 `references/ui-playbook.md`。
5. 若当前战斗的怪不是官网数据算出的最优目标，`planner.decide(..., preferred_monster=...)` 会先 `ranged --stop` 脱战再按动态 playbook 切换；若发现更优可用弹药或箭袋低于 `ammo.min`，优先切弹药，再切推荐怪。目标技能正常训练时判 `busy_ok` 不重复点击。
`ranged:Feathers` 同流程但去 腐化农田 (480,415) 点 `巨型鸡 lv7` 的 `战斗` (1702,536)，存档 `Combat / Giant Chicken`；它命中 `feathers` 规则的 `action_match: ["Chicken"]`，planner 先查 supply 规则再查训练，所以不会误判成“在训练 Ranged”；羽毛≥240 后 `stop_playbook: ranged --stop` 自动脱战，再接着造箭/训练。

### 伐木/采矿（缺原料自动补齐）

- `cutting:NormalLog`：侧栏 `伐木 (45,504)` → 普通树绿色 `砍伐` 中心 `(321,306)` → 存档 `Woodcutting / Normal Tree`；`cutting:OakLog` 橡树按钮 `(321,492)` → `Woodcutting / Oak Tree`。
- `mining:CopperOre`：侧栏 `采矿 (45,632)` → 铜矿石绿色 `开始采矿` 中心 `(897,539)` → 存档 `Mining / Copper Ore`。
- 停止：`cutting --stop`（先回伐木页 → 右侧进行中面板红色按钮 `(1700,928)`）、`mining --stop`（先回采矿页 → `(1695,882)`），均 `expect_idle: true` 实测空闲。

### 食物规则（`kind: "food"`）

- **目标怎么算**：`scripts/food_policy.js` 读取官网 `food.healing`/`bonuses`、当前 Cooking/Fishing 等级和银行库存，只遍历 `ui_map.playbooks.cooking.actions` 中已校准的烹饪动作，并要求官网 Cooking 配方存在、当前等级达标、原料能从银行或已校准生产者获得。可稳定补给的候选优先，再按疗效降序、`bonuses` 数量降序、成品+原料库存降序、烹饪等级升序、id 排序。当前 Cooking 43 / Fishing 62 算出 `MoonlightMinnow(107) > Perch(99) > Mackerel(82)`；钓鱼降到 30 级会自动改为 `Perch`。`plans.json` 不再保存固定食物列表或 `action_match`。
- **实际槽位**：存档里有多个 `Food` 块。全局块给 `state['food']['default']` 和配装映射 `loadouts`；各技能状态里还有自己的 `Food` 块（`state['food']['skills']['Agility']`、`skills['Thieving']`）。`slot_food` 是当前技能实际槽位，`food` 是算出的动态目标；技能没有专属块时槽位回退 `default`。配装映射仅展示，不是当前生效食物。
- **自动切槽**：空闲时先补料，槽位与目标不一致会发出 `food_select`；正在训练目标且槽位不一致也会先切槽。该 playbook 按战斗/Agility/Thieving 页面分别读取 `ui_map.food_select` 坐标，打开食物槽、搜索官方中文名、点第一条结果、关闭面板，并等自动存档验证 `core.selectedFood()`。战斗与 Agility 已人工切换验证；Thieving 面板已定位但尚未人工复验。`runner.js status` 的「选食策略」显示目标、疗效、排序原因和待切换槽位。
- **熟食水位** `min`（战斗 150、Thieving/Agility 400）：`bank[food] >= min`。
- **生料水位** `raw_min`（战斗 40、Thieving/Agility 100）：生料是官网 Cooking 配方原料，`bank[raw] >= raw_min`（有已校准鱼料生产者时参与判定）。
- **自动处理顺序**（空闲时）：动态目标熟食不够 → 有生料就 `cook`（当前目标 MoonlightMinnow 对应 `cooking:MoonlightMinnow`）；没生料 → 按动态食物选出的钓点 `fish`（MoonlightMinnow ← 月光溪流 `MoonlitStream`）；熟食够但生料低于 `raw_min` → 也去 `fish`。钓够/煮熟后下一次判定自动 `cooking --stop` / `fishing --stop` 回空闲。若当前正在烹饪/钓鱼的动作不符合动态目标（例如钓错子钓点），先停止错误补料再重做。
- 战斗开始前 `ranged` 会先点 6 次 `进食`（满血时点击不消耗食物，实测有效）；战斗进行中游戏自带的自动进食会在血量低时消耗食物槽成品。**战斗中 food 规则不达标只在 `message` 里带 ⚠ 警告，不打断**；战斗结束回到空闲后的第一个 tick 自动补。

## 三、命令速查

| 目的 | 命令 |
|---|---|
| 设完整目标（技能 + 等级 + 保底链） | `node scripts/runner.js set-goals <Skill> --to <level> --then <fallback> [--then ...] [--interrupt] [--note TEXT]` |
| 启动（打开即托管）/ 停止（q 退出）脚本值守 | `node scripts/tui.js`（保持 TUI 打开；退出后不再 tick） |
| 查看脚本值守状态 | `node scripts/scheduler.js status`（独立 `start`/`run` 已禁用；`stop` 仅清理旧版独立进程） |
| 只读预演一次判定 | `node scripts/runner.js tick --dry-run` |
| 手动真实执行一次 | `node scripts/runner.js tick` |
| 查询当前进度/动作/目标阶段 | `node scripts/runner.js status`（`--json` 给机器；含 `goal`、`target_progress`、`save_progress`） |
| 按需全局状态（全体技能等级 + 官方六项完成度，只读） | `node scripts/global_report.js render`（机器读取用 `context`） |
| 某技能当前最有效率 + 下一个进阶阈值（只读） | `node scripts/advisor.mjs <Skill> --json` |
| 单独测试一个 playbook | `node scripts/runner.js play fletching --item CopperArrows [--dry-run]`（另有 `play ranged --equip` / `play ranged --stop` / `play cutting --item MapleLog`） |
| 跳过锁定抓一张游戏截图 | `node scripts/runner.js shot .runtime/shot.png`（或 `winio.js shot`） |
| 清理目标与失败/状态记录 | `node scripts/runner.js clear-goals` |

状态文件都在 `.runtime/`：`goals.json`（主练技能 `target`、`target_level`、`start_level`/`start_xp`、`fallback` 链；旧目标可能没有等级/保底）、`scheduler.json`（TUI 托管值守状态：`type`、`pid`、`host`、`launcher`、`interval_sec`、`heartbeat`、`next_run_at`、`last_run`）、`status.json`、`log.jsonl`、`summary.md`（最近一次 tick 的摘要）、`history.md`（每轮一行历史）、`tick.log`（值守 tick 子进程 stdout/stderr）、`fail.json`、`last_fail.png`、`tick.lock`（运行锁）、`hourly_reports.jsonl`（定时Agent汇报记录）、可选的 `ui_map.json`（校准覆盖）。

**脚本值守**由 `scripts/tui.js` 进程内的 `scripts/scheduler.js` 使用 Node.js 原生 `setTimeout` 驱动：打开 TUI 立即执行第一轮 tick，随后每 60 秒串行运行；关闭/退出 TUI 即停止后续 tick（按 `q` 退出会等待当前 tick 收尾）。它不使用也不创建 Windows 计划任务、`schtasks`、CMD 或 VBS。没有独立后台值守进程；重启电脑/关闭 TUI 后需要重新打开 TUI 才会继续 tick。

## 四、排障

- **缺料自愈链**：依赖由官网配方自动展开，自动节点会自动选已校准 producer playbook；只有自动节点缺货且找不到已校准生产动作时才报 `blocked/no_supply_route`，提示明确是哪一个原料/动作缺失，按 `references/plan-authoring.md` 补校准动作后自动生效。
- **`blocked/no_food_route` / `blocked/food_config`**（配置错误兜底）：自动候选为空时会回退到当前槽位的官网配方判定；只有当前槽位也没有可执行补料路线且确实缺料才告警。按提示补校准 `ui_map` 的烹饪/钓鱼动作与对应页面坐标，或检查官方配方是否仍匹配；不是往 `plans.json` 填固定 `recipes`。可先用 `node -e "const p=require('./scripts/planner'),f=require('./scripts/food_policy'); console.log(f.bestFood(require('./scripts/core').readState(),p.loadUiMap(),require('./scripts/recipe_data').loadRecipes()))"` 查看候选与排序原因。
- **`blocked/train_manual`**：目标训练要手动开始（尚未校准 playbook）。让用户按 hint 开战后脚本会自动识别 `busy_ok`；或校准出训练 playbook 后去掉 `manual`。Ranged 已改为官网数据动态选怪自动开战（不再是 manual）。
- **`blocked/fallback_config` / `blocked/fallback_playbook_missing`**：到了目标等级但保底任务缺失/无法解析/playbook 不存在。让用户重新确认保底任务并用 `set-goals <Skill> --to <level> --then ...` 覆盖；新目标由命令校验，正常不会出现。
- **`maintenance_ok`**：不是错误。表示 `supply` 保底任务的目标规则已达标，当前待命；缺料时会自动沿补料链补齐。
- **远程打不出伤害 / 只掉血 / 弹药不足**：先看 `runner.js status` 的「弹药」行——箭袋空或 `Equipment.Ammo` 不是当前武器所需弹药时角色会站着挨打。状态还会显示官方模拟的贪心选择与 XP/h；若当前选择不是想要的，看 `.runtime/recommendation.json` 的 `consumable_choice.candidates`（候选库存、等级、XP/h、ammo/h）。银行有更优可用弹药时会自动 `ranged --equip`；没有可立即装备的候选才按 `arrows` 铜箭链补齐。战斗中箭袋<200 或发现更优弹药会先 `ranged --stop`。若装弹失败看 `.runtime/last_fail.png`、`.runtime/icon_match.json`、`.runtime/icon_match_fail.png`：图标下载失败/模板缺失/分数低只记录并重试，不会盲点；搜索框要先点进输入框再用 `winio.typeText` 输入中文，且只在当前页签 面板1 内过滤。
- **自动伐木 / 采矿 / 打巨型鸡未生效**：`cutting:NormalLog`（侧栏伐木 45,504 → 普通树 砍伐 (321,306)）、`mining:CopperOre`（(45,632) → 铜矿石 (897,539)）、`ranged:Feathers`（远程 → 6 次进食 → 未选择区域 → 战斗区域页签 (850,148) → 腐化农田 (480,415) → 巨型鸡 战斗 (1702,536)）；停止分别是 `cutting --stop` (1700,928)、`mining --stop` (1695,882)、`ranged --stop` (45,244) → (1513,983)。全部已实测（存档校验到 `Woodcutting/Normal Tree`、`Woodcutting/Oak Tree`、`Mining/Copper Ore`、`Combat/Giant Chicken` 及空闲）。
- **自动开战没生效 / 选错怪 / 不切弹药**：先看 `.runtime/recommendation.json` 的 `best` 与 `consumable_choice.selected` 是否符合当前存档；再核对 `runner.js play ranged --dry-run` 与 `runner.js play ranged --equip --dry-run` 打印的动态步骤。`ranged --equip` 应含 `op:"pick_icon"`、目标 `item` 与 `expect_item`；没有这些字段说明推荐注入失败或仍是旧覆盖，查 `.runtime/tick.log` 的 `[WARN] dynamic train recommendation failed`。动态开战步骤应含一个按类别页签的 `ocr_click_any`、两个按中文区域/怪物标签滚动的 `ocr_scroll_click`；若报 OCR 滚动定位失败，检查 `.runtime/last_fail.png`、`ui_map.combat_selector` 的 OCR 区域/多次回顶次数、该版本的 `data/combat_ui_zh.json` 标签，以及页签是否已切换。当前模拟器必须经 `scripts/choose_monster.mjs` 的护甲修正后再比较候选；若 `advisor.mjs` 与 `recommend_monster.js` 结果不一致，或目标又变成高护甲怪，先核对修正是否仍生效（上游 build 变化时不能静默使用）。旧固定区域/列表下标已删除，不要恢复。官网数据更新执行 `node scripts/sync_game_data.js`；图标下载用 `node scripts/item_icons.js fetch <物品ID>`。
- **测试开战/补料流程**：`node scripts/runner.js play ranged`（或 `play fletching --item CopperArrows` / `play cutting --item NormalLog` / `play mining --item CopperOre` / `play ranged --item Feathers` 等；已战斗中重复点开弹窗会重新选怪，先确认 `status` 显示空闲）。离线决策回归：`node tests/test_planner.js`（不碰游戏，断言官网配方派生的补料链永不自锁与优选怪切换）；官网数据选怪：`node scripts/recommend_monster.js Ranged -v`。
- **重复失败 / `.runtime/fail.json`**：看 `.runtime/last_fail.png` 与 `log.jsonl` 的 detail；典型原因是窗口不是 1920×1080 无边框、UI 改版、卡片滚动位置变了、钓鱼面板因发现新"特殊物品"行数变化导致按钮下移。重复失败不再暂停自动操作，下一 tick 会继续重试；修好 playbook 后直接等下一轮或 `runner.js play <name>` 验证，成功后失败记录自动清除。
 - **摘要没有更新 / 看起来“没动”**：先运行 `node scripts/scheduler.js status` 看值守是否运行、是否 TUI 托管（`host:"tui"`）、PID/心跳/下次运行时间；未运行或心跳过期时先确认 TUI 是否打开且未被关闭（需要用户重新打开 `node scripts/tui.js`，不要尝试 `scheduler.js start`）。再看 `.runtime/tick.log`（Node 路径、`node_modules` 等错误）、`.runtime/summary.md` 的生成时间和 `.runtime/status.json` 的 `mode`/`blocked`/`last_error`。若心跳正常但动作仍为空，再按具体 playbook 错误排查；旧 Windows 计划任务已移除，不再使用 `schtasks`。
- **银行物品读不到 / 数量错位**：存档里的仓库被拆成多块互不重叠的字典：`Inventory` 主块（155 项）+ 每个自定义页签 `面板N`（当前 面板1=6、面板2=61、面板3=8、面板4=0，共 230 项 = UI 230/305）。`core.readBank` 现在解析全部并合并；旧版只读 `Inventory` 会漏掉弓/护甲等 75 项（表现为“你拥有 26 却读到 0”）。记录格式仍是 `[6B 小端数量][7-bit 长度][UTF-8 "MelvorBase:<id>"]`（数量在 ID 之前），页签块结构：`面板N` 字符串 + 19 字节头 `00 00 00 00 00 ff ff ff 7f 00 00 00 00 ff ff ff 7f 01 00` + `i32 count` + count 条记录。若某物品读不到先在仓库根执行 `node -e "console.log(require('./scripts/core').readState())"` 核对。`state['food']` 见 `references/melvor-notes.md`。
- **锁屏时也可运行**：截屏用 `PrintWindow(PW_RENDERFULLCONTENT)`、输入用 `PostMessage`，不需要解锁、不移动鼠标、不抢焦点（已在 LogonUI 锁定状态实测）。但电脑睡眠/关机时游戏停摆，`offline` 不动作。
- **自动修复与残留问题**：看 `.runtime/auto_repair.json` 的 `last_detection` / `last_repair`，`tick.log` 仍保留原始异常。`pick_icon_cell`（及旧 `pick_blue_cell`）抓图/匹配失败只记录并等待下一轮重试或人工排查，不会切到颜色猜测或固定首格盲选；非已知异常只记录并继续下一轮重试，需按上面的排障步骤人工处理。`runner.js repair` 可手动重跑预检（不会点击游戏）。
- **坐标依赖**：所有坐标基于 1920×1080 无边框窗口与 v0.11.9-alpha.7，换分辨率/改 UI 要重校准（`references/ui-playbook.md`）。
- **动作校验**：`runPlaybook` 以存档刷新为准；点击后 0.8s 内写入的存档可能还是旧状态，会继续等下一次存档再判，避免把已生效的点击误报失败。

## 五、边界

- 绝不写 `.sav`、不改游戏文件、不注入 DLL/不修改内存；只解析存档 + 向游戏窗口 `PostMessage` 鼠标/滚轮消息（窗口消息，不是代码注入）。**最终装弹/动作校验基于存档**；截图用于按官方图标模板定位待点击物品格（`pick_icon`）、校准坐标与失败排查，不能作为“装错物品仍成功”的依据。
- 选怪与姿态由官网游戏数据实时算出，无写死怪物表或姿态优先级。`choose_monster.mjs` 按目标技能、当前武器实际支持的姿态与官方经验数据给出 `out.stance`；执行层只做本地化标签映射与 OCR 点击，多姿态才有选择，单姿态跳过。Attack/Strength/Defence/Ranged/Magic 等战斗技能均已接入动态 train playbook。
- **缺料全自动、正常绝不 blocked**：所有补给规则都配了 playbook，生产依赖由官网配方自动派生（铜箭←铜箭头+无头箭；铜箭头←铜锭←铜矿；无头箭←箭杆+羽毛←打巨型鸡；箭杆←伐木；弓←原木+弓弦）。只有异常才退化为报警：游戏离线 `offline`、没写方案 `no_plan`、训练未校准 `train_manual`、食物需要补货但缺补料配置 `food_config`、官方图标未就绪 `icon_unavailable`/`consumable_ui_unavailable`、推荐与存档瞬时不一致 `consumable_choice_stale`。重复失败只记录并继续重试。
- 战斗与掉血技能进行中一般不打断（不点暂停）；例外：Ranged 箭袋弹药低于 `ammo.min` 时先 `ranged --stop` 再补箭续练；任何 supply 规则（食物、水符文等）设置 `combat_min` 且库存低于安全线时先停止当前训练，再由递归补料链补齐；食物低于 `combat_min`（默认 20）会避免耗尽阵亡。空闲时若检测到“你阵亡了”弹窗，会自动点击“重生”并继续当前目标，不会一直卡在失败重试。所有战斗技能（Attack/Strength/Defence/Hitpoints/Ranged/Magic/Prayer/Slayer）及会掉血的 Thieving/Agility 都必须配置 `kind=food` 规则。
- Magic 还必须有符文链：当前水系法术守 `WaterRune`（500/安全线100），原料 `RuneEssence` 由 WaterRune 配方自动展开（默认 ≥500）；水符文不足会先停战，再按递归依赖自动用符文精华制作水符文，精华不足会去符文精华矿脉采矿。Thieving 与 Agility 也使用同一动态选食策略并各自维护食物槽，当前算出 MoonlightMinnow（烹饪 + 月光溪流钓鱼）；Ranged 走弹药贪心守卫。
- 自动补食物会在熟食/生料达标后立即停止烹饪/钓鱼（`cooking --stop` / `fishing --stop`），不会无限消耗生料。
- 一次性真实改动（如切配方消耗材料）由用户确认了完整目标（技能 + 目标等级 + 保底任务）后才授权；未获完整目标前不要 `set-goals`，也不要跑非 `--dry-run` 的 `tick`。修改正在运行的目标同样需要重新确认完整目标并覆盖 `set-goals`。
- 规则/坐标/存档结构的细节在 `references/`：`ui-playbook.md`（坐标、锁屏技巧、校准流程）、`plan-authoring.md`（plans/ui_map/goals schema、配方表）、`melvor-notes.md`（存档格式、经验公式、远程练法要点）。

## 六、版本管理

- 本仓库即 git 仓库（`main` 分支，提交身份为仓库级配置 `bmx18 <bmx18@localhost>`，不改全局 git 配置）。
- **分支与提交规则**：可以自由 `git commit`（无需逐次确认）；但所有往远端的推送（`git push` 等）必须由用户手动确认后才能执行，未确认不得推送。提交信息格式为 `<type>: <简短描述>`，`<type>` 只能是 `feat`、`hotfix` 或 `doc`，后接冒号；描述简短，整条提交信息不超过 30 个字。所有 `git commit` 必须按语义整理并拆分：同一语义的改动（同一功能、修复或文档主题）合并为一个完整提交，不同语义的改动拆成多个提交，不混入无关改动；暂存时精确选择对应文件或片段（如 `git add <path>`），不要无差别 `git add -A`。
- 跟踪：`scripts/*.js`、`data/*.json`、`references/*.md`、`tests/*.js`、`AGENTS.md`、`README.md`、`.gitignore`、`.gitattributes`（统一 LF）。
- 忽略：`.runtime/`（运行时状态：logs/status/summary/history/last_fail.png/icon_cache）、`node_modules/`（`npm ci` 安装的 `koffi`、`sharp` 等依赖）；历史生成的 `scripts/run_tick.cmd`、`scripts/run_tick_hidden.vbs` 也已忽略，但不再参与当前流程。
- 改动 playbook / 规则 / 脚本后先跑 `node tests/test_planner.js`（离线决策回归，20 项断言），再 `git add <相关文件> && git commit -m "<type>: <描述>"`（按上面的语义拆分规则分次提交）；用 `git log --oneline` / `git diff` 回看校准历史。校准用截图留在工作区不进仓库。`scripts/game_data/` 保存从 melvor2.com 同步的官方游戏数据模块（由 `node scripts/sync_game_data.js` 刷新，随构建号更新，不手写怪物/配方表）。
