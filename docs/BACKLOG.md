# Task Dock 长期待办清单

> 长期「还没做什么」只在这里登记。
> 功能状态事实源仍是 [`src/lib/featureCatalog.ts`](../src/lib/featureCatalog.ts) 与 [ROADMAP](ROADMAP.md)；
> 「代码已改、等验收」不进本表，见 [待验收队列](acceptance/待验收队列.md)。
>
> **最后核对 2026-12-14**。核对方式：用 `featureCatalog` 实测计数 + 抽查小说/项目空间/漫剧代码。未运行的测试不作为通过证据。

## 一句话现状

官方目录 62 项里 **29 项未完成**（24 部分实现 + 5 待开发）。按各模块自己的登记表展开，另有约 **60 项零实现**（去重前，集中在文件工作区、能力中心、Personal Hub）。

但比「没做」更大的一笔账是「没验」：**52 项未验证**，文件工作区 PASS 为 0。两笔账不要混算——本表只记前者。

---

## 1. 官方目录未完成 24 项（部分实现）

### P0（6 项，日常主链路）

| ID | 功能 | 真正还缺什么 |
|---|---|---|
| `core.scenario-workspace` | 场景工作区 | 「退出场景」回收本次启动的应用；场景专属设置与任务关联；多显示器/DPI/前台争用真机 |
| `core.dev-workbench` | 开发工作台 | Git 最近提交列表；测试与构建结果归集（须真实执行记录，不用 Agent 文案）；P1 截图批注→已有研发事项与 Agent 修复→真实截图及测试证据回传闭环 |
| `core.workspace-restore` | 工作现场恢复 | 浏览器多标签、文档内进度/滚动、恢复前预览与逐项勾选；窗口几何真机 |
| `core.smart-reminders` | 智能日程提醒 | 节假日/调休按设计不接；双主题、窄窗、系统通知真机走查 |
| `core.app-launcher` | 应用启动与窗口切换 | L3「打开工作区」逐项核验、L4 以 Codex 为主、同应用多窗口无法精确锁定、未登记应用不进搜索 |
| `workbench.projects` | 专业项目工作空间 | 布局排布/隐藏编辑入口；项目进度与健康度字段；跨设备同步与交接包；真机宽度/DPI |

### P1（15 项）

| ID | 功能 | 真正还缺什么 |
|---|---|---|
| `create.novel` | 小说创作工作台 | **缺口已重写**：AI 创作辅助、跨媒介 IP 转换、长篇原生性能基线。其余见 §4 过期点；P0 普通批注桌面/移动双向自动同步（离线重试、仅真实冲突需处理）及 AI 定位修订、差异验收与批注追踪闭环；P1 改稿影响分析（人物、时间线、伏笔及后续章节）；P2 创作资料证据化自动维护建议（正式设定保留作者审核） |
| `create.game` | 游戏开发工作台 | GDD、资源库与版本、构建执行器与 CI、缺陷全生命周期、引擎跳转、运营数据接入 |
| `create.ai-comic` | AI 漫剧工作台 | AI 图像/视频生成管线（unavailable）、视频内嵌播放与时间线、像素差异比较、制作看板 |
| `core.file-shelf` | 文件暂存架 | 真机拖入复验；暂存架侧看不到「被哪个场景占用」 |
| `core.one-click-workflow` | 一键工作流 | LiveExecutor 无自动化测试；窗口跳转与现场恢复联动真机 |
| `core.notification-aggregation` | 智能通知聚合 | 跨来源统一收件箱、逐条优先级、摘要视图、按来源筛选与频率控制 |
| `core.global-search` | 全局搜索 | 已发现但未登记的应用不可搜；FTS5 在万级数据达标前不引入 |
| `life.purchases` | 生活购买记录与票据 | 双设备同步端到端、票据上传下载真机、桌面/移动真机、正式包验收 |
| `agent.codex-app-server` | Codex App Server 接入 | app-server stdio JSON-RPC（线程恢复、中断回合）、完整事件流、App/CLI 来源区分 |
| `agent.zcode-integration` | ZCode 官方 Hooks | 真实 ZCode 会话事件端到端（需安装后新开会话） |
| `agent.execution-timeline` | Agent 执行时间轴 | 按 `agent_run` 可视化、运行时长统计、轮次内步骤展开 |
| `agent.mcp-server` | Agent MCP Server | 真实客户端联调、长稳/并发/性能、桌面真机、写入本轮不开放、审计清理无调度入口 |
| `mobile.companion` | 移动端伴随应用 | WorkManager 后台同步、项目同步与跨设备接续、iOS、墓碑日志清理、TLS v2 真机 |
| `security.secure-vault` | 安全保险箱 | P1 Gate 12 条真机/性能未过；备份只有空库导入，缺合并/覆盖；P2/P3 见模块文档 |
| `ux.help-center` | 帮助与教程中心 | 正文语义漂移无自动检测、2 篇 draft 待人工核对、1 篇待转 verified、真实 WebView2 走查 |

