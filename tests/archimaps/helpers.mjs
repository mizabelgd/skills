// Shared helpers: fixtures are copied to a temp dir so tests never write into the repo.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, '../..');
export const SKILL = path.join(ROOT, 'skills/engineering/archimaps');
export const LIB = path.join(SKILL, 'scripts/lib');
export const CLI = path.join(SKILL, 'scripts/archimaps.mjs');

export function copyFixture(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `archimaps-${name}-`));
  const dest = path.join(dir, name);
  fs.cpSync(path.join(here, 'fixtures', name), dest, { recursive: true });
  return dest;
}

export function tempProject(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'archimaps-tmp-'));
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  }
  return dir;
}

export function cli(cwd, ...args) {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`archimaps ${args.join(' ')} failed (${r.status}):\n${r.stderr}\n${r.stdout}`);
  return r.stdout;
}

export function cliJson(cwd, ...args) {
  return JSON.parse(cli(cwd, ...args, '--json'));
}

export const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
