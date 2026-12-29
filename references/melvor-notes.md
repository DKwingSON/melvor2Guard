# Melvor Idle 2：读档与机制备忘

游戏版本：`v0.11.9-alpha.7`（Godot 4.8 + .NET 10，`Melvor2.exe`）。本笔记来自对这台机器上游戏存档与 `GamesByMalcs.Melvor2.dll` 元数据的实测。

## 存档位置与刷新

- 路径：`%APPDATA%\Games By Malcs\Melvor Idle 2\steam\76561198094030505\saves\save_<uuid>.sav`（`core.findSave()` 自动取最新 `.sav`）。
- 游戏每 **10 秒**自动保存一次（日志 `Saving active save locally`）；同目录 `save_backups/` 有历史备份（可用来观察过去在做什么）。
- `.sav` 是 `.NET BrotliStream` 压缩流，**没有结束标记**：普通 `zlib.brotliDecompressSync(buf)` 会报 `unexpected end of file`；Node 要传 `{ finishFlush: zlib.constants.BROTLI_OPERATION_FLUSH }` 才能接受截断尾（`core.decompressBytes` 已实现）。
- 只读：任何脚本都不写存档、不注入 DLL/不改内存。操作 = 向游戏窗口 `PostMessage` 鼠标/滚轮消息；**判定不靠截图**，截图只用于坐标校准/失败排查。判断「游戏在跑」= `.sav` mtime 距今 ≤ 75s。

## 存档头（解压后前 149 字节，版本 34）

`i32 Version` → `16B UUID` → `str CharacterName` → `str Gamemode` → `i64 DateTime.ToBinary`（高 2 位 Kind，低 62 位 ticks/10µs）→ `str ActiveEntityName` → `str ActiveEntityIcon` → `str ActiveActionName` → `str ActiveActionIcon` → `i32 TotalLevel` → `i64 GP` → `i64 SlayerCoins` → `u8 IsDemo`。字符串是 7-bit 变长长度 + UTF-8（`SaveHeader.WriteTo/ReadFrom` 反汇编确认）。

动作命名（历史备份实测）：

| ActiveEntityName | ActiveActionName 例 |
|---|---|
| Smithing | Copper Bar / Copper Ore… |
| Fletching | Headless Arrows / Copper Arrows… |
| Mining / Fishing / Cooking | Copper Ore / Dock Waters / Perch |
| Combat | 怪物名：Hobgolbin（大哥哥布林 lv12）、Golbin Ambusher（伏击手 lv4）、Blue Slime 等；设置完成前可能为空 |
| Thieving | Thug / Thug Chief |
| Astrology | Ameria / Ceedyr… |
| Agility / Hunting | Climb 1 / Bushland Rabbit |

空闲时实测 `ActiveActionName` 为空串（手动脱战/停止制作后已验证多次；`planner.decide` 以此判空闲）。

## 技能与经验曲线

- 存档里每项技能是 `…\nExperience\x08\0\0\0<double>`，前面是 `MelvorBase:<SkillName>`。**注意存档里不只有一套 `Experience` 字样**：战斗/动作结构里也会再次出现 `MelvorBase:Magic.Experience`、`Beastcrafting` 等，值未必是技能 XP（实测会有极大非法 double 或另一段有限值）。`core.readSkills()` 只能按游戏固定的 25 项技能顺序解析连续技能块，并忽略之后不按下一技能顺序出现的重复命中；不能“扫描所有匹配、后写覆盖”。当前真实存档因此解析为 Magic Lv26（9,651.76 XP）、Beastcrafting Lv14（2,352.16 XP），等级和 914 与 `TotalLevel` 完全一致。
- 等级公式（从 `StandardExperienceTable` IL 反汇编）：`xp(level) = floor(0.25 * Σ_{i=1..level} floor(i + 300 * (2^(1/7))^i))`。用它换算 25 项等级，和存档头 `TotalLevel` 一致（800）。
- 25 项技能英文名与侧栏中文名见 `data/skills.json`。

## 银行记录

