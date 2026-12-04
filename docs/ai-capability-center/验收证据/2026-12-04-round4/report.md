# 知识库工作台第四轮收尾整改验收

- 日期：2026-12-04；源码基准：本地 main@02746a29171abef08c15fdfe4ff0184316e2537a，包含既有第三轮工作树改动。
- 本轮只处理当前项目上下文、知识库查询作用域和删除/导入异步隔离；不改 Rust SQL、数据库结构、K-14 或三栏样式。
- [第三轮验收和原生证据](../2026-12-04/report.md)继续保留。本轮不重复运行原生矩阵，不标记 Release 通过。

## 改动与风险边界

- `src/components/capability/KnowledgeSection.tsx`：只在项目查询中携带项目 ID；非项目视图保持查询快照身份，项目切换继续用新快照和代次。归属恢复在点击时捕获当前项目。跨作用域导入只刷新可确认含目标库的新清单，照常给出完成反馈。原有删除目标、代次和选择保护保留。
- `src/components/capability/knowledge/KbEditDialog.tsx`：沿用原表单，仅在新建选择项目库类型时以当前可选项目预填；切项目不改用户已有选择。
- `src/components/capability/KnowledgeSection.test.tsx`：新增 deferred 场景，实际操作侧栏、搜索、详情与确认/导入弹窗；只从 IPC 边界延迟或释放响应。
- 10 号专项规范、09 号四态台账和本报告同步；第三轮历史报告、原生截图与断言不改。

## 回归与缺陷复现

修复前以 `npm test -- --maxWorkers=2 src/components/capability/KnowledgeSection.test.tsx -t 第四轮` 针对当时新增 6 例运行：4 失败、2 通过，退出 1。复现的是全局/全部/未归属切项目丢状态，以及旧项目导入导致无关全局重读；库和文档删除隔离原已受保护。见[复现日志](logs/vitest-before.log)，未选中的旧测试随后参加完整回归。

最终双文件 Vitest 64/64（KnowledgeSection 56、KnowledgeChunkList 8）。新增 9 例覆盖全局、全部、未归属，含无项目时默认全部的在途首读；两类删除；新建项目的默认候选保护；导入晚到时分别覆盖可见及不可见目标库。全量回归未跳过第三轮测试。

## 本轮结果

**四轮专项自动化与工程检查通过。**

| 实际命令 | 退出码 | 证据 |
| --- | ---: | --- |
| `npm test -- --maxWorkers=2 src/components/capability/KnowledgeSection.test.tsx src/components/capability/knowledge/KnowledgeChunkList.test.tsx` | 0 | 64/64（56 + 8）；[日志](logs/vitest-verified.log) · [退出码](logs/vitest-verified.exit.txt) |
| `npm run cargo -- test --lib capability::knowledge -- --test-threads=2` | 0 | Windows MSVC；实际 24/24，含原 K-14；[日志](logs/rust-knowledge.log) · [退出码](logs/rust-knowledge.exit.txt) |
| `npm run typecheck` | 0 | 当前工作树类型检查；[日志](logs/typecheck-final.log) · [退出码](logs/typecheck-final.exit.txt) |
| `npm run build -- --outDir [isolated C temp: task-dock-kb-round4-vite-final-20261204]` | 0 | 使用独立输出目录，不覆盖共享 dist；[日志](logs/build-final.log) · [退出码](logs/build-final.exit.txt) |
| `npm run styles:guard -- --files src/components/capability/KnowledgeSection.tsx,src/components/capability/knowledge/KbEditDialog.tsx` | 0 | 只检查所改的展示源码；[日志](logs/styles-guard-final.log) · [退出码](logs/styles-guard-final.exit.txt) |
| `git diff --check` | 0 | 共享工作树空白检查；[日志](logs/diff-check-final.log) · [退出码](logs/diff-check-final.exit.txt) |
| `npm run docs:check` | 0 | 报告模式，既有诊断不作为本轮改动；[日志](logs/docs-check.log) · [退出码](logs/docs-check.exit.txt) |

- 初次类型检查及构建入口均退出 2：新增测试误用 Testing Library 的 `ByRoleOptions.exact`。改为首尾锚定的角色名称正则，匹配约束不变；保留[初次类型日志](logs/typecheck.log)和[初次构建日志](logs/build.log)。
- Rust 使用 C 盘隔离构建目标、Windows MSVC 与 `TASK_DOCK_TEST_MANIFEST=1`。日志中 K-14 的 `search_pagination_counts_documents_not_chunks` 实际运行通过；K-14 文件 SHA-256 改前改后完全一致。
- 第三轮原生结果仍是历史证据。本轮未重跑原生 UI、未做 Release 验收，未修改 SQL、K-14、CSS 或数据库结构；未暂存、提交或推送。

