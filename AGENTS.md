# AGENTS.md

本仓库是 Melvor Idle 2（Windows）的脚本值守工作区。**脚本值守**（内部代码仍称 guard 模式）是一套目标驱动的游戏自动操作流程：只读解析本地存档，按官网游戏数据决定下一个动作，通过 `PostMessage` 操作游戏窗口，缺料时沿官网配方自动补齐；同时支持按自然语言查询进度，以及设置或修改目标。**没有 Windows 计划任务**；脚本值守由交互式 TUI（`scripts/tui.js`）进程内的 `scripts/scheduler.js` 定时器每 60 秒驱动一次，**必须保持 TUI 打开**，关闭 TUI 即停止后续 tick；独立后台/前台调度（`scheduler.js start/run`）已禁用。另有 DSH 原生的 **定时Agent汇报**，按当前分时调度检查并保存汇报（工作日高峰每 2 小时、其余含周末每 30 分钟；只看工作日/周末，不处理中国法定节假日与调休）；定时汇报只做只读巡检，不得启动 TUI、恢复值守或触发 tick。发现异常时按 `melvor-troubleshoot` skill 的排障流程检查，确认为系统设计问题后直接在本地 `main` 工作区修复并提交 Commit（不推送远端、不创建 MR）。完整使用手册见 [references/manual.md](references/manual.md)；数据结构、坐标校准与机制笔记见 [references/](references/)。

**Agent 操作入口**：所有 Melvor 操作通过仓库根目录的 CLI 脚本完成（`node scripts/runner.js ...`、`node scripts/tui.js`、`node scripts/scheduler.js status`、`node scripts/hourly_report.js ...`、`node scripts/global_report.js ...`、`node scripts/advisor.mjs ...`、`node scripts/sync_game_data.js`、`node scripts/sync_completion_data.js`、`node scripts/sync_thieving_loot.js`、`node scripts/sync_survival_data.js`）。按对应 skill 的流程执行，不要手改 `.runtime/` 或写游戏存档。

## 速览

- 仓库根目录即工作区（`main` 分支，远端 `origin`）；所有路径相对仓库根或运行时自定位。
- 仅支持 Windows。运行时为 Node.js ≥26.4.0；依赖 `koffi`、`sharp`、`@opentui/core` 见 `package.json` / `package-lock.json`，首次使用在仓库根执行 `npm ci`（安装 `node_modules/`，不入库）。`recommend_monster.js` 用当前 Node 运行 `choose_monster.mjs`；`sync_game_data.js` 和官方图标下载用 `curl`；图标下载失败时复用上次有效缓存。无构建步骤。
- 脚本值守主循环：`core.readState()` → `planner.decide()`（`data/plans.json`、`data/ui_map.json`）→ `winio.runSteps()` → 等下一次自动存档校验结果 → 写 `.runtime/`；常驻节拍由 `node scripts/tui.js` 的 TUI 进程提供，打开即立即执行首轮 `runner.js tick --quiet`，之后用 Node.js `setTimeout` 每 60 秒串行一次，每个 tick 最多 3 个动作，关闭 TUI 即停止后续 tick（退出时等待当前 tick 收尾）。**定时Agent汇报**按当前分时调度检查并保存汇报（工作日高峰每 2 小时、其余含周末每 30 分钟；只看工作日/周末，不处理中国法定节假日与调休），**只读巡检，不执行真实游戏操作，也不得恢复或启动值守**；异常时按 `melvor-troubleshoot` skill 排障、直接在本地 `main` 工作区修复并提交 Commit（不推送远端、不创建 MR）。

## 硬约束

