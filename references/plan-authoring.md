# 方案与 playbook 数据结构

三个文件共同决定脚本值守行为：

| 文件 | 作用 | 谁写 |
|---|---|---|
| `.runtime/goals.json` | 主目标 + 阶段链（技能等级 / 击杀数量 / 制作数量 / 持续任务） | `runner.js set-goals <技能> --to <等级> --then <保底>`（数量目标用 `--kill` / `--produce`） |
| `.runtime/scheduler.json` | 脚本值守状态：PID、周期、心跳、上次结果、下次运行时间、`host`/`launcher` | TUI 托管调度（`tui.js` 进程内的 `scheduler.js`） |
| `data/plans.json` | 每个技能：耗材水位规则 `supplies[]` + 训练动作 `train` | 技能自带，按需扩充 |
| `data/ui_map.json` + `.runtime/ui_map.json` | 操作步骤（点击/滚轮序列） | 技能自带，校准后覆盖 |

`tick` 每轮还会写 `.runtime/summary.md`（现状摘要，覆盖）与 `.runtime/history.md`（一行/轮，保留最近 500 行）；脚本值守启动 tick 子进程，子进程标准输出/错误追加到 `.runtime/tick.log`。

## 技能级 Playbook 架构（2026-12-28）

- `data/ui_map.json → playbooks` 只放**每个技能一个高层 playbook**：`cutting`（Woodcutting）、`mining`、`fishing`、`cooking`、`smithing`、`fletching`、`thieving`、`ranged`。不再把 `cut_NormalLog` / `cut_OakLog` / `cook_Perch` 这类单个产物或单个动作当独立 playbook。
- 每个技能 playbook 内部包含：`handler`、`skill`、`expect_entity`、`actions`（键=官网 `skill_actions.json` 的 action id，条目含 `item` 产出、`label`、`match`、`steps`）、`stop`（停止模板），`ranged` 另有 `equip`（基础装弹模板）。
- 运行时由 `scripts/skill_playbook_driver.js` 解析：planner 只产出高层动作请求 `{playbook:'cutting', intent:'produce', item:'MapleLog'}` / `{playbook:'thieving', intent:'train'}` / `{intent:'stop'}` / `{playbook:'ranged', intent:'equip', item:'IronArrows'}`。driver 再根据 `skill_actions.json` 的官网动作表与存档等级/目标物品选择具体模板并生成点击步骤。
- `intent:'train'` 且 plan 未指定 `item`/`action_id` 时，driver 从该技能**已校准的 actions** 中按官网等级门槛与数据自动选最优。普通技能按 `skill_actions.json` 的 XP/h（无 `action_ms` 时按 XP/次）；Thieving 使用 `scripts/game_data/thieving.json` 的目标感知/间隔/XP/阶段数/眩晕，结合当前存档等级 + 盗窃工具带加成（`scripts/thieving_policy.js`）计算期望 XP/h。**没有 `train_exclude`，也没有固定 NPC**；`actions` 只是能力清单（已校准可点击的 UI 模板），不参与“谁最优”的配置。`intent:'produce'` 则按 `item` 精确匹配模板。未校准的动作目标会明确失败，不会盲点。
- 保底语法：`--then playbook:<name>` 或带目标 `--then playbook:<name>:<item>`，例如 `playbook:cutting:MapleLog`（写入 goals 的 `playbook:"cutting", item:"MapleLog"`）。
- 覆盖现状：`plans.json` 覆盖全部 25 个技能；自动主练 23 个（`Attack`/`Strength`/`Magic`/`Ranged`/`Defence`/`Hitpoints`/`Prayer`/`Slayer`/`Fletching`/`Smithing`/`Thieving`/`Woodcutting`/`Mining`/`Fishing`/`Cooking`/`Firemaking`/`Astrology`/`Agility`/`Crafting`/`Runecrafting`/`Herblore`/`Beastcrafting`/`Hunting`），其余 2 个（Farming、Ranching）标 `manual: true` 并带 `hint`，在空闲时明确返回 `blocked/train_manual`，不会假装自动。Attack/Strength 的 `attack`/`strength` 要求当前 Weapon 为近战武器，Magic 的 `magic` 要求 Staff/Wand；运行时按官方武器数据校验类型，并按 `ui_map.json → loadouts` 的 OCR 模板自动整套切换到对应配装。Farming 的单次收获+补种 playbook 已验证但因作物成长周期保持 manual；Ranching 为被动每小时产出，按用户确认不建训练 playbook。

## goals.json（主练技能 + 目标等级 + 保底任务）

```json
{
  "target": "Ranged", "label": "远程",
  "target_level": 60, "start_level": 32, "start_xp": 12345.67,
  "created": "2026-12-27 13:10:00", "interrupt_unrelated": false, "note": "",
  "fallback": {"type": "playbook", "playbook": "cutting", "item": "NormalLog", "label": "伐木（技能级 playbook）·普通树（NormalLog）"}
}
```

- `target` 只有一个主练技能英文名；改目标用完整 `set-goals` 覆盖（旧字段 `targets: [...]` 仅作兼容读取第一项）。
- `target_level` 必须显式给出且在成功后高于当前等级（游戏等级上限 99）；`start_level`/`start_xp` 是设置目标时的快照，用于计算 XP 进度百分比。
- 技能目标的主阶段是技能等级；此外主目标还可以是数量型（`goal_type:"kill"` 或 `"produce"`）。数量型目标字段：

```json
{"target": "Attack", "goal_type": "kill", "monster": "Golbin", "monster_name": "Golbin",
 "target_count": 100, "start_count": 207, "label": "击杀 哥布林（Golbin）×100", "fallback": null}
```

