# ADR-0015 · 游戏内容对象跨域关联（对象↔事项 / 资源）

- 状态：**Accepted**（2026-11-27 用户指示「开始 W1」；v104、后端命令与对象详情关联入口已实现并完成真实桌面闭环验收）
- 日期：2026-11-27
- 依据：`docs/game-workspace/16-游戏内容对象上下文与关联关系规范.md`、`21-游戏内容对象研发生命周期规范.md`、`29-v2.1旧文档修订与实施指令.md` §4
- 关联：[ADR-0014 游戏内容对象注册表](0014-game-content-object-registry.md)、[ADR-0004 迁移红线](0004-migration-redline.md)

## 1. 背景与复用调查

W1 要求「一个对象能追溯公共事项和真实文件」。核对当前代码后的唯一事实来源：

| 事实 | 唯一来源 | 现状 |
|---|---|---|
| 内容对象身份、类型、生命周期、设计字段 | `game_content_objects` + 三类扩展表（v101） | 已有；对象间关系只走 `game_content_edges` |
| 制作事项 | `workspace_items` | 已有；无 `object_id`，不能承载对象身份 |
| 真实文件 | `game_assets` | 已有；登记绝对/项目内相对路径与 `path_exists`，不复制文件 |
| 构建 / 测试记录 | `game_builds` / `game_tests` | 已有；`item_id`、`build_id` 均为弱引用 |
| 公共文件工作区 | 文件浏览服务 | 只提供目录/文件瞬时视图，没有可跨重启引用的文件行 ID |

当前没有对象↔事项、对象↔资源/文件的类型化关联；不能把 Task/Asset/File 塞进 `game_content_edges`（该表两端都是对象复合外键，文档 16 §2.2 明确禁止多态边表）。

复用结论：

- 事项继续由 `workspace_item_*` 创建、改名、完成；对象侧只存关联，不复制标题/状态快照。
- 文件先经 `game_asset_*` 登记为资源，再建立对象↔资源关联；不在对象表或关联表里再存一份路径，避免第二个文件事实源。
- 读模型复用 `workspace_items` 与 `game_assets` 的稳定 ID；路径存在性仍由资源服务/文件系统读取，不在关联表落库。
- 权限与归档门禁复用 `ensure_game_project` 的 `kind = game`、`status = active` 语义。

## 2. 决策

### D1 两张类型明确的关联表，不做多态边表

- `game_content_item_links`：`id`、`project_id`、`object_id`、`item_id`、`role`、`note`、时间。
- `game_content_asset_links`：`id`、`project_id`、`object_id`、`asset_id`、`role`、`note`、时间。
- 两表分别对 `game_content_objects(id, project_id)` 与目标 `(id, project_id)` 建复合外键；跨项目关联在数据库层即失败。
- 目标删除只级联删关联，不删对象；对象/项目删除级联删关联。
- 唯一约束 `(project_id, object_id, item_id)` / `(project_id, object_id, asset_id)` 保证重复关联幂等。

### D2 迁移与索引

- 新增 **v104**（v103 已被小说时间线/场景并行占用，顺延）。纯追加：
  - 为 `workspace_items`、`game_assets` 补 `(id, project_id)` 唯一索引，供复合外键引用；
  - 两张关联表及目标反查索引。
- 不改 v101 表结构，不回填历史对象或事项。
- 两表登记 `BACKUP_TABLES`，恢复顺序排在 `workspace_items`、`game_assets`、`game_content_objects` 之后。

### D3 服务接口

| 命令 | 行为 |
|---|---|
| `game_content_link_list(projectId, objectId, limit, offset)` | 按对象返回事项/资源关联；归档项目可读；分页上限 200 |
| `game_content_link_create(input)` | 事务内校验游戏项目 active、对象未归档、目标同项目存在；重复提交返回既有行 |
| `game_content_link_delete(id)` | 只删关联行；事项、资源登记、外部文件均不删除 |

错误沿用现有 `AppError` 协议，不新建全局错误体系：

