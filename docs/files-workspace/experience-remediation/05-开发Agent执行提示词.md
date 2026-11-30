# 05 开发 Agent 执行提示词

> 执行授权：本文是文件工作区整改的领域任务提示词，不构成永久开发授权。实际执行必须绑定当前用户授权与当前任务分配单；审查与验收默认只读；已在历史轮次完成的任务不得自行重跑。

- 日期：2026-11-30
- 用途：把本轮整改的约束固化为可直接分派的提示词，避免"重新调查一遍再交报告"
- 适用：文件工作区整改第二轮及后续同域修复

---

## 1. 总任务提示词（可直接粘贴）

```text
你负责 Task Dock 文件工作区整改。架构负责人已核对源码并确认缺陷，不要重复调查、
不要输出泛泛的审查报告，直接按下列六项实施并给出可复现证据。

开工前：
1) 执行 git status --short，记录暂存区与未提交/未跟踪文件；
2) 确认本次写入范围，其他 Agent 的小说工作空间、工作台导航、响应式布局等改动不得触碰；
3) 严禁 git reset / git clean / checkout -- <path> / restore <path> / add . / add -A；
4) 为共享文件（useFilesWorkspaceStore.ts）指定唯一 Owner，串行写入。

六项修复（详见 docs/files-workspace/experience-remediation/01、02、03）：
A. TransferPanel：tp-foot 移入工作篮页签分支；剪贴板页签只使用 clipSelected；
   增加「打开完整剪贴板」真实导航（openFullApp("clipboard")）；不新增剪贴板删除；
   保留加入工作篮反馈与 TransferConfirmDialog；补边界测试。
B. WorkbenchContextPane：待处理事项独立调用 actionsFeed（category=intervention,
   include_acked=false），局部状态区分加载/错误/空态/数据；当前任务五态
   （未设置/加载/失效/正常/错误，NOT_FOUND 才算失效）；snapshot=null 不显示 0；
   snapshotError 保留已有快照并可重试；保留 detailSlot 优先与工作篮互斥逻辑。
C. 常用目录：接入 pickFolder；新增 updateWorkspaceFolder Store action，复用
   file_workspace_folder_update；支持编辑名称与角色；移除 window.confirm，改用
   ConfirmDialog 并说明不删除磁盘目录；修复删除失败文案；补加载/取消/失败/更新/删除测试；
   不得新增 Rust 命令、数据库表或重复 Bridge。
D. 检查器 CSS：修复 .fw-preview-pane .fw-preview-search 被 panel variant 覆盖；
   宿主复合选择器优先；保留 280–720 硬边界、拖拽/持久化/ARIA/真实宽度一致；
   不大范围使用 !important；同步修正 Store 的 280–520 过期注释。
E. 快速预览：专用样式作用域改为 .ui-dialog.fw-preview-panel；保留遮罩全屏、面板尺寸、
   焦点陷阱、Escape、弹层栈、媒体生命周期；更新测试，不再强制旧选择器。
F. 新建文件夹：现有实现已存在，不重开发；只补入口唯一性、创建成功刷新、失败有反馈的
   真实用户操作测试与视觉检查。

验证与交付：
- 实际执行目标 Vitest、npm run typecheck、npm run styles:guard、npm run arch:guard、
  npm run docs:check；必要时再做完整回归；
- Windows WebView2 原生验收覆盖：两个页签、完整剪贴板导航、上下文加载/失败、
  常用目录选择/编辑/移除、检查器 280/360/520/720、快速预览、明暗主题、窄窗口；
- 没有实际执行的项目明确写「未验证」，不得以历史结果代替；
- 交付：修改文件清单、每个缺陷的根因与修复、Store/Bridge 变化、测试命令与真实结果、
  原生截图、文档索引与 Feature Registry 统计、剩余风险、Git 变更范围。
```

---

## 2. 硬约束（任何子 Agent 都必须遵守）

| 约束 | 说明 |
|---|---|
| 不改无关文件 | 不为统一格式批量改写、不顺手重构、不升级依赖 |
| 不动他人工作树 | 不 reset/clean/checkout/restore；不覆盖其他 Agent 的改动 |
| 不新增冗余接口 | 不新增 Rust 命令、数据库表、Bridge 包装、Store |
| 不用假数据兜底 | 无快照不显示 0；未加载不显示"暂无"；失败不显示成功 |
| 不用 `!important` 掩盖优先级 | 用宿主复合选择器；保留硬边界 |
| 不绕过确认流程 | 移除登记走 ConfirmDialog；发送走 TransferConfirmDialog |
| 不伪造验证 | 未执行写未执行；环境阻塞写 ENVIRONMENT BLOCKED |
| 不扩范围 | 本任务只做 A–F 与文档同步；其他缺陷另立任务 |

---

## 3. 单文件任务提示词模板

```text
只修改 {文件}，范围为 {缺陷编号}。
已知根因：{一句话，引用 01 文档对应条目}。
必须保持：{边界/接口/行为列表}。
必须新增测试：{用例列表，落在 {测试文件}}。
完成后：
1) npx vitest run {测试文件}；
2) npm run typecheck；
3) git diff -- {文件} 自查是否带入无关改动；
4) 输出：改动点、测试输出、未覆盖项。
不要读取或改写其他文件。
```

### 3.1 共享文件（useFilesWorkspaceStore.ts）

```text
该文件由 C（常用目录）与 D（检查器注释）共用。
Owner 先完成 C 的 updateWorkspaceFolder action/import，再让 D 只改两处注释；
两者不得并行写；写入前先 git diff 该文件，确认没有他人未提交改动被覆盖。
```

---

## 4. 完成定义（DoD）

一个缺陷只有同时满足以下条件才算完成：

1. 代码按 02 的规范实现；
2. 至少一个能失败的自动化用例覆盖该缺陷（修复前红、修复后绿）；
3. 目标测试、typecheck、styles:guard 实际通过；
4. 需要原生的场景已执行并留截图，或明确写「未验证」；
5. 文档同步（本目录 → testing → acceptance → features）；
6. 交付说明包含根因、修复、证据、风险与 Git 范围。

---

## 5. 常见错误（本轮已出现过，禁止重犯）

| 错误 | 正确做法 |
|---|---|
| 把功能写在页签三元之外，靠条件 class 隐藏 | 放进对应页签分支，结构上互斥 |
| 用 `?? 0` 兜底计数 | 无数据用 `null` → 渲染「—」并说明 |
| 用 `!currentTask` 表示四种状态 | 显式状态机，`NOT_FOUND` 单独判定 |
| 用 `window.confirm` 做危险确认 | 统一 `ConfirmDialog`，正文写清后果 |
| 失败复用「加载失败」文案 | 按操作命名：登记失败/更新失败/移除失败 |
| 用 `!important` 压优先级 | 提高宿主选择器特异性，保留边界 |
| 把尺寸写在遮罩 className 的后代上 | 用 `panelClassName` 对应的 `.ui-dialog.<panel>` |
| 测试强制旧选择器 | 断言真实面板选择器，允许迁移 |
| 只交代码不交验证 | 代码 + 命令输出 + 截图 + 未覆盖清单 |
