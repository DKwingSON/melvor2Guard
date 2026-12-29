# 技能级 PlayBook 双重验证记录

规则：每个技能级 playbook 必须通过**两轮真实 CLI 执行**（`node scripts/runner.js play <playbook>`，每轮的启动动作与 stop 动作都成功并校验存档），才可标记为完成。未完成项保持 pending。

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
| Mining / `mining` | ✅ 2/2 | 02:11:00 `CopperOre` → `Mining / Copper Ore` OK；02:11:10 stop → 空闲 OK；23:52 `Topaz` → `Mining / Topaz Vein` OK；stop → 空闲 OK | 02:11:20 `CopperOre` OK；02:11:30 stop → 空闲 OK；23:52 `Topaz` OK（UI 模板命中）；stop → 空闲 OK | 已校准 CopperOre（开始按钮 `[897,539]`）与 Topaz（黄宝石矿脉，开始按钮 `[643,971]`） |
| Fishing / `fishing` | ✅ 2/2 | 02:26:11 `RawPerch` → `Fishing / Dock Waters` OK（UI 模板采样）；02:26:22 stop → 空闲 OK | 02:26:30 `RawPerch` → `Fishing / Dock Waters` OK（UI 模板命中）；02:26:40 stop → 空闲 OK | 已修复：先打开右侧「选择钓点」下拉并选第一项 `码头水域` 再开始；需先停止当前钓鱼再切换钓点。Windswept/其他钓点未单独实跑 |
| Cooking / `cooking` | ✅ 2/2 | 02:13:30 `Perch` → `Cooking / Perch` OK；02:13:40 stop → 空闲 OK | 02:14:35 `Perch` → `Cooking / Perch` OK；02:14:50 stop → 空闲 OK | Perch 模板已校验（UI 模板命中/采样）；另两张配方未单独实跑 |
| Smithing / `smithing` | ✅ 2/2 | 02:15:29 `CopperBar` → `Smithing / Copper Bar` OK（UI 模板采样）；02:15:39 stop → 空闲 OK | 02:15:50 `CopperBar` OK（UI 模板命中）；02:16:00 stop → 空闲 OK | CopperBar 模板已校验；CopperArrowtips 未单独实跑 |
| Fletching / `fletching` | ✅ 2/2 | 02:16:31 `HeadlessArrows` → `Fletching / Headless Arrows` OK（UI 模板采样）；02:16:40 stop → 空闲 OK | 02:16:50 `HeadlessArrows` OK（UI 模板命中）；02:17:00 stop → 空闲 OK | HeadlessArrows 模板已校验；其余 3 个配方未单独实跑 |
| Thieving / `thieving` | ✅ 2/2 | 02:18:30 动态选优→`Thieving / Herbalist` OK（UI 模板命中）；02:18:50 按当前动作→Herbalist 停止按钮，空闲 OK | 02:19:00 `Thieving / Herbalist` OK；02:19:20 停止→空闲 OK | 02:17:57 首轮 stop 曾一次未生效，重试成功；随后两轮完整成功。当前策略依据存档选出 Herbalist |
| Ranged / `ranged` | ✅ 2/2（训练/停止） | 02:20:00 动态选怪→`Combat / Jack O Lantern` OK；02:20:21 stop → 空闲 OK | 02:20:30 动态选怪→`Combat / Jack O Lantern` OK；02:20:49 stop → 空闲 OK | 训练+脱战已两轮复核；`Feathers` 产出与 `equip` 装弹模板未在本轮单独实跑 |
| Hitpoints / `hitpoints` | ✅ 2/2 | 02:08:00 `Combat / Jack O Lantern` OK；02:08:19 stop → 空闲 OK | 02:08:30 `Combat / Jack O Lantern` OK；02:08:49 stop → 空闲 OK | 复用远程战斗流程；不切换装备（恢复此前误删的记录，权威证据见提交 `14b355b`） |
| Defence / `defence` | ✅ 2/2 | 02:30:40 `defence` → `Combat / Jack O Lantern` OK（步骤含长距姿态 `[447,756]`）；期间 Defence XP 22925 → 22934.96；02:31:14 stop → 空闲 OK | 02:31:20 `defence` → `Combat / Jack O Lantern` OK；02:31:41 stop → 空闲 OK | 当时复用 `ranged` 选怪并点固定长距坐标；2026-12-29 后已改为按目标 `Defence` 与当前武器动态计算姿态（当前弓为 LongRange/长距），见下方复查。不切换单件装备 |
| Prayer / `prayer` | ✅ 2/2 | 02:37:15 `prayer` → `Combat / Jack O Lantern` OK（先取消旧祝祭→选 `守卫`→关弹窗）；Prayer XP 14266.92 → 14291.21（30s），Ranged 也在涨；02:38:11 stop → 脱战并清空祝祭，空闲 OK | 02:38:22 `prayer` → `Combat / Jack O Lantern` OK；Prayer XP 14293.05 → 14313.47（30s）；02:39:12 stop → 空闲 OK | 复用 `ranged` 动态选怪；Guard 在战斗中自动生效并消耗祝祭点（63→53→36）；`prayer` 启动前先 `取消选择` 保证重复运行不反向切换。不切换装备 |
| Slayer / `slayer` | ✅ 2/2 | 02:42:36 `slayer` → `Combat / Hobgolbin` OK（[45,340]→[751,893]）；Slayer XP 10189.5 → 10227.75（30s）；02:43:21 stop → 空闲 OK | 02:43:29 `slayer` → `Combat / Hobgolbin` OK；Slayer XP 10227.75 → 10253.25（30s）；02:44:12 stop → 空闲 OK | 任务卡「跳转至敌人」直接开战当前任务怪；实测 Scarecrow 93/93 完成后自动接新任务 Hobgolbin 1/48 并继续战斗。复用远程战斗，不切换装备 |
| Attack / `attack` | ✅ 2/2 | 06:19:36 `attack` → `Combat / Scarecrow`（Corrupted Farmlands，戳刺 `[315,755]`）OK；Attack XP 28046.98 → 28113.54，Strength 3965.48 不变；06:20:16 stop → 空闲 OK | 06:20:22 `attack` → `Combat / Scarecrow` OK；Attack XP 28160.55 → 28205.06；06:21:06 stop → 空闲 OK | 需近战武器（SteelSword）；运行时会校验武器类型，弓/法杖会明确报错；守卫不自动切装备，本次验证经用户授权临时切到战士 Loadout，验证后已恢复射手。注：以上旧 `[315,755]` 仅适用于 SteelSword 布局；现已改为求解器按目标技能/当前武器动态选姿态，再由本地化标签 OCR 点击，见下方复查。 |
| Strength / `strength` | ✅ 2/2 | 06:25:32 `strength` → `Combat / Hobgolbin`（Golbin Forest，`[448,755]` 劈砍）OK；Strength XP 3979.48 → 4018.68（同时 Attack +17.47）；06:26:16 stop → 空闲 OK | 06:26:22 `strength` → `Combat / Hobgolbin` OK；Strength XP 4038.28 → 4076.08；06:27:06 stop → 空闲 OK | 06:21 首次尝试推荐了 Slime Forest（Slayer Zones），但旧脚本只点「战斗区域」落到 Giant Chicken，未计入；已修复区域类别/白名单、区域列表滚顶与严格动作名校验后重跑两轮。需近战武器。旧 `[448,755]` 仅适用于 SteelSword 布局；Steel2HSword 下该点是格挡。2026-12-29 后续又取消区域白名单、改为由求解器动态计算姿态（不再写死优先顺序），见下方复查。 |
| Magic / `magic` | ✅ 2/2 | 06:27:38 `magic` → `Combat / Giant Chicken` OK（法师 Loadout：WaterWand，默认水法术）；Magic XP 1266.88 → 1280.60；WaterRune 121 → 114；06:28:26 stop → 空闲 OK | 06:28:32 `magic` → `Combat / Giant Chicken` OK；Magic XP 1297.96 → 1308.60；WaterRune 110 → 103；06:29:16 stop → 空闲 OK | 需法杖/魔杖（运行时校验武器类型）；当时不点击姿态；2026-12-29 后已改为按目标 Magic 与当前武器动态算姿态，当前 WaterStaff 单姿态跳过点击，见下方复查。使用当前已选法术 |
| Farming / `farming` | ✅ 2/2 | 02:51:57 `Lettuce` → 生菜两块收获+补种，`[OK] Farming XP +154.5（6461.19 → 6615.69）`；另 02:50:27 校准阶段酸模草收获实测 6372.61 → 6461.19（+88.58） | 06:09:14 `Lettuce` → 生菜成熟地收获+补种，验证时 Farming XP 6615.69 → 6692.94（首帧 +77.25），最终存档 6615.69 → 6770.19（+154.5）；生菜种子 48 → 42 | 收获+补种是瞬时动作，无 ActiveAction 可 stop；`farming` 用 `expect_skill_xp: Farming` 校验。计划保持 manual（自动收获需商店购买农场帮工I+Wine，当前未购买、Wine 仅1） |
| Ranching（被动技能） | 无需训练 playbook（用户确认） | 03:20:48 自动产出：Ranching XP 17728.47 → 17833.88（+105.41），Wool 1441→1444、Milk 263→268、RawBeef 668→671、Cowhide 933→936、Fertiliser 843→850；全程无任何点击 | 06:09 复查 Ranching XP 18044.69（继续被动增长），06:29 为 18150.10 | Ranching XP 来自动物每小时被动产出（购买动物另有即时 XP）；2026-12-28 用户确认接受被动技能、不建训练 playbook。存档/UI 勘查见 ui-playbook.md |

