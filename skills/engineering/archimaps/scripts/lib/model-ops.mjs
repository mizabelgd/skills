// Architecture Model operations: overlay merge, declared config, changelog, staleness.
import { traceRequests } from './requests.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { mergeEvidence, sha1, byId, uniq, slug } from './util.mjs';
import { RULES, SEVERITIES } from './risk-rules.mjs';
import { makeEvidenceChecker } from './validate.mjs';
import { applyInsights, buildAreas, claimsToCheck, insightClaims } from './insights.mjs';

const UNIT_KINDS = ['service', 'frontend', 'application', 'library', 'function'];

/**
 * Merge the deterministic base model with the analyst overlay (.archimaps/analysis.json)
 * and the user's declarations (.archimaps/config.json).
 */
export function mergeModel(base, overlay = null, config = null) {
  const { codeIndex, ...rest } = base; // measured into area relations below; never part of the model
  const model = structuredClone(rest);
  const notes = { suppressed: [], unmatchedSuppress: [], duplicates: [], orphanAnnotations: [], unevidencedAnnotations: [], declared: 0, analystComponents: 0, analystRelations: 0, analystFlows: 0, analystRisks: 0 };
  model.risks ||= [];
  const comps = new Map(model.components.map((c) => [c.id, c]));
  const rels = new Map(model.relations.map((r) => [r.id, r]));

  if (overlay) {
    if (overlay.project?.description) model.project.description = overlay.project.description;
    for (const s of overlay.suppress || []) {
      if (!s?.id || !s.reason) continue;
      const question = /^unknown:\s*(.+)$/.exec(s.id)?.[1];
      if (question && model.unknowns.some((u) => u.subject === question)) {
        model.unknowns = model.unknowns.filter((u) => u.subject !== question);
        notes.suppressed.push({ id: s.id, reason: s.reason, by: 'analyst' });
        continue;
      }
      const target = comps.get(s.id) || rels.get(s.id) || model.flows.find((f) => f.id === s.id) || model.risks.find((k) => k.id === s.id);
      if (!target) {
        notes.unmatchedSuppress.push({ id: s.id, reason: s.reason });
        continue;
      }
      if (s.id.startsWith('unresolved:')) {
        const froms = base.relations.filter((r) => r.to === s.id).map((r) => comps.get(r.from)?.name);
        model.unknowns = model.unknowns.filter((u) => !froms.some((f) => u.subject === `${f} → ${target.tech?.[0]}`));
      }
      comps.delete(s.id);
      rels.delete(s.id);
      model.flows = model.flows.filter((f) => f.id !== s.id);
      model.risks = model.risks.filter((k) => k.id !== s.id);
      notes.suppressed.push({ id: s.id, reason: s.reason, by: 'analyst' });
    }
    for (const c of overlay.components || []) {
      if (!c?.id) continue;
      const prev = comps.get(c.id);
      if (prev) {
        comps.set(c.id, { ...prev, ...c, evidence: mergeEvidence(prev.evidence, c.evidence || []), confidence: c.confidence || prev.confidence, origin: prev.origin, properties: { ...prev.properties, ...(c.properties || {}) } });
      } else {
        const same = [...comps.values()].find((x) => x.origin !== 'analyst' && x.kind === c.kind && (x.parent || null) === (c.parent || null) && x.name.toLowerCase() === String(c.name).toLowerCase());
        if (same) notes.duplicates.push(`${c.id}: the scan already has "${same.name}" as ${same.id}; annotate that one instead of adding a second component`);
        comps.set(c.id, { tech: [], properties: {}, ...c, evidence: c.evidence || [], origin: 'analyst' });
        notes.analystComponents++;
      }
    }
    for (const r of overlay.relations || []) {
      if (!r?.from || !r?.to || !r?.kind) continue;
      const id = r.id || `${r.kind}:${r.from}->${r.to}`;
      const prev = rels.get(id);
      if (prev) rels.set(id, { ...prev, ...r, id, evidence: mergeEvidence(prev.evidence, r.evidence || []), origin: prev.origin, labels: uniq([...(prev.labels || []), ...(r.labels || [])]) });
      else {
        rels.set(id, { mode: r.kind === 'async-message' ? 'async' : 'sync', ...r, id, evidence: r.evidence || [], origin: 'analyst' });
        notes.analystRelations++;
      }
    }
    resolveTargets(comps, rels, model, notes);
    answerUnknowns(comps, rels, model, notes);
    const areas = buildAreas(overlay, base, codeIndex);
    for (const c of areas.components) if (!comps.has(c.id)) comps.set(c.id, c);
    for (const r of areas.relations) rels.set(r.id, r);
    notes.areaWarnings = areas.warnings;
    applyInsights(model, overlay);
    for (const [id, ann] of Object.entries(overlay.annotations || {})) {
      const target = comps.get(id) || rels.get(id);
      if (!target) {
        notes.orphanAnnotations.push(id);
        continue;
      }
      for (const k of ['responsibilities', 'description', 'layer', 'dataDescription', 'name']) if (ann[k]) target[k] = ann[k];
      if (ann.responsibilities && !(ann.evidence || []).length) notes.unevidencedAnnotations.push(id);
      if (ann.tech) target.tech = uniq([...(target.tech || []), ...ann.tech]).sort();
      if (ann.labels) target.labels = uniq([...(target.labels || []), ...ann.labels]);
      if (ann.evidence) target.evidence = mergeEvidence(target.evidence, ann.evidence);
      for (const k of ['rules', 'cautions']) if (Array.isArray(ann[k])) target[k] = [...(target[k] || []), ...ann[k]];
      for (const [name, v] of Object.entries(ann.env || {})) {
        const known = (target.env || []).find((x) => x.name === name);
        if (known) for (const k of ['purpose', 'ifMissing']) if (v?.[k]) known[k] = v[k];
        if (!known) notes.orphanAnnotations.push(`${id} env ${name}`);
      }
      target.annotatedBy = 'analyst';
    }
    for (const f of overlay.flows || []) {
      if (!f?.id) continue;
      model.flows = model.flows.filter((x) => x.id !== f.id);
      model.flows.push({ ...f, origin: 'analyst' });
      notes.analystFlows++;
    }
    for (const u of overlay.unknowns || []) model.unknowns.push({ ...u, origin: 'analyst' });
    for (const k of overlay.risks || []) {
      if (!k || typeof k !== 'object') continue;
      const risk = absorb(analystRisk(k), model, notes); // it may replace model.risks
      model.risks.push(risk);
      notes.analystRisks++;
    }
    for (const l of overlay.limitations || []) model.limitations.push(l);
  }

  if (config) {
    for (const [id, name] of Object.entries(config.names || {})) if (comps.get(id)) comps.get(id).name = name;
    for (const c of config.declare?.components || []) {
      if (!c?.id || !c.name || !c.kind) continue;
      const prev = comps.get(c.id);
      if (prev) continue; // discovered items win over declarations
      comps.set(c.id, { tech: [], ...c, evidence: c.evidence || [], confidence: 'declared', origin: 'declared', properties: { ...(c.properties || {}), declaredIn: '.archimaps/config.json' } });
      notes.declared++;
    }
    for (const r of config.declare?.relations || []) {
      if (!r?.from || !r?.to || !r?.kind) continue;
      const id = r.id || `${r.kind}:${r.from}->${r.to}`;
      if (rels.has(id)) continue;
      rels.set(id, { mode: r.kind === 'async-message' ? 'async' : 'sync', ...r, id, evidence: r.evidence || [], confidence: 'declared', origin: 'declared' });
      notes.declared++;
    }
  }

  followRenames(comps, base, model);
  traceRequests([...comps.values()], codeIndex);
  model.components = [...comps.values()].sort(byId);
  model.relations = [...rels.values()].sort(byId);
  model.flows.sort(byId);
  model.limitations = uniq(model.limitations);
  model.mergeNotes = notes;
  return model;
}

