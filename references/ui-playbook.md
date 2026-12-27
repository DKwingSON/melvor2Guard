# UI 坐标与校准手册（Melvor Idle 2 v0.11.9-alpha.7，1920×1080 无边框窗口）

> **Agent 操作入口已改为 MCP 工具。** 本文用于内部实现与坐标校准；文中的 `node scripts/...` 命令只是内部/人工应急用法，不应作为 Agent 的操作方式（预演用 MCP `melvor_preview`，真实单次执行用 `melvor_playbook_run`）。

> 自 2026-12-28 起 `data/ui_map.json → playbooks` 只保留技能级 playbook（`cutting`/`mining`/`fishing`/`cooking`/`smithing`/`fletching`/`thieving`/`ranged`）。具体动作模板在该 playbook 的 `actions`（key=官网 action id，含 `item`/`match`/`steps`，可选 `observe` 观察区域）、`stop`、`equip` 内部；下文的 `cutting:NormalLog` 等写法表示“技能 playbook 内的动作模板”，不再是顶层 playbook 名。新增动作请加到对应技能条目里并跑 `node scripts/runner.js play <skill> --item <产物> [--dry-run]` 或 `play <skill> --stop`。

## 1. 截屏与输入（锁屏可用，已实测）

- 窗口：标题含 `Melvor`，矩形 `(0,0,1920,1080)`；`scripts/winio.js` 已封装。
- 截屏：`PrintWindow(hwnd, hdc, PW_RENDERFULLCONTENT=2)`。**锁屏/被 LogonUI 遮挡时可能抓到画面**（实测 `LogonUI.exe` 存在时可用），但游戏窗口被其他窗口遮挡时可能整张返回黑色，不能把截屏可用当作必然条件；普通 `ImageGrab` 只会抓到前景/锁屏壁纸。自动流程不得仅靠截屏像素执行关键动作。
- 输入：`PostMessage` 的 `WM_MOUSEMOVE / WM_LBUTTONDOWN / WM_LBUTTONUP / WM_MOUSEWHEEL / WM_CHAR`，**锁屏时游戏照常处理**，不移动真实鼠标、不抢焦点。
- `winio` 额外的 op：`type`（`winio.typeText(text)` 逐字 WM_CHAR 到当前聚焦输入框）、`longpress`（按住 1s 打开物品卡片）、`pick_icon`（官方图标模板匹配后点击目标候选格；需 `item` 与 `boxes`，失败即抛错且不点击）、`pick_blue`（旧版颜色启发式，仅作遗留能力，默认 playbook 不再使用）。
- 坐标是窗口内像素；`click(x, y)`；滚轮 `wheel(x, y, n)`，`n>0` 向上、`n<0` 向下，每格 -120；`runSteps` 会把多格拆成单格消息逐条发。
  - 滚轮前先 `move` 到列表区域上方（如 `(800,600)`），否则可能滚到别的面板。
- 查看截图：`node scripts/winio.js shot out.png`，或 `node scripts/runner.js shot`。
- 注意：会话被锁时不能唤醒/解锁，也不需要解锁——只要游戏进程还在跑且存档每 10 秒在刷新。

测量坐标时，用任意图像编辑器在截图上叠加 50px 网格，按 1:1 查看，避免目测缩放误差（校准截图只留在工作区，不入库；运行时的图标解码由 `sharp` 完成）。

## 2. 固定布局（1920×1080）

**左侧技能栏（x≈45，行距 32px，分组头额外 +24px）** 完整表在 `data/skills.json → sidebar`：

| 技能 | y | 技能 | y | 技能 | y |
|---|---|---|---|---|---|
| Attack 攻击 | 116 | Ranching 畜牧 | 438 | Hunting 狩猎 | 792 |
| Strength 力量 | 148 | Woodcutting 伐木 | 504 | Beastcrafting 猎物加工 | 824 |
| Defence 防御 | 180 | Firemaking 生火 | 536 | Astrology 星象学 | 856 |
| Hitpoints 生命值 | 212 | Fishing 钓鱼 | 568 | Herblore 草药学 | 888 |
| Ranged 远程 | 244 | Cooking 烹饪 | 600 | Thieving 扒窃 | 920 |
| Magic 魔法 | 276 | Mining 采矿 | 632 | Agility 灵巧 | 952 |
| Prayer 祝祭 | 308 | Smithing 锻造 | 664 | | |
| Slayer 屠杀者 | 340 | Fletching 弓匠 | 696 | | |
| Farming 农务 | 406 | Crafting 制造 | 728 | Runecrafting 符文锻造 | 760 |

**右侧面板（所有技能通用，x 1100–1920）**
- 「已选择」详情面板：底部绿色 **制作** 按钮中心 **(1315, 983)**（按钮范围约 x1150–1478, y 958–1005）。
- 「制作中」进度面板：底部红色 **停止** 按钮中心 **(1676, 732)**（范围约 x1518–1838, y 715–750）。这个按钮只在有动作在跑时出现。

