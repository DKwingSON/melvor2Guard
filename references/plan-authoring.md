# 方案与 playbook 数据结构

三个文件共同决定 guard 模式行为：

| 文件 | 作用 | 谁写 |
|---|---|---|
| `state/goals.json` | 主练技能 + 目标等级 + 保底任务链 | `runner.js set-goals <技能> --to <等级> --then <保底>` |
| `state/scheduler.json` | Windows 计划任务名/周期/命令/日志路径 | `runner.js install-scheduler` |
| `data/plans.json` | 每个技能：耗材水位规则 `supplies[]` + 训练动作 `train` | 技能自带，按需扩充 |
| `data/ui_map.json` + `state/ui_map.json` | 操作步骤（点击/滚轮序列） | 技能自带，校准后覆盖 |

`tick` 每轮还会写 `state/summary.md`（现状摘要，覆盖）与 `state/history.md`（一行/轮，保留最近 500 行），并由计划任务把 stdout/stderr 追加到 `state/tick.log`。

## goals.json（主练技能 + 目标等级 + 保底任务）

```json
{
  "target": "Ranged", "label": "远程",
  "target_level": 60, "start_level": 32, "start_xp": 12345.67,
  "created": "2026-12-27 13:10:00", "interrupt_unrelated": false, "note": "",
  "fallback": {"type": "playbook", "playbook": "cut_NormalLog", "label": "持续砍普通树"}
}
```

- `target` 只有一个主练技能英文名；改目标用完整 `set-goals` 覆盖（旧字段 `targets: [...]` 仅作兼容读取第一项）。
- `target_level` 必须显式给出且在成功后高于当前等级（游戏等级上限 99）；`start_level`/`start_xp` 是设置目标时的快照，用于计算 XP 进度百分比。
- `fallback` 必填，支持三类节点：
  - `{"type":"playbook","playbook":"cut_NormalLog","label":"..."}`：达标后持续执行该 playbook；可选 `entity_match`/`action_match` 覆盖默认的 `expect_entity`/`match` 匹配。用于“然后一直砍树 / 一直打羽毛”等。
  - `{"type":"supply","skill":"Ranged","rule":"arrows","label":"..."}`：达标后维持该技能某条补给规则（只用该规则及其官网配方依赖）；达标时 `maintenance_ok` 待命，缺料自动补齐。
  - `{"type":"skill","target":"Fletching","target_level":40,"start_level":...,"start_xp":...,"fallback":<下一节点>}`：再练另一个技能到指定等级，达到后继续它的 `fallback`。**最终一环必须是 `playbook` 或 `supply`**。
- 新目标缺 `target_level` 或 `fallback`、保底链最后一环是 `skill`、playbook/规则/技能方案不存在 → `set-goals` 退出码 2，不写文件。
- 旧格式（无 `target_level`/`fallback`）仍被 `planner.resolveGoal()` 当作旧目标无限训练；达到 `target_level` 却没有合法 `fallback` 会 `blocked/fallback_config`，不会静默空闲。
- 阶段切换：`planner.resolveGoal()` 沿链找到第一个未达标的技能节点或终端任务；若旧训练还在跑，先用该技能 `train.stop_playbook` 停掉，再进入下一阶段。
- `interrupt_unrelated=false`：只在自己**空闲**时接管；正在做的无关动作不打断。
- `interrupt_unrelated=true`：无视当前动作，直接按计划执行（用户说"接管/别管现在在干嘛"时用 `set-goals ... --interrupt`）。

## scheduler.json（Windows 计划任务，1 分钟粒度）

```json
{"type": "windows-schtasks", "name": "MelvorIdleTrainer", "minutes": 1,
 "command": "scripts/run_tick_hidden.vbs",
 "wrapper": "scripts/run_tick.cmd",
 "node": "node",
 "log": "state/tick.log",
 "created": "2026-12-27 14:21:17"}
```

