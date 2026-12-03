#!/usr/bin/env node
/* Run the website and the Operate backend as one local development system. */

import { spawn } from 'node:child_process';
import { resolve } from 'node:path';

try {
  process.loadEnvFile('.env.local');
} catch {
  // The file is optional; public env vars may already be in the shell.
}

const root = process.cwd();
const children = new Set();
let stopping = false;

function prefixed(name, stream, output) {
  let rest = '';
  stream.on('data', (chunk) => {
    const text = rest + chunk.toString();
    const lines = text.split('\n');
    rest = lines.pop() ?? '';
    for (const line of lines) output.write(`[${name}] ${line}\n`);
  });
  stream.on('end', () => {
    if (rest) output.write(`[${name}] ${rest}\n`);
  });
}

function start(name, command, args, options = {}) {
  const child = spawn(command, args, {
    cwd: options.cwd ?? root,
    env: { ...process.env, ...(options.env ?? {}) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.add(child);
  prefixed(name, child.stdout, process.stdout);
  prefixed(name, child.stderr, process.stderr);
  child.on('exit', (code, signal) => {
    children.delete(child);
    if (!stopping) {
      console.error(`[dev] ${name} exited (${signal ?? code ?? 0}); stopping the other process`);
      stop(code ?? 1);
    }
  });
  return child;
}

function stop(code = 0) {
  stopping = true;
  for (const child of children) child.kill('SIGTERM');
  setTimeout(() => process.exit(code), 500).unref();
}

process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));

start('operate', process.execPath, [resolve(root, 'research/node_modules/tsx/dist/cli.mjs'), 'src/operate/serve.ts'], {
  cwd: resolve(root, 'research'),
  env: {
    OPERATE_ALLOWED_ORIGINS: process.env.OPERATE_ALLOWED_ORIGINS ?? 'http://localhost:3400,http://127.0.0.1:3400',
  },
});
start('web', process.execPath, [resolve(root, 'node_modules/next/dist/bin/next'), 'dev', '-p', process.env.TOMBOLA_PORT ?? '3400']);

console.log('[dev] website: http://localhost:3400');
console.log('[dev] operate backend: http://127.0.0.1:8788');
console.log('[dev] website proxy: http://localhost:3400/api/operate');
