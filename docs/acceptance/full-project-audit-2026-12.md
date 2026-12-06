# Task Dock 全模块工程审计与修复记录

本轮覆盖桌面导航的 22 个独立页面 ID、五类项目工作空间、Android 应用、Windows 系统桥、Agent 接口与 Personal Hub 控制面。下表区分源码已实现、组件或服务定向验证、桌面原生验证以及仍需设备的环节。审计基线与修复后的验收使用共享树不同时刻的指纹。

**总体结论：CONDITIONAL PASS（定向工程修复）。** 工作台、文件操作分发、控制面、知识与 Skill 原件恢复已有定向实测，组件重绑已有界面及服务回归。共享树文档严格门禁仍失败，小说来源修复待原批次合入，设备和原生拖放链路也有缺口，全仓发布验收仍未通过。产品专项评估了 23 项候选能力，后续获准实施的是首批 A（任务实际资料）和 B（按 ID 打开任务）。[产品能力扩展评估](product-capability-assessment-2026-12.md)

## 2026-12-06 调查基线与文件责任

调查基线为 main 的 `1b651b7` 及当时工作树。开工时暂存区为空，261 项修改、2 项删除、211 个未跟踪条目；Git 默认折叠未跟踪目录。基线明细和本轮原始输出在本地 `tmp/acceptance/full-project-audit-20261206-run1/`。同机其他任务正在构建和编辑，运行结果对应各自记录时刻。

| 责任人 | 可写范围 | 交接与验证 |
|---|---|---|
| 主 Agent | 项目审计技能、技能路由、本报告；公共模型、API、集成与证据由主 Agent 统一审查 | 先检查暂存及路径 diff，逐项复跑 |
| A/C | AC-01 的控制面 validation.ts、PairingRequestStore.ts、integration/api.test.ts；AC-02 的 filesWorkspace/dirCache.ts、dirCache.watch.test.ts | 五个文件开工时干净，分别按错误响应及末次事件回归 |
| B/D | BD-01、BD-02 的 capability/skill_files.rs、skills.rs，文件内部单测 | 两个文件开工时干净；预览与保存分批审查 |
| 原在途任务 | 小说来源 hook、文件工作区面板、移动端同步、公共迁移和备份等基线已有改动 | 先在独立夹具验证，写入交接单独登记 |

AC-03 在副本验证后交接主 Agent。写入范围为 `src/lib/fileDrop.ts`、同目录 fileDrop.test.ts、FilesWorkspacePanel.tsx 的拖放处理及对应 dragLifecycle.test.tsx。检查工作树和索引都能精确应用补丁后才集成；面板上已有的预览与菜单差异由原任务保留。BD-03 按作者决定只提供独立补丁，由来源模块原批次整合。

## 修复前问题台账

此表保留修复前的判断，便于核查先后顺序。交付状态见下文「修复与复核结果」。

| ID / 级别 | 置信度与状态 | 文件、方法、根因与影响 | 修法与验收条件 |
|---|---|---|---|
| AC-01 P2 | 已确认，待修复 | `services/personal-hub-control-plane/src/schema/validation.ts::assertFresh` 抛普通错误，HTTP 注册经 `routes/http.ts::errorResponse` 返回 500。隔离注入已复现 | 保持现有鉴权拒绝，返回接口定义的 400 与 STALE_TIMESTAMP，复跑配对及信令 |
| AC-02 P2 | 已确认，待修复 | `src/lib/filesWorkspace/dirCache.ts::ensureDirEventBridge` 忽略节流期末次事件；同目录短时间连续写入后缓存可能停在首次刷新 | 保留首沿并合并末次刷新，验证连续写入、目录隔离、清理 |
| BD-01 P1 | 已确认，待修复 | `src-tauri/src/capability/skill_files.rs::read_file_content` 在判断限制前整文件分配，打开一个大文件即可令桌面进程内存随文件大小增长 | 先识别格式、在读取时限流，保留魔数、拒绝格式和截断契约，验证上限边界 |
| BD-02 P2 | 已确认，待修复 | 同文件 `save_document` 重建部分索引但未同步名称、版本、风险字段，返回的安装摘要仍可能与新内容不一致 | 复用扫描解析规则，保存完成即回读，验证安装身份与作用域保留 |
| BD-03 P1 | 已确认，待交接 | `src/workbench/creative/novel/useNovelSources.ts::loadFiles` 未区分不同来源的请求。测试中当前来源为 B，列表却是 A | 归属来源变更时失效旧请求，回归乱序返回、预览及重开 |
| AC-03 P1 | 高度怀疑，待验证 | `src/components/files/FilesWorkspacePanel.tsx` 富载荷延迟后重新命中面板，可能在切换目录后投错位置 | 先验证松手到载荷到达之间改变目标，再判断应固化的路由信息 |
| BD-04 P1 | 待验证 | 数据备份包含知识与 Skill 数据行；需核实明确承诺的资产范围及跨目录恢复后能否打开受管文件 | 用隔离源与空目标做往返，区分外部引用、受管副本及兼容承诺 |
| E-01 P2 | 已确认，待修复 | `scripts/styles-guard.mjs::main` 的全树枚举包含索引中尚未暂存删除的文件，读到已删除的 BusinessThumbnail.tsx 后退出 2，后续样式未审 | 主 Agent 独占 `scripts/styles-guard.mjs` 和 `scripts/styles-guard.test.mjs`。全树模式跳过已删除路径，显式点名不存在的文件仍报错，新增违规仍应拦截 |
| E-02 P1 | 已确认，待修复 | `src/components/clipboard/ClipboardPanel.tsx` 用已退役的主窗模式决定工作台是否加载列表。已保存的 compact/minimal 设置使真实工作台可见时仍不读取数据 | A/C 独占 ClipboardPanel.tsx 及同目录 ClipboardPanel.test.tsx；以工作台可见性、当前 Tab 和抽屉状态判断。回归两种旧设置与隐藏页 |
| E-03 P2 | 已确认，待修复 | AgentPanel、ClipboardPanel、ResourceManagementPanel 三个组件测试默认使用 quick 宿主，与当前工作台页面契约不符；123 项在正确宿主全部通过 | A/C 只改三个同名 test.tsx 的宿主夹具，逐套恢复初始状态；独立回归 |
| BD-05 P1 | 已确认，待修复 | `src-tauri/src/capability/external_mcp/session.rs::Session::start` 的 stdout 队列无容量上限，两个流均先读完整行。响应期限无法约束读取分配 | B/D 独占 session.rs 与该模块的专项读取测试；对帧与排队容量设界，过限明确返回错误并回收直接子进程，验证正常响应、断开、行边界与清理 |
| BD-06 P2 | 待验证 | ComponentLibraryPanel.projectSwitch 两项在批次测试超时或未找到选项 | 单例、整套和集成复跑，区分状态错误与执行环境影响 |
| BD-07 P2 | 已确认，待修复 | `commands/backup/commit.rs::is_bundle` 探测文件格式时整行分配，尚未进入正式读取器的行长度保护 | 主 Agent 独占该文件。限制格式探测读取量，保留旧单行 JSON 分流，测试合法头、空数据及超限 |

