# B2 系统剪贴板导出 Windows Dev 原生收口（2026-12-05）

- HEAD：`7aac124e74575fda0cbbd48582bb38a52a578e18`（工作树有未提交改动：true）
- EXE：`D:\Develop\task_dock\src-tauri\target\debug\task-dock.exe`
- EXE SHA-256：`36225838289641C21F2107229851FD97D150B4A8DC3CE3CDDF0935D69F82D022`
- 应用页面：http://localhost:1420/（Vite 1420）
- 隔离目录：`D:\Develop\task_dock\tmp\acceptance\files-workspace\b2-r2-20261205\run-20261205-172541`
- 剪贴板快照：`D:\Develop\task_dock\tmp\acceptance\files-workspace\b2-r2-20261205\run-20261205-172541\clipboard-snapshot.json`；测试后已尽力恢复（文本/文件列表；位图未覆盖）

结果：PASS 9 / FAIL 0 / NOT_RUN 4

| # | 断言 | 结果 | 详情 |
| - | ---- | ---- | ---- |
| 1 | 01 单文件导出（真实 IPC + CF_HDROP） | PASS | ipc={"status":"written","copied":1,"requested":1} cf_hdrop=true files=["D:\\Develop\\task_dock\\tmp\\acceptance\\files-workspace\\b2-r2-20261205\\run-20261205-172541\\fixtures\\单文件 说明.txt"] seq=4488 |
| 2 | 02 多文件导出（顺序保持、去重） | PASS | ipc={"status":"written","copied":2,"requested":2} files=["D:\\Develop\\task_dock\\tmp\\acceptance\\files-workspace\\b2-r2-20261205\\run-20261205-172541\\fixtures\\multi-a.txt","D:\\Develop\\task_dock\\tmp\\acceptance\\files-workspace\\b2-r2-20261205\\run-20261205-172541\\fixtures\\多文件 B.md"] |
| 3 | 03 文件夹导出 | PASS | ipc={"status":"written","copied":1,"requested":1} files=["D:\\Develop\\task_dock\\tmp\\acceptance\\files-workspace\\b2-r2-20261205\\run-20261205-172541\\fixtures\\资料文件夹"] |
| 4 | 04 Explorer Ctrl+V 得到真实文件对象 | PASS | export={"status":"written","copied":2,"requested":2} paste={"copied":["multi-a.txt","多文件 B.md"],"match":true,"shot":"D:\\Develop\\task_dock\\tmp\\acceptance\\files-workspace\\b2-r2-20261205\\run-20261205-172541\\screenshots\\04-explorer-paste.png"} |
| 5 | 05 路径失效拒绝且不改写剪贴板 | PASS | ipc={"status":"unavailablePath"} seq 4506->4506 |
| 6 | 06 受保护目录拒绝（含父目录规则） | PASS | ipc={"status":"protectedPath"} seq 4506->4506 |
| 7 | 07 剪贴板被占用 → writeFailed 且不改写 | NOT_RUN | 外部 OpenClipboard 未能阻止写入（Win11 剪贴板允许并发打开，实际 {"status":"written","copied":1,"requested":1}）；占用→writeFailed 由 Rust 单测覆盖，不冒充原生通过 |
| 8 | 08 剪贴板序列号变化 → 取消写入 | NOT_RUN | 未在探测窗口内命中序列变化（实际 {"status":"writeFailed"}）；平台守卫语义由 Rust 单测与既有 clipboard 用例覆盖，不冒充原生通过 |
| 9 | 09 调用方超时 + 超时后不启动第二个任务 | PASS | timeout after 6024ms；第二次请求={"status":"busy"} |
| 10 | 10 原生工作返回后执行槽释放 | PASS | probe={"status":"empty"} |
| 11 | 11 部分路径失效（部分成功语义） | NOT_RUN | validate 与 CF_HDROP 写入在同一原生任务内，外部删除无法稳定落在窗口内；部分成功由 Rust 单测 written.copied<requested 覆盖，不冒充原生通过 |
| 12 | 12 非 Windows 隐藏入口 | NOT_RUN | Windows 宿主无法原生验证；由 FilePane 组件用例与 platform::supports_file_export 单测覆盖 |
| 13 | 13 运行期控制台 | PASS | pageErrors=0 consoleErrors=0 |

运行期控制台：pageErrors=0 consoleErrors=0