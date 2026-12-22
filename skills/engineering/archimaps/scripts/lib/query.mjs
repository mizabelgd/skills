// Deterministic questions over model.json, so answers in chat always agree with the map.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { sha1 } from './util.mjs';
import { createFileGraph } from './file-impact.mjs';
import { riskCounts } from './risks.mjs';
import { atLeast } from './risk-rules.mjs';

// The graph core (paths, dependents, endpoints) is shared with the map: assets/viewer/graph.js.
// It is a plain browser script, so load it here in this realm and keep its API.
const GRAPH_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../assets/viewer/graph.js');
const T = (() => {
  const holder = {};
  vm.runInThisContext(`(function (window, globalThis) {${fs.readFileSync(GRAPH_FILE, 'utf8')}\n})`, { filename: GRAPH_FILE })(holder, holder);
  return holder.ArchimapsGraph;
})();

const RUNTIME = new Set(T.RUNTIME);
export const DEFAULT_DEP_KINDS = [...RUNTIME];
const GROUPS = new Set(['environment', 'repo', 'system']);

/**
 * @param {object} model  a validated model.json
 * @param {{ baseDir?: string, codeIndex?: () => object }} opts  baseDir: the directory that holds .archimaps/ (needed for
 *   file lookups); codeIndex: reads the imports between files, called only by the questions that need them
 */
