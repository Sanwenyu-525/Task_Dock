//! 游戏内容领域的枚举白名单与输入容量限制。

// ── 枚举与上限 ─────────────────────────────────────────────────────────

pub(super) const OBJECT_TYPES: &[&str] = &["system", "mechanic", "level", "character"];

pub(super) const LIFECYCLES: &[&str] = &[
    "draft",
    "active",
    "review",
    "approved",
    "deprecated",
    "archived",
];

/// 表 CHECK 允许的关系（为将来 scene 类型预留，避免再次重建表）。
pub(super) const EDGE_RELATIONS: &[&str] =
    &["uses_mechanic", "depends_on", "uses_scene", "appears_in"];

/// M0 实际开放的关系；其余在 service 层拒绝。
pub(super) const OPEN_RELATIONS: &[&str] = &["uses_mechanic", "depends_on"];

pub(super) const MAX_NAME_CHARS: usize = 240;

pub(super) const MAX_SLUG_CHARS: usize = 120;

pub(super) const MAX_SUMMARY_CHARS: usize = 1000;

pub(super) const MAX_FIELD_CHARS: usize = 4000;

pub(super) const MAX_NOTE_CHARS: usize = 2000;

pub(super) const MAX_LIST_ROWS: i64 = 200;

pub(super) const MAX_PARENT_DEPTH: usize = 64;

/// W1 跨域关联只允许公共事项与已登记资源；不把任意文件路径塞进关联表。
pub(super) const LINK_TARGET_KINDS: &[&str] = &["item", "asset"];

pub(super) const MAX_ROLE_CHARS: usize = 80;

/// W3（I0/I1）：工程实现引用的类型与保留角色前缀。
///
/// 复用 W1 的 `game_content_asset_links` 与 `game_assets`，不新增第二套文件事实源；
/// `impl:<kind>` 是机器可读的保留前缀，用户填写的角色名保存在 `note`，两者不混淆。
pub(super) const IMPLEMENTATION_KINDS: &[&str] = &["source", "config", "scene", "asset"];

pub(super) const IMPLEMENTATION_ROLE_PREFIX: &str = "impl:";

pub(super) const MAX_IMPLEMENTATION_LABEL_CHARS: usize = 80;

/// W2：三态独立枚举；不复用 lifecycle，也不允许前端提交组合状态。
pub(super) const DESIGN_STATUSES: &[&str] = &["draft", "review", "approved"];

pub(super) const IMPLEMENTATION_STATUSES: &[&str] = &["not_started", "in_progress", "implemented"];

pub(super) const VERIFICATION_STATUSES: &[&str] = &["not_tested", "passed", "failed", "waived"];

/// 结构化参数值类型；seconds/frames/percent 校验单位与数值范围，text/boolean 不写单位。
pub(super) const PARAM_VALUE_TYPES: &[&str] = &[
    "number", "integer", "seconds", "frames", "percent", "boolean", "text",
];

pub(super) const MAX_PARAM_ROWS: usize = 200;

pub(super) const MAX_PARAM_KEY_CHARS: usize = 64;

pub(super) const MAX_PARAM_NAME_CHARS: usize = 160;

pub(super) const MAX_PARAM_UNIT_CHARS: usize = 16;

pub(super) const MAX_PARAM_NOTE_CHARS: usize = 4000;

/// W4a：设计版本只存设计内容，不把实现/验证状态混入快照。
pub(super) const MAX_DESIGN_VERSION_SUMMARY_CHARS: usize = 500;

pub(super) const MAX_DESIGN_VERSION_AUTHOR_CHARS: usize = 120;

pub(super) const MAX_DESIGN_SNAPSHOT_BYTES: usize = 512 * 1024;

pub(super) const MAX_IMPACT_ROWS: i64 = 100;

/// W4b：试玩会话最多关联 20 个对象；观察最多 6 类；状态只允许向前流转。
pub(super) const PLAYTEST_SOURCES: &[&str] = &["manual", "imported", "agent"];

pub(super) const PLAYTEST_CATEGORIES: &[&str] = &[
    "feel",
    "difficulty",
    "readability",
    "flow",
    "performance",
    "defect",
];

pub(super) const PLAYTEST_CONFIDENCES: &[&str] = &["low", "medium", "high"];

pub(super) const PLAYTEST_STATUSES: &[&str] =
    &["open", "triaged", "action_linked", "resolved", "dismissed"];

/// W5a：运行结果是实际执行回执，不冒充验收结论。
pub(super) const TEST_RUN_RESULTS: &[&str] = &["passed", "failed", "blocked", "skipped", "unknown"];

