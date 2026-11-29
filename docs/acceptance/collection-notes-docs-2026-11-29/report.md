# 快速收集与笔记工程文档第一阶段审核报告

- 日期：2026-11-29（UTC+8）
- 仓库：`D:\Develop\task_dock`，分支 `main`
- 范围：快速收集（Quick Capture / Capture Inbox）与笔记（Notes）的工程文档体系
- 审核方式：真实源码/测试/迁移/备份规则核对 + 文档交叉检查 + `npm run docs:check`
- 结论：**第一阶段文档门禁 PASS（仅代表文档可进入第二阶段；不代表功能已实现/已验证）**
- 说明：本报告不替代用户最终验收；未取得运行态/Rust 专项证据的项在本报告与矩阵中保持「未验证/未取得结果」。

## 1. 文档目录

### 1.1 新增

| 路径 | 作用 |
|---|---|
| `docs/collection/ARCHITECTURE.md` | 收集与笔记总体架构、数据流、多窗口、作用域、依赖边界 |
| `docs/collection/CAPTURE_DATA_MODEL.md` | 三张捕获表真实 DDL、索引、备份、兼容、扩展 |
| `docs/collection/CAPTURE_LIFECYCLE.md` | 三状态机、转换/投递/删除边界、幂等 |
| `docs/collection/CAPTURE_INTERACTIONS.md` | 布局、空态矩阵、事件刷新、转换反馈、Token/响应式 |
| `docs/collection/CAPTURE_SEARCH_AND_FILTER.md` | 搜索字段、筛选、分页、定位越页、性能 |
| `docs/collection/CAPTURE_INTEGRATION.md` | 任务/笔记/暂存/剪贴板/全局搜索/MCP/移动端/备份 |
| `docs/collection/CAPTURE_TESTING.md` | 测试分层、场景、命令、证据标准 |
| `docs/notes/README.md` | 笔记模块索引、三条硬边界、范围 |
| `docs/notes/ARCHITECTURE.md` | 笔记分层、数据流、生命周期、调用链、安全 |
| `docs/notes/DATA_MODEL.md` | `notes` 真实 schema、索引、弱关联、备份、兼容 |
| `docs/notes/EDITOR_DESIGN.md` | 布局、字体、Markdown 子集、预览、属性区、响应式 |
| `docs/notes/AUTOSAVE_AND_CONFLICTS.md` | 700ms 防抖、队列、revision、草稿恢复、冲突时序 |
| `docs/notes/SEARCH_AND_PAGINATION.md` | LIKE 搜索、50/页、总数、新建一致性、定位 |
| `docs/notes/NOTE_TEMPLATES.md` | 模板接口、追加语义、失败行为 |
| `docs/notes/NOTE_RELATIONSHIPS.md` | 任务/现场/来源/Agent/移动端/备份边界 |
| `docs/notes/CAPTURE_CONVERSION.md` | 转笔记字段映射、幂等、原记录保留 |
| `docs/notes/NOTE_TESTING.md` | 测试分层、场景、命令、证据 |
| `docs/notes/ACCEPTANCE_MATRIX.md` | 笔记验收矩阵与状态口径 |
| `docs/acceptance/collection-notes-docs-2026-11-29/report.md` | 本报告 |

### 1.2 修改（复用既有，不重复造册）

| 路径 | 改动 |
|---|---|
| `docs/collection/README.md` | 增加 2026-11-29 专题索引；明确原始记录保留、目标 IPC |
| `docs/collection/CAPTURE_INBOX.md` | 补事件刷新、空态矩阵、转换反馈、搜索目标、状态边界 |
| `docs/collection/ACCEPTANCE_MATRIX.md` | 追加 2026-11-29 专项矩阵，不改历史结论 |
| `docs/ARCHITECTURE.md` | §11/§12 补附件 v80、事件刷新现状、笔记边界与专题链接 |
| `docs/README.md` | 增加笔记模块入口 |

### 1.3 未新建（已覆盖）

