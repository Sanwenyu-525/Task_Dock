# 自动保存与并发（Autosave & Conflicts）

> 文档生命周期：Accepted（2026-11-29）｜实现状态：implemented（草稿已带 revision 基线）｜
> 验证证据：`src/store/useNotesStore.test.ts`（同 revision 自动恢复、旧/无 revision 交由用户选择）

## 1. 常量与存储

| 常量 | 值 | 作用 |
|---|---|---|
| `AUTOSAVE_DELAY_MS` | 700ms | 输入停止后自动保存 |
| `DRAFT_PERSIST_DELAY_MS` | 300ms | 写 `localStorage` 草稿 |
| `SEARCH_DELAY_MS` | 250ms | 列表搜索防抖 |
| `DRAFT_KEY_PREFIX` | `taskdock.notes.draft.` | 每笔记一条草稿 |
| `MAX_CONTENT` | 200,000 字符 | 后端正文上限 |

`localStorage` 草稿结构：`{ title, content, at, revision }`。`revision` 用于判断
草稿是否基于服务器最新版本；旧结构缺少 `revision` 时按「无法证明基线」处理，进入用户选择。

草稿不是事实源：数据库正文才是权威；草稿只在保存失败/崩溃/切换未完成时用于恢复。

## 2. 保存时序

```text
用户输入
  │ updateDraft：内存 draft / dirty=true / saveState=editing
  ├─ 300ms 防抖 → localStorage 草稿
  └─ 700ms 防抖 → captureSnapshot(当前 draft + active.revision)
                     │
                     ▼
             enqueueSnapshot(id, force=false)
                     │
              已有 inflight？──是──► 挂到当前 promise 后继续
                     │否
                     ▼
             drainSaves：串行循环
                     │
              取 pending 快照 → notes_update(expectedRevision=最新已确认 revision)
                     │
           ┌─────────┴─────────┐
        成功                  失败
           │                    │
  revisionCache=新版本      handleSaveFailure
  更新 active/items 摘要     写 localStorage 草稿
  清除本地草稿（无更新快照）  冲突 → conflictNotes.set
  若队列有更新快照 → 继续     非冲突 → failed，可 retry
```

### 2.1 关键规则

1. 同一笔记同时最多一个 `notes_update` 在途；后续快照只保留最新一份（合并输入）。
2. 排队快照的 `revision` 在成功响应后更新为刚确认的 revision，避免误报冲突。
3. 成功但用户又输入了更新内容：不清理本地草稿，继续保存新快照。
4. 内容与上次提交完全相同：跳过请求（`Ctrl+S` 不重复写库）。
5. 后端对「内容未变化」不递增 revision。

## 3. 切换、关闭与异常

| 场景 | 行为 | 数据风险 |
|---|---|---|
| 切换笔记 | `detachActive` 同步写 localStorage，后台排队保存旧笔记；立即切 UI | 旧笔记保存失败在列表显示徽标，不丢草稿 |
| `Ctrl+S` | `flushSave` 清防抖，立即入队；冲突态不自动覆盖 | 无 |
| 页面关闭/刷新 | 依赖 300ms 草稿；未落盘的最后输入可能丢失（≤300ms） | 极小窗口 |
| 应用崩溃 | 重开 `select` 时读 localStorage，与库内不同 → `restored=true` | 见 §4 |
| 多窗口同时编辑 | 后保存者 `expected_revision` 过期 → `CONFLICT` | 见 §5 |
| 后端不可用 | 保留 draft，`saveState=failed`，可重试 | 不丢内容 |

## 4. 本地草稿恢复（已实现）

### 4.1 当前实现

```text
select(id) → notes_get 最新 note
  local = readLocalDraft(id)   // { title, content, at, revision? }
  differs = local 与 note 不同
  sameBaseline = local.revision === note.revision
  若 differs && (已有冲突 || sameBaseline):
      draft = local；restored=true；无冲突 → scheduleSave
      有冲突 → saveState=failed、conflict=true，等待用户
  若 differs && 无冲突 && !sameBaseline:
      localDraftOffer = { title, content, at }，编辑器显示库内内容，等待用户选择
  否则清理草稿
```

**已消除的风险**：旧版本文本不再以最新 revision 为基线自动保存；无 revision 的旧草稿也不会自动覆盖。

### 4.2 规则（已实现）

| 条件 | 处理 |
|---|---|
| 本地草稿与库内完全相同 | 清理草稿，直接使用库内 |
| 本地草稿 `revision` = 库内 revision | 自动恢复为 `restored`，排一次自动保存 |
| 本地草稿 `revision` < 库内 revision | **不自动保存**；显示 `localDraftOffer`，用户选择「覆盖保存 / 放弃本地修改」 |
| 本地草稿无 `revision`（旧结构） | 视为「无法证明基线」；若内容不同，进入用户选择，不自动覆盖 |
| 已有未解决冲突记录 | 保持 failed/conflict，等待用户 |

- 「覆盖保存」走 `restoreOfferedDraft()`：套用草稿并按当前 revision 保存（仍是普通 CAS，不是 force）。
- 「放弃本地修改」走 `discardOfferedDraft()`：清 localStorage 草稿并保留库内内容。
- 不新增自动合并算法；文本合并不可靠，宁可让用户选择。

## 5. 冲突处理契约

```text
后端：expected_revision 与库内不一致 → AppError::Conflict
前端：conflict=true；停止自动保存；保留 draft；saveFailures[id]=消息
用户：
  A. 覆盖保存 → retrySave(force=true) → expectedRevision=null, force=true
  B. 放弃本地修改 → reloadFromServer → notes_get；清本地草稿
  C. 继续编辑 → 仍保持 conflict，不自动保存（输入不隐藏入口）
```

- 冲突标记按笔记 ID 保存在模块级 `conflictNotes`，切走再切回仍保留。
- 不允许「重试」自动带 force；force 只能由用户明确点击「覆盖保存」。
- 冲突后列表项显示警告徽标；非当前笔记的失败也不能静默。

## 6. 保存状态机

```text
saved ──输入──► editing ──700ms/入队──► saving ──成功──► saved
                    │                      │
                    │                      └─失败──► failed（可重试）
                    └─冲突（从任意态）──────────────► failed + conflict
conflict ──覆盖成功──► saved
conflict ──放弃/重载──► saved
```

- `editing` 不写库；`saving` 禁止重复提交；`failed` 保留草稿；`conflict` 必须用户决策。
- 保存状态只反映当前 active；其他笔记失败进 `saveFailures` 列表徽标。

## 7. 测试要求

| 编号 | 场景 | 期望 |
|---|---|---|
| NA-01 | 700ms 内连续输入 | 只发一次保存，内容为最后输入 |
| NA-02 | 保存中再输入 | 串行两次，第二次基于新 revision |
| NA-03 | 保存失败 | draft 保留、failed、可重试成功 |
| NA-04 | 409 冲突 | 停止自动保存，force 成功，revision 递增 |
| NA-05 | 冲突后切走再切回 | 仍 conflict，不自动保存 |
| NA-06 | 崩溃草稿同 revision | 自动恢复并保存 |
| NA-07 | 崩溃草稿旧 revision | 不自动保存，显示草稿选择 |
| NA-08 | 无 revision 旧草稿 | 不自动覆盖，显示草稿选择 |
| NA-09 | 切换笔记 | 旧草稿落 localStorage，后台保存不丢 |
| NA-10 | Ctrl+S 无改动 | 不发请求 |
| NA-11 | 超长正文 | 后端拒绝，前端提示，不丢草稿 |