**锻造 Smithing**
- 「选择类别」列（x≈290）：石制装备 130、**冶炼 203**、**铜制装备 275**、铁制装备 330、钢制装备 395。
- 冶炼 配方列表（滚到顶）：**铜锭 (640, 385)**，材料 铜矿石×1 → 铜锭×1，2.50s。
- 铜制装备 配方列表：滚动到顶后再向下 6 格（见下）时：近战武器 → 盔甲 → 部件；**铜制箭头 (630, 945)**（1 铜锭 → 10 铜制箭头）、铜制标枪头 (870, 945)。若只看顶部：铜制匕首、铜制剑等在第一行。

**弓匠 Fletching**
- 点类别 **箭矢 (340, 195)** 后，配方两列网格（左列 x≈600，右列 x≈860）：
  - y≈160：**箭杆** (600,160)、**无头箭** (860,160)
  - y≈285：石制箭矢 (600,285)、**铜制箭矢 (860,285)**（4 铜制箭头 + 4 无头箭 → 5 铜制箭矢，2.00s，要求 远程等级10）
  - y≈385：铁制箭矢 (600,385)，右侧为等级 25 锁定
- 选卡后右侧「已选择」会显示投入/产出，可用来确认选对了卡片。
- 类别 **弓 (283,128)**：第一张就是 **普通弓 (587,187)**（2 普通原木 + 1 弓弦 → 1 普通弓，2.00s，要求 远程等级1；实测 `fletching:NormalBow` → `Fletching / Normal Bow`）。其余格子是各等级锁定的弓（弓匠等级15/30/45/60/75/84/85/92/96 等）。

**伐木 Woodcutting**（侧栏 45,504）
- 两列树木卡片，每张卡右下有绿色 `砍伐` 按钮（绿色像素检测的真实中心）：左列 普通树 **(321,306)**、橡树 **(321,492)**、柳树 **(321,678)**、枫树 **(321,864)**、桃花心木 (~321,1050 滚下去)；右列 亚麻丛 (873,306)、琥珀蘑菇 (873,492)、榆树 (873,678)、刺莓灌木 (873,864)。
- 点绿色按钮立即开始（无需确认）；存档 `Woodcutting / Normal Tree`、`Woodcutting / Oak Tree`、`Woodcutting / Maple Tree`。实测 `cutting:NormalLog`、`cutting:OakLog`、`cutting:MapleLog`（枫树绿色砍伐按钮真实中心 (321,865)）。
- 进行中右侧「制作中」面板底部红色 **停止砍伐** 中心 **(1700,928)**（范围约 x1620–1775, y862–902）；`cutting --stop` 先点侧栏 伐木 再点它 → 空闲（实测）。

**扒窃 Thieving**（侧栏 45,920）
- 进入后顶部左侧「选择地点」框中心约 **(340,108)**，点击打开地点选择面板（4 列网格）。面板内绿色 `选择` 按钮：下城区约 (528,382)、海滨港约 (861,382)、**农贸集市 (1197,382)**、强盗营地约 (527,638)。进页默认显示海滨港；离开页面后再点侧栏会回到默认地点，所以训练/停止 playbook 每次都要重新选地点。
- 农贸集市页：NPC 列 `农夫` 绿色「开始」中心 **(494,368)**（要求扒窃 25；单次基础 3.00s；2026-12-28 用像素定位真实按钮 bbox x396–591/y350–385，基础 XP 19、界面最大伤害 72），`草药师` 绿色「开始」中心 **(493,592)**（要求扒窃 38；单次基础 3.00s，基础 XP 25、界面最大伤害 100）；摊位列 集市种子摊 (912,367)；上锁宝箱列 (1330,367) 需要撬锁器/钥匙，未自动化。实际显示的感知/间隔和成功率受角色隐匿、地点干扰等状态影响，不写死在 UI 表里。
- 两个动作的 `actions.<id>.observe.region` 是已审查的卡片观察区域（含 NPC 名称/头像与开始控件）；它只用于运行时模板缓存匹配和成功样本裁剪，不决定该练谁。其他动作没有显式 `observe` 时，解析器会自动以最后一个 click 为中心生成 180×60 的安全观察区（`search_margin:8`、`min_score:0.95`）；有名称/卡片的动作建议补显式 `observe`，匹配会更稳。
- 顶部绿色 **进食** 按钮中心 **(1421,96)**（bbox 约 x1362–1481, y76–116），每次吃 1 个食物槽成品：实测 164/370 → 370/370 消耗 3 个 Perch；满血点击不消耗。
- 点击 NPC「开始」后存档头为 `Thieving / Farmer` 或 `Thieving / Herbalist`（其他 NPC 同理，如 `Thieving / Craftsman`、`Thieving / Fisherman`）；当前卡片右侧变为「已启用」，原按钮位置变成红色 **停止**：农夫 **(494,368)**、草药师 **(493,592)**。`thieving --stop` 先侧栏 45,920 → 选择地点 → 农贸集市 (1197,382)，再由 `stop.buttons` 按当前存档动作选择对应停止按钮；未知动作明确拒绝，不盲点。
- Playbook：`thieving`（侧栏 → 连点 6 次 `进食` 补血 → 选地点 → 农贸集市 → 策略层选出的动作开始）。**训练目标不写在 UI 表或 plans 里**：`scripts/thieving_policy.js` 用官网目标参数和当前工具带/隐匿计算期望 XP/h，只在该技能 `actions` 已校准的模板中选满足等级/前置要求的最高者；planner 在 auto-train 的当前动作变化时先停止再切。其余 NPC/摊位未自动化。

