# 剪贴板分组复制第二轮专项整改

> **文档状态**：现行（2026-11-29 第二轮，已实施并回填第九节）
> **适用范围**：`clipboard_copy_group_rich` / `clipboard_copy_items_rich` 的解析、HTML 组装、
> 系统剪贴板写入、`CopyReport` 反馈，以及对应测试与真机验收。
> **架构基线**：保留 `resolve.rs`（统一 Resolver）+ `manual_copy.rs` / `paste.rs`（双 Adapter），
> 不推翻重写。架构见 [group-copy-paste-architecture.md](group-copy-paste-architecture.md)。
> **代码锚点**：`src-tauri/src/clipboard/{resolve,manual_copy,engine,platform}.rs`、
> `src-tauri/src/commands/clipboard.rs`、`src-tauri/tests/probe_group_copy.rs`、
> `src/components/clipboard/{ClipboardWorkspace.copyReport.ts,ClipboardGroupDetail.compute.ts}`、
> `src/lib/clipboardUi.ts`

本文记录第二轮整改的**真实问题、证据、修复方案、测试矩阵与回滚策略**。实施结果与命令退出码
回填在第九节；未执行项如实保留 NOT VERIFIED / BLOCKED。

---

## 一、结论摘要

第一轮（2026-11-29 上午设计、下午实施）已把生产路径切到 Resolver + ManualCopy，
但验收证据存在四类系统性问题：

1. **旧测试探针被误当成新实现的端到端验证**：`probe_group_copy.rs` 调用的是
   `engine::group_rich_html` 旧路径，完全不经过 `manual_copy::copy_rich`，也没有
   `CopyReport.outcome/image_copied` 断言；架构文档 11.7 与 implementation.log 却把它
   写成「重构后代码路径回归」。
2. **探针依赖本机用户目录与开发数据库**：硬编码 `C:\Users\ASUS\AppData\Roaming\...`
   和真实分组 ID，换机/换账号不可运行；复制 WAL/SHM 的临时库也没有独立资产根边界。
3. **探针直接覆盖系统剪贴板且无法完整恢复**：快照脚本只保存文本与 HTML，未保存位图；
   implementation.log 已记录「位图未能按原样恢复」。这类测试默认执行会破坏用户剪贴板。
4. **结果状态语义不统一**：`manual_copy` 没有可注入写入边界，13 类失败路径无法在不碰
   真实剪贴板的情况下端到端验证；前端两个入口判定口径不同（分组详情只看 warnings，
   工作区还看 outcome/image_failed/degraded）；兼容性提醒被塞进 `warnings`，与真失败
   混在一起。

第二轮按「测试可信 → 状态统一 → 旧实现清理 → 预算一致 → 真机验证」顺序整改。

---

## 二、当前真实问题（逐条证据）

### 2.1 旧测试探针不能验证新实现

`src-tauri/tests/probe_group_copy.rs`：

- 第 14 行硬编码 `C:\Users\ASUS\AppData\Roaming\com.taskdock.desktop\dev-instance`；
- 第 17–22 行硬编码真实分组 ID 与两个真实资产 ID；
- 第 24–38 行复制用户开发库（含 WAL/SHM）与资产文件到临时目录；
- 第 55–56 行调用 `engine::group_rich_html(&group.items, &|id| store::image_png(...))`；
- 第 65–75 行直接 `platform::write_guarded_notifying` 写真实系统剪贴板；
- 第 78–88 行从真实系统剪贴板读回并打印。

**结论**：该探针验证的是「旧 `group_rich_html` 在真实数据上能否生成 data URI 并写入」，
不是「`resolve_group → build_document → cf_html → 格式写入 → CopyReport`」的新链路。
它无法发现：

- `manual_copy` 的 `image_copied/image_failed/outcome/degraded_formats` 计数错误；
- HTML 辅助格式写失败后仍报成功；
- 纯文本占位符被误计为图片成功；
- 资产缺失/解密失败/损坏/超预算在新 Resolver 中的错误码与部分成功语义；
- `CopyReport` 与前端反馈不一致。

### 2.2 旧探针的系统剪贴板副作用

`tmp/acceptance/group-copy-paste/implementation.log` 第 55–62 行已如实记录：

