# 收集 / 拖入专项返工验收报告（2026-11-28）

> 范围：Windows OLE 图片拖拽可靠性（A）、网页下载安全与文件正确性（B）、收集箱可靠性与效率（C）、附件备份恢复架构方案（D）。
> 本文只认当前源码、当前工作树和真实执行结果；不沿用上一轮 `collection-drag` 报告的结论。
> 基线：开工 `main` / `6ddb57d`；任务期间并行任务推进到 `ab923a5`，本任务交付 `b322c30`（19 个文件）。
> 共享文件 `src-tauri/src/lib.rs`、`src/lib/bridge.ts`、`src/components/files/FilesWorkspacePanel.tsx` 全程未改、未提交、未覆盖。

## 0. 结论

**整体：CONDITIONAL PASS（A4 Windows 真机 ChatGPT 验收 BLOCKED；D 为 Proposed 方案，按任务书不实施）。**
不能判 PASS：缺少 ChatGPT 真实 Windows OLE 拖拽的三段落点证据；全量前端套件仍有非本任务失败；Rust 证据来自含并行任务改动的工作树，不是干净快照。

| 类别 | 状态 | 说明 |
|---|---|---|
| A 代码 | 已实现 | 诊断阶段化、PNG IStream、分类器优先级、稳定错误码 |
| A 自动化 | 已测试 | `dragdrop::text` 12、`classify` 27、`observe` 7、`windows_ole` 全量包含在 149 例中，均通过 |
| A Windows 真机 | **BLOCKED** | 无 ChatGPT 桌面/登录态，未执行三段落点，未采集格式/TYMED/大小/尺寸/SHA-256 |
| B 代码 | 已实现 | SSRF 转换地址、逐跳重定向、no_proxy、图片尺寸/解码、命名优先级 |
| B 自动化 | 已测试 | `shelf::url` 27 通过；覆盖私网/回环/降级/5 跳/正常重定向 |
| C 代码 | 已实现 | 分页代数复位、类型筛选可续页、缩略图可见范围/并发/释放、保存去重 |
| C 自动化 | 已测试 | 定向前端 22 文件 / 358 例通过；`quick_capture` 54 例通过 |
| D 方案 | 已完成设计，未实施 | `docs/adr/0024-capture-attachment-backup.md`，Proposed，等待确认 |
| 全量回归 | 部分通过 | `pnpm test` 505 文件 / 7020 例，25 例失败（15 文件），均不在本任务范围 |

## 1. 根因

### 1.1 A：OLE 证据与图片介质

1. **诊断记错了介质来源**。`list_format_mediums()` 返回的是 `FORMATETC.tymed` 的**声明支持位掩码**，旧观测把它当成 `GetData()` 实际返回的 `STGMEDIUM.tymed`，无法判断来源是否“声明支持 PNG、实际却给 DIB/HGLOBAL”。
2. **没有读取阶段的结果码**。旧观测只在分类后、读取前记录一次，无法定位失败在 `GetData`、空内容、超限、解码还是暂存。
3. **PNG 只走 HGLOBAL**。浏览器/Office 的 OLE 来源可能只给 `TYMED_ISTREAM`，旧实现读不到；同时 `CF_DIB` 只是光标/预览，不能冒充原图。
4. **分类器先看 URI 后看 HTML 正文**。`url_candidate` 自身有图片扩展名时直接进图片分支，带正文的选区（例如用户选中一段文字同时含图片地址）会被吞成图片。

### 1.2 B：网页下载

1. **SSRF 只拦字面私有地址**。IPv4-mapped IPv6、NAT64 `64:ff9b::/96`、6to4 `2002::/16`、Teredo、IPv4-compatible `::/96` 等转换地址可把私网 IPv4 藏进 IPv6。
2. **系统代理会重新解析 DNS**。只钉扎 `resolve_to_addrs` 不够，代理可绕过；必须显式禁用代理，不能用“兼容代理”换 SSRF 防护。
3. **重定向按单次请求处理**。没有统一的逐跳校验、次数上限和 HTTPS→HTTP 降级拒绝。
4. **图片只验魔数**。伪造头/超大解压炸弹可绕过；只按 URL 路径命名，忽略 `Content-Disposition` 与签名 URL 的 `rscd` 文件名。

