# 收集与暂存 V2：测试与验收计划

> 文档状态：Proposed
> 文档类型：Test Plan / Acceptance Plan
> 责任模块：Collection / Shelf / Notes
> 维护角色：QA / Architecture Governance
> 最后更新：2026-12-03
> 最后源码核对：2026-12-03
> 核对基准：`82ca810` + 当前未提交工作树
> 适用范围：Shared
> 实现状态：implemented（P1–P6 代码与定向自动化已落地；P7 运行态与集成验收未完成）
> 验证证据：`docs/acceptance/collection-notes-v2-2026-12-03/report.md`（第二轮修复后的定向 Rust/前端测试与静态检查；运行态未执行）
> 验收结论：CONDITIONAL_PASS（自动化层通过；运行态未验证）
> 替代关系：无

## 1. 验收原则

必须分别记录：
- 已实现：源码有实现；
- 已测试：存在对应测试；
- 已验证：本轮实际执行通过；
- 未验证：缺少本轮证据；
- 验收结论：PASS / CONDITIONAL_PASS / FAIL / BLOCKED。

单元测试通过不能替代 Tauri/Windows 运行态验证。

## 2. 测试分层

### Domain / Rust
输入校验、事务原子性、FK/弱引用、唯一索引和幂等、revision CAS、文件路径安全、copy/move、backup restore。

### Store / TypeScript
状态更新、分页游标、异步响应 token、selection、部分失败结果、revision 冲突、计数一致性。

### Component
空态、loading/error、多选、弹窗、焦点、键盘、主题、响应式。

### Runtime / Tauri
OLE 拖出、Alt 内部拖拽、Windows 真实目录 copy/move、目标目录失效、文件占用、权限拒绝、多显示器/DPI、WebView2 焦点和弹窗。

## 3. 分区与拖拽测试

| ID | 场景 | 预期 |
|---|---|---|
| SG-01 | 新建自定义分区 | 分区出现，item_count=0 |
| SG-02 | 空分区 | 标题和 drop zone 仍显示 |
| SG-03 | 重名（大小写差异） | 后端拒绝 |
| SG-04 | 重命名 | item group_id 不变 |
| SG-05 | 删除自定义分区 | 条目归默认，不删 Shelf item |
| SG-06 | 删除内置分区 | 拒绝 |
| SG-07 | 完整分区重排 | sort_order 连续且稳定 |
| SG-08 | 重排缺 ID/重复 ID | 整批拒绝 |
| SG-09 | 批量归组成功 | 单事务完成 |
| SG-10 | 批量归组含不存在 ID | 整批回滚 |
| SG-11 | 目标分区并发删除 | 不出现半迁移 |
| SG-12 | Alt 拖到分区 | group_id 更新 |
| SG-13 | Alt 拖到垃圾桶 | 既有删除流程不回归 |
| SG-14 | 普通拖动 | OLE 拖出不回归 |
| SG-15 | pointercancel / blur | 手势清理 |
| SG-16 | mixed folder/file | 明确拒绝或按批准策略处理 |
| SG-17 | 多分区分页 | 计数与已加载数量区分 |

## 4. 分区投递测试

| ID | 场景 | 预期 |
|---|---|---|
| GD-01 | reference file copy | 目标有副本，源保留 |
| GD-02 | reference file move | 源路径更新，Shelf ID 不变 |
| GD-03 | folder copy/move | 目录结构和内容校验正确 |
| GD-04 | managed copy | 导出副本 |
| GD-05 | managed move | 明确拒绝 |
| GD-06 | link/text | 明确显示不支持 |
| GD-07 | missing source | 逐项跳过/失败 |
| GD-08 | target unavailable | 执行前拒绝 |
| GD-09 | target changed after preview | 后端重新校验并拒绝不安全目标 |
| GD-10 | same-name skip | 不覆盖 |
| GD-11 | rename conflict | 新名称正确 |
| GD-12 | >200 entries | 不静默截断 |
| GD-13 | partial failure | 逐项报告 |
| GD-14 | retry failed only | 已成功项不重复处理 |
| GD-15 | last_used_at | 仅成功后更新 |

必须在真实 Windows 文件系统验证关键 copy/move，不以 mock 测试替代。

## 5. 专注处理测试

| ID | 场景 | 预期 |
|---|---|---|
| FM-01 | 启动会话 | 固定当前 filter 和快照上界 |
| FM-02 | 下一条 | 正确推进 |
| FM-03 | 上一条 | 返回已浏览条目 |
| FM-04 | 新捕获加入 | 不插入当前会话 |
| FM-05 | 同时间戳记录 | cursor 不漏不重 |
| FM-06 | mark handled | 状态变化且不重复出现 |
| FM-07 | convert task | 幂等，task_id 正确 |
| FM-08 | send shelf | 原 Capture 保留 |
| FM-09 | append note | 来源关系与正文同时成功 |
| FM-10 | 操作失败 | 停留当前条目 |
| FM-11 | 下一页失败 | 当前内容保留 |
| FM-12 | A 会话迟到响应 | 不污染 B 会话 |
| FM-13 | 快捷键在输入框 | 不触发 |
| FM-14 | Esc 退出 | 焦点恢复 |
| FM-15 | 结束统计 | 与本次会话动作一致 |

## 6. 批量 Capture 测试

