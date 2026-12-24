use super::*;

fn temp_db(tag: &str) -> (std::path::PathBuf, Db) {
    let dir = std::env::temp_dir().join(format!("td-gs-{tag}-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    (dir.clone(), Db::open(&dir.join("t.db")).unwrap())
}

/// 在全部业务表里 seed 一批覆盖命中面最小的行（迁移已建全表）。
fn seed_all(db: &Db) {
    db.with_conn(|c| {
            // 任务：待办 + 已完成 + 标签命中。
            c.execute(
                "INSERT INTO tasks (id,title,description,status,category,tags,priority,created_at,updated_at) \
                 VALUES ('t1','修复登录页面异常','登录页 500','pending','bug','[\"登录\"]',1,'2026-11-01T10:00:00Z','2026-11-01T10:00:00Z')",
                [],
            )?;
            c.execute(
                "INSERT INTO tasks (id,title,description,status,category,tags,priority,created_at,updated_at,completed_at) \
                 VALUES ('t2','登录模块 UI 优化','','completed','ui','[]',2,'2026-11-01T09:00:00Z','2026-11-02T09:00:00Z','2026-11-02T09:00:00Z')",
                [],
            )?;
            // 剪贴板：正文命中 + 来源命中。
            c.execute(
                "INSERT INTO clipboard_items (id,kind,text,preview,content_hash,byte_size,source_app,source_title,favorite,pinned,copy_count,created_at,last_seen_at) \
                 VALUES ('c1','text','登录 API 请求示例','登录 API 请求示例','hash-c1',10,'chrome','登录页 - Chrome',0,0,1,'2026-11-01T10:00:00Z','2026-11-01T10:00:00Z')",
                [],
            )?;
            c.execute(
                "INSERT INTO clipboard_items (id,kind,text,preview,content_hash,byte_size,source_app,source_title,favorite,pinned,copy_count,created_at,last_seen_at) \
                 VALUES ('c2','text','无关内容','无关内容','hash-c2',10,'login-manager','登录管理器',0,0,1,'2026-11-01T11:00:00Z','2026-11-01T11:00:00Z')",
                [],
            )?;
            // 收集箱：想法 + 链接。
            c.execute(
                "INSERT INTO quick_capture_items (id,client_id,kind,content,url,note,status,created_at,updated_at) \
                 VALUES ('q1','cli-1','idea','收集登录流程的想法',NULL,NULL,'inbox','2026-11-01T10:00:00Z','2026-11-01T10:00:00Z')",
                [],
            )?;
            c.execute(
                "INSERT INTO quick_capture_items (id,client_id,kind,content,url,note,status,created_at,updated_at) \
                 VALUES ('q2','cli-2','link','参考资料','https://example.com/login-doc','登录文档','converted','2026-11-01T12:00:00Z','2026-11-01T12:00:00Z')",
                [],
            )?;
            // 暂存架：名称命中 + 备注命中 + 失效引用。
            c.execute(
                "INSERT INTO shelf_items (id,kind,display_name,source_kind,storage_mode,byte_size,exists_state,note,created_at,updated_at) \
                 VALUES ('s1','file','登录页设计图.png','manual','managed',2048,'ok','','2026-11-01T10:00:00Z','2026-11-01T10:00:00Z')",
                [],
            )?;
            c.execute(
                "INSERT INTO shelf_items (id,kind,display_name,source_kind,storage_mode,byte_size,exists_state,note,created_at,updated_at) \
                 VALUES ('s2','file','spec-v2.pdf','manual','reference',4096,'missing','登录接口规格说明','2026-11-01T10:00:00Z','2026-11-01T10:00:00Z')",
                [],
            )?;
            // 应用：已保存目标（含隐藏项，hidden 不应命中）。
            c.execute(
                "INSERT INTO navigation_targets (id,display_name,target_type,hidden,created_at,updated_at) \
                 VALUES ('n1','登录调试环境','application',0,'2026-11-01T10:00:00Z','2026-11-01T10:00:00Z')",
                [],
            )?;
            c.execute(
                "INSERT INTO navigation_targets (id,display_name,target_type,hidden,created_at,updated_at) \
                 VALUES ('n2','隐藏目标','application',1,'2026-11-01T10:00:00Z','2026-11-01T10:00:00Z')",
                [],
            )?;
            // 网址：target_type='url' 的目标归「网址」分类，不得混入「应用」。
            c.execute(
                "INSERT INTO navigation_targets (id,display_name,target_type,url,hidden,created_at,updated_at) \
                 VALUES ('n3','登录管理后台','url','https://admin.example.com/login',0,'2026-11-01T10:00:00Z','2026-11-01T10:00:00Z')",
                [],
            )?;
            // Agent：真实来源+会话+轮次，mock 来源+会话（不得命中）。
            c.execute(
                "INSERT INTO agent_sources (id,display_name,kind,enabled,hidden,category,created_at,updated_at) \
                 VALUES ('src1','Codex','cli',1,0,'real','2026-11-01T10:00:00Z','2026-11-01T10:00:00Z')",
                [],
            )?;
            c.execute(
                "INSERT INTO agent_sessions (id,source_id,external_id,title,status,first_seen_at,last_seen_at,origin) \
                 VALUES ('sess1','src1','ext-1','登录模块开发会话','active','2026-11-01T10:00:00Z','2026-11-01T10:00:00Z','real')",
                [],
            )?;
            c.execute(
                "INSERT INTO agent_runs (id,session_id,source_id,task_title,status,started_at,updated_at,origin) \
                 VALUES ('run1','sess1','src1','修复登录状态异常','completed','2026-11-01T10:00:00Z','2026-11-01T10:00:00Z','real')",
                [],
            )?;
            c.execute(
                "INSERT INTO agent_sources (id,display_name,kind,enabled,hidden,category,created_at,updated_at) \
                 VALUES ('src2','Mock 来源','cli',1,0,'mock','2026-11-01T10:00:00Z','2026-11-01T10:00:00Z')",
                [],
            )?;
            c.execute(
                "INSERT INTO agent_sessions (id,source_id,external_id,title,status,first_seen_at,last_seen_at,origin) \
                 VALUES ('sess2','src2','ext-2','登录 mock 会话','active','2026-11-01T10:00:00Z','2026-11-01T10:00:00Z','mock')",
                [],
            )?;
            // 工作现场：名称命中 + 关联任务标题命中。
            c.execute(
                "INSERT INTO workspace_snapshots (id,task_id,name,note,source,item_count,created_at,updated_at) \
                 VALUES ('w1','t1','登录功能开发现场','含浏览器与终端','task',3,'2026-11-01T10:00:00Z','2026-11-01T10:00:00Z')",
                [],
            )?;
            // 规划中心：项目 + 功能 + 里程碑。
            c.execute(
                "INSERT INTO planning_projects (id,name,description,status,archived,created_at,updated_at) \
                 VALUES ('p1','登录系统改造','统一认证','in_progress',0,'2026-11-01T10:00:00Z','2026-11-01T10:00:00Z')",
                [],
            )?;
            c.execute(
                "INSERT INTO planning_features (id,project_id,title,description,status,priority,created_at,updated_at) \
                 VALUES ('f1','p1','用户认证模块','账号密码登录','planned','P1','2026-11-01T10:00:00Z','2026-11-01T10:00:00Z')",
                [],
            )?;
            c.execute(
                "INSERT INTO planning_milestones (id,project_id,name,description,created_at,updated_at) \
                 VALUES ('m1','p1','登录上线里程碑','','2026-11-01T10:00:00Z','2026-11-01T10:00:00Z')",
                [],
            )?;
            // 项目作用域（P1）：一个项目 + 显式关联（任务 t1 / 暂存 s1 / 规划 p1）。
            // t2、s2 故意不关联，用来证明项目内搜索不会按标题猜测归属。
            c.execute(
                "INSERT INTO workspace_projects (id,name,kind,status,created_at,updated_at) \
                 VALUES ('wp1','登录工作空间','novel','active','2026-11-01T10:00:00Z','2026-11-01T10:00:00Z')",
                [],
            )?;
            c.execute(
                "INSERT INTO workspace_task_links (project_id,task_id,created_at) \
                 VALUES ('wp1','t1','2026-11-01T10:00:00Z')",
                [],
            )?;
            c.execute(
                "INSERT INTO shelf_project_links (project_id,item_id,created_at) \
                 VALUES ('wp1','s1','2026-11-01T10:00:00Z')",
                [],
            )?;
            c.execute(
                "UPDATE planning_projects SET workspace_project_id = 'wp1' WHERE id = 'p1'",
                [],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
}

fn hit(rs: &GlobalSearchResponse, category: &str, id: &str) -> bool {
    rs.groups
        .iter()
        .find(|g| g.category == category)
        .map(|g| g.items.iter().any(|i| i.id == id))
        .unwrap_or(false)
}

#[test]
fn like_pattern_escapes_wildcards() {
    assert_eq!(like_pattern("100%"), "%100\\%%");
    assert_eq!(like_pattern("a_b"), "%a\\_b%");
    assert_eq!(like_pattern("a\\b"), "%a\\\\b%");
    // 数据库层面验证：'%' 输入不应通配任意内容。
    let (_dir, db) = temp_db("escape");
    seed_all(&db);
    let rs = run_search(&db, "%", &[], 0).unwrap();
    // 仅当标题/正文真实包含 % 时才命中；seed 数据不含 %。
    assert!(rs.groups.is_empty(), "百分号不应作为通配符命中任何数据");
}

#[test]
fn rank_match_levels_are_ordered() {
    assert_eq!(rank_match("登录", "登录", ""), 0);
    assert_eq!(rank_match("登录", "登录页面", ""), 1);
    assert_eq!(rank_match("登录", "修复登录页面", ""), 2);
    assert_eq!(rank_match("登录", "任务", "关于登录的描述"), 3);
    assert_eq!(rank_match("登录", "任务", "标签命中"), 4);
}

#[cfg(windows)]
#[test]
fn clipboard_encrypted_metadata_is_searchable_without_ciphertext() {
    use crate::clipboard::store;
    use crate::clipboard::CapturedContent;
    use crate::db::Settings;
    let (dir, db) = temp_db("clip-enc");
    let root = dir.join("clipboard");
    let mut settings = Settings::default();
    settings.clipboard_encrypt_history = true;
    let payload = CapturedContent {
        kind: "text".into(),
        text: "加密后的检索目标文本".into(),
        html: String::new(),
        preview: "加密后的检索目标文本".into(),
        file_paths: vec![],
        image: None,
        source_app: "secret-app.exe".into(),
        source_title: "机密窗口标题".into(),
        source_kind: "owner".into(),
        byte_size: 16,
    };
    let item = store::record_capture(&db, &root, &payload, &settings)
        .unwrap()
        .item;

    // 正文/预览/来源均已加密，全局搜索必须解密后命中且不回传密文。
    let rs = run_search(&db, "检索目标", &[], 0).unwrap();
    assert!(hit(&rs, "clipboard", &item.id), "加密元数据应能命中");
    let rs_source = run_search(&db, "secret-app.exe", &["clipboard".to_string()], 0).unwrap();
    assert!(hit(&rs_source, "clipboard", &item.id), "加密来源应能命中");
    for result in rs
        .groups
        .iter()
        .flat_map(|g| g.items.iter())
        .filter(|i| i.id == item.id)
    {
        assert!(
            !result.title.starts_with("tdcl1:") && !result.snippet.starts_with("tdcl1:"),
            "搜索结果不得泄露密文"
        );
    }
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn search_hits_all_categories() {
    let (_dir, db) = temp_db("all");
    seed_all(&db);
    let rs = run_search(&db, "登录", &[], 0).unwrap();
    assert_eq!(rs.query, "登录");
    assert!(hit(&rs, "tasks", "t1"), "待办任务应命中");
    assert!(hit(&rs, "tasks", "t2"), "已完成任务也应命中");
    assert!(hit(&rs, "clipboard", "c1"), "剪贴板正文命中");
    assert!(hit(&rs, "clipboard", "c2"), "剪贴板来源窗口命中");
    assert!(hit(&rs, "capture", "q1"), "收集箱想法命中");
    assert!(hit(&rs, "capture", "q2"), "收集箱链接备注命中");
    assert!(hit(&rs, "shelf", "s1"), "暂存架文件名命中");
    assert!(hit(&rs, "shelf", "s2"), "暂存架备注命中");
    assert!(hit(&rs, "apps", "n1"), "应用显示名命中");
    assert!(!hit(&rs, "apps", "n2"), "隐藏目标不得命中");
    assert!(!hit(&rs, "apps", "n3"), "网址不得混入应用分类");
    assert!(hit(&rs, "websites", "n3"), "网址显示名命中");
    assert!(!hit(&rs, "websites", "n1"), "应用不得混入网址分类");
    assert!(hit(&rs, "agents", "sess1"), "Agent 会话标题命中");
    assert!(!hit(&rs, "agents", "sess2"), "mock 来源会话不得命中");
    assert!(hit(&rs, "workspace", "w1"), "工作现场名称命中");
    assert!(hit(&rs, "planning", "p1"), "规划项目命中");
    assert!(hit(&rs, "planning", "f1"), "规划功能命中");
    assert!(hit(&rs, "planning", "m1"), "规划里程碑命中");
}

#[test]
fn apps_and_websites_are_split() {
    let (_dir, db) = temp_db("apps-websites");
    seed_all(&db);
    // 只看应用：不出现网址目标。
    let apps_only = run_search(&db, "登录", &["apps".into()], 0).unwrap();
    assert_eq!(apps_only.groups.len(), 1);
    assert_eq!(apps_only.groups[0].category, "apps");
    assert!(hit(&apps_only, "apps", "n1"));
    assert!(!hit(&apps_only, "apps", "n3"), "网址不能混进应用分组");
    assert!(!hit(&apps_only, "websites", "n3"));
    // 只看网址：应用目标不出现，分类与 target_id 完整可打开。
    let sites_only = run_search(&db, "登录", &["websites".into()], 0).unwrap();
    assert_eq!(sites_only.groups.len(), 1);
    assert_eq!(sites_only.groups[0].category, "websites");
    let site = sites_only.groups[0]
        .items
        .iter()
        .find(|i| i.id == "n3")
        .expect("网址目标应返回");
    assert_eq!(site.category, "websites");
    assert_eq!(site.kind, "url");
    assert_eq!(site.target_id.as_deref(), Some("n3"));
    assert!(!hit(&sites_only, "websites", "n1"), "应用不能混进网址分组");
    // 全部结果：两个分组并存，顺序为 apps → websites。
    let all = run_search(&db, "登录", &[], 0).unwrap();
    let pos = |cat: &str| all.groups.iter().position(|g| g.category == cat).unwrap();
    assert!(pos("apps") < pos("websites"), "网址分组应排在应用之后");
}

#[test]
fn agent_mock_data_is_isolated() {
    let (_dir, db) = temp_db("agent-iso");
    seed_all(&db);
    let rs = run_search(&db, "mock", &["agents".into()], 0).unwrap();
    assert!(rs
        .groups
        .iter()
        .all(|g| g.items.iter().all(|i| i.id != "sess2")));
    // benchmark 类别来源同样不出现。
    db.with_conn(|c| {
            c.execute(
                "INSERT INTO agent_sources (id,display_name,kind,enabled,hidden,category,created_at,updated_at) \
                 VALUES ('src3','Benchmark 登录','cli',1,1,'benchmark','2026-11-01T10:00:00Z','2026-11-01T10:00:00Z')",
                [],
            )?;
            c.execute(
                "INSERT INTO agent_sessions (id,source_id,external_id,title,status,first_seen_at,last_seen_at,origin) \
                 VALUES ('sess3','src3','ext-3','登录 benchmark 会话','active','2026-11-01T10:00:00Z','2026-11-01T10:00:00Z','real')",
                [],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
    let rs2 = run_search(&db, "benchmark", &["agents".into()], 0).unwrap();
    // 与 snapshot_query 相同的口径：来源 hidden=1 即整体不可见（无论 origin）。
    // benchmark 来源按现有 seed 惯例登记为 hidden=1，其会话不得进入搜索结果。
    let visible = rs2
        .groups
        .first()
        .map(|g| {
            g.items
                .iter()
                .all(|i| i.parent_id.as_deref() != Some("src3"))
        })
        .unwrap_or(true);
    assert!(visible, "hidden=1 的 benchmark 来源不得进入搜索结果");
}

/// 空标题会话不再把主键（uuid）当标题：回退成「来源 会话 · 短键」。
/// 真实库里 title 为空的会话有几十条（Hook 没带 task_title / 联调残留），
/// 这条兜底直接决定搜索面板里那一行字读不读得懂。
#[test]
fn agent_session_without_title_falls_back_to_readable_label() {
    let (_dir, db) = temp_db("agent-label");
    seed_all(&db);
    // `agent_sources` 的 zcode 由迁移 seed 提供（hidden=0 / category=real），这里只补会话。
    db.with_conn(|c| {
            c.execute(
                "INSERT INTO agent_sessions (id,source_id,external_id,title,status,first_seen_at,last_seen_at,origin) \
                 VALUES ('sess-z','zcode','agentctl-4fc8e019-d5b6-4988-9ec2-bc6274681b99','','idle','2026-10-25T13:19:08Z','2026-10-25T13:19:08Z','real')",
                [],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
    let rs = run_search(&db, "zcode", &["agents".into()], 0).unwrap();
    let item = rs
        .groups
        .iter()
        .flat_map(|g| g.items.iter())
        .find(|i| i.id == "sess-z")
        .expect("空标题会话应能被来源名命中");
    assert_eq!(item.title, "ZCode 会话 · 4fc8e019");
    assert_eq!(item.subtitle, "会话 · ZCode");
    // 完整 ID 不能丢：需要精确 ID 的场景靠 snippet 复制。
    assert_eq!(
        item.snippet,
        "agentctl-4fc8e019-d5b6-4988-9ec2-bc6274681b99"
    );
    assert_eq!(item.target_id.as_deref(), Some("sess-z"));
}

/// 短键规则：UUID 取首段 8 位，非 UUID 外部 ID 原样保留（本身就可读）。
#[test]
fn session_short_key_handles_uuid_and_plain_ids() {
    assert_eq!(
        short_session_key("ab333f4b-958c-4c73-b89c-2dde98cc5446"),
        "ab333f4b"
    );
    assert_eq!(
        short_session_key("agentctl-4fc8e019-d5b6-4988-9ec2-bc6274681b99"),
        "4fc8e019"
    );
    assert_eq!(
        short_session_key("workbuddy-unknown-session"),
        "workbuddy-unknown-session"
    );
    assert_eq!(short_session_key("   "), "");
    assert_eq!(
        session_display_title("Codex", None, "row-id"),
        "Codex 会话 · row-id"
    );
    assert_eq!(session_display_title("Codex", Some("  "), ""), "Codex 会话");
}

#[test]
fn pending_tasks_rank_before_completed() {
    let (_dir, db) = temp_db("rank");
    seed_all(&db);
    // t3/t4 同标题（同匹配等级），仅状态不同：待办必须排在已完成前。
    db.with_conn(|c| {
            c.execute(
                "INSERT INTO tasks (id,title,description,status,category,tags,priority,created_at,updated_at) \
                 VALUES ('t3','登录诊断','','pending','bug','[]',1,'2026-11-01T10:00:00Z','2026-11-03T10:00:00Z')",
                [],
            )?;
            c.execute(
                "INSERT INTO tasks (id,title,description,status,category,tags,priority,created_at,updated_at) \
                 VALUES ('t4','登录诊断','','completed','bug','[]',1,'2026-11-01T10:00:00Z','2026-11-01T10:00:00Z')",
                [],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
    let rs = run_search(&db, "登录", &["tasks".into()], 0).unwrap();
    let items = &rs.groups[0].items;
    // t2/t3/t4 都是标题前缀（等级 1）：组内未完成（t3）排最前；t1 是标题包含（等级 2）垫底。
    assert_eq!(items[0].id, "t3", "同等级内待办任务应排在已完成前");
    let t3 = items.iter().position(|i| i.id == "t3").expect("t3 应命中");
    let t4 = items.iter().position(|i| i.id == "t4").expect("t4 应命中");
    let t2 = items.iter().position(|i| i.id == "t2").expect("t2 应命中");
    let t1 = items.iter().position(|i| i.id == "t1").expect("t1 应命中");
    assert!(t3 < t4, "相同匹配等级内待办任务应排在已完成前");
    assert!(t2 < t1, "标题前缀命中应排在标题包含前");
}

#[test]
fn limit_plus_one_reports_has_more() {
    let (_dir, db) = temp_db("limit");
    seed_all(&db);
    // 收集箱 2 条命中「收集/参考」不同词；用 limit=1 探测 has_more。
    let rs = run_search(&db, "登录", &["capture".into()], 1).unwrap();
    // q1 命中「登录」；q2 命中「登录文档」。limit=1 → has_more=true。
    let g = rs.groups.first().expect("capture 组应有结果");
    assert_eq!(g.items.len(), 1);
    assert!(g.has_more, "limit+1 应探测到更多结果");
}

#[test]
fn empty_and_whitespace_queries_return_empty() {
    let (_dir, db) = temp_db("empty");
    seed_all(&db);
    for q in ["", "   ", "\u{3000}"] {
        let rs = run_search(&db, q, &[], 0).unwrap();
        assert!(rs.groups.is_empty(), "空白查询应返回空");
        assert_eq!(rs.total_returned, 0);
    }
}

#[test]
fn special_sql_chars_do_not_error_or_wildcard() {
    let (_dir, db) = temp_db("special");
    seed_all(&db);
    for q in ["'", "\"", "--", ";", "\\", "%_", "【】", "登录'_x"] {
        let rs = run_search(&db, q, &[], 0);
        assert!(rs.is_ok(), "特殊字符查询不应报错: {q}");
    }
}

#[test]
fn overlong_query_is_truncated_not_rejected() {
    let (_dir, db) = temp_db("long");
    seed_all(&db);
    let q = "登".repeat(500);
    let rs = run_search(&db, &q, &[], 0).unwrap();
    assert_eq!(rs.query.chars().count(), MAX_QUERY_CHARS);
}

#[test]
fn invalid_category_is_rejected() {
    let (_dir, db) = temp_db("cat");
    seed_all(&db);
    // 注意："notes" 自 v0.10 起是合法分类，这里用真正未知的分类名。
    let err = run_search(&db, "登录", &["unknown_category".into()], 0).unwrap_err();
    assert!(matches!(err, AppError::Validation(_)));
}

#[test]
fn notes_are_searchable_and_located() {
    let (_dir, db) = temp_db("notes");
    db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO notes (id, title, content, pinned, favorite, revision, created_at, updated_at)
                 VALUES ('n1','登录设计备忘','登录页要支持扫码与验证码',1,0,1,'2026-11-01T10:00:00Z','2026-11-01T10:00:00Z')",
                [],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();

    let rs = run_search(&db, "登录", &["notes".into()], 5).unwrap();
    assert_eq!(rs.groups.len(), 1);
    let group = &rs.groups[0];
    assert_eq!(group.category, "notes");
    let item = &group.items[0];
    assert_eq!(item.kind, "note");
    assert_eq!(item.target_id.as_deref(), Some("n1"));
    assert_eq!(item.title, "登录设计备忘");
    assert!(item.subtitle.contains("笔记"));
    assert!(item.snippet.contains("扫码"));
}

#[test]
fn category_filter_only_queries_selected() {
    let (_dir, db) = temp_db("filter");
    seed_all(&db);
    let rs = run_search(&db, "登录", &["tasks".into()], 0).unwrap();
    assert_eq!(rs.groups.len(), 1);
    assert_eq!(rs.groups[0].category, "tasks");
}

#[test]
fn same_title_records_with_different_ids_both_surface() {
    let (_dir, db) = temp_db("dup");
    seed_all(&db);
    db.with_conn(|c| {
            c.execute(
                "INSERT INTO quick_capture_items (id,client_id,kind,content,status,created_at,updated_at) \
                 VALUES ('q3','cli-3','text','登录流程备忘','inbox','2026-11-01T13:00:00Z','2026-11-01T13:00:00Z')",
                [],
            )?;
            c.execute(
                "INSERT INTO quick_capture_items (id,client_id,kind,content,status,created_at,updated_at) \
                 VALUES ('q4','cli-4','text','登录流程备忘','inbox','2026-11-01T14:00:00Z','2026-11-01T14:00:00Z')",
                [],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
    let rs = run_search(&db, "登录流程备忘", &["capture".into()], 0).unwrap();
    let ids: Vec<&str> = rs.groups[0].items.iter().map(|i| i.id.as_str()).collect();
    assert!(
        ids.contains(&"q3") && ids.contains(&"q4"),
        "同名不同 ID 记录都应返回"
    );
}

#[test]
fn unicode_and_mixed_case_match() {
    let (_dir, db) = temp_db("unicode");
    seed_all(&db);
    // LIKE 对 ASCII 不区分大小写：PDF 命中 spec-v2.pdf 的 display_name。
    let rs = run_search(&db, "PDF", &["shelf".into()], 0).unwrap();
    assert!(hit(&rs, "shelf", "s2"), "ASCII 大小写不敏感命中");
    let rs2 = run_search(&db, "认证模块", &["planning".into()], 0).unwrap();
    assert!(hit(&rs2, "planning", "f1"), "中文多字节命中");
}

#[test]
fn shelf_missing_reference_is_marked() {
    let (_dir, db) = temp_db("missing");
    seed_all(&db);
    let rs = run_search(&db, "spec-v2", &["shelf".into()], 0).unwrap();
    let item = &rs.groups[0].items[0];
    assert_eq!(item.status.as_deref(), Some("missing"));
    assert!(item.subtitle.contains("已失效"), "引用失效必须如实标注");
}

#[test]
fn search_hits_life_items_events_and_receipts_with_stable_target_ids() {
    let (_dir, db) = temp_db("life");
    db.with_conn(|c| {
            c.execute(
                "INSERT INTO life_items (id,name,normalized_name,category,aliases,note,created_at,updated_at) \
                 VALUES ('li1','大米','大米','粮油','[\"东北大米\"]','常买袋装','2026-09-01T00:00:00Z','2026-11-03T00:00:00Z')",
                [],
            )?;
            c.execute(
                "INSERT INTO life_events (id,event_type,title,description,occurred_at,merchant,source,created_at,updated_at) \
                 VALUES ('le1','purchase','大米','普通袋装','2026-11-03T00:00:00Z','某超市','manual','2026-11-16T00:00:00Z','2026-11-16T00:00:00Z')",
                [],
            )?;
            c.execute(
                "INSERT INTO life_event_items (id,event_id,item_id,item_name_snapshot,quantity_value,quantity_unit,total_price_minor,currency,created_at,updated_at) \
                 SELECT value,'le1','li1','大米','5','kg',4800,'CNY','2026-11-16T00:00:00Z','2026-11-16T00:00:00Z' FROM json_each('[\"lei1\",\"lei2\"]')",
                [],
            )?;
            c.execute(
                "INSERT INTO life_document_links (id,owner_type,owner_id,document_ref,document_source,document_name,mime,byte_size,transfer_state,created_at,updated_at) \
                 VALUES ('ld1','event','le1','asset-1','capture_asset','大米小票.jpg','image/jpeg',1024,'local','2026-11-16T00:00:00Z','2026-11-16T00:00:00Z')",
                [],
            )?;
            // 已删除商品不得继续出现在结果中。
            c.execute(
                "INSERT INTO life_items (id,name,normalized_name,category,aliases,note,created_at,updated_at,deleted_at) \
                 VALUES ('li-dead','大米旧称','大米旧称','','[]','','2026-09-01T00:00:00Z','2026-09-01T00:00:00Z','2026-09-02T00:00:00Z')",
                [],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();

    let rs = run_search(&db, "大米", &["life".into()], 0).unwrap();
    assert_eq!(rs.groups.len(), 1);
    let items = &rs.groups[0].items;
    let product = items.iter().find(|i| i.kind == "life_item").unwrap();
    assert_eq!(product.target_id.as_deref(), Some("li1"));
    assert!(product.subtitle.contains("共 1 次"));
    assert!(items
        .iter()
        .any(|i| i.kind == "life_event" && i.target_id.as_deref() == Some("le1")));
    assert!(items
        .iter()
        .any(|i| i.kind == "life_receipt" && i.target_id.as_deref() == Some("le1")));
    assert!(
        items
            .iter()
            .all(|i| i.id != "li-dead" && i.target_id.as_deref() != Some("li-dead")),
        "软删除商品不得返回"
    );

    // 票据名称单独命中，仍带 owner 稳定 ID 与 link 作为 parent_id。
    let receipt = run_search(&db, "大米小票", &["life".into()], 0).unwrap();
    let hit = receipt.groups[0]
        .items
        .iter()
        .find(|i| i.kind == "life_receipt")
        .unwrap();
    assert_eq!(hit.target_id.as_deref(), Some("le1"));
    assert_eq!(hit.parent_id.as_deref(), Some("ld1"));
    assert_eq!(hit.status.as_deref(), Some("local"));
}

/// 万级数据基准（任务书 §8）：10k 任务 + 10k 收集箱 + 2k 剪贴板 + 1k 暂存架，
/// 全分类一次查询。断言宽松上限防退化失控，实际耗时打印到输出供验收记录。
#[test]
fn search_scale_benchmark_10k_rows() {
    let (_dir, db) = temp_db("perf");
    db.with_conn(|c| {
            c.execute_batch("BEGIN").unwrap();
            for i in 0..10_000 {
                c.execute(
                    "INSERT INTO tasks (id,title,description,status,category,tags,priority,created_at,updated_at) \
                     VALUES (?1,?2,'性能基准描述','pending','bench','[]',1,'2026-11-01T00:00:00Z','2026-11-01T00:00:00Z')",
                    rusqlite::params![format!("pt-{i}"), format!("基准任务第 {i} 号")],
                )
                .unwrap();
            }
            for i in 0..10_000 {
                c.execute(
                    "INSERT INTO quick_capture_items (id,client_id,kind,content,status,created_at,updated_at) \
                     VALUES (?1,?2,'text',?3,'inbox','2026-11-01T00:00:00Z','2026-11-01T00:00:00Z')",
                    rusqlite::params![format!("pq-{i}"), format!("cli-{i}"), format!("收集的基准想法 {i}")],
                )
                .unwrap();
            }
            for i in 0..2_000 {
                c.execute(
                    "INSERT INTO clipboard_items (id,kind,text,preview,content_hash,byte_size,source_app,source_title,favorite,pinned,copy_count,created_at,last_seen_at) \
                     VALUES (?1,'text',?2,?2,?3,10,'bench','基准窗口',0,0,1,'2026-11-01T00:00:00Z','2026-11-01T00:00:00Z')",
                    rusqlite::params![format!("pc-{i}"), format!("剪贴板基准内容 {i}"), format!("hash-perf-{i}")],
                )
                .unwrap();
            }
            for i in 0..1_000 {
                c.execute(
                    "INSERT INTO shelf_items (id,kind,display_name,source_kind,storage_mode,byte_size,exists_state,note,created_at,updated_at) \
                     VALUES (?1,'file',?2,'manual','managed',1024,'ok','基准备注','2026-11-01T00:00:00Z','2026-11-01T00:00:00Z')",
                    rusqlite::params![format!("ps-{i}"), format!("基准文件-{i}.bin")],
                )
                .unwrap();
            }
            c.execute_batch("COMMIT").unwrap();
            Ok::<_, AppError>(())
        })
        .unwrap();

    // 常规词：命中小子集（高频子串）。
    let t0 = std::time::Instant::now();
    let rs = run_search(&db, "5000", &[], 6).unwrap();
    let hit_ms = t0.elapsed().as_millis();
    assert!(!rs.groups.is_empty(), "应命中编号 5000 系列");
    // 空结果词：全表扫描最坏路径（LIKE 不命中仍要扫完）。
    let t1 = std::time::Instant::now();
    let _ = run_search(&db, "绝不存在的搜索词xyzzy", &[], 6).unwrap();
    let miss_ms = t1.elapsed().as_millis();
    println!(
        "benchmark: 10k rows, hit {hit_ms} ms, miss {miss_ms} ms, total_returned={}",
        rs.total_returned
    );
    // 宽松上限：LIKE 扫描在 23k 行内不应接近秒级（防退化失控；非严格 SLA）。
    assert!(hit_ms < 2000, "命中查询 {hit_ms} ms 超出宽松上限");
    assert!(miss_ms < 2000, "空结果查询 {miss_ms} ms 超出宽松上限");
}

#[test]
fn knowledge_documents_are_searchable_with_kb_source() {
    let (dir, db) = temp_db("knowledge");
    db.with_conn(|c| {
            c.execute(
                "INSERT INTO knowledge_bases(id,name,description,kind,created_at,updated_at)
                 VALUES('kb1','小说设定','','personal','2026-11-18T00:00:00Z','2026-11-18T00:00:00Z')",
                [],
            )?;
            c.execute(
                "INSERT INTO knowledge_documents
                 (id,kb_id,title,source_kind,source_mode,source_path,content,content_hash,status,chunk_count,created_at,updated_at)
                 VALUES('kd1','kb1','人物设定','file','reference','C:/docs/人物.md','林深是旧城线的核心人物。','h1','indexed',1,'2026-11-18T00:00:00Z','2026-11-18T00:00:00Z')",
                [],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
    let response = run_search(&db, "林深", &["knowledge".into()], 6).unwrap();
    let group = response
        .groups
        .iter()
        .find(|g| g.category == "knowledge")
        .expect("应返回知识分组");
    assert_eq!(group.items.len(), 1);
    assert_eq!(group.items[0].id, "kd1");
    assert_eq!(group.items[0].parent_id.as_deref(), Some("kb1"));
    assert!(group.items[0].subtitle.contains("小说设定"));
    // 未命中时不应出现空分组。
    let none = run_search(&db, "不存在词xyzzy", &["knowledge".into()], 6).unwrap();
    assert!(none.groups.is_empty());
    std::fs::remove_dir_all(dir).ok();
}

/// 项目作用域（ADR-0013 P1）：只保留与项目存在显式关联的分类，其余分类
/// 即使被显式请求也不返回；未知项目不得回退成全局搜索。
#[test]
fn workspace_scope_limits_to_linked_categories() {
    let (_dir, db) = temp_db("scope");
    seed_all(&db);

    let scoped = run_search_scoped(&db, "登录", &[], 0, Some("wp1")).unwrap();
    let categories: Vec<&str> = scoped.groups.iter().map(|g| g.category.as_str()).collect();
    assert_eq!(categories, vec!["tasks", "shelf", "workspace", "planning"]);
    // 显式关联命中；未关联的同名数据不得混入。
    assert!(hit(&scoped, "tasks", "t1"));
    assert!(!hit(&scoped, "tasks", "t2"));
    assert!(hit(&scoped, "shelf", "s1"));
    assert!(!hit(&scoped, "shelf", "s2"));
    assert!(hit(&scoped, "workspace", "w1"));
    assert!(hit(&scoped, "planning", "p1"));
    // 命中行都带上项目根，前端可据此继续做项目内导航。
    for group in &scoped.groups {
        for item in &group.items {
            assert_eq!(item.workspace_project_id.as_deref(), Some("wp1"));
        }
    }

    // 显式请求无关分类：作用域优先，不返回剪贴板/应用等全局分类。
    let asked = run_search_scoped(
        &db,
        "登录",
        &["clipboard".into(), "tasks".into()],
        0,
        Some("wp1"),
    )
    .unwrap();
    assert!(matches!(asked.groups.as_slice(), [group] if group.category == "tasks"));

    // 未知 / 空项目 id：未知返回空，空串按未提供作用域处理（保持旧行为）。
    for id in ["missing", &"甲".repeat(64), &"甲".repeat(65)] {
        let unknown = run_search_scoped(&db, "登录", &[], 0, Some(id)).unwrap();
        assert_eq!((unknown.total_returned, unknown.groups.len()), (0, 0));
    }
    let unscoped = run_search_scoped(&db, "登录", &[], 0, Some("   ")).unwrap();
    assert!(hit(&unscoped, "tasks", "t2"));
    assert!(unscoped.groups.iter().any(|g| g.category == "clipboard"));
    std::fs::remove_dir_all(_dir).ok();
}
