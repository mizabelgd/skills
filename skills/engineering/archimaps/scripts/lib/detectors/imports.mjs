// Detector: source-level imports, used to build the *code dependency* graph
// (Service Map). These facts never imply runtime communication.
//   import        { spec, resolved? (relative path within the root) , lang }
//   code-package  { name } (Java/Kotlin package or C# namespace declared by the file)
import { CODE_LANGS, langOf } from '../source.mjs';
import { dirOf } from '../util.mjs';

const JS_EXT = ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.vue', '.svelte', '/index.ts', '/index.tsx', '/index.js', '/index.jsx', '/index.mjs'];

function normalize(p) {
  const out = [];
  for (const seg of p.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') out.pop();
    else out.push(seg);
  }
  return out.join('/');
}

export default {
  id: 'imports',
  match: (rel, lang) => CODE_LANGS.has(lang),
  detect(ctx) {
    const { code, lang, rel, fileSet } = ctx;
    const out = [];
    const dir = dirOf(rel);
    const add = (i, spec, resolved) => out.push({ type: 'import', lang, spec, resolved: resolved || null, file: rel, dir, evidence: [ctx.ev(i, 'imports')] });

    if (lang === 'js') {
      code.forEach((l, i) => {
        for (const m of l.matchAll(/(?:\bfrom\s+|^\s*import\s+|require\(\s*|import\(\s*)['"]([^'"]+)['"]/g)) {
          const spec = m[1];
          if (spec.startsWith('.')) {
            const base = normalize(`${dir}/${spec}`);
            const hit = JS_EXT.map((e) => base + e).find((p) => fileSet.has(p)) || base.replace(/\.js$/, '.ts');
            add(i, spec, fileSet.has(hit) ? hit : null);
          } else if (/^[@~]\//.test(spec)) {
            // common path aliases (@/x, ~/x) -> src/x
            const candidates = ['src/', 'app/', ''].map((p) => normalize(`${p}${spec.slice(2)}`));
            let hit = null;
            for (const c of candidates) {
              for (let d = dir; ; d = dirOf(d)) {
                const base = normalize(`${d}/${c}`);
                hit = JS_EXT.map((e) => base + e).find((p) => fileSet.has(p));
                if (hit || !d) break;
              }
              if (hit) break;
            }
            add(i, spec, hit);
          } else add(i, spec, null);
        }
      });
    } else if (lang === 'py') {
      code.forEach((l, i) => {
        const m = l.match(/^\s*from\s+(\.*)([\w.]*)\s+import\s+([\w*, ()]+)/) || l.match(/^\s*import\s+([\w.]+)()()/);
        if (!m) return;
        const isFrom = l.trim().startsWith('from');
        const dots = isFrom ? m[1] : '';
        const mod = isFrom ? m[2] : m[1];
        let resolved = null;
        const tryPaths = (basePath) => {
          for (const p of [basePath + '.py', basePath + '/__init__.py']) if (fileSet.has(p)) return p;
          // `from pkg import module` -> pkg/module.py
          if (isFrom && m[3]) {
            const first = m[3].replace(/[()]/g, '').split(',')[0].trim();
            const sub = normalize(`${basePath}/${first}`);
            if (fileSet.has(sub + '.py')) return sub + '.py';
          }
          return null;
        };
        if (dots) {
          let base = dir;
          for (let k = 1; k < dots.length; k++) base = dirOf(base);
          resolved = tryPaths(normalize(`${base}/${mod.replace(/\./g, '/')}`));
        } else {
          const modPath = mod.replace(/\./g, '/');
          for (let d = dir; ; d = dirOf(d)) {
            resolved = tryPaths(normalize(`${d}/${modPath}`));
            if (resolved || !d) break;
          }
        }
        add(i, (dots || '') + mod, resolved);
      });
    } else if (lang === 'go') {
      let inBlock = false;
      code.forEach((l, i) => {
        if (/^\s*import\s*\($/.test(l)) return void (inBlock = true);
        if (inBlock && /^\s*\)/.test(l)) return void (inBlock = false);
        const m = l.match(/^\s*(?:import\s+)?(?:[\w.]+\s+)?"([^"]+)"\s*$/);
        if (m && (inBlock || /^\s*import/.test(l))) add(i, m[1], null);
      });
    } else if (lang === 'java' || lang === 'cs') {
      code.forEach((l, i) => {
        const pkg = lang === 'java' ? l.match(/^\s*package\s+([\w.]+)/) : l.match(/^\s*namespace\s+([\w.]+)/);
        if (pkg) out.push({ type: 'code-package', lang, name: pkg[1], file: rel, dir, evidence: [ctx.ev(i, 'imports')] });
        const imp = lang === 'java' ? l.match(/^\s*import\s+(?:static\s+)?([\w.]+?)(?:\.\*)?\s*;?\s*$/) : l.match(/^\s*using\s+(?:static\s+)?([\w.]+)\s*;/);
        if (imp) add(i, imp[1], null);
      });
    } else if (lang === 'rb' || lang === 'php' || lang === 'rs') {
      code.forEach((l, i) => {
        const m = l.match(/^\s*require_relative\s+['"]([^'"]+)['"]/) || l.match(/^\s*use\s+(crate::[\w:]+)/) || l.match(/^\s*use\s+([A-Z][\w\\]+)\s*;/);
        if (m) add(i, m[1], null);
      });
    }
    void langOf;
    return out;
  },
};
