//! Agent 测试共享夹具：内存库、事件构造与批量入库。

use super::*;

pub(crate) fn memdb() -> Db {
    Db::open_in_memory().expect("内存库")
}

pub(crate) fn ingest(db: &Db, ev: &AgentEvent, now: &str) -> AppResult<IngestOutcome> {
    ingest_with(db, ev, now, Transport::Http)
}

pub(crate) fn ingest_with(
    db: &Db,
    ev: &AgentEvent,
    now: &str,
    transport: Transport,
) -> AppResult<IngestOutcome> {
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let out = ingest_core(&tx, ev, now, transport)?;
        tx.commit()?;
        Ok::<_, AppError>(out)
    })
}

pub(crate) fn ingest_batch_core(
    db: &Db,
    events: &[AgentEvent],
    transport: Transport,
) -> AppResult<Vec<IngestOutcome>> {
    let now = "2026-10-25T10:00:00+00:00";
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let mut outs = Vec::with_capacity(events.len());
        for ev in events {
            outs.push(ingest_core(&tx, ev, now, transport)?);
        }
        tx.commit()?;
        Ok::<_, AppError>(outs)
    })
}

pub(crate) fn cell<P: rusqlite::Params>(db: &Db, sql: &str, params: P) -> String {
    db.with_conn(|conn| {
        conn.query_row(sql, params, |r| r.get::<_, String>(0))
            .map_err(AppError::from)
    })
    .unwrap()
}

pub(crate) fn count(db: &Db, sql: &str) -> i64 {
    db.with_conn(|conn| {
        conn.query_row(sql, [], |r| r.get::<_, i64>(0))
            .map_err(AppError::from)
    })
    .unwrap()
}

pub(crate) fn ev(source: &str, session: &str, run: Option<&str>, state: &str) -> AgentEvent {
    AgentEvent {
        source_id: source.into(),
        session_id: session.into(),
        run_id: run.map(|s| s.to_string()),
        state: state.into(),
        transport: Some("http".into()),
        ..Default::default()
    }
}

pub(crate) fn seq_ev(
    source: &str,
    session: &str,
    run: Option<&str>,
    state: &str,
    seq: u64,
) -> AgentEvent {
    let mut e = ev(source, session, run, state);
    e.ingest_seq = Some(seq);
    e
}
