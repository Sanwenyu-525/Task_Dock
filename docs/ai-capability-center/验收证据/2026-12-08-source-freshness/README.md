# 2026-12-08 知识来源新鲜度验收记录

## 范围与基线

开工时 `main` 指向 `10e9c43`，暂存区为空，工作树有其他任务的在途修改。原工作树 Rust 专项因小说检索模块缺文件、撤销删除测试依赖缺失和磁盘清理测试 DTO 初始化不完整而中止。后续 Rust 验收快照以 `3522d9a` 为基线，应用本次 Rust 改动，保留其他会话的工作树和暂存状态。

知识文档利用现有 `source_kind`、`source_mode`、`source_path`、`managed_rel_path`、`indexed_at` 和解析后正文的 `content_hash`。笔记和收集箱的 `source_path` 保存来源记录 ID；文件引用读原件，文件导入读托管副本。快速备份及部分旧备份可能恢复缓存正文和分块，却缺少可读来源；此时检查报告来源失效。Agent 检索仍读取已提交的快照。无需迁移和备份格式变更。

## 可复核结果

原始日志、浏览器截图和临时验收脚本位于仓库的 `tmp/acceptance/knowledge-source-freshness-20261208/`。浏览器检查通过隔离夹具驱动当前工作树的实际 React 组件和样式，业务状态由夹具提供。

| 检查 | 实际命令或操作 | 退出码与结果 | 证据 |
|---|---|---|---|
| 知识库 Vitest | `npm test -- src/components/capability/KnowledgeSection.test.tsx src/components/capability/KnowledgeSection.navigation.test.tsx src/components/capability/knowledge --maxWorkers=1` | 0，7 个文件，112 通过、0 失败 | `vitest-knowledge.log` |
| TypeScript | `npm run typecheck` | 0，0 诊断 | `typecheck-final.log` |
| 样式棘轮 | `node scripts/styles-guard.mjs --files …`，指定 6 个本次 UI 文件 | 0，6 个文件均未新增受限字面值 | `styles.log` |
| 浏览器主题与交互 | `node tmp/acceptance/knowledge-source-freshness-20261208/visual.mjs` | 0，8 个取证场景，覆盖 1584、1280、1024、820、680 像素宽度 | `browser-tooltip.log`、`visual-results.json`、`visual-*.png` |
| 共享工作区 Rust 专项 | `npm run cargo -- test --locked --offline --jobs 1 --lib capability::knowledge -- --test-threads=2` | 101，其他模块有 3 个编译错误，未执行测试 | `rust-knowledge.log` |
| 隔离 Rust 专项 | 在验收快照内通过共享入口执行 `cargo test --locked --offline --jobs 1 --lib capability::knowledge -- --test-threads=2` | `NOT_RUN`，共享构建名额被其他任务及后续常驻 Dev 占用 | `rust-snapshot-final.log` |
| 本轮 Windows Dev 端到端 | 隔离快照构建、独立桌面启动、真实 IPC 更新和 WebView2 取证 | `NOT_RUN`，当前 Dev 持续占用共享构建名额，未生成本轮调试二进制 | `native.mjs` |
| 全工作区空白检查 | `git diff --check` | 2，其他文件有末尾空行，本功能文件单独检查 | `diff-check.log` |
| 功能范围空白检查 | `git diff --check -- <本功能文件和目录>` | 0，未发现空白错误 | `diff-scoped.log` |
| 全仓文档门禁 | `node scripts/docs-check.mjs --strict` | 1，移动端迁移文档有 3 条事实不一致。本次修改的文档无失效链接 | `docs-check-final.log` |

实际浏览器交互覆盖键盘打开确认框、Escape 取消、确认中禁用提交、完成后刷新、无法读取后重试、来源失效、纯文本、空库和路径提示。已有批准效果图没有覆盖本次知识来源区域，检查按项目三栏布局、现有组件与语义 Token 进行。

结论为 **CONDITIONAL PASS**。前端、浏览器交互和作用域回归已经通过，Rust 路径的执行结果及本轮桌面 IPC 端到端仍属 `ENVIRONMENT BLOCKED`。本次改动保留在工作树。

