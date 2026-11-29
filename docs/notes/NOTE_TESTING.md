# 笔记测试规范（Notes Testing）

> 文档生命周期：Accepted（2026-11-29）｜实现状态：implemented（核心 store/组件测试已落地）｜
> 本轮结果：前端笔记定向 27 例通过；Rust `notes::store::tests` 被外部 clipboard 编译错误 BLOCKED，
> **未取得 test result**，不得写成通过。

## 1. 测试分层

| 层 | 工具 | 覆盖 | 不能证明 |
|---|---|---|---|
| Store 单测 | Vitest + mock bridge/invoke | 防抖、队列、revision、草稿、冲突、分页、新建一致性 | SQL/事务 |
| 组件测试 | Testing Library | 列表/搜索/筛选/编辑器/预览/空态 | 真实字体/DPI/长文滚动 |
| Rust 单测 | `cargo test notes::` | schema、CRUD、CAS、转换幂等、LIKE 转义、备份列 | 前端交互 |
| IPC 合约 | 前后端字段断言 | camelCase、返回结构 | 跨进程时序 |
| 运行态 | `pnpm tauri dev` | 字体、宽度、滚动、弹层、DPI | 安装包 |
| 移动端 | 真机同步 | note 字段映射/冲突 | 桌面关系语义 |

## 2. 现有测试文件

```text
src/store/useNotesStore.test.ts         16 例
src/components/notes/NotesPanel.test.tsx 6 例
src/components/notes/NoteEditor.test.tsx 5 例（新增）
```

Rust：`src-tauri/src/notes/store.rs::tests`（CRUD、revision、pin/favorite、长文、转换幂等、
LIKE 转义、模板非空等）。

## 3. 命令

```powershell
pnpm vitest run src/store/useNotesStore.test.ts src/components/notes
npm run cargo -- test notes::store::tests
pnpm typecheck
pnpm build
```

- `cargo test` 一次只接一个过滤串；编译超时/资源争用记 `未取得结果`，不伪造。
- 变更自动保存/草稿/冲突必须重跑对应 store 测试，不能只跑组件。

## 4. 必测场景

| 编号 | 场景 | 层 | 期望 |
|---|---|---|---|
| NT-01 | 700ms 防抖 | Store | 只发一次保存，最后内容 |
| NT-02 | 保存中再输入 | Store | 串行两次，revision 正确 |
| NT-03 | 保存失败 | Store | draft 保留、failed、重试成功 |
| NT-04 | revision 冲突 | Store/Rust | 停止自动保存，force 覆盖成功 |
| NT-05 | 冲突切走再回 | Store | 仍 conflict，不自动保存 |
| NT-06 | 草稿同 revision 恢复 | Store | 自动恢复并保存 |
| NT-07 | 草稿旧 revision 恢复 | Store | 不自动保存，显示草稿选择 |
| NT-08 | 旧格式草稿无 revision | Store | 不自动覆盖，进入选择 |
| NT-09 | 切换笔记 | Store | 本地草稿落盘，后台保存 |
| NT-10 | Ctrl+S 无改动 | Store | 不发请求 |
| NT-11 | 新建于搜索中 | Store/组件 | 清搜索、列表含新笔记 |
| NT-12 | 新建于收藏筛选 | Store/组件 | 复位 all、列表含新笔记 |
| NT-13 | 首屏分页 50 | Store/组件 | total/hasMore 正确 |
| NT-14 | loadMore | Store | offset 正确、无重复 |
| NT-15 | 搜索分页 | Store/Rust | 全库匹配、页间一致 |
| NT-16 | 收藏/置顶分页 | Store/Rust | 过滤 + 分页 |
| NT-17 | 搜索无结果 | 组件 | 专用空态 + 清除 |
| NT-18 | 全局定位越页 | Store/组件 | `locateItem` 高亮、不改 total/offset |
| NT-19 | Markdown 预览 | 组件 | 标题/列表/代码/引用/表格/链接正确 |
| NT-20 | 原始 HTML 注入 | 组件 | 转义为文本，不执行 |
| NT-21 | 远程图片语法 | 组件 | 不加载，显示链接/占位 |
| NT-22 | 来源捕获展示 | 组件 | 存在显示来源并可跳转；删除后定位失败（无独立文案） |
| NT-23 | MCP 更新无 revision | Rust | 拒绝/冲突，不覆盖 |
| NT-24 | 移动端 note patch | Rust | 不覆盖桌面关系字段 |

## 5. 证据标准

- 记录命令/目录/时间/退出码/日志/用例数；历史结果不冒充本轮。
- Rust 编译超时、cargo 参数错误分别记录，不能合并成「通过/失败」。
- UI 字体/宽度/滚动/DPI 必须运行态截图；jsdom 只证明逻辑。
- 文档同步：接口/字段/空态/行为变化回写对应文档与 [ACCEPTANCE_MATRIX](ACCEPTANCE_MATRIX.md)。

## 6. 本轮结果

| 项 | 结果 | 证据 |
|---|---|---|
| 前端笔记定向 27 例 | 通过（2026-11-29） | `phase2-notes-store.log`、`phase2-notes-panel.log`、`phase2-note-editor.log` |
| Rust notes 测试 | BLOCKED（外部 clipboard 编译错误） | 第二阶段报告 |
| 运行态 | 未执行 | 第二阶段报告 |
