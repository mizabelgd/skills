// Detector: inbound interfaces (HTTP routes, GraphQL, gRPC services).
// Emits { type: 'route', method, path, framework }. In JavaScript, `x.get('/path')` may as well be a request
// this code sends: http-verbs.mjs records those as `verb-call`, and the analyzer decides. Screens (`PAGE /orders`) and Next.js server
// actions (`ACTION saveOrder`) are entry points too: in a full-stack app most writes come in through them.
import { CODE_LANGS } from '../source.mjs';
import { dirOf } from '../util.mjs';
import { httpVerbs } from './http-verbs.mjs';

const JS_EXT = ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '/index.ts', '/index.js'];
function resolveRel(fromDir, spec, fileSet) {
  const out = [];
  for (const seg of `${fromDir}/${spec}`.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') out.pop();
    else out.push(seg);
  }
  const base = out.join('/');
  return JS_EXT.map((e) => base + e).find((p) => fileSet.has(p)) || null;
}

const METHODS = 'get|post|put|patch|delete|options|head|all';

export default {
  id: 'routes',
  match: (rel, lang) => CODE_LANGS.has(lang) || lang === 'proto' || /\.(graphql|gql)$/.test(rel),
  detect(ctx) {
    const out = find(ctx);
    if (ctx.lang === 'js') out.push(...httpVerbs(ctx));
    if (ctx.lang === 'js' && out.length) {
      const usesAt = importUses(ctx.code);
      for (const r of out) if (r.type === 'route' || r.type === 'verb-call') r.uses = usesAt(r.evidence[0].line - 1);
    }
    return out;
  },
};

/**
 * Which import lines the top-level statement around a line uses, directly or through helpers of the same file.
 * Two handlers in one file then keep their own imports apart. Name matching only: it is not a call graph.
 */
export function importUses(code) {
  const imports = []; // { names, lines }
  const inImport = new Set();
  for (let i = 0; i < code.length; i++) {
    if (!/^\s*(import\b(?!\s*\()|(?:const|let|var)\s+[\w{][^=]*=\s*require\()/.test(code[i])) continue;
    let j = i;
    while (j < code.length - 1 && j - i < 60 && !/['"][^'"]+['"]/.test(code[j])) j++;
    const names = (code.slice(i, j + 1).join(' ').replace(/['"][^'"]*['"].*$/, '').replace(/\b\w+\s+as\s+/g, '').match(/[A-Za-z_$][\w$]*/g) || []).filter((n) => !/^(import|type|from|const|let|var|require)$/.test(n));
    imports.push({ names: new Set(names), line: j + 1 });
    for (let k = i; k <= j; k++) inImport.add(k);
    i = j;
  }
  const blocks = [];
  code.forEach((l, i) => {
    if (inImport.has(i)) return;
    if (!blocks.length || (/^[^\s})\];,]/.test(l))) blocks.push({ start: i, name: (l.match(/^(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function\*?|const|let|var|class)\s+([\w$]+)/) || [])[1], words: new Set() });
    for (const w of l.match(/[A-Za-z_$][\w$]*/g) || []) blocks[blocks.length - 1].words.add(w);
  });
  return (line) => {
    const first = blocks.filter((b) => b.start <= line).pop();
    if (!first) return imports.map((m) => m.line);
    const seen = new Set([first]);
    for (const b of seen) for (const o of blocks) if (o.name && b.words.has(o.name)) seen.add(o);
    return imports.filter((m) => !m.names.size || [...seen].some((b) => [...m.names].some((n) => b.words.has(n)))).map((m) => m.line);
  };
}

