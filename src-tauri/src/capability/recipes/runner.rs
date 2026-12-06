//! 配方运行快照、逐步持久化与条件终态；取消不回滚已发出的外部调用。
use super::*;

pub struct PreparedRun {
    pub initial: RecipeRun,
    recipe: Recipe,
    project_id: Option<String>,
    approvals: HashMap<usize, Option<String>>,
}

pub(super) fn revision(recipe: &Recipe) -> AppResult<String> {
    Ok(super::super::content_hash(&serde_json::to_vec(&(
        &recipe.id,
        &recipe.name,
        &recipe.description,
        &recipe.project_id,
        recipe.enabled,
        &recipe.steps,
        &recipe.created_at,
        &recipe.updated_at,
    ))?))
}

/// 比较准备计划对应的保存版本，并在同一写事务内建立运行快照。
pub fn start_impl(
    db: &Db,
    id: &str,
    project_id: Option<&str>,
    approvals: Vec<RecipeApprovalInput>,
    expected_revision: Option<&str>,
) -> AppResult<PreparedRun> {
    let run_id = super::recovery::new_run_id()?;
    let (recipe, effective) = db.with_transaction(|conn| {
        let recipe = read_recipe(conn, id)?;
        if !recipe.enabled {
            return Err(AppError::Validation("配方已禁用，请先启用".into()));
        }
        if let Some(expected) = expected_revision {
            if expected != revision(&recipe)? {
                return Err(AppError::Validation("配方已更新，请重新准备运行并确认".into()));
            }
        }
        let effective = resolve_run_scope(&recipe, project_id)?;
        check_project(conn, effective.as_deref())?;
        let mut blocks = Vec::new();
        for step in &recipe.steps {
            blocks.extend(inspect_step(conn, step, effective.as_deref())?.blocks);
        }
        let blocked = !blocks.is_empty();
        conn.execute(
            "INSERT INTO capability_recipe_runs(id,recipe_id,status,started_at,finished_at,steps_json,error) \
             VALUES (?1,?2,?3,?4,?5,'[]',?6)",
            params![run_id, id, if blocked { "failed" } else { "running" }, now_iso(),
                if blocked { Some(now_iso()) } else { None }, blocks.join("；")],
        )?;
        Ok((recipe, effective))
    })?;
    Ok(PreparedRun {
        initial: get_run_impl(db, &run_id)?,
        recipe,
        project_id: effective,
        approvals: approvals
            .into_iter()
            .map(|a| {
                (
                    a.index,
                    a.authorization_id
                        .map(|v| v.trim().to_string())
                        .filter(|v| !v.is_empty()),
                )
            })
            .collect(),
    })
}

/// 同步入口保留给受控调用方与测试；IPC 使用 start + 后台 execute。
pub fn run_impl(
    db: &Db,
    id: &str,
    project_id: Option<&str>,
    approvals: Vec<RecipeApprovalInput>,
) -> AppResult<RecipeRun> {
    let prepared = start_impl(db, id, project_id, approvals, None)?;
    execute_prepared_impl(db, prepared)
}

pub fn execute_prepared_impl(db: &Db, prepared: PreparedRun) -> AppResult<RecipeRun> {
    if prepared.initial.status != "running" {
        return Ok(prepared.initial);
    }
    let run_id = prepared.initial.id.clone();
    let result =
        std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| execute_steps(db, prepared)));
    match result {
        Ok(Ok(())) => {}
        Ok(Err(error)) => {
            finish_interrupted(
                db,
                &run_id,
                &format!("运行异常结束: {}", truncate_chars(&error.to_string(), 400)),
                false,
            )?;
        }
        Err(_) => finish_interrupted(
            db,
            &run_id,
            "运行执行器异常退出；进行中的步骤结果未知，不自动重试",
            false,
        )?,
    }
    get_run_impl(db, &run_id)
}

