# 03 · 数据模型与迁移

> 代码位置：`src-tauri/src/db/mod.rs`（迁移 v7 / v9）、`src-tauri/src/clipboard/store.rs`
> 数据库：现有 SQLite（WAL + 外键 + `busy_timeout`），无第二套存储。
>
> **文档状态：现行（2026-11-28 修订）** · 入口：[README.md](README.md)
> 本轮修订：新增 `clipboard_consent` 授权键与两个加密元数据键；补充 640 预览缓存
> 「不属于 `clipboard_assets`」的派生数据定位与删除语义；更正工作现场快照 UI 状态。

## 一、表结构

### clipboard_items（历史条目）

| 列 | 类型 | 说明 |
|---|---|---|
| `id` | TEXT PK | UUID |
| `kind` | TEXT | `text` / `url` / `html` / `image` / `files`，CHECK 约束 |
| `text` | TEXT | 纯文本正文（≤512 KB，超出截断） |
| `html` | TEXT | 清洗后的 HTML 片段（≤512 KB） |
| `preview` | TEXT | 列表预览（≤220 字符 + 省略号） |
| `title` | TEXT | 展示标题：自动生成（≤30 字符，省略号计入上限）或手动编辑（≤80）；空串时前端回退 `preview`（v15） |
| `title_source` | TEXT | `none`（旧记录，未生成）/ `auto`（采集时生成）/ `manual`（用户编辑，自动规则与去重不覆盖）（v15） |
| `content_hash` | TEXT | SHA-256（类型 + 正文/文件路径/图片字节参与），**唯一索引**；标题不参与哈希 |
| `byte_size` | INTEGER | 文字/HTML 为字节数；图片为 PNG 字节数；文件为现存文件大小合计 |
| `source_app` | TEXT | 来源 exe 文件名（小写） |
| `source_title` | TEXT | 来源窗口标题 |
| `source_kind` | TEXT | 来源识别方式（迁移 16）：`owner` = `GetClipboardOwner()` 记录的系统所有者窗口（**不代表实际复制者**）/ `foreground` = 前台窗口推断（所有者无效时的回退）/ `unknown` = 未能识别 / `''` = 旧记录未记录；旧数据一律为 `''`，不做回填、不猜 |
| `image_width` / `image_height` | INTEGER | 图片尺寸（可空） |
| `file_paths` | TEXT | 文件路径 JSON 数组（≤200 条） |
| `favorite` / `pinned` | INTEGER | 0/1；自动清理不触碰 |
| `copy_count` | INTEGER | 去重命中或显式复制时 +1（使用次数） |
| `created_at` / `last_seen_at` | TEXT | RFC3339；`last_seen_at` 只由真实采集事件推进，显式复制**不更新**，避免复制旧条目时改变排序 |

索引：`content_hash` 唯一；`last_seen_at DESC`；`(kind, last_seen_at DESC)`；
`(favorite, last_seen_at DESC)`。

### clipboard_assets（图片资产）

| 列 | 说明 |
|---|---|
| `id` TEXT PK | UUID |
| `item_id` | → `clipboard_items(id)` ON DELETE CASCADE |
| `role` | `image`（原图）/ `thumb`（缩略图），UNIQUE(item_id, role) |
| `path` | 相对剪贴板根目录的路径（`images/<id>.png`、`thumbs/<id>.png`） |
| `byte_size` / `width` / `height` | 文件大小与尺寸 |
| `created_at` | RFC3339 |

不把二进制写入数据库；根目录位于应用数据目录 `clipboard/` 下，随应用数据迁移。
路径读取前经过 `safe_rel` 校验（拒绝绝对路径、`..`、非普通组件）。

