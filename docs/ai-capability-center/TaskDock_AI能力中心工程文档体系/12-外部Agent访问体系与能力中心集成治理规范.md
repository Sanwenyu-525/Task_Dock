---
date: 2026-12-01
status: 架构规范基线 / 待实施
title: Task Dock 外部 Agent 访问体系与能力中心集成治理规范
version: 1.0
---

# Task Dock 外部 Agent 访问体系与能力中心集成治理规范

## 0. 文档定位

本文是 Task Dock 外部 Agent
接入、能力访问、项目隔离与能力中心集成的长期工程规范，不是一次性开发说明。

本文基于当前工程源码核对形成，重点约束：

-   外部 Agent 如何发现、读取和调用 Task Dock 能力。
-   Skill、知识库、上下文、文件资源和项目数据如何授权。
-   MCP 入站服务与 Task Dock 出站 MCP Client 的职责边界。
-   身份、Token、项目授权、资源能力、文件根目录和审计如何形成完整安全链。
-   后续新增小说、漫剧、游戏、开发等领域能力时，如何复用统一接入体系。

**规范优先级：**
本文涉及的访问控制规则应与《全局与项目数据作用域架构》及《能力中心安全与权限治理规范》保持一致。若源码、测试和文档存在冲突，必须先形成明确的权限决策，再修改实现和测试；不得只修改测试使其通过。

## 1. 产品边界与术语

### 1.1 两种 MCP 方向必须区分

Task Dock 同时存在两种方向相反的 MCP 能力：

  ----------------------------------------------------------------------------------------------------------------------------------------
  方向              调用关系          主要实现                                                          业务含义
  ----------------- ----------------- ----------------------------------------------------------------- ----------------------------------
  入站 MCP          外部 Agent → Task `src-tauri/src/mcp/`、`src-tauri/src/agent_access/mcp_tools.rs`   外部 Agent 访问 Task Dock
                    Dock                                                                                的项目、任务、知识、Skill 等能力

  出站 MCP          Task Dock → 外部  `src-tauri/src/capability/external_mcp.rs`                        Task Dock 连接第三方 MCP
                    MCP Server                                                                          Server，发现和调用对方提供的工具
  ----------------------------------------------------------------------------------------------------------------------------------------

两者不能混为一个"外部 Agent 访问"功能。

能力中心的 MCP 工作台主要管理 **Task Dock 作为 MCP Client 连接外部 MCP
Server** 的能力；外部 Agent 访问 Task Dock
的身份、Token、项目授权和调用审计，属于 MCP 访问管理体系。

出站 MCP Server 的连接成功，不代表外部 Agent 自动获得了调用这些 Server
的权限。当前也没有证据表明入站 MCP 会自动代理全部出站 MCP 工具。

### 1.2 关键概念

-   **Agent 身份**：`mcp_agents` 中的注册身份，具有稳定
    ID、显示名称、scope 和 Token 状态。
-   **Agent Token**：外部客户端持有的接入凭证。
-   **Scope**：身份的总体访问模式，当前为
    `disabled`、`readonly`、`project_rw`。
-   **Capability Grant**：某 Agent 对某类业务能力的授权，例如
    `knowledge.read`。
-   **Project Grant**：某 Agent 对某个项目根的访问授权。
-   **Resource Grant**：某 Agent
    对单个资源的授权，例如某个知识库或任务。
-   **Workspace Root Grant**：某 Agent 对某个文件系统根目录的只读授权。
-   **Context Profile**：用户为项目配置的上下文组合，不是 Agent
    的权限凭证。
-   **Skill Scope**：Skill 自身的适用范围，例如
    global、project、workspace、agent；它不能替代 Agent 的读取授权。

## 2. 当前实现基线

### 2.1 入站 MCP 调用链

当前实现采用本机 stdio + loopback Bridge：

