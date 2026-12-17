// Session-aware transcript persistence (.md + .json sidecar pairs).
//
// File pair: records/session-{YYMMDD-HHMM}.md (human-readable) + .json (structured).
// Writes are atomic: write to {path}.tmp then rename, so a crash mid-write
// never corrupts an existing file.
//
// Legacy `.md`-only files from the old `save_transcript` command are still
// listed (with `has_legacy_only: true`) but not editable.

use chrono::{DateTime, Months, NaiveDateTime, Utc};
use futures_util::{stream, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use tauri::{AppHandle, Emitter, Manager};

// ─── Types ───────────────────────────────────────────────────────────────

pub const SUPPORTED_AUDIO_EXTS: &[&str] = &["wav", "mp3", "m4a", "aac", "ogg", "flac", "webm"];
pub const RECORDS_DIR_NAME: &str = "records";
pub const AUDIO_DIR_NAME: &str = "audio";
pub const IMAGES_DIR_NAME: &str = "images";
const STORAGE_MIGRATION_ERROR_PREFIX: &str = "MEET_MINDER_STORAGE_ERROR:";

pub fn audio_mime_type(ext: &str) -> &'static str {
    match ext.to_ascii_lowercase().as_str() {
        "wav" => "audio/wav",
        "mp3" => "audio/mp3",
        "m4a" => "audio/m4a",
        "aac" => "audio/aac",
        "ogg" => "audio/ogg",
        "flac" => "audio/flac",
        "webm" => "audio/webm",
        _ => "audio/wav",
    }
}

pub fn find_session_audio(dir: &Path, id: &str) -> Option<(PathBuf, &'static str)> {
    // Prefer the canonical audio folder as a whole, then fall back to the
    // legacy root layout while the user is moving existing recordings.
    for base in [dir.join(AUDIO_DIR_NAME), dir.to_path_buf()] {
        for ext in SUPPORTED_AUDIO_EXTS {
            let p = base.join(format!("session-{}.{}", id, ext));
            if p.exists() {
                return Some((p, audio_mime_type(ext)));
            }
        }
    }
    None
}

pub fn records_dir(root: &Path) -> PathBuf {
    root.join(RECORDS_DIR_NAME)
}

pub fn audio_dir(root: &Path) -> PathBuf {
    root.join(AUDIO_DIR_NAME)
}

