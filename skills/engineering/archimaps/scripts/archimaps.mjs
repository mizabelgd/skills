#!/usr/bin/env node
// Archimaps CLI — orchestrates Discovery → Analysis → Merge → Validation → Visualization.
// Zero install: Node >= 18, vendored dependencies only.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { scan } from './lib/scanner.mjs';
import { analyze } from './lib/analyzer.mjs';
import { validateModel } from './lib/validate.mjs';
import { mergeModel, changelog, sealOverlay, staleReport } from './lib/model-ops.mjs';
import { renderHtml } from './lib/render.mjs';
import { renderContext } from './lib/context.mjs';
import { checkRules } from './lib/rules.mjs';
import { finishRisks, riskCounts } from './lib/risks.mjs';
import { SEVERITIES, atLeast } from './lib/risk-rules.mjs';
import { toMermaid, toStructurizr } from './lib/export.mjs';
import { createQuery, formatText, compactJson, changedSinceBuild, DEFAULT_DEP_KINDS } from './lib/query.mjs';
import { readCodeIndex } from './lib/file-impact.mjs';
import { stableStringify } from './lib/util.mjs';
import { walk } from './lib/walk.mjs';
import { coverage, strayedSteps, unexplained } from './lib/insights.mjs';
import { modelSource, commitsSince, modelFingerprint, htmlFingerprint, describeSource } from './lib/provenance.mjs';

const VERSION = '0.3.0';
const VIEWS = ['system', 'service', 'dataflow', 'infra'];
const EDITORS = ['vscode', 'cursor', 'windsurf', 'zed', 'jetbrains', 'none'];
const BOOLEAN_FLAGS = ['json', 'no-render', 'no-open', 'full', 'help', 'render-only', 'rules-only', 'no-stale-check', 'all'];

const HELP = `Archimaps ${VERSION} — evidence-backed architecture maps

Usage: node archimaps.mjs <command> [options]

Pipeline
  run [roots...]        scan + analyze + build. Default root: the current directory
  build                 merge base model + analysis.json + config.json, validate, write
                        model.json, architecture.md and index.html   [--render-only] [--no-render]
  status                are the model, map and overview up to date? Rescans in memory, compares with
                        model.json, checks index.html and architecture.md match it; exit 1 if not
  check                 CI gate: rebuild in memory; exit 1 if the architecture drifted from the
                        committed model.json or a "forbid" rule in config.json is broken   [--rules-only]
                        [--fail-on critical|high|medium|low]: also exit 1 on an open risk that severe
  open [--view V]       open the map (V: ${VIEWS.join(' | ')}) [--focus <id>] [--flow <id>] [--usecase <id>] [--request "METHOD /path"]
                        [--editor vscode|cursor|windsurf|zed|jetbrains|none] [--no-open]
  export                --format mermaid|structurizr [--view V] [--file <path>]

Analyst support
  brief                 compact brief of the base model for the analyst (capped sections)
  seal                  canonicalize analysis.json evidence and record what it was based on
  stale                 what changed since the analyst overlay was sealed (JSON)

Questions (deterministic, from model.json; text output is compact, prefer it to --json)
  query summary | communication | flows | unknowns | validation [--limit N]
  query usecases [term]                    what the code does, step by step, with file:line
  query guide                              concepts, where to change what, decisions, reading order, how to run and test
  query workflow                           every command, alternative, test and pipeline found, with file:line
  query calls [file|path|unit]             requests the code sends to an API, by the file that sends them
  query env [component]                    environment variables: where read, where set, what if missing
  query risks [component] [--min critical|high|medium|low] [--all]
                                           engineering risks, worst first (--all includes accepted ones)
  query dependents <component|file> [--depth N] [--kind k1,k2|all]   (default kinds: runtime-call,async-message;
                                           for a file: the files that import it)
  query dependencies <component|file> [--depth N] [--kind k1,k2|all]
  query path <from> <to> [--kind ...]      runtime paths, route-checked through gateways
  query endpoint <component> ["METHOD /path"]
                                           a unit's endpoints; with one: who calls it and what it triggers
  query show <component>
  query find <text>                        components, rules, cautions, variables, endpoints, use case steps and guide entries
  query where <file>                       which unit/module owns a file, and what cites it
  query impact [files... | file#name] [--diff <ref>] [--depth N]
                                           what a change touches: units, and the files, screens, areas and use cases
                                           that import it (default: uncommitted changes vs HEAD)

Options
  --out <dir>      output directory (default: ./.archimaps)
  --name <text>    project display name
  --json           machine-readable output (components/relations trimmed; add --full for everything)
  --fields a,b     with --json: keep only these fields on components and relations
  --no-stale-check skip the "files changed since build" warning on queries
`;

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const k = eq === -1 ? a.slice(2) : a.slice(2, eq);
      if (eq !== -1) args[k] = a.slice(eq + 1);
      else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith('--') && !BOOLEAN_FLAGS.includes(k)) args[k] = argv[++i];
      else args[k] = true;
    } else args._.push(a);
  }
  return args;
}