- 以上路径均相对仓库根。`node scripts/runner.js install-scheduler` 生成自定位的 `scripts/run_tick.cmd`（用 `%~dp0` 定位仓库根；使用 PATH 上的 `node`，仓库内存在 `node\node.exe` 或 `tools\node\node.exe` 时优先使用）和 `scripts/run_tick_hidden.vbs`（用 `WScript.ScriptFullName` 定位仓库根，以隐藏窗口运行 `run_tick.cmd`），并用 `schtasks /Create /SC MINUTE /MO 1` 安装（`/F` 覆盖同名任务），任务入口为 `wscript.exe //B //Nologo <...>/run_tick_hidden.vbs`（GUI 子系统宿主，不弹 CMD 窗口）。Windows 计划任务自身登记的入口路径由系统保存，仓库内的脚本与 `state/scheduler.json` 只使用相对路径。`uninstall-scheduler` 删除任务并清理记录及两个生成脚本。
- 任务以当前用户交互式令牌运行（`LogonType=InteractiveToken`）：锁屏可用，但要求用户已登录、电脑未睡眠/关机；不依赖任何外部 agent 宿主运行。
- Windows 计划任务单个触发器的重复间隔最小为 1 分钟；默认每分钟检查一次。改节拍：`install-scheduler --minutes N`（重装覆盖，N≥1，默认 1）。

## plans.json：`skills.<SkillName>`

```json
"Ranged": {
  "label": "远程",
  "train": {
    "label": "远程战斗（官网游戏数据自动选怪）", "playbook": "train_Ranged_auto", "manual": false,
    "stop_playbook": "flee_combat",                              // 达标后停旧训练用（Ranged=flee_combat，Fletching=stop_fletching，Smithing=stop_smithing）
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
     "playbook": "craft_CopperArrows",                          // 缺货时执行的 playbook
     "action_match": ["Copper Arrows"],                        // 存档里 ActiveActionName 包含这些词即视为"正在补这项"
     "entity_match": [],                                        // 可选：ActiveEntityName 命中即视为"正在补这项"（如 ["Fishing"]）
      "stop_playbook": "stop_fletching",                        // 达标后用于停止的 playbook（默认 stop_craft；锻造 stop_smithing，弓匠 stop_fletching）
      "stop_when_met": true,                                     // 库存达标后是否自动停止（转入下一步）
                                                                 // 生产输入不写在这里：由官网配方（scripts/game_data/recipes.json）自动推导
      "note": "4 铜制箭头+4 无头箭→5 铜制箭矢"}
  ]
}
```

- **`needs` 由官网配方自动推导（`recipe_data.deriveSupplyNeeds` + `planner.ensure`）**：`plans.json` 中不再手写 `needs`。对每条 supply 规则，取 `items` 里第一个在 `scripts/game_data/recipes.json` 中有官网配方的产物，读取该配方的 `ingredients`，再把每个原料映射到同 `supplies` 中 `items` 包含该原料的规则 id。某规则 `ok=false` 时，先按派生出的依赖顺序递归检查每个输入规则；输入也缺就继续往上游走，直到找到第一个有可执行 playbook 的缺口并执行它；输入都齐了才执行本规则 playbook。因此**永不自锁、不需要把原料规则排在前面**（顺序只决定多个独立缺口同时存在时的优先级）。当前 Ranged 链：`arrows←copper_arrowtips←copper_bar←copper_ore` + `arrows←headless_arrows←(arrow_shafts←normal_logs, feathers)`、`bow←normal_logs`；`Bowstring` 没有对应 supply 规则，视为外部库存。官方配方里没有配方的产物（如打怪掉的 Feathers、采集的 NormalLog/CopperOre）是叶子节点。`tests/test_planner.js` 断言 plans 里不能出现手写 `needs`，且派生边必须指向同技能真实规则。
- `scripts/game_data/recipes.json` 由 `node scripts/sync_game_data.js` 从 melvor2.com 各技能计算器页的 `data-action-id` / `data-product` / `data-ingredients` 抓取（9 个有配方的技能页，1000+ 条）。注意：战斗模块里那块 500 条 `costItems`/`provides` 数据是**商店商品表**（带 `costCurrencies` / `buyLimit`，例如 CopperArrows 在那里只花 15 金币且没有物品输入），不是制作配方，不能用来推导补料依赖。
- 箭袋弹药低（`ammo`）且银行没有 `equip_item` 时，planner 会直接 `ensure()` 含该物品的规则（即 `arrows`），沿派生的依赖链造箭，不再走 `ammo_no_route`。

