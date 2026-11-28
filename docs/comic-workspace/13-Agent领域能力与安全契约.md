# 13 · Agent 领域能力与安全契约

> 文档状态：Proposed
> 文档类型：Contract / Security Specification
> 责任模块：漫剧工作空间 + Agent System
> 维护角色：Agent System Maintainer
> 最后更新：2026-11-27
> 最后源码核对：2026-11-27
> 核对基准：P2-3 提交 `1caf46e`
> 适用范围：Agent / Desktop / Shared
> 事实依据：`src-tauri/src/agent_access/domains/comic.rs`、`registry.rs`、`domain_cli.rs`、`domain_mcp.rs`、`domain_import.rs`
> 替代关系：无

---

## 1. 目标

Agent 接入不是把桌面 IPC 命令全部无差别暴露给外部 Agent。每个领域操作必须具备稳定 operation ID、资源类型、读写属性、权限、支持入口、revision/requestId 要求、统一业务用例和安全测试。

## 2. 当前实现能力矩阵

当前 `agent_access/domains/comic.rs::OPERATIONS` 登记 20 个操作：

| Operation ID | 资源 | 权限 | 接口 | Revision | Request ID |
|---|---|---|---|---|---|
| `comic.episode.list` | `comic.episode` | ProjectsRead | CLI / MCP / REST | 否 | 否 |
| `comic.episode.get` | `comic.episode` | ProjectsRead | CLI / MCP / REST | 否 | 否 |
| `comic.episode.script.read` | `comic.episode` | ProjectsRead | CLI / MCP / REST | 否 | 否 |
| `comic.episode.script.update` | `comic.episode` | ProjectsWrite | CLI / MCP / REST | 是 | 是 |
| `comic.prompt.list` | `comic.prompt` | ProjectsRead | CLI / MCP / REST | 否 | 否 |
| `comic.prompt.get` | `comic.prompt` | ProjectsRead | CLI / MCP / REST | 否 | 否 |
| `comic.skill.list` | `comic.skill_snapshot` | ProjectsRead | CLI / MCP / REST | 否 | 否 |
| `comic.skill.get` | `comic.skill_snapshot` | ProjectsRead | CLI / MCP / REST | 否 | 否 |
| `comic.generation.list` | `comic.generation_run` | ProjectsRead | CLI / MCP / REST | 否 | 否 |
| `comic.generation.create` | `comic.generation_run` | ProjectsWrite | CLI / MCP / REST | 否 | 是 |
| `comic.shot.list` | `comic.shot` | ProjectsRead | CLI / MCP / REST | 否 | 否 |
| `comic.media.list` | `comic.media_version` | ProjectsRead | CLI / MCP / REST | 否 | 否 |
| `comic.media.get` | `comic.media_version` | ProjectsRead | CLI / MCP / REST | 否 | 否 |
| `comic.character.list` | `comic.character` | ProjectsRead | CLI / MCP / REST | 否 | 否 |
| `comic.character.get` | `comic.character` | ProjectsRead | CLI / MCP / REST | 否 | 否 |
| `comic.scene.list` | `comic.scene` | ProjectsRead | CLI / MCP / REST | 否 | 否 |
| `comic.scene.get` | `comic.scene` | ProjectsRead | CLI / MCP / REST | 否 | 否 |
| `comic.media.update` | `comic.media_version` | ProjectsWrite | CLI / MCP / REST / File | 是 | 是 |
| `comic.media.adopt` | `comic.media_version` | ProjectsWrite | CLI / MCP / REST / File | 是 | 是 |
| `comic.shot.update` | `comic.shot` | ProjectsWrite | CLI / MCP / REST | 是 | 是 |

`comic.character.get` / `comic.scene.get` 是纯只读详情：不要求 revision/requestId，不写库、不推进 revision。当前 DTO 不返回 revision；后续如果开放角色/场景写入，必须先建立 UI 写基线，再补齐与素材一致的 `expectedRevision` 冲突检测。

`comic.episode.get` 是单集元数据读取，返回与列表相同的摘要字段，并额外提供 `scriptBytes` / `hasScript`，**不返回剧本正文**。`comic.episode.script.read` 是独立的剧本正文读取入口：按 UTF-8 字节偏移分页，默认 32 KiB、单次 16 B–128 KiB，剧本总长度上限沿用桌面保存的 8 MiB；每次成功读取写一条不含正文的 `agent_activity_logs` 审计记录。系统不提供一次返回完整剧本的 Agent 入口，调用方必须沿 `nextOffset` 分页，不能把分页结果拼成完整快照后绕过 revision 写回。本轮不新增独立 capability，`script.read` 仍要求 `ProjectsRead` + 项目授权；长文本风险由独立 operation ID、显式分页参数、总长度上限和审计共同约束。若后续需要按 Agent 单独开关剧本正文，再评估新增 capability 的授权迁移。

`comic.episode.script.update` 是受控全文替换：只写 `script` 与 `updated_at`，不改剧集标题、简介、状态、进度、角色名单或排序。请求必须带 `expectedRevision` 与 `requestId`；正文 ≤240 KiB，操作级 payload ≤244 KiB，现有剧本 >240 KiB 时一律拒绝（包括用短文本截断），空字符串可清空。写入与 `comic.episode` revision 推进在同一事务内完成；响应只返回 `AgentEpisodeSummary` 与 revision，不回显正文。File 入口不纳入本轮，也不新增剧本历史版本表。

