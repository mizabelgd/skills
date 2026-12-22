// Detector: dependency manifests (one per buildable unit).
// Emits { type: 'manifest', ecosystem, name, deps[{name, dev, line}], ... }.
import { findLine } from '../source.mjs';

const MANIFEST_FILES = /(^|\/)(package\.json|requirements[^/]*\.txt|pyproject\.toml|Pipfile|setup\.py|go\.mod|pom\.xml|build\.gradle(\.kts)?|[^/]+\.csproj|Cargo\.toml|composer\.json|Gemfile|project\.json|BUILD(\.bazel)?)$/;

export default {
  id: 'manifests',
  match: (rel) => MANIFEST_FILES.test(rel),
  detect(ctx) {
    const base = ctx.rel.split('/').pop();
    const fn = PARSERS.find(([re]) => re.test(base));
    if (!fn) return [];
    const res = fn[1](ctx);
    if (!res) return [];
    return [{ type: 'manifest', file: ctx.rel, dir: ctx.dir, ...res, evidence: [ctx.ev(res.nameLine ?? 0, 'manifests')] }];
  },
};

function lineOf(lines, re, from = 0) {
  const i = findLine(lines, re, from);
  return i === -1 ? 0 : i;
}

const PARSERS = [
  [/^package\.json$/, packageJson],
  [/^requirements.*\.txt$/, requirementsTxt],
  [/^pyproject\.toml$/, pyproject],
  [/^Pipfile$/, pipfile],
  [/^setup\.py$/, setupPy],
  [/^go\.mod$/, goMod],
  [/^pom\.xml$/, pomXml],
  [/^build\.gradle(\.kts)?$/, gradle],
  [/\.csproj$/, csproj],
  [/^Cargo\.toml$/, cargo],
  [/^composer\.json$/, composer],
  [/^Gemfile$/, gemfile],
  [/^project\.json$/, nxProject],
  [/^BUILD(\.bazel)?$/, bazelBuild],
];

function packageJson({ text, lines }) {
  let pkg;
  try {
    pkg = JSON.parse(text);
  } catch {
    return null;
  }
  const deps = [];
  for (const [section, dev] of [['dependencies', false], ['devDependencies', true], ['peerDependencies', false], ['optionalDependencies', false]]) {
    const start = findLine(lines, new RegExp(`"${section}"\\s*:`));
    for (const name of Object.keys(pkg[section] || {})) {
      const re = new RegExp(`^\\s*"${name.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}"\\s*:`);
      deps.push({ name, version: String(pkg[section][name]), dev, line: lineOf(lines, re, start === -1 ? 0 : start) });
    }
  }
  const ws = Array.isArray(pkg.workspaces) ? pkg.workspaces : pkg.workspaces?.packages || [];
  return {
    ecosystem: 'npm',
    name: pkg.name || null,
    nameLine: pkg.name ? lineOf(lines, /^\s*"name"\s*:/) : 0,
    deps,
    workspaces: ws,
    hasEntry: Boolean(pkg.main || pkg.bin || pkg.scripts?.start || pkg.scripts?.dev || pkg.scripts?.serve),
    scripts: Object.keys(pkg.scripts || {}),
    private: Boolean(pkg.private),
  };
}

function pyName(spec) {
  const m = spec.trim().match(/^([A-Za-z0-9][A-Za-z0-9._-]*)/);
  return m ? m[1].toLowerCase().replace(/_/g, '-') : null;
}

