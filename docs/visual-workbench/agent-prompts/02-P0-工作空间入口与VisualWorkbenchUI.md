# Agent 执行任务 02 · P0 工作空间入口与 Visual Workbench UI

你负责前端工作空间集成与可视化工作台 UI。复用现有 VisualViewer、GraphEditor、PrototypeEditor、标注与 `src/lib/collab.ts`，不重写后端。

## 一、前置

阅读根 `AGENTS.md`、文档包 README、01/02/03/04/08、ADR-0013/0027。开始前检查 Git 状态与目标文件 Diff；保护未提交修改。本任务只改前端。

## 二、文件边界

允许：
- `src/workspace/workspaceProfiles.ts`
- `src/workbench/ProjectWorkspacePanel.tsx`
- `src/workbench/workspaceModuleIcons.ts`
- 实际导航组件（先调查）
- `src/components/collab/CollabPanel.tsx`
- `src/components/visual-workbench/**`
- `src/lib/collab.ts`
- 对应前端测试/CSS

禁止修改 Rust、数据库迁移、MCP 注册。

## 三、公共模块注册

1. WorkspaceModuleId 增加 `visuals`；
2. 五种 Profile 的模块列表均登记；
3. 五种 Profile 的导航分组均有合理位置；
4. 兼容 moduleOrder / hiddenModules；
5. ProjectWorkspacePanel 的 BUILTIN_MODULES 纳入 visuals；
6. workspaceModuleIcons 使用正确图标；
7. Global / Immersive 导航均可访问；
8. 未知 Profile 和布局迁移测试不回归。

公共 visuals 不得注册到某一个 Profile 专属 CreativeModuleHost 桶。

## 四、VisualWorkbenchPanel

内部包含我的画布、模板库、样式库、提示词配方和当前编辑器。桌面布局：顶部标题/类型/保存状态/版本/撤销重做/导出；左侧文档/图层/模板；中间主画布；右侧对象属性/样式；底部校验/版本/Agent 来源。

要求主画布最大；左右栏可折叠；缩放/平移/框选反馈明确；窄窗口优先折叠属性栏；深浅主题遵循项目规范；复用已有 UI 组件；不新造通用 Button/Card。

## 五、项目上下文

只接收 workspaceProjectId，不增加项目选择器。使用 Agent A 提供的 workspace scope API；不能把 workspaceProjectId 直接传给旧 `collabVisualList(projectId)`。请求绑定项目 generation；A→B 切换清空选中文档、草稿、关联和资源选择；迟到响应不得覆盖 B；归档只读；遵循现有离开守卫。

## 六、协作中心跳转

CollabPanel 继续保留需求、Bug、方案、审批和任务拆解。先让 Issue/Plan Detail 显示画布入口；一次性导航请求打开 visuals 并定位 documentId；验证 root 和目标文档一致。新工作台达到功能等价前不得删除旧 visuals 视图；完成后改为兼容跳转，避免双编辑器。

## 七、回归与验收

保留图表编辑、原型多页和交互预览、原型 Patch、Bug 标注、资产导入/读取、版本列表/diff/restore、JSON/SVG 导出、错误反馈和 Agent 来源标识。

测试五 Profile、Global/Immersive、隐藏/排序、空态、项目切换、归档、创建/编辑/保存/恢复/导出、Issue/Plan 导航、320/600/1024/桌面、深浅主题。交付真实命令、退出码和 UI 证据；组件测试不等于真实 UI 验收。