export function createQuery(model, { baseDir = process.cwd(), codeIndex = null, fileText = null } = {}) {
  const core = T.createGraph(model);
  const comps = core.comps;
  const childrenOf = new Map();
  for (const c of model.components) if (c.parent) (childrenOf.get(c.parent) || childrenOf.set(c.parent, []).get(c.parent)).push(c.id);
  const { lift, neighbours } = core;

  function resolve(term) {
    if (!term) throw new Error('Missing component reference.');
    if (comps.has(term)) return comps.get(term);
    const t = term.toLowerCase();
    const exact = model.components.filter((c) => c.name.toLowerCase() === t && !GROUPS.has(c.kind));
    if (exact.length === 1) return exact[0];
    const pref = ['service', 'frontend', 'application', 'function', 'database', 'cache', 'queue', 'topic', 'gateway', 'external-api', 'library'];
    const rankOf = (k) => (pref.indexOf(k) === -1 ? 99 : pref.indexOf(k));
    if (exact.length > 1) return exact.sort((a, b) => rankOf(a.kind) - rankOf(b.kind))[0];
    const partial = model.components.filter((c) => c.name.toLowerCase().includes(t) || c.id.toLowerCase().includes(t));
    if (partial.length === 1) return partial[0];
    if (!partial.length) throw new Error(`No component matches "${term}".`);
    throw new Error(`"${term}" is ambiguous: ${partial.slice(0, 10).map((c) => `${c.id} (${c.name})`).join(', ')}`);
  }

  /** One entry per (depth, neighbour, hop): the relation kinds between them merged. */
  function aggregate(items) {
    const map = new Map();
    for (const i of items) {
      const top = i.otherTop || i.other;
      const k = `${i.depth}|${top?.id}|${i.via?.id || ''}`;
      const e = map.get(k) || { depth: i.depth, component: top, via: i.via, through: new Set(), kinds: new Set(), protocols: new Set(), labels: new Set(), confidence: [], evidence: null, rationale: null };
      if (i.other && top && i.other.id !== top.id) e.through.add(i.other.name);
      e.kinds.add(i.relation.kind);
      if (i.relation.protocol) e.protocols.add(i.relation.protocol);
      (i.relation.labels || []).forEach((l) => e.labels.add(l));
      e.confidence.push(i.relation.confidence);
      e.evidence ||= i.relation.evidence?.[0] || null;
      if (i.relation.rationale && i.relation.confidence !== 'confirmed') e.rationale ||= i.relation.rationale;
      map.set(k, e);
    }
    return [...map.values()]
      .map((e) => ({ ...e, through: [...e.through], kinds: [...e.kinds], protocols: [...e.protocols], labels: [...e.labels], confidence: best(e.confidence) }))
      .sort((a, b) => a.depth - b.depth || (a.component?.name || '').localeCompare(b.component?.name || ''));
  }

  let graph;
  const fileGraph = () => {
    if (graph === undefined) {
      const index = codeIndex?.();
      graph = index ? createFileGraph(model, index) : null;
    }
    return graph;
  };
  /** "root|file" of a path that exists inside the scanned roots, or null. */
  function fileKey(term, cwd) {
    if (!term || comps.has(term) || !/[./]/.test(term)) return null;
    for (const dir of [cwd, baseDir]) {
      const abs = path.resolve(dir, term);
      const root = roots.find((r) => abs === r.abs || abs.startsWith(r.abs + path.sep));
      if (root && fs.statSync(abs, { throwIfNoEntry: false })?.isFile()) return `${root.id}|${path.relative(root.abs, abs).split(path.sep).join('/')}`;
    }
    return null;
  }

  function directional(direction) {
    return (term, opts = {}) => {
      const key = fileKey(term, opts.cwd || baseDir);
      if (key) {
        const g = fileGraph();
        if (!g?.has(key)) throw new Error(`${key.replace('|', '/')} is not a scanned source file, so its imports are not known. \`query where\` says what cites it.`);
        return { file: key.replace('|', '/'), owner: where(term, opts.cwd || baseDir).owner, depth: opts.depth || 1, files: g.walk([key], direction, opts.depth || 1) };
      }
      const c = resolve(term);
      const kinds = opts.kinds || DEFAULT_DEP_KINDS;
      const items = neighbours(c.id, direction, { ...opts, kinds, dataDirection: true });
      return { component: c, kinds, depth: opts.depth || 1, items, neighbours: aggregate(items) };
    };
  }

  // ---------------------------------------------------------------- paths
  /**
   * Runtime paths from A to B, shortest first. Each hop is evidenced on its own; the chain is
   * reachability built from them. Through a gateway, the request path that reached it must match
   * the route the gateway forwards (`/api/orders` never continues on the `/api/payments` route).
   */
  function paths(a, b, { kinds = DEFAULT_DEP_KINDS, max = 3, maxHops = 8 } = {}) {
    const A = resolve(a);
    const Bc = resolve(b);
    const all = core.paths(A.id, Bc.id, { kinds, max, maxHops });
    return { from: A, to: Bc, relations: all[0]?.relations || null, confidence: all[0]?.confidence || null, routeChecked: all[0]?.routeChecked ?? null, uncheckedGateways: all[0]?.uncheckedGateways || [], alternatives: all.slice(1) };
  }

  /** Endpoints of a unit; with `spec` ("POST /api/orders" or "/api/orders"), who calls that endpoint and what it triggers. */
  function endpoint(term, spec) {
    const c = comps.get(lift(resolve(term).id));
    const list = core.interfacesOf(c.id);
    if (!spec) return { unit: c, endpoints: list };
    const m = String(spec).trim().match(/^(?:([A-Za-z]+)\s+)?(\S+)$/);
    if (!m) throw new Error(`Cannot read endpoint "${spec}": use "METHOD /path" or "/path".`);
    const method = m[1] ? m[1].toUpperCase() : null;
    const want = T.segments(m[2]);
    const hits = list.filter((i) => T.routeEqual(T.segments(i.path), want) && (!method || (i.method || '').toUpperCase() === method));
    if (!hits.length) throw new Error(`${c.name} has no endpoint ${spec}. Endpoints: ${list.map((i) => `${i.method || i.type} ${i.path}`).join(', ') || 'none recorded'}.`);
    if (hits.length > 1) throw new Error(`"${spec}" matches ${hits.length} endpoints of ${c.name}: ${hits.map((i) => `${i.method} ${i.path}`).join(', ')}. Add the method.`);
    return core.endpoint(c.id, hits[0]);
  }

  // ---------------------------------------------------------------- files
  const roots = (model.project?.roots || []).map((r) => ({ ...r, abs: path.resolve(baseDir, r.path) }));
  const byPath = model.components
    .filter((c) => c.properties?.path && (c.kind === 'module' || c.id.startsWith('app:')))
    .map((c) => ({ c, root: c.root || roots[0]?.id, p: c.properties.path }));
  const evidenceIndex = new Map(); // root/file -> { components:Set, relations:Set }
  const indexEv = (list, id, type) => {
    for (const e of list || []) {
      const k = `${e.root || roots[0]?.id}/${e.file}`;
      const x = evidenceIndex.get(k) || { components: new Set(), relations: new Set() };
      x[type].add(id);
      evidenceIndex.set(k, x);
    }
  };
  for (const c of model.components) indexEv(c.evidence, c.id, 'components');
  for (const r of model.relations) indexEv(r.evidence, r.id, 'relations');

  /** Map a file (absolute, or relative to `cwd`) to the module/unit that owns it and the items citing it. */
  function where(file, cwd = baseDir) {
    const abs = path.resolve(cwd, file);
    const root = roots.find((r) => abs === r.abs || abs.startsWith(r.abs + path.sep));
    if (!root) return { file, root: null, owner: null, unit: null, citedBy: { components: [], relations: [] } };
    const rel = path.relative(root.abs, abs).split(path.sep).join('/');
    let owner = null;
    let len = -1;
    for (const { c, root: rid, p } of byPath) {
      if (rid !== root.id) continue;
      if (p === '.' || rel === p || rel.startsWith(p + '/')) {
        const l = p === '.' ? 0 : p.length;
        if (l > len) (owner = c), (len = l);
      }
    }
    const cited = evidenceIndex.get(`${root.id}/${rel}`);
    const cites = (x) => x.evidence?.some((e) => (e.root || roots[0]?.id) === root.id && e.file === rel);
    const area = model.components.find((c) => c.kind === 'area' && (c.root || roots[0]?.id) === root.id && c.properties.members.includes(rel)) || null;
    const said = (kind) => model.components.filter((c) => c !== owner && c !== area).flatMap((c) => (c[kind] || []).filter(cites).map((x) => ({ ...x, of: c.name })));
    return {
      risks: (model.risks || []).filter((r) => !r.accepted && cites(r)),
      elsewhere: { rules: said('rules'), cautions: said('cautions') },
      file: `${root.id}/${rel}`,
      root: root.id,
      owner,
      area,
      unit: owner ? comps.get(lift(owner.id)) : null,
      citedBy: { components: [...(cited?.components || [])].sort(), relations: [...(cited?.relations || [])].sort() },
    };
  }

  /** Units that call the changed one: what they answer, and the use cases they run, on the way to that call. */
  function throughCallers(changed, mapped) {
    const g = fileGraph();
    const by = new Map();
    const files = new Set(mapped.map((w) => w.file));
    for (const r of model.relations) {
      if (r.kind !== 'runtime-call' || !changed.has(lift(r.to)) || changed.has(lift(r.from))) continue;
      const target = comps.get(lift(r.to));
      const caller = comps.get(lift(r.from));
      if (!g || !target || !['service', 'frontend', 'application', 'function', 'job'].includes(target.kind)) continue;
      for (const e of r.evidence || []) {
        const root = e.root || roots[0]?.id;
        const key = `${root}|${e.file}`;
        if (files.has(key.replace('|', '/')) || !/\.([cm]?[jt]sx?|go|py)$/.test(e.file) || !g.has(key)) continue; // only where a file can be split by function
        const hit = g.impact([key], new Map([[key, { lines: [[e.line, e.endLine || e.line]] }]]), { exact: true });
        const x = by.get(caller.id) || by.set(caller.id, { caller, target, requests: new Map(), useCases: new Map() }).get(caller.id);
        for (const q of hit.requests) x.requests.set(`${q.method || q.type} ${q.path}`, q);
        for (const u of hit.useCases) {
          const steps = [...(x.useCases.get(u.id)?.steps || []), ...u.steps]; // one unit makes several calls: each one adds its steps
          x.useCases.set(u.id, { ...u, steps: steps.filter((s, i) => steps.findIndex((o) => o.n === s.n) === i).sort((a, b) => a.n - b.n) });
        }
      }
    }
    const out = [...by.values()].map((x) => ({ ...x, requests: [...x.requests.values()], useCases: [...x.useCases.values()] })).filter((x) => x.requests.length || x.useCases.length);
    return out.length ? { throughCallers: out } : {};
  }

  /** Who names a data file (JSON, YAML, a template): by its file name, and by the ids it holds. */
  function named(mapped) {
    const out = [];
    for (const w of mapped) {
      const m = w.root && w.file.match(/([^/]+)\.(json|ya?ml|csv|html|tmpl|sql|graphql|toml|xml|proto)$/);
      if (!m || /(^|\/)\.archimaps\//.test(w.file) || /(^|\/)(package(-lock)?|tsconfig[^/]*|composer)\.json$/.test(w.file) || !fileText) continue;
      const root = roots.find((r) => r.id === w.root);
      const rel = w.file.slice(w.root.length + 1);
      let ids = [];
      try {
        const text = fs.readFileSync(path.join(root.abs, rel), 'utf8');
        ids = m[2] === 'json' ? [...new Set([...text.matchAll(/"(?:id|sku|code|slug|key)"\s*:\s*"([\w-]{6,})"/gi)].map((x) => x[1]))].filter((x) => /\d|[-_]/.test(x) || x === x.toUpperCase()).slice(0, 500) : [];
      } catch {
        continue;
      }
      const generated = m[2] === 'proto' ? new RegExp(`(^|/)${m[1].replace(/\W/g, '\\$&')}(\\.pb|_pb2|_pb|_grpc|\\.grpc|Grpc)[\\w.]*$`, 'i') : null;
      const made = [];
      const base = new RegExp(`(?<![\\w-])${m[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w])`);
      const byName = [];
      const byId = [];
      for (const { file, text } of fileText(root)) {
        if (file === rel) continue;
        if (generated?.test(file)) {
          made.push(file);
          continue;
        }
        const hasName = base.test(text);
        const held = ids.filter((x) => text.includes(x));
        if (!hasName && !held.length) continue;
        const list = text.split(/\r?\n/);
        if (hasName) byName.push({ file, line: list.findIndex((l) => base.test(l)) + 1 });
        if (held.length) byId.push({ file, line: list.findIndex((l) => l.includes(held[0])) + 1, ids: held });
      }
      out.push({ file: w.file, byName, byId, ...(made.length ? { generated: made.sort() } : {}) });
    }
    return out.length ? { named: out } : {};
  }

  /** What a change to these files touches: owning units, their runtime dependents, and the flows they take part in. */
  function impact(files, { depth = 2, kinds = DEFAULT_DEP_KINDS, cwd = baseDir, lines = null } = {}) {
    // `src/money.ts#format` asks about one function; `lines` (from git) says which ones a change touched.
    const asked = files.map((f) => {
      const m = !fs.existsSync(path.resolve(cwd, f)) && /^(.+?)#([\w$]+)$/.exec(f);
      return m ? { file: m[1], name: m[2] } : { file: f };
    });
    const mapped = asked.map((a) => where(a.file, cwd));
    const parts = new Map();
    asked.forEach((a, i) => {
      const k = mapped[i].root && mapped[i].file.replace('/', '|');
      if (!k) return;
      if (a.name) parts.set(k, { names: [...(parts.get(k)?.names || []), a.name] });
      else if (lines?.get(path.resolve(cwd, a.file))) parts.set(k, { lines: lines.get(path.resolve(cwd, a.file)) });
    });
    const changed = new Map();
    for (const w of mapped) {
      if (w.unit) changed.set(w.unit.id, w.unit);
      else
        for (const id of w.citedBy.components) {
          const c = comps.get(lift(id));
          if (c && !GROUPS.has(c.kind)) changed.set(c.id, c);
        }
    }
    const affected = new Map();
    for (const c of changed.values())
      for (const n of aggregate(neighbours(c.id, 'in', { depth, kinds, dataDirection: true }))) {
        if (!n.component || changed.has(n.component.id)) continue;
        const prev = affected.get(n.component.id);
        if (!prev || n.depth < prev.depth) affected.set(n.component.id, { ...n, because: c });
      }
    // A .proto is a contract: whoever registers or calls its services is affected, wherever their copy is.
    const contracts = [];
    const contractUnits = [];
    for (const w of mapped) {
      if (!/\.proto$/.test(w.file)) continue;
      const here = (e) => `${e.root || roots[0]?.id}/${e.file}`;
      for (const c of model.contracts || []) if (c.protos.some((e) => here(e) === w.file)) contracts.push({ ...c, file: w.file, copies: [...new Set(c.protos.map(here))].filter((f) => f !== w.file) });
    }
    for (const c of contracts)
      for (const x of [...c.servers, ...c.clients]) {
        const u = comps.get(lift(x.unit));
        if (u && !changed.has(u.id) && !contractUnits.some((o) => o.id === u.id)) contractUnits.push(u);
      }
    const touching = new Set([...changed.keys(), ...contractUnits.map((u) => u.id)]);
    const relById = new Map(model.relations.map((r) => [r.id, r]));
    const flows = model.flows.filter((f) => f.steps.some((s) => {
      const r = relById.get(s);
      return r && (touching.has(lift(r.from)) || touching.has(lift(r.to)));
    }));
    return {
      files: mapped.map((w) => ({ file: w.file, owner: w.owner?.id || null, unit: w.unit?.id || null, citedBy: w.citedBy.components.length + w.citedBy.relations.length })),
      risks: [...new Set(mapped.flatMap((w) => w.risks || []))],
      unmapped: mapped.filter((w) => !w.unit && !w.citedBy.components.length).map((w) => w.file),
      changed: [...changed.values()],
      affected: [...affected.values()].sort((a, b) => a.depth - b.depth || a.component.name.localeCompare(b.component.name)),
      flows: flows.map((f) => ({ id: f.id, name: f.name, confidence: f.confidence })),
      ...(contracts.length ? { contracts, contractUnits: contractUnits.sort((a, b) => a.name.localeCompare(b.name)) } : {}),
      ...throughCallers(changed, mapped),
      code: fileGraph()?.impact(mapped.filter((w) => w.root).map((w) => w.file.replace('/', '|')), parts) || null,
      ...named(mapped),
      depth,
      kinds,
    };
  }

  return {
    resolve,
    descendants: core.descendants,
    dependents: directional('in'),
    dependencies: directional('out'),
    path: paths,
    endpoint,
    where,
    impact,
    communication() {
      const edges = new Map();
      for (const r of model.relations) {
        if (!RUNTIME.has(r.kind)) continue;
        const f = lift(r.from);
        const t = lift(r.to);
        if (f === t) continue;
        const k = `${f}|${t}|${r.kind}`;
        const e = edges.get(k) || { from: comps.get(f), to: comps.get(t), kind: r.kind, protocols: new Set(), confidence: [], labels: new Set() };
        if (r.protocol) e.protocols.add(r.protocol);
        (r.labels || []).forEach((l) => e.labels.add(l));
        e.confidence.push(r.confidence);
        edges.set(k, e);
      }
      return [...edges.values()].map((e) => ({ ...e, protocols: [...e.protocols], labels: [...e.labels], confidence: best(e.confidence) }));
    },
    find(text) {
      const t = String(text || '').toLowerCase();
      const has = (...s) => s.filter(Boolean).join(' ').toLowerCase().includes(t);
      const out = [];
      for (const c of model.components) {
        // `matched`: the text that answers, when it is not in the name itself
        const matched = [
          ...(c.rules || []).filter((k) => has(k.text)).map((k) => ({ as: 'rule', text: k.text, at: k.evidence[0] })),
          ...(c.cautions || []).filter((k) => has(k.text)).map((k) => ({ as: 'careful', text: k.text, at: k.evidence[0] })),
          ...(c.env || []).filter((v) => has(v.name, v.purpose)).map((v) => ({ as: 'variable', text: `${v.name}${v.purpose ? `: ${v.purpose}` : ''}`, at: v.reads[0] })),
          ...(c.kind === 'module' ? [] : (c.interfaces || []).filter((i) => has(i.method, i.path)).map((i) => ({ as: 'endpoint', text: `${i.method} ${i.path}`, at: i.evidence[0] }))),
          ...(c.calls || []).filter((x) => has(x.method, x.path)).map((x) => ({ as: 'calls', text: `${x.method} ${x.path}`, at: x.evidence[0] })),
          ...(c.entities || []).filter((e) => has(e.name)).map((e) => ({ as: 'entity', text: e.name, at: e.evidence[0] })),
        ];
        if (matched.length || has(c.id, c.name, c.kind, ...(c.tech || []), c.responsibilities)) out.push(matched.length ? { ...c, matched } : c);
      }
      for (const u of model.useCases || []) {
        const matched = u.steps.map((s, i) => ({ as: `step ${i + 1}`, text: `${s.title}${s.detail ? `: ${s.detail}` : ''}`, at: s.evidence[0] })).filter((s) => has(s.text));
        if (matched.length || has(u.name, u.trigger, u.description)) out.push({ id: u.id, name: u.name, kind: 'use-case', confidence: u.confidence, ...(matched.length ? { matched } : {}) });
      }
      for (const [k, kind] of [['concepts', 'concept'], ['changes', 'where-to-change'], ['decisions', 'decision'], ['readFirst', 'read-first']])
        for (const x of model.guide?.[k] || []) {
          const name = x.name || x.task || x.title;
          const text = x.definition || x.where || x.detail || x.why || '';
          if (has(name, text)) out.push({ id: `guide:${k}`, name, kind, confidence: 'confirmed', matched: [{ as: kind, text, at: x.evidence[0] }] });
        }
      for (const r of model.risks || []) if (!r.accepted && r.origin === 'analyst' && has(r.title, r.detail)) out.push({ id: r.id, name: r.title, kind: 'risk', confidence: r.confidence, matched: [{ as: r.severity, text: r.detail || '', at: r.evidence[0] }] });
      return out;
    },
    show: (term) => {
      const c = resolve(term);
      const runs = c.kind === 'pipeline' ? (model.workflow?.ci || []).filter((x) => x.evidence[0].file === c.evidence[0].file) : [];
      return { component: c, ...(runs.length ? { runs } : {}), in: neighbours(c.id, 'in', { kinds: ['all'] }), out: neighbours(c.id, 'out', { kinds: ['all'] }), children: (childrenOf.get(c.id) || []).map((id) => comps.get(id)) };
    },
    summary() {
      const byKind = {};
      for (const c of model.components) byKind[c.kind] = (byKind[c.kind] || 0) + 1;
      const relByKind = {};
      for (const r of model.relations) relByKind[r.kind] = (relByKind[r.kind] || 0) + 1;
      return { project: model.project, byKind, relByKind, flows: model.flows.length, unknowns: model.unknowns.length, risks: riskCounts(model.risks), limitations: model.limitations, validation: model.validation?.summary, changelog: model.changelog };
    },
    validation(limit = 20) {
      const v = model.validation || {};
      const cap = (list) => ({ total: (list || []).length, items: (list || []).slice(0, limit) });
      return { summary: v.summary || {}, rejected: cap(v.rejected), downgraded: cap(v.downgraded), droppedEvidence: cap(v.droppedEvidence), suppressed: cap(v.suppressed), orphanAnnotations: cap(v.orphanAnnotations), warnings: cap(v.warnings), schemaErrors: cap(v.schemaErrors) };
    },
    unknowns: () => model.unknowns,
    /** Use cases; with a term, the ones whose id, name or steps match it. */
    useCases(term) {
      const t = String(term || '').toLowerCase();
      const list = (model.useCases || []).filter((u) => !t || [u.id, u.name, ...u.steps.flatMap((s) => [s.title, s.component, ...s.evidence.map((e) => e.file)])].join(' ').toLowerCase().includes(t));
      return list.map((u) => ({ ...u, steps: u.steps.map((s) => ({ ...s, where: comps.get(s.component)?.name })) }));
    },
    guide: () => ({ project: model.project, guide: model.guide || null, workflow: model.workflow || null, areas: model.components.filter((c) => c.kind === 'area'), analyst: Boolean(model.generator?.analyst) }),
    /** Requests the code sends to an API, by the file that sends them; with a term, only the matching files or paths. */
    calls(term) {
      const t = String(term || '').toLowerCase();
      const out = [];
      for (const c of model.components) {
        const files = new Map();
        for (const x of c.calls || []) {
          const e = x.evidence[0];
          if (t && !`${c.name} ${c.id} ${e.file} ${x.method} ${x.path}`.toLowerCase().includes(t)) continue;
          (files.get(e.file) || files.set(e.file, []).get(e.file)).push(x);
        }
        if (files.size) out.push({ unit: c.name, files: [...files].map(([file, calls]) => ({ file, calls })) });
      }
      return out;
    },
    /** Environment variables the code reads, per unit. */
    env(term) {
      const c = term ? comps.get(lift(resolve(term).id)) : null;
      return model.components.filter((x) => x.env?.length && (!c || x.id === c.id)).map((x) => ({ unit: x.name, env: x.env }));
    },
    /** Risks, worst first; with a component, those that name it or anything inside it. */
    risks(term, { min = 'low', all = false } = {}) {
      const c = term ? resolve(term) : null;
      const inside = c ? new Set([c.id, ...core.descendants(c.id)]) : null;
      const list = (model.risks || []).filter((r) => (all || !r.accepted) && atLeast(r.severity, min) && (!inside || r.components.some((id) => inside.has(id))));
      return { component: c, min, counts: riskCounts(model.risks), risks: list };
    },
  };
}

// ------------------------------------------------------------------ routes
/** Request paths carried by an HTTP relation's labels ("VITE_API_URL /api/orders" → [['api','orders']]); null when none. */
export const routesOf = (r) => T.routesOf(r);
/** True when route `loc` is a segment prefix of request `req` (parameters match anything). */
export const routePrefix = (loc, req) => T.routePrefix(loc, req);

/** Files cited as evidence whose content changed since the model was built. */
export function changedSinceBuild(model, baseDir) {
  const roots = Object.fromEntries((model.project?.roots || []).map((r) => [r.id, path.resolve(baseDir, r.path)]));
  const out = [];
  for (const [key, hash] of Object.entries(model.sourceHashes || {})) {
    const i = key.indexOf('/');
    const root = roots[key.slice(0, i)];
    if (!root) continue;
    let now = null;
    try {
      now = sha1(fs.readFileSync(path.join(root, key.slice(i + 1)), 'utf8'));
    } catch {
      now = null;
    }
    if (now !== hash) out.push(key);
  }
  return out;
}

const best = (list) => T.best(list);

// ------------------------------------------------------------------ compact JSON
const KEEP_PROPS = ['path', 'classification', 'entryPoint', 'exitPoint', 'engine', 'image', 'workload'];

/**
 * Trim components and relations for machine-readable output: first two evidence entries,
 * no dependency lists or per-interface evidence. `fields` keeps only the named keys.
 */
export function compactJson(value, { fields } = {}) {
  const isComp = (o) => o && typeof o === 'object' && typeof o.id === 'string' && 'kind' in o && 'confidence' in o && 'name' in o;
  const isRel = (o) => o && typeof o === 'object' && typeof o.id === 'string' && 'from' in o && 'to' in o && 'kind' in o;
  const trim = (o) => {
    let out = { ...o };
    if (out.evidence) {
      out.evidence = out.evidence.slice(0, 2).map(({ extractor, ...e }) => e);
      if (o.evidence.length > 2 || o.evidenceMore) out.evidenceMore = o.evidence.length - out.evidence.length + (o.evidenceMore || 0);
    }
    delete out.dependencies;
    if (out.interfaces) out.interfaces = out.interfaces.map((i) => `${i.method || i.type} ${i.path}`);
    if (out.properties) out.properties = Object.fromEntries(Object.entries(out.properties).filter(([k]) => KEEP_PROPS.includes(k)));
    if (out.entities) out.entities = out.entities.map((e) => e.name);
    if (fields) out = Object.fromEntries(Object.entries(out).filter(([k]) => fields.includes(k)));
    return out;
  };
  // Components below the top level (neighbours, children, edge endpoints) shrink to a stub.
  const stub = (c) => (fields ? Object.fromEntries(['id', 'name', 'kind', 'confidence'].filter((k) => fields.includes(k)).map((k) => [k, c[k]])) : { id: c.id, name: c.name, kind: c.kind, confidence: c.confidence });
  const walk = (v, depth = 0) => {
    if (Array.isArray(v)) return v.map((x) => walk(x, depth + 1));
    if (v instanceof Set) return [...v];
    if (!v || typeof v !== 'object') return v;
    if (isComp(v)) return depth <= 1 ? trim(v) : stub(v);
    if (isRel(v)) return trim(v);
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, depth + 1)]));
  };
  return walk(value);
}