``` mermaid
flowchart TD
    A["Claude Code / Codex / Cursor / Trae / 兼容 MCP 客户端"]
    B["task-dock --mcp-server"]
    C["stdio JSON-RPC"]
    D["127.0.0.1 随机端口 MCP Bridge"]
    E["Bridge Token + Agent Token"]
    F["Agent 身份解析与撤销检查"]
    G["MCP 工具注册与分发"]
    H["业务能力与资源授权"]
    I["Task Dock 业务服务 / SQLite"]
    J["MCP Audit / Security Audit"]

    A --> B --> C --> D --> E --> F --> G --> H --> I
    H --> J
```

主要文件：

  ----------------------------------------------------------------------------------
  文件                                        职责
  ------------------------------------------- --------------------------------------
  `src-tauri/src/main.rs`                     `--mcp-server` 子命令入口

  `src-tauri/src/mcp/protocol.rs`             stdio JSON-RPC 协议处理

  `src-tauri/src/mcp/bridge.rs`               本机 loopback
                                              Bridge、身份验证和请求转发

  `src-tauri/src/mcp/auth.rs`                 Agent Token、scope、项目 Grant
                                              相关身份逻辑

  `src-tauri/src/mcp/permissions.rs`          MCP Capability Grant
                                              和文件工作区根目录授权

  `src-tauri/src/mcp/tools.rs`                工具注册、分发、幂等、版本校验与审计

  `src-tauri/src/mcp/audit.rs`                MCP 调用审计及安全审计事件

  `src-tauri/src/agent_access/mcp_tools.rs`   项目协作工具、Resources、Prompts

  `src-tauri/src/mcp/knowledge_tools.rs`      知识库访问授权和读取

  `src-tauri/src/mcp/capability_tools.rs`     Skill 与能力上下文相关工具

  `src-tauri/src/mcp/workspace_tools.rs`      授权文件工作区的只读访问
  ----------------------------------------------------------------------------------

Bridge 当前绑定 `127.0.0.1`，不应被描述为远程 HTTP MCP
服务。外部客户端通过 stdio 启动同一可执行文件，再由本机 Bridge
访问主进程能力。

### 2.2 工具注册组成

`src-tauri/src/mcp/tools.rs` 的注册表动态汇总多个子模块，当前包括：

-   `task_tools`
-   `note_tools`
-   `workflow_tools`
-   `workspace_tools`
-   `knowledge_tools`
-   `capability_tools`
-   `agent_access::mcp_tools`
-   `agent_access::domain_mcp`
-   `collab::mcp_tools`

因此，不应将某一个文件中的工具数量当成 MCP 总工具数量，也不应仅通过
`ToolDef.write` 推断真实权限。部分业务写工具在注册表中使用
`write: false`，实际写入权限由服务层单独校验。

### 2.3 当前能力覆盖

  -----------------------------------------------------------------------------------------------------------------------------------------------
  能力领域                当前外部访问能力                                           边界
  ----------------------- ---------------------------------------------------------- ------------------------------------------------------------
  项目与规划              项目、计划、功能、步骤、进度等读取和授权写入               受 scope、能力与项目授权约束

  任务                    任务读取、创建、更新、完成等                               受任务能力与资源范围约束

  笔记、工作流            对应资源的读取和授权操作                                   不等同于文件系统任意写入

  知识库                  知识库列表、搜索、文档读取；部分写入入口                   项目私有库需要额外授权

  Skill                   Skill 元数据列表和 `SKILL.md` 正文读取                     尚无专用 Skill 包文件树/附件读取接口

  Context                 项目上下文、相关上下文、近期上下文及任务上下文             不同入口的权限契约需要统一

  决策与协作              ADR、交接、工作报告、Agent 协作信息                        由 Agent Access 服务授权

  文件工作区              已授权根目录内浏览、搜索、元信息和文本读取                 只读；路径必须限制在授权根目录

  MCP Resources           Manifest、项目、任务、计划、知识索引、决策、Agent          每个资源读取仍需具体授权
                          会话和上下文等资源                                         

  MCP Prompts             项目理解、继续工作、开发上下文、决策评审、工作交接等模板   Prompt 获取不得绕过上下文和资源授权

  领域能力                通过 `domain_mcp` 等模块接入部分领域专属工具               必须逐领域核实注册和权限，不能以模块存在推断所有功能已开放

  能力配方                当前未发现专用入站 MCP Recipe 工具                         不得宣称外部 Agent 已可直接运行能力配方

  出站 MCP 工具代理       当前未发现将外部 MCP Server 工具自动代理给入站 Agent       不得默认开放
                          的通用接口                                                 

  远程 MCP                Manifest 声明 remote=false，Bridge 仅 loopback             当前不支持远程 Agent 直连
  -----------------------------------------------------------------------------------------------------------------------------------------------

