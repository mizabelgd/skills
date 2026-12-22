/* Archimaps viewer — renders an Archimaps model (model.json) as four interactive
   perspectives, plus walkthroughs (named flows, runtime paths, endpoint requests) as a
   step list and a sequence diagram. Pure browser JS on top of Cytoscape.js + ELK; no build step.
   The graph questions (paths, dependents, endpoints) come from graph.js, the same code the CLI runs. */
(function () {
  'use strict';

  const M = JSON.parse(document.getElementById('archimaps-data').textContent);
  const SRC = (() => { try { return JSON.parse(document.getElementById('archimaps-source').textContent) || {}; } catch { return {}; } })();
  const I = window.ArchimapsIcons;
  const TR = window.ArchimapsGraph;
  const T = TR.createGraph(M);
  if (window.cytoscapeElk) cytoscape.use(window.cytoscapeElk);
  M.flows = M.flows || [];

  // ------------------------------------------------------------------ model index
  const comps = new Map(M.components.map((c) => [c.id, c]));
  const rels = M.relations;
  const relById = new Map(rels.map((r) => [r.id, r]));
  const children = new Map();
  for (const c of M.components) if (c.parent) (children.get(c.parent) || children.set(c.parent, []).get(c.parent)).push(c.id);
  const runs = new Map(); // container -> unit it runs
  for (const r of rels) if (r.kind === 'deployment' && (r.labels || []).some((l) => /^(runs|packages|runs handler)$/.test(l)) && !runs.has(r.from)) runs.set(r.from, r.to);
  const UNIT_KINDS = new Set(['application', 'service', 'frontend', 'library', 'function']);
  const RUNTIME = new Set(TR.RUNTIME);
  const ROOTS = M.project.roots || [];
  const MULTI_ROOT = ROOTS.length > 1;
  const descendants = (id) => T.descendants(id);
  const ancestors = (id) => {
    const out = [];
    let c = comps.get(id);
    while (c && c.parent && comps.get(c.parent)) { out.push(c.parent); c = comps.get(c.parent); }
    return out;
  };

  const CONF = ['confirmed', 'inferred', 'unverified', 'declared'];
  const REL_LABEL = { 'runtime-call': 'Runtime call', 'async-message': 'Async message', 'code-dependency': 'Code dependency', deployment: 'Deployment', config: 'Configuration' };
  const REL_ORDER = ['runtime-call', 'async-message', 'config', 'deployment', 'code-dependency'];

  const VIEWS = {
    system: {
      title: 'System Map',
      desc: 'The parts of this repository and the systems at its border, read left to right from callers to what they call. A single application shows its modules, the imports between them and which module talks to each store or API; double-click a unit to open its Service Map.',
      kinds: ['repo', 'application', 'service', 'frontend', 'gateway', 'function', 'job', 'database', 'cache', 'queue', 'topic', 'storage', 'external-api', 'unknown'],
      relKinds: ['runtime-call', 'async-message'], dir: 'RIGHT', lift: true,
    },
    service: {
      title: 'Service Map',
      desc: 'Inside each unit: business areas or folders, and the imports between them (not runtime calls); the number on a line counts them. Select one for its rules, key files and what to be careful with. Double-click a module to open the modules inside it.',
      kinds: ['repo', 'application', 'service', 'frontend', 'library', 'function', 'module', 'area'],
      relKinds: ['code-dependency'], dir: 'DOWN',
    },
    dataflow: {
      title: 'Data Flow',
      desc: 'Pick a use case, a flow or a request to follow it as a sequence, step by step, with its code.',
      kinds: ['application', 'service', 'frontend', 'gateway', 'function', 'job', 'database', 'cache', 'queue', 'topic', 'storage', 'external-api', 'container', 'unknown'],
      relKinds: ['runtime-call', 'async-message'], dir: 'RIGHT', lift: true, onlyConnected: true, animated: true,
    },
    infra: {
      title: 'Infrastructure Map',
      desc: 'Environments, containers, managed resources and delivery pipelines; what runs where, what starts after what, and what is configured to reach what. Select a unit or container for the environment variables its code reads.',
      kinds: ['repo', 'environment', 'cluster', 'container', 'function', 'job', 'gateway', 'database', 'cache', 'queue', 'topic', 'storage', 'pipeline', 'application', 'service', 'frontend'],
      relKinds: ['deployment', 'config', 'runtime-call', 'async-message'], dir: 'DOWN', infra: true,
    },
  };
  const RUNTIME_VIEW = (v) => v === 'system' || v === 'dataflow';

  // ------------------------------------------------------------------ state
  const store = (() => { try { return window.localStorage; } catch { return null; } })();
  const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  // light / dark; the original theme names stay valid so old links and stored choices keep working
  const THEME_ALIAS = { light: 'light', dark: 'dark', parchment: 'light', lamplight: 'dark' };
  function normTheme(t) { return (t && THEME_ALIAS[t]) || null; }
  const darkQuery = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  function systemTheme() { return darkQuery && darkQuery.matches ? 'dark' : 'light'; }

  // Editors that open `file:line` from a link. The map knows where the code is only when it is opened
  // from disk: index.html sits in <project>/.archimaps/ and the model stores roots relative to <project>.
  const EDITORS = {
    vscode: { label: 'VS Code', href: (p, l) => `vscode://file${p.startsWith('/') ? '' : '/'}${encodeURI(p)}:${l}` },
    cursor: { label: 'Cursor', href: (p, l) => `cursor://file${p.startsWith('/') ? '' : '/'}${encodeURI(p)}:${l}` },
    windsurf: { label: 'Windsurf', href: (p, l) => `windsurf://file${p.startsWith('/') ? '' : '/'}${encodeURI(p)}:${l}` },
    zed: { label: 'Zed', href: (p, l) => `zed://file${p.startsWith('/') ? '' : '/'}${encodeURI(p)}:${l}` },
    jetbrains: { label: 'JetBrains IDE', href: (p, l) => `idea://open?file=${encodeURIComponent(p)}&line=${l}` },
    none: { label: 'Nothing (copy the path)', href: null },
  };
  const PROJECT_URL = location.protocol === 'file:' ? new URL('../', location.href) : null;

  const state = {
    view: 'system',
    board: null, // data model drawings in Data Flow: { type: 'entities' } | { type: 'lifecycle', id }
    unfold: null, // System Map and Data Flow: show the modules inside the unit (null = when there is a single one)
    areas: M.components.some((c) => c.kind === 'area'), // Service Map: business areas instead of folders
    expanded: new Set(), // modules whose nested modules are drawn
    guideOpen: false,
    seqPref: true, // flows, use cases and requests open as a sequence diagram; the last choice is kept
    allRequests: false,
    focus: null, // unit drilled into (service view)
    hiddenKindsByView: { system: new Set(['library']), dataflow: new Set(['library']), service: new Set(), infra: new Set() },
    ignoreFilters: false,
    hiddenConf: new Set(),
    hiddenRel: new Set(),
    walk: null, // { kind: flow|path|endpoint, id, title, steps: [{ rel, note }], step, seq, … }
    picking: null, // path: the origin, while the reader picks a destination
    isolate: null, // component whose neighbourhood alone is drawn
    impact: null, // { id, items }
    selected: null,
    theme: normTheme(store && store.getItem('archimaps.theme')) || systemTheme(),
    motion: !reduceMotion && !(store && store.getItem('archimaps.motion') === 'off'),
    labels: false, // relation labels: on hover, on the selected edge and in the panels; the toolbar shows them all
    legendOpen: !(store && store.getItem('archimaps.legend') === 'closed'),
    editor: (store && EDITORS[store.getItem('archimaps.editor')] && store.getItem('archimaps.editor')) || 'vscode',
    riskMarks: !(store && store.getItem('archimaps.riskMarks') === 'off'), // severity marks on the cards
    riskShown: new Set(['critical', 'high', 'medium', 'low']), // severities listed in the risks panel
    riskAccepted: false, // list accepted risks too
    riskPanel: null, // 'list' or a risk id, while the risks panel is open
  };
  let panel = null; // re-renders the open details panel (theme or editor change)

  const HK = () => (state.ignoreFilters ? new Set() : state.hiddenKindsByView[state.view]);
  const HC = () => (state.ignoreFilters ? new Set() : state.hiddenConf);
  const HR = () => (state.ignoreFilters ? new Set() : state.hiddenRel);

  // ------------------------------------------------------------------ helpers
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const cssVar = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  const svgUri = (svg) => 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  const kindLabel = (k) => I.KIND_LABEL[k] || k;
  const bestConf = (list) => CONF.find((c) => list.includes(c)) || list[0];
  const rootOf = (e) => e.root || (ROOTS[0] && ROOTS[0].id);
  const evLoc = (e) => `${MULTI_ROOT && e.root ? e.root + '/' : ''}${e.file}:${e.line}`;
  const nameOf = (id) => (comps.get(id) || {}).name || id;
  const icon = (kind, size, cls) => I.iconSvg(kind || 'unknown', colors.icon, size).replace('<svg ', `<svg class="${cls || 'ri'}" `);
  const ui = (name, size) => I.uiSvg(name, size || 16);
  const trunc = (s, n) => (String(s).length > n ? String(s).slice(0, n - 1) + '…' : String(s));

  let colors = {};
  function readColors() {
    colors = {
      bg: cssVar('--bg'), surface: cssVar('--surface'), surface2: cssVar('--surface-2'), surface3: cssVar('--surface-3'),
      border: cssVar('--border'), borderStrong: cssVar('--border-strong'), card: cssVar('--card'), cardBorder: cssVar('--card-border'),
      text: cssVar('--text'), text2: cssVar('--text-2'), text3: cssVar('--text-3'),
      accent: cssVar('--accent'), warn: cssVar('--warn'), onWarn: cssVar('--on-warn') || '#fff', onAccent: cssVar('--on-accent') || '#fff',
      rel: { 'runtime-call': cssVar('--rel-call'), 'async-message': cssVar('--rel-async'), 'code-dependency': cssVar('--rel-dep'), deployment: cssVar('--rel-deploy'), config: cssVar('--rel-config') },
      sev: { critical: cssVar('--sev-critical'), high: cssVar('--sev-high'), medium: cssVar('--sev-medium'), low: cssVar('--sev-low') }, onSev: cssVar('--on-sev') || '#fff',
      fam: { compute: cssVar('--fam-compute'), edge: cssVar('--fam-edge'), data: cssVar('--fam-data'), messaging: cssVar('--fam-messaging'), infra: cssVar('--fam-infra') },
    };
    colors.icon = { ink: colors.text, ink2: colors.text2, ink3: colors.text3, accent: colors.accent, accent2: colors.warn, fam: colors.fam, tileOpacity: parseFloat(cssVar('--tile-opacity')) || 0.12 };
  }
  const REL_COLOR = () => colors.rel;

  // The node caption is drawn inside an SVG image, which cannot see page fonts: embed Geist Mono there.
  const captionFontCss = (() => {
    const css = [...document.querySelectorAll('style')].map((s) => s.textContent).join('\n');
    const m = css.match(/@font-face\{font-family:'Geist Mono';[^}]*font-weight:500;[^}]*\}/);
    return m ? m[0] : '';
  })();

  // Names are left-aligned next to the icon tile: Cytoscape centres labels, so shift each by its measured width.
  const measureCtx = document.createElement('canvas').getContext('2d');
  const labelWidth = new Map();
  function textWidth(label) {
    if (!labelWidth.has(label)) { measureCtx.font = '500 14px Geist, system-ui, sans-serif'; labelWidth.set(label, measureCtx.measureText(label).width); }
    return labelWidth.get(label);
  }
  // cards grow with their name and kind caption, on an 8px grid, up to a cap (longer names are ellipsised)
  function captionWidth(caption) {
    measureCtx.font = `500 ${I.CAPTION_PX}px "Geist Mono", ui-monospace, Menlo, monospace`;
    const s = String(caption || '').toUpperCase();
    return measureCtx.measureText(s).width + s.length * 0.6;
  }
  function cardWidth(name, base, caption) {
    const content = Math.max(textWidth(name || ''), captionWidth(caption));
    return Math.max(base, Math.min(296, Math.ceil((56 + content + 26) / 8) * 8));
  }
  function nameOffset(ele) {
    const w = ele.data('w');
    const tw = Math.min(textWidth(ele.data('label') || ''), w - 72);
    return 56 + tw / 2 - w / 2;
  }

  // ------------------------------------------------------------------ swatches (legend, filters, panel)
  const DASH = { inferred: '5 3', unverified: '1.5 3' };
  function lineSwatch(kind, conf, w = 30) {
    const col = kind ? REL_COLOR()[kind] || colors.text2 : colors.text2;
    const dash = DASH[conf] || '';
    return `<svg viewBox="0 0 ${w} 8" width="${w}" height="8" class="line-swatch"><path d="M1 4H${w - 1}" stroke="${col}" stroke-width="2" ${dash ? `stroke-dasharray="${dash}"` : ''} stroke-linecap="round"/></svg>`;
  }
  /** A relation kind as drawn: its colour and its arrowhead. */
  function arrowSwatch(kind, { w = 34, conf = 'confirmed', opacity = 1, color } = {}) {
    const col = color || REL_COLOR()[kind] || colors.text2;
    const dash = DASH[conf] || '';
    const x = w - 2;
    const heads = {
      'runtime-call': `<path d="M${x - 7} 1.5L${x} 5L${x - 7} 8.5Z" fill="${col}"/>`,
      'async-message': `<path d="M${x - 6} 1L${x} 5L${x - 6} 9" fill="none" stroke="${col}" stroke-width="1.8" stroke-linejoin="round"/>`,
      'code-dependency': `<path d="M${x - 7} 2L${x} 5L${x - 7} 8L${x - 5} 5Z" fill="${col}"/>`,
      deployment: `<rect x="${x - 5}" y="2.5" width="5" height="5" fill="${col}"/>`,
      config: `<circle cx="${x - 2.5}" cy="5" r="2.6" fill="${col}"/>`,
    };
    return `<svg viewBox="0 0 ${w} 10" width="${w}" height="10" class="arrow-swatch" opacity="${opacity}"><path d="M1 5H${x - 5}" stroke="${col}" stroke-width="1.8" ${dash ? `stroke-dasharray="${dash}"` : ''} stroke-linecap="round"/>${heads[kind] || heads['runtime-call']}</svg>`;
  }
  function boxSwatch(conf) {
    const st = { inferred: 'stroke-dasharray="4 2.5"', unverified: 'stroke-dasharray="1.2 2.4"', declared: '' }[conf] || '';
    const extra = conf === 'declared' ? `<rect x="3.5" y="3.5" width="21" height="9" rx="2" fill="none" stroke="${colors.rel.deployment}"/>` : '';
    return `<svg viewBox="0 0 28 16" width="28" height="16" class="box-swatch"><rect x="1" y="1" width="26" height="14" rx="3.5" fill="${colors.surface}" stroke="${conf === 'declared' ? colors.rel.deployment : colors.text2}" stroke-width="1.2" ${st}/>${extra}</svg>`;
  }

  // ------------------------------------------------------------------ element building
  const NODE_W = 196;
  const NODE_H = 60;
  const MOD_W = 184;
  const LAYER_SHORT = { interface: 'API', domain: 'Domain', infrastructure: 'Infra', presentation: 'UI', support: 'Support' };

  // Role tiers: each view reads in one direction and every kind sits in a fixed band of it
  // (callers → entry → logic → messaging → data / outside). Inside a band ELK may use several
  // layers, so calls between services read left to right along the call chain.
  const TIERS = {
    system: { frontend: 0, gateway: 1, application: 2, service: 2, function: 2, job: 2, library: 2, unknown: 2, queue: 3, topic: 3, database: 4, cache: 4, storage: 4, 'external-api': 4 },
    infra: { pipeline: 0, gateway: 1, frontend: 2, application: 2, service: 2, container: 2, function: 2, job: 2, queue: 3, topic: 3, database: 3, cache: 3, storage: 3 },
    service: { application: 0, service: 0, frontend: 0, function: 0, library: 6 },
  };
  TIERS.dataflow = TIERS.system;
  const LAYER_TIER = { presentation: 1, interface: 2, domain: 3, infrastructure: 4, support: 5 };
  const KIND_ORDER = ['frontend', 'gateway', 'application', 'service', 'function', 'job', 'module', 'library', 'queue', 'topic', 'database', 'cache', 'storage', 'external-api', 'container', 'cluster', 'pipeline', 'environment', 'repo', 'unknown'];
  function tierOf(viewKey, c) {
    if (c.kind === 'module') return LAYER_TIER[c.layer] || 3;
    const t = TIERS[viewKey] && TIERS[viewKey][c.kind];
    return t == null ? 2 : t;
  }

  const runBy = new Map(); // unit -> container/function that runs it
  for (const [ctr, unit] of runs) if (!runBy.has(unit)) runBy.set(unit, ctr);
  function lift(id, view) {
    let c = comps.get(id);
    if (!c) return id;
    if (view.infra) {
      while (c.kind === 'module' && c.parent && comps.get(c.parent)) c = comps.get(c.parent);
      if (UNIT_KINDS.has(c.kind) && runBy.has(c.id)) return runBy.get(c.id);
      return c.id;
    }
    if (view.lift) {
      while (c.kind === 'module' && c.parent && comps.get(c.parent)) c = comps.get(c.parent);
      if ((c.kind === 'container' || c.kind === 'job') && runs.has(c.id)) c = comps.get(runs.get(c.id)) || c;
    }
    return c.id;
  }
  const liftRuntime = (id) => lift(id, VIEWS.dataflow);

  // How much of a unit is drawn. Modules nest: a nested one stands inside its parent until that is expanded.
  const moduleKids = (id) => (children.get(id) || []).filter((k) => comps.get(k) && comps.get(k).kind === 'module');
  const DEPLOYABLE = M.components.filter((c) => ['application', 'service', 'frontend', 'function'].includes(c.kind));
  const SINGLE = DEPLOYABLE.length === 1 && moduleKids(DEPLOYABLE[0].id).length > 1;
  const canUnfold = DEPLOYABLE.some((c) => moduleKids(c.id).length > 1);
  const unfolded = () => canUnfold && !state.walk && (state.unfold == null ? SINGLE : state.unfold);
  function shownModule(id) {
    let c = comps.get(id);
    while (c.kind === 'module' && comps.get(c.parent) && comps.get(c.parent).kind === 'module' && !(state.view === 'service' && state.expanded.has(c.parent))) c = comps.get(c.parent);
    // a parent further up may be collapsed even when this one is expanded
    for (let p = comps.get(c.parent); p && p.kind === 'module'; p = comps.get(p.parent)) if (!state.expanded.has(p.id)) return shownModule(p.id);
    return c.id;
  }
  /** The card that stands for a component in this view, at the current level of detail. */
  function place(id, view) {
    const c = comps.get(id);
    if (c && c.kind === 'module' && (view === VIEWS.service || (view.lift && unfolded()))) return shownModule(id);
    return lift(id, view);
  }
  /** A runtime relation of an unfolded unit starts at the modules whose code proves it. */
  function originsOf(r, view) {
    const c = comps.get(r.from);
    if (view.lift && unfolded() && c && UNIT_KINDS.has(c.kind) && RUNTIME.has(r.kind)) {
      const mods = new Set();
      for (const e of r.evidence || []) { const o = T.ownerOf(e.root, e.file); if (o && o.kind === 'module' && unitOf(o.id) === c.id) mods.add(shownModule(o.id)); }
      if (mods.size) return [...mods];
    }
    return [place(r.from, view)];
  }
  const groupKind = (k) => k === 'environment' || (k === 'repo' && MULTI_ROOT);

  function buildElements(viewKey) {
    if (viewKey === 'dataflow' && state.walk && state.walk.kind === 'usecase') return useCaseElements(state.walk);
    if (viewKey === 'dataflow' && state.board && !state.walk) return boardElements(state.board);
    const base = VIEWS[viewKey];
    const open = base.lift && unfolded();
    const view = open ? { ...base, kinds: [...base.kinds, 'module'], relKinds: viewKey === 'system' ? [...base.relKinds, 'code-dependency'] : base.relKinds } : base;
    const nodes = new Map();
    const edges = new Map();
    const allowKind = (k) => view.kinds.includes(k) && (k !== 'repo' || MULTI_ROOT);
    const visibleComp = (c) => c && !HK().has(c.kind) && !HC().has(c.confidence);

    // candidate nodes
    let candidates = M.components.filter((c) => allowKind(c.kind) && (c.kind !== 'module' || shownModule(c.id) === c.id));
    if (viewKey === 'service') candidates = candidates.filter((c) => c.kind !== (state.areas ? 'module' : 'area'));
    if (viewKey === 'infra') {
      const deployTargets = new Set(rels.filter((r) => r.kind === 'deployment').flatMap((r) => [r.from, r.to]));
      const configEnds = new Set(rels.filter((r) => r.kind === 'config').flatMap((r) => [r.from, r.to]));
      candidates = candidates.filter((c) => {
        if (UNIT_KINDS.has(c.kind)) return c.kind === 'function' || (c.kind !== 'library' && !runBy.has(c.id));
        if (c.kind === 'topic') return c.parent && comps.get(c.parent) && comps.get(c.parent).kind !== 'environment' ? false : !!c.parent;
        if (['database', 'cache', 'queue', 'storage', 'gateway'].includes(c.kind)) return !!c.parent || deployTargets.has(c.id) || configEnds.has(c.id) || (c.properties && c.properties.managed);
        return true;
      });
    }
    if (viewKey === 'service' && state.focus) {
      const keep = new Set([state.focus]);
      for (const r of rels) if (r.kind === 'code-dependency') {
        const fu = unitOf(r.from), tu = unitOf(r.to);
        if (fu === state.focus) keep.add(tu);
        if (tu === state.focus) keep.add(fu);
      }
      candidates = candidates.filter((c) => (c.kind === 'module' || c.kind === 'area' ? unitOf(c.id) === state.focus : keep.has(c.id) || c.kind === 'repo'));
    }
    if (viewKey === 'system' || viewKey === 'dataflow') candidates = candidates.filter((c) => c.kind !== 'library' || rels.some((r) => RUNTIME.has(r.kind) && (r.to === c.id || r.from === c.id)));
    const candIds = new Set(candidates.map((c) => c.id));

    // edges
    for (const r of rels) {
      if (!view.relKinds.includes(r.kind) || HR().has(r.kind) || HC().has(r.confidence)) continue;
      const isArea = [r.from, r.to].some((id) => comps.get(id) && comps.get(id).kind === 'area');
      if (isArea && viewKey !== 'service') continue;
      const t = place(r.to, base);
      for (const f of originsOf(r, base)) {
      if (f === t || f == null) continue;
      const fc = comps.get(f), tc = comps.get(t);
      if (!visibleComp(fc) || !visibleComp(tc)) continue;
      if (viewKey === 'infra' && RUNTIME.has(r.kind) && !['gateway', 'function'].includes(comps.get(r.from) && comps.get(r.from).kind) && !(comps.get(r.from) && comps.get(r.from).kind === 'queue') && !(comps.get(f) && UNIT_KINDS.has(comps.get(f).kind))) continue;
      if (viewKey === 'service' && !(candIds.has(f) && candIds.has(t))) continue;
      const key = `${f}|${t}|${r.kind}`;
      const e = edges.get(key) || { id: 'e' + edges.size + '_' + Math.abs(hash(key)), source: f, target: t, kind: r.kind, mode: r.mode || (r.kind === 'async-message' ? 'async' : 'sync'), confs: [], labels: new Set(), relIds: [], count: 0 };
      e.count += r.count || (r.kind === 'code-dependency' ? 1 : 0);
      e.confs.push(r.confidence);
      (r.labels || []).forEach((l) => e.labels.add(l));
      if (r.protocol && r.kind !== 'code-dependency') e.labels.add(r.protocol);
      e.relIds.push(r.id);
      edges.set(key, e);
      }
    }
    const connected = new Set();
    for (const e of edges.values()) { connected.add(e.source); connected.add(e.target); }

    const addNode = (c) => {
      if (nodes.has(c.id) || !visibleComp(c) || !allowKind(c.kind) && !connected.has(c.id)) return;
      nodes.set(c.id, c);
    };
    for (const c of candidates) if (!view.onlyConnected || connected.has(c.id)) addNode(c);
    for (const id of connected) addNode(comps.get(id));
    // remove edges whose ends got filtered
    for (const [k, e] of edges) if (!nodes.has(e.source) || !nodes.has(e.target)) edges.delete(k);

    // isolate: the component (and what it contains) plus what it is directly related to
    if (state.isolate && !state.ignoreFilters) {
      const iso = place(state.isolate, base);
      if (nodes.has(iso)) {
        const core = new Set([...descendants(iso)].filter((id) => nodes.has(id)));
        const keep = new Set(core);
        for (const [k, e] of edges) {
          if (core.has(e.source) || core.has(e.target)) { keep.add(e.source); keep.add(e.target); } else edges.delete(k);
        }
        for (const id of [...nodes.keys()]) if (!keep.has(id) && !ancestors(iso).includes(id)) nodes.delete(id);
      }
    }

    // display parents: nearest ancestor that is part of the view
    const parentOf = (c) => {
      for (const a of ancestors(c.id)) {
        if (nodes.has(a)) return a;
        const ac = comps.get(a);
        if (ac && allowKind(ac.kind) && groupKind(ac.kind) && visibleComp(ac)) { nodes.set(a, ac); return a; }
      }
      return undefined;
    };
    const parents = new Map();
    for (const c of [...nodes.values()]) parents.set(c.id, parentOf(c));
    for (const c of nodes.values()) if (!parents.has(c.id)) parents.set(c.id, parentOf(c));
    // an edge between a node and its own ancestor is containment, not a relation
    for (const [k, e] of edges) if (ancestorsInView(e.source, parents).includes(e.target) || ancestorsInView(e.target, parents).includes(e.source)) edges.delete(k);
    const hasChildren = new Set([...parents.values()].filter(Boolean));
    // drop empty environment/repo groups
    for (const [id, c] of [...nodes]) if ((c.kind === 'environment' || c.kind === 'repo') && !hasChildren.has(id)) nodes.delete(id);

    // walkthrough: which drawn edges carry which step numbers
    const stepOf = new Map();
    if (state.walk && !state.ignoreFilters) state.walk.steps.forEach((s, i) => (stepOf.get(s.rel) || stepOf.set(s.rel, []).get(s.rel)).push(i + 1));
    const els = [];
    // stable order (groups first, then tier, kind, name): ELK keeps it inside each tier, so maps don't reshuffle
    const ordered = [...nodes.values()].sort((x, y) => (hasChildren.has(y.id) - hasChildren.has(x.id)) || (tierOf(viewKey, x) - tierOf(viewKey, y))
      || (KIND_ORDER.indexOf(x.kind) - KIND_ORDER.indexOf(y.kind)) || String(x.name).localeCompare(String(y.name)));
    // one card width per view (modules have their own), so columns line up
    const tier = (c) => {
      const t = tierOf(viewKey, c);
      if (!open || c.kind === 'module') return t;
      return t <= 1 ? 0 : t === 2 ? 3 : 6 + t; // stores and outside systems come after every layer of the unit
    };
    const caption = (c) => [kindLabel(c.kind), c.layer ? LAYER_SHORT[c.layer] || c.layer : '', c.kind === 'module' && moduleKids(c.id).length ? `${moduleKids(c.id).length} inside` : '', c.kind === 'area' ? `${c.properties.files} files` : ''].filter(Boolean).join(' · ');
    const counted = [...edges.values()].filter((e) => e.kind === 'code-dependency').length <= 60;
    const widthFor = { card: NODE_W, module: MOD_W };
    for (const c of ordered) if (!hasChildren.has(c.id)) { const k = c.kind === 'module' ? 'module' : 'card'; widthFor[k] = Math.max(widthFor[k], cardWidth(c.name, widthFor[k], caption(c))); }
    const walkNodes = new Set();
    const edgeEls = [];
    for (const e of edges.values()) {
      const conf = bestConf(e.confs);
      const nums = e.relIds.flatMap((r) => stepOf.get(r) || []).sort((a, b) => a - b);
      const step = nums.length ? [...new Set(nums)].join(',') : '';
      if (step) { walkNodes.add(e.source); walkNodes.add(e.target); }
      edgeEls.push({
        group: 'edges',
        data: { id: e.id, source: e.source, target: e.target, kind: e.kind, mode: e.mode, conf, label: e.kind === 'code-dependency' ? `${e.count} import${e.count === 1 ? '' : 's'}` : [...e.labels].slice(0, 4).join(' · '), n: String(e.count), weight: Math.min(4, 1.2 + Math.log2(e.count + 1) * 0.45), relIds: e.relIds, step, steps: nums },
        classes: [e.kind === 'code-dependency' && counted ? 'counted' : '', view.animated ? 'flowing' : '', step ? 'flow-step' : '', state.walk && !state.ignoreFilters && !step ? 'flow-other' : ''].join(' '),
      });
    }
    for (const c of ordered) {
      const isGroup = hasChildren.has(c.id);
      const p = parents.get(c.id);
      els.push({
        group: 'nodes',
        data: {
          id: c.id, label: isGroup ? (['environment', 'repo'].includes(c.kind) ? c.name : `${c.name} · ${kindLabel(c.kind)}`).toUpperCase() : c.name, kind: c.kind, conf: c.confidence,
          parent: p && nodes.has(p) ? p : undefined,
          w: isGroup ? NODE_W : widthFor[c.kind === 'module' ? 'module' : 'card'], layer: c.layer || '', caption: caption(c), tier: tier(c),
          entry: !!(c.properties && c.properties.entryPoint), exit: !!(c.properties && c.properties.exitPoint), stale: !!c.stale,
        },
        classes: [isGroup ? 'group' : 'card', c.kind === 'module' ? 'module' : '', `k-${c.kind}`, state.walk && !state.ignoreFilters && !isGroup && !walkNodes.has(c.id) ? 'walk-other' : ''].join(' '),
      });
    }
    // An opened module is a box: imports of the files directly in its folder end at a card of their own, so lines never cross the box.
    const own = new Set();
    for (const e of edgeEls) for (const end of ['source', 'target']) {
      const id = e.data[end];
      if (!hasChildren.has(id) || comps.get(id)?.kind !== 'module') continue;
      e.data[end] = `own:${id}`;
      own.add(id);
    }
    for (const id of own) {
      const c = comps.get(id);
      els.push({ group: 'nodes', data: { id: `own:${id}`, own: id, parent: id, label: `files in ${c.name}/`, kind: 'module', conf: c.confidence, w: widthFor.module, layer: c.layer || '', caption: 'not in a submodule', tier: tier(c) }, classes: 'card module' });
    }
    return els.concat(edgeEls);
  }
  // ------------------------------------------------------------------ drawings that follow the code, not the graph
  const LANE_W = 272;
  function lanesOf(w) {
    const top = (id) => { let c = comps.get(id); while (c && c.kind === 'module' && comps.get(c.parent) && comps.get(c.parent).kind === 'module') c = comps.get(c.parent); return c ? c.id : '?'; };
    const wide = new Set(w.steps.map((s) => top(s.component))).size > 1;
    return (s) => (wide ? top(s.component) : s.component || '?');
  }
  /** A use case as a swimlane: one column per component, one row per step, in the order things happen. */
  function useCaseElements(w) {
    // A lane is a top-level module; nested ones share it, and the panel names the exact one. Steps that all sit in one module keep their own lanes.
    const laneOf = lanesOf(w);
    const lanes = [...new Set(w.steps.map(laneOf))];
    const els = [], x = (i) => i * (LANE_W + 92), y = (i) => i * (NODE_H + 42);
    lanes.forEach((id, i) => {
      const c = comps.get(id) || { name: 'Other files', kind: 'module', confidence: 'confirmed' };
      els.push({ group: 'nodes', data: { id: `lane:${id}`, lane: id, label: `${c.name} · ${kindLabel(c.kind)}`.toUpperCase(), kind: c.kind, conf: 'confirmed', w: LANE_W }, classes: 'group lane' });
      for (const [k, row] of [['a', 0], ['b', w.steps.length - 1]]) els.push({ group: 'nodes', data: { id: `lane:${id}:${k}`, label: '', kind: 'module', conf: 'confirmed', layer: '', parent: `lane:${id}`, w: LANE_W }, position: { x: x(i), y: y(row) }, classes: 'anchor', selectable: false, grabbable: false });
    });
    w.steps.forEach((s, i) => {
      const c = comps.get(s.component), e = s.evidence[0];
      els.push({ group: 'nodes', data: { id: `step:${i}`, stepIndex: i, parent: `lane:${laneOf(s)}`, label: s.title, kind: c ? c.kind : 'module', conf: 'confirmed', w: LANE_W, layer: '', caption: trunc(`${e.file.split('/').pop()}:${e.line}`, 27) }, position: { x: x(lanes.indexOf(laneOf(s))), y: y(i) }, classes: 'card step-card' });
      if (i) els.push({ group: 'edges', data: { id: `next:${i}`, stepIndex: i, source: `step:${i - 1}`, target: `step:${i}`, kind: 'next', mode: 'sync', conf: 'confirmed', label: '', relIds: [] }, classes: 'next' });
    });
    return els;
  }
  const ENTITIES = (() => {
    const out = new Map();
    for (const c of M.components) if (UNIT_KINDS.has(c.kind)) for (const e of c.entities || []) out.set(`${c.id}|${e.name}`, { ...e, unit: c });
    return out;
  })();
  /** One line per pair of entities. In a large model, an entity most others point at (users…) is named on their cards instead of drawing a line from each. */
  function entityLinks() {
    const links = new Map(), incoming = new Map();
    for (const [k, e] of ENTITIES) for (const r of e.references || []) {
      const t = `${e.unit.id}|${r.to}`;
      if (t === k || !ENTITIES.has(t)) continue;
      const id = `${k}->${t}`;
      const l = links.get(id) || links.set(id, { from: k, to: t, fields: [] }).get(id);
      if (r.field && !l.fields.includes(r.field)) l.fields.push(r.field);
      (incoming.get(t) || incoming.set(t, new Set()).get(t)).add(k);
    }
    const hubs = new Set([...incoming].filter(([, s]) => ENTITIES.size > 12 && s.size >= 8).map(([t]) => t));
    return { links, hubs };
  }
  const lifecycleById = new Map((M.lifecycles || []).map((l) => [l.id, l]));
  function boardElements(b) {
    const els = [];
    const card = (id, label, kind, extra) => els.push({ group: 'nodes', data: { id, label, kind, conf: 'confirmed', w: 0, layer: '', ...extra }, classes: 'card' });
    const line = (id, source, target, label, extra) => els.push({ group: 'edges', data: { id, source, target, label, kind: 'link', mode: 'sync', conf: 'confirmed', relIds: [], ...extra } });
    if (b.type === 'entities') {
      const { links, hubs } = entityLinks();
      for (const [k, e] of ENTITIES) {
        const to = [...links.values()].filter((l) => l.from === k && hubs.has(l.to)).map((l) => ENTITIES.get(l.to).name);
        card(`entity:${k}`, e.name, 'entity', { entity: k, caption: [e.style || 'entity', to.length ? `→ ${to.slice(0, 2).join(', ')}${to.length > 2 ? ` +${to.length - 2}` : ''}` : ''].filter(Boolean).join(' · ') });
      }
      const drawn = [...links.values()].filter((l) => !hubs.has(l.to));
      for (const l of drawn) line(`ref:${l.from}->${l.to}`, `entity:${l.from}`, `entity:${l.to}`, trunc(l.fields.join(', '), 34), { entity: l.from, quiet: drawn.length > 14 ? 1 : 0 });
    } else {
      const l = lifecycleById.get(b.id);
      if (l) {
        l.states.forEach((s, i) => card(`state:${s}`, s, 'state', { state: s, caption: i === 0 ? 'initial state' : 'state' }));
        l.transitions.forEach((t, i) => line(`tr:${i}`, `state:${t.from}`, `state:${t.to}`, trunc(t.trigger || '', 34), { transition: i }));
      }
    }
    const w = Math.max(NODE_W, ...els.filter((e) => e.group === 'nodes').map((e) => cardWidth(e.data.label, NODE_W, e.data.caption)));
    for (const e of els) if (e.group === 'nodes') e.data.w = w;
    return els;
  }
  const special = () => state.view === 'dataflow' && ((state.walk && state.walk.kind === 'usecase') || (!state.walk && state.board));

  function ancestorsInView(id, parents) {
    const out = [];
    let p = parents.get(id);
    while (p) { out.push(p); p = parents.get(p); }
    return out;
  }
  function unitOf(id) {
    let c = comps.get(id);
    while (c && (c.kind === 'module' || c.kind === 'area') && c.parent) c = comps.get(c.parent);
    return c ? c.id : id;
  }
  function hash(s) { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return h; }

  // ------------------------------------------------------------------ styles
  const bgCache = new Map();
  function nodeBg(ele) {
    const d = ele.data();
    const key = `${state.theme}|${state.view}|${d.kind}|${d.w}|${d.entry}|${d.exit}|${d.stale}|${d.caption}`;
    if (!bgCache.has(key)) bgCache.set(key, svgUri(I.nodeSvg(d.kind, colors.icon, { width: d.w, height: NODE_H, fontCss: captionFontCss, caption: d.caption || undefined, entry: d.entry && state.view === 'dataflow', exit: d.exit && state.view === 'dataflow', stale: d.stale })));
    return bgCache.get(key);
  }

  const SANS = 'Geist, system-ui, sans-serif';
  const MONO = '"Geist Mono", ui-monospace, Menlo, monospace';
  function styles() {
    const RC = REL_COLOR();
    return [
      { selector: 'node', style: {
        shape: 'round-rectangle', width: 'data(w)', height: NODE_H, 'background-color': colors.card, 'background-image': nodeBg,
        'background-fit': 'none', 'background-width': 'data(w)', 'background-height': NODE_H, 'background-clip': 'node', 'background-image-containment': 'inside',
        'border-width': 1.5, 'border-color': colors.cardBorder, label: 'data(label)', 'font-family': SANS, 'font-size': 14, 'font-weight': 500,
        color: colors.text, 'text-valign': 'center', 'text-halign': 'center', 'text-margin-x': nameOffset, 'text-margin-y': 10, 'text-max-width': (ele) => ele.data('w') - 72, 'text-wrap': 'ellipsis',
        'corner-radius': 10, 'overlay-opacity': 0, 'underlay-color': colors.text, 'underlay-opacity': 0.06, 'underlay-padding': 2, 'underlay-shape': 'round-rectangle', 'underlay-corner-radius': 12,
        'transition-property': 'opacity, border-color, border-width', 'transition-duration': 160,
      } },
      { selector: 'node[conf = "inferred"]', style: { 'border-style': 'dashed', 'border-dash-pattern': [5, 3] } },
      { selector: 'node[conf = "unverified"]', style: { 'border-style': 'dotted', 'border-color': colors.text3, 'background-color': colors.surface2, color: colors.text2, opacity: 0.85 } },
      { selector: 'node[conf = "declared"]', style: { 'border-style': 'double', 'border-width': 3, 'border-color': colors.rel.deployment } },
      { selector: 'node.group', style: {
        shape: 'round-rectangle', 'background-image': 'none', 'background-color': colors.surface2, 'background-opacity': 0.55, 'border-width': 1, 'border-color': colors.borderStrong,
        'border-style': 'solid', label: 'data(label)', 'font-family': MONO, 'font-weight': 500, 'font-size': 11, 'text-transform': 'uppercase', color: colors.text2, 'text-valign': 'top', 'text-halign': 'center',
        'text-margin-x': 0, 'text-margin-y': -8, 'text-max-width': 600, 'text-wrap': 'none', padding: 30, 'corner-radius': 14, 'underlay-opacity': 0,
        'text-background-color': colors.bg, 'text-background-opacity': 1, 'text-background-padding': 4, 'text-background-shape': 'round-rectangle',
      } },
      { selector: 'node.group[kind = "environment"]', style: { 'border-style': 'solid', 'border-color': colors.borderStrong } },
      { selector: 'node.group[conf = "inferred"]', style: { 'border-style': 'dashed' } },
      // Line style carries confidence only (solid / dashed / dotted); the relation kind is the colour and the arrowhead.
      { selector: 'edge', style: {
        width: 2.4, 'curve-style': 'bezier', 'control-point-step-size': 46, 'line-color': (e) => RC[e.data('kind')] || colors.text2, 'target-arrow-color': (e) => RC[e.data('kind')] || colors.text2,
        'target-arrow-shape': 'triangle', 'arrow-scale': 0.95, 'line-cap': 'round', label: 'data(label)', 'font-family': SANS, 'font-size': 11, color: colors.text2,
        'text-opacity': 0, 'text-background-color': colors.bg, 'text-background-opacity': 0.94, 'text-background-padding': 2, 'text-rotation': 'autorotate',
        'overlay-opacity': 0, 'transition-property': 'opacity, width, line-color', 'transition-duration': 160,
      } },
      { selector: 'edge[conf = "inferred"]', style: { 'line-style': 'dashed', 'line-dash-pattern': [6, 4] } },
      { selector: 'edge[conf = "unverified"]', style: { 'line-style': 'dotted', 'line-dash-pattern': [1.5, 4], opacity: 0.7 } },
      { selector: 'edge[conf = "declared"]', style: { 'line-color': colors.rel.deployment, width: 2.8 } },
      { selector: 'edge[mode = "async"]', style: { 'target-arrow-shape': 'chevron', 'arrow-scale': 0.95 } },
      { selector: 'edge[kind = "code-dependency"]', style: { width: 2.1, 'target-arrow-shape': 'vee', 'arrow-scale': 0.9 } },
      { selector: 'edge[kind = "deployment"]', style: { 'target-arrow-shape': 'square', 'arrow-scale': 0.65, width: 2.2 } },
      { selector: 'edge[kind = "config"]', style: { 'target-arrow-shape': 'circle', 'arrow-scale': 0.6, width: 2 } },
      // Data Flow: dashes move along every line, so confidence is told by opacity there
      { selector: 'edge.flowing', style: { 'line-style': 'dashed', 'line-dash-pattern': [9, 6], width: 2.6 } },
      { selector: 'edge.flowing[mode = "async"]', style: { 'line-dash-pattern': [1.5, 7], width: 3 } },
      { selector: 'edge.flowing[conf = "inferred"]', style: { opacity: 0.55 } },
      { selector: 'edge.flowing[conf = "unverified"]', style: { opacity: 0.32 } },
      { selector: 'edge.counted', style: { width: 'data(weight)', label: 'data(n)', 'font-family': MONO, 'font-size': 11, 'text-rotation': 'none', 'text-opacity': 1, 'text-background-padding': 3 } },
      { selector: 'edge[kind = "link"]', style: { 'target-arrow-shape': 'triangle', width: 2, 'text-opacity': 1, 'text-rotation': 'none', 'font-family': MONO } },
      { selector: 'edge[?quiet]', style: { 'text-opacity': 0, width: 1.6 } },
      { selector: 'edge[?quiet].hl', style: { 'text-opacity': 1, width: 2.6 } },
      { selector: 'node.anchor', style: { opacity: 0, 'background-image': 'none', width: LANE_W, height: NODE_H, events: 'no' } },
      { selector: 'node.lane', style: { 'background-opacity': 0.4, 'font-size': 15 } },
      { selector: 'edge.next', style: { 'curve-style': 'round-taxi', 'taxi-direction': 'downward', 'taxi-turn': '50%', 'taxi-radius': 8, 'line-color': colors.warn, 'target-arrow-color': colors.warn, width: 2.6 } },
      { selector: 'edge.labels-on, edge.show-label', style: { 'text-opacity': 1, label: 'data(label)' } },
      { selector: '.faded', style: { opacity: 0.14 } },
      { selector: 'edge.faded', style: { opacity: 0.07 } },
      { selector: 'node.hl', style: { 'border-color': colors.accent, 'border-width': 1.5 } },
      { selector: 'edge.hl', style: { width: 3, 'z-index': 10 } },
      { selector: 'edge.show-label', style: { 'z-index': 40 } },
      { selector: 'node:selected', style: { 'border-color': colors.accent, 'border-width': 1.5, 'underlay-color': colors.accent, 'underlay-opacity': 0.14, 'underlay-padding': 4 } },
      { selector: 'edge:selected', style: { width: 3.6, 'line-color': colors.accent, 'target-arrow-color': colors.accent, 'text-opacity': 1 } },
      { selector: 'node.search-hit', style: { 'border-color': colors.warn, 'border-width': 2 } },
      // walkthrough steps (their numbers are drawn on the overlay, at a size that does not shrink with the zoom)
      { selector: 'edge.flow-step', style: {
        'line-color': colors.warn, 'target-arrow-color': colors.warn, width: 3.2, opacity: 1, 'z-index': 20,
      } },
      { selector: 'edge.flow-current', style: { 'line-color': colors.accent, 'target-arrow-color': colors.accent, width: 4.6, 'z-index': 30 } },
      { selector: 'node.flow-current', style: { 'border-color': colors.accent, 'border-width': 2.5, 'underlay-color': colors.accent, 'underlay-opacity': 0.14, 'underlay-padding': 4 } },
      { selector: 'edge.flow-other', style: { opacity: 0.1 } },
      { selector: 'node.walk-other', style: { opacity: 0.3 } },
      { selector: 'node.picking-origin', style: { 'border-color': colors.accent, 'border-width': 2.5 } },
      { selector: 'node.impact-src', style: { 'border-color': colors.accent, 'border-width': 2.5 } },
      { selector: 'node.impact-1', style: { 'border-color': colors.warn, 'border-width': 2.5, 'underlay-color': colors.warn, 'underlay-opacity': 0.16, 'underlay-padding': 4 } },
      { selector: 'node.impact-2', style: { 'border-color': colors.warn, 'border-width': 1.5, 'border-style': 'dashed', 'border-dash-pattern': [4, 3] } },
      { selector: 'edge.impact-edge', style: { 'line-color': colors.warn, 'target-arrow-color': colors.warn, width: 3, 'z-index': 20, opacity: 1 } },
    ];
  }

  // ------------------------------------------------------------------ cytoscape
  readColors();
  document.documentElement.dataset.theme = state.theme;
  readColors();

  const cy = cytoscape({
    container: $('#cy'),
    elements: [],
    style: styles(),
    minZoom: 0.08,
    maxZoom: 3.5,
    boxSelectionEnabled: false,
    selectionType: 'single',
  });
  window.__archimaps = { cy, model: M, state, graph: T }; // handy for debugging / tests

  const FIT_PAD = 52;
  function layoutOptions(viewKey, n) {
    if (special() && state.walk) return { name: 'preset', fit: false, padding: FIT_PAD };
    const board = special() ? state.board : null;
    const v = board ? { dir: board.type === 'entities' ? 'RIGHT' : 'DOWN' } : VIEWS[viewKey];
    if (!window.ELK || n > 700) return { name: 'cose', animate: false, padding: FIT_PAD, nodeRepulsion: 9000, idealEdgeLength: 120, nodeDimensionsIncludeLabels: true };
    // Shared by the root and by every group: ELK reads placement options from each node's own graph.
    const graph = {
      'elk.algorithm': 'layered', 'elk.direction': v.dir, 'elk.partitioning.activate': !board,
      'elk.edgeRouting': 'ORTHOGONAL',
      'elk.layered.spacing.nodeNodeBetweenLayers': viewKey === 'service' ? 56 : v.dir === 'RIGHT' ? 72 : 80,
      'elk.spacing.nodeNode': 26, 'elk.spacing.componentComponent': 56, 'elk.spacing.edgeNode': 18, 'elk.spacing.edgeEdge': 10,
      'elk.layered.spacing.edgeNodeBetweenLayers': 20, 'elk.layered.spacing.edgeEdgeBetweenLayers': 10,
      // the Service Map is mostly separate units: pack them into a block instead of one long row
      'elk.separateConnectedComponents': viewKey === 'service' || Boolean(board), 'elk.aspectRatio': 1.6,
      'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX',
      'elk.layered.crossingMinimization.strategy': 'LAYER_SWEEP',
      'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
      'elk.layered.mergeEdges': false,
    };
    return {
      name: 'elk', fit: false, padding: FIT_PAD, animate: false, nodeDimensionsIncludeLabels: false,
      // ELK's own edge routes, drawn as rounded orthogonal segments: lines go around cards, not through them
      useElkEdgeGeometry: true, elkEdgeRadius: 8,
      // Each node's tier becomes an ELK partition: partitions are laid out strictly in order.
      // Groups reserve extra room on top (cytoscape draws the box with 30px padding) for their title.
      nodeLayoutOptions: (node) => (node.isParent()
        // (with INCLUDE_CHILDREN a group takes the root's options; ELK refuses model-order options on nested graphs)
        ? { 'elk.partitioning.activate': true, 'elk.partitioning.partition': Math.min(...node.descendants().map((d) => d.data('tier'))), 'elk.padding': '[top=66,left=30,bottom=30,right=30]' }
        : board ? (node.data('caption') === 'initial state' ? { 'elk.layered.layering.layerConstraint': 'FIRST' } : {}) : { 'elk.partitioning.partition': node.data('tier') }),
      // One layout across group boundaries, so edges into and out of a group are routed too.
      elk: { ...graph, 'elk.hierarchyHandling': 'INCLUDE_CHILDREN', 'elk.padding': '[top=58,left=26,bottom=26,right=26]' },
    };
  }

  // Dragging a node invalidates the routes ELK computed for its edges: fall back to curves for those.
  const ROUTE_PROPS = 'curve-style edge-distances source-endpoint target-endpoint segment-weights segment-distances segment-radii radius-type';
  function unroute(edges) {
    edges.forEach((e) => { if (e.scratch('_elkEdgeStyle')) { e.removeStyle(ROUTE_PROPS); e.removeScratch('_elkEdgeStyle'); } });
  }
  cy.on('grab', 'node', (ev) => unroute(ev.target.union(ev.target.descendants()).connectedEdges()));

  let pendingElkFallback = null;
  window.addEventListener('unhandledrejection', (ev) => {
    const msg = String(ev.reason && (ev.reason.message || ev.reason));
    if (pendingElkFallback && /org\.eclipse\.elk/.test(msg)) { ev.preventDefault(); const f = pendingElkFallback; pendingElkFallback = null; f(ev.reason); }
  });

  /** Rebuild and lay out the current view. Resolves once the layout has settled. */
  function render({ keepViewport = false } = {}) {
    const els = buildElements(state.view);
    const vp = keepViewport ? { zoom: cy.zoom(), pan: { ...cy.pan() } } : null;
    cy.startBatch();
    cy.elements().remove();
    cy.add(els);
    cy.endBatch();
    document.querySelectorAll('.views button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.view === state.view)));
    $('#empty').hidden = cy.nodes().length > 0;
    if (!cy.nodes().length) $('#empty-text').textContent = state.view === 'infra' ? 'No containers, orchestration or infrastructure-as-code were found in this repository.' : state.view === 'service' ? 'No units with source code to show.' : 'Nothing to draw for this perspective with the current filters.';
    renderFilters();
    renderFlows();
    renderUseCases();
    renderRequests();
    renderDataList();
    renderDetailSwitch();
    renderCrumbs();
    renderBanner();
    updateMotion();
    return new Promise((resolve) => {
      const done = () => {
        applyLabels();
        if (vp) { cy.zoom(vp.zoom); cy.pan(vp.pan); if (fitted) refit(); } else fitView();
        reapplyModes();
        renderLegend();
        renderSeq();
        drawOrnaments();
        resolve();
      };
      const opts = layoutOptions(state.view, cy.nodes().length);
      const lay = cy.elements().layout(opts);
      lay.one('layoutstop', () => { pendingElkFallback = null; done(); });
      // ELK reports configuration errors asynchronously: fall back to a force layout either way
      const fallback = (err) => {
        console.warn('ELK layout failed, falling back to cose', err);
        const f = cy.layout({ name: 'cose', animate: false, padding: FIT_PAD });
        f.one('layoutstop', done);
        f.run();
      };
      pendingElkFallback = fallback;
      try { lay.run(); } catch (err) { pendingElkFallback = null; fallback(err); }
    });
  }
  // While the reader has not zoomed or panned by hand, the map stays fitted when the canvas changes size
  // (a panel opening, the legend wrapping, the window resizing).
  let fitted = null; // what the last fit framed: null (nothing), 'all', or a collection
  function fitView(eles) {
    const target = eles && eles.length ? eles : undefined;
    cy.fit(target, FIT_PAD);
    if (cy.zoom() > 1.25) { cy.zoom(1.25); cy.center(target); }
    fitted = target || 'all';
  }
  cy.on('scrollzoom dragpan pinchzoom', () => { fitted = null; });
  function refit() {
    if (!fitted || !cy.nodes().length) return;
    if (fitted === 'all') fitView();
    else { const live = fitted.filter((e) => e.inside()); if (live.length) fitView(live); else fitView(); }
    frameSelection();
  }
  // A whole map fitted too small to read while a component is selected: frame it and its neighbours.
  function frameSelection() {
    if (fitted !== 'all' || cy.zoom() >= 0.6 || !state.selected || state.walk || state.impact) return;
    const ele = cy.getElementById(liftHere(state.selected));
    if (!ele.length || !ele.isNode()) return;
    fitView(ele.closedNeighborhood().filter((e) => e.visible()));
  }
  /** After a layout or a panel resize: selection, walkthrough step, impact. */
  function reapplyModes() {
    clearHighlight();
    if (state.impact) return applyImpact();
    if (state.walk) markStep(false);
    if (state.picking) cy.getElementById(liftHere(state.picking)).addClass('picking-origin');
    if (state.selected && cy.getElementById(state.selected).length && !state.walk) {
      const ele = cy.getElementById(state.selected);
      ele.select();
      highlight(ele);
    }
  }
  const liftHere = (id) => place(id, VIEWS[state.view]);

  // Cytoscape cannot keep labels from colliding, so they stay off unless asked for: hover shows one at a time
  function labelsOn() { return state.labels; }
  function applyLabels() {
    cy.edges().toggleClass('labels-on', labelsOn());
    $('#labels').setAttribute('aria-pressed', String(labelsOn()));
  }

  // ------------------------------------------------------------------ overlay: crop marks on the selection, dot grid in step with the map
  const orn = $('#ornaments');
  const octx = orn.getContext('2d');
  const areaEl = $('#canvas-area');
  function drawOrnaments() {
    const dpr = window.devicePixelRatio || 1;
    const W = areaEl.clientWidth, H = areaEl.clientHeight;
    if (orn.width !== W * dpr || orn.height !== H * dpr) { orn.width = W * dpr; orn.height = H * dpr; orn.style.width = W + 'px'; orn.style.height = H + 'px'; }
    octx.setTransform(dpr, 0, 0, dpr, 0, 0);
    octx.clearRect(0, 0, W, H);
    // the dot grid pans and zooms with the map, as on a drafting table
    const z = cy.zoom(), pan = cy.pan();
    let step = 24 * z;
    while (step < 14) step *= 2;
    while (step > 56) step /= 2;
    areaEl.style.backgroundSize = `${step}px ${step}px`;
    areaEl.style.backgroundPosition = `${pan.x % step}px ${pan.y % step}px`;
    drawStepBadges();
    drawRiskMarks();
    // registration marks around the selected node
    const sel = cy.nodes(':selected');
    if (!sel.length) return;
    const bb = sel.renderedBoundingBox({ includeLabels: false, includeOverlays: false, includeUnderlays: false });
    const g = 7, L = Math.max(8, Math.min(14, 12 * z));
    const x1 = bb.x1 - g, y1 = bb.y1 - g, x2 = bb.x2 + g, y2 = bb.y2 + g;
    octx.strokeStyle = colors.accent;
    octx.lineWidth = 1.5;
    octx.lineCap = 'round';
    octx.beginPath();
    octx.moveTo(x1, y1 + L); octx.lineTo(x1, y1); octx.lineTo(x1 + L, y1);
    octx.moveTo(x2 - L, y1); octx.lineTo(x2, y1); octx.lineTo(x2, y1 + L);
    octx.moveTo(x2, y2 - L); octx.lineTo(x2, y2); octx.lineTo(x2 - L, y2);
    octx.moveTo(x1 + L, y2); octx.lineTo(x1, y2); octx.lineTo(x1, y2 - L);
    octx.stroke();
  }
  /** Step numbers next to where each walkthrough step leaves its source, at a constant screen size. */
  function drawStepBadges() {
    if (!state.walk || state.walk.seq) return;
    octx.font = '500 11px "Geist Mono", ui-monospace, monospace';
    octx.textBaseline = 'middle';
    octx.textAlign = 'center';
    if (state.walk.kind === 'usecase') cy.nodes('.step-card').forEach((nd) => {
      const bb = nd.renderedBoundingBox({ includeLabels: false, includeOverlays: false, includeUnderlays: false });
      const cur = nd.hasClass('flow-current'), text = String(nd.data('stepIndex') + 1), w = Math.max(18, octx.measureText(text).width + 10);
      octx.fillStyle = cur ? colors.accent : colors.warn;
      octx.beginPath();
      if (octx.roundRect) octx.roundRect(bb.x1 - 8, bb.y1 - 8, w, 18, 5); else octx.rect(bb.x1 - 8, bb.y1 - 8, w, 18);
      octx.fill();
      octx.fillStyle = cur ? colors.onAccent : colors.onWarn;
      octx.fillText(text, bb.x1 - 8 + w / 2, bb.y1 + 1.5);
    });
    cy.edges('.flow-step').forEach((e) => {
      const nums = e.data('steps') || [];
      if (!nums.length || !e.visible()) return;
      const a = e.renderedSourceEndpoint();
      let b = e.renderedTargetEndpoint();
      try { const sp = e.renderedSegmentPoints(); if (sp && sp.length) b = sp[0]; } catch { /* not a segmented edge */ }
      const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1;
      const d = Math.min(16, len / 2);
      const x = a.x + (dx / len) * d, y = a.y + (dy / len) * d;
      const text = [...new Set(nums)].join(',');
      const w = Math.max(18, octx.measureText(text).width + 10), h = 18;
      octx.fillStyle = e.hasClass('flow-current') ? colors.accent : colors.warn;
      octx.beginPath();
      if (octx.roundRect) octx.roundRect(x - w / 2, y - h / 2, w, h, 5); else octx.rect(x - w / 2, y - h / 2, w, h);
      octx.fill();
      octx.fillStyle = e.hasClass('flow-current') ? colors.onAccent : colors.onWarn;
      octx.fillText(text, x, y + 0.5);
    });
  }
  cy.on('render viewport resize select unselect', () => requestAnimationFrame(drawOrnaments));
  // the canvas changes size when panels open or the legend wraps: keep cytoscape in step
  if (window.ResizeObserver) new ResizeObserver(() => { cy.resize(); refit(); drawOrnaments(); }).observe($('#cy'));
  window.addEventListener('resize', () => { cy.resize(); drawOrnaments(); });

  // ------------------------------------------------------------------ data-flow animation
  let raf = null;
  let offset = 0;
  let lastT = 0;
  function tick(t) {
    if (t - lastT > 40) {
      offset = (offset - 1.2) % 1000;
      cy.edges('.flowing').style('line-dash-offset', offset);
      lastT = t;
    }
    raf = requestAnimationFrame(tick);
  }
  function updateMotion() {
    const on = state.motion && VIEWS[state.view].animated;
    $('#btn-motion').setAttribute('aria-pressed', String(state.motion));
    if (on && !raf) raf = requestAnimationFrame(tick);
    if (!on && raf) { cancelAnimationFrame(raf); raf = null; }
  }

  // ------------------------------------------------------------------ selection & highlight
  function clearHighlight() {
    cy.elements().removeClass('faded hl search-hit picking-origin impact-src impact-1 impact-2 impact-edge');
    if (!state.impact) renderLegend();
  }
  function highlight(ele) {
    clearHighlight();
    if (!ele || !ele.length) return;
    let keep = ele.isNode() ? ele.closedNeighborhood().union(ele.descendants()).union(ele.ancestors()) : ele.connectedNodes().union(ele);
    if (ele.isNode()) keep = keep.union(ele.descendants().connectedEdges()).union(ele.descendants().neighborhood());
    keep = keep.union(keep.nodes().ancestors());
    cy.elements().not(keep).addClass('faded');
    keep.edges().addClass('hl');
    keep.nodes().not(ele).addClass('hl');
  }
  /** After the details panel opens or closes, keep the element being discussed on screen. */
  function ensureVisible(ele) {
    requestAnimationFrame(() => {
      cy.resize();
      if (!ele || !ele.length) return;
      if (fitted) { frameSelection(); return; }
      const bb = ele.renderedBoundingBox();
      if (bb.x1 < 0 || bb.y1 < 0 || bb.x2 > cy.width() || bb.y2 > cy.height()) cy.animate({ center: { eles: ele }, duration: 240 });
    });
  }

  cy.on('tap', 'node', (ev) => {
    const id = ev.target.id();
    if (state.picking) return runPath(state.picking, id);
    const d = ev.target.data();
    if (special()) {
      if (d.stepIndex != null) return setStep(d.stepIndex);
      if (d.lane) { const c = comps.get(d.lane); if (c) showDetails(c); return; }
      if (d.entity) return showEntity(d.entity);
      if (d.state) return showLifecycle(state.board.id, d.state);
      return;
    }
    if (d.own) return showDetails(comps.get(d.own));
    if (state.impact) { state.impact = null; clearHighlight(); }
    select(id, { center: false });
  });
  cy.on('tap', 'edge', (ev) => {
    const e = ev.target;
    if (special()) {
      if (e.data('stepIndex') != null) return setStep(e.data('stepIndex'));
      if (e.data('entity')) return showEntity(e.data('entity'));
      if (e.data('transition') != null) return showLifecycle(state.board.id, null, e.data('transition'));
      return;
    }
    if (state.walk) {
      const i = state.walk.steps.findIndex((s) => e.data('relIds').includes(s.rel));
      if (i >= 0) return setStep(i);
    }
    state.selected = null;
    highlight(e);
    showEdgeDetails(e.data());
  });
  cy.on('tap', (ev) => {
    if (ev.target !== cy) return;
    if (state.picking) return cancelPicking();
    if (state.walk) return; // a walkthrough stays until it is closed
    closeDetails();
  });
  cy.on('dbltap', 'node', (ev) => {
    const c = comps.get(ev.target.id());
    if (!c || state.picking) return;
    if (c.kind === 'module' && moduleKids(c.id).length) return toggleExpanded(c.id);
    if (UNIT_KINDS.has(c.kind) && state.view !== 'service') { state.focus = c.id; switchView('service', c.id); }
    else if (ev.target.isParent()) cy.animate({ fit: { eles: ev.target, padding: 60 }, duration: 350 });
  });
  cy.on('mouseover', 'edge', (ev) => ev.target.addClass('show-label'));
  cy.on('mouseout', 'edge', (ev) => ev.target.removeClass('show-label'));

  function select(id, { center = true } = {}) {
    const c = comps.get(id);
    if (!c) return;
    state.selected = id;
    const ele = cy.getElementById(id);
    showDetails(c);
    cy.resize(); // the panel takes part of the canvas: center on what is left
    if (ele.length) {
      cy.$(':selected').unselect();
      ele.select();
      if (!state.walk) highlight(ele);
      if (center) { fitted = null; cy.animate({ center: { eles: ele }, zoom: Math.max(cy.zoom(), 0.85), duration: 320 }); }
    }
    ensureVisible(ele);
    writeHash();
  }

  // ------------------------------------------------------------------ code: evidence, context, editor links
  function absPath(e) {
    if (!PROJECT_URL) return null;
    const r = ROOTS.find((x) => x.id === rootOf(e)) || ROOTS[0];
    if (!r) return null;
    let p = decodeURIComponent(new URL(String(r.path || '.').replace(/\/*$/, '/') + e.file, PROJECT_URL).pathname);
    if (/^\/[A-Za-z]:\//.test(p)) p = p.slice(1); // Windows: /C:/x → C:/x
    return p;
  }
  function editorHref(e) {
    const ed = EDITORS[state.editor];
    const p = ed && ed.href ? absPath(e) : null;
    return p ? ed.href(p, e.line) : null;
  }
  function codeBlock(e) {
    const ctx = SRC[`${rootOf(e)}/${e.file}:${e.line}`];
    if (!ctx) return e.snippet ? `<code class="ev-snippet">${esc(e.snippet)}</code>` : '';
    return `<pre class="ev-code">${ctx.lines.map((l, i) => {
      const n = ctx.start + i;
      return `<span class="cl${n >= e.line && n <= (e.endLine || e.line) ? ' hit' : ''}"><span class="ln">${n}</span>${esc(l) || ' '}</span>`;
    }).join('')}</pre>`;
  }
  function evLocHtml(e) {
    const loc = evLoc(e);
    const href = editorHref(e);
    return href
      ? `<a class="ev-loc" href="${esc(href)}" title="Open in ${esc(EDITORS[state.editor].label)}">${esc(loc)}${ui('external', 12)}</a>`
      : `<span class="ev-loc" data-copy="${esc(loc)}" title="Copy path">${esc(loc)}</span>`;
  }
  function evidenceList(list, more, { context = 3 } = {}) {
    if (!list || !list.length) return '<p class="d-note">No file evidence. See rationale.</p>';
    return `<ul class="evidence">${list.map((e, i) => `<li>
      <div class="ev-head">${evLocHtml(e)}<button class="ev-copy" data-copy="${esc(evLoc(e))}" title="Copy path">${ui('copy', 13)}</button>${e.extractor ? `<span class="ev-src">${esc(e.extractor.replace(/^scanner:/, ''))}</span>` : ''}</div>
      ${i < context ? codeBlock(e) : e.snippet ? `<code class="ev-snippet">${esc(e.snippet)}</code>` : ''}
      ${e.note ? `<p class="d-note">${esc(e.note)}</p>` : ''}</li>`).join('')}</ul>${more ? `<p class="d-note">+ ${more} more location(s) in model.json</p>` : ''}`;
  }

  // ------------------------------------------------------------------ details panel
  function confBadge(conf) {
    return `<span class="conf ${esc(conf)}">${lineSwatch(null, conf, 20).replace('class="line-swatch"', '')}${esc(conf)}</span>`;
  }
  function relRows(list, dir) {
    return list.map(({ r, other }) => {
      const oc = comps.get(other);
      return `<div class="rel-row" data-goto="${esc(other)}" title="${esc(r.id)}">
        <span class="ri-wrap">${icon(oc ? oc.kind : 'unknown', 22)}</span>
        <span class="rname">${dir === 'in' ? '← ' : '→ '}${esc(oc ? oc.name : other)}<br><span class="rk">${esc(REL_LABEL[r.kind] || r.kind)}${r.protocol ? ' · ' + esc(r.protocol) : ''}${r.labels && r.labels.length ? ' · ' + esc(r.labels.slice(0, 2).join(', ')) : ''}</span></span>
        ${arrowSwatch(r.kind, { w: 26, conf: r.confidence })}
      </div>`;
    }).join('');
  }
  function openPanel(html, render, riskKey) {
    panel = render || null;
    state.riskPanel = riskKey || null;
    state.guideOpen = false;
    $('#details-body').innerHTML = html;
    $('#details').hidden = false;
    $('#details').scrollTop = 0;
  }
  function backToWalk() {
    return state.walk ? `<button class="link-btn back" data-back-walk>${ui('prev', 14)} Back to ${esc(state.walk.title)}</button>` : '';
  }

  function showDetails(c) {
    const mine = descendants(c.id);
    const inbound = [], outbound = [];
    for (const r of rels) {
      const fi = mine.has(r.from), ti = mine.has(r.to);
      if (fi && !ti) outbound.push({ r, other: r.to });
      else if (ti && !fi) inbound.push({ r, other: r.from });
    }
    const order = { 'runtime-call': 0, 'async-message': 1, config: 2, deployment: 3, 'code-dependency': 4 };
    inbound.sort((a, b) => order[a.r.kind] - order[b.r.kind]);
    outbound.sort((a, b) => order[a.r.kind] - order[b.r.kind]);
    const props = Object.entries(c.properties || {}).filter(([k, v]) => v !== undefined && v !== null && v !== '' && !['classification', 'keyFiles', 'destination', 'entryPoint', 'exitPoint', 'entitiesSource', 'members', 'fullStack'].includes(k));
    const kids = (children.get(c.id) || []).map((k) => comps.get(k)).filter(Boolean);
    const deps = c.dependencies || [];
    const unit = comps.get(T.lift(c.id));
    const ifaces = unit && UNIT_KINDS.has(unit.kind) ? T.interfacesOf(unit.id) : c.interfaces || [];
    const hasRuntime = [...inbound, ...outbound].some(({ r }) => RUNTIME.has(r.kind));
    const myRisks = risksOf(c.id);
    const envOf = c.env ? c : runs.has(c.id) ? comps.get(runs.get(c.id)) : null;
    const members = new Set((c.properties && c.properties.members) || []);
    const myUseCases = (M.useCases || []).filter((u) => u.steps.some((s) => mine.has(s.component) || s.evidence.some((e) => members.has(e.file))));
    const html = `
      ${backToWalk()}
      <div class="d-head">
        <div class="d-icon">${I.iconSvg(c.kind, colors.icon, 58)}</div>
        <div>
          <div class="d-kind">${esc(kindLabel(c.kind))}${c.layer ? ' · ' + esc(c.layer) + ' layer' : ''}${c.properties && c.properties.entryPoint ? ' · entry point' : ''}${c.properties && c.properties.exitPoint ? ' · exit point' : ''}</div>
          <h2 class="d-name">${esc(c.name)}</h2>
          ${confBadge(c.confidence)} ${c.origin && c.origin !== 'scanner' ? `<span class="chip">${esc(c.origin)}</span>` : ''} ${c.stale ? '<span class="chip">stale</span>' : ''}
          <div class="d-id mono">${esc(c.id)}</div>
        </div>
      </div>
      <div class="d-actions">
        ${hasRuntime ? `<button class="act" data-path-from="${esc(c.id)}" title="Pick a destination: the runtime path from here to it">${ui('trace')}Find path</button>
        <button class="act" data-impact="${esc(c.id)}" title="What depends on this at runtime (2 hops)">${ui('impact')}Impact</button>` : ''}
        <button class="act" data-isolate="${esc(c.id)}" aria-pressed="${state.isolate === c.id}" title="Draw only this and what it is directly related to (I)">${ui('isolate')}${state.isolate === c.id ? 'Show all' : 'Isolate'}</button>
        ${c.kind === 'module' && moduleKids(c.id).length && state.view === 'service' ? `<button class="act" data-expand="${esc(c.id)}">${ui('graph')}${state.expanded.has(c.id) ? 'Collapse' : `Open ${moduleKids(c.id).length} modules`}</button>` : ''}
        ${UNIT_KINDS.has(c.kind) && state.view !== 'service' ? `<button class="act" data-drill="${esc(c.id)}" title="Modules and imports inside this unit">${ui('graph')}Service Map</button>` : ''}
      </div>
      ${myRisks.length ? `<div class="d-section"><h4>Risks · ${myRisks.filter((r) => !r.accepted).length} open${myRisks.some((r) => r.accepted) ? ` · ${myRisks.filter((r) => r.accepted).length} accepted` : ''}</h4>${myRisks.slice(0, 12).map(riskRow).join('')}${myRisks.length > 12 ? `<button class="link-btn" data-risks>All ${myRisks.length} risks</button>` : ''}</div>` : ''}
      ${c.responsibilities || c.description ? `<div class="d-section"><h4>Responsibilities</h4><p>${esc(c.responsibilities || c.description)}</p></div>` : ''}
      ${c.cautions && c.cautions.length ? `<div class="d-section"><h4>Careful when changing</h4>${claimList(c.cautions, (x) => rich(x.text), 'careful')}</div>` : ''}
      ${(c.calls || []).length ? `<div class="d-section"><h4>Calls to an API · ${c.calls.length}</h4>${callRows(c.calls)}</div>` : ''}
      ${c.rules && c.rules.length ? `<div class="d-section"><h4>Rules that hold here · ${c.rules.length}</h4>${claimList(c.rules, (x) => rich(x.text))}</div>` : ''}
      ${myUseCases.length ? `<div class="d-section"><h4>Use cases through here · ${myUseCases.length}</h4>${myUseCases.map(useCaseRow).join('')}</div>` : ''}
      ${c.properties && c.properties.keyFiles && c.properties.keyFiles.length ? `<div class="d-section"><h4>Key files</h4>${c.properties.keyFiles.map((f) => keyFileRow(c, f)).join('')}</div>` : ''}
      ${members.size ? `<div class="d-section"><h4>Files · ${members.size}</h4>${[...members].slice(0, 12).map((f) => keyFileRow(c, { file: f })).join('')}${members.size > 12 ? `<details class="more"><summary>${members.size - 12} more</summary>${[...members].slice(12).map((f) => keyFileRow(c, { file: f })).join('')}</details>` : ''}</div>` : ''}
      ${c.rationale ? `<div class="d-section"><h4>Why ${esc(c.confidence)}</h4><p class="rationale">${esc(c.rationale)}</p></div>` : ''}
      ${c.properties && c.properties.classification ? `<div class="d-section"><h4>Classification</h4><p class="d-note">${esc(c.properties.classification)}</p></div>` : ''}
      ${c.tech && c.tech.length ? `<div class="d-section"><h4>Technology</h4><div class="chips">${c.tech.map((t) => `<span class="chip">${esc(t)}</span>`).join('')}</div></div>` : ''}
      ${ifaces.length ? `<div class="d-section"><h4>Endpoints · ${ifaces.length}</h4><p class="d-note small">Select one to see it as a sequence: who calls it and what it goes through.</p>${ifaces.slice(0, 80).map((i, n) => `<div class="iface" data-endpoint="${n}" data-unit="${esc(unit.id)}" title="${esc(i.evidence && i.evidence.length ? evLoc(i.evidence[0]) : '')}"><span class="method">${esc(i.method || i.type)}</span><span class="path">${esc(i.path)}</span>${ui('next', 14)}</div>`).join('')}${ifaces.length > 80 ? `<p class="d-note">+ ${ifaces.length - 80} more</p>` : ''}</div>` : ''}
      ${c.entities && c.entities.length ? `<div class="d-section"><h4>Data entities · ${c.entities.length}</h4>${c.properties && c.properties.entitiesSource ? `<p class="d-note">${esc(c.properties.entitiesSource)}</p>` : ''}${c.entities.slice(0, 60).map((e) => `<div class="iface plain" data-copy="${esc(e.evidence && e.evidence[0] ? evLoc(e.evidence[0]) : '')}" title="${esc(e.evidence && e.evidence[0] ? evLoc(e.evidence[0]) : '')}"><span class="method">${esc(e.style || 'entity')}</span><span class="path">${esc(e.name)}${e.references && e.references.length ? ' → ' + esc([...new Set(e.references.map((r) => r.to))].join(', ')) : e.tech ? ' · ' + esc(e.tech) : ''}</span></div>`).join('')}${c.entities.length > 60 ? `<p class="d-note">+ ${c.entities.length - 60} more</p>` : ''}</div>` : ''}
      ${envOf && envOf.env ? `<div class="d-section"><h4>Environment variables · ${envOf.env.length}</h4>${envOf === c ? '' : `<p class="d-note small">Read by ${esc(envOf.name)}, which runs here.</p>`}${envOf.env.map(envRow).join('')}</div>` : ''}
      ${kids.length ? `<div class="d-section"><h4>Contains · ${kids.length}</h4>${kids.slice(0, 40).map((k) => `<div class="rel-row" data-goto="${esc(k.id)}"><span>${icon(k.kind, 22)}</span><span class="rname">${esc(k.name)}<br><span class="rk">${esc(kindLabel(k.kind))}${k.layer ? ' · ' + esc(k.layer) : ''}</span></span></div>`).join('')}</div>` : ''}
      ${outbound.length ? `<div class="d-section"><h4>Depends on · ${outbound.length}</h4>${relRows(outbound, 'out')}</div>` : ''}
      ${inbound.length ? `<div class="d-section"><h4>Used by · ${inbound.length}</h4>${relRows(inbound, 'in')}</div>` : ''}
      <div class="d-section"><h4>Evidence</h4>${evidenceList(c.evidence, c.evidenceMore, { context: 2 })}</div>
      ${deps.length ? `<div class="d-section"><h4>Notable libraries · ${deps.length}</h4>${deps.slice(0, 12).map(depRow).join('')}${deps.length > 12 ? `<details class="more"><summary>${deps.length - 12} more</summary>${deps.slice(12).map(depRow).join('')}</details>` : ''}</div>` : ''}
      ${props.length ? `<div class="d-section"><h4>Properties</h4><dl class="kv">${props.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(Array.isArray(v) ? v.join(', ') : typeof v === 'object' ? JSON.stringify(v) : v)}</dd>`).join('')}</dl></div>` : ''}
    `;
    openPanel(html, () => showDetails(c));
  }
  function keyFileRow(c, f) {
    const e = { root: c.root, file: f.file, line: 1 };
    const href = editorHref(e);
    const link = href ? `<a class="ev-loc block" href="${esc(href)}">${esc(f.file)}${ui('external', 12)}</a>` : `<div class="ev-loc" data-copy="${esc(f.file)}">${esc(f.file)}</div>`;
    const why = [f.importedBy ? `used by ${f.importedBy}` : '', f.entry ? 'entry' : ''].filter(Boolean).join(' · ');
    return `<div class="key-file">${link}${why ? `<span class="rk">${why}</span>` : ''}</div>`;
  }
  /** Analyst prose: escaped, with `code` spans. */
  function rich(s) { return esc(s).replace(/`([^`]+)`/g, '<code>$1</code>'); }
  /** Claims (rules, cautions, guide entries): the sentence first, then where it is written, with the code one click away. */
  function claimList(items, text, cls) {
    return `<ul class="claims ${cls || ''}">${items.map((x) => {
      const e = x.evidence[0];
      const code = e && codeBlock(e);
      const locs = x.evidence.slice(0, 3).map(evLocHtml).join(' ');
      return `<li>${text(x)}${code ? `<details><summary>${locs}<span class="toggle"></span></summary>${code}</details>` : `<div>${locs}</div>`}</li>`;
    }).join('')}</ul>`;
  }
  function useCaseRow(u) {
    return `<div class="org-row" data-usecase="${esc(u.id)}" tabindex="0"><b>${esc(u.name)}</b>${u.trigger ? `<br>${esc(u.trigger)}` : ''}<br><span class="rk">${u.steps.length} steps</span></div>`;
  }
  function envRow(v) {
    return `<div class="env-row"><span class="name">${esc(v.name)}</span>${v.purpose ? `<br>${rich(v.purpose)}` : ''}${v.ifMissing ? `<br><b>If missing:</b> ${rich(v.ifMissing)}` : ''}<br>${v.reads.slice(0, 3).map(evLocHtml).join(' ')}${v.setIn && v.setIn.length ? `<br><span class="d-note small">Set in ${esc(v.setIn.join(', '))}</span>` : ''}</div>`;
  }

  /** Requests the code sends, grouped by the file that sends them. */
  function callRows(calls) {
    const files = new Map();
    for (const x of calls) { const f = x.evidence[0].file; if (!files.has(f)) files.set(f, []); files.get(f).push(x); }
    return [...files.values()].sort((a, b) => b.length - a.length).slice(0, 40).map((list) => `<div class="env-row"><span class="name">${esc(list[0].evidence[0].file)}</span>${list.slice(0, 20).map((x) => `<br><b>${esc(x.method)}</b> ${esc(x.path)}${x.confidence === 'confirmed' ? '' : ' (inferred)'} ${evLocHtml(x.evidence[0])}`).join('')}${list.length > 20 ? `<br>${list.length - 20} more` : ''}</div>`).join('');
  }

  /** How to run, test and ship, as the repository states it. */
  function workflowHtml() {
    const w = M.workflow || {};
    const label = { setup: 'Set up', run: 'Run', test: 'Test', check: 'Check', build: 'Build', data: 'Data', ship: 'Ship', other: 'Other scripts' };
    const line = (name, body) => (body ? `<div class="env-row"><b>${name}</b> ${body}</div>` : '');
    const t = w.tests || {};
    const needs = (w.needs || []).map((n) => `<br><span class="name">${esc(n.name)}${n.version ? ` ${esc(n.version)}` : ''}</span> ${evLocHtml(n.evidence[0])}`).join('');
    // Steps in the order of the document; each alternative under its own name.
    const steps = (list) => {
      let group = null;
      let n = 0;
      return [...list].sort((a, b) => a.evidence[0].file.localeCompare(b.evidence[0].file) ? 0 : Number(Boolean(a.option)) - Number(Boolean(b.option))).map((c) => {
        const key = `${c.evidence[0].file}|${c.option || ''}`;
        const head = key === group ? '' : `<br><i>${esc(c.option || c.evidence[0].file)}</i>`;
        if (key !== group) (group = key), (n = 0);
        return `${head}<br>${++n}. <span class="name">${esc(c.run)}</span>${c.either ? ` (${esc(c.either)})` : ''}${c.missing ? (/^cd\s/.test(c.run) ? ' (this folder is not in the repository)' : ' (no package.json has this script)') : ''} ${evLocHtml(c.evidence[0])}`;
      }).join('');
    };
    const first = steps(w.firstRun || []);
    const ci = (w.ci || []).filter((c) => c.purpose !== 'ship').slice(0, 10).map((c) => `<br><span class="name">${esc(c.run)}</span>${c.dirs && c.dirs.length ? ` in ${esc(c.dirs.join(', '))}` : ''} ${evLocHtml(c.evidence[0])}`).join('');
    return line('Needs', needs) + line('First run', first) + line('Ship, by a pipeline', (w.shipPipelines || []).map((p) => `<br><span class="name">${esc(p.name)}</span> ${evLocHtml(p.evidence[0])}`).join('')) + line('Ship', steps(w.ship || [])) + Object.keys(label).map((p) => line(label[p], (w.commands || []).filter((c) => c.purpose === p).slice(0, 5).map((c) => `<br><span class="name">${esc((c.dir ? `cd ${c.dir} && ` : '') + c.run)}</span> ${evLocHtml(c.evidence[0])}`).join(''))).join('')
      + line('Tests', (t.folders || []).slice(0, 6).map((f) => `<br>${f.files} in ${f.path ? esc(f.path) + '/' : 'files beside the code'}`).join('') + (t.runners || []).map((r) => `<br>${esc(r.name)} ${evLocHtml(r.evidence[0])}`).join(''))
      + line('CI runs', ci)
      + line('Explained in', (w.docs || []).slice(0, 8).map((d) => `<br>${esc(d.title)} ${evLocHtml(d.evidence[0])}`).join(''));
  }

  // ------------------------------------------------------------------ guide: how to read this repository
  function showGuide() {
    if (!state.walk) { cy.$(':selected').unselect(); clearHighlight(); state.selected = null; }
    const g = M.guide || {};
    const units = M.components.filter((c) => UNIT_KINDS.has(c.kind));
    const areas = M.components.filter((c) => c.kind === 'area');
    const row = (c, meta) => `<div class="org-row" data-goto="${esc(c.id)}" tabindex="0"><b>${esc(c.name)}</b> <span class="rk">${esc(meta)}</span>${c.responsibilities ? `<br>${rich(c.responsibilities)}` : ''}</div>`;
    const section = (title, body) => (body ? `<div class="d-section"><h4>${title}</h4>${body}</div>` : '');
    const html = `
      ${backToWalk()}
      <div class="d-head"><div>
        <div class="d-kind">Guide</div>
        <h2 class="d-name">${esc(M.project.name)}</h2>
      </div></div>
      ${g.overview || M.project.description ? `<p class="walk-desc">${rich(g.overview || M.project.description)}</p>` : ''}
      ${M.generator && M.generator.analyst ? '' : '<p class="caveat">Structure only. The semantic pass has not run, so nothing here explains the code yet: ask your agent to generate the Archimaps with the analyst.</p>'}
      ${section('Concepts', g.concepts && claimList(g.concepts, (x) => `<b>${esc(x.name)}</b>${x.definition ? `: ${rich(x.definition)}` : ''}`))}
      ${section('Business areas', areas.map((a) => row(a, `${a.properties.files} files`)).join(''))}
      ${units.map((u) => { const mods = moduleKids(u.id).map((id) => comps.get(id)).sort((a, b) => b.properties.files - a.properties.files); return section(`How ${esc(u.name)} is organised`, row(u, kindLabel(u.kind).toLowerCase()) + mods.map((m) => row(m, `${m.properties.files} files`)).join('')); }).join('')}
      ${section('Follow the code', (M.useCases || []).map(useCaseRow).join(''))}
      ${section('Where to change what', g.changes && claimList(g.changes, (x) => `<b>${esc(x.task)}</b>${x.where ? `: ${rich(x.where)}` : ''}`))}
      ${section('Run, test, ship', workflowHtml())}
      ${section('Decisions', g.decisions && claimList(g.decisions, (x) => `<b>${esc(x.title)}</b>${x.detail ? `: ${rich(x.detail)}` : ''}`))}
      ${section('Read first', g.readFirst && claimList(g.readFirst, (x) => `<b>${esc(x.title)}</b>${x.why ? `: ${rich(x.why)}` : ''}`))}
    `;
    openPanel(html, showGuide);
    state.guideOpen = true;
    writeHash();
    requestAnimationFrame(() => cy.resize());
  }
  $('#btn-guide').addEventListener('click', () => (state.guideOpen ? closeDetails() : showGuide()));

  // ------------------------------------------------------------------ data model: entities and lifecycles
  function focusBoard(eles) {
    clearHighlight();
    if (!eles.length) return;
    const keep = eles.union(eles.nodes().closedNeighborhood()).union(eles.edges().connectedNodes());
    cy.elements().not(keep).addClass('faded');
    keep.edges().addClass('hl');
    eles.nodes().select();
  }
  function showEntity(key) {
    const e = ENTITIES.get(key);
    if (!e) return;
    cy.$(':selected').unselect();
    focusBoard(cy.getElementById(`entity:${key}`));
    const usedBy = [...ENTITIES].filter(([k, x]) => k.startsWith(e.unit.id + '|') && (x.references || []).some((r) => r.to === e.name));
    const refs = (list, label) => list.map(([k, name, field]) => `<div class="org-row" data-entity="${esc(k)}"><b>${esc(name)}</b> <span class="rk">${esc(field || label)}</span></div>`).join('');
    openPanel(`
      <div class="d-head"><div class="d-icon">${I.iconSvg('entity', colors.icon, 58)}</div><div>
        <div class="d-kind">${esc(e.style || 'entity')}${e.tech ? ' · ' + esc(e.tech) : ''}</div>
        <h2 class="d-name">${esc(e.name)}</h2>
        <div class="d-id">declared in ${esc(e.unit.name)}</div></div></div>
      ${(e.references || []).length ? `<div class="d-section"><h4>References · ${e.references.length}</h4>${refs(e.references.map((r) => [`${e.unit.id}|${r.to}`, r.to, r.field]), 'foreign key')}</div>` : ''}
      ${usedBy.length ? `<div class="d-section"><h4>Referenced by · ${usedBy.length}</h4>${refs(usedBy.map(([k, x]) => [k, x.name, x.references.filter((r) => r.to === e.name).map((r) => r.field).filter(Boolean).join(', ')]), 'foreign key')}</div>` : ''}
      <div class="d-section"><h4>Evidence</h4>${evidenceList([...(e.evidence || []), ...(e.references || []).flatMap((r) => r.evidence)], 0, { context: 1 })}</div>`, () => showEntity(key));
    requestAnimationFrame(() => cy.resize());
  }
  function showLifecycle(id, only, transition) {
    const l = lifecycleById.get(id);
    if (!l) return;
    cy.$(':selected').unselect();
    if (only) focusBoard(cy.getElementById(`state:${only}`));
    else if (transition != null) focusBoard(cy.getElementById(`tr:${transition}`));
    else clearHighlight();
    const list = l.transitions.filter((t, i) => (only ? t.from === only || t.to === only : transition == null || i === transition));
    openPanel(`
      <div class="d-head"><div class="d-icon">${I.iconSvg('state', colors.icon, 58)}</div><div>
        <div class="d-kind">Lifecycle${l.entity ? ' · ' + esc(l.entity) : ''}</div>
        <h2 class="d-name">${esc(only || l.name)}</h2></div></div>
      ${l.description && !only ? `<p class="walk-desc">${esc(l.description)}</p>` : ''}
      <div class="d-section"><h4>Transitions · ${list.length}</h4>${claimList(list, (t) => `<b>${esc(t.from)} → ${esc(t.to)}</b>${t.trigger ? `: ${esc(t.trigger)}` : ''}`)}</div>`, () => showLifecycle(id, only, transition));
    requestAnimationFrame(() => cy.resize());
  }
  function depRow(dp) {
    return `<div class="dep-row" title="${esc(dp.evidence ? evLoc(dp.evidence) : '')}"><span>${esc(dp.name)} <span class="dep-cat">${esc(dp.version || '')}</span></span><span class="dep-cat">${esc(dp.tech)} · ${esc(dp.category)}${dp.dev ? ' · dev' : ''}</span></div>`;
  }

  function relationSection(r, { title = true } = {}) {
    return `
      ${title ? `<h4>${esc(nameOf(r.from))} → ${esc(nameOf(r.to))}</h4>` : ''}
      <p class="chips">${confBadge(r.confidence)} <span class="chip">${esc(REL_LABEL[r.kind] || r.kind)}</span>${r.protocol ? `<span class="chip">${esc(r.protocol)}</span>` : ''}${r.count ? `<span class="chip">${r.count} import${r.count === 1 ? '' : 's'}</span>` : ''}${(r.count ? [] : r.labels || []).map((l) => `<span class="chip mono">${esc(l)}</span>`).join('')}</p>
      ${r.dataDescription ? `<p class="data-desc">${esc(r.dataDescription)}</p>` : ''}
      ${r.rationale ? `<p class="rationale">${esc(r.rationale)}</p>` : ''}
      <div class="ev-wrap">${evidenceList(r.evidence, r.evidenceMore)}</div>`;
  }
  function showEdgeDetails(d) {
    const from = comps.get(d.source), to = comps.get(d.target);
    const list = d.relIds.map((id) => relById.get(id)).filter(Boolean);
    const html = `
      ${backToWalk()}
      <div class="d-head"><div>
        <div class="d-kind">${esc(REL_LABEL[d.kind] || d.kind)} · ${esc(d.mode)}</div>
        <h2 class="d-name">${esc(from ? from.name : d.source)} → ${esc(to ? to.name : d.target)}</h2>
        ${confBadge(d.conf)}
      </div></div>
      ${list.map((r) => `<div class="d-section">${relationSection(r)}</div>`).join('')}
    `;
    openPanel(html, () => showEdgeDetails(d));
  }

  function closeDetails() {
    state.selected = null;
    state.guideOpen = false;
    state.riskPanel = null;
    $('#details').hidden = true;
    panel = null;
    cy.$(':selected').unselect();
    clearHighlight();
    if (state.walk || state.impact) { state.impact = null; if (state.walk) return closeWalk(); }
    requestAnimationFrame(() => cy.resize());
    writeHash();
  }
  $('#details-close').addEventListener('click', () => (state.walk ? closeWalk() : closeDetails()));
  $('#details').addEventListener('click', (ev) => {
    const t = ev.target;
    const on = (sel) => t.closest(sel);
    let el;
    if ((el = on('[data-step]'))) return setStep(Number(el.dataset.step));
    if ((el = on('[data-risk]'))) return showRisk(el.dataset.risk);
    if ((el = on('[data-risks]'))) return showRisks();
    if ((el = on('[data-sev]'))) return toggleSeverity(el.dataset.sev);
    if ((el = on('[data-walk-risk]'))) return walkRisk(el.dataset.walkRisk);
    if ((el = on('[data-usecase]'))) return startUseCase(el.dataset.usecase);
    if ((el = on('[data-entity]'))) return showEntity(el.dataset.entity);
    if ((el = on('[data-expand]'))) return toggleExpanded(el.dataset.expand);
    if ((el = on('[data-goto]'))) return goTo(el.dataset.goto);
    if ((el = on('[data-drill]'))) { state.focus = el.dataset.drill; return switchView('service', el.dataset.drill); }
    if ((el = on('[data-path-from]'))) return startPicking(el.dataset.pathFrom);
    if ((el = on('[data-impact]'))) return showImpact(el.dataset.impact);
    if ((el = on('[data-isolate]'))) return toggleIsolate(el.dataset.isolate);
    if ((el = on('[data-endpoint]'))) return walkEndpoint(el.dataset.unit, Number(el.dataset.endpoint));
    if ((el = on('[data-endpoint-info]'))) return showEndpoint(el.dataset.unit, Number(el.dataset.endpointInfo));
    if ((el = on('[data-walk-endpoint]'))) return walkEndpoint(el.dataset.unit, Number(el.dataset.walkEndpoint));
    if ((el = on('[data-back-walk]'))) return showWalk();
    if ((el = on('[data-walk-nav]'))) return setStep(state.walk.step + Number(el.dataset.walkNav));
    if ((el = on('[data-seq]'))) return toggleSeq();
    if ((el = on('[data-alt]'))) return chooseAlternative(Number(el.dataset.alt));
    if ((el = on('[data-reverse]'))) { const [a, b] = el.dataset.reverse.split('|'); return runPath(a, b); }
    if ((el = on('[data-copy]')) && el.dataset.copy && navigator.clipboard) { ev.preventDefault(); navigator.clipboard.writeText(el.dataset.copy).catch(() => {}); flash(el); }
  });
  function flash(el) { el.style.transition = 'background .3s'; el.style.background = 'var(--accent-soft)'; setTimeout(() => (el.style.background = ''), 400); }

  /** Navigate to a component: current view if drawn, otherwise the best view that contains it. */
  function goTo(id) {
    if (cy.getElementById(id).length) return select(id);
    const c = comps.get(id);
    if (!c) return;
    const lifted = liftHere(id);
    if (lifted !== id && cy.getElementById(lifted).length) { select(lifted); return showDetails(c); }
    const order = [state.view, 'system', 'service', 'infra', 'dataflow'];
    for (const v of order) {
      if (VIEWS[v].kinds.includes(c.kind) || (v === 'service' && c.kind === 'module')) {
        state.hiddenKindsByView[v].delete(c.kind);
        if (c.kind === 'module') { state.areas = false; for (const a of ancestors(c.id)) if (comps.get(a).kind === 'module') state.expanded.add(a); }
        if (c.kind === 'area') state.areas = true;
        if (v === 'service') state.focus = c.kind === 'module' || c.kind === 'area' ? unitOf(c.id) : UNIT_KINDS.has(c.kind) ? c.id : null;
        switchView(v, id);
        return;
      }
    }
    showDetails(c);
  }

  // ------------------------------------------------------------------ walkthroughs (flows, paths, endpoint requests)
  function startWalk(walk) {
    state.impact = null;
    state.picking = null;
    state.selected = null;
    const read = ['flow', 'usecase', 'endpoint'].includes(walk.kind);
    state.walk = { step: 0, seq: read ? state.seqPref : Boolean(state.walk && state.walk.kind === walk.kind && state.walk.seq), ...walk };
    if (!hasMap(state.walk)) state.walk.seq = true;
    state.board = null;
    const needView = state.view === 'dataflow' || (state.view === 'system' && !read) ? state.view : read ? 'dataflow' : 'system';
    if (needView !== state.view) { state.view = needView; state.focus = null; }
    cy.$(':selected').unselect();
    showWalk();
    writeHash();
    return render().then(() => {
      if (!state.walk) return;
      showWalk(); // again: whether a step is drawn is known only now
      const eles = walkElements();
      if (eles.length && !state.walk.seq) fitView(eles);
      markStep(false);
    });
  }
  function startUseCase(id) {
    const u = (M.useCases || []).find((x) => x.id === id);
    if (u) return startWalk({ kind: 'usecase', id: u.id, title: u.name, confidence: u.confidence, description: [u.trigger, u.description].filter(Boolean).join('. ').replace(/\.\. /g, '. '), origin: u.origin, steps: u.steps });
  }
  function startFlow(f) {
    return startWalk({ kind: 'flow', id: f.id, title: f.name, confidence: f.confidence, description: f.description, origin: f.origin, steps: f.steps.map((rel) => ({ rel })) });
  }
  function walkElements() {
    if (!state.walk) return cy.collection();
    if (state.walk.kind === 'usecase') return cy.elements();
    const ids = new Set(state.walk.steps.map((s) => s.rel));
    const edges = cy.edges().filter((e) => e.data('relIds').some((r) => ids.has(r)));
    return edges.union(edges.connectedNodes());
  }
  function closeWalk() {
    const refit = state.walk && state.walk.kind === 'usecase';
    state.walk = null;
    $('#details').hidden = true;
    panel = null;
    writeHash();
    render({ keepViewport: !refit });
  }
  function edgesOfStep(i) {
    const s = state.walk && state.walk.steps[i];
    if (s && state.walk.kind === 'usecase') return cy.getElementById(`step:${i}`).union(cy.getElementById(`next:${i}`));
    return s ? cy.edges().filter((e) => e.data('relIds').includes(s.rel)) : cy.collection();
  }
  /** Highlight the current step on the map and in the sequence diagram. */
  function markStep(pan) {
    cy.elements().removeClass('flow-current');
    if (!state.walk) return;
    const e = edgesOfStep(state.walk.step);
    e.addClass('flow-current');
    if (pan && e.length && !state.walk.seq) {
      const eles = e.union(e.connectedNodes());
      const bb = eles.renderedBoundingBox();
      const inside = bb.x1 > 20 && bb.y1 > 20 && bb.x2 < cy.width() - 20 && bb.y2 < cy.height() - 20;
      if (!inside) fitted = null;
      if (!inside) cy.animate({ fit: { eles, padding: 120 }, duration: 320, complete: () => { if (cy.zoom() > 1.3) cy.animate({ zoom: 1.3, center: { eles }, duration: 120 }); } });
    }
    document.querySelectorAll('.seq [data-seq-step]').forEach((g) => g.classList.toggle('current', Number(g.dataset.seqStep) === state.walk.step));
    const row = document.querySelector(`.seq [data-seq-step="${state.walk.step}"]`);
    if (row && state.walk.seq && pan) row.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: reduceMotion ? 'auto' : 'smooth' });
  }
  function setStep(i) {
    if (!state.walk) return;
    const n = state.walk.steps.length;
    state.walk.step = Math.max(0, Math.min(n - 1, i));
    showWalk();
    if (state.walk.seq) renderSeq();
    markStep(true);
    const cur = document.querySelector('.steps .step.current');
    if (cur) cur.scrollIntoView({ block: 'nearest' });
  }
  /** A request that only passes through modules has nothing to light up on the map: it is a sequence only. */
  function hasMap(w) { return w.kind !== 'endpoint' || w.steps.some((s) => s.rel); }
  function toggleSeq() {
    if (!state.walk || !hasMap(state.walk)) return;
    state.walk.seq = !state.walk.seq;
    if (['flow', 'usecase', 'endpoint'].includes(state.walk.kind)) state.seqPref = state.walk.seq;
    renderDetailSwitch();
    showWalk();
    renderSeq();
    renderLegend();
    if (!state.walk.seq) { const eles = walkElements(); if (eles.length) fitView(eles); }
    markStep(true);
    writeHash();
  }

  function stepHtml(s, i) {
    const w = state.walk;
    const current = i === w.step;
    if (w.kind === 'usecase') {
      const c = comps.get(s.component);
      return `<li class="step${current ? ' current' : ''}" data-step="${i}">
        <span class="step-n">${i + 1}</span>
        <div class="step-body">
          <div class="step-title"><span>${esc(s.title)}</span></div>
          <div class="step-meta">${c ? `<button class="link-btn small" data-goto="${esc(c.id)}">${esc(c.name)}</button>${current ? '' : ' · '}` : ''}${current ? '' : `<span class="mono">${esc(evLoc(s.evidence[0]))}</span>`}</div>
          ${s.detail ? `<p class="step-note">${rich(s.detail)}</p>` : ''}
          ${current ? `<div class="ev-wrap">${evidenceList(s.evidence, 0, { context: 3 })}</div>` : ''}
        </div></li>`;
    }
    if (s.title) {
      const a = who(s.from), b = who(s.to);
      return `<li class="step${current ? ' current' : ''}" data-step="${i}">
        <span class="step-n">${i + 1}</span>
        <div class="step-body">
          <div class="step-title">${icon(a.kind, 18, 'si')}<span>${esc(a.name)}</span><span class="arrow">${arrowSwatch('runtime-call', { w: 26, conf: s.conf, color: colors.text2 })}</span>${icon(b.kind, 18, 'si')}<span>${esc(b.name)}</span></div>
          <div class="step-meta"><span class="mono">${esc(s.title)}</span></div>
          ${s.note && current ? `<p class="step-note">${esc(s.note)}</p>` : ''}
          ${current ? `<div class="ev-wrap">${evidenceList(s.evidence, 0, { context: 3 })}</div>` : ''}
        </div></li>`;
    }
    const r = relById.get(s.rel);
    if (!r) return `<li class="step missing${current ? ' current' : ''}" data-step="${i}"><span class="step-n">${i + 1}</span><div class="step-body"><div class="step-title">Missing relation</div><p class="d-note">${esc(s.rel)} is not in the model (validation rejected it, or the code changed).</p></div></li>`;
    const f = comps.get(s.from || liftRuntime(r.from)), t = comps.get(s.to || liftRuntime(r.to));
    const drawn = edgesOfStep(i).length > 0;
    const label = (r.labels || []).filter((l) => !/^(publishes|consumes)$/.test(l))[0];
    return `<li class="step${current ? ' current' : ''}" data-step="${i}">
      <span class="step-n">${i + 1}</span>
      <div class="step-body">
        <div class="step-title">${icon(f && f.kind, 18, 'si')}<span>${esc(f ? f.name : r.from)}</span><span class="arrow">${arrowSwatch(r.kind, { w: 26, conf: s.conf || r.confidence })}</span>${icon(t && t.kind, 18, 'si')}<span>${esc(t ? t.name : r.to)}</span></div>
        <div class="step-meta">${esc(REL_LABEL[r.kind])}${r.protocol ? ' · ' + esc(r.protocol) : ''}${label ? ` · <span class="mono">${esc(label)}</span>` : ''}${r.confidence !== 'confirmed' ? ' · ' + confBadge(r.confidence) : ''}</div>
        ${s.note ? `<p class="step-note">${esc(s.note)}</p>` : ''}
        ${r.dataDescription ? `<p class="data-desc">${esc(r.dataDescription)}</p>` : ''}
        ${current ? `${r.rationale ? `<p class="rationale">${esc(r.rationale)}</p>` : ''}${!drawn && !w.seq ? '<p class="d-note">Not drawn in this perspective with the current filters.</p>' : ''}<div class="ev-wrap">${evidenceList(r.evidence, r.evidenceMore, { context: 2 })}</div>` : ''}
      </div>
    </li>`;
  }
  function showWalk() {
    const w = state.walk;
    if (!w) return;
    const kindTitle = { usecase: 'Use case', flow: 'Flow', path: 'Runtime path', endpoint: 'Request', risk: 'Risk' }[w.kind];
    const alts = w.alternatives && w.alternatives.length > 1
      ? `<div class="alt-tabs">${w.alternatives.map((a, i) => `<button data-alt="${i}" aria-pressed="${i === w.alt}">Path ${i + 1} · ${a.relations.length} hop${a.relations.length > 1 ? 's' : ''}</button>`).join('')}</div>` : '';
    const html = `
      <div class="d-head"><div>
        <div class="d-kind">${esc(kindTitle)}${w.origin === 'analyst' ? ' · written by the analyst' : ''}</div>
        <h2 class="d-name">${esc(w.title)}</h2>
        ${w.confidence ? confBadge(w.confidence) : ''}
      </div></div>
      ${w.description ? `<p class="walk-desc">${esc(w.description)}</p>` : ''}
      ${(w.caveats || []).map((c) => `<p class="caveat">${esc(c)}</p>`).join('')}
      ${alts}
      <div class="walk-bar">
        <span class="d-note small">${w.kind === 'usecase' ? 'In the order the code runs' : w.kind === 'endpoint' ? 'Who takes part' : 'Step by step'}</span>
        <div class="walk-nav">
          <button class="icon-btn" data-walk-nav="-1" title="Previous step (←)" ${w.step <= 0 ? 'disabled' : ''}>${ui('prev')}</button>
          <span class="mono">${w.step + 1} / ${w.steps.length}</span>
          <button class="icon-btn" data-walk-nav="1" title="Next step (→)" ${w.step >= w.steps.length - 1 ? 'disabled' : ''}>${ui('next')}</button>
        </div>
      </div>
      <ol class="steps">${w.steps.map(stepHtml).join('')}</ol>
      ${w.footer || ''}
    `;
    openPanel(html, showWalk);
    requestAnimationFrame(() => cy.resize());
  }

  // ------------------------------------------------------------------ sequence diagram
  // Who is outside the model but starts a sequence.
  const OUTSIDE = { '@browser': { name: 'Browser', kind: 'actor' }, '@client': { name: 'Client', kind: 'actor' }, '@start': { name: 'User', kind: 'actor' } };
  function who(id) { return OUTSIDE[id] || comps.get(id) || { name: id === '?' ? 'Other files' : id, kind: 'unknown' }; }
  /** The arrows of a sequence diagram: { from, to, label, desc, kind, async, conf, tip }, one per step; null for a relation that is gone. */
  function messagesOf(w) {
    if (w.kind === 'usecase') {
      const laneOf = lanesOf(w);
      return w.steps.map((s, i) => ({ from: i ? laneOf(w.steps[i - 1]) : '@start', to: laneOf(s), label: s.title, desc: `${s.evidence[0].file.split('/').pop()}:${s.evidence[0].line}`, kind: 'step', conf: 'confirmed', tip: s.detail || s.title }));
    }
    return w.steps.map((s) => {
      if (s.title) return { from: s.from, to: s.to, label: s.title, desc: s.desc, kind: 'step', conf: s.conf, tip: s.note || s.title };
      const r = relById.get(s.rel);
      if (!r) return null;
      return {
        from: s.from || liftRuntime(r.from), to: s.to || liftRuntime(r.to), kind: r.kind, async: r.kind === 'async-message' || r.mode === 'async', conf: s.conf || r.confidence,
        label: `${(r.labels || []).filter((l) => !/^(publishes|consumes)$/.test(l))[0] || r.protocol || REL_LABEL[r.kind]}`, desc: r.dataDescription,
        tip: `${nameOf(r.from)} → ${nameOf(r.to)} · ${REL_LABEL[r.kind]}${r.protocol ? ' · ' + r.protocol : ''}${r.dataDescription ? '\n' + r.dataDescription : ''}`,
      };
    });
  }
  function renderSeq() {
    const box = $('#seq');
    const w = state.walk;
    const on = Boolean(w && w.seq);
    box.hidden = !on;
    $('#cy').style.visibility = on ? 'hidden' : '';
    document.body.classList.toggle('seq-mode', on);
    if (!on) { box.innerHTML = ''; return; }
    const parts = [];
    const idx = new Map();
    const steps = messagesOf(w);
    const part = (l) => { if (!idx.has(l)) { idx.set(l, parts.length); parts.push(l); } return idx.get(l); };
    steps.forEach((r) => { if (r) { part(r.from); part(r.to); } });
    // columns shrink to fit the canvas when they can, down to a readable minimum (then it scrolls)
    if (w.kind === 'endpoint') { // stores and outside systems last, so calls between modules stay side by side
      const far = (id) => (['module', 'actor'].includes(who(id).kind) || UNIT_KINDS.has(who(id).kind) || who(id).kind === 'gateway' ? 0 : 1);
      parts.sort((a, b) => far(a) - far(b)).forEach((id, i) => idx.set(id, i));
    }
    const COL = Math.max(116, Math.min(184, Math.floor((box.clientWidth - 96) / Math.max(1, parts.length)))), HEAD = 58, ROW = 62, TOP = HEAD + 40, PADX = 24;
    const icons = COL >= 140, tx = icons ? 44 : 12;
    const nameMax = Math.floor((COL - 20 - tx) / 7.6);
    const caption = (id, c) => (c.kind === 'module' && DEPLOYABLE.length > 1 && comps.get(unitOf(id)) ? comps.get(unitOf(id)).name : kindLabel(c.kind)).toUpperCase();
    const W = PADX * 2 + parts.length * COL + (steps.some((m) => m && m.from === m.to && idx.get(m.from) === parts.length - 1) ? 110 : 0), H = TOP + steps.length * ROW + 30;
    const cx = (i) => PADX + i * COL + COL / 2;
    const RC = REL_COLOR();
    const out = [];
    out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" class="seq-svg" role="img" aria-label="Sequence diagram of ${esc(w.title)}">`);
    out.push('<defs>' + Object.entries(RC).map(([k, col]) => `<marker id="sq-sync-${k}" viewBox="0 0 10 10" refX="9" refY="5" markerUnits="userSpaceOnUse" markerWidth="11" markerHeight="11" orient="auto-start-reverse"><path d="M0 0L10 5L0 10Z" fill="${col}"/></marker><marker id="sq-async-${k}" viewBox="0 0 10 10" refX="9" refY="5" markerUnits="userSpaceOnUse" markerWidth="12" markerHeight="12" orient="auto-start-reverse"><path d="M1 1L9 5L1 9" fill="none" stroke="${col}" stroke-width="1.6"/></marker>`).join('') + `<marker id="sq-cur-sync" viewBox="0 0 10 10" refX="9" refY="5" markerUnits="userSpaceOnUse" markerWidth="12" markerHeight="12" orient="auto-start-reverse"><path d="M0 0L10 5L0 10Z" fill="${colors.accent}"/></marker><marker id="sq-cur-async" viewBox="0 0 10 10" refX="9" refY="5" markerUnits="userSpaceOnUse" markerWidth="13" markerHeight="13" orient="auto-start-reverse"><path d="M1 1L9 5L1 9" fill="none" stroke="${colors.accent}" stroke-width="1.6"/></marker></defs>`);
    // lifelines and heads
    parts.forEach((id, i) => {
      const c = who(id);
      const x = PADX + i * COL + 10;
      out.push(`<line x1="${cx(i)}" y1="${HEAD + 8}" x2="${cx(i)}" y2="${H - 10}" class="lifeline"/>`);
      out.push(`<g class="seq-head" data-goto-seq="${esc(id)}"><title>${esc(c.name)} · ${esc(kindLabel(c.kind))}</title><rect x="${x}" y="8" width="${COL - 20}" height="${HEAD - 8}" rx="9"/>`
        + (!icons ? '' : I.iconSvg(c.kind, colors.icon, 26).replace('<svg ', `<svg x="${x + 10}" y="${8 + (HEAD - 8 - 26) / 2}" `))
        + `<text x="${x + tx}" y="${8 + (HEAD - 8) / 2 - 5}" class="seq-kind">${esc(trunc(caption(id, c), Math.floor((COL - 20 - tx) / 5.6)))}</text><text x="${x + tx}" y="${8 + (HEAD - 8) / 2 + 11}" class="seq-name">${esc(trunc(c.name, nameMax))}</text></g>`);
    });
    // messages
    steps.forEach((r, k) => {
      const y = TOP + k * ROW + ROW / 2;
      out.push(`<g class="seq-msg${k === w.step ? ' current' : ''}" data-seq-step="${k}">`);
      out.push(`<rect class="seq-row" x="2" y="${y - ROW / 2 + 3}" width="${W - 4}" height="${ROW - 6}" rx="8"/>`);
      if (!r) { out.push(`<text x="${PADX}" y="${y + 4}" class="seq-label">${k + 1}. missing relation</text></g>`); return; }
      const a = idx.get(r.from), b = idx.get(r.to);
      const col = RC[r.kind] || colors.text2;
      const async = r.async;
      const marker = k === w.step ? `url(#sq-cur-${async ? 'async' : 'sync'})` : `url(#sq-${async ? 'async' : 'sync'}-${RC[r.kind] ? r.kind : 'code-dependency'})`;
      const dash = DASH[r.conf] ? `stroke-dasharray="${DASH[r.conf]}"` : '';
      const label = r.label;
      out.push(`<title>${k + 1}. ${esc(r.tip)}</title>`);
      if (a === b) {
        const x = cx(a);
        out.push(`<path d="M${x} ${y - 10} h40 v20 h-38" fill="none" stroke="${col}" stroke-width="1.8" ${dash} marker-end="${marker}" class="seq-line"/>`);
        out.push(`<text x="${x + 48}" y="${y + 4}" class="seq-label">${esc(trunc(label, 32))}</text>`);
        if (r.desc) out.push(`<text x="${x + 48}" y="${y + 19}" class="seq-desc">${esc(trunc(r.desc, 32))}</text>`);
      } else {
        const x1 = cx(a) + (b > a ? 4 : -4), x2 = cx(b) + (b > a ? -6 : 6);
        out.push(`<line x1="${x1}" y1="${y}" x2="${x2}" y2="${y}" stroke="${col}" stroke-width="1.8" ${dash} marker-end="${marker}" class="seq-line"/>`);
        const span = Math.abs(x2 - x1);
        out.push(`<text x="${(x1 + x2) / 2}" y="${y - 9}" text-anchor="middle" class="seq-label">${esc(trunc(label, Math.max(12, Math.floor(span / 7))))}</text>`);
        if (r.desc) out.push(`<text x="${(x1 + x2) / 2}" y="${y + 17}" text-anchor="middle" class="seq-desc">${esc(trunc(r.desc, Math.max(12, Math.floor(span / 6.2))))}</text>`);
      }
      out.push(`<g class="seq-badge"><circle cx="${cx(a)}" cy="${y}" r="10"/><text x="${cx(a)}" y="${y + 4}" text-anchor="middle">${k + 1}</text></g>`);
      out.push('</g>');
    });
    out.push('</svg>');
    box.innerHTML = `<div class="seq-inner">${out.join('')}</div>`;
  }
  $('#seq').addEventListener('click', (ev) => {
    const m = ev.target.closest('[data-seq-step]');
    if (m) return setStep(Number(m.dataset.seqStep));
    const h = ev.target.closest('[data-goto-seq]');
    if (h) { const c = comps.get(h.getAttribute('data-goto-seq')); if (c) showDetails(c); }
  });

  // ------------------------------------------------------------------ find a path
  function startPicking(fromId) {
    state.impact = null;
    if (state.walk) state.walk = null;
    state.picking = fromId;
    const go = () => { renderBanner(); reapplyModes(); };
    if (!RUNTIME_VIEW(state.view)) { state.view = 'system'; state.focus = null; render().then(go); } else if (cy.elements('.flow-step').length) render({ keepViewport: true }).then(go); else go();
  }
  function cancelPicking() {
    state.picking = null;
    renderBanner();
    reapplyModes();
  }
  function runPath(fromId, toId) {
    state.picking = null;
    renderBanner();
    const A = comps.get(fromId), B = comps.get(toId);
    if (!A || !B || fromId === toId) return reapplyModes();
    const found = T.paths(fromId, toId);
    if (!found.length) {
      clearHighlight();
      cy.getElementById(liftHere(fromId)).union(cy.getElementById(liftHere(toId))).addClass('hl');
      const back = T.paths(toId, fromId).length;
      openPanel(`<div class="d-head"><div><div class="d-kind">Runtime path</div><h2 class="d-name">${esc(A.name)} → ${esc(B.name)}</h2></div></div>
        <p class="caveat">No runtime path from ${esc(A.name)} to ${esc(B.name)} in the model: no chain of evidenced runtime calls or messages connects them in this direction.</p>
        ${back ? `<button class="act" data-reverse="${esc(toId)}|${esc(fromId)}">${ui('trace')}Find ${esc(B.name)} → ${esc(A.name)} instead</button>` : ''}`, null);
      return;
    }
    const walk = { kind: 'path', id: `${fromId}|${toId}`, from: fromId, to: toId, title: `${A.name} → ${B.name}`, alternatives: found, alt: 0 };
    return startWalk({ ...walk, ...pathParts(found[0]) });
  }
  function pathParts(p) {
    const caveats = ['A path is reachability built from evidenced hops, not traffic observed end to end.'];
    if (!p.routeChecked) caveats.unshift(`Route through ${p.uncheckedGateways.join(', ')} not verified: the request path is not recorded on both sides of the gateway.`);
    return { steps: p.relations.map((r) => ({ rel: r.id })), confidence: p.confidence, caveats };
  }
  function chooseAlternative(i) {
    const w = state.walk;
    if (!w || !w.alternatives || !w.alternatives[i]) return;
    Object.assign(w, { alt: i, step: 0 }, pathParts(w.alternatives[i]));
    showWalk();
    render({ keepViewport: true }).then(() => markStep(true));
  }

  // ------------------------------------------------------------------ impact
  function showImpact(id) {
    const c = comps.get(id);
    if (!c) return;
    if (state.walk) state.walk = null;
    state.picking = null;
    const items = T.neighbours(id, 'in', { kinds: TR.RUNTIME, depth: 2, dataDirection: true });
    const byTop = new Map();
    for (const it of items) {
      const top = it.otherTop || it.other;
      if (!top) continue;
      const prev = byTop.get(top.id);
      if (!prev || it.depth < prev.depth) byTop.set(top.id, { comp: top, depth: it.depth, via: it.via, kinds: new Set([it.relation.kind]), rels: [it.relation.id] });
      else if (prev.depth === it.depth) { prev.kinds.add(it.relation.kind); prev.rels.push(it.relation.id); }
    }
    const list = [...byTop.values()].sort((a, b) => a.depth - b.depth || a.comp.name.localeCompare(b.comp.name));
    const mine = descendants(id);
    const flows = M.flows.filter((f) => f.steps.some((s) => { const r = relById.get(s); return r && (mine.has(r.from) || mine.has(r.to) || mine.has(T.lift(r.from)) || mine.has(T.lift(r.to))); }));
    state.impact = { id, items, list };
    const go = () => { applyImpact(); showImpactPanel(c, list, flows); };
    if (!RUNTIME_VIEW(state.view)) { state.view = 'system'; state.focus = null; render().then(go); } else if (cy.elements('.flow-step').length) render({ keepViewport: true }).then(go); else go();
  }
  function applyImpact() {
    const im = state.impact;
    if (!im) return;
    clearHighlight();
    const src = cy.getElementById(liftHere(im.id));
    const keep = cy.collection().union(src);
    src.addClass('impact-src');
    for (const x of im.list) {
      const n = cy.getElementById(liftHere(x.comp.id));
      if (!n.length) continue;
      n.addClass(x.depth === 1 ? 'impact-1' : 'impact-2');
      keep.merge(n);
    }
    const relIds = new Set(im.items.map((x) => x.relation.id));
    const edges = cy.edges().filter((e) => e.data('relIds').some((r) => relIds.has(r)));
    edges.addClass('impact-edge');
    keep.merge(edges).merge(keep.ancestors());
    cy.elements().not(keep).not(keep.ancestors()).addClass('faded');
    renderLegend();
  }
  function showImpactPanel(c, list, flows) {
    const row = (x) => `<div class="rel-row" data-goto="${esc(x.comp.id)}"><span>${icon(x.comp.kind, 22)}</span><span class="rname">${esc(x.comp.name)}<br><span class="rk">${[...x.kinds].map((k) => REL_LABEL[k]).join(' + ')}${x.via ? ' · via ' + esc(x.via.name) : ''}</span></span></div>`;
    const d1 = list.filter((x) => x.depth === 1), d2 = list.filter((x) => x.depth === 2);
    openPanel(`
      <div class="d-head"><div class="d-icon">${I.iconSvg(c.kind, colors.icon, 58)}</div><div>
        <div class="d-kind">Impact · runtime, 2 hops</div><h2 class="d-name">If ${esc(c.name)} changes</h2></div></div>
      <p class="walk-desc">What calls it, or consumes what it publishes, and what depends on those in turn. Code-level imports are not included (see the Service Map).</p>
      <div class="d-section"><h4>Directly · ${d1.length}</h4>${d1.map(row).join('') || '<p class="d-note">Nothing in the model depends on it at runtime.</p>'}</div>
      ${d2.length ? `<div class="d-section"><h4>One hop further · ${d2.length}</h4>${d2.map(row).join('')}</div>` : ''}
      ${flows.length ? `<div class="d-section"><h4>Flows it takes part in · ${flows.length}</h4>${flows.map((f) => `<div class="rel-row" data-flow-open="${esc(f.id)}"><span class="rname">${esc(f.name)}<br><span class="rk">${esc(f.description || '')}</span></span></div>`).join('')}</div>` : ''}
      <div class="d-actions"><button class="act" data-goto="${esc(c.id)}">${ui('prev')}Back to ${esc(c.name)}</button></div>
    `, () => showImpactPanel(c, list, flows));
  }
  $('#details').addEventListener('click', (ev) => {
    const f = ev.target.closest('[data-flow-open]');
    if (f) { const fl = M.flows.find((x) => x.id === f.dataset.flowOpen); if (fl) startFlow(fl); }
  });

  // ------------------------------------------------------------------ isolate
  function toggleIsolate(id) {
    state.isolate = state.isolate === id ? null : id || null;
    state.impact = null;
    writeHash();
    render().then(() => {
      if (state.selected) {
        const ele = cy.getElementById(state.selected);
        if (ele.length) { ele.select(); highlight(ele); }
        const c = comps.get(state.selected);
        if (c && !$('#details').hidden && !state.walk) showDetails(c);
      }
    });
  }

  // ------------------------------------------------------------------ endpoints
  const MATCH_TEXT = { exact: 'calls this path', prefix: 'calls under a prefix of this path (a base URL or a gateway location)', unknown: 'no request path recorded on this call' };
  function showEndpoint(unitId, n) {
    const unit = comps.get(unitId);
    const iface = T.interfacesOf(unitId)[n];
    if (!unit || !iface) return;
    const ep = T.endpoint(unitId, iface);
    const callerRow = (x) => {
      const r = x.relation;
      const methodNote = !x.gateway && !x.method && ep.method ? ' · method not recorded' : '';
      return `<div class="ep-row">
        <div class="rel-row" data-goto="${esc(x.caller ? x.caller.id : r.from)}"><span>${icon(x.caller && x.caller.kind, 22)}</span>
          <span class="rname">${esc(x.caller ? x.caller.name : r.from)}${x.via ? ` <span class="rk">via ${esc(x.via.name)}</span>` : ''}<br><span class="rk">${x.gateway ? 'gateway route that forwards it' : esc(MATCH_TEXT[x.match])}${methodNote}</span></span>
          <span class="match ${esc(x.match)}">${esc(x.gateway ? 'route' : x.match)}</span></div>
        <div class="ev-wrap">${evidenceList((r.evidence || []).slice(-1), 0, { context: 1 })}</div></div>`;
    };
    const effectRow = (x) => {
      const r = x.relation;
      const why = x.basis === 'same-file' ? 'in the handler file' : x.basis === 'same-module' ? 'elsewhere in the handler module' : `in ${x.via.map((id) => nameOf(id)).join(' → ')}, which the handler module imports`;
      return `<div class="ep-row">
        <div class="rel-row" data-goto="${esc(x.target ? x.target.id : r.to)}"><span>${icon(x.target && x.target.kind, 22)}</span>
          <span class="rname">${esc(x.target ? x.target.name : r.to)}<br><span class="rk">${esc(REL_LABEL[r.kind])}${r.protocol ? ' · ' + esc(r.protocol) : ''} · ${esc(why)}</span></span>
          ${arrowSwatch(r.kind, { w: 26, conf: 'inferred' })}</div>
        <div class="ev-wrap">${evidenceList([x.evidence], 0, { context: 1 })}</div></div>`;
    };
    const handlerEv = ep.handler ? [ep.handler] : [];
    openPanel(`
      ${backToWalk()}
      <div class="d-head"><div>
        <div class="d-kind">Endpoint · ${esc(unit.name)}</div>
        <h2 class="d-name mono">${esc(ep.method || iface.type)} ${esc(iface.path)}</h2>
      </div></div>
      <div class="d-actions">
        <button class="act primary" data-walk-endpoint="${n}" data-unit="${esc(unitId)}">${ui('sequence')}Sequence</button>
        <button class="act" data-goto="${esc(unitId)}">${ui('prev')}${esc(unit.name)}</button>
      </div>
      <div class="d-section"><h4>Handled at${ep.handlerOwner ? ' · ' + esc(ep.handlerOwner.name) : ''}</h4>${evidenceList(handlerEv, 0, { context: 1 })}</div>
      <div class="d-section"><h4>Called by · ${ep.callers.length}</h4>${ep.callers.map(callerRow).join('') || '<p class="d-note">No call in the model matches this endpoint. Callers may build the URL at runtime, or sit outside the scanned code.</p>'}</div>
      <div class="d-section"><h4>Triggers · ${ep.effects.length} <span class="conf inferred">inferred</span></h4>
        <p class="d-note small">Calls and messages whose code sits in the handler's file, its module or a module it imports. This comes from file locations and imports, not from a call graph: a listed call may belong to another endpoint of the same module.</p>
        ${ep.effects.map(effectRow).join('') || `<p class="d-note">${ep.attribution === 'none' ? 'The handler is not inside a module, so its calls cannot be told apart from the rest of the unit.' : 'No outgoing call or message found in the handler file or the modules it imports.'}</p>`}</div>
    `, () => showEndpoint(unitId, n));
  }
  const requestKey = (unitId, i) => `${unitId}|${i.method || i.type} ${i.path}`;
  /** Use cases with a step in this handler: from its line to the next handler of the same file. */
  function useCasesOf(iface) {
    const h = iface.evidence && iface.evidence[0];
    if (!h) return [];
    const after = REQUESTS.map((r) => r.iface.evidence && r.iface.evidence[0]).filter((e) => e && e.file === h.file && e.line > h.line).map((e) => e.line);
    const end = after.length ? Math.min(...after) : Infinity;
    return (M.useCases || []).filter((u) => u.steps.some((s) => s.evidence.some((e) => e.file === h.file && e.line >= h.line && e.line < end)));
  }
  const REQUESTS = M.components.filter((c) => UNIT_KINDS.has(c.kind)).flatMap((unit) => {
    // writes first: they are what people look for, and a long list shows only its start
    const reads = (r) => (r.iface.type === 'page' ? 2 : /^(GET|HEAD|OPTIONS)$/i.test(r.iface.method || '') ? 1 : 0);
    return T.interfacesOf(unit.id).map((iface, n) => ({ unit, iface, n })).sort((a, b) => reads(a) - reads(b));
  });
  /** `POST /orders`, or `<unit id>|POST /orders` when several units have it. */
  function startRequest(key) {
    const r = REQUESTS.find((x) => requestKey(x.unit.id, x.iface) === key) || REQUESTS.find((x) => requestKey('', x.iface).toLowerCase() === `|${key.toLowerCase()}`);
    if (r) return walkEndpoint(r.unit.id, r.n);
  }
  function walkEndpoint(unitId, n) {
    const unit = comps.get(unitId);
    const iface = T.interfacesOf(unitId)[n];
    const ep = T.endpoint(unitId, iface);
    const steps = [];
    const seen = new Set();
    const push = (rel, note, more) => { if (!seen.has(rel)) { seen.add(rel); steps.push({ rel, note, ...more }); } };
    const home = ep.handlerOwner ? ep.handlerOwner.id : unit.id;
    const name = `${ep.method || iface.type} ${iface.path}`;
    // upstream first: callers of the gateway, then the gateway route, then direct callers
    for (const x of ep.callers.filter((c) => c.via)) push(x.relation.id, `Caller: ${MATCH_TEXT[x.match]}.`);
    for (const x of ep.callers.filter((c) => c.gateway)) push(x.relation.id, 'Gateway route that forwards this path.', { to: home });
    for (const x of ep.callers.filter((c) => !c.via && !c.gateway)) push(x.relation.id, `Caller: ${MATCH_TEXT[x.match]}.`, { to: home });
    if (!steps.length) {
      const inApp = iface.type === 'page' || iface.type === 'action';
      steps.push({ from: inApp ? '@browser' : '@client', to: home, title: name, desc: iface.type === 'page' ? 'opens the page' : iface.type === 'action' ? 'server action' : 'no caller in this code', conf: 'confirmed', evidence: ep.handler ? [ep.handler] : iface.evidence, note: inApp ? 'Where the request is handled.' : 'No call in the model matches this endpoint: its callers are outside the scanned code, or build the URL at runtime.' });
    }
    // Depth first, so what a module reaches sits right under it.
    const been = new Set();
    const enter = (id) => {
      if (been.has(id)) return;
      been.add(id);
      for (const x of ep.effects) if ((x.owner ? x.owner.id : home) === id) push(x.relation.id, `Triggered (inferred): ${x.basis === 'same-file' ? 'its code is in the handler file' : x.basis === 'same-module' ? 'its code is in the handler module' : 'its code is in a file the handler reaches through imports'}.`, { from: id, conf: 'inferred' });
      for (const h of ep.hops) if (h.from === id) {
        const base = h.files.map((f) => f.split('/').pop());
        steps.push({ from: h.from, to: h.to, title: base.slice(0, 2).join(', ') + (base.length > 2 ? ` +${base.length - 2}` : ''), conf: 'inferred', evidence: h.evidence, note: `Uses ${h.files.join(', ')}.` });
        enter(h.to);
      }
    };
    enter(home);
    for (const x of ep.effects) push(x.relation.id, 'Triggered (inferred): its code is in a module the handler imports.', { conf: 'inferred' });
    const told = useCasesOf(iface);
    return startWalk({
      kind: 'endpoint', id: requestKey(unitId, iface), title: name, description: '',
      caveats: ['Dashed: inferred from the imports the handler uses. It shows who can take part, not the exact order of calls.'], steps,
      footer: `${told.length ? `<div class="d-section"><h4>Explained step by step</h4>${told.map(useCaseRow).join('')}</div>` : ''}<div class="d-section"><button class="act" data-endpoint-info="${n}" data-unit="${esc(unitId)}">${ui('trace')}Callers and effects in detail</button></div>`,
    });
  }

  // ------------------------------------------------------------------ risks: what the scanner and the analyst flagged, each with its evidence
  const SEV = ['critical', 'high', 'medium', 'low'];
  const RISKS = M.risks || [];
  const riskById = new Map(RISKS.map((r) => [r.id, r]));
  const CATEGORY_LABEL = { security: 'Security', architecture: 'Architecture', reliability: 'Reliability', operations: 'Operations', maintainability: 'Maintainability' };
  /** Risks that name the component or anything inside it, worst first (the model is already sorted). */
  function risksOf(id) {
    const mine = descendants(id);
    return RISKS.filter((r) => r.components.some((c) => mine.has(c)));
  }
  const sevPill = (sv) => `<span class="sev sev-${esc(sv)}">${esc(sv)}</span>`;
  function riskRow(r) {
    const where = r.components.map(nameOf).filter((v, i, a) => a.indexOf(v) === i).slice(0, 3).join(', ');
    return `<div class="risk-row${r.accepted ? ' accepted' : ''}" data-risk="${esc(r.id)}" title="${esc(r.rule)}">
      <span class="sev-dot sev-${esc(r.severity)}"></span>
      <span class="rname">${esc(r.title)}<br><span class="rk">${esc(where || CATEGORY_LABEL[r.category] || r.category)}${r.origin === 'analyst' ? ' · analyst' : ''}${r.accepted ? ' · accepted' : ''}</span></span>
      ${ui('next', 14)}</div>`;
  }
  /** Node id in the current perspective → its open risks (a risk counts once per card). */
  function riskMarks() {
    const out = new Map();
    // hidden during a walkthrough: its numbered step badges would read like risk counts
    if (!state.riskMarks || !RISKS.length || state.walk) return out;
    for (const r of RISKS) {
      if (r.accepted) continue;
      const nodes = new Set();
      for (const c of r.components) {
        const ele = cy.getElementById(liftHere(c));
        if (ele.length && ele.isNode() && ele.visible()) nodes.add(ele.id());
      }
      for (const id of nodes) {
        const m = out.get(id) || { worst: r.severity, count: 0 };
        m.count++;
        if (SEV.indexOf(r.severity) < SEV.indexOf(m.worst)) m.worst = r.severity;
        out.set(id, m);
      }
    }
    return out;
  }
  /** A small severity disc on the top-right corner of each card with open risks, at a constant screen size. */
  function drawRiskMarks() {
    const marks = riskMarks();
    if (!marks.size) return;
    octx.font = '600 10px "Geist Mono", ui-monospace, monospace';
    octx.textBaseline = 'middle';
    octx.textAlign = 'center';
    for (const [id, m] of marks) {
      const n = cy.getElementById(id);
      const bb = n.renderedBoundingBox({ includeLabels: false, includeOverlays: false, includeUnderlays: false });
      const x = bb.x2 - 2, y = bb.y1 + 2, r = 8.5;
      octx.globalAlpha = n.hasClass('faded') ? 0.25 : 1;
      octx.fillStyle = colors.surface;
      octx.beginPath(); octx.arc(x, y, r + 2, 0, Math.PI * 2); octx.fill();
      octx.fillStyle = colors.sev[m.worst];
      octx.beginPath(); octx.arc(x, y, r, 0, Math.PI * 2); octx.fill();
      octx.fillStyle = colors.onSev;
      octx.fillText(m.count > 9 ? '9+' : String(m.count), x, y + 0.5);
    }
    octx.globalAlpha = 1;
  }
  function riskCounts() {
    const n = { critical: 0, high: 0, medium: 0, low: 0, accepted: 0 };
    for (const r of RISKS) { if (r.accepted) n.accepted++; else n[r.severity]++; }
    return n;
  }
  function showRisks() {
    if (!state.walk) { cy.$(':selected').unselect(); clearHighlight(); state.selected = null; }
    const n = riskCounts();
    const list = RISKS.filter((r) => state.riskShown.has(r.severity) && (state.riskAccepted || !r.accepted));
    const groups = SEV.map((sv) => [sv, list.filter((r) => r.severity === sv)]).filter(([, l]) => l.length);
    const html = `
      ${backToWalk()}
      <div class="d-head"><div>
        <div class="d-kind">Engineering risks</div>
        <h2 class="d-name">Risks</h2>
      </div></div>
      <p class="d-note">Security, architecture, reliability and operations problems. The scanner finds them in configuration files and in the shape of the map; the analyst adds the ones only reading the code shows. Each cites the lines that prove it.</p>
      <div class="sev-filter" role="group" aria-label="Show severities">
        ${SEV.map((sv) => `<button data-sev="${sv}" aria-pressed="${state.riskShown.has(sv)}"><span class="sev-dot sev-${sv}"></span>${sv} <b>${n[sv]}</b></button>`).join('')}
        ${n.accepted ? `<button data-sev="accepted" aria-pressed="${state.riskAccepted}" title="Accepted on purpose in .archimaps/config.json">accepted <b>${n.accepted}</b></button>` : ''}
      </div>
      ${groups.length ? groups.map(([sv, l]) => `<div class="d-section"><h4>${esc(sv)} · ${l.length}</h4>${l.map(riskRow).join('')}</div>`).join('') : `<p class="d-note">${RISKS.length ? 'No risk matches these filters.' : 'No risks were found. Archimaps checks configuration and the architecture; it is not a full security scanner.'}</p>`}
    `;
    openPanel(html, showRisks, 'list');
    writeHash();
    requestAnimationFrame(() => { cy.resize(); if (fitted && fitted !== 'all') fitView(); });
  }
  function toggleSeverity(sv) {
    if (sv === 'accepted') state.riskAccepted = !state.riskAccepted;
    else if (state.riskShown.has(sv)) state.riskShown.delete(sv);
    else state.riskShown.add(sv);
    showRisks();
  }
  function showRisk(id) {
    const r = riskById.get(id);
    if (!r) return showRisks();
    const rels = (r.relations || []).map((x) => relById.get(x)).filter(Boolean);
    const walkable = rels.length && rels.every((x) => RUNTIME.has(x.kind));
    const comp = [...new Set(r.components)].map((cid) => comps.get(cid)).filter(Boolean);
    cy.$(':selected').unselect();
    clearHighlight();
    const drawn = cy.collection();
    comp.forEach((c) => { const ele = cy.getElementById(liftHere(c.id)); if (ele.length) drawn.merge(ele); });
    if (drawn.length) {
      // the affected cards and what they are directly connected to stay readable, the rest fades
      const near = drawn.closedNeighborhood();
      const keep = near.union(near.nodes().ancestors());
      cy.elements().not(keep).addClass('faded');
      near.edges().addClass('hl');
      near.nodes().not(drawn).addClass('hl');
      drawn.select();
    }
    const html = `
      <button class="link-btn back" data-risks>${ui('prev', 14)} All risks</button>
      <div class="d-head"><div>
        <div class="d-kind">${esc(CATEGORY_LABEL[r.category] || r.category)} · <span class="mono">${esc(r.rule)}</span></div>
        <h2 class="d-name">${esc(r.title)}</h2>
        ${sevPill(r.severity)} ${confBadge(r.confidence)} ${r.origin === 'analyst' ? '<span class="chip">found by the analyst</span>' : ''} ${r.accepted ? '<span class="chip">accepted</span>' : ''}
      </div></div>
      ${r.detail ? `<p class="walk-desc">${esc(r.detail)}</p>` : ''}
      ${r.accepted ? `<div class="d-section"><h4>Accepted</h4><p class="risk-accepted">${esc(r.accepted.reason)}</p></div>` : ''}
      ${r.why ? `<div class="d-section"><h4>Why it matters</h4><p>${esc(r.why)}</p></div>` : ''}
      ${r.fix ? `<div class="d-section"><h4>How to fix</h4><p class="risk-fix">${esc(r.fix)}</p></div>` : ''}
      ${r.rationale ? `<div class="d-section"><h4>Why ${esc(r.confidence)}</h4><p class="rationale">${esc(r.rationale)}</p></div>` : ''}
      ${comp.length ? `<div class="d-section"><h4>Where · ${comp.length}</h4>${comp.map((c) => `<div class="rel-row" data-goto="${esc(c.id)}"><span>${icon(c.kind, 22)}</span><span class="rname">${esc(c.name)}<br><span class="rk">${esc(kindLabel(c.kind))}</span></span></div>`).join('')}</div>` : ''}
      ${rels.length ? `<div class="d-section"><h4>Relations involved · ${rels.length}</h4>${walkable ? `<button class="act" data-walk-risk="${esc(r.id)}">${ui('trace')}Walk through it on the map</button>` : ''}${rels.slice(0, 12).map((x) => `<div class="rel-row" data-goto="${esc(x.to)}" title="${esc(x.id)}"><span class="rname">${esc(nameOf(x.from))} → ${esc(nameOf(x.to))}<br><span class="rk">${esc(REL_LABEL[x.kind] || x.kind)}${x.protocol ? ' · ' + esc(x.protocol) : ''}</span></span>${arrowSwatch(x.kind, { w: 26, conf: x.confidence })}</div>`).join('')}</div>` : ''}
      <div class="d-section"><h4>Evidence</h4>${evidenceList(r.evidence, 0, { context: 3 })}</div>
    `;
    openPanel(html, () => showRisk(id), id);
    writeHash();
    // while the reader has not zoomed or panned, frame what the risk is about and its direct neighbours
    requestAnimationFrame(() => { cy.resize(); if (fitted && drawn.length) fitView(drawn.closedNeighborhood().filter((e) => e.visible())); });
  }
  function walkRisk(id) {
    const r = riskById.get(id);
    if (!r) return;
    return startWalk({
      kind: 'risk', id: r.id, title: r.title, confidence: r.confidence, description: r.detail,
      steps: r.relations.filter((x) => relById.has(x)).map((rel) => ({ rel })),
      footer: `<button class="link-btn" data-risk="${esc(r.id)}">${ui('prev', 14)} Back to the risk</button>`,
    });
  }
  if (Array.isArray(M.risks)) {
    const n = riskCounts();
    const open = n.critical + n.high + n.medium + n.low;
    $('#btn-risks').hidden = false;
    $('#btn-risks').addEventListener('click', () => (state.riskPanel ? closeDetails() : showRisks()));
    if (open) {
      const worst = SEV.find((sv) => n[sv]);
      $('#risks-badge').hidden = false;
      $('#risks-badge').textContent = open;
      $('#risks-badge').className = `badge sev-${worst}`;
      $('#btn-risks').title = `Risks: ${SEV.map((sv) => `${n[sv]} ${sv}`).join(', ')} (R)`;
    }
  }
  if (RISKS.some((r) => !r.accepted)) {
    $('#risk-marks').hidden = false;
    $('#risk-marks').setAttribute('aria-pressed', String(state.riskMarks));
    $('#risk-marks').addEventListener('click', () => {
      state.riskMarks = !state.riskMarks;
      if (store) store.setItem('archimaps.riskMarks', state.riskMarks ? 'on' : 'off');
      $('#risk-marks').setAttribute('aria-pressed', String(state.riskMarks));
      drawOrnaments();
      renderLegend();
    });
  }

  // ------------------------------------------------------------------ sidebar
  function buildElementsUnfiltered() {
    state.ignoreFilters = true;
    try { return buildElements(state.view); } finally { state.ignoreFilters = false; }
  }

  function renderFilters() {
    const v = VIEWS[state.view];
    $('#view-title').textContent = v.title;
    $('#view-desc').textContent = v.desc;
    const reading = M.guide && M.guide.perspectives && M.guide.perspectives[state.view];
    $('#view-reading').hidden = !reading;
    $('#view-reading').innerHTML = rich(reading || '');
    for (const id of ['#sec-kinds', '#sec-confidence', '#sec-relations']) $(id).hidden = Boolean(special());
    if (special()) return;
    const all = buildElementsUnfiltered();
    const kindCount = {}, confCount = {}, relCount = {};
    for (const e of all) {
      if (e.group === 'nodes') { kindCount[e.data.kind] = (kindCount[e.data.kind] || 0) + 1; confCount[e.data.conf] = (confCount[e.data.conf] || 0) + 1; }
      else { relCount[e.data.kind] = (relCount[e.data.kind] || 0) + 1; confCount[e.data.conf] = (confCount[e.data.conf] || 0) + 1; }
    }
    // libraries are hidden by default in system/dataflow but should be listed if present anywhere in the view's universe
    const kinds = [...v.kinds, ...(v.kinds.includes('module') ? [] : ['module'])].filter((k) => kindCount[k] || (HK().has(k) && M.components.some((c) => c.kind === k)));
    $('#filter-kinds').innerHTML = kinds.map((k) => `<li data-kind="${k}" class="${HK().has(k) ? 'off' : ''}" role="checkbox" aria-checked="${!HK().has(k)}" tabindex="0"><span class="swatch">${I.iconSvg(k, colors.icon, 24)}</span><span class="label">${esc(kindLabel(k))}</span><span class="count">${kindCount[k] || ''}</span></li>`).join('') || '<li class="disabled"><span class="label">—</span></li>';
    $('#filter-confidence').innerHTML = CONF.filter((c) => confCount[c] || state.hiddenConf.has(c)).map((c) => `<li data-conf="${c}" class="${state.hiddenConf.has(c) ? 'off' : ''}" role="checkbox" aria-checked="${!state.hiddenConf.has(c)}" tabindex="0"><span class="swatch">${lineSwatch(null, c, 24)}</span><span class="label">${esc(c)}</span><span class="count">${confCount[c] || ''}</span></li>`).join('');
    $('#filter-relations').innerHTML = [...v.relKinds, ...(v.relKinds.includes('code-dependency') ? [] : ['code-dependency'])].filter((k) => relCount[k] || state.hiddenRel.has(k)).map((k) => `<li data-rel="${k}" class="${state.hiddenRel.has(k) ? 'off' : ''}" role="checkbox" aria-checked="${!state.hiddenRel.has(k)}" tabindex="0"><span class="swatch">${arrowSwatch(k, { w: 26 })}</span><span class="label">${esc(REL_LABEL[k])}</span><span class="count">${relCount[k] || ''}</span></li>`).join('') || '<li class="disabled"><span class="label">No relations in this perspective</span></li>';
  }
  function toggleFrom(ev) {
    const li = ev.target.closest('li');
    if (!li || li.classList.contains('disabled')) return;
    const { kind, conf, rel } = li.dataset;
    const flip = (set, val) => (set.has(val) ? set.delete(val) : set.add(val));
    if (kind) flip(HK(), kind);
    if (conf) flip(state.hiddenConf, conf);
    if (rel) flip(state.hiddenRel, rel);
    render({ keepViewport: false });
  }
  for (const id of ['#filter-kinds', '#filter-confidence', '#filter-relations']) {
    $(id).addEventListener('click', toggleFrom);
    $(id).addEventListener('keydown', (ev) => { if (ev.key === ' ' || ev.key === 'Enter') { ev.preventDefault(); toggleFrom(ev); } });
  }

  function renderFlows() {
    const sec = $('#sec-flows');
    sec.hidden = state.view !== 'dataflow';
    if (!M.flows.length && ((M.useCases || []).length || REQUESTS.length)) sec.hidden = true;
    if (sec.hidden) return;
    const flows = M.flows;
    const active = state.walk && state.walk.kind === 'flow' ? state.walk.id : null;
    $('#flow-list').innerHTML = flows.length
      ? flows.map((f) => `<li data-flow="${esc(f.id)}" class="${active === f.id ? 'active' : ''}" title="${esc(`${f.confidence}. ${f.description || ''}`)}" tabindex="0"><b>${esc(f.name)}</b><span class="flow-meta">${f.steps.length} steps</span></li>`).join('')
      : '<li class="empty-note">No named flows yet. The analyst adds them from evidence; event flows appear automatically when a topic has both producers and consumers. To follow a request now, select a component and use Find path.</li>';
  }
  function flowFrom(ev) {
    const li = ev.target.closest('[data-flow]');
    if (!li) return;
    const f = M.flows.find((x) => x.id === li.dataset.flow);
    if (state.walk && state.walk.kind === 'flow' && state.walk.id === f.id) return closeWalk();
    startFlow(f);
  }
  $('#flow-list').addEventListener('click', flowFrom);
  $('#flow-list').addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); flowFrom(ev); } });

  function listOf(sel, items) { $(sel).innerHTML = items.join(''); }
  function renderUseCases() {
    const show = state.view === 'dataflow' && (M.useCases || []).length > 0;
    $('#sec-usecases').hidden = !show;
    if (show) listOf('#usecase-list', M.useCases.map((u) => `<li data-usecase="${esc(u.id)}" class="${state.walk && state.walk.id === u.id ? 'active' : ''}" title="${esc(u.trigger || u.description || '')}" tabindex="0"><b>${esc(u.name)}</b><span class="flow-meta">${u.steps.length} steps</span></li>`));
  }
  function renderRequests() {
    const show = state.view === 'dataflow' && REQUESTS.length > 0;
    $('#sec-requests').hidden = !show;
    if (!show) return;
    const q = $('#request-filter').value.trim().toLowerCase();
    $('#request-filter').hidden = REQUESTS.length <= 8;
    const hits = REQUESTS.filter((r) => !q || requestKey(r.unit.name, r.iface).toLowerCase().includes(q));
    const max = q || state.allRequests ? Infinity : 12;
    const many = new Set(REQUESTS.map((r) => r.unit.id)).size > 1;
    $('#request-count').textContent = REQUESTS.length;
    let last = null;
    listOf('#request-list', [...hits.slice(0, max).map((r) => {
      const key = requestKey(r.unit.id, r.iface);
      const head = many && r.unit.id !== last ? `<li class="unit">${esc(r.unit.name)}</li>` : '';
      last = r.unit.id;
      return `${head}<li data-request="${esc(key)}" class="${state.walk && state.walk.id === key ? 'active' : ''}" tabindex="0"><span class="method">${esc(r.iface.method || r.iface.type)}</span><span class="path">${esc(r.iface.path)}</span></li>`;
    }), hits.length > max ? `<li class="more" data-more tabindex="0">Show all ${hits.length}</li>` : '', hits.length ? '' : '<li class="unit">No request matches.</li>']);
  }
  $('#request-filter').addEventListener('input', renderRequests);
  function renderDataList() {
    const rows = [];
    const on = (type, id) => (state.board && !state.walk && state.board.type === type && (!id || state.board.id === id) ? 'active' : '');
    const refs = [...ENTITIES.values()].reduce((n, e) => n + (e.references || []).length, 0);
    if (ENTITIES.size) rows.push(`<li data-board="entities" class="${on('entities')}" tabindex="0"><b>Entities</b><span class="flow-meta">${ENTITIES.size} · ${refs} keys</span></li>`);
    for (const l of M.lifecycles || []) rows.push(`<li data-board="lifecycle" data-id="${esc(l.id)}" class="${on('lifecycle', l.id)}" tabindex="0"><b>${esc(l.name)}</b><span class="flow-meta">${l.states.length} states</span></li>`);
    $('#sec-data').hidden = state.view !== 'dataflow' || !rows.length;
    listOf('#data-list', rows);
  }
  const press = (sel, fn) => { $(sel).addEventListener('click', fn); $(sel).addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); fn(ev); } }); };
  press('#usecase-list', (ev) => { const li = ev.target.closest('[data-usecase]'); if (li) return state.walk && state.walk.id === li.dataset.usecase ? closeWalk() : startUseCase(li.dataset.usecase); });
  press('#data-list', (ev) => {
    const li = ev.target.closest('[data-board]');
    if (!li) return;
    const same = li.classList.contains('active');
    openBoard(same ? null : { type: li.dataset.board, id: li.dataset.id });
  });
  press('#request-list', (ev) => {
    if (ev.target.closest('[data-more]')) { state.allRequests = true; return renderRequests(); }
    const li = ev.target.closest('[data-request]');
    if (li) return state.walk && state.walk.id === li.dataset.request ? closeWalk() : startRequest(li.dataset.request);
  });
  function openBoard(b) {
    state.walk = null;
    state.board = b;
    closeDetailsSilently();
    writeHash();
    return render().then(() => { if (b && b.type === 'lifecycle') showLifecycle(b.id); });
  }

  /** Units or modules (System Map, Data Flow), business areas or folders (Service Map). */
  function renderDetailSwitch() {
    const el = $('#detail-switch');
    const hasAreas = M.components.some((c) => c.kind === 'area');
    const opts = state.walk && RUNTIME_VIEW(state.view) ? (hasMap(state.walk) ? [['seq', `${ui('sequence', 15)}Sequence`, state.walk.seq], ['map', `${ui('graph', 15)}${state.walk.kind === 'usecase' ? 'Lanes' : 'Map'}`, !state.walk.seq]] : [])
      : VIEWS[state.view].lift && canUnfold && !state.walk && !state.board ? [['units', 'Units', !unfolded()], ['modules', 'Modules', unfolded()]]
      : state.view === 'service' && hasAreas ? [['areas', 'Areas', state.areas], ['folders', 'Modules', !state.areas]] : [];
    el.hidden = !opts.length;
    el.innerHTML = opts.map(([k, label, on]) => `<button data-detail="${k}" aria-pressed="${on}">${label}</button>`).join('');
  }
  $('#detail-switch').addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-detail]');
    if (!b) return;
    const k = b.dataset.detail;
    if (k === 'seq' || k === 'map') { if (state.walk && state.walk.seq !== (k === 'seq')) toggleSeq(); return; }
    if (k === 'units' || k === 'modules') state.unfold = k === 'modules'; else state.areas = k === 'areas';
    state.isolate = null;
    closeDetailsSilently();
    writeHash();
    render();
  });
  function toggleExpanded(id) {
    if (state.view !== 'service') { state.areas = false; state.focus = unitOf(id); state.expanded.add(id); return switchView('service', id); }
    if (state.expanded.has(id)) state.expanded.delete(id); else state.expanded.add(id);
    writeHash();
    return render().then(() => { const c = comps.get(id); if (state.selected === id && c) showDetails(c); });
  }

  function renderStats() {
    const k = {};
    for (const c of M.components) k[c.kind] = (k[c.kind] || 0) + 1;
    const conf = M.validation && M.validation.summary && M.validation.summary.byConfidence ? M.validation.summary.byConfidence : {};
    const units = ['service', 'frontend', 'application', 'library', 'function'].reduce((n, x) => n + (k[x] || 0), 0);
    const stores = ['database', 'cache', 'storage'].reduce((n, x) => n + (k[x] || 0), 0);
    const rows = [
      ['Units', units], ['Modules', k.module || 0], ...(k.area ? [['Areas', k.area]] : []), ...((M.useCases || []).length ? [['Use cases', M.useCases.length]] : []), ['Data stores', stores], ['Topics & queues', (k.topic || 0) + (k.queue || 0)], ['External APIs', k['external-api'] || 0],
      ['Relations', rels.length], ['Confirmed', conf.confirmed || 0], ['Inferred', conf.inferred || 0], ['Unverified', conf.unverified || 0], ['Unknowns', (M.unknowns || []).length],
    ];
    $('#stats').innerHTML = rows.map(([a, b]) => `<div class="stat-row"><span>${a}</span><b>${b}</b></div>`).join('');
    const meta = document.querySelector('meta[name="archimaps-generated"]');
    $('#generated').textContent = meta ? new Date(meta.content).toLocaleString() : '';
    // Provenance: the map is offline and cannot check the code itself, so say what it was built
    // from and how to check it (`archimaps status` compares a fresh scan with this model).
    const src = M.source || [];
    const built = $('#built-from');
    if (src.length) {
      const one = (s) => `<code>${esc(s.commit.slice(0, 7))}</code> · ${esc(new Date(s.committedAt).toLocaleDateString())}${s.uncommitted ? ` · +${s.uncommitted} uncommitted` : ''}`;
      built.innerHTML = src.length === 1 ? `From commit ${one(src[0])}` : `From ${src.map((s) => `${esc(s.root)} ${one(s)}`).join('; ')}`;
      built.title = 'The commit this map was built from. To check that it still matches the code, run `archimaps status`.';
      built.hidden = false;
    } else built.hidden = true;
  }

  function renderEditorPick() {
    const sel = $('#editor-pick');
    sel.innerHTML = Object.entries(EDITORS).map(([k, e]) => `<option value="${k}" ${k === state.editor ? 'selected' : ''}>${esc(e.label)}</option>`).join('');
    sel.disabled = !PROJECT_URL;
    $('#editor-note').textContent = PROJECT_URL
      ? 'File paths in the panels open there, at the cited line.'
      : 'Editor links need the map opened from disk (file://). Here, paths are copied instead.';
  }
  $('#editor-pick').addEventListener('change', (ev) => {
    state.editor = ev.target.value;
    if (store) store.setItem('archimaps.editor', state.editor);
    if (panel && !$('#details').hidden) panel();
  });

  function renderCrumbs() {
    const el = $('#crumbs');
    const parts = [];
    if (state.view === 'service' && state.focus && comps.get(state.focus)) {
      parts.push(`<button data-crumb="system">System Map</button><span class="sep">›</span><button data-crumb="service-all">All units</button><span class="sep">›</span><span class="current">${esc(comps.get(state.focus).name)}</span>`);
    }
    if (state.isolate && comps.get(state.isolate)) {
      parts.push(`${parts.length ? '<span class="sep">·</span>' : ''}<span class="current">Isolated: ${esc(comps.get(state.isolate).name)}</span><button data-crumb="unisolate" title="Show everything (I)">${ui('close', 13)}</button>`);
    }
    el.innerHTML = parts.join('');
  }
  $('#crumbs').addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-crumb]');
    if (!b) return;
    if (b.dataset.crumb === 'unisolate') return toggleIsolate(null);
    const from = state.focus;
    state.focus = null;
    if (b.dataset.crumb === 'system') switchView('system', from);
    else switchView('service');
  });
  function renderBanner() {
    const el = $('#mode-banner');
    if (state.picking && comps.get(state.picking)) {
      el.innerHTML = `${ui('trace', 15)}<span>Path from <b>${esc(nameOf(state.picking))}</b>: click the destination on the map.</span><button data-cancel-pick>Cancel <kbd>Esc</kbd></button>`;
      el.hidden = false;
    } else el.hidden = true;
  }
  $('#mode-banner').addEventListener('click', (ev) => { if (ev.target.closest('[data-cancel-pick]')) cancelPicking(); });

  // ------------------------------------------------------------------ legend: describes exactly what is drawn
  function renderLegend() {
    const items = [];
    const add = (svg, label, title) => items.push(`<span class="lg"${title ? ` title="${esc(title)}"` : ''}>${svg}${esc(label)}</span>`);
    const view = VIEWS[state.view];
    if (special() && !(state.walk && state.walk.seq)) {
      if (state.walk) { add('<span class="badge-sw">n</span>', 'step, in the order the code runs'); add('<span class="badge-sw cur">n</span>', 'current step'); }
      else if (state.board.type === 'entities') {
        const quiet = cy.edges('[?quiet]').length > 0, { hubs } = entityLinks();
        add(arrowSwatch('link', { color: colors.text2 }), quiet ? 'references (foreign key); select a table to see the fields' : 'references (foreign key; the label is the field)');
        if (hubs.size) add('<b>→</b>&nbsp;', `also references ${[...hubs].map((h) => esc(ENTITIES.get(h).name)).join(', ')}: named on the card, not drawn`);
      }
      else add(arrowSwatch('link', { color: colors.text2 }), 'moves to (the label is what triggers it)');
    } else if (state.walk && state.walk.seq) {
      const msgs = messagesOf(state.walk).filter(Boolean);
      const confs = new Set(msgs.map((m) => m.conf));
      if (state.walk.kind === 'usecase') add(arrowSwatch('link', { color: colors.text2 }), 'next step, in the order the code runs');
      else if (msgs.some((m) => m.kind === 'step')) add(arrowSwatch('link', { color: colors.text2 }), 'request, then the files it uses');
      if (msgs.some((m) => m.kind !== 'step' && !m.async)) add(arrowSwatch('runtime-call'), 'call (waits for an answer)');
      if (msgs.some((m) => m.async)) add(arrowSwatch('async-message'), 'message (fire and forget)');
      if (confs.has('inferred')) add(arrowSwatch('runtime-call', { conf: 'inferred', color: colors.text2 }), 'inferred');
      if (confs.has('unverified')) add(arrowSwatch('runtime-call', { conf: 'unverified', color: colors.text2 }), 'unverified');
      add(`<span class="badge-sw cur">n</span>`, 'current step');
    } else {
      const edges = cy.edges();
      const kinds = new Set(edges.map((e) => e.data('kind')));
      for (const k of REL_ORDER) if (kinds.has(k)) add(arrowSwatch(k), k === 'code-dependency' && edges.some((e) => e.hasClass('counted')) ? 'imports (how many)' : REL_LABEL[k].toLowerCase());
      const econf = new Set(edges.map((e) => e.data('conf')));
      if (view.animated) {
        if (kinds.size) add(`<svg viewBox="0 0 34 10" width="34" height="10"><path d="M1 5H33" stroke="${colors.text2}" stroke-width="1.8" stroke-dasharray="7 4"/></svg>`, 'dashes move with the data', 'Long dashes: synchronous calls. Short dots: asynchronous messages.');
        if (econf.has('inferred')) add(arrowSwatch('runtime-call', { opacity: 0.55, color: colors.text2 }), 'inferred (fainter)');
        if (econf.has('unverified')) add(arrowSwatch('runtime-call', { opacity: 0.32, color: colors.text2 }), 'unverified (faintest)');
      } else {
        if (econf.has('inferred')) add(arrowSwatch('runtime-call', { conf: 'inferred', color: colors.text2 }), 'inferred');
        if (econf.has('unverified')) add(arrowSwatch('runtime-call', { conf: 'unverified', color: colors.text2 }), 'unverified');
      }
      const nconf = new Set(cy.nodes().not('.group').map((n) => n.data('conf')));
      for (const c of ['inferred', 'unverified', 'declared']) if (nconf.has(c)) add(boxSwatch(c), `${c} component`);
      if (state.view === 'dataflow') {
        if (cy.nodes().some((n) => n.data('entry'))) add(`<svg viewBox="0 0 16 12" width="16" height="12"><path d="M1 6h8M5 2l4 4-4 4M13 1v10" fill="none" stroke="${colors.warn}" stroke-width="1.6" stroke-linecap="round"/></svg>`, 'entry point');
        if (cy.nodes().some((n) => n.data('exit'))) add(`<svg viewBox="0 0 16 12" width="16" height="12"><path d="M2 1v10M5 6h8M9 2l4 4-4 4" fill="none" stroke="${colors.text3}" stroke-width="1.6" stroke-linecap="round"/></svg>`, 'exit point');
      }
      if (state.walk) {
        add(`<span class="badge-sw">n</span>`, `step of ${state.walk.title}`);
        add(`<span class="badge-sw cur">n</span>`, 'current step');
      }
      const marks = riskMarks();
      if (marks.size) {
        const sevs = new Set([...marks.values()].map((m) => m.worst));
        for (const sv of SEV) if (sevs.has(sv)) add(`<span class="sev-dot sev-${sv}"></span>`, `${sv} risk`, 'Worst open risk of the component; the number counts them. Select it to read them.');
      }
      if (state.impact) {
        add(boxSwatch('impact1').replace(/stroke="[^"]*"/, `stroke="${colors.warn}"`), 'depends on it');
        add(boxSwatch('inferred').replace(/stroke="[^"]*"/, `stroke="${colors.warn}"`), 'one hop further');
      }
    }
    $('#legend-items').innerHTML = items.join('') || '<span class="lg muted">Nothing drawn</span>';
    $('#legend').classList.toggle('closed', !state.legendOpen);
    $('#legend-toggle').setAttribute('aria-expanded', String(state.legendOpen));
  }
  $('#legend-toggle').addEventListener('click', () => {
    state.legendOpen = !state.legendOpen;
    if (store) store.setItem('archimaps.legend', state.legendOpen ? 'open' : 'closed');
    renderLegend();
  });

  // ------------------------------------------------------------------ views & hash
  function switchView(v, selectId) {
    if (!VIEWS[v]) return;
    if (!RUNTIME_VIEW(v) || (v === 'system' && state.walk && ['flow', 'usecase', 'endpoint'].includes(state.walk.kind))) state.walk = null;
    if (v !== 'dataflow') state.board = null;
    if (!RUNTIME_VIEW(v)) { state.impact = null; state.picking = null; }
    if (v !== 'service') state.focus = null;
    state.view = v;
    // In a single application the map of stores says little: open the first use case, once. Closing it shows the map.
    if (v === 'dataflow' && !selectId && !state.walk && SINGLE && (M.useCases || []).length && !state.met) { state.met = true; return startUseCase(M.useCases[0].id); }
    if (!state.walk) { if (state.guideOpen && !selectId) showGuide(); else closeDetailsSilently(); } else showWalk();
    writeHash();
    return render().then(() => { if (selectId) select(selectId); });
  }
  function closeDetailsSilently() { state.guideOpen = false; $('#details').hidden = true; state.selected = null; state.riskPanel = null; panel = null; }
  document.querySelectorAll('.views button').forEach((b) => b.addEventListener('click', () => switchView(b.dataset.view)));

  function writeHash() {
    const p = new URLSearchParams();
    p.set('view', state.view);
    if (state.focus) p.set('unit', state.focus);
    if (state.selected) p.set('focus', state.selected);
    if (state.walk && state.walk.kind === 'flow') p.set('flow', state.walk.id);
    if (state.walk && state.walk.kind === 'usecase') p.set('usecase', state.walk.id);
    if (state.board && !state.walk) p.set('board', state.board.id || state.board.type);
    if (state.unfold != null) p.set('modules', state.unfold ? '1' : '0');
    if (state.view === 'service' && M.components.some((c) => c.kind === 'area')) p.set('areas', state.areas ? '1' : '0');
    if (state.view === 'service' && state.expanded.size) p.set('open', [...state.expanded].join(','));
    if (state.guideOpen) p.set('guide', '1');
    if (state.walk && state.walk.kind === 'path') p.set('path', state.walk.id);
    if (state.walk && state.walk.kind === 'endpoint') p.set('request', state.walk.id);
    if (state.walk && hasMap(state.walk)) p.set('seq', state.walk.seq ? '1' : '0');
    if (state.isolate) p.set('isolate', state.isolate);
    if (state.riskPanel === 'list') p.set('risks', '1');
    else if (state.riskPanel) p.set('risk', state.riskPanel);
    const h = '#' + p.toString();
    if (location.hash !== h) { lastHash = h; history.replaceState(null, '', h); }
  }
  // The guide greets the reader once, when there is one and there is room for it beside the map.
  let greeted = false;
  function firstOpen() { const go = !greeted && Boolean(M.guide) && window.innerWidth > 1100; greeted = true; return go; }
  let lastHash = '';
  /** Read the URL: returns what to do once the view is drawn. */
  function readHash() {
    const p = new URLSearchParams(location.hash.slice(1));
    const v = p.get('view');
    if (v && VIEWS[v]) state.view = v;
    state.focus = p.get('unit') && comps.get(p.get('unit')) ? p.get('unit') : null;
    state.isolate = p.get('isolate') && comps.get(p.get('isolate')) ? p.get('isolate') : null;
    if (p.has('modules')) state.unfold = p.get('modules') === '1';
    if (p.has('areas')) state.areas = p.get('areas') === '1' && M.components.some((c) => c.kind === 'area');
    if (p.has('open')) state.expanded = new Set(p.get('open').split(',').filter((id) => comps.has(id)));
    const bd = p.get('board');
    state.board = state.view !== 'dataflow' || !bd ? null : bd === 'entities' ? { type: 'entities' } : lifecycleById.has(bd) ? { type: 'lifecycle', id: bd } : null;
    const th = p.get('theme');
    if (normTheme(th)) { state.theme = normTheme(th); document.documentElement.dataset.theme = state.theme; readColors(); cy.style(styles()); }
    const ed = p.get('editor');
    if (ed && EDITORS[ed]) { state.editor = ed; if (store) store.setItem('archimaps.editor', ed); }
    const seq = p.has('seq') ? p.get('seq') === '1' : null;
    const fl = p.get('flow') && M.flows.find((f) => f.id === p.get('flow'));
    const pa = p.get('path') && p.get('path').split('|');
    return { usecase: p.get('usecase'), request: p.get('request'), guide: p.get('guide') === '1' || (!location.hash.slice(1).match(/(focus|flow|usecase|request|path|risk|risks|board)=/) && firstOpen()), focus: p.get('focus'), flow: fl, path: pa && pa.length === 2 && comps.get(pa[0]) && comps.get(pa[1]) ? pa : null, seq, risk: p.get('risk') && riskById.get(p.get('risk')) ? p.get('risk') : null, risks: p.get('risks') === '1' };
  }
  function applyHash() {
    const h = readHash();
    state.walk = null;
    state.picking = null;
    state.impact = null;
    closeDetailsSilently();
    let go;
    if (h.usecase) go = startUseCase(h.usecase) || render();
    else if (h.request) go = startRequest(h.request) || render();
    else if (h.flow) go = startFlow(h.flow);
    else if (h.path) go = runPath(h.path[0], h.path[1]);
    else go = render();
    return Promise.resolve(go).then(() => {
      if (h.seq !== null && state.walk && state.walk.seq !== h.seq) toggleSeq();
      if (h.focus && comps.get(h.focus) && !state.walk) goTo(h.focus);
      if (h.risk && !state.walk) showRisk(h.risk);
      else if (h.risks && !state.walk) showRisks();
      else if (h.guide && !h.focus && !state.walk) showGuide();
      else if (state.board && state.board.type === 'lifecycle') showLifecycle(state.board.id);
    });
  }

  // ------------------------------------------------------------------ search
  const sInput = $('#search');
  const sList = $('#search-results');
  let sItems = [];
  let sIdx = 0;
  function searchIndex(c) {
    return [c.name, c.id, c.kind, ...(c.tech || []), c.responsibilities || '', ...(c.interfaces || []).map((i) => i.path), ...(c.evidence || []).map((e) => e.file), ...(c.rules || []).map((r) => r.text), ...((c.properties && c.properties.members) || []), ...((c.properties && c.properties.keyFiles) || []).map((f) => f.file), ...(c.env || []).map((v) => v.name), ...(c.entities || []).map((e) => e.name)].join(' ').toLowerCase();
  }
  // Requests, use cases and flows are found too, and open as a sequence.
  const INDEX = [
    ...M.components.map((c) => [c, searchIndex(c)]),
    ...(M.useCases || []).map((u) => [{ id: u.id, name: u.name, kind: 'actor', walk: () => startUseCase(u.id), meta: `Use case · ${u.steps.length} steps` }, `${u.name} ${u.trigger || ''} use case`.toLowerCase()]),
    ...M.flows.map((f) => [{ id: f.id, name: f.name, kind: 'actor', walk: () => startFlow(f), meta: `Flow · ${f.steps.length} steps` }, `${f.name} flow`.toLowerCase()]),
    ...REQUESTS.map((r) => { const name = `${r.iface.method || r.iface.type} ${r.iface.path}`; return [{ id: requestKey(r.unit.id, r.iface), name, kind: 'actor', walk: () => walkEndpoint(r.unit.id, r.n), meta: `Request · ${r.unit.name}` }, `${name} request`.toLowerCase()]; }),
  ];
  function runSearch() {
    const q = sInput.value.trim().toLowerCase();
    cy.nodes().removeClass('search-hit');
    if (!q) { sList.hidden = true; return; }
    const terms = q.split(/\s+/);
    sItems = INDEX.filter(([c, idx]) => !(state.picking && c.walk) && terms.every((t) => idx.includes(t))).map(([c]) => c)
      .sort((a, b) => (b.name.toLowerCase().includes(q) ? 1 : 0) - (a.name.toLowerCase().includes(q) ? 1 : 0) || (b.name.toLowerCase().startsWith(q) ? 1 : 0) - (a.name.toLowerCase().startsWith(q) ? 1 : 0) || a.name.localeCompare(b.name)).slice(0, 30);
    sIdx = 0;
    sList.innerHTML = sItems.length
      ? sItems.map((c, i) => `<li role="option" data-id="${esc(c.id)}" aria-selected="${i === 0}"><span class="r-icon">${I.iconSvg(c.kind, colors.icon, 26)}</span><span><span class="r-name">${esc(c.name)}</span><br><span class="r-meta">${c.meta ? esc(c.meta) : `${esc(kindLabel(c.kind))} · ${esc(c.confidence)}`}${c.parent && comps.get(c.parent) ? ' · in ' + esc(comps.get(c.parent).name) : ''}</span></span></li>`).join('')
      : '<li class="r-empty">Nothing matches.</li>';
    sList.hidden = false;
    sItems.forEach((c) => cy.getElementById(c.id).addClass('search-hit'));
  }
  sInput.addEventListener('input', runSearch);
  sInput.addEventListener('keydown', (ev) => {
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault();
      sIdx = Math.max(0, Math.min(sItems.length - 1, sIdx + (ev.key === 'ArrowDown' ? 1 : -1)));
      sList.querySelectorAll('li').forEach((li, i) => li.setAttribute('aria-selected', String(i === sIdx)));
    } else if (ev.key === 'Enter' && sItems[sIdx]) { pick(sItems[sIdx].id); }
    else if (ev.key === 'Escape') { sInput.value = ''; runSearch(); sInput.blur(); }
  });
  sList.addEventListener('mousedown', (ev) => { const li = ev.target.closest('[data-id]'); if (li) { ev.preventDefault(); pick(li.dataset.id); } });
  sInput.addEventListener('blur', () => setTimeout(() => (sList.hidden = true), 120));
  function pick(id) {
    sList.hidden = true;
    sInput.blur();
    const hit = sItems.find((c) => c.id === id);
    if (hit && hit.walk) return hit.walk();
    if (state.picking) return runPath(state.picking, id);
    goTo(id);
  }

  // ------------------------------------------------------------------ ledger
  const ledger = $('#ledger');
  const LEDGER_TABS = [
    ['validation', 'Validation', () => (M.validation ? (M.validation.rejected || []).length + (M.validation.downgraded || []).length : 0)],
    ['unknowns', 'Unknowns', () => (M.unknowns || []).length],
    ['limitations', 'Limitations', () => (M.limitations || []).length],
    ['changes', 'Changes', () => (M.changelog && M.changelog.changed ? M.changelog.added.components.length + M.changelog.added.relations.length + M.changelog.removed.components.length + M.changelog.removed.relations.length + M.changelog.changed.length : 0)],
  ];
  let ledgerTab = 'validation';
  function renderLedger() {
    $('#ledger-tabs').innerHTML = LEDGER_TABS.map(([k, label, n]) => `<button data-tab="${k}" aria-selected="${k === ledgerTab}">${label}<span class="n">${n() || ''}</span></button>`).join('');
    const V = M.validation || {};
    const S = V.summary || {};
    const body = {
      validation: () => `
        <div class="summary-grid">
          <div class="tile"><b>${(S.byConfidence || {}).confirmed || 0}</b><span>confirmed components and relations</span></div>
          <div class="tile"><b>${(S.byConfidence || {}).inferred || 0}</b><span>inferred</span></div>
          <div class="tile"><b>${(S.byConfidence || {}).unverified || 0}</b><span>unverified</span></div>
          ${S.claims ? `<div class="tile"><b>${Object.values(S.claims).reduce((a, b) => a + b, 0)}</b><span>explanations by the analyst</span></div>` : ''}
          <div class="tile"><b>${S.droppedEvidence || 0}</b><span>evidence entries dropped</span></div>
        </div>
        <p class="note">Every component and relation was checked against the source tree: cited files must exist and quoted lines must match (±3 lines). Runtime relations supported only by import statements are downgraded, because imports prove code dependency, not communication. The analyst's explanations (rules, cautions, guide, steps) cite a line that exists, but their wording is not machine-checked. Rules: ${esc(V.rules || '')}.</p>
        ${table('Rejected', V.rejected, ['id', 'type', 'reason'])}
        ${table('Downgraded', V.downgraded, ['id', 'type', 'from', 'to', 'reason'])}
        ${table('Suppressed by analyst', V.suppressed, ['id', 'reason'])}
        ${table('Dropped evidence', V.droppedEvidence, ['owner', 'file', 'line', 'reason'])}
        ${V.warnings && V.warnings.length ? `<h3>Warnings</h3><ul class="plain">${V.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>` : ''}
        ${V.schemaErrors && V.schemaErrors.length ? `<h3>Schema</h3><ul class="plain">${V.schemaErrors.map((w) => `<li><code>${esc(w)}</code></li>`).join('')}</ul>` : ''}`,
      unknowns: () => (M.unknowns || []).length
        ? `<table><thead><tr><th>Subject</th><th>Why it is unknown</th><th>Where</th></tr></thead><tbody>${M.unknowns.map((u) => `<tr><td>${esc(u.subject)}</td><td>${esc(u.reason)}</td><td>${(u.evidence || []).slice(0, 2).map((e) => `<code>${esc(evLoc(e))}</code>`).join('<br>')}</td></tr>`).join('')}</tbody></table>`
        : '<p class="note">Nothing was left unresolved.</p>',
      limitations: () => `<ul class="plain">${(M.limitations || []).map((l) => `<li>${esc(l)}</li>`).join('')}</ul>`,
      changes: () => {
        const C = M.changelog || {};
        if (C.firstRun) return '<p class="note">First map of this project — no previous version to compare with.</p>';
        return `<p class="note">${esc(C.summary || '')}</p>
          ${listBlock('Added components', C.added && C.added.components)}${listBlock('Removed components', C.removed && C.removed.components)}
          ${listBlock('Added relations', C.added && C.added.relations)}${listBlock('Removed relations', C.removed && C.removed.relations)}
          ${table('Changed', C.changed, ['id', 'field', 'from', 'to'])}`;
      },
    }[ledgerTab]();
    $('#ledger-body').innerHTML = body;
  }
  function table(title, rows, cols) {
    if (!rows || !rows.length) return '';
    return `<h3>${esc(title)} · ${rows.length}</h3><table><thead><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${rows.slice(0, 200).map((r) => `<tr>${cols.map((c) => `<td>${c === 'id' || c === 'file' || c === 'owner' ? `<code>${esc(fmt(r[c]))}</code>` : esc(fmt(r[c]))}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
  }
  function listBlock(title, list) { return list && list.length ? `<h3>${esc(title)} · ${list.length}</h3><ul class="plain">${list.map((x) => `<li><code>${esc(x)}</code></li>`).join('')}</ul>` : ''; }
  function fmt(v) { return Array.isArray(v) ? v.join(', ') : v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : v; }
  $('#btn-ledger').addEventListener('click', () => { renderLedger(); ledger.showModal(); });
  $('#ledger-close').addEventListener('click', () => ledger.close());
  ledger.addEventListener('click', (ev) => { if (ev.target === ledger) ledger.close(); });
  $('#ledger-tabs').addEventListener('click', (ev) => { const b = ev.target.closest('[data-tab]'); if (b) { ledgerTab = b.dataset.tab; renderLedger(); } });
  const badgeN = (M.unknowns || []).length + ((M.validation && M.validation.rejected) || []).length;
  if (badgeN) { $('#ledger-badge').hidden = false; $('#ledger-badge').textContent = badgeN; }

  // ------------------------------------------------------------------ controls
  $('#zoom-in').addEventListener('click', () => (fitted = null) || cy.animate({ zoom: { level: cy.zoom() * 1.25, renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 } }, duration: 160 }));
  $('#zoom-out').addEventListener('click', () => (fitted = null) || cy.animate({ zoom: { level: cy.zoom() / 1.25, renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 } }, duration: 160 }));
  $('#zoom-fit').addEventListener('click', () => { fitted = 'all'; cy.animate({ fit: { padding: FIT_PAD }, duration: 260 }); });
  $('#relayout').addEventListener('click', () => render());
  $('#labels').addEventListener('click', () => { state.labels = !labelsOn(); applyLabels(); });
  $('#btn-motion').addEventListener('click', () => { state.motion = !state.motion; if (store) store.setItem('archimaps.motion', state.motion ? 'on' : 'off'); updateMotion(); });
  $('#btn-theme').addEventListener('click', toggleTheme);
  function applyTheme(t, persist) {
    state.theme = t;
    document.documentElement.dataset.theme = t;
    if (persist && store) store.setItem('archimaps.theme', t);
    readColors();
    cy.style(styles());
    renderFilters(); renderLegend(); renderSeq(); drawOrnaments();
    if (panel && !$('#details').hidden) panel();
  }
  function toggleTheme() { applyTheme(state.theme === 'dark' ? 'light' : 'dark', true); }
  // follow the operating system until the reader picks a theme themselves
  if (darkQuery && darkQuery.addEventListener) darkQuery.addEventListener('change', () => { if (!(store && normTheme(store.getItem('archimaps.theme')))) applyTheme(systemTheme(), false); });

  document.addEventListener('keydown', (ev) => {
    if ((ev.target.matches && ev.target.matches('input, textarea, select')) || ledger.open || ev.metaKey || ev.ctrlKey || ev.altKey) return;
    const k = ev.key;
    if (k === '/') { ev.preventDefault(); sInput.focus(); }
    else if (['1', '2', '3', '4'].includes(k)) switchView(['system', 'service', 'dataflow', 'infra'][Number(k) - 1]);
    else if (k === 'Escape') {
      if (state.picking) cancelPicking();
      else if (state.impact) { state.impact = null; clearHighlight(); if (state.selected && comps.get(state.selected)) select(state.selected, { center: false }); else closeDetails(); }
      else if (state.walk) closeWalk();
      else closeDetails();
    } else if (state.walk && (k === 'ArrowRight' || k === 'ArrowDown' || k === 'j')) { ev.preventDefault(); setStep(state.walk.step + 1); }
    else if (state.walk && (k === 'ArrowLeft' || k === 'ArrowUp' || k === 'k')) { ev.preventDefault(); setStep(state.walk.step - 1); }
    else if ((k === 's' || k === 'S') && state.walk) toggleSeq();
    else if (k === 'i' || k === 'I') { if (state.isolate || state.selected) toggleIsolate(state.isolate ? null : state.selected); }
    else if (k === 'g' || k === 'G') $('#btn-guide').click();
    else if ((k === 'r' || k === 'R') && RISKS.length) { if (state.riskPanel) closeDetails(); else showRisks(); }
    else if (k === 'f' || k === 'F') $('#zoom-fit').click();
    else if (k === 't' || k === 'T') toggleTheme();
    else if (k === 'm' || k === 'M') $('#btn-motion').click();
    else if (k === 'l' || k === 'L') render();
    else if (k === '+' || k === '=') $('#zoom-in').click();
    else if (k === '-') $('#zoom-out').click();
  });

  // ------------------------------------------------------------------ brand mark: Archimedean spiral r = a·θ around the fulcrum
  (function spiral() {
    const turns = 3, rMax = 14.2, a = rMax / (2 * Math.PI * turns), t0 = 3.6 / a;
    let d = '';
    for (let t = t0; t <= 2 * Math.PI * turns + 1e-9; t += 0.04) {
      const r = a * t;
      d += (d ? 'L' : 'M') + (16 + r * Math.cos(t)).toFixed(2) + ' ' + (16 + r * Math.sin(t)).toFixed(2);
    }
    document.getElementById('spiral').setAttribute('d', d);
  })();
  // interface glyphs
  document.querySelectorAll('[data-ui]').forEach((el) => { el.innerHTML = I.uiSvg(el.dataset.ui, Number(el.dataset.size) || 18); });

  // ------------------------------------------------------------------ boot
  $('#project-name').textContent = M.project.name + (M.project.description ? ' — ' + M.project.description : '');
  $('#project-name').title = M.project.description || M.project.name;
  renderStats();
  const start = () => { applyHash().then(renderEditorPick); };
  renderEditorPick();
  // wait for embedded fonts so canvas labels use them from the first frame
  if (document.fonts && document.fonts.ready) Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 600))]).then(start);
  else start();
  window.addEventListener('hashchange', () => { if (location.hash !== lastHash) applyHash(); });
})();
