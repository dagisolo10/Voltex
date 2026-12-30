use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::speech_cache::SegmentTiming;

pub const MAX_HISTORY: usize = 150;
const DEDUP_WINDOW_MS: u64 = 5 * 60 * 1000;

pub fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or_default()
}

pub fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Could not create {}: {e}", parent.display()))?;
    }
    let tmp = path.with_file_name(format!(
        ".{}-{}.tmp",
        path.file_name().unwrap_or_default().to_string_lossy(),
        std::process::id()
    ));
    fs::write(&tmp, bytes).map_err(|e| format!("Could not write {}: {e}", tmp.display()))?;
    match fs::rename(&tmp, path) {
        Ok(()) => Ok(()),
        Err(_) => {
            let _ = fs::remove_file(path);
            fs::rename(&tmp, path).map_err(|e| format!("Could not replace {}: {e}", path.display()))
        }
    }
}

fn write_json<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    let json =
        serde_json::to_string_pretty(value).map_err(|e| format!("Could not serialize: {e}"))?;
    atomic_write(path, json.as_bytes())
}

fn read_json<T: serde::de::DeserializeOwned>(path: &Path) -> Option<T> {
    serde_json::from_str(&fs::read_to_string(path).ok()?).ok()
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct HistorySummary {
    pub id: String,
    pub title: String,
    pub char_count: u32,
    pub source: String,
    pub voice_key: String,
    pub audio_path: Option<String>,
    pub position_sec: f64,
    pub sentence_index: u32,
    pub duration_sec: f64,
    pub created_at_ms: u64,
    pub last_played_at_ms: u64,
    pub play_count: u32,
    pub favorite: bool,
    pub content_hash: String,
    pub pdf_path: Option<String>,
    pub pdf_page: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntryDetail {
    #[serde(flatten)]
    pub summary: HistorySummary,
    pub text: String,
    pub segments: Vec<SegmentTiming>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Bookmark {
    pub id: String,
    pub label: String,
    pub sentence_index: u32,
    pub position_sec: f64,
    pub char_offset: u32,
    pub voice_key: String,
    pub source: String,
    pub created_at_ms: u64,
    pub audio_path: Option<String>,
    pub pdf_path: Option<String>,
    pub pdf_page: Option<u32>,
    pub content_hash: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct BookmarkDetail {
    #[serde(flatten)]
    pub bookmark: Bookmark,
    pub text: String,
    pub segments: Vec<SegmentTiming>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct LastSession {
    pub entry_id: String,
    pub sentence_index: u32,
    pub position_sec: f64,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ResumeSession {
    pub session: LastSession,
    pub entry: HistoryEntryDetail,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct LibraryIndex {
    pub version: u32,
    pub history: Vec<HistorySummary>,
    pub bookmarks: Vec<Bookmark>,
    pub last_session: Option<LastSession>,
}

pub struct LibraryStore {
    root: PathBuf,
    pub index: LibraryIndex,
}

pub fn content_hash(text: &str, voice_key: &str) -> String {
    let normalized: String = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut hasher = Sha256::new();
    hasher.update(normalized.as_bytes());
    hasher.update(b"\0");
    hasher.update(voice_key.as_bytes());
    hasher
        .finalize()
        .iter()
        .take(8)
        .map(|b| format!("{b:02x}"))
        .collect::<String>()
}

fn make_id(prefix: &str, now: u64) -> String {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(now);
    format!("{prefix}-{now:x}-{nanos:x}")
}

impl LibraryStore {
    pub fn load(app_data: &Path) -> Self {
        let root = app_data.join("library");
        let index = read_json::<LibraryIndex>(&root.join("index.json")).unwrap_or(LibraryIndex {
            version: 1,
            ..Default::default()
        });
        let mut store = Self { root, index };
        if store.index.version != 1 {
            store.index.version = 1;
        }
        store.index.history.retain(|h| !h.id.is_empty());
        store.index.bookmarks.retain(|b| !b.id.is_empty());
        store
    }

    fn entry_path(&self, id: &str) -> PathBuf {
        self.root.join("entries").join(format!("{id}.json"))
    }

    fn bookmark_path(&self, id: &str) -> PathBuf {
        self.root.join("bookmarks").join(format!("{id}.json"))
    }

    fn persist_index(&self) -> Result<(), String> {
        write_json(&self.root.join("index.json"), &self.index)
    }

    fn persist_entry(&self, detail: &HistoryEntryDetail) -> Result<(), String> {
        write_json(&self.entry_path(&detail.summary.id), detail)
    }

    pub fn record(
        &mut self,
        text: &str,
        title: String,
        source: String,
        voice_key: String,
        audio_path: Option<String>,
        segments: Vec<SegmentTiming>,
        duration_sec: f64,
        pdf_path: Option<String>,
        pdf_page: Option<u32>,
    ) -> Result<HistorySummary, String> {
        let now = now_ms();
        let hash = content_hash(text, &voice_key);
        let existing = self
            .index
            .history
            .iter()
            .find(|h| {
                h.content_hash == hash && now.saturating_sub(h.last_played_at_ms) <= DEDUP_WINDOW_MS
            })
            .cloned();

        let id = existing
            .as_ref()
            .map(|h| h.id.clone())
            .unwrap_or_else(|| make_id("h", now));
        let mut summary = existing.unwrap_or_else(|| HistorySummary {
            id: id.clone(),
            title: title.clone(),
            char_count: text.chars().count() as u32,
            source,
            voice_key: voice_key.clone(),
            created_at_ms: now,
            favorite: false,
            content_hash: hash,
            ..Default::default()
        });
        summary.last_played_at_ms = now;
        summary.play_count = summary.play_count.saturating_add(1);
        summary.position_sec = 0.0;
        summary.sentence_index = 0;
        summary.duration_sec = duration_sec;
        summary.audio_path = audio_path.clone();
        summary.pdf_path = pdf_path;
        summary.pdf_page = pdf_page;
        if title.len() >= summary.title.len() && !title.is_empty() {
            summary.title = title;
        }

        let detail = HistoryEntryDetail {
            summary: summary.clone(),
            text: text.to_string(),
            segments,
        };
        self.persist_entry(&detail)?;
        if let Some(pos) = self.index.history.iter().position(|h| h.id == id) {
            self.index.history[pos] = summary.clone();
        } else {
            self.index.history.insert(0, summary.clone());
        }
        self.prune_history()?;
        self.persist_index()?;
        Ok(summary)
    }

    fn prune_history(&mut self) -> Result<(), String> {
        if self.index.history.len() <= MAX_HISTORY {
            return Ok(());
        }
        let mut removable: Vec<(usize, u64, String)> = self
            .index
            .history
            .iter()
            .enumerate()
            .filter(|(_, h)| !h.favorite)
            .map(|(i, h)| (i, h.last_played_at_ms, h.id.clone()))
            .collect();
        removable.sort_by_key(|(_, ts, _)| *ts);
        let excess = self.index.history.len() - MAX_HISTORY;
        let mut remove_ids = Vec::new();
        for (_, _, id) in removable.into_iter().take(excess) {
            remove_ids.push(id);
        }
        for id in &remove_ids {
            let _ = fs::remove_file(self.entry_path(id));
        }
        self.index.history.retain(|h| !remove_ids.contains(&h.id));
        Ok(())
    }

    pub fn list(&self, limit: usize, query: Option<&str>) -> Vec<HistorySummary> {
        let q = query
            .map(|s| s.trim().to_lowercase())
            .filter(|s| !s.is_empty());
        let mut items: Vec<HistorySummary> = self
            .index
            .history
            .iter()
            .filter(|h| {
                q.as_ref().is_none_or(|q| {
                    h.title.to_lowercase().contains(q) || h.content_hash.contains(q)
                })
            })
            .cloned()
            .collect();
        items.sort_by(|a, b| b.last_played_at_ms.cmp(&a.last_played_at_ms));
        items.truncate(limit.clamp(1, 200));
        items
    }

    pub fn get_entry(&self, id: &str) -> Option<HistoryEntryDetail> {
        let summary = self.index.history.iter().find(|h| h.id == id).cloned()?;
        let mut detail = read_json::<HistoryEntryDetail>(&self.entry_path(id))?;
        detail.summary = summary;
        Some(detail)
    }

    pub fn update_position(
        &mut self,
        entry_id: &str,
        position_sec: f64,
        sentence_index: u32,
        is_playing: bool,
    ) -> Result<(), String> {
        let now = now_ms();
        let clamped = position_sec.max(0.0);
        {
            let Some(entry) = self.index.history.iter_mut().find(|h| h.id == entry_id) else {
                return Ok(());
            };
            entry.position_sec = clamped;
            entry.sentence_index = sentence_index;
            if is_playing {
                entry.last_played_at_ms = now;
            }
        }
        if let Some(mut detail) = self.get_entry(entry_id) {
            detail.summary.position_sec = clamped;
            detail.summary.sentence_index = sentence_index;
            self.persist_entry(&detail)?;
        }
        self.persist_index()
    }

    pub fn delete_entry(&mut self, id: &str) -> Result<(), String> {
        let _ = fs::remove_file(self.entry_path(id));
        self.index.history.retain(|h| h.id != id);
        if self
            .index
            .last_session
            .as_ref()
            .is_some_and(|s| s.entry_id == id)
        {
            self.index.last_session = None;
        }
        self.persist_index()
    }

    pub fn clear_history(&mut self, include_favorites: bool) -> Result<(), String> {
        let mut keep = Vec::new();
        for entry in &self.index.history {
            if !include_favorites && entry.favorite {
                keep.push(entry.id.clone());
            } else {
                let _ = fs::remove_file(self.entry_path(&entry.id));
            }
        }
        self.index.history.retain(|h| keep.contains(&h.id));
        if self
            .index
            .last_session
            .as_ref()
            .is_some_and(|s| !keep.contains(&s.entry_id))
        {
            self.index.last_session = None;
        }
        self.persist_index()
    }

    pub fn toggle_favorite(&mut self, id: &str) -> Result<bool, String> {
        let Some(entry) = self.index.history.iter_mut().find(|h| h.id == id) else {
            return Ok(false);
        };
        entry.favorite = !entry.favorite;
        let favorite = entry.favorite;
        self.persist_index()?;
        Ok(favorite)
    }

    pub fn set_last_session(
        &mut self,
        entry_id: String,
        sentence_index: u32,
        position_sec: f64,
    ) -> Result<(), String> {
        self.index.last_session = Some(LastSession {
            entry_id,
            sentence_index,
            position_sec: position_sec.max(0.0),
            updated_at_ms: now_ms(),
        });
        self.persist_index()
    }

    pub fn resume_session(&self) -> Option<ResumeSession> {
        let session = self.index.last_session.clone()?;
        let entry = self.get_entry(&session.entry_id)?;
        Some(ResumeSession { session, entry })
    }

    pub fn add_bookmark(
        &mut self,
        label: String,
        text: String,
        sentence_index: u32,
        position_sec: f64,
        char_offset: u32,
        voice_key: String,
        source: String,
        audio_path: Option<String>,
        segments: Vec<SegmentTiming>,
        pdf_path: Option<String>,
        pdf_page: Option<u32>,
    ) -> Result<Bookmark, String> {
        let hash = content_hash(&text, &voice_key);
        let bookmark = Bookmark {
            id: make_id("b", now_ms()),
            label: if label.trim().is_empty() {
                "Bookmark".to_string()
            } else {
                label.trim().to_string()
            },
            sentence_index,
            position_sec: position_sec.max(0.0),
            char_offset,
            voice_key,
            source,
            created_at_ms: now_ms(),
            audio_path,
            pdf_path,
            pdf_page,
            content_hash: hash,
        };
        let detail = BookmarkDetail {
            bookmark: bookmark.clone(),
            text,
            segments,
        };
        write_json(&self.bookmark_path(&bookmark.id), &detail)?;
        self.index.bookmarks.insert(0, bookmark.clone());
        self.index.bookmarks.truncate(200);
        self.persist_index()?;
        Ok(bookmark)
    }

    pub fn list_bookmarks(&self) -> Vec<Bookmark> {
        self.index.bookmarks.clone()
    }

    pub fn get_bookmark(&self, id: &str) -> Option<BookmarkDetail> {
        let bookmark = self.index.bookmarks.iter().find(|b| b.id == id).cloned()?;
        let mut detail = read_json::<BookmarkDetail>(&self.bookmark_path(id))?;
        detail.bookmark = bookmark;
        Some(detail)
    }

    pub fn delete_bookmark(&mut self, id: &str) -> Result<(), String> {
        let _ = fs::remove_file(self.bookmark_path(id));
        self.index.bookmarks.retain(|b| b.id != id);
        self.persist_index()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("voltex-lib-test-{name}-{}", now_ms()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn record_dedups_recent_and_prunes_oldest() {
        let dir = temp_dir("dedup");
        let mut store = LibraryStore::load(&dir);
        let a = store
            .record(
                "Hello world.",
                "Hello".into(),
                "typed".into(),
                "piper:v".into(),
                None,
                vec![],
                1.0,
                None,
                None,
            )
            .unwrap();
        let b = store
            .record(
                "Hello world.",
                "Hello".into(),
                "typed".into(),
                "piper:v".into(),
                None,
                vec![],
                1.0,
                None,
                None,
            )
            .unwrap();
        assert_eq!(a.id, b.id);
        assert_eq!(store.list(10, None).len(), 1);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn bookmarks_survive_history_clear() {
        let dir = temp_dir("bookmarks");
        let mut store = LibraryStore::load(&dir);
        store
            .record(
                "First passage text",
                "First".into(),
                "typed".into(),
                "piper:v".into(),
                None,
                vec![],
                1.0,
                None,
                None,
            )
            .unwrap();
        let bm = store
            .add_bookmark(
                "Mark".into(),
                "First passage text".into(),
                0,
                0.25,
                0,
                "piper:v".into(),
                "typed".into(),
                None,
                vec![],
                None,
                None,
            )
            .unwrap();
        store.clear_history(false).unwrap();
        assert_eq!(store.list(10, None).len(), 0);
        assert!(store.get_bookmark(&bm.id).is_some());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn last_session_resumes_at_saved_position() {
        let dir = temp_dir("resume");
        let mut store = LibraryStore::load(&dir);
        let entry = store
            .record(
                "Some saved text",
                "Saved".into(),
                "typed".into(),
                "piper:v".into(),
                None,
                vec![],
                5.0,
                None,
                None,
            )
            .unwrap();
        store.update_position(&entry.id, 2.5, 3, true).unwrap();
        store.set_last_session(entry.id.clone(), 3, 2.5).unwrap();
        let resumed = LibraryStore::load(&dir).resume_session().unwrap();
        assert_eq!(resumed.entry.summary.id, entry.id);
        assert_eq!(resumed.session.position_sec, 2.5);
        assert_eq!(resumed.session.sentence_index, 3);
        let _ = fs::remove_dir_all(&dir);
    }
}
