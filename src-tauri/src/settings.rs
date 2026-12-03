use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;

#[derive(Debug, Serialize, Deserialize, Clone, Default)]
#[serde(default)]
pub struct GeminiLiveGlossaryEntry {
    pub vi: String,
    pub ja: String,
}

#[derive(Debug, Serialize, Deserialize, Clone, Default)]
#[serde(default)]
pub struct GeminiLiveGlossarySettings {
    pub enabled: bool,
    pub entries: Vec<GeminiLiveGlossaryEntry>,
}

fn deserialize_gemini_live_glossary<'de, D>(
    deserializer: D,
) -> Result<GeminiLiveGlossarySettings, D::Error>
where
    D: serde::Deserializer<'de>,
{
    // Read the new optional setting as JSON first so a malformed glossary does
    // not make the app discard unrelated settings (API keys included).
    let value = serde_json::Value::deserialize(deserializer)?;
    let Some(object) = value.as_object() else {
        return Ok(GeminiLiveGlossarySettings::default());
    };

    let enabled = object
        .get("enabled")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false);
    let mut entries = Vec::new();
    let mut seen = std::collections::HashSet::new();
    if let Some(raw_entries) = object.get("entries").and_then(serde_json::Value::as_array) {
        for item in raw_entries {
            let Some(item) = item.as_object() else { continue };
            // Legacy English/Japanese rows keep their Japanese spelling, but
            // English is not reclassified as Vietnamese during migration.
            let vi = item
                .get("vi")
                .and_then(serde_json::Value::as_str)
                .unwrap_or_default()
                .trim()
                .to_string();
            let ja = item
                .get("ja")
                .and_then(serde_json::Value::as_str)
                .unwrap_or_default()
                .trim()
                .to_string();
            let vi = if vi.chars().count() <= 120 { vi } else { String::new() };
            let ja = if ja.chars().count() <= 120 { ja } else { String::new() };
            if vi.is_empty() && ja.is_empty() {
                continue;
            }
            let key = format!("{}\u{1f}{}", vi.to_lowercase(), ja);
            if seen.insert(key) {
                entries.push(GeminiLiveGlossaryEntry { vi, ja });
            }
        }
    }
    Ok(GeminiLiveGlossarySettings { enabled, entries })
}

#[derive(Debug, Serialize, Deserialize, Clone, Default)]
pub struct MeetingMinutesTemplate {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub translations: std::collections::HashMap<String, String>,
    #[serde(default)]
    pub memo_translations: std::collections::HashMap<String, String>,
}