function find(ctx) {
    const out = [];
    const add = (i, method, path, framework) =>
      out.push({ type: 'route', method: String(method).toUpperCase(), path: path || '/', framework, file: ctx.rel, dir: ctx.dir, evidence: [ctx.ev(i, `routes:${framework}`)] });
    const { code, lang, rel } = ctx;

    // File-system routing (Next.js / Nuxt / SvelteKit API routes).
    const fsRoute = rel.match(/(?:^|\/)(?:src\/)?pages\/api\/(.+)\.(?:js|ts|mjs)$/) || rel.match(/(?:^|\/)(?:src\/)?app\/(.*?)\/?route\.(?:js|ts|mjs)$/);
    if (fsRoute && lang === 'js') {
      const p = '/' + (rel.includes('pages/api/') ? 'api/' : '') + fsRoute[1].replace(/\/index$/, '').replace(/\[([^\]]+)\]/g, ':$1').replace(/\([^)]*\)\//g, '');
      let found = false;
      code.forEach((l, i) => {
        const m = l.match(/export\s+(?:async\s+)?(?:function|const)\s+(GET|POST|PUT|PATCH|DELETE|OPTIONS|HEAD)\b/);
        if (m) {
          add(i, m[1], p, 'filesystem');
          found = true;
        }
      });
      if (!found && rel.includes('pages/api/')) {
        const i = code.findIndex((l) => /export\s+default/.test(l));
        if (i !== -1) add(i, 'ANY', p, 'filesystem');
      }
    }

    // Next.js App Router: a page is a screen; `"use server"` functions are callable from the browser.
    const page = lang === 'js' && rel.match(/(?:^|\/)app\/(.*?)\/?page\.(?:jsx?|tsx?|mdx)$/);
    if (page) {
      const i = code.findIndex((l) => /export\s+default/.test(l));
      const p = '/' + page[1].split('/').filter((s) => s && !/^\(.*\)$/.test(s) && !s.startsWith('@')).map((s) => s.replace(/^\[+(?:\.\.\.)?([^\]]+)\]+$/, ':$1')).join('/');
      if (i !== -1) add(i, 'PAGE', p, 'next-page');
    }
    if (lang === 'js') {
      const DIRECTIVE = /^\s*['"]use server['"]\s*;?\s*$/;
      const first = code.findIndex((l) => l.trim());
      const FN = /(?:async\s+function\s+(\w+)|(?:const|let)\s+(\w+)\s*(?::[^=]+)?=\s*(?:\w+\(\s*)?async\b)/;
      if (first !== -1 && DIRECTIVE.test(code[first])) {
        code.forEach((l, i) => {
          const m = /^\s*export\s/.test(l) && l.match(FN);
          if (m) add(i, 'ACTION', m[1] || m[2], 'next-action');
        });
      } else
        code.forEach((l, i) => {
          if (!DIRECTIVE.test(l)) return;
          for (let k = i; k >= Math.max(0, i - 8); k--) {
            const m = code[k].match(FN);
            if (m) return void add(k, 'ACTION', m[1] || m[2], 'next-action');
          }
        });
    }

    if (lang === 'proto') {
      let service;
      code.forEach((l, i) => {
        service = (l.match(/^\s*service\s+(\w+)/) || [])[1] || service;
        const m = l.match(/^\s*rpc\s+(\w+)\s*\(/);
        if (m) add(i, 'RPC', m[1], 'grpc');
        if (m && service) out[out.length - 1].service = service;
      });
      return out;
    }
    if (/\.(graphql|gql)$/.test(rel)) {
      code.forEach((l, i) => {
        if (/^\s*type\s+(Query|Mutation|Subscription)\b/.test(l)) add(i, 'GRAPHQL', l.trim().split(/\s+/)[1], 'graphql');
      });
      return out;
    }

    const text = code.join('\n');
    const nestPrefix = (text.match(/@Controller\(\s*['"`]([^'"`]*)['"`]/) || [])[1];
    const springPrefix = (text.match(/@RequestMapping\(\s*(?:value\s*=\s*|path\s*=\s*)?["']([^"']*)["']/) || [])[1];
    const aspPrefix = (text.match(/\[Route\(\s*"([^"]*)"\s*\)\]\s*(?:\[[^\]]*\]\s*)*(?:public\s+)?(?:sealed\s+)?(?:partial\s+)?class/) || [])[1];
    const join = (a, b) => ('/' + [a, b].filter((x) => x !== undefined && x !== '').join('/')).replace(/\/+/g, '/').replace(/(.)\/$/, '$1');

    // Router mounts: app.use('/api', ordersRouter) + import of ordersRouter -> prefix for that file's routes
    if (lang === 'js' && ctx.fileSet) {
      const importsByName = {};
      code.forEach((l) => {
        const im = l.match(/import\s+(\w+)\s+from\s+['"](\.[^'"]+)['"]/) || l.match(/(?:const|let|var)\s+(\w+)\s*=\s*require\(\s*['"](\.[^'"]+)['"]\s*\)/);
        if (im) importsByName[im[1]] = resolveRel(dirOf(rel), im[2], ctx.fileSet);
      });
      const localMounts = new Map(); // local router -> what it mounts
      let into = null;
      code.forEach((l) => {
        const def = l.match(/^\s*(?:export\s+)?(?:const|let|var)\s+(\w+)\s*(?::[^=]+)?=\s*(?:\w+\.)?Router\(/);
        const on = l.match(/^\s*(\w+)\s*\.(?:use|register)\(/);
        if (def) localMounts.set((into = def[1]), localMounts.get(def[1]) || []);
        else if (on) into = localMounts.has(on[1]) ? on[1] : null;
        if (into) for (const m of l.matchAll(/\.(?:use|register)\(\s*(?:['"`](\/[^'"`]*)['"`]\s*,\s*)?(?:[\w.()]+\s*,\s*)*(\w+)\s*\)/g)) localMounts.get(into).push({ prefix: (m[1] || '').replace(/\/$/, ''), name: m[2] });
        if (/;\s*$/.test(l)) into = null;
      });
      code.forEach((l, i) => {
        for (const m of l.matchAll(/\.(?:use|register|route)\(\s*(?:['"`](\/[^'"`]*)['"`]\s*,\s*)?(?:[\w.()]+\s*,\s*)*(\w+)\s*[,)]/g)) {
          // `const api = Router().use(tags).use(articles)` … `.use('/api', api)`: the prefix reaches what the local router mounts
          const mount = (name, prefix, seen) => {
            if (importsByName[name]) out.push({ type: 'route-mount', prefix, target: importsByName[name], file: rel, dir: ctx.dir, evidence: [ctx.ev(i, 'routes:mount')] });
            else if (!seen.includes(name)) for (const inner of localMounts.get(name) || []) mount(inner.name, prefix + inner.prefix, [...seen, name]);
          };
          if (m[1] || importsByName[m[2]]) mount(m[2], (m[1] || '').replace(/\/$/, ''), []);
        }
      });
    }

    code.forEach((l, i) => {
      let m;
      if (lang === 'js') {
        // `app.get('/x', handler)` is in http-verbs.mjs
        if ((m = l.match(/\.route\(\s*['"`]([^'"`]+)['"`]\s*\)\s*\.(get|post|put|patch|delete)/i))) add(i, m[2], m[1], 'js-router');
        else if ((m = l.match(/fastify\.route\(\s*\{[^}]*method:\s*['"](\w+)['"][^}]*url:\s*['"]([^'"]+)/))) add(i, m[1], m[2], 'fastify');
        // NestJS
        else if ((m = l.match(/@(Get|Post|Put|Patch|Delete|Options|Head|All)\(\s*(?:['"`]([^'"`]*)['"`])?\s*\)/))) add(i, m[1], join(nestPrefix, m[2]), 'nestjs');
        else if ((m = l.match(/@(Query|Mutation|Subscription)\(\s*\(\)\s*=>/)) && /@Resolver/.test(text)) add(i, 'GRAPHQL', m[1], 'nestjs-graphql');
      } else if (lang === 'py') {
        if ((m = l.match(new RegExp(`@\\w+\\.(${METHODS}|websocket)\\(\\s*['"]([^'"]*)['"]`, 'i')))) add(i, m[1] === 'websocket' ? 'WS' : m[1], m[2], 'python-decorator');
        else if ((m = l.match(/@\w+\.route\(\s*['"]([^'"]*)['"](?:.*methods\s*=\s*\[([^\]]*)\])?/))) {
          const methods = m[2] ? m[2].match(/\w+/g) : ['GET'];
          for (const mm of methods) add(i, mm, m[1], 'flask');
        } else if ((m = l.match(/\b(?:path|re_path|url)\(\s*r?['"]([^'"]*)['"]/)) && /urls?\.py$/.test(rel)) add(i, 'ANY', '/' + m[1].replace(/^\^|\$$/g, ''), 'django');
      } else if (lang === 'java') {
        if ((m = l.match(/@(Get|Post|Put|Patch|Delete)Mapping\(\s*(?:value\s*=\s*|path\s*=\s*)?(?:["']([^"']*)["'])?/))) add(i, m[1], join(springPrefix, m[2]), 'spring');
        else if ((m = l.match(/@(GET|POST|PUT|PATCH|DELETE)\b/)) && /@Path/.test(text)) add(i, m[1], (text.match(/@Path\(\s*"([^"]*)"/) || [])[1] || '/', 'jax-rs');
        else if ((m = l.match(/\b(get|post|put|patch|delete)\(\s*"([^"]+)"\s*\)\s*\{/)) && /ktor/.test(text)) add(i, m[1], m[2], 'ktor');
      } else if (lang === 'go') {
        // The path starts with "/" and a handler follows: `r.Header.Get("referer")` and `http.Get(url)` serve nothing.
        const on = (methods, path) => methods.forEach((x) => add(i, x, path, /HandleFunc|Handle\(/.test(l) ? 'net/http' : 'go-router'));
        const named = () => {
          const list = [...(l.match(/\.Methods\(([^)]*)\)/)?.[1] || '').matchAll(/http\.Method(\w+)|"(\w+)"/g)].map((x) => (x[1] || x[2]).toUpperCase());
          return list.filter((x) => x !== 'HEAD' || list.length === 1); // HEAD beside GET is the same endpoint
        };
        if ((m = l.match(/\.(GET|POST|PUT|PATCH|DELETE|Get|Post|Put|Patch|Delete|Any)\(\s*(?:[\w.]+\s*\+\s*)?"(\/[^"]*|)"\s*,/))) add(i, m[1], m[2], 'go-router');
        else if ((m = l.match(/\bHandle(?:Func)?\(\s*(?:[\w.]+\s*\+\s*)?"(?:(GET|POST|PUT|PATCH|DELETE)\s+)?(\/[^"]*)"\s*,/))) on(m[1] ? [m[1]] : named().length ? named() : ['ANY'], m[2]);
      } else if (lang === 'cs') {
        if ((m = l.match(/\[Http(Get|Post|Put|Patch|Delete)(?:\(\s*"([^"]*)"\s*\))?\]/))) add(i, m[1], join(aspPrefix?.replace('[controller]', (rel.match(/(\w+)Controller\.cs$/) || [])[1]?.toLowerCase() || ''), m[2]), 'aspnet');
        else if ((m = l.match(/\.Map(Get|Post|Put|Patch|Delete)\(\s*"([^"]+)"/))) add(i, m[1], m[2], 'aspnet-minimal');
      } else if (lang === 'php') {
        if ((m = l.match(/Route::(get|post|put|patch|delete|any)\(\s*['"]([^'"]+)['"]/i))) add(i, m[1], m[2], 'laravel');
      } else if (lang === 'rb') {
        if ((m = l.match(/^\s*(get|post|put|patch|delete)\s+['"]([^'"]+)['"]/)) && /routes\.rb$/.test(rel)) add(i, m[1], m[2], 'rails');
        else if ((m = l.match(/^\s*resources?\s+:(\w+)/)) && /routes\.rb$/.test(rel)) add(i, 'ANY', '/' + m[1], 'rails');
      } else if (lang === 'rs') {
        if ((m = l.match(/#\[(get|post|put|patch|delete)\(\s*"([^"]+)"/))) add(i, m[1], m[2], 'actix');
        else if ((m = l.match(/\.route\(\s*"([^"]+)"\s*,\s*(get|post|put|patch|delete)/))) add(i, m[2], m[1], 'axum');
      }
    });
    return out;
}
