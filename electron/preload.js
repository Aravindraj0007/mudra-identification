const { contextBridge, ipcRenderer } = require('electron');

// Expose protected methods that allow the renderer process to use
// the ipcRenderer without exposing the entire object
// Only named, purpose-specific methods are exposed (no generic send/receive on arbitrary channels).
contextBridge.exposeInMainWorld('electronAPI', {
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

    // Live coach: nudges pushed from the main process while practising
    coach: {
        /** @returns {() => void} unsubscribe */
        onNudge: (callback) => {
            const listener = (_event, nudge) => callback(nudge);
            ipcRenderer.on('coach:nudge', listener);
            return () => ipcRenderer.removeListener('coach:nudge', listener);
        },
        /** @param {{id: string, action: 'ask_tutor'|'replan'}} choice */
        act: (choice) => ipcRenderer.invoke('coach:act', choice),
        setEnabled: (on) => ipcRenderer.invoke('coach:setEnabled', on),
        getStatus: () => ipcRenderer.invoke('coach:getStatus'),
    },

    // Agent insights (local traces: latency, tokens, tools, coach strategy results)
    insights: {
        get: () => ipcRenderer.invoke('insights:get'),
    },

    // Student profile (name, level, goals, language)
    profile: {
        get: () => ipcRenderer.invoke('profile:get'),
        update: (fields) => ipcRenderer.invoke('profile:update', fields),
    },
});