在用户确定 BD-04 的 Full/Quick 契约后，主 Agent 负责现有 backup/restore 接口和状态机、知识单文件重绑、设置提示与 ADR。B/D 只写新增的 backup/capability_assets.rs，A/C 只写新增的 tests/capability_assets_backup.rs。备份登记表和原有数据迁移仍由在途任务负责。

## 工程结构与实际调用链

调查时分支为 main，版本为 Task Dock 0.5.0。根目录的 src 为桌面前端，src-tauri 为原生宿主、数据库与命令，apps/mobile 为 Android，services/personal-hub-control-plane 为独立服务，scripts 提供构建与验收，docs/adr 记录架构决策。桌面依赖锁定 React 19.3.1、Zustand 5.0.16、TypeScript 5.9.3、Vite 7.3.7、Vitest 3.2.7、Tauri JS 2.12.4，Rust 使用 tauri 2.12.5、rusqlite 0.32.1、tokio 1.54.1。移动端声明 React Native 0.88.1 与 Expo 58，控制面使用 Fastify，生产存储为 PostgreSQL。测试入口取自各包的 package.json、Rust Cargo.toml 和 scripts/acceptance。前端分别执行类型、样式与依赖检查。

```mermaid
flowchart TD
  quick["主窗 / 胶囊 / 捕获与通知"] --> react["React 与 Zustand"]
  work["workspace.html → workspace/bootstrap.ts"] --> shell["WorkbenchShell"]
  shell --> registry["navigationRegistry / featureRegistry"]
  registry --> views["功能页面 / 五类项目工作空间"]
  views --> bridge["前端 bridge 与事件订阅"]
  react --> bridge
  bridge --> native["Tauri run / production_workspace_commands"]
  native --> domain["project_hub / development_lifecycle / capability 等领域服务"]
  native --> os["fsops / OLE / Win32 剪贴板 / 文件预览"]
  agents["CLI / MCP / REST / 导入"] --> access["agent_access：主体、作用域、领域分发"]
  access --> domain
  domain --> sqlite["Db：SQLite 写事务与读连接"]
  os --> filesystem["用户显式目录 / 受管资产 / 临时文件"]
  sqlite --> updates["回执 / 操作事件 / 按作用域回读"]
  os --> updates
  updates --> views
  android["Android 页面 / SQLite outbox"] --> lan["mobile_sync：固定指纹 HTTPS"]
  lan --> domain
  lan --> filesystem
  android --> hub["Personal Hub 邀请、身份、信令"]
  native --> hub
  hub --> dbp["控制面 Postgres / 本地 hub.db"]
```

