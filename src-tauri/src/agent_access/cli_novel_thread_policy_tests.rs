//! 同版本正文/关联并发，以及只读和撤权后的重放边界。
use super::thread_tests::{command, get, links_input, setup};
use super::*;
use crate::agent_access::domains::novel;

#[test]
fn thread_body_and_links_compete_for_one_aggregate_revision() {
    let (db, p, id, chapter) = setup("thread-race");
    let db = std::sync::Arc::new(db);
    let barrier = std::sync::Arc::new(std::sync::Barrier::new(2));
    let mut workers = Vec::new();
    for index in 0..2 {
        let db = db.clone();
        let p = p.clone();
        let id = id.clone();
        let chapter = chapter.clone();
        let barrier = barrier.clone();
        workers.push(std::thread::spawn(move || {
            barrier.wait();
            if index == 0 {
                save(
                    &db,
                    &p,
                    "thread",
                    json!({"id":id,"expectedRevision":1,
                    "draft":{"threadKind":"clue","title":"并发正文","status":"resolved"}}),
                    "thread-race-body",
                )
                .map(|out| out.data)
            } else {
                command(
                    &db,
                    &p,
                    "links-set",
                    links_input(&id, 1, &chapter),
                    "thread-race-links",
                )
            }
        }));
    }
    let results = workers
        .into_iter()
        .map(|worker| worker.join().unwrap())
        .collect::<Vec<_>>();
    assert_eq!(results.iter().filter(|out| out.is_ok()).count(), 1);
    assert_eq!(
        results
            .iter()
            .filter(|out| matches!(out, Err(AppError::Conflict(_))))
            .count(),
        1
    );
    let result = get(&db, &p, &id);
    assert_eq!(result["revision"], 2);
    let body_won = result["title"] == "并发正文";
    assert_eq!(
        result["links"].as_array().unwrap().len(),
        if body_won { 0 } else { 1 }
    );
    assert_eq!(
        result["statusHistory"].as_array().unwrap().len(),
        if body_won { 2 } else { 1 }
    );
    db.with_read(|conn| {
        let count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM agent_operations WHERE status='committed' AND resource_id=?1",
            [&id],
            |r| r.get(0),
        )?;
        assert_eq!(count, 2, "创建和唯一获胜提交；失败请求不得留下已提交操作");
        Ok(())
    })
    .unwrap();
}

#[test]
fn thread_readonly_and_revoked_agents_cannot_write_or_replay_cached_responses() {
    let (db, p, id, chapter) = setup("thread-replay-policy");
    let input = links_input(&id, 1, &chapter);
    command(&db, &p, "links-set", input.clone(), "thread-policy-links").unwrap();
    let before = get(&db, &p, &id);
    let mut readonly = p.clone();
    readonly.read_only = true;
    assert!(novel::get_thread(&db, &readonly, "cli-novel", &id).is_ok());
    assert!(command(
        &db,
        &readonly,
        "links-set",
        links_input(&id, 2, &chapter),
        "thread-readonly"
    )
    .is_err());
    crate::mcp::auth::revoke_project(&db, p.agent_row_id.as_deref().unwrap(), "cli-novel").unwrap();
    assert!(novel::get_thread(&db, &p, "cli-novel", &id).is_err());
    assert!(command(&db, &p, "links-set", input, "thread-policy-links").is_err());
    let local = Principal::local(Source::Cli);
    assert_eq!(get(&db, &local, &id), before);
}
