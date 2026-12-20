//! 快速设置「电源与电池」子页的系统电源方案部分：
//! 通过 `powercfg /list` 枚举当前电源方案与活动方案，并在用户点击时切换电源方案。
//!
//! 电池电量/充电状态沿用 `metrics.battery`（不重复采集）；本模块只负责真实电源方案，
//! 解析器对中文/英文输出的 GUID、括号名称与 `*` 活动标记保持兼容。

use serde::Serialize;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct PowerPlan {
    pub id: String,
    pub name: String,
    pub active: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq, Default)]
pub struct PowerState {
    pub available: bool,
    pub active_id: Option<String>,
    pub plans: Vec<PowerPlan>,
    /// 不可用或读取失败时的中文原因（可用时为空）。
    pub message: Option<String>,
}

/// 纯函数：是否为 8-4-4-4-12 格式的 GUID 字符串。
pub fn is_guid(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 36
        && bytes.iter().enumerate().all(|(index, byte)| {
            if matches!(index, 8 | 13 | 18 | 23) {
                *byte == b'-'
            } else {
                byte.is_ascii_hexdigit()
            }
        })
}

fn find_guid(line: &str) -> Option<(usize, &str)> {
    let bytes = line.as_bytes();
    if bytes.len() < 36 {
        return None;
    }
    for start in 0..=(bytes.len() - 36) {
        let window = &bytes[start..start + 36];
        if !window.is_ascii() {
            continue;
        }
        let candidate = &line[start..start + 36];
        if is_guid(candidate) {
            return Some((start, candidate));
        }
    }
    None
}

/// 纯函数：解析 `powercfg /list` 输出为电源方案列表；去重并保留系统顺序。
pub fn parse_powercfg_list(output: &str) -> Vec<PowerPlan> {
    let mut plans: Vec<PowerPlan> = Vec::new();
    for line in output.lines() {
        let Some((start, guid)) = find_guid(line) else {
            continue;
        };
        let id = guid.to_ascii_lowercase();
        if plans.iter().any(|plan| plan.id == id) {
            continue;
        }
        let rest = line[start + 36..].trim();
        let active = rest.contains('*');
        let parenthesized = match (rest.find('('), rest.rfind(')')) {
            (Some(open), Some(close)) if close > open => rest[open + 1..close].trim(),
            _ => "",
        };
        let fallback = rest
            .trim_matches(|ch: char| ch == '*' || ch.is_whitespace())
            .trim();
        let name = if parenthesized.is_empty() {
            fallback
        } else {
            parenthesized
        };
        if name.is_empty() {
            continue;
        }
        plans.push(PowerPlan {
            id,
            name: name.to_string(),
            active,
        });
    }
    plans
}

/// 读取系统当前电源方案状态；失败时返回 `available=false` 与原因。
pub fn state() -> PowerState {
    #[cfg(windows)]
    {
        match imp::list() {
            Ok(plans) => {
                let active_id = plans
                    .iter()
                    .find(|plan| plan.active)
                    .map(|plan| plan.id.clone());
                let available = !plans.is_empty();
                PowerState {
                    available,
                    active_id,
                    plans,
                    message: (!available).then(|| "未读取到系统电源方案".to_string()),
                }
            }
            Err(message) => PowerState {
                available: false,
                message: Some(message),
                ..PowerState::default()
            },
        }
    }
    #[cfg(not(windows))]
    {
        PowerState {
            available: false,
            message: Some("电源方案仅支持 Windows".into()),
            ..PowerState::default()
        }
    }
}

/// 切换系统活动电源方案；`id` 必须来自当前枚举结果。
pub fn set_plan(id: &str) -> Result<PowerState, String> {
    let target = id.trim();
    if !is_guid(target) {
        return Err("无效的电源方案标识".into());
    }
    #[cfg(windows)]
    {
        imp::set_active(target)?;
        Ok(state())
    }
    #[cfg(not(windows))]
    {
        let _ = target;
        Err("电源方案仅支持 Windows".into())
    }
}

#[cfg(windows)]
mod imp {
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    use super::{parse_powercfg_list, PowerPlan};

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    fn run_powercfg(tail: &str) -> Result<String, String> {
        // `chcp 65001` 让内建 powercfg 的本地化方案名以 UTF-8 输出到管道，避免按 ANSI 解码乱码。
        let script = format!("chcp 65001>nul & powercfg {tail}");
        let output = Command::new("cmd")
            .args(["/D", "/C", script.as_str()])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map_err(|error| format!("无法运行系统电源管理命令：{error}"))?;
        if !output.status.success() {
            return Err("系统电源管理命令执行失败".into());
        }
        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
    }

    pub fn list() -> Result<Vec<PowerPlan>, String> {
        let output = run_powercfg("/list")?;
        let plans = parse_powercfg_list(&output);
        if plans.is_empty() {
            return Err("未读取到系统电源方案".into());
        }
        Ok(plans)
    }

    pub fn set_active(id: &str) -> Result<(), String> {
        let plans = list()?;
        let normalized = id.to_ascii_lowercase();
        if !plans.iter().any(|plan| plan.id == normalized) {
            return Err("该电源方案当前不可用，请刷新后重试".into());
        }
        run_powercfg(&format!("/setactive {normalized}"))?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_guid_shape() {
        assert!(is_guid("381b4222-f694-41f0-9685-ff5bb260df2e"));
        assert!(is_guid("6FECC5AE-F350-48A5-B669-B472CB895CCF"));
        assert!(!is_guid("381b4222-f694-41f0-9685-ff5bb260df2"));
        assert!(!is_guid("381b4222-f694-41f0-9685-ff5bb260df2g"));
        assert!(!is_guid("381b4222f694-41f0-9685-ff5bb260df2e-"));
        assert!(!is_guid(""));
    }

    #[test]
    fn parses_localized_and_english_powercfg_output() {
        let zh = "现有电源使用方案 (* Active)\r\n-----------------------------------\r\n电源方案 GUID: 381b4222-f694-41f0-9685-ff5bb260df2e  (平衡)\r\n电源方案 GUID: 6fecc5ae-f350-48a5-b669-b472cb895ccf  (Turbo) *\r\n";
        let plans = parse_powercfg_list(zh);
        assert_eq!(plans.len(), 2);
        assert_eq!(plans[0].id, "381b4222-f694-41f0-9685-ff5bb260df2e");
        assert_eq!(plans[0].name, "平衡");
        assert!(!plans[0].active);
        assert_eq!(plans[1].id, "6fecc5ae-f350-48a5-b669-b472cb895ccf");
        assert_eq!(plans[1].name, "Turbo");
        assert!(plans[1].active);

        let en = "Existing Power Schemes (* Active)\n-----------------------------------\nPower Scheme GUID: 8C5E7FDA-E8BF-4A96-9A85-A6E23A8C635C  (High performance)\n";
        let plans = parse_powercfg_list(en);
        assert_eq!(plans.len(), 1);
        assert_eq!(plans[0].id, "8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c");
        assert_eq!(plans[0].name, "High performance");
        assert!(!plans[0].active);
    }

    #[test]
    fn deduplicates_and_ignores_lines_without_guid() {
        let sample = "Power Scheme GUID: 381b4222-f694-41f0-9685-ff5bb260df2e  (Balanced) *\nPower Scheme GUID: 381b4222-f694-41f0-9685-ff5bb260df2e  (Duplicate)\nheader line\n";
        let plans = parse_powercfg_list(sample);
        assert_eq!(plans.len(), 1);
        assert_eq!(plans[0].name, "Balanced");
        assert!(plans[0].active);
    }
}