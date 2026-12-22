// Risks derived from the validated graph, and the human `accept` list.
// Runs after the Validation Engine, so every relation used here already carries checked evidence;
// a risk cites the evidence of the relations it was derived from, plus their ids.
import { RULES, byRisk } from './risk-rules.mjs';
import { capEvidence, mergeEvidence } from './util.mjs';

const UNIT_KINDS = new Set(['service', 'frontend', 'application', 'library', 'function', 'job']);
const CALLER_KINDS = new Set(['service', 'frontend', 'application', 'function', 'job', 'gateway', 'container']);
const OWNER_KINDS = new Set(['service', 'application', 'function', 'job', 'container']);
const RUNTIME = new Set(['runtime-call', 'async-message']);
const RANK = { confirmed: 3, declared: 3, inferred: 2, unverified: 1 };
const TELEMETRY = /open-?telemetry|\botel|\botlp\b|jaeger|zipkin|prometheus|datadog|new ?relic|sentry|statsd|cloud (trace|monitoring|profiler)|stackdriver|honeycomb|x-?ray/i;
const FANOUT = 8;
const CHAIN = 4; // components doing work (gateways not counted) in one synchronous chain
const SEARCH_BUDGET = 20000;

/** Derive graph risks from a validated model. Pure: returns new risk objects. */
export function deriveRisks(model) {
  const comps = new Map(model.components.map((c) => [c.id, c]));
  // Modules are lifted to the unit that contains them; everything else stands for itself.
  const lift = (id) => {
    let c = comps.get(id);
    while (c && c.kind === 'module' && c.parent && comps.has(c.parent)) c = comps.get(c.parent);
    return c?.id || id;
  };
  const kindOf = (id) => comps.get(id)?.kind;
  const solid = (r) => r.confidence !== 'unverified';
  const out = [];
  const make = (rule, key, components, rels, detail, extra = {}) => {
    const R = RULES[rule];
    const best = rels.reduce((a, r) => (RANK[r.confidence] > RANK[a] ? r.confidence : a), 'unverified');
    out.push({
      id: `${rule}:${key}`,
      rule,
      severity: R.severity,
      category: R.category,
      title: R.title,
      detail,
      why: R.why,
      fix: R.fix,
      components: [...new Set(components)],
      relations: [...new Set(rels.map((r) => r.id))], // in reading order: a chain or a cycle reads as a walkthrough
      confidence: best === 'declared' ? 'declared' : best,
      origin: 'scanner',
      evidence: capEvidence(mergeEvidence(...rels.map((r) => (r.evidence || []).slice(0, 2)))).evidence,
      ...extra,
    });
  };
  const name = (id) => comps.get(id)?.name || id;

  // Lifted runtime edges between distinct components.
  const edges = [];
  for (const r of model.relations) {
    if (!RUNTIME.has(r.kind)) continue;
    const from = lift(r.from);
    const to = lift(r.to);
    if (from !== to) edges.push({ r, from, to });
  }

  // ARCH-FRONTEND-DATASTORE
  group(edges.filter((e) => e.r.kind === 'runtime-call' && solid(e.r) && kindOf(e.from) === 'frontend' && ['database', 'cache'].includes(kindOf(e.to))), (e) => `${e.from}->${e.to}`).forEach((list, key) => {
    const { from, to } = list[0];
    make('ARCH-FRONTEND-DATASTORE', key, [from, to], list.map((e) => e.r), `${name(from)} connects to ${name(to)} (${kindOf(to)}) without a backend in between.`);
  });

  // ARCH-SHARED-DATASTORE
  group(edges.filter((e) => e.r.kind === 'runtime-call' && solid(e.r) && kindOf(e.to) === 'database' && OWNER_KINDS.has(kindOf(e.from))), (e) => e.to).forEach((list, store) => {
    // A job or container that belongs to another caller (a seed script of the service) is the same owner.
    const all = new Set(list.map((e) => e.from));
    const within = (id) => {
      for (let c = comps.get(comps.get(id)?.parent); c; c = comps.get(c.parent)) if (all.has(c.id)) return true;
      return false;
    };
    const callers = [...all].filter((id) => !within(id)).sort();
    if (callers.length < 2) return;
    make('ARCH-SHARED-DATASTORE', store, [store, ...callers], list.map((e) => e.r), `${name(store)} is used directly by ${callers.map(name).join(', ')}.`);
  });

  // ARCH-SYNC-CYCLE and ARCH-LONG-SYNC-CHAIN, over synchronous calls between callers
  // Traces and metrics leave in the background: a collector is not a link the request waits for.
  const telemetry = (id) => TELEMETRY.test(`${name(id)} ${(comps.get(id)?.tech || []).join(' ')}`);
  const sync = edges.filter((e) => !telemetry(e.to) && e.r.kind === 'runtime-call' && e.r.mode !== 'async' && solid(e.r) && CALLER_KINDS.has(kindOf(e.from)) && CALLER_KINDS.has(kindOf(e.to)));
  const syncAdj = adjacency(sync);
  for (const scc of cycles(syncAdj)) {
    const set = new Set(scc);
    const around = scc.flatMap((v, i) => sync.filter((e) => e.from === v && e.to === scc[(i + 1) % scc.length]));
    const rels = [...around, ...sync.filter((e) => set.has(e.from) && set.has(e.to) && !around.includes(e))].map((e) => e.r);
    make('ARCH-SYNC-CYCLE', [...scc].sort().join(','), scc, rels, `${scc.map(name).join(' → ')} → ${name(scc[0])} call each other synchronously.`);
  }
  for (const path of longChains(syncAdj, (id) => kindOf(id) === 'gateway')) {
    const rels = path.slice(1).map((to, i) => sync.find((e) => e.from === path[i] && e.to === to).r);
    make('ARCH-LONG-SYNC-CHAIN', path.join('>'), path, rels, `${path.map(name).join(' → ')}: ${path.filter((id) => kindOf(id) !== 'gateway').length} components in one synchronous chain.`, { path });
  }

  // ARCH-CODE-CYCLE: modules inside one unit, and units among themselves. Imports of types alone vanish when compiled.
  const code = model.relations.filter((r) => r.kind === 'code-dependency' && !r.typeOnly);
  const unitOf = lift;
  const modEdges = code.filter((r) => kindOf(r.from) === 'module' && kindOf(r.to) === 'module' && unitOf(r.from) === unitOf(r.to)).map((r) => ({ r, from: r.from, to: r.to }));
  const unitEdges = code.map((r) => ({ r, from: unitOf(r.from), to: unitOf(r.to) })).filter((e) => e.from !== e.to && UNIT_KINDS.has(kindOf(e.from)) && UNIT_KINDS.has(kindOf(e.to)));
  for (const list of [modEdges, unitEdges])
    for (const scc of cycles(adjacency(list))) {
      const set = new Set(scc);
      const rels = list.filter((e) => set.has(e.from) && set.has(e.to)).map((e) => e.r);
      make('ARCH-CODE-CYCLE', [...scc].sort().join(','), scc, rels, `${scc.map(name).join(', ')} import each other.`);
    }

  // SEC-PLAINTEXT-EXTERNAL
  const plain = edges.filter((e) => e.r.kind === 'runtime-call' && kindOf(e.to) === 'external-api' && (e.r.evidence || []).some((ev) => plainUrl(ev.snippet)));
  group(plain, (e) => `${e.from}->${e.to}`).forEach((list, key) => {
    const { from, to } = list[0];
    const rels = list.map((e) => ({ ...e.r, evidence: e.r.evidence.filter((ev) => plainUrl(ev.snippet)) }));
    make('SEC-PLAINTEXT-EXTERNAL', key, [from, to], rels, `${name(from)} calls ${name(to)} at an http:// URL.`);
  });

  // ARCH-WIDE-FANOUT
  group(edges.filter((e) => solid(e.r) && CALLER_KINDS.has(kindOf(e.from)) && kindOf(e.from) !== 'gateway'), (e) => e.from).forEach((list, from) => {
    const targets = [...new Set(list.map((e) => e.to))];
    if (targets.length < FANOUT) return;
    make('ARCH-WIDE-FANOUT', from, [from], list.map((e) => e.r), `${name(from)} talks to ${targets.length} components at runtime.`);
  });

  // OPS-UNRESOLVED-TARGET
  group(edges.filter((x) => x.to.startsWith('unresolved:')), (e) => e.to).forEach((list, to) => {
    const callers = [...new Set(list.map((e) => e.from))];
    make('OPS-UNRESOLVED-TARGET', list[0].r.id, [...callers, to], list.map((e) => e.r), `${callers.map(name).join(', ')} → ${name(to)}: ${list[0].r.rationale || 'the target is not in the repository.'}`, { confidence: 'confirmed' });
  });
  return out;
}

