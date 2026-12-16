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

function isMonorepoBotDir(cwd: string): boolean {
  return (
    path.basename(cwd).toLowerCase() === 'bot' &&
    fs.existsSync(path.resolve(cwd, '..', 'package.json')) &&
    fs.existsSync(path.resolve(cwd, '..', 'ai'))
  );
}

/**
 * Resolve the default runtime directory consistently whether the bot is started
 * from the monorepo root or from the `bot/` workspace (`npm run dev`).
 * An explicit `RUNTIME_DIR` env var always wins (e.g. Docker `/app/bot/runtime`).
 */
export function resolveRuntimeDir(cwd = process.cwd()): string {
  const configured = process.env.RUNTIME_DIR?.trim();
  if (configured) return path.resolve(configured);
  if (isMonorepoBotDir(cwd)) return path.resolve(cwd, '..', 'runtime');
  return path.resolve(cwd, 'runtime');
}

/**
 * Resolve a relative file path (such as `AI_MODEL_PATH=./models/scorer-v1.json`)
 * against the current working directory first, then fall back to the monorepo root
 * when running inside the `bot/` workspace.
 */
export function resolveWorkspaceFile(filePath: string, cwd = process.cwd()): string {
  if (path.isAbsolute(filePath)) return filePath;
  const local = path.resolve(cwd, filePath);
  if (fs.existsSync(local)) return local;
  if (isMonorepoBotDir(cwd)) {
    const rootCandidate = path.resolve(cwd, '..', filePath);
    if (fs.existsSync(rootCandidate)) return rootCandidate;
  }
  return local;
}

if (!process.env.VITEST) {
  loadEnvFiles();
}