**分组复制/整组粘贴改造（2026-11-29 设计）不新增表或列。** 统一解析结果
`ResolvedGroup/ResolvedContent` 是单次调用的运行时结构，图片明文字节只在内存；
不把临时解密文件路径、Base64 或图片正文写入数据库。`CopyReport` 新增字段属于
IPC DTO 的 additive 变更，不改变 `clipboard_items`、`clipboard_assets`、
`clipboard_group_items` 的持久化契约；详见
[group-copy-paste-architecture.md](group-copy-paste-architecture.md) 第三、十二节。

### clipboard_groups（分组）

| 列 | 说明 |
|---|---|
| `id` TEXT PK | UUID |
| `name` | 默认“截图组 N”/“手动分组”，≤80 字符 |
| `mode` | `auto` / `manual` |
| `status` | `collecting` / `closed` |
| `favorite` / `pinned` | 0/1 |
| `created_at` / `updated_at` / `closed_at` | RFC3339 |

索引：`(status, updated_at DESC)`。

### clipboard_group_items（组内顺序）

| 列 | 说明 |
|---|---|
| `group_id` / `item_id` | 复合主键，双外键 ON DELETE CASCADE |
| `position` | 从 0 递增；**不设唯一约束**，重排在事务内整体重写，避免中间态冲突 |
| `origin` | `auto`（引擎追加）/ `manual`（用户加入/拆分/合并） |
| `added_at` | RFC3339 |

索引：`(group_id, position)`、`item_id`。

### clipboard_task_links（任务关联）

| 列 | 说明 |
|---|---|
| `id` TEXT PK | UUID |
| `task_id` | → `tasks(id)` ON DELETE CASCADE |
| `target_type` | `item` / `group` |
| `target_id` | 对应条目/分组 id（不设外键，删除目标时由应用清理） |
| `created_at` | RFC3339 |

唯一约束 `(task_id, target_type, target_id)`；任务删除只删关联行，剪贴板内容保留。

### clipboard_paste_jobs（逐项粘贴审计）

| 列 | 说明 |
|---|---|
| `id` TEXT PK | UUID |
| `group_id` | 来源分组（可为空） |
| `target_title` / `target_exe` | 目标窗口信息 |
| `status` | `running` / `completed` / `cancelled` / `failed` / `interrupted` |
| `total` / `sent` | 总数与已发送按键数 |
| `started_at` / `ended_at` | RFC3339 |
| `message` | 面向用户的诚实状态文本 |
| `remaining_items` | 未完成条目 id 的 JSON 数组（用于继续） |
| `restored` | 是否恢复了原剪贴板 |

索引：`started_at DESC`。启动时把残留 `running` 任务标记为 `interrupted`（不删除记录）。

### clipboard_snapshot_links（v0.5 工作现场，迁移 v9）

| 列 | 说明 |
|---|---|
| `id` TEXT PK | UUID |
| `snapshot_id` | → `workspace_snapshots(id)` ON DELETE CASCADE |
| `target_type` | `item` / `group` |
| `target_id` | 条目/分组 id |
| `created_at` | RFC3339 |

唯一约束 `(snapshot_id, target_type, target_id)`。只写关联，不复制内容；
素材删除后由应用侧解除关联。对应命令 `clipboard_link_snapshot` /
`clipboard_unlink_snapshot` / `clipboard_snapshot_links`，当前 UI 未接入。

### clipboard_item_project_links / clipboard_group_project_links（v98 项目关联）

数据作用域 Phase 2（`docs/architecture/TaskDock-Global-Project-Data-Scope-Architecture.md` §8）
引入的两张关联表，语义与任务关联一致：

| 列 | 说明 |
|---|---|
| `item_id` / `group_id` | → `clipboard_items(id)` / `clipboard_groups(id)` ON DELETE CASCADE |
| `project_id` | → `workspace_projects(id)` ON DELETE CASCADE |
| `created_at` | RFC3339 |

复合主键 `(item_id, project_id)` / `(group_id, project_id)`，重复关联幂等；索引
`(project_id, item_id)` / `(project_id, group_id)` 供项目筛选。**只存引用**：不复制正文、
不改变归属、不构成 Agent 读取或导出授权（导出仍走预览 + 确认令牌）。