function readJson(p, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return fallback;
    throw new Error(`Cannot parse ${p}: ${e.message}`);
  }
}

function writeFile(p, content) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
}

function paths(args) {
  const out = path.resolve(args.out || '.archimaps');
  const baseDir = path.dirname(out);
  return {
    out,
    baseDir,
    cache: path.join(out, 'cache'),
    inventory: path.join(out, 'cache', 'inventory.json'),
    base: path.join(out, 'cache', 'model.base.json'),
    model: path.join(out, 'model.json'),
    html: path.join(out, 'index.html'),
    context: path.join(out, 'architecture.md'),
    analysis: path.join(out, 'analysis.json'),
    config: path.join(out, 'config.json'),
  };
}

function ensureOutDir(P) {
  fs.mkdirSync(P.cache, { recursive: true });
  const gi = path.join(P.out, '.gitignore');
  if (!fs.existsSync(gi)) fs.writeFileSync(gi, '# Raw discovery cache (regenerated by `archimaps run`)\ncache/\n');
}

function scanRoots(args, P, config) {
  if (args._.length) return args._.map((r) => path.resolve(r));
  if (config.roots?.length) return config.roots.map((r) => path.resolve(P.baseDir, r));
  return [process.cwd()];
}

function freshBase(args, P) {
  const config = readJson(P.config, {}) || {};
  const roots = scanRoots(args, P, config);
  for (const r of roots) if (!fs.existsSync(r)) throw new Error(`Root not found: ${r}`);
  const inventory = scan(roots, { baseDir: P.baseDir, exclude: config.exclude, include: config.include, scanTestDirs: Boolean(config.scanTestDirs) });
  const inventoryJson = JSON.stringify(inventory); // before analyze(), which links facts to each other
  const sourceFiles = inventory.sourceFiles;
  const base = analyze(inventory, { projectName: args.name || config.name });
  return { inventoryJson, base, config, sourceFiles };
}

/** Merge + validate, without writing anything. */
function assemble(P, base, prev) {
  const overlay = readJson(P.analysis);
  const config = readJson(P.config);
  const merged = mergeModel(base, overlay, config);
  const validated = validateModel(merged, { baseDir: P.baseDir });
  if (merged.mergeNotes) {
    validated.validation.suppressed = merged.mergeNotes.suppressed;
    validated.validation.orphanAnnotations = merged.mergeNotes.orphanAnnotations;
    for (const id of merged.mergeNotes.unevidencedAnnotations) validated.validation.warnings.push(`${id}: responsibilities annotation has no evidence, so \`stale\` cannot tell when it goes out of date`);
    validated.validation.warnings.push(...(merged.mergeNotes.areaWarnings || []), ...merged.mergeNotes.duplicates);
    delete validated.mergeNotes;
  }
  validated.validation.warnings.push(...finishRisks(validated, config, merged.mergeNotes?.unmatchedSuppress));
  if (overlay) {
    const gaps = unexplained(validated, base.codeIndex);
    if (gaps.length) validated.unexplained = gaps;
    for (const s of strayedSteps(validated, base.codeIndex)) validated.validation.warnings.push(`${s.useCase}: step ${s.step} "${s.title}" cites ${s.file}, which no import path ties to any other step. Check that it belongs to this flow (U2)`);
  }
  validated.changelog = changelog(prev, validated);
  if (prev && validated.changelog.summary === 'No architectural changes.' && prev.changelog && !prev.changelog.firstRun) validated.changelog.previous = prev.changelog.summary;
  validated.generator = { name: 'archimaps', version: VERSION, analyst: Boolean(overlay), declared: Boolean(config?.declare) };
  return { model: validated, config };
}

function doBuild(args, P, base) {
  base ||= readJson(P.base);
  if (!base) throw new Error('No base model found. Run `archimaps run` first.');
  const { model, config } = assemble(P, base, readJson(P.model));
  const source = modelSource(model.project.roots, P.baseDir, P.out);
  if (source) model.source = source;
  writeFile(P.model, stableStringify(model));
  writeFile(P.context, renderContext(model));
  if (!args['no-render']) writeFile(P.html, renderHtml(model, { baseDir: P.baseDir, codeContext: config?.codeContext }));
  return { model, rules: checkRules(model, config) };
}

