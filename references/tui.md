# TUI 值守观察台（TUI 托管值守）

`scripts/tui.js` 是值守的**唯一调度入口**兼观察台：打开 TUI 即由该进程内的调度器启动脚本值守，立即执行首轮 tick，之后每 60 秒串行一次；按 `q`/`Ctrl+C` 退出会停止调度并等待正在执行的 tick 收尾，关闭终端/进程崩溃则停止后续 tick（无法保证等待收尾）。不再提供独立后台或前台值守；`scripts/scheduler.js start`/`run` 会被拒绝，`scripts/scheduler.js stop` 只用于清理旧版本遗留的独立进程。 TUI 不依赖 `.runtime/hourly_reports.jsonl` 或 DSH 调度器。

## 启动

需要 Windows Terminal（或其他支持 ANSI/UTF-8 和鼠标协议的现代终端）以及 **Node.js >= 26.4**（`@opentui/core` 的 Node.js 运行要求）。在仓库根目录执行：

```powershell
node scripts/tui.js
# 或：npm run tui（PowerShell 若禁止运行 npm.ps1，用 npm.cmd run tui）
```

**打开 TUI 会立即触发真实的第一轮 tick，并持续每 60 秒自动操作游戏**，因此只在用户明确要求启动/继续值守时打开。`node scripts/tui.js --help` 显示按键与说明。TUI 必须在交互式终端中运行，不能把 stdout 重定向到文件或管道。首次在新机器上运行前按仓库要求执行 `npm ci`。

## 生命周期与所有权

- **唯一 owner**：同一时刻只允许一个 TUI 托管值守。已有 TUI 托管值守在运行时，新 TUI 会拒绝打开并提示先退出另一个 TUI。
- **旧版独立进程**：如果检测到旧版本启动的独立后台值守（`host` 不是 `tui`），TUI 会拒绝启动并提示先运行 `node scripts/scheduler.js stop` 清理旧进程，避免同时存在两个调度器或打断它的当前 tick。
- **启动即首轮**：启动后 `.runtime/scheduler.json` 写入 `pid`（TUI 进程）、`host:"tui"`、`launcher:"tui:opentui"`、心跳/上次结果/下次运行时间；`node scripts/scheduler.js status` 与 `runner.js status` 仍可查看。
- **退出（`q`/`Ctrl+C`）**：先清除定时器、把调度状态写为 `stopped`，页脚显示“正在停止值守，等待本轮 tick 收尾…”，等当前 tick 子进程结束后再销毁界面并恢复终端；不会中断正在执行的那一轮。强制结束进程/关闭终端只能保证不再排下一轮，不能保证当前收尾。
- **没有独立调度**：`node scripts/scheduler.js start|run` 返回错误并提示改用 TUI；`stop` 在 TUI 托管时拒绝，仅可停止旧版独立进程。不创建 Windows 计划任务，不使用 `schtasks`、CMD 或 VBS。

## 首屏与数据来源

首屏固定显示六个区域，顶部是共用的值守/tick 状态，中间左右两栏镜像显示当前状态，底部是共用的历史与错误：

| 区域 | 左侧“实时存档” | 右侧“上次 tick” |
|---|---|---|
| 顶栏 | 共用：值守进程、心跳、倒计时、最近 tick 结果 | 同左 |
| [2] 当前动作与阻塞 | `runner.js status --json` 的当前判定 | `.runtime/status.json` 的最近 tick 判定 |
| [3] 当前目标进度 | 实时计算的目标阶段 + 技能总等级 | 上次 tick 时的阶段 + 技能总等级 |
| [4] 完整目标链 | 实时目标链，标记 ✓ 已完成 / ▶ 当前 / ○ 后续 | 上次 tick 时的目标链 |
| [5] 补给水位 | 实时补给达标摘要 | 上次 tick 时的补给摘要 |
| [6] 历史与错误日志 | 共用：最近 3 条 tick 摘要、最近错误、旧错计数 | 同左 |

- **实时存档**：TUI 每 5 秒启动一次 `node scripts/runner.js status --json`（子进程，cwd 为仓库根），只读存档并重新计算。该命令不会写 `.runtime/`、不会点击游戏。它与右侧旧快照并排显示，所以即使值守状态异常，也能看见当前存档进度与目标链。
- **上次 tick**：直接读取 `.runtime/status.json`；右侧标题带该文件里 `updated` 的原始时间戳，不会被当作实时结果。
- **tick 状态**：读取 `.runtime/scheduler.json`（由本 TUI 的调度库写入），并检查 PID 是否存活、心跳年龄、`next_run_at` 倒计时；`.runtime/tick.lock` 仅用于显示“tick 执行中/锁已过期”。只有“状态为 running + PID 存活 + 心跳未超过阈值”才显示为运行中；阈值取 `max(2 × interval, 150000 ms)`。`host:"tui"` 时顶栏标注“TUI 托管”。
- **历史与错误**：`.runtime/history.md` 取最近 50 条（首屏显示最后 3 条），`.runtime/fail.json`、`status.json.last_error`、`.runtime/auto_repair.json` 在详情页完整列出。历史上未处理的旧错不会顶到首屏当“当前异常”，但会在 [6] 的摘要和详情里标明。
- **旧目标提醒**：如果实时目标链与上次 tick 的目标链不同，首屏会提示“目标链自上次 tick 后已变化”，右栏仍明确展示旧目标，避免把旧快照错当新目标。

