# Windows 原生操作体验（文件工作区专项）

> 文档状态：A1/A2 已实施（Dev），其余批次 `Proposed`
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

## 2. 批次状态（2026-12-05）

| 批次 | 范围 | 状态 | 证据 |
|---|---|---|---|
| A1 | 地址栏意图解析、cmd / powershell / pwsh / wt、Ctrl+L 全选、建议层 | **IMPLEMENTED / TESTED / DEV VERIFIED** | `src/lib/filesWorkspace/addressInput.ts` + 纯函数 18 用例；`FilePane.addressBar.test.tsx` 13 用例；Dev 原生见验收 §30 |
| A2 | 目录空白处「在此文件夹中打开终端」 | **IMPLEMENTED / TESTED / DEV VERIFIED** | 同上（空白处菜单用例 + 原生） |
| B1 | 复制文件名 / 父目录 / 相对路径、菜单分组 | **IMPLEMENTED**；自动化与原生分别记录 | [B1 证据](evidence/b1-20261205/README.md) |
| B2 | 系统剪贴板 `CF_HDROP` 导出 | `PLANNED` | — |
| C1/C2 | 分组、列配置 | `PLANNED` | — |
| D1 | F5/F6 迁移 | `DEFERRED`（需单独评审） | — |

状态口径：`IMPLEMENTED` 只代表源码存在；`TESTED` 代表本轮自动化通过；`DEV VERIFIED` 代表隔离 Dev
实例真实 WebView2 通过；`RELEASE VERIFIED` 需正式 Release 构建，本轮未执行。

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
5. **入口位置**：条目右键保留原「在终端中打开」（文件用父目录、文件夹用自身）；目录空白处新增
   「在此文件夹中打开终端」，目标固定为当前窗格目录，不读也不改选择。
6. **建议层**：只在输入是白名单别名前缀时出现，`role=listbox` + `aria-activedescendant`，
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
