# Windows 原生操作 R2 Dev 验收（A1/A2）

- 时间：2026-12-05T11:03:02.516Z
- HEAD：`155ea46e370998c0451773aa6d13b1f8d00e0c52`
- EXE：`D:\Develop\task_dock\src-tauri\target\debug\task-dock-r2b.exe`
- EXE SHA-256：`A7B019A867DCBF53DC9AAF31FF8CFCB26C7BD08C5548B19AF8F4AFD8538C4273`
- EXE mtime：2026-12-05T10:47:02.179Z
- Vite：reused
- 隔离目录：`tmp\acceptance\files-workspace\native-ops-r2\run-20261205-190055`

结果：PASS 17 / FAIL 2 / NOT_RUN 1

| # | 断言 | 结果 | 详情 |
| - | ---- | ---- | ---- |
| 1 | 00 Dev 实例与隔离目录 | PASS | exe=D:\Develop\task_dock\src-tauri\target\debug\task-dock-r2b.exe sha=A7B019A867DCBF53 built=2026-12-05T10:47:02.179Z vite=reused run=tmp\acceptance\files-workspace\native-ops-r2\run-20261205-190055 |
| 2 | 01 工作台文件页 | PASS | http://localhost:1420/workspace.html |
| 3 | 02 输入路径对话框打开真实目录 | PASS | D:盘…fixtureswork dir 中文 & ; tick`$(x) |
| 4 | 03 Ctrl+L 聚焦并全选 | PASS | {"focused":true,"start":0,"end":120,"length":120} |
| 5 | 04 不存在路径不污染目录/历史且保留输入 | PASS | error=目录不存在或已被移动 retained=true tabSame=true entriesSame=true backDisabled=true crumb=D:盘…fixtureswork dir 中文 & ; tick`$(x) |
| 6 | 05 合法 & ; ` $( 路径可导航 | PASS | before=D:盘…fixtureswork dir 中文 & ; tick`$(x) after=D:盘…fixturessecond tab 空格 & |
| 7 | 06 非法命令参数被拒绝（无新进程） | PASS | error=不支持命令参数或 Shell 表达式，只接受 cmd / powershell / pwsh / wt matchingShells=0 |
| 8 | 07 cmd 真实 CWD（真实进程 cwd） | PASS | matched=168184:D:\Develop\task_dock\tmp\acceptance\files-workspace\native-ops-r2\run-20261205-190055\fixtures\work dir 中文 & ; tick`$(x)\ |
| 9 | 08 powershell 真实 CWD（真实进程 cwd） | PASS | matched=2404:D:\Develop\task_dock\tmp\acceptance\files-workspace\native-ops-r2\run-20261205-190055\fixtures\work dir 中文 & ; tick`$(x)\ |
| 10 | 09 pwsh 真实 CWD（真实进程 cwd） | PASS | matched=137508:D:\Develop\task_dock\tmp\acceptance\files-workspace\native-ops-r2\run-20261205-190055\fixtures\work dir 中文 & ; tick`$(x)\ |
| 11 | 10 wt 真实 CWD（真实进程 cwd） | FAIL | matched=无 |
| 12 | 11 空白处菜单打开当前目录终端 | FAIL | menu=true matched= |
| 13 | 12 新建标签打开第二目录 | PASS | tabs=2 crumb=D:盘…fixturessecond tab 空格 & |
| 14 | 13 第二标签终端 CWD（真实进程 cwd） | PASS | matched=126968:D:\Develop\task_dock\tmp\acceptance\files-workspace\native-ops-r2\run-20261205-190055\fixtures\second tab 空格 &\ |
| 15 | 14 切回第一标签终端 CWD（真实进程 cwd） | PASS | matched=131876:D:\Develop\task_dock\tmp\acceptance\files-workspace\native-ops-r2\run-20261205-190055\fixtures\work dir 中文 & ; tick`$(x)\ |
| 16 | 15 向右分割并打开第三目录 | PASS | panes=2 crumb=D:盘…fixturesthird pane 测试;$(y) |
| 17 | 16 第二窗格终端 CWD（真实进程 cwd） | PASS | matched=59308:D:\Develop\task_dock\tmp\acceptance\files-workspace\native-ops-r2\run-20261205-190055\fixtures\third pane 测试;$(y)\ |
| 18 | 17 第一窗格终端 CWD（真实进程 cwd） | PASS | matched=57584:D:\Develop\task_dock\tmp\acceptance\files-workspace\native-ops-r2\run-20261205-190055\fixtures\work dir 中文 & ; tick`$(x)\ |
| 19 | 18 亮/暗主题截图 | PASS | light=true dark=true |
| 20 | 19 窄窗格与高 DPI 原生截图 | NOT_RUN | 本轮未调整原生窗口尺寸/系统缩放；亮暗主题与多窗格截图已采集。响应式与 13/24 寸宽度由既有 UI 验收与组件测试覆盖，不冒充原生 |
| 21 | 20 运行期控制台 | PASS | pageErrors=0 consoleErrors=0 |

终端 cwd 证据：`scripts/native-proc-cwd.ps1` 读取真实 shell 进程 PEB 的 CurrentDirectory；不以 IPC 成功、进程存在或 Rust 参数单测代替。
