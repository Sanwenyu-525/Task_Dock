# Task Dock 知识库工作台第三轮验收报告

- 日期：2026-12-04
- 源码基准：`main` / `02746a29171abef08c15fdfe4ff0184316e2537a`，实际测试对象为本地共享工作树（含未提交变更）。
- 结论：**PASS（Windows Dev 知识库专项）**：前端 55/55、知识库 Rust 24/24、K-14 精确目标 1/1，真实 Tauri 原生走查通过。全仓严格文档仍保留 19 个其他专题问题。本报告不将历史记录视为本轮证据，不将 Dev 验收视作 Release 通过。
- 范围：知识库前端作用域、空态/消息流、搜索分页回归测试；不修改 SQL 模式、IPC 形状、全局 CSS 或无关工作区。

## 根因与修复

1. `KnowledgeSection` 的查询、异步操作与刷新分别从闭包和多个可变字段取数据，可能把项目 A 的作用域与项目 B 的 ID 组合到同一次 IPC。现在统一捕获不可变的 `{ scope, projectId, scopeKey }`，切换同步更新引用；对象身份加请求世代同时判定，旧的 A 请求不能污染回到 A 的新视图。
2. 创建、删除、重建、重索引、收藏、恢复与导入操作保留原始写入目标。完成后合并刷新最新范围；若受影响的库仍在当前显示，仅在当前范围重读它的文档。旧操作不能覆盖新详情、新弹窗或选中不可见的库。
3. 左栏移除重复的空文案创建按钮，只保留顶部加号；完全空库时窄宽由中栏呈现唯一主 CTA。现有 Toast、风险操作门禁和搜索总数契约不变。
4. 旧 Rust 用例仅在多命中文档恰好出现在首屏时检查片段；实际该文档落在后页。现在逐页断言覆盖、多 chunk 不重复计作文档，并强制校验命中片段数量/偏移。未更改生产搜索 SQL。

## 修改文件

- `src/components/capability/KnowledgeSection.tsx`
- `src/components/capability/KnowledgeSection.test.tsx`
- `src/components/capability/knowledge/KbNavColumn.tsx`
- `src-tauri/src/capability/knowledge/tests/part_03.rs`（只改断言及夹具查询）
- AI 能力中心工程文档体系 09（第三轮状态台账）与 10（§20 作用域一致性契约）；11 已核对，无需变更。
- 本报告及相对链接下的证据日志。

## 验收证据

| 层级 | 命令/用例 | 最新结果 |
| --- | --- | --- |
| 前端 | `npx vitest run src/components/capability/KnowledgeSection.test.tsx src/components/capability/knowledge/KnowledgeChunkList.test.tsx --maxWorkers 2` | 55/55 通过，退出码 0；[Vitest 日志](logs/vitest.log) |
| Rust K-14 | `TASK_DOCK_TEST_MANIFEST=1 cargo test --lib search_pagination_counts_documents_not_chunks -- --nocapture` | 退出 **0**、实际 **1 passed / 0 failed**；[本轮目标日志](logs/k14-current-sqlite.log)。首次真实执行退出 101：相同正文被内容去重，夹具漏建两条标题场景；改成互异正文，并断言首个真实命中分块的**非零偏移**。保留[首次日志](logs/k14-fixture-first-fail.log)。 |
| 知识库 Rust 回归 | 同一 Cargo 测试二进制，`capability::knowledge --test-threads=2` | 退出 **0**、**24 passed / 0 failed**。包括权限、过滤和上述 K-14，数量不重复相加。[日志](logs/knowledge-rust-current.log) / [命令和退出码](logs/knowledge-rust-commands.txt)。 |
| Windows Tauri Dev | 820×720、1024×768、1280×800；亮/暗模式，空态、各作用域、错误与危险操作流 | 44/44 通过，退出码 0；[原生日志](logs/native.log) · [几何/主题清单](logs/native-manifest.json) · [截图总览](screenshots/native-contact-sheet.png)。 |
| 共享工作树 typecheck | `npm run typecheck` | 退出 0；[日志](logs/current-typecheck-final.log)。 |
| 前端构建 | `npm run build -- --outDir tmp/adr0027-final-20261204/browser-build` | 退出 0；Vite 记录 chunk 大小/共享导入警告，[日志](logs/current-build.log)。 |
| 定向样式 | `node scripts/styles-guard.mjs --files src/components/capability/KnowledgeSection.tsx,src/components/capability/knowledge/KbNavColumn.tsx` | 退出 0；[日志](logs/styles-knowledge-scoped.log)。 |
| 架构与文档 | `npm run arch:guard`；`npm run docs:check`；`npm run docs:check:strict` | 退出 0／0／1，严格阶段保留 19 条非本专题既有问题；[架构报告](logs/arch-guard.log) / [严格输出](logs/docs-check-strict-linked.log)。 |
| Release | 安装包、发布构建和真实数据迁移 | 本轮未验证。 |

