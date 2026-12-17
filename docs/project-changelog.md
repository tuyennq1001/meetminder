# Changelog


All notable changes to Meet Minder are documented here.
Each release section is extracted automatically by `.github/workflows/release.yml` and published as the GitHub Release body.

Format: `## v<version> - <YYYY-MM-DD>` followed by content until the next `## v` heading.

## v1.0.49 - 2026-12-17

### Fixed

- **Meeting Logs table Actions column**: Remove the Copy action button (`⧉`) from the Logs table Actions column, widen the Actions column (`152px`) so all four remaining actions (`Play`, `Export .zip`, `Edit`, `Delete`) fit without clipping the Delete button on rows with audio, and render unavailable `Play` / `Edit` buttons in a disabled state with explanatory tooltips so action buttons stay consistently aligned across every row.

## v1.0.48 - 2026-12-17

### Added

- **One-click `.zip` record export & audio export**: Add **Export .zip** (`export_session_zip`) in the Meeting Logs table and Session Viewer header to download a single ZIP archive containing the meeting's original recording (`audio/<title>.<ext>`), full transcript (`transcript/transcript.txt` and `transcript/transcript.srt`, or `transcript/transcript.md` for legacy sessions), and generated Meeting Minutes (`meeting-minutes/meeting-minutes-<lang>.md`), plus a dedicated **Export audio** (`export_session_audio`) action on the Session Viewer audio player bar, with pending autosave flushing, active-recording guards, and localized (`vi`, `en`, `ja`) feedback.

## v1.0.47 - 2026-12-17

### Added

- **Persistent Activity History popover**: Add a bell button next to the Pin button in the top toolbar that opens a localized (`vi`, `en`, `ja`) Activity History popover storing up to 50 recent background tasks and alerts (meeting saves, audio re-transcription/imports, Meeting Minutes generation, Git backup, app updates, and error notifications) in `localStorage` across app restarts, with All / Running / Failed filters, pointer cursors on interactive items, automatic badge clearing on open, and persistent deep-links/retry actions.

## v1.0.46 - 2026-12-17

### Fixed

- **Unified floating notification stack & save feedback**: Group the mini player, update-ready banner, background session-save bar, re-transcription progress bar, and minutes progress bar inside a single bottom-right flex stack with aligned widths (`min(420px, calc(100vw - 40px))`) and deterministic ordering, push toasts and autosave pills dynamically above the stack height so corner notifications no longer overlap, and suppress the redundant save-completion toast when the background save card already displays the result.

## v1.0.45 - 2026-12-16

### Fixed

- **Gemini Live Translate italic provisional backlog & pairing drift**: Prevent completed target sentences from accumulating in `LiveTranslateAssembler` when translations split into more sentences than the source transcript. Merge multi-sentence target expansions with their matching source sentence, allow completed translations to close pending source clauses even mid-stream, cap lookahead to 1 sentence so long monologues no longer render as a giant italic block, flush remaining translations and clear the italic preview on `turnComplete`, and preserve translation-only overflow segments in session storage and recorded-audio re-transcription.

## v1.0.44 - 2026-12-12

### Fixed

- **Gemini re-transcription translation JSON truncation**: Prevent `gemini-4-hydrogen` thinking tokens from exhausting `maxOutputTokens` mid-JSON during transcript translation by raising the output token budget to `65536`, setting `thinkingLevel: "LOW"` for Gemini 4 models, enforcing `responseSchema`, retrying/falling back across candidate models on empty or malformed JSON responses or `MAX_TOKENS`, and recursively splitting oversized batches if needed.

## v1.0.43 - 2026-12-12

### Fixed

- **Re-transcription API key check**: Read the saved provider API key from settings even before opening the Settings view, and hydrate Settings form inputs on startup so "Regenerate from audio" works immediately after launch.
- **Empty meeting logs on exit**: Prevent closing or quitting the app (or switching templates without typing notes) from automatically saving blank `MM_...` meeting logs with `00:00` audio.
- **Transcript terminology**: Update the "Regenerate from audio" tooltip and re-transcription messages from "Meeting Logs" to "Transcript", and clarify that previous transcripts remain archived in history.

## v1.0.42 - 2026-12-12

### Fixed

- **Read-only notes view**: Prevent pressing `Enter`, list indentation, formatting shortcuts, and text input from modifying manual notes, meeting minutes, or templates while in view mode, and hide the blinking insertion cursor until Edit mode is enabled.

## v1.0.41 - 2026-12-11

### Improved

- **Gemini Transcribe Live 1**: Upgrade Gemini Live grouped/no-translation speech recognition from `gemini-3.5-transcribe-live` to `gemini-transcribe-live-1` for lower latency, better accuracy on accented speech and background noise, and lower cost.
- **Gemini Transcribe 1 for re-transcription**: Upgrade recorded-audio re-transcription to `gemini-transcribe-1` (with `gemini-3.5-transcribe` fallback), enlarge chunk size from 2 minutes to 10 minutes while keeping speaker diarization, honor `Retry-After` / `retryDelay` on per-minute 429 limits, and fall back across multiple Gemini text models during segment translation.

## v1.0.40 - 2026-12-03

### Improved

