// Validation Engine. Nothing reaches model.json without passing here.
// Rules (each outcome is recorded, nothing is silently dropped):
//  E1  evidence file must exist                         -> evidence dropped
//  E2  snippet must match the cited line (±3 lines)     -> relocated, or dropped
//  E3  snippets are re-redacted                          -> always
//  C1  'confirmed' with no valid evidence                -> downgraded to inferred (if rationale) or rejected
//  C2  'inferred' without rationale                      -> downgraded to unverified
//  C3  'declared' must come from configuration           -> otherwise treated as inferred
//  R1  relation endpoints must exist                     -> rejected
//  R2  runtime/async relation backed only by imports     -> downgraded (imports prove code dependency only)
//  P1  parent must exist and be acyclic                  -> parent removed
//  D1  duplicate ids                                     -> later duplicates rejected
//  F1  flow steps must reference existing relations      -> step dropped; empty flow rejected
//  G1  a rule, caution or guide entry needs evidence     -> dropped
//  U1  use-case steps need evidence (two at least)       -> step dropped; use case rejected
//  A1  an area must own source files                     -> rejected
//  L1  lifecycle transitions need evidence and states    -> dropped
//  K1  a risk needs a known severity and a title          -> rejected
//  K2  a scanner or analyst risk needs valid evidence     -> rejected; unknown component ids are dropped
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { redact, redactLine } from './redact.mjs';
import { sha1 } from './util.mjs';
import { checkSchema } from './schema-check.mjs';
import { SEVERITIES } from './risk-rules.mjs';
import { validateInsights } from './insights.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const SCHEMA = JSON.parse(fs.readFileSync(path.join(here, '../../schema/archimaps.schema.json'), 'utf8'));

