const KEY_FIELDS_BY_ENGINE = Object.freeze({
    gemini: ['gemini_api_key', 'input-gemini-key'],
    soniox: ['soniox_api_key', 'input-api-key'],
    openai: ['openai_api_key', 'input-openai-key'],
    qwen: ['qwen_api_key', 'input-qwen-key'],
});

const RETRANSCRIPTION_ENGINES = new Set(['gemini', 'openai', 'soniox', 'qwen', 'local']);

export function getMissingEngineApiKey(settings) {
    const requiredKey = KEY_FIELDS_BY_ENGINE[settings?.translation_mode];
    if (!requiredKey || String(settings?.[requiredKey[0]] || '').trim()) return null;
    return { setting: requiredKey[0], inputId: requiredKey[1] };
}

/**
 * Resolve the active re-transcription engine and API key without letting an
 * unpopulated Settings form input shadow a saved key.
 */
export function resolveRetranscriptionApiKey({ mode, settings, inputValue, isSettingsActive = false } = {}) {
    const translationEngine = RETRANSCRIPTION_ENGINES.has(mode) ? mode : 'gemini';
    if (translationEngine === 'local') {
        return { translationEngine, apiKey: '' };
    }
    const [settingKey] = KEY_FIELDS_BY_ENGINE[translationEngine];
    const savedKey = String(settings?.[settingKey] || '').trim();
    const rawKey = isSettingsActive && inputValue !== undefined && inputValue !== null
        ? inputValue
        : (savedKey || inputValue || '');
    return {
        translationEngine,
        apiKey: String(rawKey).trim(),
    };
}
