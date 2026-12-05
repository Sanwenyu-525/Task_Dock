# Phase 1 最终独立验收（Windows Dev 原生）

- 时间：2026-12-05T02:42:53.958Z
- 分支/HEAD：`b74d908701821bbe6ffc23c6c23f6192e5d711a7`（ahead 14）
- 源码范围指纹（SHA-256）：`DC42091A6149D30615A19BAFF4A6AF2BBA45E7B56003C96CE2F421147E1CE0D4`（140 个文件）
- 构建命令：`cd src-tauri && cargo build --bin task-dock（profile=debug / cfg(dev) → Vite 1420）`
- 实际启动 EXE：`D:\Develop\task_dock\src-tauri\target\debug\task-dock.exe`
- EXE SHA-256：`34A79CC3793A6F070DDCA6A4FB7924A02B70060DC51929BCF3AE9CB8A789FF91`
- Vite：http://localhost:1420/（复用已有监听）
- 工作区脏文件：92（其他会话未提交改动，不属本轮交付）

结果：PASS 12 / FAIL 0 / NOT_RUN 2（共 14 项）

| # | 断言 | 结果 | 详情 | 截图 |
| - | ---- | ---- | ---- | ---- |
| 1 | 01 IPC 真实注入 | PASS | invoke=true metadata=true url=http://localhost:1420/ | screenshots/01-ipc.png |
| 2 | 02 WebView2 加载当前 Vite 1420 | PASS | 实际 URL=http://localhost:1420/（Vite reused） | - |
| 3 | 03 Known Folders | PASS | count=8 available=8 first=D:\one drive\OneDrive\桌面 | - |
| 4 | 04 fs_places 消费统一卷目录 | PASS | places=10 volumes=2 partial=0 kinds=fixed | - |
| 5 | 05 fs_volume_catalog_get 契约 | PASS | items=5 ready=5 partial=false capturedAt=1796438569982 | screenshots/05-catalog.png |
| 6 | 06 get(false) 命中短缓存 | PASS | capturedAt=1796438569982（前值 1796438569982） | - |
| 7 | 07 fs_volume_catalog_refresh | PASS | capturedAt=1796438572803 items=5 | - |
| 8 | 08 同批并发 12 路 | PASS | ok=12 failures=0 采样代=3 耗时=8ms → 1796438572818,1796438572821,1796438572823 | screenshots/08-concurrent.png |
| 9 | 09 resource_snapshot 统一卷目录 | PASS | disks=D:,C: status=ready primary=D: 16ms | - |
| 10 | 10 打开系统目录并列出条目 | PASS | D:\one drive\OneDrive\桌面 → 93 项 | screenshots/10-system-dir.png |
| 11 | 11 收藏与取消收藏 | PASS | add=true listed=true remove=true gone=true id=0a6f4419-bc0e-41a6-aec6-2702f15bb192 | - |
| 12 | 12 文件工作区可打开 | NOT_RUN | 主窗口不渲染 workbenchOnly 入口（候选文案=工作台/工作空间/任务/Agent/应用/微件/行动/剪贴板/手机互传/收集与暂存/工作流/历史/路线图与协作/资源管理/更多/设置/专注模式/任务统计/新建任务/0待完成/0今日到期/0逾期/0今日完成/解析/全部/今日/明日/本周/逾期/未完成/已完成/全部状态/按时间/跳过引导/下一步/帮助/诊断中心/行动/剪贴）；需统一工作台宿主 | screenshots/12-workspace-missing.png |
| 13 | 13 窄窗口布局 | NOT_RUN | 依赖 12；主窗口无 .fw-pane。窄态由 vitest 布局用例（FileList.layout / FilePane.visual）覆盖，原生走查未执行 | - |
| 14 | 14 运行期无 pageerror / console.error | PASS | pageErrors=0 consoleErrors=0 | - |

未验证（NOT_RUN）：Release 构建、USB/可移动盘、网络映射盘、光驱、无盘符目录挂载卷、DPI/多显示器、统一工作台宿主内的文件页原生走查。
