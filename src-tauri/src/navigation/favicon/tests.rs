use std::time::Instant;

use super::cache::*;
use super::discover::*;
use super::fetch::discover_icon;
use super::image::*;
use super::*;

use crate::db::Db;
use crate::error::AppError;
use crate::shelf::url_download;

fn base() -> reqwest::Url {
    reqwest::Url::parse("https://example.com/docs/page").unwrap()
}

#[test]
fn origin_normalizes_port_and_case() {
    let url = reqwest::Url::parse("HTTPS://Example.COM/a/b?x=1").unwrap();
    assert_eq!(origin_of(&url), "https://example.com:443");
    let other = reqwest::Url::parse("https://example.com:8443/x").unwrap();
    assert_eq!(origin_of(&other), "https://example.com:8443");
}

#[test]
fn extracts_icon_and_shortcut_icon() {
    let html = r#"
      <html><head>
        <link rel="shortcut icon" href="/static/fav.ico">
        <link rel="icon" type="image/png" href="icon.png">
        <link rel="apple-touch-icon" href="//cdn.example.com/touch.png">
      </head></html>
    "#;
    let urls = extract_icon_candidates(html, &base());
    assert_eq!(urls[0].as_str(), "https://example.com/static/fav.ico");
    assert_eq!(urls[1].as_str(), "https://example.com/docs/icon.png");
    assert_eq!(urls[2].as_str(), "https://cdn.example.com/touch.png");
}

#[test]
fn skips_mask_icon_and_unsafe_schemes() {
    let html = r#"
      <link rel="mask-icon" href="/mask.svg">
      <link rel="icon" href="javascript:alert(1)">
      <link rel="icon" href="data:image/png;base64,AAA">
    "#;
    assert!(extract_icon_candidates(html, &base()).is_empty());
}

#[test]
fn handles_unquoted_and_uppercase_attributes() {
    let html = r#"<LINK REL=icon HREF=/favicon.png>"#;
    let urls = extract_icon_candidates(html, &base());
    assert_eq!(urls[0].as_str(), "https://example.com/favicon.png");
}

#[test]
fn root_fallback_keeps_slot_after_many_declarations() {
    let mut html = String::from("<html><head>");
    for index in 0..8 {
        html.push_str(&format!("<link rel=\"icon\" href=\"/icons/{index}.png\">"));
    }
    html.push_str("</head></html>");
    let candidates = extract_icon_candidates(&html, &base());
    assert_eq!(candidates.len(), 8, "提取阶段不应提前截断");

    let attempts = plan_icon_attempts(candidates, &base(), MAX_CANDIDATES);
    assert_eq!(attempts.len(), MAX_CANDIDATES);
    assert_eq!(
        attempts.last().unwrap().as_str(),
        "https://example.com/favicon.ico",
        "6 个声明全部失败时仍必须尝试根目录图标"
    );
    // 声明去重且不重复尝试根目录
    let mut seen = std::collections::HashSet::new();
    for url in &attempts {
        assert!(seen.insert(url.as_str()), "候选不得重复: {url}");
    }
}

#[test]
fn html_ico_success_does_not_request_manifest() {
    let icon = ico_with_entries(&[(16, &png(16, 16))]);
    for site in ["https://x.com/", "https://chatgpt.com/"] {
        let base = reqwest::Url::parse(site).unwrap();
        let html = r#"<link rel="icon" href="/declared.ico">
            <link rel="manifest" href="/slow.webmanifest">"#;
        let mut requested = Vec::new();
        let result = discover_icon(Some(html), &base, Instant::now(), |url, _, _, _| {
            requested.push(url.path().to_string());
            assert_eq!(url.path(), "/declared.ico", "成功后不应抓清单或根图标");
            Ok(fetched(url, &icon))
        })
        .unwrap();
        assert_eq!(result.1, "image/png");
        assert_eq!(result.2, base.join("/declared.ico").unwrap().as_str());
        assert_eq!(requested, ["/declared.ico"]);
    }
}

