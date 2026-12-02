# Task Dock 全局与项目数据作用域架构规范

> 文档状态：Proposed（架构基线草案，待评审；第二轮整改只记录实施状态与权限边界，不改变评审结论）
>
> 版本：1.2
>
> 日期：2026-11-26
>
> 落盘路径：`docs/architecture/TaskDock-Global-Project-Data-Scope-Architecture.md`（本文件为唯一权威版本，不另设平行治理文档）
>
> 关联决策：ADR-0008（统一项目身份与创建服务）、ADR-0010（统一项目上下文与生命周期工作台）、ADR-0012（剪贴板静态加密）。
>
> 本规范扩展现有项目上下文，不重新定义项目身份，不替代各领域现有数据模型，也不授权一次性全局重构。

## 0. 实施状态（2026-11-26，第二轮 + 第三轮风险收口）

本轮在原 P1 修复基础上继续收口：修复 1 个 P1（MCP 知识库授权契约）与 4 个 P2
（Context 草稿预览、Context Profile 删除项目后的归属、知识文档关联信息作用域、
KnowledgeSection 异步状态），并新增**迁移 v100**（库内最高版本由 v99 → v100，只追加）。

  ---------------------------------------------------------------------------------------------
  阶段        状态                        说明
  ----------- --------------------------- -----------------------------------------------------
  Phase 1     已实现，待完整验收          `FilesWorkspacePanel` + `persist.ts` 的 global /
              文件工作区                  `project:<id>` 现场、LRU `MAX_STATES=8`、Global
                                          不被淘汰；本轮仅回归，不重写。

  Phase 2     已实现，待完整验收          v98 关联表、过滤去重、取消关联保留内容、删除项目
              剪贴板项目关联              级联清理、备份/恢复登记；本轮仅回归，不重写。

  Phase 3     已实现（本轮补关联信息     列表/详情/检索/反向链接统一项目作用域；本轮补齐
              作用域），待完整验收        「关联元数据」的项目视图过滤：项目视图只返回本项目
                                          合法可见的关联，全局管理视图保留全部关联。

  Phase 4     已实现（功能实现完成），    Context Profile 保存/装配校验、草稿预览、MCP
              Agent 上下文作用域        `project_rw` 项目 Grant、Profile 项目归属（含孤儿化）。
                                          剩余为正式 Release 验收（本文件仍为 Draft）。
  ---------------------------------------------------------------------------------------------

本轮修复的五个问题：

1.  **MCP 知识库授权契约（P1）**：`knowledge_tools.rs` 原先对全局 `knowledge.read`
    一律全量放行（列表返回全部库、搜索不过滤、详情可读任意项目私有库）。
    现收紧为「全局授权只覆盖全局库；项目私有库（含 workspace 绑定）还要求该项目 Grant；
    未归属库只能靠知识库级授权」。`readonly` 已在第三轮进一步收紧为同样需要项目 Grant。
2.  **Context 草稿预览（P2）**：前端一直同时传 `id` 与草稿 `config`，后端在 `id`
    存在时只用库内已保存配置，改完规则/知识库/项目立刻预览仍是旧结果。
    现在 **`config` 存在即为草稿配置**，`id` 仅用于解析已保存归属；按 ID 装配不变。
3.  **Context Profile 删除项目后的归属（P2）**：`project_id` 的
    `ON DELETE SET NULL` 会把项目 Profile 静默变成全局上下文。v100 追加
    `scope_kind`/`orphan_project_id` 与删除前触发器，删除项目后标记为 **orphaned**：
    不是全局、不能装配、可重新绑定；不级联删用户配置。
4.  **知识文档关联信息作用域（P2）**：`read_links` 原先无作用域，项目视图下的文档详情
    会返回其他项目的关联 id/标签。现在项目视图只返回本项目可见关联
    （project / task / file 三类按真实归属判定，其余 fail-closed），全局管理视图保留
    全部关联，一个全局文档仍可同时关联多个项目。
5.  **KnowledgeSection 异步状态（P2）**：搜索与写操作共用 `busy`，旧搜索被作废后
    `busy` 会永远停在 true，且失败时保留旧列表/旧文档。现在搜索使用独立
    `searchBusy`，作废点显式复位，失败清空旧结果。

**第三轮风险收口（同日追加）**：

1.  **`workspace` 知识库归属**：明确 `workspace_id` 复用 `workspace_projects.id`，
    与项目库共用项目 Grant 判定；`workspaceLegacy` 仅为历史命名，UI 不再显示「旧工作区」。
2.  **`readonly` 逐项目授权**：只读 Agent 读取项目私有库也必须持有项目 Grant，
    不再保留「全局只读可越项目隔离」的例外。
3.  **孤儿 Profile 显式转全局**：新增 `capability_context_orphan_to_global`，仅在用户
    显式操作时执行，并按全局作用域重新校验资源归属；普通编辑不会触发转换。
4.  **file 关联路径边界**：`file` 关联改用规范化路径 + 项目根包含判定，拒绝 `..`、
    同名前缀目录与符号链接逃逸；项目视图删除使用同一口径。

**全局管理接口与项目视图的区别**：管理接口（`scope=all|global|unowned`、
未传 `projectId` 的文档/详情/关联/反向链接）保留全量管理能力，用于导入、索引、重建、
删除与未归属恢复；项目视图（`scope=project` 且显式 `projectId`）只返回当前项目拥有的
资源以及明确关联到该项目的全局文档。两者共用同一份数据，但作用域参数不得省略。

------------------------------------------------------------------------

## 1. 决策摘要

Task Dock 采用**全局数据 + 项目数据 + 显式关联**的组合模型。

最重要的决策：

1.  `workspace_projects.id` 仍是唯一项目根身份；`planning_projects.id`
    仍是计划身份。不得新建第二套项目根或 Workspace 身份。
2.  当前项目是工作台的**导航与操作上下文**，不是所有功能的数据归属开关。
3.  数据归属与数据可见范围分离。全局资源可以被多个项目关联，但关联不改变资源归属，也不复制资源正文。
4.  页面必须声明自己是全局页、项目页还是混合页。项目切换只刷新受项目影响的数据，不得清空全局数据。
5.  文件工作区的项目隔离只作用于浏览现场和布局状态，不代表文件被项目托管，也不构成文件访问权限边界。
6.  剪贴板继续全局存储；通过独立关联表支持一个条目或分组关联多个项目。
7.  知识库采用全局知识库、项目知识库、文档级项目关联三种使用方式；现有
    `workspace` 类型先兼容，不立即破坏性合并。
8.  Agent
    上下文只装配显式绑定且通过服务端作用域、能力和授权校验的资源。当前项目不自动授予
    Agent 访问权。
9.  不给所有业务表机械增加
    `project_id`；每个领域根据真实所有权选择外键、关联表或独立全局存储。
10. 分阶段落地，先建立公共契约和 UI
    行为，再实施文件、剪贴板、知识库的领域改进。

## 2. 术语与边界

### 2.1 项目根

-   权威身份：`workspace_projects.id`。
-   计划身份：`planning_projects.id`。
-   开发仓库身份：`dev_projects.id`。
-   `projectId` 一律表示项目根 ID；`planId` 一律表示计划
    ID；`devProjectId` 一律表示仓库登记 ID。
-   Task Dock
    的"项目工作空间"是项目根所承载的生产环境，不是另一个可独立创建的
    Workspace 身份。

### 2.2 四种必须分开的概念

  -------------------------------------------------------------------------------
  概念                        回答的问题                 示例
  --------------------------- -------------------------- ------------------------
  数据归属（Ownership）       这份数据真正属于谁？       全局剪贴板条目、项目 A
                                                         的小说章节

  数据关联（Relationship）    哪些项目正在使用它？       一条全局知识文档被项目
                                                         A、B 引用

  页面现场（View State）      用户在这个页面如何操作？   项目 A
                                                         的文件标签、分栏、排序

  访问授权（Authorization）   当前用户或 Agent           `knowledge.read`、项目
                              是否允许读取/修改？        grant
  -------------------------------------------------------------------------------

