# 一键工作流与场景工作区

把用户确认过的导航目标 / 任务创建 / 场景进入 / 工作现场恢复编排为**可重复执行的白名单动作序列**；
场景工作区把现场 / 应用 / 网页 / 目录 / 工作流组合为「一键进入」的预设环境。
事实优先级与总体约束见仓库根 `AGENTS.md`；本文只记录本模块的架构与契约。

- 入口：完整模式左侧导航「工作流」（Ctrl+7）；场景工作区嵌在工作流页内，不新增导航入口
- 前端：`src/components/workflows/`、`src/store/useWorkflowsStore.ts`、`src/store/useScenarioStore.ts`、
  `src/lib/bridge.ts`（`workflow*` / `scenario*` 段）、契约类型 `src/lib/contracts/models/workflows.ts` 与 `scenes.ts`
- 后端：`src-tauri/src/workflows/`（`mod.rs` 模型与校验、`store.rs` 持久化、`engine.rs` 执行引擎）、
  `src-tauri/src/commands/workflows.rs`、`src-tauri/src/commands/scenario.rs`、`src-tauri/src/desktop_ops.rs`（桌面操作协调）
- 持久化：SQLite 迁移 **v23**（工作流四表）/ **v38**（scenarios）/ **v41**（提醒联动），只追加不改已发布迁移

## 1. 数据模型（迁移 v23）

```
workflows            定义：id / name / description / enabled / sort_order / created_at / updated_at / last_run_at
workflow_steps       编排：step_type（CHECK 白名单）/ params(JSON) / display_order / enabled / on_error(stop|continue)
workflow_runs        运行头：status(稳定态) / current_step_index / total_steps / completed_steps / started_at / finished_at / error
workflow_run_steps   回执：status(六态) / detail / result(JSON 摘要) / started_at / finished_at / operation_id
```

- 外键级联：删工作流 → 步骤 / 运行 / 回执一并删除；`operation_id` 在**执行副作用之前**落库（幂等审计依据）。
- 步骤保存为「整表替换」原子事务（`workflow_replace_steps` / `workflow_save`）：增删改排序共用，失败整体回滚。
- 运行历史保留：每工作流最近 50 条（`prune_runs` 只删运行记录，绝不碰定义与步骤）。

### 备份登记

工作流四表全部登记 `BACKUP_TABLES`（class=workflow）与 `EXTENDED_TABLES`，恢复依赖序：
`workflows → workflow_steps → workflow_runs → workflow_run_steps`。
完整备份全量；快速备份中**定义与步骤全量保存**（用户配置不截断），运行头与回执按
最近 20 次运行截断（`QUICK_WORKFLOW_RUN_LIMIT`，回执按运行子集过滤保证引用完整）。
`scenarios` 与 `shelf_items`（含 `scene_id` 关联列）已随既有表进入备份清单，本轮未新增迁移。

## 2. 步骤类型白名单与参数校验

| 类型 | 参数 | 执行语义 | 校验 |
|---|---|---|---|
| `open_app` | `target_id` | `nav_navigate`（application 目标；优先唤醒已有窗口） | 目标存在且类型匹配，执行时重校验 |
| `open_url` | `target_id` | `nav_navigate`（url 目标） | 同上 |
| `open_path` | `target_id` | `nav_navigate`（file / directory 目标） | 同上 |
| `create_task` | `title`（必填 ≤200）、`description`（≤2000）、`priority`（0~3，默认 2）、`remind_at`（RFC3339 可选）、`advance_minutes`（0~43200） | `create_task_inner`（任务 + 提醒同事务） | 保存与执行双重校验；**每次运行创建新任务**（UI 有明确提示） |
| `restore_workspace` | `snapshot_id` | `workspace::start_restore`（统一恢复门禁），等待其真正退出后返回 | 快照存在；取消位传递给恢复；120s 超时只停止等待，**绝不强制终止系统操作** |
| `enter_scene` | `scene_id` | 调用场景服务逐项进入（**已集成**，复用 `ScenarioEnterGate` 与桌面协调）；工作现场恢复等待真实终态，结果写入步骤回执 | 场景存在；场景/工作流关系图无循环且不超过 3 层 |