- 命令：`clipboard_link_project` / `clipboard_unlink_project` / `clipboard_project_links`。
- 删除项目只级联删除关联行，剪贴板内容与分组不变；删除条目/分组只清自身关联。
- 备份：登记进 `EXTENDED_TABLES` 与 `BACKUP_TABLES`（restore 顺序 191/192，depends_on
  含 `workspace_projects`）；快速备份按本次实际导出的条目/分组截断，避免恢复指向缺失父行。

## 二、静态加密格式（ADR-0012，批次 1–6）

开启 `clipboard_encrypt_history`（默认关闭，旧库保持明文）后：

- `text` / `html` / `preview` / `title` / `source_app` / `source_title` / `file_paths`：
  `tdcl1:<b64 nonce>:<b64 ciphertext>`，AES-256-GCM；
  AAD = `tdclip|field|<字段名>|<item_id>|v1`，禁止跨条目/跨字段搬运密文。
- 无 `tdcl1:` 前缀视为迁移前明文，读取原样返回（双读兼容）；未知前缀（如 `tdcl2:`）报错，
  **绝不把密文当正文展示**。
- 密钥信封存 `application_settings` 键 `clipboard_crypto_envelope`：格式标识、版本、CEK 代数、
  `kek=dpapi-user`、entropy 标识、DPAPI 密文、创建时间；不含明文 CEK。
- 列表/搜索读取统一解密；搜索与来源筛选在解密结果集内过滤，最多扫描排序前 5000 条；
  不保留明文索引。`file_paths` 解密后再解析 JSON。
- 图片资产容器格式（批次 2 已接入）：文件头 `TDCLB1\0` + 12B nonce + 密文，
  AAD = `tdclip|asset|<image|thumb|preview640>|<item_id>|v1`；文件名与 `clipboard_assets.path`
  布局不变，读取按魔数识别密文并透明解密，旧明文 PNG 原样透传。
- `image_abs_path`（供 OCR/另存/外发/工作篮）在密文资产上会解出
  `transient/<item_id>-image.png` 明文副本；启动、删除条目、清空历史时清理。
- 历史迁移：`clipboard/secure_migration.rs` 按批加密上述 7 个字段与历史图片（幂等、逐字段往返校验、
  完成后 `wal_checkpoint(TRUNCATE)`）；不碰关联表与分组顺序。

## 三、迁移
- 机制：`MIGRATIONS` 数组按 `PRAGMA user_version` 顺序执行，每步 SQL 与版本号
  在同一事务中提交；失败整体回滚，可重试。
- 剪贴板相关：
  - **v7**：5 张剪贴板表 + 索引（属于 v0.5 开发线，旧库升级时自动创建）。
  - **v8**：Agent 事件/通知索引（并行性能专项，仅 `CREATE INDEX IF NOT EXISTS`）。
  - **v9**：工作现场/行动中心表 + `clipboard_snapshot_links`。
  - **v15**：`clipboard_items` 追加 `title` / `title_source` 两列（默认 `''` / `'none'`）。
    旧记录保持空标题由前端回退 `preview` 展示；标题不参与去重哈希，备份/恢复、
    DTO、命令签名同步扩展（`ClipboardItem` 新增两个字段）。
  - **v98**：`clipboard_item_project_links` / `clipboard_group_project_links`
    （数据作用域 Phase 2；只存引用，双外键级联）。v95–v97 已被并行任务占用，顺延至 98。
- 版本检查在测试中覆盖：旧库逐级升级到最新、迁移中途失败回滚后重试成功。
- 回滚/重置路径：数据管理命令按 `EXTENDED_TABLES` 逆序清理，先删两张项目关联表，
  再删 `clipboard_group_items` / `clipboard_items`，避免外键残留。

