// Detector: execution & configuration surface.
//   dockerfile       { baseImages[], expose[], cmd }
//   compose-service  { project, name, image, build{context,dockerfile}, ports[], dependsOn[], env[], volumes[], envFiles[] }
//   env-def          { name, endpoint?, hasValue, scope: 'dotenv' }       (values are never stored)
//   config-endpoint  { key, endpoint }                                     (application.yml, appsettings.json, ...)
//   proxy            { target endpoint, location }                         (nginx)
//   process          { name, command }                                     (Procfile)
import { load } from '../../vendor/js-yaml.mjs';
import { findLine, escapeRe } from '../source.mjs';
import { parseEndpointLoose as parseEndpoint, dirOf } from '../util.mjs';
import { isSecretKey } from '../redact.mjs';

const COMPOSE = /(^|\/)(docker-)?compose[^/]*\.ya?ml$/;
const CONFIG_FILE = /(^|\/)(application[^/]*\.(ya?ml|properties)|appsettings[^/]*\.json|config\/[^/]+\.(ya?ml|json|toml)|settings\.py|config\.(ya?ml|json|toml)|wrangler\.toml|fly\.toml|vite\.config\.[jt]s|next\.config\.[mc]?[jt]s|nuxt\.config\.[jt]s)$/;

export default {
  id: 'runtime',
  match: (rel, lang) => lang === 'docker' || COMPOSE.test(rel) || lang === 'env' || lang === 'nginx' || lang === 'procfile' || CONFIG_FILE.test(rel),
  detect(ctx) {
    const { rel, lang } = ctx;
    if (lang === 'docker') return dockerfile(ctx);
    if (COMPOSE.test(rel)) return compose(ctx);
    if (lang === 'env') return dotenv(ctx);
    if (lang === 'nginx') return nginx(ctx);
    if (lang === 'procfile') return procfile(ctx);
    return configEndpoints(ctx);
  },
};

function dockerfile(ctx) {
  const baseImages = [];
  const expose = [];
  let cmd = null;
  let fromLine = 0;
  const set = new Set(); // ENV and ARG: known inside the image
  const reads = new Map(); // ${VAR} in the start command
  let starting = false;
  ctx.code.forEach((l, i) => {
    let m;
    if ((m = l.match(/^\s*FROM\s+(?:--platform=\S+\s+)?(\S+)/i))) {
      baseImages.push(m[1]);
      fromLine = i;
    } else if ((m = l.match(/^\s*EXPOSE\s+(.+)/i))) expose.push(...m[1].trim().split(/\s+/));
    else if ((m = l.match(/^\s*(CMD|ENTRYPOINT)\s+(.+)/i))) cmd = m[2].trim().slice(0, 160);
    if ((m = l.match(/^\s*(?:ENV|ARG)\s+(\w+)/i))) set.add(m[1]);
    starting = /^\s*(CMD|ENTRYPOINT)\s/i.test(l) || (starting && /\\\s*$/.test(ctx.code[i - 1] || ''));
    if (starting) for (const v of l.matchAll(/\$\{([A-Z_][A-Z0-9_]*)(:?-[^}]*)?\}|\$([A-Z_][A-Z0-9_]*)/g)) if (!reads.has(v[1] || v[3])) reads.set(v[1] || v[3], { i, fallback: Boolean(v[2]) });
  });
  if (!baseImages.length) return [];
  return [{ type: 'dockerfile', file: ctx.rel, dir: ctx.dir, baseImages, expose, cmd, evidence: [ctx.ev(fromLine, 'runtime:dockerfile')] },
    ...[...reads].filter(([n]) => !set.has(n)).map(([name, r]) => ({ type: 'env-read', name, ...(r.fallback ? { required: false } : {}), file: ctx.rel, dir: ctx.dir, evidence: [ctx.ev(r.i, 'runtime:dockerfile')] }))];
}

function envEntries(environment) {
  if (!environment) return [];
  if (Array.isArray(environment))
    return environment.map((e) => {
      const s = String(e);
      const i = s.indexOf('=');
      return i === -1 ? [s, undefined] : [s.slice(0, i), s.slice(i + 1)];
    });
  return Object.entries(environment).map(([k, v]) => [k, v === null || v === undefined ? undefined : String(v)]);
}