- 桌面主入口为 src/main.tsx。独立工作台从 workspace.html 经 src/workspace/bootstrap.ts 启动，导航标签与懒加载组件分别在 src/lib/navigationRegistry.ts 和 src/lib/featureRegistry.ts 注册。inbox、shelf 共享 collection 页，但各有数据处理。前端页面数量不能推断后端能力数量。
- Rust 从 src-tauri/src/lib.rs 的 run 注册 Tauri 命令，production_workspace_commands 宏展开至 generate_handler。数据库在 db/mod.rs 打开，启动配置启用外键、WAL、busy timeout，迁移在事务中推进 user_version。Android 和云服务有独立迁移序列。项目新增与关联通过 project_hub/service，功能与任务关系通过 development_lifecycle/feature_task，调用方保存业务 ID。
- Agent 的公共入口在 agent_access 的 service、domains 和权限检查。任务与项目的适配器分派到同一业务实现。移动端包含设备鉴权、加密信封与 outbox 等专属步骤。桌面写入成功、移动消息收到、Agent 获授权是不同的可验证事件。

### 数据归属与依赖

| 归属 | 事实来源与边界 | 检查结果 |
|---|---|---|
| 用户全局 | 剪贴板条目、设置、收藏和暂存索引；项目关联另存 | 工作台剪贴板旧设置兼容已回归。真实系统剪贴板、敏感内容授权及清理未在用户环境操作 |
| 项目 | workspace project ID、根目录、需求与事项、小说章节、领域资料、可视化文档 | 项目切换测试覆盖旧响应、空项目与读取失败。文件系统对象需另外校验路径及目录身份 |
| Agent | 主体、工具授权、资源绑定、上下文预算、操作记录 | 能力中心原生夹具验证显式跨库阻断。外部第三方 Agent 实机调用及全接口权限组合未覆盖 |
| 设备 | 桌面配对档案、Android SecureStore/Keystore 身份、本地 outbox 与传输任务；Hub 使用单独设备身份 | 移动可靠性批次已在 Android 16 真机强停上传并冷启动续传。撤销后跨端重连与跨网传输仍待验证 |
| 会话 | 目录缓存、拖放 operationId、预览令牌、MCP 子进程和请求队列 | 已覆盖末次刷新、订阅释放、延迟载荷及有界协议读取。运行时会话与备份内容分开 |

架构守卫报告 188 条命中，16 条已有例外，有效 172 条。其中 lib 反向引用 store 9 条、IPC 边界 1 条、平行源码目录 2 条、静态类型依赖循环 1 条、公共 UI 直接引用 159 条。平行目录 src-tauri/components 与 src-tauri/boot 在该次扫描分别有 354、2 个源码文件，未进入当前构建。类型依赖环涉及 knowledge 与 capability-workspace。报告模式退出 0；归属确认和逐处迁移仍是待办。

## 模块实现与验证矩阵

“源码”表示追到了实现入口。“组件”使用隔离状态与替身 IPC。“原生”使用独立 Windows 桌面、WebView2 和隔离数据库。每行末列列出仍缺的证据。

