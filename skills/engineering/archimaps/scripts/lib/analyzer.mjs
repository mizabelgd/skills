// Architecture Analyzer (deterministic baseline).
// Turns the inventory of raw facts into components and relations, applying
// explicit, documented rules. Every rule records *why* it produced a
// conclusion, and confidence is assigned conservatively:
//   confirmed  - direct evidence for the claim (code + config agree, literal URL, manifest, IaC)
//   inferred   - a heuristic connected the dots; `rationale` explains how
//   unverified - something is referenced but its target could not be resolved
import { lookup, classifyImage, classifyTerraform, SCHEME_TECH, brokerEngine } from './catalog.mjs';
import { RULES, byRisk } from './risk-rules.mjs';
import { requestPath, resolveVerbs } from './detectors/http-verbs.mjs';
import { dirOf, isWithin, slug, prettyName, mergeEvidence, capEvidence, LOCAL_HOSTS, byId, uniq, uniqBy } from './util.mjs';

export const SCHEMA_VERSION = '1.0';

const TEST_DIR = /(^|\/)(tests?|__tests__|spec|specs|e2e|cypress|fixtures|mocks?|__mocks__|testdata|test-utils|stories|examples?|samples?|benchmarks?)(\/|$)/;
const TEST_FILE = /(\.|_)(test|spec)\.[a-z]+$|^test_.*\.py$|_test\.go$|Tests?\.(cs|java|kt)$/;

const LAYER_BY_NAME = [
  [/^(routes?|controllers?|api|apis|handlers?|http|web|endpoints?|resolvers?|views?|rest|graphql|grpc|server|cmd|interfaces?)$/, 'interface'],
  [/^(services?|domain|usecases?|use-cases|core|application|logic|business|models?|entities|aggregates?|features?|modules?)$/, 'domain'],
  [/^(db|database|repositor(y|ies)|dao|data|persistence|stores?|storage|migrations?|infra|infrastructure|adapters?|clients?|integrations?|gateways?|events?|messaging|consumers?|producers?|publishers?|subscribers?|queues?|jobs?|workers?|tasks?|cache)$/, 'infrastructure'],
  [/^(components?|pages?|ui|hooks?|screens?|layouts?|styles?|assets|public|app|routes-ui|widgets?|containers?|store|state|redux)$/, 'presentation'],
  [/^(utils?|lib|libs|common|shared|helpers?|config|configs?|constants?|types?|internal|pkg|support|middlewares?)$/, 'support'],
];

// Folders that only hold the source tree: their subfolders are the modules, not the folder itself.
const SOURCE_ROOTS = new Set(['src', 'source', 'lib-src']);
const SPLIT_FILES = 15; // a module with more source files than this shows its subfolders as modules of their own
const CHILD_FILES = 3; // …when they hold at least this many files (smaller ones stay in the parent)
const SPLIT_DEPTH = 3;
const KEY_FILES = 8;
const ENTRY_FILE = /(^|\/)(main|index|app|server|cli|program|startup|worker|route|page|layout|middleware|proxy|urls|wsgi|asgi|manage)\.[a-z]+$/i;

const VENDOR_HOSTS = [
  [/(^|\.)stripe\.com$/, 'Stripe'], [/(^|\.)twilio\.com$/, 'Twilio'], [/(^|\.)sendgrid\.(com|net)$/, 'SendGrid'], [/(^|\.)openai\.com$/, 'OpenAI'],
  [/(^|\.)anthropic\.com$/, 'Anthropic'], [/(^|\.)slack\.com$/, 'Slack'], [/(^|\.)sentry\.io$/, 'Sentry'], [/(^|\.)github\.com$/, 'GitHub'],
  [/(^|\.)googleapis\.com$/, 'Google APIs'], [/(^|\.)amazonaws\.com$/, 'AWS'], [/(^|\.)mailgun\.(net|org)$/, 'Mailgun'], [/(^|\.)auth0\.com$/, 'Auth0'],
  [/(^|\.)paypal\.com$/, 'PayPal'], [/(^|\.)shopify\.com$/, 'Shopify'], [/(^|\.)supabase\.co$/, 'Supabase'], [/(^|\.)firebaseio\.com$/, 'Firebase'],
];

// Managed data stores, told by their hosts: they are stores, not APIs, and pooled and direct hosts are one store.
const STORE_HOSTS = [
  [/(^|\.)neon\.tech$/, 'Neon'], [/(^|\.)supabase\.(co|com)$/, 'Supabase'], [/\.rds\.amazonaws\.com$/, 'Amazon RDS'], [/\.cache\.amazonaws\.com$/, 'Amazon ElastiCache'],
  [/(^|\.)upstash\.io$/, 'Upstash'], [/(^|\.)mongodb\.net$/, 'MongoDB Atlas'], [/(^|\.)psdb\.cloud$/, 'PlanetScale'], [/\.(database|redis\.cache)\.(windows|azure)\.(net|com)$/, 'Azure'],
  [/(^|\.)ondigitalocean\.com$/, 'DigitalOcean'], [/(^|\.)render\.com$/, 'Render'], [/(^|\.)(railway\.app|rlwy\.net)$/, 'Railway'], [/(^|\.)redis-cloud\.com$|(^|\.)redislabs\.com$/, 'Redis Cloud'],
];

const TOPIC_KIND = (tech) => (/RabbitMQ|SQS|Amazon MQ|Service Bus$|BullMQ|Bull|Bee-Queue|Redis/.test(tech) ? 'queue' : 'topic');
const TF_ENGINE = { postgres: 'PostgreSQL', 'aurora-postgresql': 'PostgreSQL', mysql: 'MySQL', 'aurora-mysql': 'MySQL', mariadb: 'MySQL', redis: 'Redis', memcached: 'Memcached', sqlserver: 'SQL Server', 'sqlserver-ex': 'SQL Server', oracle: 'Oracle' };

function vendorOf(host) {
  for (const [re, name] of VENDOR_HOSTS) if (re.test(host)) return name;
  return null;
}

function normPath(p) {
  return ('/' + String(p || '').replace(/^\/+/, ''))
    .replace(/\{[^}]+\}|<[^>]+>|:[A-Za-z_]\w*|\[[^\]]+\]|\*+/g, ':p')
    .replace(/\/+$/, '') || '/';
}

const TEST_RUNNERS = {
  vitest: 'Vitest', jest: 'Jest', mocha: 'Mocha', ava: 'AVA', '@playwright/test': 'Playwright', playwright: 'Playwright', cypress: 'Cypress', pytest: 'pytest', testify: 'Testify',
  'github.com/stretchr/testify': 'Testify', xunit: 'xUnit', NUnit: 'NUnit', junit: 'JUnit', 'junit-jupiter': 'JUnit', 'spring-boot-starter-test': 'Spring Boot Test', 'phpunit/phpunit': 'PHPUnit', rspec: 'RSpec', 'rspec-rails': 'RSpec',
};

class Builder {
  constructor(inventory) {
    this.inv = inventory;
    this.components = new Map();
    this.relations = new Map();
    this.unknowns = [];
    this.limitations = [];
    this.flows = [];
  }

  comp(c) {
    const prev = this.components.get(c.id);
    if (prev) {
      prev.evidence = mergeEvidence(prev.evidence, c.evidence || []);
      prev.tech = uniq([...(prev.tech || []), ...(c.tech || [])]);
      if (rank(c.confidence) > rank(prev.confidence)) {
        prev.confidence = c.confidence;
        if (c.confidence === 'confirmed') delete prev.rationale;
      }
      Object.assign((prev.properties ||= {}), c.properties || {});
      return prev;
    }
    const full = { origin: 'scanner', tech: [], properties: {}, ...c, evidence: mergeEvidence(c.evidence || []) };
    this.components.set(c.id, full);
    return full;
  }

  rel(r) {
    const id = r.id || `${r.kind}:${r.from}->${r.to}`;
    const prev = this.relations.get(id);
    if (prev) {
      prev.evidence = mergeEvidence(prev.evidence, r.evidence || []);
      if (rank(r.confidence) > rank(prev.confidence)) {
        prev.confidence = r.confidence;
        prev.rationale = r.rationale;
        if (r.confidence === 'confirmed') delete prev.rationale;
      }
      if (r.labels) prev.labels = uniq([...(prev.labels || []), ...r.labels]).sort();
      if (r.count) prev.count = (prev.count || 0) + r.count;
      return prev;
    }
    const full = { origin: 'scanner', ...r, id, evidence: mergeEvidence(r.evidence || []) };
    if (full.labels) full.labels = uniq(full.labels).sort();
    this.relations.set(id, full);
    return full;
  }

  /** One question per subject: the same target read in ten files is one thing to find out, with ten places. */
  unknown(subject, reason, evidence = [], related = []) {
    const same = this.unknowns.find((u) => u.subject === subject && u.reason === reason);
    if (same) {
      same.evidence = mergeEvidence(same.evidence, evidence);
      same.related = uniq([...same.related, ...related]);
      return;
    }
    this.unknowns.push({ subject, reason, evidence: mergeEvidence(evidence), related });
  }
}

function rank(c) {
  return { confirmed: 3, declared: 3, inferred: 2, unverified: 1 }[c] || 0;
}

const minConf = (...cs) => cs.reduce((a, b) => (rank(b) < rank(a) ? b : a));

