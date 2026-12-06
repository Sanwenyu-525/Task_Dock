# 剪贴板分组复制与整组粘贴统一架构

> **文档状态**：现行（2026-11-29 文档先行并独立审查，同日实施；同日第二轮整改，
> 见 [group-copy-paste-remediation.md](group-copy-paste-remediation.md)）
> **实现状态**：IMPLEMENTED（2026-11-29，Rust 侧 resolver/manual_copy/paste/platform 与
> 前端预算对齐、CopyReport additive 字段已落地；`clipboard-copy-progress` 进度事件与
> Windows 真机矩阵未实施，见 11.5 与第 9.1 节标注）
> **测试记录更正（2026-11-29 第二轮）**：`probe_group_copy.rs` 当时调用的是
> `engine::group_rich_html` 旧路径，不是 `manual_copy` 端到端；11.7 中「重构后真实分组回归」
> 的旧表述已更正，第二轮改由注入写入的 13 类端到端用例验证新链路。
> **适用范围**：Task Dock 智能剪贴板的「复制整组（手动粘贴）」与「整组粘贴（自动 Ctrl+V）」
> **代码锚点**：`src-tauri/src/clipboard/resolve.rs`、`src-tauri/src/clipboard/manual_copy.rs`、
> `src-tauri/src/clipboard/paste.rs`、`src-tauri/src/commands/clipboard.rs`、
> `src/lib/clipboardUi.ts`
>
> 实施记录（命令/退出码）见 `tmp/acceptance/group-copy-paste/implementation.log`。
> 文中的 `IMPLEMENTED / TESTED / VERIFIED` 只在对应代码、命令输出或真机记录存在时才允许标记；
> 未验证项一律保留 NOT VERIFIED，不得虚标。

---

## 第一章 产品需求

### 1.1 两个操作的产品定义

