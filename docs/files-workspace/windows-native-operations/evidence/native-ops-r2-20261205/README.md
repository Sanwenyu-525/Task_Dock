# Windows 原生操作 R2 验收证据（2026-12-05）

本目录是 A1/A2 地址栏导航与终端启动的第二轮（R2）Dev 原生证据，独立于历史
`evidence/native-ops-20261205` 与 B1/B2 证据。原始汇总见 [summary.md](summary.md)，逐条日志见
[acceptance.log](acceptance.log) 与 [app.log](app.log)。

## 1. 结论

| 项 | 结果 | 说明 |
|---|---|---|
| 地址栏真实输入 / Ctrl+L 全选 | PASS | 真实 `.fw-path-input` 聚焦，选区 `0..120` |
| 不存在路径事务 | PASS | 保留输入、当前目录、标签、导航历史与回退禁用 |
| 合法特殊字符路径 | PASS | 中文、空格、`&`、`;`、反引号、`$(` 可导航 |
| 非法命令参数 | PASS | 拒绝且无新 shell 进程 |
| cmd 真实 CWD | PASS | 读取真实 PEB `CurrentDirectory`，目录一致 |
| powershell 真实 CWD | PASS | 同上 |
| pwsh 真实 CWD | PASS | 同上 |
| wt 真实 CWD | **BLOCKED** | 本机 `wt.exe` 返回 0 但无新 shell/窗口；详见 §3 |
| 空白处默认入口 | **BLOCKED** | 菜单可打开；默认 WT 优先在本机 no-op，无 CWD |
| 第二标签 / 切回第一标签 | PASS | 各自目录，不串目录 |
| 向右分割 / 第二窗格 / 第一窗格 | PASS | 各自目录，不串目录 |
| 亮色 / 暗色主题 | PASS | 截图见 `screenshots/` |
| 窄窗格 / 高 DPI 原生 | NOT_RUN | 未调整系统缩放与原生窗口尺寸，不冒充原生 |
| 运行期控制台 | PASS | pageErrors=0，consoleErrors=0 |

汇总：`PASS 17 / FAIL 2 / NOT_RUN 1`。失败两项均为 Windows Terminal 宿主环境阻塞，未记为通过。

## 2. 构建与源码范围

- HEAD：`155ea46e370998c0451773aa6d13b1f8d00e0c52`。
- 共享工作树本轮存在他人在途的 `src-tauri/src/navigation/favicon.rs` 未闭合、未跟踪
  `src-tauri/src/commands/novel_sources/`，直接 `cargo build` 无法编译。为避免覆盖他人改动，
  在隔离源码副本中把这两处恢复到 HEAD，叠加本轮的
  `src-tauri/src/commands/file_workspace.rs`、`src-tauri/src/file_workspace/paths.rs` 与
  `fs_probe_directory` 注册后编译。
- 运行二进制：`task-dock-r2b.exe`，SHA-256
  `A7B019A867DCBF53DC9AAF31FF8CFCB26C7BD08C5548B19AF8F4AFD8538C4273`，构建时间
  2026-12-05T10:47:02.179Z。正式 `task-dock.exe` 未替换。
- 前端：Vite `1420` 复用当前源码（`workspace.html`）。
- 隔离：`TASK_DOCK_DATA_DIR`、`WEBVIEW2_USER_DATA_FOLDER` 与夹具均在 `run-20261205-190055`。

## 3. WT 阻塞证据

本机 `wt.exe` 是 0 字节 AppExecutionAlias；显式 `wt -d <dir>` 返回 0，但 5 秒内没有新的
`WindowsTerminal.exe`、cmd/powershell/pwsh 进程或可见窗口。已有 `WindowsTerminal.exe -Embedding`
实例无子 shell。使用 `wt -w 0` 会短暂创建 pwsh，但立即退出；`-w 1`、`-w -1` 与直接启动包内
`WindowsTerminal.exe` 同样未留下可读取 CWD 的 shell。故 WT 项记 `BLOCKED`，不能以
`CreateProcess` 成功或 IPC 成功替代。空白处默认入口使用 WT 优先策略，同样无法取得 CWD。

## 4. 定向自动化与门禁

| 检查 | 命令 | 退出码 | 结果 |
|---|---|---|---|
| 地址栏/目录校验/B1 纯函数 | `npx vitest run src/lib/filesWorkspace/addressInput.test.ts src/lib/filesWorkspace/folderPicker.test.ts src/lib/filesWorkspace/pathCopyText.test.ts` | 0 | 3 文件 / 80 passed |
| 文件窗格组件 | `npx vitest run src/components/files/FilePane.addressBar.test.tsx src/components/files/FilePane.contextMenuClose.test.tsx src/components/files/FilePane.systemActions.test.tsx src/components/files/FilePane.browse.test.tsx` | 0 | 4 文件 / 66 passed |
| B2 Rust 定向 | `task_dock_lib-*.exe file_workspace::clipboard_export:: --test-threads=2` | 0 | 5 passed / 0 failed |
| TypeScript | `npm run typecheck` | 2 | 4 条错误，均在他人文件：`FilesWorkspacePanel.previewPane.test.tsx`（`FsEntry.path`、未使用 `targetB`）与 `GitRiskPanel.tsx`（`branch`/`commits`、`ShieldCheck`）；本任务文件无错误 |
| 样式守卫 | `npm run styles:guard -- --files src/components/files/files.css` | 1 | 报告 10 个间距、2 个字号、1 个圆角、1 个裸 z-index 新增字面值；均为共享文件既有/他人改动，本文追加的 `.fw-path-pop-pending` 全部使用 Token |
| 文档 | `npm run docs:check` | 0（report） | 19 broken links / 21 errors 为共享工作树既有；`evidence/native-ops-r2-20261205/README.md` 已创建，R2 三条链接不再报错 |

日志归档在 `checks/`。TypeScript 与样式退出码非 0 的原因是其他 Agent 的在途文件，不修改、不掩盖。

## 5. 证据索引

- 原始汇总：[summary.md](summary.md)
- 机器可读溯源：[provenance.json](provenance.json)
- 验收日志：[acceptance.log](acceptance.log)
- 应用日志：[app.log](app.log)
- 截图：`screenshots/01-workbench.png`、`02-open-dir.png`、`03-ctrl-l.png`、
  `04-missing-path.png`、`05-special-path.png`、`06-invalid-command.png`、
  `07-cmd-真实-CWD.png`、`08-powershell-真实-CWD.png`、`09-pwsh-真实-CWD.png`、
  `10-wt-真实-CWD.png`（阻塞）、`11-blank-terminal.png`（仅菜单）、`12-second-tab.png`、
  `15-split-pane.png`、`18-theme-light.png`、`19-theme-dark.png`。

## 6. 判定边界

- 本轮为隔离 Dev 实例；Release、正式安装包与真实用户剪贴板粘贴未执行。
- B1 本轮未覆盖真实系统剪贴板文本复制：验收时系统剪贴板被非文本内容占用，未获准覆盖，记
  `BLOCKED`；组件测试与纯函数测试不能替代原生。
- 不将本目录的 PASS 外推到其他机器；WT 需在可正常创建窗口的终端宿主中复验。
