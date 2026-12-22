// Detector: how a developer runs, tests and ships the project, as the repository itself states it.
//   command      { name, run, purpose }   package.json scripts, Makefile, justfile, Taskfile, composer.json
//   doc-section  { title, purpose }       README and CONTRIBUTING headings about the same subjects
//   doc-command  { run, heading, purpose, option?, either?, removes? } commands the docs tell a developer to run, in the order they are
//                written. option: the alternative ("Option 2: local cluster") they belong to; either: one of several ways to do one step
//   doc-pipeline { name, heading }        a CI workflow the release document tells a person to start or wait for
//   doc-need     { text }                 what the docs list as prerequisites
//   doc-env      { name, required }       variables the docs list for the environment file
//   tool-version { tool, version }        .nvmrc, .tool-versions, engines, go.mod, global.json
//   env-example  { }                      the sample environment file to copy
// Nothing is executed: a command listed here exists, it is not known to work.
import { load } from '../../vendor/js-yaml.mjs';
import { escapeRe, findLine } from '../source.mjs';
import { redact } from '../redact.mjs';
import { dirOf } from '../util.mjs';

const TASKS = /(^|\/)(package\.json|composer\.json|(GNU)?[Mm]akefile|\.?[Jj]ustfile|[Tt]askfile\.ya?ml)$/;
const DOCS = /^(.+\/)?(README|CONTRIBUTING|DEVELOPMENT|DEVELOPING|HACKING|RELEAS(E|ING)(?!-?notes)|DEPLOY(MENT|ING)?|GETTING[-_ ]?STARTED|INSTALL(ATION|ING)?|SETUP|TESTING)[^/]*\.(md|mdx|rst|adoc|txt)$/i;
const SHIP_DOC = /(^|\/)(releas(e|es|ing)|deploy(ment|ments|ing)?|publish(ing)?)([/._-]|$)/i;
// Headings that open one of several ways to do the same thing.
const OPTION = /^(?:(?:option|alternative|variant|method|approach|op[cç][aã]o|alternativa)\b|(?:using|with|via|com|usando)\s+\S)/i;
const ONE_OF = /\b(one of (?:the following|these)|either of|any of the following|um dos seguintes|uma das seguintes)\b/i;
const NEEDS = /\b(prerequisites?|requirements?|pr[eé]-?requisitos|requisitos)\b/i;
const plainText = (s) => s.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\*\*|__/g, '').replace(/\s+/g, ' ').trim();
const NX = /(^|\/)project\.json$/;
const DOCKERFILE = /(^|\/)(Dockerfile(\.[\w-]+)?|[\w-]+\.dockerfile)$/;
const TOOL_FILES = /(^|\/)(\.nvmrc|\.node-version|\.python-version|\.ruby-version|\.tool-versions|global\.json|go\.mod)$/;
const ENV_EXAMPLE = /(^|\/)\.?env[\w.-]*[.-](example|sample|template|dist)([-_.]\w+)?$|(^|\/)(example|sample)\.env$/;
const TOOL_NAME = { nodejs: 'Node', node: 'Node', python: 'Python', ruby: 'Ruby', golang: 'Go', java: 'Java', pnpm: 'pnpm', yarn: 'Yarn', bun: 'Bun', npm: 'npm' };
const MAX = 80;
// What a developer types, as opposed to output, configuration or a file listing printed in the same kind of block.
const TYPED = /^(?:sudo\s+)?(?:[A-Z_]+=\S+\s+)*(?:npm|npx|pnpm|yarn|bunx?|node|nvm|corepack|python3?|pip3?|pipx|poetry|uv|pipenv|source|go|cargo|rustup|dotnet|java|mvn|(?:\.\/)?(?:mvnw|gradlew)|gradle|make|just|task|docker(?:-compose)?|kubectl|helm|minikube|kind|skaffold|terraform|gcloud|aws|az|git\s+(?:clone|checkout|pull|tag|push)|cp|cd|mkdir|export|createdb|psql|bundle|gem|rails|rake|bin\/\w+|composer|php|mix|flask|django-admin|uvicorn|brew|apt(?:-get)?|\.\/[\w./-]+)(?=\s|$)/;
const PROSE = /^(make sure|go (to|through|back)|task is|just (run|use|a)|node (is|has)|source (code|of))\b/i;

/** The package manager whose lockfile is nearest to a folder, going up. */
function fromLockfile(lockfiles, dir) {
  for (let d = dir; ; d = dirOf(d)) {
    const f = lockfiles.find((x) => dirOf(x) === d);
    if (f) return { 'yarn.lock': 'yarn', 'pnpm-lock.yaml': 'pnpm', 'bun.lock': 'bun', 'bun.lockb': 'bun' }[f.split('/').pop()] || 'npm';
    if (!d) return 'npm';
  }
}

