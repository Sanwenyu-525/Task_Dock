# ADR-NOVEL-011｜连续性检查 Finding、规则证据与 AI 建议边界

- 状态：**Accepted**（2026-11-27，v112、4 个命令、前端 `continuity` 模块与真实桌面 Dev 验收已完成）
- 日期：2026-11-27
- 依据：[12 故事连续性与逻辑检查](target-v1.1/12-故事连续性与逻辑检查.md)、[16 领域数据模型与迁移策略](target-v1.1/16-领域数据模型与迁移策略.md)、[18 UI/UX、导航与效率规范](target-v1.1/18-UIUX、导航与效率规范.md)、[19 测试、验收与质量门禁](target-v1.1/19-测试、验收与质量门禁.md)
- 关联：[ADR-NOVEL-005](target-v1.1/21-架构决策记录ADR.md)、[ADR-NOVEL-008](ADR-NOVEL-008-故事时间线、叙事呈现与场景规划模型.md)、[ADR-NOVEL-009](ADR-NOVEL-009-人物弧光、关系阶段与StoryThread模型.md)、[ADR-NOVEL-010](ADR-NOVEL-010-正文快照、diff与修订审校模型.md)

## 1. 背景与复用调查

Phase 5 需要把“时间线、场景、线索之间的事实矛盾”变成可复核的问题，但不能自动改写任何创作事实。小说允许有意矛盾、误导叙述、不可靠叙述者和伏笔，因此规则与 AI 只能提出候选，作者拥有最终裁决权。

| 事实 | 现有实现 | Phase 5 缺口 |
|---|---|---|
| 线索回收 | Story Thread 状态、setup/expected/actual 三类弱引用 | 已回收但无实际位置、预期位置已有正文、未回收无 setup 都需要汇总 |
| 故事时间 | Timeline Event 绝对/相对/区间、Presentation、硬约束关系 | 区间倒置、硬顺序冲突、相对锚点缺失需要可定位 Finding |
| 场景一致性 | Scene Plan 地点、场景关联事件、事件呈现 | 场景与事件地点不一致、呈现场景未关联事件需要证据对照 |
| 审校 | Review Round/Issue 已有范围、状态与历史 | 连续性结果不能混入审校问题，也不能自动关闭 Issue |
| AI 接入 | 已有 Agent/operation 基础设施 | 需要只读事实、只写建议的显式导入适配器 |
| 备份 | `EXTENDED_TABLES`、restore_order 白名单 | 四张新表必须进入 Full/Quick 往返与恢复顺序 |

复用结论：Finding 只引用既有对象 ID 与短摘录，不复制正文；运行记录只保存范围、规则、耗时与计数；所有写操作限定在连续性四表。

## 2. 决策

### D1 v112 纯追加四表，Finding 以 fingerprint 去重

`novel_continuity_runs`：

- 范围 `book / chapter / scene`；`book` 的 `scope_id` 必须为空，`chapter / scene` 必须非空。
- 保存规则 ID 数组、来源 `deterministic / heuristic / mixed / ai_suggestion`、状态 `completed / cancelled / failed`、计数、耗时与错误；不保存正文。
- 每项目最多 200 次运行，超出删除最旧记录。

`novel_continuity_findings`：

- 身份：`project_id + fingerprint` 唯一；fingerprint 为 `SHA256(rule_id|target_type|target_id|dedupe_key)`，同一问题重复运行刷新而不新增。
- 字段：规则/版本/标题、来源、严重度、置信度、标题/说明、目标类型/ID/标签、章节/场景范围、状态、首末检出时间、状态原因。
- 状态 `new / accepted / dismissed / fixed / stale`；来源 `deterministic / heuristic / ai_suggestion`；严重度 `high / medium / low`。
- 每项目最多 500 条 Finding。

`novel_continuity_finding_evidence`：

- `(finding_id, project_id)` 复合外键级联；保存 `ref_type / ref_id / role / label / excerpt`，不复制正文。
- 同一 Finding 同一引用与角色唯一；每条最多 10 条证据，摘录最多 500 字。

`novel_continuity_finding_history`：

