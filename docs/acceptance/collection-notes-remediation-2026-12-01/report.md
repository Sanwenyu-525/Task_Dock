# 第三轮专项整改报告（2026-12-01）

> 文档生命周期：Accepted（2026-12-01）｜实现状态：已完成（自动化）；运行态 UI 部分 BLOCKED
> 计划：[plan.md](plan.md)；第二阶段历史：[report.md](../collection-notes-remediation-2026-11-30/report.md)。
> 本报告只登记本轮实际执行结果；未执行/失败/环境阻塞逐项标注，不引用历史数字冒充。

## 1. 结论先行

| 项 | 结果 |
|---|---|
| P1 全局定位 Token 竞争 | 已修复；真实 Store 并发用例通过 |
| P2 converted 无效标记 | 已修复；行内/详情统一禁用，旧「补标记」成功测试删除 |
| P2 越页 locateItem 计数 | 已修复；三操作、失败、重复与双份 ID 用例通过 |
| P2 附件组件国际化 | 已修复；zh/en 词条镜像，en-US 3 例通过 |
| P2 主窗口事件测试 | 已补齐 6 例；`App.tsx` 生产实现未改 |
| 定向自动化 | 8 files / **212 tests passed** |
| `pnpm typecheck` | exit 0 |
| `pnpm build` | exit 0（1m 29s；tsc + Vite） |
| `pnpm docs:check` | 本轮文件 0 断链；全局 21 个 error 均来自其他 Agent 的 component-library 文档 |
| Rust `cargo check` | **BLOCKED（外部）**：其他 Agent 未提交的 `component_library/mod.rs` 未闭合分隔符 |
| 运行态 UI | **BLOCKED（环境）**：Windows 会话锁屏，GCU 输入被拒；无本轮截图 |
| Git | 未提交；共享工作树存在大量其他 Agent 改动 |

**最终判定：自动化与前端工程检查 PASS；运行态 UI 与 Rust 全量编译未取得通过证据，
不得声明整体运行态 PASS。**

## 2. 本轮缺陷与根因

### 2.1 P1：全局定位 Token 竞争

**根因**：`useGlobalSearchStore.requestLocate()` 以 `pendingLocate?.token + 1` 生成 Token。
目标页 `consumeLocate()` 会清空 `pendingLocate`，下一次定位又从 1 开始；已消费但
`quick_capture_get` 仍在途的旧定位，可能与新定位拿到相同 Token。

**次生问题**：`useCaptureStore.ensureItem()` 在异步取回单条后直接写 `locateItem`；
即使新定位已经开始，旧请求迟到仍可能覆盖新记录。

**修复**：

- 所有定位入口统一使用模块级 `locateSeq`：`token = ++locateSeq`，不依赖
  `pendingLocate` 是否存在。
- `resetGlobalSearchTimers()` 重置 `locateSeq = 0`，保证测试隔离。
- `ensureItem(id, isCurrent?)` 增加 Token guard：取回单条后若已不是当前 Token，
  返回 `null`，不写 `locateItem`。
- `CaptureInboxPanel` 定位 effect 捕获 `locateTokenRef`，在 `resetFiltersAndLoad()`、
  `ensureItem()` 与选中/滚动/高亮前后比较 Token。
- 未新增定位 Store、事件总线或第二套机制；`openResult`、`requestShelfLocate`、
  `requestPlanningFeatureLocate` 继续共用同一 `locateSeq`。

### 2.2 P2：converted 状态的无效标记

**根因**：后端 `quick_capture/store.rs::mark_handled` 对 `converted` 直接返回原记录，
状态不变；前端却对 converted 开放「标记已处理」，并展示成功 Toast。

**修复**：

- 列表与详情栏统一 `canMarkHandled = status === "inbox"`。
- `onMarkHandled` 增加 `status !== "inbox"` 早返回，不调用 IPC、不弹成功 Toast。
- 删除 `inbox.toast.markHandledConverted`（zh/en 均删）。
- 删除旧「已转任务记录可补标记已处理」成功测试；改为 converted 行内/详情按钮
  disabled、不调 IPC、无成功 Toast、状态仍 converted。
- 转笔记/转暂存后的原记录仍为 inbox，继续允许标记；转任务后 converted 只保留
  「查看任务」。数据库状态机、迁移与字段未改。

### 2.3 P2：越页定位后的计数一致性

**根因**：`markHandled`、`convertToTask`、`remove` 只用 `items.some(...)` 判断原记录是否
inbox；`quick_capture_get` 补入的越页记录只存在 `locateItem`，不在 `items`，导致漏扣
`inboxCount`。

**修复**：

