# 项目工作空间（Project Workspace）

> 状态：P0 数据模型/窗口/入口 + 第三轮可靠性整改已完成（2026-11-13）；
> 创作工作台 A 阶段「小说项目类型接入」已完成（2026-11-15，迁移 v57）。
> 本文定义概念边界、能力声明、跨窗口/活跃项目一致性规则与当前可用范围；
> 实现与验收证据见 `tmp/acceptance/project-workspace/report.md`、
> `tmp/acceptance/novel-project/report.md`，统一任务矩阵见
> `docs/efficiency-hub/TASK_MATRIX.md`。

## 1. 为什么需要独立概念

Task Dock 已有三类容易与「项目」混淆的对象，本功能不替换、不合并它们：

| 现有概念 | 语义 | 生命周期 | 与本功能的关系 |
|---|---|---|---|
| `dev_projects` | 单个代码仓库目录的登记（Git 摘要来源） | 用户显式登记；删除只删登记 | 「开发」型工作空间可**弱引用**一个 `dev_projects.id`，复用 Git 探测与开发工作台 |
| `scenarios` | 一组应用 / URL / 文件夹的启动清单，可软引用工作流或现场快照 | 用户手动启动 | 仍是「环境启动器」；不承载项目状态、事项、产物 |
| `workspace_snapshots` | 某一刻窗口 / 导航现场的捕获与恢复 | 可恢复、可清理 | 仍是「现场快照」；可作为项目工作流的一个步骤，但不是项目本身 |
| **Project Workspace（本功能）** | 跨工具的长期工作容器：类型、根目录引用、事项/阶段、关联任务、开发项目链接 | 用户创建/归档/删除；**永不移动或删除外部文件** | 以弱引用串联上述对象，不复制它们的实现 |

设计原则：

- **不重造**资源管理器、IDE、Agent 客户端或视频编辑器；只做跨工具的项目状态、切换、交接与复盘。
- 项目数据独立存储；未归属任何项目的旧数据（任务、暂存、现场、开发项目）保持原路径可用。
- 删除工作空间只删除登记与本地元数据，不删除仓库、文件、任务或开发项目。
- 根目录、关联开发项目、关联任务都是**弱引用**：目标消失时如实显示失效，不静默清理。

> **2026-11-20 项目身份收敛补充**：`workspace_projects` 成为唯一项目根；规划中心的
> `planning_projects` 只作为计划容器。新建工作空间项目会同时创建初始计划；删除项目除原有登记、
> 实例、事项与任务关联外，还会删除该项目下的计划容器/功能/步骤/历史（这是计划属于项目根的必然
> 结果）。任务、知识库、Skill、MCP、共享能力与外部文件仍**不删除**，只解除关联。
> 规划中心的 `planning_delete_project` 只删除计划并在「最后一个计划」时拒绝，不再等同删除项目；
> 删除整个项目请使用本工作空间的删除入口。

## 2. 数据模型（迁移 v49；v57 扩展类型，v58 增加小说卷/章）

| 表 | 作用 | 关键约束 |
|---|---|---|
| `workspace_projects` | 工作空间主记录 | `kind` CHECK 限定 `development / game / ai_comic / general / novel`（v57 起五值）；`status` 限定 `active / archived`；`root_path` 可空、只登记不写入 |
| `workspace_instances` | 每个项目一份窗口状态 | `project_id` 主键 + 级联删除；`active_module`、`layout_json`、`last_opened_at` |
| `workspace_items` | 通用事项/阶段节点（集数、镜头、角色、构建、测试、问题…） | 自引用 `parent_id`；`status` CHECK；`metadata_json` 只存 JSON 对象 |
| `workspace_task_links` | 项目 ↔ 现有任务的多对多弱关联 | 两端外键级联；只存关联，不复制任务内容 |
| `workspace_resource_links` | 五类项目共用的笔记 / Agent 会话 / 外部产物关联（v69） | 项目外键级联；资源目标为弱引用，目标失效仍保留关联；同项目/类型/目标唯一 |
| `shelf_project_links` | 暂存条目 ↔ 项目弱关联（v51） | 两端外键级联；只存关联 |
| `novel_volumes` | 小说卷（B1，v58） | `project_id` 级联删除；`sort_order` 控制卷内顺序 |
| `novel_chapters` | 小说章与正文（B1，v58） | `project_id`、`volume_id`（可空=未分卷）均级联；正文为 `TEXT`，`word_count` 由保存时更新 |
| `novel_characters` / `novel_character_relations` | 全局人物档案与有向关系（B2，v59） | `project_id` 级联；关系两端指向人物并级联；同一对人物 + 关系类型唯一 |
| `novel_worldview_entries` | 全局设定库（地点/势力/事件/道具/能力/自定义，B2，v59） | `project_id` 级联；`kind` 由命令层白名单校验；标签为 JSON 数组文本 |
| `novel_entity_refs` | 人物/设定 ↔ 章节的多态引用（B2，v59；v95 扩展） | `project_id` 级联；`chapter_id` 级联；`(project_id, entity_type, entity_id, chapter_id)` 唯一；v95 增加 `appearance_type`（人物出现类型，CHECK 白名单）与 `sort_order`（章节内顺序）；`entity_id` 归属由命令层校验 |

不做的事：

- 不新增文件托管目录；根目录与产物路径只作引用。
- 不引入第二套任务系统；任务仍由 `tasks` 管理。
- 不实现游戏/漫画专用流水线（分镜生成、资源打包、引擎构建）；小说只实现**纯文本**
  正文与卷→章树（B1），不实现富文本/Markdown、版本历史与 AI 生成；人物/世界观已于 B2
  接入，2026-11-23 补齐章节资料后登记为 `available`，AI 生成仍为 `planned`。
  （「人物/世界观未实现」为 B1 阶段历史口径，当前状态见 §17。）

> 版本口径：本节标题的「迁移 v49；v57 扩展类型，v58 增加小说卷/章」是小说功能引入时的
> 历史版本，上表只列与本主题相关的表。当前数据库迁移头以 `src-tauri/src/db/mod.rs` 的注册
> 序列为准（2026-11-23 已读到 v97：小说章节资料占 v95，小说概览设置占 v97，v96 归属漫剧）；
> 小说两轮都只追加新迁移，未改任何已发布迁移。

## 3. 能力声明与「诚实可用」

能力注册表是静态元数据，不是权限系统：

```ts
type WorkspaceCapabilityState = "available" | "limited" | "planned" | "unavailable";
```

规则：

1. 只有真实调用链已接通、失败可解释的能力才标记 `available`；
2. 只有部分路径可用（如需人工步骤、只读、仅特定类型）标记 `limited` 并写明降级方式；
3. 未实现的能力必须标记 `planned`，UI 不得给出可点击的假入口；
4. 外部依赖缺失（Git 不存在、目录失效、视频工具未安装）是运行时降级，不改变静态状态。

**基础 Profile ≠ 完整专业业务闭环。** 当前五种类型的导航标题、首页卡片与能力声明确实不同，
并且 `available` 能力都有真实调用链（项目/事项/任务关联/开发项目/Git/Agent 快照），但：

- 游戏类型没有资源索引、构建/测试登记、引擎跳转；
- AI 漫剧（2026-11-23 更正）：已有剧集与剧本、分镜（排序）、角色与场景档案、素材版本与采用，
  镜头↔素材统一为素材版本 `shot_id`；仍缺 AI 生成管线（`comic.generate` unavailable）、
  视频内嵌播放与时间线、像素差异比较；
- 小说类型（B1，2026-11-16）已有纯文本正文与卷→章树（`novel.manuscript` available）；
  人物档案与世界观已于 B2 接入并登记为 `limited`（部分路径可用，降级说明见能力清单）；
  AI 创作辅助仍为 `planned`，不可调用；也没有 Markdown/富文本、版本历史与导出；
- `core.layout` 为 `available`（2026-11-17 起，见 §13.1）：解析器支持 `moduleOrder`/
  `hiddenModules`，项目页「布局」编辑器提供一级分组排序、组内模块排序与子模块显隐
  （见 §14.3）。原文「只有当前模块写回、没有排序/隐藏入口」为 2026-11-15 阶段口径。

## 4. 三层入口

| 层 | 入口 | 行为 |
|---|---|---|
| 1 胶囊 | 轨道顶部肩部的项目按钮（注册中心 `workspace` 入口，可隐藏） | 打开/唤醒唯一大型工作台（U0 起为工作台首页），不展开面板、不改变胶囊几何 |
| 2 完整面板 | 左侧导航「工作空间」页 | 项目列表、创建/切换、打开统一工作台项目页 |
| 3 统一工作台 | 独立 WebView 窗口 `workspace` | 普通装饰、任务栏可见、可缩放/最大化、非置顶、记忆几何；承载全部完整功能页（任务/Agent/开发/项目/收集/剪贴板/…/设置）；关闭不影响胶囊 |

统一工作台不是主窗口的放大版：不挂载 `App.tsx`，不启动主窗口的全局轮询、贴边吸附与通知调度；
能力集由 `capabilities/workspace.json` 隔离。项目模式只是工作台的一个路由：全局导航始终存在，
中央区域按 Profile 展示项目专业模块（见 [ARCHITECTURE.md](ARCHITECTURE.md)「统一大型工作台」）。

## 5. 兼容与迁移

- 迁移只追加在 `MIGRATIONS` 末尾（v49…v58），不修改已发布迁移。
- **v58（2026-11-16，B1）**：只新增 `novel_volumes` / `novel_chapters` 两表与三个索引
  （卷/章项目级联、章节可空 `volume_id`、`volume_id` 级联），不改任何既有表与行；
  旧库升级后既有项目、实例、事项、关联与布局 JSON 原样保留。
- **v57（2026-11-15）**：`workspace_projects.kind` 的 CHECK 扩为五值。SQLite 不能原地改
  CHECK，必须重建表；该表被 `workspace_instances / workspace_items / workspace_task_links /
  shelf_project_links` 四张表以 `ON DELETE CASCADE` 引用，迁移器又在事务内执行、事务内不能
  关闭 `PRAGMA foreign_keys`。因此 v57 在**同一个事务**里：暂存五张表整行到 TEMP 表 →
  按依赖逆序删除四张依赖表 → 重建父表并复制全部列 → 重建依赖表与索引 →
  回填数据（事项先 `parent_id=NULL` 插入，再一次性回填父子关系）→
  用 scoped `PRAGMA foreign_key_check` + `EXCEPT` 逐行比对做迁移自检，任一不满足即
  CHECK 报错、整体回滚到 v56。迁移前后保留项目 ID/名称/类型/状态/根目录/dev 弱引用/
  备注/创建更新时间、窗口实例与布局 JSON、事项父子关系与排序、metadata_json、
  任务关联、暂存关联；不删除旧数据再重建。
- 新表全部注册到 `BACKUP_TABLES`；恢复顺序：项目 → 实例 → 事项 → 任务关联；
  小说按 项目 → 卷 → 章 插入（v58，章节的 `volume_id` 可为空）。
  备份不按 `kind` 过滤，`novel` 项目与其它四种类型走同一套往返流程，正文原文全量保存。
- 新设置键：`workspace_active_project`（字符串，空 = 未设置）、
  `workspace_window_rect`（JSON 对象，窗口自管几何，不进入前端 Settings 快照）。
- U0 新增工作台外壳布局键：`workbench_layout`（版本化 JSON：上次路由/项目/右栏显隐/分栏宽度；
  缺失或损坏回默认，不迁移、不清空 `navigation_layout` 或项目 `layout_json`）。
- 旧数据不迁移、不重新归属：没有项目时，任务/收集箱/暂存架/开发工作台按原路径工作。
- `dev_projects` 与 `workspace_projects` 不是同一张表；开发工作空间只保存
  `dev_project_id` 弱引用，删除任一方向都不级联删除另一方。

## 6. 失败与边界

- 根目录不存在：显示「目录失效」，不自动删除、不自动重建。
- 关联任务/开发项目不存在：显示失效徽标，保留原 ID 以支持恢复。
- 窗口几何越界：恢复时收敛到目标显示器工作区；显示器消失时回落主显示器。
- 文件操作：本功能只登记路径，不移动、不覆盖、不删除任何外部文件。
- 未执行的原生窗口/DPI/多显示器验收必须标注「未验证」，不能用浏览器预览替代。

## 6.1 跨窗口「打开开发工作台」协议（P0-A）

> U0 起（2026-11-14）：工作台项目页与开发工作台在同一窗口内，项目页直接写
> `workbench_current_project` 后走本窗口路由（失败回滚），不再需要跨窗口请求。
> 下面这套请求/回执协议保留给旧调用方与历史记录；当前前端已无调用方。

代码：`src/lib/mainWindowNavigation.ts`、`src/workspace/devNavRequest.ts`、
`src-tauri/src/project_workspace_window.rs`、`src/App.tsx`。

1. **请求编号由工作空间窗口在 `invoke` 之前生成并登记**（`requestId` 随命令传入）。
   主窗口的回执可能先于命令响应到达，若等返回值才知道编号，早到的回执会被丢弃 →
   假超时。Rust 仍保留单调计数器作为未传编号时的兼容回退。
2. 回执状态为 `pending | succeeded | cancelled | failed`；`pending` **不是终态**：
   主窗口被未保存草稿拦截时先回 pending，用户确认/取消后必须再回一条最终回执。
   工作空间窗口据此展示「尚未进入 / 已取消 / 失败」，不会把 pending 显示成成功。
3. 主窗口事务按顺序执行：唤醒 → 退出胶囊（既有 undock）→ 切回完整模式 → 预检门禁 →
   提交 `workbench_current_project` → 切页 → 校验标签 → 聚焦。
   **开发项目上下文只在导航事务里提交**，Rust 命令不再提前写。
4. 已知有未保存草稿时**完全不写上下文**（不依赖回滚是否成功）；预检后才发现草稿则回滚。
   提交后切页失败、标签未生效都会回滚并报失败。
5. 并发：同一主窗口串行执行；新请求取代仍 pending 的旧请求，旧事务回 cancelled、
   不覆盖新结果；重复回执只处理一次；迟到回执只在没有新请求时修正展示（标记迟到）。
6. 超时只针对「仍在等待首个结果」的请求；收到 pending 后不再触发首个结果超时。
7. 主窗口不存在 / 事件发送失败：直接失败，不写上下文、不返回「已受理」。

## 6.2 活跃项目写入所有权（P0-B）

代码：`src-tauri/src/commands/project_workspace.rs`、`src/workspace/activeProjectWriter.ts`、
`src/workspace/WorkspaceApp.tsx`、`src-tauri/src/project_workspace_window.rs`。

- **项目选择拥有活跃项目**：`workspace_active_project` 只由显式选择/创建/删除回退/
  跨窗口「打开某项目」写入。
- `workspace_instance_save` **只更新该项目自己的模块与布局**，不再隐式写活跃键
  （旧实现导致「切到 B 后，A 的延迟模块保存把活跃项目改回 A」）。
