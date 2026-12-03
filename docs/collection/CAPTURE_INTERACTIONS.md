# 收集界面与交互规范（Capture Interactions）

> 文档生命周期：Accepted（2026-11-29）｜实现状态：implemented（交互已落地；真实窗口/DPI 仍待验收）｜
> 验证证据：自动化 `test_executed`（组件测试 + store 测试；2026-12-03 核对：`cargo test --lib quick_capture`
> 62 passed，定向 vitest 76 passed，`tsc --noEmit` 仅剩外部 `NavIcons.test.tsx:49` TS6133）；真实 Tauri 窗口/DPI
> 证据 `runtime_verified` **未验证**，待 UI 验收补
>
> 本文是**收集箱/捕获窗口**的 UI 契约；字段与状态语义见 [CAPTURE_DATA_MODEL](CAPTURE_DATA_MODEL.md)、
> [CAPTURE_LIFECYCLE](CAPTURE_LIFECYCLE.md)。

## 1. 页面结构（收集箱）

```text
┌ 顶栏（inbox-commandbar）──────────────────────────────────────────────┐
│ 已加载 N 条 · 类型 · 还有更多        [快速记录] [刷新]                 │
├ 左栏（WorkspaceSplit 224 / 200–300）┬ 中栏（page-scroll）─────────────┤
│ 收集箱                              │ 错误提示 / 加载 / 空态 / 卡片网格   │
│ 处理状态：未处理 / 全部              │ grid: repeat(auto-fill, minmax(300px,1fr))│
│ 内容类型：全部 / 文本 / 想法 / 待办  │ 卡片：类型、状态、时间、正文、附件、行内动作│
│          / 链接 / 任务               │ 底部：加载更多（hasMore）            │
│ 口径提示                            │                                   │
└─────────────────────────────────────┴─────────────────────────────────┘
右栏（WorkbenchPageDetail，宽屏时挂载）：内容、来源、附件、状态、主操作
```

- 左栏宽度由 `WorkspaceSplit` 控制：默认 224，范围 200–300；不写死像素覆盖组件。
- 中栏卡片网格：`repeat(auto-fill, minmax(300px, 1fr))`；容器 ≤700px 时强制单列。
- 卡片高度随内容；正文最多 3 行，附件行固定 44×38 缩略图（4 张 + `+N`）。
- 右栏只在页面提供 `detailHost` 时出现；窄窗下详情使用页面级弹层/抽屉，不挤压正文。

## 2. 顶栏与左栏

| 区域 | 必须 | 禁止 |
|---|---|---|
| 顶栏 | 已加载数、当前状态、当前类型、`还有更多`、快速记录、刷新 | 把已加载数写成「共 N 条」 |
| 状态计数 | 未处理 = `inbox_count`；全部 = `total_count`；未读到显示 `—` | 假 0、拿 `items.length` 顶替 |
| 类型计数 | 当前已加载统计；选中具体类型时其他类型显示 `—` | 把搜索页数字当全库计数 |
| 左栏选中 | `aria-pressed` + 浅紫底 + 边框 | 仅靠颜色/无键盘可达 |
| 窄窗 | 左栏可折叠/上下堆叠，保留筛选入口 | 横向滚动截断 |

## 3. 卡片与详情

### 3.1 卡片

- 结构：类型标签 → 状态（仅「全部」显示）→ 时间 → 正文 → 链接/备注 → 附件 → 行内动作。
- 状态色：inbox 中性、handled success、converted info；颜色不是唯一信息，必须有文字。
- 行内动作：复制、转任务（仅 inbox 显示）、转笔记、转暂存（text/idea/link）、标记已处理
  （仅 inbox）、删除（二次确认 3 秒）。
- 所有 icon button 必须有 `aria-label`/`data-tip`；禁用时 `disabled`，不能只变灰。
- 卡片选中：`aria-pressed` + `is-selected`；定位闪烁 `gs-locate-flash` 只视觉提示，不改变状态。

