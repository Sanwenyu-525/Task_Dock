# 收集 / 拖入与图片投递修复 · 交付报告

- 日期：2026-11-25
- 仓库：`D:\Develop\task_dock`
- 环境：Windows 11 家庭中文版 10.0.22631（本机）
- 任务书：`AGENT_DEVELOPMENT_PROMPT.md`
- 验收底账：[`docs/collection/ACCEPTANCE_MATRIX.md`](../../collection/ACCEPTANCE_MATRIX.md)
- **最终结论：BLOCKED**（P0-A 代码与自动化通过；P0-B 缺 Windows 实机 ChatGPT OLE 证据）

## 1. 根因结论

### 1.1 已由代码与单测证实的失败原因（四处叠加，不是单点）

| # | 缺陷 | 位置 | 后果 | 证据 |
|---|---|---|---|---|
| 1 | 载荷序列化只写了 `rename_all`，结构体字段仍是 snake_case | `dragdrop/payload.rs` | 前端读 `payload.isImage` 得到 `undefined`，图片被按普通链接/文本处理 | 契约测试 + `dragPayload.test.ts`（已加 `rename_all_fields = "camelCase"` 并保留 snake_case 兜底） |
| 2 | 图片判定主要看 URL path 扩展名 | `dragdrop/text.rs::looks_like_image_url` | ChatGPT 的 `files.oaiusercontent.com/file-…` 没有扩展名，图片名在 `rscd` 的 `filename=` 里，必然判成普通链接 | 新增 `rscd` / `Content-Disposition`（含 RFC 5987）文件名解析，单测钉住 |
| 3 | `blob:` / `data:` 没有真实字节时会降级成文本/链接 | `dragdrop/classify.rs` | 页面内预览图变成一条「看起来像地址」的文本，落点无法下载 | 新增 6b 拒绝分支 + HTML 内 `blob:` 图拒绝，`DRAG_FORMAT_UNSUPPORTED` |
| 4 | 下载侧只做「能下就下」 | `shelf/url_download.rs`、`url_image.rs`、`url_file.rs` | 无 SSRF/重定向/内容校验，SVG 可落盘；错误信息可能夹带签名 URL | 仅公网地址、DNS 钉扎、逐跳校验（≤5 跳、禁 https→http、总 20s/连接 6s）、魔数校验、SVG 默认拒绝 |

### 1.2 未取得的证据（P0-B，决定 BLOCKED）

真实 ChatGPT 拖拽时 `EnumFormatEtc` 的格式名与 TYMED、`HTML Format` 是否存在及 `<img src>` 方案、
`text/uri-list`/`UniformResourceLocatorW` 的 URL 形态、`FileGroupDescriptorW`/`FileContents` 是否存在、
`PNG`/`CF_DIB` 等图片格式的实际组合、分类器真实输入输出——**全部未采集**。

因此不能宣称「真实根因已由 OLE 证据确认」；§1.1 是代码缺陷证据，§1.2 是实机证据缺口。
已有的 `dragdrop/ole_test_source.rs` 只是 `cfg(test)` 受控 `IDataObject`，覆盖 `GetData`/TYMED
契约，不覆盖 `RegisterDragDrop` 接管、WebView2 窗口链与真实鼠标时序，不能替代真机。

## 2. 修改 / 新增文件与目的

> 工作树中同时存在多个并行任务的大量未提交改动；下表只列本任务相关文件。

### 2.1 后端（Rust）

