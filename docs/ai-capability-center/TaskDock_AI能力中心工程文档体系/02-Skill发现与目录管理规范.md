# 02 Skill 发现与目录管理规范

## 1. 设计目标

Skill 必须按**目录型技能包**管理，而不是按单个 `SKILL.md` 文件管理。

能力中心需要回答：

-   当前 Task Dock 接入了哪些 Agent？
-   每个 Agent 从哪些位置发现 Skill？
-   每个 Skill 的物理目录在哪里？
-   Skill 属于哪个 Agent、用户、项目或工作区？
-   Skill 目录中有哪些脚本、参考文档、提示词和资源？
-   同名 Skill 是否来自不同目录、版本或内容？
-   哪些文件可以预览、编辑，哪些操作会修改原始目录？
-   哪个 Agent 实际能读取该 Skill？

## 2. 核心概念

### 2.1 Skill Package

一个完整的目录型技能包。通常以目录为边界，包含 `SKILL.md`
及零个或多个附属目录/文件。

Skill Package 是内容概念，不等于安装位置。

### 2.2 Skill Source Root

Agent 或用户用于发现 Skill
的根目录，例如用户级、项目级、工作区级或自定义根目录。

### 2.3 Skill Installation

Skill Package 在某个 Agent、某个项目或某个作用域下的实际安装/发现实例。

同一个 Skill Package 可以存在多个
Installation。即使名称相同，也不能直接认定为同一份内容。

### 2.4 Agent Adapter

某个 Agent 的目录规则适配器。它定义该 Agent 的 Skill
搜索目录、作用域、发现方式和路径规则。

**Agent Adapter 必须基于 Task Dock 当前真实接入的 Agent
清单及其实际目录约定建立。不得凭空创建 Agent 名称或假设所有 Agent
共用同一目录。**

## 3. 发现架构

``` mermaid
flowchart TB
  REG[当前已接入 Agent 注册表]
  ADAPTER[Agent Skill Adapter Registry]
  ROOTS[用户级/项目级/工作区级/自定义目录]
  SCAN[目录扫描器]
  MANIFEST[SKILL.md 解析器]
  FILES[文件分类与元数据提取]
  HASH[内容哈希与重复识别]
  VALIDATE[路径、安全、完整性校验]
  CATALOG[统一 Skill Catalog]
  UI[Skill 专业管理工作台]

  REG --> ADAPTER
  ADAPTER --> ROOTS
  ROOTS --> SCAN
  SCAN --> MANIFEST
  SCAN --> FILES
  MANIFEST --> VALIDATE
  FILES --> VALIDATE
  VALIDATE --> HASH
  HASH --> CATALOG
  CATALOG --> UI
```

## 4. Agent 目录适配器

### 4.1 适配器必须提供的信息

每个 Adapter 至少需要描述：

  字段                 说明
  -------------------- ----------------------------------------
  `agentId`            Task Dock 内部稳定 Agent 标识
  `agentDisplayName`   用户可见名称
  `adapterVersion`     目录规则版本
  `supported`          当前版本是否支持 Skill 发现
  `sourceRoots`        可发现的目录根
  `scope`              user / project / workspace / custom
  `pathResolver`       根据用户目录、项目根目录解析实际路径
  `discoveryPolicy`    扫描策略、排除规则和大小限制
  `capabilities`       是否支持只读发现、受管安装、卸载或同步
  `diagnostics`        不支持、路径不存在、权限不足等诊断信息

### 4.2 目录来源类型

-   **Agent User Root**：某个 Agent 的用户级 Skill 目录。
-   **Agent Project Root**：某个 Agent 在项目内使用的 Skill 目录。
-   **Workspace Root**：Task Dock 工作区或项目工作区约定的目录。
-   **Custom Root**：用户显式添加的目录。
-   **Task Dock Managed Root**：由 Task Dock 管理的 Skill 存储目录。

### 4.3 规则来源优先级