**生火 Firemaking**（侧栏 45,536）
- 左侧类别图标：原木 **(214,144)**、提灯 **(214,192)**；原木类别下第一屏卡片（x≈400）：普通原木 y≈180、橡木 y≈272、柳木 y≈362、柚木 y≈450（已实测点击选卡，选中卡片变绿）。
- 选卡后底部绿色 **开始燃烧** 按钮中心 **(1182,948)**（bbox 约 x1034–1330, y925–972）；开始后同位置变为 **停止燃烧**。存档动作 `Firemaking / Teak Log`，停止后空闲。
- `firemaking` 技能级 playbook 已校准 `NormalLog`/`OakLog`/`WillowLog`/`TeakLog` 四个模板和 `stop`；`Firemaking` 主练方案按官网等级与 XP/h 自动选（当前 41 级选柚木）。更高阶原木在列表下方，待滚动校准。

**星象学 Astrology**（侧栏 45,856）
- 总览页第一排 5 个星座卡片的绿色 `选择` 按钮中心（y=646）：Deedree x=404、Terra x=712、Ameria x=1020、Ceedyr x=1328、Iridan x=1636。点击后进入星座详情页，再点底部中间 `研究` 按钮 **(1033,916)** 才开始研究（存档 `Astrology / Iridan`）。
- 研究进行中同位置按钮变为黄色 `研究`；`astrology --stop` 先回星象学页再点 **(1033,916)** 停止，实测空闲。更下面一排星座需要滚动后补模板。
- `astrology` 技能级 playbook 已校准第一排 5 个 action id 与 stop；`Astrology` 主练方案在 63 级按官网 XP 选 Iridan。

**灵巧 Agility**（侧栏 45,952）
- 跳跃1 卡片两张路线按钮：简单路径中心 **(834,597)**、高级路径中心 **(1177,597)**（预览区卡片按钮，点击即开始路线）；存档 `Agility / Jump 1`。
- 开始后同位置按钮变黄 `停止路线挑战`；`agility --stop` 先回灵巧页再点 **(834,597)**，实测空闲（底部红色停止也可用）。
- `agility` 技能级 playbook 已校准 `Jump1Easy`/`Jump1Hard` 与 stop；官网 `skill_actions.json` 的 Agility action 表为空，因此主练方案用 `train.item = "Jump1Easy"` 固定训练动作。

**制造 Crafting**（侧栏 45,728）
- 左侧类别 `皮革盔甲` 选中态中心 **(330,259)**；中列 `硬质皮革长裤` 卡片中心 **(638,726)**（官方 action id `HardLeatherChaps`，皮革×6，2.0s）；右下绿色 `制作` 按钮中心 **(1313,988)**。开始后右侧「制作中」面板红色 `停止` 中心 **(1661,731)**。
- `crafting` 技能级 playbook 已校准 `HardLeatherChaps` 与 stop（实测 `[OK] Crafting / Hard Leather Chaps` 与停止空闲）；其他制造类别/配方需补 actions 模板，皮革原料补给链尚未接入。

**符文锻造 Runecrafting**（侧栏 45,760）
- 左侧 `标准符文` 类别中心 **(330,135)**；中列 `混沌符文` 卡片中心 **(946,459)**（官方 `ChaosRune`，符文精华×1，要求 35 级）；绿色 `制作` 中心 **(1313,988)**；右侧「制作中」红色 `停止` 中心 **(1661,731)**。
- `runecrafting` 技能级 playbook 已校准 `ChaosRune` 与 stop（实测 `Runecrafting / Chaos Rune`、停止空闲）；其他符文/法杖/fashion 配方需补 actions 模板，符文精华补给链尚未接入。

**草药学 Herblore**（侧栏 45,888）
- 左侧 `技能药水` 类别中心 **(330,135)**；中列 `采矿药水P1-A` 卡片中心 **(638,691)**（官方 `MiningPotionP1A`，药瓶包+潘利尔草+陶土）；绿色 `制作` 中心 **(1313,991)**；右侧「制作中」红色 `停止` 中心 **(1671,989)**（此处与制造/符文锻造不同，y≈989）。
- `herblore` 技能级 playbook 已校准 `MiningPotionP1A` 与 stop（实测 `Herblore / Mining Potion P1-A`、停止空闲）；其他配方需补 actions，原料补给链尚未接入。

