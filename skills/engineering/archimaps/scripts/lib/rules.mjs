// Architecture rules: relations the team forbids (`forbid` in .archimaps/config.json).
// Evaluated by `archimaps check` (exit code 1 on a violation) and reported by `build`.
//
//   "forbid": [
//     { "name": "UI never talks to databases", "from": { "kind": "frontend" }, "to": { "kind": ["database", "cache"] } },
//     { "name": "Domain does not import the HTTP layer", "from": { "layer": "domain" }, "to": { "layer": "interface" }, "kinds": ["code-dependency"] }
//   ]
//
// A selector matches a component on every field it sets: kind / layer (string or list), id / name
// (glob with *), tech (case-insensitive substring of any tech). A relation endpoint also matches through
// its enclosing unit, so a module inside a frontend matches { "kind": "frontend" }.

const DEFAULT_KINDS = ['runtime-call', 'async-message'];

const globRe = (g) => new RegExp('^' + String(g).split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$', 'i');
const list = (v) => (Array.isArray(v) ? v : v === undefined ? [] : [v]);

function matches(c, sel) {
  if (!c || !sel) return false;
  if (sel.kind !== undefined && !list(sel.kind).includes(c.kind)) return false;
  if (sel.layer !== undefined && !list(sel.layer).includes(c.layer)) return false;
  if (sel.id !== undefined && !list(sel.id).some((g) => globRe(g).test(c.id))) return false;
  if (sel.name !== undefined && !list(sel.name).some((g) => globRe(g).test(c.name))) return false;
  if (sel.tech !== undefined && !list(sel.tech).some((t) => (c.tech || []).some((x) => x.toLowerCase().includes(String(t).toLowerCase())))) return false;
  return true;
}

/** Returns { rules, violations: [{ rule, relation, from, to, kind, confidence, evidence }] }. */
export function checkRules(model, config) {
  const rules = list(config?.forbid).filter((r) => r && (r.from || r.to));
  const comps = new Map(model.components.map((c) => [c.id, c]));
  const chain = (id) => {
    const out = [];
    let c = comps.get(id);
    const seen = new Set();
    while (c && !seen.has(c.id)) {
      seen.add(c.id);
      out.push(c);
      c = c.parent ? comps.get(c.parent) : null;
    }
    return out;
  };
  const violations = [];
  rules.forEach((rule, i) => {
    const kinds = rule.kinds ? list(rule.kinds) : DEFAULT_KINDS;
    for (const r of model.relations) {
      if (!kinds.includes(r.kind)) continue;
      const fromOk = !rule.from || chain(r.from).some((c) => matches(c, rule.from));
      const toOk = !rule.to || chain(r.to).some((c) => matches(c, rule.to));
      if (fromOk && toOk)
        violations.push({ rule: rule.name || `forbid[${i}]`, relation: r.id, from: r.from, to: r.to, kind: r.kind, confidence: r.confidence, evidence: r.evidence?.[0] ? `${r.evidence[0].root ? r.evidence[0].root + '/' : ''}${r.evidence[0].file}:${r.evidence[0].line}` : null });
    }
  });
  return { rules: rules.length, violations };
}
