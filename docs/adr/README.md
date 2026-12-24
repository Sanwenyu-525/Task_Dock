# 架构决策记录（ADR）索引

| 项目 | 内容 |
|---|---|
| 文档状态 | Active（本索引；ADR 决策状态以各正文为准） |
| 文档类型 | Architecture Decision Index |
| 责任模块 | 全项目架构 |
| 维护角色 | 架构治理负责人 |
| 最后更新 | 2026-12-06 |
| 最后源码核对 | 未核对（本轮只核对 ADR 正文状态与索引路径） |
| 核对基准 | 未核对（文档治理基线 `main@e06183d`；未重新验证 ADR 实现事实） |
| 适用范围 | Shared |
| 事实依据 | `docs/adr/*.md` 正文、`docs/personal-hub/adr/*.md` 正文、索引路径存在性核对 |
| 替代关系 | 无 |

> **命名空间**：本索引主体是 `docs/adr/` 下的全局 ADR。`docs/personal-hub/adr/` 另有 Personal Hub 专题 ADR；两套编号独立，引用时必须带目录作用域，禁止跨目录按编号混用。

---

## 为什么要 ADR

ADR 记录"为什么这样决策"，让未来 Agent 理解取舍、避免反复推翻。ADR 一旦记录不轻易删除；推翻旧决策时保留原记录并说明原因（新 ADR 标注 Supersedes）。

## 全局 ADR（docs/adr）

### 历史基线

| 编号 | 标题 | 路径 |
|---|---|---|
| 0001 | 确定性命令短语 | [0001-deterministic-command-phrases.md](0001-deterministic-command-phrases.md)（正文未标注决策状态） |
| 0001–0007 | Personal Hub 系列（安全优先、本地认证、投屏双栈、Android 栈、服务形态、加密工具链、云信令） | [Personal Hub ADR 索引](../personal-hub/adr/README.md)（作用域独立，非本目录全局 ADR） |

### 全局 ADR 索引