/// App settings — persisted to JSON
#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(default)]
pub struct Settings {
    /// UI language: "vi" | "en" | "ja"
    #[serde(default = "default_app_language")]
    pub app_language: String,
    /// Soniox API key
    pub soniox_api_key: String,
    /// OpenAI API key (for gpt-realtime-translate)
    pub openai_api_key: String,
    /// Google Gemini API key (for Gemini Multimodal Live)
    #[serde(default)]
    pub gemini_api_key: String,
    /// Google Gemini model name
    #[serde(default = "default_gemini_model")]
    pub gemini_model: String,
    /// Gemini Live translation strategy: "direct" | "batch"
    #[serde(default = "default_gemini_live_translation_mode")]
    pub gemini_live_translation_mode: String,
    /// Text model preference for Gemini Live grouped translation.
    #[serde(default = "default_gemini_grouped_text_model")]
    pub gemini_grouped_text_model: String,
    /// Optional app-wide term mappings for Gemini Live grouped translation.
    #[serde(default, deserialize_with = "deserialize_gemini_live_glossary")]
    pub gemini_live_glossary: GeminiLiveGlossarySettings,
    /// Alibaba Cloud DashScope API key (for Qwen LiveTranslate Flash)
    #[serde(default)]
    pub qwen_api_key: String,
    /// Source language: "auto" or ISO 639-1 code
    pub source_language: String,
    /// Target language: ISO 639-1 code
    pub target_language: String,
    /// Audio source: "system" | "microphone" | "both"
    pub audio_source: String,
    /// Overlay opacity: 0.0 - 1.0
    #[serde(default = "default_overlay_opacity")]
    pub overlay_opacity: f64,
    /// Font size in px
    pub font_size: u32,
    /// Note editor font size in px
    #[serde(default = "default_note_font_size")]
    pub note_font_size: u32,
    /// Note editor font family identifier
    #[serde(default = "default_note_font_family")]
    pub note_font_family: String,
    /// System menu font family identifier
    #[serde(default = "default_menu_font_family")]
    pub menu_font_family: String,
    /// System menu font size in px
    #[serde(default = "default_menu_font_size")]
    pub menu_font_size: u32,
    /// System menu font weight ("normal" | "medium" | "semibold")
    #[serde(default = "default_menu_font_weight")]
    pub menu_font_weight: String,
    /// Data table and logs content font family identifier
    #[serde(default = "default_table_font_family")]
    pub table_font_family: String,
    /// Data table and logs content font size in px
    #[serde(default = "default_table_font_size")]
    pub table_font_size: u32,
    /// Data table and logs content font weight ("normal" | "medium" | "semibold")
    #[serde(default = "default_table_font_weight")]
    pub table_font_weight: String,
    /// Transcript font color as a CSS color string
    #[serde(default = "default_font_color")]
    pub font_color: String,
    /// Transcript font family identifier
    #[serde(default = "default_font_family")]
    pub font_family: String,
    /// Max transcript lines to display
    pub max_lines: u32,
    /// Whether to show original text alongside translation
    pub show_original: bool,
    /// Translation mode: "soniox" | "local" | "openai"
    pub translation_mode: String,
    /// Transcript/re-transcript engine: "gemini_live_translate" | "local_mlx"
    #[serde(default = "default_transcript_engine")]
    pub transcript_engine: String,
    /// Translation timing: "on_pause" (whole sentence) | "realtime"
    #[serde(default = "default_translation_timing")]
    pub translation_timing: String,
    /// Endpoint delay in milliseconds for endpoint-based providers
    #[serde(default = "default_endpoint_delay")]
    pub endpoint_delay: u32,
    /// ElevenLabs API key for TTS narration
    pub elevenlabs_api_key: String,
    /// Whether TTS narration is enabled
    pub tts_enabled: bool,
    /// TTS provider: "edge" | "microsoft" | "google-free" | "tiktok" | "google" | "elevenlabs"
    pub tts_provider: String,
    /// ElevenLabs voice ID
    pub tts_voice_id: String,
    /// TTS speed multiplier (Web Speech)
    pub tts_speed: f64,
    /// Edge TTS voice name
    pub edge_tts_voice: String,
    /// Edge TTS speed percentage
    pub edge_tts_speed: i32,
    /// Auto-read new translations aloud
    pub tts_auto_read: bool,
    /// Google Cloud TTS API key
    pub google_tts_api_key: String,
    /// Google TTS voice name
    pub google_tts_voice: String,
    /// Google TTS speaking rate
    pub google_tts_speed: f64,
    /// Microsoft v2 (Edge endpoint, dynamic voice list) selected voice
    pub microsoft_v2_voice: String,
    /// Microsoft v2 speed percentage (reuses edge synth)
    pub microsoft_v2_speed: i32,
    /// Google Free (android-tts) language token, e.g. "vi-VN" | "en-US"
    pub google_free_voice: String,
    /// Optional user Google API key for Google Free. When set, overrides the build-time
    /// GOOGLE_FREE_TTS_KEY. Empty → fall back to the build-time key (if any).
    #[serde(default)]
    pub google_free_api_key: String,
    /// Google Free client-side playback speed (endpoint has no rate param). 1.0 = normal.
    #[serde(default = "default_local_tts_speed")]
    pub google_free_speed: f32,
    /// TikTok TTS speaker code, e.g. "BV074_streaming"
    pub tiktok_voice: String,
    /// TikTok client-side playback speed (endpoint has no rate param). 1.0 = normal.
    #[serde(default = "default_local_tts_speed")]
    pub tiktok_speed: f32,
    /// TikTok sessionid cookie (user-supplied; required by the endpoint)
    pub tiktok_session_id: String,
    /// Local offline (Piper/sherpa-onnx) selected voice id, e.g. "vi_VN-vais1000-medium"
    #[serde(default)]
    pub local_tts_voice: String,
    /// Local offline TTS speed (1.0 = normal). Piper length-scale is applied inversely.
    #[serde(default = "default_local_tts_speed")]
    pub local_tts_speed: f32,
    /// Folder where local TTS models are stored; empty = default app-data location.
    #[serde(default)]
    pub local_tts_models_dir: String,
    /// OpenAI Realtime: when true server generates translated audio.
    /// Default false — speaker → mic feedback loop on shared devices.
    #[serde(default)]
    pub openai_audio_output: bool,
    /// Auto-pause session when silence/inactivity exceeds N minutes (0 = disabled).
    #[serde(default = "default_inactivity_timeout_min")]
    pub inactivity_timeout_min: u32,
    /// Custom template for Notes (Markdown)
    #[serde(default)]
    pub template_notes: Option<String>,
    /// Whether handwritten notes should be used as source material for Meeting Minutes
    #[serde(default = "default_meeting_minutes_use_notes")]
    pub meeting_minutes_use_notes: bool,
    /// Default language for generated meeting minutes
    #[serde(default = "default_meeting_minutes_lang")]
    pub meeting_minutes_lang: String,
    /// Automatically save generated Meeting Minutes to the configured Obsidian vault.
    #[serde(default)]
    pub obsidian_export_enabled: bool,
    #[serde(default)]
    pub obsidian_export_excluded_sessions: Vec<String>,
    /// Local filesystem path to the selected Obsidian vault.
    #[serde(default)]
    pub obsidian_vault_path: String,
    /// User-managed Meeting Minutes templates keyed by stable ID.
    #[serde(default)]
    pub meeting_minutes_templates: Vec<MeetingMinutesTemplate>,
    /// Custom template for Meeting Minutes - Vietnamese (Markdown)
    #[serde(default)]
    pub template_minutes_vi: Option<String>,
    /// Custom template for Meeting Minutes - Japanese (Markdown)
    #[serde(default)]
    pub template_minutes_ja: Option<String>,
    /// Custom template for Meeting Minutes - English (Markdown)
    #[serde(default)]
    pub template_minutes_en: Option<String>,
    /// Custom template for Meeting Minutes - Tech - Vietnamese (Markdown)
    #[serde(default)]
    pub template_minutes_tech_vi: Option<String>,
    /// Custom template for Meeting Minutes - Tech - Japanese (Markdown)
    #[serde(default)]
    pub template_minutes_tech_ja: Option<String>,
    /// Custom template for Meeting Minutes - Tech - English (Markdown)
    #[serde(default)]
    pub template_minutes_tech_en: Option<String>,
    /// Custom template for Meeting Minutes - 1-on-1 - Vietnamese (Markdown)
    #[serde(default)]
    pub template_minutes_1on1_vi: Option<String>,
    /// Custom template for Meeting Minutes - 1-on-1 - Japanese (Markdown)
    #[serde(default)]
    pub template_minutes_1on1_ja: Option<String>,
    /// Custom template for Meeting Minutes - 1-on-1 - English (Markdown)
    #[serde(default)]
    pub template_minutes_1on1_en: Option<String>,
    /// Custom template for Meeting Minutes - Personal - Vietnamese (Markdown)
    #[serde(default)]
    pub template_minutes_personal_vi: Option<String>,
    /// Custom template for Meeting Minutes - Personal - Japanese (Markdown)
    #[serde(default)]
    pub template_minutes_personal_ja: Option<String>,
    /// Custom template for Meeting Minutes - Personal - English (Markdown)
    #[serde(default)]
    pub template_minutes_personal_en: Option<String>,
    /// Default logs scope filter on app open: "work" | "personal" | "all" | "last"
    #[serde(default = "default_logs_scope_setting")]
    pub default_logs_scope: String,
    /// Enable optional Git backup for managed meeting data.
    #[serde(default)]
    pub git_backup_enabled: bool,
    /// Legacy field retained so existing settings files remain compatible.
    /// Git backup now uses the current storage directory automatically.
    #[serde(default)]
    pub git_backup_repo_path: String,
    /// Automatically create local Git commits.
    #[serde(default = "default_git_auto_commit")]
    pub git_backup_auto_commit: bool,
    /// Commit and push immediately after a meeting is saved.
    #[serde(default = "default_git_commit_on_meeting_end")]
    pub git_backup_commit_on_meeting_end: bool,
    /// Commit interval in minutes when automatic commit is enabled.
    #[serde(default = "default_git_commit_interval")]
    pub git_backup_commit_interval_min: u32,
    /// Automatically push commits to the configured Git remote.
    #[serde(default)]
    pub git_backup_auto_push: bool,
    /// Push interval in minutes when automatic push is enabled.
    #[serde(default = "default_git_push_interval")]
    pub git_backup_push_interval_min: u32,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            app_language: default_app_language(),
            soniox_api_key: String::new(),
            openai_api_key: String::new(),
            gemini_api_key: String::new(),
            gemini_model: "auto".to_string(),
            gemini_live_translation_mode: default_gemini_live_translation_mode(),
            gemini_grouped_text_model: default_gemini_grouped_text_model(),
            gemini_live_glossary: GeminiLiveGlossarySettings::default(),
            qwen_api_key: String::new(),
            source_language: "en".to_string(),
            target_language: "ja".to_string(),
            audio_source: "system".to_string(),
            overlay_opacity: 0.85,
            font_size: 16,
            note_font_size: default_note_font_size(),
            note_font_family: default_note_font_family(),
            menu_font_family: default_menu_font_family(),
            menu_font_size: default_menu_font_size(),
            menu_font_weight: default_menu_font_weight(),
            table_font_family: default_table_font_family(),
            table_font_size: default_table_font_size(),
            table_font_weight: default_table_font_weight(),
            font_color: default_font_color(),
            font_family: default_font_family(),
            max_lines: 5,
            show_original: true,
            translation_mode: "gemini".to_string(),
            transcript_engine: default_transcript_engine(),
            translation_timing: default_translation_timing(),
            endpoint_delay: default_endpoint_delay(),
            elevenlabs_api_key: String::new(),
            tts_enabled: false,
            tts_provider: "edge".to_string(),
            tts_voice_id: "21m00Tcm4TlvDq8ikWAM".to_string(),
            tts_speed: 1.2,
            edge_tts_voice: "vi-VN-HoaiMyNeural".to_string(),
            edge_tts_speed: 50,
            tts_auto_read: true,
            google_tts_api_key: String::new(),
            google_tts_voice: "vi-VN-Chirp3-HD-Aoede".to_string(),
            google_tts_speed: 1.0,
            microsoft_v2_voice: "vi-VN-HoaiMyNeural".to_string(),
            microsoft_v2_speed: 20,
            google_free_voice: "vi-VN".to_string(),
            google_free_api_key: String::new(),
            google_free_speed: 1.0,
            tiktok_voice: "BV074_streaming".to_string(),
            tiktok_speed: 1.0,
            tiktok_session_id: String::new(),
            local_tts_voice: "vi_VN-vais1000-medium".to_string(),
            local_tts_speed: 1.0,
            local_tts_models_dir: String::new(),
            openai_audio_output: false,
            inactivity_timeout_min: 10,
            template_notes: None,
            meeting_minutes_use_notes: true,
            meeting_minutes_lang: default_meeting_minutes_lang(),
            obsidian_export_enabled: false,
            obsidian_export_excluded_sessions: Vec::new(),
            obsidian_vault_path: String::new(),
            meeting_minutes_templates: Vec::new(),
            template_minutes_vi: None,
            template_minutes_ja: None,
            template_minutes_en: None,
            template_minutes_tech_vi: None,
            template_minutes_tech_ja: None,
            template_minutes_tech_en: None,
            template_minutes_1on1_vi: None,
            template_minutes_1on1_ja: None,
            template_minutes_1on1_en: None,
            template_minutes_personal_vi: None,
            template_minutes_personal_ja: None,
            template_minutes_personal_en: None,
            default_logs_scope: "work".to_string(),
            git_backup_enabled: false,
            git_backup_repo_path: String::new(),
            git_backup_auto_commit: true,
            git_backup_commit_on_meeting_end: true,
            git_backup_commit_interval_min: 30,
            git_backup_auto_push: false,
            git_backup_push_interval_min: 60,
        }
    }
}

