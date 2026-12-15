//! 仅导入操作者声明的制品断言。整套报告用于交叉核对，不能扩大制品覆盖范围。
use super::{
    safe_file::{check_read, safe_name, Directory},
    Artifact, Assertion, Report,
};
use crate::error::{AppError, AppResult};
use serde::Deserialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    io::{ErrorKind, Read},
    path::Path,
};

const MAX_FILE_BYTES: u64 = 512 * 1024 * 1024;

fn invalid(message: &str) -> AppError {
    AppError::Validation(message.into())
}

pub(super) fn artifact(build_dir: &Path, build: &Value, name: &str) -> AppResult<Artifact> {
    let mut entries = build["artifacts"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|entry| {
            entry["name"]
                .as_str()
                .is_some_and(|n| n.eq_ignore_ascii_case(name))
        });
    let entry = entries
        .next()
        .ok_or_else(|| invalid("所选制品不在构建台账中"))?;
    if entries.next().is_some()
        || entry["name"] != name
        || entry["kind"] != "file"
        || !safe_name(name)
    {
        return Err(invalid("制品名称无效、重复或不是文件"));
    }
    let dir = Directory::open(build_dir)?.child("artifacts")?;
    let mut file = dir
        .file(name)
        .map_err(|_| invalid("制品副本缺失或路径不可验证"))?;
    let before = file.metadata()?;
    if before.len() > MAX_FILE_BYTES || entry["bytes"].as_u64() != Some(before.len()) {
        return Err(invalid("制品副本超过 512 MiB 或大小与台账不符"));
    }
    let mut hash = Sha256::new();
    let mut bytes = 0;
    let mut buffer = [0u8; 64 * 1024];
    let mut reader = (&mut file).take(before.len() + 1);
    loop {
        let n = reader.read(&mut buffer)?;
        if n == 0 {
            break;
        }
        hash.update(&buffer[..n]);
        bytes += n as u64;
    }
    check_read(&file, &before, bytes)?;
    let sha256 = format!("{:x}", hash.finalize());
    if !entry["sha256"]
        .as_str()
        .is_some_and(|s| s.eq_ignore_ascii_case(&sha256))
    {
        return Err(invalid("制品副本的 SHA-256 与构建台账不符"));
    }
    Ok(Artifact {
        name: name.into(),
        bytes,
        sha256,
    })
}

