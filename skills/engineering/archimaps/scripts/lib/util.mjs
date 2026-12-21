// Small, dependency-free helpers shared by every engine.
import { createHash } from 'node:crypto';
import path from 'node:path';

export const toPosix = (p) => p.split(path.sep).join('/');

export function sha1(text) {
  return createHash('sha1').update(text).digest('hex').slice(0, 12);
}

/** Directory of a posix relative path ('' for files at the root). */
export function dirOf(rel) {
  const i = rel.lastIndexOf('/');
  return i === -1 ? '' : rel.slice(0, i);
}

/** True when `dir` equals `ancestor` or lives below it (posix, relative). */
export function isWithin(dir, ancestor) {
  if (ancestor === '' || ancestor === '.') return true;
  return dir === ancestor || dir.startsWith(ancestor + '/');
}

export function slug(s) {
  return String(s)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._\-/@]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '') || 'x';
}

/** Deterministic key ordering so model.json produces readable git diffs. */
export function stableStringify(value) {
  return JSON.stringify(sortKeys(value), null, 2) + '\n';
}

function sortKeys(v) {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') {
    const out = {};
    for (const k of Object.keys(v).sort()) if (v[k] !== undefined) out[k] = sortKeys(v[k]);
    return out;
  }
  return v;
}

export function byId(a, b) {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function uniq(arr) {
  return [...new Set(arr)];
}

export function uniqBy(arr, keyFn) {
  const seen = new Set();
  const out = [];
  for (const x of arr) {
    const k = keyFn(x);
    if (!seen.has(k)) {
      seen.add(k);
      out.push(x);
    }
  }
  return out;
}

export function evidenceKey(e) {
  return `${e.root || ''}|${e.file}|${e.line}`;
}

/** Merge evidence lists, dedupe and cap (keeping a count of what was dropped). */
export function mergeEvidence(...lists) {
  const all = uniqBy(lists.flat().filter(Boolean), evidenceKey);
  all.sort((a, b) => (a.file + ':' + String(a.line).padStart(6, '0')).localeCompare(b.file + ':' + String(b.line).padStart(6, '0')));
  return all;
}

export const EVIDENCE_CAP = 8;

export function capEvidence(list) {
  if (list.length <= EVIDENCE_CAP) return { evidence: list, more: 0 };
  return { evidence: list.slice(0, EVIDENCE_CAP), more: list.length - EVIDENCE_CAP };
}

/** Parse a URL-ish string into host/port/scheme without keeping credentials. */
export function parseEndpoint(value) {
  if (!value || typeof value !== 'string') return null;
  const m = value.trim().match(/^([a-z][a-z0-9+.-]*):\/\/(?:[^@/\s]*@)?(\[[^\]]+\]|[^:/?#\s]+)(?::(\d+))?(\/[^\s?#]*)?/i);
  if (!m) return null;
  return { scheme: m[1].toLowerCase(), host: m[2].toLowerCase(), port: m[3] ? Number(m[3]) : undefined, path: m[4] || '' };
}

/** Like parseEndpoint, but also accepts scheme-less `host:port[,host:port]` (Kafka brokers, Redis hosts). */
export function parseEndpointLoose(value) {
  const ep = parseEndpoint(value);
  if (ep) return ep;
  if (!value || typeof value !== 'string') return null;
  const m = value.trim().match(/^([A-Za-z][\w.-]*):(\d{2,5})(?:,[\w.-]+:\d{2,5})*$/);
  return m ? { scheme: 'tcp', host: m[1].toLowerCase(), port: Number(m[2]), path: '' } : null;
}

export const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '0.0.0.0', '::1', '[::1]', 'host.docker.internal']);

export function prettyName(s) {
  return String(s).replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}
