# Task Dock Windows 文件系统与 Shell 能力集成规范

> 文档状态：Proposed
> 文档类型：Workspace Domain Specification
> 责任模块：workspace/files
> 维护角色：文件工作区维护者
> 最后更新：2026-12-06
> 最后源码核对：2026-12-06
> 核对基准：2026-12-06 共享工作树的本轮源码契约；历史 Phase 1 范围见[当时 HEAD 与范围指纹](evidence/final-20261204/source-scope.json)，不作本轮二进制证明
> 适用范围：Desktop / Windows
> 事实依据：[唯一功能台账](../../features/files-workspace.md)、[文件工作区架构](../../architecture/files-workspace.md)、[测试矩阵](../../testing/files-workspace.md)、[验收矩阵](../../acceptance/files-workspace.md)、2026-12-03 源码抽查
> 替代关系：无（首次并入）

**一句话定位**：在现有文件工作区之上增量接入 Known Folders、统一卷目录、卷详情、安全属性修改、目录大小分析、ZIP、网络驱动器、设备安全弹出和系统剪贴板导出。本文同时保留目标设计和已落地契约；各节明确区分拟议与实际接口，实现和验收状态以唯一台账为准。

## 0. 定位、事实边界与合并说明

### 0.1 唯一事实源

- 功能 ID、优先级、实现状态、测试和验收状态只登记在 [docs/features/files-workspace.md](../../features/files-workspace.md)，本文不建立第二份状态表。
- 测试“要测什么、怎么测”归属 [docs/testing/files-workspace.md](../../testing/files-workspace.md)；实际结论归属 [docs/acceptance/files-workspace.md](../../acceptance/files-workspace.md)。
- 架构事实归属 [docs/architecture/files-workspace.md](../../architecture/files-workspace.md)；本文只描述新增能力的边界与契约。
- 整体扩展路线仍为 `Proposed`；已落地接口单独标注，不因文档或源码存在宣称通过验收。

### 0.2 合并说明

本文在 2026-12-03 合并外部草案 `TaskDock-Windows-FileSystem-Shell-Docs` 的 01、02、03、04、06、08 六份文档，并只保留这一份总规范。来源映射见 [README](README.md)。草案中的新 Feature 编号经冲突核对后已正式登记为 `PLANNED`，详见 §5.1。

### 0.3 历史：2026-12-03 文档并入的事实边界

此处只描述 2026-12-03 的文档并入与台账校准：

- 未修改业务源码、数据库、命令注册或前端组件。
- 未运行 `npm run typecheck`、`npm test`、`npm run test:scripts`、`cargo test`、原生 Dev 验收或 Release 构建。
- 来源审计基于 `main@0e83188` 的源码快照；本轮只抽查了 `FilePane` 右键菜单、`package.json` 文档命令和 Feature ID 集合，未逐项复跑草案中的全部源码线索。
- 任何 API 名称、类型、表结构、错误码均标注“拟议”，不代表当前代码中已经存在。

### 0.4 当前仓库快照

- 分支：`main`。
- 第二轮启动 HEAD：`02746a29171abef08c15fdfe4ff0184316e2537a`（加当时的共享工作树差异）；第一轮启动 `ec779f3`，历史文档并入 `0e83188`。
- 工作树存在大量其他任务的未提交改动；本规范不读取、不覆盖、不清理这些改动。
- 第二轮隔离 Dev 二进制 SHA-256：`20afdb6568c9ac5dcdd6bf33edacbdce5c0282069b380e67fa35f44eafe2cc3a`，对应[专项报告](03-Phase1第二轮收口与验收报告-20261204.md)、[构建来源](evidence/round2-20261204/isolated-build-provenance.json)和[当时的源码范围指纹](evidence/round2-20261204/source-scope-post-build.json)。
- 最终收口工作树[范围指纹](evidence/final-20261204/source-scope.json)逐文件哈希（包含未跟踪文件），不是整个共享工作树锁定证明，也不是第二轮二进制的源码哈希。

### 0.5 Phase 1 初始实现及首批隔离复核（历史，2026-12-03 至 12-04）

- 已落地 `file_workspace/known_folders.rs`：`SHGetKnownFolderPath` 解析 8 类 Known Folder，
  不可用项返回 `available=false` + `errorCode`，不回落默认路径。
- 已落地 `file_workspace/volume_catalog.rs`：Volume GUID 优先、盘符/目录挂载点、网络盘合成 ID、
  最初版本统一 800 ms；第一轮整改后本地 4 并发/800 ms、远端 2 并发/500 ms，合并在途请求，3 秒缓存；容量不可读为 `null`。
- 已注册 `fs_known_folders_list`、`fs_volume_catalog_get`、`fs_volume_catalog_refresh`；
  `fs_places` 改为消费 Known Folders + 卷目录；`resource_cleanup::volumes::collect` 通过适配器复用。
- 打开文件夹对话框展示系统目录与卷容量/在线状态；卷标、文件系统、类型、状态、缓存态与容量已展示；不可用 Known Folder 以禁用行显示原因，不再静默消失。
- 2026-12-04 修复后，前端定向测试 3/3 通过；真实 Dev 实例与原始 IPC 已验证不可用目录、卷字段、路径占位符；隔离 debug 构建成功。主工作树完整 `cargo test --lib` 与 Release 构建仍未在本轮执行。
- 该阶段尚未执行原生重定向、OneDrive、网络卷、无盘符卷及 Release；勿将这一时间点的未验证项套到后面的第一、第二轮复审。规范整体仍为 `Proposed`，Feature 状态以唯一台账为准。

---

### 0.6 Phase 1 第一轮可靠性整改（2026-12-04）

真实调用链、接口、边界与实跑证据见 [Phase 1 第一轮独立验收报告](02-Phase1修复与独立验收报告-20261204.md)。第一轮随后在 `main@02746a2` 的隔离 Dev 环境复核 OneDrive 重定向、中文路径、固定多卷与无挂载点卷列表；未验证真实网络映射终端状态、USB/光驱、无盘符目录挂载卷或 Release。只读 WNet 查询用于卷识别，不提供网络驱动器映射/断开；设备安全移除与光驱介质弹出不属于 Phase 1。

### 0.7 Phase 1 第二轮数据完整性与运行复核（2026-12-04）

见[第二轮专项报告](03-Phase1第二轮收口与验收报告-20261204.md)。本轮只读收口，不新增网络盘映射、设备安全移除、ZIP 或其他阶段功能。

### 0.8 Phase 1 最终收口：共享采样准入（2026-12-04）

`fs_known_folders_list` 和 `fs_places` 异步订阅同一个 Known Folders 采样代；`fs_volume_catalog_get`、`fs_volume_catalog_refresh`、`fs_places` 与 `resource_snapshot` 异步订阅同一个卷目录采样代。每个领域保留唯一的 3 秒缓存和 single-flight。并发强制刷新合并到在途代际；只有采样拥有者进入阻塞池，调用者取消不取消采样。目录与卷探测的本地/网络 worker 配额不变：Win32 返回前不释放该 native slot；等待超时只产生状态，不是取消。

兼容 `fs_places` 仍为数组：完整库存行不产生 `catalogPartial` / `catalogErrorCode`；部分库存每行标注两字段；无历史数据的完全失败及不能投影出任何行的部分结果返回错误，完全成功的空数组保持有效。见[最终收口报告](04-Phase1最终收口与交付报告-20261204.md)，验收状态只看唯一功能台账。

## 1. 现状审计与能力矩阵

### 1.1 审计范围

