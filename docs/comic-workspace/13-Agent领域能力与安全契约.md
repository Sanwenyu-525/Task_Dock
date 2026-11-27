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

当前 `agent_access/domains/comic.rs::OPERATIONS` 登记 13 个操作：

| Operation ID | 资源 | 权限 | 接口 | Revision | Request ID |
|---|---|---|---|---|---|
| `comic.episode.list` | `comic.episode` | ProjectsRead | CLI / MCP / REST | 否 | 否 |
| `comic.episode.get` | `comic.episode` | ProjectsRead | CLI / MCP / REST | 否 | 否 |
| `comic.episode.script.read` | `comic.episode` | ProjectsRead | CLI / MCP / REST | 否 | 否 |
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

`comic.shot.update` 是受控局部写入：只接受可写字段，不改变剧集归属、镜头序号、排序和历史 `asset_refs_json`。REST 使用 `PUT .../comic/shots/{shotId}`，与现有“带 expectedRevision 的幂等更新”语义一致，避免 PATCH 无法使用 `Idempotency-Key` 的入口缺口。

实现状态：P2-2 的 `comic.shot.update` 已实现并通过域层、MCP/CLI/REST 三入口与 OpenAPI 测试；UI 保存分镜已补 revision 基线/推进。P2-3 的 `comic.episode.get` / `comic.episode.script.read` 已实现，剧本分页、UTF-8 边界、项目作用域、审计不含正文与三入口一致性已有测试。真实 Agent 客户端会话、桌面 Runtime 与 Release 未验证。

不能把这张表扩写成完整漫剧 Agent 能力。当前 Agent 没有覆盖剧集/剧本写入、角色/场景写入、Prompt 管理、Skill 快照捕获、生成记录创建、模型生成或视频后期。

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
| 1 | 角色/场景读取详情 | 明确 DTO 和项目作用域 |
| 2 | 受控分镜写入 | revision、引用完整性和幂等 |
| 3 | 剧集/剧本单条读取（P2-3 已实现） | 长文本权限、审计和长度限制 |
| 4 | 剧集/剧本写入 | 版本快照和冲突合并 |
| 5 | Prompt/Skill 快照读取 | 数据最小化 |
| 6 | 外部生成记录创建 | 实际调用证据和不可变快照 |
| 7 | 素材导入/关联 | 文件安全、授权和幂等 |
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