export function analyze(inventory, options = {}) {
  const B = new Builder(inventory);
  let facts = inventory.facts;
  const byType = (t) => facts.filter((f) => f.type === t);
  const multiRoot = inventory.roots.length > 1;

  // ------------------------------------------------------------------ roots
  if (multiRoot)
    for (const r of inventory.roots)
      B.comp({ id: `repo:${r.id}`, name: r.id, kind: 'repo', confidence: 'confirmed', root: r.id, evidence: [], properties: { path: r.path } });

  // ------------------------------------------------------------------ units
  // One unit per (root, dir) holding at least one manifest.
  const unitMap = new Map();
  for (const m of byType('manifest')) {
    if (TEST_DIR.test(m.dir + '/')) continue;
    const key = `${m.root}|${m.dir}`;
    const u = unitMap.get(key) || { root: m.root, dir: m.dir, manifests: [], deps: [], names: [], ecosystems: new Set() };
    u.manifests.push(m);
    u.ecosystems.add(m.ecosystem);
    if (m.name) u.names.push(m.name);
    for (const d of m.deps) u.deps.push({ ...d, ecosystem: m.ecosystem, file: m.file, evidence: { ...m.evidence[0], line: d.line + 1, snippet: undefined } });
    unitMap.set(key, u);
  }
  // fix dependency evidence snippets from the manifest lines (re-read via facts is not possible; snippet is filled by validator)
  const units = [...unitMap.values()];

  // Workspace roots (npm workspaces, maven aggregators) are containers, not components.
  for (const u of units) {
    const aggregator = u.manifests.some((m) => (m.workspaces && m.workspaces.length) || (m.modules && m.modules.length));
    const hasChildren = units.some((o) => o !== u && o.root === u.root && isWithin(o.dir, u.dir) && o.dir !== u.dir);
    const serverish = u.deps.some((d) => !d.dev && ['server', 'ui', 'worker'].includes(lookup(d.ecosystem, d.name)?.category));
    u.workspaceOnly = aggregator && hasChildren && !serverish;
  }
  const realUnits = units.filter((u) => !u.workspaceOnly);

  // Source files per root, attributed to the deepest enclosing unit.
  const ownerOf = (root, dir) => {
    let best = null;
    for (const u of realUnits) if (u.root === root && isWithin(dir, u.dir) && (!best || u.dir.length > best.dir.length)) best = u;
    return best;
  };
  const orphanFiles = {};
  for (const [root, files] of Object.entries(inventory.sourceFiles || {})) {
    for (const f of files) {
      if (TEST_DIR.test(dirOf(f) + '/') || TEST_FILE.test(f.split('/').pop())) continue;
      const u = ownerOf(root, dirOf(f));
      if (u) (u.files ||= []).push(f);
      else (orphanFiles[root] ||= []).push(f);
    }
  }
  // Code without any manifest still forms an application (flagged as inferred).
  for (const [root, files] of Object.entries(orphanFiles)) {
    if (files.length < 2) continue;
    const top = uniq(files.map((f) => f.split('/')[0]));
    const u = { root, dir: '', manifests: [], deps: [], names: [], ecosystems: new Set(), files, implicit: true };
    if (realUnits.some((x) => x.root === root && x.dir === '')) continue;
    realUnits.push(u);
    B.limitations.push(`${files.length} source file(s) in ${root} (${top.slice(0, 5).join(', ')}) are not covered by any dependency manifest; they were grouped into an implicit application.`);
  }

  // Identity
  const nameCount = {};
  for (const u of realUnits) {
    const raw = u.names[0] || (u.dir ? u.dir.split('/').pop() : u.root);
    u.shortName = String(raw).replace(/^@[^/]+\//, '').split('/').pop();
    nameCount[u.shortName] = (nameCount[u.shortName] || 0) + 1;
  }
  for (const u of realUnits) {
    u.id = `app:${u.root}/${u.dir || '.'}`;
    u.displayName = nameCount[u.shortName] > 1 && u.dir ? `${u.shortName} (${u.dir})` : u.shortName;
    u.packageNames = new Set(u.names);
    u.modulePath = u.manifests.find((m) => m.modulePath)?.modulePath;
  }

  // Facts attributed to units
  const unitOfFact = (f) => ownerOf(f.root, f.dir) || realUnits.find((u) => u.implicit && u.root === f.root) || null;
  const inTest = (f) => TEST_DIR.test(f.dir + '/') || TEST_FILE.test((f.file || '').split('/').pop());
  const serves = new Map(realUnits.map((u) => [u, u.deps.some((d) => !d.dev && lookup(d.ecosystem, d.name)?.category === 'server')]));
  facts = resolveVerbs(facts, { servesHttp: (f) => serves.get(unitOfFact(f)) || false, isTest: inTest });
  const factsOf = new Map(realUnits.map((u) => [u, []]));
  for (const f of facts) {
    const u = unitOfFact(f);
    if (u && !inTest(f)) factsOf.get(u).push(f);
  }

  // ---------------------------------------------------------- classification
  const referenced = new Set();
  for (const u of realUnits)
    for (const d of u.deps) {
      if (d.project) {
        const t = realUnits.find((o) => o !== u && (d.name.endsWith('/' + o.dir) || d.name.includes(o.dir + '/') || d.name.endsWith(':' + o.dir.split('/').pop())));
        if (t) referenced.add(t);
      } else {
        const t = realUnits.find((o) => o !== u && o.packageNames.has(d.name));
        if (t) referenced.add(t);
      }
    }

  for (const u of realUnits) {
    const uf = factsOf.get(u);
    const cats = {};
    const techs = [];
    const relevantDeps = [];
    for (const d of u.deps) {
      const info = lookup(d.ecosystem, d.name);
      if (!info) continue;
      if (d.indirect && !uf.some((f) => f.type === 'lib-import' && f.tech === info.tech)) continue; // Flask, because Locust needs it: not what this unit is built on
      if (!d.dev) (cats[info.category] ||= []).push({ d, info });
      // An HTTP client that only tests import, or that only another package needs, says nothing about the unit.
      const idle = info.category === 'http' && ['npm', 'pypi'].includes(d.ecosystem) && !uf.some((f) => f.type === 'lib-import' && f.tech === info.tech);
      if ((!d.dev || info.category === 'ui') && !idle) techs.push(info.tech);
      relevantDeps.push({ name: d.name, version: d.version, ecosystem: d.ecosystem, category: info.category, tech: info.tech, dev: Boolean(d.dev), evidence: d.evidence });
    }
    const routesHere = uf.filter((f) => f.type === 'route');
    const consumes = uf.some((f) => f.type === 'message' && f.role === 'consumer');
    const webSdk = u.manifests.some((m) => m.webSdk);
    const hasDocker = facts.some((f) => f.type === 'dockerfile' && f.root === u.root && f.dir === u.dir);
    let kind;
    let reason;
    let reasonEv = [];
    const first = (cat) => cats[cat]?.[0];
    // Next.js, Nuxt, SvelteKit…: a server runs in the same unit once it has handlers, server actions or a data client
    const serverSide = first('ui') && cats.ui.find((x) => x.info.alsoServer) && !cats.server
      ? routesHere.find((f) => f.method !== 'PAGE') || uf.find((f) => (f.type === 'lib-import' && ['datastore', 'orm'].includes(f.category)) || f.type === 'orm-provider')
      : null;
    if (serverSide) {
      kind = 'application';
      const ui = cats.ui.find((x) => x.info.alsoServer);
      reason = `full-stack ${ui.info.tech} application: the interface and the server code live in the same unit`;
      reasonEv = [ui.d.evidence, serverSide.evidence[0]];
    } else if (cats.ui && !cats.server && !(routesHere.length && !first('ui').info.alsoServer)) {
      kind = 'frontend';
      reason = `depends on UI framework ${first('ui').info.tech}`;
      reasonEv = [first('ui').d.evidence];
    } else if (cats.server || webSdk || routesHere.length) {
      kind = 'service';
      if (cats.server) {
        reason = `depends on server framework ${first('server').info.tech}`;
        reasonEv = [first('server').d.evidence];
      } else if (webSdk) reason = 'uses a web/worker SDK project type';
      else {
        reason = 'declares HTTP routes';
        reasonEv = [routesHere[0].evidence[0]];
      }
    } else if (cats.worker || consumes) {
      kind = 'service';
      reason = cats.worker ? `depends on job framework ${first('worker').info.tech}` : 'consumes messages';
      reasonEv = cats.worker ? [first('worker').d.evidence] : [uf.find((f) => f.type === 'message' && f.role === 'consumer').evidence[0]];
    } else if (referenced.has(u)) {
      kind = 'library';
      reason = 'imported as a dependency by another unit of this repository';
    } else if (u.manifests.some((m) => m.declaredLibrary)) {
      kind = 'library';
      reason = 'declared as a library by its project file (Nx projectType)';
    } else {
      kind = 'application';
      reason = u.implicit ? 'source files without a manifest' : 'buildable unit without a recognised framework';
    }
    if (cats.ui && cats.server && kind === 'service') techs.push('(also serves UI)');
    u.kind = kind;
    u.fullStack = Boolean(serverSide);
    u.cats = cats;
    const manifestEv = u.manifests.map((m) => m.evidence[0]);
    B.comp({
      id: u.id,
      name: u.displayName,
      kind,
      parent: multiRoot ? `repo:${u.root}` : undefined,
      root: u.root,
      confidence: u.implicit ? 'inferred' : 'confirmed',
      rationale: u.implicit ? 'No dependency manifest; grouped from source files.' : undefined,
      tech: uniq(techs).sort(),
      evidence: [...manifestEv, ...reasonEv],
      dependencies: relevantDeps.sort((a, b) => a.name.localeCompare(b.name)),
      properties: {
        path: u.dir || '.',
        ecosystems: [...u.ecosystems].sort(),
        classification: `Classified as ${kind}: ${reason}.`,
        dependencyCount: u.deps.filter((d) => !d.dev).length,
        sourceFiles: (u.files || []).length,
        dockerfile: hasDocker || undefined,
        fullStack: serverSide ? true : undefined,
      },
    });
  }

  // ---------------------------------------------------------------- modules
  // Folders become modules. Source roots (`src/`) are looked through even when other folders sit beside
  // them, and a large module shows its own subfolders as nested modules, so a monolith is never one box.
  const moduleOfFile = new Map(); // root|file -> module id or unit id
  for (const u of realUnits) {
    const files = u.files || [];
    const layerFor = (seg) => {
      const l = (LAYER_BY_NAME.find(([re]) => re.test(seg.toLowerCase())) || [])[1];
      return u.fullStack && /^(server|actions?)$/i.test(seg) ? 'domain' : l; // beside the pages, `server/` holds use cases, not the HTTP edge
    };
    const own = (list, id) => list.forEach((f) => moduleOfFile.set(`${u.root}|${f}`, id));
    const groupBy = (list, base) => {
      const here = [];
      const dirs = new Map();
      for (const f of list) {
        const rest = base ? f.slice(base.length + 1) : f;
        const k = rest.indexOf('/');
        if (k === -1) here.push(f);
        else (dirs.get(rest.slice(0, k)) || dirs.set(rest.slice(0, k), []).get(rest.slice(0, k))).push(f);
      }
      return { here, dirs };
    };
    // top-level folders: skip single-folder chains and look through source roots
    const top = new Map(); // path -> files
    const open = (list, base) => {
      const { here, dirs } = groupBy(list, base);
      own(here, u.id);
      for (const [seg, inside] of dirs) {
        const path = base ? `${base}/${seg}` : seg;
        const nested = inside.some((f) => f.slice(path.length + 1).includes('/'));
        if (nested && (SOURCE_ROOTS.has(seg.toLowerCase()) || (dirs.size === 1 && !here.length))) open(inside, path);
        else top.set(path, inside);
      }
    };
    open(files, u.dir);
    if (top.size < 2) {
      for (const list of top.values()) own(list, u.id);
      continue;
    }
    const emit = (path, list, parent, depth) => {
      const seg = path.split('/').pop();
      const layer = layerFor(seg) || (parent !== u.id ? B.components.get(parent)?.layer : undefined);
      const id = `mod:${u.root}/${path}`;
      const taken = [...top.keys()].filter((p) => p !== path && p.split('/').pop() === seg).length; // src/lib and scripts/lib
      B.comp({
        id,
        name: depth === 1 && taken ? (u.dir ? path.slice(u.dir.length + 1) : path) : seg,
        kind: 'module',
        parent,
        root: u.root,
        layer,
        confidence: 'confirmed',
        evidence: [],
        properties: { path, files: list.length, layerSource: layer ? 'naming convention (inferred)' : undefined },
      });
      own(list, id);
      if (list.length <= SPLIT_FILES || depth >= SPLIT_DEPTH) return;
      let base = path;
      let g = groupBy(list, base);
      while (g.dirs.size === 1 && !g.here.length) {
        base = `${base}/${[...g.dirs.keys()][0]}`;
        g = groupBy(list, base);
      }
      const kids = [...g.dirs.entries()].filter(([, l]) => l.length >= CHILD_FILES);
      if (kids.length + (g.here.length || g.dirs.size > kids.length ? 1 : 0) < 2) return;
      for (const [k, l] of kids.sort()) emit(`${base}/${k}`, l, id, depth + 1);
    };
    for (const [path, list] of [...top.entries()].sort()) emit(path, list.sort(), u.id, 1);
  }
  const nodeOfFile = (root, file) => moduleOfFile.get(`${root}|${file}`) || ownerOf(root, dirOf(file))?.id || null;

  // ---------------------------------------------------------- gRPC contracts
  // A generated stub is named after its service, so creating one, or registering an implementation, is proof of who
  // calls and who serves. Every unit may carry its own copy of the .proto: only the one that registers it serves it.
  const contracts = new Map();
  for (const p of byType('proto-service')) {
    if (inTest(p)) continue;
    const c = contracts.get(p.name) || contracts.set(p.name, { service: p.name, rpcs: [], protos: [], servers: [], clients: [] }).get(p.name);
    c.rpcs = uniq([...c.rpcs, ...p.rpcs]);
    c.protos.push(...p.evidence);
  }
  const contractOf = (name) => contracts.get(name) || contracts.get(`${name}Service`) || contracts.get(name.replace(/Service$/, ''));
  for (const f of facts) {
    if ((f.type !== 'grpc-server' && f.type !== 'grpc-client') || inTest(f)) continue;
    const c = contractOf(f.service);
    const u = unitOfFact(f);
    if (!c || !u) continue;
    const list = f.type === 'grpc-server' ? c.servers : c.clients;
    const x = list.find((s) => s.unit === u.id) || list[list.push({ unit: u.id, ...(f.type === 'grpc-client' ? { rpcs: [] } : {}), evidence: [] }) - 1];
    x.evidence = mergeEvidence(x.evidence, f.evidence);
    const lower = (s) => s[0].toLowerCase() + s.slice(1);
    for (const [m, ev] of f.methods || []) {
      const rpc = c.rpcs.find((r) => r === m || ((f.lang === 'js' || f.lang === 'java') && lower(r) === m) || (f.lang === 'cs' && `${r}Async` === m));
      if (!rpc) continue;
      x.evidence = mergeEvidence(x.evidence, [ev]);
      x.rpcs = uniq([...x.rpcs, rpc]);
    }
  }
  for (const c of contracts.values()) {
    c.clients = c.clients.filter((x) => !c.servers.some((s) => s.unit === x.unit)); // a test client beside the server
    for (const cl of c.clients)
      for (const s of c.servers)
        B.rel({ kind: 'runtime-call', from: cl.unit, to: s.unit, protocol: 'gRPC', mode: 'sync', confidence: c.servers.length === 1 ? 'confirmed' : 'inferred', rationale: c.servers.length === 1 ? undefined : `${c.servers.length} units register ${c.service}; which one answers depends on the address.`, labels: cl.rpcs.length ? cl.rpcs : [c.service], evidence: cl.evidence });
  }

  // ---------------------------------------------------------- interfaces
  const mounts = byType('route-mount');
  /** The prefix of a router file, through every router that mounts it in turn, and the lines that say so. */
  const mountOf = (root, file, seen = []) => {
    const m = mounts.filter((x) => x.root === root && x.target === file && x.file !== file && !seen.includes(x.file)).sort((a, b) => b.prefix.length - a.prefix.length)[0];
    if (!m) return null;
    const outer = mountOf(root, m.file, [...seen, file]);
    return { prefix: (outer?.prefix || '') + m.prefix.replace(/\/$/, ''), evidence: mergeEvidence(outer?.evidence || [], m.prefix ? m.evidence : []) };
  };
  for (const r of byType('route')) {
    if (inTest(r)) continue;
    const served = r.service && contracts.get(r.service)?.servers;
    if (served?.length) {
      for (const s of served) {
        const c = B.components.get(s.unit);
        if (!c || (c.interfaces || []).some((i) => i.method === 'RPC' && i.path === r.path)) continue;
        const at = s.evidence[0];
        for (const id of uniq([s.unit, nodeOfFile(at.root, at.file)]).filter(Boolean)) (B.components.get(id).interfaces ||= []).push({ type: 'grpc', method: 'RPC', path: r.path, framework: r.framework, evidence: [at, ...r.evidence], handler: { root: at.root, file: at.file, line: at.line } });
      }
      continue;
    }
    const u = unitOfFact(r);
    if (!u) continue;
    const mount = mountOf(r.root, r.file);
    const path = mount ? (mount.prefix + (r.path === '/' ? '' : r.path)) || '/' : r.path;
    const entry = { type: { RPC: 'grpc', GRAPHQL: 'graphql', PAGE: 'page', ACTION: 'action' }[r.method] || 'http', method: r.method, path, framework: r.framework, evidence: [...r.evidence, ...(mount ? mount.evidence : [])], handler: { root: r.root, file: r.file, line: r.evidence[0].line, uses: r.uses } }; // `handler` is for mergeModel only
    for (const id of uniq([u.id, nodeOfFile(r.root, r.file)]).filter(Boolean)) {
      const c = B.components.get(id);
      if (c) (c.interfaces ||= []).push(entry);
    }
  }

  // ---------------------------------------------------------- calls to an API
  // Requests the code of a unit sends to a server that is not named on the line (a wrapper, a relative URL, a base URL
  // from the environment): one entry per file, method and path. Calls to a named host are relations.
  for (const u of realUnits) {
    const calls = new Map();
    for (const f of factsOf.get(u)) {
      if (f.type !== 'api-call' && !(f.type === 'http-call' && !f.url && f.path && !f.builds)) continue;
      if (/\.min\.js$/.test(f.file)) continue;
      const path = requestPath(f.path);
      if (path !== '/' && !/^\/.*[^/:]/.test(path.replace(/:param/g, ''))) continue; // nothing but parameters: it says nothing
      const k = `${f.file}|${f.method}|${path}`;
      const c = calls.get(k) || calls.set(k, { method: f.method, path, confidence: f.confidence || 'confirmed', evidence: [] }).get(k);
      c.evidence = capEvidence(mergeEvidence(c.evidence, f.evidence)).evidence;
    }
    if (calls.size) B.components.get(u.id).calls = [...calls.values()].sort((a, b) => a.evidence[0].file.localeCompare(b.evidence[0].file) || a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
  }

  // ---------------------------------------------------------- code deps
  const contains = (outer, inner) => {
    for (let c = B.components.get(inner); c?.parent; c = B.components.get(c.parent)) if (c.parent === outer) return true;
    return false;
  };
  const javaPkgIndex = new Map();
  for (const p of byType('code-package')) {
    const k = `${p.root}|${p.name}`;
    if (!javaPkgIndex.has(k)) javaPkgIndex.set(k, p.file);
  }
  const sourceSet = new Set(realUnits.flatMap((u) => (u.files || []).map((f) => `${u.root}|${f}`)));
  const testImports = [];
  const helperImports = []; // the application importing a mock or a fixture, when those folders are read
  const fileImports = new Map(); // root|from|to -> [root, from, to, line, typeOnly?], source files only
  for (const im of byType('import').sort((a, b) => Number(Boolean(a.typeOnly)) - Number(Boolean(b.typeOnly)))) {
    if (!sourceSet.has(`${im.root}|${im.file}`)) {
      // Tests import everything: they say nothing about the design, only about what they cover (`query impact`).
      if (im.resolved && im.resolved !== im.file && inTest(im)) testImports.push([im.root, im.file, im.resolved, im.evidence[0].line]);
      continue;
    }
    const fromNode = nodeOfFile(im.root, im.file);
    if (!fromNode) continue;
    const fromUnit = ownerOf(im.root, im.dir);
    let toNode = null;
    let toFile = im.resolved || null;
    if (im.resolved) toNode = nodeOfFile(im.root, im.resolved);
    else if (im.lang === 'js' || im.lang === 'py') {
      const pkg = im.spec.startsWith('@') ? im.spec.split('/').slice(0, 2).join('/') : im.spec.split('/')[0];
      const t = realUnits.find((o) => o !== fromUnit && o.packageNames.has(pkg));
      if (t) toNode = t.id;
    } else if (im.lang === 'go') {
      const t = realUnits.find((o) => o.modulePath && (im.spec === o.modulePath || im.spec.startsWith(o.modulePath + '/')));
      if (t) {
        const sub = im.spec.slice(t.modulePath.length).replace(/^\//, '');
        const dir = [t.dir, sub].filter(Boolean).join('/');
        const f = (t.files || []).find((x) => dirOf(x) === dir);
        toNode = f ? nodeOfFile(t.root, f) : t.id;
        if (t.root === im.root) toFile = f || null;
      }
    } else if (im.lang === 'java' || im.lang === 'cs') {
      const parts = im.spec.split('.');
      for (let k = parts.length; k > 1 && !toNode; k--) {
        const f = javaPkgIndex.get(`${im.root}|${parts.slice(0, k).join('.')}`);
        if (f) toNode = nodeOfFile(im.root, (toFile = f));
      }
    }
    if (toFile && toFile !== im.file && sourceSet.has(`${im.root}|${toFile}`)) {
      const k = `${im.root}|${im.file}|${toFile}`;
      if (!fileImports.has(k)) fileImports.set(k, [im.root, im.file, toFile, im.evidence[0].line, ...(im.typeOnly ? [true] : [])]);
    }
    if (im.resolved && im.resolved !== im.file && !sourceSet.has(`${im.root}|${im.resolved}`)) helperImports.push([im.root, im.file, im.resolved, im.evidence[0].line]);
    if (im.generatedFrom) fileImports.set(`${im.root}|${im.file}|${im.generatedFrom}`, [im.root, im.file, im.generatedFrom, im.evidence[0].line]);
    if (!toNode || toNode === fromNode) continue;
    // never connect a module to its own parent unit (that is containment, not dependency)
    if (contains(fromNode, toNode) || contains(toNode, fromNode)) continue;
    B.rel({ kind: 'code-dependency', from: fromNode, to: toNode, mode: 'sync', confidence: 'confirmed', evidence: im.typeOnly && B.relations.has(`code-dependency:${fromNode}->${toNode}`) && !B.relations.get(`code-dependency:${fromNode}->${toNode}`).typeOnly ? [] : im.evidence, labels: ['import'], count: 1, ...(im.typeOnly ? { typeOnly: true } : {}) });
  }

  // ---------------------------------------------------------- key files
  // The files a reader should open first: where execution enters, then what the rest of the code relies on.
  const importedBy = new Map();
  for (const [root, , to] of fileImports.values()) importedBy.set(`${root}|${to}`, (importedBy.get(`${root}|${to}`) || 0) + 1);
  const routeFiles = new Set(byType('route').filter((x) => x.method !== 'PAGE').map((x) => `${x.root}|${x.file}`));
  const keyFilesOf = (root, list) =>
    list
      .map((file) => ({ file, importedBy: importedBy.get(`${root}|${file}`) || 0, entry: routeFiles.has(`${root}|${file}`) || ENTRY_FILE.test(file) }))
      .filter((x) => x.importedBy || x.entry || list.length <= KEY_FILES)
      .sort((x, y) => y.importedBy + (y.entry ? 2 : 0) - (x.importedBy + (x.entry ? 2 : 0)) || x.file.localeCompare(y.file))
      .slice(0, KEY_FILES)
      .map((x) => ({ file: x.file, importedBy: x.importedBy, ...(x.entry ? { entry: true } : {}) }));
  for (const u of realUnits) {
    const inside = (c) => (u.files || []).filter((f) => f.startsWith(c.properties.path + '/'));
    if (u.files?.length) B.components.get(u.id).properties.keyFiles = keyFilesOf(u.root, u.files);
    for (const c of B.components.values()) {
      if (c.kind !== 'module' || c.root !== u.root || !contains(u.id, c.id)) continue;
      const list = inside(c);
      c.properties.keyFiles = keyFilesOf(u.root, list);
      c.evidence = [{ root: u.root, file: c.properties.keyFiles[0]?.file || list[0], line: 1, extractor: 'scanner:modules' }];
    }
  }

  // -------------------------------------------------- runtime instances
  // hosts: name -> { id, evidence, conf }
  const hostsByRoot = {};
  const host = (root, name, id, evidence, conf = 'confirmed') => {
    const h = (hostsByRoot[root] ||= {});
    const k = name.toLowerCase();
    if (!h[k] || rank(conf) > rank(h[k].conf)) h[k] = { id, evidence, conf };
  };
  const unitForBuild = new Map(); // container id -> unit
  const envDefsOf = new Map(realUnits.map((u) => [u, []]));
  const addEnvDef = (u, def) => u && envDefsOf.get(u)?.push(def);

  // docker compose
  const composeFiles = uniq(byType('compose-service').map((s) => `${s.root}|${s.file}`));
  for (const cf of composeFiles) {
    const [root, file] = cf.split('|');
    const envId = `env:${root}/compose/${file}`;
    const svcs = byType('compose-service').filter((s) => s.root === root && s.file === file);
    B.comp({ id: envId, name: `Docker Compose · ${file}`, kind: 'environment', parent: multiRoot ? `repo:${root}` : undefined, root, confidence: 'confirmed', evidence: [svcs[0].evidence[0]], properties: { orchestrator: 'docker-compose', file, services: svcs.length } });
    for (const s of svcs) {
      const cls = classifyImage(s.image);
      let unit = null;
      if (s.build) {
        const ctxDir = normalizeDir(s.dir, s.build.context);
        unit = realUnits.find((u) => u.root === root && u.dir === ctxDir) || null;
        if (!unit && s.build.dockerfile) unit = realUnits.find((u) => u.root === root && u.dir === dirOf(normalizeDir(ctxDir, s.build.dockerfile)));
      }
      const ports = s.ports.length ? s.ports : undefined;
      let nodeId;
      if (s.build || !cls || cls.kind === 'container') {
        nodeId = `ctr:${root}/compose/${s.name}`;
        B.comp({
          id: nodeId, name: s.name, kind: 'container', parent: envId, root, confidence: 'confirmed', tech: cls ? [cls.tech] : [],
          evidence: [s.evidence[0], s.buildEvidence, s.imageEvidence].filter(Boolean),
          properties: { image: s.image || undefined, build: s.build ? s.build.context : undefined, ports, command: s.command || undefined, runtime: 'docker-compose', publishesPorts: Boolean(ports) },
        });
        if (unit) {
          unitForBuild.set(nodeId, unit);
          B.rel({ kind: 'deployment', from: nodeId, to: unit.id, mode: 'sync', confidence: 'confirmed', labels: ['runs'], evidence: [s.buildEvidence || s.evidence[0]] });
          host(root, s.name, unit.id, [s.evidence[0]]);
          (unit.containers ||= []).push({ id: nodeId, svc: s, conf: 'confirmed' });
          if (ports) B.components.get(unit.id).properties.exposedPorts = uniq([...(B.components.get(unit.id).properties.exposedPorts || []), ...ports]);
        } else host(root, s.name, nodeId, [s.evidence[0]]);
      } else {
        nodeId = `${cls.kind}:${root}/compose/${s.name}`;
        B.comp({ id: nodeId, name: s.name, kind: cls.kind, parent: envId, root, confidence: 'confirmed', tech: [cls.tech], evidence: [s.evidence[0], s.imageEvidence].filter(Boolean), properties: { image: s.image, ports, runtime: 'docker-compose', engine: cls.tech, publishesPorts: Boolean(ports) } });
        host(root, s.name, nodeId, [s.evidence[0]]);
      }
      s.nodeId = nodeId;
      s.unit = unit;
      for (const e of s.env) addEnvDef(unit, { name: e.name, endpoint: e.endpoint, hasValue: e.hasValue, evidence: e.evidence, via: `compose service ${s.name}`, conf: 'confirmed' });
      for (const ef of s.envFiles) {
        const p = normalizeDir(s.dir, ef);
        for (const d of byType('env-def').filter((x) => x.root === root && x.file === p)) addEnvDef(unit, { name: d.name, endpoint: d.endpoint, hasValue: d.hasValue, evidence: d.evidence[0], via: `env_file ${p}`, conf: 'confirmed' });
      }
    }
    for (const s of svcs)
      s.dependsOn.forEach((d, k) => {
        const t = svcs.find((x) => x.name === d);
        if (t) B.rel({ kind: 'deployment', from: s.nodeId, to: t.nodeId, mode: 'sync', confidence: 'confirmed', labels: ['starts after (depends_on)'], evidence: [s.dependsOnEvidence[k] || s.evidence[0]] });
      });
  }

  // .env files inside a unit directory
  for (const d of byType('env-def')) {
    const u = ownerOf(d.root, d.dir);
    if (u && d.scope === 'dotenv') addEnvDef(u, { name: d.name, endpoint: d.endpoint, hasValue: d.hasValue, evidence: d.evidence[0], via: d.file, conf: 'confirmed', local: d.local });
  }

  // Dockerfile without an orchestrator → image component
  for (const df of byType('dockerfile')) {
    const u = ownerOf(df.root, df.dir);
    if (!u || u.dir !== df.dir || (u.containers || []).length) continue;
    const id = `img:${df.root}/${df.file}`;
    B.comp({ id, name: `${u.displayName} image`, kind: 'container', root: df.root, confidence: 'confirmed', tech: [df.baseImages[df.baseImages.length - 1]], evidence: df.evidence, properties: { dockerfile: df.file, baseImages: df.baseImages, expose: df.expose.length ? df.expose : undefined, command: df.cmd || undefined } });
    B.rel({ kind: 'deployment', from: id, to: u.id, mode: 'sync', confidence: 'confirmed', labels: ['packages'], evidence: df.evidence });
    (u.containers ||= []).push({ id, conf: 'confirmed' });
  }

  // Kubernetes
  const workloads = byType('k8s-workload');
  for (const w of workloads) {
    const envId = `env:${w.root}/k8s/${w.namespace}`;
    B.comp({ id: envId, name: `Kubernetes · ${w.namespace}`, kind: 'environment', parent: multiRoot ? `repo:${w.root}` : undefined, root: w.root, confidence: 'confirmed', evidence: [w.evidence[0]], properties: { orchestrator: 'kubernetes', namespace: w.namespace } });
    const images = w.containers.map((c) => c.image).filter(Boolean);
    const cls = images.map(classifyImage).find(Boolean);
    const kind = cls && cls.kind !== 'container' ? cls.kind : /Job/.test(w.kind) ? 'job' : 'container';
    const id = `wl:${w.root}/k8s/${w.namespace}/${w.name}`;
    w.nodeId = id;
    B.comp({
      id, name: w.name, kind, parent: envId, root: w.root, confidence: 'confirmed', tech: uniq([w.kind, ...(cls ? [cls.tech] : [])]),
      evidence: [w.evidence[0], ...w.containers.map((c) => c.imageEvidence).filter(Boolean)],
      properties: { workload: w.kind, images, replicas: w.replicas, schedule: w.schedule, runtime: 'kubernetes', engine: cls?.tech },
    });
    // link to a unit by image name (heuristic -> inferred)
    for (const img of images) {
      const base = img.split('@')[0].split(':')[0].split('/').pop().toLowerCase();
      const u = realUnits.find((x) => x.shortName.toLowerCase() === base || (x.dir && x.dir.split('/').pop().toLowerCase() === base));
      if (u) {
        B.rel({ kind: 'deployment', from: id, to: u.id, mode: 'sync', confidence: 'inferred', rationale: `Image "${img}" has the same name as unit "${u.displayName}"; no build reference ties them together.`, labels: ['runs'], evidence: w.evidence });
        (u.containers ||= []).push({ id, conf: 'inferred' });
        w.unit = u;
        for (const c of w.containers) for (const e of c.env) addEnvDef(u, { name: e.name, endpoint: e.endpoint, hasValue: e.hasValue, evidence: e.evidence, via: `k8s ${w.kind} ${w.name}`, conf: 'inferred' });
      }
    }
    host(w.root, w.name, w.unit ? w.unit.id : id, w.evidence, w.unit ? 'inferred' : 'confirmed');
  }
  for (const s of byType('k8s-service')) {
    const sel = Object.entries(s.selector || {});
    const targets = workloads.filter((w) => w.root === s.root && w.namespace === s.namespace && sel.length && sel.every(([k, v]) => w.labels?.[k] === v));
    for (const w of targets) {
      const target = w.unit ? w.unit.id : w.nodeId;
      const conf = w.unit ? 'inferred' : 'confirmed';
      for (const n of [s.name, `${s.name}.${s.namespace}`, `${s.name}.${s.namespace}.svc`, `${s.name}.${s.namespace}.svc.cluster.local`]) host(s.root, n, target, [s.evidence[0], w.evidence[0]], conf);
      // runtime target for in-cluster traffic is the workload itself
      for (const n of [s.name, `${s.name}.${s.namespace}`, `${s.name}.${s.namespace}.svc`, `${s.name}.${s.namespace}.svc.cluster.local`]) (s.workloadHosts ||= {})[n] = w;
    }
    s.targets = targets;
  }
  for (const ing of byType('k8s-ingress')) {
    const id = `gw:${ing.root}/k8s/${ing.namespace}/${ing.name}`;
    B.comp({ id, name: ing.name, kind: 'gateway', parent: `env:${ing.root}/k8s/${ing.namespace}`, root: ing.root, confidence: 'confirmed', tech: ['Kubernetes Ingress', ...(ing.ingressClass ? [ing.ingressClass] : [])], evidence: ing.evidence, properties: { entryPoint: true, hosts: uniq(ing.rules.map((r) => r.host)) } });
    B.comp({ id: `env:${ing.root}/k8s/${ing.namespace}`, name: `Kubernetes · ${ing.namespace}`, kind: 'environment', root: ing.root, confidence: 'confirmed', evidence: ing.evidence, properties: { orchestrator: 'kubernetes', namespace: ing.namespace } });
    for (const r of ing.rules) {
      const svc = byType('k8s-service').find((s) => s.root === ing.root && s.namespace === ing.namespace && s.name === r.service);
      if (!svc) {
        B.unknown(`Ingress ${ing.name} → service "${r.service}"`, 'The backend Service is not defined in the scanned manifests.', [r.evidence]);
        continue;
      }
      for (const w of svc.targets || []) B.rel({ kind: 'runtime-call', from: id, to: w.nodeId, protocol: 'HTTP', mode: 'sync', confidence: 'confirmed', labels: [`${r.host}${r.path}`], evidence: [r.evidence, svc.evidence[0]] });
    }
  }
  for (const cm of byType('k8s-config'))
    for (const w of workloads.filter((x) => x.root === cm.root && x.namespace === cm.namespace && x.containers.some((c) => c.envFrom.includes(cm.name) || c.env.some((e) => e.fromConfigMap === cm.name))))
      for (const e of cm.entries) addEnvDef(w.unit, { name: e.key, endpoint: e.endpoint, hasValue: true, evidence: e.evidence, via: `ConfigMap ${cm.name}`, conf: 'inferred' });

  // Helm
  for (const ch of byType('helm-chart')) {
    const envId = `env:${ch.root}/helm/${ch.name}`;
    B.comp({ id: envId, name: `Helm chart · ${ch.name}`, kind: 'environment', parent: multiRoot ? `repo:${ch.root}` : undefined, root: ch.root, confidence: 'confirmed', evidence: ch.evidence, properties: { orchestrator: 'helm', chartVersion: ch.version, appVersion: ch.appVersion } });
    for (const d of ch.dependencies) {
      const cls = classifyImage(d.name) || classifyImage(`bitnami/${d.name}`);
      const id = `${cls ? cls.kind : 'container'}:${ch.root}/helm/${ch.name}/${d.name}`;
      B.comp({ id, name: d.name, kind: cls ? cls.kind : 'container', parent: envId, root: ch.root, confidence: 'confirmed', tech: cls ? [cls.tech] : [], evidence: [d.evidence], properties: { helmDependency: d.repository, version: d.version, engine: cls?.tech } });
      host(ch.root, d.name, id, [d.evidence]);
      host(ch.root, `${ch.name}-${d.name}`, id, [d.evidence]);
    }
  }

  // Terraform
  const tfDirs = uniq(byType('tf-resource').map((r) => `${r.root}|${r.dir}`));
  for (const td of tfDirs) {
    const [root, dir] = td.split('|');
    const res = byType('tf-resource').filter((r) => r.root === root && r.dir === dir);
    const envId = `env:${root}/terraform/${dir || '.'}`;
    const providers = uniq(byType('tf-provider').filter((p) => p.root === root && p.dir === dir).map((p) => p.name));
    const unclassified = [];
    B.comp({ id: envId, name: `Terraform · ${dir || '.'}`, kind: 'environment', parent: multiRoot ? `repo:${root}` : undefined, root, confidence: 'confirmed', tech: providers, evidence: [res[0].evidence[0]], properties: { orchestrator: 'terraform', providers } });
    for (const r of res) {
      const cls = classifyTerraform(r.resourceType);
      if (!cls || cls.kind === 'environment') {
        unclassified.push(r.resourceType);
        continue;
      }
      const engine = r.attrs.engine ? TF_ENGINE[r.attrs.engine.toLowerCase()] || r.attrs.engine : undefined;
      const id = `tf:${root}/${r.resourceType}.${r.name}`;
      const displayName = r.attrs.name || r.attrs.function_name || r.attrs.bucket || r.attrs.queue_name || r.name;
      B.comp({ id, name: String(displayName).replace(/^"|"$/g, ''), kind: cls.kind, parent: envId, root, confidence: 'confirmed', tech: uniq([cls.tech, engine].filter(Boolean)), evidence: r.evidence, properties: { resource: `${r.resourceType}.${r.name}`, engine: engine || (cls.kind === 'database' || cls.kind === 'cache' ? undefined : undefined), runtime: r.attrs.runtime, handler: r.attrs.handler, managed: true } });
      host(root, r.name, id, r.evidence);
      if (displayName) host(root, String(displayName), id, r.evidence);
    }
    if (unclassified.length) B.components.get(envId).properties.otherResources = uniq(unclassified).sort();
  }
  for (const m of byType('tf-module')) {
    B.comp({ id: `env:${m.root}/terraform/${m.dir || '.'}`, name: `Terraform · ${m.dir || '.'}`, kind: 'environment', root: m.root, confidence: 'confirmed', evidence: m.evidence, properties: { orchestrator: 'terraform' } });
    const env = B.components.get(`env:${m.root}/terraform/${m.dir || '.'}`);
    env.properties.modules = uniq([...(env.properties.modules || []), `${m.name} (${m.source || '?'})`]).sort();
  }

  // Serverless functions
  for (const fn of byType('serverless-fn')) {
    const envId = `env:${fn.root}/serverless/${fn.service || fn.dir}`;
    B.comp({ id: envId, name: `Serverless · ${fn.service || fn.dir}`, kind: 'environment', parent: multiRoot ? `repo:${fn.root}` : undefined, root: fn.root, confidence: 'confirmed', tech: [fn.provider || 'serverless'], evidence: fn.evidence, properties: { orchestrator: 'serverless-framework' } });
    const id = `fn:${fn.root}/${fn.service || fn.dir}/${fn.name}`;
    const http = fn.events.filter((e) => e.type === 'http' || e.type === 'httpApi');
    B.comp({
      id, name: fn.name, kind: 'function', parent: envId, root: fn.root, confidence: 'confirmed', tech: uniq([fn.provider, fn.runtime].filter(Boolean)), evidence: fn.evidence,
      interfaces: http.map((e) => ({ type: 'http', method: e.detail.split(' ')[0].toUpperCase(), path: e.detail.split(' ')[1] || e.detail, framework: 'serverless', evidence: fn.evidence })),
      properties: { handler: fn.handler, triggers: fn.events.map((e) => `${e.type}${e.detail ? ': ' + e.detail : ''}`) },
    });
    const u = ownerOf(fn.root, fn.dir);
    if (u) B.rel({ kind: 'deployment', from: id, to: u.id, mode: 'sync', confidence: 'confirmed', labels: ['runs handler'], evidence: fn.evidence });
    for (const e of fn.events) {
      const m = String(e.detail).match(/arn:aws:(sqs|sns):[^:]*:[^:]*:([\w.-]+)/);
      if (!m) continue;
      const target = Object.values(hostsByRoot[fn.root] || {}).find((h) => B.components.get(h.id)?.name === m[2]);
      const qid = target ? target.id : `${m[1] === 'sqs' ? 'queue' : 'topic'}:${fn.root}/${m[1]}/${m[2]}`;
      if (!target) B.comp({ id: qid, name: m[2], kind: m[1] === 'sqs' ? 'queue' : 'topic', root: fn.root, confidence: 'confirmed', tech: [m[1].toUpperCase()], evidence: fn.evidence, properties: { arn: m[0] } });
      B.rel({ kind: 'async-message', from: qid, to: id, protocol: m[1].toUpperCase(), mode: 'async', confidence: 'confirmed', labels: ['triggers'], evidence: fn.evidence });
    }
  }

  // CI/CD pipelines
  for (const p of byType('pipeline')) {
    B.comp({ id: `ci:${p.root}/${p.file}`, name: p.name, kind: 'pipeline', parent: multiRoot ? `repo:${p.root}` : undefined, root: p.root, confidence: 'confirmed', tech: [p.system], evidence: [p.evidence[0], ...p.deploys.map((d) => d.evidence)], properties: { jobs: p.jobs, deploysTo: p.deploys.map((d) => d.target), ...(p.triggers?.length ? { triggers: p.triggers } : {}), ...(p.inputs?.length ? { inputs: p.inputs } : {}) } });
  }

  // ---------------------------------------------------------- resolution helpers
  const resolveHost = (root, h) => {
    if (!h) return null;
    const name = h.toLowerCase();
    if (LOCAL_HOSTS.has(name)) return { local: true };
    const own = hostsByRoot[root]?.[name] || Object.values(hostsByRoot).map((x) => x[name]).find(Boolean);
    if (own) return { ...own, crossRoot: !hostsByRoot[root]?.[name] };
    if (!name.includes('.') && !/^\d/.test(name)) return { unknownInternal: true };
    return { external: true, host: name };
  };
  const techOf = (id) => {
    const c = B.components.get(id);
    return c ? uniq([...(c.tech || []), c.properties?.engine].filter(Boolean)) : [];
  };
  const instancesOfTech = (root, tech) =>
    [...B.components.values()].filter((c) => c.root === root && !c.id.startsWith('unresolved:') && ['database', 'cache', 'queue', 'storage', 'topic'].includes(c.kind) && techOf(c.id).some((t) => t === tech || t.includes(tech) || tech.includes(t)));
  const extComp = (hostName, evidence, conf, rationale) => {
    const vendor = vendorOf(hostName);
    const id = `ext:${slug(vendor || hostName)}`;
    B.comp({ id, name: vendor ? `${vendor} API` : hostName, kind: 'external-api', confidence: conf, rationale, tech: vendor ? [vendor] : [], evidence, properties: { hosts: [hostName], exitPoint: true } });
    const c = B.components.get(id);
    c.properties.hosts = uniq([...(c.properties.hosts || []), hostName]).sort();
    return id;
  };

  /** A data store outside the repository. A host read from an uncommitted .env file is private: it is never named. */
  const managedStore = (root, hostName, tech, kind, ep) => {
    const provider = STORE_HOSTS.find(([re]) => re.test(hostName))?.[1];
    const name = provider ? `${tech} (${provider})` : ep.local ? `${tech} (managed)` : hostName;
    const id = `${kind}:${root}/managed/${slug(name)}`;
    B.comp({ id, name, kind, root, confidence: 'confirmed', tech: [tech], evidence: [ep.evidence], properties: { engine: tech, managed: true, exitPoint: true, ...(provider ? { provider } : {}) } });
    return id;
  };

  // ---------------------------------------------------------- runtime relations per unit
  for (const u of realUnits) {
    const uf = factsOf.get(u);
    const defs = envDefsOf.get(u);
    const reads = new Map(uf.filter((f) => f.type === 'env-read').map((f) => [f.name, f]));
    const configEps = uf.filter((f) => f.type === 'config-endpoint' && !f.devProxy);
    const literalEps = uf.filter((f) => f.type === 'endpoint-literal');
    const usedDefs = new Set();

    // --- datastores
    const storeUse = new Map(); // tech -> {evidence[], kind}
    for (const f of uf) {
      if (f.type === 'lib-import' && f.category === 'datastore') {
        const e = storeUse.get(f.tech) || { evidence: [], kind: f.kind || 'database' };
        e.evidence.push(...f.evidence);
        storeUse.set(f.tech, e);
      }
      if (f.type === 'orm-provider' && f.tech) {
        const e = storeUse.get(f.tech) || { evidence: [], kind: 'database' };
        e.evidence.push(...f.evidence);
        storeUse.set(f.tech, e);
      }
    }
    // The engine comes from the ORM's own configuration; the files that import the ORM are the ones that reach the store.
    if (storeUse.size === 1 && uf.some((f) => f.type === 'orm-provider')) [...storeUse.values()][0].evidence.push(...uf.filter((f) => f.type === 'lib-import' && f.category === 'orm').flatMap((f) => f.evidence));
    // ORM imported without explicit engine: engine from driver deps
    if (uf.some((f) => f.type === 'lib-import' && f.category === 'orm') && !storeUse.size) {
      const driver = Object.values(u.cats || {}).flat().find((x) => x.info.category === 'datastore');
      if (driver) storeUse.set(driver.info.tech, { evidence: [...uf.find((f) => f.type === 'lib-import' && f.category === 'orm').evidence, driver.d.evidence], kind: driver.info.kind || 'database' });
    }
    for (const [tech, use] of storeUse) {
      const candidatesEp = [];
      for (const d of defs) if (d.endpoint && SCHEME_TECH[d.endpoint.scheme] === tech) candidatesEp.push({ ...d, read: reads.get(d.name) });
      for (const c of configEps) if (SCHEME_TECH[c.endpoint.scheme] === tech) candidatesEp.push({ name: c.key, endpoint: c.endpoint, evidence: c.evidence[0], via: c.file, conf: 'confirmed', config: true });
      for (const l of literalEps) if (l.tech === tech) candidatesEp.push({ name: '(literal)', endpoint: l.endpoint, evidence: l.evidence[0], via: l.file, conf: 'confirmed', literal: true });
      let linked = false;
      for (const ep of candidatesEp) {
        const r = resolveHost(u.root, ep.endpoint.host);
        if (!r || r.local || r.unknownInternal) continue;
        usedDefs.add(ep.name);
        let target = r.id;
        if (r.external) target = managedStore(u.root, r.host, tech, use.kind, ep);
        const strong = ep.read || ep.config || ep.literal;
        const conf = minConf(strong ? 'confirmed' : 'inferred', ep.conf, r.conf || 'confirmed');
        B.rel({
          kind: 'runtime-call', from: u.id, to: target, protocol: tech, mode: 'sync', confidence: conf,
          rationale: conf === 'confirmed' ? undefined : strong ? `Configuration link has ${ep.conf} confidence (${ep.via}).` : `${tech} client is used and ${ep.via} sets ${ep.name}, but the code does not read ${ep.name} directly.`,
          labels: [ep.name === '(literal)' ? 'connection string' : ep.name], evidence: [...use.evidence, ep.evidence, ...(ep.read ? ep.read.evidence : [])],
        });
        linked = true;
      }
      if (linked) continue;
      const inst = instancesOfTech(u.root, tech);
      if (inst.length === 1) {
        B.rel({ kind: 'runtime-call', from: u.id, to: inst[0].id, protocol: tech, mode: 'sync', confidence: 'inferred', rationale: `${tech} client is used and ${inst[0].name} is the only ${tech} instance found; no configuration ties them together.`, labels: ['client'], evidence: [...use.evidence, ...inst[0].evidence.slice(0, 1)] });
      } else {
        const via = uf.find((f) => f.type === 'env-read' && /(URL|URI|DSN|HOST|CONNECTION\w*)$/.test(f.name) && use.evidence.some((e) => e.file === f.file))?.name;
        const id = `unresolved:${u.root}/${u.dir || '.'}/${slug(tech)}`;
        B.comp({ id, name: `${tech} (target unknown)`, kind: use.kind === 'cache' ? 'cache' : 'database', root: u.root, confidence: 'unverified', tech: [tech], evidence: use.evidence.slice(0, 1), rationale: inst.length ? `${inst.length} ${tech} instances exist; none could be linked by configuration.` : `No ${tech} instance is declared in compose, Kubernetes, Helm or Terraform files.`, properties: { engine: tech } });
        B.rel({ kind: 'runtime-call', from: u.id, to: id, protocol: tech, mode: 'sync', confidence: 'unverified', rationale: 'Client usage proven in code; the target instance is unknown.', labels: ['client'], evidence: use.evidence });
        B.unknown(`${u.displayName} → ${tech}`, inst.length ? `Several ${tech} instances (${inst.map((i) => i.name).join(', ')}); none linked by configuration.` : via ? `${tech} is reached through ${via}, which no scanned file sets; the instance is not in the repository.` : `${tech} client used in code, but no instance or connection configuration was found.`, use.evidence.slice(0, 2), [u.id]);
      }
    }

    // --- outbound HTTP
    for (const f of uf.filter((x) => x.type === 'http-call')) {
      const targets = [];
      if (f.url) {
        const r = resolveHost(u.root, f.url.host);
        if (r?.local) B.unknown(`${u.displayName} → ${f.url.host}`, 'HTTP call to a local address; the real target depends on the runtime environment.', f.evidence, [u.id]);
        else if (r?.external) targets.push({ id: extComp(r.host, f.evidence, 'confirmed'), conf: 'confirmed', ev: [] });
        else if (r?.id) targets.push({ id: r.id, conf: minConf('confirmed', r.conf), ev: r.evidence });
        else if (r?.unknownInternal) B.unknown(`${u.displayName} → ${f.url.host}`, `Host "${f.url.host}" is not declared by any scanned service definition.`, f.evidence, [u.id]);
      } else if (f.envVars.length) {
        let found = false;
        for (const v of f.envVars) {
          for (const d of defs.filter((x) => x.name === v && x.endpoint)) {
            const r = resolveHost(u.root, d.endpoint.host);
            usedDefs.add(v);
            if (!r || r.local || r.unknownInternal) {
              B.unknown(`${u.displayName} → $${v}`, r?.local ? `${v} points to a local address (${d.via}).` : `${v} points to host "${d.endpoint.host}", which no scanned service declares (${d.via}).`, [f.evidence[0], d.evidence], [u.id]);
              found = true;
              continue;
            }
            const id = r.external ? extComp(r.host, [d.evidence], 'confirmed') : r.id;
            targets.push({ id, conf: minConf('confirmed', d.conf, r.conf || 'confirmed'), ev: [d.evidence], label: v, rationale: d.conf !== 'confirmed' ? `Configuration comes from ${d.via}, which is linked to this unit heuristically.` : undefined });
            found = true;
          }
        }
        if (!found) {
          const v = f.envVars[0];
          const id = `unresolved:${u.root}/${u.dir || '.'}/http-${slug(v)}`;
          B.comp({ id, name: `$${v} (HTTP target unknown)`, kind: 'unknown', root: u.root, confidence: 'unverified', evidence: f.evidence, rationale: `The URL comes from environment variable ${v}, whose value is not set in any scanned configuration.` });
          B.rel({ kind: 'runtime-call', from: u.id, to: id, protocol: 'HTTP', mode: 'sync', confidence: 'unverified', labels: [f.path || v], rationale: 'Target is configured at deploy time.', evidence: f.evidence });
          B.unknown(`${u.displayName} → $${v}`, `HTTP target is configured through ${v}; its value was not found.`, f.evidence, [u.id]);
        }
      } else if (f.path) {
        // relative URL: same-origin backend. Match by route path (inferred).
        const want = normPath(f.path);
        if (want === '/' && realUnits.filter((o) => (B.components.get(o.id).interfaces || []).some((i) => i.type !== 'action' && normPath(i.path) === '/')).length > 1) continue; // every server has a `/`: it tells nothing
        const hits = [];
        for (const o of realUnits) {
          const c = B.components.get(o.id);
          const match = (c.interfaces || []).filter((i) => i.type !== 'action').find((i) => normPath(i.path) === want || want.endsWith(normPath(i.path)) && normPath(i.path) !== '/');
          if (match) hits.push({ o, match });
        }
        const exact = hits.filter((h) => normPath(h.match.path) === want);
        if ((exact.length ? exact : hits).some((h) => h.o === u)) continue; // the unit calls its own server: internal, not a relation
        for (const h of exact.length ? exact : hits)
          targets.push({ id: h.o.id, conf: 'inferred', ev: h.match.evidence, label: f.path, rationale: `Relative URL "${f.path}" ${normPath(h.match.path) === want ? 'matches' : 'ends with'} route ${h.match.method} ${h.match.path} of ${h.o.displayName}; the same-origin routing (proxy/static hosting) was not verified.` });
        if (!hits.length) B.unknown(`${u.displayName} → ${f.path}`, 'Relative URL; no route in the repository matches it.', f.evidence, [u.id]);
      }
      for (const t of targets) {
        if (t.id === u.id) continue;
        const target = B.components.get(t.id);
        // gateway hop: the path tells us more than the gateway itself
        B.rel({ kind: 'runtime-call', from: u.id, to: t.id, protocol: 'HTTP', mode: 'sync', confidence: t.conf, rationale: t.rationale, labels: [t.label && t.label !== f.path ? `${t.label}${f.path ? ' ' + f.path : ''}` : f.path || f.url?.path || 'HTTP'].filter(Boolean), evidence: [...f.evidence, ...t.ev] });
        void target;
      }
    }

    // --- messaging
    for (const f of uf.filter((x) => x.type === 'message')) {
      const tech = brokerEngine(f.tech);
      const brokers = instancesOfTech(u.root, tech).filter((c) => (c.kind === 'queue' || c.kind === 'cache' || c.kind === 'topic') && !c.properties?.destination);
      let tid;
      if (f.topic) {
        tid = `${TOPIC_KIND(f.tech) === 'queue' ? 'queue' : 'topic'}:${u.root}/${slug(tech)}/${f.topic}`;
        const broker = brokers.length === 1 ? brokers[0] : null;
        B.comp({ id: tid, name: f.topic, kind: TOPIC_KIND(f.tech), parent: broker ? broker.id : undefined, root: u.root, confidence: 'confirmed', tech: [f.tech], evidence: f.evidence, properties: { destination: true, broker: broker ? broker.name : undefined, brokerLink: broker ? `inferred: the only ${tech} broker found` : brokers.length ? `ambiguous: ${brokers.length} ${tech} brokers` : `no ${tech} broker declared in scanned infrastructure` } });
      } else {
        const label = f.topicEnv?.length ? `$${f.topicEnv[0]}` : f.topicExpr || 'dynamic';
        tid = `unresolved:${u.root}/${slug(tech)}/${slug(label)}`;
        B.comp({ id: tid, name: `${label} (${tech} destination)`, kind: TOPIC_KIND(f.tech), root: u.root, confidence: 'unverified', tech: [f.tech], evidence: f.evidence, properties: { destination: true }, rationale: `Destination name comes from ${f.topicEnv?.length ? 'environment variable ' + f.topicEnv[0] : 'expression ' + label}; not resolvable statically.` });
        B.unknown(`${u.displayName} ${f.role === 'consumer' ? '←' : '→'} ${label}`, `${tech} destination name is computed at runtime.`, f.evidence, [u.id]);
      }
      const conf = f.topic ? (f.role === 'unknown' ? 'inferred' : 'confirmed') : 'unverified';
      const rationale = f.role === 'unknown' ? 'Topic reference found, but producer/consumer role could not be determined.' : !f.topic ? 'Destination is dynamic.' : undefined;
      if (f.role === 'consumer') B.rel({ kind: 'async-message', from: tid, to: u.id, protocol: f.tech, mode: 'async', confidence: conf, rationale, labels: ['consumes'], evidence: f.evidence });
      else B.rel({ kind: 'async-message', from: u.id, to: tid, protocol: f.tech, mode: 'async', confidence: conf, rationale, labels: [f.role === 'producer' ? 'publishes' : 'uses'], evidence: f.evidence });
    }

    // --- SaaS SDKs and cloud SDKs (dependency proven, calls not traced -> inferred)
    const sdkSeen = new Set();
    for (const f of uf.filter((x) => x.type === 'lib-import' && (x.category === 'saas' || x.category === 'cloud'))) {
      if (sdkSeen.has(f.tech) || f.tech === 'AWS SDK') continue;
      sdkSeen.add(f.tech);
      if (f.category === 'saas') {
        const id = `ext:${slug(f.tech)}`;
        const existing = B.components.get(id);
        B.comp({ id, name: `${f.tech} API`, kind: 'external-api', confidence: existing ? existing.confidence : 'inferred', rationale: existing ? existing.rationale : `${f.tech} SDK is imported; the service is reached through it.`, tech: [f.tech], evidence: f.evidence, properties: { exitPoint: true } });
        B.rel({ kind: 'runtime-call', from: u.id, to: id, protocol: 'HTTPS (SDK)', mode: 'sync', confidence: 'inferred', rationale: `${f.tech} SDK imported at ${f.file}; individual calls were not traced.`, labels: ['SDK'], evidence: f.evidence });
      } else {
        const inst = instancesOfTech(u.root, f.tech);
        if (inst.length === 1) {
          B.rel({ kind: 'runtime-call', from: u.id, to: inst[0].id, protocol: f.tech, mode: 'sync', confidence: 'inferred', rationale: `${f.tech} SDK is imported and ${inst[0].name} is the only ${f.tech} resource declared.`, labels: ['SDK'], evidence: [...f.evidence, ...inst[0].evidence.slice(0, 1)] });
        } else {
          const id = `cloud:${slug(f.tech)}`;
          B.comp({ id, name: f.tech, kind: f.kind || 'external-api', confidence: 'inferred', rationale: `${f.tech} SDK is imported; no matching resource declared in IaC.`, tech: [f.tech], evidence: f.evidence, properties: { managed: true, exitPoint: true } });
          B.rel({ kind: 'runtime-call', from: u.id, to: id, protocol: f.tech, mode: 'sync', confidence: 'inferred', rationale: `${f.tech} SDK imported at ${f.file}.`, labels: ['SDK'], evidence: f.evidence });
        }
      }
    }

    // --- config relations (env defs that point at known components)
    for (const d of defs) {
      if (!d.endpoint) continue;
      const r = resolveHost(u.root, d.endpoint.host);
      if (!r || !r.id || r.id === u.id) continue;
      B.rel({ kind: 'config', from: u.id, to: r.id, mode: 'sync', confidence: minConf(d.conf, r.conf || 'confirmed'), rationale: d.conf !== 'confirmed' ? `Configuration source (${d.via}) is linked to this unit heuristically.` : undefined, labels: [d.name], evidence: [d.evidence] });
      // broker endpoints used by a messaging client prove the client reaches that broker
      const brokerTech = SCHEME_TECH[d.endpoint.scheme] || techOf(r.id)[0];
      const usesBroker = uf.some((f) => f.type === 'lib-import' && f.category === 'messaging' && brokerEngine(f.tech) === brokerTech);
      if (usesBroker && !usedDefs.has(d.name) && reads.has(d.name))
        B.rel({ kind: 'runtime-call', from: u.id, to: r.id, protocol: brokerTech, mode: 'async', confidence: minConf('confirmed', d.conf, r.conf || 'confirmed'), labels: ['broker connection', d.name], evidence: [d.evidence, ...reads.get(d.name).evidence] });
    }
  }

  // ---------------------------------------------------------- config of infra-only runtimes
  // Containers/workloads with no code unit still declare where they connect.
  const infraEnv = [
    ...byType('compose-service').filter((s) => !s.unit && s.nodeId).map((s) => ({ root: s.root, id: s.nodeId, env: s.env.map((e) => ({ ...e, via: `compose service ${s.name}` })) })),
    ...workloads.filter((w) => !w.unit).map((w) => ({ root: w.root, id: w.nodeId, env: w.containers.flatMap((c) => c.env.map((e) => ({ ...e, via: `k8s ${w.kind} ${w.name}` }))) })),
  ];
  for (const x of infraEnv)
    for (const e of x.env) {
      if (!e.endpoint) continue;
      const r = resolveHost(x.root, e.endpoint.host);
      if (!r || !r.id || r.id === x.id) continue;
      B.rel({ kind: 'config', from: x.id, to: r.id, mode: 'sync', confidence: minConf('confirmed', r.conf || 'confirmed'), rationale: r.conf === 'inferred' ? 'Target host is linked to its component heuristically.' : undefined, labels: [e.name], evidence: [e.evidence] });
    }

  // A wrapper hides the address (`axios.create({ baseURL: env.API_URL })`): the requests are known, who answers is not.
  for (const u of realUnits) {
    const c = B.components.get(u.id);
    const own = new Set((c.interfaces || []).map((i) => normPath(i.path)));
    const open = (c.calls || []).filter((x) => !own.has(normPath(x.path)));
    if (!open.length || [...B.relations.values()].some((r) => r.kind === 'runtime-call' && r.from === u.id && /HTTP/.test(r.protocol || ''))) continue;
    B.unknown(`${u.displayName} → API`, `${open.length} request(s) go through a client whose address is not written where it is created; which server answers them is not known.`, open[0].evidence.slice(0, 1), [u.id]);
  }

  // ---------------------------------------------------------- gateways (nginx)
  for (const p of byType('proxy')) {
    let gw = byType('compose-service').find((s) => s.root === p.root && s.volumes.some((v) => normalizeDir(s.dir, v.split(':')[0]) === p.file));
    let gwId = gw ? gw.nodeId : null;
    let conf = 'confirmed';
    if (!gwId) {
      const gws = [...B.components.values()].filter((c) => c.root === p.root && c.kind === 'gateway' && c.tech.some((t) => /NGINX/i.test(t)));
      if (gws.length === 1) {
        gwId = gws[0].id;
        conf = 'inferred';
      } else {
        gwId = `gw:${p.root}/${p.file}`;
        B.comp({ id: gwId, name: `nginx (${p.file})`, kind: 'gateway', root: p.root, confidence: 'confirmed', tech: ['NGINX'], evidence: p.evidence, properties: { config: p.file } });
      }
    }
    const g = B.components.get(gwId);
    if (g) {
      g.kind = 'gateway';
      g.properties.config = p.file;
    }
    const r = resolveHost(p.root, p.target.host);
    if (!r || r.local || r.unknownInternal) {
      B.unknown(`${g?.name || gwId} → ${p.target.host}`, `Proxy target "${p.target.host}" is not declared by any scanned service.`, p.evidence, [gwId]);
      continue;
    }
    const target = r.external ? extComp(r.host, p.evidence, 'confirmed') : r.id;
    B.rel({ kind: 'runtime-call', from: gwId, to: target, protocol: 'HTTP', mode: 'sync', confidence: minConf(conf, r.conf || 'confirmed'), rationale: conf === 'inferred' ? 'Proxy config is not mounted explicitly; assigned to the only NGINX gateway.' : undefined, labels: [p.location || '/'], evidence: [...p.evidence, ...(r.evidence || [])] });
  }

  // ---------------------------------------------------------- data entities
  // Tables / models belong to the unit that declares them. They are also listed on a data store
  // when the unit has exactly one link to a store of that kind (inferred, with the reason recorded).
  for (const u of realUnits) {
    // Migrations run in file order: a table dropped after its last CREATE no longer exists. Only SQL says so.
    const gone = new Set();
    const order = (f) => `${f.file}|${String(f.evidence[0].line).padStart(7, '0')}`;
    for (const f of factsOf.get(u).filter((x) => x.type === 'entity-drop' || (x.type === 'entity' && x.tech === 'SQL')).sort((a, b) => order(a).localeCompare(order(b)))) f.type === 'entity-drop' ? gone.add(f.name.toLowerCase()) : gone.delete(f.name.toLowerCase());
    const ents = factsOf.get(u).filter((f) => f.type === 'entity' && !(f.tech === 'SQL' && gone.has(f.name.toLowerCase())));
    if (!ents.length) continue;
    const list = uniqByName(ents).map((f) => ({ name: f.name, tech: f.tech, style: f.style, evidence: f.evidence.slice(0, 1) }));
    const named = new Map(ents.flatMap((f) => [[f.name.toLowerCase(), f.name], ...(f.symbol ? [[`$${f.symbol}`, f.name]] : [])]));
    const canonical = new Map(list.map((e) => [e.name.toLowerCase(), e]));
    for (const ref of factsOf.get(u).filter((f) => f.type === 'entity-ref')) {
      const from = canonical.get(ref.from.toLowerCase());
      const to = canonical.get(String((ref.toSymbol ? named.get(`$${ref.toSymbol}`) : named.get(ref.to.toLowerCase())) || '').toLowerCase());
      if (!from || !to) continue;
      const refs = (from.references ||= []);
      const same = (x) => x.to === to.name && snake(x.field) === snake(ref.field);
      if (!refs.some(same)) refs.push({ to: to.name, ...(ref.field ? { field: ref.field } : {}), evidence: ref.evidence.slice(0, 1) });
    }
    for (const e of list) e.references?.sort((a, b) => a.to.localeCompare(b.to) || String(a.field).localeCompare(String(b.field)));
    B.components.get(u.id).entities = list;
    const own = new Set([u.id, ...[...B.components.values()].filter((c) => contains(u.id, c.id)).map((c) => c.id)]);
    const stores = uniq([...B.relations.values()].filter((r) => r.kind === 'runtime-call' && own.has(r.from) && B.components.get(r.to)?.kind === 'database').map((r) => r.to));
    const byTech = (want) => stores.filter((id) => techOf(id).some((t) => (want === 'MongoDB') === /mongo/i.test(t)));
    for (const group of [list.filter((e) => e.tech === 'MongoDB'), list.filter((e) => e.tech !== 'MongoDB')]) {
      if (!group.length) continue;
      const cands = byTech(group[0].tech === 'MongoDB' ? 'MongoDB' : 'SQL');
      if (cands.length !== 1) continue;
      const db = B.components.get(cands[0]);
      db.entities = [...(db.entities || []), ...group.map((e) => ({ ...e, owner: u.id }))].sort((a, b) => a.name.localeCompare(b.name));
      db.properties.entitiesSource = `inferred: declared in ${u.displayName}, whose only ${group[0].tech === 'MongoDB' ? 'MongoDB' : 'SQL'} store this is`;
    }
  }

  // ---------------------------------------------------------- environment variables
  // Where the code reads each one, and which files of the repository set it (names only, never values).
  for (const u of realUnits) {
    const vars = new Map();
    const at = (name) => vars.get(name) || vars.set(name, { name, reads: [], setIn: [], need: [] }).get(name);
    for (const f of factsOf.get(u)) if (f.type === 'env-read') (at(f.name).reads.push(...f.evidence), at(f.name).need.push(f.required));
    for (const d of envDefsOf.get(u)) if (vars.has(d.name)) at(d.name).setIn.push(d.via);
    if (!vars.size) continue;
    B.components.get(u.id).env = [...vars.values()]
      .map((v) => ({ name: v.name, reads: capEvidence(mergeEvidence(v.reads)).evidence, setIn: uniq(v.setIn).sort(), ...(v.need.includes(true) ? { required: true } : v.need.every((x) => x === false) ? { required: false } : {}) }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  // ---------------------------------------------------------- entry & exit points
  for (const c of B.components.values()) {
    if (c.kind === 'gateway') c.properties.entryPoint = true;
    if (c.kind === 'frontend') c.properties.entryPoint = true;
    if ((c.kind === 'service' || c.kind === 'application') && (c.properties.exposedPorts || c.properties.fullStack)) c.properties.entryPoint = true;
    if (c.kind === 'function' && (c.interfaces || []).length) c.properties.entryPoint = true;
    if (c.kind === 'external-api') c.properties.exitPoint = true;
  }

  // ---------------------------------------------------------- event flows (derived)
  for (const t of [...B.components.values()].filter((c) => c.kind === 'topic' || c.kind === 'queue')) {
    const ins = [...B.relations.values()].filter((r) => r.kind === 'async-message' && r.to === t.id);
    const outs = [...B.relations.values()].filter((r) => r.kind === 'async-message' && r.from === t.id);
    if (!ins.length || !outs.length) continue;
    const steps = [...ins, ...outs].map((r) => r.id);
    const conf = [...ins, ...outs].map((r) => r.confidence).reduce((a, b) => minConf(a, b));
    B.flows.push({ id: `flow:event/${t.id}`, name: `Event · ${t.name}`, steps, confidence: conf, origin: 'scanner', description: `${ins.map((r) => B.components.get(r.from)?.name).join(', ')} → ${t.name} → ${outs.map((r) => B.components.get(r.to)?.name).join(', ')}` });
  }

  // ---------------------------------------------------------- limitations
  const kinds = new Set([...B.components.values()].map((c) => c.kind));
  if (!['environment', 'container', 'cluster', 'function'].some((k) => kinds.has(k))) B.limitations.push('No container, orchestration or IaC definitions were found; the Infrastructure Map only shows what code and manifests reveal.');
  if (!realUnits.length) B.limitations.push('No dependency manifests were found; application boundaries could not be determined.');
  if (inventory.errors.length) B.limitations.push(`${inventory.errors.length} file(s) could not be parsed by a detector (see validation.parseErrors).`);
  const testDirs = inventory.skipped.testDirs || [];
  if (testDirs.length) B.limitations.push(`${testDirs.length} test/fixture/example folder(s) were not scanned (${testDirs.slice(0, 5).join(', ')}${testDirs.length > 5 ? ', …' : ''}). Set "scanTestDirs": true in .archimaps/config.json to include them.`);
  // A folder skipped as test code that the application itself imports, such as a mock server used in development.
  for (const dir of inventory.skipped.testDirs || []) {
    const im = byType('import').find((f) => !f.resolved && !inTest(f) && !/^[^./@~]/.test(f.spec) && `${f.root}/${normalizeDir(f.spec.startsWith('.') ? f.dir : 'src', f.spec.replace(/^[@~]\//, ''))}/`.startsWith(`${dir}/`));
    if (im) B.limitations.push(`${dir} was skipped as a test folder, but ${im.file}:${im.evidence[0].line} imports it. Set "scanTestDirs": true to include it.`);
  }
  if (inventory.skipped.large.length) B.limitations.push(`${inventory.skipped.large.length} file(s) larger than 1 MB were skipped.`);
  const unsupported = Object.entries(inventory.stats.byLang).filter(([l]) => ['rb', 'php', 'rs', 'ex'].includes(l));
  if (unsupported.length) B.limitations.push(`Partial detector coverage for: ${unsupported.map(([l, n]) => `${l} (${n} files)`).join(', ')}. Analyst review recommended.`);
  B.limitations.push('Dynamic behaviour (reflection, service discovery, runtime-computed URLs/topics) cannot be resolved statically; such items are marked unverified.');

  // ---------------------------------------------------------- risks seen in one file (detectors/hygiene)
  // Attributed to the component the file defines (a compose service, a workload) or else the unit or
  // module that owns the file. Risks that need the whole graph are derived after validation (risks.mjs).
  const risks = [];
  for (const f of byType('risk')) {
    const rule = RULES[f.rule];
    if (!rule) continue;
    if (f.rule === 'OPS-IMAGE-UNPINNED' && byType('built-image').some((b) => b.root === f.root && f.detail.includes(`\`${b.image}\``))) continue; // Skaffold builds it and writes the tag
    if (f.rule === 'SEC-CONTAINER-ROOT') {
      const run = workloads.filter((w) => w.unit && w.unit === unitOfFact(f));
      if (run.length && run.every((w) => w.nonRoot)) continue; // the image allows root; every manifest that runs it does not
    }
    const cites = (c) => (c.evidence || []).some((e) => e.root === f.root && e.file === f.file);
    let owner = f.subject ? [...B.components.values()].find((c) => c.name === f.subject && cites(c)) : null;
    const ownerId = owner?.id || nodeOfFile(f.root, f.file) || unitOfFact(f)?.id || null;
    const ev = f.evidence[0];
    // The same fallback written in three files is one secret to rotate, with three places.
    const twin = f.variable && risks.find((r) => r.rule === f.rule && r.variable === f.variable && r.evidence[0].root === f.root);
    if (twin) {
      twin.evidence.push(ev);
      twin.components = uniq([...twin.components, ...[ownerId, owner && unitForBuild.get(owner.id)?.id].filter(Boolean)]);
      continue;
    }
    risks.push({
      ...(f.variable ? { variable: f.variable } : {}),
      id: `${f.rule}:${f.root}/${f.file}:${ev.line}`,
      rule: f.rule,
      severity: rule.severity,
      category: rule.category,
      title: rule.title,
      detail: f.detail,
      why: rule.why,
      fix: rule.fix,
      components: [ownerId, owner && unitForBuild.get(owner.id)?.id].filter(Boolean),
      confidence: 'confirmed',
      origin: 'scanner',
      evidence: [ev],
    });
  }

  // ---------------------------------------------------------- how to run, test and ship
  const runners = [];
  for (const u of realUnits.concat(units.filter((x) => x.workspaceOnly)))
    for (const d of u.deps) {
      const tool = TEST_RUNNERS[d.name] || TEST_RUNNERS[d.name.split(':').pop()];
      if (tool && !d.indirect && !runners.some((r) => r.name === tool && r.evidence[0].root === u.root)) runners.push({ name: tool, evidence: [d.evidence] });
    }
  const testFolders = new Map();
  for (const [root, files] of Object.entries(inventory.testFiles || {}))
    for (const f of files) {
      const parts = f.split('/');
      const i = parts.findIndex((s) => s !== '__tests__' && TEST_DIR.test(`${s}/`)); // `__tests__` sits beside the code it tests
      const k = `${root}|${i === -1 ? '' : parts.slice(0, i + 1).join('/')}`;
      const t = testFolders.get(k) || testFolders.set(k, { root, ...(i === -1 ? {} : { path: parts.slice(0, i + 1).join('/') }), files: 0, evidence: [{ root, file: f, line: 1, extractor: 'scanner:tests' }] }).get(k);
      t.files++;
    }
  const DOC_FIRST = (f) => (/(^|\/)README/i.test(f.file) ? 0 : 1) + f.file.split('/').length;
  const near = (a, b) => a.file.split('/').length - b.file.split('/').length || a.file.localeCompare(b.file) || a.evidence[0].line - b.evidence[0].line;
  const scripts = new Set(byType('command').filter((c) => /package\.json$/.test(c.file)).map((c) => c.name));
  const BUILTIN = /^(install|i|ci|add|test|start|exec|dlx|create|init|run|global|set|config|why|audit|link|login|publish|up|update|workspace|workspaces)$/;
  // First run: the commands of the first document that gives any, in its order. A script it names that no package.json has is flagged.
  const docCommands = byType('doc-command').filter((c) => !inTest(c)).sort((a, b) => DOC_FIRST(a) - DOC_FIRST(b) || near(a, b));
  const typed = docCommands.filter((c) => ['setup', 'run', 'data'].includes(c.purpose));
  const sameDoc = (d) => (c) => Boolean(d) && c.root === d.root && c.file === d.file;
  const devDoc = typed.find((c) => /(^|\/)(DEVELOP|CONTRIBUTING|HACKING)[^/]*$/i.test(c.file) && c.file !== typed[0].file); // the README often covers using it, this one working on it
  const firstDoc = typed.filter((c) => sameDoc(typed[0])(c) || sameDoc(devDoc)(c));
  // Shipping: what the first README says about deploying, then the document written for it.
  const shipTyped = docCommands.filter((c) => c.purpose === 'ship');
  const shipReadme = shipTyped.find((c) => typed[0] ? sameDoc(typed[0])(c) : !c.dir);
  const shipDoc = shipTyped.filter((c) => c !== shipReadme && !sameDoc(shipReadme)(c)).sort((a, b) => Number(/^\./.test(a.file)) - Number(/^\./.test(b.file)) || Number(!/releas/i.test(a.file)) - Number(!/releas/i.test(b.file)) || near(a, b)).find((c) => /(^|\/)(releas|deploy|publish)[^/]*(\/|\.)/i.test(c.file));
  const missingScript = (run) => {
    const m = run.match(/^(npm|pnpm|yarn|bun)\s+(run\s+)?([\w:.-]+)\s*$/);
    return Boolean(m && scripts.size && !scripts.has(m[3]) && (m[2] || (m[1] !== 'npm' && !BUILTIN.test(m[3]))));
  };
  const stepsOf = (list) => {
    const n = {};
    return uniqBy(list, (c) => `${c.file}|${c.option || ''}|${c.run}`).filter((c) => (n[`${c.file}|${c.option || ''}`] = (n[`${c.file}|${c.option || ''}`] || 0) + 1) <= 20)
      .map(({ run, heading, option, either, lost, removes, evidence }) => ({ run, ...(removes ? { removes } : {}), ...(heading ? { heading } : {}), ...(option ? { option } : {}), ...(either ? { either } : {}), ...(lost || missingScript(run) ? { missing: true } : {}), evidence }));
  };
  const firstRun = stepsOf(firstDoc);
  // The workflows that document names, matched by name to the pipelines found.
  const shipPipelines = uniqBy(byType('doc-pipeline').filter((d) => sameDoc(shipDoc)(d) || sameDoc(shipReadme)(d)), (d) => d.name.toLowerCase())
    .flatMap((d) => {
      const p = byType('pipeline').find((x) => x.root === d.root && x.name.toLowerCase() === d.name.toLowerCase());
      return p ? [{ name: p.name, ...(d.heading ? { heading: d.heading } : {}), evidence: [d.evidence[0], p.evidence[0]] }] : [];
    });
  const ship = stepsOf(shipTyped.filter((c) => sameDoc(shipReadme)(c) || sameDoc(shipDoc)(c)));
  // Needs: what must be there first, from the files that pin or sample it.
  const needs = [];
  for (const t of uniqBy(byType('tool-version').filter((x) => !inTest(x)).sort(near), (x) => x.tool).slice(0, 6)) needs.push({ kind: 'tool', name: t.tool, version: t.version, evidence: t.evidence });
  const said = byType('doc-need').filter((d) => !inTest(d) && (typed.length ? sameDoc(typed[0])(d) || sameDoc(devDoc)(d) : !d.dir)).sort((a, b) => DOC_FIRST(a) - DOC_FIRST(b) || near(a, b));
  for (const d of uniqBy(said, (x) => x.text.toLowerCase()).slice(0, 12)) needs.push({ kind: 'stated', name: d.text, evidence: d.evidence });
  if (!firstRun.some((c) => /\b(install|ci|sync|restore|bundle|yarn$)\b/.test(c.run)))
    for (const m of byType('command').filter((c) => /package\.json$/.test(c.file) && !c.dir && !inTest(c)).slice(0, 1)) needs.push({ kind: 'install', name: `${m.run.split(' ')[0]} install`, evidence: m.evidence });
  const samples = byType('env-example').filter((x) => !inTest(x)).sort((a, b) => near(a, b));
  for (const e of samples.filter((x) => x.dir === samples[0].dir || x.dir.split('/').length > 1).slice(0, 5)) needs.push({ kind: 'env-file', name: e.file, evidence: e.evidence });
  // Variables: those the docs call required, and those the code stops without and no file sets. The rest are in `query env`.
  const docEnv = byType('doc-env').filter((d) => !inTest(d)).sort((a, b) => DOC_FIRST(a) - DOC_FIRST(b) || near(a, b));
  const PLATFORM = /^(NODE_ENV|CI|DEV|PROD|MODE|PORT|HOST|HOSTNAME|HOME|PATH|DEBUG|GITHUB_\w+)$/;
  for (const d of uniqBy(docEnv.filter((x) => x.required && !PLATFORM.test(x.name)), (x) => x.name)) if (needs.length < 40) needs.push({ kind: 'env', name: d.name, evidence: d.evidence });
  if (!samples.length)
    for (const c of B.components.values())
      for (const v of (c.kind === 'module' ? [] : c.env || []).filter((x) => x.required && !x.setIn.length && !PLATFORM.test(x.name) && !needs.some((n) => n.kind === 'env' && n.name === x.name)).slice(0, 12)) if (needs.length < 40) needs.push({ kind: 'env', name: v.name, unit: c.id, evidence: v.reads.slice(0, 1) });
  const ci = new Map();
  for (const c of byType('ci-command').sort(near)) {
    const k = `${c.run}|${c.dirs}${c.purpose === 'ship' ? `|${c.pipeline}` : ''}`;
    if (!ci.has(k)) ci.set(k, { run: c.run, purpose: c.purpose, ...(c.dirs.length ? { dirs: c.dirs } : {}), ...(c.dirUnknown ? { dirUnknown: true } : {}), pipeline: c.pipeline, evidence: c.evidence });
  }
  // One test file or case, in the usual form of the tool behind the command: the repository does not state it.
  const oneTest = [];
  const one = (run, evidence) => oneTest.length < 5 && !oneTest.some((x) => x.run === run) && oneTest.push({ run, evidence });
  for (const c of byType('command').filter((x) => !inTest(x) && x.purpose === 'test' && x.does && !/&&|;/.test(x.does)).sort(near)) {
    const into = c.dir ? `cd ${c.dir} && ` : '';
    if (/^nx\s+test\b/.test(c.does) && runners.some((r) => r.name === 'Jest')) one(`${into}npx ${c.does.trim()} --testFile=<file>`, c.evidence);
    else if (/^(vitest|jest)\b/.test(c.does)) one(`${into}${c.run}${/^npm\b/.test(c.run) ? ' --' : ''} <file>`, c.evidence);
  }
  for (const c of ci.values()) {
    if (c.purpose !== 'test') continue;
    if (/^go\s+test\b/.test(c.run)) one('go test ./<package> -run <TestName>', c.evidence);
    else if (/^dotnet\s+test\b/.test(c.run)) one(`${c.run.split(' ').slice(0, 3).join(' ')} --filter <TestName>`, c.evidence);
    else if (/\bpytest\b/.test(c.run)) one('pytest <file>::<test>', c.evidence);
  }
  const workflow = {
    needs,
    firstRun,
    ...(ship.length ? { ship } : {}),
    ...(shipPipelines.length ? { shipPipelines } : {}),
    ci: [...ci.values()].sort((a, b) => Number(a.purpose === 'ship') - Number(b.purpose === 'ship')).slice(0, 60),
    commands: byType('command').filter((c) => !inTest(c) || (c.purpose === 'test' && /(^|\/)(e2e|tests?|cypress|playwright)\/(project|package)\.json$/.test(c.file))).sort((a, b) => a.file.split('/').length - b.file.split('/').length || a.file.localeCompare(b.file) || a.evidence[0].line - b.evidence[0].line)
      .slice(0, 120).map(({ name, run, does, purpose, dir, evidence }) => ({ name, run, ...(does ? { does } : {}), purpose, ...(dir ? { dir } : {}), evidence })),
    tests: { ...(oneTest.length ? { one: oneTest } : {}), runners: runners.sort((a, b) => a.name.localeCompare(b.name)), folders: [...testFolders.values()].sort((a, b) => b.files - a.files || String(a.path).localeCompare(String(b.path))).slice(0, 20) },
    docs: byType('doc-section').filter((d) => !inTest(d)).sort((a, b) => DOC_FIRST(a) - DOC_FIRST(b) || a.file.localeCompare(b.file) || a.evidence[0].line - b.evidence[0].line).slice(0, 30).map(({ title, purpose, evidence }) => ({ title, purpose, evidence })),
  };

  // ---------------------------------------------------------- finalize
  const components = [...B.components.values()].map(finalizeEvidence).sort(byId);
  const relations = [...B.relations.values()].map(finalizeEvidence).sort(byId);
  for (const c of components) {
    if (c.interfaces) c.interfaces = dedupeInterfaces(c.interfaces);
    for (const k of Object.keys(c.properties)) if (c.properties[k] === undefined) delete c.properties[k];
  }
  const projectName = options.projectName || (inventory.roots.length === 1 ? inventory.roots[0].id : inventory.roots.map((r) => r.id).join(' + '));
  return {
    schemaVersion: SCHEMA_VERSION,
    project: { name: prettyName(projectName), roots: inventory.roots },
    components,
    relations,
    flows: B.flows.sort(byId),
    unknowns: B.unknowns,
    risks: uniqBy(risks, (r) => r.id).map(({ variable, ...r }) => r).sort(byRisk),
    limitations: uniq(B.limitations),
    workflow,
    ...(contracts.size ? { contracts: [...contracts.values()].sort((a, b) => a.service.localeCompare(b.service)).map((c) => ({ ...c, protos: mergeEvidence(c.protos), servers: c.servers.map(finalizeEvidence), clients: c.clients.map(finalizeEvidence).sort((a, b) => a.unit.localeCompare(b.unit)) })) } : {}),
    stats: { files: inventory.stats.files, byLang: inventory.stats.byLang, facts: facts.length },
    parseErrors: inventory.errors,
    // Source files and the imports between them. `mergeModel` uses it to measure the analyst's areas; it never reaches model.json.
    codeIndex: {
      files: Object.fromEntries(inventory.roots.map((x) => [x.id, [...sourceSet].filter((k) => k.startsWith(`${x.id}|`)).map((k) => k.slice(x.id.length + 1)).sort()])),
      lines: inventory.fileLines || {},
      testImports: testImports.sort((a, b) => a.slice(0, 3).join('|').localeCompare(b.slice(0, 3).join('|'))),
      ...(helperImports.length ? { helperImports: helperImports.sort((a, b) => a.slice(0, 3).join('|').localeCompare(b.slice(0, 3).join('|'))) } : {}),
      imports: [...fileImports.values()].sort((a, b) => `${a[0]}|${a[1]}|${a[2]}`.localeCompare(`${b[0]}|${b[1]}|${b[2]}`)),
    },
  };
}

const snake = (s) => String(s || '').replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();

function uniqByName(list) {
  const seen = new Map();
  for (const f of list) if (!seen.has(f.name.toLowerCase())) seen.set(f.name.toLowerCase(), f);
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function finalizeEvidence(x) {
  const { evidence, more } = capEvidence(mergeEvidence(x.evidence || []));
  const out = { ...x, evidence };
  if (more) out.evidenceMore = more;
  if (out.rationale === undefined) delete out.rationale;
  if (out.parent === undefined) delete out.parent;
  if (out.layer === undefined) delete out.layer;
  return out;
}

function dedupeInterfaces(list) {
  const seen = new Map();
  for (const i of list) {
    const k = `${i.method} ${i.path}${i.type === 'action' ? ` ${i.evidence[0]?.file}` : ''}`;
    if (!seen.has(k)) seen.set(k, { ...i, evidence: capEvidence(i.evidence).evidence });
  }
  return [...seen.values()].sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
}

function normalizeDir(base, rel) {
  if (!rel) return base;
  const out = [];
  for (const seg of `${base}/${rel}`.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') out.pop();
    else out.push(seg);
  }
  return out.join('/');
}