**猎物加工 Beastcrafting**（侧栏 45,824）
- 左侧 `野兽配饰` 类别中心 **(330,443)**；中列 `兔脚项链` 卡片中心 **(649,247)**（官方 `RabbitFootNecklace`，兔脚+银锭+细绳，要求 10 级）；绿色 `制作` 中心 **(1313,988)**；右侧「制作中」红色 `停止` 中心 **(1661,731)**。
- 先试 `骨制外壳`（BoneCasing）时因银行骨头=0，制作按钮禁用、点击不生效；已改用有原料库存的兔脚项链并实测 `Beastcrafting / Rabbit Foot Necklace`、停止空闲。
- `beastcrafting` 技能级 playbook 已校准 `RabbitFootNecklace` 与 stop；其他配方需补 actions，原料补给链尚未接入。

**狩猎 Hunting**（侧栏 45,792）
- 左侧 `灌木地` 地点中心约 **(370,190)**；动物列表第一张 `野鸡` 的绿色 `选择` 按钮中心 **(852,235)**；右侧面板底部绿色 `开始狩猎` 中心 **(1180,920)**；开始后最右 Hunting 面板底部红色 `停止狩猎` 中心 **(1624,929)**。
- 野鸡使用圈套陷阱（对应银行 `BasicSnare`）；实测银行有陷阱时 `Hunting / Wild Chicken` 成功、`hunting --stop` 空闲。未选地点时默认停在上次地点/动物，playbook 每次显式点灌木地与野鸡。
- `hunting` 技能级 playbook 已校准 `WildChicken` 与 stop；其他地点/动物需补 actions，陷阱补给链尚未接入。

**采矿 Mining**（侧栏 45,632）
- 四列矿石卡片，绿色 `开始采矿` 按钮（真实中心）：第一行 石头 (387,539)、陶土 (642,539)、**铜矿石 (897,539)**、符文精华 (1152,539)；第二行 铁矿石 (387,971)、黄宝石矿脉 (642,971)、银矿石 (897,971)、煤炭 (1152,971)。
- 点按钮立即开始；存档 `Mining / Copper Ore`（实测）。右侧「制作中」面板底部红色 **停止采矿** 中心 **(1695,882)**（范围约 x1625–1765, y862–902）；`mining --stop` → 空闲（实测）。

**烹饪 Cooking**（侧栏 45,600）
- 进入后是半屏列表：左侧类别（配方基底 / **基础食物** 默认 / 中级食物 / 高级食物 / 诱饵），中间两列配方，右下「已选择」面板 + 绿色 **制作** 按钮。
- 基础食物→蛋白质 配方卡（左列 x≈640、右列 x≈940）：虾 (640,235)、沙丁鱼 (940,235)、**牛肉 (640,320)**、鲱鱼 (940,320)、鸡肉 (640,415)、**鲈鱼 (940,415)**、鳟鱼 (640,503)、**鲭鱼 (940,503)**、狗鱼 (640,590)、月光鲦鱼 (940,590)。卡片下方小字是"生料拥有量/需要量"。
- 绿色 **制作** 中心约 **(1315, 983)**（按钮范围约 x1227–1511, y969–1010）。
- 烹饪进行中，右侧「制作中」面板底部红色 **停止** 中心约 **(1672, 881)**（范围约 x1515–1830, y862–900）。停止前先点侧栏确保在烹饪页。
- 实测：`cooking:Perch` → `Cooking / Perch`；`cooking:Beef`；`cooking:Mackerel` 选卡；`cooking --stop` → 空闲。

**钓鱼 Fishing**（侧栏 45,568）
- 顶部钓点卡（y≈150）：浅滩 (430,150)、溪流 (697,150)、**莱姆沃尔码头 (960,150)**、**风啸海岸 (1227,150)**、微光深海 (1486,150，锁定)。
- 选钓点后右下浮动面板：绿色 **开始钓鱼** 中心约 (1589,723)（范围约 x1474–1704, y707–739）；开始后同区域变红色 **停止钓鱼**（Docks 实测点 (1500,722)、Windswept 实测点 (1522,737)；写成 `fishing --stop` 用 (1520,728) 两者都命中）。
- 面板高度会随"已发现的特殊物品"行数变化（浅滩/溪流/码头/风啸海岸各有 1–2 行），按钮 y 会整体上下移动；`fish_*`/`fishing --stop` 用当前固定坐标，发现新特殊物品后若校验连续失败，先截图重测 y。
- 钓点产出：浅滩→生沙丁鱼/生龙虾；溪流→生鳟鱼/生鲑鱼；莱姆沃尔码头→生鲈鱼 100%；风啸海岸→生鲭鱼 100%。
- 存档头：`Fishing / Dock Waters`、`Fishing / Windswept Shores`。实测：`fishing:RawPerch`、`fishing:RawMackerel`、`fishing --stop`。