安全边界：

- **没有任意 Shell / PowerShell / 脚本下载执行**；步骤类型在 SQL CHECK 与 Rust 枚举双层白名单；
- 前端只传目标 / 快照 / 场景 **ID**，路径与展示名由后端从数据库读取并在执行前重新校验（复用导航模块既有安全层）；
- 参数校验共用 `validate_step`（保存时引用存在性检查 + 执行时重校验，目标可能已被删除）；
- 单工作流步骤数上限 50（`MAX_STEPS`）；
- 场景步骤编辑器从真实场景列表选择 ID；保存和运行前均重验，场景被删除后工作流不能继续运行该步骤；
- 场景/工作流关联组成有向图：保存关联与运行前都会检查直接/间接循环，最多 3 层嵌套。
  **层数口径（2026-11-06 明确）**：一层 = 一条「场景 → 场景关联工作流」边；工作流步骤「进入场景」不计层。
  因此 `场景A → 工作流B → 场景C → 工作流D` 为 2 层；三层允许，第四条关联工作流边在保存与运行前均拒绝。
  校验从图中每个节点起算，保证任一入口（直接进入场景 / 直接运行工作流）展开后都不超过上限。
  进入场景的工作流步骤不会递归启动场景关联工作流，结果明确记为跳过并使该步骤失败，避免抢占全局单运行槽。

## 3. 桌面操作协调（DesktopOperationCoordinator，2026-11-29 起）

会抢夺桌面焦点的操作共用**一个进程内互斥权威** `src-tauri/src/desktop_ops.rs`（`Mutex<Vec<Entry>>` 嵌套条目栈 + Condvar），
取代此前「工作流引擎轮询恢复状态、场景槽与恢复槽各自为政」的分散协调。

### 3.1 参与者与不参与者

| 操作 | 是否占协调槽 | 占用时机 |
|---|---|---|
| 工作流桌面步骤（open_app / open_url / open_path / enter_scene / restore_workspace） | 是 | 每个桌面步骤执行前申请、步骤结束释放 |
| 场景进入（直接进入 / 工作流步骤进入） | 是 | 整个进入过程 |
| 工作现场恢复（`start_restore`） | 是 | 从受理到恢复线程退出（guard 随恢复闭包移动，跨线程释放） |
| `create_task` 等不抢焦点的步骤 | **否** | 永不申请，不受其他桌面操作阻塞 |
| 工作流全局单运行槽（engine `ACTIVE`） | 独立约束 | 「同时最多一个工作流」是产品约束，与桌面互斥正交，保持不变 |

### 3.2 嵌套与重入规则

调用链固定为 **工作流桌面步骤 → 场景进入 → 现场恢复**，协调器按该顺序判定重入：
只有**当前槽内最内层条目的持有线程**发起、且申请类型是该条目的合法子层时，才允许嵌套（压栈），
否则一律冲突拒绝。因此：

- 工作流进入场景、场景内恢复现场都是同一调用链上的嵌套，**不会重复获取自己已持有的锁**（不死锁）；
- 同层重复申请（如场景进入期间再起一个场景进入、工作流步骤内再嵌工作流步骤）按冲突拒绝；
- 槽内条目带令牌，释放按令牌匹配；恢复 guard 跨线程释放时按令牌弹出，迟到的清理不清新槽。

### 3.3 冲突策略

| 冲突 | 策略 |
|---|---|
| 工作流桌面步骤遇到槽被占（场景进入 / 恢复 / 其他工作流步骤） | **有界等待**：轮询申请，上限 30s（`STEP_WAIT_TIMEOUT`），随时可被取消位打断；超时该步骤失败并如实说明，不抢焦点 |
| 直接进入场景遇到槽被占 | **立即拒绝**（可重试 Conflict），不排队、不取消、不驱逐在途进入 |
| 新恢复遇到旧恢复在途 | **替换**：转发取消给旧恢复并等待其退出（≤5s），超时 Conflict |
| 新恢复遇到场景进入 / 工作流步骤在途 | **立即拒绝**（恢复不抢占其他桌面操作） |
| 取消 / panic / 正常返回 | guard RAII：drop 按令牌释放，引擎线程 unwind 同样生效 |

