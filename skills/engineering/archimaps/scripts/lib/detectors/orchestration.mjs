// Detector: Kubernetes manifests and Helm charts.
//   k8s-workload { kind, name, namespace, labels, containers[{name,image,ports,env[]}] }
//   k8s-service  { name, namespace, selector, ports[] }
//   k8s-ingress  { name, namespace, rules[{host,path,service,port}] }
//   k8s-config   { name, namespace, entries[{key, endpoint}] }   (ConfigMap only; Secrets are skipped)
//   helm-chart   { name, dependencies[{name, repository, version}] }
//   helm-values  { images[{repository, tag}] }
import { load } from '../../vendor/js-yaml.mjs';
import { escapeRe, findLine } from '../source.mjs';
import { parseEndpointLoose as parseEndpoint } from '../util.mjs';

const WORKLOADS = new Set(['Deployment', 'StatefulSet', 'DaemonSet', 'Job', 'CronJob', 'ReplicaSet', 'Pod', 'Rollout', 'DeploymentConfig']);

export default {
  id: 'orchestration',
  match: (rel, lang) => lang === 'yaml' && !/(^|\/)(docker-)?compose[^/]*\.ya?ml$/.test(rel) && !/^\.github\//.test(rel) && !/\.gitlab-ci\.ya?ml$/.test(rel),
  detect(ctx) {
    const base = ctx.rel.split('/').pop();
    if (base === 'Chart.yaml') return helmChart(ctx);
    if (/^values[^/]*\.ya?ml$/.test(base) && /(^|\/)(charts?|helm|deploy)/i.test(ctx.rel + '/') ) return helmValues(ctx);
    if (!/^\s*apiVersion\s*:/m.test(ctx.text) || !/^\s*kind\s*:/m.test(ctx.text)) return [];
    if (ctx.text.includes('{{') && !readable(ctx.text)) return [{ type: 'helm-template', file: ctx.rel, dir: ctx.dir, kinds: [...ctx.text.matchAll(/^\s*kind\s*:\s*(\w+)/gm)].map((m) => m[1]), evidence: [ctx.ev(0, 'orchestration:helm')] }];
    return manifests(ctx);
  },
};

