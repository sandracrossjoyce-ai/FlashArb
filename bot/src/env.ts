import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';

/**
 * Load workspace-local `.env` first, then fall back to the monorepo root `.env`.
 * Existing `process.env` variables are never overwritten.
 */
export function loadEnvFiles(cwd = process.cwd()): void {
  const candidates = [
    path.resolve(cwd, '.env'),
    path.resolve(cwd, '..', '.env'),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      dotenv.config({ path: candidate, quiet: true });
    }
  }
}

if (!process.env.VITEST) {
  loadEnvFiles();
}
