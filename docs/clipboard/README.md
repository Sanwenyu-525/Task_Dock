# 智能剪贴板 · 文档总入口

> **文档状态：现行（唯一入口）** · 更新：2026-11-28 · 版本：v0.5.0
> 代码锚点：`src-tauri/src/clipboard/`、`src-tauri/src/commands/clipboard.rs`、
> `src/components/clipboard/`、`src/components/capsule/ClipboardLite.tsx`、
> `src/store/useClipboardStore.ts`、`src/lib/bridge.ts`、`src-tauri/src/db/mod.rs`
>
> 本文件是剪贴板子系统的唯一索引入口。其他文档（需求、架构、数据模型、UI、测试、
> 验收报告、安全专项、ADR）都必须从这里进入；历史验收报告只作证据，不再作为规范。

---

## 一、产品定位

Task Dock 的智能剪贴板是**本地优先的历史与复用中枢**：把用户主动复制的文本、链接、
富文本、截图和文件列表沉淀为可搜索、可分组、可复用的历史，并支持把条目/分组手动交给
本机 Agent。

它不是一个独立剪贴板管理器，也不是云服务：

- 不做云同步、不做遥测上传、不自动发送给 Agent；
- 不引入第二套数据库、第二套密钥体系或第二套窗口体系；
- 所有粘贴自动化只在用户显式点击后发生；
- 采集必须先获得用户授权，未授权时后端不读取剪贴板正文，也不写历史。

## 二、当前功能状态（以真实代码为准）

| 能力 | 状态 | 说明 / 锚点 |
|---|---|---|
| 自动采集（文本/链接/HTML/图片/文件） | ✅ 已实现 | Win32 格式监听，`clipboard/platform.rs`；受授权、总开关、暂停、排除名单、敏感过滤约束 |
| 首次隐私授权（版本化 consent） | ✅ 本轮实现 | `clipboard/consent.rs` + `clipboard_consent_decide`；全新安装默认不采集；旧版本升级需一次确认；图片单独授权 |
| 去重 / 使用次数 / 收藏 / 置顶 | ✅ | `content_hash` 唯一索引；显式复制不推进 `last_seen_at`；收藏/置顶豁免自动清理与主动清空（显式删除不受限） |
| 智能连续收集（自动分组） | ✅ | 纯函数引擎 `clipboard/engine.rs`，默认 45s 窗口（5–600s 可配） |
| 手动分组整理（改名/排序/拆分/合并/删除） | ✅ | 删除分组默认保留条目；共享条目按引用保护 |
| 单项/整组复制、逐项粘贴 | ✅ | 粘贴状态机 `PasteManager`；只对「按键已发送」负责 |
| 手动 OCR | ✅ | `clipboard_ocr`（系统 OCR + 并发配额）；结果按 `(item_id, content_hash)` 复用 |
| 自动 OCR | ⛔ 未启用 | 设置键保留并如实展示，开关禁用；采集热路径未接入 |
| 历史静态加密（CEK/DPAPI） | ✅ 可选（默认关闭） | `clipboard/secure.rs`；信封 `dpapi-user`；首次开启需自检 + 恢复材料确认；字段/资产/派生缓存分层加密 |
| 加密开启前自检 + 恢复材料提示 | ✅ 本轮实现 | `clipboard_crypto_self_check` / `clipboard_crypto_status`；拒绝降级明文 |
| 历史迁移（明文 → 密文） | ✅ | `secure_migration.rs`：备份 → 计数校验 → 逐条往返 → 断点续跑；失败不切换 |
| 可迁移加密备份 + 一次性恢复密钥 | ✅（备份侧） | `backup_crypto.rs` + 备份命令；恢复密钥只展示一次、绝不落库；剪贴板侧只记录「已生成」时间戳 |
| 任务关联 | ✅ | `clipboard_task_links` + `TaskLinkBar` |
| 项目关联 | ✅ | `clipboard_item_project_links` / `clipboard_group_project_links`（迁移 98）+ `ProjectLinkBar`，只影响浏览范围，绝不删除内容 |
| 工作现场（快照）关联 | ✅ UI 已接入 | `clipboard_snapshot_links` + `WorkspaceLinkBar` |
| Agent 本地导出（Markdown + 图片 + manifest） | ✅ | 导出前统计 + 单次确认 token + 审计；导出包为明文，保留天数可配 |
| 完整侧边栏页面 / 抽屉 / 胶囊轻量入口 | ✅ | `ClipboardWorkspace`（page/drawer 同一实现）、`ClipboardDrawer`、`ClipboardLite` |
| 图片预览缓存（640px 派生） | ✅（本轮修复） | 加密开启时必须加密；删除条目/分组/清理/清空立即清理；孤儿扫描只作兜底 |
| 云同步 / 跨设备 | ⛔ 明确不做 | — |