- 前端写入统一走串行合并队列：快速 A→B、A→B→A 时最后一次选择必然最后落库；
  旧写入失败不阻塞新选择，且被取代的失败不提示用户。
- 删除当前项目后把回退选择写回设置；重启恢复时若活跃 ID 无效则落到第一个项目并回写。
- 打开专业窗口：先校验项目存在，**窗口创建/显示成功后**才写活跃项目。
- 无效/已删除项目 ID 被后端拒绝，旧活跃值保持不变。
- 同一项目的模块切换串行保存，保留 `moduleOrder`/`hiddenModules`，最后一次点击生效；
  项目切换那一帧不读取旧项目布局（必要时重新读取本项目实例）。

**2026-11-17 后端补强**：`workspace_instance_save` 省略或传 `null` 的 `layoutJson`
表示只保存活动模块，保留原布局；新实例仍默认 `{}`，显式传 `{}` 才清空布局。
项目删除及清除匹配的活跃项目键现在处于同一 SQLite 事务中；任一步失败均回滚，避免
命令报错后项目实际已消失。命令签名与表结构不变，无迁移；Breaking Change: No。

## 6.3 渲染隔离与任务选择器（P1-A / P1-B）

- `scopeWorkspaceContext` 只允许渲染「上下文项目 === 当前选中项目」的数据；
  不一致时按加载中处理（空集合 + 默认布局），不显示上一个项目的事项/关联，
  不给旧项目按钮留入口。写操作仍由数据层按点击时的项目 ID 校验归属。
- 任务选择器 `canLoadMore` 以**服务端返回条数**判断（不是过滤已关联后的可显示条数），
  避免「本页大部分已关联」时错误隐藏后续未关联任务；到达后端 200 条上限时明确提示
  用搜索缩小范围。

## 7. 迭代状态

| 阶段 | 内容 | 状态 |
|---|---|---|
| P0 | 数据模型、项目 CRUD、窗口、三层入口、开发项目复用、旧路径兼容 | 已实现（自动化验证；原生窗口待真机） |
| P0-A | 跨窗口请求/回执、pending 最终态、上下文提交时机、并发/迟到/超时 | 已实现（单测 + Rust 测试） |
| P0-B | 活跃项目写入所有权、串行 latest-wins、删除/恢复落盘 | 已实现（单测 + Rust 测试） |
| P1-A | 首渲染项目隔离、写结果隔离、模块保存串行 | 已实现（父组件切换测试） |
| P1-B | 任务选择器分页与 200 上限提示 | 已实现（hook 测试） |
| P1-C | Profile/Capability 诚实性审计（`core.layout` 降为 limited） | 已实现（契约测试）；历史状态，当前 `core.layout` 已升为 `available`（见 §13.1 / §14.2） |
| A1 | 小说项目类型接入：v57 迁移、Rust 类型/命令复用、Profile/图标/首页、备份往返 | 已实现（2026-11-16 复跑：Rust 3/3、Vitest 16/16、`tsc --noEmit` 通过；原生窗口未逐项走查） |
| B1 | 小说正文与章节：v58 卷/章表、章节 CRUD/自动保存/字数、正文模块 UI、备份往返 | 已实现（2026-11-16 第一轮：Rust 5/5、Vitest 16+4；同日第二轮：串行保存/离开守卫/归档只读/后端 kind+status 门禁，前端 26/26） |
| P1 | 游戏/漫画阶段模板、产物版本与采用状态、工作流 I/O 跟踪 | 未开始 |
| P1 | 跨项目复盘的统一验收视图、文件缩略图/预览 | 未开始 |
| P2 | 移动端只读镜像或远程项目视图 | 未开始 |
| P2 | `list_tasks` 返回 total/next 分页元数据 | 未开始 |

## 8. 验证边界

- 自动化：Vitest（导航事务、请求状态机、活跃项目队列、上下文隔离、分页、布局/Profile 契约）
  与 Rust（命令归属、活跃项目无副作用、ack 状态、几何收敛）；A 阶段追加
  `workspaceProfiles.test.ts`（五种 Profile/能力/旧布局）与 Rust
  `v57_novel_kind_migration_preserves_workspace_rows_and_fk_integrity`、
  `novel_project_supports_crud_status_instance_items_and_task_links`、
  `novel_workspace_project_roundtrips_in_full_and_quick_backup`。
  2026-11-16 复跑结果：上述 3 个 Rust 测试 3 passed / 0 failed；
  `vitest run src/workspace/workspaceProfiles.test.ts` 16 passed；
  `tsc --noEmit` 退出码 0。证据见 `tmp/acceptance/novel-project/report.md`。
- 原生：Windows 真机上的窗口打开/关闭、DPI、多显示器、胶囊内发起导航、草稿确认/取消、
  关闭专业窗口后回执——本轮**未执行**，报告中标为未验证。

## 9. U0 统一工作台（2026-11-14）

- **唯一宿主**：`workspace` 窗口从「项目专用窗口」升级为唯一大型完整工作台；仍沿用原
  label、创建命令、`workspace_window_rect` 几何、显示器收敛与关闭语义，没有新增窗口。
- **项目页迁移**：旧 `WorkspaceApp` 的项目内容（概览卡片、事项、任务关联、项目设置、
  开发项目/Git/Agent 卡片）迁入 `src/workbench/ProjectWorkspacePanel.tsx`；窗口顶栏、
  项目列表、创建弹层、主题同步、活跃项目串行写入上移到 `WorkbenchShell`。项目 CRUD
  仍使用原有 `workspace_project_*` 命令，不复制数据模型。
- **无项目可用**：首页、任务、Agent、收集与暂存、剪贴板、应用、工作流、诊断、设置等
  通用功能无需项目；只有项目页与开发项目关联需要项目。
- **同窗口开发工作台**：项目页「在开发工作台打开」先写 `workbench_current_project`，
  再在当前窗口切到开发工作台路由；路由失败（保存中）回滚上下文。跨窗口请求/回执协议
  保留但当前无调用方。
- **导航回执**：`workbench_open_window` / `workbench_take_nav` / `workbench_nav_ack`
  采用「客户端预生成 requestId + 入队 + 事件快路径 + 拉取 + 回执」；`pending` 由工作台内
  草稿确认条收敛为最终结果；12s 无回执按失败提示。
- **布局**：新增 `workbench_layout`（路由/项目/右栏/宽度），与 `navigation_layout`、
  `workspace_instances.layout_json` 正交；旧键不迁移、不清空。
- **Phase D（主窗口收敛）**：主窗口完整模式中开发工作台、项目工作空间、应用、微件、
  手机互传、工作流、历史、规划、帮助、诊断、资源 11 个大型管理页不再挂载第二套面板，
  统一退化为 `WorkbenchHandoff`（功能摘要 + 「在完整工作台中打开」）；点击走
  `workbench_open_window` 并落到对应路由。任务/Agent/行动/剪贴板/收集与暂存属于
  胶囊快捷面，设置是主窗口窗口/外观配置入口，继续保留。导航显隐/排序与 Ctrl+数字
  语义不变。
- **原生验收（2026-11-14，隔离实例，最终二进制）**：胶囊四边停靠/展开收起、胶囊直接
  入口打开工作台、关闭工作台后胶囊继续可用并重开；工作台 19 路由逐页、任务栏
  `WS_EX_APPWINDOW`、最大化/恢复；草稿取消/确认、项目上下文只在确认后提交；Phase D
  9 个入口原生点击与跳转。1180×760 @125% DPI 单屏。
- **仍受限**：多显示器（本机 1 屏）、150%/200% DPI、2K/4K 逐页视觉/键盘走查未验证；
  迁移前性能基线未测（当前仅有迁移后采样）。
- **状态栏磁盘项（2026-11-17）**：状态栏磁盘项改为列出 `resource_snapshot` 枚举到的**全部卷**，
  按盘符稳定排序（`C: 剩余 … · D: 剩余 …`），不再只取 `disks[0]`（数据目录所在主卷）。原因是
  不同窗口/实例的数据目录可能不在同一卷，只显示主卷时两个窗口会分别显示 `C:` 与 `D:`，看起来
  像读到了不同的机器。读不到可用空间的卷（探测超时/未知）保留卷名并显示「暂不可用」，不以 0 冒充；
  窄窗（≤760px）仍按原优先级整项隐藏。磁盘项右侧提供手动刷新按钮：点击复用同一个
  `resource_snapshot`（不新增后端命令），刷新中禁用并旋转图标，失败保留上次读数并弹提示；
  挂载时仍只读一次，无轮询。实现：`WorkbenchShell.tsx` 状态栏与 `workbench.css`、词条
  `workbench.statusDiskUnavailable` / `statusDiskRefresh` / `statusDiskRefreshFailed`（zh/en）；
  测试 `WorkbenchShell.test.tsx` 新增 1 项（三卷排序 + 暂不可用 + 点击刷新）。**未验证**：
  真机多卷（含断连网络盘/可移动盘）状态栏与刷新走查未执行。
- **状态栏「包信息」（2026-11-17）**：底部状态栏在「Agent 会话数 / 磁盘剩余」之后新增可点项
  `构建 {短commit} · {profile} · {构建时间}`，右侧 `v0.5.0` 不变。数据来自新命令
  `app_build_info`（`src-tauri/src/commands/system.rs`）：运行期包元信息（包名 / 版本 / 标识 /
  `流程-架构`）+ 编译期注入的 `build`（短 commit、dirty、Unix 构建时间、debug/release、exe
  路径）；`build` 复用 `build_info()`，与 `performance_diagnostics` 同一实现，不新增第二套溯源，
  也不读写数据库或文件系统。弹窗「包信息」逐项展示字段（含「构建时工作树」三态：干净 / 有未提交
  改动 / 未知），并给出可直接复制的 JSON（`commit / dirty / profile / builtAt.local|iso|unix /
  exe`）；状态栏项另有 `data-build-*` 稳定属性，截图与脚本、Agent 读到的是同一份值。
  **边界**：安装包产物、构建 ID、包含任务属于构建台账（`tmp/integration/builds/<buildId>/build.json`），
  运行时不可得，弹窗只说明去哪查（或开发工作台「构建与验收追溯」面板），不伪造这些字段。
  **降级**：非 Tauri 预览或 IPC 失败时整项不渲染；`commit` 与构建时间都取不到时也不占位；
  窄窗（≤760px）只保留 `构建 {commit}` 短文案，避免把「Agent 会话数 / 磁盘剩余 / 版本号」挤成
  截断（1180 与 400 宽静态 harness 对照：`tmp/visual-check/statusbar-1180.png`、`statusbar-400.png`）。
  实现：`src/workbench/WorkbenchBuildStatus.tsx`（新增，含 `formatBuildStamp` /
  `buildInfoSnapshot`）、`WorkbenchShell.tsx` 页脚一行接入、`workbench.css`、`src/lib/bridge.ts`
  （`AppBuildInfo` + `appBuildInfo()`）、`src-tauri/src/lib.rs` 命令注册、zh/en 词条；
  测试 `src/workbench/WorkbenchBuildStatus.test.tsx`（7 项，含降级与复制一致性）；
  预览 harness 的 IPC mock 补同形夹具（`scripts/make-preview.mjs`）。

## 10. 小说项目类型（A 阶段，2026-11-15）

**目标**：在不新增第二套项目/任务/窗口系统的前提下，让「小说」成为第五种专业 Profile，
为后续正文编辑器、章节/卷、人物设定、世界观与 AI 辅助预留位置。

### 10.1 已实现

| 层 | 内容 |
|---|---|
| 数据库 | v57 迁移：`kind` CHECK 五值；事务内暂存 → 按依赖逆序重建 → 回填 → 自检；`PRAGMA foreign_key_check` 0 违例 |
| Rust | `PROJECT_KINDS` 增加 `novel`；创建/编辑/列表/归档/恢复/设为当前/备注/根目录沿用原命令，没有新增重复 CRUD |
| TypeScript | `WorkspaceKind` 增加 `"novel"`；`WORKSPACE_PROFILES.novel`（标签「小说」、图标 token `book-open`，映射到 `BookOpen`） |
| 导航 | 概览 / 写作事项 / 任务关联 / 项目设置（只使用既有模块 ID；A 阶段历史，2026-11-20 起一级导航合并为五入口，见 §14） |
| 首页 | 小说项目（基本信息）/ 项目简介 / 写作事项 / 任务关联 / 后续创作功能（只列 planned 能力，纯文本无按钮） |
| 能力 | available：`core.project` / `core.items` / `core.taskLinks`；limited：`core.layout`；planned：`novel.manuscript` / `novel.characters` / `novel.worldview` / `novel.aiAssist`（A 阶段历史；当前状态见 §14.2：正文 available、人物/世界观 limited、AI 仍 planned） |
| 入口 | 统一工作台新建/编辑项目类型、项目列表徽标、项目详情类型、项目切换与独立窗口，全部由 Profile 注册中心派生 |
| 备份 | `novel` 项目随 `workspace_projects` 等表完整往返，备份不按 `kind` 过滤 |

### 10.2 尚未实现（后续阶段）

> 本节为 A 阶段（2026-11-15）历史清单：正文/卷章已由 B1 实现，人物/世界观已在 B2 接入
> 并登记为 `limited`；当前状态见 §14.2。以下原文保留，不删除开发历史。

- 小说正文编辑器、富文本/Markdown、自动保存与版本历史（纯文本 + 自动保存已由 B1 实现，
  见 §11；富文本与版本历史仍未实现）；
- 章节/卷管理（A 阶段只用 `workspace_items.stage` 标注；B1 已建模卷→章树与字数统计，
  见 §11）；
- 人物档案与关系、世界观设定集、剧情时间线、伏笔追踪（人物与世界观已于 B2 落盘，
  当前能力状态为 limited，见 §14.2；剧情时间线与伏笔追踪仍未实现）；
- AI 续写/改写/生成、导出（TXT/Markdown/DOCX/PDF）。

本阶段**没有**为上述功能新建数据库表；`workspace_items` 足以承载「写作事项」，
下一阶段再评估是否需要独立章节/人物表（仍按 append-only 迁移追加）。

### 10.3 下一阶段建议（B 阶段）

1. 章节数据模型与编辑器：先做单项目内章节树（标题/字数/状态），复用事项父子关系作为过渡；
2. 人物/世界观条目：同构条目 + 关系表，不引入第二套搜索与第二套任务；
3. AI 辅助前先定义上下文装配与授权边界（沿用 Agent 管线的有界队列、取消与失败语义）；
4. 原生窗口逐页走查：新建/编辑/归档/切换/布局保存/备份恢复，并补齐多显示器与 DPI 场景。

## 11. 小说正文与章节（B1，2026-11-16）

**目标**：在既有 Project Workspace 与 novel Profile 上接入「卷 → 章」两级章节树和纯文本
正文编辑器；不新建项目/任务/窗口系统，不复制 CRUD。

### 11.1 数据与命令

