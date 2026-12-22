// Repository walker: honours .gitignore files (nested), default excludes,
// user include/exclude globs, a size limit and binary detection.
import fs from 'node:fs';
import path from 'node:path';
import { toPosix } from './util.mjs';

export const DEFAULT_EXCLUDES = [
  '.git', 'node_modules', 'vendor', 'dist', 'build', 'out', 'target', 'bin', 'obj',
  '.venv', 'venv', '__pycache__', '.mypy_cache', '.pytest_cache', '.tox',
  '.next', '.nuxt', '.svelte-kit', '.turbo', '.cache', '.gradle', '.idea', '.vscode',
  'coverage', '.terraform', '.serverless', '.archimaps', 'bower_components', 'Pods',
  // Coding-agent tooling (settings, hooks, installed skills): not part of the system's architecture.
  '.agents', '.claude', '.codex', '.cursor', '.windsurf', '.gemini', '.opencode', '.roo', '.kiro', '.cline', '.continue',
];

// Test, fixture and example folders: docker-compose/k8s/Terraform files in them describe test
// set-ups, not the system. Skipped by default and reported; `scanTestDirs: true` brings them back.
export const TEST_DIR_NAMES = new Set([
  'test', 'tests', '__tests__', 'spec', 'specs', 'e2e', 'cypress', 'playwright', 'fixtures', '__fixtures__',
  'testdata', 'test-data', 'mocks', '__mocks__', 'examples', 'example', 'samples',
]);

export const TEST_FILE = /(\.|_)(test|spec|e2e|cy)\.([cm]?[jt]sx?|vue|svelte|py|dart|php|exs?)$|^test_.*\.py$|_test\.go$|Tests?\.(cs|java|kt)$|_spec\.rb$/;
const LOCKFILE = /^(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?)$/;
const MAX_TEST_FILES = 20000;

// An installed agent skill inside another tool folder, e.g. `.github/skills/<name>/SKILL.md`.
const AGENT_SKILL_DIR = /(^|\/)\.[^/]+\/(?:.+\/)?skills\/[^/]+$/;

const BINARY_EXT = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'ico', 'bmp', 'tiff', 'svg', 'pdf', 'zip', 'gz', 'tgz', 'bz2', 'xz', '7z', 'rar',
  'jar', 'war', 'ear', 'class', 'so', 'dylib', 'dll', 'exe', 'o', 'a', 'lib', 'woff', 'woff2', 'ttf', 'otf', 'eot',
  'mp3', 'mp4', 'mov', 'avi', 'webm', 'wav', 'ogg', 'pyc', 'pyo', 'db', 'sqlite', 'sqlite3', 'lock', 'bin', 'dat',
  'parquet', 'avro', 'pb', 'onnx', 'pt', 'h5', 'pkl', 'map',
]);

export const MAX_FILE_BYTES = 1024 * 1024;

/** Convert a gitignore / glob pattern into a RegExp over posix relative paths. */
export function globToRegExp(pattern) {
  let p = pattern;
  const anchored = p.startsWith('/') || p.slice(0, -1).includes('/');
  if (p.startsWith('/')) p = p.slice(1);
  const dirOnly = p.endsWith('/');
  if (dirOnly) p = p.slice(0, -1);
  let re = '';
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === '*') {
      if (p[i + 1] === '*') {
        i++;
        if (p[i + 1] === '/') {
          i++;
          re += '(?:.*/)?';
        } else re += '.*';
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if ('.+^${}()|[]\\'.includes(c)) re += '\\' + c;
    else re += c;
  }
  const prefix = anchored ? '^' : '^(?:.*/)?';
  return { re: new RegExp(prefix + re + '(?:/.*)?$'), dirOnly };
}

function parseIgnore(text, base) {
  const rules = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const negate = line.startsWith('!');
    const { re } = globToRegExp(negate ? line.slice(1) : line);
    rules.push({ re, negate, base });
  }
  return rules;
}

function ignoredBy(rules, rel) {
  let ignored = false;
  for (const r of rules) {
    if (r.base && !(rel === r.base || rel.startsWith(r.base + '/'))) continue;
    const sub = r.base ? rel.slice(r.base.length + 1) : rel;
    if (r.re.test(sub)) ignored = !r.negate;
  }
  return ignored;
}

export function isProbablyBinary(buf) {
  const n = Math.min(buf.length, 8000);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}

/**
 * Walk `rootAbs` and return [{ rel, abs, size }] for text files worth scanning.
 * options: { exclude: [globs], include: [globs], maxBytes, scanTestDirs }
 */
