---
name: melvor-idle-trainer
description: 为 Melvor Idle 2（梅尔沃放置 2）建立并运行"练单个技能"的自动值守：每次只接收一个目标技能，用 Windows 计划任务每 5 分钟触发一次（install-scheduler，不依赖 WorkBuddy 宿主），读本地存档判断当前在干嘛（不靠截图/图像），空闲时按计划自动补齐耗材（战斗食物、箭矢、熔铜锭、做箭头等）再自动开始练目标技能（远程会去哥布林森林按等级自动选怪开战、战前自动进食；没食物自动烹饪/钓鱼），并把每轮现状摘要写入 state/summary.md 与 state/history.md；锁屏也能后台操作游戏。用于用户说"我要练远程 / 帮我挂机练某个技能 / 自动值守补材料 / 起个定时任务盯着游戏"或询问值守状态、停止值守时。
agent_created: true
---

# Melvor Idle 2 自动值守（每次只练一个技能）

输入是用户指定的**一个目标技能**（说两个就先问：一次只练一个，先练哪个？）。收到后：写单一目标 → 用脚本安装**每 5 分钟的 Windows 计划任务**（`runner.py install-scheduler`，交互式运行，不依赖 WorkBuddy 宿主）→ 立即预演并汇报。之后任务每 5 分钟触发一次：读存档看游戏在干嘛；空闲就补下一个缺口（缺箭→造箭，缺箭头→熔锭锻造，缺弓→做弓…），补齐后去练目标技能（Ranged 自动选怪开战）；正在练目标就不打扰；**每轮都把当前现状总结写入 `state/summary.md`（最新覆盖）并追加一行到 `state/history.md`**。状态全部来自解析存档，不靠截图识别；操作只是向游戏窗口投递鼠标消息（`PostMessage`），全程不写存档、不注入 DLL、不改内存。

所有命令用 `python`（带 `brotli`、`Pillow`），工作目录 = `~/.workbuddy/skills/melvor-idle-trainer/scripts/`（Windows 下即 `C:\Users\<你>\.workbuddy\skills\melvor-idle-trainer\scripts`）。

## 一、用户报出目标技能时的流程

1. **确认是单一技能**：若用户报了两个及以上，先问"一次只练一个，先练哪个？"，并说明可随时换目标。
   技能名中英文均可（`远程→Ranged`、`锻造→Smithing`、`弓匠→Fletching`… 全表见 `data/skills.json`）。不在 `data/plans.json` 的 `skills` 里 → 先按 `references/plan-authoring.md` 加方案和 playbook；训练能做自动就写 playbook/tiers，不能就标 `manual: true` 写好 `hint` 并告诉用户哪一步必须手动。
2. **写入唯一目标**：
   `python runner.py set-goals Ranged`
   - 只接受 1 个技能名；重复调用会覆盖旧目标（换目标即此命令 + 更新自动化 prompt 里的技能名）。
   - 用户说"直接接管/别管现在在干嘛"→ 加 `--interrupt`；默认不打断别的动作。
   - 脚本**不会**安装任何系统计划任务。
3. **安装/确认 5 分钟 Windows 计划任务**（关键步骤，脚本自己装）：
   `python runner.py install-scheduler`（默认 `--minutes 5 --name MelvorIdleTrainer`；重复执行会覆盖同名任务）
   - 实际执行：生成 `scripts/run_tick.cmd`（调用当前 Python 跑 `runner.py tick --quiet`，输出追加到 `state/tick.log`），再用 `schtasks /Create /TN MelvorIdleTrainer /SC MINUTE /MO 5` 注册；任务信息记在 `state/scheduler.json`。
   - 不经过 WorkBuddy Agent Host 自动化（旧 `automation_update` 方案已弃用，最小只能到 1 小时）。
   - 任务以当前用户交互式运行（锁屏可用；要求用户已登录且未睡眠/关机）。
   - 停用：`python runner.py uninstall-scheduler`；只停操作不清目标：`clear-goals`（任务继续每 5 分钟空跑，只写“未设置目标”摘要）。
