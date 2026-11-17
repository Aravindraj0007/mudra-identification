/**
 * Write a JSON/text file safely: write to a temp file, then rename over the target.
 * On Windows the rename can briefly fail with EPERM/EBUSY/EACCES while antivirus or
 * the search indexer holds the file, so retry a few times, then fall back to a
 * direct write so data is never lost.
 */
const fs = require('fs');

const RETRYABLE = new Set(['EPERM', 'EBUSY', 'EACCES']);
const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function writeFileAtomic(filePath, contents, { retries = 5, delayMs = 15 } = {}) {
    const tmp = `${filePath}.tmp`;
    fs.writeFileSync(tmp, contents);
    for (let i = 0; i <= retries; i++) {
        try {
            fs.renameSync(tmp, filePath);
            return;
        } catch (e) {
            if (!RETRYABLE.has(e.code)) throw e;
            if (i < retries) sleepSync(delayMs * (i + 1));
        }
    }
    // Last resort: non-atomic write, then clean up the temp file
    fs.writeFileSync(filePath, contents);
    try { fs.unlinkSync(tmp); } catch (_) { /* ignore */ }
}

module.exports = { writeFileAtomic };
