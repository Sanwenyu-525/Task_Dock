# B2 系统剪贴板文件导出 — Windows Dev 收口证据（2026-12-05）

本轮只收口 `FW-CLIP-002` 的单任务执行槽、调用方截止时间与状态分档，以及 A1 地址栏盘符边界回归；
不重写 `clipboard platform`，不新增 Feature ID，不改功能台账状态枚举。

## 1. 来源与构建

- HEAD：`7aac124e74575fda0cbbd48582bb38a52a578e18`，工作树含其他 Agent 未提交改动（`dirty=true`）。
- 构建：`npm run cargo -- build --bin task-dock`（`cargo-build-dev.log`，13m03s，exit 0，100 条既有 warning）。
- 运行二进制：脚本把 `src-tauri/target/debug/task-dock.exe` **复制**到本轮目录后启动，避免共享 `target`
  被其他构建替换。SHA-256 `36225838289641C21F2107229851FD97D150B4A8DC3CE3CDDF0935D69F82D022`。
- 页面来源：Vite `1420`（`http://localhost:1420`），CDP 端口 18240。
- 隔离：`TASK_DOCK_DATA_DIR`、`WEBVIEW2_USER_DATA_FOLDER`、夹具与粘贴目标均在本轮 `run-*` 目录。

## 2. 真实链路

Playwright 通过 CDP 附加到运行中的 Tauri WebView2，用 `window.__TAURI_INTERNALS__.invoke` 调用真实
命令 `fs_copy_paths_to_system_clipboard`；剪贴板由 PowerShell 读取真实 CF_HDROP（格式 15 可用性、
`GetClipboardSequenceNumber`、`Get-Clipboard -Format FileDropList`）；Explorer 粘贴使用真实窗口
（Shell COM 定位窗口 → `SetForegroundWindow` → `Ctrl+V`），落盘后核对文件名与字节数。

脚本：`scripts/acceptance-files-b2-final.mjs`。汇总：`native-summary.md` / `native-results.json`。

## 3. 结果（最终一轮 `run-20261205-172745`）

`PASS 10 / FAIL 0 / NOT_RUN 3`：

| # | 断言 | 结果 | 关键读数 |
|---|---|---|---|
| 01 | 单文件（真实 IPC + CF_HDROP） | PASS | `written{copied:1,requested:1}`；CF_HDROP 可用；1 项 |
| 02 | 多文件顺序 + 去重 | PASS | `copied:2,requested:2`；顺序 `multi-a.txt` → `多文件 B.md` |
| 03 | 文件夹 | PASS | `copied:1`；CF_HDROP 为该文件夹 |
| 04 | Explorer Ctrl+V 真实粘贴 | PASS | 2 个文件落盘，文件名与大小一致 |
| 05 | 路径失效 | PASS | `unavailablePath`；序列号前后不变（未触达平台） |
| 06 | 受保护目录（应用数据目录） | PASS | `protectedPath`；序列号前后不变 |
| 07 | 并发占用 → `writeFailed` | NOT_RUN | 3 次并发 `Set-Clipboard` 未命中；Win11 允许并发 `OpenClipboard`，见 §4 |
| 08 | 序列号变化 → `changed` | PASS | `changed`；未覆盖外部新内容 |
| 09 | 调用方超时 + 不重复启动 | PASS | 6015ms 返回 `timeout`；第二次请求 `busy` |
| 10 | 原生工作返回后槽释放 | PASS | 轮询探测得到 `empty`（约 26s 后 UNC 探测返回） |
| 11 | 部分成功（copied < requested） | NOT_RUN | 校验与写入同任务，外部删除无法稳定落在窗口内；Rust 单测覆盖 |
| 12 | 非 Windows 隐藏入口 | NOT_RUN | Windows 宿主无法原生验证；组件用例与 `supports_file_export` 覆盖 |
| 13 | 运行期控制台 | PASS | pageErrors=0 / consoleErrors=0 |

截图见 `screenshots/`（01/02/03/04/05/06/08/09）。

## 4. `writeFailed` 的原生观察与边界

- 本轮并发改写未稳定命中 `writeFailed`：Windows 11 的剪贴板服务允许其他进程在
  `OpenClipboard` 持锁期间继续写入，外部“占用”无法作为确定性开关。
- 前一轮（`tmp/acceptance/.../run-20261205-172541`）在同样并发改写场景下实际返回过
  `writeFailed`，说明平台写入冲突确实映射到该状态，但该结果不可重复，因此**不记为原生 PASS**。
- `Err / Unverifiable / 未写出任何文件对象 → writeFailed` 由 Rust 单测覆盖（见测试矩阵 §33）。

## 5. 剪贴板影响声明（必须保留）

- **第一轮（17:19）快照实现有编码缺陷**：PowerShell 输出使用 OEM 代码页、Node 按 UTF-8 解码，
  快照文本变成乱码，恢复时又把乱码写回，用户原有剪贴板文本因此损坏且**无法完整恢复**。
  本轮已在脚本中改为 `[Console]::OutputEncoding = UTF8` + 文本单独以 UTF-8 文件落盘，
  最终一轮 `clipboard restore code=0`（文本长度与快照一致），后续不会再有该问题。
- 之后各轮测试前把剪贴板置为空文本，测试结束时恢复为空文本；未再占用用户原有内容。
- 原文本内容（含 `ProjectWorkspace`、`workspace_task_link_add_tx` 等片段的施工说明）未能还原，
  如需继续使用请重新复制来源文档。

## 6. 未覆盖

- Release 构建、安装包、签名。
- 真实不可达网络共享的完整超时链路（本轮仅用 `\\192.0.2.1` 探测到 `timeout`，未等待其最终错误态）。
- 多显示器 / 125%–200% DPI 下的菜单与 toast 视觉。
- 非 Windows 宿主的真实运行（只有组件级与后端能力标记）。