## 变更文件

| 文件 | 修改内容 |
|---|---|
| `src-tauri/src/capability/knowledge/source.rs` | 由登记的来源计算只读状态，校验托管目录和来源路径 |
| `src-tauri/src/capability/knowledge/types.rs` | 来源状态枚举与 camelCase DTO |
| `src-tauri/src/capability/knowledge.rs` | 装配来源模块并导出入口 |
| `src-tauri/src/capability/commands/knowledge_source.rs` | 两个桌面 IPC，在后台线程执行 |
| `src-tauri/src/capability/commands.rs` | 装配新增 IPC 模块 |
| `src-tauri/src/lib.rs` | 注册两个桌面命令 |
| `src-tauri/src/capability/knowledge/refresh.rs` | 双哈希校验与事务更新，重索引与重建绕过防护 |
| `src-tauri/src/capability/knowledge/docs.rs` | 复用笔记与收集箱读接口，共用分块和保存快照守卫 |
| `src-tauri/src/capability/knowledge/import.rs` | 重复导入保留原快照，报告可定位已有文档 |
| `src-tauri/src/capability/knowledge/validation.rs` | 有上限的文件读取和 UTF-16 输入校验 |
| `src-tauri/src/capability/knowledge/managed_file.rs` | 让检查复用现有托管文件名校验 |
| `src-tauri/src/agent_access/service/part_03.rs` | 文件快照修改提示指向来源诊断 |
| `src-tauri/src/capability/knowledge/tests.rs` | 装配两个新测试模块 |
| `src-tauri/src/capability/knowledge/tests/source_freshness.rs` | 来源情况、旧记录与路径边界回归 |
| `src-tauri/src/capability/knowledge/tests/source_update.rs` | 并发、事务回滚、检索一致性和重复导入回归 |
| `src-tauri/src/capability/knowledge/tests/part_02.rs` | 更新三个旧重索引及重建用例的快照预期 |
| `src/lib/contracts/models/knowledge.ts` | 前端来源类型 |
| `src/lib/bridge.ts` | 新增两个类型化桌面调用 |
| `src/components/capability/KnowledgeSection.tsx` | 连接来源检查、作用域校验、更新后的详情及统计回读 |
| `src/components/capability/knowledge/useKnowledgeSource.ts` | 当前文档检查、确认更新和请求代次 |
| `src/components/capability/knowledge/DocListColumn.tsx` | 列表中的来源异常提示 |
| `src/components/capability/knowledge/DocDetailColumn.tsx` | 就近诊断入口与分块刷新 |
| `src/components/capability/knowledge/SourceDiagnostics.tsx` | 来源诊断内容及检查操作 |
| `src/components/capability/knowledge/SourceUpdateDialog.tsx` | 确认、取消、提交和失败反馈 |
| `src/components/capability/knowledge/knowledge-presentation.css` | 布局、溢出和语义样式 |
| `src/components/capability/KnowledgeSection.test.tsx` | 更新、取消、失败、来源与索引状态、切换竞态回归 |
| `src/components/capability/KnowledgeSection.navigation.test.tsx` | 为导航用例补齐来源 IPC 夹具 |
| `src/components/capability/knowledge/DocDetailColumn.test.tsx` | 诊断跳转和详情面板回归 |
| `src/locales/zh-CN/capability-knowledge.ts` | 中文文案 |
| `src/locales/en-US/capability-knowledge.ts` | 英文文案 |
| [技术架构与数据模型](../../技术架构与数据模型.md) | 来源状态、接口、事务、权限及备份语义 |
| [功能矩阵](../../功能矩阵.md) | 增加 K17，更新重建索引的操作说明 |
| [验收标准](../../验收标准.md) | 来源规则、回滚、竞态和 UI 可观察结果 |
| [知识库工作台专项设计与实施规范](../../TaskDock_AI能力中心工程文档体系/10-知识库工作台专项设计与实施规范.md) | 三栏布局内的诊断入口和更新交互 |
