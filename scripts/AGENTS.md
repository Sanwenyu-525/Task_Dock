# AGENTS.md — scripts

本文件约束 `scripts/` 下的构建、守卫、集成与验收自动化脚本。与根 `AGENTS.md` 同时生效；
操作流程以 [DEVELOPMENT.md](../docs/DEVELOPMENT.md)、[INTEGRATION_BUILD.md](../docs/INTEGRATION_BUILD.md)、
[ACCEPTANCE_ROUTING.md](../docs/ACCEPTANCE_ROUTING.md) 为准。

## 1. 约定

- 脚本零第三方依赖、Node >= 18 ESM（`.mjs`）；Python 验收脚本以标准库为主。
- 一次性/实验脚本放仓库根 `tmp/`（不入库）；需要长期保留的能力才进 `scripts/`，长期证据归档到 `docs/` 对应目录。
- 改脚本同步补/跑对应 `*.test.mjs`：`npm run test:scripts`（与 GitHub workflow 检查同款）。

## 2. 不得绕过的入口与守卫

- 重型构建/测试/Cargo 统一经 `scripts/agent-build-command.mjs`（Windows 物理内存准入与参数转义），不要绕过它直接起 npm/cargo。
- 构建产物与目录归属：`scripts/build-guard.mjs`；候选包：`scripts/build-candidate.mjs`；不擅自清理未登记或无归属标记的 `target-*` / `tmp/`。
- 多 Agent 隔离：`scripts/worktree-guard.mjs`（cleanup 默认 dry-run）；集成/快照/验收台账：`scripts/taskdock-integration.mjs`。
- 质量门禁：`scripts/styles-guard.mjs` 与 `scripts/architecture/*`（架构、规模、重复源码树）；不要为通过检查而放宽阈值、清空基线或删除规则。
- 文档链接与命令一致性：`scripts/docs-check.mjs`（`npm run docs:check`，严格模式 `npm run docs:check:strict`）。

## 3. 验收脚本

- Windows 原生/系统层自动验收必须经 `scripts/acceptance/isolated_desktop.py` 在独立 Win32 桌面运行（临时脚本同样适用）；隔离不可用时记录 `ENVIRONMENT BLOCKED`，不得用浏览器/自动化结果冒充原生证据。
- PowerShell 脚本按 UTF-8 带 BOM 保存并优先纯 ASCII（Windows PowerShell 5.1 解析要求）。
- 历史 `scripts/acceptance-*.mjs` 一次性脚本只作追溯，不要作为新任务模板扩散。