# 收集 / 拖入验收矩阵

本矩阵是「跨应用图片拖拽与收集箱可靠性修复（2026-11-28 返工）」的验收底账。
状态只认当前源码与实测证据；不以代码推断替代 Windows 真机结论。

## 1. 结论先行

| 项 | 结论 |
|---|---|
| A Windows OLE 图片拖拽（诊断/介质/分类器） | 已实现，自动化通过（`dragdrop` 149 例）；**Windows 真机 BLOCKED** |
| B 网页下载安全与文件正确性 | 已实现，自动化通过（`shelf::url` 27 例） |
| C 收集箱分页/附件/缩略图 | 已实现，自动化通过（定向前端 358 例；Rust `quick_capture` 54 例） |
| D 附件备份恢复 | ADR Proposed，**未实施迁移**，等待确认 |
| 整体 | **CONDITIONAL PASS**（缺 ChatGPT 真机，不得 PASS） |

详见 [`docs/acceptance/collection-rework-2026-11-28/report.md`](../acceptance/collection-rework-2026-11-28/report.md)。

## 2. 环境与证据

- 仓库：`D:\Develop\task_dock`，Windows 11，PowerShell 7，时间 2026-11-28。
- 开工基线：`main` / `6ddb57d`；任务期间并行提交推进到 `ab923a5`；本任务交付 `b322c30`（19 个文件）。
- 共享文件 `src-tauri/src/lib.rs`、`src/lib/bridge.ts`、`src/components/files/FilesWorkspacePanel.tsx` 全程未改。
- 日志目录：`tmp/acceptance/collection-rework-2026-11-28/`。

### 2.1 自动化命令与结果

| 命令 | 结果 |
|---|---|
| `pnpm vitest run src/lib/dragPayload.test.ts src/lib/fileDrop.test.ts src/components/shelf src/components/files/FilesWorkspacePanel.dragLifecycle.test.tsx src/components/inbox src/store/useCaptureStore.test.ts src/capture/CaptureApp.test.tsx` | **22 files / 358 tests passed** |
| `pnpm typecheck` | exit 0 |
| `pnpm build` | exit 0（12.78s） |
| `cargo test --lib dragdrop::text` | 12 passed |
| `cargo test --lib dragdrop::classify` | 27 passed |
| `cargo test --lib dragdrop::observe` | 7 passed |
| `cargo test --lib dragdrop::` | 149 passed |
| `cargo test --lib shelf::url` | 27 passed |
| `cargo test --lib quick_capture` | 54 passed |
| `pnpm test`（全量） | 505 files / 7020 tests，25 failed / 6995 passed |

## 3. 工作包 A

| # | 验收点 | 判据 | 状态 | 证据 |
|---|---|---|---|---|
| A1 | 声明介质 vs 实际介质 | `ObservedRead.requested` 与 `STGMEDIUM.tymed` 分开记录 | 已实现/自动化 | `observe` 7 例；`windows_ole` 149 例 |
| A2 | 读取阶段可定位 | GetData 失败、错 TYMED、空、超限、成功均有稳定码 | 已实现/自动化 | `read_hglobal_index` / `read_stream_index` 出口记录 |
| A3 | PNG IStream | 仅 `TYMED_ISTREAM` 时可读取、短读/空流/超限/释放 | 已实现/自动化 | `受控_ole_png_只提供_istream_时也能读取` |
| A4 | 真实 PNG 优先于 DIB | 真实字节优先，DIB 只兜底 | 已实现/自动化 | `真实_PNG_字节优先于同批_DIB_预览` |
| A5 | 虚拟文件优先于预览 | FileGroupDescriptorW/FileContents 优先 | 已实现/自动化 | `真实虚拟文件优先于同一批的图片预览与链接` |
| A6 | HTML 正文优先 | 有非空正文 + 图片 URI 时保留正文 | 已实现/自动化 | `正文与图片地址同时存在时保留正文而不是吞掉选区文字` |
| A7 | 签名 URL | 无扩展名、`rscd` 文件名仍判图片 | 已实现/自动化 | `签名_chatgpt_地址无扩展名时仍按_rscd_文件名识别图片` |
| A8 | URI-only / HTML-only / blob/data | 各自正确归类或明确拒绝 | 已实现/自动化 | classify 27 例 |
| A9 | **ChatGPT 图片 → 暂存架文件夹** | 真实 OLE、实际 TYMED、落图、SHA-256 | **BLOCKED** | 无 ChatGPT 登录态 |
| A10 | **ChatGPT 图片 → 文件工作区当前目录** | 同上 | **BLOCKED** | 同上 |
| A11 | **ChatGPT 图片 → 文件工作区子目录** | 同上 | **BLOCKED** | 同上 |
| A12 | 其他浏览器/资源管理器/虚拟文件 | 不回归 | 未验证 | 无实机 |

