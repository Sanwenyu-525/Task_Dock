use super::*;

#[test]
fn faction_filtered_pages_agree_across_cli_mcp_and_http_after_rename() {
    let db = memdb();
    let project = seed_project(&db, "novel", "active", "");
    let other = seed_project(&db, "novel", "active", "");
    db.with_transaction(|conn| {
        for (id, owner) in [("east", &project), ("west", &project), ("foreign", &other)] {
            conn.execute("INSERT INTO novel_worldview_entries(id,project_id,kind,name,created_at,updated_at)
                VALUES(?1,?2,'faction','旧港','t','t')", rusqlite::params![id,owner])?;
        }
        for (id, binding, owner, pos) in [("a","west",&project,0),("b","east",&project,1),
            ("c","west",&project,2),("outsider","foreign",&other,0)] {
            conn.execute("INSERT INTO novel_characters(id,project_id,name,faction,faction_entry_id,sort_order,created_at,updated_at)
                VALUES(?1,?2,?1,'旧港',?3,?4,'t','t')",rusqlite::params![id,owner,binding,pos])?;
        }
        conn.execute("UPDATE novel_worldview_entries SET name='新港' WHERE id='west'",[])?;
        Ok(())
    }).unwrap();
    let (principal, token) = agent(
        &db,
        "faction-pages",
        "project_rw",
        &["projects.read"],
        &[&project],
    );
    let ctx = ToolCtx {
        db: db.clone(),
        agent: agent_row(&db, &token),
        emit: collector(),
    };
    let rest = DomainRestFixture::start(&db);
    for (binding, total) in [("west", 2), ("foreign", 0)] {
        let args = json!({"project_id":project,"faction_entry_id":binding,"limit":1,"offset":1});
        let result = mcp_ok(&ctx, "taskdock_novel_list_characters", args);
        assert_eq!(result["page"]["total"], total);
        let mut args = vec![
            "list".into(),
            "--project-id".into(),
            project.clone(),
            "--faction-entry-id".into(),
            binding.into(),
        ];
        let mut cli_principal = principal.clone();
        cli_principal.source = Source::Cli;
        let (cli, page) = domain_cli::execute(
            &db,
            &cli_principal,
            "novel",
            "character",
            &mut args,
            "membership-page",
            Some(1),
            Some(1),
            &NoGuard,
        )
        .unwrap();
        assert!(args.is_empty());
        assert_eq!(page.unwrap().total, total);
        let (status,http) = rest.get(&format!("/api/v1/projects/{project}/novel/characters?factionEntryId={binding}&limit=1&offset=1"), &token);
        assert_eq!(status, 200, "{http}");
        assert_eq!(result["items"], cli);
        assert_eq!(result["items"], http["data"]);
        assert_eq!(http["meta"]["pagination"]["total"], total, "{http}");
        if binding == "west" {
            assert_eq!(cli[0]["id"], "c");
            assert_eq!(cli[0]["faction"], "旧港");
            assert_eq!(cli[0]["factionEntryName"], "新港");
        } else {
            assert_eq!(cli, json!([]));
        }
    }
}