- 新增局部 `findCaptureRecord(items, locateItem, id)`：items 优先，locateItem 兜底，
  同一 ID 只返回一份。
- 三个操作在 `await` 前取 `before`，以 `before.status === "inbox"` 决定是否扣减。
- 只有真实成功才更新列表/计数；失败不改计数、不改记录。
- `remove` 成功才减 `totalCount`，并清除同 ID `locateItem`，不留幽灵项。
- 不通过重新 `load()` 掩盖本地计数问题。

### 2.4 P2：附件组件国际化

**根因**：`CaptureAttachmentStrip` 仍写死中文，包括缩略图 aria/data-tip、`+N`、
预览标题/序号、上一张/下一张、保存/正在保存、原图读取/不存在、Toast 与 alt。

**修复**：

- 接入 `useLocale()`，全部可见文案改走 `inbox.attachment.*`；zh-CN 与 en-US 一一对应。
- 动态错误保留真实错误详情，仅国际化前缀。
- 保留缩略图缓存 240、并发 4、inflight 去重、大图读取、左右切换、Esc、保存到暂存架
  原有业务。
- 未新增 i18n 机制，未按语言写硬编码分支，未重建 locale index。

### 2.5 P2：主窗口快速捕获事件测试缺口

**根因**：`WorkbenchShell.test.tsx` 已有六例，但 `App.test.tsx` 没有直接覆盖主窗口
`quick-capture-created` 回调。

**修复**：只补测试，不改 `App.tsx` 生产实现。复用现有桥接 Mock 与 Store，新增 6 例：
普通文字/链接/想法 `task_id=null` 不刷新任务；`task_id` 非空经 400ms 合并窗口刷新任务；
收集箱可见性传 `true/false`；卸载 `unlisten`；重复 render 不重复订阅。

## 3. 实际修复文件

### 3.1 生产代码

| 文件 | 本轮改动 |
|---|---|
| `src/store/useGlobalSearchStore.ts` | `requestLocate` 改 `token: ++locateSeq`；重置时归零 |
| `src/store/useCaptureStore.ts` | `findCaptureRecord`；`ensureItem` Token guard；三操作按操作前状态扣计数；删除成功清 `locateItem` |
| `src/components/inbox/CaptureInboxPanel.tsx` | 定位 Token guard；`onMarkHandled` 非 inbox 早返回；行内/详情 `canMarkHandled` 仅 inbox |
| `src/components/inbox/CaptureAttachmentStrip.tsx` | 接入 `useLocale()`，全部文案/aria/data-tip/alt/Toast 走 `inbox.attachment.*` |
| `src/locales/zh-CN/inbox.ts` | 新增附件词条；删除 converted 补标记 Toast |
| `src/locales/en-US/inbox.ts` | 与 zh-CN 镜像的附件词条；删除 converted 补标记 Toast |

`src/App.tsx`、`src/components/notes/NoteEditor.tsx` 生产实现本轮未改；
`App` 只补测试，`NoteEditor` 既有 `flushSave → 冲突阻断 → requestLocate` 链路由现有测试回归。

### 3.2 测试

| 文件 | 结果/新增 |
|---|---|
| `src/store/useGlobalSearchStore.test.ts` | 40 例；新增全局递增、consume 后再请求、不同/同一 ID |
| `src/store/useCaptureStore.test.ts` | 26 例；新增越页三操作、双份 ID、失败、重复、非 inbox |
| `src/components/inbox/CaptureInboxPanel.test.tsx` | 40 例；删除 converted 补标记成功测试；新增行内/详情禁用、handled 不重复、A/B 并发成功与失败 |
| `src/components/inbox/CaptureAttachmentStrip.test.tsx` | 14 例；新增 en-US 3 例（缩略图/预览/导航/保存、加载、原图不存在+保存失败） |
| `src/App.test.tsx` | 22 例；新增主窗口快速捕获 6 例 |
| `src/components/notes/NoteEditor.test.tsx` | 7 例；未改，回归通过 |
| `src/store/useNotesStore.test.ts` | 16 例；未改，回归通过 |
| `src/workbench/WorkbenchShell.test.tsx` | 47 例；未改，回归通过 |

## 4. 修复前后调用链

### 4.1 定位 Token

```text
修复前
requestLocate(intent)
  → token = (pendingLocate?.token ?? 0) + 1
  → pendingLocate = {...intent, token}
CaptureInboxPanel
  → consumeLocate() 清空 pendingLocate
  → load / ensureItem(id)
  → 直接写 locateItem / 选中
  → 旧请求迟到可覆盖新定位

修复后
requestLocate(intent)
  → token = ++locateSeq（模块级，所有入口共享）
  → pendingLocate = {...intent, token}
CaptureInboxPanel
  → 捕获 intent.token
  → consumeLocate()
  → resetFiltersAndLoad() → 比较 Token
  → ensureItem(id, () => current === intent.token)
  → 旧 Token 返回 null，不写 locateItem
  → 选中/滚动/高亮前再比较 Token
  → 旧成功/旧失败都不覆盖新状态
```