- **Gemini Live model choices**: Choose Gemini 4 Hydrogen, lower-cost Gemini 3.8 Flash, or Gemini Flash Latest for grouped translation. The settings show the model used by the selected translation mode.
- **Shared glossary in both Gemini Live modes**: Apply complete Vietnamese ↔ Japanese glossary pairs as translation guidance during direct translation, while grouped translation uses terms as recognition hints and preserves target spellings.

## v1.0.39 - 2026-12-01

### Improved

- **Transcript history**: Keep up to 10 successful transcript versions when re-transcribing, switch between versions in the Transcript tab, and export the selected version.
- **Transcript status clarity**: Keep the saved transcript available after a failed re-transcription and distinguish it from the latest attempt status.
- **Transcript tab label**: Rename the session detail tab from “Meeting Logs” to “Transcript”.

## v1.0.38 - 2026-12-01

### Fixed

- **Re-transcription status**: Prevent an older in-flight Logs refresh from marking a successfully re-transcribed session as failed.

## v1.0.37 - 2026-11-28

### Fixed

- **Update-ready banner layout**: Keep the notification and relaunch button dimensions stable while installing or retrying an update.

## v1.0.36 - 2026-11-28

### Improved

- **Shared glossary table**: Add clear Vietnamese and Japanese column headers and keep them visible while scrolling Settings.

## v1.0.35 - 2026-11-28

### Added

- **Gemini Live grouped text translation**: Transcribe speech first, then translate up to 6 sentences together to reduce translation output and avoid generating unused speech audio.
- **Shared Vietnamese ↔ Japanese glossary**: Save names once, use them as Gemini transcription hints, and preserve the mapped spelling in grouped translations when the full name matches.

### Fixed

- **Re-transcription status**: Mark a session as completed after a successful re-transcription so a previous failure does not remain in Meeting Logs.

## v1.0.34 - 2026-11-27

### Improved

- **Markdown list indentation**: Normalize indentation by nesting level so items at the same level align consistently when the source uses two spaces, four spaces, or tabs. Draw connected guides from parent bullets through child branches.

## v1.0.33 - 2026-11-26

### Fixed

- Memo keeps its open or collapsed state when you save or discard a meeting and when you reopen Meet Minder.

## v1.0.32 - 2026-11-10

### Fixed

- **Screen & System Audio permission flow**: Check macOS authorization before requesting permission again. If macOS reports access as enabled but capture still fails, show recovery guidance instead of reopening the same prompt.

## v1.0.31 - 2026-11-07

### Fixed

- **Memo drawer initial state**: Open Memo by default until a preference is saved, then remember whether it was open or collapsed across app launches.

## v1.0.28 - 2026-10-27

### Added

- **Search meeting content**: Find and navigate matches in Meeting Minutes, manual notes, and Meeting Logs.

## v1.0.29 - 2026-10-27

### Fixed

- **Updater install state**: Keep the downloaded update resource when checking the same version again, so the install action still has the downloaded package.

## v1.0.30 - 2026-10-27

### Improved

- **Updater recovery guidance**: Show the update error and provide a direct GitHub Releases download action when automatic update checks, downloads, or installs fail.

## v1.0.27 - 2026-10-23

### Fixed

- **Escape with unsaved text edits**: Keep the Save / Discard / Continue editing prompt open when pressing Escape inside a text editor.

### Release

- **Apple Silicon only**: Build, sign, publish, and auto-update macOS arm64 releases only.

## v1.0.26 - 2026-10-23

### Improved

- **Meeting Minutes, saved notes, and templates**: Open these text areas in read-only mode; use Edit, Save, or Cancel to control changes.
- **Unsaved edit protection**: Offer Save, Discard, or Continue editing before switching content areas, languages, templates, or leaving with Escape.

### Release

- **Apple Silicon only**: Build, sign, publish, and auto-update macOS arm64 releases only.

## v1.0.25 - 2026-10-23

### New Features

- **Meeting Logs transcript status**: Show whether each recording is transcribed, not transcribed, processing, failed, or unknown. Persist the latest status and error, including interrupted processing, across app restarts.
- **Status filtering and sorting**: Filter and sort Meeting Logs by transcript status in Work, Personal, and All scopes. Processing remains visible on the active row without appearing as a filter choice.

### Release

- **Apple Silicon only**: Build, sign, publish, and auto-update macOS arm64 releases only.

## v1.0.24 - 2026-10-15

### Fixed

- **Git push errors follow the selected language**: Translate SSH connection failures and remote access errors in the status and push history.
- **Compact Meeting Logs controls**: Use a small Import button with a descriptive tooltip, and keep the retention and Git schedule dropdowns compact.

### Release

- **Apple Silicon only**: Build, sign, publish, and auto-update macOS arm64 releases only.

## v1.0.23 - 2026-10-15

### New Features

- **Optimize storage**: Preview and remove old audio recordings while preserving meeting logs, transcripts, notes, and minutes. Choose a 1-week, 1-month, 3-month, or 6-month retention period.
- **Safe cleanup preview**: Show linked and orphan recordings, file counts, reclaimable size, and files kept because their dates are unknown before confirming deletion.

### Release

- **Apple Silicon only**: Build, sign, publish, and auto-update macOS arm64 releases only.