#[test]
fn manifest_is_lazy_and_deduplicates_html_icon_fragments() {
    let html = r#"<link rel="icon" href="/broken.png#html">
        <link rel="manifest" href="/app.webmanifest">"#;
    let manifest = br#"{"icons":[
        {"src":"/broken.png#manifest","sizes":"512x512"},
        {"src":"/working.png","sizes":"192x192"}
    ]}"#;
    let mut requested = Vec::new();
    let result = discover_icon(Some(html), &base(), Instant::now(), |url, _, _, _| {
        requested.push(url.path().to_string());
        let bytes = match url.path() {
            "/broken.png" => b"\x89PNG\r\n\x1a\n".to_vec(),
            "/app.webmanifest" => manifest.to_vec(),
            "/working.png" => png(1, 1),
            _ => panic!("不应请求 {url}"),
        };
        Ok(fetched(url, &bytes))
    })
    .unwrap();
    assert_eq!(result.2, "https://example.com/working.png");
    assert_eq!(
        requested,
        ["/broken.png", "/app.webmanifest", "/working.png"]
    );
}

#[test]
fn failed_manifest_keeps_root_fallback() {
    let html = r#"<link rel="icon" href="/broken.png">
        <link rel="manifest" href="/app.webmanifest">"#;
    let mut requested = Vec::new();
    let result = discover_icon(Some(html), &base(), Instant::now(), |url, _, _, _| {
        requested.push(url.path().to_string());
        match url.path() {
            "/broken.png" | "/app.webmanifest" => Err(AppError::Unavailable("失败".into())),
            "/favicon.ico" => Ok(fetched(url, &png(1, 1))),
            _ => panic!("不应请求 {url}"),
        }
    })
    .unwrap();
    assert_eq!(result.2, "https://example.com/favicon.ico");
    assert_eq!(
        requested,
        ["/broken.png", "/app.webmanifest", "/favicon.ico"]
    );
}

#[test]
fn phases_share_candidate_quota_and_keep_root_last() {
    let html = r#"<link rel="icon" href="/html-a.png">
        <link rel="icon" href="/html-b.png">
        <link rel="manifest" href="/app.webmanifest">"#;
    let manifest = br#"{"icons":[
        {"src":"/manifest-a.png","sizes":"512x512"},
        {"src":"/manifest-b.png","sizes":"256x256"},
        {"src":"/manifest-c.png","sizes":"192x192"},
        {"src":"/manifest-d.png","sizes":"48x48"}
    ]}"#;
    let mut requested = Vec::new();
    let result = discover_icon(Some(html), &base(), Instant::now(), |url, _, _, _| {
        requested.push(url.path().to_string());
        if url.path() == "/app.webmanifest" {
            return Ok(fetched(url, manifest));
        }
        Err(AppError::Unavailable("失败".into()))
    });
    assert!(result.is_err());
    assert_eq!(requested.len(), MAX_CANDIDATES + 1, "清单不占图标候选额度");
    assert_eq!(
        requested,
        [
            "/html-a.png",
            "/html-b.png",
            "/app.webmanifest",
            "/manifest-a.png",
            "/manifest-b.png",
            "/manifest-c.png",
            "/favicon.ico"
        ]
    );
}