- 前端：`src/components/files/`、`src/lib/filesWorkspace/`、`src/lib/bridge.ts`。
- Rust：`src-tauri/src/commands/file_workspace.rs`、`src-tauri/src/file_workspace/`。
- 系统集成：`src-tauri/src/clipboard/`、`src-tauri/src/dragdrop/`、`src-tauri/src/shelf/`。
- 资源与卷：`src-tauri/src/resource_cleanup/volumes.rs`。
- 文档：`docs/files-workspace/`、`docs/architecture/files-workspace.md`、`docs/features/files-workspace.md`、`docs/testing/files-workspace.md`、`docs/acceptance/files-workspace.md`。

该审计是源码快照审查，不等于完整运行时验收。只在历史报告中出现的能力，必须标为历史证据。

### 1.2 已有能力（源码层）

| 能力 | 真实位置 / 线索 | 状态判断 | 注意事项 |
|---|---|---|---|
| 默认应用打开 | `fs_open`（`commands/file_workspace.rs`） | IMPLEMENTED | 保持路径校验和错误反馈 |
| 资源管理器定位 | `fs_reveal` | IMPLEMENTED | 不重复实现 Explorer 定位 |
| 打开方式对话框 | `fs_open_with` / `SHOpenWithDialog` | IMPLEMENTED | 历史 Dev 原生验收通过；当前版本须复验 |
| Windows 原生属性页 | `fs_show_properties` / `SHObjectProperties` | IMPLEMENTED | 使用专用 STA 消息泵线程 |
| 在终端打开 | `fs_open_terminal` | IMPLEMENTED | 优先 Windows Terminal，回退 `cmd`；使用 `current_dir` |
| 系统缩略图 | `IShellItemImageFactory` | IMPLEMENTED | 复用现有缩略图管线 |
| 文件拖入 | `src-tauri/src/dragdrop/windows_ole.rs` | IMPLEMENTED | 当前桥接以 `CF_HDROP` 为主要来源 |
| 文件拖出 | `src-tauri/src/shelf/drag_out.rs` | IMPLEMENTED | `DoDragDrop` 需要正确线程 |
| 文件复制 / 移动 / 删除 | `file_workspace/`、`fsops` | IMPLEMENTED | 保留现有操作报告和安全边界 |
| 回收站操作 | `recycle/` | IMPLEMENTED | 不另造删除引擎 |
| 文件剪贴板内部状态 | `filesWorkspace/interactions.ts` | IMPLEMENTED | 内部剪切/复制是独立事实源 |
| 从系统剪贴板粘贴文件 | `clipboard_read_files_for_paste` | IMPLEMENTED | `CF_HDROP` 只在用户主动粘贴时读取 |
| 暂存架复制文件到系统剪贴板 | `shelf_copy_files` | IMPLEMENTED | 可复用写入能力，但不能混淆工作区 `Ctrl+C` 语义 |
| 卷键识别 | `file_workspace/volume.rs` | IMPLEMENTED | 识别卷 GUID / mount root；不是完整卷目录 |
| 卷容量采样 | `resource_cleanup/volumes.rs` | IMPLEMENTED | `GetLogicalDrives` / `GetDriveTypeW` / `GetDiskFreeSpaceExW`，含超时与在途去重 |
| 文件属性读取 | `FsStat` / `attribute_names()` | IMPLEMENTED | 读取不等于修改 |
| 搜索、筛选、分页 | `filesWorkspace/workspaceSearch.ts`、`paneSearch.ts` | IMPLEMENTED | 保持有界扫描和取消语义 |
| 操作预演与队列 | `operationPreview.ts`、`operationQueue.ts`、Rust `preview_transfer` | IMPLEMENTED | 不另造计划引擎 |

### 1.3 系统入口的三层状态

`FW-SYS-001`（系统集成命令）必须区分三层口径，任何一层都不能替代另一层：

1. **源码实现**：`fs_open`、`fs_reveal`、`fs_open_with`、`fs_show_properties`、`fs_open_terminal` 已存在；其中 `openWithApp(appId)` 直开仍是缺口。
2. **历史 Dev 验收**：`run-20261128-160742` 记录 Dev 原生 `PASS 19 / FAIL 0`，包含四项真实系统窗口截图，TypeScript 检查退出码 0。该证据绑定当时二进制和构建时间，不是当前 HEAD 的结论。
3. **当前 Release 验收**：没有正式 `buildId`，因此当前安装包、升级、卸载场景仍为 `NOT_VERIFIED`；`FW-SYS-001` 保持 `PARTIAL`，不得因历史 PASS 升级为 `PASS`。

历史上的 Open With 假阳性（离屏 dummy 标题条被误判为系统对话框）已在验收文档中更正并作废；`run-20261128-160742` 是更正后的 Dev 证据，但仍不是 Release 证据。

`FW-SYS-002`（右键与系统操作菜单）同样保持 `PARTIAL`。2026-12-03 按当前 `FilePane` 菜单源码校准：

- 条目级菜单已包含：进入/打开、在资源管理器中定位、打开方式…、在终端中打开、快速预览、复制到其他窗格…、移动到其他窗格…、复制完整路径、批量重命名…、与另一窗格比较…、复制（工作区内粘贴）、剪切、发送到暂存架、重命名、删除、永久删除、属性、系统属性…。
- 空白处菜单已包含：新建文件夹、新建文件、粘贴、取消剪切、刷新、显示/隐藏文件。
- 因此“打开方式、终端、Windows 原生属性缺失”是过时描述，必须从缺口清单移除；它们通过 `FW-SYS-001` 接入，按 §1.3 的证据分层验收。
- 当前菜单已提供复制文件名、父目录与相对当前窗格路径，复用公共级联菜单；完整动作矩阵与原生证据按[唯一台账](../../features/files-workspace.md)和验收记录逐项判定，不能用早期缺口描述覆盖已存在入口。
- 校准只改描述，不改变 `FW-SYS-002` 的 `PARTIAL` 状态；不得把整项标为 `PASS`。

### 1.4 真实缺口

| 领域 | 当前观察 | 目标 |
|---|---|---|
| Known Folders | 当前由 `SHGetKnownFolderPath` 返回实际位置并逐项检查；不拼接环境变量 | 使用 `SHGetKnownFolderPath`，正确支持重定向、OneDrive 和非默认路径 |
| 卷目录 | `resource_cleanup/volumes.rs` 与文件工作区已复用统一只读 Volume Catalog | 保持单一探测事实源，区分本地/远端预算和缓存语义 |
| 完整卷枚举 | 已枚举 Volume GUID 与目录挂载点，再补入逻辑盘 | 盘符可选；真机目录挂载与非固定卷需独立证据 |
| 文件分组 | 当前视图有列表/网格、排序等能力 | 增加按类型、日期、大小分组，保持虚拟化 |
| 详细信息列 | 当前列配置有限 | 增加列选择、顺序、宽度、可见性持久化 |
| 属性修改 | `FsStat` 可读取多个 Windows 属性 | 只开放安全子集的批量修改，逐项报告 |
| 文件夹大小 | 目录详细信息和卷详情接入既有资源扫描与扫描 ID 取消；直接子项计数仍保持原义 | 同一有界扫描引擎；如实显示取消、截断、跳过内容和逻辑字节 |
| ZIP | Rust archive 域与既有 fsops 队列集成，当前测试/原生状态见台账 | 文件按句柄发布；解压独占最终目录，按创建身份清理；不新建队列 |
| 网络驱动器管理 | 原生映射界面与所选盘符断开接口已接入；实际映射/断开未验 | 系统管理凭据；断开前复核身份、非强制执行，状态继续复用卷目录 |
| 安全弹出 | 未发现完整的设备级安全弹出链路 | 设备识别、弹出请求、veto 反馈；禁止强制拔出 |
| 系统剪贴板导出 | 工作区已有独立 `fs_copy_paths_to_system_clipboard`，内部复制仍不写系统剪贴板 | 保持显式导出与原 `Ctrl+C` 语义分离；本轮不重写平台 |
| 原生 Shell 右键 | 当前以 React 菜单为主 | 评估可选 Shell 更多操作，不作为近期 P0 |