### 4.2 converted 标记

```text
修复前
converted 行内/详情 → 显示「标记已处理」
  → onClick 调 quick_capture_mark_handled
  → 后端返回原记录（不改状态）
  → 前端弹成功 Toast

修复后
canMarkHandled = status === "inbox"
  → converted/handled 按钮 disabled
  → onMarkHandled 非 inbox 早返回
  → 不调 IPC、不弹成功 Toast
  → converted 仅保留「查看任务」
```

### 4.3 越页计数

```text
修复前
items.some(id) → 判断是否 inbox
  → locateItem 中的越页记录漏算
  → inboxCount 不扣 / totalCount 可能误减

修复后
before = findCaptureRecord(items, locateItem, id)
  → items 优先，locateItem 兜底，同 ID 一份
wasInbox = before.status === "inbox"
  → await 后端操作
  → 成功：仅 wasInbox 扣一次 inboxCount
  → remove 成功：totalCount-1，并清同 ID locateItem
  → 失败：计数、列表、locateItem 均不变
```

### 4.4 附件国际化

```text
修复前
CaptureAttachmentStrip 内联中文（aria / data-tip / 标题 / Toast / alt）

修复后
useLocale()
  → inbox.attachment.groupAria / thumbAria / thumbTip / moreAria
  → previewAria / previewTitle / imageAlt / prev / next
  → saveAria / saving / save / previewLoading / previewMissing
  → saveSuccess / saveFailed
  → 动态错误详情保留，前缀国际化
```

### 4.5 主窗口事件

```text
quick-capture-created
  → task_id 非空：scheduleTaskRefresh(400ms) + 导航
  → task_id 为空：不刷新任务
  → captureStore.refreshAfterCreated(inboxVisible)
      true  → 完整列表/计数
      false → 轻量计数
  → effect cleanup unlisten，重复 render 不重复订阅
```

## 5. 自动化与工程检查

### 5.1 定向 Vitest

命令：

```powershell
pnpm exec vitest run src/store/useGlobalSearchStore.test.ts src/store/useCaptureStore.test.ts src/store/useNotesStore.test.ts src/components/inbox/CaptureInboxPanel.test.tsx src/components/inbox/CaptureAttachmentStrip.test.tsx src/components/notes/NoteEditor.test.tsx src/workbench/WorkbenchShell.test.tsx src/App.test.tsx
```

结果：**8 files / 212 tests passed**，耗时 53.72s。

| 文件 | 用例数 |
|---|---:|
| `useGlobalSearchStore.test.ts` | 40 |
| `useCaptureStore.test.ts` | 26 |
| `useNotesStore.test.ts` | 16 |
| `CaptureInboxPanel.test.tsx` | 40 |
| `CaptureAttachmentStrip.test.tsx` | 14 |
| `NoteEditor.test.tsx` | 7 |
| `WorkbenchShell.test.tsx` | 47 |
| `App.test.tsx` | 22 |

- Token 测试全部通过真实 Store 的 `requestLocate`/`consumeLocate`，没有手写 Token。
- 首轮 7 个失败已修复（`useCaptureStore` mock 形态、旧 converted 断言、详情栏缺 host）；
  最终日志无失败。stderr 仍有 jsdom `act(...)` 警告，不影响结果。
- 未把第二阶段 126 例/57 例当成本轮结果。

### 5.2 TypeScript / Vite

| 命令 | 结果 | 日志 |
|---|---|---|
| `pnpm typecheck` | exit 0 | `C:\taskdock-work\typecheck-round3.log` |
| `pnpm build` | exit 0，1m 29s；2693 modules transformed；tsc + Vite 均通过 | `C:\taskdock-work\build-round3.log` |

构建仅保留既有 chunk-size 与 `@tauri-apps/api/core` 动态导入警告，无本轮新增错误。

### 5.3 文档检查

- 最终命令：`pnpm docs:check`；日志 `C:\taskdock-work\docs-check-round3-final3.log`。
- 统计：530 Markdown、1593 local links、21 broken、63 warnings、835 npm commands
  全部验证、invalid npm commands 0。
- **本任务文档 0 断链**：初次运行曾报 plan 中 2 条相对路径错误，已改为
  `../../collection/...`、`../../notes/...` 后消除。
