# 方案与 playbook 数据结构

三个文件共同决定值守行为：

| 文件 | 作用 | 谁写 |
|---|---|---|
| `state/goals.json` | 当前要练的**单个**技能 `target` | `runner.py set-goals <技能>` |
| `state/scheduler.json` | Windows 计划任务名/周期/命令/日志路径 | `runner.py install-scheduler` |
| `data/plans.json` | 每个技能：耗材水位规则 `supplies[]` + 训练动作 `train` | 技能自带，按需扩充 |
| `data/ui_map.json` + `state/ui_map.json` | 操作步骤（点击/滚轮序列） | 技能自带，校准后覆盖 |

`tick` 每轮还会写 `state/summary.md`（现状摘要，覆盖）与 `state/history.md`（一行/轮，保留最近 500 行），并由计划任务把 stdout/stderr 追加到 `state/tick.log`。

## goals.json（每次只有一个目标技能）

```json
{"target": "Ranged", "label": "远程",
 "created": "2026-12-27 13:10:00", "interrupt_unrelated": false, "note": ""}
```

- `target` 只有一个技能英文名；改目标用 `runner.py set-goals <新技能>` 覆盖（旧字段 `targets: [...]` 仅作兼容读取第一项）。
- `interrupt_unrelated=false`：只在自己**空闲**时接管；正在做的无关动作不打断。
- `interrupt_unrelated=true`：无视当前动作，直接按计划执行（用户说"接管/别管现在在干嘛"时用 `set-goals ... --interrupt`）。

## scheduler.json（Windows 计划任务，5 分钟粒度）

```json
{"type": "windows-schtasks", "name": "MelvorIdleTrainer", "minutes": 5,
 "command": "C:\\Users\\<你>\\.workbuddy\\skills\\melvor-idle-trainer\\scripts\\run_tick.cmd",
 "python": "C:\\...\\python.exe",
 "log": "C:\\Users\\<你>\\.workbuddy\\skills\\melvor-idle-trainer\\state\\tick.log",
 "created": "2026-12-27 14:21:17"}
```

- 由 `runner.py install-scheduler` 调用 `schtasks /Create /SC MINUTE /MO 5` 安装（`/F` 覆盖同名任务），生成 `scripts/run_tick.cmd`（`python runner.py tick --quiet >> state/tick.log 2>&1`）。`uninstall-scheduler` 删除任务并清理记录。
- 任务以当前用户交互式令牌运行（`LogonType=InteractiveToken`）：锁屏可用，但要求用户已登录、电脑未睡眠/关机；WorkBuddy 不必运行。
- 改节拍：`install-scheduler --minutes N`（重装覆盖）。旧的 WorkBuddy Agent Host 自动化（`automation.json`）已弃用。

## plans.json：`skills.<SkillName>`

```json
"Ranged": {
  "label": "远程",
  "train": {
    "label": "远程战斗（自动选怪）", "playbook": "train_Ranged_lv12", "manual": false,
    "tiers": [                                                    // 可选：按目标技能当前等级选最高可用档
      {"min_level": 12, "playbook": "train_Ranged_lv12", "label": "大哥哥布林 lv12"},
      {"min_level": 4,  "playbook": "train_Ranged_lv4",  "label": "哥布林伏击手 lv4"},
      {"min_level": 1,  "playbook": "train_Ranged_lv1",  "label": "哥布林 lv1"}
    ],
    "actions": ["Ranged", "Combat"],                              // 存档 entity/action 命中即视为在练目标（busy_ok）
    "hint": "给 agent/用户看的说明：缺失时怎么手动开始或校准"
  },
  "supplies": [
    {"id": "arrows", "label": "箭矢",
     "items": ["CopperArrows", "IronArrows", "SteelArrows"],   // 任一即可，求和
     "min": 300,                                                // 低于此值算缺
     "include_equipment": false,                               // true 时把已装备（任一 Loadout）也算库存
     "playbook": "craft_CopperArrows",                          // 缺货时执行的 playbook；null=只能报警
     "action_match": ["Copper Arrows"],                        // 存档里 ActiveActionName 包含这些词即视为"正在补这项"
     "entity_match": [],                                        // 可选：ActiveEntityName 命中即视为"正在补这项"（如 ["Fishing"]）
     "stop_playbook": "stop_fletching",                        // 达标后用于停止的 playbook（默认 stop_craft；锻造 stop_smithing，弓匠 stop_fletching）
     "stop_when_met": true,                                     // 库存达标后是否自动停止（转入下一步）
     "note": "4 铜制箭头+4 无头箭→5 铜制箭矢"}
  ]
}
```

- `train.tiers`：planner 取 `min_level <= 目标技能 level` 且 playbook 存在于 ui_map 的最高档；没有 tiers 就照旧用 `train.playbook`。`playbook` 字段仍保留为最高档名，方便 `manual` 判定与旧逻辑兼容。
- 现已配置：Ranged 三档 `train_Ranged_lv1/lv4/lv12`（哥布林森林 lv1/lv4/lv12），`stop_smithing` / `stop_fletching`（先切侧栏技能页再点红色停止，避免在别的页面误点）。

### 特殊规则 `kind: "food"`（战斗食物链）

```json
{"id": "food", "kind": "food", "label": "战斗食物（食物槽指定）",
 "min": 150, "raw_min": 40,                // 熟食下限 / 生料下限
 "recipes": {                              // key = 存档 Food 槽里显示的成品 id
   "Perch":    {"raw": "RawPerch",    "cook": "cook_Perch",    "fish": "fish_Perch"},
   "Mackerel": {"raw": "RawMackerel", "cook": "cook_Mackerel", "fish": "fish_Mackerel"},
   "Beef":     {"raw": "RawBeef",     "cook": "cook_Beef"}     // 没配 fish 则 raw_min 不参与判定
 },
 "entity_match": ["Cooking", "Fishing"],  // 烹饪/钓鱼都算"正在补食物"
 "action_match": ["Perch", "Dock Waters", "Windswept Shores"],
 "cook_stop": "stop_cook", "fish_stop": "stop_fish",
 "stop_when_met": true,
 "note": "..."}
```

