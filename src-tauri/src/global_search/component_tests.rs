use super::*;

fn temp_db(tag: &str) -> (std::path::PathBuf, Db) {
    let dir = std::env::temp_dir().join(format!("td-gs-{tag}-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    (dir.clone(), Db::open(&dir.join("t.db")).unwrap())
}

/// 组件库分类：只读全局作用域来源的已发布索引（组件 / Hook / Token），
/// 项目作用域来源不进入全局搜索，项目作用域检索也不包含组件库。
#[test]
fn component_library_entries_and_tokens_are_searchable() {
    let (dir, db) = temp_db("components");
    db.with_conn(|c| {
        c.execute(
            "INSERT INTO component_sources (id,name,source_kind,scope,framework,scan_status,created_at,updated_at) \
             VALUES ('cs-global','设计系统组件','local_project','global','react','succeeded','2026-12-01T00:00:00Z','2026-12-01T00:00:00Z')",
            [],
        )?;
        c.execute(
            "INSERT INTO component_entries (id,source_id,stable_key,name,export_name,export_kind,relative_file_path,category,description,updated_at,asset_metadata_json) \
             VALUES ('cs-global:btn','cs-global','btn','登录按钮','LoginButton','named','src/LoginButton.tsx','actions','提交登录表单的按钮','2026-12-02T00:00:00Z','{\"assetType\":\"react-component\"}')",
            [],
        )?;
        c.execute(
            "INSERT INTO component_entries (id,source_id,stable_key,name,export_name,export_kind,relative_file_path,category,description,updated_at,asset_metadata_json) \
             VALUES ('cs-global:hook','cs-global','hook','useLoginForm','useLoginForm','named','src/useLoginForm.ts','unknown','','2026-12-01T00:00:00Z','{\"assetType\":\"hook\"}')",
            [],
        )?;
        c.execute(
            "INSERT INTO component_tokens (id,source_id,token_name,category,raw_value,relative_file_path,updated_at) \
             VALUES ('ck-login','cs-global','--login-accent','color','#4f46e5','src/tokens.css','2026-12-01T00:00:00Z')",
            [],
        )?;
        c.execute(
            "INSERT INTO component_sources (id,name,source_kind,scope,project_id,framework,scan_status,created_at,updated_at) \
             VALUES ('cs-proj','项目私有组件','local_project','project','wp1','react','succeeded','2026-12-01T00:00:00Z','2026-12-01T00:00:00Z')",
            [],
        )?;
        c.execute(
            "INSERT INTO component_entries (id,source_id,stable_key,name,export_name,relative_file_path,updated_at) \
             VALUES ('cs-proj:private','cs-proj','private','登录私有组件','PrivateLogin','src/PrivateLogin.tsx','2026-12-01T00:00:00Z')",
            [],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();

    let rs = run_search(&db, "登录", &["components".into()], 0).unwrap();
    assert_eq!(rs.groups.len(), 1);
    let group = &rs.groups[0];
    assert_eq!(group.category, "components");
    let component = group
        .items
        .iter()
        .find(|i| i.id == "cs-global:btn")
        .expect("组件条目应命中");
    assert_eq!(component.kind, "component");
    assert_eq!(component.title, "登录按钮");
    assert!(component.subtitle.contains("组件") && component.subtitle.contains("设计系统组件"));
    assert_eq!(component.target_id.as_deref(), Some("cs-global:btn"));
    assert_eq!(component.parent_id.as_deref(), Some("cs-global"));
    assert!(group
        .items
        .iter()
        .any(|i| i.id == "cs-global:hook" && i.kind == "hook"));
    let token = group
        .items
        .iter()
        .find(|i| i.id == "ck-login")
        .expect("Token 应命中");
    assert_eq!(token.kind, "token");
    assert!(token.subtitle.contains("Token"));
    assert_eq!(token.snippet, "#4f46e5");
    assert!(
        group
            .items
            .iter()
            .all(|i| i.parent_id.as_deref() != Some("cs-proj")),
        "项目作用域来源不得进入全局搜索"
    );
    let scoped = run_search_scoped(&db, "登录", &[], 0, Some("wp1")).unwrap();
    assert!(scoped.groups.iter().all(|g| g.category != "components"));
    std::fs::remove_dir_all(dir).ok();
}