### 1.5 重复建设风险

**卷能力**：`resource_cleanup/volumes.rs` 负责容量采样，`file_workspace/volume.rs` 负责路径到卷的稳定身份识别。两者并非完全重复，问题是缺少统一领域模型和目录服务；目标是统一数据模型和缓存刷新策略，不是机械删除其中一个模块。

**剪贴板能力**：文件工作区内部 `FwClipboardPayload` 管理内部复制/剪切，`clipboard_read_files_for_paste` 读取外部 `CF_HDROP`，`shelf_copy_files` 把暂存架文件写入 `CF_HDROP`。不得把三个通道合并成一个无来源状态；新增导出动作必须显式标记为系统复制，系统来源永远是复制语义，不能推断为移动。

**文件操作引擎**：复制、移动、删除、回收站、任务队列和冲突预演已有基础设施。ZIP 不应进入 UI 组件实现，也不应复制一套新的进度/取消/报告机制；优先把 archive 任务适配到现有任务模型。

### 1.6 文档漂移处理

`FW-SYS-002` 的过时描述已按 §1.3 校准：只把已实现入口从未知缺口移出，保留 `PARTIAL`，保留历史验收记录和日期。校准记录同时写入唯一台账的变更日志，不覆盖任何旧验收结论。

---

## 2. 目标架构与模块边界

### 2.1 依赖方向

新增 Windows 能力必须沿以下方向流动：

`UI → 前端领域 Facade → bridge IPC → Tauri command → Rust 领域模块 → Windows API`

依赖方向不得反转：Rust 领域模块不依赖 React；Windows API 封装不依赖 UI；UI 不直接拼接 Win32 命令或处理原生句柄。

### 2.2 目标逻辑架构

```mermaid
flowchart TB
  UI["FilePane / FileList / Sidebar / Dialogs"]
  FACADE["src/lib/filesWorkspace/* Facades"]
  BRIDGE["src/lib/bridge.ts"]
  CMD["Tauri Commands (thin adapters)"]
  FS["file_workspace domain"]
  VOL["volume catalog"]
  KNOWN["known folders"]
  ATTR["file attributes"]
  ARCH["archive engine"]
  NET["network drive service"]
  DEV["device eject service"]
  SHELL["Windows Shell / COM / OLE adapters"]
  OS["Win32 / Windows Shell / Filesystem"]

  UI --> FACADE --> BRIDGE --> CMD
  CMD --> FS
  CMD --> VOL
  CMD --> KNOWN
  CMD --> ATTR
  CMD --> ARCH
  CMD --> NET
  CMD --> DEV
  FS --> SHELL
  VOL --> SHELL
  KNOWN --> SHELL
  ATTR --> SHELL
  ARCH --> FS
  NET --> SHELL
  DEV --> SHELL
  SHELL --> OS
```

这是逻辑边界，不要求一次性创建图中所有目录；优先在现有 `file_workspace` 和 `commands/file_workspace.rs` 结构内增量演进。

### 2.3 前端分层

**UI 组件**负责用户交互、焦点、可访问性、视觉反馈、状态/报告/错误展示，并触发 Facade 方法。不得负责：

- 拼接 Windows Shell 命令；
- 直接推断卷 GUID；
- 自行实现 ZIP 安全校验；
- 把系统错误码映射逻辑散落在多个组件；
- 在渲染循环中扫描目录或计算目录大小。

**Facade** 建议按领域增加 `knownFolders.ts`、`volumeCatalog.ts`、`fileAttributes.ts`、`archive.ts`、`networkDrives.ts`、`deviceActions.ts`、`systemClipboard.ts`。Facade 负责参数归一化、类型封装、错误映射、报告归一化和现有服务复用；不建立包含所有功能的巨型 `windows.ts`。

**`bridge.ts`** 只负责 Tauri IPC 封装和类型契约，命令名称、字段和返回类型必须与 Rust serde 类型一致。共享文件 `bridge.ts` 由主 Agent 串行修改；子 Agent 提供接口提案，不得同时写入。

### 2.4 Rust 分层

**Tauri Commands** 只做：参数接收和基础长度限制、统一路径校验、受保护目录策略、选择正确执行线程、调用领域函数、转换稳定错误码。命令不得直接承载复杂递归、ZIP 解压、卷扫描或网络凭据流程。

**领域模块**建议落点：

| 领域 | 建议落点 | 责任 |
|---|---|---|
| 文件基础操作 | 现有 `file_workspace/` | 列目录、stat、复制、移动、删除、路径验证 |
| Known Folders | `file_workspace/known_folders.rs` | Known Folder ID 到实际路径解析 |
| 卷目录 | `file_workspace/volume_catalog.rs` 或等价模块 | 卷身份、挂载点、类型、容量和在线状态 |
| 属性修改 | `file_workspace/attributes.rs` | 安全属性读取/修改和批量报告 |
| 目录大小 | 复用 `resource_cleanup/analysis.rs` | 同一有界扫描引擎服务资源管理和文件工作区；以扫描 ID 协作取消，不新建递归器 |
| ZIP | `file_workspace/archive/` + `fsops/archive.rs` | Rust ZIP 预校验与创建所有权；文件按句柄发布、目录按身份清理；接入既有队列 |
| 网络驱动器 | 独立 `windows/network_drive.rs` 或 `file_workspace/network_drive.rs` | 映射/断开/状态 |
| 设备弹出 | 独立 `windows/device_eject.rs` | 设备到卷映射、安全弹出和 veto |
| Shell | 现有系统集成模块的增量封装 | Open With、属性页、Explorer、Shell 菜单 |

最终路径由主 Agent 根据当前目录结构决定；禁止为了目录名称一致而大规模移动既有代码。

### 2.5 卷服务统一策略

目标是建立统一的 `VolumeCatalog` 领域契约，让现有模块通过适配器消费它。必须保留：

- 每卷独立超时；
- 在途探测去重；
- 无法读取时返回 `unknown/unavailable`，不能伪造 0 字节；
- 卷 GUID 优先于盘符作为身份；
- 一个卷可以有多个盘符/挂载目录；
- 网络卷断连不得阻塞全局列表；
- 光驱无介质与不可访问卷需要不同状态；
- 刷新必须有节流和缓存，不得每次渲染触发枚举。

不得把 UI 的“系统盘”硬编码为 `C:`。主数据卷、Windows 系统卷、当前用户目录所在卷是不同概念。

### 2.6 操作引擎复用

复制、移动、删除、重命名、回收站继续复用现有文件操作和任务体系。ZIP 接入既有任务生命周期：`pending`、`running`、`paused`、`cancelling`、`completed`、`partial`、`failed`、`cancelled`。任务报告复用原结构；ZIP 以一个整体归档作业计数，暂停/取消只在安全检查点生效；作业计数不代表目录原子可见性或逐字节压缩进度。

### 2.7 状态与持久化

- 默认不为卷扫描结果增加数据库持久化；卷状态是运行时快照，可缓存在内存并带 `capturedAt`。
- 用户配置（列、分组、可见列、收藏系统目录）复用现有文件工作区布局持久化机制，按当前设置作用域演进，不新建第二套配置存储。
- 网络凭据不得写入 Task Dock 普通数据库或日志；优先交由 Windows 系统凭据管理和原生交互处理。

### 2.8 兼容与演进

