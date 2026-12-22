use std::path::{Path, PathBuf};

use base64::Engine;
use tauri::{AppHandle, Manager};
use uuid::Uuid;

use crate::commands::source_commands::find_source;
use crate::commands::OpError;
use crate::services::fs::{atomic_write, clean_location, resolve_in_source, validate_file_name};

fn shrink(
    bytes: Vec<u8>,
    ext: String,
    max_edge: Option<u32>,
) -> Result<(Vec<u8>, String), OpError> {
    use image::ImageDecoder;
    let Some(max) = max_edge else {
        return Ok((bytes, ext));
    };
    fn bad<E>(_: E) -> OpError {
        OpError::new("invalid_data")
    }
    let mut decoder = image::ImageReader::new(std::io::Cursor::new(&bytes))
        .with_guessed_format()
        .map_err(bad)?
        .into_decoder()
        .map_err(bad)?;
    let orientation = decoder
        .orientation()
        .unwrap_or(image::metadata::Orientation::NoTransforms);
    let mut img = image::DynamicImage::from_decoder(decoder).map_err(bad)?;
    if img.width().max(img.height()) <= max
        && orientation == image::metadata::Orientation::NoTransforms
    {
        return Ok((bytes, ext));
    }
    img.apply_orientation(orientation);
    if img.width().max(img.height()) > max {
        img = img.resize(max, max, image::imageops::FilterType::CatmullRom);
    }
    let mut out = std::io::Cursor::new(Vec::new());
    if img.color().has_alpha() {
        img.write_to(&mut out, image::ImageFormat::Png)
            .map_err(bad)?;
        Ok((out.into_inner(), "png".to_string()))
    } else {
        let enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 92);
        img.to_rgb8().write_with_encoder(enc).map_err(bad)?;
        Ok((out.into_inner(), "jpg".to_string()))
    }
}

fn decode_base64(data: &str) -> Result<Vec<u8>, OpError> {
    base64::engine::general_purpose::STANDARD
        .decode(data.as_bytes())
        .map_err(|_| OpError::new("invalid_data"))
}

fn clean_ext(ext: &str) -> Result<String, OpError> {
    let ext = ext.trim_start_matches('.').to_ascii_lowercase();
    if !ext.is_empty() && !ext.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err(OpError::new("invalid_name"));
    }
    Ok(ext)
}

fn global_import(app: &AppHandle, bytes: &[u8], ext: &str) -> Result<String, OpError> {
    let hash = blake3::hash(bytes).to_hex().to_string();
    let ext = clean_ext(ext)?;
    let name = if ext.is_empty() {
        hash
    } else {
        format!("{hash}.{ext}")
    };
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|_| OpError::new("other"))?
        .join("assets");
    std::fs::create_dir_all(&dir).map_err(OpError::from)?;
    let dest = dir.join(&name);
    if !dest.exists() {
        atomic_write(&dest, bytes).map_err(OpError::from)?;
    }
    Ok(name)
}

fn unique_dest(dir: &Path, stem: &str, ext: &str) -> PathBuf {
    let mut n = 0u32;
    loop {
        let suffix = if n == 0 {
            String::new()
        } else {
            format!(" {n}")
        };
        let name = if ext.is_empty() {
            format!("{stem}{suffix}")
        } else {
            format!("{stem}{suffix}.{ext}")
        };
        let dest = dir.join(name);
        if !dest.exists() {
            return dest;
        }
        n += 1;
    }
}

fn source_import(
    app: &AppHandle,
    source_id: Uuid,
    bytes: &[u8],
    stem: &str,
    ext: &str,
) -> Result<String, OpError> {
    let source = find_source(app, source_id).map_err(|_| OpError::new("source_missing"))?;
    if !source.path.is_dir() {
        return Err(OpError::new("source_missing"));
    }
    let loc = clean_location(&source.asset_location).map_err(OpError::from)?;
    let dir = if loc.is_empty() {
        source.path.clone()
    } else {
        resolve_in_source(&source.path, &loc).map_err(OpError::from)?
    };
    std::fs::create_dir_all(&dir).map_err(OpError::from)?;
    validate_file_name(stem).map_err(OpError::from)?;
    let ext = clean_ext(ext)?;
    let dest = unique_dest(&dir, stem, &ext);
    atomic_write(&dest, bytes).map_err(OpError::from)?;
    Ok(dest
        .strip_prefix(&source.path)
        .unwrap_or(&dest)
        .to_string_lossy()
        .replace('\\', "/"))
}

