# 快速收集：专注处理模式

> 文档状态：Proposed
> 文档类型：Feature / Interaction / API Contract
> 责任模块：Collection / Capture
> 维护角色：Capture Maintainer
> 最后更新：2026-12-02
> 最后源码核对：2026-12-02
> 核对基准：`b7b7fd0` + 当前未提交工作树
> 适用范围：Desktop
> 实现状态：partial（P1–P6 代码已落地；P7 运行态与集成验收未完成）
> 验证证据：`docs/acceptance/collection-notes-v2-2026-12-02/report.md`（定向自动化与静态检查；运行态未执行）
> 验收结论：NOT_ASSESSED（待 P7 真实运行态验收）
> 事实依据：`CaptureInboxPanel.tsx`、`useCaptureStore.ts`、`quick_capture/store.rs`、`CAPTURE_LIFECYCLE.md`、`CAPTURE_SEARCH_AND_FILTER.md`
> 替代关系：无

## 1. 目标

专注处理模式让用户一次只处理一条待处理捕获，完成后自动进入下一条，不必反复在列表中定位和打开详情。

它是收集箱的一个子模式，不是新的顶级 Tab，不创建第二套捕获表或第二套 Capture Store。

## 2. 当前限制

- 当前收集箱列表使用 `quick_capture_list` offset 分页。
- 当前状态只有 `inbox / handled / converted`。
- 标记已处理、转任务、转笔记、转暂存是逐条动作。
- 当前 `inbox_count` / `total_count` 是全局状态计数，不是按任意 kind/query 过滤后的精确总数。
- 当处理动作改变当前筛选结果时，offset 分页可能因列表收缩而发生重复或跳项风险。
- 因此专注模式不能简单地把 `selectedId` 改成当前数组索引，再调用现有 `loadMore`。

## 3. 会话语义

### 3.1 启动

- 入口位于收集箱工具栏：“专注处理”。
- 默认只处理 `status=inbox`。
- 可以沿用当前 kind/query 过滤条件；进入时将筛选条件冻结为本次会话快照。
- 会话开始时记录一个上界游标，避免会话期间新加入的捕获插入队列头部，打乱处理顺序。
- 当前过滤条件对应的初始总数由后端首屏响应返回，不新增一个仅供 UI 拼凑的假总数。

### 3.2 游标

建议新增 `quick_capture_focus_page`，采用 keyset pagination：

排序：
```sql
ORDER BY created_at DESC, id DESC
```

后续页条件：
```sql
(created_at, id) < (:after_created_at, :after_id)
```

首屏响应返回：
- `items`
- `next_cursor`
- `has_more`
- `snapshot_upper_cursor`
- `total_count`

后续请求携带 frozen filter（status 固定 inbox）、`snapshot_upper_cursor`、`after_cursor` 和 `limit`。

要求：
- 新增记录不插入当前会话。
- 已处理记录不会因状态变化被重新读取。
- 对已浏览但仍处于 inbox 的记录，游标仍会向后推进，不会反复出现。
- 不通过 offset + 删除当前条目后重算 `items.length` 来推进。
- cursor 至少包含 `created_at` 和 `id`，保证同一时间戳下稳定排序。

### 3.3 会话状态机

```text
idle → loading → reviewing
                 ├── mark_handled → reviewing
                 ├── convert_task → reviewing
                 ├── create_note / append_note → reviewing
                 ├── send_to_shelf → reviewing
                 ├── next / skip → reviewing
                 ├── no_more → completed
                 └── exit → idle
```

状态语义：
- `reviewed`：用户已经查看或主动跳过；
- `handled`：Capture 数据库状态已变为 handled；
- `converted`：已经转为任务；
- `delivered`：本次会话执行过笔记/暂存投递，但原捕获状态可能仍为 inbox。

不能把 reviewed / delivered 伪装成新的持久 Capture 状态。

## 4. 操作

专注卡片提供：
- 标记已处理；
- 转为任务；
- 新建笔记；
- 追加到已有笔记；
- 发送到指定暂存分区；
- 复制内容；
- 上一条 / 下一条 / 跳过；
- 退出专注模式。

首期不提供批量删除。单条删除仍可从原列表进入既有确认流程；若专注模式未来加入删除，必须明确“不可恢复”。

附件：
- 展示当前捕获已有附件缩略图；
- 附件不会因转任务/转笔记/转暂存自动迁移；
- 保存附件到 Shelf 仍走显式动作。

## 5. 快捷键

| 按键 | 动作 |
|---|---|
| `J` / `ArrowDown` | 下一条 |
| `K` / `ArrowUp` | 上一条 |
| `E` | 标记已处理 |
| `T` | 转任务 |
| `N` | 新建笔记 |
| `A` | 追加到已有笔记 |
| `S` | 发送到暂存分区 |
| `C` | 复制内容 |
| `Esc` | 退出专注模式 |

规则：
- 输入框、textarea、contenteditable、Select、弹窗打开时不拦截快捷键。
- 不覆盖操作系统或全局热键。
- 快捷键与按钮使用同一业务回调。
- 每个快捷键在 UI 中可发现。

## 6. 进度与结束

- 显示“第 N / 初始总数”。
- 初始总数是会话开始时快照，不因其他窗口新建捕获而跳动。
- 当前记录删除/处理失败时不能推进并伪造成功。
- 用户选择“跳过”只推进会话游标，不改变 Capture 状态。
- 结束时显示本次会话统计：浏览、标记已处理、转任务、追加笔记、发送暂存、跳过、失败。
- 统计仅属于会话内存态；若未来需要跨会话历史，再单独设计持久化，不在首期新增会话表。

## 7. 与现有 Store 的关系

- 复用 `useCaptureStore` 负责的业务动作和刷新。
- 专注模式会话状态可放在 `useCaptureStore` 的局部 slice 或独立 UI hook，但不能再建立一份捕获数据 Store。
- 当前 `items` 仍属于列表页；专注模式页面只消费当前 cursor page。
- 退出时按既有 store 刷新机制同步当前列表和计数。
- 所有异步响应带 session token；会话退出或重启后，旧请求不能写入新会话状态。

## 8. 错误处理

- 首屏加载失败：保留筛选，显示重试。
- 下一页失败：保留当前条目，显示“重试加载下一条”。
- 操作失败：停留在当前条目，显示真实错误，不推进。
- 记录被其他窗口删除：提示记录不可用，允许跳过并刷新。
- 记录被其他窗口标记 handled/converted：重新读取后更新状态，不能展示旧状态的可执行动作。
- 连续点击动作：同步 busy guard，防止同一条目重复提交。

## 9. 验收

- 处理第 1 条后能进入第 2 条。
- 新捕获在会话期间加入，不插入本轮队列。
- mark handled 后不重复出现。
- send to shelf / append note 后原捕获仍保留，用户可继续处理或跳过。
- 同一 created_at 的多条记录不会漏项或重复。
- 加载下一页失败不会丢失当前项。
- A 请求在途、B 会话启动后，A 迟到不能污染 B。
- 输入框聚焦时快捷键不触发。
- Esc 退出后焦点回到启动按钮。
- 退出后收集箱计数和列表与后端一致。
