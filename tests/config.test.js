const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createConfig } = require('../electron/tutor/config');

const KEY = 'AIzaSyTestKey_1234567890abcdef';
const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mudra-config-')), 'tutor-config.json');

// Reversible fake of Electron's safeStorage
const fakeSafeStorage = (available = true) => ({
    isEncryptionAvailable: () => available,
    encryptString: (s) => Buffer.from(s.split('').reverse().join(''), 'utf8'),
    decryptString: (b) => b.toString('utf8').split('').reverse().join(''),
});

test('env var takes priority over saved key', () => {
    const cfg = createConfig({ filePath: tmpFile(), safeStorage: fakeSafeStorage(), env: { GEMINI_API_KEY: 'from-env' } });
    cfg.setApiKey(KEY);
    assert.equal(cfg.getApiKey(), 'from-env');
    assert.equal(cfg.status().source, 'env');
});

test('saved key is encrypted at rest and round-trips', () => {
    const file = tmpFile();
    const cfg = createConfig({ filePath: file, safeStorage: fakeSafeStorage(), env: {} });
    assert.equal(cfg.getApiKey(), null);
    assert.equal(cfg.setApiKey(`  ${KEY}  `).ok, true);
    assert.ok(!fs.readFileSync(file, 'utf8').includes(KEY), 'plain key not on disk');
    assert.equal(cfg.getApiKey(), KEY);
    assert.deepEqual(cfg.status(), { hasKey: true, source: 'config', encrypted: true });
});

test('falls back to plain storage when encryption is unavailable', () => {
    const cfg = createConfig({ filePath: tmpFile(), safeStorage: fakeSafeStorage(false), env: {} });
    cfg.setApiKey(KEY);
    assert.equal(cfg.getApiKey(), KEY);
    assert.equal(cfg.status().encrypted, false);
});

test('validates and clears keys', () => {
    const cfg = createConfig({ filePath: tmpFile(), safeStorage: fakeSafeStorage(), env: {} });
    assert.equal(cfg.setApiKey('short').ok, false);
    assert.equal(cfg.setApiKey('has spaces in the middle of it ok').ok, false);
    cfg.setApiKey(KEY);
    cfg.clearApiKey();
    assert.equal(cfg.getApiKey(), null);
    assert.equal(cfg.status().hasKey, false);
});