`comic.shot.update` 是受控局部写入：只接受可写字段，不改变剧集归属、镜头序号、排序和历史 `asset_refs_json`。REST 使用 `PUT .../comic/shots/{shotId}`，与现有“带 expectedRevision 的幂等更新”语义一致，避免 PATCH 无法使用 `Idempotency-Key` 的入口缺口。

实现状态：P2-2 的 `comic.shot.update` 已实现并通过域层、MCP/CLI/REST 三入口与 OpenAPI 测试；UI 保存分镜已补 revision 基线/推进。P2-3 的 `comic.episode.get` / `comic.episode.script.read` 已实现，剧本分页、UTF-8 边界、项目作用域、审计不含正文与三入口一致性已有测试。P2-4a UI 剧集版本安全前置已实现（`5675910`）；P2-4b `comic.episode.script.update` 已实现并注册 CLI/MCP/REST 与 OpenAPI（`5ee781f`）。P2-5a `comic.prompt.list` / `comic.prompt.get` 已实现（`1d1cbe2`）；P2-5b `comic.skill.list` / `comic.skill.get` 已实现（`3468a97`）；P2-6 `comic.generation.list` / `comic.generation.create` 已实现（`05632c1`），操作总数为 20（15 只读 + 5 写）。目标测试已执行：P2-6 生成记录精确测试 1 passed、`comic` 过滤 49 passed（73.57s）；P2-5b Skill 精确测试 1 passed、`comic` 过滤 48 passed；P2-5a Prompt 精确测试 1 passed、`comic` 过滤 47 passed；P2-4b 的历史证据为精确 1 passed、`comic` 46 passed、`agent_access::` 376 passed。测试二进制默认不设环境变量时需注入 `tests.manifest`，`build.rs` 已提供 `TASK_DOCK_TEST_MANIFEST=1` opt-in 链接。真实 Agent 客户端会话、桌面 Runtime 与 Release 未验证。

不能把这张表扩写成完整漫剧 Agent 能力。当前 Agent 没有覆盖剧集元数据写入、角色/场景写入、Prompt 管理、Skill 快照捕获、模型生成调用或视频后期；`comic.generation.create` 只登记外部工具已经发生的生成事实，不发起生成、不写入输出素材。Agent 文件导入仍为评估结论，未注册操作（见 §15）。

桌面 `ipc.ts` 存在的命令不等于 Agent 已注册同名操作。

## 3. Agent DTO 数据最小化

### 3.1 剧集

`AgentEpisodeSummary` 不返回完整 `script`。列表与单集详情只提供摘要字段、`revision`、`scriptBytes` 和 `hasScript`；剧本正文由 `comic.episode.script.read` 独立分页读取，单次窗口有界，总长度超过 8 MiB 时拒绝，且每次读取写审计但不记录正文。调用方只能沿 `nextOffset` 读取，不能把分页结果当作完整剧本快照写回。

### 3.2 角色与场景

`AgentComicCharacter` / `AgentComicScene` 返回 `id`、`projectId`、名称、定位/描述、排序、时间与 `referenceImage`。`referenceImage` 复用文件引用规则，不返回本机绝对路径。列表与详情使用同一 DTO；详情只按项目作用域查询，不暴露其他项目的资源归属。

### 3.3 分镜

`AgentComicShot` 返回 `id`、`projectId`、`episodeId`、`shotNo`、描述、出场角色、场景、台词、景别、运镜、时长、状态、备注、排序、时间与 `revision`。**不返回历史 `assetRefs`**：该列可能存本机绝对路径，正式素材关联必须通过 `comic.media.list(shot_id)` 查询。列表是当前唯一的分镜读取入口；写入返回最新 DTO 与 revision。

### 3.4 文件引用

Agent `AgentFileRef` 返回相对路径、存在状态和文件类型，不返回本机绝对路径。越界或无法安全验证的路径统一降级为不可访问。

### 3.5 跨项目资源

- 项目通过 `resolve_authorized_project` 确认身份、类型和授权；
- 单条资源读取必须在项目作用域内查找；
- 跨项目资源 ID 与不存在资源应避免返回可枚举的差异信息；
- 未知 `workspace_projects.kind` 必须拒绝，不能回退 general。

## 4. 写操作安全模型

当前素材/分镜写操作保护层包括：

1. 项目授权与 `ai_comic` 领域检查；
2. 活跃项目写入检查；
3. `expectedRevision` 冲突检测；
4. `requestId` 幂等键；
5. `WriteGuard` 与事务；
6. 复用 `comic_media_save_in_conn` / `comic_media_adopt_in_conn` / `comic_shot_update_in_conn`；
7. 写入后推进资源 revision；
8. adopted 切换时同步推进旧版本和新版本 revision；
9. 分镜更新前按项目作用域预检角色/场景引用，跨项目与不存在统一为「资源不可访问」；
10. UI 新建分镜建立 revision=0 基线，UI 保存分镜同事务推进 revision。