- 记录格式（差分相邻存档 + 游戏内银行搜索核对确认）：`[6 字节小端数量][7-bit 变长长度][UTF-8 "MelvorBase:<ItemId>"]` 数量在 ID **之前**。
- **仓库是分片存储的**（2026-12-27 发现并修复）：`Inventory` 主字典（155 项，首条 `NormalLog` ~offset 711、末条 `Beef`）+ 每个自定义页签 `面板N` 各一个独立字典（当前 面板1=6、面板2=61、面板3=8、面板4=0；各块互不重叠，总计 230 项 = UI 的 230/305）。页签块结构：`面板N` 字符串 + 19 字节头（`00 00 00 00 00 ff ff ff 7f 00 00 00 00 ff ff ff 7f 01 00`）+ `i32 count` + count 条上述记录。**旧解析只读 Inventory，漏了 75 项**（例如普通弓 NormalBow 26 在面板2、弓弦 Bowstring 132 在 Inventory 主块，UI「你拥有」显示 26 而旧解析读到 0）。`core.readBank` 现在按 19 字节头签名扫描全存档合并全部页签。
- 页签外还有统计/面板数据也用类似字符串格式（如 面板5 后面的 0 数量条目），靠 `parseBankRec` 严格校验（记录必须能完整解析、count 条全部成功）才合并，避免误读。
- 已核对：游戏内银行搜索"牛肉"→ 生牛肉 / 牛肉三明治 / 牛肉；"鲈鱼"→ 鲈鱼 / 生鲈鱼；面板「拥有」= 合并后的银行数量。

## 食物选择（存档 `Food` 块）

- 存档里有多个 `\x04Food` 开头的块：全局块 `Food <...> MelvorBase:<默认食物>` 后跟配装→食物映射；各技能状态（Agility、Thieving）里还有各自的 `Food` 块，紧跟同技能的 `Toolbelt`。实际技能/战斗进食使用对应技能槽位，不能只看全局默认。2026-12-29 实测切换到 MoonlightMinnow 后，全局 `food.default`、`food.skills.Agility` 为 `MoonlightMinnow`，`food.loadouts` 仍保留各配装自己的映射。
- `core.readFood(d)` 返回 `{'default': ..., 'loadouts': {...}, 'skills': {...}}`；`core.selectedFood(state, skill)` 按技能取实际槽位，缺少专属块时回退 `default`。动态选食后，`planner` 的 `slot_food` 和 `runner.js status` 的「战斗食物」显示实际槽位；`food` 是 `scripts/food_policy.js` 按官网疗效、等级、已校准动作和库存算出的目标。
- 目标食物当前由官方 `food.healing` 排序，候选只来自已校准且当前等级达标的烹饪/鱼料动作；`plans.json` 中食物规则写 `selection:"auto"`，不写固定 `recipes`。当前 Cooking 43 / Fishing 62 算出 `MoonlightMinnow(107) > Perch(99) > Mackerel(82) > Beef(21)`；Beef 没有已校准鱼料生产者，只在没有可持续候选时使用。烹饪/钓鱼降到相应等级以下会重新排序。
- 切换方式：在对应技能/战斗页点食物槽打开「选择食物」弹窗并搜索选择；该页面的技能专属 `Food` 块或全局 `food.default` 随之变化，等下一次自动存档校验。自动切换由 planner 的 `food_select` 执行，模板在 `ui_map.food_select`；战斗和 Agility 已人工验证，Thieving 模板已定位但尚待切换复验。仅修改存档槽位不会改变动态目标；只有自动候选为空时 planner 才回退到当前槽位的官网配方判定。
- 进食实测：战斗页 `进食` 按钮 (795,988)，每点一次吃 1 个食物槽成品（97/340 时连点 3 次回满 340/340，Perch 1009→1006，单次约 +99 HP；满血时点击不消耗）。长时间战斗会自动消耗食物（之前 Beef 从 ~150 吃到 0、HP 掉到 6/340），低血量阈值估算约 20%，所以 tick 的开战 playbook 会先连点 6 次 `进食` 补满。

## 装备 / Loadout