### 3.2 详情

- 详情与卡片共用同一批回调，不写第二套转换逻辑。
- 图片附件在详情全部展示；点击打开大图对话框，支持左右切换、Esc 关一层；原图按需读取。
- 底部主操作与行内一致；`converted` 不显示「转任务」，也不再提供「标记已处理」；
  `handled` 只读展示，不重复标记。只有 `inbox` 可转任务/标记已处理。
- 附件说明常驻：「图片不随转换迁移」。

## 4. 空态矩阵（已实现）

| 条件 | 标题 | 说明 | 主操作 | 次操作 |
|---|---|---|---|---|
| `total_count=0` | 还没有捕获记录 | 快速捕获的内容会留在这里 | 快速记录 | 展示五类型提示 |
| `filter=inbox`、`inbox_count=0`、`total_count>0` | 没有未处理记录 | 历史记录还在「全部」里 | 快速记录 | 查看全部（切 all） |
| 当前 `kindFilter` 无结果 | 当前类型没有记录 | 切换类型或新增 | 快速记录 | 查看全部类型 |
| 搜索无结果（目标） | 没有匹配的捕获记录 | 清除关键词或换关键词 | 清除搜索 | 快速记录 |
| 加载失败 | 加载失败：真实错误 | 重试沿用当前筛选 | 重试 | — |

当前实现覆盖五种：搜索、类型、没有未处理但仍有历史、真正为空、计数未加载/失败。
空态不得在 `inbox_count=0` 但 `total_count>0` 时写「收集箱是空的」。

## 5. 搜索与筛选（已实现交互）

- 搜索框位于顶栏，占位「搜索捕获内容（正文 / 链接 / 备注）」；250ms 防抖。
- 搜索是后端过滤（`content/url/note`），不是仅过滤当前页；切换关键词复位分页。
- 类型筛选可与搜索/状态组合；组合条件由后端一次查询，不把类型过滤留在客户端。
- 搜索激活时类型计数仍按已加载条目；选中具体类型时其他类型显示 `—`，不伪造全库数字。
- 清除搜索只清关键词（保留类型）；「查看全部类型」单独复位类型；Escape 清空关键词。
- 搜索空态与类型空态分开；网络错误保留输入并可重试。输入法组合期间的行为未单独自动化，已登记未验证。

## 6. 事件刷新策略（已实现）

保留唯一事件 `quick-capture-created`，Store 提供策略动作：

```text
useCaptureStore.refreshAfterCreated(inboxVisible)
  if 完整收集箱可见（tab=inbox, collectionSub=inbox）:
      load()                    // 列表 + 计数 + lite
  else if lite 面板已打开（lite !== null）:
      loadInboxLite()           // 只刷轻量切片 + 计数
  else:
      refreshInboxCount()       // 只刷计数
```

- 主窗 `App.tsx` 与工作台 `WorkbenchShell.tsx` 各自注册同一条 Tauri 事件（每个 WebView 一份），
  可见性分别取自己的 `useUiStore`；不是两套事件名。
- 同一 WebView 内仍只有一个监听；请求代数沿用 `loadSeq`/`liteSeq`。
- 不做轮询、不用 `setTimeout` 猜测页面是否打开。

## 7. 转换反馈（已实现）

| 动作 | 成功 Toast | 后续动作 |
|---|---|---|
| 转任务 | 已转为任务（附件提示） | 「查看任务」→ 任务列表；不自动跳走 |
| 转笔记 | 已转为笔记 / 已存在对应笔记 | 「查看」→ 收集与暂存/笔记，并定位 |
| 转暂存 | 已添加到文件暂存（独立副本） | 「查看」→ 暂存架 |
| 标记已处理 | 仅 `inbox`；已处理/已转任务不显示成功 | 「查看全部」→ 切 all；不假装删除 |
| 删除 | 已删除捕获记录 | 不提供撤销（当前无回收站）；明确不可恢复 |

