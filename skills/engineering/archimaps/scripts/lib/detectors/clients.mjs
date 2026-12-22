// Detector: outbound clients found in *code* (not manifests):
//   lib-import      - a catalogued library is imported in this file
//   message         - produce/consume on a topic/queue/subject
//   http-call       - outbound HTTP call (literal URL, env-configured or relative)
//   env-read        - environment variable read; required: true when the code stops without it, false when it has a fallback
//   endpoint-literal- connection string literal (postgres://, redis://, ...)
//   orm-provider    - database engine declared by ORM config (Prisma, Django)
import { lookup, SCHEME_TECH } from '../catalog.mjs';
import { CODE_LANGS } from '../source.mjs';
import { parseEndpoint } from '../util.mjs';

const PY_MODULE = {
  grpc: 'grpcio', MySQLdb: 'mysqlclient', kafka: 'kafka-python', confluent_kafka: 'confluent-kafka', aio_pika: 'aio-pika', nats: 'nats-py',
  sentry_sdk: 'sentry-sdk', slack_sdk: 'slack-sdk', 'google.cloud.pubsub': 'google-cloud-pubsub', 'google.cloud.pubsub_v1': 'google-cloud-pubsub',
  'google.cloud.storage': 'google-cloud-storage', 'azure.storage.blob': 'azure-storage-blob', 'azure.servicebus': 'azure-servicebus',
  'paho.mqtt': 'paho-mqtt', firebase_admin: 'firebase-admin', rest_framework: 'djangorestframework',
};

const JVM_IMPORTS = [
  ['org.springframework.kafka', 'Kafka', 'messaging'], ['org.apache.kafka', 'Kafka', 'messaging'], ['org.springframework.amqp', 'RabbitMQ', 'messaging'],
  ['com.rabbitmq', 'RabbitMQ', 'messaging'], ['redis.clients.jedis', 'Redis', 'datastore'], ['org.springframework.data.redis', 'Redis', 'datastore'],
  ['org.springframework.data.mongodb', 'MongoDB', 'datastore'], ['com.mongodb', 'MongoDB', 'datastore'], ['jakarta.persistence', 'JPA', 'orm'],
  ['javax.persistence', 'JPA', 'orm'], ['org.springframework.data.jpa', 'JPA', 'orm'], ['org.springframework.web.client', 'RestTemplate', 'http'],
  ['org.springframework.web.reactive.function.client', 'WebClient', 'http'], ['org.springframework.cloud.openfeign', 'OpenFeign', 'http'],
  ['software.amazon.awssdk.services.sqs', 'SQS', 'messaging'], ['software.amazon.awssdk.services.s3', 'S3', 'cloud'], ['com.stripe', 'Stripe', 'saas'],
  ['java.net.http', 'java.net.http', 'http'], ['okhttp3', 'OkHttp', 'http'],
];
const CS_USINGS = [
  ['Confluent.Kafka', 'Kafka', 'messaging'], ['RabbitMQ.Client', 'RabbitMQ', 'messaging'], ['MassTransit', 'RabbitMQ', 'messaging'],
  ['StackExchange.Redis', 'Redis', 'datastore'], ['Npgsql', 'PostgreSQL', 'datastore'], ['MongoDB.Driver', 'MongoDB', 'datastore'],
  ['Microsoft.Data.SqlClient', 'SQL Server', 'datastore'], ['Microsoft.EntityFrameworkCore', 'Entity Framework', 'orm'], ['Amazon.SQS', 'SQS', 'messaging'],
  ['Azure.Messaging.ServiceBus', 'Azure Service Bus', 'messaging'], ['Stripe', 'Stripe', 'saas'], ['System.Net.Http', 'HttpClient', 'http'],
];

