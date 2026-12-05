# B1 Windows 原生操作体验证据（2026-12-05）

## 起始基线和源码差异

- 起始分支 `main`（领先 `origin/main` 19 个提交，索引为空），HEAD `5dc47b127fc7d02640d5789b5811de2467c9e75a`。
- `git log -3 --oneline`：`5dc47b1` A1/A2 证据对齐，`4741c12` A1/A2 实现，`61c5aa1` 前一轮文档门禁证据。起始完整状态留在本地 `tmp/b1-start-status.log`，不提交其他会话的路径清单。纳入/排除的实际计数见交付快照。
- 条目原先只有完整路径文本复制（CRLF → `copyText`），没有名称/父目录/相对路径或展示分组。空白处终端已由 A2 实施；旧规范的「项目根或自选基准」改为「当前窗格目录」。
- 新路径文本仅限传统 Windows 盘符绝对路径或 UNC 共享，按路径分量与大小写无关的根和前缀比较，保留名称大小写。跨根、没有有效基准、设备命名空间或任一项不适用时不写入。不是文件系统解析，不承诺识别同卷别名、目录联接或符号链接。
- 复用公共菜单分隔线；保留打开/定位、剪贴板、移动、属性等原动作及危险操作两种确认。本轮无 Rust、IPC、Bridge 或 CSS 改动，不开新构建。组件使用真实菜单，剪贴板调用使用测试替身；没有批准的 B1 专属效果图基准。

## 本轮检查

见 `check-exit-codes.txt` 及同目录逐命令执行日志（归档仅去掉末尾多余空行；逐字节原日志留在本地 tmp/b1-raw-logs）；严格检查比较明细见 `strict-baseline-comparison.json`。

| 场景 | 结论 |
| --- | --- |
| 路径纯函数 | `npx vitest run src/lib/filesWorkspace/pathCopyText.test.ts`：25/25，退出 0 |
| 右键菜单定向 | `npx vitest run --maxWorkers=2 src/components/files/FilePane.contextMenuClose.test.tsx`：16/16，退出 0 |
| 文件工作区组件 | `npm test -- --maxWorkers=2 src/components/files`：60/60 个文件、718/718 项，退出 0 |
| TypeScript | `npm run typecheck`：退出 0 |
| 定向样式守卫 | `npm run styles:guard -- --files src/components/files/files.css`：退出 0 |
| 文档报告模式 | `npm run docs:check`：退出 0，只生成报告，不代表严格通过 |
| 文档严格模式 | `npm run docs:check:strict -- --json`：前后均退出 1；现有 19 项（17 个链接、2 个数据库事实解析报告），新增 0、解决 0 |
| Windows Debug / WebView2 原生、真实系统剪贴板 | NOT_RUN；没有用组件测试替代原生证据，也未覆盖真实系统锁占用、长路径或窄窗口菜单滚动 |
| Rust 编译与测试 | NOT_RUN；没有 Rust 修改 |
| Release | NOT_RUN |
| Feature | FW-NAV-001 / FW-SYS-001 / FW-SYS-002 = PARTIAL；FW-WIN-001 / 002 / 003 = TESTING，均未升级 |

## 结论

B1 实现和定向自动化通过；严格门禁仍受历史问题阻断，Dev / Release 未验收。首次定向测试因行名重复选中失败，首次组件全量因断言强制要求共享菜单将标签与禁用说明用空格拼接而失败；两次日志均保留。修正测试为按实际行路径定位并独立断言禁用说明，未放宽业务断言，随后重新运行。

## 共享工作树边界

仅精确纳入 B1 文件。不纳入根目录原稿「文件工作区」、项目中枢及其他会话修改，不修改 `src/lib/bridge.ts`，不推送。交付快照记录逐文件的工作树 SHA-256、Git blob OID 和规范化 blob SHA-256；快照自身不能自哈希，由提交后复核。
