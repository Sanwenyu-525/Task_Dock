# ADR-0017 · 工程实现引用与 I0/I1 工具定位（W3 轻量切片）

- 状态：**Accepted（部分实现边界，2026-11-27）**；真实桌面验收见 §5
- 日期：2026-11-27
- 依据：`docs/game-workspace/22-游戏工程实现绑定与外部工具衔接架构.md`、`21-游戏内容对象研发生命周期规范.md`、`16-游戏内容对象上下文与关联关系规范.md` §2.2、`27-游戏工作空间对象级UI页面设计规范.md`、`29-v2.1旧文档修订与实施指令.md` §4
- 关联：[ADR-0015 跨域关联](0015-game-content-cross-domain-links.md)、[ADR-0016 三态与参数](0016-game-content-design-forms.md)

## 1. 背景与复用调查

W3 要求「工程实现引用与 I0/I1 工具定位」，退出闸门是「从对象打开真实授权文件，失效可识别并能回到同一对象」。核对现有能力：

| 事实 | 现状 | W3 缺口 |
|---|---|---|
| 对象↔资源 | W1 `game_content_asset_links` 已有稳定关联 ID、角色/备注、归档只读、幂等创建、解除不删资源 | 没有工程实现类型（源码/配置/场景/资产），详情没有打开入口 |
| 文件身份 | `game_assets` 持路径、类型、存在状态；支持项目内/外文件登记 | 不复制第二套路径；W3 只需把资源解释为工程实现引用 |
| 打开文件 | `fs_open` 已有受保护目录校验、绝对路径校验与系统默认程序启动 | 没有对象范围入口；不能从对象校验后打开 |
| 版本/提交 | 设计版本 W4 未落地 | W3 不伪造 `designVersionId` |

复用结论：**I0/I1 轻量切片不新增 schema**，复用 `game_content_asset_links` + `game_assets` 作为唯一文件事实源；新增命令层只增加类型语义、列表、解析与打开。等 W4 设计版本、提交引用、配置工具/观察值需要独立字段时，再评估专用表。

## 2. 决策

### D1 工程实现类型编码在保留角色前缀，用户角色放 note

- 机器角色固定为 `impl:source` / `impl:config` / `impl:scene` / `impl:asset`。
- 用户可读角色（如「闪避状态机」）存同一行 `note`，不混进机器前缀。
- W1 普通关联列表排除 `impl:%`，普通关联创建拒绝 `impl:` 角色，也不能占用已被实现引用占用的资源。
- 同一对象+资源+类型重复提交幂等；同一资源已被普通关联或其他实现类型占用时返回 `Validation`，不静默覆盖。
- 这是 I0/I1 的兼容做法。代价：同一资源在同一对象下只能有一个实现类型；提交/外部对象引用不在本切片。

### D2 类型与打开范围

- 类型：`source`（程序源码）、`config`（配置）、`scene`（场景文件）、`asset`（资产文件）；全部指向已登记 `game_assets`。
- 解析 `resolve`/`refresh` 只重新 stat 现有路径并返回 `available` / `missing` / `unknown`；不修改引用或资源登记，不把观察值当设计事实。
- 打开先校验项目为 game、对象仍存在，再校验绝对路径、受保护目录与文件存在；调用系统默认程序。
- 返回 `launched=true` 只表示启动请求已提交，不宣称外部程序执行成功或文件内容已验证。
- `provider=game_asset`、`source=manual`；`designVersionId=null`，界面明确「未绑定设计版本」。

### D3 UI

- 对象详情在 W1「关联事项与文件」前增加「工程实现」区。
- 列表显示类型、资源名、资源类型、路径、文件状态、角色、未绑定设计版本；文件存在时可打开，缺失时打开禁用并显示「文件缺失」。
- 提供刷新文件状态；移除只删引用行，保留资源登记与外部文件。
- 添加表单复用既有资源选择器：类型、已登记资源、可选角色；不引入路径手填、不新建页面/Tab。
- 归档项目/对象只读；不渲染写入口。

