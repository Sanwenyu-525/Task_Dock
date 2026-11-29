# 捕获测试规范（Capture Testing）

> 文档生命周期：Proposed（2026-11-29）｜实现状态：partial｜
> 最近基线：2026-11-29 `pnpm vitest run src/store/useCaptureStore.test.ts src/components/inbox`
> → 2 个文件、若干用例通过（总计 5 文件/57 例）；证据见
> `tmp/acceptance/collection-notes-docs-2026-11-29/baseline-tests.log`

## 1. 测试分层

| 层 | 工具 | 覆盖 | 不能证明 |
|---|---|---|---|
| Store 单测 | Vitest + mock bridge | 分页、代数、筛选、错误、lite 释放 | 真实 SQL/事务 |
| 组件测试 | Vitest + Testing Library | 空态、卡片、详情、回调、附件条 | 真实窗口布局/DPI |
| Rust 单测 | `cargo test quick_capture::` | 幂等、事务、建任务、附件归属、删除 | 前端交互 |
| IPC 合约 | Rust 测试/前端 mock 形状 | 参数 camelCase、返回字段 | 跨进程时序 |
| 运行态 | `pnpm tauri dev` + 真机 | 窗口唤起、快捷键、拖放、DPI | 安装包/升级 |
| 安装包 | 仅 Release 验收 | 签名/更新/卸载 | 开发阶段不冒充 |

## 2. 现有测试文件

```text
src/store/useCaptureStore.test.ts
src/components/inbox/CaptureInboxPanel.test.tsx
src/components/inbox/CaptureAttachmentStrip.test.tsx
src/store/useNotesStore.test.ts
src/components/notes/NotesPanel.test.tsx
```

Rust：`src-tauri/src/quick_capture/store.rs` 内 `mod tests`（提交幂等、任务、状态、附件归属等）；
`src-tauri/src/quick_capture/attachments.rs` 有附件校验/清理测试；`notes/store.rs` 有转换幂等测试。

## 3. 命令

```powershell
# 前端定向
pnpm vitest run src/store/useCaptureStore.test.ts src/components/inbox

# Rust 定向（cargo test 一次只接一个过滤串）
npm run cargo -- test quick_capture::store::tests
npm run cargo -- test quick_capture::attachments::tests

# 全量门禁（第二阶段收尾）
pnpm typecheck
pnpm build
```

- 不并行跑多个 `cargo test` 过滤串；不与其它 Agent 的 cargo 争用 target。
- 失败必须定位根因；不得删除/弱化断言来「通过」。

## 4. 必测场景（本次新增/变更）

| 编号 | 场景 | 层 | 期望 |
|---|---|---|---|
| CT-01 | `refreshAfterCreated` 收集箱可见 | Store | 调 `load()` 一次，不重复 load |
| CT-02 | 收集箱不可见、lite 未开 | Store | 只调 `refreshInboxCount()` |
| CT-03 | lite 已开 | Store | 调 `loadInboxLite()`，不拉完整列表 |
| CT-04 | 同一事件多次到达 | Store | 代数丢弃旧响应；不叠加监听 |
| CT-05 | 真实空库 | 组件 | 「还没有捕获记录」+ 快速记录 |
| CT-06 | 无未处理但有历史 | 组件 | 「没有未处理记录」+ 查看全部 |
| CT-07 | 类型无结果 | 组件 | 类型空态 + 查看全部类型 |
| CT-08 | 搜索无结果 | 组件 | 搜索空态 + 清除搜索 |
| CT-09 | 转任务成功 | 组件/Store | 原记录保留、Toast 有「查看任务」 |
| CT-10 | 重复转任务 | Rust | 不重复建任务，返回同 task_id |
| CT-11 | 重复转笔记 | Rust | `duplicate=true`，同 note |
| CT-12 | 重复提交 | Rust | `client_id` 唯一，不重复建任务 |
| CT-13 | 提交失败 | Rust/前端 | 整体回滚，草稿/附件保留 |
| CT-14 | 删除条目 | Rust | 附件行删除；文件提交后删；失败进孤儿 |
| CT-15 | 分页 hasMore | Store/Rust | limit+1 探测，offset 正确 |
| CT-16 | 类型/搜索组合 | Rust/组件 | 后端过滤；计数口径正确 |
| CT-17 | 附件预览越权路径 | Rust | 只接受附件 ID，拒绝路径 |
| CT-18 | 空正文 task | Rust | 校验失败，不落半条 |
| CT-19 | 全局搜索定位越页 | 组件 | 目标可见，总数不伪造 |
| CT-20 | 工作台捕获刷新 | 组件/运行态 | 计数/列表按可见性刷新 |

## 5. 证据标准

- 记录命令、工作目录、时间、退出码、日志路径、用例数；只写「已执行」不够。
- 组件测试不能替代真实窗口：DPI、拖放、快捷键、焦点、附件大图必须运行态证据。
- 历史通过结果不能当本轮通过；代码变更后重跑受影响定向测试。
- Rust 编译超时/被其它进程占用记为 `未取得结果` 或 `ENVIRONMENT BLOCKED`，不写通过。

## 6. 本轮基线（事实）

| 项 | 结果 | 证据 |
|---|---|---|
| 前端 5 文件/57 例 | 通过（2026-11-29 40.30s） | `baseline-tests.log` |
| Rust 笔记过滤串 | 编译超时，未取得 test result | `baseline-rust-notes.log` |
| Rust 双过滤串 | 参数错误（cargo 只接一个） | `baseline-rust.log` |
| 运行态 UI | 未执行 | 第二阶段补 |

## 7. 验收退出条件

- 定向 Vitest 全绿；`pnpm typecheck` 0 error；`pnpm build` 成功。
- Rust 受影响测试全绿；无法执行时明确 BLOCKED，不用其它层冒充。
- UI 运行态按 [ACCEPTANCE_MATRIX](ACCEPTANCE_MATRIX.md) 的窗口/DPI 清单留证。
- 文档同步：接口/状态/空态/测试矩阵变更回写对应文档。