#[tauri::command]
pub async fn import_global_asset(
    app: AppHandle,
    src_path: String,
    max_edge: Option<u32>,
) -> Result<String, OpError> {
    let src = Path::new(&src_path);
    let bytes = std::fs::read(src).map_err(OpError::from)?;
    let ext = src.extension().and_then(|e| e.to_str()).unwrap_or("");
    let (bytes, ext) = shrink(bytes, ext.to_string(), max_edge)?;
    global_import(&app, &bytes, &ext)
}

#[tauri::command]
pub async fn import_global_asset_bytes(
    app: AppHandle,
    data: String,
    ext: String,
    max_edge: Option<u32>,
) -> Result<String, OpError> {
    let (bytes, ext) = shrink(decode_base64(&data)?, ext, max_edge)?;
    global_import(&app, &bytes, &ext)
}

#[tauri::command]
pub async fn import_source_asset(
    app: AppHandle,
    source_id: Uuid,
    src_path: String,
    stem: Option<String>,
    max_edge: Option<u32>,
) -> Result<String, OpError> {
    let src = Path::new(&src_path);
    let bytes = std::fs::read(src).map_err(OpError::from)?;
    let stem = stem.unwrap_or_else(|| {
        src.file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("file")
            .to_string()
    });
    let ext = src.extension().and_then(|e| e.to_str()).unwrap_or("");
    let (bytes, ext) = shrink(bytes, ext.to_string(), max_edge)?;
    source_import(&app, source_id, &bytes, &stem, &ext)
}

#[tauri::command]
pub async fn import_source_asset_bytes(
    app: AppHandle,
    source_id: Uuid,
    data: String,
    ext: String,
    stem: Option<String>,
    max_edge: Option<u32>,
) -> Result<String, OpError> {
    let stem = stem.unwrap_or_else(|| {
        format!(
            "Pasted image {}",
            chrono::Local::now().format("%Y%m%d%H%M%S")
        )
    });
    let (bytes, ext) = shrink(decode_base64(&data)?, ext, max_edge)?;
    source_import(&app, source_id, &bytes, &stem, &ext)
}

/// Releases an asset an import wrote but nothing ended up referencing — the paste whose
/// markdown never landed. Idempotent on a path already gone, so a retry is harmless.
#[tauri::command]
pub async fn delete_source_asset(
    app: AppHandle,
    source_id: Uuid,
    rel_path: String,
) -> Result<(), OpError> {
    let source = find_source(&app, source_id).map_err(|_| OpError::new("source_missing"))?;
    // Rejects an absolute path and any `..` before the join; the canonicalized check below is
    // what covers a symlink out of the source, which no component inspection can see.
    let dest = resolve_in_source(&source.path, &rel_path).map_err(OpError::from)?;
    if !dest.exists() {
        return Ok(());
    }
    let root = std::fs::canonicalize(&source.path).map_err(OpError::from)?;
    let target = std::fs::canonicalize(&dest).map_err(OpError::from)?;
    if !target.starts_with(&root) || !target.is_file() {
        return Err(OpError::new("not_found"));
    }
    std::fs::remove_file(&target).map_err(OpError::from)
}

/* ------------------------------- CLoud sync ------------------------------- */

#[derive(serde::Serialize)]
pub struct AssetStat {
    hash: String,
    size: u64,
}

fn source_file(app: &AppHandle, source_id: Uuid, rel_path: &str) -> Result<PathBuf, OpError> {
    let source = find_source(app, source_id).map_err(|_| OpError::new("source_missing"))?;
    resolve_in_source(&source.path, rel_path).map_err(OpError::from)
}

fn network<E>(_: E) -> OpError {
    OpError::new("network")
}

fn http() -> reqwest::Client {
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
    reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(20))
        .read_timeout(std::time::Duration::from_secs(60))
        .build()
        .unwrap_or_default()
}

#[tauri::command]
pub async fn asset_stat(
    app: AppHandle,
    source_id: Uuid,
    rel_path: String,
) -> Result<Option<AssetStat>, OpError> {
    let path = source_file(&app, source_id, &rel_path)?;
    if !path.is_file() {
        return Ok(None);
    }
    let bytes = std::fs::read(&path).map_err(OpError::from)?;
    Ok(Some(AssetStat {
        hash: blake3::hash(&bytes).to_hex().to_string(),
        size: bytes.len() as u64,
    }))
}

