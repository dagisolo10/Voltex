use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::library::atomic_write;

const MAX_CACHED_PDFS: usize = 20;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfInfo {
    pub key: String,
    pub path: String,
    pub title: String,
    pub total_pages: u32,
    pub char_count: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfPageText {
    pub key: String,
    pub path: String,
    pub title: String,
    pub page: u32,
    pub total_pages: u32,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct PdfCacheEntry {
    key: String,
    path: String,
    title: String,
    imported_at_ms: u64,
    pages: Vec<String>,
}

fn cache_dir(app_data: &Path) -> PathBuf {
    app_data.join("pdf-cache")
}

fn key_for(path: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(path.as_bytes());
    hasher
        .finalize()
        .iter()
        .take(10)
        .map(|b| format!("{b:02x}"))
        .collect::<String>()
}

fn clean_text(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut blank_lines = 0;
    for line in raw.lines() {
        let line = line.trim();
        if line.is_empty() {
            blank_lines += 1;
            if blank_lines <= 1 && !out.is_empty() {
                out.push('\n');
            }
            continue;
        }
        blank_lines = 0;
        out.push_str(line);
        out.push('\n');
    }
    out.trim().to_string()
}

fn validate_pdf_path(path: &str) -> Result<PathBuf, String> {
    let p = PathBuf::from(path);
    if !p.is_absolute() || p.extension().and_then(|e| e.to_str()) != Some("pdf") {
        return Err("Please choose a .pdf file.".to_string());
    }
    if !p.is_file() {
        return Err(format!("PDF not found: {}", p.display()));
    }
    Ok(p)
}

fn load_cached(app_data: &Path, key: &str) -> Option<PdfCacheEntry> {
    serde_json::from_str(&fs::read_to_string(cache_dir(app_data).join(format!("{key}.json"))).ok()?)
        .ok()
}

fn persist_cached(app_data: &Path, entry: &PdfCacheEntry) -> Result<(), String> {
    let dir = cache_dir(app_data);
    atomic_write(
        &dir.join(format!("{}.json", entry.key)),
        &serde_json::to_vec(entry).map_err(|e| e.to_string())?,
    )?;
    prune_cache(&dir);
    Ok(())
}

fn prune_cache(dir: &Path) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut files: Vec<_> = entries
        .flatten()
        .filter_map(|e| {
            let path = e.path();
            if path.extension().and_then(|x| x.to_str()) != Some("json") {
                return None;
            }
            let data = fs::read_to_string(&path).ok()?;
            let entry: PdfCacheEntry = serde_json::from_str(&data).ok()?;
            Some((entry.imported_at_ms, path))
        })
        .collect();
    if files.len() <= MAX_CACHED_PDFS {
        return;
    }
    files.sort_by_key(|(ts, _)| *ts);
    let excess = files.len() - MAX_CACHED_PDFS;
    for (_, path) in files.into_iter().take(excess) {
        let _ = fs::remove_file(path);
    }
}

fn ocr_scanned_page(path: &Path, page: u32) -> Option<String> {
    let pdftoppm = crate::capture::find_program("pdftoppm")?;
    let tesseract = crate::capture::find_program("tesseract")?;
    let dir = std::env::temp_dir().join(format!("voltex-pdf-ocr-{}-{}", std::process::id(), page));
    std::fs::create_dir_all(&dir).ok()?;
    let prefix = dir.join("page");
    let render = std::process::Command::new(pdftoppm)
        .args(["-png", "-r", "200", "-f"])
        .arg(page.to_string())
        .arg("-l")
        .arg(page.to_string())
        .arg("-singlefile")
        .arg(path)
        .arg(&prefix)
        .stdin(std::process::Stdio::null())
        .output()
        .ok()?;
    if !render.status.success() {
        return None;
    }
    let png = prefix.with_extension("png");
    let ocr = std::process::Command::new(tesseract)
        .arg(&png)
        .arg("stdout")
        .args(["-l", "eng"])
        .stdin(std::process::Stdio::null())
        .output()
        .ok()?;
    let _ = std::fs::remove_file(&png);
    let _ = std::fs::remove_dir(&dir);
    if !ocr.status.success() {
        return None;
    }
    let text = clean_text(&String::from_utf8_lossy(&ocr.stdout));
    (!text.is_empty()).then_some(text)
}

fn extract(path: &Path, app_data: &Path) -> Result<PdfCacheEntry, String> {
    let path_str = path.to_string_lossy().to_string();
    let key = key_for(&path_str);
    if let Some(existing) = load_cached(app_data, &key) {
        if fs::metadata(path).and_then(|m| m.modified()).ok()
            <= fs::metadata(cache_dir(app_data).join(format!("{key}.json")))
                .and_then(|m| m.modified())
                .ok()
        {
            return Ok(existing);
        }
    }
    let pages_raw = pdf_extract::extract_text_by_pages(path)
        .map_err(|e| format!("Could not read PDF text: {e}"))?;
    if pages_raw.is_empty() {
        return Err(
            "This PDF has no extractable text pages (it may be a scanned image).".to_string(),
        );
    }
    let pages: Vec<String> = pages_raw
        .iter()
        .enumerate()
        .map(|(i, p)| {
            let text = clean_text(p);
            let non_ws = text.chars().filter(|c| !c.is_whitespace()).count();
            if non_ws >= 20 {
                text
            } else {
                ocr_scanned_page(path, (i + 1) as u32).unwrap_or_else(|| {
                    format!(
                        "Page {} has little selectable text (it may be scanned). Install Tesseract + poppler for OCR of scanned pages.",
                        i + 1
                    )
                })
            }
        })
        .collect();
    let title = path
        .file_stem()
        .map(|s| s.to_string_lossy().replace(['_', '-'], " "))
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "PDF".to_string());
    let entry = PdfCacheEntry {
        key,
        path: path_str,
        title,
        imported_at_ms: crate::library::now_ms(),
        pages,
    };
    persist_cached(app_data, &entry)?;
    Ok(entry)
}

pub fn import_pdf(path: &str, app_data: &Path) -> Result<PdfInfo, String> {
    let file = validate_pdf_path(path)?;
    let entry = extract(&file, app_data)?;
    Ok(PdfInfo {
        key: entry.key,
        path: entry.path,
        title: entry.title,
        total_pages: entry.pages.len() as u32,
        char_count: entry.pages.iter().map(|p| p.chars().count() as u32).sum(),
    })
}

pub fn read_pdf_page(path_or_key: &str, page: u32, app_data: &Path) -> Result<PdfPageText, String> {
    let entry = if let Ok(file) = validate_pdf_path(path_or_key) {
        extract(&file, app_data)?
    } else if let Some(cached) = load_cached(app_data, path_or_key) {
        cached
    } else {
        return Err("PDF is unavailable; import it again.".to_string());
    };
    let total = entry.pages.len() as u32;
    if page < 1 || page > total {
        return Err(format!("Page {page} is out of range (1–{total})."));
    }
    Ok(PdfPageText {
        key: entry.key,
        path: entry.path,
        title: entry.title,
        page,
        total_pages: total,
        text: entry.pages[(page - 1) as usize].clone(),
    })
}