| 文件 | 目的 |
|---|---|
| `src-tauri/src/dragdrop/text.rs` | `is_image_ext`/`path_ext`/`looks_like_image_url`（扩展名或 `rscd`/disposition 文件名语义，SVG 不算）、`filename_hint`、`filename_from_disposition`、`last_path_segment`、`is_memory_only_url` |
| `src-tauri/src/dragdrop/classify.rs` | 6b：无字节 `blob:`/`data:` 明确拒绝；HTML 内 `blob:` 图拒绝；分类阶梯与单测（23 例） |
| `src-tauri/src/dragdrop/payload.rs` | 字段 camelCase 契约（保留新旧兼容） |
| `src-tauri/src/dragdrop/windows_ole.rs` | `list_format_mediums()`（有界 64 条，返回格式名 + 原始 `tymed`）；`Drop` 后按开关记录观测 |
| `src-tauri/src/dragdrop/observe.rs`（新） | `TASKDOCK_DRAG_OBSERVE=1` 时把结构写入 `<数据目录>/drag-observe.jsonl`；不含正文/签名 URL/路径/字节；2 MiB 轮换 |
| `src-tauri/src/dragdrop/mod.rs` | 注册 `observe` |
| `src-tauri/src/shelf/url_download.rs`（新） | 公网地址校验、DNS 钉扎、手动逐跳重定向、超时/跳数上限、统一错误 |
| `src-tauri/src/shelf/url_image.rs`（新） | 下载后魔数判定、SVG 默认拒绝、托管图片落库 |
| `src-tauri/src/shelf/url_file.rs`（新） | 显式文件链接下载；复用共享 disposition 文件名解析 |
| `src-tauri/src/shelf/{mod,drop_targets}.rs`、`commands/shelf.rs` | 目录落点与下载命令接线（既有未提交实现的补齐） |
| `src-tauri/src/quick_capture/attachments.rs` | `read_image_png`（按附件 ID 查库再读文件，缺失/空文件明确报错） |
| `src-tauri/src/quick_capture/mod.rs` | `quick_capture_attachment_to_shelf`（逐张转存到暂存架，原条目保留） |
| `src-tauri/src/quick_capture/store.rs` | `CaptureState.total_count`（`COUNT(*)` 快照） |
| `src-tauri/src/lib.rs` | 注册新命令 |
| `src-tauri/Cargo.toml` / `Cargo.lock` | `percent-encoding` 直接依赖（版本已在锁文件，不新增下载） |

### 2.2 前端

| 文件 | 目的 |
|---|---|
| `src/lib/dragPayload.ts` + `.test.ts` | 载荷字段归一（camelCase 优先，snake_case 兜底）、`imageUrlOf`/`fileUrlOf` 语义 |
| `src/lib/fileDrop.ts` | 单消费者、`operationId` 只消费一次、迟到/卸载/超时释放会话 |
| `src/lib/bridge.ts` | `quickCaptureAttachmentToShelf` |
| `src/lib/contracts/models.ts` | `CaptureState.total_count?: number`（兼容旧夹具） |
| `src/store/useCaptureStore.ts` + `.test.ts`（新） | 50 条/页、`loadMore`（offset/去重/序号守卫）、后端计数快照、`remove` 递减 |
| `src/components/inbox/CaptureInboxPanel.tsx` | 附件提示、准确计数 + 已加载类型统计标注、加载更多、详情栏说明 |
| `src/components/inbox/CaptureAttachmentStrip.tsx` | 大图预览内「保存到暂存架」（逐张、busy、toast + 查看） |
| `src/components/inbox/inbox-workspace.css` | 加载更多样式 |
| `src/components/shelf/ShelfWorkspace.tsx` + `.drop.test.tsx` | 文件夹落点、图片/链接/文本分流、下载一次、失败原因 |
| `src/components/files/FilesWorkspacePanel.tsx` + `.dragLifecycle.test.tsx` | 目录行优先、单次投递、生命周期释放 |
| `src/components/capsule/InboxDropPane.tsx`（+ 既有测试） | 胶囊收集区拖入接线 |

### 2.3 文档

`docs/collection/{README,DRAG_INPUT,CAPTURE_INBOX,QUICK_CAPTURE,DATA_LIFECYCLE,ACCEPTANCE_MATRIX}.md`
（新目录）、`docs/DRAG_INPUT.md`（§4/§6 + §14 第五轮）、`docs/shelf/README.md`（§6 网页图片/文件）、
`docs/quick-capture/README.md`（图片附件 v80、分页/计数、不再声称「无图片」）、`docs/README.md`（收集入口）。

## 3. 更新后的拖拽链路

