# 0024 收集箱图片附件纳入备份：文件清单、校验与可回滚恢复

| 项目 | 内容 |
|---|---|
| 状态 | **Proposed（2026-11-28，仅方案与迁移计划；未实施迁移，等待确认）** |
| 决策范围 | 备份/恢复、收集箱图片附件、跨设备迁移 |
| 事实依据 | `src-tauri/src/commands/backup.rs`、`src-tauri/src/quick_capture/attachments.rs`、`MIGRATIONS` v80、`docs/collection/QUICK_CAPTURE.md` |
| 关联 | 收集箱专项返工工作包 D；上一轮交付 `8e113fd`、`e9ba050` |

## 1. 现状与问题

收集箱图片附件由数据库行 + 两个目录文件共同组成：

- 行：`quick_capture_attachments`（`id, item_id, mime, byte_size, width, height, position, created_at`）。
- 原图：`<数据目录>/capture-attachments/images/<id>.png`。
- 缩略图：`<数据目录>/capture-attachments/thumbs/<id>.png`。
- 写入顺序：先落两个 PNG 文件，再插入数据库行；删除顺序相反。文件缺失时读取返回 `None`，行本身仍存在。

`BACKUP_TABLES` 已登记 `quick_capture_attachments`，但源码注释明确「只备份元数据行；图片文件在附件目录，不进入 bundle」。因此当前备份恢复到新设备后：

1. 条目和附件元数据都在，缩略图/大图接口找不到文件，表现为附件空白；
2. `byte_size` / `width` / `height` 仍宣称图片存在，数据库与磁盘事实不一致；
3. 用户无法从备份找回原图，属于不可逆数据丢失。

现有备份包已经有通用资产分块能力（`AssetChunk { path, size, sha256, chunk, data }`，512 KiB/块，导入时逐块暂存并在完整后校验大小与 SHA-256），暂存架、语音、协作图片都复用它。附件应复用这套机制，而不是新造一套二进制格式。

## 2. 决策

### D1. 文件进入 bundle，使用独立命名空间

新增资产记录前缀 `capture-attachments/`：

```text
capture-attachments/images/<id>.png
capture-attachments/thumbs/<id>.png
```

只写相对路径，绝不写 `<数据目录>` 绝对路径、用户名或盘符。`safe_asset_rel` 继续负责拒绝 `..`、绝对路径和非法分隔符；`<id>` 在写入前必须通过现有 `safe_id` 同口径校验（仅允许 UUID 字符集），不能直接拿数据库字段拼路径。

### D2. 备份包版本与清单

`MANIFEST_VERSION` 由 3 升为 4，`counts` 增加：

- `capture_attachment_images`：实际打包的原图数；
- `capture_attachment_thumbs`：实际打包的缩略图数；
- `capture_attachment_bytes`：两类文件总字节；
- `capture_attachment_missing`：数据库有行、但至少一个文件不存在的附件数。

新增独立清单 section `capture_attachment_manifest`（JSONL，每行一个附件）：

```json
{"record":"capture_attachment","id":"...","image":{"path":"capture-attachments/images/....png","size":123,"sha256":"..."},"thumb":{"path":"capture-attachments/thumbs/....png","size":45,"sha256":"..."},"status":"ok"}
```

`status` 取值：

- `ok`：原图与缩略图都在，大小/SHA 与文件一致；
- `image_only`：只有原图，缩略图缺失（恢复后按需重建或占位）；
- `missing`：两者都缺失，只恢复数据库行并在结果中标记；
- `corrupt`：文件存在但读取/哈希失败，备份阶段不写该文件，记录原因码。

清单本身也受 bundle 完整性哈希保护；不能只依赖每个 `AssetChunk` 的 SHA，否则「整段删掉并声称 missing」无法与「备份时本来就缺失」区分。

### D3. 备份时的一致性快照