## v1.0.21 - 2026-10-14

### Fixed

- **Meeting Logs toolbar alignment**: Align the Import action with Search while keeping the supported-format hint visible.
- **Meeting minutes generation button**: Reduce the Generating button footprint and keep its loading indicator compact.

### Release

- **Apple Silicon only**: Build, sign, publish, and auto-update macOS arm64 releases only.

## v1.0.22 - 2026-10-15

### Fixed

- **Memo template selection**: Keep a manually selected minutes template when changing scope or category, and preserve it through project metadata updates.
- **Memo drawer state**: Remember whether Memo is open or collapsed across app restarts and updates.

### Release

- **Apple Silicon only**: Build, sign, publish, and auto-update macOS arm64 releases only.

## v1.0.20 - 2026-10-14

### Fixed

- **Updater responsiveness**: Throttle download progress rendering, apply finite request timeouts, and defer app installation until the user chooses to restart.

### Release

- **Apple Silicon only**: Build, sign, publish, and auto-update macOS arm64 releases only.

## v1.0.19 - 2026-10-13

### Fixed

- **Meeting Logs empty state layout**: Keep the import guidance and action together in the empty panel and align the toolbar controls consistently.

### Release

- **Apple Silicon only**: Build, sign, publish, and auto-update macOS arm64 releases only.

## v1.0.18 - 2026-10-13

### Improved

- **Meeting Logs navigation**: Clicking Meeting Logs while viewing log details returns to the meeting list.

## v1.0.17 - 2026-10-13

### Fixed

- **External-speaker echo in recordings**: Apply local AEC3 echo cancellation to the microphone signal in macOS Both mode, then mix it with system audio for recording and recognition.

## v1.0.16 - 2026-10-13

### Improved

- **Meeting note pulldown response**: Avoid unnecessary tag dropdown DOM cleanup when opening Customer, Project, or Category selectors.
- **Meeting minutes template label**: Keep the localized “select template” placeholder visible while Standard remains the default template.

## v1.0.15 - 2026-10-12

### Fixed

- **Meeting notes toolbar layout**: Keep the title and metadata selectors from overlapping, balance the available widths, and show the requested localized prompts.
- **Empty tag field styling**: Remove the rounded inner input so the empty Tag control matches the square toolbar frame.

## v1.0.14 - 2026-10-12

### Fixed

- **Meeting note pulldown response**: Avoid repeated scans and unnecessary option rebuilds when changing scope, customer, project, category, or meeting minutes template.

## v1.0.13 - 2026-10-11

### Improved

- **Settings navigation**: Add a dedicated About & Updates entry to Settings so users can find app information and update controls.


## v1.0.12 - 2026-10-10

### Improved

- **Meeting log re-transcription**: Use the selected translation engine and its matching API key for both audio transcription and translation, including Local MLX.

## v1.0.11 - 2026-10-10

### Fixed

- **Settings navigation**: Restore the in-app Settings button and remove the duplicate macOS menu item.
- **Meeting Logs localization**: Refresh the logs screen when the app language changes and translate its Japanese navigation label.

## v1.0.10 - 2026-10-05

### Fixed

- **GitHub Release publishing**: Publish completed releases publicly with their installer and updater assets.

## v1.0.9 - 2026-10-05

### Fixed

- **macOS notarization**: Sign the regenerated DMG before notarization and verify its Developer ID signature.

## v1.0.8 - 2026-10-05

### Fixed

- **macOS Release signatures**: Finalize the app signature after Tauri bundling, verify the expected Developer ID, and regenerate the updater archive and notarized DMG from the verified app.
- **Dev update isolation**: Prevent Dev builds from consuming the Release update feed and replacing their separate macOS app identity.
- **Markdown list guides**: Align nested-list vertical guides with their parent bullet markers.

## v1.0.7 - 2026-10-03

### Fixed

- **Markdown list guides**: Align nested-list vertical guides with their parent bullet markers.

## v1.0.6 - 2026-10-02

### Added

- **Menu shortcuts**: Add Check for Updates to Help and move Settings to the macOS Meet Minder menu.

### Fixed

- **Updater download URLs**: Normalize release asset filenames and validate generated manifest URLs to prevent 404 errors on macOS and Windows updates.

## v1.0.5 - 2026-10-02

### Improved

- **Manual Notes editing**: Edit notes directly and save them automatically while keeping edits when switching meetings.
- **Meeting Minutes language handling**: Show empty-state, progress, autosave, and result notices in the selected app language.
- **Notification placement**: Keep frequent toast and autosave notices in the lower-right corner.
- **Markdown list guides**: Align nested-list vertical guides with their indentation levels.

## v1.0.4 - 2026-10-01

### Added

- **Nested Markdown list guides**: Show indentation guides while editing nested lists in meeting notes.

### Improved

- **Storage reliability and localized errors**: Make storage changes safer and show clearer errors in the selected app language.
- **Markdown export settings**: Keep content choices disabled until Markdown export is enabled.
- **Settings readability**: Keep screen, group, and detail text in a consistent hierarchy that follows the chosen Settings font size.

## v1.0.3 - 2026-10-01

### Added