## 2026-12-29 战斗推荐算法与 OCR 开战复查

- **发现的三个问题**：(1) 动态选怪被默认 `area_ids` 限制在 `GolbinForest`/`CorruptedFarmlands`，其它已解锁区域从未进入比较；(2) `choose_monster` 选目标姿态时没有过滤当前武器可用的姿态（例如给 2H Sword 选不能用的 Stab）；(3) 同步的官网战斗模块 build 27559172 护甲减伤条件写反，`Treant`（Armour 55）被高估。修正后同等级同装备的全量结果中，`Bee`（Stinging Nest，Slayer Zones）约 8,737–8,965 XP/h，`Hobgolbin` 约 7,870，`Treant` 约 2,117（2026-12-29 09:03–09:04，Strength Lv23–24）。数值随等级变化；以 `.runtime/recommendation.json` 与 `node scripts/advisor.mjs Strength --json` 的实时输出为准。
- **实机自动切换**：值守在 08:52:28 先用旧流程自动从 `Hobgolbin` 切到 `Treant`（证明 `preferredMonster` 对力量已生效）；暂停修护甲与 OCR 后，08:59:14 首次选 `Bee` 因「刺痛之巢」OCR 行带前导标点且 Slayer 列表单次滚轮不足以回顶而失败（已保留失败记录，随后修复）；09:03:08 最终 `strength -> Combat / Bee` OK，失败状态自动清除。09:03:49 心跳正常；09:03:15→09:04:37 存档确认 Strength 0.58%→0.66%、Lv23→Lv24，当前动作保持 `Combat / Bee`，截图确认 `蜜蜂` 与姿态「打击」。45 秒窗口 Strength XP 6914.92→6995.72（+80.8，短期波动，不作长期均值）。
- **回归**：`node tests/test_planner.js` 58 项、`node tests/test_advisor.mjs` 7 项全部通过。回归覆盖全区域候选、无白名单、武器可用姿态、护甲修正后的真实排序、屠杀区域页签、OCR 滚动/失败关闭弹窗、Strength 推荐写入并被 `preferredMonster` 读取。

