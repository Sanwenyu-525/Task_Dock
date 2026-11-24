# 产品未完成功能汇总

> 基线：2026-11-24（UTC+8）。只读审计：未修改业务代码、未运行测试/构建。
> 统计对象：仓库内明确登记功能状态的产品文档（功能目录、模块功能矩阵、迭代计划、开发进度表）。
>
> **一句话结论**：官方功能目录 62 项中 **29 项未开发完**（24 项部分实现 + 5 项待开发）；
> 按模块自己的登记表展开，另有 **约 60 项零实现或未接线（去重前）**，集中在文件工作区、项目中枢、
> 专业创作、移动端与 Personal Hub。另有一大批“已开发但未验收”项，本表不计入未开发。

## 1. 统计口径

- **未开发完**：文档标注 `planned / 待开发 / 新增（待实施）/ not_started`，或 `partial / 待接线 / in_progress / limited`。
- **不计入**：`implemented` 但 `unverified`、`TESTING`、`NOT EXECUTED`。这些是“验收缺口”，不是“开发缺口”：
  官方目录有 52 项未验证，文件工作区有 19 项已实现待验收且 PASS 为 0。
- **重叠说明**：官方功能目录与模块登记表粒度不同，同一能力可能两处登记（如小说、漫剧、项目空间），
  不能把各表数字直接相加为“唯一功能数”。本表按来源分别计数，并在条目上标注。
- **状态优先顺序**：代码与最近交付记录 > 模块迭代计划 > 功能矩阵；`featureCatalog.ts` 的状态计数可靠，
  但其个别 `missingFeatures` 描述落后于代码（见 §7）。
- **不纳入**：`docs/AGENT_ERA_STRATEGY.md`、`docs/V05_DESIGN.md` 等战略/历史方案中的 Proposed 方向；
  本表只统计已登记功能状态、可对应到模块或功能 ID 的条目。

## 2. 官方功能目录总览

事实源：`src/lib/featureCatalog.ts` 与 `docs/ROADMAP.md`（各 62 项、状态一致）。

| 分区 | 总数 | 已实现 | 部分实现 | 待开发 | 未完成 |
|---|---:|---:|---:|---:|---:|
| 核心效率功能 | 9 | 4 | 5 | 0 | 5 |
| 工作台与专业创作 | 9 | 5 | 4 | 0 | 4 |
| 工作流与效率增强 | 16 | 11 | 5 | 0 | 5 |
| 信息管理与生活效率 | 3 | 1 | 2 | 0 | 2 |
| Agent 扩展 | 11 | 5 | 4 | 2 | 6 |
| 长期生态 | 5 | 0 | 2 | 3 | 5 |
| 设备、系统与数据 | 9 | 7 | 2 | 0 | 2 |
| **合计** | **62** | **33** | **24** | **5** | **29** |

按优先级：**P0 6 项、P1 17 项、P2 6 项**。

## 3. 官方目录未完成 29 项明细

### 3.1 待开发（零实现）5 项

| ID | 功能 | 优先级 | 规划内容 | 当前事实 |
|---|---|---|---|---|
| `agent.builtin` | 内置 Agent：目标推进与任务接续 | P1 | 目标拆解、持续执行、跨会话接续、多 Agent 交接、结果归集、风险发现、人工审批、完成判定 | **无执行循环**；行动中心/MCP/开发工作台只是观测与读写，不等于内置 Agent |
| `agent.relay` | Relay Agent 集成 | P1 | 协议与信任模型、配对鉴权重连、任务交接与结果回传、失败恢复、权限审计 | 仅有 2026-11-14 预研文档，无协议/服务端/连接器；不得把 MCP 冒充 Relay |
| `eco.plugins` | 第三方插件系统及沙箱 | P2 | Adapter/视图插件、沙箱与权限设计 | 无实现；设计先行 |
| `eco.sync` | WebDAV / 文件同步 | P2 | WebDAV 客户端、冲突策略、同步状态与手动触发界面 | 无实现；默认永不开启，凭据不入日志 |
| `eco.cross-platform` | macOS / Linux 适配 | P2 | Vibrancy / AppIndicator / 剪贴板平台层 | 仅预留平台抽象，未实现 |