## 4. 工作包 B

| # | 验收点 | 状态 | 证据 |
|---|---|---|---|
| B1 | IPv4 私有/回环/链路本地/CGNAT | 已实现/自动化 | `内网与本机地址不属于公网` |
| B2 | IPv6 ULA/回环/链路本地 | 已实现/自动化 | `is_public_ip` 测试 |
| B3 | IPv4-mapped / IPv4-compatible | 已实现/自动化 | 转换地址内嵌私网用例 |
| B4 | NAT64 / 6to4 / Teredo | 已实现/自动化 | 同用例 |
| B5 | 代理不得绕过 SSRF | `no_proxy()`；代码审查 | 未真实代理抓包 |
| B6 | 重定向到私网/回环 | 已实现/自动化 | `公网目标重定向到私有地址时逐跳拒绝`；`重定向到另一个回环地址被拒绝` |
| B7 | HTTPS→HTTP | 已实现/自动化 | `https_重定向到_http_被拒绝` |
| B8 | 超过 5 跳 | 已实现/自动化 | `超过五次重定向被拒绝`；`重定向循环超过上限后停止` |
| B9 | 正常 HTTPS/HTTP 重定向 | 已实现/自动化 | `正常_http_重定向跟随并返回最终正文` |
| B10 | 图片字节/宽高/像素/解码 | 已实现/自动化 | `图片尺寸与像素上限在执行解码前拦截` |
| B11 | SVG 默认拒绝 | 已实现/自动化 | `svg_响应默认拒绝而不是落盘` |
| B12 | 命名优先级 | 已实现/自动化 | `文件名优先级依次为响应头_rscd_最终_url` |
| B13 | 落盘扩展名按真实字节 | 已实现/自动化 | `保存优先使用响应头文件名且扩展名按真实字节` |

## 5. 工作包 C

| # | 验收点 | 状态 | 证据 |
|---|---|---|---|
| C1 | `loadMore` 旧响应不永久占用 loading | 已实现/自动化 | `useCaptureStore.test.ts` 9 例 |
| C2 | 切筛选/刷新/删除期间分页一致 | 已实现/自动化 | 同上 |
| C3 | 连续触发只产生一个有效续页 | 已实现/自动化 | 同上 |
| C4 | 类型为空但 `hasMore=true` 可加载 | 已实现/自动化 | `CaptureInboxPanel.test.tsx` 20 例 |
| C5 | 首页无附件、后续页有附件 | 已实现/自动化 | 同上 |
| C6 | 未处理视图计数与状态一致 | 已实现/自动化 | 同上 |
| C7 | 大图读取/保存成功/失败/原记录保留 | 已实现/自动化 | `CaptureAttachmentStrip.test.tsx` 11 例 |
| C8 | 多次点击/列表+详情在途保护 | 已实现/自动化 | 同上 |
| C9 | 列表只加载前 4 张、详情全部 | 已实现/自动化 | 同上 |
| C10 | 全局并发上限、缓存、关闭释放 | 已实现/自动化 | 同上 |
| C11 | 不迁移附件到任务/笔记 | 已实现（代码/文案） | 无独立真机点验 |

## 6. 未验证 / BLOCKED / 风险

- **BLOCKED**：ChatGPT 真实 Windows OLE 拖拽三段落点；无登录态，未用受控 OLE 测试替代。
- **未验证**：其他浏览器、资源管理器、虚拟文件拖入实机回归；代理环境真实抓包；CF_BITMAP/GDI 来源。
- **部分通过**：全量前端 25 例失败（样式/主题、导航契约、布局、PowerShell 脚本、帮助、工作台/文件/小说等），均不在本任务范围，未删除/跳过。
- **风险**：Rust 证据来自含并行任务改动的工作树，不是干净快照；D 未实施，附件备份仍不含原图/缩略图。

## 7. 证据日志

`tmp/acceptance/collection-rework-2026-11-28/`：

- `frontend-targeted-final.log`、`typecheck-final.log`、`build-final.log`
- `frontend-full-final.log`
- `cargo-dragdrop-text.log`、`cargo-dragdrop-classify.log`、`rust-dragdrop-observe.log`、`rust-dragdrop.log`
- `rust-shelf-url.log`、`rust-quick-capture.log`

## 8. 2026-11-29 收集与笔记专项矩阵

