# AGENTS.md

本文件为在此仓库工作的编码代理提供指引。面向"运行/使用值守"的完整操作手册是 [SKILL.md](SKILL.md)；本文件是精简的工程索引。

## 项目概览

- Melvor Idle 2（Windows 桌面游戏）的自动值守工具：每次只练**一个**目标技能，定期读取本地存档判断现状，缺料时沿生产链自动补齐，空闲时开始/继续目标技能训练。
- 仓库根目录即工作区（`main` 分支，远端 `origin`）。下文路径均相对仓库根目录。
- 主循环：`core.read_state()` 只读解析最新 `.sav`（Brotli）→ `planner.decide()` 依据 `data/plans.json` 与 `data/ui_map.json` 决定下一步 → `winio` 用 `PrintWindow` 截图 / `PostMessage` 后台点击游戏窗口 → 等待自动存档刷新并校验结果（每个 tick 最多 3 个动作）→ 写 `state/` 下的状态与摘要。Windows 计划任务每 5 分钟触发一次 `runner.py tick --quiet`。
- 当前 `data/plans.json` 只包含 `Ranged`、`Fletching`、`Smithing` 三个技能的方案；其中 Ranged 训练由官网同步的游戏数据动态选怪开战（`train_Ranged_auto`）。
- 文档、代码与生成的计划任务脚本均使用相对仓库根的路径或运行时自定位；不依赖任何外部 agent 宿主。Windows 计划任务在系统注册信息中保存的启动路径由 Windows 管理，不写入仓库文件。

## 环境与依赖

- 仅支持 Windows（依赖 `ctypes` 调 `user32`/`gdi32`、`schtasks` 等）。
- Python 3（本机为 3.13），依赖见 `requirements.txt`（`brotli`、`Pillow`）；`recommend_monster.py` 会调用 PATH 上的 `node` 运行 `choose_monster.mjs`；`sync_game_data.py` 优先用 `curl` 下载，失败时回退 `urllib`。可直接使用系统 Python，或在仓库根创建 `.venv` 并安装 `requirements.txt`（生成的计划任务脚本会优先使用仓库内 `.venv`）。没有构建步骤。

## 常用命令

在仓库根目录下执行：

| 目的 | 命令 |
|---|---|
| 离线决策回归（改决策/规则后必跑，不碰游戏） | `python tests/test_planner.py` |
| 只读判定预演（不点击任何东西） | `python scripts/runner.py tick --dry-run` |
| 查看当前状态 | `python scripts/runner.py status`（`--json` 给机器） |
| 单个 playbook 预演 | `python scripts/runner.py play <name> --dry-run` |
| 同步官网游戏数据 | `python scripts/sync_game_data.py`（`--force` 强制刷新） |
| 官网数据选怪评估（需本机存档） | `python scripts/recommend_monster.py Ranged -v` |
| 设置唯一目标技能 | `python scripts/runner.py set-goals <Skill>` |
| 安装 / 删除计划任务 | `python scripts/runner.py install-scheduler` / `uninstall-scheduler` |

真实副作用提示：`tick`、`play` 不带 `--dry-run` 会真的点击游戏窗口；`set-goals` 会覆盖目标并清掉失败计数；`install-scheduler` 会创建/覆盖 Windows 计划任务并生成 `scripts/run_tick.cmd`。这些只在用户明确要求、且目标已确认时执行；只读排查用 `--dry-run` / `status`。

## 代码地图