工作台按当前页面可见性、活动标签或已打开的抽屉加载剪贴板列表。历史设置中的 `compact`、`minimal` 主窗模式允许用户继续在工作台查看条目。

## 三、系统架构

```
┌────────────────────────────── 前端（React 19 + Zustand）──────────────────────────────┐
│ 主工作台侧边栏页面 ClipboardWorkspace（page 形态）                                       │
│ 标题栏抽屉 ClipboardDrawer（drawer 形态，同一 ClipboardWorkspace 复用）                   │
│ 胶囊 ClipboardLite（轻量入口：最近条目/暂停/授权状态）                                    │
│ 设置页 ClipboardSettingsPage（授权、采集范围、加密/恢复材料、清理与诊断）                  │
│ 首次授权对话框 ClipboardConsentDialog（文本/图片/HTML/文件路径分别勾选）                   │
│   └─ useClipboardStore（筛选/分页/多选/离场） + bridge.ts（73 个命令 + 事件订阅）          │
└───────────────────────────────────┬──────────────────────────────────────────────────┘
                                    │ invoke（camelCase 参数，snake_case DTO）
┌───────────────────────────────────▼──────────────────────────────────────────────────┐
│ commands/clipboard.rs：参数校验、DTO 压实、运行时取用、授权决策、加密状态                │
├──────────────────────────────────────────────────────────────────────────────────────┤
│ clipboard/                                                                            │
│  mod.rs            ClipboardRuntime（采集/维护/粘贴/事件）、配置收敛 apply_config        │
│  platform.rs       Win32 监听、格式读写、序列号隔离、敏感标记、粘贴注入、粘贴恢复         │
│  engine.rs         纯逻辑：类型判定/哈希/预览/自动标题/敏感特征/HTML 净化/分组引擎       │
│  store.rs          条目/分组/资产/预览缓存/清理/删除/OCR 缓存                           │
│  secure.rs         CEK 信封（DPAPI）、字段与资产加解密、自检、恢复材料元数据             │
│  secure_migration.rs 历史迁移（备份/计数/逐条校验/续跑/回滚）                          │
│  backup_crypto.rs  备份口令 + 一次性恢复密钥（Argon2id + 信封），仅备份流程使用          │
│  consent.rs        版本化授权记录（状态/范围/来源/升级前偏好），fail-closed             │
│  acl.rs            剪贴板目录 ACL 收紧（仅当前用户）                                    │
│  resolve.rs        分组内容统一解析（读取/解密/校验/预算/诊断，复制与自动粘贴共用）        │
│  manual_copy.rs    复制整组输出适配器（HTML/CF_HTML/CF_UNICODETEXT/报告）                │
│  agent_bridge.rs   Agent 导出打包与审计                                                 │
└───────────────────────────────────┬──────────────────────────────────────────────────┘
                                    │ SQLite（WAL / 外键 / busy_timeout）
┌───────────────────────────────────▼──────────────────────────────────────────────────┐
│ db/mod.rs：迁移（v7 基础表、v9 快照关联、迁移 15/16 标题与来源）                        │
│ clipboard/mod.rs：迁移 98（条目/分组 ↔ 项目关联，剪贴板自有迁移）                        │
│ application_settings：剪贴板开关/范围/保留期/加密/授权记录/加密元数据                     │
└──────────────────────────────────────────────────────────────────────────────────────┘
```

**保留的既有架构（本轮不重写）**：`ClipboardRuntime`、`platform` 监听适配、`engine`
分组引擎、现有数据库与迁移机制、统一 `useClipboardStore`、`ClipboardWorkspace` 复用、
`PasteManager` 状态机、Agent 导出确认与审计机制。

## 四、核心调用链

### 1) 采集链（含授权闸门）

