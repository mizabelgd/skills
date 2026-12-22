// Deterministic questions over model.json, so answers in chat always agree with the map.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { sha1 } from './util.mjs';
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
 * @param {{ baseDir?: string }} opts  baseDir: the directory that holds .archimaps/ (needed for file lookups)
 */
export function createQuery(model, { baseDir = process.cwd() } = {}) {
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

  function directional(direction) {
    return (term, opts = {}) => {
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
    return {
      file: `${root.id}/${rel}`,
      root: root.id,
      owner,
      area: model.components.find((c) => c.kind === 'area' && (c.root || roots[0]?.id) === root.id && c.properties.members.includes(rel)) || null,
      unit: owner ? comps.get(lift(owner.id)) : null,
      citedBy: { components: [...(cited?.components || [])].sort(), relations: [...(cited?.relations || [])].sort() },
    };
  }

  /** What a change to these files touches: owning units, their runtime dependents, and the flows they take part in. */
  function impact(files, { depth = 2, kinds = DEFAULT_DEP_KINDS, cwd = baseDir } = {}) {
    const mapped = files.map((f) => where(f, cwd));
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
    const touching = new Set(changed.keys());
    const relById = new Map(model.relations.map((r) => [r.id, r]));
    const flows = model.flows.filter((f) => f.steps.some((s) => {
      const r = relById.get(s);
      return r && (touching.has(lift(r.from)) || touching.has(lift(r.to)));
    }));
    return {
      files: mapped.map((w) => ({ file: w.file, owner: w.owner?.id || null, unit: w.unit?.id || null, citedBy: w.citedBy.components.length + w.citedBy.relations.length })),
      unmapped: mapped.filter((w) => !w.unit && !w.citedBy.components.length).map((w) => w.file),
      changed: [...changed.values()],
      affected: [...affected.values()].sort((a, b) => a.depth - b.depth || a.component.name.localeCompare(b.component.name)),
      flows: flows.map((f) => ({ id: f.id, name: f.name, confidence: f.confidence })),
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
      return model.components.filter((c) => [c.id, c.name, c.kind, ...(c.tech || []), c.responsibilities || ''].join(' ').toLowerCase().includes(t));
    },
    show: (term) => {
      const c = resolve(term);
      return { component: c, in: neighbours(c.id, 'in', { kinds: ['all'] }), out: neighbours(c.id, 'out', { kinds: ['all'] }), children: (childrenOf.get(c.id) || []).map((id) => comps.get(id)) };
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
    guide: () => ({ project: model.project, guide: model.guide || null, areas: model.components.filter((c) => c.kind === 'area'), analyst: Boolean(model.generator?.analyst) }),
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
        for (const i of res.endpoints) lines.push(`- ${i.method || i.type} ${i.path}${i.evidence?.length ? ' — ' + ev(i.evidence[i.evidence.length - 1]) : ''}`);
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
      const cb = res.citedBy;
      if (cb.components.length) lines.push(`Cited by components: ${cb.components.slice(0, 10).join(', ')}${cb.components.length > 10 ? ` +${cb.components.length - 10} more` : ''}`);
      if (cb.relations.length) lines.push(`Cited by relations: ${cb.relations.slice(0, 10).join(', ')}${cb.relations.length > 10 ? ` +${cb.relations.length - 10} more` : ''}`);
      break;
    }
    case 'impact': {
      lines.push(`Impact of ${res.files.length} changed file(s)`);
      lines.push(`\n## Changed components (${res.changed.length})`);
      for (const c of res.changed) lines.push(`- ${name(c)}`);
      if (!res.changed.length) lines.push('- none (the files are not part of any mapped component)');
      lines.push(`\n## Affected through runtime dependencies (depth ${res.depth}, ${res.affected.length})`);
      for (const n of res.affected) lines.push(`- ${'  '.repeat(n.depth - 1)}${hop(n)} ← ${n.because.name}`);
      if (!res.affected.length) lines.push('- none found in the model');
      if (res.flows.length) {
        lines.push(`\n## Flows touched (${res.flows.length})`);
        for (const f of res.flows) lines.push(`- ${f.name} ${MARK[f.confidence]} ${f.confidence}`);
      }
      if (res.unmapped.length) lines.push(`\nNot mapped to any component (${res.unmapped.length}): ${res.unmapped.slice(0, 10).join(', ')}${res.unmapped.length > 10 ? ' …' : ''}`);
      break;
    }
    case 'communication':
      lines.push(`Runtime communication (${res.length} edge(s), modules lifted to their units)`);
      for (const e of res) lines.push(`- ${name(e.from)} → ${name(e.to)}: ${e.kind}${e.protocols.length ? ' ' + e.protocols.join('/') : ''}${e.labels.length ? ' (' + e.labels.slice(0, 4).join(', ') + ')' : ''} ${MARK[e.confidence]} ${e.confidence}`);
      break;
    case 'find':
      for (const c of res) lines.push(`- ${c.id} — ${name(c)} ${MARK[c.confidence]} ${c.confidence}`);
      if (!res.length) lines.push('No match.');
      break;
    case 'show': {
      const c = res.component;
      lines.push(`${c.name} [${c.kind}] ${MARK[c.confidence]} ${c.confidence}  (${c.id})`);
      if (c.responsibilities) lines.push(`Responsibilities: ${c.responsibilities}`);
      if (c.tech?.length) lines.push(`Tech: ${c.tech.join(', ')}`);
      if (c.rationale) lines.push(`Rationale: ${c.rationale}`);
      if (c.interfaces?.length) lines.push(`Interfaces: ${c.interfaces.map((i) => `${i.method} ${i.path}`).join(', ')}`);
      if (c.entities?.length) lines.push(`Entities: ${c.entities.map((e) => e.name + (e.references?.length ? ` → ${e.references.map((r) => r.to).join('/')}` : '')).join(', ')}`);
      for (const k of c.rules || []) lines.push(`Rule: ${k.text} — ${ev(k.evidence[0])}`);
      for (const k of c.cautions || []) lines.push(`Careful: ${k.text} — ${ev(k.evidence[0])}`);
      if (c.properties?.keyFiles?.length) lines.push(`Key files: ${c.properties.keyFiles.map((f) => `${f.file}${f.importedBy ? ` (imported by ${f.importedBy})` : ''}`).join(', ')}`);
      if (c.properties?.members) lines.push(`Files: ${c.properties.members.join(', ')}`);
      if (c.env?.length) lines.push(`Environment: ${c.env.map((v) => v.name).join(', ')}  (details: query env)`);
      if (res.children.length) lines.push(`Contains: ${res.children.map((x) => x.name).join(', ')}`);
      lines.push(`Inbound: ${res.in.map((i) => `${i.other?.name} (${i.relation.kind})`).join(', ') || '—'}`);
      lines.push(`Outbound: ${res.out.map((i) => `${i.other?.name} (${i.relation.kind})`).join(', ') || '—'}`);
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
      section('Suppressed by analyst', res.suppressed, (x) => `${x.id}: ${x.reason}`);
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
    case 'guide': {
      const g = res.guide;
      if (!g) {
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
      break;
    }
    case 'env':
      for (const u of res) {
        lines.push(`${u.unit}`);
        for (const v of u.env) lines.push(`- ${v.name}${v.purpose ? `: ${v.purpose}` : ''}${v.ifMissing ? ` · if missing: ${v.ifMissing}` : ''} · read at ${v.reads.slice(0, 3).map(ev).join(', ')}${v.setIn?.length ? ` · set in ${v.setIn.join(', ')}` : ''}`);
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