fn default_logs_scope_setting() -> String {
    "work".to_string()
}

fn default_app_language() -> String {
    "en".to_string()
}

fn default_git_auto_commit() -> bool {
    true
}

fn default_git_commit_on_meeting_end() -> bool {
    true
}

fn default_git_commit_interval() -> u32 {
    30
}

fn default_git_push_interval() -> u32 {
    60
}

fn default_translation_timing() -> String {
    "on_pause".to_string()
}

fn default_endpoint_delay() -> u32 {
    3000
}

fn default_overlay_opacity() -> f64 {
    0.85
}

fn default_inactivity_timeout_min() -> u32 {
    10
}

fn default_meeting_minutes_use_notes() -> bool {
    true
}

fn default_meeting_minutes_lang() -> String {
    "en".to_string()
}

fn default_note_font_size() -> u32 {
    14
}

fn default_note_font_family() -> String {
    "system".to_string()
}

fn default_menu_font_family() -> String {
    "system".to_string()
}

fn default_menu_font_size() -> u32 {
    12
}

fn default_menu_font_weight() -> String {
    "medium".to_string()
}

fn default_table_font_family() -> String {
    "system".to_string()
}

fn default_table_font_size() -> u32 {
    13
}

fn default_table_font_weight() -> String {
    "medium".to_string()
}

