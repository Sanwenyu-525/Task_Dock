# AI UI 方案工作台 Phase 1 技术方案
日期：2026-12-12。基线 HEAD `6a8dc6c` 加在途工作树。本文上半部是本轮工作树调查，下半部保留原实施前方案。正式业务页面与组件扫描系统本阶段不动。

## 2026-12-12 19:48｜Phase 1A 质量收尾记录（UTC+08:00）

**记录口径：仅确认下列工作树源码，不代表通过测试、Windows 桌面验收或 Git 交付。** 调查时分支为 main，HEAD 为 6761185；本轮文档和设计侧库代码尚有未跟踪文件，且工作树有并行修改。以下是本轮记录；之后的「实施前设计」和此前独立数据目录取得的演示、脚本及截图均是历史背景，不可作为 V3 本轮证据。

### 实际落点与数据边界

- 仍使用受控应用数据目录下的 ui-design-v1/index.sqlite3 与 UUID 图片文件，不增加第二个侧库，不把图片内容写进 SQLite。PNG/JPEG/WebP 使用同一实际格式与解码校验；文件名只是描述，不用于确定磁盘路径。
- V3 扩展同一侧库的 staging、版本回执及引用索引。新库在同一 Immediate 事务内建立 V1/V2/V3；已存 V1、V2 写入时逐级升级并更新 user_version，读旧库不迁移；未知版本拒绝。保留已有 specimens 与版本关联，不在迁移中删除历史。外键与事务写在实现中，迁移回滚及多进程竞争的运行结果仍待本轮独立记录。
- 本地桌面 IPC 仅接收 main/workspace 窗口；项目 ID 从可信主库检查，归档项目授予读取但拒绝写入，不存在则拒绝；null 是全局作用域，不能降级到项目或其他作用域。图片关联和版本读取再次按侧库作用域校验。主库与侧库不是跨库原子事务，不把它当作同库提交。

### 预览暂存、重放和清理

1. 正式方案图片：先创建或打开同作用域且可写的设计会话。ui_design_stage_preview({projectId, sessionId, uploadId, input}) 用客户端 UUID 识别一次图片上传，校验已解码内容并将托管文件、specimen 与 staged 记录发布。相同上传 ID、会话和数据摘要重放返回同一图片；仍 staged 时从重放时起续 24 小时。ID 或摘要与历史请求不一致则 Conflict，已进入清理不能重领。
2. 版本提交：ui_design_proposal_write({projectId, action, requestId}) 的 requestId 用于 CreateScheme / AppendVersion。对尚暂存图片必须携带该 ID，图片须属于同会话且未过期。领用、置 live、版本/引用和对应回执共用侧库写事务；expectedRevision 防止新写覆盖旧状态。成功但丢回执可用原 requestId 和原 action 重放，返回同一 committedVersionId 与 replayed=true；回执中的会话明细可为重放时的当前快照，不承诺旧字节级响应。相同 ID 携带不同内容返回 Conflict；重放仍受项目与会话作用域约束。
3. 仅领取到期且无任何版本引用的 staged 项，将其先在数据库标为 cleanup_pending，再尝试删除受控文件。该状态不可领用，文件无法删除则延后重试；删除完成后重新检查引用，在事务内记 cleaned、删除孤立 specimen。已不存在的文件视为幂等删除；若删文件后数据库提交失败，下次仍可完成收尾。每批有界，正常维护轮询并可由成功请求触发；24 小时及重试时长是资格边界，不是删除时间承诺。独立的托管目录孤儿扫描只处理有宽限期且无 specimen 所有者的受控 UUID 文件，不能代替上述预览生命周期。
4. 不批扫 legacy/live，也不删除任何仍有 design_previews 引用的图；同作用域已提交图片或历史图仍可被多个版本引用。历史图片列表只展示旧资产、可预览和在版本编辑器中选择，不因本轮变成新上传队列。会话删除仍是 tombstone：先生成约 120 秒的确认令牌，再按 scope、revision 和令牌更新；保留版本图与文件，不提供回收站恢复或跨会话图的物理清理。后续若引入清理，应按真实引用独立评审，不在本轮执行。

### 入口与验收边界