| 编号 | 标题 | 状态 |
|---|---|---|
| [0002](0002-modular-monolith-no-rewrite.md) | 采用模块化单体 + 渐进重构，禁止推倒重写 | Accepted |
| [0003](0003-shared-error-contract.md) | 建立跨端统一错误契约，三端 AppError 归一 | Accepted |
| [0004](0004-migration-redline.md) | 数据库迁移红线：版本/顺序/表结构不变，仅文件化 SQL | Accepted |
| [0005](0005-architecture-guard-phased.md) | 架构守卫三阶段渐进启用，禁大量忽略规则 | Accepted |
| [0006](0006-cqrs-rejected.md) | 当前拒绝 CQRS，仅统计聚合未来评估 | Accepted |
| [0007](0007-remove-build-scheduler.md) | 删除构建调度器，命令直接执行 | Accepted |
| [0008](0008-unified-project-identity-and-creation.md) | 统一项目身份与统一项目创建服务 | Accepted |
| [0009](0009-window-close-behavior-and-tray-recall.md) | 窗口关闭策略（window_close_behavior）与托盘唤回入口 | Accepted |
| [0010](0010-unified-project-context-and-lifecycle-workbench.md) | 统一项目上下文与项目生命周期工作台（ProjectContext + Plan 语义收敛） | Accepted |
| [0011](0011-project-plan-dual-aggregate.md) | Project Root 与 Plan 双聚合及 API 契约（v93 根 revision；第五轮收紧：授权仅首次创建、权限令牌必填、计划 PATCH 不含根字段） | Accepted |
| [0012](0012-clipboard-static-encryption.md) | 剪贴板历史静态加密：DPAPI 封装随机 CEK + 独立备份加密层 | Accepted（分批落地，见 §14） |
| [0013](0013-immersive-workspace-p0.md) | 统一工作台增加沉浸式专业工作空间模式（呈现偏好 + 项目专属导航 + 全局召回） | Accepted（P0、P1、工作空间范围搜索基础版、P2-2 对象级导航、P2-3 五 Profile 双模式五尺寸矩阵已实施；P2-4 Release 未进入；以正文为准） |
| [0014](0014-game-content-object-registry.md) | 游戏内容对象注册表与关系模型（通用注册表 + 类型扩展 + 语义关系；v101 与 M0 已落地） | Accepted（2026-11-26，v101 迁移与前端 M0 已实现；以正文为准） |
| [0015](0015-game-content-cross-domain-links.md) | 游戏内容对象跨域关联：对象↔公共事项 / 已登记资源（v104、W1） | Accepted（2026-11-27，用户指示开始 W1；v104、对象详情入口与真实桌面闭环已完成） |
| [0016](0016-game-content-design-forms.md) | 游戏内容对象三态与机制参数化设计表单（v105、W2） | Accepted（2026-11-27，用户指示继续任务；v105、三态/参数保存与真实桌面闭环已完成） |
| [0017](0017-game-content-implementation-refs.md) | 工程实现引用与 I0/I1 工具定位（W3 轻量切片） | Accepted（部分实现边界，2026-11-27；复用 W1 资源关联，真实桌面见正文 §5） |
| [0018](0018-game-design-versions-impact.md) | 设计版本快照与对象级影响分析（W4a 切片） | Accepted（部分实现边界，2026-11-27；试玩反馈留 W4b，真实桌面见正文 §5） |
| [0019](0019-game-playtest-feedback.md) | 试玩会话、观察与分诊状态机（W4b 切片） | Accepted（2026-11-27；三表、4 个 IPC、追加式观察与分诊状态机，真实桌面见正文 §5） |
| [0020](0020-game-object-test-cases.md) | 对象测试用例与只追加运行（W5a 切片） | Accepted（2026-11-27；两表、4 个 IPC、用例修订与运行快照；验收决定/发布引用留 W5b，真实桌面见正文 §5） |
| [0021](0021-game-acceptance-gate-and-release-refs.md) | 对象级验收决定、质量门禁、豁免与发布引用（W5b 切片） | Accepted（2026-11-28；Rust 26 passed、前端 32 passed、真机主流程与备份往返通过，窄视口限制见正文） |
| [0022](0022-game-agent-handoff-and-delivery.md) | 对象 Agent 交接包、成果回执与独立核验（W6 切片） | Accepted（2026-11-28；v115 三表、5 个 IPC、2 个 Agent operation；自动化检查与定向真机见正文） |
| [0023](0023-game-engine-plugin-ci-execution-boundary.md) | 引擎插件、CI 回执与受控执行的准入边界（W7 预留） | **Proposed / Deferred（仅边界设计，未实现执行器、未建表、未注册 operation）** |
| [0024](0024-capture-attachment-backup.md) | 收集箱图片附件纳入备份：文件清单、校验与可回滚恢复 | **Proposed（2026-11-28，仅方案与迁移计划；未实施）** |
| [0025](0025-blur-collapse-transient-overlay.md) | 失焦收起的工作台临时浮层识别（Snipaste 截图误收起修复 + 编辑组合治理） | Accepted（2026-11-29；实机 Snipaste 交互验证待授权） |
| [0026](0026-atomic-domain-delete-response.md) | 领域物理删除的成功响应与业务原子提交 | Proposed（实现与验证中，未记录用户单独确认） |
| [0027](0027-project-workspace-single-lifecycle-entry.md) | 项目工作空间作为唯一项目生命周期操作入口；项目中枢独立 UI 收敛退役 | Accepted（2026-12-01；部分替代 ADR-0010 的 UI 职责分配；已实现；正文 §13 为历史，§14 为最终整改记录，[验收与证据](../project-hub/11-ADR-0027最终整改与验收-2026-12-04.md)） |
| [0028](0028-external-agent-project-isolation.md) | 外部 Agent 访问 Task Dock：readonly 不越过项目 Grant；任务上下文/ Skill / 发现边界 / Token 配置与权限 UI 收口 | Accepted（2026-12-01；实现与验证状态以正文及 09 台账为准） |
| [0029](0029-visual-workbench-cross-workspace-capability.md) | 可视化工作台作为跨工作空间公共能力：公共 visuals 模块、三种项目身份、Visual Link、Resource Catalog、Agent 接入边界 | **Proposed（待用户确认）**。后续实现与独立验收见[可视化工作台第二轮报告](../visual-workbench/12-第二轮整改验收报告.md)，不视为 ADR 批准。 |
| [0030](0030-shared-graph-canvas.md) | 公共交互画布与业务专属数据/渲染分离 | **Accepted**；实施和验收状态单独记录，不改变 ADR-0029。 |
| [0031](0031-development-lifecycle-trace-and-release.md) | 开发项目缺失关系采用领域外键，功能验收和软件版本保留历史快照 | **Proposed（实现中，架构批准待确认）** |
| [0032](0032-cli-operation-wakeup.md) | Windows CLI 写入后唤醒桌面读取操作 | **Proposed（已实现，架构批准待确认）** |
| [0033](0033-retire-floating-panel.md) | 完整业务入口统一到大型工作台，主窗承载胶囊、提醒与微件，原生验收隔离桌面 | Accepted（2026-12-05） |
| [0034](0034-mobile-file-delivery.md) | 文件互传的任务身份、完成对账与定向投递兼容边界 | Proposed（可靠性部分已实施，定向投递与删除权限迁移待确认） |
| [0035](0035-windows-mobile-tls-identity.md) | Windows 手机互传 TLS 身份按实例隔离签名密钥并管理其生命周期 | Accepted（2026-12-06） |
| [0036](0036-game-project-production-lifecycle.md) | 游戏项目阶段证据、候选审批、渠道回执和运营反馈回流 | Proposed（已实施，独立架构批准待确认） |
| [0037](0037-capability-assets-backup.md) | Full 携带知识与 Skill 受管原件，Quick 保留记录，外部来源在目标设备手动绑定 | Accepted（2026-12-06） |
| [0038](0038-novel-authoring-lifecycle.md) | 小说选题、研究、企划、修订、交付与渠道反馈的领域交接 | Proposed（2026-12-06） |
| [0039](0039-office-file-preview.md) | 文件工作区在本机排版办公文件，旧 Office 可回退到正文 | Accepted（2026-12-06） |
| [0040](0040-local-file-editors.md) | 文件工作区独立编辑文本、DOCX，磁盘保存由宿主管理 | Accepted（2026-12-06） |
| [0041](0041-windows-single-build-slot.md) | Windows 重型构建仅按物理内存使用率（低于 85%）准入，取消单路名额与手动优先 | Accepted（2026-12-06；2026-12-19 二次修订） |
| [0042](0042-knowledge-managed-delete.md) | 在业务删除事务中登记知识库托管副本，按文件恢复清理 | Proposed（2026-12-06） |
| [0043](0043-windows-archive-publication.md) | Windows ZIP 文件按句柄发布，解压独占最终目录并按创建身份清理 | Proposed（实现已调整，独立架构批准待确认） |
| [0044](0044-windows-new-menu.md) | 目录空白菜单通过 Windows 新建处理程序列出、执行本机注册项目 | Accepted（2026-12-06） |
| [0045](0045-operation-ownership.md) | 工作篮、手机同步与控制面按发起对象校验异步结果，保留换机迁移边界 | Proposed（2026-12-12） |
| [0046](0046-embedded-webview-browser.md) | 工作台内嵌浏览器采用子 WebView2（能力隔离、会话设置键） | Accepted（2026-12-17） |
| [0047](0047-desktop-shell-taskbar-replacement.md) | 桌面壳层：独立自绘 Dock + 开始菜单替换 Windows 任务栏（隐藏任务栏 + AppBar + 四层恢复） | Proposed（2026-12-18；已实现，待原生真机验收） |
| [0048](0048-desktop-shell-full-taskbar.md) | 桌面壳层 v2：三岛（天气 / Dock / 托盘）+ 共享浮层的完整功能任务栏，真实系统指标与操作 | Accepted（2026-12-19，用户确认原型后实施） |
| [0049](0049-desktop-shell-v3-deep-integration.md) | 桌面壳层 v3：稀疏包身份、Radio 真实开关、系统通知镜像、本地日历、自动定位与原生预览 | Accepted（2026-12-19，用户确认 v3 方案后实施） |
| [0048](0048-desktop-layer-workerw-attachment.md) | 桌面层：窗口挂到桌面壁纸层（WorkerW）承载常驻桌面层，应用自管暂停，接管原生图标为单独开关 | Accepted（2026-12-19；P0 骨架已实现，验收状态见模块文档） |