/// Serde default for `local_tts_speed` (field-level default would give 0.0).
fn default_local_tts_speed() -> f32 {
    1.0
}

fn default_font_color() -> String {
    "#ffffff".to_string()
}

fn default_font_family() -> String {
    "system".to_string()
}

fn default_gemini_model() -> String {
    "auto".to_string()
}

fn default_gemini_live_translation_mode() -> String {
    "direct".to_string()
}

fn default_gemini_grouped_text_model() -> String {
    "gemini-4-hydrogen".to_string()
}

fn default_transcript_engine() -> String {
    "gemini_live_translate".to_string()
}

const RELEASE_IDENTIFIER: &str = "com.meetminder.desktop";

fn settings_identifier() -> &'static str {
    option_env!("MEET_MINDER_BUILD_IDENTIFIER").unwrap_or(RELEASE_IDENTIFIER)
}

/// Get the settings file path
/// ~/Library/Application Support/<bundle identifier>/settings.json
fn settings_path() -> PathBuf {
    let mut path = dirs::config_dir().unwrap_or_else(|| PathBuf::from("."));
    path.push(settings_identifier());
    path.push("settings.json");
    path
}

fn release_settings_path() -> PathBuf {
    let mut path = dirs::config_dir().unwrap_or_else(|| PathBuf::from("."));
    path.push(RELEASE_IDENTIFIER);
    path.push("settings.json");
    path
}

