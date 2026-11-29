# 智能剪贴板专项治理验收报告（2026-11-28）

> 状态：**CONDITIONAL PASS（有条件通过）** · 范围：首次隐私授权（P1）、静态加密与恢复材料（P1）、640 预览缓存（P2）、文档体系（P2）
> 结论依据：真实源码 + 本机可执行测试；真机交互项未执行，逐项标注「未执行」，不计入通过。
> 本报告是 `docs/clipboard/README.md` 索引下的验收记录，不替代需求、架构、数据模型等规范文档。

## 0. 结论摘要

| 项目 | 结果 | 说明 |
|---|---|---|
| P1 首次隐私授权 | 已实现，自动化验证通过 | 版本化 consent 五态；全新安装默认不采集；后端强制校验；旧库升级暂停待确认；拒绝/暂停/撤回可用 |
| P1 静态加密与恢复材料 | 已实现，自动化验证通过 | 沿用 CEK/DPAPI/BEK；首次开启前置自检；取消“缺密钥回退明文”；恢复材料只展示不落盘 |
| P2 预览缓存 | 已修复，自动化验证通过 | 加密开启禁止明文缓存；单条/分组/保留期/清空立即清理；孤儿扫描不再误删有效预览 |
| P2 文档体系 | 已建立 | `docs/clipboard/README.md` 为唯一入口；规范与历史验收分层；过时描述已修正 |
| Rust 剪贴板单测 | **通过** | `318 passed / 0 failed / 1 ignored`（2026-11-28 20:46，日志 `cargo-test-clipboard-20261128-204300.log`） |
| 前端剪贴板测试 | 通过 | 22 个文件 / 342 用例 |
| 前端全量回归 | 28 例失败（均非剪贴板） | 504 文件 / 7014 用例：6986 passed、28 failed；失败集中在文件工作区、导航可见性、帮助中心、样式与 PowerShell 脚本等他人在途模块，剪贴板/设置相关文件全部通过 |
| `npm run typecheck` | **通过** | 退出码 0（此前他人在途 `FileList.tsx` 已由其修复；本轮复跑无错误） |
| 真实 Windows 真机验收 | **未执行** | 双用户 DPAPI、真实监听/图片采集/粘贴、跨环境恢复、真机 UI 走查均缺证据 |
| Git 提交 | **未提交** | 共享工作树混有他人改动，按文件 `git add` 无法安全排除他人 hunk；未做破坏性操作 |

**判定**：核心代码与可自动化的安全/生命周期行为已达到交付标准，前端、类型检查与剪贴板 Rust 测试均通过；但真机项与全量回归未闭环，因此为 **CONDITIONAL PASS**，不是 PASS。

**独立审查说明**：本轮未派发子 Agent，代码、测试与文档均由主 Agent 实现并逐项复核；5 例测试失败是主 Agent 复查后定位并修正（其中 `KIND_HTML` 为实现缺陷），不存在直接接受子 Agent 自我验收的情况。真机项无证据，未以单测替代。

## 1. 原始工程调查

### 1.1 调查方法与 Git 边界

- 工作树 `D:\Develop\task_dock`，检查 `git status --short` 与暂存区；存在 file_workspace、novel、数据备份等模块的大量未提交改动。
- 本轮只读他人文件，只改本任务路径；未执行 `git reset`、`git clean`、`checkout` 覆盖、`stash`、分支切换或格式化。
- 代码事实以实际文件为准；历史验收报告只追加状态标注，不删改原文结论。

### 1.2 治理前的真实缺口

| 编号 | 事实（治理前） | 风险 |
|---|---|---|
| G1 | `Settings::load_clipboard()` 对全新库种子为 `enabled=true, paused=false` | 安装即采集，用户没有同意动作 |
| G2 | 无版本化 consent 状态，只有 `enabled/paused` 与 `origin` | 无法区分“未授权”“拒绝”“暂停”“关闭” |
| G3 | `clipboard_probe` 不检查授权直接读系统剪贴板 | 授权前仍可读取正文，前端不是唯一边界但后端存在旁路 |
| G4 | `preview_data_url` 加密失败回退 `png.clone()` 写明文 | 加密开启后预览缓存可能明文落盘 |
| G5 | `delete_items`/`delete_group` 只删 assets 与 transient | `thumbs/<id>-preview-640.png` 残留到 5 分钟孤儿扫描 |
| G6 | `purge_orphan_files` 以 `clipboard_assets` 引用判断存活 | 640 预览不登记 assets，扫描会把有效预览全部当垃圾删除 |
| G7 | 备份恢复会导入 `clipboard_consent` 等本机隐私设置 | 换机恢复可能把他人授权状态带回，绕过首次确认 |
| G8 | 首次开启加密无密钥能力前置检查、无恢复材料状态 | 可能生成无法解封的历史，或用户不知道数据不可迁移 |
| G9 | 01/02 文档称“工作现场未接入 UI”“仅一个抽屉入口”“不做图片 OCR” | 与 2026-11-17 后的真实 UI、手动 OCR 不符 |