### 2.4 Skill 数据现状

Skill 扫描实现位于 `src-tauri/src/capability/skills.rs`。`capability_skills.source_path`
仍保存 Skill 目录路径，供桌面端管理、重扫与本地引用使用；它是本机内部字段，**不是**
MCP 出口字段。

入站 MCP 的 `taskdock_list_skills`、`taskdock_get_skill` 提供元数据和正文，
`taskdock_get_skill` 只查询 `content` 并返回名称、描述、正文，不返回 `source_path` /
`sourcePath`。脚本、references、assets 等目录内容尚无独立、最小权限的 MCP 文件读取契约。

**严禁用宽泛的 `workspace.read` 自动替代 Skill 包专属授权；也不得因为持有
`skills.read` 就自动获得 Skill 目录或任意本机路径。**

## 3. 身份、Scope 与授权模型

### 3.1 多层授权必须同时成立

一次资源访问应按以下顺序判断：

1.  身份存在且未撤销。
2.  Scope 允许当前操作。
3.  具备对应 Capability。
4.  资源属于授权范围。
5.  若资源属于项目私有数据，满足项目 Grant
    或被规范明确允许的精确资源级授权。
6.  若访问文件，路径解析后的真实路径仍位于授权根目录。
7.  业务服务再次执行必要的版本、状态和输入校验；MCP 出口再做一次路径安全投影。

任何一层失败都必须 fail-closed，不得静默降级为全局访问或扩大结果集合。MCP 默认不返回
任何本机绝对路径；只有 `workspace.read` + 对应根目录授权同时成立且路径位于授权根内时，
才可按最小必要原则返回路径。`knowledge.read` / `skills.read` / 项目 Grant 都不自动授予
文件系统路径权限。

### 3.2 Scope 语义

  -------------------------------------------------------------------------------------------------
  Scope                   目标语义                           不代表什么
  ----------------------- ---------------------------------- --------------------------------------
  `disabled`              禁止业务数据访问和工具执行         不能因 Token 有效而获得只读权限

  `readonly`              允许被授权范围内的读取，禁止写入   不代表自动读取全部项目私有数据

  `project_rw`            在被授权项目内，按具体 Capability  不代表对所有项目或所有能力拥有写权限
                          允许读写                           
  -------------------------------------------------------------------------------------------------

**核心原则：readonly 只描述操作类型，不扩大资源范围。**

项目私有数据必须保持项目隔离。**历史问题（第一轮整改前）**：`ensure_project_grant`
曾对 readonly 存在免逐项目 Grant 的行为，旧测试
`task_context_readonly_keeps_global_read_semantics` 还固定了跨项目只读行为；这与
《全局与项目数据作用域架构》§9.6 和 `knowledge_tools::kb_access` 的项目隔离要求冲突。
第一轮整改已统一为：readonly 访问项目私有数据仍需项目 Grant，相关服务、测试和 UI
文案按严格项目隔离执行；旧行为仅作为历史记录保留，不再是当前契约。

后续任何改动都必须保持“授权范围内只读”，不得只修改 `ensure_project_grant` 而不检查
所有调用方，也不得删除现有项目隔离测试来换取通过。

### 3.3 Capability 与项目授权相互独立

Capability 说明"可以做什么"，Project Grant 说明"可以在哪个项目做"。

例如：

-   `knowledge.read` 不代表可读取所有项目私有知识库。
-   `skills.read` 不代表可读取任意项目或其他 Agent 的私有 Skill。
-   `tasks.write` 不代表可以修改任意项目的任务。
-   `workspace.read` 不代表可以读取用户磁盘任意路径。
-   `context.read`
    只允许进入上下文装配入口，不代替任务、知识、Skill、决策等具体资源能力。

