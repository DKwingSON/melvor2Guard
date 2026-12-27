# 排障与预演

适用于用户问“为什么没动 / 为什么阻塞 / 失败原因 / 下一步会做什么 / 预演某个 playbook”。

1. 先读事实：调用 `melvor_diagnose`（或 `melvor_status`），查看当前动作、目标阶段、判定、失败计数、补给、成功/失败记录、脚本值守状态和日志尾部。
2. 只读预演：`melvor_preview`（不传 `playbook` 预演下一轮 tick；传 `playbook` 只做该 playbook 的 dry-run）。它不点击游戏。
3. 需要更多上下文时，用 `melvor_diagnose` 返回的文件路径只读查看 `.runtime/tick.log`、`.runtime/log.jsonl`、`.runtime/summary.md`、`.runtime/history.md`、`.runtime/last_fail.png`；必要时用 `melvor_shot` 截取当前窗口。
4. 按现象定位：游戏离线/存档不新鲜、缺少补给、调度器没运行、失败/坐标问题等。深度判定见仓库的 `references/manual.md` 和 `references/ui-playbook.md`。
5. 判断问题性质：
   - 运行环境、游戏状态、用户目标缺失等非系统设计问题：不改代码，给出排障结论和需要人工处理的事项。
   - 确认是系统设计问题（脚本 bug、planner/配置/playbook 缺陷、测试缺失等）：按仓库维护流程修复。遵循 `AGENTS.md` 的数据驱动约束，补回归断言，运行 `node tests/test_planner.js`。定时汇报场景按 `melvor_guide(topic="report")` 在本地 `main` 工作区修复并提交 Commit（不推送、不创建 MR）；其他场景按当前授权与 `AGENTS.md` 执行，不要擅自推送远端或自动合并。

边界：排障与预演阶段只读；不真实运行 `melvor_tick` / `melvor_playbook_run`，不改目标、运行态文件或脚本值守状态。若脚本值守未运行，“没动”可能只是没有自动调度；先用 `melvor_status` 查看 scheduler，再询问用户是否要启动。**唯一例外**是用户已授权的定时汇报流程：它按 `melvor_guide(topic="report")` 的条件在值守停止且安全时调用 `melvor_scheduler_control(action="start")` 自动恢复。

相关问题：单纯查询进度用 `melvor_status`；设置目标见 `melvor_guide(topic="goals")`；定时汇报见 `melvor_guide(topic="report")`。