**远程/战斗页**（侧栏 远程 (45,244) → 进入战斗页）
- 底部条（y≈965–1030）：绿色 `进食` 按钮中心 **(795, 988)**（食物槽显示在其左侧 x≈650–730；每点 1 次吃 1 个食物槽成品，满血时点击不消耗食物，实测 3 击从 97/340 回到 340/340、Perch 1009→1006）；`暂停战斗` (~940,988)；中间区域按钮（空闲显示 `未选择区域`，战斗中显示当前区域名）中心 **(1160, 995)**；`战利品记录`；右侧红色 `逃离战斗` 中心约 **(1545, 998)**（点一下立即脱战，无确认框，实测）。
- 战斗区域弹窗（点 `未选择区域` 打开，覆盖中央 x≈310–1870, y≈150–1020；右上红色 X 关闭）：
  - 顶部页签 y≈148：`任务` (~750,148)、**`战斗区域` (~915,148)**、`屠杀区域` (~1040,148)、`黑暗区域` (~1160,148)、`标准地牢` (~1300,148)。默认打开上次停留的页签（可能停在屠杀区域），先点 `战斗区域`。
  - 左侧区域列表（x≈300–700）：`战斗区域` 标题卡 (~480,300)；**`哥布林森林 1-12` (~480,372)**、**`腐化农田 5-21` (~480,415)**、`苍绿红树林 26-45` …（后面的区域多未解锁）。
  - 右侧怪物列表（x≈750–1860）：用滚轮在 **(1400,500)** 归一化——先 `+20` 到顶，再 `-6` 到底部。绿色 `战斗` 按钮中心 x 恒为 **1701**（块 x 1612–1791，高约 46）：
    - 滚到顶：哥布林 lv1 y=**328**、哥布林侦察员 y=**536**、哥布林灵术师 lv2 y=**744**、哥布林伏击手 lv4 y=**942**（贴底半露）。
    - 从顶下滚 6 格：哥布林灵术师 lv2 y=**370**、哥布林伏击手 lv4 y=**578**、大哥哥布林 lv12 y=**786**。
    - 腐化农田（列表短、不用滚）：邪恶植物 lv40 **y=328**、**巨型鸡 lv7 y=536**、魔法奶牛 lv60 y=744、稻草人 lv15 y=942（均为 1701 列）。巨型鸡 50 血、掉 40–70 羽毛（50%）+ 生鸡肉等；实测 20s 打 4 箭得 113 羽毛。
  - 存档头开战后：`Combat / Hobgolbin`（大哥哥布林）、`Combat / Golbin Ambusher`（伏击手）、`Combat / Giant Chicken` 等；击杀后自动刷同区域下一只，继续 `Combat / ...` 直到手动逃离/弹药保护脱离。
- **通用布局公式（已由实测反推验证，供 `game_data_driver.js` 动态生成开战坐标）**：区域列表 `y = 372 + 43 * 有怪战斗区域序号`（哥布林森林 372、腐化农田 415）；怪物列表滚到顶首行 `y = 328`、行距 208；index 0/1 不滚，index ≥2 下滚 6 格（位移 374px），按钮 `y = 328 + 208*index - 374`；战斗按钮 `x = 1701`。校验样本：巨型鸡 index1 → 536、哥布林伏击手 index3 滚6 → 578、大哥哥布林 index4 滚6 → 786、南瓜灯怪 index4 腐化农田滚6 → 786（均实测命中）。
- **动态训练**：`ranged` 由 `recommend_monster.js`（官网战斗模拟器 + 存档）选出最优安全怪后按上述公式生成步骤并校验存档 `Combat / <怪物官方名或 ID>`；2026-12-27 实测 `Combat / Jack O Lantern`（8338 XP/h，腐化农田 index4，区域 (480,415) → 战斗 (1701,786)）与从 `Hobgolbin` 自动 `ranged --stop → ranged` 切换。`ranged:Feathers` 用同流程去腐化农田点巨型鸡 (1702,536)，实测 +113 羽毛/20s。
- 姿态按钮在角色面板下方（`格挡/劈砍/…`），**未校准**；当前角色默认 精准 Accurate（战斗截图右侧面板"攻击姿态 精准"、经验 400/1000 伤害已在 `c_gob_watch*` 确认）。