| 模块 | 实际入口、数据与行为 | 本轮证据 | 尚未证明 |
|---|---|---|---|
| 项目中枢、开发工作空间、路线图 | DevWorkbenchPanel、ProjectWorkspacePanel、PlanningCenterPanel → project_hub、development_lifecycle；项目、事项、需求、功能与任务关系各有实体 | 项目和注册表 8 文件 253 项，包括连续切换与失败回读 | 外部 Agent 对真实仓库执行、提交、完整验收与恢复 |
| Agent 中心、专业 Agent | AgentPanel、agent_access/domain 分发至项目、小说、游戏等服务；工具有主体与作用域 | Agent 列表、状态与事件等组件回归；原生能力夹具检查跨项目资源 | 各领域第三方客户端、CLI、REST、MCP 的逐操作等价 |
| 文件工作区、预览 | FilesWorkspacePanel → FilePane → file_workspace；布局在 file_workspace_layouts，目录缓存位于进程内，媒体预览 token 需释放 | 目录变更、双窗格、拖放生命周期；浏览器实见空态和目录操作入口 | 真实超大目录延迟、窗口缩放引起的布局跳动、媒体/PDF 解码 |
| Windows 文件操作、回收站 | fsops 调度及 claims、stage 恢复账本、Shell 回收与 OLE probe/accepted/payload | 目标固化有组件测试。文件菜单批次已在 Windows 验证复制、移动、普通删除和回收站恢复 | 本次 OLE 虚拟文件松手后载荷延迟，期间切换项目、目录或窗格 |
| 暂存架、收集箱 | CollectionPanel → ShelfWorkspace；路径引用、受管副本及文件转入具有不同存储语义 | CollectionPanel 与文件桥定向回归 | 系统拖入、引用失效后重新定位与恢复 |
| 剪贴板 | ClipboardPanel、ClipboardWorkspace → commands/clipboard、ClipboardRuntime、SQLite 与图片资产 | 可见/隐藏、抽屉、compact/minimal 设置及列表操作；见 E-02 | Windows 监听、OCR、实际复制粘贴、加密资产恢复 |
| 能力中心、Skill | CapabilityCenterPanel → SkillsSection → skill_scan、skills、skill_files；存储安装、索引、摘要及归属 | SkillsSection 11 项；原生定向扫描与作用域；本轮 Rust 结果见测试表 | 最新 Rust 在安装包中的行为、第三方实际目录编辑 |
| 知识、上下文、配方、MCP | knowledge 下 bases/docs/import/refresh/search/links；文档与 chunks 在 SQLite，导入副本在数据目录。配方通过步骤与工具运行回执恢复 | 知识组件 56 项、上下文 11、配方 15、MCP 12；原生覆盖取消、错误与重启 | 受管资产换目录恢复见 BD-04；外部服务及大规模索引负载 |
| 组件库 | ComponentLibraryPanel → 内建 manifest/扫描 Worker → prepare/commit；项目与 source 验证、完整与部分扫描分开，Storybook 使用回环地址 | 面板 13 项，切项目两项曾失败，见 BD-06 | 用户组件项目、真实 Worker 扫描与 Storybook 属性交互 |
| 小说来源、写作与专业工作台 | NovelSourcesDialog、useNovelSources → scan/import/plan；NovelManuscriptPanel 使用章节、修订、来源与冲突记录，保存检查 hash | 正文组件 43 项；来源独立补丁 8 项，工作台外部事件单测 | 作者批次合并补丁、原生来源导入、13 个专业模块逐端验证 |
| 可视化 | VisualWorkbenchPanel → 项目作用域、文档、修订和资源；草稿保存校验 revision | 工作台 27 项、编辑会话 13 项 | 真实素材导入、图谱大图、正文跳转与重启 |
| 通用、游戏与漫剧工作空间 | 按 project kind 选择里程碑、素材/构建、分集/镜头等模块；共用 workspace project | 游戏资源 14 项、漫剧分集 1 项、通用里程碑 4 项 | 实际引擎构建、媒体生成及各领域全部 CRUD |
| 移动桌面与 Android | MobileTransferPanel、apps/mobile/App.tsx、PairingScreen → mobile_sync；本地 SQLite、SecureStore 与前台同步 | 定向测试，另有一台 vivo Android 16 真机的配对、SAF 下载和强停续传 | 锁屏后台、指纹轮换后重配对、双手机隔离与一致性 |
| 文件互传 | FilesScreen → fileTransferTasks → 固定指纹 HTTPS → 桌面 file_handlers；上传分块、校验、完成意图，导入暂存复用 import_to_shelf | 移动可靠性批次使用隔离修复版桌面，经 Wi-Fi 核对双向文件 SHA-256 并验证手机隐藏后桌面副本仍在 | 真实断网重连、PC 异常退出对账，以及第二台物理手机观察同一投递记录 |
| 远控、云信令 | Personal Hub 注册、邀请、批准、撤销及信令；局域网 ADB/scrcpy 是独立入口 | 控制面 66 项，内存存储、模拟 socket。鉴权过期退回明确业务码 | Hub 端到端 WebRTC 媒体、逐会话授权与输入仍缺，真实 PG/TLS/ADB 未验证 |
| 资源管理、网站与应用收藏、应用启动 | ResourceManagementPanel、AppsPanel、BrowserWorkspace；网站/浏览器关联保存于 navigation_targets 等记录 | 资源管理、磁盘展示、浏览器工作区组件回归 | 实际启动系统应用、收藏导入、磁盘扫描与清理 |
| 任务、专注、提醒、生活、笔记 | TasksPanel、LifePanel、FocusWorkspace、NotesPanel；提醒时间、专注会话及 CRUD 与工作台可见性联动 | 任务编辑、统计、快速新增、提醒订阅、专注与笔记；实际浏览器可见任务列表 | 到点系统通知、真实时钟跨进程、睡眠后恢复 |
| 动作、工作流与历史 | ActionCenterPanel、WorkflowsPanel、HistoryPanel；编辑、执行及回执有不同状态 | 动作、编辑器、执行回执及监听生命周期组件 | 真实第三方动作、系统权限拒绝及进程重启 |
| Vault、挂件、帮助、诊断、设置与快捷键 | VaultPanel、WidgetsPanel、HelpCenterPanel、DiagnosticsCenterPanel、SettingsPanel 为独立注册页；全局搜索与捕获、快捷键和通知还有独立宿主 | 帮助注册、设置、快捷键格式、搜索组件；浏览器实见设置 | Vault 解锁/恢复、挂件桌面行为、快捷键抢占及安装态诊断 |
| UI 设计系统 | components/ui、前端样式守卫及工作台页面可见性契约，页面复用弹层与主题 token | 全仓样式扫描、文件/任务/设置三页实见、相关宿主订阅回归 | 各主题、DPI、键盘与读屏、拖拽反馈和弹层遮挡全矩阵；未改冻结的概览选中态 |

## 跨模块业务链路