- `train.playbook` 指向 `train_Ranged_auto`（`ui_map.json` 中标记 `_dynamic: true`）：`runner.js` 每轮调用 `game_data_driver.injectDynamicTrain()`，把官网计算结果（区域、怪物 index、动态坐标、校验关键词）注入内存 playbook；`planner.decide(..., preferred_monster=...)` 还会在当前战斗不是最优怪时先 `flee_combat` 再切换。**配置里不写死任何怪物名、等级门槛或每怪坐标**。
- 现已配置：`train_Ranged_auto`（官网数据算最优怪）+ `hunt_Feathers`（腐化农田→巨型鸡 lv7 补羽毛）；停止类 `stop_smithing` / `stop_fletching` / `stop_woodcutting` / `stop_mining`（先切侧栏技能页再点红色停止，避免在别的页面误点；打鸡达标用 `flee_combat` 脱战）。原料采集 `cut_NormalLog`（普通树→NormalLog）、`cut_OakLog`（橡树→OakLog）、`mine_CopperOre`（铜矿石→CopperOre）；弓箭制造 `craft_NormalBow`（2 普通原木 + 1 弓弦 → 普通弓）。

### 特殊规则 `kind: "food"`（战斗食物链）

```json
{"id": "food", "kind": "food", "label": "战斗食物（食物槽指定）",
 "min": 150, "raw_min": 40,                // 熟食下限 / 生料下限
 "recipes": {                              // key = 存档 Food 槽里显示的成品 id
   "Perch":    {"cook": "cook_Perch",    "fish": "fish_Perch"},
   "Mackerel": {"cook": "cook_Mackerel", "fish": "fish_Mackerel"},
   "Beef":     {"cook": "cook_Beef"}     // 没配 fish 则 raw_min 不参与判定
 },
 "entity_match": ["Cooking", "Fishing"],  // 烹饪/钓鱼都算"正在补食物"
 "action_match": ["Perch", "Dock Waters", "Windswept Shores"],
 "cook_stop": "stop_cook", "fish_stop": "stop_fish",
 "stop_when_met": true,
 "note": "..."}
```

- 判定：当前食物 = `state['food']['default']`（存档 `Food` 块，如 Perch）。
  - `have = bank[当前食物]`；生料由官网烹饪配方推导（`recipes.json` 中 Cooking 技能输出该食物的配方原料，如 Perch←RawPerch），`raw_have = bank[该原料]`。`plans.json` 不再写 `raw`。
  - `ok = have >= min 且 (raw_have >= raw_min 或 没配 fish)`。
- 动作：熟食不足且有生料→`cook`；熟食不足且无生料→`fish`；熟食够但生料 < raw_min→`fish`。
- 停止：正在 `Cooking` 且熟食≥min→`cook_stop`；正在 `Fishing` 且生料≥raw_min→`fish_stop`（各管各的一半，避免卡死）。
- 新食物支持：确认官网 Cooking 配方里有该成品及原料 + 在 `recipes` 配好 cook/fish playbook；缺官网配方或没配 playbook 会 `blocked/food_config`。
- `blocked/no_food_route`：没食物且没生料，同时缺 cook/fish playbook。

**判定顺序**

1. 把该目标技能的 `supplies` 按顺序展开去重，逐条算 `ok`；第一条不满足的即 `pending_rule`（独立缺口之间的优先级；输入关系由官网配方自动派生，不依赖顺序）。
2. 当前有动作在跑时（**先查补给规则，再查训练**——否则打鸡 `Combat/Giant Chicken` 会被 `train.actions` 里的 `Combat` 误判成“正在训练”）：
   - 命中某条 supply 的 `action_match`/`entity_match`：
     - 该条仍未达标 → `busy_ok`（正在补货）。`kind=food` 时按动作分半判：`Fishing` 看生料是否到 `raw_min`，`Cooking` 看熟食是否到 `min`。
     - 已达标 + `stop_when_met` + 对应停止 playbook 存在 → 执行停止（`stop_playbook` / `cook_stop` / `fish_stop`），等存档刷新后再判下一步。
     - 已达标但没有停止 playbook → `busy_ok`。
   - 命中该目标 `train.actions`（entity 或 action 名，或 action 包含关键词）→ `busy_ok`（正在练目标技能；若食物规则不满足会在 message 追加 ⚠ 警告但不打断）。
   - 都不是 → `busy_other`（默认不干预）；`interrupt_unrelated=true` 时直接执行下一步 playbook。
3. 空闲时：`pending_step()` —— 先看 `ammo` 守卫（箭袋<min：银行有 `equip_item` 就 `equip_playbook`，没有就 `ensure(含该物品的规则)`）；再对 `pending_rule` 调 `ensure()` 得链上第一个缺口动作；都满足则看 `train`（动态 playbook 由官网数据生成后执行）。全程递归，正常永不 `blocked`。