**关联不转移所有权；页面现场不代表数据所有权；当前项目不等于访问授权。**

### 2.3 本规范中的"全局"

全局指**当前 Task Dock
本地用户配置/数据库内跨项目可见**，不代表云端共享、多 Windows
用户共享或自动跨设备同步。

"共享"在本规范中指多个项目引用同一份资源，不代表公开给其他用户。

## 3. 统一作用域模型

### 3.1 作用域不是简单的三种所有权

产品层使用三种呈现方式：

-   **全局（Global）**：数据属于 Task Dock 用户配置，不属于某个项目。
-   **项目（Project）**：数据由一个项目拥有，其他项目默认不可见。
-   **全局 + 当前项目（Mixed）**：页面同时展示全局资源和当前项目资源。

技术层面，"共享"不是第三种所有权，而是**全局资源或项目资源与其他项目之间的显式关联关系**。

例如：全局知识文档仍属于全局知识库；项目 A、B
通过关联关系引用它。文档不会复制成两份。

### 3.2 建议公共类型

以下为前端/接口设计参考，不要求本轮立即创建一个新的全局 Store：

``` ts
export type DataScope =
  | { kind: "global" }
  | { kind: "project"; projectId: string }
  | { kind: "mixed"; projectId: string; includeLinkedGlobal: boolean };

export type PageScopeMode = "global" | "project" | "mixed";
```

约束：

-   `global` 不依赖当前项目。
-   `project` 必须携带有效 `projectId`。
-   `mixed` 必须明确 `projectId`，且明确是否包含已关联的全局资源。
-   不允许用 `projectId: null`
    同时表达"全局""未选择项目""查询全部项目"三种含义。
-   查询全部项目必须使用显式的管理查询权限/过滤器，不能依赖 `null`
    隐式放开。
-   该类型是跨页面契约，不意味着每张表都要增加 `scope` 字段。

### 3.3 核心不变量

1.  项目根身份只有一个事实来源：`workspace_projects`。
2.  当前项目只决定项目页面默认操作对象，不改变全局资源归属。
3.  项目私有数据必须带真实项目归属，并由后端验证。
4.  全局数据不因项目切换而重新初始化或被清空。
5.  关联关系只保存引用，不复制正文、图片或文件。
6.  同一全局资源允许关联多个项目。
7.  删除项目不得连带删除全局资源，只清理该项目的关联。
8.  项目数据与其他项目隔离；不能仅依赖前端隐藏。
9.  页面过滤不是权限边界；后端仍需执行身份、能力、项目授权和资源作用域校验。
10. 旧数据没有项目归属时，不得根据当前选中项目自动"补归属"。

## 4. 当前源码基线与已确认事实

本节是本轮源码调查确认的事实，不把目标设计写成已实现。

  -------------------------------------------------------------------------------------------------------------------------
  领域                    当前实现                                       结论
  ----------------------- ---------------------------------------------- --------------------------------------------------
  项目身份                `workspace_projects.id`                        保留 ADR-0008
                          是项目根；计划与开发仓库 ID 独立               

  全局项目上下文          `WorkbenchShell.tsx` 已提供                    继续复用，不创建第二套项目选择状态
                          `ProjectContextProvider`，顶栏负责项目选择     

  项目异步隔离            `useWorkspaceProjectContext.ts` 已有           作为项目页面的基础模式
                          generation、过期响应丢弃、写操作按调用时项目   
                          ID 捕获                                        

  活跃项目写入            `activeProjectWriter.ts`                       不得绕过或复制写队列
                          串行化写入，latest-wins                        

  文件工作区              `FilesWorkspacePanel.tsx` 使用 `global` /      已有全局/项目现场基础
                          `project:<id>` 状态键                          

  文件工作区持久化        `file_workspace_layouts`                       模板是全局模板；目录现场按作用域保存
                          保存多状态；`PersistedState`                   
                          内有目录收藏/最近记录；模板在状态集合之外      

  剪贴板                  `clipboard_items`、`clipboard_groups`          保持全局存储；v98 已加条目/分组多对多
                          是全局表；已有任务关联和现场快照关联           项目关联表，关联不复制内容

  知识库                  `knowledge_bases.kind` 支持                    已有全局/项目基础，但需要统一 UI 与上下文规则
                          `personal/project/workspace`                   

  知识库关联              `knowledge_links` 支持文档关联到 `project`     仅作资源关联，不是权限授权；项目视图已按
                          等目标                                         文档级作用域过滤

  知识库 Workspace 绑定   `project_id` 和新增的 `workspace_id` 均引用    当前不是两个独立身份，不能在 UI
                          `workspace_projects.id`                        上制造两个不同项目实体

  Agent 上下文            `capability_contexts.project_id`               保存/装配按 ContextScope 校验知识库、任务、
                          标记上下文配置归属；配置显式记录               Skill 归属；MCP project_rw 另需项目 Grant
                          `kb_ids`、`skill_ids`、任务和 MCP 工具         

  任务                    `tasks` 是独立表，`workspace_task_links`       任务不是默认项目私有表，不能错误地加单一
                          建立项目与任务的多对多关联                     `project_id`

  项目专业数据            小说卷/章、角色、世界观等带项目归属            继续按项目隔离
  -------------------------------------------------------------------------------------------------------------------------

关键源码：

-   `src/workbench/WorkbenchShell.tsx`
-   `src/workspace/useWorkspaceProjectContext.ts`
-   `src/workspace/activeProjectWriter.ts`
-   `src/components/files/FilesWorkspacePanel.tsx`
-   `src/lib/filesWorkspace/persist.ts`
-   `src/store/useFilesWorkspaceStore.ts`
-   `src-tauri/src/db/mod.rs`
-   `src-tauri/src/commands/clipboard.rs`
-   `src-tauri/src/clipboard/store.rs`
-   `src-tauri/src/capability/knowledge.rs`
-   `src-tauri/src/capability/context.rs`
-   `src-tauri/src/capability/schema.rs`
-   `src/components/capability/KnowledgeSection.tsx`
-   `docs/adr/0008-unified-project-identity-and-creation.md`
-   `docs/adr/0010-unified-project-context-and-lifecycle-workbench.md`
-   `docs/adr/0012-clipboard-static-encryption.md`

## 5. 功能域作用域分类

  ------------------------------------------------------------------------------------------------------------------------
  功能域                       数据归属                    关联方式                           页面行为
  ---------------------------- --------------------------- ---------------------------------- ----------------------------
  用户偏好、主题、快捷入口     全局                        无                                 全局页

  剪贴板条目/分组              全局                        可关联多个项目、任务、现场         全局页，支持当前项目过滤

  文件工作区布局/标签/导航     全局状态 + 项目状态         按 `global` 或 `project:<id>` 保存 混合页，显式切换现场

  操作系统文件/目录            不由项目工作空间拥有        路径引用、收藏或快捷入口           依据当前文件现场浏览

  知识库                       全局或项目                  文档可关联多个项目                 全局管理 + 当前项目视图

  Skill                        全局/项目/Agent             保留现有作用域模型                 按授权和上下文过滤

  任务                         全局记录                    `workspace_task_links` 多对多      全局任务中心，可按项目过滤

  Agent 会话/运行记录          全局记录                    项目、任务等资源关联               全局管理，可按项目聚合

  小说/漫剧/游戏专业数据       项目                        项目根外键                         项目页

  项目规划、里程碑、计划功能   项目/计划                   项目根与计划双聚合                 当前项目上下文

  资源管理面板                 全局系统资源                不通过项目拥有磁盘文件             全局页

  回收站                       操作系统/本机文件系统范围   不属于单个项目                     全局页

  安全保险箱                   当前本地用户配置            不自动关联项目                     全局安全域

  工作台模块排序/显隐          项目实例布局                `workspace_instances.project_id`   各项目独立

  应用外壳布局                 全局设置                    无                                 全局
  ------------------------------------------------------------------------------------------------------------------------

说明：

