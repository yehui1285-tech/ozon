import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const toolsDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(toolsDir, '..');
const suitePath = path.join(toolsDir, 'test-suite.json');
const suite = JSON.parse(fs.readFileSync(suitePath, 'utf8'));

if (!Array.isArray(suite) || !suite.length) {
  throw new Error('tools/test-suite.json must be a non-empty array');
}

const startedAt = Date.now();
for (const entry of suite) {
  if (!entry || typeof entry.name !== 'string' || !Array.isArray(entry.args) || !entry.args.length) {
    throw new Error(`Invalid test-suite entry: ${JSON.stringify(entry)}`);
  }
  try {
    execFileSync(process.execPath, entry.args, { cwd: rootDir, stdio: 'inherit' });
  } catch (err) {
    console.error(`Test suite check failed: ${entry.name} (${entry.args.join(' ')})`);
    process.exit(typeof err?.status === 'number' && err.status !== 0 ? err.status : 1);
  }
}

const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(2);
console.log(`Test suite passed: ${suite.length}/${suite.length} checks (${elapsedSec}s)`);
