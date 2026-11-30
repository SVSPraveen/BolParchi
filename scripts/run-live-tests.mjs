import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

function loadEnvFileIfPresent(filename) {
  const fullPath = path.resolve(process.cwd(), filename);
  if (!fs.existsSync(fullPath)) return;
  const lines = fs.readFileSync(fullPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim();
    if (key && !(key in process.env)) {
      process.env[key] = val;
    }
  }
}

loadEnvFileIfPresent('.env.local');
loadEnvFileIfPresent('.env');

process.env.RUN_LIVE_TESTS = '1';

const vitestBin = path.resolve(process.cwd(), 'node_modules/vitest/vitest.mjs');
const res = spawnSync(process.execPath, [vitestBin, 'run', 'tests/live'], {
  stdio: 'inherit',
  env: process.env,
});

process.exit(res.status ?? 1);