-   上表是数据与页面语义，不要求所有功能在本轮改造。
-   "任务全局"不等于任务不能属于项目工作流；它通过多对多关联进入一个或多个项目。
-   "文件工作区项目态"只表示文件浏览操作现场，不代表项目拥有目录，也不代表目录访问授权。
-   回收站和资源管理面板操作的是实际文件系统资源，不能因当前项目切换而缩小到项目根目录。

## 6. 全局项目上下文与页面生命周期

### 6.1 唯一项目切换入口

继续使用 `WorkbenchShell` 顶栏项目选择器及现有
`selectProject(projectId)`。

禁止：

-   项目中枢、规划、专业工作空间各自维护第二份当前项目 ID。
-   页面直接写 `workspace_active_project`。
-   以计划 ID 或 `dev_projects.id` 充当 `projectId`。
-   为进入全局页面而把全局活跃项目清空。

### 6.2 页面必须声明自身类型

每个页面在功能注册/页面元数据中声明：

``` ts
type PageScopeMode = "global" | "project" | "mixed";
```

建议约定：

-   Global 页面：不订阅项目切换作为数据刷新条件。
-   Project 页面：项目 ID 改变后立即清空旧项目内容，进入
    loading，再加载新项目。
-   Mixed 页面：保留全局部分，只清空并重载项目部分。

如果现有功能注册元数据暂不适合扩展，不要为此重构 Feature
Registry；先在页面模块内实现显式契约，再评估统一注册。

### 6.3 异步请求隔离

项目页面继续复用 `useWorkspaceProjectContext.ts` 的 generation 模式。

混合页面应遵循：

1.  请求开始时捕获 `projectId` 和 generation。
2.  项目切换时 generation 递增。
3.  项目私有数据立即清空或标记为不可展示，不能短暂挂在新项目名下。
4.  全局数据保持不变。
5.  响应提交前校验 generation、projectId 和组件挂载状态。
6.  过期响应不得更新当前页面，也不得将旧项目错误显示到新项目。
7.  写操作以用户点击时捕获的项目 ID 为目标，不读取异步完成时的最新项目
    ID。
8.  前端隔离不代替后端项目归属校验。

### 6.4 未选择项目

-   Global 页面正常工作。
-   Project 页面显示明确空态与项目选择入口，不自动选第一个项目。
-   Mixed 页面保留全局内容，项目区域显示"尚未选择项目"。
-   不允许把 `null` 当成"查询所有项目"。

## 7. 文件工作区设计

### 7.1 保留现有持久化结构

当前 `file_workspace_layouts` 已支持：

-   `global` 状态；
-   `project:<projectId>` 状态；
-   每个状态独立保存树形分栏、窗格、标签、活动标签、最近目录、固定目录、收纳标签和预览配置；
-   自定义模板和最近模板位于状态集合之外，属于全局模板。

保留上述结构，不新建文件工作区数据库表，不重写文件浏览引擎。

### 7.2 新增页面内现场切换

在文件工作区工具栏增加轻量作用域切换：

-   `当前项目`
-   `全局文件`

行为：

1.  当前项目已选中时默认进入"当前项目"。
2.  未选择项目时默认进入"全局文件"。
3.  用户切换到"全局文件"时，加载 `global` 状态；不得清空
    `workspace_active_project`。
4.  用户切回"当前项目"时，恢复 `project:<id>` 状态。
5.  项目 A、B 的文件现场独立；全局文件现场在所有项目之间共用。
6.  新项目没有保存现场时，继续沿用现有规则：以项目 `rootPath`
    初始化首个窗格。
7.  全局现场不自动打开当前项目根目录。
8.  两种现场都可以打开任意用户有权访问的目录；打开相同物理路径不复制文件。
9.  页面作用域切换不触发文件移动、复制、删除或项目根目录变更。

### 7.3 实现边界

建议修改：

-   `src/components/files/FilesWorkspacePanel.tsx`
    -   增加局部 `viewScope` 状态。
    -   将 hydration key 从单纯依赖 `project` 改为显式解析的 `global` /
        `project:<id>`。
    -   项目切换与视图作用域切换均使用代次保护。
    -   仅 project 模式传入项目根作为默认路径。
    -   显示当前现场标签。
-   `src/lib/filesWorkspace/persist.ts`
    -   保持现有版本化结构；除非新增字段确有需要，不升级版本。
    -   模板继续全局共享。
-   `src/store/useFilesWorkspaceStore.ts`
    -   确保 hydration、保存、切换状态 key 的写入顺序正确。
    -   旧项目状态不得写入新项目 key。
-   现有 `FilesWorkspacePanel.*.test.tsx` 与 `useFilesWorkspaceStore`
    测试。

### 7.4 不在本轮做的事情

-   不将文件复制到 Task Dock 私有目录。
-   不把 `rootPath` 当作文件权限沙箱。
-   不重建文件索引、目录缓存或文件操作服务。
-   不合并 Windows 文件管理器的物理文件语义与项目现场状态。
-   不强制把项目现场收藏夹迁移成全局收藏夹。当前收藏/最近目录仍按现场保存；未来如有明确需求，再单独设计"个人全局收藏"。

## 8. 剪贴板设计

### 8.1 归属规则

`clipboard_items`、`clipboard_groups` 继续是全局记录。

项目切换不得：

-   清空剪贴板；
-   只加载当前项目条目而隐藏其他全局记录作为唯一视图；
-   将条目从全局变成项目私有；
-   复制一份内容到项目表；
-   改变现有去重、加密、采集、分组、粘贴、保留期和清理行为。

### 8.2 项目关联模型

当前已有：

-   `clipboard_task_links`：剪贴板条目/分组与任务关联；
-   `clipboard_snapshot_links`：现场快照与剪贴板条目/分组关联。

当前尚无项目关联。

建议新增具备真实外键的关系表，而不是给 `clipboard_items` 增加单值
`project_id`：

``` sql
CREATE TABLE clipboard_item_project_links (
  item_id TEXT NOT NULL REFERENCES clipboard_items(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (item_id, project_id)
);

CREATE TABLE clipboard_group_project_links (
  group_id TEXT NOT NULL REFERENCES clipboard_groups(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (group_id, project_id)
);

CREATE INDEX idx_clip_item_project_project
  ON clipboard_item_project_links(project_id, item_id);

CREATE INDEX idx_clip_group_project_project
  ON clipboard_group_project_links(project_id, group_id);
```

实施前需核对现有迁移命名、索引风格、备份/恢复注册和实际表结构；上述 SQL
是目标形状，不得直接修改已发布迁移。

语义：

-   一个条目可以关联多个项目。
-   一个分组可以关联多个项目。
-   直接关联条目与通过分组关联可能同时存在，查询结果必须按条目 ID 去重。
-   项目视图中，条目命中条件为"直接关联项目"或"属于已关联项目的分组"。
-   取消项目关联只删除关系，不删除条目/分组。
-   删除项目由外键级联删除关系，不能级联删除剪贴板内容。
-   删除条目或分组只清理自身关系。
-   现有任务链接和现场快照链接语义保持不变。

### 8.3 UI

剪贴板仍然显示全局历史。增加：

-   全部内容；
-   当前项目关联；
-   未关联项目；
-   项目关联管理；
-   条目/分组详情中的关联项目列表。

项目切换时：

-   全局历史数据不清空；
-   当前项目关联筛选更新；
-   当前多选、详情、分页请求不得将旧项目结果提交到新项目；
-   默认不要把剪贴板永久锁定为"只看当前项目"，用户可随时返回全部内容。

### 8.4 安全与导出

-   项目关联不是 Agent 授权。
-   Agent 导出仍必须经过现有 `clipboard_export_preview` 和单次
    `confirmationToken` 门禁。
-   导出目标、项目、任务、内容指纹必须由后端重新验证。
-   不允许因为某条剪贴板内容关联当前项目，就自动导出该内容给 Agent。
-   关联表只保存 ID 和时间，不存正文、图片或敏感元数据；遵循 ADR-0012
    的加密边界。
