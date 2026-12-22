// What reaches a file through imports, inside a unit: files, screens, requests, modules, areas and use cases.
// The imports are read from the working tree when the question is asked, so the answer never comes from an old build
// and model.json does not have to carry an index of every file.
import fs from 'node:fs';
import path from 'node:path';
import { scan } from './scanner.mjs';
import { ALL, bound, declaredAt, mentions, parts, spread } from './symbols.mjs';
import { analyze } from './analyzer.mjs';
import { ownerIndex } from './insights.mjs';
import manifests from './detectors/manifests.mjs';
import imports from './detectors/imports.mjs';
import { TEST_FILE } from './walk.mjs';
import { stripComments } from './source.mjs';

const SCREEN = /(^|\/)(pages?|screens?|views?)\/(?!.*(^|\/)api\/)[^/]+(\/index)?\.(jsx?|tsx?|vue|svelte)$|(Page|Screen|View)\.(jsx?|tsx?|vue|svelte)$/;

/** Imports between the source files of the model's roots: { files: {root: []}, imports: [[root, from, to, line, typeOnly?]], testImports, tests }. Test folders are read too, to tell what covers a file. */
export function readCodeIndex(rootPaths, opts) {
  const inventory = scan(rootPaths, { ...opts, scanTestDirs: true, detectors: [manifests, imports] });
  const at = new Map(inventory.roots.map((r, i) => [r.id, path.resolve(rootPaths[i])]));
  const read = (root, file) => {
    try {
      return fs.readFileSync(path.join(at.get(root), file), 'utf8');
    } catch {
      return null;
    }
  };
  const index = { ...analyze(inventory).codeIndex, tests: inventory.testFiles, read };
  typeUses(index);
  return index;
}

/**
 * In Java, Kotlin and C# an import names a package. What ties two files is the type one declares and the other writes:
 * those uses are added as imports. A type name declared in two files of a root says nothing, and is left out.
 */