- 运行前剪贴板为截图位图（`PNG | DeviceIndependentBitmap | Bitmap | Format17`）；
- `snapshot-clipboard.ps1` 只捕获文本与 `HTML Format`，不捕获位图数据；
- 探针覆盖后 `restore-clipboard.ps1` 只能恢复文本 + HTML 快照；
- **探针前的位图内容无法按原样恢复**，已被永久覆盖。

第二轮约束：

- 单元/端到端测试默认**不碰系统剪贴板**，写入通过注入完成；
- `probe_group_copy.rs` **不提供真实写入分支**，只读诊断或注入写入；真实目标应用粘贴归
  真机验收，须单独获得授权后执行；
- 真实剪贴板验证若将来确需执行，必须显式环境变量 opt-in（默认跳过），不能只加 `#[ignore]`，
  并记录副作用与恢复结果；
- 不得用「只存文本/HTML」的脚本冒充完整备份。

### 2.3 `CopyReport` 状态不一致

后端 `CopyReport` 已有 additive 字段（`outcome/kind_counts/image_total/image_copied/
image_failed/degraded_formats/order_preserved`），但：

| 位置 | 部分成功判定 | 问题 |
|---|---|---|
| `ClipboardWorkspace.copyReport.ts:19-24` | `outcome==="partial"` 或 `warnings.length>0` 或 `stats_recorded===false` 或 `image_failed>0` 或 `degraded_formats` 非空 | 口径较完整，但与分组详情不一致 |
| `ClipboardGroupDetail.compute.ts:70` | 只看 `warnings.length>0` 或 `stats_recorded===false` | 旧后端缺 outcome 时无法识别 `image_failed>0`、`degraded_formats` 非空；可能把部分成功显示为完全成功 |
| `clipboardCopySwitch.ts:isPartialCopy` | 含 outcome/image_failed/degraded | 与详情页不一致 |

`manual_copy.rs:123-128` 把「目标应用若不支持 HTML 会退回纯文本」写进 `warnings`，
导致一次完全写入、所有图片均成功的复制也被前端判为「部分成功」；兼容性提醒与真失败
无法区分。

### 2.4 旧实现遗留

- `engine::group_rich_html`（`engine.rs:610-710`）已不在生产路径：全项目搜索仅剩
  定义、单测与 `probe_group_copy.rs` 引用；`commands/clipboard.rs::copy_rich_impl`
  只调用 `manual_copy::copy_rich`。
- 旧实现仍保留 6 MB 单一 `EMBED_BUDGET`、`[图片：preview]` 占位、模糊 warning
  「超过 6MB 或原文件不可读」，与新 Resolver 的 8/12/24 MB 预算和结构化错误码并存，
  容易让后续维护误用旧函数。
- `engine.rs:1588` 的 `rich_group_orders_items_and_marks_missing_images` 只测旧路径。

### 2.5 预算三方口径未闭环

| 层 | 当前规则 | 缺口 |
|---|---|---|
| `resolve.rs` | 单张 8 MiB、整组图片 12 MiB（原始字节）；文本 4 MiB、HTML 8 MiB | 预算只约束解析，不约束最终 CF_HTML 组合 |
| `manual_copy.rs` | `engine::cf_html(&doc.html).len() > 24 MiB` 直接返回 `Err` | 单项全部通过但组合超限时整份复制失败，未区分「部分内容无法内嵌」与「整个载荷无法写入」；没有降级重试 |
| `clipboardUi.ts` | `RICH_EMBED_BUDGET=12MB`、单张 8MB，按原始字节；`estimatedEmbedBytes` 只算 base64 | 未估算 HTML 标签、文本转义、`CF_HTML` 头部开销与 24MB 硬上限；无法提示「组合超限导致整份写入失败」 |

数值示例：12 MiB 原始图片 → base64 约 16 MiB；再加 8 MiB HTML、4 MiB 文本、
标签/转义/头部开销，最终 `CF_HTML` 可超过 24 MiB。此时前端因「图片未超 12MB」显示可内嵌，
后端却在最终检查处整份失败。

### 2.6 失败耗时埋点缺口（Diagnostics §26.1 B1 登记）

`src-tauri/src/clipboard/platform.rs::CaptureSink::process`：

- 成功分支第 476 行调用 `record_duration_async("clipboard", "capture", started)`；
- 失败分支第 497 行只调用 `record_failure`，**没有记耗时**。

