# Windows 原生操作 Dev 验收（A1/A2）

- 时间：2026-12-05T03:35:45.589Z
- HEAD：`61c5aa153b7c4aaa73557b0e9d5f289d136ddbc5`
- EXE：`D:\Develop\task_dock\src-tauri\target\debug\task-dock.exe`
- EXE SHA-256：`B99AA78F7EB058110184136EE659938D5C5C3B2EFE155F01DB26924FE79E15BC`
- Vite：http://localhost:1420/（reused）
- 隔离目录：`D:\Develop\task_dock\tmp\acceptance\files-workspace\native-ops-20261205\run-20261205-113453`

结果：PASS 12 / FAIL 0 / NOT_RUN 2

| # | 断言 | 结果 | 详情 |
| - | ---- | ---- | ---- |
| 1 | 01 IPC 注入 | PASS | invoke=true url=http://localhost:1420/ |
| 2 | 02 未知终端类型被拒绝 | PASS | 拒绝：invalid args `terminalKind` for command `fs_open_terminal`: unknown variant `bash`, expected one of `cmd`, `powershell`, `pwsh`, `wt`；子进程=0 |
| 3 | 03 CMD 启动（窗口/cwd 另记 NOT_RUN） | PASS | IPC 成功；未观测到独立进程（默认终端宿主承接） |
| 4 | 04 Windows PowerShell | PASS | 启动成功；子进程 powershell.exe#76788（部分终端由宿主承接，标题不作为工作目录证据） |
| 5 | 05 PowerShell 7 | PASS | 启动成功；子进程 pwsh.exe#157304（部分终端由宿主承接，标题不作为工作目录证据） |
| 6 | 06 Windows Terminal（显式，不回退） | PASS | IPC 成功；未观测到独立进程（默认终端宿主承接） |
| 7 | 07 默认入口（WT 优先/CMD 回退） | PASS | IPC 成功；未观测到独立进程（默认终端宿主承接） |
| 8 | 08 受保护目录被拒绝 | PASS | 拒绝：不允许操作 TaskDock 数据目录内部: D:\Develop\task_dock\tmp\acceptance\files-workspace\native-ops-20261205\run-20261205-113453\data；子进程=0 |
| 9 | 09 不存在的路径被拒绝 | PASS | 拒绝：本地文件或目录不存在或已被移动；子进程=0 |
| 10 | 10 文件目标可启动终端（父目录映射由单测覆盖） | PASS | 子进程 powershell.exe#138932 |
| 11 | 10b 终端窗口与工作目录的原生证据 | NOT_RUN | Windows 11 默认终端把 conhost / Windows Terminal 交接给既有宿主：cmd/wt 无独立子进程、也不向内层进程暴露主窗口标题。cwd 由 Rust 单测（terminal_working_dir / terminal_plan 参数）覆盖，不冒充原生证据 |
| 12 | 11 工作台文件页可打开 | PASS | http://localhost:1420/workspace.html |
| 13 | UI-01..05 地址栏与空白处交互 | NOT_RUN | 工作台文件页无已打开目录（需系统文件夹对话框）；交互契约由 FilePane.addressBar.test.tsx 13 用例覆盖 |
| 14 | 12 运行期控制台 | PASS | pageErrors=0 consoleErrors=0 |

未验证：Release；多显示器/高 DPI；工作台页面在无项目上下文下的极端窄窗格。