function requirementsTxt({ code, lines }) {
  const deps = [];
  code.forEach((l, i) => {
    const t = l.trim();
    if (!t || t.startsWith('-')) return;
    const n = pyName(t);
    // pip-compile writes who asked for a package under it: `# via locust`, or `# via -r requirements.in` when we did
    const via = [];
    for (let k = i + 1; k < lines.length && /^\s+#/.test(lines[k]); k++) via.push(lines[k]);
    const indirect = /#\s*via\b/.test(via.join(' ')) && !/-r\s/.test(via.join(' '));
    if (n) deps.push({ name: n, dev: false, line: i, ...(indirect ? { indirect } : {}) });
  });
  return { ecosystem: 'pypi', name: null, deps, hasEntry: false };
}

function pyproject({ lines, code }) {
  const deps = [];
  let name = null;
  let nameLine = 0;
  let section = '';
  let inArray = false;
  code.forEach((l, i) => {
    const t = l.trim();
    const sec = t.match(/^\[([^\]]+)\]$/);
    if (sec) {
      section = sec[1];
      inArray = false;
      return;
    }
    if ((section === 'project' || section === 'tool.poetry') && /^name\s*=/.test(t) && !name) {
      name = (t.match(/=\s*["']([^"']+)/) || [])[1] || null;
      nameLine = i;
    }
    const dev = /dev|test|lint|docs/.test(section);
    if (section === 'project' && /^dependencies\s*=\s*\[/.test(t)) inArray = true;
    if (/^project\.optional-dependencies|^dependency-groups/.test(section) && /=\s*\[/.test(t)) inArray = true;
    if (inArray) {
      for (const m of l.matchAll(/["']([^"']+)["']/g)) {
        const n = pyName(m[1]);
        if (n) deps.push({ name: n, dev: section !== 'project', line: i });
      }
      if (t.includes(']')) inArray = false;
      return;
    }
    if (/^tool\.poetry(\.group\.[^.]+)?\.(dev-)?dependencies$/.test(section)) {
      const m = t.match(/^([A-Za-z0-9._-]+)\s*=/);
      if (m && m[1] !== 'python') deps.push({ name: m[1].toLowerCase(), dev, line: i });
    }
  });
  void lines;
  return { ecosystem: 'pypi', name, nameLine, deps, hasEntry: /\[project\.scripts\]|\[tool\.poetry\.scripts\]/.test(code.join('\n')) };
}

function pipfile({ code }) {
  const deps = [];
  let section = '';
  code.forEach((l, i) => {
    const t = l.trim();
    const sec = t.match(/^\[([^\]]+)\]$/);
    if (sec) return void (section = sec[1]);
    if (section === 'packages' || section === 'dev-packages') {
      const m = t.match(/^"?([A-Za-z0-9._-]+)"?\s*=/);
      if (m) deps.push({ name: m[1].toLowerCase(), dev: section === 'dev-packages', line: i });
    }
  });
  return { ecosystem: 'pypi', name: null, deps, hasEntry: false };
}

function setupPy({ code }) {
  const deps = [];
  let name = null;
  let nameLine = 0;
  let inReq = false;
  code.forEach((l, i) => {
    const nm = l.match(/\bname\s*=\s*["']([^"']+)/);
    if (nm && !name) {
      name = nm[1];
      nameLine = i;
    }
    if (/install_requires\s*=\s*\[/.test(l)) inReq = true;
    if (inReq) {
      for (const m of l.replace(/.*install_requires\s*=/, '').matchAll(/["']([^"']+)["']/g)) {
        const n = pyName(m[1]);
        if (n) deps.push({ name: n, dev: false, line: i });
      }
      if (l.includes(']')) inReq = false;
    }
  });
  return { ecosystem: 'pypi', name, nameLine, deps, hasEntry: /entry_points/.test(code.join('\n')) };
}

function goMod({ code }) {
  const deps = [];
  let name = null;
  let nameLine = 0;
  let inReq = false;
  code.forEach((l, i) => {
    const t = l.trim();
    const mod = t.match(/^module\s+(\S+)/);
    if (mod) {
      name = mod[1];
      nameLine = i;
    }
    if (/^require\s*\($/.test(t)) return void (inReq = true);
    if (inReq && t === ')') return void (inReq = false);
    const single = t.match(/^require\s+(\S+)\s+\S+/);
    if (single) deps.push({ name: single[1], dev: false, line: i, indirect: /\/\/\s*indirect/.test(l) });
    else if (inReq) {
      const m = t.match(/^(\S+)\s+v\S+/);
      if (m) deps.push({ name: m[1], dev: false, line: i });
    }
  });
  return { ecosystem: 'go', name, nameLine, deps, modulePath: name, hasEntry: false };
}

function pomXml({ text, lines }) {
  const noParent = text.replace(/<parent>[\s\S]*?<\/parent>/, (m) => m.replace(/[^\n]/g, ' '));
  const noDeps = noParent.replace(/<(dependencies|dependencyManagement|build|plugins|profiles)>[\s\S]*?<\/\1>/g, (m) => m.replace(/[^\n]/g, ' '));
  const am = noDeps.match(/<artifactId>([^<]+)<\/artifactId>/);
  const name = am ? am[1].trim() : null;
  const nameLine = am ? noDeps.slice(0, am.index).split('\n').length - 1 : 0;
  const deps = [];
  const dm = text.replace(/<dependencyManagement>[\s\S]*?<\/dependencyManagement>/, (m) => m.replace(/[^\n]/g, ' '));
  for (const m of dm.matchAll(/<dependency>([\s\S]*?)<\/dependency>/g)) {
    const g = (m[1].match(/<groupId>([^<]+)/) || [])[1];
    const a = (m[1].match(/<artifactId>([^<]+)/) || [])[1];
    const scope = (m[1].match(/<scope>([^<]+)/) || [])[1];
    if (!g || !a) continue;
    const off = m.index + m[0].indexOf('<artifactId>');
    deps.push({ name: `${g.trim()}:${a.trim()}`, dev: scope === 'test', line: text.slice(0, off).split('\n').length - 1 });
  }
  const modules = [...text.matchAll(/<module>([^<]+)<\/module>/g)].map((m) => m[1].trim());
  void lines;
  return { ecosystem: 'maven', name, nameLine, deps, modules, hasEntry: /spring-boot-maven-plugin|<mainClass>/.test(text) };
}

function gradle({ code }) {
  const deps = [];
  code.forEach((l, i) => {
    const m = l.match(/^\s*(implementation|api|compile|runtimeOnly|compileOnly|testImplementation|kapt|annotationProcessor)\s*\(?\s*["']([^"':]+):([^"':]+)(?::[^"']*)?["']/);
    if (m) deps.push({ name: `${m[2]}:${m[3]}`, dev: /^test/.test(m[1]), line: i });
    const p = l.match(/^\s*(implementation|api)\s*\(?\s*project\(\s*["']:([^"']+)["']/);
    if (p) deps.push({ name: `project:${p[2]}`, dev: false, line: i, project: true });
  });
  const joined = code.join('\n');
  return { ecosystem: 'maven', name: null, deps, hasEntry: /org\.springframework\.boot|application\s*\{|mainClass/.test(joined) };
}

function csproj({ text, rel, lines }) {
  const deps = [];
  lines.forEach((l, i) => {
    for (const m of l.matchAll(/<PackageReference\s+Include="([^"]+)"/g)) deps.push({ name: m[1], dev: /test|xunit|nunit|moq/i.test(m[1]), line: i });
    for (const m of l.matchAll(/<ProjectReference\s+Include="([^"]+)"/g)) deps.push({ name: `project:${m[1].replace(/\\/g, '/')}`, dev: false, line: i, project: true });
  });
  const sdk = (text.match(/<Project\s+Sdk="([^"]+)"/) || [])[1] || '';
  const name = rel.split('/').pop().replace(/\.csproj$/, '');
  const web = /Microsoft\.NET\.Sdk\.(Web|Worker)/.test(sdk);
  return {
    ecosystem: 'nuget', name, nameLine: lineOf(lines, /<Project/), deps, sdk,
    webSdk: web, hasEntry: web || /<OutputType>Exe<\/OutputType>/.test(text),
  };
}

function cargo({ code }) {
  const deps = [];
  let section = '';
  let name = null;
  let nameLine = 0;
  code.forEach((l, i) => {
    const t = l.trim();
    const sec = t.match(/^\[([^\]]+)\]$/);
    if (sec) return void (section = sec[1]);
    if (section === 'package' && /^name\s*=/.test(t)) {
      name = (t.match(/["']([^"']+)/) || [])[1];
      nameLine = i;
    }
    if (/dependencies$/.test(section)) {
      const m = t.match(/^([A-Za-z0-9_-]+)\s*=/);
      if (m) deps.push({ name: m[1], dev: section.startsWith('dev'), line: i });
    }
  });
  return { ecosystem: 'cargo', name, nameLine, deps, hasEntry: true };
}

function composer({ text, lines }) {
  let pkg;
  try {
    pkg = JSON.parse(text);
  } catch {
    return null;
  }
  const deps = [];
  for (const [sec, dev] of [['require', false], ['require-dev', true]])
    for (const n of Object.keys(pkg[sec] || {})) deps.push({ name: n, dev, line: lineOf(lines, new RegExp(`"${n.replace(/[/.]/g, '\\$&')}"`)) });
  return { ecosystem: 'composer', name: pkg.name || null, nameLine: lineOf(lines, /"name"/), deps, hasEntry: true };
}

function gemfile({ code }) {
  const deps = [];
  code.forEach((l, i) => {
    const m = l.match(/^\s*gem\s+["']([^"']+)["']/);
    if (m) deps.push({ name: m[1] === 'pg' ? 'pg_gem' : m[1], dev: false, line: i });
  });
  return { ecosystem: 'rubygems', name: null, deps, hasEntry: true };
}

// Nx project.json (integrated monorepos have no package.json per project).
function nxProject({ text, lines }) {
  let p;
  try {
    p = JSON.parse(text);
  } catch {
    return null;
  }
  if (!p || typeof p !== 'object' || !(p.projectType || p.targets || p.sourceRoot || /nx/.test(p.$schema || ''))) return null;
  const start = findLine(lines, /"implicitDependencies"\s*:/);
  const deps = (Array.isArray(p.implicitDependencies) ? p.implicitDependencies : [])
    .filter((n) => typeof n === 'string' && !n.startsWith('!'))
    .map((name) => ({ name, dev: false, line: lineOf(lines, new RegExp(`"${name.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}"`), start === -1 ? 0 : start) }));
  return {
    ecosystem: 'nx',
    name: p.name || null,
    nameLine: p.name ? lineOf(lines, /^\s*"name"\s*:/) : 0,
    deps,
    hasEntry: p.projectType === 'application',
    declaredLibrary: p.projectType === 'library',
    tags: Array.isArray(p.tags) ? p.tags : [],
  };
}

// Bazel BUILD files. Only packages that declare a deployable target (a binary or an image) become units;
// library-only packages stay part of the unit that encloses them.
const BAZEL_DEPLOYABLE = /^(\w+_binary|\w*_image|oci_image|container_image|go_image|py3_image|nodejs_binary|js_binary)$/;
function bazelBuild({ code }) {
  const text = code.join('\n');
  const lineAt = (idx) => text.slice(0, idx).split('\n').length - 1;
  const targets = [...text.matchAll(/^\s*(\w+)\(\s*\n?\s*name\s*=\s*"([^"]+)"/gm)].map((m) => ({ rule: m[1], name: m[2], line: lineAt(m.index + m[0].indexOf(m[1])) }));
  const deployable = targets.filter((t) => BAZEL_DEPLOYABLE.test(t.rule));
  if (!deployable.length) return null;
  const deps = [];
  const seen = new Set();
  for (const m of text.matchAll(/"(\/\/[\w./-]*)(?::[\w.-]+)?"/g)) {
    const name = m[1].replace(/\/$/, '');
    if (seen.has(name)) continue;
    seen.add(name);
    deps.push({ name, dev: false, line: lineAt(m.index), project: true });
  }
  return { ecosystem: 'bazel', name: null, nameLine: deployable[0].line, deps, hasEntry: true, bazelTargets: deployable.map((t) => `${t.rule}:${t.name}`) };
}