后果：`count` 不含失败的 capture 调用，失败率分母偏小；与已修的 7 处
（global_search / file_workspace / resource_cleanup / recycle / agents::pipeline /
mobile_sync pull / apply_push）不一致。§26.1 当时因「剪贴板域冻结」只登记未改，
本轮按同型规则补齐：一次调用无论成败记一次耗时，失败额外记一次失败。

---

## 三、旧测试为何不能验证新实现（专项说明）

`probe_group_copy.rs` 的调用图：

```
probe_existing_two_image_group
  └─ store::get_group（真实 dev 库）
  └─ store::image_png（旧资产读取，吞错返回 Option）
  └─ engine::group_rich_html（旧整组 HTML 拼接，6MB 预算）
  └─ platform::write_guarded_notifying（真实系统剪贴板）
  └─ platform::read_clipboard（真实系统剪贴板）
```

新实现调用图：

```
commands::clipboard_copy_group_rich
  └─ manual_copy::copy_rich
       ├─ resolve::resolve_group（结构化 issue/预算/解密/校验）
       ├─ build_document（新 HTML/纯文本/统计）
       ├─ engine::cf_html（UTF-8 字节偏移）
       ├─ platform::write_payload_notifying_detailed（effective/degraded）
       └─ finish_report（outcome/image_copied/image_failed/degraded_formats）
```

两者**没有共享任何一段业务代码**（除 `store`/`platform` 底层）。因此：

- probe 通过只能证明「旧路径在旧数据上能写出 2 张图」；
- 不能证明 `manual_copy` 的图片计数、降级、部分成功、完全失败语义；
- 不能证明 `CopyReport` 新字段正确；
- 不能证明前端会正确展示。

第二轮要求：

1. 删除 probe 对用户目录/开发库的依赖，改为临时数据库 + 独立资产目录；
2. 优先注入模拟写入，不碰真实剪贴板；
3. 真实系统剪贴板测试用环境变量显式 opt-in，默认不执行；
4. 断言对象改为新链路与 `CopyReport`；
5. 报告如实记录副作用。

---

## 四、修复方案

### 4.1 测试探针整改（P1）

- `probe_group_copy.rs` 重写为**自包含**：
  - `tempdir` 临时数据根 + `Db::open` 临时库；
  - 用 `store::record_capture` 合成测试分组（文字/图片/URL/HTML/文件），
    不读取用户目录、不依赖真实分组 ID；
  - 通过 `copy_rich_with(..., injected_writer)` 验证新链路；
  - 探针不含真实写入分支，输出固定标记 `system clipboard: untouched`；
  - 真实目标应用粘贴归真机验收（4.8），须授权后单独执行。
- 生产写入边界抽成可注入函数：
  - `manual_copy::copy_rich_with(db, root, group_id, items, policy, max_cf_html_bytes, write)`
    其中 `write: &dyn Fn(&ClipboardPayload) -> AppResult<WriteOutcome>`；
  - 生产 `copy_rich` 委托给 `copy_rich_with`，写入闭包调用
    `platform::write_payload_notifying_detailed`；
  - 不改变 `write_payload_notifying_detailed` 公开签名。

### 4.2 手动复制端到端测试（P1）

在 `manual_copy.rs` 的 `#[cfg(test)]` 中新增 13 类用例（详见第六节矩阵），
全部使用临时库 + 注入写入，不触碰系统剪贴板。断言：

- 只有实际写入 `effective.html` 的 data URI 计入 `image_copied`；
- `HTML Format` 写失败 → `image_copied=0`、`image_failed=image_total`、`outcome=partial`；
- 纯文本 `[图片：...]` 占位符不计成功；
- 完全失败（无可写内容）在调用写入前返回 `Err`，注入写入计数为 0；
- 写入返回 `SequenceChanged` / `Unverifiable` 时返回 `Err`，不伪造 Report；
- 图片字节使用 `Zeroizing<Vec<u8>>`（编译期类型断言），复制结束后临时目录无新增明文文件。

### 4.3 CopyReport 状态统一（P2）

后端：

