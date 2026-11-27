# 19 · 文档治理与多 Agent 变更规范

> 文档状态：Proposed
> 文档类型：Engineering Governance / Workspace Domain Specification
> 责任模块：漫剧工作空间 + Architecture Governance
> 维护角色：Architecture Governance Maintainer
> 最后更新：2026-11-27
> 最后源码核对：2026-11-27
> 核对基准：HEAD `0dde320`
> 适用范围：Shared / Agent
> 事实依据：根 `AGENTS.md`、`docs/README.md`、`docs/engineering/DOCUMENTATION_GOVERNANCE.md`、本目录 00–18
> 替代关系：无

---

## 1. 上位规则

本文件是漫剧专题补充，不取代根 `AGENTS.md`、`docs/README.md`、全局文档治理、`docs/ACCEPTANCE_ROUTING.md`、`docs/adr/` 和 `docs/INTEGRATION_BUILD.md`。

冲突时遵循全局规范。漫剧专题只能细化领域约束，不能放宽权限、Git 安全和验收要求。

## 2. 唯一事实源

| 内容 | 唯一事实源 |
|---|---|
| 当前 UI 模块注册 | `modules.tsx` |
| UI DTO 与 IPC 包装 | `types.ts` / `ipc.ts` |
| 领域数据库和业务校验 | `comic_workspace.rs` |
| Agent 领域操作注册 | `agent_access/domains/comic.rs` + `registry.rs` |
| 备份表和恢复顺序 | `commands/backup.rs` |
| 当前 UI 验收记录 | 08 与对应证据目录 |
| 架构决策原因 | `docs/adr/` Accepted ADR |
| 目标流程和产品要求 | 本目录 Active 需求/规范 |

同一规则只在归属文档中完整展开，其他文档只写摘要和链接。

## 3. 文档状态

新增文档默认 `Proposed`。只有用户或产品决策明确确认后才能转 `Active`。

文档生命周期、实现状态、验证证据和验收结论必须分开维护，遵循全局文档治理五维模型。文档写完不代表功能 implemented；代码实现也不自动让目标规范 Active。

## 4. 文档更新触发器

| 代码/产品变化 | 必须检查 |
|---|---|
| 剧集、镜头、角色、场景字段变化 | 03、10、11、18 |
| 状态枚举或转换变化 | 03、10、11、18 |
| IPC command 或 DTO 变化 | 11、13、18 |
| 素材导入、预览、路径、删除变化 | 03、11、12、16、18 |
| Agent 操作/接口变化 | 11、13、17、18 |
| Provider/异步 Job 变化 | 10–14、16、18，并新增 ADR |
| 审核 Gate/后期/交付变化 | 10、15、16、18、20 |
| 数据库迁移/备份表变化 | 03、10、11、16、18 |
| 导航/项目作用域变化 | 05、06、17、18 |
| 性能、缓存、并发变化 | 07、10、11、13、18 |
| 验收结论变化 | 08、18；追加证据，不覆盖历史 |

## 5. 多 Agent 职责

主 Agent 负责需求理解、源码调查、方案和接口、文件所有权、任务拆分、冲突协调、集成审查、独立验收和最终文档状态。

子 Agent 负责明确范围内实现、提交修改文件清单、说明接口变化/测试证据/未完成事项，不修改未分配共享文件，不把自测通过写成最终验收通过。

## 6. 文件所有权建议

| 文件/目录 | 建议维护责任 |
|---|---|
| `src/workbench/creative/comic/**` | 漫剧 UI 维护角色 |
| `src-tauri/src/commands/comic_workspace.rs` | 漫剧领域后端维护角色 |
| `src/workbench/creative/types.ts` | Creative Workspace 集成维护角色 |
| `src-tauri/src/commands/mod.rs` | Rust 集成负责人 |
| `src-tauri/src/db/mod.rs` | 数据库集成负责人 |
| `src-tauri/src/lib.rs` | Tauri 命令注册集成负责人 |
| `src-tauri/src/commands/backup.rs` | 备份系统维护角色 |
| `src-tauri/src/agent_access/domains/comic.rs` | Agent 漫剧领域维护角色 |
| `docs/comic-workspace/**` | 漫剧领域文档维护角色 |

共享文件修改前确认是否有并行任务编辑。不得通过覆盖、reset、clean、stash 或强制 checkout 消除冲突。

## 7. 标准任务流程

```text
需求 ID
  → 真实源码/测试调查
  → 影响范围和文件所有权
  → 方案与 ADR（如需）
  → 共享接口冻结
  → 子任务实施
  → 主 Agent 集成审查
  → 自动化测试
  → Dev/Release 验收
  → 更新文档与能力矩阵
```

复杂跨模块任务必须在开发前建立需求追溯矩阵。

## 8. 文档评审清单

- [ ] 文档有唯一归属和责任模块。
- [ ] 当前实现、目标设计和历史证据分开。
- [ ] 代码路径真实存在。
- [ ] 状态遵循全局文档治理。
- [ ] 不重复复制全局规范。
- [ ] 跨文档链接有效。
- [ ] 重大决策有 ADR。
- [ ] 文档更新没有顺带改变业务代码。
- [ ] 源码核对基准可追溯。
- [ ] 未执行测试没有写成通过。

## 9. 文档检查

整合到仓库后执行：

```powershell
npm run docs:check
npm run docs:check:strict
```

本次只生成文档补充包，没有写入仓库，也没有执行仓库脚本。