分镜可写字段：`description`、`characterIds`、`sceneId`、`dialogue`、`shotSize`、`cameraMove`、`durationSec`、`status`、`note`；`characterIds` 只能使用本集出场名单。不可写字段：`episodeId`、`shotNo`、`sortOrder`、历史 `assetRefs`。`sceneId=""` / `characterIds=[]` 表示显式清空，省略表示保持原值。`durationSec` 必须是非负有限数字；文本长度、状态枚举和引用数量复用 UI 保存校验。

规则：

- 重复 requestId + 相同请求内容不得重复写入；
- 相同 requestId + 不同请求内容必须冲突；
- revision 不匹配必须拒绝旧写入；
- 失败必须回滚，不能留下半写状态；
- Agent 层只编排权限、归属、幂等和 revision，不复制领域 SQL。

## 5. 入口一致性

`registry.rs` 是领域操作元数据唯一注册来源。CLI、MCP、REST、文件导入等入口的 Manifest 和契约测试必须与注册中心对齐。

新增操作时：

- operation ID 采用稳定 `comic.resource.action`；
- 不因前端函数重命名而改变 ID；
- 明确 `interfaces`，不默认所有入口都支持；
- 写操作必须要求 requestId；
- 有并发覆盖风险的写操作必须要求 revision；
- payload 有风险时设置上限；
- 入口适配器只做协议映射，不复制业务规则。

## 6. 建议扩展顺序

| 顺序 | 能力 | 前置 |
|---|---|---|
| 1 | 角色/场景读取详情（P2-1 已实现） | 明确 DTO 和项目作用域 |
| 2 | 受控分镜写入（P2-2 已实现） | revision、引用完整性和幂等 |
| 3 | 剧集/剧本单条读取（P2-3 已实现） | 长文本权限、审计和长度限制 |
| 4 | 剧集/剧本写入（P2-4b 已实现；P2-4a 已补 UI 前置） | 版本快照和冲突合并 |
| 5 | Prompt/Skill 快照读取（P2-5a/P2-5b 已实现） | 数据最小化 |
| 6 | 外部生成记录创建（P2-6 已实现） | 实际调用证据和不可变快照 |
| 7 | 素材导入/关联（P2-7 评估完成，条件式开放、未注册） | 文件安全、授权和幂等 |
| 8 | 生成任务调度 | 14 的 Provider/Job 架构完成后 |

不要为了追求工具数量一次性注册大量操作。

## 7. 写入请求建议

```json
{
  "projectId": "project-id",
  "requestId": "stable-idempotency-key",
  "expectedRevision": 7,
  "payload": {}
}
```

这是建议性示例，不是当前所有操作的真实 schema。每个 operation 必须定义精确字段、幂等窗口、revision 粒度、多资源事务边界和失败恢复方式。

当前 `comic.shot.update` 的 MCP 参数是扁平字段（`project_id`、`shot_id`、可写字段、`expected_revision`、`requestId`），不是上面的通用信封；REST 请求体使用 `snake_case` 字段并同样要求 `expected_revision`。

## 8. 必须禁止

- 通过 Agent 入口绕过项目授权直接 SQL 写库；
- 将桌面 IPC 命令自动映射为所有 Agent 工具；
- 单次返回完整剧本、绝对路径或无关项目字段（剧本正文只允许有界分页，单次上限 128 KiB）；
- 把 Skill 当前内容当作历史快照；
- 将生成记录当成实时 Job；
- 通过 `media.update` 绕过专用 adopt；
- 使用无 revision 写操作覆盖并发修改；
- 让外部 Agent 自行拼路径访问任意本机文件；
- 把 Agent 自我报告作为最终验收证据。

## 9. 测试矩阵

| 主题 | 必须验证 |
|---|---|
| 项目类型/状态 | `ai_comic` 允许；其他 kind 拒绝；archived 只读 |
| 授权 | 未授权项目和权限不足拒绝 |
| 数据最小化 | episode list/detail 不含完整 script；script.read 只返回单页，UTF-8 边界、窗口/总长度上限和审计不含正文 |
| 文件安全 | 不返回绝对路径；拒绝 `..`、symlink、junction |
| 资源隔离 | 跨项目资源与不存在资源不泄露差异 |
| revision | 旧 revision 返回 conflict |
| 幂等 | 重复 requestId 不重复写；不同 payload 冲突 |
| 事务 | 业务失败不留半写状态 |
| 入口契约 | CLI/MCP/REST/File 与 registry 一致 |
| 采用唯一性 | 同一镜头最多一个 adopted |

## 10. 交付要求

提交 operation ID 清单、接口矩阵、权限与资源作用域、请求/响应 DTO、revision/requestId 策略、入口注册证据、自动化测试、实际命令和退出码、未覆盖能力清单。

## 11. P2-4 剧本写入与版本冲突评估（2026-11-27）

> 状态：P2-4 评估完成；P2-4a UI 剧集版本安全前置已实现（`5675910`）；P2-4b `comic.episode.script.update` 已实现并注册（`5ee781f`）；当前为 14 个操作。
> 结论：**条件式开放已落地**。§11.2 的 1、2 已实现，3 仍待验证；P2-4b 按 §11.3 的最小边界实现。

### 11.1 现状审计与 P2-4a 修复

