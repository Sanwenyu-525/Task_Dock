//! Acquire current artifact observations before entering a SQLite read or write transaction.
use std::cell::RefCell;
use std::collections::{BTreeMap, HashMap};
use std::marker::PhantomData;
use std::rc::Rc;
use std::time::{Duration, Instant};

use rusqlite::{params, Connection};

use super::evidence::{
    artifact_evidence_check_in_conn, binding_in_conn, Binding, GameArtifactCheck,
};
use super::evidence_cache::{self, ArtifactHold, FileCheck};
use super::evidence_history::{latest_check_in_conn, record_check_in_conn};
use super::files::{prepare_artifact, ArtifactReadError};
use crate::commands::game_workspace::ensure_game_project;
use crate::db::Db;
use crate::error::{AppError, AppResult};

#[derive(Clone, Copy)]
pub(crate) enum ArtifactCheckScope<'a> {
    Run(&'a str),
    Runs(&'a [String]),
    Object(&'a str),
    Build(&'a str),
    Lifecycle,
}

struct ActiveScope {
    id: uuid::Uuid,
    project: String,
    fresh: bool,
    observations: HashMap<String, (String, FileCheck)>,
}

thread_local! {
    static ACTIVE_SCOPES: RefCell<Vec<ActiveScope>> = const { RefCell::new(Vec::new()) };
}

/// The handle stays open through the caller's commit. Active proof is scoped to this thread.
pub(crate) struct ArtifactEvidenceGuard {
    id: Option<uuid::Uuid>,
    _files: Vec<ArtifactHold>,
    checks: HashMap<String, GameArtifactCheck>,
    _thread: PhantomData<Rc<()>>,
}

impl Drop for ArtifactEvidenceGuard {
    fn drop(&mut self) {
        if let Some(id) = self.id {
            ACTIVE_SCOPES.with(|scopes| scopes.borrow_mut().retain(|scope| scope.id != id));
        }
    }
}

struct PathCheck {
    bindings: Vec<Binding>,
    observation: FileCheck,
    hold: Option<ArtifactHold>,
    identity: Option<String>,
}

fn selected_runs_in_conn(
    conn: &Connection,
    project: &str,
    scope: ArtifactCheckScope<'_>,
) -> AppResult<Vec<String>> {
    let (condition, value) = match scope {
        ArtifactCheckScope::Run(run) => return Ok(vec![run.into()]),
        ArtifactCheckScope::Runs(runs) => return Ok(runs.to_vec()),
        ArtifactCheckScope::Object(id) => ("c.object_id=?2", Some(id)),
        ArtifactCheckScope::Build(id) => ("r.build_id=?2", Some(id)),
        ArtifactCheckScope::Lifecycle => ("?2 IS NULL AND EXISTS(SELECT 1 FROM game_lifecycle_evidence e
          WHERE e.project_id=r.project_id AND e.iteration=COALESCE((SELECT iteration FROM game_lifecycle_activity a
            WHERE a.project_id=r.project_id ORDER BY a.revision DESC LIMIT 1),1)
          AND ((e.kind IN ('build','release_plan') AND e.reference_id=r.build_id)
               OR (e.kind='test' AND e.reference_id='object_run:'||r.id)))", None),
    };
    let sql = format!(
        "SELECT r.id FROM game_test_runs r
         JOIN game_test_cases c ON c.project_id=r.project_id AND c.id=r.case_id
         JOIN game_test_execution_receipts e ON e.project_id=r.project_id AND e.run_id=r.id
         WHERE r.project_id=?1 AND {condition}
           AND e.result='passed' AND r.case_revision=c.revision AND c.status='active'
           AND NOT EXISTS(SELECT 1 FROM game_test_runs x
             WHERE x.project_id=r.project_id AND x.case_id=r.case_id AND x.build_id=r.build_id
               AND (COALESCE(julianday(x.executed_at),0),x.created_at,x.id) >
                   (COALESCE(julianday(r.executed_at),0),r.created_at,r.id))
         ORDER BY r.executed_at DESC,r.id"
    );
    let mut statement = conn.prepare(&sql)?;
    let ids = statement
        .query_map(params![project, value], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    Ok(ids)
}

fn bindings_in_conn(
    conn: &Connection,
    project: &str,
    scope: ArtifactCheckScope<'_>,
) -> AppResult<Vec<Binding>> {
    selected_runs_in_conn(conn, project, scope)?
        .into_iter()
        .filter_map(|id| binding_in_conn(conn, project, &id).transpose())
        .collect()
}

pub(crate) fn prepare_artifact_evidence(
    db: &Db,
    project: &str,
    scope: ArtifactCheckScope<'_>,
    force: bool,
) -> AppResult<ArtifactEvidenceGuard> {
    let (bindings, prior_checks) = db.with_read(|conn| {
        ensure_game_project(conn, project, false)?;
        let bindings = bindings_in_conn(conn, project, scope)?;
        let mut prior_checks = HashMap::new();
        for binding in &bindings {
            if let Some(id) =
                latest_check_in_conn(conn, project, &binding.run_id)?.and_then(|check| check.id)
            {
                prior_checks.insert(binding.run_id.clone(), id);
            }
        }
        Ok((bindings, prior_checks))
    })?;
    let mut by_path = BTreeMap::<_, Vec<Binding>>::new();
    for binding in bindings
        .into_iter()
        .filter(|binding| binding.result == "passed")
    {
        let key = (binding.root.clone(), binding.registered_path.clone());
        by_path.entry(key).or_default().push(binding);
    }

    let deadline = Instant::now() + Duration::from_secs(60);
    let mut paths = Vec::with_capacity(by_path.len());
    for ((root, path), bindings) in by_path {
        let prepared = path.as_deref().map_or_else(
            || {
                Err(ArtifactReadError {
                    status: "missing",
                    error: AppError::NotFound("登记构建已丢失，无法复核产物".into()),
                })
            },
            |path| prepare_artifact(&root, path),
        );
        let (observation, hold, identity) = match prepared {
            Ok(file) => {
                let identity = file.identity.clone();
                let (digest, hold) = evidence_cache::check_until(file, force, deadline);
                (digest, hold, Some(identity))
            }
            Err(error) => (FileCheck::failed(error), None, None),
        };
        paths.push(PathCheck {
            bindings,
            observation,
            hold,
            identity,
        });
    }

    if paths.iter().any(|path| {
        path.bindings
            .iter()
            .any(|binding| prior_checks.get(&binding.run_id) != Some(&path.observation.id))
    }) {
        db.with_transaction(|conn| {
            let active: bool = conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM workspace_projects WHERE id=?1 AND kind='game' AND status='active')",
                [project], |row| row.get(0),
            )?;
            if !active {
                return Ok(());
            }
            for path in &mut paths {
                if let Some(hold) = &path.hold {
                    let binding = &path.bindings[0];
                    if let Err(error) = hold.ensure_current(&binding.root, binding.registered_path.as_deref().unwrap_or("")) {
                        path.observation = FileCheck::failed(error);
                        path.hold = None;
                    }
                }
                for binding in &path.bindings {
                    if prior_checks.get(&binding.run_id) == Some(&path.observation.id) {
                        continue;
                    }
                    if binding_in_conn(conn, project, &binding.run_id)?.as_ref() != Some(binding) {
                        continue;
                    }
                    let result = binding.result(path.observation.clone());
                    record_check_in_conn(conn, project, &binding.run_id, &result)?;
                }
            }
            Ok(())
        })?;
    }

    let mut checks = HashMap::new();
    let mut observations = HashMap::new();
    let mut files = Vec::new();
    for path in paths {
        for binding in path.bindings {
            checks.insert(
                binding.run_id.clone(),
                binding.result(path.observation.clone()),
            );
            if let (Some(_), Some(identity)) = (&path.hold, &path.identity) {
                observations.insert(binding.run_id, (identity.clone(), path.observation.clone()));
            }
        }
        files.extend(path.hold);
    }
    let id = (!observations.is_empty()).then(|| {
        let id = uuid::Uuid::new_v4();
        ACTIVE_SCOPES.with(|scopes| {
            scopes.borrow_mut().push(ActiveScope {
                id,
                project: project.into(),
                fresh: force,
                observations,
            })
        });
        id
    });
    Ok(ArtifactEvidenceGuard {
        id,
        _files: files,
        checks,
        _thread: PhantomData,
    })
}

pub(super) fn scoped_file_check(project: &str, run: &str, identity: &str) -> Option<FileCheck> {
    ACTIVE_SCOPES.with(|scopes| {
        scopes.borrow().iter().rev().find_map(|scope| {
            (scope.project == project)
                .then(|| scope.observations.get(run))
                .flatten()
                .filter(|(observed_identity, _)| observed_identity == identity)
                .map(|(_, check)| check.clone())
        })
    })
}

pub(crate) fn require_fresh_artifact_evidence_in_conn(
    conn: &Connection,
    project: &str,
    scope: ArtifactCheckScope<'_>,
) -> AppResult<()> {
    for binding in bindings_in_conn(conn, project, scope)? {
        if !artifact_evidence_check_in_conn(conn, project, &binding.run_id)?
            .is_some_and(|check| check.status == "available")
        {
            continue;
        }
        let path = binding.registered_path.as_deref().unwrap_or("");
        let current = prepare_artifact(&binding.root, path).map_err(|failure| failure.error)?;
        let confirmed = ACTIVE_SCOPES.with(|scopes| {
            scopes.borrow().iter().any(|scope| {
                scope.fresh
                    && scope.project == project
                    && scope
                        .observations
                        .get(&binding.run_id)
                        .is_some_and(|(identity, _)| identity == &current.identity)
            })
        });
        if !confirmed {
            return Err(AppError::Conflict(
                "确认前需要本次构建产物 SHA-256 复核，请重新检查后再提交".into(),
            ));
        }
    }
    Ok(())
}

pub(crate) fn recheck_artifact_evidence(
    db: &Db,
    project: &str,
    run: &str,
) -> AppResult<GameArtifactCheck> {
    db.with_read(|conn| {
        ensure_game_project(conn, project, true)?;
        let binding = binding_in_conn(conn, project, run)?
            .ok_or_else(|| AppError::NotFound("当前项目中没有对应的受控回执".into()))?;
        if binding.result != "passed" {
            return Err(AppError::Conflict(
                "原执行未通过 SHA-256 校验，请创建新的执行请求".into(),
            ));
        }
        Ok(())
    })?;
    let checked = prepare_artifact_evidence(db, project, ArtifactCheckScope::Run(run), true)?;
    db.with_read(|conn| {
        let current = artifact_evidence_check_in_conn(conn, project, run)?
            .ok_or_else(|| AppError::NotFound("当前项目中没有对应的受控回执".into()))?;
        if current.id.is_none() {
            if let Some(check) = checked
                .checks
                .get(run)
                .filter(|check| check.status == current.status)
            {
                return Ok(check.clone());
            }
        }
        Ok(current)
    })
}