- 既有 IPC 命令保持签名兼容。
- 新字段尽可能 optional，旧数据反序列化要有默认值。
- 不修改已发布数据库迁移；确有持久化需要时追加迁移。
- 不为只读卷目录引入数据库。
- 新 API 先完成契约审查，再由主 Agent 注册到 `lib.rs`、`bridge.ts` 和前端。
- 所有跨平台编译分支必须有非 Windows 行为（返回 Unsupported / 空能力，而不是引用 Windows 类型）。

---

## 3. 接口契约与数据模型（拟议）

> 本节是建议契约，不表示下列 IPC 命令已经存在。正式实现前由主 Agent 与现有 Rust / TypeScript 类型对齐。

### 3.1 通用契约

所有路径类命令必须：

- 接收绝对路径；禁止将相对路径默认为当前工作目录。
- 限制批量数量和单路径长度。
- 通过现有 `validate_abs_path` / `validate_local_path` 等统一入口。
- 拒绝应用受保护目录作为危险操作源或目标。
- 明确处理重解析点、符号链接和 junction。
- 返回逐项结果，不把部分成功伪装为全部成功。
- 错误返回稳定 code，不把原始 Win32 错误文本直接当作 UI 文案。

建议通用报告：

```ts
type FsItemStatus = "ok" | "failed" | "skipped" | "unverified";

interface FsItemResult {
  source: string;
  status: FsItemStatus;
  code?: string;
  message?: string;
}

interface FsBatchReport {
  total: number;
  succeeded: number;
  failed: number;
  skipped: number;
  complete: boolean;
  items: FsItemResult[];
}
```

路径可能包含隐私信息。报告可以返回给当前调用方，但不得写入普通日志。

### 3.2 Known Folders

已注册命令：`fs_known_folders_list`，保持列表响应。

```ts
type KnownFolderKind =
  | "desktop" | "documents" | "downloads" | "pictures"
  | "music" | "videos" | "links" | "saved_games";

interface FsKnownFolder {
  id: string;
  kind: KnownFolderKind;
  displayName: string;
  path: string | null;
  exists: boolean;
  available: boolean;
  source: "windows_known_folder";
  errorCode?: string;
  capturedAt: number;
  stale: boolean;
}
```

约束：

- 使用 Windows Known Folder API，不以 `%USERPROFILE%` 拼接代替。
- 解析用户重定向、OneDrive、非默认位置。
- 不因路径不存在就自动创建。
- 区分路径不存在、权限拒绝、API 不可用：统一用 `available=false` 加稳定错误码表达，不回落为默认路径。
- API 失败时保留 `available=false` 和稳定错误，不伪造默认路径。
- UI 显示名称使用 Task Dock 本地化资源；实际路径使用 API 返回值。
- 释放 `SHGetKnownFolderPath` 返回的 COM 内存。

### 3.3 Volume Catalog

已注册命令：`fs_volume_catalog_get`、`fs_volume_catalog_refresh`。路径到稳定卷键继续使用现有 `fs_volume_keys`；`fs_volume_get_by_path` 仍是拟议，不纳入本轮。

```ts
type FsDriveType =
  | "fixed" | "removable" | "remote" | "optical"
  | "ramdisk" | "unknown";

type FsVolumeStatus =
  | "ready" | "not_ready" | "offline" | "access_denied" | "unknown";

interface FsVolumeCapabilities {
  canRead: boolean | null;
  canWrite: boolean | null;
  canEject: boolean | null;
  isRemovable: boolean;
  isRemote: boolean;
}

interface FsVolumeSnapshot {
  id: string;                  // 本地 Volume GUID；网络优先规范化 UNC
  identityKind?: "volume_guid" | "remote_unc" | "temporary";
  label: string | null;
  fileSystem: string | null;
  driveType: FsDriveType;
  status: FsVolumeStatus;
  driveLetters: string[];
  mountPaths: string[];
  totalBytes: number | null;
  availableBytes: number | null;
  capabilities: FsVolumeCapabilities;
  capturedAt: number;
  stale: boolean;
  errorCode?: string;
}

interface VolumeCatalogResult {
  items: FsVolumeSnapshot[];
  partial: boolean;
  errorCode: string | null;
  capturedAt: number; // 整批完成的纪元毫秒；缓存命中不刷新此值
}
```

规则：一个卷允许多个盘符和多个目录挂载点；`totalBytes` / `availableBytes` 不可读时为 `null`，不得返回 0 伪装为空盘；`id` 稳定性优先于显示路径；网络卷超时只影响该卷；`capturedAt` 与 `stale` 用于 UI 判断缓存快照；不要把“当前数据目录所在卷”直接叫“Windows 系统盘”。

**当前 Phase 1 闭环**：旧协议 `fs_places` 留作兼容；当前打开文件夹分别调用
`fs_known_folders_list` 与 `fs_volume_catalog_get`，卷重试使用 `fs_volume_catalog_refresh`。
三者保持 IPC 命令名；卷 IPC 以统一响应区分完整与部分。部分库存或逐卷失败保留成功数据；完全无法读取且无旧数据时返回可理解的 IPC 错误，而不是把失败当成普通空列表。

`identityKind`（`volume_guid`、`remote_unc`、`temporary`）为新增可选兼容字段；非 Windows 的真实空列表仍是成功响应。
同一稳定卷的某些字段若从前一有效采样补齐，`stale=true`，`capturedAt` 表示结果中最旧的采样时间；
本次成功读取的新字段不回滚。本次诊断码仍保留，当前写保护未知时为 `null`，不会借用旧标志。
无法核实身份的网络盘不得用盘符继承旧 UNC 的缓存。设备级 `canEject` 一律 `null`。

### 3.4 文件属性

读取继续复用现有 `FsStat`。修改拟议命令：`fs_set_attributes_batch`。

```ts
interface FsAttributePatch {
  readonly?: boolean;
  hidden?: boolean;
  archive?: boolean;
}

interface FsSetAttributesRequest {
  paths: string[];
  patch: FsAttributePatch;
}
```

规则：

- 第一阶段只允许 `readonly`、`hidden`、`archive`。
- 不允许通过通用 patch 修改 `directory`、`reparse_point`、`encrypted`、`compressed`、`system`、`offline`、`sparse` 等特殊属性。
- 修改前读取当前属性，保留未修改的未知位。
- 单项失败不影响其余项，但必须返回逐项报告。
- 对系统文件、受保护目录、系统目录批量修改应拒绝或进入明确的高级确认流程。
- 属性修改不能等同于 ACL 权限修改。

### 3.5 目录大小分析

2026-12-06 采用既有资源扫描契约：`resource_disk_analyze({ path, scanId? })` 与
`resource_disk_cancel({ scanId })`，前端由 `resourceDiskAnalyze` / `resourceDiskCancel` 调用。
原先拟议的 `fs_folder_size_start/status/cancel` 不再另行实现。Breaking Change: No；旧单参数分析调用保持兼容。

报告沿用 `ResourceDiskScanReport`：`path/parent/sampledAt`、`totalBytes/totalFiles/totalDirs`、
`rootFilesBytes/rootFiles`、`skippedLinks/skippedErrors`、`truncated/elapsedMs`、子目录和最大文件列表，
并增加 `cancelled` / `excludedProtected`（前端可选以兼容旧后端，Rust 始终返回）。协作时间预算为 8 秒，另有 24 万条目、深度 40、
2 个并发扫描、每次扫描 64 个打开目录句柄；只支持本地盘符路径，拒绝 UNC、映射网络盘、设备路径
和带重解析点祖先的扫描根，遍历不跟随重解析点。
时间预算与取消在遍历检查点生效，不能打断已经进入的单次系统 I/O。
因此总耗时可能超过时间预算。命令层使用真实保护目录；扫描根和遍历过程拒绝或排除保护树及别名，
不返回其名称、字节或文件数，只有排除说明。