| 事实 | 位置 | 状态/影响 |
|---|---|---|
| UI 剧集保存原本不是事务，也没有 episode revision 基线/推进 | `comic_workspace.rs::comic_episode_save_impl` 原使用 `db.with_conn`；INSERT/UPDATE 后未调用 `ensure_baseline("comic.episode")` / `note_ui_write("comic.episode")` | **P2-4a 已修复**：保存改为 `db.with_transaction`；新建建立 revision=0 基线；更新在业务行同事务推进 revision |
| 剧集排序会改 `updated_at`，原本不推进 revision | `comic_episode_reorder_impl` | **P2-4a 已修复**：每次排序同步 `note_ui_write("comic.episode")`，避免折叠 |
| `effective_revision` 只能把「未计数器的业务改动」折叠为一次 +1 | `agent_access::store::effective_revision`：`counter_at != business_at` 时返回 `counter + 1` | 语义未变；P2-4a 通过每次 UI 保存都推进计数器避免连续保存折叠。测试 `comic_episode_ui_save_advances_revision_and_rejects_stale_token` 覆盖 |
| 没有独立剧本版本表 | 仓库无 `comic_episode_script_versions` 等表；15 §G1 明确不得把 `updated_at` 当历史版本 | revision 只能做并发令牌，不能做历史回滚；本轮不新增版本表 |
| 8 MiB 剧本没有 8 MiB 的 Agent 写通道 | UI `MAX_SCRIPT_BYTES = 8 MiB`；MCP `MAX_BODY = 256 KiB`；REST `MAX_BODY = 1 MiB`；File `MAX_IMPORT_BYTES = 256 KiB` | 整本 8 MiB 剧本无法经 MCP/REST/File 单次写入；P2-4b 使用 240 KiB 全文替换上限 |
| UI 原本没有外部变更令牌 | `ComicEpisode` 有 `updatedAt`，但 `EpisodeSaveInput` 不携带期望时间/版本；保存时整行提交 | **P2-4a 已修复**：新增可选 `expectedUpdatedAt`；UI 提交打开编辑器时的 `updatedAt`；后端事务内比较，不匹配返回 Conflict，禁止静默覆盖 |
| 备份覆盖剧集与 revision 计数器 | `BACKUP_TABLES` 中 `comic_episodes` 为 `all`，`agent_resource_revisions` 已登记 | 恢复后计数器理论上可保留；恢复后 revision 与业务行一致性尚未做恢复测试 |
| 小说章节全文更新是唯一先例，但不能照搬上限 | `novel.chapter.content.update` 为全文替换 + `expectedRevision`，`MAX_CHAPTER_BYTES = 256 KiB` | 256 KiB 正好等于 MCP body 上限，未给 JSON 信封留余量；漫剧写入必须留 headroom |

**P2-4a 实现证据**：`comic` 过滤 **45 passed / 0 failed**（52.65s，`cargo-test-comic-p24a.log`）；`EpisodesPanel.test.tsx` **17 passed**（`episodes-panel-p24a.log`）；`npm run typecheck` exit 0（`typecheck-p24a.log`）。真实 Agent 客户端、桌面 Runtime 与 Release 未验证。

### 11.2 开放写入前必须完成的前置

1. **[已完成 P2-4a]** **UI 保存进入事务并推进 episode revision**：`comic_episode_save_impl` 改为 `db.with_transaction`；新建调用 `ensure_baseline("comic.episode")`；更新读取旧 `updated_at` 后调用 `note_ui_write("comic.episode")`。`comic_episode_reorder_impl` 同样推进 revision。
2. **[已完成 P2-4a]** **UI 外部变更检测**：保存请求增加可选 `expectedUpdatedAt`（复用已返回的 `updatedAt`），后端在事务内比较当前行；不匹配返回冲突，禁止静默覆盖。未改为统一 `revision` 令牌，避免 UI DTO 扩张；如未来统一，再迁移。
3. **[待验证]** **恢复验证**：备份恢复后 `comic_episodes.updated_at` 与 `agent_resource_revisions` 的 `counter_at` 必须一致；否则恢复后的第一次读取会凭空多一版。
4. **[已完成]** **测试前置**：UI 连续保存 2 次 revision 必须变为 2（不能折叠为 1）；旧页面令牌保存必须冲突；归档项目 UI/Agent 均只读已有测试。Agent 写入后 UI 旧令牌保存的交叉场景已随 P2-4b 增加测试代码；`comic` 与 `agent_access::` 过滤测试均通过，测试二进制需注入 `tests.manifest`。

分镜保存已有「事务 + baseline + `note_ui_write`」模式可参考，但分镜 UI 也没有外部变更令牌；该同类风险不在本任务扩大处理，剧本写入必须先解决。

### 11.3 最小写入边界（P2-4b 已实现）

以下契约已落地到 `agent_access/domains/comic.rs` 与 `commands/comic_workspace.rs`；表内决策不变。

