---
name: melvor-troubleshoot
description: 预演和排查 Melvor Idle 2 脚本值守的异常与下一步动作。用户问“为什么没动/为什么阻塞/失败原因/下一步会做什么/预演 tick 或某个 playbook”时使用；运行 status、tick --dry-run、play <name> --dry-run，读取 .runtime/ 日志与 last_fail.png。排障与预演阶段只读，不真实点击、不改目标/配置/脚本值守；确认是系统设计问题时，可直接修复、运行离线回归并本地提交 commit（不需要提 MR，也不执行 push）。单纯查询进度用 melvor-status，查看或启停脚本值守用 melvor-scheduler，改方案用 melvor-playbook，真实执行用 melvor-run。
---

# 脚本值守预演、排障与修复

命令都在仓库根执行。

1. 先读真实状态：`node scripts/runner.js status`（机器读取加 `--json`），查看当前动作、阶段、判定、失败计数、补给与下一动作；再运行 `node scripts/scheduler.js status` 确认脚本值守是否在运行。
2. 只读预演决策：
   - 整轮：`node scripts/runner.js tick --dry-run`
   - 单个 playbook：`node scripts/runner.js play <name> --dry-run`
3. 需要时只读查看 `.runtime/tick.log`、`.runtime/log.jsonl`、`.runtime/summary.md`、`.runtime/history.md`、`.runtime/last_fail.png`，并运行 `node scripts/hourly_report.js context`。
4. 按输出现象定位（离线/存档不新鲜、缺少补给、调度未启动、失败/坐标问题等）；判定表、补给树与排障步骤见 [references/manual.md](../../../references/manual.md)，坐标校准见 [references/ui-playbook.md](../../../references/ui-playbook.md)。
5. 判断问题性质：
   - 运行环境、游戏状态、用户目标缺失等非系统设计问题：不改代码，给出排障结论与需人工处理的事项。
   - 确认是系统设计问题（脚本 bug、planner/配置/playbook 缺陷、测试缺失等）：用户已预先授权本 skill 直接修复并本地提交 commit：
     - 在当前工作区修复，遵循 `AGENTS.md` 与 `melvor-playbook` 的数据驱动约束；不改 goals、运行态 `.runtime/` 或脚本值守状态。必要的话补充回归断言，运行 `node tests/test_planner.js` 并确保通过。
     - 按语义拆分、精确暂存，用 `git commit -m "<type>: <简短描述>"` 提交（`type` 仅 `feat|hotfix|doc`，整条 ≤30 字），不混入无关改动。
     - 不需要提 MR，也不执行 `git push`；远端推送仍按 `AGENTS.md` 由用户确认后另行处理。

边界：排障与预演阶段只读；`--dry-run` 不点击游戏；不运行真实 `tick`/`play`，不点击或修改游戏，不改 goals、运行态 `.runtime/` 文件（包括 `last_fail.png`）或脚本值守状态。确认系统设计问题后，按第 5 步可直接修改仓库代码/配置/测试并本地 commit（这是用户对本 skill 的预先授权）；不提 MR、不执行 push。单纯查询进度用 `melvor-status`；保存定时Agent汇报用 `melvor-report`；改方案用 `melvor-playbook`；真实执行用 `melvor-run`；启停脚本值守用 `melvor-scheduler`。若脚本值守未运行，“没动”可能是没有自动检查，先看 `scheduler.js status` 与心跳。