```json
{"target": "Fletching", "goal_type": "produce", "item": "ArrowShaft",
 "target_count": 500, "start_count": 2819, "label": "制作 ArrowShaft ×500（Fletching）", "fallback": null}
```

  - `target` 是执行所用的技能：`kill` 用该技能的动态战斗 playbook（`Attack`/`Strength`/`Defence`/`Ranged`/`Magic`），`produce` 用该技能已校准的生产动作；`start_count` 是阶段起点快照（主目标在设目标时记录；作为保底的数量阶段先写 `null`，首次成为当前阶段时由 tick 固化）。
  - `kill` 完成判定：存档 `CombatEnemyKilled` 中该怪累计击杀 − `start_count` ≥ `target_count`；执行时只允许官方模拟器评估该怪物，并按当前武器/技能整套切换配装、食物与弹药安全逻辑照旧。
  - `produce` 完成判定：银行库存 `bank[item]` − `start_count` ≥ `target_count`；原料由该物品的官网配方自动推导（种子批次数取 `min(train.supply_batches, target_count)`），官网动作等级门槛运行时校验。
- `fallback` 对技能目标是必填项；数量型主目标可省略（完成后进入 `goal_done` 待命）。支持以下节点：
  - `{"type":"playbook","playbook":"cutting","item":"NormalLog","label":"..."}`：达标后持续执行该技能 playbook（可带 `item` 指定产出）；CLI 写成 `playbook:cutting:NormalLog`。可选 `entity_match`/`action_match` 覆盖默认的 `expect_entity`/`match` 匹配。不带 `item` 时按该技能的训练自动选动作。
  - `{"type":"supply","skill":"Ranged","rule":"arrows","label":"..."}`：达标后维持该技能某条补给规则（只用该规则及其官网配方依赖）；达标时 `maintenance_ok` 待命，缺料自动补齐。
  - `{"type":"skill","target":"Fletching","target_level":40,"start_level":...,"start_xp":...,"fallback":<下一节点>}`：再练另一个技能到指定等级，达到后继续它的 `fallback`。**最终一环必须是 `playbook`/`supply` 或有限数量目标（`kill`/`produce`）**。
  - `{"type":"kill","target":"Attack","monster":"Golbin","monster_name":"Golbin","count":100,"start_count":...,"fallback":<下一节点>}`：击杀指定怪物 N 次（CLI：`--then kill:Golbin:100` 或 `kill:Attack:Golbin:100`；怪物可用官网 id、英文名或 `data/combat_ui_zh.json` 的中文标签）。
  - `{"type":"produce","target":"Fletching","item":"ArrowShaft","count":500,"start_count":...,"fallback":<下一节点>}`：制作指定物品 N 个（CLI：`--then produce:Fletching:ArrowShaft:500`，也可省略技能写成 `produce:ArrowShaft:500` 由已校准生产者自动匹配）。
  - 链的最后可以是 `playbook`/`supply` 持续任务，也可以是 `kill`/`produce` 有限数量目标；`skill` 不能作为最后一环；`playbook`/`supply` 只能作为最后一环。
- 新目标缺 `target_level`（技能目标）或 `fallback`（技能目标）、保底链最后一环是 `skill`、playbook/规则/技能方案/怪物/物品/已校准动作不存在、数量不是正整数 → `set-goals` 退出码 2，不写文件。
- 旧格式（无 `target_level`/`fallback`）仍被 `planner.resolveGoal()` 当作旧目标无限训练；达到 `target_level` 却没有合法 `fallback` 会 `blocked/fallback_config`，不会静默空闲。
- 阶段切换：`planner.resolveGoal()` 沿链找到第一个未达标的技能节点、未满数量的击杀/制作节点或终端任务；若旧训练/制作/战斗还在跑，先用该技能 `train.stop_playbook` 停掉，再进入下一阶段。链最大 32 个节点（含主目标与终端任务）。
- `interrupt_unrelated=false`：只在自己**空闲**时接管；正在做的无关动作不打断。
- `interrupt_unrelated=true`：无视当前动作，直接按计划执行（用户说"接管/别管现在在干嘛"时用 `set-goals ... --interrupt`）。

## scheduler.json（脚本值守状态）

```json
{
 "type": "nodejs-native",
 "status": "running",
 "pid": 12345,
 "interval_ms": 60000,
 "interval_sec": 60,
 "started_at": "2026-12-28 00:30:00",
 "heartbeat": "2026-12-28 00:31:02",
 "next_run_at": "2026-12-28 00:32:00",
 "last_run": {"started_at": "2026-12-28 00:31:00", "finished_at": "2026-12-28 00:31:02",
              "duration_ms": 2000, "ok": true, "exit_code": 0},
 "launcher": "tui:opentui",
 "host": "tui",
 "runner": "scripts/runner.js tick --quiet",
 "log": ".runtime/tick.log"
}
```

- **脚本值守**由 `scripts/tui.js` 进程内的 `scripts/scheduler.js` 使用 Node.js 内置定时器驱动：打开 TUI 立即执行首轮 `node scripts/runner.js tick --quiet`，之后每 60 秒串行一次；一个 tick 结束后才排下一次，不重叠，也不使用 Windows 计划任务、`schtasks`、CMD 或 VBS。
- 生命周期：打开 `node scripts/tui.js` 即托管启动（立即跑第一轮；`pid` 为 TUI 进程，`host:"tui"`），在 TUI 内按 `q`/Ctrl+C 退出即停止后续 tick 并等待当前 tick 收尾。`scheduler.js status` 只读查看；独立 `start`/`run` 已禁用，`stop` 仅清理旧版独立进程。关闭 TUI/终端或重启电脑后需重新打开 TUI 才会继续 tick。

