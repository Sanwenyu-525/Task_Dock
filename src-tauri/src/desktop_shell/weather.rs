//! 天气数据：Open-Meteo（当前 + 逐小时 + 空气质量 AQI）。
//!
//! v3 定位策略：优先 Windows 定位服务（`geolocation`）自动定位并反向解析城市名；
//! 用户设置了手动城市时按城市名地理编码；失败时不再无条件回退杭州坐标，
//! 如实返回「定位不可用」占位（离线可返回上次缓存）。

use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Serialize;

use crate::db::Db;

use super::identity::PermissionState;

const CACHE_TTL: Duration = Duration::from_secs(15 * 60);
const TIMEOUT: Duration = Duration::from_secs(4);

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct WeatherHour {
    /// 本地小时标签，如 `17:00`、`现在`。
    pub time: String,
    pub temperature: f64,
    pub code: u32,
    /// 映射后的图标键：clear / cloudSun / cloud / moon / rain / snow / fog / storm。
    pub key: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct WeatherNow {
    pub available: bool,
    pub city: String,
    pub temperature: Option<f64>,
    pub weather_code: u32,
    pub description: String,
    pub icon_key: String,
    pub hourly: Vec<WeatherHour>,
    /// 空气质量 US AQI（请求失败时 null，不影响天气主数据）。
    pub aqi: Option<u32>,
    pub aqi_level: Option<String>,
    /// 定位来源：`auto`（Windows 定位）| `manual`（手动城市）| `unavailable`。
    pub location_source: String,
    /// 定位权限/状态：`allowed` | `denied` | `unspecified` | `unavailable` | `manual`。
    pub location_status: String,
}

struct CacheEntry {
    at: Instant,
    manual_city: Option<String>,
    data: WeatherNow,
}

/// 天气设置（设置页/面板展示与手动城市回退）。
#[derive(Debug, Clone, Serialize)]
pub struct WeatherSettings {
    pub city: Option<String>,
    pub location_status: PermissionState,
    pub packaged: bool,
}

/// 纯函数：规范化手动城市名（去空白、限 40 字符；空串视为清空）。
pub fn normalize_city(input: Option<&str>) -> Option<String> {
    let trimmed = input.map(str::trim).filter(|value| !value.is_empty())?;
    Some(trimmed.chars().take(40).collect())
}

pub fn weather_city_from_db(db: &Db) -> Option<String> {
    db.get_setting("desktop_shell_weather_city")
        .ok()
        .flatten()
        .and_then(|value| value.as_str().map(str::to_string))
        .and_then(|value| normalize_city(Some(&value)))
}

pub fn weather_settings(db: &Db) -> WeatherSettings {
    let packaged = super::identity::is_packaged();
    WeatherSettings {
        city: weather_city_from_db(db),
        location_status: if packaged {
            super::geolocation::cached_status().unwrap_or(PermissionState::Unspecified)
        } else {
            PermissionState::Unavailable
        },
        packaged,
    }
}

static CACHE: Mutex<Option<CacheEntry>> = Mutex::new(None);

/// 纯函数：WMO 天气码 → (图标键, 中文描述)。
pub fn describe_code(code: u32) -> (&'static str, &'static str) {
    match code {
        0 => ("clear", "晴"),
        1 => ("cloudSun", "晴间多云"),
        2 => ("cloudSun", "多云"),
        3 => ("cloud", "阴"),
        45 | 48 => ("fog", "雾"),
        51 | 53 | 55 | 56 | 57 => ("rain", "毛毛雨"),
        61 | 63 | 65 | 66 | 67 => ("rain", "雨"),
        71 | 73 | 75 | 77 => ("snow", "雪"),
        80 | 81 | 82 => ("rain", "阵雨"),
        85 | 86 => ("snow", "阵雪"),
        95 | 96 | 99 => ("storm", "雷阵雨"),
        _ => ("cloud", "多云"),
    }
}

/// 纯函数：US AQI → 中文等级。
pub fn aqi_level(aqi: u32) -> &'static str {
    match aqi {
        0..=50 => "优",
        51..=100 => "良",
        101..=150 => "轻度污染",
        151..=200 => "中度污染",
        201..=300 => "重度污染",
        _ => "严重污染",
    }
}

/// 纯函数：小时标签 `2026-12-19T17:00` → `17:00`。
pub fn hour_label(iso_time: &str) -> String {
    iso_time
        .split('T')
        .nth(1)
        .map(|time| time.chars().take(5).collect::<String>())
        .filter(|time| time.len() == 5)
        .unwrap_or_else(|| iso_time.to_string())
}

pub fn unavailable(city: &str) -> WeatherNow {
    unavailable_with(city, "unavailable", "unavailable")
}

fn unavailable_with(city: &str, source: &str, status: &str) -> WeatherNow {
    WeatherNow {
        available: false,
        city: city.to_string(),
        temperature: None,
        weather_code: 0,
        description: "天气暂不可用".into(),
        icon_key: "cloud".into(),
        hourly: Vec::new(),
        aqi: None,
        aqi_level: None,
        location_source: source.into(),
        location_status: status.into(),
    }
}

