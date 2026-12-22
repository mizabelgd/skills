// Compact architecture overview (.archimaps/architecture.md) for agents and newcomers.
// Deterministic (no timestamps) so it diffs cleanly. It holds what a reader needs first, in the order they need it: what this is,
// how to run it, where things are, where to change what, what to be careful with. Long lists live in the CLI, and each section says
// which query has the rest. Instructions are never cut in the middle; other texts shorten to whole sentences, marked with […].
import { createQuery, mergeEither, stepGroups } from './query.mjs';
import { describeSource } from './provenance.mjs';
import { riskCounts } from './risks.mjs';
import { byImportance } from './insights.mjs';

const MARK = { confirmed: '●', declared: '◆', inferred: '◐', unverified: '○' };
const UNIT_KINDS = ['service', 'frontend', 'application', 'library', 'function', 'job'];
const STORE_KINDS = ['database', 'cache', 'queue', 'topic', 'storage', 'external-api', 'gateway'];
const CAP = { units: 40, stores: 20, comm: 30, flows: 8, risks: 8, unknowns: 6, limitations: 4, entities: 8, modules: 14, areas: 14, useCases: 8, steps: 10, rules: 8, cautions: 10, guide: 8, changes: 12, nested: 8, endpoints: 25, callFiles: 12, calls: 6, lifecycles: 4, transitions: 10, env: 10, text: 240 };

