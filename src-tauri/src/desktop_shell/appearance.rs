//! 桌面壳层外观设置：玻璃透明度 / 模糊强度 / 圆角 / Dock 波浪开关与放大强度。
//!
//! 持久化到既有 `application_settings`（不建表、不加迁移），键 `desktop_shell_appearance`，
//! 版本化 JSON `{ version: 1, ... }`；读取容错：缺失、字段损坏或类型不符回到默认值，
//! 不阻塞壳层可用性。写入时整表 clamp，越界取值收敛到允许区间。

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::geometry::DockPosition;
use crate::db::Db;
use crate::error::AppResult;

/// 应用设置键（版本化 JSON，不建表不加迁移）。
pub const APPEARANCE_SETTING: &str = "desktop_shell_appearance";

pub const CLARITY_MIN: u8 = 25;
pub const CLARITY_MAX: u8 = 100;
pub const BLUR_MIN: u8 = 10;
pub const BLUR_MAX: u8 = 64;
pub const RADIUS_MIN: u8 = 12;
pub const RADIUS_MAX: u8 = 30;
pub const WAVE_GAIN_MIN: u8 = 20;
pub const WAVE_GAIN_MAX: u8 = 70;

const VERSION: u8 = 1;

/// 桌面壳层外观参数（与前端 `shellAppearanceModel.ts` 对齐）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct ShellAppearance {
    #[serde(default)]
    pub version: u8,
    /// 玻璃透明度 25–100：越高越通透、越低越不透明（底色不透明度 = (100 - clarity) / 100 * 0.6）。
    pub clarity: u8,
    /// 背景模糊半径（px）10–64。
    pub blur: u8,
    /// 液态玻璃容器圆角（px）12–30。
    pub radius: u8,
    /// Dock 波浪放大开关；关闭后鼠标滑过不再触发任何缩放。
    pub wave_enabled: bool,
    /// 波浪最大放大比例（百分比）20–70。
    pub wave_gain: u8,
    /// Dock 胶囊水平位置（居中 / 靠左 / 靠右），默认居中。
    #[serde(default)]
    pub dock_position: DockPosition,
}

impl Default for ShellAppearance {
    fn default() -> Self {
        Self {
            version: VERSION,
            clarity: 82,
            blur: 38,
            radius: 20,
            wave_enabled: true,
            wave_gain: 46,
            dock_position: DockPosition::Center,
        }
    }
}

fn clamp_u8(value: u8, min: u8, max: u8) -> u8 {
    value.clamp(min, max)
}

/// 把外部输入收敛到合法区间；布尔原样保留。
pub fn normalize(input: ShellAppearance) -> ShellAppearance {
    ShellAppearance {
        version: VERSION,
        clarity: clamp_u8(input.clarity, CLARITY_MIN, CLARITY_MAX),
        blur: clamp_u8(input.blur, BLUR_MIN, BLUR_MAX),
        radius: clamp_u8(input.radius, RADIUS_MIN, RADIUS_MAX),
        wave_enabled: input.wave_enabled,
        wave_gain: clamp_u8(input.wave_gain, WAVE_GAIN_MIN, WAVE_GAIN_MAX),
        dock_position: input.dock_position,
    }
}

fn number_or(value: Option<&Value>, fallback: u8) -> u8 {
    match value.and_then(Value::as_u64) {
        Some(n) => n as u8,
        None => match value.and_then(Value::as_f64) {
            Some(n) if n.is_finite() => n.round() as u8,
            _ => fallback,
        },
    }
}

/// 从设置 JSON 解码；缺失 / 损坏 / 非对象一律回到默认值（逐项容错）。
pub fn from_value(value: Option<&Value>) -> ShellAppearance {
    let Some(object) = value.and_then(Value::as_object) else {
        return ShellAppearance::default();
    };
    let default = ShellAppearance::default();
    normalize(ShellAppearance {
        version: default.version,
        clarity: number_or(object.get("clarity"), default.clarity),
        blur: number_or(object.get("blur"), default.blur),
        radius: number_or(object.get("radius"), default.radius),
        wave_enabled: object
            .get("wave_enabled")
            .and_then(Value::as_bool)
            .unwrap_or(default.wave_enabled),
        wave_gain: number_or(object.get("wave_gain"), default.wave_gain),
        dock_position: match object.get("dock_position").and_then(Value::as_str) {
            Some("left") => DockPosition::Left,
            Some("right") => DockPosition::Right,
            Some("center") => DockPosition::Center,
            _ => default.dock_position,
        },
    })
}