- `CopyReport` 新增 `notices: Vec<String>`（`#[serde(default)]`，additive）；
- `warnings` 只保留：真失败、格式降级、内容缺失、统计失败；
- `notices` 承载：目标应用兼容性提醒、操作建议、目标应用限制；
- `outcome` 固定 `complete | partial`；完全失败走 `Err`，不返回 Report；
- `manual_copy` 的兼容性提醒迁到 `notices`；
- `copy_files_impl` 的「图片使用本地缓存路径，清理历史后失效」迁到 `notices`；
- 单条复制保持现有 warnings 语义，仅新增空 `notices` 字段。

前端：

- 在 `ClipboardWorkspace.copyReport.ts` 提供唯一判定函数 `copyReportStatus(r)`：
  - 新版有 `outcome` → 以 `outcome` 为准；
  - 旧后端缺 `outcome` → 兼容推断：`warnings`、`stats_recorded===false`、
    `image_failed>0`、`degraded_formats` 非空任一成立即 partial；
  - `complete` 可同时有 `notices`，不得因 notices 降级为 partial；
- `ClipboardGroupDetail.compute.ts::copyReportMessage` 与
  `ClipboardWorkspace.copyReport.ts::reportCopy` 共用 `copyReportStatus`；
- 文案中 notices 以「提示：」追加，不影响成功/部分成功判定。

### 4.4 旧实现清理（P2）

- 删除 `engine::group_rich_html` 及其单测；
- 迁移有价值的纯函数断言到 `manual_copy` 测试：
  - 组内顺序保持（文字/图片/URL）；
  - 图片失败生成明确占位、不生成伪 `<img>`；
  - 文本换行 `<br/>`、URL `<a href>`；
- 保留 `escape_html/text_to_html/html_to_text/sanitize_html/cf_html` 等通用 HTML 工具，
  清理前全项目搜索引用，确认无其他调用。

### 4.5 预算三方统一（P2）

- 后端：
  - `resolve` 保持原始字节预算 8/12 MiB；
  - `manual_copy` 在最终 `engine::cf_html` 长度超 24 MiB 时，先**重建无图版本**
    （图片全部降级为占位，`image_copied=0`、`image_failed=image_total`、
    `outcome=partial`、warning 说明「整份富文本超过上限，图片未内嵌」）；
    无图版本仍超限才返回 `Err`（整个载荷无法写入）；
  - `max_cf_html_bytes` 作为 `copy_rich_with` 参数，生产固定 24 MiB；
  - 不提高现有常量。
- 前端 `copyPreflight`：
  - 新增 `estimatedCfHtmlBytes`：`ceil(图片原始字节/3)*4` + 文本/HTML 字节 +
    每项标签开销（保守常量）+ CF_HTML 头部开销；
  - 新增 `payloadTooLarge`：估算值 > 24 MiB 时提示「整份富文本可能无法写入剪贴板」；
  - 图片原始超 12 MiB / 单张超 8 MiB 仍提示「部分图片无法内嵌」；
  - 文案明确「预检仅为提示，最终以 CopyReport 为准」。

### 4.6 Diagnostics capture 失败埋点（P1）

- 抽出一个只负责记账的小函数（成功/失败共用），或直接在失败分支补
  `record_duration_async("clipboard", "capture", started)` 后再 `record_failure`；
- 新增单测：失败调用后 `count` 增加 1、`failures` 增加 1，且失败率不超过 100%；
- 同步更新 `docs/DIAGNOSTICS.md §26.1` B1 行的「只登记不改动」说明。

### 4.7 自动粘贴回归（P1）

不改 `PasteManager` 状态机。运行现有定向测试覆盖：文字/单图/多图/图文混合/文件/
顺序/取消/续跑/目标窗口失效/原剪贴板恢复/期间用户主动复制新内容。若现有测试缺口，
只补测试，不改生产逻辑。

### 4.8 真机验证（P1，需授权）

准备固定分组（文字 A / 图片 A 1743×1020 / 文字 B / 图片 B 1743×1020 / URL / 文字 C），
经生产路径执行：

- A. 复制整组 → 目标应用手动 `Ctrl+V`；
- B. 整组粘贴 → 选择目标窗口。

目标应用至少 Word、一个浏览器富文本编辑器、一个富文本聊天应用、Windows 记事本。
逐项区分三层：

1. `CF_HTML` 写入成功（后端报告/剪贴板格式存在）；
2. 目标应用实际读取 HTML（应用侧粘贴结果含 HTML 语义）；
3. 真实显示图片（应用内可见图片对象）。