| 文件 | 职责 |
|---|---|
| `scripts/runner.py` | CLI 入口；tick 锁与最多 3 动作循环、存档刷新驱动的动作校验 `verify`、连续失败计数、`state/summary.md`/`history.md`/`status.json`/`log.jsonl` 生成、`schtasks` 计划任务管理 |
| `scripts/planner.py` | 纯决策逻辑 `decide(state, goals, plans, ui_map, preferred_monster, recipes)`，模式有 `idle_action`/`busy_ok`/`busy_other`/`offline`/`blocked`/`no_goals`；`ensure()` 按官网配方自动派生的 `needs` 递归补料；食物规则（生料由官网 Cooking 配方推导）；弹药守卫；优选怪切换 |
| `scripts/recipe_data.py` | 读取 `scripts/game_data/recipes.json`；`derive_supply_needs(rules, recipes)` 把「规则产物 → 官网配方原料 → 覆盖该原料的 supply 规则」映射成依赖；食物生料推导也在这里取 Cooking 配方 |
| `scripts/core.py` | 只读存档解析：Brotli 流、存档头、技能、跨页签银行、装备数量、食物槽；`ALIVE_AGE_S = 75`（存档 mtime 距今 ≤75s 视为游戏在跑） |
| `scripts/winio.py` | 查找窗口、`PrintWindow` 截图、`PostMessage` 点击/滚轮/输入/长按、`run_steps()` 执行步骤；坐标为窗口内像素 |
| `scripts/game_data_driver.py` | 按 `state/recommendation.json` 与实测布局常量 `LAYOUT` 在运行时生成 `train_Ranged_auto` playbook，并写 `state/recommendation.json` |
| `scripts/recommend_monster.py` + `scripts/choose_monster.mjs` | Python 从存档取等级/装备/银行/食物，Node 用 `scripts/game_data/` 中官网同步的公式与数据评估全部怪物，输出排名与最优安全怪 |
| `scripts/sync_game_data.py` | 从 melvor2.com 下载编译后的游戏数据模块到 `scripts/game_data/`，并抓取 9 个技能计算器页的 `data-ingredients` 生成 `recipes.json`（1000+ 条），维护 `manifest.json`（含上游 build 号与配方技能列表）；build 未变且配方文件存在时自动跳过 |
| `data/plans.json` | 每个技能的 `supplies[]`（库存水位/补料 `playbook`/`stop_playbook`/`action_match`）、`train`、`ammo`、食物 `recipes`（只配 cook/fish playbook；**不再有 `needs`/`raw`**） |
| `data/ui_map.json` | 各 playbook 的步骤（click/move/wheel/type/pick_blue…）与校验期望（`expect_entity`/`match`/`expect_idle`/`expect_ammo` 等） |
| `data/skills.json` | 技能中英文名、侧栏坐标等基础数据 |
| `tests/test_planner.py` | 离线决策测试：计划完整性、官网配方依赖推导（含具体原料数量断言）、缺料链永不自锁、busy 处理、弹药守卫、优选怪切换 |
| `scripts/game_data/` | 从官网同步的生成文件（`recipes.json` 由 `sync_game_data.py` 生成，随 build 提交，**不手改**） |
| `state/` | 运行态：`goals.json`、`scheduler.json`、`status.json`、`log.jsonl`、`summary.md`、`history.md`、`recommendation.json`、`last_fail.png`、可选 `ui_map.json` 覆盖等；被 gitignore，不入库 |
| `references/` | `plan-authoring.md`（plans/ui_map/goals/scheduler schema 与配方）、`ui-playbook.md`（坐标、锁屏技巧、校准流程）、`melvor-notes.md`（存档格式、经验公式、游戏机制） |

## 不变量与硬约束

