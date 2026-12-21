// Provenance: which commit a model was built from, and whether the published outputs
// (index.html, architecture.md) were rendered from the model.json beside them.
// Deterministic on purpose: it records the commit and its commit date, never the wall clock,
// so rebuilding the same tree gives byte-identical files.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { sha1, stableStringify } from './util.mjs';

function git(cwd, args) {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}

/** `:(exclude)<out>` when the output directory lies inside `dir`, so the map never counts as a change to itself. */
function excludeOut(dir, outDir) {
  if (!outDir) return [];
  const rel = path.relative(dir, outDir);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return [];
  return [`:(exclude)${rel.split(path.sep).join('/')}`];
}

/** Git provenance of one root: { commit, committedAt, uncommitted } or null outside git (or before the first commit). */
export function gitSource(rootAbs, outDir) {
  const head = git(rootAbs, ['log', '-1', '--format=%H%n%cI']);
  if (!head) return null;
  const [commit, committedAt] = head.split('\n');
  const status = git(rootAbs, ['status', '--porcelain', '--untracked-files=all', '--', '.', ...excludeOut(rootAbs, outDir)]);
  return { commit, committedAt, uncommitted: status ? status.split('\n').filter(Boolean).length : 0 };
}

/** Provenance of every root of a model, as stored in `model.source`; null when no root is in git. */
export function modelSource(roots, baseDir, outDir) {
  const out = [];
  for (const r of roots || []) {
    const s = gitSource(path.resolve(baseDir, r.path), outDir);
    if (s) out.push({ root: r.id, ...s });
  }
  return out.length ? out : null;
}

/** Commits on HEAD since `commit` that touch the root (outside the output directory); null if unknown. */
export function commitsSince(rootAbs, commit, outDir) {
  const head = git(rootAbs, ['rev-parse', 'HEAD']);
  if (!head) return null;
  if (head === commit) return 0;
  const n = git(rootAbs, ['rev-list', '--count', `${commit}..HEAD`, '--', '.', ...excludeOut(rootAbs, outDir)]);
  return n === null ? null : Number(n);
}

/** Fingerprint of a model, embedded in index.html so `status` can tell whether the map matches model.json. */
export function modelFingerprint(model) {
  return sha1(stableStringify(model));
}

/** The fingerprint index.html was rendered from, read from its <head>; null if absent. */
export function htmlFingerprint(htmlPath) {
  let fd;
  try {
    fd = fs.openSync(htmlPath, 'r');
    const buf = Buffer.alloc(4096);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    const m = /<meta name="archimaps-model" content="([0-9a-f]+)"/.exec(buf.toString('utf8', 0, n));
    return m ? m[1] : null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/** One-line human description of `model.source`, e.g. "a1b2c3d (2026-12-20), with 3 uncommitted file(s)". */
export function describeSource(source) {
  if (!source?.length) return null;
  const one = (s) => `${s.commit.slice(0, 7)} (${s.committedAt.slice(0, 10)})${s.uncommitted ? `, with ${s.uncommitted} uncommitted file(s)` : ''}`;
  return source.length === 1 ? one(source[0]) : source.map((s) => `${s.root} ${one(s)}`).join('; ');
}