| 路径 | 到达的事实与中断点 |
|---|---|
| 需求 → 功能 → 任务 → Agent → 代码 → 测试 → 验收 | 项目/任务链接、恢复入口、漏关联错误与切换回读有定向证据。Agent 领域可接收任务操作，代码变更与测试回执取决于外部执行器，本轮未获得一条真实外部仓库闭环 |
| 浏览 → 预览 → 复制/移动 → 暂存 → 引用 | 核对 listing/preview 与 fsops 的路径、取消及临时副本提交流程，检查 shelf_add_paths 的消费方。AC-03 修复 accepted 后迟到载荷重新命中目录；此处证据止于实际前端桥参数 |
| 扫描 → 安装归属 → 能力调用；知识 → 检索 → 上下文；组件 → 参数 → 预览 | Skill 索引、摘要与安装身份分开；原生夹具验证项目 A、B、全局检索和显式跨项目阻断。组件扫描索引与页面已接，用户 Storybook 实际预览未执行 |
| 绑定目录 → 扫描 → 解析 → 实体 → 图谱 → 正文 | 来源、导入计划、章节、专业实体与可视化各有实现；切根的迟到预览与计划已用独立用例验证。未取得从外部目录、解析入库到图节点定位正文的完整原生记录 |
| 配对 → 认证 → 传输 → 远控 → 重连 | 局域网互传与 Hub 身份/信令是两条链，测试分别覆盖各自协议；没有共用一个“已连接”状态证明远控可操作。当前断点为 Hub 客户端媒体与输入，以及真机端到端 |
| 剪贴板 → 暂存 → 文件 → 项目 → Agent | 核对文件导出桥、暂存路径与项目关联，剪贴板本体是用户全局数据。Agent 上下文依显式绑定及授权装配。尚无系统剪贴板到外部 Agent 的同一条原生回执 |

### 安全、稳定性与性能证据边界

审查包括配对签名/时间窗、项目与资源作用域、文件路径和重解析点校验、SQLite 参数绑定及事务、MCP 进程环境与超时、预览可访问路径、订阅清理。能力中心的跨项目拒绝得到原生夹具验证。没有对用户环境进行攻击复现或读取真实私人数据。未形成全仓命令执行、XSS、SQL、安全和保密性的无缺陷证明。

性能方面，BD-01 和 BD-05 分别使预览/扫描读取与 MCP 的字节、排队上限可测试；AC-02 合并频繁事件并清理定时器。没有生产规模的扫描、数据库分位数、图谱帧率、远控帧率和长期 RSS 曲线。列表/网格跳动、折叠区、预览空间、浮层遮挡和真实拖拽反馈的历史现象尚缺当前原生对照，保留为验证场景。

## 修复与复核结果

| ID | 交付与影响 | 独立证据、兼容性与剩余边界 |
|---|---|---|
| AC-01 / P2 | assertFresh 统一为类型化时间窗错误，配对存储移除重复包装，HTTP 不再把设备时钟偏差报告为内部故障 | 控制面 66/66，服务端类型检查通过。HTTP 失败响应改为 400/STALE_TIMESTAMP，WebSocket 保留 IDENTITY_MISMATCH |
| AC-02 / P2 | 目录缓存对每个目录合并 burst 的最后一次刷新，最后一个订阅离开时取消计时器 | 缓存与文件领域定向通过。首事件即时回读、连续改写以及卸载清理均有断言 |
| AC-03 / P1 | 在已有拖放会话捕获载荷处理函数，保存松手时的目标；项目、窗格或标签不再匹配时停止提交 | 分发器与面板 86/86。capturePayload 为可选回调。原面板的预览与菜单在途差异留给原作者；未执行真实 Windows OLE 拖放 |
| E-01 / P2 | 全树样式检查继续遍历本地已删除的跟踪文件之后的路径；显式错误路径仍报错 | 原违规样例先红，修复后脚本 9/9，全树 745 个文件完成 |
| E-02 / P1；E-03 / P2 | ClipboardPanel 使用真实工作台可见性；修正 Agent、剪贴板、资源、历史、提醒及小说外部事件测试的宿主与页面激活条件 | 前三组 126/126；后三组 26/26。保留隐藏时释放时钟、20 次显示/隐藏后的监听数量等断言 |
| BD-01 / P1；BD-02 / P2 | skill_files、skills、skill_scan 对编辑、扫描、导入和风险文本读入限量；哈希流式计算；save_document 把索引、安装摘要及风险更新放入同一数据库事务，校验本次内容哈希 | 文本 512 KiB、图片 2 MiB。超限原文不可被空编辑器覆盖，服务端返回冲突时应重新读取。文件替换与 SQLite 仍是两个持久化步骤。安装主体与授权归属沿用原值 |
| BD-03 / P1 | 按用户决定交付独立补丁。原批次已接入按当前文件和内容摘要刷新的预览。补丁防止导入计划的迟到返回覆盖新会话，并在切根时清除旧列表 | 最终基线 SHA-256 为 77c62c2699f2a404ddc94733ec0c03d7ce6151cd4ad2e355153a52be2e9908a9。原代码 17 例中 6 例失败。主 Agent 从实际补丁重新生成独立源码与测试，17/17 通过，见 primary-novel.log。原文件等待该批次整合 |
| BD-05 / P1 | external_mcp/session 与 bounded_io 将 stdio 读取和队列限制在明确预算内。按 FIFO 交付有效帧、错误和断开；stderr 只参与诊断 | 独立编译 std 读取器 10/10。单个 stdout 帧最多 4 MiB（含换行）、队列 8 帧、stderr 每行至多保留前 64 KiB 生成摘要。超大 stdout 是对外兼容边界 |
| BD-06 | 组件库项目切换两条断言曾在批次失败，单独运行均通过，原文件整套 6/6；主 Agent 联合回归也通过 | 本轮证据未确认产品串项目。保留原断言；实际用户项目的扫描与外部预览仍待验证 |
| BD-04 / P1；BD-07 / P2 | Full、Quick 的原件范围及外部重绑由用户确认；事务、恢复日志与文件归属由主 Agent 集成。备份格式探测限制首行读取量 | 换目录、旧包、声明缺件、错误码和当前测试结果见下文。格式探测的限读不改变旧 JSON 导入器自身的内存需求 |