## 刷新与失败处理

- 实时快照每 5 秒刷新（同一时刻只跑一个只读快照，不重叠）；文件状态、心跳年龄和倒计时每秒刷新；`r` 立即请求一次实时刷新。
- 实时读取或解析失败时，不闪空、不退出：保留上一次成功的实时快照，标出失败原因、上次成功时间和“已过期”，同时每 5 秒继续重试；下一次成功自动恢复。右侧上次 tick 快照不受影响。
- 超时（20 秒）、非零退出、输出不是 JSON 都会作为实时读取失败显示在告警和 [6] 的详情里。
- 没有设置目标、没有 scheduler.json、没有 status.json、history.md 为空都属于正常空态，显示对应提示而不是报错退出。

## 按键与鼠标

| 操作 | 作用 |
|---|---|
| `Tab` / `Shift+Tab` | 在六个区域间循环选择（左右镜像属于同一个区域） |
| `1`–`6` | 直接选择对应区域 |
| `Enter` | 打开当前区域的全屏详情 |
| `Esc` | 从详情返回总览 |
| `↑`/`↓`、`j`/`k` | 滚动当前视图（总览或详情） |
| `PgUp`/`PgDn`、`Space`、`b` | 按页滚动；`g`/`Home` 到顶，`Shift+G`/`End` 到底 |
| `←`/`→`、`h`/`l` | 窗口过窄导致总览可横向滚动时左右移动 |
| `r` | 立即刷新实时快照 |
| `q` / `Ctrl+C` | 退出（停止后续 tick，等待当前 tick 收尾） |
| 鼠标左键 | 单击选中区域；再次单击已选中的区域（等价双击）打开详情 |
| 鼠标滚轮 | 在总览或详情中滚动当前视图 |

详情页按顺序显示左右两个来源（实时、上次 tick）的完整内容：动作的完整说明/下一步/阻塞/存档信息，进度页的 25 项技能等级表与完整目标链，目标链页的全部阶段，补给页的全部规则、库存/需求和依赖，历史页的最近 50 条与全部错误/自动修复记录，tick 页的调度器原始状态、告警、心跳、PID 和锁信息。

窗口小于 120×30 时仍优先保留六区摘要；可用高度不足 29 行时总览整页可滚动并提示“窗口过小”，宽度不足 100 列时总览可横向滚动。推荐在 Windows Terminal 中至少使用 120×30。

## 视觉与语言

- 中文为主，保留技能、物品、playbook、supply 的英文 ID；进度同时显示阶段进度与“技能总等级”（仅 25 项技能总等级，不等同于游戏六项总完成度）。
- 跟随终端主题配色，不写死背景色；正常/警告/错误/旧数据用 ANSI 语义色、图标和文字共同表达，不依赖颜色单独区分，不响铃。
- 旧数据、失败读取和“值守已停止”始终带文字标记，不把旧 tick 结果伪装成实时状态。

## 职责边界

- **调度职责**：打开即由 TUI 进程内的调度器立即执行首轮 tick、之后每 60 秒串行启动 `runner.js tick --quiet` 子进程；退出时停止调度并等待当前 tick 子进程收尾；写 `.runtime/scheduler.json`，tick 子进程把 stdout/stderr 追加到 `.runtime/tick.log`。
- **界面读取**：唯一用于查询数据的子进程是 `node scripts/runner.js status --json`；另外只读 `.runtime/` 下的状态/历史/错误文件，锁定文件只做 stat。
- **不做的事**：不修改游戏存档或游戏目录；不修改目标（`set-goals`/`clear-goals` 仍用 CLI）、不执行单轮 `play`、不运行 `repair`、不执行 `scheduler.js start/run`/`stop`（`stop` 仅可清理旧版独立进程，由 CLI 单独处理）。
- **无独立后台**：不再有“关掉 TUI 仍在跑”的值守进程；也不在 TUI 内部使用 Windows 计划任务或外部调度器。

## 代码与回归

| 文件 | 职责 |
|---|---|
| `scripts/tui.js` | CommonJS 入口、Node 版本/终端检查、`--help` |
| `scripts/tui_data.mjs` | 只读状态/历史/锁读取、scheduler 存活判定、只读 `runner status --json` 子进程、5 秒/1 秒刷新服务 |
| `scripts/tui_format.mjs` | 目标链/进度/补给摘要、首屏与详情行组装、告警、CJK 宽度裁剪 |
| `scripts/tui_app.mjs` | `@opentui/core` 渲染树、六区布局、键盘/鼠标/滚动、详情切换、退出等待与终端清理 |
| `scripts/tui_host.mjs` | TUI 托管调度：唯一 owner 预检、启动/停止、等待当前 tick、失败记录 |
| `tests/test_tui.mjs` | 数据判定、失败保留、目标链、历史、无头渲染与键盘/鼠标交互、托管生命周期回归 |

改动 TUI 后运行：

```powershell
npm run test:tui
```

该回归不访问真实存档，也不需要值守运行；判断逻辑通过固定数据验证，界面用 `@opentui/core/testing` 的无头终端验证，托管生命周期使用假 tickRunner 验证且不会点击游戏。调度器库回归在 `node tests/test_planner.js` 中，涉及决策/规则/playbook 的改动仍按仓库要求运行该测试。
