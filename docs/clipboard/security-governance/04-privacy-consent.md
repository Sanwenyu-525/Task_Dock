# 04 · 隐私授权设计

> **文档状态：现行（2026-11-28 已落地）** · 总入口：[../README.md](../README.md)
> 本文前半保留 2026-11-23 的设计推导；实现结果见 §9，代码锚点
> `src-tauri/src/clipboard/consent.rs`、`commands/clipboard.rs`、`db/mod.rs`。

| 项目 | 内容 |
|---|---|
| 状态 | **已实施（批次 12，2026-11-28）** |
| 日期 | 2026-11-23 设计 · 2026-11-28 落地 |
| 范围 | 采集授权、图片授权、监听控制、保留期、来源排除、过滤局限口径、Agent 导出授权 |
| 原则 | 默认最小采集；授权可撤回；所有限制如实说明，不宣传绝对安全 |

## 1. 授权模型现状与目标

### 1.1 现状（2026-11-23 设计时）

- 设置项已有：`clipboard_enabled`（总开关）、`clipboard_paused`（临时暂停）、`clipboard_capture_images`、`clipboard_capture_files`、`clipboard_capture_html`、`clipboard_retention_days`、`clipboard_max_items`、`clipboard_max_storage_mb`、`clipboard_exclude_apps`、`clipboard_sensitive_filter`、`clipboard_ocr_auto`。
- 首次启动**尚无独立的采集授权引导**；开关存在于设置页，但新用户在未明确知情的情况下可能已被默认采集。
- 备份恢复时 `clipboard_enabled` / `clipboard_paused` 不写回本机（`LOCAL_PRIVACY_SETTINGS`），避免旧备份重新打开采集。

> **2026-11-28 更新**：上述缺口已补齐——`clipboard_consent` 版本化记录 + 首次授权对话框；
> 全新安装 `pending_new` 且 `enabled=false`；旧库 `pending_upgrade`；后端 `capture_allowed`
> 强制授权。详见 §9。

### 1.2 目标

1. **首次明确授权**：首次进入剪贴板功能（或首次启动检测到剪贴板模块可用）时，展示授权说明：采集什么、存哪里、是否含图片、可随时关闭/清空；用户显式同意后才开启采集。未同意 = `enabled=false / paused=true`（fail-closed 口径与现有配置损坏语义一致）。
2. **图片采集单独授权**：图片是高敏资产（截图含密码框/人脸/证件），与文本采集分开开关；关闭后不写原图、不写缩略图/预览缓存。
3. **授权状态可见、可撤回**：设置页与抽屉状态明确区分「未授权 / 监听中 / 已暂停 / 已停用 / 配置异常」。
4. **撤回不删除历史**：关闭采集只停止新记录；历史是否保留由「清理全部历史」与保留期控制，避免静默删除用户数据。

## 2. 授权与控制项设计

| 能力 | 控制项 | 行为 | 现状对接 |
|---|---|---|---|
| 采集总授权 | 首次授权确认 + `clipboard_enabled` | 关闭后监听线程不读取、不入库；不删历史 | 已有开关，补首次引导与文案 |
| 临时暂停 | `clipboard_paused` | 暂停期间不补录；恢复后只记新事件 | 已有 |
| 图片采集 | `clipboard_capture_images` | 关闭：图片事件跳过，不落原图/缩略图/预览缓存；文件/文本不受影响 | 已有开关，补独立说明与清理联动 |
| 文件路径采集 | `clipboard_capture_files` | 关闭：文件列表条目不记录路径 | 已有 |
| HTML 采集 | `clipboard_capture_html` | 关闭：HTML 片段不保存，纯文本回退按现有判定 | 已有 |
| 清理全部历史 | 现有清理命令 | 清空条目 + 关联资产 + 预览缓存 + 导出目录策略（见 §5）；OCR 缓存失效 | 已有，补缓存/导出覆盖核对 |
| 保留期 | `clipboard_retention_days` / `clipboard_max_items` / `clipboard_max_storage_mb` | 非收藏/非置顶按天、条数、容量淘汰；收藏置顶不被自动清理 | 已有 |
| 来源应用排除 | `clipboard_exclude_apps` | 按 exe basename 大小写不敏感匹配；命中跳过；文档声明排除名单不是安全边界 | 已有 |
| 敏感过滤 | `clipboard_sensitive_filter` | 高置信模式始终过滤；保守模式仅来源未知时启用；可关闭但需明示风险 | 已有，文案补局限 |
| OCR 自动识别 | `clipboard_ocr_auto` | 现状第一阶段仅存设置值，不接采集热路径；不上传 | 已有，保持 |

## 3. 首次授权流程（已落地，见 §9）

1. 检测到剪贴板模块首次启用（无授权记录键）→ 不启动采集读取。
2. 展示授权说明（本地文案，要点）：
   - 会记录复制的文本/链接/网页片段；可选是否记录图片与文件路径。
   - 历史只保存在本机应用数据目录；可在设置中暂停、关闭或清空。
   - 应用会尝试识别并跳过部分私钥/令牌，但**不能保证识别全部敏感内容**；涉及高度敏感内容时建议暂停监听或排除对应应用。
   - 图片不做内容识别；截图中的文字/画面是否敏感由用户判断。
