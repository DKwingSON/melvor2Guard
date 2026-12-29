---
name: melvor-game-data
description: 同步 Melvor Idle 2 官网游戏数据、配方与技能计算器动作表。用户要求“更新/刷新/同步官网数据、配方、怪物数据、技能动作表”时使用；运行 node scripts/sync_game_data.js 生成 scripts/game_data/ 下的模块、recipes.json 与 skill_actions.json；不手改生成文件，不改 guard 目标/配置/调度，不点击游戏。问某技能现在练什么最有效率用 melvor-advisor。
---

# 官网数据同步与选怪评估

命令都在仓库根执行。

- 同步官网游戏数据/配方/技能计算器动作表：
  `node scripts/sync_game_data.js`（强制刷新加 `--force`；脚本使用 `curl`，失败时回退 Node `fetch`）。
  生成物位于 `scripts/game_data/`：官网战斗模块与 manifest、`recipes.json`（9 个配方技能的 `data-ingredients` 配方）、`skill_actions.json`（25 个技能计算器页的动作表：等级/XP/动作时长/材料）。不手改。
- 完成度元数据（物品/敌人/宠物/任务/精通公会任务与分值等，供按需的“全局状态”汇报计算官方六项完成度）来自已安装游戏的 `MelvorBase.json`，不由官网数据生成：
  `node scripts/sync_completion_data.js --game "<Melvor Idle 2 安装目录>"`（或 `--melvorbase <MelvorBase.json>`；不给参数时尝试从运行中的 Melvor2.exe 自动定位）。
  生成 `scripts/game_data/completion.json`；游戏更新后需要重新生成。该同步只读游戏包，不写游戏目录。
- 盗窃目标的战利品掉落表（供盗窃训练优先“战利品尚未集齐”的已校准目标）：
  `node scripts/sync_thieving_loot.js --game "<Melvor Idle 2 安装目录>"`（或 `--melvorbase <MelvorBase.json>`；不给参数时尝试自动定位），生成 `scripts/game_data/thieving_loot.json`；游戏更新后重新生成，不手改。
- 生成物消费者：guard（`choose_monster.mjs`/`game_data_driver.js` 用战斗数据，`recipe_data.js` 用配方）与 `melvor-advisor`（用动作表与战斗数据算效率）。本 skill 不负责给练级或选怪建议。

数据来源、配方与战斗机制见 [references/manual.md](../../../references/manual.md) 与 [references/melvor-notes.md](../../../references/melvor-notes.md)。

边界：只负责官网数据同步与生成物完整性；不点击游戏，不改 goals、plans、ui_map 或脚本值守；不手写怪物表/配方/经验表。面向用户的“现在练什么/打什么最有效率”用 `melvor-advisor`；同步后要修改规则/playbook 或跑回归用 `melvor-playbook`；需要真实开战用 `melvor-run`。
