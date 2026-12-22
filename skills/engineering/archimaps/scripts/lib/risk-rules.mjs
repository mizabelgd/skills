// Risk catalog: the engineering problems Archimaps can point at, each with a fixed severity.
// Every risk cites evidence (file and line) or the relations it was derived from; the analyst can add
// risks of its own in analysis.json, with any rule id prefixed `AGENT-` or a catalog id.
//
// Severity, from worst:
//   critical  exploitable as it stands, or a live credential exposed
//   high      a likely security hole or an architectural break that is costly to undo
//   medium    a weakness that needs a specific condition to hurt, or that slows every change
//   low       hygiene: worth fixing when the code is touched

export const SEVERITIES = ['critical', 'high', 'medium', 'low'];
export const SEVERITY_RANK = { critical: 4, high: 3, medium: 2, low: 1 };
export const CATEGORIES = ['security', 'architecture', 'reliability', 'operations', 'maintainability'];

export const RULES = {
  'SEC-SECRET-TOKEN': {
    severity: 'critical',
    category: 'security',
    title: 'Credential committed to the repository',
    why: 'The value has the shape of a real credential (cloud key, API token, private key). Anyone who can read the repository, its forks or its history can use it.',
    fix: 'Revoke and rotate the credential now, remove it from the history, and load it from a secret store or an environment variable.',
  },
  'SEC-SECRET-LITERAL': {
    severity: 'high',
    category: 'security',
    title: 'Password or secret written in a versioned file',
    why: 'A password, key or token is a literal value in a file that is committed. It leaks with the repository and is usually reused beyond development.',
    fix: 'Reference a variable instead (`${DB_PASSWORD}`, a Kubernetes Secret, a secret manager) and rotate the value if it was ever used outside a laptop.',
  },
  'SEC-PRIVILEGED-CONTAINER': {
    severity: 'high',
    category: 'security',
    title: 'Container with host-level privileges',
    why: '`privileged`, host networking or PID, or a mounted Docker socket let anyone who compromises the container take over the host.',
    fix: 'Drop the flag or the socket mount; grant only the specific capabilities the process needs.',
  },
  'SEC-PLAINTEXT-EXTERNAL': {
    severity: 'high',
    category: 'security',
    title: 'External API called over plain HTTP',
    why: 'Traffic to a service outside the system travels unencrypted: credentials and payloads can be read or altered on the way.',
    fix: 'Use the https:// endpoint, and fail instead of falling back to HTTP.',
  },
  'ARCH-FRONTEND-DATASTORE': {
    severity: 'high',
    category: 'security',
    title: 'Frontend talks to a data store directly',
    why: 'Code that runs in the browser or on a device cannot keep database credentials secret, and bypasses the validation and authorization of the backend.',
    fix: 'Put an API between the frontend and the store, and keep the connection string on the server.',
  },
  'ARCH-SYNC-CYCLE': {
    severity: 'high',
    category: 'reliability',
    title: 'Synchronous call cycle between components',
    why: 'Components call each other synchronously in a loop. A slowdown in one blocks all of them, retries amplify load, and none can be deployed or reasoned about alone.',
    fix: 'Break the cycle: invert one call into an event, or move the shared behaviour into one owner.',
  },
  'ARCH-SHARED-DATASTORE': {
    severity: 'medium',
    category: 'architecture',
    title: 'Data store shared by several units',
    why: 'Several deployable units read and write the same store. Its schema becomes a hidden contract: one unit cannot change it without breaking the others.',
    fix: 'Give the data one owner and let the others use its API or events. If the units are really one deployable, accept the risk with that reason.',
  },
  'ARCH-CODE-CYCLE': {
    severity: 'medium',
    category: 'maintainability',
    title: 'Import cycle between modules',
    why: 'Modules import each other in a loop, so none can be understood, tested or extracted on its own, and changes ripple in both directions.',
    fix: 'Extract the shared part into a third module, or invert one dependency behind an interface.',
  },
  'ARCH-LONG-SYNC-CHAIN': {
    severity: 'medium',
    category: 'reliability',
    title: 'Long chain of synchronous calls',
    why: 'A request crosses several components synchronously. Latencies add up and the chain is only as available as the product of its links.',
    fix: 'Shorten the chain: cache or replicate the data the caller needs, or make the downstream part asynchronous.',
  },
  'SEC-DATASTORE-PUBLISHED': {
    severity: 'medium',
    category: 'security',
    title: 'Data store port published on every interface',
    why: 'The container maps its database or broker port to the host on all interfaces, so anyone on the network can reach it, often with default credentials.',
    fix: 'Bind to localhost (`127.0.0.1:5432:5432`) or drop the port mapping and reach the store over the internal network.',
  },
  'SEC-CONTAINER-ROOT': {
    severity: 'medium',
    category: 'security',
    title: 'Container image runs as root',
    why: 'The final stage of the Dockerfile sets no non-root `USER`, so a compromise of the process gives root inside the container and eases escapes.',
    fix: 'Add `USER <name>` to the final stage, with an unprivileged user (create one if the image has none) (or use a `:nonroot` base image).',
  },
  'ARCH-WIDE-FANOUT': {
    severity: 'low',
    category: 'maintainability',
    title: 'Component depends on many others at runtime',
    why: 'One component calls many others. It concentrates knowledge of the whole system, fails when any of them fails, and tends to grow into a bottleneck.',
    fix: 'Check whether it has more than one responsibility; split it, or put an aggregator or events in front of the targets.',
  },
  'OPS-IMAGE-UNPINNED': {
    severity: 'low',
    category: 'operations',
    title: 'Container image without a pinned version',
    why: 'An image with no tag or `latest` changes under you: two builds of the same commit can run different software.',
    fix: 'Pin a version tag, or better a digest (`image@sha256:…`), and update it deliberately.',
  },
  'OPS-NO-RESOURCE-LIMITS': {
    severity: 'low',
    category: 'operations',
    title: 'Workload without resource limits',
    why: 'Without CPU and memory limits one container can starve the others on the node, and the scheduler cannot place it reliably.',
    fix: 'Set `resources.requests` and `resources.limits` for every container.',
  },
  'OPS-UNRESOLVED-TARGET': {
    severity: 'low',
    category: 'operations',
    title: 'Call target configured only at deploy time',
    why: 'The code reaches a service whose address is not in the repository. Nobody reading the code can tell what it talks to, and a missing variable shows up only in production.',
    fix: 'Declare the default or the expected target (compose, Kubernetes, config file), or record it with `declare` in `.archimaps/config.json`.',
  },
};

export const sevRank = (s) => SEVERITY_RANK[s] || 0;

/** Severity at or above `min` (a severity name)? */
export const atLeast = (severity, min) => sevRank(severity) >= sevRank(min);

/** Sort: worst first, then rule and id, so output is stable. */
export function byRisk(a, b) {
  return sevRank(b.severity) - sevRank(a.severity) || a.rule.localeCompare(b.rule) || a.id.localeCompare(b.id);
}