4. **先只读预演**：`python runner.py tick --dry-run`（不点任何东西，只看判定）。
5. **立刻真实跑一轮**：`python runner.py tick`（当前空闲且缺料时会立即点第一下，并用自动存档校验结果）。
6. **汇报给用户**（用 `runner.py status` 的真实输出）：目标技能与等级、当前在干嘛、判定结论（在练/在补货/空闲已开始/阻塞）、补给水位表、下一步会做什么、哪些步骤是 `manual`、Windows 计划任务名与节拍（每 5 分钟），以及每轮摘要写入 `state/summary.md` 与 `state/history.md`。

## 二、每个 tick 的行为（自动化触发时执行）

`tick` = 读 `state/goals.json`（单一 `target`）→ `core.read_state()`（存档头/技能/银行/装备/食物槽）→ `planner.decide()` → 需要时 `winio.run_steps()` → 等下一次自动存档（≤16s）校验 → 写 `state/status.json`、`state/log.jsonl`，并把现状摘要写入 `state/summary.md`（覆盖）与 `state/history.md`（追加一行，保留最近 500 行）。一次 tick 最多 3 个动作；`state/tick.lock` 防止 5 分钟周期重叠（超过 150s 的锁视为残留）。

判定表（实现在 `scripts/planner.py`）：

| 现状 | 判定 | 动作 |
|---|---|---|
| 存档 >75s 没更新 / 窗口不在 | `offline` | 不动作，记日志 |
| 空闲 | 第一条未达标的补给规则 | 执行它的动作；全部达标 → 执行 `train` |
| 空闲，缺货规则 `playbook=null` | `blocked → no_supply_route` | 报警，不乱动 |
| 空闲，`kind=food` 没食物（熟食<min）：有生料 | 执行 `cook_*` 烹饪 | 存档校验 `Cooking / <食物>` |
| 空闲，`kind=food` 没食物且没生料，或生料<raw_min | 执行 `fish_*` 去钓鱼 | 存档校验 `Fishing / <钓点>` |
| 空闲，没食物且既无生料也无烹饪/钓鱼方案 | `blocked → no_food_route` | 报警，不乱动 |
| 空闲，食物槽是没配置的成品 | `blocked → food_config` | 提示在 `recipes` 补配置 |
| 空闲，全部达标但训练只有 `manual` | `blocked → train_manual` | 输出 hint（开战/操作仍需手动的技能） |
| 正在练目标技能（entity/action 命中 `train.actions`），箭袋弹药 ≥ `ammo.min` | `busy_ok` | 不打扰；若此刻食物不足会在 message 里追加 ⚠ 警告（不会打断战斗） |
| 正在练 Ranged，但箭袋弹药 < `ammo.min` | `idle_action` | 先 `flee_combat` 脱离战斗（避免空弹挨打），随后同 tick 造箭/`equip_ammo`/续练 |
| 空闲，箭袋弹药 < `ammo.min` 且银行有 `CopperArrows` | `idle_action` | `equip_ammo`（搜索铜制箭矢 → 全部 → 装备至：弹药） |
| 空闲，箭袋弹药 < `ammo.min`、银行无 CopperArrows 但总箭矢≥300 | `blocked → ammo_no_route` | 不乱点，提示没可装备的箭种/缺 playbook |
| 正在做某条补给且该项仍未达标 | `busy_ok` | 让它继续 |
| 正在做补给但该项已达标（含烹饪熟食够了 / 钓鱼生料够了） | `idle_action` | 点停止（`stop_craft` / `stop_cook` / `stop_fish`），随后同 tick 继续判下一步，避免无限囤积 |
| 正在做与目标无关的事 | `busy_other` | 不干预；仅 `goals.interrupt_unrelated=true` 时接管 |
| 同一 playbook 在同一状态下连续失败 2 次 | `blocked → repeated_failure` | 停手，留 `state/last_fail.png` |

补给规则按该目标 `supplies[]` 顺序求值（原料写在消耗者前面）。例如 Ranged 的链条：**食物**（食物槽当前成品 ≥150、对应生料 ≥40；缺了先烹饪、没生料/生料不够就去钓）→ 铜锭(≥30) → 铜制箭头(≥240) → 箭杆(≥240) → 羽毛(≥240) → 无头箭(≥240) → 箭矢(≥300，含箭袋 `Equipment.Ammo` 已装的堆叠数) → 弓(≥1，含已装备) → 远程战斗（自动）。

