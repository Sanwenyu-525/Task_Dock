# Agent 请求缓存：清理不能移除待恢复提交标记

## 现象与证据范围

2026-11-30 检查小说 CLI 删除的幂等恢复时发现，`cache_claim` 明确禁止因租约过期重新取得 committed 请求，但 `store::prune` 只按 expires_at 删除缓存行，可能提前删除该防重标记。用源码中原始 DELETE SQL 在隔离 SQLite 表复现：过期 committed 行从 1 变为 0。未检查用户数据库，也不据此断言用户已经发生重复写入。

## 根因

旧领域写事务先提交业务和 committed 标记，事务外再保存响应；若进程在两者之间退出，请求仍带 5 分钟 inflight 租约时间。领取路径保护了 committed 状态，清理路径没有沿用同一状态约束，之后相同请求就可能被当成新请求。

## 修复

清理仅删除非 committed 的过期行；待恢复提交必须先恢复为 done，才进入完成缓存的正常到期清理。正常 done 响应和未提交的过期占位仍可清理。小说物理删除进一步采用[原子响应协议](../adr/0026-atomic-domain-delete-response.md)，成功响应在业务事务内持久化，并使用 24 小时完成期限，避免依赖已删除业务行恢复。

## 验证与兼容

回归位于 `agent_access/store/request_cache_guard.rs`：同时构造已提交待恢复和已完成响应，令其过期后运行真实 prune，前者必须仍返回 Committed、后者可重新领取。公共 Agent Access 回归覆盖原有 REST/CLI/import 的租约、抢占、失败回滚和恢复语义；本批结果见[小说接入规范](../novel-workspace/10-Agent与外部接口接入规范.md)。复现证据位于本地 `tmp/acceptance/novel-cli-completion/deletion-cache-prune-repro-20261130.json`。

无迁移或公开命令签名变化。历史上若提交标记已被清理，本修复不能自动重建未知请求；待恢复行会保留至恢复/显式处理，不得以自动清理方式牺牲防重语义，长期积累须通过恢复流程治理。
