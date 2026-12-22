// Implementation-level knowledge: what the analyst explains about the code beyond boxes and arrows.
//   guide        how to read this repository: overview, concepts, decisions, where to change what, where to start
//   areas        business areas: groups of files that cut across folders (component kind `area`)
//   useCases     what the code does when something happens, step by step, each step at a file:line
//   lifecycles   the states of an entity and what moves it between them
//   rules, cautions, env    on a component, through `annotations`
// Every claim cites evidence; the Validation Engine drops the ones that do not hold (rules G1, U1, A1, L1).
import { slug, uniq } from './util.mjs';

const UNIT_KINDS = new Set(['service', 'frontend', 'application', 'library', 'function']);
export const GUIDE_LISTS = ['concepts', 'decisions', 'changes', 'readFirst'];
export const PERSPECTIVES = ['system', 'service', 'dataflow', 'infra'];

const list = (x) => (Array.isArray(x) ? x.filter((i) => i && typeof i === 'object') : []);
const plain = (s) => slug(String(s).normalize('NFD').replace(/\p{M}/gu, '')); // "Apuração" -> apuracao
export const areaId = (a) => a.id || `area:${plain(a.name || 'area')}`;
export const useCaseId = (u) => u.id || `usecase:${plain(u.name || 'use-case')}`;
export const lifecycleId = (l) => l.id || `lifecycle:${plain(l.name || 'lifecycle')}`;

/** Every object in the overlay that carries an `evidence` list, with the id and type of the item it belongs to. */
export function* insightClaims(overlay) {
  for (const k of GUIDE_LISTS) for (const c of list(overlay?.guide?.[k])) yield { id: `guide:${k}/${c.name || c.title || c.task || '?'}`, type: 'guide', claim: c };
  for (const [id, a] of Object.entries(overlay?.annotations || {})) {
    for (const c of [...list(a.rules), ...list(a.cautions)]) yield { id, type: 'annotation', claim: c };
    for (const v of Object.values(a.env || {})) if (v && typeof v === 'object' && v.evidence) yield { id, type: 'annotation', claim: v };
  }
  for (const a of list(overlay?.areas)) for (const c of [a, ...list(a.rules), ...list(a.cautions)]) if (c.evidence) yield { id: areaId(a), type: 'area', claim: c };
  for (const u of list(overlay?.useCases)) for (const s of list(u.steps)) yield { id: useCaseId(u), type: 'use case', claim: s };
  for (const l of list(overlay?.lifecycles)) for (const t of [l, ...list(l.transitions)]) if (t.evidence || t.from) yield { id: lifecycleId(l), type: 'lifecycle', claim: t };
}

