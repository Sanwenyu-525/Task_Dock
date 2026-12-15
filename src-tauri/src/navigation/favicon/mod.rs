//! 网站真实 Favicon：抓取编排、格式校验与本地缓存。
//!
//! 模块边界：
//! - [`fetch`]：并发额度、候选尝试与总耗时预算（唯一对外抓取入口）；
//! - [`discover`]：解析 HTML / Manifest 的图标声明，不发起网络请求；
//! - [`image`]：魔数识别、真实解码、ICO 规范化与 SVG 静态白名单；
//! - [`cache`]：按 origin 落盘的读写、过期判断与删除清理。
//!
//! 安全与网络约束：
//! - 网络请求只走 `shelf::url_download`（SSRF 防护、DNS 钉扎、逐跳重定向、超时与字节上限）；
//! - 只信任网站自身声明（`link rel="icon"` / `shortcut icon` / `apple-touch-icon`），
//!   声明候选失败才回退 `/favicon.ico`；不依赖第三方公共图标服务；
//! - 图标接受 PNG/JPEG/GIF/WebP/ICO/BMP，以及**静态白名单校验后的 SVG**：
//!   SVG 必须根元素是 `<svg>`，且不含脚本、事件属性、DOCTYPE/ENTITY、
//!   `javascript:` 与任何外部 `href`/`url(http…)`；只用于 `<img src="data:image/svg+xml…">`
//!   的静态图片上下文，不进入 DOM 文本、不触发脚本或外部请求。
//!   其它 HTML/未知内容一律拒绝（不渲染不可信文本）；
//! - 缓存按 origin 共享，7 天有效期，手动刷新可强制绕过；删除网址后按引用清理。

use serde::Serialize;

mod cache;
mod discover;
mod fetch;
mod image;

pub use cache::{cache_exists, cleanup_after_url_delete};
pub use fetch::fetch;

/// 缓存有效期：7 天（读取时判断，过期重新抓取）。
const CACHE_TTL_SECS: i64 = 7 * 24 * 60 * 60;
/// 图标字节上限 256 KiB。
const MAX_ICON_BYTES: u64 = 256 * 1024;
/// HTML 只读取头部前缀，避免把整页文档读进内存（大页面不再整包拒绝）。
const MAX_HTML_BYTES: u64 = 128 * 1024;
/// Web App Manifest 上限（只取图标声明，不下载图标本身）。
const MAX_MANIFEST_BYTES: u64 = 256 * 1024;
/// 后端同时进行的图标网络请求上限（跨窗口共享）。
const MAX_CONCURRENT: usize = 4;
/// 单次完整图标发现任务最多尝试的声明候选数（根目录回退另有独立名额）。
const MAX_CANDIDATES: usize = 6;
/// 单次图标发现的总耗时预算（候选请求各自的 20s 超时不能叠加成无限等待）。
const FAVICON_BUDGET_SECS: u64 = 25;
/// 解码校验的最大像素边长（防止解压炸弹）。
const MAX_ICON_DIMENSION: u32 = 4096;

/// 前端展示所需的最小结果：只回传 data URL 与来源信息，不回传抓取细节。
#[derive(Debug, Clone, Serialize)]
pub struct WebsiteFavicon {
    pub data_url: String,
    pub mime: String,
    /// 实际命中的图标地址（本地诊断用，不写日志）；失败时为空。
    pub source_url: String,
    pub fetched_at: String,
    /// true = 命中本地缓存，本轮未发起网络请求。
    pub cached: bool,
}

/// 规范化 origin：scheme + 小写 host + 端口（默认端口显式补齐），
/// 同一站点的不同路径共享图标缓存。
pub fn origin_of(url: &reqwest::Url) -> String {
    let host = url.host_str().unwrap_or("").to_ascii_lowercase();
    let port = url.port_or_known_default().unwrap_or(0);
    format!("{}://{}:{}", url.scheme(), host, port)
}

#[cfg(test)]
mod tests;