不得把 scope、Capability、Project Grant 合并成一个模糊的"Agent
已授权"状态。

### 3.4 知识库授权规则

以 `src-tauri/src/mcp/knowledge_tools.rs` 的 `kb_access()`
和全局数据作用域文档 §9.6 为基准：

  -------------------------------------------------------------------------------------------
  授权               全局个人库                     项目/Workspace 私有库  失去项目归属的库
  ------------------ ------------------------------ ---------------------- ------------------
  无                 拒绝                           拒绝                   拒绝
  `knowledge.read`                                                         

  全局               允许                           仍需项目 Grant         拒绝
  `knowledge.read`                                                         

  精确知识库 Grant   仅授权库                       仅授权库，可独立授权   仅授权库

  全局 + 精确库      按实际精确授权和归属策略判断   不得因全局 Grant       仅精确授权
  Grant                                             绕过项目隔离           
  -------------------------------------------------------------------------------------------

知识库列表、搜索和详情必须复用同一授权判定，不能各自复制逻辑。

### 3.5 Skill 授权规则

Skill 的"适用范围"和 Agent 的"读取权限"必须分别验证：

  ------------------------------------------------------------------------------
  Skill Scope                         必要条件
  ----------------------------------- ------------------------------------------
  global                              Agent 有 `skills.read`

  project                             Agent 有
                                      `skills.read`，且拥有该项目的访问授权

  workspace                           Agent 有 `skills.read`，且 workspace
                                      身份能解析到项目根并拥有对应项目访问授权

  agent                               Agent 有 `skills.read`，且 Skill 的 agent
                                      归属与当前 Agent 身份一致
  ------------------------------------------------------------------------------

列表、读取正文、读取 Skill
包附件必须使用同一份授权规则。不能只在列表中过滤，而在 `get_skill`
或文件读取时绕过。

Skill 内容、脚本和参考资料均视为不可信用户数据。Task Dock
只负责读取和展示，不自动执行 Skill 内脚本。

## 4. 上下文访问契约

### 4.1 上下文入口与资源权限

上下文装配必须遵循"入口能力 + 资源能力"的分层：

  层级    能力               作用
  ------- ------------------ ---------------------------------
  入口    `context.read`     允许调用 Agent Context 装配入口
  任务    `tasks.read`       允许读取目标任务元数据和正文
  知识    `knowledge.read`   允许读取授权知识库内容
  Skill   `skills.read`      允许读取适用且已授权的 Skill
  规划    `plans.read`       允许读取项目计划与规划数据
  决策    `decisions.read`   允许读取决策记录
  交接    `handoffs.read`    允许读取 Agent 交接

`ContextRead` 不能代替具体资源读取能力；任何资源能力也不能代替
ContextRead 入口能力。

### 4.2 `taskdock_get_task_context` 的规则与历史问题

**历史问题（第一轮整改前）**：`taskdock_get_task_context` 曾只检查全局
`knowledge.read`，随后读取任务、选择项目、读取 Context Profile 并调用
`capability::context::assemble_impl`；Profile 中的 `kb_ids`、`skill_ids`
可能绕过项目隔离，`omittedKinds` 也只在“过滤后为空”时记录，部分授权会被漏报。
该行为已作为历史问题记录，不再是当前契约。

当前规则（已落地）：

1.  检查 `context.read`。
2.  读取目标任务前检查 `tasks.read`，并验证任务真实归属。
3.  项目绑定任务必须遵守项目隔离；readonly 不得绕过项目 Grant。
4.  多项目任务必须要求调用方显式指定项目，不得静默选择第一个。
5.  知识段落独立检查 `knowledge.read` 和每个知识库的实际授权。
6.  Skill 段落独立检查 `skills.read`、Skill Scope、项目授权和 Agent
    归属。