- **自包含**：运行和开发不依赖其他 agent 宿主或其功能，不写死外部绝对路径；缺少的依赖文件必须放进本仓库。文档、代码、生成脚本与状态只用相对仓库根的路径或运行时自定位（`__dirname`/`%~dp0`），不得硬编码盘符或用户目录。
- **只读游戏**：绝不写 `.sav`、改游戏文件、注入 DLL 或改内存；只解析存档并向游戏窗口 `PostMessage`。最终动作校验基于存档；截图用于按官方道具图标定位候选物品格、坐标校准和失败排查。
- **技能经验解析按固定顺序**：存档内 `Experience` 字段有重复/非技能副本，`core.readSkills()` 必须按 `SKILL_ORDER` 的 25 项技能连续块顺序取值，忽略后续重复或非顺序命中；不能无条件覆盖同名技能。解析结果的等级合计必须能与存档头 `TotalLevel` 对齐。目标未完成却因脏数据误入后续保底时，planner 先停止误入的保底动作并恢复当前目标，不依赖 `interrupt_unrelated=true`。
- **目标必须完整**：用户要求练级、启动或修改 guard 模式时，练级目标必须先确认三件事：主练技能、目标等级（`--to`，且高于当前等级）、达标后的保底任务（`--then`，至少一个）；缺任一项时 `node scripts/runner.js set-goals` 会拒绝写入。数量型目标（`--kill <Monster>:<count>`、`--produce <Skill>:<item>:<count>`）必须确认怪物/物品与正整数数量，可独立作为主目标（`--then` 可选），也可作为 `--then kill:...` / `produce:...` 阶段。不要替用户臆造目标或保底，先问清楚。保底链可用 `skill:<Skill>:<level>` 继续练另一个技能，但最后一环必须是 `playbook:<name>`、`supply:<Skill>:<rule>` 或有限数量目标 `kill`/`produce`；不能把“再练一个技能”当作最终保底。数量完成判定：击杀数取存档 `CombatEnemyKilled` 统计解析出的 `monster_kills`，制作数取银行库存差值；主数量目标起点在设置时记录，保底数量阶段起点在首次成为当前阶段时由 tick 固化。
- **保底执行**：达到目标等级后由 `planner.resolveGoal()` 自动进入保底阶段，并先用该技能的 `train.stop_playbook` 停掉仍在进行的旧训练。`playbook` 保底持续执行该任务；`supply` 保底沿现有补料链维持该规则（达标时 `maintenance_ok` 待命）；`kill` 阶段复用指定战斗技能的动态 playbook，并只允许官方模拟器评估目标怪物（`monster_ids`），食物/弹药/整套配装安全逻辑不变，无法定位目标时 `blocked/kill_unavailable`；`produce` 阶段用该技能已校准的产出动作，原料按该物品官网配方自动补，官网等级门槛运行时校验（不足 `blocked/produce_unavailable`）；有限数量阶段没有后续保底时满足后进入 `goal_done`（若动作仍在跑先发 stop）。旧目标（`goals.json` 中没有 `target_level`/`fallback` 且不是 `kill`/`produce`）仍按原逻辑无限训练，保持兼容；技能目标必须带等级与保底。
- **进度查询**：先用 `node scripts/runner.js status`（机器可读加 `--json`）读取当前动作、当前阶段（技能等级与 XP 进度 / 击杀进度 `progress/count` / 制作进度 `progress/count`）、已完成阶段、技能总等级进度（`save_progress`，仅官方六项完成度的 Skills 项，不等于六项总完成度）、判定与补给水位，再回答用户“现在在干嘛 / 进度多少”，不要靠猜。用户**明确说“看全局状态 / 全体技能等级 / 游戏完成度”或类似话语**时，按 [references/report-template-global.md](references/report-template-global.md) 的按需模板运行 `node scripts/global_report.js render` 并只输出其正文；该模板独立于五字段汇报，不保存到 `.runtime/hourly_reports.jsonl`，也不用于定时任务。
- **汇报触发**：只要用户要求“汇报/报告当前状态”（包括新会话直接说“汇报目前的状态”），必须按 `melvor-report` skill 与 [references/hourly-report.md](references/hourly-report.md) 的完整流程执行：先用 `node scripts/hourly_report.js context` 取上下文，必要时用 `node scripts/runner.js status` 核实，再用 `node scripts/hourly_report.js save --summary ...` 保存；最终回复只输出与已保存内容完全一致的五字段正文，不写自由格式摘要或额外说明。仅询问“现在在干嘛 / 进度多少”时才按进度查询直接回答。“看全局状态”等类似话语走上面的独立按需模板，不是五字段汇报。
- **定时Agent汇报调度偏好（用户明确要求，长期有效）**：只按星期区分工作日（周一至周五）与非工作日（周六、周日），**不处理中国法定节假日与调休**，不要安装或依赖 `dsh-cn-workday-schedule` 等节假日插件。时区 `Asia/Shanghai`；工作日 `09:00–12:00`、`14:00–18:00` 为高峰，每 2 小时一次（`09:00`、`11:00`、`14:00`、`16:00`）；其余时间（含周末全天）为空闲时段，每 30 分钟一次，`12:00`、`18:00` 起按空闲处理。DSH 单条定时任务只能有一条 RRULE，因此拆成多条原生任务实现（当前 3 条：空闲时段基准、周末白天、工作日高峰）；改动须有用户明确指示。
- **数据驱动与自动依赖**：不写死怪物表/等级阈值/训练 NPC；Ranged 训练必须用 `ranged`。动态战斗推荐必须比较所有已解锁 `CombatArea`（`recommend(..., {})`，覆盖普通战斗区域、屠杀区域、黑暗区域和任务区域），并按当前武器类型实际允许的姿态计算；不得再限制到旧的两个区域，也不能无视武器类型选姿态。Thieving 的目标参数来自官网 `scripts/game_data/thieving.json`，按当前等级、工具带/观测隐匿等状态计算期望 XP/h，只在实际已校准的 UI 动作中选优；训练目标优先从 `ThievingItemGained` 尚未集齐该目标全部掉落表物品的已校准可用目标中选期望 XP/h 最高者（没有未集齐目标时回退到全体已校准可用目标的最优）。掉落表由 `scripts/sync_thieving_loot.js` 从已安装游戏包生成到 `scripts/game_data/thieving_loot.json`，由 `core.readState()` 解析 `thieving_item_gained`；`plans.json` 禁止写 `train_exclude`，也不要为动态训练固定 `train.action_id`。`plans.json` 禁止手写 `needs` 或食物 `raw`；依赖由 `recipe_data.expandRecipeGraph()` 从官网 `scripts/game_data/recipes.json` 递归展开，缺失中间节点自动生成；依赖结构只由官网配方决定，不受 UI 校准影响，`ui_map` 已校准动作仅在展开后由 `bindSupplyProducers()` 作为执行层绑定 producer playbook，再由 `deriveSupplyNeeds()` 连边。**配方型训练耗材也不手写**：planner 用当前将执行的训练动作（官方 `skill_actions.json` 的等级/XP/h 选优结果，或显式 `train.item`）经 `recipeForAction()` 找官网配方，自动生成直接输入种子（阈值=原料数量×`train.supply_batches`，默认 60）再递归展开；Fletching、Smithing、Cooking 已清空手写材料清单，Fletching、Smithing、Runecrafting、Crafting、Herblore、Hunting、Beastcrafting 已去掉固定 `train.item`。官方缺 `action_ms` 的技能（Herblore、Hunting）暂以每次动作 XP 排序；只有 Fishing（饵料约束）与 Agility（无官方动作表）仍保留固定 `train.item`。若当前等级没有任何已校准且达标动作，planner 明确返回 `blocked/train_unavailable`，不反复抛异常。**装备集合也不手写**：补给规则支持 `items_from` 官方选择器，如 Ranged 的 `weapon:Bow` 由 `weapon_types.idsOfType()` 从官网战斗物品数据取全部 Bow；规则不再手写弓名、playbook 或 `action_match`，缺弓时由配方图绑定首个已校准的生产者。`plans.json` 只保留战斗/食物等确实无法从训练配方推导的直接消耗种子和阈值覆盖，**不要逐项枚举中间产物**；找不到已校准生产动作的节点只标 `ui_uncalibrated`（执行层状态，校准可后补），依赖节点与边仍完整保留，只有真正缺货时才报出阻塞原因。商店商品表不是配方，不能用来推导依赖。
- **消耗品贪心、整套配装切换**：消耗品（当前已校准 Ranged 的弹药槽）由官网模拟器在“当前已拥有且等级达标”的候选中按目标技能 XP/h 贪心选择；库存为 0 或等级不够的候选被排除，平局取更低消耗。银行有更优候选时，即使箭袋高于 `ammo.min` 也先执行 `ranged` 的 stop 动作再切换；箭袋低于 `ammo.min` 且当前候选无法续装时选下一个可装候选。装弹必须通过官方图标模板匹配选中精确物品格，并由存档校验 `Equipment.Ammo == expect_item`、数量增加、其他装备槽不变。武器、工具、护甲等非消耗装备不逐个切换；战斗训练需要时只允许按 `data/ui_map.json → loadouts` 的 UI 模板整套切换「射手/战士/法师」配装（用 OCR 动态识别目标配装名，不写死下拉行号，切换后用存档武器类型校验结果），模板缺失或校验失败时阻塞，不能盲点其他装备。`equip_item`/`equip_playbook` 只是无动态推荐时的安全回退；不能把不同箭种混入同一个补给统计里冒充目标物品。
- **用户人工约束（不可移除）**：用户明确要求“不自动更换单件武器、护甲、饰品”。可以自动切换整套 `loadout`（射手/战士/法师），可以自动选择并装填 Ranged 弹药，也可以自动切换食物槽；但任何脚本都不得新增或执行单件武器/护甲/饰品替换。当前自动装备仅两条路径：`ui_map.loadouts` 整套配装切换与 `playbook.equip` 的弹药装填（`expect_ammo:true`）；修改策略时必须保留，不能把这条人工约束当作可优化项删除。
- **战斗与掉血技能必须有食物安全逻辑**：Attack/Strength/Defence/Hitpoints/Ranged/Magic/Prayer/Slayer 全部战斗技能，以及会掉血的 Thieving、Agility，其 `data/plans.json → skills.<Skill>.supplies` 必须配置 `kind:"food"` 规则，含 `min`、`raw_min` 与 `combat_min`。训练中熟食低于 `combat_min` 时必须先停止当前目标，沿官网配方烹饪/钓鱼补足后再恢复训练；空闲检测到“你阵亡了”弹窗必须自动点击“重生”，不能因弹窗或失败一直卡在空闲。新增会掉血的技能时同时补食物规则和回归断言。
- **生存门槛（所有掉血技能）**：任何可能受伤的自动训练都必须先通过 `scripts/survival_policy.js`：单次最大伤害严格低于自动进食阈值（默认 `Hitpoints` 等级 ×10 ×25% 取整），且对应食物槽的成品数量覆盖至少 `data/survival.json` 的 `min_food_minutes`（默认 3 分钟）按预计消耗速度算出的储备。战斗只接受官方模拟器 `canIdle===true`（`idleVerdict==='safe'`）且食物足够的怪，**不得回退到不安全怪**；盗窃只选官方 `ThievingRecipe.Damage` 低于阈值的已校准目标；灵巧按官方 `AgilityObstacle.Damage` 校验路线（`ui_map` 灵巧动作用 `path_id` 关联）。食物低于动态安全线先停止训练补料。伤害数据由 `scripts/sync_survival_data.js` 从已安装游戏包生成到 `scripts/game_data/survival.json`，不得手改。Slayer 的固定任务怪跳转无法在开战前验证时默认阻塞（`block_unverified_combat`）。
- **食物动态选食**：食物规则只声明 `selection:"auto"` 与阈值，禁止写死 `recipes`、`action_match` 或 `raw`。`scripts/food_policy.js` 从官网 `food.healing`/`bonuses`、当前 Cooking/Fishing 等级、已校准的烹饪/钓鱼动作和银行库存计算可稳定补给的候选，按疗效降序选优；只有没有可持续候选时才使用库存只够消耗的食物。规划结果区分 `food`（计算出的目标）与 `slot_food`（存档实际槽），并带 `healing`、`selection_reason`、`food_candidates`。钓鱼动作必须显式选择地点卡、子钓点再开始，不能依赖上次子钓点。**烹饪动作必须显式恢复类别与滚动位置**：烹饪页会记住上次类别和配方列表滚动位置；当前四个已校准动作都在「基础食物」类别，必须先点该类别 **(269,194)**、在配方列表 **(800,500)** 滚轮 `+20` 回顶，再点各自配方卡和「制作」。不得假设页面停在基础食物；否则页面停在「中级食物 / 草莓蛋糕」时会反复启动错误配方，导致补料死循环（2026-12-29 修复）。
- **自动切换食物槽**：空闲或正在训练目标时，若 `slot_food !== food`，planner 输出 `food_select`（模板在 `ui_map.food_select`，按 combat/Agility/Thieving 页面分别校准），搜索官方中文食物名、选择后等待存档校验 `core.selectedFood()`。战斗与 Agility 槽位的人工切换已验证并落盘，Thieving 模板已定位面板但尚待人工切换复验；新增掉血技能时必须同时提供对应模板和回归。运行期间若正在烹饪/钓鱼的动作不符合当前动态目标，先停止错误补料再按 `cook_action_match`/`fish_action_match` 重做。
- **战斗消耗品同样要有安全守卫**：Ranged 走 `ammo` 守卫；Magic 必须守当前法术的符文消耗（当前水系法术为 `WaterRune`，`min:500`、`combat_min:100`）。`RuneEssence` 由官网 WaterRune 配方自动展开，不需要手写中间规则，但必须保留已校准的 `runecrafting:WaterRune` 与 `mining:RuneEssence` 生产动作。普通 supply 规则同样支持 `combat_min`：低于安全线先停止当前训练，再走递归补料链，不能空耗消耗品。新增会消耗库存的战斗技能时必须补同类规则与测试。
- **运行态不手改**：`.runtime/` 为运行时生成物（校准用 `.runtime/ui_map.json` 除外），已 gitignore；`.runtime/scheduler.json` 记录 TUI 托管值守的 PID、`host:"tui"`、`launcher`、心跳、上次结果与下次运行时间。
- **坐标脆弱**：所有点击坐标基于 1920×1080 无边框窗口与 Melvor Idle 2 `v0.11.9-alpha.7`；分辨率/UI/版本变化需重新校准（见 `references/ui-playbook.md`）。**战斗姿态由官方数据动态计算，配置里不得写死候选顺序、优先级或固定坐标**：`choose_monster.mjs` 按目标技能、当前武器允许的姿态与官方数据选出 `out.stance` 并返回 `weapon_stances`；执行层只在 `ui_map.combat_stance` 校准区域按 `data/combat_ui_zh.json.stances` 把该姿态 ID 映射成界面标签做 `ocr_click`。武器只支持单一姿态时无需点击；多姿态但没有标签映射时直接失败。旧的 `train_stance_texts`/`train_stance_xy` 已删除；旧 `[448,755]` 在 Steel2HSword 下实际是「格挡」，不能恢复。**开战区域/怪物也不按官方数组下标点坐标**：游戏 UI 的区域卡片顺序、锁定卡高度和滚动位置都会变化；必须用 `ui_map.combat_selector` 校准的页签/列表 OCR 区域、先多次滚到顶，再按 `data/combat_ui_zh.json` 的本地化标签滚动查找并用 `ocr_scroll_click` 进入，OCR 找不到时关闭弹窗并报错，不能盲点。OCR 行可能带前导图标/标点（如「，刺痛之巢」），`prefix` 匹配会先剥离前导装饰再锚定开头，避免「树人」误命中「橡树人」。
- **战斗模拟器护甲修正（不可删）**：当前同步的上游站点模块 build `27559172` 在伤害函数里把护甲减法条件写反（命中高于护甲时不减、低于护甲时才减），会让树人等高护甲怪的经验被高估数倍；`scripts/choose_monster.mjs` 在加载时仅在内存中把 `t>=i?t:t-i` / `o>=i?o:o-i` 改为 `t-i` / `o-i`，不改 `scripts/game_data/` 生成文件；若未来构建出现无法识别的同类 `>=i?` 表达式会直接报错，必须重新核对护甲模型后才能推荐。该修正同时影响 `recommend_monster`、`advisor` 和守卫的目标选择，不能为了“对齐上游”而移除。
- **动作校验**：点击后 0.8 秒内写入的存档可能仍是旧状态，必须等下一次自动存档再判定，不能“首帧即失败”。
- 改决策/规则/playbook/脚本后先跑 `node tests/test_planner.js`；校准截图不入库。