## plans.json：`skills.<SkillName>`

```json
"Ranged": {
  "label": "远程",
  "train": {
    "label": "远程战斗（官网游戏数据自动选怪）", "playbook": "ranged", "manual": false,
    "stop_playbook": "ranged",                                    // 同一技能 playbook；planner 发 intent:stop，driver 使用 stop 模板
    // 禁止写死 tiers/怪物表：最优怪由 scripts/recommend_monster.js + choose_monster.mjs
    // 用 melvor2.com 同步的游戏数据与战斗公式实时计算，game_data_driver.js 动态生成步骤
    "actions": ["Ranged", "Combat"],                              // 存档 entity/action 命中即视为在练目标（busy_ok）
    "hint": "给 agent/用户看的说明：缺失时怎么手动开始或校准"
  },
  "supplies": [
    {"id": "arrows", "label": "铜制箭矢（箭头+无头箭）",
     "items": ["CopperArrows"],                                 // 只算铜箭；禁止把 IronArrows/SteelArrows 混入（会掩盖缺口）
     "min": 300,                                                // 低于此值算缺
     "include_equipment": true,                                 // true 时把已装备（任一 Loadout）/箭袋堆叠也算库存
     "playbook": "fletching",                                   // 技能级 playbook；planner 传 item=items[0]（CopperArrows）与 intent=produce
     "action_match": ["Copper Arrows"],                        // 存档里 ActiveActionName 包含这些词即视为"正在补这项"
     "entity_match": [],                                        // 可选：ActiveEntityName 命中即视为"正在补这项"（如 ["Fishing"]）
      "stop_playbook": "fletching",                             // 同一技能 playbook；planner 发 intent:stop
      "stop_when_met": true,                                     // 库存达标后是否自动停止（转入下一步）
                                                                 // 生产输入不写在这里：由官网配方（scripts/game_data/recipes.json）自动推导
      "note": "4 铜制箭头+4 无头箭→5 铜制箭矢"}
  ]
}
```

- **依赖自动展开与连边**：`plans.json` 只声明直接消耗种子和可选阈值覆盖，**不手写 `needs`，也不逐项枚举中间产物**。`recipe_data.expandRecipeGraph(rules, recipes)` 只依据官网配方递归展开：缺失的原料自动生成节点；配方选择不读取 `ui_map`（优先规则上的 `recipe_skill`/`recipe_id`，其次动作 id 等于产物的直接配方，否则取官网顺序第一条），自动节点阈值取 `max(父规则 min, 原料用量)`，已有手工覆盖规则优先。随后 `bindSupplyProducers(rules, recipes, uiMap)` 仅作为执行层叠加，按 `item` 匹配已校准动作绑定 `playbook`/`action_match`/`stop_playbook`（配方技能名与 playbook.skill 大小写无关）；没有已校准动作的节点只标 `ui_uncalibrated`，节点和依赖边保持完整。`expandSupplyRules()` 是这两步的组合入口。之后 `deriveSupplyNeeds()` 连边，`ensure()` 只从显式种子按需拉取依赖，自动节点不会独立占用训练。Ranged 现在只在 plans 里声明 `food/arrows/bow` 三项，系统自动得到 `arrows←copper_arrowtips←copper_bar←copper_ore`、`arrows←headless_arrows←(arrow_shaft←normal_log, feathers)`、`bow←normal_log+bowstring←flax`；Bowstring/Flax 当前因缺已校准动作而标记 `ui_uncalibrated`（仅执行层状态），节点与依赖边不缺失，库存足够时不阻塞。`tests/test_planner.js` 断言 plans 无手写 `needs`、自动展开从种子即可得到整条链，且 UI 校准与否不改变依赖结构。
- **训练输入自动推导（配方型技能）**：对当前训练动作能从官网配方表解析的技能，`plans.json` 连直接输入种子也无需写。`planner.selectedTrainingAction()` 与执行器使用同一份选择逻辑：`skill_playbook_driver.selectTrainAction()` 按官网 `skill_actions.json` 的等级门槛和 XP/h 从已校准动作中选优（或使用显式 `train.item`/`train.action_id`）；`recipe_data.recipeForAction()` 以技能+action id 找官方配方；`trainingInputRules()` 把 `ingredients` 转成直接种子，阈值=`quantity × train.supply_batches`（默认 60），然后交给 `expandSupplyRules()` 递归展开并自动绑定生产者。训练请求会把本次选中的动作固化在同一 tick 的 `trainInfo.item`，保证“补的输入”和“练的配方”一致。
  - 示例：Fletching Lv1 只能选 HeadlessArrows 时推导 ArrowShaft×10（≥600）、Feathers×1（≥60）并继续推导 NormalLog；Lv10 按 XP/h 改选 CopperArrows 时自动换成 CopperArrowtips×4、HeadlessArrows×4（各≥240），再递归出 CopperBar/CopperOre 与 ArrowShaft/Feathers/NormalLog。
  - 当前已清空手写 `supplies`：Fletching、Smithing、Cooking；已去掉固定 `train.item`：Fletching、Smithing、Runecrafting、Crafting、Herblore、Hunting、Beastcrafting。Cooking 的训练原料随官网最优配方变化（当前为 MoonlightMinnow→RawMoonlightMinnow），不再是固定的 `raw_perch`。
  - 保留项：Fishing 因饵料约束保留 `train.item=RawPerch`，Agility 因官方没有动作表保留 `train.item=Jump1Easy`；Herblore/Hunting 的 `action_ms` 全为空，没有固定产物后按每次动作 XP 选优，待官网补齐时间字段再改为 XP/h。其余耗材仍从所选动作的官网配方自动展开。当前等级没有任何已校准且达标的训练动作时返回 `blocked/train_unavailable`。
