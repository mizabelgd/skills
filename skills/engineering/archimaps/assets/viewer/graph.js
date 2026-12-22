/* Archimaps graph core: the graph questions the map and the CLI both answer (dependents,
   runtime paths, who calls an endpoint and what it triggers). Pure functions over a model,
   no DOM and no Node APIs: the map inlines this file, and scripts/lib/query.mjs loads the
   same file, so an answer in chat always agrees with the map. */
(function (root) {
  'use strict';

  const RUNTIME = ['runtime-call', 'async-message'];
  const RANK = { confirmed: 3, declared: 3, inferred: 2, unverified: 1 };
  const PARAM = /^(\{[^}]*\}|:[\w-]*|<[^>]*>|\[[^\]]*\]|\*+)$/;
  const METHOD = /\b(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+\//i;

  /** "/api/orders/{id}" → ['api', 'orders', ':p'] (parameters of any syntax become ':p'). */
  function segments(p) {
    return String(p || '').split(/[?#]/)[0].split('/').filter(Boolean).map((s) => (PARAM.test(s) ? ':p' : s));
  }

  /** Request paths carried by an HTTP relation's labels ("VITE_API_URL /api/orders" → [['api','orders']]); null when none. */
  function routesOf(r) {
    if (r.kind !== 'runtime-call' || !/HTTP/i.test(r.protocol || '')) return null;
    const out = [];
    for (const l of r.labels || []) for (const m of String(l).matchAll(/(?:^|[\s(])(\/[^\s,()]*)/g)) out.push(segments(m[1]));
    return out.length ? out : null;
  }

  /** True when route `loc` is a segment prefix of request `req` (parameters match anything). */
  function routePrefix(loc, req) {
    if (loc.length > req.length) return false;
    return loc.every((s, i) => s === req[i] || s === ':p' || req[i] === ':p');
  }
  function routeEqual(a, b) {
    return a.length === b.length && routePrefix(a, b);
  }
  /** HTTP method named in a relation's labels ("POST /api/orders"), or null when none is recorded. */
  function methodOf(r) {
    for (const l of r.labels || []) {
      const m = String(l).match(METHOD);
      if (m) return m[1].toUpperCase();
    }
    return null;
  }

  function best(list) {
    for (const c of ['confirmed', 'declared', 'inferred', 'unverified']) if (list.includes(c)) return c;
    return list[0];
  }
  function worst(list) {
    return list.reduce((a, b) => ((RANK[b] || 0) < (RANK[a] || 0) ? b : a), list[0]);
  }

  function createGraph(model) {
    const comps = new Map(model.components.map((c) => [c.id, c]));
    const relById = new Map(model.relations.map((r) => [r.id, r]));
    const childrenOf = new Map();
    for (const c of model.components) if (c.parent) (childrenOf.get(c.parent) || childrenOf.set(c.parent, []).get(c.parent)).push(c.id);
    const firstRoot = model.project && model.project.roots && model.project.roots[0] ? model.project.roots[0].id : undefined;

    function descendants(id) {
      const out = new Set([id]);
      const stack = [id];
      while (stack.length) for (const k of childrenOf.get(stack.pop()) || []) if (!out.has(k)) { out.add(k); stack.push(k); }
      return out;
    }
    /** Lift a node to its architectural unit (modules fold into their application). */
    function lift(id) {
      let c = comps.get(id);
      while (c && c.kind === 'module' && c.parent && comps.get(c.parent)) c = comps.get(c.parent);
      return c ? c.id : id;
    }
    const kindFilter = (kinds) => (!kinds || kinds.includes('all') ? null : kinds);

    /**
     * Walk relations away from `id` (out) or towards it (in), recording the hop each item was reached through.
     * With `dataDirection`, async messages are followed along the data (producer → topic → consumer), so the
     * dependents of a publisher are its downstream consumers; runtime calls keep caller → callee.
     */
    function neighbours(id, direction, { kinds, depth = 1, dataDirection = false } = {}) {
      const filter = kindFilter(kinds);
      const start = descendants(id);
      const seen = new Set(start);
      const result = [];
      let frontier = [...start];
      for (let d = 1; d <= depth && frontier.length; d++) {
        const front = new Set(frontier);
        const next = [];
        for (const r of model.relations) {
          if (filter && !filter.includes(r.kind)) continue;
          const dir = dataDirection && r.kind === 'async-message' ? (direction === 'in' ? 'out' : 'in') : direction;
          const here = dir === 'in' ? r.to : r.from;
          const there = dir === 'in' ? r.from : r.to;
          if (!front.has(here) || start.has(there)) continue; // internal edge, or a cycle back to the subject
          result.push({ depth: d, relation: r, other: comps.get(there), otherTop: comps.get(lift(there)), via: d > 1 ? comps.get(lift(here)) : undefined });
          if (!seen.has(there)) { seen.add(there); next.push(there); }
        }
        frontier = next;
      }
      return result;
    }

    /**
     * Runtime paths from A to B (component ids), shortest first. Each hop is evidenced on its own; the chain is
     * reachability built from them. Through a gateway, the request path that reached it must match the route
     * the gateway forwards (`/api/orders` never continues on the `/api/payments` route).
     */
    function paths(fromId, toId, { kinds = RUNTIME, max = 3, maxHops = 8 } = {}) {
      const filter = kindFilter(kinds);
      const targets = descendants(toId);
      const found = [];
      const expansions = new Map();
      const queue = [...descendants(fromId)].map((n) => ({ node: n, rels: [], visited: new Set([n]), carried: null, unchecked: [] }));
      let steps = 0;
      while (queue.length && found.length < max && steps++ < 50000) {
        const s = queue.shift();
        if (s.rels.length && targets.has(s.node)) { found.push(s); continue; }
        if (s.rels.length >= maxHops) continue;
        const key = `${s.node}|${(s.carried || []).map((x) => x.join('/')).join(',')}`;
        const n = (expansions.get(key) || 0) + 1;
        if (n > max) continue;
        expansions.set(key, n);
        const here = comps.get(s.node);
        for (const r of model.relations) {
          if (r.from !== s.node || (filter && !filter.includes(r.kind)) || s.visited.has(r.to)) continue;
          const routes = routesOf(r);
          let carried = s.carried;
          const unchecked = [...s.unchecked];
          if (here && here.kind === 'gateway' && s.rels.length && r.kind === 'runtime-call') {
            if (carried && routes) {
              carried = carried.filter((req) => routes.some((loc) => routePrefix(loc, req)));
              if (!carried.length) continue; // the request that reached this gateway is not forwarded on this route
            } else unchecked.push(here.name);
          }
          const target = comps.get(r.to);
          const nextCarried = target && target.kind === 'gateway' ? (s.carried && here && here.kind === 'gateway' ? carried : routes) : null;
          queue.push({ node: r.to, rels: [...s.rels, r], visited: new Set([...s.visited, r.to]), carried: nextCarried, unchecked });
        }
      }
      return found.map((s) => ({ relations: s.rels, confidence: worst(s.rels.map((r) => r.confidence)), routeChecked: !s.unchecked.length, uncheckedGateways: [...new Set(s.unchecked)] }));
    }

    // ---------------------------------------------------------------- files and modules
    const owners = model.components
      .filter((c) => c.properties && c.properties.path && (c.kind === 'module' || UNITS.has(c.kind)))
      .map((c) => ({ c, root: c.root || firstRoot, p: c.properties.path }));
    /** The most specific module or unit whose folder holds `file` (root-relative), or null. */
    function ownerOf(rootId, file) {
      let owner = null;
      let len = -1;
      for (const { c, root: rid, p } of owners) {
        if (rid !== (rootId || firstRoot)) continue;
        if (p === '.' || file === p || file.startsWith(p + '/')) {
          const l = p === '.' ? 0 : p.length;
          if (l > len) { owner = c; len = l; }
        }
      }
      return owner;
    }

    // ---------------------------------------------------------------- endpoints
    /** Interfaces of a unit, its modules' included once each. */
    function interfacesOf(unitId) {
      const seen = new Set();
      const out = [];
      for (const id of descendants(unitId)) {
        for (const i of (comps.get(id) || {}).interfaces || []) {
          const k = `${(i.method || i.type || '').toUpperCase()} ${i.path}${i.type === 'action' && i.evidence && i.evidence[0] ? ' ' + i.evidence[0].file : ''}`;
          if (seen.has(k)) continue;
          seen.add(k);
          out.push(i);
        }
      }
      return out;
    }

    /**
     * Who calls an endpoint and what it triggers.
     * Callers: HTTP relations into the unit whose request path equals the endpoint ('exact') or is a prefix of
     * it ('prefix': a base URL or a gateway location), or that record no path ('unknown'). Behind a gateway,
     * the gateway's own callers are matched the same way and must also fit the route the gateway forwards.
     * Effects: the unit's outgoing runtime relations whose code evidence sits in the handler's file ('same-file')
     * or in a module the handler's module imports ('imports'). That attribution comes from file locations and
     * imports, not from a call graph, so effects are always reported as inferred.
     */
    function endpoint(unitId, iface) {
      const unit = comps.get(lift(unitId));
      const want = segments(iface.path);
      const method = (iface.method || '').toUpperCase();
      const mine = descendants(unit.id);
      const methodOk = (r) => { const m = methodOf(r); return !m || !method || m === method; };
      const classify = (r, allowPrefix) => {
        const routes = routesOf(r);
        if (!routes) return 'unknown';
        if (!methodOk(r)) return null;
        if (routes.some((x) => routeEqual(x, want))) return 'exact';
        if (allowPrefix && routes.some((x) => routePrefix(x, want))) return 'prefix';
        return null;
      };
      const callers = [];
      for (const r of model.relations) {
        if (r.kind !== 'runtime-call' || !mine.has(r.to) || mine.has(r.from)) continue;
        if (r.protocol && !/HTTP/i.test(r.protocol)) continue;
        const from = comps.get(lift(r.from));
        if (from && from.kind === 'gateway') {
          const routes = routesOf(r);
          const forwards = !routes ? 'unknown' : routes.some((loc) => routePrefix(loc, want)) ? 'prefix' : null;
          if (!forwards) continue;
          callers.push({ relation: r, caller: from, match: forwards, gateway: true, method: methodOf(r) });
          for (const g of model.relations) {
            if (g.kind !== 'runtime-call' || g.to !== from.id || mine.has(g.from)) continue;
            const m = classify(g, true);
            if (!m) continue;
            // the request must also be one the gateway forwards to this unit
            const gr = routesOf(g);
            if (gr && routes && !gr.some((req) => routes.some((loc) => routePrefix(loc, req)))) continue;
            callers.push({ relation: g, caller: comps.get(lift(g.from)), match: m, via: from, next: r, method: methodOf(g) });
          }
        } else {
          const m = classify(r, true);
          if (m) callers.push({ relation: r, caller: from, match: m, method: methodOf(r) });
        }
      }

      // the handler: the endpoint evidence that sits in the most specific module
      const evs = iface.evidence || [];
      let handler = null;
      let handlerOwner = null;
      let depthBest = -1;
      evs.forEach((e) => {
        const o = ownerOf(e.root, e.file);
        const d = o ? (o.properties.path === '.' ? 0 : o.properties.path.length) : -1;
        if (d >= depthBest) { depthBest = d; handler = e; handlerOwner = o; }
      });
      const effects = [];
      // Known file by file: which files the handler reaches through imports. More precise than whole modules.
      const trace = handler && iface.trace;
      const hops = (trace && trace.hops) || [];
      if (trace) {
        const reached = new Set(trace.files);
        const chain = (to) => {
          const prev = new Map([[handlerOwner && handlerOwner.id, null]]);
          for (const id of prev.keys()) for (const h of hops) if (h.from === id && !prev.has(h.to)) prev.set(h.to, id);
          const out = [];
          for (let id = to; id && prev.has(id) && prev.get(id) !== null; id = prev.get(id)) out.unshift(id);
          return out;
        };
        for (const r of model.relations) {
          if (!RUNTIME.includes(r.kind) || !mine.has(r.from) || mine.has(r.to)) continue;
          const here = (r.evidence || []).filter((e) => (e.root || firstRoot) === (handler.root || firstRoot) && reached.has(e.file));
          const e = here.find((x) => x.file === handler.file) || here[0];
          if (!e) continue;
          const o = ownerOf(e.root, e.file);
          effects.push({ relation: r, target: comps.get(lift(r.to)), owner: o, evidence: e, ...(e.file === handler.file ? { basis: 'same-file', via: [] } : !o || (handlerOwner && o.id === handlerOwner.id) ? { basis: 'same-module', via: [] } : { basis: 'imports', via: chain(o.id) }) });
        }
      } else if (handler) {
        // modules reachable from the handler's module through imports (within the unit, depth ≤ 3)
        const reach = new Map();
        if (handlerOwner && handlerOwner.kind === 'module') {
          reach.set(handlerOwner.id, []);
          let frontier = [handlerOwner.id];
          for (let d = 0; d < 3 && frontier.length; d++) {
            const next = [];
            for (const r of model.relations) {
              if (r.kind !== 'code-dependency' || !frontier.includes(r.from) || reach.has(r.to) || !mine.has(r.to)) continue;
              reach.set(r.to, [...reach.get(r.from), r.to]);
              next.push(r.to);
            }
            frontier = next;
          }
        }
        for (const r of model.relations) {
          if (!RUNTIME.includes(r.kind) || !mine.has(r.from) || mine.has(r.to)) continue;
          let hit = null;
          for (const e of r.evidence || []) {
            if ((e.root || firstRoot) !== (handler.root || firstRoot)) continue;
            if (e.file === handler.file) { hit = { basis: 'same-file', evidence: e, via: [] }; break; }
            const o = ownerOf(e.root, e.file);
            if (hit || !o || !reach.has(o.id)) continue;
            hit = o.id === handlerOwner.id ? { basis: 'same-module', evidence: e, via: [] } : { basis: 'imports', evidence: e, via: reach.get(o.id) };
          }
          if (hit) effects.push({ relation: r, target: comps.get(lift(r.to)), ...hit });
        }
      }
      return { unit, endpoint: iface, method, callers, handler, handlerOwner, hops, effects, attribution: trace ? 'file' : handlerOwner && handlerOwner.kind === 'module' ? 'module' : 'none' };
    }

    return { comps, relById, descendants, lift, neighbours, paths, ownerOf, interfacesOf, endpoint };
  }

  const UNITS = new Set(['application', 'service', 'frontend', 'library', 'function']);
  const api = { createGraph, routesOf, routePrefix, routeEqual, segments, methodOf, best, worst, RUNTIME };
  root.ArchimapsGraph = api;
})(typeof window !== 'undefined' ? window : globalThis);