## 常用命令（仓库根）

| 目的 | 命令 |
|---|---|
| 离线决策回归（必跑） | `node tests/test_planner.js` |
| 顾问回归 | `node tests/test_advisor.mjs` |
| 只读判定预演 | `node scripts/runner.js tick --dry-run` |
| 自动修复预检（不点击游戏） | `node scripts/runner.js repair` |
| 打开 TUI 即启动值守；退出（q）即停止 | `node scripts/tui.js`（Windows Terminal，Node ≥26.4.0；立即执行首轮 tick） |
| 查看脚本值守状态 | `node scripts/scheduler.js status`（独立 `start`/`run` 已禁用；`stop` 仅用于清理旧版独立进程） |
| 切换整套配装（射手 / 战士 / 法师） | `node scripts/runner.js loadout <配装名> [--dry-run]` |
| 查看进度/当前动作（机器可读加 `--json`） | `node scripts/runner.js status` |
| TUI 值守观察台（托管值守的唯一入口） | `node scripts/tui.js` 或 `npm run tui`（详见 `references/tui.md`） |
| 单个 playbook 预演 | `node scripts/runner.js play <name> --dry-run` |
| 单次真实执行（用户明确要求） | `node scripts/runner.js tick` / `node scripts/runner.js play <name>` |
| 同步官网游戏数据（`--force` 强制） | `node scripts/sync_game_data.js` |
| 官网数据选怪评估 | `node scripts/recommend_monster.js Ranged -v` |
| 某技能当前最有效率 + 下一个进阶阈值（只读） | `node scripts/advisor.mjs <Skill> --json` |
| 设置目标（练级：技能 + 目标等级 + 保底任务） | `node scripts/runner.js set-goals <Skill> --to <level> --then <fallback> [--interrupt]` |
| 设置数量目标（击杀/制作） | `node scripts/runner.js set-goals --kill <Monster>:<count> [--then ...]` / `--produce <Skill>:<item>:<count> [--then ...]` |
| 读取定时汇报上下文 | `node scripts/hourly_report.js context` |
| 保存定时汇报 | `node scripts/hourly_report.js save --summary "<汇报正文>"` |
| 按需全局状态（全体技能等级 + 官方六项完成度，只读） | `node scripts/global_report.js render`（机器读取用 `context`） |