/** Glob over repository paths: `**` crosses folders, `*` does not; a plain folder matches everything inside it. */
export function pathMatcher(glob) {
  const g = String(glob).replace(/^\.\//, '').replace(/\/$/, '');
  if (!/[*{]/.test(g)) return (f) => f === g || f.startsWith(g + '/');
  let re = '';
  for (let i = 0; i < g.length; i++) {
    if (g.startsWith('**/', i)) (re += '(?:.*/)?'), (i += 2);
    else if (g.startsWith('**', i)) (re += '.*'), i++;
    else if (g[i] === '*') re += '[^/]*';
    else if (g[i] === '{') re += '(?:';
    else if (g[i] === '}') re += ')';
    else if (g[i] === ',' && g.lastIndexOf('{', i) > g.lastIndexOf('}', i)) re += '|';
    else re += g[i].replace(/[.+?^$()|[\]\\]/g, '\\$&');
  }
  const x = new RegExp(`^${re}$`);
  return (f) => x.test(f);
}

/**
 * Turn the analyst's areas into components, and measure the imports between them from the code index.
 * A file belongs to the first area that lists it, so the counts never add up twice.
 */
export function buildAreas(overlay, model, codeIndex) {
  const areas = list(overlay?.areas);
  const out = { components: [], relations: [], warnings: [] };
  if (!areas.length) return out;
  const firstRoot = model.project.roots[0].id;
  const units = model.components.filter((c) => UNIT_KINDS.has(c.kind));
  const owner = new Map(); // root|file -> area id
  for (const a of areas) {
    const id = areaId(a);
    const root = a.root || firstRoot;
    const files = codeIndex?.files?.[root] || [];
    const members = [];
    for (const g of [].concat(a.files || [])) {
      const hit = files.filter(pathMatcher(g));
      if (!hit.length) out.warnings.push(`${id}: "${g}" matches no source file (A1)`);
      for (const f of hit) if (!owner.has(`${root}|${f}`)) (owner.set(`${root}|${f}`, id), members.push(f));
    }
    const parent = a.unit || units.filter((u) => (u.root || firstRoot) === root && members.length && members.every((f) => u.properties.path === '.' || f.startsWith(u.properties.path + '/'))).sort((x, y) => y.properties.path.length - x.properties.path.length)[0]?.id;
    out.components.push({
      id, name: a.name, kind: 'area', ...(parent ? { parent } : {}), root, tech: [],
      responsibilities: a.responsibilities || a.description,
      confidence: 'inferred', origin: 'analyst',
      rationale: a.rationale || 'A business area: the analyst grouped these files by what they do for the product. The files and the imports between areas are read from the code.',
      evidence: a.evidence || [], rules: list(a.rules), cautions: list(a.cautions),
      properties: { files: members.length, members: members.sort() },
    });
  }
  // The files are the proof of an area: without a citation, point at the ones the rest of the code imports most.
  const uses = new Map();
  for (const [root, , to] of codeIndex?.imports || []) uses.set(`${root}|${to}`, (uses.get(`${root}|${to}`) || 0) + 1);
  for (const c of out.components)
    if (!c.evidence.length)
      c.evidence = [...c.properties.members].sort((x, y) => (uses.get(`${c.root}|${y}`) || 0) - (uses.get(`${c.root}|${x}`) || 0) || (x < y ? -1 : 1)).slice(0, 3).map((file) => ({ root: c.root, file, line: 1, extractor: 'scanner:files' }));
  const pairs = new Map();
  for (const [root, from, to, line] of codeIndex?.imports || []) {
    const a = owner.get(`${root}|${from}`);
    const b = owner.get(`${root}|${to}`);
    if (!a || !b || a === b) continue;
    const p = pairs.get(`${a}|${b}`) || pairs.set(`${a}|${b}`, { a, b, evidence: [], count: 0 }).get(`${a}|${b}`);
    p.count++;
    if (p.evidence.length < 8) p.evidence.push({ root, file: from, line, extractor: 'scanner:imports' });
  }
  for (const p of pairs.values())
    out.relations.push({ id: `code-dependency:${p.a}->${p.b}`, kind: 'code-dependency', from: p.a, to: p.b, mode: 'sync', confidence: 'confirmed', origin: 'scanner', labels: ['import'], count: p.count, evidence: p.evidence, ...(p.count > p.evidence.length ? { evidenceMore: p.count - p.evidence.length } : {}) });
  return out;
}

/** Copy the analyst's guide, use cases and lifecycles into the model, normalized. */
export function applyInsights(model, overlay) {
  if (!overlay) return;
  if (overlay.guide && typeof overlay.guide === 'object') {
    const g = {};
    if (overlay.guide.overview) g.overview = String(overlay.guide.overview);
    const views = Object.fromEntries(PERSPECTIVES.filter((p) => overlay.guide.perspectives?.[p]).map((p) => [p, String(overlay.guide.perspectives[p])]));
    if (Object.keys(views).length) g.perspectives = views;
    for (const k of GUIDE_LISTS) if (list(overlay.guide[k]).length) g[k] = list(overlay.guide[k]);
    if (Object.keys(g).length) model.guide = g;
  }
  if (list(overlay.useCases).length) model.useCases = list(overlay.useCases).map((u) => ({ ...u, id: useCaseId(u), confidence: u.confidence || 'confirmed', origin: 'analyst', steps: list(u.steps) }));
  if (list(overlay.lifecycles).length) model.lifecycles = list(overlay.lifecycles).map((l) => ({ ...l, id: lifecycleId(l), origin: 'analyst', transitions: list(l.transitions) }));
}

/** The most specific module or unit whose folder holds a file. */
export function ownerIndex(components, firstRoot) {
  const owners = components.filter((c) => c.properties?.path && (c.kind === 'module' || UNIT_KINDS.has(c.kind)));
  return (root, file) => {
    let best = null;
    for (const c of owners) {
      const p = c.properties.path;
      if ((c.root || firstRoot) !== (root || firstRoot) || !(p === '.' || file === p || file.startsWith(p + '/'))) continue;
      if (!best || (p === '.' ? 0 : p.length) > (best.properties.path === '.' ? 0 : best.properties.path.length)) best = c;
    }
    return best;
  };
}

/**
 * Validate the implementation-level items in place, on already validated components.
 *   G1  a rule, caution, concept, decision, change or reading entry needs valid evidence     -> dropped, listed as rejected
 *   U1  a use-case step needs valid evidence; its component comes from the file when missing -> step dropped; < 2 steps: rejected
 *   A1  an area must own at least one source file                                            -> rejected
 *   L1  a transition needs evidence and two listed states                                    -> transition dropped; none left: rejected
 */
export function validateInsights(model, components, { checkList, report }) {
  const firstRoot = model.project?.roots?.[0]?.id;
  const ids = new Set(components.map((c) => c.id));
  const claims = (items, owner, type, label) =>
    (items || []).map((c) => ({ ...c, evidence: checkList(c.evidence, owner) })).filter((c) => {
      const text = label(c);
      if (c.evidence.length && text) return true;
      report.rejected.push({ id: `${owner}${text ? `: ${String(text).slice(0, 60)}` : ''}`, type, reason: text ? 'no valid evidence (G1)' : 'empty claim (G1)' });
      return false;
    });
  const known = (c, owner) => {
    if (!c.components) return c;
    const missing = c.components.filter((id) => !ids.has(id));
    if (missing.length) report.warnings.push(`${owner}: unknown component(s) ${missing.join(', ')}; dropped (G1)`);
    return { ...c, components: c.components.filter((id) => ids.has(id)) };
  };

  for (const c of components) {
    for (const k of ['rules', 'cautions'])
      if (c[k]) {
        c[k] = claims(c[k], c.id, k === 'rules' ? 'rule' : 'caution', (x) => x.text);
        if (!c[k].length) delete c[k];
      }
    for (const v of c.env || []) v.reads = checkList(v.reads, `${c.id} env ${v.name}`);
    for (const e of c.entities || []) if (e.references) e.references = e.references.map((r) => ({ ...r, evidence: checkList(r.evidence, `${c.id} entity ${e.name}`) })).filter((r) => r.evidence.length);
  }

  const out = {};
  if (model.guide) {
    out.guide = { ...model.guide };
    for (const k of GUIDE_LISTS) {
      if (!model.guide[k]) continue;
      out.guide[k] = claims(model.guide[k], `guide:${k}`, 'guide', (x) => x.name || x.title || x.task).map((x) => known(x, `guide:${k}`));
      if (!out.guide[k].length) delete out.guide[k];
    }
  }

  const ownerOf = ownerIndex(components, firstRoot);
  const seen = new Set();
  const once = (x, type) => {
    if (!seen.has(x.id)) return seen.add(x.id), true;
    report.rejected.push({ id: x.id, type, reason: 'duplicate id (D1)' });
    return false;
  };
  if (model.useCases) {
    out.useCases = [];
    for (const u of model.useCases) {
      if (!once(u, 'use case')) continue;
      const steps = [];
      for (const [i, s] of u.steps.entries()) {
        const evidence = checkList(s.evidence, `${u.id} step ${i + 1}`);
        if (!evidence.length || !s.title) {
          report.warnings.push(`${u.id}: step ${i + 1} ${s.title ? `"${s.title}" has no valid evidence` : 'has no title'}; dropped (U1)`);
          continue;
        }
        let component = s.component;
        if (component && !ids.has(component)) {
          report.warnings.push(`${u.id}: step ${i + 1} names unknown component "${component}"; taken from its file instead (U1)`);
          component = null;
        }
        component ||= ownerOf(evidence[0].root, evidence[0].file)?.id;
        steps.push({ ...s, evidence, ...(component ? { component } : {}) });
      }
      if (steps.length < 2) {
        report.rejected.push({ id: u.id, type: 'use case', reason: 'fewer than two steps with valid evidence (U1)' });
        continue;
      }
      let confidence = ['confirmed', 'inferred', 'unverified'].includes(u.confidence) ? u.confidence : 'unverified';
      if (confidence === 'inferred' && !u.rationale) {
        report.downgraded.push({ id: u.id, type: 'use case', from: 'inferred', to: 'unverified', reason: 'inferred without rationale (C2)' });
        confidence = 'unverified';
      } else if (confidence === 'confirmed' && steps.length < u.steps.length) {
        report.downgraded.push({ id: u.id, type: 'use case', from: 'confirmed', to: 'inferred', reason: 'some steps had no valid evidence (U1)' });
        confidence = 'inferred';
        u.rationale ||= `${u.steps.length - steps.length} step(s) were dropped because their evidence did not hold.`;
      }
      out.useCases.push({ ...u, steps, confidence });
    }
  }
  if (model.lifecycles) {
    out.lifecycles = [];
    for (const l of model.lifecycles) {
      if (!once(l, 'lifecycle')) continue;
      const states = uniq((l.states || []).map((s) => (typeof s === 'string' ? s : s?.name)).filter(Boolean));
      const transitions = l.transitions
        .map((t) => ({ ...t, evidence: checkList(t.evidence, `${l.id} ${t.from} → ${t.to}`) }))
        .filter((t) => {
          const ok = t.evidence.length && states.includes(t.from) && states.includes(t.to);
          if (!ok) report.warnings.push(`${l.id}: transition ${t.from} → ${t.to} ${t.evidence.length ? 'uses a state that is not listed' : 'has no valid evidence'}; dropped (L1)`);
          return ok;
        });
      if (!transitions.length) {
        report.rejected.push({ id: l.id, type: 'lifecycle', reason: 'no valid transition (L1)' });
        continue;
      }
      out.lifecycles.push({ ...l, states, transitions, ...(l.evidence ? { evidence: checkList(l.evidence, l.id) } : {}) });
    }
  }
  return out;
}

/** How much of the implementation is explained: what a reader still has to find out alone. */
export function coverage(model) {
  const units = model.components.filter((c) => UNIT_KINDS.has(c.kind));
  const unitIds = new Set(units.map((c) => c.id));
  const modules = model.components.filter((c) => c.kind === 'module' && unitIds.has(c.parent));
  const done = (l) => l.filter((c) => c.responsibilities).length;
  const missing = [];
  if (!model.guide?.overview) missing.push('guide.overview');
  for (const k of GUIDE_LISTS) if (!model.guide?.[k]?.length) missing.push(`guide.${k}`);
  if (!model.useCases?.length) missing.push('useCases');
  if (modules.length >= 4 && !model.components.some((c) => c.kind === 'area')) missing.push('areas');
  if (units.length && !model.components.some((c) => c.rules?.length)) missing.push('rules');
  return {
    units: `${done(units)}/${units.length}`,
    modules: `${done(modules)}/${modules.length}`,
    undocumentedModules: modules.filter((c) => !c.responsibilities).map((c) => c.id),
    areas: model.components.filter((c) => c.kind === 'area').length,
    useCases: model.useCases?.length || 0,
    lifecycles: model.lifecycles?.length || 0,
    missing,
  };
}