小说批次可先在仓库根运行 `git apply --check docs/acceptance/patches/BD-03-novel-sources-async.patch` 核对当前基线。确认与本批次其他改动相容后应用，在原目录重跑随补丁交付的 useNovelSources.async.test.ts。补丁内含产品改动和回归用例。交付文件 SHA-256 为 `47719ee7adbaf5a977acb653e5a1048baf074de44a0e1442e92fa989df3a4b2f`。补丁应用后的两个文件与 17 项复跑输入逐字节相同（primary-patch-final.log）。[独立补丁](patches/BD-03-novel-sources-async.patch)

## 实际测试与失败复核

根目录命令使用项目自带 Node/Vitest。服务与手机命令在各自包目录执行。测试数字按通道列出，包含复跑，不作去重通过率。文中日志名均相对于本地证据目录 `tmp/acceptance/full-project-audit-20261206-run1/`；临时数据库、应用配置与浏览器截图留在本机。

| 检查与实际命令 | 结果与证据 |
|---|---|
| `npm run typecheck`；`npm run build -- --outDir <证据目录>/web-final` | 分别退出 0。整包先前一次遇到在途 GameLifecyclePanel 缺失，后来生产构建成功。构建给出 chunk 体积提示。见 alltype.log、vite-standard.log、build-final.log |
| `npm run test:scripts`；`node --test scripts/styles-guard.test.mjs`；`node scripts/styles-guard.mjs --all` | 先前脚本 180 项通过；新增样式场景所在套件 9/9。样式全树修复前退出 2，修复后退出 0。见 scripts.log、styles-red.log、guard-unit.log、style-fixed.log |
| `npm run arch:guard`；`npm run docs:check:strict` | 架构报告退出 0，有效发现 172。文档报告模式首次列出 6 项错误。交付复查 strict 仍有 7 项，当前链接失效 0，历史链接另计。2 项为在途移动 ADR-0034、0035 的状态格式，3 项为移动迁移 HEAD 与工作树不同，2 项为备份登记数量与名称不同。已将小说 ADR-0038 的既有 Proposed 状态改为可识别格式。见 docs-handoff.log |
| 项目组件 `vitest run`，执行 ProjectWorkspacePanel.nav、ProjectManagementPanel、development、projectSwitchIsolation、ProjectTaskLinksPanel、featureCatalog、navigationRegistry、featureRegistry | 8 文件 253/253、退出 0。项目切换覆盖迟到读取、查询失败、空态、草稿清理。见 project-tests.log |
| `vitest run` 定向执行 dirCache/文件域、fileDrop 与 FilesWorkspacePanel.dragLifecycle、AgentPanel/ClipboardPanel/ResourceManagementPanel | 三次独立命令分别通过 69、86、126 项，退出 0。见 ac-independent.log、ac03-final.log、e-integrated.log |
| 服务包 `node ../../node_modules/vitest/vitest.mjs run --config vitest.config.ts --configLoader runner --maxWorkers=1` | 66/66、退出 0。曾从错误工作目录运行导致两个文件夹具无法读取，已切换服务包目录复跑。见 api-cwd.log |
| 移动包同一 runner，对 sync/__tests__、filesTaskLifecycle、attachmentTransferState、db/sync 运行 `--pool threads --maxWorkers=1` | 24 文件 285/285、退出 0。初跑配置打包被拒绝，随后一次 worker 通道关闭；最终同范围完整运行。见 ac/mobile-tests-runner.json、mobile-independent.log、mobile-threads.log |
| 跨业务组件 `vitest run`；按 module-batch-*.files 分批重跑原收集失败的 29 文件 | 首轮 35 文件中 32 失败，包含 esbuild 内存分配失败导致的 29 个收集失败，已执行的用例为 160 过、58 败。小批运行定位宿主夹具错误，保留首轮输出与每批 JSON。见 modules.log、module-batch-*、batch-final-* |
| 组件库项目切换、HistoryPanel、ActiveReminders、NovelManuscriptPanel.external 和小说来源副本 | 联合复跑 40/40，上版副本独立运行 10/10。最终基线和 17 项独立回放见 primary-novel.log |
| `node <证据目录>/browser.mjs`；`python scripts/acceptance/isolated_desktop.py -- node scripts/acceptance/capability-closure.mjs` | 前者真实 Chromium 打开生产前端并验证 3 页可见控件，IPC 来自预览夹具。后者在独立 Windows 桌面验证 14 项，含真实 SQLite、WebView2、配方取消、跨项目拒绝及重启。二进制 SHA-256 afe490afc165253bee33cc75b1cd14d9812ba9b15fb16f54a1a882d16291d3aa，生成时间早于本轮 Rust 变更。见 browser-result.json、native-capability.log |
| `cargo test --locked --lib capability::skill -- --test-threads=1`（共享树）；`rustc --edition 2021 --test .../bounded_io.rs` 后执行测试文件 | 共享树 lib-test 首次退出 101，错误位于在途 novel_sources/tests/mod.rs 对 read_scan 的引用。独立 Rust 标准库读取器测试 10/10；从固定基线加首批 Skill 修改编译的测试为 21/21。见 rust-skill.log、mcp-io-tests.log、rust-snapshot.log |


