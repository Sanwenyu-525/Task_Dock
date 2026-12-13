# Windows 原生操作体验（文件工作区专项）

> 文档状态：A1/A2 已实施并完成 2026-12-05 第二轮整改；原生仍 `PARTIAL`（WT 宿主阻塞）
> 文档类型：专项设计 + 实施边界
> 责任模块：workspace/files
> 最后更新：2026-12-05
> 适用平台：Windows Desktop / WebView2
> 事实依据：[唯一功能台账](../../features/files-workspace.md)、[文件工作区架构](../../architecture/files-workspace.md)、[测试矩阵](../../testing/files-workspace.md)、[验收矩阵](../../acceptance/files-workspace.md)、[Windows 能力集成规范](../windows-integration/README.md)

本目录承载「补入口、补命令意图解析、统一快捷键语义」的专项方案：地址栏命令入口、终端类型选择、
右键动作、系统剪贴板导出、文件分组。它不替代 Windows 集成规范，也不重新定义已登记的 Windows 能力。

## 1. 文档地图

| 文档 | 内容 | 当前性质 |
|---|---|---|
| [01 现状审计与目标架构](01-现状审计与目标架构.md) | 真实调用链、已实现能力、缺口根因、目标架构 | 审计（含 2026-12-05 校正） |
| [02 UI 与交互规范](02-UI与交互规范.md) | 地址栏命令建议、反馈、右键菜单、快捷键、分组 UI | 规范 |
| [03 分阶段实施计划与接口边界](03-分阶段实施计划与接口边界.md) | 批次、所有权、TS/Rust 契约、安全边界、回滚 | 计划（含校正） |
| [04 测试与验收矩阵](04-测试与验收矩阵.md) | 单元、组件、Rust、原生、Release 验收 | 验收计划 |
| [05 开发 Agent 执行提示词](05-开发Agent执行提示词.md) | 受约束的实施说明 | 执行约定 |
| [06 本地文件操作与级联菜单规范](06-本地文件操作与级联菜单规范.md) | 第一批菜单结构、上下文与本地操作 | 设计约束 |
| [07 本地文件菜单测试与验收清单](07-本地文件菜单测试与验收清单.md) | UI、目标快照、Windows 文件与跨应用闭环 | 验收标准，实测见[文件工作区验收](../../acceptance/files-workspace.md) |
| [08 本地文件菜单开发 Agent 提示词](08-本地文件菜单开发Agent提示词.md) | 第一批实施范围及延期项 | 原始任务说明 |

第一批覆盖公共菜单树、目录与选区菜单，以及现有创建、传输、剪贴板和终端入口。2026-12-06 继续接入卷详情与系统动作、显式目录大小统计、ZIP 与既有任务队列。目录空白菜单还提供视图尺寸、独立分组与组内排序、刷新、撤销删除和新建。完整列管理、安全属性、移动与重命名的撤销、文件重做均为后续项。

## 2. 批次状态（2026-12-05）

