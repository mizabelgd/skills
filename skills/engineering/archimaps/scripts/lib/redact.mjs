// Secret redaction. Every snippet that leaves the scanner goes through here,
// and the validator re-applies it before writing model.json, because the
// model is meant to be committed.

const SECRET_KEY = /(pass(word|wd)?|secret|token|api[_-]?key|apikey|private[_-]?key|access[_-]?key|credential|auth[_-]?key|client[_-]?secret|signing[_-]?key|salt|dsn)/i;

export const TOKEN_PATTERNS = [
  /\bAKIA[0-9A-Z]{16}\b/g, // AWS access key id
  /\bASIA[0-9A-Z]{16}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, // GitHub tokens
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g, // Slack
  /\bsk-(?:ant-|proj-|live_|test_)?[A-Za-z0-9_-]{16,}\b/g, // OpenAI / Anthropic / Stripe-like
  /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{10,}\b/g, // Stripe
  /\bAIza[0-9A-Za-z_-]{30,}\b/g, // Google API key
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}\b/g, // JWT
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/g,
];

const MASK = '***';

export function redact(text) {
  if (!text) return text;
  let out = String(text);
  // Credentials embedded in URLs: scheme://user:pass@host -> scheme://***:***@host
  out = out.replace(/([a-z][a-z0-9+.-]*:\/\/)([^:@/\s'"`]+):([^@/\s'"`]+)@/gi, `$1${MASK}:${MASK}@`);
  out = out.replace(/([a-z][a-z0-9+.-]*:\/\/)([^:@/\s'"`]+)@/gi, (m, s, u) => (u.includes('.') ? m : `${s}${MASK}@`));
  for (const re of TOKEN_PATTERNS) out = out.replace(re, MASK);
  // key = value / key: value / KEY=value where key looks secret.
  out = out.replace(
    /(["']?[A-Za-z0-9_.-]*?)(pass(?:word|wd)?|secret|token|api[_-]?key|apikey|private[_-]?key|access[_-]?key|credential|client[_-]?secret|signing[_-]?key|salt)([A-Za-z0-9_.-]*["']?\s*(?:=|:|=>)\s*)(["'`]?)([^"'`\s,;}{)]+)(["'`]?)/gi,
    (m, pre, key, post, q1, val, q2) => {
      if (/^(process\.env|os\.environ|os\.getenv|env\(|\$\{|\$\(|System\.getenv|Environment\.|config\.|settings\.|import\.meta|true|false|null|none|undefined|\*\*\*)/i.test(val)) return m;
      if (/^[A-Za-z_][A-Za-z0-9_]*\(/.test(val)) return m; // function call
      return `${pre}${key}${post}${q1}${MASK}${q2}`;
    },
  );
  return out;
}

export function isSecretKey(name) {
  return SECRET_KEY.test(name || '');
}

const DOTENV = /(^|\/)\.env(\.[\w.-]+)?$/;
const DOTENV_SAMPLE = /\.(example|sample|template|dist|defaults?)$/;
/** One line of a file, safe to store. In a real .env file only the name is evidence: the value may be private even when it is not a secret. */
export function redactLine(file, line) {
  const text = String(line || '').trim();
  const m = DOTENV.test(file) && !DOTENV_SAMPLE.test(file) && text.match(/^((?:export\s+)?[A-Za-z_]\w*\s*=)\s*\S/);
  return m ? `${m[1]}<value not shown>` : redact(text);
}