export function walk(rootAbs, options = {}) {
  const excludeGlobs = (options.exclude || []).map((g) => globToRegExp(g).re);
  const includeGlobs = (options.include || []).map((g) => globToRegExp(g).re);
  const maxBytes = options.maxBytes || MAX_FILE_BYTES;
  const excludedDirs = new Set(DEFAULT_EXCLUDES);
  const files = [];
  const skipped = { ignored: 0, large: [], binary: 0, testDirs: [], testFiles: [], lockfiles: [], testProjects: [] };

  /** Test files of a folder that is not scanned, by name alone. */
  function listTests(dirAbs, relDir) {
    let entries;
    try {
      entries = fs.readdirSync(dirAbs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.isSymbolicLink() || skipped.testFiles.length >= MAX_TEST_FILES) continue;
      if (e.isDirectory()) {
        if (!excludedDirs.has(e.name) && !/^(__)?(fixtures?|testdata|test-data|mocks?|examples?|samples)(__)?$/i.test(e.name)) listTests(path.join(dirAbs, e.name), `${relDir}/${e.name}`);
      } else if (TEST_FILE.test(e.name)) skipped.testFiles.push(toPosix(`${relDir}/${e.name}`));
    }
  }

  function visit(dirAbs, relDir, rules) {
    let entries;
    try {
      entries = fs.readdirSync(dirAbs, { withFileTypes: true });
    } catch {
      return;
    }
    const gi = entries.find((e) => e.isFile() && e.name === '.gitignore');
    if (gi) rules = rules.concat(parseIgnore(fs.readFileSync(path.join(dirAbs, '.gitignore'), 'utf8'), relDir));
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      const rel = relDir ? `${relDir}/${e.name}` : e.name;
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        if (excludedDirs.has(e.name)) continue;
        // Python virtualenvs under any name (env/, .env-py/…): never source code.
        if (fs.existsSync(path.join(dirAbs, e.name, 'pyvenv.cfg'))) continue;
        if (!options.scanTestDirs && TEST_DIR_NAMES.has(e.name.toLowerCase())) {
          skipped.testDirs.push(toPosix(rel));
          // How the end-to-end tests are started is written in their own project file.
          if (/^(e2e|tests?|cypress|playwright)$/i.test(e.name))
            for (const f of ['package.json', 'project.json']) {
              const abs = path.join(dirAbs, e.name, f);
              const st = fs.statSync(abs, { throwIfNoEntry: false });
              if (st?.isFile() && st.size <= maxBytes) skipped.testProjects.push({ rel: toPosix(`${rel}/${f}`), abs, size: st.size, commandsOnly: true });
            }
          if (!/^(__)?(fixtures?|testdata|test-data|mocks?|examples?|samples)(__)?$/i.test(e.name)) listTests(path.join(dirAbs, e.name), rel);
          continue;
        }
        if (AGENT_SKILL_DIR.test(rel) && fs.existsSync(path.join(dirAbs, e.name, 'SKILL.md'))) {
          skipped.ignored++;
          continue;
        }
        if (ignoredBy(rules, rel) || ignoredBy(rules, rel + '/')) {
          skipped.ignored++;
          continue;
        }
        if (excludeGlobs.some((re) => re.test(rel))) continue;
        visit(path.join(dirAbs, e.name), rel, rules);
      } else if (e.isFile()) {
        const isEnvExample = /^\.env(\..+)?$/.test(e.name);
        // .env files are usually gitignored but are the best source of service URLs;
        // we read them for hosts only and never persist values.
        const gitignored = ignoredBy(rules, rel);
        if (!isEnvExample && gitignored) {
          skipped.ignored++;
          continue;
        }
        if (excludeGlobs.some((re) => re.test(rel))) continue;
        if (includeGlobs.length && !includeGlobs.some((re) => re.test(rel))) continue;
        if (LOCKFILE.test(e.name)) skipped.lockfiles.push(toPosix(rel)); // which package manager; the content is not read
        const ext = e.name.includes('.') ? e.name.split('.').pop().toLowerCase() : '';
        if (BINARY_EXT.has(ext)) {
          skipped.binary++;
          continue;
        }
        const abs = path.join(dirAbs, e.name);
        const size = fs.statSync(abs).size;
        if (size > maxBytes) {
          skipped.large.push(rel);
          continue;
        }
        if (TEST_FILE.test(e.name)) skipped.testFiles.push(toPosix(rel));
        files.push({ rel: toPosix(rel), abs, size, ...(gitignored ? { gitignored } : {}) });
      }
    }
  }

  visit(rootAbs, '', []);
  return { files, skipped };
}