#[tauri::command(async)]
pub fn asset_times(
    app: AppHandle,
    source_id: Uuid,
    rel_paths: Vec<String>,
) -> Result<std::collections::HashMap<String, (i64, u64)>, OpError> {
    let source = find_source(&app, source_id).map_err(|_| OpError::new("source_missing"))?;
    Ok(rel_paths
        .into_iter()
        .filter_map(|rel_path| {
            let path = resolve_in_source(&source.path, &rel_path).ok()?;
            let size = std::fs::metadata(&path).ok().filter(|m| m.is_file())?.len();
            Some((rel_path, (crate::services::fs::mtime_ms(&path)?, size)))
        })
        .collect())
}

#[tauri::command]
pub async fn asset_upload(
    app: AppHandle,
    source_id: Uuid,
    rel_path: String,
    url: String,
) -> Result<(), OpError> {
    put(&source_file(&app, source_id, &rel_path)?, url).await
}

async fn put(path: &Path, url: String) -> Result<(), OpError> {
    let bytes = std::fs::read(path).map_err(OpError::from)?;
    let res = http().put(url).body(bytes).send().await.map_err(network)?;
    if !res.status().is_success() {
        return Err(OpError::new("network"));
    }
    Ok(())
}

fn content_kind(bytes: &[u8]) -> &'static str {
    let head = &bytes[..bytes.len().min(1024)];
    if head.windows(5).any(|w| w == b"%PDF-") {
        return "pdf";
    }
    match infer::get(bytes).map(|t| t.matcher_type()) {
        Some(infer::MatcherType::Image) => return "image",
        Some(infer::MatcherType::Audio | infer::MatcherType::Video) => return "media",
        _ => {}
    }
    let text = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes);
    if text.trim_ascii_start().starts_with(b"<") && text.windows(4).any(|w| w == b"<svg") {
        return "svg";
    }
    "other"
}

async fn fetch(path: &Path, url: String, hash: &str, kind: Option<&str>) -> Result<(), OpError> {
    let res = http().get(url).send().await.map_err(network)?;
    if !res.status().is_success() {
        return Err(OpError::new("network"));
    }
    let bytes = res.bytes().await.map_err(network)?;
    if blake3::hash(&bytes).to_hex().as_str() != hash {
        return Err(OpError::new("invalid_data"));
    }
    if kind.is_some_and(|k| k != content_kind(&bytes)) {
        return Err(OpError::new("wrong_kind"));
    }
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(OpError::from)?;
    }
    atomic_write(path, &bytes).map_err(OpError::from)
}

fn global_file(app: &AppHandle, name: &str) -> Result<(PathBuf, String), OpError> {
    let (hash, ext) = name.split_once('.').unwrap_or((name, ""));
    let hex = hash.len() == 64 && hash.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
    if !hex || clean_ext(ext)? != ext {
        return Err(OpError::new("invalid_name"));
    }
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|_| OpError::new("other"))?;
    Ok((dir.join("assets").join(name), hash.to_string()))
}

#[tauri::command]
pub async fn global_asset_size(app: AppHandle, name: String) -> Result<Option<u64>, OpError> {
    let (path, _) = global_file(&app, &name)?;
    Ok(std::fs::metadata(path).ok().map(|m| m.len()))
}

#[tauri::command]
pub async fn global_asset_upload(app: AppHandle, name: String, url: String) -> Result<(), OpError> {
    put(&global_file(&app, &name)?.0, url).await
}

#[tauri::command]
pub async fn global_asset_download(
    app: AppHandle,
    name: String,
    url: String,
) -> Result<(), OpError> {
    let (path, hash) = global_file(&app, &name)?;
    if path.exists() {
        return Ok(());
    }
    fetch(&path, url, &hash, None).await
}

#[tauri::command]
pub async fn asset_download(
    app: AppHandle,
    source_id: Uuid,
    rel_path: String,
    url: String,
    hash: String,
    replaces: Option<String>,
    kind: Option<String>,
) -> Result<bool, OpError> {
    let path = source_file(&app, source_id, &rel_path)?;
    if !may_write(&path, replaces.as_deref()) {
        return Ok(false);
    }
    fetch(&path, url, &hash, kind.as_deref()).await?;
    Ok(true)
}

fn may_write(path: &Path, replaces: Option<&str>) -> bool {
    match std::fs::read(path) {
        Ok(bytes) => replaces == Some(blake3::hash(&bytes).to_hex().as_str()),
        Err(e) => e.kind() == std::io::ErrorKind::NotFound,
    }
}

