//! GSMTC 专辑封面读取与单条缓存：从媒体属性缩略图流读取受限大小的图片，
//! 编码为 data URL；按来源/标题/艺术家/专辑缓存，避免 1 秒轮询重复取图。

use std::sync::{Mutex, OnceLock};

use base64::Engine as _;
use windows::core::Interface;
use windows::Media::Control::GlobalSystemMediaTransportControlsSessionMediaProperties;
use windows::Storage::Streams::{DataReader, IInputStream};

const MAX_ART_BYTES: u64 = 2 * 1024 * 1024;

pub(super) fn art_url_for_props(
    source: &str,
    title: &str,
    artist: &str,
    album: &str,
    props: &GlobalSystemMediaTransportControlsSessionMediaProperties,
) -> Option<String> {
    let key = format!("{source}|{title}|{artist}|{album}");
    cached_art_url(&key, || read_thumbnail_data_url(props))
}

fn read_thumbnail_data_url(
    props: &GlobalSystemMediaTransportControlsSessionMediaProperties,
) -> Option<String> {
    let thumbnail = props.Thumbnail().ok()?;
    let stream = thumbnail.OpenReadAsync().ok()?.join().ok()?;
    let size = stream.Size().ok()?;
    if size == 0 || size > MAX_ART_BYTES {
        return None;
    }
    let input: IInputStream = stream.cast().ok()?;
    let reader = DataReader::CreateDataReader(&input).ok()?;
    let loaded = reader.LoadAsync(size as u32).ok()?.join().ok()?;
    if loaded == 0 {
        let _ = reader.Close();
        return None;
    }
    let mut bytes = vec![0u8; loaded as usize];
    if reader.ReadBytes(&mut bytes).is_err() {
        let _ = reader.Close();
        return None;
    }
    let _ = reader.Close();
    let mime = super::image_mime_for_bytes(&bytes);
    let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Some(format!("data:{mime};base64,{encoded}"))
}

fn cached_art_url<F: FnOnce() -> Option<String>>(key: &str, load: F) -> Option<String> {
    static CACHE: OnceLock<Mutex<Option<(String, Option<String>)>>> = OnceLock::new();
    let cell = CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = cell.lock() {
        if let Some((cached_key, value)) = guard.as_ref() {
            if cached_key == key {
                return value.clone();
            }
        }
    }
    let loaded = load();
    if let Ok(mut guard) = cell.lock() {
        *guard = Some((key.to_string(), loaded.clone()));
    }
    loaded
}