## 三、去重与归一化

`store::record_capture`：

1. `normalize`：HTML 清洗（去脚本/样式/iframe/表单等主动内容、`on*` 属性、
   `javascript:`）、正文按 UTF-8 边界截断、重新生成预览、计算 `byte_size`。
2. `engine::hash_of`：类型 + 文本 + HTML + 文件路径 + 图片字节 → SHA-256。
3. 命中 `content_hash`：只更新 `copy_count + 1`、`last_seen_at` 与来源快照，
   返回 `created=false`；不新建行、不重新落盘、不参与分组、**不覆盖已有标题**
   （手动标题在重复采集中保持不变）。
   来源三字段（`source_app` / `source_title` / `source_kind`）由
   `store::reconcile_source_snapshot` 作为一个整体决策，不再按列分别 `CASE WHEN`：
   - 新采集可识别（应用非空且非 `unknown`，识别方式为 `owner`/`foreground`）→
     三字段**全部取新值**；新标题为空时写空串，不保留与新应用无关的旧标题；
   - 新采集不可识别（空串/`unknown`/识别方式缺失的半快照）→ **整体保留旧快照**，
     不用 `unknown` 覆盖已识别应用，也不拼出“新应用 + 旧标题”的混合来源；
   - 旧记录 `source_kind=''` 再次被可信采集命中时，三字段一次性补齐。
   单条 `UPDATE` 原子完成，`content_hash` 与 `copy_count`/`last_seen_at` 语义不变。
4. 未命中：图片先写原图 + 缩略图（临时文件 + 原子 rename），再在单事务中插入
   条目与资产；插入前在 worker 线程用 `engine::make_title` 生成自动标题
   （`title_source='auto'`，≤30 字符）；事务失败删除已写文件；唯一约束冲突按重复处理。
5. 自动分组在同一事务内完成，避免“条目入库但分组失败”的半状态。

不同 `kind` 的内容即使文本相同也哈希不同（例如纯文本与 URL），避免错误合并。
标题生成规则见 `engine::make_title`：代码声明行 > Markdown 标题行 > 首个非空行；
URL 取域名 + 首段路径；HTML 优先 `<h1>`/`<title>`；图片为尺寸描述（不推断内容）；
文件列表为首个文件名 + 数量。搜索匹配 `title` 列（`push_search`）。
手动编辑走 `clipboard_rename_item`：非空 → `manual`（≤80 字符），空串 → 按现有内容
重新生成 `auto`。

## 四、删除与引用安全

| 操作 | 行为 |
|---|---|
| 删除分组（保留内容） | 删除分组及其组内关系、分组任务/工作现场关联；条目保留在历史 |
| 删除分组及内容 | 只删除**未被其他分组引用、未被任务或工作现场单独关联、未收藏/置顶**的条目；其余保留，并返回 `retained_shared` |
| 显式删除条目 | 用户明确删除内容：条目、资产引用、组内关系、任务/工作现场关联一并移除；因此从所有分组消失。界面文案已明确提示，不再声称“仍被引用会保留”。**收藏/置顶不豁免显式删除**：固定只防自动清理与主动清空这类批量删除，用户对单条内容的显式删除（卡片删除按钮/菜单、多选批量删除）永远可用 |
| 任务删除 | 仅级联删除 `clipboard_task_links`，剪贴板内容与分组不变 |
| 项目删除 | 仅级联删除 `clipboard_item_project_links` / `clipboard_group_project_links`，剪贴板内容与分组不变 |
| 取消项目关联 | 只删对应关联行；条目仍留在历史与其他项目的关联中 |
| 资产文件 | 删除后检查 `clipboard_assets` 是否仍引用同一路径；无引用才删文件 |
| 清理全部历史（`clipboard_clear_history`） | 只删除普通条目（`favorite=0 AND pinned=0`，与自动清理同一豁免条件）；**收藏/置顶条目保留**，其资产、640 预览缓存、任务/工作现场/项目关联与分组归属原样保留。被删条目的组内关系随级联移除；清空后不再含任何条目的分组连同其分组级任务/工作现场关联一起删除（与单条删除的空分组语义一致），仍含保留条目的分组保留。提交成功后清理失去引用的 `images/`、`thumbs/` 缓存文件与 640 预览缓存，并清空 transient 派生文件（保留条目下次读取按需重建）；OCR 缓存按保留条目校正而非整体丢弃。报告新增 `items_retained`（因豁免而保留的条目数，additive 字段，旧前端可忽略）。系统剪贴板、外部原始文件、任务与现场记录均保留；粘贴进行中拒绝执行 |
| 清空时的采集竞态 | 清空前推进 `capture_epoch`；事件在产生时携带代数，旧代数的事件与排队内容在清空后直接丢弃，不会把清空前的复制重新写回；清空后才产生的复制使用新代数，正常记录。若清空因数据库错误回滚，此前排队未入库的采集会被丢弃（历史本身保持原样），这是“旧内容不得回写”的保守取舍 |

