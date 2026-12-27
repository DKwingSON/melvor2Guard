---
name: melvor
description: 操作 Melvor Idle 2 脚本值守时使用。所有操作只通过 Melvor MCP 工具（裸名 melvor_*，DSH 中为 mcp__melvor__melvor_*）；遇到目标与保底链、定时汇报、排障等概念不确定时，先调用 melvor_guide 获取流程。
---

# Melvor Idle 2

所有 Melvor 操作都走 MCP 工具，不要通过 shell 调用仓库里的操作脚本。

流程不确定时先调用 `melvor_guide`：`overview`、`goals`、`report`、`troubleshoot`。

只读工具可随时调用；真实执行、改目标、启停调度、同步数据只在用户明确要求时调用。