- 只记录真实状态变化：`from_status / to_status / reason / changed_at`；复合外键级联。

### D2 八条规则：确定性优先，启发式必须说明“可能”

| 规则 | 来源 | 严重度 | 条件 |
|---|---|---|---|
| `thread.resolved_without_actual` | deterministic | high | Thread `resolved` 但无有效 actual 关联 |
| `thread.expected_position_reached` | heuristic | medium | 未回收 Thread 的 expected 章节已有正文或场景已写出 |
| `thread.no_setup_position` | heuristic | low | 未回收 Thread 没有任何有效 setup 关联 |
| `timeline.interval_end_before_start` | deterministic | high | 区间事件可解析的 end 早于 start |
| `timeline.hard_order_violation` | deterministic | high | 硬约束 before/after 与两端绝对时间方向相反或相等 |
| `scene.event_location_conflict` | heuristic | medium | 场景与关联事件都填写地点且不同 |
| `presentation.scene_event_not_linked` | heuristic | low | 呈现挂在场景，但场景关联列表没有该事件 |
| `event.relative_anchor_missing` | deterministic | medium | 相对事件没有有效锚点 |

- 规则版本固定写入 Finding；规则元数据由 snapshot 返回，前端不复制一份判定逻辑。
- 启发式说明只陈述“可能冲突、需要作者确认”，不裁决剧情真假。
- 逐条规则独立选择；只运行选中规则，未选规则不把已有 Finding 转 stale。

### D3 范围、增量与失效

- `book` 处理全部规则；`chapter / scene` 只处理能定位到该范围的目标，范围不匹配的 Finding 不参与 stale 判定。
- 重复运行按 fingerprint 刷新同一 Finding 的说明、证据与 `last_seen_at`；新建/接受但本轮未再检出的结果按范围转 `stale`，驳回保持驳回，**已修复保持终态**。
- `stale` 再次检出回到 `new` 并追加历史；正文/场景/事件变化不直接改 Finding 状态，只在下一次运行时重新计算。
- 状态流转固定：

```text
new       → accepted | dismissed
accepted  → fixed | dismissed
stale     → new | accepted | dismissed
dismissed → new
fixed     → 终态
```

- 状态变化必须填写原因并写历史；`fixed` 无人工回退入口，问题复发由新运行生成新的 Finding。

### D4 AI 建议适配器只读事实、只写候选

- 前端/Agent 显式调用 `novel_continuity_ai_import` 导入候选；本模块不自行调用模型，也不提供“AI 直接修复”入口。
- 单次最多 20 条；每条必须有标题、说明、严重度、置信度、目标类型与目标 ID；目标必须存在且属于同项目。
- 证据最多 9 条 + 自动目标证据；引用必须存在，摘录不复制正文。
- AI Finding 的 `rule_id` 固定为 `ai.continuity_suggestion`，`rule_title` 明确标注建议来源；来源徽标在列表与详情都显示“AI 建议”。
- 导入只写连续性表，正文、章节、时间线、场景、Thread、Issue 均不被修改。

### D4.1 CLI、共享版本与原子响应（2026-12-02）

运行、导入与 Finding 写入复用连接内核心，CLI 的业务、证据/历史、共享版本、运行裁剪、Operation 与完整成功响应同事务。注册 Agent 相同请求只重放原响应，不能用旧请求重跑规则或改写当前结论；历史响应不代表当前快照。

复用 `agent_resource_revisions`：`novel.continuity` 以项目 ID 标识聚合状态，`novel.continuity_finding` 标识单条结果。运行与 AI 导入绑定快照聚合版本；原因编辑/删除绑定单条版本。刷新证据、失效、重新检出、手工处理和删除推进相应版本，固定结论不因重新检出自动退回。聚合版本会使同项目的不同范围运行也可能冲突，换取与人工处理、容量检查和运行记录的一致性，不影响其他项目。

AI 指纹使用校验后的目标和标题，避免空白变体绕过去重；同批重复目标保留原逐条写入的最后一项，容量按唯一 Finding 计算。单批20条；CLI AI 导入上限2 MiB，文件载荷支持超过 Windows argv 的合法批次；不调用模型或写正式事实。

