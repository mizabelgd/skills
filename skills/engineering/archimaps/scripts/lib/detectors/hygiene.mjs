// Detector: risks visible in one file, without the architecture around it.
//   risk { rule, subject?, detail, evidence[1] }
// Rules (see ../risk-rules.mjs): SEC-SECRET-TOKEN, SEC-SECRET-LITERAL, SEC-PRIVILEGED-CONTAINER,
// SEC-DATASTORE-PUBLISHED, SEC-CONTAINER-ROOT, OPS-IMAGE-UNPINNED, OPS-NO-RESOURCE-LIMITS.
// Secret values never leave this file: evidence snippets go through redact() like every other snippet.
import { load } from '../../vendor/js-yaml.mjs';
import { SECRET_FALLBACK, TOKEN_PATTERNS, isSecretKey } from '../redact.mjs';
import { classifyImage } from '../catalog.mjs';
import { readable } from './orchestration.mjs';
import { CODE_LANGS, escapeRe, findLine } from '../source.mjs';

const COMPOSE = /(^|\/)(docker-)?compose[^/]*\.ya?ml$/;
const TEXT_LANGS = new Set([...CODE_LANGS, 'yaml', 'json', 'toml', 'hcl', 'props', 'conf', 'xml', 'sh', 'env', 'docker', 'nginx', 'procfile']);
const SECRET_FILES = /(^|\/)(\.npmrc|\.pypirc|\.netrc|\.dockercfg|credentials|[^/]+\.(ini|cfg|pem|key|p12|pfx)|id_(rsa|dsa|ecdsa|ed25519))$/;
const SKIP_FILES = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|composer\.lock|Gemfile\.lock|poetry\.lock|Cargo\.lock|go\.sum)$|\.min\.(js|css)$/;
const PER_FILE = 10;
const SAMPLE_FILE = /(^|\/)[^/]*\.?env[^/]*\.(example|sample|template|dist)$|\.(example|sample|template|dist)(\.[a-z]+)?$/i;
const TEST_FILE = /(\.|_)(test|spec)\.[a-z]+$|(^|\/)test_[^/]*\.py$|_test\.go$|Tests?\.(cs|java|kt)$/;