| ID | 场景 | 预期 |
|---|---|---|
| CB-01 | 多选当前加载条目 | 选择数准确 |
| CB-02 | select loaded | 不冒充全库全选 |
| CB-03 | 超过 100 | 拒绝并提示 |
| CB-04 | filter 变化 | 选择清理或明确确认 |
| CB-05 | batch mark | 仅 inbox 改 handled |
| CB-06 | converted | 不降级 |
| CB-07 | batch convert task | 每条独立事务，部分成功可报告 |
| CB-08 | 已 converted 重试 | 不重复建任务 |
| CB-09 | batch send shelf | 指定分区正确 |
| CB-10 | send shelf 重试 | 同 capture/group 不重复创建 |
| CB-11 | attachment | 不自动转移 |
| CB-12 | batch append note | 单事务、来源幂等 |
| CB-13 | partial error | 失败项保留选择 |
| CB-14 | bulk delete | 首期 UI 不出现 |

## 7. 追加到已有笔记测试

| ID | 场景 | 预期 |
|---|---|---|
| AN-01 | 单条追加 | 正文与来源关系成功 |
| AN-02 | 多条追加 | 顺序稳定 |
| AN-03 | 重复追加 | 不重复正文 |
| AN-04 | 来源缺失 | 整批回滚 |
| AN-05 | note revision mismatch | Conflict，无写入 |
| AN-06 | 正文超限 | 整批拒绝 |
| AN-07 | DB 写入失败 | 正文/关系不出现半套 |
| AN-08 | capture 删除 | 来源失效但 Note 保留 |
| AN-09 | legacy source_capture_id | 回填关系后旧定位仍有效 |
| AN-10 | NoteEditor dirty draft | 先 flush，不能覆盖草稿 |
| AN-11 | 两窗口同时编辑 | revision 冲突被正确处理 |
| AN-12 | 附件 | 仍留在 Capture，不静默迁移 |

## 8. 笔记分类与标签测试

- 分类新建、重命名、删除、排序；
- 删除分类后笔记变未分类；
- 分类名大小写重复；
- 标签 trim、大小写去重、长度/数量上限；
- 标签 rename 冲突合并；
- 分类+标签+全文搜索组合；
- 精确总数和分页；
- metadata 修改不递增正文 revision；
- 自动保存和冲突流程不回归；
- 移动端 patch 不清空；
- 备份恢复保留分类/标签。

## 9. 笔记引用 Shelf 测试

- 一对多、多对多关系；
- 重复关联拒绝；
- 移动分区后 ID 引用仍有效；
- Shelf item soft delete 后引用失效；
- undo restore 后引用恢复；
- purge 后引用仍可显示失效；
- 删除 Note 只删关系；
- unlink 失效引用成功；
- 不泄露磁盘路径；
- backup restore 缺失弱引用目标时不阻断。

## 10. UI / 视觉验收

三个 Tab 分别覆盖 Light/Dark、1280/960/719/600/360 内容宽、125%/150% DPI、空数据/满数据、超长名称/正文、多选/批量工具栏、Focus Mode、分区折叠/拖拽、投递预览/部分失败、分类标签、Shelf 引用失效、焦点恢复和键盘导航。

## 11. 文档与工程门禁

实施阶段执行前核对 `package.json` 当前命令，不凭记忆运行脚本。

至少检查：
- 定向 Vitest；
- Rust 领域测试；
- typecheck；
- Vite build；
- docs:check / docs:check:strict；
- `git diff --check`；
- backup/restore 专项；
- 真实 Tauri/Windows IO。

记录每条命令、退出码、日志路径和未覆盖范围。

## 12. 最终验收模板

| 功能 | 实现 | 测试覆盖 | 本轮执行 | 运行态 | 结论 |
|---|---|---|---|---|---|
| 分区管理（CRUD/外观/排序） | 已实现 | `part_06` + `ShelfGroupManager.test` 2 例 | 已执行：Rust 12/12、前端 45/45（含 store） | 未验证 | CONDITIONAL_PASS |
| 跨分区拖拽（Alt 拖动/文件夹排除） | 已实现 | `useShelfInternalDrag` + 组件用例 | 已执行（前端定向） | 未验证 | CONDITIONAL_PASS |
| 分区投递（preview/deliver/skipped 明细） | 已实现 | `group_delivery` 6 个 Rust 用例 + `ShelfGroupDeliveryDialog` 2 例 | 已执行：全部通过 | 未验证 | CONDITIONAL_PASS |
| 专注处理（ingest_seq 高水位、状态机、焦点） | 已实现 | `quick_capture` 62 例 + `CaptureFocusPane` 6 例 | 已执行：全部通过 | 未验证 | CONDITIONAL_PASS |
| 批量处理（批量投递/批量转任务报告） | 已实现 | `useCaptureStore` 26 例 + `CaptureDeliveryDialog` 2 例 + `CaptureInboxPanel` 42 例 | 已执行：全部通过 | 未验证 | CONDITIONAL_PASS |
| 追加笔记（多来源、CAS 基线） | 已实现 | `notes` 21 例 + `CaptureAppendDialog` 3 例 | 已执行：全部通过 | 未验证 | CONDITIONAL_PASS |
| 分类标签 | 已实现（`notes_tag_rename` 未实现） | `notes` 用例 + `NotesPanel` 8 例 | 已执行：全部通过 | 未验证 | PARTIAL |
| Shelf 引用（弱引用/失效禁用） | 已实现 | `notes` 用例 + `NoteEditor` 10 例 | 已执行：全部通过 | 未验证 | CONDITIONAL_PASS |

> 证据：`docs/acceptance/collection-notes-v2-2026-12-03/report.md` §5（命令、退出码、日志路径）。
> 本表为第二轮复跑结论；「运行态」列未验证，是整体结论只能记 CONDITIONAL_PASS 的原因。