- **装备类选择器**：补给规则可以用 `items_from` 表示“官方某类可用装备”而不是逐个列物品。当前支持 `weapon:<官方 weapon.type>`：`recipe_data.resolveSupplyItems()` 调用 `weapon_types.idsOfType()` 从官网战斗物品数据解析，例如 `{"id":"bow","items_from":"weapon:Bow","min":1,"include_equipment":true}` 会得到全部官方 Bow（当前 20 种，含旧手写清单之外的弓）。这类规则不写 `playbook`/`action_match`，`expandSupplyRules()` 会按首个带已校准生产者的弓自动绑定配方；任何一把在库/已装备即满足 `min:1`。
- `scripts/game_data/recipes.json` 由 `node scripts/sync_game_data.js` 从 melvor2.com 各技能计算器页的 `data-action-id` / `data-product` / `data-ingredients` 抓取（9 个有配方的技能页，1000+ 条）。注意：战斗模块里那块 500 条 `costItems`/`provides` 数据是**商店商品表**（带 `costCurrencies` / `buyLimit`，例如 CopperArrows 在那里只花 15 金币且没有物品输入），不是制作配方，不能用来推导补料依赖。
- 动态贪心选择没有可立即装备的候选、且配置的回退目标（`ammo.equip_item`，当前 `CopperArrows`）不足时，planner 会直接 `ensure()` 含该物品的规则（即 `arrows`），沿派生的依赖链造箭，不再走 `ammo_no_route`。

- `train.playbook` 指向 `ranged`（`ui_map.json` 中技能级条目）：`runner.js` 每轮调用 `game_data_driver.injectDynamicTrain()` 计算官网推荐与贪心弹药候选，存入 `uiMap.rangedRecommendation` / `consumableChoice`（不再覆盖顶层 playbook）；真正执行时 `skill_playbook_driver.resolve()` 用推荐结果生成选怪步骤，`intent:stop` 用 `ranged.stop` 模板脱战，`intent:equip` 用 `ranged.equip` 模板生成官方图标装弹步骤。`planner.decide(..., preferred_monster=...)` 仍会在当前战斗不是最优怪时先 `ranged`（stop）再切换。**配置里不写死任何怪物名、等级门槛或每怪坐标**。
- 现已配置的技能 playbook：`cutting`（内部 actions：`NormalTree→NormalLog`、`OakTree→OakLog`、`MapleTree→MapleLog`）、`mining`（`CopperOre`/`Topaz`/`RuneEssence`）、`fishing`（`DockWaters→RawPerch`、`WindsweptShores→RawMackerel`、`MoonlitStream→RawMoonlightMinnow`）、`cooking`（`Perch`/`Mackerel`/`Beef`/`MoonlightMinnow`）、`smithing`（`CopperBar`/`CopperArrowtips`）、`fletching`（`ArrowShaft`/`HeadlessArrows`/`CopperArrows`/`NormalBow`）、`crafting`（`HardLeatherChaps`）、`runecrafting`（`ChaosRune`/`WaterRune`）、`thieving`（已校准 `Farmer` 与 `Herbalist` 两个 UI 动作；训练目标由策略层动态计算）、`ranged`（训练动态选怪 + `Feathers` 打巨型鸡 + `stop` 脱战 + `equip` 装弹）。停止都用同一技能 playbook 的 `intent:stop`（`cutting/mining/fishing/cooking/smithing/fletching/thieving` 的 `stop` 模板；`ranged` 的 `stop` 是脱战）。
- Thieving 方案（`plans.json → skills.Thieving`）的 `train.actions` 为 `["Thieving"]`，**不写 `action_id` 或 `train_exclude`**；`supplies` 里带一条 `kind:"food"` 规则（熟食下限 400、生料下限 100，配方依赖官网 Cooking 数据）：扒窃失败掉血会消耗食物槽成品；空闲且熟食/生料不足时，规划器发出 `{playbook:'cooking', intent:'produce', item:'Perch'}` 或 `{playbook:'fishing', intent:'produce', item:'RawPerch'}` 等请求，达标后发 `{playbook:'cooking'|'fishing', intent:'stop'}`。策略层按 `success = min(1, (100 + Stealth) / (100 + 感知))`、`期望尝试时长 = 基础间隔 + (1 - success) × 眩晕`、`期望 XP/h = success × 每次成功 XP × 3600000 / 期望尝试时长` 计算；`Stealth` 由当前 Thieving 等级和存档工具带装备（`Balaclava +15`、`ThugChiefRing +25 +3% XP -5% 眩晕`）等官方数据组合，可用 `state.thieving.stealth` 覆盖为观测值。**Lv42、隐匿 82 时，在已校准的 Farmer/Herbalist 中 Herbalist 期望约 12,278 XP/h、Farmer 约 12,204 XP/h，因此当前动态选 Herbalist**；若隐匿变化到 150，则 Farmer 反超（约 19,113 对 18,616），选择随状态变化。`thieving.stop.buttons` 仍只按当前存档动作选择停止坐标，未知动作明确拒绝而不是盲点。
- `scripts/game_data/thieving.json` 由 `scripts/sync_game_data.js` 从官网生成：赚钱排行页内嵌动作数据的 `baseInterval` 与 `thieving[perception, stages, gpPerSuccess]`、官网盗窃指南的装备 tooltip 加成、官方 `skill-rates` 模块的 2 秒眩晕常量。目标参数和工具带加成都不写进 repo 代码；`scripts/thieving_policy.js` 只负责公式和候选排序。官网赚钱数据目前没有最大单次伤害字段，因此没有伪造/估计 `max_hit`，期望 XP/h 排序不使用掉血项；将来官方数据提供该字段时策略会按期望掉血做同收益档的稳定优先。

