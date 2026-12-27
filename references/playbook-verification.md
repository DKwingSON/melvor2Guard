# 技能级 PlayBook 双重验证记录

规则：每个技能级 playbook 必须通过**两轮真实 MCP 执行**（每轮的启动动作与 stop 动作都成功并校验存档），才可标记为完成。未完成项保持 pending。

| Skill / PlayBook | 状态 | 第 1 轮证据 | 第 2 轮证据 | 备注 |
|---|---|---|---|---|
| Firemaking / `firemaking` | ✅ 2/2 | 01:44:13 `TeakLog` → `Firemaking / Teak Log` OK；01:44:29 stop → 空闲 OK | 01:44:40 `TeakLog` OK；01:44:49 stop → 空闲 OK | 已校准普通/橡/柳/柚木卡片与停止按钮 |
| Astrology / `astrology` | ✅ 2/2 | 01:48:04 `Iridan` → `Astrology / Iridan` OK；01:48:18 stop → 空闲 OK | 01:48:28 `Iridan` OK；01:48:39 stop → 空闲 OK | 已校准第一排 5 个星座与停止按钮 |
| Agility / `agility` | ✅ 2/2 | 01:50:33 `Jump1Easy` → `Agility / Jump 1` OK；01:50:39 stop → 空闲 OK | 01:50:48 `Jump1Easy` OK；01:51:00 stop → 空闲 OK | 已校准跳跃1简单/高级路线与停止 |
| Crafting / `crafting` | ✅ 2/2 | 01:52:55 `HardLeatherChaps` → `Crafting / Hard Leather Chaps` OK；01:53:10 stop → 空闲 OK | 01:53:19 `HardLeatherChaps` OK；01:53:29 stop → 空闲 OK | 皮革盔甲·硬质皮革长裤；缺皮革补给链 |
| Runecrafting / `runecrafting` | ✅ 2/2 | 01:55:12 `ChaosRune` → `Runecrafting / Chaos Rune` OK；01:55:30 stop → 空闲 OK | 01:55:41 `ChaosRune` OK；01:55:49 stop → 空闲 OK | 标准符文·混沌符文；缺符文精华补给链 |
| Herblore / `herblore` | ✅ 2/2 | 01:57:32 `MiningPotionP1A` → `Herblore / Mining Potion P1-A` OK；01:57:40 stop → 空闲 OK | 01:57:49 `MiningPotionP1A` OK；01:58:00 stop → 空闲 OK | 技能药水·采矿药水P1-A；缺原料补给链 |
| Beastcrafting / `beastcrafting` | ✅ 2/2 | 02:01:02 `RabbitFootNecklace` → `Beastcrafting / Rabbit Foot Necklace` OK；02:01:09 stop → 空闲 OK | 02:01:19 `RabbitFootNecklace` OK；02:01:29 stop → 空闲 OK | 野兽配饰·兔脚项链；缺原料补给链 |
| Hunting / `hunting` | ✅ 2/2 | 02:04:13 `WildChicken` → `Hunting / Wild Chicken` OK；02:04:30 stop → 空闲 OK | 02:04:39 `WildChicken` OK；02:04:49 stop → 空闲 OK | 灌木地·野鸡；消耗圈套陷阱（BasicSnare），缺补给链 |
| Hitpoints / hitpoints | ✅ 2/2 | 02:08:00 Combat / Jack O Lantern OK；02:08:19 stop → 空闲 OK | 02:08:30 Combat / Jack O Lantern OK；02:08:49 stop → 空闲 OK | 复用远程战斗流程；不切换装备 |
| Woodcutting / `cutting` | 待双轮复核 | 历史实测（迁移前） | — | 现有 Normal/Oak/Maple 模板，待 MCP 两轮复核 |
| Mining / `mining` | 待双轮复核 | 历史实测 | — | 仅 CopperOre |
| Fishing / `fishing` | 待双轮复核 | 历史实测 | — | DockWaters / WindsweptShores |
| Cooking / `cooking` | 待双轮复核 | 历史实测 | — | Perch / Mackerel / Beef |
| Smithing / `smithing` | 待双轮复核 | 历史实测 | — | CopperBar / CopperArrowtips |
| Fletching / `fletching` | 待双轮复核 | 历史实测 | — | ArrowShaft / HeadlessArrows / CopperArrows / NormalBow |
| Thieving / `thieving` | 待双轮复核 | 历史实测（Herbalist） | — | 已新增 Farmer 训练模板与按动作选择的停止按钮；Farmer 待真实双轮 MCP 复核 |
| Ranged / `ranged` | 待双轮复核 | 历史实测 | — | 动态选怪 + Feathers + stop/equip |
| Attack | 未建 playbook | — | — | manual |
| Strength | 未建 playbook | — | — | manual |
| Defence | 未建 playbook | — | — | manual |
| Magic | 未建 playbook | — | — | manual |
| Prayer | 未建 playbook | — | — | manual |
| Slayer | 未建 playbook | — | — | manual |
| Farming | 未建 playbook | — | — | manual |
| Ranching | 未建 playbook | — | — | manual |