- 所有转换保留原记录；Toast 不能写「已移动」。
- 只有 `status=inbox` 可「标记已处理」；`handled`/`converted` 禁止，行内与详情栏
  使用同一判断（2026-12-01 第三轮规则）。转任务后记录为 `converted`，只保留
  「查看任务」，不再提供标记动作。
- 失败 Toast 必须带真实错误文本，不吞异常。
- 连点用单条 `busyId` 守卫；转换成功后清理 busy。
- **附件国际化（2026-12-01 第三轮）**：`CaptureAttachmentStrip` 接入 `useLocale()`，
  图片数量、缩略图/更多 aria 与 data-tip、预览标题与序号、上一张/下一张、
  「保存到暂存架」「正在保存」「正在读取原图」「原图不存在」、保存成功/失败 Toast、
  图片 alt 全部使用 `inbox.attachment.*`；zh-CN 与 en-US 词条一一对应。
  动态错误可保留真实详情，但前缀必须国际化；不增加第二套 i18n 机制。

## 8. 响应式与 Token

- 窗口宽度验收：720 / 960 / 1200 / 1440 / 1920 CSS px，125% DPI；960 以下为兜底抽查，
  不作为唯一通过条件（按 AGENTS §6）。
- 必须无横向溢出、内容截断、按钮挤压、详情遮挡正文、滚动区域失效、弹层越界。
- 颜色/间距/圆角只用语义 Token（`--color-*`、`--space-*`、`--radius-*`、`--font-size-*`）；
  禁止写裸 `z-index`、原生 `<select>`、页面级 `.btn` 覆写。
- 浮层使用 `Popover`/`PointerMenu`/`overlayStack`；一次按键关一层。
- 图标按钮 `data-tip` + `aria-label`；动效尊重 `reduced-motion`。

## 9. 当前实现对照

| 项 | 已实现 |
|---|---|
| 搜索 | 顶栏搜索 + 后端过滤（content/url/note，250ms 防抖） |
| 类型筛选 | 后端 kind 过滤；计数仍按已加载，选中类型时其他显示 `—` |
| 空态 | 5 种（搜索/类型/无未处理/真空/计数未知） |
| 事件刷新 | 主窗与工作台按可见性分级：列表 / Lite / 仅计数 |
| 转任务反馈 | Toast +「查看任务」 |
| 转笔记反馈 | Toast +「查看」，区分重复转换 |
| 转暂存反馈 | Toast +「查看」 |
| 标记已处理反馈 | Toast +「查看全部」 |
| 批量操作 | 批量多选、批量转任务（区分新建/已存在）、批量投递（逐条结果 + 失败子集重试）已实现；运行态未验证 |

> 更正（2026-12-03）：本表早前标注「批量操作本轮不实施（future）」；第二轮已落地批量选择、
> 批量转任务报告 `created`/`existing` 计数与批量投递对话框，口径见 §11。

## 10. 快速记录提交反馈与可见性（2026-12-01）

### 10.1 契约

1. 成功文案只在 `quick_capture_submit` 返回后出现：
   - `task`/`todo`：「已保存 · 任务已创建」；
   - `idea`/`text`/`link`：「已保存 · 已加入收集箱」。
2. 提交成功后窗口约 500ms 自动收起；收起失败必须显示可操作错误，不允许静默。
3. 提交失败：保留输入、保留草稿、保留同一 `client_id`，显示真实原因并允许重试。
4. 自动收起前用户继续输入：视为下一条内容，下一次保存不得静默无响应。

### 10.2 可见性

- `task`/`todo` 的记录状态是 `converted`，**按设计不出现在收集箱「未处理」**；
  用户若在收集箱找不到，界面必须能引导到任务页，而不是让用户以为「没有保存」。
- 主窗收到 `quick-capture-created` 且带 `task_id` 时：
  - 刷新任务列表（已有行为）；
  - 显示一条成功 Toast「已创建任务「…」」，并提供「查看」动作；
  - 「查看」= 切到任务页 + 复位筛选到「全部/待办」+ 定位并高亮该任务（复用
    `pendingLocate` 一次性意图，不新建定位机制）。