7.  Profile 只是装配配置，不能授予任何资源访问权。
8.  未授权资源的 ID、名称、路径不得进入 MCP 响应的 `bundle`、`skills`、
    `sources` 或错误详情；内部日志只保留最小必要的真实原因，不向外部回传。
9.  部分授权场景按 Context Engine 的部分结果语义返回授权内容，并用
    `omittedKinds` 明确列出被省略的资源类型；同类型只记录一次。
10. 资源不存在与资源无权访问使用一致错误，避免存在性泄露。

实现必须复用知识库和 Skill 的既有授权逻辑，不得在上下文模块复制另一套权限规则。

### 4.3 两套上下文系统的关系

当前存在两套不同的上下文入口：

-   `agent_access::context`：Agent
    工作上下文，已按入口权限和资源类型能力过滤。
-   `capability::context`：能力中心 Context Profile
    装配器，负责组合知识、Skill、规则和任务内容。

两者可以保留不同业务职责，但 MCP 入口必须先按当前 Agent
身份完成授权，再把经过过滤的配置交给装配器。不得将 Context Profile
当作权限凭证。

## 5. MCP Resources、Prompts 与工具发现

### 5.1 当前发现行为

当前协议支持：

-   `tools/list`
-   `tools/call`
-   `resources/list`
-   `resources/read`
-   `prompts/list`
-   `prompts/get`

其中 `tools/list` 直接读取工具注册表；`resources/list`、`prompts/list`
返回静态描述；`taskdock://manifest` 读取工作空间 Manifest。

**第三轮已实现的外部出口边界**：

- `disabled`：Token 有效，但 `tools/list` / `resources/list` / `prompts/list`
  返回空集；`resources/read`、`prompts/get` 与业务工具统一返回 `-32002`。
- `revoked`：Token 在认证阶段失效，不进入正常 MCP 会话，统一返回 `-32001`；
  不能返回空发现结果或 `-32002` 掩盖撤销状态。
- Resources / Prompts 错误固定映射：权限拒绝与受保护资源不存在 → `-32002`；
  参数错误 → `-32602`；数据库/IO/序列化等内部错误 → `-32603`。响应只含通用文案，
  内部原因写日志，不向外部返回 SQL、文件路径、Token 或资源名称。
- 项目/计划工具与 Resources/Prompts 的「不存在」和「存在但无权」使用同一外部文案，
  防止存在性侧信道；内部日志保留真实原因，Project Grant 不放宽。
- Skill、知识搜索/文档、Context Bundle、Project Resources 的 MCP 出口统一剔除
  `sourcePath` / `rootPath` / `path` 等本机路径。共享 DTO 不改语义；只有
  `workspace.read` + 根目录授权且路径位于授权根内时，manifest 才按需返回路径。
- `omittedKinds` 按规范化请求集合与授权集合比较：部分资源被过滤时仍记录对应类型，
  同类型只记录一次，不泄露被拒资源的 ID/名称/路径；过滤后的有效资源正常装配。

### 5.2 目标行为

-   `disabled`：Token 有效，但仅允许必要的协议初始化与健康检查；不得枚举业务工具、
    Resources 或 Prompts，不得读取 Manifest，不得调用业务工具。发现接口返回空集，
    业务读取/执行统一 `-32002`。
-   `revoked`：认证阶段即失效并返回 `-32001`，不建立正常 MCP 会话；不得以空发现或
    `-32002` 掩盖撤销。
-   `readonly`：可发现和调用其已授权的读取能力；所有写调用必须拒绝，且项目私有数据
    仍需 Project Grant。
-   `project_rw`：按 Capability、Project Grant 和资源范围决定读写。
-   `tools/list` 不得仅依赖 `ToolDef.write`
    做权限过滤，因为当前部分写工具注册时
    `write=false`，服务层才执行写权限检查。
-   若要做工具级过滤，必须有明确、可测试的工具权限元数据；不得通过工具名称字符串猜测权限。
-   若暂时无法安全过滤 readonly
    工具列表，可以保留完整工具发现，但必须确保每次调用均在服务层授权，并清楚标注所需能力。
-   `resources/list`、`prompts/list`
    的静态元数据不得泄露本地绝对路径、Token、私有项目名称或敏感目录信息。
