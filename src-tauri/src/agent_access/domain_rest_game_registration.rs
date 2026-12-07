//! 既有构建、项目测试、资源和引擎事实的 HTTP 参数映射。
use super::*;
pub(super) fn handle(
    db: &Db,
    principal: &Principal,
    method: &str,
    rest: &[&str],
    query: &HashMap<String, String>,
    body: &[u8],
    guard: &dyn WriteGuard,
) -> Option<AppResult<(Value, Option<Page>)>> {
    let ["projects", raw_project, "game", tail] = rest else {
        return None;
    };
    if !matches!(
        (method, *tail),
        ("GET", "facts" | "assets" | "builds" | "tests")
            | ("POST", "facts" | "assets" | "builds" | "tests")
    ) {
        return None;
    }
    Some((|| {
        let limit = q_i64(query, "limit");
        let offset = q_i64(query, "offset");
        Ok(match (method, rest) {
            ("GET", ["projects", _, "game", "facts"]) => (
                serde_json::to_value(game::get_facts(db, principal, raw_project)?)?,
                None,
            ),
            ("POST", ["projects", _, "game", "facts"]) => {
                let input = parse_sized("game.facts.confirm", body)?;
                let facts =
                    game::confirm_facts_with_guard(db, principal, raw_project, input, guard)?;
                (serde_json::to_value(facts)?, None)
            }
            ("GET", ["projects", _, "game", "assets"]) => {
                let (items, page) = game::list_assets(db, principal, raw_project, limit, offset)?;
                (serde_json::to_value(items)?, Some(page))
            }
            ("POST", ["projects", _, "game", "assets"]) => {
                let input = parse_sized("game.asset.save", body)?;
                (
                    serde_json::to_value(game::save_asset_with_guard(
                        db,
                        principal,
                        raw_project,
                        input,
                        guard,
                    )?)?,
                    None,
                )
            }
            ("GET", ["projects", _, "game", "builds"]) => {
                let (items, page) = game::list_builds(db, principal, raw_project, limit, offset)?;
                (serde_json::to_value(items)?, Some(page))
            }
            ("GET", ["projects", _, "game", "tests"]) => {
                let (items, page) = game::list_tests(db, principal, raw_project, limit, offset)?;
                (serde_json::to_value(items)?, Some(page))
            }
            ("POST", ["projects", _, "game", "builds"]) => (
                serde_json::to_value(game::create_build_with_guard(
                    db,
                    principal,
                    raw_project,
                    parse_sized("game.build.create", body)?,
                    guard,
                )?)?,
                None,
            ),
            ("POST", ["projects", _, "game", "tests"]) => (
                serde_json::to_value(game::create_test_with_guard(
                    db,
                    principal,
                    raw_project,
                    parse_sized("game.test.create", body)?,
                    guard,
                )?)?,
                None,
            ),
            _ => unreachable!(),
        })
    })())
}