/** What the scanner named after a unit (its image, its open questions) follows the unit's new name. */
function followRenames(comps, base, model) {
  for (const was of base.components) {
    const now = comps.get(was.id);
    if (!now || !UNIT_KINDS.includes(was.kind) || now.name === was.name) continue;
    for (const c of comps.values()) if (c.origin === 'scanner' && c.kind === 'container' && c.name === `${was.name} image`) c.name = `${now.name} image`;
    for (const u of model.unknowns) if (u.origin !== 'analyst' && u.related?.[0] === was.id && u.subject.startsWith(`${was.name} `)) u.subject = now.name + u.subject.slice(was.name.length);
  }
}

/** The analyst names the store a unit reaches: the scanner's "target unknown" placeholder for the same technology goes away. */
function resolveTargets(comps, rels, model, notes) {
  const lower = (list) => (list || []).map((t) => String(t).toLowerCase());
  for (const c of [...comps.values()]) {
    if (!c.id.startsWith('unresolved:') || !(c.tech || []).length) continue;
    const into = [...rels.values()].filter((r) => r.to === c.id);
    const named = (r) => [...rels.values()].find((x) => x.origin === 'analyst' && x.confidence === 'confirmed' && x.from === r.from && x.kind === r.kind && !x.to.startsWith('unresolved:') && lower([...(comps.get(x.to)?.tech || []), x.protocol]).some((t) => lower(c.tech).includes(t)));
    const targets = into.map(named);
    if (!into.length || !targets.every(Boolean)) continue;
    comps.delete(c.id);
    for (const r of into) rels.delete(r.id);
    model.unknowns = model.unknowns.filter((u) => !into.some((r) => u.subject === `${comps.get(r.from)?.name} → ${c.tech[0]}`));
    model.risks = model.risks.filter((k) => !(k.components || []).includes(c.id) || k.rule !== 'OPS-UNRESOLVED-TARGET');
    notes.suppressed.push({ id: c.id, reason: `The analyst names the target: ${uniq(targets.map((x) => x.to)).join(', ')}`, by: 'analyst' });
  }
}