### 特殊规则 `kind: "food"`（战斗食物链）

```json
{"id": "food", "kind": "food", "label": "战斗食物（食物槽指定）",
 "min": 150, "raw_min": 40,                // 熟食下限 / 生料下限
 "combat_min": 20,                         // 可选：训练中熟食低于此值先停止当前目标补料，避免耗尽阵亡
 "selection": "auto",                      // 当前等级可稳定补给的食物中按官网疗效动态选优
 "entity_match": ["Cooking", "Fishing"],  // 烹饪/钓鱼都算"正在补食物"
 "cook_stop": "cooking", "fish_stop": "fishing",
 "stop_when_met": true,
 "note": "..."}
```

- 判定：`selection:"auto"` 时，目标食物 `food` 由 `scripts/food_policy.js` 计算，不由存档槽位或 plans 决定；`slot_food = state['food']['skills'][目标技能] || state['food']['default']` 只记录游戏实际槽位。`have = bank[food]`，`raw` 是官网 Cooking 配方原料，`raw_have = bank[raw]`。当前生产 plans 不得写 `recipes`、`action_match` 或 `raw`。
  - 候选只来自 `ui_map.playbooks.cooking.actions` 中已校准的烹饪动作，并同时要求官网 `food.healing` 存在、当前 Cooking 等级达到配方等级、配方为可处理的单原料；原料来自银行，或来自当前等级满足且已校准的生产动作。
  - 排序：可稳定补给（原料已有或有已校准生产者）的候选优先；同类按 `food.healing` 降序 → `food.bonuses` 数量降序 → 成品库存+原料库存降序 → 烹饪等级升序 → id。当前真实等级下为 `MoonlightMinnow(107) > Perch(99) > Mackerel(82)`；例如钓鱼降到 30 级时自动退化为 `Perch(99)`。自动候选为空时会回退到当前槽位的官网配方判定；若当前槽位也没有可执行补料路线且确实缺料，才进入 `blocked/food_config` 或 `blocked/no_food_route`。
  - 规划结果附带 `slot_food`、`auto_selected`、`healing`、`selection_reason`、`food_candidates`、计算出的 `cook_action_match`/`fish_action_match`；`runner.js status` 的「选食策略」显示原因与待切换槽位。
- 判定：`ok = have >= min 且 (raw_have >= raw_min 或没有鱼料生产者)`。
- 动作：熟食不足且有生料→`cook`；熟食不足且无生料→`fish`（优先用计算出的鱼料生产者）；熟食够但生料 < raw_min→`fish`。当前烹煮/钓鱼动作不符合动态期望（例如还钓着无关子钓点）时，先停止错误补料，再按期望动作重做。
- 切换食物槽：空闲或正在训练目标且 `slot_food !== food` 时，planner 发出 `playbook:'food_select'`，`skill_playbook_driver.resolveFoodSelect()` 读取 `ui_map.food_select[combat|Agility|Thieving]`：进对应页面→点食物槽→点搜索框→输入官方中文名→点第一条结果→点外部关闭；`runner.verify()` 等自动存档并核对 `core.selectedFood()`。战斗与 Agility 面板已人工验证落盘；Thieving 面板已定位但自动选择尚待复验。模板缺失时不会盲点。
- 停止：正在 `Cooking` 且熟食≥min→`cook_stop`；正在 `Fishing` 且生料≥raw_min→`fish_stop`（各管各的一半，避免卡死）。
- 训练中：命中目标训练（且当前不是补料动作）且 `combat_min > 0`、`have < combat_min` 时，先发出目标 `stop_playbook`，下一轮按正常 food 链烹饪/钓鱼补足，再回到训练。战斗技能与 Thieving/Agility 都必须配置 food 规则。
- `combat_min` 是所有 supply 规则通用的安全线，不只适用于 food。例如 Magic 的 `water_rune` 种子规则：`items:["WaterRune"], min:500, combat_min:100, playbook:"runecrafting", action_match:["Water Rune"]`。`RuneEssence` 不需要手写：`expandSupplyRules()` 会从官网 WaterRune 配方自动生成 `rune_essence(auto)` 并从 `mining:RuneEssence` 自动绑定 producer 动作；当前已校准 `runecrafting:WaterRune` 与 `mining:RuneEssence`。
- 旧方案兼容：没有 `selection:"auto"` 时仍可使用旧的 `recipes` 固定映射作为离线回退；生产 plans 已全部迁移为自动选择，新增技能不要再写固定食物列表。
- 新食物支持：在 `ui_map.playbooks.cooking.actions` 校准对应烹饪动作（必要时在 `fishing.actions` 校准原料生产者）；系统会按官网配方/疗效自动纳入候选。多原料烹饪配方、无官方 `food` 数据的成品当前不会进入自动候选。
- 钓鱼 UI：`DockWaters`、`WindsweptShores`、`MoonlitStream` 都在步骤中显式点地点卡、收起地点选择条、打开子钓点下拉、点对应子钓点再 `开始钓鱼`；不能只点地点卡依赖上次子钓点，否则会钓错生料。

**判定顺序**

