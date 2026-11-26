# 17｜Agent 与外部接口接入规范

## 1. 目标
Agent、MCP、REST、CLI、文件导入和桌面 UI 共享同一小说领域业务规则。不同入口不得各自实现大纲、时间线或正文保存逻辑。

## 2. 现状边界
当前可见小说 Agent 适配器包含章节列表/读取、正文读取/更新、人物列表、世界观列表和章节引用列表等操作。故事企划、大纲、时间线、场景、伏笔和版本能力在接入前均视为未开放，不得提前暴露工具。

## 3. 接入层次
```text
CLI / MCP / REST / File Import / Tauri IPC
                 ↓
          Agent or IPC Adapter
                 ↓
          Novel Domain Use Case
                 ↓
        Shared Validation / Policy
                 ↓
              Repository
```
适配器负责协议映射、身份和权限上下文，不复制业务 SQL。

## 4. 权限
按操作分类：ProjectsRead、ProjectsWrite；删除、批量恢复、导出、全文分析等高风险操作可要求独立能力或二次确认。必须校验主体是否有权访问项目、项目类型、资源归属、归档状态、payload 上限、版本号和 request ID。

## 5. 并发与幂等
正文、企划、大纲和事件等高价值数据支持 revision/version 检查。写操作明确幂等策略。需要 request ID 的操作在 registry 和数据库层共同实现。版本冲突返回冲突，不得静默覆盖。批量写入使用单事务或定义明确部分成功语义。

## 6. 建议操作命名空间
以下只是未来命名建议，尚非已注册工具：
- `novel.story_brief.get/update`
- `novel.outline.list/create/update/reorder`
- `novel.plotline.list/create/update`
- `novel.timeline.event.list/get/create/update`
- `novel.timeline.relation.create/delete`
- `novel.scene.list/create/update/reorder`
- `novel.story_thread.list/create/update`
- `novel.revision.list/create/restore`
- `novel.review.issue.list/update`
- `novel.export.create/status`

上线前完成 schema、权限、资源作用域、错误码、并发和测试矩阵。

## 7. 上下文与隐私
Agent 默认读取摘要，不默认读取全书正文。正文按章节显式读取并遵循 payload 上限。日志不记录正文、密钥或完整私人资料。AI 内容标记为候选。Agent 不能绕过用户确认执行高风险恢复、删除或覆盖导出。

## 8. 验收
UI 与 Agent 使用同一领域用例；跨项目资源不可读写；归档拒绝写入；并发冲突不静默覆盖；写操作可审计和幂等；未注册能力无可调用入口。