/** "X → PostgreSQL: no configuration was found" is no longer a question once the analyst proved what X reaches. */
function answerUnknowns(comps, rels, model, notes) {
  const inside = (id, unit) => {
    for (let c = comps.get(id); c; c = comps.get(c.parent)) if (c.id === unit) return true;
    return false;
  };
  model.unknowns = model.unknowns.filter((u) => {
    const what = u.origin !== 'analyst' && u.related?.[0] && (u.subject.match(/ → (.+)$/) || [])[1];
    if (!what) return true;
    const answer = [...rels.values()].find((r) => {
      if (r.origin !== 'analyst' || r.confidence !== 'confirmed' || r.kind !== 'runtime-call' || !inside(r.from, u.related[0])) return false;
      const to = comps.get(r.to);
      if (!to || to.id.startsWith('unresolved:')) return false;
      if (what === 'API') return ['external-api', 'service', 'gateway', 'application', 'function'].includes(to.kind) && !/grpc/i.test(r.protocol || '');
      return (to.tech || []).some((t) => t.toLowerCase() === what.toLowerCase());
    });
    if (answer) notes.suppressed.push({ id: `unknown: ${u.subject}`, reason: `The analyst names the target: ${answer.to}`, by: 'analyst' });
    return !answer;
  });
}

/**
 * An analyst risk that cites the line of a scanner finding explains that finding: one entry, with the places of both and the
 * higher severity, so that explaining a risk never lowers it.
 */
function absorb(risk, model, notes) {
  if (risk.category !== 'security') return risk;
  const first = model.project.roots[0].id;
  const at = (e) => `${e.root || first}/${e.file}:${e.line}`;
  const cited = new Set(risk.evidence.map(at));
  for (const r of model.risks.filter((x) => x.origin === 'scanner' && x.category === 'security' && x.evidence.some((e) => cited.has(at(e))))) {
    model.risks = model.risks.filter((x) => x !== r);
    risk.evidence = [...risk.evidence, ...r.evidence.filter((e) => !cited.has(at(e)))];
    risk.components = uniq([...risk.components, ...r.components]);
    if (SEVERITIES.indexOf(r.severity) < SEVERITIES.indexOf(risk.severity)) risk.severity = r.severity;
    notes.suppressed.push({ id: r.id, reason: `Explained by the analyst's risk "${risk.title}"`, by: 'analyst' });
  }
  return risk;
}

