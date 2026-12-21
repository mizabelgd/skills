#!/usr/bin/env node
// Checks the collection layout: skills/<category>/<skill>/SKILL.md, valid frontmatter,
// that every promoted skill is in the Claude plugin manifest and the README catalog, and that
// every version (manifests, package.json, CHANGELOG.md, skill scripts) agrees.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKILLS = path.join(ROOT, 'skills');
const UNPROMOTED = new Set(['in-progress', 'deprecated', 'misc']);
const NAME_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const DEV_ONLY = ['node_modules', 'tests', 'test', 'fixtures', '.archimaps', 'package-lock.json'];

const errors = [];
const warnings = [];

function frontmatter(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return null;
  const out = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z][\w-]*):\s*(.*)$/);
    if (kv) out[kv[1]] = kv[2].replace(/^["']|["']$/g, '').trim();
  }
  return out;
}

const plugin = JSON.parse(fs.readFileSync(path.join(ROOT, '.claude-plugin/plugin.json'), 'utf8'));
const pluginSkills = new Set((plugin.skills || []).map((p) => path.normalize(p).replace(/\/$/, '')));
const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');

const seen = new Map();
const categories = fs.readdirSync(SKILLS, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();

for (const category of categories) {
  if (!NAME_RE.test(category)) errors.push(`category "${category}": use lowercase-kebab-case`);
  const catDir = path.join(SKILLS, category);
  const skills = fs.readdirSync(catDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  if (!skills.length && !fs.existsSync(path.join(catDir, 'README.md'))) warnings.push(`category "${category}" is empty`);

  for (const name of skills) {
    const rel = `skills/${category}/${name}`;
    const file = path.join(SKILLS, category, name, 'SKILL.md');
    if (!fs.existsSync(file)) { errors.push(`${rel}: missing SKILL.md`); continue; }
    const text = fs.readFileSync(file, 'utf8');
    const fm = frontmatter(text);
    if (!fm) { errors.push(`${rel}/SKILL.md: missing YAML frontmatter`); continue; }
    if (fm.name !== name) errors.push(`${rel}: frontmatter name "${fm.name}" must equal the folder name "${name}"`);
    if (!NAME_RE.test(name) || name.length > 64) errors.push(`${rel}: name must be lowercase-kebab-case, ≤ 64 chars`);
    if (!fm.description) errors.push(`${rel}: missing description`);
    else if (fm.description.length > 1024) errors.push(`${rel}: description is ${fm.description.length} chars (max 1024)`);
    const lines = text.split('\n').length;
    if (lines > 500) warnings.push(`${rel}/SKILL.md has ${lines} lines; move detail into references/`);
    if (/\$\{CLAUDE_[A-Z_]+\}/.test(text.replace(/^---[\s\S]*?---/, '')) && !/other agent/i.test(text)) {
      warnings.push(`${rel}: uses \${CLAUDE_*} variables without saying what other agents should do`);
    }
    for (const dev of DEV_ONLY) {
      if (fs.existsSync(path.join(SKILLS, category, name, dev))) warnings.push(`${rel}/${dev}: dev-only files are installed with the skill; keep them under tests/ or examples/`);
    }
    if (seen.has(name)) errors.push(`skill name "${name}" is used in both ${seen.get(name)} and ${category}`);
    seen.set(name, category);

    const promoted = !UNPROMOTED.has(category);
    const inPlugin = pluginSkills.has(path.normalize(`./${rel}`)) || pluginSkills.has(rel);
    if (promoted && !inPlugin) errors.push(`${rel}: not listed in .claude-plugin/plugin.json "skills"`);
    if (!promoted && inPlugin) errors.push(`${rel}: ${category} skills must not be in the plugin`);
    if (promoted && !readme.includes(`${rel}/`) && !readme.includes(`${rel})`)) errors.push(`${rel}: not linked from README.md`);
  }
}

for (const p of pluginSkills) {
  if (!fs.existsSync(path.join(ROOT, p, 'SKILL.md'))) errors.push(`plugin.json lists ${p}, which has no SKILL.md`);
}

// One version for the collection: plugin.json, marketplace.json, package.json and the top CHANGELOG entry.
const versions = {
  '.claude-plugin/plugin.json': plugin.version,
  '.claude-plugin/marketplace.json': JSON.parse(fs.readFileSync(path.join(ROOT, '.claude-plugin/marketplace.json'), 'utf8')).plugins?.find((p) => p.name === plugin.name)?.version,
  'package.json': JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version,
};
const changelogPath = path.join(ROOT, 'CHANGELOG.md');
if (fs.existsSync(changelogPath)) versions['CHANGELOG.md'] = (fs.readFileSync(changelogPath, 'utf8').match(/^## (\d+\.\d+\.\d+)/m) || [])[1];
else errors.push('CHANGELOG.md is missing');
// A skill's scripts that print their own version (e.g. `const VERSION = '0.1.0'` in a CLI) must match too.
const VERSION_RE = /^\s*(?:export\s+)?(?:const\s+|let\s+|var\s+)?VERSION\s*=\s*['"](\d+\.\d+\.\d+)['"]/m;
for (const [name, category] of seen) {
  const scriptsDir = path.join(SKILLS, category, name, 'scripts');
  if (!fs.existsSync(scriptsDir)) continue;
  for (const file of fs.readdirSync(scriptsDir, { withFileTypes: true })) {
    if (!file.isFile() || !/\.(mjs|cjs|js|py)$/.test(file.name)) continue;
    const m = fs.readFileSync(path.join(scriptsDir, file.name), 'utf8').match(VERSION_RE);
    if (m) versions[`skills/${category}/${name}/scripts/${file.name}`] = m[1];
  }
}
if (new Set(Object.values(versions)).size !== 1) errors.push(`versions disagree: ${Object.entries(versions).map(([f, v]) => `${f}=${v}`).join(', ')}`);

for (const w of warnings) console.log(`warn  ${w}`);
for (const e of errors) console.log(`error ${e}`);
console.log(errors.length ? `\n${errors.length} error(s).` : `skills ok: ${seen.size} skill(s) in ${categories.length} categor${categories.length === 1 ? 'y' : 'ies'}.`);
process.exit(errors.length ? 1 : 0);