### 3.2 部分实现 24 项

“性质”列区分剩余工作主要是写代码，还是只差测试/真机验收。

| ID | 功能 | 优先级 | 剩余缺口（按最新文档） | 性质 |
|---|---|---|---|---|
| `core.scenario-workspace` | 场景工作区 | P0 | 缺「退出场景」回收已启动应用；场景专属设置与任务关联；多显示器/DPI/前台争用真机验收 | 代码+验收 |
| `core.dev-workbench` | 开发工作台 | P0 | Git 最近提交列表；测试与构建结果归集（须真实执行记录）；帮助教程仍为 draft | 代码 |
| `core.workspace-restore` | 工作现场恢复 | P0 | 浏览器多标签恢复、文档内进度/滚动状态、恢复前预览与逐项勾选；窗口几何真机验收 | 代码+验收 |
| `core.smart-reminders` | 智能日程提醒 | P0 | 法定节假日/调休跳过（按设计不接 API，仅自然周语义）；双主题、窄窗与系统通知真机走查 | 验收为主 |
| `core.app-launcher` | 应用启动与窗口切换 | P0 | L3「打开工作区」逐项核验、L4 会话恢复以 Codex 为主、同应用多窗口无法精确锁定、未登记应用不参与搜索 | 代码+验收 |
| `workbench.projects` | 专业项目工作空间 | P0 | 跨设备项目同步、真实 Tauri 窗口下布局/资源端到端、多显示器/DPI；工具/模板/工作流类资源无登记源 | 代码+验收 |
| `create.novel` | 小说创作工作台 | P1 | 章节大纲、场景管理、剧情线/伏笔/时间线；版本历史、Markdown/导入导出/全文搜索；AI 辅助仍 planned | 代码 |
| `create.game` | 游戏开发工作台 | P1 | GDD 与模板、角色/场景/关卡/资源库、构建测试流水线、产物登记/引擎跳转、缺陷跟踪、Agent 协作 | 代码 |
| `create.ai-comic` | AI 漫剧工作台 | P1 | AI 生成管线（unavailable）、视频内嵌播放与时间线、像素差异比较、制作看板与 Agent 协作 | 代码 |
| `core.file-shelf` | 文件暂存架 | P1 | 真机拖入/拖出复验；暂存架侧场景归属展示与筛选；可配置收集规则、标签体系未单独建表 | 验收+代码 |
| `core.one-click-workflow` | 一键工作流 | P1 | LiveExecutor 无自动化测试；窗口跳转与现场恢复联动未真机验收 | 验收 |
| `core.notification-aggregation` | 智能通知聚合 | P1 | 跨来源统一聚合视图、逐条优先级、通知摘要视图、按来源筛选与更细频率控制 | 代码 |
| `core.global-search` | 全局搜索 | P1 | 已发现但未登记的应用不可搜；FTS5 索引未引入（万级数据前不引入） | 代码 |
| `core.life-routines` | 生活例行事项 | P2 | 今日待办专用视图、完成打卡与连续记录、历史与延后、自定义分类 | 代码 |
| `life.purchases` | 生活购买记录与票据 | P1 | 双设备同步端到端、票据上传/下载链路、桌面/移动真机、正式集成包验收；购物清单/OCR/保修/比价不在 v1 | 验收+代码 |
| `agent.codex-app-server` | Codex App Server 深度接入 | P1 | app-server stdio JSON-RPC（线程恢复、中断回合）、完整对话事件流、App/CLI 来源区分 | 代码 |
| `agent.zcode-integration` | ZCode 官方 Hooks 接入 | P1 | 真实 ZCode 会话事件端到端验证（需安装后新开会话） | 验收 |
| `agent.execution-timeline` | Agent 执行时间轴 | P1 | 按 `agent_run` 可视化、运行时长统计、轮次内步骤展开 | 代码 |
| `agent.mcp-server` | Agent MCP Server | P1 | 真实 MCP 客户端联调（当前环境阻塞）、长时稳定性/并发/性能、桌面真机；工作流执行与文件写入本轮不开放；审计清理无调度入口 | 验收/范围 |
| `ux.help-center` | 帮助与教程中心 | P1 | 正文语义漂移无自动检测、2 篇 draft 待人工核对、`mcp-authorization` 待转 verified、真实 WebView2 走查 | 内容+验收 |
| `eco.i18n` | 多语言 i18n | P2 | Agent 向导/详情、任务编辑、工作流与规划编辑器、剪贴板详情等硬编码文案；深层空态与动态拼接 | 代码 |
| `eco.widgets` | 桌面微件库 | P2 | 多显示器插拔、100–200% DPI、重启恢复与资源回收真机验证；注册机制未开放 | 验收+机制 |
| `mobile.companion` | 移动端伴随应用 | P1 | 后台/自动同步仅设计（前台已落地）、无 `workspace_projects` 同步、无 iOS、墓碑日志保留期清理；TLS v2 真机复验 | 代码+验收 |
| `security.secure-vault` | 安全保险箱 | P1 | P1 Gate 未过（12 条真机/性能）；备份只有空库导入，缺合并/覆盖；P2/P3 见 §4.4 | 验收+代码 |