## 受管资料的备份与恢复

旧版本的表导出包含知识、安装和缓存，资产写入器未收录受管知识目录及导入 Skill 的文件。固定旧源码和旧二进制指纹的检查在 `baseline-ui/report.md`；旧应用的隔离桌面前置通过，机器内存和分页文件不足，未从旧 GUI 实际导出归档。当前版本的往返以真实文件和临时 SQLite 单独验收。

- Full 只枚举已登记受管对象，流式复制、校验 SHA-256，按清单恢复。单包受管原件最多 2 GiB、2 万个文件、4 万个遍历项；临时空间需容纳受管副本及归档。Quick 保留记录与缓存。旧包兼容读入，原机路径在目标设备解除绑定；知识单文件显式重选可在同库匹配一条缺件记录。
- 恢复前在同一 SQLite 快照保存原有 Skill 派生索引，文件按既有恢复日志暂存、提交、续跑或回滚。用户创建 Full 时原件意外缺失会报错。修复本机已经缺失的文件时，本机恢复点允许准确记录这一缺失，按部分恢复规则告知用户。额外文件会导致原地 Skill 恢复停止；空目录本身不单独归档。
- 写入范围扩展经唯一归属交接。资产枚举／严格验证与恢复点缺件策略由 B/D 编写，真实换目录和故障注入夹具由 A/C 编写；主 Agent 复核两份差异，检查文件、回执及数据库回读，负责归档读写入口、恢复状态机、设置页与最终编译。交付前发现另一个任务在 `skill_files.rs` 和 `skills.rs` 接入 managed_index，本批仅集成限读、索引一致性和对应测试。
- 协议兼容细节见 [ADR-0037](../adr/0037-capability-assets-backup.md)。新 Full 需要能识别新资产的版本。现有设置备份 IPC 保持原返回值，备份列表新增可选 `partial_reasons`，设置页按包显示记录与恢复确认信息。无 SQLite 迁移。

### 本轮增补验证

- 固定源码与本批修改通过实际 Rust 备份、恢复及能力服务的 148 项回归（0 失败，23 项未选）。其中 13 项是受管原件、12 表策略及旧绑定兼容的换目录或故障测试。覆盖恢复后新建收集记录、目标根保留、原机路径解绑、一次性批准清除、组件离线回读、事务后失败回滚与重启。编译耗时 3 分 45 秒，执行 271.20 秒，原始输出在 device-regression.log。隔离测试入口省略无关应用启动与其他测试注册，使用临时目录及 SQLite；桌面发布包和整仓 Rust 测试另属验收通道。
- 针对其中两项旧绑定用例，按提交 `f8a35bc` 的最终测试数据重新编译，通过实际任务绑定服务建立有效绑定。旧 Full/Quick 仅保留恢复前后均有效的绑定、孤立 Profile 不得成为全局绑定，两项复测均通过。原始输出见同目录 `legacy-final.log`，已计入上述 148 项覆盖范围。
- 第一轮固定快照执行 142 项原生库测试，141 项通过，注册表覆盖失败。7 项 Full、Quick、旧包、换目录、崩溃恢复及数据库提交后故障测试全部通过。该结果触发了逐表核查与用户确认。见 core-final.log。
- 真实 stdio 子进程与临时 loopback 宿主在独立 Windows 桌面执行 5/5，通过握手、读取与写入、并发冲突、撤销令牌、重连、宿主不可用和缺少授权等断言。子进程采用上述 afe490af 二进制，证据见 mcp-host-current.log。
- 组件重绑从已断开的来源入口保留原 ID 和作用域，扫描按稳定键保留人工分类。主 Agent 复跑两个版本的 Rust 组件测试各 8/8，覆盖实际目录、SQLite、扫描与提交；当前工作树与固定 HEAD 各 14/14，分别见 rebind-ui-integrated.log 与 asset-kernel/rebind/head-vitest.log。首轮工作树类型检查识别到重绑测试夹具缺少在途扫描发布字段，补齐夹具后全仓 `npm run typecheck` 退出 0，见 typecheck-integrated.log。
- 共享工作树 v135 隔离库回放生产 v136 迁移后，248 张表的表名集合与注册表完全一致。本轮 12 条新增登记位于 830–841。另修正了开发空间探测记录与在途小说扫描都占用恢复顺序 702 的碰撞，将无依赖的开发空间探测移至 706。物理恢复顺序与旧包读取契约保持兼容。见 device-kernel-final.log、device-order-final.log。
- 12 项补充策略及逐表依据见 [ADR-0037](../adr/0037-capability-assets-backup.md)。主 Agent 负责注册表、通用行序列化、导入事务与回滚。组件来源负责人交接可应用于现有工作树及原提交版的独立差异。测试负责人只负责新建的隔离恢复夹具。