- 界面源码已将新图入口收敛到 DesignProposalWorkbench，既有 DesignImportView 仅用于浏览和预览；版本编辑复用同作用域历史列表选旧图。源码复核确认，旧独立 `ui_design_import` 的 Rust handler、Tauri 命令注册和 TypeScript 写入适配均已移除。只在 Rust 测试夹具中保留创建旧记录的方法，不是生产写入口。旧图仍可列表、预览，并通过版本编辑器在同作用域关联。旧命令拒绝和手动导入全链路的运行验证另行记录。
- 正式 UI 交互、失败重试、项目切换与归档限制的组合验收待记录。内置 A/B/C、mock 和旧隔离演示不可替代本轮真实导入与重启读回。
- **前端 / typecheck / Rust：** 本段不预填命令结果或退出码；只在本轮实际完成并核对日志后补录。**Windows Tauri：** 待在新的隔离资料目录用三张不同真实 UI 图确认对比、B 的 V1/V2 精确选定与重启读回、项目切换和归档保护；本段无本轮桌面截图或原生通过结论。**Git：** 本段不表示已跟踪、提交或发布；由独立验收核对清单与提交。
- 剩余风险：Windows 独占文件、进程中断和迁移失败的本轮验证待记录；长期保留的 live/legacy/tombstone 图片占用仍依赖现有容量上限，不做隐式回收。范围只到 Phase 1A 收尾，不启动 Phase 1B、AI Provider、远端生成或组件编辑器。

## 实施前设计（历史；不构成本轮开放范围或验收证据）

之前列出的远端生成、导出、Provider 等均是方案草稿，不是本轮已实现能力，也不是启动下一阶段的授权。

## 现状与取舍
- `ComponentLibraryPanel` 已有同级「方案预览」Tab，也已经按 projectId 隔离挂载。现 `ProposalPreviewPanel` 的 A/B/C 只用固定 JSX 演示，`proposalPreviewStorage` 只在 localStorage 保存示例的选项。可保留为明示「内置示例」的教学入口，不迁移进真实历史。
- `DesignImportView` 存在但没有生产挂载；`designImportApi` 是接口和校验，不是 invoke 传输。已有测试注入替身，不证明真实保存或导入。
- 未跟踪的 `ui_design.rs` 具备格式/真实解码/上限/托管与孤儿清理初步代码，未见模块及 Tauri 注册，不能宣称命令可用。当前侧库 `ui-design-v1/index.sqlite3` 的 `specimens` 以 scope 查询，存文件名非 BLOB；已有内联测试，注册后必须实跑。不能把前端传入的 scope 当授权。
- `collab/ai.rs::image_provider()` 明确返回 None；现有 collab 记录状态不等于远程生成。未确认任何已配置并可用的真实图像 Provider。本阶段先交付真实手动导入、比较、版本、保存及读回。AI 状态清楚显示「未接入」，不返回伪成功，不替用户联系服务或上传数据。

## 模块与持久化
- Tauri handlers：校验长度、枚举、数量和 ID；用当前应用 Actor 与项目域校验权限，通过已授权后的请求调用 `DesignProposalService`；不接收任意文件路径、任意身份、任意导出路径，标准错误码。
- `DesignProposalService`：集中控制会话、版本、选择、任务与应用写入事务。职责不混到 collab 任务模块；可复用现有 Actor 解析、项目读取边界和托管图片校验。生成的 HTML/远程脚本不进入预览，React 只渲染结构化文本与已检验 raster。
- 数据选用专用侧库，在 `ui_design.rs` 实际接入时纳入明确 `PRAGMA user_version` 原子迁移；新建库与现存 `specimens` 升级都要测试。现有可读手动导入只按明确来源导入成 manual，不因迁移被删改。主库项目权限、归档或删除仍从主库读；备份/恢复需同时包含侧库和托管目录，期间冻结新写入；跨库不承诺原子，提交点重新核对，读和导出每次强制 scope gate，过期项目记录保留待有界清理，不公开其数据。
- `design_sessions(id, scope_kind, project_id?, name, requirement, use_case, constraints, visual_direction, status, selected_version_id?, revision, created_at, updated_at, archived_at?)`。全局与项目两条严格分支，禁止 null/空串降级。现有 collaborator 规划权限接收的是 planning_projects.id，不得把 workspace project ID 混入该边界。
- `design_schemes(id, session_id, lineage_id, parent_version_id?, version, name, description, layout_description, visual_features, interaction_description, applicability, design_spec_json, origin, status, created_at)`。版本行不可改写；同一 lineage 的版本号唯一。反馈生成新版本，保留父版本。用户选择固定到版本 ID，不自动跳到最新。
- `design_previews(id, scheme_version_id, storage_key, mime, width, height, bytes, sha256, generation_status, created_at)`，可选 reference asset 表和关联。- `design_jobs(id, session_id, request_id, provider_id, scope, requested_count, status, attempt_id?, consent_payload_hash, remote_job_id?, error_code?, revision, created_at, updated_at)`，每个方案的结果单独记录。相同 scope/request ID/参数的重放返回同一任务；相同 ID 不同摘要返回 CONFLICT。
- 图片存于应用托管目录，不使用用户提供的任意路径。格式白名单 PNG/JPEG/WebP，实际解码、有界图素/字节/文件数量、随机键，核查目录边界；分片或流式传输，UI 按 exact preview ID 读取和缓存，卸载收回 Blob URL。先验证并 stage，完成图片再提交版本，失败只清自己新写文件；崩溃或清理失败用带宽限、有界的孤儿扫描/清理队列处理，保留旧历史。数据库保存状态和引用，不存 BLOB。缺失图与未生成、正在加载分开显示。
- 删除二次确认，软删除或 tombstone 与清理记录同事务；有仍被引用的图不能删。档案只读但可查/导出；复制明确生成新会话身份，有版本血统/引用策略。导出经受控 ID 和授权、由原生保存对话框选位置；若 PNG 与 JSON 分别导出，各自原子写，明确各自结果；合并打包可作统一原子交付。非 PNG 导入导出时真实转换，不只改副档名。