export const PURPOSES = ['setup', 'run', 'test', 'check', 'build', 'data', 'ship'];
const BY_NAME = [
  ['ship', /^(deploy|release|publish|ship|push)\b/], ['data', /^(db|migrat|seed|prisma|drizzle)/], ['test', /^(tests?|e2e|cypress|playwright|coverage|unit|integration|spec)\b/],
  ['check', /^(lint|type-?check|types|tsc|format|fmt|check|verify|validate|vet)\b/], ['build', /^(build|compile|bundle|dist|package|docker[-:]build)\b/],
  ['setup', /^(install|setup|init|bootstrap|deps)\b/], ['run', /^(dev|start|serve|run|up|watch|preview|storybook|server)\b/],
];
const BY_HEADING = [
  ['ship', /\b(deploy\w*|releas\w*|publish\w*|implanta\w*|publica\w*|entrega)\b/], ['test', /\b(tests?|testing|testes?|testar)\b/],
  ['setup', /\b(install\w*|set ?up|get(?:ting)? started|prerequisites|requirements|configura\w*|environment|instala\w*|pr[eé]-?requisitos|requisitos|ambiente|come[cç]\w*|primeiros passos)\b/],
  ['run', /\b(run|running|usage|develop|development|quick ?start|start|rodar|rodando|executar|executando|execu[cç][aã]o|desenvolvimento|como usar)\b/], ['build', /\b(build\w*|compil\w*)\b/],
  ['check', /\b(lint\w*|code style|conventions?|conven[cç][oõ]es|padr[oõ]es)\b/],
];
const purposeOf = (table, s) => (table.find(([, re]) => re.test(s.toLowerCase())) || [])[0];