1. 把该目标技能的 `supplies` 按顺序展开去重、自动补齐依赖后逐条算 `ok`；第一条不满足的**显式种子**（非 `auto` 节点）即 `pending_rule`。自动节点只在父种子不满足时由 `ensure()` 按需递归拉取，不独立占用训练。
2. 当前有动作在跑时（**先查补给规则，再查训练**——否则打鸡 `Combat/Giant Chicken` 会被 `train.actions` 里的 `Combat` 误判成“正在训练”）：
   - 命中某条 supply 的 `action_match`/`entity_match`：
     - 该条仍未达标 → `busy_ok`（正在补货）。`kind=food` 时按动作分半判：`Fishing` 看生料是否到 `raw_min`，`Cooking` 看熟食是否到 `min`。
     - 已达标 + `stop_when_met` + 对应停止 playbook 存在 → 执行停止（`stop_playbook` / `cook_stop` / `fish_stop`），等存档刷新后再判下一步。
     - 已达标但没有停止 playbook → `busy_ok`。
   - 命中该目标 `train.actions`（entity 或 action 名，或 action 包含关键词）→ `busy_ok`（正在练目标技能；若食物规则不满足会在 message 追加 ⚠ 警告但不打断）。
   - 都不是 → `busy_other`（默认不干预）；`interrupt_unrelated=true` 时直接执行下一步 playbook。
3. 空闲时：`pending_step()` —— 先看 `ammo` 守卫：有官方推荐的贪心候选且银行有货（或当前箭袋<min 需补装）时先做图标识别装弹（即使箭袋还高于 min，只要银行有更优候选也会切换）；没有可立即装备的候选时才回退到对 `ensure(含回退物品的规则)`，再对 `pending_rule` 调 `ensure()` 得链上第一个缺口动作；都满足则看 `train`（动态 playbook 由官网数据生成后执行）。装弹/图标未就绪时明确 `blocked`，绝不盲点。

**blocked 类型（只剩异常兜底）**：`no_plan`（技能没方案）、`no_supply_route`（某规则缺 playbook，配置错误）、`no_food_route` / `food_config`（食物链配置错误）、`train_manual`（训练要手动/未校准）、`ammo_no_route`（回退补给链本身缺失）、`icon_unavailable`（官方图标未下载/缓存不可用）、`consumable_ui_unavailable`（缺动态装弹步骤/官方中文名）、`consumable_choice_stale`（推荐与当前存档瞬时不一致，等待下一轮重算）。重复失败不再暂停值守，只保留失败记录并在下一轮重试。`tests/test_planner.js` 断言正常缺料场景一律 `idle_action`。

## ui_map.json：`playbooks.<skill>`

```json
"fletching": {
  "label": "弓匠（技能级 playbook）",
  "skill": "Fletching", "expect_entity": "Fletching", "handler": "skilling", "_dynamic": true,
  "actions": {
    "CopperArrows": {
      "label": "箭矢·铜制箭矢（CopperArrows）", "item": "CopperArrows", "match": ["Copper Arrows"],
      "steps": [
        {"op": "click", "xy": [45, 696], "wait": 1.0},
        {"op": "click", "xy": [340, 195], "wait": 1.0},
        {"op": "click", "xy": [860, 285], "wait": 0.8},
        {"op": "click", "xy": [1315, 983], "wait": 0.3}
      ]
    }
  },
  "stop": {"steps": [ /* 先回弓匠页再点停止 */ ]}
}
```

- `actions` 的 key 必须是官网 `skill_actions.json` 的 action id；`item` 是该动作产物（无产物的 Thieving 训练动作为 null，按 action id 引用）。`intent:train` 时 driver 据此查官网等级/xp/action_ms；未校准的 action id 不会自动选用。
- `stop` / `equip` 只是同一技能 playbook 的内部模板，不再是独立 playbook 名。
- `op`: `click` / `move` / `wheel` / `sleep` / `type` / `pick_icon` / `bank_equip_all`（旧的 `pick_blue` 仅遗留）。`click` 带 `wait`（点后停顿秒数）；`wheel` 带 `notches`（正=上滚）、`gap`（每格间隔，默认 0.05）、`wait`；`pick_icon` 带 `item`（存档物品 ID）和 `boxes`（候选格），使用 `.runtime/icon_cache/<id>.json` 的官方图标模板匹配后点击最高分格，匹配失败即抛错不点击。`bank_equip_all` 在 `region` 指定的右侧按钮列定位亮色两字“全部”标签（按钮可能是灰色或绿色，不靠填充颜色识别），点击后按 `equip_dx`/`equip_dy`（当前 -311/+58）派生装备按钮坐标；标签位置随物品详情高度变化，禁止再用固定 y 坐标。
- 停止类 playbook 用 `"expect_idle": true`（成功后要求 `ActiveActionName` 为空）。
- `.runtime/ui_map.json` 只需写要新增/覆盖的 playbook，会覆盖合并 `data/ui_map.json`。

## 已实测/观察到的配方（实测点选过卡片确认；数值以游戏内面板为准，版本更新可能变）