文件工作区使用 `FolderSizeSummary`，仅用户点「计算大小」才扫描；目录详细信息和卷详情复用同一组件。
换路径、隐藏或卸载时请求取消，并按扫描代际丢弃旧结果。取消、预算截断、读取错误、跳过链接或保护树排除均须说明范围；
不得把已扫描字节标成精确完整总量。默认不为每个目录自动扫描。

统计的是可读取文件的逻辑大小；整卷总容量、可用容量仍来自 Volume Catalog，二者不得混作磁盘使用率或实际分配空间。

### 3.6 ZIP

复用既有 `FW-ARCHIVE-001`，不另建 Feature 或队列。2026-12-06 实际接口替代原拟议的
`fs_archive_create/extract` 与可配置覆盖策略；Breaking Change: No（原拟议接口未发布）。

| 命令 | 参数 | 结果 |
|---|---|---|
| `fs_archive_preview` | `path` | `FsArchivePreview { entries: string[], entryCount, totalBytes, sourceVersion }` |
| `fs_compress_job_start` | `paths, operationId?` | `FileJobSnapshot` |
| `fs_extract_job_start` | `path, targetParent?, expectedVersion, operationId?` | `FileJobSnapshot` |
| `fs_archive_job_result` | `jobId` | `FsArchiveResult { path, entryCount, totalBytes } \| null` |

预览最多展示 100 个名称，校验完整中央目录、local header 一致性、数据区间与预估大小；
不解码文件内容，CRC 和实际长度在提取时验证。目录名称尾随 `/`。
解压入队必须回传预览取得的 `sourceVersion` 为 `expectedVersion`（非空、最长 160 字节）；
后台复核预览源身份，确认期间源 ZIP 被替换或修改时拒绝并要求重新预览。
压缩接受同父目录的 1–500 个文件/文件夹：单文件按去扩展名后的名称、单目录按原名、多项按「压缩文件」命名 ZIP。
解压总是在所选父目录（默认 ZIP 同级）下建立 ZIP 同名独立目录；创建与解压重名均自动保留两者，不覆盖旧内容。

算法位于 `file_workspace/archive/`，使用 Rust `zip`，只支持 Store/Deflate，不支持加密。
上限为 20,000 条目、深度 64、单文件 2 GiB、输入或展开总量 8 GiB。
读取前还有 footer/索引预算：中央目录 16 MiB、ZIP64 footer 1 MiB、路径索引 16 MiB；
声明展开大小不得超过 `max(压缩字节 × 2048, 1 MiB)`。只接受普通 ZIP/ZIP64，SFX、尾随数据和分卷不支持。
拒绝路径穿越、绝对路径、ADS、Windows 设备名、异常名称、重复大小写别名、文件/目录冲突、链接及特殊文件。
压缩 ZIP 文件写入本次独有的随机暂存，持有创建句柄后在 Windows 以 no-replace 按句柄发布；
成功解除清理职责，失败/取消按持有身份清理，其他平台不降级为可覆盖发布。
解压在完整条目/路径/预算预校验和源身份检查后独占创建最终目录，同名换名、不合并旧树；
逐项写入并校验，全部成功才报告 completed。运行中目录可能可见，不提供整目录原子发布。
失败/取消倒序核对创建身份和内容后清理，目录只删空目录；外来内容、已被改写/替换或无法安全清理的对象保留并报告 `rollback-incomplete`。
具体选择、Windows 子句柄约束和代价见 [ADR-0043](../../adr/0043-windows-archive-publication.md)。

`fsops/archive.rs` 使用既有 worker 和 `JobRegistry`，任务 `kind=compress/extract`、`total=1`；
尚无逐条或字节进度，`bytesTotal=0`，UI 不显示逐字节进度或速率。暂停和取消在 ZIP 条目及流式块检查点生效；
成功完成后的晚到取消不改写成功。不提供 ZIP 失败项重试，既有 copy/move/delete 重试不变。
结果路径由 `fs_archive_job_result` 按需取得，失败详情沿用 `fs_job_report`；广播不含完整路径。

UI 的「压缩为 ZIP」进入既有队列；单 ZIP 的「解压到同名文件夹 / 解压到…」先做只读预览和确认。
完成后只按实际返回的 `path` 刷新父目录；源标签、选区或项目变化时不覆盖新现场。

### 3.7 网络驱动器

2026-12-06 实际接口替代原拟议的 `fs_network_drive_map/unmap/status`；Breaking Change: No，原拟议接口未发布。

| 命令 | 参数 | 结果 |
|---|---|---|
| `fs_map_network_drive` | 无业务参数；运行时取得发起窗口 owner | `completed / cancelled`，或结构化失败 |
| `fs_disconnect_network_drive` | `root, volumeId` | `completed / cancelled`，或结构化失败 |
| `fs_volume_catalog_refresh` | 新增可选 `afterDriveChange`，缺省 false | 原 `FsVolumeCatalogResult` |

映射入口位于打开文件夹的磁盘卷区，使用一次性 STA 线程的 `WNetConnectionDialog1W` 系统界面。
Windows 收集盘符、共享路径、凭据和持久化选项；前端不传、应用不存用户名/密码。
系统对话框由用户完成或取消，不设固定交互截止时间。

断开入口只对有真实盘符、稳定 UNC 身份的网络卷开放；确认区同时展示盘符及 UNC。
命令在执行前 `WNetGetConnectionW` 读取当前映射并匹配 `volumeId`；身份变化或无法确认时拒绝。
使用 `WNetCancelConnection2W` 按所选盘符执行，`force=false`，成功后更新系统持久化配置；
不按 UNC 批量断开，不强制关闭打开的文件句柄。忙、权限、凭据冲突、网络不可达等分为稳定失败类别。

映射与断开共用单在途槽，原生工作真正结束才释放。断开调用方等待 10 秒超时返回
`FS_NETWORK_OPERATION_PENDING`，原生工作可能稍后完成，不能显示取消或成功；用户需刷新确认。
完成后使用 `afterDriveChange=true` 强制刷新卷库存并失效路径卷键缓存；状态继续使用 Volume Catalog，
旧不传参刷新保持兼容。本轮未操作用户实际网络映射，原生对话框和真实映射/断开证据须独立取得。

### 3.8 安全弹出

拟议命令：`fs_device_eject`。

```ts
type FsEjectStatus =
  | "ejected" | "vetoed" | "busy" | "unsupported" | "failed";

interface FsDeviceEjectResult {
  status: FsEjectStatus;
  reasonCode?: string;
  userMessage?: string;
}
```

必须以设备级安全移除为目标，而非仅弹出卷或卸载盘符。收到系统 veto 时显示原因，不得自动强制弹出。

### 3.9 系统剪贴板导出

拟议命令：`fs_copy_paths_to_system_clipboard`。行为：

- 将选中文件作为 `CF_HDROP` 写入系统剪贴板。
- 明确是复制，不写入“剪切”标记。
- 不改变现有工作区 `Ctrl+C` / `Ctrl+X` 的内部语义。
- 复用现有 clipboard platform 写入能力，不重写 `CF_HDROP` 序列化。
- UI 使用独立菜单项“复制到系统剪贴板”。

`FW-CLIP-002` 是系统剪贴板导出，`FW-FILE-004` 是工作区内部剪贴板状态，两者不得合并；`FW-CLIP-002` 与 `FW-FILE-005`（双来源粘贴）是写入/读取两个方向，也不得混为一个状态。

### 3.10 命令与错误码约定

新增命令统一 `fs_` 前缀。拟议错误码：