### 弹药守卫（Ranged 的 `ammo` 配置）

箭矢必须装进**箭袋（装备栏的 弹药/Ammo 槽）**才能射击：槽空或箭打光时角色仍处于 `Combat / <怪>` 但一次伤害都打不出（站着挨打），所以不能只看 `ActiveActionName`。
- `state['equipment']['Equipment']['Ammo']` = 箭袋里的箭种，`state['equipment_counts']['Equipment']['Ammo']` = 堆叠数量（解析槽值前 4 字节 int32）。
- `plans.json` 的 `skills.Ranged.ammo = {min: 200, equip_item: CopperArrows, equip_playbook: equip_ammo, flee_playbook: flee_combat}`。
- **空闲 + 箭袋<200**：银行有 `CopperArrows` → `equip_ammo`（银行搜索「铜制箭」→ 用蓝色像素识别铜制箭矢格 → 全部 → 装备至：弹药 → 清搜索并点侧栏关银行）；银行没有 → 交给 `supplies` 的箭矢规则（总量<300 时 `craft_CopperArrows` 去造）。
- **战斗中（Ranged 训练）+ 箭袋<200**：立刻 `flee_combat`（点 逃离战斗）→ 同 tick 继续 造箭/`equip_ammo`/`train_Ranged_*` 续练（一次 tick 最多 3 动作）。
- **空闲 + 箭袋<200 且银行没有 CopperArrows，但其它箭矢总量已够** → `blocked → ammo_no_route`（不乱点）。
- `arrows` 规则 `include_equipment: true`：库存 = 银行 铜/铁/钢箭 + 箭袋堆叠数。

### 远程自动训练（`train.tiers` 按等级选怪）

`plans.json` 的 `train` 支持 `tiers: [{min_level, playbook, label}]`：按目标技能当前等级选满足 `min_level` 的最高档 playbook（如 Ranged：≥12→`train_Ranged_lv12` 大哥哥布林 lv12；≥4→`train_Ranged_lv4` 哥布林伏击手 lv4；≥1→`train_Ranged_lv1` 哥布林 lv1）。
每个 `train_Ranged_lv*` playbook 从任意页面开始：侧栏 远程 → 连点 6 次 `进食` 补满血 → 未选择区域 → 战斗区域页签 → 哥布林森林 → 列表归一化滚动 → 点对应怪物绿色 `战斗`，最后以存档出现 `Combat / <怪名>`（如 `Hobgolbin`）校验成功。开战后只要 `Combat` 命中 `train.actions` 就是 `busy_ok`，后续 tick 不重复点击。

### 食物规则（`kind: "food"`）

- **当前吃什么**：读存档 `Food` 块（`state['food']['default']`，现为 `Perch` 鲈鱼，即战斗页底部食物槽/进食显示的那种）；配装映射（`Loadout1→Mackerel` 等）另存仅展示。
- **熟食水位** `min`（默认 150）：`bank[当前食物] >= min`。
- **生料水位** `raw_min`（默认 40）：`bank[recipes[当前食物].raw] >= raw_min`（仅当该食物配了 `fish` playbook 时参与判定）。
- **自动处理顺序**（空闲时）：熟食不够 → 有生料就 `cook`（`cook_Perch`）；没生料 → `fish`（`fish_Perch` 去莱姆沃尔码头钓生鲈鱼）；熟食够但生料低于 `raw_min` → 也去 `fish`。钓够/煮熟后下一次判定自动 `stop_cook` / `stop_fish` 回空闲。
- 想换战斗食物：在游戏战斗页点食物槽/进食按钮旁的弹窗选另一种成品（如 鲭鱼 Mackerel、牛肉 Beef 或鲈鱼 Perch），只要 `recipes` 里有 {raw, cook, fish} 就会自动按新食物补；没配会 `blocked/food_config`。食物槽不是由脚本改的（当前已由用户/校准手动切到 Perch）。
- 战斗开始前 `train_Ranged_*` 会先点 6 次 `进食`（满血时点击不消耗食物，实测有效）；战斗进行中游戏自带的自动进食会在血量低时消耗食物槽成品。**战斗中 food 规则不达标只在 `message` 里带 ⚠ 警告，不打断**；战斗结束回到空闲后的第一个 tick 自动补。

