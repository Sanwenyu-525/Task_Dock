# 全局侧栏六页定向优化 · 2026-12-08

基准：本地 `main@66c44f2` 共享工作树。用户截图用于识别资源管理、Agent、微件、行动、工作流、历史六个路由，不是六页的批准设计图。保留全局侧栏、路由按需加载、现有语义 Token、资源管理「概览」选中态及用户图标配色。没有修改 Rust、IPC、业务数据或其他会话的磁盘分析和场景样式。

| 页面 | 修复与验收切入点 | 文件 |
| --- | --- | --- |
| 资源管理 | 五个分类增加语义图标；纵向导航上下键环绕并聚焦目标，保留既有键盘操作。 | `ResourceManagementPanel.tsx`、`ResourceManagementPanel.Tabs.tsx`、`ResourceManagementPanel.test.tsx` |
| Agent | 唤醒按钮用共享提示，键盘也能看见；客户端不可唤醒时显示实际原因且不调用 IPC。 | `AgentPanel.tsx` |
| 微件 | 三个区域统一键盘切换、焦点和面板名称；微件库长说明可完整阅读。 | `WidgetsPanel.tsx`、`WidgetsPanel.test.tsx`、`widgets-library.css` |
| 行动 | 数据类型筛选暴露真实按下态，并加断言。 | `ActionCenterPanel.tsx`、`ActionCenterPanel.test.tsx` |
| 工作流 | 初次读取失败不会落入空列表，不重复显示加载；数量未知显示横线，长名称可查看。 | `WorkflowsPanel.tsx`、`WorkflowsPanel.load-state.test.tsx` |
| 历史 | 首次读取失败可原地重试；迟到的旧列表不覆盖新结果；刷新失败保留数据，筛选有明确选中态。 | `HistoryPanel.tsx`、`HistoryPanel.test.tsx` |

验证范围：精确路径 `git diff --check`（跟踪文件）退出 0，存在 LF/CRLF 提示。`npm run styles:guard -- --files <本轮改动路径>` 退出 0，实际检查 1 个 CSS 文件。TypeScript `transpileModule` 检查 12 个 TSX、0 条语法诊断，不等于 typecheck。新写的回归测试、Windows 当前运行截图与明暗/窄窗矩阵未执行：预检检测到既有 Cargo/rustc，只有约 1.27 GiB 可用内存，且未发现可复用的当前隔离 Dev 监听口。未启动新构建，未暂存或提交，未用历史图或模拟图代替。
