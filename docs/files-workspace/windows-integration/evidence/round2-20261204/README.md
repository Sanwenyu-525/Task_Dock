# Windows Phase 1 第二轮净化证据索引

> 文档状态：Active
> 文档类型：Acceptance Evidence
> 责任模块：workspace/files
> 维护角色：文件工作区维护者
> 最后更新：2026-12-04
> 适用范围：Desktop / Windows
> 事实依据：[第二轮验收报告](../../03-Phase1第二轮收口与验收报告-20261204.md)
> 替代关系：无

本目录仅用于归档本轮脱敏的命令、退出码、构建来源、运行摘要和审查后的图片；个人路径、文件名、UNC 目标和未审查图像不入库。第一轮记录不得混放。不能由本索引推导 Release 通过。


- [文档检查报告模式](docs-check.log)（退出 0，有既有错误）。
- [严格文档检查](docs-check-strict.log)（退出 1）。
- [严格检查基线对比](docs-check-baseline-comparison.txt)（19 条错误逐行与历史基线一致）。

- [定向 Vitest](vitest-open-locations.log)（退出 0，22 个测试）。
- Edge 合成路径 320 px 布局截图与测量：[截图](edge-synthetic-320.png)、[JSON](edge-synthetic-320.json)，不替代 Tauri 原生取证。

- [架构守卫](arch-guard.log)；样式守卫：[默认](styles-guard.log)、[文件作用域](styles-guard-scoped.log)。
- [隔离最小 Windows Rust 模块测试](rust-standalone-modules.log)（38 通过，不替代 Tauri 仓库测试）。

- [构建期间的 Windows 范围源码指纹](source-scope-in-flight.json)（30 个文件，含必要未跟踪模块；不是整个共享工作树的锁定快照）。

- 当前全仓 TypeScript：[初次](project-typecheck-initial.log)、[复跑](project-typecheck.log)；[Vite 打包](project-vite-build.log)。
- 隔离 Debug：[构建来源和退出码](isolated-build-provenance.json)、[构建日志](isolated-build.log)、[构建后源码指纹](source-scope-post-build.json)。

- Windows Dev 首跑：[原生摘要](native-attempt1.json)、[控制台](native-attempt1.log)、[退出码](native-attempt1-exit.txt)。20 条断言已通过，收藏后的定位器因重复行超时；首跑的隔离数据库中实际已持久化桌面收藏，不含个人路径。

- Windows Dev 最终复跑（退出 0，24 条通过）：[原生摘要](native-final.json)、[控制台](native-final.log)、[退出码](native-final-exit.txt)、[760 px 脱敏截图](native-narrow-redacted.png)、[执行脚本](native-proof.mjs)及[脚本和 exe 哈希](native-proof-fingerprints.json)。

- 文档最终复跑：[报告模式](docs-check-final.log)、[严格模式](docs-check-strict-final.log)；与本索引最初记录的 19 条既有错误完全一致。

- [Git 交付范围](git-delivery-scope.json)（共享工作树计数、专题路径状态；不包含其他模块文件清单）。

- 当前主项目 Cargo 单测二进制直接运行：[来源 / SHA / 命令与退出码](rust-project-unit-provenance.json)、[file_workspace 62/62](rust-project-file-workspace.log)、[resource_cleanup::volumes 5/5](rust-project-resource-volumes.log)。均为实际退出 0；不是隔离最小 crate，也不替代单独的 cargo check。

- `ResourceManagementPanel.test.tsx`：第二轮原始输出缺失，标记 **NOT_RUN（归档证据口径）**。最终收口确有[独立复跑原始日志](../final-20261204/vitest-resource-management.log)，不追认为第二轮通过。
- 第二轮主项目 Cargo 包装：[命令与退出码](rust-project-cargo-commands.txt)、[编译检查](rust-project-cargo-check-lib.log)、[文件工作区](rust-project-cargo-file-workspace.log)、[资源盘卷](rust-project-cargo-resource-volumes.log)。
- Release、真实网络映射盘、USB、光驱、无盘符目录挂载卷：**NOT_RUN**。不是配置模拟或空列表的通过项。
- 最终收口命令入口见[最终证据索引](../README.md)；不得把新日志混入第二轮。
