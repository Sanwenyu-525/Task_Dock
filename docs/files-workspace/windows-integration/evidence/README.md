# Windows Phase 1 证据索引

> 文档状态：Active
> 文档类型：Acceptance Evidence
> 责任模块：workspace/files
> 维护角色：文件工作区维护者
> 最后更新：2026-12-04
> 适用范围：Desktop / Windows
> 事实依据：[最终收口报告](../04-Phase1最终收口与交付报告-20261204.md)
> 替代关系：各轮原始档案独立保留

- [第二轮脱敏证据](round2-20261204/README.md)。
- 最终收口事实来源：[范围源码指纹](final-20261204/source-scope.json)、[Git 交付清单](final-20261204/git-delivery-scope.json)。
- 最终收口关键命令与数值退出码，见下表。
- Release、真实网络映射盘、实体 USB、光驱、无盘符目录挂载卷及重新跑二轮 WebView2 截图：**NOT_RUN**。

<!-- FINAL_GATE_MATRIX -->

| 门禁 | 退出码 | 日志和含义 |
|---|---:|---|
| TypeScript | 0 | [日志](final-20261204/typecheck.log)；全仓类型检查 |
| 文件工作区全部 Vitest | 1 | [日志](final-20261204/vitest-file-workspace.log)；691 通过 / 1 历史失败；独立 HEAD 复现见下 |
| Phase 1 定向 Vitest | 0 | [日志](final-20261204/vitest-phase1-focus.log)；系统文件夹、卷和对话框 |
| 资源管理面板 Vitest | 0 | [日志](final-20261204/vitest-resource-management.log)；48 项，含部分/不可用库存 |
| Rust cargo check --lib | 0 | [日志](final-20261204/cargo-check-lib.log)；Windows MSVC；保留编译警告 |
| Rust file_workspace | 0 | [日志](final-20261204/cargo-file-workspace.log)；包含竞争压力、兼容序列化、真实目录/卷测试：69 passed; 0 failed |
| Rust resource_cleanup::volumes | 0 | [日志](final-20261204/direct-resource-volumes.log)；同一新 Cargo 仓库单测产物固定 SHA 后实际运行；不是 Cargo 包装命令：5 passed; 0 failed |
| 资源卷重复 Cargo 包装 | 1 | [日志](final-20261204/cargo-resource-volumes.log)；切换 manifest 后重新编译，已停止重复包装；实际测试见上行 |
| 文档报告模式 | 0 | [日志](final-20261204/docs-check.log)；报告模式非严格通过 |
| 严格文档 | 1 | [日志](final-20261204/docs-check-strict.log)；19 个历史诊断，无新增，见基线比较 |
| 架构守卫 | 0 | [日志](final-20261204/arch-guard.log)；报告模式，保留诊断，退出 0 不代表全规则通过 |
| 样式守卫 | 0 | [日志](final-20261204/styles-guard.log)；真实运行 |
| Git 空白检查 | 0 | [日志](final-20261204/git-diff-check.log)；真实运行 |
| 历史 Tooltip 失败隔离复现 | 1 | [日志](final-20261204/vitest-head-tooltip-baseline.log)；四个输入用 git show HEAD:path 原样提取；同一静态 createPortal 正则失败，不属本轮 |
| 交付补丁校验 | 0 | [日志](final-20261204/phase1-patch-verify.log)；隔离空目录实际应用，7 个源码文件 SHA-256 与清单一致 |

- [严格文档逐条基线比较](final-20261204/docs-baseline-comparison.txt)；初次两条失败链接因当时清单尚未落盘，[原始失败](final-20261204/docs-check-strict-initial.log)已保留，不混入最终基线。
- [架构守卫规则计数对比](final-20261204/arch-baseline-comparison.txt)。
- [仅新增源码的可应用补丁](final-20261204/phase1-new-sources.patch)包含指定六路径与新的准入模块，不含共享文件；其他改动按报告的归属段集成。
