const { contextBridge, ipcRenderer } = require('electron');

// Expose protected methods that allow the renderer process to use
// the ipcRenderer without exposing the entire object
contextBridge.exposeInMainWorld('electronAPI', {
    // IPC communication
    send: (channel, data) => {
        ipcRenderer.send(channel, data);
    },
    receive: (channel, func) => {
        ipcRenderer.on(channel, (event, ...args) => func(...args));
    },

    // Platform info
    platform: process.platform,
    isElectron: true,

    // ================================================================================
    // MUDRA DETECTION API (uses onnxruntime-node in main process)
    // ================================================================================

    /**
     * Initialize the mudra detection model in main process
     * @returns {Promise<{success: boolean}>}
     */
    mudraInit: () => ipcRenderer.invoke('mudra:init'),

    /**
     * Run mudra detection on image data
     * @param {Float32Array} imageData - Preprocessed image tensor [1, 3, 640, 640]
     * @returns {Promise<{detected: boolean, name?: string, confidence?: number, error?: string}>}
     */
    mudraDetect: (imageData) => ipcRenderer.invoke('mudra:detect', imageData),

    /**
     * Get list of class names
     * @returns {Promise<string[]>}
     */
    mudraGetClasses: () => ipcRenderer.invoke('mudra:getClasses'),

    // ================================================================================
    // AI TUTOR (agent loop runs in main process; API key never reaches the renderer)
    // ================================================================================
    tutor: {
        send: (text) => ipcRenderer.invoke('tutor:send', text),
        getHistory: () => ipcRenderer.invoke('tutor:getHistory'),
        reset: () => ipcRenderer.invoke('tutor:reset'),
        getStatus: () => ipcRenderer.invoke('tutor:getStatus'),
        setApiKey: (key) => ipcRenderer.invoke('tutor:setApiKey', key),
        clearApiKey: () => ipcRenderer.invoke('tutor:clearApiKey'),
        liveUpdate: (payload) => ipcRenderer.send('tutor:liveUpdate', payload),
    },

    // Learner progress & activity from every page (stored in userData/progress.json)
    progress: {
        recordAttempt: (attempt) => ipcRenderer.send('progress:recordAttempt', attempt),
        /** @param {{type: 'library_view'|'live_detect'|'flashcard'|'quiz_question'|'sequence', mudras: string[], correct?: boolean}} activity */
        recordActivity: (activity) => ipcRenderer.send('progress:recordActivity', activity),
        recordQuiz: (quiz) => ipcRenderer.invoke('progress:recordQuiz', quiz),
        getSummary: () => ipcRenderer.invoke('progress:getSummary'),
    },

    // Weekly practice planner (Python LangGraph service behind the main process)
    planner: {
        /** @param {{action: 'approve'|'edit'|'cancel', feedback?: string}} decision */
        resume: (decision) => ipcRenderer.invoke('planner:resume', decision),
        getPending: () => ipcRenderer.invoke('planner:getPending'),
        today: () => ipcRenderer.invoke('planner:today'),
    },

    // Student profile (name, level, goals, language)
    profile: {
        get: () => ipcRenderer.invoke('profile:get'),
        update: (fields) => ipcRenderer.invoke('profile:update', fields),
    },
});