| 项 | 决策 |
|---|---|
| Operation ID | `comic.episode.script.update`（只写剧本正文，不改标题/状态/进度/角色名单） |
| 权限与领域 | 复用 `ProjectsWrite`，`DomainKind::Comic`，项目必须 `active`；不新增长文本 capability |
| 接口 | CLI / MCP / REST；**File 不纳入本轮**（File 导入当前 256 KiB，且需要独立信封校验） |
| 请求字段 | `projectId`、`episodeId`、`content`、`expectedRevision`、`requestId` |
| 写入方式 | 全文替换，单事务；**禁止** offset 分块、追加、局部 patch、分页结果拼回写 |
| 内容上限 | `content ≤ 240 KiB`；registry `max_payload_bytes = 244 KiB`，低于 MCP 256 KiB body，预留 JSON 信封。REST 1 MiB 不构成瓶颈 |
| 大剧本保护 | 现有剧本 `> 240 KiB` 时一律拒绝写入（包括用短文本截断），提示改用桌面端；UI 仍可编辑 8 MiB |
| 内容校验 | 拒绝 NUL 等非法控制字符；允许空字符串清空（需在实现中显式测试）；UTF-8 由 Rust `String` 保证 |
| 响应 | `{ episode: AgentEpisodeSummary, revision }`；不返回正文，`scriptBytes` 反映新长度 |
| revision | 必填 `expectedRevision`；不匹配返回 409/Conflict，错误只带当前 revision，不回显正文；写入与 revision 推进同事务 |
| 幂等 | 必填 `requestId`；相同 payload 重放返回首次结果，不同 payload 同 key 冲突 |
| 审计 | 只记录 operation、project/episode、revision、字节数、成功/失败；不记录正文 |
| 历史 | 不新增剧本版本表；revision 不是历史版本。需要回滚/追溯时另立版本快照设计 |
| 元数据写入 | `comic.episode.update`（标题/简介/状态/进度/角色名单）不在本轮；后续如开放，必须共用同一 revision 或拆分资源版本键 |

### 11.4 冲突与合并策略

- `expectedRevision` 只能来自 `comic.episode.get` 的摘要；分页读取不产生写令牌，不能把多页拼接结果当作“已知最新版本”。
- 任一 UI/Agent 写入都推进同一个 `comic.episode` revision。标题/进度等元数据变更也会使剧本写冲突；这是保守但安全的选择，避免跨字段静默覆盖。
- 冲突不自动合并。剧本是叙事文本，行级/段级自动合并可能产生重复剧情或矛盾；调用方必须重新读取摘要（必要时分页读正文）后重试。
- UI 遇到外部变更必须阻断保存并要求重新载入；不得提供“静默覆盖”默认路径。是否提供显式覆盖确认属于 UI 交互决策，不能绕过 revision。
- 不支持“同一请求内部分成功”。全文替换在单事务内完成，失败整体回滚。

### 11.5 版本快照结论

本轮**不新增**独立剧本版本表。`agent_resource_revisions` 是并发计数器，不是内容历史；`updated_at` 也不是历史版本。若产品需要剧本回滚、版本对比或审计留档，应另立需求设计快照表：内容 Hash、来源/actor、保留策略、备份体积与隐私、UI 回滚入口，并按迁移红线追加迁移。不能把 revision 字段伪装成版本历史。

### 11.6 本任务实施 / 未验证

- P2-4 评估本身未写 Agent 写入代码；P2-4a 已补 UI episode 事务、revision 基线/推进与外部变更令牌；P2-4b 已实现 `comic.episode.script.update` 的域层、CLI/MCP/REST 入口、OpenAPI、240 KiB 内容上限、244 KiB payload 上限、现有大剧本拒绝、空字符串清空、`expectedRevision` + `requestId` 与事务内 revision 推进；操作总数为 14。
- Rust 目标测试（MCP/CLI/REST 三入口、幂等重放、旧 revision 冲突、空字符串清空、OpenAPI 路由）已执行：精确测试 1 passed，`comic` 过滤 46 passed，`agent_access::` 过滤 376 passed。测试二进制默认不设环境变量时需嵌入 `tests.manifest`；`build.rs` 已提供 `TASK_DOCK_TEST_MANIFEST=1` opt-in 链接，设置后 `cargo test --lib` 可直接运行。
- 未验证备份恢复后的 revision 一致性。
- 未验证 Agent 写剧本后 UI 旧令牌保存的桌面端交叉场景；测试代码已通过，但未跑真实桌面端到端。
- 未验证真实 Agent MCP 客户端会话、桌面 Runtime、Release `buildId`；P2-4a 的 Rust/前端测试是当前代码层证据，P2-4b 为代码层测试，均不冒充运行时验收。

### 11.7 后续拆分

1. **P2-4a（已完成，`5675910`）**：UI episode revision 安全与外部变更令牌；含 Rust/前端测试。
2. **P2-4b（已实现并执行目标测试，`5ee781f`）**：`comic.episode.script.update` 三入口、OpenAPI、幂等/冲突与空正文测试已加入；精确测试 1 passed，`comic` 46 passed，`agent_access::` 376 passed。测试二进制默认需注入 `tests.manifest`；`build.rs` 已增加 `TASK_DOCK_TEST_MANIFEST=1` opt-in 链接，设置后可直接运行。
3. **P2-4c（可选）**：如产品确认需要历史回滚，再设计剧本版本快照表；不与 P2-4b 捆绑。
4. **P2-4d（可选）**：剧集元数据写入与脚本写入的版本键拆分。

## 12. P2-5a Prompt 版本读取（2026-11-28）