### 1.3 C：收集箱

1. **续页序号不一致直接 return**。旧请求被丢弃时没有复位 `loadingMore`，UI 可永久卡在“加载中”。
2. **加载更多依赖 `visibleItems.length > 0`**。当前页没有该类型但后端还有数据时，按钮被隐藏，永远看不到后续页。
3. **未处理视图展示全历史计数**。类型「全部」用 `total_count`，把已处理/已转任务也算进去，误导用户。
4. **列表请求全部缩略图**。只展示前 4 张却请求全部附件；无全局并发上限；关闭大图不释放 `data:` URL；保存按钮无在途去重。

## 2. 真实架构和调用链

### 2.1 Windows OLE 拖入

```text
WebView2 / 资源管理器 / 浏览器
  → RegisterDragDrop 窗口链
  → IDropTarget::Drop(IDataObject)
  → snapshot_formats + probe_facts（声明 TYMED、HTML、URI、虚拟文件描述符）
  → read_image
      ├─ PNG / image/png：先 HGLOBAL（read_hglobal_index）
      ├─ 仅 TYMED_ISTREAM：read_stream_index（clone IStream → ReleaseStgMedium → 有界读）
      ├─ CF_DIBV5 / CF_DIB：仅预览兜底
      └─ FileGroupDescriptorW + FileContents：真实虚拟文件
  → classify（虚拟文件 > 真实 PNG > DIB 预览 > HTML 正文/图片 > URI > 文本）
  → DragObservation（一次最终记录：formats/reads/decode/staging）
  → Commit 或 WorkerJob（后台暂存，携带同一 observation + ReadLog）
  → emit drag payload（camelCase）
  → src/lib/dragPayload.ts / fileDrop.ts
  → 暂存架文件夹 / 文件工作区当前目录 / 子目录
```

### 2.2 网页图片/文件下载

```text
前端 URL 拖入
  → shelf::url_download::get
      ├─ 只允许 http/https，拒绝内嵌凭证
      ├─ resolve_to_addrs 钉扎 + is_public_ip 逐地址校验
      ├─ no_proxy（禁止系统代理重新解析）
      └─ next_redirect：最多 5 跳、逐跳 DNS 校验、https→http 拒绝
  → url_image::save_url_image
      ├─ 字节上限 / 魔数
      ├─ 尺寸与像素上限（PNG/JPEG/GIF/WebP/BMP/ICO/TIFF）
      ├─ PNG 完整解码（decode_png_rgba）；SVG/AVIF/HEIC 拒绝
      ├─ 命名：Content-Disposition → rscd/response-content-disposition → 最终 URL 末段
      └─ 扩展名以真实字节为准 + sanitize_component 落盘
```

### 2.3 收集箱

```text
useCaptureStore.load / loadMore（loadSeq 代数）
  → quick_capture_list(status, limit, offset)
  → CaptureInboxPanel（筛选、hasMore 分页、计数）
  → CaptureAttachmentStrip
      ├─ 列表只请求前 4 张，详情请求全部
      ├─ 全局并发 4 的缩略图队列 + 按附件 ID 去重 + 240 上限缓存
      └─ 保存到暂存架：按附件 ID 全局在途去重；关闭大图释放 data URL
```

## 3. 修改文件清单