- **Markdown meeting export**: Export AI Meeting Minutes in the source and target languages, along with manual notes, into Markdown files. Choose which sections to include in Settings and review or edit the export before saving.
- **Project and customer context**: Include meeting metadata such as project and customer in exported Markdown.

### Improved

- **Matching source and target languages**: Allow the same language on both sides and handle Gemini's paired response without forcing a different target language.
- **Help menu and contact details**: Make the app help menu functional and standardize the support email as `tuyennq.1001@gmail.com`.

## v1.0.2 - 2026-09-25

### Improved

- **Audio re-transcription queue**: Queue multiple meeting recordings and process them one at a time. Cancelling stops only the current task; queued recordings continue automatically.
- **Faster re-transcription**: Removed the extra confirmation dialog and moved the replacement details into the action tooltip.

## v1.0.1 - 2026-09-23

### Fixed

- **Gemini Free Tier re-transcript reliability**: Added stable Lite-first model fallback, bounded exponential backoff with jitter for transient `408/429/5xx` errors, and sequential chunk processing to reduce Free Tier overload.
- **Malformed transcript recovery**: Retries invalid candidate JSON and salvages UTF-8 transcript segments when Gemini cuts output mid-string instead of failing the entire re-transcription.
- **Settings clarity**: Removed the redundant Gemini Live model selector; Live Translate now uses the recommended compatible model automatically.

## v1.0.0 - 2026-09-12

### Highlights & Key Features

- **Meet Minder v1.0.0 Milestone Release**: First official stable release, evolving Meet Minder into a **Privacy-First, Cross-Platform AI Meeting Assistant & Smart Minutes Hub**.
- **Google Gemini Live API as Flagship Engine**:
  - Ultra-low latency bidirectional real-time streaming over WebSockets (raw PCM audio).
  - High-quality speech-to-text & translation powered by **Google AI Studio generous Free Tier** (no paid subscription required).
  - Dynamic model discovery with automatic fallback (`gemini-2.0-flash`, `gemini-2.5-flash`).
  - Project-specific glossary and custom vocabulary pairing support.
- **100% Offline with Local MLX**:
  - Fully offline, zero-network, privacy-preserving transcription and translation running locally on Apple Silicon (M1–M4). Free forever with no API keys needed.
- **Audio Recording File Import (Transcribe & Minutes from Audio)**:
  - Import existing meeting recordings in standard formats: `.mp3`, `.m4a`, `.wav`, `.aac`, `.ogg`, `.flac`.
  - Drag-and-drop or browse local files.
  - Automatic background speech recognition and optional automatic AI Meeting Minutes generation.
  - Generates a full meeting session with synced waveform audio player, timeline, notes, and meeting minutes.
- **Automatic Git Backup & Cloud Sync**:
  - Seamless Git integration for your meeting archive folder.
  - Auto-commits meeting minutes, notes, and metadata on meeting finish (`⌘ T`).
  - Scheduled background push to private Git remotes (GitHub, GitLab, Bitbucket) with in-app audit history of the last 5 syncs.
- **Customizable Prompt Templates Manager**:
  - Tailor System and User prompts for diverse meeting types (Daily Standups, Tech Architecture, Client Proposals, 1-on-1s).
  - One-click re-generation of meeting minutes.
- **Obsidian-Style 3-Tab Session Hub**:
  - **Tab 1: AI Meeting Minutes**: Executive summary, key decisions, action items.
  - **Tab 2: Markdown Notes (CodeMirror 6)**: Live preview, formatting toolbar, interactive checklists (`[ ]` / `[x]`), and quick drawer (`⌘ N`).
  - **Tab 3: Timeline & Synced Audio Scrubber**: Speaker-differentiated timeline, inline transcript editing, and jump-to-audio sentence scrubber.
- **Multi-Language User Interface (i18n)**:
  - Complete localization across English, Japanese (日本語), and Vietnamese (Tiếng Việt).
- **Keyboard Shortcuts**:
  - Fast keyboard navigation: `⌘S` (Start/Pause), `⌘C` (Continue), `⌘T` (Save & Stop), `⌘N` (Take Note), `⌘L` (Live view), `⌘O` (Logs), `⌘1/2/3` (Audio source), `⌘,` (Settings), `?` (Shortcuts cheat sheet).
- **Authorship & Support**:
  - Created & developed by Terry ([tuyennq.1001@gmail.com](mailto:tuyennq.1001@gmail.com)).
- **Cleaned Codebase**:
  - Removed deprecated TTS Read Mode to focus 100% on live meeting transcription and intelligence.

---

## v0.9.6 - 2026-09-07

### Fixed

- **Đồng bộ khoá updater**: Cập nhật public key trong cấu hình ứng dụng để khớp với Tauri private key mới dùng cho chữ ký các bản cập nhật.

---

## v0.9.5 - 2026-09-07

### Fixed

- **Sửa pipeline Release**: Đưa cấu hình tạo updater artifacts vào file Tauri release riêng và dùng cấu hình này nhất quán cho macOS Apple Silicon, macOS Intel và Windows.
- **Kiểm tra artifact và secret rõ ràng hơn**: Workflow dùng `npm ci`, kiểm tra signing key/chứng chỉ trước khi build, và dừng rõ ràng nếu thiếu gói hoặc chữ ký updater.

