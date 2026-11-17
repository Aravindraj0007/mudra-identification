#!/usr/bin/env node
/** Runs the Python planner tests with the planner virtualenv (cross-platform). */
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const python = path.join(root, 'planner', '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
if (!fs.existsSync(python)) {
    console.error('Planner venv not found. Create it with:\n  python -m venv planner/.venv\n  planner/.venv/Scripts/pip install -r planner/requirements.txt');
    process.exit(1);
}
const r = spawnSync(python, ['-m', 'pytest', '-q', 'planner/tests'], { cwd: root, stdio: 'inherit' });
process.exit(r.status ?? 1);