## 4. 执行状态机

### 4.1 运行整体（持久化稳定态）

```
idle ──run──▶ running ──全部步骤完成──▶ completed
               │  ▲
         pause │  │ resume
               ▼  │
             paused          （暂停：当前步骤处理到安全边界后不再推进）
               │
running/paused ──cancel──▶ cancelled   （后续步骤全部 cancelled；已启动的动作不撤销）
running ──失败且 on_error=stop──▶ failed（剩余步骤 cancelled）
running/paused ──应用异常退出──▶ interrupted（启动恢复标记，绝不自动重放）
```

- 过渡态（pausing / cancelling）**只存在于内存与事件流**；持久层只写稳定态，
  `workflow_runs.status` CHECK 约束六种稳定态。**本轮不改 DB 枚举**。
- 步骤回执六态：`pending → running → succeeded | skipped（步骤停用）| failed | cancelled`。
- 失败策略按步骤配置：`stop`（默认，后续 cancelled）或 `continue`（记录失败继续；
  全部步骤处理完后整体仍记 `completed`，失败明细在步骤回执）。
- **展示层状态派生（2026-11-29）**：暂停 / 取消 / 继续的「请求中」过渡、以及「完成但有失败步骤」
  由前端从 `activeRun` 标志位与运行详情回执**派生显示**（`display.ts` 派生函数），不新增 DB 状态：
  - `pauseWorkflow` 成功 → 「暂停请求中」，直到事件 `status=paused` → 「已暂停」；
  - `resumeWorkflow` 成功 → 「继续请求中」，直到事件 `status=running` → 「运行中」；
  - `cancelWorkflow` 成功 → 「取消请求中」，直到事件 `status=cancelled` → 「已取消」；
  - `completed` 且详情含失败步骤 → 显示「完成（含 N 步失败）」；
  - `completed_steps` 只是引擎已处理步数的冗余计数，展示一律从运行详情回执派生
    （已处理 = 非 pending/running 的回执数），避免两处口径分叉。

### 4.2 引擎实现要点（engine.rs）

- **全局单槽**：进程内 `ACTIVE` Mutex<Option<ActiveRun>>，同一时刻最多一个工作流；
  申请槽与建运行在同一锁段完成（锁内只有内存读写与一次 SQLite 事务），彻底消除
  「双击两个请求都通过检查」的竞态；释放只认自己的 run_id。
- **控制位**：`RunControl`（paused / cancelled 原子位 + Condvar）。取消位立即打断
  暂停等待与桌面协调等待；已进入执行的步骤如实完成（不可中断，UI 有明确说明）。
- **桌面互斥**：见第 3 节；会抢焦点的步骤经 `DesktopOperationCoordinator` 有界等待，超时失败。
- **panic 隔离**：单步 `catch_unwind`，执行器异常退出一律记为该步骤 failed；
  槽 guard 为 RAII，引擎线程无论正常 / 取消 / panic 都释放槽。
- **事件推送**：状态迁移点 emit `workflow-run-progress`（payload = 完整运行详情）；
  前端面板挂载期间订阅（`createSubscriptionScope` 引用计数），隐藏时不轮询，
  重新挂载用 `workflow_active` 按需查询。事件缓冲由 Tauri 事件通道承担，无自建队列。

### 4.3 持久化可靠性（2026-11-29 强化）

四条写入路径全部检查结果，**落库失败不得伪装成功**：