空分组在条目删除后自动清理（含分组任务/工作现场关联），避免留下空壳。
拆分全部条目导致原组删除时，同样清除原组的两类关联，不自动转移到新组。

2026-11-17：补齐工作现场引用保护与删除清理。`target_id` 是多态引用，不能依靠外键
自动清理；原实现仅处理任务关联，导致现场悬空和关联素材误删。上述操作均在原事务内
完成，无表结构/备份格式变化；此前已经产生的悬空关联不在本次操作中全库回扫修复。

## 五、清理策略

`store::cleanup` 在后台线程启动 8 秒后执行，此后每 300 秒一次（同一维护线程每 30 秒
另做一次监听健康检查，不影响清理周期）；也可由设置页手动触发：

1. 关闭最后一张截图早于分组窗口的 `collecting` 组。
2. 非收藏/非置顶条目：
   - 超过 `clipboard_retention_days`（默认 30，1–3650）删除；
   - 超过 `clipboard_max_items`（默认 1000，20–50000）按最旧优先删除；
   - 资产总量超过 `clipboard_max_storage_mb`（默认 512，16–102400）时，
     按最旧优先删除带资产的条目，直到低于上限。
3. 清理无引用资产文件（崩溃/手工改库留下的孤儿文件）。目录不存在属正常情况；
   目录/目录项/元数据读取失败或删除失败都计入失败项数（整目录不可读也计 1 项），
   保留文件供下次清理重试，不静默跳过；
4. 报告删除条数、关闭分组数、释放字节、孤儿文件数/失败项数。

收藏/置顶条目永不自动清理；文件条目不计入“释放字节”（不拥有原文件）。

`cleanup` 是**按保留期/容量**的增量清理，不能当作“清空全部”：用户显式清空走
`store::clear_history`，只删除**普通**条目（`favorite=0 AND pinned=0`；收藏/置顶
豁免，与自动清理同一条件），清空后变空的分组连同分组级关联一并删除；报告在
“已删除条数/分组数/已释放字节”之外新增 `items_retained`（因收藏/置顶豁免而保留
的条目数，additive）。返回报告仍区分“已释放字节”与“数据库已删除但缓存文件删除
失败的数量”（含整个缓存目录读取失败；后者下次清理会重试，不谎报成功）。

## 六、查询与分页

- 列表：`ORDER BY pinned DESC, last_seen_at DESC LIMIT ? OFFSET ?`；
  默认 80，最大 200；返回 `total_items` 供“加载更多”。
- 搜索：`text` / `preview` / `source_app` / `source_title` / `file_paths`
  的 `LIKE %q%`，对 `\`、`%`、`_` 转义（`ESCAPE '\'`），避免通配符注入。