`readEquipment` 解析 `Equipment`、`Loadout1`、`Loadout2` 等分组（槽位 Helmet/Cape/Amulet/Ammo/Weapon/Torso/Offhand/Legs/RingSlot1/Gloves/Boots）。`Equipment` 是当前生效的整套配装，其他 `LoadoutN` 是存档中的备选配装（注意部分 LoadoutN 后紧跟的二进制字节可能被旧正则误读成组名后缀；读组名时应按长度前缀取 token）。当前存档三套：法师（WaterWand/BasicWizardHat…）、战士（Steel2HSword/IronPlatebody…）、射手（WillowBow/HardLeatherBody…）；切换由 `data/ui_map.json → loadouts` 的 OCR 动态文本定位模板完成，不写死下拉行号。"库存含装备" 即把各 Loadout 里的物品也算进 `stockOf`。

## 烹饪与钓鱼（食物链实测）

- 烹饪（Cooking）：`RawPerch→Perch`、`RawMackerel→Mackerel`、`RawBeef→Beef`，各约 3.00s/个；三道配方都在"基础食物 → 蛋白质"列表里（左列 虾/牛肉/鸡肉/鳟鱼/狗鱼、右列 沙丁鱼/鲱鱼/鲈鱼/鲭鱼/月光鲦鱼）。点卡片 → 底部绿色 `制作` (约 1315,983)；制作中右侧红色 `停止` 中心约 (1672,881)。存档头 `Cooking / <成品英文名>`（如 `Cooking / Perch`）。
- 钓鱼（Fishing）：各钓点 100% 产出不同生鱼——`浅滩` 生沙丁鱼+生龙虾；`溪流` 生鳟鱼+生鲑鱼；`莱姆沃尔码头` 生鲈鱼 RawPerch 100%（5–14s/条）；`风啸海岸` 生鲭鱼 RawMackerel 100%（2–7s/条，消耗荧光鳟鱼饵 GlowfinBait）；`微光深海` 需钓鱼等级 73 锁定。存档头 `Fishing / <钓点英文名>`（`Dock Waters`、`Windswept Shores`）。
- 钓鱼所得直接进银行（连续钓 76 条 RawMackerel 由 0→76 已验证）；钓点面板的"你拥有"= 该生鱼银行数量。
- 自动补食物闭环：动态目标熟食不够 → 按官网配方烹饪（`cooking:<动态食物>`）；没生料或生料低于下限 → 按候选绑定的鱼料生产者去对应钓点（当前 MoonlightMinnow→月光溪流 `MoonlitStream`）；达标后 `cooking --stop` / `fishing --stop` 停止。钓鱼动作必须显式选地点卡、子钓点再开始，不能依赖上次子钓点。

## 远程训练要点（存档数据 + 机制）