> 状态：`comic.prompt.list` / `comic.prompt.get` 已实现并注册 CLI/MCP/REST 与 OpenAPI（`1d1cbe2`）；
> P2-5a 完成时漫剧 Agent 操作总数为 16；P2-5b 后为 **18**（14 只读 + 4 写）。

### 12.1 边界

- `comic.prompt.list`：分页返回模板元信息（名称、分类、描述、版本数、默认版本 ID/版本号/内容 Hash、时间）；
  **不返回正文**，不返回本机路径。
- `comic.prompt.get`：按不可变 `promptVersionId` 返回版本正文与元信息；正文单次上限
  **240 KiB**（与 P2-4b 一致，必须落在 MCP 256 KiB body 内），超过上限一律拒绝，
  不提供“截断后假装完整”的结果。UI 仍可编辑最大 512 KiB 提示词，Agent 只能读取较小版本。
- 模板与版本必须属于授权项目且项目 `active`；跨项目与不存在使用同一资源错误，不泄露存在性。
- 版本只读：不提供 Agent 创建/修改/设默认提示词；这些仍走 UI。
- 每次读取正文写审计，只记模板 ID、版本号与字节数，不记正文。
- `variables_json` 解析为 `variables` 数组；解析失败按空数组处理，不返回原始 JSON 大字段。

### 12.2 接口

| 操作 | MCP | CLI | REST |
|---|---|---|---|
| `comic.prompt.list` | `taskdock_comic_list_prompts` | `comic prompt list` | `GET /api/v1/projects/{id}/comic/prompts` |
| `comic.prompt.get` | `taskdock_comic_get_prompt_version` | `comic prompt get --prompt-version-id ID` | `GET /api/v1/projects/{id}/comic/prompts/{promptVersionId}` |

### 12.3 实施 / 验证

- 域层：`list_prompts` / `get_prompt`（`src-tauri/src/agent_access/domains/comic.rs`）；
  读取在 `read_snapshot` 同一 SQLite 快照内完成授权、查询与正文上限检查。
- 目标测试：`comic_prompts_are_readable_across_mcp_cli_rest_and_bounded`
  **1 passed / 0 failed**；`comic` 过滤 **47 passed / 0 failed**（64.52s）。
  覆盖 MCP 列表/正文、CLI 正文、REST 列表/正文、OpenAPI、240 KiB 超限拒绝。
- 未验证：真实 Agent MCP 客户端会话、桌面 Runtime、Release `buildId`；`agent_access::`
  全量过滤未在本轮重跑。
- 未实现：Skill 快照列表/正文读取由 P2-5b 补齐；Prompt 创建/修改/设默认仍只走 UI。

## 13. P2-5b Skill 快照读取（2026-11-28）

> 状态：`comic.skill.list` / `comic.skill.get` 已实现并注册 CLI/MCP/REST 与 OpenAPI（`3468a97`）；
> 漫剧 Agent 操作总数为 **18**（14 只读 + 4 写）。

### 13.1 边界

- `comic.skill.list`：分页返回快照元信息（`id`、`sourceSkillId`、`skillName`、`declaredVersion`、`contentHash`、`snapshotFingerprint`、`fileCount`、`contentBytes`、`createdAt`）；可选 `skill_id` 过滤；
  **不返回正文**，不返回 `content_snapshot` 与 `files_manifest_json`。
- `comic.skill.get`：按 `snapshotId` 返回快照正文与元信息（`content`、`filesManifestHash`、`snapshotFingerprint`、`fileCount`、`contentBytes`）；正文单次上限
  **240 KiB**（与 Prompt、剧本写入口一致，必须落在 MCP 256 KiB body 内），超过上限一律拒绝，
  不提供截断或分页。
- 快照必须属于授权项目且项目 `active`；跨项目与不存在使用同一资源错误，不泄露存在性。
- 快照只读：不提供 Agent 捕获/修改/删除 Skill 快照；捕获仍走 UI 能力中心。
- 每次读取正文写审计，action `comic.skill.get`，detail 只记 `sourceSkillId`、字节数与
  `snapshotFingerprint`，不记正文。
- `fileCount` 由 `files_manifest_json` 中非目录项统计；清单解析失败按 0 处理，不返回原始 JSON。

### 13.2 接口

| 操作 | MCP | CLI | REST |
|---|---|---|---|
| `comic.skill.list` | `taskdock_comic_list_skill_snapshots` | `comic skill list [--skill-id ID]` | `GET /api/v1/projects/{id}/comic/skill-snapshots?skillId=...` |
| `comic.skill.get` | `taskdock_comic_get_skill_snapshot` | `comic skill get --snapshot-id ID` | `GET /api/v1/projects/{id}/comic/skill-snapshots/{snapshotId}` |

### 13.3 实施 / 验证

- 域层：`list_skill_snapshots` / `get_skill_snapshot`（`src-tauri/src/agent_access/domains/comic.rs`）；
  读取在 `read_snapshot` 同一 SQLite 快照内完成授权、查询与正文上限检查。
- 目标测试：`comic_skill_snapshots_are_readable_across_mcp_cli_rest_and_bounded`
  **1 passed / 0 failed**；`comic` 过滤 **48 passed / 0 failed**。
  覆盖 MCP 列表/正文、CLI 正文、REST 列表/正文、OpenAPI、列表不返回正文、`fileCount` 统计与
  240 KiB + 1 字节超限拒绝。
