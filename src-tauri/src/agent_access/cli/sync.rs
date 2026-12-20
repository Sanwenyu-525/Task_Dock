//! CLI sync 命令组（自 execute_inner 拆分）。

use super::*;

pub(super) fn execute(
    db: &Db,
    principal: &Principal,
    args: &mut Vec<String>,
    sub: &str,
) -> AppResult<Outcome> {
    match sub {
        "status" => {
            perms::require(db, principal, Capability::ProjectsRead, "")?;
            let status = file_sync::status(db)?;
            let human = match &status.workspace {
                Some(ws) => format!(
                    "{}\t{} 个文件\t{} 待导入\t{} 冲突",
                    ws.root_path, ws.file_count, status.pending_imports, status.conflicts
                ),
                None => "工作空间尚未初始化（taskdock sync init）".to_string(),
            };
            Ok(Outcome {
                data: serde_json::to_value(&status)?,
                page: None,
                human,
            })
        }
        "init" => {
            require_local_sync_write(principal)?;
            let path = take_flag(args, "--path");
            let name = take_flag(args, "--name");
            let row = workspace::init(db, path.as_deref(), name.as_deref())?;
            let report = projection::export_all(db, &row)?;
            let data = json!({
                "workspace": row,
                "export": report,
            });
            Ok(Outcome {
                human: format!(
                    "初始化完成：{}\n写入 {}，跳过 {}，失败 {}",
                    row.root_path, report.written, report.skipped, report.failed
                ),
                data,
                page: None,
            })
        }
        "export" | "push" => {
            require_local_sync_write(principal)?;
            let row = workspace::active(db)?
                .ok_or_else(|| AppError::NotFound("工作空间尚未初始化".into()))?;
            let report = projection::export_all(db, &row)?;
            Ok(Outcome {
                human: format!(
                    "导出完成：写入 {}，跳过 {}，失败 {}，文件 {}",
                    report.written,
                    report.skipped,
                    report.failed,
                    report.files.len()
                ),
                data: serde_json::to_value(&report)?,
                page: None,
            })
        }
        // 兼容别名：旧文档里的 pull/push 分别对应 scan/export。
        "scan" | "pull" => {
            let row = workspace::active(db)?
                .ok_or_else(|| AppError::NotFound("工作空间尚未初始化".into()))?;
            // 扫描身份就是调用者：本机 CLI = 可信本机；带 token 的 Agent 会被拒绝
            // （文件导入不能由 Agent 触发，避免自授权循环）。
            let report = file_sync::scan(db, principal, &row)?;
            Ok(Outcome {
                human: format!(
                    "扫描 {}，导入 {}，待批准 {}，跳过 {}，失败 {}，冲突 {}",
                    report.scanned,
                    report.imported,
                    report.pending_review,
                    report.skipped,
                    report.failed,
                    report.conflicts
                ),
                data: serde_json::to_value(&report)?,
                page: None,
            })
        }
        "conflicts" => {
            perms::require(db, principal, Capability::ProjectsRead, "")?;
            let items = file_sync::list_conflicts(db)?;
            let human = items
                .iter()
                .map(|c| format!("{}\t{}\t{}", c.id, c.status, c.rel_path))
                .collect::<Vec<_>>()
                .join("\n");
            Ok(Outcome {
                data: serde_json::to_value(&items)?,
                page: None,
                human,
            })
        }
        "resolve" => {
            let id = require_positional(args, "conflict_id")?;
            // 新协议：--resolution db|file|dismiss；兼容旧写法 --action keep-db|keep-file|dismiss。
            let resolution = match take_flag(args, "--resolution") {
                Some(value) if !value.trim().is_empty() => value,
                _ => match take_flag(args, "--action") {
                    Some(value) => match value.trim() {
                        "keep-db" => "db".to_string(),
                        "keep-file" => "file".to_string(),
                        "dismiss" => "dismiss".to_string(),
                        other => {
                            return Err(usage_err(&format!(
                                "resolution 必须是 db|file|dismiss（当前 {other}）"
                            )))
                        }
                    },
                    None => {
                        return Err(usage_err("sync resolve 需要 --resolution db|file|dismiss"))
                    }
                },
            };
            let item = file_sync::resolve_conflict(db, principal, &id, &resolution)?;
            Ok(Outcome {
                human: format!("冲突 {} → {}", item.id, item.status),
                data: serde_json::to_value(&item)?,
                page: None,
            })
        }
        other => Err(usage_err(&format!("未知子命令 sync {other}"))),
    }
}
