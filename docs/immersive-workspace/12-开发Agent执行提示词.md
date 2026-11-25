# 12 · 开发 Agent 执行提示词（P0 任务书：已过期）

> **状态：EXPIRED / 仅历史追溯。**
> 本文原为 2026-11-24 P0 实施任务书，P0/P1 已在当前源码落地。2026-11-25 起不得再将本文作为实施依据。
> 现行任务提示词见 [docs/comic-workspace/09-开发路线与Agent执行提示词](../comic-workspace/09-开发路线与Agent执行提示词.md)；
> 当前实现事实见 [02-当前实现审计](02-当前实现审计.md)；目标架构见 [04-目标架构设计](04-目标架构设计.md)。

## 过期归档说明

以下全文保留用于追溯 ADR-0013 的实施过程，包括当时的文件范围、P0 约束和验收思路。历史中的“当前尚未实现”不能代表现在；禁止按本文重新实施或覆盖已落地代码。

---

# TaskDock 沉浸式工作空间模式：P0 专家开发任务书（历史）

你负责 TaskDock 桌面端沉浸式工作空间模式 P0 实施。你需要同时承担架构、React/TypeScript、Tauri/Rust、测试和代码审查职责。

**只实施 P0，不顺手开发 P1/P2，不重构无关模块。**

## 一、必须先阅读

先阅读本目录全部文档，尤其：
- `00-总览与索引.md`
- `01-产品需求规格说明书.md`
- `02-当前实现审计.md`
- `03-交互与状态机规范.md`
- `04-目标架构设计.md`
- `05-状态持久化与兼容迁移.md`
- `06-五类工作空间导航规范.md`
- `07-视觉与响应式规范.md`
- `08-分阶段实施计划.md`
- `09-测试与验收规范.md`
- `10-风险性能与回滚方案.md`
- `../adr/0013-immersive-workspace-p0.md`

同时重新读取真实源码：
- `src/workbench/WorkbenchShell.tsx`
- `src/workbench/ProjectWorkspacePanel.tsx`
- `src/workbench/workbench.css`
- `src/workbench/ProjectWorkspacePanel.css`
- `src/lib/workbenchLayout.ts`
- `src/workspace/workspaceProfiles.ts`
- `src/components/ui/SectionNavigation.tsx`
- `src/components/ui/section-navigation.css`
- `src/components/ui/sectionNavKeyboard.ts`
- `src-tauri/src/commands/settings.rs`
- 对应测试文件。

不得只依赖本文或上一轮审计。

## 二、开发前工程调查

开始修改前执行并记录：

```bash
git status --short
git diff --stat
git diff -- <本任务准备修改的文件>
```

当前仓库已有大量未提交修改。必须：
- 不得 reset。
- 不得 stash。
- 不得 checkout 覆盖。
- 不得删除其他 Agent 文件。
- 不得把已有改动归因于本任务。
- 目标文件有冲突性未提交修改时先报告并制定合并策略。

确认函数和接口仍一致；若源码变化，以真实源码为准并更新实施计划。

## 三、P0 交付目标

完成：
1. 全局/沉浸模式偏好。
2. Shell 有效沉浸态计算。
3. 全局左侧导航由专属导航替代。
4. 五种 Profile 专属纵向导航。
5. 小说一级分组/二级模块导航。
6. 顶栏全局功能召回。
7. 模式与导航状态持久化。
8. 项目切换、正文 flush、模块保存守卫无回归。
9. 单元/组件/Rust/桌面端验收。

## 四、具体实施要求

### A. workbenchLayout

文件：`src/lib/workbenchLayout.ts`

- 增加 `WorkbenchPresentation = "global" | "immersive"`。
- `WorkbenchLayout` 增加 `workspacePresentation`。
- 版本从 1 升为 2。
- 默认 global。
- normalize 保留 v1 所有合法字段，缺字段默认 global。
- 非法新字段回退 global。
- 新增 `setWorkbenchPresentation()`。
- 必须使用 `persistWorkbenchLayout()` 串行写入链。
- 不直接从 UI 调用 `useSettingsStore.update({workbench_layout: ...})`。

测试 `src/lib/workbenchLayout.test.ts`：
- v1→v2 保留字段。
- v1 默认 global。
- v2 immersive/global 有效。
- 非法类型/枚举回退。
- 更新模式不覆盖 route/project/width/detail。
- 连续写入不丢字段。

### B. Rust 设置校验

文件：`src-tauri/src/commands/settings.rs`

- `workspacePresentation` 缺失时允许。
- 存在时只接受 global/immersive。
- 错误消息包含字段路径。
- 不新增设置键。
- 不新增数据库 migration。

先定位实际 Rust 测试模块，补充枚举通过/拒绝用例。

### C. SectionNavigation vertical

文件：
- `src/components/ui/SectionNavigation.tsx`
- `src/components/ui/section-navigation.css`
- `src/components/ui/SectionNavigation.test.tsx`
- 必要时 `sectionNavKeyboard.ts`