const IMPORT_LINE = /^\s*(import\b|from\s+\S+\s+import\b|const\s+\w+\s*=\s*require\(|require\(|using\s+[\w.]+\s*;|#include|use\s+[\w:\\]+)/;
const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const DOWN = { confirmed: 'inferred', inferred: 'unverified', declared: 'inferred', unverified: 'unverified' };

/**
 * Evidence checker shared by the Validation Engine and `seal`: E1 (file exists), E2 (snippet matches
 * the cited line within ±3 lines, relocating when needed; a missing snippet is filled from the line)
 * and E3 (re-redaction).
 */
export function makeEvidenceChecker({ roots, baseDir }) {
  const report = { droppedEvidence: [], relocatedEvidence: 0 };
  const rootPath = Object.fromEntries((roots || []).map((r) => [r.id, path.resolve(baseDir, r.path)]));
  const defaultRoot = roots?.[0]?.id;
  const fileCache = new Map();
  const sourceHashes = {};

  const readLines = (root, file) => {
    const key = `${root}/${file}`;
    if (fileCache.has(key)) return fileCache.get(key);
    let lines = null;
    const abs = rootPath[root] ? path.join(rootPath[root], file) : null;
    if (abs && !path.relative(rootPath[root], abs).startsWith('..')) {
      try {
        const text = fs.readFileSync(abs, 'utf8');
        lines = text.split(/\r?\n/);
        sourceHashes[key] = sha1(text);
      } catch {
        lines = null;
      }
    }
    fileCache.set(key, lines);
    return lines;
  };

  /** Validate one evidence entry; returns the (possibly corrected) entry or null. */
  const check = (ev, owner) => {
    const e = { ...ev, root: ev.root || defaultRoot };
    const lines = readLines(e.root, e.file);
    if (!lines) {
      report.droppedEvidence.push({ owner, file: `${e.root}/${e.file}`, line: e.line, reason: 'file not found (E1)' });
      return null;
    }
    const at = (n) => redactLine(e.file, lines[n - 1]).slice(0, 200);
    if (!e.snippet) {
      if (!Number.isInteger(e.line) || e.line < 1 || e.line > lines.length) {
        report.droppedEvidence.push({ owner, file: `${e.root}/${e.file}`, line: e.line, reason: 'line out of range (E2)' });
        return null;
      }
      e.snippet = at(e.line);
      return e;
    }
    const want = norm(redactLine(e.file, e.snippet));
    // What is masked can change between versions of the skill: a masked part stands for any text, the rest must match.
    const parts = want.split(/\*\*\*|<value not shown>/);
    const masked = parts.length > 1 && parts.join('').replace(/\s/g, '').length >= 12 && new RegExp(parts.map((p) => p.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*'));
    const matches = (n) => n >= 1 && n <= lines.length && (norm(at(n)) === want || (want.length >= 12 && norm(at(n)).includes(want)) || (!!masked && masked.test(norm(lines[n - 1]))));
    if (matches(e.line)) {
      e.snippet = at(e.line);
      return e;
    }
    for (let d = 1; d <= 3; d++)
      for (const n of [e.line - d, e.line + d])
        if (matches(n)) {
          report.relocatedEvidence++;
          return { ...e, line: n, snippet: at(n) };
        }
    report.droppedEvidence.push({ owner, file: `${e.root}/${e.file}`, line: e.line, reason: 'snippet does not match the cited line (E2)', snippet: redactLine(e.file, e.snippet).slice(0, 120) });
    return null;
  };
  return { check, report, sourceHashes };
}

export function validateModel(model, { baseDir }) {
  const report = { rejected: [], downgraded: [], droppedEvidence: [], relocatedEvidence: 0, warnings: [], schemaErrors: [] };
  const checker = makeEvidenceChecker({ roots: model.project?.roots || [], baseDir });
  const checkEvidence = checker.check;
  const sourceHashes = checker.sourceHashes;

  const checkList = (list, owner) => (list || []).map((e) => checkEvidence(e, owner)).filter(Boolean);

  const schemaErrors = checkSchema(SCHEMA, model);
  report.schemaErrors = schemaErrors.slice(0, 50);

  // ---- components
  const seen = new Set();
  const components = [];
  for (const c of model.components || []) {
    if (!c || !c.id) continue;
    if (seen.has(c.id)) {
      report.rejected.push({ id: c.id, type: 'component', reason: 'duplicate id (D1)' });
      continue;
    }
    seen.add(c.id);
    if (c.kind === 'area' && !c.properties?.members?.length) {
      report.rejected.push({ id: c.id, type: 'area', reason: 'its files match no source file (A1)' });
      continue;
    }
    const out = { ...c, evidence: checkList(c.evidence, c.id) };
    if (out.interfaces) out.interfaces = out.interfaces.map((i) => ({ ...i, evidence: checkList(i.evidence, `${c.id} ${i.method || ''} ${i.path}`), ...(i.trace ? { trace: { ...i.trace, hops: i.trace.hops.map((h) => ({ ...h, evidence: checkList(h.evidence, `${c.id} ${i.path} trace`) })).filter((h) => h.evidence.length) } } : {}) })).filter((i) => i.evidence.length || i.origin === 'declared');
    if (out.calls) out.calls = out.calls.map((x) => ({ ...x, evidence: checkList(x.evidence, `${c.id} call ${x.method} ${x.path}`) })).filter((x) => x.evidence.length);
    if (out.entities) out.entities = out.entities.map((e) => ({ ...e, evidence: checkList(e.evidence, `${c.id} entity ${e.name}`) })).filter((e) => e.evidence.length);
    if (out.dependencies) out.dependencies = out.dependencies.map((d) => ({ ...d, evidence: d.evidence ? checkEvidence(d.evidence, `${c.id} dep ${d.name}`) || undefined : undefined }));
    if (!applyConfidenceRules(out, 'component', report)) continue;
    components.push(out);
  }
  const ids = new Set(components.map((c) => c.id));

  // parents (P1)
  const byIdMap = new Map(components.map((c) => [c.id, c]));
  for (const c of components) {
    if (c.parent && !ids.has(c.parent)) {
      report.warnings.push(`${c.id}: parent "${c.parent}" does not exist; removed (P1)`);
      delete c.parent;
    }
  }
  for (const c of components) {
    const chain = new Set([c.id]);
    let p = c.parent;
    while (p) {
      if (chain.has(p)) {
        report.warnings.push(`${c.id}: parent cycle detected; parent removed (P1)`);
        delete c.parent;
        break;
      }
      chain.add(p);
      p = byIdMap.get(p)?.parent;
    }
  }

  // ---- relations
  const relations = [];
  const relSeen = new Set();
  for (const r of model.relations || []) {
    if (!r || !r.id) continue;
    if (relSeen.has(r.id)) {
      report.rejected.push({ id: r.id, type: 'relation', reason: 'duplicate id (D1)' });
      continue;
    }
    relSeen.add(r.id);
    if (!ids.has(r.from) || !ids.has(r.to)) {
      report.rejected.push({ id: r.id, type: 'relation', reason: `endpoint missing: ${!ids.has(r.from) ? r.from : r.to} (R1)` });
      continue;
    }
    const out = { ...r, evidence: checkList(r.evidence, r.id) };
    if ((out.kind === 'runtime-call' || out.kind === 'async-message') && out.evidence.length && out.evidence.every((e) => (e.extractor || '').startsWith('scanner:imports') || IMPORT_LINE.test(e.snippet || ''))) {
      const before = out.confidence;
      if (before !== 'unverified') {
        out.confidence = DOWN[before];
        out.rationale = `${out.rationale ? out.rationale + ' ' : ''}Only import statements support this relation; imports prove a code dependency, not runtime communication (R2).`;
        report.downgraded.push({ id: out.id, type: 'relation', from: before, to: out.confidence, reason: 'runtime relation backed only by imports (R2)' });
      }
    }
    if (!applyConfidenceRules(out, 'relation', report)) continue;
    relations.push(out);
  }
  const relIds = new Set(relations.map((r) => r.id));

  // ---- flows (F1)
  const flows = [];
  for (const f of model.flows || []) {
    const steps = (f.steps || []).filter((s) => relIds.has(s));
    if (steps.length !== (f.steps || []).length) report.warnings.push(`${f.id}: ${(f.steps || []).length - steps.length} step(s) reference missing relations; dropped (F1)`);
    if (!steps.length) {
      report.rejected.push({ id: f.id, type: 'flow', reason: 'no valid steps (F1)' });
      continue;
    }
    const stepConf = steps.map((s) => relations.find((r) => r.id === s).confidence);
    const worst = stepConf.includes('unverified') ? 'unverified' : stepConf.includes('inferred') ? 'inferred' : 'confirmed';
    let confidence = f.confidence;
    if (rank(confidence) > rank(worst)) {
      report.downgraded.push({ id: f.id, type: 'flow', from: confidence, to: worst, reason: 'a flow is only as confident as its weakest step' });
      confidence = worst;
    }
    flows.push({ ...f, steps, confidence });
  }

  // ---- implementation level: rules, guide, use cases, lifecycles (G1, U1, L1)
  const insights = validateInsights(model, components, { checkList, report });

  // ---- how to run, test and ship
  let workflow;
  if (model.workflow) {
    const cited = (list, label) => (list || []).map((x) => ({ ...x, evidence: checkList(x.evidence, `workflow: ${label(x)}`) })).filter((x) => x.evidence.length);
    const w = model.workflow;
    workflow = { needs: cited(w.needs, (x) => x.name), firstRun: cited(w.firstRun, (x) => x.run), ...(w.ship ? { ship: cited(w.ship, (x) => x.run) } : {}), ...(w.shipPipelines ? { shipPipelines: cited(w.shipPipelines, (x) => x.name) } : {}), ci: cited(w.ci, (x) => x.run), commands: cited(w.commands, (x) => x.name), tests: { ...(w.tests?.one ? { one: cited(w.tests.one, (x) => x.run) } : {}), runners: cited(w.tests?.runners, (x) => x.name), folders: cited(w.tests?.folders, (x) => x.path || 'tests') }, docs: cited(w.docs, (x) => x.title) };
  }

  // ---- gRPC contracts: a side without a valid citation is not proven
  const contracts = model.contracts?.map((c) => {
    const sides = (list, what) => list.filter((x) => ids.has(x.unit)).map((x) => ({ ...x, evidence: checkList(x.evidence, `contract ${c.service} ${what}`) })).filter((x) => x.evidence.length);
    return { ...c, protos: checkList(c.protos, `contract ${c.service}`), servers: sides(c.servers, 'server'), clients: sides(c.clients, 'client') };
  }).filter((c) => c.protos.length);

  // ---- unknowns: keep, but verify evidence
  const unknowns = (model.unknowns || []).map((u) => ({ ...u, evidence: checkList(u.evidence, `unknown: ${u.subject}`) }));

  // ---- risks (K1, K2). Graph risks are derived later from validated relations (risks.mjs).
  const risks = [];
  const riskSeen = new Set();
  for (const k of model.risks || []) {
    if (!k || !k.id) continue;
    if (riskSeen.has(k.id)) {
      report.rejected.push({ id: k.id, type: 'risk', reason: 'duplicate id (D1)' });
      continue;
    }
    riskSeen.add(k.id);
    if (!SEVERITIES.includes(k.severity) || !k.title) {
      report.rejected.push({ id: k.id, type: 'risk', reason: !k.title ? 'risk without a title (K1)' : `unknown severity "${k.severity}" (K1)` });
      continue;
    }
    const out = { ...k, evidence: checkList(k.evidence, `risk: ${k.id}`) };
    const missing = (out.components || []).filter((id) => !ids.has(id));
    if (missing.length) {
      report.warnings.push(`${k.id}: unknown component(s) ${missing.join(', ')}; dropped from the risk (K2)`);
      out.components = out.components.filter((id) => ids.has(id));
    }
    if (!out.evidence.length) {
      report.rejected.push({ id: k.id, type: 'risk', reason: 'risk without valid evidence (K2)' });
      continue;
    }
    if (!applyConfidenceRules(out, 'risk', report)) continue;
    risks.push(out);
  }

  const validated = {
    ...model,
    components,
    relations,
    flows,
    unknowns,
    risks,
    ...insights,
    ...(workflow ? { workflow } : {}),
    ...(contracts ? { contracts } : {}),
    sourceHashes: Object.fromEntries(Object.entries(sourceHashes).sort()),
  };
  validated.validation = {
    rules: 'E1 E2 E3 C1 C2 C3 R1 R2 P1 D1 F1 G1 U1 A1 L1 K1 K2',
    summary: {
      components: components.length,
      relations: relations.length,
      flows: flows.length,
      ...(insights.useCases ? { useCases: insights.useCases.length } : {}),
      rejected: report.rejected.length,
      downgraded: report.downgraded.length,
      droppedEvidence: checker.report.droppedEvidence.length,
      relocatedEvidence: checker.report.relocatedEvidence,
      schemaErrors: report.schemaErrors.length,
      byConfidence: countBy([...components, ...relations], (x) => x.confidence), // structure only
      claims: countClaims(components, insights),
    },
    rejected: report.rejected,
    downgraded: report.downgraded,
    droppedEvidence: checker.report.droppedEvidence.slice(0, 200),
    warnings: report.warnings,
    schemaErrors: report.schemaErrors,
  };
  // post-validation schema check of the produced model
  const after = checkSchema(SCHEMA, validated);
  if (after.length) validated.validation.schemaErrors = after.slice(0, 50);
  validated.validation.summary.schemaErrors = validated.validation.schemaErrors.length;
  return validated;
}

function rank(c) {
  return { confirmed: 3, declared: 3, inferred: 2, unverified: 1 }[c] || 0;
}

/** What the analyst says about the code. A valid citation shows where to look; it does not prove the wording. */
function countClaims(components, { guide, useCases, lifecycles }) {
  const n = (l) => (l || []).length;
  return {
    rules: components.reduce((s, c) => s + n(c.rules), 0),
    cautions: components.reduce((s, c) => s + n(c.cautions), 0),
    guide: ['concepts', 'decisions', 'changes', 'readFirst'].reduce((s, k) => s + n(guide?.[k]), 0),
    steps: (useCases || []).reduce((s, u) => s + n(u.steps), 0),
    transitions: (lifecycles || []).reduce((s, l) => s + n(l.transitions), 0),
  };
}

function countBy(list, fn) {
  const o = {};
  for (const x of list) o[fn(x)] = (o[fn(x)] || 0) + 1;
  return o;
}

/** Applies C1/C2/C3. Returns false when the item must be rejected. */
function applyConfidenceRules(item, type, report) {
  if (!['confirmed', 'inferred', 'unverified', 'declared'].includes(item.confidence)) item.confidence = 'unverified';
  if (item.confidence === 'declared' && item.origin !== 'declared') {
    report.downgraded.push({ id: item.id, type, from: 'declared', to: 'inferred', reason: "only .archimaps/config.json may declare items (C3)" });
    item.confidence = 'inferred';
    item.rationale ||= 'Claimed as declared outside the configuration file.';
  }
  if (item.confidence === 'declared') return true;
  if (item.confidence === 'confirmed' && !item.evidence.length) {
    if (item.rationale) {
      item.confidence = 'inferred';
      report.downgraded.push({ id: item.id, type, from: 'confirmed', to: 'inferred', reason: 'no valid evidence left (C1)' });
    } else {
      report.rejected.push({ id: item.id, type, reason: 'confirmed without any valid evidence and no rationale (C1)' });
      return false;
    }
  }
  if (item.confidence === 'inferred' && !item.rationale) {
    item.confidence = 'unverified';
    item.rationale = 'Inferred without a written rationale.';
    report.downgraded.push({ id: item.id, type, from: 'inferred', to: 'unverified', reason: 'inferred without rationale (C2)' });
  }
  if (item.origin === 'analyst' && !item.evidence.length && item.confidence !== 'unverified') {
    report.downgraded.push({ id: item.id, type, from: item.confidence, to: 'unverified', reason: 'analyst item without evidence (C1)' });
    item.confidence = 'unverified';
  }
  return true;
}