---

## v0.9.4 - 2026-09-07

### Improved

- **Take Note gọn và dễ thao tác hơn**: Tách thanh metadata và thanh định dạng, đưa nút Copy note xuống thanh định dạng, giữ lại thanh metadata khi thu gọn ghi chú, đồng thời tối ưu kích thước input tên cuộc họp và tag.
- **Soạn thảo Markdown**: Bổ sung liên kết có thể bấm mở, xử lý Cmd + ← dừng trước dấu đầu dòng, và lưu ảnh paste dưới dạng attachment riêng thay vì chèn chuỗi Base64 dài vào nội dung.
- **An toàn dữ liệu và phiên bản Dev**: Ghi nhớ ảnh ghi chú trong dữ liệu phiên họp, giữ nội dung transcript khi đổi ngôn ngữ, yêu cầu nhấn Cmd + Q hai lần để thoát, và không tự mở DevTools trong bản Dev.

### Fixed

- Sửa lỗi Enter tạo dòng đôi, lỗi căn lề và vùng click bên phải của input tên cuộc họp.
- Tách hai pill Cửa sổ và Nguồn trên thanh toolbar Live.

---

## v0.9.3 - 2026-09-07

### Improved

- **Đồng bộ nút cuộn xuống mới nhất trong Logs**: Thống nhất thiết kế nút cuộn `[ ↓ Mới nhất ]` dạng pill gradient hiện đại tương tự màn hình Live transcript.
- **Tối ưu vị trí nút cuộn**: Căn giữa nổi phía dưới khung xem log (`bottom: 20px`), giải quyết triệt để lỗi nút tròn cũ đè lên số timeline timestamp và hỗ trợ cuộn mượt cho cả chế độ xem đơn cột lẫn 2 cột.

---

## v0.9.2 - 2026-09-07

### Fixed

- **Khắc phục lỗi layout hiển thị Logs đơn cột**: Sửa lỗi cột transcript bị co hẹp ngang (width 0px) và lỗi không cuộn được khi xem cuộc họp chỉ có bản gốc (không có bản dịch).
- **Cân đối thanh điều hướng Subbar**: Thêm co dãn linh hoạt (`flex: 1; overflow: hidden`) cho phần bên trái của thanh subbar (`.session-tab-subbar-left`), tránh tràn giao diện các nút thao tác bên phải trên màn hình hẹp.
- **Buộc reflow layout khi chuyển tab**: Kích hoạt tính toán lại layout đồng bộ (`getBoundingClientRect`) trên WebKit/Tauri khi chuyển tab Minutes/Notes/Logs, tránh lỗi vỡ hoặc mất kích thước khung xem.

---

## v0.9.1 - 2026-07-11

### Fixed — engine picker no longer traps users

- **Cloud engines stay selectable without a key.** Soniox / OpenAI were disabled in the engine dropdown until a valid key was entered — a catch-22, since you had to select the engine to add its key. All key-based engines (Soniox, OpenAI, Qwen) are now selectable with a highlighted "cần API key" hint; the session is still blocked at Start until the key is present.
- **Local MLX detected by hardware, not binary arch.** On an Apple Silicon Mac running the x64 build (Rosetta), the app reported arch "x86_64" and wrongly disabled Local MLX. It now asks the real CPU via `sysctl hw.optional.arm64`, so Local works regardless of which build you installed. Local MLX is also no longer hard-disabled on unsupported machines — it shows a clear warning and is blocked at Start.

### Docs

- Added a "which build do I download?" table (Apple Silicon vs Intel vs Windows) to the README and release notes — several users had installed the x64 Mac build on Apple Silicon.

---

## v0.9.0 - 2026-07-11

> First tagged release since v0.7.3 — also ships everything in the v0.8.0 section below (local/online TTS providers, Read mode, custom Vietnamese voices).

### ⬇️ Which file do I download?

| Your machine | Download |
|---|---|
| **Mac Apple Silicon** (M1/M2/M3/M4) | `MeetMinder_0.9.0_aarch64.dmg` |
| **Mac Intel** (pre-2020) | `MeetMinder_0.9.0_x64.dmg` |
| **Windows** | `MeetMinder_0.9.0_x64-setup.exe` |

On a Mac,  → About This Mac → "Chip": **Apple** = aarch64, **Intel** = x64. The `.app.tar.gz`, `.sig`, and `latest.json` files are for the auto-updater — no need to download them.

### Changed — Main UI redesigned around 3 activities

- **Activity switcher `[🎙 Live | 📖 Đọc | 📚 Thư viện]`** replaces the Live/Read toggle and the separate Sessions screen. Each space shows only its own controls; a live session keeps running in the background while you browse Thư viện (red badge on the Live tab).
- **Live toolbar consolidated** from ~15 buttons to: status line (engine · languages · audio-source dropdown), transcript, and a footer with one primary [▶ Bắt đầu/Dừng] button, TTS, and a ⋯ menu (copy, clear, font size, text color, dual-view, compact, shortcuts). Audio source is now a dropdown — ⌘1/2/3 still switch it.
- **Two window modes**: ⤢ toggles between the compact overlay and an expanded (~900×640) window that's comfortable for Đọc and Thư viện. Each mode remembers the size you resize it to.
- **Toolbar auto-hides while translating** (3s idle → hidden; move the mouse or hover the top edge to reveal). Toggle it off in the ⋯ menu. Manual Compact remains.
- **Đọc quick voice picker** — change the active TTS voice right in the Read panel; "Chỉnh thêm…" deep-links to Settings → TTS.
- **Shortcut cheat-sheet** — press `?` (or ⋯ → Phím tắt).
- Minimize button removed from the toolbar (⌘M still works).

