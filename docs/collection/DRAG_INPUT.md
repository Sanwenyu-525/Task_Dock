# 拖入收集路径（Dragged Input）

> 原生 OLE 实现与逐轮修复记录在 [`docs/DRAG_INPUT.md`](../DRAG_INPUT.md)；本文只写
> **收集路径的契约**：拖进来的是什么、怎么判、交给谁、哪些情况必须拒绝。
> 代码事实源：`src-tauri/src/dragdrop/`、`src/lib/dragPayload.ts`、`src/lib/fileDrop.ts`。

## 1. 链路

```text
来源应用（Chrome / 资源管理器 / Outlook …）
  └─ OLE IDataObject
       └─ windows_ole：接管 IDropTarget（顶窗 + WebView 子窗）
            ├─ probe_facts：有界读取格式名 + 文本/HTML/URI 上限内内容
            ├─ classify：按证据强度得出唯一 Classification
            └─ Drop 内一次性读取字节/流 → stage 暂存 → 前端拿 operationId + 有界预览
                 └─ fileDrop：单消费者认领（每次拖放只有一个落点）
                      ├─ 最近暂存（暂存架）→ shelf::add_*
                      └─ 目录类落点（卡片 / 文件夹条目 / 文件工作区窗格/目录行）
                           → fsops::drop_paths 或 url_image / url_file 下载一次后落盘
```

关键时序约束：OLE 数据对象只在 `Drop` 返回前有效，所有 `GetData` 必须在同一次回调内完成；
`DragOver` 按 50ms 节流，`enter/over/leave` 不写诊断。

## 2. 分类阶梯（改顺序先改用例）

| 顺序 | 判据 | 结果 |
|---|---|---|
| 1 | `CF_HDROP` 且路径非空 | `local-files`（引用/托管沿用暂存架语义） |
| 2 | 本地路径 + 虚拟文件同批 | `mixed`（按分项计数；目录侧只投文件类） |
| 3 | `FileGroupDescriptorW` + `FileContents` | `virtual-files`（流式托管副本） |
| 3b | 只有 ANSI `FileGroupDescriptor` | `unsupported`（明确「暂不支持」，不让文本/HTML 顶替） |
| 4 | 命名 `PNG` / `image/png` 且字节头合法 | `image`（PNG 直通） |
| 5 | `text/uri-list` / `UniformResourceLocator(W)` / 单行 URL 文本 | `url`（`isImage` 见 §3）；**若 HTML 有非空正文，先走行 6 保留文本**，即使 URI 自身带图片扩展名 |
| 6 | `HTML Format` | `html`（提取纯文本 + 首个图片地址） |
| 6b | 文本整段只是 `blob:` / `data:` | `unsupported`（页面内存图片，无可读字节） |
| 7 | `CF_UNICODETEXT` | `text`（上限与 `shelf::MAX_TEXT_BYTES` 对齐） |
| 8 | `CF_DIB` / `CF_DIBV5` | `image`（DIB→PNG，**兜底**：常是跟随光标的预览图） |
| 9 | 其它 | `unsupported`（带格式名与 `DRAG_FORMAT_UNSUPPORTED`） |

`CF_DIB` 排最后：浏览器拖任何内容都会附一份预览位图，先取它等于把缩略图当原图保存。

## 3. 图片链接判定：域名不是证据，文件名语义才是

ChatGPT 生成图的真实形态：

```text
text/uri-list: https://files.oaiusercontent.com/file-xxxx   ← 路径无扩展名
HTML Format : <img src="https://files.oaiusercontent.com/file-xxxx">
rscd（查询串）: attachment; filename=DALL·E 2026-….webp     ← 来源声明的文件名
```

因此 `isImage` 的判定顺序是：

1. URL 末段扩展名在图片清单内；
2. 否则解析 `rscd` / `Content-Disposition` / `response-content-disposition` 里的
   `filename`（含 RFC 5987 的 `filename*`），扩展名在清单内；