> 本节不修改 2026-11-28 的历史结论。状态口径：已实现／已测试／已验证／未验证／BLOCKED。

### 8.1 收集箱

| # | 验收项 | 实现 | 自动化 | 运行态 | 证据/备注 |
|---|---|---|---|---|---|
| CI-01 | 未打开收集箱时捕获只刷新计数 | 已实现 | 已测试 | 未验证 | store `refreshAfterCreated(false)` |
| CI-02 | 收集箱可见时刷新列表 | 已实现 | 已测试 | 未验证 | store `refreshAfterCreated(true)` |
| CI-03 | Lite 可见时只刷切片 | 已实现 | 已测试 | 未验证 | store：lite 非空走 `loadInboxLite` |
| CI-04 | 工作台内捕获计数刷新 | 已实现 | 未测试 | 未验证 | `WorkbenchShell` 独立监听同事件 |
| CI-05 | 真空库空态 | 已实现 | 已测试 | 未验证 | 现有组件测试 |
| CI-06 | 无未处理但有历史 | 已实现 | 已测试 | 未验证 | `inbox_count=0 & total>0` 用例 |
| CI-07 | 类型无结果 + 查看全部 | 已实现 | 未测试 | 未验证 | 类型空态与入口存在 |
| CI-08 | 搜索无结果空态 | 已实现 | 已测试 | 未验证 | 搜索防抖 + 空态用例 |
| CI-09 | 转任务后「查看任务」 | 已实现 | 未测试 | 未验证 | Toast action |
| CI-10 | 转笔记后「查看」 | 已实现 | 未测试 | 未验证 | 切 notes |
| CI-11 | 转暂存后「查看」 | 已实现 | 未测试 | 未验证 | 切 shelf |
| CI-12 | 标记已处理「查看全部」 | 已实现 | 未测试 | 未验证 | Toast action |
| CI-13 | 重复提交幂等 | 已实现 | 已测试 | 未验证 | Rust（历史证据） |
| CI-14 | 重复转任务幂等 | 已实现 | 已测试 | 未验证 | Rust（历史证据） |
| CI-15 | 重复转笔记幂等 | 已实现 | 已测试 | 未验证 | Rust（历史证据） |
| CI-16 | 重复转暂存不幂等（有文档） | 已实现 | 未测试 | 未验证 | 设计事实 |
| CI-17 | 分页 hasMore/offset（51 探测） | 已实现 | 已测试 | 未验证 | store/组件 |
| CI-18 | 类型后端筛选 | 已实现 | 已测试 | 未验证 | 组件参数断言 |
| CI-19 | 搜索 content/url/note | 已实现 | 已测试 | 未验证 | Rust + 组件 |
| CI-20 | 全局搜索越页定位 | 已实现 | 已测试 | 未验证 | `quick_capture_get` + `ensureItem` |
| CI-21 | 附件不随转换 | 已实现 | 已测试 | 未验证 | 组件/文案 |
| CI-22 | 删除后附件文件回收 | 已实现 | 已测试 | 未验证 | Rust（历史证据） |

### 8.2 笔记

见 [docs/notes/ACCEPTANCE_MATRIX](../notes/ACCEPTANCE_MATRIX.md)。摘要：

| # | 验收项 | 状态 |
|---|---|---|
| NB-01 | 自动保存/失败重试/冲突 | 已实现、已测试、未验证 |
| NB-02 | 草稿恢复（同版本） | 已实现、已测试、未验证 |
| NB-03 | 草稿旧版本不覆盖 | 已实现、已测试、未验证 |
| NB-04 | 新建于搜索/筛选一致 | 已实现、已测试、未验证 |
| NB-05 | 分页/总数/搜索分页 | 已实现、已测试、未验证（Rust count 断言 BLOCKED） |
| NB-06 | Markdown 预览/字体/阅读宽度 | 已实现、已测试（组件）、未验证（DPI） |
| NB-07 | 来源捕获展示 | 已实现、已测试、未验证 |
| NB-08 | 转笔记幂等 | 已实现、已测试（历史）、本轮前端已测、Rust 未重跑 |

### 8.3 2026-11-29 基线证据

| 项 | 结果 | 路径 |
|---|---|---|
| 前端 5 文件/57 例 | 通过（40.30s） | `tmp/acceptance/collection-notes-docs-2026-11-29/baseline-tests.log` |
| Rust 笔记测试 | 编译超时，未取得结果 | `.../baseline-rust-notes.log` |
| Rust 双过滤参数 | 命令参数错误 | `.../baseline-rust.log` |
| 运行态 | 未执行 | — |