- `CAPTURE_ATTACHMENT.md`：附件状态机/落盘/清理已由 `DATA_LIFECYCLE.md` 完整覆盖，不重复。
- `QUICK_CAPTURE` 细节：窗口生命周期、语音、隐私已由 `QUICK_CAPTURE.md` + `docs/quick-capture/README.md`
  覆盖，新文档只链接。
- `CAPTURE_INBOX` 现有入口/动作保持原文档，增补而非重写。

## 2. 当前真实架构（已还原）

```text
capture WebView（640×360，Ctrl+Shift+Space / 托盘）
  → CaptureApp（草稿/类型/附件/client_id）
  → bridge.quickCaptureSubmit
  → Rust quick_capture_submit（单事务：client_id 查重 → items → task/todo 建任务 → 附件转移 → 删草稿）
  → quick-capture-created（kind/id/task_id/status）
  → 主窗 App.tsx 当前无条件 useCaptureStore.load()

收集与暂存 / inbox
  → CaptureInboxPanel → useCaptureStore（load/loadMore/筛选）
  → quick_capture_list(status,limit,offset) + quick_capture_state
  → 转任务 / 转笔记 / 转暂存 / 标记 / 删除

notes 子页
  → NotesPanel + NoteEditor → useNotesStore（当前直接 invokeCommand）
  → notes_list/get/create/update/set_flags/set_task/set_workspace/delete/templates/convert_capture
  → notes 表（v25），revision CAS，LIKE 搜索，limit 50/最大 200
```

关键事实：

- 捕获状态只有 `inbox|handled|converted`；转笔记/转暂存不改状态、不删原记录。
- 收集箱列表无搜索、无 `kind` 后端过滤；类型筛选是客户端对已加载条目过滤。
- 主窗事件刷新总是完整 `load()`；工作台未订阅该事件。
- 笔记 `workspace_id` 是 `workspace_snapshots`，不是项目 ID；无 `project_id`/标签/附件/笔记链接。
- 笔记前端固定 `LIST_LIMIT=100`，无 `loadMore`/真实总数；新建在搜索/筛选下只选中不插入列表。
- 笔记正文当前 `--font-mono`，无 Markdown 预览。
- 笔记 Store 未走 `bridge.ts`，是既有偏差；本任务不改共享 bridge。
- MCP 只有笔记工具，无捕获工具；移动端 capture 仅同步 `inbox`，note 关系字段不下发。
- 附件文件不入备份；ADR 0024 仍 Proposed。

## 3. 关键技术决策

| 决策 | 结论 | 理由 |
|---|---|---|
| 是否为收集箱新增 5 种处理状态 | **不新增**，保留三状态 | `converted+task_id` 表达转任务；`notes.source_capture_id` 表达转笔记；转暂存可多次且无来源列，单状态无法表达；避免迁移/历史数据破坏 |
| 是否新增投递记录表 | 本轮不做，登记 future | 多目标审计需求存在但非本轮；不把建议写成已实现 |
| 收集箱搜索 | 扩展现有 `quick_capture_list` 可选 `kind/query`，SQL 过滤 | 不新增表/迁移；向后兼容；类型计数仍按已加载标注 |
| 事件刷新 | 保留单一 `quick-capture-created`，Store 增加按可见性分级动作 | 不新增第二套事件总线；主窗/工作台各自注册同一事件 |
| 笔记分页 | 50/页 + `loadMore` + 新只读 `notes_count` | 100 不是全部；不能简单放大固定值；总数与列表分离 |
| 新建笔记一致性 | 新建前清空 query/filter，复位 all，再插入列表 | 保证「编辑器打开的一定在列表可见」；不伪造不匹配项 |
| 编辑器 | textarea + 安全 Markdown 预览；正文 sans，代码 mono；阅读宽度 760 | 不引入块编辑器/新依赖；不破坏输入法/撤销/revision |
| 标签/分类/项目/附件/笔记链接 | 本轮不做 | 需新表/迁移/UI/备份，超出范围；不得用 workspace 冒充 project |
| 批量操作 | 本轮不做 | 需要部分失败/事务语义；先做单条可靠 |
| 草稿恢复安全 | 目标给草稿加 revision 基线；旧版本不自动覆盖 | 当前崩溃草稿可能静默覆盖他人新内容，必须让用户选择 |
| 附件备份 | 不实施 | ADR 0024 Proposed；不改 MANIFEST_VERSION/恢复流程 |