## 4. 模块级产品文档的细粒度缺口

以下为各模块自己的登记表，条目比官方目录细，**与 §3 有重叠**。

### 4.1 文件工作区（51 项登记）

来源：`docs/features/files-workspace.md` §2。状态：**PLANNED 11 / PARTIAL 21 / TESTING 19 / PASS 0**。
其中 PARTIAL 含 **10 个 P0**、11 个 P1；TESTING 是已实现待验收，不计入未开发。

**完全未开始（11 项）**

| ID | 功能 | 优先级 |
|---|---|---|
| FW-UNDO-001 | 文件操作撤销/重做（现有仅布局撤销） | P1 |
| FW-FILTER-002 | 筛选预设 | P1 |
| FW-TAG-001 | 文件颜色与标签 | P1 |
| FW-HISTORY-001 | 文件变更时间线 | P1 |
| FW-ARCHIVE-001 | 压缩与解压（未引入 zip 依赖） | P2 |
| FW-PROJECT-002 | 项目目录角色（当前仅单根目录） | P2 |
| FW-COLLECTION-001 | 文件收藏集 | P2 |
| FW-RELATION-001 | 文件关系与项目引用 | P2 |
| FW-AUTO-001 | 文件自动化 | P2 |
| FW-SMART-001 | 大文件分析 | P2 |
| FW-SMART-003 | 相似图片 | P2 |

**部分实现（21 项，按分组）**

- 导航与操作：FW-NAV-001、FW-OPS-001 任务队列、FW-OPS-002 字节/速度/暂停进度、FW-OPS-004 逐项冲突。`FW-OPS-002` 的暂停/恢复/重试后端尚无字段，不能做假按钮。
- 搜索与信息：FW-SEARCH-001、FW-SEARCH-003 搜索生命周期、FW-FILTER-001 固定 chips 筛选、FW-INFO-001 侧边详情面板。
- 工作区与协作：FW-WORKSPACE-001/002/003、FW-COLLECT-001/002、FW-PROJECT-001。
- 系统与预览：FW-SYS-001 真实系统命令与错误反馈、FW-SYS-002 系统菜单、FW-PREVIEW-001（PDF/Office 预览缺失）、FW-DRAG-002 外部 OS 拖入/拖出。
- 收藏与设备：FW-FAV-001/002（仅目录级）、FW-DEVICE-001 跨设备文件传输。

### 4.2 项目中枢（12 阶段）

来源：`docs/project-hub/07-迭代计划.md` 与 `README.md`。
**S0/S1/S3/S5 已完成；S2/S4/S6/S7/S8/S9/S10/S11 共 8 个阶段为部分完成。**