纯图片组的主按钮「复制整组图片」使用[文件模式](06-copy-paste-protection.md#文件模式-clipboard_copy_group_files)。
以下手动复制的富文本设计适用于其他分组的默认操作，以及纯图片组明确选择「复制为富文本」时。

| 操作 | 用户动作 | 系统职责 | 最终输出位置 |
|---|---|---|---|
| 复制整组（手动粘贴） | 点击分组卡片/详情页的「复制整组」 | 读取整组、按组内顺序生成一份富文本文档，一次写入 Windows 系统剪贴板 | 用户稍后自行切换应用并按 `Ctrl+V` |
| 整组粘贴（自动粘贴） | 选择目标窗口，点击逐项粘贴 | 读取整组，逐条写入系统剪贴板，激活目标窗口，逐条发送 `Ctrl+V`，记录每一项状态 | 目标窗口逐项接收 |

两者输入相同（同一个分组、同一组条目、同一套资产），但**输出语义不同**：

- 复制整组是**一份文档**：文字、图片、链接、HTML 按顺序组成一份可粘贴的富文本；用户手动决定粘贴到哪个应用。
- 整组粘贴是**一个执行队列**：每一项单独成为一次剪贴板写入和一次按键，必须保留目标窗口预检、PID/HWND 校验、队列、取消、续跑、异常恢复和原始剪贴板恢复保护。

因此不能把自动粘贴改成「整组富文本一次写入 + 一次 Ctrl+V」；也不能让复制整组复用自动粘贴的逐项状态机。两者共享内容解析，不共享输出流程。

### 1.2 共同能力

- 读取分组与组内 `position` 顺序；
- 读取条目原始内容（文本 / URL / HTML / 图片 / 文件列表）；
- 读取图片原始资产并透明解密；
- 校验图片格式、尺寸、可读性；
- 解析文件真实路径；
- 识别内容类型和空内容；
- 计算资源预算；
- 对失败产生可诊断的错误，不得伪造成功。

### 1.3 用户操作路径

**复制整组（手动）**

1. 分组卡片「复制整组」或分组详情页「复制整组」；
2. 系统读取整组并生成富文本；
3. 写入 `HTML Format` + `CF_UNICODETEXT`（一次打开/一次提交）；
4. 提示成功或部分成功，显示条目数、图片成功/失败数量、失败原因；
5. 用户切换到 Word、浏览器富文本编辑器、聊天软件等，按 `Ctrl+V`。

**整组粘贴（自动）**

1. 分组详情页/多选栏进入逐项粘贴面板；
2. 选择目标窗口（同时记录 HWND + PID）；
3. 后端预检窗口，建立粘贴任务，按组内顺序逐项写入并发送 `Ctrl+V`；
4. 前端展示每一项「已发送 / 失败 / 不确定」，支持取消与续跑；
5. 结束后按既有策略恢复原剪贴板（仅当内容仍属于本次写入时）。

### 1.4 失败时的交互反馈

- **完全成功**：所有内容已写入；所有图片真实进入 `HTML Format` 的 `data:` 图像；提示「复制成功」。
- **部分成功**：至少一项内容或一种格式失败，但仍有可用内容写入；必须提示失败数量与原因，不能只报「复制成功」。
- **完全失败**：主格式（`CF_UNICODETEXT`）未写入，或没有任何可用内容；返回错误，不写占位文档。
- **纯文本降级**：`HTML Format` 写入失败时，系统剪贴板只剩纯文本；此时图片不会被目标应用看到，必须报告为部分成功，不能把纯文本里的 `[图片：...]` 计为图片复制成功。

---

## 第二章 当前架构调查

> 本章是**实施前调查快照**（2026-11-29 上午），描述的是重构前代码；实施后的现行调用链
> 以第三章与 `resolve.rs` / `manual_copy.rs` 为准。

### 2.1 复制整组完整调用链（本轮源码核对）

```
ClipboardGroupCard.onCopyRich
  └─ ClipboardWorkspace.useCopyActions.onCopyGroup(group, "rich")
       └─ bridge.clipboardCopyGroupRich(group.id)
            └─ commands/clipboard.rs::clipboard_copy_group_rich
                 ├─ load_group_items(rt, group_id)
                 │    └─ store::get_group(&db, group_id)
                 │         └─ SELECT ... ORDER BY gi.position   （组内顺序事实源）
                 └─ copy_rich_impl(rt, &items)
                      ├─ engine::group_rich_html(items, &|id| store::image_png(...))
                      │    ├─ 文本 → escape_html + <br/>
                      │    ├─ URL → <a href>
                      │    ├─ HTML → sanitize_html（单条 >512KB 降级为文本）
                      │    ├─ 图片 → store::image_png → base64 data URI（6MB 预算）
                      │    └─ 图片失败/超预算 → <p>[图片：preview]</p> + warning
                      ├─ ClipboardPayload::Text { text: plain, html: Some(html) }
                      ├─ payload_bytes(payload)
                      └─ platform::write_payload_notifying(&payload, &rt.self_write)
                           └─ write_guarded_notifying
                                └─ write_guarded_inner
                                     ├─ OpenClipboard（进程访问锁）
                                     ├─ EmptyClipboard
                                     ├─ write_formats → write_formats_with
                                     │    ├─ CF_UNICODETEXT（必需）
                                     │    └─ HTML Format（辅助；失败只记 degraded）
                                     └─ CloseClipboard
```

**本轮核实的关键事实**

1. `engine::group_rich_html` 当前固定 `const EMBED_BUDGET: usize = 6 * 1024 * 1024`，按 base64 长度估算；预算内才生成 `<img src="data:image/png;base64,...">`，否则生成 `<p>[图片：{preview}]</p>` 并追加 warning。
2. 纯文本备用格式**始终**写 `[图片：{preview}]`；这是纯文本编辑器的合理降级，但不等价于图片已经复制。
3. `store::image_png` 当前实现为 `read_asset_plain(...).ok().flatten()`，会把「资产记录缺失」「文件缺失」「读取失败」「DPAPI/AES-GCM 解密失败」全部吞成 `None`；`group_rich_html` 只能得到「超过 6MB 或原文件不可读」这一条模糊原因。
4. `platform::write_payload_notifying` 只返回 `u32` 序列号；内部 `WriteOutcome::Written { effective, degraded, .. }` 的 `degraded` 被丢弃。`copy_rich_impl` 即使 HTML 写失败，仍返回 `mode: "html"`、`warnings` 只有一条泛化提示，前端会显示「已复制」。
5. `copy_rich_impl` 固定追加「已写入富文本；目标应用若不支持 HTML 将退回纯文本」，没有区分「HTML 已写入」和「HTML 写入失败」。
6. `platform::write_formats_with` 对 `ClipboardPayload::Text` 的规则是：`CF_UNICODETEXT` 必需，失败整体失败；`HTML Format` 辅助，失败只加入 `degraded` 并从 `effective.html` 剔除。这个规则本身合理，但命令层没有消费 `degraded`。
7. `engine::cf_html` 使用 `EMPTY_HEADER.len()` 作为 `StartHTML`，`prefix.len()`、`fragment.len()`、`suffix.len()` 都是 Rust `str::len()`，即 **UTF-8 字节长度**；头部偏移计算方式正确，但缺少直接验证实际字节切片的专项测试。
8. `group_rich_html` 对图片统一写 `image/png`；数据库 `ClipboardItem` 没有 MIME 字段，资产采集侧统一编码 PNG，当前资产事实为 PNG 容器。
9. 组内顺序由 `store::get_group` 的 `ORDER BY gi.position` 保证；`group_rich_html` 按传入 `items` 顺序追加，没有并行读取，顺序当前成立。
10. `copy_files_impl` 是独立文件/图片路径模式；图片通过 `store::image_abs_path` 解密并落到 `transient/<id>-image.png`，与富文本模式不是同一条路径。

### 2.2 整组粘贴完整调用链

```
PastePanel（选择目标窗口）
  └─ bridge.clipboardPasteGroup / clipboardPasteItems
       └─ commands/clipboard.rs::clipboard_paste_group
            └─ paste::PasteManager::start(group_id, target_hwnd, expected_pid, item_ids)
                 ├─ precheck 目标窗口（HWND/PID）
                 ├─ begin：加载设置/时序，创建或重置 job
                 ├─ seed_paste_items：按组内顺序建立粘贴项
                 └─ worker 异步循环
                      ├─ store::get_item(&db, id)
                      ├─ payload_for_item(&db, &root, &item)
                      │    ├─ IMAGE → store::image_png（真实 PNG 载荷）
                      │    ├─ FILES → 过滤 Path::is_file，空则 NotFound
                      │    ├─ HTML → html_to_text 兜底
                      │    └─ 其他 → 文本
                      ├─ platform::write_payload_notifying / 内容守卫
                      ├─ 目标窗口聚焦、PID/HWND 复核、Ctrl+V
                      └─ record_paste_input_sent_step / record_paste_step
```

**本轮核实的关键事实**

1. `PasteManager` 已具备单条图片真实载荷写入（`ClipboardPayload::Image` 写注册格式 `"PNG"`，辅助 `CF_DIB`），不依赖富文本 data URI。
2. `payload_for_item` 自己实现了一套「条目 → 载荷」逻辑，与 `group_rich_html` 的图片读取、文本/HTML/文件处理是两套代码；这就是本次要收敛的重复逻辑。
3. `PasteManager` 的状态机、目标窗口预检、取消、续跑、不确定项处置、原剪贴板恢复保护必须保留；本次只替换「取条目 → 载荷」这一段。
4. `paste.rs` 的 worker 在每项写入前调用 `store::get_item`，顺序由任务种子/队列保证；统一 resolver 必须保持这一顺序。

### 2.3 当前数据模型与图片数据流

**数据模型（只列本次相关字段）**

- `clipboard_items`：`id, kind, text, html, preview, byte_size, image_width, image_height, file_paths, ...`；`kind ∈ text|url|html|image|files`。
- `clipboard_assets`：`id, item_id, role ∈ image|thumb, path（相对剪贴板根目录）, byte_size, width, height`；图片原始资产与缩略图落盘，二进制不入库。
- `clipboard_group_items`：`group_id, item_id, position, origin, added_at`；`position` 是组内顺序事实源，不作 `UNIQUE(group_id, position)`，重排由事务内重写保证。
- `ClipboardItem` **没有** MIME 字段、没有资产绝对路径字段；MIME 当前由采集侧统一 PNG 约定承担。

**图片从数据库到系统剪贴板的完整数据流**

```
clipboard_assets.path (相对路径)
  → root.join(path)（root = data_dir/clipboard）
  → std::fs::read
  → secure::decrypt_blob_if_encrypted(aad = tdclip|asset|role|item_id|v1)
  → 明文 PNG（Zeroizing<Vec<u8>>，仅调用栈内）
  → [复制整组] base64 → data:image/png;base64,...
  → engine::cf_html → "HTML Format"（UTF-8 字节）
  → GlobalAlloc + SetClipboardData
  → 目标应用选择 HTML Format 或 CF_UNICODETEXT
```

**加密图片的读取与解密**

- `store::read_asset_plain` 查 `clipboard_assets`，读文件，再调用 `secure::decrypt_blob_if_encrypted`。
- 密文格式为 `tdclb1` 容器；AAD 绑定 `item_id + role`，防止资产互换。
- CEK 来自 DPAPI 信封；CEK 未加载、信封不可用或 AES-GCM 校验失败时返回 `AppError::Unavailable/Validation`。
- 旧明文 PNG 无前缀，`decrypt_blob_if_encrypted` 原样返回，兼容迁移前资产。
- **当前问题**：`store::image_png` 用 `.ok()` 吞掉上述错误，复制整组无法区分「缺资产」「缺文件」「密钥未加载」「解密失败」「图片损坏」。

**图片格式转换在哪里执行**

- 采集侧：`image::normalize_clipboard_png` 统一编码 PNG（透明像素归一化）。
- 复制整组：无格式转换，直接把明文 PNG 字节 base64 内嵌。
- 单条图片复制/自动粘贴：`platform::write_formats_with` 写 `"PNG"` 注册格式；辅助 `CF_DIB` 由 `image::decode_png_rgba` + `rgba_to_dib` 生成。
- 文件模式：`store::image_abs_path` 对密文图片解密并写 `transient/<item_id>-image.png` 供 `CF_HDROP` 使用。

**图片读取失败 / 超限当前处理**

- 读取失败：`image_png` 返回 `None` → `group_rich_html` 生成 `[图片：preview]` 占位符 + warning；复制命令仍返回成功。
- 超过 6MB 总预算：后续图片不再内嵌 → 同样占位符 + warning；复制命令仍返回成功。
- 图片损坏：`image_png` 不校验 PNG，可能把损坏字节内嵌；目标应用可能显示失败或退回纯文本。
- 加密失败：与「文件缺失」无法区分，用户只看到「超过 6MB 或原文件不可读」。

**HTML 和纯文本如何写入系统剪贴板**

- `ClipboardPayload::Text { text, html }`：先 `CF_UNICODETEXT`（UTF-16LE + NUL），再 `HTML Format`（`engine::cf_html(html)` 的 UTF-8 字节）。
- 一次 `OpenClipboard` → `EmptyClipboard` → 依次 `SetClipboardData` → `CloseClipboard`；不是先写 HTML 再单独写文本。
- `HTML Format` 注册格式名为 `"HTML Format"`；`CF_UNICODETEXT` 是标准格式。
- 剪贴板被其他程序占用：`open_clipboard` 有限重试，仍失败返回 `AppError::Validation("剪贴板被其他程序占用，请稍后重试")`；清空后主格式失败会尽力恢复写入前内容。

### 2.4 两个操作的重复逻辑与必须独立的逻辑

**当前重复实现**

| 能力 | 复制整组当前实现 | 自动粘贴当前实现 |
|---|---|---|
| 分组/条目读取 | `load_group_items` → `store::get_group` | `PasteManager` 的 `seed_paste_items` / `store::get_item` |
| 文本/HTML 空内容判断 | `group_rich_html` 内部 | `payload_for_item` 内部 |
| 图片读取 | `store::image_png` | `store::image_png` |
| 图片校验 | 无 | 无（只要求 `Some`） |
| 文件路径过滤 | 富文本只列文件名 | `Path::is_file()` 过滤 |
| HTML 转文本 | `group_rich_html` 内部 | `engine::html_to_text` |
| 错误诊断 | 一条模糊 warning | `NotFound("图片文件缺失")` 等 |

**必须保持独立**

- 整组 HTML 组装、data URI 编码、`CF_HTML` 写入；
- `CF_UNICODETEXT` 纯文本降级；
- 目标窗口预检、HWND/PID 校验、聚焦、`Ctrl+V`；
- 粘贴队列、取消、续跑、不确定项、原剪贴板恢复；
- 前端粘贴面板的逐项状态展示。

### 2.5 本轮真实取证（不是历史推断）

**真实数据（dev 数据目录，只读元数据，不输出正文）**

- 分组 `5de768b5-22eb-4972-bd3b-b7ad5bb7f2ac`，名称「截图 · Snipaste」，2 个条目，均为图片，尺寸 `1743×1020`。
- 资产字节：`206,798` 与 `174,958`；文件头均为 PNG 签名；`clipboard_encrypt_history=false`，资产为明文 PNG。
- 该组 base64 估算约 `0.49 MB`，远低于 6MB。

**当前代码实测（重构前旧路径；`cargo test --test probe_group_copy -- --nocapture`，临时诊断测试）**

> **更正（2026-11-29 第二轮）**：该探针调用 `engine::group_rich_html`，不经过
> `resolve`/`manual_copy`，只能证明旧路径在真实数据上可写出；不能作为新实现端到端证据。
> 第二轮已重写探针，见 [group-copy-paste-remediation.md](group-copy-paste-remediation.md)。

```
group=截图 · Snipaste items=2
item ... kind=image dims=1743x1020 png=Some(206798)
item ... kind=image dims=1743x1020 png=Some(174958)
html bytes=509195 plain bytes=63 imgs=2 warnings=[]
write outcome=Written { seq: ..., effective: Text { html: Some(...) }, degraded: [] }
clipboard text=41 html=509353 imgs=2
```

结论：**当前代码对该真实两组图片可以生成 2 个 data URI，写入后系统剪贴板 HTML 仍含 2 个 `<img>`，没有 degraded。**

**Word 真机探针（当前产品载荷）**

- 用 `Word.Application` 新建文档，`Range.Paste()` 粘贴上述系统剪贴板；
- `InlineShapes.Count=3`（2 张图片 + 1 条 `<hr/>` 水平线），`word/document.xml` 中 2 个 `<w:drawing>` + 1 个 `<w:pict>`；
- 文本为「第一段文字 / 第二段文字 / 链接 / 第三段文字」；
- 说明：**Word 能从 Task Dock 当前写出的 `CF_HTML` + data URI 粘贴出真实图片**。

**因此，用户报告的「两张图片变成 `[图片：...]`」不能简单归因于 6MB 预算。** 当前已确认的可能路径是：

1. 另一个分组中某张图片资产缺失/解密失败/损坏，`image_png` 返回 `None`，HTML 变成占位符，但命令仍报成功；
2. 图片总量超过预算，后续图片变成占位符，但命令仍报成功；
3. `HTML Format` 写入失败，系统剪贴板只剩 `CF_UNICODETEXT` 占位符，命令仍报成功；
4. 目标应用最终选择纯文本格式（例如纯文本输入框），这是应用能力限制，但当前 UI 没有告诉用户「图片没有被复制」。

本次改造必须让上述四种情况都可诊断、可计数、可反馈，而不是继续用一条模糊 warning 掩盖。

---

## 第三章 目标架构

### 3.1 总体结构

```
                 Clipboard Group
                       │
                       ▼
            ┌─────────────────────┐
            │ Group Content       │
            │ Resolver            │  统一读取/解密/校验/预算/诊断
            │ resolve.rs          │  不接触窗口、Ctrl+V、最终格式
            └──────────┬──────────┘
                       │ ResolvedGroup
          ┌────────────┴────────────┐
          ▼                         ▼
┌──────────────────┐      ┌──────────────────────┐
│ Manual Copy      │      │ Automatic Paste      │
│ Adapter          │      │ Adapter              │
│ manual_copy.rs   │      │ paste.rs（现有）      │
│                  │      │                      │
│ HTML 组装        │      │ 逐项 payload_for_item │
│ CF_HTML          │      │ 目标窗口/队列/Ctrl+V  │
│ CF_UNICODETEXT   │      │ 取消/续跑/恢复        │
└────────┬─────────┘      └──────────┬───────────┘
         ▼                            ▼
   用户手动 Ctrl+V              目标窗口逐项接收
```

### 3.2 Group Content Resolver 职责

新增 `src-tauri/src/clipboard/resolve.rs`，只做内容正确性：

- 接收 `&Db`、`&Path`（剪贴板根目录）、`&[ClipboardItem]`、`ResolvePolicy`；
- 保持传入顺序，逐项解析，不并行改变顺序；如未来并行读取，必须按 `index` 回填；
- 读取文本 / URL / HTML / 图片 / 文件；
- 图片：通过 `store` 的资产读取接口拿到明文字节，透明解密，校验 PNG 签名/尺寸，返回真实字节、MIME、宽高；
- 文件：过滤不存在的路径，保留真实存在的路径；
- 空内容、资产缺失、解密失败、图片损坏、超预算、文件缺失 → 返回结构化 `ResolveIssue`，不抛出会丢失上下文的字符串；
- 计算 `image_total / image_ok / image_failed`、总字节和预算使用量；
- 返回 `ResolvedGroup`，不写剪贴板、不激活窗口、不发按键、不生成前端文案。

**不负责**：`CF_HTML` 头部、HTML 拼接、`SetClipboardData`、窗口激活、`Ctrl+V`、toast、数据库写入。

### 3.3 Resolved Group 数据结构（实施时按现有类型落地）

```rust
pub struct ResolvedGroup {
    pub group_id: String,
    pub items: Vec<ResolvedItem>,
    pub stats: ResolveStats,
    pub issues: Vec<ResolveIssue>, // 组级问题（空组、超过条目上限等）
}

pub struct ResolvedItem {
    pub index: usize,          // 原始位置，从 0 开始
    pub item_id: String,
    pub kind: String,
    pub content: Option<ResolvedContent>,
    pub issue: Option<ResolveIssue>,
}

pub enum ResolvedContent {
    Text { text: String },
    Url { text: String, url: String },
    Html { html: String, text: String },
    Image {
        bytes: Zeroizing<Vec<u8>>,
        mime: &'static str,   // 当前只接受 image/png
        width: u32,
        height: u32,
        byte_len: usize,
    },
    Files { paths: Vec<PathBuf> },
}

pub struct ResolveStats {
    pub item_total: usize,
    pub text_count: usize,
    pub html_count: usize,
    pub url_count: usize,
    pub file_count: usize,
    pub image_total: usize,
    pub image_ok: usize,
    pub image_failed: usize,
    pub image_bytes: usize,
    pub order_preserved: bool,
}
```

设计约束：

- `ResolvedContent::Image` 持有原始 PNG 字节；只读取一次，HTML 适配器直接 base64，不再二次读盘。
- `bytes` 使用 `Zeroizing<Vec<u8>>`，生命周期限制在本次复制调用内；`ClipboardPayload::Image` 需要 `Vec<u8>` 时只做一次必要拷贝，并尽快丢弃 `Zeroizing`。
- `ResolvedItem.content` 与 `issue` 互斥：成功项 `Some(content)`，失败项 `None + Some(issue)`；不允许「content 是占位文本但 issue 为空」这种伪成功。
- `index` 是组内原始下标；前端和报告使用 `index + 1` 展示「第 N 项」。
- 临时解密文件路径不进入 `ResolvedContent`，不作为长期业务数据；文件模式仍复用既有 `store::image_abs_path` / `transient` 生命周期。

### 3.4 Manual Copy Adapter 职责

新增 `src-tauri/src/clipboard/manual_copy.rs`：

- 调用 resolver 获取 `ResolvedGroup`；
- 按 `index` 顺序拼 HTML：
  - 文本：`escape_html` + `<br/>`；
  - URL：`<a href="...">...</a>`；
  - HTML：复用 `engine::sanitize_html`（整组是新建文档，必须净化；单条复制保持原有原始 HTML 语义）；
  - 图片：成功项生成真实 `<img src="data:image/png;base64,...">`；
  - 图片失败项：生成明确的「图片未复制」占位文本，不生成伪图片；
  - 文件：富文本中列文件名，并提示「需要文件本体请使用复制文件」；
- 组装纯文本备用格式：文字 + `[图片：preview]` 占位 + 文件名 + URL；
- 一次性构造 `ClipboardPayload::Text { text, html }`；
- 调用 `platform` 的详细写入接口，拿到 `effective/degraded`；
- 根据实际 `effective` 生成 `CopyReport`：只有 `effective.html` 存在且其中含真实 data URI 时才计 `image_copied`；
- 不把纯文本占位符计入图片成功；
- 不负责窗口与按键。

### 3.5 Automatic Paste Adapter 职责

保留 `PasteManager`，只把 `payload_for_item` 改为调用 resolver：

- `resolve::resolve_item(db, root, item, ResolvePolicy::paste_item())`；
- 将 `ResolvedContent` 映射为现有 `ClipboardPayload`；
- 保留 `KIND_IMAGE` 真实 PNG、`KIND_FILES` 真实路径、`KIND_HTML` 的 `html_to_text` 兜底、空内容 NotFound；
- 保留目标窗口预检、PID/HWND 复核、队列、取消、续跑、原始剪贴板恢复；
- 不把自动粘贴改成整组富文本一次写入。

### 3.6 依赖方向

```
commands/clipboard.rs
  ├─ resolve.rs（纯内容）
  ├─ manual_copy.rs（复制输出）
  └─ paste.rs（自动输出）
        └─ resolve.rs
store.rs（数据库/资产/文件）
secure.rs（解密）
engine.rs（HTML 净化/文本转换）
platform.rs（Win32 格式读写）
```

- `resolve.rs` 只能向下依赖 `store/secure/image/engine`，不能反向依赖 `commands/manual_copy/paste`；
- `manual_copy.rs` 依赖 `resolve/engine/platform`，不依赖 `paste`；
- `paste.rs` 依赖 `resolve/platform/store`，不依赖 `manual_copy`；
- 不允许出现 `resolve → manual_copy → resolve` 循环。

### 3.7 数据生命周期与资源释放

- 一次复制调用内：`ResolvedGroup` 持有图片明文 → 生成 HTML/base64 → `ClipboardPayload` → 写入系统剪贴板 → 函数返回后释放。
- 复制整组不落任何临时明文文件；图片只在内存中存在。
- 自动粘贴：每项解析 → 写剪贴板 → 发送按键 → 下一项；单项图片字节在写入后释放；不跨项累积。
- 文件模式：仍由 `store::image_abs_path` 生成 `transient/<id>-image.png`，由既有 `purge_transient_assets` 清理；不把该路径写入数据库。
- 失败/取消：`ResolvedGroup` 随函数返回释放；不留下临时文件；不把半成品写入剪贴板（主格式失败时由 `write_guarded_inner` 尽力恢复原内容）。

### 3.8 为什么不是两套独立实现，也不是一个大而全的复制服务

- **两套独立实现**：图片读取/解密/校验/顺序/错误分类会继续漂移；复制整组修好后，自动粘贴仍可能用另一套错误规则。
- **一个大而全的复制服务**：会把窗口激活、按键、剪贴板格式、前端提示都塞进一个服务，自动粘贴的状态机被稀释，复制整组也被迫承担不需要的窗口逻辑；测试边界不清。
- **一个 resolver + 两个 adapter**：内容正确性只维护一份；输出策略各自独立；自动粘贴的队列和目标窗口能力不被破坏；复制整组的 HTML/格式策略可以单独测试。

---

## 第四章 内容类型契约

| 类型 | 读取 | 解析/规范化 | 复制整组输出 | 自动粘贴输出 | 失败行为 |
|---|---|---|---|---|---|
| 纯文本 `text` | `item.text` | 保留原文；HTML 转义；换行 `<br/>` | `<p>` 文本；纯文本保留换行 | `ClipboardPayload::Text { html: None }` | 空文本 → `CONTENT_EMPTY`，不写空内容 |
| 链接 `url` | `item.text` 作为 URL | trim；空则失败；不擅自改写 URL | `<a href="...">...</a>`；纯文本保留 URL | `Text { html: None }`；由目标应用自行识别 | 空 URL → `CONTENT_EMPTY` |
| HTML `html` | `item.html` + `item.text` | 空 HTML 时回退文本；复制整组净化；单条复制保留原始 HTML | 净化后的 HTML 片段；纯文本用 `html_to_text` 兜底 | `Text { html: Some(item.html) }`（保持原语义） | HTML 与文本都空 → `CONTENT_EMPTY` |
| 图片 `image` | `clipboard_assets` role=image → 解密 → PNG 字节 | 校验 PNG 签名/IHDR；校验宽高；MIME 目前只接受 `image/png` | 真实 `<img src="data:image/png;base64,...">`；失败项明确占位 | `ClipboardPayload::Image { png, width, height }` | 资产缺失/解密失败/损坏/超预算 → 结构化 issue；不伪造成功 |
| 文件列表 `files` | `item.file_paths` | 只保留 `Path::is_file()` 的真实路径；不做路径拼接 | 富文本列文件名；需要文件本体用「复制文件」 | `ClipboardPayload::Files { paths }` | 全部不存在 → `FILE_MISSING`；部分缺失 → warning + 保留存在项 |
| 混合内容 | 按 `position` 逐项 | 每项独立解析，顺序不变 | 一项一段，图片/文字/链接按原顺序 | 逐项写入，逐项 Ctrl+V | 单项失败只影响该项，不改变其他项顺序 |

**边界规则**

- 空分组：命令层返回 `Validation("分组为空")`，不写剪贴板。
- 单条 HTML：保持现有语义，不强制净化（用户复制单条网页时可能保留原样式）；整组复制是新建文档，必须净化。
- HTML 条目超过 `MAX_HTML_BYTES`（512KB）：降级为文本，并记录 issue；不能静默截断成半截 HTML。
- 图片只接受 PNG：当前采集链路统一 PNG；若未来出现 JPEG/WebP，必须在 resolver 中显式检测并转换，不能把非 PNG 字节标成 `image/png`。
- 文件路径不写入日志；只记录条目 ID/数量/错误码。

---

## 第五章 Windows 剪贴板格式设计

### 5.1 格式矩阵

| 格式 | 本功能是否使用 | 适用场景 | 说明 |
|---|---|---|---|
| `CF_HTML`（注册名 `"HTML Format"`） | **使用（核心）** | 复制整组的文字 + 多图 + 链接 | 一份 HTML 文档，支持多张 data URI 图片；Word/浏览器富文本编辑器可识别 |
| `CF_UNICODETEXT` | **使用（必需）** | 所有纯文本目标、富文本目标的降级 | UTF-16LE + NUL；图片只能是 `[图片：...]` 文本占位，不能表达真实图片 |
| `CF_DIB` | 复制整组**不使用**；单条图片复制/自动粘贴使用 | 只接收位图的旧应用 | 一份 DIB 只能表达一张图片；若在整组富文本中同时写 DIB，偏好位图的应用可能只粘贴一张图并丢失文字，语义错误 |
| `CF_DIBV5` | **不使用** | 需要 alpha 的位图应用 | 当前没有整组多图位图语义；单条图片路径已有 PNG+DIB，足够覆盖现状 |
| `CF_HDROP` | 复制整组**不使用**；文件模式使用 | 资源管理器/文件接收应用 | 整组富文本不是文件列表语义；文件本体走「复制文件」独立模式 |
| 注册格式 `"PNG"` | 单条图片复制/自动粘贴使用 | 支持 PNG 的应用 | 原始 PNG 字节；整组不使用 |
| `Rich Text Format` | **不使用** | Word 富文本备选 | 需要完整 RTF 图片编码与测试；当前 `CF_HTML` 已在 Word 实测可粘贴多图，暂不引入第二套富文本编码 |

**结论**：复制整组至少写 `CF_HTML` + `CF_UNICODETEXT`；不写 `CF_DIB/CF_DIBV5/CF_HDROP`，避免目标应用选错格式导致「只得到一张图」或「只得到文件列表」。单条图片复制和自动粘贴继续使用 `PNG + CF_DIB`，与整组策略独立。

### 5.2 为什么多图混合文字不能只写 `CF_UNICODETEXT`

`CF_UNICODETEXT` 是纯文本，无法承载图像。当前纯文本里的 `[图片：图片 1743×1020]` 只是人类可读占位，不是图片。若只写纯文本：

- Word/浏览器富文本编辑器只能看到占位文字；
- 用户会认为「图片丢失」；
- 前端若把占位符计为图片成功，就是伪造成功。

因此必须写 `CF_HTML`，并让前端区分「HTML 中存在真实图片」与「纯文本存在占位符」。

### 5.3 HTML Data URI 的兼容性限制

- Data URI 图片是 HTML 内嵌资源，不需要目标应用访问本地文件；但不同应用对 `data:` 的支持不同。
- Word 实测支持从 `CF_HTML` 粘贴 data URI 图片（2026-11-29，当前产品载荷，2 张 `1743×1020`）；
- 浏览器富文本编辑器、聊天软件、纯文本编辑器、文件管理器尚未完成本轮全矩阵实测，文档不得写成全部兼容；
- 纯文本编辑器只读取 `CF_UNICODETEXT` 时，看到占位符是正常能力限制，不是复制失败；
- 某些应用可能优先选择 `CF_UNICODETEXT` 或只接受 `CF_DIB`，此时图片不会显示；复制整组必须报告「HTML 已写入但目标应用可能不选 HTML」，不能承诺所有应用都显示图片。

### 5.4 CF_HTML 头部与偏移量规则

`engine::cf_html(fragment)` 生成：

```
Version:0.9\r\n
StartHTML:0000000000\r\n
EndHTML:0000000000\r\n
StartFragment:0000000000\r\n
EndFragment:0000000000\r\n
<html><body><!--StartFragment-->FRAGMENT<!--EndFragment--></body></html>
```

计算规则（全部按 **UTF-8 字节长度**，不是字符数）：

```
header_len          = UTF-8 byte length of the 5-line header with 10-digit placeholders
start_html          = header_len
start_fragment      = header_len + byte_len("<html><body><!--StartFragment-->")
end_fragment        = start_fragment + byte_len(fragment)
end_html            = end_fragment + byte_len("<!--EndFragment--></body></html>")
```

- 头部字段固定 10 位十进制，`format!("{value:010}")`；
- `StartHTML` 指向 `<html>` 的第一个字节；
- `StartFragment` 指向 `FRAGMENT` 的第一个字节（即 `<!--StartFragment-->` 之后）；
- `EndFragment` 指向 `FRAGMENT` 末尾之后；
- `EndHTML` 指向整个 HTML 末尾之后；
- 中文、Emoji、多字节 UTF-8 都必须按字节计算；Rust `str::len()` 正好是 UTF-8 字节数，不能改用 `chars().count()`；
- 必须用实际字节切片验证：`bytes[start_fragment..end_fragment] == fragment.as_bytes()`，`bytes[start_html..end_html]` 是完整 HTML 文档。

### 5.5 写入顺序与原子性

- 在同一个 `OpenClipboard` → `EmptyClipboard` → `SetClipboardData` → `CloseClipboard` 过程中写 `CF_UNICODETEXT` 和 `HTML Format`；
- 不允许先写 HTML、关闭剪贴板，再单独写文本；中间失败会造成格式不一致；
- `CF_UNICODETEXT` 是主格式，失败整体失败并尽力恢复原剪贴板；
- `HTML Format` 是辅助格式，失败时 `effective.html=None` 并记 `degraded=["HTML"]`；命令层必须读取这个结果，报告部分成功；
- 写入前 `EmptyClipboard` 后，若主格式失败，`write_guarded_inner` 用清空前快照尽力恢复；恢复失败要如实记录，不谎报成功。

### 5.6 编码转换

- `CF_UNICODETEXT`：Rust `String` → UTF-16 code units → little-endian bytes → 末尾 NUL；
- `CF_HTML`：Rust `String`（UTF-8）→ `.as_bytes()` 直接写入；`StartHTML/EndHTML/...` 全部按这些 UTF-8 字节计算；
- 不把 `String` 的 UTF-16 长度用于 `CF_HTML` 偏移；
- 不把 HTML 字符串先转成系统 ANSI 代码页；中文/Emoji 必须保持 UTF-8。

### 5.7 目标应用选择格式的现实

同一份剪贴板可以同时有 `HTML Format` 和 `CF_UNICODETEXT`；目标应用自行选择：

- Word/富文本编辑器通常选 HTML；
- 记事本/单行输入框通常选 UnicodeText；
- 某些聊天软件可能选纯文本或自己的私有格式；
- 文件管理器只对 `CF_HDROP` 感兴趣。

因此「复制整组成功」只代表**系统剪贴板中存在可用的 HTML/文本格式**，不代表所有目标应用都会显示图片；前端文案必须说明「可切换目标应用按 Ctrl+V」，部分成功时说明「目标应用可能只拿到纯文本」。

---

## 第六章 图片保真策略

### 6.1 读取

- 只通过 `store` 的资产接口读取，不自行拼接不可信路径；
- 查询 `clipboard_assets(item_id, role='image')`；无记录 → `IMAGE_ASSET_MISSING`；
- 记录存在但文件不存在 → `IMAGE_FILE_MISSING`；
- 文件读取 IO 失败 → `IMAGE_READ_FAILED`；
- 密文 → `secure::decrypt_blob_if_encrypted(aad)`；CEK 未加载/信封不可用 → `IMAGE_KEY_UNAVAILABLE`；AES-GCM 校验失败 → `IMAGE_DECRYPT_FAILED`；
- 明文 PNG → 直接使用；不得把密文当 PNG 读取。

### 6.2 校验

- PNG 签名 `89 50 4E 47 0D 0A 1A 0A`；
- `IHDR` 存在，宽高非 0；
- `image::png_dimensions` 读头部；对不超过 `MAX_VALIDATE_PIXELS`（建议 16MP）且字节数受控的图片，可调用 `image::decode_png_rgba` 做完整解码校验；
- 解码失败/截断/CRC 错 → `IMAGE_CORRUPT`；
- 实际宽高与 `item.image_width/height` 不一致时，以实际宽高为准，并记 `IMAGE_DIMENSION_MISMATCH` 诊断（不阻断，避免旧数据误杀）；
- MIME 当前固定 `image/png`；若签名不是 PNG → `IMAGE_UNSUPPORTED_FORMAT`，不得标成 PNG 内嵌。

### 6.3 编码与内嵌

- 成功图片：`base64::STANDARD.encode(bytes)` → `data:image/png;base64,<...>`；
- `<img src="..." alt="图片 W×H" style="max-width:100%"/>`；
- 不把 base64 写入日志、错误消息、前端 preview；
- 图片真实字节只存在内存；复制完成后释放。

### 6.4 大图片、超预算、读取失败

- 单张超过 `EMBED_MAX_IMAGE_BYTES`：不读取/不内嵌，返回 `IMAGE_TOO_LARGE`，说明「第 N 项图片 X MB，超过单张预算 Y MB」；
- 组内累计超过 `EMBED_MAX_TOTAL_IMAGE_BYTES`：后续图片按顺序标记 `IMAGE_GROUP_BUDGET_EXCEEDED`，不读取，不占位成成功；
- 读取失败：明确原因，不生成 `<img>`；
- HTML 中失败图片使用明确文案：`[图片未复制：图片 W×H（原因）]`；纯文本仍可用 `[图片：图片 W×H]` 作为降级；
- **不得静默替换成普通占位符并报告成功**：失败项必须进入 `CopyReport.image_failed` 和 `warnings`，`outcome=partial`。

### 6.5 不采用的做法

- 不为绕过预算而无限提高 6MB；
- 不把损坏/密文图片直接 base64 内嵌；
- 不把 `[图片：...]` 计入 `image_copied`；
- 不为了「看起来成功」而把失败图片从 HTML 中删除且不报告；
- 不在复制整组时生成临时明文图片文件（自动粘贴/文件模式才使用 transient）。

---

## 第七章 资源预算

### 7.1 预算常量（建议值，实施时集中定义并有单测）

| 常量 | 建议值 | 作用 |
|---|---|---|
| `EMBED_MAX_IMAGE_BYTES` | 8 MiB | 单张图片原始字节上限 |
| `EMBED_MAX_TOTAL_IMAGE_BYTES` | 12 MiB | 复制整组所有图片原始字节合计上限 |
| `EMBED_MAX_GROUP_ITEMS` | 300 | 与 `MAX_AUTO_GROUP_ITEMS` 对齐，防止超大组 |
| `MAX_TEXT_BYTES`（现有常量） | 512 KiB | 单条文本/URL 上限（沿用现有采集上限语义） |
| `MAX_HTML_BYTES`（现有常量） | 512 KiB | 单条 HTML 上限（现有 512KB 降级规则） |
| `EMBED_MAX_TOTAL_TEXT_BYTES` | 4 MiB | 组内文本合计上限 |
| `EMBED_MAX_TOTAL_HTML_BYTES` | 8 MiB | 组内 HTML 合计上限 |
| `EMBED_MAX_CF_HTML_BYTES` | 24 MiB | `engine::cf_html` 输出 UTF-8 字节硬上限 |
| `MAX_FILES_PER_ITEM` | 200 | 与 `MAX_FILE_COUNT` 对齐 |

**解释**

- 12 MiB 原始图片 → base64 约 16 MiB；加 8 MiB HTML/文本与头部，`CF_HTML` 约 24 MiB，落在 Windows `HGLOBAL` 和常见富文本应用的可接受范围；
- 不是「越大越好」：剪贴板是全局共享资源，过大的 HGLOBAL 会增加目标应用卡顿和内存峰值；
- 单张 8 MiB 覆盖当前实际最大资产（本轮 dev 数据最大约 2.5 MB），并为高分辨率截图留余量；
- 超过预算不是失败整个复制，而是明确的部分成功；用户可以改用「逐项粘贴」或「复制文件」。

### 7.2 峰值内存估算

复制整组最坏情况（12 MiB 图片、4 MiB 文本、8 MiB HTML）：

```
Resolved 图片明文          12 MiB
base64 编码                16 MiB
HTML 字符串                约 24 MiB（含 markup/转义）
CF_HTML UTF-8 副本         约 24 MiB
CF_UNICODETEXT UTF-16      约 8 MiB（4 MiB 文本 ×2）
临时分配/编码器             约 8 MiB
────────────────────────────────
峰值约 92 MiB；可解释、可诊断
```

实际写入 `GlobalAlloc` 时 Windows 还会复制一份到剪贴板堆；这部分由系统管理，不纳入进程堆峰值，但文档需要明确「系统剪贴板内存开销另计」。

### 7.3 顺序与预算的交互

- resolver 按 `index` 顺序处理；预算按顺序累计；
- 前面的图片占满预算后，后面的图片不再读取，标记超预算；不能因为后面的图片更小而重排；
- 若采用并行读取，必须按原始 `index` 回填并保证预算判定顺序与展示顺序一致；
- `image_total / image_ok / image_failed` 按条目计数，不按字节计数。

### 7.4 临时文件

- 复制整组：零临时明文文件；
- 自动粘贴：单条图片写入 `ClipboardPayload::Image`，不落临时文件；文件列表模式使用既有 `transient` 路径，由 `purge_transient_assets` 清理；
- 任何新增临时文件必须使用唯一 ID、限制访问权限、正常完成清理、异常退出可回收；不得写入数据库作为长期路径。

---

## 第八章 错误处理

### 8.1 统一错误分类

| code | 触发 | 用户可见文案（示例） | 是否可继续 |
|---|---|---|---|
| `GROUP_EMPTY` | 分组无条目 | 分组为空，未写入剪贴板 | 否 |
| `GROUP_TOO_LARGE` | 条目数 > 300 | 分组条目过多，仅处理前 300 项 | 部分 |
| `CONTENT_EMPTY` | 文本/HTML/URL 都为空 | 第 N 项内容为空，已跳过 | 部分 |
| `IMAGE_ASSET_MISSING` | 无 `clipboard_assets` 记录 | 第 N 项图片资产不存在 | 部分 |
| `IMAGE_FILE_MISSING` | 资产记录有、文件不存在 | 第 N 项图片文件已丢失 | 部分 |
| `IMAGE_READ_FAILED` | 文件 IO 失败 | 第 N 项图片读取失败 | 部分 |
| `IMAGE_KEY_UNAVAILABLE` | CEK 未加载/信封不可用 | 第 N 项图片加密密钥不可用，无法解密 | 部分 |
| `IMAGE_DECRYPT_FAILED` | AES-GCM/AAD 失败 | 第 N 项图片解密失败 | 部分 |
| `IMAGE_CORRUPT` | PNG 签名/IHDR/解码失败 | 第 N 项图片损坏，未内嵌 | 部分 |
| `IMAGE_UNSUPPORTED_FORMAT` | 非 PNG 资产 | 第 N 项图片格式不支持 | 部分 |
| `IMAGE_TOO_LARGE` | 单张 > 8 MiB | 第 N 项图片超过单张预算 | 部分 |
| `IMAGE_GROUP_BUDGET_EXCEEDED` | 组内累计 > 12 MiB | 第 N 项图片超过整组预算 | 部分 |
| `FILE_MISSING` | 文件路径全部不存在 | 第 N 项文件已不存在 | 部分 |
| `HTML_TOO_LARGE` | 单条 HTML > 512 KiB | 第 N 项富文本过大，已降级为文本 | 部分 |
| `CLIPBOARD_BUSY` | 打开剪贴板失败 | 系统剪贴板被其他程序占用，请稍后重试 | 否 |
| `CLIPBOARD_WRITE_FAILED` | 主格式写入失败 | 写入系统剪贴板失败 | 否 |
| `HTML_FORMAT_DEGRADED` | HTML 辅助格式写入失败 | 富文本格式未写入，图片未随复制成功 | 部分 |
| `TARGET_UNSUPPORTED` | 目标应用只选纯文本 | 目标应用可能只接收纯文本 | 信息 |

### 8.2 三种结果

- **完全成功 `complete`**：所有条目成功、所有图片真实进入 `effective.html`、`degraded` 为空、`stats_recorded=true`。
- **部分成功 `partial`**：至少一项/一种格式失败，但主格式已写入且有可用内容；`warnings` 至少一条，`image_failed>0` 或 `degraded` 非空。
- **失败 `Err`**：分组为空、主格式写入失败、没有可写内容；不返回 `CopyReport`。

**禁止**

- 把部分成功报告为 `complete`；
- 把 `image_failed` 留在 0 但 HTML 中全是占位符；
- 把 `HTML_FORMAT_DEGRADED` 仅写进日志而不进 `CopyReport`；
- 吞掉 `image_png` 的解密/IO 错误并只报「超过 6MB」。

### 8.3 与平台层的关系

- `write_payload_notifying` 保留现有返回 `u32` 的兼容签名；
- 新增 `write_payload_notifying_detailed`（或等价函数）返回 `WriteOutcome`，让 manual adapter 能读取 `effective/degraded`；
- `WriteOutcome::SequenceChanged` / `Unverifiable` 对复制整组不应静默当成成功：manual adapter 使用无条件写入守卫，但若平台返回非 `Written`，必须报错；
- `write_formats_with` 的「主格式必需 / 辅助格式降级」规则不改变，只把结果上送。

---

## 第九章 前端交互

### 9.1 状态阶段

> **实施状态（2026-11-29）**：本节的 `clipboard-copy-progress` 进度事件**未实施**。
> 当前复制整组为一次性命令返回 `CopyReport`（最终事实源），前端用既有 busy 态展示进行中；
> 阶段事件列为后续可选增强，未实施前前端不得声称展示 preparing/reading_images 等阶段。

复制整组（手动）至少展示：

1. `preparing` — 正在读取分组内容；
2. `reading_images` — 正在读取/解密图片（有图片时）；
3. `building_html` — 正在生成富文本；
4. `writing_clipboard` — 正在写入系统剪贴板；
5. `done` — 成功/部分成功/失败。

实现建议：

- 后端新增 `clipboard-copy-progress` 事件，payload 包含：
  `groupId, stage, itemDone, itemTotal, imageDone, imageTotal`；
- 前端在调用 `clipboardCopyGroupRich` 前注册监听，按 `groupId` 过滤；
- 事件失败/丢失不能阻塞最终结果；命令返回的 `CopyReport` 是最终事实源；
- 事件不携带正文、图片字节、Base64、路径。

### 9.2 结果文案

**完全成功**

```
复制整组完成
总条目：8（文字 3 / 图片 3 / 文件 2）
图片处理：3 / 3
内容顺序：保持
可切换到目标应用按 Ctrl+V。
```

**部分成功**

```
已复制（部分成功）
总条目：8；图片 2 / 3 成功，1 张失败
失败原因：第 4 项图片资产不存在
富文本已写入；目标应用若只支持纯文本，将看到图片占位符。
```

**HTML 格式降级**

```
已复制（部分成功）
系统剪贴板只写入了纯文本；图片未随复制成功（HTML 格式写入失败）。
可改用「逐项粘贴」发送每一张图片。
```

**完全失败**

错误 toast：`复制整组失败：系统剪贴板被其他程序占用，请稍后重试`。

### 9.3 UI 约束

- 复用现有 `showToast`、`btn`、`clip-*` 样式和语义 Token；不新增平行按钮/弹层风格；
- 长操作显示 loading，按钮 `aria-busy`，避免重复点击；
- 部分成功使用 `kind: "info"`，不要用 success 图标；
- 失败使用 `kind: "error"`；
- 文案中的「图片成功」只来自 `CopyReport.image_copied`，不得由前端根据纯文本占位符推断；
- 分组卡片和详情页两个入口使用同一套 `copyReportMessage`，避免文案漂移；
- 现有 `copyPreflight` 的 6MB 预检必须与后端预算常量对齐，或改为纯提示，不得把预检猜测当成最终结论。
  （2026-11-29 已对齐：`RICH_EMBED_BUDGET=12MB`、`RICH_EMBED_SINGLE_IMAGE_BUDGET=8MB`，
  按原始图片字节判定；`CopyReport` 新字段在 TS 类型中为可选，旧后端兼容。）

---

## 第十章 安全与数据生命周期

- **不绕过加密**：图片资产读取必须走 `store::read_asset_plain` 的等价详细接口 + `secure::decrypt_blob_if_encrypted`；禁止直接 `fs::read` 后当 PNG 使用；
- **不新增明文持久化**：复制整组的图片字节只在内存；不写临时 PNG、不写缓存文件、不写数据库；
- **临时文件**：文件模式复用现有 `transient`，唯一 ID、ACL 继承 `clipboard` 目录、正常完成/启动清理由 `purge_transient_assets` 负责；不把路径存为业务数据；
- **日志**：只记录条目 ID、索引、错误码、字节数、耗时；不记录正文、HTML、Base64、图片像素、文件绝对路径、用户目录；
- **前端**：不展示图片内容，只展示数量/尺寸/失败原因；
- **资源释放**：`Zeroizing<Vec<u8>>` 在 resolver 返回后按 Rust 生命周期释放；`ClipboardPayload` 写入后释放；不长期持有解密明文；
- **数据库**：原则上不新增表/列；`CopyReport` 只做 additive 字段，`ResolvedGroup` 是运行时结构，不落库；
- **备份/恢复**：不改变 `clipboard_assets` / `clipboard_items` / 分组表结构，不改变备份 manifest；现有加密迁移、恢复材料、隐私授权能力不受影响。

---

## 第十一章 测试设计

### 11.1 单元测试（resolver）

| 用例 | 断言 |
|---|---|
| 普通文字 | `ResolvedContent::Text`，顺序不变 |
| URL | `Url`，空 URL 失败 |
| HTML | `Html`，空 HTML 回退文本 |
| 单张图片 | PNG 字节、MIME、宽高正确 |
| 多张图片 | `image_total/ok` 正确，顺序不变 |
| 文件 | 只保留存在路径 |
| 混合内容 | 每项类型正确，`index` 连续 |
| 加密图片 | CEK 可用时解密成功；CEK 不可用时 `IMAGE_KEY_UNAVAILABLE` |
| 图片损坏 | `IMAGE_CORRUPT`，不返回伪图片 |
| 资产缺失 | `IMAGE_ASSET_MISSING` |
| 空分组 | `GROUP_EMPTY` |
| 顺序 | 文本/图片/URL 的 `index` 与输入一致 |
| 读取失败 | 结构化 issue，不 panic |
| 大分组 | 超过 `EMBED_MAX_GROUP_ITEMS` 时明确 issue |
| 预算 | 单张/整组超预算返回对应 code，不读取超限图片 |

### 11.2 CF_HTML 专项测试

必须覆盖：

- ASCII 文字；
- 中文；
- Emoji；
- 多字节 UTF-8；
- 多张图片 data URI；
- 空 fragment；
- 大 HTML（接近 24 MiB 上限）；
- `StartHTML / EndHTML / StartFragment / EndFragment` 的**实际字节切片**：
  - `bytes[start_fragment..end_fragment] == fragment.as_bytes()`；
  - `bytes[start_html..end_html]` 是完整文档；
  - 头部字段为 10 位十进制；
- 中文/Emoji 下偏移不能按字符数计算。

### 11.3 复制整组适配器测试

- 两张图片 + 文字 + URL：HTML 含 2 个 `<img src="data:image/png;base64,`，`image_copied=2`；
- 一张图片失败：HTML 含明确失败占位，`image_failed=1`，`outcome=partial`；
- 全部图片失败但还有文字：`outcome=partial`，不写伪成功；
- 只有图片且全部失败：返回 `Err`，不写占位文档；
- HTML 写入降级：`degraded=["HTML"]`，`image_copied=0`，`outcome=partial`；
- 纯文本占位符不计入 `image_copied`；
- 大量图片超预算：`image_failed>0`，`warnings` 含具体项和原因；
- 空分组：`Err`；
- 写入前剪贴板内容恢复：主格式失败时原内容保留（复用平台测试）。

### 11.4 自动粘贴回归

- 普通文字；
- 单张图片；
- 多张图片；
- 图片和文字混合；
- 文件；
- 分组顺序；
- 取消；
- 续跑；
- 目标窗口变化；
- 剪贴板占用；
- 原始剪贴板恢复；
- 图片资产缺失/解密失败时该项失败，其他项继续。

### 11.5 Windows 真机矩阵

| 应用 | 验收重点 | 当前状态 |
|---|---|---|
| Microsoft Word | 多张图片 + 文字混合粘贴 | **VERIFIED（2026-11-29，重构前旧路径载荷，2 图 + 文字 + 链接 + 水平线）；重构后 manual_copy 载荷同构（同 CF_HTML + data URI + `<hr/>`），未在 Word 重测** |
| 浏览器富文本编辑器 | data URI 图片真实显示、顺序 | NOT VERIFIED |
| 支持富文本的聊天软件 | 图片和文字顺序 | NOT VERIFIED（无隔离登录环境时如实标 BLOCKED） |
| Windows 记事本 | 纯文本降级行为 | NOT VERIFIED |
| 文件管理器 | 文件列表粘贴 | NOT VERIFIED |

**记录要求**：每个应用记录应用名、版本/进程、测试步骤、剪贴板内容、粘贴结果、截图/文档证据；未测不得写兼容。

### 11.6 专项验收用例

构造分组：

```
第一段文字
图片 A（1743×1020）
第二段文字
图片 B（1743×1020）
一个 URL
第三段文字
```

执行：

- A. 复制整组 → Word 手动 `Ctrl+V`；
- B. 整组粘贴 → 选择 Word 窗口。

验证：

- 文字内容正确；
- 两张图片真实显示（`InlineShapes` 至少 2）；
- 不是 `[图片：...]` 占位符；
- 顺序一致；
- 图片尺寸符合 Word 缩放规则；
- 无内容丢失；
- 失败有明确反馈；
- 系统剪贴板未被错误破坏。

### 11.7 当前已执行的测试

设计阶段（2026-11-29 上午）：

- `cargo test --test probe_group_copy -- --nocapture`：真实 dev 分组 2 图，`png=Some(...)`，`imgs=2`，`warnings=[]`，`degraded=[]`，剪贴板读回 `imgs=2`；
- Word COM 粘贴当前产品载荷：`InlineShapes.Count=3`（2 图 + 水平线），文档 XML 有 2 个 `<w:drawing>`；
- 结论：旧路径对真实两组图片本身可工作；失败路径需用合成分组/缺失资产/超预算用例覆盖。

实施阶段（2026-11-29 下午，合成失败路径补齐，命令与退出码见 implementation.log）：

- `cargo test --lib clipboard::`（337 passed / 0 failed）：含 resolver 合成用例
  「缺资产记录 / 缺资产文件 / PNG 损坏 / 非 PNG 签名 / 伪密文 fail-closed /
  单张超预算不读取 / 整组预算超限按顺序标记 / 空组 / 超条目上限 / HTML 超限降级标记 /
  混合顺序保持 / 预算常量与第七章一致」；
- manual_copy 报告层用例：占位符不计 `image_copied`、HTML 写入降级 `degraded=["HTML"]`
  且 `outcome=partial`、平台 degraded 标志、全部失败在写剪贴板之前返回 `Err`；
- `engine::cf_html` 字节切片专项：空 fragment / 中文 / Emoji / 10 万级多字节 / 双 data URI
  大片段，断言 `bytes[start_fragment..end_fragment]` 与片段逐字节相等、头部字段 10 位十进制；
- **更正（2026-11-29 第二轮）**：当时记录的 `cargo test --test probe_group_copy`「重构后
  真实分组回归」不成立——该探针实际调用 `engine::group_rich_html` 旧路径，未经过
  `resolve`/`manual_copy`，也未断言 `CopyReport`。第二轮改由
  `manual_copy` 注入写入的 13 类端到端用例验证新链路（探针仅保留为 opt-in 真机诊断）；
- 前端 `npx vitest run src/lib/clipboardUi.test.ts src/lib/clipboardCopySwitch.test.ts`
  （52 passed）+ `npm run typecheck`（exit 0）。

仍为 NOT VERIFIED：浏览器富文本 / 聊天软件 / 记事本 / 文件管理器真机矩阵；
重构后载荷的 Word 重测；`clipboard-copy-progress` 进度事件（未实施）。

---

## 第十二章 兼容性和迁移策略

### 12.1 不受影响的能力

- 单条复制：继续使用 `copy_item_impl` / `payload_for_item` 的现有语义；统一 resolver 只替换内部读取，不改变单条 HTML 原始语义、图片 PNG、文件路径；
- 单条粘贴：`PasteManager` 状态机、目标窗口、队列、取消、续跑、恢复全部保留；
- 整组自动粘贴：只替换 `payload_for_item` 的条目读取；任务种子、顺序、逐项写入、Ctrl+V 不变；
- 图片历史：`clipboard_items` / `clipboard_assets` 不变；加密资产继续透明解密；
- 文件历史：`file_paths` 不变；文件模式继续使用 `image_abs_path` / `CF_HDROP`；
- 分组顺序：`get_group` 的 `ORDER BY gi.position` 不变；
- 收藏、删除、关联、导出、OCR、预览缓存：不涉及本次字段变更。

### 12.2 接口/数据变更

- **数据库**：原则上不新增表/列。`ResolvedGroup/ResolvedContent` 是运行时结构；`CopyReport` 新增字段是 IPC DTO additive 变更。
- `CopyReport` 建议新增：
  - `outcome: String`（`complete | partial`；完全失败返回 `Err`，不产生 Report）；
  - `kind_counts: GroupKindCounts`（文字/HTML/URL/图片/文件数量）；
  - `image_total: i64`；
  - `image_copied: i64`；
  - `image_failed: i64`；
  - `degraded_formats: Vec<String>`；
  - `order_preserved: bool`；
  - `notices: Vec<String>`（`#[serde(default)]`，第二轮追加）：只放兼容性提醒/操作建议，
    不参与 `outcome` 判定；`warnings` 只保留真失败、格式降级、内容缺失与统计失败。
- 前端 `CopyReport` 类型对新增字段使用可选/默认值，旧后端返回时兼容；前端统一由
  `copyReportStatus` 判定成功/部分成功（`outcome` 优先，旧后端按 warnings/stats/image_failed/
  degraded 兼容推断），分组详情与完整工作区共用同一文案；
- 新增 `clipboard-copy-progress` 事件是 additive；旧前端不监听不受影响；
- 新增 `platform::write_payload_notifying_detailed` 是 additive；旧 `write_payload_notifying` 保留。

### 12.3 回滚

- 代码回滚到本次提交前：`CopyReport` 多字段不被旧前端使用；事件不被监听；数据库无变更，无需迁移回滚；
- 若只回滚 manual adapter，自动粘贴仍可用统一 resolver（若 resolver 已上线）；建议按提交整体回滚，避免 resolver/manual 版本不一致；
- 不删除历史资产、不清空剪贴板、不重置分组。

### 12.4 已知限制

- 目标应用是否选择 `CF_HTML` 不由 Task Dock 控制；纯文本输入框只看得到占位符；
- Data URI 不是所有应用都支持；未实测应用不写兼容；
- 整组复制不写 `CF_DIB/CF_DIBV5`，偏好位图的应用可能只得到纯文本；
- 超过预算的大组只能部分成功；不通过无限提高预算解决；
- 加密资产在 CEK 不可用时无法读取，必须提示用户先解锁/恢复密钥，不能绕过。

---

## 附录：实施顺序（不改变十二章结构）

1. 已实施：新增 `resolve.rs` + 详细资产读取 + 单测（2026-11-29）；
2. 已实施：新增 `manual_copy.rs` + `write_payload_notifying_detailed` + CF_HTML 专项测试（2026-11-29）；
3. 已实施：`paste.rs::payload_for_item` 接入 resolver，clipboard 模块 337 项单测通过（2026-11-29）；
4. 已实施：`CopyReport` additive 字段 + 前端预算对齐；未实施：`clipboard-copy-progress` 进度事件；
5. 未实施：Windows 真机矩阵（Word 仅设计阶段旧路径验证，见 11.5）；
6. 已实施：回填本文状态、README/02/03/06/07/08，附命令与证据（implementation.log）。