```
浏览器 / ChatGPT 页面
  │  OLE IDataObject：HTML Format / text/uri-list / PNG / CF_DIB / FileGroupDescriptor…
  ▼
windows_ole::probe（有界采样，不读全量字节）
  │  DragFacts（formats、hdrop、descriptor 数、png/dib 标志、text/html/url 截断）
  ▼
classify 证据阶梯：
  真实路径 > 虚拟文件 > 命名 PNG > URL/HTML > 文本 > DIB 兜底
  ├─ URL 无扩展名 → rscd/Content-Disposition 文件名 → is_image
  ├─ 只有 blob:/data: → Unsupported（DRAG_FORMAT_UNSUPPORTED）
  └─ 其它 → Url { isImage, isFile } / Html / Text
  ▼
payload 视图（camelCase 字段，兼容旧 snake_case）
  ▼
drag bridge：probe → 单一消费者认领 operationId → commit/discard
  ▼
落点路由（坐标命中，不猜测）
  ├─ 暂存架：hitFolder → 文件夹卡片 / 空白区
  └─ 文件工作区：hitPane → 目录行优先于窗格当前目录
  ▼
目录类落点才下载（一次）：
url_download（仅 http/https；公网 IP；DNS 钉扎；逐跳 ≤5；禁降级；20s/6s）
  → url_image（魔数：PNG/JPEG/WebP；SVG 拒绝）→ add_managed_png
  → url_file（显式文件后缀）→ 原子写入，不覆盖同名
```

## 4. 暂存架与文件工作区：实际测试结果

| 落点 | 方式 | 结果 |
|---|---|---|
| 暂存架（空白区/文件夹卡片） | Vitest + jsdom + 真实 store，后端 `invoke` mock | `ShelfWorkspace.drop.test.tsx` 48 例通过 |
| 文件夹卡片高亮与实际目标一致 | 同上 | 通过（含切到「投递目标管理」后高亮清理） |
| 文件工作区（目录行/当前目录） | Vitest + jsdom | `FilesWorkspacePanel.dragLifecycle.test.tsx` 22 例通过 |
| 图片只下载一次、失败可解释 | 同上（mock 后端返回） | 通过 |

**限制**：全部是 jsdom + mock 后端，不等于 Windows 原生 OLE 或真实下载；真实落盘/真实 ChatGPT
拖拽未验证。

## 5. 收集箱附件转换与分页

- 转换语义：转任务/转笔记/加暂存架只搬正文与链接，**图片附件留在原条目**；界面 toast 与详情栏
  明说「N 张图片仍留在原收集箱记录」；需要留存必须逐张「保存到暂存架」。
- 逐张保存：`quick_capture_attachment_to_shelf` → `read_image_png` → `shelf::add_managed_png`，
  生成独立托管副本，原条目与附件不动。
- 计数：侧栏「未处理」= `inbox_count`，「全部」= `total_count`（后端快照）；内容类型计数按已加载
  条目统计并加 `title` 说明，不冒充全量；旧后端无 `total_count` 时显示「—」。
- 分页：首屏 50 条；`loadMore` 用 `offset=items.length`，按 id 去重，`loadSeq` 丢弃过期响应；
  切换筛选重置到底。
- 测试：`useCaptureStore.test.ts` 4 例（首屏/到底/续拉去重/旧后端不猜）通过；
  `CaptureInboxPanel.test.tsx` 18 例通过。

## 6. 执行过的命令与结果

| 命令 | 结果 |
|---|---|
| `cargo test --lib dragdrop::text::tests` | 12 passed |
| `cargo test --lib dragdrop::classify::tests` | 23 passed |
| `cargo test --lib shelf::url` | 17 passed |
| `cargo test --lib dragdrop::observe` | 5 passed |
| `cargo test --lib quick_capture` | 54 passed |
| 定向 `pnpm vitest run`（dragPayload + shelf + files 生命周期 + inbox + CaptureApp + store） | 21 files / 301 tests passed |
| `pnpm typecheck` | 通过（exit 0） |
| `pnpm build` | 通过（tsc + vite，exit 0） |
| `pnpm test`（全量） | **失败**：464 files / 6499 tests，22 例失败（10 files），均不在本任务范围（剪贴板胶囊、导航显隐/契约、帮助中心、列宽、项目切换守卫、文本预览超时）；日志 `tmp/acceptance/collection-drag/pnpm-test.log` |
| Windows 实机 ChatGPT 拖拽 | **未执行（BLOCKED）** |

## 7. Windows 实机验收记录

| 项 | 记录 |
|---|---|
| 机器 | Windows 11 家庭中文版 10.0.22631（`Get-CimInstance Win32_OperatingSystem`） |
| ChatGPT 客户端/浏览器会话 | 无（`ChatGPT` 进程 0；Edge 未运行，且无可用登录态） |
| `EnumFormatEtc` 格式名 + TYMED | 未采集 |
| `HTML Format` / `<img src>` 方案 | 未采集 |
| `text/uri-list` / `UniformResourceLocatorW` | 未采集 |
| `FileGroupDescriptorW` / `FileContents` | 未采集 |
| `PNG`/`CF_DIB`/`CF_DIBV5`/`CF_BITMAP` | 未采集 |
| 分类器真实 kind / 错误码 | 未采集（仅合成用例） |
| 两个落点实际落图 | 未采集 |