3. 选项：「仅文本」「自定义范围（文本 + 图片/HTML/文件路径）」「暂不开启」。选择前两者写对应授权键；选择暂不开启保持关闭，下次进入可再引导。
4. 授权键纳入 `application_settings` 白名单与默认值；旧库升级不替用户默认同意：暂停新采集并预填原偏好，待一次明确确认后恢复（已实现，见 §9.4）。

## 4. 敏感内容过滤的文案口径（强制）

所有面向用户的位置（设置页、抽屉、帮助、导出提示、备份说明）统一使用以下口径，禁止出现「安全加密全部密码」「自动保护所有敏感信息」类表述：

- 过滤基于固定特征匹配（私钥头、常见令牌格式、凭据赋值结构、认证头、JSON 凭据字段），**可能漏识别**自定义令牌、验证码、银行卡号、手写密码、截图内文字。
- 来源未知时启用更保守的凭据匹配，但仍不保证全覆盖。
- 排除名单只覆盖能推断出来源的应用；识别不到来源的复制不受其保护。
- 静态加密保护的是落盘后的历史；采集那一刻已进入内存/剪贴板系统不在加密范围内。
- 开关开启时覆盖 `text/html/preview/title/source_app/source_title/file_paths` 与图片资产；
  仍可见的见证元数据只有类型、尺寸、大小、哈希、时间与收藏状态。搜索在解密后过滤，
  最多覆盖排序前 5000 条，不保留明文索引。
- 高敏感场景（密码管理器、证件、财务）建议直接暂停监听或把对应应用加入排除名单。

## 5. 清理与生命周期联动

| 对象 | 删除/清理触发 | 现状核对项 |
|---|---|---|
| 条目行（text/html/preview/title/paths/source） | 单删、清空、过期淘汰 | 密文形态下删除逻辑不变；删除后触发 WAL checkpoint 策略（迁移方案 §5） |
| 原图 `images/<id>.png` | 条目删除且无引用 | FK CASCADE + `remove_files_unreferenced`；加密文件同链路 |
| 缩略图 `thumbs/<id>.png` | 同上 | 同上 |
| 预览缓存 `thumbs/<id>-preview-640.png` | 条目删除/清空/缓存失效 | **现状不在 `clipboard_assets` 引用集合内**，需补清理覆盖，避免孤儿加密缓存 |
| OCR 缓存 | 条目/分组/清空失效 | 现有代数机制保留 |
| Agent 导出目录 `clipboard-exports/` | 手动清理，可选启动自动清理 | 批次 5a 提供设置页「清理 Agent 导出」：按持久化保留天数（1–365 天，默认 7）删除过期直接子目录，需危险确认；批次 8 新增默认关闭的「启动时自动清理」，显式开启后在启动阶段后台执行并写 `trigger=startup` 审计。批次 9 对导出目录设置 protected DACL（当前用户 + Administrators）。导出条目在历史删除后标注孤立；授权审计已落地 |
| staging 临时文件 | 备份读取/恢复完成后 | 失败路径必须清理；崩溃残留由下次启动扫描 |
| 配置损坏备份 `clipboard_config_corrupt_backup` | 配置修复后按策略保留 | 复核是否回含敏感文本；必要时纳入清理 |

## 6. Agent 导出授权（草案）

现状：`agent_bridge::export_package` 按条目/分组生成本地明文包，含正文、HTML、原图、关联任务描述；能力矩阵区分直接发送/文件导入/粘贴/导出证据等级。批次 7 起导出前必须先预览并经危险确认框确认（120 秒单次 token，绑定目标/任务/内容指纹）；导出未暴露给 Agent API/MCP，因此不需要能力白名单。

目标与本批落地：

1. **能力登记**：导出未暴露给 Agent API/MCP，当前不存在可被 Agent 直接调用的导出口；若未来接入 Agent 工具，必须新增 `clipboard.export` 能力并在调用前授权。批次 7 只在 UI/命令层增加确认门槛。
2. **逐次或按范围授权**：已实现。`clipboard_export_preview` 返回条目数、图片数、字节、类型与是否含任务上下文，不返回正文；确认后携带一次性 token 导出，取消不写文件。
3. **审计落点**：导出事件记录主体、时间、范围类型、条目数、图片数、目标 Agent；**不记录正文/图片/路径正文**。批次 5b 已实现分类与计数；批次 7 成功事件增加 `confirmed=1`，拒绝事件写 `gate=denied`，可直接区分“经预览确认的导出”和“被门槛拒绝的尝试”。主体与目标 Agent 标识仍待随授权模型补齐。
4. **本地留存提示**：导出包仅在本机；确认框明示明文可被同用户进程读取；设置页提供手动清理入口（批次 5a），并可选开启启动自动清理（批次 8，默认关闭）。
5. **任务上下文带出**：预览只报告是否包含任务上下文，确认框在包含时明确提示；关联任务不存在时导出包只给 warning，不写入任务描述。