- 判定：当前食物 = `state['food']['default']`（存档 `Food` 块，如 Perch）。
  - `have = bank[当前食物]`，`raw_have = bank[recipe.raw]`。
  - `ok = have >= min 且 (raw_have >= raw_min 或 没配 fish)`。
- 动作：熟食不足且有生料→`cook`；熟食不足且无生料→`fish`；熟食够但生料 < raw_min→`fish`。
- 停止：正在 `Cooking` 且熟食≥min→`cook_stop`；正在 `Fishing` 且生料≥raw_min→`fish_stop`（各管各的一半，避免卡死）。
- 新食物支持：在 `recipes` 加一条 + 校准 cook/fish playbook；没配会 `blocked/food_config`。
- `blocked/no_food_route`：没食物且没生料，同时缺 cook/fish playbook。

**判定顺序**

1. 把该目标技能的 `supplies` 按顺序展开去重，逐条算 `ok`；第一条不满足的即 `pending_rule`。
   → 因此把原料规则写在消耗它的规则**前面**（铜锭→铜制箭头→箭矢；箭杆/羽毛→无头箭→箭矢；食物放最前）。
2. 当前有动作在跑时：
   - 命中该目标 `train.actions`（entity 或 action 名，或 action 包含关键词）→ `busy_ok`（正在练目标技能；若食物规则不满足会在 message 追加 ⚠ 警告但不打断）。
   - 命中某条 supply 的 `action_match`/`entity_match`：
     - 该条仍未达标 → `busy_ok`（正在补货）。`kind=food` 时按动作分半判：`Fishing` 看生料是否到 `raw_min`，`Cooking` 看熟食是否到 `min`。
     - 已达标 + `stop_when_met` + 对应停止 playbook 存在 → 执行停止（`stop_playbook` / `cook_stop` / `fish_stop`），等存档刷新后再判下一步（即使下一步是 `blocked/train_manual` 也会停，避免无限囤积）。
     - 已达标但没有停止 playbook → `busy_ok`。
   - 都不是 → `busy_other`（默认不干预）；`interrupt_unrelated=true` 时直接执行下一步 playbook。
3. 空闲时：`pending_rule` 有可执行动作 → 执行；否则看 `train`：playbook 存在就执行，没有就用 `manual/hint` 报 `blocked`。

**blocked 类型**：`no_plan`（技能没方案）、`no_supply_route`（缺货且 `playbook:null`）、`no_food_route`（没食物且无生料/无烹饪钓鱼方案）、`food_config`（食物槽成品未配置 recipes）、`train_manual`（训练要手动/未校准）、`repeated_failure`（同状态连续失败 2 次）。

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
| CopperArrows | Fletching | 4 CopperArrowtips + 4 HeadlessArrows → 5 CopperArrows | 2.00s | 弓匠 → 箭矢 → 铜制箭矢 (860,285)；要求 远程等级10 |
| Perch（熟鲈鱼，回血高） | Cooking | 1 RawPerch → 1 Perch | 3.00s | 烹饪 → 基础食物 → 蛋白质 → 鲈鱼 (940,415) → 制作 (1315,983) |
| Mackerel（熟鲭鱼） | Cooking | 1 RawMackerel → 1 Mackerel | 3.00s | 烹饪 → 鲭鱼 (940,503) → 制作 (1315,983) |
| Beef（熟牛肉） | Cooking | 1 RawBeef → 1 Beef | 3.00s | 烹饪 → 牛肉 (640,320) → 制作 (1315,983) |
| RawPerch | Fishing | 莱姆沃尔码头：生鲈鱼 100%（5–14s/条） | — | 钓鱼 → 莱姆沃尔码头 (960,150) → 开始钓鱼 (约 1522–1589,723) |
| RawMackerel | Fishing | 风啸海岸：生鲭鱼 100%（2–7s/条，吃荧光饵） | — | 钓鱼 → 风啸海岸 (1227,150) → 开始钓鱼 (约 1522–1589,723) |

> 战斗食物不是自己选物品吃，而是看存档 `Food` 槽当前放的是哪种成品（当前是 Perch）。熟食的 `bank` 数量会随战斗进食减少；食物规则按该成品 + 其生料自动补货。

## 给新技能加方案

1. 在 `data/plans.json → skills` 加条目（名字用存档/英文技能名，中文只作别名）。
2. 按「原料在前、成品在后」写 `supplies`，阈值按一轮战斗/一段时间消耗设（例如 240 箭头 / 300 箭矢 ≈ 几千次射击的原料，避免频繁切换）。
3. 给每个需要自动补货的规则写 playbook：用 `winio.py shot` 截图量坐标 → 写进 `state/ui_map.json` → `runner.py play <name>` 验证。
4. 纯采集/无法自动补货的耗材写 `playbook: null`，让循环在你手动处理前报警而不乱动。
5. 若训练动作可以在游戏里通过界面启动并验证，就写 `train.playbook`（或按等级分档 `tiers`）并把 `manual` 设为 false；否则保留 `manual: true` + `hint`。Ranged 的 `train_Ranged_lv*` 是标准样例（开战前连点 `进食` 补血）。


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
- 箭矢类 supply 规则请设 `"include_equipment": true`：`stock_of` 会把 `state['equipment_counts']['Equipment']` 的堆叠数（如 Ammo ×555）计入库存，而不是只算 1 件。
