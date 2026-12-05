# Phase 1 最终收口证据索引（2026-12-05）

基线：`main@b74d908701821bbe6ffc23c6c23f6192e5d711a7`（ahead 14）。
源码范围指纹 `DC42091A6149D30615A19BAFF4A6AF2BBA45E7B56003C96CE2F421147E1CE0D4`（140 文件）。
Debug EXE SHA-256 `34A79CC3793A6F070DDCA6A4FB7924A02B70060DC51929BCF3AE9CB8A789FF91`。

本目录只放本轮原始输出，不复制历史日志；跨轮比对只保留「规则摘要 / 错误集合」文件。

## 自动化

| 文件 | 内容 | 真实结论 |
| --- | --- | --- |
| `typecheck.log` | `npm run typecheck` | 退出 0，无诊断 |
| `vitest-openfolder-volumes.log` | 打开文件夹 + 卷定位定向 | 2 文件 / 17 用例通过 |
| `vitest-resource-management.log` | 资源管理面板 | 1 文件 / 48 用例通过 |
| `vitest-files-dir.log` | `src/components/files` 全量 | 59 文件 / 697 用例通过 |
| `vitest-tooltip-final.log` | Tooltip 断言改造后定向 | 1 文件 / 14 用例通过 |
| `cargo-check-lib.log` | `npm run cargo -- check --lib` | 退出 0（87 warning 既有） |
| `cargo-file-workspace.log` | `TASK_DOCK_TEST_MANIFEST=1 … test --lib file_workspace::` | 73 passed / 0 failed |
| `cargo-resource-volumes.log` | `TASK_DOCK_TEST_MANIFEST=1 … test --lib resource_cleanup::volumes` | 5 passed / 0 failed |
| `cargo-build-debug.log` | `npm run cargo -- build --bin task-dock` | 退出 0，产出本轮 EXE |

## 门禁

| 文件 | 内容 | 真实结论 |
| --- | --- | --- |
| `docs-check.log` | `npm run docs:check` | 退出 0（报告模式），`Result: ERRORS` |
| `docs-check-strict.log` | `npm run docs:check:strict` | **退出 1，FAIL** |
| `docs-baseline-comparison.txt` | 与 `final-20261204` 的错误集合比对 | Previous 18 / Current 18 / New 0 / Resolved 0 |
| `arch-guard.log` | `npm run arch:guard` | 退出 0（report），180 违规 / 161 有效 |
| `arch-baseline-comparison.txt` | 规则摘要逐条对比 | LAYER-001/002 一致；UI-IMPORT-001 147→149（其他会话） |
| `styles-guard.log` | `npm run styles:guard` | 无待检查样式改动 |

## 原生（Windows Dev）

| 文件 | 内容 |
| --- | --- |
| `native-summary.md` | 本轮原生 14 项断言（PASS 12 / FAIL 0 / NOT_RUN 2） |
| `native-provenance.json` | HEAD、源码指纹、EXE 哈希、Vite 模式、页面 URL、逐项详情、控制台列表 |
| `native-acceptance.log` | 逐条时间线 |
| `native-screenshots/` | `01-ipc`、`05-catalog`、`08-concurrent`、`10-system-dir`、`12-workspace-missing` |

运行目录（含隔离数据/WebView 缓存/夹具，未归档）：`tmp/acceptance/files-workspace/final-20261205/run-20261205-104235/`。

## 交付范围

| 文件 | 内容 |
| --- | --- |
| `source-scope.json` | 140 个文件的逐文件 SHA-256 与聚合指纹、EXE 哈希、构建命令 |
| `git-delivery-scope.json` | 本轮精确提交路径、共享工作树未提交项（不属本轮） |

交付提交：`508fecbcc527687e2c3fbec088f3dd1ab736c43d`（基线 `b74d908`）。
验收时源码与提交内容逐文件一致（`perFile` 与提交后 SHA-256 全部 `MATCH`）。

## 阅读边界

- `NOT_RUN` 不是通过：文件页原生走查与窄窗口因 `workbenchOnly` 宿主不在本通道覆盖范围。
- `docs:check` 退出 0 是报告模式；严格门禁只认 `docs:check:strict` 的退出码。
- 桌面截图可能包含本机路径/用户名，引用时只写相对路径，不把内容抄进正文。
