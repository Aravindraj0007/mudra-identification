const { app, BrowserWindow, ipcMain, session, safeStorage } = require('electron');
const path = require('path');
const { spawn } = require('child_process');

// Handle creating/removing shortcuts on Windows when installing/uninstalling.
if (require('electron-squirrel-startup')) {
    app.quit();
}

let mainWindow;
let tutor = null;
let pythonProcess = null;
let isPythonReady = false;
let startPromise = null;   // single in-flight startup (no polling)
let detectQueue = [];      // FIFO of { resolve, timer } matching Python's one-line-per-frame replies

const APP_ROOT = path.join(__dirname, '..');
const PY_START_TIMEOUT_MS = 120000;
const DETECT_TIMEOUT_MS = 15000;
const MAX_FRAME_CHARS = 5 * 1024 * 1024;
const FRAME_RE = /^(data:image\/(jpeg|png|webp);base64,)?[A-Za-z0-9+/=]+$/;

// Platform-specific Python path
const VENV_PYTHON = process.platform === 'win32'
    ? path.join(__dirname, '../ml/venv/Scripts/python.exe')
    : path.join(__dirname, '../ml/venv/bin/python');
const SCRIPT_PATH = path.join(__dirname, '../ml/mudra_inference.py');

/** Only our own app pages may use IPC (not other file:// pages or remote content). */
function isTrustedSender(event) {
    try {
        const url = new URL(event.senderFrame?.url || '');
        if (url.protocol !== 'file:') return false;
        const filePath = path.normalize(decodeURIComponent(url.pathname).replace(/^\/([A-Za-z]:)/, '$1'));
        return filePath.toLowerCase().startsWith(path.normalize(APP_ROOT).toLowerCase());
    } catch (_) {
        return false;
    }
}

function failQueuedDetections(message) {
    for (const req of detectQueue.splice(0)) {
        clearTimeout(req.timer);
        req.resolve({ error: message });
    }
}

function spawnPythonProcess() {
    if (pythonProcess && isPythonReady) return Promise.resolve(true);
    if (startPromise) return startPromise;

    startPromise = new Promise((resolve, reject) => {
        console.log('[PY] Spawning Python process...', VENV_PYTHON);
        let child;
        try {
            // The Gemini API key must not leak into this process
            const env = { ...process.env, PYTHONUNBUFFERED: '1' };
            delete env.GEMINI_API_KEY;
            child = spawn(VENV_PYTHON, ['-u', SCRIPT_PATH], { env, windowsHide: true });
        } catch (e) {
            console.error('[PY] Spawn error:', e);
            return reject(e);
        }
        pythonProcess = child;

        const startTimer = setTimeout(() => {
            reject(new Error('Python model did not start in time'));
            child.kill();
        }, PY_START_TIMEOUT_MS);

        let buffer = '';
        child.stdout.on('data', (data) => {
            buffer += data.toString();
            const lines = buffer.split('\n');
            buffer = lines.pop(); // Keep incomplete line

            for (const line of lines) {
                const trimmed = line.trim();
                if (!trimmed) continue;

                if (trimmed === 'READY') {
                    console.log('[PY] Python Engine Ready');
                    clearTimeout(startTimer);
                    isPythonReady = true;
                    resolve(true);
                } else if (trimmed.startsWith('{')) {
                    // One JSON line per frame: it always answers the oldest request
                    const req = detectQueue.shift();
                    let result;
                    try {
                        result = JSON.parse(trimmed);
                    } catch (e) {
                        console.error('[PY] JSON Parse Error:', e);
                        result = { error: 'Invalid response from detector' };
                    }
                    if (req) {
                        clearTimeout(req.timer);
                        req.resolve(result);
                    }
                } else {
                    console.log('[PY] stdout:', trimmed);
                }
            }
        });

        child.stderr.on('data', (data) => {
            console.log(`[PY-LOG] ${data.toString().trim()}`);
        });
        child.stdin.on('error', (err) => console.error('[PY] stdin error:', err.message));

        child.on('error', (err) => {
            console.error('[PY] Failed to start:', err);
            clearTimeout(startTimer);
            reject(err);
        });

        child.on('close', (code) => {
            console.log(`[PY] Process exited with code ${code}`);
            clearTimeout(startTimer);
            reject(new Error(`Python exited before it was ready (code ${code})`)); // no-op if already resolved
            if (pythonProcess === child) {
                pythonProcess = null;
                isPythonReady = false;
                failQueuedDetections('Detector stopped');
            }
        });
    });

    const current = startPromise;
    current.catch(() => {}).finally(() => {
        if (startPromise === current) startPromise = null;
    });
    return current;
}