pub fn images_dir(root: &Path) -> PathBuf {
    root.join(IMAGES_DIR_NAME)
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct AudioFileInfo {
    pub file_path: String,
    pub file_name: String,
    pub file_size: u64,
    pub extension: String,
}

#[derive(Serialize, Clone, Debug)]
pub struct SessionAudioInfo {
    pub file_path: String,
    pub mime_type: String,
    pub file_size: u64,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct AudioExportResult {
    pub destination_path: String,
    pub file_name: String,
    pub file_size: u64,
    pub extension: String,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct SessionZipExportResult {
    pub destination_path: String,
    pub file_name: String,
    pub file_size: u64,
    pub included_audio: bool,
    pub included_transcript: bool,
    pub included_minutes_count: usize,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Segment {
    pub ts: String, // "HH:MM:SS"
    pub src: String,
    pub tgt: String,
    #[serde(default)]
    pub speaker: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Chunk {
    pub started_at: String,       // ISO8601
    pub ended_at: Option<String>, // None until chunk closes
    #[serde(default)]
    pub engine: String,
    #[serde(default)]
    pub source_lang: String,
    #[serde(default)]
    pub target_lang: String,
    pub segments: Vec<Segment>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct SessionDiagnostic {
    pub at: String,
    pub kind: String,
    #[serde(default)]
    pub code: String,
    #[serde(default)]
    pub message: String,
    #[serde(default)]
    pub last_output_at: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Customer {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub code: String,
    #[serde(default)]
    pub description: String,
    #[serde(default = "default_active_status")]
    pub status: String, // "active" | "archived"
    #[serde(default)]
    pub color: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Project {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub customer_id: Option<String>,
    #[serde(default)]
    pub description: String,
    #[serde(default = "default_active_status")]
    pub status: String, // "active" | "archived"
    #[serde(default)]
    pub color: String,
    #[serde(default = "default_work_scope")]
    pub scope: String, // "work" | "personal"
    pub created_at: String,
    pub updated_at: String,
}

fn default_active_status() -> String {
    "active".to_string()
}

fn default_work_scope() -> String {
    "work".to_string()
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Category {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub color: String,
    #[serde(default)]
    pub template_id: Option<String>, // Stable template ID; missing or deleted IDs use "standard".
    #[serde(default)]
    pub scope: Option<String>, // "work" | "personal" | "all"
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct ProjectRegistry {
    #[serde(default)]
    pub custom_transcripts_dir: Option<String>,
    #[serde(default)]
    pub customers: Vec<Customer>,
    pub projects: Vec<Project>,
    pub categories: Vec<Category>,
    pub tags: Vec<String>,
    #[serde(default)]
    pub tag_scopes: std::collections::HashMap<String, String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct SessionData {
    pub id: String,
    pub created_at: String,
    pub ended_at: Option<String>,
    pub title: String,
    pub engine: String,
    pub source_lang: String,
    pub target_lang: String,
    pub duration_sec: u64,
    pub chunks: Vec<Chunk>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub transcript_history: Vec<TranscriptVersion>,
    #[serde(default)]
    pub diagnostics: Vec<SessionDiagnostic>,
    #[serde(default)]
    pub notes: Option<String>,
    #[serde(default)]
    pub note_images: Vec<NoteImage>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub customer_id: Option<String>,
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default)]
    pub category: Option<String>,
    #[serde(default)]
    pub scope: Option<String>, // "work" | "personal"
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub meeting_minutes_template_id: Option<String>,
    #[serde(default)]
    pub notes_by_minutes_template: HashMap<String, String>,
    #[serde(default)]
    pub meeting_minutes: Option<String>,
    #[serde(default)]
    pub meeting_minutes_lang: Option<String>,
    #[serde(default)]
    pub meeting_minutes_ja: Option<String>,
    #[serde(default)]
    pub meeting_minutes_vi: Option<String>,
    #[serde(default)]
    pub meeting_minutes_en: Option<String>,
    #[serde(default)]
    pub retranscribed_at: Option<String>,
    #[serde(default)]
    pub transcript_status: Option<String>,
    #[serde(default)]
    pub transcript_error: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct TranscriptVersion {
    pub transcribed_at: String,
    pub engine: String,
    pub source_lang: String,
    pub target_lang: String,
    pub chunks: Vec<Chunk>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct NoteImage {
    pub id: String,
    pub alt: String,
    // Older/local sessions keep the image inline. Git-backed sessions store
    // the decoded image on disk and keep only `path` in the JSON sidecar.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

#[derive(Serialize, Debug)]
pub struct SessionListItem {
    pub id: String,
    pub title: String,
    pub engine: String,
    pub source_lang: String,
    pub target_lang: String,
    pub created_at: String,
    pub ended_at: Option<String>,
    pub duration_sec: u64,
    pub chunk_count: usize,
    pub segment_count: usize,
    pub transcript_status: String,
    pub transcript_error: Option<String>,
    pub has_legacy_only: bool,
    pub has_audio: bool,
    pub has_meeting_minutes: bool,
    pub tags: Vec<String>,
    pub customer_id: Option<String>,
    pub customer_name: Option<String>,
    pub customer_color: Option<String>,
    pub project_id: Option<String>,
    pub project_name: Option<String>,
    pub project_color: Option<String>,
    pub project_status: Option<String>,
    pub category: Option<String>,
    pub scope: String, // "work" | "personal"
}

#[derive(Serialize, Debug)]
pub struct SessionSearchMatch {
    /// "title" | "logs" | "notes"
    pub kind: String,
    /// "source" | "translation" for logs; None for title/notes.
    pub variant: Option<String>,
    pub timestamp: Option<String>,
    pub segment_index: Option<usize>,
    pub note_line: Option<usize>,
    pub snippet: String,
}

#[derive(Serialize, Debug)]
pub struct SessionSearchResult {
    pub session: SessionListItem,
    pub matches: Vec<SessionSearchMatch>,
    pub match_count: usize,
}

#[derive(Serialize, Debug)]
pub struct SessionReadResult {
    pub md: String,
    pub json: SessionData,
}

#[derive(Serialize, Clone, Debug)]
pub struct StorageInfo {
    pub current_path: String,
    pub is_custom: bool,
    pub default_path: String,
    pub session_count: usize,
    pub total_size_bytes: u64,
}

#[derive(Serialize, Clone, Debug)]
pub struct StorageMigrationPreview {
    pub current_path: String,
    pub target_path: String,
    pub source_file_count: usize,
    pub source_total_size_bytes: u64,
    pub target_file_count: usize,
    pub target_total_size_bytes: u64,
    pub conflict_count: usize,
    pub conflict_examples: Vec<String>,
    pub same_path: bool,
}

#[derive(Serialize, Clone, Debug)]
pub struct StorageMigrationResult {
    pub source_path: String,
    pub target_path: String,
    pub files_copied: usize,
    pub files_skipped: usize,
    pub total_files: usize,
    pub total_size_bytes: u64,
    pub source_retained: bool,
    pub data_migrated: bool,
    pub storage: StorageInfo,
}

#[derive(Clone, Debug)]
struct StorageFile {
    relative_path: PathBuf,
    full_path: PathBuf,
    size: u64,
}

#[derive(Debug)]
struct StorageMigrationPlan {
    source: PathBuf,
    target: PathBuf,
    source_files: Vec<StorageFile>,
    copy_files: Vec<StorageFile>,
    skipped_files: usize,
    skipped_size_bytes: u64,
    total_size_bytes: u64,
    conflicting_files: Vec<String>,
}

// ─── Path helpers ────────────────────────────────────────────────────────

fn registry_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to get app data dir: {}", e))?;
    fs::create_dir_all(&dir).map_err(|e| format!("Failed to create dir: {}", e))?;
    Ok(dir.join("projects.json"))
}

pub fn load_project_registry(app: &AppHandle) -> Result<ProjectRegistry, String> {
    let path = registry_path(app)?;
    if !path.exists() {
        let default_reg = ProjectRegistry {
            custom_transcripts_dir: None,
            customers: Vec::new(),
            projects: Vec::new(),
            categories: vec![
                Category {
                    id: "cat_weekly".into(),
                    name: "Weekly".into(),
                    color: "#10b981".into(),
                    template_id: Some("standard".into()),
                    scope: Some("work".into()),
                },
                Category {
                    id: "cat_daily".into(),
                    name: "Daily".into(),
                    color: "#431A46".into(),
                    template_id: Some("standard".into()),
                    scope: Some("work".into()),
                },
                Category {
                    id: "cat_sales".into(),
                    name: "Sales".into(),
                    color: "#f59e0b".into(),
                    template_id: Some("standard".into()),
                    scope: Some("work".into()),
                },
                Category {
                    id: "cat_1on1".into(),
                    name: "1-on-1".into(),
                    color: "#ec4899".into(),
                    template_id: Some("one_on_one".into()),
                    scope: Some("work".into()),
                },
                Category {
                    id: "cat_planning".into(),
                    name: "Planning".into(),
                    color: "#8b5cf6".into(),
                    template_id: Some("tech".into()),
                    scope: Some("work".into()),
                },
                Category {
                    id: "cat_retro".into(),
                    name: "Retro".into(),
                    color: "#14b8a6".into(),
                    template_id: Some("standard".into()),
                    scope: Some("work".into()),
                },
                Category {
                    id: "cat_personal".into(),
                    name: "Cá nhân".into(),
                    color: "#3b82f6".into(),
                    template_id: Some("personal".into()),
                    scope: Some("personal".into()),
                },
            ],
            tags: Vec::new(),
            tag_scopes: std::collections::HashMap::new(),
        };
        let _ = save_project_registry(app, &default_reg);
        return Ok(default_reg);
    }
    let content =
        fs::read_to_string(&path).map_err(|e| format!("Read projects.json failed: {}", e))?;
    let reg: ProjectRegistry =
        serde_json::from_str(&content).map_err(|e| format!("Parse projects.json failed: {}", e))?;
    Ok(reg)
}

pub fn save_project_registry(app: &AppHandle, reg: &ProjectRegistry) -> Result<(), String> {
    let path = registry_path(app)?;
    let bytes = serde_json::to_vec_pretty(reg)
        .map_err(|e| format!("Serialize projects.json failed: {}", e))?;
    write_atomic(&path, &bytes)?;
    Ok(())
}

pub fn default_sessions_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to get app data dir: {}", e))?
        .join("transcripts");
    Ok(dir)
}

pub fn sessions_dir(app: &AppHandle) -> Result<PathBuf, String> {
    if let Ok(reg) = load_project_registry(app) {
        if let Some(custom) = reg.custom_transcripts_dir {
            let trimmed = custom.trim();
            if !trimmed.is_empty() {
                let p = PathBuf::from(trimmed);
                if fs::create_dir_all(&p).is_ok() {
                    return Ok(p);
                }
            }
        }
    }
    let dir = default_sessions_dir(app)?;
    fs::create_dir_all(&dir).map_err(|e| format!("Failed to create dir: {}", e))?;
    Ok(dir)
}

fn collect_storage_files(
    root: &Path,
    current: &Path,
    files: &mut Vec<StorageFile>,
) -> Result<(), String> {
    for entry in fs::read_dir(current)
        .map_err(|e| format!("Không thể đọc thư mục lưu trữ {}: {}", current.display(), e))?
    {
        let entry = entry.map_err(|e| format!("Không thể đọc file lưu trữ: {}", e))?;
        let path = entry.path();
        let metadata = fs::symlink_metadata(&path)
            .map_err(|e| format!("Không thể đọc metadata {}: {}", path.display(), e))?;
        let file_type = metadata.file_type();
        if file_type.is_symlink() {
            return Err(format!(
                "Thư mục lưu trữ chứa symbolic link chưa được hỗ trợ: {}",
                path.display()
            ));
        }
        if file_type.is_dir() {
            collect_storage_files(root, &path, files)?;
        } else if file_type.is_file() {
            let relative_path = path
                .strip_prefix(root)
                .map_err(|e| format!("Không xác định được đường dẫn file: {}", e))?
                .to_path_buf();
            files.push(StorageFile {
                relative_path,
                full_path: path,
                size: metadata.len(),
            });
        }
    }
    Ok(())
}

fn storage_size_bytes(current: &Path) -> u64 {
    let Ok(entries) = fs::read_dir(current) else {
        return 0;
    };
    entries
        .filter_map(|entry| entry.ok())
        .map(|entry| {
            let path = entry.path();
            if path.file_name().and_then(|name| name.to_str()) == Some(".git") {
                return 0;
            }
            let Ok(metadata) = fs::symlink_metadata(&path) else {
                return 0;
            };
            if metadata.file_type().is_symlink() {
                0
            } else if metadata.is_dir() {
                storage_size_bytes(&path)
            } else if metadata.is_file() {
                metadata.len()
            } else {
                0
            }
        })
        .sum()
}

fn file_sha256(path: &Path) -> Result<[u8; 32], String> {
    let mut file =
        fs::File::open(path).map_err(|e| format!("Không thể mở file {}: {}", path.display(), e))?;
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let read = file
            .read(&mut buffer)
            .map_err(|e| format!("Không thể đọc file {}: {}", path.display(), e))?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(hasher.finalize().into())
}

fn files_identical(source: &Path, destination: &Path) -> Result<bool, String> {
    let source_meta = fs::metadata(source)
        .map_err(|e| format!("Không thể đọc metadata {}: {}", source.display(), e))?;
    let destination_meta = fs::metadata(destination)
        .map_err(|e| format!("Không thể đọc metadata {}: {}", destination.display(), e))?;
    if !source_meta.is_file() || !destination_meta.is_file() {
        return Ok(false);
    }
    if source_meta.len() != destination_meta.len() {
        return Ok(false);
    }
    Ok(file_sha256(source)? == file_sha256(destination)?)
}

fn storage_target_path(app: &AppHandle, requested: Option<&str>) -> Result<PathBuf, String> {
    let target = requested
        .map(str::trim)
        .filter(|path| !path.is_empty())
        .map(PathBuf::from)
        .unwrap_or(default_sessions_dir(app)?);
    fs::create_dir_all(&target)
        .map_err(|e| format!("Không thể tạo hoặc truy cập thư mục đích: {}", e))?;
    target
        .canonicalize()
        .map_err(|e| format!("Không thể xác định thư mục đích: {}", e))
}

fn storage_migration_plan(
    app: &AppHandle,
    requested: Option<&str>,
    reject_conflicts: bool,
) -> Result<StorageMigrationPlan, String> {
    let source = sessions_dir(app)?
        .canonicalize()
        .map_err(|e| format!("Không thể xác định thư mục lưu trữ hiện tại: {}", e))?;
    let target = storage_target_path(app, requested)?;

    if source != target && (source.starts_with(&target) || target.starts_with(&source)) {
        return Err(
            "Thư mục đích không được nằm trong hoặc bao quanh thư mục lưu trữ hiện tại".into(),
        );
    }

    let mut source_files = Vec::new();
    collect_storage_files(&source, &source, &mut source_files)?;

    let mut target_files = Vec::new();
    collect_storage_files(&target, &target, &mut target_files)?;
    let target_by_path: HashMap<PathBuf, StorageFile> = target_files
        .iter()
        .cloned()
        .map(|file| (file.relative_path.clone(), file))
        .collect();

    let mut copy_files = Vec::new();
    let mut skipped_files = 0;
    let mut skipped_size_bytes = 0;
    let mut conflicting_files = Vec::new();
    let mut total_size_bytes = 0;

    for source_file in &source_files {
        total_size_bytes += source_file.size;
        let destination = target.join(&source_file.relative_path);
        if let Some(target_file) = target_by_path.get(&source_file.relative_path) {
            if files_identical(&source_file.full_path, &target_file.full_path)? {
                skipped_files += 1;
                skipped_size_bytes += source_file.size;
            } else {
                conflicting_files.push(source_file.relative_path.display().to_string());
            }
        } else if destination.exists() {
            conflicting_files.push(source_file.relative_path.display().to_string());
        } else {
            copy_files.push(source_file.clone());
        }
    }

    if reject_conflicts && !conflicting_files.is_empty() {
        return Err(storage_target_conflicts_error(&conflicting_files));
    }

    Ok(StorageMigrationPlan {
        source,
        target,
        source_files,
        copy_files,
        skipped_files,
        skipped_size_bytes,
        total_size_bytes,
        conflicting_files,
    })
}

fn storage_target_conflicts_error(conflicting_files: &[String]) -> String {
    let payload = serde_json::json!({
        "code": "target_conflicts",
        "count": conflicting_files.len(),
        "examples": conflicting_files.iter().take(3).collect::<Vec<_>>(),
    });
    format!("{STORAGE_MIGRATION_ERROR_PREFIX}{payload}")
}

fn emit_storage_migration_progress(
    app: &AppHandle,
    stage: &str,
    completed_files: usize,
    total_files: usize,
    completed_bytes: u64,
    total_bytes: u64,
    message: &str,
) {
    let percent = if total_bytes == 0 {
        if total_files == 0 {
            100
        } else {
            ((completed_files * 100) / total_files).min(100)
        }
    } else {
        ((completed_bytes.saturating_mul(100) / total_bytes).min(100)) as usize
    };
    let _ = app.emit(
        "storage-migration-progress",
        serde_json::json!({
            "stage": stage,
            "completed_files": completed_files,
            "total_files": total_files,
            "completed_bytes": completed_bytes,
            "total_bytes": total_bytes,
            "percent": percent,
            "message": message,
        }),
    );
}

fn copy_file_atomic_verified(source: &Path, destination: &Path) -> Result<bool, String> {
    if let Ok(metadata) = fs::metadata(destination) {
        if metadata.is_dir() {
            return Err(format!(
                "Không thể sao chép {} vì đường dẫn đích đang là thư mục",
                destination.display()
            ));
        }
        if files_identical(source, destination)? {
            return Ok(false);
        }
        return Err(format!(
            "File đích đã thay đổi, không ghi đè: {}",
            destination.display()
        ));
    }

    if let Some(parent) = destination.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Không thể tạo thư mục đích: {}", e))?;
    }
    let file_name = destination
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("file");
    let temporary = destination.with_file_name(format!(
        ".meet-minder-migrate-{}-{}",
        chrono_timestamp_id(),
        file_name
    ));
    let copy_result = (|| -> Result<(), String> {
        fs::copy(source, &temporary)
            .map_err(|e| format!("Không thể sao chép {}: {}", source.display(), e))?;
        let file =
            fs::File::open(&temporary).map_err(|e| format!("Không thể mở file tạm: {}", e))?;
        file.sync_all()
            .map_err(|e| format!("Không thể đồng bộ file tạm: {}", e))?;
        if !files_identical(source, &temporary)? {
            return Err(format!(
                "Kiểm tra file sau khi sao chép thất bại: {}",
                source.display()
            ));
        }
        fs::rename(&temporary, destination).map_err(|e| {
            format!(
                "Không thể hoàn tất sao chép {}: {}",
                destination.display(),
                e
            )
        })?;
        Ok(())
    })();
    if copy_result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    copy_result.map(|_| true)
}

/// Return the canonical paths for newly written session files.
///
/// The storage root itself remains the user-selected folder; only meeting
/// records are placed in its `records/` child directory.
fn session_paths(dir: &Path, id: &str) -> (PathBuf, PathBuf) {
    let base = format!("session-{}", id);
    (
        records_dir(dir).join(format!("{}.md", base)),
        records_dir(dir).join(format!("{}.json", base)),
    )
}

/// Read an individual session file from the new layout first, with a
/// temporary fallback for files that the user has not moved yet.
fn session_paths_for_read(dir: &Path, id: &str) -> (PathBuf, PathBuf) {
    let (new_md, new_json) = session_paths(dir, id);
    let old_md = dir.join(format!("session-{}.md", id));
    let old_json = dir.join(format!("session-{}.json", id));
    (
        if new_md.exists() { new_md } else { old_md },
        if new_json.exists() {
            new_json
        } else {
            old_json
        },
    )
}

fn record_file_for_read(dir: &Path, filename: &str) -> PathBuf {
    let new_path = records_dir(dir).join(filename);
    if new_path.exists() {
        new_path
    } else {
        dir.join(filename)
    }
}

fn is_legacy_transcript_stem(stem: &str) -> bool {
    let bytes = stem.as_bytes();
    bytes.len() == 19
        && bytes[4] == b'-'
        && bytes[7] == b'-'
        && bytes[10] == b'_'
        && bytes[13] == b'-'
        && bytes[16] == b'-'
        && bytes
            .iter()
            .enumerate()
            .all(|(index, byte)| matches!(index, 4 | 7 | 10 | 13 | 16) || byte.is_ascii_digit())
}

fn is_record_filename(name: &str) -> bool {
    if let Some(stem) = name.strip_suffix(".json") {
        return stem
            .strip_prefix("session-")
            .map(|id| validate_id(id).is_ok())
            .unwrap_or(false);
    }

    let Some(stem) = name.strip_suffix(".md") else {
        return false;
    };
    stem.strip_prefix("session-")
        .map(|id| validate_id(id).is_ok())
        .unwrap_or_else(|| is_legacy_transcript_stem(stem))
}

/// List direct record files in the canonical folder and then legacy files at
/// the storage root. When both locations contain the same filename, the
/// canonical `records/` copy wins.
pub fn record_files(root: &Path) -> Result<Vec<PathBuf>, String> {
    let mut files = Vec::new();
    let mut seen_names = std::collections::HashSet::new();

    for folder in [records_dir(root), root.to_path_buf()] {
        if !folder.is_dir() {
            continue;
        }
        for entry in fs::read_dir(&folder)
            .map_err(|e| format!("Không thể đọc thư mục records {}: {}", folder.display(), e))?
        {
            let entry = entry.map_err(|e| format!("Không thể đọc file records: {}", e))?;
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let Some(extension) = path.extension().and_then(|ext| ext.to_str()) else {
                continue;
            };
            if extension != "md" && extension != "json" {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            if !is_record_filename(&name) {
                continue;
            }
            if seen_names.insert(name) {
                files.push(path);
            }
        }
    }

    Ok(files)
}

fn validate_id(id: &str) -> Result<(), String> {
    if id.is_empty() || id.len() > 64 {
        return Err("Invalid session id length".into());
    }
    if !id
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err("Invalid session id characters".into());
    }
    Ok(())
}

fn sanitize_title(s: &str) -> String {
    s.chars()
        .filter(|c| !c.is_control() || *c == '\n')
        .take(200)
        .collect()
}

// ─── Atomic write ────────────────────────────────────────────────────────

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let tmp = path.with_extension(format!(
        "{}.tmp",
        path.extension().and_then(|s| s.to_str()).unwrap_or("")
    ));
    {
        let mut f = fs::File::create(&tmp).map_err(|e| format!("Failed to create tmp: {}", e))?;
        f.write_all(bytes)
            .map_err(|e| format!("Write failed: {}", e))?;
        f.sync_all().map_err(|e| format!("fsync failed: {}", e))?;
    }
    fs::rename(&tmp, path).map_err(|e| format!("Rename failed: {}", e))?;
    Ok(())
}

// ─── Commands ────────────────────────────────────────────────────────────

#[tauri::command]
pub fn get_project_registry(app: AppHandle) -> Result<ProjectRegistry, String> {
    load_project_registry(&app)
}

#[tauri::command]
pub fn save_customer(app: AppHandle, mut customer: Customer) -> Result<Customer, String> {
    if customer.name.trim().is_empty() {
        return Err("Tên khách hàng không được để trống".into());
    }
    customer.name = sanitize_title(customer.name.trim());
    customer.code = customer.code.trim().to_uppercase();
    customer.description = customer.description.trim().to_string();
    if customer.color.is_empty() {
        customer.color = "#431A46".to_string();
    }
    if customer.status.is_empty() {
        customer.status = "active".to_string();
    }
    let now = chrono_now_iso();
    customer.updated_at = now.clone();

    let mut reg = load_project_registry(&app)?;
    if customer.id.is_empty() {
        customer.id = format!("cust_{}", chrono_timestamp_id());
        customer.created_at = now;
        reg.customers.push(customer.clone());
    } else {
        if let Some(existing) = reg.customers.iter_mut().find(|c| c.id == customer.id) {
            existing.name = customer.name.clone();
            existing.code = customer.code.clone();
            existing.description = customer.description.clone();
            existing.color = customer.color.clone();
            existing.status = customer.status.clone();
            existing.updated_at = customer.updated_at.clone();
        } else {
            customer.created_at = now;
            reg.customers.push(customer.clone());
        }
    }
    save_project_registry(&app, &reg)?;
    Ok(customer)
}

#[tauri::command]
pub fn toggle_customer_status(app: AppHandle, id: String) -> Result<String, String> {
    let mut reg = load_project_registry(&app)?;
    let Some(cust) = reg.customers.iter_mut().find(|c| c.id == id) else {
        return Err("Customer not found".into());
    };
    let new_status = if cust.status == "active" {
        "archived".to_string()
    } else {
        "active".to_string()
    };
    cust.status = new_status.clone();
    cust.updated_at = chrono_now_iso();
    save_project_registry(&app, &reg)?;
    Ok(new_status)
}

#[tauri::command]
pub fn delete_customer(app: AppHandle, id: String) -> Result<(), String> {
    let mut reg = load_project_registry(&app)?;
    reg.customers.retain(|c| c.id != id);
    // Unlink customer from projects
    for p in &mut reg.projects {
        if p.customer_id.as_deref() == Some(&id) {
            p.customer_id = None;
        }
    }
    save_project_registry(&app, &reg)?;
    Ok(())
}

#[tauri::command]
pub fn save_project(app: AppHandle, mut project: Project) -> Result<Project, String> {
    if project.name.trim().is_empty() {
        return Err("Tên dự án không được để trống".into());
    }
    project.name = sanitize_title(project.name.trim());
    project.description = project.description.trim().to_string();
    if project.color.is_empty() {
        project.color = "#431A46".to_string();
    }
    if project.status.is_empty() {
        project.status = "active".to_string();
    }
    if project.scope.is_empty() {
        project.scope = "work".to_string();
    }
    let now = chrono_now_iso();
    project.updated_at = now.clone();

    let mut reg = load_project_registry(&app)?;
    if project.id.is_empty() {
        project.id = format!("proj_{}", chrono_timestamp_id());
        project.created_at = now;
        reg.projects.push(project.clone());
    } else {
        if let Some(existing) = reg.projects.iter_mut().find(|p| p.id == project.id) {
            existing.name = project.name.clone();
            existing.customer_id = project.customer_id.clone();
            existing.description = project.description.clone();
            existing.color = project.color.clone();
            existing.status = project.status.clone();
            existing.scope = project.scope.clone();
            existing.updated_at = project.updated_at.clone();
        } else {
            project.created_at = now;
            reg.projects.push(project.clone());
        }
    }
    save_project_registry(&app, &reg)?;
    Ok(project)
}

#[tauri::command]
pub fn toggle_project_status(app: AppHandle, id: String) -> Result<String, String> {
    let mut reg = load_project_registry(&app)?;
    let Some(proj) = reg.projects.iter_mut().find(|p| p.id == id) else {
        return Err("Project not found".into());
    };
    let new_status = if proj.status == "active" {
        "archived".to_string()
    } else {
        "active".to_string()
    };
    proj.status = new_status.clone();
    proj.updated_at = chrono_now_iso();
    save_project_registry(&app, &reg)?;
    Ok(new_status)
}

#[tauri::command]
pub fn delete_project(app: AppHandle, id: String) -> Result<(), String> {
    let mut reg = load_project_registry(&app)?;
    reg.projects.retain(|p| p.id != id);
    save_project_registry(&app, &reg)?;
    Ok(())
}

#[tauri::command]
pub fn save_category(app: AppHandle, mut category: Category) -> Result<Category, String> {
    if category.name.trim().is_empty() {
        return Err("Tên danh mục không được để trống".into());
    }
    category.name = sanitize_title(category.name.trim());
    if category.color.is_empty() {
        category.color = "#431A46".to_string();
    }
    let mut reg = load_project_registry(&app)?;
    if category.id.is_empty() {
        category.id = format!("cat_{}", chrono_timestamp_id());
        reg.categories.push(category.clone());
    } else {
        if let Some(existing) = reg.categories.iter_mut().find(|c| c.id == category.id) {
            existing.name = category.name.clone();
            existing.color = category.color.clone();
            existing.template_id = category.template_id.clone();
            existing.scope = category.scope.clone();
        } else {
            reg.categories.push(category.clone());
        }
    }
    save_project_registry(&app, &reg)?;
    Ok(category)
}

#[tauri::command]
pub fn delete_category(app: AppHandle, id: String) -> Result<(), String> {
    let mut reg = load_project_registry(&app)?;
    reg.categories.retain(|c| c.id != id);
    save_project_registry(&app, &reg)?;
    Ok(())
}

#[tauri::command]
pub fn save_tag(app: AppHandle, tag: String, scope: Option<String>) -> Result<String, String> {
    let clean = tag.trim().trim_start_matches('#').to_lowercase();
    if clean.is_empty() {
        return Err("Thẻ không được để trống".into());
    }
    let mut reg = load_project_registry(&app)?;
    if !reg.tags.contains(&clean) {
        reg.tags.push(clean.clone());
    }
    if let Some(s) = scope {
        if !s.is_empty() {
            reg.tag_scopes.insert(clean.clone(), s);
        }
    }
    save_project_registry(&app, &reg)?;
    Ok(clean)
}

#[tauri::command]
pub fn delete_tag(app: AppHandle, tag: String) -> Result<(), String> {
    let clean = tag.trim().trim_start_matches('#').to_lowercase();
    let mut reg = load_project_registry(&app)?;
    reg.tags.retain(|t| t != &clean);
    reg.tag_scopes.remove(&clean);
    save_project_registry(&app, &reg)?;
    Ok(())
}

fn chrono_now_iso() -> String {
    use std::time::SystemTime;
    let now = SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    // Simplified timestamp format
    format!("{}", now)
}

fn chrono_timestamp_id() -> String {
    use std::time::SystemTime;
    let now = SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    format!("{:x}", now)
}

fn save_session_inner(
    app: &AppHandle,
    id: String,
    md_content: String,
    json_data: SessionData,
) -> Result<(), String> {
    validate_id(&id)?;
    if json_data.id != id {
        return Err("id mismatch between argument and json_data".into());
    }
    let dir = sessions_dir(app)?;
    let (md_path, json_path) = session_paths(&dir, &id);
    fs::create_dir_all(records_dir(&dir))
        .map_err(|e| format!("Không thể tạo thư mục records: {}", e))?;

    // Auto-register any new tags into registry
    if !json_data.tags.is_empty() {
        if let Ok(mut reg) = load_project_registry(app) {
            let mut changed = false;
            for t in &json_data.tags {
                let clean = t.trim().trim_start_matches('#').to_lowercase();
                if !clean.is_empty() && !reg.tags.contains(&clean) {
                    reg.tags.push(clean);
                    changed = true;
                }
            }
            if changed {
                let _ = save_project_registry(app, &reg);
            }
        }
    }

    // Write JSON first (source of truth) then MD. If MD fails, JSON is still good.
    let json_bytes = serde_json::to_vec_pretty(&json_data)
        .map_err(|e| format!("JSON serialize failed: {}", e))?;
    write_atomic(&json_path, &json_bytes)?;
    write_atomic(&md_path, md_content.as_bytes())?;
    Ok(())
}

#[tauri::command]
pub async fn save_session(
    app: AppHandle,
    id: String,
    md_content: String,
    json_data: SessionData,
) -> Result<(), String> {
    tokio::task::spawn_blocking(move || save_session_inner(&app, id, md_content, json_data))
        .await
        .map_err(|e| format!("Task join error: {}", e))?
}

fn list_sessions_inner(app: &AppHandle) -> Result<Vec<SessionListItem>, String> {
    let dir = sessions_dir(app)?;
    let mut items: Vec<SessionListItem> = Vec::new();
    let mut seen_new_ids: std::collections::HashSet<String> = Default::default();

    let registry = load_project_registry(app).unwrap_or_default();
    let customer_map: std::collections::HashMap<String, (String, String, String)> = registry
        .customers
        .into_iter()
        .map(|c| (c.id, (c.name, c.color, c.status)))
        .collect();
    let project_map: std::collections::HashMap<
        String,
        (String, String, String, Option<String>, String),
    > = registry
        .projects
        .into_iter()
        .map(|p| (p.id, (p.name, p.color, p.status, p.customer_id, p.scope)))
        .collect();

    let entries = record_files(&dir)?;

    // Pass 1: parse all .json sidecars
    for path in &entries {
        let name = path
            .file_name()
            .map(|value| value.to_string_lossy().to_string())
            .unwrap_or_default();
        let Some(stem) = name.strip_suffix(".json") else {
            continue;
        };
        let Some(id) = stem.strip_prefix("session-") else {
            continue;
        };
        let Ok(content) = fs::read_to_string(&path) else {
            continue;
        };
        let Ok(data) = serde_json::from_str::<SessionData>(&content) else {
            continue;
        };
        let segment_count: usize = data.chunks.iter().map(|c| c.segments.len()).sum();
        seen_new_ids.insert(id.to_string());

        let (project_name, project_color, project_status, proj_cust_id, proj_scope) =
            if let Some(ref pid) = data.project_id {
                if let Some((pname, pcol, pstat, cid, pscope)) = project_map.get(pid) {
                    (
                        Some(pname.clone()),
                        Some(pcol.clone()),
                        Some(pstat.clone()),
                        cid.clone(),
                        Some(pscope.clone()),
                    )
                } else {
                    (None, None, None, None, None)
                }
            } else {
                (None, None, None, None, None)
            };

        let effective_cust_id = data.customer_id.clone().or(proj_cust_id);
        let (customer_name, customer_color) = if let Some(ref cid) = effective_cust_id {
            if let Some((cname, ccol, _)) = customer_map.get(cid) {
                (Some(cname.clone()), Some(ccol.clone()))
            } else {
                (None, None)
            }
        } else {
            (None, None)
        };

        let has_meeting_minutes = data
            .meeting_minutes_ja
            .as_ref()
            .map(|m| !m.trim().is_empty())
            .unwrap_or(false)
            || data
                .meeting_minutes_vi
                .as_ref()
                .map(|m| !m.trim().is_empty())
                .unwrap_or(false)
            || data
                .meeting_minutes_en
                .as_ref()
                .map(|m| !m.trim().is_empty())
                .unwrap_or(false)
            || data
                .meeting_minutes
                .as_ref()
                .map(|m| !m.trim().is_empty())
                .unwrap_or(false);

        let scope = data.scope.clone().unwrap_or_else(|| {
            if let Some(ref ps) = proj_scope {
                return ps.clone();
            }
            if effective_cust_id.is_some() {
                return "work".to_string();
            }
            "work".to_string()
        });
        let has_audio = find_session_audio(&dir, &data.id).is_some();
        let transcript_status = match data.transcript_status.as_deref() {
            Some("completed" | "not_transcribed" | "processing" | "failed") => {
                data.transcript_status.clone().unwrap_or_default()
            }
            _ if segment_count > 0 => "completed".to_string(),
            _ if has_audio => "not_transcribed".to_string(),
            _ => "unknown".to_string(),
        };

        items.push(SessionListItem {
            id: data.id,
            title: data.title,
            engine: data.engine,
            source_lang: data.source_lang,
            target_lang: data.target_lang,
            created_at: data.created_at,
            ended_at: data.ended_at,
            duration_sec: data.duration_sec,
            chunk_count: data.chunks.len(),
            segment_count,
            transcript_status,
            transcript_error: data.transcript_error,
            has_legacy_only: false,
            has_audio,
            has_meeting_minutes,
            tags: data.tags,
            customer_id: effective_cust_id,
            customer_name,
            customer_color,
            project_id: data.project_id,
            project_name,
            project_color,
            project_status,
            category: data.category,
            scope,
        });
    }

    // Pass 2: legacy .md-only files (old save_transcript output, no sidecar)
    for path in &entries {
        let name = path
            .file_name()
            .map(|value| value.to_string_lossy().to_string())
            .unwrap_or_default();
        let Some(stem) = name.strip_suffix(".md") else {
            continue;
        };
        // Skip new format files we already counted in pass 1
        if let Some(id) = stem.strip_prefix("session-") {
            if seen_new_ids.contains(id) {
                continue;
            }
        }
        // Legacy filename pattern: 2026-03-27_10-21-05.md
        let created_at = stem.replace('_', " ");
        items.push(SessionListItem {
            id: stem.to_string(),
            title: stem.to_string(),
            engine: "legacy".into(),
            source_lang: String::new(),
            target_lang: String::new(),
            created_at,
            ended_at: None,
            duration_sec: 0,
            chunk_count: 0,
            segment_count: 0,
            transcript_status: "unknown".to_string(),
            transcript_error: None,
            has_legacy_only: true,
            has_audio: find_session_audio(&dir, stem).is_some(),
            has_meeting_minutes: false,
            tags: Vec::new(),
            customer_id: None,
            customer_name: None,
            customer_color: None,
            project_id: None,
            project_name: None,
            project_color: None,
            project_status: None,
            category: None,
            scope: "work".to_string(),
        });
    }

    // Newest first
    items.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    Ok(items)
}

#[tauri::command]
pub async fn list_sessions(app: AppHandle) -> Result<Vec<SessionListItem>, String> {
    tokio::task::spawn_blocking(move || list_sessions_inner(&app))
        .await
        .map_err(|e| format!("Task join error: {}", e))?
}

fn read_session_inner(app: &AppHandle, id: String) -> Result<SessionReadResult, String> {
    validate_id(&id)?;
    let dir = sessions_dir(app)?;
    let (md_path, json_path) = session_paths_for_read(&dir, &id);
    let md = fs::read_to_string(&md_path).map_err(|e| format!("Read md failed: {}", e))?;
    let json_str =
        fs::read_to_string(&json_path).map_err(|e| format!("Read json failed: {}", e))?;
    let json: SessionData =
        serde_json::from_str(&json_str).map_err(|e| format!("Parse json failed: {}", e))?;
    Ok(SessionReadResult { md, json })
}

#[tauri::command]
pub async fn read_session(app: AppHandle, id: String) -> Result<SessionReadResult, String> {
    tokio::task::spawn_blocking(move || read_session_inner(&app, id))
        .await
        .map_err(|e| format!("Task join error: {}", e))?
}

#[tauri::command]
pub fn read_legacy_session(app: AppHandle, id: String) -> Result<String, String> {
    // Legacy files: id is the filename stem (e.g. "2026-03-27_10-21-05").
    // Allow ':' and '.' since old filenames may include them (none should, but be safe).
    if id.contains('/') || id.contains('\\') || id.contains("..") {
        return Err("Invalid id".into());
    }
    let dir = sessions_dir(&app)?;
    let path = record_file_for_read(&dir, &format!("{}.md", id));
    fs::read_to_string(&path).map_err(|e| format!("Read failed: {}", e))
}

fn delete_session_inner(app: &AppHandle, id: String) -> Result<(), String> {
    validate_id(&id)?;
    let dir = sessions_dir(app)?;
    // Remove both canonical files and any legacy root copies, so a manual
    // move that left a duplicate behind cannot resurrect the session.
    let (md_path, json_path) = session_paths(&dir, &id);
    let _ = fs::remove_file(&json_path);
    let _ = fs::remove_file(&md_path);
    for ext in SUPPORTED_AUDIO_EXTS {
        let _ = fs::remove_file(audio_dir(&dir).join(format!("session-{}.{}", id, ext)));
        let _ = fs::remove_file(dir.join(format!("session-{}.{}", id, ext)));
    }
    let _ = fs::remove_file(dir.join(format!("session-{}.json", id)));
    let _ = fs::remove_file(dir.join(format!("session-{}.md", id)));
    // Legacy format: {id}.md (no session- prefix, no sidecar)
    let _ = fs::remove_file(dir.join(format!("{}.md", id)));
    Ok(())
}

#[tauri::command]
pub async fn delete_session(app: AppHandle, id: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || delete_session_inner(&app, id))
        .await
        .map_err(|e| format!("Task join error: {}", e))?
}

#[tauri::command]
pub async fn delete_sessions(app: AppHandle, ids: Vec<String>) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        for id in ids {
            let _ = delete_session_inner(&app, id);
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

#[tauri::command]
pub fn update_session_title(app: AppHandle, id: String, title: String) -> Result<(), String> {
    update_session_metadata(app, id, Some(title), None, None, None, None, None)
}

#[tauri::command]
pub fn update_session_transcript_status(
    app: AppHandle,
    id: String,
    status: String,
    error: Option<String>,
) -> Result<(), String> {
    validate_id(&id)?;
    if !matches!(
        status.as_str(),
        "completed" | "not_transcribed" | "processing" | "failed"
    ) {
        return Err(format!("Unsupported transcript status: {status}"));
    }
    let dir = sessions_dir(&app)?;
    let (_, existing_json_path) = session_paths_for_read(&dir, &id);
    let (_, json_path) = session_paths(&dir, &id);
    let json_str =
        fs::read_to_string(&existing_json_path).map_err(|e| format!("Read failed: {}", e))?;
    let mut data: SessionData =
        serde_json::from_str(&json_str).map_err(|e| format!("Parse failed: {}", e))?;
    data.transcript_status = Some(status);
    data.transcript_error = error
        .map(|value| value.chars().take(500).collect::<String>())
        .filter(|value| !value.trim().is_empty());
    let bytes = serde_json::to_vec_pretty(&data).map_err(|e| format!("Serialize failed: {}", e))?;
    fs::create_dir_all(records_dir(&dir))
        .map_err(|e| format!("Could not create records directory: {}", e))?;
    write_atomic(&json_path, &bytes)
}

#[tauri::command]
pub fn update_session_metadata(
    app: AppHandle,
    id: String,
    title: Option<String>,
    customer_id: Option<String>,
    project_id: Option<String>,
    category: Option<String>,
    tags: Option<Vec<String>>,
    scope: Option<String>,
) -> Result<(), String> {
    validate_id(&id)?;
    let dir = sessions_dir(&app)?;
    let (existing_md_path, existing_json_path) = session_paths_for_read(&dir, &id);
    let (md_path, json_path) = session_paths(&dir, &id);
    let json_str =
        fs::read_to_string(&existing_json_path).map_err(|e| format!("Read failed: {}", e))?;
    let mut data: SessionData =
        serde_json::from_str(&json_str).map_err(|e| format!("Parse failed: {}", e))?;

    if let Some(t) = title {
        data.title = sanitize_title(&t);
    }
    if let Some(cid) = customer_id {
        data.customer_id = if cid.trim().is_empty() {
            None
        } else {
            Some(cid.trim().to_string())
        };
    }
    if let Some(pid) = project_id {
        data.project_id = if pid.trim().is_empty() {
            None
        } else {
            Some(pid.trim().to_string())
        };
    }
    if let Some(cat) = category {
        data.category = if cat.trim().is_empty() {
            None
        } else {
            Some(cat.trim().to_string())
        };
    }
    if let Some(sc) = scope {
        data.scope = if sc.trim().is_empty() {
            None
        } else {
            Some(sc.trim().to_string())
        };
    }
    if let Some(t_list) = tags {
        let clean_tags: Vec<String> = t_list
            .into_iter()
            .map(|t| t.trim().trim_start_matches('#').to_lowercase())
            .filter(|t| !t.is_empty() && t.len() <= 50)
            .collect();
        data.tags = clean_tags;
    }

    let json_bytes =
        serde_json::to_vec_pretty(&data).map_err(|e| format!("Serialize failed: {}", e))?;
    fs::create_dir_all(records_dir(&dir))
        .map_err(|e| format!("Không thể tạo thư mục records: {}", e))?;
    write_atomic(&json_path, &json_bytes)?;

    // Update MD header with new title
    let md = fs::read_to_string(&existing_md_path).unwrap_or_default();
    let new_md = if let Some(eol) = md.find('\n') {
        format!("# {}\n{}", data.title, &md[eol + 1..])
    } else {
        format!("# {}\n", data.title)
    };
    write_atomic(&md_path, new_md.as_bytes())?;

    Ok(())
}

#[tauri::command]
pub fn update_session_tags(app: AppHandle, id: String, tags: Vec<String>) -> Result<(), String> {
    update_session_metadata(app, id, None, None, None, None, Some(tags), None)
}

#[tauri::command]
pub fn update_session_content(
    app: AppHandle,
    id: String,
    title: Option<String>,
    md_content: String,
) -> Result<(), String> {
    validate_id(&id)?;
    let dir = sessions_dir(&app)?;
    let (_existing_md_path, existing_json_path) = session_paths_for_read(&dir, &id);
    let (md_path, json_path) = session_paths(&dir, &id);

    if existing_json_path.exists() {
        let json_str = fs::read_to_string(&existing_json_path)
            .map_err(|e| format!("Read json failed: {}", e))?;
        let mut data: SessionData =
            serde_json::from_str(&json_str).map_err(|e| format!("Parse json failed: {}", e))?;
        if let Some(ref t) = title {
            data.title = sanitize_title(t);
        }
        let json_bytes =
            serde_json::to_vec_pretty(&data).map_err(|e| format!("Serialize failed: {}", e))?;
        fs::create_dir_all(records_dir(&dir))
            .map_err(|e| format!("Không thể tạo thư mục records: {}", e))?;
        write_atomic(&json_path, &json_bytes)?;
        write_atomic(&md_path, md_content.as_bytes())?;
    } else {
        let legacy_path = dir.join(format!("{}.md", id));
        if legacy_path.exists() {
            write_atomic(&legacy_path, md_content.as_bytes())?;
        } else {
            fs::create_dir_all(records_dir(&dir))
                .map_err(|e| format!("Không thể tạo thư mục records: {}", e))?;
            write_atomic(&md_path, md_content.as_bytes())?;
        }
    }
    Ok(())
}

fn format_duration_str(sec: u64) -> String {
    let h = sec / 3600;
    let m = (sec % 3600) / 60;
    let s = sec % 60;
    if h > 0 {
        format!("{}h {}m", h, m)
    } else if m > 0 {
        format!("{}m {}s", m, s)
    } else {
        format!("{}s", s)
    }
}

fn language_name(code: &str) -> String {
    match code.trim().to_lowercase().as_str() {
        "vi" => "Vietnamese (Tiếng Việt)".to_string(),
        "en" => "English".to_string(),
        "ja" => "Japanese (日本語)".to_string(),
        "ko" => "Korean (한국어)".to_string(),
        "zh" => "Chinese (中文)".to_string(),
        "fr" => "French (Français)".to_string(),
        "de" => "German (Deutsch)".to_string(),
        "es" => "Spanish (Español)".to_string(),
        "th" => "Thai".to_string(),
        "id" => "Indonesian".to_string(),
        "ru" => "Russian".to_string(),
        "auto" | "" => "the detected target language".to_string(),
        other => format!("the language with code '{}'", other),
    }
}

pub fn rebuild_session_markdown(data: &SessionData) -> String {
    let mut lines = Vec::new();
    let title = if data.title.is_empty() {
        &data.id
    } else {
        &data.title
    };
    let lang_pair = format!("{} → {}", data.source_lang, data.target_lang);
    let mut meta_extras = Vec::new();
    if let Some(ref cat) = data.category {
        meta_extras.push(format!("🗂️ Category: {}", cat));
    }
    if !data.tags.is_empty() {
        meta_extras.push(
            data.tags
                .iter()
                .map(|t| format!("#{}", t))
                .collect::<Vec<_>>()
                .join(" "),
        );
    }
    let extra_str = if meta_extras.is_empty() {
        String::new()
    } else {
        format!(" · {}", meta_extras.join(" · "))
    };

    let dur_str = format_duration_str(data.duration_sec);
    lines.push(format!("# {}", title));
    lines.push(String::new());
    lines.push(format!(
        "**Thông tin**: Engine {} · {} · {} · {}{}",
        data.engine, lang_pair, data.created_at, dur_str, extra_str
    ));
    lines.push(String::new());
    lines.push("---".to_string());
    lines.push(String::new());

    let has_ja = data
        .meeting_minutes_ja
        .as_ref()
        .map(|m| !m.trim().is_empty())
        .unwrap_or(false);
    let has_vi = data
        .meeting_minutes_vi
        .as_ref()
        .map(|m| !m.trim().is_empty())
        .unwrap_or(false);
    let has_en = data
        .meeting_minutes_en
        .as_ref()
        .map(|m| !m.trim().is_empty())
        .unwrap_or(false);

    if has_ja {
        if let Some(ref mm_ja) = data.meeting_minutes_ja {
            lines.push("## 📋 Biên bản cuộc họp (Tiếng Nhật)".to_string());
            lines.push(String::new());
            lines.push(mm_ja.trim().to_string());
            lines.push(String::new());
            lines.push("---".to_string());
            lines.push(String::new());
        }
    } else if let Some(ref mm) = data.meeting_minutes {
        if !mm.trim().is_empty() && data.meeting_minutes_lang.as_deref() == Some("ja") {
            lines.push("## 📋 Biên bản cuộc họp (Tiếng Nhật)".to_string());
            lines.push(String::new());
            lines.push(mm.trim().to_string());
            lines.push(String::new());
            lines.push("---".to_string());
            lines.push(String::new());
        }
    }

    if has_vi {
        if let Some(ref mm_vi) = data.meeting_minutes_vi {
            lines.push("## 📋 Biên bản cuộc họp (Tiếng Việt)".to_string());
            lines.push(String::new());
            lines.push(mm_vi.trim().to_string());
            lines.push(String::new());
            lines.push("---".to_string());
            lines.push(String::new());
        }
    } else if let Some(ref mm) = data.meeting_minutes {
        if !mm.trim().is_empty() && data.meeting_minutes_lang.as_deref() != Some("ja") {
            lines.push("## 📋 Biên bản cuộc họp (Tiếng Việt)".to_string());
            lines.push(String::new());
            lines.push(mm.trim().to_string());
            lines.push(String::new());
            lines.push("---".to_string());
            lines.push(String::new());
        }
    }

    if has_en {
        if let Some(ref mm_en) = data.meeting_minutes_en {
            lines.push("## 📋 Meeting Minutes (English)".to_string());
            lines.push(String::new());
            lines.push(mm_en.trim().to_string());
            lines.push(String::new());
            lines.push("---".to_string());
            lines.push(String::new());
        }
    } else if let Some(ref mm) = data.meeting_minutes {
        if !mm.trim().is_empty() && data.meeting_minutes_lang.as_deref() == Some("en") {
            lines.push("## 📋 Meeting Minutes (English)".to_string());
            lines.push(String::new());
            lines.push(mm.trim().to_string());
            lines.push(String::new());
            lines.push("---".to_string());
            lines.push(String::new());
        }
    }

    let mut src_lines = Vec::new();
    let mut tgt_lines = Vec::new();

    for chunk in &data.chunks {
        for seg in &chunk.segments {
            let ts_tag = if !seg.ts.is_empty() {
                format!("[{}] ", seg.ts)
            } else {
                String::new()
            };
            let spk_tag = if let Some(ref spk) = seg.speaker {
                if !spk.is_empty() {
                    format!("(Speaker {}) ", spk)
                } else {
                    String::new()
                }
            } else {
                String::new()
            };
            let src = seg.src.trim();
            let tgt = seg.tgt.trim();
            if !src.is_empty() {
                src_lines.push(format!("{}{}{}", ts_tag, spk_tag, src));
            }
            if !tgt.is_empty() {
                tgt_lines.push(format!("{}{}{}", ts_tag, spk_tag, tgt));
            }
        }
    }

    lines.push("## 🗣️ Bản gốc (Original)".to_string());
    lines.push(String::new());
    if !src_lines.is_empty() {
        lines.push(src_lines.join("\n"));
    } else {
        lines.push("*(Không có nội dung bản gốc)*".to_string());
    }
    lines.push(String::new());
    lines.push("---".to_string());
    lines.push(String::new());

    lines.push("## 🌐 Bản dịch (Translation)".to_string());
    lines.push(String::new());
    if !tgt_lines.is_empty() {
        lines.push(tgt_lines.join("\n"));
    } else {
        lines.push("*(Không có nội dung bản dịch)*".to_string());
    }

    if !data.diagnostics.is_empty() {
        lines.push(String::new());
        lines.push("---".to_string());
        lines.push(String::new());
        lines.push("## 4. Diagnostic Log".to_string());
        lines.push(String::new());
        for diagnostic in &data.diagnostics {
            let code = if diagnostic.code.trim().is_empty() {
                String::new()
            } else {
                format!(" ({})", diagnostic.code.trim())
            };
            let last_output = diagnostic
                .last_output_at
                .as_deref()
                .filter(|value| !value.trim().is_empty())
                .unwrap_or("none");
            lines.push(format!(
                "- {} · {}{} · {} · output cuối: {}",
                diagnostic.at.trim(),
                diagnostic.kind.trim(),
                code,
                diagnostic.message.trim(),
                last_output.trim()
            ));
        }
    }

    lines.join("\n")
}

#[tauri::command]
pub fn update_session_meeting_minutes(
    app: AppHandle,
    id: String,
    minutes: String,
    lang: Option<String>,
) -> Result<SessionReadResult, String> {
    validate_id(&id)?;
    let dir = sessions_dir(&app)?;
    let (_existing_md_path, existing_json_path) = session_paths_for_read(&dir, &id);
    let (md_path, json_path) = session_paths(&dir, &id);

    if !existing_json_path.exists() {
        return Err("Session json does not exist".into());
    }

    let json_str =
        fs::read_to_string(&existing_json_path).map_err(|e| format!("Read json failed: {}", e))?;
    let mut data: SessionData =
        serde_json::from_str(&json_str).map_err(|e| format!("Parse json failed: {}", e))?;

    let chosen_lang = lang.as_deref().unwrap_or("ja");
    if chosen_lang == "ja" {
        data.meeting_minutes_ja = Some(minutes.clone());
    } else if chosen_lang == "vi" {
        data.meeting_minutes_vi = Some(minutes.clone());
    } else if chosen_lang == "en" {
        data.meeting_minutes_en = Some(minutes.clone());
    }
    data.meeting_minutes = Some(minutes);
    data.meeting_minutes_lang = Some(chosen_lang.to_string());

    let json_bytes =
        serde_json::to_vec_pretty(&data).map_err(|e| format!("Serialize failed: {}", e))?;
    fs::create_dir_all(records_dir(&dir))
        .map_err(|e| format!("Không thể tạo thư mục records: {}", e))?;
    write_atomic(&json_path, &json_bytes)?;

    let md_content = rebuild_session_markdown(&data);
    write_atomic(&md_path, md_content.as_bytes())?;

    Ok(SessionReadResult {
        md: md_content,
        json: data,
    })
}

#[tauri::command]
pub fn update_session_notes(
    app: AppHandle,
    id: String,
    notes: String,
) -> Result<SessionReadResult, String> {
    validate_id(&id)?;
    let dir = sessions_dir(&app)?;
    let (_existing_md_path, existing_json_path) = session_paths_for_read(&dir, &id);
    let (md_path, json_path) = session_paths(&dir, &id);

    if !existing_json_path.exists() {
        return Err("Session json does not exist".into());
    }

    let json_str =
        fs::read_to_string(&existing_json_path).map_err(|e| format!("Read json failed: {}", e))?;
    let mut data: SessionData =
        serde_json::from_str(&json_str).map_err(|e| format!("Parse json failed: {}", e))?;

    data.notes = Some(notes);

    let json_bytes =
        serde_json::to_vec_pretty(&data).map_err(|e| format!("Serialize failed: {}", e))?;
    fs::create_dir_all(records_dir(&dir))
        .map_err(|e| format!("Không thể tạo thư mục records: {}", e))?;
    write_atomic(&json_path, &json_bytes)?;

    let md_content = rebuild_session_markdown(&data);
    write_atomic(&md_path, md_content.as_bytes())?;

    Ok(SessionReadResult {
        md: md_content,
        json: data,
    })
}

#[tauri::command]
pub fn update_session_langs(
    app: AppHandle,
    id: String,
    source_lang: String,
    target_lang: String,
) -> Result<SessionReadResult, String> {
    validate_id(&id)?;
    let dir = sessions_dir(&app)?;
    let (_existing_md_path, existing_json_path) = session_paths_for_read(&dir, &id);
    let (md_path, json_path) = session_paths(&dir, &id);

    if !existing_json_path.exists() {
        return Err("Session json does not exist".into());
    }

    let src = source_lang.trim().to_lowercase();
    let tgt = target_lang.trim().to_lowercase();
    if src.is_empty() || src.len() > 12 {
        return Err("Mã ngôn ngữ nguồn không hợp lệ".into());
    }
    if tgt.is_empty() || tgt.len() > 12 {
        return Err("Mã ngôn ngữ đích không hợp lệ".into());
    }

    let json_str =
        fs::read_to_string(&existing_json_path).map_err(|e| format!("Read json failed: {}", e))?;
    let mut data: SessionData =
        serde_json::from_str(&json_str).map_err(|e| format!("Parse json failed: {}", e))?;

    data.source_lang = src;
    data.target_lang = tgt;

    let json_bytes =
        serde_json::to_vec_pretty(&data).map_err(|e| format!("Serialize failed: {}", e))?;
    fs::create_dir_all(records_dir(&dir))
        .map_err(|e| format!("Không thể tạo thư mục records: {}", e))?;
    write_atomic(&json_path, &json_bytes)?;

    let md_content = rebuild_session_markdown(&data);
    write_atomic(&md_path, md_content.as_bytes())?;

    Ok(SessionReadResult {
        md: md_content,
        json: data,
    })
}

pub fn build_session_srt(data: &SessionData) -> String {
    let mut out = String::new();
    let mut flat: Vec<&Segment> = data.chunks.iter().flat_map(|c| c.segments.iter()).collect();
    flat.sort_by(|a, b| a.ts.cmp(&b.ts));
    for (i, seg) in flat.iter().enumerate() {
        let idx = (i + 1) as u32;
        let start = seg.ts.clone();
        // End = next segment's ts, or +3s if last
        let end = if i + 1 < flat.len() {
            flat[i + 1].ts.clone()
        } else {
            add_seconds_hms(&seg.ts, 3)
        };
        out.push_str(&format!(
            "{}\n{},000 --> {},000\n{}\n\n",
            idx, start, end, seg.tgt
        ));
    }
    out
}

pub fn build_session_txt(data: &SessionData) -> String {
    let lines: Vec<String> = data
        .chunks
        .iter()
        .flat_map(|c| c.segments.iter())
        .map(|s| s.tgt.clone())
        .collect();
    lines.join("\n")
}

pub fn session_item_matches_metadata(item: &SessionListItem, q: &str, tag_match: &str) -> bool {
    item.title.to_lowercase().contains(q)
        || item
            .customer_name
            .as_ref()
            .is_some_and(|c| c.to_lowercase().contains(q))
        || item
            .project_name
            .as_ref()
            .is_some_and(|p| p.to_lowercase().contains(q))
        || item
            .category
            .as_ref()
            .is_some_and(|c| c.to_lowercase().contains(q))
        || item.tags.iter().any(|t| {
            t.to_lowercase().contains(tag_match) || format!("#{}", t.to_lowercase()).contains(q)
        })
}

fn apply_transcript_history_version(
    mut data: SessionData,
    version_index: Option<usize>,
) -> Result<SessionData, String> {
    if let Some(index) = version_index {
        let version = data
            .transcript_history
            .get(index)
            .ok_or_else(|| "Transcript history version not found".to_string())?;
        data.chunks = version.chunks.clone();
        data.engine = version.engine.clone();
        data.source_lang = version.source_lang.clone();
        data.target_lang = version.target_lang.clone();
        data.retranscribed_at = Some(version.transcribed_at.clone());
    }
    Ok(data)
}

#[tauri::command]
pub fn export_session_srt(
    app: AppHandle,
    id: String,
    version_index: Option<usize>,
) -> Result<String, String> {
    validate_id(&id)?;
    let dir = sessions_dir(&app)?;
    let (_, json_path) = session_paths_for_read(&dir, &id);
    let json_str = fs::read_to_string(&json_path).map_err(|e| format!("Read failed: {}", e))?;
    let data: SessionData =
        serde_json::from_str(&json_str).map_err(|e| format!("Parse failed: {}", e))?;
    let data = apply_transcript_history_version(data, version_index)?;

    Ok(build_session_srt(&data))
}

#[tauri::command]
pub fn export_session_txt(
    app: AppHandle,
    id: String,
    version_index: Option<usize>,
) -> Result<String, String> {
    validate_id(&id)?;
    let dir = sessions_dir(&app)?;
    let (_, json_path) = session_paths_for_read(&dir, &id);
    let json_str = fs::read_to_string(&json_path).map_err(|e| format!("Read failed: {}", e))?;
    let data: SessionData =
        serde_json::from_str(&json_str).map_err(|e| format!("Parse failed: {}", e))?;
    let data = apply_transcript_history_version(data, version_index)?;

    Ok(build_session_txt(&data))
}

fn search_line_matches(text: &str, query: &str) -> bool {
    !text.trim().is_empty() && text.to_lowercase().contains(query)
}

fn push_search_match(
    matches: &mut Vec<SessionSearchMatch>,
    kind: &str,
    variant: Option<&str>,
    timestamp: Option<&str>,
    segment_index: Option<usize>,
    note_line: Option<usize>,
    snippet: &str,
    query: &str,
) {
    let trimmed = snippet.trim();
    if !search_line_matches(trimmed, query) {
        return;
    }

    matches.push(SessionSearchMatch {
        kind: kind.to_string(),
        variant: variant.map(str::to_string),
        timestamp: timestamp.map(str::to_string),
        segment_index,
        note_line,
        snippet: trimmed.to_string(),
    });
}

fn search_session_data(data: &SessionData, query: &str) -> Vec<SessionSearchMatch> {
    let mut matches = Vec::new();

    push_search_match(
        &mut matches,
        "title",
        None,
        None,
        None,
        None,
        &data.title,
        query,
    );

    let mut segment_index = 0usize;
    for chunk in &data.chunks {
        for segment in &chunk.segments {
            push_search_match(
                &mut matches,
                "logs",
                Some("source"),
                Some(&segment.ts),
                Some(segment_index),
                None,
                &segment.src,
                query,
            );
            push_search_match(
                &mut matches,
                "logs",
                Some("translation"),
                Some(&segment.ts),
                Some(segment_index),
                None,
                &segment.tgt,
                query,
            );
            segment_index += 1;
        }
    }

    if let Some(notes) = data.notes.as_deref() {
        for (line_index, line) in notes.lines().enumerate() {
            push_search_match(
                &mut matches,
                "notes",
                None,
                None,
                None,
                Some(line_index + 1),
                line,
                query,
            );
        }
    }

    matches
}

#[tauri::command]
pub fn search_sessions(app: AppHandle, query: String) -> Result<Vec<SessionSearchResult>, String> {
    let q = query.trim().to_lowercase();
    if q.is_empty() {
        return Ok(Vec::new());
    }

    let all = list_sessions_inner(&app)?;
    let dir = sessions_dir(&app)?;
    let mut hits: Vec<SessionSearchResult> = Vec::new();

    for item in all {
        let matches = if item.has_legacy_only {
            let path = record_file_for_read(&dir, &format!("{}.md", item.id));
            fs::read_to_string(&path)
                .map(|body| {
                    let mut legacy_matches = Vec::new();
                    push_search_match(
                        &mut legacy_matches,
                        "title",
                        None,
                        None,
                        None,
                        None,
                        &item.title,
                        &q,
                    );
                    for (line_index, line) in body.lines().enumerate() {
                        push_search_match(
                            &mut legacy_matches,
                            "logs",
                            Some("source"),
                            None,
                            None,
                            Some(line_index + 1),
                            line,
                            &q,
                        );
                    }
                    legacy_matches
                })
                .unwrap_or_default()
        } else {
            let (_, json_path) = session_paths_for_read(&dir, &item.id);
            let Ok(json_str) = fs::read_to_string(&json_path) else {
                continue;
            };
            let Ok(data) = serde_json::from_str::<SessionData>(&json_str) else {
                continue;
            };
            search_session_data(&data, &q)
        };

        if matches.is_empty() {
            continue;
        }

        hits.push(SessionSearchResult {
            session: item,
            match_count: matches.len(),
            matches,
        });
    }

    // Search results favor a title hit, then the number of matching snippets,
    // and finally the existing newest-first session order.
    hits.sort_by(|a, b| {
        let a_title = a.matches.iter().any(|m| m.kind == "title");
        let b_title = b.matches.iter().any(|m| m.kind == "title");
        b_title
            .cmp(&a_title)
            .then_with(|| b.match_count.cmp(&a.match_count))
            .then_with(|| b.session.created_at.cmp(&a.session.created_at))
    });

    Ok(hits)
}

// "HH:MM:SS" + N seconds → new "HH:MM:SS" (saturating at 99:59:59)
fn add_seconds_hms(ts: &str, add: u64) -> String {
    let parts: Vec<u64> = ts.split(':').filter_map(|p| p.parse().ok()).collect();
    if parts.len() != 3 {
        return ts.to_string();
    }
    let total = parts[0] * 3600 + parts[1] * 60 + parts[2] + add;
    let h = (total / 3600).min(99);
    let m = (total % 3600) / 60;
    let s = total % 60;
    format!("{:02}:{:02}:{:02}", h, m, s)
}

#[tauri::command]
pub async fn select_audio_file(app: AppHandle) -> Result<Option<AudioFileInfo>, String> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_title("Chọn file ghi âm cuộc họp")
        .add_filter("Audio Files", SUPPORTED_AUDIO_EXTS)
        .pick_file(move |file| {
            let _ = tx.send(file);
        });

    let file = rx.await.map_err(|e| e.to_string())?;
    if let Some(file_path) = file {
        Ok(Some(audio_file_info_from_path(&file_path.to_string())?))
    } else {
        Ok(None)
    }
}

fn audio_file_info_from_path(path_str: &str) -> Result<AudioFileInfo, String> {
    let p = PathBuf::from(path_str);
    if !p.is_file() {
        return Err("File ghi âm không tồn tại hoặc không phải file hợp lệ".into());
    }
    let extension = p
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_lowercase();
    if !SUPPORTED_AUDIO_EXTS.contains(&extension.as_str()) {
        return Err(format!(
            "Định dạng .{} không được hỗ trợ. Hãy chọn WAV, MP3, M4A, AAC, OGG, FLAC hoặc WebM",
            if extension.is_empty() {
                "(không có phần mở rộng)"
            } else {
                &extension
            }
        ));
    }
    let file_size = p
        .metadata()
        .map_err(|e| format!("Không thể đọc thông tin file ghi âm: {}", e))?
        .len();
    if file_size == 0 {
        return Err("File ghi âm đang trống".into());
    }
    let file_name = p
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_string();
    Ok(AudioFileInfo {
        file_path: path_str.to_string(),
        file_name,
        file_size,
        extension,
    })
}

/// Inspect a path received from the native drag-and-drop event. The frontend
/// uses this instead of reading the dropped file into WebView memory.
#[tauri::command]
pub fn inspect_audio_file(path: String) -> Result<AudioFileInfo, String> {
    audio_file_info_from_path(path.trim())
}

#[tauri::command]
pub fn get_session_record_path(app: AppHandle, id: String) -> Result<String, String> {
    validate_id(&id)?;
    let dir = sessions_dir(&app)?;
    // Live capture always owns a canonical WAV path. Reusing an imported
    // MP3/M4A or a legacy root-level file would append raw PCM to it and make
    // the meeting appear to have no playable recording.
    let wav_path = audio_dir(&dir).join(format!("session-{}.wav", id));
    Ok(wav_path.to_string_lossy().to_string())
}

#[tauri::command]
pub fn read_session_audio(app: AppHandle, id: String) -> Result<Option<String>, String> {
    validate_id(&id)?;
    let dir = sessions_dir(&app)?;
    if let Some((p, mime)) = find_session_audio(&dir, &id) {
        let bytes = fs::read(&p).map_err(|e| e.to_string())?;
        use base64::Engine;
        let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
        Ok(Some(format!("data:{};base64,{}", mime, b64)))
    } else {
        Ok(None)
    }
}

/// Return metadata and the validated path for direct playback from the
/// Tauri asset protocol. Unlike read_session_audio, this never loads the
/// complete recording into memory or encodes it as Base64.
#[tauri::command]
pub fn get_session_audio_info(
    app: AppHandle,
    id: String,
) -> Result<Option<SessionAudioInfo>, String> {
    validate_id(&id)?;
    let dir = sessions_dir(&app)?;
    let Some((path, mime)) = find_session_audio(&dir, &id) else {
        return Ok(None);
    };
    let file_size = fs::metadata(&path)
        .map_err(|e| format!("Read audio metadata failed: {}", e))?
        .len();
    Ok(Some(SessionAudioInfo {
        file_path: path.to_string_lossy().to_string(),
        mime_type: mime.to_string(),
        file_size,
    }))
}

fn sanitize_export_filename(title: Option<&str>, id: &str, ext: &str) -> String {
    let normalized_ext = ext.trim().trim_start_matches('.').to_ascii_lowercase();
    let fallback_ext = if normalized_ext.is_empty() {
        "wav"
    } else {
        normalized_ext.as_str()
    };

    let raw_stem = title.unwrap_or("").trim();
    let mut cleaned = String::with_capacity(raw_stem.len());
    let mut prev_space = false;
    for ch in raw_stem.chars() {
        let mapped = match ch {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '-',
            c if c.is_control() => ' ',
            c => c,
        };
        if mapped.is_whitespace() {
            if !prev_space && !cleaned.is_empty() {
                cleaned.push(' ');
                prev_space = true;
            }
        } else {
            cleaned.push(mapped);
            prev_space = false;
        }
    }

    let trimmed = cleaned.trim().trim_matches('.').trim();
    let stem: String = trimmed
        .chars()
        .take(80)
        .collect::<String>()
        .trim()
        .to_string();
    let final_stem = if stem.is_empty() {
        format!("session-{}", id)
    } else {
        stem
    };
    format!("{}.{}", final_stem, fallback_ext)
}

fn resolve_export_destination(selected: &Path, ext: &str) -> PathBuf {
    let normalized_ext = ext.trim().trim_start_matches('.');
    if selected.extension().is_none() && !normalized_ext.is_empty() {
        selected.with_extension(normalized_ext)
    } else {
        selected.to_path_buf()
    }
}

fn paths_refer_to_same_file(source: &Path, dest: &Path) -> bool {
    if source == dest {
        return true;
    }
    let Ok(src_canon) = fs::canonicalize(source) else {
        return false;
    };
    if let Ok(dest_canon) = fs::canonicalize(dest) {
        return src_canon == dest_canon;
    }
    if let (Some(dest_parent), Some(dest_name)) = (dest.parent(), dest.file_name()) {
        if let Ok(parent_canon) = fs::canonicalize(dest_parent) {
            return src_canon == parent_canon.join(dest_name);
        }
    }
    false
}

fn read_session_title_for_export(dir: &Path, id: &str) -> Option<String> {
    let (_, json_path) = session_paths_for_read(dir, id);
    let json_str = fs::read_to_string(json_path).ok()?;
    let value: Value = serde_json::from_str(&json_str).ok()?;
    value
        .get("title")
        .and_then(|v| v.as_str())
        .map(str::to_string)
}

fn copy_session_audio_to_path(
    dir: &Path,
    id: &str,
    dest: &Path,
) -> Result<AudioExportResult, String> {
    validate_id(id)?;
    let Some((source_path, _)) = find_session_audio(dir, id) else {
        return Err("AUDIO_EXPORT_NOT_FOUND".to_string());
    };
    let source_size = fs::metadata(&source_path)
        .map_err(|e| format!("Read audio metadata failed: {}", e))?
        .len();
    if source_size == 0 {
        return Err("AUDIO_EXPORT_EMPTY".to_string());
    }

    let extension = source_path
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase();
    let resolved_dest = resolve_export_destination(dest, &extension);

    if paths_refer_to_same_file(&source_path, &resolved_dest) {
        return Err("AUDIO_EXPORT_SAME_PATH".to_string());
    }
    if let Some(parent) = resolved_dest.parent() {
        if !parent.as_os_str().is_empty() && !parent.exists() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Cannot create export directory: {}", e))?;
        }
    }

    let copied_bytes = fs::copy(&source_path, &resolved_dest)
        .map_err(|e| format!("Audio export copy failed: {}", e))?;
    let file_name = resolved_dest
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_string();

    Ok(AudioExportResult {
        destination_path: resolved_dest.to_string_lossy().to_string(),
        file_name,
        file_size: copied_bytes,
        extension,
    })
}

#[tauri::command]
pub async fn export_session_audio(
    app: AppHandle,
    id: String,
    dialog_title: Option<String>,
) -> Result<Option<AudioExportResult>, String> {
    validate_id(&id)?;
    let dir = sessions_dir(&app)?;
    let Some((source_path, _)) = find_session_audio(&dir, &id) else {
        return Err("AUDIO_EXPORT_NOT_FOUND".to_string());
    };
    let source_size = fs::metadata(&source_path)
        .map_err(|e| format!("Read audio metadata failed: {}", e))?
        .len();
    if source_size == 0 {
        return Err("AUDIO_EXPORT_EMPTY".to_string());
    }

    let ext = source_path
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase();
    let title = read_session_title_for_export(&dir, &id);
    let suggested_name = sanitize_export_filename(title.as_deref(), &id, &ext);
    let prompt_title = dialog_title
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Export audio")
        .to_string();

    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = tokio::sync::oneshot::channel();
    let mut builder = app
        .dialog()
        .file()
        .set_title(&prompt_title)
        .set_file_name(&suggested_name);
    if !ext.is_empty() {
        builder = builder.add_filter("Audio", &[ext.as_str()]);
    }
    builder.save_file(move |file| {
        let _ = tx.send(file);
    });

    let Some(file_path) = rx.await.map_err(|e| e.to_string())? else {
        return Ok(None);
    };
    let dest_path = file_path
        .into_path()
        .map_err(|e| format!("Invalid export destination: {}", e))?;

    let result =
        tokio::task::spawn_blocking(move || copy_session_audio_to_path(&dir, &id, &dest_path))
            .await
            .map_err(|e| e.to_string())??;

    Ok(Some(result))
}

fn build_session_transcript_bundle_txt(data: &SessionData) -> Option<String> {
    let mut segment_lines = Vec::new();
    let has_translation = !data.target_lang.trim().is_empty()
        && !data.target_lang.eq_ignore_ascii_case("none")
        && !data.target_lang.eq_ignore_ascii_case("off")
        && !data.target_lang.eq_ignore_ascii_case(&data.source_lang);

    for chunk in &data.chunks {
        for seg in &chunk.segments {
            let src = seg.src.trim();
            let tgt = seg.tgt.trim();
            if src.is_empty() && tgt.is_empty() {
                continue;
            }
            let ts_tag = if seg.ts.trim().is_empty() {
                String::new()
            } else {
                format!("[{}] ", seg.ts.trim())
            };
            let spk_tag = seg
                .speaker
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| format!("(Speaker {}) ", s))
                .unwrap_or_default();

            let primary = if !src.is_empty() { src } else { tgt };
            segment_lines.push(format!("{}{}{}", ts_tag, spk_tag, primary));
            if has_translation && !tgt.is_empty() && tgt != primary {
                segment_lines.push(format!("  -> {}", tgt));
            }
        }
    }

    if segment_lines.is_empty() {
        return None;
    }

    let title = if data.title.trim().is_empty() {
        data.id.as_str()
    } else {
        data.title.trim()
    };
    let mut out = Vec::new();
    out.push(title.to_string());
    out.push(format!(
        "Engine: {} | {} -> {} | {} | {}",
        data.engine,
        data.source_lang,
        data.target_lang,
        data.created_at,
        format_duration_str(data.duration_sec)
    ));
    out.push(String::new());
    out.extend(segment_lines);
    Some(out.join("\n"))
}

fn build_session_srt_for_zip(data: &SessionData) -> Option<String> {
    let mut flat: Vec<&Segment> = data
        .chunks
        .iter()
        .flat_map(|c| c.segments.iter())
        .filter(|seg| !seg.tgt.trim().is_empty() || !seg.src.trim().is_empty())
        .collect();
    if flat.is_empty() {
        return None;
    }
    flat.sort_by(|a, b| a.ts.cmp(&b.ts));
    let mut out = String::new();
    for (i, seg) in flat.iter().enumerate() {
        let idx = (i + 1) as u32;
        let start = seg.ts.clone();
        let end = if i + 1 < flat.len() {
            flat[i + 1].ts.clone()
        } else {
            add_seconds_hms(&seg.ts, 3)
        };
        let body = if !seg.tgt.trim().is_empty() {
            seg.tgt.trim()
        } else {
            seg.src.trim()
        };
        out.push_str(&format!("{}\n{},000 --> {},000\n{}\n\n", idx, start, end, body));
    }
    Some(out)
}

fn collect_meeting_minutes_entries(data: &SessionData) -> Vec<(String, String)> {
    let mut entries = Vec::new();
    let fallback_lang = data
        .meeting_minutes_lang
        .as_deref()
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty());
    let fallback_minutes = data
        .meeting_minutes
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let push_if_present = |entries: &mut Vec<(String, String)>, lang: &str, text: Option<&str>| {
        if let Some(body) = text.map(str::trim).filter(|s| !s.is_empty()) {
            entries.push((
                format!("meeting-minutes/meeting-minutes-{}.md", lang),
                format!("{}\n", body),
            ));
        }
    };

    let ja_text = data
        .meeting_minutes_ja
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            if fallback_lang.as_deref() == Some("ja") {
                fallback_minutes
            } else {
                None
            }
        });
    push_if_present(&mut entries, "ja", ja_text);

    let vi_text = data
        .meeting_minutes_vi
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            let is_explicit_other = matches!(fallback_lang.as_deref(), Some("ja") | Some("en"));
            if !is_explicit_other && (fallback_lang.as_deref() == Some("vi") || fallback_lang.is_none()) {
                fallback_minutes
            } else {
                None
            }
        });
    push_if_present(&mut entries, "vi", vi_text);

    let en_text = data
        .meeting_minutes_en
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            if fallback_lang.as_deref() == Some("en") {
                fallback_minutes
            } else {
                None
            }
        });
    push_if_present(&mut entries, "en", en_text);

    if let (Some(lang), Some(body)) = (fallback_lang.as_deref(), fallback_minutes) {
        if !matches!(lang, "ja" | "vi" | "en" | "") {
            let clean_lang: String = lang
                .chars()
                .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
                .collect();
            if !clean_lang.is_empty() {
                push_if_present(&mut entries, &clean_lang, Some(body));
            }
        }
    }

    entries
}