1.  当前 Agent 集成模块已经提供的路径解析能力。
2.  Agent 官方文档/当前版本明确规定的目录约定。
3.  用户显式配置的自定义目录。
4.  经验证后写入的版本化 Adapter 配置。

不得在 React 组件中拼接 Agent 专属路径。路径解析和目录发现应放在
Rust/统一服务层，使用跨平台 `Path` API。

### 4.4 扫描策略

-   初次进入可按需扫描。
-   提供用户主动重新扫描。
-   可支持后台增量扫描，但必须可取消、可诊断。
-   项目切换时只扫描当前项目相关的项目级根，不应重新扫描所有无关目录。
-   不得只扫描固定数量的项目。
-   扫描失败按目录记录，不得静默吞掉。
-   对不存在目录、无权限目录和不支持的 Agent 显示不同状态。

## 5. Skill 目录解析规则

### 5.1 基本识别

-   一个目录是否为 Skill，优先依据其 `SKILL.md` 和对应 Agent 约定判断。
-   `SKILL.md` 缺失时，可显示为"疑似/不完整技能目录"，不得伪装成有效
    Skill。
-   元数据解析失败时保留原始内容，并展示解析错误。
-   未识别的 Frontmatter 字段不得丢弃。
-   简介可使用 YAML 折叠或字面多行标量。列表和详情展示解析后的内容，保留原始 Frontmatter 供查看与编辑。读取历史安装时，打开详情可从原有说明恢复只保存了多行标记的简介。Windows 换行的 Markdown 同样识别章节、流程和规则表。
-   文件树必须展示完整相对路径，但不应默认读取全部文件内容。
-   受管副本首次导入、重新导入时同步文件索引。历史版本只保存了部分受管安装的目录与说明，这些安装在首次访问文件列表时补建索引，使使用指南和文件树都能定位原有资源。

### 5.2 文件分类

分类是 UI 和安全分析的辅助元数据，不应改变源文件本身。

  ---------------------------------------------------------------------------------------------------
  分类                    常见目录/类型                            展示方式
  ----------------------- ---------------------------------------- ----------------------------------
  主说明                  `SKILL.md`                               Markdown 渲染、原文查看、受控编辑

  Scripts                 `scripts/`、`.py`、`.js`、`.ts`、`.sh`   语法高亮、静态风险提示、只读预览
                          等                                       

  References              `references/`、文档类文件                Markdown/文本/支持格式预览

  Prompts                 `prompts/`、提示词模板文件               预览、复制、版本差异

  Assets                  `assets/`、图片、模板、静态资源          图片/文本/文件元信息预览

  Examples                `examples/`、示例输入输出                预览、复制

  Other                   未归类文件                               文件类型图标、元数据、受限预览
  ---------------------------------------------------------------------------------------------------

不能假设每个 Skill
都具有这些目录。分类应根据路径、扩展名、MIME/文件签名和可用解析器综合判断。

### 5.3 文件树

必须支持：

-   多级目录展开/折叠。
-   文件与文件夹图标区分。
-   文件大小、扩展名、修改时间（可获得时）。
-   文件数量统计。
-   搜索文件名。
-   当前选中路径和面包屑。
-   长路径截断但可复制完整路径。
-   大目录按需加载或虚拟滚动。
-   文件类型过滤。
-   预览失败的明确反馈。

## 6. 逻辑模型：Skill 与 Installation 分离

以下是目标领域模型，不代表要求照抄为同名数据库表。