## 战略草案决策（未正式 Accepted，待用户确认）

> **状态更正（2026-11-20，第二轮架构审计）**：本节原名「战略级冻结决策」并把 ADR-A01–A12 标注
> 为「冻结（2026-11-19）」——该表述超出了实际治理状态。用户尚未对这批战略取舍做出最终确认，
> 依第二轮整改要求，它们只是**战略草案**，不得宣称已正式 Accepted。

| 编号 | 标题 | 状态 | 路径 |
|---|---|---|---|
| ADR-A01 – ADR-A12 | TaskDock 定位、Relay 边界、Agent 身份分离、Context 装配、完成判定等 12 条战略约束 | **Proposed（待用户确认）** | [../AGENT_ERA_STRATEGY.md](../AGENT_ERA_STRATEGY.md) §12 |

### 战略草案与正式 ADR 的区分

| | 正式 ADR（0001–0021） | 战略草案（ADR-A01–A12） |
|---|---|---|
| 存放 | `docs/adr/00xx-*.md` 独立条目 | 战略文档 §12 表格 |
| 状态 | 正文标注的 Accepted / Rejected / Superseded（本索引只同步） | Proposed（事实核对已完成，**待产品战略确认**） |
| 约束力 | Accepted 条目作为开发约束；Proposed / Rejected 不作为实现依据 | 在用户确认前仅作方向参考，不得作为验收依据 |
| 转正方式 | — | 用户确认战略方向后，按需逐条拆出 `00xx-*.md` 并标 Accepted |