pub(super) fn sources(build_dir: &Path) -> AppResult<(Vec<String>, bool)> {
    let build = Directory::open(build_dir)?;
    let reports = match build.child("test-reports") {
        Ok(dir) => dir,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok((Vec::new(), false)),
        Err(error) => return Err(error.into()),
    };
    let (mut names, truncated) = reports.directories()?;
    names.retain(|s| safe_name(s));
    names.sort();
    Ok((names, truncated))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Manifest {
    format: String,
    build_id: String,
    commit: String,
    artifact: Artifact,
    command: String,
    exit_code: i32,
    channel: String,
    observed_at: String,
    report_file: String,
    artifact_assertions: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Vitest {
    num_total_tests: u32,
    num_passed_tests: u32,
    num_failed_tests: u32,
    num_pending_tests: u32,
    #[serde(default)]
    num_todo_tests: u32,
    #[serde(default)]
    num_failed_test_suites: u32,
    num_total_test_suites: Option<u32>,
    num_passed_test_suites: Option<u32>,
    #[serde(default)]
    num_pending_test_suites: u32,
    success: Option<bool>,
    snapshot: Option<SnapshotStatus>,
    #[serde(default)]
    unhandled_errors: Vec<Value>,
    test_results: Vec<Suite>,
}

#[derive(Deserialize)]
struct SnapshotStatus {
    failure: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Suite {
    status: Option<String>,
    #[serde(default)]
    message: String,
    assertion_results: Vec<Case>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Case {
    full_name: String,
    status: String,
    #[serde(default)]
    failure_messages: Vec<String>,
}

impl Vitest {
    fn selected(&self, names: &[String]) -> AppResult<(Vec<Assertion>, bool)> {
        if names.is_empty() || names.len() > 100 || self.num_total_tests > 10_000 {
            return Err(invalid(
                "清单应列出 1 至 100 条制品断言，整份报告最多 10000 条断言",
            ));
        }
        let mut all = HashMap::new();
        let mut counts = [0u32; 4];
        let mut incomplete = self.success != Some(true)
            || self
                .snapshot
                .as_ref()
                .is_some_and(|snapshot| snapshot.failure)
            || self.num_failed_test_suites > 0
            || self.num_pending_test_suites > 0
            || !self.unhandled_errors.is_empty();
        for suite in &self.test_results {
            let failed_before = counts[1];
            for case in &suite.assertion_results {
                let (index, status) = match case.status.as_str() {
                    "passed" => (0, "passed"),
                    "failed" => (1, "failed"),
                    "pending" | "skipped" => (2, "skipped"),
                    "todo" => (3, "skipped"),
                    _ => return Err(invalid("未知的 Vitest 断言状态")),
                };
                if case.full_name.trim().is_empty()
                    || all.insert(case.full_name.as_str(), status).is_some()
                    || all.len() > 10_000
                {
                    return Err(invalid("报告断言名称为空、重复或断言数量超限"));
                }
                if status != "failed" && !case.failure_messages.is_empty() {
                    return Err(invalid("断言状态与错误信息矛盾"));
                }
                counts[index] += 1;
            }
            if suite.status.as_deref() == Some("passed") && counts[1] != failed_before {
                return Err(invalid("套件状态与失败断言矛盾"));
            }
            incomplete |=
                suite.status.as_deref().is_some_and(|s| s != "passed") || !suite.message.is_empty();
        }
        // Vitest 的套件数包含嵌套 describe，不能直接等同于 testResults 文件数。
        if self.num_total_test_suites.is_some() != self.num_passed_test_suites.is_some() {
            return Err(invalid("测试套件汇总字段不完整"));
        }
        if let (Some(total), Some(passed)) =
            (self.num_total_test_suites, self.num_passed_test_suites)
        {
            if u64::from(total)
                != u64::from(passed)
                    + u64::from(self.num_failed_test_suites)
                    + u64::from(self.num_pending_test_suites)
                || (total as usize) < self.test_results.len()
            {
                return Err(invalid("测试套件汇总不一致"));
            }
        }
        if self.num_total_tests as usize != all.len()
            || counts
                != [
                    self.num_passed_tests,
                    self.num_failed_tests,
                    self.num_pending_tests,
                    self.num_todo_tests,
                ]
            || (self.success == Some(true)
                && (counts[1] > 0
                    || self.num_failed_test_suites > 0
                    || self
                        .test_results
                        .iter()
                        .any(|s| s.status.as_deref() == Some("failed"))))
        {
            return Err(invalid("测试报告总计或结果与逐项断言不一致"));
        }
        let mut selected = Vec::new();
        for name in names {
            if name.len() > 512 {
                return Err(invalid("制品断言名称超过 512 字节"));
            }
            let status = all
                .remove(name.as_str())
                .ok_or_else(|| invalid("清单点名的制品断言缺失或重复"))?;
            selected.push(Assertion {
                name: name.clone(),
                status: status.into(),
            });
        }
        Ok((selected, incomplete || counts[1] > 0))
    }
}

pub(super) fn report(
    build_dir: &Path,
    source_name: &str,
    build_id: &str,
    commit: &str,
    artifact: &Artifact,
) -> AppResult<Report> {
    let dir = Directory::open(build_dir)?
        .child("test-reports")?
        .child(source_name)?;
    let (manifest, manifest_sha256, _manifest_file) = dir
        .json::<Manifest>("manifest.json")
        .map_err(|_| invalid("测试清单缺失、格式无效、路径不可验证或超过 2 MiB"))?;
    if manifest.format != "taskdock-artifact-test/v1"
        || manifest.build_id != build_id
        || manifest.commit != commit
        || manifest.command.trim().is_empty()
        || manifest.command.len() > 4000
        || manifest.report_file.eq_ignore_ascii_case("manifest.json")
        || chrono::DateTime::parse_from_rfc3339(&manifest.observed_at).is_err()
        || !matches!(
            manifest.channel.as_str(),
            "automated" | "browser" | "native" | "device" | "external"
        )
    {
        return Err(invalid("报告来源、提交、执行通道或命令元数据不符合协议"));
    }
    if manifest.artifact.name != artifact.name
        || manifest.artifact.bytes != artifact.bytes
        || !manifest
            .artifact
            .sha256
            .eq_ignore_ascii_case(&artifact.sha256)
    {
        return Err(invalid(
            "清单声明的制品名称、大小或 SHA-256 与所选副本不一致",
        ));
    }
    let (raw, report_sha256, _report_file) = dir
        .json::<Vitest>(&manifest.report_file)
        .map_err(|_| invalid("Vitest 报告缺失、格式无效、路径不可验证或超过 2 MiB"))?;
    let (assertions, incomplete) = raw.selected(&manifest.artifact_assertions)?;
    let count = |status: &str| {
        assertions
            .iter()
            .filter(|item| item.status == status)
            .count() as u32
    };
    let (passed, failed, skipped) = (count("passed"), count("failed"), count("skipped"));
    if passed + failed == 0 {
        return Err(invalid("制品断言全部跳过，没有实际执行的制品测试"));
    }
    let verdict = if failed > 0 {
        "fail"
    } else if skipped > 0 || manifest.exit_code != 0 || incomplete {
        "incomplete"
    } else {
        "pass"
    };
    Ok(Report {
        source_name: source_name.into(),
        report_file: manifest.report_file,
        command: manifest.command,
        exit_code: manifest.exit_code,
        channel: manifest.channel,
        observed_at: manifest.observed_at,
        manifest_sha256,
        report_sha256,
        passed,
        failed,
        skipped,
        total: raw.num_total_tests,
        verdict: verdict.into(),
        assertions,
    })
}