- `FS_KNOWN_FOLDER_UNAVAILABLE`
- `FS_VOLUME_UNAVAILABLE`
- `FS_VOLUME_REFRESH_TIMEOUT`
- `FS_ATTRIBUTE_UNSUPPORTED`
- `FS_ATTRIBUTE_ACCESS_DENIED`
- `FS_FOLDER_SIZE_LIMIT_REACHED`
- `FS_ARCHIVE_INVALID`
- `FS_ARCHIVE_LIMIT_EXCEEDED`
- `FS_ARCHIVE_PATH_REJECTED`
- `FS_NETWORK_MAP_FAILED`
- `FS_NETWORK_UNMAP_FAILED`
- `FS_DEVICE_EJECT_VETOED`
- `FS_DEVICE_EJECT_UNSUPPORTED`

错误码必须在前端统一映射，不得每个组件单独解析 Rust 字符串。

---

## 4. Windows 原生 API、线程模型与安全规范

### 4.1 路径安全

所有文件系统写操作遵循 fail-closed：

1. 输入必须是绝对路径。
2. 使用现有统一路径校验，不在新模块复制一套弱校验。
3. 规范化路径后检查应用受保护目录。
4. 目录递归必须显式处理 reparse point、junction 和 symlink。
5. 不允许仅靠字符串前缀判断路径包含关系。
6. 路径最终访问对象应尽可能通过句柄确认，避免 TOCTOU。
7. Windows 长路径和 UTF-16 转换必须使用安全长度策略。
8. UNC 路径、目录挂载点和网络盘要区分处理。

路径不能作为普通日志字段。诊断只记录稳定错误码、操作类型、耗时、条目数和必要的匿名化信息。

### 4.2 文件属性安全

`GetFileAttributesW` / `SetFileAttributesW` 类接口修改属性时：

- 先读取当前属性位。
- 只修改用户明确允许的位。
- 保留未知和未修改位。
- 对只读目录、系统文件、受保护目录执行专门校验。
- 每个文件独立报告。
- 批量操作不能把部分失败显示为全成功。

属性位不等于 ACL。隐藏/只读属性不能用来替代安全权限控制。ACL 查看和修改属于独立高风险能力，不进入第一阶段。

### 4.3 COM 与 Shell

**STA**：调用要求 STA 的 Shell / COM 接口必须在正确的 apartment 中初始化和释放。现有 `fs_show_properties` 使用专用 STA 线程并持续处理消息队列；未来增加 Shell UI 时应复用已验证的线程设施，不要在普通 Tokio worker 上随意调用 COM UI。

**模态对话框**：`SHOpenWithDialog` 当前实现涉及主线程投递和系统模态循环。该方案是现有实现的特定约束，不应被复制为所有 Shell API 的通用模板。要求：

- 原生窗口必须有正确 owner。
- 不以进程存在、命令返回或 dummy window 作为显示成功证据。
- 需要通过真实 HWND、窗口 class、尺寸和截图确认。
- 不得在 UI 线程中执行长时间磁盘扫描。
- 新增模态 UI 必须评估 WebView 消息泵阻塞和窗口焦点恢复。

**原生 Shell 右键**：`IContextMenu` / `IContextMenu2` / `IContextMenu3` 涉及 COM 对象生命周期、消息转发、owner-draw 菜单和扩展异常。它是可选增强，不是基础文件工作区的 P0。若未来实现：

- 必须在单独的 Windows Shell adapter 中封装。
- 菜单命令 ID 与 Task Dock 自有动作隔离。
- Shell 扩展崩溃不得导致主窗口退出。
- 不允许把任意 Shell 扩展加载进前端进程。
- 先做可行性 Spike，再决定是否产品化。

### 4.4 OLE 拖放

现有文件拖入/拖出能力必须保持：

- OLE 拖放调用线程拥有正确的输入消息队列。
- `DoDragDrop` 不得随意放到后台线程。
- 拖放对象生命周期完整。
- `CF_HDROP` 数据只作为文件路径载荷，不假设所有拖放来源都提供该格式。
- 拖放失败应有可见反馈或安全回退。
- 不得在拖放过程中永久阻塞主窗口。

### 4.5 卷枚举与超时

卷目录服务必须：

- 以 Volume GUID 作为优先身份。
- 盘符、mount path 作为可变映射。
- 不把“盘符存在”当作“卷可读写”。
- 单卷超时，不能让整个目录挂死。
- 同一卷并发探测去重。
- 断连网络盘使用缓存快照并标 `stale`。
- 未知容量使用 `null`，不使用 0。
- 刷新采用显式触发、节流或缓存失效机制。

不要在 React render 或每次 tab 激活时同步枚举所有卷。

### 4.6 网络驱动器与凭据

- 映射操作必须明确 UNC 目标和盘符。
- 不在日志、数据库、前端状态或错误字符串中写入明文密码。
- 优先调用系统凭据 UI 或当前登录会话。
- 断开时先检查使用状态，尊重系统返回的资源忙错误。
- 网络盘超时不得阻塞其他卷和本地目录操作。
- 不允许为“连接成功”而自动保存用户密码。

### 4.7 安全弹出

安全弹出是设备移除，不是简单卸载盘符。目标流程：

1. 从卷/盘符识别底层设备。
2. 检查设备是否可安全移除。
3. 请求系统安全移除。
4. 处理系统 veto 和 busy。
5. 仅在系统确认成功后显示“已安全弹出”。
6. 若失败，保留设备状态并提示用户关闭占用文件。

禁止：自动强制卸载；自动结束占用进程；用 `IOCTL_STORAGE_EJECT_MEDIA` 直接代替所有 USB 设备安全移除；把“弹出请求已发出”显示成“弹出成功”。

### 4.8 ZIP 安全

ZIP 解压必须防止：

- Zip Slip（`../`、绝对路径、盘符路径、UNC）。
- 解压炸弹（条目、单文件或总展开字节超限；声明大小与实际流式读取均须受预算约束）。
- 重复条目名和大小写冲突。
- Windows 保留设备名（`CON`、`NUL`、`COM1` 等）。
- ADS 路径（冒号）。
- 尾随空格/点造成路径混淆。
- 符号链接、reparse point 和目录逃逸。
- 目标目录内部已有文件被静默覆盖。

解压前先预览；预览不完整时不能执行无确认解压。第一版默认不解压 ZIP 内的 symlink。

### 4.9 线程与执行模型

| 工作类型 | 执行位置 |
|---|---|
| 纯路径/属性位计算 | 普通 Rust 函数 |
| 文件系统阻塞 IO | `spawn_blocking` 或现有受控任务 worker |
| 长时间目录大小统计 | 受控后台任务，可取消 |
| COM STA Shell UI | 专用 STA 线程 + 消息泵 |
| OLE 拖放 | 满足 OLE 和窗口消息要求的线程 |
| UI 更新 | Tauri event / IPC，不直接跨线程操作 React 状态 |
| 卷扫描 | 每卷独立超时、并发去重 |

### 4.10 错误处理与日志

- Rust 返回稳定错误码。
- 前端显示本地化可理解消息。
- 每项操作有明确结果：`ok` / `failed` / `skipped` / `unverified`。
- 不吞异常，不使用空 catch。
- 日志不记录完整文件路径、凭据或剪贴板内容。
- 系统 API 的原始错误码可以作为诊断字段，但不能直接暴露为最终 UI 文案。

---

## 5. Feature 登记、依赖与验收标准

### 5.1 登记与冲突核对

以下是历史并入登记：2026-12-03 对唯一台账的 52 个既有 Feature ID 做了全量比对，新增 10 个。表中状态仅指登记当日，不是当前状态；当前以 [唯一台账](../../features/files-workspace.md) 为准：