1. 在同一个数据库读事务内取出 `quick_capture_attachments` 全量行，避免打包途中新增/删除造成半套数据。
2. 对每行 `stat` 原图与缩略图；大小与行内 `byte_size` 不一致时记 `corrupt`（不阻断整个备份，但在结果里计数）。
3. 只打包清单中 `ok` / `image_only` 的文件；未被任何行引用的孤儿文件不打包。
4. 任一文件读取失败：该附件降级为 `corrupt`/`missing`，整包仍可完成；只有清单写入或 bundle 写入失败才中止备份。
5. 完成后把 `capture_attachment_*` 计数写入 `counts`，导入端据此核对，不能靠扫描目录猜数量。

### D4. 恢复：先校验、再事务、最后原子提交文件

恢复顺序固定为：

1. **解析与暂存**：读取 `capture_attachment_manifest` 与 `capture-attachments/` 资产；逐文件校验 `size`、`sha256`、路径合法性和命名空间；清单声明的 `ok` 文件缺失 → 整包判损坏（防止静默丢文件）；清单声明 `missing` 的文件不存在 → 允许，计入警告。
2. **数据库预检**：附件行的 `id` 必须唯一；`item_id` 必须能在恢复后的 `quick_capture_items` 中找到；`position` 去重；不满足则整包拒绝，不能只恢复一半。
3. **文件暂存**：所有文件先落在 `capture-attachments/.restore-<backup_id>/`，`fsync` 后再进入提交阶段；不直接覆盖现有目录。
4. **数据库事务**：在一个 SQLite 事务里写 `quick_capture_items` / `quick_capture_attachments`，事务提交前不移动正式文件。
5. **文件提交**：逐个 `commit_file` 原子替换到 `images/`、`thumbs/`；每个目标文件在替换前把旧文件移到 `.restore-<id>/undo/`，并记录清单。
6. **失败回滚**：任一文件提交失败 → 用 undo 清单恢复旧文件，数据库事务回滚；暂存目录整体删除。成功后删除 undo 与暂存目录。
7. **崩溃恢复**：应用启动时扫描 `capture-attachments/.restore-*`；有 undo 清单且数据库无对应新行 → 回滚文件；数据库已有行且文件齐全 → 完成清理；无法判定时保留现场并写诊断，不自动删用户文件。

跨设备恢复时目标根目录取当前设备的数据目录，不继承来源绝对路径；`id` 冲突按「同 id 同 SHA 复用、同 id 不同 SHA 拒绝整包」处理，避免覆盖本机不同图片。

### D5. 部分文件缺失的呈现

- 恢复结果新增结构化字段：`capture_attachment_restored`、`capture_attachment_missing`、`capture_attachment_corrupt`，并附脱敏清单（只给 id、状态、错误码，不给路径）。
- `missing` 的附件行保留，缩略图接口按现有逻辑返回 `None`；UI 显示「附件文件在备份中缺失」，不删除条目、不伪造占位图。
- 恢复后不立即跑孤儿清理；给 24 小时观察窗，避免 undo 失败时误删可恢复文件。

### D6. 兼容旧备份

- 新版本继续接受 v1–v3：没有 `capture_attachment_manifest` 时，只恢复附件元数据行，全部标记 `missing`，并在结果里显式提示「旧备份不含附件文件」。不得因为缺文件而拒绝整个旧备份。
- v4 新备份在旧客户端上会因版本/未知 section 被拒绝（预期），旧客户端不能静默只恢复一半；版本检查必须在写入数据库之前。
- 迁移不改表结构，不需要数据库 migration；只改 bundle 读写与恢复结果契约。

### D7. 与其他资产命名空间的隔离

恢复端现有分类逻辑把不认识的资产归入剪贴板资产，并用 `clipboard_assets` 行做严格引用校验。新增 `capture-attachments/` 分支必须在进入剪贴板校验之前，否则附件会被误判为「未引用的剪贴板资产」而整包失败。提交阶段也不能复用剪贴板根目录：附件提交目标是 `data_dir/capture-attachments`，剪贴板是 `data_dir/clipboard`。

### D8. 安全与隐私