| 文件 | 改动 | 归属 |
|---|---|---|
| `src-tauri/src/dragdrop/observe.rs` | 阶段化观测、读取日志、解码/暂存结果、跨线程激活、测试 | A |
| `src-tauri/src/dragdrop/windows_ole.rs` | 单次最终记录、实际 TYMED、PNG IStream、WorkerJob 观测传递 | A |
| `src-tauri/src/dragdrop/classify.rs` | HTML 正文优先于图片 URI，新增 4 个优先级用例 | A |
| `src-tauri/src/dragdrop/ole_test_source.rs` | `png_stream` 测试源 | A |
| `src-tauri/src/shelf/url_download.rs` | 转换地址私网拒绝、`no_proxy`、`next_redirect`、测试 | B |
| `src-tauri/src/shelf/url_image.rs` | 尺寸/像素/解码校验、命名优先级、PNG 夹具、测试 | B |
| `src/store/useCaptureStore.ts` | `load` 复位续页、操作期间作废旧页 | C |
| `src/components/inbox/CaptureInboxPanel.tsx` | `hasMore` 分页、未处理计数 | C |
| `src/components/inbox/CaptureInboxPanel.test.tsx` | 空类型续页、计数、并发用例 | C |
| `src/components/inbox/CaptureAttachmentStrip.tsx` | 可见范围加载、全局并发、关闭释放、保存去重 | C |
| `src/components/inbox/CaptureAttachmentStrip.test.tsx` | 11 例组件测试 | C |
| `docs/adr/0024-capture-attachment-backup.md` | 新建 ADR，Proposed | D |
| `docs/adr/README.md` | 索引与编号 | D |
| `docs/collection/DRAG_INPUT.md` | 分类阶梯、SSRF/代理/图片校验/命名、诊断字段 | A/B |
| `docs/collection/CAPTURE_INBOX.md` | 分页、计数、缩略图、保存行为 | C |
| `docs/collection/README.md` | 附件备份 ADR 指引 | D |
| `docs/quick-capture/README.md` | 分页/计数/缩略图/保存行为 | C |
| `docs/collection/ACCEPTANCE_MATRIX.md` | 本任务验收矩阵 | 集成 |
| 本报告 | 新建 | 集成 |

`url_file.rs` 未改：它的命名复用 `dragdrop::text::filename_from_disposition`，与分类层同源；本次只做了代码审查，未新增自动化。

## 4. 各子 Agent 工作范围

本任务未创建子 Agent；由 MainAgent 在共享工作区按 A/B/C/D 顺序串行实施，目的是避免与并行任务争用 `lib.rs`、`bridge.ts`、`FilesWorkspacePanel.tsx` 和 Cargo target。工作包边界如下：

- A：`dragdrop/*`，未触碰前端落点文件。
- B：`shelf/url_*`，未改 `url_file.rs`。
- C：`useCaptureStore`、`inbox/*`，未改任务/笔记附件迁移。
- D：只新增 ADR，未改 `backup.rs`、未升 `MANIFEST_VERSION`、未迁移。
- 集成：只改文档和验收矩阵；共享文件零改动。

## 5. 自动化测试结果

### 5.1 前端定向套件

命令：

```powershell
pnpm vitest run src/lib/dragPayload.test.ts src/lib/fileDrop.test.ts src/components/shelf src/components/files/FilesWorkspacePanel.dragLifecycle.test.tsx src/components/inbox src/store/useCaptureStore.test.ts src/capture/CaptureApp.test.tsx
```

结果：**22 files passed / 358 tests passed**。日志 `tmp/acceptance/collection-rework-2026-11-28/frontend-targeted-final.log`（首次同命令结果 350 例在 `frontend-targeted.log`）。

### 5.2 类型检查与构建

| 命令 | 结果 | 日志 |
|---|---|---|
| `pnpm typecheck` | exit 0 | `typecheck-final.log` |
| `pnpm build` | exit 0（tsc + vite） | `build-final.log` |

### 5.3 Rust

| 命令 | 结果 | 日志 |
|---|---|---|
| `cargo test --lib dragdrop::text` | 12 passed | `cargo-dragdrop-text.log` |
| `cargo test --lib dragdrop::classify` | 27 passed | `cargo-dragdrop-classify.log` |
| `cargo test --lib dragdrop::observe` | 7 passed | `rust-dragdrop-observe.log` |
| `cargo test --lib dragdrop::` 全量过滤 | 149 passed | `rust-dragdrop.log` |
| `cargo test --lib shelf::url` | 27 passed（修复测试夹具后） | `rust-shelf-url.log` |
| `cargo test --lib quick_capture` | 54 passed | `rust-quick-capture.log` |

