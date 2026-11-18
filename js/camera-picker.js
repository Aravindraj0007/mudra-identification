/**
 * Camera selection shared by the detection pages.
 * - Lists every camera (built-in, external USB webcam, phone-as-webcam apps)
 * - Remembers the chosen camera between pages and app restarts
 * - Refreshes the list when a camera is plugged in or removed
 * - Falls back to the default camera if the saved one is missing
 * Exposes window.MudraCamera.
 */
(function () {
    const STORAGE_KEY = 'mudra.cameraId';
    const DEFAULT_SIZE = { width: 640, height: 480 };

    function getSavedId() {
        try { return localStorage.getItem(STORAGE_KEY) || ''; } catch (_) { return ''; }
    }

    function saveId(id) {
        try {
            if (id) localStorage.setItem(STORAGE_KEY, id);
            else localStorage.removeItem(STORAGE_KEY);
        } catch (_) { /* storage unavailable: choice lasts for this page only */ }
    }

    async function listCameras() {
        if (!navigator.mediaDevices?.enumerateDevices) return [];
        const devices = await navigator.mediaDevices.enumerateDevices();
        return devices.filter(d => d.kind === 'videoinput');
    }

    function videoConstraints(deviceId, size) {
        const base = { width: { ideal: size.width }, height: { ideal: size.height } };
        return deviceId ? { ...base, deviceId: { exact: deviceId } } : { ...base, facingMode: 'user' };
    }

    /**
     * Opens the saved camera (or the default one) and attaches it to `video`.
     * @returns {Promise<{stream: MediaStream, deviceId: string, label: string}>}
     */
    async function open(video, { deviceId = getSavedId(), size = DEFAULT_SIZE } = {}) {
        let stream;
        try {
            stream = await navigator.mediaDevices.getUserMedia({ video: videoConstraints(deviceId, size) });
        } catch (err) {
            if (!deviceId) throw err;
            // Saved camera unplugged or busy: fall back to the default camera
            console.warn('Saved camera unavailable, using default camera:', err.name);
            stream = await navigator.mediaDevices.getUserMedia({ video: videoConstraints('', size) });
        }
        stop(video);
        video.srcObject = stream;
        await video.play().catch(() => {});
        const track = stream.getVideoTracks()[0];
        return { stream, deviceId: track?.getSettings().deviceId || '', label: track?.label || 'Camera' };
    }

    function stop(video) {
        const stream = video && video.srcObject;
        if (stream && stream.getTracks) stream.getTracks().forEach(t => t.stop());
        if (video) video.srcObject = null;
    }

    /**
     * Calls `onFrame()` for every new video frame (replaces MediaPipe's Camera helper,
     * which cannot choose a specific device). Frames are skipped while onFrame is busy.
     * @returns {function} stop function
     */
    function startFrameLoop(video, onFrame) {
        let active = true;
        let busy = false;
        const useVfc = typeof video.requestVideoFrameCallback === 'function';
        const schedule = () => {
            if (!active) return;
            if (useVfc) video.requestVideoFrameCallback(tick);
            else requestAnimationFrame(tick);
        };
        async function tick() {
            if (!active) return;
            if (!busy && video.readyState >= 2) {
                busy = true;
                try {
                    await onFrame();
                } catch (e) {
                    console.error('Frame processing error:', e);
                } finally {
                    busy = false;
                }
            }
            schedule();
        }
        schedule();
        return () => { active = false; };
    }

    /**
     * Adds a "Camera" dropdown after `anchor`. `onChange(deviceId)` runs when the user
     * picks another camera (the page should reopen its stream if it is running).
     */
    function mountPicker(anchor, { onChange } = {}) {
        const wrap = document.createElement('div');
        wrap.className = 'camera-picker';
        const label = document.createElement('label');
        label.textContent = 'Camera';
        const select = document.createElement('select');
        select.setAttribute('aria-label', 'Choose camera');
        label.appendChild(select);
        wrap.appendChild(label);
        const hint = document.createElement('span');
        hint.className = 'camera-picker-hint';
        wrap.appendChild(hint);
        anchor.insertAdjacentElement('afterend', wrap);

        async function refresh() {
            let cams = [];
            try { cams = await listCameras(); } catch (e) { console.warn('Could not list cameras:', e); }
            const saved = getSavedId();
            select.innerHTML = '';
            const def = document.createElement('option');
            def.value = '';
            def.textContent = 'Default camera';
            select.appendChild(def);
            cams.forEach((cam, i) => {
                const opt = document.createElement('option');
                opt.value = cam.deviceId;
                // Labels are empty until camera permission is granted once
                opt.textContent = cam.label || `Camera ${i + 1}`;
                select.appendChild(opt);
            });
            select.value = cams.some(c => c.deviceId === saved) ? saved : '';
            hint.textContent = cams.length > 1 ? `${cams.length} cameras found`
                : cams.length === 1 ? 'Plug in a USB webcam to switch' : 'No camera found';
        }

        select.addEventListener('change', () => {
            saveId(select.value);
            if (onChange) onChange(select.value);
        });
        // A USB webcam plugged in or removed while the page is open
        navigator.mediaDevices?.addEventListener?.('devicechange', refresh);

        refresh();
        return { refresh, element: wrap };
    }

    window.MudraCamera = { listCameras, open, stop, startFrameLoop, mountPicker, getSavedId };
})();
