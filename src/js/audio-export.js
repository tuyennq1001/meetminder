import { getCurrentLocale } from './i18n.js';

const AUDIO_EXPORT_COPY = {
    vi: {
        buttonLabel: 'Xuất audio',
        exportingLabel: 'Đang xuất...',
        buttonTooltip: 'Xuất file ghi âm',
        buttonTooltipWithFormat: 'Xuất file ghi âm ({{format}} · {{size}})',
        tableTooltip: 'Xuất file ghi âm',
        noAudio: 'Cuộc họp này chưa có file ghi âm.',
        legacyNoAudio: 'Cuộc họp định dạng cũ không có file ghi âm.',
        activeRecordingError: 'Vui lòng kết thúc cuộc họp hiện tại trước khi xuất audio.',
        emptyAudioError: 'File ghi âm đang trống nên không thể xuất.',
        samePathError: 'Không thể ghi đè trực tiếp lên file ghi âm gốc của ứng dụng. Hãy chọn vị trí lưu khác.',
        dialogTitle: 'Xuất file ghi âm',
        success: 'Đã xuất audio: {{fileName}}',
        failed: 'Xuất audio thất bại: {{error}}',
        zipButtonLabel: 'Xuất .zip',
        zipExportingLabel: 'Đang nén...',
        zipButtonTooltip: 'Xuất toàn bộ record (.zip: audio, transcript, meeting minutes)',
        zipDialogTitle: 'Xuất record (.zip)',
        zipEmptyError: 'Cuộc họp này chưa có audio, transcript hoặc meeting minutes để xuất.',
        zipActiveRecordingError: 'Vui lòng kết thúc cuộc họp hiện tại trước khi xuất file .zip.',
        zipInvalidPathError: 'Không thể lưu file .zip đè lên file ghi âm gốc của ứng dụng.',
        zipSuccess: 'Đã xuất: {{fileName}} ({{parts}})',
        zipSuccessNoMinutes: 'Đã xuất: {{fileName}} ({{parts}} — cuộc họp này chưa tạo Meeting Minutes)',
        zipSuccessNoParts: 'Đã xuất: {{fileName}}',
        zipPartAudio: 'Audio',
        zipPartTranscript: 'Transcript',
        zipPartMinutes: 'Meeting Minutes',
        zipFailed: 'Xuất .zip thất bại: {{error}}',
    },
    en: {
        buttonLabel: 'Export audio',
        exportingLabel: 'Exporting...',
        buttonTooltip: 'Export audio recording',
        buttonTooltipWithFormat: 'Export audio recording ({{format}} · {{size}})',
        tableTooltip: 'Export audio',
        noAudio: 'This meeting has no audio recording.',
        legacyNoAudio: 'Legacy sessions do not have audio recordings.',
        activeRecordingError: 'Please end the active recording before exporting audio.',
        emptyAudioError: 'The audio recording is empty and cannot be exported.',
        samePathError: 'Cannot overwrite the app’s internal recording file. Choose a different save location.',
        dialogTitle: 'Export audio recording',
        success: 'Exported audio: {{fileName}}',
        failed: 'Audio export failed: {{error}}',
        zipButtonLabel: 'Export .zip',
        zipExportingLabel: 'Zipping...',
        zipButtonTooltip: 'Export full record (.zip: audio, transcript, meeting minutes)',
        zipDialogTitle: 'Export record (.zip)',
        zipEmptyError: 'This meeting has no audio, transcript, or meeting minutes to export.',
        zipActiveRecordingError: 'Please end the active recording before exporting.',
        zipInvalidPathError: 'Cannot overwrite the app’s internal recording file with the ZIP archive.',
        zipSuccess: 'Exported: {{fileName}} ({{parts}})',
        zipSuccessNoMinutes: 'Exported: {{fileName}} ({{parts}} — no Meeting Minutes generated yet)',
        zipSuccessNoParts: 'Exported: {{fileName}}',
        zipPartAudio: 'Audio',
        zipPartTranscript: 'Transcript',
        zipPartMinutes: 'Meeting Minutes',
        zipFailed: 'ZIP export failed: {{error}}',
    },
    ja: {
        buttonLabel: '音声を書き出す',
        exportingLabel: '書き出し中...',
        buttonTooltip: '録音ファイルを書き出す',
        buttonTooltipWithFormat: '録音ファイルを書き出す（{{format}} · {{size}}）',
        tableTooltip: '録音ファイルを書き出す',
        noAudio: 'この会議には録音ファイルがありません。',
        legacyNoAudio: '旧形式のセッションには録音ファイルがありません。',
        activeRecordingError: '音声を書き出す前に現在の録音を終了してください。',
        emptyAudioError: '録音ファイルが空のため書き出せません。',
        samePathError: 'アプリ内部の元ファイルには直接上書きできません。別の保存先を選択してください。',
        dialogTitle: '録音ファイルを書き出す',
        success: '音声を書き出しました: {{fileName}}',
        failed: '音声の書き出しに失敗しました: {{error}}',
        zipButtonLabel: 'ZIP書き出し',
        zipExportingLabel: 'ZIP作成中...',
        zipButtonTooltip: 'レコード一式をZIPで書き出す（音声・文字起こし・議事録）',
        zipDialogTitle: 'レコードをZIPで書き出す',
        zipEmptyError: 'この会議には書き出せる音声・文字起こし・議事録がありません。',
        zipActiveRecordingError: '書き出す前に現在の録音を終了してください。',
        zipInvalidPathError: 'アプリ内部の録音ファイルには上書きできません。別の保存先を選択してください。',
        zipSuccess: '書き出しました: {{fileName}}（{{parts}}）',
        zipSuccessNoMinutes: '書き出しました: {{fileName}}（{{parts}}・議事録は未作成）',
        zipSuccessNoParts: '書き出しました: {{fileName}}',
        zipPartAudio: '音声',
        zipPartTranscript: '文字起こし',
        zipPartMinutes: '議事録',
        zipFailed: 'ZIPの書き出しに失敗しました: {{error}}',
    },
};

