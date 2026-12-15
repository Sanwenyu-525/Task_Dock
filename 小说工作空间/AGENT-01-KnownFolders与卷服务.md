# Agent 01：Windows Known Folders 与统一 Volume Catalog

你负责 Task Dock Windows
系统目录和卷信息服务。采用专家开发模式。先调查真实源码，再实现；不得只写方案。

## 目标

1.  使用 Windows Known Folder API
    解析桌面、文档、下载、图片、音乐、视频等系统目录。
2.  建立统一只读 Volume Catalog，整合当前 `file_workspace/volume.rs` 和
    `resource_cleanup/volumes.rs` 的职责。
3.  为文件工作区提供可靠的系统目录和卷信息，但不接管 UI 共享入口。

## 开工前必须调查

-   `src-tauri/src/file_workspace/listing.rs`
-   `src-tauri/src/file_workspace/volume.rs`
-   `src-tauri/src/resource_cleanup/volumes.rs`
-   `src-tauri/src/commands/file_workspace.rs`
-   `src-tauri/src/lib.rs`
-   `src/lib/bridge.ts`
-   `src/components/files/FilePane.tsx` 的导航实现
-   对应 Rust 单测、测试台账和所有未提交 Diff

## 技术要求

### Known Folders

-   使用 `SHGetKnownFolderPath` 和明确的 KNOWNFOLDERID。
-   正确释放 COM 分配的内存。
-   不使用 `%USERPROFILE%` 字符串拼接作为正式来源。
-   支持用户重定向、OneDrive、中文路径。
-   不自动创建不存在目录。
-   区分路径不存在、权限拒绝、API 不可用。
-   非 Windows 构建必须可编译，并返回明确的 unsupported/empty
    capability。

### Volume Catalog

现有模块职责不同，不得简单删除其中之一：

-   `file_workspace/volume.rs` 提供路径到 Volume GUID / mount root
    的身份识别。
-   `resource_cleanup/volumes.rs` 提供容量采样、单卷超时、在途去重。

目标统一领域数据模型： - Volume GUID / stable ID。 - label /
filesystem。 - drive type。 - drive letters。 - mount paths。 - total /
available bytes（不可读为 null）。 - ready / offline / not_ready /
unknown。 - capabilities。 - capturedAt / stale。

要求： - 一个卷可有多个盘符和挂载点。 - 不以盘符作为唯一身份。 -
网络卷超时不得阻塞其他卷。 - 保留每卷超时和并发去重。 -
不可用容量不得伪装为 0。 - 刷新有缓存和节流。 - `resource_cleanup`
必须继续遵守原有"只读卷采样，不扩大清理范围"的安全边界。

## 文件所有权

你只负责新领域模块和专属单测。不得直接修改： - `src-tauri/src/lib.rs` -
`src-tauri/src/commands/file_workspace.rs` - `src/lib/bridge.ts` -
`src/components/files/FilePane.tsx`

这些共享文件由主 Agent 串行集成。你需要在交付报告中给出建议命令名、Rust
DTO、TS 类型和注册点。

## 测试

-   Known Folder 默认路径。
-   用户重定向路径（可用测试环境验证时）。
-   中文路径。
-   API 失败/目录不存在。
-   卷 GUID 稳定。
-   多挂载点。
-   网络卷超时。
-   无容量数据。
-   连续刷新在途去重。
-   非 Windows 编译分支。

## 验收

不允许用 mock 测试替代所有 Windows 原生验证。单元测试通过后，主 Agent
仍需完成 Windows Dev 原生验证。

交付：修改文件、接口契约、测试命令/结果、原生未验证项、风险。