### P2（3 项）

| ID | 功能 | 真正还缺什么 |
|---|---|---|
| `core.life-routines` | 生活例行事项 | 今日待办视图、打卡与连续记录、历史与延后、自定义分类 |
| `eco.i18n` | 多语言 i18n | 向导/任务编辑/工作流/剪贴板详情等页面仍有硬编码中文；深层空态与动态拼接 |
| `eco.widgets` | 桌面微件库 | 多显示器插拔、100–200% DPI、重启恢复真机；微件注册机制未开放 |

---

## 2. 零实现 5 项（一行代码都还没有）

| ID | 功能 | 结论 |
|---|---|---|
| `agent.builtin` | 内置 Agent：目标推进与任务接续 | 无执行循环。行动中心/MCP/开发工作台只是观测与读写，不等于内置 Agent |
| `agent.relay` | Relay Agent 集成 | 只有 2026-11-14 预研文档，无协议、无服务端、无连接器。**不得把 MCP 冒充 Relay** |
| `eco.plugins` | 第三方插件与沙箱 | 插件清单、沙箱、安装流程全无；设计先行 |
| `eco.sync` | WebDAV / 文件同步 | 无客户端；默认永不开启，凭据不入日志 |
| `eco.cross-platform` | macOS / Linux 适配 | 仅预留平台抽象：Vibrancy、AppIndicator、剪贴板平台层 |

---

## 3. 模块级未开工（按模块一行）

| 模块 | 未开工/未接线 | 明细源 |
|---|---|---|
| 文件工作区 | 登记 63 项、PASS 0；12 项 `PLANNED`：筛选预设、文件颜色与标签、变更时间线、文件自动化、大文件分析、相似图片、项目目录角色、收藏集、文件关系、安全文件属性修改、外接设备安全弹出、可选 Windows Shell 原生菜单 | [需求台账](features/files-workspace.md) |
| 项目中枢 | 12 阶段中 8 个部分完成；S8 局部修订/版本 diff 回滚未接线，S11 多计划版本 UI 待 API | [迭代计划](project-hub/07-迭代计划.md) |
| 能力中心 | P2 七类：PDF/DOCX 解析、向量与混合检索、MCP HTTP、Resources/Prompts、Agent 配置改写、移动端编辑、工作流直连能力 | [功能矩阵](ai-capability-center/功能矩阵.md) |
| 安全保险箱 | P2 生物识别/移动端/端到端同步 3 项，P3 凭据租约/自动填充/到期提醒 3 项 | [保险箱](features/secure-vault/README.md) |
| 移动端 | 后台同步、项目同步、iOS、墓碑清理 | [后台同步设计](mobile/11-background-sync-design.md) |
| 开发效率中枢 | DE-5 复现包、DE-6 环境监控、PW-6 游戏闭环、PW-8 跨项目产出关系 | [任务矩阵](efficiency-hub/TASK_MATRIX.md) |
| Personal Hub | P4 WebRTC、P5 强制认证、P6 屏幕采集与输入控制（阻塞于 P5）、P7 撤销审计、P8 安全回归 | [开发计划](personal-hub/15-development-plan.md) |
| Agent 工作空间 | REST 远程访问、向量/混合检索、MCP HTTP | [开发进度](agent-workspace/development-progress.md) |
| 协作中心 | CLI / REST 对等接入受阻 | [协作中心](collab-center/03-功能矩阵.md) |

---

## 4. 已核实的文档过期点（改目录前先看这里）

