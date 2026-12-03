# 第三轮专项整改计划：跨模块闭环缺陷修复

> 文档生命周期：Accepted（2026-12-01，文档审核通过后进入代码修复）｜实现状态：已完成（2026-12-01）
> 范围：只修复第二阶段验收发现的定位 Token、converted 无效操作、越页计数、
> 附件国际化与主窗口事件测试缺口；不重设计架构，不新增存储/迁移/事件机制。

## 1. 文档先行与审核结论

- 核对源码：`src/store/useGlobalSearchStore.ts`、`useCaptureStore.ts`、
  `CaptureInboxPanel.tsx`、`NoteEditor.tsx`、`CaptureAttachmentStrip.tsx`、`App.tsx`。
- 同步文档：`docs/collection/CAPTURE_INTERACTIONS.md`、
  `CAPTURE_SEARCH_AND_FILTER.md`、`docs/collection/ACCEPTANCE_MATRIX.md`、
  `docs/notes/EDITOR_DESIGN.md`、`docs/notes/ACCEPTANCE_MATRIX.md`；
  同时修正被本轮复核确认的 `docs/collection/README.md` 中
  `quick_capture_count` 目标描述，避免与“不是现有接口”冲突。
- 审核口径：文档只登记**已实现/已测试/未验证/BLOCKED**，不把计划写成完成；
  文档审核通过前未修改业务源码。

**审核结果：PASS（2026-12-01）**。允许进入代码修复。

## 2. 本轮缺陷与根因

### 2.1 P1：全局定位 Token 竞争

- 现状：`requestLocate()` 用 `pendingLocate?.token + 1`。目标页 `consumeLocate()` 清空
  `pendingLocate` 后，下一次定位又从 1 开始。
- 后果：已消费但异步 `quick_capture_get` 未结束的旧定位，可能和新定位持有相同 Token；
  旧请求迟到时无法被 Token 判断丢弃，覆盖新定位的选中/高亮。
- 目标契约：所有定位入口共享模块级 `locateSeq`，每次 `requestLocate` /
  `openResult` / `requestShelfLocate` / `requestPlanningFeatureLocate` 都产生
  全局单调递增 Token，与 `pendingLocate` 是否存在无关。
- 消费契约：目标页先 `consumeLocate()` 再异步执行；Token 变化时丢弃旧 load / get /
  locate 结果。`ensureItem` 仅在 Token 仍为当前时写入 `locateItem`。

### 2.2 P2：converted 状态的无效标记

- 后端 `quick_capture/store.rs::mark_handled` 对 `converted` 返回原记录，不改变状态。
- 前端行内与详情栏却对 `converted` 开放「标记已处理」，并展示成功 Toast。
- 目标：只有 `status=inbox` 可标记；`handled`/`converted` 均禁用；
  行内与详情栏共用同一判断。转笔记/转暂存后原记录仍为 `inbox`，继续可标记；
  转任务后原记录为 `converted`，只保留「查看任务」，不再提供标记。

### 2.3 P2：越页定位后的计数一致性

- `markHandled` / `convertToTask` / `remove` 只用 `items.some(...)` 判断原记录是否 inbox。
- `quick_capture_get` 补齐的越页记录只在 `locateItem`，不在 `items`，会被漏算。
- 目标：操作前先按「items 优先、locateItem 兜底」查找真实记录；仅 inbox 扣减
  `inboxCount`；同一 ID 同时在两处只扣一次；失败不扣；删除成功后清 `locateItem`，
  `totalCount` 只在真实删除成功后减一。

### 2.4 P2：附件组件国际化

- `CaptureAttachmentStrip` 仍有硬编码中文：组 aria、缩略图 aria/data-tip、+N、
  预览标题、序号、上一张/下一张、保存/正在保存、原图读取/不存在、Toast、图片 alt。
- 目标：统一 `useLocale()`；新增 zh-CN/en-US 一一对应词条；保留缩略图缓存、4 并发、
  原图读取、左右切换、Esc、保存到暂存架业务逻辑不变。

### 2.5 P2：主窗口事件测试缺口

- `WorkbenchShell.test.tsx` 已有六例；`App.test.tsx` 未直接覆盖主窗口
  `quick-capture-created` 回调。
- 目标：直接断言 `payload.task_id=null` 不刷新任务、非空才调度刷新；收集箱可见性
  决定完整列表/轻量刷新；卸载反订阅；重复 render 不重复订阅。

## 3. 接口与调用链（目标）

### 3.1 定位 Token

```text
useGlobalSearchStore.requestLocate(intent)
  → token = ++locateSeq
  → pendingLocate = {...intent, token}
CaptureInboxPanel effect
  → intent = pendingLocate
  → locateTokenRef = intent.token
  → consumeLocate()
  → await resetFiltersAndLoad()
  → token 检查
  → await ensureItem(intent.id, () => locateTokenRef === intent.token)
  → token 检查
  → locateElement / 选中 / 高亮
```

`openResult`、`requestShelfLocate`、`requestPlanningFeatureLocate` 继续使用同一
`locateSeq`，不改变导航语义。

### 3.2 越页计数

```text
findRecord(items, locateItem, id)  // items 优先；同 ID 不重复
before = findRecord(...)
if (!before) 不推断 inbox，不做 inbox 扣减
await backendOperation
成功：更新列表/locateItem；仅 before.status=inbox 扣一次
失败：items/locateItem/计数均不变
remove 成功：totalCountLoaded 时 totalCount-1；清同 ID locateItem
```

### 3.3 附件文案

`useLocale()` + `inbox.attachment.*` 词条；动态错误详情通过 `formatError` 拼在前缀后，
不翻译真实错误文本。

## 4. 测试用例

### TKN（Token）

