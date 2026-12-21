// Source-file helpers: language detection and comment stripping that keeps
// line numbers intact, so detectors never match commented-out code.

const LANG_BY_EXT = {
  js: 'js', mjs: 'js', cjs: 'js', jsx: 'js', ts: 'js', tsx: 'js', mts: 'js', cts: 'js', vue: 'js', svelte: 'js',
  py: 'py', go: 'go', java: 'java', kt: 'java', kts: 'java', scala: 'java', groovy: 'java',
  cs: 'cs', fs: 'cs', rb: 'rb', php: 'php', rs: 'rs', ex: 'ex', exs: 'ex',
  yml: 'yaml', yaml: 'yaml', json: 'json', toml: 'toml', tf: 'hcl', hcl: 'hcl',
  properties: 'props', conf: 'conf', xml: 'xml', gradle: 'java', sh: 'sh', prisma: 'prisma', proto: 'proto',
  md: 'doc', mdx: 'doc', txt: 'doc', rst: 'doc', adoc: 'doc',
};

export const CODE_LANGS = new Set(['js', 'py', 'go', 'java', 'cs', 'rb', 'php', 'rs', 'ex']);

export function langOf(rel) {
  const base = rel.split('/').pop();
  if (base === 'Dockerfile' || /^Dockerfile\./.test(base) || /\.dockerfile$/i.test(base)) return 'docker';
  if (base === 'Jenkinsfile') return 'java';
  if (/^\.env(\..+)?$/.test(base)) return 'env';
  if (base === 'Procfile') return 'procfile';
  if (base === 'nginx.conf' || /\.nginx$/.test(base) || /nginx.*\.conf$/.test(rel)) return 'nginx';
  const ext = base.includes('.') ? base.split('.').pop().toLowerCase() : '';
  return LANG_BY_EXT[ext] || 'other';
}

const HASH_COMMENT = new Set(['py', 'rb', 'yaml', 'toml', 'sh', 'env', 'docker', 'props', 'procfile', 'nginx', 'ex', 'conf']);
const SLASH_COMMENT = new Set(['js', 'go', 'java', 'cs', 'php', 'rs', 'hcl', 'prisma', 'proto']);

/**
 * Replace comments with spaces (preserving newlines and columns).
 * String-aware, so "http://x" is not treated as a comment.
 */
export function stripComments(text, lang) {
  const hash = HASH_COMMENT.has(lang) || lang === 'php' || lang === 'hcl';
  const slash = SLASH_COMMENT.has(lang);
  if (!hash && !slash) return text;
  const out = [];
  let i = 0;
  const n = text.length;
  let quote = null;
  let triple = false;
  while (i < n) {
    const c = text[i];
    if (quote) {
      out.push(c);
      if (c === '\\' && i + 1 < n) {
        out.push(text[i + 1]);
        i += 2;
        continue;
      }
      if (triple ? text.startsWith(quote.repeat(3), i) : c === quote) {
        if (triple) {
          out.push(quote, quote);
          i += 3;
        } else i++;
        quote = null;
        triple = false;
        continue;
      }
      if (c === '\n' && quote !== '`' && !triple) quote = null; // unterminated
      i++;
      continue;
    }
    if (c === '"' || c === "'" || (c === '`' && (lang === 'js' || lang === 'go'))) {
      if (lang === 'py' && text.startsWith(c.repeat(3), i)) {
        quote = c;
        triple = true;
        out.push(c, c, c);
        i += 3;
        continue;
      }
      // YAML/env/docker apostrophes inside plain words ("don't") would break state; only
      // treat quotes as strings in code-ish languages.
      if (lang === 'yaml' || lang === 'env' || lang === 'docker' || lang === 'procfile') {
        out.push(c);
        i++;
        continue;
      }
      quote = c;
      out.push(c);
      i++;
      continue;
    }
    if (slash && c === '/' && text[i + 1] === '/') {
      while (i < n && text[i] !== '\n') {
        out.push(' ');
        i++;
      }
      continue;
    }
    if (slash && c === '/' && text[i + 1] === '*') {
      while (i < n && !(text[i] === '*' && text[i + 1] === '/')) {
        out.push(text[i] === '\n' ? '\n' : ' ');
        i++;
      }
      if (i < n) {
        out.push('  ');
        i += 2;
      }
      continue;
    }
    if (hash && c === '#') {
      // YAML: '#' only starts a comment at line start or after whitespace.
      const prev = text[i - 1];
      if ((lang === 'yaml' || lang === 'env' || lang === 'docker' || lang === 'nginx') && prev !== undefined && prev !== ' ' && prev !== '\t' && prev !== '\n') {
        out.push(c);
        i++;
        continue;
      }
      while (i < n && text[i] !== '\n') {
        out.push(' ');
        i++;
      }
      continue;
    }
    out.push(c);
    i++;
  }
  return out.join('');
}

/** Find the 0-based index of the first line matching `re` at/after `from`. */
export function findLine(lines, re, from = 0, to = lines.length) {
  for (let i = Math.max(0, from); i < Math.min(lines.length, to); i++) if (re.test(lines[i])) return i;
  return -1;
}

export function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