struct SessionZipPlan {
    title: Option<String>,
    audio: Option<(PathBuf, String)>,
    transcript_txt: Option<String>,
    transcript_srt: Option<String>,
    legacy_transcript_md: Option<String>,
    minutes: Vec<(String, String)>,
}

fn prepare_session_zip_plan(
    dir: &Path,
    id: &str,
    version_index: Option<usize>,
) -> Result<SessionZipPlan, String> {
    validate_id(id)?;
    let (md_path, json_path) = session_paths_for_read(dir, id);

    let audio = find_session_audio(dir, id).and_then(|(path, _)| {
        let size = fs::metadata(&path).ok()?.len();
        if size == 0 {
            return None;
        }
        let ext = path
            .extension()
            .unwrap_or_default()
            .to_string_lossy()
            .to_ascii_lowercase();
        Some((path, ext))
    });

    if json_path.exists() {
        let json_str =
            fs::read_to_string(&json_path).map_err(|e| format!("Read failed: {}", e))?;
        let data: SessionData =
            serde_json::from_str(&json_str).map_err(|e| format!("Parse failed: {}", e))?;
        let data = apply_transcript_history_version(data, version_index)?;

        let title = if data.title.trim().is_empty() {
            None
        } else {
            Some(data.title.clone())
        };
        let transcript_txt = build_session_transcript_bundle_txt(&data);
        let transcript_srt = build_session_srt_for_zip(&data);
        let minutes = collect_meeting_minutes_entries(&data);

        if audio.is_none()
            && transcript_txt.is_none()
            && transcript_srt.is_none()
            && minutes.is_empty()
        {
            return Err("ZIP_EXPORT_EMPTY".to_string());
        }

        return Ok(SessionZipPlan {
            title,
            audio,
            transcript_txt,
            transcript_srt,
            legacy_transcript_md: None,
            minutes,
        });
    }

    let legacy_path = record_file_for_read(dir, &format!("{}.md", id));
    let fallback_legacy = if legacy_path.exists() {
        legacy_path
    } else {
        md_path
    };
    let legacy_transcript_md = if fallback_legacy.exists() {
        let raw = fs::read_to_string(&fallback_legacy)
            .map_err(|e| format!("Read failed: {}", e))?;
        if raw.trim().is_empty() {
            None
        } else {
            Some(raw)
        }
    } else {
        None
    };

    if audio.is_none() && legacy_transcript_md.is_none() {
        return Err("ZIP_EXPORT_EMPTY".to_string());
    }

    Ok(SessionZipPlan {
        title: None,
        audio,
        transcript_txt: None,
        transcript_srt: None,
        legacy_transcript_md,
        minutes: Vec::new(),
    })
}

fn export_session_zip_to_path(
    dir: &Path,
    id: &str,
    version_index: Option<usize>,
    dest: &Path,
) -> Result<SessionZipExportResult, String> {
    let plan = prepare_session_zip_plan(dir, id, version_index)?;
    let resolved_dest = resolve_export_destination(dest, "zip");

    if let Some((ref audio_path, _)) = plan.audio {
        if paths_refer_to_same_file(audio_path, &resolved_dest) {
            return Err("ZIP_EXPORT_INVALID_PATH".to_string());
        }
    }
    if let Some(parent) = resolved_dest.parent() {
        if !parent.as_os_str().is_empty() && !parent.exists() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Cannot create export directory: {}", e))?;
        }
    }

    let write_result = (|| -> Result<(bool, bool, usize), String> {
        let file = fs::File::create(&resolved_dest)
            .map_err(|e| format!("Cannot create zip file: {}", e))?;
        let mut zip_writer = zip::ZipWriter::new(file);
        let text_options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated);
        let audio_options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Stored)
            .large_file(true);

        let mut included_audio = false;
        if let Some((ref audio_path, ref ext)) = plan.audio {
            let audio_filename = sanitize_export_filename(plan.title.as_deref(), id, ext);
            let entry_name = format!("audio/{}", audio_filename);
            zip_writer
                .start_file(&entry_name, audio_options)
                .map_err(|e| format!("Zip audio entry failed: {}", e))?;
            let mut src_audio = fs::File::open(audio_path)
                .map_err(|e| format!("Cannot read audio file: {}", e))?;
            std::io::copy(&mut src_audio, &mut zip_writer)
                .map_err(|e| format!("Zip audio copy failed: {}", e))?;
            included_audio = true;
        }

        let mut included_transcript = false;
        if let Some(ref txt) = plan.transcript_txt {
            zip_writer
                .start_file("transcript/transcript.txt", text_options)
                .map_err(|e| format!("Zip transcript.txt failed: {}", e))?;
            zip_writer
                .write_all(txt.as_bytes())
                .map_err(|e| format!("Write transcript.txt failed: {}", e))?;
            included_transcript = true;
        }
        if let Some(ref srt) = plan.transcript_srt {
            zip_writer
                .start_file("transcript/transcript.srt", text_options)
                .map_err(|e| format!("Zip transcript.srt failed: {}", e))?;
            zip_writer
                .write_all(srt.as_bytes())
                .map_err(|e| format!("Write transcript.srt failed: {}", e))?;
            included_transcript = true;
        }
        if let Some(ref legacy_md) = plan.legacy_transcript_md {
            zip_writer
                .start_file("transcript/transcript.md", text_options)
                .map_err(|e| format!("Zip transcript.md failed: {}", e))?;
            zip_writer
                .write_all(legacy_md.as_bytes())
                .map_err(|e| format!("Write transcript.md failed: {}", e))?;
            included_transcript = true;
        }

        let included_minutes_count = plan.minutes.len();
        for (entry_name, content) in &plan.minutes {
            zip_writer
                .start_file(entry_name, text_options)
                .map_err(|e| format!("Zip {} failed: {}", entry_name, e))?;
            zip_writer
                .write_all(content.as_bytes())
                .map_err(|e| format!("Write {} failed: {}", entry_name, e))?;
        }

        zip_writer
            .finish()
            .map_err(|e| format!("Finalize zip failed: {}", e))?;

        Ok((included_audio, included_transcript, included_minutes_count))
    })();

    let (included_audio, included_transcript, included_minutes_count) = match write_result {
        Ok(counts) => counts,
        Err(err) => {
            let _ = fs::remove_file(&resolved_dest);
            return Err(err);
        }
    };

    let file_size = fs::metadata(&resolved_dest)
        .map_err(|e| format!("Read zip metadata failed: {}", e))?
        .len();
    let file_name = resolved_dest
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_string();

    Ok(SessionZipExportResult {
        destination_path: resolved_dest.to_string_lossy().to_string(),
        file_name,
        file_size,
        included_audio,
        included_transcript,
        included_minutes_count,
    })
}

#[tauri::command]
pub async fn export_session_zip(
    app: AppHandle,
    id: String,
    version_index: Option<usize>,
    dialog_title: Option<String>,
) -> Result<Option<SessionZipExportResult>, String> {
    validate_id(&id)?;
    let dir = sessions_dir(&app)?;
    let plan = prepare_session_zip_plan(&dir, &id, version_index)?;
    let suggested_name = sanitize_export_filename(plan.title.as_deref(), &id, "zip");
    let prompt_title = dialog_title
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Export record (.zip)")
        .to_string();

    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_title(&prompt_title)
        .set_file_name(&suggested_name)
        .add_filter("ZIP Archive", &["zip"])
        .save_file(move |file| {
            let _ = tx.send(file);
        });

    let Some(file_path) = rx.await.map_err(|e| e.to_string())? else {
        return Ok(None);
    };
    let dest_path = file_path
        .into_path()
        .map_err(|e| format!("Invalid export destination: {}", e))?;

    let result = tokio::task::spawn_blocking(move || {
        export_session_zip_to_path(&dir, &id, version_index, &dest_path)
    })
    .await
    .map_err(|e| e.to_string())??;

    Ok(Some(result))
}

#[derive(Deserialize)]
struct GeminiTranscriptSegment {
    #[serde(default)]
    start_sec: Option<f64>,
    #[serde(default)]
    text: String,
    #[serde(default)]
    translation: String,
    #[serde(default)]
    src: String,
    #[serde(default)]
    tgt: String,
}

#[derive(Deserialize)]
struct GeminiTranscriptPayload {
    segments: Vec<GeminiTranscriptSegment>,
}

fn gemini_error(status: reqwest::StatusCode, body: String) -> String {
    let detail = serde_json::from_str::<Value>(&body)
        .ok()
        .and_then(|value| {
            value
                .get("error")?
                .get("message")?
                .as_str()
                .map(str::to_string)
        })
        .unwrap_or(body);
    format!(
        "Gemini API error ({}): {}",
        status,
        detail.chars().take(500).collect::<String>()
    )
}

fn gemini_transport_error(error: &reqwest::Error) -> String {
    let kind = if error.is_timeout() {
        "timeout kết nối hoặc phản hồi"
    } else if error.is_connect() {
        "không thể kết nối tới Gemini"
    } else {
        "lỗi mạng"
    };
    let mut detail = error.to_string();
    let mut source = std::error::Error::source(error);
    while let Some(err) = source {
        let source_detail = err.to_string();
        if !source_detail.is_empty() && !detail.contains(&source_detail) {
            detail.push_str(": ");
            detail.push_str(&source_detail);
        }
        source = std::error::Error::source(err);
    }
    // reqwest includes the full URL in some transport errors. Never surface the
    // Gemini API key in the UI or logs, even when the request itself failed.
    if let Some(query_start) = detail.find("?key=") {
        let value_start = query_start + "?key=".len();
        let value_end = detail[value_start..]
            .find(|ch: char| [')', '&', ' '].contains(&ch))
            .map(|offset| value_start + offset)
            .unwrap_or(detail.len());
        detail.replace_range(value_start..value_end, "[REDACTED]");
    }
    format!(
        "{} ({})",
        kind,
        detail.chars().take(500).collect::<String>()
    )
}

fn emit_audio_transcript_progress(
    app: &AppHandle,
    id: &str,
    stage: &str,
    message: &str,
    percent: u8,
) {
    let _ = app.emit(
        "audio-transcript-progress",
        serde_json::json!({
            "id": id,
            "stage": stage,
            "message": message,
            "percent": percent,
        }),
    );
}

const AUDIO_CHUNK_SECONDS: u64 = 10 * 60;
const AUDIO_CHUNK_THRESHOLD_SECONDS: u64 = 15 * 60;
const GEMINI_AUDIO_GENERATION_MAX_ATTEMPTS: u32 = 4;
// Prefer stable Lite models for Free Tier audio transcription. They support
// audio input and structured text output, but are designed for higher
// throughput than the heavier Flash model. Keep exact stable model IDs ahead
// of the moving `latest` aliases and never include retired preview models.
const GEMINI_AUDIO_TRANSCRIPT_MODELS: &[&str] = &[
    "gemini-3.5-flash-lite",
    "gemini-3.1-flash-lite",
    "gemini-2.5-flash-lite",
    "gemini-3.5-flash",
];
// A Gemini Live WebSocket connection is limited to roughly ten minutes.
// Eight-minute parts leave time for setup and the final transcript drain.
const GEMINI_LIVE_CHUNK_SECONDS: u64 = 8 * 60;
const GEMINI_LIVE_CHUNK_THRESHOLD_SECONDS: u64 = GEMINI_LIVE_CHUNK_SECONDS;
// Gemini Transcribe 1 raises the Free Tier ceiling to 100,000 TPM (vs ~10,000
// input tokens on 3.5) and supports up to 15 minutes per request with speaker
// diarization enabled (or 8 hours without diarization). 10-minute chunks keep
// diarization active while reducing upload/request count by 5x.
const GEMINI_TRANSCRIBE_MODELS: &[&str] = &["gemini-transcribe-1", "gemini-3.5-transcribe"];
const GEMINI_TRANSCRIBE_TRANSLATE_MODELS: &[&str] = &[
    "gemini-4-hydrogen",
    "gemini-3.1-flash-lite",
    "gemini-3.5-flash-lite",
    "gemini-2.5-flash-lite",
    "gemini-3.8-flash",
    "gemini-3.5-flash",
    "gemini-flash-latest",
];
const GEMINI_TRANSCRIBE_CHUNK_SECONDS: u64 = 10 * 60;
const GEMINI_TRANSCRIBE_CHUNK_THRESHOLD_SECONDS: u64 = 12 * 60;
const GEMINI_TRANSCRIBE_MAX_RETRY_WAIT_SECS: u64 = 65;
// Free Tier quotas are shared by every request in the project. Sending two
// ten-minute audio chunks at once creates a burst of audio tokens and makes a
// temporary 429/503 much more likely, so process chunks one at a time.
const GEMINI_FILE_CHUNK_CONCURRENCY: usize = 1;

struct AudioChunkWorkspace(PathBuf);

impl Drop for AudioChunkWorkspace {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn find_audio_tool(name: &str) -> Option<String> {
    let candidates = match name {
        "ffmpeg" => [
            "/opt/homebrew/bin/ffmpeg",
            "/usr/local/bin/ffmpeg",
            "ffmpeg",
        ],
        "ffprobe" => [
            "/opt/homebrew/bin/ffprobe",
            "/usr/local/bin/ffprobe",
            "ffprobe",
        ],
        _ => return None,
    };
    candidates
        .iter()
        .find(|candidate| candidate.starts_with('/') && Path::new(candidate).is_file())
        .or_else(|| {
            candidates
                .iter()
                .find(|candidate| !candidate.starts_with('/'))
        })
        .map(|candidate| (*candidate).to_string())
}

fn decode_audio_to_live_pcm(path: &Path) -> Result<Vec<u8>, String> {
    let ffmpeg = find_audio_tool("ffmpeg").ok_or_else(|| {
        "ffmpeg is required to stream recorded audio through Gemini Live Translate".to_string()
    })?;
    let output = Command::new(ffmpeg)
        .args(["-hide_banner", "-loglevel", "error", "-i"])
        .arg(path)
        .args([
            "-vn",
            "-map",
            "0:a:0",
            "-ac",
            "1",
            "-ar",
            "16000",
            "-c:a",
            "pcm_s16le",
            "-f",
            "s16le",
            "pipe:1",
        ])
        .output()
        .map_err(|error| {
            format!(
                "Could not decode audio for Gemini Live Translate: {}",
                error
            )
        })?;
    if !output.status.success() {
        return Err(format!(
            "Could not decode audio for Gemini Live Translate: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    if output.stdout.is_empty() {
        return Err("The decoded audio is empty".into());
    }
    Ok(output.stdout)
}

fn normalized_import_text(text: &str) -> String {
    text.chars()
        .filter(|ch| {
            !ch.is_whitespace()
                && !ch.is_ascii_punctuation()
                && !"。！？、，.!?, \t\r\n".contains(*ch)
        })
        .flat_map(char::to_lowercase)
        .collect()
}

fn probe_wav_duration(path: &Path) -> Option<f64> {
    // Saved Meet Minder recordings use a canonical PCM WAV header. Keep this
    // fallback independent of ffprobe so a long WAV can never silently fall
    // through to a full-file Gemini upload when ffprobe is unavailable.
    let mut file = fs::File::open(path).ok()?;
    let mut header = [0u8; 44];
    file.read_exact(&mut header).ok()?;
    if &header[0..4] != b"RIFF"
        || &header[8..12] != b"WAVE"
        || &header[12..16] != b"fmt "
        || &header[36..40] != b"data"
    {
        return None;
    }
    let sample_rate = u32::from_le_bytes(header[24..28].try_into().ok()?) as f64;
    let block_align = u16::from_le_bytes(header[32..34].try_into().ok()?) as f64;
    let data_bytes = u32::from_le_bytes(header[40..44].try_into().ok()?) as f64;
    if sample_rate <= 0.0 || block_align <= 0.0 || data_bytes <= 0.0 {
        return None;
    }
    Some(data_bytes / block_align / sample_rate)
}

fn probe_audio_duration(path: &Path) -> Option<f64> {
    if let Some(ffprobe) = find_audio_tool("ffprobe") {
        if let Ok(output) = Command::new(ffprobe)
            .args([
                "-v",
                "error",
                "-show_entries",
                "format=duration",
                "-of",
                "default=noprint_wrappers=1:nokey=1",
            ])
            .arg(path)
            .output()
        {
            if output.status.success() {
                if let Some(duration) = String::from_utf8_lossy(&output.stdout)
                    .trim()
                    .parse::<f64>()
                    .ok()
                    .filter(|duration| duration.is_finite() && *duration > 0.0)
                {
                    return Some(duration);
                }
            }
        }
    }
    probe_wav_duration(path)
}

fn required_audio_duration(path: &Path) -> Result<f64, String> {
    probe_audio_duration(path).ok_or_else(|| {
        "Không thể xác định thời lượng file ghi âm để chia nhỏ an toàn. Hãy cài ffmpeg/ffprobe hoặc chọn Local MLX.".into()
    })
}

fn create_audio_chunks(
    source_path: &Path,
    duration_sec: f64,
    id: &str,
) -> Result<(AudioChunkWorkspace, Vec<(PathBuf, u64, u64)>), String> {
    create_audio_chunks_with_size(source_path, duration_sec, id, AUDIO_CHUNK_SECONDS)
}

fn create_audio_chunks_with_size(
    source_path: &Path,
    duration_sec: f64,
    id: &str,
    chunk_seconds: u64,
) -> Result<(AudioChunkWorkspace, Vec<(PathBuf, u64, u64)>), String> {
    if chunk_seconds == 0 {
        return Err("Audio chunk size must be greater than zero".into());
    }
    let ffmpeg = find_audio_tool("ffmpeg")
        .ok_or("File ghi âm dài cần ffmpeg để chia thành nhiều phần, nhưng máy chưa có ffmpeg")?;
    let workspace_path = std::env::temp_dir().join(format!("meet-minder-audio-{}", id));
    fs::create_dir_all(&workspace_path)
        .map_err(|e| format!("Không thể tạo thư mục tạm để chia audio: {}", e))?;
    let workspace = AudioChunkWorkspace(workspace_path.clone());
    let duration = duration_sec.ceil() as u64;
    let mut chunks = Vec::new();

    for start_sec in (0..duration).step_by(chunk_seconds as usize) {
        let length_sec = (duration - start_sec).min(chunk_seconds);
        let chunk_path = workspace_path.join(format!("chunk-{:05}.wav", chunks.len() + 1));
        let output = Command::new(&ffmpeg)
            .args(["-hide_banner", "-loglevel", "error", "-y"])
            // Seek at the input level. Placing -ss after -i makes ffmpeg
            // decode the recording from the beginning for every chunk, which
            // turns a long recording into an effectively quadratic operation.
            .args(["-ss", &start_sec.to_string()])
            .arg("-i")
            .arg(source_path)
            .args(["-t", &length_sec.to_string()])
            .args([
                "-map",
                "0:a:0",
                "-ac",
                "1",
                "-ar",
                "16000",
                "-c:a",
                "pcm_s16le",
            ])
            .arg(&chunk_path)
            .output()
            .map_err(|e| format!("Không thể chạy ffmpeg để chia audio: {}", e))?;
        if !output.status.success() {
            let detail = String::from_utf8_lossy(&output.stderr).trim().to_string();
            return Err(format!(
                "Không thể chia file ghi âm thành các phần{}",
                if detail.is_empty() {
                    String::new()
                } else {
                    format!(": {}", detail)
                }
            ));
        }
        let chunk_size = fs::metadata(&chunk_path)
            .map_err(|e| format!("Không thể đọc phần audio đã chia: {}", e))?
            .len();
        if chunk_size <= 44 {
            return Err(format!("Phần audio {} bị rỗng", chunks.len() + 1));
        }
        chunks.push((chunk_path, start_sec, length_sec));
    }

    Ok((workspace, chunks))
}

struct GeminiUploadedAudio {
    file_name: String,
    file_uri: String,
}

async fn upload_gemini_audio_file(
    client: &reqwest::Client,
    api_key: &str,
    path: &Path,
    mime_type: &str,
    display_name: &str,
) -> Result<GeminiUploadedAudio, String> {
    let audio_size = fs::metadata(path)
        .map_err(|e| format!("Read audio chunk metadata failed: {}", e))?
        .len();
    let upload_start =
        start_gemini_audio_upload(client, api_key, audio_size, mime_type, display_name)
            .await
            .map_err(|error| format!("Start Gemini audio upload failed: {}", error))?;
    if !upload_start.status().is_success() {
        let status = upload_start.status();
        return Err(gemini_error(
            status,
            upload_start.text().await.unwrap_or_default(),
        ));
    }
    let upload_url = upload_start
        .headers()
        .get("x-goog-upload-url")
        .and_then(|value| value.to_str().ok())
        .map(str::to_string)
        .ok_or("Gemini did not provide an upload URL")?;
    let upload_file = tokio::fs::File::open(path)
        .await
        .map_err(|e| format!("Open audio chunk for upload failed: {}", e))?;
    let upload_finish = client
        .post(&upload_url)
        .header("X-Goog-Upload-Offset", "0")
        .header("X-Goog-Upload-Command", "upload, finalize")
        .header("Content-Type", mime_type)
        .header("Content-Length", audio_size.to_string())
        .body(upload_file)
        .send()
        .await
        .map_err(|e| {
            format!(
                "Upload audio to Gemini failed: {}",
                gemini_transport_error(&e)
            )
        })?;
    if !upload_finish.status().is_success() {
        let status = upload_finish.status();
        return Err(gemini_error(
            status,
            upload_finish.text().await.unwrap_or_default(),
        ));
    }
    let mut file: Value = upload_finish
        .json()
        .await
        .map_err(|e| format!("Read Gemini upload response failed: {}", e))?;
    let file_name = file
        .get("file")
        .and_then(|f| f.get("name"))
        .and_then(Value::as_str)
        .ok_or("Gemini upload response has no file name")?
        .to_string();

    for _ in 0..120 {
        let state = file
            .get("file")
            .and_then(|f| f.get("state"))
            .and_then(Value::as_str)
            .unwrap_or("ACTIVE");
        if state == "ACTIVE" {
            break;
        }
        if state == "FAILED" {
            return Err("Gemini could not process this audio recording".into());
        }
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        let poll = client
            .get(format!(
                "https://generativelanguage.googleapis.com/v1beta/{}",
                file_name
            ))
            .query(&[("key", api_key.trim())])
            .send()
            .await
            .map_err(|e| {
                format!(
                    "Check Gemini audio upload failed: {}",
                    gemini_transport_error(&e)
                )
            })?;
        if !poll.status().is_success() {
            let status = poll.status();
            return Err(gemini_error(status, poll.text().await.unwrap_or_default()));
        }
        file = poll
            .json()
            .await
            .map_err(|e| format!("Read Gemini file status failed: {}", e))?;
        if file.get("state").is_some() {
            file = serde_json::json!({ "file": file });
        }
    }

    let file_uri = file
        .get("file")
        .and_then(|f| f.get("uri"))
        .and_then(Value::as_str)
        .ok_or("Gemini upload response has no file URI")?
        .to_string();
    Ok(GeminiUploadedAudio {
        file_name,
        file_uri,
    })
}

async fn generate_gemini_audio_transcript(
    client: &reqwest::Client,
    api_key: &str,
    mime_type: &str,
    file_uri: &str,
    prompt: &str,
    cancel_flag: &std::sync::Arc<std::sync::atomic::AtomicBool>,
) -> Result<String, String> {
    let mut last_error = None;
    'models: for model in GEMINI_AUDIO_TRANSCRIPT_MODELS {
        for attempt in 0..GEMINI_AUDIO_GENERATION_MAX_ATTEMPTS {
            if cancel_flag.load(std::sync::atomic::Ordering::SeqCst) {
                return Err("Quá trình xử lý audio đã bị hủy".into());
            }
            let response = client
                .post(format!(
                    "https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent",
                    model
                ))
                .query(&[("key", api_key.trim())])
                .json(&serde_json::json!({
                    "contents": [{ "parts": [
                        { "text": prompt },
                        { "fileData": { "mimeType": mime_type, "fileUri": file_uri } }
                    ] }],
                    "generationConfig": {
                        "temperature": 0.1,
                        "maxOutputTokens": 65536,
                        "responseMimeType": "application/json"
                    }
                }))
                .send()
                .await;
            match response {
                Ok(response) if response.status().is_success() => {
                    let body: Value = match response.json().await {
                        Ok(body) => body,
                        Err(error) => {
                            last_error = Some(format!("Read Gemini transcript failed: {}", error));
                            if attempt + 1 == GEMINI_AUDIO_GENERATION_MAX_ATTEMPTS {
                                break;
                            }
                            tokio::time::sleep(retry_delay(attempt)).await;
                            continue;
                        }
                    };
                    let candidate = body
                        .get("candidates")
                        .and_then(Value::as_array)
                        .and_then(|candidates| candidates.first());
                    if candidate
                        .and_then(|value| value.get("finishReason"))
                        .and_then(Value::as_str)
                        == Some("MAX_TOKENS")
                    {
                        last_error = Some(
                            "Gemini đã cắt transcript vì vượt giới hạn output của một phần audio"
                                .to_string(),
                        );
                        continue 'models;
                    }
                    if let Some(text) = extract_gemini_candidate_text(&body) {
                        // Do not treat an HTTP 200 as a valid transcript. A
                        // model can still return truncated/malformed JSON;
                        // retry that response while the same uploaded file is
                        // available instead of failing later during parsing.
                        if parse_gemini_transcript(&text).is_ok() {
                            return Ok(text);
                        }
                        last_error = Some(
                            "Gemini returned malformed transcript JSON; retrying the same audio part"
                                .to_string(),
                        );
                        if attempt + 1 == GEMINI_AUDIO_GENERATION_MAX_ATTEMPTS {
                            break;
                        }
                        tokio::time::sleep(retry_delay(attempt)).await;
                        continue;
                    }
                    last_error = Some("Gemini returned an empty transcript".to_string());
                    continue 'models;
                }
                Ok(response) => {
                    let status = response.status();
                    let body = response.text().await.unwrap_or_default();
                    let message = gemini_quota_aware_error(status, &body);
                    last_error = Some(format!("{}: {}", model, message));
                    if is_hard_free_tier_input_quota(status, &body) {
                        // Free Tier quotas are model-specific. Do not hammer
                        // the same exhausted model, but do try the next stable
                        // free model before failing the whole audio part.
                        continue 'models;
                    }
                    if !should_retry_gemini_audio_generation(status, &body, attempt) {
                        break;
                    }
                }
                Err(error) => {
                    last_error = Some(format!(
                        "Call Gemini transcription failed: {}",
                        gemini_transport_error(&error)
                    ));
                    if attempt + 1 == GEMINI_AUDIO_GENERATION_MAX_ATTEMPTS {
                        break;
                    }
                }
            }
            tokio::time::sleep(retry_delay(attempt)).await;
        }
    }
    Err(last_error.unwrap_or_else(|| "Gemini transcription failed".into()))
}

async fn start_gemini_audio_upload(
    client: &reqwest::Client,
    api_key: &str,
    audio_size: u64,
    mime_type: &str,
    display_name: &str,
) -> Result<reqwest::Response, String> {
    let endpoint = "https://generativelanguage.googleapis.com/upload/v1beta/files";
    let body = serde_json::json!({
        "file": { "display_name": display_name }
    })
    .to_string();
    let mut last_error = None;

    for attempt in 0..3 {
        let response = client
            .post(endpoint)
            .query(&[("key", api_key.trim())])
            .header("X-Goog-Upload-Protocol", "resumable")
            .header("X-Goog-Upload-Command", "start")
            .header(
                "X-Goog-Upload-Header-Content-Length",
                audio_size.to_string(),
            )
            .header("X-Goog-Upload-Header-Content-Type", mime_type)
            .header("Content-Type", "application/json")
            .body(body.clone())
            .send()
            .await;

        match response {
            Ok(response) if !response.status().is_server_error() => return Ok(response),
            Ok(response) => {
                let status = response.status();
                let body = response.text().await.unwrap_or_default();
                last_error = Some(gemini_error(status, body));
            }
            Err(error) => {
                last_error = Some(gemini_transport_error(&error));
            }
        }

        if attempt < 2 {
            tokio::time::sleep(std::time::Duration::from_secs(2_u64.pow(attempt))).await;
        }
    }

    Err(last_error.unwrap_or_else(|| "Gemini không phản hồi".to_string()))
}

fn transcript_timestamp(seconds: f64) -> String {
    let total = seconds.max(0.0).round() as u64;
    format!(
        "{:02}:{:02}:{:02}",
        total / 3600,
        (total % 3600) / 60,
        total % 60
    )
}

fn timestamp_seconds(timestamp: &str) -> Option<u64> {
    let parts: Vec<&str> = timestamp.split(':').collect();
    if parts.len() == 2 {
        let min = parts[0].trim().parse::<f64>().ok()?;
        let sec = parts[1].trim().parse::<f64>().ok()?;
        return Some((min * 60.0 + sec).round() as u64);
    }
    if parts.len() == 3 {
        let hr = parts[0].trim().parse::<f64>().ok()?;
        let min = parts[1].trim().parse::<f64>().ok()?;
        let sec = parts[2].trim().parse::<f64>().ok()?;
        return Some((hr * 3600.0 + min * 60.0 + sec).round() as u64);
    }
    None
}

fn normalize_chunk_timestamps(segments: &mut [Segment], chunk_start_sec: u64) {
    if chunk_start_sec == 0 || segments.is_empty() {
        return;
    }
    let first_sec = segments
        .first()
        .and_then(|segment| timestamp_seconds(&segment.ts));
    // The prompt asks for absolute timestamps. If the model still returned
    // timestamps relative to the chunk, add the chunk offset before merging.
    // A relative timestamp can be near the end of its chunk. Compare with the
    // actual chunk offset instead of half of it so late speech is not left
    // incorrectly anchored near the beginning of a long recording.
    if first_sec.is_some_and(|seconds| seconds < chunk_start_sec) {
        for segment in segments {
            if let Some(seconds) = timestamp_seconds(&segment.ts) {
                segment.ts = transcript_timestamp((seconds + chunk_start_sec) as f64);
            }
        }
    }
}

fn try_repair_truncated_json(text: &str) -> Option<String> {
    let mut in_str = false;
    let mut escape = false;
    let mut last_valid_brace_end = None;

    for (idx, ch) in text.char_indices() {
        if escape {
            escape = false;
            continue;
        }
        if ch == '\\' && in_str {
            escape = true;
            continue;
        }
        if ch == '"' {
            in_str = !in_str;
            continue;
        }
        if !in_str && ch == '}' {
            last_valid_brace_end = Some(idx + ch.len_utf8());
        }
    }

    let end_idx = last_valid_brace_end?;
    let candidate = &text[..end_idx];

    let mut open_curlies = 0i32;
    let mut open_squares = 0i32;
    in_str = false;
    escape = false;

    for ch in candidate.chars() {
        if escape {
            escape = false;
            continue;
        }
        if ch == '\\' && in_str {
            escape = true;
            continue;
        }
        if ch == '"' {
            in_str = !in_str;
            continue;
        }
        if !in_str {
            match ch {
                '{' => open_curlies += 1,
                '}' => open_curlies -= 1,
                '[' => open_squares += 1,
                ']' => open_squares -= 1,
                _ => {}
            }
        }
    }

    if open_curlies < 0 || open_squares < 0 {
        return None;
    }

    let mut repaired = candidate.to_string();
    for _ in 0..open_squares {
        repaired.push(']');
    }
    for _ in 0..open_curlies {
        repaired.push('}');
    }
    Some(repaired)
}

fn clean_gemini_json(text: &str) -> &str {
    let mut s = text.trim();
    if let Some(rest) = s.strip_prefix("```json") {
        s = rest.trim();
    } else if let Some(rest) = s.strip_prefix("```") {
        s = rest.trim();
    }
    if let Some(rest) = s.strip_suffix("```") {
        s = rest.trim();
    }
    s
}

fn extract_json_f64_field(chunk: &str, field: &str) -> Option<f64> {
    let key = format!("\"{}\"", field);
    let pos = chunk.find(&key)?;
    let after_key = chunk[pos + key.len()..].trim_start();
    let after_colon = after_key.strip_prefix(':')?.trim_start();
    let end_idx = after_colon
        .find(|c: char| !c.is_ascii_digit() && c != '.')
        .unwrap_or(after_colon.len());
    after_colon[..end_idx].parse::<f64>().ok()
}

fn extract_json_string_field(chunk: &str, fields: &[&str]) -> String {
    for f in fields {
        let key = format!("\"{}\"", f);
        if let Some(pos) = chunk.find(&key) {
            let after_key = chunk[pos + key.len()..].trim_start();
            if let Some(after_colon) = after_key.strip_prefix(':') {
                let after_colon = after_colon.trim_start();
                if let Some(content) = after_colon.strip_prefix('"') {
                    // Search for `",` followed by optional whitespace and `"` (next field)
                    let mut end_idx = None;
                    let mut search_from = 0;
                    while let Some(comma_pos) = content[search_from..].find("\",") {
                        let actual_pos = search_from + comma_pos;
                        let after_comma = content[actual_pos + 2..].trim_start();
                        if after_comma.starts_with('"') {
                            end_idx = Some(actual_pos);
                            break;
                        }
                        search_from = actual_pos + 1;
                    }

                    // If not found, it is the last field before `}`
                    if end_idx.is_none() {
                        end_idx = content.rfind('"');
                    }

                    if let Some(idx) = end_idx {
                        let raw = &content[..idx];
                        return raw
                            .replace("\\\"", "\"")
                            .replace("\\\\", "\\")
                            .trim()
                            .to_string();
                    }

                    // The model may stop in the middle of the final JSON
                    // string. Preserve the text collected so far; the caller
                    // will close the surrounding object/array conceptually by
                    // returning the recovered segment.
                    let raw = content
                        .trim_end_matches(|ch: char| ch == '}' || ch == ']')
                        .trim();
                    if !raw.is_empty() {
                        return raw
                            .replace("\\\"", "\"")
                            .replace("\\\\", "\\")
                            .trim()
                            .to_string();
                    }
                }
            }
        }
    }
    String::new()
}

fn has_unterminated_json_string(text: &str) -> bool {
    // Inspect only the last transcript field. Earlier fields can contain
    // unescaped quotes in model output, which would make a whole-document
    // quote counter unreliable.
    let Some(field_start) = ["\"translation\"", "\"text\"", "\"tgt\"", "\"src\""]
        .iter()
        .filter_map(|field| text.rfind(field))
        .max()
    else {
        return false;
    };
    let Some(after_field) = text[field_start..].split_once(':').map(|(_, value)| value) else {
        return false;
    };
    let after_field = after_field.trim_start();
    let Some(value) = after_field.strip_prefix('"') else {
        return false;
    };
    let mut in_str = true;
    let mut escaped = false;
    for ch in value.chars() {
        if escaped {
            escaped = false;
            continue;
        }
        if ch == '\\' && in_str {
            escaped = true;
            continue;
        }
        if ch == '"' {
            in_str = !in_str;
            if !in_str {
                return false;
            }
        }
    }
    in_str
}

fn extract_segments_fallback(text: &str) -> Vec<Segment> {
    let mut segments = Vec::new();
    let mut i = 0;
    let n = text.len();

    while i < n {
        let end = match text[i..].find('}') {
            Some(pos) => i + pos,
            // Keep an unterminated final object in the scan. This is the
            // common shape when MAX_TOKENS cuts a long `text` value halfway
            // through a sentence. Use `n` (an exclusive byte boundary), not
            // `n - 1`, because the final UTF-8 character may be multibyte.
            None => n,
        };
        let chunk_end = if end < n { end + 1 } else { n };

        let start = match text[i..chunk_end].rfind('{') {
            Some(pos) => i + pos,
            None => {
                if end >= n {
                    break;
                }
                i = end + 1;
                continue;
            }
        };

        let chunk = &text[start..chunk_end];
        if end >= n && !has_unterminated_json_string(chunk) {
            // A final object that only lacks its closing brace is not enough
            // evidence that the model finished that segment. Keep the legacy
            // behavior and salvage only a value visibly cut inside a string.
            break;
        }
        let has_text = [
            "\"text\"",
            "\"src\"",
            "\"original_text\"",
            "\"source_text\"",
            "\"source\"",
            "\"transcript\"",
            "\"content\"",
        ]
        .iter()
        .any(|key| chunk.contains(key));
        let has_meta = [
            "\"start_sec\"",
            "\"start_seconds\"",
            "\"startSec\"",
            "\"startSeconds\"",
            "\"start\"",
            "\"timestamp\"",
            "\"start_time\"",
            "\"startTime\"",
            "\"translation\"",
            "\"tgt\"",
            "\"translated_text\"",
            "\"target_text\"",
            "\"target\"",
            "\"translated\"",
        ]
        .iter()
        .any(|key| chunk.contains(key));

        if has_text && has_meta {
            if let Ok(item) = serde_json::from_str::<GeminiTranscriptSegment>(chunk) {
                let src = if item.text.trim().is_empty() {
                    item.src.trim().to_string()
                } else {
                    item.text.trim().to_string()
                };
                let tgt = if item.translation.trim().is_empty() {
                    item.tgt.trim().to_string()
                } else {
                    item.translation.trim().to_string()
                };
                if !src.is_empty() {
                    let sec = item.start_sec.unwrap_or(segments.len() as f64 * 5.0);
                    segments.push(Segment {
                        ts: transcript_timestamp(sec),
                        src,
                        tgt,
                        speaker: None,
                    });
                }
            } else {
                let sec = [
                    "start_sec",
                    "start_seconds",
                    "startSec",
                    "startSeconds",
                    "start",
                    "timestamp",
                    "start_time",
                    "startTime",
                ]
                .iter()
                .find_map(|field| extract_json_f64_field(chunk, field))
                .unwrap_or(segments.len() as f64 * 5.0);
                let src = extract_json_string_field(
                    chunk,
                    &[
                        "text",
                        "src",
                        "original_text",
                        "source_text",
                        "source",
                        "transcript",
                        "content",
                    ],
                );
                let tgt = extract_json_string_field(
                    chunk,
                    &[
                        "translation",
                        "tgt",
                        "translated_text",
                        "target_text",
                        "target",
                        "translated",
                    ],
                );
                if !src.is_empty() {
                    segments.push(Segment {
                        ts: transcript_timestamp(sec),
                        src,
                        tgt,
                        speaker: None,
                    });
                }
            }
        }

        if end >= n {
            break;
        }
        i = end + 1;
    }

    segments
}

#[allow(dead_code)]
fn extract_detected_language(text: &str) -> Option<String> {
    let key = "\"detected_language\"";
    let pos = text.find(key)?;
    let after_key = text[pos + key.len()..].trim_start();
    let after_colon = after_key.strip_prefix(':')?.trim_start();
    let content = after_colon.strip_prefix('"')?;
    let end_quote = content.find('"')?;
    Some(content[..end_quote].trim().to_string())
}

fn build_segments_from_raw(raw_items: Vec<GeminiTranscriptSegment>) -> Vec<Segment> {
    raw_items
        .into_iter()
        .enumerate()
        .filter_map(|(index, item)| {
            let src = if item.text.trim().is_empty() {
                item.src.trim().to_string()
            } else {
                item.text.trim().to_string()
            };
            let tgt = if item.translation.trim().is_empty() {
                item.tgt.trim().to_string()
            } else {
                item.translation.trim().to_string()
            };
            if src.is_empty() {
                return None;
            }
            Some(Segment {
                ts: transcript_timestamp(item.start_sec.unwrap_or(index as f64 * 5.0)),
                src,
                tgt,
                speaker: None,
            })
        })
        .collect()
}

fn value_string(value: &Value, keys: &[&str]) -> String {
    keys.iter()
        .find_map(|key| value.get(*key).and_then(Value::as_str))
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or_default()
        .to_string()
}

fn value_seconds(value: &Value, keys: &[&str]) -> Option<f64> {
    for key in keys {
        let Some(raw) = value.get(*key) else {
            continue;
        };
        if let Some(seconds) = raw.as_f64().filter(|value| value.is_finite()) {
            return Some(seconds.max(0.0));
        }
        if let Some(text) = raw.as_str() {
            if let Some(seconds) = parse_audio_offset_seconds(text) {
                return Some(seconds);
            }
        }
    }
    None
}

fn segment_from_value(value: &Value, index: usize) -> Option<Segment> {
    let src = value_string(
        value,
        &[
            "text",
            "src",
            "original_text",
            "source_text",
            "source",
            "transcript",
            "content",
            "original",
            "speech",
            "sentence",
            "dialogue",
            "utterance",
            "message",
        ],
    );
    if src.is_empty() {
        return None;
    }
    let tgt = value_string(
        value,
        &[
            "translation",
            "tgt",
            "translated_text",
            "target_text",
            "target",
            "translated",
            "meaning",
            "vietnamese",
            "english",
            "ja",
            "vi",
            "en",
        ],
    );
    let seconds = value_seconds(
        value,
        &[
            "start_sec",
            "start_seconds",
            "startSec",
            "startSeconds",
            "start",
            "timestamp",
            "start_time",
            "startTime",
            "time",
            "offset",
        ],
    )
    .unwrap_or(index as f64 * 5.0);
    Some(Segment {
        ts: transcript_timestamp(seconds),
        src,
        tgt,
        speaker: None,
    })
}

fn segments_from_value(value: &Value) -> Vec<Segment> {
    if let Some(array) = value.as_array() {
        return array
            .iter()
            .enumerate()
            .filter_map(|(index, item)| segment_from_value(item, index))
            .collect();
    }
    let Some(object) = value.as_object() else {
        return Vec::new();
    };

    for key in [
        "segments",
        "transcript_segments",
        "transcriptSegments",
        "transcript",
        "transcripts",
        "transcription",
        "transcriptions",
        "utterances",
        "items",
        "entries",
        "dialogue",
        "dialogues",
        "conversation",
        "conversations",
        "lines",
        "results",
        "data",
        "output",
    ] {
        if let Some(nested) = object.get(key) {
            let segments = segments_from_value(nested);
            if !segments.is_empty() {
                return segments;
            }
        }
    }
    segment_from_value(value, 0).into_iter().collect()
}

fn parse_gemini_json_value(text: &str) -> Option<Vec<Segment>> {
    let value = serde_json::from_str::<Value>(text).ok()?;
    let segments = if let Some(inner) = value.as_str() {
        serde_json::from_str::<Value>(inner)
            .ok()
            .map(|value| segments_from_value(&value))
            .unwrap_or_default()
    } else {
        segments_from_value(&value)
    };
    if !segments.is_empty() {
        return Some(segments);
    }
    // Accept valid JSON that explicitly contains an empty segments/transcript array
    let is_empty_segments_shape = value.as_array().is_some_and(|arr| arr.is_empty())
        || value
            .get("segments")
            .and_then(Value::as_array)
            .is_some_and(|arr| arr.is_empty())
        || value
            .get("transcript_segments")
            .and_then(Value::as_array)
            .is_some_and(|arr| arr.is_empty())
        || value
            .get("transcriptSegments")
            .and_then(Value::as_array)
            .is_some_and(|arr| arr.is_empty())
        || value
            .get("transcript")
            .and_then(Value::as_array)
            .is_some_and(|arr| arr.is_empty())
        || value
            .get("transcription")
            .and_then(Value::as_array)
            .is_some_and(|arr| arr.is_empty())
        || value
            .get("utterances")
            .and_then(Value::as_array)
            .is_some_and(|arr| arr.is_empty());
    if is_empty_segments_shape {
        return Some(Vec::new());
    }
    None
}

fn extract_gemini_candidate_text(body: &Value) -> Option<String> {
    body.get("candidates")
        .and_then(Value::as_array)
        .and_then(|candidates| candidates.first())
        .and_then(|candidate| candidate.get("content"))
        .and_then(|content| content.get("parts"))
        .and_then(Value::as_array)
        .map(|parts| {
            parts
                .iter()
                // Gemini 3.x may include reasoning parts alongside the final
                // answer. Only the non-thought part is the requested JSON.
                .filter(|part| part.get("thought").and_then(Value::as_bool) != Some(true))
                .filter_map(|part| part.get("text").and_then(Value::as_str))
                .collect::<String>()
        })
        .filter(|text| !text.trim().is_empty())
}

fn parse_plain_text_transcript(text: &str) -> Vec<Segment> {
    let normalized = text.trim().trim_matches('`').trim();
    if normalized.is_empty()
        || normalized.contains("\"segments\"")
        || normalized.contains("\"start_sec\"")
        || normalized.contains("\"translation\"")
        || normalized.contains('{')
        || normalized.contains('}')
    {
        return Vec::new();
    }

    let lines: Vec<String> = normalized
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .filter(|line| {
            let lower = line.to_lowercase();
            !lower.starts_with("here is")
                && !lower.starts_with("transcript:")
                && !lower.starts_with("i cannot")
                && !lower.starts_with("i'm unable")
        })
        .map(|line| {
            line.strip_prefix("- ")
                .or_else(|| line.strip_prefix("* "))
                .unwrap_or(line)
                .trim()
                .to_string()
        })
        .filter(|line| line.len() >= 2)
        .collect();

    lines
        .into_iter()
        .enumerate()
        .map(|(index, src)| Segment {
            ts: transcript_timestamp(index as f64 * 5.0),
            src,
            tgt: String::new(),
            speaker: None,
        })
        .collect()
}

fn parse_gemini_transcript(text: &str) -> Result<Vec<Segment>, String> {
    let trimmed = clean_gemini_json(text);

    // Gemini occasionally returns an equivalent JSON shape (a top-level array,
    // a `data`/`transcript` wrapper, or an escaped JSON string) even when the
    // prompt requests the canonical `segments` object. Accept those shapes
    // before falling back to the more expensive repair/scanner paths.
    if let Some(segs) = parse_gemini_json_value(trimmed) {
        return Ok(segs);
    }

    // Some responses contain a short prose prefix/suffix around the JSON.
    // Extract the obvious JSON envelope while keeping the original text for
    // the fallback scanner below.
    if (!trimmed.starts_with('{') || !trimmed.ends_with('}'))
        && (!trimmed.starts_with('[') || !trimmed.ends_with(']'))
    {
        for (open, close) in [('{', '}'), ('[', ']')] {
            if let (Some(start), Some(end)) = (trimmed.find(open), trimmed.rfind(close)) {
                if start < end {
                    if let Some(segs) = parse_gemini_json_value(&trimmed[start..=end]) {
                        if !segs.is_empty() {
                            return Ok(segs);
                        }
                    }
                }
            }
        }
    }

    // Tier 1: Direct serde parsing
    if let Ok(payload) = serde_json::from_str::<GeminiTranscriptPayload>(trimmed) {
        return Ok(build_segments_from_raw(payload.segments));
    }

    // Tier 2: Repaired JSON parsing
    if let Some(repaired) = try_repair_truncated_json(trimmed) {
        if let Ok(payload) = serde_json::from_str::<GeminiTranscriptPayload>(&repaired) {
            let segs = build_segments_from_raw(payload.segments);
            if !segs.is_empty() {
                eprintln!(
                    "[session_store] Warning: salvaged {} segments from repaired Gemini transcript",
                    segs.len()
                );
                return Ok(segs);
            }
        }
    }

    // Tier 3: Chunk-by-chunk fallback extraction (handles unescaped quotes & broken tokens)
    let segs = extract_segments_fallback(trimmed);
    if !segs.is_empty() {
        eprintln!(
            "[session_store] Warning: extracted {} segments via fallback scanner",
            segs.len()
        );
        return Ok(segs);
    }

    // If the model ignored the JSON response format, preserve the spoken text
    // instead of failing the whole re-transcription. This is deliberately
    // conservative and refuses JSON-looking or refusal/error responses.
    let plain = parse_plain_text_transcript(trimmed);
    if !plain.is_empty() {
        eprintln!(
            "[session_store] Warning: Gemini returned plain text; salvaged {} segments",
            plain.len()
        );
        return Ok(plain);
    }

    eprintln!(
        "[session_store] Failed to parse Gemini transcript. Raw output (first 500 chars):\n{}",
        trimmed.chars().take(500).collect::<String>()
    );
    let sample: String = trimmed.chars().take(80).collect();
    Err(format!(
        "Gemini returned an invalid transcript: {}",
        if sample.is_empty() {
            "(empty output)"
        } else {
            &sample
        }
    ))
}

static RETRANSCRIBE_CANCEL_MAP: std::sync::LazyLock<
    std::sync::Mutex<
        std::collections::HashMap<String, std::sync::Arc<std::sync::atomic::AtomicBool>>,
    >,
> = std::sync::LazyLock::new(|| std::sync::Mutex::new(std::collections::HashMap::new()));

struct RetranscribeGuard(String);
impl Drop for RetranscribeGuard {
    fn drop(&mut self) {
        if let Ok(mut map) = RETRANSCRIBE_CANCEL_MAP.lock() {
            map.remove(&self.0);
        }
    }
}

/// Signal cancellation for an ongoing re-transcription process.
#[tauri::command]
pub fn cancel_retranscribe_session(id: String) -> Result<bool, String> {
    validate_id(&id)?;
    let map = RETRANSCRIBE_CANCEL_MAP.lock().map_err(|e| e.to_string())?;
    if let Some(flag) = map.get(&id) {
        flag.store(true, std::sync::atomic::Ordering::SeqCst);
        Ok(true)
    } else {
        Ok(false)
    }
}

/// Route saved audio through the currently selected translation engine.
#[tauri::command]
pub async fn retranscribe_session(
    app: AppHandle,
    id: String,
    api_key: String,
    translation_engine: String,
    source_lang: Option<String>,
    target_lang: Option<String>,
) -> Result<SessionReadResult, String> {
    match translation_engine.trim() {
        "local" | "local_mlx" => {
            retranscribe_session_with_local_mlx(app, id, source_lang, target_lang).await
        }
        "gemini" | "gemini_live_translate" | "gemini_transcribe" | "" => {
            retranscribe_session_with_gemini_transcribe(app, id, api_key, source_lang, target_lang)
                .await
        }
        "openai" => {
            retranscribe_session_with_openai(app, id, api_key, source_lang, target_lang).await
        }
        "soniox" => {
            retranscribe_session_with_soniox(app, id, api_key, source_lang, target_lang).await
        }
        "qwen" => retranscribe_session_with_qwen(app, id, api_key, source_lang, target_lang).await,
        other => Err(format!("Unsupported translation engine: {}", other)),
    }
}

fn register_retranscribe_cancel(
    id: &str,
) -> Result<
    (
        std::sync::Arc<std::sync::atomic::AtomicBool>,
        RetranscribeGuard,
    ),
    String,
> {
    let cancel_flag = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let mut map = RETRANSCRIBE_CANCEL_MAP.lock().map_err(|e| e.to_string())?;
    map.insert(id.to_string(), cancel_flag.clone());
    Ok((cancel_flag, RetranscribeGuard(id.to_string())))
}

fn load_retranscribe_context(
    app: &AppHandle,
    id: &str,
    source_lang: Option<String>,
    target_lang: Option<String>,
) -> Result<(PathBuf, PathBuf, PathBuf, &'static str, u64, SessionData), String> {
    validate_id(id)?;
    let dir = sessions_dir(app)?;
    let (md_path, json_path) = session_paths(&dir, id);
    let (_, existing_json_path) = session_paths_for_read(&dir, id);
    let (audio_path, mime_type) = find_session_audio(&dir, id)
        .ok_or_else(|| "This meeting does not have an audio recording".to_string())?;
    let audio_size = fs::metadata(&audio_path)
        .map_err(|e| format!("Read audio recording metadata failed: {}", e))?
        .len();
    if audio_size <= 44 {
        return Err("The audio recording is empty".into());
    }
    let json_str = fs::read_to_string(&existing_json_path)
        .map_err(|e| format!("Read session failed: {}", e))?;
    let mut data: SessionData =
        serde_json::from_str(&json_str).map_err(|e| format!("Parse session failed: {}", e))?;

    // Apply language edits only in memory. The previous transcript remains
    // untouched if upload, ASR, translation, or local MLX fails.
    if let Some(src) = source_lang {
        let src = src.trim().to_lowercase();
        if !src.is_empty() && src.len() <= 12 {
            data.source_lang = src;
        }
    }
    if let Some(tgt) = target_lang {
        let tgt = tgt.trim().to_lowercase();
        if !tgt.is_empty() && tgt.len() <= 12 {
            data.target_lang = tgt;
        }
    }

    Ok((md_path, json_path, audio_path, mime_type, audio_size, data))
}

fn retranscribe_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(45))
        .timeout(std::time::Duration::from_secs(1800))
        .build()
        .map_err(|error| format!("Could not create transcription client: {}", error))
}