### 1.3 保留的既有架构

`ClipboardRuntime`、`platform` 监听适配、`engine` 分组引擎、数据库迁移机制、统一 `useClipboardStore`、`ClipboardWorkspace` 复用、`PasteManager` 状态机、Agent 导出确认与审计均保留；未新增云同步、自动 OCR 或 Agent 自动发送。

## 2. 修改前后架构对比

| 维度 | 修改前 | 修改后 |
|---|---|---|
| 采集准入 | `enabled && !paused` | `consent=Granted && enabled && !paused`，按 kind 再过 scopes；任一配置错误 fail-closed |
| 授权状态 | 无 | `clipboard_consent` 版本化记录，五态 + scopes + prior |
| 启动 | `Settings` 有效即 `start()` | config error 仅诊断启动；未授权不启动；paused 不启动；允许才启动 |
| 旧库升级 | 沿用 enabled 直接采集 | 首次 open 补写 `PendingUpgrade`，预填原偏好，停止新采集，等一次确认 |
| 探测 | 直接读剪贴板 | 未授权/范围外直接返回不可用，不触碰正文 |
| 加密前置 | 开关即写 | 首次开启必须 `self_check` + 恢复材料已生成或已确认风险 |
| 加密失败 | 可回退明文缓存 | 必须加密时失败只返回内存预览，不落盘；字段/资产读取 fail-closed |
| 删除 | 只删登记资产 | 条目/分组/保留期/清空立即删原图、缩略图、640 预览与 transient，并计数 |
| 孤儿扫描 | 所有未登记 640 预览均删 | 条目仍存在时保留其预览，仅清真正孤儿 |
| 备份恢复 | 恢复 consent/恢复标记 | 列为本机隐私设置，不随备份导入 |

## 3. 隐私授权实现说明

### 3.1 状态机

`PendingNew`（全新安装）→ `Granted` / `Declined`；`PendingUpgrade`（旧库首次打开）→ `Granted` / `Declined`；
`Granted` → `Revoked`（撤回）→ `PendingUpgrade`（重新确认）；`Declined` 可再次发起确认。

- 键：`clipboard_consent`；版本：`CONSENT_VERSION=1`；未知状态、坏 JSON、版本不等于 1 一律按未授权处理。
- scopes：`text/images/html/files` 四类；`Granted` 必须包含 `text`；非 `Granted` 不保留旧 scopes。
- `prior`：记录升级前的 `enabled/paused/scopes`，用户确认后恢复原偏好，不静默改变既有设置。

### 3.2 后端执行点

1. `db::ClipboardConfig::capture_allowed()`：无配置错误 + `Granted` + `enabled` + `!paused`。
2. `kind_allowed(kind)`：image→images、files→files、html/rich_text→html、其他→text；HTML 不再因允许文本而顺带放行。
3. `platform` 读取剪贴板前双前置检查；`clipboard_probe` 同样先查授权，未授权不读正文。
4. `lib.rs` 启动：配置错误→仅诊断启动；未授权→不启动并记录 info；paused→不启动；允许→start。
5. `clipboard_consent_decide`：grant/decline/revoke/defer；单事务写 consent + 三范围设置 + 启停；提交后 `apply_config`、审计、emit。拒绝与撤回只关采集，不删历史。
6. `settings` 写入前置：未授权或超出 scopes 把 images/files/html 置 true 直接拒绝；首次 `encrypt=true` 需自检 + 恢复材料状态。

### 3.3 旧库兼容

- 迁移号 `<7` 判定为 legacy：种子 `enabled=true, paused=true`，origin=`legacy_upgrade_paused`，并补 `PendingUpgrade`。
- 打开数据库时幂等补写 pending；已有或损坏记录绝不覆盖；损坏记录以 Consent 错误 fail-closed。
- 用户确认前不采集、不删历史；确认后按 `prior` 恢复原启停与范围；取消确认则保持暂停。