| 产物 (bank id) | 技能 | 输入 → 输出 | 耗时 | UI 路径（见 ui-playbook.md） |
|---|---|---|---|---|
| CopperBar | Smithing | 1 CopperOre → 1 CopperBar | 2.50s | 锻造 → 冶炼 → 铜锭 (640,385) |
| CopperArrowtips | Smithing | 1 CopperBar → 10 CopperArrowtips | 2.00s | 锻造 → 铜制装备 → 滚到 部件 → 铜制箭头 (630,945) |
| ArrowShaft | Fletching | 1 普通原木 → 21 ArrowShaft | 2.00s | 弓匠 → 箭矢 → 箭杆 (600,160) |
| HeadlessArrows | Fletching | ArrowShaft + Feathers → HeadlessArrows | — | 弓匠 → 箭矢 → 无头箭 (860,160) |
| CopperArrows | Fletching | 4 CopperArrowtips + 4 HeadlessArrows → 5 CopperArrows | 2.00s | 弓匠 → 箭矢 → 铜制箭矢 (860,285)；要求 远程等级10；实测 1.3 支/秒 |
| NormalBow | Fletching | 2 NormalLog + 1 Bowstring → 1 NormalBow | 2.00s | 弓匠 → 类别「弓」(283,128) → 普通弓 (587,187) → 制作 (1315,983)；实测 `Fletching / Normal Bow` |
| NormalLog | Woodcutting | 普通树 砍伐 | — | 伐木 → 普通树 砍伐按钮 (321,306)；实测 `Woodcutting / Normal Tree` |
| OakLog | Woodcutting | 橡树 砍伐 | — | 伐木 → 橡树 砍伐按钮 (321,492)；实测 `Woodcutting / Oak Tree` |
| CopperOre | Mining | 铜矿石 开始采矿 | — | 采矿 → 铜矿石开始采矿按钮 (897,539)；实测 `Mining / Copper Ore` |
| Feathers | Combat | 腐化农田→巨型鸡 lv7：50% 掉 40–70，击杀还会掉生鸡肉等 | — | 战斗区域→腐化农田(480,415)→巨型鸡 战斗 (1702,536)；实测 20s +113 羽毛 / 4 箭（约 5.6 羽毛/箭） |
| Perch（熟鲈鱼，回血高） | Cooking | 1 RawPerch → 1 Perch | 3.00s | 烹饪 → 基础食物 → 蛋白质 → 鲈鱼 (940,415) → 制作 (1315,983) |
| Mackerel（熟鲭鱼） | Cooking | 1 RawMackerel → 1 Mackerel | 3.00s | 烹饪 → 鲭鱼 (940,503) → 制作 (1315,983) |
| Beef（熟牛肉） | Cooking | 1 RawBeef → 1 Beef | 3.00s | 烹饪 → 牛肉 (640,320) → 制作 (1315,983) |
| RawPerch | Fishing | 莱姆沃尔码头：生鲈鱼 100%（5–14s/条） | — | 钓鱼 → 莱姆沃尔码头 (960,150) → 开始钓鱼 (约 1522–1589,723) |
| RawMackerel | Fishing | 风啸海岸：生鲭鱼 100%（2–7s/条，吃荧光饵） | — | 钓鱼 → 风啸海岸 (1227,150) → 开始钓鱼 (约 1522–1589,723) |

> 战斗食物不是自己选物品吃，而是由脚本动态选目标并切换到存档 `Food` 槽；当前等级算出的最优是 MoonlightMinnow（+107）。熟食的 `bank` 数量会随战斗进食减少；食物规则按动态目标和其生料自动补货与切槽，实际生效槽位始终以存档为准。

## 给新技能加方案

1. 在 `data/plans.json → skills` 加条目（名字用存档/英文技能名，中文只作别名）。
2. 写 `supplies`：只写直接消耗种子（`items`/`min`、可选 `combat_min`）和特殊食物规则，**不要写 `needs`，也不要逐项枚举中间产物**——生产输入由官网配方自动递归展开，`expandSupplyRules()` 再叠加已校准动作绑定。需要优化阈值时再加同名手工规则覆盖即可。确需新增生产路线时先由官网配方保证依赖结构完整，再补 `ui_map` 对应技能 playbook 的 action/calibrated steps，系统会自动识别新 producer；缺动作时自动节点只带 `ui_uncalibrated`（可后补），真正缺货且无可执行路线时明确报缺。
3. 给规则引用技能级 playbook（如 `playbook:"cutting"`），并在该 playbook 的 `actions` 里加动作模板：用 `node scripts/winio.js shot` 截图量坐标 → 写进 `.runtime/ui_map.json` 或 `data/ui_map.json` → `node scripts/runner.js play cutting --item NormalLog [--dry-run]` 验证（其他样例：`mining --item CopperOre`、`ranged --item Feathers`、`fletching --item NormalBow`）。
4. 采集类资源同样用技能 playbook 自动补（缺木头→cutting 的 NormalLog；缺矿→mining 的 CopperOre；缺羽毛→ranged 的 Feathers）；真正无 UI 自动化途径时才写 `playbook: null` 并告知用户（默认应补全链，正常不出现 blocked）。
5. 若训练动作可以在游戏里通过界面启动并验证，就写 `train.playbook`（技能级 playbook 名）并把 `manual` 设为 false；优先不写 `train.item`，让 driver 依据官网 `skill_actions.json` 的等级门槛与 XP/h 从已校准动作中自动选优（Fletching/Smithing/Runecrafting/Crafting/Herblore/Hunting/Beastcrafting 已如此）。只有在官方缺少动作表或存在未建模的饵料/工具约束时才保留 `train.item`（当前仅 Fishing 的 `RawPerch`、Agility 的 `Jump1Easy`），其耗材仍从该动作的官网配方自动推导。Ranged 的 `ranged` 是数据驱动样例（开战前连点 `进食` 补血，区域/怪物/坐标运行时计算）。
6. 改完跑 `node tests/test_planner.js`（离线决策回归）：会校验 plans 无手写 `needs`、官网配方派生的依赖有效、playbook 完整性、各缺口映射、以及“全链无 blocked”。


### 弹药守卫 `ammo`（如 Ranged）

```json
"ammo": {
  "min": 200,                       // 箭袋（Equipment.Ammo）堆叠数低于此值算不足
  "equip_item": "CopperArrows",     // 动态推荐不可用时的安全回退目标，正常情况不再固定使用它
  "equip_playbook": "ranged",       // 技能级 playbook；planner 发 intent:equip，driver 用 ranged.equip 模板生成带 pick_icon/expect_item 的步骤
  "flee_playbook": "ranged",        // 技能级 playbook；planner 发 intent:stop，driver 用 ranged.stop 模板脱战
  "note": "…"
}
```