已交付的诊断入口（供有登录态时 10 分钟内补齐证据）：
`TASKDOCK_DRAG_OBSERVE=1` 启动 Dev 实例 → 拖三次（暂存架/文件夹卡片/文件工作区）→
读取 `<数据目录>/drag-observe.jsonl`。字段只含格式名/TYMED、HTML 是否含图与 scheme、
URI scheme/host/路径段数/末段扩展名、文本长度、描述符数量、是否含 PNG/DIB、结果码；
不含正文、完整签名 URL、query、Cookie、图片字节或绝对路径。

## 8. 安全检查结果

- **SSRF**：只允许 http/https；解析后逐个地址校验，loopback/私网/链路本地/CGNAT/组播/未指定/
  IPv4-mapped 等一律拒绝；连接使用钉扎地址（`resolve_to_addrs`），避免二次解析绕过。
- **重定向**：`Policy::none()` 手动逐跳，每跳重校验 URL 与地址；拒绝 https→http；最多 5 跳；
  总 20s、连接 6s 上限。
- **SVG**：默认拒绝（`ACCEPT` 不再含 `image/svg+xml`），魔数前先判 SVG，错误文案说明原因；
  避免内嵌脚本/外部资源。
- **签名 URL 日志**：下载错误信息不含完整 URL；`drag-observe` 只记 URI 结构（host/路径段数/
  末段扩展名），单测断言「签名 query/正文/路径段不得出现」。
- **文件写入**：托管名由服务端生成，原子写入，不覆盖用户同名文件。

## 9. 文档更新清单

- `docs/collection/README.md`（新，领域入口）
- `docs/collection/DRAG_INPUT.md`（新，分类/载荷/落点/诊断）
- `docs/collection/CAPTURE_INBOX.md`（新，计数与分页口径、附件预览与转存）
- `docs/collection/QUICK_CAPTURE.md`（新，捕获窗口与草稿）
- `docs/collection/DATA_LIFECYCLE.md`（新，附件/孤立文件/备份边界）
- `docs/collection/ACCEPTANCE_MATRIX.md`（新，逐条状态与证据）
- `docs/DRAG_INPUT.md`（§4 判据、§6 下载边界、§14 第五轮）
- `docs/shelf/README.md`（§6 网页图片/网页文件）
- `docs/quick-capture/README.md`（v80 图片附件、分页/计数、校准「不支持图片」旧描述）
- `docs/README.md`（新增「收集与暂存」入口）
- 本报告

## 10. 剩余风险与回滚

**风险**

1. P0-B 真机证据缺失是最高风险：无法确认 ChatGPT 实际给的是 PNG 字节、HTML、还是无扩展名 URL；
   现有修复覆盖三种可能，但没有一条真机证据链。
2. 「保存到暂存架」后端读取有单测，但按钮/命令串联无自动化用例，未真机点验。
3. 全量 `pnpm test` 有 22 例并行任务失败；本任务未修，也不能据此宣称仓库整体绿。
4. 下载超时/跳数上限对慢网络大图可能偏紧；失败会提示，不静默。
5. 提交：本任务改动已进入共享整点提交 `8e113fd`（`feat(collection): 拖入分类与网页下载安全、收集箱分页计数、文件工作区落点`）。
   该提交由共享工作区生成，同时带入了少量并行任务 hunk（`lib.rs`、`bridge.ts`、文件窗格分隔条），
   在不改写历史的前提下无法拆分；工作树中其余改动属其他任务，未代交。

**回滚**

- 代码：按 §2 文件清单逐项回退即可；新增文件删除、接线命令从 `lib.rs`/`bridge.ts` 摘除。
- 数据：v80 只新增 `quick_capture_attachments` 表与文件目录，不改旧表；回退代码后旧数据仍可读，
  遗留附件文件可保留（不影响启动），确认不需要后再按数据生命周期清理。
- 依赖：移除 `percent-encoding` 直接依赖即可（`Cargo.lock` 中仍作为 reqwest 传递依赖存在）。
