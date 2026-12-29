//! 领域写入载荷支持内联 JSON 或有界 UTF-8 文件，仍使用操作注册的大小限制。
use super::*;
use std::io::Read;

pub(super) fn parse_payload<T: serde::de::DeserializeOwned>(
    args: &mut Vec<String>,
    operation: &str,
) -> AppResult<T> {
    let limit = registry::find_operation(operation)
        .and_then(|op| op.max_payload_bytes)
        .unwrap_or(1024 * 1024);
    parse_payload_with_limit(args, limit)
}

pub(crate) fn parse_payload_with_limit<T: serde::de::DeserializeOwned>(
    args: &mut Vec<String>,
    limit: usize,
) -> AppResult<T> {
    let inline = take_flag(args, "--payload");
    let path = take_flag(args, "--payload-file");
    if !args.is_empty() {
        return Err(usage("写命令包含额外参数"));
    }
    let bytes = match (inline, path) {
        (Some(value), None) => {
            if value.len() > limit {
                return Err(AppError::Validation(format!("业务载荷超过 {limit} 字节")));
            }
            value.into_bytes()
        }
        (None, Some(path)) => read_payload_file(limit, &path)?,
        _ => {
            return Err(usage(
                "必须且只能提供 --payload JSON 或 --payload-file PATH",
            ))
        }
    };
    serde_json::from_slice(&bytes)
        .map_err(|_| AppError::Validation("载荷不符合该操作的 UTF-8 JSON 参数契约".into()))
}

pub(super) fn read_payload_file(limit: usize, path: &str) -> AppResult<Vec<u8>> {
    let file =
        std::fs::File::open(path).map_err(|_| AppError::Validation("无法打开载荷文件".into()))?;
    let metadata = file
        .metadata()
        .map_err(|_| AppError::Validation("无法读取载荷文件信息".into()))?;
    if !metadata.is_file() {
        return Err(AppError::Validation("载荷路径必须是普通文件".into()));
    }
    if metadata.len() > limit as u64 {
        return Err(AppError::Validation(format!("业务载荷超过 {limit} 字节")));
    }
    let mut bytes = Vec::new();
    file.take(limit as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| AppError::Validation("无法读取载荷文件".into()))?;
    if bytes.len() > limit {
        return Err(AppError::Validation(format!("业务载荷超过 {limit} 字节")));
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    const OP: &str = "novel.story_thread.links_set";

    #[test]
    fn payload_file_supports_utf8_beyond_windows_command_line_and_rejects_bad_inputs() {
        let dir =
            std::env::temp_dir().join(format!("taskdock-cli-payload-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("关联.json");
        let value = json!({"note":"备注".repeat(20000)});
        std::fs::write(&file, value.to_string()).unwrap();
        let file_args = || vec!["--payload-file".into(), file.to_str().unwrap().into()];
        assert_eq!(parse_payload::<Value>(&mut file_args(), OP).unwrap(), value);
        let mut both = file_args();
        both.extend(["--payload".into(), "{}".into()]);
        assert!(parse_payload::<Value>(&mut both, OP).is_err());
        std::fs::write(&file, [0xff, 0xfe]).unwrap();
        assert!(parse_payload::<Value>(&mut file_args(), OP).is_err());
        std::fs::write(&file, vec![b' '; 1024 * 1024 + 1]).unwrap();
        assert!(parse_payload::<Value>(&mut file_args(), OP).is_err());
        let mut directory = vec!["--payload-file".into(), dir.to_str().unwrap().into()];
        assert!(parse_payload::<Value>(&mut directory, OP).is_err());
        let mut missing = vec![
            "--payload-file".into(),
            dir.join("missing").to_str().unwrap().into(),
        ];
        assert!(parse_payload::<Value>(&mut missing, OP).is_err());
        missing.push("--unknown".into());
        let error = parse_payload::<Value>(&mut missing, OP).unwrap_err();
        assert!(error.user_message().contains("额外参数"));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
