// Detector: persisted data entities (tables, ORM models, collections).
// Emits { type: 'entity', name, tech, style, symbol? } so the Analyzer can say *what* a data store holds,
// { type: 'entity-drop', name } for tables a later migration removes,
// and { type: 'entity-ref', from, to?, toSymbol?, field } for foreign keys written in the schema.
import { CODE_LANGS } from '../source.mjs';

const SQL_FILE = /\.sql$/i;

export default {
  id: 'entities',
  match: (rel, lang) => SQL_FILE.test(rel) || lang === 'prisma' || CODE_LANGS.has(lang),
  detect(ctx) {
    const out = [];
    const seen = new Set();
    const add = (i, name, tech, style) => {
      const n = String(name).replace(/^["'`[]|["'`\]]$/g, '').split('.').pop();
      if (!n || seen.has(n.toLowerCase()) || n.length > 64) return;
      seen.add(n.toLowerCase());
      out.push({ type: 'entity', name: n, tech, style, file: ctx.rel, dir: ctx.dir, evidence: [ctx.ev(i, 'entities')] });
    };
    const { rel, lang } = ctx;
    const clean = (n) => String(n).replace(/["'`[\]]/g, '').split('.').pop();
    const ref = (i, from, target, field) => from && out.push({ type: 'entity-ref', from: clean(from), ...target, field, file: ctx.rel, dir: ctx.dir, evidence: [ctx.ev(i, 'entities')] });

    if (SQL_FILE.test(rel)) {
      let table = null;
      ctx.lines.forEach((l, i) => {
        const code = l.replace(/--.*$/, '');
        const m = code.match(/\bcreate\s+table\s+(?:if\s+not\s+exists\s+)?((?:[\w"`[\]]+\.)?[\w"`[\]]+)/i);
        if (m) add(i, m[1], 'SQL', 'table');
        const drop = !/(^|[/._-])(down|rollback|undo|revert)([/._-]|$)/i.test(rel) && code.match(/\bdrop\s+table\s+(?:if\s+exists\s+)?((?:[\w"`[\]]+\.)?[\w"`[\]]+)/i);
        if (drop) out.push({ type: 'entity-drop', name: clean(drop[1]), file: rel, dir: ctx.dir, evidence: [ctx.ev(i, 'entities')] });
        const alter = code.match(/\balter\s+table\s+(?:only\s+)?(?:if\s+exists\s+)?((?:[\w"`[\]]+\.)?[\w"`[\]]+)/i);
        if (m || alter) table = (m || alter)[1];
        const fk = code.match(/\breferences\s+((?:[\w"`[\]]+\.)?[\w"`[\]]+)/i);
        if (fk && table) {
          const field = (code.match(/foreign\s+key\s*\(\s*([^)]+)\)/i) || code.replace(/^.*\bcreate\s+table[^(]*\(/i, '').match(/^\s*(?:add\s+(?:column\s+)?)?(["`[]?\w+["`\]]?)/i) || [])[1];
          ref(i, table, { to: clean(fk[1]) }, field && field.replace(/["'`[\]]/g, '').trim());
        }
        if (/;\s*$/.test(code)) table = null;
      });
      return out;
    }
    const code = ctx.code;
    if (lang === 'prisma') {
      let model = null;
      code.forEach((l, i) => {
        const m = l.match(/^\s*model\s+(\w+)\s*\{/);
        if (m) add(i, (model = m[1]), 'Prisma', 'model');
        else if (/^\s*\}/.test(l)) model = null;
        const r = model && l.match(/^\s*\w+\s+(\w+)\??\s+@relation\([^)]*fields:\s*\[([^\]]+)\]/);
        if (r) ref(i, model, { to: r[1] }, r[2].trim());
      });
      return out;
    }
    let current = null; // the entity whose definition we are inside
    code.forEach((l, i) => {
      let m;
      if (lang === 'js') {
        if ((m = l.match(/(?:const|let|var)\s+(\w+)\s*=\s*(?:pgTable|mysqlTable|sqliteTable)\(\s*(?:["'`](\w+)["'`])?/))) {
          const name = m[2] || ((code[i + 1] || '').match(/^\s*["'`](\w+)["'`]/) || [])[1];
          if (name) {
            current = name;
            add(i, name, 'Drizzle', 'table');
            const e = out[out.length - 1];
            if (e && e.type === 'entity' && e.name === name) e.symbol = m[1];
          }
        }
        if ((m = l.match(/\.references\(\s*\(\)(?:\s*:\s*\w+)?\s*=>\s*(\w+)\./))) {
          let field;
          for (let k = i; k >= Math.max(0, i - 4) && !field; k--) field = (code[k].match(/^\s*(\w+)\s*:/) || [])[1];
          ref(i, current, { toSymbol: m[1] }, field);
        }
      } else if (lang === 'py') {
        if ((m = l.match(/^class\s+(\w+)/))) current = m[1];
        if ((m = l.match(/^\s*__tablename__\s*=\s*["']([\w.]+)["']/))) current = m[1];
        if ((m = l.match(/^\s*(\w+)\s*(?::[^=]+)?=.*\bForeignKey\(\s*["']?([\w.]+)/))) ref(i, current, /mapped_column|Column\(/.test(l) ? { to: m[2].split('.').slice(-2)[0] } : { to: m[2].split('.').pop() }, m[1]);
      }
      switch (lang) {
        case 'py':
          if ((m = l.match(/^\s*class\s+(\w+)\s*\(\s*(?:models\.Model|db\.Model|Base|DeclarativeBase|SQLModel|Document)\b/))) add(i, m[1], /models\.Model/.test(l) ? 'Django ORM' : /Document/.test(l) ? 'MongoDB' : 'SQLAlchemy', 'model');
          else if ((m = l.match(/^\s*__tablename__\s*=\s*["']([\w.]+)["']/))) add(i, m[1], 'SQLAlchemy', 'table');
          break;
        case 'js':
          if ((m = l.match(/@Entity\(\s*(?:["'`]([\w.]+)["'`]|\{\s*name:\s*["'`]([\w.]+)["'`])?/))) {
            const next = code.slice(i, i + 4).join(' ').match(/class\s+(\w+)/);
            if (m[1] || m[2] || next) add(i, m[1] || m[2] || next[1], 'TypeORM', 'model');
          } else if ((m = l.match(/\.define\(\s*["'`](\w+)["'`]/)) && /sequelize|DataTypes/i.test(ctx.text)) add(i, m[1], 'Sequelize', 'model');
          else if ((m = l.match(/\bmongoose\.model\(\s*["'`](\w+)["'`]|\bmodel\(\s*["'`](\w+)["'`]\s*,\s*\w+Schema/))) add(i, m[1] || m[2], 'MongoDB', 'collection');
          else if ((m = l.match(/\b(?:pgTable|mysqlTable|sqliteTable)\(\s*["'`](\w+)["'`]/))) add(i, m[1], 'Drizzle', 'table');
          break;
        case 'java':
          if ((m = l.match(/@Table\(\s*name\s*=\s*"([\w.]+)"/))) add(i, m[1], 'JPA', 'table');
          else if (/^\s*@Entity\b/.test(l)) {
            const next = code.slice(i, i + 6).join(' ');
            if (!/@Table\(/.test(next)) {
              const c = next.match(/class\s+(\w+)/);
              if (c) add(i, c[1], 'JPA', 'model');
            }
          } else if ((m = l.match(/@Document\(\s*(?:collection\s*=\s*)?"(\w+)"/))) add(i, m[1], 'MongoDB', 'collection');
          break;
        case 'cs':
          if ((m = l.match(/\bDbSet<(\w+)>\s+(\w+)/))) add(i, m[2], 'EF Core', 'table');
          else if ((m = l.match(/\[Table\(\s*"([\w.]+)"/))) add(i, m[1], 'EF Core', 'table');
          break;
        case 'go':
          if ((m = l.match(/func\s+\(\w*\s*\*?\w+\)\s+TableName\(\)\s+string\s*\{\s*return\s+"([\w.]+)"/))) add(i, m[1], 'GORM', 'table');
          break;
        case 'rb':
          if ((m = l.match(/\bcreate_table\s+[:"'](\w+)/))) add(i, m[1], 'ActiveRecord', 'table');
          else if ((m = l.match(/^\s*class\s+(\w+)\s*<\s*(?:ApplicationRecord|ActiveRecord::Base)\b/))) add(i, m[1], 'ActiveRecord', 'model');
          break;
        case 'php':
          if ((m = l.match(/Schema::create\(\s*["'](\w+)["']/))) add(i, m[1], 'Laravel', 'table');
          break;
        default:
      }
    });
    return out;
  },
};