/** The first whole sentences that fit in n characters; at least one, however long it is. */
export function sentences(s, n) {
  if (!s || s.length <= n) return s || '';
  const parts = s.match(/[\s\S]+?(?:[.!?…](?=\s+[\p{Lu}\p{N}`"'(])|$)/gu) || [s];
  let out = parts[0];
  for (const p of parts.slice(1)) {
    if (out.length + p.length > n) break;
    out += p;
  }
  return out.trim();
}
/** sentences(), saying so when something was left out. */
const brief = (s, n = CAP.text) => {
  const t = sentences(s, n);
  return t.length < (s || '').trim().length ? `${t} […]` : t;
};
/** Up to n claims, taking one from each component in turn, so a cap never hides a whole area. */
function spread(all, n) {
  if (all.length <= n) return all;
  const by = new Map();
  for (const x of all) (by.get(x.of) || by.set(x.of, []).get(x.of)).push(x);
  const keep = new Set();
  for (let i = 0; keep.size < n; i++) for (const l of by.values()) if (l[i] && keep.size < n) keep.add(l[i]);
  return all.filter((x) => keep.has(x));
}
/** Where to begin in a module: the file that takes requests or starts it, else the most used one that holds more than types. */
const startOf = (m) => {
  const keys = m.properties?.keyFiles || [];
  const code = keys.filter((k) => !/(\.d\.ts|[._-](model|types?|interface|dto|schema|enum|constants?)\.\w+|(^|\/)(types?|constants?)\.\w+)$/i.test(k.file));
  return (code.find((k) => k.entry) || code[0] || keys[0])?.file;
};
/** The steps of "Intro. 1. … 2. …", with the intro first when there is one. "Repeat steps 4 and 5. Then…" starts no step. */
export function numbered(text) {
  const s = String(text || '');
  const cuts = [];
  for (const m of s.matchAll(/(^|\s)(\d{1,2})[.)]\s/g)) {
    const before = s.slice(0, m.index);
    if (Number(m[2]) === cuts.length + 1 && !/(^|\s)(and|or|to|steps?|e|ou|y|o|passos?|pasos?)$|[,–-]$/i.test(before)) cuts.push(m.index + m[1].length);
  }
  return [s.slice(0, cuts[0] ?? s.length), ...cuts.map((c, i) => s.slice(c, cuts[i + 1]))].map((x) => x.trim()).filter(Boolean);
}
const uniqueNames = (list) => [...new Map(list.map((v) => [v.name, v])).values()];
const more = (lines, total, cap, hint) => total > cap && lines.push(`- … ${total - cap} more (${hint})`);

const ABOUT = [
  ['test', /^(run|rodar|executar|ejecutar)\b.*\b(tests?|testes|checks?|specs?|pruebas|verifica\w+)\b|^(test|testar)\b.*\b(locally|localmente)\b/i],
  ['ship', /^(deploy|release|ship|publish|publicar|implantar|lan[cç]ar|desplegar)\b|\b(build|deploy|release)\w*\b.*\bproduction\b/i],
  ['run', /^(run|start|set ?up|rodar|executar|subir|iniciar|levantar)\b.*\b(locally|local|first time|app|application|project|system|everything|localmente|primeira vez|projeto|aplica\w+|sistema)\b/i],
];
const LOCAL = /\b(local\w*|minikube|kind|compose|docker|dev\w*)\b/i;

/** Run, test and ship in a few lines: what to have, the commands in order, and where the rest is. */
function quickStart(model, lead, recipe) {
  const w = model.workflow;
  const L = [];
  const at = (e) => (e ? ` (${e.file}:${e.line})` : '');
  // A command that a caution or a risk cites is quoted with that warning, or the document would contradict itself.
  const doubts = new Map();
  for (const c of model.components) for (const x of c.cautions || []) if (x.importance === 'high') for (const e of x.evidence) doubts.set(`${e.file}:${e.line}`, 'see "Careful with"');
  for (const r of model.risks || []) if (!r.accepted && r.origin === 'analyst') for (const e of r.evidence || []) if (/(^|\/)[\w.-]*Dockerfile[\w.-]*$/i.test(e.file)) doubts.set(e.file, `see the risk "${r.title}"`);
  const doubt = (e) => doubts.get(`${e.file}:${e.line}`) || (/Dockerfile/i.test(e.file) && doubts.get(e.file)) || '';
  const told = (list) => list.forEach((x) => L.push(`- ${recipe(x)}`));
  if (!w) return told([...lead.run, ...lead.test, ...lead.ship]), L;
  const block = (steps, pad = '') => {
    const rows = steps.map((alt) => [alt.map((c) => c.run).join('   # or: '), [`${alt[0].evidence[0].file.split('/').pop()}:${alt[0].evidence[0].line}`, alt.some((c) => c.missing) && (/^cd\s/.test(alt[0].run) ? 'this folder is not in the repository; skip it if you are already inside it' : 'no package.json has this script'), alt.some((c) => c.removes) && 'removes something: read the line first', doubt(alt[0].evidence[0])].filter(Boolean).join('; ')]);
    L.push(`${pad}\`\`\`sh`, ...rows.map(([run, note]) => `${pad}${run}  # ${note}`), `${pad}\`\`\``);
  };
  const need = (k) => (w.needs || []).filter((x) => x.kind === k);
  const tools = need('tool').filter((x) => !need('stated').some((d) => d.name.toLowerCase().includes(x.name.toLowerCase())));
  // The document that explains running it on this machine, when there is a choice.
  const docs = lead.run.length ? [] : [...new Set((w.firstRun || []).map((c) => c.evidence[0].file))].map((doc) => ({ doc, ...stepGroups(w.firstRun.filter((c) => c.evidence[0].file === doc)) }));
  const pick = docs.find((d) => d.options.some((o) => LOCAL.test(o.name))) || docs[0];
  const option = pick && (pick.options.find((o) => LOCAL.test(o.name)) || pick.options[0]);
  const label = (s) => (s.match(/\b(?:option|alternative|op[cç][aã]o|alternativa)\s*\w+/i) || [])[0]?.toLowerCase();
  const usedBy = (list) => {
    const here = pick ? list.filter((x) => x.evidence[0].file === pick.doc) : [];
    return (here.length ? here : list).filter((x) => !option || /can be|also/i.test(x.name) || !label(x.name) || label(x.name) === label(option.name));
  };
  const env = [...new Set(need('env').map((x) => x.name))];
  // Prerequisites of the way shown, not of the others.
  const stated = lead.run.length ? [] : usedBy(need('stated')); // a recipe says what it needs
  const needs = [
    ...stated.slice(0, 8).map((x) => `${sentences(x.name, 90)}${at(x.evidence[0])}`),
    ...tools.map((x) => `${x.name} ${x.version}${at(x.evidence[0])}`),
    need('env-file').length && `an environment file, from ${need('env-file').slice(0, 3).map((x) => `\`${x.name}\``).join(' or ')}`,
    env.length && `variables ${env.slice(0, 8).map((n) => `\`${n}\``).join(', ')}${at(need('env')[0].evidence[0])}`,
  ].filter(Boolean);
  if (needs.length) L.push(`- **Have ready**: ${needs.join('; ')}`);

  if (lead.run.length) told(lead.run);
  else if (w.firstRun?.length) {
    L.push(`- **Run it**${option ? `, ${option.name}` : ''} (from \`${pick.doc}\`):`);
    block([...mergeEither(pick.common), ...(option ? mergeEither(option.steps) : [])], '  ');
    const others = [...pick.options.filter((o) => o !== option).map((o) => `${o.name}${at(o.steps[0].evidence[0])}`), ...docs.filter((d) => d !== pick).map((d) => { const c = d.common[0] || d.options[0].steps[0]; return `${c.heading || d.doc}${at(c.evidence[0])}`; })];
    if (others.length) L.push(`- Other ways to run it: ${others.join('; ')}`);
  }
  const scripts = (p) => (w.commands || []).filter((c) => c.purpose === p).sort((a, b) => Number(/Dockerfile/i.test(a.evidence[0].file)) - Number(/Dockerfile/i.test(b.evidence[0].file)));
  const list = (cs, n) => `${cs.slice(0, n).map((c) => `\`${c.dir ? `cd ${c.dir} && ` : ''}${c.run}\`${doubt(c.evidence[0]) ? ` (${doubt(c.evidence[0])})` : ''}`).join(', ')}${cs.length > n ? `, … ${cs.length - n} more` : ''}`;
  if (!lead.run.length && !w.firstRun?.length && scripts('run').length) L.push(`- **Run it**: ${list(scripts('run'), 3)}`);

  const ci = (w.ci || []).filter((c) => c.purpose === 'test');
  const recipes = lead.test.map((x) => x.where || '').join(' ');
  const said = (c) => recipes.includes(c.run) || recipes.includes(c.run.replace(/^(npm|yarn|pnpm|bun) run /, '$1 ')); // the recipe below has it
  const tests = scripts('test').filter((c) => !said(c));
  const t = [
    tests.length && list(tests, 3),
    !tests.length && !lead.test.length && ci.length && `as CI does: ${ci.slice(0, 3).map((c) => `\`${c.run}\`${c.dirs?.length ? ` in ${c.dirs.map((d) => `\`${d}\``).join(', ')}` : ''}${at(c.evidence[0])}`).join('; ')}`,
    !/one test|single test|one file|um teste/i.test(recipes) && w.tests?.one?.length && `one test: ${w.tests.one.slice(0, 2).map((x) => `\`${x.run}\``).join(' or ')} (usual form of the tool)`,
  ].filter(Boolean);
  const folders = w.tests?.folders || [];
  if (folders.length) t.push(`test files: ${folders.slice(0, 4).map((f) => (f.path ? `\`${f.path}/\` (${f.files})` : `beside the code (${f.files})`)).join(', ')}${folders.length > 4 ? ', …' : ''}`);
  if (t.length) L.push(`- **Test**: ${t.join('; ')}`);
  told(lead.test);
  const check = [...scripts('check'), ...scripts('build')];
  if (check.length) L.push(`- **Check and build**: ${list(check, 5)}`);

  told(lead.ship);
  for (const p of w.shipPipelines || []) if (!lead.ship.length) L.push(`- **Ship**: pipeline **${p.name}**, for "${p.heading || 'release'}" (${p.evidence.map((e) => `${e.file}:${e.line}`).join(', ')})`);
  if (!lead.ship.length && w.ship?.length) {
    const docs = [...new Set(w.ship.map((c) => c.evidence[0].file))];
    const steps = w.ship.filter((c) => c.evidence[0].file === docs[0] && !c.option);
    if (docs.length === 1 && steps.length <= 6 && steps.length && !w.shipPipelines?.length) {
      L.push(`- **Ship** (from \`${docs[0]}\`):`);
      block(mergeEither(steps), '  ');
    } else L.push(`- **Ship by hand**: ${docs.map((d) => `follow \`${d}\` from line ${w.ship.find((c) => c.evidence[0].file === d).evidence[0].line}`).join('; ')}`);
  }
  const pipelines = model.components.filter((c) => c.kind === 'pipeline');
  if (pipelines.length) {
    const starts = (c) => (c.properties?.triggers || []).map((x) => (/^(by|on|called)/.test(x) ? x : `on ${x}`)).join(', ');
    const deploys = pipelines.filter((c) => c.properties?.deploysTo?.length);
    const shown = pipelines.length <= 4 ? pipelines : deploys.slice(0, 4);
    if (shown.length) L.push(`- **Pipelines**${shown.length < pipelines.length ? ` that deploy (of ${pipelines.length})` : ''}: ${shown.map((c) => `${c.name}${starts(c) ? `, ${starts(c)}` : ''}${c.properties?.deploysTo?.length ? `, deploys to ${c.properties.deploysTo.join(', ')}` : ''}${at(c.evidence[0])}`).join('; ')}`);
    else L.push(`- **Pipelines**: ${pipelines.length}, none seen deploying`);
  }
  return L;
}

export function renderContext(model) {
  const q = createQuery(model);
  const L = [];
  const name = model.project?.name || 'Project';
  L.push(`# ${name}: architecture overview`);
  L.push('');
  if (model.project?.description) L.push(model.project.description, '');
  const built = describeSource(model.source);
  const claimed = Object.values(model.validation?.summary?.claims || {}).reduce((a, b) => a + b, 0);
  L.push(`> Generated by Archimaps${built ? ` from commit ${built}` : ''}; do not edit by hand. Still current? \`archimaps status\`.`);
  L.push(`> ${claimed ? 'Rules, cautions, recipes and use cases were written by an analyst: the cited lines exist, the wording is not machine-checked. ' : ''}Marks: ● confirmed in the code, ◐ inferred, ○ target or use not verified${model.components.some((c) => c.confidence === 'declared') || model.relations.some((r) => r.confidence === 'declared') ? ', ◆ declared by a person' : ''}. \`(:12)\` is line 12 of the file named just before.`);
  L.push('> This is the short version. `query …` below means `node <archimaps skill>/scripts/archimaps.mjs query …`. Before editing a file: `query impact <file>` (what a change reaches, and its tests) and `query where <file>` (every rule and caution about it).');
  if (!model.generator?.analyst) L.push('> The semantic pass has not run: this is structure only. It does not explain the code yet (no guide, rules or use cases).');
  L.push('');

  const at = (e) => (e ? ` (${e.file}:${e.line})` : '');
  const g = model.guide || {};
  if (g.overview) L.push('## What this is', g.overview, '');
  // A recipe reads step by step, with every place it cites.
  const recipe = (x) => {
    const steps = numbered(x.where);
    const listed = /^1[.)]\s/.test(steps[0]) ? steps : steps.length > 1 ? steps.slice(1) : null;
    const cites = [...new Set(x.evidence.map((e) => `${e.file}:${e.line}`))];
    const refs = cites.length ? ` (${cites.slice(0, 3).join(', ')}${cites.length > 3 ? `, … ${cites.length - 3} more` : ''})` : '';
    const said = String(x.where || '').match(/[\s\S]+?(?:[.!?](?=\s+[\p{Lu}`"'(])|$)/gu) || [];
    if (!listed && String(x.where || '').length > CAP.text && said.length > 1) return [`**${x.task}**${refs}`, ...said.map((s) => `  - ${s.trim()}`)].join('\n');
    if (!listed) return `**${x.task}**: ${x.where || ''}${refs}`;
    return [`**${x.task}**${refs}${listed === steps ? '' : `: ${steps[0]}`}`, ...listed.map((s) => `  ${s}`)].join('\n');
  };

  const near = (e, prev) => (e && prev && e.file === prev.file && e.root === prev.root ? ` (:${e.line})` : at(e));

  // Recipes about running, testing and shipping were checked against the code: they lead, in place of the quoted docs.
  const aboutOf = (x) => x.about || (ABOUT.find(([, re]) => re.test(x.task)) || [])[0];
  const byAbout = (k) => (g.changes || []).filter((x) => aboutOf(x) === k);
  const lead = Object.fromEntries(['run', 'test', 'ship'].map((k) => [k, byAbout(k)]));
  const quick = quickStart(model, lead, recipe);
  if (quick.length) L.push('## Run, test, ship', `${Object.values(lead).some((l) => l.length) ? 'Numbered recipes were written by the analyst from the code and the docs; the rest is quoted from the repository' : 'As the repository states it'}. Archimaps did not run these commands. Every script, alternative and pipeline: \`query workflow\`.`, ...quick, '');

  const guideList = (k, title, fmt) => {
    const list = k === 'changes' ? (g.changes || []).filter((x) => !aboutOf(x)) : g[k] || [];
    if (!list.length) return;
    L.push(`## ${title}`);
    const cap = CAP[k] || CAP.guide;
    for (const x of list.slice(0, cap)) L.push(`- ${fmt(x)}${k === 'changes' ? '' : at(x.evidence[0])}`);
    more(L, list.length, cap, '`query guide`');
    L.push('');
  };
  const stores = model.components.filter((c) => STORE_KINDS.includes(c.kind)).sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
  const twice = (c) => stores.some((x) => x.id !== c.id && x.name === c.name && x.kind === c.kind);
  const place = (c) => model.components.find((x) => x.id === model.components.find((y) => y.id === c.id)?.parent)?.name;
  if (g.concepts?.length) {
    L.push('## Concepts');
    for (const x of g.concepts.slice(0, CAP.guide)) L.push(`- **${x.name}**: ${x.definition || ''}${at(x.evidence[0])}`);
    more(L, g.concepts.length, CAP.guide, '`query guide`');
    L.push('');
  }

  guideList('readFirst', 'Read first', (x) => `${x.title}${x.why ? `: ${brief(x.why, 160)}` : ''}`);

  const units = model.components.filter((c) => UNIT_KINDS.includes(c.kind)).sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
  if (units.length) {
    L.push('## Units', 'File counts are of the code scanned: tests, fixtures and assets are left out.');
    for (const c of units.slice(0, CAP.units)) {
      const meta = [c.kind, (c.tech || []).slice(0, 4).join(', '), c.properties?.path && c.properties.path !== '.' ? c.properties.path : c.properties?.path === '.' ? '(root)' : ''].filter(Boolean).join(' · ');
      const ents = c.entities?.length ? ` Entities: ${c.entities.slice(0, CAP.entities).map((e) => e.name).join(', ')}${c.entities.length > CAP.entities ? ', …' : ''}.` : '';
      L.push(`- **${c.name}** (${meta})${c.responsibilities ? ': ' + brief(c.responsibilities) : ''}${stores.some((x) => x.entities?.length) ? '' : ents}`);
      const mods = model.components.filter((m) => m.kind === 'module' && m.parent === c.id).sort((a, b) => b.properties.files - a.properties.files);
      for (const m of mods.slice(0, CAP.modules)) {
        const inside = q.descendants(m.id);
        const uses = new Map();
        for (const r of model.relations) {
          if (r.kind !== 'code-dependency' || !inside.has(r.from) || inside.has(r.to)) continue;
          const top = mods.find((x) => q.descendants(x.id).has(r.to))?.name;
          if (top) uses.set(top, (uses.get(top) || 0) + (r.count || 1));
        }
        const dep = [...uses].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 3).map(([n, k]) => `${n} ×${k}`).join(', ');
        const key = startOf(m);
        L.push(`  - \`${m.properties.path}\` (${m.properties.files} files)${m.responsibilities ? ': ' + brief(m.responsibilities, 180) : ''}${dep ? ` Imports ${dep}.` : ''}${key && !/(^|\/)index\.\w+$/.test(key.slice((m.properties.path + '/').length)) ? ` Start: \`${key}\`.` : ''}`);
        // Modules inside it, when someone explained them: `article` and `auth` inside `src/app`.
        const own = (x) => (x.rules?.length || 0) + (x.cautions?.length || 0);
        const nested = [...inside].map((id) => model.components.find((x) => x.id === id)).filter((x) => x?.kind === 'module' && x !== m && x.responsibilities && x.properties?.path).sort((a, b) => a.properties.path.localeCompare(b.properties.path));
        const told = nested.filter(own).slice(0, CAP.nested); // the ones with something to know; a folder that holds one button is in the CLI
        for (const x of told) L.push(`    - \`${x.properties.path}\`: ${brief(x.responsibilities, 140)}${startOf(x) && startOf(x) !== key && !/(^|\/)index\.\w+$/.test(startOf(x)) ? ` Start: \`${startOf(x)}\`.` : ''}`);
        if (nested.length > told.length) L.push(`    - … ${nested.length - told.length} more inside it (\`query show ${m.name}\`)`);
      }
      if (mods.length > CAP.modules) L.push(`  - … ${mods.length - CAP.modules} more (\`query show ${c.name}\`)`);
    }
    more(L, units.length, CAP.units, '`query find <text>`');
    L.push('');
  }

  const areas = model.components.filter((c) => c.kind === 'area');
  if (areas.length) {
    L.push('## Business areas');
    for (const a of areas.slice(0, CAP.areas)) L.push(`- **${a.name}** (${a.properties.files} files): ${brief(a.responsibilities, 200)}${a.properties.members[0] ? ` Files: ${a.properties.members.slice(0, 4).map((f) => `\`${f}\``).join(', ')}${a.properties.files > 4 ? ', …' : ''}` : ''}`);
    more(L, areas.length, CAP.areas, '`query guide`');
    L.push('');
  }

  guideList('changes', 'Where to change what', recipe);

  const claims = (k) => model.components.flatMap((c) => (c[k] || []).map((x) => ({ ...x, of: c.name })));
  for (const [k, title] of [['cautions', 'Careful with'], ['rules', 'Rules the code holds']]) {
    const all = claims(k);
    if (!all.length) continue;
    L.push(`## ${title}`);
    // Everything marked high is listed; the cap applies to the rest, and what is left out is counted by place.
    const high = all.filter((x) => x.importance === 'high');
    const rest = all.filter((x) => x.importance !== 'high').sort(byImportance);
    const usual = rest.filter((x) => x.importance !== 'low');
    const room = CAP[k];
    const shown = [...high, ...spread(usual, room)];
    for (const x of shown) L.push(`- ${x.importance === 'high' ? '**Important** · ' : ''}${x.of}: ${x.importance === 'high' ? x.text : brief(x.text)}${at(x.evidence[0])}`);
    const left = all.filter((x) => !shown.includes(x));
    const places = new Map();
    for (const x of left) places.set(x.of, (places.get(x.of) || 0) + 1);
    if (left.length) L.push(`- … ${left.length} more, not marked important, by place: ${[...places].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([n, c]) => `${n} ${c}`).join(', ')}${places.size > 12 ? ', …' : ''} (\`query show <name>\`, or \`query where <file>\` before editing one)`);
    L.push('');
  }

  const risks = model.risks || [];
  if (risks.length) {
    const n = riskCounts(risks);
    const byId = new Map(model.components.map((c) => [c.id, c]));
    const shown = risks.filter((r) => !r.accepted && r.severity !== 'low');
    L.push('## Risks');
    L.push(`Open: ${n.critical} critical · ${n.high} high · ${n.medium} medium · ${n.low} low${n.accepted ? ` · ${n.accepted} accepted in config.json` : ''}. Full list with fixes: \`query risks\`.`);
    // The same rule in ten Dockerfiles is one thing to know, with ten places.
    const same = new Map();
    for (const r of shown) (same.get(r.origin === 'analyst' ? r.id : r.rule) || same.set(r.origin === 'analyst' ? r.id : r.rule, []).get(r.origin === 'analyst' ? r.id : r.rule)).push(r);
    for (const list of [...same.values()].slice(0, CAP.risks)) {
      const r = list[0];
      if (list.length > 1) {
        L.push(`- **${r.severity}** ${r.title}, in ${list.length} places: ${list.slice(0, 8).map((x) => `${byId.get(x.components[0])?.name || ''}${x.evidence?.[0] ? ` (${x.evidence[0].file}:${x.evidence[0].line})` : ''}`.trim()).join(', ')}${list.length > 8 ? ', …' : ''}`);
        continue;
      }
      const where = r.components.map((id) => byId.get(id)?.name).filter(Boolean).slice(0, 3).join(', ');
      const at = r.evidence?.[0] ? `${r.evidence[0].file}:${r.evidence[0].line}` : '';
      L.push(`- **${r.severity}** ${r.title}${where ? ` (${where})` : ''}${r.detail ? ': ' + brief(r.detail, 200) : ''}${at ? ` · ${at}` : ''}`);
    }
    more(L, same.size, CAP.risks, '`query risks`');
    L.push('');
  }

  if (model.useCases?.length) {
    L.push('## Use cases, through the code', 'Why each step is there: `query usecases <name>`.');
    for (const u of model.useCases.slice(0, CAP.useCases)) {
      L.push(`- **${u.name}** ${MARK[u.confidence]}${u.trigger ? `: ${sentences(u.trigger, 120)}` : ''}\n  ${u.steps.slice(0, CAP.steps).map((s, i) => `${i + 1}. ${s.title}${near(s.evidence[0], u.steps[i - 1]?.evidence[0])}`).join(' → ')}${u.steps.length > CAP.steps ? ' → …' : ''}`);
    }
    more(L, model.useCases.length, CAP.useCases, '`query usecases`');
    L.push('');
  }

  if (model.lifecycles?.length) {
    L.push('## Lifecycles');
    for (const l of model.lifecycles.slice(0, CAP.lifecycles)) {
      const inUse = new Set(l.transitions.flatMap((t) => [t.from, t.to]));
      const idle = l.states.filter((s) => !inUse.has(s));
      L.push(`- **${l.name}**${l.entity ? ` (${l.entity})` : ''}: ${l.transitions.slice(0, CAP.transitions).map((t, i) => `${t.from} → ${t.to}${t.trigger ? ` on ${t.trigger}` : ''}${near(t.evidence[0], l.transitions[i - 1]?.evidence[0])}`).join('; ')}${l.transitions.length > CAP.transitions ? '; …' : ''}${idle.length ? `. No transition found for: ${idle.join(', ')}` : ''}`);
    }
    more(L, model.lifecycles.length, CAP.lifecycles, 'in the map, Data Flow');
    L.push('');
  }

  const answering = model.components.filter((c) => c.kind !== 'module' && c.interfaces?.some((i) => !/grpc/i.test(i.type || '')));
  if (answering.length) {
    L.push('## Requests it answers, by the file that handles them');
    for (const u of answering) {
      const by = new Map();
      for (const i of u.interfaces.filter((x) => !/grpc/i.test(x.type || '') && x.evidence?.[0])) (by.get(i.evidence[0].file) || by.set(i.evidence[0].file, []).get(i.evidence[0].file)).push(i);
      const pad = answering.length > 1 ? '  ' : '';
      if (pad) L.push(`- **${u.name}**`);
      const files = [...by].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
      for (const [file, list] of files.slice(0, CAP.callFiles)) L.push(`${pad}- \`${file}\`: ${list.slice(0, CAP.endpoints).map((i) => `${i.method || i.type} ${i.path} (:${i.evidence[0].line})`).join(', ')}${list.length > CAP.endpoints ? `, … ${list.length - CAP.endpoints} more` : ''}`);
      if (files.length > CAP.callFiles) L.push(`${pad}- … ${files.length - CAP.callFiles} more file(s) (\`query endpoint "${u.name}"\`)`);
    }
    L.push('');
  }

  const calling = q.calls();
  if (calling.length) {
    L.push('## Calls to an API, by the file that sends them');
    for (const u of calling) {
      if (calling.length > 1) L.push(`- **${u.unit}**`);
      const pad = calling.length > 1 ? '  ' : '';
      const files = [...u.files].sort((a, b) => b.calls.length - a.calls.length || a.file.localeCompare(b.file));
      for (const f of files.slice(0, CAP.callFiles)) L.push(`${pad}- \`${f.file}\`: ${f.calls.slice(0, CAP.calls).map((x) => `${x.method} ${x.path}${x.confidence === 'confirmed' ? '' : ' ◐'}`).join(', ')}${f.calls.length > CAP.calls ? `, … ${f.calls.length - CAP.calls} more` : ''}`);
      if (files.length > CAP.callFiles) L.push(`${pad}- … ${files.length - CAP.callFiles} more file(s) (\`query calls\`)`);
    }
    L.push('');
  }

  if (stores.length) {
    L.push('## Data stores, brokers, gateways and external systems');
    for (const c of stores.slice(0, CAP.stores)) {
      const ents = c.entities?.length ? `; holds ${c.entities.slice(0, CAP.entities).map((e) => e.name).join(', ')}${c.entities.length > CAP.entities ? ', …' : ''}` : '';
      L.push(`- ${c.name}${twice(c) ? ` (${[place(c), at(c.evidence[0]).replace(/^ \(|\)$/g, '')].filter(Boolean).join(', ')})` : ''} [${c.kind}${c.tech?.length ? ', ' + c.tech.slice(0, 3).join(', ') : ''}] ${MARK[c.confidence]}${ents}`);
    }
    more(L, stores.length, CAP.stores, '`query find <text>`');
    L.push('');
  }

  const comm = q.communication();
  if (comm.length) {
    L.push('## Runtime communication');
    // One line per caller; ● is the rule here, so only the other marks are shown.
    const by = new Map();
    for (const e of comm) (by.get(e.from?.name) || by.set(e.from?.name, []).get(e.from?.name)).push(e);
    const told = (e) => `${e.to?.name}${e.to && twice(e.to) ? ` (${place(e.to) || at(e.to.evidence?.[0]).trim()})` : ''} [${[e.kind === 'async-message' ? 'async' : '', e.protocols.join('/')].filter(Boolean).join(' ') || 'call'}${e.labels.length ? `: ${e.labels.slice(0, 3).join(', ')}${e.labels.length > 3 ? ', …' : ''}` : ''}]${e.confidence === 'confirmed' ? '' : ` ${MARK[e.confidence]}`}`;
    for (const [from, list] of [...by].slice(0, CAP.comm)) L.push(`- **${from}** → ${list.map(told).join('; ')}`);
    more(L, by.size, CAP.comm, '`query communication`');
    L.push('');
  }

  if (model.contracts?.some((c) => c.servers.length || c.clients.length)) {
    const unit = (id) => model.components.find((c) => c.id === id)?.name || id;
    const protos = (c) => [...new Set(c.protos.map((e) => `\`${e.file}\``))];
    const usual = protos(model.contracts[0]).filter((f) => model.contracts.every((c) => protos(c).includes(f)));
    L.push('## gRPC contracts');
    if (usual.length) L.push(`Declared in ${usual.join(', ')}${usual.length > 1 ? ': copies, to change together' : ''}.`);
    for (const c of model.contracts.slice(0, CAP.stores)) {
      const extra = protos(c).filter((f) => !usual.includes(f));
      L.push(`- **${c.service}** (${c.rpcs.slice(0, 8).join(', ')}${c.rpcs.length > 8 ? ', …' : ''}): served by ${c.servers.map((x) => `${unit(x.unit)}${at(x.evidence[0])}`).join(', ') || 'no unit found'}; called by ${c.clients.map((x) => unit(x.unit)).join(', ') || 'no unit found'}${extra.length ? `. Also in ${extra.join(', ')}` : ''}`);
    }
    more(L, model.contracts.length, CAP.stores, '`query impact <file.proto>`');
    L.push('');
  }

  if (model.flows.length) {
    L.push('## Flows');
    for (const f of model.flows.slice(0, CAP.flows)) L.push(`- **${f.name}** ${MARK[f.confidence]}: ${sentences(f.description || `${f.steps.length} steps`, 240)}`);
    more(L, model.flows.length, CAP.flows, '`query flows`');
    L.push('');
  }

  const env = model.components.flatMap((c) => (c.env || []).map((v) => ({ ...v, of: c.name })));
  if (env.length) {
    L.push('## Environment variables the code reads');
    // PORT read by eight services is one variable: the first explanation, and who else reads it.
    // A unit that says something else happens without it gets its own line.
    const explained = env.filter((v) => v.purpose || v.ifMissing);
    const told = explained.filter((v, i) => explained.findIndex((x) => x.name === v.name && x.ifMissing === v.ifMissing) === i)
      .map((v, i, all) => ({ ...v, units: [...new Set(env.filter((x) => x.name === v.name && (x.ifMissing === v.ifMissing || (!x.purpose && !x.ifMissing && all.findIndex((y) => y.name === v.name) === i))).map((x) => x.of))] }));
    const several = new Set(env.map((v) => v.of)).size > 1;
    // What stops the system or is not harmless without it comes first.
    told.sort((a, b) => Number(Boolean(b.required)) - Number(Boolean(a.required)) || Number(Boolean(b.ifMissing)) - Number(Boolean(a.ifMissing)));
    const bare = uniqueNames(env.filter((v) => !v.purpose && !v.ifMissing && !told.some((t) => t.name === v.name)));
    // Eight addresses without which the process stops are one thing to know.
    const same = new Map();
    for (const v of told) if (v.ifMissing) (same.get(v.ifMissing) || same.set(v.ifMissing, []).get(v.ifMissing)).push(v);
    for (const [then, list] of same) {
      if (list.length < 3) continue;
      const readers = new Map(); // who reads which: not every unit reads every one
      for (const v of list) (readers.get(v.units.join(', ')) || readers.set(v.units.join(', '), []).get(v.units.join(', '))).push(`\`${v.name}\``);
      L.push(`- ${[...readers].map(([units, names]) => `${names.slice(0, 15).join(', ')}${names.length > 15 ? ', …' : ''}${several ? ` (${units})` : ''}`).join('; ')}${''}. If missing: ${sentences(then, 140)}${at(list[0].reads[0])}`);
      for (const v of list) told.splice(told.indexOf(v), 1);
    }
    for (const v of told.slice(0, CAP.env)) L.push(`- \`${v.name}\`${several ? ` (${v.units.slice(0, 4).join(', ')}${v.units.length > 4 ? ` and ${v.units.length - 4} more` : ''}${v.units.length > 1 ? `; as ${v.of} uses it` : ''})` : ''}${v.purpose ? `: ${sentences(v.purpose, 120)}` : ''}${v.ifMissing ? ` If missing: ${sentences(v.ifMissing, 140)}` : ''}${at(v.reads[0])}`);
    more(L, told.length, CAP.env, '`query env`');
    if (bare.length) L.push(`- ${told.length ? 'Also read' : 'Read'}, with nothing recorded about them: ${bare.slice(0, 15).map((v) => `\`${v.name}\`${v.required ? ' (the code stops without it)' : v.required === false ? ' (has a fallback)' : ''}`).join(', ')}${bare.length > 15 ? `, … ${bare.length - 15} more` : ''}. Where: \`query env\`.`);
    L.push('');
  }

  guideList('decisions', 'Decisions', (x) => `**${x.title}**${x.detail ? `: ${brief(x.detail, 200)}` : ''}`);

  if (model.unknowns.length) {
    L.push('## Open questions');
    for (const u of model.unknowns.slice(0, CAP.unknowns)) L.push(`- ${u.subject}: ${sentences(u.reason, 220)}`);
    more(L, model.unknowns.length, CAP.unknowns, '`query unknowns`');
    L.push('');
  }

  const lims = model.limitations.filter((l) => !/^Dynamic behaviour/.test(l));
  const gaps = model.generator?.analyst ? model.unexplained || [] : [];
  if (lims.length || gaps.length) {
    L.push('## Coverage limits');
    if (gaps.length) L.push(`- Large files that nothing above explains; read them before relying on this overview for a change there: ${gaps.map((f) => `\`${f.file}\``).join(', ')}.`);
    for (const l of lims.slice(0, CAP.limitations)) L.push(`- ${sentences(l, 260)}`);
    more(L, lims.length, CAP.limitations, '`query summary`');
    L.push('');
  }
  return L.join('\n').replace(/\n+$/, '\n');
}