impl Settings {
    /// Load settings from disk, or return defaults
    pub fn load() -> Self {
        let path = settings_path();
        let fallback_path =
            (settings_identifier() != RELEASE_IDENTIFIER).then(release_settings_path);

        Self::load_from_paths(&path, fallback_path.as_deref())
    }

    fn load_from_paths(path: &std::path::Path, fallback_path: Option<&std::path::Path>) -> Self {
        if path.exists() {
            return fs::read_to_string(path)
                .ok()
                .and_then(|content| serde_json::from_str(&content).ok())
                .map(normalize_loaded_settings)
                .unwrap_or_default();
        }

        fallback_path
            .and_then(|path| fs::read_to_string(path).ok())
            .and_then(|content| serde_json::from_str(&content).ok())
            .map(normalize_loaded_settings)
            .unwrap_or_default()
    }

    /// Save settings to disk
    pub fn save(&self) -> Result<(), String> {
        let path = settings_path();

        // Ensure parent directory exists
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Failed to create config dir: {}", e))?;
        }

        let json = serde_json::to_string_pretty(self)
            .map_err(|e| format!("Failed to serialize: {}", e))?;

        fs::write(&path, json).map_err(|e| format!("Failed to write settings: {}", e))?;

        Ok(())
    }
}

fn normalize_loaded_settings(mut settings: Settings) -> Settings {
    if settings.target_language.trim().is_empty()
        || settings.target_language.eq_ignore_ascii_case("none")
        || settings.target_language.eq_ignore_ascii_case("off")
    {
        settings.target_language = "ja".to_string();
    }
    // Direct Live Translate uses one fixed model. Keep its compatibility field
    // on Auto; grouped text model preference is stored separately below.
    settings.gemini_model = "auto".to_string();
    if !matches!(
        settings.gemini_grouped_text_model.as_str(),
        "gemini-4-hydrogen" | "gemini-3.8-flash" | "gemini-flash-latest"
    ) {
        settings.gemini_grouped_text_model = default_gemini_grouped_text_model();
    }
    if settings.gemini_live_translation_mode != "direct"
        && settings.gemini_live_translation_mode != "batch"
    {
        settings.gemini_live_translation_mode = default_gemini_live_translation_mode();
    }
    if settings.transcript_engine != "gemini_live_translate"
        && settings.transcript_engine != "gemini_transcribe"
        && settings.transcript_engine != "local_mlx"
    {
        settings.transcript_engine = default_transcript_engine();
    }
    settings
}