**仓库/银行（顶栏 仓库 图标中心 (497,40)；面板页签 y≈160：面板1 x≈255、面板2≈355、面板3≈455、面板4≈545、面板5≈620）**
- 存档里的仓库是**多块分片**（`Inventory` 主块 155 项 + 面板1 6 + 面板2 61 + 面板3 8 + 面板4 0 = 230 项 = UI 的 230/305，互不重叠）；`core.readBank` 已合并全部。UI 上「你拥有」的数值 = 所有分片之和（例：普通弓 NormalBow 26 在面板2，弓弦 Bowstring 132 在 Inventory 主块）。
- 打开：点 `仓库 (497,40)`。**再次点 `仓库` 不会关银行**；要关银行点左侧任意技能（例如 `远程 (45,244)`）或按 Esc。`ranged --equip` 开头先点 `(45,244)` 归一化（银行已开也会被关掉），再点 `仓库` 打开。
- 搜索框：x≈1015–1330，y≈78–118（中心 (1170,100)）；清除按钮 X ≈ (1295,99)。点进框后用 `winio.typeText(<中文名>)` 逐字 WM_CHAR 输入（直接 PostMessage 可生效；英文物品 ID 搜不到）。搜索只在当前页签（面板1）内过滤；「所有面板」切换后可能整片空白，别用。输入前先空点一次 (1295,99)/(1170,100) 聚焦并清旧查询。动态装弹的搜索词来自官网技能动作表中的中文物品名去掉末字（IronArrows→「铁制箭」、CopperArrows→「铜制箭」），让相关结果一起出现再由图标区分；基础 `ranged --equip` 的「铜制箭」只是回退。
- 搜索结果网格起点：首行两列单元格：格1 `(222,225)-(308,295)` 中心 (265,260)；格2 `(308,225)-(388,295)` 中心 (346,260)。单格尺寸约 80×70，数量写在格子的角上。搜「铜制箭」或「铁制箭」可能同时出现对应箭头与箭矢，**结果顺序不稳定**；必须用 `pick_icon` 和正确的官方图标模板选中目标物品格，不能假设首格就是目标，也不能再用颜色阈值猜。图标模板来自 `https://melvor2.com/media/items/<itemId>.webp`，缓存于 `.runtime/icon_cache/`（gitignored）；匹配保留 RGBA 颜色与透明通道，屏蔽右上/右下数量文字区域，并在 24–80px 多尺度搜索。若缓存缺失、窗口被遮挡抓图全黑、最高分不足或前两名分差不足，`pick_icon` 会报错并暂停；诊断写入 `.runtime/icon_match.json` 与 `.runtime/icon_match_fail.png`，不会启用固定首格盲选。
- 选中物品后右侧「装备物品」面板（x 1413–1920）：**整块面板的纵向位置随选中物品的详情高度变化**，不能用固定坐标。2026-12-28 实测同一窗口：选中 CopperArrows 时“全部”标签中心约 (1862,447)（数量为 1、按钮灰色）或 (1861,447)（数量已满、按钮绿色），装备至弹药按钮中心 y≈505；选中 IronArrows 时标签中心 (1861,472)，装备按钮中心 y≈530。`bank_equip_all` 在右侧按钮列区域（默认 x 1835–1890、y 300–760）按亮色中性色文字聚类，筛选约 26×13px 的两字“全部”标签，并拒绝被搜索区域边界截断的长标签及下方出售区标签；点击标签中心后按 `equip_x = label.cx - 311`、`equip_y = label.cy + 58` 点击装备按钮。按钮填充颜色会随数量变灰/变绿，不能用作按钮身份；找不到标签就抛错不点击。
- 旧固定坐标在 Copper 布局下会落到装备按钮或错误控件（实测错误地只装入 2 支），因此已完全移除。最坏情况是布局变化导致点击落空，最终仍由存档精确校验拦截，不会把错误物品当成功。选错物品（如铜制箭头不是弹药）时装备区不可用，`runner.verify()` 也会因 `Equipment.Ammo` 不符而失败。
- 整套动态 `ranged --equip`：侧栏远程归一化 → 仓库 → 面板1 → 清搜索 → 聚焦搜索 → 输入目标中文搜索词 → `pick_icon` 按官方图标选中目标格 → 全部 → 装备至：弹药 → 清搜索 → 侧栏远程关银行。装后校验：存档 `Equipment.Ammo == expect_item`、该物品 `equipment_counts.Equipment.Ammo` 增加、除 `Ammo` 外的全部装备槽前后不变（任何其他槽变化都判失败）。基础 `ranged --equip` 目标为 `CopperArrows`，仅在没有动态推荐时作为回退。**结果顺序随库存/排序变化**，不能使用“搜索完整名称后点首格”的降级。若 `.runtime/ui_map.json` 留有旧盲选/蓝格覆盖，tick 只在内存中恢复默认图标方案；真正报 `pick_icon_cell` 时只记录等待重试/人工排查。

## 3. 已验证的滚动序列

1. `click(45, 664)` → 进入锻造页（保留上次类别）。
2. `click(290, 275)` → 铜制装备。
3. `move(800, 600)` → `wheel +20`（到顶）→ `wheel -6`。
4. 此时「部件」区域露出，**铜制箭头在 (630, 945)**。实测点中后右侧显示 铜制箭头 详情（1 铜锭 → 10 铜制箭头，2.00s）。

## 4. 实测验证状态（哪些真点过）