- 筛选：类型、收藏、分组、任务（任务筛选展开到条目及其所属分组）。
- 列表/分组详情 DTO 压实：`text` 只给预览、`html` 清空；完整正文只在详情接口返回，
  避免一次传输大量正文。
- 统计：条目数、分组数、图片数、文件数、收藏数、受保护条目数（`protected_items`，
  `favorite=1 OR pinned=1` 的条目并集，供清空确认提示“将保留 N 条”）、正文/资产
  字节、上限与开关状态。

### 2026-11-17 多选逐项粘贴完整性补充

多选粘贴入队先去重，保留用户所选的部分失效 ID，由既有执行器逐条记为 skipped，
不再悄悄缩小 total；全部失效时仍拒绝开始。每次请求上限 1000 项。
任务返回模型新增 `skipped`（从 `clipboard_paste_items.state='skipped'` 聚合，
不新增数据库列、不建立第二套进度计数）。它与 sent、remaining_items、uncertain_items
共同描述不同结果，不能从 sent<total 直接推断为丢失；sent 仍仅表示按键发送，不表示目标接收。

## 七、设置键

`application_settings` 键值表 + `Settings` 强类型视图（全部带默认值）：

| 键 | 默认 | 校验 |
|---|---|---|
| `clipboard_enabled` | true | bool |
| `clipboard_paused` | false | bool |
| `clipboard_capture_images` | true | bool |
| `clipboard_capture_files` | true | bool |
| `clipboard_capture_html` | true | bool |
| `clipboard_auto_group` | true | bool |
| `clipboard_group_window_secs` | 45 | 5–600 |
| `clipboard_retention_days` | 30 | 1–3650 |
| `clipboard_max_items` | 1000 | 20–50000 |
| `clipboard_max_storage_mb` | 512 | 16–102400 |
| `clipboard_exclude_apps` | 空 | ≤4096 字符、无控制字符 |
| `clipboard_paste_interval_ms` | 350 | 100–5000 |
| `clipboard_sensitive_filter` | true | bool |
| `clipboard_encrypt_history` | false（新库与旧库一致） | bool；升级用户保持现状，首次开启需自检 + 恢复材料或风险确认 |
| `clipboard_consent` | 见下 | 版本化 JSON，解析失败 fail-closed |
| `clipboard_backup_recovery_issued_at` | 空 | RFC3339；仅表示「曾生成含一次性恢复密钥的加密备份」，不含密钥 |
| `clipboard_crypto_recovery_risk_ack_at` | 空 | RFC3339；用户明确接受无恢复材料风险的时间 |
| `clipboard_group_seq`（内部） | 0 | 自动分组命名序号 |

`clipboard_consent`（`consent.rs`，version=1）：

```json
{
  "version": 1,
  "state": "pending_new | pending_upgrade | granted | declined | revoked",
  "scopes": { "text": true, "images": false, "html": false, "files": false },
  "decidedAt": "2026-11-28T10:00:00Z",
  "source": "fresh_default | existing | legacy_upgrade_paused | missing | user",
  "prior": { "enabled": true, "paused": false, "scopes": { "text": true, "images": true, "html": true, "files": true } }
}
```

- `prior` 只保存升级前的采集开关与范围，用于确认界面预填/恢复，**不含历史内容**；
- 非 `granted` 状态记录中的 `scopes` 在解析时被清空（防止「拒绝后仍保留图片授权」）；
- `granted` 必须 `text=true`，否则解析失败按不可采集处理；
- 该键不是普通开关：`capture_allowed` 同时要求 `consent=granted && enabled && !paused`。

派生预览缓存 `thumbs/<id>-preview-640.png` **不登记** `clipboard_assets`，不参与引用计数；
其生命周期由 `store::remove_preview_caches` 跟随条目删除、分组删除、保留期清理与清空历史，
孤儿扫描只作崩溃兜底。

设置写入沿用现有 `settings` 命令的校验与广播；旧库缺少这些键时按默认值工作。