`--then` 格式（可重复，按顺序组成阶段链）：`playbook:<name>`（持续执行该任务）、`supply:<Skill>:<rule>`（维持某条补料规则）、`skill:<Skill>:<level>`（再练一个技能，后面必须继续跟 `--then`）、`kill:<Monster>:<count>`（可写成 `kill:<Skill>:<Monster>:<count>` 指定战斗技能）、`produce:<Skill>:<item>:<count>`（可省略技能写成 `produce:<item>:<count>` 自动匹配已校准生产者）。最后一环可以是 `playbook`/`supply` 持续任务，也可以是 `kill`/`produce` 有限数量目标；`skill` 不能作为最后一环，`playbook`/`supply` 只能在最后一环。数量目标可直接作主目标：`set-goals --kill Golbin:100 [--then ...]`、`set-goals --produce Fletching:ArrowShaft:500 [--then ...]`（不能再给技能名或 `--to`；无 `--then` 时完成后 `goal_done` 待命）。示例：

```
node scripts/runner.js set-goals Ranged --to 60 --then playbook:cutting:NormalLog
node scripts/runner.js set-goals Ranged --to 60 --then supply:Ranged:arrows
node scripts/runner.js set-goals Ranged --to 60 --then skill:Fletching:40 --then playbook:ranged:Feathers
node scripts/runner.js set-goals --kill Golbin:100
node scripts/runner.js set-goals Ranged --to 60 --then kill:Golbin:100 --then playbook:cutting:NormalLog
node scripts/runner.js set-goals --produce Fletching:ArrowShaft:500 --then supply:Ranged:arrows
```

