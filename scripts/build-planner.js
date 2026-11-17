#!/usr/bin/env node
/**
 * Builds the Python LangGraph planner into a standalone folder with PyInstaller:
 *   planner/dist/planner-service/planner-service(.exe)
 * electron-builder copies it into resources/planner-service (see "extraResources").
 *
 * Note: on Windows with Smart App Control enabled, an unsigned planner-service.exe
 * is blocked from running. Sign it (or test on a machine without Smart App Control)
 * before shipping. In development the app uses planner/.venv python instead.
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const plannerDir = path.join(__dirname, '..', 'planner');
const python = path.join(plannerDir, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
if (!fs.existsSync(python)) {
    console.error('Planner venv not found (planner/.venv). Install requirements and pyinstaller first.');
    process.exit(1);
}

const args = [
    '-m', 'PyInstaller', '--noconfirm', '--clean', '--onedir', '--console',
    '--name', 'planner-service',
    '--collect-submodules', 'langgraph',
    '--collect-submodules', 'langchain_google_genai',
    '--collect-submodules', 'google.genai',
    '--collect-data', 'langchain_google_genai',
    '--hidden-import', 'langgraph.checkpoint.sqlite',
    '--exclude-module', 'tkinter',
    '--exclude-module', 'pytest',
    'planner_service.py',
];
const r = spawnSync(python, args, { cwd: plannerDir, stdio: 'inherit' });
process.exit(r.status ?? 1);