- 已实际点击并确认界面变化：侧栏 远程 / 锻造 / 弓匠 / 烹饪 / 钓鱼；类别 箭矢、冶炼、铜制装备；滚轮序列；卡片 铜制箭矢、铜制箭头、牛肉、鲈鱼、鲭鱼（右侧详情切换成功）；绿色 制作（Cooking）；烹饪页红色 停止；钓鱼 开始钓鱼 / 停止钓鱼；战斗页底部食物槽显示（Perch ×999）与 进食 按钮位置。
- 有了自动存档校验后，`runner.js tick` 已实测跑通：`cooking:Perch`（Cooking/Perch）→ 达标 `cooking --stop` → 空闲；`fishing:RawPerch`（Fishing/Dock Waters）→ 生料达标 `fishing --stop` → 空闲。
- **已实测（战斗与停止）**：`train_Ranged_lv12` 自动开战（`Combat / Hobgolbin`，tick 真实跑通）；`ranged --stop`（先点侧栏远程回战斗页 (45,244) → 红色逃离战斗按钮中心 (1513,983) → 存档空闲，多次实测）；`ranged --equip` 整套实测（见上「仓库/银行」）；`smithing --stop`（侧栏锻造 (45,664) → 红色停止 (1676,732)）与 `fletching --stop`（侧栏弓匠 (45,696) → (1676,732)）都实测回到空闲；`fletching:HeadlessArrows` → `fletching --stop` 整套跑通；`进食` (795,988) 吃 Perch 回血、满血不消耗；`逃离战斗` (1513,983) 立即脱战。注意：旧 `fletching --stop` 单点 (1676,732) 只在对应技能页有效，tick 已改用带侧栏导航的 `smithing --stop` / `fletching --stop`。
- **本轮（去 blocked 改造）新实测**：`cutting:NormalLog`→`Woodcutting/Normal Tree`、`cutting:OakLog`→`Woodcutting/Oak Tree`、`cutting --stop`→空闲、`mining:CopperOre`→`Mining/Copper Ore`、`mining --stop`→空闲、`fletching:NormalBow`→`Fletching/Normal Bow`、`ranged:Feathers`→`Combat/Giant Chicken`（20 秒 +113 羽毛 / 4 箭）、`fletching:CopperArrows`→`Fletching/Copper Arrows`（实测 ~1.3 支/秒，90 秒 +120 支）、`fletching:ArrowShaft`→`Fletching/Arrow Shaft`、`fletching:HeadlessArrows`→`Fletching/Headless Arrow`、`smithing:CopperArrowtips`→`Smithing/Copper Arrowtips`、`smithing:CopperBar`→`Smithing/Copper Bar`、`smithing --stop`/`fletching --stop`→空闲、`ranged --equip`→箭袋 ×128→×313。一次真实 `runner.js tick` 完整跑通 **fletching --stop → ranged --equip → 开战**（3 动作，全 OK；后升级为动态 `ranged`）。
- **扒窃与枫树实测（2026-12-28）**：历史实测 `thieving` → `Thieving / Herbalist`，`thieving --stop` → 空闲，`cutting:MapleLog` → `Woodcutting / Maple Tree`（按钮 (321,865)）。现在盗窃训练不固定 NPC：官网目标数据 + 当前等级/工具带计算期望 XP/h 后动态选择；当前已校准的 `Farmer`/`Herbalist` 两个模板都在自动候选池，`train_exclude` 和 `train.action_id` 已删除。按当前工具带（`Balaclava` + `ThugChiefRing`，隐匿 82）Herbalist 略高于 Farmer；隐匿变化时赢家会改变。`plans.json` 的 Thieving 方案含食物规则（熟食下限 400、生料下限 100，当前食物槽 Perch），空闲且食物不足时自动沿官网配方烹饪/钓鱼。
- **未校准**：姿态切换（默认按官网经验系数选 Accurate，未在 UI 里点切换）、`暂停战斗`；更靠后的战斗区域列表可能需要弹窗滚动（目前通用公式只覆盖前几屏区域）；`fletching:NormalBow` 的弓弦（Bowstring）补给链未做（银行 132 根，缺了暂无 playbook）。
- **战斗页装备栏**：`Equipment.Ammo` 空槽时图标是灰色剪影，装满箭时显示箭束；角色会在 `Combat / <怪>` 状态下原地挨打 0 伤害（实测 2 分钟怪物血条 70/70 不动、玩家血量持续掉）。空弹必须先在仓库把箭『装备至：弹药』再开战；每 10s 自动存档里箭袋堆叠数会随射击减少（可用来实时校验装备是否生效）。
- 动作启动后存档头的命名规律（来自历史备份实测）：`entity` 是技能/系统名（`Smithing`、`Fletching`、`Combat`、`Cooking`、`Fishing`、`Mining`、`Thieving`、`Hunting`、`Astrology`、`Agility`…），`action` 是具体目标（`Copper Bar`、`Copper Ore`、`Perch`、`Beef`、`Dock Waters`、`Windswept Shores`、`Thug`、`Hobgolbin`…）。战斗时 action 是怪物/区域名，所以判定「在训练」应看 entity。
- 存档校验的竞态：点击后 0.8s 内写入的存档可能还是点击前的状态（自动存档正好在飞）。`runPlaybook` 遇到这种过早的存档且校验不过时会继续等下一次存档再判，不会误报失败。

## 5. 新 playbook 校准流程

