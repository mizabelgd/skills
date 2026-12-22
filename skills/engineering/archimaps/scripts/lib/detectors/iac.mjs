// Detector: infrastructure-as-code and delivery pipelines.
//   tf-resource  { resourceType, name, attrs{engine?, runtime?, image?, handler?, name?} }
//   tf-module    { name, source }
//   serverless-fn{ service, name, handler, events[{type, detail}] }
//   pipeline     { system, name, jobs[], deploys[], triggers[], inputs[] }
//   ci-command   { run, dirs[], purpose, pipeline }   the test and check commands a pipeline runs, and those that release (`ship`)
import { load } from '../../vendor/js-yaml.mjs';
import { escapeRe, findLine } from '../source.mjs';
import { redact } from '../redact.mjs';

const CI = /^(\.github\/workflows\/[^/]+\.ya?ml|bitbucket-pipelines\.yml|\.circleci\/config\.yml)$|(^|\/)([^/]*\.gitlab-ci\.ya?ml|Jenkinsfile(\.[\w-]+)?|azure-pipelines[^/]*\.ya?ml)$/;
// Azure Pipelines lets a team put the file anywhere: in these folders the content decides.
const CI_FOLDER = /(^|\/)(\.?azure-?(devops|pipelines?)|\.?ci|\.?cicd|pipelines?|\.?gitlab)\/(.+\/)?[^/]+\.ya?ml$/i;
const AZURE = (text) => /^(stages|jobs|steps|extends)\s*:/m.test(text) && /^(trigger|pr|pool|schedules|resources|extends)\s*:/m.test(text); // a template has neither trigger nor pool

const DEPLOY_SIGNALS = [
  [/docker\s+(build|push)|docker\/build-push-action/, 'container image'], [/kubectl\s+(apply|rollout|set)/, 'Kubernetes'], [/\bhelm\s+(upgrade|install)/, 'Helm'],
  [/terraform\s+apply/, 'Terraform'], [/aws\s+ecs|amazon-ecs-deploy|aws-actions\/amazon-ecs/, 'AWS ECS'],
  [/serverless\s+deploy|\bsls\s+deploy/, 'Serverless Framework'], [/\bvercel\b/, 'Vercel'], [/flyctl|superfly/, 'Fly.io'], [/heroku/, 'Heroku'],
  [/gcloud\s+run\s+deploy|google-github-actions\/deploy-cloudrun/, 'Cloud Run'], [/az\s+webapp|azure\/webapps-deploy/, 'Azure App Service'],
  [/aws\s+s3\s+sync/, 'S3 static site'], [/netlify/, 'Netlify'], [/cdk\s+deploy/, 'AWS CDK'], [/sam\s+deploy/, 'AWS SAM'], [/argocd/, 'Argo CD'],
];

