//! CLI create_gate_tests：公共 helper 与测试分片（自 agent_access/cli.rs 1636–2097 行拆出）。

use super::*;

fn args(raw: &[&str]) -> Vec<String> {
    raw.iter().map(|s| s.to_string()).collect()
}


fn cli() -> Cli {
    Cli {
        json: false,
        limit: 50,
        offset: 0,
        fields: Vec::new(),
    }
}


/// 创建 project_rw Agent（可再授权能力），返回 (principal, row_id)。
fn agent_principal(
    db: &Db,
    suffix: &str,
    capabilities: &[(&str, &str)],
) -> (Principal, String) {
    let created =
        crate::mcp::auth::create_agent(db, &format!("cli-gate-{suffix}"), "CLI 门禁测试 Agent")
            .expect("创建 Agent");
    crate::mcp::auth::set_agent_scope(db, &created.info.id, "project_rw").expect("设置 scope");
    for (capability, resource) in capabilities {
        crate::mcp::permissions::grant(db, &created.info.id, capability, resource)
            .expect("授予能力");
    }
    (
        Principal::agent(
            created.info.id.clone(),
            created.info.agent_id.clone(),
            Source::Cli,
        ),
        created.info.id,
    )
}


mod part_1;
mod part_2;