删除仅对 dismissed/fixed/stale 开放，预览指纹包含完整持久字段、证据和历史，同时间戳变更也须重新确认。卷/章/场景删除只解除范围引用并推进受影响 Finding 版本，一次删除只推进一次聚合版本，不改证据、结论和状态历史。审计主体取实际调用方，外层失败全部回滚。

界面保留原因和确认打开时的版本，刷新不能替换旧基线；外部删除或进入终态时仍显示可复制草稿。读取/写会话按项目代次失效，接入模块离开保护和现有 Operation 刷新。原 IPC 新参数可省略，当前界面缺版本时禁止写入；旧业务返回模型保留，版本化快照以展平包装添加字段，无表或迁移变化。实现与证据见[开发记录](../development/novel-continuity-cli.md)，完整完成度以[接入矩阵](10-Agent与外部接口接入规范.md)为准。

### D5 备份、命令与模块边界

- 四表登记 `EXTENDED_TABLES`；restore_order 685–688：runs → findings → evidence → history。
- 四个命令：`novel_continuity_snapshot`、`novel_continuity_run`、`novel_continuity_finding_update`、`novel_continuity_ai_import`。
- 归档项目可读 snapshot；运行、状态更新与 AI 导入均拒绝写入。
- 前端 `ContinuityPanel` 提供范围/规则、运行、摘要、筛选、Finding 列表、证据、历史与状态动作；处理原因必填，归档只读，已修复终态提示。
- 有效的章节证据和场景所属章可通过工作空间对象导航打开正文。返回时按原 Finding 标识定位详情，切换前由工作空间完成正文保存。重跑优先使用同范围最近包含该规则的有效运行配置，空结果按最近完成的实际规则检查说明覆盖范围。导航和报告读取现有记录，作者仍需确认处理结果。
- 发现目标与证据可按当前项目内的原 ID 打开线索、线索关联、时间线事件、时间关系、事件呈现和场景。线索关联的指向失效时仍能查阅原关联和备注；原记录本身缺失时，详情保留历史证据并提示无法打开。返回后按原 Finding ID 定位，保存沿用目标模块的原记录版本检查。时间关系可修改方向、目标和约束，事件呈现可调整章节或场景，也可改为章节级呈现。
- 世界观证据在当前发现中按 ID 去重读取，验明条目归属后才开放导航；世界观详情同样按原 ID 读取，可打开分页之外或同名的条目。更名只更新当前条目，连续性记录保留当时的证据名称和摘录。条目丢失、越出项目或读取失败时都有可区分的结果。
- 本轮完成提示使用实际新增与刷新数，另报转为需复核的条数。运行记录的 `findings_total` 统计项目保留的全部 Finding，既往证据可在单项复检未检出后继续保留。
- Profile 模块由 14 个增为 15 个，`continuity` 归「修订与审校」组；新增能力 `novel.continuity`（available，provider v112）；旧布局自动追加新模块，不迁移旧顺序。
- 本模块不写 Review Issue，也不复用 Issue 状态机；连续性问题与审校问题保持两套事实。

## 3. 备选方案

| 方案 | 结论 |
|---|---|
| 规则直接修正线索/时间线/场景 | 否决：会破坏有意矛盾、误导叙述与伏笔设计 |
| 把连续性结果写成 Review Issue | 否决：范围、证据、去重与运行语义不同，混用会让审校状态机失真 |
| 每次运行新建 Finding，不去重 | 否决：重复运行制造大量重复项，无法跟踪处理状态 |
| 用正文全文作为证据 | 否决：正文变化会让证据漂移并扩大备份体积；只存稳定 ID 与短摘录 |
| 正文保存后自动关闭/自动确认 Finding | 否决：正文变化不等于问题解决，裁决必须由作者完成 |
| AI 直接改事实或自动修复 | 否决：违背 ADR-NOVEL-005，模型只允许产生候选 |
| **四表 + 8 规则 + 4 命令 + 独立 Finding 面板** | **采纳** |

## 4. 影响模块与文件

