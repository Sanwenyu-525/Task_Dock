# 收集 / 拖入验收矩阵

本矩阵是「ChatGPT 网页图片拖入修复 + 收集箱图片附件小步完善」任务的验收底账。
状态只认实测证据：自动化用例给出文件与数量；Windows 实机项单独列出，不以代码推断通过。

## 1. 结论先行

| 项 | 结论 |
|---|---|
| P0-A 代码链路（分类、OLE 解码、前端载荷、暂存架/文件工作区落点） | 自动化通过，Windows 真机未验证 |
| P0-B ChatGPT → Task Dock 原生 OLE 诊断 | **BLOCKED**：无 ChatGPT 登录态与可控跨应用拖拽，无法采集真机格式/TYMED |
| P1 收集箱附件与分页 | 自动化通过（附件读取有单测；转存按钮无自动化，未真机点验） |
| P2 文档 | 完成，入口见 [`README.md`](README.md) |

因此整体不能判 PASS；按任务书口径记为 **BLOCKED**，待补 P0-B 真机证据后才能升级。

## 2. 环境与证据

- 仓库：`D:\Develop\task_dock`，Windows 11，PowerShell 7，时间 2026-11-25。
- 前端：Vitest（jsdom）+ `tsc --noEmit` + `vite build`；Rust：`cargo test --lib`。
- 证据日志：`tmp/acceptance/collection-drag/pnpm-test.log`（全量前端测试）。
- 注意：工作树含多个并行任务的未提交改动，本次只对列出的用例负责；全量套件的既有失败单独记账（§6）。

### 2.1 自动化命令与结果

| 命令 | 结果 |
|---|---|
| `cd src-tauri && cargo test --lib dragdrop::text::tests` | 12 passed |
| `cargo test --lib dragdrop::classify::tests` | 23 passed |
| `cargo test --lib shelf::url` | 17 passed（下载、SSRF、SVG、disposition） |
| `cargo test --lib dragdrop::observe` | 5 passed |
| `cargo test --lib quick_capture` | 54 passed |
| `pnpm vitest run src/lib/dragPayload.test.ts src/components/shelf src/components/files/FilesWorkspacePanel.dragLifecycle.test.tsx src/components/inbox src/capture/CaptureApp.test.tsx src/store/useCaptureStore.test.ts` | 21 files / 301 tests passed |
| `pnpm typecheck` | 通过（exit 0） |
| `pnpm build` | 通过（tsc + vite，exit 0） |

## 3. P0-A 拖入链路

| # | 验收点 | 判据 | 状态 | 证据 |
|---|---|---|---|---|
| A1 | 无扩展名签名图 URL 判为图片 | `rscd` / `Content-Disposition` 的 `filename` 解出图片扩展名；`is_image=true`（无 HTML、只有 URI 也成立） | 通过（自动化） | `dragdrop::text::tests::无扩展名签名图片链接按_rscd_文件名判定`；`dragdrop::classify::tests::只有_URI_没有_HTML_的签名图片链接仍按图片` |
| A2 | HTML 自带 `<img>` 且无正文 | 命中图片而不是文本 | 通过（自动化） | `dragdrop::classify` 图片/HTML 用例 |
| A3 | 富文本含正文 | 不因 `<img>` 误判为图片 | 通过（自动化） | `dragdrop::classify` 文本优先用例 |
| A4 | 真实 PNG 字节 vs 同批 DIB 预览 | 取真实字节，不落预览 | 通过（自动化） | `真实_PNG_字节优先于同批_DIB_预览` |
| A5 | 真实虚拟文件 vs 资源管理器预览 | 虚拟文件优先，避免 0 字节 | 通过（自动化） | `dragdrop::classify` 虚拟文件用例 |
| A6 | 只有 `blob:` / `data:` 文本、无字节 | 明确拒绝（`DRAG_FORMAT_UNSUPPORTED`），不退化成链接/文本（HTML 里只有 `blob:` 图也一样） | 通过（自动化） | `data_地址没有真实字节时明确拒绝`；`html_只有_blob_图片且无正文时明确拒绝`；`内存内地址只认整段单个_blob_data` |
| A7 | Rust→前端字段 camelCase | `isImage`/`fileName` 等可读；snake_case 兜底 | 通过（自动化） | `dragdrop::payload` 契约测试；`src/lib/dragPayload.test.ts` |
| A8 | 单消费者、`operationId` 匹配、迟到载荷丢弃 | 一次拖入只消费一次，旧操作不落点 | 通过（自动化，jsdom） | `FilesWorkspacePanel.dragLifecycle.test.tsx`（22 例）、`ShelfWorkspace.drop.test.tsx`（48 例） |
| A9 | 落点：暂存架 | 图片下载一次 → 托管文件 → 一条图片条目；链接/文本按各自语义 | 通过（自动化，mock 后端） | `ShelfWorkspace.drop.test.tsx` |
| A10 | 落点：文件夹卡片 | 落在卡片对应子目录；高亮与实际目标一致 | 通过（自动化，mock 后端） | 同上 + 文件工作区 22 例 |
| A11 | 落点：文件工作区 | 目录行优先于窗格目录；只处理一次 | 通过（自动化，jsdom） | `FilesWorkspacePanel.dragLifecycle.test.tsx` |
| A12 | 下载侧安全 | 仅 http(s)、拒绝内网/本机、DNS 钉扎、逐跳校验、最多 5 跳、SVG 默认拒绝 | 通过（自动化） | `shelf::url` 17 例（含 `内网目标在发请求前就被拒绝`、`svg_响应默认拒绝而不是落盘`） |
| A13 | 失败可解释 | 大小/像素/格式/网络错误给出人话，不含签名 URL | 通过（代码审查 + 既有单测） | `url_image`/`url_download` 错误路径 |
| A14 | **Windows 实机 ChatGPT 图片拖入** | 真机 OLE 格式与 TYMED + 实际落图 | **BLOCKED** | 见 §4 |