Vitest 使用可控的迟到响应，覆盖 A 重建、B 重索引、C 收藏、D 恢复、E 快速“项目→全局→未分配→项目”切换；额外覆盖项目 ID 独立切换、同一知识库跨作用域的刷新、创建迟到不劫持当前弹窗。现有 KnowledgeChunkList 的页内片段渲染/展开回归也已运行，总数来自后端测试契约，而非前端页大小。

## 剩余风险

- 已提交给 IPC 的操作不会因用户切换界面自动取消；它在起始作用域正常落地，UI 不接受过时响应。
- 原生证据由当前 Tauri Dev 可执行文件和 Vite 源码产生；不包含系统外框拖拽、其他 DPI、多显示器或安装包验证。
- 共享工作树中保留所有在途变更；本次未暂存、提交或推送。

### Windows Dev 原生结果（运行于 2026-12-04 12:38，中国标准时间）

命令 `node tmp/acceptance/kb-round3/native-knowledge-r3.mjs`，固定 Dev 二进制 SHA-256 `20AFDB6568C9AC5DCDD6BF33EDACBDCE5C0282069B380E67FA35F44EAFE2CC3A`，真实 Tauri 工作台加载 `http://localhost:1420`，使用独立临时 SQLite 和 WebView2 profile。Playwright/CDP 只调整实际 WebView2 渲染视口；截图逐张核实像素尺寸，不宣称调整了 Windows 窗口外框或系统缩放。最终 44 张截图、无捕获到的页面异常/console error；页面 scrollWidth 在六种组合均未超过视口。失败尝试保留：[尝试 1：窄屏隐藏导航定位误用](logs/native-attempt-1.log)，[尝试 2：索引失败夹具 ID 取错](logs/native-attempt-2.log)。

| Dev 验证项 | 结果与截图示例 |
| --- | --- |
| 无 KB 时唯一中栏 CTA、左栏仅顶部加号 | 六种组合通过；[820 浅色](screenshots/820x720-light-empty-unique-cta.png)、[1024 深色](screenshots/1024x768-dark-empty-unique-cta.png) |
| 当前项目→全局→未归属→项目，以及 Markdown | 六种组合通过；[820 三步中的详情](screenshots/820x720-dark-project-reader.png)、[1024 未归属](screenshots/1024x768-light-unowned.png)、[1280 详情](screenshots/1280x800-light-project-reader.png) |
| 一个文档多个 chunk，真实 IPC 搜索结果和总数仍为 1 | 六种组合通过；[1280 深色](screenshots/1280x800-dark-search-one-document.png)。不替代 K-14 精确 Rust 用例。 |
| 空库导入、失败详情、索引成功反馈、删除门禁 | 1280 浅/深真实验证；[唯一五来源组](screenshots/1280x800-light-empty-five-sources.png)、[索引失败](screenshots/1280x800-light-index-failed.png)、[只出现一次 Toast](screenshots/1280x800-dark-reindex-single-toast.png)、[明确目标的删除确认，取消无删除](screenshots/1280x800-dark-delete-confirmation.png)。 |