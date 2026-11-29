# 笔记架构（Notes Architecture）

> 文档生命周期：Accepted（2026-11-29）｜实现状态：implemented（分页/总数/草稿 revision/预览/来源已落地）｜
> 验证证据：`test_executed`（`useNotesStore.test.ts` 分页/总数/草稿、`NotesPanel.test.tsx` 加载更多、
> `NoteEditor.test.tsx` 预览/来源/草稿选择）；Rust `notes::store::tests` 当前被外部 clipboard 编译错误阻断

## 1. 分层

```text
┌ 页面层 ─────────────────────────────────────────────────────────────┐
│ CollectionPanel（collectionSub=notes）                              │
│   NotesPanel：搜索 / 筛选 / 列表 / 分页 / 新建 / 全局定位             │
│   NoteEditor：标题 / 工具栏 / 正文 / 预览 / 保存状态 / 关联 / 删除    │
└──────────────────────────┬───────────────────────────────────────────┘
                           ▼
┌ Store 层（src/store/useNotesStore.ts）───────────────────────────────┐
│ 列表：query/filter/items/total/loadMore/listSeq/locateItem               │
│ 编辑：active/draft/dirty/saveState/conflict/restored                 │
│ 保存：700ms 防抖 + 300ms 草稿 + 每笔记串行队列 + revision CAS         │
│ 缓存：revisionCache / pendingSnapshots / inflight / conflictNotes     │
│ IPC：当前直接 invokeCommand（历史偏差；未走 bridge.ts）               │
└──────────────────────────┬───────────────────────────────────────────┘
                           ▼
┌ Rust 命令层（src-tauri/src/commands/notes.rs）───────────────────────┐
│ notes_list / notes_get / notes_create / notes_update / notes_delete   │
│ notes_set_flags / notes_set_task / notes_set_workspace / templates    │
│ notes_search / notes_convert_capture / notes_count                    │
└──────────────────────────┬───────────────────────────────────────────┘
                           ▼
┌ 领域层（src-tauri/src/notes/store.rs）───────────────────────────────┐
│ validate / list / search / get / create / update / set_flags          │
│ delete / templates / convert_capture / revision CAS / LIKE 转义       │
└──────────────────────────┬───────────────────────────────────────────┘
                           ▼
                  SQLite: notes 表（迁移 v25）
                  tasks / workspace_snapshots（弱引用）
```

**当前偏差**：笔记 Store 文件头注明「bridge.ts 属于并行会话共享文件，本任务不改动；命令封装暂时
收敛在本 store（统一走 invokeCommand），集成会话可按 integration.md 平移到 bridge」。
因此 `useNotesStore` 直接调用 `invokeCommand`，参数仍是 camelCase。长期目标是收敛到
`src/lib/bridge.ts`，但该文件是共享枢纽，迁移必须单独评审与协调，不在本任务顺手改。

## 2. 数据流

### 2.1 列表

```text
NotesPanel 输入/筛选
  → store.setQuery（250ms 防抖）/ setFilter
  → fetchList：并行 notes_list({ query, filter, limit:50, offset:0 }) + notes_count
  → listSeq 代数保护；旧响应丢弃
  → items + total（count 失败时 total=null，不拿 items.length 冒充）
  → 列表渲染；点击 select(id)
```

- 后端默认 limit 50、最大 200；前端 `NOTES_PAGE_SIZE=50`（`LIST_LIMIT` 为兼容别名），
  `loadMore` 用 `offset=items.length` 续页；总数由只读 `notes_count` 返回。
- `filter`: `all|pinned|favorite`；搜索与筛选共用 `ListFilter`。
- 排序固定 `pinned DESC, updated_at DESC, id DESC`（后端）；前端不重排。
- 列表摘要含 `excerpt`、`content_chars`；正文不在列表返回，避免大字段全量传输。

### 2.2 详情与编辑

```text
select(id)
  → 若有未保存当前草稿：先写本地草稿 + 后台排队保存
  → notes_get(id)（selectSeq 防止旧响应覆盖新选中）
  → active/draft；比较本地草稿与库内内容及 revision
      草稿 revision 与库内相同 → 自动恢复为 restored 并排一次自动保存
      草稿更旧/无 revision 且内容不同 → localDraftOffer，交给用户选择
  → 输入 updateDraft：内存 + 300ms localStorage（带 revision）+ 700ms 保存防抖
  → flushSave：快照 + revision → notes_update
```