| 批次 | 范围 | 状态 | 证据 |
|---|---|---|---|
| A1 | 地址栏意图解析、cmd / powershell / pwsh / wt、Ctrl+L 全选、建议层 | **IMPLEMENTED / TESTED**；原生 `PARTIAL`：cmd、powershell、pwsh 的真实进程 CWD 已通过；`wt` 在本机为无窗口 no-op，记 `BLOCKED`；不得记完整 `DEV VERIFIED` | `src/lib/filesWorkspace/addressInput.ts` + 纯函数用例；`FilePane.addressBar.test.tsx`；原生见 `evidence/native-ops-20261205` 与 [R2 验收](evidence/native-ops-r2-20261205/README.md) |
| A2 | 目录空白处「在此文件夹中打开终端」 | **IMPLEMENTED / TESTED**；原生 `PARTIAL`：空白菜单可打开，但默认 WT 在本机 no-op，未取得 shell CWD，记 `BLOCKED` | 组件用例；R2 证据同上 |
| B1 | 复制文件名 / 父目录 / 相对路径、菜单分组 | **IMPLEMENTED**；自动化与原生分别记录 | [B1 证据](evidence/b1-20261205/README.md) |
| B2 | 系统剪贴板 `CF_HDROP` 导出 | **IMPLEMENTED / TESTED**；单任务槽、`6s` 截止与状态分档已完成；Dev 原生 `PASS 10 / FAIL 0 / NOT_RUN 3` | [B2 收口证据](evidence/b2-r2-20261205/README.md)（历史见 [b2-20261205](evidence/b2-20261205/README.md)） |
| C1/C2 | 分组、列配置 | 分组已接入。完整列配置待实现 | [分组交互](02-UI与交互规范.md#7-文件分组-ui-fw-view-001) |
| D1 | F5/F6 迁移 | `DEFERRED`（需单独评审） | — |

### 2026-12-06 磁盘、目录大小与 ZIP

| 范围 | 实际集成边界 | 验收状态 |
|---|---|---|
| 卷详情与系统动作 | 打开文件夹的磁盘卷行原地展开；复用统一库存、Explorer、Windows 驱动器属性与刷新，整卷容量和扫描文件大小分名 | 本轮结果见[验收记录](../../acceptance/files-workspace.md#磁盘目录大小与-zip2026-12-06)，不继承 Phase 1 历史通过 |
| 目录大小 | 目录详细信息和卷详情复用资源扫描；显式开始、协作取消，过期结果不回填 | 已实现；Dev 基础字节与 UI 已验证；原生取消/权限/预算边界未验。UNC、映射网络盘和设备路径不支持 |
| ZIP | 压缩文件按句柄发布；解压独占创建最终目录、按创建身份清理，均进入既有队列。运行中目录可能可见，取舍见 [ADR-0043](../../adr/0043-windows-archive-publication.md) | 已实现；本轮 Dev 的连续重名、外部 ZIP、源替换/穿越拒绝、产物回显及 CRC 失败清理通过。Rust 单元编译阻断，原生取消/大包、外来内容注入与 Release 未验 |
| 网络驱动器 | Windows 原生映射界面处理凭据；所选盘符在确认与身份复核后非强制断开，完成后刷新统一库存 | 已实现；前端与 Dev 无效根拒绝已验证；不操作用户真实映射盘补证，原生凭据界面和实际映射/断开未验 |

本轮最新联合前端 15 文件 / 187 项、修正后隔离 Windows Dev 12 项 / 12 项通过。当前原生结论仅取最终轮次，早期单轮通过和中间失败保留历史。范围以[本轮验收记录](../../acceptance/files-workspace.md#磁盘目录大小与-zip2026-12-06)为准，不等于全部规划能力、真实网络映射/断开或 Release 通过。

接口、安全上限和不支持项归属[Windows 集成规范 §3.5–3.6](../windows-integration/01-Windows能力集成规范.md#35-目录大小分析)；测试范围归属[测试矩阵 §37](../../testing/files-workspace.md#37-磁盘目录大小与-zip2026-12-06)，不在此重复维护命令和测试数字。

状态口径：`IMPLEMENTED` 只代表源码存在；`TESTED` 代表本轮自动化通过；`DEV VERIFIED` 代表隔离 Dev
实例真实 WebView2 通过，且**必须包含该批次要求的行为证据**（终端批次必须证明真实工作目录，
地址栏批次必须证明真实输入框交互）；缺少任一项只能记 `PARTIAL` / `NOT_RUN`，不能记整批通过。
`RELEASE VERIFIED` 需正式 Release 构建，本轮未执行。

### 2.1 2026-12-05 第二轮整改（R2）

| 项 | 缺陷 | 处理 | 验收 |
|---|---|---|---|
| P0 | 地址栏在调用 `openInPane` 前退出编辑态并改导航历史；`openInPane` 只改状态、不校验目录真实可用 | 提交改为事务：先经 `validateFolderPath`（新增目录可用性探测 IPC）校验，成功才 `openInPane`；失败保留输入与全部状态；请求绑定 paneId / tabId / 工作区作用域，异步期间防重复提交 | `FilePane.addressBar.test.tsx` R2 用例 + 原生不存在路径 |
| P1 | `addressInput.ts` 用对象字面量查别名，`constructor` / `toString` / `__proto__` 等继承属性可进入终端意图；绝对路径含合法 `&` / `;` / 反引号 / `$(` 被误拒 | 别名改 `Map` 白名单；命令意图与路径意图分离校验；路径只按 Windows 命名规则校验；明确盘符根、设备命名空间与长路径策略 | `addressInput.test.ts` ADR-R2 用例 + 组件用例 |
| P1 | 终端按裸程序名启动；`terminal_working_dir` 用 `is_dir()` 静默把失效目标退到父目录；同步 IPC 在慢盘上阻塞；UNC + CMD 生成错误 CWD；前端重新包装 Error 导致重复诊断；多选仍可点单目标终端 | 受信解析（固定系统/store 位置 + 受限 PATH）；显式终端缺失/不可用不回退；UNC + CMD 明确拒绝；异步 `spawn_blocking`；元数据分类错误码；保留原错误归属；多选禁用条目终端入口；GUI 宿主用 `CreateProcessW` 新控制台且不继承标准句柄 | Rust 终端用例 + 原生 cmd / powershell / pwsh 真实 CWD；wt 宿主机无窗口记 `BLOCKED` |
| B1 | 相对路径基准文案易误解；未来「复制相对项目路径」需求未登记 | 文案明确「相对当前窗格目录」；仅登记未来需求，不扩实现 | 菜单用例 + 原生文本复制 |
| B2 | 真实 `CF_HDROP` 与 Explorer 粘贴未验证 | 不重写平台；独立验收脚本核对真实剪贴板格式、序列号与粘贴结果 | R2 证据 |
| B2 收口 | 超时/忙/平台不支持/写入失败混为一个错误；超时不释放槽可重复启动；非 Windows 仍展示入口；`C:` 被猜成盘符根 | 进程内单任务槽 + 调用方 `6s` 截止（超时只放弃等待、槽由原生工作返回才释放）；状态分档 `busy/timeout/unsupported/writeFailed` 独立文案；前端按宿主平台隐藏入口、后端保留 `unsupported`；地址栏拒绝 `C:` 与 `C:item` | Rust 单测（槽/超时/慢探测）+ 组件用例 + Dev 原生 10 PASS / 3 NOT_RUN（[证据](evidence/b2-r2-20261205/README.md)） |

R2 的源码范围固定为：`src/lib/filesWorkspace/addressInput.ts`、`folderPicker.ts`、
`src/components/files/FilePane.tsx`（地址栏与菜单段）、`src/lib/bridge.ts`（新增探测入口）、
`src-tauri/src/commands/file_workspace.rs`（终端段）、`src-tauri/src/file_workspace/paths.rs`
（目录探测）、对应测试与本文档。不新增 Feature ID，不改功能台账状态枚举。

## 3. 实施要点（A1/A2 实际落地）

1. **解析与执行分离**：`classifyAddressInput` 是纯函数，只输出
   `navigate / open-terminal / navigate-up / noop / invalid`；不碰 IPC、文件系统、进程。
2. **后端仍是安全边界**：终端类型作为受限枚举 `cmd | powershell | pwsh | wt` 传给
   `fs_open_terminal`，Rust 只按白名单选程序，参数逐项 `.arg(...)`，工作目录用 `current_dir`，
   不存在任何 Shell 字符串拼接。
3. **默认与显式分离**：不传 `terminalKind` = 历史默认（Windows Terminal 优先、失败回退 CMD）；
   显式选择 = 只启动该终端，未安装返回 `FS_TERMINAL_NOT_INSTALLED:<kind>`，
   其他失败返回 `FS_TERMINAL_LAUNCH_FAILED:<kind>`，**不静默换终端**。
4. **导航与命令互斥**：命令失败不产生目录跳转；路径格式非法不产生进程；`.` 保持当前位置（noop）、
   `..` 走上/一级；无法识别的输入只保留文本并给行内说明。
5. **入口位置**：条目右键保留原「在终端中打开」（文件用父目录、文件夹用自身，**多选时禁用**）；
   目录空白处新增「在此文件夹中打开终端」，目标固定为当前窗格目录，不读也不改选择。
6. **地址栏事务（R2）**：路径意图先 `validateFolderPath` 校验（独立只读探测，区分不存在、不是目录、
   权限拒绝、网络不可达、其他不可读），成功后才 `openInPane`；校验期间锁定本次提交并显示处理中，
   失败保留输入、原目录、选择、历史与最近目录。请求快照绑定 paneId、tabId 与工作区作用域，
   切换标签/窗格/项目或取消编辑后旧结果一律丢弃；不维护第二份目录状态或导航历史。
7. **终端可靠性（R2）**：程序按固定系统位置与受限 PATH 解析，不依赖裸程序名搜索；默认仍 WT 优先、
   CMD 回退，显式选择缺失/失败不回退；UNC + CMD 明确拒绝，不映射网络驱动器；启动在阻塞线程执行，
   不占 IPC 线程；错误码区分未安装、启动失败、路径不存在、权限拒绝、UNC 不支持。
8. **建议层**：只在输入是白名单别名前缀时出现，`role=listbox` + `aria-activedescendant`，
   上/下键移动、Enter 执行、Escape 先收建议再取消编辑；点击建议用 `mousedown.preventDefault()`
   防止输入框 blur 抢先卸载。

## 4. 与既有文档的关系

- Feature ID、优先级、状态与结论**只**登记在 [功能台账](../../features/files-workspace.md)：
  A1 → `FW-NAV-001` + `FW-SYS-001`；A2 → `FW-SYS-001/002`；B1 → `FW-SYS-002`；
  B2 → `FW-CLIP-002`；C → `FW-VIEW-001`。不新增 Feature ID，不建第二份状态表。
- 终端、属性、ZIP、网络盘、安全弹出等底层能力仍按 [Windows 集成规范](../windows-integration/README.md) 管理。
- 快捷键冲突治理（F5/F6）与全局快捷键注册体系仍需单独设计，本文档只登记迁移要求。

## 5. 维护规则

1. 源码与可复现输出 > 测试/原生证据 > 文档描述；历史 Dev 结论不得继承为当前 Release 结论。
2. 目标接口统一标「拟议」；已实现接口必须写真实命令名与真实错误码。
3. 实施后同步更新本文档、功能台账、测试矩阵、验收矩阵；不新建重复手册。
4. 任何命令入口必须遵循「显式、白名单、无 Shell 字符串拼接、错误可见」。
5. 不重复实现文件复制/移动/删除、系统剪贴板底层、布局持久化、任务队列或终端启动基础设施。
6. 「终端工作目录」「地址栏真实交互」只能由真实 Dev 实例证据判定；IPC 成功、进程存在、Rust
   参数单测或组件模拟均不能替代，缺证据只能记 `NOT_RUN` / `PARTIAL`。

## 6. 已登记但本轮不实施的需求

| 需求 | 归属 | 说明 |
|---|---|---|
| 「复制相对项目路径」 | `FW-SYS-002` | 以项目根为基准的独立动作；需要项目根缺失/跨根/非项目标签时的禁用规则与文案。本轮只记录，不扩大 B1，不与「相对当前窗格目录」共用一个动作。 |
| F5/F6 Windows 习惯迁移 | D1 | 需单独评审与快捷键冲突治理。 |
| C1/C2 分组与列配置 | `FW-VIEW-001` | `PARTIAL`。列表、网格均支持分组，完整列配置待实现。 |