```
Win32 WM_CLIPBOARDUPDATE
  → platform::ClipboardMonitor 回调
  → Settings::load_clipboard(&db)               // 设置结构 + 版本化 consent 一起解析
  → config.capture_allowed()?                   // false：不读取正文、不写历史
        ├─ 未授权 / 授权记录损坏 → 直接返回（日志只记状态，不记内容）
        ├─ 总开关关闭 / 暂停 / 配置异常 → 直接返回
        └─ true → platform::read_clipboard_for_event()   // 此时才读剪贴板
  → engine::classify / sensitive_filter / preview
  → store::record_capture()
        ├─ 内容哈希去重（命中只更新次数/时间/来源）
        ├─ 图片 → images/<id>.png（加密开启时容器密文）
        ├─ 缩略图 → thumbs/<id>.png（同上）
        ├─ 自动标题 / 自动分组（engine::GroupingEngine）
        └─ 事件 clipboard-changed → 前端增量刷新
```

### 2) 授权链（后端是唯一边界）

```
用户点击「查看采集范围并授权」
  → frontend: clipboardConsentDecide("grant" | "decline" | "revoke" | "defer", scopes)
  → commands::clipboard_consent_decide
        ├─ 校验：grant 必须含文本；升级确认沿用 prior（enabled/paused）
        ├─ 单事务写：application_settings["clipboard_consent"] + 采集范围三个开关 + 启停
        ├─ 审计事件 CLIPBOARD_CONSENT_UPDATED（只记动作与范围布尔）
        └─ ClipboardRuntime::apply_config(capture_allowed, enabled, paused)
  → clipboard_status 返回 consent + captureState + unauthorized
```

`capture_allowed = 配置无错 && consent=granted && enabled && !paused`。
`pending_new` / `pending_upgrade` / `declined` / `revoked` / 记录损坏 → 均为未授权。

### 3) 预览链（P2 修复后）

```
clipboard_preview(itemId)
  → 读取当前 clipboard_encrypt_history
  → store::preview_data_url(db, root, itemId, require_encryption)
        ├─ 命中缓存：加密开启时明文缓存视为过期 → 删除后重建
        ├─ 读原图（密文按需解密到内存）→ 缩放到最长边 640 → PNG
        ├─ require_encryption=true：secure::require_encrypted_blob（缺密钥直接失败）
        │     └─ 失败：只返回内存预览 + 诊断码 CLIPBOARD_PREVIEW_CACHE_PLAINTEXT_BLOCKED
        └─ require_encryption=false：允许明文缓存（迁移前行为，界面已如实说明）
```

### 4) 删除链（P2 修复后）

```
delete_items / delete_group / cleanup / clear_history
  → 删除数据库行（引用安全：仍被其他分组/任务引用的资产保留）
  → remove_files_unreferenced（原图/缩略图）
  → remove_preview_caches（thumbs/<id>-preview-640.png，立即删除并计数）
  → remove_transient_for（OCR/另存留下的明文派生文件）
  → clear_history 只删普通条目（收藏/置顶豁免，报告含 items_retained），
    额外 purge_orphan_files + purge_transient_assets
  → cleanup_orphan_files 仍作为崩溃兜底（不再依赖 5 分钟定时任务完成正常删除）
```

### 5) 加密 / 迁移 / 备份链

```
首次开启加密（设置页开关）
  → commands::update_settings 前置检查
        ├─ secure::self_check：ensure_envelope → DPAPI 解封装 → 字段加密/解密往返
        ├─ 无 recoveryIssuedAt 且无 riskAck → 拒绝写入，要求生成恢复材料或确认风险
        └─ 通过后才写 clipboard_encrypt_history=true
历史迁移（「加密现有历史」）
  → secure_migration::encrypt_existing_history_with_backup
        ├─ 备份 DB 快照 + 图片副本（不可覆盖、不可静默删除）
        ├─ 计数核对（条目/资产/关联），不一致即中止
        ├─ 逐条字段往返 + 资产往返，失败不切换
        └─ 断点续跑（已加密条目跳过），保留回滚目录
可迁移备份（「数据备份」页）
  → backup_crypto::create(passphrase, with_recovery)
        ├─ Argon2id 派生 + 口令/恢复密钥双信封（同一 BEK）
        ├─ 恢复密钥只随本次响应展示一次
        └─ 成功后仅写 clipboard_backup_recovery_issued_at（时间戳，不含密钥）
```

## 五、数据模型（摘要）