const PM = '(?:npm|pnpm|yarn|bun)\\s+(?:(?:run|exec|--\\S+|-\\w)\\s+(?:\\S+\\s+)??)*';
const CI_COMMANDS = [
  ['test', new RegExp(`^(?:${PM}[\\w:-]*(?:test|e2e|spec|vitest|jest|playwright)[\\w:-]*|(?:npx|pnpx|bunx)\\s+(?:nx\\s+(?:\\S+\\s+)*?\\S*test|jest|vitest|playwright\\s+test|cypress\\s+run|turbo\\s+(?:run\\s+)?test)|go\\s+test|dotnet\\s+test|(?:(?:poetry|uv|pipenv)\\s+run\\s+)?(?:python3?\\s+-m\\s+)?(?:pytest|unittest)|python3?\\s+manage\\.py\\s+test|tox|nox|(?:\\./)?mvnw?\\s+.*\\b(?:test|verify)|(?:\\./)?gradlew?\\s+.*\\b(?:test|check)|cargo\\s+(?:test|nextest)|(?:make|just|task)\\s+\\S*test|(?:bundle\\s+exec\\s+)?(?:rspec|rails\\s+test|rake\\s+(?:test|spec))|(?:\\./)?(?:vendor/bin/)?(?:phpunit|pest)|php\\s+artisan\\s+test|mix\\s+test)(?=\\s|$)`)],
  ['ship', /^(?:(?:bash\s+|sh\s+)?(?:\.{0,2}\/)?[\w./-]*(?:releas|deploy|publish)[\w-]*\.(?:sh|py|js|mjs|ts)|skaffold\s+(?:run|build|deploy)|kubectl\s+(?:apply|rollout|set\s+image)|helm\s+(?:upgrade|install|push|package)|docker\s+(?:build|push|buildx\s+build)|(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:publish|deploy|release)|terraform\s+apply|gcloud\s+(?:run|app|functions|builds|deploy)\s+(?:deploy|submit|releases)|gh\s+(?:release|pr)\s+create|git\s+(?:tag\s+-?\S|push\s+\S)|serverless\s+deploy|sls\s+deploy|cdk\s+deploy|sam\s+deploy|flyctl\s+deploy|vercel\s+\S|twine\s+upload|cargo\s+publish|goreleaser|aws\s+s3\s+sync|(?:make|just|task)\s+\S*(?:release|deploy|publish)\S*)(?=\s|$)/],
  ['check', new RegExp(`^(?:${PM}(?:lint|type-?check|check-types|format)[\\w:-]*|golangci-lint|go\\s+vet|(?:(?:poetry|uv)\\s+run\\s+)?(?:ruff|mypy|flake8)|cargo\\s+(?:clippy|fmt)|helm\\s+lint|terraform\\s+(?:validate|fmt)|kubectl\\s+kustomize|kustomize\\s+build|helm\\s+template|kubeconform|kubeval|(?:make|just|task)\\s+\\S*lint)(?=\\s|$)`)],
];

export default {
  id: 'iac',
  match: (rel, lang) => lang === 'hcl' || /(^|\/)serverless\.ya?ml$/.test(rel) || CI.test(rel) || (lang === 'yaml' && CI_FOLDER.test(rel)),
  detect(ctx) {
    if (ctx.lang === 'hcl') return terraform(ctx);
    if (/(^|\/)serverless\.ya?ml$/.test(ctx.rel)) return serverless(ctx);
    if (!CI.test(ctx.rel) && !AZURE(ctx.text)) return [];
    return pipeline(ctx);
  },
};