export function getAudioExportText(key, values = {}, locale = getCurrentLocale()) {
    const template = AUDIO_EXPORT_COPY[locale]?.[key] || AUDIO_EXPORT_COPY.en[key] || key;
    return template.replace(/\{\{(\w+)\}\}/g, (_, name) => String(values[name] ?? ''));
}

export function formatAudioExtension(filePath) {
    const match = String(filePath || '').match(/\.([a-z0-9]+)$/i);
    return match ? `.${match[1].toLowerCase()}` : '';
}

export function formatAudioExportError(error, locale = getCurrentLocale()) {
    const raw = String(error?.message || error || '').trim();
    if (raw === 'AUDIO_EXPORT_NOT_FOUND') {
        return getAudioExportText('noAudio', {}, locale);
    }
    if (raw === 'AUDIO_EXPORT_EMPTY') {
        return getAudioExportText('emptyAudioError', {}, locale);
    }
    if (raw === 'AUDIO_EXPORT_SAME_PATH') {
        return getAudioExportText('samePathError', {}, locale);
    }
    return getAudioExportText('failed', { error: raw || 'Unknown error' }, locale);
}

export function formatZipExportError(error, locale = getCurrentLocale()) {
    const raw = String(error?.message || error || '').trim();
    if (raw === 'ZIP_EXPORT_EMPTY') {
        return getAudioExportText('zipEmptyError', {}, locale);
    }
    if (raw === 'ZIP_EXPORT_INVALID_PATH') {
        return getAudioExportText('zipInvalidPathError', {}, locale);
    }
    return getAudioExportText('zipFailed', { error: raw || 'Unknown error' }, locale);
}

export function formatZipIncludedParts(result, locale = getCurrentLocale()) {
    const parts = [];
    if (result?.included_audio) parts.push(getAudioExportText('zipPartAudio', {}, locale));
    if (result?.included_transcript) parts.push(getAudioExportText('zipPartTranscript', {}, locale));
    if (Number(result?.included_minutes_count) > 0) parts.push(getAudioExportText('zipPartMinutes', {}, locale));
    return parts.join(', ');
}

