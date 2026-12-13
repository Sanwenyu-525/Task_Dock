# Task Dock 文件工作区：Windows 原生操作体验补全

- 文档状态：**Proposed / 待评审**
- 文档日期：2026-12-05
- 适用模块：`workspace/files`
- 适用平台：Windows Desktop / WebView2
- 源码核对范围：地址栏、文件窗格、全局快捷键、系统终端命令、文件工作区功能台账及 Windows 集成规范
- 本轮执行边界：**只形成文档，不修改业务代码、不运行测试、不改变 Feature 状态**

> 本套文档针对 Windows 用户高频操作习惯，重点补全地址栏命令入口、终端类型选择、快捷键兼容、右键菜单动作、系统剪贴板导出和文件分组。它是现有 Windows 集成规范的体验专项，不替代现有 Feature Registry，也不重新定义已经登记的 Windows 系统能力。

## 1. 文档地图

| 文档                                                          | 内容                                                 | 使用场景                 |
|---------------------------------------------------------------|------------------------------------------------------|--------------------------|
| [01-现状审计与目标架构](01-现状审计与目标架构.md)             | 当前真实调用链、已实现能力、缺口根因、目标架构       | 方案评审、架构反思       |
| [02-UI与交互规范](02-UI与交互规范.md)                         | 地址栏命令建议、命令反馈、右键菜单、快捷键、分组 UI  | 前端开发、UI 走查        |
| [03-分阶段实施计划与接口边界](03-分阶段实施计划与接口边界.md) | 批次、文件所有权、TS/Rust 契约、安全边界、兼容和回滚 | 排期、接口冻结、任务拆分 |
| [04-测试与验收矩阵](04-测试与验收矩阵.md)                     | 单元、组件、Rust、Windows 原生和 Release 验收        | 测试执行、独立验收       |
| [05-开发 Agent 执行提示词](05-开发Agent执行提示词.md)         | 可直接交给开发 Agent 的受约束任务说明                | 用户授权后实施           |

## 2. 与现有文档的关系

本专项建议放入：

`docs/files-workspace/windows-native-operations/`

现有文档仍是权威来源：

- 唯一功能台账：[`docs/features/files-workspace.md`](../../features/files-workspace.md)
- 文件工作区架构：[`docs/architecture/files-workspace.md`](../../architecture/files-workspace.md)
- 测试矩阵：[`docs/testing/files-workspace.md`](../../testing/files-workspace.md)
- 验收矩阵：[`docs/acceptance/files-workspace.md`](../../acceptance/files-workspace.md)
- Windows 系统能力总规范：[`docs/files-workspace/windows-integration/README.md`](../windows-integration/README.md)
- Windows 能力接口与安全规范：[`docs/files-workspace/windows-integration/01-Windows能力集成规范.md`](../windows-integration/01-Windows能力集成规范.md)

**不建立第二份 Feature 状态表。** Feature ID、优先级、状态、测试结论和验收结论仍以 `docs/features/files-workspace.md` 为唯一事实源。

## 3. Feature 归属

| 本专项能力                                            | 既有 Feature                                                   | 当前台账状态（源码核对时） | 处理原则                                      |
|-------------------------------------------------------|----------------------------------------------------------------|----------------------------|-----------------------------------------------|
| 地址栏命令入口、Ctrl+L 全选、路径解析反馈             | `FW-NAV-001`                                                   | `PARTIAL`                  | 扩展现有地址栏，不新增 ID                     |
| CMD / PowerShell / pwsh / Windows Terminal 选择       | `FW-SYS-001`                                                   | `PARTIAL`                  | 扩展现有终端命令，不新建终端子系统            |
| 当前目录空白处打开终端、复制文件名/相对路径、菜单分组 | `FW-SYS-002`                                                   | `PARTIAL`                  | 补全现有菜单动作                              |
| 系统剪贴板文件导出                                    | `FW-CLIP-002`                                                  | `PLANNED`                  | 复用现有 Windows clipboard platform           |
| 按类型/日期/大小分组与列增强                          | `FW-VIEW-001`                                                  | `PLANNED`                  | 扩展现有视图与 `file_workspace_layouts`       |
| ZIP、文件夹大小、属性修改、网络驱动器、安全弹出       | `FW-ARCHIVE-001`、`FW-WIN-004/005`、`FW-NET-001`、`FW-DEV-001` | `PLANNED`                  | 继续遵循 Windows 集成规范，不在本专项重复设计 |

> 状态仅表示本次读取到的台账文本，不代表本轮复测或重新验收。实施后必须重新读取当前台账并按实际证据更新。

## 4. 当前源码事实摘要

1.  `FilePane.tsx` 的地址栏输入框当前只执行路径规范化和 `openInPane`，不是命令解释器。
2.  `Ctrl+L` 已通过 `FW_EVENT.focusPath` 聚焦路径输入框；当前实现未显式调用 `select()` 全选文本。
3.  Rust `fs_open_terminal` 已存在：目录作为工作目录；文件目标取父目录；优先 `wt.exe -d <dir>`，失败回退 `cmd.exe`，并通过 `current_dir` 设置工作目录。
4.  终端入口已有于条目右键菜单，但当前源码搜索未发现目录空白处“在此文件夹中打开终端”入口。
5.  `FilesWorkspacePanel.tsx` 当前把 F5 绑定到跨窗格复制、F6 绑定到跨窗格移动；这与 Windows 用户常见的 F5 刷新、F6 焦点切换习惯冲突。
6.  复制完整路径已有；复制文件名和相对路径仍是 `FW-SYS-002` 的已登记缺口。
7.  本轮 Git 工作树存在其他任务的大量未提交修改；不得 reset、clean、覆盖或回滚其他 Agent 的改动。

详细证据与调用链见文档 01。

## 5. 维护规则

1.  源码与可复现输出 \> 测试/原生证据 \> 文档描述。
2.  目标接口统一标记“拟议”，不得写成已存在。
3.  历史 Dev PASS 不得继承为当前 Release PASS。
4.  每次实现后同步更新本专项文档、Feature Registry、测试矩阵和验收矩阵。
5.  任何命令入口都必须遵循“显式、白名单、无 Shell 字符串拼接、错误可见”的安全原则。
6.  不允许为本专项重复实现文件复制/移动/删除、系统剪贴板底层、布局持久化、任务队列或终端启动基础设施。
7.  本文档不构成开发授权；开发 Agent 必须等待用户明确指令。

## 6. 本轮工作记录

- 已完成：读取地址栏、快捷键、终端 Rust 命令、Bridge、右键菜单、Feature Registry、Windows 集成规范和相关架构文档。
- 未完成：业务代码修改、Vitest、Rust 测试、Windows WebView2 原生验证、Release 构建。
- 结论：**方案文档已形成；实现状态仍以现有代码和 Feature Registry 为准。**