### 2.3 保存结果

```text
成功 → revision 更新；更新 items 摘要；清除本地草稿；saveState=saved
失败（非冲突）→ saveState=failed；保留 draft；可 retrySave
冲突 → conflict=true；停止自动保存；保留 draft
      用户「覆盖保存」→ force=true 重新提交
      用户「放弃本地修改」→ notes_get 重载，丢本地 draft
```

时序与队列细节见 [AUTOSAVE_AND_CONFLICTS](AUTOSAVE_AND_CONFLICTS.md)。

### 2.4 收集箱转笔记

见 [CAPTURE_CONVERSION](CAPTURE_CONVERSION.md)：独立事务、`source_capture_id` 唯一、
原捕获不改不删。

## 3. 生命周期

```text
create（notes_create）
  → 写库（revision=1，title 默认/空正文）
  → 列表插入或清筛选（本期统一规则）
  → select 新笔记
  → 编辑/自动保存...
  → delete（硬删除，无回收站）
  → 列表选中剩余第一条或空态
```

- 新建不要求先有正文；空笔记允许存在，标题默认空串，编辑器用 placeholder 提示。
- 删除前 UI 二次确认；后端直接 DELETE。
- 任务/工作现场删除：外键 `ON DELETE SET NULL`，笔记保留。
- 来源捕获删除：`source_capture_id` 无外键，笔记保留，来源指针成为历史。

## 4. 关键调用链

| 动作 | 前端 | IPC | Rust |
|---|---|---|---|
| 列表 | fetchList | `notes_list` | `store::list` |
| 搜索 | setQuery 防抖 → fetchList | `notes_list`（query） | `store::list`/`search_in_conn` |
| 打开 | select | `notes_get` | `store::get` |
| 新建 | create | `notes_create` | `store::create` |
| 保存 | flushSave | `notes_update` | `store::update`（CAS） |
| 置顶/收藏 | togglePin/Favorite | `notes_set_flags` | `store::set_flags` |
| 关联任务 | linkTask | `notes_set_task` | `store::set_task` |
| 关联现场 | linkWorkspace | `notes_set_workspace` | `store::set_workspace` |
| 删除 | remove | `notes_delete` | `store::delete` |
| 模板 | applyTemplate | `notes_templates` | `store::templates` |
| 转笔记 | convertCapture | `notes_convert_capture` | `store::convert_capture` |
| 总数 | fetchList 并行 | `notes_count` | `store::count`（与列表共用 WHERE） |

## 5. 依赖与边界

| 依赖 | 关系 | 说明 |
|---|---|---|
| 任务 | `task_id` 弱引用 | 删除 SET NULL；列表一次 `listTasks(limit 200)` 选关联 |
| 工作现场 | `workspace_id` 弱引用 | 指向 `workspace_snapshots`，不是项目 ID |
| 收集箱 | `source_capture_id` 唯一 | 转笔记幂等；原捕获保留 |
| 全局搜索 | `search_in_conn` 复用 | 默认 6/最大 20；定位笔记子页 |
| Agent/MCP | 读写工具 | 权限与归属见 [NOTE_RELATIONSHIPS](NOTE_RELATIONSHIPS.md) |
| 移动端 | note 同步 | 仅 title/body/pinned/favorite/revision 等映射；关系不完整 |
| 备份 | `notes` 备份规则 | core/all；依赖 tasks/workspace_snapshots |

**不能做**：

- 不把笔记绑定到项目；不加 `project_id`。
- 不新建第二套笔记存储或 IndexedDB 库。
- 不绕过 revision 直接 `UPDATE` 正文。
- 不让列表 `items.length` 冒充总数；不把第一页 50 条当全部。

## 6. 安全与可靠性

- 正文不写日志；`notes_get` 只在编辑器需要时读取。
- MCP 默认不可读用户既有笔记；需 `notes.read` 全局或精确授权；Agent 自建笔记归属创建者。
- 备份包含笔记正文，恢复按既有 manifest；本轮不改格式。
- 删除是硬删除；文档不承诺恢复。
- 长文上限后端 `MAX_CONTENT=200_000` 字符；前端不截断用户输入，由后端校验报错。
- 渲染 Markdown 必须转义 HTML，不使用 `dangerouslySetInnerHTML` 注入未净化内容。