-   备份/恢复必须纳入新关系表，并测试旧备份兼容；不得将本机 DPAPI 信封或
    CEK 混入项目关联数据。

### 8.5 可能涉及的文件

-   `src-tauri/src/db/mod.rs`：追加迁移。
-   `src-tauri/src/clipboard/store.rs`：关联 CRUD、过滤与去重查询。
-   `src-tauri/src/commands/clipboard.rs`：薄命令入口。
-   `src/lib/bridge.ts`：类型与 IPC 契约。
-   剪贴板 Store / 页面组件：项目过滤和关联交互。
-   备份/恢复表清单、测试与 ADR-0012 兼容测试。

不得将剪贴板关联 SQL 分散复制到多个 UI 页面。

## 9. 知识库设计

### 9.1 用户可理解的模型

产品层统一展示：

1.  **全局知识库**：个人通用资料，跨项目可用。
2.  **项目知识库**：归属一个项目，默认只在该项目范围内使用。
3.  **已关联的共享文档**：原文仍在其原始知识库，只是被一个或多个项目引用。

"可用"不等于"自动进入 Agent 上下文"。Agent 必须显式选择并经过授权。

### 9.2 当前兼容事实

当前 `knowledge_bases.kind` 支持：

-   `personal`
-   `project`
-   `workspace`

当前 `project_id` 与 v74 新增的 `workspace_id` 都引用
`workspace_projects.id`。因此当前实现中 `project` 与 `workspace`
并不是两个不同的项目身份。

`knowledge_links` 已支持 `target_kind='project'` 的文档级关联。

### 9.3 迁移策略

第一阶段不删除 `workspace` 类型，不修改历史记录，不重建表。

UI 先将：

-   `personal` 呈现为全局；
-   `project` 呈现为项目；
-   `workspace` 暂时按项目绑定资源兼容呈现，并在内部标记为 legacy。

在完成旧数据盘点、Agent Skill/Knowledge API
兼容评估和备份恢复测试后，再单独提出迁移：

1.  盘点 `kind='workspace'` 的所有记录。
2.  校验 `workspace_id` 是否仍对应有效 `workspace_projects.id`。
3.  有效记录映射到统一项目绑定字段。
4.  无效/已删除项目的记录进入"未归属知识库"状态，不能自动变成全局知识库。
5.  迁移前备份，迁移后校验文档数、分块数、链接数、索引状态和内容 hash。
6.  保留旧 IPC/API 的兼容读取，直至所有调用方迁移完成。

### 9.4 全局管理中心与项目视图

**全局知识管理中心：**

-   可以管理全部知识库；
-   能看到每个知识库的归属；
-   能查看全局文档被哪些项目引用；
-   能处理项目删除后留下的未归属知识库；
-   继续负责导入、重建索引、统计和删除。

**项目工作空间知识视图：**

-   展示当前项目知识库；
-   展示当前项目明确关联的全局文档；
-   可查看来源知识库和原始归属；
-   不展示其他项目的私有知识库；
-   取消关联不删除原始文档。

全局管理列表和项目上下文列表必须是不同查询意图，不要依赖前端下载全部数据后再伪装成权限过滤。

### 9.5 后端查询与绑定校验

建议在 `src-tauri/src/capability/knowledge.rs` 提供明确过滤参数：

``` ts
type KnowledgeScopeFilter =
  | { kind: "all"; /* 仅管理界面且需相应授权 */ }
  | { kind: "global" }
  | { kind: "project"; projectId: string }
  | { kind: "projectWithLinkedGlobal"; projectId: string };
```

具体 Rust DTO 命名以项目现有风格为准。

后端规则：

-   `global` 只返回个人/全局归属知识库。
-   `project` 必须显式带 `projectId`：返回当前项目拥有的知识库，
    以及「全局库中确有文档明确关联到该项目」的知识库作为文档来源。
-   文档级接口（列表 / 详情 / 检索 / 反向链接）必须接受同一个 `projectId`：
    项目视图下全局库只返回明确关联到该项目的文档，其他项目私有库不可见。
-   项目私有知识库 A 不得出现在项目 B 的查询中；A 的文档即使被关联到 B，
    也不得出现在 B 的列表、详情、检索或反向链接里。
-   **`knowledge_links` 只是资源关联，不是权限授权**；项目私有文档只能关联到
    所属项目，跨项目共享必须另行设计显式授权。
-   `knowledge_links.target_kind='project'` 的写入必须验证目标项目存在。
-   删除项目时清理或明确标记项目文档关联，不能留下被误判为有效的幽灵引用。
-   `knowledge_bases.project_id/workspace_id` 的 `ON DELETE SET NULL`
    会保留知识库；UI 必须把它显示为"未归属"，不能静默变成全局知识库。
-   全局管理接口的 `all` 查询必须受用户/Agent 权限约束；管理入口不得因为
    项目视图收紧而丢失导入、索引、重建、删除与未归属恢复能力。
-   **关联元数据的作用域**：项目视图请求文档详情/关联列表时，只返回「本项目合法可见」
    的关联：`target_kind='project'` 且目标即当前项目；`task` 需任务真实关联到该项目；
    `file` 需路径规范化后确实位于该项目 `root_path` 之下（拒绝 `..`、同名前缀与符号链接
    逃逸，不再只做字符串前缀比较）；
    `note`/`agent_session`/`workflow` 在项目视图一律隐藏（fail-closed，这些对象没有
    可靠的项目列）。全局管理视图（不传 `projectId`）仍返回全部关联，
    保证一个全局文档可以同时关联多个项目。

### 9.6 MCP `knowledge.read` 权限边界

MCP 知识工具（`taskdock_list_knowledge_bases` / `taskdock_search_knowledge` /
`taskdock_get_knowledge_document`）统一走 `src-tauri/src/mcp/knowledge_tools.rs`
的 `kb_access()` 判定，列表/搜索/详情不得各自实现一套放行规则。

| 授权形态 | 全局库（`personal` 且无项目绑定） | 项目私有库（`project`/`workspace`） | 未归属库（项目已删除） |
| --- | --- | --- | --- |
| 无 `knowledge.read` | 拒绝 | 拒绝 | 拒绝 |
| 仅全局 `knowledge.read`（`resource_id=''`）且 `project_rw` | 可读 | 需该项目 Grant，否则拒绝 | 拒绝 |
| 仅全局 `knowledge.read` 且 `readonly` | 可读 | 需该项目 Grant，否则拒绝 | 拒绝 |
| 仅知识库级授权（`resource_id=知识库 id`） | 仅该库可读 | 仅该库可读（与项目 Grant 独立） | 仅该库可读 |
| 知识库级 + 全局 | 按知识库级优先（`access='knowledge_base'`） | 该库可读 | 该库可读 |

约束：

-   **全局 `knowledge.read` 不是「读取所有知识库」**：它是高权限授权，但只覆盖全局库；
    项目私有库仍要项目 Grant。Agent 接入 UI（设置 → MCP 接入）已显式说明该范围。
-   **`readonly` 不代表可越过项目隔离**：只读 Agent 读取项目私有库同样需要项目 Grant；
    该语义由 `knowledge_readonly_requires_project_grant` 测试固定，不再作为全局只读例外。
-   **2026-12-01 起扩展到全部 MCP 项目私有资源**：项目清单、任务详情/任务上下文、
    项目/工作区 Skill、项目上下文装配都使用同一「Capability + 项目 Grant」判定；
    `agent_access::permissions::ensure_project_grant()` 与 `authorized_reads()` 已移除
    readonly 例外。`disabled` 身份的发现方法返回空集，读取与业务工具统一拒绝。
-   **`workspace` 类型知识库按项目归属处理**：`workspace_id` 复用 `workspace_projects.id`，
    与 `project` 类型共用同一项目 Grant 判定；`workspaceLegacy` 只是历史字段命名，
    不代表无主或全局。
-   **列表是需要全局授权的高权限操作**：只有知识库级授权时不能枚举库清单；
    搜索在「有授权但作用域内没有可读库」时返回空页，不把「无可读库」伪装成授权失败，
    更不会用空 `kb_ids` 表达「搜索全部」（`search_in_conn` 的 None 过滤是另一个入口）。