/// Thread-safe settings state managed by Tauri
pub struct SettingsState(pub Mutex<Settings>);

#[cfg(test)]
mod tests {
    use super::*;

    fn temporary_settings_directory() -> PathBuf {
        std::env::temp_dir().join(format!(
            "meet-minder-settings-test-{}",
            uuid::Uuid::new_v4()
        ))
    }

    #[test]
    fn test_load_settings_from_isolated_path_and_prefer_primary() {
        let directory = temporary_settings_directory();
        fs::create_dir_all(&directory).expect("should create test settings directory");
        let primary_path = directory.join("settings.json");
        let fallback_path = directory.join("release-settings.json");
        fs::write(
            &primary_path,
            r#"{"gemini_api_key":"test-key","target_language":"none","transcript_engine":"legacy"}"#,
        )
        .expect("should write primary test settings");
        fs::write(
            &fallback_path,
            r#"{"gemini_api_key":"fallback-key","target_language":"ja"}"#,
        )
        .expect("should write fallback test settings");

        let settings = Settings::load_from_paths(&primary_path, Some(&fallback_path));

        assert_eq!(settings.gemini_api_key, "test-key");
        assert_eq!(settings.target_language, "ja");
        assert_eq!(settings.transcript_engine, "gemini_live_translate");
        fs::remove_dir_all(directory).expect("should remove test settings directory");
    }

    #[test]
    fn test_load_settings_uses_fallback_only_when_primary_is_missing() {
        let directory = temporary_settings_directory();
        fs::create_dir_all(&directory).expect("should create test settings directory");
        let primary_path = directory.join("settings.json");
        let fallback_path = directory.join("release-settings.json");
        fs::write(
            &fallback_path,
            r#"{"gemini_api_key":"fallback-key","target_language":"ja"}"#,
        )
        .expect("should write fallback test settings");

        let settings = Settings::load_from_paths(&primary_path, Some(&fallback_path));

        assert_eq!(settings.gemini_api_key, "fallback-key");
        assert_eq!(settings.target_language, "ja");
        fs::remove_dir_all(directory).expect("should remove test settings directory");
    }

    #[test]
    fn test_load_settings_without_files_returns_defaults() {
        let directory = temporary_settings_directory();
        let primary_path = directory.join("settings.json");

        let settings = Settings::load_from_paths(&primary_path, None);

        assert_eq!(settings.gemini_api_key, "");
        assert_eq!(settings.source_language, "en");
        assert_eq!(settings.target_language, "ja");
    }

    #[test]
    fn test_default_settings() {
        let s = Settings::default();
        assert_eq!(s.app_language, "en");
        assert_eq!(s.gemini_model, "auto");
        assert_eq!(s.transcript_engine, "gemini_live_translate");
        assert_eq!(s.source_language, "en");
        assert_eq!(s.target_language, "ja");
        assert_eq!(s.audio_source, "system");
        assert_eq!(s.font_size, 16);
        assert_eq!(s.note_font_size, 14);
        assert_eq!(s.note_font_family, "system");
        assert_eq!(s.menu_font_family, "system");
        assert_eq!(s.menu_font_size, 12);
        assert_eq!(s.menu_font_weight, "medium");
        assert_eq!(s.table_font_family, "system");
        assert_eq!(s.table_font_size, 13);
        assert_eq!(s.table_font_weight, "medium");
        assert_eq!(s.font_color, "#ffffff");
        assert_eq!(s.font_family, "system");
        assert!((s.overlay_opacity - 0.85).abs() < f64::EPSILON);
        assert_eq!(s.tts_provider, "edge");
        assert_eq!(s.inactivity_timeout_min, 10);
        assert_eq!(s.translation_timing, "on_pause");
        assert_eq!(s.endpoint_delay, 3000);
        assert!(s.show_original);
        assert!(s.tts_auto_read);
        assert!(!s.tts_enabled);
        assert!(s.meeting_minutes_use_notes);
        assert_eq!(s.meeting_minutes_lang, "en");
    }

