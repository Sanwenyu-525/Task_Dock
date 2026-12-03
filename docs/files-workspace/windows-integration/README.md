# Windows 文件系统与 Shell 能力集成

> 文档状态：Proposed
> 文档类型：Workspace Domain Specification
> 责任模块：workspace/files
> 维护角色：文件工作区维护者
> 最后更新：2026-12-03
> 最后源码核对：2026-12-03
> 核对基准：main@0e83188
> 适用范围：Desktop / Windows
> 事实依据：[Windows 能力集成规范](01-Windows能力集成规范.md)；[文件工作区功能台账](../../features/files-workspace.md)；[总路线图](../00-总览与开发路线图.md)
> 替代关系：无（首次并入）

## 1. 目录定位

本目录承载 Windows 文件系统与 Shell 能力的目标设计、接口提议、安全规范和分阶段计划，覆盖 Known Folders、统一卷目录、卷详情、属性修改、文件夹大小、ZIP、网络驱动器、设备安全弹出、系统剪贴板导出和可选 Shell 原生菜单。

规范状态为 `Proposed`：它描述目标与约束，不构成实现授权，也不证明任何能力已经实现或通过验收。

## 2. 文档

| 文档 | 内容 | 状态 |
|---|---|---|
| [01-Windows能力集成规范.md](01-Windows能力集成规范.md) | 现状审计、目标架构、接口契约、原生 API 安全、Feature 登记、阶段计划 | Proposed |

本目录只保留一份总规范，不创建第二份并行规范；任何细化都应回到这份文档或它指向的唯一归属文档。

## 3. 合并来源

2026-12-03 将外部草案 `TaskDock-Windows-FileSystem-Shell-Docs` 并入本目录，来源与章节映射如下：

| 来源 | 并入位置 |
|---|---|
| `01-现状审计与能力矩阵.md` | 规范 §1 |
| `02-目标架构与模块边界.md` | 规范 §2 |
| `03-接口契约与数据模型.md` | 规范 §3 |
| `04-Windows原生API线程与安全规范.md` | 规范 §4 |
| `06-Feature注册表与依赖关系.md` | 规范 §5，并以唯一台账登记为准 |
| `08-分阶段计划与协作边界.md` | 规范 §6 |
| `AGENT-00-文档并入与台账校准.md`、`AGENT-01-KnownFolders与卷服务.md` | 并入记录与执行边界，见规范 §7 |

草案中的 `PROPOSED` 编号已按唯一台账的取值域改为 `PLANNED`；`FW-SHELL-001` 原标记 P3，因台账只有 P0/P1/P2 三档，正式登记为 P2，并明确不进入近期批次。

## 4. 已登记 Feature

| ID | 能力 | 优先级 | 台账状态 | 依赖 |
|---|---|---|---|---|
| `FW-WIN-001` | Windows Known Folders | P1 | TESTING | 现有导航 |
| `FW-WIN-002` | 统一 Volume Catalog | P1 | TESTING | 现有 `volume.rs`、`resource_cleanup/volumes.rs` |
| `FW-WIN-003` | 卷详情与容量 UI | P1 | PARTIAL | `FW-WIN-002` |
| `FW-WIN-004` | 安全文件属性修改 | P1 | PLANNED | 现有 `FsStat`、路径校验、操作报告 |
| `FW-WIN-005` | 文件夹大小分析 | P2 | PLANNED | 任务队列、目录遍历预算 |
| `FW-VIEW-001` | 分组与详细信息列增强 | P1 | PLANNED | 现有 `FileList`、布局持久化、虚拟化 |
| `FW-CLIP-002` | 文件工作区复制到系统剪贴板 | P1 | PLANNED | 现有 clipboard platform / `CF_HDROP` |
| `FW-NET-001` | 网络驱动器映射与断开 | P2 | PLANNED | Volume Catalog、Windows 凭据 UI |
| `FW-DEV-001` | 外接设备安全弹出 | P2 | PLANNED | Volume Catalog、设备映射 |
| `FW-SHELL-001` | 可选 Windows Shell 原生更多菜单 | P2（原草案 P3） | PLANNED | COM STA、消息泵、Shell adapter |

既有 `FW-SYS-001`、`FW-SYS-002`、`FW-ARCHIVE-001` 保留原编号；状态、测试与验收结论一律以 [功能台账](../../features/files-workspace.md)、[测试矩阵](../../testing/files-workspace.md) 和 [验收矩阵](../../acceptance/files-workspace.md) 为准。

> 2026-12-03 Phase 1 已实现 `FW-WIN-001/002` 与 `FW-WIN-003` 的基础导航展示；
> 三项均未做原生或 Release 验收，`TESTING`/`PARTIAL` 不等于 `PASS`。

## 5. 阅读顺序

1. 先读 [功能台账](../../features/files-workspace.md) 确认当前真实状态。
2. 读本规范 §1–§4，确认现状、边界与安全约束。
3. 读 §5–§6，确认登记 ID、依赖、验收口径和阶段计划。
4. 读 §7，确认本轮并入范围、未执行项和校验结果。

## 6. 维护规则

- 不在此目录另建 Feature 状态表；ID、优先级、状态和依赖只登记在唯一台账。
- `Proposed` 不得写成已生效；目标接口统一标注“拟议”，不与既有 IPC 混列。
- 历史 Dev/Release 证据按日期和版本引用，不继承为当前结论。
- 新增或修改本文档后运行 `npm run docs:check`，并记录真实输出。