-   **`knowledge_links` 不参与授权**：关联只影响文档在项目视图中的可见性，
    不授予任何读取权限，也不扩大 MCP 可读集合。
-   **不泄露存在性**：不存在与无权访问使用同一错误文案与同一错误类型。

## 10. Agent Context、Skill 与权限边界

### 10.1 Context 组合

项目 Agent 的知识来源可由以下集合组成：

``` text
EffectiveContext(projectId) =
  ExplicitlySelectedGlobalKnowledge
  + ProjectOwnedKnowledge(projectId)
  + ExplicitlyLinkedDocuments(projectId)
  + ExplicitlyAuthorizedSkills(projectId, agentId)
  + ExplicitlyLinkedTasks(projectId)
  + ExplicitlyConfiguredMcpTools
```

以上是允许参与装配的来源集合，不是自动全部装配。仍须遵循上下文配置中的显式选择、字符预算、来源列表和能力校验。

### 10.2 当前实现（2026-11-25 修复后）

`src-tauri/src/capability/context.rs`：

-   `ContextProfile.project_id` 表示上下文配置归属项目。
-   `ContextConfig.kb_ids`、`skill_ids`、`task_ids`、`mcp_tools`
    是显式资源选择。
-   `validate_config(conn, config, ContextScope)` 同时校验资源存在与作用域归属：
    全局只允许全局知识库、不属于任何项目的任务、global/workspace/agent
    作用域内适用的 Skill；项目只允许本项目库、全局库、本项目任务与适用 Skill。
-   `save_impl()` 在**同一个写事务**内完成项目校验、资源校验与写入，
    避免「先检查后写入」之间资源被移动的竞态。
-   `assemble_impl()` 接收显式 `project_id`，装配前重新校验；知识检索与任务读取
    在 SQL 层再次按项目过滤，保存时通过不代表装配时仍有权限。
-   **草稿预览（2026-11-26）**：`assemble_impl()` 收到 `config` 时一律把它当作
    当前草稿配置（即使同时传了 `id`），`id` 只用于确认 Profile 是否存在并读取归属项目；
    只有「不传 config」的按 ID 装配（MCP / CLI）才读库内 `config_json`。
    草稿路径以请求项目为作用域，因此改完项目归属可直接预览并按新项目校验；
    非法跨项目资源仍由 `validate_config()` 拒绝，草稿不能绕过校验。
-   **归属标记（2026-11-26）**：`capability_contexts.scope_kind`
    （`global|project|orphaned`）与 `orphan_project_id` 决定上下文归属；
    `project_id` 存在即项目归属，`orphaned` 标记保留原项目 id，其余才是全局。
    孤儿 Profile 不能被 Agent 装配，也不能复制成全局副本；重新绑定项目后恢复可用。
-   MCP `taskdock_get_task_context` 入口先验 `context.read`，再按目标任务真实归属验
    `tasks.read`（全局或任务级）；同时把 Profile 的 `project_id` 传到装配层，并对
    **`readonly` 与 `project_rw` 都**调用 `agent_access::permissions::ensure_project_grant()`；
    选取 Profile 时按 `project_id` 精确匹配，孤儿行（`project_id` 为空）不会被自动选中。
-   **第三轮收口（2026-12-01）**：任务上下文的知识候选逐个过 `kb_access`，Skill 需
    `skills.read` + 作用域/项目 Grant，Profile 中越权或失效的 `kb_ids/skill_ids/task_ids`
    在装配前剔除并写入 `omittedKinds`；不得回退成「全部知识库」或「全部 Skill」。
    无 `workspace.read` 时 `taskdock://manifest` 返回剔除本机路径的版本。

开发时必须补齐后端校验，不能只在 UI 中隐藏不可选项。

### 10.3 必须执行的作用域规则

-   项目上下文只能装配当前项目拥有的知识库、明确关联到当前项目的全局文档，以及用户明确授权的全局知识库。
-   项目 A 的私有知识库不能因 Agent 同时具有全局 `knowledge.read`
    而自动进入项目 B 的上下文。
-   全局 Context Profile 不得静默读取项目私有知识。
-   临时上下文配置如果没有项目身份，不能把 `null` 解释成"所有项目"。
-   Skill 继续遵循现有 `global/project/workspace/agent`
    作用域；`workspace_id` 当前复用项目根身份，暂不与 Knowledge
    类型合并处理。
-   Agent 级 Skill 只有在有具体 Agent 身份时才可进入真实 Agent
    上下文；无 Agent 身份的预览不得假装已通过 Agent 级校验。
-   MCP 工具配置、项目 grant 和 capability 继续按 ADR-0008
    的授权模型执行。
-   `readonly` 只限制写，**不是**项目读取豁免：项目私有任务/知识/Skill/项目清单
    在 `readonly` 下同样要求项目 Grant；`project_rw` 读写均受 Grant 限制。
-   `disabled`/`revoked` 身份的 `tools/list`、`resources/list`、`prompts/list`
    必须为空集，读取类方法与业务工具统一拒绝；发现边界与业务权限边界分开表达。

### 10.4 授权与可见性分离

必须保留 ADR-0008 的四层判定：

1.  身份；
2.  scope；
3.  capability；
4.  项目 grant。

`readonly` 只作用于第 2 层（禁止写），不能跳过第 3、4 层。第 3 层的资源范围
（项目清单、知识库、任务）与第 4 层的项目 Grant 是“与”关系；任何一层缺失都 fail-closed。
Capability 之间不得互相替代（例如 `knowledge.read` 不能代替 `context.read`，
`projects.write` 不能代替 `projects.read`）。

项目关联只表示"该项目引用了资源"，不代表 Agent
有权读取、导出或修改该资源。

### 10.5 Context Profile 删除项目后的状态（orphaned）

`capability_contexts.project_id` 已发布的外键仍是 `ON DELETE SET NULL`，本轮**不重建表、
不改已发布迁移**，而是用 v100 追加归属标记：

| 状态 | 列值 | 行为 |
| --- | --- | --- |
| `project` | `project_id` 非空 | 正常项目上下文；保存/装配按项目校验 |
| `global` | `project_id` 空、`orphan_project_id` 空 | 全局上下文，不受项目删除影响 |
| `orphaned` | `project_id` 空、`orphan_project_id` 保留原项目 id | 保留用户配置；不能装配；UI 提示重新绑定或显式转全局 |

-   项目删除的唯一应用层入口 `project_hub::service::delete_project_tx` 会显式把归属该项目的
    Profile 标记为 orphaned；v100 的 `BEFORE DELETE` 触发器提供兜底（绕过应用层直接删库也生效）。
-   删除项目**绝不级联删除** Context 配置，也不把 `null` 解释为「全局」。
-   只包含全局知识库的项目 Profile 同样随项目删除变为 orphaned，不能因为内容都是全局资源就
    静默升级成全局上下文。
-   孤儿 Profile 可以改名/改配置但保持 orphaned；重新指定项目即恢复为 `project` 并清空
    `orphan_project_id`；孤儿不能被复制（复制会产出「全局副本」，必须先重新绑定）。
-   孤儿转全局只能由用户显式触发（UI「转为全局」→ `capability_context_orphan_to_global`），
    转换前按全局作用域重新执行 `validate_config`：项目私有知识库、跨项目任务等资源会被
    拒绝，不能借转换把项目资源带进全局；普通编辑/清空项目绝不会触发该转换。
-   恢复项目（同 id）或人工重新绑定后可再次装配；重新绑定前的装配请求返回明确错误，
    不返回空上下文、也不退化为全局。
-   备份/恢复使用按表 `SELECT *` 的通用导出，新增列随行往返；旧备份缺少这两列时按
    `global` / NULL 默认值恢复（不改变备份格式版本）。