## 2026-12-29 战斗姿态动态化复查

- **不再写死姿态 policy**：删除 `data/ui_map.json` 的 `train_stance_texts` / `train_stance_xy` / `train_stance_label` 等固定姿态配置，改为 `combat_stance` 仅保存 OCR 区域/缩放；`combat_ui_zh.json.stances` 只做姿态 ID 的中文界面标签映射。`choose_monster.mjs` 按目标技能、当前武器支持的姿态与官方数据计算 `out.stance` 并返回 `weapon_stances`；`skill_playbook_driver` 仅在武器有多个姿态时点击该标签，单姿态武器不点击，未知姿态或缺失映射直接报错。`defence` 的推荐/姿态技能改为 `Defence`，其当前弓自动得到 `LongRange/长距`（非固定坐标）。`WaterStaff` 单姿态 `赋能` 不点击；多姿态 `WaterWand` 的 `Magic` 由求解器选 `Offensive/赋能`（由单元测试锁定）。
- **实机复核（09:14–09:15）**：为核对魔法姿态标签与当前法师配装的单姿态行为，暂停值守后停止 `Combat / Bee`，整套切到「法师」配装（WaterStaff/Staff）并停在魔法页，OCR 识别到「赋能」@ **[302,756]**（该坐标位于 `combat_stance` 区域 `[220,725,330,110]` 内）；随后整套切回「战士」配装（Steel2HSword/Sword2H）。执行 `node scripts/runner.js play strength`，输出明确显示 `动态姿态：打击（Crush）`，并打印 `OCR 定位「打击」@ [301,797]`；最终存档校验 `Combat / Bee`，截图确认绿色「打击」已选中。随后重启值守 PID 19888，09:15:07 心跳正常、无 fail 标记，Strength Lv26、进度 1.34%。复核期间为校准法师页面发生的 `weapon type Staff has no stance granting Strength XP` 是目标 Strength 搭配错误武器时的预期保护；实际开战在战士配装下成功，未留下错误计数。
- **回归**：`node tests/test_planner.js` 59 项全部通过；覆盖动态姿态在 Sword/Sword2H/WaterWand/WaterStaff 间的差异、Ranged/Attack/Strength/Defence/Prayer/Magic 解析、缺映射/缺校准失败、单姿态跳过，以及配置中禁止恢复 `train_stance_*` 固定策略的断言。