function terraform(ctx) {
  const out = [];
  const { code } = ctx;
  for (let i = 0; i < code.length; i++) {
    const l = code[i];
    let m;
    if ((m = l.match(/^\s*resource\s+"([^"]+)"\s+"([^"]+)"/))) {
      // collect simple attributes inside the block (depth-aware)
      const attrs = {};
      let depth = 0;
      for (let j = i; j < code.length; j++) {
        depth += (code[j].match(/\{/g) || []).length - (code[j].match(/\}/g) || []).length;
        const a = code[j].match(/^\s*(engine|runtime|image|handler|name|function_name|bucket|queue_name|cluster_identifier|family|instance_class|node_type|engine_version|kafka_version|fifo_queue)\s*=\s*"?([^"\n]+)"?/);
        if (a && depth <= 2 && !(a[1] in attrs)) attrs[a[1]] = a[2].trim();
        if (depth <= 0 && j > i) break;
      }
      out.push({ type: 'tf-resource', file: ctx.rel, dir: ctx.dir, resourceType: m[1], name: m[2], attrs, evidence: [ctx.ev(i, 'iac:terraform')] });
    } else if ((m = l.match(/^\s*module\s+"([^"]+)"/))) {
      const src = findLine(code, /^\s*source\s*=/, i, i + 15);
      out.push({ type: 'tf-module', file: ctx.rel, dir: ctx.dir, name: m[1], source: src === -1 ? null : (code[src].match(/=\s*"([^"]+)"/) || [])[1], evidence: [ctx.ev(i, 'iac:terraform')] });
    } else if ((m = l.match(/^\s*provider\s+"([^"]+)"/))) {
      out.push({ type: 'tf-provider', file: ctx.rel, dir: ctx.dir, name: m[1], evidence: [ctx.ev(i, 'iac:terraform')] });
    }
  }
  return out;
}

function serverless(ctx) {
  let doc;
  try {
    doc = load(ctx.text);
  } catch {
    return [];
  }
  if (!doc?.functions) return [];
  const out = [];
  const fnStart = findLine(ctx.lines, /^functions\s*:/);
  for (const [name, fn] of Object.entries(doc.functions)) {
    const i = findLine(ctx.lines, new RegExp(`^\\s{2}${escapeRe(name)}\\s*:`), fnStart);
    const events = (fn?.events || []).map((e) => {
      const [type, detail] = Object.entries(e)[0] || [];
      const d = typeof detail === 'string' ? detail : detail?.path ? `${detail.method || 'ANY'} ${detail.path}` : detail?.arn ? JSON.stringify(detail.arn) : detail?.queue || detail?.topicName || detail?.rate || '';
      return { type, detail: String(d).slice(0, 120) };
    });
    out.push({ type: 'serverless-fn', file: ctx.rel, dir: ctx.dir, service: doc.service, provider: doc.provider?.name, runtime: fn?.runtime || doc.provider?.runtime, name, handler: fn?.handler, events, evidence: [ctx.ev(i === -1 ? 0 : i, 'iac:serverless')] });
  }
  return out;
}

function pipeline(ctx) {
  const system = ctx.rel.startsWith('.github') ? 'GitHub Actions' : /gitlab/.test(ctx.rel) ? 'GitLab CI' : /Jenkinsfile/.test(ctx.rel) ? 'Jenkins' : /bitbucket/.test(ctx.rel) ? 'Bitbucket Pipelines' : /circleci/.test(ctx.rel) ? 'CircleCI' : 'Azure Pipelines';
  let name = ctx.rel.split('/').pop().replace(/\.ya?ml$/, '');
  let jobs = [];
  let triggers = [];
  let inputs = [];
  if (/\.ya?ml$/.test(ctx.rel)) {
    try {
      const doc = load(ctx.text);
      if (doc?.name) name = String(doc.name);
      ({ triggers, inputs } = startedBy(doc, system));
      const list = [].concat(doc?.stages || []).flatMap((s) => s?.jobs || []).concat(Array.isArray(doc?.jobs) ? doc.jobs : []);
      if (list.some((j) => j?.job || j?.deployment)) jobs = list.map((j) => j?.job || j?.deployment).filter(Boolean).map(String);
      else if (!Array.isArray(doc?.jobs)) jobs = Object.keys(doc?.jobs || {}).length ? Object.keys(doc.jobs) : Object.keys(doc || {}).filter((k) => doc[k] && typeof doc[k] === 'object' && (doc[k].script || doc[k].stage));
    } catch {
      /* keep defaults */
    }
  }
  const deploys = [];
  ctx.code.forEach((l, i) => {
    for (const [re, target] of DEPLOY_SIGNALS) if (re.test(l) && !deploys.some((d) => d.target === target)) deploys.push({ target, evidence: ctx.ev(i, 'iac:ci') });
  });
  return [...ciCommands(ctx, name), { type: 'pipeline', file: ctx.rel, dir: ctx.dir, system, name, jobs, deploys, triggers, inputs, evidence: [ctx.ev(0, 'iac:ci')] }];
}

/** What starts a pipeline, in words, and the inputs a person fills in. */
function startedBy(doc, system) {
  const on = system === 'GitHub Actions' ? doc?.on ?? doc?.[true] : null;
  const triggers = [];
  let inputs = [];
  const events = typeof on === 'string' ? { [on]: null } : Array.isArray(on) ? Object.fromEntries(on.map((e) => [e, null])) : on || {};
  const branches = (e) => (e?.branches ? ` to ${[].concat(e.branches).join(', ')}` : e?.tags ? ` of tag ${[].concat(e.tags).join(', ')}` : '');
  for (const [event, e] of Object.entries(events)) {
    if (event === 'workflow_dispatch') (triggers.push('by hand'), (inputs = Object.keys(e?.inputs || {})));
    else if (event === 'schedule') triggers.push(`on a schedule (${[].concat(e || []).map((x) => x?.cron).filter(Boolean).join('; ')})`);
    else if (/^pull_request/.test(event)) triggers.push(`pull request${branches(e)}${e?.types ? ` (${[].concat(e.types).join(', ')})` : ''}`);
    else if (event === 'push') triggers.push(`push${branches(e)}`);
    else if (event === 'workflow_call') triggers.push('called by another workflow');
    else triggers.push(event.replace(/_/g, ' '));
  }
  return { triggers: triggers.map((t) => redact(t).slice(0, 120)), inputs: inputs.map(String).slice(0, 10) };
}

/** Test and check commands, one per line of a script, with the folder the step moves into first. */
function ciCommands(ctx, pipelineName) {
  const out = [];
  const { code } = ctx;
  const stepStart = (l) => /^\s*-\s+[\w-]+\s*:(\s|$)/.test(l) || /^\s*(script|before_script|steps)\s*:/.test(l);
  code.forEach((l, i) => {
    const run = l.trim().replace(/^-\s+/, '').replace(/^(?:run|script|bash|command)\s*:\s*/, '').replace(/^(?:sh|bat)\s*\(?\s*/, '').replace(/^(['"])(.*)\1\)?$/, '$2').split(/\s*(?:&&|;|\|\|)\s*/);
    for (const [k, cmd] of run.entries()) {
      const purpose = (CI_COMMANDS.find(([, re]) => re.test(cmd)) || [])[0];
      if (!purpose) continue;
      let dir = null;
      const cd = (s) => (s.match(/\b(?:cd|pushd)\s+["']?([^"'\s;&]+)/) || [])[1];
      for (const c of run.slice(0, k)) dir = cd(c) || dir;
      let from = i;
      while (from > 0 && !stepStart(code[from])) from--;
      let to = i + 1;
      while (to < code.length && !stepStart(code[to]) && !/^\s{0,4}\S/.test(code[to])) to++;
      for (let j = i - 1; j >= from && !dir; j--) dir = /\bpopd\b/.test(code[j]) ? '' : cd(code[j]);
      for (let j = from; j < to && !dir; j++) dir = (code[j].match(/^\s*(?:-\s+)?(?:working-directory|workingDirectory)\s*:\s*["']?([^"'\s]+)/) || [])[1];
      let dirs = dir ? [dir] : [];
      const v = dir && dir.match(/\$\{?(\w+)\}?/);
      if (v) {
        // `for S in "a" "b"; do pushd "src/$S"` is one run per folder; any other variable stays unknown
        const loop = code.slice(from, i).join('\n').match(new RegExp(`\\bfor\\s+${v[1]}\\s+in\\s+([^;\\n]+)`));
        const items = loop && !/[$`*]/.test(loop[1]) ? loop[1].match(/[^\s"']+/g) : null;
        dirs = items ? items.map((x) => dir.replace(v[0], x)) : [];
      }
      if (out.filter((c) => (c.purpose === 'ship') === (purpose === 'ship')).length < 20) out.push({ type: 'ci-command', run: redact(cmd).replace(/\s*\\\s*$/, '').slice(0, 160), dirs: dirs.map((d) => d.replace(/^\.\//, '').replace(/\/$/, '')), ...(v && !dirs.length ? { dirUnknown: true } : {}), purpose, pipeline: pipelineName, file: ctx.rel, dir: ctx.dir, evidence: [ctx.ev(i, 'iac:ci')] });
    }
  });
  return out;
}