export default {
  id: 'workflow',
  match: (rel) => NX.test(rel) || DOCKERFILE.test(rel) || TASKS.test(rel) || DOCS.test(rel) || TOOL_FILES.test(rel) || ENV_EXAMPLE.test(rel),
  detect(ctx) {
    const out = [];
    const add = (i, type, fact) => out.length < MAX && out.push({ type, ...fact, file: ctx.rel, dir: ctx.dir, evidence: [ctx.ev(i, 'workflow')] });
    const command = (i, name, run, purpose) => add(i, 'command', { name, run, purpose: purpose || purposeOf(BY_NAME, name.replace(/^[^:]*:(?=(test|lint|build|dev|deploy)\b)/, '')) || 'other' });
    const base = ctx.rel.split('/').pop();
    const tool = (i, name, version) => version && add(i, 'tool-version', { tool: TOOL_NAME[name] || name, version: String(version).trim().slice(0, 40) });
    if (ENV_EXAMPLE.test(ctx.rel)) add(0, 'env-example', {});
    else if (DOCKERFILE.test(ctx.rel)) {
      // "Build the docker image with `npx nx docker-build api`": the header of the file says how it is used
      ctx.lines.forEach((l, i) => {
        const m = l.match(/^\s*#.*?`([^`]+)`/);
        if (m && TYPED.test(m[1]) && /\b(docker|podman|build)\b/.test(m[1])) command(i, 'image', redact(m[1]).slice(0, 160), /\b(docker|podman)\s+run\b/.test(m[1]) ? 'run' : 'build');
      });
    } else if (NX.test(ctx.rel)) {
      let nx;
      try {
        nx = JSON.parse(ctx.text);
      } catch {
        return out;
      }
      if (!nx?.targets || !nx.name) return out;
      const from = Math.max(0, findLine(ctx.lines, /"targets"\s*:/));
      for (const [name, t] of Object.entries(nx.targets)) {
        const i = findLine(ctx.lines, new RegExp(`"${escapeRe(name)}"\\s*:`), from);
        command(i === -1 ? from : i, name, `npx nx ${name} ${nx.name}`);
        const does = [].concat(t?.options?.command || t?.command || t?.executor || []).join(' ');
        if (does && out.length) out[out.length - 1].does = redact(does).slice(0, 160);
        if (out.length) delete out[out.length - 1].dir, (out[out.length - 1].dir = ''); // Nx runs from the workspace root
      }
    }
    else if (TOOL_FILES.test(ctx.rel)) {
      if (base === '.tool-versions') ctx.lines.forEach((l, i) => tool(i, ...(l.replace(/#.*/, '').trim().match(/^(\S+)\s+(\S+)/) || []).slice(1)));
      else if (base === 'go.mod') tool(Math.max(0, findLine(ctx.lines, /^go\s+\d/)), 'Go', (ctx.text.match(/^go\s+(\S+)/m) || [])[1]);
      else if (base === 'global.json') tool(Math.max(0, findLine(ctx.lines, /"version"/)), '.NET SDK', (ctx.text.match(/"version"\s*:\s*"([^"]+)"/) || [])[1]);
      else tool(0, base.split('-')[0].replace('.nvmrc', 'node').replace('.', ''), ctx.lines[0].replace(/^v(?=\d)/, ''));
    } else if (DOCS.test(ctx.rel)) {
      let fence = null;
      const above = []; // headings we are under: [level, title, purpose, option?]
      const shipDoc = SHIP_DOC.test(ctx.rel);
      let choice = null; // inside "one of the following": { indent, label }
      let needs = null; // inside a list of prerequisites: { indent, found }
      const indentOf = (l) => l.match(/^\s*/)[0].replace(/\t/g, '    ').length;
      const purposeHere = () => [...above].reverse().find((h) => h[2])?.[2] || 'other';
      const typed = (i, text) => {
        const run = redact(text.replace(/^\s*[$>%]\s+/, '').replace(/\s+#\s.*$/, '').replace(/\s*\\\s*$/, '').trim());
        const removes = /[\s:_-](delete|destroy|uninstall|prune|down|rm|drop|reset|clean)(\s|$)/.test(run);
        if (!TYPED.test(run) || PROSE.test(run) || (removes && !shipDoc)) return; // cleaning up is not a first run; in a release it is a step, and said to remove something
        const under = above[above.length - 1];
        // `cd apps/web` when nothing in the repository lives there; `cd <repository>` after a clone is one segment
        const into = (run.match(/^cd\s+(?:\.\/)?([\w.-]+(?:\/[\w.-]+)+)\/?$/) || [])[1];
        const lost = into && !/(^|\/)(tests?|e2e|examples?|samples)(\/|$)/.test(into) && ![...ctx.fileSet].some((f) => `/${f}`.includes(`/${into}/`));
        const option = [...above].reverse().find((h) => h[3])?.[1];
        add(i, 'doc-command', { run: run.slice(0, 200), ...(lost ? { lost } : {}), ...(removes ? { removes } : {}), heading: under ? redact(under[1]).slice(0, 100) : '', ...(option ? { option: redact(plainText(option)).slice(0, 100) } : {}), ...(choice?.label ? { either: choice.label } : {}), purpose: shipDoc ? 'ship' : purposeHere() });
      };
      for (let i = 0; i < ctx.lines.length; i++) {
        const l = ctx.lines[i];
        const f = l.match(/^\s*(```|~~~)\s*([\w-]*)/);
        if (f) {
          fence = fence === null ? f[2].toLowerCase() : null;
          // A block of NAME= lines is the environment file to write.
          const names = [];
          for (let j = i + 1; fence !== null && /^(|env|dotenv|ini|properties|sh|bash|shell)$/.test(fence) && j < ctx.lines.length && !/^\s*(```|~~~)/.test(ctx.lines[j]); j++) {
            const v = ctx.lines[j].match(/^\s*([A-Z][A-Z0-9_]+)=\S*\s*(#.*)?$/);
            if (v) names.push([j, v[1]]);
            else if (ctx.lines[j].trim() && !/^\s*#/.test(ctx.lines[j])) (names.length = 0), (j = ctx.lines.length);
          }
          const said = ctx.lines.slice(Math.max(0, i - 4), i).join(' ');
          for (const [j, name] of names) add(j, 'doc-env', { name, required: /\b(required|mandatory|must|obrigat[oó]ri\w*|necess[aá]ri\w*)\b/i.test(said) });
          continue;
        }
        if (fence !== null) {
          if (!/^(|sh|bash|shell|zsh|console|terminal|shell-session|powershell|cmd|text)$/.test(fence)) continue;
          const at = i;
          let text = l;
          while (/\\\s*$/.test(text) && i + 1 < ctx.lines.length && !/^\s*(```|~~~)/.test(ctx.lines[i + 1])) text = `${text.replace(/\s*\\\s*$/, '')} ${ctx.lines[++i].trim()}`;
          typed(at, text);
          continue;
        }
        const m = l.match(/^(#{1,6}|={1,4})\s+(.+?)\s*#*$/);
        if (!m) {
          if (!l.trim()) continue;
          if (shipDoc) for (const p of l.matchAll(/(?:\*\*([^*]+)\*\*|`([^`]+)`)\s+(?:workflow|pipeline)\b/gi)) add(i, 'doc-pipeline', { name: (p[1] || p[2]).trim(), heading: above.length ? redact(plainText(above[above.length - 1][1])).slice(0, 100) : '' });
          const indent = indentOf(l);
          const item = l.match(/^\s*(?:[-*+]|\d+[.)])\s+(.+)$/);
          if (choice && indent <= choice.indent) choice = null;
          else if (choice && item && indent <= (choice.items ??= indent)) choice.label = redact(plainText((item[1].match(/\*\*([^*]+)\*\*/) || [])[1] || item[1])).slice(0, 60);
          if (ONE_OF.test(l)) choice = { indent, label: null };
          if (needs && needs.found && !needs.heading && (indent < needs.indent || !item && indent <= needs.indent || needs.item && indent <= needs.indent)) needs = null;
          if (needs && item) {
            needs.found = true;
            const text = redact(plainText(item[1])).replace(/\.$/, '');
            if (!/^(clone|choose|make sure|ensure|run|install (the )?dependencies|create)\b/i.test(text) && !/:$/.test(text) && !shipDoc) add(i, 'doc-need', { text: text.slice(0, 200) });
          } else if (!needs && NEEDS.test(l) && /:\s*$/.test(l)) needs = { indent, item: Boolean(item), found: false };
          // "3. Run `skaffold run`": a step written in the sentence, or an indented block without a fence
          const inline = l.match(/^\s*(?:(?:[-*+]|\d+[.)])\s+)?(?:(?:then|next|now|finally),?\s+)?(?:run|execute|type|rode|digite)\s+(?:the command\s+|o comando\s+)?`([^`]+)`/i);
          if (inline && !/\binstead\b|em vez disso/i.test(l)) typed(i, inline[1]);
          else if (/^(\s{4,}|\t)[^\s`]/.test(l) && !item && !(ctx.lines[i - 1] || '').trim() && !(ctx.lines[i + 1] || '').trim()) typed(i, l);
          continue;
        }
        choice = null;
        needs = NEEDS.test(m[2]) ? { indent: 0, heading: true, found: false } : null;
        const purpose = purposeOf(BY_HEADING, m[2]);
        while (above.length && above[above.length - 1][0] >= m[1].length) above.pop();
        above.push([m[1].length, m[2].replace(/`/g, ''), purpose, OPTION.test(plainText(m[2]))]);
        const code = m[2].match(/^`([^`]+)`$/); // a heading that is a command: ### `yarn dev`
        if (code) typed(i, code[1]);
        else if (purpose && m[1].length < 5) add(i, 'doc-section', { title: redact(m[2]).slice(0, 100), purpose });
      }
    } else if (/\.json$/.test(base)) {
      let pkg;
      try {
        pkg = JSON.parse(ctx.text);
      } catch {
        return out;
      }
      const pm = (String(pkg.packageManager || '').match(/^(npm|pnpm|yarn|bun)@/) || [])[1] || fromLockfile(ctx.lockfiles || [], ctx.dir);
      for (const [name, version] of Object.entries(pkg.engines || {})) if (TOOL_NAME[name] && typeof version === 'string') tool(Math.max(0, findLine(ctx.lines, new RegExp(`"${name}"\\s*:`), Math.max(0, findLine(ctx.lines, /"engines"\s*:/)))), name, version);
      const from = Math.max(0, findLine(ctx.lines, /"scripts"\s*:/));
      for (const [name, body] of Object.entries(pkg.scripts || {})) {
        if (/^(pre|post)(?!view)/.test(name) && pkg.scripts[name.replace(/^(pre|post)/, '')]) continue; // a hook of another script
        if (/no test specified|^\s*exit 1\s*$/.test(String(body))) continue; // the placeholder `npm init` writes
        const i = findLine(ctx.lines, new RegExp(`"${escapeRe(name)}"\\s*:`), from);
        command(i === -1 ? from : i, name, `${base === 'composer.json' ? 'composer' : pm} run ${name}`, undefined);
        if (out.length) out[out.length - 1].does = redact([].concat(body).join(' && ')).slice(0, 160);
      }
    } else if (/ya?ml$/.test(base)) {
      let doc;
      try {
        doc = load(ctx.text);
      } catch {
        return out;
      }
      for (const name of Object.keys(doc?.tasks || {})) command(Math.max(0, findLine(ctx.lines, new RegExp(`^\\s+['"]?${escapeRe(name)}['"]?\\s*:`))), name, `task ${name}`);
    } else {
      const just = /justfile/i.test(base);
      ctx.lines.forEach((l, i) => {
        const m = l.match(just ? /^@?([A-Za-z][\w-]*)(?:\s+[^:=]*)?:(?!=)/ : /^([A-Za-z][\w-]*)\s*:(?![=:])/);
        if (m) command(i, m[1], `${just ? 'just' : 'make'} ${m[1]}`);
      });
    }
    return out;
  },
};