### Technical

- New `src/js/ui-shell.js` owns activity navigation, the ⋯/dropdown popover helper, window modes (localStorage persistence), and the unified chrome hide/show used by both auto-hide and manual Compact.
- `sessions-view` removed; its list/viewer markup now lives in the Thư viện panel. `mode-toggle` removed; `_readMode` kept as a legacy alias of `getActivity()==='read'`.
- Transcript scrolling moved from `#transcript-container` to `#transcript-content` (container is now a flex column hosting the status/action rows).

---

## v0.8.0 - 2026-07-06

### Added

- **Read mode — in-overlay Vietnamese TTS reader.** A new Live ↔ Read toggle in the toolbar (default Live). Paste or type Vietnamese text and the app reads it aloud with the currently selected TTS provider — no character limit (text is sentence-chunked, one synth call per chunk). Play / Pause / Stop, "đoạn N/M" progress, and a current-chunk highlight.
  - Local voice uses Trudio-style prefetch (lookahead) for near-gapless reading; other providers read sequentially to avoid rate-limit bursts.
  - No text is silently dropped: a chunk that fails synth/decode after a bounded retry is shown as a visible per-chunk error marker.
  - Read plays on its own audio path, fully isolated from Live capture→translate→speak (no regression). Nothing is written to disk — audio stays in memory and is freed as it plays.

- **Google TTS — Free: optional user API key.** Settings → TTS → Google TTS — Free now has an optional Google API key field. If set, that key is used; otherwise the app's built-in key (if any). With neither key present the provider is unavailable — no hardcoded fallback. The key is stored locally and redacted from any error output.

- **Local (Offline) TTS provider — Piper neural voices, 100% on-device.** A new TTS provider that synthesizes speech locally via Piper (VITS) models running through sherpa-onnx — no network, no API key, nothing sent anywhere. Runs on CPU (macOS + Windows), ~15× faster than real-time.
  - Vietnamese + English voices, downloaded on demand from an in-app catalog (Settings → TTS → Local). Each voice is user-**downloaded** (with progress) and **deletable** (real on-device removal).
  - Choose where models are stored: default app location or a custom folder (prompted before the first download, changeable anytime).
  - Downloads are SHA-256 verified before install; phonemization uses espeak-ng data bundled inside each model (fully offline).

### Notes

- sherpa-onnx is statically linked, so no extra native libraries are bundled; the app binary grows ~23 MB.

## v0.7.3 - 2026-06-17

### Changes

- **Soniox engine upgraded `stt-rt-v4` → `stt-rt-v5`.** Drop-in model swap (config field only) with measurably better Vietnamese output. The legacy `stt-rt-v4` model retires 2026-06-30, so this also keeps the engine working past that date.

### Benchmark

Apples-to-apples run (same harness, same 302s JA→VI audio, both models streamed simultaneously at real-time pace):

| Metric | stt-rt-v4 | stt-rt-v5 |
|---|---:|---:|
| Connect | 2445 ms | 2450 ms |
| First final | 16597 ms | 16084 ms (~0.5s faster) |
| Final segments | 109 | 109 |
| Errors | 0 | 0 |
| Cost (302s @ $0.12/hr) | $0.0102 | $0.0102 |

Latency, cost, and segmentation are effectively identical — v5's win is **translation quality**: correct proper nouns (e.g. "Akabira" vs v4's "Akahira"), more precise terminology ("vũ trụ", "vệ tinh nhân tạo"), and smoother clause joining with fewer choppy fragments.

### Technical

- `src/js/soniox.js`: config `model` field `stt-rt-v4` → `stt-rt-v5`.
- `src/js/app.js`: API-key connectivity ping (`_pingSoniox`) model string updated to match.

---

## v0.7.2 - 2026-05-26

### Changes

- **Qwen engine migrated from Omni Plus to LiveTranslate Flash** (`qwen3-livetranslate-flash-realtime`). Server-side VAD replaces the prior RMS-based client VAD; text-only modality; 60+ supported languages via an explicit picker (mirrors mobile v0.4.3). Free preview tier on DashScope international (Singapore region only).
- **Settings reorganized per engine** (mobile parity): only the active engine's API key section is shown. Soniox-only features (Custom Context, Strict language detection, Endpoint delay) hide when engine ≠ Soniox. TTS tab hides when engine is cloud-realtime (OpenAI/Qwen). Engine hints collapsed into a single dynamic line.
- **Qwen single-panel transcript**: Live Flash returns translation only (no source ASR channel), so the dual-panel view is force-collapsed to single when Qwen is active — no more empty source pane with grey provisional noise.
- **Source picker hides "Auto-detect" on Qwen**: Live Flash stalls when source language is "auto" on real mic input. Source language now defaults to English and snaps to a real entry when switching to Qwen.
- **Two-way mode disabled on Qwen** (already disabled on OpenAI). Cloud realtime engines are one-way only.