副作用：`tick`/`play` 不带 `--dry-run` 会实际点击游戏；`set-goals` 覆盖目标并清失败计数；打开 TUI 会立即托管值守并执行第一轮 tick，之后每 60 秒自动执行，关闭 TUI 即停止后续 tick（退出时等待当前 tick 收尾）。这些只在用户明确要求且目标确认后执行；只读排查用 `--dry-run`/`status`/`scheduler.js status`。定时Agent汇报不再自动恢复值守。所有调度都是 TUI 进程内定时器，不使用也不创建 Windows 计划任务。

## 代码地图

| 文件 | 职责 |
|---|---|
| `scripts/scheduler.js` | 值守调度库与状态查询：Node.js 原生每分钟定时、PID/心跳/子进程管理、退出等待；独立 `start`/`run` 已禁用，`stop` 仅清理旧版独立进程 |
| `scripts/tui.js`、`scripts/tui_*.mjs` | TUI 值守观察台与唯一调度宿主：打开即托管值守（立即首轮 tick，之后每 60 秒）、退出时停止调度并等待当前 tick；六区摘要/详情、键盘/鼠标与定时刷新；不改目标、不执行单轮 playbook、不点击游戏窗口 |
| `scripts/runner.js` | CLI、单轮 tick 循环与校验、失败计数、状态/摘要 |
| `scripts/ui_ocr.js`、`scripts/ui_ocr.ps1` | Windows 自带中文 OCR：动态识别下拉菜单、战斗类别页签、区域/怪物卡片标签（支持去前导装饰的前缀匹配与包含匹配） |
| `scripts/hourly_report.js` | 定时汇报上下文（`context`）与汇报保存（`save`），只读/只追加 `.runtime/hourly_reports.jsonl` |
| `scripts/global_report.js`、`scripts/completion.js` | 按需的“全局状态”汇报（全体 25 项技能等级 + 官方六项完成度）；只读解析存档组件，用 `scripts/game_data/completion.json` 计算，不写运行态 |
| `scripts/sync_completion_data.js` | 从已安装游戏的 `MelvorBase.json` 生成 `scripts/game_data/completion.json`（完成度分母、精通公会任务与条件元数据）；只读游戏包，不写游戏目录 |
| `scripts/sync_thieving_loot.js` | 从已安装游戏的 `MelvorBase.json` 生成 `scripts/game_data/thieving_loot.json`（每个盗窃目标的 common/rare/completion 掉落表）；只读游戏包，不写游戏目录 |
| `scripts/sync_survival_data.js` | 从已安装游戏的 `MelvorBase.json` 生成 `scripts/game_data/survival.json`（盗窃目标伤害与灵巧障碍伤害）；只读游戏包，不写游戏目录 |
| `scripts/survival_policy.js` | 统一的生存门槛：自动进食阈值、单次最大伤害限制、食物安全储备估算，供盗窃、灵巧与战斗选怪共用 |
| `scripts/self_repair.js` | 按需 tick 的日志预检、官方图标装弹方案恢复（禁止固定首格盲选和旧蓝格启发式） |
| `scripts/planner.js`、`scripts/recipe_data.js` | 决策与递归补料；从官网配方推导依赖 |
| `scripts/food_policy.js` | 动态选食：官网食物疗效 + 当前等级 + 已校准烹饪/钓鱼动作 + 库存，计算目标食物与候选 |
| `scripts/skill_playbook_driver.js` | 技能级 playbook 解析：按 intent/item + 官网数据 + 存档等级/工具带解析为具体动作、停止或装弹模板；不固定训练 NPC |
| `scripts/thieving_policy.js` | 盗窃策略层：官网目标/装备数据 + 当前存档工具带/隐匿计算期望 XP/h；优先选战利品未集齐的已校准目标（`thieving_loot.json` + `thieving_item_gained`），全齐时回退纯效率最优（无固定 NPC） |
| `scripts/ui_templates.js` | 运行时 UI 模板缓存：成功后增量采样、缓存优先匹配、缺失/低分回退到已校准坐标；不决定训练目标，也不缓存随武器重排的战斗姿态按钮（姿态由求解器动态给出的 `out.stance` 经本地化映射后 OCR 点击） |
| `scripts/core.js`、`scripts/winio.js` | 只读存档解析（含技能工具带）；窗口截图、后台输入与图标选格 |
| `scripts/item_icons.js` | 官方道具图标下载、构建号/有效期缓存、多尺度 RGBA 模板匹配 |
| `scripts/game_data_driver.js`、`recommend_monster.js`、`choose_monster.mjs` | 官网数据评估怪物与消耗品候选；`choose_monster.mjs` 加载时内存修正上游护甲减伤公式；按 OCR 本地化标签动态生成开战/装弹 playbook |
| `scripts/sync_game_data.js` | 同步官网游戏数据/配方/技能计算器动作表（`skill_actions.json`）及盗窃目标/工具带加成（`thieving.json`）；`scripts/game_data/` 为生成文件，不手改 |
| `scripts/advisor.mjs` | 只读计算某技能当前最优动作/怪物与唯一的下一个进阶阈值（战斗走官方模拟器，其余走官网技能动作表） |
| `data/plans.json`、`data/ui_map.json`、`data/skills.json` | 方案/阈值、playbook 步骤、技能元数据 |
| `tests/test_planner.js`、`tests/test_advisor.mjs`、`tests/test_tui.mjs` | 离线决策回归、效率顾问回归、TUI 数据/无头界面回归 |
| `references/` | 完整手册、定时Agent汇报模板、配置说明、坐标校准与存档/机制笔记 |