| 文件 | 变更 |
|---|---|
| `src-tauri/src/commands/novel_continuity.rs` | v112 四表、8 规则、fingerprint/去重/stale、4 命令、AI 导入、7 个单元测试 |
| `src-tauri/src/db/mod.rs` | 在 v111 之后追加 `MIGRATION_112`（v111 为并发文件工作区任务占用） |
| `src-tauri/src/commands/mod.rs`、`src-tauri/src/lib.rs` | 模块声明与 4 命令注册 |
| `src-tauri/src/commands/backup.rs` | 四表 `EXTENDED_TABLES`、restore_order 685–688、Full/Quick 往返断言 |
| `src/workbench/creative/novel/continuity.ts` | 类型、中文标签、过滤、状态流转、定位/时间/置信度格式化 |
| `src/workbench/creative/novel/ContinuityPanel.tsx` | 范围/规则、运行、摘要、筛选、证据、历史、状态动作、归档只读 |
| `src/workbench/creative/novel/ipc.ts`、`modules.tsx`、`novel.css` | 3 个 IPC 包装、模块注册、两栏/窄窗/reduced-motion 样式 |
| `src/workbench/creative/types.ts`、`src/workspace/workspaceProfiles.ts` | `continuity` 模块 ID、能力、15 模块 7 分组、布局白名单 |
| `docs/novel-workspace/16-v1.1...`、`00`、`14`、`target-v1.1/20/21` | 执行记录、索引、路线与 ADR 状态 |

## 5. 验证

- Rust：`cargo check --lib` exit 0；`cargo test --lib novel_continuity` **7/7 passed**（独立 target 构建的测试二进制在本机报 `STATUS_ENTRYPOINT_NOT_FOUND`，改用主 target 重新构建后执行通过），覆盖四表与规则元数据、去重/stale/章节范围与 fixed 终态、区间/硬顺序、场景地点/呈现缺失、AI 不改事实与去重、状态流转/归档只读、项目隔离。
- 备份：`continuity_tables_roundtrip_full_and_quick` **1/1 passed**，Full/Quick 均恢复四表与逐项字段；日志 `cargo-test-backup-final.log`。
- 前端：`continuity.test.ts` **4/4**、`ContinuityPanel.test.tsx` **3/3**、Profile **24/24**，定向合并 **31/31 passed**；小说目录全量 **186/191**，5 条失败均在并发任务的 `AbilityDetailView.test.tsx`/`FactionDetailView.test.tsx`（重复文本断言），不含 Phase 5 文件；布局编辑器测试另因并发 `location` 模块失败，未计入本任务。
- 静态：`npm run typecheck` 在 Phase 5 前端完成时 exit 0；最终复跑 exit 2，3 条错误均在并发任务的 `WorldviewPanel.test.tsx`，不含 Phase 5 路径；本任务 Rust 文件 `rustfmt --check` exit 0；`docs:check` 416 个 Markdown、**0 broken links**、34 条历史归档警告；`arch:guard:json` 10 条 active 均为既有基线、无本任务路径。
- 真机 Dev：隔离库从 Phase 4 的 `user_version=108` 启动，经并发 v109/v111 后执行 v112，最终 `user_version=113`；真实桌面与真实 SQLite 验证 8 规则、6 条 Finding、4 条地点证据、接受/驳回与历史、改事实后 `accepted→stale`、fixed 终态、AI 建议导入不改事实、章节范围增量、重启持久与 quick 备份（manifest counts 5/6/14/11）。
- 验收中修正：`fixed` Finding 在规则不再检出时曾被自动改 `stale`，与终态约定冲突；已限定只有 `new|accepted` 可转 stale，并在单测与真机复跑中确认 fixed 保持。
- 真机结论：**Phase 5 Dev 功能验收通过 12/12**；证据 `tmp/acceptance/novel-phase5-20261127/report.md`、`results.json` 与截图。
- 未做：500 Finding/200 运行上限压力、AI 导入 UI（仅适配器与测试）、规则版本升级迁移、窄窗/DPI/主题矩阵、Release `buildId`。

## 6. 回滚与兼容