- Ranged 已到 24 级（19:57 XP 7069）。姿态经验分配：Accurate 每 1000 伤害 400 Ranged XP；LongRange 只有 280（其余给 Defence）。当前姿态为 精准 Accurate。
- 箭矢靠 Fletching 消耗 铜制箭头 + 无头箭 制作；铜制箭矢要求 Ranged 10（已满足）。箭头靠 Smithing 铜锭→铜制箭头。**注意合成配方是 4 铜制箭头 + 4 无头箭 → 5 铜制箭矢**（不是 1:1）。
- **飞羽来源（原以为只能手动）**：腐化农田→巨型鸡 lv7（50 血）：50% 掉 40–70 羽毛（另掉生鸡肉等）。用远程打实测 20 秒 +113 羽毛 / 消耗 4 箭（≈ 5.6 羽毛/箭，净赚巨大）；`ranged:Feathers` playbook 自动来回。其他来源：狩猎野鸡（需陷阱）、牧场养鸡（4 羽毛/小时/只）。
- **原木/铜矿来源**：普通树 Normal Tree → NormalLog（1 原木→21 箭杆；2 原木+1 弓弦→普通弓）；铜矿石 → CopperOre（→铜锭→铜制箭头）。银行现有库存足够起步（NormalLog 1196、CopperOre 9126、CopperBar 4449、Bowstring 132）。
- 生产链（由官网配方自动展开，`plans.json` 只留 `arrows`/`bow` 种子）：CopperArrows ← CopperArrowtips×4 + HeadlessArrows×4；CopperArrowtips ← CopperBar ← CopperOre(采矿)；HeadlessArrows ← ArrowShaft + Feathers（ArrowShaft ← NormalLog 伐木；Feathers 打巨型鸡）；NormalBow ← NormalLog×2 + Bowstring ← Flax。消耗约 13–15 箭/分钟，一轮从 200 补到 300+ 只需 ~1–2 分钟制作。
- **训练输入从官网配方推导（2026-12-29）**：`plans.json` 仅需声明训练动作（推荐由官网等级/XP/h 自动选）而不再列出该动作的耗材。planner 用与执行器相同的 `selectTrainAction` 选择当前配方，再以 `recipeForAction` 读取 `ingredients`，生成直接输入种子后递归推导全部中间产物。例如 Fletching Lv1 选 HeadlessArrows 时推导 ArrowShaft≥600、Feathers≥60、NormalLog；Lv10 改选 CopperArrows 时改为 CopperArrowtips≥240、HeadlessArrows≥240，再递归 CopperBar/CopperOre 与 ArrowShaft/Feathers/NormalLog。Fletching/Smithing/Cooking 的 `supplies` 已清空，Fletching/Smithing/Runecrafting/Crafting/Herblore/Hunting/Beastcrafting 的 `train.item` 已移除；Cooking 会随当前最优配方改为推导 RawMoonlightMinnow，不再固定 RawPerch。训练请求会把该 tick 选中的动作固化进 `trainInfo.item`，确保补料和实际训练一致。
- **装备类别从官网推导**：Ranged 的 `bow` 补给规则改为 `items_from:"weapon:Bow"`，由 `weapon_types.idsOfType()` 解析官网战斗物品中所有 `weapon.type=Bow`，当前 20 把（旧手写清单只有 8 把，漏掉 RaptorBow、WindRipperBow 等）。plans 不再写弓名、`playbook` 或 `action_match`；`expandSupplyRules()` 会自动为第一把有已校准生产者的弓绑定制弓动作和官网配方。其他装备类别可复用 `items_from:"weapon:<type>"`，不再逐项维护物品数组。
- 仍不能去掉的人工约束：Fishing 需要饵料/工具约束，自动选动作会优先 WindsweptShores，但 GlowfinBait 未接入库存判定，因此保留固定 `train.item=RawPerch`；Agility 没有官方动作表，保留 `train.item=Jump1Easy`。Herblore/Hunting 官方 `action_ms` 全为空，现在不再固定动作，而是以每次动作的官网 XP 作为降级排序（当前各只校准一个动作，无实际差异）；官网补齐时间字段后自动改用 XP/h。其余耗材仍从所选动作的官网配方自动推导。
- 战斗食物已按动态策略切到 **MoonlightMinnow**（+107 HP/个，2026-12-29 实测）；食物规则按动态目标自动补货（熟食<150 烹饪，生料<40 钓鱼，战斗安全线 20），并在存档槽位不是目标时自动发出 `food_select`。
- **自动开战已数据驱动**：不再手写怪物分档表。`scripts/sync_game_data.js` 同步 `https://melvor2.com/zh/` 的游戏数据/战斗公式（build 27559172，192 怪 / 78 区域 / 741 装备 / 9 姿态）；`recommend_monster.js` + `choose_monster.mjs` 用存档角色属性调用官网模拟器，按目标技能 XP/h 与官方 `canIdle` 选最优怪并给出食物/弹药消耗；`game_data_driver.js` 动态生成 `ranged`。2026-12-27 21:19 存档 Ranged lv29 + WillowBow + CopperArrows + Perch 的最优安全怪为 `JackOLantern`（腐化农田 lv21，8338 XP/h，19.5s/击，敌人 DPS 4.84，食物 153/h、箭 1040/h；对比 Hobgolbin 6720 XP/h），已实测自动开战并校验 `Combat / Jack O Lantern`。
- **训练中的打断规则**：正常训练不打断；自动中断包括：(a) Ranged 箭袋弹药 <200（空弹保护），(b) 打巨型鸡补羽毛已达 240 → 脱战继续造箭/训练，(c) supply 规则的 `combat_min` 安全线（食物默认 20、Magic 水符文 100）→ 先停止当前训练，再按依赖链补料后续练。全战斗技能（Attack/Strength/Defence/Hitpoints/Ranged/Magic/Prayer/Slayer）以及 Thieving/Agility 都有食物规则；Magic 另有 `WaterRune`/`RuneEssence` 补给链，Ranged 另有弹药守卫。空闲时若检测到“你阵亡了”弹窗，会自动点击“重生”并继续当前目标。