## 修改指引

- 决策改 `scripts/planner.js`，同步在 `tests/test_planner.js` 加断言。
- 补给规则/阈值改 `data/plans.json`：禁止 `needs`/`raw`，配套 playbook 必须在 `data/ui_map.json`；详见 `references/plan-authoring.md`。
- UI/playbook 改 `data/ui_map.json`（`playbooks` 只保留技能级条目；具体动作/停止/装弹模板放在该技能条目的 `actions`/`stop`/`equip` 内；`actions.<id>.observe` 是可选的运行时模板观察区域，只服务采样/匹配）；本地校准可用 `.runtime/ui_map.json` 覆盖；坐标流程与模板缓存见 `references/ui-playbook.md`。
- 配装切换改 `data/ui_map.json → loadouts`（`weapon_kind` + 动态 `ocr_click` 目标名与区域）；战斗 playbook 用 `loadout` 字段声明所需配装，切换结果由武器类型校验，不写死「第几个」下拉项。
- 新技能在 `plans.json` 添加 `skills.<Name>`（`train` + `supplies`）；不能自动化的标 `manual: true` 并写 `hint`。
- 官网数据用 `node scripts/sync_game_data.js` 更新，不手写怪物/配方/经验表。完成度元数据用 `node scripts/sync_completion_data.js --game "<Melvor Idle 2 安装目录>"`（或 `--melvorbase <MelvorBase.json>`）从游戏包生成，不手改 `scripts/game_data/completion.json`；盗窃掉落表用 `node scripts/sync_thieving_loot.js --game "<安装目录>"`（或 `--melvorbase <MelvorBase.json>`）生成到 `scripts/game_data/thieving_loot.json`。游戏更新后两者需重新生成。
- 摘要/状态在 `scripts/runner.js` 的 `buildSummary`/`appendHistory`/`refreshDecisionView` 维护：`.runtime/summary.md` 每轮覆盖，`.runtime/history.md` 追加并保留最近 500 行。
- Git：可自由 `git commit`；消息为 `<type>: <简短描述>`（`type` 仅 `feat|hotfix|doc`，整条 ≤30 字）。按语义拆分提交，精确暂存（不要无差别 `git add -A`），不混入无关改动。**所有远端推送（`git push` 等）必须由用户手动确认后执行。** 定时Agent汇报中的自动修复只做本地 `git commit` 到 `main`，不推送任何分支、不创建 MR；排障流程直接修复时同样只做本地 commit，不执行 push。