| 场景 | 返回 |
|---|---|
| 项目非 game / 已归档 / 对象已归档 | `Validation`，消息说明只读或类型限制 |
| 对象、事项、资源不存在 | `NotFound` |
| 事项/资源属于其他项目 | `Validation`（与现有 `ensure_item_belongs` 口径一致） |
| 重复关联 | 幂等返回既有行，不报冲突 |
| 迁移/外键失败 | 事务回滚，保持原状态 |

### D4 UI 边界

- 对象详情新增「关联事项与文件」区：列表、解除、类型选择、事项/资源选择、角色输入。
- 选择器复用统一 `Select` 与既有 `workspaceItemList` / `gameAssetList` 数据；不新增一级导航、不建画布。
- 归档项目或归档对象隐藏写入口；保存失败保留已选目标与角色输入。
- 不新增「任意文件路径直接关联」：未登记文件必须先走资源模块登记，避免绕过资源安全策略。

### D5 Agent 边界

W1 不注册对象写 operation，也不把关联写入开放给 Agent；只读上下文与交接留到 W6。现有 Agent game 域仍只覆盖 facts/assets/build/test。

## 3. 备选方案

| 方案 | 结论 |
|---|---|
| 给 `workspace_items` 加 `object_id` | 否决：事项与对象是多对多，且会把游戏语义塞进五类工作空间共用表 |
| 给 `game_assets` 加 `object_id` | 否决：一个资源可被多个对象引用，且构建/测试也需要同类关联 |
| 单表 `target_type/target_id` 多态关联 | 否决：数据库无法保证目标外键与项目一致性，文档 16 明确禁止 |
| 复用 `game_content_edges` | 否决：该表只允许对象↔对象，混入异构目标会破坏既有复合外键与语义 |
| **两张类型化关联表** | **采纳** |

## 4. 影响模块与文件清单

| 文件 | 变更 |
|---|---|
| `src-tauri/src/commands/game_content.rs` | v104 DDL；link 返回模型/输入；list/create/delete 实现与薄命令；测试 |
| `src-tauri/src/db/mod.rs` | 登记 `MIGRATION_104` |
| `src-tauri/src/lib.rs` | 注册 3 个 link 命令 |
| `src-tauri/src/commands/backup.rs` | 两表登记 `EXTENDED_TABLES` / `BACKUP_TABLES` |
| `src/workbench/creative/game/types.ts` | `GameContentLink(List)`、目标类型、文案 |
| `src/workbench/creative/game/ipc.ts` | 3 个 IPC 包装 |
| `src/workbench/creative/game/GameContentDialog.tsx` | 详情关联区、事项/资源选择、解除、失败保留输入 |
| `src/workbench/creative/game/game-content.css` | 关联列表与表单样式（语义 Token） |
| `src/workbench/creative/game/GameContentDialog.test.tsx` | 关联展示、添加、失败保留、解除 |

## 5. 测试与验收

已执行：

- `cargo test --lib commands::game_content::tests`：10 passed（新增同项目绑定、幂等、跨项目拒绝、对象/项目归档、目标删除、解除不删实体/文件、全量/快速备份往返、v104 表登记）。
- `vitest run src/workbench/creative/game/GameContentDialog.test.tsx`：12 passed。
- `npm run typecheck`：exit 0。
- 真实桌面：v101 隔离库升级到 v104；对象关联事项与已登记真实文件；`quit_app` 重启后读回 2 条；解除资源关联后事项/资源/对象仍在，原文件存在（SHA256 校验）。截图与命令见 `tmp/acceptance/game-content-w1/evidence.md`（截图 01–11）。

## 6. 回滚条件

- v104 未进入用户库前：删除迁移登记、link 命令与两表 DDL 即可。
- 已进入用户库后：应用层停止写入并保留表；不删已发布迁移、不回退 `user_version`。删除表需单独迁移与备份说明。

## 7. 未做

- 任意未登记文件直连、对象↔构建/测试关联（W5/W3）。
- 对象关联的 Agent 读写 operation（W6）。
- 关联角色的受控枚举、审批与反向导航（后续按真实使用再收窄）。