1. **`create.novel` 的缺口描述基本失效**。2026-12-14 抽查确认已落地：场景规划（`ScenePlanningPanel`）、大纲进度（`OutlineProgressPanel`）、时间线（`TimelinePanel`）、人物弧光（`CharacterArcPanel`）、版本记录（`novel_revisions.rs`）、伏笔/线索（`novel_arcs_threads.rs`）、导入导出（`novel_exports.rs`、`NovelImportPlanDialog`）、全文搜索（`NovelTextSearchDialog`）、出版与交付（`PublishOverviewPanel`）。
2. **`workbench.projects` 与 [ROADMAP](ROADMAP.md) 自相矛盾**：目录写「项目级笔记、Agent 会话、产物关联未接入」，ROADMAP v69 记录已接入后端并接上布局、进度卡与资源卡。需负责人确认后统一。
3. **`create.ai-comic` 同理**：目录仍写「素材版本比较缺失」，2026-11-23/24 已补齐预览、同镜头比较、参考图与派生统计。
4. **计数本身没有过期**：2026-12-14 实测 62 = 33 implemented + 24 partial + 5 planned，verified 10 / unverified 52，与 ROADMAP 计数行一致。过期的是文字描述，不是数字。
5. **文件工作区有三套互不换算的计数，别混用**：需求台账 63 项（32 TESTING / 19 PARTIAL / 12 PLANNED，PASS 0）；验收矩阵 62 项（13 PARTIAL / 35 NOT EXECUTED / 14 NOT IMPLEMENTED）；旧汇总报告写 51 项。三者分别是「功能状态」「验收状态」「旧快照」，不能相加也不能互相覆盖。
   - 2026-12-14 已修正需求台账自身的三处不同步：`FW-SEARCH-004` 漏出 TESTING 列表、`FW-UNDO-001` / `FW-VIEW-001` 小节是 PARTIAL 却被列进 PLANNED、总数与优先级仍停在 62。现为 63 / 23-26-14 / 32-19-12。
   - **验收矩阵按决策保持 62 项**（2026-12-14 确认），不为 `FW-SEARCH-004` 单列验收项。验收项与功能项不是一一对应，两表不必对齐。
6. 原 `PRODUCT_BACKLOG_SUMMARY.md`（2026-11-24 基线）已并入本文件；其 §4.10「小说第二阶段至第五阶段均未开始」作废。

> 上述条目不直接改 `featureCatalog*.ts`：`featureCatalogCore.ts` 当前有其他会话的在途改动，等目录负责人统一处理。

---

## 5. 排期建议

| 优先级 | 先做 | 理由 |
|---|---|---|
| P0 | 6 项 P0 部分实现收口 | 都是日常主链路，底座已有，补齐成本低于新功能 |
| P1 | 先冻结协议与审批模型（内置 Agent、Relay），再做小说 AI 辅助、游戏资源与构建、漫剧生成 | 协议没冻就写实现，必然返工；不做假入口 |
| P2 | 插件、WebDAV、跨平台、微件注册、保险箱 P2/P3 | 生态型能力，前置依赖多 |
| 暂不排期 | Personal Hub P4–P8、iOS、跨设备项目同步 | 安全门槛高或依赖外部条件；P6 必须等 P5 通过 |

---

## 6. 相关文档

| 想知道 | 去哪 |
|---|---|
| 官方 62 项目录与逐条缺口 | [ROADMAP](ROADMAP.md)（由 `featureCatalog` 派生） |
| 哪些已改待验收 | [待验收队列](acceptance/待验收队列.md) |
| 产品级能力判断与立项建议（23 项，P1/P2/P3） | [产品能力评估](acceptance/product-capability-assessment-2026-12.md) |
| 工程审计与回归证据 | [全模块审计](acceptance/full-project-audit-2026-12.md) |
| 规划中心页面的数据语义 | [路线图与协作](roadmap/planning-center.md) |
| 架构重构（Phase 3 冻结中） | [执行预案](refactoring/PHASE3_EXECUTION_PLAN.md)、[重构路线图](refactoring/REFACTOR_ROADMAP.md) |
| 开发效率中枢模块路线 | [模块路线图](developer-efficiency/ROADMAP.md) |

---

## 7. 维护规则

- 只在**状态变化**时改本表：某项从 partial→implemented、planned→有代码、或新增缺口，就地更新那一行，不追加重述。
- 不写过程日志、不写测试轮次、不写「已修但未验」——后者进 [待验收队列](acceptance/待验收队列.md)。
- 数字以 `featureCatalog` 实测为准；改文字描述前先跑一次计数，避免手改数字与目录脱节。
- 本表不重复模块设计：模块细节留在模块目录，本表只留链接与一句话现状。