function summarize({ model, rules }, P) {
  const s = model.validation.summary;
  const kinds = {};
  for (const c of model.components) kinds[c.kind] = (kinds[c.kind] || 0) + 1;
  return {
    model: path.relative(process.cwd(), P.model),
    overview: path.relative(process.cwd(), P.context),
    map: path.relative(process.cwd(), P.html),
    components: kinds,
    relations: s.relations,
    flows: s.flows,
    confidence: s.byConfidence,
    unknowns: model.unknowns.length,
    risks: riskCounts(model.risks),
    validation: { rejected: s.rejected, downgraded: s.downgraded, droppedEvidence: s.droppedEvidence, schemaErrors: s.schemaErrors, warnings: model.validation.warnings.length },
    ...(rules.rules ? { ruleViolations: rules.violations.length } : {}),
    changelog: model.changelog?.summary || (model.changelog?.firstRun ? 'first run' : ''),
    limitations: model.limitations,
    analystOverlay: model.generator.analyst,
    explained: explained(model),
    ...(model.unexplained?.length ? { largestUnexplainedFiles: model.unexplained.map((f) => `${f.file} (${f.lines} lines${f.importedBy ? `, imported by ${f.importedBy}` : ''})`) } : {}),
    ...(model.validation.orphanAnnotations?.length ? { orphanAnnotations: model.validation.orphanAnnotations } : {}),
  };
}

/** How much of the code the semantic pass explains; the structural pass alone leaves this empty. */
function explained(model) {
  const { undocumentedModules, ...c } = coverage(model);
  return { ...c, undocumentedModules: undocumentedModules.length };
}

const CAP = 50;
function capped(L, list, fmt, hint) {
  for (const x of list.slice(0, CAP)) L.push(fmt(x));
  if (list.length > CAP) L.push(`- … ${list.length - CAP} more (${hint})`);
}

function brief(model, base) {
  const L = [];
  const comps = base.components;
  L.push(`# Archimaps brief — ${base.project.name}`);
  L.push(`Roots: ${base.project.roots.map((r) => `${r.id} (${r.path})`).join(', ')}`);
  L.push('\n## Units (applications, services, frontends, libraries, functions)');
  const units = comps.filter((x) => ['service', 'frontend', 'application', 'library', 'function'].includes(x.kind));
  capped(L, units, (c) => {
    const out = [`- **${c.id}** — ${c.name} [${c.kind}] ${c.tech.join(', ')} · path ${c.properties.path || '?'} · ${c.properties.sourceFiles ?? '?'} files`];
    if (c.properties.classification) out.push(`  - ${c.properties.classification}`);
    const keys = (k) => (k || []).slice(0, 4).map((f) => `${f.file}${f.importedBy ? ` (imported by ${f.importedBy})` : ''}`).join(', ');
    const mods = (id, pad) => {
      for (const m of comps.filter((x) => x.parent === id && x.kind === 'module')) {
        const deps = base.relations.filter((r) => r.kind === 'code-dependency' && r.from === m.id).sort((a, b) => b.count - a.count).slice(0, 5).map((r) => `${r.to.replace(/^\w+:[^/]+\//, '')} ×${r.count}`);
        out.push(`${pad}- ${m.id} · ${m.properties.files} files${m.layer ? ` · ${m.layer}` : ''}${deps.length ? ` · imports ${deps.join(', ')}` : ''}${m.properties.keyFiles?.length ? ` · key: ${keys(m.properties.keyFiles)}` : ''}`);
        mods(m.id, pad + '  ');
      }
    };
    if (comps.some((m) => m.parent === c.id && m.kind === 'module')) out.push('  - modules:');
    else if (c.properties.keyFiles?.length) out.push(`  - key files: ${keys(c.properties.keyFiles)}`);
    mods(c.id, '    ');
    if (c.interfaces?.length) out.push(`  - interfaces: ${c.interfaces.slice(0, 15).map((i) => `${i.method} ${i.path}`).join(', ')}${c.interfaces.length > 15 ? ' …' : ''}`);
    if (c.calls?.length) out.push(`  - calls to an API: ${c.calls.length} from ${new Set(c.calls.map((x) => x.evidence[0].file)).size} file(s), e.g. ${c.calls.slice(0, 6).map((x) => `${x.method} ${x.path}`).join(', ')} (all: \`query calls\`)`);
    if (c.env?.length) out.push(`  - environment: ${c.env.map((v) => `${v.name} (${v.reads[0]?.file}:${v.reads[0]?.line})`).join(', ')}`);
    if (c.entities?.length) out.push(`  - entities: ${c.entities.slice(0, 40).map((e) => e.name + (e.references?.length ? ` → ${e.references.map((r) => r.to).join('/')}` : '')).join(', ')}${c.entities.length > 40 ? ' …' : ''}`);
    return out.join('\n');
  }, '`query find <text>`');
  L.push('\n## Infrastructure & data');
  const infra = comps.filter((x) => ['database', 'cache', 'queue', 'topic', 'storage', 'external-api', 'gateway', 'container', 'cluster', 'job', 'pipeline', 'unknown'].includes(x.kind));
  capped(L, infra, (c) => `- ${c.id} — ${c.name} [${c.kind}] ${c.confidence}${c.parent ? ' in ' + c.parent : ''}`, '`query find <text>`');
  L.push('\n## Relations (non-code)');
  const rels = base.relations.filter((x) => x.kind !== 'code-dependency');
  capped(L, rels, (r) => `- ${r.id} ${r.confidence}${r.labels?.length ? ' (' + r.labels.join(', ') + ')' : ''}${r.rationale ? ' — ' + r.rationale : ''}`, '`query communication`, `query dependents <x> --kind all`');
  L.push(`\nCode dependencies: ${base.relations.filter((x) => x.kind === 'code-dependency').length} (see \`query dependencies <unit> --kind code-dependency\`)`);
  if (base.contracts?.length) {
    L.push('\n## gRPC contracts (from the generated stubs; a side with no unit is for you to find)');
    capped(L, base.contracts, (c) => `- ${c.service}: served by ${c.servers.map((x) => x.unit).join(', ') || '?'}; called by ${c.clients.map((x) => x.unit).join(', ') || '?'}`, '`query impact <file.proto>`');
  }
  L.push('\n## Unknowns to investigate');
  capped(L, base.unknowns, (u) => `- ${u.subject}: ${u.reason}${u.evidence?.[0] ? ' (' + u.evidence[0].file + ':' + u.evidence[0].line + ')' : ''}`, '`query unknowns`');
  const risks = model?.risks || base.risks || [];
  if (risks.length) {
    L.push('\n## Risks already in the model (from the scanner and earlier passes; do not repeat them, `query risks` has the details)');
    capped(L, risks, (r) => `- [${r.severity}] ${r.rule}: ${r.detail || r.title}${r.evidence?.[0] ? ' (' + r.evidence[0].file + ':' + r.evidence[0].line + ')' : ''}`, '`query risks`');
  }
  if (model) {
    const c = coverage(model);
    L.push('\n## Explained so far');
    L.push(`Units ${c.units}, modules ${c.modules}, areas ${c.areas}, use cases ${c.useCases}, lifecycles ${c.lifecycles}.${c.missing.length ? ` Missing: ${c.missing.join(', ')}.` : ''}`);
    if (model.unexplained?.length) L.push(`Largest files that no rule, caution or step cites: ${model.unexplained.map((f) => `${f.file} (${f.lines})`).join(', ')}`);
    if (c.undocumentedModules.length) L.push(`Modules without responsibilities: ${c.undocumentedModules.join(', ')}`);
  }
  L.push('\n## Limitations');
  for (const l of base.limitations) L.push(`- ${l}`);
  if (model?.validation?.suppressed?.length) L.push(`\nSuppressed by analyst: ${model.validation.suppressed.map((s) => s.id).join(', ')}`);
  return L.join('\n');
}

