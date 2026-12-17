import assert from 'node:assert/strict';
import test from 'node:test';

globalThis.document = {
    documentElement: { dataset: {} },
    querySelectorAll: () => [],
};

const { applyLocale } = await import('./i18n.js');
const {
    exportSessionAudioAction,
    exportSessionZipAction,
    formatAudioExportError,
    formatAudioExtension,
    formatZipExportError,
    formatZipIncludedParts,
    getAudioExportText,
    syncDetailAudioExportButton,
    syncDetailZipExportButton,
} = await import('./audio-export.js');

test('formatAudioExtension normalizes supported extensions', () => {
    assert.equal(formatAudioExtension('/tmp/session-1.WAV'), '.wav');
    assert.equal(formatAudioExtension('/tmp/session-1.m4a'), '.m4a');
    assert.equal(formatAudioExtension('/tmp/session-1'), '');
});

test('formatAudioExportError and formatZipExportError map backend error codes to active locale', () => {
    applyLocale('vi');
    assert.match(formatAudioExportError('AUDIO_EXPORT_NOT_FOUND'), /chưa có file ghi âm/);
    assert.match(formatAudioExportError('AUDIO_EXPORT_SAME_PATH'), /Không thể ghi đè trực tiếp/);
    assert.match(formatZipExportError('ZIP_EXPORT_EMPTY'), /audio, transcript hoặc meeting minutes/);

    applyLocale('en');
    assert.match(formatAudioExportError('AUDIO_EXPORT_EMPTY'), /empty and cannot be exported/);
    assert.match(formatAudioExportError('disk full'), /Audio export failed: disk full/);
    assert.match(formatZipExportError('ZIP_EXPORT_EMPTY'), /no audio, transcript, or meeting minutes/);

    applyLocale('ja');
    assert.match(formatAudioExportError('AUDIO_EXPORT_NOT_FOUND'), /録音ファイルがありません/);
    assert.match(formatZipExportError('ZIP_EXPORT_EMPTY'), /音声・文字起こし・議事録がありません/);
});

test('syncDetailAudioExportButton and syncDetailZipExportButton manage disabled and busy states', () => {
    applyLocale('vi');
    const attrs = {};
    const labelEl = { textContent: '' };
    const button = {
        disabled: false,
        title: '',
        setAttribute(name, value) { attrs[name] = value; },
        querySelector() { return labelEl; },
    };

    syncDetailAudioExportButton(button, { isLegacy: true, hasAudio: false });
    assert.equal(button.disabled, true);
    assert.match(button.title, /định dạng cũ/);
    assert.equal(attrs['aria-label'], button.title);

    syncDetailAudioExportButton(button, {
        isLegacy: false,
        hasAudio: true,
        audioInfo: { file_path: '/tmp/audio/session-1.mp3', file_size: 2048 },
        isExporting: false,
    }, (bytes) => `${bytes} B`);
    assert.equal(button.disabled, false);
    assert.equal(labelEl.textContent, getAudioExportText('buttonLabel'));
    assert.match(button.title, /\.MP3 · 2048 B/);

    syncDetailAudioExportButton(button, {
        isLegacy: false,
        hasAudio: true,
        isExporting: true,
    });
    assert.equal(button.disabled, true);
    assert.equal(attrs['aria-busy'], 'true');
    assert.equal(labelEl.textContent, getAudioExportText('exportingLabel'));

    const zipLabel = { textContent: '' };
    const zipAttrs = {};
    const zipBtn = {
        disabled: false,
        title: '',
        setAttribute(name, value) { zipAttrs[name] = value; },
        querySelector() { return zipLabel; },
    };
    syncDetailZipExportButton(zipBtn, { isExporting: false });
    assert.equal(zipBtn.disabled, false);
    assert.equal(zipLabel.textContent, 'Xuất .zip');
    assert.match(zipBtn.title, /audio, transcript, meeting minutes/);
    syncDetailZipExportButton(zipBtn, { isExporting: true });
    assert.equal(zipBtn.disabled, true);
    assert.equal(zipAttrs['aria-busy'], 'true');
});

test('exportSessionAudioAction and exportSessionZipAction handle active sessions, cancellation, and success', async () => {
    applyLocale('en');
    const toasts = [];
    const busyStates = [];

    const activeResult = await exportSessionAudioAction({
        id: '261217-1153',
        isActiveSession: true,
        invoke: async () => { throw new Error('should not invoke'); },
        showToast: (msg, type) => toasts.push({ msg, type }),
    });
    assert.equal(activeResult, null);
    assert.equal(toasts.at(-1).type, 'error');

    const cancelledZip = await exportSessionZipAction({
        id: '261217-1153',
        invoke: async () => null,
        showToast: (msg, type) => toasts.push({ msg, type }),
        onBusyChange: (busy) => busyStates.push(busy),
    });
    assert.equal(cancelledZip, null);
    assert.deepEqual(busyStates, [true, false]);

    const exportedZip = await exportSessionZipAction({
        id: '261217-1153',
        versionIndex: 1,
        invoke: async (cmd, payload) => {
            assert.equal(cmd, 'export_session_zip');
            assert.equal(payload.id, '261217-1153');
            assert.equal(payload.versionIndex, 1);
            return {
                file_name: 'Weekly Sync.zip',
                included_audio: true,
                included_transcript: true,
                included_minutes_count: 2,
            };
        },
        showToast: (msg, type) => toasts.push({ msg, type }),
        onBusyChange: (busy) => busyStates.push(busy),
    });
    assert.equal(exportedZip.file_name, 'Weekly Sync.zip');
    assert.equal(toasts.at(-1).type, 'success');
    assert.equal(formatZipIncludedParts(exportedZip), 'Audio, Transcript, Meeting Minutes');
    assert.match(toasts.at(-1).msg, /Weekly Sync\.zip \(Audio, Transcript, Meeting Minutes\)/);

    await exportSessionZipAction({
        id: '261217-1154',
        invoke: async () => ({
            file_name: 'No Minutes.zip',
            included_audio: true,
            included_transcript: true,
            included_minutes_count: 0,
        }),
        showToast: (msg, type) => toasts.push({ msg, type }),
    });
    assert.match(toasts.at(-1).msg, /No Minutes\.zip \(Audio, Transcript — no Meeting Minutes generated yet\)/);
});