- 事件载荷不含正文；Toast 标题来自 `fetch_task` 的真实任务，不拼前端缓存。
- 该 Toast 只作提示，不自动切页：用户可能正在其他页面操作。

### 10.3 幂等与重试

- 同一 `client_id` 重复提交返回 `duplicate`，界面提示「重复提交已忽略」，不建第二个任务；
- 重试复用 `client_id`，成功后重置；
- 事务内清草稿；失败或 duplicate 都不得删除用户后来改写的新草稿。

## 11. 专注模式与批量处理（2026-12-03 核对）

### 11.1 专注会话快照（后端口径）

- 会话开始时高水位取 `MAX(quick_capture_items.ingest_seq)`（迁移 v123：`ingest_seq` 不可复用、
  `capture_ingest_counter` 只增不减、AFTER INSERT 触发器在同一事务内分配序号、唯一索引）；
  total 计数与分页两处过滤均为 `ingest_seq <= 上限`。逐页游标仍用 `(created_at, id)`。
- `session_token` 格式 `v2:{upper}`；`parse_focus_session_token` 只接受 v2 前缀，v1 token 视为
  无效并要求重新开始会话。
- `submit` 在同一事务内读回 `ingest_seq` 并断言非空，缺失返回可操作错误。

### 11.2 专注页状态机与焦点

- 进度状态只有一份状态源：`currentIndex / viewedIds / processedIds / skippedIds`；序号由位置与
  集合推导，不再用多个累计计数器相加。
- 动作统一走单一入口：`goNext`（跳过/下一条）、`goPrev`、`recordSuccess`、`runAction`；退出走
  `exitFocus`。Esc 与退出按钮调用同一 `exitFocus` 流程，不另设退出路径。
- 退出后焦点归还：父组件持有启动按钮 `focusStartRef`；`exitFocus` 在卸载后 `setTimeout(0)` 归还
  焦点，`button && button.isConnected` 守卫——ref 空或元素已卸载时不抢焦点。

### 11.3 模式互斥

- 进入专注模式自动退出批量模式并清空旧批量选择（含 anchor / 单选）；专注期间批量工具条不渲染；
  退出专注后恢复正常列表交互与选择能力。

### 11.4 批量投递与批量转任务

- 后端 `batch_deliver_to_shelf(db, ids, group_id)` 逐条复用 `deliver_to_shelf`：新建落架
  `delivered`、已投递过 `duplicate`、单条失败 `failed` + reason；空列表 / 超 100 条 / 空分区
  明确报错。每条回填 `capture_id / status / target_id / reason / shelf_item_id`。
- 命令入口 `quick_capture_batch_deliver`。
- 前端 `CaptureDeliveryDialog` 合并多次投递报告，结果按新建 / 已存在 / 失败分区展示；「重试」
  只重发失败子集，已成功项不重跑。
- 批量投递为**逐条独立结果**，**没有整批原子回滚**；不得写成整批回滚语义。附件仍留在原收集
  条目，不随投递迁移。
- `batch_convert_to_task` 报告在既有 `succeeded / failed` 之外新增 `created`（本次新建任务）/
  `existing`（命中已有任务，不计失败）两个计数，前端分区展示。

### 11.5 证据口径

- 自动化：`cargo test --lib quick_capture` 62 passed；前端 `useCaptureStore / CaptureFocusPane /
  CaptureDeliveryDialog / CaptureInboxPanel` 定向 vitest 76 passed；`tsc --noEmit` 仅剩外部
  `NavIcons.test.tsx:49` TS6133（不修）。
- 本轮**未做**真实 Tauri 窗口 UI 验收；运行态（真实窗口、真实文件系统 / 附件生命周期）一律记
  「未验证」。其他验收计数见 2026-12-03 验收报告 §5。