说明：

- 首次 `shelf::url` 为 **26 passed / 1 failed**，失败用例是 `保存优先使用响应头文件名且扩展名按真实字节`。根因在**测试夹具**：HTTP/1.1 头里直接放了原始 UTF-8 中文文件名，`reqwest`/hyper 不接受非 ASCII header，服务端实际没有送达 Content-Disposition，落盘回退到 `file-abc123.png`。改为 RFC 5987 的 `filename*=UTF-8''...` 后，27 例全通过；生产命名逻辑未改。
- Rust 测试首次长时间无法编译，是并行任务在 `commands/clipboard.rs`、`clipboard/store.rs`、`db/mod.rs` 中的未完成改动造成；这些文件在 20:16 后被其所有者修到可编译。本任务未修改、未回滚这些文件。
- 测试二进制来自含并行任务未提交改动的共享工作树，不是干净集成快照；结论只对本任务过滤范围负责。

### 5.4 全量前端套件

`pnpm test`：**505 files / 7020 tests，25 failed / 6995 passed**，日志 `frontend-full-final.log`。失败集中在：

`styles-pages`、`styles-themes`、`styles-notifications`、`FullView.navigationContract`、`layoutMetrics`、`powershellScripts`、`help/health`、`WorkbenchShell.selectGuard`、`HelpCenterPanel`、`NavigationVisibility*`（含 reorder）、`FilePane.deleteConfirm`、`FileTextPreview`、`ReviewPanel`。

这些均不在收集箱/拖入/暂存架范围，未删除、未跳过、未降低标准。全量因此不能作为本任务全绿依据；其中样式/导航/小说失败是任务期间并行提交（Token 收敛、导航、小说审校）带来的，另有既有失败。

## 6. Windows 实机测试记录

| 项 | 结果 |
|---|---|
| 机器 | 当前 Windows 11 本机 |
| ChatGPT 桌面进程/登录态 | **无**（检查到 `msedgewebview2`、`xl_ext_chrome`、`OpenAI.Codex` 包，但无 ChatGPT 会话） |
| ChatGPT 图片 → 暂存架文件夹 | **未执行** |
| ChatGPT 图片 → 文件工作区当前目录 | **未执行** |
| ChatGPT 图片 → 文件工作区子目录 | **未执行** |
| 真实 OLE 格式名 / 声明 TYMED / 实际 `STGMEDIUM.tymed` | **未采集** |
| 文件大小 / 图片尺寸 / SHA-256 | **未采集** |
| 其他浏览器、资源管理器、虚拟文件回归 | **未执行** |

**A4 结论：BLOCKED。** 没有用 `ole_test_source` 的受控 `IDataObject` 冒充真机证据；它只覆盖 `GetData`/TYMED 契约，不覆盖 `RegisterDragDrop`、WebView2 窗口链、真实鼠标时序。

补证据步骤：`TASKDOCK_DRAG_OBSERVE=1` + `TASK_DOCK_DATA_DIR=tmp/debug/<task>/` 启动 Dev，分别拖入三处，采集 `<数据目录>/drag-observe.jsonl`（只含结构，不含 URL/正文/路径）与落点截图、文件大小、尺寸、SHA-256。

## 7. 安全审查

### 7.1 SSRF

- 拒绝 IPv4 私有、回环、链路本地、CGNAT、文档段、保留段。
- 拒绝 IPv6 ULA、回环、链路本地、未指定、文档段。
- 拒绝 IPv4-mapped、IPv4-compatible `::/96`、NAT64 `64:ff9b::/96`、本地 NAT64 `64:ff9b:1::/48`、6to4 `2002::/16`、Teredo 中内嵌的私网 IPv4。
- **显式 `no_proxy()`**：代理不再有机会重新解析目标；没有为兼容代理放开 SSRF。
- 每一跳 `resolve_to_addrs` 重新校验；最多 5 跳；HTTPS→HTTP 降级拒绝。

