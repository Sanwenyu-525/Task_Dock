# 13 · Agent 领域能力与安全契约

> 文档状态：Proposed
> 文档类型：Contract / Security Specification
> 责任模块：漫剧工作空间 + Agent System
> 维护角色：Agent System Maintainer
> 最后更新：2026-11-27
> 最后源码核对：2026-11-27
> 核对基准：P2-1 主提交 `f883ff3`（含后续 REST 路由补全）
> 适用范围：Agent / Desktop / Shared
> 事实依据：`src-tauri/src/agent_access/domains/comic.rs`、`registry.rs`、`domain_cli.rs`、`domain_mcp.rs`、`domain_import.rs`
> 替代关系：无

---

## 1. 目标

Agent 接入不是把桌面 IPC 命令全部无差别暴露给外部 Agent。每个领域操作必须具备稳定 operation ID、资源类型、读写属性、权限、支持入口、revision/requestId 要求、统一业务用例和安全测试。

## 2. 当前实现能力矩阵

当前 `agent_access/domains/comic.rs::OPERATIONS` 登记 10 个操作：

| Operation ID | 资源 | 权限 | 接口 | Revision | Request ID |
|---|---|---|---|---|---|
| `comic.episode.list` | `comic.episode` | ProjectsRead | CLI / MCP / REST | 否 | 否 |
| `comic.shot.list` | `comic.shot` | ProjectsRead | CLI / MCP / REST | 否 | 否 |
| `comic.media.list` | `comic.media_version` | ProjectsRead | CLI / MCP / REST | 否 | 否 |
| `comic.media.get` | `comic.media_version` | ProjectsRead | CLI / MCP / REST | 否 | 否 |
| `comic.character.list` | `comic.character` | ProjectsRead | CLI / MCP / REST | 否 | 否 |
| `comic.character.get` | `comic.character` | ProjectsRead | CLI / MCP / REST | 否 | 否 |
| `comic.scene.list` | `comic.scene` | ProjectsRead | CLI / MCP / REST | 否 | 否 |
| `comic.scene.get` | `comic.scene` | ProjectsRead | CLI / MCP / REST | 否 | 否 |
| `comic.media.update` | `comic.media_version` | ProjectsWrite | CLI / MCP / REST / File | 是 | 是 |
| `comic.media.adopt` | `comic.media_version` | ProjectsWrite | CLI / MCP / REST / File | 是 | 是 |

`comic.character.get` / `comic.scene.get` 是纯只读详情：不要求 revision/requestId，不写库、不推进 revision。当前 DTO 不返回 revision；后续如果开放角色/场景写入，必须先建立 UI 写基线，再补齐与素材一致的 `expectedRevision` 冲突检测。

实现状态：P2-1 的四个只读入口（list/get × character/scene）DTO 已统一并接入三入口；域层、MCP/CLI/REST、跨项目不可区分测试见 20 的执行状态与 `tmp/acceptance/comic-p2-20261127/`。真实 Agent 客户端会话与 Release 未验证。

不能把这张表扩写成完整漫剧 Agent 能力。当前 Agent 没有覆盖剧集/分镜/角色/场景写入、Prompt 管理、Skill 快照捕获、生成记录创建、模型生成或视频后期。

桌面 `ipc.ts` 存在的命令不等于 Agent 已注册同名操作。

## 3. Agent DTO 数据最小化

### 3.1 剧集

`AgentEpisodeSummary` 不返回完整 `script`。列表只提供摘要字段和 revision。完整剧本文本如需开放，必须单独设计权限、长度限制、审计、缓存和写回冲突策略。

### 3.2 角色与场景

`AgentComicCharacter` / `AgentComicScene` 返回 `id`、`projectId`、名称、定位/描述、排序、时间与 `referenceImage`。`referenceImage` 复用文件引用规则，不返回本机绝对路径。列表与详情使用同一 DTO；详情只按项目作用域查询，不暴露其他项目的资源归属。

### 3.3 文件引用

Agent `AgentFileRef` 返回相对路径、存在状态和文件类型，不返回本机绝对路径。越界或无法安全验证的路径统一降级为不可访问。

### 3.4 跨项目资源

- 项目通过 `resolve_authorized_project` 确认身份、类型和授权；
- 单条资源读取必须在项目作用域内查找；
- 跨项目资源 ID 与不存在资源应避免返回可枚举的差异信息；
- 未知 `workspace_projects.kind` 必须拒绝，不能回退 general。

## 4. 写操作安全模型

当前素材写操作保护层包括：

1. 项目授权与 `ai_comic` 领域检查；
2. 活跃项目写入检查；
3. `expectedRevision` 冲突检测；
4. `requestId` 幂等键；
5. `WriteGuard` 与事务；
6. 复用 `comic_media_save_in_conn` / `comic_media_adopt_in_conn`；
7. 写入后推进资源 revision；
8. adopted 切换时同步推进旧版本和新版本 revision。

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
| 3 | 剧集/剧本单条读取 | 长文本权限、审计和长度限制 |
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

## 8. 必须禁止

- 通过 Agent 入口绕过项目授权直接 SQL 写库；
- 将桌面 IPC 命令自动映射为所有 Agent 工具；
- 返回完整剧本、绝对路径或无关项目字段；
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
| 数据最小化 | episode list 不含完整 script |
| 文件安全 | 不返回绝对路径；拒绝 `..`、symlink、junction |
| 资源隔离 | 跨项目资源与不存在资源不泄露差异 |
| revision | 旧 revision 返回 conflict |
| 幂等 | 重复 requestId 不重复写；不同 payload 冲突 |
| 事务 | 业务失败不留半写状态 |
| 入口契约 | CLI/MCP/REST/File 与 registry 一致 |
| 采用唯一性 | 同一镜头最多一个 adopted |

## 10. 交付要求

提交 operation ID 清单、接口矩阵、权限与资源作用域、请求/响应 DTO、revision/requestId 策略、入口注册证据、自动化测试、实际命令和退出码、未覆盖能力清单。
