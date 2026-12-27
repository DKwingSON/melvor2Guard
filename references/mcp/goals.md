# 目标与保底链

设置或修改目标使用 `melvor_goals_set`。开始前先调用 `melvor_status` 确认当前等级和当前目标。

## 先确认三要素

缺少任何一项都只向用户提问，不写入半截目标：

1. **主练技能**：一次只练一个；用户给了多个就先问先练哪个。
2. **目标等级 `target_level`**：必须高于当前等级，且在游戏允许的等级范围内。
3. **达标后的保底任务 `fallback`**：至少一项，最后必须能长期持续。不要替用户臆造保底。可以这样追问：“练到多少级？达标后保底做什么（持续干某个活 / 维持某条补给 / 再练另一个技能到几级）？”如果保底是再练另一个技能，继续问清它之后的最终保底。

## 保底链格式

`fallback` 是字符串数组，按顺序组成保底链：

- `playbook:<name>`：持续执行某个已有任务，例如 `playbook:cutting:NormalLog`、`playbook:ranged:Feathers`。
- `supply:<Skill>:<rule>`：维持某技能某条补给规则，例如 `supply:Ranged:arrows`；缺料时沿官网配方自动补，达标时待命。
- `skill:<Skill>:<level>`：再练另一个技能到某级；后面必须继续跟下一项，**最后一环只能是 `playbook:` 或 `supply:`**。

示例（直接作为 `fallback` 数组传入）：

- `["playbook:cutting:NormalLog"]`
- `["supply:Ranged:arrows"]`
- `["skill:Fletching:40", "playbook:ranged:Feathers"]`

工具会校验技能名、等级、方案、补给规则和 playbook 是否存在。校验失败时按返回的错误信息向用户确认，不要绕过或改写用户意图。只有用户明确说“直接接管 / 别管现在在干嘛”才把 `interrupt` 设为 `true`。

## 写入前后

- 写入会覆盖旧目标并清空失败计数。
- 写入后先调用 `melvor_preview` 做只读预演，再向用户汇报目标、保底链、当前判定与补给水位。
- 设置目标不会启动或停止脚本值守。用户如果还要求常驻自动执行，再调用 `melvor_scheduler_control(action="start")`；如果只要求单轮真实执行，用 `melvor_tick`。
- 清空目标用 `melvor_goals_clear`；它不会停止脚本值守。要彻底停止自动运行，再调用 `melvor_scheduler_control(action="stop")`。
- 如果用户要求的目标技能/方案/playbook 尚未配置，说明暂不支持，或按仓库的配置维护流程补齐；不要伪造方案。