fn retranscribe_parts(
    audio_path: &Path,
    duration_sec: f64,
    file_size: u64,
    id: &str,
    chunk_seconds: u64,
    max_bytes: u64,
) -> Result<(Option<AudioChunkWorkspace>, Vec<(PathBuf, u64, u64)>), String> {
    if duration_sec.ceil() as u64 <= chunk_seconds && file_size <= max_bytes {
        return Ok((
            None,
            vec![(audio_path.to_path_buf(), 0, duration_sec.ceil() as u64)],
        ));
    }
    let (workspace, parts) =
        create_audio_chunks_with_size(audio_path, duration_sec, id, chunk_seconds)?;
    Ok((Some(workspace), parts))
}

fn api_error(provider: &str, status: reqwest::StatusCode, body: &str) -> String {
    let message = serde_json::from_str::<Value>(body)
        .ok()
        .and_then(|value| {
            value
                .pointer("/error/message")
                .and_then(Value::as_str)
                .or_else(|| value.get("message").and_then(Value::as_str))
                .map(str::to_string)
        })
        .unwrap_or_else(|| body.to_string());
    format!(
        "{} API error ({}): {}",
        provider,
        status,
        message.chars().take(500).collect::<String>()
    )
}

async fn translate_transcript_segments_with_openai(
    client: &reqwest::Client,
    api_key: &str,
    source_lang: &str,
    target_lang: &str,
    segments: &mut [Segment],
    cancel_flag: &std::sync::Arc<std::sync::atomic::AtomicBool>,
) -> Result<(), String> {
    let source_name = language_name(source_lang);
    let target_name = language_name(target_lang);
    for start in (0..segments.len()).step_by(24) {
        if cancel_flag.load(std::sync::atomic::Ordering::SeqCst) {
            return Err("Quá trình Re-transcript đã bị hủy".into());
        }
        let end = (start + 24).min(segments.len());
        let items: Vec<Value> = segments[start..end]
            .iter()
            .map(|item| serde_json::json!({"source":item.src}))
            .collect();
        let response = client.post("https://api.openai.com/v1/chat/completions")
            .bearer_auth(api_key.trim())
            .json(&serde_json::json!({
                "model":"gpt-4o-mini", "temperature":0,
                "response_format":{"type":"json_object"},
                "messages":[
                    {"role":"system","content":format!("Translate every source item from {source_name} to {target_name}. Return only JSON {{\"translations\":[strings]}} in the same order and count. Preserve names and technical terms." )},
                    {"role":"user","content":serde_json::to_string(&items).unwrap_or_default()}
                ]
            })).send().await.map_err(|error| format!("OpenAI translation request failed: {}", error))?;
        let status = response.status();
        let body: Value = response
            .json()
            .await
            .map_err(|error| format!("Read OpenAI translation failed: {}", error))?;
        if !status.is_success() {
            return Err(api_error("OpenAI", status, &body.to_string()));
        }
        let content = body
            .pointer("/choices/0/message/content")
            .and_then(Value::as_str)
            .ok_or("OpenAI returned an empty translation")?;
        let parsed: Value = serde_json::from_str(content)
            .map_err(|error| format!("OpenAI returned invalid translations JSON: {}", error))?;
        let translations = parsed
            .get("translations")
            .and_then(Value::as_array)
            .ok_or("OpenAI translation response has no translations array")?;
        if translations.len() != end - start {
            return Err(format!(
                "OpenAI returned {} translations for {} transcript segments",
                translations.len(),
                end - start
            ));
        }
        for (segment, translation) in segments[start..end].iter_mut().zip(translations) {
            segment.tgt = translation.as_str().unwrap_or_default().to_string();
        }
    }
    Ok(())
}

async fn retranscribe_session_with_openai(
    app: AppHandle,
    id: String,
    api_key: String,
    source_lang: Option<String>,
    target_lang: Option<String>,
) -> Result<SessionReadResult, String> {
    if api_key.trim().is_empty() {
        return Err("OpenAI API key is empty".into());
    }
    let (md_path, json_path, audio_path, mime_type, audio_size, mut data) =
        load_retranscribe_context(&app, &id, source_lang, target_lang)?;
    let duration_sec = required_audio_duration(&audio_path)?;
    let (_workspace, parts) = retranscribe_parts(
        &audio_path,
        duration_sec,
        audio_size,
        &id,
        10 * 60,
        24 * 1024 * 1024,
    )?;
    let (cancel_flag, _guard) = register_retranscribe_cancel(&id)?;
    let client = retranscribe_client()?;
    let mut segments = Vec::new();
    for (index, (path, start_sec, end_sec)) in parts.iter().enumerate() {
        if cancel_flag.load(std::sync::atomic::Ordering::SeqCst) {
            return Err("Quá trình Re-transcript đã bị hủy".into());
        }
        emit_audio_transcript_progress(
            &app,
            &id,
            "transcribe",
            &format!("OpenAI đang xử lý phần {}/{}...", index + 1, parts.len()),
            20 + ((index as u64 * 55) / parts.len() as u64) as u8,
        );
        let bytes =
            fs::read(path).map_err(|error| format!("Read audio for OpenAI failed: {}", error))?;
        let part = reqwest::multipart::Part::bytes(bytes)
            .file_name(
                path.file_name()
                    .and_then(|name| name.to_str())
                    .unwrap_or("recording.wav")
                    .to_string(),
            )
            .mime_str(if path == &audio_path {
                mime_type
            } else {
                "audio/wav"
            })
            .map_err(|error| error.to_string())?;
        let mut form = reqwest::multipart::Form::new()
            .part("file", part)
            .text("model", "whisper-1")
            .text("response_format", "verbose_json")
            .text("timestamp_granularities[]", "segment");
        if data.source_lang != "auto" && !data.source_lang.is_empty() {
            form = form.text("language", data.source_lang.clone());
        }
        let response = client
            .post("https://api.openai.com/v1/audio/transcriptions")
            .bearer_auth(api_key.trim())
            .multipart(form)
            .send()
            .await
            .map_err(|error| format!("OpenAI transcription request failed: {}", error))?;
        let status = response.status();
        let body: Value = response
            .json()
            .await
            .map_err(|error| format!("Read OpenAI transcription failed: {}", error))?;
        if !status.is_success() {
            return Err(api_error("OpenAI", status, &body.to_string()));
        }
        if let Some(items) = body.get("segments").and_then(Value::as_array) {
            for item in items {
                let src = value_string(item, &["text"]);
                if src.is_empty() {
                    continue;
                }
                let start =
                    item.get("start").and_then(Value::as_f64).unwrap_or(0.0) + *start_sec as f64;
                segments.push(Segment {
                    ts: transcript_timestamp(start),
                    src,
                    tgt: String::new(),
                    speaker: None,
                });
            }
        } else {
            let text = value_string(&body, &["text"]);
            if !text.is_empty() {
                segments.push(Segment {
                    ts: transcript_timestamp(*start_sec as f64),
                    src: text,
                    tgt: String::new(),
                    speaker: None,
                });
            }
        }
        emit_audio_transcript_progress(
            &app,
            &id,
            "transcribe",
            &format!("OpenAI đã xử lý đến {}...", format_duration_str(*end_sec)),
            20 + (((index + 1) as u64 * 55) / parts.len() as u64) as u8,
        );
    }
    if has_transcript_translation(&data) {
        emit_audio_transcript_progress(
            &app,
            &id,
            "translate",
            "Đang dịch transcript bằng OpenAI...",
            82,
        );
        translate_transcript_segments_with_openai(
            &client,
            &api_key,
            &data.source_lang,
            &data.target_lang,
            &mut segments,
            &cancel_flag,
        )
        .await?;
    }
    save_retranscribed_session(
        &app,
        &id,
        &md_path,
        &json_path,
        &mut data,
        "openai-audio-transcription",
        segments,
        Some(duration_sec),
    )
}

fn soniox_segments(body: &Value, source_lang: &str, target_lang: &str) -> Vec<Segment> {
    let Some(tokens) = body.get("tokens").and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut result: Vec<Segment> = Vec::new();
    let mut current_source_index: Option<usize> = None;
    let translation_enabled =
        target_lang != "none" && target_lang != "off" && target_lang != source_lang;
    for token in tokens {
        let text = value_string(token, &["text"]);
        if text.is_empty() {
            continue;
        }
        let kind = value_string(token, &["translation_status"]);
        if kind == "translation" {
            if translation_enabled {
                if let Some(index) = current_source_index {
                    result[index].tgt.push_str(&text);
                }
            }
            continue;
        }
        let ms = token.get("start_ms").and_then(Value::as_u64).unwrap_or(0);
        let should_start = result.last().is_none_or(|last| {
            let last_sec = timestamp_seconds(&last.ts).unwrap_or(0);
            ms / 1000 > last_sec + 1
                || last
                    .src
                    .chars()
                    .last()
                    .is_some_and(|ch| matches!(ch, '.' | '?' | '!' | '。' | '？' | '！'))
        });
        if should_start {
            result.push(Segment {
                ts: transcript_timestamp(ms as f64 / 1000.0),
                src: text,
                tgt: String::new(),
                speaker: value_string(token, &["speaker_id", "speaker"]).into(),
            });
            current_source_index = Some(result.len() - 1);
        } else if let Some(last) = result.last_mut() {
            last.src.push_str(&text);
        }
    }
    result
}

async fn soniox_cleanup(
    client: &reqwest::Client,
    api_key: &str,
    transcription_id: Option<&str>,
    file_id: &str,
) {
    if let Some(transcription_id) = transcription_id {
        let _ = client
            .delete(format!(
                "https://api.soniox.com/v1/transcriptions/{}",
                transcription_id
            ))
            .bearer_auth(api_key.trim())
            .send()
            .await;
    }
    let _ = client
        .delete(format!("https://api.soniox.com/v1/files/{}", file_id))
        .bearer_auth(api_key.trim())
        .send()
        .await;
}

async fn retranscribe_session_with_soniox(
    app: AppHandle,
    id: String,
    api_key: String,
    source_lang: Option<String>,
    target_lang: Option<String>,
) -> Result<SessionReadResult, String> {
    if api_key.trim().is_empty() {
        return Err("Soniox API key is empty".into());
    }
    let (md_path, json_path, audio_path, _mime_type, audio_size, mut data) =
        load_retranscribe_context(&app, &id, source_lang, target_lang)?;
    let duration_sec = required_audio_duration(&audio_path)?;
    let (_workspace, parts) = retranscribe_parts(
        &audio_path,
        duration_sec,
        audio_size,
        &id,
        10 * 60,
        100 * 1024 * 1024,
    )?;
    let (cancel_flag, _guard) = register_retranscribe_cancel(&id)?;
    let client = retranscribe_client()?;
    let mut segments = Vec::new();
    for (index, (path, start_sec, _end_sec)) in parts.iter().enumerate() {
        if cancel_flag.load(std::sync::atomic::Ordering::SeqCst) {
            return Err("Quá trình Re-transcript đã bị hủy".into());
        }
        emit_audio_transcript_progress(
            &app,
            &id,
            "upload",
            &format!(
                "Đang tải audio lên Soniox ({}/{})...",
                index + 1,
                parts.len()
            ),
            15 + ((index as u64 * 60) / parts.len() as u64) as u8,
        );
        let bytes =
            fs::read(path).map_err(|error| format!("Read audio for Soniox failed: {}", error))?;
        let part = reqwest::multipart::Part::bytes(bytes).file_name(
            path.file_name()
                .and_then(|name| name.to_str())
                .unwrap_or("recording.wav")
                .to_string(),
        );
        let upload = client
            .post("https://api.soniox.com/v1/files")
            .bearer_auth(api_key.trim())
            .multipart(reqwest::multipart::Form::new().part("file", part))
            .send()
            .await
            .map_err(|error| format!("Soniox upload failed: {}", error))?;
        let status = upload.status();
        let upload_body: Value = upload
            .json()
            .await
            .map_err(|error| format!("Read Soniox upload response failed: {}", error))?;
        if !status.is_success() {
            return Err(api_error("Soniox upload", status, &upload_body.to_string()));
        }
        let file_id = value_string(&upload_body, &["id"]);
        if file_id.is_empty() {
            return Err("Soniox did not return an uploaded file id".into());
        }
        let mut request = serde_json::json!({"model":"stt-async-v5", "file_id":file_id, "enable_speaker_diarization":true});
        if data.source_lang != "auto" && !data.source_lang.is_empty() {
            request["language_hints"] = serde_json::json!([data.source_lang]);
        }
        if has_transcript_translation(&data) {
            request["translation"] =
                serde_json::json!({"type":"one_way", "target_language":data.target_lang});
        }
        let created = match client
            .post("https://api.soniox.com/v1/transcriptions")
            .bearer_auth(api_key.trim())
            .json(&request)
            .send()
            .await
        {
            Ok(response) => response,
            Err(error) => {
                soniox_cleanup(&client, &api_key, None, &file_id).await;
                return Err(format!("Create Soniox transcription failed: {}", error));
            }
        };
        let status = created.status();
        let created_body: Value = match created.json().await {
            Ok(body) => body,
            Err(error) => {
                soniox_cleanup(&client, &api_key, None, &file_id).await;
                return Err(format!(
                    "Read Soniox transcription response failed: {}",
                    error
                ));
            }
        };
        if !status.is_success() {
            soniox_cleanup(&client, &api_key, None, &file_id).await;
            return Err(api_error(
                "Soniox transcription",
                status,
                &created_body.to_string(),
            ));
        }
        let transcription_id = value_string(&created_body, &["id"]);
        if transcription_id.is_empty() {
            soniox_cleanup(&client, &api_key, None, &file_id).await;
            return Err("Soniox did not return a transcription id".into());
        }
        let poll = loop {
            if cancel_flag.load(std::sync::atomic::Ordering::SeqCst) {
                break Err("Quá trình Re-transcript đã bị hủy".into());
            }
            tokio::time::sleep(std::time::Duration::from_secs(3)).await;
            let response = match client
                .get(format!(
                    "https://api.soniox.com/v1/transcriptions/{}",
                    transcription_id
                ))
                .bearer_auth(api_key.trim())
                .send()
                .await
            {
                Ok(response) => response,
                Err(error) => break Err(format!("Poll Soniox transcription failed: {}", error)),
            };
            let status = response.status();
            let body: Value = match response.json().await {
                Ok(body) => body,
                Err(error) => break Err(format!("Read Soniox status failed: {}", error)),
            };
            if !status.is_success() {
                break Err(api_error("Soniox", status, &body.to_string()));
            }
            match value_string(&body, &["status"]).as_str() {
                "completed" => break Ok(()),
                "error" => break Err(value_string(&body, &["error_message"]).to_string()),
                _ => emit_audio_transcript_progress(
                    &app,
                    &id,
                    "transcribe",
                    &format!("Soniox đang phiên âm phần {}/{}...", index + 1, parts.len()),
                    25 + ((index as u64 * 55) / parts.len() as u64) as u8,
                ),
            }
        };
        if let Err(error) = poll {
            soniox_cleanup(&client, &api_key, Some(&transcription_id), &file_id).await;
            return Err(error);
        }
        let result = match client
            .get(format!(
                "https://api.soniox.com/v1/transcriptions/{}/transcript",
                transcription_id
            ))
            .bearer_auth(api_key.trim())
            .send()
            .await
        {
            Ok(response) => response,
            Err(error) => {
                soniox_cleanup(&client, &api_key, Some(&transcription_id), &file_id).await;
                return Err(format!("Fetch Soniox transcript failed: {}", error));
            }
        };
        let status = result.status();
        let result_body: Value = match result.json().await {
            Ok(body) => body,
            Err(error) => {
                soniox_cleanup(&client, &api_key, Some(&transcription_id), &file_id).await;
                return Err(format!("Read Soniox transcript failed: {}", error));
            }
        };
        if !status.is_success() {
            soniox_cleanup(&client, &api_key, Some(&transcription_id), &file_id).await;
            return Err(api_error(
                "Soniox transcript",
                status,
                &result_body.to_string(),
            ));
        }
        let mut part_segments = soniox_segments(&result_body, &data.source_lang, &data.target_lang);
        normalize_chunk_timestamps(&mut part_segments, *start_sec);
        segments.append(&mut part_segments);
        soniox_cleanup(&client, &api_key, Some(&transcription_id), &file_id).await;
    }
    save_retranscribed_session(
        &app,
        &id,
        &md_path,
        &json_path,
        &mut data,
        "soniox-async-transcription",
        segments,
        Some(duration_sec),
    )
}

async fn translate_transcript_segments_with_qwen(
    client: &reqwest::Client,
    api_key: &str,
    source_lang: &str,
    target_lang: &str,
    segments: &mut [Segment],
    cancel_flag: &std::sync::Arc<std::sync::atomic::AtomicBool>,
) -> Result<(), String> {
    let source_name = language_name(source_lang);
    let target_name = language_name(target_lang);
    for start in (0..segments.len()).step_by(24) {
        if cancel_flag.load(std::sync::atomic::Ordering::SeqCst) {
            return Err("Quá trình Re-transcript đã bị hủy".into());
        }
        let end = (start + 24).min(segments.len());
        let items: Vec<Value> = segments[start..end]
            .iter()
            .map(|item| serde_json::json!({"source":item.src}))
            .collect();
        let response = client.post("https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions").bearer_auth(api_key.trim()).json(&serde_json::json!({
            "model":"qwen-plus", "temperature":0,
            "messages":[{"role":"system","content":format!("Translate each source item from {source_name} to {target_name}. Output only JSON {{\"translations\":[strings]}} preserving order and count." )},{"role":"user","content":serde_json::to_string(&items).unwrap_or_default()}]
        })).send().await.map_err(|error| format!("Qwen translation request failed: {}", error))?;
        let status = response.status();
        let body: Value = response
            .json()
            .await
            .map_err(|error| format!("Read Qwen translation failed: {}", error))?;
        if !status.is_success() {
            return Err(api_error("Qwen", status, &body.to_string()));
        }
        let content = body
            .pointer("/choices/0/message/content")
            .and_then(Value::as_str)
            .ok_or("Qwen returned an empty translation")?;
        let parsed: Value = serde_json::from_str(content)
            .map_err(|error| format!("Qwen returned invalid translations JSON: {}", error))?;
        let translations = parsed
            .get("translations")
            .and_then(Value::as_array)
            .ok_or("Qwen translation response has no translations array")?;
        if translations.len() != end - start {
            return Err("Qwen returned an unexpected number of translations".into());
        }
        for (segment, translation) in segments[start..end].iter_mut().zip(translations) {
            segment.tgt = translation.as_str().unwrap_or_default().to_string();
        }
    }
    Ok(())
}