## IPC 草案
| 请求 | 核心输入 | 返回与保护 |
|---|---|---|
| `design_session_create/list/get` | scope、会话输入／分页或会话 ID | 元数据与 revision；列表不读取图片；空参不扩大 scope |
| `design_preview_import/read` | scope、会话/版本 ID、上传句柄或受控 bytes | 真实 PNG/JPEG/WebP 校验及存储，或按所属关系返回图片；缺图单独错误 |
| `design_scheme_append/select` | scope、session、parent version／exact version、expectedRevision、requestId | append-only 新版本／选定版本；冲突不覆盖，重放不重复 |
| `design_session_copy/archive/delete` | scope、会话 ID、expectedRevision、requestId | 检查权限与版本；删除返回清理状态，失败可追踪 |
| `design_export` | scope、exact version、format | 后端解析图引用，原生保存；PNG/JSON 含版本身份、需求参数、方案和图关联 |
| `design_provider_status / design_job_start/get/cancel` | scope、请求 ID、方案数量 2–4、明确同意的载荷摘要、显式选中的 refs | unavailable/可配置状态；任务持久化；禁止携带项目源码/扫描索引/本地路径 |

IPC 最终命名沿项目约定校准。错误至少能区分 invalid、scope denied、archived、not found、preview missing、storage quota、conflict、provider unavailable、cancel pending、remote outcome unknown。送出前后丢包不自动重买。

## 生成与界面
- Provider 扩展为可配置的 raster adapter；与真实服务的协议、鉴权和成本需确认后接入。密钥由后端既有受控存储读取，不返回给 UI，不写日志。外部调用仅发生在用户主动点击并确认发送文本与显式选定素材之后。无 Provider 时按钮说明理由，手动能力可用；示例与手动来源均不得标 AI。
- 状态机：queued → analyzing（实际分析阶段才进入）→ generating（真实远端确认）→ succeeded / partial / failed / canceled。可区分 cancel requested、unknown outcome；重启按任务与远端 ID 恢复，未知付费结果只查询或人工处理，不未经确认重试。事务仅用于预约任务和验证当前版本的回写，远端 I/O 在外；状态转移带 revision，已取消/删除不回写。部分成功保留可用版本及失败原因。
- Tab 内划分输入、图片为主的方案卡、等尺寸 2–4 卡对比、完整图片 Dialog、历史/选定版本和状态栏。复用现有 Dialog、Button、空态与错误组件；图片 object-fit: contain，预览按需加载、不会拉伸；窄窗单列/有界独立滚动。scope + request generation + exact version ID 防止项目切换后旧回执串入；对比和选定的视觉不能只靠颜色。不会把历史原件当作 AI 输出，状态与按钮来源都明确。

## 实施顺序和验收
1. 完成侧库升级、授权绑定、受控栅格导入/读取的 service 与 Tauri 注册，接通真实手动链路。数据迁移、项目/全局/归档隔离、图片持久化与权限先通过，再接 UI。
2. 追加新版本、选择、对比、历史/归档/复制/删除、PNG/JSON 导出；前端覆盖校验、范围切换竞态、图片坏/缺、选定、版本和部分状态，后端覆盖索引提交失败、清理失败、并发与幂等。重启在独立 DB 用三张不同可解码图片走全流程：创建 → 导入 → 对比 → 选中 → 追加版本 → 关闭再开 → 读两版 → 核对导出 PNG/JSON 的版本及摘要。
3. Provider 配置、同意、真实含取消任务和部分成功，独立验收并与手动截图分列。未能确认真实 Provider 时这一能力标外部阻塞，不伪造；仍交付前两步真正持久化。

正式实施前锁定 command 归属和迁移目录。记录每次测试命令、退出码、真实 Dev 截图与未验证项。浏览器替身不算原生，静态 A/B/C 不算手动导入，不以手动导入代替真实 AI。
