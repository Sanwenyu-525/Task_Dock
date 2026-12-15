//! 构建 → 功能验收的反向索引（只读）。
//!
//! 构建页只掌握「哪个仓库的哪个构建编号」，而功能验收把选中的制品快照写进
//! `development_feature_reviews.results_json` 的第一项（`$[0].artifact`）。
//! 本模块按这份快照反查引用它的功能验收，回答「这个构建支撑了哪些功能」。
//!
//! 只陈述已保存的记录时点事实：`revision_matches` / `criteria_matches` 仅比较
//! 功能版本号与验收标准哈希，不重读证据文件、不重算范围版本。是否仍为当前结论
//! 必须回到「质量与验收」按完整范围核对，本查询不替它下结论。

use super::EntityRef;
use crate::{
    collab::util::sha256_bytes, commands::development_workspace::ensure_development_project,
    db::Db, error::AppError, error::AppResult,
};
use rusqlite::{params, Connection};
use serde::Serialize;
use std::sync::Arc;
use tauri::State;

/// 与前端 `BUILD_ID_PATTERN` 一致：构建编号只允许仓库内的安全字符。
fn build_id_pattern_ok(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 200
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FeatureReviewRef {
    pub r#ref: EntityRef,
    pub title: String,
    /// 记录时点保存的功能版本。
    pub feature_revision: i64,
    /// 功能当前版本（与记录版本不同即说明功能已改）。
    pub current_revision: i64,
    pub review_id: String,
    pub reviewed_at: String,
    pub actor: String,
    pub verdict: String,
    pub artifact_name: String,
    pub run_id: String,
    pub build_link_id: String,
    /// 同一功能、同一构建被验收过的次数（只展示最新一次）。
    pub review_count: i64,
    pub revision_matches: bool,
    pub criteria_matches: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BuildFeatureReviews {
    pub reviews: Vec<FeatureReviewRef>,
    /// 命中功能数超过单页上限：列表不是完整范围。
    pub truncated: bool,
    /// 构建登记项本身是否可解析出制品快照（false = 记录存在但结构不完整）。
    pub unreadable: bool,
}

/// 每个功能只取最新一次引用该构建的验收，并统计引用次数。
const SQL: &str = "WITH matched AS (
    SELECT r.id,r.feature_id,r.feature_revision,r.created_at,r.actor,r.criteria_version,
           json_extract(r.results_json,'$[0].artifact.verdict') AS verdict,
           json_extract(r.results_json,'$[0].artifact.artifactName') AS artifact_name,
           json_extract(r.results_json,'$[0].artifact.runId') AS run_id,
           json_extract(r.results_json,'$[0].artifact.buildLinkId') AS build_link_id,
           ROW_NUMBER() OVER (PARTITION BY r.feature_id ORDER BY r.created_at DESC,r.rowid DESC) AS rn,
           COUNT(*) OVER (PARTITION BY r.feature_id) AS review_count
      FROM development_feature_reviews r
     WHERE r.workspace_project_id=?1
       AND json_extract(r.results_json,'$[0].artifact.devProjectId')=?2
       AND json_extract(r.results_json,'$[0].artifact.buildId')=?3)
  SELECT m.id,m.feature_id,f.project_id,f.title,f.revision,m.feature_revision,m.created_at,m.actor,
         m.verdict,m.artifact_name,m.run_id,m.build_link_id,m.review_count,f.acceptance_criteria,m.criteria_version
    FROM matched m JOIN planning_features f ON f.id=m.feature_id
   WHERE m.rn=1
   ORDER BY m.created_at DESC,m.id LIMIT 21";

/// 单页最多返回 20 个功能，第 21 行只用于标记截断。
const PAGE: usize = 20;

pub fn read(
    db: &Db,
    root: &str,
    dev_project_id: &str,
    build_id: &str,
) -> AppResult<BuildFeatureReviews> {
    let dev_project_id = dev_project_id.trim();
    let build_id = build_id.trim();
    if dev_project_id.is_empty() {
        return Err(AppError::Validation("缺少构建所属仓库".into()));
    }
    if !build_id_pattern_ok(build_id) {
        return Err(AppError::Validation(
            "构建编号只能包含字母、数字、点、下划线和短横线".into(),
        ));
    }
    db.with_read(|conn| read_rows(conn, root, dev_project_id, build_id))
}

fn read_rows(
    conn: &Connection,
    root: &str,
    dev_project_id: &str,
    build_id: &str,
) -> AppResult<BuildFeatureReviews> {
    // 只读仍要过开发项目门禁：其他类型的项目没有这套验收记录。
    ensure_development_project(conn, root, false)?;
    let mut stmt = conn.prepare(SQL)?;
    let mut rows = stmt.query(params![root, dev_project_id, build_id])?;
    let mut reviews = Vec::new();
    let mut truncated = false;
    let mut unreadable = false;
    while let Some(row) = rows.next()? {
        let criteria: String = row.get(13)?;
        let saved_criteria: String = row.get(14)?;
        let artifact_name: Option<String> = row.get(9)?;
        let run_id: Option<String> = row.get(10)?;
        let build_link_id: Option<String> = row.get(11)?;
        // 记录里没有完整的制品快照时如实标记，不能当成「引用了但判定为空」。
        if artifact_name.is_none() || run_id.is_none() {
            unreadable = true;
        }
        let feature_revision: i64 = row.get(5)?;
        let current_revision: i64 = row.get(4)?;
        reviews.push(FeatureReviewRef {
            r#ref: EntityRef {
                workspace_project_id: root.to_owned(),
                kind: "feature".into(),
                id: row.get(1)?,
                planning_project_id: Some(row.get(2)?),
            },
            title: row.get(3)?,
            feature_revision,
            current_revision,
            review_id: row.get(0)?,
            reviewed_at: row.get(6)?,
            actor: row.get(7)?,
            verdict: row.get::<_, Option<String>>(8)?.unwrap_or_default(),
            artifact_name: artifact_name.unwrap_or_default(),
            run_id: run_id.unwrap_or_default(),
            build_link_id: build_link_id.unwrap_or_default(),
            review_count: row.get(12)?,
            revision_matches: feature_revision == current_revision,
            criteria_matches: sha256_bytes(criteria.as_bytes()) == saved_criteria,
        });
        if reviews.len() > PAGE {
            truncated = true;
            reviews.truncate(PAGE);
            break;
        }
    }
    Ok(BuildFeatureReviews {
        reviews,
        truncated,
        unreadable,
    })
}

#[tauri::command]
pub async fn development_lifecycle_build_reviews<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    db: State<'_, Arc<Db>>,
    workspace_project_id: String,
    dev_project_id: String,
    build_id: String,
) -> AppResult<BuildFeatureReviews> {
    super::artifact_tests::desktop(window, db, move |db| {
        read(db, &workspace_project_id, &dev_project_id, &build_id)
    })
    .await
}
