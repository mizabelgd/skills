// Visualization Engine (packaging side): inlines the viewer, vendor libraries,
// fonts and the model into a single offline HTML file.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { modelFingerprint } from './provenance.mjs';
import { redact } from './redact.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ASSETS = path.join(here, '../../assets');

const read = (p) => fs.readFileSync(path.join(ASSETS, p), 'utf8');
const b64 = (p) => fs.readFileSync(path.join(ASSETS, p)).toString('base64');

const FONTS = [
  ['Geist', 400, 'fonts/geist-sans-latin-400-normal.woff2'],
  ['Geist', 500, 'fonts/geist-sans-latin-500-normal.woff2'],
  ['Geist', 600, 'fonts/geist-sans-latin-600-normal.woff2'],
  ['Geist Mono', 400, 'fonts/geist-mono-latin-400-normal.woff2'],
  ['Geist Mono', 500, 'fonts/geist-mono-latin-500-normal.woff2'],
];

/** Escape JSON so it is safe inside a <script> element. */
export function scriptSafeJson(value) {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

/**
 * @param {object} model  a validated model.json
 * @param {{ generatedAt?: string, baseDir?: string, codeContext?: number }} opts
 *   baseDir: the directory that holds .archimaps/; with it, the map embeds a few lines of code around
 *   each piece of evidence (`codeContext` lines on each side, default 4, 0 to turn off).
 */
export function renderHtml(model, { generatedAt = new Date().toISOString(), baseDir, codeContext } = {}) {
  const fontCss = FONTS.map(([family, weight, file]) => `@font-face{font-family:'${family}';font-style:normal;font-weight:${weight};font-display:swap;src:url(data:font/woff2;base64,${b64(file)}) format('woff2');}`).join('\n');
  const vendor = ['vendor/cytoscape.min.js', 'vendor/elk.bundled.js', 'vendor/cytoscape-elk.js'].map((p) => read(p).replace(/<\/script/gi, '<\\/script')).join('\n;\n');
  const template = read('viewer/template.html');
  const context = baseDir ? codeContextFor(model, baseDir, codeContext) : {};
  const parts = {
    '/*@@FONTS@@*/': fontCss,
    '/*@@CSS@@*/': read('viewer/viewer.css'),
    '/*@@VENDOR@@*/': vendor,
    '/*@@ICONS@@*/': read('viewer/icons.js'),
    '/*@@GRAPH@@*/': read('viewer/graph.js'),
    '/*@@APP@@*/': read('viewer/viewer.js'),
    '@@TITLE@@': escapeHtml(`${model.project?.name || 'Project'} · Archimaps`),
    '@@GENERATED@@': escapeHtml(generatedAt),
    '@@MODEL_HASH@@': modelFingerprint(model),
    // project code may itself contain these placeholders: escape `@` so the @@DATA@@ pass cannot match inside it
    '@@SOURCE@@': scriptSafeJson(context).replace(/@/g, '\\u0040'),
    '@@DATA@@': scriptSafeJson(model), // last: model text is never re-scanned for placeholders
  };
  let html = template;
  // literal replacement (split/join) so `$` sequences in vendor code are never interpreted
  for (const [k, v] of Object.entries(parts)) html = html.split(k).join(v);
  return html;
}

// Files whose surroundings never go into the map, whatever redaction would do: the cited line itself
// is already in model.json (redacted); its neighbours are not needed to read it.
const NO_CONTEXT = /(^|\/)(\.env(\.(?!example$|sample$|template$|dist$)[^/]+)?|[^/]*\.(pem|key|p12|pfx|jks|keystore)|id_[rd]sa[^/]*|[^/]*secret[^/]*|[^/]*credential[^/]*)$/i;
const MAX_ENTRIES = 4000;
const MAX_LINE = 240;
const MAX_RANGE = 40;
const MAX_FILE = 2 * 1024 * 1024;

/**
 * A few lines of code around every evidence location of relations, endpoints and units, keyed by
 * "<root>/<file>:<line>". A location is kept only when its line still holds the quoted snippet (the
 * file may have changed since the build); every line is redacted like the model's snippets.
 */
export function codeContextFor(model, baseDir, around = 4) {
  const n = around === undefined || around === null ? 4 : Math.max(0, Math.min(12, Number(around) || 0));
  if (!n) return {};
  const roots = new Map((model.project?.roots || []).map((r) => [r.id, path.resolve(baseDir, r.path)]));
  const firstRoot = model.project?.roots?.[0]?.id;
  const wanted = [];
  const add = (list, limit = Infinity) => (list || []).slice(0, limit).forEach((e) => e && e.file && e.line && wanted.push(e));
  for (const r of model.relations) if (r.kind !== 'code-dependency') add(r.evidence);
  for (const c of model.components) {
    add(c.evidence, 3);
    for (const i of c.interfaces || []) { add(i.evidence); for (const h of (i.trace || {}).hops || []) add(h.evidence); }
    for (const k of [...(c.rules || []), ...(c.cautions || [])]) add(k.evidence, 2);
    for (const v of c.env || []) add(v.reads, 2);
  }
  for (const u of model.useCases || []) for (const s of u.steps) add(s.evidence);
  for (const l of model.lifecycles || []) for (const t of l.transitions) add(t.evidence, 2);
  for (const k of ['concepts', 'decisions', 'changes', 'readFirst']) for (const g of model.guide?.[k] || []) add(g.evidence, 3);
  // A leaked secret is shown by its redacted line only, whoever cites it: its neighbours could hold the rest of it.
  for (const k of model.risks || []) if (!/^SEC-SECRET/.test(k.rule)) add(k.evidence, 4);
  const secretAt = new Set((model.risks || []).filter((k) => /^SEC-SECRET/.test(k.rule)).flatMap((k) => k.evidence.map((e) => `${e.root || firstRoot}/${e.file}:${e.line}`)));
  wanted.sort((a, b) => (b.endLine || 0) - b.line - ((a.endLine || 0) - a.line) || 0);
  const files = new Map();
  const out = {};
  let count = 0;
  for (const e of wanted) {
    if (count >= MAX_ENTRIES) break;
    const rootId = e.root || firstRoot;
    const key = `${rootId}/${e.file}:${e.line}`; // two citations of one line share the first one's window
    if (out[key] || secretAt.has(key) || NO_CONTEXT.test(e.file)) continue;
    const rootAbs = roots.get(rootId);
    if (!rootAbs) continue;
    const abs = path.resolve(rootAbs, e.file);
    if (abs !== rootAbs && !abs.startsWith(rootAbs + path.sep)) continue; // never read outside the scanned root
    if (!files.has(abs)) {
      let lines = null;
      try {
        if (fs.statSync(abs).size <= MAX_FILE) {
          const text = fs.readFileSync(abs, 'utf8');
          if (!text.includes('\u0000')) lines = text.split(/\r?\n/);
        }
      } catch {
        lines = null;
      }
      files.set(abs, lines);
    }
    const lines = files.get(abs);
    if (!lines || e.line > lines.length) continue;
    const cited = redact(lines[e.line - 1]);
    if (e.snippet && !sameCode(cited, e.snippet)) continue; // the file moved on since the build
    const start = Math.max(1, e.line - (e.endLine > e.line ? 1 : n));
    // a cited range (`endLine`) is shown whole, up to MAX_RANGE lines
    const last = Number.isInteger(e.endLine) && e.endLine > e.line ? Math.min(e.endLine, e.line + MAX_RANGE) : e.line;
    const end = Math.min(lines.length, last === e.line ? e.line + n : last + 1);
    if (lines.slice(start - 1, end).some((l) => /PRIVATE KEY-----/.test(l))) continue; // the body of a key is not redactable line by line
    out[key] = { start, lines: lines.slice(start - 1, end).map((l) => clip(redact(l))) };
    count++;
  }
  return out;
}

const squash = (s) => String(s).replace(/\s+/g, ' ').trim();
function sameCode(line, snippet) {
  const a = squash(line);
  const b = squash(snippet).replace(/…$/, '');
  return Boolean(b) && (a.includes(b) || b.includes(a) || a.startsWith(b.slice(0, 40)));
}
function clip(l) {
  return l.length > MAX_LINE ? l.slice(0, MAX_LINE) + '…' : l;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
}
