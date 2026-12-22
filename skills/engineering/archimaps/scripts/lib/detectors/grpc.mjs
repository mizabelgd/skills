// Detector: who serves and who calls each gRPC service.
//   proto-service  { name, rpcs[] }        a `service` block in a .proto file
//   grpc-server    { service }             the code registers an implementation
//   grpc-client    { service, methods[] }  the code creates a client stub; methods: what the file calls, by name
// The generated stub is named after the service in every language, so the name is the proof. The analyzer keeps only
// services that a .proto of the repository declares: `new StorageClient()` of an SDK never becomes a relation.
import { CODE_LANGS } from '../source.mjs';

const N = '([A-Z]\\w*?)';
const SERVER = {
  go: [new RegExp(`\\bRegister${N}Server\\(`, 'g')],
  py: [new RegExp(`\\badd_${N}Servicer_to_server\\(`, 'g')],
  java: [new RegExp(`\\bextends\\s+(?:[\\w.]+\\.)?${N}Grpc\\.\\w+ImplBase\\b`, 'g'), new RegExp(`\\bextends\\s+(?:[\\w.]+\\.)?${N}GrpcKt\\.\\w+CoroutineImplBase\\b`, 'g')],
  cs: [new RegExp(`:\\s*(?:[\\w.]+\\.)?${N}\\.\\1Base\\b`, 'g')],
  js: [/\baddService\(\s*(?:[\w$]+\.)*([A-Z]\w*)\.service\b/g, /\baddService\(\s*(?:[\w$]+\.)*([A-Z]\w*?)(?:Service)?Definition\b/g, new RegExp(`@GrpcMethod\\(\\s*['"]${N}['"]`, 'g')],
};
const CLIENT = {
  go: [new RegExp(`\\bNew${N}Client\\(`, 'g')],
  py: [new RegExp(`\\b${N}Stub\\(`, 'g')],
  java: [new RegExp(`\\b${N}Grpc\\.new\\w*Stub\\(`, 'g'), new RegExp(`\\b${N}GrpcKt\\.\\w+CoroutineStub\\(`, 'g')],
  cs: [new RegExp(`\\bnew\\s+(?:[\\w.]+\\.)?${N}Client\\(`, 'g'), new RegExp(`\\bAddGrpcClient<(?:[\\w.]+\\.)?${N}Client>`, 'g')],
  js: [/\bnew\s+(?:[\w$]+\.)+([A-Z]\w*)\(/g, new RegExp(`\\bnew\\s+${N}Client\\(`, 'g'), new RegExp(`\\bgetService(?:<[^>]*>)?\\(\\s*['"]${N}['"]`, 'g')],
};

export default {
  id: 'grpc',
  match: (rel, lang) => lang === 'proto' || CODE_LANGS.has(lang),
  detect(ctx) {
    const { code, lang, rel } = ctx;
    const out = [];
    const add = (i, fact) => out.push({ ...fact, file: rel, dir: ctx.dir, evidence: [ctx.ev(i, 'grpc')] });
    if (lang === 'proto') {
      if (code.some((l) => /^\s*package\s+(grpc|google)\./.test(l))) return out; // health checks, reflection: plumbing
      let current = null;
      code.forEach((l, i) => {
        const s = l.match(/^\s*service\s+(\w+)/);
        if (s) add(i, (current = { type: 'proto-service', name: s[1], rpcs: [] }));
        const m = current && l.match(/^\s*rpc\s+(\w+)\s*\(/);
        if (m) out[out.length - 1].rpcs.push(m[1]);
      });
      return out;
    }
    if (/\.pb\.go$|_pb2(_grpc)?\.pyi?$|_(grpc_)?pb\.[jt]s$|Grpc\.(java|cs)$/.test(rel) || !/grpc|proto|_pb2|\bpb\b/i.test(ctx.text)) return out; // generated stubs define every client
    for (const [type, table] of [['grpc-server', SERVER], ['grpc-client', CLIENT]])
      for (const re of table[lang] || [])
        code.forEach((l, i) => {
          for (const m of (/\(\s*$/.test(l) ? `${l.trimEnd()}${(code[i + 1] || '').trim()}` : l).matchAll(re)) add(i, { type, service: m[1] });
        });
    if (out.some((f) => f.type === 'grpc-client')) {
      const methods = [];
      code.forEach((l, i) => {
        const call = /\.\s*$/.test(code[i - 1] || '') ? `.${l.trim()}` : l; // the chain may break after the dot
        for (const m of call.matchAll(/\.\s*([A-Za-z]\w*)\s*\(/g)) methods.push([m[1], ctx.ev(i, 'grpc')]);
      });
      for (const f of out) if (f.type === 'grpc-client') Object.assign(f, { methods, lang });
    }
    return out;
  },
};