function typeUses(index) {
  const TYPED = /\.(java|kt|cs)$/;
  for (const root of new Set([...Object.keys(index.files), ...Object.keys(index.tests || {})])) {
    const source = (index.files[root] || []).filter((f) => TYPED.test(f));
    if (!source.length) continue;
    const text = new Map([...new Set([...source, ...(index.tests?.[root] || []).filter((f) => TYPED.test(f))])].map((f) => [f, stripComments(index.read(root, f) || '', 'java').replace(/"(?:[^"\\\n]|\\.)*"/g, '""')]));
    const home = new Map();
    for (const [f, t] of text) for (const m of t.matchAll(/\b(?:class|interface|enum|record|struct|object)\s+([A-Z]\w+)/g)) home.set(m[1], home.has(m[1]) && home.get(m[1]) !== f ? null : f);
    for (const [f, t] of text) {
      const seen = new Set();
      t.split(/\r?\n/).forEach((l, i) => {
        if (/^\s*(import|using|package|namespace)\b/.test(l)) return;
        for (const [name] of l.matchAll(/\b[A-Z]\w+\b/g)) {
          const to = home.get(name);
          if (!to || to === f || seen.has(to)) continue;
          seen.add(to);
          (source.includes(f) ? index.imports : (index.testImports ||= [])).push([root, f, to, i + 1]);
        }
      });
    }
  }
}

export function createFileGraph(model, index) {
  const firstRoot = model.project?.roots?.[0]?.id;
  const known = new Set(Object.entries(index.files).flatMap(([r, l]) => l.map((f) => `${r}|${f}`)));
  for (const [root, , to] of index.imports) known.add(`${root}|${to}`); // a schema that code is generated from
  // Mocks and helpers are not part of the design, but a change there reaches whoever imports them: tests, and sometimes the application.
  const source = new Set(known);
  const helpers = [...(index.helperImports || []), ...(index.testImports || []).filter(([root, , to]) => !source.has(`${root}|${to}`))];
  for (const [root, from, to] of helpers) known.add(`${root}|${to}`), TEST_FILE.test(from.split('/').pop()) || known.add(`${root}|${from}`);
  const sides = { in: new Map(), out: new Map() };
  for (const [root, from, to, line, typeOnly] of [...index.imports, ...helpers]) {
    const e = { root, from, to, line, typeOnly: Boolean(typeOnly) };
    for (const [side, k] of [['in', `${root}|${to}`], ['out', `${root}|${from}`]]) (sides[side].get(k) || sides[side].set(k, []).get(k)).push(e);
  }
  const testedBy = new Map(); // "root|file" -> [test or helper file, line]
  for (const [root, from, to, line] of index.testImports || []) (testedBy.get(`${root}|${to}`) || testedBy.set(`${root}|${to}`, []).get(`${root}|${to}`)).push([from, line]);
  const allTests = Object.entries(index.tests || {}).flatMap(([root, l]) => l.map((file) => ({ root, file })));
  const stem = (f) => f.split('/').pop().replace(/\.[a-z]+$/i, '').replace(/([._-](test|tests|spec|e2e|cy))$|^test_|Tests?$/i, '').toLowerCase();
  const byImport = (f) => /\.([cm]?[jt]sx?|vue|svelte|py|css|scss|sass|less|json)$/.test(f);
  const folder = (f) => f.slice(0, f.lastIndexOf('/') + 1);

  /** Tests whose imports lead to one of the changed files (nearest first), then tests that only share its name or Go package. */
  function testsOf(mine, reach, uses = () => true) {
    const out = new Map();
    let frontier = [...reach].map(([k, d]) => [k, d]);
    const seen = new Set();
    while (frontier.length) {
      const next = [];
      for (const [k, d] of frontier)
        for (const [from, line] of testedBy.get(k) || []) {
          if (reach.has(k) && !uses(k, from, line)) continue; // it imports another part of the file
          const key = `${k.slice(0, k.indexOf('|'))}|${from}`;
          const prev = out.get(key);
          if (TEST_FILE.test(from.split('/').pop()) && (!prev || prev.depth > d + 1)) out.set(key, { root: key.slice(0, key.indexOf('|')), file: from, basis: 'imports', depth: d + 1, imports: k.slice(k.indexOf('|') + 1), at: { root: key.slice(0, key.indexOf('|')), file: from, line } });
          if (!seen.has(key)) (seen.add(key), next.push([key, d + 1])); // through a helper, a fixture or another test
        }
      frontier = next;
    }
    for (const k of mine) {
      const root = k.slice(0, k.indexOf('|'));
      const file = k.slice(k.indexOf('|') + 1);
      for (const t of allTests) {
        if (t.root !== root || out.has(`${root}|${t.file}`)) continue;
        const samePackage = /_test\.go$/.test(t.file) && /\.go$/.test(file) && folder(t.file) === folder(file);
        if (samePackage || (stem(t.file) === stem(file) && !/^(index|main|app|utils?|helpers?|types|page|route)$/.test(stem(file)))) out.set(`${root}|${t.file}`, { ...t, basis: samePackage ? 'package' : 'name' });
      }
    }
    // Go, Java and C# import packages, not files: name the tests of the same project instead of claiming there is none.
    if (!out.size)
      for (const k of mine) {
        const file = k.slice(k.indexOf('|') + 1);
        if (byImport(file)) continue;
        const path = unitPath(k.slice(0, k.indexOf('|')), file);
        const home = path && path !== '.' ? (/(^|\/)(src|main|app)$/.test(path) ? path.replace(/\/?[^/]+$/, '') : path) : '';
        for (const t of allTests) if (home && t.file.startsWith(`${home}/`) && t.file.split('.').pop() === file.split('.').pop()) out.set(`${t.root}|${t.file}`, { ...t, basis: 'project' });
      }
    return [...out.values()].sort((a, b) => (a.depth ?? 99) - (b.depth ?? 99) || a.file.localeCompare(b.file));
  }

  const ownerOf = ownerIndex(model.components, firstRoot);
  const unitOf = ownerIndex(model.components.filter((c) => c.kind !== 'module'), firstRoot);
  const unitPath = (root, file) => unitOf(root, file)?.properties.path;

  /** Files on one side of the imports of `keys` ("root|file"), nearest first. */
  function walk(keys, side, depth = Infinity) {
    const seen = new Set(keys);
    const out = [];
    let frontier = [...keys];
    for (let d = 1; d <= depth && frontier.length; d++) {
      const next = [];
      for (const k of frontier)
        for (const e of sides[side].get(k) || []) {
          const file = side === 'in' ? e.from : e.to;
          const key = `${e.root}|${file}`;
          if (seen.has(key)) continue;
          seen.add(key);
          out.push({ root: e.root, file, depth: d, via: k.slice(k.indexOf('|') + 1), at: { root: e.root, file: e.from, line: e.line }, ...(e.typeOnly ? { typeOnly: true } : {}) });
          next.push(key);
        }
      frontier = next;
    }
    return out.sort((a, b) => a.depth - b.depth || a.file.localeCompare(b.file));
  }

  const modules_ = new Map();
  const moduleOf = (k) => {
    if (!modules_.has(k)) {
      const file = k.slice(k.indexOf('|') + 1);
      const text = /\.([cm]?[jt]sx?|go|py)$/.test(file) ? index.read?.(k.slice(0, k.indexOf('|')), file) : null;
      modules_.set(k, text ? parts(file, text) : null);
    }
    return modules_.get(k);
  };
  /** Importers of a file. A Go import names a package: it reaches every file of the folder, and those files share their names. */
  const packageOf = new Map();
  for (const k of known) if (/\.go$/.test(k)) (packageOf.get(folder(k)) || packageOf.set(folder(k), []).get(folder(k))).push(k);
  const importers = (k) => {
    if (!/\.go$/.test(k)) return sides.in.get(k) || [];
    const pkg = packageOf.get(folder(k)) || [k];
    const root = k.slice(0, k.indexOf('|'));
    return [...pkg.flatMap((x) => sides.in.get(x) || []), ...pkg.filter((x) => x !== k).map((x) => ({ root, from: x.slice(x.indexOf('|') + 1), to: k.slice(k.indexOf('|') + 1), line: 1, samePackage: true }))];
  };

  /**
   * What reaches the changed files, by the names each importer takes from them. Returns the files reached, nearest first, the
   * state of each one, and the direct importers that use none of what changed.
   */
  function follow(mine, changedNames) {
    const state = new Map(); // key -> { core, soft, out }
    const files = new Map();
    const unused = new Map();
    const set = (k, core, soft, exported = null) => {
      const s = state.get(k) || state.set(k, { core: new Set(), soft: new Set(), extra: new Set(), out: null }).get(k);
      const before = s.out ? s.out.core.size + s.out.soft.size : -1;
      core.forEach((n) => s.core.add(n));
      soft.forEach((n) => s.soft.add(n));
      exported?.forEach((n) => s.extra.add(n));
      s.out = spread(moduleOf(k), s.core, s.soft);
      s.extra.forEach((n) => s.out.core.add(n));
      return s.out.core.size + s.out.soft.size > before;
    };
    let frontier = [];
    for (const k of mine) (set(k, changedNames.get(k) || new Set([ALL]), new Set()), frontier.push(k));
    for (let d = 1; frontier.length; d++) {
      const next = new Set();
      for (const k of frontier) {
        const { out } = state.get(k);
        // In Go a package shares its names; a whole changed file is the names it declares.
        const goNames = /\.go$/.test(k) && out.core.has(ALL) ? new Set((moduleOf(k)?.statements || []).flatMap((s) => s.declares)) : out.core;
        for (const e of importers(k)) {
          const key = `${e.root}|${e.from}`;
          const mod = moduleOf(key);
          const core = e.samePackage ? { locals: goNames, exported: new Set(), names: [] } : bound(mod, e.line, goNames);
          const soft = e.samePackage || !out.soft.size ? { locals: new Set(), exported: new Set() } : bound(mod, e.line, out.soft) || { locals: new Set(), exported: new Set() };
          const uses = !core || core.sideEffect || core.locals.size || core.exported.size || soft.locals.size || soft.exported.size;
          if (e.samePackage && !(mod && mod.statements.some((s) => !s.import && mentions(s.body, core.locals)))) continue;
          if (!uses) {
            if (!state.has(key) && !unused.has(key)) unused.set(key, { root: e.root, file: e.from, depth: d, via: e.to, at: { root: e.root, file: e.from, line: e.line } });
            continue;
          }
          if (!mine.includes(key) && !files.has(key)) files.set(key, { root: e.root, file: e.from, depth: d, via: e.to, at: { root: e.root, file: e.from, line: e.line }, ...(e.typeOnly ? { typeOnly: true } : {}), ...(e.samePackage ? { samePackage: true } : {}), ...(core?.names?.length ? { uses: core.names } : {}) });
          const grew = !core ? set(key, new Set([ALL]), new Set()) : set(key, core.locals, new Set([...soft.locals]), new Set([...core.exported, ...soft.exported]));
          if (grew) next.add(key);
        }
      }
      frontier = [...next];
    }
    for (const k of [...unused.keys()]) if (files.has(k)) unused.delete(k);
    const order = (a, b) => a.depth - b.depth || a.file.localeCompare(b.file);
    return { state, files: [...files.values()].sort(order), unused: [...unused.values()].sort(order) };
  }
  /** Whether what sits at a line is itself affected, not only something else in the file. true when the file cannot be split. */
  function lineAffected(state, k, from, to = from, until = null, near = false, exact = null) {
    const mod = moduleOf(k);
    const s = state.get(k);
    if (!s) return false;
    if (!mod || s.core.has(ALL)) return true;
    const st = mod.statements.filter((x) => x.from <= to && x.to >= from);
    if (!st.length) return false;
    if (!st.some((x) => s.out.hit.has(x))) return false;
    // Asked about one call: the step has to make it, or be inside the function that does.
    if (exact) return st.some((x) => x.declares.some((n) => exact.has(n))) || mentions(st[0].body.split('\n').slice(Math.max(0, from - st[0].from), to - st[0].from + 1).join('\n'), s.out.names);
    // A step inside a long function: the function uses what changed, the step may not.
    if (near && st[0].to - st[0].from > 40 && !mentions(st[0].body.split('\n').slice(Math.max(0, from - st[0].from - 2), to - st[0].from + 3).join('\n'), s.out.names)) return false;
    if (until === null) return true;
    const lines = st[0].body.split('\n');
    return mentions(lines.slice(Math.max(0, from - st[0].from), until - st[0].from).join('\n'), s.out.names);
  }

  /** `changed`: "root|file" -> names or line ranges that changed in it; a file without an entry changed as a whole. */
  function impact(keys, changed = new Map(), { exact = false } = {}) {
    const mine = keys.filter((k) => known.has(k));
    const changedNames = new Map();
    const unknownNames = [];
    for (const k of mine) {
      const c = changed.get(k);
      const mod = c && moduleOf(k);
      if (!mod) continue;
      if (c.names) {
        const has = new Set(mod.statements.flatMap((s) => [...s.declares, ...s.exports.map((x) => x.as)]));
        const found = c.names.flatMap((n) => (has.has(n) ? [n] : has.has(`.${n}`) ? [`.${n}`] : (unknownNames.push(n), [])));
        if (found.length) changedNames.set(k, new Set(found.flatMap((n) => [n, ...mod.statements.flatMap((s) => s.exports.filter((x) => x.as === n).map((x) => x.name))])));
      } else if (c.lines) {
        const names = declaredAt(mod, c.lines);
        if (names.size) changedNames.set(k, names);
      }
    }
    const { state, files, unused } = follow(mine, changedNames);
    const reach = new Map([...mine.map((k) => [k, 0]), ...files.map((f) => [`${f.root}|${f.file}`, f.depth])]);
    const depthOf = (root, file) => reach.get(`${root || firstRoot}|${file}`);
    const nearest = (a, b) => a.depth - b.depth || (a.name || a.file).localeCompare(b.name || b.file);

    const modules = new Map();
    for (const f of files) {
      const o = ownerOf(f.root, f.file);
      if (!o) continue;
      const m = modules.get(o.id) || modules.set(o.id, { id: o.id, name: o.name, files: 0, direct: 0 }).get(o.id);
      m.files++;
      if (f.depth === 1) m.direct++;
    }
    const areas = model.components.filter((c) => c.kind === 'area').map((c) => {
      const hit = c.properties.members.map((f) => depthOf(c.root, f)).filter((d) => d !== undefined);
      return hit.length ? { id: c.id, name: c.name, files: hit.length, depth: Math.min(...hit) } : null;
    }).filter(Boolean).sort(nearest);
    // A use case is touched when a step cites a changed file, and may be when a step cites a file that imports one.
    // A database schema is used through the client generated from it: the queries sit one file further.
    const schema = mine.length > 0 && mine.every((k) => /\.prisma$/.test(k));
    const within = schema ? 2 : 1;
    const useCases = (model.useCases || []).map((u) => {
      const steps = u.steps.map((s, i) => ({ n: i + 1, title: s.title, depth: Math.min(...s.evidence.map((e) => (lineAffected(state, `${e.root || firstRoot}|${e.file}`, e.line, e.endLine || e.line, null, !schema, exact ? changedNames.get(`${e.root || firstRoot}|${e.file}`) || new Set() : null) ? depthOf(e.root, e.file) ?? Infinity : Infinity))) })).filter((s) => s.depth <= within);
      return steps.length ? { id: u.id, name: u.name, depth: Math.min(...steps.map((s) => s.depth)), steps } : null;
    }).filter(Boolean).sort(nearest);
    const requests = [];
    for (const c of model.components)
      if (c.kind !== 'module') for (const i of c.interfaces || []) {
        const h = i.evidence[0]; // its handler; the other citations are the routers that mount it
        const d = depthOf(h?.root, h?.file) ?? Infinity;
        if (d === Infinity) continue;
        const key = `${h.root || firstRoot}|${h.file}`;
        const st = moduleOf(key)?.statements.find((x) => h.line >= x.from && h.line <= x.to);
        const inSame = (c.interfaces || []).filter((x) => x.evidence[0]?.file === h.file && st && x.evidence[0].line > h.line && x.evidence[0].line <= st.to).map((x) => x.evidence[0].line);
        const several = st && (c.interfaces || []).some((x) => x !== i && x.evidence[0]?.file === h.file && x.evidence[0].line !== h.line && x.evidence[0].line >= st.from && x.evidence[0].line <= st.to);
        // Several requests registered inside one function: each one is judged by its own lines.
        if (lineAffected(state, key, h.line, h.line, several ? Math.min(st.to + 1, ...inSame) : null)) requests.push({ unit: c.name, type: i.type, method: i.method, path: i.path, depth: d, at: i.evidence[0] });
      }
    requests.sort((a, b) => a.depth - b.depth || a.path.localeCompare(b.path));
    const screens = [...reach].map(([k, depth]) => ({ root: k.slice(0, k.indexOf('|')), file: k.slice(k.indexOf('|') + 1), depth })).filter((f) => SCREEN.test(f.file)).sort(nearest);
    const tests = testsOf(mine, reach, (k, from, line) => {
      const s = state.get(k);
      const b = s && index.read && bound(moduleOf(`${k.slice(0, k.indexOf('|'))}|${from}`), line, new Set([...s.out.core, ...s.out.soft]));
      return !s || !b || Boolean(b.sideEffect || b.locals.size || b.exported.size);
    });
    // Tests that import a reached file, but another part of it: near, and worth saying instead of "none".
    const nearby = testsOf(mine, reach).filter((t) => t.basis === 'imports' && !tests.some((x) => x.file === t.file));
    const unlinked = allTests.filter((t) => byImport(t.file) && (/(^|\/)(e2e|cypress|playwright)\//.test(t.file) || !(index.testImports || []).some(([r, f]) => r === t.root && f === t.file)) && !tests.some((x) => x.file === t.file) && !nearby.some((x) => x.file === t.file)).map((t) => t.file); // a browser test imports no source
    // The same file kept in two units, without a shared library: a change to one is usually due in the other.
    const twins = [];
    for (const k of mine) {
      const own = new Set((moduleOf(k)?.statements || []).flatMap((s) => s.declares));
      if (own.size < 3) continue;
      for (const o of source) {
        if (o === k || o.split('/').pop() !== k.split('/').pop()) continue;
        const theirs = new Set((moduleOf(o)?.statements || []).flatMap((s) => s.declares));
        const same = [...own].filter((n) => theirs.has(n)).length;
        if (same >= 0.7 * Math.max(own.size, theirs.size)) twins.push({ file: k.replace('|', '/'), twin: o.replace('|', '/'), same, of: Math.max(own.size, theirs.size) });
      }
    }
    return { ...(twins.length ? { twins } : {}), tests, ...(nearby.length ? { nearbyTests: nearby } : {}), testsByImport: mine.every((k) => byImport(k)), unlinkedTests: unlinked, known: mine.length, ...(unused.length ? { unused } : {}), ...(unknownNames.length ? { unknownNames } : {}), names: [...changedNames.values()].flatMap((s) => [...s]).map((n) => n.replace(/^\./, '')), notScanned: keys.filter((k) => !known.has(k)).map((k) => k.replace('|', '/')), files, direct: files.filter((f) => f.depth === 1).length, modules: [...modules.values()].sort((a, b) => b.direct - a.direct || b.files - a.files || a.name.localeCompare(b.name)), areas, screens, requests, useCases };
  }

  return { has: (k) => known.has(k), walk, impact };
}