- S4 服务层：从 `list_projects / get_snapshot / create_project` 最小闭环起步，后续补了资源等服务，但规划/进度/能力/任务/工作空间/资源仍未全部接线（以阶段表为准）。
- S6 UI：四→六视图与创建三入口已落地，但专项组件测试与真实窗口走查未完成。
- S7 能力/资源：能力需求只读；资源视图与能力中心合并未做；工具/模板/工作流类资源无登记源，暂不可绑定。
- S8 智能创建：本地解析/草案/渐进确认已接入；**局部修订、版本 diff/回滚未接线**。
- S9 五模式：模板已接入，五种项目类型未逐一真实验收。
- S10 集成：`npm run build` 曾成功，但无集成快照正式安装包与真机走查。
- S11 统一项目上下文：前端已完成；多计划版本 UI 待计划列表 API，真机走查未做。
- 其他明确未完成：真实 v77→v78 旧库升级、备份往返、五模式验收；真实 UI 连续第二次创建出现 pending/栈溢出未定位；规划编辑需在两个页面间手动切换。

### 4.3 知识与 AI 能力中心（P2 预留）

来源：`docs/ai-capability-center/功能矩阵.md`。P2 共 7 类：

1. PDF/DOCX/HTML 富文本解析（当前明确拒绝，不假装成功）。
2. 语义检索/Embedding 与混合检索（仅表结构预留）。
3. MCP Streamable HTTP 传输（当前仅 stdio）。
4. MCP Resources 内容读取、Prompts get（当前只做列表可视化）。
5. 外部 Agent 配置自动改写（只读状态，不改配置）。
6. 移动端编辑页面（当前仅接口与只读基础）。
7. 工作流 StepType 直接暴露知识/MCP 能力（配方独立执行器，不并入工作流）。

### 4.4 安全保险箱

来源：`docs/features/secure-vault/README.md`、`product-requirements.md`。

- P1 未完成：P1 Gate 12 条（真机锁屏/休眠/剪贴板、320 窄窗、主题、1000 条性能）；备份仅支持空库导入为新保险箱，缺合并/覆盖导入（P2）。
- P2（3 项）：`SV-ACC-03` 生物识别解锁、`SV-MOB-01` 移动端保险箱、`SV-SYNC-01` 多设备授权与端到端加密同步。
- P3（3 项）：`SV-AGT-01` Agent 一次性凭据租约、`SV-AUTO-01` 浏览器扩展/安全自动填充、`SV-EXP-01` 凭据到期提醒。
- P3 评估项：TOTP 生成器、明文导出（默认仍不做）、证件照附件、模板、口令短语、审计报告导出。

### 4.5 移动端

来源：`docs/mobile/README.md`、`11-background-sync-design.md`、`07-sync.md`。

1. 方案 C 后台/常驻同步未实现（WorkManager 定期同步与系统级保活）；前台自动同步与仅 Wi-Fi 已落地。
2. `workspace_projects` / 专业工作台项目同步与跨设备接续未实现。
3. iOS 端未规划、未实现。
4. 收集箱/笔记墓碑日志保留期清理未实现。
5. TLS 协议 v2 真机复验未执行（无连接设备）；部分厂商后台限制、图片分享取消空态未覆盖。

### 4.6 开发效率中枢

来源：`docs/efficiency-hub/TASK_MATRIX.md`。

- `DE-5` 智能问题复现包：**not_started**（问题包模型、诊断关联、脱敏导出、闭环全无）。
- `DE-6` 开发环境监控：**not_started**（服务/测试命令登记、真实执行状态、超时取消、结果关联）。
- `DE-4` Git/Worktree 协调中心：**in_progress**（只有单仓库探测底座；多 worktree 列表、文件重叠/冲突、Agent↔worktree 关联缺失）。
- `DE-8` 工作现场增强恢复：**in_progress**（快照/几何已有；未关联 Project Workspace/仓库/当前任务，无恢复前预览）。
- `PW-6` 游戏制作闭环：**not_started**（资源关联、构建/测试登记、引擎跳转）。
- `PW-8` 跨项目资源与产出物关系：**not_started**。
- 二级缺口：DE-2 独立执行结果入口、DE-3 真实测试日志/构建记录引用、DE-7 按项目/诊断/Worktree 风险动态排序、U0-04 任务选择器后端分页元数据。