/** `{{` inside a string or a script is still YAML; a Helm template puts it where YAML cannot take it, or where a name goes. */
export function readable(text) {
  try {
    return text.split(/^---\s*$/m).every((d) => {
      const doc = load(d);
      return !doc || (typeof doc === 'object' && !/\{\{/.test(`${doc.kind} ${JSON.stringify(doc.metadata)} ${JSON.stringify(doc.spec?.template?.spec?.containers?.map?.((c) => [c.name, c.image]))}`) && !JSON.stringify(doc.metadata || {}).includes('[object'));
    });
  } catch {
    return false;
  }
}

/** Every container of the pod runs as another user than root, by its own securityContext or the pod's. */
function nonRoot(spec) {
  const pod = spec?.securityContext || {};
  return (spec?.containers || []).every((c) => {
    const s = { ...pod, ...(c.securityContext || {}) };
    return s.runAsUser !== undefined ? s.runAsUser !== 0 : s.runAsNonRoot === true;
  });
}

function manifests(ctx) {
  const out = [];
  const lines = ctx.lines;
  // split into documents, remembering the starting line of each
  const docs = [];
  let start = 0;
  for (let i = 0; i <= lines.length; i++) {
    if (i === lines.length || /^---\s*$/.test(lines[i])) {
      docs.push({ start, text: lines.slice(start, i).join('\n') });
      start = i + 1;
    }
  }
  for (const d of docs) {
    let doc;
    try {
      doc = load(d.text);
    } catch {
      continue;
    }
    if (/^skaffold\//.test(doc?.apiVersion || '')) for (const a of doc.build?.artifacts || []) if (a?.image) out.push({ type: 'built-image', image: String(a.image), file: ctx.rel, dir: ctx.dir, evidence: [ctx.ev(d.start, 'orchestration:skaffold')] });
    if (!doc || typeof doc !== 'object' || !doc.kind || !doc.metadata) continue;
    const items = doc.kind === 'List' ? doc.items || [] : [doc];
    for (const obj of items) {
      const name = obj.metadata?.name;
      if (!name) continue;
      const ns = obj.metadata.namespace || 'default';
      const kindLine = findLine(lines, new RegExp(`^\\s*kind\\s*:\\s*${escapeRe(obj.kind)}\\s*$`), d.start);
      const nameLine = findLine(lines, new RegExp(`^\\s*name\\s*:\\s*['"]?${escapeRe(name)}['"]?\\s*$`), kindLine === -1 ? d.start : kindLine);
      const ev = ctx.ev(nameLine === -1 ? Math.max(kindLine, d.start) : nameLine, 'orchestration:k8s');
      const at = (re, from = d.start) => {
        const i = findLine(lines, re, from);
        return ctx.ev(i === -1 ? (nameLine === -1 ? d.start : nameLine) : i, 'orchestration:k8s');
      };
      if (WORKLOADS.has(obj.kind)) {
        const spec = obj.kind === 'CronJob' ? obj.spec?.jobTemplate?.spec?.template?.spec : obj.kind === 'Pod' ? obj.spec : obj.spec?.template?.spec;
        const labels = (obj.kind === 'Pod' ? obj.metadata.labels : obj.spec?.template?.metadata?.labels) || obj.metadata.labels || {};
        const containers = [...(spec?.containers || []), ...(spec?.initContainers || [])].map((c) => ({
          name: c.name,
          image: c.image,
          ports: (c.ports || []).map((p) => p.containerPort),
          imageEvidence: c.image ? at(new RegExp(`^\\s*-?\\s*image\\s*:\\s*['"]?${escapeRe(c.image)}`), d.start) : null,
          env: (c.env || []).map((e) => ({
            name: e.name,
            hasValue: e.value !== undefined,
            endpoint: e.value ? parseEndpoint(String(e.value)) : null,
            fromSecret: Boolean(e.valueFrom?.secretKeyRef),
            fromConfigMap: e.valueFrom?.configMapKeyRef?.name,
            evidence: at(new RegExp(`name\\s*:\\s*['"]?${escapeRe(e.name)}['"]?\\s*$`), d.start),
          })),
          envFrom: (c.envFrom || []).map((e) => e.configMapRef?.name || e.secretRef?.name).filter(Boolean),
        }));
        out.push({ type: 'k8s-workload', file: ctx.rel, dir: ctx.dir, kind: obj.kind, name, namespace: ns, labels, replicas: obj.spec?.replicas, schedule: obj.spec?.schedule, ...(containers.length && nonRoot(spec) ? { nonRoot: true } : {}), containers, evidence: [ev] });
      } else if (obj.kind === 'Service') {
        out.push({ type: 'k8s-service', file: ctx.rel, dir: ctx.dir, name, namespace: ns, serviceType: obj.spec?.type || 'ClusterIP', selector: obj.spec?.selector || {}, ports: (obj.spec?.ports || []).map((p) => ({ port: p.port, targetPort: p.targetPort })), evidence: [ev] });
      } else if (obj.kind === 'Ingress') {
        const rules = [];
        for (const r of obj.spec?.rules || [])
          for (const p of r.http?.paths || []) {
            const svc = p.backend?.service?.name || p.backend?.serviceName;
            if (svc) rules.push({ host: r.host || '*', path: p.path || '/', service: svc, port: p.backend?.service?.port?.number || p.backend?.servicePort, evidence: at(new RegExp(`name\\s*:\\s*['"]?${escapeRe(svc)}['"]?\\s*$|serviceName\\s*:\\s*['"]?${escapeRe(svc)}`), d.start) });
          }
        out.push({ type: 'k8s-ingress', file: ctx.rel, dir: ctx.dir, name, namespace: ns, ingressClass: obj.spec?.ingressClassName, rules, evidence: [ev] });
      } else if (obj.kind === 'ConfigMap') {
        const entries = Object.entries(obj.data || {})
          .map(([k, v]) => ({ key: k, endpoint: parseEndpoint(String(v)), evidence: at(new RegExp(`^\\s*${escapeRe(k)}\\s*:`), d.start) }))
          .filter((e) => e.endpoint);
        out.push({ type: 'k8s-config', file: ctx.rel, dir: ctx.dir, name, namespace: ns, keys: Object.keys(obj.data || {}), entries, evidence: [ev] });
      } else if (obj.kind !== 'Secret') {
        out.push({ type: 'k8s-object', file: ctx.rel, dir: ctx.dir, kind: obj.kind, name, namespace: ns, evidence: [ev] });
      }
    }
  }
  return out;
}

function helmChart(ctx) {
  let doc;
  try {
    doc = load(ctx.text);
  } catch {
    return [];
  }
  if (!doc?.name) return [];
  const deps = (doc.dependencies || []).map((dep) => ({
    name: dep.name,
    repository: dep.repository,
    version: dep.version,
    evidence: ctx.ev(Math.max(0, findLine(ctx.lines, new RegExp(`name\\s*:\\s*['"]?${escapeRe(dep.name)}['"]?\\s*$`), findLine(ctx.lines, /^dependencies\s*:/))), 'orchestration:helm'),
  }));
  return [{ type: 'helm-chart', file: ctx.rel, dir: ctx.dir, name: doc.name, version: doc.version, appVersion: doc.appVersion, dependencies: deps, evidence: [ctx.ev(Math.max(0, findLine(ctx.lines, /^name\s*:/)), 'orchestration:helm')] }];
}

function helmValues(ctx) {
  const images = [];
  ctx.lines.forEach((l, i) => {
    const m = l.match(/^\s*repository\s*:\s*['"]?([\w./-]+)['"]?/);
    if (m) images.push({ repository: m[1], evidence: ctx.ev(i, 'orchestration:helm') });
  });
  return images.length ? [{ type: 'helm-values', file: ctx.rel, dir: ctx.dir, images, evidence: [images[0].evidence] }] : [];
}
