---
name: melvor-playbook
description: 编写、修改或校准 Melvor Idle 2 guard 的 playbook、补给规则、配置与决策代码，并在改动后跑离线回归。用户要求“新增或修改方案/补给规则/UI 坐标/playbook/planner/脚本后验证”时使用；必须数据驱动，禁止手写 needs/raw、写死怪物表或等级阈值；改动后先运行 python tests/test_planner.py。
---

# 方案、playbook 与代码维护

命令都在仓库根执行。先阅读相关文档：

- [references/manual.md](../../../references/manual.md)：判定、补给树、排障
- [references/plan-authoring.md](../../../references/plan-authoring.md)：plans/ui_map/goals schema 与配方
- [references/ui-playbook.md](../../../references/ui-playbook.md)：坐标校准

## 修改位置

- 决策改 `scripts/planner.py`，并同步在 `tests/test_planner.py` 添加断言。
- 补给规则/阈值改 `data/plans.json`；禁止手写 `needs` 或食物 `raw`，依赖由 `recipe_data.derive_supply_needs()` 从官网 `scripts/game_data/recipes.json` 自动推导；配套 playbook 必须在 `data/ui_map.json`。
- UI/playbook 改 `data/ui_map.json`；本地校准可用 `state/ui_map.json` 覆盖；坐标流程按 `references/ui-playbook.md`，校准截图不入库。
- 新技能在 `plans.json` 添加 `skills.<Name>`（`train` + `supplies`）；不能自动化的标 `manual: true` 并写 `hint`。
- 不写死怪物表/等级阈值；Ranged 训练必须用 `train_Ranged_auto`；`scripts/game_data/` 为官网同步产物，不手改。

## 验证与提交

- 改决策/规则/playbook/脚本后先运行 `python tests/test_planner.py`。
- playbook 先用 `python scripts/runner.py play <name> --dry-run` 预演；需要真实点击时按 `melvor-run` skill 并在用户明确要求后执行。
- 相关命令：`python scripts/runner.py shot state/shot.png`（截图校准）、`python scripts/recommend_monster.py Ranged -v`（官网数据选怪，细节见 `melvor-game-data` skill）。
- Git：`<type>: <简短描述>`（type 仅 `feat|hotfix|doc`，整条 ≤30 字）；按语义拆分、精确暂存，不混入无关改动；所有远端推送必须由用户明确确认后才能执行。
