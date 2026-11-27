# ADR-0016 · 游戏内容对象三态与机制参数化设计表单（W2）

- 状态：**Accepted**（2026-11-27 用户指示「继续任务」；v105、三态保存、机制参数表与真实桌面验收已完成）
- 日期：2026-11-27
- 依据：`docs/game-workspace/14-玩法系统专业工作台设计规范.md` §4/§6、`16-游戏内容对象上下文与关联关系规范.md` §2.2、`21-游戏内容对象研发生命周期规范.md`、`27-游戏工作空间对象级UI页面设计规范.md`、`29-v2.1旧文档修订与实施指令.md` §4
- 关联：[ADR-0014 游戏内容对象注册表](0014-game-content-object-registry.md)、[ADR-0015 跨域关联](0015-game-content-cross-domain-links.md)

## 1. 背景与复用调查

W2 要求「System/Mechanic/Level 专属设计表单：真实保存、单位校验、设计/实现/验证区分」。核对现有实现后的缺口：

| 事实 | 现状 | W2 缺口 |
|---|---|---|
| 对象身份、类型、生命周期、专属字段 | `game_content_objects` + `game_systems` / `game_mechanics` / `game_levels`（v101） | 有字段，但只有单一 `lifecycle_status`，没有设计/实现/验证三态 |
| 对象保存 | `game_content_save` 已带 `expected_revision`、类型白名单、归档只读 | 表单是通用 textarea，缺类型化结构与保存前校验 |
| 机制参数 | `game_mechanics.parameters` 是自由 TEXT | 无 key、类型、单位、默认值、范围，无法做单位/越界校验 |
| 对象详情 | 已有字段、关系、子对象与 W1 关联区 | 无三态摘要、无参数表 |
| 备份 | `BACKUP_TABLES` 已覆盖对象与 W1 关联表 | 新参数表需登记并验证 Full/Quick 往返 |

复用结论：继续使用同一对象注册表与扩展表、同一 `game_content_save/get` 命令和同一详情对话框；不新建第二套对象、事项或文件镜像，不引入独立参数编辑页面。

## 2. 决策

### D1 三态加在对象注册表，与 lifecycle 正交

`game_content_objects` 增加：

| 列 | 枚举 | 默认 |
|---|---|---|
| `design_status` | `draft` / `review` / `approved` | `draft` |
| `implementation_status` | `not_started` / `in_progress` / `implemented` | `not_started` |
| `verification_status` | `not_tested` / `passed` / `failed` / `waived` | `not_tested` |

- 三态是通用对象状态，不放进三类扩展表，避免每种类型重复实现。
- 三态不替代 `lifecycle_status`：后者表示对象是否在用/归档，前者表示研发事实；界面分开显示，不生成单一完成度。
- 更新时缺省字段保留原值；新建取默认值；三态分别校验枚举。归档对象仍不可写。

### D2 机制参数单独建表，保留旧文本

新增 `game_mechanic_parameters`：

- 身份：`id`、`project_id`、`object_id`，对象 `(object_id, project_id)` 复合外键；对象/项目删除级联删参数。
- 稳定键：`param_key`，`UNIQUE(project_id, object_id, param_key)`，小写字母开头，只含小写字母、数字、下划线。
- 设计值：`display_name`、`value_type`、`unit`、`default_value`、`min_value`、`max_value`、`formula`、`design_reason`、`verification_criteria`、`sort_order`。
- 类型枚举：`number` / `integer` / `seconds` / `frames` / `percent` / `boolean` / `text`。
- 单位规则：seconds→`s`，frames→`frame`，percent→`%`；number/integer 必须非空且 ≤16 字符；boolean/text 必须为空。
- 数值规则：有限数字；integer/frames 必须整数；seconds/frames 非负；percent 0–100；默认值必须落在 min–max，min ≤ max。
- 保存按 key 原位更新：已有 key 保留 id，新增 key 插入，未提交的旧 key 删除；显式空数组清空，缺省表示不修改。
- 旧 `game_mechanics.parameters` 文本保留并展示为「历史参数文本」，不强制回填；结构化参数是新的设计事实来源。

### D3 复用既有保存/详情命令，不新增参数 CRUD 命令

- `game_content_save` 扩展可选 `designStatus` / `implementationStatus` / `verificationStatus` 与 `parameterRows`；仍走原事务、revision 与归档校验。
- `game_content_get` 返回 `parameters`（仅 mechanic 有值），详情页一次读取，不增加列表查询。
- 前端 `gameContentSave` 包装同步扩展类型；不新增 IPC 命令，避免 W2 产生第二套写入协议。
- 非 mechanic 提交非空参数行返回 `Validation`；非法单位/范围/重复 key 在事务写入前拒绝，保留原对象与旧参数。

### D4 UI：现有对话框内做类型化表单与三态/参数展示