// No browser in CI, SSH sessions, containers or Linux without a display: print the path instead.
function canOpenBrowser() {
  const env = process.env;
  if (env.ARCHIMAPS_NO_OPEN || env.CI) return false;
  if (process.platform === 'linux') return Boolean(env.DISPLAY || env.WAYLAND_DISPLAY) && !env.SSH_CONNECTION;
  return !env.SSH_CONNECTION;
}

function openInBrowser(target) {
  const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
  const argv = process.platform === 'win32' ? ['/c', 'start', '', target] : [target];
  try {
    const child = spawn(cmd, argv, { detached: true, stdio: 'ignore' });
    child.on('error', () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

/** Uncommitted changes (tracked + untracked) or the diff against a ref, relative to baseDir. */
function gitChangedFiles(baseDir, ref) {
  const git = (...a) => {
    const r = spawnSync('git', ['-C', baseDir, ...a], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`git ${a.join(' ')} failed: ${(r.stderr || '').trim() || 'not a git repository?'}`);
    return r.stdout.split('\n').map((s) => s.trim()).filter(Boolean);
  };
  const files = git('diff', '--name-only', '--relative', ref || 'HEAD');
  if (!ref) files.push(...git('ls-files', '--others', '--exclude-standard'));
  return [...new Set(files.filter((f) => !/(^|\/)\.archimaps\//.test(f)))].map((f) => path.resolve(baseDir, f));
}

/** Lines of the working tree that a diff touches: absolute path -> [[from, to]]. A file that only lost lines is left out (it counts as a whole). */
function gitChangedLines(baseDir, ref) {
  const r = spawnSync('git', ['-C', baseDir, 'diff', '-U0', '--no-color', '--no-ext-diff', '--relative', ref || 'HEAD'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const out = new Map();
  if (r.status !== 0) return out;
  let file = null;
  const whole = new Set();
  for (const l of r.stdout.split('\n')) {
    const f = l.match(/^\+\+\+ (?:b\/)?(.+?)\t?$/);
    if (f) file = f[1] === '/dev/null' ? null : path.resolve(baseDir, f[1]);
    const h = file && l.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/);
    if (!h) continue;
    const n = h[2] === undefined ? 1 : Number(h[2]);
    if (!n) whole.add(file);
    else (out.get(file) || out.set(file, []).get(file)).push([Number(h[1]), Number(h[1]) + n - 1]);
  }
  for (const f of whole) out.delete(f);
  return out;
}

/**
 * Are the model, map and overview up to date? Compares a fresh in-memory scan with model.json (like `check`, without the rules),
 * checks that index.html and architecture.md were rendered from that model.json, and reports softer
 * signals as warnings: cited files that changed, a stale analyst overlay, another Archimaps version.
 */
function status(args, P) {
  const model = readJson(P.model);
  if (!model) throw new Error('No model.json: there is no map yet. Run `archimaps run`.');
  const reasons = [];
  const warnings = [];

  const { base, sourceFiles } = freshBase(args, P);
  const fresh = assemble(P, base, model).model.changelog;
  const drift = fresh.summary === 'No architectural changes.' ? null : { summary: fresh.summary, added: fresh.added, removed: fresh.removed, changed: fresh.changed };
  if (drift) reasons.push(`The code no longer matches the map: ${drift.summary}`);

  const outputs = { map: 'current', overview: 'current' };
  if (!fs.existsSync(P.html)) outputs.map = 'missing';
  else if (htmlFingerprint(P.html) !== modelFingerprint(model)) {
    outputs.map = 'outdated';
    reasons.push('index.html was not rendered from the current model.json. Run `archimaps build --render-only`.');
  }
  if (!fs.existsSync(P.context)) outputs.overview = 'missing';
  else if (fs.readFileSync(P.context, 'utf8') !== renderContext(model)) {
    outputs.overview = 'outdated';
    reasons.push('architecture.md was not rendered from the current model.json. Run `archimaps build --render-only`.');
  }
  if (outputs.map === 'missing') warnings.push('No index.html: the map was built with --no-render.');
  if (outputs.overview === 'missing') warnings.push('No architecture.md. Run `archimaps build --render-only`.');

  const evidenceChanged = changedSinceBuild(model, P.baseDir);
  if (evidenceChanged.length && !drift) warnings.push(`${evidenceChanged.length} cited file(s) changed since the build, without changing the architecture; file:line references may be off. Refresh with \`archimaps run\`.`);

  const overlay = readJson(P.analysis);
  let analyst;
  if (!overlay) analyst = { state: 'not-run' };
  else {
    const st = staleReport(overlay, base, model, base.project.roots, P.baseDir, { sourceFiles });
    analyst = st.needsAnalyst && (st.changedFiles.length || st.reshapedUnits.length || st.orphanAnnotations.length || st.newComponents.length)
      ? { state: 'stale', changedFiles: st.changedFiles.length, staleItems: st.staleItems.length, reshapedUnits: st.reshapedUnits.length, newComponents: st.newComponents.length, unannotatedServices: st.unannotatedServices.length }
      : { state: 'current' };
    const moved = st.changedFiles.length || st.reshapedUnits.length || st.orphanAnnotations.length || st.newComponents.length;
    if (moved) warnings.push('The semantic pass (responsibilities, named flows) may be out of date. Run `archimaps stale` and re-run the analyst on what it lists.');
    else if (st.unannotatedServices.length) warnings.push(`The semantic pass is current, but does not describe ${st.unannotatedServices.length} unit(s): ${st.unannotatedServices.slice(0, 5).join(', ')}${st.unannotatedServices.length > 5 ? ', …' : ''}.`);
  }

  const builtWith = model.generator?.version;
  if (builtWith && builtWith !== VERSION) warnings.push(`Built by Archimaps ${builtWith}; this is ${VERSION}. Run \`archimaps run\` to rebuild with this version.`);

  const source = (model.source || []).map((s) => {
    const root = model.project.roots.find((r) => r.id === s.root);
    return { ...s, commitsSince: root ? commitsSince(path.resolve(P.baseDir, root.path), s.commit, P.out) : null };
  });
  return { state: reasons.length ? 'outdated' : 'current', reasons, warnings, drift, outputs, evidenceChanged, analyst, source, builtWith: builtWith || null };
}

function statusText(res) {
  const L = [res.state === 'current' ? '✔ Up to date: a fresh scan of the code matches model.json, and index.html and architecture.md were rendered from it.' : '✖ Out of date.'];
  for (const r of res.reasons) L.push(`  - ${r}`);
  if (res.drift) {
    for (const id of [...res.drift.added.components, ...res.drift.added.relations].slice(0, 20)) L.push(`    + ${id}`);
    for (const id of [...res.drift.removed.components, ...res.drift.removed.relations].slice(0, 20)) L.push(`    - ${id}`);
    for (const c of res.drift.changed.slice(0, 20)) L.push(`    ~ ${c.id} ${c.field}`);
    L.push('  Refresh: `archimaps run` (and the analyst for new units), then commit .archimaps/.');
  }
  if (res.source.length) {
    const since = res.source.map((s) => (s.commitsSince === null ? 'commits since: unknown (commit not in this history)' : `${s.commitsSince} commit(s) since${res.source.length > 1 ? ` in ${s.root}` : ''}`)).join('; ');
    L.push(`  Built from ${describeSource(res.source)}; ${since}.`);
  } else L.push('  Built outside git (or before the first commit): no commit recorded.');
  if (res.analyst.state === 'not-run') L.push('  The semantic pass has not run: the structure is mapped, but nothing explains the code yet (no guide, rules or use cases).');
  for (const w of res.warnings) L.push(`  ⚠ ${w}`);
  return L.join('\n');
}

function deprecated(cmd, instead) {
  console.error(`archimaps: \`${cmd}\` is deprecated; use ${instead}.`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._.shift();
  const P = paths(args);
  const fields = typeof args.fields === 'string' ? args.fields.split(',').map((s) => s.trim()) : undefined;
  const asJson = (obj) => JSON.stringify(args.full ? obj : compactJson(obj, { fields }), (k, v) => (v instanceof Set ? [...v] : v), 2);
  const print = (obj, text) => console.log(args.json || text === undefined ? asJson(obj) : text);

  switch (cmd) {
    case undefined:
    case 'help':
    case '--help':
      console.log(HELP);
      return;
    case 'scan': {
      deprecated('scan', '`run`');
      const config = readJson(P.config, {}) || {};
      const inventory = scan(scanRoots(args, P, config), { baseDir: P.baseDir, exclude: config.exclude, include: config.include, scanTestDirs: Boolean(config.scanTestDirs) });
      ensureOutDir(P);
      writeFile(P.inventory, JSON.stringify(inventory));
      const counts = {};
      for (const f of inventory.facts) counts[f.type] = (counts[f.type] || 0) + 1;
      print({ inventory: path.relative(process.cwd(), P.inventory), files: inventory.stats.files, facts: counts, errors: inventory.errors.length });
      return;
    }
    case 'run': {
      const { inventoryJson, base } = freshBase(args, P);
      ensureOutDir(P);
      writeFile(P.inventory, inventoryJson);
      writeFile(P.base, stableStringify(base));
      print(summarize(doBuild(args, P, base), P));
      return;
    }
    case 'render':
      deprecated('render', '`build --render-only`');
    // falls through
    case 'build': {
      if (cmd === 'render' || args['render-only']) {
        const model = readJson(P.model);
        if (!model) throw new Error('No model.json. Run `archimaps run` first.');
        writeFile(P.html, renderHtml(model, { baseDir: P.baseDir, codeContext: readJson(P.config, {})?.codeContext }));
        writeFile(P.context, renderContext(model));
        print({ map: path.relative(process.cwd(), P.html), overview: path.relative(process.cwd(), P.context) });
        return;
      }
      print(summarize(doBuild(args, P), P));
      return;
    }
    case 'validate':
      deprecated('validate', '`check` (CI gate) or `query validation`');
    // falls through
    case 'check': {
      const committed = readJson(P.model);
      if (!committed) throw new Error('No model.json to check against. Run `archimaps run` and commit .archimaps/model.json first.');
      const { base } = freshBase(args, P);
      const failOn = args['fail-on'];
      if (failOn !== undefined && !SEVERITIES.includes(failOn)) throw new Error(`--fail-on takes one of ${SEVERITIES.join(' | ')}.`);
      const { model, config } = assemble(P, base, committed);
      const rules = checkRules(model, config);
      const drift = args['rules-only'] ? null : model.changelog;
      const drifted = Boolean(drift && drift.summary !== 'No architectural changes.');
      const blocking = failOn ? model.risks.filter((r) => !r.accepted && atLeast(r.severity, failOn)) : [];
      const res = {
        ok: !drifted && !rules.violations.length && !blocking.length,
        drift: drift ? { summary: drift.summary, added: drift.added, removed: drift.removed, changed: drift.changed } : 'skipped (--rules-only)',
        rules: { checked: rules.rules, violations: rules.violations },
        risks: { ...riskCounts(model.risks), ...(failOn ? { failOn, blocking: blocking.map((r) => ({ id: r.id, severity: r.severity, title: r.title })) } : {}) },
        validation: model.validation.summary,
      };
      const L = [];
      if (drift) L.push(drifted ? `✖ Architecture drift: ${drift.summary}` : '✔ No architecture drift from the committed model.json.');
      if (drifted) {
        for (const id of drift.added.components) L.push(`  + ${id}`);
        for (const id of drift.added.relations) L.push(`  + ${id}`);
        for (const id of drift.removed.components) L.push(`  - ${id}`);
        for (const id of drift.removed.relations) L.push(`  - ${id}`);
        for (const c of drift.changed.slice(0, 30)) L.push(`  ~ ${c.id} ${c.field}: ${JSON.stringify(c.from)} → ${JSON.stringify(c.to)}`);
        L.push('  If the change is intended: run `archimaps run` (and the analyst for new units) and commit .archimaps/.');
      }
      if (rules.rules) L.push(rules.violations.length ? `✖ ${rules.violations.length} rule violation(s):` : `✔ ${rules.rules} rule(s) hold.`);
      for (const v of rules.violations) L.push(`  ${v.rule}: ${v.from} → ${v.to} (${v.kind}, ${v.confidence})${v.evidence ? ' — ' + v.evidence : ''}`);
      if (failOn) {
        L.push(blocking.length ? `✖ ${blocking.length} open risk(s) at ${failOn} or above:` : `✔ No open risk at ${failOn} or above.`);
        for (const r of blocking.slice(0, 30)) L.push(`  [${r.severity}] ${r.title}${r.evidence[0] ? ` — ${r.evidence[0].file}:${r.evidence[0].line}` : ''}`);
        if (blocking.length) L.push('  Fix them, or accept one on purpose in .archimaps/config.json → accept (with a reason).');
      }
      print(res, L.join('\n'));
      if (!res.ok) process.exitCode = 1;
      return;
    }
    case 'status': {
      const res = status(args, P);
      print(res, statusText(res));
      if (res.state !== 'current') process.exitCode = 1;
      return;
    }
    case 'open': {
      if (!fs.existsSync(P.html)) throw new Error('No map yet. Run `archimaps run` first.');
      const view = args.view && VIEWS.includes(args.view) ? args.view : null;
      if (typeof args.editor === 'string' && !EDITORS.includes(args.editor)) throw new Error(`Unknown editor "${args.editor}" (${EDITORS.join(' | ')}).`);
      const hash = [
        view ? `view=${view}` : '',
        args.focus ? `focus=${encodeURIComponent(args.focus)}` : '',
        typeof args.flow === 'string' ? `flow=${encodeURIComponent(args.flow)}` : '',
        typeof args.usecase === 'string' ? `usecase=${encodeURIComponent(args.usecase)}` : '',
        typeof args.request === 'string' ? `request=${encodeURIComponent(args.request)}` : '',
        typeof args.editor === 'string' ? `editor=${args.editor}` : '',
      ].filter(Boolean).join('&');
      const url = `file://${P.html}${hash ? '#' + hash : ''}`;
      // `open file://...#hash` drops the hash on some platforms; write a tiny redirect file instead.
      let target = P.html;
      if (hash) {
        target = path.join(P.cache, 'open.html');
        writeFile(target, `<!doctype html><meta charset="utf-8"><script>location.replace(${JSON.stringify(url)})</script><a href="${url}">Open Archimaps</a>`);
      }
      const opened = !args['no-open'] && canOpenBrowser() && openInBrowser(target);
      print(
        { map: P.html, url, opened },
        opened ? `Opened ${url}` : `No browser available here. Open this file in a browser: ${P.html}${hash ? `  (then add #${hash})` : ''}`,
      );
      return;
    }
    case 'export': {
      const model = readJson(P.model);
      if (!model) throw new Error('No model.json. Run `archimaps run` first.');
      const format = args.format || 'mermaid';
      const view = args.view && VIEWS.includes(args.view) ? args.view : 'system';
      let text;
      if (format === 'mermaid') text = toMermaid(model, view);
      else if (format === 'structurizr') text = toStructurizr(model);
      else throw new Error(`Unknown format "${format}" (mermaid | structurizr).`);
      if (typeof args.file === 'string') {
        writeFile(path.resolve(args.file), text);
        console.log(`Wrote ${args.file}`);
      } else process.stdout.write(text);
      return;
    }
    case 'brief': {
      const base = readJson(P.base);
      if (!base) throw new Error('No base model. Run `archimaps run` first.');
      console.log(brief(readJson(P.model), base));
      return;
    }
    case 'seal': {
      const overlay = readJson(P.analysis);
      const base = readJson(P.base);
      if (!overlay || !base) throw new Error('Need analysis.json and a base model.');
      const inventory = readJson(P.inventory);
      const { overlay: sealed, report } = sealOverlay(overlay, base.project.roots, P.baseDir, { baseModel: base, sourceFiles: inventory?.sourceFiles });
      writeFile(P.analysis, JSON.stringify(sealed, null, 2) + '\n');
      const L = [`Sealed ${path.relative(process.cwd(), P.analysis)}: ${Object.keys(sealed.basedOn).length} cited file(s), ${Object.keys(sealed.basedOnUnits || {}).length} unit fingerprint(s).`];
      if (report.relocated.length) L.push(`\nRelocated (${report.relocated.length}): ${report.relocated.map((r) => `${r.from} → line ${r.to}`).join(', ')}`);
      if (report.unmatched.length) {
        L.push(`\nUnmatched evidence (${report.unmatched.length}); build will drop it. Fix the line or snippet:`);
        for (const u of report.unmatched) L.push(`- ${u.at}${u.snippet ? `  "${u.snippet}"` : ''}   ← ${u.owner}`);
      }
      if (report.empty.length) {
        L.push(`\nCited lines that prove nothing, a brace or a blank (${report.empty.length}). Cite the line that carries the claim:`);
        for (const u of report.empty) L.push(`- ${u.at}  "${u.snippet}"   ← ${u.owner}`);
      }
      if (report.toCheck.length) {
        L.push(`\nCounts and absolutes to check with a command (${report.toCheck.length}). One cited line cannot prove them; count, grep, or reword:`);
        for (const c of report.toCheck.slice(0, 60)) L.push(`- ${c.id}: ${c.why} in "${c.text}"`);
        if (report.toCheck.length > 60) L.push(`- … ${report.toCheck.length - 60} more (--json)`);
      }
      if (report.filled.length) {
        L.push(`\nSnippets filled from the cited line (${report.filled.length}). Check that each line proves its claim:`);
        for (const f of report.filled) L.push(`- ${f.at}  ${f.snippet}   ← ${f.owner}`);
      }
      print({ sealed: path.relative(process.cwd(), P.analysis), ...report }, L.join('\n'));
      return;
    }
    case 'stale': {
      const base = readJson(P.base);
      if (!base) throw new Error('No base model. Run `archimaps run` first.');
      const inventory = readJson(P.inventory);
      console.log(JSON.stringify(staleReport(readJson(P.analysis), base, readJson(P.model), base.project.roots, P.baseDir, { sourceFiles: inventory?.sourceFiles }), null, 2));
      return;
    }
    case 'query': {
      const model = readJson(P.model);
      if (!model) throw new Error('No model.json. Run `archimaps run` first.');
      if (!args['no-stale-check']) {
        const changed = changedSinceBuild(model, P.baseDir);
        if (changed.length) console.error(`⚠ archimaps: ${changed.length} evidence file(s) changed since the model was built (${changed.slice(0, 3).join(', ')}${changed.length > 3 ? ', …' : ''}). Answers may be out of date; run \`archimaps run\` to refresh.`);
      }
      const q = createQuery(model, {
        baseDir: P.baseDir,
        codeIndex: () => {
          const c = readJson(P.config, {}) || {};
          return readCodeIndex(model.project.roots.map((r) => path.resolve(P.baseDir, r.path)), { baseDir: P.baseDir, exclude: c.exclude, include: c.include, scanTestDirs: Boolean(c.scanTestDirs) });
        },
        fileText: function* (root) {
          const c = readJson(P.config, {}) || {};
          for (const f of walk(root.abs, { exclude: c.exclude, include: c.include, scanTestDirs: true }).files) {
            if (f.gitignored || /(^|\/)\.env/.test(f.rel)) continue;
            yield { file: f.rel, text: fs.readFileSync(f.abs, 'utf8') };
          }
        },
      });
      const sub = args._.shift();
      const kinds = args.kind ? String(args.kind).split(',') : undefined;
      const depth = args.depth ? Number(args.depth) : undefined;
      let res;
      if (sub === 'dependents' || sub === 'dependencies') res = q[sub](args._.join(' '), { depth: depth || 1, kinds, cwd: process.cwd() });
      else if (sub === 'path') res = q.path(args._[0], args._[1], kinds ? { kinds } : undefined);
      else if (sub === 'endpoint') {
        if (!args._.length) throw new Error('Usage: query endpoint <component> ["METHOD /path"]');
        res = q.endpoint(args._[0], args._.slice(1).join(' ') || undefined);
      } else if (sub === 'show') res = q.show(args._.join(' '));
      else if (sub === 'find') res = q.find(args._.join(' '));
      else if (sub === 'where') {
        if (!args._.length) throw new Error('Usage: query where <file>');
        res = q.where(args._.join(' '), process.cwd());
      } else if (sub === 'impact') {
        const files = args._.length ? args._.map((f) => path.resolve(process.cwd(), f)) : gitChangedFiles(P.baseDir, typeof args.diff === 'string' ? args.diff : undefined);
        // Line numbers of a diff between two commits hold for the working tree only when the second one is checked out.
        const lines = args._.length ? null : gitChangedLines(P.baseDir, typeof args.diff === 'string' ? args.diff : undefined);
        res = q.impact(files, { depth: depth || 2, kinds: kinds || DEFAULT_DEP_KINDS, lines });
      } else if (sub === 'communication') res = q.communication();
      else if (sub === 'flows') res = model.flows;
      else if (sub === 'usecases') res = q.useCases(args._.join(' ') || undefined);
      else if (sub === 'guide') res = q.guide();
      else if (sub === 'workflow') res = { workflow: model.workflow, pipelines: model.components.filter((c) => c.kind === 'pipeline') };
      else if (sub === 'calls') res = q.calls(args._.join(' ') || undefined);
      else if (sub === 'env') res = q.env(args._.join(' ') || undefined);
      else if (sub === 'unknowns') res = q.unknowns();
      else if (sub === 'validation') res = q.validation(args.limit ? Number(args.limit) : 20);
      else if (sub === 'risks') {
        if (args.min !== undefined && !SEVERITIES.includes(args.min)) throw new Error(`--min takes one of ${SEVERITIES.join(' | ')}.`);
        res = q.risks(args._.join(' ') || undefined, { min: args.min, all: Boolean(args.all) });
      }
      else if (sub === 'summary' || !sub) res = q.summary();
      else throw new Error(`Unknown query "${sub}".`);
      print(res, formatText(sub || 'summary', res));
      return;
    }
    default:
      throw new Error(`Unknown command "${cmd}". Run with --help.`);
  }
}

main().catch((e) => {
  console.error(`archimaps: ${e.message}`);
  process.exit(1);
});