1. **副作用前落库（关键路径）**：步骤进入 `running`、写入 `operation_id`、更新 `current_step_index`
   在**同一事务**内完成；事务失败 → **不执行该步骤副作用**，按失败处理并记录诊断日志，
   尽力把步骤标 failed（二次写库失败只记日志，步骤保持 running，由 `recover_stale_runs`
   在下次启动标记「结果未知」）。
2. **步骤回执可靠写入**：回执多字段在**单事务**内写入（故障整体回滚，不产生半写回执）；
   写失败自动重试一次；两次失败 → 该步骤**不得标记 succeeded**，
   转为 failed 处理（应用 `on_error` 策略）并把写入失败原因写入运行 `error` 与诊断日志，
   绝不静默丢回执、不把未知结果标成功。
3. **进度冗余字段**（completed_steps 等）为尽力写入：失败记诊断日志，不阻断执行。
4. **finish_run**：失败自动重试一次；仍失败 → `tracing::error` 记录 run_id 与目标终态，
   运行头保持 running，由启动恢复收敛为 interrupted；绝不把失败标成完成。

## 5. 幂等与异常恢复

- 连续双击「运行」：第二个请求被全局槽拒绝（`Conflict`，可读文案）。
- 重复重试创建任务：`create_task` 步骤**天然不幂等**——每次运行创建新任务（UI 明确
  提示）；同一次运行内每步只执行一次；`operation_id` 落库可审计「哪次运行创建了哪个任务」。
- 已运行应用重复启动：导航层自带的 `nav_prefer_focus` 偏好负责唤醒优先，工作流不额外启停进程。
- 刷新页面 / 重挂载：运行照常在后端推进（事件是推送不是页面状态），重新打开面板即恢复视图。
- 应用异常退出：下次启动 `recover_stale_runs` 把遗留 running / paused 运行标为
  `interrupted`（running 步骤标 failed 并注明「结果未知，请人工确认」、pending 标
  cancelled）；**恢复后不自动重放任何有副作用的步骤**。恢复操作幂等（无遗留行为空操作）。

## 6. 命令清单（commands/workflows.rs，18 个）

定义：`workflow_list` / `workflow_get` / `workflow_create` / `workflow_update` /
`workflow_delete` / `workflow_duplicate` / `workflow_reorder` / `workflow_save` / `workflow_replace_steps`
运行：`workflow_run`（async）/ `workflow_pause` / `workflow_resume` / `workflow_cancel` / `workflow_active`
历史：`workflow_run_detail` / `workflow_last_run` / `workflow_last_run_summary` / `workflow_list_runs`

场景（commands/scenario.rs，7 个）：`scenario_list` / `scenario_get` / `scenario_save` /
`scenario_delete` / `scenario_duplicate` / `scenario_enter`（async）/ `scenario_enter_cancel`

参数 camelCase；控制类命令（pause / resume / cancel）只做槽位读写与标志置位，
**不在 IPC 线程内等待引擎**。

## 7. 场景工作区与异步结果契约

### 7.1 进入流程与语义

- 场景管理位于工作流页内，提供列表、搜索、创建/编辑、删除、复制、进入和逐项结果；工作流编辑器可选择真实场景。
- 进入顺序固定为：现场 → 应用 → 网址 → 目录 → 工作流。工作流放最后（其步骤常依赖前面已打开的应用）。
- 手动进入场景时，同步应用/网页/文件夹结果使用 `ok / skipped / failed`；现场与关联工作流的
  `ok` 只表示已受理。界面订阅现有 `workspace-restore-progress` / `workflow-run-progress` 事件展示
  运行中、完成、失败、取消或部分成功，不新增常驻轮询。
- 场景删除只删除场景定义，不删除其关联工作现场、工作流或真实文件；现场和工作流软引用按既有规则处理。
- 场景编辑器通过 `shelf_items.scene_id` 持久化暂存文件/文件夹关联；一个条目同一时刻归属一个场景，
  保存时在立即事务中校验并更新所有权。路径失效时仍保留稳定 shelf ID；复制场景不转移关联；
  删除场景只解除关联，不删除暂存记录或真实文件。