export function syncDetailAudioExportButton(button, state, formatBytes) {
    if (!button) return;
    const {
        isLegacy = false,
        hasAudio = false,
        audioInfo = null,
        isExporting = false,
    } = state || {};

    const labelEl = button.querySelector('[data-audio-export-label]');
    const labelText = isExporting
        ? getAudioExportText('exportingLabel')
        : getAudioExportText('buttonLabel');
    if (labelEl) {
        labelEl.textContent = labelText;
    }

    let tooltip = getAudioExportText('buttonTooltip');
    if (isLegacy) {
        tooltip = getAudioExportText('legacyNoAudio');
    } else if (!hasAudio) {
        tooltip = getAudioExportText('noAudio');
    } else if (audioInfo?.file_path) {
        const format = formatAudioExtension(audioInfo.file_path).toUpperCase();
        const size = Number(audioInfo.file_size) > 0 && typeof formatBytes === 'function'
            ? formatBytes(Number(audioInfo.file_size))
            : '';
        if (format && size) {
            tooltip = getAudioExportText('buttonTooltipWithFormat', { format, size });
        } else if (format) {
            tooltip = `${getAudioExportText('buttonTooltip')} (${format})`;
        }
    }

    button.disabled = Boolean(isLegacy || !hasAudio || isExporting);
    button.setAttribute('aria-busy', isExporting ? 'true' : 'false');
    button.title = tooltip;
    button.setAttribute('aria-label', tooltip);
}

export function syncDetailZipExportButton(button, state = {}) {
    if (!button) return;
    const { isExporting = false } = state;
    const labelEl = button.querySelector('[data-zip-export-label]');
    if (labelEl) {
        labelEl.textContent = isExporting
            ? getAudioExportText('zipExportingLabel')
            : getAudioExportText('zipButtonLabel');
    }
    const tooltip = getAudioExportText('zipButtonTooltip');
    button.disabled = Boolean(isExporting);
    button.setAttribute('aria-busy', isExporting ? 'true' : 'false');
    button.title = tooltip;
    button.setAttribute('aria-label', tooltip);
}

export async function exportSessionAudioAction({
    id,
    isLegacy = false,
    isActiveSession = false,
    invoke,
    showToast,
    onBusyChange,
}) {
    if (!id) return null;
    if (isLegacy) {
        showToast?.(getAudioExportText('legacyNoAudio'), 'info');
        return null;
    }
    if (isActiveSession) {
        showToast?.(getAudioExportText('activeRecordingError'), 'error');
        return null;
    }

    onBusyChange?.(true);
    try {
        const result = await invoke('export_session_audio', {
            id,
            dialogTitle: getAudioExportText('dialogTitle'),
        });
        if (!result) {
            return null;
        }
        const fileName = result.file_name || `${id}.${result.extension || 'wav'}`;
        showToast?.(getAudioExportText('success', { fileName }), 'success');
        return result;
    } catch (err) {
        showToast?.(formatAudioExportError(err), 'error');
        return null;
    } finally {
        onBusyChange?.(false);
    }
}

export async function exportSessionZipAction({
    id,
    versionIndex = null,
    isActiveSession = false,
    invoke,
    showToast,
    onBusyChange,
}) {
    if (!id) return null;
    if (isActiveSession) {
        showToast?.(getAudioExportText('zipActiveRecordingError'), 'error');
        return null;
    }

    onBusyChange?.(true);
    try {
        const result = await invoke('export_session_zip', {
            id,
            versionIndex,
            dialogTitle: getAudioExportText('zipDialogTitle'),
        });
        if (!result) {
            return null;
        }
        const fileName = result.file_name || `${id}.zip`;
        const parts = formatZipIncludedParts(result);
        const hasMinutes = Number(result?.included_minutes_count) > 0;
        const message = parts
            ? getAudioExportText(hasMinutes ? 'zipSuccess' : 'zipSuccessNoMinutes', { fileName, parts })
            : getAudioExportText('zipSuccessNoParts', { fileName });
        showToast?.(message, 'success');
        return result;
    } catch (err) {
        showToast?.(formatZipExportError(err), 'error');
        return null;
    } finally {
        onBusyChange?.(false);
    }
}