struct ResolvedLocation {
    city: String,
    latitude: f64,
    longitude: f64,
    source: &'static str,
    status: &'static str,
}

fn url_encode(input: &str) -> String {
    let mut out = String::new();
    for byte in input.as_bytes() {
        let ch = *byte as char;
        if ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.' | '~') {
            out.push(ch);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

fn geocode_city(client: &reqwest::blocking::Client, city: &str) -> Option<(String, f64, f64)> {
    let url = format!(
        "https://geocoding-api.open-meteo.com/v1/search?name={}&count=1&language=zh&format=json",
        url_encode(city)
    );
    let response = client
        .get(url)
        .header("User-Agent", "TaskDock/0.1")
        .send()
        .and_then(|resp| resp.error_for_status())
        .and_then(|resp| resp.json::<serde_json::Value>())
        .ok()?;
    let first = response.get("results")?.as_array()?.first()?;
    let name = first
        .get("name")
        .and_then(|value| value.as_str())
        .unwrap_or(city)
        .to_string();
    let latitude = first.get("latitude")?.as_f64()?;
    let longitude = first.get("longitude")?.as_f64()?;
    Some((name, latitude, longitude))
}

fn reverse_geocode(client: &reqwest::blocking::Client, latitude: f64, longitude: f64) -> Option<String> {
    let url = format!(
        "https://api.bigdatacloud.net/data/reverse-geocode-client?latitude={latitude}&longitude={longitude}&localityLanguage=zh"
    );
    let response = client
        .get(url)
        .header("User-Agent", "TaskDock/0.1")
        .send()
        .and_then(|resp| resp.error_for_status())
        .and_then(|resp| resp.json::<serde_json::Value>())
        .ok()?;
    for key in ["city", "locality", "principalSubdivision"] {
        if let Some(value) = response.get(key).and_then(|value| value.as_str()) {
            let trimmed = value.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

fn resolve_location(
    client: &reqwest::blocking::Client,
    manual_city: Option<&str>,
) -> Result<ResolvedLocation, (String, String, String)> {
    if let Some(city) = manual_city.map(str::trim).filter(|value| !value.is_empty()) {
        return match geocode_city(client, city) {
            Some((name, latitude, longitude)) => Ok(ResolvedLocation {
                city: name,
                latitude,
                longitude,
                source: "manual",
                status: "manual",
            }),
            None => Err((city.to_string(), "manual".into(), "unavailable".into())),
        };
    }
    let status = super::geolocation::access_status();
    match super::geolocation::current_location() {
        Ok(fix) => {
            let city = reverse_geocode(client, fix.latitude, fix.longitude)
                .unwrap_or_else(|| "当前位置".into());
            Ok(ResolvedLocation {
                city,
                latitude: fix.latitude,
                longitude: fix.longitude,
                source: "auto",
                status: "allowed",
            })
        }
        Err(_) => Err((
            "定位不可用".into(),
            "auto".into(),
            status.as_str().to_string(),
        )),
    }
}

fn fetch_air_quality(client: &reqwest::blocking::Client, latitude: f64, longitude: f64) -> Option<u32> {
    let url = format!(
        "https://air-quality-api.open-meteo.com/v1/air-quality?latitude={latitude}&longitude={longitude}&current=us_aqi&timezone=auto"
    );
    let response = client
        .get(url)
        .header("User-Agent", "TaskDock/0.1")
        .send()
        .and_then(|resp| resp.error_for_status())
        .and_then(|resp| resp.json::<serde_json::Value>())
        .ok()?;
    let value = response
        .get("current")?
        .get("us_aqi")?
        .as_f64()?
        .round();
    if value.is_finite() && value >= 0.0 {
        Some(value as u32)
    } else {
        None
    }
}

fn fetch_remote(manual_city: Option<&str>) -> Result<WeatherNow, (String, String, String)> {
    let client = reqwest::blocking::Client::builder()
        .timeout(TIMEOUT)
        .build()
        .map_err(|_| ("定位不可用".to_string(), "unavailable".into(), "unavailable".into()))?;
    let location = resolve_location(&client, manual_city)?;
    let url = format!(
        "https://api.open-meteo.com/v1/forecast?latitude={}&longitude={}&current=temperature_2m,weather_code&hourly=temperature_2m,weather_code&timezone=auto&forecast_days=2",
        location.latitude, location.longitude
    );
    let response = client
        .get(url)
        .header("User-Agent", "TaskDock/0.1")
        .send()
        .and_then(|resp| resp.error_for_status())
        .and_then(|resp| resp.json::<serde_json::Value>())
        .ok()
        .ok_or_else(|| (location.city.clone(), location.source.into(), location.status.into()))?;
    let current = response
        .get("current")
        .ok_or_else(|| (location.city.clone(), location.source.into(), location.status.into()))?;
    let temperature = current.get("temperature_2m").and_then(|value| value.as_f64());
    let code = current
        .get("weather_code")
        .and_then(|value| value.as_u64())
        .unwrap_or(0) as u32;
    let current_time = current.get("time").and_then(|value| value.as_str()).unwrap_or("");
    let (icon_key, description) = describe_code(code);
    let hourly = build_hourly(&response, current_time);
    let aqi = fetch_air_quality(&client, location.latitude, location.longitude);
    Ok(WeatherNow {
        available: true,
        city: location.city,
        temperature,
        weather_code: code,
        description: description.into(),
        icon_key: icon_key.into(),
        hourly,
        aqi,
        aqi_level: aqi.map(aqi_level).map(str::to_string),
        location_source: location.source.into(),
        location_status: location.status.into(),
    })
}

fn build_hourly(response: &serde_json::Value, current_time: &str) -> Vec<WeatherHour> {
    let Some(hourly) = response.get("hourly") else {
        return Vec::new();
    };
    let Some(times) = hourly.get("time").and_then(|value| value.as_array()) else {
        return Vec::new();
    };
    let Some(temps) = hourly.get("temperature_2m").and_then(|value| value.as_array()) else {
        return Vec::new();
    };
    let codes = hourly.get("weather_code").and_then(|value| value.as_array());
    let current_hour = current_time
        .split('T')
        .nth(1)
        .map(|time| time.chars().take(2).collect::<String>())
        .unwrap_or_default();
    let start = times
        .iter()
        .position(|value| {
            let time = value.as_str().unwrap_or("");
            let hour = time.split('T').nth(1).map(|t| t.chars().take(2).collect::<String>());
            hour.as_deref() == Some(current_hour.as_str())
        })
        .unwrap_or(0);
    let mut hours = Vec::new();
    for offset in 0..4 {
        let idx = start + offset;
        if idx >= times.len() || idx >= temps.len() {
            break;
        }
        let Some(time_str) = times[idx].as_str() else {
            continue;
        };
        let Some(temp) = temps[idx].as_f64() else {
            continue;
        };
        let code = codes
            .and_then(|arr| arr.get(idx))
            .and_then(|value| value.as_u64())
            .unwrap_or(0) as u32;
        let (key, _) = describe_code(code);
        let label = if offset == 0 { "现在".to_string() } else { hour_label(time_str) };
        hours.push(WeatherHour {
            time: label,
            temperature: temp,
            code,
            key: key.into(),
        });
    }
    hours
}

/// 清空天气缓存（手动城市变更时调用）。
pub fn clear_cache() {
    if let Ok(mut guard) = CACHE.lock() {
        *guard = None;
    }
}

/// 读取天气（带 15 分钟缓存与刷新参数）；同步网络/定位请求，调用方放进 `spawn_blocking`。
pub fn get_weather(refresh: bool, manual_city: Option<String>) -> WeatherNow {
    let key = manual_city
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string);
    if !refresh {
        if let Ok(guard) = CACHE.lock() {
            if let Some(entry) = guard.as_ref() {
                if entry.at.elapsed() < CACHE_TTL && entry.manual_city == key {
                    return entry.data.clone();
                }
            }
        }
    }
    match fetch_remote(key.as_deref()) {
        Ok(fresh) => {
            if let Ok(mut guard) = CACHE.lock() {
                *guard = Some(CacheEntry {
                    at: Instant::now(),
                    manual_city: key,
                    data: fresh.clone(),
                });
            }
            fresh
        }
        Err((city, source, status)) => {
            if let Ok(guard) = CACHE.lock() {
                if let Some(entry) = guard.as_ref() {
                    // 仅当仍是同一城市来源时回退缓存，避免手动切换城市后显示旧城市天气。
                    if entry.manual_city == key {
                        return entry.data.clone();
                    }
                }
            }
            unavailable_with(&city, &source, &status)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn weather_codes_map_to_icon_and_description() {
        assert_eq!(describe_code(0), ("clear", "晴"));
        assert_eq!(describe_code(2), ("cloudSun", "多云"));
        assert_eq!(describe_code(63), ("rain", "雨"));
        assert_eq!(describe_code(95), ("storm", "雷阵雨"));
        assert_eq!(describe_code(999), ("cloud", "多云"));
    }

    #[test]
    fn aqi_maps_to_chinese_levels() {
        assert_eq!(aqi_level(25), "优");
        assert_eq!(aqi_level(80), "良");
        assert_eq!(aqi_level(120), "轻度污染");
        assert_eq!(aqi_level(180), "中度污染");
        assert_eq!(aqi_level(260), "重度污染");
        assert_eq!(aqi_level(350), "严重污染");
    }

    #[test]
    fn hour_label_extracts_hh_mm() {
        assert_eq!(hour_label("2026-12-19T17:00"), "17:00");
        assert_eq!(hour_label("17:00"), "17:00");
    }

    #[test]
    fn unavailable_weather_is_honest() {
        let w = unavailable("杭州");
        assert!(!w.available);
        assert_eq!(w.temperature, None);
        assert!(w.hourly.is_empty());
    }
}