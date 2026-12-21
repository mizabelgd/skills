// Detector: persisted data entities (tables, ORM models, collections).
// Emits { type: 'entity', name, tech, style } so the Analyzer can say *what* a data store holds.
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

    if (SQL_FILE.test(rel)) {
      ctx.lines.forEach((l, i) => {
        const code = l.replace(/--.*$/, '');
        const m = code.match(/\bcreate\s+table\s+(?:if\s+not\s+exists\s+)?((?:[\w"`[\]]+\.)?[\w"`[\]]+)/i);
        if (m) add(i, m[1], 'SQL', 'table');
      });
      return out;
    }
    const code = ctx.code;
    if (lang === 'prisma') {
      code.forEach((l, i) => {
        const m = l.match(/^\s*model\s+(\w+)\s*\{/);
        if (m) add(i, m[1], 'Prisma', 'model');
      });
      return out;
    }
    code.forEach((l, i) => {
      let m;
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