function compose(ctx) {
  let doc;
  try {
    doc = load(ctx.text);
  } catch (e) {
    return [{ type: 'parse-error', file: ctx.rel, dir: ctx.dir, message: String(e.message).split('\n')[0], evidence: [ctx.ev(0, 'runtime:compose')] }];
  }
  if (!doc || typeof doc !== 'object' || !doc.services) return [];
  const out = [];
  const lines = ctx.lines;
  const servicesLine = findLine(lines, /^services\s*:/);
  const serviceStarts = Object.keys(doc.services).map((name) => ({ name, i: findLine(lines, new RegExp(`^\\s{1,4}['"]?${escapeRe(name)}['"]?\\s*:`), servicesLine + 1) }));
  serviceStarts.sort((a, b) => a.i - b.i);
  for (const [name, svc] of Object.entries(doc.services)) {
    if (!svc || typeof svc !== 'object') continue;
    const start = serviceStarts.find((s) => s.name === name)?.i ?? 0;
    const next = serviceStarts.find((s) => s.i > start)?.i ?? lines.length;
    const lineIn = (re) => {
      const i = findLine(lines, re, start, next);
      return i === -1 ? start : i;
    };
    const build = svc.build ? (typeof svc.build === 'string' ? { context: svc.build } : { context: svc.build.context || '.', dockerfile: svc.build.dockerfile }) : null;
    const env = envEntries(svc.environment).map(([k, v]) => {
      const i = lineIn(new RegExp(`\\b${escapeRe(k)}\\b`));
      const ep = v ? parseEndpoint(v.replace(/^jdbc:/, '')) : null;
      return { name: k, hasValue: v !== undefined, endpoint: ep, ref: v && /^\$\{?\w+/.test(v) ? v.replace(/[${}]/g, '').split(/[:-]/)[0] : undefined, evidence: ctx.ev(i, 'runtime:compose') };
    });
    const dependsOn = Array.isArray(svc.depends_on) ? svc.depends_on : Object.keys(svc.depends_on || {});
    const envFiles = [].concat(svc.env_file || []).map((f) => (typeof f === 'string' ? f : f.path)).filter(Boolean);
    out.push({
      type: 'compose-service',
      file: ctx.rel,
      dir: ctx.dir,
      project: doc.name || null,
      name,
      image: svc.image || null,
      build,
      ports: [].concat(svc.ports || []).map(String),
      expose: [].concat(svc.expose || []).map(String),
      dependsOn,
      links: [].concat(svc.links || []).map((l) => String(l).split(':')[0]),
      env,
      envFiles,
      volumes: [].concat(svc.volumes || []).map((v) => (typeof v === 'string' ? v : `${v.source || ''}:${v.target || ''}`)),
      command: svc.command ? String(Array.isArray(svc.command) ? svc.command.join(' ') : svc.command).slice(0, 160) : null,
      lines: { image: svc.image ? lineIn(/^\s*image\s*:/) : null, build: build ? lineIn(/^\s*build\s*:/) : null, dependsOn: dependsOn.length ? lineIn(/^\s*depends_on\s*:/) : null },
      evidence: [ctx.ev(start, 'runtime:compose')],
    });
    // attach sub-evidence for image / build / depends_on lines
    const last = out[out.length - 1];
    last.imageEvidence = last.lines.image !== null ? ctx.ev(last.lines.image, 'runtime:compose') : null;
    last.buildEvidence = last.lines.build !== null ? ctx.ev(last.lines.build, 'runtime:compose') : null;
    last.dependsOnEvidence = dependsOn.map((d) => ctx.ev(lineIn(new RegExp(`^\\s*-?\\s*['"]?${escapeRe(d)}['"]?\\s*:?\\s*$`)), 'runtime:compose'));
    delete last.lines;
  }
  return out;
}

function dotenv(ctx) {
  const out = [];
  ctx.lines.forEach((l, i) => {
    const m = l.match(/^\s*(?:export\s+)?([A-Za-z_][\w]*)\s*=\s*(.*)$/);
    if (!m) return;
    const raw = m[2].trim().replace(/^['"]|['"]$/g, '');
    const ep = raw && !isSecretKey(m[1]) ? parseEndpoint(raw) : raw ? parseEndpoint(raw) : null;
    out.push({ type: 'env-def', scope: 'dotenv', file: ctx.rel, dir: ctx.dir, name: m[1], hasValue: raw.length > 0, endpoint: ep, ...(ctx.local ? { local: true } : {}), evidence: [ctx.ev(i, 'runtime:dotenv')] });
  });
  return out;
}

function nginx(ctx) {
  const out = [];
  let location = null;
  const upstreams = {};
  let currentUpstream = null;
  ctx.code.forEach((l, i) => {
    let m;
    if ((m = l.match(/^\s*upstream\s+([\w.-]+)\s*\{/))) currentUpstream = m[1];
    else if (currentUpstream && (m = l.match(/^\s*server\s+([\w.-]+)(?::(\d+))?/))) (upstreams[currentUpstream] ||= []).push({ host: m[1], port: m[2], i });
    else if (currentUpstream && /^\s*\}/.test(l)) currentUpstream = null;
    if ((m = l.match(/^\s*location\s+(?:[=~^*]+\s*)?(\S+)\s*\{/))) location = m[1];
    if ((m = l.match(/^\s*(?:proxy_pass|grpc_pass|fastcgi_pass|uwsgi_pass)\s+([^;]+);/))) {
      const target = m[1].trim();
      const ep = parseEndpoint(target.includes('://') ? target : `http://${target}`);
      if (!ep) return;
      const ups = upstreams[ep.host];
      if (ups) for (const u of ups) out.push({ type: 'proxy', file: ctx.rel, dir: ctx.dir, location, target: { scheme: ep.scheme, host: u.host.toLowerCase(), port: u.port ? Number(u.port) : undefined }, evidence: [ctx.ev(i, 'runtime:nginx'), ctx.ev(u.i, 'runtime:nginx')] });
      else out.push({ type: 'proxy', file: ctx.rel, dir: ctx.dir, location, target: ep, evidence: [ctx.ev(i, 'runtime:nginx')] });
    }
  });
  return out;
}

function procfile(ctx) {
  return ctx.code
    .map((l, i) => {
      const m = l.match(/^([\w-]+)\s*:\s*(.+)$/);
      return m ? { type: 'process', file: ctx.rel, dir: ctx.dir, name: m[1], command: m[2].slice(0, 160), evidence: [ctx.ev(i, 'runtime:procfile')] } : null;
    })
    .filter(Boolean);
}

function configEndpoints(ctx) {
  const out = [];
  const isJsConfig = /\.(m?[jt]s|cjs)$/.test(ctx.rel);
  ctx.code.forEach((l, i) => {
    for (const m of l.matchAll(/["']?([\w.\-[\]]+)["']?\s*[:=]\s*["']?((?:jdbc:)?[a-z][a-z0-9+.-]*:\/\/[^\s"',}]+)/gi)) {
      const ep = parseEndpoint(m[2].replace(/^jdbc:/, '').replace(/^([a-z]+):sqlserver/, 'sqlserver'));
      if (!ep) continue;
      out.push({ type: 'config-endpoint', file: ctx.rel, dir: ctx.dir, key: m[1], endpoint: ep, devProxy: isJsConfig && /proxy|rewrites|target|destination/i.test(ctx.code.slice(Math.max(0, i - 4), i + 1).join(' ')), evidence: [ctx.ev(i, 'runtime:config')] });
    }
    // Django DATABASES ENGINE
    const dj = l.match(/['"]ENGINE['"]\s*:\s*['"]django\.db\.backends\.(\w+)/);
    if (dj) out.push({ type: 'orm-provider', orm: 'Django ORM', tech: { postgresql: 'PostgreSQL', postgresql_psycopg2: 'PostgreSQL', mysql: 'MySQL', sqlite3: 'SQLite', oracle: 'Oracle' }[dj[1]] || dj[1], file: ctx.rel, dir: ctx.dir, evidence: [ctx.ev(i, 'runtime:config')] });
  });
  void dirOf;
  return out;
}
