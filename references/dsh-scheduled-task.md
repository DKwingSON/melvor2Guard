# 定时Agent汇报与异常自修复（DSH 原生，每 30 分钟）

本文件是仓库内保存的 **定时Agent汇报** 提示词与操作说明，与当前 DSH 原生任务保持一致。它每 30 分钟检查脚本值守进度并保存汇报；正常时只读，发现异常时用 `melvor-troubleshoot` skill 排障，确认为系统设计问题后只在独立 Git worktree 中修复并向 `main` 提交待人工评审的 MR（不自动合并）。不操作游戏。实际调度由 DSH 的 `schedule_edit` 修改；调整提示词时需同时更新本文件与 DSH 任务。

## 调度

- 周期：每 30 分钟，在 Asia/Shanghai 时区的每小时 `:00` 与 `:30` 触发。
- 会话：专用巡检会话（`new_once` 创建）。
- 工具入口：`node scripts/hourly_report.js`（读取上下文、保存汇报）与 `node scripts/runner.js status`（异常或需要最新动作时核实脚本值守状态）；异常排障用 `melvor-troubleshoot` skill；修复按 [hourly-report.md](hourly-report.md) 的 worktree 与 MR 流程。
- 读写边界：
  - 主工作区、游戏与脚本值守状态只读：不运行 `tick` / `play`，不点击或修改游戏，不改 goals、主工作区配置、运行态 `.runtime/` 或脚本值守调度器。主工作区唯一允许的写入是用 `hourly_report.js save` 追加 `.runtime/hourly_reports.jsonl`。
  - 仅系统设计问题（脚本 bug、planner/配置/playbook 缺陷、测试缺失等）才自动修复；修复只在独立 worktree（`.worktrees/fix-<slug>`，分支 `fix/<slug>`）内进行，不触碰主工作区。
  - 只允许推送 `fix/*` 修复分支并创建以 `main` 为目标分支的 MR（GitHub 上为 PR）；MR 仅提交待人工评审，不自动合并（不得启用 auto-merge、不得自行合并或绕过评审）；不得直接推送 `main`、不得 force push。这是用户对定时任务的预先明确授权。
- 汇报格式：严格使用 [report-template.md](report-template.md) 的五个字段，全部必选、不增删、不写额外说明；“修复 MR”段始终保留，本轮创建或更新了修复 MR 时写明 MR 编号/链接、目标分支 `main` 和“待人工评审，未自动合并”，没有发现可疑问题或没有 MR 时内容填“无”。最终回复只输出这份五字段汇报正文，不添加任何前言、过程说明、检查步骤、工具或命令输出、标题或结尾总结。

## 提示词