### 7.2 图片内容

- 字节上限、宽/高上限、总像素上限；先尺寸拦截再完整解码。
- SVG 默认拒绝规则保留；AVIF/HEIC/HEIF 明确报“暂不支持安全尺寸校验”。
- 扩展名以真实字节为准；Content-Disposition / rscd / 最终 URL 只提供主干提示，统一走 Windows 清洗。
- 诊断不记录完整签名 URL、query、Cookie、正文、图片字节、本地绝对路径。

### 7.3 未覆盖的安全边界

- 代理环境下的真实网络行为只做了代码审查，未在真实代理上抓包验证。
- CF_BITMAP（GDI）未新增读取；它更像光标预览，等真实 OLE 证据再决定，避免误把预览当原图。
- 其他浏览器/资源管理器拖入未实机回归。

## 8. 工作包 D：附件备份恢复架构方案

ADR：`docs/adr/0024-capture-attachment-backup.md`，状态 **Proposed**。

核心：

- 复用现有 `AssetChunk(path,size,sha256,chunk,data)`，新增 `capture-attachments/` 命名空间。
- `MANIFEST_VERSION` 计划升至 4；新增 `capture_attachment_manifest` 与 counts。
- 备份：同库读事务取附件行 + 文件状态 `ok/image_only/missing/corrupt`；文件清单记录相对路径、大小、SHA-256。
- 恢复：先暂存校验，再 DB 事务，文件原子提交；失败用 undo 回滚；启动时做崩溃恢复。
- 旧 v1–v3：只恢复数据库行并标 `missing`，不伪造文件。
- 跨设备：只用相对路径；`capture-attachments/images`、`capture-attachments/thumbs` 均纳入。
- 需在 `backup.rs` 分类逻辑中先于剪贴板分支隔离 `capture-attachments/`，避免被当成剪贴板资源。
- 迁移分 M0–M4；**本任务未实施任何代码、未改 `backup.rs`、未迁移**，等待确认。

## 9. 剩余风险

1. **A4 是最高风险**：没有真实 ChatGPT OLE 证据，无法证明三段落点、真实 PNG 优先、预览不落盘。
2. 全量前端 25 例失败为并行/既有问题，合并前仍需其所有者清零。
3. Rust 证据来自共享工作树，不是干净快照；集成构建需在隔离快照重跑。
4. `CF_BITMAP` 未读；如果真实来源只给 GDI，需要新证据再补。
5. 缩略图队列是模块级单例，测试间可能共享状态；现测试串行通过，未做多实例并发压力。
6. `url_image.rs` 的 `be32` 目前未被使用（编译 warning），不影响行为；下轮清理时删除或接入 TIFF 分支。
7. D 方案未实施，附件备份仍不包含原图/缩略图；旧备份恢复后附件会标 `missing`。

## 10. 文档变更

- `docs/collection/DRAG_INPUT.md`：分类阶梯、读取介质/诊断字段、SSRF/代理、图片校验与命名。
- `docs/collection/CAPTURE_INBOX.md`：分页代数、类型筛选可续页、计数口径、缩略图可见范围/并发/释放、保存去重。
- `docs/collection/README.md`：附件备份 ADR 指引。
- `docs/quick-capture/README.md`：分页/计数/缩略图/保存行为。
- `docs/adr/README.md`：新增 ADR 0024 索引。
- `docs/collection/ACCEPTANCE_MATRIX.md`：本任务验收矩阵。
- 本报告。

## 11. 回滚方式

- 代码尚未提交时：按文件反向应用本任务 diff；不使用 `reset --hard`、`clean`、`checkout -- <path>`、`stash`，不覆盖其他 Agent 改动。
- 提交后：对本任务交付提交 `b322c30` 执行 `git revert b322c30`；本任务没有数据库迁移、没有备份格式升级、没有删除附件，回滚不需要数据修复。
- D 包只新增 ADR；回滚即删除 ADR 与索引条目，不影响运行时。