| 表 | 作用 | 关键约束 |
|---|---|---|
| `clipboard_items` | 历史条目 | `content_hash` 唯一；`kind` CHECK；`last_seen_at DESC` 索引 |
| `clipboard_assets` | 原图/缩略图 | `UNIQUE(item_id, role)`；`ON DELETE CASCADE`；只存相对路径 |
| `clipboard_groups` / `clipboard_group_items` | 分组与成员 | 成员引用条目，删除分组默认保留条目 |
| `clipboard_task_links` | 条目/分组 ↔ 任务 | 删任务只删关联，不删内容 |
| `clipboard_snapshot_links` | 条目/分组 ↔ 工作现场快照 | 同上 |
| `clipboard_item_project_links` / `clipboard_group_project_links` | 条目/分组 ↔ 项目 | 迁移 98（clipboard 模块自有迁移）；只影响浏览范围，删项目只级联关联行 |
| `clipboard_paste_jobs` / `clipboard_paste_items` | 逐项粘贴状态机 | 同一时刻一个任务；只记录发送事实 |

**没有新增表**。授权是 `application_settings` 中的版本化 JSON：

```json
{
  "version": 1,
  "state": "pending_new | pending_upgrade | granted | declined | revoked",
  "scopes": { "text": true, "images": false, "html": false, "files": false },
  "decidedAt": "2026-11-28T10:00:00Z",
  "source": "fresh_default | existing | legacy_upgrade_paused | missing | user",
  "prior": { "enabled": true, "paused": false, "scopes": { ... } }
}
```

`prior` 只含升级前的采集开关（用于确认界面预填/恢复），不含任何历史内容。
派生预览缓存 `thumbs/<id>-preview-640.png` 不写 `clipboard_assets`，不参与引用计数。

## 六、安全与隐私模型

1. **授权前置**：consent 未 granted 时后端不读正文/不写历史；`clipboard_probe`
   同样受此限制，诊断不能成为读取旁路。设置页写开关也不能绕过（写侧再次校验）。
2. **fail-closed**：授权记录缺失/损坏/版本不认识、配置键缺失/损坏/越界、数据库读失败，
   一律按未采集处理；损坏原始值保留在 `clipboard_config_corrupt_backup`。
3. **密钥边界**：CEK 32 字节随机，仅以 DPAPI（当前 Windows 用户）封装态落库；
   信封 `format/version/kek=dpapi-user` 严格校验，不静默重建。
4. **加密分层**：正文/可检索元数据为字段级 AEAD；原图/缩略图为容器密文；
   640 预览缓存在加密开启时必须加密，失败只返回内存预览。
5. **恢复材料**：备份口令 + 一次性恢复密钥属于**备份**流程，不属于历史加密本身；
   界面明确说明「DPAPI 与当前用户绑定、换用户/换机不可解密」，并展示是否已生成恢复材料。
6. **敏感内容**：尊重系统/密码管理器标记；高置信 PEM/令牌过滤默认开启；
   排除名单按小写 exe 名；来源未知时启用更保守的凭据字段过滤。
7. **日志与审计**：只记录类型/大小/计数/失败原因与授权动作，不记录正文、图片、
   文件路径或密钥；Agent 导出有独立审计事件。
8. **文件系统**：剪贴板目录经 `acl.rs` 收紧到当前用户；明文迁移备份需用户确认后手动清理，
   删除备份不属于自动流程。

## 七、项目 / 任务 / 工作现场关联

- **任务**：`TaskLinkBar` 手动关联；任务详情回看；删除任务只删关联。
- **项目**：`ProjectLinkBar` + 工具栏项目范围（全部/当前项目/未关联）；项目关联是
  **筛选维度**，绝不因项目删除而清空剪贴板。
- **工作现场**：`WorkspaceLinkBar` 在快照详情中关联条目/分组；关联同样不复制、不移动内容。
- 三种关联都写独立关联表，不修改 `clipboard_items` 正文。

## 八、UI 入口与组件结构

| 入口 | 形态 | 组件 |
|---|---|---|
| 主工作台侧边栏 | 完整页面 | `ClipboardWorkspace`（`variant="page"`）+ `ClipboardWorkspace.Layout/Header/Toolbar` |
| 标题栏图标 | 抽屉 | `ClipboardDrawer` → 同一 `ClipboardWorkspace`（drawer 形态） |
| 悬浮胶囊 | 轻量 | `ClipboardLite`（最近条目、暂停、未授权提示） |
| 设置页 | 分区 | `ClipboardSettingsPage`（授权、范围、加密与恢复材料、清理、诊断、导出保留） |
| 首次授权 | 模态 | `ClipboardConsentDialog`（文本锁定、图片/HTML/文件路径可勾选） |
| 状态徽标 | 页头/抽屉头 | `ClipboardWorkspace.status.ts::deriveMonitorStatus` |

