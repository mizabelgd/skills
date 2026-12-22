// `x.get('/path', …)` means two opposite things in JavaScript: a route this unit serves, or a request it sends.
// Only what `x` is tells them apart, so this file records what each file says about its names:
//   verb-call     { receiver, method, path, says?: 'server'|'client', binding?: {name, file}, handler, used }
//   http-binding  { names: {name: 'server'|'client'}, sends, exports, reexports[], uses[] }
// The analyzer follows the binding through imports and turns each verb call into a route or an outbound call.
import { resolveJs } from './imports.mjs';

const SERVER = /^(?:await\s+)?(?:new\s+)?(?:(?:express|restify|jsonServer|KoaRouter|FindMyWay)\s*\.\s*\w+|express|[fF]astify|Router|KoaRouter|OpenAPIHono|Hono|Elysia|polka|createRouter)\s*(?:<[^()]*>)?\s*\(|^require\(\s*['"](?:express|fastify|koa-router|@koa\/router|polka|router)['"]\s*\)(?:\.Router)?\s*\(/;
const SERVER_TYPE = /\b([A-Za-z_$][\w$]*)\??\s*:\s*(?:(?:express|core)\.)?(?:FastifyInstance|Express|Application|Router|IRouter|Hono|Elysia|OpenAPIHono)\b/g;
const CLIENT_TYPE = /\b([A-Za-z_$][\w$]*)\??\s*:\s*(?:AxiosInstance|KyInstance|HttpClient|HttpService|\$Fetch)\b/g;
const CLIENT = /^(?:await\s+)?(?:axios|ky|got|ofetch|\$fetch)\s*\.\s*(?:create|extend)\b|^wretch\s*\(|^new\s+(?:Axios|HttpClient)\b/;
const CLIENT_LIB = /^(axios|ky|got|ofetch|wretch|superagent|undici|node-fetch|cross-fetch|isomorphic-fetch)$/;
const SENDS = /(?<![.\w$])(?:fetch|\$fetch|ofetch|wretch)\s*(?:<[^()]*>)?\(|\baxios\b|\bXMLHttpRequest\b|\bfrom\s+['"](?:ky|got|superagent|undici)['"]/;
const ID = '[A-Za-z_$][\\w$]*';
const VERB = new RegExp(`(?<![\\w$)\\]])(this\\s*\\.\\s*)?(${ID})\\s*\\.\\s*(get|post|put|patch|delete|options|head|all)\\s*(?:<([^()]{0,400}?)>\\s*)?\\(\\s*(['"\`])((?:\\$\\{[^}\\n]*\\}|[^'"\`\\n])*)\\5`, 'g');
const CALL = new RegExp(`(?<![\\w$.])(${ID})\\s*(?:<([^()]{0,400}?)>\\s*)?\\(\\s*(['"\`])(\\/(?:\\$\\{[^}\\n]*\\}|[^'"\`\\n])*)\\3`, 'g');
const CALLER_NAME = /fetch|request|http|api|^(get|post|put|patch|del|delete)(json|data)?$/i;
const FUNCTION_ARG = /^\s*,[\s\S]*?(?:=>|\bfunction\b)/;

/** Names the imports of a file bring in: local name -> { name, file (resolved), pkg }. */
function importedNames(text, dir, fileSet) {
  const out = new Map();
  const put = (local, name, spec) => out.set(local, { name, file: resolveJs(spec, dir, fileSet), pkg: /^[.@~]\/|^\.\./.test(spec) ? null : spec });
  const list = (body, spec) => {
    for (const part of body.split(',')) {
      const m = part.trim().match(new RegExp(`^(?:type\\s+)?(${ID})(?:\\s*(?:as|:)\\s*(${ID}))?$`));
      if (m) put(m[2] || m[1], m[1], spec);
    }
  };
  for (const m of text.matchAll(new RegExp(`\\bimport\\s+(?!type\\b)(?:(${ID})\\s*,?\\s*)?(?:\\{([^}]*)\\}|\\*\\s*as\\s+(${ID}))?\\s*from\\s*['"]([^'"]+)['"]`, 'g'))) {
    if (m[1]) put(m[1], 'default', m[4]);
    if (m[2]) list(m[2], m[4]);
    if (m[3]) put(m[3], '*', m[4]);
  }
  for (const m of text.matchAll(new RegExp(`\\b(?:const|let|var)\\s+(?:(${ID})|\\{([^}]*)\\})\\s*=\\s*require\\(\\s*['"]([^'"]+)['"]\\s*\\)(?!\\s*[.(])`, 'g'))) {
    if (m[1]) put(m[1], 'default', m[3]);
    if (m[2]) list(m[2], m[3]);
  }
  return out;
}

/** Request path as written, with interpolations as parameters and without the query string. */
export function requestPath(raw) {
  return raw
    .replace(/\/\$\{[^}]*\}/g, '/:param')
    .replace(/\$\{[^}]*\}?/g, '') // glued to a segment: a query string or a suffix
    .replace(/[?#].*$/, '')
    .replace(/(:param)+/g, ':param')
    .replace(/(.)\/$/, '$1');
}

export function httpVerbs(ctx) {
  const text = ctx.code.join('\n');
  const starts = [0];
  for (const l of ctx.code) starts.push(starts[starts.length - 1] + l.length + 1);
  const lineAt = (o) => {
    let a = 0;
    let b = starts.length - 1;
    while (a < b - 1) {
      const m = (a + b) >> 1;
      if (starts[m] <= o) a = m;
      else b = m;
    }
    return a;
  };
  const imports = importedNames(text, ctx.dir, ctx.fileSet);
  const sends = SENDS.test(text);

  // ---- what the names of this file are
  const names = {};
  for (const m of text.matchAll(CLIENT_TYPE)) names[m[1]] = 'client';
  for (const m of text.matchAll(SERVER_TYPE)) names[m[1]] = 'server';
  const direct = (text.match(/\b(?:export\s+default|module\.exports\s*=)\s+(.*)/) || [])[1];
  if (direct) names.default = SERVER.test(direct) ? 'server' : CLIENT.test(direct) ? 'client' : undefined;
  for (const m of text.matchAll(new RegExp(`(?<![\\w$])(${ID})\\s*(?::\\s*[^=;(){}\\n]+)?=(?![=>])\\s*([^\\n;]*)`, 'g'))) {
    const rhs = m[2];
    if (SERVER.test(rhs)) names[m[1]] = 'server';
    else if (CLIENT.test(rhs)) names[m[1]] = 'client';
    else {
      const from = (rhs.match(new RegExp(`^(${ID})\\s*(?:\\.\\s*(?:basePath|group|route|use|withTypeProvider|extend)\\b|$)`)) || [])[1];
      if (from && names[from] && from !== m[1]) names[m[1]] = names[from];
    }
  }

  const out = [];
  const at = (o, fact, tag) => out.push({ ...fact, file: ctx.rel, dir: ctx.dir, evidence: [ctx.ev(lineAt(o), `routes:${tag}`)] });
  const bindingOf = (local) => {
    const im = imports.get(local);
    if (!im) return {};
    if (im.pkg && CLIENT_LIB.test(im.pkg)) return { says: 'client' };
    return im.file ? { binding: { name: im.name, file: im.file } } : {};
  };
  for (const m of text.matchAll(VERB)) {
    const [whole, self, receiver, method, generic, , raw] = m;
    if (!/^(\/|\$\{[^}]*\}\/|\*$)/.test(raw)) continue; // `map.get('key')`
    if (/^(axios|ky|got)$/.test(receiver)) continue; // clients.mjs reads these, with their host
    const after = text.slice(m.index + whole.length, m.index + whole.length + 400);
    const before = text.slice(Math.max(0, m.index - 40), m.index);
    at(m.index + whole.lastIndexOf(raw), {
      type: 'verb-call', receiver, method: method.toUpperCase(), raw, path: requestPath(raw.replace(/^\$\{[^}]*\}(?=\/)/, '')),
      ...(self ? { self: true } : {}), ...(names[receiver] ? { says: names[receiver] } : self ? {} : bindingOf(receiver)),
      handler: FUNCTION_ARG.test(after.split(';')[0]) ? 'function' : /^\s*,\s*[^\s)]/.test(after) ? 'value' : 'none',
      used: /(?:\bawait|\breturn|[=(,?:]|=>)\s*$/.test(before) || (generic !== undefined && !/^\s*\{/.test(generic)) || /^[^;]{0,200}?\)\s*\.\s*(?:then|catch|json|data)\b/.test(after),
    }, 'verb');
  }
  // `request<User>('/users')`: a function that sends, imported from another file of the repository
  for (const m of text.matchAll(CALL)) {
    const [whole, fn, , , raw] = m;
    const im = imports.get(fn);
    if (!im?.file || !CALLER_NAME.test(fn) || /^(fetch|require|import)$/.test(fn)) continue;
    const after = text.slice(m.index + whole.length, m.index + whole.length + 300).split(/\n\s*\n|;/)[0];
    const verb = (after.match(/^\s*,\s*\{[^}]*?\bmethod\s*:\s*['"](\w+)['"]/) || [])[1] || (fn.match(/^(get|post|put|patch|del)/i) || [])[1];
    at(m.index, { type: 'verb-call', receiver: fn, callee: true, method: verb ? verb.toUpperCase().replace(/^DEL$/, 'DELETE') : after.startsWith(',') ? 'ANY' : 'GET', raw, path: requestPath(raw), binding: { name: im.name, file: im.file }, handler: 'none', used: true }, 'verb');
  }

  // ---- what other files can learn from this one
  const exported = {};
  for (const m of text.matchAll(new RegExp(`\\bexport\\s*\\{([^}]*)\\}(?!\\s*from)`, 'g')))
    for (const p of m[1].split(',')) {
      const x = p.trim().match(new RegExp(`^(${ID})(?:\\s+as\\s+(${ID}))?$`));
      if (x) exported[x[2] || x[1]] = x[1];
    }
  const def = text.match(new RegExp(`\\bexport\\s+default\\s+(${ID})\\s*;?\\s*$|\\bmodule\\.exports\\s*=\\s*(${ID})\\s*;?\\s*$`, 'm'));
  if (def) exported.default = def[1] || def[2];
  const reexports = [];
  for (const m of text.matchAll(/\bexport\s*(?:\*|\{([^}]*)\})\s*from\s*['"]([^'"]+)['"]/g)) {
    const file = resolveJs(m[2], ctx.dir, ctx.fileSet);
    if (!file) continue;
    if (m[1] === undefined) reexports.push({ name: '*', from: '*', file });
    else for (const p of m[1].split(',')) {
      const x = p.trim().match(new RegExp(`^(${ID})(?:\\s+as\\s+(${ID}))?$`));
      if (x) reexports.push({ name: x[2] || x[1], from: x[1], file });
    }
  }
  const uses = [...new Set([...imports.values()].map((i) => i.file).filter(Boolean))];
  if (Object.keys(names).length || sends || reexports.length || /\bexport\b|module\.exports/.test(text)) {
    const through = Object.fromEntries(Object.entries(exported).filter(([, l]) => imports.get(l)?.file).map(([n, l]) => [n, { name: imports.get(l).name, file: imports.get(l).file }]));
    out.push({ type: 'http-binding', names, sends, exports: exported, through, reexports, uses, file: ctx.rel, dir: ctx.dir, evidence: [ctx.ev(0, 'routes:binding')] });
  }
  return out;
}

const NAMED_CLIENT = /^(api|http|client|rest|\w*(Api|Client|Http|Axios))$/;
const FRAMEWORK_NAME = /^(app|router|server|routes?|fastify|r|hono|\w*Router)$/;

/**
 * Turn verb calls into `route` or `api-call` facts, in place of the detector, which sees one file at a time.
 * `servesHttp(fact)` says whether the unit that holds a file depends on a server framework.
 */
export function resolveVerbs(facts, { servesHttp, isTest }) {
  const files = new Map(facts.filter((f) => f.type === 'http-binding').map((f) => [`${f.root}|${f.file}`, f]));
  /** What an exported name is: 'server', 'client' (it, or a file it imports, sends requests) or null. */
  const what = (root, name, file, depth = 0) => {
    const b = files.get(`${root}|${file}`);
    if (!b || depth > 5) return null;
    const own = b.names[b.exports[name] || name];
    if (own) return own;
    const t = b.through[name] || b.reexports.find((x) => x.name === name);
    const next = t && what(root, t.from || t.name, t.file, depth + 1);
    if (next) return next;
    for (const x of b.reexports) if (x.name === '*') {
      const hit = what(root, name, x.file, depth + 1);
      if (hit) return hit;
    }
    if (b.sends || b.uses.some((f) => files.get(`${root}|${f}`)?.sends)) return 'client';
    return null;
  };
  const out = [];
  for (const f of facts) {
    if (f.type === 'http-binding') continue;
    if (f.type !== 'verb-call') {
      out.push(f);
      continue;
    }
    if (isTest(f)) continue;
    const { receiver, says, binding, handler, used, callee, self, raw, ...rest } = f;
    const proven = says || (binding ? what(f.root, binding.name, binding.file) : null);
    let is = proven;
    // a file that sends requests may still export a router built by a factory of its own
    if (is === 'client' && !says && FRAMEWORK_NAME.test(receiver) && handler === 'function' && !used && servesHttp(f)) is = 'server';
    if (!is && !callee) {
      if (handler === 'function' && !used && (FRAMEWORK_NAME.test(receiver) || servesHttp(f))) is = 'server';
      else if (FRAMEWORK_NAME.test(receiver) && servesHttp(f) && handler !== 'none' && !used) is = 'server';
      else if (NAMED_CLIENT.test(receiver) && !binding && !self && servesHttp(f) && handler !== 'none' && !used) is = 'server';
      else if (NAMED_CLIENT.test(receiver)) is = 'client';
    }
    if (is === 'server' && !callee) {
      if (handler === 'none' && !used && !says) continue;
      out.push({ ...rest, type: 'route', path: raw.replace(/\$\{([^}]*)\}/g, ':param') || '/', framework: 'js-router' });
    } else if (is === 'client') out.push({ ...rest, type: 'api-call', client: receiver, confidence: proven && !(callee && /url|path/i.test(receiver)) ? 'confirmed' : 'inferred' });
  }
  return out;
}