不得把第 1 层等于第 3 层；目标应用走 `CF_UNICODETEXT` 时如实记录，不盲目调整格式顺序。
操作第三方应用前向用户提交步骤与观察点并取得授权，不抢前台。

---

## 五、测试矩阵

### 5.1 Probe 探针

| 用例 | 断言 |
|---|---|
| 默认执行 | 只跑临时库 + 注入写入；不读写系统剪贴板；输出 `system clipboard: untouched` |
| 临时数据自包含 | 不引用 `C:\Users\...`、真实分组 ID、dev 库；临时资产根独立 |
| 系统剪贴板零副作用 | 探针无可执行的真实写入/恢复分支，不提供 opt-in 覆盖用户剪贴板 |
| 新链路 | 断言 `copy_rich_with` 返回 `outcome=complete`、`image_copied` 正确，而非旧 `group_rich_html` |

### 5.2 Manual Copy 端到端（注入）

| # | 用例 | 关键断言 |
|---|---|---|
| 1 | 双 PNG + 多段文字 | `image_total=2`、`image_copied=2`、`outcome=complete`、HTML 含 2 个 data URI、顺序保持 |
| 2 | 图片 + URL | URL 为 `<a href>`，图片计数正确，顺序不变 |
| 3 | 图片 + HTML | HTML 片段净化后进入文档，图片计数正确 |
| 4 | 资产缺失 | 该项 `issue=IMAGE_ASSET_MISSING`、`image_failed=1`、占位符明确、`partial` |
| 5 | 解密失败 | `IMAGE_KEY_UNAVAILABLE` 或 `IMAGE_DECRYPT_FAILED`，不内嵌伪图，`partial` |
| 6 | 图片损坏 | `IMAGE_CORRUPT`，不内嵌，`partial` |
| 7 | 超预算 | `IMAGE_TOO_LARGE` / `IMAGE_GROUP_BUDGET_EXCEEDED`，超限项不读取，其余继续 |
| 8 | CF_HTML 写失败（模拟） | 整份重建无图版本或返回 `Err`；若降级则 `image_copied=0`、`image_failed=image_total`、`partial`，warnings 明确 |
| 9 | CF_UNICODETEXT 写失败（模拟） | 写入返回 `Err`，`copy_rich_with` 返回 `Err`，不产生 Report；注入写入前无半成品 |
| 10 | 写入中剪贴板被外部修改 | 写入返回 `SequenceChanged`/`Unverifiable` → `Err`，不伪造成功 |
| 11 | 完全成功 | `outcome=complete`、warnings 为空、`degraded_formats` 为空，可同时有 notices |
| 12 | 部分成功 | 至少一个 warning、`image_failed>0` 或 `degraded_formats` 非空，`outcome=partial` |
| 13 | 完全失败 | 所有条目不可用 → 在调用写入前 `Err`，注入写入计数 0，不写空文档 |
| 14 | 文件条目 | 只列文件名、不生成伪 `<img>`，`notices` 说明「仅列名称」，`outcome=complete` |
| 15 | 纯图片组 CF_HTML 超限 | 重建无图文档并写入一次（占位符不算成功），`image_failed=image_total`、`partial`，不得误判为空组 |

补充断言：

- 纯文本占位符不计 `image_copied`；
- `finish_report` 对 `Written{html:None}` 必须 `image_failed=image_total`；
- `Zeroizing` 类型断言；复制结束后临时目录无新增 `*.png` 明文；
- 注入写入次数与顺序：完全失败/超 CF_HTML 上限时写入次数为 0。

### 5.3 Capture 指标

| 用例 | 断言 |
|---|---|
| 失败调用记账 | `clipboard/capture` 的 `count` +1、`failures` +1 |
| 成功调用记账 | `count` +1、`failures` 不变 |
| 一次调用一次耗时 | 失败路径不再只增失败不增调用 |

### 5.4 前端状态

| 用例 | 断言 |
|---|---|
| `complete + notices` | 显示成功，提示保留，不显示部分成功 |
| `partial + warning` | 显示部分成功，warnings 展示 |
| HTML degraded | `degraded_formats=["HTML"]` 时不得显示完全成功 |
| 旧后端兼容 | 无 `outcome` 时按 warnings/stats/image_failed/degraded 推断 |
| 两入口一致 | 分组详情与工作区对同一 Report 的判定与文案一致 |