async fn retranscribe_session_with_qwen(
    app: AppHandle,
    id: String,
    api_key: String,
    source_lang: Option<String>,
    target_lang: Option<String>,
) -> Result<SessionReadResult, String> {
    if api_key.trim().is_empty() {
        return Err("Qwen API key is empty".into());
    }
    let (md_path, json_path, audio_path, mime_type, audio_size, mut data) =
        load_retranscribe_context(&app, &id, source_lang, target_lang)?;
    let duration_sec = required_audio_duration(&audio_path)?;
    // Qwen's inline audio request accepts at most 10 MB after Base64 encoding;
    // two-minute mono PCM chunks leave ample room for that expansion.
    let (_workspace, parts) = retranscribe_parts(
        &audio_path,
        duration_sec,
        audio_size,
        &id,
        2 * 60,
        7 * 1024 * 1024,
    )?;
    let (cancel_flag, _guard) = register_retranscribe_cancel(&id)?;
    let client = retranscribe_client()?;
    let mut segments = Vec::new();
    for (index, (path, start_sec, _end_sec)) in parts.iter().enumerate() {
        if cancel_flag.load(std::sync::atomic::Ordering::SeqCst) {
            return Err("Quá trình Re-transcript đã bị hủy".into());
        }
        emit_audio_transcript_progress(
            &app,
            &id,
            "transcribe",
            &format!("Qwen đang phiên âm phần {}/{}...", index + 1, parts.len()),
            20 + ((index as u64 * 60) / parts.len() as u64) as u8,
        );
        let bytes =
            fs::read(path).map_err(|error| format!("Read audio for Qwen failed: {}", error))?;
        let data_uri = format!(
            "data:{};base64,{}",
            if path == &audio_path {
                mime_type
            } else {
                "audio/wav"
            },
            base64::Engine::encode(&base64::engine::general_purpose::STANDARD, bytes)
        );
        let mut asr_options = serde_json::json!({"enable_itn":false});
        if data.source_lang != "auto" && !data.source_lang.is_empty() {
            asr_options["language"] = serde_json::json!(data.source_lang);
        }
        let response = client.post("https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions").bearer_auth(api_key.trim()).json(&serde_json::json!({
            "model":"qwen3-asr-flash", "stream":false, "asr_options":asr_options,
            "messages":[{"role":"user","content":[{"type":"input_audio","input_audio":{"data":data_uri}}]}]
        })).send().await.map_err(|error| format!("Qwen transcription request failed: {}", error))?;
        let status = response.status();
        let body: Value = response
            .json()
            .await
            .map_err(|error| format!("Read Qwen transcription failed: {}", error))?;
        if !status.is_success() {
            return Err(api_error("Qwen", status, &body.to_string()));
        }
        let text = body
            .pointer("/choices/0/message/content")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .trim();
        if !text.is_empty() {
            segments.push(Segment {
                ts: transcript_timestamp(*start_sec as f64),
                src: text.to_string(),
                tgt: String::new(),
                speaker: None,
            });
        }
    }
    if has_transcript_translation(&data) {
        emit_audio_transcript_progress(
            &app,
            &id,
            "translate",
            "Đang dịch transcript bằng Qwen...",
            84,
        );
        translate_transcript_segments_with_qwen(
            &client,
            &api_key,
            &data.source_lang,
            &data.target_lang,
            &mut segments,
            &cancel_flag,
        )
        .await?;
    }
    save_retranscribed_session(
        &app,
        &id,
        &md_path,
        &json_path,
        &mut data,
        "qwen3-asr-flash",
        segments,
        Some(duration_sec),
    )
}

fn has_transcript_translation(data: &SessionData) -> bool {
    let target = data.target_lang.trim().to_lowercase();
    !target.is_empty() && target != "none" && target != "off" && target != data.source_lang
}

const MAX_TRANSCRIPT_HISTORY: usize = 10;

fn archive_current_transcript(data: &mut SessionData) {
    if !data.chunks.iter().any(|chunk| !chunk.segments.is_empty()) {
        return;
    }

    let first_chunk = data.chunks.first();
    let version = TranscriptVersion {
        transcribed_at: data
            .retranscribed_at
            .clone()
            .or_else(|| data.ended_at.clone())
            .unwrap_or_else(|| data.created_at.clone()),
        engine: first_chunk
            .map(|chunk| chunk.engine.clone())
            .unwrap_or_else(|| data.engine.clone()),
        source_lang: first_chunk
            .map(|chunk| chunk.source_lang.clone())
            .unwrap_or_else(|| data.source_lang.clone()),
        target_lang: first_chunk
            .map(|chunk| chunk.target_lang.clone())
            .unwrap_or_else(|| data.target_lang.clone()),
        chunks: data.chunks.clone(),
    };
    data.transcript_history.push(version);
    if data.transcript_history.len() > MAX_TRANSCRIPT_HISTORY {
        let excess = data.transcript_history.len() - MAX_TRANSCRIPT_HISTORY;
        data.transcript_history.drain(0..excess);
    }
}

fn save_retranscribed_session(
    app: &AppHandle,
    id: &str,
    md_path: &Path,
    json_path: &Path,
    data: &mut SessionData,
    engine: &str,
    mut segments: Vec<Segment>,
    duration_sec: Option<f64>,
) -> Result<SessionReadResult, String> {
    if segments.is_empty() {
        return Err(
            "Không tìm thấy đoạn hội thoại nào trong file ghi âm (không phát hiện giọng nói)"
                .into(),
        );
    }
    segments.sort_by_key(|segment| timestamp_seconds(&segment.ts).unwrap_or(0));
    if let Some(duration) = duration_sec.filter(|value| value.is_finite() && *value > 0.0) {
        data.duration_sec = data.duration_sec.max(duration.ceil() as u64);
    }
    archive_current_transcript(data);
    data.chunks = vec![Chunk {
        started_at: data.created_at.clone(),
        ended_at: data.ended_at.clone(),
        engine: engine.to_string(),
        source_lang: data.source_lang.clone(),
        target_lang: data.target_lang.clone(),
        segments,
    }];
    data.engine = engine.to_string();
    data.retranscribed_at = Some(chrono::Local::now().to_rfc3339());
    data.transcript_status = Some("completed".to_string());
    data.transcript_error = None;
    emit_audio_transcript_progress(app, id, "save", "Đang ghi Logs mới vào ổ đĩa...", 95);
    let md = rebuild_session_markdown(data);
    let json_bytes = serde_json::to_vec_pretty(data)
        .map_err(|e| format!("Serialize transcript failed: {}", e))?;
    write_atomic(json_path, &json_bytes)?;
    write_atomic(md_path, md.as_bytes())?;
    Ok(SessionReadResult {
        md,
        json: data.clone(),
    })
}

fn retry_delay(attempt: u32) -> std::time::Duration {
    // Exponential backoff with a small clock-derived jitter. The jitter keeps
    // several clients from retrying a temporary 503 at exactly the same time.
    let base_ms = 1_000_u64.saturating_mul(2_u64.saturating_pow(attempt.min(3)));
    let jitter_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| (duration.subsec_millis() as u64) % 400)
        .unwrap_or(0);
    std::time::Duration::from_millis(base_ms + jitter_ms)
}

const LIVE_AUDIO_PART_MAX_ATTEMPTS: u32 = 3;

fn is_retryable_live_session_error(error: &str) -> bool {
    let error = error.to_ascii_lowercase();
    [
        "audio session ended unexpectedly",
        "closed early:",
        "requested a reconnect",
        "live task failed:",
        "ws error:",
        "send audio:",
        "connection reset",
        "connection closed",
        "connection refused",
        "timed out",
        "timeout",
        "handshake failed: http 5",
    ]
    .iter()
    .any(|marker| error.contains(marker))
}

#[allow(dead_code)]
fn is_retryable_gemini_status(status: reqwest::StatusCode) -> bool {
    status == reqwest::StatusCode::REQUEST_TIMEOUT
        || status == reqwest::StatusCode::TOO_MANY_REQUESTS
        || status.is_server_error()
}

fn should_retry_gemini_audio_generation(
    status: reqwest::StatusCode,
    body: &str,
    attempt: u32,
) -> bool {
    !is_hard_free_tier_input_quota(status, body)
        && is_retryable_gemini_status(status)
        && attempt + 1 < GEMINI_AUDIO_GENERATION_MAX_ATTEMPTS
}

fn is_daily_quota_exhausted(body: &str) -> bool {
    let lower = body.to_ascii_lowercase();
    lower.contains("perday")
        || lower.contains("per_day")
        || lower.contains("requests_per_model_per_day")
        || lower.contains("rpd")
}

fn parse_gemini_retry_after_secs(headers: &reqwest::header::HeaderMap, body: &str) -> Option<u64> {
    if let Some(secs) = headers
        .get(reqwest::header::RETRY_AFTER)
        .and_then(|value| value.to_str().ok())
        .and_then(|raw| raw.trim().parse::<f64>().ok())
        .filter(|secs| secs.is_finite() && *secs > 0.0)
    {
        return Some(secs.ceil() as u64);
    }
    if let Ok(json) = serde_json::from_str::<Value>(body) {
        if let Some(details) = json
            .get("error")
            .and_then(|err| err.get("details"))
            .and_then(Value::as_array)
        {
            for detail in details {
                if let Some(delay) = detail.get("retryDelay").and_then(Value::as_str) {
                    if let Some(secs) = parse_audio_offset_seconds(delay) {
                        return Some(secs.ceil().max(1.0) as u64);
                    }
                }
            }
        }
    }
    None
}

async fn sleep_with_cancel(
    duration: std::time::Duration,
    cancel_flag: &std::sync::Arc<std::sync::atomic::AtomicBool>,
) -> Result<(), String> {
    let deadline = tokio::time::Instant::now() + duration;
    loop {
        if cancel_flag.load(std::sync::atomic::Ordering::SeqCst) {
            return Err("Quá trình Re-transcript đã bị hủy".into());
        }
        let now = tokio::time::Instant::now();
        if now >= deadline {
            return Ok(());
        }
        let step = (deadline - now).min(std::time::Duration::from_millis(500));
        tokio::time::sleep(step).await;
    }
}

fn is_hard_free_tier_input_quota(status: reqwest::StatusCode, body: &str) -> bool {
    status == reqwest::StatusCode::TOO_MANY_REQUESTS
        && body
            .to_ascii_lowercase()
            .contains("free_tier_input_token_count")
}

#[allow(dead_code)]
fn gemini_quota_aware_error(status: reqwest::StatusCode, body: &str) -> String {
    let detail = gemini_error(status, body.to_string());
    if is_hard_free_tier_input_quota(status, body) {
        format!(
            "Gemini Free Tier đã chạm giới hạn input token của model này. Meet Minder sẽ thử model miễn phí khác; nếu tất cả model đều hết quota, hãy chờ quota được đặt lại rồi thử lại. Chi tiết: {}",
            detail
        )
    } else {
        detail
    }
}

#[allow(dead_code)]
fn gemini_bcp47_code(code: &str) -> Option<String> {
    let region = match code.trim().to_lowercase().as_str() {
        "vi" => "vi-VN",
        "en" => "en-US",
        "ja" => "ja-JP",
        "ko" => "ko-KR",
        "zh" => "cmn-Hans-CN",
        "fr" => "fr-FR",
        "de" => "de-DE",
        "es" => "es-419",
        "th" => "th-TH",
        "id" => "id-ID",
        "ru" => "ru-RU",
        _ => return None,
    };
    Some(region.to_string())
}

fn parse_audio_offset_seconds(raw: &str) -> Option<f64> {
    let text = raw.trim();
    for (suffix, divisor) in [("ms", 1_000.0), ("s", 1.0)] {
        if let Some(value) = text.strip_suffix(suffix) {
            let seconds = value.trim().parse::<f64>().ok()? / divisor;
            return seconds.is_finite().then_some(seconds.max(0.0));
        }
    }
    text.parse::<f64>()
        .ok()
        .filter(|seconds| seconds.is_finite())
        .map(|seconds| seconds.max(0.0))
        .or_else(|| timestamp_seconds(text).map(|seconds| seconds as f64))
}

#[allow(dead_code)]
struct TimedTranscriptWord {
    start_sec: f64,
    end_sec: f64,
    word: String,
    speaker: Option<String>,
}

#[allow(dead_code)]
struct TranscriptWordRun {
    start_sec: f64,
    last_end_sec: f64,
    speaker: Option<String>,
    text: String,
}

#[allow(dead_code)]
fn append_transcript_word(text: &mut String, word: &str, source_lang: &str) {
    let no_spaces = matches!(source_lang, "ja" | "zh");
    let starts_with_punctuation = word
        .chars()
        .next()
        .is_some_and(|ch| ".,!?;:%)]}。、！？；：％）】》〉」』".contains(ch));
    if !text.is_empty() && !no_spaces && !starts_with_punctuation && !text.ends_with(' ') {
        text.push(' ');
    }
    text.push_str(word);
}

#[allow(dead_code)]
fn flush_transcript_word_run(segments: &mut Vec<Segment>, run: &mut Option<TranscriptWordRun>) {
    if let Some(run) = run.take() {
        let text = run.text.trim().to_string();
        if !text.is_empty() {
            segments.push(Segment {
                ts: transcript_timestamp(run.start_sec),
                src: text,
                tgt: String::new(),
                speaker: run.speaker,
            });
        }
    }
}

#[allow(dead_code)]
fn parse_gemini_transcribe_segments(body: &Value, source_lang: &str) -> Vec<Segment> {
    let mut words = Vec::<TimedTranscriptWord>::new();
    if let Some(candidates) = body.get("candidates").and_then(Value::as_array) {
        for candidate in candidates {
            let Some(parts) = candidate
                .get("content")
                .and_then(|content| content.get("parts"))
                .and_then(Value::as_array)
            else {
                continue;
            };
            for part in parts {
                let Some(transcription) = part.get("audioTranscription") else {
                    continue;
                };
                let speaker = match value_string(transcription, &["speakerLabel", "speaker_label"])
                    .as_str()
                {
                    "" => None,
                    label => Some(label.to_string()),
                };
                if let Some(items) = transcription.get("words").and_then(Value::as_array) {
                    for item in items {
                        let word = value_string(item, &["word", "text"]);
                        if word.is_empty() {
                            continue;
                        }
                        let start_sec = value_seconds(item, &["startOffset", "start_offset"])
                            .unwrap_or_else(|| {
                                words.last().map(|last| last.end_sec).unwrap_or(0.0)
                            });
                        let end_sec =
                            value_seconds(item, &["endOffset", "end_offset"]).unwrap_or(start_sec);
                        words.push(TimedTranscriptWord {
                            start_sec,
                            end_sec: end_sec.max(start_sec),
                            word,
                            speaker: speaker.clone(),
                        });
                    }
                }
            }
        }
    }

    let mut segments = Vec::new();
    let mut run: Option<TranscriptWordRun> = None;
    for word in words {
        let should_flush = run.as_ref().is_some_and(|current| {
            current.speaker != word.speaker
                || word.start_sec - current.last_end_sec > 1.25
                || current.text.chars().count() >= 220
        });
        if should_flush {
            flush_transcript_word_run(&mut segments, &mut run);
        }
        if let Some(current) = run.as_mut() {
            append_transcript_word(&mut current.text, &word.word, source_lang);
            current.last_end_sec = word.end_sec;
        } else {
            let mut text = String::new();
            append_transcript_word(&mut text, &word.word, source_lang);
            run = Some(TranscriptWordRun {
                start_sec: word.start_sec,
                last_end_sec: word.end_sec,
                speaker: word.speaker,
                text,
            });
        }
    }
    flush_transcript_word_run(&mut segments, &mut run);

    // If annotations were omitted by the API, still preserve response.text as
    // a usable transcript instead of reporting a false empty-audio failure.
    if segments.is_empty() {
        if let Some(text) = extract_gemini_candidate_text(body) {
            let text = text.trim();
            if !text.is_empty() {
                segments.push(Segment {
                    ts: transcript_timestamp(0.0),
                    src: text.to_string(),
                    tgt: String::new(),
                    speaker: None,
                });
            }
        }
    }
    segments
}

async fn generate_gemini_transcribe_segments(
    client: &reqwest::Client,
    api_key: &str,
    mime_type: &str,
    file_uri: &str,
    source_lang: &str,
    cancel_flag: &std::sync::Arc<std::sync::atomic::AtomicBool>,
) -> Result<Vec<Segment>, String> {
    let mut last_error = None;
    let mut language_codes = Vec::new();
    if let Some(code) = gemini_bcp47_code(source_lang) {
        language_codes.push(code);
    }
    'models: for model in GEMINI_TRANSCRIBE_MODELS {
        let url = format!(
            "https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent",
            model
        );
        for attempt in 0..4_u32 {
            if cancel_flag.load(std::sync::atomic::Ordering::SeqCst) {
                return Err("Quá trình Re-transcript đã bị hủy".into());
            }
            let response = client
                .post(&url)
                .header("x-goog-api-key", api_key.trim())
                .json(&serde_json::json!({
                    "contents": [{ "parts": [
                        { "fileData": { "mimeType": mime_type, "fileUri": file_uri } }
                    ] }],
                    "generationConfig": {
                        "audioTranscriptionConfig": {
                            "languageCodes": language_codes,
                            "diarization": true,
                            "wordTimestamp": true,
                            "mode": "VERBATIM"
                        }
                    }
                }))
                .send()
                .await;
            match response {
                Ok(response) if response.status().is_success() => {
                    let body: Value = response
                        .json()
                        .await
                        .map_err(|e| format!("Read Gemini Transcribe response failed: {}", e))?;
                    let segments = parse_gemini_transcribe_segments(&body, source_lang);
                    if !segments.is_empty() {
                        return Ok(segments);
                    }
                    last_error = Some(format!("{} returned an empty transcript", model));
                    continue 'models;
                }
                Ok(response) => {
                    let status = response.status();
                    let headers = response.headers().clone();
                    let body = response.text().await.unwrap_or_default();
                    let message = gemini_quota_aware_error(status, &body);
                    last_error = Some(format!("{}: {}", model, message));

                    if status == reqwest::StatusCode::TOO_MANY_REQUESTS
                        && !is_daily_quota_exhausted(&body)
                    {
                        if let Some(wait_secs) = parse_gemini_retry_after_secs(&headers, &body)
                            .filter(|secs| *secs <= GEMINI_TRANSCRIBE_MAX_RETRY_WAIT_SECS)
                        {
                            if attempt < 3 {
                                sleep_with_cancel(
                                    std::time::Duration::from_secs(wait_secs.saturating_add(1)),
                                    cancel_flag,
                                )
                                .await?;
                                continue;
                            }
                        }
                    }

                    if status == reqwest::StatusCode::NOT_FOUND
                        || status == reqwest::StatusCode::TOO_MANY_REQUESTS
                        || is_hard_free_tier_input_quota(status, &body)
                    {
                        continue 'models;
                    }
                    if !is_retryable_gemini_status(status) {
                        return Err(message);
                    }
                    if attempt == 3 {
                        continue 'models;
                    }
                }
                Err(error) => {
                    let message = format!(
                        "Call Gemini Transcribe failed: {}",
                        gemini_transport_error(&error)
                    );
                    last_error = Some(message);
                    if attempt == 3 {
                        continue 'models;
                    }
                }
            }
            sleep_with_cancel(retry_delay(attempt), cancel_flag).await?;
        }
    }
    Err(last_error.unwrap_or_else(|| "Gemini Transcribe failed".into()))
}

#[allow(dead_code)]
async fn delete_gemini_audio_file(client: &reqwest::Client, api_key: &str, file_name: &str) {
    let _ = client
        .delete(format!(
            "https://generativelanguage.googleapis.com/v1beta/{}",
            file_name
        ))
        .header("x-goog-api-key", api_key.trim())
        .send()
        .await;
}

fn parse_gemini_translation_items(items: &[Value]) -> Result<Vec<String>, String> {
    items
        .iter()
        .map(|item| {
            if let Some(text) = item.as_str() {
                return Ok(text.trim().to_string());
            }
            if let Some(obj) = item.as_object() {
                for key in ["translation", "tgt", "text"] {
                    if let Some(text) = obj.get(key).and_then(Value::as_str) {
                        return Ok(text.trim().to_string());
                    }
                }
            }
            Err("Gemini returned invalid translations JSON: expected string items".to_string())
        })
        .collect()
}

fn parse_gemini_translations_value(value: Value) -> Result<Vec<String>, String> {
    if let Some(items) = value.as_array() {
        return parse_gemini_translation_items(items);
    }
    let items = value
        .get("translations")
        .and_then(Value::as_array)
        .ok_or_else(|| {
            "Gemini returned invalid translations JSON: missing translations array".to_string()
        })?;
    parse_gemini_translation_items(items)
}

fn parse_gemini_translations(text: &str) -> Result<Vec<String>, String> {
    let trimmed = clean_gemini_json(text);
    if let Ok(value) = serde_json::from_str::<Value>(trimmed) {
        return parse_gemini_translations_value(value);
    }

    if (!trimmed.starts_with('{') || !trimmed.ends_with('}'))
        && (!trimmed.starts_with('[') || !trimmed.ends_with(']'))
    {
        for (open, close) in [('{', '}'), ('[', ']')] {
            if let (Some(start), Some(end)) = (trimmed.find(open), trimmed.rfind(close)) {
                if start < end {
                    if let Ok(value) = serde_json::from_str::<Value>(&trimmed[start..=end]) {
                        return parse_gemini_translations_value(value);
                    }
                }
            }
        }
    }

    let value: Value = serde_json::from_str(trimmed)
        .map_err(|e| format!("Gemini returned invalid translations JSON: {}", e))?;
    parse_gemini_translations_value(value)
}

fn build_gemini_translation_request_body(
    model: &str,
    prompt: &str,
    include_structured_config: bool,
) -> Value {
    let mut generation_config = serde_json::Map::new();
    generation_config.insert("temperature".into(), serde_json::json!(0.1));
    // Thinking models (such as gemini-4-hydrogen) share maxOutputTokens between
    // internal reasoning and JSON output; 65536 avoids truncating mid-string.
    generation_config.insert("maxOutputTokens".into(), serde_json::json!(65536));
    generation_config.insert(
        "responseMimeType".into(),
        serde_json::json!("application/json"),
    );
    if include_structured_config {
        generation_config.insert(
            "responseSchema".into(),
            serde_json::json!({
                "type": "OBJECT",
                "properties": {
                    "translations": {
                        "type": "ARRAY",
                        "items": { "type": "STRING" }
                    }
                },
                "required": ["translations"]
            }),
        );
        if model.starts_with("gemini-4-") {
            generation_config.insert(
                "thinkingConfig".into(),
                serde_json::json!({ "thinkingLevel": "LOW" }),
            );
        }
    }
    serde_json::json!({
        "contents": [{ "parts": [{ "text": prompt }] }],
        "generationConfig": Value::Object(generation_config),
    })
}

fn extract_gemini_finish_reason(body: &Value) -> Option<&str> {
    body.get("candidates")
        .and_then(Value::as_array)
        .and_then(|candidates| candidates.first())
        .and_then(|candidate| candidate.get("finishReason"))
        .and_then(Value::as_str)
}

fn is_gemini_auth_or_key_error(status: reqwest::StatusCode, body: &str) -> bool {
    if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
        return true;
    }
    let lower = body.to_ascii_lowercase();
    status == reqwest::StatusCode::BAD_REQUEST
        && (lower.contains("api_key_invalid")
            || lower.contains("api key not valid")
            || lower.contains("api key expired"))
}

enum GeminiTranslationBatchError {
    Fatal(String),
    Retryable { message: String, can_split: bool },
}

enum GeminiTranslationResponseOutcome {
    Ok(Vec<String>),
    Retry { error: String, can_split: bool },
    NextModel { error: String, can_split: bool },
}

fn evaluate_gemini_translation_response(
    model: &str,
    body: &Value,
    expected_len: usize,
) -> GeminiTranslationResponseOutcome {
    if extract_gemini_finish_reason(body) == Some("MAX_TOKENS") {
        return GeminiTranslationResponseOutcome::NextModel {
            error: format!(
                "{} hit MAX_TOKENS while translating {} transcript segments",
                model, expected_len
            ),
            can_split: true,
        };
    }
    let Some(text) = extract_gemini_candidate_text(body) else {
        return GeminiTranslationResponseOutcome::Retry {
            error: format!("{}: Gemini returned an empty translation", model),
            can_split: true,
        };
    };
    match parse_gemini_translations(&text) {
        Ok(parsed) if parsed.len() == expected_len => GeminiTranslationResponseOutcome::Ok(parsed),
        Ok(parsed) => GeminiTranslationResponseOutcome::NextModel {
            error: format!(
                "{} returned {} translations for {} transcript segments",
                model,
                parsed.len(),
                expected_len
            ),
            can_split: true,
        },
        Err(err) => GeminiTranslationResponseOutcome::Retry {
            error: format!("{}: {}", model, err),
            can_split: true,
        },
    }
}

async fn translate_gemini_segment_batch_once(
    client: &reqwest::Client,
    api_key: &str,
    source_name: &str,
    target_name: &str,
    segments: &[Segment],
    cancel_flag: &std::sync::Arc<std::sync::atomic::AtomicBool>,
) -> Result<Vec<String>, GeminiTranslationBatchError> {
    let input: Vec<Value> = segments
        .iter()
        .map(|segment| serde_json::json!({ "source": segment.src }))
        .collect();
    let prompt = format!(
        "Translate each source item from {source_name} to {target_name}. Return JSON only with exactly this schema: {{\"translations\":[\"...\"]}}. Keep the same order and item count. Do not add commentary, numbering, transliteration, or summaries. Preserve names, product terms, and code identifiers. INPUT: {}",
        serde_json::to_string(&input).unwrap_or_else(|_| "[]".to_string())
    );
    let mut last_error = None;
    let mut can_split = false;

    'models: for model in GEMINI_TRANSCRIBE_TRANSLATE_MODELS {
        let url = format!(
            "https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent",
            model
        );
        let mut include_structured_config = true;
        let mut attempt = 0_u32;
        while attempt < 3 {
            if cancel_flag.load(std::sync::atomic::Ordering::SeqCst) {
                return Err(GeminiTranslationBatchError::Fatal(
                    "Quá trình Re-transcript đã bị hủy".into(),
                ));
            }
            let request_body =
                build_gemini_translation_request_body(model, &prompt, include_structured_config);
            let response = client
                .post(&url)
                .header("x-goog-api-key", api_key.trim())
                .json(&request_body)
                .send()
                .await;
            match response {
                Ok(response) if response.status().is_success() => {
                    match response.json::<Value>().await {
                        Ok(body) => {
                            match evaluate_gemini_translation_response(model, &body, segments.len())
                            {
                                GeminiTranslationResponseOutcome::Ok(parsed) => return Ok(parsed),
                                GeminiTranslationResponseOutcome::Retry {
                                    error,
                                    can_split: split,
                                } => {
                                    last_error = Some(error);
                                    can_split |= split;
                                }
                                GeminiTranslationResponseOutcome::NextModel {
                                    error,
                                    can_split: split,
                                } => {
                                    last_error = Some(error);
                                    can_split |= split;
                                    continue 'models;
                                }
                            }
                        }
                        Err(e) => {
                            last_error = Some(format!("Read Gemini translation failed: {}", e));
                        }
                    }
                }
                Ok(response) => {
                    let status = response.status();
                    let body = response.text().await.unwrap_or_default();
                    let message = gemini_quota_aware_error(status, &body);
                    last_error = Some(format!("{}: {}", model, message));
                    if is_gemini_auth_or_key_error(status, &body) {
                        return Err(GeminiTranslationBatchError::Fatal(message));
                    }
                    if status == reqwest::StatusCode::BAD_REQUEST && include_structured_config {
                        include_structured_config = false;
                        continue;
                    }
                    if status == reqwest::StatusCode::NOT_FOUND
                        || status == reqwest::StatusCode::TOO_MANY_REQUESTS
                        || is_hard_free_tier_input_quota(status, &body)
                        || !is_retryable_gemini_status(status)
                    {
                        continue 'models;
                    }
                }
                Err(error) => {
                    last_error = Some(format!(
                        "Call Gemini translation failed: {}",
                        gemini_transport_error(&error)
                    ));
                }
            }
            attempt += 1;
            if attempt < 3 {
                sleep_with_cancel(retry_delay(attempt - 1), cancel_flag)
                    .await
                    .map_err(GeminiTranslationBatchError::Fatal)?;
            }
        }
    }

    Err(GeminiTranslationBatchError::Retryable {
        message: last_error.unwrap_or_else(|| "Gemini translation failed".into()),
        can_split,
    })
}

fn translate_gemini_segment_batch<'a>(
    client: &'a reqwest::Client,
    api_key: &'a str,
    source_name: &'a str,
    target_name: &'a str,
    segments: &'a mut [Segment],
    cancel_flag: &'a std::sync::Arc<std::sync::atomic::AtomicBool>,
) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<(), String>> + Send + 'a>> {
    Box::pin(async move {
        if segments.is_empty() {
            return Ok(());
        }
        match translate_gemini_segment_batch_once(
            client,
            api_key,
            source_name,
            target_name,
            segments,
            cancel_flag,
        )
        .await
        {
            Ok(translations) => {
                for (segment, translation) in segments.iter_mut().zip(translations) {
                    segment.tgt = translation;
                }
                Ok(())
            }
            Err(GeminiTranslationBatchError::Fatal(message)) => Err(message),
            Err(GeminiTranslationBatchError::Retryable { message, can_split }) => {
                if can_split && segments.len() > 1 {
                    let mid = segments.len() / 2;
                    let (left, right) = segments.split_at_mut(mid);
                    translate_gemini_segment_batch(
                        client,
                        api_key,
                        source_name,
                        target_name,
                        left,
                        cancel_flag,
                    )
                    .await?;
                    translate_gemini_segment_batch(
                        client,
                        api_key,
                        source_name,
                        target_name,
                        right,
                        cancel_flag,
                    )
                    .await?;
                    return Ok(());
                }
                Err(message)
            }
        }
    })
}

async fn translate_transcript_segments_with_gemini(
    client: &reqwest::Client,
    api_key: &str,
    source_lang: &str,
    target_lang: &str,
    segments: &mut [Segment],
    cancel_flag: &std::sync::Arc<std::sync::atomic::AtomicBool>,
) -> Result<(), String> {
    if segments.is_empty() {
        return Ok(());
    }
    let target_name = language_name(target_lang);
    let source_name = language_name(source_lang);
    for chunk in segments.chunks_mut(24) {
        translate_gemini_segment_batch(
            client,
            api_key,
            &source_name,
            &target_name,
            chunk,
            cancel_flag,
        )
        .await?;
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
async fn retranscribe_live_part(
    app: &AppHandle,
    id: &str,
    api_key: &str,
    source_lang: &str,
    target_lang: &str,
    audio_path: &Path,
    part_start_sec: u64,
    part_index: usize,
    total_parts: usize,
    cancel_flag: std::sync::Arc<std::sync::atomic::AtomicBool>,
) -> Result<Vec<Segment>, String> {
    if cancel_flag.load(std::sync::atomic::Ordering::SeqCst) {
        return Err("Quá trình Re-transcript đã bị hủy".into());
    }
    emit_audio_transcript_progress(
        app,
        id,
        "transcribe",
        &format!(
            "Gemini Live Translate đang xử lý phần {}/{} từ {}...",
            part_index + 1,
            total_parts,
            format_duration_str(part_start_sec)
        ),
        15 + ((part_index as u64 * 75) / total_parts.max(1) as u64) as u8,
    );
    let pcm = decode_audio_to_live_pcm(audio_path)?;
    let base = 15 + ((part_index as u64 * 75) / total_parts.max(1) as u64) as u8;
    let span = (75_u64 / total_parts.max(1) as u64).max(1) as u8;
    let live_segments = 'attempts: {
        for attempt in 0..LIVE_AUDIO_PART_MAX_ATTEMPTS {
            if cancel_flag.load(std::sync::atomic::Ordering::SeqCst) {
                return Err("Quá trình Re-transcript đã bị hủy".into());
            }
            let app_for_progress = app.clone();
            let id_for_progress = id.to_string();
            let result = crate::commands::gemini_realtime::translate_recorded_pcm(
                api_key,
                source_lang,
                target_lang,
                pcm.clone(),
                cancel_flag.clone(),
                move |sent_bytes, total_bytes| {
                    let fraction = if total_bytes == 0 {
                        0.0
                    } else {
                        sent_bytes as f64 / total_bytes as f64
                    };
                    let percent = base
                        .saturating_add((fraction * span as f64).round() as u8)
                        .min(90);
                    emit_audio_transcript_progress(
                        &app_for_progress,
                        &id_for_progress,
                        "transcribe",
                        &format!(
                            "Gemini Live Translate đang nghe phần {}/{} ({}%)...",
                            part_index + 1,
                            total_parts,
                            (fraction * 100.0).round() as u8
                        ),
                        percent,
                    );
                },
            )
            .await;

            match result {
                Ok(segments) => break 'attempts segments,
                Err(error)
                    if attempt + 1 < LIVE_AUDIO_PART_MAX_ATTEMPTS
                        && is_retryable_live_session_error(&error) =>
                {
                    let next_attempt = attempt + 2;
                    emit_audio_transcript_progress(
                        app,
                        id,
                        "transcribe",
                        &format!(
                            "Phiên Gemini Live bị ngắt ở phần {}/{}; đang thử lại lần {}/{}...",
                            part_index + 1,
                            total_parts,
                            next_attempt,
                            LIVE_AUDIO_PART_MAX_ATTEMPTS
                        ),
                        base,
                    );
                    tokio::time::sleep(retry_delay(attempt)).await;
                }
                Err(error) => {
                    return Err(format!(
                        "Gemini Live Translate failed at audio part {}/{} starting at {}: {}",
                        part_index + 1,
                        total_parts,
                        format_duration_str(part_start_sec),
                        error
                    ));
                }
            }
        }
        return Err("Gemini Live Translate exhausted retries for this audio part".into());
    };

    Ok(live_segments
        .into_iter()
        .map(|segment| Segment {
            ts: transcript_timestamp(part_start_sec as f64 + segment.start_sec),
            src: segment.original,
            tgt: segment.translation,
            speaker: segment.speaker,
        })
        .collect())
}

#[allow(dead_code)]
async fn retranscribe_session_with_gemini_live(
    app: AppHandle,
    id: String,
    api_key: String,
    source_lang: Option<String>,
    target_lang: Option<String>,
) -> Result<SessionReadResult, String> {
    if api_key.trim().is_empty() {
        return Err("Gemini API key is empty".into());
    }
    let (md_path, json_path, audio_path, _mime_type, _audio_size, mut data) =
        load_retranscribe_context(&app, &id, source_lang, target_lang)?;
    let duration_sec = required_audio_duration(&audio_path)?;
    let (cancel_flag, _guard) = register_retranscribe_cancel(&id)?;
    emit_audio_transcript_progress(
        &app,
        &id,
        "upload",
        "Đang chuẩn bị audio cho Gemini Live Translate...",
        10,
    );

    let mut all_segments = Vec::new();
    if duration_sec.ceil() as u64 > GEMINI_LIVE_CHUNK_THRESHOLD_SECONDS {
        let (_workspace, chunks) = create_audio_chunks_with_size(
            &audio_path,
            duration_sec,
            &id,
            GEMINI_LIVE_CHUNK_SECONDS,
        )?;
        let total_parts = chunks.len();
        for (index, (chunk_path, start_sec, _length_sec)) in chunks.iter().enumerate() {
            let mut segments = retranscribe_live_part(
                &app,
                &id,
                &api_key,
                &data.source_lang,
                &data.target_lang,
                chunk_path,
                *start_sec,
                index,
                total_parts,
                cancel_flag.clone(),
            )
            .await?;
            all_segments.append(&mut segments);
        }
    } else {
        all_segments = retranscribe_live_part(
            &app,
            &id,
            &api_key,
            &data.source_lang,
            &data.target_lang,
            &audio_path,
            0,
            0,
            1,
            cancel_flag,
        )
        .await?;
    }

    save_retranscribed_session(
        &app,
        &id,
        &md_path,
        &json_path,
        &mut data,
        "gemini-live-translate",
        all_segments,
        Some(duration_sec),
    )
}

async fn retranscribe_session_with_gemini_transcribe(
    app: AppHandle,
    id: String,
    api_key: String,
    source_lang: Option<String>,
    target_lang: Option<String>,
) -> Result<SessionReadResult, String> {
    if api_key.trim().is_empty() {
        return Err("Gemini API key is empty".into());
    }
    let (md_path, json_path, audio_path, mime_type, _audio_size, mut data) =
        load_retranscribe_context(&app, &id, source_lang, target_lang)?;
    let (cancel_flag, _guard) = register_retranscribe_cancel(&id)?;
    emit_audio_transcript_progress(
        &app,
        &id,
        "upload",
        "Đang chuẩn bị audio cho Gemini Transcribe...",
        10,
    );
    let client = reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(45))
        .timeout(std::time::Duration::from_secs(1800))
        .build()
        .unwrap_or_else(|_| reqwest::Client::new());
    let duration_sec = required_audio_duration(&audio_path)?;
    let mut all_segments = Vec::new();

    if duration_sec.ceil() as u64 > GEMINI_TRANSCRIBE_CHUNK_THRESHOLD_SECONDS {
        let duration = duration_sec.ceil() as u64;
        let (_workspace, chunks) = create_audio_chunks_with_size(
            &audio_path,
            duration as f64,
            &id,
            GEMINI_TRANSCRIBE_CHUNK_SECONDS,
        )?;
        let total_chunks = chunks.len();
        for (index, (chunk_path, start_sec, length_sec)) in chunks.iter().enumerate() {
            if cancel_flag.load(std::sync::atomic::Ordering::SeqCst) {
                return Err("Quá trình Re-transcript đã bị hủy".into());
            }
            emit_audio_transcript_progress(
                &app,
                &id,
                "transcribe",
                &format!(
                    "Gemini Transcribe đang xử lý phần {}/{} ({}–{})...",
                    index + 1,
                    total_chunks,
                    format_duration_str(*start_sec),
                    format_duration_str(*start_sec + *length_sec)
                ),
                20 + ((index as u64 * 65) / total_chunks as u64) as u8,
            );
            let uploaded = upload_gemini_audio_file(
                &client,
                &api_key,
                chunk_path,
                "audio/wav",
                &format!("Meet Minder recording part {}/{}", index + 1, total_chunks),
            )
            .await
            .map_err(|error| {
                format!(
                    "Gemini upload failed at audio part {}/{} ({}–{}): {}",
                    index + 1,
                    total_chunks,
                    format_duration_str(*start_sec),
                    format_duration_str(*start_sec + *length_sec),
                    error
                )
            })?;
            let generated = generate_gemini_transcribe_segments(
                &client,
                &api_key,
                "audio/wav",
                &uploaded.file_uri,
                &data.source_lang,
                &cancel_flag,
            )
            .await;
            delete_gemini_audio_file(&client, &api_key, &uploaded.file_name).await;
            let mut part_segments = generated.map_err(|error| {
                format!(
                    "Gemini Transcribe failed at audio part {}/{} ({}–{}): {}",
                    index + 1,
                    total_chunks,
                    format_duration_str(*start_sec),
                    format_duration_str(*start_sec + *length_sec),
                    error
                )
            })?;
            normalize_chunk_timestamps(&mut part_segments, *start_sec);
            all_segments.append(&mut part_segments);
        }
    } else {
        let uploaded = upload_gemini_audio_file(
            &client,
            &api_key,
            &audio_path,
            mime_type,
            "Meet Minder recording",
        )
        .await?;
        emit_audio_transcript_progress(
            &app,
            &id,
            "transcribe",
            "Gemini Transcribe đang tạo transcript có timestamp và speaker...",
            35,
        );
        let generated = generate_gemini_transcribe_segments(
            &client,
            &api_key,
            mime_type,
            &uploaded.file_uri,
            &data.source_lang,
            &cancel_flag,
        )
        .await;
        delete_gemini_audio_file(&client, &api_key, &uploaded.file_name).await;
        all_segments = generated?;
    }

    if all_segments.is_empty() {
        return Err("Không tìm thấy đoạn hội thoại nào trong file ghi âm (Gemini không phát hiện giọng nói)".into());
    }
    if has_transcript_translation(&data) {
        emit_audio_transcript_progress(
            &app,
            &id,
            "translate",
            "Đang dịch transcript theo ngôn ngữ đã chọn...",
            86,
        );
        translate_transcript_segments_with_gemini(
            &client,
            &api_key,
            &data.source_lang,
            &data.target_lang,
            &mut all_segments,
            &cancel_flag,
        )
        .await?;
    }
    save_retranscribed_session(
        &app,
        &id,
        &md_path,
        &json_path,
        &mut data,
        "gemini-transcribe",
        all_segments,
        Some(duration_sec),
    )
}