-   `taskdock://manifest`
    必须进行读取授权；本地根目录、导入目录等敏感路径应按
    `workspace.read` 等明确权限控制，或从默认 Manifest 中剔除。
-   `resources/read` 与 `prompts/get`
    必须沿用业务服务的授权逻辑，不得因它们是 MCP
    协议扩展入口而绕过权限。

## 6. 文件工作区与 Skill 文件包

### 6.1 文件工作区

现有 `workspace_tools.rs` 采用三层安全模型：

1.  `workspace.read` 全局能力。
2.  用户显式授予的 Workspace Root。
3.  词法路径规范化、`canonicalize`、符号链接/Junction
    解析后组件级前缀比较。

并且拒绝网络共享、常见凭据文件、敏感目录和二进制读取；读取与搜索存在大小、深度、条目和耗时限制。

后续不得为了 Skill 读取而放宽这套文件访问边界。

### 6.2 Skill 文件包访问

建议新增独立只读 Skill 包访问能力，作为后续阶段：

-   `taskdock_list_skill_files(skill_id, relative_path?)`
-   `taskdock_read_skill_file(skill_id, relative_path, max_bytes?)`

具体命名由接口契约冻结时确定。

安全要求：

-   先验证 `skills.read` 与 Skill Scope / 项目 / Agent 归属。
-   以数据库中已扫描 Skill 的 `source_path` 为包根目录（仅内部使用，不得作为 MCP
    响应字段返回）。
-   只接受相对路径；拒绝绝对路径、`..`、空路径和非法分隔符。
-   对最终文件执行 `canonicalize`，确保真实路径仍位于 Skill 根目录内。
-   拒绝通过软链接或 Junction 越出 Skill 根目录。
-   对 `.env`、私钥、凭据、`.git` 等敏感内容采用拒绝策略。
-   设置最大读取字节数；文本文件返回
    UTF-8，二进制文件拒绝或只返回元信息。
-   不提供 Skill 文件写入、删除或脚本执行接口。
-   Skill 包文件树只能暴露该 Skill 自身的目录，不得返回相邻 Skill
    或父目录内容。

## 7. Token、客户端配置与凭证安全

### 7.1 当前实现

当前 Token 生成使用 `tdm_` 前缀和高熵随机值，数据库保存 SHA-256
哈希；明文 Token 只在创建或轮换响应中返回。

客户端配置生成位于 `src-tauri/src/mcp/config.rs`，目前支持 Claude
Code、Codex、Cursor、Trae 和 generic，并把 Token
明文嵌入生成的配置片段。

### 7.2 目标规则

-   默认优先指导用户使用用户级 MCP 配置。
-   项目级 `.mcp.json` 等共享配置必须明确显示"可能进入
    Git、可能向团队成员传播 Token"的风险。
-   不得把含明文 Token 的配置片段描述为适合直接提交仓库。
-   生成配置前后不得将 Token 写入普通日志、审计
    detail、错误信息或诊断事件。
-   不得假设所有 MCP
    客户端都支持相同的环境变量插值语法；必须以各客户端当前配置契约为准。
-   若提供环境变量引用模式，必须区分"客户端环境继承"和"客户端配置变量展开"，不能把二者混为一谈。
-   Token 轮换后旧 Token 必须立即失效；撤销 Agent
    后所有后续请求必须被拒绝。
-   UI 中明文 Token
    只在必要的创建/轮换会话展示，离开会话后清理前端状态。

## 8. UI 与产品职责

### 8.1 页面职责

  ------------------------------------------------------------------------------------
  页面                                负责内容
  ----------------------------------- ------------------------------------------------
  能力中心 → MCP                      Task Dock 作为 MCP Client 连接外部 MCP
                                      Server、发现工具、风险策略、连接测试和调用记录

  设置 → Agent → MCP 访问管理         入站 MCP Server 开关、Agent
                                      身份、Token、scope、项目授权、Capability
                                      Grant、Workspace Root、审计

  Agent 页面 → 接入与权限             当前存在部分重复的 Agent 权限管理
                                      UI，需要统一为一个权威编辑入口
  ------------------------------------------------------------------------------------