这 12 条已在战略文档中作为候选约束列出，但尚未拆为独立的 `docs/adr/00xx-*.md` 条目，也未获
用户逐条确认。各条在用户确认且首次需要独立追溯时拆出正式 ADR；若战略方向被调整，应直接修改
战略文档草案而非拆分。

## ADR 模板（新增时使用）

```markdown
# ADR-NNNN-标题
1. 背景
2. 当前问题
3. 决策
4. 备选方案
5. 选择原因
6. 优点
7. 缺点
8. 影响模块
9. 迁移计划
10. 测试要求
11. 回滚条件
```

重大决策（架构方向、公共接口、数据结构、跨端协议、安全模型）必须写 ADR；普通代码改动不写。

## 索引维护规则

1. ADR 正文是决策状态的唯一事实源；索引只同步摘要，不自行把 Proposed 改成 Accepted，也不自行降级 Accepted。
2. 新增、删除或替代 ADR 时必须同时更新本索引；索引路径必须真实存在。
3. 全局 ADR 和 Personal Hub ADR 分属两个目录命名空间，编号可以重复，引用必须带目录作用域。
4. 已归档/被替代的 ADR 保留原文件与编号，不重编号、不删除历史；由新 ADR 在正文中声明 Supersedes 关系。
5. 只有用户确认的决策才能进入 Accepted；Agent 不得根据实现存在反推用户批准。