状态优先级：**未授权 > 配置异常 > 未知/查询中 > 停用 > 暂停 > 监听中**。
未授权是独立根因态，不显示为「已暂停」或「监听中」；历史查看与手动粘贴不受影响。

## 九、IPC 契约（分组）

| 分组 | 代表命令 | 说明 |
|---|---|---|
| 采集/状态 | `clipboard_status`、`clipboard_consent_decide`、`clipboard_probe`、`clipboard_repair_config` | 状态含 `consent`、`unauthorized`、`captureState` |
| 历史/分组 | `clipboard_list`、`clipboard_groups`、`clipboard_group_*`、`clipboard_delete_*`、`clipboard_clear_history` | DTO 为 snake_case；删除报告含 `cache_removed/cache_failed`；清空报告含 `items_retained`（additive） |
| 复制/粘贴 | `clipboard_copy_*`、`clipboard_paste_*` | 粘贴只报告发送事实 |
| 图片/OCR | `clipboard_preview`、`clipboard_image`、`clipboard_ocr` | `preview` 自动按加密状态决定缓存 |
| 加密/迁移 | `clipboard_encrypt_history_migrate`、`clipboard_crypto_status`、`clipboard_crypto_self_check`、`clipboard_crypto_ack_no_recovery` | 自检失败拒绝开启 |
| 关联/导出 | `clipboard_link_*`、`clipboard_export_*`、`clipboard_purge_agent_exports` | 导出需单次确认 token + 审计 |

参数 camelCase、DTO snake_case；新增命令必须同步 `bridge.ts` 类型与 Rust 签名。

## 十、测试体系

| 层级 | 位置 | 说明 |
|---|---|---|
| Rust 单元/集成 | `src-tauri/src/clipboard/**` 内 `#[cfg(test)]`、`src-tauri/src/db/mod.rs` tests | 引擎纯函数、存储/加密/迁移/删除/授权/配置修复 |
| Rust 真实 Windows | `src-tauri/tests/real_*.rs`（`#[ignore]`） | DPAPI、真实剪贴板监听/采集/粘贴、备份跨环境恢复 |
| 前端 | `src/components/clipboard/*.test.tsx`、`ClipboardWorkspace.status.test.ts`、`ClipboardConsentDialog.test.ts`、`ClipboardPanel.test.tsx` | 授权状态派生、范围预填、页面/抽屉交互、删除离场 |
| 证据 | `tmp/acceptance/clipboard-*/`、`docs/clipboard/evidence/` | 命令、退出码、日志、截图；历史报告不覆盖 |

测试纪律：未执行的用例写「未执行」；`#[ignore]` 与真实 Windows 用例不得混入普通通过数。

## 十一、当前已知问题（如实记录）

1. 自动 OCR 未实现：设置项保留但开关禁用；采集热路径不调用 OCR。
2. Agent 导出包为明文（用户显式操作 + 保留天数），历史加密不覆盖导出包。
3. 加密开启后搜索为「解密后过滤」，条目/来源最多覆盖排序前 5000 条、分组 500 个。
4. 迁移遗留的明文备份目录需用户确认后手动清理（不做自动删除）。
5. 640 预览缓存在加密关闭时仍为明文派生数据（与迁移前行为一致，界面已说明保护范围）。
6. 授权范围与设置开关双向同步：如需扩大范围必须重新授权；旧版本升级必须一次确认。
7. 非 Windows 平台仅有编译桩，不做真实监听。

## 十二、文档索引与状态定义

状态定义：

- **现行**：与当前代码一致，可直接作为规范。
- **历史**：某一轮验收/交付的原始证据，保留不覆盖，不作为当前规范。
- **设计草案**：方案与风险分析，未全部落地，落地部分以现行文档与代码为准。