- 未验证：真实 Agent MCP 客户端会话、桌面 Runtime、Release `buildId`；`agent_access::`
  全量过滤未在本轮重跑。
- 未实现：Skill 快照捕获/删除、正文分页或大文件例外；当前超过 240 KiB 一律拒绝。

## 14. P2-6 外部生成记录创建（2026-11-28）

> 状态：`comic.generation.list` / `comic.generation.create` 已实现并注册 CLI/MCP/REST 与 OpenAPI（`05632c1`）；
> 漫剧 Agent 操作总数为 **20**（15 只读 + 5 写）。

### 14.1 边界

- `comic.generation.list`：分页返回生成记录摘要，可按 `episode_id` / `shot_id` 过滤；`shot_id` 必须属于项目，
  传入 `episode_id` 时还必须属于该剧集。返回 `AgentGenerationRun`，**不返回** `renderedPromptSnapshot`、
  上下文明细 JSON 与 `parameters_json`，只给 `renderedPromptBytes`，避免一次响应放大与提示词泄漏。
- `comic.generation.create`：只登记**外部工具已经发生**的生成事实，不发起模型调用、不生成素材、不写输出素材 ID。
  新增的是追加型记录，因此不要求 `expectedRevision`；`requestId` 必填，同一请求重放返回同一条记录。
- 归属校验复用桌面业务核心：项目必须 `active`；剧集必须属于项目；可选镜头必须属于项目且属于该剧集；
  可选 Skill 快照必须属于项目；输入素材必须存在且属于项目；提示词版本必须存在且其模板属于项目。
  跨项目与不存在统一使用资源错误，不泄露归属。
- `rendered_prompt_snapshot` 必填、非空，按 UTF-8 字节 **≤240 KiB**；服务端**不重新渲染、不截断、不覆盖**，
  原样保存外部工具实际收到的提示词。操作级 payload **≤244 KiB**，与 MCP 256 KiB body 上限留出信封余量。
- 其余字段沿用桌面校验：模型提供商/名称/版本各 ≤120 字符；`seed` ≤120；`external_job_id` ≤240；
  `note` ≤2,000；`parameters_json` ≤64 KiB；`input_media_ids` ≤50 个且必须属于项目。`output_media_ids`
  由后续素材关联产生，本轮不接受 Agent 直接写入。
- 服务端仍用项目真实上下文生成 `context_snapshot_json` 供 UI/追溯使用，但该字段不进入 Agent DTO，
  也不回显给调用方。
- 写入经 `OperationGuard` 记录 `resource_kind=comic.generation_run`、`resource_id=<run id>`；
  不新增生成记录历史表、不推进任何 revision 基线。桌面创建命令与 Agent 共用
  `comic_generation_record_create_in_conn`，列表共用 `comic_generation_record_list_page_in_conn`，避免两套 SQL。
- 未实现：生成任务状态机、异步 Job/Run 分离、模型调用、输出素材自动关联、生成记录删除/修改、
  生成记录 revision 与事件广播。Agent 写入后 UI 仍依赖现有 `loadAll()` 刷新，多面板实时一致性未验证。

### 14.2 接口

| 操作 | MCP | CLI | REST |
|---|---|---|---|
| `comic.generation.list` | `taskdock_comic_list_generation_runs` | `comic generation list [--episode-id ID] [--shot-id ID]` | `GET /api/v1/projects/{id}/comic/generation-runs?episodeId=...&shotId=...` |
| `comic.generation.create` | `taskdock_comic_create_generation_run` | `comic generation create --project-id ID --episode-id ID --prompt-version-id ID (--rendered-prompt TEXT \| --rendered-prompt-file PATH) --model-provider P --model-name N --model-version V [...]` | `POST /api/v1/projects/{id}/comic/generation-runs` |

CLI 可选参数：`--shot-id`、`--skill-snapshot-id`、`--parameters-json`、`--seed`、`--input-media-ids a,b`、
`--external-job-id`、`--note`；REST body 使用 camelCase，路径中的 project 覆盖 body 的 `projectId`，
`Idempotency-Key` 承载请求 ID，成功返回 **201**。

### 14.3 实施 / 验证

- 域层：`AgentGenerationRun`、`list_generations`、`create_generation_in_conn`、
  `create_generation_with_guard`、`create_generation_with_request`、`rebuild_committed_generation`
  （`src-tauri/src/agent_access/domains/comic.rs`）。
- 桌面核心：`comic_generation_record_create_impl` 拆为事务 wrapper + `pub(crate)` 事务内实现；
  列表拆出 `comic_generation_record_list_page_in_conn` 并保留原全量 wrapper；
  `read_generation_run` 提升为 `pub(crate)`；`ComicGenerationRecordInput` 增加 `Serialize` 与
  `seed` / `external_job_id` / `note` 的 `serde(default)`。
- 入口：MCP 工具与精确 schema、CLI `comic generation list|create`、REST 两条路由、OpenAPI 登记、
  `operations::describe_rest_write` 的 POST 映射与 `rest.rs` 的 `comic.generation_run` 已提交恢复分支。