#[derive(Deserialize)]
struct LocalPipelineMessage {
    #[serde(rename = "type")]
    kind: String,
    #[serde(default)]
    original: String,
    #[serde(default)]
    translated: String,
    #[serde(default)]
    start_sec: Option<f64>,
    #[serde(default)]
    message: String,
    #[serde(default)]
    percent: Option<u8>,
}

fn consume_local_pipeline_line(
    line: &str,
    segments: &mut Vec<Segment>,
    app: &AppHandle,
    id: &str,
    duration_sec: Option<f64>,
) -> Result<(), String> {
    let Ok(message) = serde_json::from_str::<LocalPipelineMessage>(line) else {
        return Ok(());
    };
    match message.kind.as_str() {
        "error" => Err(if message.message.is_empty() {
            "Local MLX pipeline failed".to_string()
        } else {
            format!("Local MLX: {}", message.message)
        }),
        "result" => {
            let src = message.original.trim();
            if !src.is_empty() {
                let start_sec = message
                    .start_sec
                    .filter(|value| value.is_finite() && *value >= 0.0)
                    .unwrap_or(segments.len() as f64 * 5.0);
                segments.push(Segment {
                    ts: transcript_timestamp(start_sec),
                    src: src.to_string(),
                    tgt: message.translated.trim().to_string(),
                    speaker: None,
                });
                let percent = duration_sec
                    .filter(|duration| *duration > 0.0)
                    .map(|duration| {
                        (40.0 + (start_sec / duration).clamp(0.0, 1.0) * 50.0).round() as u8
                    })
                    .unwrap_or(55);
                emit_audio_transcript_progress(
                    app,
                    id,
                    "transcribe",
                    &format!("Local MLX đã nhận {} đoạn thoại...", segments.len()),
                    percent.min(90),
                );
            }
            Ok(())
        }
        "progress" => {
            emit_audio_transcript_progress(
                app,
                id,
                "transcribe",
                &message.message,
                message.percent.unwrap_or(15).clamp(15, 90),
            );
            Ok(())
        }
        _ => Ok(()),
    }
}

fn local_pipeline_script_path() -> Result<PathBuf, String> {
    let candidates = vec![
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../scripts/local_pipeline.py"),
        PathBuf::from("scripts/local_pipeline.py"),
        std::env::current_exe()
            .unwrap_or_default()
            .parent()
            .unwrap_or(Path::new("."))
            .join("../Resources/scripts/local_pipeline.py"),
    ];
    candidates
        .into_iter()
        .find(|path| path.exists())
        .ok_or_else(|| "Local MLX pipeline script not found".to_string())
}

fn local_pipeline_home() -> String {
    dirs::home_dir()
        .map(|path| path.to_string_lossy().to_string())
        .or_else(|| std::env::var("HOME").ok())
        .unwrap_or_else(|| "/tmp".to_string())
}

fn local_pipeline_python(home: &str) -> String {
    let venv =
        PathBuf::from(home).join("Library/Application Support/Meet Minder/mlx-env/bin/python3");
    if venv.exists() {
        venv.to_string_lossy().to_string()
    } else if Path::new("/opt/homebrew/bin/python3").exists() {
        "/opt/homebrew/bin/python3".to_string()
    } else {
        "python3".to_string()
    }
}

async fn retranscribe_session_with_local_mlx(
    app: AppHandle,
    id: String,
    source_lang: Option<String>,
    target_lang: Option<String>,
) -> Result<SessionReadResult, String> {
    let (md_path, json_path, audio_path, _mime_type, _audio_size, mut data) =
        load_retranscribe_context(&app, &id, source_lang, target_lang)?;
    let home = local_pipeline_home();
    let (has_whisper, has_gemma) =
        crate::commands::local_pipeline::are_local_models_installed(&home);
    if !has_whisper || !has_gemma {
        return Err(
            "Local MLX models are missing or incomplete. Please install them in Settings.".into(),
        );
    }
    let script_path = local_pipeline_script_path()?;
    let target_arg = if has_transcript_translation(&data) {
        data.target_lang.clone()
    } else {
        "none".to_string()
    };
    let source_arg = if data.source_lang.trim().is_empty() {
        "auto".to_string()
    } else {
        data.source_lang.clone()
    };
    let duration_sec = Some(required_audio_duration(&audio_path)?);
    let (cancel_flag, _guard) = register_retranscribe_cancel(&id)?;
    emit_audio_transcript_progress(
        &app,
        &id,
        "transcribe",
        "Local MLX đang nạp Whisper và tạo transcript từ audio...",
        15,
    );

    let mut child = Command::new(local_pipeline_python(&home))
        .arg(script_path)
        .arg("--asr-model")
        .arg("whisper")
        .arg("--source-lang")
        .arg(&source_arg)
        .arg("--target-lang")
        .arg(&target_arg)
        .arg("--test")
        .arg("--test-file")
        .arg(&audio_path)
        .env("PATH", "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin")
        .env("HOME", &home)
        .env("PYTHONUNBUFFERED", "1")
        .env("TOKENIZERS_PARALLELISM", "false")
        .env("HF_HUB_OFFLINE", "1")
        .env("TRANSFORMERS_OFFLINE", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Không thể khởi động Local MLX: {}", e))?;
    let stdout = child
        .stdout
        .take()
        .ok_or("Không thể đọc kết quả Local MLX")?;
    let stderr = child.stderr.take().ok_or("Không thể đọc log Local MLX")?;
    let (sender, receiver) = std::sync::mpsc::channel::<String>();
    std::thread::spawn(move || {
        use std::io::BufRead;
        for line in std::io::BufReader::new(stdout)
            .lines()
            .map_while(Result::ok)
        {
            let _ = sender.send(line);
        }
    });
    let recent_stderr = std::sync::Arc::new(std::sync::Mutex::new(std::collections::VecDeque::<
        String,
    >::new()));
    let stderr_buffer = recent_stderr.clone();
    std::thread::spawn(move || {
        use std::io::BufRead;
        for line in std::io::BufReader::new(stderr)
            .lines()
            .map_while(Result::ok)
        {
            if let Ok(mut buffer) = stderr_buffer.lock() {
                if buffer.len() >= 20 {
                    buffer.pop_front();
                }
                buffer.push_back(line);
            }
        }
    });

    let mut segments = Vec::new();
    let exit_status = loop {
        for line in receiver.try_iter() {
            if let Err(error) =
                consume_local_pipeline_line(&line, &mut segments, &app, &id, duration_sec)
            {
                let _ = child.kill();
                let _ = child.wait();
                return Err(error);
            }
        }
        if cancel_flag.load(std::sync::atomic::Ordering::SeqCst) {
            let _ = child.kill();
            let _ = child.wait();
            return Err("Quá trình Re-transcript đã bị hủy".into());
        }
        if let Some(status) = child
            .try_wait()
            .map_err(|e| format!("Không thể theo dõi Local MLX: {}", e))?
        {
            break status;
        }
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    };
    // Wait for the stdout reader to close and drain the last result/done line.
    for line in receiver.iter() {
        consume_local_pipeline_line(&line, &mut segments, &app, &id, duration_sec)?;
    }
    if !exit_status.success() {
        let detail = recent_stderr
            .lock()
            .map(|buffer| buffer.iter().cloned().collect::<Vec<_>>().join("\n"))
            .unwrap_or_default();
        return Err(if detail.is_empty() {
            "Local MLX pipeline failed".to_string()
        } else {
            format!("Local MLX pipeline failed:\n{}", detail)
        });
    }
    save_retranscribed_session(
        &app,
        &id,
        &md_path,
        &json_path,
        &mut data,
        "local-mlx",
        segments,
        duration_sec,
    )
}

/// Rebuild a saved meeting's transcript from its local WAV recording. The audio
/// is uploaded directly to Gemini Files API; the API key is used only for this
/// request and is never written to the session files.
#[tauri::command]
pub async fn retranscribe_session_with_gemini(
    app: AppHandle,
    id: String,
    api_key: String,
    source_lang: Option<String>,
    target_lang: Option<String>,
) -> Result<SessionReadResult, String> {
    validate_id(&id)?;
    if api_key.trim().is_empty() {
        return Err("Gemini API key is empty".into());
    }
    let dir = sessions_dir(&app)?;
    let (md_path, json_path) = session_paths(&dir, &id);
    let (_, existing_json_path) = session_paths_for_read(&dir, &id);
    let (audio_path, mime_type) = find_session_audio(&dir, &id)
        .ok_or_else(|| "This meeting does not have an audio recording".to_string())?;
    let audio_size = fs::metadata(&audio_path)
        .map_err(|e| format!("Read audio recording metadata failed: {}", e))?
        .len();
    if audio_size <= 44 {
        return Err("The audio recording is empty".into());
    }
    let json_str = fs::read_to_string(&existing_json_path)
        .map_err(|e| format!("Read session failed: {}", e))?;
    let mut data: SessionData =
        serde_json::from_str(&json_str).map_err(|e| format!("Parse session failed: {}", e))?;

    // Optional language override (e.g. user fixed a wrong pair before re-transcribing).
    // Applied to the in-memory data BEFORE the prompt is built, so the transcript
    // and translation come out in the new pair. Persisted to disk only together
    // with the new segments at the end — a failed/cancelled run leaves old data intact.
    if let Some(src) = source_lang {
        let src = src.trim().to_lowercase();
        if !src.is_empty() && src.len() <= 12 {
            data.source_lang = src;
        }
    }
    if let Some(tgt) = target_lang {
        let tgt = tgt.trim().to_lowercase();
        if !tgt.is_empty() && tgt.len() <= 12 {
            data.target_lang = tgt;
        }
    }

    let cancel_flag = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    {
        let mut map = RETRANSCRIBE_CANCEL_MAP.lock().map_err(|e| e.to_string())?;
        map.insert(id.clone(), cancel_flag.clone());
    }
    let _guard = RetranscribeGuard(id.clone());

    if cancel_flag.load(std::sync::atomic::Ordering::SeqCst) {
        return Err("Quá trình Re-transcript đã bị hủy".into());
    }

    emit_audio_transcript_progress(
        &app,
        &id,
        "upload",
        "Đang khởi tạo phiên upload với Gemini...",
        10,
    );

    let client = reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(45))
        .timeout(std::time::Duration::from_secs(1800))
        .build()
        .unwrap_or_else(|_| reqwest::Client::new());
    let has_translation = !data.target_lang.trim().is_empty()
        && data.target_lang != "none"
        && data.target_lang != "off";
    let translation_instruction = if has_translation {
        let target_name = language_name(&data.target_lang);
        format!(
            " IMPORTANT: translate every segment into {target_name} (language code: {}). The `translation` field MUST contain only the natural translation in {target_name}. Never write the translation in English unless the target language is English. Never copy, echo, transliterate, or summarize the source text. Set `translation` to an empty string only when the source segment is empty.",
            data.target_lang,
        )
    } else {
        " Do not translate; set every translation field to an empty string.".to_string()
    };
    let source_name = language_name(&data.source_lang);

    let duration_sec = required_audio_duration(&audio_path)?.ceil() as u64;
    if duration_sec > AUDIO_CHUNK_THRESHOLD_SECONDS {
        let (_workspace, chunks) = create_audio_chunks(&audio_path, duration_sec as f64, &id)?;
        let total_chunks = chunks.len();
        let completed_chunks = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let failed = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let results = stream::iter(chunks.into_iter().enumerate().map(
            |(index, (chunk_path, start_sec, length_sec))| {
                let client = client.clone();
                let api_key = api_key.clone();
                let cancel_flag = cancel_flag.clone();
                let failed = failed.clone();
                let completed_chunks = completed_chunks.clone();
                let app = app.clone();
                let id = id.clone();
                let source_lang = data.source_lang.clone();
                let source_name = source_name.clone();
                let translation_instruction = translation_instruction.clone();
                async move {
                    if cancel_flag.load(std::sync::atomic::Ordering::SeqCst) {
                        return Err("Quá trình Re-transcript đã bị hủy".to_string());
                    }
                    if failed.load(std::sync::atomic::Ordering::SeqCst) {
                        return Err("Skipped after another audio part failed".to_string());
                    }
                    let percent = 20
                        + ((completed_chunks.load(std::sync::atomic::Ordering::Relaxed) as u64
                            * 65)
                            / total_chunks as u64) as u8;
                    emit_audio_transcript_progress(
                        &app,
                        &id,
                        "transcribe",
                        &format!(
                            "Đang xử lý phần {}/{} ({}–{})...",
                            index + 1,
                            total_chunks,
                            format_duration_str(start_sec),
                            format_duration_str(start_sec + length_sec)
                        ),
                        percent,
                    );
                    let part_result = async {
                        let uploaded = upload_gemini_audio_file(
                            &client,
                            &api_key,
                            &chunk_path,
                            "audio/wav",
                            &format!("Meet Minder recording part {}/{}", index + 1, total_chunks),
                        )
                        .await
                        .map_err(|error| {
                            format!(
                                "Gemini upload failed at audio part {}/{} ({}–{}): {}",
                                index + 1,
                                total_chunks,
                                format_duration_str(start_sec),
                                format_duration_str(start_sec + length_sec),
                                error
                            )
                        })?;
                        let prompt = format!(
                            "Transcribe only the audio in this chunk of a meeting recording. The spoken/source language is {source_name} (language code: {}). This chunk covers absolute time {} through {} in the original recording. Split into short chronological segments and keep all meaningful speech. start_sec must be the absolute offset from the original recording, not the offset inside this chunk. Return JSON only with this exact schema: {{\"segments\":[{{\"start_sec\":0,\"text\":\"original speech\",\"translation\":\"\"}}]}}.{}",
                            source_lang,
                            format_duration_str(start_sec),
                            format_duration_str(start_sec + length_sec),
                            translation_instruction
                        );
                        let generated = generate_gemini_audio_transcript(
                            &client,
                            &api_key,
                            "audio/wav",
                            &uploaded.file_uri,
                            &prompt,
                            &cancel_flag,
                        )
                        .await;
                        delete_gemini_audio_file(&client, &api_key, &uploaded.file_name).await;
                        let generated = generated.map_err(|error| {
                            format!(
                                "Gemini audio processing failed at part {}/{} ({}–{}): {}",
                                index + 1,
                                total_chunks,
                                format_duration_str(start_sec),
                                format_duration_str(start_sec + length_sec),
                                error
                            )
                        })?;
                        let mut part_segments = parse_gemini_transcript(&generated)?;
                        normalize_chunk_timestamps(&mut part_segments, start_sec);
                        Ok::<Vec<Segment>, String>(part_segments)
                    }
                    .await;

                    match part_result {
                        Ok(segments) => {
                            let completed = completed_chunks.fetch_add(
                                1,
                                std::sync::atomic::Ordering::Relaxed,
                            ) + 1;
                            emit_audio_transcript_progress(
                                &app,
                                &id,
                                "transcribe",
                                &format!(
                                    "Gemini đã xử lý {}/{} phần audio.",
                                    completed, total_chunks
                                ),
                                20 + ((completed * 65) / total_chunks) as u8,
                            );
                            Ok::<(usize, Vec<Segment>), String>((index, segments))
                        }
                        Err(error) => {
                            failed.store(true, std::sync::atomic::Ordering::SeqCst);
                            Err(error)
                        }
                    }
                }
            },
        ))
        .buffer_unordered(GEMINI_FILE_CHUNK_CONCURRENCY)
        .collect::<Vec<_>>()
        .await;

        let mut parts = std::iter::repeat_with(|| None)
            .take(total_chunks)
            .collect::<Vec<Option<Vec<Segment>>>>();
        let mut first_error = None;
        for result in results {
            match result {
                Ok((index, segments)) => parts[index] = Some(segments),
                Err(error)
                    if !error.starts_with("Skipped after another audio part failed")
                        && first_error.is_none() =>
                {
                    first_error = Some(error)
                }
                Err(_) => {}
            }
        }
        if cancel_flag.load(std::sync::atomic::Ordering::SeqCst) {
            return Err("Quá trình Re-transcript đã bị hủy".into());
        }
        if let Some(error) = first_error {
            return Err(error);
        }
        let mut all_segments = Vec::new();
        for part in parts {
            all_segments.extend(part.ok_or_else(|| {
                "Gemini did not return a result for every audio part".to_string()
            })?);
        }
        if all_segments.is_empty() {
            return Err("Không tìm thấy đoạn hội thoại nào trong file ghi âm (Gemini không phát hiện giọng nói)".into());
        }
        all_segments.sort_by(|left, right| left.ts.cmp(&right.ts));
        data.duration_sec = data.duration_sec.max(duration_sec);
        archive_current_transcript(&mut data);
        data.chunks = vec![Chunk {
            started_at: data.created_at.clone(),
            ended_at: data.ended_at.clone(),
            engine: "gemini".to_string(),
            source_lang: data.source_lang.clone(),
            target_lang: data.target_lang.clone(),
            segments: all_segments,
        }];
        data.engine = "gemini".to_string();
        data.retranscribed_at = Some(chrono::Local::now().to_rfc3339());
        emit_audio_transcript_progress(&app, &id, "save", "Đang ghi Logs mới vào ổ đĩa...", 95);
        let md = rebuild_session_markdown(&data);
        let json_bytes = serde_json::to_vec_pretty(&data)
            .map_err(|e| format!("Serialize transcript failed: {}", e))?;
        write_atomic(&json_path, &json_bytes)?;
        write_atomic(&md_path, md.as_bytes())?;
        return Ok(SessionReadResult { md, json: data });
    }

    let upload_start = start_gemini_audio_upload(
        &client,
        &api_key,
        audio_size,
        mime_type,
        "Meet Minder recording",
    )
    .await
    .map_err(|error| format!("Start Gemini audio upload failed: {}", error))?;
    if !upload_start.status().is_success() {
        let status = upload_start.status();
        return Err(gemini_error(
            status,
            upload_start.text().await.unwrap_or_default(),
        ));
    }
    emit_audio_transcript_progress(
        &app,
        &id,
        "upload",
        "Gemini đã sẵn sàng nhận file ghi âm...",
        18,
    );
    let upload_url = upload_start
        .headers()
        .get("x-goog-upload-url")
        .and_then(|value| value.to_str().ok())
        .map(str::to_string)
        .ok_or("Gemini did not provide an upload URL")?;

    if cancel_flag.load(std::sync::atomic::Ordering::SeqCst) {
        return Err("Quá trình Re-transcript đã bị hủy".into());
    }

    let upload_file = tokio::fs::File::open(&audio_path)
        .await
        .map_err(|e| format!("Open audio recording for upload failed: {}", e))?;
    let upload_finish = client
        .post(&upload_url)
        .header("X-Goog-Upload-Offset", "0")
        .header("X-Goog-Upload-Command", "upload, finalize")
        .header("Content-Type", mime_type)
        .header("Content-Length", audio_size.to_string())
        .body(upload_file)
        .send()
        .await
        .map_err(|e| {
            format!(
                "Upload audio to Gemini failed: {}",
                gemini_transport_error(&e)
            )
        })?;
    if !upload_finish.status().is_success() {
        let status = upload_finish.status();
        return Err(gemini_error(
            status,
            upload_finish.text().await.unwrap_or_default(),
        ));
    }
    emit_audio_transcript_progress(
        &app,
        &id,
        "transcribe",
        "Đã upload file. Gemini đang xử lý nội dung audio...",
        35,
    );
    let mut file: Value = upload_finish
        .json()
        .await
        .map_err(|e| format!("Read Gemini upload response failed: {}", e))?;
    let file_name = file
        .get("file")
        .and_then(|f| f.get("name"))
        .and_then(Value::as_str)
        .ok_or("Gemini upload response has no file name")?
        .to_string();

    // Audio files may need a short processing period before they can be sent to
    // a model. Poll at most two minutes so a stuck remote job never hangs the UI.
    for _ in 0..120 {
        if cancel_flag.load(std::sync::atomic::Ordering::SeqCst) {
            let _ = client
                .delete(format!(
                    "https://generativelanguage.googleapis.com/v1beta/{}?key={}",
                    file_name,
                    api_key.trim()
                ))
                .send()
                .await;
            return Err("Quá trình Re-transcript đã bị hủy".into());
        }
        let state = file
            .get("file")
            .and_then(|f| f.get("state"))
            .and_then(Value::as_str)
            .unwrap_or("ACTIVE");
        if state == "ACTIVE" {
            break;
        }
        if state == "FAILED" {
            return Err("Gemini could not process this audio recording".into());
        }
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        let poll = client
            .get(format!(
                "https://generativelanguage.googleapis.com/v1beta/{}?key={}",
                file_name,
                api_key.trim()
            ))
            .send()
            .await
            .map_err(|e| {
                format!(
                    "Check Gemini audio upload failed: {}",
                    gemini_transport_error(&e)
                )
            })?;
        if !poll.status().is_success() {
            let status = poll.status();
            return Err(gemini_error(status, poll.text().await.unwrap_or_default()));
        }
        file = poll
            .json()
            .await
            .map_err(|e| format!("Read Gemini file status failed: {}", e))?;
        if file.get("state").is_some() {
            file = serde_json::json!({ "file": file });
        }
    }
    let file_uri = file
        .get("file")
        .and_then(|f| f.get("uri"))
        .and_then(Value::as_str)
        .ok_or("Gemini upload response has no file URI")?
        .to_string();
    emit_audio_transcript_progress(
        &app,
        &id,
        "transcribe",
        "Audio đã sẵn sàng. Gemini đang tạo transcript và bản dịch...",
        48,
    );
    let prompt = format!(
        "Transcribe this meeting recording accurately. The spoken/source language is {source_name} (language code: {}). Split the transcript into short chronological segments, keeping all meaningful speech. Return JSON only, with this exact schema: {{\"segments\":[{{\"start_sec\":0,\"text\":\"original speech\",\"translation\":\"\"}}]}}. start_sec must be the approximate offset in seconds.{}",
        data.source_lang, translation_instruction
    );

    emit_audio_transcript_progress(
        &app,
        &id,
        "transcribe",
        "Gemini đang xử lý toàn bộ file; API chưa trả transcript từng đoạn...",
        55,
    );
    let generated = generate_gemini_audio_transcript(
        &client,
        &api_key,
        mime_type,
        &file_uri,
        &prompt,
        &cancel_flag,
    )
    .await;
    // Best-effort cleanup of the temporary file stored by Gemini.
    delete_gemini_audio_file(&client, &api_key, &file_name).await;

    if cancel_flag.load(std::sync::atomic::Ordering::SeqCst) {
        return Err("Quá trình Re-transcript đã bị hủy".into());
    }

    emit_audio_transcript_progress(
        &app,
        &id,
        "transcribe",
        "Gemini đã trả kết quả. Đang phân tích các đoạn thoại...",
        82,
    );
    let segments = parse_gemini_transcript(&generated?)?;
    if segments.is_empty() {
        return Err("Không tìm thấy đoạn hội thoại nào trong file ghi âm (Gemini không phát hiện giọng nói)".into());
    }
    emit_audio_transcript_progress(
        &app,
        &id,
        "save",
        &format!(
            "Đã nhận {} đoạn thoại. Đang chuẩn bị lưu Logs...",
            segments.len()
        ),
        90,
    );
    archive_current_transcript(&mut data);
    data.chunks = vec![Chunk {
        started_at: data.created_at.clone(),
        ended_at: data.ended_at.clone(),
        engine: "gemini".to_string(),
        source_lang: data.source_lang.clone(),
        target_lang: data.target_lang.clone(),
        segments,
    }];
    data.engine = "gemini".to_string();
    data.retranscribed_at = Some(chrono::Local::now().to_rfc3339());
    emit_audio_transcript_progress(&app, &id, "save", "Đang ghi Logs mới vào ổ đĩa...", 95);
    let md = rebuild_session_markdown(&data);
    let json_bytes = serde_json::to_vec_pretty(&data)
        .map_err(|e| format!("Serialize transcript failed: {}", e))?;
    write_atomic(&json_path, &json_bytes)?;
    write_atomic(&md_path, md.as_bytes())?;
    Ok(SessionReadResult { md, json: data })
}

#[allow(dead_code)]
#[derive(Deserialize)]
struct GeminiImportPayload {
    #[serde(default)]
    detected_language: Option<String>,
    #[serde(default)]
    segments: Vec<GeminiTranscriptSegment>,
}

#[allow(dead_code)]
fn build_import_result(
    raw_lang: Option<String>,
    mut segments: Vec<Segment>,
) -> Result<(String, String, Vec<Segment>), String> {
    if segments.is_empty() {
        return Err("Gemini did not return any transcript segments".into());
    }

    let lang_str = raw_lang.unwrap_or_default().trim().to_lowercase();
    let (source_lang, target_lang) = if lang_str.contains("vi") || lang_str.contains("viet") {
        for s in &mut segments {
            if s.tgt == s.src {
                s.tgt.clear();
            }
        }
        ("vi".to_string(), "".to_string())
    } else if lang_str.contains("ja") || lang_str.contains("japan") || lang_str.contains("nihon") {
        ("ja".to_string(), "vi".to_string())
    } else if lang_str.contains("en") || lang_str.contains("eng") {
        ("en".to_string(), "vi".to_string())
    } else if lang_str.contains("zh") || lang_str.contains("chin") {
        ("zh".to_string(), "vi".to_string())
    } else if lang_str.contains("ko") || lang_str.contains("korean") {
        ("ko".to_string(), "vi".to_string())
    } else if !lang_str.is_empty() {
        (lang_str, "vi".to_string())
    } else {
        let has_translation = segments.iter().any(|s| !s.tgt.is_empty() && s.tgt != s.src);
        if has_translation {
            ("auto".to_string(), "vi".to_string())
        } else {
            ("vi".to_string(), "".to_string())
        }
    };

    Ok((source_lang, target_lang, segments))
}