/**
 * An analyst risk in model form. A catalog rule keeps its catalog severity, category and texts (the
 * analyst adds detail and evidence); any other rule is an `AGENT-…` risk described by the analyst.
 */
export function analystRisk(k) {
  const catalog = RULES[k.rule];
  const rule = catalog ? k.rule : `AGENT-${String(k.rule || '').replace(/^AGENT-/i, '').toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-|-$/g, '') || slug(k.title || 'risk').toUpperCase()}`;
  const out = {
    id: k.id || `${rule}:${slug(k.title || '')}`,
    rule,
    severity: catalog ? catalog.severity : k.severity,
    category: catalog ? catalog.category : k.category || 'architecture',
    title: k.title || catalog?.title,
    ...(k.detail ? { detail: k.detail } : {}),
    why: k.why || catalog?.why,
    fix: k.fix || catalog?.fix,
    components: Array.isArray(k.components) ? k.components : [],
    confidence: k.confidence || 'confirmed',
    ...(k.rationale ? { rationale: k.rationale } : {}),
    origin: 'analyst',
    evidence: k.evidence || [],
  };
  for (const f of ['why', 'fix']) if (!out[f]) delete out[f];
  return out;
}

/** Compute a changelog between the previous and the new model. */
export function changelog(prev, next) {
  if (!prev) return { firstRun: true };
  const index = (list) => new Map((list || []).map((x) => [x.id, x]));
  const out = { added: { components: [], relations: [] }, removed: { components: [], relations: [] }, changed: [] };
  for (const [kind, key] of [['components', 'components'], ['relations', 'relations']]) {
    const a = index(prev[key]);
    const b = index(next[key]);
    for (const id of b.keys()) if (!a.has(id)) out.added[kind].push(id);
    for (const id of a.keys()) if (!b.has(id)) out.removed[kind].push(id);
    for (const [id, x] of b) {
      const y = a.get(id);
      if (!y) continue;
      for (const f of ['confidence', 'kind', 'parent', 'name']) if ((y[f] || null) !== (x[f] || null)) out.changed.push({ id, field: f, from: y[f] ?? null, to: x[f] ?? null });
      const ta = (y.tech || []).join(',');
      const tb = (x.tech || []).join(',');
      if (ta !== tb) out.changed.push({ id, field: 'tech', from: y.tech || [], to: x.tech || [] });
      const ia = (y.interfaces || []).map((i) => `${i.method} ${i.path}`).join('|');
      const ib = (x.interfaces || []).map((i) => `${i.method} ${i.path}`).join('|');
      const calls = (o) => (o.calls || []).map((i) => `${i.method} ${i.path} ${i.evidence[0]?.file}`).join('|');
      if (calls(x) !== calls(y)) out.changed.push({ id, field: 'calls', from: (y.calls || []).length, to: (x.calls || []).length });
      if (ia !== ib) out.changed.push({ id, field: 'interfaces', from: (y.interfaces || []).length, to: (x.interfaces || []).length });
    }
  }
  const n = out.added.components.length + out.added.relations.length + out.removed.components.length + out.removed.relations.length + out.changed.length;
  out.summary = n ? `${out.added.components.length} component(s) and ${out.added.relations.length} relation(s) added, ${out.removed.components.length} component(s) and ${out.removed.relations.length} relation(s) removed, ${out.changed.length} change(s).` : 'No architectural changes.';
  return out;
}

/** Source files of a component's directory (sorted), from the inventory: a cheap fingerprint of its shape. */
function unitFiles(c, sourceFiles, roots) {
  const root = c.root || roots[0].id;
  const p = c.properties?.path;
  if (!p) return null;
  return (sourceFiles?.[root] || []).filter((f) => p === '.' || f === p || f.startsWith(p + '/')).sort();
}

/**
 * Seal the overlay:
 *  - canonicalize every evidence entry (fill missing snippets from the cited line, relocate ±3 lines,
 *    re-redact), so later builds verify exactly what the analyst meant;
 *  - hash every cited file, and fingerprint the file list of every annotated unit, so `stale` can tell
 *    what changed.
 * Returns { overlay, report } where report lists filled, relocated and unmatched evidence.
 */
