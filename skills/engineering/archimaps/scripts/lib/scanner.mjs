// Discovery Engine: walks one or more repository roots, runs every detector
// on every file and returns an *inventory* of raw, evidence-carrying facts.
// It makes no architectural judgement; that is the Analyzer's job.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { walk } from './walk.mjs';
import { CODE_LANGS, langOf, stripComments } from './source.mjs';
import { redactLine } from './redact.mjs';
import { dirOf, sha1, toPosix } from './util.mjs';
import manifests from './detectors/manifests.mjs';
import routes from './detectors/routes.mjs';
import clients from './detectors/clients.mjs';
import imports from './detectors/imports.mjs';
import runtime from './detectors/runtime.mjs';
import orchestration from './detectors/orchestration.mjs';
import iac from './detectors/iac.mjs';
import entities from './detectors/entities.mjs';
import grpc from './detectors/grpc.mjs';
import workflow from './detectors/workflow.mjs';
import hygiene from './detectors/hygiene.mjs';

export const DETECTORS = [manifests, routes, clients, imports, runtime, orchestration, iac, entities, grpc, workflow, hygiene];
export const INVENTORY_VERSION = 1;

export function makeEvidence(rootId, rel, lines, i, extractor) {
  const idx = Math.max(0, Math.min(i, lines.length - 1));
  const snippet = redactLine(rel, lines[idx]).slice(0, 200);
  return { root: rootId, file: rel, line: idx + 1, snippet, extractor: `scanner:${extractor}` };
}

/** Ignored files that git tracks anyway (added by force, or before the ignore rule): those are committed. */
function trackedAmong(rootAbs, rels) {
  if (!rels.length) return new Set();
  const r = spawnSync('git', ['-C', rootAbs, 'ls-files', '-z', '--', ...rels], { encoding: 'utf8' });
  return new Set(r.status === 0 ? r.stdout.split('\0').filter(Boolean) : []);
}

/** Assign short unique ids to roots (basename, de-duplicated). */
export function rootIds(rootPaths) {
  const used = new Map();
  return rootPaths.map((p) => {
    let id = path.basename(path.resolve(p)).toLowerCase().replace(/[^a-z0-9._-]+/g, '-') || 'root';
    const n = used.get(id) || 0;
    used.set(id, n + 1);
    if (n) id = `${id}-${n + 1}`;
    return id;
  });
}

/**
 * @param {string[]} rootPaths absolute or cwd-relative repository roots
 * @param {{ baseDir: string, exclude?: string[], include?: string[], scanTestDirs?: boolean, detectors?: object[] }} opts
 */
export function scan(rootPaths, opts) {
  const baseDir = path.resolve(opts.baseDir);
  const ids = rootIds(rootPaths);
  const detectors = opts.detectors || DETECTORS;
  const inventory = {
    inventoryVersion: INVENTORY_VERSION,
    roots: [],
    facts: [],
    fileHashes: {},
    stats: { files: 0, bytes: 0, byLang: {} },
    skipped: { ignored: 0, binary: 0, large: [], testDirs: [] },
    testFiles: {}, // root -> test files, in the skipped folders too: names only, their content is not read
    errors: [],
    sourceFiles: {},
    fileLines: {}, // root -> { file: lines }, to tell the large files nobody explained
  };
  rootPaths.forEach((rp, idx) => {
    const abs = path.resolve(rp);
    const rootId = ids[idx];
    inventory.roots.push({ id: rootId, path: toPosix(path.relative(baseDir, abs)) || '.' });
    const { files, skipped } = walk(abs, { exclude: opts.exclude, include: opts.include, scanTestDirs: opts.scanTestDirs });
    inventory.skipped.ignored += skipped.ignored;
    inventory.skipped.binary += skipped.binary;
    inventory.testFiles[rootId] = skipped.testFiles.sort();
    inventory.skipped.large.push(...skipped.large.map((f) => `${rootId}/${f}`));
    inventory.skipped.testDirs.push(...skipped.testDirs.map((f) => `${rootId}/${f}`));
    const fileSet = new Set(files.map((f) => f.rel));
    const tracked = trackedAmong(abs, files.filter((f) => f.gitignored).map((f) => f.rel));
    for (const f of [...files, ...skipped.testProjects]) {
      const lang = langOf(f.rel);
      const active = detectors.filter((d) => (!f.commandsOnly || d.id === 'workflow') && d.match(f.rel, lang));
      if (!f.commandsOnly) {
        inventory.stats.files++;
        inventory.stats.bytes += f.size;
        inventory.stats.byLang[lang] = (inventory.stats.byLang[lang] || 0) + 1;
      }
      if (CODE_LANGS.has(lang)) (inventory.sourceFiles[rootId] ||= []).push(f.rel);
      if (!active.length) continue;
      let text;
      try {
        text = fs.readFileSync(f.abs, 'utf8');
      } catch (e) {
        inventory.errors.push({ root: rootId, file: f.rel, message: e.message });
        continue;
      }
      if (text.includes('\u0000')) continue;
      inventory.fileHashes[`${rootId}/${f.rel}`] = sha1(text);
      const lines = text.split(/\r?\n/);
      if (CODE_LANGS.has(lang)) (inventory.fileLines[rootId] ||= {})[f.rel] = lines.length;
      const code = stripComments(text, lang).split(/\r?\n/);
      const ctx = {
        root: rootId,
        rel: f.rel,
        dir: dirOf(f.rel),
        lang,
        text,
        lines,
        code,
        fileSet,
        lockfiles: skipped.lockfiles,
        local: Boolean(f.gitignored) && !tracked.has(f.rel), // on this machine only: never committed
        ev: (i, extractor) => makeEvidence(rootId, f.rel, lines, i, extractor),
      };
      for (const d of active) {
        try {
          for (const fact of d.detect(ctx)) inventory.facts.push({ root: rootId, ...fact });
        } catch (e) {
          inventory.errors.push({ root: rootId, file: f.rel, detector: d.id, message: String(e && e.message).split('\n')[0] });
        }
      }
    }
  });
  return inventory;
}