## 扒窃要点（2026-12-28 实测）

- 扒窃页默认显示海滨港；顶部「选择地点」(340,108) → 面板中农贸集市「选择」(1197,382) → 农夫「开始」(494,368) 或草药师「开始」(493,592)。存档头分别为 `Thieving / Farmer` / `Thieving / Herbalist`；停止后 `ActiveActionName` 为空。
- 失败会掉血，回血消耗食物槽成品（当前 Perch）。顶部绿色「进食」按钮 (1421,96) 每点一次吃 1 个；实测 164/370 → 370/370 消耗 3 个 Perch，满血点击不消耗。`thieving` 开始前连点 6 次进食补血。
- 农贸集市草药师：要求扒窃 38，基础间隔 3000ms，官网基础 XP=25，失败掉血、界面最大伤害 100；感知 251。2026-12-28 截图（41 级、隐匿 81、地点修正后的界面值）成功率 53.55%。官网 Lv42、隐匿 82 加当前工具带 `+3% XP / -5% 眩晕` 时期望约 12,278 XP/h。
- 农贸集市农夫：要求扒窃 25，基础间隔 3000ms，官网基础 XP=19，失败掉血、界面最大伤害 72；感知 185。Lv42、隐匿 82 加当前工具带时成功率约 63.86%，期望约 12,204 XP/h，略低于草药师。自动训练**不再固定农夫或排除草药师**；`scripts/thieving_policy.js` 按当前等级/工具带和官网目标数据实时算期望 XP/h，Lv42 当前选 Herbalist，隐匿变化时赢家可能切换为 Farmer。只有 `ui_map.playbooks.thieving.actions` 里已校准的动作参与候选；**训练优先选战利品尚未集齐的已校准目标，全部集齐时才回退到纯期望 XP/h 最优**。
- 盗窃战利品完成度：存档 `Thieving.Statistics.ThievingItemGained`（`core.readState().thieving_item_gained`，81 个当前已获得物品）与 `scripts/game_data/thieving_loot.json` 中该目标的 `common`/`rare`/`completion` 掉落表去重后的 `all` 集合比较；任一所列物品计数为 0 即视为该目标尚未集齐。掉落表由已安装游戏的 `MelvorBase.json` 生成（`node scripts/sync_thieving_loot.js --game "<安装目录>"`），不手写。当前已校准强盗营地三张 NPC 卡：`BanditFletcher`、`BanditWoodcutter`、`BanditLeader`（Lv57 的 Bandit Leader 有 14 件战利品、当前只获得 1 件；期望约 14,340 XP/h）。
- 存档里可解析每个技能的 `Toolbelt` 字典（`scripts/core.js → readToolbelt`）。当前 Thieving 工具带为 `Helmet=Balaclava`、`Tool=Lockpick`、`Utility1=ThugChiefRing`，对应隐匿 `+15 +25`；加 Thieving 等级 42 得 82（界面当时显示 81 是 Lv41）。`ThugChiefRing` 还带 `+3% Thieving XP`、`-5% Thieving Stun interval`。官方装备 tooltip 加成同步在 `scripts/game_data/thieving.json`，带目标限定的加成（如各种钥匙的 `for Locked ... Chest only`）不会当作通用加成。
- 官方公式：`success = min(1, (100 + Stealth) / (100 + 感知))`；`期望尝试时长 = 基础间隔 + (1 - success) × 眩晕时长`，官方 `skill-rates` 模块的眩晕常量为 2000ms；`Stealth = floor((等级 + 固定隐匿) × (1 + 百分比隐匿/100))`。期望 XP/h = `success × 每次成功 XP × 3600000 / 期望尝试时长`。感知/动作间隔/阶段数/XP 来自官网赚钱排行页内嵌数据，装备加成来自官网盗窃指南的 tooltip，眩晕来自官方 `skill-rates`。目标最大单次伤害不在这些官方数据里，因此未伪造或估计。
- 地点干扰（例如农贸集市的 `Peculiar Tool` 用 `Farmer's Scythe` 解锁，给 `-5% Thieving Interval`）尚未从存档自动解析；如果页面/观测提供了可靠值，可通过 `state.thieving.interval_percent`、`target_perception_percent`、`stealth` 等字段覆盖。不能用固定值假装当前状态。离线测试覆盖了：等级 42 + 当前工具带时 Herbalist 胜出、隐匿 150 时 Farmer 胜出、30 级时 Herbalist 未解锁所以 Farmer 胜出。
- 方案 `plans.json → skills.Thieving` 带 `kind:"food"` 规则：熟食下限 400、生料下限 100、`combat_min: 20`；空闲且食物不足时按当前技能/默认食物槽自动烹饪/钓鱼补足。训练中熟食低于安全线会先停止当前目标补料，避免失败掉血耗尽食物。Agility 同样有食物规则（下限 400/100），战斗技能下限为 150/40，均带 `combat_min: 20`。
- Thieving 与 Agility 也有独立食物槽，当前均为 `MoonlightMinnow`；已校准烹饪卡片 `(940,590)` 与月光溪流钓鱼动作 `MoonlitStream`（子钓点 `(1383,608)`），目标由动态选食计算，不再在 `recipes` 写死。Thieving 的食物选择面板坐标已定位，但首次自动切换仍需以存档校验结果为准。