### 8.2 单一权限管理事实来源

目标是只保留一个完整的身份与权限编辑入口。

建议以"设置 → Agent → MCP
访问管理"为权威管理入口，因为它已覆盖身份、Token、scope、项目授权、能力授权、文件根目录和审计。

Agent 页面可以保留 Agent
工作状态、协作和接入摘要，但不得继续维护第二份权限编辑状态。若保留快捷入口，应跳转到权威管理页或展示只读摘要。

不得删除 Agent 页面其他非重复业务功能。

### 8.3 状态一致性

所有权限变更成功后：

-   Agent 列表、权限列表、项目授权列表和审计摘要必须反映最新数据。
-   Token 轮换/撤销后，旧凭证状态必须及时更新。
-   异步请求必须处理过期响应，不能用旧请求覆盖新选择的 Agent。
-   权限加载失败不能显示为"无权限"或"空授权"。
-   写入操作应有明确成功/失败反馈。
-   危险操作需要二次确认。
-   不能仅通过前端隐藏按钮代替后端权限校验。

## 9. 审计与可观测性

每次 MCP 工具调用必须保留必要审计信息：

-   Agent 身份（未知身份可以为空，但不得记录 Token）。
-   工具名 / 资源类型 / 资源 ID。
-   成功、失败、是否授权。
-   错误分类和必要的脱敏摘要。
-   请求关联 ID、耗时及必要的诊断 trace。

严禁记录：

-   Agent Token、Bridge Token。
-   完整敏感文件内容。
-   Skill 或知识库完整正文（除非业务审计明确要求且有脱敏/保留策略）。
-   用户凭据和密钥。
-   无必要的绝对路径。

权限拒绝、高风险写操作应进入安全审计；普通成功读取不应造成无意义的审计数据膨胀。审计失败策略应区分读操作、写操作和安全审计双写，不能随意吞掉关键写审计失败。

## 10. 未来扩展边界

以下能力不属于本轮权限修复的默认实施范围：

1.  远程 MCP Server / 跨设备 Agent 直连。
2.  OAuth、远程身份联合或公网访问。
3.  将 Task Dock 所有出站 MCP 工具代理给入站 Agent。
4.  外部 Agent 直接运行能力配方。
5.  Skill 脚本执行、任意命令执行或文件写入。

未来如需开放，必须单独设计威胁模型、授权协议、用户确认、撤销、审计、超时、并发、幂等和回滚方案。能力配方已有
`prepare_run` / 一次性授权令牌等执行策略，不能绕过这些机制直接暴露
`run_impl`。

## 11. 分阶段治理路线

  ---------------------------------------------------------------------------------------------
  阶段              目标                   优先级            交付
  ----------------- ---------------------- ----------------- ----------------------------------
  A                 统一 readonly、项目    P1                权限决策记录、后端修复、回归测试
                    Grant、知识库、Skill                     
                    与 Context 授权契约                      

  B                 修复 disabled          P1                协议层授权、Resources/Prompts 测试
                    的工具/资源发现和                        
                    Manifest 读取边界                        

  C                 修复 Token             P1                配置提示、UI 风险说明和测试
                    配置泄露风险提示                         

  D                 Skill 文件包只读访问   P2                MCP 工具、路径安全测试、文档

  E                 统一权限管理 UI        P2                单一权威编辑入口、状态一致性

  F                 能力配方与出站 MCP     Future            单独架构设计与安全评审
                    代理                                     

  G                 远程 Agent 接入        Future            独立网络安全和身份体系设计

  H（第三轮）       MCP 路径安全投影、    P1                路径出口测试、Resources/Prompts
                    错误码/存在性语义、                      错误矩阵、混合授权、真实子进程、
                    omittedKinds、                              文档与验收报告
                    revoked/disabled 契约
  ---------------------------------------------------------------------------------------------

## 12. 验收标准

### 12.1 权限正确性

