/**
 * Gemini API key storage. Priority: GEMINI_API_KEY env var, then
 * userData/tutor-config.json (encrypted with Electron safeStorage when available).
 * The key is never sent to the renderer.
 */
const fs = require('fs');
const { writeFileAtomic } = require('./safe-write');

function createConfig({ filePath, safeStorage, env = process.env }) {
    function read() {
        try {
            return JSON.parse(fs.readFileSync(filePath, 'utf8'));
        } catch (e) {
            if (e.code !== 'ENOENT') console.error('[Tutor] Could not read tutor config:', e.message);
            return {};
        }
    }

    function write(obj) {
        writeFileAtomic(filePath, JSON.stringify(obj));
    }

    function fileKey() {
        const cfg = read();
        if (!cfg.apiKey) return null;
        if (cfg.plain) return cfg.apiKey;
        try {
            return safeStorage.decryptString(Buffer.from(cfg.apiKey, 'base64'));
        } catch (e) {
            // e.g. Windows profile/keychain changed: the key exists but can no longer be decrypted
            console.error('[Tutor] Saved API key could not be decrypted; please enter it again:', e.message);
            return null;
        }
    }

    function getApiKey() {
        const fromEnv = env.GEMINI_API_KEY && env.GEMINI_API_KEY.trim();
        return fromEnv || fileKey();
    }

    function status() {
        if (env.GEMINI_API_KEY && env.GEMINI_API_KEY.trim()) return { hasKey: true, source: 'env', encrypted: false };
        const cfg = read();
        const key = fileKey();
        return { hasKey: Boolean(key), source: key ? 'config' : null, encrypted: Boolean(key && !cfg.plain) };
    }

    function setApiKey(key) {
        const k = typeof key === 'string' ? key.trim() : '';
        if (k.length < 20 || k.length > 200 || /\s/.test(k)) return { ok: false, error: 'That does not look like a valid API key.' };
        if (safeStorage && safeStorage.isEncryptionAvailable()) {
            write({ apiKey: safeStorage.encryptString(k).toString('base64') });
        } else {
            write({ apiKey: k, plain: true });
        }
        return { ok: true };
    }

    function clearApiKey() {
        try { fs.unlinkSync(filePath); } catch (_) { /* already gone */ }
        return { ok: true };
    }

    return { getApiKey, status, setApiKey, clearApiKey };
}

module.exports = { createConfig };