1. 新增/修改 `.runtime/ui_map.json`（只需写 `{"playbooks": {"名字": {...}}}`，会覆盖合并 `data/ui_map.json` 的同名项）。
2. 优先修改 `data/ui_map.json` 的技能级 playbook：把新的 `steps` 放进对应技能的 `actions.<officialActionId>`（含 `item` 产物、`match` 关键词）；停止/装弹分别放 `stop`/`equip` 模板。用 `node scripts/runner.js play <skill> --item <产物>`、`play <skill> --stop`、`play ranged --equip` 执行并自动校验（等下一次自动存档，≤16s）；`--dry-run` 只打印解析后的具体步骤。
3. 失败时看 `.runtime/last_fail.png` 与 `.runtime/log.jsonl`；同一状态连续失败 2 次会写 `.runtime/fail.json` 并暂停自动操作——修好 playbook 后删除 `.runtime/fail.json` 再跑。
4. 选卡类 playbook 建议在点「制作」前多留 wait；若卡片位置可能变，先在步骤里加 `{"op":"wheel", ... "notches": 20}` 回顶，再固定下滚格数。

### 运行时 UI 模板缓存（`.runtime/ui_templates/`）

- 目录：`.runtime/ui_templates/<skill>/<action>/`（随 `.runtime/` 被 Git 忽略）。`index.json` 保存样本元数据：`file`/`hash`、裁剪区域与尺寸、点击锚点、窗口尺寸、`action`/`skill`、`captured_at`/`last_seen_at`/`seen_count`、`confidence` 和 `validation:"save-matched"`；同名 `<hash>.png` 是成功前已确认的控件裁剪（不是失败截图，也不是决策依据）。
- 采样时机：`scripts/runner.js` 在动作步骤执行到最后一个 click 前保留一张截图，等点击后**存档严格匹配** `expect_entity` 且 `match` 中至少一个动作关键词后才调用 `scripts/ui_templates.js` 写入样本。`verify()` 的“实体正确但动作名不一致”宽松回退不算成功，不会污染模板；`dry-run`、失败或普通空闲轮不采样。
- 运行时优先缓存：`runPlaybook` 先执行 click 之前的导航步骤（例如切到盗窃页并选地点），再用当前截图在样本区域附近按 `observe.search_margin` 搜索。灰度指纹 NCC 分数达到 `observe.min_score` 时采用缓存样本的匹配锚点；缓存缺失、文件损坏或低分时退回 `data/ui_map.json` 的已审查坐标，成功后继续补采样。相同裁剪按 SHA-256 去重，最多保留 8 个样本（按置信度和最近时间）。
- 边界：模板层只回答“这个控件在哪里、画面是否匹配”，并提供观察区域裁剪；策略层才决定练哪个目标。读取/匹配流程永远不会改写 `plans.json` 的训练目标，也不会改变 `actions` 候选顺序。
- 所有通过 `actions.<id>` 解析出的动作都有观察区域：有显式 `observe` 用显式值，否则自动取最终 click 附近的小块控件。`thieving.actions.Farmer` 与 `thieving.actions.Herbalist` 使用更大的 NPC 卡片区域。没有 `steps`/click 的动作无法采样，这是模板结构限制，不影响其执行。

## 6. 已知限制

- 分辨率/窗口尺寸/游戏版本 UI 改动会让所有坐标失效，需要重新校准。
- 官网当前赚钱数据不含最大单次伤害，`thieving_policy.js` 不会伪造该项；期望 XP/h 使用官网感知/间隔/XP/阶段数和眩晕，掉血风险暂只作为已观测 UI 信息，不参与主排序。地点干扰等未进入存档的加成也未自动叠加，可用 `state.thieving` 的 `stealth`/`interval_percent`/`target_perception_percent` 等覆盖。
- 配方网格位置固定，但新增/解锁分类可能改变列表高度；跨版本先截一张图确认。
- 数量输入（一次做多少）和「设置停止条件」对话框未校准；当前靠库存水位 + `smithing --stop` / `fletching --stop` 控制产量。
- 选怪已数据驱动：`ranged` 依据官网游戏数据算出的最优安全怪覆盖所有有怪战斗区域（由 `game_data_driver.LAYOUT` 映射 UI）；食物槽成品切换仍靠用户在战斗页弹窗选择。`ranged --stop` 用于三处自动场景：箭袋弹药 <200、羽毛达标停手、当前战斗不是官网数据推荐的最优怪时切换；其余战斗 tick 不打断。
- 采集/制造链已校准：伐木（普通树/橡树/枫树）、扒窃（农贸集市农夫/草药师）、采矿（铜矿石）、锻造（铜锭/铜制箭头）、弓匠（箭杆/无头箭/铜制箭矢/普通弓）、打巨型鸡补羽毛；其余树/矿/配方/NPC 未校准，需要时按上表方式截图补。
- 战斗食物弹窗（本轮手动切到 Perch 用过）：点食物槽/底部食物区域弹出 `选择食物` 列表（鲤鱼 y≈735、鸡肉 y≈805、**鲈鱼 y≈885**、鲭鱼 y≈952、狗鱼 y≈1020，x≈900）；点 `鲈鱼` 后存档 `food.default` 变为 Perch（实测）。
