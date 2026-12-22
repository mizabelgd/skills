// What a request goes through: the files its handler imports, and the files those import, grouped by module.
// It shows who can take part in answering a request. It is not a call graph: the order of calls is not known.
import { ownerIndex } from './insights.mjs';

const MAX_DEPTH = 4;
const MAX_HOPS = 12;
const MAX_FILES = 80;
const UNIT_KINDS = new Set(['service', 'frontend', 'application', 'library', 'function']);

/** Adds `trace: { hops: [{ from, to, files, evidence }], files }` to the interfaces of every unit, and drops their scanner-only `handler`. */
export function traceRequests(components, codeIndex) {
  const imports = new Map();
  for (const [root, from, to, line] of codeIndex?.imports || []) {
    const k = `${root}|${from}`;
    (imports.get(k) || imports.set(k, []).get(k)).push([to, line]);
  }
  for (const l of imports.values()) l.sort((a, b) => a[1] - b[1]);
  const ownerOf = ownerIndex(components, codeIndex?.files ? Object.keys(codeIndex.files)[0] : undefined);
  const handlers = new Set();
  for (const c of components) for (const i of c.interfaces || []) if (i.handler) handlers.add(`${i.handler.root}|${i.handler.file}`);

  for (const c of components)
    for (const i of c.interfaces || []) {
      const h = i.handler;
      delete i.handler;
      if (!h || !UNIT_KINDS.has(c.kind) || (!h.uses && !imports.has(`${h.root}|${h.file}`))) continue;
      const home = ownerOf(h.root, h.file);
      const files = [h.file];
      const seen = new Set(files);
      const hops = new Map();
      let frontier = [h.file];
      for (let d = 0; d < MAX_DEPTH && frontier.length; d++) {
        const next = [];
        for (const from of frontier)
          for (const [to, line] of imports.get(`${h.root}|${from}`) || []) {
            if (from === h.file && h.uses && !h.uses.includes(line)) continue;
            if (handlers.has(`${h.root}|${to}`)) continue; // another request, with its own trace
            const a = ownerOf(h.root, from);
            const b = ownerOf(h.root, to);
            if (!a || !b || (b.layer === 'presentation' && b.id !== home?.id)) continue; // screens and widgets take no part
            if (a.id !== b.id) {
              const k = `${a.id}>${b.id}`;
              const hop = hops.get(k) || (hops.size < MAX_HOPS ? hops.set(k, { from: a.id, to: b.id, files: [], evidence: [{ root: h.root, file: from, line, extractor: 'scanner:imports' }] }).get(k) : null);
              if (hop && !hop.files.includes(to)) hop.files.push(to);
            }
            if (!seen.has(to) && files.length < MAX_FILES) (seen.add(to), files.push(to), next.push(to));
          }
        frontier = next;
      }
      i.trace = { hops: [...hops.values()], files };
    }
}