### 4.7 Agent 工作空间

来源：`docs/agent-workspace/development-progress.md`。

- REST 远程访问未实现，默认关闭，UI 标注“未开放”。
- Context Engine 阶段二向量/混合检索未实现（按规划延后）。
- MCP HTTP 传输未实现（明确不做）。
- Phase 7 UI 真机走查、`buildId` 正式验收、性能基线仍未执行（属验收缺口）。

### 4.8 协作中心

来源：`docs/collab-center/README.md` §4。

- CLI / REST 对等接入**受阻**：入口文件属并行任务，未修改。
- 前端协作视图“部分完成”：文件证据边界、编辑器错误态、静态灯箱、400px 窄宽未走查。
- 正式 `typecheck/build` 曾因验证机内存不足 OOM（`ENVIRONMENT BLOCKED`），未形成正式构建结论。

### 4.9 Personal Hub（远程访问）

来源：`docs/personal-hub/15-development-plan.md`。

- 已完成：P0 架构基线。
- 部分完成：P1 Windows Hub 服务（骨架已有，阶段验收未完成）、P2 Cloud Control Plane（实施中，真实部署未验）、P3 设备身份/二维码配对（三端有代码，PC UI 与跨端闭环未验收）。
- **未开始：P4 WebRTC P2P/STUN/TURN、P5 本机强制认证、P6 屏幕采集与输入控制（阻塞于 P5）、P7 撤销/恢复/审计、P8 安全回归与正式构建**。

### 4.10 专业创作展开（与 §3.2 重叠）

- **小说**：第二阶段章节大纲、第三阶段场景管理、第四阶段剧情/伏笔/时间线/一致性检查、第五阶段创作辅助（版本历史、全文检索、批量替换、导入导出、Markdown、AI 写作）均未开始。
- **漫剧**：AI 图像/视频生成管线、视频内嵌播放与时间线、像素差异比较、制作看板与 Agent 协作未实现；素材预览/同镜头比较/参考图/派生统计已于 2026-11-23 至 24 落地。
- **游戏**：GDD、角色/场景/关卡/资源库、构建与测试流水线、产物登记、引擎跳转、测试与缺陷跟踪、项目上下文与 Agent 协作未实现。

## 5. 零实现 / 未开始清单（去重前 60 项）

| 来源 | 零实现/未开始项 | 数量 |
|---|---|---:|
| 官方目录 | 内置 Agent、Relay、插件沙箱、WebDAV 同步、macOS/Linux | 5 |
| 文件工作区 | 11 项 PLANNED（见 §4.1） | 11 |
| 能力中心 | 7 类 P2 | 7 |
| 安全保险箱 | P2 3 项 + P3 3 项 | 6 |
| 移动端 | 后台同步、项目同步、iOS、墓碑清理 | 4 |
| 效率中枢 | DE-5、DE-6、PW-6、PW-8 | 4 |
| Personal Hub | P4–P8 五个阶段 | 5 |
| Agent 工作空间 | REST 远程访问、向量检索、HTTP MCP | 3 |
| 协作中心 | CLI/REST 对等接入 | 1 |
| 小说后续 | 章节大纲、场景、剧情、创作辅助 | 4 |
| 漫剧 | AI 生成、视频播放、像素比较、制作看板 | 4 |
| 游戏 | GDD、资源库、构建流水线、产物/引擎、缺陷跟踪、Agent 协作 | 6 |

> 说明：小说/漫剧/游戏这些条目已包含在官方目录的 `partial` 状态内，不能与 §3 的 29 项相加；
> 该表用于回答“哪些方向一行代码都还没有”，便于排期。