### 3.4 前端

- `ClipboardWorkspace.status.ts`：未授权优先级最高；`consent` 配置错误归位未授权；监听状态新增 `unauthorized`。
- `ClipboardConsentDialog`：首次/升级两种文案；四类范围说明；升级预填 `prior.scopes`；支持“暂不开启”“拒绝”“同意”。
- 设置页：授权状态、调整范围、撤回、四个采集开关；未授权/超范围打开对话框；加密区展示信封与恢复材料状态。
- 未授权不使用“暂停”或“监听中”文案；抽屉与胶囊同步该状态。

### 3.5 覆盖的测试

`clipboard::consent::tests` 7 例：全新安装 pending+最小范围、granted JSON 往返、granted 必须含 text、非 granted 清空 scopes、未知状态/版本拒绝、旧库 prior、kind 映射。
前端 `ClipboardWorkspace.status.test.ts` 9 例与 `ClipboardConsentDialog.test.ts` 3 例。

## 4. 加密与恢复流程说明

### 4.1 两套密钥，职责分离

| 密钥 | 用途 | 保护方式 |
|---|---|---|
| CEK | 本机历史字段、资产、派生缓存 | DPAPI 当前 Windows 用户信封 `dpapi-user` |
| BEK | 加密备份的可迁移恢复 | 恢复码口令槽 + DPAPI 本机槽（双槽同一 BEK） |

不引入第二套本机密钥系统；`secure.rs` 仍是唯一信封入口。

### 4.2 首次开启加密

1. 设置页说明保护范围、DPAPI 与当前 Windows 用户绑定、换机/重装不可直接解密。
2. 调用 `clipboard_crypto_self_check`：确保信封存在 → 解封装 → 字段往返 `TDCLIP-SELFCHECK-1f6b`；失败则不写 `encrypt=true`。
3. 必须已生成恢复材料（`clipboard_backup_recovery_issued_at`）或已确认“不生成、数据不可恢复”风险（`clipboard_crypto_recovery_risk_ack_at`）。
4. 加密开关写入成功后，后续写入必须加密；任何“缺 CEK/加密失败”都返回错误，绝不降级明文。

### 4.3 恢复材料

- 加密备份创建成功且本次生成了恢复码时，只记录“已生成”时间戳；恢复码只在响应中展示一次，不写日志、不落库、不上传。
- 状态接口 `clipboard_crypto_status` 返回信封是否存在/可用、版本、创建时间、恢复材料时间、风险确认时间、保护范围。
- 用户拒绝生成时必须显式确认风险；未确认则不能首次开启加密。

### 4.4 历史迁移

- `secure_migration` 迁移前创建可核对备份到 `<data_dir>/clipboard-migrate/backup-<UTC stamp>/`（含 `task-dock.db` 与图片副本）。
- 明文备份位于本机、仅 ACL 保护、**不自动删除**；设置页明确展示位置、保护方式与保留策略。
- 迁移校验条目、资产、关联计数；支持断点续跑；字段与资产做加解密往返校验；校验失败不切换加密状态，保留回滚。
- 备份恢复与历史迁移是两条路径：备份恢复使用 BEK；本机历史迁移使用 CEK/DPAPI。

## 5. 640 预览缓存修复说明

### 5.1 加密失败不再降级

`preview_data_url(db, root, id, require_encryption)`：

- 加密关闭：允许明文缓存，保持旧行为。
- 加密开启：缓存必须是密文；发现旧明文缓存直接删除重建。
- 缺 CEK 或加密失败：**不写磁盘缓存**，只返回本次内存预览，并返回诊断码 `CLIPBOARD_PREVIEW_CACHE_PLAINTEXT_BLOCKED`。
- 读取解密失败 fail-closed，不把密文当 PNG 返回。

### 5.2 删除即清理

| 入口 | 行为 |
|---|---|
| 单条删除 | 删条目后立即删 `<id>-preview-640.png`，`DeleteReport.cache_removed/cache_failed` 计数 |
| 分组连带删除 | 只对真正被删除的候选条目清缓存；仍被其他分组/任务/现场/收藏引用的条目保留 |
| 保留期/条数清理 | 被清理条目同步删预览与 transient |
| 清空历史 | 条目、分组、原图、缩略图、640 预览、transient 一并处理；保留应用设置与任务/现场本体 |
| 失败重试 | 删除文件失败计入 `cache_failed` 并保留孤儿，下一次清理/孤儿扫描可重试 |