3. 否则看 HTML：**HTML 无正文且含 `<img src>`** 时改用该 `http(s)` 地址并标 `is_image=true`；
   HTML 有正文（用户框选了网页文字）时仍按普通链接/文本处理，不把网页当图片。

**不按域名白名单**：同一 CDN 上既有图片也有普通文件，按域名整片标图会把附件/报表也当图片下载。
`blob:` / `data:` / `file:` 永不作可下载来源。图片清单不含 `svg`（见 §5）。

## 4. 载荷契约（前后端同源）

```text
local-files { paths, count } | virtual-files { items, count } | image { items, count }
url { url, isImage, isFile } | html { textPreview, hadImage, imageUrl? }
text { textPreview, chars } | mixed { parts[] } | unsupported { formats, reason, code }
```

- 变体名 kebab-case，字段名 camelCase：Rust 侧必须同时写
  `rename_all = "kebab-case"` 与 `rename_all_fields = "camelCase"`。只写前者会让
  `is_image` 以 snake_case 下发，前端读到 `undefined`，图片链接被静默当作普通链接
  ——这正是本轮修复的根因之一。
- `src/lib/dragPayload.ts` 的 `normalizePayloadView` 对旧进程保留 snake_case 兜底，
  但新代码只认 camelCase；Rust 序列化契约测试钉住字段名。
- 预览有界：文本 512KB / HTML 1MB / 条目 32；字节与正文留在后端，IPC 只给
  `operationId` 与预览。
- 前端永远不传路径：本地文件路径是 `paths`（来源给的真实路径），暂存内容只按
  `operationId` 取。

## 5. 落点语义

| 类型 | 最近暂存（暂存架） | 目录类落点 |
|---|---|---|
| 本地文件/文件夹 | 引用（或托管，按「添加即复制」开关） | 复制 / 移动（沿用既有冲突处理） |
| 虚拟文件 | 托管副本（流式） | 导出真实文件（流式） |
| 图片字节 | 托管 PNG | 导出 PNG |
| 网页链接 | 链接条目 | 普通链接**拒绝**；图片链接 / 明确文件链接下载一次后保存 |
| 纯文本 / HTML | 文本条目（HTML 只取纯文本） | **拒绝**（不生成 `.url`/`.txt`） |
| 混合 | 分项入库 | 只投文件类，其余计入 `skipped` |
| 未识别 | 拒绝 + 诊断 | 拒绝 + 诊断 |

下载只发生在「图片/明确文件链接拖到目录类落点」这一次，且边界为：

- 只接受 http/https 绝对地址，拒绝 URL 内嵌账号密码；
- **SSRF 防护**：请求前解析主机并校验所有地址，loopback / 私有 / link-local / CGNAT /
  保留段 / IPv4-mapped 内网地址一律拒绝；NAT64 `64:ff9b::/96`、6to4 `2002::/16`、Teredo
  `2001:0::/32` 等内嵌 IPv4 的转换地址按内嵌值判定，内嵌私网同样拒绝；
- **代理策略**：显式 `no_proxy()`，不走系统代理。走代理时目标由代理解析，`resolve_to_addrs`
  的 DNS 钉扎失效，SSRF 校验会被绕过；代理环境宁可下载失败也不放开直连钉扎；
- **逐跳重定向**：不交给客户端自动跟随，每一跳重新校验 URL 与地址，拒绝 https→http 降级，
  最多 5 跳；20s 总超时（所有跳共享）、6s 连接超时；
- 图片 32 MiB、文件 128 MiB 上限；超限直接失败，不写半截文件；
- 图片按字节魔数识别（PNG/JPEG/GIF/WebP/BMP/ICO/TIFF/AVIF/HEIC/HEIF），扩展名以字节为准；
  落盘前再做真实解码/尺寸校验（PNG 完整解码；其它常见格式有界解析宽高），单边 4096、
  总像素 1600 万；AVIF/HEIC 没有安全解码器时明确拒绝，不只信魔数；