## 进度口径

- 游戏官方 Completion 为六项等权平均（各约 16.67%）：Skills（25 项技能、每项上限 99，共 2475 总等级）、Items、Mastery Guild、Pets、Bestiary、Quests（官网 meta：`levelCap:99`）。`status` 里的 `save_progress` 只计算 Skills 项（total_level / 2475），**不是**官方六项总完成度；不要把它当六项总完成度汇报。
- 按需的“全局状态”汇报（`node scripts/global_report.js render`，仅用户明确说“看全局状态 / 全体技能等级 / 游戏完成度”等时使用）从存档组件计算完整六项：存档里的 `Bank.Statistics.BankItemFound`、`Combat.Statistics.CombatEnemyKilled`、各技能的 `Pets` / `MasteryGuild`、`Quests.Quests` 状态（3=完成）以及 25 项 `Experience`；总完成度为六项百分比等权平均。分母与忽略项来自已安装游戏的 `MelvorBase.json` 生成物 `scripts/game_data/completion.json`（`node scripts/sync_completion_data.js --game "<安装目录>"`；`IgnoreCompletion` 的物品/怪物/任务不计）。
- 当前存档解析限制：精通公会条件中的狩猎日志类条件（`HuntingMaxLevelAnimals` / `HuntingUniqueRareSpeciesFound` / `HuntingUniqueCollectablesFound`）无法从存档判定，按未完成计并由全局汇报正文注明（当前存档为 15 项），因此实际完成度可能略高。`scripts/completion.js` 对该类未知条件返回 `null` 并计数为 `undecoded_tasks`，不得静默当作已完成。
- 目标进度 `target_progress`（`goal.percent`）= 当前练级节点从设置目标时的 `start_xp` 快照到 `XP_TABLE[target_level]` 的 XP 比例；100% 即达标并进入保底/下一阶段。
- 旧目标没有 `target_level`：按旧逻辑无限训练，进度百分比为空。