- 迁移 **v58**：`novel_volumes`（id/project_id/title/sort_order/时间）与
  `novel_chapters`（id/project_id/volume_id/title/content/word_count/sort_order/时间）。
  `project_id` 与 `volume_id` 均 `ON DELETE CASCADE`；`volume_id` 为 NULL 表示未分卷。
- Rust 命令（`commands/project_workspace.rs`，IPC 包装 + `lib.rs` 注册）：
  `novel_volume_list/save/delete`、`novel_chapter_list/get/save/save_content/delete`。
  列表只返回章节元信息，正文按章按需读取；正文保存只更新 content/word_count/updated_at。
- 校验：标题 240 字符、正文 8 MiB 且不裁剪首尾空白（缩进/空行属于作者内容）、
  卷与章必须属于同一项目；字数 = 非空白字符数。

### 11.2 前端

- `WorkspaceModuleId` 增加 `manuscript`；`novel` Profile 导航为
  概览 / **正文** / 写作事项 / 任务关联 / 项目设置；旧布局缺少 `manuscript` 时自动补齐。
  （B1 阶段历史顺序；2026-11-20 起展示层合并为 概览 / 正文 / 设定 / 推进 / 项目设置，
  七个模块 ID 不变，见 §14。）
- `novel.manuscript` 从 `planned` 提升为 `available`，`provider` 指向 v58 表与内置纯文本
  编辑器，`action` 指向 `manuscript` 模块；人物/世界观已于 B2 接入并登记为 `limited`，
  AI 创作辅助仍为 `planned` 且不可调用（当前状态见 §14.2）。
- `NovelManuscriptPanel`：左栏卷→章树（新建/重命名/上下移/两步删除确认，未分卷桶），
  右栏 textarea；停止输入约 0.9 秒自动保存，失焦、切换章节/项目与卸载时立即落盘；
  展示本章与全书字数、保存状态；归档项目只读。全部使用现有 `ws-*` 语义 Token。
- 概览新增「开始写作」按钮（真实模块跳转），不产生假入口。

### 11.3 第二轮保存与约束修复（2026-11-16）

- **单章节串行保存**：`NovelManuscriptPanel` 用 `savePromiseRef` 保证同一章同时只有一个
  `novel_chapter_save_content` 在途；保存完成后比较最新草稿，若仍不同则自动补交最新版本。
  `savedRef` 只在成功且仍属同一项目/同一章时推进，旧请求不会回写新状态；失败保留草稿、
  显示“保存失败，可重试”，重试按钮显式触发同一 `flush`。
- **离开前落盘协议**：正文面板通过 `registerFlush` 向 `ProjectWorkspacePanel` 注册异步
  `flush`；切换模块先 await，失败则取消切换。`ProjectWorkspacePanel` 再通过
  `registerProjectLeaveGuard` 向 `WorkbenchShell` 注册项目守卫；顶栏选择器与首页项目入口
  都走异步 `selectProject`，保存失败不换项目、不卸载面板。首页仅在守卫通过后才进入工作台。
- **卸载**：cleanup 不再发裸 IPC，而是调用同一个 `flush`（串行、补交最新草稿、失败经
  `onNotice` 报告）。窗口被强杀/应用关闭无法等待异步 IPC，本轮不改全局关闭协议，
  该限制保留（见验收报告）。
- **归档只读**：`archived` 时新建卷/章、卷章重命名、上下移、删除、正文输入全部禁用，
  事件处理函数仍有防御检查；正在重命名时归档会立即关闭输入框。章节标题仍可点击以阅读
  其他章。归档瞬间的脏稿保留在 textarea 并显示“项目已归档，正文未保存”，恢复进行中后
  可重试保存。
- **后端门禁**：`ensure_novel_project(conn, project_id, require_active)` 统一校验
  `kind = novel`；写入（卷/章保存、正文保存、删除）还要求 `status = active`，读取允许归档。
  只带章节/卷 ID 的命令先解析所属项目再校验，避免先读正文再拒绝；未新增 v59。
- **自动化**：`NovelManuscriptPanel.test.tsx` 扩到 10 个并发/离开/归档用例；Rust 新增
  `novel_commands_enforce_kind_and_archived_read_only` 并补充 8 MiB 上限断言。

### 11.4 明确未做

- Markdown/富文本、版本历史/撤销快照、导入导出、全文搜索、拼写检查；
- 人物档案、世界观、剧情时间线、伏笔追踪、AI 续写/改写（人物/世界观已于 B2 接入，
  状态 `limited`；此条为 B1 阶段口径）；
- 跨卷拖拽移动（B1 只支持同卷内上下移与新建时指定卷）；
- 原生窗口逐页走查（自动化与组件测试已覆盖树读取、正文回填、失焦保存与归档只读）。

### 11.5 第三轮关闭/退出与删除安全（2026-11-16）

- **工作台关闭握手**：新增 `workbenchCloseGuard.ts`，通过 Tauri
  `window.onCloseRequested` 在事件回调内**同步** `preventDefault()`，再 await 工作台已注册的
  正文 `workspaceLeaveGuardRef`；成功置 `allowClose` 后调用 `window.close()`，失败保持窗口、
  保留草稿并 Toast。无正文守卫直接放行；重复关闭只执行一轮 flush；监听安装失败会显示
  “工作台关闭保护未启用”，不再静默。
- **应用退出握手**：Rust `exit_handshake.rs` 提供 requestId 状态机（begin/complete/cancel/wait，
  25ms 轮询、5 秒超时、只接受首个匹配回执）；`lib.rs` 的 `request_exit()` 在
  `agents::shutdown_signal::begin()` **之前** `emit app-before-exit` 并 await 回执。失败/超时会
  回滚 `EXIT_REQUESTED`/`EXIT_READY`、emit `app-exit-blocked` 并直接返回，应用保持可用；
  托盘退出、`quit_app`、`RunEvent::ExitRequested` 统一走该路径。前端
  `createAppExitHandler` 复用同一个正文守卫，保存失败回执 false，同 requestId 只处理一次。
- **删除与自动保存协调**：删除统一走 `DeleteTarget` + 现有 Dialog；当前章属于删除目标时，
  “保存后删除”先 await `flush`（含在途请求与最新补交），失败保留对话框与草稿；“丢弃草稿并
  删除”先 `clearTimer()`、置空选择、`settleInFlight()` 等已发请求结束，再删除。删除 IPC 失败
  恢复选择并显示错误；成功后清理选择/草稿/保存状态并递增 `chapterTokenRef`，旧请求不能写新
  界面。`deleteBusyRef` 防重复点击。
- **删除确认信息**：章节显示名称、本章字数、未保存草稿有/无、不可恢复；卷显示卷名、实际章节
  数、正文总字数、是否正在编辑该卷、未保存草稿有/无、级联删除全部章节与正文。按钮为取消 /
  保存后删除 / 必要时“丢弃草稿并删除”。
- **项目切换防线**：`NovelManuscriptPanel` 的 projectId effect 改为 async：先 await flush，
  失败提示“项目切换已取消：正文尚未保存，已保留当前草稿”并保留旧项目状态；成功才清空并
  `loadTree()`；`projectChangeTokenRef` 防旧结果写新项目。`WorkbenchShell.selectProject` 捕获
  守卫抛错并用 `workbench.projectSwitchSaveFailed` 提示后取消切换。
- **测试**：新增 `WorkbenchShell.selectGuard.test.tsx` 改为**真实 WorkbenchShell + 真实
  ProjectWorkspacePanel + 真实 NovelManuscriptPanel**（项目数据 hook 用 mock），覆盖脏稿等待、
  保存失败保留、无脏稿放行、快速两次选择；新增 closeGuard 5 项、exitGuard 6 项；正文组件
  扩到 21 项。Rust 新增 `exit_handshake` 5 项；既有 `novel` 6 项回归全部通过。前端四文件
  36/36；B1 改动后 `tsc --noEmit` 与 `npm run build` 曾 exit 0，最终全工程 `tsc` 被其他任务
  未完成的 `ActionCenterPanel.tsx` JSX 语法错误阻塞（3 个错误，非本轮文件；见验收报告）。
- **未新增 v59**：删除级联、归档写入门禁、跨项目卷门禁均由 v58 外键 + 既有
  `ensure_novel_project` 覆盖，没有重建旧表。

**明确限制**：工作台关闭门禁仍只在前端 `onCloseRequested` 层实现，Rust
`project_workspace_window.rs` 的 `CloseRequested` 不 `prevent_close`；监听未安装或 WebView
无响应时无法保证保存（2026-12-26 起，WebView 无响应时关闭与退出有 Rust 探测兜底，窗口仍可
关闭、进程仍可退出，见 §11.7）。系统强杀/断电不执行退出握手。应用退出失败只取消退出并提示，未提供
“强制退出（明确丢弃正文）”按钮；用户需先处理保存错误后重新退出。

### 11.6 关闭失效专项（2026-11-19，P0）

现场证据：连续三条 `CLOSE_REQUESTED`、无 `WINDOW_DESTROYED`，窗口不关。根因是三个缺陷叠加，
不是单一按钮问题：

1. **保存 await 永挂**：`flush()` 里的 `await novelChapterSaveContent(...)` 与
   `await savePromiseRef.current` 都没有上限；正文保存 IPC 卡住时，关闭事务永久停在
   `saving`。
2. **守卫无超时、无反馈**：`running=true` 之后再来的 CloseRequested 只同步
   `preventDefault()` 然后静默 return，用户看到的就是「点了没反应」。
3. **标题栏过早解锁**：`win.close()` 的 Promise 只代表请求被受理，旧实现却在它的
   `finally` 里 `setClosing(false)`，于是每 500–600ms 又能再点一次，正好对上日志节奏。

修复（不允许绕过正文保存）：

- **状态机**：`idle → saving → retrying-close → closed`，失败/超时回 `failed` 可重试。
  同一窗口只允许一笔事务；任何未被许可的 CloseRequested 都同步 `preventDefault()`；
  重复请求只记 `CLOSE_GUARD_DUPLICATE` 并并入在途事务。
- **保存等待上限 15s**：超时只停止等待，**不取消、不覆盖**底层保存；原始 Promise 保留，
  下一次点击复用同一笔。文案明确「仍在进行，可继续等待或稍后重试」。
- **受理 ≠ 销毁**：`close()` 返回后进入 `closed` 并保持按钮 disabled；5s 内仍未销毁则
  回 `failed` 并提示重试，避免把「请求受理」当成功。**等待受理本身也有 5s 上限**：
  IPC 回执丢失时不能让界面停在 `retrying-close` 且按钮永远不可用。
- **状态单一来源**：`WorkbenchShell` 通过 `onStateChange` 持有状态，标题栏只渲染
  `closeState`（`saving/retrying/closed` 均 disabled，tooltip 说明「正在保存并关闭工作台」）；
  X 按钮与 Alt+F4 共用同一笔事务。
- **正文链路可定位**：`MANUSCRIPT_FLUSH_STARTED/SKIPPED_CLEAN/WAIT_EXISTING_SAVE` +
  `SAVE_STARTED/COMPLETED/FAILED` + `FLUSH_COMPLETED`，只带章节短 ID、脏稿/在途/归档状态与
  耗时，不记录正文。
- **终端同一条时间线**：新增 `workbench_close_trace`（白名单阶段 + 字段清洗 + 仅工作台窗口
  可调），把前端 `CLOSE_GUARD_*` 与 Rust `CLOSE_REQUESTED / CLOSE_GEOMETRY_* /
  WINDOW_DESTROYED` 写进同一 tracing 流。
- **几何快照与持久化分离**：`CloseRequested` 只在主线程做 O(1) 快照并暂存到内存队列，
  SQLite 写入交给单飞后台线程（latest-wins，写入成功且 revision 未变才清空 pending）；
  关闭最多等 300ms，超时记 `CLOSE_GEOMETRY_PERSIST_DEFERRED` 并放行销毁。几何读取改走
  只读连接池（原先 `get_setting` 与正文写入共用写连接锁）。快速关闭后重开优先读内存快照，
  不会读到过期几何；应用退出改为最多等 2s 的 `CLOSE_GEOMETRY_EXIT_FLUSH`。
- **Rust 不新增 prevent_close**：避免与前端守卫形成双重拦截；主窗口的「关闭=隐藏到托盘」
  行为不迁移到 workspace。
- **可量化的验收**：`node scripts/close-metrics.mjs <终端日志|诊断.jsonl>` 会按 attempt
  串起前后端事件，输出关闭成功率、flush/几何耗时分位值，并直接判定「只有
  `CLOSE_REQUESTED`、无任何后续解释」的旧故障签名（有问题时退出码非 0）。
  场景表见 `docs/WORKSPACE_CLOSE_ACCEPTANCE.md`。

### 11.7 dev server 退出后工作台窗口无法关闭（2026-12-26，P0）

现场证据（诊断 jsonl）：`npm run tauri dev` 的 Vite 进程退出后，工作台加载
`ProjectWorkspacePanel.tsx` 报 `FEATURE_LOAD_FAILED`（Failed to fetch dynamically imported
module），随后 `CLOSE_REQUESTED → CLOSE_GEOMETRY_PERSIST_COMPLETED` 之后再无
`WINDOW_DESTROYED`，反复关闭/Alt+F4 均无反应，只能任务管理器结束进程；退出握手也反复
`APP_EXIT_HANDSHAKE_TIMEOUT`（5 秒后取消退出）同样退不出。

根因两层：

1. Tauri 2 的 Rust 侧（tauri 2.12.5 `manager/window.rs`）在窗口存在
   `tauri://close-requested` 的 JS 监听时，对每次 `CloseRequested` 无条件
   `api.prevent_close()`，放行依赖 JS API 在 handler 返回后调 `destroy()`；而监听注册表
   只在窗口/WebView 销毁时才清理。dev server 退出后错误卡片上的「重新加载页面」把
   WebView 重载到网络错误页（没有任何 JS），旧监听仍留在 Rust 表里 → prevent_close
   永远等不到 destroy，窗口永久无法关闭。
2. `flush_workbench_before_exit` 在 5 秒等不到前端回执时一律取消退出；页面已经不在时
   回执永远不会来，托盘/`quit_app` 退出也永远被取消。

修复（不改正文保存门禁，前端还活着时行为不变）：

- **关闭探测看门狗**：`CloseRequested`（close_window 策略）后 Rust 向工作台发
  `workbench-close-probe {seq}` 并起 2.5s 兜底计时；前端 `workbenchCloseProbe.ts` 收到
  即回执 `workbench_close_probe_ack`（只回序号，原始 invoke，失败静默）。超时没回执 ⇒
  页面 JS 已不在 ⇒ 主线程 `destroy()` 同一句柄的窗口，日志
  `WORKBENCH_CLOSE_FRONTEND_UNRESPONSIVE` + 诊断事件 `frontend-unresponsive`。探测应答
  先于 `installWorkbenchCloseGuard` 安装，避免竞态误伤活着的页面。