### 5.3 孤儿扫描纠偏

新增 `live_items` 集合：条目仍存在时跳过其 640 预览，避免“预览不登记 assets 就被当垃圾”。孤儿扫描仅作兜底，正常删除不再依赖 5 分钟定时任务。

### 5.4 测试

`deleting_an_item_removes_its_preview_cache_immediately`、`deleting_a_group_clears_only_its_deleted_previews`、
`clear_history_removes_images_thumbs_previews_and_transient`、`orphan_scan_keeps_preview_cache_of_live_items`、
`preview_cache_is_encrypted_and_reused`、`preview_cache_never_falls_back_to_plaintext_when_encryption_required`、
`stale_plaintext_preview_cache_is_dropped_once_encryption_is_required`。

## 6. 数据库迁移与兼容说明

- **schema 无新增迁移**：consent 存于 `application_settings`，不新增表/列；`clipboard_item_project_links` 等既有迁移未改。
- 新增设置键：`clipboard_consent`、`clipboard_backup_recovery_issued_at`、`clipboard_crypto_recovery_risk_ack_at`；均登记 `ALLOWED_KEYS`。
- 备份 manifest 版本不变；新增键列入 `LOCAL_PRIVACY_SETTINGS`，恢复时跳过。
- 新库 `clipboard_encrypt_history=false`：默认不加密，首次开启必须过自检与恢复材料门槛；旧库保留原值。
- 旧库首次打开只补 pending 授权与暂停，不改历史数据、不删除任何条目。
- 回滚：迁移备份保留；加密状态校验失败不切换；授权记录可撤回重新确认。

## 7. 完整文件变更清单

### 7.1 后端（Rust）

| 文件 | 变更 |
|---|---|
| `src-tauri/src/clipboard/consent.rs`（新） | 版本化 consent 五态、scopes、prior、解析/落库/描述、单测 |
| `src-tauri/src/clipboard/mod.rs` | `pub mod consent`；`apply_config` 四维；`DeleteReport` 增缓存计数 |
| `src-tauri/src/clipboard/platform.rs` | 读取前授权 + 范围双前置 |
| `src-tauri/src/clipboard/secure.rs` | 删除 `maybe_encrypt_blob`；`require_encrypted_blob`；恢复材料时间戳；自检与状态 |
| `src-tauri/src/clipboard/store.rs` | 预览加密策略、缓存路径/删除、四个删除入口清理、孤儿扫描 live 保护、测试 |
| `src-tauri/src/db/mod.rs` | `Consent` 错误类；`ClipboardConfig.consent`；`capture_allowed/kind_allowed`；新库/旧库种子；pending 补写；测试 |
| `src-tauri/src/commands/clipboard.rs` | 授权决策命令、状态/探测、加密状态/自检/风险确认、预览加密参数 |
| `src-tauri/src/commands/settings.rs` | 授权与首次加密写入前置校验 |
| `src-tauri/src/commands/backup.rs` | `LOCAL_PRIVACY_SETTINGS` 排除本机隐私键；备份成功后记录恢复材料时间；测试 |
| `src-tauri/src/lib.rs` | 注册 4 个命令；启动按授权/paused 分支 |
| `src-tauri/src/mobile_sync/audit_events.rs` | `EVENT_CLIPBOARD_CONSENT_UPDATED` |

### 7.2 前端（React/TS）

| 文件 | 变更 |
|---|---|
| `src/lib/contracts/models.ts` | 授权/加密状态/删除报告类型 |
| `src/lib/bridge.ts` | 授权决策、加密状态、自检、风险确认 |
| `src/components/clipboard/ClipboardWorkspace.status.ts` | unauthorized/consent 文案与优先级 |
| `src/components/clipboard/ClipboardConsentDialog.tsx`（新） | 首次/升级授权对话框 |
| `src/components/clipboard/ClipboardConsentDialog.test.ts`（新） | 3 例 |
| `src/components/clipboard/ClipboardWorkspace.status.test.ts`（新） | 9 例 |
| `ClipboardWorkspace.Header/Layout/Workspace.tsx` | 未授权横幅、ShieldAlert 入口、挂载对话框 |
| `src/components/clipboard/clipboard-page.css` | 授权横幅样式 |
| `src/components/settings/pages/ClipboardSettingsPage.tsx` | 授权区、采集开关、加密区、自检、风险确认、撤回 |
| `src/components/settings/SettingsPanel.test.tsx` | 补齐 `clipboardCryptoStatus` 等新 bridge mock，避免全量回归误报 |
| `src/components/capsule/ClipboardLite.test.tsx` | 补齐 `clipboardSources` mock，恢复 A4 粘贴意图用例 |
| `src/locales/zh-CN/index.ts`、`en-US/index.ts` | consent/crypto 文案 |

