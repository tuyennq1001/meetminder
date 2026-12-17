/**
 * App — main application controller
 * Wires together: settings, UI, Soniox client, and audio capture
 */

import {
    DEFAULT_TEMPLATE_MINUTES_JA,
    DEFAULT_TEMPLATE_MINUTES_VI,
    DEFAULT_TEMPLATE_MINUTES_EN,
    PRESET_TEMPLATE_TECH_JA,
    PRESET_TEMPLATE_TECH_VI,
    PRESET_TEMPLATE_TECH_EN,
    PRESET_TEMPLATE_1ON1_JA,
    PRESET_TEMPLATE_1ON1_VI,
    PRESET_TEMPLATE_1ON1_EN,
    PRESET_TEMPLATE_PERSONAL_JA,
    PRESET_TEMPLATE_PERSONAL_VI,
    PRESET_TEMPLATE_PERSONAL_EN,
} from './minutes-templates.js';

import { settingsManager } from './settings.js';
import { getMissingEngineApiKey, resolveRetranscriptionApiKey } from './required-api-key.js';
import { TranscriptUI } from './ui.js';
import { sonioxClient } from './soniox.js';
import { updater } from './updater.js';
import { sessionStore, SessionStore } from './session-store.js';
import { QWEN_LANGS } from './qwen-langs.js';
import { NotesEditor } from './notes-editor.js';
import { clearRenderedSearch, searchRenderedText } from './viewer-search.js';
import { applyLocale, normalizeLocale, t, tForLocale, formatDateTime } from './i18n.js';
import { bindStorageOptimization } from './storage-optimization.js';
import {
    exportSessionAudioAction,
    exportSessionZipAction,
    getAudioExportText,
    syncDetailAudioExportButton,
    syncDetailZipExportButton,
} from './audio-export.js';
import { TRANSCRIPT_STATUS_FILTER_OPTIONS, getTranscriptStatus, persistTranscriptStatus, recoverInterruptedTranscriptStatuses, renderTranscriptStatusCell, transcriptStatusMatches } from './transcript-status.js';
import {
    getStorageLocationChoice,
    getStorageLocationSuccess,
    localizeStorageMigrationError,
} from './storage-errors.js';
import {
    initShell, setActivity, getActivity, setLiveBadge, bindMenu, initWindowModes,
} from './ui-shell.js';
import { NotificationCenter } from './notification-center.js';

const { invoke, Channel, convertFileSrc } = window.__TAURI__.core;
const { getCurrentWindow } = window.__TAURI__.window;

const GEMINI_WATCHDOG_INTERVAL_MS = 5000;
const GEMINI_NO_OUTPUT_TIMEOUT_MS = 30_000;
const GEMINI_AUDIO_ACTIVITY_WINDOW_MS = 45_000;

const LANGUAGE_DISPLAY = {
    auto: ['🌐', 'Auto'], en: ['🇬🇧', 'English'], ja: ['🇯🇵', '日本語'],
    ko: ['🇰🇷', '한국어'], zh: ['🇨🇳', '中文'], vi: ['🇻🇳', 'Tiếng Việt'],
    fr: ['🇫🇷', 'Français'], de: ['🇩🇪', 'Deutsch'], es: ['🇪🇸', 'Español'],
    th: ['🇹🇭', 'ไทย'], id: ['🇮🇩', 'Bahasa Indonesia'], pt: ['🇵🇹', 'Português'],
    ru: ['🇷🇺', 'Русский'], ar: ['🇸🇦', 'العربية'], hi: ['🇮🇳', 'हिन्दी'],
    it: ['🇮🇹', 'Italiano'], nl: ['🇳🇱', 'Nederlands'], pl: ['🇵🇱', 'Polski'],
    tr: ['🇹🇷', 'Türkçe'], sv: ['🇸🇪', 'Svenska'], da: ['🇩🇰', 'Dansk'],
    no: ['🇳🇴', 'Norsk'], fi: ['🇫🇮', 'Suomi'], el: ['🇬🇷', 'Ελληνικά'],
    cs: ['🇨🇿', 'Čeština'], ro: ['🇷🇴', 'Română'], hu: ['🇭🇺', 'Magyar'],
    uk: ['🇺🇦', 'Українська'], he: ['🇮🇱', 'עברית'], ms: ['🇲🇾', 'Bahasa Melayu'],
    tl: ['🇵🇭', 'Filipino'], bn: ['🇧🇩', 'বাংলা'], ta: ['🇱🇰', 'தமிழ்'],
};

const PENCIL_YELLOW_ICON = `<svg class="icon-pencil-yellow" viewBox="0 0 20 20" width="13" height="13" style="display:inline-block;vertical-align:-2px;margin-right:3px;" aria-hidden="true"><path d="M13.586 3.586a2 2 0 112.828 2.828l-.793.793-2.828-2.828.793-.793zM11.379 5.793L3 14.172V17h2.828l8.38-8.379-2.83-2.828z"/></svg>`;
const TRASH_CAN_ICON = `<svg class="trash-can-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="m19 6-1 14H6L5 6"/><path d="M10 11v6M14 11v6"/></svg>`;


class App {
    constructor() {
        this.isRunning = false;
        this.isStarting = false; // Guard against re-entry
        this.currentSource = 'system'; // 'system' | 'microphone' | 'both'
        this.currentViewMode = 'dual'; // 'dual' | 'original' | 'translation'
        this._viewModeBeforeNoTranslation = null;
        this._forcedOriginalForNoTranslation = false;
        this.translationMode = 'gemini'; // 'gemini' | 'soniox' | 'openai' | 'qwen' | 'local'
        this.appWindow = getCurrentWindow();
        this.sessionStartTime = null;
        this.recordingStartTime = null;
        this.currentSessionId = null;
        this.sessionTimer = null;
        this.totalDurationSec = 0;
        this.lastFinalText = '';
        this.lastInterimText = '';
        this._lastFinalizedId = 0;
        this._lastFinalizedOriginal = '';
        this._lastFinalizedTranslation = '';
        this.isPaused = false;
        this._pausedAt = null;
        this._totalPausedMs = 0;
        this._lastLiveNoteContent = '';
        this._minutesAutosaveTimer = null;
        this._pendingMinutesAutosave = null;
        this._minutesAutosaveQueue = Promise.resolve();
        this._suppressMinutesAutosave = false;
        this._sessionMinutesEditing = false;
        this._sessionMinutesEditBaseline = '';
        this._sessionMinutesEditLang = 'en';
        this._notesAutosaveTimer = null;
        this._pendingNotesAutosave = null;
        this._notesAutosaveQueue = Promise.resolve();
        this._suppressNotesAutosave = false;
        this._templateAutosaveQueue = Promise.resolve();
        this._suppressTemplateAutosave = false;
        this._sessionNotesEditing = false;
        this._sessionNotesEditBaseline = '';
        this._templateEditing = false;
        this._templateEditBaseline = null;
        this._templateSaving = false;
        this._sessionTextEditSaving = { minutes: false, notes: false };
        this._hasUnsavedMeetingData = false;
        this._inactivityTimer = null;
        this._captureHealthTimer = null;
        this._isStopConfirmationOpen = false;
        this._isStoppingSession = false;
        this._activeCaptureTeardown = null;
        this._backgroundSessionSave = null;
        this._backgroundSessionSaveDismissTimer = null;
        this._pendingUpdateVersion = null;
        this._updateReadyVersion = null;
        this._updateInstalled = false;
        this._isDownloadingUpdate = false;
        this._pendingUpdateReadyBanner = null;
        this._updateEscapeBound = false;
        this._projectRegistry = null;
        this._projectRegistryVersion = 0;
        this._knownTagsScopeIndexCache = null;
        this._liveMinutesTemplateSwitchToken = 0;
        this._liveMinutesTemplateManualId = null;
        this._activeLogsScopeFilter = 'work'; // 'work' | 'personal' | 'all'
        this._activeCustomerFilter = [];
        this._activeProjectFilter = [];
        this._activeCategoryFilter = [];
        this._activeTagFilter = [];
        this._activeTranscriptStatusFilter = '';
        this._projScopeFilter = '';
        this._activeMinutesGeneration = null;
        this._lastCompletedMinutes = null;
        this._minutesDismissTimeout = null;
        this._retranscriptQueue = [];
        this._retranscriptFailureOpen = false;
        this._retranscriptCancellationPending = false;
        this._suppressNextShowSessions = false;
        this._sessionNameQuery = '';
        // Independent full-text search state. It intentionally does not reuse
        // the Logs table filters, sort, selection, or pagination state.
        this._sessionSearchOpen = false;
        this._sessionSearchQuery = '';
        this._sessionSearchResults = [];
        this._sessionSearchScope = 'all';
        this._sessionSearchContent = 'all';
        this._sessionSearchPage = 1;
        this._sessionSearchPageSize = 10;
        this._sessionSearchRequestId = 0;
        this._sessionSearchDebounce = null;
        this._sessionSearchLoading = false;
        this._sessionSearchError = '';
        this._sessionSearchOpener = null;
        this._sessionSearchScrollTop = 0;
        this._sessionReturnToSearch = false;
        this._selectedTranscriptVersion = 'current';
        this._sessionSearchTargets = new Map();
        this._sessionAudioElement = null;
        this._sessionAudioId = null;
        this._sessionAudioTitle = null;
        this._sessionPlayerProgressFrame = null;
        // Logs table sort: default newest first, restore the user's last choice.
        this._sessionSort = { field: 'created_at', dir: 'desc' };
        try {
            const savedSort = JSON.parse(localStorage.getItem('meet_minder_logs_sort') || 'null');
            const validFields = ['created_at', 'title', 'customer_name', 'project_name', 'category', 'tags', 'duration_sec', 'transcript_status'];
            if (savedSort && validFields.includes(savedSort.field) && ['asc', 'desc'].includes(savedSort.dir)) {
                this._sessionSort = { field: savedSort.field, dir: savedSort.dir };
            }
        } catch (_) {
            // keep default sort
        }
        this._sessionPage = 1;
        try {
            const savedPageSize = Number(localStorage.getItem('meet_minder_logs_page_size'));
            this._sessionPageSize = [10, 20, 50].includes(savedPageSize) ? savedPageSize : 10;
        } catch (_) {
            this._sessionPageSize = 10;
        }
        this._custSort = { field: 'name', dir: 'asc' };
        this._projSort = { field: 'name', dir: 'asc' };
        this._catSort = { field: 'name', dir: 'asc' };
        this._tagSort = { field: 'name', dir: 'asc' };
        this._custFilters = { name: '', description: '', status: '' };
        this._projFilters = { name: '', scope: '', customer_id: '', description: '', status: '' };
        this._catFilters = { name: '', scope: '', template_id: '' };
        this._tagFilters = { name: '', scope: '' };
        this._projScopeFilter = 'work';
        this._catScopeFilter = 'work';
        this._tagScopeFilter = 'work';
        this._templateEditor = null;
        this._activeTemplateId = 'standard';
        this._activeTemplateLang = 'en';
        this._activeMinutesLang = 'en';
        this._liveMinutesTemplateManuallySelected = false;
        this._minutesTemplates = null;
        this._minutesTemplatesLoaded = false;
        this._selectedSessionIds = new Set();
        this._sessionSelectionAnchorId = null;
        this._sessionSelectionOrder = [];
        this._cachedSessions = [];
        this._filteredSessions = [];
        this._geminiReconnectTimer = null;
        this._geminiReconnectAttempts = 0;
        this._geminiWatchdogTimer = null;
        this._geminiLastOutputAt = 0;
        this._geminiMonitorStartedAt = 0;
        this._geminiLastAudioActivityAt = 0;
        this._geminiWatchdogAlerted = false;
        this._geminiAutoReconnectBlocked = false;
        this._geminiAutoReconnectBlockedKind = '';
        this._activeGeminiLiveTranslationMode = 'direct';
        this._geminiLiveTranslationMode = 'direct';
        this._lastGeminiDiagnosticSignature = '';
        this._lastGeminiDiagnosticAt = 0;
        this._networkAlertKind = '';
        this._networkAlertReason = '';
        this._networkAlertGeneration = 0;
        this._liveEngineRestart = Promise.resolve();
        this._liveEngineGeneration = 0;
        this._quickLanguageUpdate = Promise.resolve();
        this._liveDurationTimer = null;
        this._geminiDiscoveredModels = null;
        this._geminiModelsCacheTime = 0;
        this._geminiBlacklistedModels = new Set();
        this._networkAlertBannerVisible = false;
        this._hadNetworkIssueInSession = false;
        this._isLocalMlxReady = false;
        this._gitBackupTimer = null;
        this._gitBackupBusy = false;
        this._gitBackupLastCommitAt = 0;
        this._gitBackupLastPushAt = 0;
        this._storageMigrationBusy = false;
    }

    async init() {
        try {
            // UI Shell tabs (must be initialized first so tabs work immediately)
            this._initShellAndMenus();
            this._reorderTranslationCredentialSections();

            // Load settings
            await settingsManager.load();

            // Init transcript UI
            const transcriptContainer = document.getElementById('transcript-content');
            this.transcriptUI = new TranscriptUI(transcriptContainer);
            this.transcriptUI.onToast = (msg, type) => this._showToast(msg, type);
            this.transcriptUI.onActivity = () => this._resetInactivityTimer();

            this.notificationCenter = new NotificationCenter({
                t: (k, vars) => t(k, vars),
                onTriggerAction: (payload) => this._handleNotificationAction(payload),
            });
            this.notificationCenter.mount();

            // Init session store — one session file lives across many Start/Pause
            // cycles; it autosaves while recording and finalizes on Stop or app close.
            const initSettings = settingsManager.get();
            sessionStore.init({
                engine: initSettings.translation_mode || 'gemini',
                sourceLang: initSettings.source_language || 'en',
                targetLang: initSettings.target_language || 'ja',
            });

            // Check platform — hide Local MLX on non-Apple-Silicon
            await this._checkPlatformSupport();
            await this._checkMlxReadiness();

            // Apply saved settings to UI and hydrate Settings form inputs on startup
            this._applySettings(settingsManager.get());
            this._populateSettingsForm();
            this._configureGitBackupScheduler(settingsManager.get());
        } catch (initErr) {
            console.error('[App] Partial error during early init:', initErr);
        }

        // Bind event listeners (always runs)
        try {
            this._bindEvents();
        } catch (err) {
            console.error('[App] _bindEvents error:', err);
        }

        try {
            await this._bindAudioTranscriptProgressEvents();
        } catch (err) {
            console.warn('[App] Could not bind audio transcript progress events:', err);
        }

        try {
            await this.appWindow.listen('open-about', async () => {
                this._showView('settings');
                await this._showSettingsScreen('tab-about');
            });
        } catch (err) {
            console.warn('[App] Could not bind About menu event:', err);
        }

        try {
            await this.appWindow.listen('open-help', async () => {
                this._showView('settings');
                await this._showSettingsScreen('tab-help');
            });
        } catch (err) {
            console.warn('[App] Could not bind Help menu event:', err);
        }

        try {
            await this.appWindow.listen('check-for-updates', async () => {
                this._showView('settings');
                await this._showSettingsScreen('tab-about');
                this._triggerUpdateCheck();
            });
        } catch (err) {
            console.warn('[App] Could not bind Check for Updates menu event:', err);
        }

        try {
            await this._bindStorageMigrationProgressEvents();
        } catch (err) {
            console.warn('[App] Could not bind storage migration progress events:', err);
        }

        // All modal overlays use the same dismissal behavior: Escape and a
        // click on the backdrop act exactly like the modal's Cancel button.
        try {
            this._bindModalDismissal();
        } catch (err) {
            console.error('[App] _bindModalDismissal error:', err);
        }

        // Flush the session on every close route (window ✕, Cmd+Q, Dock quit).
        try {
            await this._bindCloseHooks();
        } catch (err) {
            console.warn('[App] _bindCloseHooks error:', err);
        }

        // Bind keyboard shortcuts
        try {
            this._bindKeyboardShortcuts();
        } catch (err) {
            console.error('[App] _bindKeyboardShortcuts error:', err);
        }

        // Subscribe to settings changes
        settingsManager.onChange((settings) => {
            this._applySettings(settings);
            this._configureGitBackupScheduler(settings);
            if (this._currentSettingsScreen === 'tab-storage') this._renderSettingsStorageTab();
        });

        // Window modes: overlay ↔ expanded (⤢), restores last mode + sizes
        // Maximize window by default on app launch
        try {
            await this.appWindow.maximize();
        } catch (e) {
            console.warn('Failed to maximize window on start:', e);
        }

        // Always-on-top state: default false, or restore user preference
        const savedPinned = localStorage.getItem('is_pinned') === 'true';
        this.isPinned = savedPinned;
        try {
            await this.appWindow.setAlwaysOnTop(this.isPinned);
        } catch (e) {
            console.warn('Failed to set initial alwaysOnTop:', e);
        }
        const btnPin = document.getElementById('btn-pin');
        if (btnPin) btnPin.classList.toggle('active', this.isPinned);

        await this._openMissingEngineApiKeySettings();

        // Check for updates (non-blocking)
        this._initAboutTab();
        this._checkForUpdates();

        console.log('🌐 Meet Minder v0.9.1 initialized');
    }

    async _checkPlatformSupport() {
        try {
            // Apple Silicon detection must be Rosetta-proof: the x64 build on an
            // ARM Mac reports arch "x86_64" but is_arm_hardware asks the real CPU.
            // MLX runs as a native-ARM Python subprocess, so it works even when
            // the app binary itself is x64-under-Rosetta.
            const arch = await invoke('get_platform_info');
            const info = JSON.parse(arch);
            this._platformOs = info.os; // 'macos' | 'windows' | 'linux'
            this.isAppleSilicon = info.is_arm_hardware === true
                || (info.os === 'macos' && info.arch === 'aarch64');
        } catch {
            // Fallback: check via navigator
            this._platformOs = navigator.userAgent.includes('Mac OS X') ? 'macos'
                : navigator.userAgent.includes('Windows') ? 'windows' : 'linux';
            this.isAppleSilicon = navigator.platform === 'MacIntel' &&
                navigator.userAgent.includes('Mac OS X');
        }

        document.body.classList.toggle('platform-macos', this._platformOs === 'macos');

        if (!this.isAppleSilicon) {
            // Keep Local MLX SELECTABLE — don't hard-block. We highlight a warning
            // when the user picks it (see _updateModeUI) and stop them at Start
            // (see start()) so they can't crash into an unsupported runtime.
            // Local TTS is CPU-based and unaffected; only the MLX engine needs
            // macOS Apple Silicon.
            const select = document.getElementById('select-translation-mode');
            const localOption = select?.querySelector('option[value="local"]');
            if (localOption) {
                // Platform-accurate label: Mac Intel needs Apple Silicon;
                // Windows/Linux aren't supported at all.
                const reason = this._platformOs === 'macos'
                    ? t('settings.engine.localChipRequiredMac')
                    : t('settings.engine.localChipRequiredOther');
                localOption.textContent = `${t('settings.engine.local')}${reason}`;
            }

            // Force soniox mode if user had local selected
            const settings = settingsManager.get();
            if (settings.translation_mode === 'local') {
                settings.translation_mode = 'soniox';
                settingsManager.save(settings);
            }
        }
    }

    async _checkMlxReadiness() {
        if (!this.isAppleSilicon) {
            this._isLocalMlxReady = false;
            this._localMlxInfo = null;
            this._updateMlxSettingsUI();
            return false;
        }
        try {
            const infoResult = await invoke('get_local_models_info');
            const info = typeof infoResult === 'string' ? JSON.parse(infoResult) : infoResult;
            this._isLocalMlxReady = !!info?.ready;
            this._localMlxInfo = info;
        } catch (e) {
            console.warn('[App] get_local_models_info error, falling back:', e);
            try {
                const checkResult = await invoke('check_mlx_setup');
                const status = typeof checkResult === 'string' ? JSON.parse(checkResult) : checkResult;
                this._isLocalMlxReady = !!status?.ready;
            } catch {
                this._isLocalMlxReady = false;
            }
            this._localMlxInfo = null;
        }
        this._updateMlxSettingsUI();
        this._updateTranscriptEngineUI(settingsManager.get().translation_mode || 'gemini');
        return this._isLocalMlxReady;
    }

    _updateMlxSettingsUI() {
        const badge = document.getElementById('local-mlx-badge');
        const btnInstall = document.getElementById('btn-install-mlx');
        const btnDelete = document.getElementById('btn-delete-mlx');
        const sizeTag = document.getElementById('local-mlx-size');
        const desc = document.getElementById('local-mlx-desc');
        if (!badge || !btnInstall) {
            this._updateTranscriptEngineUI(settingsManager.get().translation_mode || 'gemini');
            return;
        }

        if (!this.isAppleSilicon) {
            badge.className = 'local-mlx-badge not-ready';
            badge.textContent = t('settings.engine.mlxNotAvail');
            btnInstall.style.display = 'none';
            if (btnDelete) btnDelete.style.display = 'none';
            if (sizeTag) sizeTag.style.display = 'none';
            if (desc) desc.textContent = t('settings.engine.mlxAppleSiliconOnly');
            this._updateTranscriptEngineUI(settingsManager.get().translation_mode || 'gemini');
            return;
        }

        btnInstall.style.display = 'inline-flex';
        const info = this._localMlxInfo;
        const sizeBytes = Number(info?.size_bytes || 0);
        const sizeFormatted = info?.size_formatted || '';

        if (sizeBytes > 0 && sizeTag) {
            sizeTag.textContent = `💾 ${sizeFormatted}`;
            sizeTag.style.display = 'inline-flex';
        } else if (sizeTag) {
            sizeTag.style.display = 'none';
        }

        if (btnDelete) {
            if (sizeBytes > 0) {
                btnDelete.style.display = 'inline-flex';
                btnDelete.textContent = t('settings.engine.mlxDeleteBtn', { size: sizeFormatted });
            } else {
                btnDelete.style.display = 'none';
            }
        }

        if (this._isLocalMlxReady) {
            badge.className = 'local-mlx-badge is-ready';
            badge.textContent = t('settings.engine.mlxReady');
            btnInstall.textContent = t('settings.engine.mlxReinstall');
            if (desc) desc.textContent = t('settings.engine.mlxReadyDesc');
        } else {
            badge.className = 'local-mlx-badge not-ready';
            badge.textContent = t('settings.engine.mlxNotInstalled');
            btnInstall.textContent = t('settings.engine.mlxInstallBtn');
            if (desc) desc.textContent = t('settings.engine.mlxNotInstalledDesc');
        }
        this._updateTranscriptEngineUI(settingsManager.get().translation_mode || 'gemini');
    }

    async _handleInstallMlxClick() {
        try {
            await this._runMlxSetup();
            await this._checkMlxReadiness();
            this._showToast(t('settings.engine.mlxInstallSuccess'), 'success');
        } catch (err) {
            console.error('[App] MLX setup failed:', err);
            this._showToast(t('settings.engine.mlxInstallFailed', { error: err?.message || err }), 'error');
            await this._checkMlxReadiness();
        }
    }

    async _handleDeleteMlxClick() {
        const sizeFormatted = this._localMlxInfo?.size_formatted || 'khoảng 5.7 GB';
        const confirmed = window.confirm(t('settings.engine.mlxDeleteConfirm', { size: sizeFormatted }));
        if (!confirmed) return;

        const badge = document.getElementById('local-mlx-badge');
        const btnInstall = document.getElementById('btn-install-mlx');
        const btnDelete = document.getElementById('btn-delete-mlx');

        if (badge) {
            badge.className = 'local-mlx-badge is-checking';
            badge.textContent = t('settings.engine.mlxDeleting');
        }
        if (btnInstall) btnInstall.disabled = true;
        if (btnDelete) btnDelete.disabled = true;

        try {
            // If user currently has 'local' mode selected, fallback to 'gemini'
            if (this.translationMode === 'local') {
                console.log('[App] Switching from local mode to gemini before model deletion...');
                this.translationMode = 'gemini';
                settingsManager.save({ translation_mode: 'gemini' });
                const select = document.getElementById('select-translation-mode');
                if (select) select.value = 'gemini';
                this._updateModeUI('gemini');
                this._showToast(t('settings.engine.switchedToGemini'), 'info');
            }

            const res = await invoke('delete_local_models');
            const data = typeof res === 'string' ? JSON.parse(res) : res;
            const freed = data?.freed_formatted || sizeFormatted;

            this._showToast(t('settings.engine.mlxDeleteSuccess', { size: freed }), 'success');
        } catch (err) {
            console.error('[App] Failed to delete local models:', err);
            this._showToast(t('settings.engine.mlxDeleteError', { error: err?.message || err }), 'error');
        } finally {
            if (btnInstall) btnInstall.disabled = false;
            if (btnDelete) btnDelete.disabled = false;
            await this._checkMlxReadiness();
        }
    }

    _classifyGeminiIssue(code = '', reason = '') {
        const text = `${code} ${reason}`.toLowerCase();
        if (/\b429\b|resource[\s_-]*exhausted|quota|rate[\s_-]*limit|too many requests|daily limit|per[\s_-]*minute limit/.test(text)) {
            return 'quota';
        }
        if (/\b401\b|\b403\b|api[\s_-]*key|permission[\s_-]*denied|unauthenticated|invalid.{0,20}key/.test(text)) {
            return 'auth';
        }
        if (/\b5\d\d\b|internal server|service unavailable|overload|server error/.test(text)) {
            return 'server';
        }
        if (/offline|network|websocket|\bws\b|connect|connection|timeout|dns|stream_ended|remote_close|closed/.test(text)) {
            return 'network';
        }
        return 'unknown';
    }

    _sanitizeGeminiDiagnosticMessage(message) {
        return String(message || '')
            .replace(/([?&](?:key|api[_-]?key)=)[^&\s]+/gi, '$1[redacted]')
            .replace(/(Bearer\s+)[^\s]+/gi, '$1[redacted]')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 300);
    }

    _formatGeminiClock(timestamp) {
        return new Date(timestamp).toLocaleTimeString([], {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hour12: false,
        });
    }

    _logGeminiDiagnostic(kind, code = '', message = '') {
        const sanitizedMessage = this._sanitizeGeminiDiagnosticMessage(message);
        const signature = `${kind}|${String(code || '')}|${sanitizedMessage}`;
        const now = Date.now();
        if (signature === this._lastGeminiDiagnosticSignature
            && now - this._lastGeminiDiagnosticAt < 5000) {
            return;
        }
        this._lastGeminiDiagnosticSignature = signature;
        this._lastGeminiDiagnosticAt = now;

        const lastOutputAt = this._geminiLastOutputAt
            ? new Date(this._geminiLastOutputAt).toISOString()
            : null;
        const diagnostic = {
            kind,
            code: String(code || ''),
            message: sanitizedMessage,
            at: new Date(now).toISOString(),
            lastOutputAt,
        };
        console.warn('[Gemini Realtime] diagnostic:', diagnostic);
        if (sessionStore?.id && typeof sessionStore.addDiagnostic === 'function') {
            sessionStore.addDiagnostic(diagnostic);
        }
    }

    _markGeminiOutput(text = '') {
        if (!String(text || '').trim()) return;
        this._geminiLastOutputAt = Date.now();
        this._geminiWatchdogAlerted = false;
        if (this._networkAlertKind === 'stalled') {
            this._hideNetworkAlertBanner();
        }
    }

    _startGeminiWatchdog() {
        this._stopGeminiWatchdog();
        this._geminiMonitorStartedAt = Date.now();
        this._geminiWatchdogAlerted = false;
        this._geminiWatchdogTimer = setInterval(() => this._checkGeminiWatchdog(), GEMINI_WATCHDOG_INTERVAL_MS);
    }

    _stopGeminiWatchdog() {
        if (this._geminiWatchdogTimer) {
            clearInterval(this._geminiWatchdogTimer);
            this._geminiWatchdogTimer = null;
        }
        this._geminiWatchdogAlerted = false;
    }

    _checkGeminiWatchdog() {
        if (!this.isRunning || this.translationMode !== 'gemini' || !this.geminiClient?.isConnected) return;
        if (!this._geminiLastAudioActivityAt) return;

        const now = Date.now();
        const audioAge = now - this._geminiLastAudioActivityAt;
        const outputGap = now - (this._geminiLastOutputAt || this._geminiMonitorStartedAt || now);
        if (audioAge > GEMINI_AUDIO_ACTIVITY_WINDOW_MS
            || outputGap < GEMINI_NO_OUTPUT_TIMEOUT_MS
            || this._geminiWatchdogAlerted) {
            return;
        }

        this._geminiWatchdogAlerted = true;
        const seconds = Math.floor(outputGap / 1000);
        const detail = t('network.stalledDetail', { seconds });
        this._logGeminiDiagnostic('stalled', 'no_output_watchdog', detail);
        this._showNetworkAlertBanner('gemini', detail, 'stalled');
    }

    async _showNetworkAlertBanner(engine = '', reason = '', issueKind = '') {
        if (!this.isRunning || this.translationMode === 'local') return;
        const banner = document.getElementById('live-network-alert-banner');
        if (!banner) return;

        const requestGeneration = ++this._networkAlertGeneration;

        this._networkAlertBannerVisible = true;
        this._hadNetworkIssueInSession = true;

        const kind = engine === 'gemini'
            ? (issueKind || this._classifyGeminiIssue('', reason))
            : 'network';
        this._networkAlertKind = kind;
        this._networkAlertReason = reason || '';

        await this._checkMlxReadiness();

        // The readiness check is asynchronous. A reconnect, pause, dismiss,
        // or newer error may have changed the banner state while it awaited.
        if (!this.isRunning
            || requestGeneration !== this._networkAlertGeneration
            || !this._networkAlertBannerVisible
            || this._networkAlertKind !== kind
            || this._networkAlertReason !== (reason || '')) {
            return;
        }

        const icon = document.getElementById('network-alert-icon');
        const title = document.getElementById('network-alert-title');
        const desc = document.getElementById('network-alert-desc');
        const meta = document.getElementById('network-alert-meta');
        const btnLocal = document.getElementById('btn-net-fallback-local');
        const btnGemini = document.getElementById('btn-net-fallback-gemini');
        const btnRetry = document.getElementById('btn-net-retry');

        if (icon) icon.textContent = '⚠️';
        const copy = {
            quota: ['network.quotaTitle', 'network.quotaDesc'],
            auth: ['network.authTitle', 'network.authDesc'],
            server: ['network.serverTitle', 'network.serverDesc'],
            stalled: ['network.stalledTitle', 'network.stalledDesc'],
            unknown: ['network.unknownTitle', 'network.unknownDesc'],
            network: ['network.interruptedTitle', 'network.interruptedDesc'],
        }[kind] || ['network.interruptedTitle', 'network.interruptedDesc'];
        if (engine === 'gemini' && this._geminiLiveTranslationMode === 'batch') {
            if (kind === 'quota') copy[1] = 'network.geminiGroupedQuotaDesc';
            if (kind === 'auth') copy[1] = 'network.geminiGroupedAuthDesc';
        }
        if (title) title.textContent = t(copy[0]);
        if (desc) desc.textContent = t(copy[1]);
        if (meta) {
            const metaParts = [];
            if (engine === 'gemini') {
                metaParts.push(this._geminiLastOutputAt
                    ? t('network.lastOutput', { time: this._formatGeminiClock(this._geminiLastOutputAt) })
                    : t('network.lastOutputNone'));
            }
            if (kind === 'quota' || kind === 'auth') {
                metaParts.push(engine === 'gemini' && this._geminiLiveTranslationMode === 'batch'
                    ? t('network.geminiGroupedTranslationPausedMeta')
                    : t('network.autoReconnectStopped'));
            } else if (kind === 'stalled') {
                metaParts.push(reason || t('network.stalledDesc'));
            }
            meta.textContent = metaParts.join(' · ');
        }
        if (btnGemini) btnGemini.style.display = 'none';
        if (btnRetry) btnRetry.style.display = 'inline-flex';

        if (btnLocal) {
            btnLocal.style.display = (this._isLocalMlxReady && this.isAppleSilicon) ? 'inline-flex' : 'none';
        }
        banner.style.display = 'flex';
    }

    _showNetworkRestoredBanner() {
        const banner = document.getElementById('live-network-alert-banner');
        if (!banner) return;
        this._networkAlertGeneration++;
        this._networkAlertBannerVisible = true;
        this._networkAlertKind = 'network';
        this._networkAlertReason = '';

        const icon = document.getElementById('network-alert-icon');
        const title = document.getElementById('network-alert-title');
        const desc = document.getElementById('network-alert-desc');
        const meta = document.getElementById('network-alert-meta');
        const btnLocal = document.getElementById('btn-net-fallback-local');
        const btnGemini = document.getElementById('btn-net-fallback-gemini');
        const btnRetry = document.getElementById('btn-net-retry');

        if (icon) icon.textContent = '🌐';
        if (title) title.textContent = t('network.restoredTitle');
        if (desc) desc.textContent = t('network.restoredDesc');
        if (meta) meta.textContent = '';
        if (btnLocal) btnLocal.style.display = 'none';
        if (btnGemini) btnGemini.style.display = 'inline-flex';
        if (btnRetry) btnRetry.style.display = 'none';

        banner.style.display = 'flex';
        this._showToast(t('network.restoredToast'), 'info');
    }

    _hideNetworkAlertBanner() {
        const banner = document.getElementById('live-network-alert-banner');
        if (banner) banner.style.display = 'none';
        this._networkAlertGeneration++;
        this._networkAlertBannerVisible = false;
        this._networkAlertKind = '';
        this._networkAlertReason = '';
    }

    _refreshNetworkAlertBanner() {
        if (!this._networkAlertBannerVisible) return;
        this._showNetworkAlertBanner(this.translationMode, this._networkAlertReason, this._networkAlertKind);
    }

    async _hotSwapToEngine(newMode) {
        if (!this.isRunning) return;
        this._hideNetworkAlertBanner();
        const modeLabel = newMode === 'local' ? t('engine.localMlx') : (newMode === 'gemini' ? t('engine.geminiLive') : newMode);
        this._showToast(t('engine.switchingTo', { mode: modeLabel }), 'info');

        // Completely stop previous engine, capture channel, and reconnect timers
        await this._stopTranslationEngine();

        this.translationMode = newMode;
        if (newMode === 'gemini') {
            this._activeGeminiLiveTranslationMode = settingsManager.get().gemini_live_translation_mode === 'batch'
                ? 'batch'
                : 'direct';
        }
        await settingsManager.save({ translation_mode: newMode });

        const selectMode = document.getElementById('select-translation-mode');
        if (selectMode) selectMode.value = newMode;
        this._updateModeUI(newMode);

        sessionStore.beginChunk({
            engine: newMode,
            sourceLang: this.sessionSourceLang,
            targetLang: this.sessionTargetLang,
        });

        try {
            await this._startTranslationEngine(settingsManager.get());
            this._showToast(t('engine.switchedTo', { mode: modeLabel }), 'success');
        } catch (err) {
            console.error(`[App] Hot-swap to ${newMode} failed:`, err);
            this._showToast(t('engine.switchFailed', { error: err }), 'error');
            this._showNetworkAlertBanner(newMode, String(err));
        }
    }

    // ─── Event Binding ──────────────────────────────────────

    _initInstantTooltips() {
        if (this._instantTooltipController) return;

        const buttons = Array.from(document.querySelectorAll('.instant-tooltip'));
        if (!buttons.length) return;

        const tooltip = document.createElement('div');
        tooltip.id = 'app-instant-tooltip';
        tooltip.className = 'app-instant-tooltip';
        tooltip.setAttribute('role', 'tooltip');
        tooltip.hidden = true;
        document.body.appendChild(tooltip);

        let activeButton = null;
        const hide = () => {
            if (activeButton) {
                activeButton.removeAttribute('aria-describedby');
            }
            activeButton = null;
            tooltip.hidden = true;
            tooltip.removeAttribute('data-visible');
        };

        const show = (button) => {
            const message = button.dataset.tooltip || button.getAttribute('title') || '';
            if (!message || button.disabled) {
                hide();
                return;
            }

            if (activeButton && activeButton !== button) {
                activeButton.removeAttribute('aria-describedby');
            }
            activeButton = button;
            button.setAttribute('aria-describedby', tooltip.id);
            tooltip.textContent = message;
            tooltip.hidden = false;
            tooltip.dataset.visible = 'true';

            const buttonRect = button.getBoundingClientRect();
            const tooltipRect = tooltip.getBoundingClientRect();
            const viewportPadding = 8;
            const gap = 8;
            const left = Math.min(
                Math.max(
                    buttonRect.left + (buttonRect.width - tooltipRect.width) / 2,
                    viewportPadding,
                ),
                Math.max(viewportPadding, window.innerWidth - tooltipRect.width - viewportPadding),
            );
            const aboveTop = buttonRect.top - tooltipRect.height - gap;
            const top = aboveTop >= viewportPadding
                ? aboveTop
                : Math.min(
                    buttonRect.bottom + gap,
                    Math.max(viewportPadding, window.innerHeight - tooltipRect.height - viewportPadding),
                );

            tooltip.style.left = `${Math.round(left)}px`;
            tooltip.style.top = `${Math.round(top)}px`;
        };

        buttons.forEach((button) => {
            button.addEventListener('mouseenter', () => show(button));
            button.addEventListener('mouseleave', hide);
            button.addEventListener('focus', () => show(button));
            button.addEventListener('blur', hide);
        });

        const hideOnViewportChange = () => hide();
        window.addEventListener('resize', hideOnViewportChange);
        window.addEventListener('scroll', hideOnViewportChange, true);

        this._instantTooltipController = {
            hide,
            dispose: () => {
                hide();
                window.removeEventListener('resize', hideOnViewportChange);
                window.removeEventListener('scroll', hideOnViewportChange, true);
                tooltip.remove();
            },
            getActiveButton: () => activeButton,
        };
    }

    _bindEvents() {
        this._initInstantTooltips();

        // Smart Network Interruption Banner buttons
        document.getElementById('btn-net-fallback-local')?.addEventListener('click', () => {
            this._hotSwapToEngine('local');
        });
        document.getElementById('btn-net-fallback-gemini')?.addEventListener('click', () => {
            this._hideNetworkAlertBanner();
            this._hotSwapToEngine('gemini');
        });
        document.getElementById('btn-net-retry')?.addEventListener('click', () => {
            this._geminiAutoReconnectBlocked = false;
            this._geminiAutoReconnectBlockedKind = '';
            this._geminiReconnectAttempts = 0;
            this._geminiWatchdogAlerted = false;
            this._hideNetworkAlertBanner();
            this._showToast(t('network.reconnecting'), 'info');
            this._restartLiveEngineForSettings();
        });
        document.getElementById('btn-net-dismiss')?.addEventListener('click', () => {
            this._hideNetworkAlertBanner();
        });

        // Local MLX install & delete buttons in Settings
        document.getElementById('btn-install-mlx')?.addEventListener('click', () => {
            this._handleInstallMlxClick();
        });
        document.getElementById('btn-delete-mlx')?.addEventListener('click', () => {
            this._handleDeleteMlxClick();
        });

        // Offline / Online window events
        window.addEventListener('offline', () => {
            if (this.isRunning && this.translationMode !== 'local') {
                const reason = t('network.lostConnection');
                if (this.translationMode === 'gemini') {
                    this._logGeminiDiagnostic('network', 'browser_offline', reason);
                }
                this._showNetworkAlertBanner(this.translationMode, reason, 'network');
            }
        });
        window.addEventListener('online', () => {
            if (this.isRunning) {
                if (this.translationMode === 'local') {
                    this._showNetworkRestoredBanner();
                } else if (this._networkAlertBannerVisible && !['quota', 'auth', 'stalled'].includes(this._networkAlertKind)) {
                    if (this.translationMode === 'gemini' && this._geminiAutoReconnectBlocked) return;
                    this._showToast(t('network.onlineReconnecting'), 'info');
                    if (this.translationMode === 'gemini') {
                        this._scheduleGeminiReconnect(2500);
                    } else {
                        this._restartLiveEngineForSettings();
                    }
                }
            }
        });

        // Settings button
        document.getElementById('btn-settings')?.addEventListener('click', async () => {
            if (this._currentViewedSession && !await this._resolveActiveSessionTextEdit()) return;
            this._showView('settings');
        });

        // App language is a shell setting: apply it immediately, then persist
        // only this field so a full settings form save cannot overwrite it.
        document.getElementById('select-app-language')?.addEventListener('change', async (event) => {
            const select = event.target;
            const previousLocale = normalizeLocale(settingsManager.get().app_language);
            const nextLocale = normalizeLocale(select.value);
            if (this._currentSettingsScreen === 'tab-templates' && !await this._resolveTemplateEdit()) {
                select.value = previousLocale;
                return;
            }
            if (this._currentViewedSession && !await this._resolveActiveSessionTextEdit()) {
                select.value = previousLocale;
                return;
            }
            applyLocale(nextLocale);
            this.notificationCenter?.render();
            this._refreshLiveMemoTemplateLanguage(nextLocale);
            this._updateStartButton();
            this._refreshNetworkAlertBanner();
            if (this._currentSettingsScreen) {
                this._showSettingsScreen(this._currentSettingsScreen);
            }
            this._refreshMeetingLogsLocale();
            this._populateNoteMetadataSelectors?.();
            try {
                await settingsManager.save({ app_language: nextLocale });
                this._refreshLiveMemoTemplateLanguage(nextLocale);
                this._showToast(t('settings.saved'), 'success');
            } catch (err) {
                select.value = previousLocale;
                applyLocale(previousLocale);
                this._refreshLiveMemoTemplateLanguage(previousLocale);
                this._updateStartButton();
                this._refreshNetworkAlertBanner();
                if (this._currentSettingsScreen) {
                    this._showSettingsScreen(this._currentSettingsScreen);
                }
                this._refreshMeetingLogsLocale();
                this._populateNoteMetadataSelectors?.();
                this._showToast(t('settings.saveFailed', { error: err }), 'error');
            }
        });

        // Back from settings
        document.getElementById('btn-back')?.addEventListener('click', async () => {
            if (this._currentSettingsScreen === 'tab-templates' && !await this._resolveTemplateEdit()) return;
            this._showView('overlay');
        });

        // Save Meeting Log buttons
        document.getElementById('btn-save-meeting')?.addEventListener('click', () => {
            this._promptSaveMeeting();
        });
        document.getElementById('btn-menu-save-meeting')?.addEventListener('click', () => {
            this._promptSaveMeeting();
        });

        // Back from session viewer to session list
        document.getElementById('btn-session-back-to-list')?.addEventListener('click', async () => {
            await this._returnToSessionList();
        });

        // Independent full-text search — separate from the Logs table filters.
        document.getElementById('btn-open-session-search')?.addEventListener('click', (event) => {
            this._openSessionSearch(event.currentTarget);
        });
        document.getElementById('btn-session-search-close')?.addEventListener('click', () => {
            this._closeSessionSearch();
        });
        document.getElementById('btn-session-search-clear')?.addEventListener('click', () => {
            const input = document.getElementById('input-session-content-search');
            if (input) {
                input.value = '';
                input.focus();
            }
            this._sessionSearchQuery = '';
            this._sessionSearchPage = 1;
            this._sessionSearchRequestId += 1;
            this._sessionSearchResults = [];
            this._renderSessionSearchResults();
        });
        document.getElementById('input-session-content-search')?.addEventListener('input', (event) => {
            clearTimeout(this._sessionSearchDebounce);
            this._sessionSearchQuery = event.target.value;
            this._sessionSearchPage = 1;
            this._sessionSearchDebounce = setTimeout(() => this._runSessionSearch(), 220);
            this._renderSessionSearchResults();
        });
        document.getElementById('input-session-content-search')?.addEventListener('keydown', (event) => {
            if (event.key === 'Escape') {
                event.preventDefault();
                this._closeSessionSearch();
            }
        });
        document.getElementById('select-session-search-scope')?.addEventListener('change', (event) => {
            this._sessionSearchScope = event.target.value || 'all';
            this._sessionSearchPage = 1;
            this._renderSessionSearchResults();
        });
        document.getElementById('select-session-search-content')?.addEventListener('change', (event) => {
            this._sessionSearchContent = event.target.value || 'all';
            this._sessionSearchPage = 1;
            this._renderSessionSearchResults();
        });
        document.getElementById('session-search-page-size')?.addEventListener('change', (event) => {
            const nextSize = Number(event.target.value);
            if (![10, 20, 50].includes(nextSize)) return;
            this._sessionSearchPageSize = nextSize;
            this._sessionSearchPage = 1;
            this._renderSessionSearchResults();
        });
        document.getElementById('btn-session-search-prev')?.addEventListener('click', () => {
            if (this._sessionSearchPage <= 1) return;
            this._sessionSearchPage -= 1;
            this._renderSessionSearchResults();
        });
        document.getElementById('btn-session-search-next')?.addEventListener('click', () => {
            const totalPages = this._getSessionSearchTotalPages();
            if (this._sessionSearchPage >= totalPages) return;
            this._sessionSearchPage += 1;
            this._renderSessionSearchResults();
        });

        // Log name filter (debounced)
        const searchInput = document.getElementById('input-session-search');
        if (searchInput) {
            let t;
            searchInput.addEventListener('input', (e) => {
                clearTimeout(t);
                this._sessionNameQuery = e.target.value;
                this._sessionPage = 1;
                t = setTimeout(() => this._renderFilteredSessions(), 200);
            });
        }

        // Customer filter dropdown
        document.getElementById('select-session-customer-filter')?.addEventListener('change', (e) => {
            this._activeCustomerFilter = this._selectedValues(e.target);
            this._sessionPage = 1;
            this._renderProjectFilterBar();
            this._renderFilteredSessions();
        });

        // Project filter dropdown
        document.getElementById('select-session-project-filter')?.addEventListener('change', (e) => {
            this._activeProjectFilter = this._selectedValues(e.target);
            this._sessionPage = 1;
            this._renderFilteredSessions();
        });

        // Category filter dropdown
        document.getElementById('select-session-category-filter')?.addEventListener('change', (e) => {
            this._activeCategoryFilter = this._selectedValues(e.target);
            this._sessionPage = 1;
            this._renderFilteredSessions();
        });

        // Tag filter dropdown
        document.getElementById('select-session-tag-filter')?.addEventListener('change', (e) => {
            this._activeTagFilter = this._selectedValues(e.target);
            this._sessionPage = 1;
            this._renderFilteredSessions();
        });

        // Scope tabs in logs list view (Work / Personal / All)
        document.querySelectorAll('.logs-scope-tab').forEach(btn => {
            btn.addEventListener('click', () => {
                const scope = btn.dataset.scope;
                if (scope && scope !== this._activeLogsScopeFilter) {
                    this._activeLogsScopeFilter = scope;
                    this._sessionPage = 1;
                    if (scope === 'personal') {
                        this._activeCustomerFilter = [];
                    }
                    this._renderFilteredSessions();
                }
            });
        });

        // Settings Sidebar 2-Column Navigation
        document.querySelectorAll('.settings-nav-item').forEach(btn => {
            btn.addEventListener('click', () => {
                this._showSettingsScreen(btn.dataset.screen);
            });
        });
        this._initSettingsScopeTabs();
        this._initSettingsTemplatesTab();

        // Add Customer Modal Triggers
        document.getElementById('btn-open-add-customer')?.addEventListener('click', () => {
            this._openAddCustomerModal();
        });
        document.getElementById('btn-close-add-customer')?.addEventListener('click', () => {
            this._closeAddCustomerModal();
        });
        document.getElementById('btn-cancel-add-customer')?.addEventListener('click', () => {
            this._closeAddCustomerModal();
        });
        document.getElementById('btn-save-add-customer')?.addEventListener('click', async () => {
            await this._handleSaveCustomerFromModal();
        });

        // Add Project Modal Triggers
        document.getElementById('btn-open-add-project')?.addEventListener('click', async () => {
            await this._openAddProjectModal();
        });
        document.getElementById('btn-close-add-project')?.addEventListener('click', () => {
            this._closeAddProjectModal();
        });
        document.getElementById('btn-cancel-add-project')?.addEventListener('click', () => {
            this._closeAddProjectModal();
        });
        document.getElementById('btn-save-add-project')?.addEventListener('click', async () => {
            await this._handleSaveProjectFromModal();
        });

        // Add Project Modal Scope radios
        const onModalProjScopeChange = () => {
            const chosen = document.querySelector('input[name="modal-proj-scope"]:checked')?.value || 'work';
            document.querySelectorAll('#modal-proj-scope-group .scope-radio-btn').forEach(btn => {
                const r = btn.querySelector('input[type="radio"]');
                btn.classList.toggle('active', r && r.checked);
            });
            const custWrap = document.getElementById('modal-proj-customer-wrap');
            if (custWrap) {
                custWrap.style.display = chosen === 'personal' ? 'none' : '';
            }
        };

        document.querySelectorAll('input[name="modal-proj-scope"]').forEach(radio => {
            radio.addEventListener('change', onModalProjScopeChange);
        });

        document.querySelectorAll('#modal-proj-scope-group .scope-radio-btn').forEach(btn => {
            btn.addEventListener('click', (e) => {
                const rad = btn.querySelector('input[type="radio"]');
                if (rad && !rad.checked) {
                    rad.checked = true;
                    onModalProjScopeChange();
                }
            });
        });

        // Category Modal Triggers
        document.getElementById('btn-open-add-category')?.addEventListener('click', () => {
            this._openAddCategoryModal();
        });
        document.getElementById('btn-close-edit-category')?.addEventListener('click', () => {
            this._closeEditCategoryModal();
        });
        document.getElementById('btn-cancel-edit-category')?.addEventListener('click', () => {
            this._closeEditCategoryModal();
        });
        document.getElementById('btn-save-edit-category')?.addEventListener('click', async () => {
            await this._handleSaveCategoryFromModal();
        });
        document.getElementById('input-modal-cat-name')?.addEventListener('keydown', async (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                await this._handleSaveCategoryFromModal();
            }
        });

        // Tag Modal Triggers
        document.getElementById('btn-open-add-tag')?.addEventListener('click', () => {
            this._openAddTagModal();
        });
        document.getElementById('btn-close-edit-tag')?.addEventListener('click', () => {
            this._closeEditTagModal();
        });
        document.getElementById('btn-cancel-edit-tag')?.addEventListener('click', () => {
            this._closeEditTagModal();
        });
        document.getElementById('btn-save-edit-tag')?.addEventListener('click', async () => {
            await this._handleSaveTagFromModal();
        });
        document.getElementById('input-modal-tag-name')?.addEventListener('keydown', async (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                await this._handleSaveTagFromModal();
            }
        });

        // Edit metadata from viewer (Single unified edit button, or click title, or click badge/add-button)
        const handleOpenViewerMetadataEdit = async () => {
            const cur = this._currentViewedSession;
            if (!cur || cur.isLegacy) {
                this._showToast(t('session.cannotEditLegacy'), 'info');
                return;
            }
            try {
                const res = await invoke('read_session', { id: cur.id });
                await this._editSessionMetadata({
                    id: cur.id,
                    title: res.json?.title || cur.title,
                    customer_id: res.json?.customer_id || null,
                    project_id: res.json?.project_id || null,
                    category: res.json?.category || null,
                    tags: res.json?.tags || [],
                });
            } catch (err) {
                console.error('[App] Failed to read session for edit:', err);
                this._showToast(t('session.readFailed', { error: err }), 'error');
            }
        };

        document.getElementById('btn-session-edit-metadata')?.addEventListener('click', handleOpenViewerMetadataEdit);
        document.getElementById('btn-session-add-metadata')?.addEventListener('click', handleOpenViewerMetadataEdit);
        document.getElementById('session-viewer-title')?.addEventListener('click', handleOpenViewerMetadataEdit);
        document.getElementById('session-viewer-badges')?.addEventListener('click', (e) => {
            if (e.target.closest('.session-customer-badge, .session-project-badge, .session-category-badge, .session-tag-badge, .scope-badge-work, .scope-badge-personal')) {
                handleOpenViewerMetadataEdit();
            }
        });

        // TTS play session
        document.getElementById('btn-session-tts-play')?.addEventListener('click', () => {
            const cur = this._currentViewedSession;
            if (cur) this._playSessionTTS(cur.id, cur.isLegacy);
        });

        this._bindSessionPlayer(document.querySelector('.session-player-detail'));
        const miniPlayer = document.getElementById('session-mini-player');
        this._bindSessionPlayer(miniPlayer);
        miniPlayer?.addEventListener('click', (event) => {
            if (event.target.closest('[data-player-toggle], [data-player-timeline], #session-mini-player-close')) return;
            this._openSessionFromMiniPlayer();
        });
        document.getElementById('session-mini-player-open')?.addEventListener('click', (event) => {
            event.stopPropagation();
            this._openSessionFromMiniPlayer();
        });
        document.getElementById('session-mini-player-close')?.addEventListener('click', (event) => {
            event.stopPropagation();
            this._stopSessionAudioPlayback();
        });
        window.addEventListener('resize', () => this._updateFloatingBarsPosition());

        // Delete single session from viewer
        document.getElementById('btn-session-delete-single')?.addEventListener('click', async () => {
            const cur = this._currentViewedSession;
            if (!cur) return;
            if (cur.id === sessionStore.id) {
                this._showToast(t('session.deleteRunningError'), 'error');
                return;
            }
            const title = this._currentSessionJson?.title || document.getElementById('session-viewer-title')?.textContent || cur.id;
            const agreed = await this._promptConfirmDelete({
                title: t('modal.delete.title'),
                message: t('modal.delete.confirmSingle', { title }),
                confirmText: t('modal.delete.confirm'),
            });
            if (!agreed) return;
            try {
                await invoke('delete_session', { id: cur.id });
                this._selectedSessionIds?.delete(cur.id);
                this._showToast(t('modal.delete.singleSuccess'), 'success');
                document.getElementById('sessions-list-panel').style.display = '';
                document.getElementById('session-viewer').style.display = 'none';
                await this._showSessions();
            } catch (err) {
                this._showToast(t('modal.delete.failed', { error: err }), 'error');
            }
        });

        this._initSessionViewerTabs();

        // Export session
        document.getElementById('btn-session-retranscript')?.addEventListener('click', () => this._retranscribeCurrentSession());
        document.getElementById('btn-session-export-srt')?.addEventListener('click', () => this._exportCurrentSession('srt'));
        document.getElementById('btn-session-export-txt')?.addEventListener('click', () => this._exportCurrentSession('txt'));
        document.getElementById('btn-session-export-audio')?.addEventListener('click', () => {
            const cur = this._currentViewedSession;
            if (cur) this._exportSessionAudio(cur.id, cur.isLegacy);
        });
        document.getElementById('btn-session-export-zip')?.addEventListener('click', () => {
            const cur = this._currentViewedSession;
            if (cur) this._exportSessionZip(cur.id);
        });

        // Import audio controls
        document.getElementById('btn-open-import-audio')?.addEventListener('click', () => this._handleOpenImportAudio());
        document.getElementById('btn-close-import-audio')?.addEventListener('click', () => this._closeImportAudioModal());
        document.getElementById('btn-cancel-import-audio')?.addEventListener('click', () => this._closeImportAudioModal());
        document.getElementById('btn-import-browse-file')?.addEventListener('click', () => this._browseAudioFileForImport());
        document.getElementById('btn-confirm-import-audio')?.addEventListener('click', () => this._confirmImportAudio());
        this._initImportAudioDropZone();

        // Re-transcript modal & background controls
        document.getElementById('btn-retranscript-minimize')?.addEventListener('click', () => this._minimizeRetranscript());
        document.getElementById('btn-retranscript-run-bg')?.addEventListener('click', () => this._minimizeRetranscript());
        document.getElementById('btn-retranscript-cancel')?.addEventListener('click', () => this._closeRetranscriptNotice());
        document.getElementById('btn-retranscript-abort')?.addEventListener('click', () => this._closeRetranscriptNotice());
        document.getElementById('btn-copy-retranscript-error')?.addEventListener('click', (e) => {
            e.stopPropagation();
            this._copyRetranscriptError();
        });
        document.getElementById('btn-retranscript-expand')?.addEventListener('click', (e) => {
            e.stopPropagation();
            this._expandRetranscript();
        });
        document.getElementById('btn-retranscript-floating-click')?.addEventListener('click', async () => {
            if (this._activeRetranscribe) {
                this._expandRetranscript();
            } else if (this._lastCompletedRetranscribeId) {
                const targetId = this._lastCompletedRetranscribeId;
                this._hideRetranscriptProgress();
                if (this._currentViewedSession && !await this._resolveActiveSessionTextEdit()) return;
                if (getActivity() !== 'library') {
                    this._suppressNextShowSessions = true;
                    setActivity('library');
                }
                if (!await this._openSession(targetId)) return;
                await this._switchSessionTab('logs');
            }
        });
        document.getElementById('btn-retranscript-floating-cancel')?.addEventListener('click', (e) => {
            e.stopPropagation();
            if (this._activeRetranscribe) {
                this._cancelActiveRetranscript();
            } else {
                this._hideRetranscriptProgress();
            }
        });

        document.getElementById('btn-session-save-floating-retry')?.addEventListener('click', (e) => {
            e.stopPropagation();
            this._retryBackgroundSessionSave();
        });
        document.getElementById('btn-session-save-floating-close')?.addEventListener('click', (e) => {
            e.stopPropagation();
            this._hideBackgroundSessionSave();
        });
        document.getElementById('session-save-floating-bar')?.addEventListener('click', async (e) => {
            if (e.target.closest('#btn-session-save-floating-retry') || e.target.closest('#btn-session-save-floating-close')) {
                return;
            }
            const task = this._backgroundSessionSave;
            if (task && task.status === 'saved' && task.id) {
                await this._openSessionFromNotification(task.id);
            }
        });

        // Meeting minutes floating bar controls
        const handleOpenMinutesFromFloating = async (e) => {
            if (e?.target?.closest('#btn-minutes-floating-close')) {
                return;
            }
            const active = this._activeMinutesGeneration || this._lastCompletedMinutes;
            if (!active?.id) return;

            const targetId = active.id;
            const targetLang = active.lang || this._activeMinutesLang || 'en';

            if (!this._activeMinutesGeneration) {
                this._hideMinutesProgress();
            }

            await this._openSessionFromNotification(targetId, 'minutes', targetLang);

            const editorEl = document.getElementById('session-minutes-editor-container');
            if (editorEl && editorEl.style.display !== 'none') {
                editorEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            }
        };

        document.getElementById('minutes-floating-bar')?.addEventListener('click', handleOpenMinutesFromFloating);

        document.getElementById('btn-minutes-floating-close')?.addEventListener('click', (e) => {
            e.stopPropagation();
            this._hideMinutesProgress();
        });

        // Close button (overlay / legacy)
        document.getElementById('btn-close')?.addEventListener('click', async () => {
            this._immediateCloseRequested = true;
            await this._saveWindowPosition();
            await this.appWindow.close();
        });

        // Pin/Unpin button
        document.getElementById('btn-pin')?.addEventListener('click', () => {
            this._togglePin();
        });

        // View mode select pulldown (Dual / Original / Translation)
        document.getElementById('select-view-mode')?.addEventListener('change', (e) => {
            this._setViewMode(e.target.value);
        });

        // Quick Language Switchers (Source / Target)
        document.getElementById('quick-select-source-lang')?.addEventListener('change', async (e) => {
            await this._handleQuickSourceLangChange(e.target.value);
        });
        document.getElementById('quick-select-target-lang')?.addEventListener('change', async (e) => {
            await this._handleQuickTargetLangChange(e.target.value);
        });
        document.getElementById('btn-quick-swap-lang')?.addEventListener('click', async () => {
            await this._handleQuickLangSwap();
        });

        // Meeting title is editable directly from the Take Note bar. Keep it
        // in the live session store and let the short note autosave debounce
        // persist it without blocking typing.
        const liveTitleInput = document.getElementById('input-live-meeting-title');
        liveTitleInput?.addEventListener('input', () => {
            sessionStore.updateTitleDraft(liveTitleInput.value);
        });

        // Font size quick controls
        document.getElementById('btn-font-up')?.addEventListener('click', () => this._adjustFontSize(4));
        document.getElementById('btn-font-down')?.addEventListener('click', () => this._adjustFontSize(-4));

        // Color dot controls
        document.querySelectorAll('.color-dot').forEach(dot => {
            dot.addEventListener('click', () => {
                document.querySelectorAll('.color-dot').forEach(d => d.classList.remove('active'));
                dot.classList.add('active');
                const color = dot.dataset.color;
                this.transcriptUI.configure({ fontColor: color });
            });
        });

        // Main Start / Pause button
        document.getElementById('btn-start')?.addEventListener('click', async () => {
            if (this.isStarting || this._isStoppingSession) return;
            try {
                if (this.isRunning) {
                    // Running -> click to Pause
                    await this.pause();
                } else {
                    // Idle or Paused -> click to Start / Resume
                    this.isStarting = true;
                    await this.start();
                }
            } catch (err) {
                console.error('[App] Start/Pause error:', err);
                this._showToast(t('common.error', { error: err }), 'error');
                this.isRunning = false;
                this.isPaused = false;
                this._updateStartButton();
                this._updateStatus('error');
            } finally {
                this.isStarting = false;
            }
        });

        // Dynamic Stop / Save Log button
        document.getElementById('btn-stop')?.addEventListener('click', async () => {
            if (this._isStopConfirmationOpen || this._isStoppingSession) return;
            const stopAction = await this._promptConfirmStop();
            await this._handleStopSessionAction(stopAction);
        });

        // Source buttons
        // Audio source dropdown.
        document.getElementById('select-audio-source')?.addEventListener('change', (e) => {
            this._setSource(e.target.value);
        });
        document.querySelectorAll('input[name="audio-source"]').forEach((radio) => {
            radio.addEventListener('change', (e) => this._setSource(e.target.value));
        });

        // Clear button — clears display only (auto-save happens on stop)
        document.getElementById('btn-clear')?.addEventListener('click', async () => {
            this.transcriptUI.clear();
            this.transcriptUI.showPlaceholder();
            this.recordingStartTime = null;
        });

        // Copy transcript button (if present)
        document.getElementById('btn-copy')?.addEventListener('click', async () => {
            const text = this.transcriptUI.getPlainText();
            if (text) {
                await navigator.clipboard.writeText(text);
                this._showToast(t('common.copiedToClipboard'), 'success');
            } else {
                this._showToast(t('transcript.nothingToCopy'), 'info');
            }
        });

        // Open saved transcripts folder in Finder
        document.getElementById('btn-open-transcripts-dir')?.addEventListener('click', async () => {
            try {
                await invoke('open_transcript_dir');
            } catch (err) {
                this._showToast(t('settings.storage.openFolderFailed', { error: err }), 'error');
            }
        });

        bindStorageOptimization({
            invoke,
            promptConfirmDelete: (options) => this._promptConfirmDelete(options),
            showToast: (message, type) => this._showToast(message, type),
            formatBytes: (bytes) => this._formatStorageBytes(bytes),
            onComplete: async () => {
                try {
                    this._cachedSessions = await invoke('list_sessions');
                    this._renderFilteredSessions();
                } catch (refreshError) {
                    console.warn('[Storage] Could not refresh Meeting Logs after audio cleanup:', refreshError);
                }
                await this._renderSettingsStorageTab();
            },
        });
        document.getElementById('btn-open-transcripts')?.addEventListener('click', async () => {
            try {
                await invoke('open_transcript_dir');
            } catch (err) {
                this._showToast(t('settings.storage.openFolderFailed', { error: err }), 'error');
            }
        });

        // Storage Directory Customization
        document.getElementById('btn-change-storage-dir')?.addEventListener('click', async () => {
            try {
                const path = await invoke('select_custom_transcripts_dir');
                if (path) await this._changeStorageDirectory(path);
            } catch (err) {
                this._showToast(t('settings.storage.changeFailed', { error: err }), 'error');
            }
        });

        document.getElementById('btn-reset-storage-dir')?.addEventListener('click', async () => {
            await this._changeStorageDirectory(null, { resetting: true });
        });

        document.getElementById('check-obsidian-export-enabled')?.addEventListener('change', async (event) => {
            const enabled = event.target.checked;
            if (enabled && !settingsManager.get().obsidian_vault_path) {
                event.target.checked = false;
                await this._chooseObsidianVault(true);
                return;
            }
            try {
                await settingsManager.save({ obsidian_export_enabled: enabled });
                this._renderObsidianSettingsUI();
                this._renderCurrentMinutesSubtab();
            } catch (err) {
                event.target.checked = !enabled;
                this._showToast(t('settings.storage.obsidianFailed', { error: err }), 'error');
            }
        });
        document.getElementById('btn-select-obsidian-vault')?.addEventListener('click', () => this._chooseObsidianVault(false));
        [
            ['check-markdown-export-source', 'source_minutes'],
            ['check-markdown-export-target', 'target_minutes'],
            ['check-markdown-export-manual', 'manual_notes'],
        ].forEach(([id]) => {
            document.getElementById(id)?.addEventListener('change', (event) => {
                this._saveMarkdownExportContents(event.target);
            });
        });
        document.getElementById('btn-session-obsidian-save')?.addEventListener('click', () => {
            this._exportCurrentMeetingToObsidian();
        });

        // Optional Git backup. Git itself, the repository and credentials are
        // configured by the user; Meet Minder only manages its own data paths.
        document.getElementById('check-git-backup-enabled')?.addEventListener('change', async (e) => {
            await this._saveGitBackupSettings({ git_backup_enabled: e.target.checked });
        });
        document.getElementById('check-git-auto-push')?.addEventListener('change', async (e) => {
            await this._saveGitBackupSettings({ git_backup_auto_push: e.target.checked });
        });
        document.getElementById('check-git-auto-commit')?.addEventListener('change', async (e) => {
            await this._saveGitBackupSettings({ git_backup_auto_commit: e.target.checked });
        });
        document.getElementById('check-git-commit-on-meeting-end')?.addEventListener('change', async (e) => {
            await this._saveGitBackupSettings({ git_backup_commit_on_meeting_end: e.target.checked });
        });
        document.getElementById('select-git-commit-interval')?.addEventListener('change', async (e) => {
            await this._saveGitBackupSettings({ git_backup_commit_interval_min: Number(e.target.value) || 30 });
        });
        document.getElementById('select-git-push-interval')?.addEventListener('change', async (e) => {
            await this._saveGitBackupSettings({ git_backup_push_interval_min: Number(e.target.value) || 60 });
        });
        document.getElementById('btn-git-backup-now')?.addEventListener('click', async () => {
            await this._runGitBackup({ manual: true, push: settingsManager.get().git_backup_auto_push === true });
        });

        // Initialize Horizontal Take Note Drawer
        this._initNotesModule();

        // Settings form elements
        this._bindSettingsForm();

        // Manual drag for settings view
        document.getElementById('settings-view')?.addEventListener('mousedown', (e) => {
            const interactive = e.target.closest('button, input, select, label, a, textarea, .settings-section, .settings-actions');
            if (!interactive && e.buttons === 1) {
                e.preventDefault();
                this.appWindow.startDragging();
            }
        });

        // Toggle API key visibility
        document.getElementById('btn-toggle-key')?.addEventListener('click', () => {
            const input = document.getElementById('input-api-key');
            if (input) input.type = input.type === 'password' ? 'text' : 'password';
        });

        document.getElementById('btn-toggle-openai-key')?.addEventListener('click', () => {
            const input = document.getElementById('input-openai-key');
            if (input) input.type = input.type === 'password' ? 'text' : 'password';
        });

        document.getElementById('btn-toggle-gemini-key')?.addEventListener('click', () => {
            const input = document.getElementById('input-gemini-key');
            if (input) input.type = input.type === 'password' ? 'text' : 'password';
        });

        document.getElementById('btn-toggle-qwen-key')?.addEventListener('click', () => {
            const input = document.getElementById('input-qwen-key');
            if (input) input.type = input.type === 'password' ? 'text' : 'password';
        });

        document.getElementById('link-openai')?.addEventListener('click', (e) => {
            e.preventDefault();
            window.__TAURI__.opener.openUrl('https://platform.openai.com/api-keys');
        });

        document.getElementById('link-gemini')?.addEventListener('click', (e) => {
            e.preventDefault();
            window.__TAURI__.opener.openUrl('https://aistudio.google.com/app/apikey');
        });

        document.getElementById('link-soniox')?.addEventListener('click', (e) => {
            e.preventDefault();
            window.__TAURI__.opener.openUrl('https://console.soniox.com/signup/');
        });

        // Inline key format validation + auto-save on change
        const sonioxInput = document.getElementById('input-api-key');
        const openaiInput = document.getElementById('input-openai-key');
        const geminiInput = document.getElementById('input-gemini-key');
        const qwenInput = document.getElementById('input-qwen-key');

        sonioxInput?.addEventListener('input', () => {
            this._refreshKeyStatus();
            this._updateTranscriptEngineUI(settingsManager.get().translation_mode || 'gemini');
            this._debouncedAutoSave();
        });
        openaiInput?.addEventListener('input', () => {
            this._refreshKeyStatus();
            this._updateTranscriptEngineUI(settingsManager.get().translation_mode || 'gemini');
            this._debouncedAutoSave();
        });
        geminiInput?.addEventListener('input', () => {
            this._refreshKeyStatus();
            this._updateTranscriptEngineUI(settingsManager.get().translation_mode || 'gemini');
            this._debouncedAutoSave();
        });
        qwenInput?.addEventListener('input', () => {
            this._refreshKeyStatus();
            this._updateTranscriptEngineUI(settingsManager.get().translation_mode || 'gemini');
            this._debouncedAutoSave();
        });

        // Test-connection buttons
        document.getElementById('btn-test-soniox')?.addEventListener('click', () => this._testConnection('soniox'));
        document.getElementById('btn-test-openai')?.addEventListener('click', () => this._testConnection('openai'));

        // Translation mode toggle
        document.getElementById('select-translation-mode')?.addEventListener('change', async (e) => {
            const newMode = e.target.value;
            this._updateModeUI(newMode);
            this.translationMode = newMode;
            await this._autoSaveSettingsFromForm();
            if (this.isRunning) {
                await this._hotSwapToEngine(newMode);
            }
        });

        document.getElementById('select-gemini-live-translation-mode')?.addEventListener('change', async () => {
            this._updateModeUI(settingsManager.get().translation_mode || 'gemini');
            await this._autoSaveSettingsFromForm();
            if (this.isRunning) {
                this._showToast(t('settings.engine.geminiLiveModeNextStart'), 'info');
            }
        });

        document.getElementById('select-gemini-grouped-text-model')?.addEventListener('change', async () => {
            await this._autoSaveSettingsFromForm();
            if (this.isRunning && this._geminiLiveTranslationMode === 'batch') {
                this._showToast(t('settings.engine.geminiGroupedModelNextStart'), 'info');
            }
        });

        document.getElementById('btn-add-gemini-glossary-entry')?.addEventListener('click', () => {
            const draft = this._readGeminiGlossaryDraft();
            draft.entries.push({ vi: '', ja: '' });
            this._renderGeminiGlossaryEntries(draft.entries);
            const inputs = document.querySelectorAll('#gemini-live-glossary-entries .gemini-glossary-row input');
            inputs[inputs.length - 2]?.focus();
            this._setGeminiGlossarySaveStatus('');
        });

        document.getElementById('gemini-live-glossary-entries')?.addEventListener('click', (event) => {
            const button = event.target.closest('[data-glossary-remove]');
            if (!button) return;
            const draft = this._readGeminiGlossaryDraft();
            draft.entries.splice(Number(button.dataset.glossaryRemove), 1);
            this._renderGeminiGlossaryEntries(draft.entries);
            this._scheduleGeminiGlossaryAutoSave(0);
        });

        document.getElementById('gemini-live-glossary-entries')?.addEventListener('input', (event) => {
            if (!event.target.matches('input')) return;
            event.target.removeAttribute('aria-invalid');
            this._scheduleGeminiGlossaryAutoSave();
        });
        document.getElementById('gemini-live-glossary-entries')?.addEventListener('change', (event) => {
            if (event.target.matches('input')) this._scheduleGeminiGlossaryAutoSave(0);
        });

        document.getElementById('check-gemini-live-glossary-enabled')?.addEventListener('change', () => {
            this._scheduleGeminiGlossaryAutoSave(0);
        });

        // Translation timing (configured in Settings, not the compact toolbar)
        document.getElementById('select-translation-timing')?.addEventListener('change', async (e) => {
            await this._setTranslationTiming(e.target.value);
        });

        // Inactivity timeout change
        document.getElementById('select-inactivity-timeout')?.addEventListener('change', (e) => {
            const val = parseInt(e.target.value, 10);
            settingsManager.save({ inactivity_timeout_min: isNaN(val) ? 10 : val });
            this._resetInactivityTimer();
        });

        // Welcome-screen engine cards
        document.querySelectorAll('#engine-picker .engine-card').forEach(card => {
            card.addEventListener('click', () => {
                this._selectEngineClass(card.dataset.engineClass);
                this._hideEnginePicker();
            });
        });

        // Toolbar engine pill
        document.querySelectorAll('#engine-pill .engine-pill-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                this._selectEngineClass(btn.dataset.engineClass);
            });
        });

        // Audio Source radio change
        document.querySelectorAll('input[name="audio-source"]').forEach(r => {
            r.addEventListener('change', () => this._autoSaveSettingsFromForm());
        });

        // Stepper buttons (+/-) setup
        document.querySelectorAll('.btn-stepper').forEach(btn => {
            btn.addEventListener('click', () => {
                const targetId = btn.dataset.target;
                const input = document.getElementById(targetId);
                if (!input) return;
                const min = parseInt(input.min, 10) || 0;
                const max = parseInt(input.max, 10) || 999;
                const step = parseInt(input.step, 10) || 1;
                let val = parseInt(input.value, 10);
                if (isNaN(val)) val = min;
                if (btn.classList.contains('btn-stepper-inc')) {
                    val = Math.min(max, val + step);
                } else if (btn.classList.contains('btn-stepper-dec')) {
                    val = Math.max(min, val - step);
                }
                input.value = val;
                input.dispatchEvent(new Event('input', { bubbles: true }));
                this._autoSaveSettingsFromForm();
            });
        });

        // Stepper input fields live updates & clamping
        const syncMenuLivePreview = () => {
            const familyKey = document.getElementById('select-menu-font-family')?.value || 'system';
            const weightKey = document.getElementById('select-menu-font-weight')?.value || 'medium';
            const sizeVal = parseInt(document.getElementById('input-menu-font-size')?.value || '12', 10);
            const menuFamilies = {
                system: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
                inter: "'Inter', -apple-system, BlinkMacSystemFont, sans-serif",
                roboto: "'Roboto', 'Google Sans', -apple-system, sans-serif",
                segoe: "'Segoe UI', -apple-system, BlinkMacSystemFont, sans-serif",
                arial: "Arial, -apple-system, sans-serif",
                monospace: "ui-monospace, SFMono-Regular, Menlo, monospace",
            };
            const weightMap = { normal: '400', medium: '500', semibold: '700' };
            const boldWeightMap = { normal: '600', medium: '700', semibold: '800' };
            document.documentElement.style.setProperty('--menu-font-family', menuFamilies[familyKey] || menuFamilies.system);
            document.documentElement.style.setProperty('--menu-font-size', `${sizeVal}px`);
            document.documentElement.style.setProperty('--menu-font-weight', weightMap[weightKey] || '500');
            document.documentElement.style.setProperty('--menu-font-weight-bold', boldWeightMap[weightKey] || '700');
        };

        const syncTableLivePreview = () => {
            const familyKey = document.getElementById('select-table-font-family')?.value || 'system';
            const weightKey = document.getElementById('select-table-font-weight')?.value || 'medium';
            const sizeVal = parseInt(document.getElementById('input-table-font-size')?.value || '13', 10);
            const menuFamilies = {
                system: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
                inter: "'Inter', -apple-system, BlinkMacSystemFont, sans-serif",
                roboto: "'Roboto', 'Google Sans', -apple-system, sans-serif",
                segoe: "'Segoe UI', -apple-system, BlinkMacSystemFont, sans-serif",
                arial: "Arial, -apple-system, sans-serif",
                monospace: "ui-monospace, SFMono-Regular, Menlo, monospace",
            };
            const weightMap = { normal: '400', medium: '500', semibold: '700' };
            const boldWeightMap = { normal: '600', medium: '700', semibold: '800' };
            document.documentElement.style.setProperty('--table-font-family', menuFamilies[familyKey] || menuFamilies.system);
            document.documentElement.style.setProperty('--table-font-size', `${sizeVal}px`);
            document.documentElement.style.setProperty('--table-font-weight', weightMap[weightKey] || '500');
            document.documentElement.style.setProperty('--table-font-weight-bold', boldWeightMap[weightKey] || '700');
            document.documentElement.style.setProperty('--table-title-weight', boldWeightMap[weightKey] || '700');
        };

        const syncTranscriptLivePreview = () => {
            const familyKey = document.getElementById('select-font-family')?.value || 'system';
            const sizeVal = parseInt(document.getElementById('input-font-size')?.value || '16', 10);
            const colorVal = document.getElementById('input-font-color')?.value || '#ffffff';
            const transcriptFamilies = {
                system: "system-ui, -apple-system, BlinkMacSystemFont, sans-serif",
                inter: "'Inter', -apple-system, BlinkMacSystemFont, sans-serif",
                arial: "Arial, -apple-system, sans-serif",
                georgia: "Georgia, serif",
                monospace: "ui-monospace, SFMono-Regular, Menlo, monospace",
            };
            document.documentElement.style.setProperty('--transcript-font-family', transcriptFamilies[familyKey] || transcriptFamilies.system);
            document.documentElement.style.setProperty('--transcript-font-size', `${sizeVal}px`);
            document.documentElement.style.setProperty('--transcript-font-color', colorVal);
        };

        const syncNoteLivePreview = () => {
            const familyKey = document.getElementById('select-note-font-family')?.value || 'system';
            const sizeVal = parseInt(document.getElementById('input-note-font-size')?.value || '14', 10);
            const noteFamilies = {
                system: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
                inter: "'Inter', -apple-system, BlinkMacSystemFont, sans-serif",
                roboto: "'Roboto', -apple-system, sans-serif",
                arial: "Arial, -apple-system, sans-serif",
                georgia: "Georgia, serif",
                monospace: "ui-monospace, SFMono-Regular, Menlo, monospace",
            };
            document.documentElement.style.setProperty('--note-font-family', noteFamilies[familyKey] || noteFamilies.system);
            document.documentElement.style.setProperty('--note-font-size', `${sizeVal}px`);
        };

        const setupStepperInput = (id, min, max, defaultVal, onSync) => {
            const el = document.getElementById(id);
            if (!el) return;
            el.addEventListener('input', () => {
                if (onSync) onSync();
                this._debouncedAutoSave();
            });
            el.addEventListener('change', () => {
                let v = parseInt(el.value, 10);
                if (isNaN(v)) v = defaultVal;
                v = Math.max(min, Math.min(max, v));
                el.value = v;
                if (onSync) onSync();
                this._autoSaveSettingsFromForm();
            });
        };
        setupStepperInput('input-menu-font-size', 10, 18, 12, syncMenuLivePreview);
        setupStepperInput('input-table-font-size', 11, 22, 13, syncTableLivePreview);
        setupStepperInput('input-note-font-size', 12, 36, 14, syncNoteLivePreview);
        setupStepperInput('input-font-size', 12, 36, 16, syncTranscriptLivePreview);
        setupStepperInput('input-max-lines', 2, 15, 5);

        document.getElementById('select-menu-font-family')?.addEventListener('change', () => {
            syncMenuLivePreview();
            this._autoSaveSettingsFromForm();
        });

        document.getElementById('select-menu-font-weight')?.addEventListener('change', () => {
            syncMenuLivePreview();
            this._autoSaveSettingsFromForm();
        });

        document.getElementById('select-table-font-family')?.addEventListener('change', () => {
            syncTableLivePreview();
            this._autoSaveSettingsFromForm();
        });

        document.getElementById('select-table-font-weight')?.addEventListener('change', () => {
            syncTableLivePreview();
            this._autoSaveSettingsFromForm();
        });

        document.getElementById('select-note-font-family')?.addEventListener('change', () => {
            syncNoteLivePreview();
            this._autoSaveSettingsFromForm();
        });

        document.getElementById('input-font-color')?.addEventListener('input', (e) => {
            const valEl = document.getElementById('font-color-value');
            if (valEl) valEl.textContent = e.target.value.toUpperCase();
            syncTranscriptLivePreview();
            this._autoSaveSettingsFromForm();
        });

        document.getElementById('select-font-family')?.addEventListener('change', () => {
            syncTranscriptLivePreview();
            this._autoSaveSettingsFromForm();
        });

        document.getElementById('check-show-original')?.addEventListener('change', () => {
            this._autoSaveSettingsFromForm();
        });

        document.getElementById('select-default-logs-scope')?.addEventListener('change', () => {
            this._autoSaveSettingsFromForm();
        });

        document.getElementById('range-endpoint-delay')?.addEventListener('input', (e) => {
            const valEl = document.getElementById('endpoint-delay-value');
            if (valEl) valEl.textContent = `${(e.target.value / 1000).toFixed(1)}s`;
            this._autoSaveSettingsFromForm();
        });

        // Audio Diagnostics & Test buttons
        document.getElementById('btn-test-mic-rec')?.addEventListener('click', () => {
            this._startAudioRecordingTest();
        });
        document.getElementById('btn-test-mic-live')?.addEventListener('click', () => {
            this._toggleAudioLiveMonitor();
        });

        // Settings wizard navigation: home cards open detail screens, back rows return home
        document.querySelectorAll('.settings-card, .settings-back-row').forEach(el => {
            el.addEventListener('click', () => {
                if (el.classList.contains('disabled')) return;
                this._showSettingsScreen(el.dataset.screen);
            });
        });

        // Wire Soniox callbacks. Soniox emits original + translation as
        // separate finals; we FIFO-pair them into the session store so each
        // saved segment has both source and target text.
        this._sonioxOriginalQueue = [];
        this._sonioxPendingId = 0;
        sonioxClient.onOriginal = (text, speaker, language) => {
            const pendingId = ++this._sonioxPendingId;
            this.transcriptUI.addOriginal(text, speaker, language, pendingId);
            this._sonioxOriginalQueue.push({ text, pendingId });
            // Persist the source immediately. If the user changes language or
            // turns translation off before the target arrives, the utterance
            // must still remain in the session and must not block later pairs.
            sessionStore.addSegment(text, '', pendingId, speaker);
        };

        sonioxClient.onTranslation = (text) => {
            const pending = this._sonioxOriginalQueue.shift() || null;
            this.transcriptUI.addTranslation(text, pending?.pendingId ?? null);
            if (!sessionStore.completeFirstPendingTranslation(text, pending?.pendingId ?? null)) {
                sessionStore.addSegment(pending?.text || '', text);
            }
            this._speakIfEnabled(text);
        };

        sonioxClient.onProvisional = (text, speaker, language) => {
            if (text) {
                this.transcriptUI.setProvisional(text, speaker, language);
            } else {
                this.transcriptUI.clearProvisional();
            }
        };

        sonioxClient.onStatusChange = (status) => {
            this._updateStatus(status);
            if (status === 'connected') {
                this._hideNetworkAlertBanner();
            }
        };

        sonioxClient.onError = (error) => {
            this._showToast(error, 'error');
            if (this.isRunning && (String(error).includes('Reconnect') || String(error).includes('lost') || String(error).includes('timeout') || !navigator.onLine)) {
                this._showNetworkAlertBanner('soniox', error);
            }
        };

        sonioxClient.onConfidence = (avgConfidence) => {
            this.transcriptUI.setConfidence(avgConfidence);
        };
    }

    _bindSettingsForm() {
        // These are handled in _populateSettingsForm and _saveSettingsFromForm
    }

    _bindModalDismissal() {
        const isVisible = (modal) => {
            if (!modal || modal.style.display === 'none') return false;
            return window.getComputedStyle(modal).display !== 'none';
        };

        const getVisibleModal = () => Array.from(document.querySelectorAll('.modal-overlay'))
            .reverse()
            .find(isVisible);

        const dismissModal = (modal) => {
            if (!modal) return false;

            if (modal.id === 'shortcut-sheet') {
                this._toggleShortcutSheet?.(false);
                return true;
            }

            // Prefer an explicit Cancel/Abort action, then fall back to the
            // close icon. Clicking the existing button preserves each modal's
            // cleanup and Promise resolution behavior.
            const cancelButton = modal.querySelector(
                '[id^="btn-cancel-"], [id*="-abort"], [id*="-cancel"], .close-btn'
            );
            if (!cancelButton) return false;
            cancelButton.click();
            return true;
        };

        document.addEventListener('click', (event) => {
            const modal = event.target?.classList?.contains('modal-overlay')
                ? event.target
                : null;
            if (modal) dismissModal(modal);
        });

        document.addEventListener('keydown', (event) => {
            if (event.key !== 'Escape') return;
            const modal = getVisibleModal();
            if (!modal || !dismissModal(modal)) return;
            event.preventDefault();
            event.stopImmediatePropagation();
        }, true);
    }

    // ─── Keyboard Shortcuts ─────────────────────────────────

    _bindKeyboardShortcuts() {
        document.addEventListener('keydown', (e) => {
            if (e.key !== 'Escape') return;
            if (this._templateEditing) {
                e.preventDefault();
                e.stopImmediatePropagation();
                this._resolveTemplateEdit();
            } else if (this._sessionMinutesEditing || this._sessionNotesEditing) {
                e.preventDefault();
                e.stopImmediatePropagation();
                this._resolveActiveSessionTextEdit();
            }
        }, true);

        document.addEventListener('keydown', (e) => {
            const hasModifier = e.metaKey || e.ctrlKey;
            const isTyping = (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT' || e.target.isContentEditable) && !e.target.readOnly;

            // Inline session editing shortcuts
            if (this._isSessionEditing) {
                if (hasModifier && (e.key === 's' || e.key === 'S')) {
                    e.preventDefault();
                    this._saveSessionEdit();
                    return;
                }
                if (e.key === 'Escape') {
                    e.preventDefault();
                    this._exitSessionEditMode();
                    return;
                }
            }

            // Cmd/Ctrl+S is an explicit save shortcut while editing a template.
            if (getActivity() === 'settings') {
                if (hasModifier && (e.key === 's' || e.key === 'S')) {
                    e.preventDefault();
                    if (this._currentSettingsScreen === 'tab-templates') {
                        if (this._templateEditing) this._toggleTemplateEditSave();
                    }
                    return;
                }
            }

            // Cmd/Ctrl + L/O: switch the top-level activity.
            if (hasModifier && !isTyping && (e.key === 'l' || e.key === 'L')) {
                e.preventDefault();
                setActivity('live');
                return;
            }
            if (hasModifier && !isTyping && (e.key === 'o' || e.key === 'O')) {
                e.preventDefault();
                setActivity('library');
                return;
            }
            if (hasModifier && !isTyping && (e.key === 'k' || e.key === 'K')
                && getActivity() === 'library'
                && document.getElementById('sessions-list-panel')?.style.display !== 'none') {
                e.preventDefault();
                this._openSessionSearch(document.getElementById('btn-open-session-search'));
                return;
            }

            // Cmd/Ctrl + C: Continue a paused session.
            if (hasModifier && !isTyping && (e.key === 'c' || e.key === 'C') && this.isPaused) {
                e.preventDefault();
                if (!this.isStarting) this.start();
                return;
            }

            // Cmd/Ctrl + S: Start a new session (or keep the legacy toggle).
            if (hasModifier && (e.key === 's' || e.key === 'S')) {
                e.preventDefault();
                if (this.isStarting) return;
                (async () => {
                    try {
                        if (this.isRunning) {
                            await this.pause();
                        } else {
                            this.isStarting = true;
                            await this.start();
                        }
                    } catch (err) {
                        console.error('[App] Keyboard start/pause error:', err);
                        this._showToast(t('common.error', { error: err }), 'error');
                        this.isRunning = false;
                        this.isPaused = false;
                        this._updateStartButton();
                        this._updateStatus('error');
                    } finally {
                        this.isStarting = false;
                    }
                })();
                return;
            }

            // Cmd/Ctrl + T: Stop (Kết thúc cuộc họp & Lưu)
            if (hasModifier && (e.key === 't' || e.key === 'T')) {
                e.preventDefault();
                if (this.isRunning || this.isPaused || this._hasUnsavedMeetingData) {
                    if (this._isStopConfirmationOpen || this._isStoppingSession) return;
                    // Keep the keyboard path consistent with the Stop button:
                    // users must be able to confirm the action and name the log.
                    (async () => {
                        const stopAction = await this._promptConfirmStop();
                        await this._handleStopSessionAction(stopAction);
                    })();
                }
                return;
            }

            // Alt/Option + M: toggle Memo. Use the physical key code because
            // Option+M produces a different e.key value on macOS layouts.
            if (!isTyping && e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey
                && (e.code === 'KeyM' || e.key.toLowerCase() === 'm')) {
                e.preventDefault();
                this._toggleNotesDrawer();
                return;
            }

            // Cmd/Ctrl + Enter: Start / Pause fallback
            if (hasModifier && e.key === 'Enter') {
                e.preventDefault();
                if (this.isStarting) return;
                (async () => {
                    try {
                        if (this.isRunning) {
                            await this.pause();
                        } else {
                            this.isStarting = true;
                            await this.start();
                        }
                    } catch (err) {
                        console.error('[App] Keyboard start/pause error:', err);
                        this._showToast(t('common.error', { error: err }), 'error');
                        this.isRunning = false;
                        this.isPaused = false;
                        this._updateStartButton();
                        this._updateStatus('error');
                    } finally {
                        this.isStarting = false;
                    }
                })();
                return;
            }

            // Cmd/Ctrl + ,: Open settings
            if (hasModifier && e.key === ',') {
                e.preventDefault();
                this._showView('settings');
                return;
            }

            // Cmd/Ctrl + M: Minimize
            if (hasModifier && (e.key === 'm' || e.key === 'M')) {
                e.preventDefault();
                this._saveWindowPosition();
                this.appWindow.minimize();
                return;
            }

            // Cmd/Ctrl + P: Pause while running; otherwise toggle Pin.
            if (hasModifier && (e.key === 'p' || e.key === 'P')) {
                e.preventDefault();
                if (this.isRunning) this.pause();
                else this._togglePin();
                return;
            }

            // Non-modifier shortcuts below — ignore when typing in input fields
            if (isTyping) {
                return;
            }

            // Escape: Go back to overlay / close settings
            if (e.key === 'Escape') {
                e.preventDefault();
                // Shortcut sheet closes first if open
                const sheet = document.getElementById('shortcut-sheet');
                if (sheet && sheet.style.display !== 'none') {
                    this._toggleShortcutSheet?.(false);
                    return;
                }
                const settingsVisible = document.getElementById('settings-view').classList.contains('active');
                if (settingsVisible) {
                    this._showView('overlay');
                }
            }

            // "?": shortcut cheat-sheet
            if (e.key === '?' && !hasModifier) {
                e.preventDefault();
                this._toggleShortcutSheet?.(true);
            }
        });
    }

    // ─── Views ──────────────────────────────────────────────

    _showView(view) {
        try {
            document.getElementById('overlay-view')?.classList.toggle('active', view === 'overlay');
            document.getElementById('settings-view')?.classList.toggle('active', view === 'settings');

            if (view === 'settings') {
                this._populateSettingsForm();
                this._showSettingsScreen('tab-customers');
            }
            if (view === 'overlay' && typeof getActivity === 'function' && getActivity() === 'read') {
                this._populateReadQuickPick?.();
                this._showReadCapabilityHint?.();
            }
        } catch (err) {
            console.error('[App] _showView error:', err);
        }
    }

    // Keep the credentials users need to start translation close to the engine
    // picker. The individual sections remain hidden/shown by _updateModeUI.
    _reorderTranslationCredentialSections() {
        const tab = document.getElementById('tab-translation');
        const engineSection = document.getElementById('select-translation-mode')
            ?.closest('.settings-section');
        if (!tab || !engineSection) return;

        let anchor = engineSection;
        ['section-gemini-key', 'section-api-key', 'section-openai-key', 'section-qwen-key'].forEach((id) => {
            const section = document.getElementById(id);
            if (section) {
                anchor.after(section);
                anchor = section;
            }
        });
    }

    async _openMissingEngineApiKeySettings() {
        const settings = settingsManager.get();
        const requiredKey = getMissingEngineApiKey(settings);
        if (!requiredKey) return;

        this._showView('settings');
        await this._showSettingsScreen('tab-translation');
        await new Promise((resolve) => requestAnimationFrame(resolve));
        const input = document.getElementById(requiredKey.inputId);
        input?.scrollIntoView({ block: 'center', behavior: 'smooth' });
        input?.focus({ preventScroll: true });
    }

    /** Show one settings screen (sidebar item selected) inside the 2-column settings view. */
    async _showSettingsScreen(id) {
        if (!id || !document.getElementById(id)) id = 'tab-customers';
        const targetScreen = id;
        if (targetScreen !== this._currentSettingsScreen && this._currentSettingsScreen === 'tab-templates') {
            if (!await this._resolveTemplateEdit()) return;
        }
        this._currentSettingsScreen = targetScreen;

        // Highlight sidebar nav item
        document.querySelectorAll('.settings-nav-item').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.screen === targetScreen);
        });

        // Show active content tab
        document.querySelectorAll('.settings-tab-content').forEach(c => {
            c.classList.toggle('active', c.id === targetScreen);
        });

        if (targetScreen === 'tab-customers') {
            this._renderSettingsCustomersTab();
        } else if (targetScreen === 'tab-projects') {
            this._renderSettingsProjectsTab();
        } else if (targetScreen === 'tab-categories') {
            this._renderSettingsCategoriesTab();
        } else if (targetScreen === 'tab-tags') {
            this._renderSettingsTagsTab();
        } else if (targetScreen === 'tab-storage') {
            this._renderSettingsStorageTab();
        } else if (targetScreen === 'tab-templates') {
            this._renderSettingsTemplatesTab();
        } else if (targetScreen === 'tab-translation') {
            this._updateMlxSettingsUI();
            await this._checkMlxReadiness();
        }

        this._updateSidebarBadges().catch(err => console.error('Failed to update sidebar badges:', err));
        document.querySelector('.settings-content-panel')?.scrollTo(0, 0);
    }

    /** Refresh sidebar badges after registry/sessions are loaded (e.g. app init, logs loaded). */
    async refreshSettingsBadges() {
        await this._updateSidebarBadges();
    }

    /**
     * Jump from a Settings row to Logs (library) with a single fresh filter.
     * Clears all previous log conditions. Scope is inferred from the linked
     * metadata when possible; pass scopeOverride ('work' | 'personal' | 'all')
     * when the source row already knows the correct scope.
     * kind: 'customer' (id) | 'project' (id) | 'category' (name) | 'tag' (name)
     */
    async _jumpToLogsWithFilter(kind, value, scopeOverride) {
        if (this._currentViewedSession && !await this._resolveActiveSessionTextEdit()) return;
        this._activeCustomerFilter = [];
        this._activeProjectFilter = [];
        this._activeCategoryFilter = [];
        this._activeTagFilter = [];
        this._activeTranscriptStatusFilter = '';
        this._sessionNameQuery = '';
        const searchInput = document.getElementById('input-session-search');
        if (searchInput) searchInput.value = '';
        this._sessionPage = 1;
        if (kind === 'customer' && value) this._activeCustomerFilter = [value];
        else if (kind === 'project' && value) this._activeProjectFilter = [value];
        else if (kind === 'category' && value) this._activeCategoryFilter = [value];
        else if (kind === 'tag' && value) this._activeTagFilter = [value];

        let logsScope = scopeOverride;
        if (!['work', 'personal', 'all'].includes(logsScope)) {
            const registry = this._projectRegistry || {};
            if (kind === 'project') {
                logsScope = (registry.projects || []).find(project => project.id === value)?.scope;
            } else if (kind === 'category') {
                logsScope = (registry.categories || []).find(category => category.name === value || category.id === value)?.scope;
            } else if (kind === 'tag') {
                const matchingSessions = (this._cachedSessions || []).filter(session =>
                    (session.tags || []).some(tag => (tag || '').toLowerCase() === String(value || '').toLowerCase()));
                const hasWork = matchingSessions.some(session => (session.scope || 'work') === 'work');
                const hasPersonal = matchingSessions.some(session => session.scope === 'personal');
                logsScope = hasWork && hasPersonal ? 'all' : (hasPersonal ? 'personal' : 'work');
            } else if (kind === 'customer') {
                // Customers are a work-only concept in the metadata model.
                logsScope = 'work';
            }
        }
        this._activeLogsScopeFilter = ['work', 'personal', 'all'].includes(logsScope) ? logsScope : 'all';
        if (getActivity() !== 'library') {
            this._suppressNextShowSessions = true;
            setActivity('library');
        }
        this._showView('overlay');
        await this._showSessions();
    }

    /** Jump from a Category row to the linked Minutes template setting. */
    async _jumpToTemplateSetting(templateId) {
        if (!templateId) return;
        if (this._currentViewedSession && !await this._resolveActiveSessionTextEdit()) return;
        await this._showSettingsScreen('tab-templates');
        await this._switchSettingsTemplatePreset(templateId);
    }

    // ─── Settings: Scope Tabs (Projects, Categories, Tags) ───

    _initSettingsScopeTabs() {
        // Projects scope tabs
        document.querySelectorAll('#projects-scope-tabs .folder-tab-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                this._projScopeFilter = btn.dataset.scope || '';
                this._renderSettingsProjectsTab();
            });
        });

        // Categories scope tabs
        document.querySelectorAll('#categories-scope-tabs .folder-tab-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                this._catScopeFilter = btn.dataset.scope || '';
                this._renderSettingsCategoriesTab();
            });
        });

        // Tags scope tabs
        document.querySelectorAll('#tags-scope-tabs .folder-tab-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                this._tagScopeFilter = btn.dataset.scope || '';
                this._renderSettingsTagsTab();
            });
        });
    }

    // ─── Settings: Templates Manager ─────────────────────────

    _initSettingsTemplatesTab() {
        document.getElementById('check-meeting-minutes-use-notes')?.addEventListener('change', async (event) => {
            const checkbox = event.currentTarget;
            const enabled = checkbox.checked;
            const previous = settingsManager.get().meeting_minutes_use_notes !== false;
            // Update the in-memory value immediately so any generation started now
            // uses the same source the user just selected.
            settingsManager.settings.meeting_minutes_use_notes = enabled;
            try {
                await settingsManager.save({ meeting_minutes_use_notes: enabled });
                this._showToast(
                    enabled
                        ? t('settings.template.useNotesEnabled')
                        : t('settings.template.useNotesDisabled'),
                    'success'
                );
            } catch (err) {
                settingsManager.settings.meeting_minutes_use_notes = previous;
                checkbox.checked = previous;
                this._showToast(t('settings.template.useNotesFailed', { error: err }), 'error');
            }
        });

        document.getElementById('btn-template-add')?.addEventListener('click', () => {
            this._addMeetingMinutesTemplate();
        });
        document.getElementById('btn-template-edit-save')?.addEventListener('click', () => this._toggleTemplateEditSave());
        document.getElementById('btn-template-cancel-edit')?.addEventListener('click', () => this._discardTemplateEdit());

        document.getElementById('templates-preset-bar')?.addEventListener('click', (event) => {
            const btn = event.target.closest('.templates-preset-btn');
            if (btn?.dataset.templateId) this._switchSettingsTemplatePreset(btn.dataset.templateId);
        });

        document.getElementById('template-name-input')?.addEventListener('input', (event) => {
            if (!this._templateEditing) return;
            const template = this._getMinutesTemplates().find(item => item.id === this._activeTemplateId);
            if (!template || template.id === 'standard') return;
            template.name = event.currentTarget.value;
            this._renderMinutesTemplateList();
            this._updateTemplateEditStatus();
        });

        document.getElementById('template-name-input')?.addEventListener('keydown', (event) => {
            if (event.key === 'Enter') {
                event.preventDefault();
                if (this._templateEditing) this._toggleTemplateEditSave();
            } else if (event.key === 'Escape' && this._templateEditing) {
                event.preventDefault();
                event.stopPropagation();
                this._resolveTemplateEdit();
            }
        });

        // Language subtabs (JA / VI / EN)
        document.querySelectorAll('#templates-lang-subtabs .templates-subtab').forEach(btn => {
            btn.addEventListener('click', () => {
                const lang = btn.dataset.lang;
                if (lang) {
                    this._switchSettingsTemplateLang(lang);
                }
            });
        });

        document.getElementById('btn-template-reset')?.addEventListener('click', () => {
            this._resetCurrentSettingsTemplate();
        });

        document.getElementById('btn-template-delete')?.addEventListener('click', async () => {
            await this._deleteMeetingMinutesTemplate();
        });
    }

    _defaultMinutesTemplateName(id) {
        const keys = {
            standard: 'settings.template.presetStandard',
            tech: 'settings.template.presetTech',
            one_on_one: 'settings.template.preset1on1',
            personal: 'settings.template.presetPersonal',
        };
        return t(keys[id] || 'settings.template.newName');
    }

    _buildLegacyMinutesTemplates(settings = settingsManager.get()) {
        const valueOr = (value, fallback) => typeof value === 'string' && value.trim() ? value : fallback;
        return [
            { id: 'standard', name: this._defaultMinutesTemplateName('standard'), translations: {
                vi: valueOr(settings.template_minutes_vi, DEFAULT_TEMPLATE_MINUTES_VI),
                ja: valueOr(settings.template_minutes_ja, DEFAULT_TEMPLATE_MINUTES_JA),
                en: valueOr(settings.template_minutes_en, DEFAULT_TEMPLATE_MINUTES_EN),
            } },
            { id: 'tech', name: this._defaultMinutesTemplateName('tech'), translations: {
                vi: valueOr(settings.template_minutes_tech_vi, PRESET_TEMPLATE_TECH_VI),
                ja: valueOr(settings.template_minutes_tech_ja, PRESET_TEMPLATE_TECH_JA),
                en: valueOr(settings.template_minutes_tech_en, PRESET_TEMPLATE_TECH_EN),
            } },
            { id: 'one_on_one', name: this._defaultMinutesTemplateName('one_on_one'), translations: {
                vi: valueOr(settings.template_minutes_1on1_vi, PRESET_TEMPLATE_1ON1_VI),
                ja: valueOr(settings.template_minutes_1on1_ja, PRESET_TEMPLATE_1ON1_JA),
                en: valueOr(settings.template_minutes_1on1_en, PRESET_TEMPLATE_1ON1_EN),
            } },
            { id: 'personal', name: this._defaultMinutesTemplateName('personal'), translations: {
                vi: valueOr(settings.template_minutes_personal_vi, PRESET_TEMPLATE_PERSONAL_VI),
                ja: valueOr(settings.template_minutes_personal_ja, PRESET_TEMPLATE_PERSONAL_JA),
                en: valueOr(settings.template_minutes_personal_en, PRESET_TEMPLATE_PERSONAL_EN),
            } },
        ];
    }

    _normalizeMinutesTemplates(templates) {
        if (!Array.isArray(templates)) return [];
        const legacyDefaultNames = {
            standard: ['standard', 'Tiêu chuẩn', '🤝 Tiêu chuẩn', '🤝 Tiêu chuẩn / Khách hàng', '🤝 Standard / Customer', '🤝 標準 / 顧客'],
            tech: ['technical', 'Kỹ thuật', '💻 Kỹ thuật', '💻 Kỹ thuật / Architecture', '💻 Technical / Architecture', '💻 技術 / アーキテクチャ'],
            one_on_one: ['1-on-1', '👥 1-on-1 / Đánh giá', '👥 1-on-1 / Review', '👥 1-on-1 / 評価'],
            personal: ['personal', 'Cá nhân', '👤 Cá nhân', '👤 Cá nhân / Tự học', '👤 Personal / Self-study', '👤 個人 / 学習'],
        };
        return templates
            .filter(template => template && typeof template.id === 'string' && template.id)
            .map(template => {
                const storedName = typeof template.name === 'string' ? template.name.trim() : '';
                const isOldDefaultName = legacyDefaultNames[template.id]?.includes(storedName);
                return {
                    id: template.id,
                    name: !storedName || isOldDefaultName
                        ? this._defaultMinutesTemplateName(template.id)
                        : storedName,
                    translations: template.translations && typeof template.translations === 'object'
                        ? { ...template.translations }
                        : {},
                    // Retain legacy Memo translations when present so older
                    // settings round-trip safely; the unified editor now uses
                    // `translations` for both Memo and Meeting Minutes.
                    ...(template.memo_translations && typeof template.memo_translations === 'object'
                        ? { memo_translations: { ...template.memo_translations } }
                        : {}),
                };
            });
    }

    _getActiveSettingsTemplateContent(template) {
        return template?.translations?.[this._activeTemplateLang] || '';
    }

    _saveActiveSettingsTemplateEditor() {
        if (!this._templateEditor) return;
        const template = this._getMinutesTemplates().find(item => item.id === this._activeTemplateId);
        if (!template) return;
        if (!template.translations) template.translations = {};
        template.translations[this._activeTemplateLang] = this._templateEditor.getContent();
    }

    _cloneMinutesTemplates(templates) {
        return templates.map(template => ({
            id: template.id,
            name: template.name,
            ...(template.memo_translations ? { memo_translations: { ...template.memo_translations } } : {}),
            translations: { ...(template.translations || {}) },
        }));
    }

    _getStoredMinutesTemplates() {
        const settings = settingsManager.get();
        const stored = this._normalizeMinutesTemplates(settings.meeting_minutes_templates);
        if (stored.some(template => template.id === 'standard')) return stored;
        return this._buildLegacyMinutesTemplates(settings);
    }

    _getMinutesTemplates() {
        if (!this._minutesTemplatesLoaded) {
            this._minutesTemplates = this._getStoredMinutesTemplates();
            this._minutesTemplatesLoaded = true;
        }
        return this._minutesTemplates;
    }

    _getMinutesTemplateLabel(templateId) {
        const template = this._getMinutesTemplates().find(item => item.id === templateId);
        return template?.name || this._defaultMinutesTemplateName('standard');
    }

    _renderMinutesTemplateList() {
        const list = document.getElementById('templates-preset-bar');
        if (!list) return;
        const categories = this._projectRegistry?.categories || [];
        list.innerHTML = this._getMinutesTemplates().map(template => {
            const assignmentCount = categories.filter(category => (category.template_id || 'standard') === template.id).length;
            return `<button type="button" class="templates-preset-btn ${template.id === this._activeTemplateId ? 'active' : ''}" data-template-id="${this._escAttr(template.id)}" aria-pressed="${template.id === this._activeTemplateId ? 'true' : 'false'}" title="${this._escAttr(t('settings.template.assignmentCount', { count: assignmentCount }))}">
              <span>${this._esc(template.name)}</span>
              <span class="minutes-template-count">${assignmentCount}</span>
            </button>`;
        }).join('');
    }

    _renderSettingsTemplatesTab() {
        const settings = settingsManager.get();
        if (!this._hasUserSwitchedTemplateLang) {
            const appLocale = normalizeLocale(settings.app_language);
            this._activeTemplateLang = ['ja', 'vi', 'en'].includes(appLocale) ? appLocale : 'en';
        }
        const templates = this._getMinutesTemplates();
        if (!templates.some(template => template.id === this._activeTemplateId)) this._activeTemplateId = 'standard';
        const useNotesCheckbox = document.getElementById('check-meeting-minutes-use-notes');
        if (useNotesCheckbox) useNotesCheckbox.checked = settings.meeting_minutes_use_notes !== false;
        const container = document.getElementById('template-codemirror-container');
        if (container && !this._templateEditor) {
            this._templateEditor = new NotesEditor();
            this._templateEditor.mount(container, {
                initialContent: this._getMinutesTemplates().find(item => item.id === this._activeTemplateId)?.translations?.[this._activeTemplateLang] || '',
                readOnly: true,
                placeholderText: t('settings.template.placeholderMinutes'),
                onChange: content => {
                    if (this._suppressTemplateAutosave || !this._templateEditing) return;
                    const template = this._getMinutesTemplates().find(item => item.id === this._activeTemplateId);
                    if (!template) return;
                    if (!template.translations) template.translations = {};
                    template.translations[this._activeTemplateLang] = content;
                    this._updateTemplateEditStatus();
                },
                onSave: () => this._templateEditing ? this._toggleTemplateEditSave() : false,
                onCancel: () => this._templateEditing ? this._resolveTemplateEdit() : false,
            });
        }
        this._updateSettingsTemplateUI();
    }

    async _switchSettingsTemplatePreset(templateId) {
        if (!this._getMinutesTemplates().some(template => template.id === templateId)) return;
        if (templateId === this._activeTemplateId) return;
        if (!await this._resolveTemplateEdit()) return;
        this._activeTemplateId = templateId;
        this._updateSettingsTemplateUI();
    }

    async _switchSettingsTemplateLang(lang) {
        if (lang === this._activeTemplateLang) return;
        if (!await this._resolveTemplateEdit()) return;
        this._hasUserSwitchedTemplateLang = true;
        this._activeTemplateLang = lang;
        this._updateSettingsTemplateUI();
    }

    _updateSettingsTemplateUI() {
        const template = this._getMinutesTemplates().find(item => item.id === this._activeTemplateId)
            || this._getMinutesTemplates().find(item => item.id === 'standard');
        if (!template) return;
        this._activeTemplateId = template.id;
        this._renderMinutesTemplateList();

        document.querySelectorAll('#templates-lang-subtabs .templates-subtab').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.lang === this._activeTemplateLang);
        });
        const nameInput = document.getElementById('template-name-input');
        const standard = template.id === 'standard';
        if (nameInput) {
            nameInput.value = template.name;
            nameInput.readOnly = !this._templateEditing || standard;
            nameInput.setAttribute('aria-readonly', String(!this._templateEditing || standard));
        }
        const standardBadge = document.getElementById('template-standard-badge');
        if (standardBadge) standardBadge.hidden = !standard;
        const deleteButton = document.getElementById('btn-template-delete');
        if (deleteButton) deleteButton.style.display = standard ? 'none' : '';
        const resetButton = document.getElementById('btn-template-reset');
        if (resetButton) {
            resetButton.textContent = standard ? t('settings.template.reset') : t('settings.template.resetToStandard');
            resetButton.title = standard ? t('settings.template.resetTitleMinutes') : t('settings.template.resetToStandard');
        }
        const hint = document.getElementById('template-editor-hint');
        if (hint) hint.innerHTML = t('settings.template.autoVarsMinutes');
        if (this._templateEditor) {
            this._suppressTemplateAutosave = true;
            this._templateEditor.setContent(this._getActiveSettingsTemplateContent(template));
            this._suppressTemplateAutosave = false;
            this._templateEditor.setReadOnly(!this._templateEditing);
        }
        const editButton = document.getElementById('btn-template-edit-save');
        if (editButton) {
            editButton.textContent = t(this._templateEditing ? 'textEdit.save' : 'textEdit.edit');
            editButton.dataset.i18n = this._templateEditing ? 'textEdit.save' : 'textEdit.edit';
            editButton.classList.toggle('btn-primary', this._templateEditing);
            editButton.classList.toggle('btn-secondary', !this._templateEditing);
        }
        const cancelButton = document.getElementById('btn-template-cancel-edit');
        if (cancelButton) cancelButton.hidden = !this._templateEditing;
    }

    _defaultMinutesTemplateContent(templateId, lang) {
        const defaults = {
            standard: { vi: DEFAULT_TEMPLATE_MINUTES_VI, ja: DEFAULT_TEMPLATE_MINUTES_JA, en: DEFAULT_TEMPLATE_MINUTES_EN },
            tech: { vi: PRESET_TEMPLATE_TECH_VI, ja: PRESET_TEMPLATE_TECH_JA, en: PRESET_TEMPLATE_TECH_EN },
            one_on_one: { vi: PRESET_TEMPLATE_1ON1_VI, ja: PRESET_TEMPLATE_1ON1_JA, en: PRESET_TEMPLATE_1ON1_EN },
            personal: { vi: PRESET_TEMPLATE_PERSONAL_VI, ja: PRESET_TEMPLATE_PERSONAL_JA, en: PRESET_TEMPLATE_PERSONAL_EN },
        };
        return defaults[templateId]?.[lang] || defaults.standard[lang] || DEFAULT_TEMPLATE_MINUTES_EN;
    }

    _resetCurrentSettingsTemplate() {
        const template = this._getMinutesTemplates().find(item => item.id === this._activeTemplateId);
        if (!template) return;
        if (!this._templateEditing) this._beginTemplateEdit();
        if (template.id === 'standard' || ['tech', 'one_on_one', 'personal'].includes(template.id)) {
            template.translations[this._activeTemplateLang] = this._defaultMinutesTemplateContent(template.id, this._activeTemplateLang);
        } else {
            const standard = this._getMinutesTemplates().find(item => item.id === 'standard');
            template.translations[this._activeTemplateLang] = standard?.translations?.[this._activeTemplateLang]
                || this._defaultMinutesTemplateContent('standard', this._activeTemplateLang);
        }
        this._updateSettingsTemplateUI();
        this._updateTemplateEditStatus();
        this._showToast(t('settings.template.resetMinutes'), 'info');
    }

    _setTemplateEditMode(editing) {
        this._templateEditing = editing;
        const template = this._getMinutesTemplates().find(item => item.id === this._activeTemplateId);
        const nameInput = document.getElementById('template-name-input');
        const editButton = document.getElementById('btn-template-edit-save');
        const cancelButton = document.getElementById('btn-template-cancel-edit');
        const standard = template?.id === 'standard';
        if (nameInput) {
            nameInput.readOnly = !editing || standard;
            nameInput.setAttribute('aria-readonly', String(!editing || standard));
        }
        this._templateEditor?.setReadOnly(!editing);
        if (editButton) {
            editButton.textContent = t(editing ? 'textEdit.save' : 'textEdit.edit');
            editButton.dataset.i18n = editing ? 'textEdit.save' : 'textEdit.edit';
            editButton.classList.toggle('btn-primary', editing);
            editButton.classList.toggle('btn-secondary', !editing);
            editButton.disabled = false;
        }
        if (cancelButton) cancelButton.hidden = !editing;
        if (cancelButton) cancelButton.disabled = false;
        if (!editing) this._templateEditBaseline = null;
    }

    _beginTemplateEdit() {
        if (this._templateEditing) return;
        const template = this._getMinutesTemplates().find(item => item.id === this._activeTemplateId);
        if (!template) return;
        this._templateEditBaseline = {
            id: template.id,
            lang: this._activeTemplateLang,
            name: template.name,
            content: this._templateEditor?.getContent() || '',
        };
        this._setTemplateEditMode(true);
        this._updateTemplateEditStatus();
        this._templateEditor?.focus();
    }

    _isTemplateEditDirty() {
        if (!this._templateEditing || !this._templateEditBaseline) return false;
        const template = this._getMinutesTemplates().find(item => item.id === this._activeTemplateId);
        const baseline = this._templateEditBaseline;
        return template?.name !== baseline.name || this._templateEditor?.getContent() !== baseline.content;
    }

    _updateTemplateEditStatus() {
        const status = document.getElementById('template-autosave-status');
        if (status) status.textContent = this._isTemplateEditDirty() ? t('textEdit.unsaved') : '';
    }

    async _toggleTemplateEditSave() {
        if (!this._templateEditing) {
            this._beginTemplateEdit();
            return true;
        }
        if (this._templateSaving) return false;
        this._templateSaving = true;
        const editButton = document.getElementById('btn-template-edit-save');
        const cancelButton = document.getElementById('btn-template-cancel-edit');
        const status = document.getElementById('template-autosave-status');
        if (editButton) editButton.disabled = true;
        if (cancelButton) cancelButton.disabled = true;
        if (status) status.textContent = t('textEdit.saving');
        const saved = await this._saveSettingsTemplates();
        this._templateSaving = false;
        if (!saved) {
            if (editButton) editButton.disabled = false;
            if (cancelButton) cancelButton.disabled = false;
            if (status && !status.textContent) status.textContent = t('textEdit.saveFailed');
            return false;
        }
        this._setTemplateEditMode(false);
        if (status) status.textContent = t('textEdit.saved');
        return true;
    }

    _discardTemplateEdit() {
        const baseline = this._templateEditBaseline;
        if (!baseline) return;
        const template = this._getMinutesTemplates().find(item => item.id === baseline.id);
        if (template) {
            template.name = baseline.name;
            template.translations ||= {};
            template.translations[baseline.lang] = baseline.content;
        }
        this._suppressTemplateAutosave = true;
        this._templateEditor?.setContent(baseline.content);
        this._suppressTemplateAutosave = false;
        this._setTemplateEditMode(false);
        this._updateSettingsTemplateUI();
        this._updateTemplateEditStatus();
    }

    async _resolveTemplateEdit() {
        if (this._templateSaving) return false;
        if (!this._templateEditing) return true;
        if (!this._isTemplateEditDirty()) {
            this._setTemplateEditMode(false);
            return true;
        }
        const choice = await this._promptConfirmDelete({
            title: t('textEdit.unsavedTitle'),
            message: t('textEdit.unsavedMessage'),
            confirmText: t('textEdit.save'),
            cancelText: t('textEdit.continue'),
            alternateText: t('textEdit.discard'),
            variant: 'primary',
            icon: '✏️',
        });
        if (choice === true) return this._toggleTemplateEditSave();
        if (choice === 'alternate') {
            this._discardTemplateEdit();
            return true;
        }
        return false;
    }

    _legacyMinutesTemplateSettings(templates) {
        const byId = Object.fromEntries(templates.map(template => [template.id, template]));
        const translation = (id, lang) => byId[id]?.translations?.[lang] || '';
        return {
            template_minutes_vi: translation('standard', 'vi'),
            template_minutes_ja: translation('standard', 'ja'),
            template_minutes_en: translation('standard', 'en'),
            template_minutes_tech_vi: translation('tech', 'vi'),
            template_minutes_tech_ja: translation('tech', 'ja'),
            template_minutes_tech_en: translation('tech', 'en'),
            template_minutes_1on1_vi: translation('one_on_one', 'vi'),
            template_minutes_1on1_ja: translation('one_on_one', 'ja'),
            template_minutes_1on1_en: translation('one_on_one', 'en'),
            template_minutes_personal_vi: translation('personal', 'vi'),
            template_minutes_personal_ja: translation('personal', 'ja'),
            template_minutes_personal_en: translation('personal', 'en'),
        };
    }

    async _addMeetingMinutesTemplate() {
        if (!await this._resolveTemplateEdit()) return;
        const templates = this._getMinutesTemplates();
        const standard = templates.find(template => template.id === 'standard');
        const id = globalThis.crypto?.randomUUID?.() || `minutes_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
        const baseName = t('settings.template.newName');
        let name = baseName;
        let suffix = 2;
        const existingNames = new Set(templates.map(item => item.name.trim().toLocaleLowerCase()));
        while (existingNames.has(name.toLocaleLowerCase())) name = `${baseName} ${suffix++}`;
        const template = {
            id,
            name,
            ...(standard?.memo_translations ? { memo_translations: { ...standard.memo_translations } } : {}),
            translations: {
                vi: standard?.translations?.vi || this._defaultMinutesTemplateContent('standard', 'vi'),
                ja: standard?.translations?.ja || this._defaultMinutesTemplateContent('standard', 'ja'),
                en: standard?.translations?.en || this._defaultMinutesTemplateContent('standard', 'en'),
            },
        };
        const nextTemplates = this._cloneMinutesTemplates([...templates, template]);
        try {
            await settingsManager.save({
                meeting_minutes_templates: nextTemplates,
                ...this._legacyMinutesTemplateSettings(nextTemplates),
            });
            this._minutesTemplates = nextTemplates;
            this._activeTemplateId = id;
            this._updateSettingsTemplateUI();
            this._syncLiveMinutesTemplateSelector();
            document.getElementById('template-name-input')?.select();
            this._showToast(t('settings.template.created'), 'success');
        } catch (err) {
            this._showToast(t('settings.template.saveFailed', { error: err }), 'error');
            this._updateSettingsTemplateUI();
        }
    }

    async _deleteMeetingMinutesTemplate() {
        if (!await this._resolveTemplateEdit()) return;
        const templates = this._getMinutesTemplates();
        const template = templates.find(item => item.id === this._activeTemplateId);
        if (!template || template.id === 'standard') return;
        const registry = await this._loadProjectRegistry();
        const affected = (registry.categories || []).filter(category => (category.template_id || 'standard') === template.id);
        const messageKey = affected.length
            ? 'settings.template.deleteConfirmInUse'
            : 'settings.template.deleteConfirmUnused';
        const agreed = await this._promptConfirmDelete({
            title: t('settings.template.deleteTitle'),
            message: t(messageKey, { name: template.name, count: affected.length }),
            confirmText: t('settings.template.delete'),
        });
        if (!agreed) return;

        const reassignedCategories = [];
        try {
            for (const category of affected) {
                await invoke('save_category', {
                    category: { ...category, template_id: 'standard' },
                });
                reassignedCategories.push(category);
            }
            const nextTemplates = this._cloneMinutesTemplates(
                templates.filter(item => item.id !== template.id)
            );
            await settingsManager.save({
                meeting_minutes_templates: nextTemplates,
                ...this._legacyMinutesTemplateSettings(nextTemplates),
            });
            this._minutesTemplates = nextTemplates;
            this._activeTemplateId = 'standard';
            if (this._catFilters.template_id === template.id) this._catFilters.template_id = '';
            await this._loadProjectRegistry();
            this._syncLiveMinutesTemplateSelector();
            this._updateSettingsTemplateUI();
            this._showToast(t('settings.template.deleted'), 'success');
            this._renderSettingsCategoriesTab();
        } catch (err) {
            const rollbackErrors = [];
            for (const category of reassignedCategories.reverse()) {
                try {
                    await invoke('save_category', { category });
                } catch (rollbackError) {
                    rollbackErrors.push(String(rollbackError));
                }
            }
            await this._loadProjectRegistry();
            this._renderMinutesTemplateList();
            const error = rollbackErrors.length ? `${err}; ${rollbackErrors.join('; ')}` : err;
            this._showToast(t('settings.template.deleteFailed', { error }), 'error');
        }
    }

    _setTemplateAutosaveStatus(key) {
        const status = document.getElementById('template-autosave-status');
        if (status) status.textContent = key ? t(key) : '';
    }

    async _saveSettingsTemplates({ quiet = false } = {}) {
        const templates = this._getMinutesTemplates();
        const template = templates.find(item => item.id === this._activeTemplateId);
        this._saveActiveSettingsTemplateEditor();
        const nameInput = document.getElementById('template-name-input');
        if (template && template.id !== 'standard') {
            const name = nameInput?.value.trim();
            if (!name) {
                this._setTemplateAutosaveStatus('settings.template.nameRequired');
                if (!quiet) {
                    this._showToast(t('settings.template.nameRequired'), 'error');
                    nameInput?.focus();
                }
                return false;
            }
            const duplicate = templates.some(item => item.id !== template.id && item.name.trim().toLocaleLowerCase() === name.toLocaleLowerCase());
            if (duplicate) {
                this._setTemplateAutosaveStatus('settings.template.nameDuplicate');
                if (!quiet) {
                    this._showToast(t('settings.template.nameDuplicate'), 'error');
                    nameInput?.focus();
                }
                return false;
            }
            template.name = name;
        }
        const snapshot = this._cloneMinutesTemplates(templates);
        const changes = {
            meeting_minutes_templates: snapshot,
            ...this._legacyMinutesTemplateSettings(snapshot),
            meeting_minutes_use_notes: document.getElementById('check-meeting-minutes-use-notes')?.checked !== false,
        };
        this._setTemplateAutosaveStatus('textEdit.saving');
        const persist = async () => settingsManager.save(changes);
        this._templateAutosaveQueue = this._templateAutosaveQueue
            .catch(() => {})
            .then(persist);
        try {
            await this._templateAutosaveQueue;
            this._syncLiveMinutesTemplateSelector();
            this._renderMinutesTemplateList();
            this._setTemplateAutosaveStatus('textEdit.saved');
            this._renderSettingsCategoriesTab();
            if (!quiet) this._showToast(t('settings.template.saved'), 'success');
            return true;
        } catch (err) {
            this._setTemplateAutosaveStatus('textEdit.saveFailed');
            if (!quiet) this._showToast(t('settings.template.saveFailed', { error: err }), 'error');
            return false;
        }
    }

    // ─── Settings Form ─────────────────────────────────────

    _populateSettingsForm() {
        try {
            const s = settingsManager.get();

            const sonioxKeyInput = document.getElementById('input-api-key');
            if (sonioxKeyInput) sonioxKeyInput.value = s.soniox_api_key || '';
        const openaiKeyInput = document.getElementById('input-openai-key');
        if (openaiKeyInput) openaiKeyInput.value = s.openai_api_key || '';
        const geminiKeyInput = document.getElementById('input-gemini-key');
        if (geminiKeyInput) geminiKeyInput.value = s.gemini_api_key || '';
        const qwenKeyInput = document.getElementById('input-qwen-key');
        if (qwenKeyInput) qwenKeyInput.value = s.qwen_api_key || '';
        const selectSrc = document.getElementById('select-source-lang');
        if (selectSrc) selectSrc.value = s.source_language || 'en';
        const selectTgt = document.getElementById('select-target-lang');
        if (selectTgt) selectTgt.value = s.target_language || 'ja';
        const selectTransMode = document.getElementById('select-translation-mode');
        if (selectTransMode) selectTransMode.value = s.translation_mode || 'gemini';
        this._updateTranscriptEngineUI(s.translation_mode || 'gemini');
        const selectTiming = document.getElementById('select-translation-timing');
        if (selectTiming) selectTiming.value = s.translation_timing || 'on_pause';
        const selectGeminiLiveMode = document.getElementById('select-gemini-live-translation-mode');
        if (selectGeminiLiveMode) {
            selectGeminiLiveMode.value = s.gemini_live_translation_mode === 'batch' ? 'batch' : 'direct';
        }
        const selectGeminiGroupedTextModel = document.getElementById('select-gemini-grouped-text-model');
        if (selectGeminiGroupedTextModel) {
            const groupedTextModel = ['gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-flash-latest'].includes(s.gemini_grouped_text_model)
                ? s.gemini_grouped_text_model
                : 'gemini-4-hydrogen';
            selectGeminiGroupedTextModel.value = groupedTextModel;
        }
        const glossary = s.gemini_live_glossary && typeof s.gemini_live_glossary === 'object'
            ? s.gemini_live_glossary
            : { enabled: false, entries: [] };
        const glossaryToggle = document.getElementById('check-gemini-live-glossary-enabled');
        if (glossaryToggle) glossaryToggle.checked = glossary.enabled === true;
        this._renderGeminiGlossaryEntries(Array.isArray(glossary.entries) ? glossary.entries : []);
        this._setGeminiGlossarySaveStatus('');
        const inactSelect = document.getElementById('select-inactivity-timeout');
        if (inactSelect) inactSelect.value = String(s.inactivity_timeout_min ?? 10);
        this._updateModeUI(s.translation_mode || 'gemini');
        this._refreshKeyStatus();

        // Translation type (one-way / two-way)
        const translationType = s.translation_type || 'one_way';
        const selectTransType = document.getElementById('select-translation-type');
        if (selectTransType) selectTransType.value = translationType;

        // Two-way language selects
        const selectLangA = document.getElementById('select-lang-a');
        if (selectLangA) selectLangA.value = s.language_a || 'en';
        const selectLangB = document.getElementById('select-lang-b');
        if (selectLangB) selectLangB.value = s.language_b || 'ja';

        // Strict language detection
        const checkStrict = document.getElementById('check-strict-lang');
        if (checkStrict) checkStrict.checked = s.language_hints_strict || false;

        // Endpoint delay
        const endpointDelay = s.endpoint_delay || 3000;
        const delaySlider = document.getElementById('range-endpoint-delay');
        if (delaySlider) delaySlider.value = endpointDelay;
        const delayValue = document.getElementById('endpoint-delay-value');
        if (delayValue) delayValue.textContent = `${(endpointDelay / 1000).toFixed(1)}s`;

        // Audio source radio
        const radioValue = s.audio_source || 'system';
        const radio = document.querySelector(`input[name="audio-source"][value="${radioValue}"]`);
        if (radio) radio.checked = true;

        // Display
        const menuFontFam = document.getElementById('select-menu-font-family');
        if (menuFontFam) menuFontFam.value = s.menu_font_family || 'system';

        const menuFontSize = document.getElementById('input-menu-font-size');
        if (menuFontSize) menuFontSize.value = s.menu_font_size || 12;

        const menuFontWeight = document.getElementById('select-menu-font-weight');
        if (menuFontWeight) menuFontWeight.value = s.menu_font_weight || 'medium';

        const tableFontFam = document.getElementById('select-table-font-family');
        if (tableFontFam) tableFontFam.value = s.table_font_family || 'system';

        const tableFontSize = document.getElementById('input-table-font-size');
        if (tableFontSize) tableFontSize.value = s.table_font_size || 13;

        const tableFontWeight = document.getElementById('select-table-font-weight');
        if (tableFontWeight) tableFontWeight.value = s.table_font_weight || 'medium';

        const noteFontInput = document.getElementById('input-note-font-size');
        if (noteFontInput) noteFontInput.value = s.note_font_size || 14;

        const noteFontFam = document.getElementById('select-note-font-family');
        if (noteFontFam) noteFontFam.value = s.note_font_family || 'system';

        const fontSizeInput = document.getElementById('input-font-size');
        if (fontSizeInput) fontSizeInput.value = s.font_size || 16;

        const fontColor = s.font_color || '#ffffff';
        const fontColorInput = document.getElementById('input-font-color');
        if (fontColorInput) fontColorInput.value = fontColor;
        const fontColorVal = document.getElementById('font-color-value');
        if (fontColorVal) fontColorVal.textContent = fontColor.toUpperCase();
        const fontFamSelect = document.getElementById('select-font-family');
        if (fontFamSelect) fontFamSelect.value = s.font_family || 'system';

        const maxLinesInput = document.getElementById('input-max-lines');
        if (maxLinesInput) maxLinesInput.value = s.max_lines || 5;

        const checkShowOrig = document.getElementById('check-show-original');
        if (checkShowOrig) checkShowOrig.checked = s.show_original !== false;

        const defLogsScopeSelect = document.getElementById('select-default-logs-scope');
        if (defLogsScopeSelect) defLogsScopeSelect.value = s.default_logs_scope || 'work';

        } catch (err) {
            console.error('[App] _populateSettingsForm error:', err);
        }
    }

    _debouncedAutoSave() {
        clearTimeout(this._autoSaveTimer);
        this._autoSaveTimer = setTimeout(() => {
            this._autoSaveSettingsFromForm();
        }, 300);
    }

    _readGeminiGlossaryDraft() {
        const rows = [...document.querySelectorAll('#gemini-live-glossary-entries .gemini-glossary-row')];
        return {
            enabled: document.getElementById('check-gemini-live-glossary-enabled')?.checked === true,
            entries: rows.map((row) => ({
                vi: row.querySelector('[data-glossary-lang="vi"]')?.value.trim() || '',
                ja: row.querySelector('[data-glossary-lang="ja"]')?.value.trim() || '',
            })),
        };
    }

    _renderGeminiGlossaryEntries(entries = []) {
        const container = document.getElementById('gemini-live-glossary-entries');
        if (!container) return;
        container.replaceChildren();

        const cleanEntries = entries
            .filter((entry) => entry && typeof entry === 'object')
            .map((entry) => ({ vi: String(entry.vi || ''), ja: String(entry.ja || '') }));
        if (!cleanEntries.length) {
            const empty = document.createElement('p');
            empty.className = 'hint';
            empty.textContent = t('settings.glossary.empty');
            container.append(empty);
            return;
        }

        const table = document.createElement('table');
        table.className = 'gemini-glossary-table';
        table.dataset.i18nAriaLabel = 'settings.glossary.title';
        table.setAttribute('aria-label', t('settings.glossary.title'));

        const head = document.createElement('thead');
        const headerRow = document.createElement('tr');
        [
            ['settings.glossary.vietnamese', t('settings.glossary.vietnamese')],
            ['settings.glossary.japanese', t('settings.glossary.japanese')],
        ].forEach(([key, label]) => {
            const header = document.createElement('th');
            header.scope = 'col';
            header.dataset.i18n = key;
            header.textContent = label;
            headerRow.append(header);
        });
        const actionsHeader = document.createElement('th');
        actionsHeader.className = 'gemini-glossary-actions-header';
        actionsHeader.setAttribute('aria-hidden', 'true');
        headerRow.append(actionsHeader);
        head.append(headerRow);

        const body = document.createElement('tbody');

        cleanEntries.forEach((entry, index) => {
            const row = document.createElement('tr');
            row.className = 'gemini-glossary-row';

            const vietnamese = document.createElement('input');
            vietnamese.type = 'text';
            vietnamese.autocomplete = 'off';
            vietnamese.maxLength = 120;
            vietnamese.className = 'input-field';
            vietnamese.dataset.glossaryLang = 'vi';
            vietnamese.dataset.i18nPlaceholder = 'settings.glossary.vietnamese';
            vietnamese.dataset.i18nAriaLabel = 'settings.glossary.vietnamese';
            vietnamese.value = entry.vi;
            vietnamese.placeholder = t('settings.glossary.vietnamese');
            vietnamese.setAttribute('aria-label', t('settings.glossary.vietnamese'));

            const japanese = document.createElement('input');
            japanese.type = 'text';
            japanese.autocomplete = 'off';
            japanese.maxLength = 120;
            japanese.className = 'input-field';
            japanese.dataset.glossaryLang = 'ja';
            japanese.dataset.i18nPlaceholder = 'settings.glossary.japanese';
            japanese.dataset.i18nAriaLabel = 'settings.glossary.japanese';
            japanese.value = entry.ja;
            japanese.placeholder = t('settings.glossary.japanese');
            japanese.setAttribute('aria-label', t('settings.glossary.japanese'));

            const vietnameseCell = document.createElement('td');
            vietnameseCell.append(vietnamese);
            const japaneseCell = document.createElement('td');
            japaneseCell.append(japanese);

            const remove = document.createElement('button');
            remove.type = 'button';
            remove.className = 'btn-secondary small';
            remove.dataset.glossaryRemove = String(index);
            remove.textContent = '×';
            remove.title = t('settings.glossary.remove');
            remove.setAttribute('aria-label', t('settings.glossary.remove'));

            const removeCell = document.createElement('td');
            removeCell.className = 'gemini-glossary-remove-cell';
            removeCell.append(remove);

            row.append(vietnameseCell, japaneseCell, removeCell);
            body.append(row);
        });

        table.append(head, body);
        container.append(table);
    }

    _setGeminiGlossarySaveStatus(message, isError = false) {
        const status = document.getElementById('gemini-glossary-save-status');
        if (!status) return;
        status.textContent = message;
        status.classList.toggle('hint-warning', isError);
    }

    _scheduleGeminiGlossaryAutoSave(delay = 400) {
        clearTimeout(this._geminiGlossaryAutoSaveTimer);
        const revision = (this._geminiGlossaryDraftRevision || 0) + 1;
        this._geminiGlossaryDraftRevision = revision;
        this._setGeminiGlossarySaveStatus(t('settings.glossary.saving'));
        this._geminiGlossaryAutoSaveTimer = setTimeout(() => {
            const previousSave = this._geminiGlossarySaveQueue || Promise.resolve();
            this._geminiGlossarySaveQueue = previousSave
                .catch(() => {})
                .then(() => this._autoSaveGeminiGlossaryFromForm(revision));
        }, delay);
    }

    async _autoSaveGeminiGlossaryFromForm(revision) {
        const draft = this._readGeminiGlossaryDraft();
        const entries = [];
        const rowIndexesByVietnamese = new Map();
        const rowIndexesByJapanese = new Map();
        const conflicts = new Set();
        const seenPairs = new Set();

        draft.entries.forEach((entry, index) => {
            const vi = entry.vi.trim();
            const ja = entry.ja.trim();
            if (!vi && !ja) return;
            const viKey = vi.normalize('NFKC').toLocaleLowerCase('vi-VN');
            const jaKey = ja.normalize('NFKC').toLocaleLowerCase('ja-JP');
            const pairKey = `${viKey}\u001f${jaKey}`;

            if (vi && ja) {
                if (rowIndexesByVietnamese.has(viKey) && rowIndexesByVietnamese.get(viKey).jaKey !== jaKey) {
                    conflicts.add(index);
                    conflicts.add(rowIndexesByVietnamese.get(viKey).index);
                }
                if (rowIndexesByJapanese.has(jaKey) && rowIndexesByJapanese.get(jaKey).viKey !== viKey) {
                    conflicts.add(index);
                    conflicts.add(rowIndexesByJapanese.get(jaKey).index);
                }
                rowIndexesByVietnamese.set(viKey, { jaKey, index });
                rowIndexesByJapanese.set(jaKey, { viKey, index });
            }

            if (!seenPairs.has(pairKey)) {
                seenPairs.add(pairKey);
                entries.push({ vi, ja });
            }
        });

        const rows = [...document.querySelectorAll('#gemini-live-glossary-entries .gemini-glossary-row')];
        rows.forEach((row, index) => {
            const invalid = conflicts.has(index);
            row.querySelectorAll('input').forEach((input) => {
                if (invalid) input.setAttribute('aria-invalid', 'true');
                else input.removeAttribute('aria-invalid');
            });
        });
        if (conflicts.size) {
            if (revision === this._geminiGlossaryDraftRevision) {
                this._setGeminiGlossarySaveStatus(t('settings.glossary.conflict'), true);
            }
            return;
        }

        try {
            await settingsManager.save({
                gemini_live_glossary: {
                    enabled: draft.enabled,
                    entries,
                },
            });
            if (revision === this._geminiGlossaryDraftRevision) {
                this._setGeminiGlossarySaveStatus(t('settings.glossary.saved'));
            }
        } catch (error) {
            console.error('[Gemini glossary] Save failed:', error);
            if (revision === this._geminiGlossaryDraftRevision) {
                this._setGeminiGlossarySaveStatus(t('settings.glossary.saveFailed'), true);
            }
        }
    }

    async _autoSaveSettingsFromForm() {
        const settings = {
            app_language: normalizeLocale(document.getElementById('select-app-language')?.value || settingsManager.get().app_language),
            soniox_api_key: document.getElementById('input-api-key')?.value.trim() || '',
            openai_api_key: document.getElementById('input-openai-key')?.value.trim() || '',
            gemini_api_key: document.getElementById('input-gemini-key')?.value.trim() || '',
            // Direct Live Translate is fixed; grouped text translation has a
            // separate user-selectable model preference below.
            gemini_model: 'auto',
            gemini_grouped_text_model: document.getElementById('select-gemini-grouped-text-model')?.value
                || settingsManager.get().gemini_grouped_text_model
                || 'gemini-4-hydrogen',
            gemini_live_translation_mode: document.getElementById('select-gemini-live-translation-mode')?.value === 'batch'
                ? 'batch'
                : 'direct',
            qwen_api_key: document.getElementById('input-qwen-key')?.value.trim() || '',
            source_language: document.getElementById('quick-select-source-lang')?.value || settingsManager.get().source_language || 'en',
            target_language: document.getElementById('quick-select-target-lang')?.value || settingsManager.get().target_language || 'ja',
            translation_mode: document.getElementById('select-translation-mode')?.value || 'gemini',
            transcript_engine: settingsManager.get().transcript_engine || 'gemini_live_translate',
            translation_timing: document.getElementById('select-translation-timing')?.value || settingsManager.get().translation_timing || 'on_pause',
            inactivity_timeout_min: parseInt(document.getElementById('select-inactivity-timeout')?.value || '10', 10),
            translation_type: 'one_way',
            language_a: 'en',
            language_b: 'ja',
            language_hints_strict: document.getElementById('check-strict-lang')?.checked || false,
            endpoint_delay: parseInt(document.getElementById('range-endpoint-delay')?.value || settingsManager.get().endpoint_delay || 3000),
            audio_source: document.querySelector('input[name="audio-source"]:checked')?.value || 'system',
            overlay_opacity: settingsManager.get().overlay_opacity ?? 0.85,
            font_size: parseInt(document.getElementById('input-font-size')?.value || 16),
            note_font_size: parseInt(document.getElementById('input-note-font-size')?.value || 14),
            note_font_family: document.getElementById('select-note-font-family')?.value || 'system',
            menu_font_family: document.getElementById('select-menu-font-family')?.value || 'system',
            menu_font_size: parseInt(document.getElementById('input-menu-font-size')?.value || 12),
            menu_font_weight: document.getElementById('select-menu-font-weight')?.value || 'medium',
            table_font_family: document.getElementById('select-table-font-family')?.value || 'system',
            table_font_size: parseInt(document.getElementById('input-table-font-size')?.value || 13),
            table_font_weight: document.getElementById('select-table-font-weight')?.value || 'medium',
            font_color: document.getElementById('input-font-color')?.value || '#ffffff',
            font_family: document.getElementById('select-font-family')?.value || 'system',
            max_lines: parseInt(document.getElementById('input-max-lines')?.value || 5),
            show_original: document.getElementById('check-show-original')?.checked !== false,
            default_logs_scope: document.getElementById('select-default-logs-scope')?.value || 'work',
        };

        try {
            await settingsManager.save(settings);
            this._applySettings(settings);
        } catch (err) {
            console.error('Auto-save settings error:', err);
        }
    }

    async _saveSettingsFromForm() {
        await this._autoSaveSettingsFromForm();
        this._showToast(t('settings.saved'), 'success');
        this._showView('overlay');
    }

    // ─── Apply Settings ────────────────────────────────────

    _applySettings(settings) {
        const appLocale = normalizeLocale(settings.app_language);
        applyLocale(appLocale);
        this.notificationCenter?.render();
        this._updateStartButton();
        const appLanguageSelect = document.getElementById('select-app-language');
        if (appLanguageSelect && appLanguageSelect.value !== appLocale) {
            appLanguageSelect.value = appLocale;
        }

        // Update menu & UI font settings
        const menuFamilies = {
            system: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
            inter: "'Inter', -apple-system, BlinkMacSystemFont, sans-serif",
            roboto: "'Roboto', 'Google Sans', -apple-system, sans-serif",
            segoe: "'Segoe UI', -apple-system, BlinkMacSystemFont, sans-serif",
            arial: "Arial, -apple-system, sans-serif",
            monospace: "ui-monospace, SFMono-Regular, Menlo, monospace",
        };
        const noteFamilies = {
            system: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
            inter: "'Inter', -apple-system, BlinkMacSystemFont, sans-serif",
            roboto: "'Roboto', -apple-system, sans-serif",
            arial: "Arial, -apple-system, sans-serif",
            georgia: "Georgia, serif",
            monospace: "ui-monospace, SFMono-Regular, Menlo, monospace",
        };
        const weightMap = {
            normal: '400',
            medium: '500',
            semibold: '700',
        };

        const boldWeightMap = {
            normal: '600',
            medium: '700',
            semibold: '800',
        };

        const menuFontFam = menuFamilies[settings.menu_font_family] || menuFamilies.system;
        const menuFontSize = settings.menu_font_size || 12;
        const menuFontWeight = weightMap[settings.menu_font_weight] || '500';
        const menuFontWeightBold = boldWeightMap[settings.menu_font_weight] || '700';
        const noteFontFam = noteFamilies[settings.note_font_family] || noteFamilies.system;

        const tableFontFam = menuFamilies[settings.table_font_family] || menuFamilies.system;
        const tableFontSize = settings.table_font_size || 13;
        const tableFontWeight = weightMap[settings.table_font_weight] || '500';
        const tableFontWeightBold = boldWeightMap[settings.table_font_weight] || '700';
        const tableTitleWeight = boldWeightMap[settings.table_font_weight] || '700';

        document.documentElement.style.setProperty('--menu-font-family', menuFontFam);
        document.documentElement.style.setProperty('--menu-font-size', `${menuFontSize}px`);
        document.documentElement.style.setProperty('--menu-font-weight', menuFontWeight);
        document.documentElement.style.setProperty('--menu-font-weight-bold', menuFontWeightBold);
        document.documentElement.style.setProperty('--note-font-family', noteFontFam);
        document.documentElement.style.setProperty('--table-font-family', tableFontFam);
        document.documentElement.style.setProperty('--table-font-size', `${tableFontSize}px`);
        document.documentElement.style.setProperty('--table-font-weight', tableFontWeight);
        document.documentElement.style.setProperty('--table-font-weight-bold', tableFontWeightBold);
        document.documentElement.style.setProperty('--table-title-weight', tableTitleWeight);

        // Update note editor font size
        const noteFontSize = settings.note_font_size || 14;
        document.documentElement.style.setProperty('--note-font-size', `${noteFontSize}px`);

        // Update transcript font variables
        const transcriptFamilies = {
            system: "system-ui, -apple-system, BlinkMacSystemFont, sans-serif",
            inter: "'Inter', -apple-system, BlinkMacSystemFont, sans-serif",
            arial: "Arial, -apple-system, sans-serif",
            georgia: "Georgia, serif",
            monospace: "ui-monospace, SFMono-Regular, Menlo, monospace",
        };
        const transcriptFontFam = transcriptFamilies[settings.font_family] || transcriptFamilies.system;
        const transcriptFontSize = settings.font_size || 16;
        const transcriptFontColor = settings.font_color || '#ffffff';

        document.documentElement.style.setProperty('--transcript-font-family', transcriptFontFam);
        document.documentElement.style.setProperty('--transcript-font-size', `${transcriptFontSize}px`);
        document.documentElement.style.setProperty('--transcript-font-color', transcriptFontColor);

        // Live status row: language pair display
        const langEl = document.getElementById('live-lang');
        if (langEl) {
            const srcName = this._getQuickLangName(settings.source_language || 'vi');
            const tgtName = this._getQuickLangName(settings.target_language || 'none');
            langEl.textContent = `${srcName} → ${tgtName}`;
        }

        // Update transcript UI
        const viewMode = settings.view_mode || 'dual';
        if (this.transcriptUI) {
            this.transcriptUI.configure({
                maxLines: settings.max_lines || 5,
                showOriginal: settings.show_original !== false,
                fontSize: settings.font_size || 16,
                fontColor: settings.font_color || '#ffffff',
                fontFamily: settings.font_family || 'system',
                viewMode: viewMode,
                targetLanguage: settings.target_language || 'ja',
            });
        }
        this._setViewMode(viewMode);

        // Keep translationMode and mode UI synced with settings
        if (settings.translation_mode) {
            this.translationMode = settings.translation_mode;
            const selectMode = document.getElementById('select-translation-mode');
            if (selectMode && selectMode.value !== settings.translation_mode) {
                selectMode.value = settings.translation_mode;
            }
            this._updateModeUI(settings.translation_mode);
        }

        this._updateTranscriptEngineUI(settings.translation_mode || 'gemini');

        // Update quick language and timing in toolbar
        const quickSrc = document.getElementById('quick-select-source-lang');
        const quickTgt = document.getElementById('quick-select-target-lang');
        if (quickSrc) {
            const validSrcs = ['auto', 'vi', 'ja', 'en'];
            quickSrc.value = validSrcs.includes(settings.source_language) ? settings.source_language : 'auto';
        }
        if (quickTgt) {
            const validTgts = ['vi', 'ja', 'en', 'none'];
            quickTgt.value = validTgts.includes(settings.target_language) ? settings.target_language : 'none';
        }
        const timing = settings.translation_timing || 'on_pause';
        const timingSel = document.getElementById('select-translation-timing');
        if (timingSel) timingSel.value = timing;

        // Update current source button states
        this.currentSource = settings.audio_source || 'system';
        this._updateSourceButtons();

        if (settings.default_logs_scope) {
            this._activeLogsScopeFilter = settings.default_logs_scope;
        }
    }

    _escAttr(str) {
        return String(str ?? '').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }

    _esc(str) {
        return String(str ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;');
    }

    _initShellAndMenus() {
        initShell();
        document.addEventListener('activity-changed', (e) => this._onActivityChanged(e.detail));
        const sheet = document.getElementById('shortcut-sheet');
        const toggleSheet = (show) => {
            if (sheet) sheet.style.display = show ? '' : 'none';
            const shortcutKey = document.getElementById('memo-shortcut-key');
            if (shortcutKey) shortcutKey.textContent = this._getMemoShortcutLabel();
        };
        document.getElementById('btn-shortcuts')?.addEventListener('click', () => toggleSheet(true));
        sheet?.addEventListener('click', (e) => { if (e.target === sheet) toggleSheet(false); });
        this._toggleShortcutSheet = toggleSheet;
    }

    async _onActivityChanged({ activity, previous }) {
        if (this._suppressNextShowSessions) {
            this._suppressNextShowSessions = false;
            return;
        }
        const viewer = document.getElementById('session-viewer');
        const viewerVisible = viewer?.style.display !== 'none';
        if (previous === 'library' && activity !== 'library' && viewerVisible
            && !await this._resolveActiveSessionTextEdit()) {
            this._suppressNextShowSessions = true;
            setActivity('library');
            return;
        }
        if (activity === 'library') {
            if (previous === activity) {
                if (viewerVisible) {
                    this._returnToSessionList({ returnToSearch: false });
                }
                return;
            }
            if (viewerVisible && !await this._resolveActiveSessionTextEdit()) return;
            this._showSessions();
        }
    }

    async _returnToSessionList({ returnToSearch = this._sessionReturnToSearch } = {}) {
        if (!await this._resolveActiveSessionTextEdit()) return false;
        await this._flushNotesAutosave();
        this._exitSessionEditMode();
        if (returnToSearch && this._sessionReturnToSearch) {
            this._returnToSessionSearch();
            return;
        }
        document.getElementById('sessions-list-panel').style.display = '';
        document.getElementById('session-viewer').style.display = 'none';
        this._showSessions();
        return true;
    }

    // ─── Source Control ────────────────────────────────────

    _setSource(source) {
        const wasRunning = this.isRunning;
        const labels = { system: 'System Audio', microphone: 'Microphone', both: 'System + Mic' };
        const label = labels[source] || source;
        // Persist so subsequent settings notifications don't reset us back.
        settingsManager.save({ audio_source: source });

        if (wasRunning) {
            this.pause().then(() => {
                this.currentSource = source;
                this._updateSourceButtons();
                this._showToast(`Switched to ${label}`, 'success');
                this.start();
            });
        } else {
            this.currentSource = source;
            this._updateSourceButtons();
            this._showToast(`Source: ${label}`, 'success');
        }
    }

    _updateSourceButtons() {
        const sel = document.getElementById('select-audio-source');
        if (sel) sel.value = this.currentSource;
        const radio = document.querySelector(`input[name="audio-source"][value="${this.currentSource}"]`);
        if (radio) radio.checked = true;
    }

    // ─── Engine picker (Standard vs OpenAI) ──────────────────
    // OpenAI Realtime is structurally different (text+voice fused, no two-way,
    // no custom TTS), so we surface the choice as a top-level decision rather
    // than burying it in Settings. "Standard" represents the Soniox/Local pair
    // — they share the same UX shape (text-only, optional TTS, two-way, etc.).

    _engineClassFromMode(mode) {
        if (mode === 'openai') return 'openai';
        if (mode === 'gemini') return 'gemini';
        if (mode === 'qwen') return 'qwen';
        return 'standard';
    }

    _selectEngineClass(klass) {
        const settings = settingsManager.get();
        const currentMode = settings.translation_mode || 'soniox';
        let nextMode = currentMode;
        if (klass === 'openai') {
            nextMode = 'openai';
        } else if (klass === 'gemini') {
            nextMode = 'gemini';
        } else if (klass === 'qwen') {
            nextMode = 'qwen';
        } else if (klass === 'standard') {
            // Stay on whatever standard sub-engine was configured before, or
            // default to soniox if previously a cloud realtime engine.
            nextMode = (currentMode === 'soniox' || currentMode === 'local')
                ? currentMode : 'soniox';
        }

        this.translationMode = nextMode;
        settingsManager.save({ translation_mode: nextMode });
        const select = document.getElementById('select-translation-mode');
        if (select) select.value = nextMode;
        this._updateModeUI(nextMode);

        if (this.isRunning) {
            this._hotSwapToEngine(nextMode);
        }
    }

    _resetInactivityTimer() {
        if (!this.isRunning || this.isPaused) {
            this._clearInactivityTimer();
            return;
        }
        const s = settingsManager.get();
        const timeoutMin = Number(s.inactivity_timeout_min ?? 10);
        if (timeoutMin <= 0) {
            this._clearInactivityTimer();
            return;
        }
        this._clearInactivityTimer();
        this._inactivityTimer = setTimeout(async () => {
            if (this.isRunning && !this.isPaused) {
                console.log(`[App] Auto-pausing due to ${timeoutMin}min of silence`);
                await this.pause();
                this._showToast(`⏱️ Automatically paused because no sound was detected for ${timeoutMin} minutes`, 'info');
            }
        }, timeoutMin * 60 * 1000);
    }

    _clearInactivityTimer() {
        if (this._inactivityTimer) {
            clearTimeout(this._inactivityTimer);
            this._inactivityTimer = null;
        }
    }

    _updatePillState(mode) {
        const klass = this._engineClassFromMode(mode);
        document.querySelectorAll('#engine-pill .engine-pill-btn').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.engineClass === klass);
        });
    }

    _setEnginePillLocked(locked) {
        const pill = document.getElementById('engine-pill');
        if (!pill) return;
        pill.dataset.locked = locked ? 'true' : 'false';
    }

    _showEnginePicker() {}
    _hideEnginePicker() {}
    _maybeShowEnginePicker() {}

    _updateModeUI(mode) {
        const isSoniox = mode === 'soniox';
        const isLocal = mode === 'local';
        const isOpenAi = mode === 'openai';
        const isGemini = mode === 'gemini';
        const isQwen = mode === 'qwen';
        // Cloud-realtime engines that share the OpenAI-style audio toggle,
        // mic-only capture, and dual-panel routing. Used in place of bare
        // `isOpenAi` checks below so Gemini and Qwen inherit the same UI shape.
        const isCloudRealtime = isOpenAi || isGemini || isQwen;
        this._updatePillState(mode);

        // Single dynamic hint line per engine (mobile parity). Only #hint-mode-soniox
        // stays visible as the live container; the other hint nodes are kept hidden
        // so existing IDs remain wired but don't clutter the panel.
        const hintSoniox = document.getElementById('hint-mode-soniox');
        const hintLocal = document.getElementById('hint-mode-local');
        const hintOpenAi = document.getElementById('hint-mode-openai');
        const hintGemini = document.getElementById('hint-mode-gemini');
        const hintQwen = document.getElementById('hint-mode-qwen');
        const ENGINE_HINTS = {
            soniox: t('settings.engine.sonioxHint'),
            local: t('settings.engine.localHint'),
            openai: t('settings.engine.openaiHint'),
            gemini: t('settings.engine.geminiHint'),
            qwen: t('settings.engine.qwenHint'),
        };
        if (hintSoniox) {
            hintSoniox.textContent = ENGINE_HINTS[mode] || '';
            hintSoniox.style.display = '';
        }
        // Highlight a warning when the picked engine can't run yet — either
        // Local MLX on unsupported hardware, or a cloud engine missing its key.
        // The option stays selectable (Hiếu's ask): the user needs to pick it
        // to add the key; start() blocks launch until the requirement is met.
        const s = settingsManager.get();
        const localUnsupported = isLocal && !this.isAppleSilicon;
        const missingKey =
            (isSoniox && !(s.soniox_api_key || '').trim()) ? 'Soniox' :
            (isOpenAi && !(s.openai_api_key || '').trim()) ? 'OpenAI Realtime' :
            (isGemini && !(s.gemini_api_key || '').trim()) ? 'Gemini' :
            (isQwen && !(s.qwen_api_key || '').trim()) ? 'Qwen' : null;
        if (hintSoniox) {
            const warn = localUnsupported || !!missingKey;
            hintSoniox.classList.toggle('hint-warning', warn);
            if (localUnsupported) {
                hintSoniox.textContent = this._platformOs === 'macos'
                    ? t('settings.engine.mlxChipWarningMac')
                    : t('settings.engine.mlxChipWarningOther');
            } else if (missingKey) {
                hintSoniox.textContent = t('settings.engine.missingKeyWarning', { name: missingKey });
            }
        }
        if (hintLocal) hintLocal.style.display = 'none';
        if (hintOpenAi) hintOpenAi.style.display = 'none';
        if (hintGemini) hintGemini.style.display = 'none';
        if (hintQwen) hintQwen.style.display = 'none';

        const costWarning = document.getElementById('openai-cost-warning');
        if (costWarning) costWarning.style.display = isOpenAi ? '' : 'none';

        // Mobile-parity: show only the key section for the active engine.
        // Local hides them all (no key needed).
        const sectionApiKey = document.getElementById('section-api-key');
        const sectionOpenAiKey = document.getElementById('section-openai-key');
        const sectionGeminiKey = document.getElementById('section-gemini-key');
        const sectionGeminiLiveMode = document.getElementById('section-gemini-live-mode');
        const sectionSonioxTiming = document.getElementById('section-soniox-translation-timing');
        const sectionQwenKey = document.getElementById('section-qwen-key');
        if (sectionApiKey) sectionApiKey.style.display = isSoniox ? '' : 'none';
        if (sectionOpenAiKey) sectionOpenAiKey.style.display = isOpenAi ? '' : 'none';
        if (sectionGeminiKey) sectionGeminiKey.style.display = isGemini ? '' : 'none';
        if (sectionGeminiLiveMode) sectionGeminiLiveMode.style.display = isGemini ? '' : 'none';
        const isGeminiGroupedMode = document.getElementById('select-gemini-live-translation-mode')?.value === 'batch';
        const directModel = document.getElementById('gemini-live-direct-model');
        const groupedModel = document.getElementById('gemini-live-grouped-model');
        if (directModel) directModel.style.display = isGemini && !isGeminiGroupedMode ? '' : 'none';
        if (groupedModel) groupedModel.style.display = isGemini && isGeminiGroupedMode ? '' : 'none';
        const glossaryPanel = document.getElementById('gemini-live-glossary-panel');
        if (glossaryPanel) {
            glossaryPanel.style.display = isGemini ? '' : 'none';
        }
        if (sectionSonioxTiming) sectionSonioxTiming.style.display = isSoniox ? '' : 'none';
        if (sectionQwenKey) sectionQwenKey.style.display = isQwen ? '' : 'none';

        const sectionStrictLang = document.getElementById('section-strict-lang');
        if (sectionStrictLang) sectionStrictLang.style.display = isSoniox ? '' : 'none';
        const sectionEndpointDelay = document.getElementById('section-endpoint-delay');
        if (sectionEndpointDelay) sectionEndpointDelay.style.display = isSoniox ? '' : 'none';

        // Two-way mode incompatible with realtime translation engines — force
        // one-way + disable the option for any cloud-realtime mode.
        const typeSelect = document.getElementById('select-translation-type');
        if (typeSelect) {
            const twoWayOpt = typeSelect.querySelector('option[value="two_way"]');
            if (twoWayOpt) twoWayOpt.disabled = isCloudRealtime;
            if (isCloudRealtime && typeSelect.value === 'two_way') {
                typeSelect.value = 'one_way';
                this._updateTranslationTypeUI?.('one_way');
            }
        }

        const btnOpenAiAudio = document.getElementById('btn-openai-audio');
        if (btnOpenAiAudio) btnOpenAiAudio.style.display = 'none';

        // Restrict target language list to 13 OpenAI-supported in openai mode.
        // Qwen LiveTranslate Flash has its own 60-language list (mirrors mobile
        // v0.4.3); Qwen also hides Auto on the source picker because the model
        // rejects "auto" on real mic input.
        this._refreshTargetLangList(mode);
        this._refreshSourceLangList(mode);
        this._updateTranscriptEngineUI(mode);
    }

    _updateTranscriptEngineUI(engine) {
        const hint = document.getElementById('hint-transcript-engine');
        if (!hint) return;
        const settings = settingsManager.get();
        const mode = ['gemini', 'openai', 'soniox', 'qwen', 'local'].includes(engine)
            ? engine
            : (settings.translation_mode || this.translationMode || 'gemini');
        const isLocal = mode === 'local';
        const { apiKey, providerLabel } = this._getRetranscriptionProvider(mode, settings);
        const missingKey = !isLocal && !apiKey;
        const localUnavailable = isLocal && (!this.isAppleSilicon || !this._isLocalMlxReady);

        if (localUnavailable) {
            hint.textContent = t('settings.engine.transcriptLocalUnsupported');
        } else {
            hint.textContent = t('settings.engine.transcriptFollowsTranslation', { engine: providerLabel });
            if (!isLocal) hint.textContent += ` ${t('settings.engine.transcriptCloudNotice')}`;
            if (missingKey) {
                hint.textContent += ` ${t('settings.engine.missingKeyWarning', { name: providerLabel })}`;
            }
        }
        hint.classList.toggle('hint-warning', localUnavailable || missingKey);
    }

    _getRetranscriptionProvider(mode = settingsManager.get().translation_mode, settings = settingsManager.get()) {
        const inputIds = {
            gemini: 'input-gemini-key',
            openai: 'input-openai-key',
            soniox: 'input-api-key',
            qwen: 'input-qwen-key',
        };
        const candidateEngine = ['gemini', 'openai', 'soniox', 'qwen', 'local'].includes(mode)
            ? mode
            : 'gemini';
        const input = inputIds[candidateEngine]
            ? document.getElementById(inputIds[candidateEngine])
            : null;
        const isSettingsActive = Boolean(document.getElementById('settings-view')?.classList.contains('active'));
        const { translationEngine, apiKey } = resolveRetranscriptionApiKey({
            mode: candidateEngine,
            settings,
            inputValue: input ? input.value : undefined,
            isSettingsActive,
        });
        return {
            translationEngine,
            apiKey,
            providerLabel: t(`settings.engine.${translationEngine}`),
        };
    }

    _refreshTargetLangList(mode) {
        const select = document.getElementById('select-target-lang');
        if (!select) return;
        const OPENAI_LANGS = [
            ['en','English'], ['es','Spanish'], ['pt','Portuguese'], ['fr','French'],
            ['de','German'], ['it','Italian'], ['ru','Russian'], ['hi','Hindi'],
            ['id','Indonesian'], ['vi','Vietnamese'], ['ja','Japanese'],
            ['ko','Korean'], ['zh','Chinese'],
        ];
        const current = select.value;
        if (mode === 'openai') {
            if (!this._fullTargetLangHTML) this._fullTargetLangHTML = select.innerHTML;
            select.innerHTML = OPENAI_LANGS
                .map(([c, n]) => `<option value="${c}">${n}</option>`).join('');
            select.value = OPENAI_LANGS.some(([c]) => c === current) ? current : 'vi';
        } else if (mode === 'qwen') {
            if (!this._fullTargetLangHTML) this._fullTargetLangHTML = select.innerHTML;
            const langs = QWEN_LANGS;
            select.innerHTML = langs
                .map((l) => `<option value="${l.code}">${l.name}</option>`).join('');
            select.value = langs.some((l) => l.code === current) ? current : 'vi';
        } else if (this._fullTargetLangHTML) {
            select.innerHTML = this._fullTargetLangHTML;
            select.value = current || 'vi';
        }
    }

    _refreshSourceLangList(mode) {
        const select = document.getElementById('select-source-lang');
        if (!select) return;
        const current = select.value;
        if (mode === 'qwen') {
            if (!this._fullSourceLangHTML) this._fullSourceLangHTML = select.innerHTML;
            const langs = QWEN_LANGS;
            // No "Auto" — Live Flash stalls after one segment on real mic when
            // source isn't explicit (verified iPhone v0.4.2, 2026-05-25).
            select.innerHTML = langs
                .map((l) => `<option value="${l.code}">${l.name}</option>`).join('');
            const validCurrent = langs.some((l) => l.code === current) && current !== 'auto';
            select.value = validCurrent ? current : 'en';
        } else if (this._fullSourceLangHTML) {
            select.innerHTML = this._fullSourceLangHTML;
            select.value = current || 'auto';
        }
    }

    // ─── API key validation & connection test ─────────────

    // Inline format check — runs on every keystroke. Cheap, no network.
    // Updates: per-field status badge + engine dropdown option enable/disable.
    _refreshKeyStatus() {
        const sonioxKey = document.getElementById('input-api-key')?.value?.trim() || '';
        const openaiKey = document.getElementById('input-openai-key')?.value?.trim() || '';
        const geminiKey = document.getElementById('input-gemini-key')?.value?.trim() || '';
        const qwenKey = document.getElementById('input-qwen-key')?.value?.trim() || '';

        // Soniox keys are opaque hex-like strings, ~32+ chars. Be lenient.
        const sonioxOk = sonioxKey.length >= 20;
        // OpenAI keys start with sk- and are ~50+ chars.
        const openaiOk = /^sk-[A-Za-z0-9_\-]{20,}$/.test(openaiKey);
        // Gemini API keys start with AIzaSy and are ~39 chars.
        const geminiOk = geminiKey.length >= 20;
        const qwenOk = qwenKey.length >= 20;

        const sonioxStatus = document.getElementById('key-status-soniox');
        if (sonioxStatus) {
            sonioxStatus.className = 'key-status ' + (sonioxKey === '' ? '' : sonioxOk ? 'ok' : 'bad');
            sonioxStatus.textContent = sonioxKey === '' ? '' : sonioxOk ? '✓ format ok' : '✗ check format';
        }
        const openaiStatus = document.getElementById('key-status-openai');
        if (openaiStatus) {
            openaiStatus.className = 'key-status ' + (openaiKey === '' ? '' : openaiOk ? 'ok' : 'bad');
            openaiStatus.textContent = openaiKey === '' ? '' : openaiOk ? '✓ format ok' : '✗ should start with sk-';
        }
        const geminiStatus = document.getElementById('key-status-gemini');
        if (geminiStatus) {
            geminiStatus.className = 'key-status ' + (geminiKey === '' ? '' : geminiOk ? 'ok' : 'bad');
            geminiStatus.textContent = geminiKey === '' ? '' : geminiOk ? '✓ format ok' : '✗ check format';
        }

        // Engines that need a key stay SELECTABLE even when it's missing —
        // otherwise the user can't pick the engine to add its key (catch-22).
        // The label hints "add key first", and start() blocks launch until the
        // key is present. (Same not-hard-disabled principle as Local MLX.)
        const select = document.getElementById('select-translation-mode');
        if (select) {
            const sonioxOpt = select.querySelector('option[value="soniox"]');
            const openaiOpt = select.querySelector('option[value="openai"]');
            const geminiOpt = select.querySelector('option[value="gemini"]');
            const qwenOpt = select.querySelector('option[value="qwen"]');
            if (sonioxOpt) {
                sonioxOpt.disabled = false;
                sonioxOpt.textContent = sonioxOk
                    ? t('settings.engine.soniox')
                    : t('settings.engine.sonioxMissingKey');
            }
            if (openaiOpt) {
                openaiOpt.disabled = false;
                openaiOpt.textContent = openaiOk
                    ? t('settings.engine.openai')
                    : t('settings.engine.openaiMissingKey');
            }
            if (geminiOpt) {
                geminiOpt.disabled = false;
                geminiOpt.textContent = geminiOk
                    ? t('settings.engine.gemini')
                    : t('settings.engine.geminiMissingKey');
            }
            if (qwenOpt) {
                qwenOpt.disabled = false;
                qwenOpt.textContent = qwenOk
                    ? t('settings.engine.qwen')
                    : t('settings.engine.qwenMissingKey');
            }
        }
    }

    // Live ping the provider to verify key actually works.
    async _testConnection(provider) {
        const statusEl = document.getElementById(`key-status-${provider}`);
        const btn = document.getElementById(`btn-test-${provider}`);
        if (!statusEl || !btn) return;

        const inputId = provider === 'soniox' ? 'input-api-key' : 'input-openai-key';
        const key = document.getElementById(inputId)?.value.trim() || '';
        if (!key) {
            statusEl.className = 'key-status bad';
            statusEl.textContent = '✗ empty';
            return;
        }

        btn.disabled = true;
        statusEl.className = 'key-status checking';
        statusEl.textContent = '… testing';

        try {
            const ok = provider === 'soniox'
                ? await this._pingSoniox(key)
                : await this._pingOpenAi(key);
            statusEl.className = 'key-status ' + (ok ? 'ok' : 'bad');
            statusEl.textContent = ok ? '✓ connected' : '✗ rejected';
        } catch (e) {
            statusEl.className = 'key-status bad';
            statusEl.textContent = '✗ ' + (e?.message || 'failed');
        } finally {
            btn.disabled = false;
        }
    }

    // Soniox: open WS, send config, wait for first response, close.
    _pingSoniox(apiKey) {
        return new Promise((resolve) => {
            const ws = new WebSocket('wss://stt-rt.soniox.com/transcribe-websocket');
            const timer = setTimeout(() => { try { ws.close(); } catch {} resolve(false); }, 5000);
            ws.onopen = () => {
                ws.send(JSON.stringify({ api_key: apiKey, model: 'stt-rt-v5', audio_format: 'pcm_s16le', sample_rate: 16000, num_channels: 1 }));
            };
            ws.onmessage = (e) => {
                clearTimeout(timer);
                try {
                    const v = JSON.parse(e.data);
                    resolve(!v.error_code);
                } catch { resolve(true); }
                try { ws.close(); } catch {}
            };
            ws.onerror = () => { clearTimeout(timer); resolve(false); };
        });
    }

    // OpenAI: cheap HTTP GET /v1/models with the key.
    async _pingOpenAi(apiKey) {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 5000);
        try {
            const r = await fetch('https://api.openai.com/v1/models', {
                headers: { Authorization: `Bearer ${apiKey}` },
                signal: ctrl.signal,
            });
            return r.ok;
        } catch {
            return false;
        } finally {
            clearTimeout(timer);
        }
    }

    // ─── Start/Stop ────────────────────────────────────────

    async start() {
        if (this._isStoppingSession) return;
        const settings = settingsManager.get();
        this.translationMode = settings.translation_mode || 'soniox';
        console.log('[App] start() called, translation_mode:', this.translationMode);

        // Local MLX needs macOS Apple Silicon — block here (option is selectable
        // but can't actually run on other platforms) instead of crashing.
        if (this.translationMode === 'local' && !this.isAppleSilicon) {
            this._showToast(t('settings.engine.mlxSiliconOnly'), 'error');
            this._showView('settings');
            return;
        }

        // Check Soniox API key only for cloud mode
        if (this.translationMode === 'soniox' && !settings.soniox_api_key) {
            this._showToast(t('settings.engine.sonioxKeyRequired'), 'error');
            this._showView('settings');
            return;
        }

        // Check OpenAI API key for openai mode
        if (this.translationMode === 'openai' && !settings.openai_api_key) {
            this._showToast(t('settings.engine.openaiKeyRequired'), 'error');
            this._showView('settings');
            return;
        }

        // Check Gemini API key for gemini mode
        if (this.translationMode === 'gemini' && !settings.gemini_api_key) {
            this._showToast(t('settings.engine.geminiKeyRequired'), 'error');
            this._showView('settings');
            return;
        }

        // Check Qwen API key for qwen mode
        if (this.translationMode === 'qwen' && !settings.qwen_api_key) {
            this._showToast(t('settings.engine.qwenKeyRequired'), 'error');
            this._showView('settings');
            return;
        }

        // Await any in-flight capture teardown from a previous meeting
        if (this._activeCaptureTeardown) {
            try {
                await this._activeCaptureTeardown;
            } catch (err) {
                console.warn('[App] Warning awaiting previous capture teardown:', err);
            }
        }

        if (this.currentSource === 'microphone' || this.currentSource === 'both') {
            if (!await this._ensureMicrophonePermission()) return;
        }

        // Resume the active-duration clock only after all start prerequisites
        // have passed. Time spent paused must not be included in the meeting
        // duration shown in the Live header.
        if (this.isPaused && this._pausedAt !== null) {
            this._totalPausedMs += Math.max(0, Date.now() - this._pausedAt);
            this._pausedAt = null;
        }

        const resumingPausedMeeting = this.isPaused;
        this.isRunning = true;
        this.isPaused = false;
        this._activeGeminiLiveTranslationMode = settings.gemini_live_translation_mode === 'batch'
            ? 'batch'
            : 'direct';
        if (!resumingPausedMeeting || !this._activeGeminiLiveGlossary) {
            const glossary = settings.gemini_live_glossary;
            this._activeGeminiLiveGlossary = {
                enabled: glossary?.enabled === true,
                entries: Array.isArray(glossary?.entries)
                    ? glossary.entries.map((entry) => ({ vi: String(entry?.vi || ''), ja: String(entry?.ja || '') }))
                    : [],
            };
            this._geminiGlossaryTranscriptionHintsDisabled = false;
        }
        this._hideNetworkAlertBanner();
        this._geminiAutoReconnectBlocked = false;
        this._geminiAutoReconnectBlockedKind = '';
        this._geminiReconnectAttempts = 0;
        this._geminiWatchdogAlerted = false;
        this._geminiLastAudioActivityAt = 0;
        if (!this.sessionStartTime) {
            this._hadNetworkIssueInSession = false;
        }
        this._hasUnsavedMeetingData = false;
        this._updateStartButton();
        this._hideEnginePicker();
        this._setEnginePillLocked(true);
        if (!this.recordingStartTime) this.recordingStartTime = Date.now();

        // Record session metadata for auto-save
        if (!this.sessionStartTime) {
            this.sessionStartTime = new Date();
            const translationType = settings.translation_type || 'one_way';
            this.sessionMode = translationType;
            if (translationType === 'two_way') {
                this.sessionSourceLang = settings.language_a || 'en';
                this.sessionTargetLang = settings.language_b || 'ja';
            } else {
                this.sessionSourceLang = settings.source_language || 'en';
                this.sessionTargetLang = settings.target_language || 'ja';
            }
        }

        // Begin a session chunk — every Start/Stop cycle becomes one chunk in
        // the persistent SessionStore. Engine/lang may have changed since
        // last chunk, so pass them in.
        sessionStore.beginChunk({
            engine: this.translationMode,
            sourceLang: this.sessionSourceLang,
            targetLang: this.sessionTargetLang,
        });

        this._startLiveDurationTimer();

        // Clear transcript only if nothing is showing
        if (!this.transcriptUI.hasContent()) {
            this.transcriptUI.showListening();
        } else {
            this.transcriptUI.clearProvisional();
        }

        await this._startTranslationEngine(settings);

        this._resetInactivityTimer();
    }

    async _getSessionRecordPath() {
        if (!sessionStore || !sessionStore.id) {
            throw new Error('Meeting session is not initialized');
        }

        try {
            const recordPath = await invoke('get_session_record_path', { id: sessionStore.id });
            if (typeof recordPath !== 'string' || !recordPath.trim()) {
                throw new Error('Audio recording path is unavailable');
            }
            return recordPath;
        } catch (e) {
            console.error('[App] Failed to get session record path:', e);
            throw e;
        }
    }

    async _startTranslationEngine(settings) {
        if (this.translationMode === 'local') {
            await this._startLocalMode(settings);
        } else if (this.translationMode === 'openai') {
            await this._startOpenAiMode(settings);
        } else if (this.translationMode === 'gemini') {
            await this._startGeminiMode(settings);
        } else if (this.translationMode === 'qwen') {
            await this._startQwenMode(settings);
        } else {
            await this._startSonioxMode(settings);
        }
    }

    async _ensureMicrophonePermission() {
        try {
            let status = await invoke('check_permissions');
            if (status?.microphone === 'not_determined') {
                await invoke('request_microphone_permission');
                status = await invoke('check_permissions');
            }
            if (status?.microphone === 'granted') return true;

            const state = status?.microphone || 'unknown';
            this._showToast(
                state === 'denied' || state === 'restricted'
                    ? t('permission.micDeniedPrompt')
                    : t('permission.micUnknownPrompt', { state }),
                'error',
            );
            this._updateStatus('error');
            return false;
        } catch (err) {
            console.error('[App] Microphone permission check failed:', err);
            this._showToast(t('permission.micCheckFailed', { error: err }), 'error');
            return false;
        }
    }

    _scheduleCaptureHealthCheck() {
        if (this._captureHealthTimer) clearTimeout(this._captureHealthTimer);
        this._captureHealthTimer = setTimeout(async () => {
            this._captureHealthTimer = null;
            if (!this.isRunning) return;
            try {
                const status = await invoke('get_capture_status');
                if (!this.isRunning) return;
                if (status?.recording_error) {
                    this._showToast(`Audio recording stopped: ${status.recording_error}`, 'error');
                    await this.pause();
                    return;
                }
                if (this.currentSource !== 'system') {
                    const micSamples = status?.microphone_received_samples ?? status?.received_samples ?? 0;
                    if (micSamples === 0) {
                        this._showToast(t('permission.micNoSamplesPrompt'), 'error');
                    } else {
                        // RMS=0 can be legitimate while nobody is speaking. The
                        // explicit 3-second recording test reports silence; live
                        // capture only treats missing callbacks as a hard fault.
                        console.log('[App] Microphone capture health:', {
                            samples: micSamples,
                            nonzeroSamples: status.microphone_nonzero_samples,
                            rms: status.microphone_rms,
                        });
                    }
                }
            } catch (err) {
                console.warn('[App] Capture health check failed:', err);
            } finally {
                if (this.isRunning) this._scheduleCaptureHealthCheck();
            }
        }, 2000);
    }

    async _startOpenAiMode(settings) {
        this._updateStatus('connecting');
        const { OpenAiRealtimeClient } = await import('./openai-realtime-client.js');
        const { OpenAiAudioOutputQueue } = await import('./openai-audio-output-queue.js');

        // Tell the UI which provider is active so dual-panel rendering routes
        // provisional text to the correct panel (source vs target).
        this.transcriptUI.provider = 'openai';

        this.openAiOutputQueue = new OpenAiAudioOutputQueue();
        this.openAiClient = new OpenAiRealtimeClient();

        this.openAiClient.onStatusChange = (state) => {
            if (state === 'ready') {
                this._updateStatus('connected');
                this._hideNetworkAlertBanner();
            } else if (state === 'connecting') {
                this._updateStatus('connecting');
            }
        };
        this.openAiClient.onProvisional = (text) => {
            this.transcriptUI.setProvisional(text, null, null);
        };
        this.openAiClient.onSourceProvisional = (text) => {
            this.transcriptUI.setSourceProvisional(text);
        };
        this.openAiClient.onSegment = (original, translation) => {
            this.transcriptUI.addSegment(original, translation, null, null);
            sessionStore.addSegment(original, translation);
        };
        this.openAiClient.onError = (err) => {
            console.error('[OpenAI Realtime] error:', err);
            this._showToast(`OpenAI error: ${err}`, 'error');
            this._updateStatus('error');
            if (this.isRunning) {
                this._showNetworkAlertBanner('openai', err);
            }
        };
        this.openAiClient.onClosed = (reason) => {
            console.warn('[OpenAI Realtime] closed:', reason);
            if (this.isRunning) {
                this._showToast('OpenAI session closed — reconnecting…', 'success');
                this._showNetworkAlertBanner('openai', reason);
                setTimeout(() => {
                    if (this.isRunning) this._restartLiveEngineForSettings();
                }, 1000);
            }
        };

        try {
            await this.openAiClient.connect({
                apiKey: settings.openai_api_key,
                sourceLanguage: settings.source_language || 'en',
                targetLanguage: settings.target_language,
                audioOutput: false,
            }, this.openAiOutputQueue);
        } catch (err) {
            this._showToast(`OpenAI connect failed: ${err}`, 'error');
            await this.pause();
            return;
        }

        if (!this._audioCaptureActive) {
            try {
                let audioBatchCount = 0;
                const channel = new window.__TAURI__.core.Channel();
                channel.onmessage = (pcmData) => {
                    audioBatchCount++;
                    if (audioBatchCount <= 3 || audioBatchCount % 50 === 0) {
                        console.log(`[OpenAI capture] batch #${audioBatchCount}, size:`, pcmData?.length || 0);
                    }
                    const bytes = new Uint8Array(pcmData);
                    if (this.openAiClient) this.openAiClient.sendAudio(bytes.buffer);
                    this._updateAudioMeter(bytes);
                };
                console.log('[OpenAI] Starting audio capture, source:', this.currentSource);
                const recordPath = await this._getSessionRecordPath();
                await invoke('start_capture', {
                    source: this.currentSource,
                    channel,
                    recordPath,
                });
                this._audioCaptureActive = true;
                console.log('[OpenAI] start_capture invoked OK');
                this._scheduleCaptureHealthCheck();
            } catch (err) {
                console.error('Failed to start audio capture:', err);
                this._showToast(`Audio error: ${err}`, 'error');
                await this.pause();
            }
        }
    }

    async _startGeminiMode(settings) {
        this._updateStatus('connecting');
        const { GeminiRealtimeClient } = await import('./gemini-realtime-client.js');

        const liveTranslationMode = this._activeGeminiLiveTranslationMode === 'batch' ? 'batch' : 'direct';
        this._geminiLiveTranslationMode = liveTranslationMode;
        const usesLiveTranslate = !settings.gemini_model
            || settings.gemini_model === 'auto'
            || settings.gemini_model.includes('live-translate');
        const usesDirectLiveTranslate = liveTranslationMode === 'direct' && usesLiveTranslate;
        this.transcriptUI.provider = usesDirectLiveTranslate ? 'gemini-live' : 'gemini';

        this.geminiClient = new GeminiRealtimeClient();

        this.geminiClient.onStatusChange = (state) => {
            if (state === 'glossary_hints_unavailable') {
                this._geminiGlossaryTranscriptionHintsDisabled = true;
                this._showToast(t('settings.glossary.transcriptionFallback'), 'info');
                return;
            }
            if (state === 'ready') {
                this._geminiReconnectAttempts = 0;
                this._updateStatus('connected');
                this._hideNetworkAlertBanner();
                this._startGeminiWatchdog();
            } else if (state === 'connecting') {
                this._updateStatus('connecting');
            }
        };
        this.geminiClient.onProvisional = (text) => {
            this._markGeminiOutput(text);
            this.transcriptUI.setProvisional(text, null, null);
        };
        this.geminiClient.onLivePreview = (original, translation) => {
            this._markGeminiOutput(original || translation);
            if (original) this.transcriptUI.setSourceProvisional(original);
            else this.transcriptUI.clearSourceProvisional();
            if (translation) this.transcriptUI.setProvisional(translation, null, null);
            else this.transcriptUI.clearProvisional();
        };
        this.geminiClient.onReconnecting = (delayMs) => {
            if (this.isRunning && this.translationMode === 'gemini') {
                this._scheduleGeminiReconnect(delayMs);
            }
        };
        this.geminiClient.onSourceFinal = (sourceText, pendingId = null, speaker = null) => {
            if (!sourceText || !sourceText.trim()) return;
            this._markGeminiOutput(sourceText);
            const source = sourceText.trim();
            // The final source event supersedes Gemini's interim line. Clear it
            // before adding the durable pending-source segment, otherwise the
            // same utterance is rendered twice (italic provisional + final).
            this.transcriptUI.clearProvisional();
            // Suppress rapid consecutive duplicate of identical text (< 2500ms)
            const segs = this.transcriptUI.segments;
            const lastSeg = segs.length > 0 ? segs[segs.length - 1] : null;
            if (lastSeg && lastSeg.original === source && (!lastSeg.createdAt || Date.now() - lastSeg.createdAt < 2500)) {
                console.log('[Gemini Realtime] Suppressed consecutive duplicate source segment:', source);
                if (pendingId !== null && lastSeg.pendingId === null) {
                    lastSeg.pendingId = pendingId;
                    sessionStore.bindPendingSegmentId(source, pendingId);
                }
                return;
            }
            const existing = this.transcriptUI.segments.find(
                segment => segment.status === 'original'
                    && segment.original === source
                    && (pendingId === null || segment.pendingId === null || segment.pendingId === pendingId),
            );
            if (existing) {
                if (pendingId !== null && existing.pendingId === null) {
                    existing.pendingId = pendingId;
                    sessionStore.bindPendingSegmentId(source, pendingId);
                }
                return;
            }
            this.transcriptUI.addOriginal(source, speaker, null, pendingId);
            // Persist the source immediately. Translation is allowed to arrive
            // later, or time out during Stop, without losing this utterance.
            sessionStore.addSegment(source, '', pendingId, speaker);
        };
        this.geminiClient.onTranslationFailed = (pendingId, message) => {
            console.warn('[Gemini Realtime] Translation failed:', pendingId, message);
            const kind = this._classifyGeminiIssue('translation_failed', message);
            this._logGeminiDiagnostic(kind, 'translation_failed', message);
            const isGroupedTranslation = this._geminiLiveTranslationMode === 'batch';
            const displayedMessage = isGroupedTranslation && (kind === 'quota' || kind === 'auth')
                ? `${message} · ${t('settings.engine.geminiGroupedTranslationPaused')}`
                : message;
            if (this.isRunning) {
                const sameAlertVisible = this._networkAlertBannerVisible
                    && this._networkAlertKind === kind
                    && this._networkAlertReason === displayedMessage;
                if (!sameAlertVisible) this._showNetworkAlertBanner('gemini', displayedMessage, kind);
                if (!isGroupedTranslation) {
                    if (kind === 'quota' || kind === 'auth') {
                        this._geminiAutoReconnectBlocked = true;
                        this._geminiAutoReconnectBlockedKind = kind;
                        this._disconnectLiveEngine().catch((error) => {
                            console.warn('[Gemini Realtime] Failed to stop after non-transient translation error:', error);
                        });
                    } else if ((kind === 'network' || kind === 'server') && navigator.onLine) {
                        this._scheduleGeminiReconnect(2500);
                    }
                }
            }
            if (pendingId !== null) {
                this.transcriptUI.markTranslationFailed(pendingId);
            }
        };
        this.geminiClient.onSegment = (sourceText, translatedText, pendingId = null, speaker = null) => {
            this._markGeminiOutput(sourceText || translatedText);
            // New backend versions emit SourceTranscript first and attach the
            // same id to the later REST translation. Never pair by whichever
            // source happens to remain in the bounded UI buffer.
            if (pendingId !== null) {
                const hasSource = this.transcriptUI.segments.some(
                    s => s.status === 'original' && s.pendingId === pendingId,
                );
                if (!hasSource) {
                    if (!sourceText) {
                        if (translatedText) {
                            this.transcriptUI.addTranslation(translatedText, pendingId);
                            sessionStore.addSegment('', translatedText, null, speaker);
                        }
                        return;
                    }
                    this.transcriptUI.addOriginal(sourceText, speaker, null, pendingId);
                    sessionStore.addSegment(sourceText, '', pendingId, speaker);
                }
                this.transcriptUI.addTranslation(translatedText, pendingId);
                if (!sessionStore.completeFirstPendingTranslation(translatedText || '', pendingId)) {
                    sessionStore.addSegment(sourceText || '', translatedText || '');
                }
            } else if (sourceText) {
                // Compatibility fallback for direct/older events without an id.
                this.transcriptUI.addOriginal(sourceText, speaker, null);
                this.transcriptUI.addTranslation(translatedText);
                if (!sessionStore.completeFirstPendingTranslation(translatedText || '')) {
                    sessionStore.addSegment(sourceText, translatedText || '', null, speaker);
                }
            } else if (!this.transcriptUI.segments.some(s => s.status === 'original')) {
                // A direct modelTurn translation has no source/job id. Do not
                // attach it to a different pending source; REST owns that pair.
                this.transcriptUI.addTranslation(translatedText);
                sessionStore.addSegment('', translatedText || '');
            }
        };
        this.geminiClient.onError = (code, msg) => {
            console.error('[Gemini Realtime]', code, msg);
            if (this.translationMode !== 'gemini' || !this.isRunning) return;
            const msgStr = String(msg || '');
            const kind = this._classifyGeminiIssue(code, msgStr);
            this._logGeminiDiagnostic(kind, code, msgStr || kind);
            this._updateStatus('error');

            if (kind === 'quota' || kind === 'auth') {
                this._geminiAutoReconnectBlocked = true;
                this._geminiAutoReconnectBlockedKind = kind;
                this._showNetworkAlertBanner('gemini', msgStr || code, kind);
                this._disconnectLiveEngine().catch((error) => {
                    console.warn('[Gemini Realtime] Failed to stop after non-transient error:', error);
                });
            } else {
                this._showNetworkAlertBanner('gemini', msgStr || code, kind);
                if (navigator.onLine) {
                    this._scheduleGeminiReconnect(2500);
                }
            }
        };
        this.geminiClient.onClosed = (reason) => {
            console.warn('[Gemini Realtime] closed:', reason);
            if (this.translationMode !== 'gemini' || !this.isRunning) return;
            this._stopGeminiWatchdog();
            const reasonStr = String(reason || 'closed');
            const kind = this._classifyGeminiIssue('closed', reasonStr);
            this._logGeminiDiagnostic(kind, 'closed', reasonStr);

            const blockedKind = this._geminiAutoReconnectBlocked
                ? (this._geminiAutoReconnectBlockedKind || this._networkAlertKind || kind)
                : (['quota', 'auth'].includes(this._networkAlertKind)
                    ? this._networkAlertKind
                    : kind);
            if (blockedKind === 'quota' || blockedKind === 'auth') {
                this._geminiAutoReconnectBlocked = true;
                this._geminiAutoReconnectBlockedKind = blockedKind;
                this._showNetworkAlertBanner('gemini', reasonStr, blockedKind);
            } else {
                this._showNetworkAlertBanner('gemini', reasonStr, kind);
                if (navigator.onLine) {
                    this._scheduleGeminiReconnect(2500);
                }
            }
        };

        // 1. Ensure audio capture is running FIRST so meeting recording (.wav) continues 100% uninterrupted
        // and the macOS microphone privacy indicator remains steadily active without any flickering.
        if (!this._audioCaptureActive) {
            try {
                let audioBatchCount = 0;
                const channel = new window.__TAURI__.core.Channel();
                channel.onmessage = (pcmData) => {
                    audioBatchCount++;
                    if (audioBatchCount <= 3 || audioBatchCount % 50 === 0) {
                        console.log(`[Gemini capture] batch #${audioBatchCount}, size:`, pcmData?.length || 0);
                    }
                    const bytes = new Uint8Array(pcmData);
                    if (this.geminiClient) this.geminiClient.sendAudio(bytes.buffer);
                    this._updateAudioMeter(bytes);
                };
                console.log('[Gemini] Starting audio capture, source:', this.currentSource);
                const recordPath = await this._getSessionRecordPath();
                await invoke('start_capture', {
                    source: this.currentSource,
                    channel,
                    recordPath,
                });
                this._audioCaptureActive = true;
                console.log('[Gemini] start_capture invoked OK');
                this._scheduleCaptureHealthCheck();
            } catch (err) {
                console.error('Failed to start audio capture:', err);
                const errStr = String(err);
                if (errStr.includes('Screen Recording') || errStr.includes('TCC') || errStr.includes('shareable content')) {
                    let screenCaptureGranted = false;
                    try {
                        const status = await invoke('check_permissions');
                        screenCaptureGranted = status?.screen_recording === 'granted';
                    } catch {}

                    if (screenCaptureGranted) {
                        this._showToast(t('permission.screenAudioCaptureFailed'), 'error');
                    } else {
                        this._showToast(t('permission.screenAudioRequired'), 'error');
                        try {
                            await invoke('request_screen_capture_permission');
                        } catch {}
                    }
                } else {
                    this._showToast(`Audio error: ${err}`, 'error');
                }
                await this.pause();
                return;
            }
        }

        // 2. Connect to Gemini Realtime WebSocket
        try {
            await this.geminiClient.connect({
                apiKey: settings.gemini_api_key,
                sourceLanguage: settings.source_language || 'en',
                targetLanguage: settings.target_language || 'ja',
                model: settings.gemini_model || 'auto',
                groupedTextModel: settings.gemini_grouped_text_model || 'gemini-4-hydrogen',
                liveTranslationMode: this._geminiLiveTranslationMode,
                liveGlossary: this._activeGeminiLiveGlossary || { enabled: false, entries: [] },
                glossaryTranscriptionHintsEnabled: !this._geminiGlossaryTranscriptionHintsDisabled,
            });
        } catch (err) {
            console.error('[Gemini Realtime] connect error:', err);
            const errStr = String(err);
            const kind = this._classifyGeminiIssue('connect_failed', errStr);
            if (this.isRunning) {
                console.log('[Gemini Realtime] Connection failed, showing network banner...');
                this._showNetworkAlertBanner('gemini', errStr, kind);
                if (kind === 'quota' || kind === 'auth') {
                    this._geminiAutoReconnectBlocked = true;
                    this._geminiAutoReconnectBlockedKind = kind;
                } else if (navigator.onLine) {
                    this._scheduleGeminiReconnect(3000);
                }
            }
            return;
        }
    }

    _scheduleGeminiReconnect(delayMs = 2500) {
        if (!this.isRunning || this.translationMode !== 'gemini') return;
        if (this._geminiAutoReconnectBlocked) {
            console.log('[Gemini Realtime] Auto-reconnect blocked after a non-transient error');
            return;
        }
        if (!navigator.onLine) {
            console.log('[Gemini Realtime] Network offline, skipping auto-reconnect loop');
            return;
        }
        if (this._geminiReconnectTimer) {
            clearTimeout(this._geminiReconnectTimer);
            this._geminiReconnectTimer = null;
        }
        const backoffMs = Math.min(30_000, 2500 * (2 ** Math.min(this._geminiReconnectAttempts, 4)));
        const reconnectDelayMs = Math.max(Number(delayMs) || 2500, backoffMs);
        console.log(`[Gemini Realtime] Scheduling auto-reconnect in ${reconnectDelayMs}ms...`);
        this._geminiReconnectTimer = setTimeout(async () => {
            this._geminiReconnectTimer = null;
            if (!this.isRunning || this.translationMode !== 'gemini' || !navigator.onLine) return;
            this._geminiReconnectAttempts++;
            await this._restartLiveEngineForSettings();
        }, reconnectDelayMs);
    }

    async _startQwenMode(settings) {
        this._updateStatus('connecting');
        const { QwenRealtimeClient } = await import('./qwen-realtime-client.js');

        // Live Flash is translation-only (no source transcript). Force the
        // single-panel translation view; dual-panel would render an empty
        // source column.
        this.transcriptUI.provider = 'qwen';

        this.qwenClient = new QwenRealtimeClient();

        this.qwenClient.onStatusChange = (state) => {
            if (state === 'ready') {
                this._updateStatus('connected');
                this._hideNetworkAlertBanner();
            } else if (state === 'connecting') {
                this._updateStatus('connecting');
            }
        };
        this.qwenClient.onProvisional = (text) => {
            this.transcriptUI.setProvisional(text, null, null);
        };
        this.qwenClient.onSegment = (sourceText, translatedText) => {
            this.transcriptUI.addTranslation(translatedText);
            sessionStore.addSegment('', translatedText || '');
            this.transcriptUI.clearProvisional();
        };
        this.qwenClient.onError = (code, msg) => {
            console.error('[Qwen Realtime]', code, msg);
            this._showToast(`${code}: ${msg}`, 'error');
            this._updateStatus('error');
            if (this.isRunning) {
                this._showNetworkAlertBanner('qwen', msg || code);
            }
        };
        this.qwenClient.onClosed = (reason) => {
            console.warn('[Qwen Realtime] closed:', reason);
            if (this.isRunning) {
                this._showToast('Qwen session closed — reconnecting…', 'success');
                this._showNetworkAlertBanner('qwen', reason);
                setTimeout(() => {
                    if (this.isRunning) this._restartLiveEngineForSettings();
                }, 1000);
            }
        };

        try {
            // Live Flash rejects "auto" — fall back to English. UI also
            // strips the "auto" option when engine = qwen (see
            // _refreshSourceLangList), so this is belt-and-suspenders.
            const sourceLang =
                settings.source_language && settings.source_language !== 'auto'
                    ? settings.source_language
                    : 'en';
            await this.qwenClient.connect({
                apiKey: settings.qwen_api_key,
                sourceLanguage: sourceLang,
                targetLanguage: settings.target_language,
            });
        } catch (err) {
            this._showToast(`Qwen connect failed: ${err}`, 'error');
            await this.pause();
            return;
        }

        if (!this._audioCaptureActive) {
            try {
                let audioBatchCount = 0;
                const channel = new window.__TAURI__.core.Channel();
                channel.onmessage = (pcmData) => {
                    audioBatchCount++;
                    if (audioBatchCount <= 3 || audioBatchCount % 50 === 0) {
                        console.log(`[Qwen capture] batch #${audioBatchCount}, size:`, pcmData?.length || 0);
                    }
                    const bytes = new Uint8Array(pcmData);
                    if (this.qwenClient) this.qwenClient.sendAudio(bytes.buffer);
                    this._updateAudioMeter(bytes);
                };
                console.log('[Qwen] Starting audio capture, source:', this.currentSource);
                const recordPath = await this._getSessionRecordPath();
                await invoke('start_capture', {
                    source: this.currentSource,
                    channel,
                    recordPath,
                });
                this._audioCaptureActive = true;
                console.log('[Qwen] start_capture invoked OK');
                this._scheduleCaptureHealthCheck();
            } catch (err) {
                console.error('Failed to start audio capture:', err);
                this._showToast(`Audio error: ${err}`, 'error');
                await this.pause();
            }
        }
    }

    async _startSonioxMode(settings) {
        // Connect to Soniox
        console.log('[App] Connecting to Soniox...');
        this.transcriptUI.provider = 'soniox';
        this._updateStatus('connecting');
        sonioxClient.connect({
            apiKey: settings.soniox_api_key,
            sourceLanguage: settings.source_language,
            targetLanguage: settings.target_language,
            translationType: settings.translation_type || 'one_way',
            languageA: settings.language_a,
            languageB: settings.language_b,
            languageHintsStrict: settings.language_hints_strict || false,
            endpointDelay: settings.endpoint_delay || 3000,
        });

        if (!this._audioCaptureActive) {
            // Start audio capture — Rust batches audio every 200ms, JS just forwards
            try {
                let audioChunkCount = 0;

                const channel = new window.__TAURI__.core.Channel();
                channel.onmessage = (pcmData) => {
                    audioChunkCount++;
                    if (audioChunkCount <= 3 || audioChunkCount % 50 === 0) {
                        console.log(`[Audio] Batch #${audioChunkCount}, size:`, pcmData?.length || 0);
                    }
                    // Forward batched audio to Soniox
                    const bytes = new Uint8Array(pcmData);
                    sonioxClient.sendAudio(bytes.buffer);
                    this._updateAudioMeter(bytes);
                };

                console.log('[App] Starting audio capture, source:', this.currentSource);
                const recordPath = await this._getSessionRecordPath();
                await invoke('start_capture', {
                    source: this.currentSource,
                    channel: channel,
                    recordPath,
                });
                this._audioCaptureActive = true;
                console.log('[App] Audio capture started successfully');
                this._scheduleCaptureHealthCheck();
            } catch (err) {
                console.error('Failed to start audio capture:', err);
                this._showToast(`Audio error: ${err}`, 'error');
                await this.pause();
            }
        }
    }

    async _startLocalMode(settings) {
        console.log('[App] Starting Local mode (MLX models)...');
        this.transcriptUI.provider = 'soniox';
        this._updateStatus('connecting');

        // Step 0: Check audio permission
        if (!await this._ensureMicrophonePermission()) {
            this.isRunning = false;
            this._updateStartButton();
            this._updateStatus('error');
            this.transcriptUI.clear();
            this.transcriptUI.showPlaceholder();
            return;
        }

        // Step 1: Check if MLX setup is complete
        try {
            const checkResult = await invoke('check_mlx_setup');
            const status = JSON.parse(checkResult);
            if (!status.ready) {
                if (!navigator.onLine) {
                    this._showToast(t('engine.mlxNotReadyOffline'), 'error');
                    this.transcriptUI.showStatusMessage(t('engine.mlxNeedInternetFirst'));
                    this._updateStatus('error');
                    this.isRunning = false;
                    this._updateStartButton();
                    return;
                }
                this._showToast('Setting up MLX models (one-time, ~5GB)...', 'success');
                this.transcriptUI.showStatusMessage('Downloading MLX models (one-time setup)...');
                await this._runMlxSetup();
            }
        } catch (err) {
            console.warn('[App] MLX check failed (proceeding anyway):', err);
        }

        console.log('[App] MLX check passed, starting pipeline...');

        // Step 2: Start pipeline FIRST (independent of audio)
        try {
            this.localPipelineChannel = new window.__TAURI__.core.Channel();
            this.localPipelineReady = false;

            this.localPipelineChannel.onmessage = async (msg) => {
                let data;
                try {
                    data = (typeof msg === 'string') ? JSON.parse(msg) : msg;
                } catch (e) {
                    console.warn('[Local] JSON parse failed:', typeof msg, msg);
                    return;
                }
                try {
                    await this._handleLocalPipelineResult(data);
                } catch (e) {
                    console.error('[Local] Handler error for type:', data?.type, e);
                }
            };

            const sourceLangMap = {
                'auto': 'auto', 'ja': 'Japanese', 'en': 'English',
                'zh': 'Chinese', 'ko': 'Korean', 'vi': 'Vietnamese',
            };
            const sourceLang = sourceLangMap[settings.source_language] || 'English';

            await invoke('start_local_pipeline', {
                sourceLang: sourceLang,
                targetLang: settings.target_language || 'ja',
                channel: this.localPipelineChannel,
            });
            console.log('[App] Local pipeline spawned');
        } catch (err) {
            console.error('Failed to start pipeline:', err);
            this._showToast(`Pipeline error: ${err}`, 'error');
            await this.pause();
            return;
        }

        // Step 3: Start audio capture
        try {
            const audioChannel = new window.__TAURI__.core.Channel();
            let audioChunkCount = 0;

            audioChannel.onmessage = async (pcmData) => {
                audioChunkCount++;
                if (audioChunkCount <= 3 || audioChunkCount % 50 === 0) {
                    console.log(`[Local] Audio batch #${audioChunkCount}, size:`, pcmData?.length || 0);
                }
                this._updateAudioMeter(pcmData);
                // Do NOT send audio chunks into pipe until models are loaded
                if (!this.localPipelineReady) return;
                try {
                    await invoke('send_audio_to_pipeline', { data: Array.from(new Uint8Array(pcmData)) });
                } catch (e) {
                    // Pipeline may not be ready yet
                }
            };

            const recordPath = await this._getSessionRecordPath();
            await invoke('start_capture', {
                source: this.currentSource,
                channel: audioChannel,
                recordPath,
            });
            this._audioCaptureActive = true;
            console.log('[App] Audio capture started');
            this._scheduleCaptureHealthCheck();
        } catch (err) {
            console.error('Audio capture failed:', err);
            this._showToast(`Audio error: ${err}`, 'error');
            // Do not leave a meeting running with a live pipeline but no
            // recording or audio input.
            await this.pause();
        }
    }

    async _handleLocalPipelineResult(data) {
        switch (data.type) {
            case 'ready':
                this.localPipelineReady = true;
                this._updateStatus('connected');
                this.transcriptUI.removeStatusMessage();
                this.transcriptUI.showListening();
                break;
            case 'result':
                // Chase effect: show original first (gray), then translation (white)
                if (data.original) {
                    this.transcriptUI.addOriginal(data.original);
                }
                // Small delay for visual "chase" effect
                setTimeout(() => {
                if (data.translated) {
                    this.transcriptUI.addTranslation(data.translated);
                    this._speakIfEnabled(data.translated);
                }
                }, 80);
                // Persist atomically — Local pipeline gives both texts in
                // one event so we don't need FIFO pairing.
                sessionStore.addSegment(data.original || '', data.translated || '');
                break;
            case 'status':
                // Internal logging only; do not inject text into transcript UI or header to prevent UI shifts
                if (data.message) {
                    console.log('[Local Pipeline]', data.message);
                }
                break;
            case 'done':
                this._updateStatus('disconnected');
                break;
            case 'error':
                console.error('[Local Pipeline Error]', data.message);
                this.localPipelineReady = false;

                // Stopping a still-loading MLX process is expected to close
                // its stdout before it can emit `ready`. The Python resource
                // tracker may then print a semaphore warning, which must not
                // be presented as a new MLX failure after the user paused.
                if (!this.isRunning) break;

                this._updateStatus('error');
                this._showToast(`MLX Error: ${data.message || 'Failed to run local pipeline'}`, 'error');
                await this.pause();
                break;
        }
    }

    async _runMlxSetup() {
        const modal = document.getElementById('setup-modal');
        const progressFill = document.getElementById('setup-progress-fill');
        const progressPct = document.getElementById('setup-progress-pct');
        const statusText = document.getElementById('setup-status-text');
        const cancelBtn = document.getElementById('btn-cancel-setup');

        // Step mapping: step name → total progress weight
        const stepWeights = { check: 5, venv: 10, packages: 35, models: 50 };
        let totalProgress = 0;

        const updateStep = (stepName, icon, isActive) => {
            const stepEl = document.getElementById(`step-${stepName}`);
            if (!stepEl) return;
            stepEl.querySelector('.step-icon').textContent = icon;
            stepEl.classList.toggle('active', isActive);
            stepEl.classList.toggle('done', icon === '✅');
        };

        const updateProgress = (pct) => {
            totalProgress = Math.min(100, pct);
            progressFill.style.width = totalProgress + '%';
            progressPct.textContent = Math.round(totalProgress) + '%';
        };

        // Show modal
        modal.style.display = 'flex';

        return new Promise((resolve, reject) => {
            const channel = new window.__TAURI__.core.Channel();

            // Cancel handler
            const onCancel = () => {
                modal.style.display = 'none';
                reject(new Error('Setup cancelled'));
            };
            cancelBtn.addEventListener('click', onCancel, { once: true });

            channel.onmessage = (msg) => {
                let data;
                try {
                    data = (typeof msg === 'string') ? JSON.parse(msg) : msg;
                } catch (e) {
                    return;
                }

                switch (data.type) {
                    case 'progress':
                        statusText.textContent = data.message || 'Working...';

                        // Update step indicators
                        if (data.step) {
                            // Mark previous steps as done
                            const steps = ['check', 'venv', 'packages', 'models'];
                            const currentIdx = steps.indexOf(data.step);
                            steps.forEach((s, i) => {
                                if (i < currentIdx) updateStep(s, '✅', false);
                                else if (i === currentIdx) updateStep(s, '🔄', true);
                            });

                            if (data.done) {
                                updateStep(data.step, '✅', false);
                            }

                            // Calculate overall progress
                            let pct = 0;
                            steps.forEach((s, i) => {
                                if (i < currentIdx) pct += stepWeights[s];
                                else if (i === currentIdx) {
                                    pct += (data.progress || 0) / 100 * stepWeights[s];
                                }
                            });
                            updateProgress(pct);
                        }
                        break;

                    case 'complete':
                        updateProgress(100);
                        statusText.textContent = '✅ ' + (data.message || 'Setup complete!');
                        ['check', 'venv', 'packages', 'models'].forEach(s => updateStep(s, '✅', false));

                        // Close modal after brief delay
                        setTimeout(() => {
                            modal.style.display = 'none';
                            resolve();
                        }, 1000);
                        break;

                    case 'error':
                        statusText.textContent = '❌ ' + (data.message || 'Setup failed');
                        cancelBtn.textContent = 'Close';
                        cancelBtn.removeEventListener('click', onCancel);
                        cancelBtn.addEventListener('click', () => {
                            modal.style.display = 'none';
                            reject(new Error(data.message));
                        }, { once: true });
                        break;

                    case 'log':
                        console.log('[MLX Setup]', data.message);
                        break;
                }
            };

            invoke('run_mlx_setup', { channel })
                .catch(err => {
                    statusText.textContent = '❌ ' + err;
                    modal.style.display = 'none';
                    reject(err);
                });
        });
    }

    async _teardownCurrentCaptureAndEngine({ preserveFinalResults = false } = {}) {
        this._audioCaptureActive = false;
        try {
            await invoke('stop_capture');
        } catch (err) {
            console.error('[App] Failed to stop audio capture:', err);
        }
        await this._disconnectLiveEngine({ preserveFinalResults });
        this.localPipelineReady = false;
        this.localPipelineChannel = null;
    }

    async _stopTranslationEngine({ preserveFinalResults = false } = {}) {
        this._audioCaptureActive = false;
        // Stop audio capture
        try {
            await invoke('stop_capture');
        } catch (err) {
            console.error('Failed to stop audio capture:', err);
        }

        // Cleanly detach and disconnect all live engines & cancel reconnect timers
        await this._disconnectLiveEngine({ preserveFinalResults });

        // Ensure local pipeline is stopped if active
        try {
            await invoke('stop_local_pipeline');
        } catch (err) {
            console.error('Failed to stop local pipeline:', err);
        }
        this.localPipelineReady = false;
        this.localPipelineChannel = null;
        this.transcriptUI.removeStatusMessage();
        this._updateStatus('disconnected');

        // Keep transcript visible — don't clear
        this.transcriptUI.clearProvisional();

        // Drain any leftover Soniox originals that didn't get paired
        if (this._sonioxOriginalQueue) this._sonioxOriginalQueue.length = 0;
    }

    // Pause: stop capture and persist the current chunk, but keep the session
    // file open. The next Start appends a new chunk to the same file. Finalizing
    // into a new file is stopSession()'s job.
    async pause({ persist = true } = {}) {
        if (this.isRunning && this._pausedAt === null) {
            this._pausedAt = Date.now();
        }
        if (this._geminiReconnectTimer) {
            clearTimeout(this._geminiReconnectTimer);
            this._geminiReconnectTimer = null;
        }
        this._liveEngineGeneration++;
        this.isRunning = false;
        this.isPaused = true;
        this._stopLiveDurationTimer();
        this._updateStartButton();
        this._setEnginePillLocked(false);
        this._clearInactivityTimer();
        this._hideNetworkAlertBanner();
        await this._stopTranslationEngine({ preserveFinalResults: true });

        // Close the chunk and persist the whole session (md + json sidecar).
        // Transcript stays on screen — clearSession is no longer called here
        // so user can review & continue in next chunk.
        sessionStore.endChunk();
        if (!persist) return 'deferred';

        const result = await sessionStore.persist();
        if (result === 'saved') {
            const n = sessionStore.totalSegmentCount();
            this._showToast(`Saved ${n} segment${n === 1 ? '' : 's'}`, 'success');
        } else if (result === 'failed') {
            this._showToast('Save failed — session kept in memory', 'error');
        }
        // 'skipped' → data already on disk or nothing to save; no toast.

        // sessionStartTime stays — pausing keeps the same session file, which
        // lives across many Start/Pause cycles. stopSession() resets it.
    }

    async _getAllKnownTags(scope = null) {
        try {
            const reg = await this._loadProjectRegistry();
            const regTags = reg.tags || [];
            let sessionTags = [];
            if (this._cachedSessions && this._cachedSessions.length > 0) {
                sessionTags = this._cachedSessions.flatMap(sess => sess.tags || []);
            } else {
                try {
                    const sessions = await invoke('list_sessions');
                    this._cachedSessions = sessions || [];
                    this._knownTagsScopeIndexCache = null;
                    sessionTags = (this._cachedSessions || []).flatMap(sess => sess.tags || []);
                } catch (_) {
                    // Ignore
                }
            }
            const tagSet = new Set();
            for (const t of [...regTags, ...sessionTags]) {
                if (typeof t === 'string' && t.trim()) {
                    tagSet.add(t.trim().replace(/^#+/, '').toLowerCase());
                }
            }
            if (scope === 'work' || scope === 'personal') {
                return this._getKnownTagsForScope(scope, false);
            }
            return Array.from(tagSet).sort((a, b) => a.localeCompare(b));
        } catch (err) {
            console.error('Failed to get known tags:', err);
            return [];
        }
    }

    // Shared tags remain available in the live note editor; edit-session
    // metadata passes includeShared=false to keep the selected scope isolated.
    _getKnownTagsForScope(scope = 'work', includeShared = true) {
        const reg = this._projectRegistry || { tags: [], tag_scopes: {} };
        const sessions = this._cachedSessions || [];
        const tagScopes = reg.tag_scopes || {};
        const normalizeTag = (value) => String(value || '').trim().replace(/^#+/, '').toLowerCase();
        let cache = this._knownTagsScopeIndexCache;
        if (!cache || cache.registry !== reg || cache.sessions !== sessions || cache.version !== this._projectRegistryVersion) {
            const allTagNames = new Set();
            const scopesByTag = new Map();
            for (const tag of reg.tags || []) {
                const cleanTag = normalizeTag(tag);
                if (cleanTag) allTagNames.add(cleanTag);
            }
            for (const session of sessions) {
                const sessionScope = session.scope || 'work';
                for (const tag of session.tags || []) {
                    const cleanTag = normalizeTag(tag);
                    if (!cleanTag) continue;
                    allTagNames.add(cleanTag);
                    if (!scopesByTag.has(cleanTag)) scopesByTag.set(cleanTag, new Set());
                    scopesByTag.get(cleanTag).add(sessionScope);
                }
            }
            cache = { registry: reg, sessions, version: this._projectRegistryVersion, allTagNames, scopesByTag, results: new Map() };
            this._knownTagsScopeIndexCache = cache;
        }
        const resultKey = `${scope}|${includeShared ? 'shared' : 'scoped'}`;
        if (cache.results.has(resultKey)) return cache.results.get(resultKey);

        const result = Array.from(cache.allTagNames)
            .filter((tag) => {
                const declaredScope = tagScopes[tag] || tagScopes[`#${tag}`];
                if (declaredScope === 'all') return includeShared;
                if (declaredScope === 'work' || declaredScope === 'personal') {
                    return declaredScope === scope;
                }
                const tagScopesInSessions = cache.scopesByTag.get(tag);
                if (!tagScopesInSessions || tagScopesInSessions.size === 0) return scope === 'work';
                return tagScopesInSessions.has(scope);
            })
            .sort((a, b) => a.localeCompare(b));
        cache.results.set(resultKey, result);
        return result;
    }

    _setupTagAutocomplete(inputEl, suggestionsBoxEl, knownTags = []) {
        if (!inputEl) return () => {};

        // Ẩn box gợi ý tĩnh cũ nếu có
        if (suggestionsBoxEl) {
            suggestionsBoxEl.style.display = 'none';
            suggestionsBoxEl.innerHTML = '';
        }

        const uniqueKnownTags = Array.from(
            new Set(knownTags.map(t => String(t || '').trim().replace(/^#+/, '').toLowerCase()).filter(Boolean))
        ).sort((a, b) => a.localeCompare(b));

        // Lấy danh sách tag đã được chọn sẵn từ input
        let selectedTags = (inputEl.value || '')
            .split(',')
            .map(t => t.trim().replace(/^#+/, '').toLowerCase())
            .filter(Boolean);

        // Ẩn input ban đầu
        inputEl.style.display = 'none';

        // Xóa wrapper cũ nếu đã từng gắn vào input này
        const existingWrap = inputEl.parentNode?.querySelector(`.tag-tokenize-wrap[data-for="${CSS.escape(inputEl.id || '')}"]`);
        if (existingWrap) existingWrap.remove();

        // Tạo cấu trúc Tokenize2
        const wrap = document.createElement('div');
        wrap.className = 'tag-tokenize-wrap';
        if (inputEl.id) wrap.dataset.for = inputEl.id;

        const box = document.createElement('div');
        box.className = 'tag-tokenize-box';

        const chipsWrap = document.createElement('div');
        chipsWrap.className = 'tag-tokenize-chips';

        const inlineInput = document.createElement('input');
        inlineInput.type = 'text';
        inlineInput.className = 'tag-tokenize-input';
        inlineInput.autocomplete = 'off';
        inlineInput.spellcheck = false;
        inlineInput.setAttribute('aria-label', inputEl.getAttribute('aria-label') || 'Chọn tag');

        box.appendChild(chipsWrap);
        box.appendChild(inlineInput);
        wrap.appendChild(box);

        const dropdown = document.createElement('div');
        dropdown.className = 'tag-tokenize-dropdown';
        dropdown.style.display = 'none';
        const isLiveNoteAutocomplete = inputEl.id === 'input-note-tags';
        if (isLiveNoteAutocomplete) {
            // The live Take Note bar sits at the bottom of the window and its
            // toolbar scroll container clips an upward-opening dropdown. A
            // body-level portal keeps the suggestions visible above that
            // container while retaining the same keyboard/mouse behavior.
            dropdown.classList.add('is-portal');
            document.body.appendChild(dropdown);
        } else {
            wrap.appendChild(dropdown);
        }

        // Chèn wrapper ngay sau inputEl
        inputEl.parentNode.insertBefore(wrap, inputEl.nextSibling);

        let highlightedIndex = -1;
        let isDropdownOpen = false;
        let currentSuggestions = [];

        const syncToHiddenInput = () => {
            inputEl.value = selectedTags.map(t => `#${t}`).join(', ');
            inputEl.dispatchEvent(new Event('input', { bubbles: true }));
        };

        const renderChips = () => {
            chipsWrap.innerHTML = '';
            for (let i = 0; i < selectedTags.length; i++) {
                const tag = selectedTags[i];
                const chip = document.createElement('span');
                chip.className = 'tag-chip';
                chip.dataset.tag = tag;

                const label = document.createElement('span');
                label.className = 'tag-chip-label';
                label.textContent = `#${tag}`;

                const removeBtn = document.createElement('button');
                removeBtn.type = 'button';
                removeBtn.className = 'tag-chip-remove';
                removeBtn.title = t('modal.tag.removeTag');
                removeBtn.tabIndex = -1;
                removeBtn.innerHTML = '×';
                removeBtn.addEventListener('click', (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    selectedTags.splice(i, 1);
                    syncToHiddenInput();
                    renderChips();
                    if (isDropdownOpen) renderDropdown();
                    inlineInput.focus();
                });

                chip.appendChild(label);
                chip.appendChild(removeBtn);
                chipsWrap.appendChild(chip);
            }

            inlineInput.placeholder = t('notes.tags.placeholder');
        };

        const highlightMatch = (text, query) => {
            if (!query) return this._esc(text);
            const idx = text.toLowerCase().indexOf(query.toLowerCase());
            if (idx === -1) return this._esc(text);
            const before = text.slice(0, idx);
            const match = text.slice(idx, idx + query.length);
            const after = text.slice(idx + query.length);
            return `${this._esc(before)}<mark>${this._esc(match)}</mark>${this._esc(after)}`;
        };

        const repositionDropdown = () => {
            if (!isLiveNoteAutocomplete || !isDropdownOpen) return;
            const rect = box.getBoundingClientRect();
            const viewportPadding = 8;
            const width = Math.min(rect.width, Math.max(0, window.innerWidth - viewportPadding * 2));
            const left = Math.min(
                Math.max(viewportPadding, rect.left),
                Math.max(viewportPadding, window.innerWidth - width - viewportPadding),
            );
            const spaceAbove = Math.max(0, rect.top - viewportPadding - 4);
            const spaceBelow = Math.max(0, window.innerHeight - rect.bottom - viewportPadding - 4);
            const openAbove = spaceAbove >= 150 || spaceAbove > spaceBelow;

            dropdown.style.left = `${left}px`;
            dropdown.style.right = 'auto';
            dropdown.style.width = `${width}px`;
            dropdown.style.maxHeight = `${Math.max(80, Math.min(180, openAbove ? spaceAbove : spaceBelow))}px`;
            if (openAbove) {
                dropdown.style.top = 'auto';
                dropdown.style.bottom = `${Math.max(viewportPadding, window.innerHeight - rect.top + 4)}px`;
            } else {
                dropdown.style.bottom = 'auto';
                dropdown.style.top = `${rect.bottom + 4}px`;
            }
        };

        const renderDropdown = () => {
            const rawQuery = inlineInput.value.trim().replace(/^#+/, '').toLowerCase();
            const selectedSet = new Set(selectedTags);

            // Lọc các thẻ có sẵn chưa được chọn
            const availableKnown = uniqueKnownTags.filter(t => !selectedSet.has(t));
            let matches = rawQuery
                ? availableKnown.filter(t => t.includes(rawQuery))
                : availableKnown;

            currentSuggestions = [];
            dropdown.innerHTML = '';

            // Thêm các thẻ khớp
            for (const tag of matches) {
                currentSuggestions.push({ type: 'existing', tag });
            }

            // Nếu người dùng nhập tag mới không trùng với tag nào
            const isExactMatch = matches.some(t => t.toLowerCase() === rawQuery);
            if (rawQuery && !selectedSet.has(rawQuery) && !isExactMatch) {
                currentSuggestions.push({ type: 'create', tag: rawQuery });
            }

            if (currentSuggestions.length === 0) {
                if (selectedTags.length > 0 && availableKnown.length === 0 && !rawQuery) {
                    dropdown.innerHTML = `<div class="tag-tokenize-empty">${this._esc(t('modal.tag.allSelected'))}</div>`;
                } else if (rawQuery) {
                    dropdown.innerHTML = `<div class="tag-tokenize-empty">${t('modal.tag.pressEnterToAdd', { tag: this._esc(rawQuery) })}</div>`;
                } else {
                    dropdown.innerHTML = `<div class="tag-tokenize-empty">${this._esc(t('modal.tag.typeToSearchOrCreate'))}</div>`;
                }
                dropdown.style.display = 'block';
                isDropdownOpen = true;
                repositionDropdown();
                return;
            }

            if (highlightedIndex < 0 || highlightedIndex >= currentSuggestions.length) {
                highlightedIndex = 0;
            }

            currentSuggestions.forEach((item, index) => {
                const itemEl = document.createElement('div');
                itemEl.className = `tag-tokenize-item ${index === highlightedIndex ? 'highlighted' : ''} ${item.type === 'create' ? 'create-item' : ''}`;
                
                if (item.type === 'existing') {
                    itemEl.innerHTML = `<span>#${highlightMatch(item.tag, rawQuery)}</span>`;
                } else {
                    itemEl.innerHTML = `<span>${t('modal.tag.createNew', { tag: this._esc(item.tag) })}</span><span style="font-size:10px;opacity:0.7">Enter</span>`;
                }

                itemEl.addEventListener('mouseenter', () => {
                    highlightedIndex = index;
                    updateHighlighted();
                });

                itemEl.addEventListener('mousedown', (e) => {
                    e.preventDefault(); // Tránh mất focus inline input
                    selectSuggestion(item);
                });

                dropdown.appendChild(itemEl);
            });

            dropdown.style.display = 'block';
            isDropdownOpen = true;
            repositionDropdown();
        };

        const updateHighlighted = () => {
            const items = dropdown.querySelectorAll('.tag-tokenize-item');
            items.forEach((el, idx) => {
                el.classList.toggle('highlighted', idx === highlightedIndex);
                if (idx === highlightedIndex) {
                    el.scrollIntoView({ block: 'nearest' });
                }
            });
        };

        const selectSuggestion = (item) => {
            if (!item || !item.tag) return;
            const cleanTag = item.tag.trim().replace(/^#+/, '').toLowerCase();
            if (cleanTag && !selectedTags.includes(cleanTag)) {
                selectedTags.push(cleanTag);
                syncToHiddenInput();
                renderChips();
            }
            inlineInput.value = '';
            highlightedIndex = 0;
            const remaining = uniqueKnownTags.filter(t => !selectedTags.includes(t));
            if (remaining.length > 0) {
                renderDropdown();
            } else {
                closeDropdown();
            }
            inlineInput.focus();
        };

        const openDropdown = () => {
            highlightedIndex = 0;
            renderDropdown();
        };

        const closeDropdown = () => {
            if (!isDropdownOpen) return;
            dropdown.style.display = 'none';
            isDropdownOpen = false;
            highlightedIndex = -1;
            box.classList.remove('is-focused');
        };

        box.addEventListener('click', (e) => {
            if (e.target !== inlineInput) {
                inlineInput.focus();
            }
        });

        inlineInput.addEventListener('focus', () => {
            box.classList.add('is-focused');
            openDropdown();
        });

        inlineInput.addEventListener('input', () => {
            highlightedIndex = 0;
            renderDropdown();
        });

        inlineInput.addEventListener('keydown', (e) => {
            e.stopPropagation(); // Không trigger submit hay close của modal cha

            if (e.key === 'ArrowDown') {
                e.preventDefault();
                if (!isDropdownOpen) {
                    openDropdown();
                } else if (currentSuggestions.length > 0) {
                    highlightedIndex = (highlightedIndex + 1) % currentSuggestions.length;
                    updateHighlighted();
                }
                return;
            }

            if (e.key === 'ArrowUp') {
                e.preventDefault();
                if (isDropdownOpen && currentSuggestions.length > 0) {
                    highlightedIndex = (highlightedIndex - 1 + currentSuggestions.length) % currentSuggestions.length;
                    updateHighlighted();
                }
                return;
            }

            if (e.key === 'Enter' || e.key === ',') {
                e.preventDefault();
                if (isDropdownOpen && highlightedIndex >= 0 && currentSuggestions[highlightedIndex]) {
                    selectSuggestion(currentSuggestions[highlightedIndex]);
                } else {
                    const raw = inlineInput.value.trim().replace(/^#+/, '').toLowerCase();
                    if (raw) {
                        selectSuggestion({ type: 'create', tag: raw });
                    }
                }
                return;
            }

            if (e.key === 'Backspace') {
                if (inlineInput.value === '' && selectedTags.length > 0) {
                    e.preventDefault();
                    selectedTags.pop();
                    syncToHiddenInput();
                    renderChips();
                    if (isDropdownOpen) renderDropdown();
                }
                return;
            }

            if (e.key === 'Escape') {
                if (isDropdownOpen) {
                    e.preventDefault();
                    closeDropdown();
                }
                return;
            }
        });

        const onDocClick = (e) => {
            if (!isDropdownOpen) return;
            const clickedPortalDropdown = isLiveNoteAutocomplete && dropdown.contains(e.target);
            if (!wrap.contains(e.target) && !clickedPortalDropdown) {
                closeDropdown();
            }
        };
        document.addEventListener('pointerdown', onDocClick);
        if (isLiveNoteAutocomplete) {
            window.addEventListener('resize', repositionDropdown);
            window.addEventListener('scroll', repositionDropdown, true);
        }

        // Render chips ban đầu
        renderChips();

        return () => {
            document.removeEventListener('pointerdown', onDocClick);
            if (isLiveNoteAutocomplete) {
                window.removeEventListener('resize', repositionDropdown);
                window.removeEventListener('scroll', repositionDropdown, true);
                dropdown.remove();
            }
            wrap.remove();
            inputEl.style.display = '';
        };
    }

    // Stop: pause (if running), finalize the current session file with custom title,
    // then start a fresh session so the next Start writes a new file pair.
    async _promptConfirmStop() {
        const modal = document.getElementById('modal-confirm-stop');
        const input = document.getElementById('input-stop-meeting-title');
        const inputTags = document.getElementById('input-stop-meeting-tags');
        const suggestionsBox = document.getElementById('stop-meeting-tags-suggestions');
        const selectCust = document.getElementById('select-stop-meeting-customer');
        const selectProj = document.getElementById('select-stop-meeting-project');
        const selectCat = document.getElementById('select-stop-meeting-category');
        const defaultTitle = sessionStore.title || this._formatDefaultMeetingTitle(this.sessionStartTime || this.recordingStartTime);

        const [reg, knownTags] = await Promise.all([
            this._loadProjectRegistry(),
            this._getAllKnownTags(),
        ]);
        const activeCustomers = (reg.customers || []).filter(c => c.status === 'active');
        const activeProjects = (reg.projects || []).filter(p => p.status === 'active');

        // Populate customer select
        if (selectCust) {
            let custHtml = `<option value="">${this._esc(t('modal.importAudio.noCustomer'))}</option>`;
            for (const c of activeCustomers) {
                custHtml += `<option value="${this._escAttr(c.id)}">🤝 ${this._esc(c.name)}</option>`;
            }
            selectCust.innerHTML = custHtml;
            selectCust.value = sessionStore.customerId || '';
        }

        const stopScope = sessionStore.scope || 'work';
        const workRadio = document.querySelector('input[name="stop-meeting-scope"][value="work"]');
        const personalRadio = document.querySelector('input[name="stop-meeting-scope"][value="personal"]');
        const custWrap = document.getElementById('stop-customer-field-wrap');

        const labelStopProj = document.getElementById('label-stop-meeting-project');
        if (stopScope === 'personal') {
            if (personalRadio) personalRadio.checked = true;
            if (workRadio) workRadio.checked = false;
            if (custWrap) custWrap.style.display = 'none';
            if (labelStopProj) {
                labelStopProj.dataset.i18n = 'modal.stop.personalProjectLabel';
                labelStopProj.textContent = t('modal.stop.personalProjectLabel');
            }
        } else {
            if (workRadio) workRadio.checked = true;
            if (personalRadio) personalRadio.checked = false;
            if (custWrap) custWrap.style.display = '';
            if (labelStopProj) {
                labelStopProj.dataset.i18n = 'modal.stop.projectLabel';
                labelStopProj.textContent = t('modal.stop.projectLabel');
            }
        }
        document.querySelectorAll('#stop-meeting-scope-group .scope-radio-btn').forEach(btn => {
            const rad = btn.querySelector('input[type="radio"]');
            btn.classList.toggle('active', rad && rad.checked);
        });

        const getCurrentChosenScope = () => {
            return document.querySelector('input[name="stop-meeting-scope"]:checked')?.value || 'work';
        };

        // Helper to populate projects filtered by selected scope & customer
        const updateProjectsDropdown = (selectedCustomerId, scope) => {
            if (!selectProj) return;
            let filteredProjs = activeProjects;
            if (scope === 'personal') {
                filteredProjs = activeProjects.filter(p => p.scope === 'personal');
            } else {
                filteredProjs = activeProjects.filter(p => (p.scope || 'work') === 'work');
                if (selectedCustomerId) {
                    filteredProjs = filteredProjs.filter(p => p.customer_id === selectedCustomerId);
                }
            }
            let projHtml = `<option value="">${this._esc(t('modal.importAudio.noProject'))}</option>`;
            for (const p of filteredProjs) {
                projHtml += `<option value="${this._escAttr(p.id)}">🚀 ${this._esc(p.name)}</option>`;
            }
            selectProj.innerHTML = projHtml;
            if (filteredProjs.some(p => p.id === sessionStore.projectId)) {
                selectProj.value = sessionStore.projectId;
            } else {
                selectProj.value = '';
            }
        };

        updateProjectsDropdown(selectCust?.value || sessionStore.customerId, getCurrentChosenScope());

        const onScopeChange = () => {
            const curScope = getCurrentChosenScope();
            document.querySelectorAll('#stop-meeting-scope-group .scope-radio-btn').forEach(btn => {
                const rad = btn.querySelector('input[type="radio"]');
                btn.classList.toggle('active', rad && rad.checked);
            });
            if (custWrap) {
                custWrap.style.display = curScope === 'personal' ? 'none' : '';
            }
            if (labelStopProj) {
                const i18nKey = curScope === 'personal' ? 'modal.stop.personalProjectLabel' : 'modal.stop.projectLabel';
                labelStopProj.dataset.i18n = i18nKey;
                labelStopProj.textContent = t(i18nKey);
            }
            if (curScope === 'personal' && selectCust) {
                selectCust.value = '';
            }
            updateProjectsDropdown(selectCust?.value, curScope);
        };

        const onScopeBtnClick = (e) => {
            const label = e.currentTarget;
            const rad = label.querySelector('input[type="radio"]');
            if (rad && !rad.checked) {
                rad.checked = true;
                onScopeChange();
            }
        };

        document.querySelectorAll('#stop-meeting-scope-group .scope-radio-btn').forEach(btn => {
            btn.addEventListener('click', onScopeBtnClick);
        });

        document.querySelectorAll('input[name="stop-meeting-scope"]').forEach(r => {
            r.addEventListener('change', onScopeChange);
        });

        const onCustChange = () => {
            updateProjectsDropdown(selectCust?.value, getCurrentChosenScope());
        };
        const onProjChange = () => {
            const pId = selectProj?.value;
            if (pId) {
                const foundProj = activeProjects.find(p => p.id === pId);
                if (foundProj && foundProj.customer_id && selectCust) {
                    selectCust.value = foundProj.customer_id;
                }
            }
        };

        selectCust?.addEventListener('change', onCustChange);
        selectProj?.addEventListener('change', onProjChange);

        if (selectCat) {
            let catHtml = `<option value="">${this._esc(t('modal.importAudio.noCategory'))}</option>`;
            for (const c of (reg.categories || [])) {
                catHtml += `<option value="${this._escAttr(c.name)}">🗂️ ${this._esc(c.name)}</option>`;
            }
            selectCat.innerHTML = catHtml;
            selectCat.value = sessionStore.category || '';
        }

        const chkAutoRetranscript = document.getElementById('chk-stop-auto-retranscript');
        const savedAutoRetranscript = localStorage.getItem('meet_minder_auto_retranscript');
        if (chkAutoRetranscript) {
            if (this._hadNetworkIssueInSession) {
                chkAutoRetranscript.checked = true;
            } else {
                chkAutoRetranscript.checked = savedAutoRetranscript !== 'false';
            }
        }

        const onAutoRetranscriptChange = () => {
            if (!chkAutoRetranscript) return;
            localStorage.setItem('meet_minder_auto_retranscript', chkAutoRetranscript.checked ? 'true' : 'false');
        };
        chkAutoRetranscript?.addEventListener('change', onAutoRetranscriptChange);

        const chkAutoMinutes = document.getElementById('chk-stop-auto-minutes');
        const chkObsidianExport = document.getElementById('chk-stop-obsidian-export');
        const obsidianExportOption = document.getElementById('stop-obsidian-export-option');

        const savedAutoMinutes = localStorage.getItem('meet_minder_auto_minutes');
        if (chkAutoMinutes) {
            chkAutoMinutes.checked = savedAutoMinutes !== 'false';
        }

        const onAutoMinutesChange = () => {
            if (!chkAutoMinutes) return;
            localStorage.setItem('meet_minder_auto_minutes', chkAutoMinutes.checked ? 'true' : 'false');
        };
        chkAutoMinutes?.addEventListener('change', onAutoMinutesChange);

        const chkAutoRetranscriptLabel = document.getElementById('chk-stop-auto-retranscript-label');
        if (chkAutoRetranscriptLabel) {
            if (this._hadNetworkIssueInSession) {
                chkAutoRetranscriptLabel.innerHTML = `${this._esc(t('modal.stop.retranscriptLabel'))} <span style="color:#f59e0b;font-size:11px;font-weight:normal;margin-left:4px;">${this._esc(t('modal.stop.retranscriptRecommended'))}</span>`;
            } else {
                chkAutoRetranscriptLabel.textContent = t('modal.stop.retranscriptLabel');
            }
        }
        const chkAutoRetranscriptHint = document.getElementById('chk-stop-auto-retranscript-hint');
        if (chkAutoRetranscriptHint) {
            chkAutoRetranscriptHint.textContent = t('modal.stop.retranscriptHint');
        }

        const chkAutoMinutesLabel = document.getElementById('chk-stop-auto-minutes-label');
        const chkAutoMinutesHint = document.getElementById('chk-stop-auto-minutes-hint');
        if (chkAutoMinutesLabel) {
            chkAutoMinutesLabel.textContent = t('modal.stop.minutesLabel');
        }
        if (chkAutoMinutesHint) {
            chkAutoMinutesHint.textContent = t('modal.stop.minutesHint');
        }

        const currentSettings = settingsManager.get();
        const autoMinutesLang = currentSettings.meeting_minutes_lang || 'en';
        const obsidianAvailable = currentSettings.obsidian_export_enabled === true && !!currentSettings.obsidian_vault_path;
        const excludedSessions = currentSettings.obsidian_export_excluded_sessions || [];
        if (obsidianExportOption) obsidianExportOption.style.display = obsidianAvailable ? '' : 'none';
        if (chkObsidianExport) chkObsidianExport.checked = obsidianAvailable
            && !excludedSessions.includes(sessionStore.id);

        if (!modal) {
            const entered = prompt(t('modal.stop.promptFallback'), defaultTitle);
            return entered !== null ? {
                title: entered.trim() || defaultTitle,
                tags: sessionStore.tags || [],
                customerId: sessionStore.customerId,
                projectId: sessionStore.projectId,
                category: sessionStore.category,
                scope: sessionStore.scope || 'work',
                autoRetranscript: chkAutoRetranscript ? chkAutoRetranscript.checked : (savedAutoRetranscript !== 'false'),
                autoGenerateMinutes: chkAutoMinutes ? chkAutoMinutes.checked : false,
                saveToObsidian: chkObsidianExport ? chkObsidianExport.checked : false,
                minutesLang: autoMinutesLang,
                discard: false
            } : null;
        }

        if (input) {
            input.value = defaultTitle;
        }
        if (inputTags) {
            inputTags.value = (sessionStore.tags || []).map(t => `#${t}`).join(', ');
        }
        const cleanupTags = this._setupTagAutocomplete(inputTags, suggestionsBox, knownTags);
        this._isStopConfirmationOpen = true;
        modal.style.display = 'flex';
        if (input) {
            input.focus();
            input.select();
        }

        return new Promise((resolve) => {
            const onConfirm = () => {
                try {
                    cleanup();
                    const chosenTitle = (input ? input.value.trim() : '') || defaultTitle;
                    const chosenTags = (inputTags ? inputTags.value : '')
                        .split(',')
                        .map(t => t.trim().replace(/^#/, '').toLowerCase())
                        .filter(Boolean);
                    const chosenScope = getCurrentChosenScope();
                    const chosenCustomerId = chosenScope === 'personal' ? null : (selectCust?.value || null);
                    const chosenProjectId = selectProj?.value || null;
                    const chosenCategory = selectCat?.value || null;
                    const autoRetranscript = chkAutoRetranscript ? chkAutoRetranscript.checked : false;
                    const autoGenerateMinutes = chkAutoMinutes ? chkAutoMinutes.checked : false;
                    const saveToObsidian = chkObsidianExport ? chkObsidianExport.checked : false;
                    modal.style.display = 'none';
                    resolve({
                        title: chosenTitle,
                        tags: chosenTags,
                        customerId: chosenCustomerId,
                        projectId: chosenProjectId,
                        category: chosenCategory,
                        scope: chosenScope,
                        autoRetranscript,
                        autoGenerateMinutes,
                        saveToObsidian,
                        minutesLang: autoMinutesLang,
                        discard: false,
                    });
                } catch (err) {
                    console.error('[App] onConfirm error:', err);
                    cleanup();
                    modal.style.display = 'none';
                    resolve(null);
                }
            };
            const onDiscard = () => {
                cleanup();
                modal.style.display = 'none';
                resolve({ discard: true });
            };
            const onCancel = () => {
                cleanup();
                modal.style.display = 'none';
                resolve(null);
            };
            const onKeyDown = (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    onConfirm();
                } else if (e.key === 'Escape') {
                    e.preventDefault();
                    onCancel();
                }
            };
            const cleanup = () => {
                this._isStopConfirmationOpen = false;
                cleanupTags?.();
                document.querySelectorAll('#stop-meeting-scope-group .scope-radio-btn').forEach(btn => {
                    btn.removeEventListener('click', onScopeBtnClick);
                });
                document.querySelectorAll('input[name="stop-meeting-scope"]').forEach(r => {
                    r.removeEventListener('change', onScopeChange);
                });
                selectCust?.removeEventListener('change', onCustChange);
                selectProj?.removeEventListener('change', onProjChange);
                chkAutoRetranscript?.removeEventListener('change', onAutoRetranscriptChange);
                chkAutoMinutes?.removeEventListener('change', onAutoMinutesChange);
                document.getElementById('btn-agree-confirm-stop')?.removeEventListener('click', onConfirm);
                document.getElementById('btn-discard-confirm-stop')?.removeEventListener('click', onDiscard);
                document.getElementById('btn-cancel-confirm-stop')?.removeEventListener('click', onCancel);
                document.getElementById('btn-close-confirm-stop')?.removeEventListener('click', onCancel);
                input?.removeEventListener('keydown', onKeyDown);
                inputTags?.removeEventListener('keydown', onKeyDown);
                window.removeEventListener('keydown', onKeyDown);
            };

            document.getElementById('btn-agree-confirm-stop')?.addEventListener('click', onConfirm);
            document.getElementById('btn-discard-confirm-stop')?.addEventListener('click', onDiscard);
            document.getElementById('btn-cancel-confirm-stop')?.addEventListener('click', onCancel);
            document.getElementById('btn-close-confirm-stop')?.addEventListener('click', onCancel);
            input?.addEventListener('keydown', onKeyDown);
            inputTags?.addEventListener('keydown', onKeyDown);
            window.addEventListener('keydown', onKeyDown);
        });
    }

    async _handleNotificationAction(payload) {
        if (!payload || typeof payload !== 'object') return false;
        switch (payload.type) {
            case 'open_session':
                return this._openSessionFromNotification(
                    payload.sessionId,
                    payload.tab || null,
                    payload.minutesLang || null,
                );
            case 'retry_git':
                return this._runGitBackup({ manual: true, push: true });
            case 'relaunch_update':
                return this._relaunchApp();
            default:
                return false;
        }
    }

    async _openSessionFromNotification(sessionId, tab = null, minutesLang = null) {
        if (!sessionId) return false;
        if (this._currentViewedSession && !await this._resolveActiveSessionTextEdit()) return false;
        if (getActivity() !== 'library') {
            this._suppressNextShowSessions = true;
            setActivity('library');
        }
        await this._showSessions();
        if (!await this._openSession(sessionId)) return false;
        if (tab) {
            await this._switchSessionTab(tab);
        }
        if (tab === 'minutes' && minutesLang) {
            await this._switchMinutesSubtab(minutesLang);
        }
        return true;
    }

    _renderBackgroundSessionSave() {
        const bar = document.getElementById('session-save-floating-bar');
        const spinner = document.getElementById('session-save-floating-spinner');
        const check = document.getElementById('session-save-floating-check');
        const title = document.getElementById('session-save-floating-title');
        const status = document.getElementById('session-save-floating-status');
        const retry = document.getElementById('btn-session-save-floating-retry');
        const close = document.getElementById('btn-session-save-floating-close');
        const task = this._backgroundSessionSave;

        if (!bar || !task) {
            if (bar) bar.style.display = 'none';
            this._updateFloatingBarsPosition();
            return;
        }

        const isFailed = task.status === 'failed';
        const isSaved = task.status === 'saved';
        const isFinalizing = task.status === 'finalizing';
        bar.style.display = 'flex';
        bar.classList.toggle('is-error', isFailed);
        bar.classList.toggle('is-completed', isSaved);
        if (spinner) spinner.style.display = isSaved || isFailed ? 'none' : '';
        if (check) check.style.display = isSaved ? 'flex' : 'none';
        if (title) {
            title.textContent = isFailed
                ? t('session.backgroundSave.failedTitle')
                : isSaved
                    ? t('session.backgroundSave.savedTitle')
                    : isFinalizing
                        ? t('session.backgroundSave.finalizingTitle')
                        : t('session.backgroundSave.runningTitle');
        }
        if (status) {
            if (isFailed) {
                status.textContent = t('session.backgroundSave.failedStatus', { title: task.title, error: this._redactSensitiveError(task.error) });
            } else if (isSaved) {
                status.textContent = t('session.backgroundSave.savedStatus', { title: task.title });
            } else if (isFinalizing) {
                status.textContent = t('session.backgroundSave.finalizingStatus', { title: task.title });
            } else {
                status.textContent = t('session.backgroundSave.runningStatus', { title: task.title });
            }
        }
        if (retry) {
            retry.style.display = isFailed && task.store ? 'inline-flex' : 'none';
            retry.textContent = t('session.backgroundSave.retry');
        }
        if (close) {
            close.style.display = isSaved || (isFailed && !task.store) ? 'inline-flex' : 'none';
            close.title = t('common.close');
            close.setAttribute('aria-label', t('common.close'));
        }
        this._updateFloatingBarsPosition();
        const saveKey = task.id ? `save:${task.id}` : 'save:pending';
        this.notificationCenter?.upsert(saveKey, {
            kind: 'save',
            status: isFailed ? 'error' : (isSaved ? 'done' : 'running'),
            title: title?.textContent || '',
            detail: status?.textContent || '',
            unread: isSaved || isFailed,
            actionLabel: isSaved ? t('notif.action.openLog') : (isFailed && task.store ? t('session.backgroundSave.retry') : null),
            actionPayload: isSaved && task.id
                ? { type: 'open_session', sessionId: task.id }
                : null,
            onAction: isFailed && task.store ? () => this._retryBackgroundSessionSave() : null,
        });
    }

    _hideBackgroundSessionSave(force = false) {
        const task = this._backgroundSessionSave;
        if (!task || (!force && task.status !== 'saved' && !(task.status === 'failed' && !task.store))) return;
        if (this._backgroundSessionSaveDismissTimer) {
            clearTimeout(this._backgroundSessionSaveDismissTimer);
            this._backgroundSessionSaveDismissTimer = null;
        }
        this._backgroundSessionSave = null;
        this._renderBackgroundSessionSave();
    }

    _showBackgroundSessionFinalizing(title) {
        if (this._backgroundSessionSaveDismissTimer) {
            clearTimeout(this._backgroundSessionSaveDismissTimer);
            this._backgroundSessionSaveDismissTimer = null;
        }
        this._backgroundSessionSave = {
            title: title || t('session.defaultTitle'),
            status: 'finalizing',
            error: '',
        };
        this._renderBackgroundSessionSave();
    }

    _showBackgroundSessionStopFailed(error) {
        if (!this._backgroundSessionSave || this._backgroundSessionSave.status !== 'finalizing') return;
        this._backgroundSessionSave.status = 'failed';
        this._backgroundSessionSave.error = error?.message || String(error);
        this._renderBackgroundSessionSave();
    }

    _startBackgroundSessionSave(task, stopAction) {
        if (this._backgroundSessionSaveDismissTimer) {
            clearTimeout(this._backgroundSessionSaveDismissTimer);
            this._backgroundSessionSaveDismissTimer = null;
        }
        const backgroundTask = {
            ...task,
            stopAction,
            status: 'saving',
            error: '',
        };
        this._backgroundSessionSave = backgroundTask;
        this._renderBackgroundSessionSave();

        // Let the newly reset Live screen paint before serializing a large
        // transcript. The detached SessionStore keeps this write isolated from
        // the next meeting's store.
        const schedule = window.requestAnimationFrame || ((callback) => setTimeout(callback, 0));
        schedule(() => setTimeout(() => this._runBackgroundSessionSave(backgroundTask), 0));
    }

    async _runBackgroundSessionSave(task) {
        try {
            if (task.teardownPromise) {
                await task.teardownPromise;
            }
            const result = await task.store.persist();
            if (result === 'failed') {
                throw new Error(task.store.lastPersistError || t('session.saveFailed'));
            }

            task.status = 'saved';
            if (this._backgroundSessionSave === task) {
                this._renderBackgroundSessionSave();
                this._backgroundSessionSaveDismissTimer = setTimeout(() => {
                    if (this._backgroundSessionSave === task) this._hideBackgroundSessionSave();
                }, 8000);
            } else {
                this._showToast(t('session.endedAndSaved', { title: task.title }), 'success');
            }

            // Refresh sessions list if user navigated to Meeting Logs (library) while save was in-flight
            if (getActivity() === 'library') {
                this._showSessions().catch((err) => {
                    console.error('[App] Failed to refresh sessions list after background save:', err);
                });
            }

            this._runPostSaveTasks(task).catch(err => {
                console.error('[App] Post-save meeting task failed:', err);
            });
        } catch (err) {
            task.status = 'failed';
            task.error = err?.message || String(err);
            if (this._backgroundSessionSave === task) {
                this._renderBackgroundSessionSave();
            } else {
                this._showToast(t('session.saveFailed'), 'error');
            }
        }
    }

    _retryBackgroundSessionSave() {
        const task = this._backgroundSessionSave;
        if (!task || task.status !== 'failed') return;
        task.status = 'saving';
        task.error = '';
        this._renderBackgroundSessionSave();
        this._runBackgroundSessionSave(task);
    }

    async _runPostSaveTasks(task) {
        const { id: savedId, stopAction } = task;
        // Yield to let the main UI paint and handle interactions before post-save background operations
        await new Promise(resolve => setTimeout(resolve, 50));

        const backupSettings = settingsManager.get();
        if (backupSettings.git_backup_auto_push === true
            && backupSettings.git_backup_commit_on_meeting_end !== false) {
            setTimeout(() => {
                this._runGitBackup({ push: true, reason: 'meeting-end' })
                    .catch(err => console.warn('[Git backup] post-meeting commit/push failed:', err));
            }, 100);
        }

        let savedJson = null;
        try {
            savedJson = (await invoke('read_session', { id: savedId }))?.json || null;
        } catch (err) {
            console.warn('[App] Could not read the just-saved session metadata:', err);
        }

        const settings = settingsManager.get();
        const shouldGenerateMinutes = stopAction.autoGenerateMinutes === true
            || this._isObsidianExportEnabledForSession(savedId);

        if (stopAction.autoRetranscript) {
            const { translationEngine, apiKey, providerLabel } = this._getRetranscriptionProvider(settings.translation_mode, settings);
            const canRunLocal = translationEngine === 'local'
                && this.isAppleSilicon
                && this._isLocalMlxReady;
            if ((translationEngine === 'local' && canRunLocal) || (translationEngine !== 'local' && apiKey)) {
                this._retranscribeSession(savedId, false, {
                    generateMinutes: shouldGenerateMinutes,
                    minutesLang: null,
                    customTitle: t('modal.stop.retranscriptLabel'),
                    durationSec: savedJson?.duration_sec,
                }).catch(err => console.error('[App] Auto retranscript error:', err));
                return;
            }

            this._showToast(
                translationEngine === 'local'
                    ? t('settings.engine.transcriptLocalUnavailable')
                    : t('retranscript.needProviderKey', { provider: providerLabel }),
                'warning',
            );
        }

        if (!shouldGenerateMinutes) return;
        try {
            const mLangs = this._getMinutesLangsForSession(savedJson || {});
            for (const mLang of mLangs) {
                await this._generateMeetingMinutesForSession(savedId, mLang);
            }
        } catch (minErr) {
            console.error('[App] Error creating minutes after background save:', minErr);
            await this._generateMeetingMinutesForSession(savedId, 'en');
        }
    }

    async stopSession(chosenTitle = null, chosenTags = null, chosenCustomerId = null, chosenProjectId = null, chosenCategory = null, chosenScope = null) {
        if (this._geminiReconnectTimer) {
            clearTimeout(this._geminiReconnectTimer);
            this._geminiReconnectTimer = null;
        }
        this._liveEngineGeneration++;

        // Stop the live state immediately, but keep the current SessionStore
        // and provider callbacks alive until the backend has drained every
        // already-accepted final result. Detaching first loses the final
        // SourceTranscript/Segment events emitted during gemini_realtime_stop.
        this.isRunning = false;
        this.isPaused = false;
        this._stopLiveDurationTimer();
        this._clearInactivityTimer();
        this._hideNetworkAlertBanner();
        this._updateStartButton();
        this._setEnginePillLocked(false);
        this._showBackgroundSessionFinalizing(chosenTitle || sessionStore.title || t('session.defaultTitle'));

        const teardownPromise = this._teardownCurrentCaptureAndEngine({
            preserveFinalResults: true,
        });
        this._activeCaptureTeardown = teardownPromise;
        teardownPromise.finally(() => {
            if (this._activeCaptureTeardown === teardownPromise) {
                this._activeCaptureTeardown = null;
            }
        });

        // gemini_realtime_stop waits for the accepted translation queue to
        // drain (with a bounded backend timeout). All final callbacks must be
        // handled before the store is detached or a new session is created.
        await teardownPromise;

        // Finalize only after the provider drain so late final output is part
        // of this session's last chunk and saved record.
        sessionStore.endChunk();

        const hadData = sessionStore.hasPersistableContent();
        const savedSessionId = sessionStore.id;

        if (chosenTitle) {
            sessionStore.title = chosenTitle;
        }
        if (chosenTags && Array.isArray(chosenTags)) {
            sessionStore.tags = chosenTags;
        }
        if (chosenCustomerId !== undefined) {
            sessionStore.customerId = chosenCustomerId;
        }
        if (chosenProjectId !== undefined) {
            sessionStore.projectId = chosenProjectId;
        }
        if (chosenCategory !== undefined) {
            sessionStore.category = chosenCategory;
        }
        if (chosenScope !== undefined && chosenScope !== null) {
            sessionStore.scope = chosenScope || 'work';
        }
        if (!this._liveMinutesTemplateManuallySelected) {
            const finalTemplateId = this._defaultLiveMinutesTemplateId(
                sessionStore.category,
                sessionStore.scope || 'work',
            );
            if (sessionStore.meetingMinutesTemplateId !== finalTemplateId) {
                const templateLang = this._getTemplateLanguage();
                const previousTemplateId = sessionStore.meetingMinutesTemplateId || 'standard';
                const previousTemplateContent = this._getNoteTemplate(previousTemplateId, templateLang);
                const currentContent = this._liveNotesEditor?.getContent() ?? sessionStore.notes ?? '';
                const finalDraftKey = sessionStore.minutesTemplateDraftKey(finalTemplateId, templateLang);

                const hasCustomNotes = Boolean(currentContent.trim()) && currentContent.trim() !== previousTemplateContent.trim();
                const hasTargetDraft = Object.prototype.hasOwnProperty.call(sessionStore.notesByMinutesTemplate, finalDraftKey);

                if (hasCustomNotes && !hasTargetDraft) {
                    sessionStore.notesByMinutesTemplate[finalDraftKey] = currentContent;
                }
                this._switchLiveMinutesTemplate(finalTemplateId, templateLang);
            }
        }

        let backgroundSave = null;
        if (!hadData) {
            this._showToast(t('session.noDataToSave'), 'info');
            this._hasUnsavedMeetingData = false;
        } else {
            backgroundSave = {
                id: savedSessionId,
                title: sessionStore.title || t('session.defaultTitle'),
                store: sessionStore.detachForBackgroundSave(),
                teardownPromise,
            };
            this._hasUnsavedMeetingData = false;
        }

        // Reset the remaining live state after the drained store has been
        // detached. The stop action itself has already been reflected in the
        // toolbar above while the provider was flushing final output.
        this._hadNetworkIssueInSession = false;
        this.sessionStartTime = null;
        this.recordingStartTime = null;
        this._pausedAt = null;
        this._totalPausedMs = 0;
        this._geminiLastOutputAt = 0;
        this._geminiLastAudioActivityAt = 0;
        this._geminiMonitorStartedAt = 0;
        this._stopLiveDurationTimer();
        this._clearInactivityTimer();
        this._updateLiveDurationDisplay();

        // Clear transcript UI back to fresh empty placeholder screen
        if (this.transcriptUI) {
            this.transcriptUI.clear();
            this.transcriptUI.showPlaceholder();
        }
        this.transcriptUI.removeStatusMessage();
        this._updateStatus('idle');

        // Reset live notes to template and clear metadata selectors.
        if (this._liveNotesEditor) {
            const template = this._getNoteTemplate();
            this._suppressLiveNoteDraft = true;
            this._liveNotesEditor.setContent(template);
            this._suppressLiveNoteDraft = false;
            sessionStore.notes = template;
        }
        this._resetNoteMetadataSelectors();

        const settings = settingsManager.get();
        sessionStore.init({
            engine: settings.translation_mode || 'gemini',
            sourceLang: settings.source_language || 'en',
            targetLang: settings.target_language || 'ja',
        });
        this._syncLiveMinutesTemplateSelector({ followCategory: true });
        this._syncLiveMeetingTitleInput();
        this._updateStartButton();
        this._setEnginePillLocked(false);

        return {
            id: hadData ? savedSessionId : null,
            backgroundSave,
        };
    }

    async _handleStopSessionAction(stopAction) {
        if (!stopAction) return;
        if (this._isStoppingSession) return;
        this._isStoppingSession = true;
        const btnStop = document.getElementById('btn-stop');
        if (btnStop) {
            btnStop.classList.add('disabled');
            btnStop.style.pointerEvents = 'none';
            btnStop.style.opacity = '0.5';
        }
        try {
            if (stopAction.discard) {
                await this.discardSession();
            } else {
                const stopResult = await this.stopSession(
                    stopAction.title,
                    stopAction.tags,
                    stopAction.customerId,
                    stopAction.projectId,
                    stopAction.category,
                    stopAction.scope
                );

                const obsidianSettings = settingsManager.get();
                const stoppedSessionId = stopResult?.backgroundSave?.id || sessionStore.id;
                if (obsidianSettings.obsidian_export_enabled === true && stoppedSessionId) {
                    const excluded = new Set(obsidianSettings.obsidian_export_excluded_sessions || []);
                    if (stopAction.saveToObsidian) excluded.delete(stoppedSessionId);
                    else excluded.add(stoppedSessionId);
                    await settingsManager.save({ obsidian_export_excluded_sessions: [...excluded] });
                }

                if (stopResult?.backgroundSave) {
                    this._startBackgroundSessionSave(stopResult.backgroundSave, stopAction);
                } else {
                    this._hideBackgroundSessionSave(true);
                }
            }
        } catch (err) {
            console.error('[App] Stop session error:', err);
            this._showBackgroundSessionStopFailed(err);
            this._showToast(t('session.stopError', { error: err }), 'error');
        } finally {
            this._isStoppingSession = false;
            if (btnStop) {
                btnStop.classList.remove('disabled');
                btnStop.style.pointerEvents = '';
                btnStop.style.opacity = '';
            }
            if (this._pendingUpdateReadyBanner) {
                const pendingVer = this._pendingUpdateReadyBanner;
                this._pendingUpdateReadyBanner = null;
                setTimeout(() => this._showUpdateReadyBanner(pendingVer), 1200);
            }
        }
    }

    async discardSession() {
        const wasRunning = this.isRunning;

        // Discard is a terminal action for the current live session. Mark it
        // idle before awaiting engine shutdown so the toolbar never advertises
        // "Continue" while the discarded session is being torn down.
        this.isRunning = false;
        this.isPaused = false;
        this._liveEngineGeneration++;
        if (this._geminiReconnectTimer) {
            clearTimeout(this._geminiReconnectTimer);
            this._geminiReconnectTimer = null;
        }
        this._hideNetworkAlertBanner();
        this._setEnginePillLocked(false);
        this._hasUnsavedMeetingData = false;
        this.sessionStartTime = null;
        this.recordingStartTime = null;
        this._pausedAt = null;
        this._totalPausedMs = 0;
        this._geminiLastOutputAt = 0;
        this._geminiLastAudioActivityAt = 0;
        this._geminiMonitorStartedAt = 0;
        this._stopLiveDurationTimer();
        this._clearInactivityTimer();
        this._updateStartButton();

        if (wasRunning) {
            await this._stopTranslationEngine();
        }

        this.transcriptUI.clearProvisional();
        if (this._sonioxOriginalQueue) this._sonioxOriginalQueue.length = 0;

        try {
            await sessionStore.discard();
            this._showToast(t('session.discardSuccess'), 'info');
        } catch (err) {
            this._showToast(t('session.discardError', { error: err }), 'error');
            this._updateStatus('error');
            return;
        }

        if (this.transcriptUI) {
            this.transcriptUI.clear();
            this.transcriptUI.showPlaceholder();
        }
        if (this._liveNotesEditor) {
            const template = this._getNoteTemplate();
            this._suppressLiveNoteDraft = true;
            this._liveNotesEditor.setContent(template);
            this._suppressLiveNoteDraft = false;
            sessionStore.notes = template;
        }
        this._resetNoteMetadataSelectors();

        const settings = settingsManager.get();
        sessionStore.init({
            engine: settings.translation_mode || 'gemini',
            sourceLang: settings.source_language || 'en',
            targetLang: settings.target_language || 'ja',
        });
        this._syncLiveMinutesTemplateSelector({ followCategory: true });
        this._syncLiveMeetingTitleInput();
        this._updateStatus('idle');
        this._updateStartButton();
        if (this._pendingUpdateReadyBanner) {
            const pendingVer = this._pendingUpdateReadyBanner;
            this._pendingUpdateReadyBanner = null;
            setTimeout(() => this._showUpdateReadyBanner(pendingVer), 1200);
        }
    }

    _sleep(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    // Persist the session on the way out. endSession() first (cheap local write
    // that finalizes the file), then best-effort engine teardown via pause().
    // Both are idempotent, so running this more than once is harmless.
    async _flushOnExit() {
        try { await sessionStore.endSession(); } catch (e) { console.error('[App] exit flush (endSession) failed:', e); }
        try { await this.pause(); } catch (e) { console.error('[App] exit flush (pause) failed:', e); }
        try { await this._runGitBackup({ push: false }); } catch (e) { console.warn('[Git backup] exit backup failed:', e); }
    }

    // Two close routes, one flush:
    //  • window ✕ / appWindow.close() → onCloseRequested (frontend)
    //  • Cmd+Q / Dock quit → Rust RunEvent::ExitRequested emits 'app-exit-requested'
    // Both flush (raced against a 3s deadline so a hung engine can't wedge the
    // app) then exit_app, which force-exits the process cleanly in Rust.
    async _bindCloseHooks() {
        // macOS normally consumes Cmd+Q before WebView receives it, but keep a
        // capture-phase guard for environments where the shortcut is delivered
        // to the frontend (including the Dev app's WebView inspector).
        window.addEventListener('keydown', async (event) => {
            if (!event.metaKey || event.key.toLowerCase() !== 'q') return;

            event.preventDefault();
            event.stopImmediatePropagation();
            if (this._closing) return;

            const now = Date.now();
            const confirmed = this._lastQuitShortcutAt
                && now - this._lastQuitShortcutAt <= 2000;
            this._lastQuitShortcutAt = now;
            if (!confirmed) {
                this._showToast(t('app.quitConfirm'), 'warning');
                return;
            }

            this._closing = true;
            await Promise.race([this._flushOnExit(), this._sleep(3000)]);
            try { await invoke('exit_app'); } catch {}
        }, true);

        await this.appWindow.onCloseRequested(async (event) => {
            if (this._closing) return;

            // Cmd+Q can arrive as a window close request on macOS. Mirror the
            // native ExitRequested guard here as well so that route cannot
            // bypass the double-press protection.
            if (!this._immediateCloseRequested) {
                const now = Date.now();
                const confirmed = this._lastCloseRequestAt
                    && now - this._lastCloseRequestAt <= 2000;
                this._lastCloseRequestAt = now;
                if (!confirmed) {
                    event.preventDefault();
                    this._showToast(t('app.quitConfirm'), 'warning');
                    return;
                }
            } else {
                this._immediateCloseRequested = false;
            }

            this._closing = true;
            event.preventDefault();
            await Promise.race([this._flushOnExit(), this._sleep(3000)]);
            try {
                await invoke('exit_app');
            } catch {
                try { await this.appWindow.destroy(); } catch {}
            }
        });

        await this.appWindow.listen('app-quit-confirmation-needed', () => {
            this._showToast(t('app.quitConfirm'), 'warning');
        });

        await this.appWindow.listen('app-exit-requested', async () => {
            if (this._closing) return;
            this._closing = true;
            await Promise.race([this._flushOnExit(), this._sleep(3000)]);
            try { await invoke('exit_app'); } catch {}
        });
    }

    async _bindAudioTranscriptProgressEvents() {
        await this.appWindow.listen('audio-transcript-progress', ({ payload }) => {
            const active = this._activeRetranscribe;
            if (!active || !payload || payload.id !== active.id) return;

            const validStages = ['upload', 'transcribe', 'save', 'minutes'];
            const stage = validStages.includes(payload.stage) ? payload.stage : active.stage;
            const percent = Number.isFinite(Number(payload.percent))
                ? Math.max(0, Math.min(98, Number(payload.percent)))
                : active.percent;
            // Backend progress events are intentionally locale-neutral at the
            // UI boundary. Rust currently emits operational messages in one
            // language, so never copy payload.message directly into the UI.
            const message = this._getLocalizedAudioTranscriptProgress(stage, active);
            active.backendProgress = true;
            active.progressBaseText = message;
            this._setRetranscriptProgress(stage, message, percent, active.customTitle);
        });
    }

    _getLocalizedAudioTranscriptProgress(stage, active) {
        const isLocal = active?.transcriptEngine === 'local';
        const provider = t(`settings.engine.${active?.transcriptEngine || 'gemini'}`);
        if (stage === 'upload') {
            return t(isLocal
                ? 'retranscript.progress.uploadingLocal'
                : 'retranscript.progress.uploadingProvider', { provider });
        }
        if (stage === 'save') {
            return t(active?.isImport
                ? 'retranscript.progress.savingImport'
                : 'retranscript.progress.saving');
        }
        if (stage === 'minutes') return t('retranscript.step.minutes');
        return t(isLocal
            ? 'retranscript.progress.transcribingLocal'
            : 'retranscript.progress.transcribingProvider', { provider });
    }

    _updateRetranscriptEngineLabels(active = this._activeRetranscribe) {
        const isLocal = active?.transcriptEngine === 'local';
        const provider = t(`settings.engine.${active?.transcriptEngine || 'gemini'}`);
        const labels = isLocal
            ? { upload: 'retranscript.step.uploadLocal', transcribe: 'retranscript.step.transcribeLocal' }
            : { upload: 'retranscript.step.uploadProvider', transcribe: 'retranscript.step.transcribeProvider' };
        Object.entries(labels).forEach(([stepName, key]) => {
            const step = document.querySelector(`[data-retranscript-step="${stepName}"]`);
            const text = step?.querySelector('.step-text');
            if (!text) return;
            text.dataset.i18n = key;
            text.textContent = t(key, { provider });
        });
    }

    async _bindStorageMigrationProgressEvents() {
        await this.appWindow.listen('storage-migration-progress', ({ payload }) => {
            if (!this._storageMigrationBusy || !payload) return;
            const statusEl = document.getElementById('storage-migration-status');
            if (!statusEl) return;
            const total = Number(payload.total_files || 0);
            const percent = Math.max(0, Math.min(100, Number(payload.percent || 0)));
            const message = payload.stage === 'preparing'
                ? t('settings.storage.preparingMigrate', { count: total })
                : payload.stage === 'done'
                    ? t('settings.storage.processedFiles', { count: total })
                    : t('settings.storage.migratingData');
            statusEl.style.display = 'block';
            statusEl.classList.remove('is-error');
            statusEl.textContent = total > 0
                ? `${message} ${percent}%`
                : message;
            statusEl.setAttribute('aria-valuenow', String(percent));
            statusEl.setAttribute('aria-valuetext', `${completed}/${total} file`);
        });
    }

    _startLiveDurationTimer() {
        if (this._liveDurationTimer) clearInterval(this._liveDurationTimer);
        this._updateLiveDurationDisplay();
        this._liveDurationTimer = setInterval(() => {
            this._updateLiveDurationDisplay();
        }, 1000);
    }

    _stopLiveDurationTimer() {
        if (this._liveDurationTimer) {
            clearInterval(this._liveDurationTimer);
            this._liveDurationTimer = null;
        }
        this._updateLiveDurationDisplay();
    }

    _updateLiveDurationDisplay() {
        const badge = document.getElementById('live-meeting-duration');
        const text = document.getElementById('live-duration-text');
        if (!badge || !text) return;

        if (!this.sessionStartTime) {
            badge.className = 'live-duration-badge is-idle';
            text.textContent = '00:00:00';
            badge.title = t('duration.default');
            return;
        }

        const now = this.isPaused && this._pausedAt !== null ? this._pausedAt : Date.now();
        const elapsed = Math.max(0, Math.floor((now - this.sessionStartTime.getTime() - this._totalPausedMs) / 1000));
        const hrs = Math.floor(elapsed / 3600);
        const mins = Math.floor((elapsed % 3600) / 60);
        const secs = elapsed % 60;
        const p = (n) => String(n).padStart(2, '0');
        text.textContent = `${p(hrs)}:${p(mins)}:${p(secs)}`;

        if (this.isRunning) {
            badge.className = 'live-duration-badge is-running';
            badge.title = t('duration.running', { time: text.textContent });
        } else if (this.isPaused) {
            badge.className = 'live-duration-badge is-paused';
            badge.title = t('duration.paused', { time: text.textContent });
        } else {
            badge.className = 'live-duration-badge is-idle';
            badge.title = t('duration.default');
        }
    }

    _updateStartButton() {
        this._updateLiveDurationDisplay();

        const btnStart = document.getElementById('btn-start');
        const iconPlay = document.getElementById('icon-play');
        const iconPause = document.getElementById('icon-pause');
        const labelStart = document.getElementById('btn-start-label');

        const btnStop = document.getElementById('btn-stop');
        const iconStopSq = document.getElementById('icon-stop-sq');
        const iconSaveFloppy = document.getElementById('icon-save-floppy');
        const labelStop = document.getElementById('btn-stop-label');

        if (!btnStart) return;

        if (this.isRunning) {
            // Running -> "Tạm dừng"
            btnStart.className = 'primary-action-btn running-state';
            if (iconPlay) iconPlay.style.display = 'none';
            if (iconPause) iconPause.style.display = 'block';
            if (labelStart) labelStart.innerHTML = t('button.pause');
            btnStart.title = t('button.pause.title');

            if (btnStop) {
                btnStop.style.display = 'inline-flex';
                btnStop.className = 'action-btn btn-stop-action';
                if (iconStopSq) iconStopSq.style.display = 'block';
                if (iconSaveFloppy) iconSaveFloppy.style.display = 'none';
                if (labelStop) labelStop.innerHTML = t('button.saveStop');
                btnStop.title = t('button.saveStop.title');
            }
        } else if (this.isPaused) {
            // Paused -> "Tiếp tục"
            btnStart.className = 'primary-action-btn paused-state';
            if (iconPlay) iconPlay.style.display = 'block';
            if (iconPause) iconPause.style.display = 'none';
            if (labelStart) labelStart.innerHTML = t('button.continue');
            btnStart.title = t('button.continue.title');

            if (btnStop) {
                btnStop.style.display = 'inline-flex';
                btnStop.className = 'action-btn btn-stop-action';
                if (iconStopSq) iconStopSq.style.display = 'block';
                if (iconSaveFloppy) iconSaveFloppy.style.display = 'none';
                if (labelStop) labelStop.innerHTML = t('button.saveStop');
                btnStop.title = t('button.saveStop.title');
            }
        } else if (this._hasUnsavedMeetingData) {
            // Stopped with data -> Start btn resets to "Bắt đầu", Stop btn transitions to "Lưu Log"
            btnStart.className = 'primary-action-btn';
            if (iconPlay) iconPlay.style.display = 'block';
            if (iconPause) iconPause.style.display = 'none';
            if (labelStart) labelStart.innerHTML = t('button.start');
            btnStart.title = t('button.start.title');

            if (btnStop) {
                btnStop.style.display = 'inline-flex';
                btnStop.className = 'action-btn btn-stop-action is-save-log';
                if (iconStopSq) iconStopSq.style.display = 'none';
                if (iconSaveFloppy) iconSaveFloppy.style.display = 'block';
                if (labelStop) labelStop.textContent = t('button.saveLog');
                btnStop.title = t('button.saveLog.title');
            }
        } else {
            // Idle (Initial / No data) -> "Bắt đầu", Stop button hidden
            btnStart.className = 'primary-action-btn';
            if (iconPlay) iconPlay.style.display = 'block';
            if (iconPause) iconPause.style.display = 'none';
            if (labelStart) labelStart.innerHTML = t('button.start');
            btnStart.title = t('button.start.title');

            if (btnStop) {
                btnStop.style.display = 'none';
            }
        }
    }

    // ─── Transcript Persistence ───────────────────────────────

    _formatDuration(ms) {
        const totalSec = Math.floor(ms / 1000);
        const min = Math.floor(totalSec / 60);
        const sec = totalSec % 60;
        return `${min}m ${sec}s`;
    }

    async _saveTranscriptFile() {
        const startMs = this.recordingStartTime || Date.now();
        const durationMs = Date.now() - startMs;
        const duration = this._formatDuration(durationMs);

        // Use session metadata captured at start()
        const sourceLang = this.sessionSourceLang || document.getElementById('quick-select-source-lang')?.value || 'auto';
        const targetLang = this.sessionTargetLang || document.getElementById('quick-select-target-lang')?.value || 'ja';
        const mode = this.sessionMode || 'one_way';

        const content = this.transcriptUI.getFullSessionText({
            model: this.translationMode === 'soniox' ? 'Soniox Cloud API' : 'Local MLX Whisper',
            sourceLang,
            targetLang,
            duration,
            mode,
            audioSource: this.currentSource,
        });

        if (!content) return;

        try {
            const path = await invoke('save_transcript', { content });
            const filename = path.split('/').pop();
            this._showToast(`Saved: ${filename}`, 'success');
        } catch (err) {
            console.error('Failed to save transcript:', err);
            this._showToast('Failed to save transcript', 'error');
        }
    }

    // ─── Status ────────────────────────────────────────────

    _updateStatus(status) {
        switch (status) {
            case 'connecting':
            case 'disconnected':
            case 'idle':
                setLiveBadge('waiting');
                break;
            case 'connected':
            case 'listening':
                setLiveBadge('listening');
                break;
            case 'error':
                setLiveBadge('error');
                break;
            default:
                setLiveBadge(this.isRunning ? 'listening' : 'waiting');
        }
    }

    // ─── Window Position ───────────────────────────────────

    async _saveWindowPosition() {
        try {
            const factor = await this.appWindow.scaleFactor();
            const pos = await this.appWindow.outerPosition();
            const size = await this.appWindow.innerSize();
            // Save logical coordinates (physical / scaleFactor)
            localStorage.setItem('window_state', JSON.stringify({
                x: Math.round(pos.x / factor),
                y: Math.round(pos.y / factor),
                width: Math.round(size.width / factor),
                height: Math.round(size.height / factor),
            }));
        } catch (err) {
            console.error('Failed to save window position:', err);
        }
    }

    async _restoreWindowPosition() {
        try {
            const saved = localStorage.getItem('window_state');
            if (!saved) return;

            const state = JSON.parse(saved);
            const { LogicalPosition, LogicalSize } = window.__TAURI__.window;

            // Validate — don't restore if position seems off-screen
            if (state.x < -100 || state.y < -100 || state.x > 5000 || state.y > 3000) {
                console.warn('Saved window position looks off-screen, skipping restore');
                localStorage.removeItem('window_state');
                return;
            }

            if (state.width && state.height && state.width >= 300 && state.height >= 100) {
                await this.appWindow.setSize(new LogicalSize(state.width, state.height));
            }
            if (state.x !== undefined && state.y !== undefined) {
                await this.appWindow.setPosition(new LogicalPosition(state.x, state.y));
            }
        } catch (err) {
            console.error('Failed to restore window position:', err);
            localStorage.removeItem('window_state');
        }
    }

    // ─── Pin / Unpin (Always on Top) ────────────────────

    async _togglePin() {
        this.isPinned = !this.isPinned;
        await this.appWindow.setAlwaysOnTop(this.isPinned);
        localStorage.setItem('is_pinned', this.isPinned ? 'true' : 'false');
        const btn = document.getElementById('btn-pin');
        if (btn) btn.classList.toggle('active', this.isPinned);
        this._showToast(this.isPinned ? t('toolbar.pinned') : t('toolbar.unpinned'), 'success');
    }

    // ─── Compact Mode ───────────────────────────────

    _toggleCompact() {
        // Unified with auto-hide in ui-shell — one chrome hide/show mechanism.
        this.isCompact = toggleManualCompact();
    }

    _setViewMode(mode) {
        if (!mode) return;
        this.currentViewMode = mode;
        this.transcriptUI.configure({ viewMode: mode });
        const selectView = document.getElementById('select-view-mode');
        if (selectView) selectView.value = mode;
    }

    _toggleViewMode() {
        const isDual = this.transcriptUI.viewMode === 'dual' || this.transcriptUI.viewMode === 'both';
        const newMode = isDual ? 'translation' : 'dual';
        this._setViewMode(newMode);
    }

    /**
     * Serialize quick language changes. Change events can arrive while the
     * previous settings write is still in flight; reading the current selects
     * here prevents a fast source/target toggle from restoring stale values.
     */
    _saveQuickLanguageSettings(changes) {
        this._quickLanguageUpdate = this._quickLanguageUpdate
            .catch(() => {})
            .then(async () => {
                const next = { ...settingsManager.get(), ...changes };
                const sourceSelect = document.getElementById('quick-select-source-lang');
                const targetSelect = document.getElementById('quick-select-target-lang');
                if (sourceSelect?.value) next.source_language = sourceSelect.value;
                if (targetSelect?.value) next.target_language = targetSelect.value;
                await settingsManager.save(next);
                return next;
            });
        return this._quickLanguageUpdate;
    }

    /**
     * Stop only the translation provider while leaving the shared audio
     * capture alive. Reconnects detach old callbacks immediately; Pause/Save
     * keeps Gemini callbacks until already accepted translations are drained.
     */
    async _disconnectLiveEngine({ preserveFinalResults = false } = {}) {
        this._stopGeminiWatchdog();
        if (this._geminiReconnectTimer) {
            clearTimeout(this._geminiReconnectTimer);
            this._geminiReconnectTimer = null;
        }
        if (this.geminiClient) {
            const client = this.geminiClient;
            this.geminiClient = null;
            const detachCallbacks = () => {
                client.onStatusChange = () => {};
                client.onSegment = () => {};
                client.onSourceFinal = () => {};
                client.onTranslationFailed = () => {};
                client.onProvisional = () => {};
                client.onError = () => {};
                client.onClosed = () => {};
            };
            // Pause/Save keeps callbacks alive while the backend drains already
            // accepted translations. Reconnect/hot-swap detaches immediately
            // so an old provider cannot write into the next chunk.
            if (!preserveFinalResults) detachCallbacks();
            try { await client.disconnect(); } catch (err) {
                console.warn('[Gemini Realtime] Error stopping old client:', err);
            }
            if (preserveFinalResults) detachCallbacks();
        }
        if (this.openAiClient) {
            const client = this.openAiClient;
            this.openAiClient = null;
            client.onStatusChange = () => {};
            client.onSegment = () => {};
            client.onSourceProvisional = () => {};
            client.onProvisional = () => {};
            client.onError = () => {};
            client.onClosed = () => {};
            try { await client.disconnect(); } catch (err) {
                console.warn('[OpenAI Realtime] Error stopping old client:', err);
            }
            if (this.openAiOutputQueue) {
                this.openAiOutputQueue.close();
                this.openAiOutputQueue = null;
            }
        }
        if (this.qwenClient) {
            const client = this.qwenClient;
            this.qwenClient = null;
            client.onStatusChange = () => {};
            client.onSegment = () => {};
            client.onProvisional = () => {};
            client.onError = () => {};
            client.onClosed = () => {};
            try { await client.disconnect(); } catch (err) {
                console.warn('[Qwen Realtime] Error stopping old client:', err);
            }
        }
        try {
            sonioxClient.disconnect();
            if (this._sonioxOriginalQueue) {
                for (const pending of this._sonioxOriginalQueue) {
                    this.transcriptUI.addTranslation('', pending.pendingId);
                }
                this._sonioxOriginalQueue.length = 0;
            }
        } catch {}

        try {
            await invoke('stop_local_pipeline');
        } catch {}
        this.localPipelineReady = false;
        this.transcriptUI.clearProvisional();
    }

    /**
     * Reconnect the current provider in order, so rapid language and
     * translate/no-translate toggles cannot leave multiple providers sending
     * results into the same transcript.
     */
    _restartLiveEngineForSettings() {
        const generation = ++this._liveEngineGeneration;
        if (this._geminiReconnectTimer) {
            clearTimeout(this._geminiReconnectTimer);
            this._geminiReconnectTimer = null;
        }
        this._liveEngineRestart = this._liveEngineRestart
            .catch(() => {})
            .then(async () => {
                if (!this.isRunning || generation !== this._liveEngineGeneration) return;
                const settings = settingsManager.get();

                // A language change starts a new persisted chunk. This keeps
                // the old transcript visible and prevents its language from
                // being misrepresented by the new session-level setting.
                sessionStore.endChunk();
                await sessionStore.persist();
                sessionStore.beginChunk({
                    engine: this.translationMode,
                    sourceLang: settings.source_language || this.sessionSourceLang || 'auto',
                    targetLang: settings.target_language || this.sessionTargetLang || 'none',
                });
                if (this.translationMode === 'local') {
                    // Local MLX needs Python process and its audio capture restarted
                    await this._stopTranslationEngine();
                } else {
                    // For cloud realtime engines (Gemini, Soniox, OpenAI, Qwen),
                    // only disconnect and reconnect the network socket.
                    // DO NOT stop audio capture! Keeping CoreAudio active ensures:
                    // 1. Meeting audio recording (.wav) continues 100% uninterrupted.
                    // 2. The macOS microphone privacy indicator never flickers on/off.
                    await this._disconnectLiveEngine();
                }
                if (!this.isRunning || generation !== this._liveEngineGeneration) return;
                await this._startTranslationEngine(settings);
            });
        return this._liveEngineRestart;
    }

    async _handleQuickSourceLangChange(srcLang) {
        const s = await this._saveQuickLanguageSettings({ source_language: srcLang });
        const srcName = this._getQuickLangName(srcLang);
        this._showToast(t('toast.sourceLanguage', { language: srcName }), 'info');
        const langEl = document.getElementById('live-lang');
        if (langEl) {
            const tgtName = this._getQuickLangName(s.target_language || 'none');
            langEl.textContent = `${srcName} → ${tgtName}`;
        }
        if (this.isRunning) await this._restartLiveEngineForSettings();
    }

    async _handleQuickTargetLangChange(tgtLang) {
        const s = await this._saveQuickLanguageSettings({ target_language: tgtLang });
        if (this.transcriptUI) {
            this.transcriptUI.configure({ targetLanguage: tgtLang });
        }
        const tgtName = this._getQuickLangName(tgtLang);
        if (tgtLang === 'none') {
            if (this.transcriptUI.viewMode !== 'original') {
                this._viewModeBeforeNoTranslation = this.transcriptUI.viewMode;
            }
            this._forcedOriginalForNoTranslation = true;
            const selectViewMode = document.getElementById('select-view-mode');
            if (selectViewMode) selectViewMode.value = 'original';
            this._setViewMode('original');
            this._showToast(t('toast.noTranslation'), 'info');
        } else {
            if (this._forcedOriginalForNoTranslation) {
                this._forcedOriginalForNoTranslation = false;
                this._setViewMode(this._viewModeBeforeNoTranslation || 'dual');
                this._viewModeBeforeNoTranslation = null;
            }
            this._showToast(t('toast.targetLanguage', { language: tgtName }), 'info');
        }
        const langEl = document.getElementById('live-lang');
        if (langEl) {
            const srcName = this._getQuickLangName(s.source_language || 'vi');
            langEl.textContent = `${srcName} → ${tgtName}`;
        }
        if (this.isRunning) await this._restartLiveEngineForSettings();
    }

    async _handleQuickLangSwap() {
        const current = settingsManager.get();
        const curSrc = current.source_language || 'vi';
        const curTgt = current.target_language || 'ja';

        if (curTgt === 'none') {
            this._showToast(t('toast.swapBlocked'), 'warning');
            return;
        }

        const newSrc = curTgt;
        let newTgt = curSrc === 'auto' ? 'en' : curSrc;

        const quickSrc = document.getElementById('quick-select-source-lang');
        const quickTgt = document.getElementById('quick-select-target-lang');

        if (quickSrc) quickSrc.value = newSrc;
        if (quickTgt) quickTgt.value = newTgt;

        await this._saveQuickLanguageSettings({
            source_language: newSrc,
            target_language: newTgt,
        });
        if (this.transcriptUI) {
            this.transcriptUI.configure({ targetLanguage: newTgt });
        }
        const newSrcName = this._getQuickLangName(newSrc);
        const newTgtName = this._getQuickLangName(newTgt);
        this._showToast(t('toast.swapped', { source: newSrcName, target: newTgtName }), 'success');

        const langEl = document.getElementById('live-lang');
        if (langEl) {
            langEl.textContent = `${newSrcName} → ${newTgtName}`;
        }

        if (this.isRunning) await this._restartLiveEngineForSettings();
    }

    async _setTranslationTiming(timing) {
        const s = settingsManager.get();
        s.translation_timing = timing;
        if (timing === 'realtime') {
            s.endpoint_delay = 500;
        } else {
            s.endpoint_delay = 3000;
        }
        const selectTiming = document.getElementById('select-translation-timing');
        if (selectTiming) selectTiming.value = timing;
        await settingsManager.save(s);
        this._showToast(timing === 'realtime' ? t('toolbar.timingRealtime') : t('toolbar.timingSentence'), 'info');
    }

    _adjustFontSize(delta) {
        const current = this.transcriptUI.fontSize || 16;
        const newSize = Math.max(12, Math.min(140, current + delta));
        this.transcriptUI.configure({ fontSize: newSize });

        // Update display
        const display = document.getElementById('font-size-display');
        if (display) display.textContent = newSize;

        // Sync with settings input
        const fontSizeInput = document.getElementById('input-font-size') || document.getElementById('range-font-size');
        if (fontSizeInput) fontSizeInput.value = newSize;
    }

    // ─── Toast ─────────────────────────────────────────────

    // ─── Session History ───────────────────────────────────

    // ─── Session History / Meeting Logs ───────────────────

    _updateBatchSelectionUI() {
        if (!this._selectedSessionIds) this._selectedSessionIds = new Set();
        const count = this._selectedSessionIds.size;
        const listEl = document.getElementById('sessions-list');
        if (!listEl) return;
        listEl.classList.toggle('has-selection', count > 0);
        const countEl = listEl.querySelector('[data-selected-count]');
        const batchBtn = listEl.querySelector('[data-batch-delete]');
        const selectAllChk = listEl.querySelector('#chk-select-all-sessions');
        const filteredIds = new Set((this._filteredSessions || []).map(s => s.id));
        const selectedInFiltered = [...this._selectedSessionIds].filter(id => filteredIds.has(id)).length;

        if (countEl) countEl.textContent = t('logsTable.selectedCount', { count });
        if (batchBtn) batchBtn.disabled = count === 0;
        if (selectAllChk) {
            selectAllChk.checked = filteredIds.size > 0 && selectedInFiltered === filteredIds.size;
            selectAllChk.indeterminate = selectedInFiltered > 0 && selectedInFiltered < filteredIds.size;
        }
    }

    _selectedValues(select) {
        return Array.from(select?.selectedOptions || []).map(option => option.value).filter(Boolean);
    }

    async _deleteSelectedSessions() {
        if (this._selectedSessionIds.size === 0) return;
        const ids = Array.from(this._selectedSessionIds);
        const count = ids.length;

        if (ids.includes(sessionStore.id)) {
            this._showToast(t('session.deleteRunningError'), 'error');
            return;
        }

        const agreed = await this._promptConfirmDelete({
            title: t('modal.delete.title'),
            message: t('modal.delete.confirmBatch', { count }),
            confirmText: t('modal.delete.confirm'),
        });
        if (!agreed) return;

        try {
            await invoke('delete_sessions', { ids });
            this._selectedSessionIds.clear();
            this._sessionSelectionAnchorId = null;
            this._showToast(t('modal.delete.batchSuccess', { count }), 'success');
            await this._showSessions();
        } catch (err) {
            this._showToast(t('modal.delete.failed', { error: err }), 'error');
        }
    }

    async _promptSaveMeeting(isStopping = false) {
        const modal = document.getElementById('modal-save-meeting');
        const input = document.getElementById('input-meeting-title');
        if (!modal || !input) return;

        const defaultTitle = sessionStore.title || this._formatDefaultMeetingTitle(this.sessionStartTime || this.recordingStartTime);
        input.value = defaultTitle;
        modal.style.display = 'flex';
        input.focus();
        input.select();

        return new Promise((resolve) => {
            const onConfirm = async () => {
                cleanup();
                const chosenTitle = input.value.trim() || defaultTitle;
                sessionStore.title = chosenTitle;
                if (sessionStore.id) {
                    await sessionStore.persist();
                    try {
                        await invoke('update_session_title', { id: sessionStore.id, title: chosenTitle });
                    } catch {}
                }
                modal.style.display = 'none';
                this._showToast(t('session.savedTitle', { title: chosenTitle }), 'success');
                resolve(chosenTitle);
            };
            const onCancel = () => {
                cleanup();
                modal.style.display = 'none';
                resolve(null);
            };
            const onKeyDown = (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    onConfirm();
                } else if (e.key === 'Escape') {
                    e.preventDefault();
                    onCancel();
                }
            };
            const cleanup = () => {
                document.getElementById('btn-confirm-save-meeting')?.removeEventListener('click', onConfirm);
                document.getElementById('btn-cancel-save-meeting')?.removeEventListener('click', onCancel);
                document.getElementById('btn-close-save-meeting')?.removeEventListener('click', onCancel);
                input.removeEventListener('keydown', onKeyDown);
            };

            document.getElementById('btn-confirm-save-meeting')?.addEventListener('click', onConfirm);
            document.getElementById('btn-cancel-save-meeting')?.addEventListener('click', onCancel);
            document.getElementById('btn-close-save-meeting')?.addEventListener('click', onCancel);
            input.addEventListener('keydown', onKeyDown);
        });
    }

    async _renameSession(id, currentTitle = '') {
        const modal = document.getElementById('modal-rename-meeting');
        const input = document.getElementById('input-rename-meeting-title');
        if (!modal || !input) return;

        input.value = currentTitle;
        modal.style.display = 'flex';
        input.focus();
        input.select();

        return new Promise((resolve) => {
            const onConfirm = async () => {
                cleanup();
                const newTitle = input.value.trim();
                if (newTitle && newTitle !== currentTitle) {
                    try {
                        await invoke('update_session_title', { id, title: newTitle });
                        if (this._currentViewedSession && this._currentViewedSession.id === id) {
                            const titleEl = document.getElementById('session-viewer-title');
                            if (titleEl) titleEl.textContent = newTitle;
                        }
                        if (this._sessionAudioId === id) {
                            this._sessionAudioTitle = newTitle;
                            this._syncSessionMiniPlayerUI();
                        }
                        this._showToast(t('modal.rename.success'), 'success');
                        await this._showSessions();
                    } catch (err) {
                        this._showToast(t('modal.rename.failed', { error: err }), 'error');
                    }
                }
                modal.style.display = 'none';
                resolve(newTitle);
            };
            const onCancel = () => {
                cleanup();
                modal.style.display = 'none';
                resolve(null);
            };
            const onKeyDown = (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    onConfirm();
                } else if (e.key === 'Escape') {
                    e.preventDefault();
                    onCancel();
                }
            };
            const cleanup = () => {
                document.getElementById('btn-confirm-rename-meeting')?.removeEventListener('click', onConfirm);
                document.getElementById('btn-cancel-rename-meeting')?.removeEventListener('click', onCancel);
                document.getElementById('btn-close-rename-meeting')?.removeEventListener('click', onCancel);
                input.removeEventListener('keydown', onKeyDown);
            };

            document.getElementById('btn-confirm-rename-meeting')?.addEventListener('click', onConfirm);
            document.getElementById('btn-cancel-rename-meeting')?.addEventListener('click', onCancel);
            document.getElementById('btn-close-rename-meeting')?.addEventListener('click', onCancel);
            input.addEventListener('keydown', onKeyDown);
        });
    }

    _formatDefaultMeetingTitle(dateObj) {
        const d = dateObj ? new Date(dateObj) : new Date();
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        const hh = String(d.getHours()).padStart(2, '0');
        const mm = String(d.getMinutes()).padStart(2, '0');
        return `MM_${y}${m}${day}_${hh}:${mm}`;
    }

    _stopSessionAudioPlayback() {
        this._stopSessionPlayerProgressLoop();
        if (this._sessionAudioElement) this._sessionAudioElement.pause();
        this._sessionAudioElement = null;
        this._sessionAudioId = null;
        this._sessionAudioTitle = null;
        this._resetSessionPlayerUI();
    }

    _getSessionAudioTitle(id) {
        const currentJsonTitle = this._currentSessionJson?.id === id ? this._currentSessionJson.title : '';
        const viewerTitle = this._currentViewedSession?.id === id && document.getElementById('session-viewer-title')?.textContent !== id
            ? document.getElementById('session-viewer-title')?.textContent
            : '';
        const cachedTitle = (this._cachedSessions || []).find(session => session.id === id)?.title;
        return currentJsonTitle || viewerTitle || cachedTitle || id;
    }

    _getSessionDuration(id) {
        const cachedDuration = (this._cachedSessions || []).find(session => session.id === id)?.duration_sec;
        const currentDuration = this._currentSessionJson?.id === id ? this._currentSessionJson.duration_sec : 0;
        const duration = Number(cachedDuration || currentDuration || 0);
        return Number.isFinite(duration) && duration > 0 ? duration : 0;
    }

    _setSessionPlayerTarget(id, isLegacy = false) {
        const knownDuration = this._getSessionDuration(id);
        this._sessionPlayerElements().forEach(player => {
            player.dataset.playerId = id;
            player.dataset.legacy = isLegacy ? '1' : '0';
            player.classList.toggle('is-disabled', isLegacy);
            const toggle = player.querySelector('[data-player-toggle]');
            const timeline = player.querySelector('[data-player-timeline]');
            if (toggle) toggle.disabled = isLegacy;
            if (timeline) {
                timeline.disabled = isLegacy;
                timeline.max = knownDuration;
                timeline.value = 0;
                timeline.style.setProperty('--player-progress', '0%');
            }
            const current = player.querySelector('[data-player-current]');
            const duration = player.querySelector('[data-player-duration]');
            if (current) current.textContent = this._formatPlayerTime(0);
            if (duration) duration.textContent = this._formatPlayerTime(knownDuration);
        });
    }

    _syncSessionMiniPlayerUI() {
        const miniPlayer = document.getElementById('session-mini-player');
        const audio = this._sessionAudioElement;
        const id = this._sessionAudioId;
        if (!miniPlayer) return;

        if (!audio || !id) {
            miniPlayer.style.display = 'none';
            const title = miniPlayer.querySelector('[data-player-title]');
            if (title) title.textContent = '—';
            this._updateFloatingBarsPosition();
            return;
        }

        miniPlayer.dataset.playerId = id;
        miniPlayer.dataset.legacy = '0';
        const title = miniPlayer.querySelector('[data-player-title]');
        if (title) title.textContent = this._sessionAudioTitle || this._getSessionAudioTitle(id);

        const viewer = document.getElementById('session-viewer');
        const viewerVisible = viewer && viewer.style.display !== 'none';
        const sameDetail = viewerVisible && this._currentViewedSession?.id === id;
        miniPlayer.style.display = sameDetail ? 'none' : 'flex';
        this._updateSessionPlayerUI(audio);
        this._setSessionPlayerUI(id, !audio.paused);
        this._updateFloatingBarsPosition();
    }

    async _openSessionFromMiniPlayer() {
        const id = this._sessionAudioId;
        if (!id) return;

        const cachedSession = (this._cachedSessions || []).find(session => session.id === id);
        const isLegacy = Boolean(cachedSession?.has_legacy_only);
        const viewer = document.getElementById('session-viewer');
        const viewerVisible = viewer && viewer.style.display !== 'none';
        if (viewerVisible && this._currentViewedSession?.id === id) return;
        if (this._currentViewedSession && !await this._resolveActiveSessionTextEdit()) return;

        if (getActivity() !== 'library') {
            this._suppressNextShowSessions = true;
            setActivity('library');
            await this._showSessions();
        }
        await this._openSession(id, isLegacy);
    }

    async _playSessionTTS(id, isLegacy = false) {
        try {
            if (this._sessionAudioElement && this._sessionAudioId === id) {
                if (this._sessionAudioElement.paused) {
                    await this._sessionAudioElement.play();
                } else {
                    this._sessionAudioElement.pause();
                }
                this._setSessionPlayerUI(id, !this._sessionAudioElement.paused);
                return;
            }

            if (this._sessionAudioElement) this._stopSessionAudioPlayback();

            if (isLegacy) {
                this._showToast(t('session.audioLegacyNoAudio'), 'info');
                return;
            }

            this._setSessionPlayerTarget(id, false);
            this._setSessionPlayerLoading(id, true);

            // Resolve the recording path without loading the complete file into
            // memory. Large WAV files can be hundreds of MB, and converting one
            // to a Base64 data URL makes WebView playback fail.
            let audioUrl = null;
            let audioInfo = null;
            try {
                audioInfo = await invoke('get_session_audio_info', { id });
                if (audioInfo?.file_path && typeof convertFileSrc === 'function') {
                    audioUrl = convertFileSrc(audioInfo.file_path);
                }
            } catch (audioErr) {
                console.warn('[App] get_session_audio_info failed:', audioErr);
            }

            // Browser-only mock/dev fallback. The packaged app must use the
            // asset URL path above so it never regresses to Base64 playback.
            if (!audioUrl && !window.__TAURI_INTERNALS__) {
                try {
                    audioUrl = await invoke('read_session_audio', { id });
                } catch (audioErr) {
                    console.warn('[App] read_session_audio fallback failed:', audioErr);
                }
            }

            if (!audioUrl) {
                this._showToast(t('session.audioNoRecording'), 'info');
                this._resetSessionPlayerUI();
                return;
            }

            const sizeMb = audioInfo?.file_size ? Math.round(audioInfo.file_size / 1024 / 1024) : null;
            this._showToast(
                sizeMb ? `🔊 ${t('session.audioLoading')} (${sizeMb} MB)...` : `🔊 ${t('session.audioLoading')}...`,
                'info',
            );

            const audio = new Audio();
            audio.preload = 'metadata';
            audio.src = audioUrl;
            this._sessionAudioElement = audio;
            this._sessionAudioId = id;
            this._sessionAudioTitle = this._getSessionAudioTitle(id);
            this._syncSessionMiniPlayerUI();
            audio.onloadedmetadata = () => {
                if (this._sessionAudioElement === audio) this._updateSessionPlayerUI(audio);
            };
            audio.ontimeupdate = () => {
                if (this._sessionAudioElement === audio) this._updateSessionPlayerUI(audio);
            };
            audio.onpause = () => {
                if (this._sessionAudioElement !== audio) return;
                this._stopSessionPlayerProgressLoop();
                this._setSessionPlayerUI(id, false);
            };
            audio.onplay = () => {
                if (this._sessionAudioElement !== audio) return;
                this._setSessionPlayerUI(id, true);
                this._startSessionPlayerProgressLoop(audio);
            };
            audio.onended = () => {
                if (this._sessionAudioElement !== audio) return;
                this._stopSessionPlayerProgressLoop();
                this._sessionAudioElement = null;
                this._sessionAudioId = null;
                this._sessionAudioTitle = null;
                this._resetSessionPlayerUI();
            };
            audio.oncanplay = () => {
                if (this._sessionAudioElement === audio) this._showToast(t('session.audioPlaying'), 'info');
            };
            audio.onerror = () => {
                if (this._sessionAudioElement !== audio) return;
                this._stopSessionPlayerProgressLoop();
                const mediaError = audio.error;
                console.error('[App] Audio playback error:', mediaError?.code, mediaError?.message);
                const reason = mediaError?.code === 3
                    ? 'decode error'
                    : mediaError?.code === 4
                        ? 'unsupported format'
                        : 'read error';
                this._showToast(t('session.audioPlayError', { reason }), 'error', {
                    label: t('network.retry'),
                    onClick: () => this._playSessionTTS(id, false),
                });
                this._sessionAudioElement = null;
                this._sessionAudioId = null;
                this._sessionAudioTitle = null;
                this._resetSessionPlayerUI();
            };
            await audio.play();
            if (this._sessionAudioElement === audio) {
                this._setSessionPlayerUI(id, true);
                this._startSessionPlayerProgressLoop(audio);
            }
        } catch (err) {
            this._showToast(t('session.audioPlayFailed', { error: err }), 'error');
            if (this._sessionAudioId === id) this._stopSessionAudioPlayback();
        } finally {
            if (this._sessionAudioId === id) this._setSessionPlayerLoading(id, false);
        }
    }

    _formatPlayerTime(seconds) {
        if (!Number.isFinite(seconds) || seconds < 0) return '00:00';
        const total = Math.floor(seconds);
        const h = Math.floor(total / 3600);
        const m = Math.floor((total % 3600) / 60);
        const s = String(total % 60).padStart(2, '0');
        return h > 0
            ? `${h}:${String(m).padStart(2, '0')}:${s}`
            : `${String(m).padStart(2, '0')}:${s}`;
    }

    _sessionPlayerElements() {
        return Array.from(document.querySelectorAll('.session-player'));
    }

    _setSessionPlayerUI(id, playing) {
        this._sessionPlayerElements().forEach(player => {
            const isCurrent = Boolean(id) && player.dataset.playerId === id;
            const toggle = player.querySelector('[data-player-toggle]');
            if (isCurrent) {
                player.classList.add('is-active');
                if (toggle) {
                    toggle.textContent = playing ? '❚❚' : '▶';
                    const actionLabel = playing ? t('session.audioPause') : t('session.audioResume');
                    toggle.title = actionLabel;
                    toggle.setAttribute('aria-label', actionLabel);
                }
            } else {
                player.classList.remove('is-active');
            }
        });
        document.querySelectorAll('[data-play-session], .session-btn-action.play-tts').forEach(button => {
            const buttonId = button.dataset.playSession || button.dataset.id;
            const isCurrent = Boolean(id) && buttonId === id;
            button.textContent = isCurrent && playing ? '❚❚' : '▶';
            const actionLabel = isCurrent && playing ? t('session.audioPause') : t('logsTable.playTooltip');
            button.title = actionLabel;
            button.setAttribute('aria-label', actionLabel);
        });
        const detailBtn = document.getElementById('btn-session-tts-play');
        if (detailBtn && this._currentViewedSession?.id === id) {
            detailBtn.innerHTML = playing ? `⏸ ${t('session.audioPause')}` : `▶ ${t('session.audioResume')}`;
        }
    }

    _setSessionPlayerLoading(id, loading) {
        this._sessionPlayerElements().forEach(player => {
            if (player.dataset.playerId !== id) return;
            player.classList.toggle('is-loading', loading);
            const toggle = player.querySelector('[data-player-toggle]');
            const timeline = player.querySelector('[data-player-timeline]');
            if (toggle) {
                toggle.disabled = loading;
                if (loading) {
                    toggle.textContent = '…';
                    toggle.title = t('session.audioLoading');
                    toggle.setAttribute('aria-label', t('session.audioLoading'));
                }
            }
            if (timeline) timeline.disabled = loading;
        });
        document.querySelectorAll('[data-play-session], .session-btn-action.play-tts').forEach(button => {
            const buttonId = button.dataset.playSession || button.dataset.id;
            if (buttonId !== id) return;
            button.disabled = loading;
            if (loading) {
                button.textContent = '…';
                button.title = t('session.audioLoading');
                button.setAttribute('aria-label', t('session.audioLoading'));
            }
        });
        const detailBtn = document.getElementById('btn-session-tts-play');
        if (detailBtn && this._currentViewedSession?.id === id) {
            detailBtn.disabled = loading;
            if (loading) detailBtn.innerHTML = `⏳ ${t('common.processing')}`;
        }
    }

    _updateSessionPlayerUI(audio) {
        const knownDuration = this._getSessionDuration(this._sessionAudioId);
        const durationSeconds = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : knownDuration;
        this._sessionPlayerElements().forEach(player => {
            if (player.dataset.playerId !== this._sessionAudioId) return;
            const timeline = player.querySelector('[data-player-timeline]');
            const current = player.querySelector('[data-player-current]');
            const duration = player.querySelector('[data-player-duration]');
            if (timeline) {
                timeline.max = durationSeconds;
                timeline.value = audio.currentTime || 0;
                const progress = durationSeconds > 0
                    ? Math.min(100, Math.max(0, (audio.currentTime / durationSeconds) * 100))
                    : 0;
                timeline.style.setProperty('--player-progress', `${progress}%`);
            }
            if (current) current.textContent = this._formatPlayerTime(audio.currentTime);
            if (duration) duration.textContent = this._formatPlayerTime(durationSeconds);
        });
    }

    _startSessionPlayerProgressLoop(audio) {
        this._stopSessionPlayerProgressLoop();
        const tick = () => {
            if (this._sessionAudioElement !== audio || audio.paused || audio.ended) {
                this._sessionPlayerProgressFrame = null;
                return;
            }
            this._updateSessionPlayerUI(audio);
            this._sessionPlayerProgressFrame = window.requestAnimationFrame(tick);
        };
        this._sessionPlayerProgressFrame = window.requestAnimationFrame(tick);
    }

    _stopSessionPlayerProgressLoop() {
        if (this._sessionPlayerProgressFrame !== null) {
            window.cancelAnimationFrame(this._sessionPlayerProgressFrame);
            this._sessionPlayerProgressFrame = null;
        }
    }

    _resetSessionPlayerElement(player) {
        if (!player) return;
        player.classList.remove('is-active');
        player.classList.remove('is-loading');
        player.dataset.playerId = '';
        const toggle = player.querySelector('[data-player-toggle]');
        const timeline = player.querySelector('[data-player-timeline]');
        const disabled = player.dataset.legacy === '1';
        if (toggle) {
            toggle.textContent = '▶';
            toggle.title = t('session.playAudio');
            toggle.setAttribute('aria-label', t('session.playAudio'));
            toggle.disabled = disabled;
        }
        if (timeline) {
            timeline.value = 0;
            timeline.max = 0;
            timeline.disabled = disabled;
            timeline.style.setProperty('--player-progress', '0%');
        }
        const current = player.querySelector('[data-player-current]');
        const duration = player.querySelector('[data-player-duration]');
        if (current) current.textContent = this._formatPlayerTime(0);
        if (duration) duration.textContent = this._formatPlayerTime(0);
    }

    _resetSessionPlayerUI() {
        this._sessionPlayerElements().forEach(player => {
            this._resetSessionPlayerElement(player);
            player.dataset.legacy = '0';
        });
        document.querySelectorAll('[data-play-session], .session-btn-action.play-tts').forEach(button => {
            button.disabled = false;
            button.textContent = '▶';
            button.title = t('logsTable.playTooltip');
            button.setAttribute('aria-label', t('logsTable.playTooltip'));
        });
        const miniPlayer = document.getElementById('session-mini-player');
        if (miniPlayer) {
            miniPlayer.style.display = 'none';
            const title = miniPlayer.querySelector('[data-player-title]');
            if (title) title.textContent = '—';
        }
        const detailBtn = document.getElementById('btn-session-tts-play');
        if (detailBtn) detailBtn.innerHTML = `🔊 ${t('session.playAudio')}`;
        this._updateFloatingBarsPosition();
    }

    _bindSessionPlayer(player) {
        if (!player || player.dataset.bound === '1') return;
        player.dataset.bound = '1';
        player.querySelector('[data-player-toggle]')?.addEventListener('click', (e) => {
            e.stopPropagation();
            const id = player.dataset.playerId || player.dataset.id;
            if (id) this._playSessionTTS(id, player.dataset.legacy === '1');
        });
        player.querySelector('[data-player-timeline]')?.addEventListener('input', (e) => {
            if (this._sessionAudioElement && player.dataset.playerId === this._sessionAudioId) {
                this._sessionAudioElement.currentTime = Number(e.target.value);
                this._updateSessionPlayerUI(this._sessionAudioElement);
            }
        });
    }

    async _loadProjectRegistry() {
        try {
            this._projectRegistry = await invoke('get_project_registry');
        } catch (err) {
            console.error('Failed to load project registry:', err);
            this._projectRegistry = { customers: [], projects: [], categories: [], tags: [] };
        }
        this._projectRegistryVersion++;
        this._knownTagsScopeIndexCache = null;
        this._populateNoteMetadataSelectors?.();
        return this._projectRegistry;
    }

    _renderCustomerFilterBar() {
        const select = document.getElementById('select-session-customer-filter');
        if (!select) return;
        const customers = this._projectRegistry?.customers || [];
        let html = `<option value="" disabled>${this._esc(t('modal.metadata.customerLabel').replace(/:$/, ''))}</option>`;
        for (const c of customers) {
            const statusIcon = c.status === 'active' ? '🟢' : '⚪';
            const selected = this._activeCustomerFilter.includes(c.id) ? 'selected' : '';
            html += `<option value="${this._escAttr(c.id)}" ${selected}>${statusIcon} ${this._esc(c.name)}</option>`;
        }
        select.innerHTML = html;
    }

    _renderProjectFilterBar() {
        const select = document.getElementById('select-session-project-filter');
        if (!select) return;
        const projects = this._projectRegistry?.projects || [];
        let html = `<option value="" disabled>${this._esc(t('modal.metadata.projectLabel').replace(/:$/, ''))}</option>`;
        for (const p of projects) {
            const statusIcon = p.status === 'active' ? '🟢' : '⚪';
            const selected = this._activeProjectFilter.includes(p.id) ? 'selected' : '';
            html += `<option value="${this._escAttr(p.id)}" ${selected}>${statusIcon} ${this._esc(p.name)}</option>`;
        }
        select.innerHTML = html;
    }

    _renderCategoryFilterSelect() {
        const select = document.getElementById('select-session-category-filter');
        if (!select) return;
        const categories = this._projectRegistry?.categories || [];
        let html = `<option value="" disabled>${this._esc(t('modal.metadata.categoryLabel').replace(/:$/, ''))}</option>`;
        for (const c of categories) {
            const selected = this._activeCategoryFilter.includes(c.name) ? 'selected' : '';
            html += `<option value="${this._escAttr(c.name)}" ${selected}>🗂️ ${this._esc(c.name)}</option>`;
        }
        select.innerHTML = html;
    }

    _renderTagFilterSelect() {
        const select = document.getElementById('select-session-tag-filter');
        if (!select) return;
        const sessionTags = (this._cachedSessions || []).flatMap(s => s.tags || []);
        const regTags = this._projectRegistry?.tags || [];
        const allTags = Array.from(new Set([...regTags, ...sessionTags])).filter(Boolean);
        let html = '<option value="" disabled>🏷️ Tag</option>';
        for (const tag of allTags) {
            const tagKey = (tag || '').toLowerCase();
            const count = (this._cachedSessions || []).filter(s => (s.tags || []).some(x => (x || '').toLowerCase() === tagKey)).length;
            const selected = this._activeTagFilter.includes(tag) ? 'selected' : '';
            html += `<option value="${this._escAttr(tag)}" ${selected}>#${this._esc(tag)} (${count})</option>`;
        }
        select.innerHTML = html;
    }

    _openSessionSearch(opener = null) {
        const panel = document.getElementById('session-search-panel');
        const listPanel = document.getElementById('sessions-list-panel');
        const viewer = document.getElementById('session-viewer');
        const input = document.getElementById('input-session-content-search');
        if (!panel) return;

        this._sessionSearchOpen = true;
        this._sessionReturnToSearch = false;
        this._sessionSearchOpener = opener || document.getElementById('btn-open-session-search');
        if (listPanel) listPanel.style.display = 'none';
        if (viewer) viewer.style.display = 'none';
        panel.style.display = '';

        if (input) {
            input.value = this._sessionSearchQuery;
            requestAnimationFrame(() => {
                input.focus();
                input.setSelectionRange(input.value.length, input.value.length);
            });
        }
        this._renderSessionSearchResults();
        if (this._sessionSearchQuery.trim()) this._runSessionSearch();
    }

    _closeSessionSearch({ restoreList = true, restoreFocus = true } = {}) {
        clearTimeout(this._sessionSearchDebounce);
        this._sessionSearchRequestId += 1;
        this._sessionSearchLoading = false;
        this._sessionSearchError = '';
        this._sessionSearchOpen = false;

        const panel = document.getElementById('session-search-panel');
        const listPanel = document.getElementById('sessions-list-panel');
        const viewer = document.getElementById('session-viewer');
        if (panel) panel.style.display = 'none';
        if (restoreList && listPanel) listPanel.style.display = '';
        if (restoreList && viewer) viewer.style.display = 'none';

        if (restoreFocus) {
            this._sessionSearchOpener?.focus?.();
        }
    }

    _setSessionBackContext(fromSearch = false) {
        const button = document.getElementById('btn-session-back-to-list');
        const label = document.getElementById('session-back-context-label');
        if (!button) return;

        const titleKey = fromSearch ? 'search.backTitle' : 'session.back';
        const labelKey = fromSearch ? 'search.back' : 'session.back';
        button.dataset.i18nTitle = titleKey;
        button.dataset.i18nAriaLabel = titleKey;
        button.dataset.tooltip = fromSearch ? t(titleKey) : '';
        button.title = t(titleKey);
        button.setAttribute('aria-label', t(titleKey));
        button.classList.toggle('is-search-return', fromSearch);
        if (label) {
            label.dataset.i18n = labelKey;
            label.textContent = t(labelKey);
            // Keep the visible control compact; the contextual copy is exposed
            // through the hover/focus tooltip and the button's aria-label.
            label.hidden = true;
        }
    }

    _returnToSessionSearch() {
        const panel = document.getElementById('session-search-panel');
        const listPanel = document.getElementById('sessions-list-panel');
        const viewer = document.getElementById('session-viewer');
        const input = document.getElementById('input-session-content-search');
        if (!panel) return;

        this._sessionReturnToSearch = false;
        this._sessionSearchOpen = true;
        if (listPanel) listPanel.style.display = 'none';
        if (viewer) viewer.style.display = 'none';
        panel.style.display = '';
        panel.scrollTop = this._sessionSearchScrollTop;
        this._setSessionBackContext(false);
        this._renderSessionSearchResults();
        requestAnimationFrame(() => {
            panel.scrollTop = this._sessionSearchScrollTop;
            input?.focus();
            if (input) input.setSelectionRange(input.value.length, input.value.length);
        });
    }

    async _runSessionSearch() {
        const query = this._sessionSearchQuery.trim();
        const requestId = ++this._sessionSearchRequestId;
        this._sessionSearchError = '';

        if (!query) {
            this._sessionSearchLoading = false;
            this._sessionSearchResults = [];
            this._renderSessionSearchResults();
            return;
        }

        this._sessionSearchLoading = true;
        this._renderSessionSearchResults();
        try {
            const results = await invoke('search_sessions', { query });
            if (requestId !== this._sessionSearchRequestId) return;
            this._sessionSearchResults = Array.isArray(results) ? results : [];
        } catch (err) {
            if (requestId !== this._sessionSearchRequestId) return;
            this._sessionSearchResults = [];
            this._sessionSearchError = String(err);
        } finally {
            if (requestId === this._sessionSearchRequestId) {
                this._sessionSearchLoading = false;
                this._renderSessionSearchResults();
            }
        }
    }

    _getFilteredSessionSearchResults() {
        const scope = this._sessionSearchScope || 'all';
        const content = this._sessionSearchContent || 'all';
        return (this._sessionSearchResults || [])
            .map(result => {
                const session = result?.session || {};
                const matches = (result?.matches || []).filter(match => {
                    const scopeMatches = scope === 'all' || (session.scope || 'work') === scope;
                    const contentMatches = content === 'all' || match.kind === content;
                    return scopeMatches && contentMatches;
                });
                return { ...result, matches };
            })
            .filter(result => result.matches.length > 0);
    }

    _getSessionSearchTotalPages() {
        return Math.max(1, Math.ceil(this._getFilteredSessionSearchResults().length / this._sessionSearchPageSize));
    }

    _highlightSearchText(text, query) {
        const source = String(text || '');
        const needle = String(query || '').trim();
        if (!source || !needle) return this._esc(source);

        let pattern;
        try {
            const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            pattern = new RegExp(escaped, 'giu');
        } catch (_) {
            return this._esc(source);
        }

        let html = '';
        let lastIndex = 0;
        let match;
        while ((match = pattern.exec(source)) !== null) {
            const index = match.index;
            html += this._esc(source.slice(lastIndex, index));
            html += `<mark>${this._esc(match[0])}</mark>`;
            lastIndex = index + match[0].length;
            if (!match[0].length) pattern.lastIndex += 1;
        }
        return html + this._esc(source.slice(lastIndex));
    }

    _sessionSearchMatchLabel(match) {
        if (match.kind === 'title') return t('search.matchTitle');
        if (match.kind === 'notes') {
            return match.note_line ? t('search.notesLine', { line: match.note_line }) : t('search.matchNotes');
        }
        if (match.variant === 'translation') {
            return match.timestamp
                ? t('search.logsTimestamp', { timestamp: match.timestamp }) + ` · ${t('search.matchLogsTranslation')}`
                : t('search.matchLogsTranslation');
        }
        return match.timestamp
            ? t('search.logsTimestamp', { timestamp: match.timestamp }) + ` · ${t('search.matchLogsSource')}`
            : t('search.matchLogsSource');
    }

    _renderSessionSearchResults() {
        const panel = document.getElementById('session-search-panel');
        const resultsEl = document.getElementById('session-search-results');
        const statusEl = document.getElementById('session-search-status');
        const pagination = document.getElementById('session-search-pagination');
        const countEl = document.getElementById('session-search-pagination-count');
        const pageEl = document.getElementById('session-search-pagination-page');
        const prevBtn = document.getElementById('btn-session-search-prev');
        const nextBtn = document.getElementById('btn-session-search-next');
        const clearBtn = document.getElementById('btn-session-search-clear');
        const pageSizeSelect = document.getElementById('session-search-page-size');
        if (!panel || !resultsEl || !statusEl) return;

        const query = this._sessionSearchQuery.trim();
        if (clearBtn) clearBtn.style.display = query ? '' : 'none';
        if (pageSizeSelect) pageSizeSelect.value = String(this._sessionSearchPageSize);
        this._sessionSearchTargets = new Map();

        if (this._sessionSearchLoading) {
            statusEl.textContent = t('search.searching');
            resultsEl.innerHTML = '<div class="session-search-state"><span class="spinner-ring"></span></div>';
            if (pagination) pagination.style.display = 'none';
            return;
        }

        if (this._sessionSearchError) {
            statusEl.textContent = t('common.error', { error: this._sessionSearchError });
            resultsEl.innerHTML = '';
            if (pagination) pagination.style.display = 'none';
            return;
        }

        if (!query) {
            statusEl.textContent = t('search.startHint');
            resultsEl.innerHTML = '';
            if (pagination) pagination.style.display = 'none';
            return;
        }

        const filtered = this._getFilteredSessionSearchResults();
        const totalPages = Math.max(1, Math.ceil(filtered.length / this._sessionSearchPageSize));
        this._sessionSearchPage = Math.min(Math.max(1, this._sessionSearchPage), totalPages);
        const pageStart = (this._sessionSearchPage - 1) * this._sessionSearchPageSize;
        const pageItems = filtered.slice(pageStart, pageStart + this._sessionSearchPageSize);

        statusEl.textContent = filtered.length
            ? t('search.resultCount', { count: filtered.length })
            : t('search.noResults', { query });

        if (!pageItems.length) {
            resultsEl.innerHTML = `<div class="session-search-state"><div class="session-search-state-icon">⌕</div><p>${this._esc(t('search.noResults', { query }))}</p></div>`;
        } else {
            resultsEl.innerHTML = pageItems.map((result, resultIndex) => {
                const session = result.session || {};
                const sessionKey = `session-${pageStart + resultIndex}`;
                const isPersonal = session.scope === 'personal';
                const scopeLabel = isPersonal ? t('scope.personal') : t('scope.work');
                const metadata = [session.customer_name, session.project_name, session.category].filter(Boolean).join(' · ');
                const visibleMatches = result.matches.slice(0, 8);
                const hiddenCount = Math.max(0, result.matches.length - visibleMatches.length);
                const matchHtml = visibleMatches.map((match, matchIndex) => {
                    const targetKey = `${sessionKey}-match-${matchIndex}`;
                    this._sessionSearchTargets.set(targetKey, { session, match });
                    return `<button type="button" class="session-search-match" data-search-target="${targetKey}" aria-label="${this._escAttr(this._sessionSearchMatchLabel(match))}">
                        <span class="session-search-match-meta">${this._esc(this._sessionSearchMatchLabel(match))}</span>
                        <span class="session-search-match-snippet">${this._highlightSearchText(match.snippet, query)}</span>
                    </button>`;
                }).join('');
                const moreHtml = hiddenCount > 0
                    ? `<div class="session-search-more">${this._esc(t('search.moreMatches', { count: hiddenCount }))}</div>`
                    : '';
                return `<article class="session-search-result">
                    <div class="session-search-result-header">
                        <button type="button" class="session-search-result-title" data-search-session-id="${this._escAttr(session.id)}" data-search-session-legacy="${session.has_legacy_only ? '1' : '0'}" title="${this._escAttr(t('search.openResult'))}">${this._esc(session.title || t('logsTable.untitled'))}</button>
                        <span class="session-search-result-date">${this._formatSessionDate(session.created_at)}</span>
                    </div>
                    <div class="session-search-result-context"><span class="session-search-scope">${this._esc(scopeLabel)}</span>${metadata ? `<span>${this._esc(metadata)}</span>` : ''}<span>${this._esc(t('search.matchCount', { count: result.matches.length }))}</span></div>
                    <div class="session-search-match-list">${matchHtml}${moreHtml}</div>
                </article>`;
            }).join('');
        }

        if (pagination) pagination.style.display = filtered.length ? 'flex' : 'none';
        if (countEl) countEl.textContent = t('search.resultCount', { count: filtered.length });
        if (pageEl) pageEl.textContent = `${this._sessionSearchPage} / ${totalPages}`;
        if (prevBtn) prevBtn.disabled = this._sessionSearchPage <= 1;
        if (nextBtn) nextBtn.disabled = this._sessionSearchPage >= totalPages;

        resultsEl.querySelectorAll('[data-search-target]').forEach(button => {
            button.addEventListener('click', () => this._openSessionFromSearchTarget(button.dataset.searchTarget));
        });
        resultsEl.querySelectorAll('[data-search-session-id]').forEach(button => {
            button.addEventListener('click', () => this._openSessionFromSearchTarget(null, {
                session: {
                    id: button.dataset.searchSessionId,
                    has_legacy_only: button.dataset.searchSessionLegacy === '1',
                },
                match: null,
            }));
        });
    }

    async _openSessionFromSearchTarget(targetKey, fallbackTarget = null) {
        const target = targetKey ? this._sessionSearchTargets.get(targetKey) : fallbackTarget;
        if (!target?.session?.id) return;
        if (this._currentViewedSession && !await this._resolveActiveSessionTextEdit()) return;

        const session = target.session;
        const match = target.match;
        const panel = document.getElementById('session-search-panel');
        this._sessionSearchScrollTop = panel?.scrollTop || 0;
        this._closeSessionSearch({ restoreList: false, restoreFocus: false });
        if (!await this._openSession(session.id, !!session.has_legacy_only, { fromSearch: true })) return;

        if (!match) return;
        const tab = match.kind === 'notes' ? 'notes' : 'logs';
        if (!await this._switchSessionTab(tab)) return;
        this._focusSessionSearchMatch(match);
    }

    _focusSessionSearchMatch(match) {
        requestAnimationFrame(() => {
            if (match.kind === 'notes') {
                this._sessionNotesEditor?.revealSearchMatch?.(this._sessionSearchQuery, match.note_line);
                return;
            }
            if (match.kind !== 'logs' || match.segment_index === null || match.segment_index === undefined) return;

            const container = document.getElementById('session-logs-editor-container');
            if (!container) return;
            const selector = `[data-segment-index="${Number(match.segment_index)}"]`;
            const sourceLine = container.querySelector(`[data-log-panel="source"] ${selector}`) || container.querySelector(`.session-log-scroll ${selector}`);
            const targetLine = container.querySelector(`[data-log-panel="translation"] ${selector}`);
            const timelineLine = container.querySelector(`[data-log-panel="timeline"] ${selector}`);
            const activeLines = match.variant === 'translation' ? [targetLine, timelineLine] : [sourceLine, timelineLine];
            activeLines.forEach(line => {
                line?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                line?.classList.add('session-search-match-active');
            });
            setTimeout(() => activeLines.forEach(line => line?.classList.remove('session-search-match-active')), 3000);
        });
    }

    async _showSessions(query) {
        if (this._sessionSearchOpen) {
            this._closeSessionSearch({ restoreList: true, restoreFocus: false });
        }
        const listEl = document.getElementById('sessions-list');
        const listPanel = document.getElementById('sessions-list-panel');
        const viewer = document.getElementById('session-viewer');

        if (listPanel) listPanel.style.display = '';
        if (viewer) viewer.style.display = 'none';
        this._syncSessionMiniPlayerUI();
        if (!listEl) return;

        listEl.innerHTML = '<div class="sessions-loading">Loading...</div>';

        try {
            await this._loadProjectRegistry();
            // Capture this before the async list request. A retranscription can
            // finish while list_sessions is in flight; the returned snapshot may
            // still say "processing" even though the current session is complete.
            const activeRetranscribeId = this._activeRetranscribe?.id;
            const sessions = await invoke('list_sessions');
            this._cachedSessions = sessions || [];
            await recoverInterruptedTranscriptStatuses(this._cachedSessions, activeRetranscribeId, t, invoke);
            this._knownTagsScopeIndexCache = null;
            if (this._sessionAudioId && !this._cachedSessions.some(session => session.id === this._sessionAudioId)) {
                this._stopSessionAudioPlayback();
            }

            this._renderCustomerFilterBar();
            this._renderProjectFilterBar();
            this._renderCategoryFilterSelect();
            this._renderTagFilterSelect();

            if (this._cachedSessions.length === 0) {
                this._renderEmptySessionList();
                this._updateBatchSelectionUI();
                this._syncSessionMiniPlayerUI();
                return;
            }

            // Ensure newest first sorting
            this._cachedSessions.sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''));

            this._renderFilteredSessions();
            this._syncSessionMiniPlayerUI();
            // Sessions cache changed → tag badge + session counts depend on it
            this._updateSidebarBadges().catch(err => console.error('Failed to update sidebar badges:', err));
        } catch (err) {
            listEl.innerHTML = `<div class="sessions-empty">Error: ${err}</div>`;
        }
    }

    _renderEmptySessionList() {
        const listEl = document.getElementById('sessions-list');
        if (!listEl) return;
        listEl.classList.add('is-empty');
        listEl.innerHTML = `<div class="sessions-empty"><div>${this._esc(t('logsTable.emptyNoLogs'))}</div><span class="empty-import-hint">${this._esc(t('library.importHint'))}</span><button type="button" class="btn-primary small" id="btn-empty-import-audio">${this._esc(t('library.import'))}</button></div>`;
        document.getElementById('btn-empty-import-audio')?.addEventListener('click', () => this._handleOpenImportAudio());
    }

    _refreshMeetingLogsLocale() {
        if (Array.isArray(this._cachedSessions)) {
            if (this._cachedSessions.length === 0) this._renderEmptySessionList();
            else this._renderFilteredSessions({ force: true });
        }

        if (this._sessionSearchOpen) {
            const panel = document.getElementById('session-search-panel');
            const scrollTop = panel?.scrollTop || 0;
            this._renderSessionSearchResults();
            if (panel) panel.scrollTop = scrollTop;
        }

        if (this._currentViewedSession && document.getElementById('session-viewer')?.style.display !== 'none') {
            this._setSessionBackContext(this._sessionReturnToSearch);
            if (this._currentViewedSession.isLegacy) {
                const title = document.querySelector('#session-logs-editor-container .panel-header-title');
                if (title) title.textContent = t('session.rawLogTitle');
                const copyButton = document.querySelector('#session-logs-editor-container [data-copy-legacy-log]');
                if (copyButton) copyButton.title = t('session.copyRawLogTooltip');
            } else if (this._currentSessionJson) {
                this._renderSessionLogs(this._currentSessionJson, { preserveScroll: true });
            }
        }

        if (this._currentSessionJson) {
            this._renderSessionViewerMetadata(this._currentSessionJson);
            this._updateRetranscriptStatus(this._currentSessionJson);
        }
        this._syncDetailAudioExportButton();
        this._syncDetailZipExportButton();
    }

    async _setTranscriptStatus(id, status, error = null) {
        await persistTranscriptStatus({ sessions: this._cachedSessions || [], currentSessionJson: this._currentSessionJson, id, status, error, invoke });
        if (this._currentViewedSession?.id === id && this._currentSessionJson) {
            this._updateRetranscriptStatus(this._currentSessionJson);
        }
        if (document.getElementById('sessions-list-panel')?.style.display !== 'none') {
            this._renderFilteredSessions();
        }
    }

    _renderFilteredSessions({ force = false } = {}) {
        const listEl = document.getElementById('sessions-list');
        if (!listEl) return;
        listEl.classList.remove('is-empty');
        if (!this._selectedSessionIds) this._selectedSessionIds = new Set();

        const workCount = (this._cachedSessions || []).filter(s => (s.scope || 'work') === 'work').length;
        const personalCount = (this._cachedSessions || []).filter(s => s.scope === 'personal').length;
        const allCount = (this._cachedSessions || []).length;
        const countWorkEl = document.getElementById('scope-count-work');
        if (countWorkEl) countWorkEl.textContent = workCount;
        const countPersonalEl = document.getElementById('scope-count-personal');
        if (countPersonalEl) countPersonalEl.textContent = personalCount;
        const countAllEl = document.getElementById('scope-count-all');
        if (countAllEl) countAllEl.textContent = allCount;

        const activeScope = this._activeLogsScopeFilter || 'work';
        const isPersonalScope = activeScope === 'personal';
        const isAllScope = activeScope === 'all';

        document.querySelectorAll('.logs-scope-tab').forEach(tab => {
            tab.classList.toggle('active', tab.dataset.scope === activeScope);
        });

        const custSelect = document.getElementById('select-session-customer-filter');
        if (custSelect) {
            custSelect.style.display = isPersonalScope ? 'none' : '';
        }

        const nameQuery = this._sessionNameQuery.trim().toLocaleLowerCase();
        const lowerTagFilter = (this._activeTagFilter || []).map(f => (f || '').toLowerCase());
        const transcriptStatusFilter = this._activeTranscriptStatusFilter || '';
        let filtered = (this._cachedSessions || []).filter(session => {
            const sessScope = session.scope || 'work';
            const scopeMatches = isAllScope || sessScope === activeScope;
            const titleMatches = !nameQuery || (session.title || '').toLocaleLowerCase().includes(nameQuery);
            const customerMatches = isPersonalScope || !this._activeCustomerFilter.length || this._activeCustomerFilter.includes(session.customer_id);
            const projectMatches = !this._activeProjectFilter.length || this._activeProjectFilter.includes(session.project_id);
            const categoryMatches = !this._activeCategoryFilter.length || this._activeCategoryFilter.includes(session.category);
            const tagMatches = !lowerTagFilter.length || (session.tags || []).some(tag => lowerTagFilter.includes((tag || '').toLowerCase()));
            return scopeMatches && titleMatches && customerMatches && projectMatches && categoryMatches && tagMatches && transcriptStatusMatches(session, transcriptStatusFilter);
        });
        this._filteredSessions = filtered;

        const valueForSort = (session, field) => {
            if (field === 'created_at') return session.created_at || '';
            if (field === 'tags') return (session.tags || []).join(', ');
            if (field === 'duration_sec') return Number(session.duration_sec) || 0;
            if (field === 'transcript_status') return t(`logsTable.transcript.${getTranscriptStatus(session)}`);
            return session[field] || '';
        };
        filtered = [...filtered].sort((a, b) => {
            const av = String(valueForSort(a, this._sessionSort.field)).toLocaleLowerCase();
            const bv = String(valueForSort(b, this._sessionSort.field)).toLocaleLowerCase();
            return av.localeCompare(bv, undefined, { numeric: true }) * (this._sessionSort.dir === 'asc' ? 1 : -1);
        });

        const totalPages = Math.max(1, Math.ceil(filtered.length / this._sessionPageSize));
        this._sessionPage = Math.min(Math.max(1, this._sessionPage), totalPages);
        const pageStart = (this._sessionPage - 1) * this._sessionPageSize;
        const pageItems = filtered.slice(pageStart, pageStart + this._sessionPageSize);
        this._sessionSelectionOrder = filtered.map(session => session.id);
        const selectedCount = this._selectedSessionIds.size;
        const selectedInPage = pageItems.filter(session => this._selectedSessionIds.has(session.id)).length;
        const allPageSelected = pageItems.length > 0 && selectedInPage === pageItems.length;
        const sortIcon = (field) => this._sessionSort.field === field
            ? (this._sessionSort.dir === 'asc' ? '▲' : '▼')
            : '⇅';
        const sortHeaderClass = (field) => `sortable ${this._sessionSort.field === field ? 'active-sort' : ''}`;
        const sortHeaderAria = (field) => this._sessionSort.field === field
            ? (this._sessionSort.dir === 'asc' ? 'ascending' : 'descending')
            : 'none';

        const rows = pageItems.length
            ? pageItems.map((session, index) => this._renderSessionTableRow(session, pageStart + index + 1, isPersonalScope, isAllScope)).join('')
            : `<tr><td class="logs-table-empty" colspan="${isPersonalScope ? 10 : 11}">${t('logsTable.empty')}</td></tr>`;

        const existingTable = listEl.querySelector('.logs-table');
        if (!force && existingTable && existingTable.dataset.scope === activeScope) {
            // Update table body rows without destroying filter inputs (preserves input focus!)
            const tbody = existingTable.querySelector('tbody');
            if (tbody) tbody.innerHTML = rows;

            // Update select-all checkbox state
            const selectAllCheckbox = listEl.querySelector('#chk-select-all-sessions');
            if (selectAllCheckbox) {
                selectAllCheckbox.checked = allPageSelected;
                selectAllCheckbox.indeterminate = selectedInPage > 0 && !allPageSelected;
            }

            // Update batch delete button next to log name filter
            const batchDeleteBtn = listEl.querySelector('[data-batch-delete]');
            if (batchDeleteBtn) {
                batchDeleteBtn.classList.toggle('is-visible', selectedCount > 0);
                batchDeleteBtn.disabled = selectedCount === 0;
                batchDeleteBtn.setAttribute('aria-label', t('logsTable.deleteSelected', { count: selectedCount }));
                const selectedCountEl = batchDeleteBtn.querySelector('.logs-delete-selected-count');
                if (selectedCountEl) selectedCountEl.textContent = String(selectedCount);
            }

            // Update sort indicators in table header
            existingTable.querySelectorAll('.logs-column-header th.sortable').forEach(th => {
                const field = th.dataset.sort;
                const span = th.querySelector('.sort-icon');
                if (span) span.textContent = sortIcon(field);
                th.classList.toggle('active-sort', this._sessionSort.field === field);
                th.setAttribute('aria-sort', this._sessionSort.field === field
                    ? (this._sessionSort.dir === 'asc' ? 'ascending' : 'descending')
                    : 'none');
            });

            // Update pagination text and button disabled states
            const totalCountEl = listEl.querySelector('.session-pagination-count');
            if (totalCountEl) totalCountEl.textContent = t('logsTable.count', { count: filtered.length });
            const pageTextEl = listEl.querySelector('.session-pagination-page-text');
            if (pageTextEl) pageTextEl.textContent = `${this._sessionPage} / ${totalPages}`;
            const prevBtn = listEl.querySelector('[data-page-prev]');
            if (prevBtn) prevBtn.disabled = this._sessionPage <= 1;
            const nextBtn = listEl.querySelector('[data-page-next]');
            if (nextBtn) nextBtn.disabled = this._sessionPage >= totalPages;

            // Rebind row action events on the updated rows
            this._bindSessionRowEvents(existingTable);
            if (this._sessionAudioId) {
                this._setSessionPlayerUI(this._sessionAudioId, this._sessionAudioElement ? !this._sessionAudioElement.paused : false);
            }
            return;
        }

        // Full initial render: build registry & session metadata option lists
        const customerMap = new Map();
        (this._projectRegistry?.customers || []).forEach(c => {
            if (c.id) customerMap.set(c.id, { id: c.id, name: c.name || c.id, status: c.status });
        });
        (this._cachedSessions || []).forEach(s => {
            if (s.customer_id && !customerMap.has(s.customer_id)) {
                customerMap.set(s.customer_id, { id: s.customer_id, name: s.customer_name || s.customer_id });
            }
        });
        const customers = Array.from(customerMap.values());

        const projectMap = new Map();
        (this._projectRegistry?.projects || []).forEach(p => {
            if (p.id) projectMap.set(p.id, { id: p.id, name: p.name || p.id, customer_id: p.customer_id, scope: p.scope || 'work' });
        });
        (this._cachedSessions || []).forEach(s => {
            if (s.project_id && !projectMap.has(s.project_id)) {
                projectMap.set(s.project_id, { id: s.project_id, name: s.project_name || s.project_id, customer_id: s.customer_id, scope: s.scope || 'work' });
            }
        });
        const projects = Array.from(projectMap.values());

        let relevantProjects = projects;
        if (isPersonalScope) {
            relevantProjects = projects.filter(p => p.scope === 'personal');
        } else if (!isAllScope) {
            relevantProjects = projects.filter(p => (p.scope || 'work') === 'work');
        }

        const categorySet = new Set();
        (this._projectRegistry?.categories || []).forEach(c => { if (c.name) categorySet.add(c.name); });
        (this._cachedSessions || []).forEach(s => { if (s.category) categorySet.add(s.category); });
        const categories = Array.from(categorySet).sort();

        const tagSet = new Set();
        (this._projectRegistry?.tags || []).forEach(t => { if (t) tagSet.add(t); });
        (this._cachedSessions || []).forEach(s => { (s.tags || []).forEach(t => { if (t) tagSet.add(t); }); });
        const tags = Array.from(tagSet).sort();

        const renderSelectOptions = (items, selectedVal, allLabel, formatFn) => {
            let html = `<option value="">${this._esc(allLabel)}</option>`;
            for (const item of items) {
                const val = typeof item === 'string' ? item : item.id;
                const label = formatFn ? formatFn(item) : (typeof item === 'string' ? item : item.name);
                const isSelected = selectedVal === val ? 'selected' : '';
                html += `<option value="${this._escAttr(val)}" ${isSelected}>${this._esc(label)}</option>`;
            }
            return html;
        };

        const activeCustomer = this._activeCustomerFilter[0] || '';
        const activeProject = this._activeProjectFilter[0] || '';
        const activeCategory = this._activeCategoryFilter[0] || '';
        const activeTag = this._activeTagFilter[0] || '';
        const activeTranscriptStatus = this._activeTranscriptStatusFilter || '';

        const transcriptStatuses = TRANSCRIPT_STATUS_FILTER_OPTIONS;
        const statusLabel = status => t(`logsTable.transcript.${status}`);

        const customerHeader = isPersonalScope ? '' : `<th class="${sortHeaderClass('customer_name')}" data-sort="customer_name" tabindex="0" aria-sort="${sortHeaderAria('customer_name')}">${t('logsTable.customer')} <span class="sort-icon">${sortIcon('customer_name')}</span></th>`;
        const projectHeaderTitle = isPersonalScope ? t('logsTable.personalProject') : t('logsTable.project');
        const customerFilterCell = isPersonalScope ? '' : `<td><select class="logs-filter-select" data-filter-select="customer">${renderSelectOptions(customers, activeCustomer, t('logsTable.allCustomers'), c => (c.status === 'active' ? '🟢 ' : (c.status === 'archived' ? '⚪ ' : '')) + c.name)}</select></td>`;

        const header = `<tr class="logs-column-header">
                <th class="logs-check-column"><input id="chk-select-all-sessions" type="checkbox" title="${this._escAttr(t('logsTable.selectAll'))}"></th>
                <th>#</th>
                <th class="${sortHeaderClass('title')}" data-sort="title" tabindex="0" aria-sort="${sortHeaderAria('title')}">${t('logsTable.title')} <span class="sort-icon">${sortIcon('title')}</span></th>
                <th class="${sortHeaderClass('created_at')}" data-sort="created_at" tabindex="0" aria-sort="${sortHeaderAria('created_at')}">${t('logsTable.date')} <span class="sort-icon">${sortIcon('created_at')}</span></th>
                <th class="${sortHeaderClass('duration_sec')}" data-sort="duration_sec" tabindex="0" aria-sort="${sortHeaderAria('duration_sec')}">${t('logsTable.duration')} <span class="sort-icon">${sortIcon('duration_sec')}</span></th>
                <th class="${sortHeaderClass('transcript_status')}" data-sort="transcript_status" tabindex="0" aria-sort="${sortHeaderAria('transcript_status')}">${t('logsTable.transcriptStatus')} <span class="sort-icon">${sortIcon('transcript_status')}</span></th>
                ${customerHeader}
                <th class="${sortHeaderClass('project_name')}" data-sort="project_name" tabindex="0" aria-sort="${sortHeaderAria('project_name')}">${projectHeaderTitle} <span class="sort-icon">${sortIcon('project_name')}</span></th>
                <th class="${sortHeaderClass('category')}" data-sort="category" tabindex="0" aria-sort="${sortHeaderAria('category')}">${t('logsTable.category')} <span class="sort-icon">${sortIcon('category')}</span></th>
                <th class="${sortHeaderClass('tags')}" data-sort="tags" tabindex="0" aria-sort="${sortHeaderAria('tags')}">${t('logsTable.tags')} <span class="sort-icon">${sortIcon('tags')}</span></th>
                <th class="logs-col-actions-header">${t('logsTable.actions')}</th>
            </tr>
            <tr class="logs-filter-row">
                <td colspan="2" class="logs-filter-actions-cell">
                    <button type="button" class="btn-danger-small logs-delete-selected ${selectedCount ? 'is-visible' : ''}" data-batch-delete ${selectedCount ? '' : 'disabled'} aria-label="${this._escAttr(t('logsTable.deleteSelected', { count: selectedCount }))}" title="${this._escAttr(t('logsTable.deleteSelectedTitle'))}">
                        <svg class="logs-delete-selected-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="m19 6-1 14H6L5 6"/><path d="M10 11v5"/><path d="M14 11v5"/></svg>
                        <span class="logs-delete-selected-count">${selectedCount}</span>
                    </button>
                </td>
                <td><input type="search" class="logs-filter-input" data-filter-name value="${this._escAttr(this._sessionNameQuery)}" placeholder="${this._escAttr(t('logsTable.filterTitlePlaceholder'))}"></td>
                <td></td><!-- Date column -->
                <td></td><!-- Duration column: keep status filter aligned below its own header -->
                <td><select class="logs-filter-select" data-filter-select="transcript-status">${renderSelectOptions(transcriptStatuses, activeTranscriptStatus, t('logsTable.allTranscriptStatuses'), statusLabel)}</select></td>
                ${customerFilterCell}
                <td><select class="logs-filter-select" data-filter-select="project">${renderSelectOptions(relevantProjects, activeProject, isPersonalScope ? t('logsTable.allPersonalProjects') : t('logsTable.allProjects'))}</select></td>
                <td><select class="logs-filter-select" data-filter-select="category">${renderSelectOptions(categories, activeCategory, t('logsTable.allCategories'))}</select></td>
                <td><select class="logs-filter-select" data-filter-select="tag">${renderSelectOptions(tags, activeTag, t('logsTable.allTags'), t => {
                    const tKey = (t || '').toLowerCase();
                    const count = (this._cachedSessions || []).filter(s => (s.tags || []).some(x => (x || '').toLowerCase() === tKey)).length;
                    return `#${t} (${count})`;
                })}</select></td>
                <td><button type="button" class="logs-reset-filters" data-clear-filters title="${this._escAttr(t('logsTable.clearFiltersTitle'))}">${t('logsTable.clearFilters')}</button></td>
            </tr>`;

        const colGroup = isPersonalScope
            ? `<colgroup><col class="logs-col-check"><col class="logs-col-index"><col class="logs-col-title"><col class="logs-col-date"><col class="logs-col-duration"><col class="logs-col-transcript-status"><col class="logs-col-project"><col class="logs-col-category"><col class="logs-col-tag"><col class="logs-col-actions"></colgroup>`
            : `<colgroup><col class="logs-col-check"><col class="logs-col-index"><col class="logs-col-title"><col class="logs-col-date"><col class="logs-col-duration"><col class="logs-col-transcript-status"><col class="logs-col-customer"><col class="logs-col-project"><col class="logs-col-category"><col class="logs-col-tag"><col class="logs-col-actions"></colgroup>`;

        listEl.innerHTML = `<div class="logs-table-container"><table class="logs-table" data-scope="${activeScope}">${colGroup}<thead>${header}</thead><tbody>${rows}</tbody></table></div>
            <div class="session-pagination">
                <span class="session-pagination-count">${t('logsTable.count', { count: filtered.length })}</span>
                <label>${t('logsTable.pageSizeDisplay')} <select data-page-size><option value="10" ${this._sessionPageSize === 10 ? 'selected' : ''}>10</option><option value="20" ${this._sessionPageSize === 20 ? 'selected' : ''}>20</option><option value="50" ${this._sessionPageSize === 50 ? 'selected' : ''}>50</option></select> ${t('logsTable.pageSizePer')}</label>
                <div class="session-pagination-actions"><button type="button" data-page-prev ${this._sessionPage === 1 ? 'disabled' : ''}>‹</button><span class="session-pagination-page-text">${this._sessionPage} / ${totalPages}</span><button type="button" data-page-next ${this._sessionPage === totalPages ? 'disabled' : ''}>›</button></div>
            </div>`;

        this._bindLogsTableEvents(listEl, filtered, totalPages, { customers, projects, categories, tags, renderSelectOptions, isPersonalScope, isAllScope });
        const selectAllCheckbox = listEl.querySelector('#chk-select-all-sessions');
        if (selectAllCheckbox) {
            selectAllCheckbox.checked = allPageSelected;
            selectAllCheckbox.indeterminate = selectedInPage > 0 && !allPageSelected;
        }
    }

    _formatSessionDate(iso) {
        // Display session created_at (ISO UTC) formatted according to current locale.
        // Falls back to the raw value when parsing fails.
        try {
            if (!iso) return '<span class="logs-empty-value">—</span>';
            const d = new Date(iso);
            if (Number.isNaN(d.getTime())) return this._esc(String(iso).slice(0, 16));
            return this._esc(formatDateTime(d));
        } catch (_) {
            return this._esc(String(iso || '').slice(0, 16));
        }
    }

    _renderSessionTableRow(session, number, isPersonalScope = false, isAllScope = false) {
        const sessionTags = session.tags || [];
        const tags = sessionTags.map(tag => `<button type="button" class="session-tag-badge" data-tag="${this._escAttr(tag)}" title="${this._escAttr(t('logsTable.filterByTag', { tag }))}">#${this._esc(tag)}</button>`).join('') || '<span class="logs-empty-value">—</span>';
        const tagsTitle = sessionTags.map(tag => `#${tag}`).join(', ');
        const customer = session.customer_name ? `<button type="button" class="session-customer-badge" data-customer-id="${this._escAttr(session.customer_id || '')}" title="${this._escAttr(t('logsTable.filterByCustomer', { customer: session.customer_name }))}">${this._esc(session.customer_name)}</button>` : '<span class="logs-empty-value">—</span>';
        const project = session.project_name ? `<button type="button" class="session-project-badge" data-project-id="${this._escAttr(session.project_id || '')}" title="${this._escAttr(t('logsTable.filterByProject', { project: session.project_name }))}">${this._esc(session.project_name)}</button>` : '<span class="logs-empty-value">—</span>';
        const category = session.category ? `<button type="button" class="session-category-badge" data-category="${this._escAttr(session.category)}" title="${this._escAttr(t('logsTable.filterByCategory', { category: session.category }))}">${this._esc(session.category)}</button>` : '<span class="logs-empty-value">—</span>';
        const durationSec = Number(session.duration_sec) || 0;
        const duration = durationSec > 0 ? this._formatPlayerTime(durationSec) : '<span class="logs-empty-value">—</span>';
        const transcriptStatusCell = renderTranscriptStatusCell(session, t, value => this._esc(value), value => this._escAttr(value));
        const playButton = session.has_legacy_only || !session.has_audio ? '' : `<button type="button" class="session-btn-action session-audio-action" data-play-session="${this._escAttr(session.id)}" aria-label="${this._escAttr(t('logsTable.playTooltip'))}" title="${this._escAttr(t('logsTable.playTooltip'))}">▶</button>`;
        const exportZipLabel = getAudioExportText('zipButtonTooltip');
        const exportZipButton = `<button type="button" class="session-btn-action session-zip-export-action" data-export-zip-session="${this._escAttr(session.id)}" aria-label="${this._escAttr(exportZipLabel)}" title="${this._escAttr(exportZipLabel)}" ${this._exportingZipId === session.id ? 'disabled' : ''}><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg></button>`;
        const editButton = session.has_legacy_only ? '' : `<button type="button" class="session-btn-action" data-edit-session="${this._escAttr(session.id)}" title="${this._escAttr(t('logsTable.editTooltip'))}">${PENCIL_YELLOW_ICON}</button>`;

        const scopeBadge = isAllScope
            ? (session.scope === 'personal'
                ? `<span class="scope-badge-personal" style="margin-right:6px; font-size:10px;">${t('scope.personal')}</span>`
                : `<span class="scope-badge-work" style="margin-right:6px; font-size:10px;">${t('scope.work')}</span>`)
            : '';

        const customerTd = isPersonalScope ? '' : `<td>${customer}</td>`;

        return `<tr data-session-id="${this._escAttr(session.id)}" data-legacy="${session.has_legacy_only ? '1' : '0'}">
            <td class="logs-check-column"><input type="checkbox" data-session-check="${this._escAttr(session.id)}" ${this._selectedSessionIds.has(session.id) ? 'checked' : ''}></td>
            <td class="logs-index">${number}</td>
            <td class="logs-title-cell"><button type="button" class="logs-title-link" data-open-session="${this._escAttr(session.id)}">${scopeBadge}${this._esc(session.title || t('logsTable.untitled'))}</button></td>
            <td class="logs-date">${this._formatSessionDate(session.created_at)}</td>
            <td class="logs-duration">${duration}</td>${transcriptStatusCell}${customerTd}<td>${project}</td><td>${category}</td><td><div class="logs-tags" title="${this._escAttr(tagsTitle)}">${tags}</div></td>
            <td><div class="logs-actions">${playButton}${exportZipButton}${editButton}<button type="button" class="session-btn-action" data-copy-session="${this._escAttr(session.id)}" title="${this._escAttr(t('logsTable.copyTooltip'))}">⧉</button><button type="button" class="session-delete-btn" data-delete-session="${this._escAttr(session.id)}" title="${this._escAttr(t('logsTable.deleteTooltip'))}"><svg class="session-delete-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="m19 6-1 14H6L5 6"/><path d="M10 11v5"/><path d="M14 11v5"/></svg></button></div></td>
        </tr>`;
    }

    _bindLogsTableEvents(listEl, filtered, totalPages, optionsContext) {
        const toggleAll = (checked) => {
            const currentPageIds = Array.from(listEl.querySelectorAll('tbody tr[data-session-id]'))
                .map(row => row.dataset.sessionId)
                .filter(Boolean);
            currentPageIds.forEach(id => checked ? this._selectedSessionIds.add(id) : this._selectedSessionIds.delete(id));
            this._renderFilteredSessions();
        };

        const updateProjectSelect = (custId) => {
            if (!optionsContext) return;
            const projectSelect = listEl.querySelector('[data-filter-select="project"]');
            if (!projectSelect) return;
            let availableProjects = optionsContext.projects;
            if (optionsContext.isPersonalScope) {
                availableProjects = availableProjects.filter(p => p.scope === 'personal');
            } else if (!optionsContext.isAllScope) {
                availableProjects = availableProjects.filter(p => (p.scope || 'work') === 'work');
                if (custId) {
                    availableProjects = availableProjects.filter(p => !p.customer_id || p.customer_id === custId);
                }
            } else if (custId) {
                availableProjects = availableProjects.filter(p => !p.customer_id || p.customer_id === custId);
            }
            projectSelect.innerHTML = optionsContext.renderSelectOptions(availableProjects, this._activeProjectFilter[0] || '', optionsContext.isPersonalScope ? t('logsTable.allPersonalProjects') : t('logsTable.allProjects'));
        };

        const applyFilter = (kind, select) => {
            const val = select.value;
            const normalizedValues = val ? [val] : [];
            if (kind === 'customer') {
                this._activeCustomerFilter = normalizedValues;
                const custId = normalizedValues[0];
                if (custId && this._activeProjectFilter.length && optionsContext) {
                    const curr = optionsContext.projects.find(p => p.id === this._activeProjectFilter[0]);
                    if (curr && curr.customer_id && curr.customer_id !== custId) {
                        this._activeProjectFilter = [];
                    }
                }
                updateProjectSelect(custId);
            }
            if (kind === 'project') this._activeProjectFilter = normalizedValues;
            if (kind === 'category') this._activeCategoryFilter = normalizedValues;
            if (kind === 'tag') this._activeTagFilter = normalizedValues;
            if (kind === 'transcript-status') this._activeTranscriptStatusFilter = normalizedValues[0] || '';
            this._sessionPage = 1;
            this._renderFilteredSessions();
        };

        listEl.querySelectorAll('[data-select-all-sessions], #chk-select-all-sessions').forEach(check => {
            check.addEventListener('change', () => toggleAll(check.checked));
        });

        const nameFilter = listEl.querySelector('[data-filter-name]');
        if (nameFilter) {
            let inputTimer;
            nameFilter.addEventListener('input', () => {
                clearTimeout(inputTimer);
                inputTimer = setTimeout(() => {
                    this._sessionNameQuery = nameFilter.value;
                    this._sessionPage = 1;
                    this._renderFilteredSessions();
                }, 150);
            });
            nameFilter.addEventListener('search', () => {
                clearTimeout(inputTimer);
                this._sessionNameQuery = nameFilter.value;
                this._sessionPage = 1;
                this._renderFilteredSessions();
            });
            nameFilter.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    clearTimeout(inputTimer);
                    this._sessionNameQuery = nameFilter.value;
                    this._sessionPage = 1;
                    this._renderFilteredSessions();
                }
            });
        }

        listEl.querySelectorAll('[data-filter-select]').forEach(select => {
            select.addEventListener('change', () => applyFilter(select.dataset.filterSelect, select));
        });

        listEl.querySelector('[data-clear-filters]')?.addEventListener('click', () => {
            this._sessionNameQuery = '';
            this._activeCustomerFilter = [];
            this._activeProjectFilter = [];
            this._activeCategoryFilter = [];
            this._activeTagFilter = [];
            this._activeTranscriptStatusFilter = '';
            this._selectedSessionIds.clear();
            this._sessionSelectionAnchorId = null;
            this._sessionPage = 1;
            const nameInput = listEl.querySelector('[data-filter-name]');
            if (nameInput) nameInput.value = '';
            listEl.querySelectorAll('[data-filter-select]').forEach(s => { s.value = ''; });
            updateProjectSelect(null);
            this._renderFilteredSessions();
        });

        listEl.querySelector('[data-batch-delete]')?.addEventListener('click', () => this._deleteSelectedSessions());

        listEl.querySelectorAll('[data-sort]').forEach(header => {
            const sort = () => {
                const field = header.dataset.sort;
                this._sessionSort = this._sessionSort.field === field
                    ? { field, dir: this._sessionSort.dir === 'asc' ? 'desc' : 'asc' }
                    : { field, dir: 'asc' };
                try { localStorage.setItem('meet_minder_logs_sort', JSON.stringify(this._sessionSort)); } catch (_) {}
                this._sessionPage = 1;
                this._renderFilteredSessions();
            };
            header.addEventListener('click', sort);
            header.addEventListener('keydown', (event) => {
                if (event.key !== 'Enter' && event.key !== ' ') return;
                event.preventDefault();
                sort();
            });
        });

        listEl.querySelector('[data-page-size]')?.addEventListener('change', (event) => {
            this._sessionPageSize = Number(event.target.value);
            this._sessionPage = 1;
            try { localStorage.setItem('meet_minder_logs_page_size', String(this._sessionPageSize)); } catch (_) {}
            this._renderFilteredSessions();
        });

        listEl.querySelector('[data-page-prev]')?.addEventListener('click', () => { this._sessionPage--; this._renderFilteredSessions(); });
        listEl.querySelector('[data-page-next]')?.addEventListener('click', () => { this._sessionPage++; this._renderFilteredSessions(); });

        this._bindSessionRowEvents(listEl);
    }

    _bindSessionRowEvents(tableContainer) {
        if (!this._selectedSessionIds) this._selectedSessionIds = new Set();

        const sessionScopeForBadge = (badge) => {
            const sessionId = badge.closest('[data-session-id]')?.dataset.sessionId;
            const session = (this._cachedSessions || []).find(item => item.id === sessionId);
            return session?.scope === 'personal' ? 'personal' : 'work';
        };
        tableContainer.querySelectorAll('.session-customer-badge[data-customer-id]').forEach(badge => {
            badge.addEventListener('click', (event) => {
                event.stopPropagation();
                if (badge.dataset.customerId) this._jumpToLogsWithFilter('customer', badge.dataset.customerId, sessionScopeForBadge(badge));
            });
        });
        tableContainer.querySelectorAll('.session-project-badge[data-project-id]').forEach(badge => {
            badge.addEventListener('click', (event) => {
                event.stopPropagation();
                if (badge.dataset.projectId) this._jumpToLogsWithFilter('project', badge.dataset.projectId, sessionScopeForBadge(badge));
            });
        });
        tableContainer.querySelectorAll('.session-category-badge[data-category]').forEach(badge => {
            badge.addEventListener('click', (event) => {
                event.stopPropagation();
                if (badge.dataset.category) this._jumpToLogsWithFilter('category', badge.dataset.category, sessionScopeForBadge(badge));
            });
        });
        tableContainer.querySelectorAll('.session-tag-badge[data-tag]').forEach(badge => {
            badge.addEventListener('click', (event) => {
                event.stopPropagation();
                if (badge.dataset.tag) this._jumpToLogsWithFilter('tag', badge.dataset.tag, sessionScopeForBadge(badge));
            });
        });

        tableContainer.querySelectorAll('[data-session-check]').forEach(check => {
            check.addEventListener('click', (event) => {
                const id = check.dataset.sessionCheck;
                const selectionOrder = this._sessionSelectionOrder || [];
                const anchorIndex = this._sessionSelectionAnchorId
                    ? selectionOrder.indexOf(this._sessionSelectionAnchorId)
                    : -1;
                const targetIndex = selectionOrder.indexOf(id);
                const isRangeSelection = event.shiftKey && anchorIndex >= 0 && targetIndex >= 0;

                if (isRangeSelection) {
                    const start = Math.min(anchorIndex, targetIndex);
                    const end = Math.max(anchorIndex, targetIndex);
                    for (const rangeId of selectionOrder.slice(start, end + 1)) {
                        check.checked ? this._selectedSessionIds.add(rangeId) : this._selectedSessionIds.delete(rangeId);
                    }
                } else {
                    check.checked ? this._selectedSessionIds.add(id) : this._selectedSessionIds.delete(id);
                    this._sessionSelectionAnchorId = id;
                }
                this._renderFilteredSessions();
            });
        });
        tableContainer.querySelectorAll('[data-open-session]').forEach(button => button.addEventListener('click', () => this._openSession(button.dataset.openSession, button.closest('tr').dataset.legacy === '1')));
        tableContainer.querySelectorAll('[data-play-session]').forEach(button => button.addEventListener('click', (event) => {
            event.stopPropagation();
            this._playSessionTTS(button.dataset.playSession, button.closest('tr')?.dataset.legacy === '1');
        }));
        tableContainer.querySelectorAll('[data-export-zip-session]').forEach(button => button.addEventListener('click', (event) => {
            event.stopPropagation();
            this._exportSessionZip(button.dataset.exportZipSession);
        }));
        tableContainer.querySelectorAll('[data-edit-session]').forEach(button => button.addEventListener('click', () => {
            const session = this._cachedSessions.find(item => item.id === button.dataset.editSession);
            if (session) this._editSessionMetadata(session);
        }));
        tableContainer.querySelectorAll('[data-copy-session]').forEach(button => button.addEventListener('click', () => this._copySession(button.dataset.copySession, button.closest('tr').dataset.legacy === '1')));
        tableContainer.querySelectorAll('[data-delete-session]').forEach(button => button.addEventListener('click', () => this._deleteSessionFromTable(button.dataset.deleteSession)));
    }

    async _copySession(id, isLegacy) {
        try {
            const text = isLegacy ? await invoke('read_legacy_session', { id }) : (await invoke('read_session', { id })).md;
            if (text) {
                await navigator.clipboard.writeText(text);
                this._showToast(t('logsTable.copySuccess'), 'success');
            }
        } catch (err) {
            this._showToast(t('session.copyFailed', { error: err }), 'error');
        }
    }

    async _deleteSessionFromTable(id) {
        if (id === sessionStore.id) {
            this._showToast(t('session.deleteRunningError'), 'error');
            return;
        }
        const sess = (this._cachedSessions || []).find(s => s.id === id);
        const title = sess?.title || id;
        const agreed = await this._promptConfirmDelete({
            title: t('modal.delete.title'),
            message: t('modal.delete.confirmSingle', { title }),
            confirmText: t('modal.delete.confirm'),
        });
        if (!agreed) return;

        try {
            await invoke('delete_session', { id });
            this._selectedSessionIds.delete(id);
            if (this._sessionSelectionAnchorId === id) this._sessionSelectionAnchorId = null;
            this._showToast(t('modal.delete.singleSuccess'), 'success');
            await this._showSessions();
        } catch (err) {
            this._showToast(t('modal.delete.failed', { error: err }), 'error');
        }
    }

    _renderLegacySessionCards() {
        const listEl = document.getElementById('sessions-list');
        if (!listEl) return;

        let filtered = this._cachedSessions || [];
        if (this._activeCustomerFilter) {
            filtered = filtered.filter(s => s.customer_id === this._activeCustomerFilter);
        }
        if (this._activeProjectFilter) {
            filtered = filtered.filter(s => s.project_id === this._activeProjectFilter);
        }
        if (this._activeCategoryFilter) {
            filtered = filtered.filter(s => s.category === this._activeCategoryFilter);
        }
        if (this._activeTagFilter) {
            filtered = filtered.filter(s => (s.tags || []).includes(this._activeTagFilter));
        }

        if (filtered.length === 0) {
            listEl.innerHTML = `<div class="sessions-empty">${this._esc(t('logsTable.empty'))}</div>`;
            this._updateBatchSelectionUI();
            return;
        }

        listEl.innerHTML = filtered.map(s => this._renderSessionItem(s)).join('');
        this._updateBatchSelectionUI();

        // Checkbox changes
        listEl.querySelectorAll('.session-item-chk').forEach(chk => {
            chk.addEventListener('click', (e) => e.stopPropagation());
            chk.addEventListener('change', (e) => {
                const id = e.target.dataset.id;
                if (e.target.checked) this._selectedSessionIds.add(id);
                else this._selectedSessionIds.delete(id);
                this._updateBatchSelectionUI();
            });
        });

        // Edit session metadata & rename combined
        listEl.querySelectorAll('.session-btn-action.retranscript').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                this._retranscribeSession(btn.dataset.id);
            });
        });

        listEl.querySelectorAll('.session-btn-action.edit-meta').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const id = btn.dataset.id;
                const sess = this._cachedSessions.find(s => s.id === id);
                if (sess) {
                    this._editSessionMetadata(sess);
                }
            });
        });

        // Customer badge click on item (filters by that customer)
        listEl.querySelectorAll('.session-customer-badge').forEach(badge => {
            badge.addEventListener('click', (e) => {
                e.stopPropagation();
                const cid = badge.dataset.customerId;
                if (cid) {
                    this._activeCustomerFilter = (this._activeCustomerFilter === cid) ? null : cid;
                    this._renderCustomerFilterBar();
                    this._renderProjectFilterBar();
                    this._renderFilteredSessions();
                }
            });
        });

        // Project badge click on item (filters by that project)
        listEl.querySelectorAll('.session-project-badge').forEach(badge => {
            badge.addEventListener('click', (e) => {
                e.stopPropagation();
                const pid = badge.dataset.projectId;
                if (pid) {
                    this._activeProjectFilter = (this._activeProjectFilter === pid) ? null : pid;
                    this._renderProjectFilterBar();
                    this._renderFilteredSessions();
                }
            });
        });

        // Category badge click on item (filters by that category)
        listEl.querySelectorAll('.session-category-badge').forEach(badge => {
            badge.addEventListener('click', (e) => {
                e.stopPropagation();
                const cat = badge.dataset.category;
                if (cat) {
                    this._activeCategoryFilter = (this._activeCategoryFilter === cat) ? null : cat;
                    this._renderCategoryFilterSelect();
                    this._renderFilteredSessions();
                }
            });
        });

        // Tag badge click on item (filters by that tag)
        listEl.querySelectorAll('.session-tag-badge').forEach(badge => {
            badge.addEventListener('click', (e) => {
                e.stopPropagation();
                const tag = badge.dataset.tag;
                if (tag) {
                    this._activeTagFilter = (this._activeTagFilter === tag) ? null : tag;
                    this._renderTagFilterSelect();
                    this._renderFilteredSessions();
                }
            });
        });

        // TTS play
        listEl.querySelectorAll('.session-btn-action.play-tts').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const id = btn.dataset.id;
                const legacy = btn.dataset.legacy === '1';
                this._playSessionTTS(id, legacy);
            });
        });

        // Export zip
        listEl.querySelectorAll('.session-btn-action.export-zip').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                this._exportSessionZip(btn.dataset.id);
            });
        });

        // Copy session
        listEl.querySelectorAll('.session-btn-action.copy-session').forEach(btn => {
            btn.addEventListener('click', async (e) => {
                e.stopPropagation();
                const id = btn.dataset.id;
                const legacy = btn.dataset.legacy === '1';
                try {
                    let text = '';
                    if (legacy) {
                        text = await invoke('read_legacy_session', { id });
                    } else {
                        const res = await invoke('read_session', { id });
                        text = res.md;
                    }
                    if (text) {
                        await navigator.clipboard.writeText(text);
                        this._showToast(t('logsTable.copySuccess'), 'success');
                        const orig = btn.innerHTML;
                        btn.innerHTML = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#85e0a3" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>`;
                        setTimeout(() => { if (btn) btn.innerHTML = orig; }, 1500);
                    }
                } catch (err) {
                    this._showToast(t('session.copyFailed', { error: err }), 'error');
                }
            });
        });

        // Delete
        listEl.querySelectorAll('.session-delete-btn').forEach(btn => {
            btn.addEventListener('click', async (e) => {
                e.stopPropagation();
                const id = btn.dataset.id;
                if (id === sessionStore.id) {
                    this._showToast(t('session.deleteRunningError'), 'error');
                    return;
                }
                const sess = (this._cachedSessions || []).find(s => s.id === id);
                const title = sess?.title || id;
                const agreed = await this._promptConfirmDelete({
                    title: t('modal.delete.title'),
                    message: t('modal.delete.confirmSingle', { title }),
                    confirmText: t('modal.delete.confirm'),
                });
                if (!agreed) return;
                try {
                    await invoke('delete_session', { id });
                    this._selectedSessionIds.delete(id);
                    if (this._sessionSelectionAnchorId === id) this._sessionSelectionAnchorId = null;
                    await this._showSessions();
                    this._showToast(t('modal.delete.singleSuccess'), 'success');
                } catch (err) {
                    this._showToast(t('modal.delete.failed', { error: err }), 'error');
                }
            });
        });

        // Item click
        listEl.querySelectorAll('.session-item').forEach(item => {
            item.addEventListener('click', (e) => {
                if (e.target.closest('.session-delete-btn, .session-btn-action, .session-tag-badge, .session-project-badge, .session-customer-badge, .session-category-badge, .session-item-chk')) return;
                const id = item.dataset.id;
                const legacy = item.dataset.legacy === '1';
                this._openSession(id, legacy);
            });
        });
    }

    _renderSessionItem(s) {
        const title = this._esc(s.title || t('logsTable.untitled'));
        const created = s.created_at ? this._esc(formatDateTime(s.created_at)) : '—';
        const duration = this._formatPlayerTime(Number(s.duration_sec) || 0);
        const engine = s.engine || 'unknown';
        const engineBadge = s.has_legacy_only
            ? `<span class="session-badge badge-legacy">legacy</span>`
            : `<span class="session-badge badge-engine">${this._esc(engine)}</span>`;
        const isSingleLanguage = !s.target_lang || s.target_lang === 'none' || s.target_lang === 'off';
        const langPair = s.source_lang
            ? (isSingleLanguage
                ? `<span class="session-badge session-language-pair">${this._formatLanguage(s.source_lang)}</span>`
                : `<span class="session-badge session-language-pair">${this._formatLanguage(s.source_lang)} <span class="session-language-arrow">→</span> ${this._formatLanguage(s.target_lang)}</span>`)
            : '';
        const segCount = s.segment_count > 0 ? `<span class="session-meta-dim">${this._esc(t('logsTable.segmentCount', { count: s.segment_count }))}</span>` : '';
        const isChecked = this._selectedSessionIds.has(s.id);

        // Customer badge
        const customerBadge = (!s.has_legacy_only && s.customer_name)
            ? `<span class="session-customer-badge" data-customer-id="${this._escAttr(s.customer_id || '')}" style="border-color:${this._escAttr(s.customer_color || '#431A46')}44; color:${this._escAttr(s.customer_color || '#D9B0DE')}; background:${this._escAttr(s.customer_color || '#431A46')}1a;" title="${this._escAttr(t('logsTable.filterByCustomer', { customer: s.customer_name }))}">🤝 ${this._esc(s.customer_name)}</span>`
            : '';

        // Project badge
        const projectBadge = (!s.has_legacy_only && s.project_name)
            ? `<span class="session-project-badge ${s.project_status === 'archived' ? 'archived' : ''}" data-project-id="${this._escAttr(s.project_id || '')}" style="border-color:${this._escAttr(s.project_color || '#431A46')}44; color:${this._escAttr(s.project_color || '#D9B0DE')}; background:${this._escAttr(s.project_color || '#431A46')}1a;" title="${this._escAttr(t('logsTable.filterByProject', { project: s.project_name }))}${s.project_status === 'archived' ? t('logsTable.statusArchived') : ''}">🚀 ${this._esc(s.project_name)}</span>`
            : '';

        // Category badge
        const categoryBadge = (!s.has_legacy_only && s.category)
            ? `<span class="session-category-badge" data-category="${this._escAttr(s.category)}" title="${this._escAttr(t('logsTable.filterByCategory', { category: s.category }))}">🗂️ ${this._esc(s.category)}</span>`
            : '';

        // Tags
        const tagsHtml = (!s.has_legacy_only && s.tags && s.tags.length > 0)
            ? s.tags.map(tTag => `<span class="session-tag-badge" data-tag="${this._escAttr(tTag)}" title="${this._escAttr(t('logsTable.filterByTag', { tag: tTag }))}">#${this._esc(tTag)}</span>`).join('')
            : '';

        const playBtn = !s.has_legacy_only
            ? `<button type="button" class="session-btn-action play-tts" data-id="${this._escAttr(s.id)}" data-legacy="0" aria-label="${this._escAttr(t('logsTable.playTooltip'))}" title="${this._escAttr(t('logsTable.playTooltip'))}">▶</button>`
            : '';
        const exportZipLabel = getAudioExportText('zipButtonTooltip');
        const exportZipBtn = `<button type="button" class="session-btn-action session-zip-export-action export-zip" data-id="${this._escAttr(s.id)}" aria-label="${this._escAttr(exportZipLabel)}" title="${this._escAttr(exportZipLabel)}" ${this._exportingZipId === s.id ? 'disabled' : ''}><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg></button>`;
        const editBtn = !s.has_legacy_only
            ? `<button type="button" class="session-btn-action edit-meta" data-id="${this._escAttr(s.id)}" title="${this._escAttr(t('logsTable.editTooltip'))}">${PENCIL_YELLOW_ICON}${this._esc(t('common.edit'))}</button>`
            : '';

        const minutesBadge = s.has_meeting_minutes
            ? `<span class="session-badge" style="background:#10b98126;color:#34d399;border:1px solid #10b9814d;" title="${this._escAttr(t('session.minutesBadgeDone'))}">📋 Minutes</span>`
            : '';

        return `<div class="session-item" data-id="${this._escAttr(s.id)}" data-legacy="${s.has_legacy_only ? '1' : '0'}">
            <div class="session-item-row1">
                <input type="checkbox" class="session-item-chk" data-id="${this._escAttr(s.id)}" ${isChecked ? 'checked' : ''} />
                <span class="session-item-title">${title}</span>
                <div class="session-actions-inline">
                    ${playBtn}
                    ${exportZipBtn}
                    ${editBtn}
                    <button type="button" class="session-btn-action copy-session" data-id="${this._escAttr(s.id)}" data-legacy="${s.has_legacy_only ? '1' : '0'}" title="${this._escAttr(t('logsTable.copyTooltip'))}">
                        <svg class="icon-copy-svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                            <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
                            <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
                        </svg>
                    </button>
                    <button type="button" class="session-delete-btn" data-id="${this._escAttr(s.id)}" title="${this._escAttr(t('logsTable.deleteTooltip'))}"><svg class="session-delete-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="m19 6-1 14H6L5 6"/><path d="M10 11v5"/><path d="M14 11v5"/></svg></button>
                </div>
            </div>
            <div class="session-item-row2">
                ${customerBadge}
                ${projectBadge}
                ${categoryBadge}
                ${minutesBadge}
                ${engineBadge}
                ${langPair}
                ${tagsHtml}
                <span class="session-meta-dim">${created}</span>
                ${duration ? `<span class="session-meta-dim">${duration}</span>` : ''}
                ${segCount}
            </div>
        </div>`;
    }

    async _editSessionMetadata(sess) {
        const modal = document.getElementById('modal-edit-tags');
        const inputTitle = document.getElementById('input-edit-session-title');
        const selectCust = document.getElementById('select-edit-session-customer');
        const selectProj = document.getElementById('select-edit-session-project');
        const selectCat = document.getElementById('select-edit-session-category');
        const inputTags = document.getElementById('input-edit-tags-value');
        const suggestionsBox = document.getElementById('edit-session-tags-suggestions');
        if (!modal) return;

        const id = sess.id;
        const currentTitle = sess.title || '';
        const currentCustomerId = sess.customer_id || '';
        const currentProjectId = sess.project_id || '';
        const currentCategory = sess.category || '';
        const currentTags = Array.isArray(sess.tags) ? sess.tags : [];
        const currentScope = sess.scope || 'work';

        const [reg, knownTags] = await Promise.all([
            this._loadProjectRegistry(),
            this._getAllKnownTags(currentScope),
        ]);

        if (inputTitle) inputTitle.value = currentTitle;
        if (inputTags) inputTags.value = currentTags.map(t => `#${t}`).join(', ');
        let cleanupTags = this._setupTagAutocomplete(inputTags, suggestionsBox, knownTags);

        const allCustomers = reg.customers || [];
        const allProjects = reg.projects || [];

        // Populate customer select
        if (selectCust) {
            let custHtml = `<option value="">${this._esc(t('modal.importAudio.noCustomer'))}</option>`;
            for (const c of allCustomers) {
                const statusSuffix = c.status === 'archived' ? t('logsTable.statusArchived') : '';
                custHtml += `<option value="${this._escAttr(c.id)}">🤝 ${this._esc(c.name)}${statusSuffix}</option>`;
            }
            selectCust.innerHTML = custHtml;
            selectCust.value = currentCustomerId;
        }

        const workRadio = document.querySelector('input[name="edit-session-scope"][value="work"]');
        const personalRadio = document.querySelector('input[name="edit-session-scope"][value="personal"]');
        const custWrap = document.getElementById('edit-customer-field-wrap');

        const labelEditProj = document.getElementById('label-edit-session-project');
        if (currentScope === 'personal') {
            if (personalRadio) personalRadio.checked = true;
            if (workRadio) workRadio.checked = false;
            if (custWrap) custWrap.style.display = 'none';
            if (labelEditProj) {
                labelEditProj.dataset.i18n = 'modal.metadata.personalProjectLabel';
                labelEditProj.textContent = t('modal.metadata.personalProjectLabel');
            }
        } else {
            if (workRadio) workRadio.checked = true;
            if (personalRadio) personalRadio.checked = false;
            if (custWrap) custWrap.style.display = '';
            if (labelEditProj) {
                labelEditProj.dataset.i18n = 'modal.metadata.projectLabel';
                labelEditProj.textContent = t('modal.metadata.projectLabel');
            }
        }
        document.querySelectorAll('#edit-session-scope-group .scope-radio-btn').forEach(btn => {
            const rad = btn.querySelector('input[type="radio"]');
            btn.classList.toggle('active', rad && rad.checked);
        });

        const getCurrentChosenEditScope = () => {
            return document.querySelector('input[name="edit-session-scope"]:checked')?.value || 'work';
        };

        const updateCategoriesDropdown = (scope, selectedValue = selectCat?.value || '') => {
            if (!selectCat) return;
            const availableCategories = (reg.categories || []).filter(category => {
                const categoryScope = category.scope || 'work';
                return categoryScope === scope;
            });
            let catHtml = `<option value="">${this._esc(t('modal.importAudio.noCategory'))}</option>`;
            for (const category of availableCategories) {
                catHtml += `<option value="${this._escAttr(category.name)}">🗂️ ${this._esc(category.name)}</option>`;
            }
            selectCat.innerHTML = catHtml;
            selectCat.value = availableCategories.some(category => category.name === selectedValue) ? selectedValue : '';
        };

        const refreshTagAutocomplete = (scope) => {
            if (!inputTags) return;
            cleanupTags?.();
            cleanupTags = this._setupTagAutocomplete(inputTags, suggestionsBox, this._getKnownTagsForScope(scope, false));
        };

        // Helper to populate projects
        const updateProjectsDropdown = (selectedCustomerId, scope) => {
            if (!selectProj) return;
            let filteredProjs = allProjects;
            if (scope === 'personal') {
                filteredProjs = allProjects.filter(p => p.scope === 'personal' || p.id === currentProjectId);
            } else {
                filteredProjs = allProjects.filter(p => (p.scope || 'work') === 'work' || p.id === currentProjectId);
                if (selectedCustomerId) {
                    filteredProjs = filteredProjs.filter(p => p.customer_id === selectedCustomerId || p.id === currentProjectId);
                }
            }
            let projHtml = `<option value="">${this._esc(t('modal.importAudio.noProject'))}</option>`;
            for (const p of filteredProjs) {
                const statusSuffix = p.status === 'archived' ? t('logsTable.statusArchived') : '';
                projHtml += `<option value="${this._escAttr(p.id)}">🚀 ${this._esc(p.name)}${statusSuffix}</option>`;
            }
            selectProj.innerHTML = projHtml;
            if (filteredProjs.some(p => p.id === currentProjectId)) {
                selectProj.value = currentProjectId;
            } else {
                selectProj.value = '';
            }
        };

        updateProjectsDropdown(currentCustomerId, getCurrentChosenEditScope());

        const onScopeChange = () => {
            const curScope = getCurrentChosenEditScope();
            document.querySelectorAll('#edit-session-scope-group .scope-radio-btn').forEach(btn => {
                const rad = btn.querySelector('input[type="radio"]');
                btn.classList.toggle('active', rad && rad.checked);
            });
            if (custWrap) {
                custWrap.style.display = curScope === 'personal' ? 'none' : '';
            }
            if (labelEditProj) {
                const i18nKey = curScope === 'personal' ? 'modal.metadata.personalProjectLabel' : 'modal.metadata.projectLabel';
                labelEditProj.dataset.i18n = i18nKey;
                labelEditProj.textContent = t(i18nKey);
            }
            if (curScope === 'personal' && selectCust) {
                selectCust.value = '';
            }
            updateProjectsDropdown(selectCust?.value, curScope);
            updateCategoriesDropdown(curScope);
            refreshTagAutocomplete(curScope);
        };

        const onScopeBtnClick = (e) => {
            const label = e.currentTarget;
            const rad = label.querySelector('input[type="radio"]');
            if (rad && !rad.checked) {
                rad.checked = true;
                onScopeChange();
            }
        };

        document.querySelectorAll('#edit-session-scope-group .scope-radio-btn').forEach(btn => {
            btn.addEventListener('click', onScopeBtnClick);
        });

        document.querySelectorAll('input[name="edit-session-scope"]').forEach(r => {
            r.addEventListener('change', onScopeChange);
        });

        const onCustChange = () => {
            updateProjectsDropdown(selectCust?.value, getCurrentChosenEditScope());
        };
        const onProjChange = () => {
            const pId = selectProj?.value;
            if (pId) {
                const foundProj = allProjects.find(p => p.id === pId);
                if (foundProj && foundProj.customer_id && selectCust) {
                    selectCust.value = foundProj.customer_id;
                }
            }
        };

        selectCust?.addEventListener('change', onCustChange);
        selectProj?.addEventListener('change', onProjChange);

        updateCategoriesDropdown(currentScope, currentCategory);

        modal.style.display = 'flex';
        inputTitle?.focus();

        return new Promise((resolve) => {
            const onConfirm = async () => {
                cleanup();
                modal.style.display = 'none';
                const newTitle = inputTitle?.value.trim() || currentTitle;
                const newScope = getCurrentChosenEditScope();
                const newCustomerId = newScope === 'personal' ? null : (selectCust?.value || null);
                const newProjectId = selectProj?.value || null;
                const newCategory = selectCat?.value || null;
                const cleanTags = (inputTags?.value || '')
                    .split(',')
                    .map(t => t.trim().replace(/^#/, '').toLowerCase())
                    .filter(Boolean);
                try {
                    await invoke('update_session_metadata', {
                        id,
                        title: newTitle,
                        customerId: newCustomerId,
                        projectId: newProjectId,
                        category: newCategory,
                        tags: cleanTags,
                        scope: newScope,
                    });
                    sess.scope = newScope;
                    if (sessionStore.id === id) {
                        sessionStore.title = newTitle;
                        sessionStore.customerId = newCustomerId;
                        sessionStore.projectId = newProjectId;
                        sessionStore.category = newCategory;
                        sessionStore.tags = cleanTags;
                        sessionStore.scope = newScope;
                    }
                    if (this._currentViewedSession && this._currentViewedSession.id === id) {
                        try {
                            const refreshed = await invoke('read_session', { id });
                            this._currentSessionJson = refreshed.json;
                            const titleEl = document.getElementById('session-viewer-title');
                            if (titleEl) titleEl.textContent = refreshed.json?.title || id;
                            if (this._sessionAudioId === id) {
                                this._sessionAudioTitle = refreshed.json?.title || this._sessionAudioTitle;
                                this._syncSessionMiniPlayerUI();
                            }
                            await this._renderSessionViewerMetadata(refreshed.json);
                        } catch (refErr) {
                            console.warn('[App] Failed to refresh viewer after metadata edit:', refErr);
                        }
                    }
                    this._showToast(t('modal.metadata.success'), 'success');
                    await this._showSessions();
                } catch (err) {
                    this._showToast(t('modal.metadata.failed', { error: err }), 'error');
                }
                resolve();
            };
            const onCancel = () => {
                cleanup();
                modal.style.display = 'none';
                resolve();
            };
            const onKeyDown = (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    onConfirm();
                } else if (e.key === 'Escape') {
                    e.preventDefault();
                    onCancel();
                }
            };
            const cleanup = () => {
                cleanupTags?.();
                document.querySelectorAll('#edit-session-scope-group .scope-radio-btn').forEach(btn => {
                    btn.removeEventListener('click', onScopeBtnClick);
                });
                document.querySelectorAll('input[name="edit-session-scope"]').forEach(r => {
                    r.removeEventListener('change', onScopeChange);
                });
                selectCust?.removeEventListener('change', onCustChange);
                selectProj?.removeEventListener('change', onProjChange);
                document.getElementById('btn-confirm-edit-tags')?.removeEventListener('click', onConfirm);
                document.getElementById('btn-cancel-edit-tags')?.removeEventListener('click', onCancel);
                document.getElementById('btn-close-edit-tags')?.removeEventListener('click', onCancel);
                inputTitle?.removeEventListener('keydown', onKeyDown);
                inputTags?.removeEventListener('keydown', onKeyDown);
            };

            document.getElementById('btn-confirm-edit-tags')?.addEventListener('click', onConfirm);
            document.getElementById('btn-cancel-edit-tags')?.addEventListener('click', onCancel);
            document.getElementById('btn-close-edit-tags')?.addEventListener('click', onCancel);
            inputTitle?.addEventListener('keydown', onKeyDown);
            inputTags?.addEventListener('keydown', onKeyDown);
        });
    }

    // ─── Settings Data Management Tabs ─────────────────────────────────────

    _promptConfirmDelete({
        title = t('modal.delete.title'),
        message = t('modal.delete.message'),
        confirmText = t('modal.delete.confirm'),
        cancelText = t('modal.cancel'),
        alternateText = '',
        confirmDisabled = false,
        icon = '🗑️',
        variant = 'danger',
    }) {
        return new Promise((resolve) => {
            const modal = document.getElementById('modal-confirm-delete');
            const titleEl = document.getElementById('confirm-delete-title-text');
            const titleIconEl = document.getElementById('confirm-delete-title-icon');
            const titleHeading = document.getElementById('confirm-delete-title');
            const msgEl = document.getElementById('confirm-delete-message');
            const agreeBtn = document.getElementById('btn-agree-confirm-delete');
            const cancelBtn = document.getElementById('btn-cancel-confirm-delete');
            const alternateBtn = document.getElementById('btn-alternate-confirm-delete');
            const closeBtn = document.getElementById('btn-close-confirm-delete');
            const previousFocus = document.activeElement;

            if (!modal) {
                if (alternateText) {
                    const choice = window.prompt(`${message}\n\n1. ${confirmText}\n2. ${alternateText}\n\n${cancelText}`);
                    resolve(choice === '1' ? true : choice === '2' ? 'alternate' : false);
                    return;
                }
                resolve(window.confirm(message));
                return;
            }

            if (titleEl) titleEl.textContent = title;
            if (titleIconEl) {
                if (icon === '🗑️') titleIconEl.innerHTML = TRASH_CAN_ICON;
                else titleIconEl.textContent = icon;
            }
            if (titleHeading) {
                titleHeading.style.color = variant === 'primary'
                    ? 'var(--md-sys-color-primary)'
                    : '#ef4444';
            }
            if (msgEl) msgEl.textContent = message;
            if (agreeBtn) {
                agreeBtn.textContent = confirmText;
                agreeBtn.classList.toggle('danger-btn', variant !== 'primary');
                agreeBtn.classList.toggle('primary-action-btn', variant === 'primary');
            }
            if (cancelBtn) cancelBtn.textContent = cancelText;
            if (alternateBtn) {
                alternateBtn.textContent = alternateText;
                alternateBtn.hidden = !alternateText;
            }
            if (agreeBtn) agreeBtn.disabled = confirmDisabled;

            const focusable = () => Array.from(modal.querySelectorAll(
                'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
            )).filter((element) => !element.disabled && element.offsetParent !== null);

            const onKeyDown = (e) => {
                if (e.key === 'Escape') {
                    e.preventDefault();
                    onCancel();
                } else if (e.key === 'Enter' && !agreeBtn?.disabled) {
                    e.preventDefault();
                    onAgree();
                } else if (e.key === 'Tab') {
                    const elements = focusable();
                    if (elements.length === 0) return;
                    const first = elements[0];
                    const last = elements[elements.length - 1];
                    if (e.shiftKey && document.activeElement === first) {
                        e.preventDefault();
                        last.focus();
                    } else if (!e.shiftKey && document.activeElement === last) {
                        e.preventDefault();
                        first.focus();
                    }
                }
            };

            const cleanup = () => {
                modal.style.display = 'none';
                agreeBtn?.removeEventListener('click', onAgree);
                cancelBtn?.removeEventListener('click', onCancel);
                alternateBtn?.removeEventListener('click', onAlternate);
                closeBtn?.removeEventListener('click', onCancel);
                modal.removeEventListener('click', onBackdrop);
                window.removeEventListener('keydown', onKeyDown);
                if (alternateBtn) alternateBtn.hidden = true;
                if (agreeBtn) agreeBtn.disabled = false;
                if (previousFocus && typeof previousFocus.focus === 'function') previousFocus.focus();
            };

            const onAgree = () => {
                cleanup();
                resolve(true);
            };

            const onCancel = () => {
                cleanup();
                resolve(false);
            };

            const onAlternate = () => {
                cleanup();
                resolve('alternate');
            };

            const onBackdrop = (e) => {
                if (e.target === modal) {
                    cleanup();
                    resolve(false);
                }
            };

            agreeBtn?.addEventListener('click', onAgree);
            cancelBtn?.addEventListener('click', onCancel);
            alternateBtn?.addEventListener('click', onAlternate);
            closeBtn?.addEventListener('click', onCancel);
            modal.addEventListener('click', onBackdrop);
            window.addEventListener('keydown', onKeyDown);

            modal.style.display = 'flex';
            requestAnimationFrame(() => (cancelBtn || agreeBtn || closeBtn)?.focus());
        });
    }

    // ─── Add Customer / Add Project Modals ──────────────────────────────────

    // ─── Add / Edit Customer & Add Project Modals ──────────────────────────

    _openAddCustomerModal() {
        const modal = document.getElementById('modal-add-customer');
        if (!modal) return;
        const titleEl = document.getElementById('modal-cust-title');
        const idInput = document.getElementById('input-modal-cust-id');
        const nameInput = document.getElementById('input-modal-cust-name');
        const codeInput = document.getElementById('input-modal-cust-code');
        const statusSelect = document.getElementById('select-modal-cust-status');
        const colorInput = document.getElementById('input-modal-cust-color');
        const descInput = document.getElementById('input-modal-cust-desc');
        const projsSec = document.getElementById('modal-cust-projs-section');
        const saveBtn = document.getElementById('btn-save-add-customer');

        if (titleEl) titleEl.textContent = t('modal.cust.titleAdd');
        if (idInput) idInput.value = '';
        if (nameInput) nameInput.value = '';
        if (codeInput) codeInput.value = '';
        if (statusSelect) statusSelect.value = 'active';
        if (colorInput) colorInput.value = '#431A46';
        if (descInput) descInput.value = '';
        if (projsSec) projsSec.style.display = 'none';
        if (saveBtn) saveBtn.textContent = t('modal.cust.saveAdd');

        modal.style.display = 'flex';
        setTimeout(() => nameInput?.focus(), 50);
    }

    async _openEditCustomerModal(customer) {
        if (!customer) return;
        const modal = document.getElementById('modal-add-customer');
        if (!modal) return;
        const titleEl = document.getElementById('modal-cust-title');
        const idInput = document.getElementById('input-modal-cust-id');
        const nameInput = document.getElementById('input-modal-cust-name');
        const codeInput = document.getElementById('input-modal-cust-code');
        const statusSelect = document.getElementById('select-modal-cust-status');
        const colorInput = document.getElementById('input-modal-cust-color');
        const descInput = document.getElementById('input-modal-cust-desc');
        const projsSec = document.getElementById('modal-cust-projs-section');
        const projsList = document.getElementById('modal-cust-projs-list');
        const saveBtn = document.getElementById('btn-save-add-customer');

        if (titleEl) titleEl.textContent = t('modal.cust.titleEdit', { name: customer.name });
        if (idInput) idInput.value = customer.id || '';
        if (nameInput) nameInput.value = customer.name || '';
        if (codeInput) codeInput.value = customer.code || '';
        if (statusSelect) statusSelect.value = customer.status || 'active';
        if (colorInput) colorInput.value = customer.color || '#431A46';
        if (descInput) descInput.value = customer.description || '';
        if (saveBtn) saveBtn.textContent = t('modal.cust.saveEdit');

        if (projsSec && projsList) {
            const reg = await this._loadProjectRegistry();
            const projs = (reg.projects || []).filter(p => p.customer_id === customer.id);
            if (projs.length > 0) {
                projsSec.style.display = 'block';
                projsList.innerHTML = projs.map(p => `
                    <span class="table-proj-chip" style="cursor:default;" title="${this._escAttr(p.name)}">
                        <span style="display:inline-block; width:6px; height:6px; border-radius:50%; background:${this._escAttr(p.color || '#431A46')};"></span>
                        ${this._esc(p.name)} (${p.status === 'active' ? '🟢' : '⚪'})
                    </span>
                `).join('');
            } else {
                projsSec.style.display = 'none';
            }
        }

        modal.style.display = 'flex';
        setTimeout(() => nameInput?.focus(), 50);
    }

    _closeAddCustomerModal() {
        const modal = document.getElementById('modal-add-customer');
        if (modal) modal.style.display = 'none';
    }

    async _handleSaveCustomerFromModal() {
        const id = document.getElementById('input-modal-cust-id')?.value.trim() || '';
        const nameInput = document.getElementById('input-modal-cust-name');
        const codeInput = document.getElementById('input-modal-cust-code');
        const statusSelect = document.getElementById('select-modal-cust-status');
        const colorInput = document.getElementById('input-modal-cust-color');
        const descInput = document.getElementById('input-modal-cust-desc');
        const name = nameInput?.value.trim();
        if (!name) {
            this._showToast(t('modal.cust.nameRequired'), 'error');
            return;
        }
        const code = codeInput?.value.trim().toUpperCase() || '';
        const status = statusSelect?.value || 'active';
        const color = colorInput?.value || '#431A46';
        const description = descInput?.value.trim() || '';
        try {
            await invoke('save_customer', {
                customer: {
                    id,
                    name,
                    code,
                    description,
                    color,
                    status,
                    created_at: '',
                    updated_at: '',
                }
            });
            this._closeAddCustomerModal();
            this._showToast(id ? t('modal.cust.updated', { name }) : t('modal.cust.added', { name }), 'success');
            await this._loadProjectRegistry();
            this._renderSettingsCustomersTab();
            this._renderCustomerFilterBar();
            this._updateSidebarBadges();
            await this._showSessions();
        } catch (err) {
            this._showToast(t('modal.cust.saveFailed', { error: err }), 'error');
        }
    }

    async _openAddProjectModal() {
        const modal = document.getElementById('modal-add-project');
        if (!modal) return;
        const reg = await this._loadProjectRegistry();
        const customers = (reg.customers || []).filter(c => c.status === 'active');
        const custSelect = document.getElementById('select-modal-proj-customer');
        const idInput = document.getElementById('input-modal-proj-id');
        const nameInput = document.getElementById('input-modal-proj-name');
        const colorInput = document.getElementById('input-modal-proj-color');
        const descInput = document.getElementById('input-modal-proj-desc');
        const titleEl = document.getElementById('modal-proj-title');
        const saveBtn = document.getElementById('btn-save-add-project');

        if (titleEl) titleEl.textContent = t('modal.proj.titleAdd');
        if (saveBtn) saveBtn.textContent = t('modal.proj.saveAdd');
        if (idInput) idInput.value = '';

        const defaultScope = this._projScopeFilter === 'personal' ? 'personal' : 'work';
        const workRadio = document.querySelector('input[name="modal-proj-scope"][value="work"]');
        const personalRadio = document.querySelector('input[name="modal-proj-scope"][value="personal"]');
        const custWrap = document.getElementById('modal-proj-customer-wrap');

        if (defaultScope === 'personal') {
            if (personalRadio) personalRadio.checked = true;
            if (workRadio) workRadio.checked = false;
            if (custWrap) custWrap.style.display = 'none';
        } else {
            if (workRadio) workRadio.checked = true;
            if (personalRadio) personalRadio.checked = false;
            if (custWrap) custWrap.style.display = '';
        }
        document.querySelectorAll('#modal-proj-scope-group .scope-radio-btn').forEach(btn => {
            const rad = btn.querySelector('input[type="radio"]');
            btn.classList.toggle('active', rad && rad.checked);
        });

        if (custSelect) {
            let html = `<option value="">${this._esc(t('modal.proj.customerDefault'))}</option>`;
            for (const c of customers) {
                html += `<option value="${this._escAttr(c.id)}">🤝 ${this._esc(c.name)}</option>`;
            }
            custSelect.innerHTML = html;
            const activeFilter = this._projFilters?.customer_id;
            if (activeFilter) custSelect.value = activeFilter;
        }

        if (nameInput) nameInput.value = '';
        if (colorInput) colorInput.value = '#431A46';
        if (descInput) descInput.value = '';

        modal.style.display = 'flex';
        setTimeout(() => nameInput?.focus(), 50);
    }

    async _openEditProjectModal(project) {
        if (!project) return;
        const modal = document.getElementById('modal-add-project');
        if (!modal) return;
        const reg = await this._loadProjectRegistry();
        const customers = (reg.customers || []).filter(c => c.status === 'active' || c.id === project.customer_id);
        const custSelect = document.getElementById('select-modal-proj-customer');
        const idInput = document.getElementById('input-modal-proj-id');
        const nameInput = document.getElementById('input-modal-proj-name');
        const colorInput = document.getElementById('input-modal-proj-color');
        const descInput = document.getElementById('input-modal-proj-desc');
        const titleEl = document.getElementById('modal-proj-title');
        const saveBtn = document.getElementById('btn-save-add-project');

        if (titleEl) titleEl.textContent = t('modal.proj.titleEdit', { name: project.name });
        if (saveBtn) saveBtn.textContent = t('modal.proj.saveEdit');
        if (idInput) idInput.value = project.id || '';
        if (nameInput) nameInput.value = project.name || '';
        if (colorInput) colorInput.value = project.color || '#431A46';
        if (descInput) descInput.value = project.description || '';

        const pScope = project.scope || 'work';
        const workRadio = document.querySelector('input[name="modal-proj-scope"][value="work"]');
        const personalRadio = document.querySelector('input[name="modal-proj-scope"][value="personal"]');
        const custWrap = document.getElementById('modal-proj-customer-wrap');

        if (pScope === 'personal') {
            if (personalRadio) personalRadio.checked = true;
            if (workRadio) workRadio.checked = false;
            if (custWrap) custWrap.style.display = 'none';
        } else {
            if (workRadio) workRadio.checked = true;
            if (personalRadio) personalRadio.checked = false;
            if (custWrap) custWrap.style.display = '';
        }
        document.querySelectorAll('#modal-proj-scope-group .scope-radio-btn').forEach(btn => {
            const rad = btn.querySelector('input[type="radio"]');
            btn.classList.toggle('active', rad && rad.checked);
        });

        if (custSelect) {
            let html = `<option value="">${this._esc(t('modal.proj.customerDefault'))}</option>`;
            for (const c of customers) {
                const sel = project.customer_id === c.id ? 'selected' : '';
                html += `<option value="${this._escAttr(c.id)}" ${sel}>🤝 ${this._esc(c.name)}</option>`;
            }
            custSelect.innerHTML = html;
        }

        modal.style.display = 'flex';
        setTimeout(() => nameInput?.focus(), 50);
    }

    _closeAddProjectModal() {
        const modal = document.getElementById('modal-add-project');
        if (modal) modal.style.display = 'none';
    }

    async _handleSaveProjectFromModal() {
        const custSelect = document.getElementById('select-modal-proj-customer');
        const idInput = document.getElementById('input-modal-proj-id');
        const nameInput = document.getElementById('input-modal-proj-name');
        const colorInput = document.getElementById('input-modal-proj-color');
        const descInput = document.getElementById('input-modal-proj-desc');
        const name = nameInput?.value.trim();
        if (!name) {
            this._showToast(t('modal.proj.nameRequired'), 'error');
            return;
        }
        const id = idInput?.value.trim() || '';
        const scope = document.querySelector('input[name="modal-proj-scope"]:checked')?.value || 'work';
        const customer_id = scope === 'personal' ? null : (custSelect?.value || null);
        const color = colorInput?.value || '#431A46';
        const description = descInput?.value.trim() || '';
        try {
            await invoke('save_project', {
                project: {
                    id,
                    name,
                    customer_id,
                    description,
                    color,
                    status: 'active',
                    created_at: '',
                    updated_at: '',
                    scope,
                }
            });
            this._closeAddProjectModal();
            this._showToast(id ? t('modal.proj.updated', { name }) : t('modal.proj.added', { name }), 'success');
            await this._loadProjectRegistry();
            this._renderSettingsProjectsTab();
            this._renderProjectFilterBar();
            this._updateSidebarBadges();
            await this._showSessions();
        } catch (err) {
            this._showToast(t('modal.proj.saveFailed', { error: err }), 'error');
        }
    }

    // ─── Settings Data Management Tabs (Structured Data Tables) ───────────

    _getSortIcon(sortState, field) {
        if (!sortState || sortState.field !== field) {
            return '<span class="sort-icon">⇅</span>';
        }
        return sortState.dir === 'desc' ? '<span class="sort-icon">▼</span>' : '<span class="sort-icon">▲</span>';
    }

    _sortItems(items, sortState, getFieldVal) {
        if (!sortState || !sortState.field || sortState.field === 'index') {
            return sortState?.dir === 'desc' ? [...items].reverse() : [...items];
        }
        const field = sortState.field;
        const dir = sortState.dir === 'desc' ? -1 : 1;
        return [...items].sort((a, b) => {
            const valA = getFieldVal(a, field);
            const valB = getFieldVal(b, field);
            if (typeof valA === 'number' && typeof valB === 'number') {
                return (valA - valB) * dir;
            }
            return String(valA || '').localeCompare(String(valB || ''), undefined, { numeric: true, sensitivity: 'base' }) * dir;
        });
    }

    async _updateSidebarBadges() {
        try {
            const reg = await this._loadProjectRegistry();
            const customers = reg.customers || [];
            const projects = reg.projects || [];
            const categories = reg.categories || [];
            const sessionTags = (this._cachedSessions || []).flatMap(sess => sess.tags || []);
            const allTags = Array.from(new Set([...(reg.tags || []), ...sessionTags])).filter(Boolean);

            const badgeCust = document.getElementById('badge-nav-customers');
            if (badgeCust) badgeCust.textContent = String(customers.length);

            const badgeProj = document.getElementById('badge-nav-projects');
            if (badgeProj) badgeProj.textContent = String(projects.length);

            const badgeCat = document.getElementById('badge-nav-categories');
            if (badgeCat) badgeCat.textContent = String(categories.length);

            const badgeTags = document.getElementById('badge-nav-tags');
            if (badgeTags) badgeTags.textContent = String(allTags.length);
        } catch (err) {
            console.error('Failed to update sidebar badges:', err);
            for (const bid of ['badge-nav-customers', 'badge-nav-projects', 'badge-nav-categories', 'badge-nav-tags']) {
                const el = document.getElementById(bid);
                if (el && el.textContent === '0') el.textContent = '–';
            }
        }
    }

    _formatStorageBytes(bytes) {
        const value = Number(bytes || 0);
        if (!Number.isFinite(value) || value < 1024) return `${Math.max(0, Math.round(value))} bytes`;
        const units = ['KB', 'MB', 'GB', 'TB'];
        let size = value;
        let unit = -1;
        while (size >= 1024 && unit < units.length - 1) {
            size /= 1024;
            unit += 1;
        }
        return `${size.toFixed(size >= 10 ? 1 : 2)} ${units[unit]}`;
    }

    _setStorageMigrationStatus(message, isError = false) {
        const statusEl = document.getElementById('storage-migration-status');
        if (!statusEl) return;
        statusEl.style.display = message ? 'block' : 'none';
        statusEl.classList.toggle('is-error', isError);
        statusEl.textContent = message || '';
        if (!isError) statusEl.removeAttribute('aria-valuenow');
    }

    async _changeStorageDirectory(targetPath, { resetting = false } = {}) {
        if (this._storageMigrationBusy) return;
        if (this.isRunning || this.isPaused || this._hasUnsavedMeetingData) {
            this._showToast(t('settings.storage.runningWarning'), 'warning');
            return;
        }

        let preview;
        try {
            preview = await invoke('preview_storage_dir_change', { targetPath });
        } catch (err) {
            const error = localizeStorageMigrationError(err);
            this._setStorageMigrationStatus(t('settings.storage.checkTargetFailed', { error }), true);
            this._showToast(t('settings.storage.changeFailed', { error }), 'error');
            return;
        }

        if (preview.same_path) {
            this._showToast(t('settings.storage.sameDirWarning'), 'info');
            return;
        }

        const sourceCount = Number(preview.source_file_count || 0);
        const sourceSize = this._formatStorageBytes(preview.source_total_size_bytes);
        const targetCount = Number(preview.target_file_count || 0);
        const targetText = targetCount > 0
            ? t('settings.storage.targetHasFiles', { count: targetCount })
            : t('settings.storage.targetEmpty');
        let migrateData = true;
        if (resetting) {
            const message = sourceCount > 0
                ? t('settings.storage.migrateMessageWithFiles', { count: sourceCount, size: sourceSize, targetPath: preview.target_path, targetText })
                : t('settings.storage.migrateMessageNoFiles', { targetPath: preview.target_path, targetText });
            const agreed = await this._promptConfirmDelete({
                title: t('settings.storage.resetPromptTitle'),
                message,
                confirmText: t('settings.storage.resetBtn'),
                icon: '📦',
                variant: 'primary',
            });
            if (!agreed) return;
        } else {
            const choice = getStorageLocationChoice(preview, sourceSize);
            const selected = await this._promptConfirmDelete({
                title: choice.title,
                message: choice.message,
                confirmText: choice.moveLabel,
                cancelText: t('modal.cancel'),
                alternateText: choice.switchLabel,
                confirmDisabled: choice.moveDisabled,
                icon: '📦',
                variant: 'primary',
            });
            if (selected === false) return;
            migrateData = selected !== 'alternate';
        }

        this._storageMigrationBusy = true;
        this._setStorageMigrationStatus(
            migrateData && sourceCount > 0 ? t('settings.storage.preparingMigrate', { count: sourceCount }) : t('settings.storage.changingDir'),
        );
        for (const id of ['btn-change-storage-dir', 'btn-reset-storage-dir']) {
            const button = document.getElementById(id);
            if (button) button.disabled = true;
        }

        try {
            const result = await invoke('set_custom_transcripts_dir', { path: targetPath, migrateData });
            const copied = Number(result.files_copied || 0);
            const skipped = Number(result.files_skipped || 0);
            const retained = migrateData && result.source_retained ? t('settings.storage.sourceRetained') : '';
            const successMessage = getStorageLocationSuccess(migrateData);
            this._setStorageMigrationStatus(migrateData
                ? t('settings.storage.processedFiles', { count: result.total_files || 0 })
                : successMessage);
            this._showToast(`${successMessage}${retained}`, 'success');
            if (copied || skipped) {
                console.info(`[Storage] migrated: copied=${copied}, skipped=${skipped}`);
            }
            await this._renderSettingsStorageTab();
            await this._showSessions();
        } catch (err) {
            const error = localizeStorageMigrationError(err);
            this._setStorageMigrationStatus(t('settings.storage.migrateFailed', { error }), true);
            this._showToast(t('settings.storage.migrateFailed', { error }), 'error');
        } finally {
            this._storageMigrationBusy = false;
            for (const id of ['btn-change-storage-dir', 'btn-reset-storage-dir']) {
                const button = document.getElementById(id);
                if (button) button.disabled = false;
            }
        }
    }

    async _renderSettingsStorageTab() {
        const pathEl = document.getElementById('storage-dir-path-text');
        const badgeEl = document.getElementById('storage-type-badge');
        const statsEl = document.getElementById('storage-stats-info');
        if (!pathEl || !statsEl) return;

        try {
            const info = await invoke('get_storage_info');
            pathEl.textContent = info.current_path;
            if (badgeEl) {
                badgeEl.textContent = info.is_custom ? t('settings.storage.custom') : t('settings.storage.default');
                badgeEl.className = `status-pill ${info.is_custom ? 'archived' : 'active'}`;
            }

            const sizeMb = (info.total_size_bytes / (1024 * 1024)).toFixed(2);
            statsEl.innerHTML = `
                <div>• <b>${t('settings.storage.statsTotalMeetings')}</b> ${info.session_count} ${t('table.meetings')}</div>
                <div>• <b>${t('settings.storage.statsDiskSize')}</b> ${sizeMb} MB (${info.total_size_bytes.toLocaleString()} bytes)</div>
                <div>• <b>${t('settings.storage.statsFormats')}</b></div>
                <div>• <b>${t('settings.storage.statsDefaultPath')}</b> <span style="font-family:monospace; font-size:11px; opacity:0.8;">${this._esc(info.default_path)}</span></div>
            `;
        } catch (err) {
            console.error('Failed to get storage info:', err);
            statsEl.textContent = t('common.error', { error: err });
        }
        this._renderGitBackupSettingsUI();
        this._renderGitBackupStatus();
        this._renderObsidianSettingsUI();
    }

    _renderObsidianSettingsUI() {
        const settings = settingsManager.get();
        const exportContents = new Set(Array.isArray(settings.obsidian_export_contents)
            ? settings.obsidian_export_contents
            : ['source_minutes', 'target_minutes', 'manual_notes']);
        const toggle = document.getElementById('check-obsidian-export-enabled');
        const details = document.getElementById('obsidian-export-details');
        const pathEl = document.getElementById('obsidian-vault-path');
        const enabled = settings.obsidian_export_enabled === true && !!settings.obsidian_vault_path;
        if (toggle) {
            toggle.checked = enabled;
            toggle.setAttribute('aria-expanded', String(enabled));
        }
        if (details) details.style.display = 'block';
        if (pathEl) pathEl.textContent = settings.obsidian_vault_path || t('settings.storage.obsidianNoVault');
        const sourceCheckbox = document.getElementById('check-markdown-export-source');
        const targetCheckbox = document.getElementById('check-markdown-export-target');
        const manualCheckbox = document.getElementById('check-markdown-export-manual');
        const optionsGroup = document.querySelector('.markdown-export-content-options');
        if (optionsGroup) optionsGroup.setAttribute('aria-disabled', String(!enabled));
        [sourceCheckbox, targetCheckbox, manualCheckbox].forEach((checkbox) => {
            if (!checkbox) return;
            checkbox.disabled = !enabled;
        });
        if (sourceCheckbox) sourceCheckbox.checked = exportContents.has('source_minutes');
        if (targetCheckbox) targetCheckbox.checked = exportContents.has('target_minutes');
        if (manualCheckbox) manualCheckbox.checked = exportContents.has('manual_notes');
        this._renderCurrentMinutesSubtab();
        this._renderSessionObsidianButton();
    }

    async _saveMarkdownExportContents(changedCheckbox) {
        const settings = settingsManager.get();
        if (settings.obsidian_export_enabled !== true || !settings.obsidian_vault_path) {
            this._renderObsidianSettingsUI();
            return;
        }
        const options = [
            ['check-markdown-export-source', 'source_minutes'],
            ['check-markdown-export-target', 'target_minutes'],
            ['check-markdown-export-manual', 'manual_notes'],
        ];
        const selected = options
            .filter(([id]) => document.getElementById(id)?.checked)
            .map(([, value]) => value);
        if (!selected.length) {
            if (changedCheckbox) changedCheckbox.checked = true;
            this._showToast(t('settings.storage.obsidianContentRequired'), 'info');
            return;
        }
        const save = () => settingsManager.save({ obsidian_export_contents: selected });
        this._markdownExportSettingsSaveQueue = (this._markdownExportSettingsSaveQueue || Promise.resolve())
            .catch(() => {})
            .then(save);
        try {
            await this._markdownExportSettingsSaveQueue;
        } catch (err) {
            this._renderObsidianSettingsUI();
            this._showToast(t('settings.storage.obsidianFailed', { error: err }), 'error');
        }
    }

    _renderSessionObsidianButton() {
        const settings = settingsManager.get();
        const enabled = settings.obsidian_export_enabled === true && !!settings.obsidian_vault_path;
        const canSave = enabled && !!this._currentViewedSession && !this._currentViewedSession.isLegacy;
        const saveButton = document.getElementById('btn-session-obsidian-save');
        if (saveButton) saveButton.style.display = canSave ? '' : 'none';
    }

    async _chooseObsidianVault(enableAfterSelect = false) {
        try {
            const path = await invoke('select_obsidian_vault');
            if (!path) return;
            await settingsManager.save({
                obsidian_vault_path: path,
                ...(enableAfterSelect ? { obsidian_export_enabled: true } : {}),
            });
            this._renderObsidianSettingsUI();
        } catch (err) {
            this._renderObsidianSettingsUI();
            this._showToast(t('settings.storage.obsidianFailed', { error: err }), 'error');
        }
    }

    _isObsidianExportEnabledForSession(sessionId) {
        const settings = settingsManager.get();
        return settings.obsidian_export_enabled === true
            && !!settings.obsidian_vault_path
            && !(settings.obsidian_export_excluded_sessions || []).includes(sessionId);
    }

    _getObsidianPrimaryLang(sessionJson) {
        const supported = ['ja', 'vi', 'en'];
        const sourceLang = String(sessionJson?.source_lang || '').trim().toLowerCase();
        if (supported.includes(sourceLang)) return sourceLang;
        // With source language set to Auto, transcription stores its detected
        // language in source_lang. Older sessions may only have a Minutes lang.
        const detectedLang = String(sessionJson?.detected_language || '').trim().toLowerCase();
        if (supported.includes(detectedLang)) return detectedLang;
        const legacyLang = String(sessionJson?.meeting_minutes_lang || '').trim().toLowerCase();
        if (supported.includes(legacyLang)) return legacyLang;
        const configuredLang = String(settingsManager.get().meeting_minutes_lang || '').trim().toLowerCase();
        return supported.includes(configuredLang) ? configuredLang : 'en';
    }

    _getObsidianExportLanguages(sessionJson) {
        const sourceLang = this._getObsidianPrimaryLang(sessionJson);
        const targetLang = String(sessionJson?.target_lang || '').trim().toLowerCase();
        const supported = ['ja', 'vi', 'en'];
        return [
            { lang: sourceLang, role: 'source' },
            ...(supported.includes(targetLang)
                ? [{ lang: targetLang, role: 'target' }]
                : []),
        ];
    }

    _getObsidianMinutesForLanguage(sessionJson, lang) {
        const loadedMinutes = this._currentViewedSession?.id === sessionJson?.id ? this._loadedMinutes : null;
        return loadedMinutes?.[lang]
            || sessionJson?.[`meeting_minutes_${lang}`]
            || (sessionJson?.meeting_minutes_lang === lang ? sessionJson?.meeting_minutes : '')
            || '';
    }

    _buildObsidianMeetingSections(sessionJson, updatedMinutes = null) {
        const sections = [];
        const selectedContents = new Set(settingsManager.get().obsidian_export_contents
            || ['source_minutes', 'target_minutes', 'manual_notes']);
        for (const { lang, role } of this._getObsidianExportLanguages(sessionJson)) {
            const contentOption = role === 'source' ? 'source_minutes' : 'target_minutes';
            if (!selectedContents.has(contentOption)) continue;
            const minutes = updatedMinutes?.lang === lang
                ? updatedMinutes.content
                : this._getObsidianMinutesForLanguage(sessionJson, lang);
            if (!minutes?.trim()) continue;
            const headingKey = role === 'source'
                ? 'settings.storage.obsidianAiSourceHeading'
                : 'settings.storage.obsidianAiTargetHeading';
            const heading = t(headingKey, { lang: this._minutesLangName(lang) });
            sections.push(`## ${heading}\n\n${minutes.trim()}`);
        }
        const manualNotes = selectedContents.has('manual_notes') ? (sessionJson?.notes || '') : '';
        if (manualNotes.trim()) {
            sections.push(`## ${t('settings.storage.obsidianManualHeading')}\n\n${manualNotes.trim()}`);
        }
        return sections;
    }

    async _buildObsidianMetadata(sessionJson) {
        const registry = await this._loadProjectRegistry();
        const customer = (registry.customers || []).find(item => item.id === sessionJson.customer_id);
        const project = (registry.projects || []).find(item => item.id === sessionJson.project_id);
        const title = sessionJson.title || sessionJson.id;
        const values = [
            ['meeting_id', sessionJson.id],
            ['title', title],
            ['date', sessionJson.created_at?.slice(0, 10)],
            ['created_at', sessionJson.created_at],
            ['ended_at', sessionJson.ended_at],
            ['scope', sessionJson.scope],
            ['customer', customer?.name || sessionJson.customer_name],
            ['customer_id', sessionJson.customer_id],
            ['project', project?.name || sessionJson.project_name],
            ['project_id', sessionJson.project_id],
            ['category', sessionJson.category],
            ['source_language', sessionJson.source_lang],
            ['target_language', sessionJson.target_lang],
            ['minutes_language', this._getObsidianPrimaryLang(sessionJson)],
            ['duration_seconds', Number.isFinite(Number(sessionJson.duration_sec)) ? Number(sessionJson.duration_sec) : null],
        ];
        const properties = values
            .filter(([, value]) => value !== undefined && value !== null && String(value).trim() !== '')
            .map(([key, value]) => `${key}: ${typeof value === 'number' ? value : JSON.stringify(String(value))}`);
        const tags = Array.isArray(sessionJson.tags) ? sessionJson.tags.filter(tag => String(tag).trim()) : [];
        if (tags.length) properties.push(`tags:\n${tags.map(tag => `  - ${JSON.stringify(String(tag))}`).join('\n')}`);
        return `---\n${properties.join('\n')}\n---\n\n# ${title}\n\n`;
    }

    async _exportToObsidian(sessionId, title, lang, content, userConfirmed = false, contentType = 'minutes', silent = false) {
        const settings = settingsManager.get();
        if (!settings.obsidian_export_enabled || !settings.obsidian_vault_path
            || (contentType !== 'combined' && !content?.trim())) return null;
        if (userConfirmed && (settings.obsidian_export_excluded_sessions || []).includes(sessionId)) {
            await settingsManager.save({
                obsidian_export_excluded_sessions: settings.obsidian_export_excluded_sessions.filter(id => id !== sessionId),
            });
        } else if (!userConfirmed && (settings.obsidian_export_excluded_sessions || []).includes(sessionId)) {
            return null;
        }
        try {
            const sessionJson = this._currentSessionJson?.id === sessionId
                ? this._currentSessionJson
                : (await invoke('read_session', { id: sessionId }))?.json;
            const primaryLang = this._getObsidianPrimaryLang(sessionJson);
            const exportLanguages = this._getObsidianExportLanguages(sessionJson);
            if (contentType === 'minutes' && !exportLanguages.some(item => item.lang === lang)) return null;
            if (contentType === 'minutes') sessionJson[`meeting_minutes_${lang}`] = content;
            const exportLang = primaryLang;
            const sections = contentType === 'raw'
                ? []
                : this._buildObsidianMeetingSections(
                    sessionJson,
                    contentType === 'minutes' ? { lang, content } : null,
                );
            let combinedContent = contentType === 'raw' ? content : sections.join('\n\n---\n\n');
            if (!combinedContent) {
                this._showToast(t('settings.storage.obsidianNothingToSave'), 'info');
                return null;
            }
            if (contentType !== 'raw') {
                combinedContent = `${await this._buildObsidianMetadata(sessionJson)}${combinedContent}`;
            }
            const result = await invoke('save_note_to_obsidian', {
                sessionId,
                title: title || sessionId,
                noteType: 'minutes',
                lang: exportLang,
                content: combinedContent,
                userConfirmed,
            });
            if (result.status === 'saved') {
                if (!silent) this._showToast(t('settings.storage.obsidianSaved'), 'success');
            } else if (result.status === 'review_required') {
                this._showToast(tForLocale(lang || settings.app_language, 'settings.storage.obsidianReview'), 'warning');
            } else if (result.status === 'conflict') {
                this._showToast(tForLocale(lang || settings.app_language, 'settings.storage.obsidianConflict'), 'warning');
            }
            return result;
        } catch (err) {
            this._showToast(t('settings.storage.obsidianFailed', { error: err }), 'error');
            return null;
        }
    }

    async _exportCurrentMeetingToObsidian() {
        const current = this._currentViewedSession;
        if (!current || current.isLegacy) return;
        try {
            await this._flushNotesAutosave();
            await this._flushMinutesAutosave();
            const sessionJson = (await invoke('read_session', { id: current.id }))?.json;
            if (!sessionJson) throw new Error(`Could not load meeting ${current.id}`);
            if (this._currentViewedSession?.id === current.id) this._currentSessionJson = sessionJson;

            const lang = this._getObsidianPrimaryLang(sessionJson);
            const sections = this._buildObsidianMeetingSections(sessionJson);
            const content = sections.join('\n\n---\n\n');
            if (!content) {
                this._showToast(t('settings.storage.obsidianNothingToSave'), 'info');
                return;
            }

            const contentWithMetadata = `${await this._buildObsidianMetadata(sessionJson)}${content}`;
            const editedContent = await this._promptObsidianSavePreview(contentWithMetadata);
            if (editedContent === null) return;
            await this._exportToObsidian(current.id, sessionJson.title || current.id, lang, editedContent, true, 'raw');
        } catch (err) {
            this._showToast(t('settings.storage.obsidianFailed', { error: err }), 'error');
        }
    }

    _promptObsidianSavePreview(content) {
        const modal = document.getElementById('modal-obsidian-save-preview');
        const textarea = document.getElementById('obsidian-preview-content');
        const confirmButton = document.getElementById('btn-confirm-obsidian-preview');
        const cancelButton = document.getElementById('btn-cancel-obsidian-preview');
        const closeButton = document.getElementById('btn-close-obsidian-preview');
        if (!modal || !textarea || !confirmButton || !cancelButton || !closeButton) return Promise.resolve(null);

        const opener = document.activeElement;
        textarea.value = content;
        modal.style.display = 'flex';
        requestAnimationFrame(() => textarea.focus());

        return new Promise(resolve => {
            let settled = false;
            const finish = value => {
                if (settled) return;
                settled = true;
                modal.style.display = 'none';
                confirmButton.removeEventListener('click', onConfirm);
                cancelButton.removeEventListener('click', onCancel);
                closeButton.removeEventListener('click', onCancel);
                modal.removeEventListener('keydown', onKeydown);
                if (opener?.isConnected) opener.focus();
                resolve(value);
            };
            const onConfirm = () => finish(textarea.value);
            const onCancel = () => finish(null);
            const onKeydown = event => {
                if (event.key !== 'Tab') return;
                const focusable = [...modal.querySelectorAll('button:not([disabled]), textarea:not([disabled])')]
                    .filter(element => element.offsetParent !== null);
                if (!focusable.length) return;
                const first = focusable[0];
                const last = focusable[focusable.length - 1];
                if (event.shiftKey && document.activeElement === first) {
                    event.preventDefault();
                    last.focus();
                } else if (!event.shiftKey && document.activeElement === last) {
                    event.preventDefault();
                    first.focus();
                }
            };
            confirmButton.addEventListener('click', onConfirm);
            cancelButton.addEventListener('click', onCancel);
            closeButton.addEventListener('click', onCancel);
            modal.addEventListener('keydown', onKeydown);
        });
    }

    _renderGitBackupSettingsUI() {
        const s = settingsManager.get();
        const enabled = document.getElementById('check-git-backup-enabled');
        const details = document.getElementById('git-backup-details');
        const commit = document.getElementById('select-git-commit-interval');
        const push = document.getElementById('select-git-push-interval');
        const autoCommit = document.getElementById('check-git-auto-commit');
        const commitOnMeetingEnd = document.getElementById('check-git-commit-on-meeting-end');
        const autoPush = document.getElementById('check-git-auto-push');
        const pushOptions = document.getElementById('git-auto-push-options');
        const autoPushEnabled = s.git_backup_auto_push === true;
        if (!enabled) return;
        enabled.checked = s.git_backup_enabled === true;
        enabled.setAttribute('aria-expanded', String(enabled.checked));
        if (details) details.style.display = enabled.checked ? 'block' : 'none';
        if (commit) commit.value = String(s.git_backup_commit_interval_min || 30);
        if (push) push.value = String(s.git_backup_push_interval_min || 60);
        if (autoCommit) autoCommit.checked = s.git_backup_auto_commit !== false;
        if (commitOnMeetingEnd) commitOnMeetingEnd.checked = s.git_backup_commit_on_meeting_end !== false;
        if (commit) commit.disabled = s.git_backup_auto_commit === false;
        if (autoPush) {
            autoPush.checked = autoPushEnabled;
            autoPush.setAttribute('aria-expanded', String(autoPushEnabled));
        }
        if (pushOptions) {
            pushOptions.setAttribute('aria-disabled', String(!autoPushEnabled));
            pushOptions.classList.toggle('is-disabled', !autoPushEnabled);
        }
        if (commitOnMeetingEnd) commitOnMeetingEnd.disabled = !autoPushEnabled;
        if (push) push.disabled = !autoPushEnabled;
    }

    async _getCurrentStoragePath() {
        const info = await invoke('get_storage_info');
        const path = String(info.current_path || '').trim();
        if (!path) throw new Error(t('settings.storage.pathUnknown'));
        return path;
    }

    async _renderGitBackupStatus() {
        const statusEl = document.getElementById('git-backup-status');
        if (!statusEl) return;
        const repoPathEl = document.getElementById('git-backup-repo-path');
        const s = settingsManager.get();
        try {
            const storagePath = await this._getCurrentStoragePath();
            if (repoPathEl) repoPathEl.textContent = storagePath;
            this._renderGitPushHistory(storagePath);
        } catch (err) {
            if (repoPathEl) repoPathEl.textContent = t('settings.storage.pathUnknown');
            statusEl.classList.add('is-error');
            statusEl.textContent = t('settings.storage.readDirFailed', { error: err });
            return;
        }
        if (!s.git_backup_enabled) {
            statusEl.classList.remove('is-error');
            statusEl.textContent = t('settings.storage.gitBackupDisabled');
            return;
        }
        statusEl.textContent = t('settings.storage.gitChecking');
        try {
            const info = await invoke('git_backup_status');
            statusEl.classList.toggle('is-error', Boolean(info.error));
            if (info.error) {
                statusEl.textContent = info.error;
                return;
            }
            if (s.git_backup_auto_push === true && !info.remote) {
                statusEl.classList.add('is-error');
                statusEl.textContent = t('settings.storage.gitNoRemoteWarning');
                return;
            }
            const commit = String(info.last_commit || '').split('\0');
            const lastCommit = commit[0] ? formatDateTime(commit[0]) : t('settings.storage.gitNoCommit');
            const remote = info.remote ? ` · Remote: ${this._esc(info.remote)}` : t('settings.storage.gitNoRemote');
            statusEl.innerHTML = `${t('settings.storage.gitRepoValid', { branch: this._esc(info.branch || 'detached'), remote })}<br>`
                + t('settings.storage.gitPendingChanges', { count: Number(info.dirty_files || 0), lastCommit: this._esc(lastCommit) });
        } catch (err) {
            statusEl.classList.add('is-error');
            statusEl.textContent = t('settings.storage.gitCheckFailed', { error: err });
        }
    }

    async _saveGitBackupSettings(changes) {
        try {
            await settingsManager.save(changes);
            this._renderGitBackupSettingsUI();
            this._configureGitBackupScheduler(settingsManager.get());
            await this._renderGitBackupStatus();
        } catch (err) {
            this._showToast(t('settings.gitSaveFailed', { error: err }), 'error');
        }
    }

    _gitBackupStorageKey(repoPath, suffix) {
        return `git-backup:${repoPath}:${suffix}`;
    }

    _readGitPushHistory(storagePath) {
        try {
            const raw = localStorage.getItem(this._gitBackupStorageKey(storagePath, 'push-history'));
            const history = raw ? JSON.parse(raw) : [];
            return Array.isArray(history) ? history.slice(0, 5) : [];
        } catch (err) {
            console.warn('[Git backup] Could not read push history:', err);
            return [];
        }
    }

    _localizeGitPushError(error) {
        const raw = String(error ?? '').trim();
        const message = raw.replace(/^(?:Git\s+)?push\s+(?:thất bại|failed):\s*/i, '').trim();
        const ssh = message.match(/ssh:\s*connect to host\s+(\S+)\s+port\s+(\d+):\s*([\s\S]*)/i);
        if (ssh) {
            const host = ssh[1];
            const port = ssh[2];
            const reasonText = ssh[3].replace(/\s*fatal:\s*Could not read from remote repository[\s\S]*$/i, '').trim();
            const normalizedReason = reasonText.toLowerCase();
            let reasonKey = 'settings.storage.gitPushSystemError';
            if (/timed out|timeout/.test(normalizedReason)) reasonKey = 'settings.storage.gitPushTimeout';
            else if (/connection refused/.test(normalizedReason)) reasonKey = 'settings.storage.gitPushConnectionRefused';
            else if (/could not resolve|name or service not known|nodename nor servname|temporary failure in name resolution/.test(normalizedReason)) {
                reasonKey = 'settings.storage.gitPushHostNotFound';
            }
            return t('settings.storage.gitPushSshConnectionFailed', {
                host,
                port,
                reason: t(reasonKey),
            });
        }
        if (/could not read from remote repository|permission denied|publickey|repository .*not found|authentication failed|access denied/i.test(message)) {
            return t('settings.storage.gitPushRemoteAccessFailed');
        }
        return t('settings.storage.gitPushErrorGeneric');
    }

    _renderGitPushHistory(storagePath) {
        const emptyEl = document.getElementById('git-backup-history-empty');
        const wrapEl = document.querySelector('.git-backup-history-table-wrap');
        const bodyEl = document.getElementById('git-backup-history-body');
        if (!emptyEl || !wrapEl || !bodyEl || !storagePath) return;
        const history = this._readGitPushHistory(storagePath);
        if (!history.length) {
            emptyEl.style.display = '';
            wrapEl.style.display = 'none';
            bodyEl.replaceChildren();
            return;
        }
        emptyEl.style.display = 'none';
        wrapEl.style.display = '';
        bodyEl.innerHTML = history.map((item) => {
            const paths = Array.isArray(item.changed_paths) ? item.changed_paths : [];
            const date = item.at ? formatDateTime(item.at) : '—';
            const success = item.success === true;
            const noChange = success && paths.length === 0;
            const resultLabel = success ? (noChange ? t('settings.storage.pushNoChange') : t('settings.storage.pushSuccess')) : t('settings.storage.pushFailed');
            const resultClass = success ? (noChange ? 'push-no-change' : 'push-success') : 'push-failed';
            const pathSummary = paths.length
                ? paths.slice(0, 5).join(', ') + (paths.length > 5 ? ` (+${paths.length - 5})` : '')
                : t('settings.storage.pushNoNewCommit');
            const dataLabel = success ? pathSummary : (paths.length ? t('settings.storage.pushPending', { summary: pathSummary }) : t('settings.storage.pushUnknown'));
            const error = item.error ? this._esc(this._localizeGitPushError(item.error)) : '—';
            const sourceLabel = item.source === 'Manual' || item.source === 'Backup ngay'
                ? t('settings.storage.sourceManual')
                : (item.source === 'Meeting End' || item.source === 'Sau meeting' ? t('settings.storage.sourceMeetingEnd') : t('settings.storage.sourceSchedule'));
            return `<tr>
                <td>${this._esc(date)}<br><span class="hint">${this._esc(sourceLabel)}</span></td>
                <td class="${resultClass}">${resultLabel}</td>
                <td title="${this._escAttr(paths.join('\n'))}">${this._esc(dataLabel)}</td>
                <td class="push-error">${error}</td>
            </tr>`;
        }).join('');
    }

    _recordGitPushHistory(storagePath, { result = null, source = 'Schedule', error = null } = {}) {
        if (!storagePath) return;
        const changedPaths = Array.isArray(result?.changed_paths) ? result.changed_paths : [];
        const entry = {
            at: new Date().toISOString(),
            source,
            success: Boolean(result?.pushed),
            changed_paths: changedPaths,
            error: error || result?.warning || null,
        };
        const history = [entry, ...this._readGitPushHistory(storagePath)].slice(0, 5);
        try {
            localStorage.setItem(this._gitBackupStorageKey(storagePath, 'push-history'), JSON.stringify(history));
        } catch (err) {
            console.warn('[Git backup] Could not save push history:', err);
        }
        this._renderGitPushHistory(storagePath);
    }

    _configureGitBackupScheduler(settings) {
        if (this._gitBackupTimer) {
            clearInterval(this._gitBackupTimer);
            this._gitBackupTimer = null;
        }
        if (!settings?.git_backup_enabled) return;
        this._gitBackupTimer = setInterval(() => this._runGitBackupScheduled(), 60 * 1000);
    }

    async _runGitBackupScheduled() {
        const s = settingsManager.get();
        if (!s.git_backup_enabled || this._gitBackupBusy) return;
        let repo;
        try {
            repo = await this._getCurrentStoragePath();
        } catch (err) {
            console.warn('[Git backup] Could not resolve current storage path:', err);
            return;
        }
        const now = Date.now();
        const lastCommit = Number(localStorage.getItem(this._gitBackupStorageKey(repo, 'commit')) || 0);
        const lastPush = Number(localStorage.getItem(this._gitBackupStorageKey(repo, 'push')) || 0);
        const commitDue = s.git_backup_auto_commit && now - lastCommit >= (Number(s.git_backup_commit_interval_min) || 30) * 60 * 1000;
        const pushDue = s.git_backup_auto_push && now - lastPush >= (Number(s.git_backup_push_interval_min) || 60) * 60 * 1000;
        if (commitDue) await this._runGitBackup({ push: false });
        if (pushDue && !this._gitBackupBusy) await this._runGitPush();
    }

    async _runGitBackup({ manual = false, push = false, reason = 'schedule' } = {}) {
        const s = settingsManager.get();
        if (!s.git_backup_enabled) {
            if (manual) this._showToast(t('settings.gitEnableFirst'), 'warning');
            return;
        }
        if (!manual && reason === 'schedule' && !s.git_backup_auto_commit) return;
        if (!manual && reason === 'meeting-end'
            && (s.git_backup_auto_push !== true || s.git_backup_commit_on_meeting_end === false)) return;
        if (this._gitBackupBusy) return;
        let repo;
        try {
            repo = await this._getCurrentStoragePath();
        } catch (err) {
            if (manual) this._showToast(t('settings.gitDirReadError', { error: err }), 'error');
            return;
        }
        this._gitBackupBusy = true;
        const btn = document.getElementById('btn-git-backup-now');
        if (btn) btn.disabled = true;
        try {
            const result = await invoke('git_backup_now', { push: Boolean(push) });
            const now = Date.now();
            if (reason === 'schedule') localStorage.setItem(this._gitBackupStorageKey(repo, 'commit'), String(now));
            if (result.committed) localStorage.setItem(this._gitBackupStorageKey(repo, 'commit'), String(now));
            if (result.pushed) localStorage.setItem(this._gitBackupStorageKey(repo, 'push'), String(now));
            if (push) {
                this._recordGitPushHistory(repo, {
                    result,
                    source: manual ? 'Manual' : 'Schedule',
                });
            }
            if (result.warning) {
                const warnMsg = result.committed
                    ? t('settings.gitCommitPushFailed', { error: this._localizeGitPushError(result.warning) })
                    : this._localizeGitPushError(result.warning);
                this.notificationCenter?.upsert('git:backup', {
                    kind: 'git',
                    status: 'error',
                    title: t('notif.git.failedTitle'),
                    detail: warnMsg,
                    actionLabel: t('session.backgroundSave.retry'),
                    actionPayload: { type: 'retry_git' },
                });
            } else if (result.committed || result.pushed) {
                this.notificationCenter?.upsert('git:backup', {
                    kind: 'git',
                    status: 'done',
                    title: t('notif.git.doneTitle'),
                    detail: result.message || '',
                });
            }
            if (manual) {
                const message = result.warning
                    ? (result.committed
                        ? t('settings.gitCommitPushFailed', { error: this._localizeGitPushError(result.warning) })
                        : this._localizeGitPushError(result.warning))
                    : result.message;
                this._showToast(message, result.warning ? 'warning' : 'success');
            }
            await this._renderGitBackupStatus();
        } catch (err) {
            if (reason === 'schedule') localStorage.setItem(this._gitBackupStorageKey(repo, 'commit'), String(Date.now()));
            if (push) {
                this._recordGitPushHistory(repo, {
                    source: manual ? 'Manual' : 'Schedule',
                    error: String(err),
                });
            }
            if (manual) this._showToast(t('settings.gitBackupFailed', { error: err }), 'error');
            this.notificationCenter?.upsert('git:backup', {
                kind: 'git',
                status: 'error',
                title: t('notif.git.failedTitle'),
                detail: this._redactSensitiveError(String(err)),
                actionLabel: t('session.backgroundSave.retry'),
                actionPayload: { type: 'retry_git' },
            });
            const statusEl = document.getElementById('git-backup-status');
            if (statusEl) {
                statusEl.classList.add('is-error');
                statusEl.textContent = t('settings.gitBackupFailed', { error: err });
            }
        } finally {
            this._gitBackupBusy = false;
            if (btn) btn.disabled = false;
        }
    }

    async _runGitPush() {
        const s = settingsManager.get();
        if (!s.git_backup_enabled || this._gitBackupBusy) return;
        let repo;
        try {
            repo = await this._getCurrentStoragePath();
        } catch (err) {
            console.warn('[Git backup] Could not resolve current storage path:', err);
            return;
        }
        this._gitBackupBusy = true;
        try {
            const result = await invoke('git_backup_push');
            this._recordGitPushHistory(repo, { result, source: 'Schedule' });
            localStorage.setItem(this._gitBackupStorageKey(repo, 'push'), String(Date.now()));
            if (result.warning) {
                this.notificationCenter?.upsert('git:backup', {
                    kind: 'git',
                    status: 'error',
                    title: t('notif.git.failedTitle'),
                    detail: this._localizeGitPushError(result.warning),
                    actionLabel: t('session.backgroundSave.retry'),
                    actionPayload: { type: 'retry_git' },
                });
                const statusEl = document.getElementById('git-backup-status');
                if (statusEl) {
                    statusEl.classList.add('is-error');
                    statusEl.textContent = this._localizeGitPushError(result.warning);
                }
                return;
            }
            await this._renderGitBackupStatus();
        } catch (err) {
            localStorage.setItem(this._gitBackupStorageKey(repo, 'push'), String(Date.now()));
            this._recordGitPushHistory(repo, { source: 'Schedule', error: String(err) });
            this.notificationCenter?.upsert('git:backup', {
                kind: 'git',
                status: 'error',
                title: t('notif.git.failedTitle'),
                detail: this._localizeGitPushError(err),
                actionLabel: t('session.backgroundSave.retry'),
                actionPayload: { type: 'retry_git' },
            });
            const statusEl = document.getElementById('git-backup-status');
            if (statusEl) {
                statusEl.classList.add('is-error');
                statusEl.textContent = this._localizeGitPushError(err);
            }
        } finally {
            this._gitBackupBusy = false;
        }
    }

    async _renderSettingsCustomersTab() {
        const listEl = document.getElementById('settings-customers-list');
        if (!listEl) return;
        const reg = await this._loadProjectRegistry();
        const allCustomers = reg.customers || [];
        const projects = reg.projects || [];
        const sessions = this._cachedSessions || [];

        // Apply per-column filters
        let filtered = allCustomers;
        const nameQ = (this._custFilters.name || '').trim().toLowerCase();
        if (nameQ) {
            filtered = filtered.filter(c => (c.name || '').toLowerCase().includes(nameQ) || (c.code || '').toLowerCase().includes(nameQ));
        }
        const descQ = (this._custFilters.description || '').trim().toLowerCase();
        if (descQ) {
            filtered = filtered.filter(c => (c.description || '').toLowerCase().includes(descQ));
        }
        if (this._custFilters.status) {
            filtered = filtered.filter(c => (c.status || 'active') === this._custFilters.status);
        }

        // Sort items
        const sortedCustomers = this._sortItems(filtered, this._custSort, (c, field) => {
            if (field === 'name') return c.name || '';
            if (field === 'description') return c.description || '';
            if (field === 'status') return c.status || 'active';
            if (field === 'projects') return projects.filter(p => p.customer_id === c.id).length;
            if (field === 'sessions') return sessions.filter(s => s.customer_id === c.id).length;
            return 0;
        });

        const sort = this._custSort;
        let rowsHtml = '';
        if (sortedCustomers.length === 0) {
            rowsHtml = `<tr><td colspan="7" style="text-align:center; padding: 24px; color: var(--md-sys-color-on-surface-variant); font-size:12px;">${t('settings.custTable.empty')}</td></tr>`;
        } else {
            sortedCustomers.forEach((c, idx) => {
                const isActive = c.status === 'active';
                const projCount = projects.filter(p => p.customer_id === c.id).length;
                const sessCount = sessions.filter(s => s.customer_id === c.id).length;
                rowsHtml += `
                  <tr>
                    <td style="text-align: center; color: var(--md-sys-color-on-surface-variant); font-size: 11px;">${idx + 1}</td>
                    <td>
                      <div style="display:flex; align-items:center; gap:8px; font-weight:600;">
                        <span style="display:inline-block; width:8px; height:8px; border-radius:50%; background:${this._escAttr(c.color || '#431A46')}; flex-shrink:0;"></span>
                        <button type="button" class="settings-metadata-link btn-jump-to-cust-logs" data-id="${this._escAttr(c.id)}" title="${t('settings.custTable.jumpLogs', { name: c.name })}">${this._esc(c.name)}</button>
                      </div>
                    </td>
                    <td style="color: var(--md-sys-color-on-surface-variant); font-size:11px; max-width: 220px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="${this._escAttr(c.description || '')}">
                      ${c.description ? this._esc(c.description) : '<span style="opacity:0.3;">—</span>'}
                    </td>
                    <td>
                      <span class="status-pill ${isActive ? 'active' : 'archived'}">${isActive ? t('table.statusActive') : t('table.statusArchived')}</span>
                    </td>
                    <td style="text-align: center; font-weight:600;">
                      ${projCount > 0 ? `<button type="button" class="btn-jump-to-cust-projects" data-id="${this._escAttr(c.id)}" style="background:none; border:none; cursor:pointer; color:inherit; text-decoration:underline; font-weight:600;">${projCount} ${t('table.projects')}</button>` : '<span style="opacity:0.4; font-weight:normal;">0</span>'}
                    </td>
                    <td style="text-align: center; font-weight:600; color: var(--md-sys-color-primary);">
                      ${sessCount > 0 ? `<button type="button" class="btn-jump-to-cust-logs" data-id="${this._escAttr(c.id)}" style="background:none; border:none; cursor:pointer; color:inherit; text-decoration:underline; font-weight:600;" title="${t('settings.custTable.jumpLogs', { name: c.name })}">${sessCount} ${t('table.meetings')}</button>` : '<span style="opacity:0.4; font-weight:normal;">0</span>'}
                    </td>
                    <td style="text-align: center;">
                      <div class="mgr-item-actions" style="justify-content: center; gap: 4px;">
                        <button type="button" class="btn-secondary-small btn-edit-cust" data-id="${this._escAttr(c.id)}" title="${t('settings.custTable.edit')}" style="padding: 4px 8px; font-size: 12px; line-height: 1;">
                          ✏️
                        </button>
                        <button type="button" class="btn-secondary-small btn-toggle-cust" data-id="${this._escAttr(c.id)}" title="${isActive ? t('settings.custTable.pause') : t('settings.custTable.activate')}" style="padding: 4px 8px; font-size: 12px; line-height: 1;">
                          ${isActive ? '⏸' : '▶'}
                        </button>
                        <button type="button" class="btn-danger-small btn-del-cust" data-id="${this._escAttr(c.id)}" data-name="${this._escAttr(c.name)}" title="${t('settings.custTable.delete')}" style="padding: 4px 8px; font-size: 12px; line-height: 1;">
                          🗑
                        </button>
                      </div>
                    </td>
                  </tr>
                `;
            });
        }

        const html = `
        <div class="mgr-table-container">
          <table class="mgr-table">
            <thead>
              <tr>
                <th class="sortable ${sort.field === 'index' ? 'active-sort' : ''}" data-sort="index" style="width: 45px; text-align: center;"># ${this._getSortIcon(sort, 'index')}</th>
                <th class="sortable ${sort.field === 'name' ? 'active-sort' : ''}" data-sort="name">${t('settings.custTable.name')} ${this._getSortIcon(sort, 'name')}</th>
                <th class="sortable ${sort.field === 'description' ? 'active-sort' : ''}" data-sort="description">${t('settings.custTable.desc')} ${this._getSortIcon(sort, 'description')}</th>
                <th class="sortable ${sort.field === 'status' ? 'active-sort' : ''}" data-sort="status" style="width: 120px;">${t('settings.custTable.status')} ${this._getSortIcon(sort, 'status')}</th>
                <th class="sortable ${sort.field === 'projects' ? 'active-sort' : ''}" data-sort="projects" style="width: 100px; text-align: center;">${t('settings.custTable.projects')} ${this._getSortIcon(sort, 'projects')}</th>
                <th class="sortable ${sort.field === 'sessions' ? 'active-sort' : ''}" data-sort="sessions" style="width: 100px; text-align: center;">${t('settings.custTable.sessions')} ${this._getSortIcon(sort, 'sessions')}</th>
                <th style="width: 100px; text-align: center;">${t('table.actions')}</th>
              </tr>
              <tr class="mgr-filter-row">
                <td></td>
                <td><input type="search" class="mgr-filter-input" data-filter="name" value="${this._escAttr(this._custFilters.name)}" placeholder="${t('settings.custTable.filterName')}"></td>
                <td><input type="search" class="mgr-filter-input" data-filter="description" value="${this._escAttr(this._custFilters.description)}" placeholder="${t('settings.custTable.filterDesc')}"></td>
                <td>
                  <select class="mgr-filter-select" data-filter="status">
                    <option value="">${t('table.all')}</option>
                    <option value="active" ${this._custFilters.status === 'active' ? 'selected' : ''}>${t('table.statusActive')}</option>
                    <option value="archived" ${this._custFilters.status === 'archived' ? 'selected' : ''}>${t('table.statusArchived')}</option>
                  </select>
                </td>
                <td></td>
                <td></td>
                <td><button type="button" class="mgr-reset-filters" data-clear-filters title="${t('table.clearTitle')}">↺ ${t('table.clear')}</button></td>
              </tr>
            </thead>
            <tbody>
              ${rowsHtml}
            </tbody>
          </table>
        </div>
        `;

        // Preserve active filter focus
        const focusedEl = listEl.querySelector('.mgr-filter-row :focus');
        const activeFilterKey = focusedEl?.dataset?.filter;
        const selStart = focusedEl?.selectionStart;
        const selEnd = focusedEl?.selectionEnd;

        listEl.innerHTML = html;

        // Restore focus
        if (activeFilterKey) {
            const restoredEl = listEl.querySelector(`.mgr-filter-row [data-filter="${activeFilterKey}"]`);
            if (restoredEl) {
                restoredEl.focus();
                if (typeof selStart === 'number' && typeof selEnd === 'number') {
                    try { restoredEl.setSelectionRange(selStart, selEnd); } catch (_) {}
                }
            }
        }

        // Sort header listeners
        listEl.querySelectorAll('th.sortable').forEach(th => {
            th.addEventListener('click', () => {
                const field = th.dataset.sort;
                if (this._custSort.field === field) {
                    this._custSort.dir = this._custSort.dir === 'asc' ? 'desc' : 'asc';
                } else {
                    this._custSort.field = field;
                    this._custSort.dir = 'asc';
                }
                this._renderSettingsCustomersTab();
            });
        });

        // Filter inputs & selects
        let inputTimer;
        listEl.querySelectorAll('.mgr-filter-row .mgr-filter-input').forEach(input => {
            input.addEventListener('input', () => {
                clearTimeout(inputTimer);
                inputTimer = setTimeout(() => {
                    this._custFilters[input.dataset.filter] = input.value;
                    this._renderSettingsCustomersTab();
                }, 150);
            });
            input.addEventListener('search', () => {
                clearTimeout(inputTimer);
                this._custFilters[input.dataset.filter] = input.value;
                this._renderSettingsCustomersTab();
            });
            input.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    clearTimeout(inputTimer);
                    this._custFilters[input.dataset.filter] = input.value;
                    this._renderSettingsCustomersTab();
                }
            });
        });

        listEl.querySelectorAll('.mgr-filter-row .mgr-filter-select').forEach(sel => {
            sel.addEventListener('change', () => {
                this._custFilters[sel.dataset.filter] = sel.value;
                this._renderSettingsCustomersTab();
            });
        });

        listEl.querySelector('.mgr-filter-row [data-clear-filters]')?.addEventListener('click', () => {
            this._custFilters = { name: '', description: '', status: '' };
            this._renderSettingsCustomersTab();
        });

        // Edit customer button
        listEl.querySelectorAll('.btn-edit-cust').forEach(btn => {
            btn.addEventListener('click', () => {
                const id = btn.dataset.id;
                const cust = allCustomers.find(c => c.id === id);
                if (cust) this._openEditCustomerModal(cust);
            });
        });

        // Jump to customer's projects in Tab Projects
        listEl.querySelectorAll('.btn-jump-to-cust-projects').forEach(el => {
            el.addEventListener('click', () => {
                const cid = el.dataset.id;
                this._projFilters.customer_id = cid;
                this._projScopeFilter = 'work';
                this._showSettingsScreen('tab-projects');
            });
        });

        // Jump to Logs filtered by this customer
        listEl.querySelectorAll('.btn-jump-to-cust-logs').forEach(el => {
            el.addEventListener('click', () => {
                this._jumpToLogsWithFilter('customer', el.dataset.id);
            });
        });

        // Toggle customer status
        listEl.querySelectorAll('.btn-toggle-cust').forEach(btn => {
            btn.addEventListener('click', async () => {
                const id = btn.dataset.id;
                try {
                    const newStatus = await invoke('toggle_customer_status', { id });
                    this._showToast(t('settings.customerStatusChanged', { status: newStatus === 'active' ? t('common.active') : t('common.stopped') }), 'success');
                    await this._loadProjectRegistry();
                    this._renderSettingsCustomersTab();
                    this._renderCustomerFilterBar();
                    this._updateSidebarBadges();
                    await this._showSessions();
                } catch (err) {
                    this._showToast(t('common.error', { error: err }), 'error');
                }
            });
        });

        // Delete customer
        listEl.querySelectorAll('.btn-del-cust').forEach(btn => {
            btn.addEventListener('click', async () => {
                const id = btn.dataset.id;
                const name = btn.dataset.name || t('modal.cust.defaultName');
                const agreed = await this._promptConfirmDelete({
                    title: t('settings.customerDeleteTitle'),
                    message: t('settings.customerDeleteMessage', { name }),
                    confirmText: t('settings.customerDeleteTitle')
                });
                if (!agreed) return;
                try {
                    await invoke('delete_customer', { id });
                    this._showToast(t('settings.customerDeleted'), 'success');
                    await this._loadProjectRegistry();
                    this._renderSettingsCustomersTab();
                    this._renderCustomerFilterBar();
                    this._updateSidebarBadges();
                    await this._showSessions();
                } catch (err) {
                    this._showToast(t('common.error', { error: err }), 'error');
                }
            });
        });
    }

    async _renderSettingsProjectsTab() {
        const listEl = document.getElementById('settings-projects-list');
        if (!listEl) return;

        const reg = await this._loadProjectRegistry();
        const customers = reg.customers || [];
        const allProjects = reg.projects || [];
        const sessions = this._cachedSessions || [];

        // Update scope counts
        const workCount = allProjects.filter(p => (p.scope || 'work') === 'work').length;
        const personalCount = allProjects.filter(p => p.scope === 'personal').length;
        const allCount = allProjects.length;

        const countWorkEl = document.getElementById('proj-scope-count-work');
        if (countWorkEl) countWorkEl.textContent = workCount;
        const countPersonalEl = document.getElementById('proj-scope-count-personal');
        if (countPersonalEl) countPersonalEl.textContent = personalCount;
        const countAllEl = document.getElementById('proj-scope-count-all');
        if (countAllEl) countAllEl.textContent = allCount;

        // Update active tab state
        document.querySelectorAll('#projects-scope-tabs .folder-tab-btn').forEach(btn => {
            btn.classList.toggle('active', (btn.dataset.scope || '') === (this._projScopeFilter || ''));
        });

        const isAllScopeTab = !this._projScopeFilter;
        const isPersonalScopeTab = this._projScopeFilter === 'personal';

        // Filter projects by active scope tab
        let projects = allProjects;
        if (this._projScopeFilter === 'work') {
            projects = projects.filter(p => (p.scope || 'work') === 'work');
        } else if (this._projScopeFilter === 'personal') {
            projects = projects.filter(p => p.scope === 'personal');
        }

        // Apply per-column filters
        const nameQ = (this._projFilters.name || '').trim().toLowerCase();
        if (nameQ) {
            projects = projects.filter(p => (p.name || '').toLowerCase().includes(nameQ));
        }
        if (isAllScopeTab && this._projFilters.scope) {
            projects = projects.filter(p => (p.scope || 'work') === this._projFilters.scope);
        }
        if (!isPersonalScopeTab && this._projFilters.customer_id) {
            projects = projects.filter(p => p.customer_id === this._projFilters.customer_id);
        }
        const descQ = (this._projFilters.description || '').trim().toLowerCase();
        if (descQ) {
            projects = projects.filter(p => (p.description || '').toLowerCase().includes(descQ));
        }
        if (this._projFilters.status) {
            projects = projects.filter(p => (p.status || 'active') === this._projFilters.status);
        }

        // Sort items
        const sortedProjects = this._sortItems(projects, this._projSort, (p, field) => {
            if (field === 'name') return p.name || '';
            if (field === 'scope') return p.scope || 'work';
            if (field === 'customer') {
                const cust = customers.find(c => c.id === p.customer_id);
                return cust ? cust.name : '';
            }
            if (field === 'description') return p.description || '';
            if (field === 'status') return p.status || 'active';
            if (field === 'sessions') return sessions.filter(s => s.project_id === p.id).length;
            return 0;
        });

        const sort = this._projSort;
        const colCount = 4 + (isAllScopeTab ? 1 : 0) + (!isPersonalScopeTab ? 1 : 0) + 2;

        let rowsHtml = '';
        if (sortedProjects.length === 0) {
            rowsHtml = `<tr><td colspan="${colCount}" style="text-align:center; padding: 24px; color: var(--md-sys-color-on-surface-variant); font-size:12px;">${t('settings.projTable.empty')}</td></tr>`;
        } else {
            sortedProjects.forEach((p, idx) => {
                const isActive = p.status === 'active';
                const pScope = p.scope || 'work';
                const cust = customers.find(c => c.id === p.customer_id);
                const sessCount = sessions.filter(s => s.project_id === p.id).length;

                const scopeBadge = pScope === 'personal'
                    ? `<span class="scope-badge-personal" style="font-size:10px;">${t('scope.personal')}</span>`
                    : `<span class="scope-badge-work" style="font-size:10px;">${t('scope.work')}</span>`;

                const custBadge = pScope === 'personal'
                    ? '<span style="font-size:11px; opacity:0.3;">—</span>'
                    : (cust
                        ? `<button type="button" class="session-customer-badge btn-jump-to-customer" data-cust-id="${this._escAttr(cust.id)}" style="border-color:${this._escAttr(cust.color || '#431A46')}44; color:${this._escAttr(cust.color || '#D9B0DE')}; background:${this._escAttr(cust.color || '#431A46')}1a; cursor:pointer;" title="${t('settings.custTable.jumpLogs', { name: cust.name })}">🤝 ${this._esc(cust.name)} ↗</button>`
                        : `<span style="font-size:11px; opacity:0.4;">${t('settings.projTable.unassignedCustomer')}</span>`);

                rowsHtml += `
                  <tr>
                    <td style="text-align: center; color: var(--md-sys-color-on-surface-variant); font-size: 11px;">${idx + 1}</td>
                    <td>
                      <div style="display:flex; align-items:center; gap:8px; font-weight:600;">
                        <span style="display:inline-block; width:8px; height:8px; border-radius:50%; background:${this._escAttr(p.color || '#431A46')}; flex-shrink:0;"></span>
                        <button type="button" class="settings-metadata-link btn-jump-to-proj-logs" data-id="${this._escAttr(p.id)}" data-scope="${this._escAttr(pScope)}" title="${t('settings.projTable.jumpLogs', { name: p.name })}">${this._esc(p.name)}</button>
                      </div>
                    </td>
                    ${isAllScopeTab ? `<td style="text-align: center;">${scopeBadge}</td>` : ''}
                    ${!isPersonalScopeTab ? `<td>${custBadge}</td>` : ''}
                    <td style="color: var(--md-sys-color-on-surface-variant); font-size:11px; max-width: 220px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="${this._escAttr(p.description || '')}">
                      ${p.description ? this._esc(p.description) : '<span style="opacity:0.3;">-</span>'}
                    </td>
                    <td>
                      <span class="status-pill ${isActive ? 'active' : 'archived'}">${isActive ? t('table.statusActive') : t('table.statusArchived')}</span>
                    </td>
                    <td style="text-align: center; font-weight:600; color: var(--md-sys-color-primary);">
                      ${sessCount > 0 ? `<button type="button" class="btn-jump-to-proj-logs" data-id="${this._escAttr(p.id)}" style="background:none; border:none; cursor:pointer; color:inherit; text-decoration:underline; font-weight:600;" title="${t('settings.projTable.jumpLogs', { name: p.name })}">${sessCount} ${t('table.meetings')}</button>` : '<span style="opacity:0.4; font-weight:normal;">0</span>'}
                    </td>
                    <td style="text-align: center;">
                      <div class="mgr-item-actions" style="justify-content: center; gap: 4px;">
                        <button type="button" class="btn-secondary-small btn-edit-proj" data-id="${this._escAttr(p.id)}" title="${t('settings.projTable.edit')}" style="padding: 4px 8px; font-size: 12px; line-height: 1;">
                          ✏️
                        </button>
                        <button type="button" class="btn-secondary-small btn-toggle-proj" data-id="${this._escAttr(p.id)}" title="${isActive ? t('settings.projTable.pause') : t('settings.projTable.activate')}" style="padding: 4px 8px; font-size: 12px; line-height: 1;">
                          ${isActive ? '⏸' : '▶'}
                        </button>
                        <button type="button" class="btn-danger-small btn-del-proj" data-id="${this._escAttr(p.id)}" data-name="${this._escAttr(p.name)}" title="${t('settings.projTable.delete')}" style="padding: 4px 8px; font-size: 12px; line-height: 1;">
                          🗑
                        </button>
                      </div>
                    </td>
                  </tr>
                `;
            });
        }

        const custOptionsHtml = `<option value="">${t('settings.projTable.allCustomers')}</option>` + customers.map(c => `<option value="${this._escAttr(c.id)}" ${this._projFilters.customer_id === c.id ? 'selected' : ''}>🤝 ${this._esc(c.name)}</option>`).join('');

        const html = `
        <div class="mgr-table-container">
          <table class="mgr-table">
            <thead>
              <tr>
                <th class="sortable ${sort.field === 'index' ? 'active-sort' : ''}" data-sort="index" style="width: 45px; text-align: center;"># ${this._getSortIcon(sort, 'index')}</th>
                <th class="sortable ${sort.field === 'name' ? 'active-sort' : ''}" data-sort="name">${t('settings.projTable.name')} ${this._getSortIcon(sort, 'name')}</th>
                ${isAllScopeTab ? `<th class="sortable ${sort.field === 'scope' ? 'active-sort' : ''}" data-sort="scope" style="width: 110px; text-align: center;">${t('settings.projTable.scope')} ${this._getSortIcon(sort, 'scope')}</th>` : ''}
                ${!isPersonalScopeTab ? `<th class="sortable ${sort.field === 'customer' ? 'active-sort' : ''}" data-sort="customer" style="width: 170px;">${t('settings.projTable.customer')} ${this._getSortIcon(sort, 'customer')}</th>` : ''}
                <th class="sortable ${sort.field === 'description' ? 'active-sort' : ''}" data-sort="description">${t('settings.projTable.desc')} ${this._getSortIcon(sort, 'description')}</th>
                <th class="sortable ${sort.field === 'status' ? 'active-sort' : ''}" data-sort="status" style="width: 110px;">${t('settings.projTable.status')} ${this._getSortIcon(sort, 'status')}</th>
                <th class="sortable ${sort.field === 'sessions' ? 'active-sort' : ''}" data-sort="sessions" style="width: 100px; text-align: center;">${t('settings.projTable.sessions')} ${this._getSortIcon(sort, 'sessions')}</th>
                <th style="width: 90px; text-align: center;">${t('table.actions')}</th>
              </tr>
              <tr class="mgr-filter-row">
                <td></td>
                <td><input type="search" class="mgr-filter-input" data-filter="name" value="${this._escAttr(this._projFilters.name)}" placeholder="${t('settings.projTable.filterName')}"></td>
                ${isAllScopeTab ? `
                  <td>
                    <select class="mgr-filter-select" data-filter="scope">
                      <option value="">${t('table.all')}</option>
                      <option value="work" ${this._projFilters.scope === 'work' ? 'selected' : ''}>${t('scope.work')}</option>
                      <option value="personal" ${this._projFilters.scope === 'personal' ? 'selected' : ''}>${t('scope.personal')}</option>
                    </select>
                  </td>
                ` : ''}
                ${!isPersonalScopeTab ? `
                  <td>
                    <select class="mgr-filter-select" data-filter="customer_id">
                      ${custOptionsHtml}
                    </select>
                  </td>
                ` : ''}
                <td><input type="search" class="mgr-filter-input" data-filter="description" value="${this._escAttr(this._projFilters.description)}" placeholder="${t('settings.projTable.filterDesc')}"></td>
                <td>
                  <select class="mgr-filter-select" data-filter="status">
                    <option value="">${t('table.all')}</option>
                    <option value="active" ${this._projFilters.status === 'active' ? 'selected' : ''}>${t('table.statusActive')}</option>
                    <option value="archived" ${this._projFilters.status === 'archived' ? 'selected' : ''}>${t('table.statusArchived')}</option>
                  </select>
                </td>
                <td></td>
                <td><button type="button" class="mgr-reset-filters" data-clear-filters title="${t('table.clearTitle')}">↺ ${t('table.clear')}</button></td>
              </tr>
            </thead>
            <tbody>
              ${rowsHtml}
            </tbody>
          </table>
        </div>
        `;

        // Preserve focus
        const focusedEl = listEl.querySelector('.mgr-filter-row :focus');
        const activeFilterKey = focusedEl?.dataset?.filter;
        const selStart = focusedEl?.selectionStart;
        const selEnd = focusedEl?.selectionEnd;

        listEl.innerHTML = html;

        // Restore focus
        if (activeFilterKey) {
            const restoredEl = listEl.querySelector(`.mgr-filter-row [data-filter="${activeFilterKey}"]`);
            if (restoredEl) {
                restoredEl.focus();
                if (typeof selStart === 'number' && typeof selEnd === 'number') {
                    try { restoredEl.setSelectionRange(selStart, selEnd); } catch (_) {}
                }
            }
        }

        // Sort header listeners
        listEl.querySelectorAll('th.sortable').forEach(th => {
            th.addEventListener('click', () => {
                const field = th.dataset.sort;
                if (this._projSort.field === field) {
                    this._projSort.dir = this._projSort.dir === 'asc' ? 'desc' : 'asc';
                } else {
                    this._projSort.field = field;
                    this._projSort.dir = 'asc';
                }
                this._renderSettingsProjectsTab();
            });
        });

        // Filter inputs & selects
        let inputTimer;
        listEl.querySelectorAll('.mgr-filter-row .mgr-filter-input').forEach(input => {
            input.addEventListener('input', () => {
                clearTimeout(inputTimer);
                inputTimer = setTimeout(() => {
                    this._projFilters[input.dataset.filter] = input.value;
                    this._renderSettingsProjectsTab();
                }, 150);
            });
            input.addEventListener('search', () => {
                clearTimeout(inputTimer);
                this._projFilters[input.dataset.filter] = input.value;
                this._renderSettingsProjectsTab();
            });
            input.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    clearTimeout(inputTimer);
                    this._projFilters[input.dataset.filter] = input.value;
                    this._renderSettingsProjectsTab();
                }
            });
        });

        listEl.querySelectorAll('.mgr-filter-row .mgr-filter-select').forEach(sel => {
            sel.addEventListener('change', () => {
                this._projFilters[sel.dataset.filter] = sel.value;
                this._renderSettingsProjectsTab();
            });
        });

        listEl.querySelector('.mgr-filter-row [data-clear-filters]')?.addEventListener('click', () => {
            this._projFilters = { name: '', scope: '', customer_id: '', description: '', status: '' };
            this._renderSettingsProjectsTab();
        });

        // Edit project
        listEl.querySelectorAll('.btn-edit-proj').forEach(btn => {
            btn.addEventListener('click', async () => {
                const id = btn.dataset.id;
                const reg = await this._loadProjectRegistry();
                const targetProj = (reg.projects || []).find(p => p.id === id);
                if (targetProj) {
                    this._openEditProjectModal(targetProj);
                }
            });
        });

        // Click customer badge in project table opens Logs filtered by customer.
        listEl.querySelectorAll('.btn-jump-to-customer').forEach(badge => {
            badge.addEventListener('click', () => {
                const custId = badge.dataset.custId;
                if (custId) this._jumpToLogsWithFilter('customer', custId, 'work');
            });
        });

        // Jump to Logs filtered by this project
        listEl.querySelectorAll('.btn-jump-to-proj-logs').forEach(btn => {
            btn.addEventListener('click', () => {
                this._jumpToLogsWithFilter('project', btn.dataset.id);
            });
        });

        // Toggle project status
        listEl.querySelectorAll('.btn-toggle-proj').forEach(btn => {
            btn.addEventListener('click', async () => {
                const id = btn.dataset.id;
                try {
                    const newStatus = await invoke('toggle_project_status', { id });
                    this._showToast(t('settings.projectStatusChanged', { status: newStatus === 'active' ? t('common.active') : t('common.stopped') }), 'success');
                    await this._loadProjectRegistry();
                    this._renderSettingsProjectsTab();
                    this._renderProjectFilterBar();
                    this._updateSidebarBadges();
                    await this._showSessions();
                } catch (err) {
                    this._showToast(t('common.error', { error: err }), 'error');
                }
            });
        });

        // Delete project
        listEl.querySelectorAll('.btn-del-proj').forEach(btn => {
            btn.addEventListener('click', async () => {
                const id = btn.dataset.id;
                const name = btn.dataset.name || t('modal.proj.defaultName');
                const agreed = await this._promptConfirmDelete({
                    title: t('settings.projectDeleteTitle'),
                    message: t('settings.projectDeleteMessage', { name }),
                    confirmText: t('settings.projectDeleteTitle')
                });
                if (!agreed) return;
                try {
                    await invoke('delete_project', { id });
                    this._showToast(t('settings.projectDeleted'), 'success');
                    await this._loadProjectRegistry();
                    this._renderSettingsProjectsTab();
                    this._renderProjectFilterBar();
                    this._updateSidebarBadges();
                    await this._showSessions();
                } catch (err) {
                    this._showToast(t('common.error', { error: err }), 'error');
                }
            });
        });
    }

    _populateCategoryTemplateOptions(templateId = 'standard') {
        const select = document.getElementById('select-modal-cat-template');
        if (!select) return;
        const templates = this._getMinutesTemplates();
        select.innerHTML = templates.map(template => {
            return `<option value="${this._escAttr(template.id)}">${this._esc(template.name)}</option>`;
        }).join('');
        select.value = templates.some(template => template.id === templateId) ? templateId : 'standard';
    }

    _openAddCategoryModal() {
        const modal = document.getElementById('modal-edit-category');
        if (!modal) return;
        const idInput = document.getElementById('input-modal-cat-id');
        const nameInput = document.getElementById('input-modal-cat-name');
        const colorInput = document.getElementById('input-modal-cat-color');
        const scopeSelect = document.getElementById('select-modal-cat-scope');
        const titleEl = document.getElementById('modal-cat-title');
        const saveBtn = document.getElementById('btn-save-edit-category');

        if (titleEl) titleEl.textContent = t('modal.cat.titleAdd');
        if (saveBtn) saveBtn.textContent = t('modal.cat.saveAdd');
        if (idInput) idInput.value = '';
        if (nameInput) nameInput.value = '';
        if (colorInput) colorInput.value = '#10b981';
        if (scopeSelect) scopeSelect.value = (this._catScopeFilter && this._catScopeFilter !== 'all') ? this._catScopeFilter : 'work';
        this._populateCategoryTemplateOptions('standard');

        modal.style.display = 'flex';
        setTimeout(() => nameInput?.focus(), 50);
    }

    _openEditCategoryModal(category) {
        if (!category) return;
        const modal = document.getElementById('modal-edit-category');
        if (!modal) return;
        const idInput = document.getElementById('input-modal-cat-id');
        const nameInput = document.getElementById('input-modal-cat-name');
        const colorInput = document.getElementById('input-modal-cat-color');
        const scopeSelect = document.getElementById('select-modal-cat-scope');
        const titleEl = document.getElementById('modal-cat-title');
        const saveBtn = document.getElementById('btn-save-edit-category');

        if (titleEl) titleEl.textContent = t('modal.cat.titleEdit', { name: category.name });
        if (saveBtn) saveBtn.textContent = t('modal.cat.saveEdit');
        if (idInput) idInput.value = category.id || '';
        if (nameInput) nameInput.value = category.name || '';
        if (colorInput) colorInput.value = category.color || '#10b981';
        if (scopeSelect) scopeSelect.value = category.scope || 'work';
        this._populateCategoryTemplateOptions(category.template_id || 'standard');

        modal.style.display = 'flex';
        setTimeout(() => nameInput?.focus(), 50);
    }

    _closeEditCategoryModal() {
        const modal = document.getElementById('modal-edit-category');
        if (modal) modal.style.display = 'none';
    }

    async _handleSaveCategoryFromModal() {
        const idInput = document.getElementById('input-modal-cat-id');
        const nameInput = document.getElementById('input-modal-cat-name');
        const colorInput = document.getElementById('input-modal-cat-color');
        const scopeSelect = document.getElementById('select-modal-cat-scope');
        const tmplSelect = document.getElementById('select-modal-cat-template');
        const name = nameInput?.value.trim();
        if (!name) {
            this._showToast(t('modal.cat.nameRequired'), 'error');
            return;
        }
        const id = idInput?.value.trim() || '';
        const color = colorInput?.value || '#10b981';
        const scope = scopeSelect?.value || 'work';
        const template_id = tmplSelect?.value || null;

        try {
            await invoke('save_category', {
                category: {
                    id,
                    name,
                    color,
                    scope,
                    template_id,
                }
            });
            this._closeEditCategoryModal();
            this._showToast(id ? t('modal.cat.updated', { name }) : t('modal.cat.added', { name }), 'success');
            await this._loadProjectRegistry();
            this._renderSettingsCategoriesTab();
            this._renderCategoryFilterSelect();
            this._updateSidebarBadges();
            await this._showSessions();
        } catch (err) {
            this._showToast(t('modal.cat.saveFailed', { error: err }), 'error');
        }
    }

    async _renderSettingsCategoriesTab() {
        const listEl = document.getElementById('settings-categories-list');
        if (!listEl) return;
        const reg = await this._loadProjectRegistry();
        const allCategories = reg.categories || [];
        const sessions = this._cachedSessions || [];

        // Update scope counts
        const workCount = allCategories.filter(c => (c.scope || 'work') === 'work' || c.scope === 'all').length;
        const personalCount = allCategories.filter(c => c.scope === 'personal' || c.scope === 'all').length;
        const allCount = allCategories.length;

        const countWorkEl = document.getElementById('cat-scope-count-work');
        if (countWorkEl) countWorkEl.textContent = workCount;
        const countPersonalEl = document.getElementById('cat-scope-count-personal');
        if (countPersonalEl) countPersonalEl.textContent = personalCount;
        const countAllEl = document.getElementById('cat-scope-count-all');
        if (countAllEl) countAllEl.textContent = allCount;

        // Update active tab state
        document.querySelectorAll('#categories-scope-tabs .folder-tab-btn').forEach(btn => {
            btn.classList.toggle('active', (btn.dataset.scope || '') === (this._catScopeFilter || ''));
        });

        const isAllCatTab = !this._catScopeFilter;

        // Filter categories according to active tab
        let categories = allCategories;
        if (this._catScopeFilter === 'work') {
            categories = allCategories.filter(c => (c.scope || 'work') === 'work' || c.scope === 'all');
        } else if (this._catScopeFilter === 'personal') {
            categories = allCategories.filter(c => c.scope === 'personal' || c.scope === 'all');
        }

        // Apply per-column filters
        const nameQ = (this._catFilters.name || '').trim().toLowerCase();
        if (nameQ) {
            categories = categories.filter(c => (c.name || '').toLowerCase().includes(nameQ));
        }
        if (isAllCatTab && this._catFilters.scope) {
            categories = categories.filter(c => (c.scope || 'work') === this._catFilters.scope);
        }
        const minutesTemplates = this._getMinutesTemplates();
        const knownTemplateIds = new Set(minutesTemplates.map(template => template.id));
        const categoryTemplateId = category => knownTemplateIds.has(category.template_id)
            ? category.template_id
            : 'standard';
        if (this._catFilters.template_id) {
            categories = categories.filter(c => categoryTemplateId(c) === this._catFilters.template_id);
        }

        const templateLabels = Object.fromEntries(minutesTemplates.map(template => [
            template.id,
            template.name,
        ]));

        // Sort categories
        const sortedCategories = this._sortItems(categories, this._catSort, (c, field) => {
            if (field === 'name') return c.name || '';
            if (field === 'scope') return c.scope || 'work';
            if (field === 'template') return templateLabels[categoryTemplateId(c)] || 'Standard';
            if (field === 'sessions') return sessions.filter(s => s.category === c.name || s.category === c.id).length;
            return 0;
        });

        const sort = this._catSort;

        let rowsHtml = '';
        if (sortedCategories.length === 0) {
            rowsHtml = `<tr><td colspan="5" style="text-align:center; padding: 24px; color: var(--md-sys-color-on-surface-variant); font-size:12px;">${t('settings.catTable.empty')}</td></tr>`;
        } else {
            sortedCategories.forEach((c, idx) => {
                const sessCount = sessions.filter(s => s.category === c.name || s.category === c.id).length;
                const scopeBadge = c.scope === 'personal'
                    ? `<span class="scope-badge-personal">${t('scope.personal')}</span>`
                    : (c.scope === 'work' ? `<span class="scope-badge-work">${t('scope.work')}</span>` : `<span style="font-size:11px; opacity:0.6;">${t('scope.both')}</span>`);
                const assignedTemplateId = categoryTemplateId(c);
                const assignedTemplateLabel = templateLabels[assignedTemplateId] || 'Standard';
                const tmplBadge = `<button type="button" class="template-badge-pill btn-jump-to-template" data-template="${this._escAttr(assignedTemplateId)}" style="cursor:pointer; font:inherit;" title="${this._escAttr(t('settings.catTable.openTemplate', { name: assignedTemplateLabel }))}">${this._esc(assignedTemplateLabel)} ↗</button>`;

                rowsHtml += `
                  <tr>
                    <td style="text-align: center; color: var(--md-sys-color-on-surface-variant); font-size: 11px;">${idx + 1}</td>
                    <td>
                      <div style="display:flex; align-items:center; gap:8px; font-weight:600;">
                        <span style="display:inline-block; width:8px; height:8px; border-radius:50%; background:${this._escAttr(c.color || '#431A46')}; flex-shrink:0;"></span>
                        <button type="button" class="settings-metadata-link btn-jump-to-cat-logs" data-cat="${this._escAttr(c.name)}" data-scope="${this._escAttr(c.scope || 'work')}" title="${t('settings.catTable.jumpLogs', { name: c.name })}">${this._esc(c.name)}</button>
                      </div>
                    </td>
                    ${isAllCatTab ? `<td style="text-align: center;">${scopeBadge}</td>` : ''}
                    <td style="text-align: center;">${tmplBadge}</td>
                    <td style="text-align: center; font-weight:600; color: var(--md-sys-color-primary);">
                      <button type="button" class="settings-metadata-link btn-jump-to-cat-logs" data-cat="${this._escAttr(c.name)}" data-scope="${this._escAttr(c.scope || 'work')}" title="${t('settings.catTable.jumpLogs', { name: c.name })}">${sessCount}</button>
                    </td>
                    <td style="text-align: right;">
                      <div style="display:inline-flex; gap:6px;">
                        <button type="button" class="icon-btn btn-edit-category" data-cat-id="${this._escAttr(c.id)}" data-cat-name="${this._escAttr(c.name)}" data-cat-color="${this._escAttr(c.color || '#431A46')}" data-cat-scope="${this._escAttr(c.scope || 'work')}" data-cat-template="${this._escAttr(assignedTemplateId)}" title="${t('settings.categories.edit')}">✏️</button>
                        <button type="button" class="icon-btn btn-delete-category" data-cat-id="${this._escAttr(c.id)}" data-cat-name="${this._escAttr(c.name)}" title="${t('settings.categories.delete')}">🗑️</button>
                      </div>
                    </td>
                  </tr>`;
            });
        }

        // Preserve focus
        const focusedEl = listEl.querySelector('.mgr-filter-row :focus');
        const activeFilterKey = focusedEl?.dataset?.filter;
        const selStart = focusedEl?.selectionStart;
        const selEnd = focusedEl?.selectionEnd;

        listEl.innerHTML = `
        <div class="mgr-table-wrap">
          <table class="mgr-table">
            <thead>
              <tr>
                <th style="width: 44px; text-align: center;">#</th>
                <th class="sortable" data-sort="name">${t('settings.categories.colName')} ${this._renderSortIndicator(sort, 'name')}</th>
                ${isAllCatTab ? `<th style="width: 120px; text-align: center;" class="sortable" data-sort="scope">${t('settings.categories.colScope')} ${this._renderSortIndicator(sort, 'scope')}</th>` : ''}
                <th style="width: 180px; text-align: center;" class="sortable" data-sort="template">${t('settings.categories.colTemplate')} ${this._renderSortIndicator(sort, 'template')}</th>
                <th style="width: 100px; text-align: center;" class="sortable" data-sort="sessions">${t('settings.categories.colSessions')} ${this._renderSortIndicator(sort, 'sessions')}</th>
                <th style="width: 100px; text-align: right;">${t('settings.categories.colActions')}</th>
              </tr>
              <tr class="mgr-filter-row">
                <td></td>
                <td><input type="text" class="mgr-filter-input" data-filter="name" placeholder="${t('table.filterPlaceholder')}" value="${this._escAttr(this._catFilters.name || '')}"></td>
                ${isAllCatTab ? `
                  <td>
                    <select class="mgr-filter-select" data-filter="scope">
                      <option value="">${t('table.allScopes')}</option>
                      <option value="work" ${this._catFilters.scope === 'work' ? 'selected' : ''}>${t('scope.work')}</option>
                      <option value="personal" ${this._catFilters.scope === 'personal' ? 'selected' : ''}>${t('scope.personal')}</option>
                    </select>
                  </td>
                ` : ''}
                <td>
                  <select class="mgr-filter-select" data-filter="template_id">
                    <option value="">${t('settings.catTable.allTemplates')}</option>
                    ${minutesTemplates.map(template => {
                        return `<option value="${this._escAttr(template.id)}" ${this._catFilters.template_id === template.id ? 'selected' : ''}>${this._esc(template.name)}</option>`;
                    }).join('')}
                  </select>
                </td>
                <td></td>
                <td><button type="button" class="mgr-reset-filters" data-clear-filters title="${t('table.clearTitle')}">↺ ${t('table.clear')}</button></td>
              </tr>
            </thead>
            <tbody>
              ${rowsHtml}
            </tbody>
          </table>
        </div>
        `;

        // Restore focus
        if (activeFilterKey) {
            const restoredEl = listEl.querySelector(`.mgr-filter-row [data-filter="${activeFilterKey}"]`);
            if (restoredEl) {
                restoredEl.focus();
                if (typeof selStart === 'number' && typeof selEnd === 'number') {
                    try { restoredEl.setSelectionRange(selStart, selEnd); } catch (_) {}
                }
            }
        }

        // Sort header listeners
        listEl.querySelectorAll('th.sortable').forEach(th => {
            th.addEventListener('click', () => {
                const field = th.dataset.sort;
                if (this._catSort.field === field) {
                    this._catSort.dir = this._catSort.dir === 'asc' ? 'desc' : 'asc';
                } else {
                    this._catSort.field = field;
                    this._catSort.dir = 'asc';
                }
                this._renderSettingsCategoriesTab();
            });
        });

        // Filter inputs & selects
        let inputTimer;
        listEl.querySelectorAll('.mgr-filter-row .mgr-filter-input').forEach(input => {
            input.addEventListener('input', () => {
                clearTimeout(inputTimer);
                inputTimer = setTimeout(() => {
                    this._catFilters[input.dataset.filter] = input.value;
                    this._renderSettingsCategoriesTab();
                }, 150);
            });
            input.addEventListener('search', () => {
                clearTimeout(inputTimer);
                this._catFilters[input.dataset.filter] = input.value;
                this._renderSettingsCategoriesTab();
            });
            input.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    clearTimeout(inputTimer);
                    this._catFilters[input.dataset.filter] = input.value;
                    this._renderSettingsCategoriesTab();
                }
            });
        });

        listEl.querySelectorAll('.mgr-filter-row .mgr-filter-select').forEach(sel => {
            sel.addEventListener('change', () => {
                this._catFilters[sel.dataset.filter] = sel.value;
                this._renderSettingsCategoriesTab();
            });
        });

        listEl.querySelector('.mgr-filter-row [data-clear-filters]')?.addEventListener('click', () => {
            this._catFilters = { name: '', scope: '', template_id: '' };
            this._renderSettingsCategoriesTab();
        });

        // Edit category
        listEl.querySelectorAll('.btn-edit-cat').forEach(btn => {
            btn.addEventListener('click', async () => {
                const id = btn.dataset.id;
                const reg = await this._loadProjectRegistry();
                const targetCat = (reg.categories || []).find(c => c.id === id);
                if (targetCat) {
                    this._openEditCategoryModal(targetCat);
                }
            });
        });

        // Jump to linked Minutes template setting
        listEl.querySelectorAll('.btn-jump-to-template').forEach(btn => {
            btn.addEventListener('click', () => {
                this._jumpToTemplateSetting(btn.dataset.template);
            });
        });

        // Jump to Logs filtered by this category
        listEl.querySelectorAll('.btn-jump-to-cat-logs').forEach(btn => {
            btn.addEventListener('click', () => {
                this._jumpToLogsWithFilter('category', btn.dataset.cat, btn.dataset.scope);
            });
        });

        // Delete category
        listEl.querySelectorAll('.btn-del-cat').forEach(btn => {
            btn.addEventListener('click', async () => {
                const id = btn.dataset.id;
                const name = btn.dataset.name || t('modal.cat.defaultName');
                const agreed = await this._promptConfirmDelete({
                    title: t('settings.categoryDeleteTitle'),
                    message: t('settings.categoryDeleteMessage', { name }),
                    confirmText: t('settings.categoryDeleteTitle')
                });
                if (!agreed) return;
                try {
                    await invoke('delete_category', { id });
                    this._showToast(t('settings.categoryDeleted'), 'success');
                    await this._loadProjectRegistry();
                    this._renderSettingsCategoriesTab();
                    this._renderCategoryFilterSelect();
                    this._updateSidebarBadges();
                    await this._showSessions();
                } catch (err) {
                    this._showToast(t('common.error', { error: err }), 'error');
                }
            });
        });
    }

    async _renderSettingsTagsTab() {
        const listEl = document.getElementById('settings-tags-list');
        if (!listEl) return;
        const reg = await this._loadProjectRegistry();
        const sessionTags = (this._cachedSessions || []).flatMap(s => s.tags || []);
        const allTags = Array.from(new Set([...(reg.tags || []), ...sessionTags])).filter(Boolean);
        const sessions = this._cachedSessions || [];

        const tagScopes = reg.tag_scopes || {};
        const getTagScope = (t) => {
            const key = t.toLowerCase();
            if (tagScopes[key]) return tagScopes[key];
            if (tagScopes[t]) return tagScopes[t];
            const matchingSessions = sessions.filter(s => (s.tags || []).map(x => x.toLowerCase()).includes(key));
            if (matchingSessions.length === 0) return 'work';
            const hasWork = matchingSessions.some(s => (s.scope || 'work') === 'work');
            const hasPersonal = matchingSessions.some(s => s.scope === 'personal');
            if (hasWork && hasPersonal) return 'all';
            if (hasPersonal) return 'personal';
            return 'work';
        };

        const allTagObjects = allTags.map(t => {
            const sc = getTagScope(t);
            const count = sessions.filter(s => (s.tags || []).map(x => x.toLowerCase()).includes(t.toLowerCase())).length;
            return {
                name: t,
                scope: sc,
                count
            };
        });

        // Update badge counts on folder tabs
        const workCount = allTagObjects.filter(t => t.scope === 'work' || t.scope === 'all').length;
        const personalCount = allTagObjects.filter(t => t.scope === 'personal' || t.scope === 'all').length;
        const allCount = allTagObjects.length;

        const countWorkEl = document.getElementById('tag-scope-count-work');
        const countPersEl = document.getElementById('tag-scope-count-personal');
        const countAllEl = document.getElementById('tag-scope-count-all');
        if (countWorkEl) countWorkEl.textContent = workCount;
        if (countPersEl) countPersEl.textContent = personalCount;
        if (countAllEl) countAllEl.textContent = allCount;

        // Toggle active folder tab
        document.querySelectorAll('#tags-scope-tabs .folder-tab-btn').forEach(btn => {
            btn.classList.toggle('active', (btn.dataset.scope || '') === (this._tagScopeFilter || ''));
        });

        const isAllTagTab = !this._tagScopeFilter;

        // Filter tags according to active tab
        let filteredTags = allTagObjects;
        if (this._tagScopeFilter === 'work') {
            filteredTags = allTagObjects.filter(t => t.scope === 'work' || t.scope === 'all');
        } else if (this._tagScopeFilter === 'personal') {
            filteredTags = allTagObjects.filter(t => t.scope === 'personal' || t.scope === 'all');
        }

        // Apply per-column filters
        const nameQ = (this._tagFilters.name || '').trim().toLowerCase();
        if (nameQ) {
            filteredTags = filteredTags.filter(t => (t.name || '').toLowerCase().includes(nameQ));
        }
        if (isAllTagTab && this._tagFilters.scope) {
            filteredTags = filteredTags.filter(t => (t.scope || 'work') === this._tagFilters.scope);
        }

        const sortedTags = this._sortItems(filteredTags, this._tagSort, (item, field) => {
            if (field === 'name') return item.name || '';
            if (field === 'scope') return item.scope || 'work';
            if (field === 'sessions') return item.count;
            return 0;
        });

        const sort = this._tagSort;
        const colCount = 3 + (isAllTagTab ? 1 : 0) + 1;

        let rowsHtml = '';
        if (sortedTags.length === 0) {
            rowsHtml = `<tr><td colspan="${colCount}" style="text-align:center; padding: 24px; color: var(--md-sys-color-on-surface-variant); font-size:12px;">${t('settings.tagTable.empty')}</td></tr>`;
        } else {
            sortedTags.forEach((tagItem, idx) => {
                const scopeBadge = tagItem.scope === 'personal'
                    ? `<span class="scope-badge-personal">${t('scope.personal')}</span>`
                    : (tagItem.scope === 'work' ? `<span class="scope-badge-work">${t('scope.work')}</span>` : `<span style="font-size:11px; opacity:0.6;">${t('scope.both')}</span>`);

                rowsHtml += `
                  <tr>
                    <td style="text-align: center; color: var(--md-sys-color-on-surface-variant); font-size: 11px;">${idx + 1}</td>
                    <td>
                      <button type="button" class="mgr-tag-chip settings-metadata-link btn-jump-to-tag-logs" data-tag="${this._escAttr(tagItem.name)}" data-scope="${this._escAttr(tagItem.scope || 'work')}" style="font-size:12px; font-weight:600;" title="${t('settings.tagTable.jumpLogs', { name: tagItem.name })}">#${this._esc(tagItem.name)}</button>
                    </td>
                    ${isAllTagTab ? `<td style="text-align: center;">${scopeBadge}</td>` : ''}
                    <td style="text-align: center; font-weight:600; color: var(--md-sys-color-primary);">
                      ${tagItem.count > 0 ? `<button type="button" class="btn-jump-to-tag-logs" data-tag="${this._escAttr(tagItem.name)}" data-scope="${this._escAttr(tagItem.scope || 'work')}" style="background:none; border:none; cursor:pointer; color:inherit; text-decoration:underline; font-weight:600;" title="${t('settings.tagTable.jumpLogs', { name: tagItem.name })}">${tagItem.count} ${t('table.meetings')}</button>` : '<span style="opacity:0.4; font-weight:normal;">0</span>'}
                    </td>
                    <td style="text-align: center;">
                      <div class="mgr-item-actions" style="justify-content: center; gap: 4px;">
                        <button type="button" class="btn-secondary-small btn-edit-tag" data-tag="${this._escAttr(tagItem.name)}" data-scope="${this._escAttr(tagItem.scope || 'work')}" title="${t('settings.tagTable.edit')}" style="padding: 4px 8px; font-size: 12px; line-height: 1;">
                          ✏️
                        </button>
                        <button type="button" class="btn-danger-small btn-del-tag-tbl" data-tag="${this._escAttr(tagItem.name)}" title="${t('settings.tagTable.delete')}" style="padding: 4px 8px; font-size: 12px; line-height: 1;">
                          🗑
                        </button>
                      </div>
                    </td>
                  </tr>
                `;
            });
        }

        const html = `
        <div class="mgr-table-container">
          <table class="mgr-table">
            <thead>
              <tr>
                <th class="sortable ${sort.field === 'index' ? 'active-sort' : ''}" data-sort="index" style="width: 45px; text-align: center;"># ${this._getSortIcon(sort, 'index')}</th>
                <th class="sortable ${sort.field === 'name' ? 'active-sort' : ''}" data-sort="name">${t('settings.tagTable.name')} ${this._getSortIcon(sort, 'name')}</th>
                ${isAllTagTab ? `<th class="sortable ${sort.field === 'scope' ? 'active-sort' : ''}" data-sort="scope" style="width: 130px; text-align: center;">${t('settings.tagTable.scope')} ${this._getSortIcon(sort, 'scope')}</th>` : ''}
                <th class="sortable ${sort.field === 'sessions' ? 'active-sort' : ''}" data-sort="sessions" style="width: 140px; text-align: center;">${t('settings.tagTable.sessions')} ${this._getSortIcon(sort, 'sessions')}</th>
                <th style="width: 90px; text-align: center;">${t('table.actions')}</th>
              </tr>
              <tr class="mgr-filter-row">
                <td></td>
                <td><input type="search" class="mgr-filter-input" data-filter="name" value="${this._escAttr(this._tagFilters.name)}" placeholder="${t('settings.tagTable.filterName')}"></td>
                ${isAllTagTab ? `
                  <td>
                    <select class="mgr-filter-select" data-filter="scope">
                      <option value="">${t('table.all')}</option>
                      <option value="work" ${this._tagFilters.scope === 'work' ? 'selected' : ''}>${t('scope.work')}</option>
                      <option value="personal" ${this._tagFilters.scope === 'personal' ? 'selected' : ''}>${t('scope.personal')}</option>
                      <option value="all" ${this._tagFilters.scope === 'all' ? 'selected' : ''}>${t('scope.both')}</option>
                    </select>
                  </td>
                ` : ''}
                <td></td>
                <td><button type="button" class="mgr-reset-filters" data-clear-filters title="${t('table.clearTitle')}">↺ ${t('table.clear')}</button></td>
              </tr>
            </thead>
            <tbody>
              ${rowsHtml}
            </tbody>
          </table>
        </div>
        `;

        // Preserve focus
        const focusedEl = listEl.querySelector('.mgr-filter-row :focus');
        const activeFilterKey = focusedEl?.dataset?.filter;
        const selStart = focusedEl?.selectionStart;
        const selEnd = focusedEl?.selectionEnd;

        listEl.innerHTML = html;

        // Restore focus
        if (activeFilterKey) {
            const restoredEl = listEl.querySelector(`.mgr-filter-row [data-filter="${activeFilterKey}"]`);
            if (restoredEl) {
                restoredEl.focus();
                if (typeof selStart === 'number' && typeof selEnd === 'number') {
                    try { restoredEl.setSelectionRange(selStart, selEnd); } catch (_) {}
                }
            }
        }

        // Sort header listeners
        listEl.querySelectorAll('th.sortable').forEach(th => {
            th.addEventListener('click', () => {
                const field = th.dataset.sort;
                if (this._tagSort.field === field) {
                    this._tagSort.dir = this._tagSort.dir === 'asc' ? 'desc' : 'asc';
                } else {
                    this._tagSort.field = field;
                    this._tagSort.dir = 'asc';
                }
                this._renderSettingsTagsTab();
            });
        });

        // Filter inputs & selects
        let inputTimer;
        listEl.querySelectorAll('.mgr-filter-row .mgr-filter-input').forEach(input => {
            input.addEventListener('input', () => {
                clearTimeout(inputTimer);
                inputTimer = setTimeout(() => {
                    this._tagFilters[input.dataset.filter] = input.value;
                    this._renderSettingsTagsTab();
                }, 150);
            });
            input.addEventListener('search', () => {
                clearTimeout(inputTimer);
                this._tagFilters[input.dataset.filter] = input.value;
                this._renderSettingsTagsTab();
            });
            input.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    clearTimeout(inputTimer);
                    this._tagFilters[input.dataset.filter] = input.value;
                    this._renderSettingsTagsTab();
                }
            });
        });

        listEl.querySelectorAll('.mgr-filter-row .mgr-filter-select').forEach(sel => {
            sel.addEventListener('change', () => {
                this._tagFilters[sel.dataset.filter] = sel.value;
                this._renderSettingsTagsTab();
            });
        });

        listEl.querySelector('.mgr-filter-row [data-clear-filters]')?.addEventListener('click', () => {
            this._tagFilters = { name: '', scope: '' };
            this._renderSettingsTagsTab();
        });

        // Edit tag
        listEl.querySelectorAll('.btn-edit-tag').forEach(btn => {
            btn.addEventListener('click', () => {
                const tag = btn.dataset.tag;
                const scope = btn.dataset.scope || 'work';
                this._openEditTagModal(tag, scope);
            });
        });

        // Jump to Logs filtered by this tag
        listEl.querySelectorAll('.btn-jump-to-tag-logs').forEach(btn => {
            btn.addEventListener('click', () => {
                const tagName = btn.dataset.tag || '';
                const key = tagName.toLowerCase();
                const matched = (this._cachedSessions || []).filter(s =>
                    (s.tags || []).some(t => (t || '').toLowerCase() === key));
                const hasWork = matched.some(s => (s.scope || 'work') === 'work');
                const hasPersonal = matched.some(s => s.scope === 'personal');
                let logsScope = 'all';
                if (hasWork && !hasPersonal) logsScope = 'work';
                else if (hasPersonal && !hasWork) logsScope = 'personal';
                if (logsScope === 'all') {
                    const fallback = btn.dataset.scope || '';
                    if (fallback === 'work' || fallback === 'personal') logsScope = fallback;
                }
                this._jumpToLogsWithFilter('tag', tagName, logsScope);
            });
        });

        // Delete tag
        listEl.querySelectorAll('.btn-del-tag-tbl').forEach(btn => {
            btn.addEventListener('click', async () => {
                const tag = btn.dataset.tag;
                const agreed = await this._promptConfirmDelete({
                    title: t('settings.tagDeleteTitle'),
                    message: t('settings.tagDeleteMessage', { tag }),
                    confirmText: t('settings.tagDeleteTitle')
                });
                if (!agreed) return;
                try {
                    await invoke('delete_tag', { tag });
                    this._showToast(t('settings.tagDeleted', { tag }), 'success');
                    await this._loadProjectRegistry();
                    this._renderSettingsTagsTab();
                    this._renderTagFilterSelect();
                    this._updateSidebarBadges();
                    await this._showSessions();
                } catch (err) {
                    this._showToast(t('common.error', { error: err }), 'error');
                }
            });
        });
    }

    _openAddTagModal() {
        const modal = document.getElementById('modal-edit-tag');
        if (!modal) return;
        const oldNameInput = document.getElementById('input-modal-tag-old-name');
        const nameInput = document.getElementById('input-modal-tag-name');
        const scopeSelect = document.getElementById('select-modal-tag-scope');
        const titleEl = document.getElementById('modal-tag-title');
        const saveBtn = document.getElementById('btn-save-edit-tag');

        if (titleEl) titleEl.textContent = t('modal.tag.titleAdd');
        if (saveBtn) saveBtn.textContent = t('modal.tag.saveAdd');
        if (oldNameInput) oldNameInput.value = '';
        if (nameInput) nameInput.value = '';
        if (scopeSelect) scopeSelect.value = this._tagScopeFilter || 'work';

        modal.style.display = 'flex';
        setTimeout(() => nameInput?.focus(), 50);
    }

    _openEditTagModal(tag, scope) {
        const modal = document.getElementById('modal-edit-tag');
        if (!modal) return;
        const oldNameInput = document.getElementById('input-modal-tag-old-name');
        const nameInput = document.getElementById('input-modal-tag-name');
        const scopeSelect = document.getElementById('select-modal-tag-scope');
        const titleEl = document.getElementById('modal-tag-title');
        const saveBtn = document.getElementById('btn-save-edit-tag');

        if (titleEl) titleEl.textContent = t('modal.tag.titleEdit', { name: tag });
        if (saveBtn) saveBtn.textContent = t('modal.tag.saveEdit');
        if (oldNameInput) oldNameInput.value = tag;
        if (nameInput) nameInput.value = tag;
        if (scopeSelect) scopeSelect.value = scope || 'work';

        modal.style.display = 'flex';
        setTimeout(() => nameInput?.focus(), 50);
    }

    _closeEditTagModal() {
        const modal = document.getElementById('modal-edit-tag');
        if (modal) modal.style.display = 'none';
    }

    async _handleSaveTagFromModal() {
        const oldNameInput = document.getElementById('input-modal-tag-old-name');
        const nameInput = document.getElementById('input-modal-tag-name');
        const scopeSelect = document.getElementById('select-modal-tag-scope');
        const oldTag = oldNameInput?.value.trim().replace(/^#+/, '');
        const newTag = nameInput?.value.trim().replace(/^#+/, '');
        const scope = scopeSelect?.value || 'work';

        if (!newTag) {
            this._showToast(t('modal.tag.nameRequired'), 'error');
            return;
        }

        try {
            if (oldTag && oldTag.toLowerCase() !== newTag.toLowerCase()) {
                await invoke('delete_tag', { tag: oldTag });
            }
            await invoke('save_tag', { tag: newTag, scope });
            this._closeEditTagModal();
            this._showToast(oldTag ? t('modal.tag.updated', { name: newTag }) : t('modal.tag.added', { name: newTag }), 'success');
            await this._loadProjectRegistry();
            this._renderSettingsTagsTab();
            this._renderTagFilterSelect();
            this._updateSidebarBadges();
            await this._showSessions();
        } catch (err) {
            this._showToast(t('modal.tag.saveFailed', { error: err }), 'error');
        }
    }

    async _handleCreateCategory() {
        const nameInput = document.getElementById('input-new-cat-name');
        const colorInput = document.getElementById('input-new-cat-color');
        const scopeSelect = document.getElementById('select-new-cat-scope');
        const templateSelect = document.getElementById('select-new-cat-template');
        const name = nameInput?.value.trim();
        if (!name) {
            this._showToast(t('settings.categoryNameRequired'), 'error');
            return;
        }
        const color = colorInput?.value || '#10b981';
        const scope = scopeSelect?.value || null;
        const template_id = templateSelect?.value || null;
        try {
            await invoke('save_category', {
                category: {
                    id: '',
                    name,
                    color,
                    scope,
                    template_id,
                }
            });
            if (nameInput) nameInput.value = '';
            if (scopeSelect) scopeSelect.value = '';
            if (templateSelect) templateSelect.value = '';
            this._showToast(t('settings.categoryAdded', { name }), 'success');
            await this._loadProjectRegistry();
            this._renderSettingsCategoriesTab();
            this._renderCategoryFilterSelect();
            this._updateSidebarBadges();
            await this._showSessions();
        } catch (err) {
            this._showToast(t('settings.categoryAddFailed', { error: err }), 'error');
        }
    }

    async _handleCreateTag() {
        const tagInput = document.getElementById('input-new-tag-name');
        const scopeSelect = document.getElementById('select-new-tag-scope');
        const tag = tagInput?.value.trim().replace(/^#+/, '');
        if (!tag) {
            this._showToast(t('settings.tagNameRequired'), 'error');
            return;
        }
        const scope = scopeSelect?.value || this._tagScopeFilter || 'work';
        try {
            await invoke('save_tag', { tag, scope });
            if (tagInput) tagInput.value = '';
            this._showToast(t('settings.tagAdded', { tag }), 'success');
            await this._loadProjectRegistry();
            this._renderSettingsTagsTab();
            this._renderTagFilterSelect();
            this._updateSidebarBadges();
            await this._showSessions();
        } catch (err) {
            this._showToast(t('settings.tagAddFailed', { error: err }), 'error');
        }
    }

    async _batchExportMarkdown() {
        if (this._selectedSessionIds.size === 0) return;
        const ids = Array.from(this._selectedSessionIds);
        try {
            const text = await invoke('export_batch_sessions_md', { ids });
            const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `project-meetings-export-${new Date().toISOString().slice(0, 10)}.md`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
            await navigator.clipboard.writeText(text);
            this._showToast(t('settings.exportSuccess', { count: ids.length }), 'success');
        } catch (err) {
            this._showToast(t('settings.exportFailed', { error: err }), 'error');
        }
    }

    async _batchAiDigest() {
        if (this._selectedSessionIds.size === 0) return;
        const ids = Array.from(this._selectedSessionIds);
        const modal = document.getElementById('modal-ai-digest');
        const loadingEl = document.getElementById('ai-digest-loading');
        const loadingText = document.getElementById('ai-digest-loading-text');
        const contentEl = document.getElementById('ai-digest-content');
        const titleEl = document.getElementById('ai-digest-title');

        if (!modal) return;
        modal.style.display = 'flex';
        if (loadingEl) loadingEl.style.display = 'block';
        if (contentEl) {
            contentEl.style.display = 'none';
            contentEl.textContent = '';
        }
        if (titleEl) titleEl.textContent = t('session.batchAiDigestTitle', { count: ids.length });

        const settings = settingsManager.get();
        const geminiKey = settings.gemini_api_key?.trim();
        const openaiKey = settings.openai_api_key?.trim();

        if (!geminiKey && !openaiKey) {
            if (loadingEl) loadingEl.style.display = 'none';
            if (contentEl) {
                contentEl.style.display = 'block';
                contentEl.innerHTML = '<p style="color:var(--md-sys-color-error);">⚠️ Bạn chưa cài đặt <b>Gemini API Key</b> hoặc <b>OpenAI API Key</b> trong phần Cài đặt (⌘,). Vui lòng thêm API Key để sử dụng tính năng AI Tổng hợp.</p>';
            }
            return;
        }

        try {
            if (loadingText) loadingText.textContent = t('session.batchAiDigestReading', { count: ids.length });
            const combinedMd = await invoke('export_batch_sessions_md', { ids });

            if (loadingText) loadingText.textContent = t('session.batchAiDigestAnalyzing');

            const prompt = `Bạn là trợ lý quản lý dự án và phân tích cuộc họp thông minh.
Dưới đây là biên bản ghi chép chi tiết của ${ids.length} cuộc họp thuộc cùng một dự án/chuỗi chủ đề:

---
${combinedMd}
---

Hãy phân tích toàn bộ chuỗi cuộc họp trên và tạo một BẢN TỔNG HỢP MÓC NỐI THÔNG TIN DỰ ÁN hoàn chỉnh bằng tiếng Việt theo định dạng Markdown rõ ràng, súc tích:

# 📊 TỔNG HỢP CHUỖI CUỘC HỌP DỰ ÁN

## 1. 📌 Tóm tắt tiến độ & Diễn biến chính
(Tóm tắt ngắn gọn mạch câu chuyện và sự tiến triển từ buổi đầu đến buổi gần nhất)

## 2. 🎯 Nhật ký Quyết định (Decision Log)
(Liệt kê các quyết định đã được chốt qua các buổi, ghi rõ ngày/buổi nếu có)

## 3. 📋 Kế hoạch & Danh sách việc cần làm (Action Items)
(Bảng hoặc checklist: Ai làm gì? Việc nào đã xong, việc nào còn tồn đọng cần làm tiếp?)

## 4. ⚠️ Các vấn đề cần theo dõi / Blockers
(Những điểm còn tranh luận, vướng mắc chưa giải quyết cho buổi họp tiếp theo)
`;

            let resultText = '';
            if (geminiKey) {
                try {
                    resultText = await this._callGeminiAi(geminiKey, prompt, (statusMsg) => {
                        if (loadingEl) {
                            const p = loadingEl.querySelector('p');
                            if (p) p.textContent = statusMsg;
                        }
                    });
                } catch (geminiErr) {
                    if (openaiKey) {
                        console.warn('[App] Gemini không khả dụng, tự động chuyển sang OpenAI...', geminiErr);
                        resultText = await this._callOpenAi(openaiKey, prompt);
                    } else {
                        throw geminiErr;
                    }
                }
            } else {
                resultText = await this._callOpenAi(openaiKey, prompt);
            }

            this._currentAiDigestText = resultText;
            if (loadingEl) loadingEl.style.display = 'none';
            if (contentEl) {
                contentEl.style.display = 'block';
                contentEl.textContent = resultText;
            }
        } catch (err) {
            console.error('[App] _batchAiDigest failed:', err);
            if (loadingEl) loadingEl.style.display = 'none';
            if (contentEl) {
                contentEl.style.display = 'block';
                contentEl.textContent = t('session.batchAiDigestError', { error: err.message || err });
            }
        }
    }

    async _getGeminiCandidateModels(apiKey) {
        const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
        const cacheKey = 'meet_minder_gemini_models_cache';

        // 1. Kiểm tra cache trong memory
        if (this._geminiDiscoveredModels && (Date.now() - this._geminiModelsCacheTime < CACHE_TTL_MS)) {
            return this._filterAvailableModels(this._geminiDiscoveredModels);
        }

        // 2. Kiểm tra cache trong localStorage
        try {
            const raw = localStorage.getItem(cacheKey);
            if (raw) {
                const parsed = JSON.parse(raw);
                if (parsed.timestamp && (Date.now() - parsed.timestamp < CACHE_TTL_MS) && Array.isArray(parsed.models) && parsed.models.length > 0) {
                    this._geminiDiscoveredModels = parsed.models;
                    this._geminiModelsCacheTime = parsed.timestamp;
                    return this._filterAvailableModels(this._geminiDiscoveredModels);
                }
            }
        } catch (_) {}

        // 3. Tự động truy vấn danh sách model thời gian thực từ Google API
        try {
            console.log('[App] Đang phát hiện tự động các model Gemini từ Google Generative Language API...');
            const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${apiKey}`);
            if (res.ok) {
                const data = await res.json();
                const rawModels = (data.models || [])
                    .filter(m => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
                    .map(m => (m.name || '').replace(/^models\//, ''))
                    .filter(name => {
                        if (!name.startsWith('gemini-')) return false;
                        const lower = name.toLowerCase();
                        return !lower.includes('tts') &&
                               !lower.includes('image') &&
                               !lower.includes('robotics') &&
                               !lower.includes('clip') &&
                               !lower.includes('banana') &&
                               !lower.includes('embedding');
                    });

                // Chấm điểm ưu tiên: Flash model phiên bản cao nhất đứng đầu, kế đến là Pro, sau cùng là preview/exp
                const scoreModel = (name) => {
                    let s = 0;
                    if (name.includes('flash')) s += 100;
                    if (name.includes('pro')) s += 40;
                    if (name.includes('latest')) s += 15;
                    if (name.includes('lite')) s -= 5;
                    if (name.includes('preview') || name.includes('exp')) s -= 10;
                    // Điểm theo version: v4 > v3.8 > v3.7 > v3.6 > v3.5
                    const vMatch = name.match(/gemini-(\d+(?:\.\d+)?)/);
                    if (vMatch) {
                        s += parseFloat(vMatch[1]) * 20;
                    }
                    return s;
                };

                rawModels.sort((a, b) => scoreModel(b) - scoreModel(a));

                // Bổ sung các alias chính thức của Google vào chuỗi nếu chưa có
                if (!rawModels.includes('gemini-flash-latest')) rawModels.push('gemini-flash-latest');
                if (!rawModels.includes('gemini-flash-lite-latest')) rawModels.push('gemini-flash-lite-latest');

                if (rawModels.length > 0) {
                    this._geminiDiscoveredModels = rawModels;
                    this._geminiModelsCacheTime = Date.now();
                    try {
                        localStorage.setItem(cacheKey, JSON.stringify({
                            timestamp: this._geminiModelsCacheTime,
                            models: rawModels,
                        }));
                    } catch (_) {}
                    console.log('[App] Đã tự động phát hiện danh sách model Gemini khả dụng:', rawModels);
                    return this._filterAvailableModels(rawModels);
                }
            }
        } catch (err) {
            console.warn('[App] Không thể tải danh sách model động từ Google, dùng danh sách dự phòng:', err);
        }

        // 4. Danh sách tĩnh dự phòng nếu không kết nối được API discovery
        const fallback = [
            'gemini-3.1-flash-lite',
            'gemini-3.1-flash-lite-preview',
            'gemini-flash-lite-latest',
            'gemini-3.5-flash-lite',
            'gemini-3.8-flash',
            'gemini-3.7-flash',
            'gemini-3.6-flash',
            'gemini-3.5-flash',
            'gemini-flash-latest',
        ];
        return this._filterAvailableModels(fallback);
    }

    _filterAvailableModels(models) {
        if (!this._geminiBlacklistedModels) this._geminiBlacklistedModels = new Set();
        return models.filter(m => !this._geminiBlacklistedModels.has(m));
    }

    async _callGeminiAi(apiKey, promptText, onProgress = null) {
        const candidateModels = await this._getGeminiCandidateModels(apiKey);

        let lastErr = null;
        for (let i = 0; i < candidateModels.length; i++) {
            const model = candidateModels[i];
            const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;

            // Tối đa 2 lần thử cho mỗi model nếu gặp lỗi tạm thời (503/429/5xx)
            const maxAttempts = 2;
            for (let attempt = 1; attempt <= maxAttempts; attempt++) {
                try {
                    if (onProgress) {
                        if (i > 0 || attempt > 1) {
                            onProgress(`Đang gọi ${model}${attempt > 1 ? ` (thử lại lần ${attempt})` : ''}...`);
                        }
                    }

                    const res = await fetch(url, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            contents: [{ parts: [{ text: promptText }] }],
                            generationConfig: {
                                temperature: 0.3,
                                maxOutputTokens: 8192,
                            }
                        })
                    });

                    if (!res.ok) {
                        const errText = await res.text();
                        let parsedMsg = errText;
                        try {
                            const errJson = JSON.parse(errText);
                            parsedMsg = errJson.error?.message || errText;
                        } catch (_) {}

                        lastErr = new Error(`Gemini API error (${res.status}): ${parsedMsg}`);

                        // 404: Model không tồn tại hoặc đã bị Google ngừng phục vụ -> blacklist và chuyển model tiếp theo ngay
                        if (res.status === 404) {
                            console.warn(`[App] Gemini model ${model} không khả dụng (404), thêm vào blacklist và chuyển model tiếp theo...`);
                            if (!this._geminiBlacklistedModels) this._geminiBlacklistedModels = new Set();
                            this._geminiBlacklistedModels.add(model);
                            break;
                        }

                        // 503 (quá tải), 429 (rate limit), hoặc 5xx (lỗi server): thử lại sau 1.5s
                        if (attempt < maxAttempts && (res.status === 503 || res.status === 429 || res.status >= 500)) {
                            console.warn(`[App] Gemini model ${model} trả về ${res.status}. Thử lại sau 1.5s...`);
                            if (onProgress) {
                                onProgress(`${model} quá tải tạm thời (${res.status}), thử lại sau 1.5s...`);
                            }
                            await new Promise(r => setTimeout(r, 1500));
                            continue;
                        }

                        // Nếu đã hết số lần thử của model này: chuyển sang model kế tiếp trong candidateModels
                        console.warn(`[App] Gemini model ${model} thất bại (${res.status}), chuyển sang model tiếp theo...`);
                        break;
                    }

                    const data = await res.json();
                    const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
                    if (text && text.trim()) {
                        return text;
                    } else {
                        throw new Error(`Model ${model} không trả về nội dung văn bản hợp lệ.`);
                    }
                } catch (fetchErr) {
                    lastErr = fetchErr;
                    console.warn(`[App] Lỗi kết nối tới model ${model} (lần ${attempt}):`, fetchErr);
                    if (attempt < maxAttempts) {
                        await new Promise(r => setTimeout(r, 1200));
                        continue;
                    }
                    break;
                }
            }
        }

        throw lastErr || new Error('Tất cả các model Gemini đều không khả dụng vào lúc này.');
    }

    async _callOpenAi(apiKey, promptText) {
        const url = 'https://api.openai.com/v1/chat/completions';
        const res = await fetch(url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${apiKey}`,
            },
            body: JSON.stringify({
                model: 'gpt-4o-mini',
                messages: [{ role: 'user', content: promptText }],
                temperature: 0.3,
            })
        });
        if (!res.ok) {
            const err = await res.text();
            throw new Error(`OpenAI API error (${res.status}): ${err}`);
        }
        const data = await res.json();
        return data.choices?.[0]?.message?.content || 'Không có kết quả trả về từ OpenAI.';
    }

    _getQuickLangName(code) {
        const normalized = String(code || '').toLowerCase().split(/[-_]/)[0];
        if (normalized === 'off' || normalized === 'none') {
            return t('lang.name.none');
        }
        if (normalized === 'auto') {
            return t('lang.name.auto');
        }
        const key = `lang.name.${normalized}`;
        const translated = t(key);
        if (translated && translated !== key) {
            return translated;
        }
        return LANGUAGE_DISPLAY[normalized]?.[1] || code;
    }

    _formatLanguage(code) {
        const normalized = String(code || '').toLowerCase().split(/[-_]/)[0];
        const [flag] = LANGUAGE_DISPLAY[normalized] || ['🌐'];
        const name = this._getQuickLangName(normalized);
        return `<span class="session-language"><span class="session-language-flag">${flag}</span> ${this._esc(name)}</span>`;
    }

    _initSessionViewerTabs() {
        // Tab switching buttons
        const tabMinutes = document.getElementById('tab-btn-minutes');
        const tabNotes = document.getElementById('tab-btn-notes');
        const tabLogs = document.getElementById('tab-btn-logs');

        tabMinutes?.addEventListener('click', () => this._switchSessionTab('minutes'));
        tabNotes?.addEventListener('click', () => this._switchSessionTab('notes'));
        tabLogs?.addEventListener('click', () => this._switchSessionTab('logs'));

        // Minutes Sub-tab buttons
        document.getElementById('subtab-btn-minutes-ja')?.addEventListener('click', () => this._switchMinutesSubtab('ja'));
        document.getElementById('subtab-btn-minutes-vi')?.addEventListener('click', () => this._switchMinutesSubtab('vi'));
        document.getElementById('subtab-btn-minutes-en')?.addEventListener('click', () => this._switchMinutesSubtab('en'));
        const search = document.getElementById('minutes-search-input');
        search?.addEventListener('input', () => this._updateMinutesSearch());
        document.getElementById('minutes-search-prev')?.addEventListener('click', () => this._moveMinutesSearch(-1));
        document.getElementById('minutes-search-next')?.addEventListener('click', () => this._moveMinutesSearch(1));
        document.getElementById('minutes-search-clear')?.addEventListener('click', () => { search.value = ''; clearRenderedSearch(); this._updateMinutesSearch(); search.focus(); });
        search?.addEventListener('keydown', (event) => {
            if (event.key === 'Escape') { event.preventDefault(); search.value = ''; clearRenderedSearch(); this._updateMinutesSearch(); }
            if (event.key === 'Enter') { event.preventDefault(); this._moveMinutesSearch(event.shiftKey ? -1 : 1); }
        });
        document.addEventListener('keydown', (event) => {
            if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'f' || !['minutes', 'notes', 'logs'].includes(this._activeSessionTab)
                || !this._currentViewedSession || [...document.querySelectorAll('.modal-overlay')].some((modal) => modal.getClientRects().length)) return;
            event.preventDefault(); document.getElementById('minutes-search')?.removeAttribute('hidden'); search?.focus(); search?.select();
        });
        document.getElementById('btn-session-edit-langs')?.addEventListener('click', () => this._handleEditSessionLangs());
        document.getElementById('session-transcript-version')?.addEventListener('change', (event) => {
            this._selectedTranscriptVersion = event.currentTarget.value || 'current';
            if (this._currentSessionJson) this._renderSessionLogs(this._currentSessionJson);
        });
        document.getElementById('btn-minutes-edit-save')?.addEventListener('click', () => this._toggleSessionTextEdit('minutes'));
        document.getElementById('btn-notes-edit-save')?.addEventListener('click', () => this._toggleSessionTextEdit('notes'));
        document.getElementById('btn-minutes-cancel-edit')?.addEventListener('click', () => this._discardSessionTextEdit('minutes'));
        document.getElementById('btn-notes-cancel-edit')?.addEventListener('click', () => this._discardSessionTextEdit('notes'));

        // Tab Minutes actions
        document.getElementById('btn-minutes-copy-rich')?.addEventListener('click', () => this._copyRichMeetingMinutes());
        document.getElementById('btn-minutes-copy-md')?.addEventListener('click', async () => {
            if (this._sessionMinutesEditor) {
                const md = this._sessionMinutesEditor.getContent();
                if (md) {
                    await navigator.clipboard.writeText(md);
                    this._showToast(t('session.copyMinutesMdSuccess'), 'success');
                }
            }
        });
        document.getElementById('btn-minutes-regenerate')?.addEventListener('click', async () => {
            const cur = this._currentViewedSession;
            if (!cur || cur.isLegacy) return;
            await this._generateMeetingMinutesForSession(cur.id, this._activeMinutesLang || 'en');
        });
        document.getElementById('btn-minutes-generate-empty')?.addEventListener('click', async () => {
            const cur = this._currentViewedSession;
            if (!cur || cur.isLegacy) return;
            await this._generateMeetingMinutesForSession(cur.id, this._activeMinutesLang || 'en');
        });

        // Tab Notes actions
        document.getElementById('btn-notes-copy-rich')?.addEventListener('click', () => this._copyRichNotes());
        document.getElementById('btn-notes-copy-md')?.addEventListener('click', async () => {
            if (this._sessionNotesEditor) {
                const notes = this._sessionNotesEditor.getContent();
                if (notes) {
                    await navigator.clipboard.writeText(notes);
                    this._showToast(t('session.copyNotesMdSuccess'), 'success');
                }
            }
        });

        // Tab Logs actions
        document.getElementById('btn-logs-copy')?.addEventListener('click', async () => {
            if (this._sessionLogsEditor) {
                const logs = this._sessionLogsEditor.getContent();
                if (logs) {
                    await navigator.clipboard.writeText(logs);
                    this._showToast(t('session.copyDialogueSuccess'), 'success');
                }
            }
        });
    }

    async _switchSessionTab(tab) {
        if (tab === this._activeSessionTab) return true;
        if (!await this._resolveActiveSessionTextEdit()) return false;
        this._activeSessionTab = tab;
        document.getElementById('minutes-search')?.toggleAttribute('hidden', tab === 'minutes' && !Object.values(this._loadedMinutes || {}).some(Boolean));
        document.getElementById('minutes-search')?.toggleAttribute('hidden', tab === 'minutes' && !Object.values(this._loadedMinutes || {}).some(Boolean));
        this._setMinutesAutosaveStatus('');
        this._setNotesAutosaveStatus('');
        const tabs = ['minutes', 'notes', 'logs'];
        tabs.forEach(t => {
            const btn = document.getElementById(`tab-btn-${t}`);
            const panel = document.getElementById(`session-tab-panel-${t}`);
            if (btn) btn.classList.toggle('active', t === tab);
            if (panel) {
                panel.classList.toggle('active', t === tab);
                panel.style.display = (t === tab) ? 'flex' : 'none';
                // Force layout recalculation in WebKit/Tauri after display change
                if (t === tab) panel.getBoundingClientRect();
            }
        });
        return true;
    }

    _updateMinutesSearch() {
        const input = document.getElementById('minutes-search-input');
        const query = input?.value || '';
        this._minutesSearchIndex = 1;
        if (!query) clearRenderedSearch();
        const result = this._activeSessionTab === 'logs'
            ? searchRenderedText(document.getElementById('session-logs-editor-container'), query, 1)
            : (this._activeSessionTab === 'notes' ? this._sessionNotesEditor : this._sessionMinutesEditor)?.setSearchQuery(query, 1) || { count: 0, active: 0 };
        if (result.count && this._activeSessionTab !== 'logs') (this._activeSessionTab === 'notes' ? this._sessionNotesEditor : this._sessionMinutesEditor).revealSearchResult(0);
        const label = document.getElementById('minutes-search-count');
        if (label) label.textContent = query ? (result.count ? `1/${result.count}` : 'No matches') : '';
    }

    _moveMinutesSearch(direction) {
        const input = document.getElementById('minutes-search-input');
        if (!input?.value.trim()) return;
        const result = this._activeSessionTab === 'logs'
            ? searchRenderedText(document.getElementById('session-logs-editor-container'), input.value, 1)
            : (this._activeSessionTab === 'notes' ? this._sessionNotesEditor : this._sessionMinutesEditor)?.getSearchMatches() || { count: 0 };
        if (!result.count) return;
        this._minutesSearchIndex = ((this._minutesSearchIndex || 1) - 1 + direction + result.count) % result.count + 1;
        const active = this._activeSessionTab === 'logs'
            ? searchRenderedText(document.getElementById('session-logs-editor-container'), input.value, this._minutesSearchIndex)
            : (this._activeSessionTab === 'notes' ? this._sessionNotesEditor : this._sessionMinutesEditor).setSearchQuery(input.value, this._minutesSearchIndex);
        if (this._activeSessionTab !== 'logs') (this._activeSessionTab === 'notes' ? this._sessionNotesEditor : this._sessionMinutesEditor).revealSearchResult(active.active - 1);
        document.getElementById('minutes-search-count').textContent = `${active.active}/${active.count}`;
    }

    _setSessionTextEditMode(kind, editing) {
        const isMinutes = kind === 'minutes';
        const editor = isMinutes ? this._sessionMinutesEditor : this._sessionNotesEditor;
        const button = document.getElementById(isMinutes ? 'btn-minutes-edit-save' : 'btn-notes-edit-save');
        const cancelButton = document.getElementById(isMinutes ? 'btn-minutes-cancel-edit' : 'btn-notes-cancel-edit');
        if (isMinutes) this._sessionMinutesEditing = editing;
        else this._sessionNotesEditing = editing;
        editor?.setReadOnly(!editing);
        if (cancelButton) cancelButton.hidden = !editing;
        if (cancelButton) cancelButton.disabled = false;
        if (button) {
            button.textContent = t(editing ? 'textEdit.save' : 'textEdit.edit');
            button.dataset.i18n = editing ? 'textEdit.save' : 'textEdit.edit';
            button.classList.toggle('btn-primary', editing);
            button.classList.toggle('btn-secondary', !editing);
            button.disabled = false;
        }
        if (isMinutes) {
            const regenerate = document.getElementById('btn-minutes-regenerate');
            if (regenerate) regenerate.disabled = editing;
        }
    }

    _isSessionTextEditDirty(kind) {
        const editor = kind === 'minutes' ? this._sessionMinutesEditor : this._sessionNotesEditor;
        const baseline = kind === 'minutes' ? this._sessionMinutesEditBaseline : this._sessionNotesEditBaseline;
        const editing = kind === 'minutes' ? this._sessionMinutesEditing : this._sessionNotesEditing;
        return Boolean(editing && editor && editor.getContent() !== baseline);
    }

    _updateSessionTextEditStatus(kind) {
        const id = kind === 'minutes' ? 'session-minutes-autosave-status' : 'session-notes-autosave-status';
        const status = document.getElementById(id);
        if (!status) return;
        const visible = this._isSessionTextEditDirty(kind);
        status.textContent = visible ? t('textEdit.unsaved') : '';
        status.classList.toggle('is-visible', visible);
    }

    _setSessionTextEditMessage(kind, key) {
        const id = kind === 'minutes' ? 'session-minutes-autosave-status' : 'session-notes-autosave-status';
        const status = document.getElementById(id);
        if (!status) return;
        status.textContent = key ? t(key) : '';
        status.classList.toggle('is-visible', Boolean(key));
    }

    async _toggleSessionTextEdit(kind) {
        const isMinutes = kind === 'minutes';
        const editor = isMinutes ? this._sessionMinutesEditor : this._sessionNotesEditor;
        if (!editor || !this._currentViewedSession || this._currentViewedSession.isLegacy) return false;
        if (isMinutes ? this._sessionMinutesEditing : this._sessionNotesEditing) {
            return this._saveSessionTextEdit(kind);
        }
        if (isMinutes) {
            this._sessionMinutesEditBaseline = editor.getContent();
            this._sessionMinutesEditLang = this._activeMinutesLang || 'en';
        } else {
            this._sessionNotesEditBaseline = editor.getContent();
        }
        this._setSessionTextEditMode(kind, true);
        this._updateSessionTextEditStatus(kind);
        editor.focus();
        return true;
    }

    async _saveSessionTextEdit(kind) {
        const isMinutes = kind === 'minutes';
        const editor = isMinutes ? this._sessionMinutesEditor : this._sessionNotesEditor;
        const current = this._currentViewedSession;
        if (!editor || !current || current.isLegacy) return false;
        if (this._sessionTextEditSaving[kind]) return false;
        this._sessionTextEditSaving[kind] = true;
        const button = document.getElementById(isMinutes ? 'btn-minutes-edit-save' : 'btn-notes-edit-save');
        const cancelButton = document.getElementById(isMinutes ? 'btn-minutes-cancel-edit' : 'btn-notes-cancel-edit');
        const content = editor.getContent();
        if (button) button.disabled = true;
        if (cancelButton) cancelButton.disabled = true;
        this._setSessionTextEditMessage(kind, 'textEdit.saving');
        try {
            if (isMinutes) {
                const lang = this._sessionMinutesEditLang || this._activeMinutesLang || 'en';
                await invoke('update_session_meeting_minutes', { id: current.id, minutes: content, lang });
                this._loadedMinutes ||= {};
                this._loadedMinutes[lang] = content;
                if (this._currentSessionJson?.id === current.id) {
                    this._currentSessionJson[`meeting_minutes_${lang}`] = content;
                    this._currentSessionJson.meeting_minutes = content;
                    this._currentSessionJson.meeting_minutes_lang = lang;
                }
                this._sessionMinutesEditBaseline = content;
                this._updateMinutesBadges();
                await this._exportToObsidian(current.id, this._currentSessionJson?.title || current.id, lang, content, false, 'minutes', true);
            } else {
                await invoke('update_session_notes', { id: current.id, notes: content });
                if (this._currentSessionJson?.id === current.id) this._currentSessionJson.notes = content;
                this._sessionNotesEditBaseline = content;
            }
            this._setSessionTextEditMode(kind, false);
            this._setSessionTextEditMessage(kind, 'textEdit.saved');
            if (isMinutes) this._renderCurrentMinutesSubtab();
            return true;
        } catch (err) {
            if (button) button.disabled = false;
            if (cancelButton) cancelButton.disabled = false;
            this._setSessionTextEditMessage(kind, 'textEdit.saveFailed');
            this._showToast(t(isMinutes ? 'session.minutesSaveError' : 'session.notesSaveError', { error: err }), 'error');
            return false;
        } finally {
            this._sessionTextEditSaving[kind] = false;
        }
    }

    _discardSessionTextEdit(kind) {
        const isMinutes = kind === 'minutes';
        const editor = isMinutes ? this._sessionMinutesEditor : this._sessionNotesEditor;
        const baseline = isMinutes ? this._sessionMinutesEditBaseline : this._sessionNotesEditBaseline;
        if (editor) {
            if (isMinutes) this._suppressMinutesAutosave = true;
            else this._suppressNotesAutosave = true;
            editor.setContent(baseline);
            if (isMinutes) this._suppressMinutesAutosave = false;
            else this._suppressNotesAutosave = false;
        }
        this._setSessionTextEditMode(kind, false);
        this._updateSessionTextEditStatus(kind);
        if (isMinutes) this._renderCurrentMinutesSubtab();
    }

    async _resolveSessionTextEdit(kind) {
        if (this._sessionTextEditSaving[kind]) return false;
        const editing = kind === 'minutes' ? this._sessionMinutesEditing : this._sessionNotesEditing;
        if (!editing) return true;
        if (!this._isSessionTextEditDirty(kind)) {
            this._setSessionTextEditMode(kind, false);
            return true;
        }
        const choice = await this._promptConfirmDelete({
            title: t('textEdit.unsavedTitle'),
            message: t('textEdit.unsavedMessage'),
            confirmText: t('textEdit.save'),
            cancelText: t('textEdit.continue'),
            alternateText: t('textEdit.discard'),
            variant: 'primary',
            icon: '✏️',
        });
        if (choice === true) return this._saveSessionTextEdit(kind);
        if (choice === 'alternate') {
            this._discardSessionTextEdit(kind);
            return true;
        }
        return false;
    }

    async _resolveActiveSessionTextEdit() {
        const kind = this._activeSessionTab === 'notes' ? 'notes'
            : (this._activeSessionTab === 'minutes' ? 'minutes' : null);
        return kind ? this._resolveSessionTextEdit(kind) : true;
    }

    _minutesLangName(lang) {
        return this._getQuickLangName(lang);
    }

    _getMinutesRegenerateButtonMarkup() {
        return `<svg class="session-action-icon minutes-action-icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24"><path d="m12 3-1.5 4.5L6 9l4.5 1.5L12 15l1.5-4.5L18 9l-4.5-1.5L12 3Z"></path><path d="m5 3-.5 1.5L3 5l1.5.5L5 7l.5-1.5L7 5l-1.5-.5L5 3Z"></path><path d="m19 15-.5 1.5L17 17l1.5.5L19 19l.5-1.5L19 15Z"></path></svg><span>${this._esc(t('session.minutesRegenerate'))}</span>`;
    }

    _getRetranscriptButtonMarkup() {
        return `<svg class="session-action-icon retranscript-action-icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24"><path d="M3 12h2l1.5-5 3 10 1.5-5h2l1.5-4 2 8 1.5-4H21"></path></svg><span>${this._esc(t('session.retranscriptBtn'))}</span>`;
    }

    async _switchMinutesSubtab(lang) {
        const nextLang = lang || 'en';
        if (nextLang === this._activeMinutesLang) {
            if (!this._sessionMinutesEditing) this._renderCurrentMinutesSubtab();
            return true;
        }
        if (!await this._resolveSessionTextEdit('minutes')) return false;
        this._activeMinutesLang = nextLang;
        this._setMinutesAutosaveStatus('');
        const subtabs = ['ja', 'vi', 'en'];
        subtabs.forEach(l => {
            const btn = document.getElementById(`subtab-btn-minutes-${l}`);
            if (btn) btn.classList.toggle('active', l === this._activeMinutesLang);
        });

        this._renderCurrentMinutesSubtab();
        return true;
    }

    _renderCurrentMinutesSubtab() {
        const lang = this._activeMinutesLang || 'en';
        const uiLocale = settingsManager.get().app_language;
        const content = (this._loadedMinutes?.[lang] || '').trim();
        const emptyEl = document.getElementById('minutes-empty');
        const loadingEl = document.getElementById('minutes-loading');
        const editorContainer = document.getElementById('session-minutes-editor-container');
        const emptyTitle = document.getElementById('minutes-empty-title');
        const emptyDesc = document.getElementById('minutes-empty-desc');
        const emptyBtn = document.getElementById('btn-minutes-generate-empty');

        if (this._activeMinutesGeneration && this._activeMinutesGeneration.id === this._currentViewedSession?.id && this._activeMinutesGeneration.lang === lang) {
            if (loadingEl) loadingEl.style.display = 'flex';
            if (emptyEl) emptyEl.style.display = 'none';
            if (editorContainer) editorContainer.style.display = 'none';
            const regenBtn = document.getElementById('btn-minutes-regenerate');
            if (regenBtn) {
                regenBtn.disabled = true;
                regenBtn.innerHTML = `<span class="retranscript-spinner-inline"></span> ${this._esc(tForLocale(uiLocale, 'session.minutesGeneratingBtn'))}`;
            }
            return;
        }

        if (loadingEl) loadingEl.style.display = 'none';

        const editButton = document.getElementById('btn-minutes-edit-save');
        if (editButton) editButton.style.display = content && !this._currentViewedSession?.isLegacy ? '' : 'none';
        if (content) {
            if (emptyEl) emptyEl.style.display = 'none';
            if (editorContainer) editorContainer.style.display = '';
            if (this._sessionMinutesEditor) {
                if (this._sessionMinutesEditor.getContent() !== content) {
                    this._suppressMinutesAutosave = true;
                    this._sessionMinutesEditor.setContent(content);
                    this._suppressMinutesAutosave = false;
                }
                this._sessionMinutesEditor.setReadOnly(!this._sessionMinutesEditing);
            }
        } else {
            if (emptyEl) emptyEl.style.display = 'flex';
            if (editorContainer) editorContainer.style.display = 'none';
            if (emptyTitle) emptyTitle.textContent = tForLocale(uiLocale, 'session.minutesEmptyTitle');
            if (emptyDesc) emptyDesc.textContent = tForLocale(uiLocale, 'session.minutesEmptyDesc');
            if (emptyBtn) emptyBtn.textContent = tForLocale(uiLocale, 'session.minutesGenerateEmpty');
            if (this._sessionMinutesEditor) {
                if (this._sessionMinutesEditor.getContent()) {
                    this._suppressMinutesAutosave = true;
                    this._sessionMinutesEditor.setContent('');
                    this._suppressMinutesAutosave = false;
                }
                this._sessionMinutesEditor.setReadOnly(true);
            }
        }
    }

    _updateMinutesBadges() {
        const hasJa = !!(this._loadedMinutes && this._loadedMinutes.ja && this._loadedMinutes.ja.trim());
        const hasVi = !!(this._loadedMinutes && this._loadedMinutes.vi && this._loadedMinutes.vi.trim());
        const hasEn = !!(this._loadedMinutes && this._loadedMinutes.en && this._loadedMinutes.en.trim());

        const badgeJa = document.getElementById('subtab-badge-minutes-ja');
        if (badgeJa) badgeJa.style.display = hasJa ? 'inline-block' : 'none';

        const badgeVi = document.getElementById('subtab-badge-minutes-vi');
        if (badgeVi) badgeVi.style.display = hasVi ? 'inline-block' : 'none';

        const badgeEn = document.getElementById('subtab-badge-minutes-en');
        if (badgeEn) badgeEn.style.display = hasEn ? 'inline-block' : 'none';

        const badgeMain = document.getElementById('tab-badge-minutes');
        if (badgeMain) badgeMain.style.display = (hasJa || hasVi || hasEn) ? 'inline-block' : 'none';
    }

    _ensureSessionViewerEditorsMounted() {
        const minCont = document.getElementById('session-minutes-editor-container');
        if (!this._sessionMinutesEditor && minCont) {
            this._sessionMinutesEditor = new NotesEditor();
            this._sessionMinutesEditor.mount(minCont, {
                initialContent: '',
                readOnly: true,
                placeholderText: t('session.minutesPlaceholder'),
                onChange: () => this._updateSessionTextEditStatus('minutes'),
                onSave: () => this._sessionMinutesEditing ? this._saveSessionTextEdit('minutes') : false,
                onCancel: () => this._sessionMinutesEditing ? this._resolveSessionTextEdit('minutes') : false,
            });
        }

        const notesCont = document.getElementById('session-notes-editor-container');
        if (!this._sessionNotesEditor && notesCont) {
            this._sessionNotesEditor = new NotesEditor();
            this._sessionNotesEditor.mount(notesCont, {
                initialContent: '',
                imageAssets: [],
                readOnly: true,
                placeholderText: t('session.notesPlaceholder'),
                onChange: () => this._updateSessionTextEditStatus('notes'),
                onSave: () => this._sessionNotesEditing ? this._saveSessionTextEdit('notes') : false,
                onCancel: () => this._sessionNotesEditing ? this._resolveSessionTextEdit('notes') : false,
            });
        }

        // Logs are rendered as the same single/dual transcript layout as Live,
        // rather than as a Markdown editor.
    }

    _formatTranscriptFromChunks(chunks) {
        const srcLines = [];
        const tgtLines = [];
        for (const chunk of (chunks || [])) {
            for (const seg of (chunk.segments || [])) {
                const ts = seg.ts ? `[${seg.ts}] ` : '';
                const spk = seg.speaker ? `(Speaker ${seg.speaker}) ` : '';
                const src = (seg.src || '').trim();
                const tgt = (seg.tgt || '').trim();
                if (src) srcLines.push(`${ts}${spk}${src}`);
                if (tgt) tgtLines.push(`${ts}${spk}${tgt}`);
            }
        }

        const lines = [];
        if (tgtLines.length > 0) {
            lines.push('## 🗣️ Bản gốc (Original)');
            lines.push('');
            lines.push(srcLines.length > 0 ? srcLines.join('\n') : '*(Không có nội dung bản gốc)*');
            lines.push('');
            lines.push('---');
            lines.push('');
            lines.push('## 🌐 Bản dịch (Translation)');
            lines.push('');
            lines.push(tgtLines.join('\n'));
        } else {
            lines.push('## 🗣️ Lịch sử thoại cuộc họp');
            lines.push('');
            lines.push(srcLines.length > 0 ? srcLines.join('\n') : '*(Không có nội dung ghi âm)*');
        }

        return lines.join('\n');
    }

    _sessionHasTranslation(json) {
        return !!json?.target_lang && json.target_lang !== 'none' && json.target_lang !== 'off'
            && (json.chunks || []).some(chunk => (chunk.segments || []).some(segment => (segment.tgt || '').trim()));
    }

    _updateRetranscriptStatus(json) {
        const btn = document.getElementById('btn-session-retranscript');
        const status = document.getElementById('session-retranscript-status');
        if (!status) return;
        status.classList.remove('is-error');
        status.title = '';

        // Nếu cuộc họp này ĐANG trong tiến trình Re-transcript
        if (this._activeRetranscribe && this._activeRetranscribe.id === json?.id) {
            if (btn) {
                btn.disabled = true;
                btn.innerHTML = `<span class="retranscript-spinner-inline"></span> ${t('retranscript.progress.inlineBtn')}`;
            }
            status.textContent = t('retranscript.progress.runningStatus', {
                text: this._activeRetranscribe.text || t('retranscript.floating.processing'),
                percent: this._activeRetranscribe.percent || 15
            });
            status.style.display = '';
            status.classList.add('is-running');
            return;
        }

        const queuedIndex = (this._retranscriptQueue || []).findIndex((item) => item.id === json?.id);
        if (queuedIndex >= 0) {
            if (btn) {
                btn.disabled = true;
                btn.innerHTML = `<span class="retranscript-spinner-inline"></span> ${this._esc(t('retranscript.queue.waitingBtn'))}`;
            }
            status.textContent = t('retranscript.queue.position', { position: queuedIndex + 1 });
            status.style.display = '';
            status.classList.remove('is-running');
            return;
        }

        if (btn) {
            btn.disabled = false;
            btn.innerHTML = this._getRetranscriptButtonMarkup();
        }
        status.classList.remove('is-running');

        if (json?.transcript_status === 'failed') {
            const hasSavedTranscript = (json.chunks || []).some(chunk => (chunk.segments || []).length > 0);
            status.textContent = t(hasSavedTranscript
                ? 'session.transcriptLastAttemptFailedWithTranscript'
                : 'session.transcriptLastAttemptFailedWithoutTranscript');
            status.title = json.transcript_error || status.textContent;
            status.classList.add('is-error');
            status.style.display = '';
            return;
        }

        if (!json?.retranscribed_at) {
            status.textContent = '';
            status.style.display = 'none';
            return;
        }
        const date = new Date(json.retranscribed_at);
        let formatted = '';
        if (Number.isNaN(date.getTime())) {
            formatted = json.retranscribed_at;
        } else {
            formatted = formatDateTime(date);
        }
        status.textContent = t('session.retranscribedAt', { date: formatted });
        status.style.display = '';
    }

    _renderSessionLogs(json, { preserveScroll = false } = {}) {
        const container = document.getElementById('session-logs-editor-container');
        if (!container) return;

        const transcriptHistory = Array.isArray(json?.transcript_history) ? json.transcript_history : [];
        const historyControl = document.getElementById('session-transcript-history-control');
        const historySelect = document.getElementById('session-transcript-version');
        if (historyControl && historySelect) {
            if (transcriptHistory.length) {
                const formatVersionDate = (timestamp) => {
                    if (!timestamp) return '—';
                    const parsed = new Date(timestamp);
                    return Number.isNaN(parsed.getTime()) ? timestamp : formatDateTime(parsed);
                };
                const formatEngine = (engine) => ({
                    gemini: 'Gemini Live',
                    'gemini-live-translate': 'Gemini Live Translate',
                    gemini_live_translate: 'Gemini Live Translate',
                    gemini_transcribe: 'Gemini Transcribe',
                    openai: 'OpenAI',
                    qwen: 'Qwen',
                    soniox: 'Soniox',
                    local: 'Local MLX',
                    mlx: 'Local MLX',
                }[engine] || String(engine || '—').replace(/[-_]/g, ' '));
                const currentTimestamp = json.retranscribed_at || json.ended_at || json.created_at;
                const currentEngine = json.chunks?.[0]?.engine || json.engine;
                const options = [{
                    key: 'current',
                    label: t('session.transcriptVersionCurrent', {
                        date: formatVersionDate(currentTimestamp),
                        engine: formatEngine(currentEngine),
                    }),
                }];
                for (let index = transcriptHistory.length - 1; index >= 0; index--) {
                    const version = transcriptHistory[index];
                    options.push({
                        key: `history:${index}`,
                        label: t('session.transcriptVersionPrevious', {
                            date: formatVersionDate(version.transcribed_at),
                            engine: formatEngine(version.engine),
                        }),
                    });
                }
                if (!options.some(option => option.key === this._selectedTranscriptVersion)) {
                    this._selectedTranscriptVersion = 'current';
                }
                historySelect.innerHTML = options.map(option =>
                    `<option value="${this._escAttr(option.key)}">${this._esc(option.label)}</option>`
                ).join('');
                historySelect.value = this._selectedTranscriptVersion;
                historyControl.style.display = 'flex';
            } else {
                this._selectedTranscriptVersion = 'current';
                historySelect.innerHTML = '';
                historyControl.style.display = 'none';
            }
        }

        let displayedJson = json;
        const selectedHistoryMatch = String(this._selectedTranscriptVersion || 'current').match(/^history:(\d+)$/);
        if (selectedHistoryMatch) {
            const version = transcriptHistory[Number(selectedHistoryMatch[1])];
            if (version) {
                displayedJson = {
                    ...json,
                    chunks: version.chunks || [],
                    engine: version.engine || json.engine,
                    source_lang: version.source_lang || json.source_lang,
                    target_lang: version.target_lang || json.target_lang,
                    retranscribed_at: version.transcribed_at || json.retranscribed_at,
                };
            }
        }
        json = displayedJson;

        const scrollProgress = new Map();
        if (preserveScroll) {
            container.querySelectorAll('.session-log-scroll, [data-log-panel="timeline"]').forEach((panel) => {
                const key = panel.matches('.session-log-scroll')
                    ? (panel.closest('[data-log-panel]')?.dataset.logPanel || 'single')
                    : 'timeline';
                const maxScroll = Math.max(0, panel.scrollHeight - panel.clientHeight);
                scrollProgress.set(key, maxScroll > 0 ? panel.scrollTop / maxScroll : 0);
            });
        }
        const restoreScrollProgress = () => {
            for (const [key, progress] of scrollProgress) {
                const panel = key === 'single'
                    ? container.querySelector('.session-log-scroll')
                    : container.querySelector(`[data-log-panel="${key}"]${key === 'timeline' ? '' : ' .session-log-scroll'}`);
                if (panel) panel.scrollTop = progress * Math.max(0, panel.scrollHeight - panel.clientHeight);
            }
        };

        const hasTranslation = this._sessionHasTranslation(json);
        const segments = (json?.chunks || []).flatMap(chunk => chunk.segments || [])
            .filter(segment => (segment.src || '').trim() || (hasTranslation && (segment.tgt || '').trim()));
        const sourceName = this._getQuickLangName(json?.source_lang || 'auto');
        const targetName = this._getQuickLangName(json?.target_lang || '');
        const esc = (value) => this._esc(value || '');
        const copyButton = (kind, title, extraClass = '') => `<button type="button" class="panel-copy-btn ${extraClass}" data-copy-session-log="${kind}" title="${title}"><svg class="icon-copy-svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg></button>`;
        const singleRow = (segment, index, text) => `<div class="session-log-line" data-segment-index="${index}"><span class="session-log-time">${esc(segment.ts || '')}</span><span>${esc(text)}</span></div>`;
        const dualRow = (index, text) => `<div class="session-log-line session-log-dual-line" data-segment-index="${index}">${esc(text)}</div>`;
        const timelineRow = (index, segment) => `<button type="button" class="session-log-timeline-row" data-segment-index="${index}" title="${this._escAttr(t('session.timelineRowTooltip'))}">${esc(segment.ts || '--:--')}</button>`;

        if (!segments.length) {
            container.innerHTML = `<div class="session-logs-empty">${this._esc(t('session.logsEmpty'))}</div>`;
            return;
        }

        const jumpBottomButton = `<button type="button" class="live-jump-bottom-btn session-log-scroll-bottom" aria-label="${this._escAttr(t('session.scrollBottomTooltip'))}" title="${this._escAttr(t('session.scrollBottomTooltip'))}"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="4" x2="12" y2="19"></line><polyline points="19 13 12 20 5 13"></polyline></svg><span>${this._esc(t('session.latest'))}</span></button>`;
        const jumpTopButton = `<button type="button" class="live-jump-bottom-btn session-log-scroll-top" aria-label="${this._escAttr(t('session.scrollTopTooltip'))}" title="${this._escAttr(t('session.scrollTopTooltip'))}"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="20" x2="12" y2="5"></line><polyline points="5 11 12 4 19 11"></polyline></svg><span>${this._esc(t('session.start'))}</span></button>`;

        if (!hasTranslation) {
            container.innerHTML = `<div class="session-logs-live session-logs-single"><section class="session-log-column"><header class="panel-column-header"><span class="panel-header-title">📝 ${esc(sourceName)}</span>${copyButton('source', this._escAttr(t('session.copySourceTooltip')), 'btn-copy-source')}</header><div class="session-log-scroll">${segments.map((segment, index) => singleRow(segment, index, segment.src)).join('')}</div></section>${jumpTopButton}${jumpBottomButton}</div>`;
            const singleScroll = container.querySelector('.session-log-scroll');
            const scrollBottom = container.querySelector('.session-log-scroll-bottom');
            const scrollTop = container.querySelector('.session-log-scroll-top');
            restoreScrollProgress();
            const updateScrollButton = () => {
                if (!singleScroll) return;
                const isAwayFromBottom = singleScroll.scrollHeight - singleScroll.scrollTop - singleScroll.clientHeight > 120;
                scrollBottom?.classList.toggle('is-visible', isAwayFromBottom);
                scrollTop?.classList.toggle('is-visible', singleScroll.scrollTop > 120);
            };
            singleScroll?.addEventListener('scroll', updateScrollButton, { passive: true });
            scrollBottom?.addEventListener('click', () => {
                singleScroll?.scrollTo({ top: singleScroll.scrollHeight, behavior: 'smooth' });
            });
            scrollTop?.addEventListener('click', () => {
                singleScroll?.scrollTo({ top: 0, behavior: 'smooth' });
            });
            this._bindSessionLogCopy(container, segments, false);
            updateScrollButton();
            return;
        }

        container.innerHTML = `<div class="session-logs-live session-logs-dual">
            <section class="session-log-column" data-log-panel="source"><header class="panel-column-header"><span class="panel-header-title">📝 ${esc(sourceName)}</span>${copyButton('source', this._escAttr(t('session.copySourceTooltip')), 'btn-copy-source')}</header><div class="session-log-scroll">${segments.map((segment, index) => dualRow(index, segment.src)).join('')}</div></section>
            <div class="session-log-timeline-wrap">
              <header class="panel-column-header panel-time-header"><span class="panel-header-title">${this._esc(t('transcript.timeline'))}</span></header>
              <div class="session-log-timeline" data-log-panel="timeline">${segments.map((segment, index) => timelineRow(index, segment)).join('')}</div>
            </div>
            <section class="session-log-column" data-log-panel="translation"><header class="panel-column-header"><span class="panel-header-title">🌐 ${esc(targetName)}</span>${copyButton('translation', this._escAttr(t('session.copyTranslationTooltip')), 'btn-copy-translation')}</header><div class="session-log-scroll">${segments.map((segment, index) => dualRow(index, segment.tgt || '—')).join('')}</div></section>
            ${jumpTopButton}
            ${jumpBottomButton}
        </div>`;

        const sourceScroll = container.querySelector('[data-log-panel="source"] .session-log-scroll');
        const targetScroll = container.querySelector('[data-log-panel="translation"] .session-log-scroll');
        const timeline = container.querySelector('[data-log-panel="timeline"]');
        const scrollBottom = container.querySelector('.session-log-scroll-bottom');
        const scrollTop = container.querySelector('.session-log-scroll-top');
        const logPanels = [sourceScroll, timeline, targetScroll].filter(Boolean);
        restoreScrollProgress();
        let scrollSyncFrame = 0;
        let scrollSyncSource = null;
        let scrollSyncTimer = 0;
        const programmaticScrollTimers = new Map();
        const markProgrammaticScroll = (panel, duration = 180) => {
            const previousTimer = programmaticScrollTimers.get(panel);
            if (previousTimer) clearTimeout(previousTimer);
            programmaticScrollTimers.set(panel, setTimeout(() => {
                programmaticScrollTimers.delete(panel);
            }, duration));
        };
        const markUserScrollSource = (panel) => {
            const programmaticTimer = programmaticScrollTimers.get(panel);
            if (programmaticTimer) clearTimeout(programmaticTimer);
            programmaticScrollTimers.delete(panel);
            scrollSyncSource = panel;
            clearTimeout(scrollSyncTimer);
            scrollSyncTimer = setTimeout(() => {
                scrollSyncSource = null;
                scrollSyncTimer = 0;
            }, 180);
        };
        const syncLogPanelScroll = (sourcePanel) => {
            const sourceMax = Math.max(0, sourcePanel.scrollHeight - sourcePanel.clientHeight);
            const progress = sourceMax > 0 ? sourcePanel.scrollTop / sourceMax : 0;

            logPanels.forEach(targetPanel => {
                if (targetPanel === sourcePanel) return;
                const targetMax = Math.max(0, targetPanel.scrollHeight - targetPanel.clientHeight);
                const targetTop = progress * targetMax;
                if (Math.abs(targetPanel.scrollTop - targetTop) > 1) {
                    markProgrammaticScroll(targetPanel);
                    targetPanel.scrollTop = targetTop;
                }
            });
        };
        logPanels.forEach(panel => {
            panel.addEventListener('wheel', () => markUserScrollSource(panel), { passive: true });
            panel.addEventListener('touchstart', () => markUserScrollSource(panel), { passive: true });
            panel.addEventListener('pointerdown', (event) => {
                // Clicking a timeline row already moves every pane to that row.
                if (panel === timeline && event.target.closest('[data-segment-index]')) return;
                markUserScrollSource(panel);
            }, { passive: true });
            panel.addEventListener('keydown', (event) => {
                if (['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End', ' '].includes(event.key)) {
                    markUserScrollSource(panel);
                }
            });
            panel.addEventListener('scroll', () => {
                // Native scrollbar drags may not emit pointerdown on every
                // platform, so accept untagged scroll events as user input.
                // Writes made by syncLogPanelScroll are tagged and ignored.
                if (programmaticScrollTimers.has(panel)) return;
                scrollSyncSource = panel;
                clearTimeout(scrollSyncTimer);
                scrollSyncTimer = setTimeout(() => {
                    scrollSyncSource = null;
                    scrollSyncTimer = 0;
                }, 180);
                if (scrollSyncFrame) return;
                scrollSyncFrame = requestAnimationFrame(() => {
                    const sourcePanel = scrollSyncSource;
                    scrollSyncFrame = 0;
                    if (sourcePanel) syncLogPanelScroll(sourcePanel);
                });
            }, { passive: true });
        });
        const scrollToSegment = (index) => {
            const selector = `[data-segment-index="${index}"]`;
            const sourceLine = sourceScroll?.querySelector(selector);
            const targetLine = targetScroll?.querySelector(selector);
            const timeLine = timeline?.querySelector(selector);
            [sourceScroll, targetScroll, timeline].forEach(panel => panel && markProgrammaticScroll(panel, 800));
            [sourceLine, targetLine, timeLine].forEach(line => line?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
            container.querySelectorAll('.session-log-line-active, .session-log-timeline-active').forEach(line => {
                line.classList.remove('session-log-line-active', 'session-log-timeline-active');
            });
            sourceLine?.classList.add('session-log-line-active');
            targetLine?.classList.add('session-log-line-active');
            timeLine?.classList.add('session-log-timeline-active');
            setTimeout(() => {
                sourceLine?.classList.remove('session-log-line-active');
                targetLine?.classList.remove('session-log-line-active');
                timeLine?.classList.remove('session-log-timeline-active');
            }, 2500);
        };
        timeline?.addEventListener('click', (event) => {
            const item = event.target.closest('[data-segment-index]');
            if (item) scrollToSegment(item.dataset.segmentIndex);
        });
        const updateScrollButton = () => {
            if (!scrollBottom && !scrollTop) return;
            const ref = timeline || sourceScroll;
            if (!ref) return;
            const isAwayFromBottom = ref.scrollHeight - ref.scrollTop - ref.clientHeight > 120;
            scrollBottom?.classList.toggle('is-visible', isAwayFromBottom);
            scrollTop?.classList.toggle('is-visible', ref.scrollTop > 120);
        };
        logPanels.forEach(panel => {
            panel?.addEventListener('scroll', updateScrollButton, { passive: true });
        });
        scrollBottom?.addEventListener('click', () => {
            [sourceScroll, timeline, targetScroll].forEach(panel => {
                if (!panel) return;
                markProgrammaticScroll(panel, 800);
                panel.scrollTo({ top: panel.scrollHeight, behavior: 'smooth' });
            });
        });
        scrollTop?.addEventListener('click', () => {
            [sourceScroll, timeline, targetScroll].forEach(panel => {
                if (!panel) return;
                markProgrammaticScroll(panel, 800);
                panel.scrollTo({ top: 0, behavior: 'smooth' });
            });
        });
        this._bindSessionLogCopy(container, segments, true);
        updateScrollButton();
    }

    _bindSessionLogCopy(container, segments, hasTranslation) {
        container.querySelectorAll('[data-copy-session-log]').forEach(button => button.addEventListener('click', async () => {
            const isTranslation = button.dataset.copySessionLog === 'translation';
            const text = segments.map(segment => (isTranslation ? segment.tgt : segment.src) || '').filter(Boolean).join('\n');
            if (!text) {
                this._showToast(isTranslation ? t('session.noTranslationToCopy') : t('session.noOriginalToCopy'), 'info');
                return;
            }
            try {
                await navigator.clipboard.writeText(text);
                this._showToast(isTranslation ? t('session.translationCopied') : t('session.originalCopied'), 'success');
                const orig = button.innerHTML;
                button.innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#85e0a3" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>`;
                setTimeout(() => { if (button) button.innerHTML = orig; }, 1500);
            } catch (err) {
                this._showToast(t('session.copyFailed', { error: err }), 'error');
            }
        }));
    }

    async _retranscribeCurrentSession() {
        const cur = this._currentViewedSession;
        if (cur) await this._retranscribeSession(cur.id, cur.isLegacy);
    }

    // Sửa cặp ngôn ngữ nguồn → đích của Logs đang xem.
    // Chỉ đổi metadata (giữ nguyên segments), sau đó tự tạo lại Minutes
    // cho các ngôn ngữ trong bộ Nhật/Việt/Anh. Ngôn ngữ ngoài bộ 3 cứ để đó.
    // Dùng modal riêng vì window.prompt() không hoạt động trong Tauri webview.
    _promptSessionLangs(curSrc, curTgt) {
        return new Promise((resolve) => {
            const modal = document.getElementById('modal-edit-session-langs');
            const selectSrc = document.getElementById('select-edit-session-source-lang');
            const selectTgt = document.getElementById('select-edit-session-target-lang');
            const currentEl = document.getElementById('edit-session-langs-current');
            const saveBtn = document.getElementById('btn-save-edit-session-langs');
            const cancelBtn = document.getElementById('btn-cancel-edit-session-langs');
            const closeBtn = document.getElementById('btn-close-edit-session-langs');
            if (!modal || !selectSrc || !selectTgt) {
                resolve(null);
                return;
            }

            const validSrc = ['ja', 'vi', 'en'];
            const validTgt = ['ja', 'vi', 'en', 'none'];
            selectSrc.value = validSrc.includes(curSrc) ? curSrc : 'ja';
            selectTgt.value = validTgt.includes(curTgt) ? curTgt : 'vi';
            if (currentEl) {
                const srcLabel = this._getQuickLangName(curSrc);
                const tgtLabel = this._getQuickLangName(curTgt);
                currentEl.textContent = t('modal.sessionLangs.current', { src: srcLabel, tgt: tgtLabel });
            }

            const cleanup = () => {
                modal.style.display = 'none';
                saveBtn?.removeEventListener('click', onSave);
                cancelBtn?.removeEventListener('click', onCancel);
                closeBtn?.removeEventListener('click', onCancel);
                modal.removeEventListener('click', onBackdrop);
                window.removeEventListener('keydown', onKeyDown);
            };
            const onSave = () => {
                const src = selectSrc.value;
                const tgt = selectTgt.value;
                cleanup();
                resolve({ src, tgt });
            };
            const onCancel = () => {
                cleanup();
                resolve(null);
            };
            const onBackdrop = (e) => {
                if (e.target === modal) onCancel();
            };
            const onKeyDown = (e) => {
                if (e.key === 'Escape') {
                    e.preventDefault();
                    onCancel();
                } else if (e.key === 'Enter') {
                    e.preventDefault();
                    onSave();
                }
            };

            saveBtn?.addEventListener('click', onSave);
            cancelBtn?.addEventListener('click', onCancel);
            closeBtn?.addEventListener('click', onCancel);
            modal.addEventListener('click', onBackdrop);
            window.addEventListener('keydown', onKeyDown);
            modal.style.display = 'flex';
        });
    }

    async _handleEditSessionLangs() {
        const cur = this._currentViewedSession;
        if (!cur || cur.isLegacy) {
            this._showToast(t('modal.sessionLangs.legacyNotSupported'), 'info');
            return;
        }
        const json = this._currentSessionJson;
        if (!json) return;
        const curSrc = (json.source_lang || 'ja').toLowerCase();
        const curTgt = (json.target_lang || 'vi').toLowerCase();

        const picked = await this._promptSessionLangs(curSrc, curTgt);
        if (!picked) return;
        const { src, tgt } = picked;
        if (src === curSrc && tgt === curTgt) {
            this._showToast(t('modal.sessionLangs.unchanged'), 'info');
            return;
        }

        const btn = document.getElementById('btn-session-edit-langs');
        const origBtn = btn ? btn.innerHTML : '';
        if (btn) {
            btn.disabled = true;
            btn.innerHTML = `<span class="retranscript-spinner-inline"></span> ${this._esc(t('common.processing'))}`;
        }
        try {
            // Chạy Re-transcript từ file ghi âm theo cặp ngôn ngữ mới.
            // Backend transcript/dịch theo cặp mới và lưu ngôn ngữ + segments + Minutes
            // trong một lần — hủy/lỗi giữa chừng thì dữ liệu cũ còn nguyên.
            await this._retranscribeSession(cur.id, cur.isLegacy, {
                sourceLang: src,
                targetLang: tgt,
                customTitle: t('modal.sessionLangs.customTitle'),
            });
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.innerHTML = origBtn;
            }
        }
    }

    _getSessionLogsPlainText(json) {
        const lines = [];
        for (const chunk of (json?.chunks || [])) {
            for (const segment of (chunk.segments || [])) {
                const time = segment.ts ? `[${segment.ts}] ` : '';
                if ((segment.src || '').trim()) lines.push(`${time}${segment.src.trim()}`);
                if (this._sessionHasTranslation(json) && (segment.tgt || '').trim()) lines.push(`${time}${segment.tgt.trim()}`);
            }
        }
        return lines.join('\n');
    }

    _setRetranscriptProgress(stage, text, percent, customTitle = null) {
        this._updateRetranscriptEngineLabels();
        const modal = document.getElementById('retranscript-progress-modal');
        const modalCard = modal?.querySelector('.retranscript-progress-card');
        const floatingBar = document.getElementById('retranscript-floating-bar');
        const progressText = document.getElementById('retranscript-progress-text');
        const status = document.getElementById('retranscript-progress-status');
        const fill = document.getElementById('retranscript-progress-fill');
        const pct = document.getElementById('retranscript-progress-pct');
        const errorCopy = document.getElementById('btn-copy-retranscript-error');
        const modalSpinner = modal?.querySelector('.retranscript-spinner');
        const modalCancel = document.getElementById('btn-retranscript-cancel');
        const modalAbort = document.getElementById('btn-retranscript-abort');
        const modalRunBg = document.getElementById('btn-retranscript-run-bg');

        const floatingSpinner = document.getElementById('retranscript-floating-spinner');
        const floatingCheck = document.getElementById('retranscript-floating-check');
        const floatingTitle = document.getElementById('retranscript-floating-title');
        const floatingStatus = document.getElementById('retranscript-floating-status');
        const floatingFill = document.getElementById('retranscript-floating-progress-fill');
        const floatingPct = document.getElementById('retranscript-floating-pct');
        const floatingExpand = document.getElementById('btn-retranscript-expand');
        const floatingCancel = document.getElementById('btn-retranscript-floating-cancel');

        modalCard?.classList.remove('is-error');
        modalSpinner?.style.removeProperty('display');
        status?.classList.remove('is-error');
        if (errorCopy) errorCopy.style.display = 'none';
        if (modalCancel) {
            modalCancel.title = t('common.close');
            modalCancel.textContent = '✕';
        }
        if (modalAbort) {
            modalAbort.style.display = '';
            modalAbort.title = t('retranscript.modal.cancelTooltip');
            modalAbort.textContent = `✕ ${t('common.cancel')}`;
        }
        if (modalRunBg) {
            modalRunBg.style.display = '';
            modalRunBg.title = t('retranscript.modal.runBgTooltip');
            modalRunBg.textContent = `⬇ ${t('retranscript.modal.runBg')}`;
        }

        if (this._activeRetranscribe) {
            this._activeRetranscribe.stage = stage;
            this._activeRetranscribe.text = text;
            this._activeRetranscribe.percent = percent;
            if (customTitle) this._activeRetranscribe.customTitle = customTitle;
        }

        // Đồng bộ trực tiếp vào Log Details nếu người dùng đang mở xem phiên này
        if (this._currentViewedSession?.id === this._activeRetranscribe?.id) {
            const retranscriptBtn = document.getElementById('btn-session-retranscript');
            const sessionStatus = document.getElementById('session-retranscript-status');
            if (retranscriptBtn) {
                retranscriptBtn.disabled = true;
                retranscriptBtn.innerHTML = `<span class="retranscript-spinner-inline"></span> ${this._esc(t('retranscript.progress.inlineBtn'))}`;
            }
            if (sessionStatus) {
                sessionStatus.textContent = t('retranscript.progress.runningStatus', { text, percent });
                sessionStatus.style.display = '';
                sessionStatus.classList.add('is-running');
            }
        }

        if (this._activeRetranscribe?.isMinimized) {
            if (floatingBar) floatingBar.style.display = 'flex';
            if (modal) modal.style.display = 'none';
        } else {
            if (modal) modal.style.display = 'flex';
            if (floatingBar) floatingBar.style.display = 'none';
        }
        this._updateFloatingBarsPosition();

        const currentTitle = customTitle || this._activeRetranscribe?.customTitle || (this._activeRetranscribe?.isImport ? t('retranscript.floating.importTitle') : t('retranscript.floating.title'));
        if (floatingBar) floatingBar.classList.remove('is-completed');
        if (floatingSpinner) floatingSpinner.style.display = '';
        if (floatingCheck) floatingCheck.style.display = 'none';
        if (floatingTitle) floatingTitle.textContent = currentTitle;
        const modalTitle = document.getElementById('retranscript-progress-title');
        if (modalTitle) modalTitle.textContent = this._activeRetranscribe?.isImport ? t('retranscript.modal.importing') : t('retranscript.modal.title');
        if (floatingExpand) floatingExpand.style.display = '';
        if (floatingCancel) {
            floatingCancel.title = t('common.close');
            floatingCancel.textContent = '✕';
        }

        if (progressText) progressText.textContent = text;
        if (status) status.textContent = text;
        this._retranscriptFailureOpen = false;
        if (fill) fill.style.width = `${percent}%`;
        if (pct) pct.textContent = `${percent}%`;

        if (floatingStatus) floatingStatus.textContent = text;
        if (floatingFill) floatingFill.style.width = `${percent}%`;
        if (floatingPct) floatingPct.textContent = `${percent}%`;

        const activeId = this._activeRetranscribe?.id;
        if (activeId) {
            this.notificationCenter?.upsert(`retranscript:${activeId}`, {
                kind: 'retranscript',
                status: 'running',
                title: currentTitle || t('notif.retranscript.runningTitle'),
                detail: text,
                progress: percent,
                unread: false,
                actionLabel: t('notif.action.viewDetails'),
                actionPayload: { type: 'expand_retranscript' },
                onAction: () => this._expandRetranscript(),
            });
        }

        const order = ['upload', 'transcribe', 'save', 'minutes'];
        document.querySelectorAll('[data-retranscript-step]').forEach(step => {
            const index = order.indexOf(step.dataset.retranscriptStep);
            const activeIndex = order.indexOf(stage);
            step.classList.toggle('active', index === activeIndex);
            step.classList.toggle('done', index < activeIndex);
            step.classList.remove('error');
            const icon = step.querySelector('.step-icon');
            if (icon) icon.textContent = index < activeIndex ? '✓' : (index === activeIndex ? '⏳' : '○');
        });
    }

    _showRetranscriptFailed(error, isImport = false, failedStage = 'transcribe') {
        const modal = document.getElementById('retranscript-progress-modal');
        const modalCard = modal?.querySelector('.retranscript-progress-card');
        const modalSpinner = modal?.querySelector('.retranscript-spinner');
        const modalTitle = document.getElementById('retranscript-progress-title');
        const progressText = document.getElementById('retranscript-progress-text');
        const status = document.getElementById('retranscript-progress-status');
        const fill = document.getElementById('retranscript-progress-fill');
        const pct = document.getElementById('retranscript-progress-pct');
        const errorCopy = document.getElementById('btn-copy-retranscript-error');
        const modalCancel = document.getElementById('btn-retranscript-cancel');
        const modalAbort = document.getElementById('btn-retranscript-abort');
        const modalRunBg = document.getElementById('btn-retranscript-run-bg');
        const floatingBar = document.getElementById('retranscript-floating-bar');

        if (!modal) return;

        this._retranscriptFailureOpen = true;

        if (floatingBar) {
            floatingBar.style.display = 'none';
            floatingBar.classList.remove('is-completed');
        }
        this._updateFloatingBarsPosition();
        modal.style.display = 'flex';
        modalCard?.classList.add('is-error');
        modalSpinner?.style.setProperty('display', 'none');
        if (modalTitle) modalTitle.textContent = isImport ? t('retranscript.modal.importFailed') : t('retranscript.modal.failed');
        if (progressText) progressText.textContent = t('retranscript.modal.failedDesc');
        if (fill) fill.style.width = '100%';
        if (pct) pct.textContent = t('retranscript.modal.errorPct');
        if (status) {
            status.classList.add('is-error');
            status.textContent = this._redactSensitiveError(error || t('retranscript.modal.unknownError'));
        }
        const failedId = this._lastRetranscriptTargetId || this._currentViewedSession?.id || 'last';
        this.notificationCenter?.upsert(`retranscript:${failedId}`, {
            kind: 'retranscript',
            status: 'error',
            title: isImport ? t('retranscript.modal.importFailed') : t('retranscript.modal.failed'),
            detail: this._redactSensitiveError(error || t('retranscript.modal.unknownError')),
            actionLabel: failedId !== 'last' ? t('notif.action.openLog') : null,
            actionPayload: failedId !== 'last' ? { type: 'open_session', sessionId: failedId } : null,
            onAction: null,
        });
        if (errorCopy) {
            errorCopy.style.display = 'inline-flex';
            errorCopy.title = t('retranscript.modal.copyError');
            errorCopy.setAttribute('aria-label', t('retranscript.modal.copyError'));
        }
        if (modalRunBg) modalRunBg.style.display = 'none';
        if (modalCancel) {
            modalCancel.title = t('common.close');
            modalCancel.textContent = '✕';
        }
        if (modalAbort) {
            modalAbort.style.display = '';
            modalAbort.title = t('common.close');
            modalAbort.textContent = t('common.close');
            setTimeout(() => modalAbort.focus(), 0);
        }

        document.querySelectorAll('[data-retranscript-step]').forEach(step => {
            const isFailed = step.dataset.retranscriptStep === failedStage;
            step.classList.remove('active', 'done');
            step.classList.toggle('error', isFailed);
            const icon = step.querySelector('.step-icon');
            if (icon) icon.textContent = isFailed ? '⚠️' : '○';
        });
    }

    _redactSensitiveError(error) {
        return String(error || '').replace(/([?&]key=)[^&\s)]+/gi, '$1[REDACTED]');
    }

    async _copyRetranscriptError() {
        const status = document.getElementById('retranscript-progress-status');
        const button = document.getElementById('btn-copy-retranscript-error');
        const text = status?.textContent?.trim();
        if (!text || !button) return;
        try {
            if (navigator.clipboard?.writeText) {
                await navigator.clipboard.writeText(text);
            } else {
                const textarea = document.createElement('textarea');
                textarea.value = text;
                document.body.appendChild(textarea);
                textarea.select();
                document.execCommand('copy');
                textarea.remove();
            }
            const original = button.innerHTML;
            button.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"></polyline></svg>';
            button.title = t('retranscript.modal.copiedError');
            button.setAttribute('aria-label', t('retranscript.modal.copiedError'));
            setTimeout(() => {
                if (!button.isConnected) return;
                button.innerHTML = original;
                button.title = t('retranscript.modal.copyError');
                button.setAttribute('aria-label', t('retranscript.modal.copyError'));
            }, 1500);
        } catch (copyError) {
            console.warn('[App] Could not copy retranscript error:', copyError);
        }
    }

    _closeRetranscriptNotice() {
        if (this._activeRetranscribe) {
            this._cancelActiveRetranscript();
            return;
        }
        this._hideRetranscriptProgress();
        this._retranscriptFailureOpen = false;
        this._drainRetranscriptQueue();
    }

    _updateRetranscriptQueueStatus() {
        const count = this._retranscriptQueue?.length || 0;
        const text = count ? t('retranscript.queue.status', { count }) : '';
        for (const id of ['retranscript-queue-status', 'retranscript-floating-queue-status']) {
            const element = document.getElementById(id);
            if (!element) continue;
            element.textContent = text;
            element.style.display = count ? '' : 'none';
        }
    }

    _drainRetranscriptQueue() {
        if (this._activeRetranscribe || this._retranscriptFailureOpen || !this._retranscriptQueue?.length) {
            this._updateRetranscriptQueueStatus();
            return;
        }
        const next = this._retranscriptQueue.shift();
        this._updateRetranscriptQueueStatus();
        if (this._currentViewedSession?.id === next.id && this._currentSessionJson) {
            this._updateRetranscriptStatus(this._currentSessionJson);
        }
        this._retranscribeSession(next.id, next.isLegacy, { ...next.options, fromQueue: true });
    }

    _showRetranscriptCompleted(id, titleText = null) {
        const modal = document.getElementById('retranscript-progress-modal');
        const floatingBar = document.getElementById('retranscript-floating-bar');
        const floatingSpinner = document.getElementById('retranscript-floating-spinner');
        const floatingCheck = document.getElementById('retranscript-floating-check');
        const floatingTitle = document.getElementById('retranscript-floating-title');
        const floatingStatus = document.getElementById('retranscript-floating-status');
        const floatingFill = document.getElementById('retranscript-floating-progress-fill');
        const floatingPct = document.getElementById('retranscript-floating-pct');
        const floatingExpand = document.getElementById('btn-retranscript-expand');
        const floatingCancel = document.getElementById('btn-retranscript-floating-cancel');

        if (modal) modal.style.display = 'none';
        if (!floatingBar) return;

        floatingBar.classList.add('is-completed');
        floatingBar.style.display = 'flex';
        this._updateFloatingBarsPosition();

        if (floatingSpinner) floatingSpinner.style.display = 'none';
        if (floatingCheck) floatingCheck.style.display = 'flex';
        if (floatingTitle) floatingTitle.textContent = titleText || t('retranscript.floating.doneWithMinutes');
        if (floatingStatus) floatingStatus.textContent = t('retranscript.floating.viewDetails');
        if (floatingFill) floatingFill.style.width = '100%';
        if (floatingPct) floatingPct.textContent = '100%';
        if (floatingExpand) floatingExpand.style.display = 'none';
        if (floatingCancel) {
            floatingCancel.title = t('common.close');
            floatingCancel.textContent = '✕';
        }
        this.notificationCenter?.upsert(`retranscript:${id}`, {
            kind: 'retranscript',
            status: 'done',
            title: titleText || t('retranscript.floating.doneWithMinutes'),
            detail: t('notif.retranscript.doneDetail'),
            progress: 100,
            actionLabel: t('notif.action.openLog'),
            actionPayload: { type: 'open_session', sessionId: id },
            onAction: null,
        });
    }

    _hideRetranscriptProgress() {
        const modal = document.getElementById('retranscript-progress-modal');
        const modalCard = modal?.querySelector('.retranscript-progress-card');
        const status = document.getElementById('retranscript-progress-status');
        const errorCopy = document.getElementById('btn-copy-retranscript-error');
        const floatingBar = document.getElementById('retranscript-floating-bar');
        if (modal) modal.style.display = 'none';
        modalCard?.classList.remove('is-error');
        status?.classList.remove('is-error');
        if (errorCopy) errorCopy.style.display = 'none';
        document.querySelectorAll('[data-retranscript-step].error').forEach(step => step.classList.remove('error'));
        if (floatingBar) {
            floatingBar.style.display = 'none';
            floatingBar.classList.remove('is-completed');
        }
        this._updateFloatingBarsPosition();
    }

    _minimizeRetranscript() {
        if (!this._activeRetranscribe) return;
        this._activeRetranscribe.isMinimized = true;
        const modal = document.getElementById('retranscript-progress-modal');
        const floatingBar = document.getElementById('retranscript-floating-bar');
        if (modal) modal.style.display = 'none';
        if (floatingBar) floatingBar.style.display = 'flex';
        this._updateFloatingBarsPosition();
    }

    _expandRetranscript() {
        if (!this._activeRetranscribe) return;
        this._activeRetranscribe.isMinimized = false;
        const modal = document.getElementById('retranscript-progress-modal');
        const floatingBar = document.getElementById('retranscript-floating-bar');
        if (floatingBar) floatingBar.style.display = 'none';
        if (modal) modal.style.display = 'flex';
        this._updateFloatingBarsPosition();
    }

    _updateFloatingBarsPosition() {
        const stack = document.getElementById('floating-notification-stack');
        if (stack && !this._floatingStackObserver && typeof ResizeObserver === 'function') {
            this._floatingStackObserver = new ResizeObserver(() => this._updateFloatingBarsPosition());
            this._floatingStackObserver.observe(stack);
        }
        const height = stack ? Math.ceil(stack.getBoundingClientRect().height || 0) : 0;
        const maxOffset = Math.max(0, (window.innerHeight || 0) - 140);
        const offset = height > 0 ? Math.min(height + 10, maxOffset) : 0;
        document.documentElement?.style.setProperty('--floating-stack-offset', `${offset}px`);
    }

    _setMinutesProgress(text, percent, lang = 'ja') {
        const floatingBar = document.getElementById('minutes-floating-bar');
        const floatingSpinner = document.getElementById('minutes-floating-spinner');
        const floatingCheck = document.getElementById('minutes-floating-check');
        const floatingTitle = document.getElementById('minutes-floating-title');
        const floatingStatus = document.getElementById('minutes-floating-status');
        const floatingFill = document.getElementById('minutes-floating-progress-fill');
        const floatingPct = document.getElementById('minutes-floating-pct');

        if (!floatingBar) return;

        floatingBar.classList.remove('is-completed');
        floatingBar.style.display = 'flex';
        this._updateFloatingBarsPosition();

        if (floatingSpinner) floatingSpinner.style.display = '';
        if (floatingCheck) floatingCheck.style.display = 'none';

        const uiLocale = settingsManager.get().app_language;
        const langName = tForLocale(uiLocale, `lang.name.${lang}`);
        if (floatingTitle) floatingTitle.textContent = tForLocale(uiLocale, 'minutes.floating.generating', { lang: langName });
        if (floatingStatus) floatingStatus.textContent = text;
        if (floatingFill) floatingFill.style.width = `${percent}%`;
        if (floatingPct) floatingPct.textContent = `${percent}%`;

        const activeGen = this._activeMinutesGeneration;
        if (activeGen?.id) {
            this.notificationCenter?.upsert(`minutes:${activeGen.id}:${lang}`, {
                kind: 'minutes',
                status: 'running',
                title: tForLocale(uiLocale, 'minutes.floating.generating', { lang: langName }),
                detail: text,
                progress: percent,
                unread: false,
                actionLabel: t('notif.action.viewMinutes'),
                actionPayload: { type: 'open_session', sessionId: activeGen.id, tab: 'minutes', minutesLang: lang },
            });
        }
    }

    _showMinutesCompleted(sessionId, lang = 'ja') {
        const floatingBar = document.getElementById('minutes-floating-bar');
        const floatingSpinner = document.getElementById('minutes-floating-spinner');
        const floatingCheck = document.getElementById('minutes-floating-check');
        const floatingTitle = document.getElementById('minutes-floating-title');
        const floatingStatus = document.getElementById('minutes-floating-status');
        const floatingFill = document.getElementById('minutes-floating-progress-fill');
        const floatingPct = document.getElementById('minutes-floating-pct');

        if (!floatingBar) return;

        this._lastCompletedMinutes = { id: sessionId, lang };
        if (this._activeMinutesGeneration) {
            if (this._activeMinutesGeneration.timer) {
                clearInterval(this._activeMinutesGeneration.timer);
            }
            this._activeMinutesGeneration = null;
        }

        floatingBar.classList.add('is-completed');
        floatingBar.style.display = 'flex';
        this._updateFloatingBarsPosition();

        if (floatingSpinner) floatingSpinner.style.display = 'none';
        if (floatingCheck) floatingCheck.style.display = 'flex';

        const uiLocale = settingsManager.get().app_language;
        const langName = tForLocale(uiLocale, `lang.name.${lang}`);
        if (floatingTitle) floatingTitle.textContent = tForLocale(uiLocale, 'minutes.floating.done', { lang: langName });
        if (floatingStatus) floatingStatus.textContent = tForLocale(uiLocale, 'minutes.floating.viewDetails');
        if (floatingFill) floatingFill.style.width = '100%';
        if (floatingPct) floatingPct.textContent = '100%';

        this.notificationCenter?.upsert(`minutes:${sessionId}:${lang}`, {
            kind: 'minutes',
            status: 'done',
            title: tForLocale(uiLocale, 'minutes.floating.done', { lang: langName }),
            detail: tForLocale(uiLocale, 'minutes.floating.viewDetails'),
            progress: 100,
            actionLabel: t('notif.action.viewMinutes'),
            actionPayload: { type: 'open_session', sessionId, tab: 'minutes', minutesLang: lang },
        });

        clearTimeout(this._minutesDismissTimeout);
        this._minutesDismissTimeout = setTimeout(() => {
            this._hideMinutesProgress();
        }, 7000);
    }

    _hideMinutesProgress() {
        const floatingBar = document.getElementById('minutes-floating-bar');
        if (floatingBar) {
            floatingBar.style.display = 'none';
            floatingBar.classList.remove('is-completed');
        }
        if (this._activeMinutesGeneration?.timer) {
            clearInterval(this._activeMinutesGeneration.timer);
            this._activeMinutesGeneration = null;
        }
        clearTimeout(this._minutesDismissTimeout);
        this._updateFloatingBarsPosition();
    }

    async _cancelActiveRetranscript(isTimeout = false) {
        if (!this._activeRetranscribe) return;
        const { id, isImport, stage } = this._activeRetranscribe;
        const remainingQueueCount = isTimeout ? 0 : (this._retranscriptQueue?.length || 0);
        this._retranscriptCancellationPending = true;
        this._cleanupActiveRetranscribe();
        if (this._currentSessionJson) this._updateRetranscriptStatus(this._currentSessionJson);
        try {
            await invoke('cancel_retranscribe_session', { id });
        } catch (e) {
            console.warn('[App] cancel_retranscribe_session warning:', e);
        }
        if (isTimeout) {
            this._showRetranscriptFailed(
                t('retranscript.progress.timeout'),
                isImport,
                stage || 'transcribe',
            );
        } else {
            this._showToast(
                remainingQueueCount > 0
                    ? t('retranscript.queue.currentCancelled', { count: remainingQueueCount })
                    : t('common.cancel'),
                'info',
            );
        }
    }

    _cleanupActiveRetranscribe() {
        if (this._activeRetranscribe?.progressInterval) {
            clearInterval(this._activeRetranscribe.progressInterval);
        }
        if (this._activeRetranscribe?.timeoutId) {
            clearTimeout(this._activeRetranscribe.timeoutId);
        }
        if (this._activeRetranscribe?.buttonsToDisable) {
            this._activeRetranscribe.buttonsToDisable.forEach((b, i) => {
                b.disabled = false;
                b.innerHTML = this._activeRetranscribe.originalTexts[i];
            });
        }
        const activeId = this._activeRetranscribe?.id;
        if (activeId) this._lastRetranscriptTargetId = activeId;
        this._activeRetranscribe = null;
        this._hideRetranscriptProgress();

        if (this._currentViewedSession?.id === activeId) {
            const btn = document.getElementById('btn-session-retranscript');
            const status = document.getElementById('session-retranscript-status');
            if (btn) {
                btn.disabled = false;
                btn.innerHTML = this._getRetranscriptButtonMarkup();
            }
            if (status) {
                status.classList.remove('is-running');
            }
            if (this._currentSessionJson) {
                this._updateRetranscriptStatus(this._currentSessionJson);
            }
        }
    }

    _getMinutesLangsForSession(sessionData) {
        const src = (sessionData?.source_lang || 'en').toLowerCase();
        const tgt = (sessionData?.target_lang || '').toLowerCase();
        const hasTranslation = !!tgt && tgt !== 'none' && tgt !== 'off';

        if (hasTranslation) {
            // Có bản dịch: tạo lại cho cả ngôn ngữ gốc và ngôn ngữ dịch
            const langs = [];
            const mapCode = (c) => (c === 'ja' ? 'ja' : (c === 'vi' ? 'vi' : (c === 'en' ? 'en' : null)));
            const sMapped = mapCode(src);
            const tMapped = mapCode(tgt);
            if (sMapped) langs.push(sMapped);
            if (tMapped && !langs.includes(tMapped)) langs.push(tMapped);
            if (langs.length === 0) langs.push('en');
            return langs;
        } else {
            // Không có bản dịch: tạo cho ngôn ngữ gốc
            if (src === 'ja' || src === 'vi') return [src];
            return ['en'];
        }
    }

    async _retranscribeSession(id, isLegacy = false, options = {}) {
        this._retranscriptQueue ||= [];
        if (this._activeRetranscribe?.id === id || this._retranscriptQueue.some((item) => item.id === id)) {
            this._showToast(t('retranscript.queue.duplicate'), 'info');
            return;
        }
        if (isLegacy) {
            this._showToast(t('retranscript.legacyNoAudio'), 'info');
            if (options.fromQueue) this._drainRetranscriptQueue();
            return;
        }
        if (id === sessionStore.id && (this.isRunning || this.isPaused)) {
            this._showToast(t('retranscript.activeMeetingWarning'), 'info');
            if (options.fromQueue) this._drainRetranscriptQueue();
            return;
        }
        const settings = settingsManager.get();
        const { translationEngine, apiKey, providerLabel } = this._getRetranscriptionProvider(settings.translation_mode, settings);
        if (translationEngine !== 'local' && !apiKey) {
            this._showToast(t('retranscript.needProviderKey', { provider: providerLabel }), 'error');
            if (options.fromQueue) this._drainRetranscriptQueue();
            return;
        }
        if (translationEngine === 'local' && (!this.isAppleSilicon || !this._isLocalMlxReady)) {
            this._showToast(t('settings.engine.transcriptLocalUnavailable'), 'error');
            if (options.fromQueue) this._drainRetranscriptQueue();
            return;
        }

        if (this._activeRetranscribe || this._retranscriptFailureOpen || this._retranscriptCancellationPending
            || (this._retranscriptQueue.length > 0 && !options.fromQueue)) {
            const session = (this._cachedSessions || []).find((item) => item.id === id);
            const title = session?.title || id;
            this._retranscriptQueue.push({ id, isLegacy, options: { ...options, fromQueue: false } });
            this._updateRetranscriptQueueStatus();
            this._showToast(t('retranscript.queue.added', { title, count: this._retranscriptQueue.length }), 'info');
            if (this._currentViewedSession?.id === id && this._currentSessionJson) {
                this._updateRetranscriptStatus(this._currentSessionJson);
            }
            return;
        }

        const buttonsToDisable = [
            this._currentViewedSession?.id === id ? document.getElementById('btn-session-retranscript') : null,
        ].filter(Boolean);
        const originalTexts = buttonsToDisable.map(b => b.innerHTML);
        buttonsToDisable.forEach(b => {
            b.disabled = true;
            b.innerHTML = `<span class="retranscript-spinner-inline"></span> ${this._esc(t('retranscript.progress.inlineBtn'))}`;
        });

        const sess = (this._cachedSessions || []).find(s => s.id === id);
        const durationSec = options.durationSec || sess?.duration_sec || (this._currentSessionJson?.id === id ? this._currentSessionJson.duration_sec : 0) || 0;
        // Cloud transcription processes uploaded file chunks, not real-time
        // playback. Keep headroom for upload, model retries, and long meetings.
        const TIMEOUT_MS = Math.min(
            86_400_000,
            Math.max(1_800_000, durationSec * 1_500 + 300_000),
        );
        const timeoutId = setTimeout(() => {
            this._cancelActiveRetranscript(true);
        }, TIMEOUT_MS);

        this._activeRetranscribe = {
            id,
            previousTranscriptStatus: sess?.transcript_status || (sess?.segment_count > 0 ? 'completed' : 'not_transcribed'),
            previousTranscriptError: sess?.transcript_error || null,
            timeoutId,
            buttonsToDisable,
            originalTexts,
            isMinimized: true,
            progressInterval: null,
            backendProgress: false,
            transcriptEngine: translationEngine,
            progressBaseText: this._getLocalizedAudioTranscriptProgress('upload', { transcriptEngine: translationEngine }),
            stage: 'upload',
            text: this._getLocalizedAudioTranscriptProgress('upload', { transcriptEngine: translationEngine }),
            percent: 15,
            options,
            customTitle: options.customTitle || t('retranscript.floating.title'),
            startedAt: Date.now(),
        };

        this._setRetranscriptProgress(
            'upload',
            this._getLocalizedAudioTranscriptProgress('upload', this._activeRetranscribe),
            15,
            options.customTitle,
        );
        await this._setTranscriptStatus(id, 'processing');

        let currentPct = 15;
        const progressInterval = setInterval(() => {
            if (!this._activeRetranscribe || this._activeRetranscribe.id !== id) {
                clearInterval(progressInterval);
                return;
            }
            if (this._activeRetranscribe.backendProgress) {
                const active = this._activeRetranscribe;
                const elapsedSec = Math.floor((Date.now() - active.startedAt) / 1000);
                const elapsedMin = Math.floor(elapsedSec / 60);
                const elapsedText = elapsedMin >= 1 ? ` (${t('retranscript.progress.elapsed', { min: elapsedMin })})` : '';
                const baseText = active.progressBaseText || active.text || t('retranscript.progress.transcribing');
                this._setRetranscriptProgress(active.stage, `${baseText}${elapsedText}`, active.percent, active.customTitle);
                return;
            }
            if (currentPct < 88) {
                currentPct += (currentPct < 45 ? 3 : (currentPct < 70 ? 2 : 1));
            }
            let text = this._getLocalizedAudioTranscriptProgress('upload', this._activeRetranscribe);
            let stage = 'upload';
            if (currentPct >= 25 && currentPct < 65) {
                stage = 'transcribe';
                text = this._getLocalizedAudioTranscriptProgress('transcribe', this._activeRetranscribe);
            } else if (currentPct >= 65 && currentPct < 80) {
                stage = 'transcribe';
                text = this._getLocalizedAudioTranscriptProgress('transcribe', this._activeRetranscribe);
            } else if (currentPct >= 80) {
                stage = 'transcribe';
                text = this._getLocalizedAudioTranscriptProgress('transcribe', this._activeRetranscribe);
            }
            const elapsedSec = Math.floor((Date.now() - this._activeRetranscribe.startedAt) / 1000);
            const elapsedMin = Math.floor(elapsedSec / 60);
            const elapsedText = elapsedMin >= 1 ? ` (${t('retranscript.progress.elapsed', { min: elapsedMin })})` : '';
            this._setRetranscriptProgress(stage, `${text}${elapsedText}`, currentPct);
        }, 1500);
        this._activeRetranscribe.progressInterval = progressInterval;

        let transcriptSaved = false;
        try {
            // options.sourceLang/targetLang: cặp ngôn ngữ mới (từ modal sửa ngôn ngữ).
            // Backend áp dụng trước khi build prompt và chỉ lưu khi thành công.
            const result = await invoke('retranscribe_session', {
                id,
                apiKey,
                translationEngine,
                sourceLang: options.sourceLang || null,
                targetLang: options.targetLang || null,
            });
            transcriptSaved = true;
            clearInterval(progressInterval);
            if (!this._activeRetranscribe || this._activeRetranscribe.id !== id) return;
            await this._setTranscriptStatus(id, 'completed');

            this._setRetranscriptProgress('save', t('retranscript.progress.saving'), 89);
            if (this._currentViewedSession?.id === id) {
                this._selectedTranscriptVersion = 'current';
                this._renderSessionLogs(result.json);
                this._currentSessionJson = result.json;
                this._updateRetranscriptStatus(result.json);
            }

            const obsidianEnabled = this._isObsidianExportEnabledForSession(id);
            const shouldGenerateMinutes = options.generateMinutes !== false || obsidianEnabled;
            if (shouldGenerateMinutes) {
                // Tự động tạo lại Meeting Minutes ở các ngôn ngữ được chọn
                const minutesLangs = options.minutesLang
                    ? [options.minutesLang]
                    : this._getMinutesLangsForSession(result.json);
                const totalLangs = minutesLangs.length;
                for (let i = 0; i < totalLangs; i++) {
                    if (!this._activeRetranscribe || this._activeRetranscribe.id !== id) return;
                    const mLang = minutesLangs[i];
                    const langName = this._minutesLangName(mLang);
                    const stepPct = totalLangs === 1 ? 94 : (i === 0 ? 92 : 96);
                    const stepLabel = totalLangs > 1
                        ? t('retranscript.progress.minutesStepMulti', { lang: langName, current: i + 1, total: totalLangs })
                        : t('retranscript.progress.minutesStepSingle', { lang: langName });

                    this._setRetranscriptProgress('minutes', stepLabel, stepPct);
                    try {
                        await this._generateMinutesCore(id, mLang);
                    } catch (minErr) {
                        console.warn(`[App] Lỗi tạo Meeting Minutes (${mLang}) khi re-transcript:`, minErr);
                    }
                }
                this._setRetranscriptProgress('minutes', t('retranscript.progress.doneWithMinutes'), 100);
            } else {
                this._setRetranscriptProgress('save', t('retranscript.progress.done'), 100);
            }

            if (this._activeRetranscribe?.buttonsToDisable) {
                this._activeRetranscribe.buttonsToDisable.forEach((b, i) => {
                    b.disabled = false;
                    b.innerHTML = this._activeRetranscribe.originalTexts[i];
                });
            }
            if (this._activeRetranscribe?.timeoutId) {
                clearTimeout(this._activeRetranscribe.timeoutId);
            }

            this._lastCompletedRetranscribeId = id;

            if (this._currentViewedSession?.id === id) {
                const refreshed = await invoke('read_session', { id });
                this._currentSessionJson = refreshed.json;
                const mmJa = refreshed.json.meeting_minutes_ja || (refreshed.json.meeting_minutes_lang === 'ja' ? refreshed.json.meeting_minutes : '') || '';
                const mmVi = refreshed.json.meeting_minutes_vi || (refreshed.json.meeting_minutes_lang === 'vi' ? refreshed.json.meeting_minutes : '') || '';
                const mmEn = refreshed.json.meeting_minutes_en || (refreshed.json.meeting_minutes_lang === 'en' ? refreshed.json.meeting_minutes : '') || '';
                this._loadedMinutes = {
                    ja: mmJa.trim(),
                    vi: mmVi.trim(),
                    en: mmEn.trim(),
                };
                this._updateRetranscriptStatus(refreshed.json);
                this._updateMinutesBadges();
                this._renderCurrentMinutesSubtab();
            }

            this._activeRetranscribe = null;

            const compTitle = shouldGenerateMinutes
                ? t('retranscript.floating.doneWithMinutes')
                : t('retranscript.floating.done');
            this._showRetranscriptCompleted(id, compTitle);

            const toastMsg = shouldGenerateMinutes
                ? t('retranscript.toast.doneWithMinutes')
                : t('retranscript.toast.done');
            this._showToast(toastMsg, 'success');
            await this._showSessions();
            this._drainRetranscriptQueue();
        } catch (err) {
            clearInterval(progressInterval);
            if (this._activeRetranscribe?.id === id) {
                const isCancelled = String(err).includes('hủy') || String(err).includes('cancel');
                const failedStage = this._activeRetranscribe.stage || 'transcribe';
                const previousStatus = this._activeRetranscribe.previousTranscriptStatus || 'not_transcribed';
                const previousError = this._activeRetranscribe.previousTranscriptError || null;
                this._cleanupActiveRetranscribe();
                if (!isCancelled && transcriptSaved) {
                    console.warn('[App] Transcript saved, but follow-up processing failed:', err);
                    await this._setTranscriptStatus(id, 'completed');
                    this._showRetranscriptCompleted(id, t('retranscript.floating.done'));
                    this._showToast(t('retranscript.toast.done'), 'success');
                    await this._showSessions();
                    this._drainRetranscriptQueue();
                } else if (!isCancelled) {
                    console.error('[App] Re-transcript failed:', err);
                    await this._setTranscriptStatus(id, 'failed', this._redactSensitiveError(String(err)));
                    this._showRetranscriptFailed(t('retranscript.error.prefix', { error: err }), false, failedStage);
                } else {
                    await this._setTranscriptStatus(id, previousStatus, previousError);
                }
                if (isCancelled) {
                    this._retranscriptCancellationPending = false;
                    this._drainRetranscriptQueue();
                }
            } else {
                this._retranscriptCancellationPending = false;
                if (!this._retranscriptFailureOpen) this._drainRetranscriptQueue();
            }
        }
    }

    // ─── Import Audio Recording ─────────────────────────────

    _formatFileSize(bytes) {
        if (!bytes || bytes <= 0) return '0 B';
        const units = ['B', 'KB', 'MB', 'GB'];
        const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
        return `${(bytes / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
    }

    async _handleOpenImportAudio() {
        this._pendingImportFile = null;
        await this._showImportAudioModal(null);
    }

    _initImportAudioDropZone() {
        const modal = document.getElementById('modal-import-audio');
        const dropzone = document.getElementById('import-audio-dropzone');
        const modalCard = modal?.querySelector('.modal-card');
        if (!dropzone || !modal) return;

        let dragCounter = 0;

        const setDragState = (active) => {
            dropzone.classList.toggle('is-dragover', active);
            modalCard?.classList.toggle('is-dragover', active);
            modal.classList.toggle('is-dragover', active);
        };

        const openPicker = () => this._browseAudioFileForImport();

        dropzone.addEventListener('click', openPicker);
        dropzone.addEventListener('keydown', (event) => {
            if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                openPicker();
            }
        });

        const isModalOpen = () => modal.style.display !== 'none';

        // Drag events on the entire modal popup & modal-card
        const onDragEnter = (event) => {
            if (!isModalOpen()) return;
            event.preventDefault();
            dragCounter++;
            setDragState(true);
        };

        const onDragOver = (event) => {
            if (!isModalOpen()) return;
            event.preventDefault();
            if (event.dataTransfer) {
                event.dataTransfer.dropEffect = 'copy';
            }
            setDragState(true);
        };

        const onDragLeave = (event) => {
            if (!isModalOpen()) return;
            dragCounter = Math.max(0, dragCounter - 1);
            if (dragCounter === 0) {
                setDragState(false);
            }
        };

        const onDrop = async (event) => {
            if (!isModalOpen()) return;
            event.preventDefault();
            dragCounter = 0;
            setDragState(false);

            const file = event.dataTransfer?.files?.[0];
            if (file?.path) {
                await this._inspectDroppedAudioPath(file.path);
            }
        };

        [modal, modalCard, dropzone].forEach((el) => {
            if (!el) return;
            el.addEventListener('dragenter', onDragEnter);
            el.addEventListener('dragover', onDragOver);
            el.addEventListener('dragleave', onDragLeave);
            el.addEventListener('drop', onDrop);
        });

        // Window-level dragover to ensure WebView doesn't reject drag when hovering inside modal
        window.addEventListener('dragover', (event) => {
            if (!isModalOpen()) return;
            event.preventDefault();
            if (event.dataTransfer) {
                event.dataTransfer.dropEffect = 'copy';
            }
        });

        window.addEventListener('drop', (event) => {
            if (!isModalOpen()) return;
            event.preventDefault();
            dragCounter = 0;
            setDragState(false);
        });

        // Tauri native drag-drop event gives real local path on macOS
        const handleTauriDragDrop = async ({ payload }) => {
            if (!isModalOpen()) return;
            if (payload.type === 'enter' || payload.type === 'over') {
                setDragState(true);
            } else if (payload.type === 'leave') {
                dragCounter = 0;
                setDragState(false);
            } else if (payload.type === 'drop') {
                dragCounter = 0;
                setDragState(false);
                const path = payload.paths?.[0];
                if (path) await this._inspectDroppedAudioPath(path);
            }
        };

        if (typeof this.appWindow?.onDragDropEvent === 'function') {
            this._importAudioDropUnlisten = this.appWindow.onDragDropEvent(handleTauriDragDrop)
                .catch((err) => console.warn('[App] Window drag-drop listener failed:', err));
        }

        try {
            const { getCurrentWebview } = window.__TAURI__?.webview || {};
            if (typeof getCurrentWebview === 'function') {
                const webview = getCurrentWebview();
                if (typeof webview?.onDragDropEvent === 'function') {
                    webview.onDragDropEvent(handleTauriDragDrop)
                        .catch((err) => console.warn('[App] Webview drag-drop listener failed:', err));
                }
            }
        } catch {}
    }

    async _inspectDroppedAudioPath(path) {
        if (!path) return;
        if (this._lastInspectedPath === path && (Date.now() - (this._lastInspectedTime || 0)) < 1000) {
            return;
        }
        this._lastInspectedPath = path;
        this._lastInspectedTime = Date.now();

        try {
            const fileInfo = await invoke('inspect_audio_file', { path });
            if (!fileInfo) return;
            await this._selectImportFileInfo(fileInfo);
            this._showToast(t('modal.importAudio.received', { name: fileInfo.file_name }), 'success');
        } catch (err) {
            console.error('[App] inspect dropped audio failed:', err);
            this._showToast(t('modal.importAudio.receiveFailed', { error: err }), 'error');
        }
    }

    async _browseAudioFileForImport() {
        try {
            const fileInfo = await invoke('select_audio_file');
            if (!fileInfo) return;
            await this._selectImportFileInfo(fileInfo);
        } catch (err) {
            console.error('[App] select_audio_file failed:', err);
            this._showToast(t('modal.importAudio.selectFailed', { error: err }), 'error');
        }
    }

    async _selectImportFileInfo(fileInfo) {
        this._pendingImportFile = fileInfo;
        await this._showImportAudioModal(fileInfo);
    }

    async _showImportAudioModal(fileInfo) {
        const modal = document.getElementById('modal-import-audio');
        if (!modal) return;

        const fileNameEl = document.getElementById('import-file-name');
        const fileMetaEl = document.getElementById('import-file-meta');
        const inputTitle = document.getElementById('input-import-meeting-title');
        const selectCust = document.getElementById('select-import-meeting-customer');
        const selectProj = document.getElementById('select-import-meeting-project');
        const selectCat = document.getElementById('select-import-meeting-category');
        const inputTags = document.getElementById('input-import-meeting-tags');
        const chkAutoMinutes = document.getElementById('chk-import-auto-minutes');

        if (fileNameEl) fileNameEl.textContent = fileInfo?.file_name || t('modal.importAudio.noFile');
        if (fileMetaEl) {
            if (fileInfo) {
                const sizeStr = this._formatFileSize(fileInfo.file_size);
                const extStr = (fileInfo.extension || '').toUpperCase();
                fileMetaEl.textContent = `${extStr} · ${sizeStr}`;
            } else {
                fileMetaEl.textContent = t('modal.importAudio.dropOrBrowse');
            }
        }

        const stem = fileInfo?.file_name?.replace(/\.[^/.]+$/, '') || '';
        if (inputTitle) {
            inputTitle.value = stem;
        }
        if (inputTags) {
            inputTags.value = '';
        }

        const reg = await this._loadProjectRegistry();
        const activeCustomers = (reg.customers || []).filter(c => c.status === 'active');
        const activeProjects = (reg.projects || []).filter(p => p.status === 'active');

        const initialScope = (this._activeLogsScopeFilter === 'personal') ? 'personal' : 'work';
        const workRadio = document.querySelector('input[name="import-meeting-scope"][value="work"]');
        const personalRadio = document.querySelector('input[name="import-meeting-scope"][value="personal"]');
        const custWrap = document.getElementById('import-customer-field-wrap');
        const custProjContainer = document.getElementById('import-customer-project-container');
        const labelProj = document.getElementById('label-import-meeting-project');

        if (initialScope === 'personal') {
            if (personalRadio) personalRadio.checked = true;
            if (workRadio) workRadio.checked = false;
        } else {
            if (workRadio) workRadio.checked = true;
            if (personalRadio) personalRadio.checked = false;
        }
        document.querySelectorAll('#import-meeting-scope-group .scope-radio-btn').forEach(btn => {
            const rad = btn.querySelector('input[type="radio"]');
            btn.classList.toggle('active', !!(rad && rad.checked));
        });

        const getCurrentChosenImportScope = () => {
            return document.querySelector('input[name="import-meeting-scope"]:checked')?.value || 'work';
        };

        if (selectCust) {
            let custHtml = `<option value="">${this._esc(t('modal.importAudio.noCustomer'))}</option>`;
            for (const c of activeCustomers) {
                custHtml += `<option value="${this._escAttr(c.id)}">🤝 ${this._esc(c.name)}</option>`;
            }
            selectCust.innerHTML = custHtml;
            selectCust.value = '';
        }

        const updateProjectsDropdown = (selectedCustomerId, scope) => {
            if (!selectProj) return;
            let filteredProjs = activeProjects;
            if (scope === 'personal') {
                filteredProjs = activeProjects.filter(p => p.scope === 'personal');
            } else {
                filteredProjs = activeProjects.filter(p => (p.scope || 'work') === 'work');
                if (selectedCustomerId) {
                    filteredProjs = filteredProjs.filter(p => p.customer_id === selectedCustomerId);
                }
            }
            let projHtml = `<option value="">${this._esc(t('modal.importAudio.noProject'))}</option>`;
            for (const p of filteredProjs) {
                projHtml += `<option value="${this._escAttr(p.id)}">🚀 ${this._esc(p.name)}</option>`;
            }
            selectProj.innerHTML = projHtml;
            selectProj.value = '';
        };

        const updateCategoriesDropdown = (scope) => {
            if (!selectCat) return;
            const availableCategories = (reg.categories || []).filter(c => {
                if (scope === 'personal') {
                    return c.scope === 'personal' || c.scope === 'all';
                }
                return (c.scope || 'work') === 'work' || c.scope === 'all';
            });
            let catHtml = `<option value="">${this._esc(t('modal.importAudio.noCategory'))}</option>`;
            for (const c of availableCategories) {
                catHtml += `<option value="${this._escAttr(c.name)}">🗂️ ${this._esc(c.name)}</option>`;
            }
            selectCat.innerHTML = catHtml;
            selectCat.value = '';
        };

        const applyScopeLayout = (scope) => {
            const isPersonal = scope === 'personal';
            if (custWrap) custWrap.style.display = isPersonal ? 'none' : '';
            if (custProjContainer) custProjContainer.style.gridTemplateColumns = isPersonal ? '1fr' : '1fr 1fr';
            if (labelProj) {
                const i18nKey = isPersonal ? 'modal.importAudio.personalProjectLabel' : 'modal.importAudio.projectLabel';
                labelProj.dataset.i18n = i18nKey;
                labelProj.textContent = t(i18nKey);
            }
            if (isPersonal && selectCust) {
                selectCust.value = '';
            }
            updateProjectsDropdown(selectCust?.value, scope);
            updateCategoriesDropdown(scope);
        };

        const onScopeChange = () => {
            const curScope = getCurrentChosenImportScope();
            document.querySelectorAll('#import-meeting-scope-group .scope-radio-btn').forEach(btn => {
                const rad = btn.querySelector('input[type="radio"]');
                btn.classList.toggle('active', !!(rad && rad.checked));
            });
            applyScopeLayout(curScope);
        };

        const onScopeBtnClick = (e) => {
            const label = e.currentTarget;
            const rad = label.querySelector('input[type="radio"]');
            if (rad && !rad.checked) {
                rad.checked = true;
                onScopeChange();
            }
        };

        document.querySelectorAll('#import-meeting-scope-group .scope-radio-btn').forEach(btn => {
            btn.onclick = onScopeBtnClick;
        });

        document.querySelectorAll('input[name="import-meeting-scope"]').forEach(r => {
            r.onchange = onScopeChange;
        });

        if (selectCust) {
            selectCust.onchange = () => updateProjectsDropdown(selectCust.value, getCurrentChosenImportScope());
        }

        if (selectProj) {
            selectProj.onchange = () => {
                const pId = selectProj.value;
                if (pId) {
                    const foundProj = activeProjects.find(p => p.id === pId);
                    if (foundProj && foundProj.customer_id && selectCust) {
                        selectCust.value = foundProj.customer_id;
                        updateProjectsDropdown(foundProj.customer_id, getCurrentChosenImportScope());
                        selectProj.value = pId;
                    }
                }
            };
        }

        applyScopeLayout(initialScope);

        if (chkAutoMinutes) {
            chkAutoMinutes.checked = true;
        }

        modal.style.display = 'flex';
        if (fileInfo) {
            inputTitle?.focus();
            inputTitle?.select();
        } else {
            document.getElementById('import-audio-dropzone')?.focus();
        }
    }

    _closeImportAudioModal() {
        const modal = document.getElementById('modal-import-audio');
        if (modal) {
            modal.style.display = 'none';
            modal.classList.remove('is-dragover');
            modal.querySelector('.modal-card')?.classList.remove('is-dragover');
        }
        document.getElementById('import-audio-dropzone')?.classList.remove('is-dragover');
        this._pendingImportFile = null;
    }

    async _confirmImportAudio() {
        if (!this._pendingImportFile) {
            this._showToast(t('modal.importAudio.selectFileFirst'), 'error');
            return;
        }
        const fileInfo = this._pendingImportFile;
        const inputTitle = document.getElementById('input-import-meeting-title');
        const selectCust = document.getElementById('select-import-meeting-customer');
        const selectProj = document.getElementById('select-import-meeting-project');
        const selectCat = document.getElementById('select-import-meeting-category');
        const inputTags = document.getElementById('input-import-meeting-tags');
        const chkAutoMinutes = document.getElementById('chk-import-auto-minutes');

        const scope = document.querySelector('input[name="import-meeting-scope"]:checked')?.value || 'work';
        const title = (inputTitle?.value || '').trim() || fileInfo.file_name.replace(/\.[^/.]+$/, '');
        const customerId = scope === 'personal' ? null : (selectCust?.value || null);
        const projectId = selectProj?.value || null;
        const category = selectCat?.value || null;
        const rawTags = (inputTags?.value || '').trim();
        const tags = rawTags
            ? rawTags.split(',').map(tTag => tTag.trim().replace(/^#/, '')).filter(Boolean)
            : [];
        const autoMinutes = chkAutoMinutes ? chkAutoMinutes.checked : true;

        const settings = settingsManager.get();
        const apiKey = settings.gemini_api_key?.trim();
        if (!apiKey) {
            this._showToast(t('modal.importAudio.apiKeyRequired'), 'error');
            return;
        }

        if (this._activeRetranscribe) {
            this._showToast(t('modal.importAudio.busy'), 'info');
            return;
        }

        this._closeImportAudioModal();
        await this._startAudioImport({ fileInfo, title, customerId, projectId, category, tags, autoMinutes, apiKey, scope });
    }

    async _startAudioImport({ fileInfo, title, customerId, projectId, category, tags, autoMinutes, apiKey, scope }) {
        if (this._activeRetranscribe) {
            this._showToast(t('modal.importAudio.busy'), 'info');
            return;
        }

        const d = new Date();
        const p = n => String(n).padStart(2, '0');
        const id = `${String(d.getFullYear()).slice(2)}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;

        const fileSizeMb = Math.max(1, Number(fileInfo.file_size || 0) / (1024 * 1024));
        // Allow enough time for a large upload plus Gemini processing while
        // still cleaning up a genuinely stuck request after one hour.
        const TIMEOUT_MS = Math.min(3_600_000, Math.max(1_800_000, 600_000 + fileSizeMb * 5_000));
        const timeoutId = setTimeout(() => {
            this._cancelActiveRetranscript(true);
        }, TIMEOUT_MS);

        this._activeRetranscribe = {
            id,
            isImport: true,
            timeoutId,
            buttonsToDisable: [],
            originalTexts: [],
            isMinimized: true,
            progressInterval: null,
            backendProgress: false,
            transcriptEngine: 'gemini_live_translate',
            progressBaseText: t('retranscript.progress.readingAndUploading'),
            stage: 'upload',
            text: t('retranscript.progress.readingAndUploading'),
            percent: 15,
            customTitle: `Import: ${title}`,
            startedAt: Date.now(),
        };

        this._setRetranscriptProgress('upload', t('retranscript.progress.readingAndUploading'), 15, `Import: ${title}`);

        let currentPct = 15;
        const progressInterval = setInterval(() => {
            if (!this._activeRetranscribe || this._activeRetranscribe.id !== id) {
                clearInterval(progressInterval);
                return;
            }
            if (this._activeRetranscribe.backendProgress) {
                const active = this._activeRetranscribe;
                const elapsedSec = Math.floor((Date.now() - active.startedAt) / 1000);
                const elapsedMin = Math.floor(elapsedSec / 60);
                const elapsedText = elapsedMin >= 1 ? ` (${t('retranscript.progress.elapsed', { min: elapsedMin })})` : '';
                const baseText = active.progressBaseText || active.text || t('retranscript.progress.transcribing');
                this._setRetranscriptProgress(active.stage, `${baseText}${elapsedText}`, active.percent, active.customTitle);
                return;
            }
            if (currentPct < 88) {
                currentPct += (currentPct < 45 ? 3 : (currentPct < 70 ? 2 : 1));
            }
            let text = t('retranscript.progress.uploading');
            let stage = 'upload';
            if (currentPct >= 25 && currentPct < 55) {
                stage = 'transcribe';
                text = t('retranscript.progress.identifyingAndTranscribing');
            } else if (currentPct >= 55 && currentPct < 75) {
                stage = 'transcribe';
                text = t('retranscript.progress.translatingVi');
            } else if (currentPct >= 75) {
                stage = 'transcribe';
                text = t('retranscript.progress.finalizing');
            }
            const elapsedSec = Math.floor((Date.now() - this._activeRetranscribe.startedAt) / 1000);
            const elapsedMin = Math.floor(elapsedSec / 60);
            const elapsedText = elapsedMin >= 1 ? ` (${t('retranscript.progress.elapsed', { min: elapsedMin })})` : '';
            this._setRetranscriptProgress(stage, `${text}${elapsedText}`, currentPct, `Import: ${title}`);
        }, 1500);
        this._activeRetranscribe.progressInterval = progressInterval;

        try {
            const result = await invoke('import_audio_session', {
                id,
                filePath: fileInfo.file_path,
                title,
                customerId,
                projectId,
                category,
                tags,
                scope: scope || 'work',
                apiKey,
            });

            clearInterval(progressInterval);
            if (!this._activeRetranscribe || this._activeRetranscribe.id !== id) return;

            this._setRetranscriptProgress('save', t('retranscript.progress.savingImport'), 90, `Import: ${title}`);

            const obsidianEnabled = this._isObsidianExportEnabledForSession(id);
            if (autoMinutes || obsidianEnabled) {
                const minutesLangs = this._getMinutesLangsForSession(result.json);
                const totalLangs = minutesLangs.length;
                for (let i = 0; i < totalLangs; i++) {
                    if (!this._activeRetranscribe || this._activeRetranscribe.id !== id) return;
                    const mLang = minutesLangs[i];
                    const langName = this._minutesLangName(mLang);
                    const stepPct = totalLangs === 1 ? 95 : (i === 0 ? 93 : 97);
                    const stepLabel = totalLangs > 1
                        ? t('retranscript.progress.minutesStepMulti', { lang: langName, current: i + 1, total: totalLangs })
                        : t('retranscript.progress.minutesStepSingle', { lang: langName });
                    this._setRetranscriptProgress('minutes', stepLabel, stepPct, `Import: ${title}`);
                    try {
                        await this._generateMinutesCore(id, mLang);
                    } catch (minErr) {
                        console.warn(`[App] Lỗi tạo Meeting Minutes (${mLang}) khi import:`, minErr);
                    }
                }
            }

            this._setRetranscriptProgress('minutes', t('retranscript.progress.doneImport'), 100, `Import: ${title}`);

            if (this._activeRetranscribe?.timeoutId) {
                clearTimeout(this._activeRetranscribe.timeoutId);
            }
            this._lastCompletedRetranscribeId = id;

            this._showRetranscriptCompleted(id, t('retranscript.floating.doneImport', { title }));
            this._showToast(t('retranscript.toast.doneImport'), 'success');
            if (scope && this._activeLogsScopeFilter !== 'all' && this._activeLogsScopeFilter !== scope) {
                this._activeLogsScopeFilter = scope;
                this._sessionPage = 1;
                if (scope === 'personal') {
                    this._activeCustomerFilter = [];
                }
            }
            this._activeRetranscribe = null;
            await this._showSessions();
            this._drainRetranscriptQueue();
        } catch (err) {
            clearInterval(progressInterval);
            if (this._activeRetranscribe?.id === id) {
                const isCancelled = String(err).includes('hủy') || String(err).includes('cancel');
                const failedStage = this._activeRetranscribe.stage || 'transcribe';
                this._cleanupActiveRetranscribe();
                if (!isCancelled) {
                    console.error('[App] Import audio failed:', err);
                    this._showRetranscriptFailed(t('retranscript.error.importPrefix', { error: err }), true, failedStage);
                }
                if (isCancelled) {
                    this._retranscriptCancellationPending = false;
                    this._drainRetranscriptQueue();
                }
            } else {
                this._retranscriptCancellationPending = false;
                if (!this._retranscriptFailureOpen) this._drainRetranscriptQueue();
            }
        }
    }

    _stripNotesFromMarkdown(mdText) {
        if (!mdText) return '';
        return mdText
            .replace(/^# [^\n]*\n+/i, '')
            .replace(/\*\*Thông tin\*\*:[^\n]*\n+/i, '')
            .replace(/## 📝 Ghi chú cuộc họp[^\n]*[\s\S]*?(?=(## |---|$))/gi, '')
            .replace(/## 📋 Biên bản cuộc họp[^\n]*[\s\S]*?(?=(## |---|$))/gi, '')
            .replace(/^[-\s]*\n/g, '')
            .replace(/\n{3,}/g, '\n\n')
            .trim();
    }

    _markdownToRichHtml(md) {
        if (!md) return '';

        const lines = String(md).replace(/\r\n?/g, '\n').split('\n');
        const bodyFont = "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;";
        let html = '';
        const listStack = [];
        let inTable = false;
        let tableHeaderDone = false;
        let inCodeBlock = false;
        let codeLanguage = '';

        const escapeHtml = (str) => String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');

        const safeUrl = (url) => {
            const value = String(url || '').trim();
            return /^(?:https?:|mailto:)/i.test(value) ? value : '';
        };

        // Format inline Markdown after escaping the source. Tokens keep code and links
        // from being processed again by the emphasis expressions below.
        const formatInline = (source) => {
            const tokens = [];
            const token = (value) => `\u0000${tokens.push(value) - 1}\u0000`;
            let text = String(source || '').replace(/\\([\\`*_[\]{}()#+.!~-])/g, '$1');
            text = escapeHtml(text);

            text = text.replace(/!\[([^\]]*)\]\((https?:[^\s)]+)(?:\s+["']([^"']*)["'])?\)/gi, (_, alt, url, title) => {
                const safe = safeUrl(url);
                if (!safe) return `${alt}`;
                const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
                return token(`<img src="${escapeHtml(safe)}" alt="${escapeHtml(alt)}"${titleAttr} style="max-width:100%;height:auto;" />`);
            });
            text = text.replace(/\[([^\]]+)\]\((https?:[^\s)]+|mailto:[^\s)]+)(?:\s+["']([^"']*)["'])?\)/gi, (_, label, url, title) => {
                const safe = safeUrl(url);
                if (!safe) return label;
                const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
                return token(`<a href="${escapeHtml(safe)}"${titleAttr} style="color:#2563eb;text-decoration:underline;">${label}</a>`);
            });
            text = text.replace(/`([^`]+)`/g, (_, code) => token(`<code style="background:#f1f5f9;color:#0f172a;padding:2px 4px;border-radius:3px;font-size:12px;">${code}</code>`));
            text = text
                .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
                .replace(/__(.+?)__/g, '<strong>$1</strong>')
                .replace(/~~(.+?)~~/g, '<del>$1</del>')
                .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>')
                .replace(/(^|[^_])_([^_\n]+)_(?!_)/g, '$1<em>$2</em>');

            return text.replace(/\u0000(\d+)\u0000/g, (_, index) => tokens[Number(index)] || '');
        };

        const closeCurrentList = () => {
            const current = listStack.pop();
            if (!current) return;
            if (current.itemOpen) html += '</li>\n';
            html += `</${current.type}>\n`;
        };
        const closeList = () => {
            while (listStack.length) closeCurrentList();
        };
        const openList = (type, indent) => {
            const listStyle = type === 'ol' ? 'list-style-position:outside;' : '';
            html += `<${type} style="margin:6px 0;padding-left:20px;${listStyle}${bodyFont}font-size:13px;line-height:1.6;">\n`;
            listStack.push({ type, indent, itemOpen: false });
        };
        const closeTable = () => {
            if (inTable) {
                html += '</table>\n';
                inTable = false;
                tableHeaderDone = false;
            }
        };
        const closeBlocks = () => {
            closeList();
            closeTable();
        };

        for (let i = 0; i < lines.length; i++) {
            const rawLine = lines[i];
            const line = rawLine.trim();

            if (inCodeBlock) {
                if (/^\s*```/.test(line)) {
                    html += '</code></pre>\n';
                    inCodeBlock = false;
                    codeLanguage = '';
                } else {
                    // Keep code literal; do not let Markdown syntax leak into rich copy.
                    html += `${escapeHtml(rawLine)}\n`;
                }
                continue;
            }

            const fence = line.match(/^```\s*([\w-]*)\s*$/);
            if (fence) {
                closeBlocks();
                inCodeBlock = true;
                codeLanguage = fence[1] || '';
                const languageClass = codeLanguage ? ` class="language-${escapeHtml(codeLanguage)}"` : '';
                html += `<pre style="${bodyFont}background:#f8fafc;color:#0f172a;padding:10px 12px;border:1px solid #e2e8f0;border-radius:4px;white-space:pre-wrap;overflow-wrap:anywhere;"><code${languageClass}>`;
                continue;
            }

            // GFM tables. The separator row is consumed instead of being copied.
            if (line.startsWith('|') && line.endsWith('|')) {
                const cells = line.slice(1, -1).split('|').map(c => c.trim());
                if (cells.length && cells.every(c => /^:?-{3,}:?$/.test(c))) {
                    tableHeaderDone = true;
                    continue;
                }
                closeList();
                if (!inTable) {
                    inTable = true;
                    tableHeaderDone = false;
                    html += `<table style="border-collapse:collapse;width:100%;margin:12px 0;${bodyFont}font-size:13px;">\n`;
                }
                const tag = tableHeaderDone ? 'td' : 'th';
                const cellStyle = tableHeaderDone
                    ? 'border:1px solid #cbd5e1;padding:8px 12px;text-align:left;'
                    : 'border:1px solid #cbd5e1;padding:8px 12px;background:#f8fafc;font-weight:600;text-align:left;';
                html += `  <tr>${cells.map(c => `<${tag} style="${cellStyle}">${formatInline(c)}</${tag}>`).join('')}</tr>\n`;
                continue;
            }
            closeTable();

            // Preserve Markdown list nesting in the rich clipboard output. The
            // editor preview also derives hierarchy from leading indentation,
            // so do not trim this line before parsing it.
            const listMatch = rawLine.match(/^([ \t]*)([-*+]|\d+[.)])([ \t]+)(.*)$/);
            if (listMatch) {
                const indent = listMatch[1].replace(/\t/g, '    ').length;
                const nextListType = /^[-*+]$/.test(listMatch[2]) ? 'ul' : 'ol';

                while (listStack.length && indent < listStack[listStack.length - 1].indent) {
                    closeCurrentList();
                }

                if (!listStack.length) {
                    openList(nextListType, indent);
                } else {
                    const current = listStack[listStack.length - 1];
                    if (indent === current.indent) {
                        if (current.type !== nextListType) {
                            closeCurrentList();
                            openList(nextListType, indent);
                        } else if (current.itemOpen) {
                            html += '</li>\n';
                            current.itemOpen = false;
                        }
                    } else if (indent > current.indent) {
                        // A deeper list is nested inside the previous <li>.
                        openList(nextListType, indent);
                    }
                }

                const current = listStack[listStack.length - 1];
                let item = listMatch[4];
                item = item.replace(/^\[[ xX]\]\s+/, '');
                html += `  <li>${formatInline(item)}`;
                current.itemOpen = true;
                continue;
            }

            if (!line) {
                closeList();
                continue;
            }

            // Blockquotes can span multiple consecutive lines.
            if (/^>\s?/.test(line)) {
                closeList();
                const quoteLines = [];
                while (i < lines.length && /^\s*>/.test(lines[i])) {
                    quoteLines.push(lines[i].replace(/^\s*>\s?/, '').trim());
                    i++;
                }
                i--;
                html += `<blockquote style="margin:8px 0;padding:4px 12px;border-left:3px solid #cbd5e1;color:#475569;${bodyFont}">${quoteLines.map(formatInline).join('<br>')}</blockquote>\n`;
                continue;
            }

            if (/^(?:---+|\*\*\*+|___+)\s*$/.test(line)) {
                closeList();
                html += '<hr style="border:none;border-top:1px solid #e2e8f0;margin:16px 0;" />\n';
                continue;
            }

            const heading = line.match(/^(#{1,6})\s+(.+?)\s*$/);
            if (heading) {
                closeList();
                const level = heading[1].length;
                const headingText = heading[2].replace(/\s+#+\s*$/, '');
                const headingStyles = {
                    1: 'color:#0f172a;font-size:18px;font-weight:700;margin:16px 0 8px 0;',
                    2: 'color:#1e293b;font-size:15px;font-weight:700;margin:14px 0 6px 0;',
                    3: 'color:#334155;font-size:13px;font-weight:600;margin:12px 0 4px 0;',
                    4: 'color:#475569;font-size:13px;font-weight:600;margin:10px 0 4px 0;',
                    5: 'color:#475569;font-size:12px;font-weight:600;margin:8px 0 4px 0;',
                    6: 'color:#64748b;font-size:12px;font-weight:600;margin:8px 0 4px 0;',
                };
                html += `<h${level} style="${headingStyles[level]}${bodyFont}">${formatInline(headingText)}</h${level}>\n`;
                continue;
            }

            closeList();

            html += `<p style="margin:6px 0;${bodyFont}font-size:13px;line-height:1.6;color:#1e293b;">${formatInline(line)}</p>\n`;
        }

        closeBlocks();
        if (inCodeBlock) html += '</code></pre>\n';
        return `<div style="${bodyFont}">${html}</div>`;
    }

    _richHtmlToPlainText(html) {
        const container = document.createElement('div');
        container.innerHTML = html;

        const lines = [];
        const blockTags = new Set([
            'ADDRESS', 'ARTICLE', 'ASIDE', 'DIV', 'DL', 'FIGCAPTION', 'FIGURE',
            'FOOTER', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER', 'MAIN',
            'NAV', 'P', 'PRE', 'SECTION', 'TABLE', 'TR', 'BLOCKQUOTE',
        ]);

        const normalizeInlineText = (value) => String(value || '')
            .replace(/\u00a0/g, ' ')
            .replace(/[ \t]+/g, ' ')
            .replace(/\s*\n\s*/g, ' ')
            .trim();

        const directText = (node) => {
            let value = '';
            for (const child of node.childNodes || []) {
                if (child.nodeType === Node.TEXT_NODE) {
                    value += child.nodeValue || '';
                } else if (child.nodeType === Node.ELEMENT_NODE) {
                    const tag = child.tagName;
                    if (tag === 'UL' || tag === 'OL') continue;
                    if (tag === 'BR') {
                        value += '\n';
                    } else {
                        value += directText(child);
                    }
                }
            }
            return value;
        };

        const appendText = (value, prefix = '') => {
            const text = String(value || '').replace(/\r\n?/g, '\n').trim();
            if (!text) return;
            text.split('\n').forEach((line) => {
                const normalized = normalizeInlineText(line);
                if (normalized) lines.push(`${prefix}${normalized}`);
            });
        };

        const renderList = (list, depth) => {
            const ordered = list.tagName === 'OL';
            let index = 0;
            for (const item of Array.from(list.children)) {
                if (item.tagName !== 'LI') continue;
                index += 1;
                const itemText = normalizeInlineText(directText(item));
                const marker = ordered ? `${index}.` : '•';
                if (itemText) lines.push(`${'    '.repeat(depth)}${marker} ${itemText}`);
                for (const child of Array.from(item.children)) {
                    if (child.tagName === 'UL' || child.tagName === 'OL') {
                        renderList(child, depth + 1);
                    }
                }
            }
        };

        const renderTable = (table) => {
            for (const row of Array.from(table.rows || [])) {
                const cells = Array.from(row.cells || [])
                    .map((cell) => normalizeInlineText(directText(cell)))
                    .filter(Boolean);
                if (cells.length) lines.push(cells.join('\t'));
            }
        };

        const renderBlocks = (parent) => {
            for (const child of Array.from(parent.childNodes || [])) {
                if (child.nodeType === Node.TEXT_NODE) {
                    appendText(child.nodeValue);
                    continue;
                }
                if (child.nodeType !== Node.ELEMENT_NODE) continue;

                const tag = child.tagName;
                if (tag === 'UL' || tag === 'OL') {
                    renderList(child, 0);
                } else if (tag === 'TABLE') {
                    renderTable(child);
                } else if (tag === 'HR') {
                    lines.push('---');
                } else if (tag === 'PRE') {
                    appendText(child.textContent);
                } else if (tag === 'BLOCKQUOTE') {
                    appendText(directText(child), '> ');
                } else if (tag === 'DIV') {
                    renderBlocks(child);
                } else if (blockTags.has(tag)) {
                    appendText(directText(child));
                } else {
                    appendText(directText(child));
                }
            }
        };

        renderBlocks(container);
        return lines.join('\n').trim();
    }

    async _writeRichClipboard(html) {
        const plainText = this._richHtmlToPlainText(html);
        if (window.ClipboardItem && navigator.clipboard?.write) {
            const textBlob = new Blob([plainText], { type: 'text/plain' });
            const htmlBlob = new Blob([html], { type: 'text/html' });
            await navigator.clipboard.write([
                new ClipboardItem({
                    'text/plain': textBlob,
                    'text/html': htmlBlob,
                })
            ]);
            return;
        }

        // Safari/Tauri versions without ClipboardItem can still copy rich HTML by
        // copying a temporary contenteditable element instead of falling back to Markdown.
        const helper = document.createElement('div');
        helper.contentEditable = 'true';
        helper.innerHTML = html;
        helper.style.position = 'fixed';
        helper.style.left = '-100000px';
        helper.style.top = '0';
        helper.style.opacity = '0';
        document.body.appendChild(helper);
        const selection = window.getSelection();
        const range = document.createRange();
        range.selectNodeContents(helper);
        selection?.removeAllRanges();
        selection?.addRange(range);
        try {
            if (!document.execCommand('copy')) throw new Error('Rich clipboard copy is unavailable');
        } finally {
            selection?.removeAllRanges();
            helper.remove();
        }
    }

    _resolveTemplateForCategory(categoryValue) {
        if (!categoryValue) return null;
        const category = (this._projectRegistry?.categories || [])
            .find(item => item.name === categoryValue || item.id === categoryValue);
        if (!category) return null;

        const templateIds = new Set(this._getStoredMinutesTemplates().map(template => template.id));
        return category.template_id && templateIds.has(category.template_id)
            ? category.template_id
            : 'standard';
    }

    _resolveTemplateForSession(sessionData) {
        const templateIds = new Set(this._getStoredMinutesTemplates().map(template => template.id));
        if (sessionData.meeting_minutes_template_id && templateIds.has(sessionData.meeting_minutes_template_id)) {
            return sessionData.meeting_minutes_template_id;
        }
        if (sessionData.category) {
            return this._resolveTemplateForCategory(sessionData.category) || 'standard';
        }
        const scope = sessionData.scope || 'work';
        return scope === 'personal' && templateIds.has('personal') ? 'personal' : 'standard';
    }

    _getPresetMinutesTemplate(templateId, lang = 'en') {
        const templates = this._getStoredMinutesTemplates();
        const standard = templates.find(template => template.id === 'standard')
            || this._buildLegacyMinutesTemplates().find(template => template.id === 'standard');
        const selected = templates.find(template => template.id === templateId) || standard;
        const content = selected?.translations?.[lang];
        if (typeof content === 'string' && content.trim()) return content;
        const fallback = standard?.translations?.[lang];
        if (typeof fallback === 'string' && fallback.trim()) return fallback;
        return this._defaultMinutesTemplateContent('standard', lang);
    }

    _buildMeetingMinutesPrompt(sessionData, targetLang = 'en') {
        const title = sessionData.title || sessionData.id;
        const createdAt = sessionData.created_at || '';
        const durationMin = Math.round((sessionData.duration_sec || 0) / 60);
        const useNotes = settingsManager.get().meeting_minutes_use_notes !== false;
        const notes = useNotes ? (sessionData.notes?.trim() || '(Không có ghi chú riêng)') : '';

        const logLines = [];
        for (const chunk of (sessionData.chunks || [])) {
            for (const seg of (chunk.segments || [])) {
                const ts = seg.ts ? `[${seg.ts}] ` : '';
                const spk = seg.speaker ? `(Speaker ${seg.speaker}) ` : '';
                const src = (seg.src || '').trim();
                const tgt = (seg.tgt || '').trim();
                if (tgt) {
                    logLines.push(`${ts}${spk}${tgt}${src ? ` (Gốc: ${src})` : ''}`);
                } else if (src) {
                    logLines.push(`${ts}${spk}${src}`);
                }
            }
        }
        const transcriptText = logLines.join('\n');

        const templateId = this._resolveTemplateForSession(sessionData);
        let template = this._getPresetMinutesTemplate(templateId, targetLang);

        if (targetLang === 'ja') {
            template = template
                .replace(/\{\{title\}\}/g, title)
                .replace(/\{\{date\}\}/g, createdAt)
                .replace(/\{\{duration\}\}/g, String(durationMin))
                .replace(/\{\{participants\}\}/g, '(発言ログやメモから判明する参加者・発言者、または想定される担当者)');

            const sourceTextJa = useNotes
                ? '会議情報、ユーザーの手書きメモ、および会議のリアルタイム発言ログ'
                : '会議情報と会議のリアルタイム発言ログのみ（手書きメモは使用しない）';
            let personaJa = `あなたはプロフェッショナルな議事録作成アシスタントです。\n以下の${sourceTextJa}をもとに、クライアントや関係者にそのまま共有・送信できる高品質で正式な「会議議事録（Meeting Minutes）」を日本語のMarkdown形式で作成してください。`;
            if (templateId === 'tech') {
                personaJa = `あなたはシニアITアーキテクト／テクニカルリードのアシスタントです。\n以下の${sourceTextJa}をもとに、開発チームや関係者にそのまま共有・実装できる高精度な「技術議事録・アーキテクチャ設計メモ（Technical Sync Minutes）」を日本語のMarkdown形式で作成してください。`;
            } else if (templateId === 'one_on_one') {
                personaJa = `あなたはプロフェッショナルなメンター／人事コーチ・マネージャーです。\n以下の${sourceTextJa}をもとに、信頼関係を築きメンバーの成長とアクションを促す客観的で温かみのある「1on1面談記録（1-on-1 Notes）」を日本語のMarkdown形式で作成してください。`;
            } else if (templateId === 'personal') {
                personaJa = `あなたは思慮深い自己啓発パートナー兼学習ノート整理アシスタントです。\n以下の${sourceTextJa}をもとに、今後の自己研鑽や行動に活かせる整理された「個人メモ・学習まとめ（Personal Notes）」を日本語のMarkdown形式で作成してください。`;
            }

            const notesSectionJa = useNotes
                ? `【参加者の手書きメモ】\n${notes}`
                : '【手書きメモ】\n使用しない（Meeting Minutes は発言・翻訳ログのみを根拠とします）';

            return `${personaJa}

【会議基本情報】
- 会議名: ${title}
- 日時: ${createdAt}
- 所要時間: 約 ${durationMin} 分
${notesSectionJa}

【発言・翻訳ログ】
${transcriptText}

---

【出力フォーマット（必ず以下のテンプレート構造・見出しに厳格に従って記述してください）】

${template}

※客観的かつ簡潔・明瞭なビジネス日本語（「です・ます」調）で作成してください。`;
        }

        if (targetLang === 'en') {
            // English: reuse the Vietnamese template structure, instruct the model
            // to write professional English minutes with translated headings.
            template = template
                .replace(/\{\{title\}\}/g, title)
                .replace(/\{\{date\}\}/g, createdAt)
                .replace(/\{\{duration\}\}/g, String(durationMin))
                .replace(/\{\{participants\}\}/g, '(Participants/speakers identified from the logs or notes)');

            const sourceTextEn = useNotes
                ? "the meeting info, the participant's handwritten notes, and the full dialogue/translation log"
                : 'the meeting info and the full dialogue/translation log only (do not use handwritten notes)';
            let personaEn = `You are a professional meeting-minutes assistant.\nBelow is ${sourceTextEn} recorded during the meeting:`;
            let actionEn = 'Analyze everything thoroughly and draft FORMAL, CONCISE MEETING MINUTES in professional English Markdown, following the STRUCTURE of the TEMPLATE BELOW (translate its headings into natural English):';

            if (templateId === 'tech') {
                personaEn = `You are a senior IT architect / tech-lead assistant.\nBelow is ${sourceTextEn} for the architecture/technology discussion:`;
                actionEn = 'Analyze the solutions in depth and draft a formal TECHNICAL SYNC / ARCHITECTURE MINUTES document in professional English Markdown, following the STRUCTURE of the TEMPLATE BELOW (translate its headings into natural English):';
            } else if (templateId === 'one_on_one') {
                personaEn = `You are an empathetic people manager, mentor and internal coach.\nBelow is ${sourceTextEn} for the 1-on-1 meeting:`;
                actionEn = 'Summarize objectively and constructively, and draft 1-ON-1 MEETING NOTES in professional English Markdown, following the STRUCTURE of the TEMPLATE BELOW (translate its headings into natural English):';
            } else if (templateId === 'personal') {
                personaEn = `You are a thoughtful self-development companion and personal knowledge assistant.\nBelow is ${sourceTextEn} for the personal session:`;
                actionEn = 'Distill the core lessons and draft a concise, practical PERSONAL NOTES & SUMMARY in professional English Markdown, following the STRUCTURE of the TEMPLATE BELOW (translate its headings into natural English):';
            }

            const notesSectionEn = useNotes
                ? `【HANDWRITTEN NOTES】\n${notes}`
                : '【HANDWRITTEN NOTES】\nNot used (base the output only on the dialogue/translation log)';

            return `${personaEn}

【MEETING INFO】
- Title: ${title}
- Started at: ${createdAt}
- Duration: about ${durationMin} minutes
${notesSectionEn}

【DIALOGUE & TRANSLATION LOG】
${transcriptText}

---

${actionEn}

${template}

Note: use a formal, clear, professional business tone.`;
        }

        // Default: Vietnamese
        template = template
            .replace(/\{\{title\}\}/g, title)
            .replace(/\{\{date\}\}/g, createdAt)
            .replace(/\{\{duration\}\}/g, String(durationMin))
            .replace(/\{\{participants\}\}/g, '(Tổng hợp tên người nói hoặc các bên tham gia dựa theo hội thoại/ghi chú)');

        const sourceTextVi = useNotes
            ? 'thông tin cuộc họp, ghi chú viết tay của người tham gia và toàn bộ dữ liệu đối thoại/bản dịch'
            : 'thông tin cuộc họp và toàn bộ dữ liệu đối thoại/bản dịch (không sử dụng ghi chú viết tay)';
        let personaVi = `Bạn là một trợ lý thư ký cuộc họp chuyên nghiệp và sắc bén.\nDưới đây là ${sourceTextVi} ghi nhận được trong cuộc họp:`;
        let actionVi = 'Hãy phân tích toàn diện và soạn thảo một BẢN BIÊN BẢN CUỘC HỌP (MEETING MINUTES) chuẩn chỉnh, trang trọng và súc tích bằng Tiếng Việt theo ĐÚNG CẤU TRÚC MẪU (TEMPLATE) DƯỚI ĐÂY:';

        if (templateId === 'tech') {
            personaVi = `Bạn là một trợ lý kỹ thuật / Tech Lead chuyên nghiệp và giàu kinh nghiệm.\nDưới đây là ${sourceTextVi} về thảo luận kiến trúc/công nghệ trong cuộc họp:`;
            actionVi = 'Hãy phân tích sâu sắc các giải pháp và soạn thảo một BIÊN BẢN HỌP KỸ THUẬT & KIẾN TRÚC (TECHNICAL SYNC) chuẩn chỉnh bằng Tiếng Việt theo ĐÚNG CẤU TRÚC MẪU (TEMPLATE) DƯỚI ĐÂY:';
        } else if (templateId === 'one_on_one') {
            personaVi = `Bạn là một chuyên gia quản lý nhân sự, mentor và huấn luyện nội bộ giàu thấu cảm.\nDưới đây là ${sourceTextVi} trong buổi trao đổi 1-on-1:`;
            actionVi = 'Hãy tổng hợp khách quan, mang tính xây dựng và soạn thảo một BIÊN BẢN TRAO ĐỔI 1-ON-1 & ĐÁNH GIÁ bằng Tiếng Việt theo ĐÚNG CẤU TRÚC MẪU (TEMPLATE) DƯỚI ĐÂY:';
        } else if (templateId === 'personal') {
            personaVi = `Bạn là một người bạn đồng hành hỗ trợ phát triển bản thân và hệ thống hóa tri thức cá nhân.\nDưới đây là ${sourceTextVi} trong cuộc trao đổi/buổi học cá nhân:`;
            actionVi = 'Hãy đúc kết các bài học cốt lõi và soạn thảo một BẢN GHI CHÉP & TÓM TẮT CÁ NHÂN súc tích, thực tế bằng Tiếng Việt theo ĐÚNG CẤU TRÚC MẪU (TEMPLATE) DƯỚI ĐÂY:';
        }

        const notesSectionVi = useNotes
            ? `【GHI CHÚ VIẾT TAY (NOTES)】\n${notes}`
            : '【GHI CHÚ VIẾT TAY (NOTES)】\nKhông sử dụng (chỉ dùng lịch sử thoại và bản dịch làm căn cứ)';

        return `${personaVi}

【THÔNG TIN CUỘC HỌP】
- Tiêu đề: ${title}
- Thời gian bắt đầu: ${createdAt}
- Thời lượng: khoảng ${durationMin} phút
${notesSectionVi}

【LỊCH SỬ THOẠI & BẢN DỊCH】
${transcriptText}

---

${actionVi}

${template}

Lưu ý: Văn phong trang trọng, chuẩn mực công việc, rõ ràng, gãy gọn.`;
    }

    async _generateMinutesCore(sessionId, lang = 'en', onStatusUpdate = null) {
        const settings = settingsManager.get();
        const geminiKey = settings.gemini_api_key?.trim();
        const openaiKey = settings.openai_api_key?.trim();

        if (!geminiKey && !openaiKey) {
            throw new Error('Vui lòng cài đặt Gemini hoặc OpenAI API Key trong Cài đặt (⌘,) để tạo Meeting Minutes');
        }

        const res = await invoke('read_session', { id: sessionId });
        if (!res?.json) {
            throw new Error(`Không tìm thấy dữ liệu phiên ${sessionId}`);
        }

        const prompt = this._buildMeetingMinutesPrompt(res.json, lang);
        let resultText = '';

        if (geminiKey) {
            try {
                resultText = await this._callGeminiAi(geminiKey, prompt, onStatusUpdate);
            } catch (geminiErr) {
                if (openaiKey) {
                    console.warn('[App] Gemini không khả dụng, tự động chuyển sang OpenAI...', geminiErr);
                    if (onStatusUpdate) onStatusUpdate('Gemini quá tải, đang chuyển sang OpenAI gpt-4o-mini...');
                    resultText = await this._callOpenAi(openaiKey, prompt);
                } else {
                    throw geminiErr;
                }
            }
        } else {
            resultText = await this._callOpenAi(openaiKey, prompt);
        }

        if (resultText && resultText.trim()) {
            await invoke('update_session_meeting_minutes', {
                id: sessionId,
                minutes: resultText,
                lang,
            });

            if (this._currentViewedSession?.id === sessionId) {
                if (!this._loadedMinutes) this._loadedMinutes = {};
                this._loadedMinutes[lang] = resultText;
                if (this._currentSessionJson?.id === sessionId) this._currentSessionJson[`meeting_minutes_${lang}`] = resultText;
                this._updateMinutesBadges();
                if (this._activeMinutesLang === lang) {
                    this._renderCurrentMinutesSubtab();
                }
            }
            const title = res.json.title || sessionId;
            await this._exportToObsidian(sessionId, title, lang, resultText, false);
        }

        return resultText;
    }

    async _generateMeetingMinutesForSession(sessionId, targetLang = null) {
        const lang = targetLang || this._activeMinutesLang || 'en';
        const uiLocale = settingsManager.get().app_language;
        const loadingEl = document.getElementById('minutes-loading');
        const emptyEl = document.getElementById('minutes-empty');
        const editorContainer = document.getElementById('session-minutes-editor-container');
        const loadingText = document.getElementById('minutes-loading-text');
        const regenBtn = document.getElementById('btn-minutes-regenerate');
        const emptyBtn = document.getElementById('btn-minutes-generate-empty');

        if (this._currentViewedSession?.id === sessionId) {
            if (loadingEl) loadingEl.style.display = 'flex';
            if (emptyEl) emptyEl.style.display = 'none';
            if (editorContainer) editorContainer.style.display = 'none';
            if (loadingText) loadingText.textContent = tForLocale(uiLocale, 'session.minutesAnalyzingLang', { lang: tForLocale(uiLocale, `lang.name.${lang}`) });
            if (regenBtn) {
                regenBtn.disabled = true;
                regenBtn.innerHTML = `<span class="retranscript-spinner-inline"></span> ${this._esc(tForLocale(uiLocale, 'session.minutesGeneratingBtn'))}`;
            }
            if (emptyBtn) {
                emptyBtn.disabled = true;
                emptyBtn.innerHTML = `<span class="retranscript-spinner-inline"></span> ${this._esc(tForLocale(uiLocale, 'session.minutesGeneratingBtn'))}`;
            }
        }

        const settings = settingsManager.get();
        const geminiKey = settings.gemini_api_key?.trim();
        const openaiKey = settings.openai_api_key?.trim();

        if (!geminiKey && !openaiKey) {
            if (loadingEl) loadingEl.style.display = 'none';
            if (regenBtn) {
                regenBtn.disabled = false;
                regenBtn.innerHTML = this._getMinutesRegenerateButtonMarkup();
            }
            if (emptyBtn) {
                emptyBtn.disabled = false;
                emptyBtn.innerHTML = this._esc(tForLocale(uiLocale, 'session.minutesGenerateEmpty'));
            }
            this._renderCurrentMinutesSubtab();
            this._showToast(tForLocale(uiLocale, 'session.minutesApiKeyRequired'), 'error');
            return;
        }

        // Initialize floating bar
        let currentPct = 15;
        this._activeMinutesGeneration = {
            id: sessionId,
            lang,
            timer: null,
        };
        this._setMinutesProgress(tForLocale(uiLocale, 'minutes.progress.analyzing'), currentPct, lang);

        const progressTimer = setInterval(() => {
            if (currentPct < 90) {
                currentPct += (currentPct < 60 ? 5 : 2);
                this._setMinutesProgress(tForLocale(uiLocale, 'minutes.progress.drafting'), currentPct, lang);
            }
        }, 900);
        this._activeMinutesGeneration.timer = progressTimer;

        try {
            const onStatusUpdate = (msg) => {
                let localized = tForLocale(uiLocale, 'minutes.progress.drafting');
                const retry = msg.match(/^Đang gọi (.+?)(?: \(thử lại lần (\d+)\))?\.\.\.$/);
                const overloaded = msg.match(/^(.+?) quá tải tạm thời \((\d+)\), thử lại sau ([\d.]+)s\.\.\.$/);
                if (retry) {
                    const attemptText = retry[2]
                        ? tForLocale(uiLocale, 'minutes.progress.retryAttempt', { attempt: retry[2] })
                        : '';
                    localized = tForLocale(uiLocale, 'minutes.progress.retryingModel', { model: retry[1], attemptText });
                }
                else if (overloaded) localized = tForLocale(uiLocale, 'minutes.progress.modelOverloaded', { model: overloaded[1], status: overloaded[2], seconds: overloaded[3] });
                else if (msg === 'Gemini quá tải, đang chuyển sang OpenAI gpt-4o-mini...') localized = tForLocale(uiLocale, 'minutes.progress.fallbackOpenAI');
                if (loadingText) loadingText.textContent = localized;
                this._setMinutesProgress(localized, Math.max(currentPct, 50), lang);
            };

            await this._generateMinutesCore(sessionId, lang, onStatusUpdate);

            clearInterval(progressTimer);
            this._showMinutesCompleted(sessionId, lang);

            if (this._currentViewedSession?.id === sessionId) {
                await this._switchMinutesSubtab(lang);
            }
            this._showToast(tForLocale(uiLocale, 'session.minutesSavedSuccess', { lang: tForLocale(uiLocale, `lang.name.${lang}`) }), 'success');
        } catch (err) {
            clearInterval(progressTimer);
            this._hideMinutesProgress();
            console.error('[App] _generateMeetingMinutesForSession error:', err);
            if (loadingEl) loadingEl.style.display = 'none';
            this._renderCurrentMinutesSubtab();
            const errMsg = err.message || String(err);
            if (errMsg.includes('503') || errMsg.includes('high demand') || errMsg.includes('quá tải')) {
                this._showToast(tForLocale(uiLocale, 'session.minutesAiOverloaded'), 'error');
            } else {
                this._showToast(tForLocale(uiLocale, 'session.minutesGenerateError', { error: errMsg }), 'error');
            }
        } finally {
            if (regenBtn) {
                regenBtn.disabled = false;
                regenBtn.innerHTML = this._getMinutesRegenerateButtonMarkup();
            }
            if (emptyBtn) {
                emptyBtn.disabled = false;
                emptyBtn.innerHTML = this._esc(tForLocale(uiLocale, 'session.minutesGenerateEmpty'));
            }
        }
    }

    _setMinutesAutosaveStatus(key) {
        const status = document.getElementById('session-minutes-autosave-status');
        if (status) {
            const locale = settingsManager.get().app_language;
            const visibleKey = this._activeSessionTab === 'minutes' ? key : '';
            status.textContent = visibleKey ? tForLocale(locale, visibleKey) : '';
            status.classList.toggle('is-visible', Boolean(visibleKey));
        }
    }

    _setNotesAutosaveStatus(key) {
        const status = document.getElementById('session-notes-autosave-status');
        if (!status) return;
        const visibleKey = this._activeSessionTab === 'notes' ? key : '';
        status.textContent = visibleKey ? t(visibleKey) : '';
        status.classList.toggle('is-visible', Boolean(visibleKey));
    }

    _scheduleNotesAutosave(content) {
        const current = this._currentViewedSession;
        if (!current || current.isLegacy || this._suppressNotesAutosave) return;
        const snapshot = { id: current.id, notes: content };
        this._pendingNotesAutosave = snapshot;
        if (this._currentSessionJson?.id === current.id) this._currentSessionJson.notes = content;
        this._setNotesAutosaveStatus('session.notesAutosavePending');
        clearTimeout(this._notesAutosaveTimer);
        this._notesAutosaveTimer = setTimeout(() => {
            this._notesAutosaveTimer = null;
            this._flushNotesAutosave();
        }, 700);
    }

    async _flushNotesAutosave() {
        clearTimeout(this._notesAutosaveTimer);
        this._notesAutosaveTimer = null;
        const snapshot = this._pendingNotesAutosave;
        this._pendingNotesAutosave = null;
        if (!snapshot) return this._notesAutosaveQueue;
        this._notesAutosaveQueue = this._notesAutosaveQueue
            .catch(() => {})
            .then(async () => {
                if (this._currentViewedSession?.id === snapshot.id) this._setNotesAutosaveStatus('session.notesAutosaving');
                await invoke('update_session_notes', { id: snapshot.id, notes: snapshot.notes });
                if (this._currentSessionJson?.id === snapshot.id) this._currentSessionJson.notes = snapshot.notes;
                if (this._currentViewedSession?.id === snapshot.id) this._setNotesAutosaveStatus('session.notesAutosaved');
            });
        try {
            await this._notesAutosaveQueue;
        } catch (err) {
            if (this._currentViewedSession?.id === snapshot.id) this._setNotesAutosaveStatus('session.notesAutosaveFailed');
            this._showToast(t('session.notesSaveError', { error: err }), 'error');
        }
    }

    _scheduleMinutesAutosave(content) {
        const current = this._currentViewedSession;
        if (!current || current.isLegacy || this._suppressMinutesAutosave) return;
        const lang = this._activeMinutesLang || 'en';
        const snapshot = { id: current.id, title: this._currentSessionJson?.title || current.id, lang, content };
        this._loadedMinutes ||= {};
        this._loadedMinutes[lang] = content;
        if (this._currentSessionJson?.id === current.id) this._currentSessionJson[`meeting_minutes_${lang}`] = content;
        this._updateMinutesBadges();
        this._pendingMinutesAutosave = snapshot;
        this._setMinutesAutosaveStatus('session.minutesAutosavePending');
        clearTimeout(this._minutesAutosaveTimer);
        this._minutesAutosaveTimer = setTimeout(() => {
            this._minutesAutosaveTimer = null;
            this._flushMinutesAutosave();
        }, 700);
    }

    async _flushMinutesAutosave() {
        clearTimeout(this._minutesAutosaveTimer);
        this._minutesAutosaveTimer = null;
        const snapshot = this._pendingMinutesAutosave;
        this._pendingMinutesAutosave = null;
        if (!snapshot) return this._minutesAutosaveQueue;
        this._minutesAutosaveQueue = this._minutesAutosaveQueue
            .catch(() => {})
            .then(async () => {
                if (this._currentViewedSession?.id === snapshot.id) this._setMinutesAutosaveStatus('session.minutesAutosaving');
                await invoke('update_session_meeting_minutes', {
                    id: snapshot.id,
                    minutes: snapshot.content,
                    lang: snapshot.lang,
                });
                if (this._currentSessionJson?.id === snapshot.id) {
                    this._currentSessionJson[`meeting_minutes_${snapshot.lang}`] = snapshot.content;
                }
                await this._exportToObsidian(snapshot.id, snapshot.title, snapshot.lang, snapshot.content, false, 'minutes', true);
                if (this._currentViewedSession?.id === snapshot.id) this._setMinutesAutosaveStatus('session.minutesAutosaved');
            });
        try {
            await this._minutesAutosaveQueue;
        } catch (err) {
            if (this._currentViewedSession?.id === snapshot.id) this._setMinutesAutosaveStatus('session.minutesAutosaveFailed');
            this._showToast(t('session.minutesSaveError', { error: err }), 'error');
        }
    }

    async _copyRichMeetingMinutes() {
        if (!this._sessionMinutesEditor) return;
        const md = this._sessionMinutesEditor.getContent();
        if (!md || !md.trim()) {
            this._showToast(t('session.minutesEmptyCopy'), 'info');
            return;
        }
        const html = this._markdownToRichHtml(md);
        try {
            await this._writeRichClipboard(html);
            this._showToast(t('session.minutesCopyHtmlSuccess'), 'success');
        } catch (err) {
            console.error('[App] _copyRichMeetingMinutes failed:', err);
            await navigator.clipboard.writeText(this._richHtmlToPlainText(html));
            this._showToast(t('session.minutesCopyTextSuccess'), 'success');
        }
    }

    async _copyRichNotes() {
        if (!this._sessionNotesEditor) return;
        const md = this._sessionNotesEditor.getContent();
        if (!md || !md.trim()) {
            this._showToast(t('session.notesEmptyCopy'), 'info');
            return;
        }
        const html = this._markdownToRichHtml(md);
        try {
            await this._writeRichClipboard(html);
            this._showToast(t('session.notesCopyHtmlSuccess'), 'success');
        } catch (err) {
            console.error('[App] _copyRichNotes failed:', err);
            await navigator.clipboard.writeText(this._richHtmlToPlainText(html));
            this._showToast(t('session.notesCopyTextSuccess'), 'success');
        }
    }

    async _openSession(id, isLegacy = false, { fromSearch = false } = {}) {
        if (this._currentViewedSession && !await this._resolveActiveSessionTextEdit()) return false;
        await this._flushNotesAutosave();
        await this._flushMinutesAutosave();
        this._sessionReturnToSearch = fromSearch;
        this._setSessionBackContext(fromSearch);
        this._exitSessionEditMode();

        const listPanel = document.getElementById('sessions-list-panel');
        const viewer = document.getElementById('session-viewer');
        const title = document.getElementById('session-viewer-title');
        const detailPlayer = document.querySelector('.session-player-detail');

        if (listPanel) listPanel.style.display = 'none';
        if (viewer) viewer.style.display = '';
        if (title) title.textContent = id;
        if (detailPlayer) {
            this._resetSessionPlayerElement(detailPlayer);
            detailPlayer.dataset.playerId = id;
            detailPlayer.dataset.legacy = isLegacy ? '1' : '0';
            detailPlayer.classList.toggle('is-disabled', isLegacy);
            const knownDuration = this._getSessionDuration(id);
            const toggle = detailPlayer.querySelector('[data-player-toggle]');
            const timeline = detailPlayer.querySelector('[data-player-timeline]');
            const duration = detailPlayer.querySelector('[data-player-duration]');
            if (toggle) toggle.disabled = isLegacy;
            if (timeline) {
                timeline.disabled = isLegacy;
                timeline.max = knownDuration;
            }
            if (duration) duration.textContent = this._formatPlayerTime(knownDuration);
        }
        this._currentViewedSession = { id, isLegacy };
        const cachedSession = (this._cachedSessions || []).find(item => item.id === id);
        this._currentSessionAudioState = {
            id,
            isLegacy,
            hasAudio: !isLegacy && Boolean(cachedSession?.has_audio),
            audioInfo: null,
            isExporting: this._exportingAudioId === id,
        };
        this._syncDetailAudioExportButton();
        this._syncDetailZipExportButton();
        this._selectedTranscriptVersion = 'current';
        const transcriptHistoryControl = document.getElementById('session-transcript-history-control');
        const transcriptHistorySelect = document.getElementById('session-transcript-version');
        if (transcriptHistoryControl) transcriptHistoryControl.style.display = 'none';
        if (transcriptHistorySelect) transcriptHistorySelect.innerHTML = '';
        this._sessionMinutesEditing = false;
        this._sessionNotesEditing = false;
        this._setSessionTextEditMode('minutes', false);
        this._setSessionTextEditMode('notes', false);
        this._setSessionTextEditMessage('minutes', '');
        this._setSessionTextEditMessage('notes', '');
        const notesEditButton = document.getElementById('btn-notes-edit-save');
        if (notesEditButton) notesEditButton.style.display = isLegacy ? 'none' : '';
        this._renderSessionObsidianButton();
        this._setMinutesAutosaveStatus('');
        this._syncSessionMiniPlayerUI();

        this._ensureSessionViewerEditorsMounted();

        const tabBtnMinutes = document.getElementById('tab-btn-minutes');
        const tabBtnNotes = document.getElementById('tab-btn-notes');

        try {
            if (isLegacy) {
                const text = await invoke('read_legacy_session', { id });
                const strippedText = this._stripNotesFromMarkdown(text);
                const logsContainer = document.getElementById('session-logs-editor-container');
                if (logsContainer) {
                    logsContainer.innerHTML = `<div class="session-logs-live session-logs-single"><section class="session-log-column" style="height:100%"><header class="panel-column-header"><span class="panel-header-title">${this._esc(t('session.rawLogTitle'))}</span><button type="button" class="panel-copy-btn btn-copy-source" data-copy-legacy-log title="${this._escAttr(t('session.copyRawLogTooltip'))}"><svg class="icon-copy-svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg></button></header><pre class="session-logs-legacy">${this._esc(strippedText)}</pre></section></div>`;
                    logsContainer.querySelector('[data-copy-legacy-log]')?.addEventListener('click', async (e) => {
                        const btn = e.currentTarget;
                        try {
                            await navigator.clipboard.writeText(strippedText);
                            this._showToast(t('session.copyRawLogSuccess'), 'success');
                            const orig = btn.innerHTML;
                            btn.innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#85e0a3" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>`;
                            setTimeout(() => { if (btn) btn.innerHTML = orig; }, 1500);
                        } catch (err) {
                            this._showToast(t('session.copyRawLogError', { error: err }), 'error');
                        }
                    });
                }
                if (title) title.textContent = id;
                if (tabBtnMinutes) tabBtnMinutes.style.display = 'none';
                if (tabBtnNotes) tabBtnNotes.style.display = 'none';
                const metaBar = document.getElementById('session-viewer-meta-bar');
                if (metaBar) metaBar.style.display = 'none';
                const editBtn = document.getElementById('btn-session-edit-metadata');
                if (editBtn) editBtn.style.display = 'none';
                document.getElementById('btn-session-retranscript').style.display = 'none';
                const editLangsBtnLegacy = document.getElementById('btn-session-edit-langs');
                if (editLangsBtnLegacy) editLangsBtnLegacy.style.display = 'none';
                const status = document.getElementById('session-retranscript-status');
                if (status) {
                    status.textContent = '';
                    status.style.display = 'none';
                }
                await this._switchSessionTab('logs');
            } else {
                if (tabBtnMinutes) tabBtnMinutes.style.display = '';
                if (tabBtnNotes) tabBtnNotes.style.display = '';
                const metaBar = document.getElementById('session-viewer-meta-bar');
                if (metaBar) metaBar.style.display = '';
                const editBtn = document.getElementById('btn-session-edit-metadata');
                if (editBtn) editBtn.style.display = '';
                document.getElementById('btn-session-retranscript').style.display = '';
                const editLangsBtn = document.getElementById('btn-session-edit-langs');
                if (editLangsBtn) editLangsBtn.style.display = '';

                const [result, audioInfo] = await Promise.all([
                    invoke('read_session', { id }),
                    invoke('get_session_audio_info', { id }).catch(() => null),
                ]);
                if (this._currentViewedSession?.id === id) {
                    this._currentSessionAudioState = {
                        id,
                        isLegacy: false,
                        hasAudio: Boolean(audioInfo?.file_path),
                        audioInfo,
                        isExporting: this._exportingAudioId === id,
                    };
                    this._syncDetailAudioExportButton();
                }
                const json = result.json;
                this._currentSessionJson = json;
                this._updateRetranscriptStatus(json);
                if (title) title.textContent = json.title || id;
                if (this._sessionAudioId === id) {
                    this._sessionAudioTitle = json.title || this._sessionAudioTitle;
                    this._syncSessionMiniPlayerUI();
                }
                await this._renderSessionViewerMetadata(json);

                if (this._activeRetranscribe?.id === id) {
                    const btn = document.getElementById('btn-session-retranscript');
                    if (btn && !this._activeRetranscribe.buttonsToDisable.includes(btn)) {
                        this._activeRetranscribe.buttonsToDisable.push(btn);
                        this._activeRetranscribe.originalTexts.push(this._getRetranscriptButtonMarkup());
                    }
                }

                // 1. Minutes Tab (JA / VI / EN Sub-tabs — luôn hiện cả 3)
                const mmJa = json.meeting_minutes_ja || (json.meeting_minutes_lang === 'ja' ? json.meeting_minutes : '') || '';
                const mmVi = json.meeting_minutes_vi || (json.meeting_minutes_lang === 'vi' ? json.meeting_minutes : '') || '';
                const mmEn = json.meeting_minutes_en || (json.meeting_minutes_lang === 'en' ? json.meeting_minutes : '') || '';
                this._loadedMinutes = {
                    ja: mmJa.trim(),
                    vi: mmVi.trim(),
                    en: mmEn.trim(),
                };

                this._updateMinutesBadges();

                const subtabJa = document.getElementById('subtab-btn-minutes-ja');
                const subtabVi = document.getElementById('subtab-btn-minutes-vi');
                const subtabEn = document.getElementById('subtab-btn-minutes-en');
                if (subtabJa) subtabJa.style.display = '';
                if (subtabVi) subtabVi.style.display = '';
                if (subtabEn) subtabEn.style.display = '';
                const appLocale = normalizeLocale(settingsManager.get().app_language);
                const targetLang = (json.target_lang || '').toLowerCase();
                const sourceLang = (json.source_lang || '').toLowerCase();

                let preferredSubtab = 'en';
                if (this._loadedMinutes[appLocale]) {
                    preferredSubtab = appLocale;
                } else if (targetLang && targetLang !== 'none' && targetLang !== 'off' && this._loadedMinutes[targetLang]) {
                    preferredSubtab = targetLang;
                } else if (sourceLang && this._loadedMinutes[sourceLang]) {
                    preferredSubtab = sourceLang;
                } else if (this._loadedMinutes.en) {
                    preferredSubtab = 'en';
                } else if (this._loadedMinutes.ja) {
                    preferredSubtab = 'ja';
                } else if (this._loadedMinutes.vi) {
                    preferredSubtab = 'vi';
                } else {
                    preferredSubtab = (appLocale === 'ja' || appLocale === 'vi') ? appLocale : 'en';
                }
                await this._switchMinutesSubtab(preferredSubtab);

                // 2. Notes Tab
                const notesText = json.notes || '';
                if (this._sessionNotesEditor) {
                    this._sessionNotesEditor.setImageAssets(json.note_images || []);
                    this._suppressNotesAutosave = true;
                    try {
                        this._sessionNotesEditor.setContent(notesText);
                    } finally {
                        this._suppressNotesAutosave = false;
                    }
                    this._sessionNotesEditor.setReadOnly(true);
                }
                // 3. Logs Tab — same single/dual layout as the Live transcript.
                this._renderSessionLogs(json);

                // Default Tab: if has any minutes -> 'minutes', otherwise -> 'logs'
                if (this._loadedMinutes.ja || this._loadedMinutes.vi || this._loadedMinutes.en) {
                    await this._switchSessionTab('minutes');
                } else {
                    await this._switchSessionTab('logs');
                }
            }
            return true;
        } catch (err) {
            console.error('[App] _openSession error:', err);
            this._showToast(t('session.readError', { error: err }), 'error');
            return false;
        }
    }

    _exitSessionEditMode() {
        this._isSessionEditing = false;
    }

    async _renderSessionViewerMetadata(json) {
        const badgesContainer = document.getElementById('session-viewer-badges');
        const addBtn = document.getElementById('btn-session-add-metadata');
        if (!badgesContainer) return;

        if (!json) {
            badgesContainer.innerHTML = '';
            if (addBtn) addBtn.style.display = 'none';
            return;
        }

        const reg = await this._loadProjectRegistry();
        const allCustomers = reg.customers || [];
        const allProjects = reg.projects || [];

        const customer = allCustomers.find(c => c.id === json.customer_id);
        const customerName = customer?.name || json.customer_name || '';

        const project = allProjects.find(p => p.id === json.project_id);
        const projectName = project?.name || json.project_name || '';
        const projectColor = project?.color || json.project_color || '';

        const category = json.category || '';
        const tags = Array.isArray(json.tags) ? json.tags : [];

        let badgesHtml = '';

        const scope = json.scope || (project && project.scope) || 'work';
        const isPersonal = scope === 'personal';
        const scopeBadge = isPersonal
            ? `<span class="scope-badge-personal" title="${this._escAttr(t('session.personalTooltip'))}">${this._esc(t('scope.personal'))}</span>`
            : `<span class="scope-badge-work" title="${this._escAttr(t('session.workTooltip'))}">${this._esc(t('scope.work'))}</span>`;

        badgesHtml += scopeBadge;

        if (customerName) {
            badgesHtml += `<span class="session-customer-badge" title="${this._escAttr(t('session.customerTooltip', { name: customerName }))}">🤝 ${this._esc(customerName)}</span>`;
        }

        if (projectName) {
            const colorStyle = projectColor
                ? `background:${this._escAttr(projectColor)}1f; border-color:${this._escAttr(projectColor)}55; color:${this._escAttr(projectColor)};`
                : '';
            badgesHtml += `<span class="session-project-badge" title="${this._escAttr(t('session.projectTooltip', { name: projectName }))}" style="${colorStyle}">🚀 ${this._esc(projectName)}</span>`;
        }

        if (category) {
            badgesHtml += `<span class="session-category-badge" title="${this._escAttr(t('session.categoryTooltip', { name: category }))}">🗂️ ${this._esc(category)}</span>`;
        }

        if (tags.length > 0) {
            badgesHtml += tags.map(tag => `<span class="session-tag-badge" title="${this._escAttr(t('session.tagTooltip', { name: tag }))}">#${this._esc(tag)}</span>`).join('');
        }

        badgesContainer.innerHTML = badgesHtml;

        const hasAnyMeta = Boolean(customerName || projectName || category || tags.length > 0);
        if (addBtn) {
            addBtn.style.display = hasAnyMeta ? 'none' : 'inline-flex';
        }
    }

    _formatSeconds(sec) {
        if (!sec) return '';
        const h = Math.floor(sec / 3600);
        const m = Math.floor((sec % 3600) / 60);
        if (h > 0) return `${h}h ${m}m`;
        if (m > 0) return `${m}m`;
        return `${sec}s`;
    }

    _syncDetailAudioExportButton() {
        const button = document.getElementById('btn-session-export-audio');
        if (!button) return;
        const state = this._currentSessionAudioState || {
            isLegacy: Boolean(this._currentViewedSession?.isLegacy),
            hasAudio: false,
            audioInfo: null,
            isExporting: false,
        };
        syncDetailAudioExportButton(
            button,
            {
                ...state,
                isExporting: Boolean(this._exportingAudioId && this._exportingAudioId === this._currentViewedSession?.id),
            },
            bytes => this._formatStorageBytes(bytes),
        );
    }

    _syncDetailZipExportButton() {
        const button = document.getElementById('btn-session-export-zip');
        if (!button) return;
        syncDetailZipExportButton(button, {
            isExporting: Boolean(this._exportingZipId && this._exportingZipId === this._currentViewedSession?.id),
        });
    }

    async _exportSessionZip(id) {
        if (!id || this._exportingZipId || this._exportingAudioId) return;
        const isActiveSession = id === sessionStore.id && (this.isRunning || this.isPaused);
        let versionIndex = null;
        if (this._currentViewedSession?.id === id) {
            await this._flushMinutesAutosave();
            await this._flushNotesAutosave();
            const selectedHistoryMatch = String(this._selectedTranscriptVersion || 'current').match(/^history:(\d+)$/);
            versionIndex = selectedHistoryMatch ? Number(selectedHistoryMatch[1]) : null;
        }
        return exportSessionZipAction({
            id,
            versionIndex,
            isActiveSession,
            invoke,
            showToast: (message, type) => this._showToast(message, type),
            onBusyChange: (busy) => {
                this._exportingZipId = busy ? id : null;
                this._syncDetailZipExportButton();
                document.querySelectorAll(`[data-export-zip-session="${CSS.escape(id)}"], .session-btn-action.export-zip[data-id="${CSS.escape(id)}"]`)
                    .forEach(button => {
                        button.disabled = busy;
                        button.setAttribute('aria-busy', busy ? 'true' : 'false');
                    });
            },
        });
    }

    async _exportSessionAudio(id, isLegacy = false) {
        if (!id || this._exportingAudioId || this._exportingZipId) return;
        const isActiveSession = id === sessionStore.id && (this.isRunning || this.isPaused);
        return exportSessionAudioAction({
            id,
            isLegacy,
            isActiveSession,
            invoke,
            showToast: (message, type) => this._showToast(message, type),
            onBusyChange: (busy) => {
                this._exportingAudioId = busy ? id : null;
                this._syncDetailAudioExportButton();
                document.querySelectorAll(`[data-export-audio-session="${CSS.escape(id)}"], .session-btn-action.export-audio[data-id="${CSS.escape(id)}"]`)
                    .forEach(button => {
                        button.disabled = busy;
                        button.setAttribute('aria-busy', busy ? 'true' : 'false');
                    });
            },
        });
    }

    async _exportCurrentSession(format) {
        const cur = this._currentViewedSession;
        if (!cur || cur.isLegacy) {
            this._showToast('Cannot export legacy sessions', 'error');
            return;
        }
        try {
            const cmd = format === 'srt' ? 'export_session_srt' : 'export_session_txt';
            const selectedHistoryMatch = String(this._selectedTranscriptVersion || 'current').match(/^history:(\d+)$/);
            const versionIndex = selectedHistoryMatch ? Number(selectedHistoryMatch[1]) : null;
            const text = await invoke(cmd, { id: cur.id, versionIndex });
            const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `${cur.id}.${format}`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
            this._showToast(`Exported .${format}`, 'success');
        } catch (err) {
            this._showToast(`Export failed: ${err}`, 'error');
        }
    }

    async _checkForUpdates() {
        // Dev builds use a separate bundle identifier and must not present the
        // public Release update controls.
        try {
            const identifier = await window.__TAURI__?.app?.getIdentifier?.();
            if (identifier?.startsWith('com.meetminder.desktop.dev')) {
                const updateSection = document.getElementById('section-update');
                if (updateSection) updateSection.style.display = 'none';
                return;
            }
        } catch (err) {
            console.warn('[Updater] Could not identify this build:', err);
        }

        updater.onUpdateFound = (version, notes) => {
            this._onUpdateAvailable(version, notes);
        };
        updater.onError = (err) => {
            const statusText = document.getElementById('update-status-text');
            if (statusText) statusText.textContent = t('updater.checkFailed', { error: err.message || err });
            this._showManualUpdateFallback();
        };
        updater.onCheckComplete = (hasUpdate) => {
            const checkBtn = document.getElementById('btn-check-update');
            if (checkBtn) checkBtn.classList.remove('spinning');
            if (!hasUpdate && !this._pendingUpdateVersion && !this._updateReadyVersion) {
                const statusText = document.getElementById('update-status-text');
                if (statusText) statusText.textContent = '✅ App is up to date';
            }
        };
        // Delay check slightly so app finishes loading first
        setTimeout(() => {
            const statusText = document.getElementById('update-status-text');
            const checkBtn = document.getElementById('btn-check-update');
            if (statusText && !this._updateReadyVersion && !this._isDownloadingUpdate) {
                statusText.textContent = 'Checking for updates...';
            }
            if (checkBtn && !this._updateReadyVersion && !this._isDownloadingUpdate) {
                checkBtn.classList.add('spinning');
            }
            updater.checkForUpdates();
        }, 3000);
    }

    _triggerUpdateCheck() {
        this._hideManualUpdateFallback();
        const statusText = document.getElementById('update-status-text');
        const checkBtn = document.getElementById('btn-check-update');
        if (statusText) statusText.textContent = 'Checking for updates...';
        if (checkBtn) checkBtn.classList.add('spinning');
        updater.checkForUpdates();
    }

    _showManualUpdateFallback() {
        const fallback = document.getElementById('update-fallback');
        const message = document.getElementById('update-fallback-text');
        const button = document.getElementById('btn-update-manual-download');
        if (message) message.textContent = t('updater.manualFallback');
        if (button) button.textContent = t('updater.downloadFromGithub');
        if (fallback) fallback.style.display = '';
    }

    _hideManualUpdateFallback() {
        const fallback = document.getElementById('update-fallback');
        if (fallback) fallback.style.display = 'none';
    }

    async _openManualUpdatePage() {
        try {
            await window.__TAURI__?.opener?.openUrl('https://github.com/tuyennq1001/meetminder/releases/latest');
        } catch (err) {
            console.warn('[Updater] Could not open GitHub Releases:', err);
            const statusText = document.getElementById('update-status-text');
            if (statusText) statusText.textContent = `⚠️ ${err?.message || err}`;
        }
    }

    _onUpdateAvailable(version, notes) {
        this._pendingUpdateVersion = version;

        // 1. Show badge on settings gear
        const badge = document.getElementById('settings-badge');
        if (badge) badge.style.display = '';

        // 2. Update About tab status
        const statusEl = document.getElementById('update-status');
        const statusText = document.getElementById('update-status-text');
        const actions = document.getElementById('update-actions');
        if (statusEl) statusEl.classList.add('has-update');
        if (statusText) statusText.textContent = t('updater.updateAvailable', { version });
        if (actions) actions.style.display = '';

        // 3. Tự động tải ngầm bản cập nhật (Phương án 3)
        if (this._updateReadyVersion === version) {
            this._onUpdateReady(version, notes);
        } else if (!this._isDownloadingUpdate) {
            if (updater.canDownloadInBackground()) {
                this._startBackgroundUpdateDownload(version, notes);
            } else {
                const btnText = document.getElementById('update-btn-text');
                const btn = document.getElementById('btn-do-update');
                const statusText = document.getElementById('update-status-text');
                if (btn) btn.disabled = false;
                if (btnText) btnText.textContent = t('updater.manualUpdateAction');
                if (statusText) statusText.textContent = t('updater.manualUpdateAvailable', { version });
            }
        }
    }

    async _startBackgroundUpdateDownload(version, notes) {
        if (this._isDownloadingUpdate || this._updateReadyVersion === version) return;
        this._isDownloadingUpdate = true;
        this._hideManualUpdateFallback();

        const btnText = document.getElementById('update-btn-text');
        const btn = document.getElementById('btn-do-update');
        const progressDiv = document.getElementById('update-progress');
        const progressFill = document.getElementById('update-progress-fill');
        const progressPct = document.getElementById('update-progress-pct');
        const statusText = document.getElementById('update-status-text');

        if (btn) btn.disabled = true;
        if (btnText) btnText.textContent = t('updater.downloadingBackground');
        if (progressDiv) progressDiv.style.display = '';
        if (statusText) statusText.textContent = t('updater.downloadingVersion', { version });

        try {
            console.log(`[Updater] Downloading v${version} in background...`);
            const installedDuringDownload = await updater.download((downloaded, total) => {
                if (total > 0) {
                    const pct = Math.round((downloaded / total) * 100);
                    if (progressFill) progressFill.style.width = `${pct}%`;
                    if (progressPct) progressPct.textContent = `${pct}%`;
                    if (btnText && this._isDownloadingUpdate) {
                        btnText.textContent = t('updater.downloadingPct', { pct });
                    }
                }
            });

            this._isDownloadingUpdate = false;
            this._updateInstalled = installedDuringDownload;
            this._updateReadyVersion = version;
            console.log(`[Updater] Update v${version} downloaded successfully!`);
            this._onUpdateReady(version, notes);
        } catch (err) {
            this._isDownloadingUpdate = false;
            console.warn('[Updater] Background download failed:', err);
            if (btn) btn.disabled = false;
            if (btnText) btnText.textContent = t('updater.retryDownload');
            if (statusText) statusText.textContent = t('updater.downloadFailed', { error: err?.message || err });
            this._showManualUpdateFallback();
        }
    }

    _onUpdateReady(version, notes) {
        // Cập nhật About tab
        const btnText = document.getElementById('update-btn-text');
        const btn = document.getElementById('btn-do-update');
        const progressDiv = document.getElementById('update-progress');
        const statusText = document.getElementById('update-status-text');

        if (btn) {
            btn.disabled = false;
            btn.classList.add('btn-ready-relaunch');
        }
        if (btnText) btnText.textContent = t('updater.restartApp');
        if (progressDiv) progressDiv.style.display = 'none';
        if (statusText) statusText.textContent = t('updater.downloadComplete', { version });

        // Nếu người dùng đang họp, hoãn hiển thị banner cho đến khi kết thúc họp
        if (this.isRunning) {
            this._pendingUpdateReadyBanner = version;
            console.log(`[Updater] Session is running, postponing update banner for v${version}`);
            return;
        }

        this._showUpdateReadyBanner(version);
    }

    _showUpdateReadyBanner(version) {
        // Không hiển thị lại nếu người dùng đã đóng thông báo trong phiên này
        if (sessionStorage.getItem(`update_banner_dismissed_${version}`) === 'true') {
            return;
        }

        const existing = document.getElementById('update-ready-banner');
        if (existing) existing.remove();

        const banner = document.createElement('div');
        banner.id = 'update-ready-banner';
        banner.className = 'update-ready-banner';
        banner.setAttribute('role', 'status');
        banner.setAttribute('aria-live', 'polite');

        banner.innerHTML = `
          <div class="update-banner-icon">🚀</div>
          <div class="update-banner-content">
            <div class="update-banner-title">${this._esc(t('updater.bannerTitle', { version }))}</div>
            <div class="update-banner-subtitle">${this._esc(t('updater.bannerSubtitle'))}</div>
          </div>
          <div class="update-banner-actions">
            <button id="btn-banner-relaunch" class="btn-update-relaunch" type="button">${this._esc(t('updater.bannerRelaunch'))}</button>
            <button id="btn-banner-later" class="btn-update-later" type="button">${this._esc(t('updater.bannerLater'))}</button>
            <button id="btn-banner-close" class="btn-update-close" title="${this._escAttr(t('updater.bannerCloseTitle'))}" type="button" aria-label="${this._escAttr(t('updater.bannerCloseTitle'))}">
              <svg width="12" height="12" viewBox="0 0 12 12"><path d="M2 2l8 8m0-8l-8 8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
            </button>
          </div>
        `;

        const stack = document.getElementById('floating-notification-stack');
        (stack || document.body).appendChild(banner);
        this._updateFloatingBarsPosition();
        this.notificationCenter?.upsert(`update:${version}`, {
            kind: 'update',
            status: 'info',
            title: t('updater.bannerTitle', { version }),
            detail: t('updater.bannerSubtitle'),
            actionLabel: t('updater.bannerRelaunch'),
            actionPayload: { type: 'relaunch_update' },
        });

        document.getElementById('btn-banner-relaunch')?.addEventListener('click', () => {
            this._relaunchApp();
        });

        document.getElementById('btn-banner-later')?.addEventListener('click', (event) => {
            if (event.currentTarget.dataset.action === 'manual-download') {
                this._openManualUpdatePage();
                return;
            }
            this._dismissUpdateBanner(version);
        });

        document.getElementById('btn-banner-close')?.addEventListener('click', () => {
            this._dismissUpdateBanner(version);
        });

        // Phím Escape đóng banner theo chuẩn UX Playbook
        if (!this._updateEscapeBound) {
            this._updateEscapeBound = true;
            document.addEventListener('keydown', (e) => {
                if (e.key === 'Escape') {
                    const currentBanner = document.getElementById('update-ready-banner');
                    if (currentBanner && !currentBanner.classList.contains('is-closing')) {
                        this._dismissUpdateBanner(this._updateReadyVersion || version);
                    }
                }
            });
        }
    }

    _dismissUpdateBanner(version) {
        if (version) {
            try {
                sessionStorage.setItem(`update_banner_dismissed_${version}`, 'true');
            } catch (_) {}
        }
        const banner = document.getElementById('update-ready-banner');
        if (banner) {
            banner.classList.add('is-closing');
            setTimeout(() => {
                banner.remove();
                this._updateFloatingBarsPosition();
            }, 250);
        }
    }

    async _relaunchApp() {
        if (this._isInstallingUpdate) return;
        if (this.isRunning) {
            const ok = confirm(t('app.restartDuringMeetingConfirm'));
            if (!ok) return;
        }

        this._isInstallingUpdate = true;
        this._hideManualUpdateFallback();
        const btnText = document.getElementById('update-btn-text');
        const updateButton = document.getElementById('btn-do-update');
        const bannerButton = document.getElementById('btn-banner-relaunch');
        if (updateButton) updateButton.disabled = true;
        if (bannerButton) {
            bannerButton.disabled = true;
            bannerButton.textContent = t('updater.bannerInstalling');
            bannerButton.setAttribute('aria-busy', 'true');
        }
        if (btnText) btnText.textContent = t('updater.installing');
        const statusText = document.getElementById('update-status-text');
        if (statusText) statusText.textContent = t('updater.installing');

        try {
            if (!this._updateInstalled) {
                await updater.install();
                this._updateInstalled = true;
            }

            const relaunch = window.__TAURI__?.process?.relaunch;
            if (relaunch) {
                await relaunch();
            } else {
                const invoke = window.__TAURI__?.core?.invoke;
                if (invoke) await invoke('plugin:process|restart');
            }
        } catch (restartErr) {
            console.warn('[Update] Install or restart failed:', restartErr);
            this._isInstallingUpdate = false;
            if (updateButton) updateButton.disabled = false;
            if (bannerButton) {
                bannerButton.disabled = false;
                bannerButton.removeAttribute('aria-busy');
                bannerButton.textContent = t('updater.bannerRetry');
            }
            if (btnText) btnText.textContent = t('updater.retryInstall');
            if (statusText) statusText.textContent = t('updater.installFailed', { error: restartErr?.message || restartErr });
            this._showManualUpdateFallback();
            const banner = document.getElementById('update-ready-banner');
            const bannerTitle = banner?.querySelector('.update-banner-title');
            const bannerSubtitle = banner?.querySelector('.update-banner-subtitle');
            const manualButton = document.getElementById('btn-banner-later');
            if (bannerTitle) bannerTitle.textContent = t('updater.failureTitle');
            if (bannerSubtitle) bannerSubtitle.textContent = t('updater.manualFallback');
            if (manualButton) {
                manualButton.textContent = t('updater.downloadFromGithub');
                manualButton.dataset.action = 'manual-download';
            }
        }
    }

    async _initAboutTab() {
        // App version
        try {
            const ver = await window.__TAURI__?.app?.getVersion?.();
            const verEl = document.getElementById('about-version');
            if (verEl && ver) {
                verEl.textContent = `v${ver}`;
            }
        } catch {
            // Keep HTML fallback v1.0.0
        }

        // Author contact
        document.getElementById('link-author-email')?.addEventListener('click', (e) => {
            e.preventDefault();
            window.__TAURI__?.opener?.openUrl('mailto:tuyennq.1001@gmail.com');
        });

        // GitHub links
        document.getElementById('link-github')?.addEventListener('click', (e) => {
            e.preventDefault();
            window.__TAURI__?.opener?.openUrl('https://github.com/tuyennq1001/meetminder');
        });
        document.getElementById('link-issues')?.addEventListener('click', (e) => {
            e.preventDefault();
            window.__TAURI__?.opener?.openUrl('https://github.com/tuyennq1001/meetminder/issues');
        });

        // Check for Updates button
        document.getElementById('btn-check-update')?.addEventListener('click', () => {
            this._triggerUpdateCheck();
        });

        document.getElementById('btn-update-manual-download')?.addEventListener('click', () => {
            this._openManualUpdatePage();
        });

        // Download & Install / Relaunch button
        document.getElementById('btn-do-update')?.addEventListener('click', async () => {
            if (this._updateReadyVersion) {
                await this._relaunchApp();
                return;
            }
            if (this._pendingUpdateVersion) {
                await this._startBackgroundUpdateDownload(this._pendingUpdateVersion);
            } else {
                this._triggerUpdateCheck();
            }
        });
    }

    _updateAudioMeter(pcmData) {
        if (!pcmData || pcmData.length === 0) {
            this._renderAudioMeter(0);
            return;
        }
        const bytes = pcmData instanceof Uint8Array ? pcmData : new Uint8Array(pcmData);
        const { percent } = this._calculateAudioRms(bytes);
        this._renderAudioMeter(percent);
        if (percent > 6) {
            this._resetInactivityTimer();
            if (this.isRunning && this.translationMode === 'gemini') {
                this._geminiLastAudioActivityAt = Date.now();
            }
        }
    }

    _calculateAudioRms(pcmBytes) {
        if (!pcmBytes || pcmBytes.length === 0) return { rms: 0, percent: 0 };
        const view = new DataView(pcmBytes.buffer, pcmBytes.byteOffset, pcmBytes.byteLength);
        const numSamples = Math.floor(pcmBytes.length / 2);
        if (numSamples === 0) return { rms: 0, percent: 0 };

        let sumSquares = 0;
        for (let i = 0; i < numSamples; i++) {
            const s = view.getInt16(i * 2, true) / 32768.0;
            sumSquares += s * s;
        }
        const rms = Math.sqrt(sumSquares / numSamples);
        const percent = Math.min(100, Math.round(Math.pow(rms * 5.0, 0.65) * 100));
        return { rms, percent };
    }

    _renderAudioMeter(percent) {
        // 1. Update mini status-bar VU meter
        const liveMeter = document.getElementById('live-audio-meter');
        if (liveMeter) {
            const bars = liveMeter.querySelectorAll('.vu-bar');
            if (bars && bars.length === 4) {
                bars[0].style.height = percent > 3 ? `${Math.min(100, Math.max(20, percent * 1.5))}%` : '20%';
                bars[1].style.height = percent > 20 ? `${Math.min(100, Math.max(20, percent * 1.2))}%` : '20%';
                bars[2].style.height = percent > 45 ? `${Math.min(100, Math.max(20, percent * 1.0))}%` : '20%';
                bars[3].style.height = percent > 70 ? `${Math.min(100, Math.max(20, percent * 0.9))}%` : '20%';

                bars.forEach(b => {
                    if (percent <= 3) b.style.background = 'rgba(255,255,255,0.2)';
                    else if (b.dataset.origBg) b.style.background = b.dataset.origBg;
                });
            }
        }

        // 2. Update Settings Audio Test Bar
        const testBar = document.getElementById('audio-test-meter-bar');
        const testText = document.getElementById('audio-test-level-text');
        if (testBar) {
            testBar.style.width = `${percent}%`;
        }
        if (testText) {
            testText.textContent = `${percent}%`;
        }
    }

    async _playPcmAudio(pcmBytes, sampleRate = 16000) {
        try {
            const AudioCtx = window.AudioContext || window.webkitAudioContext;
            if (!AudioCtx) return;
            const ctx = new AudioCtx({ sampleRate });
            if (ctx.state === 'suspended') {
                await ctx.resume();
            }
            const numSamples = Math.floor(pcmBytes.length / 2);
            if (numSamples === 0) return;
            const samples = new Float32Array(numSamples);
            const view = new DataView(pcmBytes.buffer, pcmBytes.byteOffset, numSamples * 2);
            for (let i = 0; i < numSamples; i++) {
                samples[i] = view.getInt16(i * 2, true) / 32768.0;
            }
            const buffer = ctx.createBuffer(1, numSamples, sampleRate);
            buffer.getChannelData(0).set(samples);
            const source = ctx.createBufferSource();
            source.buffer = buffer;
            source.connect(ctx.destination);
            source.start(0);
        } catch (e) {
            console.error('[Audio Playback] failed:', e);
        }
    }

    async _startAudioRecordingTest() {
        if (this._isAudioTesting) return;
        
        // If live monitoring is active, stop it first
        if (this._isLiveMonitoring) {
            this._isLiveMonitoring = false;
            const btnLive = document.getElementById('btn-test-mic-live');
            if (btnLive) btnLive.innerHTML = t('settings.engine.audioTestLive');
            try { await invoke('stop_capture'); } catch {}
            await new Promise(r => setTimeout(r, 100));
        }

        this._isAudioTesting = true;

        const statusEl = document.getElementById('audio-test-status');
        const btnRec = document.getElementById('btn-test-mic-rec');
        const originalBtnText = t('settings.engine.audioTestRec');

        if (statusEl) statusEl.textContent = t('settings.engine.audioTestStarting');
        if (btnRec) {
            btnRec.disabled = true;
            btnRec.innerHTML = t('settings.engine.audioTestRecording3s');
        }

        const recordedChunks = [];
        let totalRms = 0;
        let batchCount = 0;
        const testChannel = new window.__TAURI__.core.Channel();

        testChannel.onmessage = (pcmData) => {
            if (!this._isAudioTesting) return;
            const bytes = new Uint8Array(pcmData);
            recordedChunks.push(bytes);
            const level = this._calculateAudioRms(bytes);
            totalRms += level.rms;
            batchCount++;
            this._renderAudioMeter(level.percent);
        };

        const testSource = this.currentSource || document.querySelector('input[name="audio-source"]:checked')?.value || 'system';

        try {
            await invoke('start_capture', {
                source: testSource,
                channel: testChannel,
            });

            // Countdown 3 seconds
            for (let sec = 3; sec > 0; sec--) {
                if (statusEl) statusEl.textContent = t('settings.engine.audioTestCountdown', { source: testSource, sec });
                if (btnRec) btnRec.innerHTML = t('settings.engine.audioTestRecordingSec', { sec });
                await new Promise(r => setTimeout(r, 1000));
            }

            // Stop capture
            await invoke('stop_capture');
            this._renderAudioMeter(0);

            // Merge recorded chunks
            const totalBytes = recordedChunks.reduce((acc, c) => acc + c.length, 0);
            const merged = new Uint8Array(totalBytes);
            let offset = 0;
            for (const chunk of recordedChunks) {
                merged.set(chunk, offset);
                offset += chunk.length;
            }

            const avgRms = batchCount > 0 ? (totalRms / batchCount) : 0;
            console.log(`[Audio Test] Recorded ${totalBytes} bytes, avg RMS: ${avgRms.toFixed(5)}`);

            if (totalBytes === 0 || avgRms < 0.001) {
                if (statusEl) {
                    statusEl.innerHTML = `<span style="color: #ef4444; font-weight:600;">${t('settings.engine.audioTestSilent')}</span>`;
                }
                this._showToast(t('settings.engine.audioTestNoAudioToast'), 'error');
            } else {
                if (statusEl) {
                    statusEl.innerHTML = `<span style="color: #10b981; font-weight:600;">${t('settings.engine.audioTestPlaying')}</span>`;
                }
                if (btnRec) btnRec.innerHTML = t('settings.engine.audioTestPlayingBtn');
                await this._playPcmAudio(merged, 16000);

                const playDuration = Math.round(totalBytes / 32000 * 1000);
                setTimeout(() => {
                    if (statusEl) {
                        statusEl.innerHTML = `<span style="color: #10b981; font-weight:600;">${t('settings.engine.audioTestGood', { rms: (avgRms * 100).toFixed(1) })}</span>`;
                    }
                    if (btnRec) {
                        btnRec.disabled = false;
                        btnRec.innerHTML = originalBtnText;
                    }
                    this._isAudioTesting = false;
                }, playDuration + 500);
                return;
            }
        } catch (err) {
            console.error('[Audio Test] Error:', err);
            if (statusEl) statusEl.textContent = `❌ ${t('common.error', { error: err })}`;
            this._showToast(t('common.error', { error: err }), 'error');
            try { await invoke('stop_capture'); } catch {}
        } finally {
            if (btnRec && !btnRec.innerHTML.includes('play') && !btnRec.innerHTML.includes('phát lại') && !btnRec.innerHTML.includes('再生')) {
                btnRec.disabled = false;
                btnRec.innerHTML = originalBtnText;
                this._isAudioTesting = false;
            }
        }
    }

    async _toggleAudioLiveMonitor() {
        const btnLive = document.getElementById('btn-test-mic-live');
        const statusEl = document.getElementById('audio-test-status');

        if (this._isLiveMonitoring) {
            this._isLiveMonitoring = false;
            try { await invoke('stop_capture'); } catch {}
            this._renderAudioMeter(0);
            if (btnLive) btnLive.innerHTML = t('settings.engine.audioTestLive');
            if (statusEl) statusEl.textContent = t('settings.engine.audioTestStopped');
            return;
        }

        this._isLiveMonitoring = true;
        if (btnLive) btnLive.innerHTML = t('settings.engine.audioTestLiveStop');
        if (statusEl) statusEl.textContent = t('settings.engine.audioTestMeasuring');

        const testChannel = new window.__TAURI__.core.Channel();
        testChannel.onmessage = (pcmData) => {
            if (!this._isLiveMonitoring) return;
            const bytes = new Uint8Array(pcmData);
            const level = this._calculateAudioRms(bytes);
            this._renderAudioMeter(level.percent);
            if (statusEl) {
                const db = level.rms > 0 ? (20 * Math.log10(level.rms)).toFixed(1) : '-inf';
                statusEl.innerHTML = `🟢 Live: <b style="color:${level.percent > 5 ? '#10b981' : '#94a3b8'}">${level.percent}%</b> (${db} dB)`;
            }
        };

        const testSource = this.currentSource || document.querySelector('input[name="audio-source"]:checked')?.value || 'system';
        try {
            await invoke('start_capture', {
                source: testSource,
                channel: testChannel,
            });
        } catch (err) {
            this._isLiveMonitoring = false;
            if (btnLive) btnLive.innerHTML = t('settings.engine.audioTestLive');
            if (statusEl) statusEl.textContent = `❌ ${t('common.error', { error: err })}`;
            this._showToast(t('common.error', { error: err }), 'error');
        }
    }

    // ─── Take Note Module ──────────────────────────────────────

    _initNotesModule() {
        const btnToggleNotes = document.getElementById('btn-toggle-notes');
        const btnCopy = document.getElementById('btn-note-copy');
        const variableSelect = document.getElementById('select-note-variable');
        const editorContainer = document.getElementById('live-note-editor');
        const fmtButtons = document.querySelectorAll('.note-fmt-btn');

        btnToggleNotes?.addEventListener('click', () => {
            this._toggleNotesDrawer();
        });

        btnCopy?.addEventListener('click', async () => {
            const text = this._liveNotesEditor?.getContent();
            if (text && text.trim()) {
                await navigator.clipboard.writeText(text);
                this._showToast(t('notes.copied'), 'success');
            } else {
                this._showToast(t('notes.empty'), 'info');
            }
        });

        fmtButtons.forEach(btn => {
            btn.addEventListener('click', () => {
                const fmt = btn.dataset.fmt;
                if (fmt && this._liveNotesEditor) {
                    this._liveNotesEditor.applyFormat(fmt);
                }
            });
        });

        variableSelect?.addEventListener('change', () => {
            const token = variableSelect.value;
            if (token && this._liveNotesEditor) this._liveNotesEditor.insertText(token);
            variableSelect.value = '';
        });

        if (editorContainer && !this._liveNotesEditor) {
        this._liveNotesEditor = new NotesEditor({
                onImagePasteError: () => this._showToast(t('editor.imageTooLarge'), 'warning'),
                onImagePaste: (asset) => {
                    sessionStore.noteImages = [
                        ...(sessionStore.noteImages || []).filter((item) => item.id !== asset.id),
                        asset,
                    ];
                    sessionStore.markUserNotesEdited();
                },
            });
            this._liveNotesEditor.mount(editorContainer, {
                initialContent: sessionStore.notes || '',
                imageAssets: sessionStore.noteImages || [],
                placeholderText: t('notes.editorPlaceholder'),
                allowImagePaste: true,
                onChange: (val) => {
                    const templateId = sessionStore.meetingMinutesTemplateId || 'standard';
                    const templateLang = sessionStore.meetingMinutesTemplateLanguage || this._getTemplateLanguage();
                    if (this._suppressLiveNoteDraft) {
                        sessionStore.notes = val;
                        sessionStore.notesByMinutesTemplate[sessionStore.minutesTemplateDraftKey(templateId, templateLang)] = val;
                    } else {
                        sessionStore.updateNotesDraft(val, templateId, templateLang);
                    }
                    const allDrafts = Object.values(sessionStore.notesByMinutesTemplate || {});
                    allDrafts.push(val);
                    const usedImageIds = new Set(allDrafts.flatMap((draft) =>
                        Array.from(String(draft || '').matchAll(/attachment:([a-z0-9_-]+)/gi), (match) => match[1])
                    ));
                    sessionStore.noteImages = (sessionStore.noteImages || [])
                        .filter((asset) => usedImageIds.has(asset.id));
                },
            });
        }

        this._syncLiveMeetingTitleInput();

        this._initNotesResize();
        this._initNoteMetadataSelectors();
        const savedNotesOpen = localStorage.getItem('live_notes_open');
        this._toggleNotesDrawer(savedNotesOpen === null ? true : savedNotesOpen === 'true', false);
    }

    async _initNoteMetadataSelectors() {
        const selectCust = document.getElementById('select-note-customer');
        const selectProj = document.getElementById('select-note-project');
        const selectCat = document.getElementById('select-note-category');
        const selectMinutesTemplate = document.getElementById('select-live-minutes-template');
        const inputTags = document.getElementById('input-note-tags');
        const selectScope = document.getElementById('select-note-scope');

        if (!this._projectRegistry) {
            await this._loadProjectRegistry();
        } else {
            this._populateNoteMetadataSelectors();
        }

        selectScope?.addEventListener('change', () => {
            sessionStore.scope = selectScope.value || 'work';
            sessionStore._mutations++;
            const isPersonal = sessionStore.scope === 'personal';
            if (selectScope) {
                selectScope.setAttribute('data-scope', sessionStore.scope);
            }
            // Personal sessions have no customer: clear it and hide the selector
            if (selectCust) {
                if (isPersonal) {
                    selectCust.value = '';
                    selectCust.style.display = 'none';
                    selectCust.classList.remove('has-value');
                    sessionStore.customerId = null;
                } else {
                    selectCust.style.display = '';
                }
            }
            this._updateNoteProjectsDropdown(selectCust?.value || null, sessionStore.projectId, sessionStore.scope);
            if (selectProj && !selectProj.value) {
                sessionStore.projectId = null;
            }
            this._refreshNoteTagsAutocomplete();
            this._syncLiveMinutesTemplateSelector({ deferEditorSwitch: true });
        });

        selectCust?.addEventListener('change', () => {
            const custId = selectCust.value || null;
            const curProjId = selectProj?.value || sessionStore.projectId;
            const curProj = (this._projectRegistry?.projects || []).find(p => p.id === curProjId && p.status === 'active');
            sessionStore.customerId = custId;
            sessionStore._mutations++;
            selectCust.classList.toggle('has-value', Boolean(custId));
            if (custId && curProj?.customer_id && curProj.customer_id !== custId) {
                sessionStore.projectId = null;
                if (selectProj) {
                    selectProj.value = '';
                    selectProj.classList.remove('has-value');
                }
            }
            this._updateNoteProjectsDropdown(custId, null, sessionStore.scope || 'work');
        });

        selectProj?.addEventListener('change', () => {
            const projId = selectProj.value || null;
            sessionStore.projectId = projId;
            sessionStore._mutations++;
            selectProj.classList.toggle('has-value', Boolean(projId));
            if (projId && selectCust) {
                const foundProj = (this._projectRegistry?.projects || []).find(p => p.id === projId && p.status === 'active');
                if (foundProj && foundProj.customer_id) {
                    selectCust.value = foundProj.customer_id;
                    selectCust.classList.add('has-value');
                    sessionStore.customerId = foundProj.customer_id;
                    this._updateNoteProjectsDropdown(foundProj.customer_id, projId, sessionStore.scope || 'work');
                }
            }
        });

        selectCat?.addEventListener('change', () => {
            sessionStore.category = selectCat.value || null;
            sessionStore._mutations++;
            selectCat.classList.toggle('has-value', Boolean(selectCat.value));
            this._syncLiveMinutesTemplateSelector({ deferEditorSwitch: true });
        });

        selectMinutesTemplate?.addEventListener('change', () => {
            if (!selectMinutesTemplate.value) return;
            this._liveMinutesTemplateManuallySelected = true;
            this._liveMinutesTemplateManualId = selectMinutesTemplate.value;
            this._scheduleLiveMinutesTemplateSwitch(selectMinutesTemplate.value);
        });

        inputTags?.addEventListener('input', () => {
            const raw = inputTags.value || '';
            sessionStore.tags = raw
                .split(',')
                .map(t => t.trim().replace(/^#/, '').toLowerCase())
                .filter(Boolean);
            sessionStore._mutations++;
            inputTags.classList.toggle('has-value', Boolean(raw.trim()));
        });
    }

    _populateNoteMetadataSelectors() {
        const selectCust = document.getElementById('select-note-customer');
        const selectProj = document.getElementById('select-note-project');
        const selectCat = document.getElementById('select-note-category');
        const inputTags = document.getElementById('input-note-tags');
        const selectScope = document.getElementById('select-note-scope');

        const reg = this._projectRegistry || { customers: [], projects: [], categories: [], tags: [] };
        const activeCustomers = (reg.customers || []).filter(c => c.status === 'active');
        const currentScope = sessionStore.scope || 'work';
        const isPersonal = currentScope === 'personal';

        if (selectScope) {
            const chosenScope = ['work', 'personal'].includes(selectScope.value)
                ? selectScope.value
                : (isPersonal ? 'personal' : '');
            selectScope.value = chosenScope;
            selectScope.setAttribute('data-scope', currentScope);
        }

        if (selectCust) {
            selectCust.style.display = isPersonal ? 'none' : '';
            const curVal = isPersonal ? '' : (selectCust.value || sessionStore.customerId || '');
            let html = `<option value="">${this._esc(t('notes.customer'))}</option>`;
            for (const c of activeCustomers) {
                html += `<option value="${this._escAttr(c.id)}">🤝 ${this._esc(c.name)}</option>`;
            }
            selectCust.innerHTML = html;
            selectCust.value = curVal;
            selectCust.classList.toggle('has-value', Boolean(curVal));
        }

        this._updateNoteProjectsDropdown(selectCust?.value || sessionStore.customerId, sessionStore.projectId);

        if (selectCat) {
            const curCat = selectCat.value || sessionStore.category || '';
            let catHtml = `<option value="">${this._esc(t('notes.category'))}</option>`;
            for (const c of (reg.categories || [])) {
                catHtml += `<option value="${this._escAttr(c.name)}">🗂️ ${this._esc(c.name)}</option>`;
            }
            selectCat.innerHTML = catHtml;
            selectCat.value = curCat;
            selectCat.classList.toggle('has-value', Boolean(curCat));
        }
        this._syncLiveMinutesTemplateSelector();

        if (inputTags) {
            if (!inputTags.value && sessionStore.tags && sessionStore.tags.length > 0) {
                inputTags.value = sessionStore.tags.map(t => `#${t}`).join(', ');
            }
            inputTags.classList.toggle('has-value', Boolean(inputTags.value.trim()));
        }

        this._refreshNoteTagsAutocomplete();
    }

    _refreshNoteTagsAutocomplete() {
        const inputTags = document.getElementById('input-note-tags');
        if (!inputTags) return;

        this._cleanupNoteTagsAutocomplete?.();
        this._cleanupNoteTagsAutocomplete = this._setupTagAutocomplete(
            inputTags,
            null,
            this._getKnownTagsForScope(sessionStore.scope || 'work')
        );
    }

    _updateNoteProjectsDropdown(selectedCustomerId = null, targetProjectId = null, scope = null) {
        const selectProj = document.getElementById('select-note-project');
        if (!selectProj) return;
        const reg = this._projectRegistry || { projects: [] };
        // Filter by scope first (same rule as stop-meeting modal):
        // personal → only personal projects; work → only work projects + customer.
        const effectiveScope = scope || sessionStore.scope || 'work';
        const customerFilter = effectiveScope === 'work' ? (selectedCustomerId || '') : '';
        const filterKey = `${this._projectRegistryVersion}|${effectiveScope}|${customerFilter}|${t('notes.project')}`;
        if (selectProj.dataset.filterKey !== filterKey) {
            const availableProjectIds = new Set();
            let projHtml = `<option value="">${this._esc(t('notes.project'))}</option>`;
            for (const project of reg.projects || []) {
                if (project.status !== 'active') continue;
                const matchesScope = effectiveScope === 'personal'
                    ? project.scope === 'personal'
                    : (project.scope || 'work') === 'work';
                if (!matchesScope || (customerFilter && project.customer_id !== customerFilter)) continue;
                availableProjectIds.add(project.id);
                projHtml += `<option value="${this._escAttr(project.id)}">🚀 ${this._esc(project.name)}</option>`;
            }
            selectProj.innerHTML = projHtml;
            selectProj.dataset.filterKey = filterKey;
            selectProj._availableProjectIds = availableProjectIds;
        }

        const desired = targetProjectId || sessionStore.projectId || selectProj.value;
        if (desired && selectProj._availableProjectIds?.has(desired)) {
            selectProj.value = desired;
        } else {
            selectProj.value = '';
        }
        selectProj.classList.toggle('has-value', Boolean(selectProj.value));
    }

    _defaultLiveMinutesTemplateId(
        categoryValue = document.getElementById('select-note-category')?.value || sessionStore.category,
        scope = document.getElementById('select-note-scope')?.value || sessionStore.scope || 'work',
    ) {
        if (categoryValue) return this._resolveTemplateForCategory(categoryValue) || 'standard';
        const templateIds = new Set(this._getStoredMinutesTemplates().map(template => template.id));
        return scope === 'personal' && templateIds.has('personal') ? 'personal' : 'standard';
    }

    _syncLiveMinutesTemplateSelector({ followCategory = false, deferEditorSwitch = false } = {}) {
        const select = document.getElementById('select-live-minutes-template');
        if (!select) return;

        this._liveMinutesTemplateSwitchToken++;
        const templates = this._getStoredMinutesTemplates();
        const templateIds = new Set(templates.map(template => template.id));
        const currentId = sessionStore.meetingMinutesTemplateId;
        if (followCategory) {
            this._liveMinutesTemplateManuallySelected = false;
            this._liveMinutesTemplateManualId = null;
        }
        const manualId = this._liveMinutesTemplateManualId || currentId;
        const keepManualSelection = this._liveMinutesTemplateManuallySelected && templateIds.has(manualId);
        const selectedId = keepManualSelection ? manualId : this._defaultLiveMinutesTemplateId();
        const resolvedId = templateIds.has(selectedId) ? selectedId : 'standard';

        const optionsSignature = JSON.stringify([
            t('notes.minutesTemplate'),
            ...templates.map(template => [template.id, template.name]),
        ]);
        if (select.dataset.optionsSignature !== optionsSignature) {
            select.innerHTML = `<option value="">${this._esc(t('notes.minutesTemplate'))}</option>${templates.map(template =>
                `<option value="${this._escAttr(template.id)}">${this._esc(template.name)}</option>`
            ).join('')}`;
            select.dataset.optionsSignature = optionsSignature;
        }
        select.value = keepManualSelection ? resolvedId : '';
        select.classList.toggle('has-value', keepManualSelection);
        const templateLang = this._getTemplateLanguage();
        if (sessionStore.meetingMinutesTemplateId !== resolvedId
            || sessionStore.meetingMinutesTemplateLanguage !== templateLang) {
            if (deferEditorSwitch) this._scheduleLiveMinutesTemplateSwitch(resolvedId, templateLang);
            else this._switchLiveMinutesTemplate(resolvedId, templateLang);
        } else if (resolvedId) {
            const currentNotes = this._liveNotesEditor?.getContent() ?? sessionStore.notes ?? '';
            const draftKey = sessionStore.minutesTemplateDraftKey(resolvedId, templateLang);
            if (!Object.prototype.hasOwnProperty.call(sessionStore.notesByMinutesTemplate, draftKey)) {
                sessionStore.notesByMinutesTemplate[draftKey] = currentNotes;
            }
        }
        if (!keepManualSelection) {
            this._liveMinutesTemplateManuallySelected = false;
            this._liveMinutesTemplateManualId = null;
        }
    }

    _scheduleLiveMinutesTemplateSwitch(templateId, locale = settingsManager.get().app_language) {
        const token = ++this._liveMinutesTemplateSwitchToken;
        requestAnimationFrame(() => {
            requestAnimationFrame(() => {
                if (token !== this._liveMinutesTemplateSwitchToken) return;
                this._switchLiveMinutesTemplate(templateId, locale);
            });
        });
    }

    _switchLiveMinutesTemplate(templateId, locale = settingsManager.get().app_language) {
        const nextTemplateId = String(templateId || '').trim();
        if (!nextTemplateId) return;
        const templateLang = this._getTemplateLanguage(locale);

        const currentContent = this._liveNotesEditor?.getContent() ?? sessionStore.notes ?? '';
        const nextContent = sessionStore.switchMinutesTemplateDraft(
            nextTemplateId,
            currentContent,
            this._getNoteTemplate(nextTemplateId, templateLang),
            templateLang,
        );

        if (this._liveNotesEditor && this._liveNotesEditor.getContent() !== nextContent) {
            this._suppressLiveNoteDraft = true;
            try {
                this._liveNotesEditor.setContent(nextContent);
                this._liveNotesEditor.setImageAssets?.(sessionStore.noteImages || []);
            } finally {
                this._suppressLiveNoteDraft = false;
            }
        }

    }

    _resetNoteMetadataSelectors() {
        this._liveMinutesTemplateSwitchToken++;
        const selectCust = document.getElementById('select-note-customer');
        const selectProj = document.getElementById('select-note-project');
        const selectCat = document.getElementById('select-note-category');
        const inputTags = document.getElementById('input-note-tags');
        const selectScope = document.getElementById('select-note-scope');

        if (selectScope) {
            selectScope.value = '';
            selectScope.setAttribute('data-scope', 'work');
        }
        if (selectCust) {
            selectCust.style.display = '';
            selectCust.value = '';
            selectCust.classList.remove('has-value');
        }
        if (selectProj) {
            this._updateNoteProjectsDropdown(null, null, 'work');
            selectProj.value = '';
            selectProj.classList.remove('has-value');
        }
        if (selectCat) {
            selectCat.value = '';
            selectCat.classList.remove('has-value');
        }
        if (inputTags) {
            inputTags.value = '';
            inputTags.classList.remove('has-value');
        }
        this._liveMinutesTemplateManuallySelected = false;
        this._liveMinutesTemplateManualId = null;
        this._refreshNoteTagsAutocomplete();
    }

    _initNotesResize() {
        const drawer = document.getElementById('live-notes-drawer');
        const resizer = document.getElementById('live-notes-resizer');
        const container = document.getElementById('transcript-container');
        if (!drawer || !resizer) return;

        const DEFAULT_HEIGHT = 190;
        const MIN_HEIGHT = 100;

        // Restore saved height if available
        const savedHeight = parseInt(localStorage.getItem('live_notes_height'), 10);
        if (!isNaN(savedHeight) && savedHeight >= MIN_HEIGHT) {
            drawer.style.height = `${savedHeight}px`;
        }

        let isDragging = false;
        let startY = 0;
        let startHeight = 0;

        const onPointerDown = (e) => {
            if (e.button !== undefined && e.button !== 0) return;
            isDragging = true;
            startY = e.clientY;
            startHeight = drawer.getBoundingClientRect().height;

            try {
                resizer.setPointerCapture(e.pointerId);
            } catch (_) {}

            drawer.classList.add('is-resizing');
            document.body.classList.add('resizing-vertical');
            e.preventDefault();
        };

        const onPointerMove = (e) => {
            if (!isDragging) return;
            const deltaY = startY - e.clientY; // moving up increases drawer height
            const containerHeight = container ? container.clientHeight : window.innerHeight;
            const maxHeight = Math.max(MIN_HEIGHT + 50, containerHeight - 60);
            const targetHeight = Math.round(Math.min(Math.max(startHeight + deltaY, MIN_HEIGHT), maxHeight));

            drawer.style.height = `${targetHeight}px`;
        };

        const onPointerUp = (e) => {
            if (!isDragging) return;
            isDragging = false;

            try {
                resizer.releasePointerCapture(e.pointerId);
            } catch (_) {}

            drawer.classList.remove('is-resizing');
            document.body.classList.remove('resizing-vertical');

            const currentHeight = Math.round(drawer.getBoundingClientRect().height);
            if (currentHeight >= MIN_HEIGHT) {
                localStorage.setItem('live_notes_height', String(currentHeight));
            }
        };

        resizer.addEventListener('pointerdown', onPointerDown);
        resizer.addEventListener('pointermove', onPointerMove);
        resizer.addEventListener('pointerup', onPointerUp);
        resizer.addEventListener('pointercancel', onPointerUp);

        // Double-click to reset to default height
        resizer.addEventListener('dblclick', () => {
            drawer.style.height = `${DEFAULT_HEIGHT}px`;
            localStorage.setItem('live_notes_height', String(DEFAULT_HEIGHT));
        });
    }

    _getTemplateLanguage(locale = settingsManager.get().app_language) {
        const normalized = normalizeLocale(locale);
        return ['ja', 'vi', 'en'].includes(normalized) ? normalized : 'en';
    }

    _getNoteTemplate(templateId = sessionStore.meetingMinutesTemplateId || 'standard', locale = settingsManager.get().app_language) {
        const lang = this._getTemplateLanguage(locale);
        const template = this._getStoredMinutesTemplates().find(item => item.id === templateId);
        const raw = template?.translations?.[lang];
        return typeof raw === 'string' ? raw : this._defaultMinutesTemplateContent(templateId, lang);
    }

    _refreshLiveMemoTemplateLanguage(locale) {
        if (!this._liveNotesEditor) return;
        const templateId = document.getElementById('select-live-minutes-template')?.value
            || sessionStore.meetingMinutesTemplateId
            || 'standard';
        this._switchLiveMinutesTemplate(templateId, locale);
    }

    _getMemoShortcutLabel() {
        const platform = navigator.userAgentData?.platform || navigator.platform || '';
        return /mac|iphone|ipad/i.test(platform) ? '⌥M' : 'Alt+M';
    }

    _syncLiveMeetingTitleInput() {
        const input = document.getElementById('input-live-meeting-title');
        if (!input) return;
        input.value = sessionStore.title || '';
    }

    _toggleNotesDrawer(forceOpen = null, shouldFocus = true) {
        const drawer = document.getElementById('live-notes-drawer');
        const btnToggleNotes = document.getElementById('btn-toggle-notes');
        if (!drawer) return;

        const isOpen = !drawer.classList.contains('is-collapsed');
        const shouldOpen = forceOpen !== null ? forceOpen : !isOpen;
        if (forceOpen === null) localStorage.setItem('live_notes_open', String(shouldOpen));

        if (shouldOpen) {
            drawer.classList.remove('is-collapsed');
            if (btnToggleNotes) btnToggleNotes.classList.add('active');
            this._populateNoteMetadataSelectors?.();

            const container = document.getElementById('transcript-container');
            if (container && drawer.style.height) {
                const currentHeight = parseInt(drawer.style.height, 10);
                const maxHeight = Math.max(150, container.clientHeight - 60);
                if (currentHeight > maxHeight) {
                    drawer.style.height = `${maxHeight}px`;
                }
            }

            if (this._liveNotesEditor) {
                const content = this._liveNotesEditor.getContent();
                if (!content || !content.trim()) {
                    const templateId = sessionStore.meetingMinutesTemplateId || 'standard';
                    const templateLang = sessionStore.meetingMinutesTemplateLanguage || this._getTemplateLanguage();
                    const draftKey = sessionStore.minutesTemplateDraftKey(templateId, templateLang);
                    if (!Object.prototype.hasOwnProperty.call(sessionStore.notesByMinutesTemplate, draftKey)) {
                        const template = this._getNoteTemplate(templateId, templateLang);
                        this._suppressLiveNoteDraft = true;
                        try {
                            this._liveNotesEditor.setContent(template);
                        } finally {
                            this._suppressLiveNoteDraft = false;
                        }
                        sessionStore.meetingMinutesTemplateId = templateId;
                        sessionStore.meetingMinutesTemplateLanguage = templateLang;
                        sessionStore.notes = template;
                        sessionStore.notesByMinutesTemplate[draftKey] = template;
                    }
                }
                if (shouldFocus) {
                    this._liveNotesEditor.focus();
                }
            }
        } else {
            drawer.classList.add('is-collapsed');
            if (btnToggleNotes) btnToggleNotes.classList.remove('active');
        }

        if (btnToggleNotes) {
            btnToggleNotes.setAttribute('aria-pressed', String(shouldOpen));
            btnToggleNotes.setAttribute('aria-expanded', String(shouldOpen));
            const shortcut = this._getMemoShortcutLabel();
            btnToggleNotes.title = t(shouldOpen ? 'notes.toggle.close' : 'notes.toggle.open', { shortcut });
            btnToggleNotes.setAttribute('aria-keyshortcuts', 'Alt+M');
        }
    }

    _formatInlineMarkdown(text) {
        if (!text) return '';
        return text
            .replace(/\*\*(.*?)\*\*/g, '<b>$1</b>')
            .replace(/\*(.*?)\*/g, '<i>$1</i>')
            .replace(/~~(.*?)~~/g, '<del>$1</del>')
            .replace(/`(.*?)`/g, '<code>$1</code>');
    }

    _showToast(message, type = 'success', action = null) {
        if (type === 'error') {
            this.notificationCenter?.upsert(null, {
                kind: 'info',
                status: 'error',
                title: t('notif.error.toastTitle'),
                detail: message,
            });
        }

        // Remove existing toast
        const existing = document.querySelector('.toast');
        if (existing) existing.remove();

        const toast = document.createElement('div');
        toast.className = `toast ${type}`;

        const msgSpan = document.createElement('span');
        msgSpan.className = 'toast-msg';
        msgSpan.textContent = message;
        toast.appendChild(msgSpan);

        if (action?.label && typeof action.onClick === 'function') {
            const actionBtn = document.createElement('button');
            actionBtn.type = 'button';
            actionBtn.className = 'toast-action-btn';
            actionBtn.textContent = action.label;
            actionBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                action.onClick();
            });
            toast.appendChild(actionBtn);
        }

        // Only add copy button for error/bug messages
        if (type === 'error') {
            const copyBtn = document.createElement('button');
            copyBtn.type = 'button';
            copyBtn.className = 'toast-copy-btn';
            copyBtn.title = t('retranscript.modal.copyError');
            const copySvg = `<svg class="icon-copy-svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>`;
            const checkSvg = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#85e0a3" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>`;
            copyBtn.innerHTML = copySvg;
            copyBtn.addEventListener('click', async (e) => {
                e.stopPropagation();
                try {
                    if (navigator.clipboard && navigator.clipboard.writeText) {
                        await navigator.clipboard.writeText(String(message));
                    } else {
                        const ta = document.createElement('textarea');
                        ta.value = String(message);
                        document.body.appendChild(ta);
                        ta.select();
                        document.execCommand('copy');
                        ta.remove();
                    }
                    copyBtn.innerHTML = checkSvg;
                    setTimeout(() => {
                        if (copyBtn) copyBtn.innerHTML = copySvg;
                    }, 1500);
                } catch (err) {
                    console.error('Failed to copy toast message:', err);
                }
            });
            toast.appendChild(copyBtn);
        }

        document.body.appendChild(toast);

        // Trigger animation
        requestAnimationFrame(() => {
            toast.classList.add('show');
        });

        // Auto-remove (longer for errors so user has ample time to copy)
        const duration = type === 'error' ? 8000 : 3500;
        let removeTimer = setTimeout(() => {
            toast.classList.remove('show');
            setTimeout(() => toast.remove(), 300);
        }, duration);

        toast.addEventListener('mouseenter', () => {
            clearTimeout(removeTimer);
        });
        toast.addEventListener('mouseleave', () => {
            removeTimer = setTimeout(() => {
                toast.classList.remove('show');
                setTimeout(() => toast.remove(), 300);
            }, 3000);
        });
    }

    _speakIfEnabled(text) {}
    _saveSessionEdit() {}
    _populateReadQuickPick() {}
    _showReadCapabilityHint() {}
    _updateTranslationTypeUI(type) {}
    _updateSettingsCards() {}
}

// Initialize on DOM ready or immediately if already loaded
function startApp() {
    const app = new App();
    window.__app = app;
    app.init().catch(err => {
        console.error('[App] Init failed:', err);
    });
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', startApp);
} else {
    startApp();
}