- **只读游戏数据**：绝不写 `.sav`、不改游戏文件、不注入 DLL、不改内存；只解析存档 + 向游戏窗口 `PostMessage`。判定基于存档而非截图，截图只用于坐标校准与失败排查。
- **单目标**：一次只练一个技能；`set-goals` 只接受 1 个技能名。
- **数据驱动选怪**：不在配置里写死怪物表/等级阈值；Ranged 训练必须使用 `train_Ranged_auto`（测试会断言没有 `tiers`、没有硬编码怪物表）。
- **补料依赖不手写**：`data/plans.json` 里禁止出现 `needs`（或食物 `raw`）；依赖由 `recipe_data.derive_supply_needs()` 从 `scripts/game_data/recipes.json` 的官网配方自动推导（例如 CopperArrows→CopperArrowtips×4 + HeadlessArrows×4；HeadlessArrows→ArrowShaft + Feathers；CopperArrowtips→CopperBar→CopperOre；NormalBow→NormalLog×2 + Bowstring×1）。没有对应 supply 规则的原料（如 Bowstring）视为外部库存；没有配方的产物（Feathers/NormalLog/CopperOre）是叶子。注意：战斗模块里那块 500 条 `costItems`/`provides` JSON 是**商店商品表**（带 `costCurrencies`/`buyLimit`），不是制作配方，不能用它推导依赖。
- **缺料全自动**：所有补给规则都配 playbook，生产依赖由官网配方自动派生；空闲且方案已配置时不应出现 `blocked`（由 `tests/test_planner.py` 保证）。`blocked` 仅剩异常兜底（`no_plan`、`train_manual`、`repeated_failure`、`food_config`、`no_food_route` 等）。
- **弹药守卫**（Ranged）：箭袋 `Equipment.Ammo` 数量低于 `ammo.min`（200）时，战斗中先 `flee_combat` 再补箭/重装/续练；空闲时有铜箭就 `equip_ammo`，没有就沿 `arrows` 由官网配方派生的依赖链生产。`arrows` 规则只统计 `CopperArrows` + 箭袋，不要混入 Iron/Steel 箭。
- **运行态不手改**：`state/` 下除校准用的 `state/ui_map.json` 外都是运行时生成物；`scripts/run_tick.cmd` 也是生成的（运行时自定位仓库根，不含本机绝对路径），两者都被 gitignore。
- **坐标脆弱**：所有点击坐标基于 1920×1080 无边框窗口与 Melvor Idle 2 `v0.11.9-alpha.7`；分辨率/UI/游戏版本变化需重新校准（见 `references/ui-playbook.md`）。
- **动作校验**：点击后 0.8s 内写入的存档可能仍是旧状态，`run_playbook` 会继续等下一次自动存档再判定，不要把它改成"首帧即失败"。
- 改 playbook / 规则 / 脚本后先跑 `python tests/test_planner.py`，通过后再按仓库约定提交（仓库级身份 `bmx18 <bmx18@localhost>`，`main` 分支，`.gitattributes` 统一 LF）。校准截图留在工作区，不进仓库。
- **分支与提交规则**：可以自由 `git commit`（无需逐次确认）；但所有往远端的推送（`git push` 等）必须由用户手动确认后才能执行，未确认不得推送。提交信息格式为 `<type>: <简短描述>`，`<type>` 只能是 `feat`、`hotfix` 或 `doc`，后接冒号；描述简短，整条提交信息不超过 30 个字。所有 `git commit` 必须按语义整理并拆分：同一语义的改动（同一功能、修复或文档主题）合并为一个完整提交，不同语义的改动拆成多个提交，不混入无关改动；暂存时精确选择对应文件或片段（如 `git add <path>`），不要无差别 `git add -A`。

## 修改指引

- **决策行为**：改 `scripts/planner.py`，在 `tests/test_planner.py` 增加对应断言；该测试完全离线（不读游戏/存档）。
- **补给规则/阈值**：改 `data/plans.json`；**不要写 `needs` 或食物 `raw`**。依赖由官网配方自动推导：规则产物（`items` 里第一个有配方的物品）的原料若被同技能另一条规则的 `items` 覆盖，就自动连边；要给某原料自动补料就给该原料建规则并配 playbook。保证 `playbook`/`stop_playbook` 存在于 `data/ui_map.json`，保持 `test_plan_integrity` 与 `test_official_recipe_dependencies` 通过。阈值是库存水位（如食物 150/生料 40、铜箭 300、无头箭/羽毛/箭杆/箭头 240、原木 60、铜锭 60、铜矿 120、弓 1），改之前先对照 `references/plan-authoring.md`。
- **UI 操作/新 playbook**：改 `data/ui_map.json`；本地校准可写 `state/ui_map.json` 覆盖同名 playbook（`planner.load_ui_map()` 合并）。坐标测量方法见 `references/ui-playbook.md`。
- **新技能方案**：`plans.json` 加 `skills.<SkillName>`（`train` + `supplies`），可自动化的写数据驱动 playbook，否则 `train.manual=true` 并给出 `hint`；细节见 `references/plan-authoring.md`。
- **官网数据更新**：运行 `python scripts/sync_game_data.py`，随 build 号刷新 `scripts/game_data/`（含 `recipes.json`）与 `manifest.json` 并提交，不要手写怪物/配方/经验表。若配方页结构变化导致抓取失败，脚本会报错并保留旧 manifest，不会写入不完整配方。
- **摘要/状态输出**：在 `scripts/runner.py` 的 `build_summary` / `append_history` / `refresh_decision_view` 中维护；`state/summary.md` 每轮覆盖，`state/history.md` 每轮追加一行并保留最近 500 行。

## 相关文档

- [SKILL.md](SKILL.md) —— 完整使用手册：用户流程、tick 判定表、补给树、弹药守卫、远程自动训练、排障。
- [plan-authoring.md](references/plan-authoring.md) —— `plans.json` / `ui_map.json` / `goals.json` / `scheduler.json` 的 schema 与配方表。
- [ui-playbook.md](references/ui-playbook.md) —— 1920×1080 固定布局、锁屏截图/输入原理、坐标校准流程。
- [melvor-notes.md](references/melvor-notes.md) —— 存档格式、经验公式、远程机制等实测笔记。