## 4. P0-B Windows 实机 OLE 证据

| 要求字段 | 本次结果 |
|---|---|
| Windows 版本 / 安装形态 | 有环境（Windows 11 本机），但无 ChatGPT 桌面/浏览器登录态 |
| ChatGPT 拖拽暴露的格式名 + `TYMED` | **未采集**（无法发起受控拖拽） |
| `HTML Format` 是否存在、是否含 `<img>`、`src` 方案 | **未采集** |
| `UniformResourceLocator`/`text/uri-list` 方案与扩展名 | **未采集** |
| 分类器输入/输出与结果码 | 只有合成用例（`dragdrop::classify` 21 例），非真机 |
| 实际落点（暂存架/文件夹卡片/文件工作区）与文件大小 | **未采集** |

已有的 `dragdrop/ole_test_source.rs` 是 `cfg(test)` 下受控的 `IDataObject`，只覆盖 `GetData`/TYMED 契约，
不覆盖 `RegisterDragDrop` 接管、WebView2 窗口链、真实鼠标时序，不能替代真机证据。

补证据方式：
1. 设置 `TASKDOCK_DRAG_OBSERVE=1` 启动 Dev 实例，数据目录隔离到 `tmp/debug/<task>/`。
2. 在 ChatGPT 网页把生成图分别拖到暂存架、文件夹卡片、文件工作区各一次。
3. 取 `<数据目录>/drag-observe.jsonl`（只含结构：格式名/TYMED、`HTML` 是否含图、URI 方案与末段扩展名、
   文本长度、文件描述符数量、是否含 PNG/DIB、结果码；不含正文、签名 URL、路径），连同落点截图与文件大小归档。
4. 若仍不落图，用观测中 `formats` 缺失项定位是「OLE 未提供字节」「HTML 优先」「URL 无扩展名」还是「落点拒绝」。

## 5. P1 收集箱

| # | 验收点 | 状态 | 证据 |
|---|---|---|---|
| B1 | 捕获窗口粘贴 PNG/JPEG/WebP → 统一 PNG，缩略图生成 | 通过（自动化） | `quick_capture` 53 例；`CaptureApp.test.tsx` 48 例 |
| B2 | 上限：单条 8 张、单张 12 MiB、单边 4096、总像素 16,777,216 | 通过（自动化） | 同上（超限明确报错） |
| B3 | 提交失败保留附件，不产生半条目 | 通过（自动化） | `quick_capture` 事务用例 |
| B4 | 转任务/转笔记/加暂存架**不迁移图片附件**，界面说明留在原条目 | 通过（代码 + 文案）；无独立用例 | `CaptureInboxPanel` `attachmentNote`、详情栏说明 |
| B5 | 逐张「保存到暂存架」 | 后端读取已单测（`read_image_png_requires_row_and_existing_file`）；命令/按钮无自动化，未真机点验 | `quick_capture_attachment_to_shelf` |
| B6 | 侧栏「未处理 / 全部」取后端快照；类型计数按已加载并标注 | 通过（自动化） | `useCaptureStore.test.ts` 4 例 |
| B7 | 50 条/页、加载更多、按 id 去重、切换筛选作废旧响应 | 通过（自动化） | 同上 |
| B8 | 列表底部「加载更多」按钮与空/到底文案 | 实现完成，无 UI 用例 | `CaptureInboxPanel` |

## 6. 全量套件既有失败（非本任务）

`pnpm test` 全量：464 files / 6499 tests，22 例失败（10 files），日志
`tmp/acceptance/collection-drag/pnpm-test.log`。失败文件：
`ClipboardLite`、`FileTextPreview`（大文件超时）、`FullView.navigationContract`、
`HelpCenterPanel`、`NavigationVisibility*`（含 reorder）、`help/health`、
`filesWorkspace/columnWidths`、`WorkbenchShell.selectGuard`。
全部落在剪贴板胶囊、导航显隐/契约、帮助中心、文件列宽与项目切换守卫，**没有一例在本任务的
收集箱/拖入/暂存架范围**；属并行任务或既有状态，本次未修改，也不能拿来当作本任务通过依据。
本任务定向范围 301 例全绿。

## 7. 未验证与风险

- Windows 真机 OLE / ChatGPT 拖拽：BLOCKED（最高风险，决定 P0-B 结论）。
- 「保存到暂存架」按钮无自动化用例；成功/失败 toast 与源文件缺失路径仅代码审查。
- 下载 5 跳 / 总 20s / 6s connect 为固定上限，慢网络下大图可能超时；错误会提示重试，不静默。
- `percent-encoding` 为新增直接依赖，但版本已在 `Cargo.lock`（reqwest 传递依赖），不新增下载。
