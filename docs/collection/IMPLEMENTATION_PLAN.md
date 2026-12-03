# 收集与暂存 V2：实施计划与多 Agent 协作

> 文档状态：Proposed
> 文档类型：Implementation Plan
> 责任模块：Collection / Shelf / Notes
> 维护角色：Architecture Governance（总控）
> 最后更新：2026-12-03
> 最后源码核对：2026-12-03
> 核对基准：`82ca810` + 当前未提交工作树
> 适用范围：Shared
> 实现状态：implemented（P1–P6 代码与定向自动化已落地；P7 运行态与集成验收仍未完成）
> 验证证据：`docs/acceptance/collection-notes-v2-2026-12-03/report.md`（第二轮修复后的定向 Rust/前端测试、tsc、docs 检查；真实 Tauri 运行态未执行）
> 验收结论：CONDITIONAL_PASS（自动化层通过；运行态未验证，不得记为整体 PASS）
> 替代关系：无

## 1. 总体原则

- 文档先行，用户确认目标架构后才进入代码实施。
- 每阶段开工先重新核对工作区，不依赖本方案假设源码没有变化。
- 先实现分区基础，再实现分区投递。
- Capture 批量操作依赖来源关系与目标操作契约。
- Notes metadata 和跨模块引用先确定数据模型，再写 UI。
- 共享文件由主 Agent 唯一所有者修改。
- 不允许所有八项功能同时交给多个 Agent 并行修改。

## 2. 阶段规划

### P0：文档评审与基线冻结

范围：
- 用户确认产品边界；
- 确认分区视觉/文件夹边界；
- 确认 Capture 批量删除暂缓；
- 确认笔记 metadata 首期桌面端；
- 将 Proposed 目标写入现有文档索引；
- 需要时创建 Accepted ADR。

准入：用户明确批准；已审查专题 README 的 dirty diff；不覆盖其他 Agent 修改。

### P1：自定义可视化分区 + 批量归组

范围：
- 分区 CRUD UI；
- 分区 icon/color token；
- 分区排序；
- 主区分区 section；
- 空分区；
- 分区独立分页；
- 原子批量归组；
- Alt+拖动到分区；
- 保留 Alt+拖动垃圾桶与 OLE 拖出。

不包含分区级文件投递、智能分区、自动规则重构、无限层级。

### P2：分区级投递

范围：
- 选择现有 DropTarget；
- 后端 preview；
- group_id + target_id 执行；
- 复用 fsops；
- 逐项结果；
- 最近使用时间更新；
- >200 项明确限制。

不包含 link/text 自动导出、自动下载、自动删除 Shelf 记录、超大分区后台持久化长任务。

### P3：Capture 专注处理 + 批量处理

范围：
- 稳定 cursor；
- 专注处理 session；
- 进度与快捷键；
- 当前已加载项多选；
- 批量 mark handled；
- 批量 convert task；
- 批量 send to shelf；
- 批量操作报告；
- 来源到 Shelf 的幂等映射。

不包含全库全选、批量硬删除、自动转移附件、自动 AI 分类。

### P4：Capture 追加到已有 Note

范围：
- `note_capture_sources`；
- 现有 source_capture_id 回填；
- `notes_append_captures`；
- revision CAS；
- 单条与批量入口；
- NoteEditor flush/reload；
- 来源定位和失效状态。

### P5：Notes 分类与标签

范围：
- `note_categories`；
- `notes.category_id`；
- `note_tags`；
- 分类 CRUD/排序；
- 标签增删/重命名；
- 分类/标签过滤；
- NotesPanel / NoteEditor UI。

### P6：Notes 引用 Shelf

范围：
- `note_shelf_links`；
- 选择器；
- 有效/失效引用状态；
- 跳转 Shelf 定位；
- 备份恢复；
- Shelf 删除/恢复联动。

### P7：跨模块集成与最终验收

范围：
- 三个 Tab 完整流转；
- 全局搜索定位；
- 备份恢复；
- 中英文；
- 响应式；
- Tauri/Windows 实机；
- 文档与索引同步。

不得把前面各阶段单测通过直接等同于整体 PASS。

## 3. 推荐 Agent 分工

| 角色 | 唯一负责范围 | 禁止并行修改 |
|---|---|---|
| 主 Agent / 架构负责人 | 公共契约、迁移、backup schema、`src/lib/bridge.ts`、`src-tauri/src/lib.rs`、跨模块集成和最终索引 | 不允许其他 Agent 同时修改这些共享文件 |
| Shelf Agent | Shelf group UI/Store/Rust domain/DropTarget 交互和测试 | 不修改 Capture/Notes 领域 |
| Capture Agent | Capture focus/batch UI/Store/Rust domain/测试/locale | 不修改 Shelf group 主流程和 Notes schema |
| Notes Agent | Notes categories/tags/append/shelf links UI/Store/Rust domain/测试 | 不修改 Capture/Shelf 核心业务 |
| 验收 Agent | 只读审查、独立测试、视觉/运行态证据 | 不擅自修复共享文件 |

跨模块命令、迁移和 backup schema 由主 Agent 串行集成；子 Agent 可以提交契约建议和独立模块实现，但不能各自抢改 bridge、lib.rs、migrations.rs、backup/schema.rs。

## 4. 共享工作树保护

每阶段开工：
1. `git status --short`；
2. `git diff -- <目标文件>`；
3. 查看未跟踪文件；
4. 记录目标文件已有修改；
5. 对文件所有权进行确认。

禁止：
- `git restore .`；
- `git clean -fd`；
- 全局 `git add .`；
- 未经确认覆盖并行 Agent 的改动；
- 将历史测试结果当成本轮结果；
- 通过跳过失败测试制造成功。

如果目标文件已有其他 Agent 未提交修改，先读 diff、识别归属、协调串行；无法确认时停止修改并上报。

## 5. 共享接口冻结点

开始实现前先冻结：
1. `ShelfGroup` DTO 新字段；
2. `shelf_group_assign_many`；
3. `shelf_group_delivery_preview` / `shelf_group_deliver`；
4. `quick_capture_focus_page` cursor；
5. Capture batch report；
6. `capture_shelf_deliveries`；
7. `note_capture_sources`；
8. `notes_append_captures`；
9. `note_categories` / `note_tags`；
10. `note_shelf_links`。

字段命名遵循现有 bridge 约定；前端类型集中维护，不得由多个 Agent 各自定义。

## 6. 文档更新责任

实现每阶段必须同步专题 README、数据模型、API 契约、生命周期/交互、备份恢复、测试矩阵和当前状态。

只在原归属文档更新当前事实，不把阶段任务日志追加到长期规范末尾。

## 7. 阶段退出标准

每阶段交付：
- 真实文件变更清单；
- 代码入口与调用链；
- 新增/变更 schema；
- API 兼容性；
- 自动化测试命令与结果；
- 未验证项；
- UI 截图/运行态证据；
- `git diff --check`；
- 对应 docs check；
- 主 Agent 独立验收结论。

阶段验收状态使用 `PASS / CONDITIONAL_PASS / FAIL / BLOCKED`；不能把 `implemented` 作为验收结论。
