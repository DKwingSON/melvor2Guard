---
name: melvor
description: 操作 Melvor Idle 2 脚本值守时使用。所有操作只通过 Melvor MCP 工具（裸名 melvor_*，DSH 中为 mcp__melvor__melvor_*）；遇到目标与保底链、定时汇报、排障等概念不确定时，先调用 melvor_guide 获取流程。
---

# Melvor Idle 2

所有 Melvor 操作都走 MCP 工具，不要通过 shell 调用仓库里的操作脚本。

流程不确定时先调用 `melvor_guide`：`overview`、`goals`、`report`、`troubleshoot`。

用户要求“汇报/报告当前状态”（含新会话直接说“汇报目前的状态”）时，不按普通进度查询自由回答，必须走 `report` 流程：先 `melvor_guide(topic="report")`，再用 `melvor_report_context` 取上下文、必要时用 `melvor_status` 核实，最后用 `melvor_report_save` 保存；最终只输出与已保存内容完全一致的五字段正文。

只读工具可随时调用；真实执行、改目标、启停调度、同步数据只在用户明确要求时调用。