- 备份默认包含原图，属于用户显式创建的内容；沿用现有备份加密/密封能力，不新增明文旁路。
- 日志、恢复回执、错误信息只记录 id、状态、大小、SHA-256 前 12 位；不记录图片字节、完整 SHA、绝对路径或正文。
- 解压/读取设置单文件与总字节上限（建议沿用附件上限：单图 12 MiB、单附件 8 张、整包附件总字节单独计数），防压缩炸弹式 bundle。
- 路径校验复用 `safe_asset_rel`；清单中的 id 再做一次字符集校验，禁止 `../`、盘符、UNC。

## 3. 迁移计划（分阶段，不一次性大改）

### M0：契约与测试夹具（低风险）

- 定义 `CaptureAttachmentManifestEntry`、状态枚举、恢复结果字段。
- 增加测试：v3 旧包（有行无文件）恢复成功且标记 missing；v4 包 `ok`/`image_only`/`missing` 三态；`capture-attachments/` 不被误归剪贴板。
- 不改 `MANIFEST_VERSION`，先把读写函数与测试落地。

### M1：备份写入

- 备份时按 D3 生成清单并写资产；`counts` 增加四项。
- 单元测试：原图+缩略图、仅原图、两者缺失、行有文件但大小不符、孤儿文件不打包。
- 真实包往返：备份 → 解包校验清单 → 新数据目录恢复 → 字节与 SHA 一致。

### M2：恢复提交与回滚

- 恢复端增加 `capture-attachments/` 分类、清单校验、暂存与 undo 提交。
- 测试：第二个文件提交失败时数据库回滚、旧文件恢复；模拟崩溃后启动清理；同 id 不同 SHA 拒绝。
- 此时才把 `MANIFEST_VERSION` 升到 4。

### M3：UI 与诊断

- 备份/恢复结果展示附件数量、缺失/损坏数量；设置页恢复确认文案说明「附件原图将一并恢复」。
- 收集箱附件缺失时显示明确占位与「备份中缺失」提示，不提供会失败的保存按钮。

### M4：真机与跨设备验收

- Windows 本机：创建含 3 张图（含一张大图）的收集箱条目 → 备份 → 清空数据目录 → 恢复 → 缩略图/大图/保存到暂存架全部可用。
- 跨设备：另一数据目录（模拟新设备）恢复，验证无绝对路径、无孤儿、无覆盖。
- 部分缺失：手工删除一个 thumb 后备份，恢复后该附件标记 `image_only`，其余正常。

## 4. 验收标准

1. v4 备份包含 `capture-attachments/images|thumbs` 资产，清单、`counts`、实际文件三者数量一致。
2. 恢复后数据库行与文件一一对应；原图字节 SHA-256 与备份清单一致。
3. 任一文件缺失/损坏不导致整包静默成功；`ok` 文件缺失判损坏，`missing` 显式告警。
4. 文件提交中途失败可回滚数据库与已替换文件；崩溃后不留下半套正式目录。
5. v1–v3 旧备份仍可恢复，附件标记 missing，不报整包失败。
6. 不含绝对路径、用户名、正文或图片字节到日志/回执。
7. 不改变 `quick_capture_attachments` 表结构与既有 IPC 签名；新增字段有默认值。

## 5. 风险与未决

- **原子性边界**：SQLite 事务与文件系统无法真正两阶段提交，只能靠 undo + 启动恢复；需要在 M2 用故障注入验证。
- **备份体积**：原图最大 12 MiB × 8 张/条，大量条目会显著增大包体；需要在设置页显示预计大小，必要时提供「仅元数据」选项（默认包含文件）。
- **缩略图可重建**：thumb 缺失可按原图重建，但重建需要解码成本；M2 先标 `image_only`，不阻塞恢复，重建放后台。
- **旧客户端**：v4 包对旧客户端不兼容，需在发布说明中标注；不采用「伪装 v3」的兼容技巧。

## 6. 明确不在本 ADR 实施范围

本工作包只提交设计与迁移计划，不修改 `backup.rs`、不升 `MANIFEST_VERSION`、不改数据库、不写恢复代码。实施需主 Agent/用户确认后再按 M0–M4 分批落地。
