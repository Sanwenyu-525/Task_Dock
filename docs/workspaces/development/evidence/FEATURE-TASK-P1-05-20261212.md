# 第四轮 P1-05 · 从功能拆分研发任务

## 目的与范围

[研发顺序](../long-term-delivery/README.md)将任务拆解排在功能规划及设计之后。规划卡片原有「关联已有任务」和轻量步骤，协作方案也有独立的草案转任务流程。本轮补充从已选功能直接创建全局任务的入口，避免先离开功能创建任务，再从同名候选里寻找刚创建的记录。

本轮沿用 P1-04 的独立检出 `3522d9a`。开工时核对了上轮 72 个在途文件的 SHA-256，全部一致。修改范围以相对上轮的文件清单为准。没有迁移或合入共享主仓。

## 操作与追溯

1. 在开发项目展开规划功能，或从「研发管理 → 工作项」点击需求已有的实现功能，进入统一详情。
2. 选择「拆分任务」，核对来源计划与功能，填写任务标题、说明和 P0–P3 优先级，选择实现、测试或支持关系。点击「创建并关联」前可以取消。
3. 回执显示任务标题、关系与任务编号。规划卡片从回执打开任务抽屉。统一详情可进入新任务并返回来源功能，处理回执后再刷新，避免重新读取详情时卸载回执。
4. 归档项目、归档计划与缺少修订号的功能不提供拆分入口。已有关联、步骤进度、功能状态和人工授权流程不受新建操作改变。每次确认拆出一条独立任务，同名任务在关系列表中显示任务编号。

## 契约

`PlanningFeatureCard → FeatureTaskLinks` 和 `LifecycleObjectDetail` 共用 `FeatureTaskCreateDialog.tsx`。前端 `createFeatureTask` 调用 `development_lifecycle_create_feature_task({ request })`，后端由 `development_lifecycle/feature_task_create.rs` 组织单一写事务。新增桌面命令，Breaking Change: No。

| 请求字段 | 约束 |
| --- | --- |
| `workspaceProjectId`、`planningProjectId`、`featureId` | 只允许可写开发项目，按数据库查得的实际计划校验功能归属，允许非当前的可写计划 |
| `expectedFeatureRevision`、`operationId` | 新写入比较功能修订。操作 ID 非空且不超过 128 字节，按项目根和操作者隔离 |
| `title`、`description`、`priority` | 标题必填，最多 200 字符。说明最多 20000 字符。优先级为整数 0–3 |
| `relation` | `implements`、`tests` 或 `supports` |

返回 `{ taskId, linkId, replayed }`。任务域写入 `tasks`，项目域写入 `workspace_task_links`，规划域写入 `planning_feature_task_links`。同事务追加项目事件及 `development_lifecycle_operations` 回执。按功能关系读取计划范围及双向详情。未写入轻量步骤、协作方案或里程碑关系。

请求结果未知时，界面冻结原请求并提供重试。相同请求核对项目、计划、任务归属和原关系 ID 后返回之前的回执。更换输入复用同一操作 ID 时拒绝。关系被解除或替换后，重放不会重建关系。原请求重试后若服务明确拒绝，返回功能核对。初次提交遇到修订冲突时保留草稿，重新读取来源功能后须再次确认。

## 独立验收

首次 Chromium 走查发现，快速完成「重新核对功能」时，React 复用该按钮为提交按钮，浏览器可能继续执行默认表单提交。给核对和提交按钮设置独立身份后，记录点击和表单事件，核对完成时只有第一次冲突请求，人工再次确认后才提交新修订。

原始命令、退出码、交互记录、截图及增量清单保存在本机 `tmp/acceptance/development-breakdown-p1-05-20261212/`。浏览器使用独立检出的真实组件及模拟 IPC。SQL 检查从上轮隔离测试库仅读取结构，在新内存库中使用本轮测试数据与源码 SQL。两者均不能证明 Rust 编译、桌面 IPC 或 Windows 原生交互已通过。

| 检查 | 结果 |
| --- | --- |
| Vitest 定向回归 | 3 个文件 44 项通过，退出码 0。覆盖防重、重试、冲突、同名任务、迟到回执、归档、从任务返回功能等 |
| Vitest 开发工作区与相邻入口 | 最终 28 个文件 461 项通过，退出码 0。早期运行新增的重名任务辅助说明断言失败，改为用 `aria-describedby` 引用界面中可见的任务编号后重测通过 |
| `npm run typecheck`、`npm run styles:guard` 定向样式检查、`rustfmt --check` 新文件 | 均退出 0 |
| `npm run arch:boundary`、`npm run docs:check` | 报告模式退出 0。前者检查的 features 目录为空，后者仍列出上轮相同的 4 条断链 |
| 隔离内存 SQLite | `sql-check/check.py` 退出 0。按源码 SQL 依次写任务、项目归属、功能关系、项目事件和回执，核对非当前计划的双向读取、其他项目隔离、原关系 ID 及末步唯一约束失败后五处写入全部回滚 |
| Chromium 组件交互 | `browser/check.mjs` 最终退出 0。覆盖 960×600、1280×720、1600×900，明暗主题、两套预设、DPR 1 与 1.25，检查键盘、空标题、重试、重核、回执、返回和归档。最终画面在 `browser/20261212050156866/` |
| Rust 与桌面 | ENVIRONMENT BLOCKED。共享构建入口等待主仓 Dev 监听退出。未执行本轮 Rust 集成套件、Debug 构建及隔离桌面 WebView2 验收 |

结论为**桌面端证据不足**。解除环境阻塞后，在独立检出 `src-tauri` 下通过共享构建入口执行 `cargo test --locked --offline --jobs 1 --test development_lifecycle -- --test-threads=2`，再构建该版本的 Debug，使用隔离数据从两处入口验证真实 IPC 和 SQLite 回读。跨窗口任务计数的即时同步未验证。