## 11. 删除、归档与恢复语义

  ----------------------------------------------------------------------------------------------
  操作              项目私有数据                 全局数据                 关联关系
  ----------------- ---------------------------- ------------------------ ----------------------
  归档项目          保留，按产品规则限制写入     不变                     保留

  删除项目          按该领域既有删除策略处理     不删除                   删除或标记该项目关联

  取消资源关联      不适用                       原资源保留               只删除指定关系

  删除全局资源      不适用                       按全局资源自身规则删除   清理所有关联

  删除项目知识库    仅删除该知识库及其受管数据   不影响全局库             清理相关文档链接

  删除项目 Context  保留配置并标记 orphaned      不变                     保留原项目 id 供重新绑定
  ----------------------------------------------------------------------------------------------

额外要求：

-   项目删除流程必须显式考虑
    `clipboard_*_project_links`、`knowledge_links` 等多态/关系记录。
-   `capability_contexts` 不得随项目删除而级联删除，也不得静默转为全局（见 §10.5）。
-   对外部文件只保留引用；删除项目不得删除项目根目录或其中的用户文件。
-   知识库当前 `ON DELETE SET NULL` 的行为必须有"未归属知识库"UI
    和恢复路径。
-   项目删除、数据库迁移和备份恢复都必须有数据计数与外键完整性验证。
-   不得在本轮通过大范围级联删除来"清理干净"。

## 12. UI 统一规范

### 12.1 轻量作用域标识

每个页面在标题区域附近显示轻量作用域提示：

-   `全局`
-   `当前项目 · 项目名称`
-   `全局 + 当前项目 · 项目名称`

不新增第二个全局项目选择器，不用大面积卡片重复展示上下文。

### 12.2 各页面的具体行为

  页面              作用域提示           交互
  ----------------- -------------------- ------------------------------
  剪贴板            全局                 全部/当前项目关联/未关联
  文件工作区        当前项目或全局文件   页面内切换浏览现场
  知识库            全局 + 当前项目      全局管理与项目知识视图分开
  任务              全局                 项目过滤器，不改变任务所有权
  Agent 会话        全局                 项目/任务关联过滤
  小说/漫剧/游戏    当前项目             仅展示当前项目数据
  资源管理/回收站   全局                 不随项目根路径改变

### 12.3 文案与状态

-   显示"关联到项目"，不要显示"移动到项目"，除非真的发生所有权迁移。
-   显示"取消关联"，不要显示"删除"，除非删除的是资源本身。
-   未选择项目、项目已删除、关联失效、权限不足、数据加载失败必须使用不同状态。
-   混合页面不能把"全局数据为空"误报为"当前项目没有数据"。
-   UI 切换作用域不能偷偷改变全局项目选择。

## 13. 接口与模块边界

### 13.1 统一原则

-   现有 `ProjectContextProvider` 继续是项目选择上下文入口。
-   领域模块自己负责数据查询和领域规则，不让通用 ProjectContext
    变成万能数据仓库。
-   不创建一个横跨所有表、所有页面的万能 `ResourceService`。
-   只有重复出现且语义一致的关联操作，才考虑抽取共享辅助函数。
-   IPC Command 保持薄层；SQL、事务、关联校验放到对应领域服务。
-   每个新增关系必须明确唯一约束、删除行为、备份行为和权限判定。

### 13.2 不允许的设计

-   给每张全局表都增加 nullable `project_id`。
-   使用 `project_id = NULL OR project_id = ?`
    作为所有查询的默认可见规则。
-   把项目过滤仅放在前端。
-   把项目 ID 写进文件路径来模拟权限。
-   通过复制全局资源实现共享。
-   以项目关联代替 Agent 授权。
-   为解决某个页面问题再造一套项目 Store。
-   将 `workspace_projects`、`planning_projects`、`dev_projects`
    混成一个 ID 命名空间。

## 14. 分阶段实施计划

### Phase 0：架构基线与公共契约

范围：

-   将本规范评审后登记为正式架构决策。
-   为页面明确 global/project/mixed 行为。
-   建立跨页面的作用域测试矩阵。
-   复核项目删除、备份恢复、Agent 权限的现有边界。

验收：

-   项目根身份、计划身份、开发仓库身份没有变化。
-   不新增数据库迁移。
-   不改变已有全局项目选择器。
-   所有目标页面均有明确作用域声明。

### Phase 1：文件工作区（状态：已实现，待完整验收）

范围：

-   增加"当前项目/全局文件"切换。
-   复用现有 `global` 与 `project:<id>` 状态。
-   保护项目切换、视图切换和异步 hydration 的竞态。
-   保持全局模板、项目现场独立。

验收：

-   A、B、Global 三种现场互不覆盖。
-   切换项目不会改变全局项目选择以外的文件数据。
-   从 A 的全局文件视图切到 B，再返回 Global，原现场完整恢复。
-   同一物理目录可从多个现场打开，不复制、不移动。
-   旧布局和旧设置无需迁移即可恢复。

### Phase 2：剪贴板项目关联（状态：已实现，待完整验收）

范围：

-   追加关系表迁移。
-   关联条目/分组到多个项目。
-   当前项目筛选和取消关联。
-   备份/恢复与项目删除清理。
-   保留 ADR-0012 加密与 Agent 导出门禁。

验收：

-   同一条目可同时关联 A、B。
-   项目 A 只显示 A 关联内容，不影响全部历史。
-   取消关联不删除条目。
-   删除项目不删除剪贴板内容。
-   备份恢复后关联关系完整。
-   原有剪贴板采集、加密、分组、粘贴、清理回归通过。

### Phase 3：知识库全局/项目统一呈现（状态：已实现，本轮补关联信息作用域，待完整验收）

范围：

-   全局管理列表与项目视图分开。
-   展示全局知识库、项目知识库、关联文档来源。
-   处理 `workspace` 旧类型的兼容展示：`workspace_id` 复用 `workspace_projects.id`，
    按项目归属处理，不再显示为「旧工作区」。
-   补齐项目链接校验与删除清理。
-   为未归属知识库提供显式恢复入口。

验收：

-   项目 A 不会看到项目 B 的私有知识库。
-   全局知识库可被多个项目使用，不复制正文。
-   文档取消关联后原文仍在原知识库。
-   项目删除后保留的知识库不会被误认为全局库。
-   旧数据、索引、文档数、分块数和内容 hash 不丢失。
-   **`knowledge_links` 只是资源关联，不是权限授权**：B 的私有文档即使被关联到
    A，也不得让 B 的整个知识库进入 A 的项目视图，也不得让该文档在 A 的列表/详情/
    检索/反向链接中可见。
-   项目视图中的全局知识库只展示明确关联到该项目的文档；全局管理入口仍可管理全部文档。
-   项目私有文档只能关联到所属项目；跨项目共享需要另行设计显式授权。
-   项目视图的文档详情/关联列表只返回本项目可见关联，不暴露其他项目的关联 id 或标签；
    全局管理视图仍能看到一个全局文档关联的所有项目。

### Phase 4：Agent Context 作用域闭环（状态：功能实现完成，待正式 Release 验收；原状态：待修复）

范围：

-   `validate_config()` 校验资源与 Context Profile 的项目归属。
-   `assemble_impl()` 校验项目知识、全局知识和关联文档的来源。
-   校验 Skill 的 project/workspace/agent 作用域。
-   将临时上下文的项目身份显式化。
-   复核 CLI、MCP、REST 和 UI 入口使用同一授权规则。

验收：

-   A 项目 Agent 不能读取 B 项目私有知识。
-   全局知识必须显式选择后才进入上下文。
-   关联到 A 的全局文档可被 A 使用，但不会变成 A 的私有文档。
-   项目关联不会绕过 capability/grant。
-   Context 预览来源列表能显示资源归属与关联来源。
-   **Context Project Grant**：`scope=project_rw` 的 Agent 调用
    `taskdock_get_task_context` 时，必须先持有目标项目 Grant；
    `knowledge.read` 全局能力不等于可读所有项目私有数据。
-   任务关联多个项目时，未指定 `project_id` 不得静默取第一个；
    只能从已授权项目中唯一确定，否则要求显式指定。
