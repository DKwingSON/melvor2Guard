# 技能级 PlayBook 双重验证记录

规则：每个技能级 playbook 必须通过**两轮真实 MCP 执行**（每轮的启动动作与 stop 动作都成功并校验存档），才可标记为完成。未完成项保持 pending。

| Skill / PlayBook | 状态 | 第 1 轮证据 | 第 2 轮证据 | 备注 |
|---|---|---|---|---|
| Firemaking / `firemaking` | ✅ 2/2 | 01:44:13 `TeakLog` → `Firemaking / Teak Log` OK；01:44:29 stop → 空闲 OK | 01:44:40 `TeakLog` OK；01:44:49 stop → 空闲 OK | 已校准普通/橡/柳/柚木卡片与停止按钮 |
| Astrology / `astrology` | ✅ 2/2 | 01:48:04 `Iridan` → `Astrology / Iridan` OK；01:48:18 stop → 空闲 OK | 01:48:28 `Iridan` OK；01:48:39 stop → 空闲 OK | 已校准第一排 5 个星座与停止按钮 |
| Agility / `agility` | ✅ 2/2 | 01:50:33 `Jump1Easy` → `Agility / Jump 1` OK；01:50:39 stop → 空闲 OK | 01:50:48 `Jump1Easy` OK；01:51:00 stop → 空闲 OK | 已校准跳跃1简单/高级路线与停止 |
| Crafting / `crafting` | ✅ 2/2 | 01:52:55 `HardLeatherChaps` → `Crafting / Hard Leather Chaps` OK；01:53:10 stop → 空闲 OK | 01:53:19 `HardLeatherChaps` OK；01:53:29 stop → 空闲 OK | 皮革盔甲·硬质皮革长裤；缺皮革补给链 |
| Runecrafting / `runecrafting` | ✅ 2/2 | 01:55:12 `ChaosRune` → `Runecrafting / Chaos Rune` OK；01:55:30 stop → 空闲 OK | 01:55:41 `ChaosRune` OK；01:55:49 stop → 空闲 OK | 标准符文·混沌符文；缺符文精华补给链 |
| Herblore / `herblore` | ✅ 2/2 | 01:57:32 `MiningPotionP1A` → `Herblore / Mining Potion P1-A` OK；01:57:40 stop → 空闲 OK | 01:57:49 `MiningPotionP1A` OK；01:58:00 stop → 空闲 OK | 技能药水·采矿药水P1-A；缺原料补给链 |
| Beastcrafting / `beastcrafting` | ✅ 2/2 | 02:01:02 `RabbitFootNecklace` → `Beastcrafting / Rabbit Foot Necklace` OK；02:01:09 stop → 空闲 OK | 02:01:19 `RabbitFootNecklace` OK；02:01:29 stop → 空闲 OK | 野兽配饰·兔脚项链；缺原料补给链 |
| Hunting / `hunting` | ✅ 2/2 | 02:04:13 `WildChicken` → `Hunting / Wild Chicken` OK；02:04:30 stop → 空闲 OK | 02:04:39 `WildChicken` OK；02:04:49 stop → 空闲 OK | 灌木地·野鸡；消耗圈套陷阱（BasicSnare），缺补给链 |
| Woodcutting / `cutting` | ✅ 2/2 | 02:10:22 `MapleLog` → `Woodcutting / Maple Tree` OK；02:10:30 stop → 空闲 OK | 02:10:40 `MapleLog` OK；02:10:51 stop → 空闲 OK | Normal/Oak/Maple 模板；本次用 MapleLog 验证 |
| Mining / `mining` | ✅ 2/2 | 02:11:00 `CopperOre` → `Mining / Copper Ore` OK；02:11:10 stop → 空闲 OK | 02:11:20 `CopperOre` OK；02:11:30 stop → 空闲 OK | 仅 CopperOre |
| Fishing / `fishing` | ✅ 2/2 | 02:26:11 `RawPerch` → `Fishing / Dock Waters` OK（UI 模板采样）；02:26:22 stop → 空闲 OK | 02:26:30 `RawPerch` → `Fishing / Dock Waters` OK（UI 模板命中）；02:26:40 stop → 空闲 OK | 已修复：先打开右侧「选择钓点」下拉并选第一项 `码头水域` 再开始；需先停止当前钓鱼再切换钓点。Windswept/其他钓点未单独实跑 |
| Cooking / `cooking` | ✅ 2/2 | 02:13:30 `Perch` → `Cooking / Perch` OK；02:13:40 stop → 空闲 OK | 02:14:35 `Perch` → `Cooking / Perch` OK；02:14:50 stop → 空闲 OK | Perch 模板已校验（UI 模板命中/采样）；另两张配方未单独实跑 |
| Smithing / `smithing` | ✅ 2/2 | 02:15:29 `CopperBar` → `Smithing / Copper Bar` OK（UI 模板采样）；02:15:39 stop → 空闲 OK | 02:15:50 `CopperBar` OK（UI 模板命中）；02:16:00 stop → 空闲 OK | CopperBar 模板已校验；CopperArrowtips 未单独实跑 |
| Fletching / `fletching` | ✅ 2/2 | 02:16:31 `HeadlessArrows` → `Fletching / Headless Arrows` OK（UI 模板采样）；02:16:40 stop → 空闲 OK | 02:16:50 `HeadlessArrows` OK（UI 模板命中）；02:17:00 stop → 空闲 OK | HeadlessArrows 模板已校验；其余 3 个配方未单独实跑 |
| Thieving / `thieving` | ✅ 2/2 | 02:18:30 动态选优→`Thieving / Herbalist` OK（UI 模板命中）；02:18:50 按当前动作→Herbalist 停止按钮，空闲 OK | 02:19:00 `Thieving / Herbalist` OK；02:19:20 停止→空闲 OK | 02:17:57 首轮 stop 曾一次未生效，重试成功；随后两轮完整成功。当前策略依据存档选出 Herbalist |
| Ranged / `ranged` | ✅ 2/2（训练/停止） | 02:20:00 动态选怪→`Combat / Jack O Lantern` OK；02:20:21 stop → 空闲 OK | 02:20:30 动态选怪→`Combat / Jack O Lantern` OK；02:20:49 stop → 空闲 OK | 训练+脱战已两轮复核；`Feathers` 产出与 `equip` 装弹模板未在本轮单独实跑 |
| Hitpoints / `hitpoints` | ✅ 2/2 | 02:08:00 `Combat / Jack O Lantern` OK；02:08:19 stop → 空闲 OK | 02:08:30 `Combat / Jack O Lantern` OK；02:08:49 stop → 空闲 OK | 复用远程战斗流程；不切换装备（恢复此前误删的记录，权威证据见提交 `14b355b`） |
| Defence / `defence` | ✅ 2/2 | 02:30:40 `defence` → `Combat / Jack O Lantern` OK（步骤含长距姿态 `[447,756]`）；期间 Defence XP 22925 → 22934.96；02:31:14 stop → 空闲 OK | 02:31:20 `defence` → `Combat / Jack O Lantern` OK；02:31:41 stop → 空闲 OK | 复用 `ranged` 动态选怪，开战前点角色面板「长距」姿态；不切换装备，长距姿态同时给 Defence/Ranged XP |
| Prayer / `prayer` | ✅ 2/2 | 02:37:15 `prayer` → `Combat / Jack O Lantern` OK（先取消旧祝祭→选 `守卫`→关弹窗）；Prayer XP 14266.92 → 14291.21（30s），Ranged 也在涨；02:38:11 stop → 脱战并清空祝祭，空闲 OK | 02:38:22 `prayer` → `Combat / Jack O Lantern` OK；Prayer XP 14293.05 → 14313.47（30s）；02:39:12 stop → 空闲 OK | 复用 `ranged` 动态选怪；Guard 在战斗中自动生效并消耗祝祭点（63→53→36）；`prayer` 启动前先 `取消选择` 保证重复运行不反向切换。不切换装备 |
| Slayer / `slayer` | ✅ 2/2 | 02:42:36 `slayer` → `Combat / Hobgolbin` OK（[45,340]→[751,893]）；Slayer XP 10189.5 → 10227.75（30s）；02:43:21 stop → 空闲 OK | 02:43:29 `slayer` → `Combat / Hobgolbin` OK；Slayer XP 10227.75 → 10253.25（30s）；02:44:12 stop → 空闲 OK | 任务卡「跳转至敌人」直接开战当前任务怪；实测 Scarecrow 93/93 完成后自动接新任务 Hobgolbin 1/48 并继续战斗。复用远程战斗，不切换装备 |
| Attack | 未建 playbook | — | — | manual |
| Strength | 未建 playbook | — | — | manual |
| Magic | 未建 playbook | — | — | manual |
| Farming / `farming` | ⏳ 1/2（待第2轮） | 02:51:57 `Lettuce` → 生菜两块收获+补种，`[OK] Farming XP +154.5（6461.19 → 6615.69）`；另 02:50:27 校准阶段酸模草收获实测 6372.61 → 6461.19（+88.58） | 待作物成熟后实跑第 2 轮（生菜种植约 05:20、酸模草约 05:50 后成熟） | 收获+补种是瞬时动作，无 ActiveAction 可 stop；`farming` 用 `expect_skill_xp: Farming` 校验。计划保持 manual（自动收获需商店购买农场帮工I+Wine，当前未购买、Wine 仅1） |
| Ranching | 未建 playbook | — | — | manual |