- **退出握手存活探测**：`APP_EXIT_HANDSHAKE_TIMEOUT` 后向工作台 WebView `eval` 一段
  一次性脚本（页面回调 `app_exit_probe_ack(seq)`，800ms 上限）。仍能回执 ⇒ 维持原语义
  （保存卡住，取消退出）；无回执 ⇒ 记 `APP_EXIT_HANDSHAKE_SKIPPED
  reason=frontend_unresponsive` 并放行退出——页面已不在时没有可保存的内存正文。
- **测试**：`src/workbench/workbenchCloseProbe.test.ts` 3 项（回执 seq / 非法载荷忽略 /
  IPC 失败不抛）。

## 12. 创作工作台五线（B2 / G1 / C1 / U1 / D1，2026-11-16）

五种专业工作空间**不是五套项目管理系统**：项目容器仍是 `workspace_projects`，事项仍是
`workspace_items`，任务关联仍是 `workspace_task_links`，窗口外壳、导航、右栏、Toast 与
关闭/退出握手全部复用 U0 统一工作台。本轮只给每种类型补上「自己那条生产流程」的内容区。

### 12.1 五线并行的文件所有权（防止五线互相覆盖）

公共外壳文件由**集成负责人独占写入**，五条开发线只读：

```
src/workspace/workspaceProfiles.ts        # Profile / 模块清单 / 能力状态
src/workbench/ProjectWorkspacePanel.tsx   # 模块装配点
src/workbench/WorkbenchShell.tsx           # 窗口外壳与导航门禁
src/lib/bridge.ts                          # 通用 IPC 契约
src-tauri/src/lib.rs                       # generate_handler! 注册
src-tauri/src/commands/mod.rs              # 命令模块声明
src-tauri/src/db/mod.rs                    # MIGRATIONS 追加
src-tauri/src/commands/backup.rs           # BACKUP_TABLES / EXTENDED_TABLES 登记
```

每条线独占自己的领域目录与 Rust 领域文件（一对一）：

| 线 | 前端 | 后端 | 迁移 |
|---|---|---|---|
| A 小说 B2 | `src/workbench/creative/novel/` | `commands/novel_workspace.rs` | v59 |
| B 游戏 G1 | `src/workbench/creative/game/` | `commands/game_workspace.rs` | v60 |
| C 漫剧 C1 | `src/workbench/creative/comic/` | `commands/comic_workspace.rs` | v61 |
| D 通用 U1 | `src/workbench/creative/general/` | `commands/general_workspace.rs` | v62 |
| E 开发 D1 | `src/workbench/creative/development/` | `commands/development_workspace.rs` | v63 |

冻结契约写在 `tmp/acceptance/creative-workspaces-v1/contract.md`（含表名、备份
`restore_order` 分段、命令前缀、验收口径）。

> **2026-11-23 漫剧第二轮口径**：镜头↔素材的唯一正式关联是
> `comic_media_versions.shot_id`；`comic_shots.asset_refs_json` 是历史列（实测存的是
> 文件绝对路径，不是素材版本 ID），只读兼容、不迁移也不清空。实测 `dev-instance` 库
> 32/32 条历史路径都能在同一项目的素材版本 `file_path` 命中，且全部属于同一镜头，
> 因此无需数据迁移即可安全保留。素材/参考图预览统一走 `fs_thumbnail` /
> `fs_read_binary` / `fs_preview_image`，不引入 `asset://` 任意路径访问。

### 12.2 模块注册表：壳层与专业模块的唯一接触面

`ProjectWorkspacePanel` 不再为每种类型写一套 `if (kind === ...)`：通用模块
（概览 / 正文 / 事项 / 关联 / 设置）由壳层自己渲染，其余模块按 `kind` 从注册表取实现。

- `src/workbench/creative/types.ts`：`CreativeModuleId` 并集、`CreativeModuleProps`
  （`projectId / kind / archived / rootPath / rootExists / devProjectId / onNotice / switchModule`）
  与 `CreativeModuleMap`；
- `src/workbench/creative/moduleRegistry.ts`：`kind → CreativeModuleMap` 装配点，
  五条线各自导出 `<DOMAIN>_CREATIVE_MODULES`，此处只做 import + 分桶；
- `src/workbench/creative/CreativeModuleHost.tsx`：按 `kind + moduleId` 找实现，
  **找不到就渲染「该模块尚未接入本轮实现」占位**（`role="status"`），不留空白页、不伪造数据。

模块 ID 并集（同一 ID 可在不同类型下各表其义，注册表按 `kind` 分桶）：

| 类型 | 模块顺序 |
|---|---|
| 小说 | 概览 → 项目管理 → 正文 → 设定（人物 · 世界观）→ 推进（写作事项 · 任务关联）→ 项目设置（展示层九入口；底层模块 ID 见 §14 与 §12.2.1） |
| 游戏 | 概览 → 项目管理 → 制作事项 → 游戏资源 → 构建与测试 → 任务关联 → 设置 |
| AI 漫剧 | 概览 → 项目管理 → 剧集 → 分镜 → 角色与场景 → 素材与产物 → 任务关联 → 设置 |
| 通用 | 概览 → 项目管理 → 阶段与里程碑 → 项目资料 → 事项 → 任务关联 → 设置 |
| 开发 | 概览 → 项目管理 → 开发事项 → 仓库与风险 → Agent 接续 → 构建与验收 → 任务关联 → 设置 |

新增模块 ID 必须同时进入 `WorkspaceModuleId` 与 `isModuleId()`，否则布局持久化会把它当非法值
剔除（`workspaceProfiles.test.ts` 有专项断言锁定这一点）。

#### 12.2.1 公共「项目管理」模块（2026-12-01，ADR-0027）

`projectManagement` 是五种 Profile 共用的公共业务模块，由壳层自己渲染
（在 `ProjectWorkspacePanel` 的 `BUILTIN_MODULES` 中，不交给 `CreativeModuleHost`）：

| 子视图 | 数据来源 | 能力边界 |
|---|---|---|
| 目标与计划 | 项目根目标/描述/目标日期（快照）、`project_goals` 摘要、active plan 与功能看板摘要；编辑复用 `PlanningWorkspace` | 只读摘要 + 复用既有计划编辑器，不建第二套功能存储 |
| 能力与资源 | `project_capability_requirements`、`capability_resource_links`（`projectHubResource*` 五条 bridge） | 真实绑定/解绑/校验；共享资源只解绑不删本体 |
| 交付与验收 | `project_deliverables` 快照读取 | **只读**：当前没有交付物写入 API，不渲染新增/验收按钮 |

同一项目的 `workspace_resource_links`（笔记 / Agent 会话 / 外部产物）仍由
`ProjectResourcesCard` 与项目设置维护，**不并入**能力资源关系。

模块默认位置是概览之后、专业模块之前；`moduleOrder` / `hiddenModules` 与旧布局 JSON
照常生效（旧布局没有该 ID 时由 `resolveModuleOrder` 追加，不会被吞掉）。

### 12.3 能力状态必须诚实（四态闸门不变）

`WORKSPACE_CAPABILITIES` 新增本轮专业能力（`game.projectDetect` / `game.test` /
`comic.scripts` / `comic.review` / `general.templates` / `general.milestones` /
`general.materials` / `general.delivery` / `dev.gitRisk` / `dev.taskHandoff` /
`dev.buildTrace`），初始一律 `planned`：模块渲染出可操作入口、且有真实测试证据后，
才由集成负责人升级为 `available` / `limited`。`canInvokeCapability` 对 `planned` /
`unavailable` 返回 false，UI 不得渲染可点击的生成/构建按钮。

跨媒介预留 `core.mediaLink` 只登记、**不进任何 Profile 的 `capabilities`**，
因此即使未来误加 UI 也无法通过 `canInvokeCapability` 闸门。

### 12.4 数据库迁移与备份登记

| 迁移 | 表（表名已冻结） | 备份 restore_order |
|---|---|---|
| v59 | `novel_characters` / `novel_character_relations` / `novel_worldview_entries` / `novel_entity_refs` | 610–618 |
| v60 | `game_project_facts` / `game_assets` / `game_builds` / `game_tests` | 630–636 |
| v61 | `comic_episodes` / `comic_shots` / `comic_characters` / `comic_scenes` / `comic_media_versions` | 650–660 |
| v62 | `general_milestones` / `general_materials` | 680–682 |
| v63 | `dws_task_links` / `dws_workspace_probes` | 700–702 |

与其他迁移的差别（可追溯的架构决定）：DDL 常量放在各领域的
`commands/*_workspace.rs` 里（`MIGRATION_59` … `MIGRATION_63`），
`db/mod.rs` 只在 `MIGRATIONS` 末尾按序引用它们。这样五条线并行开发时**不需要**同时改
`db/mod.rs`——"只能在 `db/mod.rs` 末尾追加"的规则仍然成立，只是每条迁移的 SQL 归属到
领域文件。所有新表全部在 `EXTENDED_TABLES` + `BACKUP_TABLES` 登记（`quick` 全量保存，
创作内容不截断），否则 `backup.rs` 的 schema 覆盖测试会直接失败。

### 12.5 IPC 通道：`creativeInvoke` 与 `bridge.ts` 的关系

五线专业命令**不逐条写进 `src/lib/bridge.ts`**：那里是公共契约文件，五条线并发改必然冲突。
统一走 `src/workbench/creative/ipc.ts` 的 `creativeInvoke<T>(command, args)`——

- 仍然是单一 invoke 出口（禁止组件里直接 `import { invoke }`）；
- 参数 camelCase（Tauri 映射到 Rust snake_case 形参），命令名必须与 `lib.rs`
  `generate_handler!` 登记一致；
- 各领域在自己的 `ipc.ts` 里声明命令名与参数/返回类型，集成负责人负责把命令注册进
  `lib.rs`。这是本轮对「业务 IPC 统一经 bridge.ts」的**范围收敛**，而非另立第二套契约层。

### 12.6 交付状态

（五线实现与验收结果见 `tmp/acceptance/creative-workspaces-v1/` 与各线
`tmp/acceptance/creative-*/report.md`；能力状态以 `workspaceProfiles.ts` 当前声明为准。）

**2026-11-17 V1 最终验收更新（保留上述历史口径，不覆盖）**：

- 五线领域代码在 r13（`3f8eddb`）之后未改动，本轮实质风险集中在公共层；已修复 3 个 P1：
  快速备份写出策略缺 17 张专业表（此前五线 Quick 备份一律 `Err("扩展表缺少备份策略")`）、
  漫剧段扩展表恢复顺序把 `comic_shots` 排在父表 `comic_scenes` 之前（恢复期
  `FOREIGN KEY constraint failed (787)`）、暂存架↔项目关联早于父表（潜在同类风险）。
- 实测：五线 Rust 用例小说 9/9、游戏 9/9、漫剧 7/7、通用 15/15、开发 9/9 全绿；前端
  29/29、10/10、16/16、21/21、7/7 全绿；`cargo test --lib roundtrip` 39 passed；
  CLI Full（43,840 B）/ Quick（44,034 B）**真往返**，17 张表行数/主键/项目归属一致、
  恢复退出码 0、外键违例 0。
- **仍未验证**：真实 Windows 窗口生命周期（关闭/托盘退出/系统退出/正文保存失败阻止关闭/
  在途保存/删章删卷前保存）、五线各 500 条性能、720×600 / 1024×768 / 1440×900 /
  1920×1080 四尺寸适配、NSIS/MSI 首次安装与升级卸载、v58→v63 迁移回放。
- 因此 §12 的整体状态为 **PARTIAL**，不得表述为"V1 正式通过"；完整结论、缺陷清单与
  未完成项见 `tmp/acceptance/creative-workspaces-v1/report.md` §10.6。

## 13. 通用项目资源关联与进度（2026-11-17，后端已接入，前端待接线）

- v69 新增 `workspace_resource_links`，五类 Profile 都可关联现有笔记 ID、Agent 本地会话 ID、
  外部产物绝对路径（文件或目录）。只存关联、标签和备注，原内容仍由原模块/目录持有。
  项目删除只级联删关联；目标删除/离线不自动删关联，读侧 `targetExists=false` 表示当前不可用。
- `workspace_resource_save({projectId,kind,target,label,note})` 返回关联；kind 为
  `note / agent_session / artifact`。同项目/类型/目标重复保存更新标签备注，不新增重复行。
  新笔记/会话必须存在，产物允许暂时离线；归档项目读取允许、写入拒绝。
- `workspace_resource_list({projectId,kind?,offset?,limit?})` 返回
  `{links,total,offset,limit,hasMore}`，默认 50/最大 200，每项目写入上限 2000。
  `workspace_resource_remove({projectId,id})` 仅解除当前项目的关联，不删除目标。
- `workspace_project_progress({projectId})` 返回事项五状态计数与 `itemsPercent`，以及独立的
  `linkedTasksTotal / linkedTasksCompleted / linkedTasksPercent`。事项归档项不参与分母；
  没有数据返回 null 百分比；父子事项按各自真实状态计数，不自动完成父级，不引入人工进度状态。
- 新表登记到完整/快速备份和恢复顺序，旧备份没有该表时为空；升级不修改旧项目。
  旧程序不能保证读取 v69 新库/备份，回退使用升级前备份；IPC 新增，Breaking Change: No。
- 当前只交付后端及桥接，不能据此宣称 UI 已可用。项目笔记编辑仍复用 notes，Agent 会话
  操作仍走原 Agent 模块；新接口只负责关联与事实读取，前端不得自动启动/发送 Agent 消息。

> 2026-11-17 续：上述「前端待接线」为当日早些时候状态，原文保留；前端接入见 §13.1，
> 整体仍按「部分通过」表述，不以预览夹具代替真实后端验收。

### 13.1 2026-11-17 前端接入记录

- **布局串行保存**：`useWorkspaceProjectContext.saveLayout()` 与 `saveModule()` 共用同一条
  `moduleSaveChainRef`；保存前重新 `parseWorkspaceLayout` 归一化。修复了 `stateRef` 与
  `setState` 不同步导致并发 `Promise.all([saveLayout, saveModule])` 丢失 `hiddenModules`
  的竞态（测试首轮暴露，修复后 22/22）。`workspace_instance_save` 省略/null 保留旧布局的
  后端语义由前端原样传递，显式 `{}` 才清空；归档项目只读。
- **布局编辑器**：`src/workspace/ProjectLayoutEditor.tsx` 提供概览固定首位、其余模块上移/
  下移/显隐；保存经 `saveLayout` 返回 `ok | stale | failed`。隐藏当前模块时活动模块回落
  `overview`。`workspaceProfiles.ts` 的 `core.layout` 由 limited 升为 available。
- **进度与资源卡**：`ProjectWorkspaceExtras.tsx` 展示事项五状态与关联任务的**独立百分比**；
  空分母显示「暂无可计算进度」，读取失败保留旧值并标注「可能已过期」。资源按
  `note / agent_session / artifact` 筛选、分页 50、长标签截断、`targetExists=false` 标注
  「当前不可用」；解除关联的确认文案明确「不删除目标」。笔记选择复用 `notesList`，Agent
  会话只读取已有会话快照登记、不启动新会话，产物只登记绝对路径。