const ENV_PATTERNS = [
  /process\.env\.([A-Z_][A-Z0-9_]*)/g, /process\.env\[\s*['"]([A-Za-z_][\w]*)['"]\s*\]/g, /import\.meta\.env\.([A-Z_][A-Z0-9_]*)/g,
  /os\.environ\.get\(\s*['"]([\w]+)['"]/g, /os\.environ\[\s*['"]([\w]+)['"]\s*\]/g, /os\.getenv\(\s*['"]([\w]+)['"]/g,
  /os\.Getenv\(\s*"([\w]+)"/g, /os\.LookupEnv\(\s*"([\w]+)"/g, /System\.getenv\(\s*"([\w]+)"/g, /Environment\.GetEnvironmentVariable\(\s*"([\w]+)"/g,
  /\benv\(\s*['"]([A-Z_][\w]*)['"]/g, /ENV\[\s*['"]([\w]+)['"]\s*\]/g, /ENV\.fetch\(\s*['"]([\w]+)['"]/g, /std::env::var\(\s*"([\w]+)"/g,
  /getenv\(\)\s*\.\s*(?:getOrDefault|get)\(\s*"(\w+)"/g, /\b[Cc]onfiguration\[\s*"([A-Z][A-Z0-9_]+)"\s*\]/g,
  /['"]([A-Z_]\w*)['"]\s+(?:not\s+)?in\s+os\.environ\b/g,
  /\b\w*(?:[a-z]Env|Env[A-Z]|_env|env_|getEnv)\w*\(\s*(?:&?[\w.]+\s*,\s*)?["']([A-Z][A-Z0-9]*_[A-Z0-9_]+)["']/g, // a helper: mustMapEnv(&addr, "CART_ADDR")
];
// ${VAR} placeholders (Spring, shell, compose). Not used for JS/Python/Go where
// ${...} is string interpolation of a program variable.
const PLACEHOLDER = /\$\{([A-Z_][A-Z0-9_]*)(?::[^}]*)?\}/g;

function pkgFromSpec(spec) {
  if (!spec || spec.startsWith('.') || spec.startsWith('/')) return null;
  if (spec.startsWith('node:')) return null;
  const parts = spec.split('/');
  return spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
}

export function envNamesIn(text, placeholders = false) {
  const names = [];
  for (const re of ENV_PATTERNS) for (const m of text.matchAll(re)) names.push(m[1]);
  if (placeholders) for (const m of text.matchAll(PLACEHOLDER)) names.push(m[1]);
  return names;
}

/** Whether the code stops without a variable (true), has a fallback (false), or neither is visible beside the read. */
function envNeed(code, i, name) {
  const l = code[i];
  const q = `['"]${name}['"]`;
  if (/\bexcept\b.*\bKeyError\b/.test(code.slice(i, i + 12).join('\n')) && code.slice(Math.max(0, i - 8), i).some((x) => /^\s*try\s*:/.test(x))) return { required: false };
  // Inside a function that may never run (tracing, a feature that is off), stopping there does not make it required.
  let at = i;
  while (at > 0 && !/^(?:\s{0,4}(?:export\s+)?(?:async\s+)?(?:func(?:tion)?|def)\b|\}|\S.*=>\s*\{\s*$)/.test(code[at])) at--;
  const inside = /^\s/.test(l) ? (code[at].match(/(?:func(?:tion)?|def)\s+(?:\([^)]*\)\s*)?(\w+)/) || [])[1] : null;
  if (inside && !/^(main|init|__init__|new\w*|load\w*|\w*config\w*|bootstrap|setup|create(app|server))$/i.test(inside)) return {};
  if (new RegExp(`(\\.${name}|\\[${q}\\]|\\(${q}\\))\\s*(\\|\\||\\?\\?|\\bor\\b|\\?:)|(getenv|get|env|getEnv\\w*|fetch|GetValue\\S*)\\(\\s*${q}\\s*,`).test(l) && !/&\w/.test(l)) return { required: false };
  if (new RegExp(`\\b\\w*(must|require)\\w*\\([^)]*${q}|getOrThrow\\([^)]*${q}`, 'i').test(l) || new RegExp(`os\\.environ\\[${q}\\](?!\\s*=[^=])`).test(l)) return { required: true };
  const v = (l.match(/(?:^|[\s({,])([A-Za-z_]\w*)\s*(?::\s*[\w.|\s]+)?(?::=|=)\s*\S/) || [])[1];
  const names = [name, v].filter(Boolean).join('|');
  for (let k = i; k < Math.min(code.length, i + 8); k++) {
    if (!new RegExp(`\\bif\\b.*\\b(${names})\\b`).test(code[k])) continue;
    if (/\b(throw|raise)\b|panic\(|\bFatal\w*\(|\bexit\(/i.test(code.slice(k, k + 3).join(' '))) return { required: true };
  }
  return /\bin\s+os\.environ\b/.test(l) ? { required: false } : {};
}

export default {
  id: 'clients',
  match: (rel, lang) => CODE_LANGS.has(lang) || lang === 'prisma' || lang === 'props' || /application[^/]*\.ya?ml$/.test(rel),
  detect(ctx) {
    const { code, lang, rel } = ctx;
    const out = [];
    const push = (i, fact, extractor) => out.push({ ...fact, file: rel, dir: ctx.dir, evidence: [ctx.ev(i, `clients:${extractor}`)] });

    // ORM provider declarations
    if (lang === 'prisma') {
      code.forEach((l, i) => {
        const m = l.match(/provider\s*=\s*"(postgresql|postgres|mysql|sqlite|mongodb|sqlserver|cockroachdb)"/);
        if (m) push(i, { type: 'orm-provider', orm: 'Prisma', tech: { postgresql: 'PostgreSQL', postgres: 'PostgreSQL', cockroachdb: 'CockroachDB', mysql: 'MySQL', sqlite: 'SQLite', mongodb: 'MongoDB', sqlserver: 'SQL Server' }[m[1]] }, 'prisma');
        for (const n of envNamesIn(l)) push(i, { type: 'env-read', name: n, required: true }, 'env'); // url = env("DATABASE_URL")
      });
      return out;
    }
    if (lang === 'props' || lang === 'yaml') {
      // Spring application.yml / .properties: env placeholders only (endpoints come from configs detector)
      const seen = new Set();
      code.forEach((l, i) => {
        for (const n of envNamesIn(l, true)) if (!seen.has(n)) {
          seen.add(n);
          push(i, { type: 'env-read', name: n }, 'env');
        }
      });
      return out;
    }

    // ---- library imports -------------------------------------------------
    const imported = []; // {tech, category}
    let inGoImport = false;
    code.forEach((l, i) => {
      let specs = [];
      if (lang === 'js') {
        for (const m of l.matchAll(/(?:from\s+|import\s+|require\(\s*|import\(\s*)['"]([^'"]+)['"]/g)) specs.push(['npm', pkgFromSpec(m[1])]);
      } else if (lang === 'py') {
        const m = l.match(/^\s*(?:from\s+([\w.]+)\s+import|import\s+([\w.]+))/);
        if (m) {
          const mod = m[1] || m[2];
          const two = mod.split('.').slice(0, 3).join('.');
          const cand = PY_MODULE[two] || PY_MODULE[mod.split('.').slice(0, 2).join('.')] || PY_MODULE[mod.split('.')[0]] || mod.split('.')[0];
          specs.push(['pypi', cand]);
        }
      } else if (lang === 'go') {
        if (/^\s*import\s*\($/.test(l)) inGoImport = true;
        else if (inGoImport && /^\s*\)/.test(l)) inGoImport = false;
        const m = l.match(/^\s*(?:import\s+)?(?:[\w.]+\s+)?"([^"]+)"\s*$/);
        if (m && (inGoImport || /^\s*import/.test(l))) specs.push(['go', m[1]]);
      } else if (lang === 'java') {
        const m = l.match(/^\s*import\s+(?:static\s+)?([\w.]+)/);
        if (m) {
          const hit = JVM_IMPORTS.find(([p]) => m[1].startsWith(p));
          if (hit) imported.push({ tech: hit[1], category: hit[2], i, pkg: m[1] });
        }
      } else if (lang === 'cs') {
        const m = l.match(/^\s*using\s+([\w.]+)\s*;/);
        if (m) {
          const hit = CS_USINGS.find(([p]) => m[1] === p || m[1].startsWith(p + '.'));
          if (hit) imported.push({ tech: hit[1], category: hit[2], i, pkg: m[1] });
        }
      }
      for (const [eco, name] of specs) {
        const info = lookup(eco, name);
        if (info) imported.push({ tech: info.tech, category: info.category, kind: info.kind, i, pkg: name, ecosystem: eco });
      }
    });
    for (const im of imported)
      push(im.i, { type: 'lib-import', pkg: im.pkg, ecosystem: im.ecosystem || lang, tech: im.tech, category: im.category, kind: im.kind }, 'import');

    // ---- constants & env-bound variables (same file) ---------------------
    const consts = {};
    const varEnv = {};
    code.forEach((l) => {
      const c = l.match(/\b([A-Za-z_][\w]*)\s*(?::\s*[\w<>[\]]+)?\s*:?=\s*['"`]([^'"`]+)['"`]\s*;?\s*$/);
      if (c) consts[c[1]] = c[2];
      const e = l.match(/\b([A-Za-z_][\w]*)\s*(?::\s*[\w<>[\]|]+)?\s*:?=\s*(.*)$/);
      if (e) {
        const names = envNamesIn(e[2]);
        if (names.length) varEnv[e[1]] = names;
      }
      // object keys:  baseURL: process.env.X  /  ordersUrl: os.getenv("X")
      for (const m of l.matchAll(/\b([A-Za-z_]\w*)\s*:\s*(process\.env\.\w+|import\.meta\.env\.\w+)/g)) varEnv[m[1]] = envNamesIn(m[2]);
    });

    // ---- env reads -------------------------------------------------------
    const seenEnv = new Set();
    const usePlaceholders = lang === 'java' || lang === 'cs' || lang === 'rb' || lang === 'php';
    code.forEach((l, i) => {
      for (const n of envNamesIn(l, usePlaceholders)) if (!seenEnv.has(n)) {
        seenEnv.add(n);
        push(i, { type: 'env-read', name: n, ...envNeed(code, i, n) }, 'env');
      }
    });
    // The environment read as a whole and checked against a list of names: a schema (`z.object({ API_URL: … })`) or
    // `const { API_URL } = process.env`. A prefix the file strips (`key.startsWith('VITE_')`) is part of the real name.
    if (lang === 'js' && /\b(?:process|import\.meta)\.env(?!\s*[.[\w]|\s*\?\.)/.test(code.join('\n'))) {
      const all = code.join('\n');
      const prefix = (all.match(/\.startsWith\(\s*['"`]([A-Z][A-Z0-9]*_(?:[A-Z0-9]+_)*)['"`]/) || [])[1] || '';
      const schema = /\b(?:z|v|t|yup|Joi|joi|s)\.|\b(?:str|num|bool|url|port|email|host|makeValidator)\(/;
      let destructured = false;
      code.forEach((l, i) => {
        if (/^\s*(?:const|let|var)\s*\{/.test(l)) destructured = /\}\s*=\s*(?:process|import\.meta)\.env\b(?!\s*\.)/.test(code.slice(i, i + 40).join('\n').split(';')[0]);
        const names = destructured ? [...l.matchAll(/(?<![\w.$'"])([A-Z][A-Z0-9_]*)(?=\s*[,:=}]|\s*$)/g)].map((m) => m[1]) : [];
        const key = l.match(/^\s*['"]?([A-Z][A-Z0-9_]*)['"]?\s*:/);
        if (key && schema.test(l.trimEnd() + (code[i + 1] || '').trim())) names.push(prefix && !key[1].startsWith(prefix) ? prefix + key[1] : key[1]);
        if (/\}\s*=/.test(l)) destructured = false;
        for (const n of names) if (!seenEnv.has(n)) {
          seenEnv.add(n);
          let end = i;
          while (key && end < i + 8 && end < code.length - 1 && !/,\s*$/.test(code[end])) end++;
          const text = code.slice(i, end + 1).join(' ');
          push(i, { type: 'env-read', name: n, ...(key && schema.test(text) ? { required: !/optional\(|nullish\(|default\w*\(|\bdefault\s*:/.test(text) } : {}) }, 'env');
        }
      });
    }

    // ---- endpoint literals (non-HTTP schemes) ----------------------------
    code.forEach((l, i) => {
      for (const m of l.matchAll(/['"`]((?:jdbc:)?[a-z][a-z0-9+.-]*:\/\/[^'"`\s]+)['"`]/gi)) {
        const ep = parseEndpoint(m[1].replace(/^jdbc:/, ''));
        if (ep && SCHEME_TECH[ep.scheme] && SCHEME_TECH[ep.scheme] !== 'HTTP') push(i, { type: 'endpoint-literal', endpoint: ep, tech: SCHEME_TECH[ep.scheme] }, 'literal');
      }
    });

    // ---- messaging -------------------------------------------------------
    const msgTechs = imported.filter((x) => x.category === 'messaging').map((x) => x.tech);
    const javaKafka = /@KafkaListener|KafkaTemplate/.test(code.join('\n'));
    const javaRabbit = /@RabbitListener|RabbitTemplate/.test(code.join('\n'));
    if (msgTechs.length || javaKafka || javaRabbit) {
      const defaultTech = msgTechs[0] || (javaKafka ? 'Kafka' : 'RabbitMQ');
      const resolveName = (lit, ident) => {
        if (lit) return { name: lit };
        const direct = envNamesIn(ident || '');
        if (direct.length) return { name: null, env: direct };
        if (ident && consts[ident.split('.').pop()]) return { name: consts[ident.split('.').pop()] };
        if (ident && varEnv[ident.split('.').pop()]) return { name: null, env: varEnv[ident.split('.').pop()] };
        if (ident) return { name: null, expr: ident };
        return null;
      };
      const roleNear = (i) => {
        const win = code.slice(Math.max(0, i - 4), i + 2).join(' ');
        if (/\b(subscribe|Subscribe|consume|Consume|consumer|Consumer|NewReader|ReaderConfig|eachMessage|basic_consume|Listener|listen|ReceiveMessage|on\(\s*['"]message)/.test(win)) return 'consumer';
        if (/\b(send|Send|produce|Produce|producer|Producer|publish|Publish|Writer|WriteMessages|emit|SendMessage)/.test(win)) return 'producer';
        return 'unknown';
      };
      code.forEach((l, i) => {
        let m;
        const emit = (role, res, tech = defaultTech, via) => res && push(i, { type: 'message', role, tech, topic: res.name, topicEnv: res.env, topicExpr: res.expr, via }, 'messaging');
        if ((m = l.match(/@KafkaListener\([^)]*topics\s*=\s*\{?\s*"([^"]+)"/))) emit('consumer', { name: m[1] }, 'Kafka', 'KafkaListener');
        else if ((m = l.match(/@RabbitListener\([^)]*queues\s*=\s*\{?\s*"([^"]+)"/))) emit('consumer', { name: m[1] }, 'RabbitMQ', 'RabbitListener');
        else if ((m = l.match(/kafkaTemplate\.send\(\s*(?:"([^"]+)"|([A-Za-z_][\w.]*))/i))) emit('producer', resolveName(m[1], m[2]), 'Kafka', 'KafkaTemplate');
        else if ((m = l.match(/rabbitTemplate\.convertAndSend\(\s*(?:"([^"]+)"|([A-Za-z_][\w.]*))/i))) emit('producer', resolveName(m[1], m[2]), 'RabbitMQ', 'RabbitTemplate');
        else if ((m = l.match(/\.(sendToQueue|basic_publish|publish|Publish|ProduceAsync|Produce|produce|send_and_wait|send)\(\s*(?:['"`]([^'"`]+)['"`]|([A-Za-z_][\w.]*)\s*[,)])/))) {
          if (m[1] === 'send' && !/producer|kafka/i.test(l)) return; // avoid res.send(...) etc.
          if (/^(res|response|ws|socket|self\.send|this)$/.test(m[3] || '')) return;
          emit('producer', resolveName(m[2], m[3]), m[1] === 'sendToQueue' || m[1] === 'basic_publish' ? 'RabbitMQ' : defaultTech, m[1]);
        } else if ((m = l.match(/routing_key\s*=\s*(?:['"]([^'"]+)['"]|([A-Za-z_][\w.]*))/))) emit('producer', resolveName(m[1], m[2]), 'RabbitMQ', 'routing_key');
        else if ((m = l.match(/(?:\.subscribe|\.Subscribe|\.consume|\.basic_consume|AIOKafkaConsumer|KafkaConsumer)\(\s*\[?\s*(?:queue\s*=\s*)?(?:['"`]([^'"`]+)['"`]|([A-Za-z_][\w.]*)\s*[,)\]])/))) {
          if (/^(function|async|\(|self|this)$/.test(m[2] || '')) return;
          emit('consumer', resolveName(m[1], m[2]), defaultTech, 'subscribe');
        } else if ((m = l.match(/\btopics?\s*:\s*\[?\s*(?:['"`]([^'"`]+)['"`]|([A-Za-z_][\w.]*))/))) {
          if (/^(true|false|null)$/.test(m[2] || '')) return;
          emit(roleNear(i), resolveName(m[1], m[2]), defaultTech, 'topic-key');
        } else if ((m = l.match(/\bTopic\s*:\s*(?:"([^"]+)"|([A-Za-z_][\w.]*))/))) emit(roleNear(i), resolveName(m[1], m[2]), defaultTech, 'Topic');
        else if ((m = l.match(/\bQueueUrl\s*[:=]\s*(.+)/))) {
          const env = envNamesIn(m[1]);
          const id = m[1].trim().replace(/[,;})\s].*$/, '');
          emit(roleNear(i), env.length ? { name: null, env } : resolveName(null, varEnv[id] ? null : id) || { name: null, env: varEnv[id] }, 'SQS', 'QueueUrl');
        }
      });
    }

    // ---- outbound HTTP ---------------------------------------------------
    const HTTP = {
      js: [/\bfetch\(\s*(.*)/, /\baxios(?:\.(?:get|post|put|patch|delete|request|head))?\(\s*(.*)/, /\bbaseURL\s*:\s*(.*)/, /\bgot(?:\.(?:get|post|put|patch|delete))?\(\s*(.*)/, /\bky(?:\.(?:get|post|put|patch|delete))\(\s*(.*)/, /new\s+(?:URL|EventSource|WebSocket)\(\s*(.*)/],
      py: [/\b(?:requests|httpx)\.(?:get|post|put|patch|delete|request|head)\(\s*(.*)/, /\b(?:httpx\.(?:Async)?Client|ClientSession)\(\s*base_url\s*=\s*(.*)/, /\b(?:client|session|http)\.(?:get|post|put|patch|delete)\(\s*(f?['"].+)/],
      go: [/\bhttp\.(?:Get|Post|Head|PostForm)\(\s*(.*)/, /\bhttp\.NewRequest(?:WithContext)?\(\s*(?:ctx\s*,\s*)?[^,]+,\s*(.*)/],
      java: [/\.(?:getForObject|getForEntity|postForObject|postForEntity|exchange|put|delete)\(\s*(.*)/, /WebClient\.create\(\s*(.*)/, /\.baseUrl\(\s*(.*)/, /@FeignClient\((.*)/, /URI\.create\(\s*(.*)/],
      cs: [/new\s+Uri\(\s*(.*)/, /\.(?:GetAsync|PostAsync|PutAsync|DeleteAsync|GetFromJsonAsync|PostAsJsonAsync)\(\s*(.*)/],
      rb: [/\b(?:Net::HTTP|HTTParty|Faraday)\.\w+\(\s*(.*)/],
      php: [/Http::\w+\(\s*(.*)/, /->request\(\s*['"]\w+['"]\s*,\s*(.*)/],
      rs: [/reqwest::(?:get|Client)[^(]*\(\s*(.*)/],
    }[lang] || [];
    if (HTTP.length) {
      code.forEach((l, i) => {
        for (const re of HTTP) {
          const m = l.match(re);
          if (!m) continue;
          // arguments often start on the next line: requests.post(\n  "https://..."
          let arg = m[1];
          if (arg.replace(/[\s{(]/g, '') === '') arg += ' ' + code.slice(i + 1, i + 3).join(' ').trim();
          arg = arg.slice(0, 240).trim();
          if (/new\s+URL\(/.test(l) && /^['"`]\//.test(arg)) continue; // builds a same-origin address (a redirect, a link); it calls nothing
          const lit = arg.match(/^f?['"`]([^'"`]*)['"`]?/) || arg.match(/(?:url\s*=\s*|baseUrl\s*=\s*)["']([^"']+)/i);
          let url = null;
          let rpath = null;
          const s = lit ? lit[1] : null;
          if (s) {
            const ep = parseEndpoint(s.replace(/\$\{[^}]*\}|\{[^}]*\}/g, (x) => (/^\$?\{\s*[A-Z_]+\s*\}$/.test(x) ? x : 'x')));
            if (ep && !ep.host.includes('${') && !ep.host.startsWith('{')) url = ep;
            else if (s.startsWith('/')) rpath = (/\/$/.test(s) && /^f?(['"`])[^'"`]*\1\s*\+/.test(arg) ? `${s}:param` : s).replace(/\$\{[^}]*\}/g, ':param').replace(/\$\{[^}]*$/, '');
          }
          const env = envNamesIn(arg);
          for (const id of arg.match(/[A-Za-z_][\w]*/g) || []) {
            if (varEnv[id]) env.push(...varEnv[id]);
            if (!url && consts[id]) {
              const ep = parseEndpoint(consts[id]);
              if (ep) url = ep;
            }
          }
          // template literal: `${API_URL}/orders` -> path after the variable
          if (!rpath) {
            const p = arg.match(/^[`'"f]*\$?\{[^}]+\}(\/[^`'"\s?]*)/);
            if (p) rpath = p[1].replace(/\$\{[^}]*\}|\{[^}]*\}/g, ':param');
          }
          // concatenation: os.Getenv("X") + "/api/orders/" + id
          if (!rpath && !url) {
            const p = arg.match(/\+\s*['"`](\/[^'"`]*)['"`]/);
            if (p) rpath = p[1].replace(/\/$/, '/:param');
          }
          if (!url && !rpath && !env.length) continue;
          if (url && url.scheme !== 'http' && url.scheme !== 'https' && url.scheme !== 'ws' && url.scheme !== 'wss') continue;
          const verb = (l.match(/\.(get|post|put|patch|delete|head)(?:\(|<)/i) || code.slice(i, i + 6).join(' ').match(/\bmethod\s*:\s*['"](\w+)['"]/) || [])[1];
          push(i, { type: 'http-call', ...(/new\s+URL\(/.test(l) && !/\bfetch\(|\baxios\b/.test(l) ? { builds: true } : {}), method: verb ? verb.toUpperCase() : /\bfetch\(/.test(l) ? 'GET' : 'ANY', client: re.source.slice(0, 30), url, path: rpath || url?.path || null, envVars: [...new Set(env)] }, 'http');
          break;
        }
      });
    }
    return out;
  },
};