## 4. 数据模型（真实）

| 表 | 版本 | 关键字段/约束 | 状态 |
|---|---|---|---|
| `quick_capture_items` | v17 | `client_id` 唯一；`kind` 五值；`status` 三值；`(status,created_at)`、`task_id` 索引 | 已存在 |
| `quick_capture_draft` | v17 | 单行 `id='active'`；kind/content/updated_at | 已存在 |
| `quick_capture_attachments` | v80 | `owner_kind draft/item` + CHECK；position；相对 path；8 张/12MiB/4096/16.7MP | 已存在 |
| `notes` | v25 | `title/content/pinned/favorite/task_id/workspace_id/source_capture_id/revision`；source 部分唯一；task/workspace SET NULL | 已存在 |

本次建议修改：

- 无数据库迁移。
- 计划新增只读 `notes_count`、`quick_capture_count`、`quick_capture_get`（IPC，不改表）。
- 计划给 localStorage 草稿增加 `revision`（前端结构，不入库）。
- 未来扩展：投递关系表、标签、项目、笔记附件、笔记链接、FTS（均未实施）。

## 5. 开发任务拆分（第二阶段）

### 5.1 快速收集

1. Store 增加 `refreshAfterCreated()`，按 `tab/collectionSub/lite` 分级；主窗/工作台注册同一事件。
2. `quick_capture_list` 增加 `kind/query`；必要时 `quick_capture_count`；类型筛选改后端。
3. 空态矩阵：真真空/无未处理有历史/类型无结果/搜索无结果/错误。
4. 转换反馈：转任务「查看任务」、标记「查看全部」；转笔记/暂存已有「查看」保留。
5. 全局定位越页：`quick_capture_get` + 列表插入 `locateOnly`。
6. 测试：CT-01..CT-20 中本期项。

### 5.2 笔记

1. Store：`NOTES_PAGE_SIZE=50`、`total/loadingMore/hasMore/loadMoreError`、`loadMore`、`notes_count`。
2. 新建复位 query/filter，插入列表，更新现有测试预期。
3. 草稿增加 revision；旧版本/无版本不自动保存，进入用户选择。
4. 编辑器：sans 正文、760 阅读宽度、编辑/预览、安全 Markdown、来源捕获展示。
5. 定位越页：`notes_get` + 摘要插入 `locateOnly`。
6. 测试：NT-01..NT-24 中本期项。

### 5.3 收尾

- `pnpm vitest` 定向；`pnpm typecheck`；`pnpm build`；必要 Rust 定向。
- 运行态 UI：720/960/1200/1440/1920 + 125% DPI；截图/日志。
- 回写文档与矩阵；输出第二阶段报告。

## 6. 风险

| 风险 | 等级 | 缓解 |
|---|---|---|
| 收集箱搜索改 SQL 后与类型计数口径不一致 | P2 | UI 标注「按已加载/搜索结果」；不冒充全量 |
| 工作台/主窗双监听导致重复刷新 | P2 | 每个 WebView 只注册一次；Store 代数去重；不新增总线 |
| 笔记分页与自动保存/选中竞争 | P1 | `listSeq` 保护；切换/保存沿用现有队列；测试覆盖 |
| 草稿 revision 改造破坏旧草稿恢复 | P1 | 旧结构无 revision 视为「需选择」，不自动覆盖；迁移测试 |
| Markdown 渲染 XSS/远程图片泄露 | P1 | React 节点渲染、转义 HTML、只允许 http(s)、不加载图片 |
| 新建复位筛选改变用户预期 | P2 | 明确 Toast；测试固化；文档写死规则 |
| Rust 测试编译超时/资源争用 | P2 | 定向单过滤串；记录未取得结果；不终止他人进程 |
| 运行态 DPI/宽度证据不足 | P1 | 第二阶段必须真机检查；jsdom 不冒充 |
| 覆盖其他 Agent 未提交改动 | P1 | 精确路径 add；不碰 FilePane/locales/dist/tmp 他人内容 |
| 附件备份误升级 | P1 | 本轮不改 MANIFEST_VERSION/恢复；ADR 0024 保持 Proposed |

