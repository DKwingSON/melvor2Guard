---
name: melvor-playbook
description: 编写、修改或校准 Melvor Idle 2 脚本值守的 playbook、补给规则、配置与决策代码，并在改动后跑离线回归。用户要求“新增或修改方案/补给规则/UI 坐标/playbook/planner/脚本后验证”时使用；必须数据驱动，禁止手写 needs/raw、写死怪物表或等级阈值；改动后先运行 node tests/test_planner.js。只改代码/配置并跑离线回归，不设置/清空目标、不启停脚本值守、不操作真实游戏（真实执行用 melvor-run）。
---

# 方案、playbook 与代码维护

命令都在仓库根执行。先阅读相关文档：

- [references/manual.md](../../../references/manual.md)：判定、补给树、排障
- [references/plan-authoring.md](../../../references/plan-authoring.md)：plans/ui_map/goals schema 与配方
- [references/ui-playbook.md](../../../references/ui-playbook.md)：坐标校准

## 修改位置

- 决策改 `scripts/planner.js`，并同步在 `tests/test_planner.js` 添加断言。
- 补给规则/阈值改 `data/plans.json`；禁止手写 `needs` 或食物 `raw`，只声明直接消耗种子和可选阈值覆盖。`recipe_data.expandSupplyRules()` 会从官网 `scripts/game_data/recipes.json` 自动递归补齐中间节点并从 `data/ui_map.json` 绑定已校准生产动作，`deriveSupplyNeeds()` 再连边；不要逐项手写中间产物。
- UI/playbook 改 `data/ui_map.json`；本地校准可用 `.runtime/ui_map.json` 覆盖；坐标流程按 `references/ui-playbook.md`，校准截图不入库。
- 新技能在 `plans.json` 添加 `skills.<Name>`（`train` + `supplies`）；不能自动化的标 `manual: true` 并写 `hint`。
- 不写死怪物表/等级阈值；Ranged 训练必须用 `ranged`；`scripts/game_data/` 为官网同步产物，不手改。

## 验证与提交

- 改决策/规则/playbook/脚本后先运行 `node tests/test_planner.js`。
- playbook 先用 `node scripts/runner.js play <name> --dry-run` 预演；需要真实点击时按 `melvor-run` skill 并在用户明确要求后执行。
- 校准截图：`node scripts/runner.js shot .runtime/shot.png`；真实点击只在用户明确要求时按 `melvor-run` 执行。
- 官网数据/技能动作表同步属于 `melvor-game-data`；给用户的练级/打怪效率建议属于 `melvor-advisor`；本 skill 不重复实现。
- Git：`<type>: <简短描述>`（type 仅 `feat|hotfix|doc`，整条 ≤30 字）；按语义拆分、精确暂存，不混入无关改动；所有远端推送必须由用户明确确认后才能执行。
- 定时Agent自修复流程按 [references/hourly-report.md](../../../references/hourly-report.md) 在本地 `main` 工作区修复并跑回归，只做本地 Commit，不推送、不创建 MR。

边界：只修改方案/playbook/配置/决策代码并跑离线回归与 `--dry-run`；不设置/清空目标（用 `melvor-goals`）、不启停脚本值守（用 `melvor-scheduler`）、不操作真实游戏（用 `melvor-run`）、不同步官网数据（用 `melvor-game-data`）、不保存定时Agent汇报（用 `melvor-report`）。