## 2026-12-29 烹饪补料类别/滚动修复

- **现象**：食物降至 14/150 后值守脱战补料，但烹饪页停留在「中级食物」且选中「草莓蛋糕」。`cooking` 动作只点击旧配方坐标，无法切到「基础食物」的月光鲦鱼，10:36–11:01 反复报「动作名不符」或「动作仍为空」，并曾重启草莓蛋糕（cooking 失败 23 次）。
- **修复**：四个已校准 `cooking` 动作都在打开烹饪页后显式点击「基础食物」类别 **(269,194)**，在配方列表 **(800,500)** 滚轮 `+20` 回顶，再点各自配方卡与「制作」。回归测试锁定每个动作的顺序与配方选择。
- **实测**：修复后的下一次值守 tick（11:02:19）自动输出 `Cooking / Moonlight Minnow`，存档校验通过；食物 16/150、生料 3,444/40。值守恢复为烹饪补料并将在达到 150 后回到力量战斗。

## 2026-12-29 盗窃优先未集齐战利品目标与强盗营地校准

- **需求**：盗窃目标不再只看期望 XP/h，而是优先从战利品尚未全部获得的已校准目标中选最优；全齐时才回退纯效率最优。
- **数据**：`core.readState()` 新增 `thieving_item_gained`（解析 `Thieving.Statistics.ThievingItemGained`）；`scripts/sync_thieving_loot.js` 从游戏包生成 `scripts/game_data/thieving_loot.json`（44 个目标的 common/rare/completion 掉落表，去重后的 `all` 用于判定）。`thieving_policy.pickTrainingTarget` 按 `loot_known && !loot_complete` 优先，`skill_playbook_driver` 在其上按期望 XP/h 选优。农夫/草药师战利品已集齐；当前 Lv57 下未集齐的已校准目标中强盗首领最高（约 14,340 XP/h，14 件战利品已得 1 件、缺 13 件）。
- **UI 校准（16:20–16:24 截图/OCR）**：强盗营地地点按钮 **(527,638)**；NPC 列开始按钮：强盗弓匠 **(493,595)**、强盗木匠 **(492,820)**；强盗首领需 NPC 列 `(400,700)` 先 `+20` 回顶再 `-4` 格，按钮 **(493,993)**。`data/ui_map.json` 新增 `BanditFletcher`/`BanditWoodcutter`/`BanditLeader` 三个动作与 `stop.overrides` 完整停止步骤。游戏实际动作名带空格（`Thieving / Bandit Leader`）；`actions` key 用官网 id，但 `match`/`stop.overrides` 必须用实际动作名，否则会被误判成“不是当前最优目标”并每轮尝试停止/重开。
- **实机**：16:37 首次点中强盗首领但匹配名写错（`BanditLeader` vs `Bandit Leader`），16:38–16:42 停止解析失败并累计 thieving 失败计数；16:43:08 自动复活，16:43:21 烹饪补料成功清除失败标记，16:45:22 `thieving -> Thieving / Bandit Leader` 校验通过，16:45:49 `busy_ok` 训练中（进度 27.56%）且无失败记录。
- **回归**：`node tests/test_planner.js` 69 项、`node tests/test_advisor.mjs` 7 项全部通过；新增覆盖未集齐战利品优先、补齐后切换、全部集齐回退、无统计时保持旧排序、实际动作名匹配与强盗首领停止滚动步骤。