-   Profile 的 `project_id` 必须传到装配层；临时配置不能把项目上下文退化成全局上下文。
-   项目不存在、任务不存在、无权访问使用统一文案，避免泄露资源存在性。
-   **草稿预览**：改规则/知识库绑定/项目归属后立即预览必须反映草稿；未保存的新 Profile
    可直接预览；草稿不能绕过 `validate_config()`。
-   **孤儿 Profile**：删除项目后原 Profile 保留 `orphan_project_id`、状态为 orphaned，
    不会变成 Global，也不能被 Agent 装配；重新绑定项目后恢复。
    只有用户显式「转为全局」才允许清除孤儿标记，且转换前必须按全局作用域重新校验资源。
-   **MCP `knowledge.read` 边界**：全局授权只覆盖全局库；项目私有库（含 workspace 绑定）
    还要求项目 Grant；知识库级授权只放行该库；`readonly` 与 `project_rw` 一样需要项目
    Grant；列表/搜索/详情授权结果一致。
-   **file 关联边界**：项目视图只显示规范化后确实位于项目根内的文件关联，
    `..`、同名前缀目录、符号链接逃逸一律隐藏；全局管理视图保留全部关联。

### Phase 5：全局一致性治理

范围：

-   审查任务、笔记、Agent 会话、暂存、资源链接等全局对象的项目关联体验。
-   统一"关联/取消关联/按项目筛选"的文案和操作。
-   仅在出现稳定重复需求时提取共用关联能力。

验收：

-   不重复开发多个相似但不兼容的项目关联机制。
-   不引入全局万能服务。
-   不改变各领域唯一数据来源。

## 15. 重点文件与函数级任务清单

  -----------------------------------------------------------------------------------------------------------------------------
  模块                    文件/函数                                                工作内容
  ----------------------- -------------------------------------------------------- --------------------------------------------
  项目上下文              `src/workbench/WorkbenchShell.tsx`                       保持唯一项目选择器和
                                                                                   Provider，不增加第二份状态

  项目异步隔离            `src/workspace/useWorkspaceProjectContext.ts`            作为项目页面 generation
                                                                                   参考；必要时提取可复用的轻量请求代次工具

  项目持久化              `src/workspace/activeProjectWriter.ts`                   保持唯一写入所有权

  文件工作区              `FilesWorkspacePanel` hydration effect                   支持页面内 viewScope 与 stateKey

  文件持久化              `src/lib/filesWorkspace/persist.ts`                      复用 `global` / `project:<id>`，保留全局模板

  文件 Store              `src/store/useFilesWorkspaceStore.ts`                    保证 stateKey 切换和持久化写入不串位

  剪贴板数据库            `src-tauri/src/db/mod.rs`                                追加项目关联表迁移，不修改已发布迁移

  剪贴板服务              `src-tauri/src/clipboard/store.rs`                       项目关联 CRUD、查询、去重与分页

  剪贴板命令              `src-tauri/src/commands/clipboard.rs`                    暴露薄命令并复用现有校验

  前端 IPC                `src/lib/bridge.ts`                                      增加严格类型和参数

  知识库                  `src-tauri/src/capability/knowledge.rs`                  明确作用域过滤、项目链接验证和孤儿数据处理

  知识库 UI               `src/components/capability/KnowledgeSection.tsx`         全局管理和项目视图分离

  Context                 `src-tauri/src/capability/context.rs::validate_config`   校验所选知识、Skill、任务和项目的兼容性

  Context                 `src-tauri/src/capability/context.rs::assemble_impl`     装配前再次执行服务端作用域校验；草稿 config 优先、孤儿 Profile 拒绝装配

  Context                 `src-tauri/src/capability/context.rs::row_to_context`      scope_kind / orphan_project_id 归一化，孤儿不得显示为全局

  Context 孤儿恢复        `src-tauri/src/capability/context.rs::orphan_to_global_impl`  显式转全局，转换前按全局作用域校验资源

  Context 删除项目        `src-tauri/src/project_hub/service.rs::delete_project_tx`  显式标记 orphaned，不级联删除用户配置

  MCP 知识授权            `src-tauri/src/mcp/knowledge_tools.rs::kb_access`          列表/搜索/详情统一授权；项目私有库（含 workspace）按项目 Grant，readonly 同样受限

  Knowledge Schema        `src-tauri/src/capability/schema.rs::MIGRATION_100`       追加 scope_kind / orphan_project_id 与删除前触发器，只追加迁移

  Knowledge 关联          `src-tauri/src/capability/knowledge.rs::read_links`        项目视图过滤关联元数据，全局视图保留全部

  Knowledge 文件边界      `src-tauri/src/capability/knowledge.rs::path_within_project_root`  规范化路径包含判定，拒绝 `..`/同名前缀/符号链接逃逸

  文档                    `docs/adr/README.md`                                     方案 Accepted 后登记 ADR-0013

  文档                    本文件（`docs/architecture/TaskDock-Global-Project-Data-Scope-Architecture.md`）  维护本规范与实施状态（唯一权威文件，避免两套规范并存）
  -----------------------------------------------------------------------------------------------------------------------------

具体开发前，执行者必须重新读取这些文件的最新内容和 Git
Diff。上表是入口清单，不是允许覆盖现有未提交修改的授权。

## 16. 测试与独立验收矩阵

### 16.1 项目切换

-   A → B → A 快速切换，旧请求不能覆盖新项目。
-   A 页面未完成请求时切到 B，A 的错误和数据不能出现在 B。
-   Global 页面在 A → B 时不重新初始化全局数据。
-   Mixed 页面保留全局部分，只更新项目部分。
-   未选择项目时，Project 页面不自动选择第一个项目。

### 16.2 文件工作区

-   global、project A、project B 三种现场持久化互不覆盖。
-   视图切换不改变 `workspace_active_project`。
-   hydration 迟到、设置加载迟到、连续切换时不恢复错误现场。
-   全局模板可在所有现场应用；项目标签和目录历史不串位。
-   目录不存在时保留失效提示，不删除持久化现场。

### 16.3 剪贴板

-   一条记录关联多个项目。
-   项目过滤结果正确且去重。
-   取消关联不删除原始内容。
-   删除项目只删除关联。
-   分组关联与条目直接关联同时存在时不重复展示。
-   加密开启/关闭、历史迁移、备份恢复不破坏关联。
-   Agent 导出仍受预览和确认 token 约束。

### 16.4 知识库与 Agent

-   全局知识库与项目知识库分开展示。
-   项目 A 的私有知识不进入 B。
-   全局文档可明确关联多个项目。
-   取消关联不删除原文。
-   删除项目后未归属知识库有明确状态。
-   Context Profile 项目与资源项目不兼容时，后端拒绝保存或装配。
-   仅有全局 `knowledge.read` 不等于可读取所有项目私有数据。
-   无具体 Agent 身份的预览不能装配 agent 级 Skill。
-   CLI、MCP、REST 与 UI 不得出现不同授权结果。

本轮（2026-11-26）新增/固定的用例：

-   MCP：无 `knowledge.read` 时列表/搜索/详情全部拒绝；只有知识库级授权只能读该库；
    有 A 项目 Grant、无 B Grant 时不能读 B 私有库；全局授权不会读取未归属库；
    `readonly` 与 `project_rw` 一样需要项目 Grant（不再有全局只读例外）；
    `workspace` 绑定按项目 Grant 判定；可见库为空时搜索返回空页而不是「搜索全部」；
    不存在与无权使用同一文案。
-   Context：改规则/改知识库绑定/改项目归属后立刻预览必须用草稿配置；
    非法跨项目配置仍被拒绝；未保存的新 Profile 可直接预览；孤儿 Profile 装配被拒绝；
    孤儿只能显式转全局（项目私有资源在转换时被拒绝），普通编辑不触发转换。
-   删除项目：应用层入口与直接删库（触发器兜底）都把 Profile 标记为 orphaned；
    只含全局知识库的项目 Profile 也不会变成全局；全局 Profile 不受影响；
    改名保持 orphaned；孤儿不能复制；重新绑定后恢复装配。
