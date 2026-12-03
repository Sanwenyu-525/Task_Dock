# 知识库工作台专项整改（CAP-KB-IMPLEMENTATION）验收证据

- 时间：2026-12-01（Asia/Shanghai）
- 基线：`main@44c6cc4`（工作区存在其他任务未提交改动，见 §2）
- 设计基线：[10-知识库工作台专项设计与实施规范](../../TaskDock_AI能力中心工程文档体系/10-知识库工作台专项设计与实施规范.md)
- 执行提示词：[11-知识库工作台专家开发执行提示词](../../TaskDock_AI能力中心工程文档体系/11-知识库工作台专家开发执行提示词.md)
- 结论：**BLOCKED（全局构建/原生验收）**；知识库专项实现与定向测试已完成，详见 §6。

## 1. 本轮范围

- 修复知识库三栏布局、空详情列、折叠恢复、嵌套按钮。
- 拆分普通列表与全文检索；检索支持分页、去重、匹配类别文案。
- 复用文件工作区安全预览能力，新增数据库正文阅读器。
- 新增只读文档分块 IPC 与诊断分块列表。
- 补充响应式步骤式导航、空/加载/错误状态与专项测试。
- 不修改 Skill/MCP/上下文/配方、全局导航、数据库迁移和检索算法。

## 2. 工作区与文件所有权

`git status --short` 显示大量其他任务改动。与本任务相关的独占文件：

- 前端：`src/components/capability/KnowledgeSection.tsx`、`knowledge/{KbNavColumn,DocListColumn,DocDetailColumn,ImportDialog,LinkPickerField,shared,knowledge.css}`；
- 新增：`knowledge/{KnowledgeDocumentReader,KnowledgeChunkList}.tsx` 及对应测试；
- 契约：`src/lib/bridge.ts`、`src/lib/contracts/models/knowledge.ts`；
- 后端：`src-tauri/src/capability/{knowledge.rs,commands.rs}`、`src-tauri/src/lib.rs`（仅新增命令注册）；
- 文案：`src/locales/{zh-CN,en-US}/capability-knowledge.ts`；
- 文档：`docs/ai-capability-center/TaskDock_AI能力中心工程文档体系/{03,09,README,10,11}`；
- 本报告与截图：`docs/ai-capability-center/验收证据/2026-12-01/`。

`src-tauri/src/lib.rs` 在任务开始前已有他人 3 行改动（nav favicon / component-library 命令），本轮只追加 `capability_document_chunks` 注册，未触碰他人行。

## 3. 实现摘要

- `KnowledgeSection`：`searchDraft` 与 `activeSearchQuery` 分离；新增 `selectKnowledgeBase`、`closeDocDetail`、`clearSearch`、`loadMoreSearch`；详情响应检查 `mounted + detailGen`；列表分页用 ref 防止过期闭包；窄屏 `mobilePane`。
- `KbNavColumn`：选择/收藏/恢复为兄弟按钮，无嵌套 button；列表错误不再伪装成空库。
- `DocListColumn`：输入不触发列表；Enter/按钮提交检索；检索模式隐藏状态筛选并提示只覆盖已索引文档；rank 显示匹配类别；普通分页与检索分页独立。
- `DocDetailColumn`：内容/诊断/关联三 Tab；只有选中文档时父级渲染详情 slot；加载/失败不显示旧正文。
- `KnowledgeDocumentReader`：复用 `parseMarkdown/FileMarkdownView`、`buildJsonTree/JsonTreeView`、`parseCsvText/CsvTableView`、`codeHighlight/tokenRender`、`previewKind`；不读磁盘、不执行 HTML、外链只走 `openExternalUrl`。
- `KnowledgeChunkList`：诊断 Tab 按需加载，offset/limit 分页、追加去重、切换文档失效旧请求、失败保留已加载块、命中偏移按字符范围标记。
- 后端：`get_document_chunks_impl` 使用 `db.with_read()`，JOIN 三表并复用 `project_doc_visibility`，count/page 同谓词，`ORDER BY ordinal ASC`，limit clamp 1..=100；只读不写。
- 契约核对：`ImportItem.path` 对 note/capture 确为原始 ID（`report.push(note_id/capture_id, ...)`），重试定位无需改 DTO。
- 源码冲突：HTML 导入时已 `strip_html`，阅读器按提取文本展示并明确标注，不声称原始 HTML 源码（已回写 10 号专项 §6.1）。

## 4. 文档变更

- 新增 10、11 号专项文档。
- `03-五大工作台UI与交互规范.md` 第 3 章补充专项引用、无空详情列、rank 语义、列表/检索分离、预览与索引能力区分。
- `09-功能实现矩阵（四态台账）.md` 补录 K-05～K-08 与本轮复验证据表。
- 文档体系 `README.md` 增加 10/11 索引行。
- `npm run docs:check`：exit 0（report 模式），17 个断链均为 `docs/component-library/13-V3.1纠偏与验收报告.md` 的既有问题；本轮新增链接 0 断链。

## 5. 测试与检查（本轮实际执行）