#[allow(dead_code)]
fn parse_gemini_import(text: &str) -> Result<(String, String, Vec<Segment>), String> {
    let trimmed = clean_gemini_json(text);

    // Tier 1: Direct serde parsing
    if let Ok(payload) = serde_json::from_str::<GeminiImportPayload>(trimmed) {
        let segs = build_segments_from_raw(payload.segments);
        if let Ok(res) = build_import_result(payload.detected_language, segs) {
            return Ok(res);
        }
    }

    // Tier 2: Repaired JSON parsing
    if let Some(repaired) = try_repair_truncated_json(trimmed) {
        if let Ok(payload) = serde_json::from_str::<GeminiImportPayload>(&repaired) {
            let segs = build_segments_from_raw(payload.segments);
            if let Ok(res) = build_import_result(payload.detected_language, segs) {
                eprintln!("[session_store] Warning: salvaged segments from repaired Gemini import");
                return Ok(res);
            }
        }
    }

    // Tier 3: Chunk-by-chunk fallback extraction (handles unescaped quotes & broken tokens)
    let segs = extract_segments_fallback(trimmed);
    if !segs.is_empty() {
        let detected = extract_detected_language(trimmed);
        if let Ok(res) = build_import_result(detected, segs) {
            eprintln!(
                "[session_store] Warning: extracted segments via fallback scanner for import"
            );
            return Ok(res);
        }
    }

    Err("Gemini did not return any transcript segments".into())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn import_audio_session(
    app: AppHandle,
    id: String,
    file_path: String,
    title: String,
    customer_id: Option<String>,
    project_id: Option<String>,
    category: Option<String>,
    tags: Vec<String>,
    scope: Option<String>,
    api_key: String,
) -> Result<SessionReadResult, String> {
    validate_id(&id)?;
    if api_key.trim().is_empty() {
        return Err("Gemini API key is empty".into());
    }
    let clean_scope = scope.and_then(|value| {
        let value = value.trim().to_string();
        (!value.is_empty()).then_some(value)
    });
    let source_path = PathBuf::from(file_path.trim());
    if !source_path.exists() {
        return Err("File ghi âm không tồn tại".into());
    }
    let extension = source_path
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_lowercase();
    if !SUPPORTED_AUDIO_EXTS.contains(&extension.as_str()) {
        return Err(format!(
            "Định dạng .{} không được hỗ trợ",
            if extension.is_empty() {
                "(không có phần mở rộng)"
            } else {
                &extension
            }
        ));
    }
    let audio_size = fs::metadata(&source_path)
        .map_err(|error| format!("Không thể đọc thông tin file ghi âm: {}", error))?
        .len();
    if audio_size <= 44 {
        return Err("File ghi âm trống hoặc không hợp lệ".into());
    }

    let dir = sessions_dir(&app)?;
    let (md_path, json_path) = session_paths(&dir, &id);
    fs::create_dir_all(records_dir(&dir))
        .map_err(|error| format!("Không thể tạo thư mục records: {}", error))?;
    fs::create_dir_all(audio_dir(&dir))
        .map_err(|error| format!("Không thể tạo thư mục audio: {}", error))?;
    let dest_audio_path = audio_dir(&dir).join(format!("session-{}.{}", id, extension));

    let (cancel_flag, _guard) = register_retranscribe_cancel(&id)?;
    let duration_sec = required_audio_duration(&source_path)?;
    emit_audio_transcript_progress(
        &app,
        &id,
        "upload",
        "Đang chuẩn bị file cho Gemini Live Translate...",
        10,
    );

    let mut segments = Vec::new();
    if duration_sec.ceil() as u64 > GEMINI_LIVE_CHUNK_THRESHOLD_SECONDS {
        let (_workspace, chunks) = create_audio_chunks_with_size(
            &source_path,
            duration_sec,
            &id,
            GEMINI_LIVE_CHUNK_SECONDS,
        )?;
        let total_parts = chunks.len();
        for (index, (chunk_path, start_sec, _length_sec)) in chunks.iter().enumerate() {
            let mut part = retranscribe_live_part(
                &app,
                &id,
                &api_key,
                "auto",
                "vi",
                chunk_path,
                *start_sec,
                index,
                total_parts,
                cancel_flag.clone(),
            )
            .await?;
            segments.append(&mut part);
        }
    } else {
        segments = retranscribe_live_part(
            &app,
            &id,
            &api_key,
            "auto",
            "vi",
            &source_path,
            0,
            0,
            1,
            cancel_flag,
        )
        .await?;
    }
    if segments.is_empty() {
        return Err("Gemini Live Translate không trả về đoạn hội thoại nào".into());
    }
    segments.sort_by_key(|segment| timestamp_seconds(&segment.ts).unwrap_or(0));
    tokio::fs::copy(&source_path, &dest_audio_path)
        .await
        .map_err(|error| format!("Lưu file ghi âm thất bại: {}", error))?;

    let looks_vietnamese = segments
        .iter()
        .filter(|segment| !segment.src.trim().is_empty())
        .count()
        > 0
        && segments
            .iter()
            .filter(|segment| {
                !segment.src.trim().is_empty()
                    && normalized_import_text(&segment.src) == normalized_import_text(&segment.tgt)
            })
            .count()
            * 2
            >= segments
                .iter()
                .filter(|segment| !segment.src.trim().is_empty())
                .count();
    let (source_lang, target_lang) = if looks_vietnamese {
        for segment in &mut segments {
            segment.tgt.clear();
        }
        ("vi".to_string(), String::new())
    } else {
        ("auto".to_string(), "vi".to_string())
    };
    let now = chrono::Local::now().to_rfc3339();
    let final_title = if title.trim().is_empty() {
        source_path
            .file_stem()
            .map(|value| value.to_string_lossy().to_string())
            .unwrap_or_else(|| "Cuộc họp import".to_string())
    } else {
        title
    };
    let data = SessionData {
        id: id.clone(),
        created_at: now.clone(),
        ended_at: Some(now.clone()),
        title: sanitize_title(&final_title),
        engine: "gemini-live-translate".to_string(),
        source_lang: source_lang.clone(),
        target_lang: target_lang.clone(),
        duration_sec: duration_sec.ceil() as u64,
        transcript_history: Vec::new(),
        diagnostics: Vec::new(),
        chunks: vec![Chunk {
            started_at: now.clone(),
            ended_at: Some(now.clone()),
            engine: "gemini-live-translate".to_string(),
            source_lang,
            target_lang,
            segments,
        }],
        notes: None,
        note_images: Vec::new(),
        tags,
        customer_id,
        project_id,
        category,
        scope: clean_scope,
        meeting_minutes_template_id: None,
        notes_by_minutes_template: HashMap::new(),
        meeting_minutes: None,
        meeting_minutes_lang: None,
        meeting_minutes_ja: None,
        meeting_minutes_vi: None,
        meeting_minutes_en: None,
        retranscribed_at: Some(now),
        transcript_status: Some("completed".to_string()),
        transcript_error: None,
    };
    emit_audio_transcript_progress(&app, &id, "save", "Đang lưu Meeting Logs mới...", 95);
    let md = rebuild_session_markdown(&data);
    let json_bytes = serde_json::to_vec_pretty(&data)
        .map_err(|error| format!("Serialize transcript failed: {}", error))?;
    write_atomic(&json_path, &json_bytes)?;
    write_atomic(&md_path, md.as_bytes())?;
    Ok(SessionReadResult { md, json: data })
}

#[allow(clippy::too_many_arguments)]
#[allow(dead_code)]
async fn import_audio_session_legacy(
    app: AppHandle,
    id: String,
    file_path: String,
    title: String,
    customer_id: Option<String>,
    project_id: Option<String>,
    category: Option<String>,
    tags: Vec<String>,
    scope: Option<String>,
    api_key: String,
) -> Result<SessionReadResult, String> {
    validate_id(&id)?;
    if api_key.trim().is_empty() {
        return Err("Gemini API key is empty".into());
    }
    let clean_scope = scope.and_then(|s| {
        let trimmed = s.trim().to_string();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed)
        }
    });
    let src_path = PathBuf::from(file_path.trim());
    if !src_path.exists() {
        return Err("File ghi âm không tồn tại".into());
    }
    let ext = src_path
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_lowercase();
    let mime_type = audio_mime_type(&ext);

    if !SUPPORTED_AUDIO_EXTS.contains(&ext.as_str()) {
        return Err(format!(
            "Định dạng .{} không được hỗ trợ",
            if ext.is_empty() {
                "(không có phần mở rộng)"
            } else {
                &ext
            }
        ));
    }
    let audio_size = fs::metadata(&src_path)
        .map_err(|e| format!("Không thể đọc thông tin file ghi âm: {}", e))?
        .len();
    if audio_size <= 44 {
        return Err("File ghi âm trống hoặc không hợp lệ".into());
    }

    let dir = sessions_dir(&app)?;
    let (md_path, json_path) = session_paths(&dir, &id);
    fs::create_dir_all(records_dir(&dir))
        .map_err(|e| format!("Không thể tạo thư mục records: {}", e))?;
    fs::create_dir_all(audio_dir(&dir))
        .map_err(|e| format!("Không thể tạo thư mục audio: {}", e))?;
    let dest_audio_path = audio_dir(&dir).join(format!("session-{}.{}", id, ext));

    let cancel_flag = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    {
        let mut map = RETRANSCRIBE_CANCEL_MAP.lock().map_err(|e| e.to_string())?;
        map.insert(id.clone(), cancel_flag.clone());
    }
    let _guard = RetranscribeGuard(id.clone());

    if cancel_flag.load(std::sync::atomic::Ordering::SeqCst) {
        return Err("Quá trình Import đã bị hủy".into());
    }

    emit_audio_transcript_progress(
        &app,
        &id,
        "upload",
        "Đang khởi tạo phiên upload với Gemini...",
        10,
    );

    let client = reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(45))
        .timeout(std::time::Duration::from_secs(1800))
        .build()
        .unwrap_or_else(|_| reqwest::Client::new());

    let duration_sec = required_audio_duration(&src_path)?.ceil() as u64;
    if duration_sec > AUDIO_CHUNK_THRESHOLD_SECONDS {
        let (_workspace, chunks) = create_audio_chunks(&src_path, duration_sec as f64, &id)?;
        let total_chunks = chunks.len();
        let mut all_segments = Vec::new();
        let mut detected_source = None;
        let mut detected_target = None;
        for (index, (chunk_path, start_sec, length_sec)) in chunks.iter().enumerate() {
            if cancel_flag.load(std::sync::atomic::Ordering::SeqCst) {
                return Err("Quá trình Import đã bị hủy".into());
            }
            emit_audio_transcript_progress(
                &app,
                &id,
                "transcribe",
                &format!(
                    "Đang xử lý phần {}/{} ({}–{})...",
                    index + 1,
                    total_chunks,
                    format_duration_str(*start_sec),
                    format_duration_str(*start_sec + *length_sec)
                ),
                20 + ((index as u64 * 65) / total_chunks as u64) as u8,
            );
            let uploaded = upload_gemini_audio_file(
                &client,
                &api_key,
                chunk_path,
                "audio/wav",
                &format!(
                    "Meet Minder imported recording part {}/{}",
                    index + 1,
                    total_chunks
                ),
            )
            .await?;
            let prompt = format!(
                "Transcribe only the audio in this chunk of a meeting recording. Automatically detect the primary spoken language. This chunk covers absolute time {} through {} in the original recording. Split into short chronological segments and keep all meaningful speech. start_sec must be the absolute offset from the original recording, not the offset inside this chunk. If the language is Vietnamese, set detected_language to vi and leave translation empty. Otherwise set detected_language to the language code and translate every segment accurately into Vietnamese. Return JSON only with this exact schema: {{\"detected_language\":\"vi|ja|en|...\",\"segments\":[{{\"start_sec\":0,\"text\":\"original speech\",\"translation\":\"Vietnamese translation\"}}]}}.",
                format_duration_str(*start_sec),
                format_duration_str(*start_sec + *length_sec),
            );
            let generated = generate_gemini_audio_transcript(
                &client,
                &api_key,
                "audio/wav",
                &uploaded.file_uri,
                &prompt,
                &cancel_flag,
            )
            .await;
            let _ = client
                .delete(format!(
                    "https://generativelanguage.googleapis.com/v1beta/{}",
                    uploaded.file_name
                ))
                .query(&[("key", api_key.trim())])
                .send()
                .await;
            let generated = generated?;
            let (source_lang, target_lang, mut part_segments) = parse_gemini_import(&generated)?;
            normalize_chunk_timestamps(&mut part_segments, *start_sec);
            if detected_source.is_none() {
                detected_source = Some(source_lang);
                detected_target = Some(target_lang);
            }
            all_segments.append(&mut part_segments);
            emit_audio_transcript_progress(
                &app,
                &id,
                "transcribe",
                &format!(
                    "Đã nhận {} đoạn từ phần {}/{}.",
                    all_segments.len(),
                    index + 1,
                    total_chunks
                ),
                20 + (((index + 1) as u64 * 65) / total_chunks as u64) as u8,
            );
        }
        if all_segments.is_empty() {
            return Err("Gemini không trả về đoạn transcript nào".into());
        }
        all_segments.sort_by(|left, right| left.ts.cmp(&right.ts));
        tokio::fs::copy(&src_path, &dest_audio_path)
            .await
            .map_err(|e| format!("Lưu file ghi âm thất bại: {}", e))?;
        let now = chrono::Local::now().to_rfc3339();
        let source_lang = detected_source.unwrap_or_else(|| "auto".to_string());
        let target_lang = detected_target.unwrap_or_default();
        let final_title = if title.trim().is_empty() {
            src_path
                .file_stem()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_else(|| "Cuộc họp import".to_string())
        } else {
            title.clone()
        };
        let data = SessionData {
            id: id.clone(),
            created_at: now.clone(),
            ended_at: Some(now.clone()),
            title: sanitize_title(&final_title),
            engine: "gemini".to_string(),
            source_lang: source_lang.clone(),
            target_lang: target_lang.clone(),
            duration_sec,
            transcript_history: Vec::new(),
            diagnostics: Vec::new(),
            chunks: vec![Chunk {
                started_at: now.clone(),
                ended_at: Some(now.clone()),
                engine: "gemini".to_string(),
                source_lang,
                target_lang,
                segments: all_segments,
            }],
            notes: None,
            note_images: Vec::new(),
            tags,
            customer_id,
            project_id,
            category,
            scope: clean_scope.clone(),
            meeting_minutes_template_id: None,
            notes_by_minutes_template: HashMap::new(),
            meeting_minutes: None,
            meeting_minutes_lang: None,
            meeting_minutes_ja: None,
            meeting_minutes_vi: None,
            meeting_minutes_en: None,
            retranscribed_at: Some(now),
            transcript_status: Some("completed".to_string()),
            transcript_error: None,
        };
        emit_audio_transcript_progress(&app, &id, "save", "Đang ghi Logs mới vào ổ đĩa...", 95);
        let md = rebuild_session_markdown(&data);
        let json_bytes = serde_json::to_vec_pretty(&data)
            .map_err(|e| format!("Serialize transcript failed: {}", e))?;
        write_atomic(&json_path, &json_bytes)?;
        write_atomic(&md_path, md.as_bytes())?;
        return Ok(SessionReadResult { md, json: data });
    }

    let upload_start = start_gemini_audio_upload(
        &client,
        &api_key,
        audio_size,
        mime_type,
        "Meet Minder imported recording",
    )
    .await
    .map_err(|error| format!("Start Gemini audio upload failed: {}", error))?;

    if !upload_start.status().is_success() {
        let status = upload_start.status();
        return Err(gemini_error(
            status,
            upload_start.text().await.unwrap_or_default(),
        ));
    }
    emit_audio_transcript_progress(
        &app,
        &id,
        "upload",
        "Gemini đã sẵn sàng nhận file ghi âm...",
        18,
    );

    let upload_url = upload_start
        .headers()
        .get("x-goog-upload-url")
        .and_then(|value| value.to_str().ok())
        .map(str::to_string)
        .ok_or("Gemini did not provide an upload URL")?;

    if cancel_flag.load(std::sync::atomic::Ordering::SeqCst) {
        return Err("Quá trình Import đã bị hủy".into());
    }

    let upload_file = tokio::fs::File::open(&src_path)
        .await
        .map_err(|e| format!("Không thể mở file ghi âm để upload: {}", e))?;
    let upload_finish = client
        .post(&upload_url)
        .header("X-Goog-Upload-Offset", "0")
        .header("X-Goog-Upload-Command", "upload, finalize")
        .header("Content-Type", mime_type)
        .header("Content-Length", audio_size.to_string())
        .body(upload_file)
        .send()
        .await
        .map_err(|e| {
            format!(
                "Upload audio to Gemini failed: {}",
                gemini_transport_error(&e)
            )
        })?;

    if !upload_finish.status().is_success() {
        let status = upload_finish.status();
        return Err(gemini_error(
            status,
            upload_finish.text().await.unwrap_or_default(),
        ));
    }
    emit_audio_transcript_progress(
        &app,
        &id,
        "transcribe",
        "Đã upload file. Gemini đang xử lý nội dung audio...",
        35,
    );

    let mut file: Value = upload_finish
        .json()
        .await
        .map_err(|e| format!("Read Gemini upload response failed: {}", e))?;
    let file_name = file
        .get("file")
        .and_then(|f| f.get("name"))
        .and_then(Value::as_str)
        .ok_or("Gemini upload response has no file name")?
        .to_string();

    // Poll Gemini file processing
    for _ in 0..120 {
        if cancel_flag.load(std::sync::atomic::Ordering::SeqCst) {
            let _ = client
                .delete(format!(
                    "https://generativelanguage.googleapis.com/v1beta/{}?key={}",
                    file_name,
                    api_key.trim()
                ))
                .send()
                .await;
            return Err("Quá trình Import đã bị hủy".into());
        }
        let state = file
            .get("file")
            .and_then(|f| f.get("state"))
            .and_then(Value::as_str)
            .unwrap_or("ACTIVE");
        if state == "ACTIVE" {
            break;
        }
        if state == "FAILED" {
            return Err("Gemini could not process this audio recording".into());
        }
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        let poll = client
            .get(format!(
                "https://generativelanguage.googleapis.com/v1beta/{}?key={}",
                file_name,
                api_key.trim()
            ))
            .send()
            .await
            .map_err(|e| {
                format!(
                    "Check Gemini audio upload failed: {}",
                    gemini_transport_error(&e)
                )
            })?;
        if !poll.status().is_success() {
            let status = poll.status();
            return Err(gemini_error(status, poll.text().await.unwrap_or_default()));
        }
        file = poll
            .json()
            .await
            .map_err(|e| format!("Read Gemini file status failed: {}", e))?;
        if file.get("state").is_some() {
            file = serde_json::json!({ "file": file });
        }
    }

    let file_uri = file
        .get("file")
        .and_then(|f| f.get("uri"))
        .and_then(Value::as_str)
        .ok_or("Gemini upload response has no file URI")?
        .to_string();
    emit_audio_transcript_progress(
        &app,
        &id,
        "transcribe",
        "Audio đã sẵn sàng. Gemini đang tạo transcript và bản dịch...",
        48,
    );

    let prompt = "Transcribe this meeting audio recording accurately.
First, automatically detect the primary spoken language of the audio recording (e.g. 'vi', 'ja', 'en', 'zh', 'ko', etc.).
Split the transcript into short chronological segments, keeping all meaningful speech.
If the primary detected language is Vietnamese ('vi'):
- Set \"detected_language\" to \"vi\".
- Put the original spoken speech into \"text\".
- Set \"translation\" to \"\".
If the primary detected language is NOT Vietnamese (e.g. 'ja', 'en', 'zh', 'ko', etc.):
- Set \"detected_language\" to the language code (e.g. 'ja', 'en', 'zh', 'ko').
- Put the original spoken speech in that language into \"text\".
- Translate every segment accurately and naturally into Vietnamese and put it into \"translation\".
Return JSON only, with this exact schema:
{
  \"detected_language\": \"vi|ja|en|...\",
  \"segments\": [
    {\"start_sec\": 0, \"text\": \"original speech\", \"translation\": \"Vietnamese translation\"}
  ]
}
start_sec must be the approximate offset in seconds.";

    emit_audio_transcript_progress(
        &app,
        &id,
        "transcribe",
        "Gemini đang xử lý toàn bộ file; API chưa trả transcript từng đoạn...",
        55,
    );
    let generated = generate_gemini_audio_transcript(
        &client,
        &api_key,
        mime_type,
        &file_uri,
        prompt,
        &cancel_flag,
    )
    .await;

    // Best-effort cleanup of remote file
    delete_gemini_audio_file(&client, &api_key, &file_name).await;

    if cancel_flag.load(std::sync::atomic::Ordering::SeqCst) {
        return Err("Quá trình Import đã bị hủy".into());
    }

    emit_audio_transcript_progress(
        &app,
        &id,
        "transcribe",
        "Gemini đã trả kết quả. Đang phân tích các đoạn thoại...",
        82,
    );
    let generated_text = generated?;

    let (source_lang, target_lang, segments) = parse_gemini_import(&generated_text)?;
    emit_audio_transcript_progress(
        &app,
        &id,
        "save",
        &format!(
            "Đã nhận {} đoạn thoại. Đang chuẩn bị lưu Logs...",
            segments.len()
        ),
        90,
    );

    // Copy the local audio file into sessions directory
    if let Err(e) = tokio::fs::copy(&src_path, &dest_audio_path).await {
        return Err(format!("Lưu file ghi âm thất bại: {}", e));
    }

    let now = chrono::Local::now().to_rfc3339();
    let max_start_sec = segments
        .last()
        .and_then(|s| {
            let parts: Vec<&str> = s.ts.split(':').collect();
            if parts.len() == 3 {
                let h: u64 = parts[0].parse().unwrap_or(0);
                let m: u64 = parts[1].parse().unwrap_or(0);
                let sec: u64 = parts[2].parse().unwrap_or(0);
                Some(h * 3600 + m * 60 + sec)
            } else {
                None
            }
        })
        .unwrap_or(0);
    let duration_sec = max_start_sec + 5;

    let final_title = if title.trim().is_empty() {
        src_path
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| "Cuộc họp import".to_string())
    } else {
        title
    };

    let data = SessionData {
        id: id.clone(),
        created_at: now.clone(),
        ended_at: Some(now.clone()),
        title: sanitize_title(&final_title),
        engine: "gemini".to_string(),
        source_lang: source_lang.clone(),
        target_lang: target_lang.clone(),
        duration_sec,
        transcript_history: Vec::new(),
        diagnostics: Vec::new(),
        chunks: vec![Chunk {
            started_at: now.clone(),
            ended_at: Some(now.clone()),
            engine: "gemini".to_string(),
            source_lang: source_lang.clone(),
            target_lang: target_lang.clone(),
            segments,
        }],
        notes: None,
        note_images: Vec::new(),
        tags,
        customer_id,
        project_id,
        category,
        scope: clean_scope.clone(),
        meeting_minutes_template_id: None,
        notes_by_minutes_template: HashMap::new(),
        meeting_minutes: None,
        meeting_minutes_lang: None,
        meeting_minutes_ja: None,
        meeting_minutes_vi: None,
        meeting_minutes_en: None,
        retranscribed_at: Some(now),
        transcript_status: Some("completed".to_string()),
        transcript_error: None,
    };

    emit_audio_transcript_progress(&app, &id, "save", "Đang ghi Logs mới vào ổ đĩa...", 95);
    let md = rebuild_session_markdown(&data);
    let json_bytes = serde_json::to_vec_pretty(&data)
        .map_err(|e| format!("Serialize transcript failed: {}", e))?;
    write_atomic(&json_path, &json_bytes)?;
    write_atomic(&md_path, md.as_bytes())?;
    Ok(SessionReadResult { md, json: data })
}

#[derive(Serialize, Clone, Debug)]
pub struct AudioCleanupPreview {
    pub cutoff_at: String,
    pub total_files: usize,
    pub total_size_bytes: u64,
    pub linked_files: usize,
    pub linked_size_bytes: u64,
    pub orphan_files: usize,
    pub orphan_size_bytes: u64,
    pub unknown_date_files: usize,
}

#[derive(Serialize, Clone, Debug)]
pub struct AudioCleanupResult {
    pub deleted_files: usize,
    pub deleted_size_bytes: u64,
    pub failed_files: Vec<String>,
}

#[derive(Clone, Debug)]
struct AudioCleanupCandidate {
    path: PathBuf,
    size_bytes: u64,
    linked: bool,
}

fn parse_session_date(value: &str) -> Option<DateTime<Utc>> {
    if let Ok(parsed) = DateTime::parse_from_rfc3339(value) {
        return Some(parsed.with_timezone(&Utc));
    }
    for format in ["%Y-%m-%d %H-%M-%S", "%Y-%m-%d %H:%M:%S"] {
        if let Ok(parsed) = NaiveDateTime::parse_from_str(value, format) {
            return Some(parsed.and_utc());
        }
    }
    None
}

fn retention_cutoff(retention: &str, now: DateTime<Utc>) -> Result<DateTime<Utc>, String> {
    let cutoff = match retention {
        "1w" => now.checked_sub_signed(chrono::Duration::weeks(1)),
        "1m" => now.checked_sub_months(Months::new(1)),
        "3m" => now.checked_sub_months(Months::new(3)),
        "6m" => now.checked_sub_months(Months::new(6)),
        _ => return Err("Invalid audio retention period".into()),
    };
    cutoff.ok_or_else(|| "Could not calculate audio retention cutoff".into())
}

fn collect_audio_cleanup_candidates(
    root: &Path,
    session_dates: &HashMap<String, Option<DateTime<Utc>>>,
    cutoff: DateTime<Utc>,
) -> Result<(Vec<AudioCleanupCandidate>, usize), String> {
    let mut files = Vec::new();
    let mut seen_paths = std::collections::HashSet::new();
    let mut unknown_date_files = 0;

    for base in [audio_dir(root), root.to_path_buf()] {
        let entries = match fs::read_dir(&base) {
            Ok(entries) => entries,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => return Err(format!("Could not read audio folder: {error}")),
        };
        for entry in entries {
            let entry = entry.map_err(|error| format!("Could not read audio entry: {error}"))?;
            if !entry
                .file_type()
                .map_err(|error| format!("Could not inspect audio file: {error}"))?
                .is_file()
            {
                continue;
            }
            let path = entry.path();
            if !seen_paths.insert(path.clone()) {
                continue;
            }
            let Some(extension) = path.extension().and_then(|value| value.to_str()) else {
                continue;
            };
            if !SUPPORTED_AUDIO_EXTS
                .iter()
                .any(|supported| extension.eq_ignore_ascii_case(supported))
            {
                continue;
            }
            let Some(stem) = path.file_stem().and_then(|value| value.to_str()) else {
                continue;
            };
            let Some(id) = stem.strip_prefix("session-") else {
                continue;
            };

            let linked_date = session_dates.get(id);
            let (linked, created_at) = match linked_date {
                Some(Some(date)) => (true, Some(*date)),
                Some(None) => (true, None),
                None => {
                    let modified = fs::metadata(&path)
                        .and_then(|metadata| metadata.modified())
                        .ok()
                        .map(DateTime::<Utc>::from);
                    (false, modified)
                }
            };
            let Some(created_at) = created_at else {
                unknown_date_files += 1;
                continue;
            };
            if created_at >= cutoff {
                continue;
            }
            let metadata = fs::metadata(&path)
                .map_err(|error| format!("Could not inspect audio file: {error}"))?;
            files.push(AudioCleanupCandidate {
                path,
                size_bytes: metadata.len(),
                linked,
            });
        }
    }
    Ok((files, unknown_date_files))
}

fn session_date_map(app: &AppHandle) -> Result<HashMap<String, Option<DateTime<Utc>>>, String> {
    Ok(list_sessions_inner(app)?
        .into_iter()
        .map(|session| {
            let date = parse_session_date(&session.created_at);
            (session.id, date)
        })
        .collect())
}

fn audio_cleanup_preview_inner(
    app: &AppHandle,
    retention: &str,
) -> Result<AudioCleanupPreview, String> {
    let cutoff = retention_cutoff(retention, Utc::now())?;
    let root = sessions_dir(app)?;
    let dates = session_date_map(app)?;
    let (files, unknown_date_files) = collect_audio_cleanup_candidates(&root, &dates, cutoff)?;
    let mut preview = AudioCleanupPreview {
        cutoff_at: cutoff.to_rfc3339(),
        total_files: files.len(),
        total_size_bytes: 0,
        linked_files: 0,
        linked_size_bytes: 0,
        orphan_files: 0,
        orphan_size_bytes: 0,
        unknown_date_files,
    };
    for file in files {
        preview.total_size_bytes += file.size_bytes;
        if file.linked {
            preview.linked_files += 1;
            preview.linked_size_bytes += file.size_bytes;
        } else {
            preview.orphan_files += 1;
            preview.orphan_size_bytes += file.size_bytes;
        }
    }
    Ok(preview)
}

#[tauri::command]
pub async fn preview_audio_cleanup(
    app: AppHandle,
    retention: String,
) -> Result<AudioCleanupPreview, String> {
    tokio::task::spawn_blocking(move || audio_cleanup_preview_inner(&app, &retention))
        .await
        .map_err(|error| format!("Task join error: {error}"))?
}

#[tauri::command]
pub async fn cleanup_old_audio(
    app: AppHandle,
    retention: String,
) -> Result<AudioCleanupResult, String> {
    tokio::task::spawn_blocking(move || {
        let cutoff = retention_cutoff(&retention, Utc::now())?;
        let root = sessions_dir(&app)?;
        let dates = session_date_map(&app)?;
        let (candidates, _) = collect_audio_cleanup_candidates(&root, &dates, cutoff)?;
        let mut result = AudioCleanupResult {
            deleted_files: 0,
            deleted_size_bytes: 0,
            failed_files: Vec::new(),
        };
        for candidate in candidates {
            match fs::remove_file(&candidate.path) {
                Ok(()) => {
                    result.deleted_files += 1;
                    result.deleted_size_bytes += candidate.size_bytes;
                }
                Err(error) => result.failed_files.push(format!(
                    "{}: {error}",
                    candidate
                        .path
                        .file_name()
                        .unwrap_or_default()
                        .to_string_lossy()
                )),
            }
        }
        Ok(result)
    })
    .await
    .map_err(|error| format!("Task join error: {error}"))?
}

#[tauri::command]
pub fn get_storage_info(app: AppHandle) -> Result<StorageInfo, String> {
    let current = sessions_dir(&app)?;
    let default_p = default_sessions_dir(&app)?;
    let reg = load_project_registry(&app).unwrap_or_default();
    let is_custom =
        reg.custom_transcripts_dir.is_some() && reg.custom_transcripts_dir.as_deref() != Some("");

    let mut session_count = 0;
    for path in record_files(&current)? {
        let name = path
            .file_name()
            .and_then(|value| value.to_str())
            .unwrap_or("");
        if name.ends_with(".json") && name.starts_with("session-") {
            session_count += 1;
        }
    }
    let total_size_bytes = storage_size_bytes(&current);

    Ok(StorageInfo {
        current_path: current.to_string_lossy().to_string(),
        is_custom,
        default_path: default_p.to_string_lossy().to_string(),
        session_count,
        total_size_bytes,
    })
}

#[tauri::command]
pub async fn select_custom_transcripts_dir(app: AppHandle) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let current = sessions_dir(&app)?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_title("Chọn thư mục lưu trữ dữ liệu cuộc họp")
        .set_directory(&current)
        .pick_folder(move |folder| {
            let _ = tx.send(folder);
        });

    let folder = rx.await.map_err(|e| e.to_string())?;
    Ok(folder.map(|folder_path| folder_path.to_string()))
}

#[tauri::command]
pub fn preview_storage_dir_change(
    app: AppHandle,
    target_path: Option<String>,
) -> Result<StorageMigrationPreview, String> {
    let plan = storage_migration_plan(&app, target_path.as_deref(), false)?;
    let mut target_files = Vec::new();
    collect_storage_files(&plan.target, &plan.target, &mut target_files)?;

    Ok(StorageMigrationPreview {
        current_path: plan.source.to_string_lossy().to_string(),
        target_path: plan.target.to_string_lossy().to_string(),
        source_file_count: plan.source_files.len(),
        source_total_size_bytes: plan.total_size_bytes,
        target_file_count: target_files.len(),
        target_total_size_bytes: target_files.iter().map(|file| file.size).sum(),
        conflict_count: plan.conflicting_files.len(),
        conflict_examples: plan.conflicting_files.iter().take(3).cloned().collect(),
        same_path: plan.source == plan.target,
    })
}