### 5.5 自动粘贴回归

沿用现有 `paste.rs` 定向测试；重点确认本轮改动未触碰 `PasteManager`，
且 `payload_for_item` 的 Resolver 接入未改变单条图片/文件/HTML/空内容语义。

### 5.6 真机矩阵（opt-in，需授权）

见 4.8；未执行时记为 NOT VERIFIED / BLOCKED。

---

## 六、回滚策略

- 本轮改动全部为 additive 或内部重构，无数据库迁移、无持久化格式变化；
- 按阶段提交，可单独 revert：
  1. 测试探针与注入边界：删除 `copy_rich_with`、恢复 probe 旧实现即可；
  2. `notices` 字段：TS 侧可选，旧后端缺省不报错；回滚后前端忽略该字段；
  3. 旧实现删除：恢复 `engine::group_rich_html` 即可，生产路径不受影响；
  4. 预算降级重建：回滚为直接返回 `Err`；不回滚预算常量与 Resolver；
  5. capture 埋点：只影响内存聚合，重启即恢复旧口径；
- 不删除历史资产、不清空剪贴板、不重置分组；
- 真机测试若造成剪贴板内容变化，必须在报告中记录原格式与恢复结果，不谎报完整恢复。

---

## 七、实施顺序与提交边界

1. 文档：本文 + 架构文档测试记录更正；
2. P1：probe 重写、写入注入边界、capture 埋点与断言；
3. P1：manual_copy 13 类端到端测试；
4. P2：CopyReport `notices` + 前端统一状态 + 测试；
5. P2：删除 `engine::group_rich_html`，迁移测试；
6. P2：预算三方统一 + 前端预检测试；
7. P1：真机准备清单与授权申请（执行结果另记）；
8. P1：自动粘贴回归；
9. 文档回填与分批精确路径提交。

每阶段完成后只提交本阶段精确路径；不提交他人并行改动、不 push。

---

## 八、第二轮开始前的已知限制

- 无法在无用户授权的情况下操作 Word/浏览器/聊天应用；
- 真实剪贴板测试会覆盖用户当前剪贴板，必须 opt-in 且记录副作用；
- `EMBED_MAX_CF_HTML_BYTES=24 MiB` 是设计值，真机目标应用接受度未全量验证；
- 浏览器/聊天应用的数据 URI 支持差异未实测，不得写成全兼容；
- 本机用户运行的 `task-dock.exe` 实例不得终止或抢占。

---

## 九、第二轮实施结果（2026-11-29）

### 9.1 代码改动

- **测试边界**：`manual_copy::copy_rich_with(db, root, group_id, items, policy, max_cf_html_bytes, write)`
  提供注入写入；生产 `copy_rich` 只固定 `MANUAL_COPY`、`EMBED_MAX_CF_HTML_BYTES` 与平台写入闭包。
  不改变任何 Tauri 命令签名，`CopyReport` 仅 additive 增字段。
- **探针**：`probe_group_copy.rs` 改为临时库 + 合成分组 + 注入写入，删除真实系统剪贴板写入分支；
  输出固定标记 `system clipboard: untouched (injected writer only)`。
- **端到端**：`manual_copy` 共 23 个单元/端到端用例，覆盖第五节目录的 13 类矩阵，并补充
  文件条目、CF_HTML 组合超限降级、纯图片组超限降级、整份载荷超限、`Zeroizing` 类型与临时明文文件检查。
- **CopyReport**：新增 `notices`（`#[serde(default)]`）；`warnings` 收敛为真失败/格式降级/
  内容缺失/统计失败；`outcome` 固定 `complete | partial`，完全失败仍走 `Err`，批量复制中被跳过的
  条目以 `partial + warnings` 表达（不新增 `failed/skipped` 字面值，避免破坏既有 IPC 契约）。
- **前端**：`copyReportStatus` 成为唯一判定入口，分组详情与完整工作区共用；`complete` 可带 notices
  不降级；缺 `outcome` 的旧后端按 warnings/stats/image_failed/degraded 兼容推断。