export function sealOverlay(overlay, roots, baseDir, { baseModel = null, sourceFiles = null } = {}) {
  const checker = makeEvidenceChecker({ roots, baseDir });
  const report = { filled: [], relocated: [], unmatched: [], empty: [], toCheck: [] };
  const multi = roots.length > 1;
  const canon = (list, owner) =>
    (list || []).map((e) => {
      const out = checker.check(e, owner);
      const loc = `${e.root ? e.root + '/' : ''}${e.file}:${e.line}`;
      if (!out) {
        report.unmatched.push({ owner, at: loc, snippet: e.snippet || null });
        return e;
      }
      if (!e.snippet) report.filled.push({ owner, at: loc, snippet: out.snippet });
      else if (out.line !== e.line) report.relocated.push({ owner, from: loc, to: out.line });
      if (!(e.endLine > e.line) && !/[\p{L}\p{N}]{2,}/u.test(out.snippet || '')) report.empty.push({ owner, at: `${e.root ? e.root + '/' : ''}${out.file}:${out.line}`, snippet: out.snippet || '' }); // a brace or a blank line proves nothing
      const { root, extractor, ...rest } = out;
      return multi || e.root ? { root, ...rest } : rest;
    });
  const o = structuredClone(overlay);
  for (const c of o.components || []) c.evidence = canon(c.evidence, c.id);
  for (const r of o.relations || []) r.evidence = canon(r.evidence, r.id || `${r.kind}:${r.from}->${r.to}`);
  for (const [id, a] of Object.entries(o.annotations || {})) if (a.evidence) a.evidence = canon(a.evidence, id);
  for (const u of o.unknowns || []) if (u.evidence) u.evidence = canon(u.evidence, `unknown: ${u.subject}`);
  for (const k of o.risks || []) k.evidence = canon(k.evidence, `risk: ${k.id || k.title}`);
  for (const { id, claim } of insightClaims(o)) if (claim.evidence) claim.evidence = canon(claim.evidence, `${id}${claim.title ? `: ${claim.title}` : ''}`);

  const files = new Set();
  const walkEv = (list) => (list || []).forEach((e) => files.add(`${e.root || roots[0].id}/${e.file}`));
  for (const c of o.components || []) walkEv(c.evidence);
  for (const r of o.relations || []) walkEv(r.evidence);
  for (const a of Object.values(o.annotations || {})) walkEv(a.evidence);
  for (const u of o.unknowns || []) walkEv(u.evidence);
  for (const k of o.risks || []) walkEv(k.evidence);
  for (const { claim } of insightClaims(o)) walkEv(claim.evidence);
  const basedOn = {};
  for (const key of [...files].sort()) {
    const [rootId, ...rest] = key.split('/');
    const root = roots.find((r) => r.id === rootId);
    if (!root) continue;
    try {
      basedOn[key] = sha1(fs.readFileSync(path.resolve(baseDir, root.path, rest.join('/')), 'utf8'));
    } catch {
      basedOn[key] = null;
    }
  }
  const basedOnUnits = {};
  if (baseModel && sourceFiles) {
    const annotated = new Set([...Object.keys(o.annotations || {}), ...(o.components || []).map((c) => c.id)]);
    for (const c of baseModel.components) {
      if (!annotated.has(c.id) || !UNIT_KINDS.includes(c.kind)) continue;
      const list = unitFiles(c, sourceFiles, roots);
      if (list) basedOnUnits[c.id] = { files: list.length, hash: sha1(list.join('\n')) };
    }
  }
  const texts = new Map();
  report.toCheck = claimsToCheck(o, (e) => {
    const root = roots.find((r) => r.id === (e.root || roots[0].id));
    const abs = root && path.resolve(baseDir, root.path, e.file);
    if (!texts.has(abs)) {
      try {
        texts.set(abs, fs.readFileSync(abs, 'utf8').split(/\r?\n/));
      } catch {
        texts.set(abs, []);
      }
    }
    return texts.get(abs).slice(e.line - 1, e.endLine || e.line).join('\n');
  });
  delete o.basedOn;
  delete o.basedOnUnits;
  return { overlay: { ...o, basedOn, ...(Object.keys(basedOnUnits).length ? { basedOnUnits } : {}) }, report };
}

