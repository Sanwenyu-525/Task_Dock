# 文件工作区第二次缺陷排查 · 2026-12-08

Windows 本地 `main@46c578ad828e65b2d42ffb2128190e073ff97b50`，共享工作树。在已有修改上只做经过核对的局部补丁，未暂存、提交或启动构建。

## 已修源码：7 项

| 问题 | 根因与修复 | 文件 |
| --- | --- | --- |
| F5 在目录监听触发后可能一直不生效 | 被替换的刷新请求未释放已结束 Promise；按 Promise 身份释放。 | `dirCache.ts` |
| Ctrl+A 把部分列表当作完整目录，也可绕过 20,000 项上限 | 停滞、错误或刷新中的缓存不能直接用于全选；移除页面旁路，复用目录加载器的检查。 | `dirCache.ts`、`FilesWorkspacePanel.tsx` |
| 旧的全选请求报错盖住新列表 | 对失败路径也做请求身份检查。 | `dirCache.ts` |
| 缓存驱逐后重新打开目录可能卡住 | 清理被驱逐条目的请求标记；新请求不复用旧身份。 | `dirCache.ts` |
| UNC 共享根仍能“向上”到不可浏览的服务器名 | 共享根是文件系统根；普通 UNC 与扩展 UNC 一并处理。 | `pathUtils.ts` |
| 盘符根的严格子路径判断错误 | 复用已有分量边界检查，不重复拼接根分隔符。 | `pathUtils.ts` |
| 文件夹能进入移动到自身的递归回退 | 预检拒绝目标与源相同；在派生目标和写入之前停止。 | `move_ops.rs` |

新增 4 个目录异步用例、2 个路径用例、1 个键盘组件用例及 1 个 Rust 移动回归。对应测试文件：`dirCache.refresh.test.ts`、`pathUtils.test.ts`、`FilesWorkspacePanel.keyboardSafety.test.tsx`，以及 `move_ops.rs` 内置测试。

## 后续源码补丁：移动后清理不再重新遍历源目录

旧版本跨卷目录移动与合并是先复制、再调用 `delete_tree(src)` 重扫源，可能删除未复制的新文件；单文件回退也不复核同名替换。现有源码补丁修改 `move_ops.rs`、`transfer.rs`：移动回退复用现有暂存复制，记录已提交文件的身份、大小与修改时间；源文件复制时拒绝共享写入和删除，清理时再用现有句柄式检查，只解除确认为原对象的源文件；目录仅按复制记录自下而上尝试删除空目录，不再重新枚举。遇到取消、变更、占用或核验失败，保留尚未处理的源并报告部分完成。普通复制、正常同卷直接重命名和用户显式永久删除不改。

新增 Rust 用例：源无变化、复制后出现新文件、单文件同名替换、清理前取消。执行 `git diff --check -- src-tauri/src/file_workspace/move_ops.rs src-tauri/src/file_workspace/transfer.rs` 退出 0；两文件 `rustfmt --edition 2021 --check` 仅报告未调整的既有格式差异，退出 1。可用内存最低观测约 164 MiB，未启动完整构建，Rust 用例和 Windows 跨卷、合并、网络共享均 **NOT_RUN**。尤其待验证网络共享上的文件 ID、目录锁和 Windows 文件复制兼容性；身份不可验证时保留源，不把这种情况当成功。上轮两项卷目录问题仍待修。

## 验证

- `node docs/files-workspace/evidence/bug-sweep-20261208/source-check.cjs`：退出 0，8 条路径断言及 4 个受控异步场景通过。测试直接读取当轮代码，目录 IPC 为测试桩，不等同于 Vitest 或 Windows 原生验收。初次两次退出 1 为验收脚本自身的 TS 转换方式错误，修正脚本后重跑通过。
- `git diff --check -- src/components/files/FilesWorkspacePanel.tsx src/lib/filesWorkspace/dirCache.ts src/lib/filesWorkspace/dirCache.refresh.test.ts src/lib/filesWorkspace/pathUtils.ts src/lib/filesWorkspace/pathUtils.test.ts src-tauri/src/file_workspace/move_ops.rs`：退出 0，只有换行提示。
- `rustfmt --edition 2021 --check src-tauri/src/file_workspace/move_ops.rs`：退出 1；对比 HEAD，只剩原有的五处格式差异，未重排无关代码。
- Vitest、Cargo、typecheck、Windows Dev、截图及 Release：**NOT_RUN**。检查时 Windows 可用内存约 459 MiB；没有启动构建或改动用户的进程、真实文件与剪贴板。