| ID | 功能 | 优先级 | 2026-12-03 并入时状态 | 依赖 |
|---|---|---|---|---|
| `FW-WIN-001` | Windows Known Folders | P1 | PLANNED | 现有导航 |
| `FW-WIN-002` | 统一 Volume Catalog | P1 | PLANNED | 现有 `volume.rs`、`resource_cleanup/volumes.rs` |
| `FW-WIN-003` | 卷详情与容量 UI | P1 | PLANNED | `FW-WIN-002` |
| `FW-WIN-004` | 安全文件属性修改 | P1 | PLANNED | 现有 `FsStat`、路径校验、操作报告 |
| `FW-WIN-005` | 文件夹大小分析 | P2 | PLANNED | 任务队列、目录遍历预算 |
| `FW-VIEW-001` | 分组与详细信息列增强 | P1 | PLANNED | 现有 `FileList`、布局持久化、虚拟化 |
| `FW-CLIP-002` | 文件工作区复制到系统剪贴板 | P1 | PLANNED | 现有 clipboard platform / `CF_HDROP` |
| `FW-NET-001` | 网络驱动器映射与断开 | P2 | PLANNED | Volume Catalog、Windows 凭据 UI |
| `FW-DEV-001` | 外接设备安全弹出 | P2 | PLANNED | Volume Catalog、设备映射 |
| `FW-SHELL-001` | 可选 Windows Shell 原生更多菜单 | P2（原草案 P3） | PLANNED | COM STA、消息泵、Shell adapter |

登记说明：

- 草案使用 `PROPOSED`，唯一台账的取值域没有该状态；正式登记统一映射为 `PLANNED`。`PLANNED` 只表示已登记、未开始实现，不代表排期或授权。
- `FW-SHELL-001` 原为 P3；台账只有 P0/P1/P2 三档，因此登记为 P2，并在条目中明确“可选、不进入近期批次”。若未来需要 P3 档，应先修订台账口径，不得临时造值。
- `FW-DEV-001` 与既有 `FW-DEVICE-001`（跨设备传输）是不同能力，禁止混用。
- `FW-CLIP-002` 的序号沿用草案；台账中不存在 `FW-CLIP-001`，该编号族暂不补齐，避免临时重编号造成外部引用漂移。它是“导出到系统剪贴板”，与 `FW-FILE-004`（内部剪贴板状态）、`FW-FILE-005`（系统文件粘贴）区分。
- `FW-ARCHIVE-001` 沿用原编号，2026-12-03 并入时为 `PLANNED / P2`；本节保留当时登记，当前实现和测试状态查唯一台账，不重复登记。

### 5.2 既有 Feature 校准

| Feature | 台账状态 | 校准结论 |
|---|---|---|
| `FW-SYS-001` | PARTIAL | 源码已接入 Open With、属性页、终端；历史 Dev PASS 不等于当前 Release PASS；不升级 |
| `FW-SYS-002` | PARTIAL | 保留 PARTIAL；已移除“打开方式/终端/原生属性缺失”的过时描述，按当前菜单源码重算剩余缺口；不标 PASS |
| `FW-ARCHIVE-001` | PLANNED / P2 | 保留原 ID；按 §3.6 与 §4.8 的 ZIP 安全契约细化 |

### 5.3 各 Feature 验收标准

**FW-WIN-001 Known Folders**

- 不使用用户目录字符串拼接作为唯一实现。
- 正确识别被重定向的桌面/文档/下载目录。
- 缺失/无权访问时显示明确状态，不自动创建。
- Windows 非英文用户名、中文路径和 OneDrive 场景通过原生测试。

**FW-WIN-002 Volume Catalog**

- Volume GUID 是首选稳定 ID。
- 一个卷可映射多个盘符和挂载目录。
- 容量不可读时为 `null`。
- 网络卷超时不会阻塞其他卷。
- 重复刷新不会创建无界探测线程。
- `resource_cleanup` 与文件工作区使用一致的卷事实源。

**FW-WIN-003 卷详情**

- 显示卷标、类型、文件系统、总量、可用量、状态。
- 不把当前数据目录卷错误标成系统盘。
- 缓存过期和刷新失败可区分。
- 无介质光驱和离线网络盘不误报容量。

**FW-WIN-004 属性修改**

- 首批仅 `readonly` / `hidden` / `archive`。
- 保留其他属性位。
- 受保护目录拒绝。
- 批量逐项报告。
- 权限不足和部分成功可见。
- 不混淆文件属性和 ACL。

**FW-WIN-005 文件夹大小**

- 后台执行、可取消、有深度和条目预算。
- 不跟随 reparse point。
- 不完整结果明确标记 `complete=false`。
- 不自动扫描每个文件夹。

**FW-VIEW-001 分组与列**

- 分组与排序分离。
- 25k 条目回归不破坏虚拟化。
- 列配置持久化兼容旧布局。
- 搜索、分页、监听刷新后分组稳定。

**FW-CLIP-002 系统剪贴板导出**

- 输出真实 `CF_HDROP`。
- 不写剪切标记。
- 不改变内部 `Ctrl+C` / `Ctrl+X`。
- 与 Explorer、其他 Windows 文件管理器互通。
- 路径不进入诊断日志。

**FW-NET-001 网络驱动器**

- 合法盘符和 UNC 校验。
- 不保存明文凭据。
- 映射/断开返回稳定状态。
- 断连和忙碌状态不阻塞其他卷。

**FW-DEV-001 安全弹出**

- 只对确认支持的设备提供动作。
- 系统 veto 时不显示成功。
- 不强制结束占用进程。
- 弹出后刷新卷目录并处理失效路径。

**FW-SHELL-001 可选 Shell 菜单**

- 仅完成 Spike 并通过用户确认后才进入实现。
- 菜单命令 ID 与自有动作隔离。
- 扩展崩溃不影响主窗口。
- 不作为 Phase 1–4 的阻塞依赖。

**FW-ARCHIVE-001 ZIP**

- 创建、预览、解压均有任务报告。
- Zip Slip、解压炸弹、路径冲突、非法 Windows 名称测试通过。
- 不跟随 symlink/reparse。
- 不静默覆盖。
- 依赖引入经授权。

### 5.4 依赖关系

```mermaid
flowchart TD
  K["FW-WIN-001 Known Folders"]
  V["FW-WIN-002 Volume Catalog"]
  VD["FW-WIN-003 Volume Details"]
  A["FW-WIN-004 Attribute Edit"]
  F["FW-VIEW-001 Grouping / Columns"]
  C["FW-CLIP-002 System Clipboard Export"]
  N["FW-NET-001 Network Drive"]
  E["FW-DEV-001 Safe Eject"]
  Z["FW-ARCHIVE-001 ZIP"]
  S["FW-SHELL-001 Native Shell Menu"]

  V --> VD
  V --> N
  V --> E
  K --> F
  A --> F
  C --> S
  V --> S
```

依赖只表达实现顺序，不表达优先级或授权。`FW-SHELL-001` 不阻塞任何其他 Feature。

### 5.5 不纳入近期 Feature

- 完整替代 Windows Explorer。
- 文件系统驱动或虚拟文件系统。
- 自研 Windows 文件关联注册中心。
- 全量 ACL 权限编辑器。
- 自研云盘同步。
- 不受限的后台全盘索引。
- 第一阶段支持所有压缩格式和密码管理。

---

## 6. 分阶段计划与协作边界

### 6.1 实施原则

不要求一次性开发所有功能。先修正文档与数据事实源，再逐步扩展用户可见能力；每个阶段都有独立验收和停止条件。

### 6.2 阶段计划

**Phase 0：文档并入与台账校准（2026-12-03 完成）**

