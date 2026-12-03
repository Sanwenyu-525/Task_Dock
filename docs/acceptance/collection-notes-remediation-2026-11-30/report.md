# 第二阶段整改报告（2026-11-30，工作区恢复后重建）

> 文档生命周期：Historical｜实现状态：已完成代码与定向自动化；运行态部分证据缺失。
> 说明：原报告所在 `docs` 工作树于 2026-12-01 被整体清空，恢复来源为
> `HEAD 17f3fd5`，该文件不在 HEAD。本文件按第二阶段会话、证据目录和当前源码重建，
> 只登记可核对事实；第三轮修复见 [第三阶段报告](../collection-notes-remediation-2026-12-01/report.md)。
> 不覆盖第一阶段 [报告](../collection-notes-docs-2026-11-29/report.md)。

## 1. 范围

第二阶段修复四项：

1. P1-01：主窗口与工作台同时监听 `quick-capture-created`，按 `task_id` 刷新任务，
   按收集箱可见性刷新列表/Lite/仅计数。
2. P1-02：全局搜索捕获结果与笔记来源可跳转到收集箱并定位；越页记录用
   `quick_capture_get` 补 `locateItem`。
3. P2-01：收集箱 UI 接入 `useLocale()`，补齐中英文文案。
4. P2-02：转任务/转笔记/转暂存成功 Toast 提供「查看」后续动作；原记录保留。

## 2. 实际改动文件

- `src/App.tsx`、`src/workbench/WorkbenchShell.tsx`
- `src/components/notes/NoteEditor.tsx`
- `src/components/inbox/CaptureInboxPanel.tsx`
- `src/store/useCaptureStore.ts`、`src/store/useGlobalSearchStore.ts`
- `src/locales/zh-CN/inbox.ts`、`src/locales/en-US/inbox.ts`
- 测试：`useGlobalSearchStore.test.ts`、`useCaptureStore.test.ts`、
  `CaptureInboxPanel.test.tsx`、`NoteEditor.test.tsx`、`WorkbenchShell.test.tsx`

## 3. 自动化结果（第二阶段，历史）

| 项 | 结果 | 证据 |
|---|---|---|
| 定向 Vitest 5 文件 | 126/126 通过 | `C:\taskdock-work\evidence\remediation-2026-11-30\vitest-targeted-final2.log` |
| `pnpm typecheck` | exit 0 | `...\typecheck-final2.log` |
| `pnpm build` | exit 0 | `...\build-final3.log` |
| 独立 Vite build | exit 0 | `...\vite-independent-final3.log` |
| `pnpm docs:check` | report mode exit 0；530 文件/1507 链接；4 个既有 component-library 断链 | `...\docs-check-final3.log` |
| `cargo check` | exit 101；29 errors 集中于他人 `project_workspace_window` | `...\cargo-check-final.log` |
| Rust 测试 | BLOCKED（同上） | — |

以上数字只属于第二阶段，不冒充第三轮结果。

## 4. 运行态证据

已保存于 `C:\taskdock-work\evidence\remediation-2026-11-30\ui\`：

- 收集箱 960/1200/1440/1536 宽度与「全部」4 条记录。
- 「未处理」0 条但有历史、搜索「桌面」、详情栏、转笔记 Toast、来源跳转高亮。
- 笔记 960/1200 编辑与阅读、搜索、长文滚动、自动保存。

未取得：图片附件实际预览/保存、转任务/转暂存真实 Toast、跨 WebView 捕获事件、
51 条分页、revision 冲突、来源删除 UI。均登记未验证，不伪造截图。

## 5. 遗留与保护

- 工作区存在其他 Agent 未提交修改；第二阶段未 commit。
- `docs/adr/0024-capture-attachment-backup.md` 仍为 Proposed，未实施迁移，
  附件备份不含原图/缩略图。
- 快速捕获窗口 `focus:false`，自动化绑定后无法输入，无法用它生成新图片附件证据。
- 第三轮将修复：全局定位 Token、converted 无效标记、越页 locateItem 计数、
  附件组件国际化、主窗口事件测试缺口。
