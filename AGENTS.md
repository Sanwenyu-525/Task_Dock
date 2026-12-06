# AGENTS.md — Task Dock 开发协作规范

本文件只保留通用规则与按任务必读入口；细节在归属文档维护。子目录 `AGENTS.md` 在自身路径下优先。
事实优先级：代码与可复现输出 > 测试/真机证据 > 文档；历史通过不代表当前通过。

## 1. 项目与开工

Windows 桌面任务/启动器/Agent 中枢：Tauri 2 + Rust、React + TypeScript + Vite + Zustand、SQLite。
Android 任务先读 [移动端规范](apps/mobile/AGENTS.md)。

- 开工执行 `git status --short`、检查暂存区，明确本次写入范围；未提交/未跟踪改动默认属于其他任务。
- 先读相关源码/测试；文档按 [索引](docs/README.md) 定位，只读相关章节，不递归展开全部链接。
  较大任务核对相关需求、架构、ADR 与已知问题，不默认通读全仓文档或历史报告。

## 2. 开发原则

- 简体中文；保留既有注释/文案语言。关键需求不清先问，非关键假设说明后执行。
- 最小改动，不顺手重构、清理、升级或加依赖；先定可验证目标，再实施并检查。
- 优先修根因，不用固定延时、重试或吞异常掩盖问题；必要兜底说明原因。
- 保持公开契约兼容；破坏性变更先说明影响、迁移与回退。不伪造需求、设计历史或验证结果。

## 3. Git 与共享工作区安全

- 不还原、删除、覆盖或代交他人改动，不清理他人缓存、证据，不终止他人进程。
- 禁止 `git clean`、`reset --hard`、`checkout -- <path>`、`restore <path>`、`add .`、`add -A`、`commit -a`。
  不自行 merge/rebase、切换/创建分支、改 Git 配置或清理暂存区；不 push、不打标签。
- 默认禁止 stash；确需使用时按 [DEVELOPMENT §8.6](docs/DEVELOPMENT.md#86-冲突与共享文件) 确认归属与授权。
- 独立文件共享工作区；写入交集及共享枢纽必须唯一所有者串行，先读双方 diff，不整文件覆盖。
  公共契约先协调负责人、顺序与兼容边界；Worktree 按需使用，操作前读 [DEVELOPMENT 第八章](docs/DEVELOPMENT.md#八多-agent-并行协作与-worktree-隔离)。
- 集成工具自有工作区不得手工开发、清理或重建；异常保留现场，按 [集成手册](docs/INTEGRATION_BUILD.md) 处理。

## 4. 架构与模块边界

涉及 Rust/Tauri、IPC、数据库、Agent、剪贴板或窗口时，先读 [架构开发边界](docs/ARCHITECTURE.md#开发边界)
及对应模块章节。分层、安全、数据兼容与异步资源生命周期不得绕过。
涉及文件规模或模块拆分时，先读 [编码规范 §11](docs/engineering/CODING_STANDARDS.md#11-代码规模与模块拆分)
与 [质量门禁 §7](docs/engineering/QUALITY_GATES.md#7-代码规模与模块拆分门禁)。

## 5. 检查与验收

- 先做定向检查，按影响扩大；命令与运行纪律见 [DEVELOPMENT](docs/DEVELOPMENT.md) 对应章节。
- 普通功能默认走 [Dev 功能验收](docs/DEVELOPMENT.md#23-dev-功能验收操作规范)，隔离数据并确认实例运行当前代码。
  Release 专属行为才走 [统一集成/构建/验收](docs/INTEGRATION_BUILD.md)，正式包只来自集成快照。
- 按 [验收路由](docs/ACCEPTANCE_ROUTING.md) 选择通道、记录证据与结论；自动化/浏览器结果不能替代原生和系统层验证。
  Windows 原生自动验收使用[独立桌面启动器](scripts/acceptance/isolated_desktop.py)运行整条命令，临时脚本也适用；仅连接该桌面的验收实例，隔离不可用时记录环境阻塞。
  未执行写「未执行」，环境阻塞写 `ENVIRONMENT BLOCKED`，证据不足不得记为通过。
- 安装/升级/卸载，以及移动光标、抢前台或操作其他应用前须获授权。

## 6. 前端与 UI

前端任务先读 [前端架构](docs/architecture/FRONTEND_ARCHITECTURE.md) 对应章节；UI 修改遵循其中 §5，
复用统一组件、语义 Token 与弹层栈。弹层定位、响应式、样式守卫及页面加载规则按该文链接读取。
Skill 仅按任务选用并实际读取，见 [Skill 路由](docs/AGENT_SKILL_ROUTING.md)；项目规范与已确认设计优先。

- **已冻结的视觉契约**：资源管理左侧「概览」选中态只允许在用户明确授权修改该选中态时改动。
  禁止以全局样式收敛、Token 迁移或重构之名改变其底色、边框、内描边、字重、圆角或
  可见表现；禁止绕过相应测试。此冻结不阻止资源布局和业务的独立修复。
  详见 [样式治理](docs/ui-themes/21-style-component-governance.md)。

## 7. 文档与交付

- 行为、接口或数据变化同步原归属文档；重要架构取舍记 `docs/adr/`。完成前做文档影响检查，
  规则见 [文档索引](docs/README.md#维护与文档影响检查)；不新建重复手册，不覆盖历史决策/证据。
- 不提交用户数据库、剪贴板正文/图片、密钥/令牌、个人路径、敏感日志或临时产物。
- 检查通过后只提交本任务改动：精确路径 `git add` → 复核 `git diff --cached` → `git commit`；
  编辑前后及交付前复核暂存区和剩余工作树，不带入他人改动。
- 交付说明改动、实际验证与未覆盖项、文档同步、遗留风险、证据路径和提交哈希。
  仅文档修改检查链接与规则一致性，无需启动应用或打包。