- 目标测试 `comic_generation_runs_are_created_and_read_across_mcp_cli_rest`
  **1 passed / 0 failed**；`comic` 过滤 **49 passed / 0 failed**（73.57s）。
  覆盖 MCP 创建与同 `requestId` 重放、MCP 列表、REST 201、CLI 创建、只读能力拒绝
  （`AGENT_ERROR` + 缺少 `projects.write`）、DTO 不含提示词正文与 `renderedPromptBytes` 统计、
  240 KiB + 1 字节超限拒绝、OpenAPI 路由断言。
- 未验证：真实 Agent MCP 客户端会话、桌面 Runtime（该能力无桌面入口）、Release `buildId`；
  `agent_access::` 全量过滤未在本轮重跑。主工作区整体 `cargo test` 仍被其他任务改动阻塞，
  本轮在 `tmp/acceptance/comic-p2-20261127/isolated-p22` 隔离源码快照执行，证据见
  `cargo-test-p26.log`、`cargo-test-comic-p26.log`、`report-p2-6.md`。

## 15. P2-7 Agent 文件导入评估（2026-11-28）

> 状态：**评估完成，未注册操作**。当前 HEAD 不开放 `comic.media.import`；完成 §15.3 的 P1–P5 前置后，
> 按 §15.2 最小契约仅开放 File 通道。完整证据与源码行号见
> `tmp/acceptance/comic-p2-20261127/report-p2-7.md`。

### 15.1 结论

条件式开放。File 入口基础设施已经存在，且 `comic.media.update` / `comic.media.adopt` 已是两个 File 写操作，
但**不能把桌面 `comic_media_import` 直接映射成 Agent 工具**：桌面命令没有 Principal、requestId、revision，
其 `validate_ref_path` 只检查空、≤4096 字节、控制字符与绝对路径，不检查 `..`、symlink/junction 或项目根包含。
若现在开放，Agent 可让桌面导入链路登记项目根之外或链接路径，再由桌面预览读取本机文件，属于高风险的路径越界。

### 15.2 最小契约（开放时采用）

- 操作 ID `comic.media.import`；`ProjectsWrite`；`DomainKind::Comic`；项目 `active`；
  `interfaces` 起步仅 `[File]`，不同时开 CLI/MCP/REST。
- 输入信封（snake_case）：`media_kind`（`image` / `video` / `other`）、`target`
  （`shot_id` / `character_id` / `scene_id` 三选一且只能一个，必须属于当前项目）、
  `source_rel_path`（**相对项目根**、非绝对、≤4096 字节、无控制字符、无 `..` 段、非 symlink/junction）、
  `content_hash`（sha256 小写 hex，服务端复核与文件实际 Hash 一致）、可选 `version_label`（≤240）/
  `review_note`（≤4000）、条件 `expected_revision`（目标已有 revision 基线时必填，不一致返回 `CONFLICT`）。
- 路径策略：Agent 只提交相对路径 + Hash；服务端用项目根解析并逐段 `symlink_metadata`，命中链接/重解析点即拒绝；
  复用 `project_relative_path` 拒 `..`、盘符、UNC、冒号、结尾空格/点；落库只存项目内相对引用，不存绝对路径。
  本阶段只登记引用，**不复制文件**。
- 失败语义：类型/路径越界/链接/超限/Hash 不符 → `VALIDATION_ERROR`；目标跨项目或不存在 → `NOT_FOUND`；
  revision 冲突或同路径同 Hash 内容不同 → `CONFLICT`；无写能力或目录策略 `Off` → `FORBIDDEN`；
  租约被他人持有 → `UNAVAILABLE`。File 通道无 requestId，以 `claim_key(source_rel_path, media_kind,
  content_hash, "file-import")` 的导入租约做幂等，`AlreadyImported` 返回既有 `media_id`；需在契约中显式声明
  该豁免及替代依据。
- 审计只记 `media_kind`、相对路径、内容 Hash 与字节数，不记绝对路径、不记文件内容；新建版本必须在同一事务内
  `ensure_baseline`，避免首次读取 effective revision 为 0。

### 15.3 前置与风险

前置：**P1 路径安全基线（阻断项）**——新增服务端根内解析与链接拒绝；**P2 revision 基线**——导入事务内
`ensure_baseline`；**P3 目录策略定级**——明确 `Trusted` 目录下 Agent 写入是否允许无人工确认自动放行；
**P4 审计最小化**——只记相对路径 + Hash；**P5 契约测试**——把新操作纳入 File 一致性契约
（`supported_kinds` / 能力 / registry / File 接口 / `resource_table` 五断言）。

主要风险：R1（高）复用桌面导入会登记根外/链接路径，缓解为 P1；R2（中）`Trusted` 目录无人工确认；
R3（中）File 无 requestId 与“写操作必须 requestId”的口径不对称，需显式豁免；R4（中）只登记不复制，
原文件移动/删除后素材失效；R5–R7（低）素材文件无大小上限、无引用计数/孤立清理、无事件广播。

明确不纳入：目录遍历/批量/递归/通配符导入、读取任意本机文件内容、绝对路径、把桌面 IPC 映射为 Agent 工具、
受控复制到项目 assets、素材版本历史表、引用计数与孤立回收、批量批准命令、把 File 接到
`comic.shot.update` / `comic.episode.script.update`。