impl ShellAppearance {
    /// 序列化为版本化 JSON。
    pub fn encode(&self) -> Value {
        json!({
            "version": self.version,
            "clarity": self.clarity,
            "blur": self.blur,
            "radius": self.radius,
            "wave_enabled": self.wave_enabled,
            "wave_gain": self.wave_gain,
            "dock_position": self.dock_position,
        })
    }
}

/// 读取持久化外观；损坏或缺失回默认。
pub fn load(db: &Db) -> ShellAppearance {
    let value = db.get_setting(APPEARANCE_SETTING).ok().flatten();
    from_value(value.as_ref())
}

/// 保存外观（先 clamp 再写库），返回落库后的合法参数。
pub fn save(db: &Db, input: ShellAppearance) -> AppResult<ShellAppearance> {
    let normalized = normalize(input);
    db.set_setting(APPEARANCE_SETTING, normalized.encode())?;
    Ok(normalized)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_match_prototype() {
        let default = ShellAppearance::default();
        assert_eq!(default.clarity, 82);
        assert_eq!(default.blur, 38);
        assert_eq!(default.radius, 20);
        assert_eq!(default.wave_gain, 46);
        assert!(default.wave_enabled);
    }

    #[test]
    fn normalize_clamps_each_field_to_bounds() {
        let raw = ShellAppearance {
            version: 0,
            clarity: 10,
            blur: 90,
            radius: 40,
            wave_enabled: false,
            wave_gain: 5,
            dock_position: DockPosition::Right,
        };
        let normalized = normalize(raw);
        assert_eq!(normalized.clarity, CLARITY_MIN);
        assert_eq!(normalized.blur, BLUR_MAX);
        assert_eq!(normalized.radius, RADIUS_MAX);
        assert_eq!(normalized.wave_gain, WAVE_GAIN_MIN);
        assert!(!normalized.wave_enabled);
        assert_eq!(normalized.dock_position, DockPosition::Right);
        assert_eq!(normalized.version, VERSION);
    }

    #[test]
    fn decode_ignores_corrupt_and_fills_missing_fields() {
        assert_eq!(from_value(None), ShellAppearance::default());
        assert_eq!(from_value(Some(&json!("bad"))), ShellAppearance::default());
        let partial = json!({ "clarity": 60, "wave_enabled": "yes" });
        let decoded = from_value(Some(&partial));
        assert_eq!(decoded.clarity, 60);
        assert_eq!(decoded.blur, ShellAppearance::default().blur);
        // 类型不符的布尔回到默认 true。
        assert!(decoded.wave_enabled);
        // 缺失或非法的 Dock 位置回默认居中。
        assert_eq!(decoded.dock_position, DockPosition::Center);
        let bad_dock = json!({ "dock_position": "top" });
        assert_eq!(from_value(Some(&bad_dock)).dock_position, DockPosition::Center);
        let mixed = json!({
            "clarity": "high", "blur": 5, "radius": 99, "wave_gain": 80
        });
        let decoded = from_value(Some(&mixed));
        assert_eq!(decoded.clarity, ShellAppearance::default().clarity);
        assert_eq!(decoded.blur, BLUR_MIN);
        assert_eq!(decoded.radius, RADIUS_MAX);
        assert_eq!(decoded.wave_gain, WAVE_GAIN_MAX);
    }

    #[test]
    fn encode_decode_round_trips() {
        let appearance = normalize(ShellAppearance {
            version: 0,
            clarity: 70,
            blur: 24,
            radius: 16,
            wave_enabled: false,
            wave_gain: 55,
            dock_position: DockPosition::Left,
        });
        let encoded = appearance.encode();
        assert_eq!(encoded["version"], VERSION);
        assert_eq!(encoded["dock_position"], "left");
        assert_eq!(from_value(Some(&encoded)), appearance);
    }
}