- 图片文件名优先级：`Content-Disposition` → 签名 URL 的 `rscd`/`response-content-disposition`
  → 最终 URL 路径末段；扩展名始终以真实字节为准，统一经过 Windows 路径清洗；
- **SVG 默认拒绝**：SVG 是带脚本/外链能力的 XML，只检查 `<svg` 不足以证明安全
  （`<foreignObject>`、`xlink:href`、内联事件都能绕过）；需要时另设净化流程；
- 登录页/错误页/空响应一律不落盘；错误文案不含带签名的 URL。

## 6. 前端认领生命周期（`src/lib/fileDrop.ts`）

- **单消费者**：每次拖放只有一个处理器拿到 payload；先注册且命中者胜出，其余收到 `null`。
- 每个 `operation_id` 有独立会话；`enter → over → payload/drop/leave` 由会话表串起来，
  迟到的 payload 只在会话仍有效时投递一次，过期或已消费即释放（`discard`）。
- 落点判定必须与后端一致：高亮用 `DragProbe.canShelf/canDirectory`，松手实际提交用
  同一份 payload 与同一命中结果，不允许「高亮了一个目标、松手落到另一个」。
- 暂存架文件夹条目要求 `kind=folder` 且 `original_path` 存在、`exists_state!=missing`；
  文件工作区优先命中目录行，其次窗格当前目录。

## 7. 诊断（默认关闭）

`TASKDOCK_DRAG_OBSERVE=1` 时，每次 `Drop` 向 `<数据目录>/drag-observe.jsonl` 追加一行结构性
观测（实现 `src-tauri/src/dragdrop/observe.rs`，文件上限 2 MiB）：

- `EnumFormatEtc` 的格式名（≤64 条）与每个格式**声明支持**的 TYMED（HGLOBAL/FILE/ISTREAM/ISTorage/GDI/MFPICT/ENHMF）；
- 每次实际 `GetData` 的 `requested` 与 `STGMEDIUM.tymed` **实际返回**介质、字节数、稳定结果码
  （最多 64 条）；两者分开记录，避免把「声明支持 ISTREAM」误当成「这次真的返回了 ISTREAM」；
- `HTML Format` 是否存在、是否含 `<img>`、`img src` 的 scheme；
- URI 的 scheme / host / 路径段数 / 末段扩展名；
- 文本字符数、`FileGroupDescriptorW` 数量、是否只有 ANSI 描述符、PNG / DIB 标志；
- 分类 kind、稳定错误码；
- 图片解码结果（来源、字节数、宽高、结果码）；
- 暂存最终结果（成功/失败/跳过数量、`ok|partial|failed`、第一条失败码）。

PNG 读取先按 `TYMED_HGLOBAL`，再按 `TYMED_ISTREAM`（有界、检查短读/空流，按实际
`STGMEDIUM.tymed` 释放）；`CF_DIBV5`/`CF_DIB` 只作为预览兜底，真实 PNG/虚拟文件优先。

**不记录**：完整 URL（query/签名）、Cookie、图片字节、正文、本地绝对路径、错误说明原文。
它回答「系统给了什么格式」，不回答「用户内容是什么」。

## 8. 已知限制

1. 接管 `IDropTarget` 后无法复刻 Tauri 内置 Drop 的 `assetProtocol` 放行；暂存架图片走
   `shelf_read_image`，不受影响。
2. Windows 才能接管原生 OLE；其它平台退回 Tauri 内置事件（只支持本地路径）。
3. 真实浏览器/邮件客户端的格式组合必须真机取证；受控 OLE 测试源
   （`src-tauri/src/dragdrop/ole_test_source.rs`）只覆盖 `GetData` 契约，不覆盖
   `RegisterDragDrop`、WebView2 窗口链与真实鼠标时序。