``` mermaid
erDiagram
  AGENT_ADAPTER ||--o{ SKILL_SOURCE_ROOT : defines
  SKILL_SOURCE_ROOT ||--o{ SKILL_INSTALLATION : discovers
  SKILL_PACKAGE ||--o{ SKILL_INSTALLATION : installed_as
  SKILL_INSTALLATION ||--o{ SKILL_FILE : contains
  SKILL_INSTALLATION ||--o{ SKILL_SCAN_RESULT : scanned_by

  AGENT_ADAPTER {
    string agent_id
    string adapter_version
    string support_status
  }
  SKILL_SOURCE_ROOT {
    string root_id
    string agent_id
    string scope
    string resolved_path
  }
  SKILL_PACKAGE {
    string package_id
    string logical_name
    string content_hash
  }
  SKILL_INSTALLATION {
    string installation_id
    string package_id
    string agent_id
    string scope
    string source_path
    string source_kind
    string status
  }
  SKILL_FILE {
    string file_id
    string installation_id
    string relative_path
    string category
    integer size_bytes
  }
  SKILL_SCAN_RESULT {
    string scan_id
    string root_id
    string status
    string diagnostic
  }
```

### 6.1 身份与重复规则

-   名称不是唯一身份。
-   物理路径不是跨设备稳定身份。
-   内容哈希用于识别相同内容，不可单独作为所有生命周期操作的身份。
-   同名不同内容必须并列显示。
-   同一内容在不同 Agent 路径中可识别为"内容相同的多个安装实例"。
-   用户修改一个安装实例时，不得静默修改其他 Agent 的副本。
-   导入 Task Dock Managed Root
    时，必须明确是复制、移动还是建立引用关系。

### 6.2 归属与可用性

每个 Installation 至少展示：

-   Agent 归属。
-   作用域（用户/项目/工作区/自定义/受管）。
-   来源目录。
-   当前项目（适用时）。
-   是否启用/可用（如果该 Agent 有此语义）。
-   最近扫描时间。
-   完整性状态。
-   内容哈希/版本信息（可计算时）。

不能将"目录被扫描到"解释为"Agent 一定会加载它"。Agent
的实际加载规则必须由 Adapter 的能力和已验证行为决定。

## 7. Skill 工作台 UI

### 7.1 桌面宽屏布局

推荐三层结构：

``` text
┌────────────────────────────────────────────────────────────────────┐
│ Skill 标题 / 搜索 / Agent 筛选 / 作用域 / 扫描 / 导入 / 添加目录    │
├───────────────┬────────────────────────┬───────────────────────────┤
│ Agent 与来源  │ Skill 目录/结果列表    │ Skill 详情与文件预览      │
│               │                        │                           │
│ Agent A       │ code-review            │ 概览 / 文件 / 风险 / 来源 │
│  用户级       │ 描述、版本、路径       │                           │
│  项目级       │                        │ 文件树                    │
│ Agent B       │ web-research           │ ├─ SKILL.md               │
│  用户级       │ 描述、版本、路径       │ ├─ scripts/               │
│ 自定义目录    │                        │ ├─ references/            │
│ 受管技能      │ document-writer        │ └─ prompts/               │
│               │                        │                           │
└───────────────┴────────────────────────┴───────────────────────────┘
```

### 7.2 详情区分层

-   **使用指南**默认打开。从当前安装实例的 `SKILL.md` 展示用途、需要准备的材料、预期产出和使用步骤。保留作者说明的顺序。使用当前安装的文件索引核对引用，步骤中提及的包内提示词、模板和脚本可直接预览并返回。项目文件和将来的产物仍可以作为说明文字出现。没有可识别步骤时展示作者章节或原文节选，解析达到上限时提示范围。
-   作者给出「场景 / 起点」表时，使用者可按任务跳到对应步骤或原文章节。编号流程保留子步骤、适用条件、命令参数及示例。步骤中明确读取的数据表如只写了文件名，展开时用当前安装索引核对；能确认唯一文件才提供预览。保存命令会产生的路径按作者说明展示，与安装包中的文件分开。
-   作者按「操作 / 用途 / 手册」提供目录时，首屏按任务分类并列展示可选操作，有审查分类时优先展示。选中操作后，按需读取当前安装里对应的手册，展示报告内容、修改优先级及作者提到的收尾和复查动作。可按审查发现选用修改操作，复制带来源的请求到对话中，或返回原审查继续查看。多平台手册可切换版本。浏览指南与复制请求均不会执行 Skill 或产生评分。
-   设计指南提供规则与替代做法时，将两者放在一起，并保留作者限定的适用对象和例外。适用对象有专用手册时，选择后读取该手册的规则和限制。处理已有页面时，按作者给出的流程区分只审查与继续修改，可回到对应原文章节核对条件。
-   **文件资源**提供按目录分页的文件树和只读预览。模板可以核对成品结构，提示词可以复制，脚本可以阅读。指南和原文中的包内引用按当前安装实例读取，读取失败时展示实际原因。
-   **来源与风险**集中展示 Agent 归属、来源、作用域、加载状态、可用的哈希、风险提示和管理操作。风险等级、缺失状态和解析异常在详情标题区可见。
-   **Metadata**：Frontmatter 原始字段和解析字段。
-   **Security**：脚本清单、可疑模式、路径风险、解析警告。
-   **History**：扫描记录、变更记录（系统具备记录能力后展示）。

