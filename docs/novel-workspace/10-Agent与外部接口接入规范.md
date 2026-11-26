# 10｜Agent / CLI / MCP / REST 接入规范

## 1. 架构原则

小说 Agent 接入复用公共 Agent Access Layer，不创建第二套小说 Agent 身份、权限、会话或审计系统。领域适配器位于 `src-tauri/src/agent_access/domains/novel.rs`；MCP 定义在 `domain_mcp.rs`；导入路径在 `domain_import.rs`；底层复用 `novel_workspace.rs` 和 `project_workspace.rs` 的领域函数。

## 2. 已观察到的 operation/tool

建库时检索到：
- `novel.chapter.list` → `taskdock_novel_list_chapters`
- `novel.chapter.get` → `taskdock_novel_get_chapter`
- `novel.chapter.content.read` → `taskdock_novel_get_chapter_content`
- `novel.chapter.content.update` → `taskdock_novel_update_chapter_content`
- `novel.character.list` → `taskdock_novel_list_characters`
- `novel.worldview.list` → `taskdock_novel_list_worldview`
- `novel.ref.list` → `taskdock_novel_list_entity_refs`

这不是完整能力矩阵。人物/关系/世界观/章节引用 CRUD 是否覆盖 CLI/MCP/REST/import，必须逐项审计 registry 和入口注册。

## 3. 统一写入要求

- Agent 身份来自 Agent Access principal。
- 资源授权限定到指定 project。
- 项目 kind 必须为 novel。
- 归档项目拒绝写入。
- 正文更新复用统一领域函数，不得自行 SQL。
- 写操作支持幂等请求/操作记录。
- 并发更新应使用 expectedRevision/更新时间前置条件；当前接口若不支持，明确登记缺口。
- 领域写入和 operation 提交标记应在同一事务。
- MCP/REST/CLI 错误语义一致，不泄露其他项目是否存在或其 ID。

## 4. 正文 Agent 写入协议

1. 读取目标章节并确认 projectId/chapterId。
2. 明确全量替换、追加或局部编辑语义。
3. 读取当前 revision/updatedAt。
4. 写入前检查授权和归档状态。
5. 要求 expectedRevision 或等价冲突保护。
6. 写入后回读确认。
7. 记录操作摘要，不记录完整正文。
8. 冲突返回 conflict，不覆盖 UI 新稿。

若当前接口缺 revision 前置条件，先补协议，不允许 Agent 用最后写入者胜出覆盖用户正文。

## 5. 禁止事项

- 不越过项目资源授权。
- 不跨项目引用章节/人物/设定。
- 不绕过领域服务写生产数据。
- 不未经授权导出整本小说。
- 不在日志/错误/trace 输出正文。
- 不把 planned AI 辅助声明为可调用。
- 不自动删除卷/章/人物等破坏性数据，除非有明确授权和二次确认。
