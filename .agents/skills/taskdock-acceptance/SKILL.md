---
name: taskdock-acceptance
description: 验收 Task Dock 功能、持久化和跨模块回归，默认只读。纯视觉或性能诊断可选对应专项。
---

# task_dock：功能验收

## 权限与事实边界
- **默认只读**；验收不等于修复授权。不开启会抢鼠标、改剪贴板、动用户数据库或结束未知进程的操作。
- `docs/ACCEPTANCE_ROUTING.md` 是 A–F 通道权威；`docs/TESTING.md` 是测试策略与历史记录。**不要复制这些文件为快照**，现有代码与当次证据优先于历史报告。
- 区分四类证据：本轮执行、静态检查、历史记录、用户截图。后两种不当作当前真机通过。
- 视觉或原生窗口验收可参考 `taskdock-ui-acceptance`，常驻资源检查可参考 `taskdock-performance-audit`，生成整改提示词可参考 `taskdock-remediation-prompt`。

## 先定验收环境

普通功能默认在隔离 Dev 实例验证。纯文案或样式可只核对实际渲染与受影响状态。安装升级、生产资源、正式性能等结论绑定真实 Release 构建。
Dev 不生成 buildId，不调用集成构建或推进验收状态。浏览器预览不能证明真实桌面行为。按需查[环境与通道](references/acceptance-matrix.md)。
仅因构建缺失或无法运行而阻塞时，写“证据不足（BLOCKED）”，注明缺少的前提与未执行项。只有观察到违反验收标准的实际结果，才判为“不通过”。
报告分别写「Dev 功能验收通过 / 部分通过 / 不通过 / 证据不足」或「Release 正式验收通过 / 部分通过 / 不通过 / 证据不足」。部分通过或证据不足保持原状态。

内部检查状态只用于定位，不代替最终四态结论；每个发现必须先定状态再定严重度：
- `UNIMPLEMENTED` 未实现：入口、链路或契约缺失，标规划中/未实施，不自动记 Bug。
- `PARTIAL` 部分实现：成功路径有但失败或边界分支缺失。
- `IMPLEMENTED_UNVERIFIED` 代码已实现但未验证：仅有静态存在或历史记录，无本轮执行。
- `AUTOMATED_VERIFIED` 自动化已验证：A 通道定向测试/类型/契约已跑通。
- `NATIVE_VERIFIED` 原生运行已验证：真实实例与对应 C/D/E/F 通道已跑通。
- `DEFECT` 已确认缺陷：触发条件、预期、实际均有证据。
- `ENVIRONMENT BLOCKED` 环境阻塞：锁屏、前台锁、端口/磁盘等导致无法验证，单列阻塞项。
最终结论只能用**通过 / 部分通过 / 不通过 / 证据不足**，环境阻塞不并入通过，也不折算为代码缺陷。
**Dev 通过 / Release 通过 / 未验证 / 环境阻塞必须在输出里分开写，不混为一谈。**

## 顺序
Windows 原生验收先按 [验收路由 §5.1](../../../docs/ACCEPTANCE_ROUTING.md#51-隔离实例)将驱动及其应用放到同一个独立桌面；以下「复用」仅指可确认属于本次独立桌面的实例。不要直接唤醒交互开发实例。
1. 确认仓库根、任务范围、原需求与非目标；查 `git status` 和相关 diff，保留并行会话改动。
2. 从实际代码、类型、测试、配置、迁移、模块文档确认实现；定位到文件/函数及条件分支。参考 [references/acceptance-matrix.md](references/acceptance-matrix.md) 选择业务链路与检查项。
3. **先看现有代码与测试**：已有定向测试能覆盖的先跑，避免重复造检查；**再看现有 Dev 环境**：
   `Get-Process task-dock -ErrorAction SilentlyContinue | Select-Object Id, Path` 只读盘点是否已有本仓库的 Dev 实例在跑；只复用确认归属本轮独立桌面的实例。
4. **按风险选择验证方式**（见上表）：普通功能默认 Dev 实例；只有 Release 专属行为才要求正式构建。
   需要核对环境时可运行 `python .agents/skills/taskdock-acceptance/scripts/preflight.py --repo .` 获取**只读**环境快照；这不是测试通过证据。不可运行时报告能力限制。
5. 复杂任务建立“需求→可观察结果→失败判据→验证通道→证据”矩阵；只检查本次范围，未开发功能标 `UNIMPLEMENTED` 而不是自动记 Bug。涉及业务功能时沿完整业务链路走：功能入口→成功/失败/边界路径→持久化与状态同步，不要以 UI 存在性、测试文件存在性或静态代码代替功能结论。
6. 根据 `docs/ACCEPTANCE_ROUTING.md` 选最低干扰通道 A–F；原生、系统或物理行为不能用 mock、CDP 页面截图替代。按需使用已有 `scripts/acceptance/` 和 `scripts/perf/`；执行任何现有脚本**先检查参数、写入与副作用**。
7. 先做相关单测/类型/契约，再按风险扩大；Rust 在 `src-tauri/` 执行，构建前检查 `scripts/build-guard.mjs` 约束。不能执行则写“未执行”，不要借历史输出伪称通过。
8. **Dev 实例纪律**：`scripts/dev-launch.mjs` 探测到本仓库 debug 实例在跑时**只唤醒、不重编译**——不要以为再执行一次 `npm run tauri dev` 就会重新编译；需要新 Rust 代码时先正常关闭**本会话自己的**实例再启动。Dev 实例必须用独立数据目录（`TASK_DOCK_DATA_DIR` 指向 `tmp/debug/<task-name>/`，必要时隔离 `WEBVIEW2_USER_DATA_FOLDER`）。**多 Agent 并行时默认由主 Agent 或指定集成 Agent 管理共享的 Tauri Dev 实例**，不允许所有子 Agent 同时各起一个造成端口/数据目录冲突；需要独立实例的 Agent 必须用独立 Worktree、数据目录和不冲突的端口。
9. 分辨本轮缺陷、并行工作树噪声、已有失败、环境阻塞。对每项注明根因是“确认”还是“待查”。只对有证据的问题按 P0–P3 分级。跨模块回归只选有真实依赖关系的模块，不无限扩大（隐藏入口后的轮询/订阅、重复监听、设置持久化、跨窗口状态同步、错误区分、取消/恢复路径，细节见 references）。
10. 如有实际证据，可按 [references/evidence-contract.md](references/evidence-contract.md) 记录；运行 `scripts/validate_evidence.py` 校验**证据引用存在性与字段完整性**，注意这不能证明结论真实。

## 产物与结果
- 文案与局部样式只核对受影响内容和必要渲染。单点交互验证操作与结果。模块功能检查成功、失败与状态同步，跨模块再核对上下游。正式交付绑定实际构建。
- 简单任务简报结论、环境、关键证据与限制。复杂任务按 [报告模板](assets/templates/report.template.md) 逐项说明触发、观察、影响、分级、复验与风险。按 [验收路由](../../../docs/ACCEPTANCE_ROUTING.md) 分开记录报告结论和集成状态。
- 每项需求都有结论、能补的验证均已完成、缺口已说明时结束。不扩大到无关模块。模板仅复制到任务目录填写。
