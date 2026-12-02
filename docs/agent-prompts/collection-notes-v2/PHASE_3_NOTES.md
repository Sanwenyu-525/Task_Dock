# Phase 3 Agent：笔记分类、标签、来源追加与暂存引用

> 执行授权：仅在用户明确批准实施后执行。
> 当前状态：Proposed / Not Run。

负责实现：
- `docs/notes/CATEGORIES_AND_TAGS.md`
- `docs/notes/SHELF_REFERENCES.md`
- `docs/collection/CAPTURE_TO_NOTE_APPEND.md`

## 1. 开工调查

重新核对：
- `NotesPanel.tsx`
- `NoteEditor.tsx`
- `useNotesStore.ts`
- `src-tauri/src/notes/store.rs`
- `src-tauri/src/notes/schema.rs`
- `src-tauri/src/notes/mod.rs`
- `src-tauri/src/quick_capture/store.rs`
- Shelf item 查询/详情/定位入口
- mobile sync / MCP note tools
- Notes tests / Git diff

## 2. 笔记分类与标签

- 一篇 Note 一个 nullable category_id。
- 分类无层级；未分类是 NULL 语义。
- 标签多对多。
- category/tag metadata 不递增正文 revision。
- 列表查询不做 N+1。
- 分类/标签过滤与全文搜索组合。
- 首期不改移动端同步协议、不扩展 MCP 权限。

## 3. 捕获追加

- 新增 `note_capture_sources`。
- 回填现有 `source_capture_id` 关系。
- 保留 `source_capture_id` 兼容字段。
- 追加 API 必须带 expected_revision。
- 正文追加和来源关系同一事务。
- 唯一关系保证重复追加幂等。
- 来源捕获删除后保留弱引用并显示失效。
- NoteEditor 追加前 flushSave，追加后 reload；不能让旧 draft 覆盖新正文。

## 4. Shelf 引用

- 新增 `note_shelf_links`。
- note_id 强引用，shelf_item_id 弱引用。
- 只存 shelf item ID，不存路径/文件字节。
- Shelf item 进入回收站后显示失效；撤销后重新解析。
- 删除 Note 不删除 Shelf item。
- 不向 MCP/mobile 自动暴露。

## 5. 禁止项

- 不把 source_capture_id 改成 JSON 数组。
- 不把 workspace_id 解释为 project_id。
- 不将 Shelf item 当成笔记附件复制。
- 不让 metadata 修改正文 revision。
- 不通过普通 notes_update 拼接正文绕过 CAS。
- 不扩大 Agent 对私人笔记/文件的访问权限。

## 6. 测试

覆盖分类/标签 CRUD、唯一、删除和过滤；正文 revision 不受 metadata 操作影响；append 幂等、revision 冲突、超限和事务回滚；Shelf link 的软删除/撤销/永久清理；mobile patch 不清空；MCP 权限不扩大；自动保存/本地草稿/冲突处理不回归。

## 7. 交付

提交实际文件、migration/backup 依赖清单、测试证据、未验证项和 Git 状态。不得修改共享 bridge/migration/backup registry，交由主 Agent 集成。