| 文档 | 状态 | 内容 |
|---|---|---|
| [01-requirements.md](01-requirements.md) | 现行（2026-11-28 修订） | 需求、边界、验收标准 |
| [02-architecture.md](02-architecture.md) | 现行（2026-11-28 修订） | 分层、模块、调用链、配置收敛 |
| [03-data-model.md](03-data-model.md) | 现行（2026-11-28 修订） | 表结构、迁移、派生缓存与授权键 |
| [04-monitor-security.md](04-monitor-security.md) | 现行 | Win32 监听、敏感标记、粘贴保护 |
| [05-grouping-engine.md](05-grouping-engine.md) | 现行 | 自动分组状态机 |
| [06-copy-paste-protection.md](06-copy-paste-protection.md) | 现行 | 复制/粘贴/恢复/序列号 |
| [07-ui-and-integrations.md](07-ui-and-integrations.md) | 现行（2026-11-28 修订） | 三入口、状态、关联、设置页 |
| [08-testing-performance.md](08-testing-performance.md) | 现行（2026-11-28 修订） | 测试矩阵、命令、证据、性能 |
| [group-copy-paste-architecture.md](group-copy-paste-architecture.md) | 现行（2026-11-29 设计并同日实施；进度事件与真机矩阵未实施） | 分组复制与整组粘贴的统一解析核心、两个输出适配器、CF_HTML/预算/错误/测试 |
| [09-implementation-report.md](09-implementation-report.md) | 现行（2026-11-28 修订） | 当前实现与遗留 |
| [10-remediation-acceptance.md](10-remediation-acceptance.md) | 历史 | P0/P1 整改验收（2026-11 上旬） |
| [11-final-release-acceptance.md](11-final-release-acceptance.md) | 历史 | 首轮发布验收 |
| [12-fourth-round-acceptance.md](12-fourth-round-acceptance.md) | 历史 | 第四轮验收 |
| [13-fifth-round-final-acceptance.md](13-fifth-round-final-acceptance.md) | 历史 | 第五轮验收 |
| [14-2026-11-19-ui-polish-acceptance.md](14-2026-11-19-ui-polish-acceptance.md) | 历史 | UI 精修验收 |
| [15-remediation-acceptance-2026-11-28.md](15-remediation-acceptance-2026-11-28.md) | 历史（本轮） | 隐私授权/加密恢复/预览缓存专项验收，CONDITIONAL PASS |
| [security-governance/README.md](security-governance/README.md) | 现行索引 | 安全专项批次状态 |
| [security-governance/01-current-data-flow.md](security-governance/01-current-data-flow.md) | 现行 | 数据流与落点 |
| [security-governance/02-threat-model.md](security-governance/02-threat-model.md) | 现行 | 威胁模型 |
| [security-governance/03-encryption-options.md](security-governance/03-encryption-options.md) | 设计草案 | 加密选型（已落地为 ADR-0012 方案） |
| [security-governance/04-privacy-consent.md](security-governance/04-privacy-consent.md) | 现行（2026-11-28 落地） | 版本化授权模型与测试 |
| [security-governance/05-migration-plan.md](security-governance/05-migration-plan.md) | 现行 | 迁移方案 |
| [security-governance/06-backup-recovery.md](security-governance/06-backup-recovery.md) | 现行（2026-11-28 修订） | 备份/恢复材料边界 |
| [security-governance/07-test-matrix.md](security-governance/07-test-matrix.md) | 现行（2026-11-28 修订） | 安全测试矩阵 |
| [security-governance/08-implementation-plan.md](security-governance/08-implementation-plan.md) | 现行（2026-11-28 修订） | 批次与落地状态 |
| [../adr/0012-clipboard-static-encryption.md](../adr/0012-clipboard-static-encryption.md) | 现行（2026-11-28 修订） | 静态加密决策 |

## 十三、版本与更新记录

| 日期 | 变更 |
|---|---|
| 2026-11-20 | 剪贴板设置从 SettingsPanel 分组迁移为独立设置页 |
| 2026-11-23 | 项目关联（v17）；Agent 导出确认与审计；标题/来源字段 |
| 2026-11-26 | 640 预览缓存、OCR 并发配额、粘贴状态机补强、加密历史迁移 |
| **2026-11-28** | **首次隐私授权（版本化 consent）、加密自检与恢复材料状态、预览缓存加密失败不降级明文、删除立即清理预览缓存、本 README 与全套文档状态统一** |
| 2026-11-29 | 清空历史豁免收藏/置顶条目（只删普通条目，分组随内容保留，`ClearReport.items_retained` additive；统计新增 `protected_items`）；确认对话框明示保留数；显式删除不受固定限制 |

变更记录只写事实与锚点；验收结论与证据放各轮验收报告，不写入本索引。