范围：合并本规范到 `docs/files-workspace/windows-integration/`；更新总路线图索引；校准 `FW-SYS-001`、`FW-SYS-002`、`FW-ARCHIVE-001`；新 Feature ID 经冲突核对后登记。

验收：`npm run docs:check` 执行并记录；文档不重复定义既有接口；历史验收不被改写为当前 `PASS`。本轮只完成文档与台账，未实现任何 Feature。

**Phase 1：Known Folders + Volume Catalog**

范围：Known Folder API；统一卷数据模型；复用现有容量采样和卷 GUID 识别；左侧导航展示真实系统目录和卷状态。

验收：重定向目录、OneDrive、网络卷、无盘符卷场景；不可用卷不阻塞；无数据不伪造 0；`resource_cleanup` 与文件工作区共享卷事实源。

**Phase 2：文件视图与属性编辑**

范围：分组；详细信息列配置；安全属性修改；适当的多选报告。

验收：25k 大目录性能不回退；旧布局兼容；批量属性部分失败有报告；属性位不被意外清除。

**Phase 3：ZIP + 系统剪贴板导出**

范围：ZIP 创建/预览/解压；复用现有任务和冲突预演；工作区显式复制到系统剪贴板。

验收：ZIP 安全测试通过；真实 `CF_HDROP` 写入和 Explorer 粘贴通过；内部 `Ctrl+C` / `Ctrl+X` 不改变。

**Phase 4：网络驱动器 + 设备安全弹出**

范围：网络盘映射/断开/状态；USB/可移动设备安全弹出。

验收：凭据不落库；网络超时隔离；系统 veto 不显示成功；不强制卸载或结束进程。

**Phase 5：可选 Shell 原生更多菜单**

仅在用户明确需要且 Spike 证明收益大于复杂度后开展。不得作为前述阶段的阻塞依赖。

### 6.3 任务分工（建议，不是当前分配）

| 角色 | 任务 | 建议独占范围 | 禁止并发修改 |
|---|---|---|---|
| 文档任务 | 文档并入、Feature 台账校准 | `docs/files-workspace/windows-integration/**`、索引文档（需主 Agent 指定） | 业务源码 |
| Known Folders / 卷任务 | Known Folders / Volume Catalog | 新领域模块与专属单测 | `bridge.ts`、`lib.rs`、`FilePane.tsx` |
| 视图任务 | 分组与详细信息列 | `FileList` 视图实现、专属布局 helper 与测试 | Rust、`bridge.ts` |
| 属性任务 | 文件属性修改 | Rust attributes 模块和专属测试 | `FilePane.tsx`、`bridge.ts`、`lib.rs` |
| ZIP 任务 | ZIP 引擎 | Rust archive 模块、独立安全测试 | 任务注册共享文件、`bridge.ts`、`lib.rs` |
| 网络/设备任务 | 网络驱动器与安全弹出 | 独立 Windows adapter 和专属测试 | `lib.rs`、`bridge.ts`、左侧导航 |
| 主 Agent | 接口冻结、共享文件集成、测试、验收 | `bridge.ts`、`lib.rs`、命令注册、`FilePane.tsx`、共享类型 | 不覆盖其他任务的未提交修改 |

若子任务必须修改共享文件，必须先向主 Agent 提交接口提案和最小 diff，由主 Agent 串行集成。角色名不等于当前已启动的 Agent，实际分工以任务卡和主 Agent 指派为准。

### 6.4 并行开发协议

每个任务开工前提交：任务目标和不做范围、真实源码调查摘要、需要复用的既有 API、文件所有权列表、接口提案、测试计划。

完成后提交：修改文件列表、新增/修改接口、数据兼容性、执行过的命令和真实输出、未完成项和风险。不得仅写“已完成”。

主 Agent 独立审查代码与集成，不把子任务自测当最终验收。

### 6.5 回滚策略

- Phase 0 文档可按文件回滚，不触碰业务代码。
- 新命令采用新增 IPC，保留既有命令。
- 新字段尽可能 optional。
- 不做破坏性数据库迁移。
- 卷目录默认为只读。
- 网络映射和设备弹出不自动执行。
- 属性修改和解压操作必须逐项报告。
- ZIP 依赖引入前单独评估并获得授权。

---

## 7. 本轮并入记录与校验（2026-12-03）

### 7.1 新增与修改文件

| 文件 | 变更 |
|---|---|
| `docs/files-workspace/windows-integration/README.md` | 新建：目录定位、来源映射、Feature 摘要、维护规则 |
| `docs/files-workspace/windows-integration/01-Windows能力集成规范.md` | 新建：合并 01/02/03/04/06/08 六份草案为唯一总规范 |
| `docs/files-workspace/00-总览与开发路线图.md` | 增加本规范索引、统计更新、10 个新 ID 行、依赖诊断说明 |
| `docs/features/files-workspace.md` | 登记 10 个新 ID；校准 `FW-SYS-002` 描述；统计与变更记录更新 |
| `docs/architecture/files-workspace.md` | 增加跨模块交叉引用与目标架构摘要 |
| `docs/testing/files-workspace.md` | 增加新能力测试计划（未执行） |
| `docs/acceptance/files-workspace.md` | 增加新能力验收矩阵（未执行），保留历史记录 |
| `docs/README.md` | 文件工作区索引增加本规范入口 |

### 7.2 未执行项

2026-12-03 文档并入时**未执行**：

- `npm run typecheck`
- `npm test`
- `npm run test:scripts`
- `cargo test`
- Windows Dev 原生验收
- Release build / 安装包验收

因此本文任何目标能力都不得写成“测试通过”或 `PASS`。

### 7.3 冲突核对结论

- 10 个新 ID 与既有 52 个 Feature ID 无精确冲突。
- `FW-DEV-001` 与 `FW-DEVICE-001`、`FW-CLIP-002` 与 `FW-FILE-004` / `FW-FILE-005` 已在 §5.1 说明边界，禁止互相替代。
- 既有 `FW-SYS-001` / `FW-SYS-002` / `FW-ARCHIVE-001` 保留原编号，不重建编号族。
- 历史并入当日：新增项为 `PLANNED`，既有项状态不变。当前状态按[唯一台账](../../features/files-workspace.md)，本节不跟踪实施状态。

### 7.4 文档检查

- 命令：`npm run docs:check`。
- 基线（改动前）：624 个 Markdown 文件、18 条失效链接、20 条 error、63 条 warning；error 集中在 `docs/component-library/13-V3.1纠偏与验收报告.md`、`docs/ai-capability-center/README.md` 和数据库事实解析，均非本任务文件。
- 本轮改动后：637 个 Markdown 文件、18 条失效链接、20 条 error、63 条 warning；error 与 warning 数量与基线一致，本任务文件没有新增 error。
- 本任务相关文件只有 1 条改动前已存在的 warn：`docs/acceptance/files-workspace.md:558` 的 `npm run build` 属于非执行性引用，不是本次引入。
- 文件总数从 624 增至 637，其中 2 份为本任务新增，其余差值来自其他任务在途文档；本任务未改动它们的结论。
- `docs-check` 只做结构与链接检查，不证明文档内容真实；本轮仍未运行代码测试或原生验收。

### 7.5 遗留问题

- 本规范为 `Proposed`，需用户确认后才能转为 `Active`；转 `Active` 不等于批准实现排期。
- 草案只覆盖 01/02/03/04/06/08，缺少 05/07；本文按现有材料合并，不推测缺失章节内容。
- 来源审计中的代码行号、模块线索未逐项复跑；进入实现前必须按当前 HEAD 重新核对。
- `FW-SYS-002` 的剩余缺口（复制文件名、复制相对路径、菜单分组与原生反馈）需在后续任务中逐项确认。