## 3. 备选方案

| 方案 | 结论 |
|---|---|
| 新建 `game_implementation_refs` 表与独立 CRUD | 暂缓：当前字段不足，且会与 W1 文件事实双写；待设计版本/提交/观察值需要结构化列时再建 |
| 直接存绝对路径到对象边表 | 否决：产生第二文件身份，绕过 `game_assets` 状态与备份 |
| 用 `game_assets.kind` 直接表示实现类型 | 否决：资源类型是文件形态（image/model/scene/config），不等于研发角色（源码/配置/场景/资产） |
| 打开动作返回“成功”并前台跳转 | 否决：无法证明外部程序已执行，也会丢失当前对象上下文 |
| **复用 W1 关联 + 保留角色前缀 + 对象范围打开** | **采纳（I0/I1）** |

## 4. 影响模块

| 文件 | 变更 |
|---|---|
| `src-tauri/src/commands/game_content.rs` | W3 DTO/校验/list/create/delete/resolve/open；W1 列表过滤保留前缀；测试 |
| `src-tauri/src/commands/file_workspace.rs` | `protected_dirs` 提升为 `pub(crate)`，供对象范围打开复用保护边界 |
| `src-tauri/src/lib.rs` | 注册 6 个 W3 IPC 命令 |
| `src/workbench/creative/game/types.ts` | 实现引用类型、选项、标签 |
| `src/workbench/creative/game/ipc.ts` | list/create/delete/resolve/refresh/open 包装 |
| `src/workbench/creative/game/GameContentDialog.tsx` | 工程实现区、添加、打开、缺失禁用、移除、刷新 |
| `src/workbench/creative/game/game-content.css` | 实现引用列表与状态样式 |
| `src/workbench/creative/game/GameContentDialog.test.tsx` | 显示/打开/缺失禁用/添加/归档只读 |
| `docs/game-workspace/09/16/27/00/README`、`docs/adr/README.md`、`featureCatalog` | 实施状态与能力同步 |
| `tmp/acceptance/game-content-w3/` | 真实桌面验收证据（不提交） |

## 5. 验证

- Rust：`commands::game_content::tests` 13 passed（含 W3 复用/边界与 Full/Quick 备份往返）。
- 前端：`GameContentDialog.test.tsx` 18 passed（含显示、打开、缺失禁用、添加、归档只读）。
- 类型检查：`npm run typecheck` exit 0。
- 真实桌面：从 W2 库（`user_version=106`）在对象详情添加源码/配置两个真实文件；点「打开」由 Typora 打开 `dodge_config.json`，关闭外部应用后仍停留闪避机制 revision 3；移走文件刷新为「文件缺失」且打开禁用，后端 `open` 返回 `NOT_FOUND`；恢复文件后可用；移除引用后资源登记与外部文件保留；重启后 `list` 读回 `source/available/role=闪避状态机`。证据见 `tmp/acceptance/game-content-w3/evidence.md`。

## 6. 回滚与兼容

- 回滚 UI/命令：停止调用 W3 命令即可；`impl:%` 行会从普通关联列表隐藏，需要恢复时按行改回普通角色或删除。
- 不新增表/迁移，旧库无需升级；W1 普通关联行为不变。
- 备份：W3 行就是 `game_content_asset_links` 行，沿用 W1 备份登记；不新增备份规则。

## 7. 未做 / 边界

- `commit` / `external_object` 引用、提交哈希校验与外部对象探测未做。
- 设计版本绑定、实现差异、观察值回流、参数变更记录归 W4/后续。
- 配置化工具（引擎/IDE 可执行路径、参数模板）未做；I1 只使用系统默认程序。
- 引用级 revision/乐观锁未做；移除采用 W1 的幂等删除语义，冲突由详情刷新兜底。
- 同一对象+资源只能有一个实现类型；需要一资源多角色时再升级专用表。
- Agent 写实现引用未注册 operation，仍只读先行。