新增 `orientation?: "horizontal" | "vertical"`，默认 horizontal。

vertical：
- 纵向布局。
- ArrowUp/ArrowDown 移焦点。
- Home/End 移到首末项。
- Enter/Space 原生激活。
- ArrowLeft/ArrowRight 不移动纵向列表。
- 不自动激活，不改变 aria-current 语义。
- 当前项自动滚入可见区域。

必须保证所有现有 horizontal 调用方行为不变。

### D. ProjectWorkspacePanel

文件：
- `src/workbench/ProjectWorkspacePanel.tsx`
- `src/workbench/ProjectWorkspacePanel.css`
- 可新增 `WorkspaceNavigation.tsx`
- 可新增 UI 层 `workspaceModuleIcons.tsx`
- `ProjectWorkspacePanel.nav.test.tsx`

新增 `immersiveMode` prop。

Global：
- 维持当前横向导航。

Immersive：
- 显示左侧纵向专属导航。
- 隐藏原 `ws-tabs` 横向导航和小说横向子导航。
- 使用现有 modules/navGroups/activeModule。
- 小说保留分组。
- 布局按钮仍打开同一个 ProjectLayoutEditor。
- 中央业务模块不重写。

**关键安全要求：**
- 所有模块切换必须调用 `switchModule`。
- 分组切换必须调用 `switchGroup`。
- 禁止 WorkspaceNavigation 直接 setLocalModule。
- 禁止 WorkspaceNavigation 直接 context.saveModule。
- 离开 manuscript 必须 flush。
- flush 失败保留原模块和草稿。

### E. WorkbenchShell

文件：`src/workbench/WorkbenchShell.tsx`

计算：

```ts
const effectiveImmersive =
  storedLayout.workspacePresentation === "immersive" &&
  route === "workspace" &&
  selected !== null;
```

- 根节点增加 `data-workspace-immersive`。
- 将 `immersiveMode` 传给 workspace RouteSlot。
- 顶栏增加进入/退出按钮。
- 顶栏增加全局功能召回菜单。
- GlobalFeatureLauncher 复用 `navigationRegistry`、`navigation_layout`、`openEntry` / `goRoute`。
- 点击全局功能后 route 离开 workspace，effectiveImmersive 自动 false。
- 临时访问全局功能不得清除 workspacePresentation。
- 显式退出才写 global。
- 设置写入失败不显示假成功。
- 项目选择继续使用 `selectProject`。

不得在 Shell 维护 activeModule、复制 Profile 模块数组、直接写项目选择、绕过 TabLeaveGuard 或新建第二套路由表。

### F. workbench.css

- 沉浸态隐藏 `.wb-nav` 和 `.wb-resizer-nav`。
- Grid nav/res 列归零，不能留空白。
- topbar/workarea/statusbar 正常。
- 右侧上下文栏和工作篮仍能显示。
- 检查窄窗、compact、最大化和拖拽规则。
- 只用语义 Token。

## 五、测试与验证

先跑定向测试，再跑完整测试：

```bash
npm test -- src/lib/workbenchLayout.test.ts   src/workbench/WorkbenchShell.test.tsx   src/workbench/ProjectWorkspacePanel.nav.test.tsx   src/components/ui/SectionNavigation.test.tsx

npm run typecheck
npm run arch:guard
npm run arch:boundary
npm run arch:dupes
npm test
```

Rust 定向测试先定位实际模块再执行，不能臆造测试命令。

真实 Tauri 窗口至少验收：
- 五种 Profile。
- 无项目。
- 归档项目。
- 小说正文切换。
- 项目切换。
- 全局功能召回。
- 显式退出。
- Light/Dark。
- frosted/dream-gradient。
- 100/125/150% DPI。
- 1280×820、960×640、最小窗口、最大化/还原。
- 右栏和工作篮开关。

失败必须分析根因并修复，不得跳过或删除断言。

## 六、范围红线

本轮不做：
- 工作空间专属搜索。
- 专属快速创建扩展。
- AI 命令面板。
- 右侧上下文栏重构。
- 新数据库表。
- 新 IPC 命令。
- 新 Agent 能力。
- 业务页面重写。
- 全局导航注册中心重构。
- 用户自定义侧栏宽度。

发现价值时写入后续建议，不混入 P0。

## 七、交付报告格式

1. 需求理解。
2. 实施前源码和 Git 调查。
3. 架构决策与取舍。
4. 修改文件清单及每个文件改动。
5. 模式状态流和导航数据流。
6. 设置 v1→v2 兼容说明。
7. 测试命令、退出码和关键输出。
8. 真实桌面验收截图/记录。
9. 已实现、已测试、已验证、未验证四类清单。
10. 剩余风险。
11. 回滚方式。
12. 最终结论：PASS / CONDITIONAL PASS / FAIL / BLOCKED。

不得把子 Agent 自测当作最终验收。主 Agent 必须独立复核关键调用链和测试证据。