## 仓库 skills（独立操作入口，自动加载）

| Skill | 职责 |
|---|---|
| [melvor-status](.agents/skills/melvor-status/SKILL.md) | 只读查询当前状态与进度；明确“看全局状态”时输出独立的全体技能等级+游戏完成度模板（不保存汇报） |
| [melvor-report](.agents/skills/melvor-report/SKILL.md) | 定时Agent汇报、异常排障、本地 main 修复与 Commit；只读巡检，不恢复值守 |
| [melvor-goals](.agents/skills/melvor-goals/SKILL.md) | 设置/修改/清空脚本值守目标（不启停脚本值守） |
| [melvor-scheduler](.agents/skills/melvor-scheduler/SKILL.md) | 通过打开/退出 TUI 启停值守、查看状态（无独立后台调度） |
| [melvor-run](.agents/skills/melvor-run/SKILL.md) | 用户明确要求时执行单轮真实 tick/playbook/截图 |
| [melvor-troubleshoot](.agents/skills/melvor-troubleshoot/SKILL.md) | 预演与异常排障；确认系统设计问题后直接修复并本地 commit（不推送） |
| [melvor-playbook](.agents/skills/melvor-playbook/SKILL.md) | 方案/playbook/配置/代码维护与离线回归 |
| [melvor-game-data](.agents/skills/melvor-game-data/SKILL.md) | 官网游戏数据、配方与技能动作表同步 |
| [melvor-advisor](.agents/skills/melvor-advisor/SKILL.md) | 给定目标计算当前最优动作/怪物与唯一的下一个进阶阈值 |