| 命令 | 退出码 | 结果 | 范围 | 未覆盖 |
|---|---|---|---|---|
| `npx vitest run src/components/capability/KnowledgeSection.test.tsx src/components/capability/knowledge` | 0 | 3 文件 / 41 用例通过 | jsdom | 真实 IPC |
| `npx vitest run src/components/capability` | 0 | 8 文件 / 74 用例通过 | jsdom | 真实 IPC、原生 |
| `npx vitest run src/i18n src/locales` | 0 | 5 文件 / 41 用例通过（zh/en 键集合一致） | i18n | — |
| `TASK_DOCK_TEST_MANIFEST=1 cargo test --lib capability::knowledge::tests::chunk` | 0 | 4/4 通过（3.51s） | 进程内库测试 | 真实文件系统 |
| `TASK_DOCK_TEST_MANIFEST=1 cargo test --lib capability::knowledge::tests` | 0 | 23/23 通过（48.03s，含新增 4 个分块用例） | 进程内库测试 | 真实文件系统、原生 |
| `npm run cargo -- check --lib` | 0 | Finished dev profile（既有 warning） | Rust 编译 | 运行期 |
| `npm run typecheck`（首次） | 0 | 全量通过 | tsc | — |
| `npm run typecheck`（最终） | 2 | 唯一错误：他人未跟踪 `src/components/ui/NavIcons.test.tsx` TS6133；本任务文件 0 错误 | tsc | 无 |
| `node scripts/styles-guard.mjs --all` | 1 | `knowledge.css` 已无新增字面值；剩余 `component-library/styles/workbench.css`、`files/files.css` 属其他任务 | 样式 | 无 |
| `npm run arch:guard` | 0 | report 模式；本任务文件无新增违规 | 架构 | — |
| `npm run docs:check` | 0 | 见 §4 | 文档 | — |
| `npm run build` | 2 | 被他人未跟踪 `NavIcons.test.tsx` 阻断 | 前端构建 | 本任务未取得构建成功证据 |
| `npx vite build` | 1 | 被他人未跟踪 `src/lib/componentLibrary/scanWorkerClient.ts` 的 worker 格式阻断 | 前端构建 | 同上 |

以上失败均可复现且归属他人未提交文件，未通过回滚他人代码或删测试规避。

## 6. UI 截图（通道 B：真实 React 组件 + IPC mock）

截图目录：`docs/ai-capability-center/验收证据/2026-12-01/screenshots/`。
用途：验证布局、信息架构、阅读器与状态分支；**不证明** Rust IPC、数据库或原生 WebView2。

| 文件 | 尺寸 | 主题 | 场景 |
|---|---|---|---|
| `01-list-dark-1584x926.jpg` | 1584×926 | 暗 | 文档列表（两栏，无空详情列） |
| `02-reader-dark-1584x926.jpg` | 1584×926 | 暗 | Markdown 阅读（三栏） |
| `03-search-light-1390x984.jpg` | 1390×984 | 亮 | 全文检索、匹配类别、状态筛选隐藏 |
| `04-diagnostics-dark-1280x800.jpg` | 1280×800 | 暗 | 索引诊断与真实分块列表 |
| `05-links-light-1280x800.jpg` | 1280×800 | 亮 | 关联资源与搜索选择器 |
| `06-failure-dark-1280x800.jpg` | 1280×800 | 暗 | 索引失败诊断 |
| `07-source-dark-1390x984.jpg` | 1390×984 | 暗 | Markdown 源码模式 |
| `08-empty-light-1280x800.jpg` | 1280×800 | 亮 | 无知识库（导航空态 + 选择提示） |
| `09-empty-kb-light-1280x800.jpg` | 1280×800 | 亮 | 空库（五种导入入口） |
| `10-medium-detail-light-1024x768.jpg` | 1024×768 | 亮 | 中等宽度导航 + 详情、返回文档列表 |
| `11-narrow-nav-dark-820x720.jpg` | 820×720 | 暗 | 窄屏导航步骤 |
| `12-narrow-list-light-820x720.jpg` | 820×720 | 亮 | 窄屏文档列表步骤 |
| `13-narrow-detail-dark-820x720.jpg` | 820×720 | 暗 | 窄屏详情步骤 |

截图由临时 harness（`tmp/kb-preview/`，gitignore，不入库）在 Chromium 中生成，未运行原生 Tauri。

## 7. 剩余风险

- **必须修复（阻塞交付）**：共享工作区中他人未跟踪/未提交文件导致全量 `typecheck`/`build` 失败；需由对应负责人收敛后才能完成最终构建验收。
- **近期完善**：真实 Tauri IPC 联调（chunk 命令注册、项目可见性、1 MiB 截断）；原生 WebView2 截图与 5 尺寸真机走查。
- **未来扩展**：PDF/DOCX 索引、FTS5/Embedding（本轮明确不做）。
- **不建议开发**：在 UI 显示虚构相似度/Token 数；用磁盘读取组件直接读 SQLite 正文；手工输入关联 ID。

## 8. 最终结论

**BLOCKED（全局构建与原生验收）**。知识库专项的布局、状态机、阅读器、分块 IPC 与定向测试均已实现并通过 jsdom/库级验证；但共享工作区存在他人未提交文件，导致全量 `typecheck`/`build` 无法在本轮完成，且未执行原生 Tauri/WebView2 验收，因此不得宣称端到端通过。