### 7.3 文档

`docs/clipboard/README.md`（新，唯一入口）、01、02、03、07、08、09、10、14、
`security-governance/README.md`、04、06、07、08、`docs/adr/0012-clipboard-static-encryption.md`、`docs/README.md`、本报告。

> 未提交 Git：`lib.rs`、`bridge.ts`、`locales/*`、`docs/README.md` 等文件混有他人 hunk，整文件 `git add` 会带入他人改动；本轮选择不提交并如实报告。

## 8. 测试命令与实际结果

### 8.1 前端

| 命令 | 结果 |
|---|---|
| `npx vitest run src/components/clipboard/ClipboardWorkspace.status.test.ts src/components/clipboard/ClipboardConsentDialog.test.ts` | 2 文件 / 12 用例通过 |
| `npx vitest run src/components/clipboard` | 22 文件 / 342 用例通过 |
| `npm run typecheck` | **退出码 0**（2026-11-28 复跑；此前失败的他人在途 `FileList.tsx` 已修复） |
| `npm run docs:check` | 退出码 0；429 个 Markdown、1191 个本地链接、当前断链 0；34 条历史归档告警不阻断 |
| `npx vitest run`（全量） | 504 文件 / 7014 用例：6986 passed、28 failed；14 个失败文件均非剪贴板（files 工作区、导航契约/显隐、帮助中心、样式 Token、PowerShell 脚本、WorkbenchShell），见 `vitest-full-20261128-205652.log` |

### 8.2 Rust

| 命令 | 结果 |
|---|---|
| `npm run cargo -- check --lib` | 退出码 0（2026-11-28 20:02，54 warnings，0 error） |
| `npm run cargo -- test --lib clipboard::` | **通过**：318 passed / 0 failed / 1 ignored，耗时 158.90s；日志 `tmp/acceptance/clipboard-consent/cargo-test-clipboard-20261128-204300.log` |

### 8.3 测试自身暴露的问题与修复（独立复核记录）

1. 首轮编译错误 E0277（测试 `r.get(0)` 类型推断），修正测试辅助。
2. 部分移动 `config.consent`（E0382），改 clone。
3. consent 3 例失败：测试 JSON 缺 scopes 字段（严格解析按损坏拒绝）→ 补全四字段；`KIND_HTML` 在 text-only 下被 `html||text` 放行 → 改为仅 `html` 放行（这是实现缺陷，不是测试放水）。
4. store 2 例失败：清空历史用例耦合旧默认 `enabled=true`，改为断言稳定设置 `auto_group=false`；分组删除用例受自动分组额外引用影响，显式关闭自动分组后再验证共享保留。
5. 上述修改后重跑，最终 **318 passed / 0 failed / 1 ignored**（`agent_bridge::measure_targets_cost` 为既有 ignored），退出码 0；316 passed / 2 failed 的旧结果不计通过。

> 未执行的 Rust 项：全量 `cargo test`、ignored 测试、真实 DPAPI 双用户隔离、真实监听/采集/粘贴。不得把 `cargo check` 当测试通过。

## 9. Windows 真机验收记录