#[tauri::command]
pub async fn asset_move(
    app: AppHandle,
    source_id: Uuid,
    from: String,
    to: String,
) -> Result<bool, OpError> {
    let source = find_source(&app, source_id).map_err(|_| OpError::new("source_missing"))?;
    let old = resolve_in_source(&source.path, &from).map_err(OpError::from)?;
    let new = resolve_in_source(&source.path, &to).map_err(OpError::from)?;
    if !old.is_file() || new.exists() {
        return Ok(false);
    }
    if let Some(dir) = new.parent() {
        std::fs::create_dir_all(dir).map_err(OpError::from)?;
    }
    std::fs::rename(&old, &new).map_err(OpError::from)?;
    let mut dir = old;
    while dir.pop() && dir != source.path && std::fs::remove_dir(&dir).is_ok() {}
    Ok(true)
}

#[tauri::command]
pub async fn asset_set_aside(
    app: AppHandle,
    source_id: Uuid,
    rel_path: String,
) -> Result<String, OpError> {
    let source = find_source(&app, source_id).map_err(|_| OpError::new("source_missing"))?;
    let path = resolve_in_source(&source.path, &rel_path).map_err(OpError::from)?;
    let dir = path.parent().ok_or_else(|| OpError::new("not_found"))?;
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("file");
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
    let dest = unique_dest(dir, stem, ext);
    std::fs::rename(&path, &dest).map_err(OpError::from)?;
    Ok(dest
        .strip_prefix(&source.path)
        .unwrap_or(&dest)
        .to_string_lossy()
        .replace('\\', "/"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn png(w: u32, h: u32) -> Vec<u8> {
        let mut out = std::io::Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(w, h)
            .write_to(&mut out, image::ImageFormat::Png)
            .unwrap();
        out.into_inner()
    }

    #[test]
    fn shrink_caps_large_images_and_leaves_small_ones() {
        let (big, ext) = shrink(png(600, 300), "png".into(), Some(200)).unwrap();
        let img = image::load_from_memory(&big).unwrap();
        assert_eq!((img.width(), img.height(), ext.as_str()), (200, 100, "jpg"));
        let small = png(100, 50);
        let (same, ext) = shrink(small.clone(), "png".into(), Some(200)).unwrap();
        assert_eq!((same, ext.as_str()), (small, "png"));
    }

    #[test]
    fn download_only_replaces_the_expected_file() {
        let dir = std::env::temp_dir().join(format!("limestone-may-write-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("a.png");
        assert!(may_write(&path, None));
        assert!(may_write(&path, Some("anything")));
        std::fs::write(&path, b"old").unwrap();
        let old = blake3::hash(b"old").to_hex().to_string();
        assert!(!may_write(&path, None));
        assert!(may_write(&path, Some(&old)));
        std::fs::write(&path, b"changed since").unwrap();
        assert!(!may_write(&path, Some(&old)));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn content_kind_reads_the_bytes() {
        let kinds: [(&[u8], &str); 12] = [
            (b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR", "image"),
            (b"\xff\xd8\xff\xe0\0\x10JFIF", "image"),
            (b"%PDF-1.7\n", "pdf"),
            (b"\r\n%PDF-1.4\n", "pdf"),
            (b"ID3\x04\0\0", "media"),
            (b"<?xml version=\"1.0\"?>\n<svg xmlns=\"\">", "svg"),
            (b"\xEF\xBB\xBF <!-- drawn --><svg>", "svg"),
            (b"MZ\x90\0\x03\0\0\0", "other"),
            (b"<!DOCTYPE html><html>", "other"),
            (b"@echo off\r\n", "other"),
            (b"PK\x03\x04\x14\0", "other"),
            (b"", "other"),
        ];
        for (bytes, kind) in kinds {
            assert_eq!(content_kind(bytes), kind, "{bytes:?}");
        }
    }

    #[test]
    fn clean_ext_normalizes() {
        assert_eq!(clean_ext("PNG").unwrap(), "png");
        assert_eq!(clean_ext(".Jpeg").unwrap(), "jpeg");
        assert_eq!(clean_ext("").unwrap(), "");
        assert_eq!(clean_ext("mp4").unwrap(), "mp4");
    }

    #[test]
    fn clean_ext_rejects_path_syntax() {
        for ext in ["png/../../evil", "png.md", "../x", "a\\b", "png "] {
            assert!(clean_ext(ext).is_err(), "{ext:?}");
        }
    }
}
