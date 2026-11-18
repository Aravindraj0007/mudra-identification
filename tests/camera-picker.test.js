const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'js', 'camera-picker.js'), 'utf8');

/** Minimal fake browser: just enough DOM + mediaDevices for js/camera-picker.js */
function makeBrowser({ cameras = [], failIds = [] } = {}) {
    const store = new Map();
    const listeners = {};
    const requests = [];

    function el(tag) {
        const node = {
            tagName: tag.toUpperCase(), children: [], attrs: {}, listeners: {}, textContent: '', value: '', className: '',
            appendChild(c) { this.children.push(c); if (this.tagName === 'SELECT' && !this.value) this.value = c.value; return c; },
            setAttribute(k, v) { this.attrs[k] = v; },
            addEventListener(t, fn) { this.listeners[t] = fn; },
            insertAdjacentElement(_, n) { this.inserted = n; },
            set innerHTML(_) { this.children = []; this.value = ''; },
        };
        if (tag === 'select') {
            let v = '';
            Object.defineProperty(node, 'value', {
                get: () => v,
                set: (x) => { v = node.children.some(o => o.value === x) || x === '' ? x : v; },
            });
        }
        return node;
    }

    const track = (deviceId) => ({ stop() { this.stopped = true; }, getSettings: () => ({ deviceId }), label: `cam ${deviceId}` });
    const window = {
        localStorage: {
            getItem: (k) => (store.has(k) ? store.get(k) : null),
            setItem: (k, v) => store.set(k, String(v)),
            removeItem: (k) => store.delete(k),
        },
        document: { createElement: el },
        navigator: {
            mediaDevices: {
                enumerateDevices: async () => cameras.map(c => ({ kind: 'videoinput', ...c })),
                getUserMedia: async ({ video }) => {
                    const id = video.deviceId?.exact || 'default';
                    requests.push(id);
                    if (failIds.includes(id)) throw Object.assign(new Error('unplugged'), { name: 'NotFoundError' });
                    const t = track(id);
                    return { getTracks: () => [t], getVideoTracks: () => [t] };
                },
                addEventListener: (type, fn) => { listeners[type] = fn; },
            },
        },
        requestAnimationFrame: (fn) => setTimeout(fn, 1),
        console: { warn() {}, error() {}, log() {} },
    };
    window.window = window;
    vm.runInNewContext(SOURCE, { ...window, window, setTimeout });
    return { api: window.MudraCamera, store, listeners, requests, el, window };
}

const fakeVideo = () => ({ srcObject: null, readyState: 4, play: async () => {} });

test('opens the saved external camera when it is plugged in', async () => {
    const b = makeBrowser({ cameras: [{ deviceId: 'builtin' }, { deviceId: 'usb' }] });
    b.store.set('mudra.cameraId', 'usb');
    const video = fakeVideo();
    const r = await b.api.open(video);
    assert.equal(r.deviceId, 'usb');
    assert.deepEqual(b.requests, ['usb']);
    assert.ok(video.srcObject);
});

test('falls back to the default camera when the saved one is unplugged', async () => {
    const b = makeBrowser({ cameras: [{ deviceId: 'builtin' }], failIds: ['usb'] });
    b.store.set('mudra.cameraId', 'usb');
    const r = await b.api.open(fakeVideo());
    assert.deepEqual(b.requests, ['usb', 'default']);
    assert.equal(r.deviceId, 'default');
});

test('switching cameras stops the previous stream', async () => {
    const b = makeBrowser();
    const video = fakeVideo();
    await b.api.open(video, { deviceId: 'a' });
    const first = video.srcObject.getTracks()[0];
    await b.api.open(video, { deviceId: 'b' });
    assert.equal(first.stopped, true);
    b.api.stop(video);
    assert.equal(video.srcObject, null);
});

test('frame loop skips frames while the previous one is still processing, and stops', async () => {
    const b = makeBrowser();
    const video = fakeVideo();
    let calls = 0;
    let concurrent = 0;
    let maxConcurrent = 0;
    const stop = b.api.startFrameLoop(video, async () => {
        calls++; concurrent++; maxConcurrent = Math.max(maxConcurrent, concurrent);
        await new Promise(r => setTimeout(r, 10));
        concurrent--;
    });
    await new Promise(r => setTimeout(r, 60));
    stop();
    const after = calls;
    await new Promise(r => setTimeout(r, 30));
    assert.ok(calls >= 2, 'processed frames');
    assert.equal(maxConcurrent, 1, 'never overlaps');
    assert.equal(calls, after, 'stopped');
});

test('picker lists cameras, remembers the choice and refreshes on plug-in', async () => {
    const cameras = [{ deviceId: 'builtin', label: 'Integrated Webcam' }];
    const b = makeBrowser({ cameras });
    const anchor = b.el('div');
    let changed = null;
    b.api.mountPicker(anchor, { onChange: (id) => { changed = id; } });
    await new Promise(r => setTimeout(r, 5));
    const select = anchor.inserted.children[0].children[0];
    assert.deepEqual(select.children.map(o => o.textContent), ['Default camera', 'Integrated Webcam']);

    cameras.push({ deviceId: 'usb', label: 'Logitech C920' }); // USB webcam plugged in
    await b.listeners.devicechange();
    assert.deepEqual(select.children.map(o => o.textContent), ['Default camera', 'Integrated Webcam', 'Logitech C920']);

    select.value = 'usb';
    select.listeners.change();
    assert.equal(changed, 'usb');
    assert.equal(b.store.get('mudra.cameraId'), 'usb');
});