## 三、命令速查

| 目的 | 命令 |
|---|---|
| 设单一目标技能 | `python runner.py set-goals <Skill> [--interrupt] [--note TEXT]` |
| 安装/更新 5 分钟计划任务 | `python runner.py install-scheduler [--minutes 5] [--name MelvorIdleTrainer]` |
| 删除计划任务 | `python runner.py uninstall-scheduler` |
| 只读预演一次判定 | `python runner.py tick --dry-run` |
| 真实执行一次 | `python runner.py tick` |
| 给人看的完整状态 | `python runner.py status`（`--json` 给机器） |
| 单独测试一个 playbook | `python runner.py play craft_CopperArrows [--dry-run]`（另有 `equip_ammo` / `flee_combat`） |
| 跳过锁定抓一张游戏截图 | `python runner.py shot state/shot.png`（或 `winio.py shot`） |
| 停止操作 | `python runner.py clear-goals`（清目标；任务继续空跑）→ 彻底停：再 `uninstall-scheduler` |

状态文件都在 `state/`：`goals.json`（单一 `target`）、`scheduler.json`（Windows 计划任务名/分钟数/命令）、`status.json`、`log.jsonl`、`summary.md`（每轮现状摘要，最新一份）、`history.md`（每轮一行历史）、`tick.log`（任务输出日志）、`fail.json`、`last_fail.png`、`tick.lock`（运行锁）、可选的 `ui_map.json`（校准覆盖）。

计划任务由 `install-scheduler` / `uninstall-scheduler` 通过 `schtasks` 管理；触发后只跑 `runner.py tick --quiet`，不经过 WorkBuddy 宿主，也不依赖 WorkBuddy 是否在运行。

## 四、排障

- **`blocked/no_supply_route`**：缺的耗材没有自动补货方案。查 `references/plan-authoring.md` 加规则/校准 playbook，或告诉用户手动补哪样。
- **`blocked/no_food_route` / `blocked/food_config`**：没食物且缺生料/没有可用的烹饪或钓鱼 playbook，或战斗食物槽里的成品没写进 `recipes`。按提示补 `recipes[<食物>] = {raw, cook, fish}` 与对应 playbook；或让用户在战斗页把食物槽换成已配置的成品（鲈鱼 Perch / 鲭鱼 Mackerel / 牛肉 Beef）。
- **`blocked/train_manual`**：目标训练要手动开始（尚未校准 playbook）。让用户按 hint 开战后脚本会自动识别 `busy_ok`；或校准出训练 playbook 后去掉 `manual`。Ranged 已改为 `tiers` 自动开战（不再是 manual）。
- **远程打不出伤害 / 只掉血**：先看 `runner.py status` 的「弹药」行——箭袋空或 `Equipment.Ammo` 不是箭矢时角色会站着挨打。属 `ammo_no_route` 时让用户在银行/装备里补箭或确认 `CopperArrows` 库存；正常流程空闲时 `equip_ammo` 会自动把银行 CopperArrows 全部装进箭袋（`equip_ammo` 失败看 `last_fail.png`：搜索框未清空/结果格不是铜制箭矢/装备栏位置变了，重测 `data/ui_map.json` 的 `equip_ammo`）。银行搜索框要先点进输入框再用 `winio.type_text`（WM_CHAR）输入，且只在当前页签（面板1）内过滤，英文物品 ID 搜不到；「所有面板」切换后搜索可能为空，别点它。
- **自动开战没生效 / 选错怪**：`train_Ranged_lv*` 从任意页面开始：侧栏远程 → 6 次进食 → 未选择区域 → 战斗区域页签(915,148) → 哥布林森林(480,372) → 滚轮归一化 → 点 1701 列的对应绿色 `战斗` 按钮。若 UI 改版或弹窗没滚到顶，看 `state/last_fail.png` 重测坐标；目前只校准了哥布林森林 lv1/4/12 三档。
- **测试开战流程**：`python runner.py play train_Ranged_lv12`（只在空闲时用；已在战斗中会重复点开弹窗，先确认 `status` 显示空闲）。停止战斗目前手动点右下红色 `逃离战斗`（约 (1545,998)，无确认框），脚本策略是不打断。
- **`blocked/repeated_failure`**：看 `state/last_fail.png` 与 `log.jsonl` 的 detail；典型原因是窗口不是 1920×1080 无边框、UI 改版、卡片滚动位置变了、钓鱼面板因发现新"特殊物品"行数变化导致按钮下移。修好 playbook 后删 `state/fail.json`，再 `runner.py play <name>` 验证。
- **定时任务没触发 / 摘要没更新**：`schtasks /Query /TN MelvorIdleTrainer /V /FO LIST` 看状态、上次结果、下次运行时间；看 `state/tick.log` 是否报错（Python 路径失效等）、`state/summary.md` 的生成时间；`schtasks /Run /TN MelvorIdleTrainer` 可立即触发验证；重装用 `python runner.py install-scheduler`。任务以当前用户交互式运行：锁屏可以，但注销登录/睡眠/关机时不触发。
- **银行物品读不到 / 数量错位**：`core.read_bank` 现在从银行字典首条（`NormalLog`）向后走完整条链（当前存档 154 项，格式 `[6B 小端数量][7-bit 长度][UTF-8 "MelvorBase:<id>"]` 数量在 ID **之前**）。若某物品显示 0，先 `python scripts/core.py` 或搜存档确认它是否真在银行，再怀疑解析。`state['food']` 见 `references/melvor-notes.md`。
- **锁屏时也可运行**：截屏用 `PrintWindow(PW_RENDERFULLCONTENT)`、输入用 `PostMessage`，不需要解锁、不移动鼠标、不抢焦点（已在 LogonUI 锁定状态实测）。但电脑睡眠/关机时游戏停摆，`offline` 不动作。
- **坐标依赖**：所有坐标基于 1920×1080 无边框窗口与 v0.11.9-alpha.7，换分辨率/改 UI 要重校准（`references/ui-playbook.md`）。
- **动作校验**：`run_playbook` 以存档刷新为准；点击后 0.8s 内写入的存档可能还是旧状态，会继续等下一次存档再判，避免把已生效的点击误报失败。