// ------------------------------------------------------------------ text
const MARK = { confirmed: '●', declared: '◆', inferred: '◐', unverified: '○' };
const ev = (e) => (e ? `${e.root ? e.root + '/' : ''}${e.file}:${e.line}` : '');

const PURPOSE_LABEL = { setup: 'Set up', run: 'Run', test: 'Test', check: 'Check', build: 'Build', data: 'Data', ship: 'Ship', other: 'Other scripts' };
/** One entry per command, plain names (`dev`) before variants (`dev:docker`), root before packages. */
function sameCommands(list) {
  const by = new Map();
  for (const c of list) {
    const x = by.get(c.run);
    if (x) x.also += x.dir === c.dir || (!x.dir && !c.dir) ? 0 : 1;
    else by.set(c.run, { ...c, also: 0 });
  }
  const variant = (c) => (/[:._-]/.test(c.name) ? 1 : 0);
  return [...by.values()].map((c, i) => [c, i]).sort(([a, i], [b, j]) => Number(Boolean(a.dir)) - Number(Boolean(b.dir)) || variant(a) - variant(b) || i - j).map(([c]) => c);
}
/** Steps of a document: those common to all, then each alternative. */
export function stepGroups(list) {
  const options = new Map();
  for (const c of list) if (c.option) (options.get(c.option) || options.set(c.option, []).get(c.option)).push(c);
  return { common: list.filter((c) => !c.option), options: [...options].map(([name, steps]) => ({ name, steps })) };
}
/** Neighbours that are ways to do the same step become one step. */
export function mergeEither(steps) {
  const out = [];
  for (const c of steps) {
    const last = out[out.length - 1];
    if (c.either && last && last[0].either && last[0].heading === c.heading && !last.some((x) => x.either === c.either)) last.push(c);
    else out.push([c]);
  }
  return out;
}
/** "Run, test, ship" as lines of text: commands by purpose, tests, pipelines (when given) and where the docs explain it. */
export function workflowLines(w, { pipelines = [], cap = 5 } = {}) {
  if (!w) return [];
  const L = [];
  const at = (e) => (e ? ` (${e.file}:${e.line})` : '');
  const need = (k) => (w.needs || []).filter((x) => x.kind === k);
  const env = [...new Map(need('env').map((x) => [x.name, x])).values()];
  const stated = need('stated');
  const tools = need('tool').filter((x) => !stated.some((d) => new RegExp(`\\b${x.name.replace(/[^\w ]/g, '.')}\\b`, 'i').test(d.name)));
  const needs = [
    ...stated.map((x) => `${x.name}${at(x.evidence[0])}`),
    ...tools.map((x) => `${x.name} ${x.version}${at(x.evidence[0])}`),
    ...need('install').map((x) => `\`${x.name}\`${at(x.evidence[0])}`),
    need('env-file').length && `an environment file: samples are ${need('env-file').map((x) => `\`${x.name}\``).join(', ')}`,
    env.length && `required variables: ${env.slice(0, 12).map((x) => `\`${x.name}\`${at(x.evidence[0])}`).join(', ')}${env.length > 12 ? `, … ${env.length - 12} more (\`query env\`)` : ''}`,
  ].filter(Boolean);
  if (needs.length) L.push(`- Needs: ${needs.join('; ')}`);
  for (const p of w.shipPipelines || []) L.push(`- Ship, by a pipeline the release document names${p.heading ? ` under "${p.heading}"` : ''}: **${p.name}** (${p.evidence.map((e) => `${e.file}:${e.line}`).join(', ')})`);
  for (const [list, title] of [[w.firstRun, 'First run'], [w.ship, w.shipPipelines?.length ? 'Ship, typed by hand' : 'Ship']])
    for (const doc of new Set((list || []).map((c) => c.evidence[0].file))) {
      const { common, options } = stepGroups(list.filter((c) => c.evidence[0].file === doc));
      const heads = new Set(common.concat(options.flatMap((o) => o.steps)).map((c) => c.heading));
      const sections = title !== 'First run' && heads.size > 1;
      const text = (steps) => steps.map((alt, i) => `${sections && alt[0].heading && alt[0].heading !== alt[0].option && alt[0].heading !== steps[i - 1]?.[0].heading ? `_${alt[0].heading}_: ` : ''}${i + 1}. ${alt.map((c) => `\`${c.run}\`${c.missing ? (/^cd\s/.test(c.run) ? ' **(this folder is not in the repository; skip it if you are already inside it)**' : ' **(no package.json has this script)**') : ''}${c.removes ? ' **(removes something: read the line first)**' : ''} (:${c.evidence[0].line}${c.either ? `, ${c.either}` : ''})`).join(' or ')}`).join(' ');
      L.push(`- ${title}, as \`${doc}\` gives it${heads.size === 1 && [...heads][0] ? ` (${[...heads][0]})` : ''}: ${text(mergeEither(common))}${options.length > 1 ? `${common.length ? ' Then' : ''} choose one:` : ''}`.replace(/\s+$/, ''));
      for (const o of options) L.push(`  - ${o.name}: ${text(mergeEither(o.steps))}`);
    }
  for (const [p, label] of Object.entries(PURPOSE_LABEL)) {
    const list = (w.commands || []).filter((c) => c.purpose === p);
    if (list.length) {
      const shown = sameCommands(list);
      L.push(`- ${label}: ${shown.slice(0, cap).map((c) => `\`${c.dir ? `cd ${c.dir} && ` : ''}${c.run}\`${c.does && c.does !== c.run ? ` = \`${c.does.length > 90 ? `${c.does.slice(0, 89)}…` : c.does}\`` : ''}${at(c.evidence[0])}${c.also ? `, same in ${c.also} more folder(s)` : ''}`).join('; ')}${shown.length > cap ? `; … ${shown.length - cap} more` : ''}`);
    }
  }
  const t = w.tests || {};
  if (t.folders?.length || t.runners?.length) {
    const where = (t.folders || []).slice(0, 6).map((f) => `${f.files} in ${f.path ? `\`${f.path}/\`` : 'files beside the code'}`).join(', ');
    L.push(`- Tests: ${[where && `${where}${t.folders.length > 6 ? ', …' : ''}`, t.runners?.length && `with ${t.runners.map((r) => `${r.name}${at(r.evidence[0])}`).join(', ')}`].filter(Boolean).join('; ')}`);
  }
  if (t.one?.length) L.push(`- One test (the usual form of the tool, not stated by the repository): ${t.one.map((x) => `\`${x.run}\``).join('; ')}`);
  const ciTests = (w.ci || []).filter((c) => c.purpose !== 'ship');
  if (ciTests.length) {
    const shown = [...ciTests].sort((a, b) => Number(a.purpose !== 'test') - Number(b.purpose !== 'test'));
    L.push(`- CI runs: ${shown.slice(0, 10).map((c) => `\`${c.run}\`${c.dirs?.length ? ` in ${c.dirs.map((d) => `\`${d}\``).join(', ')}` : c.dirUnknown ? ' in a folder set by a variable' : ''}${at(c.evidence[0])}`).join('; ')}${shown.length > 10 ? `; … ${shown.length - 10} more` : ''}`);
  }
  for (const c of pipelines) {
    const p = c.properties || {};
    const ships = (w.ci || []).filter((x) => x.purpose === 'ship' && x.evidence[0].file === c.evidence[0].file);
    L.push(`- Pipeline **${c.name}**${at(c.evidence[0])}: ${[p.triggers?.length && `starts ${p.triggers.map((x) => (/^(by|on|called)/.test(x) ? x : `on ${x}`)).join(', ')}`, p.inputs?.length && `asks for ${p.inputs.join(', ')}`, p.jobs?.length && `jobs ${p.jobs.slice(0, 6).join(', ')}`, ships.length && `runs ${ships.slice(0, 4).map((x) => `\`${x.run}\` (:${x.evidence[0].line})`).join(', ')}${ships.length > 4 ? ', …' : ''}`, p.deploysTo?.length && `deploys to ${p.deploysTo.join(', ')}`].filter(Boolean).join('; ') || c.tech.join(', ')}`);
  }
  if (w.docs?.length) L.push(`- Explained in: ${w.docs.slice(0, 8).map((d) => `${d.title}${at(d.evidence[0])}`).join(', ')}`);
  return L;
}

