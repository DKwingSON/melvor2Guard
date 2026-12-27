---
name: melvor-game-data
description: 同步 Melvor Idle 2 官网游戏数据与配方，并按官网数据评估 Ranged 最优怪物。用户要求“更新官网数据/配方/怪物数据、刷新游戏数据、推荐或评估 Ranged 练级怪”时使用；运行 scripts/sync_game_data.js 与 scripts/recommend_monster.js Ranged -v；不手改 scripts/game_data/ 生成文件，不改 guard 目标，不点击游戏。
---

# 官网数据同步与选怪评估

命令都在仓库根执行。

- 同步官网游戏数据/配方：
  `node scripts/sync_game_data.js`（强制刷新加 `--force`；脚本使用 `curl`，失败时回退 Node `fetch`）。
  生成物位于 `scripts/game_data/`，不手改。同步也会抓取 25 个技能计算器页的动作表（等级/XP/动作时长/材料）写入 `scripts/game_data/skill_actions.json`，供 `melvor-advisor` 计算当前最优动作与下一个进阶阈值。
- 按官网数据评估 Ranged 最优可挂机怪物：
  `node scripts/recommend_monster.js Ranged -v`
  由同一 Node 运行时执行 `scripts/choose_monster.mjs`；结果写入 `state/recommendation.json`。

数据来源、补给树和远程选怪机制见 [references/manual.md](../../../references/manual.md) 与 [references/melvor-notes.md](../../../references/melvor-notes.md)。

边界：只读游戏；不点击游戏，不改 goals、plans、ui_map 或计划任务；不手写怪物表/配方/经验表。同步后若需要修改规则/playbook 或跑离线回归，使用 `melvor-playbook` skill；需要真实开战用 `melvor-run`。