- 工作现场恢复仍按 `workspace-restore-progress` 每项反馈并经单恢复槽执行；已发出的应用启动不能撤回。
  工作流内等待取消时会按 operation_id 向当前恢复操作定向转发取消并等待其退出；120 秒超时只停止
  等待，不强杀系统操作。当前快照记录 exe、窗口类名和标题用于身份匹配，不含窗口矩形 / DPI 几何恢复。
- **场景步骤回执契约（2026-11-08）**：`enter_for_workflow` 正常进入后一律返回
  `Ok(ScenarioEnterResult)`（gate 冲突、场景不存在等仍为 `Err`）；执行器用 `build_scene_step_receipt`
  把步骤 `result` 写为含 `summary / scene_id / scene_name / total / processed / cancelled / timed_out /
  outcome / items[]` 的 JSON（items 每项 `{index, kind, label, status, detail}`，只含展示名、状态与
  原因，不落窗口标题/路径/HWND）。引擎按 `outcome` 判定步骤：`completed` → succeeded；
  `partial` → failed（`result` 照常保留）；`cancelled` → cancelled 并取消剩余步骤与运行；
  无 `outcome` 字段的回执完全走原成功分支（兼容旧执行器与旧运行记录）。

### 7.2 异步 ID 与事件关联（2026-11-29 强化）

**每次进入是一个独立执行实例**，前端按「执行实例 + 子操作」关联事件，不再按展示名共享进度：

- `ScenarioEnterResult.run_id`：每次进入生成独立 UUID（scenario_run_id），返回给前端作为本实例主键；
- `ScenarioEnterItemResult.ref_id`：异步子操作的真实后端 ID——
  - `snapshot` 项 = 本次恢复的 `operation_id`（`start_restore` 受理后从恢复门禁读取）；
  - `workflow` 项 = 本次启动的工作流 `run_id`（`engine::start_run` 返回值）；
  - 同步项（app / url / folder）无 `ref_id`；
- `workspace-restore-progress` 事件负载新增 `operation_id` 字段（**增量字段**，旧前端忽略不影响）；
- 前端 `progressByItem` 键改为 `kind:runId:refId`；旧结果（无 runId/refId）回退旧 `kind:label` 键，
  迁移期内两套键并存读取，不丢已展示状态；
- 相关性判定按 `ref_id` 精确匹配：不同场景引用同一工作流/同一快照**不共享进度、不互相覆盖**；
  手动运行同一工作流产生的新 run_id 与场景实例记录的 ref_id 不匹配，不会改写旧场景记录。

**事件监听生命周期**：`useScenarioStore` 在模块内建立常驻订阅（不依赖 `ScenarioWorkspaceView`
挂载），面板卸载后事件照常入 store；重挂载时：

1. 常驻订阅已保证运行中实例的进度不丢；
2. 对仍处 accepted/running 的异步项**主动查询终态**：workflow 项用 `workflowRunDetail(refId)`、
   snapshot 项用快照详情 `workspaceGet(snapshotId)` 的 `last_result` 汇总（无恢复记录则保持 accepted），
   查询结果按同一关联规则落地；
3. 已是终态的记录不被旧事件重复改写（终态守卫沿用 `applyWorkflowProgress` 口径）。

## 8. UI 规范

- 全局使用 Design System 语义 Token 与 `src/components/ui/` 共享组件；不建第二套样式系统，
  不写原生 `<select>`、裸 `z-index`；弹层走 `Popover`/`PointerMenu` 统一定位。
- **工作流首页**：保留三栏（左列表 / 中详情 / 右执行带）+ 底部时间线；列表提供搜索过滤；
  统计行只用真实数据源（列表长度 / 启用数 / 全局活动槽 / 最近运行条数），无来源的数字不渲染；
  首用空态给创建入口（新建 / 模板）；最近运行时间线数据来自 `workflow_last_run_summary`。