export function formatText(cmd, res) {
  const lines = [];
  const name = (c) => (c ? `${c.name} [${c.kind}]` : '?');
  const rel = (r) => `${r.kind}${r.protocol ? ' ' + r.protocol : ''}${r.labels?.length ? ' (' + r.labels.slice(0, 3).join(', ') + ')' : ''} ${MARK[r.confidence]} ${r.confidence}`;
  const hop = (n) => {
    const via = n.via ? ` via ${n.via.name}` : '';
    const through = n.through?.length ? ` (${n.through.join(', ')})` : '';
    return `${name(n.component)}${through}${via} — ${n.kinds.join('+')}${n.protocols.length ? ' ' + n.protocols.join('/') : ''}${n.labels.length ? ' (' + n.labels.slice(0, 3).join(', ') + ')' : ''} ${MARK[n.confidence]} ${n.confidence}${n.evidence ? ' — ' + ev(n.evidence) : ''}`;
  };
  const pathLines = (p, label) => {
    lines.push(`${label} (${p.relations.length} hop(s), weakest ${MARK[p.confidence]} ${p.confidence}${p.routeChecked ? '' : `, route through ${p.uncheckedGateways.join(', ')} not verified`})`);
    for (const r of p.relations) lines.push(`- ${r.from} → ${r.to}: ${rel(r)} — ${ev(r.evidence?.[0])}`);
  };
  switch (cmd) {
    case 'dependents':
    case 'dependencies': {
      if (res.file) {
        lines.push(`${cmd === 'dependents' ? 'Files that import' : 'Files imported by'} ${res.file}${res.owner ? ` (${name(res.owner)})` : ''}: ${res.files.length} · depth ${res.depth}`);
        for (const f of res.files.slice(0, 200)) lines.push(`- ${'  '.repeat(f.depth - 1)}${f.file}${f.depth > 1 ? ` via ${f.via}` : ''}${f.typeOnly ? ' (types only)' : ''} — ${ev(f.at)}`);
        if (res.files.length > 200) lines.push(`- … ${res.files.length - 200} more (use --json)`);
        lines.push('Read from the imports in the working tree. For everything it reaches, use `query impact <file>`.');
        break;
      }
      const kinds = res.kinds.includes('all') ? 'all relation kinds' : res.kinds.join(', ');
      lines.push(`${cmd === 'dependents' ? 'Depend on' : 'Dependencies of'} ${name(res.component)} — ${res.neighbours.length} neighbour(s) · ${kinds} · depth ${res.depth}`);
      for (const n of res.neighbours) {
        lines.push(`- ${'  '.repeat(n.depth - 1)}${hop(n)}`);
        if (n.rationale) lines.push(`    rationale: ${n.rationale}`);
      }
      if (!res.kinds.includes('all')) lines.push(`(config and deployment relations hidden; add --kind all to include them)`);
      break;
    }
    case 'path':
      if (!res.relations) lines.push(`No runtime path from ${name(res.from)} to ${name(res.to)} in the model.`);
      else {
        pathLines(res, `Runtime path ${name(res.from)} → ${name(res.to)}`);
        res.alternatives.forEach((a, i) => pathLines(a, `Alternative ${i + 1}`));
        lines.push('Each hop is evidenced on its own; the path is reachability built from them, not traffic observed end to end.');
      }
      break;
    case 'endpoint': {
      if (res.endpoints) {
        lines.push(`Endpoints of ${name(res.unit)} (${res.endpoints.length})`);
        for (const i of res.endpoints) lines.push(`- ${i.method || i.type} ${i.path}${i.evidence?.length ? ' — ' + ev(i.evidence[0]) : ''}`);
        if (!res.endpoints.length) lines.push('- none recorded');
        else lines.push('Ask about one: query endpoint <component> "METHOD /path"');
        break;
      }
      const MATCH = { exact: 'calls this path', prefix: 'calls under a prefix of it', unknown: 'no request path recorded' };
      lines.push(`${res.method || res.endpoint.type} ${res.endpoint.path} in ${name(res.unit)}`);
      if (res.handler) lines.push(`Handled at: ${ev(res.handler)}${res.handlerOwner ? ` (${res.handlerOwner.name})` : ''}`);
      lines.push(`\n## Called by (${res.callers.length})`);
      for (const c of res.callers) lines.push(`- ${name(c.caller)}${c.via ? ` via ${c.via.name}` : ''}${c.gateway ? ' (gateway route)' : ''} — ${MATCH[c.match]}${!c.gateway && !c.method && res.method ? ' (method not recorded)' : ''} ${MARK[c.relation.confidence]} ${c.relation.confidence} — ${ev(c.relation.evidence?.[c.relation.evidence.length - 1])}`);
      if (!res.callers.length) lines.push('- no caller in the model matches this endpoint');
      if (res.hops.length) {
        lines.push(`\n## Goes through (${res.hops.length}, ◐ inferred: imports the handler uses; the order of calls is not known)`);
        for (const h of res.hops) lines.push(`- ${h.from.split('/').pop()} → ${h.to.split('/').pop()}: ${h.files.join(', ')} — ${ev(h.evidence[0])}`);
      }
      lines.push(`\n## Triggers (${res.effects.length}, ◐ inferred: from file locations and imports, not a call graph)`);
      for (const e of res.effects) lines.push(`- ${name(e.target)} — ${e.relation.kind}${e.relation.protocol ? ' ' + e.relation.protocol : ''} — ${e.basis === 'same-file' ? 'in the handler file' : e.basis === 'same-module' ? 'in the handler module' : `through imports (${e.via.map((id) => id.split('/').pop()).join(' → ')})`} — ${ev(e.evidence)}`);
      if (!res.effects.length) lines.push(res.attribution === 'none' ? '- the handler is not inside a module, so its calls cannot be told apart from the rest of the unit' : '- none found from the handler file or its imports');
      break;
    }
    case 'where': {
      if (!res.root) {
        lines.push(`${res.file} is outside the scanned roots.`);
        break;
      }
      lines.push(`${res.file}`);
      lines.push(`Owner: ${res.owner ? `${name(res.owner)} (${res.owner.id})` : '— (not inside a unit or module)'}`);
      if (res.unit && res.unit.id !== res.owner?.id) lines.push(`Unit: ${name(res.unit)}`);
      if (res.area) lines.push(`Area: ${res.area.name} (${res.area.id})`);
      const says = res.owner?.responsibilities ? res.owner : res.unit;
      if (says?.responsibilities) lines.push(`Responsibilities: ${says.responsibilities}`);
      for (const k of [...(res.area?.rules || []), ...(res.owner?.rules || [])]) lines.push(`Rule: ${k.text} — ${ev(k.evidence[0])}`);
      for (const k of [...(res.area?.cautions || []), ...(res.owner?.cautions || [])]) lines.push(`Careful: ${k.text} — ${ev(k.evidence[0])}`);
      for (const k of res.elsewhere?.rules || []) lines.push(`Rule (${k.of}): ${k.text} — ${ev(k.evidence[0])}`);
      for (const k of res.elsewhere?.cautions || []) lines.push(`Careful (${k.of}): ${k.text} — ${ev(k.evidence[0])}`);
      for (const r of res.risks || []) lines.push(`Risk [${r.severity}]: ${r.title}${r.detail ? `. ${r.detail}` : ''} — ${ev(r.evidence.find((e) => res.file.endsWith(`/${e.file}`)) || r.evidence[0])}`);
      const cb = res.citedBy;
      if (cb.components.length) lines.push(`Cited by components: ${cb.components.slice(0, 10).join(', ')}${cb.components.length > 10 ? ` +${cb.components.length - 10} more` : ''}`);
      if (cb.relations.length) lines.push(`Cited by relations: ${cb.relations.slice(0, 10).join(', ')}${cb.relations.length > 10 ? ` +${cb.relations.length - 10} more` : ''}`);
      break;
    }
    case 'impact': {
      lines.push(`Impact of ${res.files.length} changed file(s)`);
      lines.push(`\n## Changed components (${res.changed.length})`);
      for (const c of res.changed) lines.push(`- ${name(c)}`);
      if (!res.changed.length) lines.push(res.contractUnits?.length ? `- the contract belongs to no single component; it is shared by ${res.contractUnits.map((c) => c.name).join(', ')}` : '- none (the files are not part of any mapped component)');
      lines.push(`\n## Affected through runtime dependencies (depth ${res.depth}, ${res.affected.length})`);
      for (const n of res.affected) lines.push(`- ${'  '.repeat(n.depth - 1)}${hop(n)} ← ${n.because.name}`);
      if (!res.affected.length) lines.push(res.contractUnits?.length ? '- see the contracts below: each server and each caller' : '- none: nothing else in the model calls it at runtime');
      for (const x of res.throughCallers || []) {
        lines.push(`\n## Through ${x.caller.name}, which calls it`);
        for (const r of x.requests.slice(0, 15)) lines.push(`- ${r.method || r.type} ${r.path} — ${ev(r.at)}`);
        if (x.requests.length > 15) lines.push(`- … ${x.requests.length - 15} more (--json has all)`);
        for (const u of x.useCases) lines.push(`- use case ${u.name}: ${u.steps.map((s) => `step ${s.n} "${s.title}"`).join('; ')}`);
      }
      if (res.risks?.length) {
        lines.push(`\n## Open risks in these files (${res.risks.length})`);
        for (const r of res.risks.slice(0, 10)) lines.push(`- [${r.severity}] ${r.title} — ${ev(r.evidence[0])}`);
        if (res.risks.length > 10) lines.push(`- … ${res.risks.length - 10} more (\`query risks\`)`);
      }
      if (res.flows.length) {
        lines.push(`\n## Flows touched (${res.flows.length})`);
        for (const f of res.flows) lines.push(`- ${f.name} ${MARK[f.confidence]} ${f.confidence}`);
      }
      if (res.contracts?.length) {
        const unit = (x) => x.unit.replace(/^app:[^/]+\//, '');
        lines.push(`\n## gRPC contracts in these files (${res.contracts.length})`);
        for (const c of res.contracts) lines.push(`- ${c.service} (${c.rpcs.join(', ')}): served by ${c.servers.map((x) => `${unit(x)} — ${ev(x.evidence[0])}`).join('; ') || 'no unit found'}; called by ${c.clients.map((x) => `${unit(x)}${x.rpcs?.length ? ` (${x.rpcs.join(', ')})` : ''} — ${ev(x.evidence[0])}`).join('; ') || 'no unit found'}`);
        const copies = [...new Set(res.contracts.flatMap((c) => c.copies))];
        if (copies.length) lines.push(`Other files that declare the same services, to keep in step: ${copies.join(', ')}`);
      }
      const k = res.code;
      const blind = (k?.notScanned || []).filter((f) => /\.([cm]?[jt]sx?|vue|svelte|py|go|java|kt|cs|rb|php|rs|exs?)$/.test(f));
      if (blind.length) lines.push(`\nNot scanned (${blind.length}): ${blind.slice(0, 10).join(', ')}${blind.length > 10 ? ' …' : ''}. Test, mock or excluded files: what imports them is not known, so this is not "no impact". Set "scanTestDirs": true to read those folders.`);
      if (k?.known) {
        const some = (title, list, fmt, n = 15) => {
          if (!list.length) return;
          lines.push(`\n## ${title} (${list.length})`);
          for (const x of list.slice(0, n)) lines.push(`- ${fmt(x)}`);
          if (list.length > n) lines.push(`- … ${list.length - n} more (--json has all)`);
        };
        const far = (d) => (d === 0 ? 'changed' : d === 1 ? 'imports it directly' : `${d} imports away`);
        if (k.names?.length) lines.push(`\nWhat changed: ${k.names.map((n) => (n === '*' ? 'lines outside any function (the whole file counts)' : n)).slice(0, 20).join(', ')}${k.names.length > 20 ? ', …' : ''}. Only what uses these names is listed.`);
        if (k.unknownNames?.length) lines.push(`\nNot declared at the top level of the file: ${k.unknownNames.join(', ')}. The whole file is taken as changed unless another name was found.`);
        lines.push(`\n## Reached through imports: ${k.files.length} file(s), ${k.direct} directly`);
        if (!k.files.length && res.files.some((f) => /\.(rb|php|rs|exs?|swift|scala|dart)$/.test(f.file))) lines.push('- not known: in this language the imports are not followed from file to file');
        for (const f of k.files.filter((x) => x.depth === 1).slice(0, 20)) lines.push(`- ${f.file}${f.typeOnly ? ' (types only)' : ''}${f.samePackage ? ' (same package)' : f.uses?.length ? `: uses ${f.uses.slice(0, 8).join(', ')}${f.uses.length > 8 ? ', …' : ''}` : ''} — ${f.samePackage ? f.file : ev(f.at)}`);
        if (k.unused?.length) lines.push(`- not affected: ${k.unused.length} file(s) on the way import something else from the changed or reached files (${k.unused.slice(0, 5).map((f) => f.file).join(', ')}${k.unused.length > 5 ? ', …' : ''})`);
        const further = k.files.filter((x) => x.depth > 1);
        if (further.length) lines.push(`- through those: ${further.slice(0, 12).map((f) => `${f.file} (${f.depth} away)`).join(', ')}${further.length > 12 ? `, … ${further.length - 12} more` : ''}`);
        if (k.direct > 20) lines.push(`- … ${k.direct - 20} more that import it directly (\`query dependents <file>\`)`);
        const tb = (t) => (t.basis === 'imports' ? (t.depth === 1 ? 'imports it directly' : `${t.depth} imports away`) : t.basis === 'package' ? 'same Go package' : t.basis === 'project' ? 'same project; in this language an import does not name a file, so read it to know' : 'by its name only');
        some('Tests that reach it', k.tests, (t) => `${t.file}: ${tb(t)}`, 12);
        if (!k.tests.length) lines.push('\n## Tests that reach it (0)', k.nearbyTests?.length ? '- no test imports what uses this change' : k.testsByImport ? '- no unit test imports it, directly or through other files' : '- not known: in this language an import does not name a file, and no test shares its name or project');
        some('Tests of the same files, by other functions (read them to know)', k.nearbyTests || [], (t) => `${t.file}: imports ${t.imports} (line ${t.at.line})`, 8);
        if (k.testsByImport && k.unlinkedTests.length) lines.push(`- ${k.unlinkedTests.length} test file(s) work through a browser or import no source file, so what they cover is not known: ${k.unlinkedTests.slice(0, 4).join(', ')}${k.unlinkedTests.length > 4 ? ', …' : ''}`);
        some('Same code kept in another place, to change with it', k.twins || [], (t) => `${t.twin}: ${t.same} of ${t.of} names are the same as in ${t.file}`);
        some('Use cases to check', k.useCases, (u) => `${u.name}: ${u.steps.map((s) => `step ${s.n} "${s.title}"${s.depth ? ' (its file imports a changed one)' : ''}`).join('; ')}  (${u.id})`);
        some('Areas', k.areas, (a) => `${a.name}: ${a.files} file(s), nearest ${far(a.depth)}`);
        some('Screens, by file name', k.screens, (s) => `${s.file}: ${far(s.depth)}`, 30);
        some('Requests handled by those files', k.requests, (r) => `${r.method || r.type} ${r.path}: ${far(r.depth)} — ${ev(r.at)}`);
        some('Modules', k.modules, (m) => `${m.name}: ${m.files} file(s), ${m.direct} directly`);
        lines.push('\nAn import shows what can be affected, not what will be: start with the direct ones.');
      }
      for (const n of res.named || []) {
        if (n.generated) lines.push(`\n## Code that looks generated from ${n.file}, by its name; generate it again (${n.generated.length})`, ...n.generated.slice(0, 20).map((f) => `- ${f}`));
        lines.push(`\n## Named by other files: ${n.file} (${n.byName.length})`);
        for (const x of n.byName.slice(0, 15)) lines.push(`- ${x.file}:${x.line}`);
        if (!n.byName.length) lines.push('- no scanned file writes its name; it may be read through a folder or a pattern');
        if (n.byId.length) {
          lines.push(`\n## Ids of ${n.file} written in other files (${n.byId.length}); change them together`);
          for (const x of n.byId.slice(0, 15)) lines.push(`- ${x.file}:${x.line}: ${x.ids.slice(0, 6).join(', ')}${x.ids.length > 6 ? `, … ${x.ids.length - 6} more` : ''}`);
        }
      }
      if (res.unmapped.length) lines.push(`\nNot mapped to any component (${res.unmapped.length}): ${res.unmapped.slice(0, 10).join(', ')}${res.unmapped.length > 10 ? ' …' : ''}`);
      break;
    }
    case 'communication':
      lines.push(`Runtime communication (${res.length} edge(s), modules lifted to their units)`);
      for (const e of res) lines.push(`- ${name(e.from)} → ${name(e.to)}: ${e.kind}${e.protocols.length ? ' ' + e.protocols.join('/') : ''}${e.labels.length ? ' (' + e.labels.slice(0, 4).join(', ') + ')' : ''} ${MARK[e.confidence]} ${e.confidence}`);
      break;
    case 'find':
      for (const c of res.slice(0, 60)) {
        lines.push(`- ${c.id} — ${name(c)} ${MARK[c.confidence]} ${c.confidence}`);
        for (const m of (c.matched || []).slice(0, 5)) lines.push(`    ${m.as}: ${m.text}${m.at ? ` — ${ev(m.at)}` : ''}`);
        if (c.matched?.length > 5) lines.push(`    … ${c.matched.length - 5} more`);
      }
      if (res.length > 60) lines.push(`- … ${res.length - 60} more (use a longer term or --json)`);
      if (!res.length) lines.push('No match.');
      break;
    case 'show': {
      const c = res.component;
      lines.push(`${c.name} [${c.kind}] ${MARK[c.confidence]} ${c.confidence}  (${c.id})`);
      if (c.responsibilities) lines.push(`Responsibilities: ${c.responsibilities}`);
      if (c.tech?.length) lines.push(`Tech: ${c.tech.join(', ')}`);
      if (c.rationale) lines.push(`Rationale: ${c.rationale}`);
      if (c.kind === 'pipeline') {
        const p = c.properties || {};
        for (const [k, label] of [['triggers', 'Starts'], ['inputs', 'Asks for'], ['jobs', 'Jobs'], ['deploysTo', 'Deploys to']]) if (p[k]?.length) lines.push(`${label}: ${p[k].join(', ')}`);
        for (const x of res.runs || []) lines.push(`Runs (${x.purpose}): ${x.run}${x.dirs?.length ? ` in ${x.dirs.join(', ')}` : ''} — ${ev(x.evidence[0])}`);
      }
      if (c.interfaces?.length) lines.push(`Interfaces: ${c.interfaces.map((i) => `${i.method} ${i.path}`).join(', ')}`);
      if (c.calls?.length) lines.push(`Calls to an API: ${c.calls.length} (list: query calls)`);
      if (c.entities?.length) lines.push(`Entities: ${c.entities.map((e) => e.name + (e.references?.length ? ` → ${e.references.map((r) => r.to).join('/')}` : '')).join(', ')}`);
      for (const k of c.rules || []) lines.push(`Rule: ${k.text} — ${ev(k.evidence[0])}`);
      for (const k of c.cautions || []) lines.push(`Careful: ${k.text} — ${ev(k.evidence[0])}`);
      if (c.properties?.keyFiles?.length) lines.push(`Key files: ${c.properties.keyFiles.map((f) => `${f.file}${f.importedBy ? ` (imported by ${f.importedBy})` : ''}`).join(', ')}`);
      if (c.properties?.members) lines.push(`Files: ${c.properties.members.join(', ')}`);
      if (c.env?.length) lines.push(`Environment: ${c.env.map((v) => v.name).join(', ')}  (details: query env)`);
      if (res.children.length) lines.push(`Contains: ${res.children.map((x) => x.name).join(', ')}`);
      lines.push(`Inbound: ${[...new Set(res.in.map((i) => `${i.other?.name} (${i.relation.kind})`))].join(', ') || '—'}`);
      lines.push(`Outbound: ${[...new Set(res.out.map((i) => `${i.other?.name} (${i.relation.kind})`))].join(', ') || '—'}`);
      lines.push('Evidence:');
      for (const e of c.evidence || []) lines.push(`- ${ev(e)}  ${e.snippet || ''}`);
      break;
    }
    case 'summary': {
      lines.push(`${res.project.name}`);
      lines.push(`Components: ${Object.entries(res.byKind).map(([k, n]) => `${k} ${n}`).join(', ')}`);
      lines.push(`Relations: ${Object.entries(res.relByKind).map(([k, n]) => `${k} ${n}`).join(', ')}`);
      lines.push(`Flows: ${res.flows} · Unknowns: ${res.unknowns}`);
      if (res.risks) lines.push(`Risks (open): ${res.risks.critical} critical · ${res.risks.high} high · ${res.risks.medium} medium · ${res.risks.low} low${res.risks.accepted ? ` · ${res.risks.accepted} accepted` : ''} — \`query risks\``);
      if (res.validation) lines.push(`Validation: ${JSON.stringify(res.validation.byConfidence)}; rejected ${res.validation.rejected}, downgraded ${res.validation.downgraded}, dropped evidence ${res.validation.droppedEvidence}`);
      if (res.changelog?.summary) lines.push(`Changes since last run: ${res.changelog.summary}`);
      for (const l of res.limitations) lines.push(`! ${l}`);
      break;
    }
    case 'validation': {
      const s = res.summary;
      lines.push(`Validation: ${JSON.stringify(s.byConfidence || {})}; rejected ${s.rejected ?? 0}, downgraded ${s.downgraded ?? 0}, dropped evidence ${s.droppedEvidence ?? 0}, relocated ${s.relocatedEvidence ?? 0}, schema errors ${s.schemaErrors ?? 0}`);
      const section = (title, list, fmt) => {
        if (!list.total) return;
        lines.push(`\n## ${title} (${list.total})`);
        for (const x of list.items) lines.push(`- ${fmt(x)}`);
        if (list.total > list.items.length) lines.push(`- … ${list.total - list.items.length} more (use --limit N)`);
      };
      section('Rejected', res.rejected, (x) => `${x.id} [${x.type}]: ${x.reason}`);
      section('Downgraded', res.downgraded, (x) => `${x.id} [${x.type}] ${x.from} → ${x.to}: ${x.reason}`);
      section('Dropped evidence', res.droppedEvidence, (x) => `${x.file}:${x.line} (${x.owner}): ${x.reason}`);
      section('Left out because of the analysis', res.suppressed, (x) => `${x.id}: ${x.reason}`);
      section('Orphan annotations', res.orphanAnnotations, (x) => String(x));
      section('Warnings', res.warnings, (x) => String(x));
      section('Schema errors', res.schemaErrors, (x) => (typeof x === 'string' ? x : JSON.stringify(x)));
      break;
    }
    case 'risks': {
      const n = res.counts;
      lines.push(`Risks${res.component ? ' of ' + name(res.component) : ''}: ${n.critical} critical · ${n.high} high · ${n.medium} medium · ${n.low} low open${n.accepted ? ` · ${n.accepted} accepted` : ''}${res.min !== 'low' ? ` (showing ${res.min} and above)` : ''}`);
      for (const r of res.risks) {
        lines.push(`- [${r.severity}] ${r.title}${r.accepted ? ' (accepted)' : ''} — ${r.rule}${r.origin === 'analyst' ? ' [analyst]' : ''}${r.confidence !== 'confirmed' ? ` ${MARK[r.confidence]} ${r.confidence}` : ''}`);
        if (r.detail) lines.push(`    ${r.detail}`);
        if (r.evidence?.[0]) lines.push(`    at ${r.evidence.slice(0, 3).map(ev).join(', ')}`);
        if (r.accepted) lines.push(`    accepted: ${r.accepted.reason}`);
        else if (r.fix) lines.push(`    fix: ${r.fix}`);
      }
      if (!res.risks.length) lines.push('No open risks match.');
      break;
    }
    case 'unknowns':
      for (const u of res) lines.push(`- ${u.subject}: ${u.reason}${u.evidence?.[0] ? ' (' + ev(u.evidence[0]) + ')' : ''}${u.origin === 'analyst' ? ' [analyst]' : ''}`);
      if (!res.length) lines.push('No unknowns recorded.');
      break;
    case 'usecases':
      for (const u of res) {
        lines.push(`${u.name} ${MARK[u.confidence]} ${u.confidence}  (${u.id})${u.trigger ? ` — ${u.trigger}` : ''}`);
        u.steps.forEach((s, i) => lines.push(`  ${i + 1}. ${s.where ? `[${s.where}] ` : ''}${s.title}${s.detail ? `: ${s.detail}` : ''} — ${ev(s.evidence[0])}`));
      }
      if (!res.length) lines.push('No use case matches. The semantic pass writes them (analysis.json → useCases).');
      break;
    case 'workflow': {
      const w = workflowLines(res.workflow, { pipelines: res.pipelines, cap: 30 });
      lines.push(...(w.length ? ['As the repository states it; Archimaps did not run these commands.', ...w] : ['No command, test or pipeline was found.']));
      break;
    }
    case 'guide': {
      const g = res.guide;
      const w = workflowLines(res.workflow);
      if (!g) {
        if (w.length) lines.push('## Run, test, ship', ...w, '');
        lines.push(res.analyst ? 'The overlay has no guide yet (analysis.json → guide).' : 'The semantic pass has not run: there is no guide to this repository yet.');
        break;
      }
      if (g.overview) lines.push(g.overview);
      const sec = (title, items, fmt) => items?.length && lines.push(`\n## ${title}`, ...items.map((x) => `- ${fmt(x)} — ${ev(x.evidence[0])}`));
      sec('Concepts', g.concepts, (x) => `${x.name}: ${x.definition || ''}`);
      if (res.areas.length) lines.push('\n## Areas', ...res.areas.map((a) => `- ${a.name}: ${a.responsibilities || ''} (${a.properties.files} files, ${a.id})`));
      sec('Decisions', g.decisions, (x) => `${x.title}${x.detail ? `: ${x.detail}` : ''}`);
      sec('Where to change', g.changes, (x) => `${x.task}: ${x.where || ''}`);
      sec('Read first', g.readFirst, (x) => `${x.title}${x.why ? `: ${x.why}` : ''}`);
      if (w.length) lines.push('\n## Run, test, ship', ...w);
      break;
    }
    case 'calls':
      for (const u of res) {
        lines.push(`${u.unit}: ${u.files.reduce((n, f) => n + f.calls.length, 0)} call(s) to an API from ${u.files.length} file(s)`);
        for (const f of u.files) {
          lines.push(`- ${f.file}`);
          for (const x of f.calls) lines.push(`    ${x.method} ${x.path} ${MARK[x.confidence]}${x.confidence === 'inferred' ? ' inferred from the name of the client' : ''} — ${ev(x.evidence[0])}`);
        }
      }
      if (!res.length) lines.push('No call to an API was found (calls to a named host are in `query communication`).');
      break;
    case 'env':
      for (const u of res) {
        lines.push(`${u.unit}`);
        for (const v of u.env) lines.push(`- ${v.name}${v.purpose ? `: ${v.purpose}` : ''}${v.ifMissing ? ` · if missing: ${v.ifMissing}` : v.required ? ' · required: the code stops without it' : v.required === false ? ' · optional: the code has a fallback' : ''} · read at ${v.reads.slice(0, 3).map(ev).join(', ')}${v.setIn?.length ? ` · set in ${v.setIn.join(', ')}` : ''}`);
      }
      if (!res.length) lines.push('No environment variable reads were found.');
      break;
    case 'flows':
      for (const f of res) lines.push(`- ${f.name} ${MARK[f.confidence]} ${f.confidence} — ${f.description || f.steps.join(' → ')}`);
      if (!res.length) lines.push('No flows in the model.');
      break;
    default:
      lines.push(JSON.stringify(res, null, 2));
  }
  return lines.join('\n');
}