- 新建/编辑表单顶部显示「系统设计 / 机制设计 / 关卡设计」说明；三类继续复用各自字段分组。
- 表单增加三个独立 `Select`：设计、实现、验证；默认值与后端一致，保存后由详情返回刷新。
- 机制表单增加参数行编辑器：key、显示名、类型、单位、默认值、最小值、最大值、公式、设计理由、验证标准；可增删行，切换类型自动带出 s/frame/%，并清空 boolean/text 的范围。
- 详情标题下显示三态 chip；机制详情增加参数表，展示单位、默认值、范围、公式、设计理由与验证标准。
- 前端在提交前做同口径单位/范围校验，失败时保留全部输入并显示 `gc-alert`；后端仍是权威校验。
- 归档项目/对象隐藏写入口；不新建对象级页面/Tab，也不引入画布。

### D5 迁移与备份

- 新增 **v105**（v104 之后追加）：三条 `ALTER TABLE ... ADD COLUMN` + `game_mechanic_parameters` 表与对象反查索引。
- 纯追加，不改 v101/v104 已发布列；旧对象由默认值获得三态，旧参数文本原样保留。
- `game_mechanic_parameters` 登记 `BACKUP_TABLES`：序号 666，依赖 `workspace_projects`、`game_content_objects`、`game_mechanics`；Full/Quick 往返需保留参数行。

## 3. 备选方案

| 方案 | 结论 |
|---|---|
| 用一个 `completion` 百分比/单一状态 | 否决：设计定稿不等于已实现或已验证，会丢失研发事实 |
| 三态放三类扩展表 | 否决：三类共用状态，重复列与迁移成本高 |
| 参数继续存 TEXT/JSON | 否决：无法做单位、范围、默认值校验，也无法稳定按 key 更新 |
| 参数单独做 CRUD 命令与页面 | 否决：W2 只需对象内设计表单；独立协议会增加 revision/归档不一致风险 |
| 把旧 `parameters` 文本强制迁移成参数行 | 否决：旧文本无结构，自动解析会伪造事实；保留并标注历史 |
| **注册表三态 + 参数表 + 原 save/get 扩展** | **采纳** |

## 4. 影响模块与文件清单

| 文件 | 变更 |
|---|---|
| `src-tauri/src/commands/game_content.rs` | v105 DDL；对象 DTO 三态；参数 DTO/输入/校验/原位更新；详情参数读取；测试 |
| `src-tauri/src/db/mod.rs` | 注册 `MIGRATION_105` |
| `src-tauri/src/commands/backup.rs` | `game_mechanic_parameters` 登记 `EXTENDED_TABLES` / `BACKUP_TABLES` |
| `src/workbench/creative/game/types.ts` | 三态/参数类型、选项、标签、前端校验 |
| `src/workbench/creative/game/ipc.ts` | `gameContentSave` 三态与 `parameterRows` |
| `src/workbench/creative/game/GameContentDialog.tsx` | 类型化表单、三态编辑器、参数表、详情 chip/参数列表 |
| `src/workbench/creative/game/game-content.css` | 三态、参数编辑与展示样式 |
| `src/workbench/creative/game/GameContentDialog.test.tsx` | 三态/参数展示、保存、单位错误阻止提交 |
| `src/lib/featureCatalog.ts` | `create.game` 能力与验收条件同步 |
| `docs/game-workspace/04/09/14/16/27`、`00`、`README`、`docs/adr/README.md` | 数据字典、路线图、规范实施状态与索引 |
| `tmp/acceptance/game-content-w2/` | 真实桌面验收证据（不提交） |

## 5. 验证

- Rust：`commands::game_content::tests` 11 passed，覆盖三态往返、参数单位 `秒→s` / `帧→frame`、按 key 原位更新、删除未提交行、非法单位/越界/重复 key/非 mechanic 拒绝、v105 表与备份登记、Full/Quick 参数往返与项目删除级联。
- 前端：`GameContentDialog.test.tsx` 15 passed，覆盖三态/参数展示、机制表单提交单位化参数行、非法单位阻止提交并保留输入。
- 类型检查：`npm run typecheck` exit 0。
- 真实桌面：v104 库启动后经 v105（同链并行小说 v106 一并应用，磁盘 `user_version=106`）升级；对象详情显示三态与参数表；机制保存秒单位参数后重启 revision 3 仍存在；非法单位在 UI 与直接 IPC 均被拒绝；系统/关卡表单标题与字段走查；证据见 `tmp/acceptance/game-content-w2/evidence.md`。

## 6. 回滚与兼容

- 回滚 UI/服务：停止提交三态与 `parameterRows`，旧客户端缺省字段即保留原值；v105 表和列可保留不用。
- 回滚迁移：SQLite 删除列需重建表；本工作包不做破坏性回滚，恢复应使用包含新表的备份。
- 兼容：v104 旧库启动自动加列/建表；旧参数文本继续读取；现有 `game_content_save` 调用不传新字段时行为不变。

## 7. 未做 / 边界

- 参数变更记录、版本对比、影响分析与设计/实现差异视图归 W4。
- 观察值回流、引擎运行时采集、帧率绑定换算未接入。
- 参数与角色/关卡的类型化关联、参数组/难度曲线未做。
- 对象级独立页面/Tab、画布与可视化编辑器不在 W2。
- Agent 写三态/参数未注册 operation；仍只读先行，留 W6。