- **编辑器**：步骤行即配置入口（点击展开参数）；六种动作在类型选择与步骤行使用不同图标；
  模板创建后自动展开第一个待配置步骤；待配置步骤有视觉标识（badge）；
  模板步骤必须配置真实目标才能保存/运行（保存前 `stepDraftError` 校验，运行前后端重验）；
  dirty / 未保存标识 / 返回确认 / 保存防重入与工作流编辑器同款（见 §9）。
- **场景工作区**：卡片展示应用 / 网页 / 文件夹 / 快照 / 工作流 / 暂存资源计数；
  结果类型统一中文名（app→应用、url→网页、folder→文件夹、snapshot→工作现场、workflow→工作流）；
  资源展示**真实名称**（快照名 / 工作流名），不暴露 UUID；进入 / 取消 / 部分成功 / 失败都有状态反馈；
  空态区分「未加载完成」「没有场景」「搜索无结果」。
- **运行详情与历史**：实时与历史统一逐项回执（历史对 `enter_scene` 同样解析 `result` 渲染嵌套清单）；
  时间本地化展示（运行历史列表 / 时间线用本地可读格式）；已处理 / 成功 / 失败 / 跳过按回执区分，
  失败展示原因；不伪造 skipped/failed。

## 9. 编辑保护（工作流编辑器与场景编辑器共用口径）

- **修改检测**：任一字段/步骤变更即置 dirty，头部显示「未保存」标识；
- **离开保护**：返回/取消在有未保存修改时先给页内确认条（继续编辑 / 放弃修改），
  不弹大窗；跨主 Tab 切换经 `useTabGuard` 门禁（保存中拒绝切换，脏时先确认）；
- **防重复提交**：busy 状态 + `busyRef` 同步防重入，保存中按钮禁用；
- **失败保留输入**：保存失败保留全部输入与错误文案，不清空草稿、不关闭编辑器。

## 10. 测试与验收标准

### 10.1 Rust（cargo test --lib）

- 工作流 32 项基线：CRUD / 校验拒绝 / 事务回滚 / 排序 / 运行生命周期与保留 / interrupted 恢复 /
  顺序与失败策略 / 暂停继续 / 取消 / 桌面互斥可取消 / 槽互斥与防迟到清理 / panic 隔离。
- 桌面协调 6 类跨模块并发测试（2026-11-29）：场景进入期间启动工作流 / 工作流运行期间直接进场景 /
  工作流进入场景（重入不死锁）/ 恢复期间其他桌面操作 / 取消与 panic 后释放 / 非桌面任务不受阻。
- 持久化可靠性：SQLite 故障注入（BEFORE UPDATE 触发器 RAISE(ABORT)）验证四条写入路径——
  副作用前落库失败不执行副作用 / 回执写失败不标成功 / 进度冗余失败不断流 / finish_run 失败有诊断不静默。
- 场景：互斥槽 / 删除守卫 / 停止策略 / 回执构造 / ID 契约（run_id / ref_id）。

### 10.2 前端（vitest 分批 + tsc strict）

- useWorkflowsStore / useScenarioStore：单飞、事件关联（执行实例 + ref_id）、卸载重挂载恢复、
  终态守卫、手动运行不覆盖旧记录；
- 场景编辑未保存保护、多场景同工作流 / 多场景同快照不串台；
- 暂停过渡 / 部分失败 / 历史回执 / 模板配置引导（组件测试）。

### 10.3 验收状态

- `cargo test --lib`、`npx tsc --noEmit`、vitest 定向分批、`npm run build` 以**本轮实际执行记录**
  （命令、退出码）为准，不在文档预填结论。
- 真机窗口跳转 / 现场恢复步骤联动 / 深浅主题走查：**NOT VERIFIED（本轮）**——本轮未在真机执行
  进入场景与工作流运行的窗口级验证；此前文档引用的 `tmp/acceptance/one-click-workflows/report.md`
  在仓库内不存在对应存档，按失效引用修正，后续真机验收结果按 AGENTS.md 记录到
  `tmp/acceptance/<task-name>/` 并在此回填。