- **旧实现**：删除 `engine::group_rich_html` 及其单测；全仓已无生产/测试调用，仅历史文档保留记录。
- **预算**：Rust 侧沿用 `resolve.rs` 的 8/12/24 MiB 常量，单条文本/HTML 走 `MAX_TEXT_BYTES` /
  `MAX_HTML_BYTES`；`manual_copy` 不再自带预算常量，最终 `CF_HTML` 超限先重建无图文档（partial），
  纯图片组也降级为明确占位符而不是误报「没有可复制的内容」；无图版本仍超限才 `Err`。
  前端新增 `RICH_CF_HTML_BUDGET` 与 `estimatedCfHtmlBytes/payloadTooLarge` 预检，
  文案明确「最终以实际复制结果为准」。
- **采集指标**：`record_capture_metrics` 成功/失败都记一次耗时，失败额外记一次失败；
  单测断言 `count +1`、`failures +1` 且失败数不超过调用数。
- **自动粘贴**：未改 `PasteManager`；`clipboard::paste::tests` 32 个用例全部通过。

### 9.2 验证命令与结果

| 命令 | 工作目录 | 退出码 | 结果摘要 |
|---|---|---|---|
| `npx vitest run src/components/clipboard/ClipboardWorkspace.copyReport.test.ts src/lib/clipboardUi.test.ts` | `D:\Develop\task_dock` | 0 | 2 文件、42 用例全通过 |
| `npm run typecheck` | `D:\Develop\task_dock` | 0 | `tsc --noEmit` 无输出 |
| `CARGO_BUILD_JOBS=2 npm run cargo -- test --lib -- clipboard` | `D:\Develop\task_dock` | 101 | 389 通过、1 失败、1 ignored；失败项为既有 `commands::restore::tests::bundle_with_stale_clipboard_switches_keeps_local_preference`，与本次无关（见 9.3） |
| `CARGO_BUILD_JOBS=2 npm run cargo -- test --lib -- clipboard::` | `D:\Develop\task_dock` | 0 | 356 通过、0 失败、1 ignored（含 `manual_copy` 23、`paste` 32、capture 指标用例） |
| `CARGO_BUILD_JOBS=2 npm run cargo -- test --test probe_group_copy -- --nocapture` | `D:\Develop\task_dock` | 0 | 1 通过；`outcome=complete items=6 images 2/2 data_uris=2`，输出 `system clipboard: untouched` |

证据日志：`tmp/acceptance/group-copy-paste-r2/`（`vitest.log`、`typecheck.log`、
`cargo-lib-clipboard.log`、`cargo-lib-clipboard-scope.log`、`cargo-probe.log`）。

一次 `clipboard::` 重试曾因其他进程占用测试可执行文件报 `LNK1104`（链接失败，非编译/断言失败）；
占用释放后同命令通过，未修改代码。

### 9.3 未执行与既有失败

- **真机矩阵：NOT VERIFIED / 未执行**。Word、浏览器富文本编辑器、富文本聊天应用、记事本的真实
  `Ctrl+V` 需要操作用户第三方应用并覆盖系统剪贴板，本轮未获授权。待授权后按 4.8 的三层证据
  （CF_HTML 写入 / 应用读取 HTML / 应用显示图片）逐项记录，不得把第 1 层当第 3 层。
- **既有失败（非本任务）**：`commands::restore::tests::bundle_with_stale_clipboard_switches_keeps_local_preference`
  在 HEAD 工作树单独重跑仍稳定失败：新库默认 `clipboard_enabled=false`，而该用例从默认库生成备份后
  断言备份内为 `true`。该文件不在本任务白名单内，未修改；已在本报告记录，交回归属任务处理。
- **Release 验收未执行**：本轮为 Dev 范围，未生成安装包、未跑升级/卸载/签名。

### 9.4 遗留待办

1. 真机矩阵授权后执行并回填 4.8 证据；浏览器/聊天应用对 data URI 的支持差异按实测记录，不写全兼容。
2. `docs/DIAGNOSTICS.md §26.1` B1 行仍写「只登记不改动」；该文件不在本任务白名单，需由诊断文档
   归属任务同步为「已补齐失败耗时」。
3. 既有 restore 用例失败由对应模块修复，避免把全量 `--lib -- clipboard` 过滤运行长期标红。
4. 24 MiB `CF_HTML` 上限是设计值；目标应用实际接受度以真机矩阵为准，不据此提高/降低常量。