// Keys whose names contain "token", "secret"… but hold no secret value.
const NOT_A_SECRET = /(ttl|expir\w*|timeout|lifetime|length|size|count|limit|url|uri|endpoint|host|port|path|file|dir|name|ref|field|header|type|policy|enabled|required|algorithm|alg|prefix|suffix|format|version|_?id|key_?id|label|description|rotation|provider|store|mount)$/i;
const PLACEHOLDER = /^(\$\{\{.*\}\}|\$\{[^}]*\}|\$\([^)]*\)|\$[A-Za-z_]\w*|<[^>]*>|\{\{.*\}\}|%\(?[\w.]+\)?s?%?|#\{.*\}|@[\w.]+@|x{3,}|\*{3,}|\.{3,}|-+|changeme|change[-_]?me|change[-_]?this|replace[-_]?me|your[-_ ].*|my[-_]?secret[-_]?here|example|sample|placeholder|todo|tbd|fixme|none|null|nil|undefined|true|false|yes|no|on|off|redacted|dummy|fake|\d{1,6})$/i;
// Translation files name fields ("password", "token") and hold the words a screen shows for them.
const LOCALE_FILE = /(^|\/)(i18n|l10n|intl|locales?|langs?|languages?|translations?)(\/|\.[a-z]+$)|(^|\/)(ar|bg|ca|cs|da|de|el|en|es|et|fa|fi|fr|he|hi|hr|hu|id|it|ja|ko|lt|lv|nb|nl|no|pl|pt|ro|ru|sk|sl|sr|sv|th|tr|uk|vi|zh)([-_][A-Za-z]{2,4})?\.(json|ya?ml|[jt]s|properties)$/i;
// Settings whose name sounds like a secret and whose value is one of a few public words.
// `secretEnv` of Cloud Build lists names of variables, not their values.
const PUBLIC_VALUE = /^(secretEnv\s*:.*|id-token\s*:\s*(write|read|none)|credentials\s*:\s*(include|same-origin|omit))$/i;
const LOOKS_RANDOM = /^(?=.*\d)(?=.*[A-Za-z])[\w+/=.:-]{12,}$/;
const VALUE_FROM_ENV = /(^(var|local|data|module|vars|secrets|inputs|env|self|params|parameters)\.[\w.]+$|^!(Ref|Sub|GetAtt|ImportValue)\b|process\.env|os\.environ|os\.getenv|getenv\(|System\.getenv|ENV\[|env\(|Environment\.GetEnvironmentVariable|secretKeyRef|valueFrom|vault:|ssm:|arn:aws:secretsmanager)/;
const URL_CREDENTIALS = /\b([a-z][a-z0-9+.-]*):\/\/([^:@/\s'"`]+):([^@/\s'"`]+)@/i;

export default {
  id: 'hygiene',
  match: (rel, lang) => !SKIP_FILES.test(rel) && (TEXT_LANGS.has(lang) || SECRET_FILES.test(rel)),
  detect(ctx) {
    const out = [];
    const isCompose = ctx.lang === 'yaml' && COMPOSE.test(ctx.rel);
    const blocks = isCompose ? composeBlocks(ctx.lines) : null;
    const serviceAt = (i) => (blocks ? [...blocks].find(([, b]) => i >= b.start && i < b.end)?.[0] : undefined);
    if (!ctx.local) secrets(ctx, out, serviceAt); // a gitignored .env is where local secrets belong
    if (ctx.lang === 'docker') dockerfile(ctx, out);
    else if (isCompose) compose(ctx, out, blocks);
    else if (ctx.lang === 'yaml' && /^\s*kind\s*:/m.test(ctx.text) && (!ctx.text.includes('{{') || readable(ctx.text))) kubernetes(ctx, out);
    return out;
  },
};

const risk = (ctx, rule, i, detail, subject) => ({ type: 'risk', rule, file: ctx.rel, dir: ctx.dir, detail, ...(subject ? { subject } : {}), evidence: [ctx.ev(i, `hygiene:${rule.toLowerCase()}`)] });

const placeholder = (v) => {
  const s = String(v).trim().replace(/^['"`]|['"`]$/g, '').trim();
  return !s || s.length < 3 || PLACEHOLDER.test(s) || VALUE_FROM_ENV.test(s);
};

/** One finding per line at most; known credential formats win over generic literals. */
function secrets(ctx, out, serviceAt) {
  let found = 0;
  const sample = SAMPLE_FILE.test(ctx.rel) || TEST_FILE.test(ctx.rel); // literals there are fixtures; real credential formats still count
  const code = CODE_LANGS.has(ctx.lang) || ctx.lang === 'hcl';
  const label = (key, value) => PUBLIC_VALUE.test(`${key}: ${value.replace(/^['"]|['"]$/g, '')}`) || /(^|\/)package\.json$/.test(ctx.rel) || (LOCALE_FILE.test(ctx.rel) && !LOOKS_RANDOM.test(value.replace(/^['"]|['"]$/g, ''))) || (code && (/\p{L}/u.test(value) && /[^\x00-\x7F]/.test(value) || value.toLowerCase() === key.toLowerCase()));
  for (let i = 0; i < ctx.lines.length && found < PER_FILE; i++) {
    const raw = ctx.lines[i];
    if (raw.length > 2000) continue;
    // Known formats count even inside comments: a commented key is still a published key.
    const token = TOKEN_PATTERNS.find((re) => new RegExp(re.source).test(raw));
    if (token) {
      out.push(risk(ctx, 'SEC-SECRET-TOKEN', i, `Value with the shape of a real credential (${describeToken(token.source)}).`, serviceAt(i)));
      found++;
      continue;
    }
    if (sample) continue;
    const line = ctx.code[i] || '';
    const u = line.match(URL_CREDENTIALS);
    if (u && !placeholder(u[3]) && u[3] !== u[2]) {
      out.push(risk(ctx, 'SEC-SECRET-LITERAL', i, `Password embedded in a ${u[1]}:// connection string.`, serviceAt(i)));
      found++;
      continue;
    }
    if (code && new RegExp(SECRET_FALLBACK.source, 'i').test(line)) {
      const variable = (line.match(/(?:\benv\b|environ|getenv)[\s?.[("']*(?:get\(["'])?([A-Za-z_]\w*)/) || [])[1];
      out.push({ ...risk(ctx, 'SEC-SECRET-LITERAL', i, `When ${variable ? `\`${variable}\`` : 'the variable'} is not set, the code falls back to a secret written here.`, serviceAt(i)), ...(variable ? { variable } : {}) });
      found++;
      continue;
    }
    const kv = code ? codeAssignment(line) : configAssignment(line, ctx.lang);
    if (kv && isSecretKey(kv.key) && !/pass(?!word|wd|phrase|code|_|-|[A-Z]|$)/.test(kv.key) && !NOT_A_SECRET.test(kv.key) && !placeholder(kv.value) && !label(kv.key, kv.value)) {
      out.push(risk(ctx, 'SEC-SECRET-LITERAL', i, `\`${kv.key}\` is set to a literal value.`, serviceAt(i)));
      found++;
    }
  }
}

function describeToken(src) {
  if (src.includes('AKIA') || src.includes('ASIA')) return 'AWS access key';
  if (src.includes('gh[pousr]') || src.includes('github_pat')) return 'GitHub token';
  if (src.includes('xox')) return 'Slack token';
  if (src.includes('AIza')) return 'Google API key';
  if (src.includes('eyJ')) return 'JSON Web Token';
  if (src.includes('PRIVATE KEY')) return 'private key';
  return 'API key';
}

/** `password = "…"`, `apiKey: '…'`, `"token": "…"` in source code: only quoted literals count. */
function codeAssignment(line) {
  const m = line.match(/["']?([A-Za-z_][\w.-]*)["']?\s*(?::|=|:=|=>)\s*(["'`])([^"'`]*)\2/);
  if (!m || /\$\{|\+\s*$/.test(m[3])) return null;
  if (/\s/.test(m[3].trim())) return null; // a sentence: a label or an error message, not a credential
  return { key: m[1].split('.').pop(), value: m[3] };
}

/** `KEY=value`, `key: value`, `"key": "value"`, `key = "value"` in configuration files. */
function configAssignment(line, lang) {
  if (lang === 'json') {
    const m = line.match(/"([^"]+)"\s*:\s*"([^"]*)"/);
    return m ? { key: m[1], value: m[2] } : null;
  }
  const m = line.match(/^\s*(?:-\s*)?(?:export\s+)?["']?([A-Za-z_][\w.-]*)["']?\s*(?::|=)\s*(.*)$/);
  if (!m) return null;
  let value = m[2].trim();
  if (!value || /^[|>]/.test(value)) return null;
  value = value.replace(/\s+#.*$/, '').replace(/[,;]$/, '').trim();
  return { key: m[1].split('.').pop(), value };
}

/** An image reference with no tag, or `latest`, and no digest. */
function unpinned(image) {
  const img = String(image || '').trim();
  if (!img || img.includes('@') || img.includes('$') || img === 'scratch') return false;
  const last = img.split('/').pop();
  if (!last.includes(':')) return true;
  return last.split(':').pop() === 'latest';
}

function dockerfile(ctx, out) {
  const aliases = new Set();
  let final = null;
  let user = null;
  let made = null; // a user the final stage creates and never switches to
  ctx.code.forEach((l, i) => {
    let m;
    if ((m = l.match(/^\s*FROM\s+(?:--platform=\S+\s+)?(\S+)(?:\s+AS\s+(\S+))?/i))) {
      const image = m[1];
      if (!aliases.has(image.toLowerCase()) && unpinned(image)) out.push(risk(ctx, 'OPS-IMAGE-UNPINNED', i, `Base image \`${image}\` has no pinned tag.`));
      if (m[2]) aliases.add(m[2].toLowerCase());
      final = { image, i };
      user = null;
      made = null;
    } else if ((m = l.match(/^\s*USER\s+(\S+)/i))) user = m[1];
    else if ((m = l.match(/\b(?:adduser|useradd)\s+(.+?)\s*(?:&&|\\|;|$)/))) made = m[1].split(/\s+/).filter((x) => /^[a-z_][\w-]*$/i.test(x)).pop() || null;
  });
  if (!final) return;
  const root = !user || /^(root|0)(:|$)/.test(user);
  if (root && !/nonroot|non-root|rootless/i.test(final.image) && !aliases.has(final.image.toLowerCase()))
    out.push(risk(ctx, 'SEC-CONTAINER-ROOT', final.i, user ? `The final stage switches to \`USER ${user}\`.` : `The final stage (\`FROM ${final.image}\`) sets no USER.${made ? ` It creates the user \`${made}\` and never switches to it: add \`USER ${made}\` before the start command.` : ''}`));
}

/** Line ranges of the top-level `services:` entries of a compose file. */
function composeBlocks(lines) {
  const top = lines.findIndex((l) => /^services\s*:/.test(l));
  if (top === -1) return new Map();
  const blocks = new Map();
  let indent = null;
  let current = null;
  for (let i = top + 1; i < lines.length; i++) {
    const l = lines[i];
    if (!l.trim() || /^\s*#/.test(l)) continue;
    const lead = l.match(/^\s*/)[0].length;
    if (lead === 0) break;
    indent ??= lead;
    const m = lead === indent && l.match(/^\s*['"]?([\w.-]+)['"]?\s*:/);
    if (m) {
      if (current) current.end = i;
      current = { start: i, end: lines.length };
      blocks.set(m[1], current);
    }
  }
  return blocks;
}

function compose(ctx, out, blocks) {
  let doc;
  try {
    doc = load(ctx.text);
  } catch {
    return;
  }
  for (const [name, svc] of Object.entries(doc?.services || {})) {
    if (!svc || typeof svc !== 'object') continue;
    const b = blocks.get(name) || { start: 0, end: ctx.lines.length };
    const at = (re) => {
      const i = findLine(ctx.lines, re, b.start, b.end);
      return i === -1 ? b.start : i;
    };
    if (svc.image && !svc.build && unpinned(svc.image)) out.push(risk(ctx, 'OPS-IMAGE-UNPINNED', at(/^\s*image\s*:/), `Service \`${name}\` uses \`${svc.image}\` without a pinned tag.`, name));
    if (svc.privileged === true) out.push(risk(ctx, 'SEC-PRIVILEGED-CONTAINER', at(/^\s*privileged\s*:/), `Service \`${name}\` runs privileged.`, name));
    for (const k of ['network_mode', 'pid'])
      if (svc[k] === 'host') out.push(risk(ctx, 'SEC-PRIVILEGED-CONTAINER', at(new RegExp(`^\\s*${k}\\s*:`)), `Service \`${name}\` shares the host's ${k === 'pid' ? 'process namespace' : 'network'}.`, name));
    const sock = [].concat(svc.volumes || []).find((v) => /docker\.sock/.test(typeof v === 'string' ? v : v?.source || ''));
    if (sock) out.push(risk(ctx, 'SEC-PRIVILEGED-CONTAINER', at(/docker\.sock/), `Service \`${name}\` mounts the Docker socket.`, name));
    const cls = classifyImage(svc.image);
    if (cls && ['database', 'cache', 'queue', 'storage'].includes(cls.kind))
      for (const p of [].concat(svc.ports || [])) {
        const spec = typeof p === 'object' && p ? `${p.host_ip ? p.host_ip + ':' : ''}${p.published ?? ''}:${p.target ?? ''}` : String(p);
        if (/^(127\.0\.0\.1|localhost|\[?::1\]?):/.test(spec) || (typeof p === 'object' && p?.mode === 'ingress' && !p.published)) continue;
        out.push(risk(ctx, 'SEC-DATASTORE-PUBLISHED', at(new RegExp(escapeRe(String(typeof p === 'object' ? p.target ?? p.published : p)))), `${cls.tech} service \`${name}\` publishes port ${spec} on all interfaces.`, name));
        break;
      }
  }
}

const WORKLOADS = new Set(['Deployment', 'StatefulSet', 'DaemonSet', 'Job', 'CronJob', 'Pod', 'ReplicaSet', 'Rollout']);

function kubernetes(ctx, out) {
  const lines = ctx.lines;
  let start = 0;
  for (let i = 0; i <= lines.length; i++) {
    if (i < lines.length && !/^---\s*$/.test(lines[i])) continue;
    const from = start;
    const to = i;
    start = i + 1;
    let doc;
    try {
      doc = load(lines.slice(from, to).join('\n'));
    } catch {
      continue;
    }
    if (!doc || !WORKLOADS.has(doc.kind) || !doc.metadata?.name) continue;
    const name = doc.metadata.name;
    const spec = doc.kind === 'CronJob' ? doc.spec?.jobTemplate?.spec?.template?.spec : doc.kind === 'Pod' ? doc.spec : doc.spec?.template?.spec;
    if (!spec) continue;
    const at = (re, fallback = from) => {
      const n = findLine(lines, re, from, to);
      return n === -1 ? fallback : n;
    };
    const nameLine = at(new RegExp(`^\\s*name\\s*:\\s*['"]?${escapeRe(name)}['"]?\\s*$`));
    for (const k of ['hostNetwork', 'hostPID', 'hostIPC'])
      if (spec[k] === true) out.push(risk(ctx, 'SEC-PRIVILEGED-CONTAINER', at(new RegExp(`^\\s*${k}\\s*:`), nameLine), `${doc.kind} \`${name}\` sets ${k}: true.`, name));
    if ((spec.volumes || []).some((v) => /docker\.sock/.test(v?.hostPath?.path || ''))) out.push(risk(ctx, 'SEC-PRIVILEGED-CONTAINER', at(/docker\.sock/, nameLine), `${doc.kind} \`${name}\` mounts the Docker socket.`, name));
    for (const c of spec.containers || []) {
      const imageLine = c.image ? at(new RegExp(`^\\s*-?\\s*image\\s*:\\s*['"]?${escapeRe(c.image)}`), nameLine) : nameLine;
      if (unpinned(c.image)) out.push(risk(ctx, 'OPS-IMAGE-UNPINNED', imageLine, `Container \`${c.name}\` of \`${name}\` uses \`${c.image}\` without a pinned tag.`, name));
      if (c.securityContext?.privileged === true) out.push(risk(ctx, 'SEC-PRIVILEGED-CONTAINER', at(/^\s*privileged\s*:\s*true/, imageLine), `Container \`${c.name}\` of \`${name}\` runs privileged.`, name));
      if (!c.resources?.limits) out.push(risk(ctx, 'OPS-NO-RESOURCE-LIMITS', imageLine, `Container \`${c.name}\` of \`${name}\` has no resource limits.`, name));
    }
  }
}
