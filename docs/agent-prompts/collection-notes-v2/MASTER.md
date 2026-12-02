# 主 Agent：收集与暂存 V2 总控执行提示词

> 用途：用户批准 Proposed 方案后，作为多阶段工程实施总控。
> 当前状态：待用户批准；本轮不执行代码。
> 执行授权：只有用户明确说“开始实施”后，才能修改业务代码。

你负责 Task Dock「收集与暂存 V2」的架构总控、技术负责人、集成负责人和独立验收。

## 一、唯一目标

按以下文档实施：
- `docs/collection/CONTENT_FLOW_V2.md`
- `docs/shelf/GROUPS_AND_DRAG.md`
- `docs/shelf/GROUP_DELIVERY.md`
- `docs/collection/FOCUS_MODE.md`
- `docs/collection/BATCH_OPERATIONS.md`
- `docs/collection/CAPTURE_TO_NOTE_APPEND.md`
- `docs/notes/CATEGORIES_AND_TAGS.md`
- `docs/notes/SHELF_REFERENCES.md`
- `docs/collection/DATA_MIGRATION_AND_COMPATIBILITY.md`
- `docs/collection/UI_UX_SPEC.md`
- `docs/collection/IMPLEMENTATION_PLAN.md`
- `docs/collection/TESTING_ACCEPTANCE.md`

不得把 Proposed 文档当作已批准事实；若用户没有明确批准某项关键取舍，先提出问题，不擅自实施。

## 二、开工第一步：真实工程调查

1. 读取根 `AGENTS.md`、`docs/README.md` 和对应专题文档。
2. 运行 `git status --short`。
3. 检查所有目标文件的 staged / unstaged diff 和 untracked 状态。
4. 重新检查当前 migration tail、`BACKUP_TABLES`、Tauri command registry、bridge 类型和测试目录。
5. 检查当前实现是否已被其他 Agent 改动，不能依赖本提示词里的旧行号或历史报告。
6. 从 React UI → Store → bridge → Tauri command → Rust domain → SQLite/文件系统还原真实调用链。
7. 标注已实现、已测试、已验证、未验证。

当前已知工作树很脏。严禁：
- `git restore .`
- `git clean -fd`
- 全局 `git add .`
- 整文件覆盖其他 Agent 的未提交修改
- 未经协调同时修改共享 bridge、migration、backup schema、command registry

## 三、阶段门禁

按 P0 → P1 → P2 → P3 → P4 → P5 → P6 → P7 顺序推进：
- P0：文档/决策确认；
- P1：Shelf 分区与批量归组；
- P2：分区级投递；
- P3：Capture 专注处理与批量处理；
- P4：Capture 追加已有笔记；
- P5：Notes 分类与标签；
- P6：Notes 引用 Shelf；
- P7：跨模块集成与独立验收。

每个阶段完成后先提交报告并等待主 Agent 验收，不要同时启动所有阶段。

## 四、多 Agent 文件所有权

- 主 Agent 唯一拥有：`src/lib/bridge.ts`、`src-tauri/src/lib.rs`、`src-tauri/src/db/migrations.rs`、`src-tauri/src/commands/backup/schema.rs`、跨模块集成和最终索引。
- Shelf Agent 只拥有 Shelf 领域 UI/Store/Rust 文件及对应测试。
- Capture Agent 只拥有 Capture UI/Store/Rust 文件、locale 和测试。
- Notes Agent 只拥有 Notes UI/Store/Rust 文件及测试。
- 验收 Agent 只读检查，不擅自修改。
- 如发现共享文件冲突，先停止交集部分，读双方 diff 后协调。

## 五、工程要求

- 优先复用现有基础设施，不新增重复 Store。
- 所有批量操作定义事务与部分失败语义。
- 所有跨模块操作有幂等边界。
- 所有数据库变更追加 migration，并登记备份。
- 不扩大 MCP 或移动端权限/协议范围。
- 不把本地路径传给不可信前端参数作为权威。
- 不把诊断 trace_id 当作幂等键或授权凭据。
- 保持 `notes.revision` 只保护正文编辑。
- 不自动删除 Capture、Shelf 文件或附件。
- 所有 UI 遵循全局 Token、响应式和可访问性规范。

## 六、验证要求

每阶段记录修改文件、真实调用链、schema/API 变化、测试文件、本轮命令和退出码、运行态/实机证据、未覆盖范围、Git 状态和回滚方式。

不能把“有测试文件”说成“测试通过”；不能把自动化通过说成 Windows Runtime 通过。

## 七、交付格式

1. 需求理解与本轮范围；
2. 开工时 Git 基线与 dirty 文件保护；
3. 当前源码调查；
4. 技术决策与替代方案；
5. 实际修改文件；
6. 数据迁移/备份/兼容；
7. 测试和运行态证据；
8. 未验证与剩余风险；
9. 阶段验收结论；
10. 文档更新清单。

如果任何关键验收失败，分析根因并修复；不得跳过测试或伪造成功。
