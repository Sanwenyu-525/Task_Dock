# Agent 00：Windows 能力文档并入与 Feature 台账校准

你负责 Task Dock Windows 文件系统与 Shell
规范的文档集成。只修改文档，不修改业务源码。

## 目标

将 `TaskDock-Windows-FileSystem-Shell-Docs` 中的文档合并到仓库：

`docs/files-workspace/windows-integration/`

## 开工前调查

1.  读取 `docs/files-workspace/00-总览与开发路线图.md`。
2.  读取现有
    `docs/architecture/files-workspace.md`、`docs/features/files-workspace.md`、`docs/testing/files-workspace.md`、`docs/acceptance/files-workspace.md`。
3.  检查 `scripts/docs-check.mjs` 对
    Markdown、索引、frontmatter、链接的约束。
4.  搜索所有
    `FW-SYS-001`、`FW-SYS-002`、`FW-ARCHIVE-001`，确认是否有更新版本。
5.  检查新提议 ID 是否与现有 ID 冲突。

## 必须执行

-   保留现有 Feature ID。
-   新增 ID 先审查冲突，再正式登记。
-   修正 `FW-SYS-002` 对已实现入口的过时描述，但不能将整项直接标 PASS。
-   `FW-SYS-001` 继续区分源码实现、历史 Dev 验收和当前 Release 验收。
-   `FW-ARCHIVE-001` 沿用原编号。
-   在总路线图中增加本规范索引。
-   更新文档交叉引用。
-   保留历史验收记录，不篡改日期和结果。
-   只合并一次，避免形成两份互相冲突的总规范。

## 禁止

-   不修改业务代码。
-   不修改历史测试结果。
-   不把历史 PASS 写成当前 HEAD PASS。
-   不自行扩大功能范围。
-   不删除现有文档。

## 验收

执行
`npm run docs:check`。若失败，修复本次文档引入的问题，不得跳过检查。

交付： 1. 修改文件清单。 2. 新增文档路径。 3. Feature ID 冲突检查结果。
4. docs:check 完整命令和结果。 5. 未解决问题。