fn execute_steps(db: &Db, prepared: PreparedRun) -> AppResult<()> {
    let run_id = &prepared.initial.id;
    let mut logs: Vec<RecipeRunStepLog> = Vec::new();
    for (index, step) in prepared.recipe.steps.iter().enumerate() {
        let previous = logs
            .iter()
            .map(|log| (log.step_type.clone(), log.output.clone()))
            .collect::<Vec<_>>();
        // 运行中标记必须先落库；取消和启动下一步通过同一条件写入竞争。
        logs.push(RecipeRunStepLog {
            index,
            step_type: step.kind().into(),
            status: "running".into(),
            detail: String::new(),
            output: Value::Null,
            duration_ms: 0,
            error: None,
        });
        let started = db.with_conn(|conn| {
            Ok(conn.execute(
                "UPDATE capability_recipe_runs SET steps_json=?2 WHERE id=?1 AND status='running'",
                params![run_id, serde_json::to_string(&logs)?],
            )? > 0)
        })?;
        if !started {
            return Ok(());
        }

        let execution = super::super::steps::execute_step_scoped(
            db,
            run_id,
            step,
            &previous,
            prepared.approvals.get(&index).and_then(|a| a.as_deref()),
            prepared.project_id.as_deref().map_or(
                super::super::steps::KnowledgeExecutionScope::Global,
                super::super::steps::KnowledgeExecutionScope::Project,
            ),
        )?;
        let status = execution.status.clone();
        let message = execution.error.clone().unwrap_or_default();
        logs[index] = RecipeRunStepLog {
            index,
            step_type: step.kind().into(),
            status: status.clone(),
            detail: truncate_chars(&message, 500),
            output: cap_step_output(execution.output),
            duration_ms: execution.duration_ms,
            error: execution.error,
        };
        // 取消期间允许补齐已启动步骤的真实结果，但绝不覆盖取消终态。
        db.with_conn(|conn| {
            conn.execute(
                "UPDATE capability_recipe_runs SET steps_json=?2 WHERE id=?1 AND status IN ('running','cancelled')",
                params![run_id, serde_json::to_string(&logs)?],
            )?;
            Ok(())
        })?;
        if status != "succeeded" {
            finish(
                db,
                run_id,
                if status == "indeterminate" {
                    "indeterminate"
                } else {
                    "failed"
                },
                &message,
            )?;
            return Ok(());
        }
    }
    finish(db, run_id, "succeeded", "")
}

fn finish(db: &Db, run_id: &str, status: &str, error: &str) -> AppResult<()> {
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE capability_recipe_runs SET status=?2,finished_at=?3,error=?4 WHERE id=?1 AND status='running'",
            params![run_id, status, now_iso(), error],
        )?;
        Ok(())
    })
}

pub(super) fn finish_interrupted(
    db: &Db,
    run_id: &str,
    message: &str,
    force_unknown: bool,
) -> AppResult<()> {
    db.with_transaction(|conn| {
        let raw: String = conn.query_row("SELECT steps_json FROM capability_recipe_runs WHERE id=?1", [run_id], |r| r.get(0))?;
        let mut logs: Vec<RecipeRunStepLog> = serde_json::from_str(&raw).unwrap_or_else(|_| vec![RecipeRunStepLog {
            index: 0, step_type: "recovery".into(), status: "indeterminate".into(),
            detail: "历史步骤日志不可解析，无法确认已执行内容".into(), output: Value::Null,
            duration_ms: 0, error: Some("历史步骤日志不可解析".into()),
        }]);
        let mut uncertain = force_unknown;
        for log in &mut logs {
            if log.status == "running" {
                uncertain |= log.step_type != "knowledge_search";
                log.status = if log.step_type == "knowledge_search" { "failed" } else { "indeterminate" }.into();
                log.error = Some(message.into());
                log.detail = message.into();
            }
        }
        conn.execute(
            "UPDATE capability_recipe_runs SET status=CASE WHEN status='cancelled' THEN status ELSE ?2 END, \
             finished_at=COALESCE(finished_at,?3),steps_json=?4, \
             error=CASE WHEN status='cancelled' THEN error || '；' || ?5 ELSE ?5 END \
             WHERE id=?1 AND status IN ('running','cancelled')",
            params![run_id, if uncertain { "indeterminate" } else { "failed" }, now_iso(), serde_json::to_string(&logs)?, message],
        )?;
        Ok(())
    })
}

/// 原子条件更新防止读到 running 后把已经完成的运行改成 cancelled。
pub fn cancel_impl(db: &Db, run_id: &str) -> AppResult<RecipeRun> {
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE capability_recipe_runs SET status='cancelled',finished_at=?2, \
             error='运行已被用户取消；已启动步骤仍可能完成，不回滚副作用' WHERE id=?1 AND status='running'",
            params![run_id, now_iso()],
        )?;
        Ok(())
    })?;
    get_run_impl(db, run_id)
}
