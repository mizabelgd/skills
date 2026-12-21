// Detector: inbound interfaces (HTTP routes, GraphQL, gRPC services).
// Emits { type: 'route', method, path, framework }.
import { CODE_LANGS } from '../source.mjs';
import { dirOf } from '../util.mjs';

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

    if (lang === 'proto') {
      code.forEach((l, i) => {
        const m = l.match(/^\s*rpc\s+(\w+)\s*\(/);
        if (m) add(i, 'RPC', m[1], 'grpc');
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
      code.forEach((l, i) => {
        const m = l.match(/\.(?:use|register|route)\(\s*['"`](\/[^'"`]*)['"`]\s*,\s*(\w+)/);
        if (m && importsByName[m[2]]) out.push({ type: 'route-mount', prefix: m[1], target: importsByName[m[2]], file: rel, dir: ctx.dir, evidence: [ctx.ev(i, 'routes:mount')] });
      });
    }

    code.forEach((l, i) => {
      let m;
      if (lang === 'js') {
        // express / fastify / koa-router / hono / elysia
        if ((m = l.match(new RegExp(`\\b(?:app|router|server|api|route|routes|fastify|r|hono)\\.(${METHODS})\\(\\s*['"\`]([^'"\`]+)['"\`]`, 'i')))) add(i, m[1], m[2], 'js-router');
        else if ((m = l.match(/\.route\(\s*['"`]([^'"`]+)['"`]\s*\)\s*\.(get|post|put|patch|delete)/i))) add(i, m[2], m[1], 'js-router');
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
        if ((m = l.match(/\.(GET|POST|PUT|PATCH|DELETE|Get|Post|Put|Patch|Delete|Any|Handle)\(\s*"([^"]+)"/))) add(i, m[1] === 'Handle' ? 'ANY' : m[1], m[2], 'go-router');
        else if ((m = l.match(/HandleFunc\(\s*"(?:(GET|POST|PUT|PATCH|DELETE)\s+)?([^"]+)"/))) add(i, m[1] || 'ANY', m[2], 'net/http');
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
  },
};
