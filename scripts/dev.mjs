#!/usr/bin/env node
/**
 * Runs the bot and web dev servers together.
 *
 *   npm run dev
 *
 * Output from each process is prefixed with [bot] or [web]. Ctrl+C (or either
 * process exiting) stops both. No dependency on concurrently/foreman.
 */
import { execFileSync, spawn } from 'node:child_process';

const isWindows = process.platform === 'win32';
const useColor = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;
const npmCli = process.env.npm_execpath;

const targets = [
  { name: 'bot', color: 35, args: ['run', 'dev', '-w', '@fla/bot'] },
  { name: 'web', color: 36, args: ['run', 'dev', '-w', '@fla/web'] },
];

const children = [];
let shuttingDown = false;
let exitCode = 0;

function paint(colorCode, text) {
  return useColor ? `\x1b[${colorCode}m${text}\x1b[0m` : text;
}

function prefixStream(stream, name, colorCode, output) {
  let pending = '';
  const label = paint(colorCode, `[${name}]`);

  const write = (line) => {
    // Collapse carriage-return progress frames to their last visible state.
    const clean = line.split('\r').filter(Boolean).pop() ?? '';
    output.write(clean.length > 0 ? `${label} ${clean}\n` : `${label}\n`);
  };

  stream.setEncoding('utf8');
  stream.on('data', (chunk) => {
    pending += chunk;
    const lines = pending.split(/\r?\n/);
    pending = lines.pop() ?? '';
    for (const line of lines) write(line);
  });
  stream.on('end', () => {
    if (pending.length > 0) write(pending);
    pending = '';
  });
}

function stopChild(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;

  if (isWindows) {
    try {
      execFileSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
      });
    } catch {
      // Already gone.
    }
    return;
  }

  try {
    child.kill('SIGTERM');
  } catch {
    // Already gone.
  }
}

function shutdown(reason) {
  if (shuttingDown) return;
  shuttingDown = true;

  if (reason) {
    console.log(paint(33, `\n[dev] ${reason} — stopping servers...`));
  }
  for (const child of children) stopChild(child);

  // Let the children flush their final output before this process exits.
  setTimeout(() => process.exit(exitCode), 300).unref();
}

function start({ name, color: colorCode, args }) {
  const command = npmCli ? process.execPath : isWindows ? 'npm.cmd' : 'npm';
  const commandArgs = npmCli ? [npmCli, ...args] : args;

  const child = spawn(command, commandArgs, {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      ...(useColor && !process.env.FORCE_COLOR ? { FORCE_COLOR: '1' } : {}),
    },
    ...(npmCli || !isWindows ? {} : { shell: true }),
    ...(isWindows ? { windowsHide: true } : {}),
  });

  children.push(child);
  prefixStream(child.stdout, name, colorCode, process.stdout);
  prefixStream(child.stderr, name, colorCode, process.stderr);

  child.on('error', (error) => {
    if (shuttingDown) return;
    console.error(paint(31, `[dev] failed to start ${name}: ${error.message}`));
    exitCode = 1;
    shutdown();
  });

  child.on('close', (code, signal) => {
    if (shuttingDown) return;
    const detail = signal ? `signal ${signal}` : `code ${code}`;
    console.error(paint(33, `[dev] ${name} exited (${detail}) — stopping the other server`));
    exitCode = code !== null && code > 0 ? code : 1;
    shutdown();
  });
}

console.log(paint(1, '[dev] starting bot and web'));
console.log(paint(90, '[dev]   bot -> http://127.0.0.1:8787'));
console.log(paint(90, '[dev]   web -> http://localhost:3000'));
console.log(paint(90, '[dev]   Ctrl+C stops both\n'));

for (const target of targets) start(target);

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => shutdown(signal));
}