    #[test]
    fn test_deserialize_empty_json() {
        let json_str = "{}";
        let s: Result<Settings, _> = serde_json::from_str(json_str);
        assert!(s.is_ok());
        let s = s.unwrap();
        assert_eq!(s.gemini_model, "auto");
        assert_eq!(s.font_size, 16);
        assert_eq!(s.menu_font_family, "system");
        assert_eq!(s.menu_font_size, 12);
        assert_eq!(s.menu_font_weight, "medium");
        assert_eq!(s.table_font_family, "system");
        assert_eq!(s.table_font_size, 13);
        assert_eq!(s.table_font_weight, "medium");
        assert_eq!(s.inactivity_timeout_min, 10);
        assert_eq!(s.translation_timing, "on_pause");
        assert_eq!(s.endpoint_delay, 3000);
        assert_eq!(s.font_color, "#ffffff");
        assert!(s.meeting_minutes_use_notes);
        assert_eq!(s.meeting_minutes_lang, "en");
    }

    #[test]
    fn test_deserialize_partial_json_preserves_defaults() {
        let json_str = r#"{
            "gemini_api_key": "test-key",
            "source_language": "en",
            "target_language": "ja"
        }"#;
        let s: Settings = serde_json::from_str(json_str).expect("should parse partial settings");
        assert_eq!(s.gemini_api_key, "test-key");
        assert_eq!(s.source_language, "en");
        assert_eq!(s.target_language, "ja");
        assert_eq!(s.gemini_model, "auto");
        assert!((s.overlay_opacity - 0.85).abs() < f64::EPSILON);
        assert_eq!(s.font_size, 16);
        assert!((s.tts_speed - 1.2).abs() < f64::EPSILON);
    }

    #[test]
    fn test_normalize_loaded_settings_uses_auto_model_and_supported_engines() {
        let mut settings = Settings::default();
        settings.gemini_model = "models/gemini-3.5-live-translate-preview".to_string();
        settings.transcript_engine = "gemini_transcribe".to_string();
        let normalized = normalize_loaded_settings(settings);
        assert_eq!(normalized.gemini_model, "auto");
        assert_eq!(normalized.transcript_engine, "gemini_transcribe");

        let mut legacy = Settings::default();
        legacy.gemini_model = "models/gemini-2.0-flash".to_string();
        legacy.transcript_engine = "unsupported_engine".to_string();
        let normalized = normalize_loaded_settings(legacy);
        assert_eq!(normalized.gemini_model, "auto");
        assert_eq!(normalized.transcript_engine, "gemini_live_translate");
    }

    #[test]
    fn test_serialize_deserialize_roundtrip() {
        let mut s = Settings::default();
        s.gemini_api_key = "AIzaSy123456".to_string();
        s.font_size = 20;
        s.note_font_size = 18;
        s.note_font_family = "inter".to_string();
        s.menu_font_family = "roboto".to_string();
        s.menu_font_size = 13;
        s.menu_font_weight = "semibold".to_string();
        s.table_font_family = "inter".to_string();
        s.table_font_size = 14;
        s.table_font_weight = "semibold".to_string();
        s.font_color = "#33ccff".to_string();
        s.meeting_minutes_use_notes = false;
        s.template_notes = Some("# Notes template".to_string());
        s.meeting_minutes_templates.push(MeetingMinutesTemplate {
            id: "tech".to_string(),
            name: "Technical".to_string(),
            translations: std::collections::HashMap::from([(
                "en".to_string(),
                "# Technical minutes".to_string(),
            )]),
            memo_translations: std::collections::HashMap::from([(
                "en".to_string(),
                "# Technical memo".to_string(),
            )]),
        });

        let json = serde_json::to_string(&s).expect("should serialize");
        let restored: Settings = serde_json::from_str(&json).expect("should deserialize");

        assert_eq!(restored.gemini_api_key, "AIzaSy123456");
        assert_eq!(restored.font_size, 20);
        assert_eq!(restored.note_font_size, 18);
        assert_eq!(restored.note_font_family, "inter");
        assert_eq!(restored.menu_font_family, "roboto");
        assert_eq!(restored.menu_font_size, 13);
        assert_eq!(restored.menu_font_weight, "semibold");
        assert_eq!(restored.table_font_family, "inter");
        assert_eq!(restored.table_font_size, 14);
        assert_eq!(restored.table_font_weight, "semibold");
        assert_eq!(restored.font_color, "#33ccff");
        assert!(!restored.meeting_minutes_use_notes);
        assert_eq!(
            restored.template_notes,
            Some("# Notes template".to_string())
        );
        assert_eq!(
            restored.meeting_minutes_templates[0]
                .memo_translations
                .get("en"),
            Some(&"# Technical memo".to_string())
        );
    }
}