- 回滚 UI/命令：停止注册与调用 4 个命令，保留 v112 四表数据；正文、时间线、场景、Thread、Issue 的表与命令不变。
- 回滚迁移：SQLite 删除四表/索引需重建；本工作包不做破坏性回滚，恢复使用包含四表的备份。
- 兼容：v108 旧库启动自动建 v112；旧布局缺 `continuity` 时由 Profile 追加；不修改既有命令签名、设置键或备份 manifest 版本。
- 删除影响：章节 / 卷删除不删 Finding、证据与历史；`scope_chapter_id/scope_scene_id` 置空，`target_id/ref_id/scope_id` 弱引用行保留并标失效；删除前影响经 `novel_chapter_delete_impact` / `novel_volume_delete_impact` 归入 `nulled` / `weakInvalid` 组预读。本能力零迁移。
- 公开契约：四张表、4 个命令、`novel.continuity` 能力 ID 与 restore_order 685–688 为新增契约。

## 7. 未做 / 边界

- 连续性检查只覆盖 8 条规则；知情状态、叙述视角矛盾、语言一致性等未建规则。
- Finding 只能定位到章节/场景/对象级，没有段落级锚点。
- AI 只提供导入适配器，没有模型调用、批量审查任务或自动修复；界面不展示“一键应用”。
- 不自动写 Review Issue，不自动改 Thread 状态，不自动关闭任何问题。
- 500 条 Finding/200 次运行的容量边界、去重和裁剪回滚已有2026-12-02的定向验证；大数据 UI/内存及并发压力测试未执行。

## 8. 显式转入审校（2026-12-08，v152）

作者从发现详情选择适用的审校轮次，核对发现证据与正文基线，然后转成一条打开状态的审校问题。全书、卷、章范围依轮次现有约束判断。确定性结果会重新核对原规则证据，过期检查、正文版本变化或轮次变更都要求重新预览。AI 建议保留其来源分类，状态与作者后续的审校裁决分别记录。

`novel_continuity_review_links` 记录一条发现到一条审校问题的关系，同时冻结转换时的原始发现、证据、状态历史和正文基线。已有相同正文的不可变版本会被复用。没有匹配版本时，预览说明确认后会创建基线快照。基线是作者确认转换时的正文版本。业务核心复用现有审校及快照的写入函数。

同一发现重试转换时沿用已有问题。请求切换轮次或原问题已删时拒绝再建。发现、轮次和问题 ID 采用历史弱引用，当前对象删除后仍可按原 ID 读来源凭证。项目删除会级联来源行。归档可回查，写入受项目门禁保护。转换、快照和关联在同一事务内提交，任一步失败都回滚。

v152 追加一张备份业务表和两个唯一关联约束，旧备份恢复后该表为空。全量和快速备份均保留转换凭证。回退到旧应用时使用升级前数据库副本，新增关联随新版数据留存。连续性检查和审校继续独立维护状态，转换以后由作者复核和关闭。接口见 [Agent 与外部接口接入规范](10-Agent与外部接口接入规范.md)。

## 9. 历次复查与再次检出（v154）

每次实际完成的检查只登记本轮规则和范围所能判断的发现。对在同一规则及范围内再次命中的发现记录「再次发现」。本轮未命中时仍可回查旧证据，旧证据用于对照。AI 建议只登记其提交事实，无法认定规则未命中。运行不存在、运行失败和范围外的发现都不会登记成通过。

每次运行共享一份基线，保留实际结构输入指纹、规则版本、范围及有关章节当时的版本和摘要。观察记录冻结当时的证据和人工状态。作者判断通过原 Finding 历史维护。再次检出保留作者已保存的状态，作者可筛选查看，填写原因后显式重开。只读复查结果按条分页。规则结果说明结构校验所见，不能替代正文的人工语义复核。

`novel_continuity_check_baselines` 和 `novel_continuity_observations` 使用项目作用域。运行裁剪或删除原 Finding 后仍能按旧 ID 回查。删除项目会清理所属记录。完整和快速备份先恢复基线，再恢复引用基线的观察。旧数据没有分次观察时保留原证据和历史。外部只读接口见[接入规范](10-Agent与外部接口接入规范.md)。
