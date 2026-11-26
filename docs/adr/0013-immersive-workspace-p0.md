# ADR-0013：统一工作台增加沉浸式专业工作空间模式

- 状态：**Accepted（P0 已实施；P1 已实施：Profile 专属快速创建、右栏模块信息、最近访问、快捷键切换；工作空间范围搜索基础版已实施；P2-2 漫剧对象级跨模块导航已实施并完成真实 WebView2 五路径验证；P2-3 五 Profile 双模式五尺寸矩阵已执行（Dev 页面视口）；P2-4 Release 未进入）**
- 日期：2026-11-25
- 决策范围：桌面端 `WorkbenchShell` / `ProjectWorkspacePanel`
- 相关文档：`docs/immersive-workspace/`

## 1. 背景

TaskDock 统一工作台同时承载全局效率管理和五类专业项目工作。当前全局导航始终存在，项目专业模块通过内容区横向导航进入。两种导航同时展示，容易造成视觉干扰和上下文割裂。

现有架构已分离全局导航注册中心、工作台外壳布局、项目 Profile/模块布局和项目业务内容。因此无需重做业务页面，可以在外壳层提供第二种导航呈现。

## 2. 决策

采用双模式：
1. Global：现有全局导航保持不变。
2. Immersive：在已选择项目且 route 为 workspace 时，隐藏全局左侧导航，由当前 Profile 的纵向专属导航替代。

模式偏好存储在现有 `workbench_layout`，建议字段：

```ts
workspacePresentation: "global" | "immersive"
```

`workbench_layout` v1 升为 v2，旧版本缺字段默认 global。

有效沉浸态只由以下条件派生：

```ts
workspacePresentation === "immersive" &&
route === "workspace" &&
selectedProject !== null
```

专属导航复用 `resolveWorkspaceProfile`、`resolveModuleOrder`、`resolveNavGroups`、`switchModule`、`switchGroup` 和 `ProjectLayoutEditor`。

全局召回复用 `navigationRegistry`、`navigation_layout`、`openEntry` 和 `goRoute`。

## 3. 备选方案

### A. 五种工作空间分别创建独立窗口

拒绝：形成五套外壳；项目切换、窗口关闭和设置同步复杂；业务页面/状态重复；第六种 Profile 成本高。

### B. 只在 ProjectWorkspacePanel 内加按钮，保留全局导航

拒绝：无法真正替代全局导航，仍同时展示两套导航，没有解决核心问题。

### C. 把所有专业模块加入 navigationRegistry

拒绝：全局功能注册中心被项目类型污染；全局排序/显隐会混入项目模块；用户级与项目级边界被破坏。

### D. Shell 复制 activeModule 和 WorkspaceProfile

拒绝：形成两个 activeModule 事实源，增加同步事务，容易绕过正文 flush 和模块保存。

### E. Shell 控制全局导航显隐，Panel 控制专属导航呈现

选择：Shell 只控制外壳模式；Panel 保留模块状态和业务切换事务；通过 `immersiveMode` 呈现属性协作，不复制业务状态。

## 4. 影响

正面：
- 项目工作环境更专注。
- 五种工作空间自动获得专属导航。
- 全局导航和项目模块导航职责更清晰。
- 不改变专业业务数据，不增加数据库表。

负面：
- SectionNavigation 需要支持 vertical。
- WorkbenchShell 根 Grid 需要模式化布局。
- ProjectWorkspacePanel 需要条件呈现两种导航。
- 全局功能需要顶栏召回入口。
- 需要更多响应式和桌面窗口测试。

## 5. 数据与迁移

- `workbench_layout` 从 v1 升 v2。
- 新增 `workspacePresentation`，默认 global。
- Rust 设置校验新增枚举校验。
- 不新增 SQLite migration。
- 不改 `workspace_instances.layout_json`。
- 不改 `navigation_layout`。

## 6. 安全与可靠性

- 模式不提供新的数据权限。
- 项目切换继续经过 `selectProject`。
- 模块切换继续经过 `switchModule`。
- 正文 flush 失败不得切换。
- 全局功能召回走现有 route 入口。
- 未接入能力不得被渲染为可操作按钮。

## 7. 验收

以 `docs/immersive-workspace/09-测试与验收规范.md` 为准。

至少要求五种 Profile 导航正确、v1→v2 兼容、全局导航无空白列、正文和项目切换守卫无回归、全局功能可召回，并完成真实桌面主题/DPI/窄窗验收。

## 8. 后续变更

P1 首轮的实施范围、边界与未实施项（工作空间范围搜索需后端作用域参数）记录在
`docs/immersive-workspace/08-分阶段实施计划.md` §5.1，不在本 ADR 重复维护。

P2-2 对象级跨模块导航（2026-11-26）在本 ADR 的“单一业务宿主”前提下扩展共享协议：
`CreativeModuleProps` 增加可选的 `navigationRequest` / `onNavigationConsumed` /
`navigateTo`，目标为受控联合类型；请求只由 `ProjectWorkspacePanel` 内存持有，目标模块
加载后按真实 ID 选中并消费，项目切换清空、20 秒过期，不落布局、数据库或全局 store。
不新增 `ComicNavigationContext`，不在模块内复制 `activeModule`。范围限漫剧五模块，
概览与任务关联仍为模块级入口。

如果未来希望“每个项目独立记忆沉浸模式”，应新建 ADR 评估作用域变化，不能直接把当前用户级字段复制到项目 layout_json。

如果未来希望进入沉浸后隐藏顶栏，也应单独评估，因为当前顶栏承担项目切换、全局召回和原生窗口控制。