| 项目 | 状态 | 证据/原因 |
|---|---|---|
| DPAPI 实际加解密往返 | 部分（单测层） | `clipboard::secure::tests` 在本机 Windows 执行并通过；未做双用户隔离 |
| 不同 Windows 用户隔离 | **未执行** | 需第二用户会话与独立数据目录 |
| DACL 实际访问控制 | 部分（单测层） | `acl::imp::tests` 在本机执行，验证 protected current user + admin 递归；未做多用户拒绝访问实测 |
| 真实剪贴板监听 | **未执行** | 未启动 `tauri dev` 做原生窗口走查 |
| 真实图片采集 | **未执行** | 同上；仅有存储层单测 |
| 真实粘贴 | **未执行** | `PasteManager` 单测覆盖状态机，非原生焦点/按键验收 |
| 关闭/暂停监听 | **未执行（真机）** | 后端分支与状态文案有单测/前端测试 |
| 加密历史重启读取 | 部分（单测层） | `encrypted_history_reads_back_after_restart_with_empty_cache` 通过；未在真实安装数据上重启验证 |
| 加密备份跨环境恢复 | **未执行** | 需两个数据目录/安装实例 |
| `tauri dev` UI 走查（明暗/DPI/960/1200/1440/1920） | **未执行** | 共享工作树有其他 Agent 在途改动，未启动实例 |
| 真机目标窗口只读预检 | **ENVIRONMENT BLOCKED** | 2026-11-28 21:03 执行 `cargo test --test real_clipboard ...` 在链接阶段失败：`failed to remove target\debug\task-dock.exe`（os error 5）。本机有两个运行中的 `task-dock.exe`（PID 93420 `target-dev-prio`、PID 101952 `target`）锁定产物；按纪律不终止他人进程，保留日志 `real-targets-20261128-205741.log` |
| 真实剪贴板写入/恢复/图片 Alpha | **未执行** | `tests/real_clipboard.rs` 会临时占用全局剪贴板；需要能确认原内容可无损恢复的隔离环境。本轮未获明确授权覆盖用户剪贴板，且二进制被运行实例锁定，不执行 |

真机项统一记为 **未执行 / ENVIRONMENT BLOCKED（未启动隔离实例）**，不标通过、不据此断言代码缺陷。

## 10. 文档体系治理结果

- 新建 `docs/clipboard/README.md`：产品定位、功能状态、架构、5 条调用链、数据模型、安全隐私、项目/任务/现场关联、三入口 UI、73 个 IPC 命令分组、测试体系、已知问题、索引、版本记录。
- 统一状态定义：**现行**（与代码/测试一致）、**历史**（验收记录，保留原文）、**设计草案**（未落地）。
- 修正过时描述：三入口（页面/抽屉/胶囊）、工作现场 UI 已接入、项目关联已实现、手动 OCR 已实现/自动 OCR 未接入。
- `09` 保留历史 CONDITIONAL PASS；`10`/`14` 标为历史记录；安全专项批次统一到批次 12（2026-11-28）。
- `docs/README.md` 剪贴板入口改指 `docs/clipboard/README.md`。

## 11. 遗留问题与风险

| 级别 | 问题 | 影响 | 建议 |
|---|---|---|---|
| P1 | 真机验收缺失 | 无法证明 Win32 监听/粘贴/DPAPI 多用户/跨机恢复 | 在独立 Worktree + 隔离数据目录启动 dev 实例，按 `ACCEPTANCE_ROUTING` 补证；本轮真机 test 二进制被运行中的 `task-dock.exe` 锁定（os error 5），未终止他人进程 |
| P2 | 全量前端回归 28 例失败 | 均在其他在途模块，非剪贴板；但无法宣称全仓绿 | 由对应模块修复后复跑；剪贴板 22 文件/342 例与 `typecheck` 已独立通过 |
| P1 | 尚未提交 Git/集成台账 | 交付不可追溯，快照不含本轮代码 | 待共享工作树收敛后按精确路径拆分提交，再 `task add/verify/ready` |
| P2 | 恢复码依赖用户抄写 | 丢失后加密备份不可恢复 | 后续可评估多恢复码/口令派生，但不得引入第二套本机密钥 |
| P2 | 明文迁移备份不自动删除 | 长期留存扩大暴露面 | 设置页已明示；后续提供“确认后删除”入口，需保留回滚窗口 |
| P3 | 自动 OCR 未接入 | 与手动 OCR 能力不一致 | 明确列为未实现，不承诺 |
| P3 | 缓存删除失败仅计数 | 极端 IO 失败可能留孤儿 | 孤儿扫描兜底 + `cache_failed` 可诊断，后续可加重试入口 |

## 12. 最终结论

**CONDITIONAL PASS**

- 通过部分：授权状态机与后端强制边界、旧库暂停待确认、加密自检与恢复材料门槛、取消明文降级、四类删除路径缓存清理、孤儿扫描纠偏、文档唯一入口与过时描述修正；前端 342 项与后端剪贴板 318 项（1 ignored）复现通过。
- 条件：必须在独立环境补齐 §9 真机项；全仓回归需待其他模块在途改动收敛后复跑，并按精确路径提交后才可升级为 PASS。
- 不通过项不得被本报告掩盖：真机交互、双用户隔离、跨环境恢复均无证据。