function killPythonProcess() {
    if (pythonProcess) {
        const child = pythonProcess;
        pythonProcess = null;
        isPythonReady = false;
        failQueuedDetections('Detector stopped');
        child.kill();
    }
}

ipcMain.handle('mudra:init', async (event) => {
    if (!isTrustedSender(event)) return { success: false, error: 'FORBIDDEN' };
    try {
        await spawnPythonProcess();
        return { success: true };
    } catch (e) {
        console.error('Init failed:', e);
        return { success: false, error: e.message };
    }
});

// imageData is a base64 (data URL) JPEG string from the frontend
ipcMain.handle('mudra:detect', async (event, base64Image) => {
    if (!isTrustedSender(event)) return { error: 'FORBIDDEN' };
    if (typeof base64Image !== 'string' || base64Image.length > MAX_FRAME_CHARS || !FRAME_RE.test(base64Image)) {
        return { error: 'Invalid image data' }; // also rejects newlines, which would desync the protocol
    }
    if (!isPythonReady || !pythonProcess) {
        return { error: 'Python model not ready' };
    }

    return new Promise((resolve) => {
        const req = { resolve, timer: null };
        req.timer = setTimeout(() => {
            const idx = detectQueue.indexOf(req);
            if (idx !== -1) detectQueue.splice(idx, 1);
            resolve({ error: 'Detection timed out' });
        }, DETECT_TIMEOUT_MS);
        detectQueue.push(req);

        try {
            pythonProcess.stdin.write(base64Image + '\n');
        } catch (e) {
            const idx = detectQueue.indexOf(req);
            if (idx !== -1) detectQueue.splice(idx, 1);
            clearTimeout(req.timer);
            resolve({ error: 'Pipe write error' });
        }
    });
});

ipcMain.handle('mudra:getClasses', () => {
    // Classes are managed by the Python model
    return [];
});

const createWindow = () => {
    mainWindow = new BrowserWindow({
        width: 1400,
        height: 900,
        webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            preload: path.join(__dirname, 'preload.js'),
            // webSecurity: false, // Not needed unless loading local resource issues occur
        },
        icon: path.join(__dirname, '../assets/images/logo.png'),
        autoHideMenuBar: true,
    });

    // Lock navigation to the app's own pages; never open new windows
    mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    mainWindow.webContents.on('will-navigate', (event, url) => {
        if (!isTrustedSender({ senderFrame: { url } })) {
            event.preventDefault();
            console.warn('[Security] Blocked navigation to', url);
        }
    });

    mainWindow.loadFile(path.join(__dirname, '../index.html'));

    if (process.argv.includes('--dev')) {
        mainWindow.webContents.openDevTools();
    }
};

app.whenReady().then(async () => {
    // Grant the camera (required for Windows) only to the app's own pages; deny everything else
    session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
        const fromApp = isTrustedSender({ senderFrame: { url: webContents.getURL() } });
        callback(permission === 'media' && fromApp);
    });

    spawnPythonProcess().catch(e => console.error('[PY] Early spawn failed, will retry on init:', e.message));

    try {
        tutor = require('./tutor').registerTutor({
            ipcMain,
            app,
            safeStorage,
            getWindow: () => mainWindow,
            appRoot: path.join(__dirname, '..'),
        });
    } catch (e) {
        console.error('[Tutor] Failed to start AI tutor:', e);
    }

    createWindow();

    app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) {
            createWindow();
        }
    });
});

app.on('window-all-closed', () => {
    killPythonProcess();
    if (process.platform !== 'darwin') {
        app.quit();
    }
});

app.on('will-quit', () => {
    killPythonProcess();
    if (tutor) tutor.dispose();
});