- 统一贪心规则由 `choose_monster.mjs::evaluateConsumables()` 实现：只用当前装备武器要求的弹药类型；候选必须银行/箭袋有库存且满足官网等级要求；按目标技能 XP/h 取最高，平局比更低 ammo/h；只有“银行有库存或当前已装备且数量 ≥ min”的候选才会被 `selected`。结果写入 `run.consumable_choice`（完整候选、`preferred`、`selected`）及 `.runtime/recommendation.json`。
- 当 `selected.item != 当前弹药` 且银行有 `selected`：即使箭袋高于 min，也先脱离战斗并执行 `ranged` 的 `equip` 请求；当箭袋 < min 且当前候选无法续装时，使用按 XP/h 排序的下一个可装候选。
- 动态装弹由 `skill_playbook_driver` 调 `game_data_driver.buildEquipPlaybook()`，从 `ranged.equip` 基础模板复制，保留点击坐标与装备至弹药的操作，只替换搜索词、`pick_icon.item`、`expect_item`。必须用 `pick_icon.item` 对应的官方图标模板；不得点击第一个结果、不得按颜色猜。装后 `runner.verify()` 要求精确物品 ID、数量增加、其他装备槽不变。
- 当没有可装备的动态候选时，才回退到 `ammo.equip_item` + `equip_playbook` / `supplies` 的原补给链；已选中其他更优弹药时，旧弹药补给规则（items 包含回退物品且不含选中物品）不会抢占训练。
- 图标下载与缓存：`node scripts/item_icons.js fetch <物品ID...>`；缓存位于 gitignored 的 `.runtime/icon_cache/`，按官网构建号和 7 天 TTL 刷新，下载失败使用上次有效缓存。未缓存/匹配分数低于阈值/并列差距不足都会安全失败，不点击。
- 非消耗槽位（武器/工具/护甲等）没有任何自动替换入口；不要为贪心消耗品去扩展 `expect_keep` 之外的装备槽。
- 其他技能/其他消耗品槽位要接入这套规则时，必须提供对应槽位已校准的 `ammo`-like 配置与装备 playbook（或先扩展 evaluator 的槽位描述），并确保 `pick_icon` 的候选格与存档校验对应；不能直接复用 Ranged 的坐标假设。
- 正在练该目标且箭袋 < min：先执行 `flee_playbook`，同一 tick 继续补箭/装弹/续练。
- 箭矢类 supply 规则请设 `"include_equipment": true`：`stockOf` 会把 `state['equipment_counts']['Equipment']` 的堆叠数（如 Ammo ×555）计入库存，而不是只算 1 件。

## 仍保留的人工策略（2026-12-29 审计）

以下项目经审计后保留；它们是安全阈值、当前存档未解析的数据或自动化必须依赖的 UI 校准，不是遗漏的逐项依赖清单：

- **用户人工约束（不可移除）**：不自动更换单件武器、护甲、饰品。允许整套 loadout（射手/战士/法师）自动切换、Ranged 弹药自动选择与装填、食物槽自动切换；不得新增任何单件武器/护甲/饰品替换入口。当前装备类自动模板仅 `ui_map.loadouts`（整套）与各战斗 playbook 的 `equip`（弹药，`expect_ammo:true`）。
- `Ranged.supplies.arrows.items=[CopperArrows]` 与 `ammo.equip_item=CopperArrows`：这是“没有任何可用箭矢、也没有可装备候选”时的安全回退；只要银行/箭袋有可用弹药，`evaluateConsumables()` 会按官网模拟器从已拥有且等级达标的箭种中动态选优，回退规则不会抢占已选中的其他箭种。要移除回退，还需把“没有库存时选择哪一种可制造箭”的策略完整建模，当前保留最小回退以避免空弹。
- `Magic.supplies.water_rune.items=[WaterRune]`：`core.readState()` 目前不解析角色当前装备的法术，无法从存档得出法术对应符文；水符文是当前法术的显式安全约束，后续解析法术后可改为按法术自动推导。
- `Fishing.train.item=RawPerch`：官网钓鱼动作表没有把荧光饵等消耗品列成 `ingredients`，自动选 `WindsweptShores` 可能因饵料不足卡住，故保留无饵点作为最小固定项；其余钓鱼动作仍按已校准动作与官网等级运行。
- `Agility.train.item=Jump1Easy`：官网 `skill_actions.json` 对 Agility 的动作表为空，没有可比较的等级/XP 数据，只能保留已校准路线作为最小约束。
- 所有 `min`、`raw_min`、`combat_min`、`ammo.min`、`train.supply_batches`、食物排序中的可持续优先与安全优先级：这些是保命/防抖动的策略阈值，不是“选哪个依赖”的清单；如需调整应显式 review，而不是从物品表猜。
- 食物规则中的 `selection:"auto"`、`cook_action_match`/`fish_action_match` 与 `food_select` 坐标：由 `food_policy` 从官网食物疗效和当前等级/库存计算目标，模板只负责把选择落到 UI；新增掉血技能必须补校准模板。

审计验证：`plans.json` 中 `supplies[].items`、`train.item`、`ammo.equip_item` 之外没有硬编码中间产物；Ranged 弓集合使用 `items_from:"weapon:Bow"`，训练耗材由 `recipeForAction()` 自动推导，Fletching/Smithing/Cooking 的 `supplies` 为空。计划器回归必须继续通过。
