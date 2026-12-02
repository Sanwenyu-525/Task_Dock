//! 历史测试数据来源的保守回填（幂等，迁移后单独执行）。

use rusqlite::Connection;

use crate::error::AppResult;
/// 历史测试数据的保守回填（幂等）。
///
/// 只标记「可证明」的测试数据：压测脚本固定使用 `http-perf-` 会话/轮次前缀且
/// 会话与轮次必须同时命中；自测会话使用保留前缀；mock 来源整体隔离。
/// 不满足组合条件的行保持 `real`，由数据审计报告列为「需人工确认」，绝不误删。
pub fn backfill_origin_labels(conn: &Connection) -> AppResult<()> {
    conn.execute_batch(
        r#"
-- 来源类别
UPDATE agent_sources SET category = 'mock' WHERE (kind = 'mock' OR id = 'mock') AND category = 'real';
UPDATE agent_sources SET category = 'benchmark' WHERE id = 'bench' AND category = 'real';

-- 事件：先自测，再压测（要求 session/run 双前缀），最后 mock 来源覆盖
UPDATE agent_events SET origin = 'selftest'
WHERE origin = 'real' AND session_external_id LIKE 'taskdock-selftest-%';
UPDATE agent_events SET origin = 'benchmark'
WHERE origin = 'real' AND source_id <> 'mock'
  AND session_external_id LIKE 'http-perf-%' AND run_external_id LIKE 'http-perf-%';
UPDATE agent_events SET origin = 'mock' WHERE origin = 'real' AND source_id = 'mock';
UPDATE agent_events SET origin = 'benchmark' WHERE origin = 'real' AND source_id = 'bench';

-- 会话：压测会话必须存在同来源、同会话的 http-perf 轮次作为佐证
UPDATE agent_sessions SET origin = 'mock' WHERE origin = 'real' AND source_id = 'mock';
UPDATE agent_sessions SET origin = 'selftest'
WHERE origin = 'real' AND external_id LIKE 'taskdock-selftest-%';
UPDATE agent_sessions SET origin = 'benchmark'
WHERE origin = 'real' AND source_id <> 'mock' AND external_id LIKE 'http-perf-%'
  AND EXISTS (
    SELECT 1 FROM agent_runs r
    WHERE r.session_id = agent_sessions.id AND r.external_run_id LIKE 'http-perf-%'
  );
UPDATE agent_sessions SET origin = 'benchmark' WHERE origin = 'real' AND source_id = 'bench';

-- 轮次
UPDATE agent_runs SET origin = 'mock' WHERE origin = 'real' AND source_id = 'mock';
UPDATE agent_runs SET origin = 'selftest'
WHERE origin = 'real' AND EXISTS (
  SELECT 1 FROM agent_sessions s
  WHERE s.id = agent_runs.session_id AND s.external_id LIKE 'taskdock-selftest-%'
);
UPDATE agent_runs SET origin = 'benchmark'
WHERE origin = 'real' AND source_id <> 'mock' AND external_run_id LIKE 'http-perf-%'
  AND EXISTS (
    SELECT 1 FROM agent_sessions s
    WHERE s.id = agent_runs.session_id AND s.external_id LIKE 'http-perf-%'
  );
UPDATE agent_runs SET origin = 'benchmark' WHERE origin = 'real' AND source_id = 'bench';

-- 实例：来源可证明，或只被压测轮次引用且从未被真实轮次引用
UPDATE agent_instances SET origin = 'mock' WHERE origin = 'real' AND source_id = 'mock';
UPDATE agent_instances SET origin = 'benchmark' WHERE origin = 'real' AND source_id = 'bench';
UPDATE agent_instances SET origin = 'benchmark'
WHERE origin = 'real' AND source_id <> 'mock'
  AND EXISTS (SELECT 1 FROM agent_runs r WHERE r.instance_id = agent_instances.id AND r.origin = 'benchmark')
  AND NOT EXISTS (SELECT 1 FROM agent_runs r WHERE r.instance_id = agent_instances.id AND r.origin = 'real');

-- 通知：按所属轮次的 origin 归类；轮次已删除的通知无法证明，保持 real 待人工确认
UPDATE notification_history SET agent_origin = COALESCE(
  (SELECT r.origin FROM agent_runs r WHERE r.id = notification_history.ref_id), agent_origin
) WHERE ref_type = 'agent_run' AND agent_origin = 'real';

-- 旧版按事件 ID 的「已处理」映射到轮次级稳定 ID（保留审计记录，不删除旧行）
INSERT OR IGNORE INTO action_acks (event_id, acked_at)
SELECT 'run:' || r.id, a.acked_at
FROM action_acks a
JOIN agent_events e ON e.id = a.event_id
JOIN agent_runs r ON r.source_id = e.source_id AND r.external_run_id = e.run_external_id
WHERE e.run_external_id IS NOT NULL
  AND a.event_id NOT LIKE 'run:%'
  AND a.event_id NOT LIKE 'notification:%'
  AND r.origin = 'real';
"#,
    )?;
    Ok(())
}