/**
 * Add derived risks to a validated model, mark the ones a human accepted in config.json → accept,
 * and sort. Returns warnings about accept entries that are malformed or match nothing.
 */
export function finishRisks(model, config, pending = []) {
  const warnings = [];
  let risks = [...(model.risks || []), ...deriveRisks(model)];
  // Suppressions that matched nothing when the overlay was merged: they may name a risk derived only now.
  for (const s of pending) {
    if (risks.some((r) => r.id === s.id)) {
      risks = risks.filter((r) => r.id !== s.id);
      (model.validation.suppressed ||= []).push({ id: s.id, reason: s.reason, by: 'analyst' });
    } else warnings.push(`analysis.json suppress "${s.id}": matches nothing; correct the id or remove the entry`);
  }
  const seen = new Set();
  model.risks = risks.filter((r) => !seen.has(r.id) && seen.add(r.id));
  for (const [i, a] of (config?.accept || []).entries()) {
    if (!a || typeof a !== 'object' || !a.reason || !(a.rule || a.id || a.component || a.file)) {
      warnings.push(`config.json accept[${i}]: needs a reason and at least one of rule, id, component, file; ignored`);
      continue;
    }
    const m = (glob, value) => globRe(glob).test(value);
    let hits = 0;
    for (const r of model.risks) {
      if (a.rule && !m(a.rule, r.rule)) continue;
      if (a.id && !m(a.id, r.id)) continue;
      if (a.component && !r.components.some((c) => m(a.component, c))) continue;
      if (a.file && !r.evidence.some((e) => m(a.file, e.file))) continue;
      r.accepted ||= { reason: a.reason };
      hits++;
    }
    if (!hits) warnings.push(`config.json accept[${i}] (${a.rule || a.id || a.component || a.file}): matches no risk`);
  }
  model.risks.sort(byRisk);
  return warnings;
}