分工边界：status 只做实时状态问答；report 负责定时Agent汇报、排障、本地 `main` 修复与 Commit（只读巡检，不恢复值守）；troubleshoot 负责只读排障与预演，确认系统设计问题后直接修复并本地 commit（不推送）；goals 只管理目标生命周期（设置/修改/清空）；scheduler 只管理 TUI 值守的打开/退出与状态；run 只在用户明确要求时做单次真实执行；playbook 只维护方案/playbook/配置/代码并跑离线回归；game-data 只同步官网数据与动作表；advisor 只计算给定目标的效率与下一个进阶阈值。跨领域需求转交对应 skill，不在多个 skill 重复实现。

## 相关文档

- [references/manual.md](references/manual.md)：完整使用手册（判定、补给树、排障）
- [references/plan-authoring.md](references/plan-authoring.md)：配置 schema 与配方
- [references/ui-playbook.md](references/ui-playbook.md)：坐标与校准
- [references/melvor-notes.md](references/melvor-notes.md)：存档格式与游戏机制
- [references/hourly-report.md](references/hourly-report.md)：定时Agent汇报、异常排障与本地修复 Commit 流程（DSH 原生分时调度）
- [references/dsh-scheduled-task.md](references/dsh-scheduled-task.md)：定时Agent汇报与异常自修复提示词副本
- [references/report-template.md](references/report-template.md)：定时Agent汇报模板
- [references/report-template-global.md](references/report-template-global.md)：按需全局状态模板（仅在明确要求“看全局状态/全体技能等级/游戏完成度”时使用）