#[test]
fn exhausted_html_quota_does_not_download_unused_manifest() {
    let mut html = String::from(r#"<link rel="manifest" href="/app.webmanifest">"#);
    for index in 0..8 {
        html.push_str(&format!(r#"<link rel="icon" href="/{index}.png">"#));
    }
    let mut requested = Vec::new();
    let result = discover_icon(Some(&html), &base(), Instant::now(), |url, _, _, _| {
        requested.push(url.path().to_string());
        Err(AppError::Unavailable("失败".into()))
    });
    assert!(result.is_err());
    assert_eq!(requested.len(), MAX_CANDIDATES);
    assert_eq!(requested.last().unwrap(), "/favicon.ico");
    assert!(!requested.iter().any(|path| path == "/app.webmanifest"));
}

#[test]
fn discovery_does_not_request_after_budget_expires() {
    let started = Instant::now() - std::time::Duration::from_secs(FAVICON_BUDGET_SECS);
    let error = discover_icon(
        Some(r#"<link rel="manifest" href="/app.webmanifest">"#),
        &base(),
        started,
        |_, _, _, _| panic!("预算耗尽后不应请求清单或根图标"),
    )
    .unwrap_err();
    assert!(error.to_string().contains("总耗时预算"));
}

fn fetched(url: &reqwest::Url, bytes: &[u8]) -> url_download::Fetched {
    url_download::Fetched {
        bytes: bytes.to_vec(),
        content_type: None,
        content_disposition: None,
        final_url: url.clone(),
    }
}

#[test]
fn manifest_icons_are_sorted_and_keep_svg_as_fallback() {
    let manifest = r#"{
      "icons": [
        {"src": "/icons/48.png", "sizes": "48x48", "type": "image/png"},
        {"src": "/icons/192.png", "sizes": "192x192", "type": "image/png"},
        {"src": "/icons/vector.svg", "sizes": "any", "type": "image/svg+xml"}
      ]
    }"#;
    let urls = parse_manifest_icons(manifest, &base());
    assert_eq!(urls.len(), 3);
    assert_eq!(urls[0].as_str(), "https://example.com/icons/192.png");
    assert_eq!(urls[1].as_str(), "https://example.com/icons/48.png");
    // 栅格候选之后才轮到 SVG：站点同时提供时优先清晰位图。
    assert_eq!(urls[2].as_str(), "https://example.com/icons/vector.svg");
}

#[test]
fn base_href_changes_relative_resolution() {
    let html = r#"<html><head><base href="https://cdn.example.com/app/">
      <link rel="icon" href="icon.png">
    </head></html>"#;
    let urls = extract_icon_candidates(html, &base());
    assert_eq!(urls[0].as_str(), "https://cdn.example.com/app/icon.png");
}

#[test]
fn decode_validation_rejects_corrupt_magic_and_accepts_real_png() {
    assert!(normalize_decodable_icon(&png(1, 1), "image/png").is_some());
    // 魔数正确但 IHDR 被截断：必须拒绝，不能只靠前缀判定。
    let corrupt = b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0D\x49\x48\x44\x52";
    assert!(normalize_decodable_icon(corrupt, "image/png").is_none());
    // 现有测试里的假图片 `AAAA` 不是合法 PNG。
    assert!(normalize_decodable_icon(b"AAAA", "image/png").is_none());
}

#[test]
fn ico_picks_largest_entry_and_extracts_png() {
    let small = png(16, 16);
    let large = png(32, 32);
    let ico = ico_with_entries(&[(16, &small), (32, &large)]);
    let (bytes, mime) = normalize_decodable_icon(&ico, "image/x-icon").expect("应选中最大 PNG");
    assert_eq!(mime, "image/png");
    assert_eq!(bytes, large);
}

#[test]
fn ico_skips_bad_entries_and_rejects_an_undecodable_container() {
    let small = png(16, 16);
    let broken_dib = [0u8; 8];
    let broken_png = b"\x89PNG\r\n\x1a\n";
    let ico = ico_with_entries(&[(16, &small), (32, &broken_dib), (48, broken_png)]);
    assert_eq!(
        normalize_decodable_icon(&ico, "image/x-icon"),
        Some((small, "image/png"))
    );
    let ico = ico_with_entries(&[(32, &broken_dib), (48, broken_png)]);
    assert!(normalize_decodable_icon(&ico, "image/x-icon").is_none());
}

#[test]
fn decode_rejects_truncated_bmp_and_oversize_png() {
    let mut bmp = [0u8; 26];
    bmp[..2].copy_from_slice(b"BM");
    bmp[18] = 1;
    bmp[22] = 1;
    assert!(normalize_decodable_icon(&bmp, "image/bmp").is_none());
    assert!(normalize_decodable_icon(&png(MAX_ICON_DIMENSION + 1, 1), "image/png").is_none());
}

fn png(width: u32, height: u32) -> Vec<u8> {
    use ::image::ImageEncoder;
    let mut bytes = Vec::new();
    ::image::codecs::png::PngEncoder::new(&mut bytes)
        .write_image(
            &vec![255; (width * height * 4) as usize],
            width,
            height,
            ::image::ExtendedColorType::Rgba8,
        )
        .unwrap();
    bytes
}

fn ico_with_entries(entries: &[(u8, &[u8])]) -> Vec<u8> {
    let mut ico = vec![0, 0, 1, 0];
    ico.extend_from_slice(&(entries.len() as u16).to_le_bytes());
    let mut offset = 6 + (16 * entries.len()) as u32;
    for (size, data) in entries {
        ico.extend_from_slice(&[*size, *size, 0, 0, 1, 0, 32, 0]);
        ico.extend_from_slice(&(data.len() as u32).to_le_bytes());
        ico.extend_from_slice(&offset.to_le_bytes());
        offset += data.len() as u32;
    }
    for (_, data) in entries {
        ico.extend_from_slice(data);
    }
    ico
}

#[test]
fn sniff_image_mime_rejects_markup_and_accepts_magic() {
    assert_eq!(
        sniff_image_mime(b"\x89PNG\r\n\x1a\nrest"),
        Some("image/png")
    );
    assert_eq!(
        sniff_image_mime(&[0xFF, 0xD8, 0xFF, 0x00]),
        Some("image/jpeg")
    );
    assert_eq!(sniff_image_mime(b"GIF89a...."), Some("image/gif"));
    assert_eq!(sniff_image_mime(&[0, 0, 1, 0, 1, 0]), Some("image/x-icon"));
    // 站点只提供 SVG 图标时也要能识别（后续走静态白名单校验）。
    assert_eq!(
        sniff_image_mime(b"<svg xmlns=\"http://www.w3.org/2000/svg\"><path/></svg>"),
        Some("image/svg+xml")
    );
    assert_eq!(
        sniff_image_mime(b"<?xml version=\"1.0\"?>\n<svg/>"),
        Some("image/svg+xml")
    );
    assert_eq!(sniff_image_mime(b"<html><body>"), None);
    assert_eq!(sniff_image_mime(b""), None);
}

#[test]
fn svg_is_only_accepted_after_static_whitelist() {
    let safe = br#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 62 56">
        <path d="M1 1L2 2" fill="black"/></svg>"#;
    assert_eq!(
        normalize_decodable_icon(safe, "image/svg+xml"),
        Some((safe.to_vec(), "image/svg+xml"))
    );

    // 脚本 / 外部引用 / 事件属性 / DOCTYPE 一律拒绝。
    let unsafe_cases: &[&[u8]] = &[
        br#"<svg><script>alert(1)</script></svg>"#,
        br#"<svg><foreignObject><body onload="alert(1)"/></foreignObject></svg>"#,
        br#"<svg><image href="https://evil.example/x.png"/></svg>"#,
        br#"<svg><path onload="alert(1)"/></svg>"#,
        br#"<svg><style>@import "https://evil.example/x.css";</style></svg>"#,
        br#"<svg><path style="fill:url(http://evil.example/x)"/></svg>"#,
        br#"<!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><svg>&xxe;</svg>"#,
        br#"<html><svg></svg></html>"#,
    ];
    for case in unsafe_cases {
        assert!(
            normalize_decodable_icon(case, "image/svg+xml").is_none(),
            "必须拒绝: {case:?}"
        );
    }
}

#[test]
fn svg_only_site_gets_candidates_and_does_not_beat_raster() {
    let svg_only = r#"<link rel="icon" type="image/svg+xml" href="/favicon.svg">"#;
    let urls = extract_icon_candidates(svg_only, &base());
    assert_eq!(urls[0].as_str(), "https://example.com/favicon.svg");

    let both = r#"<link rel="icon" type="image/svg+xml" href="/favicon.svg">
        <link rel="icon" type="image/png" href="/favicon.png">"#;
    let urls = extract_icon_candidates(both, &base());
    assert_eq!(urls[0].as_str(), "https://example.com/favicon.png");
    assert_eq!(urls[1].as_str(), "https://example.com/favicon.svg");
}

#[test]
fn cache_roundtrip_and_ttl() {
    let dir = std::env::temp_dir().join(format!("td-fav-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let origin = "https://example.com:443";
    let bytes = png(1, 1);
    let at = write_cache(
        &dir,
        origin,
        "image/png",
        "https://example.com/i.png",
        &bytes,
    )
    .expect("写缓存");
    let hit = read_cache(&dir, origin).expect("应命中缓存");
    assert_eq!(hit.fetched_at, at);
    assert!(hit.cached);
    assert!(hit.data_url.starts_with("data:image/png;base64,"));
    // 过期 = 未命中
    let (_, meta_path) = cache_paths(&dir, origin);
    let mut meta: CacheMeta =
        serde_json::from_str(&std::fs::read_to_string(&meta_path).unwrap()).unwrap();
    meta.fetched_at = "2000-01-01T00:00:00+00:00".into();
    std::fs::write(&meta_path, serde_json::to_string(&meta).unwrap()).unwrap();
    assert!(read_cache(&dir, origin).is_none());
    // 内容与 mime 不一致 = 未命中
    meta.fetched_at = crate::agents::now_iso();
    meta.mime = "image/jpeg".into();
    std::fs::write(&meta_path, serde_json::to_string(&meta).unwrap()).unwrap();
    assert!(read_cache(&dir, origin).is_none());
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn cleanup_respects_other_urls_on_same_origin() {
    let dir = std::env::temp_dir().join(format!("td-fav-clean-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let db = Db::open_in_memory().unwrap();
    let now = crate::agents::now_iso();
    // 两个同 origin 的网址
    db.with_conn(|conn| {
        for (id, url) in [
            ("a", "https://example.com/a"),
            ("b", "https://example.com/b"),
        ] {
            conn.execute(
                "INSERT INTO navigation_targets
                   (id, display_name, target_type, app_key, url, created_at, updated_at)
                 VALUES (?1, ?2, 'url', ?3, ?3, ?4, ?4)",
                rusqlite::params![id, id, url, now],
            )?;
        }
        Ok::<_, crate::error::AppError>(())
    })
    .unwrap();
    let bytes = png(1, 1);
    write_cache(&dir, "https://example.com:443", "image/png", "u", &bytes).unwrap();
    assert!(cache_exists(&dir, "https://example.com/a"));
    // 与删除命令的顺序一致：行已删除后，按剩余网址决定是否保留图标。
    db.with_conn(|conn| {
        assert_eq!(
            conn.execute("DELETE FROM navigation_targets WHERE id = 'a'", [])?,
            1
        );
        Ok::<_, crate::error::AppError>(())
    })
    .unwrap();
    cleanup_after_url_delete(&db, &dir, "https://example.com/a");
    assert!(cache_exists(&dir, "https://example.com/b"));
    // 删除最后一个后清理
    db.with_conn(|conn| {
        assert_eq!(
            conn.execute("DELETE FROM navigation_targets WHERE id = 'b'", [])?,
            1
        );
        Ok::<_, crate::error::AppError>(())
    })
    .unwrap();
    cleanup_after_url_delete(&db, &dir, "https://example.com/b");
    assert!(!cache_exists(&dir, "https://example.com/b"));
    let _ = std::fs::remove_dir_all(&dir);
}