### Documentation

- Installation guides (macOS + Windows, EN + VI) updated with 3 new engine-specific Settings screenshots (`setting_soniox.png`, `setting_openai.png`, `setting_qwen.png`). EN macOS guide gained the previously VI-only Qwen setup section.

### Technical

- `src-tauri/src/commands/qwen_realtime.rs` rewritten 486 → 264 LOC. URL switched to `qwen3-livetranslate-flash-realtime`. RMS-VAD state, `commit_turn`, `rms_int16` all removed. New session payload requests `modalities=["text"]`, sets `input_audio_transcription.language` + `translation.language`, and disables turn-detection (server handles it). `response.text.text` snapshots emit as provisional; `response.text.done` emits final with dedupe on `response_id`.
- `src/js/qwen-realtime-client.js` rewritten 148 → 90 LOC. Provisional buffer is full snapshot assignment (Live Flash sends `text + stash` every tick, not deltas). `connect({ apiKey, sourceLanguage, targetLanguage })` — output queue and source provisional callback dropped.
- `src/js/qwen-langs.js` (new): 60-entry language list shared shape with mobile's `QWEN_LANGS`. No "auto" option.
- `_updateModeUI` in `src/js/app.js`: per-engine visibility for key sections, Soniox-only blocks, and the TTS tab (with active-tab fallback to Translation).
- `TranscriptUI.provider` converted to getter/setter so changing provider live-strips the `.dual-view` CSS class. `_render()` forces `_renderSingle` when provider='qwen'. `_renderSingle` treats Qwen provisional as a target stream (`seg-translated` class) instead of dim italic.
- Removed `qwen_audio_output` from settings (struct, defaults, JS DEFAULT_SETTINGS). `#[serde(default)]` at struct level handles existing settings.json without migration.

### Caveats