-   知识关联：全局文档同时关联 A、B 时，A 视图看不到 B 的关联元数据，
    全局管理视图仍看到全部；项目视图删不到其他项目关联；`..` 逃逸与同名前缀目录
    的文件关联在项目视图不可见、不可删。
-   KnowledgeSection：搜索被查询条件/作用域作废后按钮恢复；搜索不占用写操作 busy；
    搜索失败清空旧结果；项目切换清空旧文档/详情/搜索结果。

### 16.5 数据库与迁移

-   迁移只追加，不修改已发布迁移。
-   外键检查通过。
-   备份/恢复往返后关系计数一致。
-   项目删除后的关联计数符合预期。
-   旧版数据库和旧备份可正常升级/恢复。
-   所有测试必须记录本轮真实执行命令与退出状态。
-   v100 迁移：追加列 + 删除前触发器，不重建表、不改已发布迁移；旧库升级后历史
    `project_id` 非空行回填为 `scope_kind='project'`；备份恢复后归属标记一致。
    本任务固定占用 v100，并行任务后续追加的 v101 与本迁移无依赖关系。

### 16.6 本轮执行记录（2026-11-26，真实命令与退出码）

| 命令 | 范围 | 结果 |
| --- | --- | --- |
| `npm run typecheck` | 全前端 | 退出码 0 |
| `npx vitest run src/components/capability/ContextSection.test.tsx` | Context 草稿/孤儿 UI | 7 passed |
| `npx vitest run src/components/capability/KnowledgeSection.test.tsx` | 作用域/搜索异步 | 13 passed |
| `npx vitest run src/components/settings/McpAccessSection.test.tsx` | Agent 接入权限范围说明 | 14 passed |
| `npm test`（全量） | 前端全量 | 6531 passed / 22 failed；失败文件均不在本轮改动范围，与本轮无关 |
| `npm run arch:guard` | 架构守卫（报告模式） | 退出码 0；DUP-001 平行源码树为历史基线 |
| `cd src-tauri && cargo test --lib` | Rust 全量单元测试 | 3244 passed / 2 failed / 14 ignored，退出码 101；两条失败与本轮改动无关（见下） |
| `cargo test --lib mcp::tests::knowledge` | MCP 知识库授权契约 | 8 passed |
| `cargo test --lib capability::context::tests` | 草稿预览 + 孤儿归属 | 6 passed |
| `cargo test --lib capability::knowledge::tests` | 关联作用域与知识库 | 16 passed |

全量 `cargo test --lib` 的两条失败（均未修改相关文件，工作区 `git diff` 为空）：

-   `commands::projection_window::tests::decide_update_snaps_side_width_on_first_attach_and_rotation`：
    单独执行同样失败（`assertion left == right failed: left: Bottom, right: Side`），
    属 HEAD 既有失败，与本轮数据作用域改动无关。
-   `mobile_sync::server::tests::push_adopts_valid_trace_discards_invalid_and_reuses_session`：
    全量并发执行时失败，单独执行通过，属并发负载下的既有不稳定用例。

本轮数据作用域相关的全部用例均通过，包括
`db::tests::every_historical_schema_version_upgrades_to_latest_without_losing_rows`（v100 升级链）、
`commands::backup::tests::backup_registry_covers_every_schema_table`、
`commands::backup::tests::full_bundle_packages_and_restores_clipboard_assets_and_modules`（剪贴板全量备份/恢复）、
`commands::backup::tests::backend_round2_workspace_resources_roundtrip_full_and_quick`（全量 + 快速备份往返）、
`capability::context::tests::deleted_project_leaves_context_orphaned_not_global`、
`capability::knowledge::tests::link_metadata_respects_project_scope` 及 8 条 MCP 授权用例。

说明：测试记录只承认本轮真实执行结果；历史轮次的通过结论不能替代本轮回归。日志位于
`tmp/acceptance/global-project-data-scope-phase4/`。

第三轮风险收口（同日追加）的真实执行：

| 命令 | 范围 | 结果 |
| --- | --- | --- |
| `npm run typecheck` | 全前端 | 退出码 0 |
| `npm run arch:guard` | 架构守卫（报告模式） | 退出码 0；DUP-001/CIRC-001 为历史基线 |
| `npx vitest run src/components/capability/ContextSection.test.tsx` | Context 孤儿转全局 UI | 8 passed |
| `npx vitest run src/components/capability/KnowledgeSection.test.tsx` | 作用域/搜索异步 | 13 passed |
| `npx vitest run src/components/settings/McpAccessSection.test.tsx` | Agent 接入权限范围说明 | 14 passed |
| `cargo test --lib mcp::tests::knowledge` | MCP 知识库授权（含 workspace/readonly） | 9 passed |
| `cargo test --lib capability::context::tests` | 孤儿显式转全局 | 7 passed |
| `cargo test --lib capability::knowledge::tests` | file 关联路径边界 | 17 passed |
| `cd src-tauri && cargo test --lib` | Rust 全量 | 3261 passed / 4 failed / 14 ignored，退出码 101 |
| `npm test` | 前端全量 | 6557 passed / 30 failed；失败文件均不在本轮改动范围 |

全量失败处理：`sealed_bundle_exports_portable_plaintext_from_encrypted_source`
与 `large_log_export_is_bounded` 单独复跑通过（并发资源竞争）；
`migration_v101_creates_tables_and_registers_backup` 为并行任务未完成改动；
`decide_update_snaps_side_width_on_first_attach_and_rotation` 为 HEAD 既有失败。
前端 12 个失败文件隔离复跑后 3 个通过、9 个仍失败（21 条），均未改动。
第三轮日志位于 `tmp/acceptance/global-project-data-scope-phase5/`，含
`README.md`、`cargo-targeted.log`、`cargo-test-lib.log`、`vitest-full.log`、
`vitest-failed-rerun.log`。

## 17. 回滚策略

-   Phase 1 文件现场切换若失败，撤回新增 UI 行为，保留原 `global` /
    `project:<id>` 数据格式。
-   Phase 2
    剪贴板关联若失败，只回滚新增关系表和关联入口；不得删除或重写剪贴板正文、图片和加密信封。
-   Phase 3 知识库 UI 若失败，恢复旧列表展示；不得删除历史知识库或文档。
-   Phase 4 Agent Context
    若失败，默认拒绝不兼容资源装配，不得为了兼容而放宽跨项目访问。
-   所有数据迁移先备份、校验、再执行；任何失败保留原数据和诊断证据。
-   不允许用跳过测试、忽略错误或清空数据制造"回滚成功"。

## 18. 明确不做的事情

本轮不做：

1.  新建第二套 Project / Workspace 主表。
2.  把所有数据表改造成带 `project_id` 的统一模型。
3.  把剪贴板改为项目私有存储。
4.  复制全局知识文档到每个项目。
5.  将文件工作区变成项目文件托管系统。
6.  将项目关联等同于 Agent 授权。
7.  重写任务系统、知识检索系统或文件管理引擎。
8.  一次性重构所有全局页面。
9.  在没有旧数据盘点的情况下合并 `personal/project/workspace`。
10. 在本规范之外顺带修改项目生命周期、计划身份或 Agent 授权架构。

## 19. 决策状态与下一步

本文件为架构基线草案。建议评审顺序：

1.  先确认"当前项目是上下文，不是所有数据容器"这一核心原则。
2.  确认任务、剪贴板、笔记等全局资源通过关联进入项目，而不是转移所有权。
3.  确认文件工作区增加页面内全局/项目现场切换。
4.  确认知识库以全局管理中心 + 项目视图 + 文档级共享关联呈现。
5.  确认 Agent Context 必须在后端执行作用域校验。
6.  通过评审后将本规范登记为 ADR-0013，并按 Phase 0 → Phase 4 分批开发。

**最终架构原则：项目是 Task Dock 管理工作生命周期的核心组织对象，但不是
Task Dock
所有功能的数据容器。全局工具独立存在，项目负责组织、关联和使用这些工具产生的资源。**
