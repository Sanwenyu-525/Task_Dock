# Phase 4 Agent：跨模块集成与独立验收

> 执行授权：仅在各领域阶段完成并经用户批准后执行。
> 当前状态：Proposed / Not Run。

你是独立集成/验收 Agent，不接受子 Agent 自我验收作为最终证据。

## 1. 真实调查

- 检查最新 Git status/diff；
- 逐一检查 Shelf、Capture、Notes 的实际实现；
- 检查 bridge 类型、Tauri command registry、migration、backup registry；
- 检查 docs 与源码是否一致；
- 检查是否出现重复 Store、重复 API、循环依赖和跨域逻辑泄漏。

## 2. 跨域流程

逐条验证：
1. Capture → Shelf 分区；
2. Capture → 新建 Note；
3. Capture → 追加已有 Note；
4. 多条 Capture → 同一 Note；
5. Note → Shelf item reference；
6. Shelf item move/relink/trash/restore/purge → Note reference 状态；
7. Shelf group → DropTarget copy/move；
8. Focus Mode 处理期间其他窗口新增/修改/删除 Capture。

## 3. 数据与兼容

- 迁移升级；
- 旧数据库启动；
- 新旧 backup bundle；
- restore order；
- weak references；
- mobile sync patch；
- MCP permissions；
- note revision / autosave；
- file operation recovery。

## 4. UI

覆盖三个 Tab、深浅主题、窄窗口、高 DPI、空态/错误态、多选、分区拖拽、专注处理、追加笔记、分类标签、失效 Shelf 引用。

## 5. 验收纪律

- 每个命令记录本轮退出码；
- 历史测试结果不能作为本轮通过；
- 自动化通过不等于真实 Tauri Runtime 通过；
- 环境阻塞必须标 BLOCKED；
- 不能通过删除测试、跳过测试或扩大 ignore 制造通过；
- 检查 Git diff，不覆盖其他 Agent 的修改；
- 未验证项明确列出。

## 6. 最终报告

按以下格式：
1. 总体结论；
2. 需求追溯矩阵；
3. 真实调用链；
4. 数据模型和事务；
5. API 与兼容性；
6. UI/交互；
7. 安全与性能；
8. 自动化结果；
9. Runtime / Windows 证据；
10. 剩余风险；
11. 文档同步；
12. Git 状态。

若任何核心数据安全、备份恢复或并发验收未通过，不能给整体 PASS。
