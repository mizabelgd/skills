// Minimal JSON-Schema (draft-07 subset) validator: type, enum, required,
// properties, additionalProperties:false, items, pattern, minLength, $ref.
// Enough for the Archimaps model; avoids a runtime dependency.

export function checkSchema(schema, value) {
  const errors = [];
  const resolve = (ref) => ref.replace(/^#\//, '').split('/').reduce((o, k) => o[k], schema);
  const typeOk = (t, v) =>
    t === 'array' ? Array.isArray(v) : t === 'integer' ? Number.isInteger(v) : t === 'object' ? v !== null && typeof v === 'object' && !Array.isArray(v) : t === 'null' ? v === null : typeof v === t;

  function walk(s, v, path) {
    if (errors.length > 200) return;
    if (s.$ref) return walk(resolve(s.$ref), v, path);
    if (s.type) {
      const types = [].concat(s.type);
      if (!types.some((t) => typeOk(t, v))) return void errors.push(`${path || '/'}: expected ${types.join('|')}`);
    }
    if (s.enum && !s.enum.includes(v)) errors.push(`${path}: "${v}" is not one of ${s.enum.join(', ')}`);
    if (typeof v === 'string') {
      if (s.minLength && v.length < s.minLength) errors.push(`${path}: shorter than ${s.minLength}`);
      if (s.pattern && !new RegExp(s.pattern).test(v)) errors.push(`${path}: does not match ${s.pattern}`);
    }
    if (Array.isArray(v) && s.items) v.forEach((x, i) => walk(s.items, x, `${path}/${i}`));
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      for (const r of s.required || []) if (!(r in v)) errors.push(`${path}: missing "${r}"`);
      for (const [k, sub] of Object.entries(s.properties || {})) if (k in v && v[k] !== undefined) walk(sub, v[k], `${path}/${k}`);
      if (s.additionalProperties === false) for (const k of Object.keys(v)) if (!(k in (s.properties || {}))) errors.push(`${path}: unexpected property "${k}"`);
    }
  }
  walk(schema, value, '');
  return errors;
}