#[tauri::command]
pub fn set_custom_transcripts_dir(
    app: AppHandle,
    path: Option<String>,
    migrate_data: bool,
) -> Result<StorageMigrationResult, String> {
    let plan = storage_migration_plan(&app, path.as_deref(), migrate_data)?;
    let total_files = if migrate_data {
        plan.source_files.len()
    } else {
        0
    };
    let total_size_bytes = if migrate_data {
        plan.total_size_bytes
    } else {
        0
    };
    let mut completed_files = if migrate_data { plan.skipped_files } else { 0 };
    let mut completed_bytes = if migrate_data {
        plan.skipped_size_bytes
    } else {
        0
    };
    let mut files_copied = 0;
    let mut files_skipped = if migrate_data { plan.skipped_files } else { 0 };

    if migrate_data {
        emit_storage_migration_progress(
            &app,
            "preparing",
            completed_files,
            total_files,
            completed_bytes,
            total_size_bytes,
            "preparing",
        );
    }

    for source_file in plan.copy_files.iter().filter(|_| migrate_data) {
        let destination = plan.target.join(&source_file.relative_path);
        if copy_file_atomic_verified(&source_file.full_path, &destination)? {
            files_copied += 1;
        } else {
            files_skipped += 1;
        }
        completed_files += 1;
        completed_bytes = completed_bytes.saturating_add(source_file.size);
        emit_storage_migration_progress(
            &app,
            "copying",
            completed_files,
            total_files,
            completed_bytes,
            total_size_bytes,
            &format!(
                "Đã xử lý {}/{} file lưu trữ...",
                completed_files, total_files
            ),
        );
    }

    let mut reg = load_project_registry(&app).unwrap_or_default();
    if let Some(ref p) = path {
        let p_trimmed = p.trim();
        if !p_trimmed.is_empty() {
            reg.custom_transcripts_dir = Some(plan.target.to_string_lossy().to_string());
        } else {
            reg.custom_transcripts_dir = None;
        }
    } else {
        reg.custom_transcripts_dir = None;
    }
    save_project_registry(&app, &reg)?;
    let storage = get_storage_info(app.clone())?;
    if migrate_data {
        emit_storage_migration_progress(
            &app,
            "done",
            total_files,
            total_files,
            total_size_bytes,
            total_size_bytes,
            "done",
        );
    }
    Ok(StorageMigrationResult {
        source_path: plan.source.to_string_lossy().to_string(),
        target_path: plan.target.to_string_lossy().to_string(),
        files_copied,
        files_skipped,
        total_files,
        total_size_bytes,
        source_retained: true,
        data_migrated: migrate_data,
        storage,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn storage_conflict_error_uses_a_stable_localizable_payload() {
        let conflicts = vec![
            "records/README.md".to_string(),
            ".DS_Store".to_string(),
            "projects.json".to_string(),
            "fourth.json".to_string(),
        ];

        let error = storage_target_conflicts_error(&conflicts);
        let payload: Value = serde_json::from_str(
            error
                .strip_prefix(STORAGE_MIGRATION_ERROR_PREFIX)
                .expect("error should have its stable prefix"),
        )
        .expect("error payload should be valid JSON");

        assert_eq!(payload["code"], "target_conflicts");
        assert_eq!(payload["count"], 4);
        assert_eq!(payload["examples"].as_array().unwrap().len(), 3);
        assert_eq!(payload["examples"][0], "records/README.md");
    }

    #[test]
    fn test_live_session_retry_only_matches_transient_failures() {
        assert!(is_retryable_live_session_error(
            "Gemini Live audio session ended unexpectedly"
        ));
        assert!(is_retryable_live_session_error(
            "ws error: connection reset"
        ));
        assert!(is_retryable_live_session_error(
            "Gemini Live closed early: stream_ended"
        ));
        assert!(!is_retryable_live_session_error(
            "Gemini API error (400): API key not valid"
        ));
        assert!(!is_retryable_live_session_error(
            "Gemini API error (429): quota exceeded"
        ));
    }

    #[test]
    fn test_gemini_audio_retry_targets_temporary_server_errors() {
        assert_eq!(
            GEMINI_AUDIO_TRANSCRIPT_MODELS.first().copied(),
            Some("gemini-3.5-flash-lite")
        );
        assert!(!GEMINI_AUDIO_TRANSCRIPT_MODELS
            .iter()
            .any(|model| model.contains("preview") || model.ends_with("latest")));
        assert!(should_retry_gemini_audio_generation(
            reqwest::StatusCode::REQUEST_TIMEOUT,
            "request timed out",
            0
        ));
        assert!(should_retry_gemini_audio_generation(
            reqwest::StatusCode::SERVICE_UNAVAILABLE,
            "temporary overload",
            0
        ));
        assert!(should_retry_gemini_audio_generation(
            reqwest::StatusCode::INTERNAL_SERVER_ERROR,
            "temporary server error",
            2
        ));
        assert!(!should_retry_gemini_audio_generation(
            reqwest::StatusCode::SERVICE_UNAVAILABLE,
            "temporary overload",
            GEMINI_AUDIO_GENERATION_MAX_ATTEMPTS - 1
        ));
        assert!(!should_retry_gemini_audio_generation(
            reqwest::StatusCode::TOO_MANY_REQUESTS,
            "free_tier_input_token_count exceeded",
            0
        ));
        assert!(!should_retry_gemini_audio_generation(
            reqwest::StatusCode::BAD_REQUEST,
            "invalid request",
            0
        ));
    }

    #[test]
    fn test_validate_id_valid() {
        assert!(validate_id("session-260904-1610").is_ok());
        assert!(validate_id("session_123_abc").is_ok());
        assert!(validate_id("abcXYZ-123").is_ok());
    }

    #[test]
    fn test_validate_id_invalid() {
        assert!(validate_id("").is_err());
        assert!(validate_id("../path-traversal").is_err());
        assert!(validate_id("session/123").is_err());
        assert!(validate_id("session\\123").is_err());
        assert!(validate_id("session with spaces").is_err());
        let long_id = "a".repeat(65);
        assert!(validate_id(&long_id).is_err());
    }

    #[test]
    fn test_probe_wav_duration_from_pcm_header() {
        let path = std::env::temp_dir().join(format!(
            "meet-minder-duration-test-{}-{}.wav",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let data_bytes = 32_000_u32 * 7;
        let mut header = [0u8; 44];
        header[0..4].copy_from_slice(b"RIFF");
        header[4..8].copy_from_slice(&data_bytes.saturating_add(36).to_le_bytes());
        header[8..12].copy_from_slice(b"WAVE");
        header[12..16].copy_from_slice(b"fmt ");
        header[24..28].copy_from_slice(&16_000_u32.to_le_bytes());
        header[32..34].copy_from_slice(&2_u16.to_le_bytes());
        header[36..40].copy_from_slice(b"data");
        header[40..44].copy_from_slice(&data_bytes.to_le_bytes());
        let mut wav = header.to_vec();
        wav.resize(44 + data_bytes as usize, 0);
        fs::write(&path, wav).unwrap();

        let duration = probe_wav_duration(&path).unwrap();
        let _ = fs::remove_file(&path);
        assert!((duration - 7.0).abs() < 0.001);
    }

    #[test]
    fn test_sanitize_title() {
        assert_eq!(sanitize_title("Cuộc họp dự án"), "Cuộc họp dự án");
        assert_eq!(sanitize_title("Line 1\nLine 2"), "Line 1\nLine 2");
        assert_eq!(sanitize_title("Bad\x00Title\x07"), "BadTitle");
    }

    #[test]
    fn test_format_duration_str() {
        assert_eq!(format_duration_str(0), "0s");
        assert_eq!(format_duration_str(45), "45s");
        assert_eq!(format_duration_str(60), "1m 0s");
        assert_eq!(format_duration_str(125), "2m 5s");
        assert_eq!(format_duration_str(3600), "1h 0m");
        assert_eq!(format_duration_str(3665), "1h 1m");
    }

    #[test]
    fn test_language_name_uses_explicit_names_for_prompts() {
        assert_eq!(language_name("vi"), "Vietnamese (Tiếng Việt)");
        assert_eq!(language_name(" JA "), "Japanese (日本語)");
        assert_eq!(language_name("en"), "English");
    }

    #[test]
    fn test_add_seconds_hms() {
        assert_eq!(add_seconds_hms("00:00:00", 10), "00:00:10");
        assert_eq!(add_seconds_hms("00:01:50", 15), "00:02:05");
        assert_eq!(add_seconds_hms("00:59:30", 60), "01:00:30");
        assert_eq!(add_seconds_hms("invalid", 10), "invalid");
    }

    #[test]
    fn test_transcript_timestamp() {
        assert_eq!(transcript_timestamp(0.0), "00:00:00");
        assert_eq!(transcript_timestamp(65.4), "00:01:05");
        assert_eq!(transcript_timestamp(3661.0), "01:01:01");
        assert_eq!(transcript_timestamp(-10.0), "00:00:00");
    }

    #[test]
    fn test_parse_gemini_transcript_raw_json() {
        let json_data = r#"{
            "segments": [
                {
                    "start_sec": 1.5,
                    "text": "Hello world",
                    "translation": "Xin chào thế giới"
                },
                {
                    "start_sec": 5.0,
                    "src": "How are you?",
                    "tgt": "Bạn khỏe không?"
                }
            ]
        }"#;
        let result = parse_gemini_transcript(json_data);
        assert!(result.is_ok());
        let segments = result.unwrap();
        assert_eq!(segments.len(), 2);
        assert_eq!(segments[0].ts, "00:00:02");
        assert_eq!(segments[0].src, "Hello world");
        assert_eq!(segments[0].tgt, "Xin chào thế giới");
        assert_eq!(segments[1].ts, "00:00:05");
        assert_eq!(segments[1].src, "How are you?");
        assert_eq!(segments[1].tgt, "Bạn khỏe không?");
    }

    #[test]
    fn test_parse_gemini_transcript_markdown_fenced() {
        let json_data = "```json\n{\"segments\": [{\"start_sec\": 0.0, \"text\": \"Test\", \"translation\": \"Kiểm tra\"}]}\n```";
        let result = parse_gemini_transcript(json_data);
        assert!(result.is_ok());
        let segments = result.unwrap();
        assert_eq!(segments.len(), 1);
        assert_eq!(segments[0].src, "Test");
        assert_eq!(segments[0].tgt, "Kiểm tra");
    }

    #[test]
    fn test_parse_gemini_transcript_empty_segments_returns_empty() {
        let json_data = r#"{"segments": []}"#;
        let result = parse_gemini_transcript(json_data);
        assert!(result.is_ok());
        assert_eq!(result.unwrap().len(), 0);
    }

    #[test]
    fn test_gemini_error_extraction() {
        let err = gemini_error(
            reqwest::StatusCode::BAD_REQUEST,
            r#"{"error": {"message": "API key not valid"}}"#.to_string(),
        );
        assert!(err.contains("Gemini API error (400 Bad Request): API key not valid"));

        let plain_err = gemini_error(
            reqwest::StatusCode::INTERNAL_SERVER_ERROR,
            "Internal server failure".to_string(),
        );
        assert!(plain_err
            .contains("Gemini API error (500 Internal Server Error): Internal server failure"));
    }

    #[test]
    fn test_rebuild_session_markdown() {
        let data = SessionData {
            id: "session-260904-1200".to_string(),
            created_at: "2026-09-04T12:00:00Z".to_string(),
            ended_at: Some("2026-09-04T12:05:00Z".to_string()),
            title: "Họp kế hoạch tuần".to_string(),
            engine: "gemini".to_string(),
            source_lang: "ja".to_string(),
            target_lang: "vi".to_string(),
            duration_sec: 300,
            transcript_history: Vec::new(),
            diagnostics: vec![SessionDiagnostic {
                at: "2026-09-04T12:04:00Z".to_string(),
                kind: "quota".to_string(),
                code: "429".to_string(),
                message: "Gemini quota reached".to_string(),
                last_output_at: Some("2026-09-04T12:03:00Z".to_string()),
            }],
            chunks: vec![Chunk {
                started_at: "2026-09-04T12:00:00Z".to_string(),
                ended_at: Some("2026-09-04T12:05:00Z".to_string()),
                engine: "gemini".to_string(),
                source_lang: "ja".to_string(),
                target_lang: "vi".to_string(),
                segments: vec![Segment {
                    ts: "00:00:05".to_string(),
                    src: "はじめましょう".to_string(),
                    tgt: "Hãy bắt đầu thôi".to_string(),
                    speaker: Some("1".to_string()),
                }],
            }],
            notes: Some("Ghi chú nội bộ".to_string()),
            note_images: Vec::new(),
            tags: vec!["sprint".to_string(), "planning".to_string()],
            customer_id: None,
            project_id: None,
            category: Some("Weekly".to_string()),
            scope: Some("work".to_string()),
            meeting_minutes_template_id: None,
            notes_by_minutes_template: HashMap::new(),
            meeting_minutes: None,
            meeting_minutes_lang: Some("vi".to_string()),
            meeting_minutes_ja: None,
            meeting_minutes_vi: Some("1. Báo cáo tiến độ\n2. Phân công task".to_string()),
            meeting_minutes_en: None,
            retranscribed_at: None,
            transcript_status: None,
            transcript_error: None,
        };

        let md = rebuild_session_markdown(&data);
        assert!(md.contains("# Họp kế hoạch tuần"));
        assert!(md.contains("ja → vi"));
        assert!(md.contains("🗂️ Category: Weekly"));
        assert!(md.contains("#sprint #planning"));
        assert!(md.contains("(Speaker 1) はじめましょう"));
        assert!(md.contains("(Speaker 1) Hãy bắt đầu thôi"));
        assert!(md.contains("## 📋 Biên bản cuộc họp (Tiếng Việt)"));
        assert!(md.contains("1. Báo cáo tiến độ"));
        assert!(md.contains("## 4. Diagnostic Log"));
        assert!(md.contains("quota (429)"));
    }

    #[test]
    fn test_session_data_retranscribed_at_serde() {
        let json_without = r#"{"id":"s1","created_at":"2026-09-04T10:00:00Z","title":"Test","engine":"gemini","source_lang":"ja","target_lang":"vi","duration_sec":60,"chunks":[]}"#;
        let data: SessionData = serde_json::from_str(json_without).unwrap();
        assert_eq!(data.retranscribed_at, None);

        let json_with = r#"{"id":"s1","created_at":"2026-09-04T10:00:00Z","title":"Test","engine":"gemini","source_lang":"ja","target_lang":"vi","duration_sec":60,"chunks":[],"retranscribed_at":"2026-09-04T12:00:00Z"}"#;
        let data2: SessionData = serde_json::from_str(json_with).unwrap();
        assert_eq!(
            data2.retranscribed_at,
            Some("2026-09-04T12:00:00Z".to_string())
        );

        let json_with_template = r#"{"id":"s1","created_at":"2026-09-04T10:00:00Z","title":"Test","engine":"gemini","source_lang":"ja","target_lang":"vi","duration_sec":60,"chunks":[],"meeting_minutes_template_id":"minutes_custom","notes_by_minutes_template":{"standard":"Memo Standard","minutes_custom":"Memo Interview"}}"#;
        let data3: SessionData = serde_json::from_str(json_with_template).unwrap();
        assert_eq!(
            data3.meeting_minutes_template_id.as_deref(),
            Some("minutes_custom")
        );
        assert_eq!(
            data3
                .notes_by_minutes_template
                .get("minutes_custom")
                .map(String::as_str),
            Some("Memo Interview")
        );
        let serialized = serde_json::to_value(data3).unwrap();
        assert_eq!(serialized["meeting_minutes_template_id"], "minutes_custom");
        assert_eq!(
            serialized["notes_by_minutes_template"]["standard"],
            "Memo Standard"
        );
    }

    #[test]
    fn test_session_data_accepts_disk_backed_note_image() {
        let json = r#"{
            "id":"s1",
            "created_at":"2026-09-04T10:00:00Z",
            "title":"Test",
            "engine":"gemini",
            "source_lang":"ja",
            "target_lang":"vi",
            "duration_sec":60,
            "chunks":[],
            "note_images":[{
                "id":"img-1",
                "alt":"image.png",
                "path":"images/s1/img-1.png"
            }]
        }"#;
        let data: SessionData = serde_json::from_str(json).unwrap();
        assert_eq!(data.note_images.len(), 1);
        assert_eq!(data.note_images[0].data_url, None);
        assert_eq!(
            data.note_images[0].path,
            Some("images/s1/img-1.png".to_string())
        );
    }

    #[test]
    fn test_cancel_retranscribe_session() {
        let id = "test-session-cancel-123";
        assert_eq!(cancel_retranscribe_session(id.to_string()).unwrap(), false);

        let flag = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        {
            let mut map = RETRANSCRIBE_CANCEL_MAP.lock().unwrap();
            map.insert(id.to_string(), flag.clone());
        }

        assert_eq!(cancel_retranscribe_session(id.to_string()).unwrap(), true);
        assert_eq!(flag.load(std::sync::atomic::Ordering::SeqCst), true);

        // Cleanup guard
        {
            let _guard = RetranscribeGuard(id.to_string());
        }
        assert_eq!(cancel_retranscribe_session(id.to_string()).unwrap(), false);
    }

    #[test]
    fn test_build_session_srt() {
        let data = SessionData {
            id: "session-test-srt".to_string(),
            created_at: "2026-09-05T00:00:00Z".to_string(),
            ended_at: None,
            title: "SRT Test".to_string(),
            engine: "gemini".to_string(),
            source_lang: "ja".to_string(),
            target_lang: "vi".to_string(),
            duration_sec: 10,
            transcript_history: Vec::new(),
            diagnostics: Vec::new(),
            chunks: vec![Chunk {
                started_at: "2026-09-05T00:00:00Z".to_string(),
                ended_at: None,
                engine: "gemini".to_string(),
                source_lang: "ja".to_string(),
                target_lang: "vi".to_string(),
                segments: vec![
                    Segment {
                        ts: "00:00:01".to_string(),
                        src: "おはよう".to_string(),
                        tgt: "Chào buổi sáng".to_string(),
                        speaker: None,
                    },
                    Segment {
                        ts: "00:00:05".to_string(),
                        src: "はじめましょう".to_string(),
                        tgt: "Bắt đầu thôi".to_string(),
                        speaker: None,
                    },
                ],
            }],
            notes: None,
            note_images: Vec::new(),
            tags: vec![],
            customer_id: None,
            project_id: None,
            category: None,
            scope: None,
            meeting_minutes_template_id: None,
            notes_by_minutes_template: HashMap::new(),
            meeting_minutes: None,
            meeting_minutes_lang: None,
            meeting_minutes_ja: None,
            meeting_minutes_vi: None,
            meeting_minutes_en: None,
            retranscribed_at: None,
            transcript_status: None,
            transcript_error: None,
        };

        let srt = build_session_srt(&data);
        assert!(srt.contains("1\n00:00:01,000 --> 00:00:05,000\nChào buổi sáng\n\n"));
        // Segment cuối tự động cộng 3 giây
        assert!(srt.contains("2\n00:00:05,000 --> 00:00:08,000\nBắt đầu thôi\n\n"));
    }

    #[test]
    fn test_build_session_txt() {
        let data = SessionData {
            id: "session-test-txt".to_string(),
            created_at: "2026-09-05T00:00:00Z".to_string(),
            ended_at: None,
            title: "TXT Test".to_string(),
            engine: "gemini".to_string(),
            source_lang: "ja".to_string(),
            target_lang: "vi".to_string(),
            duration_sec: 10,
            transcript_history: Vec::new(),
            diagnostics: Vec::new(),
            chunks: vec![Chunk {
                started_at: "2026-09-05T00:00:00Z".to_string(),
                ended_at: None,
                engine: "gemini".to_string(),
                source_lang: "ja".to_string(),
                target_lang: "vi".to_string(),
                segments: vec![
                    Segment {
                        ts: "00:00:01".to_string(),
                        src: "Line 1".to_string(),
                        tgt: "Dòng 1".to_string(),
                        speaker: None,
                    },
                    Segment {
                        ts: "00:00:04".to_string(),
                        src: "Line 2".to_string(),
                        tgt: "Dòng 2".to_string(),
                        speaker: None,
                    },
                ],
            }],
            notes: None,
            note_images: Vec::new(),
            tags: vec![],
            customer_id: None,
            project_id: None,
            category: None,
            scope: None,
            meeting_minutes_template_id: None,
            notes_by_minutes_template: HashMap::new(),
            meeting_minutes: None,
            meeting_minutes_lang: None,
            meeting_minutes_ja: None,
            meeting_minutes_vi: None,
            meeting_minutes_en: None,
            retranscribed_at: None,
            transcript_status: None,
            transcript_error: None,
        };

        let txt = build_session_txt(&data);
        assert_eq!(txt, "Dòng 1\nDòng 2");
    }

    #[test]
    fn test_session_item_matches_metadata() {
        let item = SessionListItem {
            id: "s1".to_string(),
            title: "Họp Sprint Review Q3".to_string(),
            engine: "gemini".to_string(),
            source_lang: "ja".to_string(),
            target_lang: "vi".to_string(),
            created_at: "2026-09-05T10:00:00Z".to_string(),
            ended_at: None,
            duration_sec: 120,
            chunk_count: 1,
            segment_count: 5,
            transcript_status: "completed".to_string(),
            transcript_error: None,
            has_legacy_only: false,
            has_audio: false,
            has_meeting_minutes: false,
            tags: vec!["sprint".to_string(), "Relipa".to_string()],
            customer_id: None,
            customer_name: Some("Toyota Corp".to_string()),
            customer_color: None,
            project_id: None,
            project_name: Some("AutoPilot".to_string()),
            project_color: None,
            project_status: None,
            category: Some("Review".to_string()),
            scope: "work".to_string(),
        };

        // Match title (case-insensitive)
        assert!(session_item_matches_metadata(
            &item,
            "sprint review",
            "sprint review"
        ));
        // Match customer
        assert!(session_item_matches_metadata(&item, "toyota", "toyota"));
        // Match project
        assert!(session_item_matches_metadata(
            &item,
            "autopilot",
            "autopilot"
        ));
        // Match category
        assert!(session_item_matches_metadata(&item, "review", "review"));
        // Match tag without #
        assert!(session_item_matches_metadata(&item, "relipa", "relipa"));
        // Match tag with #
        assert!(session_item_matches_metadata(&item, "#relipa", "relipa"));

        // Không khớp
        assert!(!session_item_matches_metadata(&item, "honda", "honda"));
    }

    #[test]
    fn audio_cleanup_parses_session_dates_and_calendar_retention() {
        use chrono::TimeZone;
        assert_eq!(
            parse_session_date("2026-03-27 10-21-05").unwrap(),
            Utc.with_ymd_and_hms(2026, 3, 27, 10, 21, 5).unwrap()
        );
        let now = Utc.with_ymd_and_hms(2026, 10, 15, 12, 0, 0).unwrap();
        assert_eq!(
            retention_cutoff("1m", now).unwrap(),
            Utc.with_ymd_and_hms(2026, 9, 15, 12, 0, 0).unwrap()
        );
        assert!(retention_cutoff("invalid", now).is_err());
    }

    #[test]
    fn audio_cleanup_collects_old_linked_and_orphan_files_only() {
        let root = std::env::temp_dir().join(format!(
            "meet-minder-audio-cleanup-{}",
            uuid::Uuid::new_v4()
        ));
        fs::create_dir_all(audio_dir(&root)).unwrap();
        fs::write(audio_dir(&root).join("session-linked.wav"), b"old").unwrap();
        fs::write(audio_dir(&root).join("session-recent.mp3"), b"recent").unwrap();
        fs::write(root.join("session-orphan.m4a"), b"orphan").unwrap();
        fs::write(audio_dir(&root).join("session-unknown.aac"), b"unknown").unwrap();
        fs::write(audio_dir(&root).join("unrelated.wav"), b"ignore").unwrap();

        let now = Utc::now();
        let cutoff = now + chrono::Duration::seconds(2);
        let mut dates = HashMap::new();
        dates.insert(
            "linked".to_string(),
            Some(now - chrono::Duration::days(365)),
        );
        dates.insert("recent".to_string(), Some(now + chrono::Duration::days(1)));
        dates.insert("unknown".to_string(), None);

        let (candidates, unknown) =
            collect_audio_cleanup_candidates(&root, &dates, cutoff).unwrap();
        assert_eq!(candidates.len(), 2);
        assert_eq!(unknown, 1);
        assert_eq!(candidates.iter().filter(|file| file.linked).count(), 1);
        assert_eq!(candidates.iter().filter(|file| !file.linked).count(), 1);
        assert_eq!(
            candidates.iter().map(|file| file.size_bytes).sum::<u64>(),
            9
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn test_audio_mime_types() {
        assert_eq!(audio_mime_type("wav"), "audio/wav");
        assert_eq!(audio_mime_type("WAV"), "audio/wav");
        assert_eq!(audio_mime_type("mp3"), "audio/mp3");
        assert_eq!(audio_mime_type("m4a"), "audio/m4a");
        assert_eq!(audio_mime_type("aac"), "audio/aac");
        assert_eq!(audio_mime_type("ogg"), "audio/ogg");
        assert_eq!(audio_mime_type("flac"), "audio/flac");
        assert_eq!(audio_mime_type("webm"), "audio/webm");
    }

    #[test]
    fn test_parse_gemini_import_japanese() {
        let json_str = r#"{
            "detected_language": "ja",
            "segments": [
                {"start_sec": 1.5, "text": "お疲れ様です。", "translation": "Chào mọi người / Vất vả rồi."},
                {"start_sec": 6.2, "text": "本日の議題について説明します。", "translation": "Tôi xin giải thích về chương trình nghị sự hôm nay."}
            ]
        }"#;

        let (src_lang, tgt_lang, segs) =
            parse_gemini_import(json_str).expect("Parse should succeed");
        assert_eq!(src_lang, "ja");
        assert_eq!(tgt_lang, "vi");
        assert_eq!(segs.len(), 2);
        assert_eq!(segs[0].src, "お疲れ様です。");
        assert_eq!(segs[0].tgt, "Chào mọi người / Vất vả rồi.");
        assert_eq!(segs[0].ts, "00:00:02");
    }

    #[test]
    fn test_parse_gemini_import_vietnamese() {
        let json_str = r#"{
            "detected_language": "vi",
            "segments": [
                {"start_sec": 0.0, "text": "Chào các bạn, hôm nay chúng ta họp dự án.", "translation": ""}
            ]
        }"#;

        let (src_lang, tgt_lang, segs) =
            parse_gemini_import(json_str).expect("Parse should succeed");
        assert_eq!(src_lang, "vi");
        assert_eq!(tgt_lang, "");
        assert_eq!(segs.len(), 1);
        assert_eq!(segs[0].src, "Chào các bạn, hôm nay chúng ta họp dự án.");
        assert_eq!(segs[0].tgt, "");
    }

    #[test]
    fn test_try_repair_truncated_json() {
        // Truncated mid-string inside second segment
        let broken = r#"{"segments":[{"start_sec":0,"text":"Line 1","translation":"Dòng 1"},{"start_sec":5,"text":"Line 2 cut off here"#;
        let repaired = try_repair_truncated_json(broken).expect("Should repair truncated json");
        assert!(repaired.ends_with("]}"));
        let parsed: GeminiTranscriptPayload =
            serde_json::from_str(&repaired).expect("Repaired JSON must be valid");
        assert_eq!(parsed.segments.len(), 1);
        assert_eq!(parsed.segments[0].text, "Line 1");
        assert_eq!(parsed.segments[0].translation, "Dòng 1");

        // Truncated with detected_language
        let broken_import = r#"{"detected_language":"ja","segments":[{"start_sec":0,"text":"こんにちは","translation":"Xin chào"},{"start_sec":4,"text":"今日の議"#;
        let (src, tgt, segs) = parse_gemini_import(broken_import).expect("Should salvage segments");
        assert_eq!(src, "ja");
        assert_eq!(tgt, "vi");
        assert_eq!(segs.len(), 1);
        assert_eq!(segs[0].src, "こんにちは");
        assert_eq!(segs[0].tgt, "Xin chào");
    }

    #[test]
    fn test_parse_gemini_transcript_truncated() {
        let broken_transcript = "```json\n{\"segments\":[{\"start_sec\":0,\"text\":\"Hello world\",\"translation\":\"Xin chào thế giới\"},{\"start_sec\":10,\"text\":\"Cut";
        let segs =
            parse_gemini_transcript(broken_transcript).expect("Should parse truncated transcript");
        assert_eq!(segs.len(), 1);
        assert_eq!(segs[0].src, "Hello world");
        assert_eq!(segs[0].tgt, "Xin chào thế giới");
    }

    #[test]
    fn test_parse_gemini_transcript_unescaped_quotes() {
        let text = r#"{"segments":[
            {"start_sec":0,"text":"He said "Hello" to me","translation":"Ông ấy nói "Xin chào" với tôi"},
            {"start_sec":5.5,"text":"Screen is 24" wide","translation":"Màn hình 24 inch"}
        ]}"#;
        let segs =
            parse_gemini_transcript(text).expect("Should parse segments with unescaped quotes");
        assert_eq!(segs.len(), 2);
        assert_eq!(segs[0].src, "He said \"Hello\" to me");
        assert_eq!(segs[0].tgt, "Ông ấy nói \"Xin chào\" với tôi");
        assert_eq!(segs[1].src, "Screen is 24\" wide");
    }

    #[test]
    fn test_parse_gemini_transcript_cut_at_key_colon() {
        // Truncated right at a key before the colon, exactly like "expected `:` at line 1 column 162365"
        let text = r#"{"segments":[{"start_sec":0,"text":"Line 1","translation":"Dòng 1"},{"start_sec":10,"text":"Cut off","trans"#;
        let segs =
            parse_gemini_transcript(text).expect("Should salvage segments even if cut at key");
        assert_eq!(segs.len(), 1);
        assert_eq!(segs[0].src, "Line 1");
        assert_eq!(segs[0].tgt, "Dòng 1");
    }

    #[test]
    fn test_parse_gemini_transcript_salvages_unterminated_final_string() {
        let text =
            r#"{"segments":[{"start_sec":0,"text":"脳骨手続きは完了せずに離脱してしまう人とかうん"#;
        let segs = parse_gemini_transcript(text)
            .expect("An unterminated final transcript string should be salvageable");
        assert_eq!(segs.len(), 1);
        assert!(segs[0].src.starts_with("脳骨手続き"));
    }

    #[test]
    fn test_parse_gemini_transcript_equivalent_json_shapes() {
        let direct_array = r#"[
            {"start": "00:00:02", "original_text": "Hello", "translated_text": "Xin chào"}
        ]"#;
        let segs = parse_gemini_transcript(direct_array).expect("Top-level arrays should parse");
        assert_eq!(segs.len(), 1);
        assert_eq!(segs[0].ts, "00:00:02");
        assert_eq!(segs[0].src, "Hello");
        assert_eq!(segs[0].tgt, "Xin chào");

        let wrapped =
            r#"{"data":{"transcript":[{"start_seconds":4,"source":"Next","target":"Tiếp"}]}}"#;
        let segs = parse_gemini_transcript(wrapped).expect("Wrapped transcript should parse");
        assert_eq!(segs[0].ts, "00:00:04");

        let escaped = r#""{"segments":[{"start_sec":1,"text":"Escaped","translation":"Thoát"}]}""#;
        let segs = parse_gemini_transcript(escaped).expect("Escaped JSON should parse");
        assert_eq!(segs[0].src, "Escaped");
    }

    #[test]
    fn test_parse_gemini_transcript_rejects_empty_equivalent_shapes() {
        assert!(parse_gemini_transcript(r#"{"data":[]}"#).is_err());
        assert!(
            parse_gemini_transcript(r#"[{"start_sec":0,"translation":"only translation"}]"#)
                .is_err()
        );
    }

    #[test]
    fn test_parse_gemini_transcript_plain_text_fallback() {
        let text = "Hello everyone.\n- We will start the review now.";
        let segs = parse_gemini_transcript(text).expect("Plain transcript should be preserved");
        assert_eq!(segs.len(), 2);
        assert_eq!(segs[1].src, "We will start the review now.");
        assert!(parse_gemini_transcript("I cannot transcribe this recording").is_err());
    }

    #[test]
    fn test_timestamp_seconds_supports_both_mm_ss_and_hh_mm_ss() {
        assert_eq!(timestamp_seconds("00:00:00"), Some(0));
        assert_eq!(timestamp_seconds("01:23"), Some(83));
        assert_eq!(timestamp_seconds("00:01:23"), Some(83));
        assert_eq!(timestamp_seconds("01:02:03"), Some(3723));
        assert_eq!(timestamp_seconds("01:23.45"), Some(83));
        assert_eq!(timestamp_seconds("invalid"), None);
    }

    #[test]
    fn test_parse_gemini_transcribe_word_annotations() {
        let body = serde_json::json!({
            "candidates": [{
                "content": {"parts": [{
                    "audioTranscription": {
                        "speakerLabel": "spk_1",
                        "words": [
                            {"word": "Hello", "startOffset": "0.100s", "endOffset": "0.450s"},
                            {"word": "world", "startOffset": "0.500s", "endOffset": "0.850s"},
                            {"word": "!", "startOffset": "0.900s", "endOffset": "1.000s"}
                        ]
                    }
                }]}
            }]
        });
        let segments = parse_gemini_transcribe_segments(&body, "en");
        assert_eq!(segments.len(), 1);
        assert_eq!(segments[0].ts, "00:00:00");
        assert_eq!(segments[0].src, "Hello world!");
        assert_eq!(segments[0].speaker.as_deref(), Some("spk_1"));
        assert_eq!(parse_audio_offset_seconds("125ms"), Some(0.125));
        assert_eq!(parse_audio_offset_seconds("1.5s"), Some(1.5));
    }

    #[test]
    fn test_parse_gemini_transcribe_splits_speakers_and_long_pauses() {
        let body = serde_json::json!({
            "candidates": [{
                "content": {"parts": [
                    {"audioTranscription": {"speakerLabel": "spk_1", "words": [
                        {"word": "One", "startOffset": "0s", "endOffset": "0.3s"}
                    ]}},
                    {"audioTranscription": {"speakerLabel": "spk_2", "words": [
                        {"word": "Two", "startOffset": "3s", "endOffset": "3.3s"}
                    ]}}
                ]}
            }]
        });
        let segments = parse_gemini_transcribe_segments(&body, "en");
        assert_eq!(segments.len(), 2);
        assert_eq!(segments[0].src, "One");
        assert_eq!(segments[1].src, "Two");
        assert_eq!(segments[1].speaker.as_deref(), Some("spk_2"));
        assert_eq!(segments[1].ts, "00:00:03");
    }

    #[test]
    fn test_parse_gemini_transcript_handles_aliases() {
        let json = r#"{
            "transcription": [
                {"timestamp": "01:15", "speech": "Good morning", "meaning": "Chào buổi sáng"},
                {"start": "01:20", "dialogue": "How are you?", "target": "Bạn thế nào?"}
            ]
        }"#;
        let segs = parse_gemini_transcript(json).expect("Aliases should parse cleanly");
        assert_eq!(segs.len(), 2);
        assert_eq!(segs[0].ts, "00:01:15");
        assert_eq!(segs[0].src, "Good morning");
        assert_eq!(segs[0].tgt, "Chào buổi sáng");
        assert_eq!(segs[1].ts, "00:01:20");
        assert_eq!(segs[1].src, "How are you?");
        assert_eq!(segs[1].tgt, "Bạn thế nào?");
    }

    #[test]
    fn test_parse_gemini_import_unescaped_quotes() {
        let text = r#"{"detected_language":"ja","segments":[
            {"start_sec":1.0,"text":"先生は「"Hello"」と言いました","translation":"Thầy giáo nói "Hello""},
            {"start_sec":10.0,"text":"Incomplete cut off"#;
        let (src_lang, tgt_lang, segs) =
            parse_gemini_import(text).expect("Should parse import with unescaped quotes");
        assert_eq!(src_lang, "ja");
        assert_eq!(tgt_lang, "vi");
        assert_eq!(segs.len(), 2);
        assert_eq!(segs[1].src, "Incomplete cut off");
    }

    #[test]
    fn test_new_storage_layout_prefers_canonical_records_and_audio() {
        let root = std::env::temp_dir().join(format!(
            "meet-minder-storage-layout-{}",
            uuid::Uuid::new_v4()
        ));
        fs::create_dir_all(records_dir(&root)).unwrap();
        fs::create_dir_all(audio_dir(&root)).unwrap();
        fs::write(records_dir(&root).join("session-test.md"), b"new record").unwrap();
        fs::write(root.join("session-test.md"), b"legacy record").unwrap();
        fs::write(audio_dir(&root).join("session-test.mp3"), b"new audio").unwrap();
        fs::write(root.join("session-test.wav"), b"legacy audio").unwrap();

        let files = record_files(&root).unwrap();
        let record = files
            .iter()
            .find(|path| path.file_name().and_then(|name| name.to_str()) == Some("session-test.md"))
            .unwrap();
        assert_eq!(record, &records_dir(&root).join("session-test.md"));

        let (audio_path, mime) = find_session_audio(&root, "test").unwrap();
        assert_eq!(audio_path, audio_dir(&root).join("session-test.mp3"));
        assert_eq!(mime, "audio/mp3");

        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn test_record_files_ignore_storage_metadata() {
        let root = std::env::temp_dir().join(format!(
            "meet-minder-record-file-filter-{}",
            uuid::Uuid::new_v4()
        ));
        fs::create_dir_all(records_dir(&root)).unwrap();
        fs::write(
            records_dir(&root).join("README.md"),
            b"storage instructions",
        )
        .unwrap();
        fs::write(root.join("README.md"), b"storage instructions").unwrap();
        fs::write(root.join("projects.json"), b"{}").unwrap();
        fs::write(root.join("2026-03-27_10-21-05.md"), b"legacy transcript").unwrap();
        fs::write(
            records_dir(&root).join("session-test.md"),
            b"session transcript",
        )
        .unwrap();
        fs::write(records_dir(&root).join("session-test.json"), b"{}").unwrap();

        let files = record_files(&root).unwrap();
        let names: std::collections::HashSet<String> = files
            .iter()
            .filter_map(|path| path.file_name())
            .map(|name| name.to_string_lossy().to_string())
            .collect();

        assert!(names.contains("2026-03-27_10-21-05.md"));
        assert!(names.contains("session-test.md"));
        assert!(names.contains("session-test.json"));
        assert!(!names.contains("README.md"));
        assert!(!names.contains("projects.json"));

        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn test_storage_copy_is_verified_and_never_overwrites() {
        let root = std::env::temp_dir().join(format!(
            "meet-minder-storage-migration-{}",
            uuid::Uuid::new_v4()
        ));
        let source = root.join("source/session.json");
        let destination = root.join("destination/nested/session.json");
        fs::create_dir_all(source.parent().expect("source parent should exist")).unwrap();
        fs::write(&source, b"original transcript").unwrap();

        assert!(copy_file_atomic_verified(&source, &destination).unwrap());
        assert_eq!(fs::read(&destination).unwrap(), b"original transcript");
        assert!(!copy_file_atomic_verified(&source, &destination).unwrap());

        fs::write(&destination, b"different transcript").unwrap();
        assert!(copy_file_atomic_verified(&source, &destination).is_err());
        assert_eq!(fs::read(&destination).unwrap(), b"different transcript");

        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn test_gemini_transcribe_1_config_and_retry_parsing() {
        assert_eq!(
            GEMINI_TRANSCRIBE_MODELS.first().copied(),
            Some("gemini-transcribe-1")
        );
        assert!(GEMINI_TRANSCRIBE_CHUNK_SECONDS <= 15 * 60);
        assert!(GEMINI_TRANSCRIBE_CHUNK_THRESHOLD_SECONDS <= 15 * 60);
        assert!(GEMINI_TRANSCRIBE_TRANSLATE_MODELS.len() >= 4);

        let mut headers = reqwest::header::HeaderMap::new();
        headers.insert(
            reqwest::header::RETRY_AFTER,
            reqwest::header::HeaderValue::from_static("12"),
        );
        assert_eq!(parse_gemini_retry_after_secs(&headers, ""), Some(12));

        let body = r#"{"error":{"details":[{"retryDelay":"28.2s"}]}}"#;
        assert_eq!(
            parse_gemini_retry_after_secs(&reqwest::header::HeaderMap::new(), body),
            Some(29)
        );
        assert!(!is_daily_quota_exhausted(
            "Quota exceeded for metric: InputTokensPerMinute"
        ));
        assert!(is_daily_quota_exhausted(
            "Quota exceeded for metric: generate_requests_per_model_per_day"
        ));
    }

    #[test]
    fn test_parse_gemini_translations_and_request_config() {
        assert_eq!(
            parse_gemini_translations(r#"{"translations":["Xin chào","Tạm biệt"]}"#).unwrap(),
            vec!["Xin chào".to_string(), "Tạm biệt".to_string()]
        );
        assert_eq!(
            parse_gemini_translations("```json\n[\"Mot\", \"Hai\"]\n```").unwrap(),
            vec!["Mot".to_string(), "Hai".to_string()]
        );
        assert_eq!(
            parse_gemini_translations(
                "Here is the JSON:\n{\"translations\":[{\"translation\":\"Một\"},{\"tgt\":\"Hai\"}]}"
            )
            .unwrap(),
            vec!["Một".to_string(), "Hai".to_string()]
        );
        assert!(parse_gemini_translations(r#"{"translations":["cut off"#).is_err());
        assert!(parse_gemini_translations(r#"{"other":["a"]}"#).is_err());

        let hydrogen_body =
            build_gemini_translation_request_body("gemini-4-hydrogen", "prompt", true);
        assert_eq!(
            hydrogen_body.pointer("/generationConfig/maxOutputTokens"),
            Some(&serde_json::json!(65536))
        );
        assert_eq!(
            hydrogen_body.pointer("/generationConfig/thinkingConfig/thinkingLevel"),
            Some(&serde_json::json!("LOW"))
        );
        assert!(hydrogen_body
            .pointer("/generationConfig/responseSchema")
            .is_some());

        let flash_body =
            build_gemini_translation_request_body("gemini-3.1-flash-lite", "prompt", true);
        assert!(flash_body
            .pointer("/generationConfig/thinkingConfig")
            .is_none());
        assert!(flash_body
            .pointer("/generationConfig/responseSchema")
            .is_some());

        let fallback_body =
            build_gemini_translation_request_body("gemini-4-hydrogen", "prompt", false);
        assert!(fallback_body
            .pointer("/generationConfig/thinkingConfig")
            .is_none());
        assert!(fallback_body
            .pointer("/generationConfig/responseSchema")
            .is_none());

        let max_tokens_body = serde_json::json!({
            "candidates": [{ "finishReason": "MAX_TOKENS" }]
        });
        assert_eq!(
            extract_gemini_finish_reason(&max_tokens_body),
            Some("MAX_TOKENS")
        );
        assert!(is_gemini_auth_or_key_error(
            reqwest::StatusCode::BAD_REQUEST,
            r#"{"error":{"message":"API key not valid. Please pass a valid API key."}}"#
        ));
        assert!(!is_gemini_auth_or_key_error(
            reqwest::StatusCode::BAD_REQUEST,
            r#"{"error":{"message":"Unknown name \"thinkingConfig\" at generation_config"}}"#
        ));

        let truncated_body = serde_json::json!({
            "candidates": [{
                "finishReason": "STOP",
                "content": { "parts": [{ "text": "{\"translations\":[\"cut off" }] }
            }]
        });
        assert!(matches!(
            evaluate_gemini_translation_response("gemini-4-hydrogen", &truncated_body, 2),
            GeminiTranslationResponseOutcome::Retry {
                can_split: true,
                ..
            }
        ));

        let max_tokens_response = serde_json::json!({
            "candidates": [{
                "finishReason": "MAX_TOKENS",
                "content": { "parts": [{ "text": "{\"translations\":[\"cut off" }] }
            }]
        });
        assert!(matches!(
            evaluate_gemini_translation_response("gemini-4-hydrogen", &max_tokens_response, 2),
            GeminiTranslationResponseOutcome::NextModel {
                can_split: true,
                ..
            }
        ));

        let mismatch_response = serde_json::json!({
            "candidates": [{
                "finishReason": "STOP",
                "content": { "parts": [{ "text": "{\"translations\":[\"only one\"]}" }] }
            }]
        });
        assert!(matches!(
            evaluate_gemini_translation_response("gemini-4-hydrogen", &mismatch_response, 2),
            GeminiTranslationResponseOutcome::NextModel {
                can_split: true,
                ..
            }
        ));

        let valid_response = serde_json::json!({
            "candidates": [{
                "finishReason": "STOP",
                "content": { "parts": [{ "text": "{\"translations\":[\"Xin chào\",\"Tạm biệt\"]}" }] }
            }]
        });
        assert!(matches!(
            evaluate_gemini_translation_response("gemini-4-hydrogen", &valid_response, 2),
            GeminiTranslationResponseOutcome::Ok(items) if items == vec!["Xin chào", "Tạm biệt"]
        ));
    }

    #[test]
    fn audio_export_sanitizes_filenames_and_copies_recording() {
        assert_eq!(
            sanitize_export_filename(
                Some("  Weekly Sync: Q4 / Review* "),
                "261217-1153",
                "WAV"
            ),
            "Weekly Sync- Q4 - Review-.wav"
        );
        assert_eq!(
            sanitize_export_filename(Some("..."), "261217-1153", "mp3"),
            "session-261217-1153.mp3"
        );
        assert_eq!(
            resolve_export_destination(Path::new("/tmp/meeting-export"), "wav"),
            PathBuf::from("/tmp/meeting-export.wav")
        );
        assert_eq!(
            resolve_export_destination(Path::new("/tmp/meeting-export.wav"), "wav"),
            PathBuf::from("/tmp/meeting-export.wav")
        );

        let root =
            std::env::temp_dir().join(format!("meet-minder-audio-export-{}", uuid::Uuid::new_v4()));
        let audio = audio_dir(&root);
        fs::create_dir_all(&audio).expect("create temp audio dir");
        let src_path = audio.join("session-261217-1153.wav");
        fs::write(&src_path, b"RIFFdemo-audio-bytes").expect("write source audio");

        let dest_dir = root.join("exports");
        let dest_path = dest_dir.join("custom-name");
        let exported = copy_session_audio_to_path(&root, "261217-1153", &dest_path)
            .expect("export audio succeeds");
        assert_eq!(exported.file_name, "custom-name.wav");
        assert_eq!(exported.extension, "wav");
        assert_eq!(exported.file_size, 20);
        assert_eq!(
            fs::read(dest_dir.join("custom-name.wav")).expect("read exported audio"),
            b"RIFFdemo-audio-bytes"
        );

        let same_err = copy_session_audio_to_path(&root, "261217-1153", &src_path)
            .expect_err("exporting over source path should fail");
        assert_eq!(same_err, "AUDIO_EXPORT_SAME_PATH");

        let missing_err = copy_session_audio_to_path(&root, "261217-9999", &dest_path)
            .expect_err("missing audio should fail");
        assert_eq!(missing_err, "AUDIO_EXPORT_NOT_FOUND");

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn zip_export_bundles_audio_transcript_and_meeting_minutes() {
        let root =
            std::env::temp_dir().join(format!("meet-minder-zip-export-{}", uuid::Uuid::new_v4()));
        let records = records_dir(&root);
        let audio = audio_dir(&root);
        fs::create_dir_all(&records).expect("create temp records dir");
        fs::create_dir_all(&audio).expect("create temp audio dir");

        let id = "261217-1202";
        fs::write(audio.join(format!("session-{}.wav", id)), b"RIFFwav-payload")
            .expect("write audio file");

        let session = SessionData {
            id: id.to_string(),
            created_at: "2026-12-17T03:00:00Z".to_string(),
            ended_at: None,
            title: "Sprint Review: Q4".to_string(),
            engine: "gemini".to_string(),
            source_lang: "en".to_string(),
            target_lang: "vi".to_string(),
            duration_sec: 75,
            chunks: vec![Chunk {
                started_at: "2026-12-17T03:00:00Z".to_string(),
                ended_at: None,
                engine: "gemini".to_string(),
                source_lang: "en".to_string(),
                target_lang: "vi".to_string(),
                segments: vec![Segment {
                    ts: "00:00:05".to_string(),
                    src: "Hello team".to_string(),
                    tgt: "Xin chào cả nhóm".to_string(),
                    speaker: Some("1".to_string()),
                }],
            }],
            transcript_history: Vec::new(),
            diagnostics: Vec::new(),
            notes: None,
            note_images: Vec::new(),
            tags: Vec::new(),
            customer_id: None,
            project_id: None,
            category: None,
            scope: Some("work".to_string()),
            meeting_minutes_template_id: None,
            notes_by_minutes_template: HashMap::new(),
            meeting_minutes: None,
            meeting_minutes_lang: None,
            meeting_minutes_ja: Some("# 議事録".to_string()),
            meeting_minutes_vi: Some("# Biên bản cuộc họp".to_string()),
            meeting_minutes_en: None,
            retranscribed_at: None,
            transcript_status: None,
            transcript_error: None,
        };
        fs::write(
            records.join(format!("session-{}.json", id)),
            serde_json::to_string_pretty(&session).expect("serialize session"),
        )
        .expect("write session json");

        let zip_dest = root.join("exports").join("Sprint Review- Q4");
        let exported =
            export_session_zip_to_path(&root, id, None, &zip_dest).expect("export zip succeeds");
        assert_eq!(exported.file_name, "Sprint Review- Q4.zip");
        assert!(exported.included_audio);
        assert!(exported.included_transcript);
        assert_eq!(exported.included_minutes_count, 2);

        let zip_file =
            fs::File::open(root.join("exports").join("Sprint Review- Q4.zip")).expect("open zip");
        let mut archive = zip::ZipArchive::new(zip_file).expect("parse zip archive");

        let mut names: Vec<String> = (0..archive.len())
            .map(|i| archive.by_index(i).expect("zip entry").name().to_string())
            .collect();
        names.sort();
        assert_eq!(
            names,
            vec![
                "audio/Sprint Review- Q4.wav",
                "meeting-minutes/meeting-minutes-ja.md",
                "meeting-minutes/meeting-minutes-vi.md",
                "transcript/transcript.srt",
                "transcript/transcript.txt",
            ]
        );

        let mut audio_bytes = Vec::new();
        archive
            .by_name("audio/Sprint Review- Q4.wav")
            .expect("audio entry")
            .read_to_end(&mut audio_bytes)
            .expect("read audio entry");
        assert_eq!(audio_bytes, b"RIFFwav-payload");

        let mut txt_body = String::new();
        archive
            .by_name("transcript/transcript.txt")
            .expect("txt entry")
            .read_to_string(&mut txt_body)
            .expect("read txt entry");
        assert!(txt_body.contains("[00:00:05] (Speaker 1) Hello team"));
        assert!(txt_body.contains("-> Xin chào cả nhóm"));

        let mut vi_minutes = String::new();
        archive
            .by_name("meeting-minutes/meeting-minutes-vi.md")
            .expect("vi minutes entry")
            .read_to_string(&mut vi_minutes)
            .expect("read vi minutes");
        assert_eq!(vi_minutes, "# Biên bản cuộc họp\n");

        let empty_lang_session = SessionData {
            id: "261217-1203".to_string(),
            created_at: "2026-12-17T03:05:00Z".to_string(),
            ended_at: None,
            title: "Legacy Minutes".to_string(),
            engine: "gemini".to_string(),
            source_lang: "en".to_string(),
            target_lang: "vi".to_string(),
            duration_sec: 10,
            chunks: Vec::new(),
            transcript_history: Vec::new(),
            diagnostics: Vec::new(),
            notes: None,
            note_images: Vec::new(),
            tags: Vec::new(),
            customer_id: None,
            project_id: None,
            category: None,
            scope: Some("work".to_string()),
            meeting_minutes_template_id: None,
            notes_by_minutes_template: HashMap::new(),
            meeting_minutes: Some("# Fallback minutes".to_string()),
            meeting_minutes_lang: Some(String::new()),
            meeting_minutes_ja: None,
            meeting_minutes_vi: None,
            meeting_minutes_en: None,
            retranscribed_at: None,
            transcript_status: None,
            transcript_error: None,
        };
        let fallback_entries = collect_meeting_minutes_entries(&empty_lang_session);
        assert_eq!(
            fallback_entries,
            vec![(
                "meeting-minutes/meeting-minutes-vi.md".to_string(),
                "# Fallback minutes\n".to_string()
            )]
        );

        let empty_err = export_session_zip_to_path(&root, "261217-9999", None, &zip_dest)
            .expect_err("empty session should fail");
        assert_eq!(empty_err, "ZIP_EXPORT_EMPTY");

        let _ = fs::remove_dir_all(&root);
    }
}