### 文档严格检查收尾（2026-12-06）

共享树首次复跑 `npm run docs:check:strict` 得到 11 项错误。上一轮的 7 项全部复现，另增办公文件 ADR 的状态和数据库事实表的 3 个数值。以下按上次错误逐项对账。发布条件沿用现行门禁。

| 上次错误 | 工作树核对结果 | 处置 |
|---|---|---|
| 1. ADR-0034 状态 | 正文与索引均为 Proposed | 移动负责人修正状态写法，保留原日期和待决策内容 |
| 2. ADR-0035 状态 | 正文与索引均为 Accepted | 移动负责人修正状态写法，保留原日期 |
| 3. 移动迁移版本序列 | HEAD 为 v1–v12，工作树为 v1–v13，两侧各自连续 | 待移动批次合入 v13 |
| 4. 移动迁移最新版本 | HEAD v12，工作树 v13 | 同一迁移待合入 |
| 5. 移动迁移登记条目 | HEAD 12 条，工作树 13 条 | 同一迁移待合入 |
| 6. 备份规则数量 | HEAD 229 条，工作树 250 条，两侧各自无重名 | 21 条规则随归属模块及对应表一起合入 |
| 7. 备份规则名称 | 逐名比对新增 21、移除 0。其中浏览器 1、开发空间 8、游戏 3、小说 9 | 保留原规则，按各批次依赖顺序集成 |

本次新增的 4 项均已修正。办公预览负责人交接了 ADR-0039 的状态行，正文与索引均为 Accepted。数据库架构 §1.1 的工作树数据已更新为桌面 v137、135 条迁移和 250 条备份规则。桌面 v137 对应小说导出，v87 和 v110 是原有编号缺口。该事实表三行由相关负责人协调后在共享树更新，随对应源码批次提交。

复跑结果为 **退出 1，剩余 5 项错误**，均为上表第 3–7 项。当前文档链接失效 0，历史链接失效 34，另有 63 条警告。39 份 ADR 的状态中 38 份匹配，1 份为已登记例外。原始输出与独立逐名清单位于本机 `tmp/acceptance/docs-strict-closeout-20261206/`。

## 发布前仍需完成的验证

| 顺序 | 剩余问题及影响 | 完成条件 |
|---|---|---|
| P1 | 小说来源乱序补丁已单独验证，主树 hook 仍由原批次负责 | 原批次将补丁和测试合入后，重跑 A/B 乱序与同一来源关闭再打开 |
| P1 | Windows 原生 OLE 延迟投递、双手机互传与真实断网恢复缺少实机证明 | 独立桌面拖入虚拟文件后切换目标。用两部手机核对同一投递的可见性与隐藏效果，断网重连后回读任务 ID 和摘要。[Windows 记录](files-workspace.md) · [手机互传记录](../mobile/08-file-transfer.md) |
| P1 | 本地一体化投屏窗口、Hub 配对与跨网服务尚缺全链路验收 | 实机核对投屏窗口和输入，跨端核对 Hub 批准、撤销与重连。Hub 远控所需的客户端 WebRTC、逐会话授权、画面和输入仍待实现。[投屏](../mobile/13-android-screen-control.md) · [Hub 能力矩阵](../personal-hub/README.md) |
| 首批 A | 产品评估发现的任务绑定与 MCP 配置选择差异已纳入授权实施 | 桌面任务实际预览与 MCP 共用选择规则，各自按调用身份装配可见资料。原调查与实施进展见[产品评估](product-capability-assessment-2026-12.md) |
| P2 | 文档门禁有 5 项待源码合入，架构守卫仍有有效发现 | 移动 v13 与 21 条备份规则按序合入后再跑 strict；按模块消除依赖倒置、重复目录及类型环 |
| P2 | 旧安装升级、新版整包恢复、第三方真实客户端、生产 PG/TLS、超大库和长时运行缺少环境证据 | 使用经过授权的版本、设备与隔离数据分别验收，记录指纹和资源曲线 |

本批工程提交为 `fc8ae5d`（文件、控制面与工作台）、`8e1deba`（受管资产）、`b4b3cf0`（组件重绑）、`f8a35bc`（12 张表）。产品评估提交为 `4287203`。原始证据中的共享树 HEAD 也包含其他负责人提交。

文档同步涉及审计技能及路由、剪贴板与文件工作区、控制面错误、能力中心契约、数据架构和备份 ADR。产品报告及搜索数据源列表另行提交。项目根未维护独立 CHANGELOG，本轮变更原因和兼容边界留在归属文档与提交记录。
