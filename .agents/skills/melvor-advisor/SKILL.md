---
name: melvor-advisor
description: 用户给出一个训练目标（某技能，如远程/农务/畜牧、Ranged/Farming/Ranching）并问“现在打什么/做什么最有效率、练到几级再换什么更好”时使用；运行 node scripts/advisor.mjs <Skill> 直接计算当前最优动作/怪物与唯一的下一个进阶阈值。只读，不点击游戏，不改目标/配置/调度；数据同步/刷新用 melvor-game-data。
---

# 当前最有效率的目标与下一个进阶阈值（只读）

本 skill 只做目标效率计算：为了用户的训练目标，给出**现在最有效率的动作/怪物是什么**，以及**唯一的下一个进阶阈值**（练到几级切换到什么会进一步提升效率）。不设置或修改脚本值守目标，不运行 `tick`/`play`，不操作游戏窗口，不同步官网数据，不改配置/playbook，不启停脚本值守。需要同步数据用 `melvor-game-data`；设置/清空目标用 `melvor-goals`；真实执行用 `melvor-run`；启停脚本值守用 `melvor-scheduler`；改方案用 `melvor-playbook`。

## 输入解析

- 从用户话里取出一个目标技能，中文或英文均可：`Ranged/远程`、`Farming/农务`、`Ranching/畜牧`、`Woodcutting/伐木`、`Fishing/钓鱼`、`Cooking/烹饪`、`Smithing/锻造` 等。
- 一次只算一个技能；用户同时说多个技能时先问要先算哪一个。
- 用户说“我要打怪/我要输出”但没指定技能时，先问要练哪个战斗技能（远程 / 攻击 / 力量 / 防御 / 生命值 / 魔法），不要猜。
- 不需要先设置 goals，也不需要调用 `runner.js`。

## 计算命令（仓库根）

```powershell
node scripts/advisor.mjs <Skill> --json
```

- 人读版：`node scripts/advisor.mjs <Skill>`（不带 `--json`）。
- 脚本只读本地存档、`scripts/game_data/skill_actions.json` 与官方战斗数据，不联网、不写 `.runtime/`、不点击游戏。
- 主要输出字段：`supported`、`category`（`combat` / `skilling` / `unknown`）、`level`、`metric`（`xp_per_hour` 或 `xp_per_action`）、`current_best`、`best_affordable`（非战斗）、`next_threshold`、`notes`。
- Thieving 的 `current_best`/`guard_best` 仍按纯期望 XP/h 计算；脚本值守实际训练会优先选择战利品未集齐的已校准目标（`scripts/thieving_policy.js` + `scripts/game_data/thieving_loot.json`），全部集齐后才回退纯效率最优。回答“最有效率”时如实说明这一口径差异。

## 回答格式（中文、简短，直接给数字）

1. **目标与当前等级**：例如 `远程（Ranged）当前 Lv33`。
2. **当前最有效率**：
   - 战斗技能：怪物名 + 区域 + XP/h + 是否可挂机（`can_idle`）。
   - 非战斗技能：动作名 + 产物 + 指标（`XP/h` 或 `XP/次`）；若当前银行材料不足，再补一句“按当前材料可立即执行的是 …”。
3. **下一个进阶阈值（只给一个）**：`LvX 起切换到 <怪物/动作> — <XP/h 或 XP/次>（约 +Y%）`；`next_threshold` 为 `null` 时回答“当前数据范围内没有更高效率的切换目标”。不要额外再列第二、第三个阈值。
4. **口径与限制**（按返回字段如实说明）：
   - 战斗：结果来自官网战斗模拟器与当前存档的装备/食物/箭袋；安全优先（`canIdle`）。阈值只把目标技能等级逐级提高重算，其他技能等级、装备、食物库存与非等级解锁保持不变，未计药水/祈祷/工具带/经验加成。
   - 非战斗有 `data-action-ms`：按官网固定动作时长算 `XP/h`（未计经验加成、道具、多产）。
   - 非战斗没有动作时长（`metric: xp_per_action`，例如农务、畜牧、采矿、烹饪、草药学等）：**必须明确说“官网计算器没有动作时长，无法换算 XP/小时，以下按 XP/次 比较”**，不要把它说成每小时效率。
   - 官网计算器只比较已解锁、非任务类动作；`supported:false`（如灵巧/祈祷/屠杀者显示 0 行动作）时如实说“官网计算器没有可解析动作表，当前算不了”，不要编造。
   - 结果只是建议，不自动执行；用户若要求设置目标或真实执行，分别使用 `melvor-goals` / `melvor-run`。
5. **来源**：需要时附上返回的官网计算器 URL 与 build（`page` / `build`），便于复算。

## 示例

用户：“我要练农务，现在种什么最有效率？几级再换什么？”
→ 运行 `node scripts/advisor.mjs 农务 --json`，按上面的格式回答 `current_best` 与唯一的 `next_threshold`（如按 XP/次 比较，须注明无法算 XP/小时）。

用户：“我要练远程，现在打什么最有效率？”
→ 运行 `node scripts/advisor.mjs Ranged --json`，回答当前最佳安全怪与 `next_threshold`（若有）。
