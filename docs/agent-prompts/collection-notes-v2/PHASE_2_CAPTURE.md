# Phase 2 Agent：快速收集专注处理与批量处理

> 执行授权：仅在用户明确批准实施后执行。
> 当前状态：Proposed / Not Run。

负责实现：
- `docs/collection/FOCUS_MODE.md`
- `docs/collection/BATCH_OPERATIONS.md`
- `docs/collection/CAPTURE_TO_NOTE_APPEND.md` 中 Capture UI 入口部分

## 1. 开工调查

重新核对：
- `CaptureInboxPanel.tsx`
- `useCaptureStore.ts`
- `src-tauri/src/quick_capture/store.rs`
- `src-tauri/src/quick_capture/mod.rs`
- `src-tauri/src/quick_capture/attachments.rs`
- `useNotesStore.ts`
- locale 中 inbox 文案
- 当前 Capture 测试和 Git diff

确认当前状态机、分页、删除、转换、附件和现有单条投递行为。

## 2. 专注处理

- 采用 keyset cursor，不能继续用 offset 在状态变化后推进。
- 会话开始时冻结筛选条件和 snapshot upper cursor。
- 新捕获不插入当前会话。
- 异步响应使用 session token。
- 快捷键与按钮共用业务回调。
- 输入框/弹窗打开时不拦截快捷键。
- 操作失败停留当前条目。
- 追加/暂存不改变 Capture status。
- 附件不自动迁移。

## 3. 批量处理

- 仅选择当前已加载项；
- 最大选择数按批准设计限制；
- 批量 mark handled 使用事务；
- 批量 convert task 逐项事务并返回逐项结果；
- 批量 send shelf 必须选择 group，使用幂等映射；
- 批量 append note 交由 Notes API 的单事务处理；
- 首期不提供批量删除，因为当前 Capture delete 是硬删除。

## 4. 结果契约

必须显示 requested/succeeded/duplicate/skipped/failed，并保留失败项选择。不能用一个成功 Toast 代表所有条目成功。

## 5. 禁止项

- 不新增 Capture 状态枚举。
- 不把 delivered 当持久状态。
- 不自动转移附件。
- 不实现批量硬删除。
- 不创建第二套 Capture Store。
- 不修改 Shelf group 主流程和 Notes schema；共享契约由主 Agent 集成。

## 6. 测试

覆盖 FM-01..FM-15、CB-01..CB-14。重点测 cursor 稳定、状态变化不跳项、旧 session 响应隔离、部分失败、重复转任务和重复发送暂存。

## 7. 交付

提交实际文件、API 依赖、测试证据、未验证项和 Git 状态。完成后停止，不自行修改 bridge/migrations/backup schema。