## 五、边界

- 绝不写 `.sav`、不改游戏文件、不注入 DLL/不修改内存；只解析存档 + 向游戏窗口 `PostMessage` 鼠标/滚轮消息（窗口消息，不是代码注入）。**判定完全不靠截图/图像**；截图只用于校准坐标与失败排查（`state/last_fail.png`）。
- 自动开战目前只覆盖 Ranged 在哥布林森林的 lv1/4/12 三档（`train.tiers` 按等级选）；其他技能/区域/姿态切换仍是未校准的 manual（只报警不乱点）。战斗姿态沿用游戏当前（精准 Accurate）。
- 战斗进行中一般不打断（不点暂停）：食物不足只在状态 message 里告警、战后自动补；唯一例外是 Ranged 箭袋弹药低于 `ammo.min` 时会先 `flee_combat` 再补箭续练（空弹只会挨打不出伤害）。
- 自动补食物会在熟食/生料达标后立即停止烹饪/钓鱼（`stop_cook` / `stop_fish`），不会无限消耗生料。
- 一次性真实改动（如切配方消耗材料）由用户说"开始练"授权；未获目标前不要跑非 `--dry-run` 的 `tick`。
- 规则/坐标/存档结构的细节在 `references/`：`ui-playbook.md`（坐标、锁屏技巧、校准流程）、`plan-authoring.md`（plans/ui_map/goals/scheduler schema、配方表）、`melvor-notes.md`（存档格式、经验公式、远程练法要点）。

## 六、版本管理

- 本 skill 目录即 git 仓库（`main` 分支，提交身份为仓库级配置 `bmx18 <bmx18@localhost>`，不改全局 git 配置）。
- 跟踪：`SKILL.md`、`scripts/*.py`、`data/*.json`、`references/*.md`、`.gitignore`、`.gitattributes`（统一 LF）。
- 忽略：`state/`（每 5 分钟由计划任务改写的运行态：logs/status/summary/history/last_fail.png）、`scripts/run_tick.cmd`（`install-scheduler` 生成，含本机绝对路径）、`__pycache__/`。
- 改动 playbook / 规则 / 脚本后 `git add -A && git commit -m "..."`；用 `git log --oneline` / `git diff` 回看校准历史。校准用截图留在工作区不进仓库。