## 7. 隐私设置与备份的关系

- `clipboard_enabled`、`clipboard_paused`、`clipboard_encrypt_history` 与导出清理两项继续属于 `LOCAL_PRIVACY_SETTINGS`：备份可存，恢复不写回本机，防止旧备份在用户不知情时重启采集、改变加密选择、开启自动清理或改短导出保留期。
- 图片授权、排除名单、保留期是否随备份迁移：实施评审定；建议采集偏好随备份迁移，但「是否当前开启采集」始终以本机为准。
- 加密备份包的恢复不自动开启采集；恢复后采集状态保持本机当前选择。

## 8. 未决项

1. 首次授权的触发时机（首启 vs 首次打开剪贴板抽屉）与旧库升级用户的补确认策略。
   **2026-11-28 已定**：首启即写 pending，入口为工作区横幅/页头按钮/设置页/胶囊；
   升级用户一次性 `pending_upgrade` 确认，确认前不采集。
2. 导出目录保留期与自动清理默认值：**已定（批次 8）** 保留天数默认 7、范围 1–365；自动清理默认关闭，用户显式开启。
3. 密文形态下搜索的可见范围（见 ADR §13 未决项）：**已定（批次 6）** 不建明文索引，解密后过滤，最多 5000 条。
4. 排除名单是否支持窗口标题/来源类型规则（本期建议不扩展，保持 exe 名匹配）。

## 9. 落地实现（2026-11-28）

### 9.1 状态与持久化

- 键 `application_settings["clipboard_consent"]`，`version=1`；
- `state`：`pending_new` / `pending_upgrade` / `granted` / `declined` / `revoked`；
- `scopes`：`text` / `images` / `html` / `files` 四个布尔；
- `source`：`fresh_default` / `existing` / `legacy_upgrade_paused` / `missing` / `user`；
- `prior`：升级前 `enabled/paused/scopes`，只用于预填/恢复，不含内容。

解析 fail-closed：缺失、坏 JSON、未知 version、`version>1`、`granted` 但 `text=false`
一律不可采集；非 `granted` 记录的 `scopes` 被清空。

### 9.2 后端执行点

| 位置 | 行为 |
|---|---|
| `db::Settings::load_clipboard` | 与普通设置一起解析 consent，损坏 → `ClipboardConfigErrorKind::Consent` |
| `ClipboardConfig::capture_allowed` | `无错 && granted && enabled && !paused` |
| `ClipboardConfig::kind_allowed` | 按内容种类二次判定（image/files/html 各自映射） |
| `platform::CaptureSink::process` | `capture_allowed` + `kind_allowed` 双前置后才读取正文 |
| `clipboard_probe` | 未授权直接返回 `unauthorized:true`，不读剪贴板 |
| `update_settings` | 未授权时拒绝把图片/文件/HTML 置 true；越权写开关不可绕过授权 |
| `apply_config` | 未授权只回收采集线程，不打断粘贴 |
| `repair_clipboard_tx` | 遇 `Consent` 错误只返回 Ok，不写设置（修复 ≠ 同意） |

### 9.3 决策命令

`clipboard_consent_decide(action, scopes?, enable?)`，单事务写 consent +
采集范围三开关 + 启停，提交后 `apply_config` / 审计 / 事件 / 返回最新状态。

- `grant`：`text` 必选且至少一项；`pending_upgrade` 沿用 `prior.enabled/paused`；
- `decline` / `revoke`：关闭采集，**不删历史**；
- `defer`：保留 pending，只关采集开关。

### 9.4 旧库兼容

- `db::seed()` 每次打开库幂等补写：fresh → `pending_new`；其他 → `pending_upgrade`；
  **不覆盖已存在记录**（含损坏记录），不改开关、不删历史；
- 旧库（< v7 基线）仍按 `legacy_upgrade_paused`（enabled=true, paused=true）写入，
  由确认界面预填 `prior` 后恢复；
- 未确认前 `capture_allowed=false`，不会产生新记录。

### 9.5 前端可见性

- `ClipboardStatus` 新增 `unauthorized` / `captureState` / `consent`；
- `deriveMonitorStatus` 优先级：未授权 > 配置异常 > 未知 > 停用 > 暂停 > 监听中；
- 未授权不显示为「已暂停」；历史浏览、手动复制/粘贴、清空历史不受影响；
- 授权横幅、页头 ShieldAlert 按钮、设置页授权区、胶囊提示四个入口一致。

### 9.6 测试与证据

- `consent.rs` 7 项单测：非法状态/版本、granted 缺 text、非 granted 清空范围、
  种类映射、fresh 最小范围、legacy prior 保真、JSON 往返与 camelCase 契约；
- `db/mod.rs` 5 项：fresh 未授权、consent 是后端闸门、损坏 fail-closed 且 repair 不授权、
  legacy pending_upgrade 不改偏好、跨重启保持；
- 前端 12 项：状态派生 + 对话框范围预填/拒绝/暂不开启；
- 未执行：真实 Windows 重启/监听/粘贴；Rust 全量编译被共享工作树阻塞（见 07-test-matrix）。