-   `disabled` Token 的 `tools/list`、`resources/list`、`prompts/list` 返回空集；
    `resources/read`、`prompts/get` 与业务工具统一返回 `-32002`，Manifest 不可读。
-   `revoked` Token 在认证阶段返回 `-32001`，不能建立新会话；撤销后的既有会话请求
    立即失败。
-   readonly 不能写入任何业务资源。
-   readonly 访问项目私有资源必须遵守项目 Grant。
-   project_rw 没有项目 Grant 时不得读取或写入项目私有资源。
-   有项目 Grant 但缺少对应 Capability 时仍然拒绝。
-   有全局知识读取授权但没有项目 Grant 时，不得读取项目私有知识库。
-   精确知识库授权只允许访问该知识库，不扩大到其他库。
-   没有 `skills.read` 时，不能从 Skill 工具或 Context 间接获得 Skill
    元数据和正文。
-   project/workspace Skill 必须满足项目授权；agent Skill 必须匹配当前
    Agent。
-   Context Profile 不能扩大 Agent 权限；部分授权时 `omittedKinds` 必须记录
    每个被过滤的资源类型且同类型只出现一次。
-   任务关联多个项目时必须明确选择授权项目。
-   项目/计划/资源/提示的“不存在”与“存在但无权”不得形成可利用的存在性差异。

### 12.2 文件安全

-   无 `workspace.read` 或无根目录授权时拒绝文件读取。
-   `..`、绝对路径注入、UNC、符号链接/Junction 越界均拒绝。
-   Skill 文件读取不得逃出 Skill 根目录。
-   超大文件、二进制文件、凭据文件按策略拒绝。
-   MCP 的 Skill 正文、知识搜索/文档、Context Bundle、Project Resources
    不返回本机绝对路径；路径字段按统一投影删除。
-   即使持有 `workspace.read`，Manifest 也只能返回授权根内路径。
-   不存在任何 Skill 脚本执行入口。

### 12.3 凭证安全

-   Token 只存哈希。
-   日志、审计和错误不出现 Token。
-   轮换后旧 Token 立即失效。
-   撤销后所有后续请求立即失败。
-   项目级配置提示清楚说明明文凭证可能进入 Git。
-   默认配置指引优先使用用户级配置。

### 12.4 测试和交付

-   权限单元测试覆盖允许、拒绝、跨项目、资源级授权、撤销和边界输入。
-   MCP stdio 真实子进程端到端测试覆盖初始化、发现、读取、拒绝、审计、重连、
   Token 撤销、Resources/Prompts 错误码与项目路径脱敏。
-   路径安全测试必须覆盖 Skill、知识搜索/文档、Context Bundle、Project Resources
   的直接读取、有无 `workspace.read`、有无根目录授权和嵌套字段；不得只用 mock
   证明脱敏。
-   `omittedKinds` 必须覆盖“两个资源允许一个、拒绝一个”的混合授权，不能只测
   全部允许或全部拒绝。
-   现有知识库、Skill、Context、文件工作区和领域 MCP 测试全部回归。
-   测试报告区分"源码实现""存在测试""本轮实际通过""未验证"。
-   更新本目录 README、05 安全规范、08 集成契约、09
    功能实现矩阵和全局数据作用域架构文档。
-   不得将历史测试结果作为本轮通过证据。

## 13. 关联文档

实施时必须同步核对：

-   `docs/ai-capability-center/TaskDock_AI能力中心工程文档体系/05-安全与权限治理规范.md`
-   `docs/ai-capability-center/TaskDock_AI能力中心工程文档体系/08-能力中心集成契约.md`
-   `docs/ai-capability-center/TaskDock_AI能力中心工程文档体系/09-功能实现矩阵（四态台账）.md`
-   `docs/architecture/TaskDock-Global-Project-Data-Scope-Architecture.md`
-   `src-tauri/src/mcp/permissions.rs`
-   `src-tauri/src/agent_access/permissions.rs`

本文是外部 Agent
访问体系的专项治理基线。后续任何新增入站工具、Resource、Prompt、Skill
文件访问或领域能力，都必须遵循本文的授权与审计边界。