## 7. 验收标准

- 文档门禁：`npm run docs:check` 0 error；本报告 §8 全部 PASS。
- 代码门禁：定向 Vitest 全绿；`pnpm typecheck` 0 error；`pnpm build` 成功；受影响 Rust 测试通过或明确 BLOCKED。
- 行为门禁：原始捕获保留、client_id 幂等、转笔记幂等、revision 冲突不静默覆盖、附件不随转换。
- UI 门禁：720/960/1200/1440/1920 + 125% DPI 无截断/溢出/按钮挤压/滚动失效/弹层越界；
  复用 Token/组件，无局部覆盖全局。
- 文档回写：接口/状态/空态/测试矩阵变更同步；未实现项不得写成已实现。

## 8. 第一阶段门禁检查

| 检查项 | 结果 | 证据 |
|---|---|---|
| 当前真实架构已还原 | PASS | §2 + 源码核对 |
| 已实现/计划功能区分 | PASS | 各文档「当前/目标/未实施」表 |
| 数据模型与接口契约完整 | PASS | CAPTURE_DATA_MODEL / notes DATA_MODEL |
| 捕获生命周期完整 | PASS | CAPTURE_LIFECYCLE |
| 笔记生命周期完整 | PASS | notes ARCHITECTURE / AUTOSAVE |
| 自动保存与冲突规范 | PASS | AUTOSAVE_AND_CONFLICTS |
| 搜索与分页设计 | PASS | 两篇 SEARCH 文档 |
| UI 布局与交互规范 | PASS | CAPTURE_INTERACTIONS / EDITOR_DESIGN |
| 跨模块数据关系 | PASS | CAPTURE_INTEGRATION / NOTE_RELATIONSHIPS |
| 安全与数据可靠性风险 | PASS | §6 + 各文档安全段 |
| 测试与验收标准 | PASS | CAPTURE_TESTING / NOTE_TESTING / 两矩阵 |
| 文档间无矛盾 | PASS（本轮修正了 notes 默认标题、bridge 偏差、v80 附件等） | 交叉检查 + docs:check |
| 本次范围/不范围明确 | PASS | README 范围表 + §3 |

`npm run docs:check`：460 个 Markdown、1261 本地链接、0 broken、0 error；34 条历史归档 warning
（`docs/V05_ROUND2_ACCEPTANCE.md`，不阻断当前门禁）。

## 9. 未决事项

| 事项 | 处理 |
|---|---|
| 是否本轮实施收集箱批量操作 | 否，登记 future；用户如要求可单独立项 |
| 是否本轮实施标签/项目/附件/笔记链接 | 否，需迁移与独立设计 |
| 附件备份 ADR 0024 | 保持 Proposed，本轮不动 |
| 笔记 Store 迁移到 bridge | 技术债，需共享文件协调，单独立项 |
| 运行态 UI 证据 | 第二阶段执行，当前未验证 |
| Rust 笔记测试结果 | 当前未取得；第二阶段重跑并记录 |
| 用户是否另行指定审核人 | 未指定；本报告为主 Agent 内部门禁，不替代用户验收 |

## 10. 结论

第一阶段文档体系完成并通过内部一致性门禁，**允许进入第二阶段**。但：

- 本阶段未修改任何业务源码/CSS/配置/数据库结构/测试。
- 本阶段未产生运行态 UI 证据；所有功能项在矩阵中仍为「未验证」。
- 第二阶段不得偏离本报告 §3/§4 的契约；若源码与文档冲突，先改文档并重新审核，再改代码。
