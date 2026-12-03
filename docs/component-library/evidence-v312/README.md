# V3.1.2 验证证据

> Git HEAD：`a7bb667de6e718e14160b926fc75d635fe6c8bf3`（执行时）
> 执行时间：2026-12-01 21:20–21:28（Asia/Shanghai）
> 工作区：`main`，存在其他 Agent 未提交改动
> 说明：本目录保存 V3.1.2 本轮原始输出；`evidence-v31/` 为 V3.1.1 历史证据。

## 1. 结果矩阵

| # | 命令 | 退出码 | 结果 | 未覆盖/备注 |
|---|---|---|---|---|
| 1 | `npx tsc --noEmit`（21:49:56 复跑） | 2 | 3 个错误全部属于其他 Agent 未提交改动：`NavIcons.test.tsx(49,46)`、`NovelOverviewSummary.tsx(246,10)`、`ProjectWorkspacePanel.tsx(770,13)` | 本任务文件 0 类型错误；错误集合随并发编辑波动（此前一次运行 13 个错误，同样全部在其他 Agent 文件） |
| 2 | `npx vitest run src/components/component-library src/lib/componentLibrary` | 0 | 19 files / 124 tests passed | 含 38 组件 / 135 场景回归；`scenario-smoke.json` 见本目录 |
| 3 | `npx vitest run src/components/shelf` | 0 | 15 files / 186 tests passed | Shelf 生产回归；隔离专项与项目切换在组件库测试集中 |
| 4 | `node scripts/component-manifest.mjs --check` | 0 | 已同步：689 资产 / 689 React / 9 样式 / 361 Token | 资产数随并发 Agent 新增公开图标变化，以当前实际 Manifest 为准 |
| 5 | `node scripts/component-discovery.mjs` | 0 | 623 文件 / 689 组件 / 31 公开组件 / 73 Hook | 该脚本无 `--check` 参数，仅输出发现结果 |
| 6 | `cargo check --lib --manifest-path src-tauri/Cargo.toml` | 0 | Finished（仅既有 warnings） | 生产代码可编译 |
| 7 | `cargo test component_library --lib --manifest-path src-tauri/Cargo.toml` | -1073741511 | `ENVIRONMENT BLOCKED`：测试二进制启动失败 `0xc0000139 STATUS_ENTRYPOINT_NOT_FOUND` | 编译完成但 exe 无法启动；分别尝试默认 target、独立 target-v312-test 与直接运行 exe，均失败。未修改其他模块测试 |
| 7b | `cargo check --lib --tests --manifest-path src-tauri/Cargo.toml` | 0（首次）/ 101（复跑） | 首次 Finished；复跑被其他 Agent 的 `BackfillDigest` 测试代码错误阻断 | 本任务 Rust 测试代码未报错；并发模块改动不属于本轮 |
| 8 | `node scripts/cl-v312-performance.mjs`（由 `cl-v31-performance.mjs` 复制并把输出改到本目录） | 0 | `failures: []` | 见 `performance.json` / `performance.log` |
| 9 | `node scripts/cl-v312-screenshots.mjs`（同上） | 0 | `captured: 35`, `failures: []` | 1440/1280/1024/760；见 `screenshots/` |
| 10 | `node scripts/docs-check.mjs --docs docs/component-library` | 0（report） | 新文档无断链；17 个历史断链全部来自 13 历史报告 | 按要求不改写 13/14 历史报告 |
| 11 | Tauri 原生窗口 1440/1280/1024/760 | — | `ENVIRONMENT BLOCKED` | lib test 二进制无法启动；未启动原生桌面实例，未用浏览器截图冒充原生验证 |

## 2. 专项测试明细

- `ShelfPanelAdapter.isolation.test.tsx`：8 用例，覆盖空态/填充态、图片卡片与灯箱、拖出、Ctrl+V、全局定位、批量关联/标签/重复检测、批量复制/移动/目标投递、卸载与真实 Store 并发变化；生产业务 IPC 零调用。
- `ComponentLibraryPanel.projectSwitch.test.tsx`：5 用例，覆盖 A→B→A、加载中切换、扫描中切换、源被删除、新项目源列表失败。
- `scanner.test.ts`：12 用例，含 Worker 解析取消、解析异常、TypeScript 加载失败、commit 开始后不取消、预算 partial。
- `scanWorkerClient.test.ts`：4 用例，覆盖 parse/result、cancel + terminate、Worker error、无 Worker 拒绝回退。
- `previewIdentity.test.ts` / `previewRegistry.test.ts`：稳定 ID 唯一、重复 ID 构建失败、同名不同路径独立注册、38 组件 / 135 场景。
- Rust 新增用例（已编写，未执行）：`commit_rejects_unknown_cross_source_and_finished_tasks`、`stale_scan_tasks_are_pruned_and_marked_finished`、`scan_cancel_protocol_and_commit_race_are_explicit`（更新）、`prepare_scan_uses_stable_task_id`（更新）。

## 3. 历史证据保护

- `docs/component-library/evidence-v31/scenario-smoke.json` 已恢复为 V3.1.1 口径：`checked=123`、`components=32`。
- 本轮场景回归输出改为 `docs/component-library/evidence-v312/scenario-smoke.json`（`checked=135`、`components=38`），不再覆盖历史目录。
- 13/14 报告内容未修改。

## 4. 未执行与限制

- Rust `component_library` 测试因测试二进制 `STATUS_ENTRYPOINT_NOT_FOUND` 无法启动（环境阻断），不能声称通过。
- Tauri 原生窗口多宽度验证未执行；浏览器同源截图与自动化测试不能替代原生验证。
- Release 构建、全量 `cargo test`、真实第三方 Storybook 未在本轮执行。
- `npx tsc --noEmit` 被其他 Agent 的 `NavIcons.test.tsx` 未使用变量阻断；本任务范围内无类型错误。