- 剩余 21 error 全部位于其他 Agent 的 `docs/component-library/13-V3.1纠偏与验收报告.md`
  与 `docs/component-library/README.md`（缺失 `evidence-v31/`、`14-V3.1.1修复验收报告.md`
  等）；不属于本任务文件，未改写。`docs:check` 为 report mode，进程 exit 0 但结果为 ERRORS；
  不计为全局通过。

## 6. Rust 阻断情况

命令：`pnpm cargo -- check`；日志 `C:\taskdock-work\cargo-check-round3.log`。

- 结果：exit 101，**BLOCKED（外部）**。
- 错误：`src\component_library\mod.rs:1349:3` unclosed delimiter；`mod tests {` 始于 1052，
  1229 处函数分隔符未正确闭合。
- 该文件为其他 Agent 未提交改动：`git status` 显示 ` M`，diff 约 368 行新增；
  本轮未修改、未格式化、未覆盖。
- 第二阶段阻断文件 `project_workspace_window` 本轮日志未再出现；当前先被上述外部语法
  错误挡住，无法取得 `cargo check` 通过结论。
- 本任务 Rust 文件未改；`cargo test` 未执行（编译阻断）。

## 7. 运行态 UI 验收

### 7.1 已完成的隔离准备

- 隔离数据目录：`D:\Develop\task_dock\tmp\debug\collection-notes-round3`
  （`TASK_DOCK_DATA_DIR` + `WEBVIEW2_USER_DATA_FOLDER`，未触碰用户真实数据）。
- 启动：`src-tauri\target\debug\task-dock.exe`，Debug 实例；Vite dev server
  `http://localhost:1420` 在运行。
- 种子数据：4 条捕获（2 inbox、1 handled、1 converted + task）、3 张 1200×800 PNG
  附件与缩略图、2 条 source_capture_id 笔记；数据库计数复核一致。
- 首次观察曾到达「收集与暂存」页，但列表显示 0 条未处理（DB 实际 2 条 inbox），
  尚未定位原因即进入锁屏；该观察未落盘，不计为验收证据。

### 7.2 阻断

- Windows 会话锁屏：`LogonUI` 进程存在；GCU 首次点击报
  `SetCursorPos failed ... GetLastError 0`，后续 `getState`/`switchDesktop` 均
  `TASK_TIMEOUT`。
- 已发起解锁协助请求，用户跳过；不猜测密码、不绕过锁屏。
- 因此以下本轮证据全部 **BLOCKED**，未执行、无截图、未伪造：
  - 图片附件实际缩略图展示、大图预览、左右切换/Esc；
  - en-US 下附件缩略图、预览、导航、保存、加载/错误 Toast；
  - 转任务与转暂存的真实反馈；
  - 笔记来源捕获连续定位（A→B Token 覆盖）。
- 第二阶段截图保存在 `C:\taskdock-work\evidence\remediation-2026-11-30\ui`，
  属于历史证据，**不作为本轮截图**。

## 8. Git 状态

- HEAD：`f7bb8fe`（本轮执行期间由并行任务推进，非开工时 `17f3fd5`）。
- 本任务文件未提交：源码/测试 9 个 `M` + 2 个未跟踪 locale 文件；文档 6 个 `M`
  + 3 个未跟踪验收文档（第二阶段重建报告、第三阶段 plan/report）。工作树同时存在大量
  其他 Agent 的修改/未跟踪文件。
- `docs/architecture/DATABASE_ARCHITECTURE.md` 的 ` M` 为其他 Agent 的 12-01 迁移核对，
  已保留，未覆盖。
- 未执行 `git restore .`、`git clean -fd`、全局 `git add .`、`git commit`；未暂存、
  未覆盖其他 Agent 文件。
- 未提交原因：共享工作树交集大，按仓库协作规则只提交本任务精确路径需单独协调；
  本轮交付以工作树文件和本报告为准。

## 9. 剩余技术债 / 未验证

1. **运行态 UI 全部待重跑**：锁屏解除后需补图片附件展示/预览、en-US、转任务/转暂存、
   连续来源定位截图；当前不得给运行态 PASS。
2. **Rust 全量编译被外部语法错误阻断**：需其他 Agent 修复 `component_library/mod.rs`
   后重跑 `cargo check`；本任务不越权修改。
3. **全局 docs:check 21 error 属其他 Agent**：需 component-library 文档负责人补齐
   证据目录/报告文件；本任务文档已 0 断链。
4. **NA-29 来源删除/定位失败文案无独立自动化**：实现存在，运行态亦被锁屏阻断，
   当前只能记「已实现/未测试/未验证」。