pub(super) const TEST_RUN_SOURCES: &[&str] = &["manual", "automated", "imported"];

pub(super) const MAX_PLAYTEST_OBJECTS: usize = 20;

pub(super) const MAX_PLAYTEST_SESSIONS: i64 = 50;

pub(super) const MAX_PLAYTEST_OBSERVATIONS: i64 = 100;

pub(super) const MAX_PLAYTEST_ENVIRONMENT_CHARS: usize = 200;

pub(super) const MAX_PLAYTEST_GOAL_CHARS: usize = 500;

pub(super) const MAX_PLAYTEST_PARTICIPANTS_CHARS: usize = 200;

pub(super) const MAX_PLAYTEST_VERSION_CHARS: usize = 120;

pub(super) const MAX_PLAYTEST_TIME_CHARS: usize = 64;

pub(super) const MAX_PLAYTEST_DESCRIPTION_CHARS: usize = 2000;

pub(super) const MAX_PLAYTEST_EXPECTED_CHARS: usize = 1000;

pub(super) const MAX_PLAYTEST_IMPACT_CHARS: usize = 200;

pub(super) const MAX_PLAYTEST_TIMECODE_CHARS: usize = 40;

pub(super) const MAX_PLAYTEST_NOTE_CHARS: usize = 2000;

pub(super) const MAX_TEST_CASES: i64 = 200;

pub(super) const MAX_TEST_RUNS: i64 = 200;

pub(super) const MAX_TEST_CASE_TITLE_CHARS: usize = 240;

pub(super) const MAX_TEST_CASE_TEXT_CHARS: usize = 4000;

pub(super) const MAX_TEST_CASE_PLATFORM_CHARS: usize = 200;

pub(super) const MAX_TEST_RUN_ACTUAL_CHARS: usize = 4000;

pub(super) const MAX_TEST_RUN_EXECUTED_BY_CHARS: usize = 120;

pub(super) const MAX_TEST_RUN_ENVIRONMENT_CHARS: usize = 200;

pub(super) const MAX_TEST_RUN_TIME_CHARS: usize = 64;

pub(super) const MAX_TEST_RUN_TIMECODE_CHARS: usize = 40;

pub(super) const MAX_TEST_RUN_NOTE_CHARS: usize = 2000;

pub(super) const MAX_TEST_CASE_SNAPSHOT_BYTES: usize = 256 * 1024;

/// W5b：验收决定是对象级最终判断；门禁状态与阻断严重级别分开，waived 不计为 pass。
pub(super) const ACCEPTANCE_CONCLUSIONS: &[&str] = &["approved", "rejected"];

pub(super) const BLOCKER_SEVERITIES: &[&str] = &["P0", "P1", "P2", "P3"];

pub(super) const BLOCKER_STATUSES: &[&str] = &["open", "resolved"];

pub(super) const WAIVER_TARGET_TYPES: &[&str] = &["test_case", "blocker"];

pub(super) const MAX_ACCEPTANCE_DECISIONS: i64 = 50;

pub(super) const MAX_ACCEPTANCE_BLOCKERS: i64 = 200;

pub(super) const MAX_ACCEPTANCE_WAIVERS: i64 = 200;

pub(super) const MAX_RELEASE_REFS: i64 = 200;

pub(super) const MAX_ACCEPTANCE_SCOPE_CHARS: usize = 240;

pub(super) const MAX_ACCEPTANCE_RATIONALE_CHARS: usize = 4000;

pub(super) const MAX_ACCEPTANCE_DECIDED_BY_CHARS: usize = 120;

pub(super) const MAX_ACCEPTANCE_TIME_CHARS: usize = 64;

pub(super) const MAX_BLOCKER_TITLE_CHARS: usize = 240;

pub(super) const MAX_BLOCKER_DETAIL_CHARS: usize = 4000;

pub(super) const MAX_BLOCKER_RESOLUTION_CHARS: usize = 2000;

pub(super) const MAX_WAIVER_REASON_CHARS: usize = 2000;

pub(super) const MAX_WAIVER_APPROVED_BY_CHARS: usize = 120;

pub(super) const MAX_RELEASE_NAME_CHARS: usize = 200;

pub(super) const MAX_RELEASE_CHANNEL_CHARS: usize = 80;

pub(super) const MAX_RELEASE_URL_CHARS: usize = 500;

pub(super) const MAX_RELEASE_NOTE_CHARS: usize = 2000;

pub(super) const MAX_ACCEPTANCE_SNAPSHOT_BYTES: usize = 1024 * 1024;
