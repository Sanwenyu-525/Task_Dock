# Phase 0 Agent：将 Proposed 文档包安全接入 Task Dock 仓库

> 执行授权：用户明确要求“开始接入文档”后执行。
> 当前状态：Proposed / Not Run。
> 范围：只修改文档文件；严禁修改业务代码。

你负责把本包中的 Markdown 文档安全合并进 Task Dock 当前工作区，并更新文档索引。不得开始任何功能开发。

## 1. 开工调查

1. 读取根 `AGENTS.md`、`docs/README.md`、`docs/engineering/DOCUMENTATION_GOVERNANCE.md`。
2. 运行 `git status --short`。
3. 检查 `docs/README.md`、`docs/collection/README.md`、`docs/shelf/README.md`、`docs/notes/README.md` 的完整内容与 unstaged diff。
4. 检查本包每个目标路径是否已经存在；若存在，先对比内容和归属，不得覆盖。
5. 检查 `docs/adr/README.md` 最新 ADR 编号，但本阶段不创建 ADR。
6. 确认当前工作树是否有并行 Agent 正在修改这些文件。

## 2. 文件接入规则

- 将本包 `docs/collection/*.md`、`docs/shelf/*.md`、`docs/notes/*.md`、`docs/INDEX_INTEGRATION.md` 按原路径复制到仓库 `docs/`。
- 将本包 `agent-prompts/` 复制到仓库的独立提示词目录；若仓库已有同名目录，先检查并选择不冲突的专题子目录。
- 本包根 `README.md` 和 `SOURCE_AND_DECISIONS.md` 是交付包说明，不要覆盖仓库根 README。
- 只新增不存在的文件；任何目标已存在时先报告，不允许直接替换。
- 更新 `docs/README.md`、`docs/collection/README.md`、`docs/shelf/README.md`、`docs/notes/README.md` 时只追加链接和 Proposed 摘要，保留所有已有修改。
- 不将 Proposed 内容写成 Active 或 implemented。
- 不删除现有文档中“未实现”的事实描述。
- 不创建 ADR，不分配 ADR 编号。

## 3. 严格禁止

- 不修改 `src/`、`src-tauri/`、`scripts/`、package.json、数据库迁移或任何业务代码。
- 不运行自动格式化覆盖整份文档。
- 不执行 `git restore`、`git clean`、全局暂存或提交。
- 不覆盖其他 Agent 的未提交修改。
- 不把历史验收报告数字写成本轮测试结果。

## 4. 验证

1. 检查新增文档的内部相对链接。
2. 运行当前仓库支持的 `docs:check` / `docs:check:strict`，先核对 package.json 中真实脚本。
3. 若全局文档检查存在其他 Agent 的既有错误，列出具体路径，不要擅自修复无关文档。
4. 执行 `git diff --check`。
5. 最终 `git status --short`，确认只有预期文档新增/索引修改，没有业务代码变更。

## 5. 交付

报告：
- 新增文件列表；
- 修改的索引文件及 diff；
- Proposed 状态是否保持；
- 文档链接检查结果；
- docs check 命令、退出码和日志；
- `git diff --check` 结果；
- 未处理的既有错误；
- 最终 Git 状态。

本阶段结束后停止，等待用户批准后续业务开发。