/** Open (not accepted) risks counted by severity. */
export function riskCounts(risks) {
  const out = { critical: 0, high: 0, medium: 0, low: 0, accepted: 0 };
  for (const r of risks || []) {
    if (r.accepted) out.accepted++;
    else out[r.severity] = (out[r.severity] || 0) + 1;
  }
  return out;
}

// Same globs as `forbid` selectors: `*` matches anything, case-insensitive.
const globRe = (g) => new RegExp('^' + String(g).split('*').map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$', 'i');

function plainUrl(snippet) {
  const m = String(snippet || '').match(/\bhttp:\/\/([^\s'"`/:?#]+)/i);
  if (!m) return false;
  const host = m[1].toLowerCase();
  return host.includes('.') && !/^(localhost|127\.|0\.0\.0\.0|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host) && !/\.(local|internal|svc|cluster\.local|lan|test|example|localhost)$/.test(host) && !/(^|\.)example\.(com|org|net)$/.test(host);
}

function group(list, keyFn) {
  const m = new Map();
  for (const x of list) {
    const k = keyFn(x);
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(x);
  }
  return m;
}

function adjacency(edges) {
  const adj = new Map();
  for (const e of edges) {
    if (!adj.has(e.from)) adj.set(e.from, new Set());
    if (!adj.has(e.to)) adj.set(e.to, new Set());
    adj.get(e.from).add(e.to);
  }
  return adj;
}

/** Strongly connected components with more than one node (Tarjan), each in a cycle order when possible. */
function cycles(adj) {
  let index = 0;
  const stack = [];
  const on = new Set();
  const idx = new Map();
  const low = new Map();
  const out = [];
  const nodes = [...adj.keys()].sort();
  const strong = (v) => {
    idx.set(v, index);
    low.set(v, index++);
    stack.push(v);
    on.add(v);
    for (const w of [...adj.get(v)].sort()) {
      if (!idx.has(w)) {
        strong(w);
        low.set(v, Math.min(low.get(v), low.get(w)));
      } else if (on.has(w)) low.set(v, Math.min(low.get(v), idx.get(w)));
    }
    if (low.get(v) === idx.get(v)) {
      const scc = [];
      let w;
      do {
        w = stack.pop();
        on.delete(w);
        scc.push(w);
      } while (w !== v);
      if (scc.length > 1) out.push(orderCycle(scc, adj));
    }
  };
  for (const v of nodes) if (!idx.has(v)) strong(v);
  return out;
}

/** Walk the component in call order from its smallest id, so the message reads as a loop. */
function orderCycle(scc, adj) {
  const set = new Set(scc);
  const start = [...scc].sort()[0];
  const order = [start];
  let cur = start;
  while (order.length < scc.length) {
    const next = [...adj.get(cur)].sort().find((w) => set.has(w) && !order.includes(w));
    if (!next) break;
    order.push(next);
    cur = next;
  }
  for (const v of [...scc].sort()) if (!order.includes(v)) order.push(v);
  return order;
}

/** From every component nobody calls, its longest simple chain; kept when long enough. */
function longChains(adj, isGateway) {
  const called = new Set([...adj.values()].flatMap((s) => [...s]));
  const sources = [...adj.keys()].filter((v) => !called.has(v) && adj.get(v).size).sort();
  const work = (path) => path.filter((id) => !isGateway(id)).length;
  const found = [];
  let budget = SEARCH_BUDGET;
  for (const s of sources) {
    let best = [s];
    const walk = (path) => {
      if (--budget < 0) return;
      if (work(path) > work(best) || (work(path) === work(best) && path.length > best.length)) best = [...path];
      for (const w of [...adj.get(path[path.length - 1])].sort()) if (!path.includes(w)) walk([...path, w]);
    };
    walk([s]);
    if (work(best) >= CHAIN) found.push(best);
  }
  return found;
}