5. **主窗口事件仅自动化**：真实跨窗口快速捕获（尤其快速捕获窗 `focus:false`）未在
   本轮运行态验证。
6. **附件国际化仅组件级 en-US**：真实 WebView2/Tauri IPC 的原图读取、保存到暂存架
   在英文环境未验证。
7. **`src/components/Toast.tsx` 有他人未提交改动**：本轮未改共享 Toast 基础设施；
   converted 不再弹成功 Toast 只通过调用点收紧。
8. **隔离种子实例的「0 条未处理」异常**尚未定位；解除锁屏后先复核 list 调用与
   种子数据，再继续 UI 验收，避免把异常当通过。

## 10. 最终验收矩阵

| # | 项 | 实现 | 自动化 | 运行态 | 结论 |
|---|---|---|---|---|---|
| R3-01 | Token 全局单调递增，不依赖 `pendingLocate` | 已实现 | 已测试 | BLOCKED | 自动化 PASS；运行态待重跑 |
| R3-02 | A 已消费在途、B 后发完成，A 迟到不覆盖 | 已实现 | 已测试 | BLOCKED | 自动化 PASS |
| R3-03 | A 迟到失败不清 B 成功状态、不弹 A Toast | 已实现 | 已测试 | BLOCKED | 自动化 PASS |
| R3-04 | 不同/同一 capture ID 连续定位 Token 递增 | 已实现 | 已测试 | BLOCKED | 自动化 PASS |
| R3-05 | converted 行内/详情均不可标记已处理 | 已实现 | 已测试 | BLOCKED | 自动化 PASS |
| R3-06 | converted 无成功 Toast、仍可查看任务 | 已实现 | 已测试 | BLOCKED | 自动化 PASS |
| R3-07 | handled 不可重复标记 | 已实现 | 已测试 | BLOCKED | 自动化 PASS |
| R3-08 | 转笔记/转暂存后原记录仍 inbox 可标记 | 已实现 | 已测试 | BLOCKED | 自动化 PASS |
| R3-09 | 越页 markHandled 计数减一 | 已实现 | 已测试 | BLOCKED | 自动化 PASS |
| R3-10 | 越页 convertToTask 计数减一 | 已实现 | 已测试 | BLOCKED | 自动化 PASS |
| R3-11 | 越页 remove 计数/总数/清 locateItem | 已实现 | 已测试 | BLOCKED | 自动化 PASS |
| R3-12 | items+locateItem 同 ID 只扣一次 | 已实现 | 已测试 | BLOCKED | 自动化 PASS |
| R3-13 | 失败/重复/非 inbox 不误扣 | 已实现 | 已测试 | BLOCKED | 自动化 PASS |
| R3-14 | 附件 zh/en 词条一一对应 | 已实现 | 已测试 | BLOCKED | 自动化 PASS |
| R3-15 | en-US 缩略图/预览/导航/保存/错误无中文 | 已实现 | 已测试 | BLOCKED | 组件级 PASS；运行态待重跑 |
| R3-16 | 主窗口 task_id=null 不刷新任务 | 已实现 | 已测试 | BLOCKED | 自动化 PASS |
| R3-17 | 主窗口 task_id 非空刷新任务 | 已实现 | 已测试 | BLOCKED | 自动化 PASS |
| R3-18 | 收集箱可见性分级刷新 | 已实现 | 已测试 | BLOCKED | 自动化 PASS |
| R3-19 | 卸载/重复渲染订阅唯一 | 已实现 | 已测试 | BLOCKED | 自动化 PASS |
| R3-20 | typecheck + production build | 已实现 | 已测试 | — | PASS |
| R3-21 | docs 本任务 0 断链 | 已实现 | 已测试 | — | 本任务 PASS；全局 21 外部 error |
| R3-22 | Rust cargo check | 未改 Rust | BLOCKED | — | 外部未闭合分隔符 |
| R3-23 | UI 运行态证据 | 已准备隔离数据 | 未执行 | BLOCKED | 锁屏，禁止伪造 |

## 11. 证据索引

- `C:\taskdock-work\vitest-round3-final.log` — 8 files / 212 tests
- `C:\taskdock-work\typecheck-round3.log` — exit 0
- `C:\taskdock-work\build-round3.log` — exit 0，1m29s
- `C:\taskdock-work\docs-check-round3-final3.log` — 530 docs / 21 外部 error
- `C:\taskdock-work\cargo-check-round3.log` — exit 101，外部 component_library 语法错误
- 隔离数据：`D:\Develop\task_dock\tmp\debug\collection-notes-round3`
- 种子脚本：`C:\taskdock-work\seed-round3.sql`
