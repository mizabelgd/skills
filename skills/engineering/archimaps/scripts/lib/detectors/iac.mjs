// Detector: infrastructure-as-code and delivery pipelines.
//   tf-resource  { resourceType, name, attrs{engine?, runtime?, image?, handler?, name?} }
//   tf-module    { name, source }
//   serverless-fn{ service, name, handler, events[{type, detail}] }
//   pipeline     { system, name, jobs[], deploys[] }
import { load } from '../../vendor/js-yaml.mjs';
import { escapeRe, findLine } from '../source.mjs';

const CI = /^(\.github\/workflows\/[^/]+\.ya?ml|\.gitlab-ci\.ya?ml|Jenkinsfile|azure-pipelines\.ya?ml|bitbucket-pipelines\.yml|\.circleci\/config\.yml)$/;

const DEPLOY_SIGNALS = [
  [/docker\s+(build|push)|docker\/build-push-action/, 'container image'], [/kubectl\s+(apply|rollout|set)/, 'Kubernetes'], [/\bhelm\s+(upgrade|install)/, 'Helm'],
  [/terraform\s+(apply|plan)|hashicorp\/setup-terraform/, 'Terraform'], [/aws\s+ecs|amazon-ecs-deploy|aws-actions\/amazon-ecs/, 'AWS ECS'],
  [/serverless\s+deploy|\bsls\s+deploy/, 'Serverless Framework'], [/\bvercel\b/, 'Vercel'], [/flyctl|superfly/, 'Fly.io'], [/heroku/, 'Heroku'],
  [/gcloud\s+run\s+deploy|google-github-actions\/deploy-cloudrun/, 'Cloud Run'], [/az\s+webapp|azure\/webapps-deploy/, 'Azure App Service'],
  [/aws\s+s3\s+sync/, 'S3 static site'], [/netlify/, 'Netlify'], [/cdk\s+deploy/, 'AWS CDK'], [/sam\s+deploy/, 'AWS SAM'], [/argocd/, 'Argo CD'],
];

export default {
  id: 'iac',
  match: (rel, lang) => lang === 'hcl' || /(^|\/)serverless\.ya?ml$/.test(rel) || CI.test(rel),
  detect(ctx) {
    if (ctx.lang === 'hcl') return terraform(ctx);
    if (/(^|\/)serverless\.ya?ml$/.test(ctx.rel)) return serverless(ctx);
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
  const system = ctx.rel.startsWith('.github') ? 'GitHub Actions' : /gitlab/.test(ctx.rel) ? 'GitLab CI' : /Jenkinsfile/.test(ctx.rel) ? 'Jenkins' : /azure/.test(ctx.rel) ? 'Azure Pipelines' : /bitbucket/.test(ctx.rel) ? 'Bitbucket Pipelines' : 'CircleCI';
  let name = ctx.rel.split('/').pop().replace(/\.ya?ml$/, '');
  let jobs = [];
  if (/\.ya?ml$/.test(ctx.rel)) {
    try {
      const doc = load(ctx.text);
      if (doc?.name) name = String(doc.name);
      jobs = Object.keys(doc?.jobs || {}).length ? Object.keys(doc.jobs) : Object.keys(doc || {}).filter((k) => doc[k] && typeof doc[k] === 'object' && (doc[k].script || doc[k].stage));
    } catch {
      /* keep defaults */
    }
  }
  const deploys = [];
  ctx.code.forEach((l, i) => {
    for (const [re, target] of DEPLOY_SIGNALS) if (re.test(l) && !deploys.some((d) => d.target === target)) deploys.push({ target, evidence: ctx.ev(i, 'iac:ci') });
  });
  return [{ type: 'pipeline', file: ctx.rel, dir: ctx.dir, system, name, jobs, deploys, evidence: [ctx.ev(0, 'iac:ci')] }];
}