/**
 * Report what the analyst should revisit after code changes:
 *  - overlay items citing files whose content changed since sealing
 *  - annotations / relations whose target ids no longer exist in the base model
 *  - components added by the scanner since the last model (no annotations yet)
 */
export function staleReport(overlay, baseModel, prevModel, roots, baseDir, { sourceFiles = null } = {}) {
  const report = { changedFiles: [], staleItems: [], reshapedUnits: [], orphanAnnotations: [], unevidencedAnnotations: [], newComponents: [], unannotatedServices: [] };
  const now = {};
  for (const key of Object.keys(overlay?.basedOn || {})) {
    const [rootId, ...rest] = key.split('/');
    const root = roots.find((r) => r.id === rootId);
    let h = null;
    try {
      h = sha1(fs.readFileSync(path.resolve(baseDir, root.path, rest.join('/')), 'utf8'));
    } catch {
      h = null;
    }
    now[key] = h;
    if (h !== overlay.basedOn[key]) report.changedFiles.push({ file: key, status: h === null ? 'deleted' : 'modified' });
  }
  const changed = new Set(report.changedFiles.map((f) => f.file));
  const cites = (list) => (list || []).some((e) => changed.has(`${e.root || roots[0].id}/${e.file}`));
  for (const c of overlay?.components || []) if (cites(c.evidence)) report.staleItems.push({ id: c.id, type: 'component' });
  for (const r of overlay?.relations || []) if (cites(r.evidence)) report.staleItems.push({ id: r.id || `${r.kind}:${r.from}->${r.to}`, type: 'relation' });
  for (const f of overlay?.flows || []) report.staleItems.push(...(f.steps || []).filter((s) => report.staleItems.some((x) => x.id === s)).map(() => ({ id: f.id, type: 'flow' })).slice(0, 1));
  const ids = new Set([...baseModel.components.map((c) => c.id), ...baseModel.relations.map((r) => r.id), ...(overlay?.components || []).map((c) => c.id)]);
  for (const id of Object.keys(overlay?.annotations || {})) if (!ids.has(id)) report.orphanAnnotations.push(id);
  for (const [id, a] of Object.entries(overlay?.annotations || {})) if (cites(a.evidence)) report.staleItems.push({ id, type: 'annotation' });
  for (const k of overlay?.risks || []) if (cites(k.evidence)) report.staleItems.push({ id: analystRisk(k).id, type: 'risk' });
  for (const { id, type, claim } of insightClaims(overlay)) if (cites(claim.evidence) && !report.staleItems.some((x) => x.id === id && x.type === type)) report.staleItems.push({ id, type });
  if (prevModel) {
    const prevIds = new Set(prevModel.components.map((c) => c.id));
    const gone = new Set([...(overlay?.suppress || []), ...(prevModel.validation?.suppressed || [])].map((s) => s.id));
    report.newComponents = baseModel.components.filter((c) => !prevIds.has(c.id) && !gone.has(c.id)).map((c) => ({ id: c.id, kind: c.kind, name: c.name }));
  }
  // Units whose set of source files changed (files added or removed) since sealing: their
  // responsibilities may no longer be accurate even when no cited line moved.
  if (sourceFiles)
    for (const [id, was] of Object.entries(overlay?.basedOnUnits || {})) {
      const c = baseModel.components.find((x) => x.id === id);
      if (!c) continue;
      const list = unitFiles(c, sourceFiles, roots) || [];
      if (sha1(list.join('\n')) !== was.hash) report.reshapedUnits.push({ id, filesBefore: was.files, filesNow: list.length });
    }
  for (const [id, a] of Object.entries(overlay?.annotations || {})) if (a.responsibilities && !(a.evidence || []).length) report.unevidencedAnnotations.push(id);
  const annotated = new Set(Object.keys(overlay?.annotations || {}));
  report.unannotatedServices = baseModel.components.filter((c) => UNIT_KINDS.includes(c.kind) && !annotated.has(c.id)).map((c) => c.id);
  report.needsAnalyst = Boolean(report.changedFiles.length || report.reshapedUnits.length || report.orphanAnnotations.length || report.newComponents.length || report.unannotatedServices.length);
  return report;
}