### 7.3 关键交互

-   点击 Agent 节点过滤对应 Skill。
-   点击来源目录查看该目录扫描结果。
-   点击 Skill 列表项打开右侧详情。
-   窄窗口点击列表项进入占满工作区的详情，可通过顶部导航切回安装实例列表或来源。顶部导航保持完整高度，搜索与筛选保持可见，结果在下方独立滚动。
-   列表项的名称、风险和归属信息便于浏览。说明在当前宽度内可完整展示两行时直接显示，在超出两行时提供预览，展开与收起入口都在同一段正文后。标题打开详情，卡片底部直接提供启用、作用域及适用的删除操作。作者原文可从详情区查看 `SKILL.md`。
-   点击文件树节点预览对应文件。
-   提供复制路径、在文件管理器中打开、重新扫描。
-   发现型 Skill 与受管 Skill 使用不同操作。
-   对源目录的编辑必须明确告知会修改原文件。
-   删除发现型 Skill 不应删除原目录；只能移除发现关系或忽略该来源。
-   受管 Skill 删除必须显示影响范围和文件路径。

## 8. 安全要求

-   扫描默认只读。
-   禁止扫描过程执行脚本。
-   默认不跟随指向根目录之外的符号链接。
-   规范化路径并验证仍位于授权根目录内。
-   对单文件大小、目录深度、文件数量设置可配置上限。
-   二进制文件不按文本读取。
-   预览 Markdown/HTML 时防止脚本执行和危险外链行为。
-   脚本只做静态分析，不运行。
-   编辑发现型 Skill 前明确源文件影响。
-   受管复制/导入使用临时目录、校验和原子替换策略。
-   错误日志不得泄露敏感环境变量或用户凭据。

## 9. Skill 验收标准

-   [ ] 能枚举当前 Task Dock 已支持的 Agent Adapter。
-   [ ] 每个 Adapter 的目录规则有来源依据和版本。
-   [ ] 能扫描用户级、项目级和自定义目录。
-   [ ] 不依赖前端硬编码路径。
-   [ ] 不限制只扫描固定数量的项目。
-   [ ] 能显示扫描成功、部分失败、无权限和目录不存在。
-   [ ] 能识别完整、不完整和无效 Skill。
-   [ ] 能展示完整目录树。
-   [ ] 能分类展示 scripts、references、prompts、assets 和其他文件。
-   [ ] 能预览受支持的文件类型。
-   [ ] 从扫描发现和受管导入两个入口均可预览说明里引用的包内文件，返回指南后焦点回到原引用。
-   [ ] 同名不同内容不会被覆盖。
-   [ ] 同一 Skill 多个 Agent 安装实例能分别识别。
-   [ ] 发现型 Skill 删除不会误删源目录。
-   [ ] 扫描不会执行任何脚本。
-   [ ] 路径遍历和符号链接逃逸测试通过。
-   [ ] 深色/浅色主题及窄窗口布局通过验收。
