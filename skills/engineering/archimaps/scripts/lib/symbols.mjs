// Which part of a JavaScript, TypeScript, Go or Python file a change reaches: exported names, followed from file to file.
// Read by statement, not by a type checker: a top-level statement that names something changed is taken as changed. That
// errs on the side of reaching too much, and anything it cannot read (a namespace import, `export *`, CommonJS,
// Vue and Svelte files) counts as the whole file.
import { escapeRe, stripComments } from './source.mjs';

const READABLE = /\.([cm]?[jt]sx?)$/;
export const ALL = '*';

const split = (s) => s.split(',').map((x) => x.trim().replace(/^type\s+/, '')).filter(Boolean).map((x) => {
  const [from, to] = x.split(/\s+as\s+|\s*:\s*/);
  return { name: from.trim(), as: (to || from).trim().replace(/\s*=.*$/, '') };
});

/** Top-level statements of a file, with the names they declare, export and import. null when the file cannot be read this way. */
function parseModule(file, text) {
  if (!READABLE.test(file) || text.length > 400000) return null;
  const lines = stripComments(text, 'js').split(/\r?\n/);
  const starts = [];
  lines.forEach((l, i) => /^[A-Za-z_$@'"`(\[]/.test(l) && starts.push(i));
  if (!starts.length) return { statements: [], commonjs: false };
  const statements = starts.map((from, k) => {
    const to = (starts[k + 1] ?? lines.length) - 1;
    const body = lines.slice(from, to + 1).join('\n');
    const st = { from: from + 1, to: to + 1, body, declares: [], exports: [] };
    let m;
    if ((m = body.match(/^import\s+(?:type\s+)?([\s\S]*?)\s*from\s*['"][^'"]+['"]/)) || (m = body.match(/^import\s*(?=['"])/))) {
      st.import = { names: [], whole: null };
      const spec = m[1] || '';
      const braces = spec.match(/\{([\s\S]*)\}/);
      if (braces) st.import.names.push(...split(braces[1]));
      const rest = spec.replace(/\{[\s\S]*\}/, '').replace(/,/g, ' ').trim();
      const ns = rest.match(/\*\s+as\s+([\w$]+)/);
      if (ns) st.import.whole = ns[1];
      const def = rest.replace(/\*\s+as\s+[\w$]+/, '').trim();
      if (def) st.import.names.push({ name: 'default', as: def });
    } else if ((m = body.match(/^export\s+(?:type\s+)?\{([\s\S]*?)\}(\s*from\s*['"])?/))) {
      if (m[2]) st.reexport = split(m[1]);
      else st.exports = split(m[1]);
    } else if ((m = body.match(/^export\s+\*(?:\s+as\s+([\w$]+))?\s*from/))) st.reexportAll = m[1] || true;
    else if ((m = body.match(/^(export\s+)?(default\s+)?(?:declare\s+)?(?:async\s+)?(?:abstract\s+)?(function\*?|class|const|let|var|enum|interface|type|namespace)\s+(?:enum\s+)?(\{[\s\S]*?\}|\[[\s\S]*?\]|[\w$]+)/))) {
      st.declares = /^[{[]/.test(m[4]) ? split(m[4].slice(1, -1)).map((x) => x.as.replace(/^\.\.\./, '')) : [m[4]];
      if (m[1]) st.exports = m[2] ? [{ name: m[4], as: 'default' }] : st.declares.map((n) => ({ name: n, as: n }));
      if (/\brequire\(/.test(body) && /^(const|let|var)\b/.test(body)) st.requires = /^\{/.test(m[4]) ? { names: split(m[4].slice(1, -1)) } : { whole: m[4] };
    } else if ((m = body.match(/^module\.exports\s*=\s*(?:async\s+)?(?:function\*?|class)\s+([\w$]+)/)) || (m = body.match(/^(?:module\.)?exports\.([\w$]+)\s*=/))) {
      st.declares = [m[1]];
    } else if (/^export\s+default\b/.test(body)) {
      st.exportsDefault = true;
    } else {
      // `app.use(routes)`, `router.get(…)`: what the statement changes is the object it is called on
      const base = body.match(/^([\w$]+)\s*[.(=[]/);
      if (base) st.touches = base[1];
    }
    return st;
  });
  return { statements, commonjs: /\bmodule\.exports\b|^\s*exports\.\w/m.test(lines.join('\n')) };
}

/** Go and Python, by their top-level blocks. */
function parseBlocks(file, text) {
  const go = /\.go$/.test(file);
  const lines = stripComments(text, go ? 'go' : 'py').split(/\r?\n/);
  const starts = [];
  lines.forEach((l, i) => (go ? /^(func|type|var|const|import)\b/ : /^[A-Za-z_@]/).test(l) && starts.push(i));
  const statements = starts.map((from, k) => {
    const to = (starts[k + 1] ?? lines.length) - 1;
    const body = lines.slice(from, to + 1).join('\n');
    const st = { from: from + 1, to: to + 1, body, declares: [], exports: [] };
    let m;
    if (go) {
      if (/^import\b/.test(body)) {
        st.packages = [...body.matchAll(/^\s*(?:import\s+)?(?:([\w.]+)\s+)?"([^"]+)"/gm)].map((x) => ({ as: x[1] || x[2].split('/').filter((p) => !/^v\d+$/.test(p)).pop(), spec: x[2], line: from + 1 + body.slice(0, x.index).split('\n').length - (/^\n/.test(x[0]) ? 0 : 1) }));
        st.import = { names: [], whole: null };
      } else if ((m = body.match(/^func\s+\([^)]*\)\s*(\w+)/))) st.declares = [`.${m[1]}`];
      else if ((m = body.match(/^(?:func|type|var|const)\s+(\w+)/))) st.declares = [m[1]];
      else st.declares = [...body.matchAll(/^\t(\w+)(?:\s*,\s*\w+)*\s+.*$/gm)].map((x) => x[1]); // var ( … ) and const ( … )
    } else if ((m = body.match(/^from\s+\S+\s+import\s+([\s\S]*)/))) st.import = { names: /\*/.test(m[1]) ? [] : split(m[1].replace(/[()\\]/g, '')), whole: null, star: /\*/.test(m[1]) };
    else if ((m = body.match(/^import\s+([\w.]+)(?:\s+as\s+(\w+))?/))) st.import = { names: [], whole: m[2] || m[1] };
    else if ((m = body.match(/^(?:async\s+)?(?:def|class)\s+(\w+)/)) || (m = body.match(/^(\w+)\s*(?::[^=\n]+)?=(?!=)/))) st.declares = [m[1]];
    else if ((m = body.match(/^@([\w.]+)/))) st.decorator = true;
    st.exports = st.declares.map((n) => ({ name: n, as: n }));
    return st;
  });
  // A decorator belongs to the function below it: `@app.get("/x")`.
  for (let k = statements.length - 2; k >= 0; k--)
    if (statements[k].decorator) {
      const next = statements[k + 1];
      Object.assign(statements[k], { to: next.to, body: `${statements[k].body}\n${next.body}`, declares: next.declares, exports: next.exports });
      statements.splice(k + 1, 1);
    }
  return { statements, go, commonjs: false };
}

/** The parts of a source file, or null when it cannot be split. */
export function parts(file, text) {
  if (/\.(go|py)$/.test(file)) return parseBlocks(file, text);
  return parseModule(file, text);
}

const patterns = new Map();
const pattern = (n) => patterns.get(n) || patterns.set(n, n[0] === '.' ? new RegExp(`${escapeRe(n)}(?![\\w$])`) : new RegExp(`(?<![\\w$]|[^.]\\.)${escapeRe(n)}(?![\\w$])`)).get(n);
export const mentions = (body, set) => [...set].some((n) => pattern(n).test(body));

/**
 * Close what changed over one file. `core`: names whose own behaviour changes. `soft`: objects that something changed is
 * attached to (`app.use(routes)` touches `app`): they lead to other files, but do not make every use of `app` affected.
 */
export function spread(mod, core, soft) {
  if (!mod) return { core: new Set([ALL]), soft: new Set(), hit: null };
  const everything = core.has(ALL);
  const c = new Set(everything ? mod.statements.flatMap((s) => [...s.declares, s.touches].filter(Boolean)) : core);
  const s = new Set(soft);
  const hit = new Set(everything ? mod.statements : []);
  for (let grew = true; grew; ) {
    grew = false;
    for (const st of mod.statements) {
      if (st.import || st.reexport || st.reexportAll) continue;
      const own = st.declares.some((d) => c.has(d));
      if (!hit.has(st) && (own || mentions(st.body, c))) {
        hit.add(st);
        grew = true;
        for (const d of st.declares) c.add(d);
        if (st.touches && !c.has(st.touches)) s.add(st.touches);
      } else if (!hit.has(st) && st.declares.some((d) => !s.has(d)) && mentions(st.body, s)) {
        st.declares.forEach((d) => s.add(d));
        grew = true;
      }
    }
  }
  const out = (set, viaHit) => {
    const e = new Set();
    for (const st of mod.statements) {
      for (const x of st.exports) if (set.has(x.name)) e.add(x.as);
      if (st.exportsDefault && (viaHit ? hit.has(st) : mentions(st.body, set))) e.add('default');
    }
    return e;
  };
  const coreOut = everything ? new Set([ALL]) : out(c, true);
  const softOut = out(s, false);
  if (mod.commonjs && hit.size) coreOut.add(ALL);
  return { core: coreOut, soft: softOut, hit, names: c };
}

/**
 * What an importer binds of the changed names of the file it imports on `line`. Returns { locals, exported, names }, or null
 * when it cannot be told and the whole importer must count.
 */
export function bound(mod, line, exported) {
  if (!mod) return null;
  const st = mod.statements.find((x) => line >= x.from && line <= x.to);
  if (!st) return null;
  const all = exported.has(ALL);
  const has = (n) => all || exported.has(n);
  const under = (whole) => (all ? [whole] : [...exported].map((n) => (n === 'default' ? whole : `${whole}.${n}`)));
  if (st.packages) {
    const p = st.packages.find((x) => x.line === line) || st.packages[0];
    const wanted = [...exported].map((n) => (n[0] === '.' ? n : `${p.as}.${n}`)); // `.Name` is a method: called on a value, not on the package
    const used = all ? [p.as] : wanted.filter((n) => mod.statements.some((x) => !x.import && pattern(n).test(x.body)));
    return { locals: new Set(used), exported: new Set(), names: used.map((n) => n.replace(/^.*\./, '')) };
  }
  if (st.import?.star) return { locals: new Set(all ? [ALL] : exported), exported: new Set(), names: [] };
  if (st.import || st.requires) {
    const im = st.import || { names: st.requires.names || [], whole: st.requires.whole || null };
    if (!im.names.length && !im.whole) return { sideEffect: true, locals: new Set(), exported: new Set(), names: [] };
    const got = im.names.filter((x) => has(x.name));
    return { locals: new Set([...got.map((x) => x.as), ...(im.whole ? under(im.whole) : [])]), exported: new Set(), names: got.map((x) => (x.name === 'default' ? x.as : x.name)) };
  }
  if (st.reexport) {
    const got = st.reexport.filter((x) => has(x.name));
    return { locals: new Set(), exported: new Set(got.map((x) => x.as)), names: got.map((x) => x.name) };
  }
  if (st.reexportAll) return { locals: new Set(), exported: st.reexportAll === true ? new Set([...exported].filter((x) => x !== 'default')) : new Set(exported.size ? [st.reexportAll] : []), names: [] };
  // `lazy(() => import('./page'))`: the statement around the import uses the file as a whole
  return { locals: new Set(st.declares), exported: new Set(st.exportsDefault ? ['default'] : []), names: [] };
}

/** The names declared by the statements that hold these lines; ALL when a line is outside every declaration. */
export function declaredAt(mod, ranges) {
  const out = new Set();
  if (!mod) return new Set([ALL]);
  for (const [from, to] of ranges)
    for (let l = from; l <= to; l++) {
      const st = mod.statements.find((x) => l >= x.from && l <= x.to);
      if (!st) continue; // a blank line or a comment above the first statement
      if (st.import) st.import.names.forEach((n) => out.add(n.as)), st.import.whole && out.add(st.import.whole);
      else if (st.declares.length) st.declares.forEach((d) => out.add(d));
      else return new Set([ALL]);
    }
  return out;
}