- TKN-01 第一次 `requestLocate` 产生正整数 Token。
- TKN-02 `consumeLocate` 后再次 `requestLocate`，Token 大于第一次。
- TKN-03 不同 capture ID 连续定位，Token 严格递增且只保留最新意图。
- TKN-04 同一 capture ID 重复定位，Token 仍严格递增。
- TKN-05 A 已消费、数据库请求在途；B 随后发起并完成；A 迟到不得覆盖 B。
- TKN-06 A 迟到失败不得清掉 B 的成功选中/高亮，也不得弹 A 的错误 Toast。
- 上述并发用例必须走真实 `requestLocate`/`consumeLocate`，不得手写 Token 1/2。

### CVT（converted）

- CVT-01 行内 converted 无「标记已处理」可点击按钮（disabled）。
- CVT-02 详情栏 converted 同上，使用统一判断。
- CVT-03 点击无效按钮不调用 `quick_capture_mark_handled`，不弹成功 Toast。
- CVT-04 handled 不可重复标记。
- CVT-05 转笔记/转暂存后原记录仍 inbox，可继续标记。
- CVT-06 转任务后原记录 converted，可查看任务，不可标记。

### CNT（越页计数）

- CNT-01 locateItem inbox + markHandled → inboxCount-1，locateItem 更新为 handled。
- CNT-02 locateItem inbox + convertToTask → inboxCount-1，状态 converted。
- CNT-03 locateItem inbox + remove → inboxCount-1、totalCount-1、locateItem 清空。
- CNT-04 items 与 locateItem 同 ID → 三个操作都只扣一次。
- CNT-05 handled/converted 记录操作不扣 inboxCount。
- CNT-06 失败操作不扣任何计数、不改状态。
- CNT-07 重复 mark/convert 不重复扣；删除失败不清 locateItem。
- 不用重新 `load()` 掩盖本地计数。

### I18N-A（附件）

- en-US：缩略图 aria、+N、预览 Dialog 标题/序号、上一张/下一张、
  保存/正在保存、读取原图/原图不存在、保存成功/失败 Toast、图片 alt 无硬编码中文。
- zh-CN 与 en-US 词条键集合一致。
- 保留缓存/并发/导航/Esc/保存语义。

### APP（主窗口事件）

- APP-01 普通文字 task_id=null：不刷新任务。
- APP-02 链接/想法 task_id=null：不刷新任务。
- APP-03 task_id 非空：400ms 合并窗口后刷新任务与导航。
- APP-04 收集箱可见：`refreshAfterCreated(true)`。
- APP-05 收集箱不可见：`refreshAfterCreated(false)`。
- APP-06 卸载释放监听。
- APP-07 重复 render 不重复订阅。

## 5. 验收标准

| 项 | 通过条件 | 证据 |
|---|---|---|
| 文档 | docs:check 0 error；本计划/报告与源码一致 | `docs-check-round3*.log` |
| Token | TKN-01..06 通过；无手写 Token 的并发测试 | Vitest 日志 |
| converted | CVT-01..06 通过；无无效成功 Toast | Vitest 日志 |
| 计数 | CNT-01..07 通过；失败/重复/双份 ID 均不误扣 | Vitest 日志 |
| 附件 i18n | en-US 无中文静态文案；zh/en 键一致 | Vitest 日志 |
| App | APP-01..07 通过；监听唯一 | Vitest 日志 |
| 工程 | typecheck/build/Vite/docs:check 通过 | 对应日志 |
| Rust | `cargo check` 成功或只记录外部阻断；不得冒充通过 | cargo 日志 |
| UI | 真实 debug 数据环境截图；无法取得的证据标未验证 | 截图/说明 |
| Git | 不覆盖他人改动；未提交时明确写未提交 | `git status` |

## 6. 禁止项

- 不新增定位 Store、事件总线、轮询或第二套 Store。
- 不修改数据库状态机、迁移、备份版本/恢复格式。
- 不修改共享 Toast 基础设施；不重建 locale index。
- 不跳过/删除失败测试制造通过；不用历史结果冒充本轮。
- 不覆盖其他 Agent 未提交改动。

## 7. 执行记录索引

- 第三阶段最终报告：[report.md](report.md)（验证完成后写入结果）。
- 第二阶段历史报告：[../collection-notes-remediation-2026-11-30/report.md](../collection-notes-remediation-2026-11-30/report.md)。

## 8. 执行结果回写（2026-12-01）

- 代码：Token 全局递增与 `ensureItem` Token guard、converted 操作收紧、越页计数查找、
  附件 zh/en 国际化、App 主窗口 6 例事件测试均已落地；`App.tsx` 生产实现未改。
- 自动化：定向 8 文件 **212/212** 通过；`pnpm typecheck`、`pnpm build` 通过；
  `pnpm docs:check` 结果见第三阶段报告。
- Rust：`cargo check` 被其他 Agent 未提交的
  `src-tauri/src/component_library/mod.rs` 未闭合分隔符阻断，记为外部 BLOCKED；
  本轮未修改该文件。
- 运行态：隔离 debug 实例已建立，但 Windows 会话锁屏（LogonUI）导致 GCU 输入不可用；
  UI 证据记为 **BLOCKED**，不做伪造/历史截图替代。
- 结论口径：自动化通过不等于运行态通过；最终矩阵见
  [collection ACCEPTANCE_MATRIX §8.4](../../collection/ACCEPTANCE_MATRIX.md#84-2026-12-01-第三轮缺陷修复矩阵已验证回写)
  与 [notes ACCEPTANCE_MATRIX §5](../../notes/ACCEPTANCE_MATRIX.md#5-2026-12-01-第三轮补充来源定位与主窗口事件)。