## 6. 建议优先级

| 优先级 | 建议先做 | 理由 |
|---|---|---|
| **P0** | 6 个 P0 部分实现收口：场景退出/专属设置、开发工作台 Git/测试归集、现场恢复预览、应用多窗口与 L3/L4、项目空间真机与资源、文件工作区 10 个 P0 PARTIAL | 都是日常主链路，且多数已有底座，补齐成本低于新功能 |
| **P1** | 小说大纲/场景/剧情、游戏资源与构建、漫剧 AI 生成、移动端后台同步、DE-5/DE-6、内置 Agent 协议冻结、Relay 最小闭环 | 对应官方目录 P1 17 项；先冻结协议与审批模型，不做假入口 |
| **P2** | 文件工作区 7 个 P2、能力中心 7 类 P2、插件/WebDAV/跨平台、微件注册机制、保险箱 P2/P3 | 平台与生态型能力，依赖前置较多 |
| **暂不排期** | Personal Hub P4–P8、iOS、跨设备项目同步 | 安全门槛高或依赖外部条件；P6 必须等 P5 通过 |

## 7. 文档与代码一致性说明

1. **功能目录个别缺口描述落后于代码**：`workbench.projects` 仍写“项目级笔记/进度字段缺失”，但 v69 与 `workspace_project_progress` 已落地；`create.ai-comic` 仍写“素材版本比较缺失”，2026-11-23/24 已补齐预览、比较、参考图与派生统计。状态仍为 `partial`，但缺口应按本表修正。
2. **文件工作区存在两套口径**：官方目录 `workbench.files` 是 `implemented`，模块登记表 51 项中有 21 PARTIAL、19 TESTING；前者是产品级状态，后者是功能级状态，不能互相替代。
3. **“未验收”数量远大于“未开发”**：官方目录 52 项 `unverified`；文件工作区 0 PASS；项目中枢、协作中心、Agent 工作空间都有真实窗口/正式包缺口。不要把“代码已写”当作“做完”。
4. **工作树含未提交改动**：本报告按当前工作树与文档读取；移动端 P1 加固、文件预览 R14.2、小说第三轮等已在工作树落地但未必已提交，后续状态可能变化。
5. **抽样代码核对**：在 `src`、`src-tauri`、`apps/mobile` 搜索 `webdav / fts5 / WorkManager / novel_outline / plugin_sandbox / builtin_agent / relay_client / fileTags / filterPreset / file_undo`，除功能目录文本与注释外无实现命中，支持上述“零实现”判定；未做全量编译与测试。

## 8. 统计来源

| 文档 | 用途 |
|---|---|
| `src/lib/featureCatalog.ts`、`docs/ROADMAP.md` | 官方 62 项目录、状态、缺口、近期推荐顺序 |
| `docs/features/files-workspace.md`、`docs/acceptance/files-workspace.md` | 文件工作区 51 项登记、11 PLANNED / 21 PARTIAL / 19 TESTING、PASS 0 |
| `docs/project-hub/03-功能矩阵.md`、`07-迭代计划.md`、`README.md` | 项目中枢 12 阶段与未完成清单 |
| `docs/ai-capability-center/功能矩阵.md` | 能力中心 P2 预留 7 类 |
| `docs/features/secure-vault/README.md`、`product-requirements.md` | 保险箱 P1 Gate、P2/P3 |
| `docs/mobile/README.md`、`11-background-sync-design.md`、`07-sync.md` | 移动端同步/后台/iOS 缺口 |
| `docs/efficiency-hub/TASK_MATRIX.md` | DE/PW 任务状态（not_started / in_progress） |
| `docs/agent-workspace/development-progress.md` | Agent 工作空间未实现/未验收 |
| `docs/collab-center/README.md` | 协作中心受阻与部分完成 |
| `docs/personal-hub/15-development-plan.md` | Personal Hub P1–P8 阶段状态 |