```text
每30分钟执行一次定时Agent汇报：检查 Melvor2Guard 的脚本值守进度并保存汇报（在当前工作区根目录操作，使用 Node.js）。

1. 运行 `node scripts/hourly_report.js context`，读取上次汇报时间、自上次汇报以来的等级/经验/补给/历史变化、当前状态与 problems。若出现 status_stale、idle、game_offline、blocked、failure、no_goal 等异常，或需要最新动作，再运行 `node scripts/runner.js status` 核实。汇报与排障阶段只读：不要运行 tick/play，不要点击或修改游戏，不要修改 goals、配置、运行态或脚本值守调度器。
2. 检查问题：如果察觉到异常（status_stale、长时间 idle、心跳不更新、game_offline、blocked、failure、调度器状态异常，或系统疑似卡住等），额外加载并使用 `melvor-troubleshoot` skill 检查当前问题（先 `node scripts/scheduler.js status`，再查日志、`runner.js status`、`--dry-run` 等），定位是运行环境/游戏状态问题还是系统设计问题。排障与预演阶段只读，不真实点击；确认系统设计问题后按本提示词的第 3–4 步在独立 worktree 修复、推送 `fix/*` 分支并提交待人工评审的 MR（不自动合并）。
3. 自动修复：如果根因是系统设计问题（例如脚本 bug、planner/配置/playbook 缺陷、测试缺失），自动进入独立 worktree 修复：
   - 先 `git fetch origin`，再在仓库根执行 `git worktree add .worktrees/fix-<slug> -b fix/<slug> origin/main`（`origin/main` 不可用时改用本地 `main`）；已有同名分支/worktree/未合并 MR 时先复用，避免重复。`<slug>` 用简短英文 kebab-case。
   - 只在 `.worktrees/fix-<slug>` 内修改。主工作区未提交的改动不要 stash、reset 或带入修复分支；不改主工作区的 goals、配置、运行态或调度器。
   - 遵循 `AGENTS.md` 与 `melvor-playbook` 的数据驱动约束；必要的话补充回归断言，在 worktree 内运行 `node tests/test_planner.js` 并确保通过；再按语义精确暂存，用 `git commit -m "<type>: <简短描述>"` 提交（type 仅 feat|hotfix|doc，整条≤30字）。
   - 如果确认不是系统设计问题，不要改代码或提交；在汇报中写明排障结论与需人工处理的事项。
4. 提交 MR：针对确认的问题，用修复分支向 `main` 提交 MR（GitHub 上为 PR）：
   - 只推送修复分支：`git push -u origin fix/<slug>`；不得推送 `main`、不得 force push。
   - 用 `gh pr create --base main --head fix/<slug> --title "<标题>" --body "<问题、根因、修复、验证>"` 创建 MR；若环境没有 `gh` 或未登录，则用环境已有的 GitHub 凭据经 API 创建，或至少输出由远端地址推导的 compare 链接（`https://github.com/<owner>/<repo>/compare/main...fix/<slug>?expand=1`），并在汇报中注明“分支已推送，MR 待创建”及原因。
   - 每个问题一个分支/一个 MR，不混入无关改动；MR 只提交待人工评审，不自动合并（不得启用 auto-merge、自行合并或绕过评审），创建/更新后保持打开；推送或创建失败（无权限/网络/审批）时保留本地提交，在汇报中写明阻塞与下一步。
5. 读取 `references/report-template.md`，严格按其中五个字段写中文 Markdown 汇报：字段不增删、不写额外说明，整份尽量短；“修复 MR”段必须保留，没有待修复问题时填“无”。
   - 当前目标与进度：主目标与保底、当前等级/目标等级与 XP 进度；旧目标如实写“未设目标等级与保底”。
   - 当前动作：用日常语言写清此刻在做什么；空闲、阻塞、异常如实写，不写 `busy_ok` 等状态码。
   - 过去一个时间周期的历史动作：从 context 的 `last_report_at`（首次汇报用可得历史）到现在，把 `recent_lines` 与补给增减归并成简单序列；每条一行、不超过50字，无变化写“无”。
   - 下一个报告周期预期动作：按当前阶段与下一动作写明下一周期预计自动做什么；异常时写明预计的恢复动作或需人工关注的事项；若触发排障或修复，写明排障结论、后续动作或阻塞原因。
   - 修复 MR：本轮创建或更新了修复 MR 时，写明 MR 编号/链接、目标分支 main、状态“待人工评审，未自动合并”；没有发现可疑问题或没有 MR 时保留“## 修复 MR”标题，内容写“无”。
6. 无论是否正常都必须按模板保存汇报。用 PowerShell 把正文放入 here-string，并作为 `--summary` 参数传给 Node.js：

$report = @'
<汇报正文>
'@
node scripts/hourly_report.js save --summary $report

7. 保存后确认输出（应显示“已保存汇报：.runtime/hourly_reports.jsonl @ ...”）。最终回复只输出与已保存内容完全一致的五字段汇报正文（含“修复 MR”段）；不要输出任何前言、过程说明、检查步骤、工具或命令输出、标题或结尾总结。不要省略保存步骤。
```