- **最小接入边界**：`src/workbench/ProjectWorkspacePanel.tsx` 作为共享枢纽文件只做了最小
  增量（布局按钮/弹层、概览进度卡、设置区资源卡、`success→ok` 的提示映射），未改公共
  IPC 签名、数据库迁移或全局主题。
- **未验证**：真实 Tauri 窗口下的布局保存/资源登记与解除、真实 Agent 会话目标存在性、
  真实产物离线/恢复、归档项目写拒绝的端到端；预览走查使用 CDP 临时夹具，仅证明视觉与
  交互分支，不代表后端真实结果。跨设备项目同步仍未实现。



### 13.2 查看项目资源原件（2026-12-07）

从「项目设置 → 项目资源」可查看原笔记、预览已登记的本地文件，或把本地目录交给文件工作区。查看始终使用当前项目的关联及其原始资源 ID 或受文件服务校验的路径。失效项继续显示「当前不可用」，归档项目可查看有效来源。小说作者可从正文工具栏的「本书资料」直接查阅这些来源。

第一次进入文件工作区时，先恢复当前项目的文件布局，再打开关联目录，以免刚添加的标签被布局恢复覆盖。

隔离桌面验证范围与结果见[小说工作空间测试验收 §9](novel-workspace/13-测试验收与质量门禁.md#9-立项后的日常写作)。

## 14. 小说工作空间导航与 UI 精修（2026-11-20）

**目标**：在不改数据库、IPC、数据模型、正文保存机制与项目生命周期的前提下，把小说工作空间
从「七个平铺模块」整理为符合创作流程的工作台：一级入口收敛为五个，设定与推进各有二级 Tab，
概览/正文/人物/世界观/推进/设置统一空间利用率与视觉层级。

> 术语口径：本节的「Tab / 二级 Tab」是 2026-11-20 第一轮重构时的描述，保留原文。第一轮后
> 二级入口的 ARIA 语义已在第二轮改为普通页内导航（`nav` + `aria-current`，不再是
> `role="tab"`），当前口径以 §15.2 为准；七个模块 ID 与五入口结构未变。

### 14.1 新旧导航对照

| 旧（七个平铺 Tab） | 新（五个一级入口 + 二级 Tab） | 底层模块 ID |
|---|---|---|
| 概览 | 概览 | `overview` |
| 正文 | 正文 | `manuscript` |
| 人物 | 设定 → 人物 | `characters` |
| 世界观 | 设定 → 世界观 | `worldview` |
| 写作事项 | 推进 → 写作事项 | `items` |
| 任务关联 | 推进 → 任务关联 | `links` |
| 项目设置 | 项目设置 | `settings` |

- `WorkspaceModuleId` 仍是七个值，`WorkspaceLayoutConfig.version` 仍为 1，`layout_json`
  仍保存模块 ID 数组；分组只是 `workspaceProfiles.ts` 里的展示层声明（`navGroups`）。
- 其他工作空间类型（开发/游戏/AI 漫剧/通用）未声明 `navGroups`，继续原有平铺导航。

### 14.2 分组规则与能力状态

`workspaceProfiles.ts` 新增纯函数：`hasNavGroups` / `findNavGroup` / `resolveNavGroups` /
`resolveGroupDefaultModule` / `resolveSafeActiveModule`。

- **分组顺序**：由现有 `moduleOrder` 中组内首个可见模块的位置决定，因此旧布局、用户排序都生效。
- **子模块**：按 `moduleOrder` 排列，隐藏项剔除；只剩一个可见子模块时不渲染二级条，但一级入口保留。
- **默认子模块**：组内第一个可见模块。隐藏人物但保留世界观时，「设定」直接落在世界观。
- **整组隐藏**：该分组不显示；当前模块被隐藏时优先回退同组可见模块，再回退概览。
- **切换统一入口**：一级/二级 Tab 全部调用 `switchModule()`（正文 flush 失败不切换、
  布局串行保存、`moduleRequest` 仍传原始模块 ID）。

能力状态与代码一致，未升级未实现能力：`novel.manuscript` 为 `available`；
`novel.characters` / `novel.worldview` 为 `limited`；`novel.aiAssist` 仍为 `planned`，
不渲染续写/生成入口。项目设置中的能力清单折叠进「能力与实现说明（高级信息）」，四态
（可用 / 受限 / 计划中 / 未接入）与 provider/降级条件原样展示；概览不再占用空间展示计划能力。

### 14.3 布局编辑器

`ProjectLayoutEditor.tsx` 在声明分组的 Profile 下改为：一级分组排序、组内模块排序、子模块显隐；
`overview` 固定首位且不可隐藏。保存时展平为原有模块 ID 数组，隐藏当前模块时用
`resolveSafeActiveModule` 计算回退目标。归档项目只读。未声明分组的类型仍渲染原平铺列表。

### 14.4 页面与样式

- **概览**：真实统计（写作事项/进行中/已完成/关联任务，空数据不伪装成百分比）；快捷操作
  （开始写作 / 新增写作事项 / 关联任务 / 打开工作目录）；「项目信息与简介」合并卡片，
  写作事项与任务关联独立紧凑卡片，按内容自然撑开；计划中能力移入设置高级信息。
- **正文**：`WorkspaceSplit id="novel-manuscript"`（默认 300 / 最小 240 / 最大 400），
  左侧卷→章树（新建卷、字数、排序、重命名、删除），右侧标题/本章字数/全书字数/保存状态/
  纯文本编辑器；无章节时显示完整引导空态。900ms 防抖、同章串行保存、切换章节/模块/项目
  flush、删除前保存或明确丢弃、归档只读、诊断脱敏全部保持原实现。
- **人物/世界观**：`WorkspaceSplit id="novel-characters"` / `id="novel-worldview"`
  （默认 280 / 最小 220 / 最大 360）；左栏搜索 + 新建 + 列表 + 数量 + 类型/状态辅助信息，
  右栏完整表单（人物分「基础资料 / 人物设定」，关系与章节引用独立）、保存/删除/错误提示；
  空列表与未选中都有说明、原因、新建入口与操作引导。世界观类型筛选改为单行横向滚动，
  不再换成多排按钮。
- **推进**：写作事项输入行在宽内容区保持同一行、窄内容区自然换行；列表显示标题/阶段/状态/
  改状态/删除。任务关联统一搜索与状态筛选，已关联与可关联两个区域各自显示数量与操作，
  保留分页与按需查询（200 条窗口），取消关联只解除弱引用。
- **项目设置**：左主区为项目自身的资料与能力（项目信息 / 项目目标资料 / 工作空间能力 /
  仓库与目录配置 / 项目资源），右辅助区承接跨模块只读说明与生命周期操作（工作空间配置 /
  成员与权限 / 数据与安全 / 项目生命周期），两列高度相近，避免右栏只剩两张卡悬空留白；
  项目信息改为结构化事实行；编辑/归档与删除分层，删除单独放入危险操作区；
  保留 `ProjectResourcesCard`（只保留引用关系，不复制目标）；能力清单折叠展示。
- **样式归属**：`src/workbench/ProjectWorkspacePanel.css`、`src/workspace/ProjectLayoutEditor.css`、
  `src/workbench/creative/novel/manuscript.css`、`src/workbench/creative/novel/novel.css`。
  未修改 `workspace.css` / `workbench.css` / 全局主题 Token；宽度判断使用
  `.ui-page-frame`（`ui-page`）与 `workspace-split` 容器查询。

### 14.5 兼容性与测试

- 旧 `layout_json`（version=1、平铺 `moduleOrder`、隐藏项）直接可读；分组顺序与子模块顺序
  都由该数组推导，无需迁移。显式传入未知/损坏 JSON 仍按原逻辑回退默认布局。
- 自动化（2026-11-20）：`workspaceProfiles.test.ts` 24 项、`ProjectLayoutEditor.test.tsx` 5 项、
  `ProjectWorkspacePanel.nav.test.tsx` 8 项、`NovelManuscriptPanel.test.tsx` 29 项、
  `CharactersPanel.test.tsx` / `WorldviewPanel.test.tsx` 各 4 项、`WorkspaceSplit.test.tsx` 9 项、
  `CreativeModuleHost.test.tsx` 4 项、`WorkbenchShell.selectGuard.test.tsx` 4 项、
  `layoutMetrics.test.ts` 20 项，共 111 项通过；`tsc --noEmit` 0 错误。
- 真实桌面窗口验收与截图见 `tmp/acceptance/novel-workspace-ui/report.md`（Dev 功能验收，
  不推进 Release 状态机，不生成 buildId）。

### 14.6 已知边界与后续建议

- 正文仍为纯文本 textarea；Markdown/富文本、版本历史、导入导出未接入。
- 人物/世界观运行期能力仍按 `limited` 表述，真实桌面端到端（隔离数据目录、归档写拒绝）
  以 Dev 验收记录为准；未取得 Release 安装包结论。
- 一级分组目前只对小说声明；若后续游戏/漫剧也需要分组，只需在各自 Profile 增加
  `navGroups`，无需改壳层渲染逻辑。
- 后续可评估：正文目录悬浮定位、章节拖拽排序、设定之间的交叉引用视图（均不在本轮范围）。

## 15. 第二轮验收修复（2026-11-21）

**范围**：小说工作空间的两处验收问题——人物/世界观空状态分层、导航键盘无障碍；
外加项目资源卡紧凑化与兼容性复核。不改数据库、IPC 签名、模块 ID、`layout_json` 版本与
正文保存/flush 机制。

### 15.1 空状态五态（人物 / 世界观）

人物与世界观共用同一套列表状态机，左栏负责选择、右栏负责内容，空态不再用一张大卡片
同时承担「说明 + 创建 + 重试」。五态如下：

| 状态 | 左栏 | 右栏 |
|---|---|---|
| 加载中 | 「加载中…」 | 不渲染结果区，等待列表 |
| 加载失败 | `LoadError`（`role="alert"`）+「重试」按钮 | 一行「列表读取失败，请在左侧重试」；不解释为「暂无数据」 |
| 集合为空 | 紧凑引导（标题 + 一句说明）；创建入口只有 toolbar 的「新建人物 / 新建设定」 | 一行说明（人物/世界观各自的空态文案），不再重复一张大卡片 |
| 筛选无结果 | 「没有匹配的人物 / 设定」+「清空搜索 / 清空筛选」 | 一行说明当前筛选没有匹配项 |
| 有数据未选中 | 完整列表 | 选择提示（「选择一个人物 / 选择一条设定」） |
| 创建/编辑中 | 保留列表，当前项高亮 | 表单；保存/删除/关系编辑在同一右栏完成 |

- 列表状态机为 `loading / error / empty / filtered / ready` 五值；「搜索或类型筛选无结果」
  落在 `filtered`，与 `empty`（整个集合为空）严格区分，互不覆盖。
- 已选中/正在新建时不受列表筛选影响：搜索过滤掉当前编辑项不会关闭右栏表单。
- 窄容器（`workspace-split ≤ 559px`，上下分区）下侧栏标题块压成单行并隐去重复眉题，
  列表可视高度由 39px 提升到 76px；分栏轨道比例属共享组件，本轮未改。
- 归档项目：工具栏新建按钮、表单字段、保存/删除、关系新增全部禁用，并显示归档横幅；
  读取列表仍允许。

### 15.2 导航键盘无障碍（页内导航，不是 Tabs）

- **语义选择**：一级入口切换的是分组/模块，二级入口切换组内模块，内容区没有 `tabpanel`。
  两级都用普通导航语义：`<nav aria-label="工作空间模块">`、`<nav aria-label="设定子模块">`
  （推进为「推进子模块」）；不再出现 `role="tablist"` / `role="tab"` / `aria-selected`。
- **选中态**：每个入口是原生 `<button type="button">`，当前项用 `aria-current="page"`，
  非当前项不写该属性；视觉类仍为 `.ws-tab.is-active` / `.ws-subtab.is-active`。
- **Tab 顺序**：不做 roving tabIndex，Tab 逐个经过入口；Enter / Space 由原生按钮 click
  激活，继续走 `switchModule()`（正文 flush 门禁、布局串行保存、`moduleRequest` 原样）。
- **方向键**：←/→/↑/↓ 与 Home / End 只在**同一导航容器内**移动焦点并循环，只移动焦点、
  不激活模块，且 `preventDefault()`；禁用项被跳过。布局按钮与「加载中」指示是 `<nav>` 的
  兄弟节点，不在导航容器内，因此不会被方向键扫到。
- **测试**：`src/workbench/ProjectWorkspacePanel.nav.test.tsx` 重写为 12 项，断言使用
  role / accessible name / `aria-current`，不依赖 `data-nav-item`；覆盖五入口顺序、
  两级选中态、一级与二级键盘、循环与 Home/End、方向键不触发切换、布局按钮不在导航内。

### 15.3 项目资源空状态

`ProjectResourcesCard` 收紧卡片高度，功能未裁剪：

- 保留资源类型选择（笔记 / Agent 会话 / 产物路径）、笔记搜索与选择、Agent 会话选择、
  产物路径与显示名称、「关联」动作；筛选类型、总数与分页（每页 50）保留。
- 列表行内边距 7–8px、行间距 6px，类型徽标、标签、路径、更新时间与解除入口同排；
  `targetExists=false` 显示「当前不可用」，关联本身保留。
- 解除关联走确认弹窗，文案明确「目标本身不会被删除」；归档项目新增与解除均禁用。
- 读取失败保留上一次列表并标注「可能已过期」，不清空用户可见数据。

### 15.4 兼容性

- `WorkspaceModuleId` 仍是七个值：`overview / manuscript / characters / worldview /
  items / links / settings`；`WORKSPACE_LAYOUT_VERSION` 仍为 `1`。
- `layout_json` 仍是 `version: 1` + `moduleOrder` / `hiddenModules` / `activeModule`；
  一级分组只是 `workspaceProfiles.ts` 的展示层声明（`navGroups`），保存时展平为原模块 ID
  数组，不写回新结构。
- 旧布局（平铺 `moduleOrder`、隐藏项）直接可读，无需迁移；未知/损坏 JSON 仍回退默认布局。
- 开发 / 游戏 / AI 漫剧 / 通用未声明 `navGroups`，继续平铺一级导航，无二级条。
- 正文 900ms 防抖、同章串行保存、切换模块/项目/关闭前 flush、归档只读均未改动。

### 15.5 本轮版本记录

- **导航**：五个一级入口为 概览 / 正文 / 设定 / 推进 / 项目设置；二级为 设定 → 人物 ·
  世界观、推进 → 写作事项 · 任务关联。模块切换仍统一经 `switchModule()`。
- **能力状态**（以 `src/workspace/workspaceProfiles.ts` 的 `WORKSPACE_CAPABILITIES` 为准）：

  | 能力 | 状态 | provider |
  |---|---|---|
  | `novel.manuscript` | `available` | `novel_volumes / novel_chapters（v58）+ 内置纯文本编辑器` |
  | `novel.characters` | `limited` | `novel_characters / novel_character_relations / novel_entity_refs（v59）` |
  | `novel.worldview` | `limited` | `novel_worldview_entries / novel_entity_refs（v59）` |
  | `novel.aiAssist` | `planned` | 未接入（无小说上下文装配与调用链） |

- **布局编辑器**（`ProjectLayoutEditor.tsx`）：声明分组的 Profile 下支持一级分组排序、
  组内模块排序、子模块显隐、隐藏当前模块时安全回退（同组可见模块，否则概览）、归档只读；
  保存时展平为原模块 ID 数组。
- **文档校正**：修正 §2「不做的事」、§3 小说能力与 `core.layout`、§11.2、§11.4 的过期口径；
  §10.2 补历史标注。原文保留，不删除开发历史。
- **验证**：定向 Vitest 12 个文件 / 155 项全部通过（含导航 12 项、人物 9 项、世界观 9 项、
  资源卡 9 项、正文 29 项、布局编辑器 5 项、Profile 24 项等），`tsc --noEmit` 0 错误，
  `arch:guard` 无本模块新增违规。真实 Tauri Debug 桌面实例（独立数据目录）完成 UI 走查：
  五入口/二级入口、键盘焦点（方向键/Home/End/Enter）、空状态五态、搜索与类型筛选无结果、
  归档只读、隐藏人物后回退世界观、`moduleRequest`、正文切模块前 flush、通用项目平铺导航，
  截图与命令记录见 `tmp/acceptance/novel-workspace-round2/report.md`。

## 16. 第三轮可靠性修复（2026-11-21）

**范围**：第二轮 UI 改造后的三个 P2 可靠性问题——人物列表/关系请求并发竞态、人物搜索条件
丢失、项目资源卡切换项目未重置筛选。不改 UI 设计、数据库、IPC 签名、模块 ID、`layout_json`
版本与正文保存机制。

### 16.1 人物请求并发隔离与搜索保持

人物面板（`CharactersPanel.tsx`）原用单个 `seqRef` 同时给列表与关系请求编号，两类请求互相
作废对方；重试/保存/删除后的刷新调用 `loadCharacters()` 不传关键词，把当前搜索条件清空。

- **独立代次**：`characterListSeqRef` 与 `relationListSeqRef` 分别管理人物列表与关系请求，
  互不作废；新增 `mountedRef` 在卸载与项目切换时作废全部在途回调，旧请求不能写新项目状态，
  每个请求的 `loading` 只在代次匹配时结束。
- **统一刷新路径**：`loadCurrentCharacters()` 不接收参数，关键词恒由 `search.trim() || null`
  派生；初次加载、搜索变化、重试、保存成功、删除成功全部走它，杜绝「同一业务有时传 null、
  有时传关键词」。`editorOpen = creating || selectedId !== null` 与五态列表不变（搜索过滤掉
  当前编辑项不会关闭表单）。
- 世界观面板不涉及该竞态，未改动。

### 16.2 项目资源卡切换项目状态

`ProjectResourcesCard` 的项目切换 effect 原注释称「重置分页与筛选」，实际漏了 `filter`：

- 补 `setFilter("all")`，连同 `offset=0`、`page/error=null`、`noteId/sessionId/artifactPath/
  artifactLabel` 与删除确认态全部重置；筛选不跨项目保留，代码与注释一致。
- `reload()` 的 `generation` 自增移到 `projectId` 空值判断之前，空项目早退也作废旧请求并结束
  `loading`；旧项目迟到响应因代号过期不能覆盖新项目数据。功能入口（类型选择、搜索、关联、
  分页、失效提示、归档只读）未裁剪。

### 16.3 导航键盘测试与文档

- `ProjectWorkspacePanel.nav.test.tsx` 的 Enter/Space 用例改用 `@testing-library/user-event`
  的 `keyboard()` 真实按键激活（不再用 `fireEvent.click` 代替），并补：Space 只切换一次、
  当前项重复 Enter 不产生第二次保存、方向键跳过 `disabled` 入口、Home/End、焦点环 CSS 守卫
  （`:focus-visible` outline 规则）。共 15 项。
- §2 补迁移版本口径说明、§7 标注 `core.layout` 历史状态、§14 标注「Tab」为第一轮术语，
  均保留原文，仅增加当前状态说明；新增本节记录第三轮修复，不抹掉开发历史。

### 16.4 兼容性

七个 `WorkspaceModuleId`、`WORKSPACE_LAYOUT_VERSION=1`、`layout_json` 结构、隐藏回退、
正文 flush 门禁、`moduleRequest` 原模块 ID、其他工作空间平铺导航均未改动；能力状态仍以
`WORKSPACE_CAPABILITIES` 为准（`novel.characters` / `novel.worldview` 为 `limited`，不写
`available`）。本轮验证结果见 `tmp/acceptance/novel-workspace-round3/report.md`。
  **未验证**：多显示器、系统 DPI 缩放、原生窗口拖拽（尺寸走查使用 CDP 视口仿真）。

> 2026-11-23 更新：人物 / 世界观已补齐章节资料管理并通过测试，能力状态升至 `available`，
> 详见 §17；§14.2 / §16.4 的 `limited` 是当时历史状态，不再代表当前实现。

## 17. 章节级创作管理与 UI 精修（2026-11-23，第二阶段）

本轮只扩展小说工作空间，不新增一级导航，不重构 Project Workspace，也不改正文自动保存状态机。

### 17.1 数据模型与迁移

- 追加迁移 **v95**（当前迁移头 v96，其他任务占用 v96）：给 `novel_entity_refs` 增加
  `appearance_type TEXT NOT NULL DEFAULT 'on_stage'`（CHECK 白名单 `'' / on_stage / mentioned /
  offscreen / voice / flashback`）与 `sort_order INTEGER NOT NULL DEFAULT 0`，并新增
  `(chapter_id, entity_type, sort_order, created_at)` 索引。
- 历史人物引用按默认值回填 `on_stage`；世界观引用显式置 `''`（不使用人物出现类型）。
  原唯一约束 `(project_id, entity_type, entity_id, chapter_id)` 不变；没有改任何已发布迁移。
- 多态引用的实体归属仍由 Rust 命令层校验，不能只信前端传入的 `projectId`。
- 迁移用例覆盖旧数据保留、FK / 唯一约束检查、Full Backup 与 Quick Backup 往返。

### 17.2 命令与 IPC

- `novel_entity_ref_list` 增加可选 `chapter_id`，支持「人物 / 设定 / 章节」组合筛选；
  按章节查询前先校验章节归属，返回里带 `entityKind`、`volumeTitle` 供 UI 分组与层级命名。
- 新增 `novel_entity_ref_update(id, projectId, note?, appearanceType?, sortOrder?)`，
  可改本章备注、人物出现类型与顺序；更新时重新校验引用 / 章节 / 实体归属和归档状态。
- `novel_entity_ref_add` 接受出现类型与排序，重复关联返回 `Conflict`；枚举非法、跨项目、
  归档项目写入返回明确错误。
- `novel_entity_ref_delete` 仍只删除引用行，人物、设定、章节都保留。
- 前端 `src/workbench/creative/novel/ipc.ts` 统一封装
  `novelEntityRefList(projectId, entityType?, entityId?, chapterId?)` 与
  `novelEntityRefUpdate(...)`；React 组件不直接调用 Tauri invoke。
- `agent_access::domains::novel` 的读取适配新列表签名（仅参数透传，不改授权规则）。

### 17.3 章节资料面板与异步隔离

- 新增 `ChapterContextPanel.tsx`：按当前章节管理人物、地点（`kind=location`）与其他世界观引用；
  支持搜索全局档案、添加 / 解绑、出现类型、排序、本章备注；折叠「其他设定」，不改全局档案。
- `RefSection.tsx` 拆分 `chapterListSeqRef` / `entityRefSeqRef`，各自管理 loading / error，
  支持卸载保护、项目与实体切换保护、独立重试；失败不再显示成空列表。章节选项显示
  「卷名 / 章名」，未分卷显示「未分卷 / 章名」。
- 章节切换时旧章节引用不得显示在新章节；项目切换后旧响应不能污染新项目。
- `workspaceProfiles.ts` 中 `novel.characters` / `novel.worldview` 升级为 `available`：
  前端交互、IPC、Rust 权限、备份、测试与真实桌面链路均已有证据；AI 辅助仍为 `planned`。

### 17.4 正文集成与布局

- `NovelManuscriptPanel.tsx` 保持既有 `WorkspaceSplit id="novel-manuscript"` 与 900ms 防抖、
  同章串行保存、失焦 / 切章 / 切模块 / 切项目 flush、失败阻止离开、归档只读。
- 右侧编辑区增加同层「中央正文 + 本章资料检查器」：宽窗口并列，窄容器转下方抽屉；
  容器查询必须挂在外层 `.manuscript-workbench-frame`，因为 CSS 容器不能查询自身。
  实测 1600 下正文 447px（并列），1280 / 1024 下正文 444 / 476px（上下布局），
  800 下正文 557px；折叠资料栏后正文占满编辑区。
- 编辑器顶部统一展示章节标题、本章 / 全书字数、保存状态、人物 / 地点数与资料栏开关。

### 17.5 验证与已知边界

- 前端：`npx vitest run src/workbench/creative/novel src/workbench/NovelManuscriptPanel.test.tsx
  src/workspace/workspaceProfiles.test.ts` → 6 文件 / 107 项通过；`npx tsc --noEmit` 通过。
- Rust：`npm run cargo -- test -j 1 --lib novel` 全量通过（含 v95 迁移、备份往返与归档门禁）；
  `npm run arch:guard` 通过。末尾因共享 target 被其他任务占用，最后一次复跑遇到 `.cargo-lock`
  拒绝访问，未改变此前通过结论；环境阻塞与成功记录分开看。
- Dev 桌面验收：`tmp/acceptance/novel-chapter-context/run-20261123-205629/`，
  独立数据目录、真实 WebView2、28/28 通过，含两章资料隔离、全局改名不影响章节备注、
  解绑不删实体、四种宽度与明暗主题截图。
- **未验证**：Release 安装包 / 升级卸载、多显示器与系统 DPI 原生拖拽、长篇性能压测。
  后续路线（章节大纲 / 场景 / 剧情 / 创作辅助）仍为规划，不得放置假按钮。

## 18. 小说工作空间第三轮：异步一致性 + 资料检查器 + 小说概览（2026-11-23）

本轮是已实现功能的质量提升，不新增一级导航，不改正文自动保存状态机，也不动漫剧 / 移动端 /
文件工作区的改动。

### 18.1 章节资料面板的异步作用域（P1，根因与修法）

- **根因 1（请求序号缺一条路径）**：`loadRefs` 在 `chapterId` 为空时提前 `return`，
  没有递增请求序号。切到「无章节」再切回同一章、或 A→B→A 时，旧代请求仍被当成当前请求。
- **根因 2（旧闭包回写）**：`addRef` / `removeRef` / `updateRef` 在 `finally` 里调用闭包捕获的
  `loadRefs()`；切章后旧闭包会把**旧章节的列表**刷进新章节，`setBusy(null)` 还会释放
  新章节自己的忙碌态。
- **根因 3（一帧旧数据）**：计数由 `useMemo` 基于 `refs` 计算，而 `refs` 在 `useEffect`
  执行前仍是旧章节的值 → 切换瞬间新章节会显示旧章节的人数与字数。
- **根因 4（表单状态按 key 覆盖）**：`patchForm` 只按当前 key 合并，key 变化后第一次点击
  会被判成「与当前 scope 不一致」而静默丢弃（并发用例 A/B/C 暴露的真实 bug）。
- **修法**：`scopeRef = { key: projectId + chapterId, projectId, chapterId, version }`，
  同一 key 保持对象引用稳定（可作 memo 依赖），key 变化才递增 `version`；
  `isCurrentScope(target)` 同时校验 `version` 与 `key`，解决 A→B→A 同一章仍必须作废旧代请求。
- 所有可见状态按作用域键存放：`refsState{key,…}` / `catalogState{projectId,…}` /
  `notesState{key,…}` / `formState{key,…}` / `busyState{key,id}`；
  `refsReady = refsState.key === 当前 key && status === "ready"`，键不匹配一律按「加载中」处理，
  因此**不可能**在新章节渲染旧章节的行或数字。
- 两条独立请求链：`refsSeqRef` / `catalogSeqRef`；`loadRefs(target, mode)` **每次调用先递增序号**
  （`chapterId` 为空也递增，让在途旧请求立即失效），响应需同时通过 token 与 `isCurrentScope`；
  `reset` 立即清空，`refresh` 保留最后有效数据、失败只追加错误条（不把失败渲染成空列表）；
  卸载时两条序号都自增。
- 写操作开始时记录 `opScope` 与章节标签，写库使用开始时的 `chapterId`；完成后只有
  `isCurrentScope` 才刷新列表 / 清草稿 / 更新行；`clearBusyFor(key,id)` 仅在 key + id 匹配时
  释放忙碌态，旧作用域的 `finally` 不会解除新章节的按钮禁用。
- 计数只在 `refsReady` 时用当前 refs 计算，未就绪时用模块级空常量（引用稳定，避免
  `effect → setState → 新数组 → 再渲染` 的循环）；`onCountsChange` 经 `onCountsRef` 回传并受
  `mountedRef` 保护，卸载后不再触发有效 UI 更新。

### 18.2 章节引用排序原子化（P1/P2）

- 旧实现用两次 `novel_entity_ref_update` 交换 `sort_order`：两个独立事务，第二次失败会留下
  两个人同序号的半成品。
- 新增 `novel_entity_ref_reorder(project_id, chapter_id, entity_type, entity_kind?, ordered_ref_ids)`：
  单个 `with_transaction`；校验项目为 `novel` 且 active（归档只读）、章节归属、ID 非空 / 不重复 /
  ≤ 500（`MAX_REF_GROUP`）、实体类型白名单、`worldview` 必须给 `kind` 且人物组禁传 `kind`；
  用数据库现有分组成员做**集合全等**比对（缺成员、多成员、跨项目、跨章节引用一律拒绝），
  再一次写入连续 `sort_order = 0..n-1`，事务内读回最新行返回。任何失败整体回滚。
- **排序范围统一**（前后端同一口径）：`character` 按「章节 + 实体类型」；`worldview` 再按
  `novel_worldview_entries.kind`（地点 / 势力 / 事件 / 道具 / 能力 / 自定义各自分组）。
  `next_ref_sort_order()`、列表排序、添加时的追加序号、重排的分组判定共用这一口径；
  修正了此前「查询按类型、添加按 kind」导致地点序号被势力占位跳号的问题。
- IPC：`novelEntityRefReorder({ projectId, chapterId, entityType, entityKind?, orderedRefIds })`；
  前端 `moveRef` 一次提交整组顺序，成功后用返回行按（entity_type, sort_order, created_at, id）
  替换本地，失败提示「顺序未改变」且不重读（事务已回滚）。

### 18.3 小说专属概览（P2）

- 新表 `novel_project_settings`（**v97**）：`project_id` 主键 + `ON DELETE CASCADE`、
  `target_words INTEGER NOT NULL DEFAULT 0 CHECK (0..=50000000)`、`updated_at`；`0` 表示未设置。
  已登记 `BACKUP_TABLES` / 恢复顺序（Full 与 Quick 备份往返覆盖）。
- 新命令 `novel_overview_stats(project_id)`：整表聚合返回分卷数、章节数、`SUM(word_count)`、
  人物数、地点数、世界观条目数、最近编辑章节（`ORDER BY updated_at DESC LIMIT 1`）、
  近 7 天有保存的章节数与其当前字数（`julianday(updated_at) >= julianday('now','-7 days')`）、
  目标字数。**前端不遍历章节正文**，字数全部来自已有 `word_count`。
- 新命令 `novel_project_goal_save(project_id, target_words)`：校验 `1..=5000 万`（`0` 删除设置行），
  归档只读拒绝。
- 前端 `NovelOverviewSummary`（`section[aria-label="小说进度"]`）只在 `kind = novel` 时渲染，
  位置在「项目进度」之后、通用卡片之前：六格摘要 + 最近编辑（含「继续写」）+ 「近 7 天更新」
  + 全书目标进度。未设置目标时只显示「未设置目标，设置后才显示完成率」，不出现 0% 假完成率；
  空书显示「还没有章节」；读取失败保留上次统计并可重试；归档只读。
- 「近 7 天更新」口径在文案与提示里写明是「近 7 天内有保存的章节及其当前字数合计」，
  不是按日增量（本地没有按日历史，不冒充「近七天新写了多少字」）。
- 通用能力不变：写作事项统计、任务关联、项目信息、项目进度卡仍原样保留。

### 18.4 章节资料检查器 UI（P2）

- 已关联项改为**紧凑行**：姓名 + 出现类型 / 设定类型 chip + 上移 / 下移 / 解绑图标按钮；
  备注收成一行可点击的摘要（有内容截断显示，无内容显示「记录本章表现 / 用途」），
  点开才展开出现类型选择与备注输入（Enter / blur 提交）。不再为每个人物常驻一个输入框。
- 「添加人物 / 添加地点 / 添加其他设定」是三个独立入口，默认收起；展开后出现搜索框
  （人物：姓名 / 别名 / 标签；地点与其他：名称 / 描述 / 标签）、竖排候选（最多 8 条，
  超出显示「共 N 条匹配，先输入关键词缩小范围」）、无结果文案；已在本章的实体从候选中去重；
  地点候选只取 `kind = location`；「其他设定」默认折叠，按势力 / 事件 / 道具 / 能力 / 自定义分组，
  不与人物、地点混排。
- 检查器在 280–300px 宽度下逐行收紧内边距与 chip，没有新增嵌套卡片，关键操作
  （添加 / 解绑 / 排序 / 编辑备注）全部保留。
- 窄容器（主区 ≤ 720px，检查器转为下方抽屉）补了两处布局约束：`.manuscript-editor`
  改 `overflow: hidden`、正文 `min-height` 由 320 降到 96。修复前 800×900 下正文底部说明
  会画到资料栏标题上（「停止输入约 0.9 秒…」压住「第一卷 / 第一章」）；验收脚本对四种宽度
  增加几何断言（上下分区比纵向边界、左右分区比横向边界），不再只看有没有横向滚动条。

### 18.5 人物 / 世界观空状态（P2）

`CharactersPanel` / `WorldviewPanel` 未选中条目时不再渲染高而窄的虚线容器，改为居中自然空态
（18px 图标 + 标题 + 一行说明，最大宽度 320px）；选中条目立即显示原表单，双栏结构与容器查询不变。

### 18.6 验证与边界

- 前端：`npx vitest run src/workbench/creative/novel src/workbench/NovelManuscriptPanel.test.tsx`
  → 6 文件 / **101 项通过**（含 `ChapterContextPanel` 的 A–F 并发用例与 `NovelOverviewSummary` 8 项）；
  `npm run typecheck` 通过。
- Rust：`npm run cargo -- test --lib novel_workspace` → **13 passed**（含新增
  `entity_ref_reorder_is_atomic_and_group_scoped` 与 `overview_stats_aggregate_and_hide_rate_without_goal`）。
  收尾时用隔离 target（`src-tauri/target-novel-r3`）复跑，编译阶段被**其他任务**的在途测试代码打断：
  15 个错误全部在 `src/agent_access/tests_v82_rest.rs`（`br#"…"` 里写了中文字面量，非 ASCII），
  与小说模块无关；`npm run cargo -- check`（lib + bin，不含 `cfg(test)`）同一份代码 exit 0。
  按 ENVIRONMENT BLOCKED 记录，未用「代码看起来对」代替结果；错误全文见
  `tmp/acceptance/novel-chapter-context/rust-errors.log`。
- Dev 桌面验收：`tmp/acceptance/novel-chapter-context/run-20261123-234643/`（最终一轮覆盖窄容器
  布局断言；早前同脚本 `run-20261123-231243/` 为 80 项），独立数据目录、真实 WebView2、
  **84/84 通过**：两章资料隔离、候选搜索（姓名 / 别名 / 标签）、排序整组提交、
  非法排序（重复 ID / 缺成员 / 跨章节 / 跨项目）被拒且顺序不变、添加与删除在途切章、
  备注修改在途切项目、小说概览与后端聚合对账、1600/1280/1024/800 四种宽度（含正文说明与
  资料栏边界不重叠）与明暗主题截图。
- **未验证**：Release 安装包 / 升级卸载、多显示器与系统 DPI 原生拖拽、万字以上长篇性能压测；
  章节大纲 / 场景 / 剧情 / 创作辅助仍为规划，不得放置假按钮。

### 18.7 候选安装包验收（2026-11-24，非正式 buildId）

集成侧于 2026-11-24 19:58 发布了候选包 `tmp/release-candidate/20261124-1958/`（NSIS 16,022,658 B /
SHA256 `A0D0FA9A…343B`，MSI 21,782,528 B / SHA256 `47C2870F…4335`，均与截图和 `SHA256SUMS.txt` 一致）。
该包由**共享工作区（dirty，172 项）**在 HEAD `0a0b315` 上构建，因此包含本轮未提交的小说改动。

- **包内含本轮代码的实证**：用 `msiexec /a` 把 MSI 解到 `tmp/acceptance/novel-r3-package/extract`
  （管理安装，不写注册表、不改动他人已安装副本），解出的 `task-dock.exe` 为 0.5.0 release；
  二进制内可检出 `novel_entity_ref_reorder` / `novel_overview_stats` / `novel_project_goal_save` /
  `novel_project_settings`。
- **功能验收**：验收脚本新增候选包模式（`ACCEPTANCE_EXE` + `ACCEPTANCE_SKIP_VITE=1`，页面匹配
  `1420` 或 `tauri.localhost`），对解包后的 release exe 跑完整 84 项 →
  `tmp/acceptance/novel-r3-package/run-20261124-200424/` **84/84 通过**。主窗口
  `http://tauri.localhost/`、工作台 `http://tauri.localhost/workspace.html` 证明生产资源加载正常
  （不依赖 Vite）；异步竞态注入、排序原子性、概览对账、四档宽度与明暗主题均在 release 包内复现通过。
  截图页脚显示「构建 0a0b315（构建时未提交）· release · 11-24 19:45」。
- **边界**：本结论绑定候选包而非 `buildId`，不可用于 `integrate accept --build`；候选包未签名、
  未做安装 / 升级 / 卸载与运行时签名校验；release 下的真实窗口拖拽、多显示器、系统 DPI 仍未验证。

## 19. 小说工作空间第四轮：验收遗留问题修复（2026-11-24）

本轮是第三轮真机验收后的定向修复，不重新开发小说模块、不新增一级导航、不改正文自动保存状态机，
也不改数据库 schema（没有新增迁移）。工作树中其他模块的改动未触碰。

> 本节是当前实现口径。§18.1 的单一 `busyState{key,id}` 已被 §19.1 的领域操作锁取代；
> §18.4 的「≤720px 转下方抽屉」在 ≤560px 时进一步改为覆盖式抽屉 + 默认收起，见 §19.5。

### 19.1 章节资料写操作锁（P1）

**根因**（三个叠加，不是单点）：

1. `busyState` 只有一个 `{key,id}` 槽。第一章的操作在途时切到第二章，第二章的 `setBusyFor`
   会把槽覆盖；切回第一章后旧操作仍在途，但界面已不知道，输入框重新可编辑，两个写请求可能
   逆序完成，旧值覆盖新值。
2. 锁只存在 `ChapterContextPanel` 组件内。`ProjectWorkspacePanel` 只在
   `activeModule === "manuscript"` 时挂载 `NovelManuscriptPanel`，从正文切概览 / 设定会销毁
   `ChapterContextPanel`；重新挂载后组件内 `busyState` 归零，锁等于凭空释放。
3. 旧 `finally` 用闭包刷新列表并 `setBusy`，卸载后既可能对旧页面报 Toast，也可能让旧请求
   的完成去清掉新挂载页面的忙碌态。

**目标架构**：新增领域级轻量协调器 `src/workbench/creative/novel/chapterRefOps.ts`，
不建全局通用任务系统：

- 模块级 `buckets: Map<scopeKey, Set<operationId>>`，`scopeKey = projectId + "\u0000" + chapterId`；
- 导出 `acquireChapterRefOp(projectId, chapterId)`（同章节已有任意写操作时返回 `null`，
  不同章节互不影响）、`releaseChapterRefOp(projectId, chapterId, opId)`（只删除自己持有的
  `opId`，不存在的 id 不会误删别人）、`listChapterRefOps`、`subscribeChapterRefOps`、
  `__resetChapterRefOpsForTests`；
- 组件用 `useSyncExternalStore` 订阅，快照按 scope 过滤并缓存数组引用，避免每次渲染新数组；
- 四个写路径 `addRef` / `updateRef` / `removeRef` / `moveRef` 都先 acquire，成功才发 IPC；
  `finally` 释放自己的 `opId`。UI 按当前 `projectId + chapterId` 取 busy，行编辑、添加与排序
  按钮只在当前章节有锁时禁用。
- **卸载语义**：卸载只递增请求序号、作废旧列表回写，**不释放锁**；已发出的 Promise 继续完成。
  `mountedRef` 拦住卸载后的 `onNotice` / 状态更新，不把「组件卸载」伪装成「数据库写入取消」，
  也不出现旧页面 Toast。锁在 Promise 真正结束后才释放。
- **重挂后的数据一致性**：旧卸载组件的写操作完成时，新挂载的面板订阅到 busy→idle；
  若释放不是本组件自己发起（`selfReleaseRef` 不匹配），就触发一次 `loadRefs(refresh)`，
  否则旧写成功但新页面一直显示旧行。自己发起的写在 `finally` 不额外重读，避免重排失败被
  误读成「顺序已变」和多余 IPC。

**多窗口结论**：`src-tauri/src/project_workspace_window.rs` 使用固定
`WINDOW_LABEL = "workspace"` + `OPEN_LOCK`，同一时刻只有一个工作台窗口，同一章节不可能
在两个窗口同时编辑。因此本轮**没有**新增 `revision` / CAS / 迁移；这是产品当前限制，
不是「跨窗口已经安全」。若未来放开多工作台窗口，必须在 `novel_entity_ref_add/update/delete/
reorder` 上引入版本号与 `expected_revision`，冲突返回明确错误，不能沿用纯前端锁。

### 19.2 人物 / 地点 / 其他设定候选改服务端搜索（P2）

旧 `loadCatalog()` 一次拉 200 条人物 + 200 条世界观再前端过滤，长篇里既慢又搜不到第 201 条
之后的实体。本轮删除该路径，改为三组独立候选状态：

- 人物：`novelCharacterList(projectId, query)`；地点：`novelWorldviewList(projectId, "location", query)`；
  其他设定按 `form.otherKind` 调 `novelWorldviewList(projectId, kind, query)`。复用现有 IPC，
  没有新增重复业务命令。
- 每组 `{ key, query, status, items, truncated, error }` + 独立请求序号
  （`charSeqRef` / `locationSeqRef` / `otherSeqRef`），项目或章节切换后旧响应因序号/作用域
  不匹配被丢弃。
- 300ms 防抖；空关键词不发请求，只提示「输入关键词」；已关联实体在展示层按
  `entityType:entityId` 排除；每次最多展示 8 条，后端返回超过 8 条时显示
  「结果较多，请继续输入关键词」，不把 200 条上限当成真实匹配总数。
- 每组独立 `LoadError` 与重试入口；失败只影响该组，不把人物失败渲染成地点空态。

### 19.3 最近编辑章节精准跳转（P2）

- `NovelOverviewSummary.onOpenManuscript` 改为 `(chapterId?: string) => void`；
  「继续写」传 `stats.lastChapter.chapterId`，「开始写作」不传。
- `ProjectWorkspacePanel` 用 `pendingManuscriptChapterId` 暂存目标，再走原有
  `switchModule("manuscript")`（保留 flush / 布局保存）；切项目 effect 清空，避免把 A 的章节
  带到 B。
- `NovelManuscriptPanel` 新增 `initialChapterId` / `onInitialChapterApplied`。`loadTree` 时
  优先选 `id === initialChapterId && projectId === 当前项目` 的章节；无效（已删除 / 其他项目）
  回退第一章；未指定时保持原来的「当前选择仍有效则保留，否则第一章」。消费后父级清空暂存。
- 不直接操作 DOM 选章节；正文自动保存、`registerFlush`、900ms 防抖与离开守卫未改。

### 19.4 排序实体归属校验（P2）

`novel_entity_ref_reorder_impl` 在原有的引用 ID / 项目 / 章节 / `entity_type` /
worldview `kind` / 分组集合全等校验之后，逐行比对实体 owner：

- `character` → `owner_of_character(conn, entity_id)`，owner 必须等于请求 `project_id`；
- `worldview` → `owner_of_worldview(conn, entity_id)`，同上；
- 实体不存在返回 `NotFound`，归属不符返回 `Validation`；仍在同一 `with_transaction` 内，
  失败整体回滚，`sort_order` 保持原值。

新增 Rust 用例 `entity_ref_reorder_rejects_foreign_or_missing_entity_owner`：用原始 SQL 绕过
add 校验制造四类脏数据（A 引用指向 B 人物 / B 世界观、人物实体不存在、世界观实体不存在），
四类请求全部拒绝且顺序不变；清理脏行后合法组仍可重排，B 项目自引用合法。没有为测试放宽正式
业务约束。

### 19.5 P3 UI 修复

**800px 正文高度**：

- 根因是窄容器仍让检查器参与纵向 flex 分高，正文只剩约 107px。`manuscript.css` 在
  `≤560px` 容器把 `.manuscript-inspector` 改为绝对定位覆盖式抽屉
  （`width: min(360px, 92%)`、`background: var(--surface-raised)`、`--wing-panel-shadow`、
  `--z-sticky`），不再参与主区高度；抽屉自带「收起本章资料」按钮。
- `NovelManuscriptPanel` 用 `ResizeObserver` 监听 `.manuscript-workbench-frame`：≤560px
  自动收起；容器变宽且用户没手动开关过时恢复展开；用户手动开关后不再自动回弹。
- 实测（run-20261124-222324）：800px 窗口主区 557px，textarea 高 278px（修复前约 107px）；
  1024 / 1280 收起后 528px；1600 并列布局 516px。1024 与 1280 的主区实际只有 476 / 444px，
  按同一规则默认收起、可随时展开抽屉；1600 不受影响。抽屉展开前后 textarea 宽高不变，
  证明覆盖层不挤压正文。
- 未使用固定超大高度；正文仍可滚动，1024 / 1280 / 1600 无横向溢出。

**小说概览压噪**：`ProjectProgressCard` 增加 `variant="novel"`。小说项目在
`progress` 为空或「事项 / 关联任务」两项百分比都为 null 时，不再渲染整张通用进度卡，
只保留一行 `ws-meta` 说明（「通用事项与关联任务暂无可计算进度 · 写作进度以上方章节 / 字数 /
目标为准」）；一旦有真实百分比仍按普通卡片展示。小说概览顺序改为
`NovelOverviewSummary` → 通用进度卡（空时压缩）→ 其他资源，章节 / 字数 / 目标仍是视觉主体，
事项与任务关联能力未删除。

### 19.6 验证与边界

- **源码实现**：完成（前端 P1/P2/P3 与后端 owner 校验均已在工作树，未提交）。
- **自动化测试**：`npx vitest run src/workbench/creative/novel
  src/workbench/NovelManuscriptPanel.test.tsx` → **6 文件 / 115 项通过**
  （`ChapterContextPanel` 29，含 A→B→A、跨卸载重挂、不同章节并行、逆序返回、250+ 搜索；
  `NovelManuscriptPanel` 35，含 6 个 `initialChapterId` 跳转用例；`NovelOverviewSummary` 10；
  `RefSection` 14；`CharactersPanel` 18；`WorldviewPanel` 9）。
  `npx tsc --noEmit` → **0 错误**（exit 0）。
- **Rust**：`cargo test --lib novel_workspace` → **14 passed / 0 failed**，含
  `entity_ref_reorder_rejects_foreign_or_missing_entity_owner`、v95 迁移、
  `novel_workspace_project_roundtrips_in_full_and_quick_backup`（Full + Quick）、
  `novel_b2_tables_roundtrip_in_full_and_quick_backup`；v97 表随迁移链建立，并通过概览与备份
  往返用例覆盖（没有单独构造旧库 v96→v97 升级 fixture）。共享 target 首次 `cargo test` 因
  `STATUS_ENTRYPOINT_NOT_FOUND` 失败，换用默认 target 后同一测试二进制 2/2 通过；不是业务失败。
- **真实 Dev 桌面验证**：`tmp/acceptance/novel-chapter-context/run-20261124-222324/`
  （独立数据目录、真实 WebView2、`task-dock.exe` debug + Vite 1420）→ **118/118 通过**，
  15 张截图。覆盖 A→B→A（第一章在途、第二章并行、回第一章忙碌、重复修改被禁、请求完成后
  才可编辑、最新值不被逆序覆盖）、正文卸载到概览再重挂（锁仍有效、原请求照常落库、结束后释放）、
  250+ 人物 / 地点（各 250 条 + 5 势力，最后创建者能搜到、人物与地点不串、候选 8 条上限）、
  最近编辑章节「继续写」精准打开第二章、800/1024/1280/1600 四档宽度、浅色 / 深色主题。
- **候选安装包验证：ENVIRONMENT BLOCKED（未生成、未验证）**。本轮执行
  `node scripts/build-candidate.mjs`（输出目录 `tmp/release-candidate/20261124-223003/`），
  前端构建通过，但 release lib 在共享工作树中被他线未完成的
  `src-tauri/src/commands/shelf.rs:1558` 类型错误阻断（`error[E0308]`），按规则未修改无关模块、
  未生成 NSIS/MSI。旧候选 `tmp/release-candidate/20261124-1958/` 早于本轮 P3 抽屉阈值与后端
  owner 校验，只能证明第三轮代码，不作为本轮证据；任何候选包都不得称为正式发布包。
- **未验证**：多工作台窗口（当前产品限制为单窗口）、多显示器 / 系统 DPI 原生拖拽、安装 /
  升级 / 卸载与签名、长篇性能压测；章节大纲 / 场景 / 剧情 / 创作辅助仍为规划。

## 20. 小说工作空间第五轮：七页效果图重构（2026-11-24）

**目标**：以 `docs/design-refs/workspaces/小说工作空间/` 的七张设计稿为视觉基线（概览、正文、人物、世界观、
写作事项、任务关联、项目设置），在保留 TaskDock 既有设计语言与全部真实功能的前提下重排页面。
**不改数据模型、IPC 命令签名、正文自动保存 / 写锁 / flush 门禁、归档只读、任务弱引用语义。**

### 20.1 视觉基线与实现约束

- 页面底、白/浅色大圆角卡片、1px 细边框、轻阴影、紫蓝主色、图标放在浅色圆角方块；不使用
  效果图中的演示数据或效果图专有栏目来伪造入口。
- 所有新增样式只用现有语义 Token：`--color-bg-surface`、`--surface-raised`、`--border-subtle`
  / `--color-border-default`、`--shadow-raised`、`--accent`、`--accent-soft`、`--icon-violet`、
  `--status-success` / `--status-error` / `--status-warning`、`--radius-card`，不新增色板。
- 页面宽度判断继续用 `.ui-page-frame`（`ui-page`）与 `workspace-split` 容器查询；960/900/760/640
  /560 容器断点只调布局，不改变数据请求。

### 20.2 七个页面的结构变化

| 页面 | 重构内容（全部来自真实字段） |
|---|---|
| 概览 | `NovelOverviewSummary` 改为仪表盘：Hero「继续创作」（最近卷章 / 近 7 天 / 全书完成率）、7 个指标卡、项目进度环与全书目标编辑、4 张最近编辑章节卡（点击精准跳转）、近 7 天写作节奏柱状图、人物 / 地点 / 世界观速览、分卷大纲；`renderNovelOverview()` 只保留工作目录错误提示 + 新仪表盘，原项目信息 / 事项 / 关联三张通用卡与 `ProjectProgressCard` 仍在。统计失败只降级明细，不把总数清零。 |
| 正文 | 三栏皮肤：卷章目录卡、白底稿纸编辑器、右侧本章资料检查器；目录树、自动保存状态、字数、资料候选搜索、检查器抽屉与原有保存 / 写锁逻辑不变。未伪造富文本工具栏或「章节笔记」。 |
| 人物 | 左栏头像列表 + 搜索/新建；右栏档案指标条（出场章节 / 人物关系 / 章节引用 / 当前状态）、双列分组表单（基础资料跨列，简介 / 成长背景 / 外貌性格 / 动机 / 备注）、前后人物导航；`RefSection.onRefsChange` 提供真实引用计数；820px 以下单列。 |
| 世界观 | 顶部 7 个类型统计按钮（总数 + 6 类），点击切换真实 `kindFilter`；统计由独立全量 `novelWorldviewList` 前端分桶，失败保留旧值并显示重试，不把未知渲染成 0；列表行增加类型图标 / 标签，详情头增加类型、关联章节数。 |
| 写作事项 | 快速添加卡 + 左分组表 + 右栏；新增状态 / 阶段 / 标题筛选，按真实阶段分组，表内列 事项 / 阶段 / 状态 / 更新 / 操作；状态轮转沿用 `cycleItemStatus`，删除沿用 `removeItem`。右栏为「写作节奏与全书目标」（真实 `novel_overview_stats`：总字数、近 7 天更新、全书目标与完成率、最近章节）、「阶段工作量概览」（完成率环 + 总数/完成/进行中/受阻 + 各阶段占比）与「待推进事项」（受阻→进行中→待办前 6 项）。没有优先级、目标日期、卷章等模型外字段。 |
| 任务关联 | 顶部说明横幅 + 两张全宽任务表：已关联 / 可关联。表格列 任务名称 / 状态 / 截止或更新 / 操作；已关联表用本地搜索与「全部/待办/已完成」分段，可关联表继续走服务端 `useWorkspaceTaskPicker` 查询；关联、取消关联、加载更多、重新查询、200 条窗口与空态全部保留。未展示模型没有的来源 / 项目 / 描述 / 优先级列。 |
| 项目设置 | 显式 grid 保持 DOM 阅读顺序：左「项目信息」+ 右「能力与实现说明」，项目资源整行，项目管理整行。信息字段改为行式（名称 / 类型 / 状态 / 工作目录 / 关联开发项目 / 概要），状态为彩色 chip，工作目录可打开；能力卡为静态摘要三行 + 可展开完整清单，计数来自 `capabilityStats`；归档 / 删除拆成两张危险操作卡，确认流程不变。900px 以下单列并按 info → cap → resources → danger 排序。 |

### 20.3 共用修复

- `.wb-project > .section-nav { flex: 0 0 auto; }`：修复二级模块导航被 flex 压到约 5.6px 高的问题，恢复为约 31.6px；该规则只作用于工作空间页内导航。
- 新增 `formatTaskDay()`：任务关联表日期截到天，避免长 ISO 时间撑爆「截止 / 更新」列。
- 事项页新卡异步遵循作用域规则：项目切换、离开模块后到达的统计结果丢弃；失败只显示错误与重试。

### 20.4 验证

- `npx tsc --noEmit` → 0 错误（exit 0）。
- `npm run build`（`tsc --noEmit && vite build`）→ 成功，2313 modules transformed；仅保留既有的
  chunk 体积与动态/静态 import 提示，无新增错误。
- 目标回归：`npx vitest run src/workbench/creative/novel src/workbench/NovelManuscriptPanel.test.tsx src/workbench/ProjectWorkspacePanel.nav.test.tsx src/workspace/useWorkspaceProjectContext.test.tsx` → **8 文件 / 154 项通过**（概览 11、世界观 10、人物 18、正文 35、导航 12、上下文 14 等）。
- 真实 Dev 桌面走查：独立数据目录 `tmp/acceptance/novel-workspace-redesign/probe/data`，debug
  `task-dock.exe` + Vite 1420 + WebView2，CDP 17601。用探针项目播种 3 卷 6 章 / 20,005 字 /
  目标 28,000（71.4%）、12 条写作事项（5 阶段）、8 个全局任务并关联 4 个。七页 1600×1000
  截图见 `tmp/acceptance/novel-workspace-redesign/probe/final-*.png`；另检查写作事项与项目设置
  深色主题（`items-dark-1600.png`、`settings-dark-1600.png`）、1280/900/640 响应式
  （`items-1280.png`、`items-900.png`、`items-640.png`、`settings-1280.png`、`settings-900.png`、
  `links-1280.png`）与交互冒烟（事项状态筛选、状态轮转、任务分段空态、设置编辑弹层）。
- **全量回归残余**：`npx vitest run` → 460 文件 / 6,409 项，**6,382 通过 / 27 失败（13 文件）**。
  失败文件集中在帮助 health（`visible-feature-without-guide`）、文件列宽边界、FileTextPreview
  超时、导航显隐 / 排序、Clipboard / Tasks 离场、FullView 导航契约（`vault` 与「项目中枢」
  词条）等，均不在本轮改动文件；未逐条判定归属，**不能把全量套件称为全绿**。
  `npm run arch:guard` 为 report 模式，31 违规 / 有效 10，均为既有架构例外，与本轮新增文件无直接对应。
- **未提交**：本轮改动仍在共享工作树，未创建 commit、未推送、未生成安装包；同树含其他任务
  未提交改动，不能据此宣称集成完成。
- **已知边界**：效果图的「本周 / 本月写作目标」在数据模型里只有全书目标，未伪造周期目标；
  任务关联不展示模型没有的来源 / 项目 / 描述列；概览仍保留真实通用入口卡，未按效果图删除。
- **旧验收脚本待同步**：`scripts/acceptance-novel-chapter-context.mjs` 仍用
  `section[aria-label="小说进度"]` 与旧概览文案，无法匹配当前 `小说工作台概览`；本轮证据改用
  `tmp/acceptance/novel-workspace-redesign/probe/` 下的独立走查脚本，旧脚本需在后续验收修复时更新。

## 21. 项目管理业务闭环（2026-12-04）

项目工作空间「项目管理」模块的三个子视图从只读摘要升级为完整业务闭环：
结构化目标 CRUD、能力需求 CRUD、交付物写入与验收状态机。

**权威规范**：[`docs/project-hub/13-项目管理业务闭环规范.md`](project-hub/13-项目管理业务闭环规范.md)。
本节只登记与本文件（工作空间数据模型）相关的数据边界。

### 21.1 数据边界

| 表 | 归属 | 本轮变化 |
|---|---|---|
| `workspace_projects` | 项目根（唯一事实来源） | **不变**。目标 / 目标日期 / 描述 / 生命周期的编辑仍在项目设置 |
| `project_goals` | 结构化目标（项目级） | 新增 `revision` 列；新增正式 CRUD |
| `project_capabilities` | 全局能力定义（跨项目共享） | **不变**。删除项目能力需求不得删除能力定义；不改 `mastery` |
| `project_capability_requirements` | 项目 × 能力需求关系 | 新增 `revision` 列；新增正式 CRUD |
| `project_deliverables` | 正式交付物登记 | 新增 `revision` + `submitted_at` / `review_note` / `reject_reason` / `rejected_at`；新增写入与状态流转 |
| `capability_resource_links` | 能力 ↔ 资源关联 | **不变**。沿用 v89 的 `project_id` + `scope`；删除需求时只清本项目私有关联 |
| `workspace_resource_links` | 项目现场笔记 / Agent 会话 / 外部产物 | **不变**。交付物登记**不**写此表，两者不合并（ADR-0027 §3.7） |
| `project_events` | 项目事件 | **不变**。复用为交付物 / 目标 / 能力需求的审计记录，不新建历史表 |

### 21.2 迁移

v126（纯追加列，不删数据）：三个表的行级 `revision` + 交付物验收四列。
登记在 `src-tauri/src/project_hub/schema.rs` 与 `src-tauri/src/db/migrations/part_03.rs`。

### 21.3 不变量

1. 删除交付物登记**绝不**删除操作系统中的原始文件（只建引用）。
2. 删除某项目的能力需求**绝不**删除其他项目共享的能力定义，也**绝不**删除资源本体。
3. 归档项目在三个视图上的全部写操作均被后端拒绝（前端同时禁用）。
4. 行级 `revision`、项目根 `revision`（v93）、计划 `revision`（v37）三者互不替代。