**blocked 类型（只剩异常兜底）**：`no_plan`（技能没方案）、`no_supply_route`（某规则缺 playbook，配置错误）、`no_food_route` / `food_config`（食物链配置错误）、`train_manual`（训练要手动/未校准）、`repeated_failure`（同状态连续失败 2 次，防乱点）、`ammo_no_route`（仅当 `equip_playbook` 本身缺失才会出现）。`tests/test_planner.js` 断言正常缺料场景一律 `idle_action`。

## ui_map.json：`playbooks.<name>`

```json
"craft_CopperArrows": {
  "label": "弓匠·箭矢·铜制箭矢",
  "expect_entity": "Fletching",        // 存档 ActiveEntityName 校验（主判据）
  "match": ["Copper Arrows"],          // ActiveActionName 关键词（辅助；对不上但实体正确只降级为警告）
  "steps": [
    {"op": "click", "xy": [45, 696], "wait": 1.0},
    {"op": "click", "xy": [340, 195], "wait": 1.0},
    {"op": "click", "xy": [860, 285], "wait": 0.8},
    {"op": "click", "xy": [1315, 983], "wait": 0.3}
  ]
}
```

- `op`: `click` / `move` / `wheel` / `sleep`。`click` 带 `wait`（点后停顿秒数）；`wheel` 带 `notches`（正=上滚）、`gap`（每格间隔，默认 0.05）、`wait`。
- 停止类 playbook 用 `"expect_idle": true`（成功后要求 `ActiveActionName` 为空）。
- `state/ui_map.json` 只需写要新增/覆盖的 playbook，会覆盖合并 `data/ui_map.json`。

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

> 战斗食物不是自己选物品吃，而是看存档 `Food` 槽当前放的是哪种成品（当前是 Perch）。熟食的 `bank` 数量会随战斗进食减少；食物规则按该成品 + 其生料自动补货。

## 给新技能加方案

1. 在 `data/plans.json → skills` 加条目（名字用存档/英文技能名，中文只作别名）。
2. 写 `supplies`：只写库存水位（`items`/`min`）和补料 playbook，**不要写 `needs`**——生产输入由官网配方自动推导。给要自动补的原料建规则并写 playbook，别让任何规则缺 playbook（否则用户最烦的 `blocked` 就出现了）；没有对应规则的原料视为外部库存。阈值按一轮消耗设（例如 240 箭头 / 300 箭矢 ≈ 几千次射击的原料，避免频繁切换）。
3. 给每条规则写 playbook：用 `node scripts/winio.js shot` 截图量坐标 → 写进 `state/ui_map.json` → `node scripts/runner.js play <name>` 验证（现在有 `cut_NormalLog` / `mine_CopperOre` / `hunt_Feathers` / `craft_NormalBow` 等样例）。
4. 采集类资源同样用 playbook 自动补（缺木头→`cut_NormalLog`，缺矿→`mine_CopperOre`，缺羽毛→`hunt_Feathers`）；真正无 UI 自动化途径时才写 `playbook: null` 并告知用户（默认应补全链，正常不出现 blocked）。
5. 若训练动作可以在游戏里通过界面启动并验证，就写 `train.playbook`（）并把 `manual` 设为 false；否则保留 `manual: true` + `hint`。Ranged 的 `train_Ranged_auto` 是数据驱动样例（开战前连点 `进食` 补血，区域/怪物/坐标运行时计算）。
6. 改完跑 `node tests/test_planner.js`（离线决策回归）：会校验 plans 无手写 `needs`、官网配方派生的依赖有效、playbook 完整性、各缺口映射、以及“全链无 blocked”。


### 弹药守卫 `ammo`（如 Ranged）

```json
"ammo": {
  "min": 200,                       // 箭袋（Equipment.Ammo）堆叠数低于此值算不足
  "equip_item": "CopperArrows",     // 空闲时要从银行装进箭袋的物品（需在银行搜索可命中）
  "equip_playbook": "equip_ammo",   // 装弹动作（expect_ammo: true 的 playbook）
  "flee_playbook": "flee_combat",   // 战斗中弹药不足时先脱离
  "note": "…"
}
```

- 空闲且箭袋 < min：银行有 `equip_item` → 执行 `equip_playbook`；没有 → 交给 `supplies` 的箭矢规则（通常去造箭）。
- 正在练该目标且箭袋 < min：先执行 `flee_playbook`，同一 tick 继续补箭/装弹/续练。
- 箭矢类 supply 规则请设 `"include_equipment": true`：`stockOf` 会把 `state['equipment_counts']['Equipment']` 的堆叠数（如 Ammo ×555）计入库存，而不是只算 1 件。