- DashScope keys must be created in **Singapore region**; other regions hit a different endpoint and fail with `WebSocket error` on Start.
- Existing Qwen-Omni users will need to switch source-language picker off "Auto" and may need to re-confirm target language (the auto-snap defaults to Vietnamese if their previous code isn't in the 60-language list).

---

## v0.7.1 - 2026-05-25

### Changes

- **OpenAI Realtime now supports System Audio and Both** alongside Microphone. Server-side turn detection handles non-mic sources fine in practice; the prior mic-only lock has been removed.
- **Voice output (TTS) disabled by default on OpenAI and Qwen Realtime engines** to prevent the speaker → microphone feedback loop on shared devices (especially noticeable when capturing System Audio). Toolbar audio toggle removed for cloud-realtime engines — they now run text-only, matching the mobile app behaviour. Soniox/Local engines retain custom TTS as before.

### Technical

- `openai_audio_output` and `qwen_audio_output` defaults flipped from `true` → `false` in `src-tauri/src/settings.rs`. Both clients always request text-only modality at connect time.
- `_updateModeUI` no longer hides/disables source buttons for OpenAI mode.
- Helper `_toggleOpenAiAudio` and the `#btn-openai-audio` toolbar element removed.

---

## v0.7.0 - 2026-05-24

### New Features

- **Qwen-Omni Realtime translation provider**: added Alibaba DashScope `qwen3.5-omni-plus-realtime` as a fourth engine. Free preview tier, streams translated text + voice, supports the full Soniox language list (not capped at 13 like OpenAI).
- **Engine picker**: third card on the onboarding screen + 🌏 Qwen pill in the toolbar for quick switching.
- **System audio + Both source modes for Qwen**: unlike OpenAI Realtime (mic-only), Qwen runs with system audio capture because turn-taking is client-side RMS-VAD rather than server-side speaker detection.

### Bug Fixes

- **Duplicate tail line on final segment**: `provisionalText` was not cleared after `addTranslation`, leaving a stale copy of the just-finalized text rendered as a pending "..." row beneath it. Affected OpenAI Realtime too; both engines now clear provisional on every `onSegment`.

### Technical

- New Rust module `src-tauri/src/commands/qwen_realtime.rs` (~400 lines): WebSocket bridge to DashScope international endpoint, client-side RMS-VAD turn control (threshold 500 int16, 400ms silence, 2-7s window), single-flight `response_in_flight` guard to avoid `response.create` races, dedup on `last_done_response_id` for `response.text.done` vs `response.audio_transcript.done` collisions.
- New JS module `src/js/qwen-realtime-client.js` mirrors `openai-realtime-client.js` callback shape so app.js wiring stays symmetric.
- Hardened session instructions enforce pronoun consistency and full-translate guarantee (Qwen sometimes returned partial translations without the instruction prefix).
- Settings: added `qwen_api_key`, `qwen_audio_output` (default true).
- Source/target source-final queue (`_pendingSourceFinals`) pairs ASR finals with translation finals when their cadences diverge.

### Caveats

- DashScope international keys must be created at https://bailian.console.alibabacloud.com (Singapore region). China-Mainland keys hit a different endpoint.
- Audio modality requires audio_output=true; muting at the toolbar sends `modalities=["text"]` so DashScope skips audio generation entirely (saves billable seconds).

---

## v0.6.0 - 2026-05-13

### New Features

- **OpenAI Realtime translation provider**: added `gpt-realtime-translate` (May 2026 GA) as a third translation engine alongside Soniox and Local MLX. The model streams translated text **and** translated speech audio over a single WebSocket — no separate TTS step required, and lower end-to-end latency than text-only providers.
- **13 output languages supported**: en, es, pt, fr, de, it, ru, hi, id, vi, ja, ko, zh.
- **Signed + notarized macOS DMG**: builds are now signed with Developer ID and notarized through Apple's notary service — installs without the `xattr` workaround on first launch.

### Bug Fixes

- **Dual-panel routing**: in dual view, the OpenAI source transcript now reliably lands in the left (source) column and the translation in the right column. Previous heuristic-based routing dropped the translation into the source column when whisper transcription lagged behind translation output.
- **Source/target final pairing**: whisper transcription and translation streams finalize at different cadences. A queue now pairs each source final with its matching translation final so the saved transcript stays aligned.

### Caveats

- **Cost**: ~$0.07/min (~$4/hr) — about 34× Soniox at provider list rates (measured on a 5-min Japanese→Vietnamese test against the GA endpoint). Charged to your own OpenAI account; a cost warning is shown in Settings.
- **Two-way mode** and the **custom TTS provider toggle** are unavailable while OpenAI Realtime is selected (audio comes natively from the model).
- **Thai** is not in the supported output set; Thai users should stay on Soniox or Local MLX.
- **Source transcript may pause** during long speaker pauses (e.g. applause breaks) — translation keeps working but the source column can stall. Under investigation.

### Technical

- Added a `rubato`-based 16k → 24k polyphase upsampler in the Rust audio pipeline so the existing 16kHz capture path can feed the model's 24kHz s16le input requirement.
- New Tauri commands: `openai_realtime_start`, `openai_realtime_send_audio`, `openai_realtime_stop` — the WebSocket lives in Rust because browsers can't set the `Authorization` header on WebSocket handshakes.
- New JS modules `openai-realtime-client.js` (mirrors the Soniox client callback shape) and `openai-audio-output-queue.js` (Web Audio API streaming player for the 24kHz output stream).
- Explicit `provider` flag on transcript UI replaces the previous heuristic detection, fixing the dual-panel routing regression.
- Added `scripts/build-notarized.sh` for local notarized builds (reads `APPLE_*` env vars from a gitignored `.env`).

---

## v0.5.3 - 2026-04-10

### Bug Fixes

- **Windows**: Fix app crashing a few seconds after pressing Play. The Application Loopback (ALAC) path introduced in v0.5.2 had an incorrect stream setup that caused an access violation during capture. Reverted to the v0.5.1 legacy WASAPI loopback path, which is known to be stable.

### Known Limitation (reintroduced)

- Windows system audio capture will include the app's own TTS output. In one-way mode, use headphones to avoid feedback. Two-way mode already disables TTS, so no change there. Self-exclusion will be revisited once it can be properly tested on a real Windows machine.

---

## v0.5.2 - 2026-04-09

### New Features

#### Session History Viewer
- New **Sessions** view to browse all saved translation sessions
- Click any session to view full transcript, copy to clipboard
- Access via the clock icon in the overlay toolbar

#### Improved Auto-save
- Sessions now **auto-save on stop** — no manual action needed
- Full session log is preserved (never trimmed like the display buffer)
- Transcripts include metadata: date, time, source/target languages, mode

### Bug Fixes

- **Google TTS**: Clearer error message when API is blocked — tells users to enable "Cloud Text-to-Speech API" in Google Cloud Console
- **Windows**: Fixed WASAPI compile errors for new audio capture implementation

### Technical

- Refactored Windows WASAPI audio capture (ALAC + legacy loopback support)
- Added `list_transcripts` and `read_transcript` Rust commands

---

## v0.5.1 - 2026-03-26

### New Features

- **Two-way translation**: translate conversations between two languages simultaneously — ideal for bilingual meetings (Zoom, Google Meet, MS Teams)
- **Audio source "Both"** (System + Mic): capture both your voice and remote participants for two-way mode
- **Endpoint delay slider**: tune STT latency for faster or more accurate transcription
- **Soniox enhancements**: keepalive, rich context, language ID, confidence scores
- **Strict language restriction** for more reliable target language output

### Notes

- TTS narration is automatically disabled in two-way mode to prevent audio feedback loops

---

## v0.5.0 - 2026-03-21

### New Features

- **All Soniox languages** supported (70+ source languages)
- **Auto-update**: built-in updater, check & install from Settings → About
- **TTS narration**: 3 providers — Edge TTS (free), Google Chirp 3 HD, ElevenLabs
- **About tab**: version info, update controls, links
- **Update UX redesign**: clearer progress, error handling

### Bug Fixes

- Multiple stability fixes across auto-updater, relaunch, and TTS pipeline

---

## v0.4.5 - 2026-03-18

### New Features

- **Google TTS Chirp 3 HD**: near-human quality neural voices
- **Dual Panel view**: source and translation side-by-side, independent scroll
