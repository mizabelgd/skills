# How Archimaps works

For contributors, and for anyone deciding how far to trust the result. To use the skill, see the [README](README.md) and [Using the map](using-the-map.md).

## Pipeline

Scripts alone cannot understand a project's responsibilities or conventions, and an LLM alone cannot guarantee that nothing was made up. So the scripts produce verifiable facts, the analyst adds understanding, and the validator keeps **everything** traceable.

```
 repository ──► Discovery Engine ──► inventory.json (facts + file:line; comments ignored, secrets masked)
                       │
                       ▼
                Architecture Analyzer ──► model.base.json   (deterministic, explained rules)
                       │
                       ├──► analyst (subagent) ──► analysis.json   (guide, areas, use cases, rules, flows, risks)
                       ▼
                Merge (+ config.json) ──► Validation Engine ──► graph risks ──► model.json, architecture.md
                       │
                       ▼
                index.html (Cytoscape.js + ELK, offline)
```

**What discovery finds**, in any language: units and modules, endpoints, data stores, queues and topics, external APIs, data entities, and where things run (Docker/Compose, Kubernetes, Helm, Terraform, serverless, CI/CD).

**What comes out**: `model.json`, with a JSON Schema; `architecture.md`, a ≈ 5–10k-token overview that agents load at the start of a session; and the map. Mermaid and C4 (Structurizr) exports are made from the model.

## Confidence

Every fact is `confirmed`, `inferred` (with a rationale) or `unverified`, plus `declared` for human statements. An import is never mistaken for a runtime call, and the Validation Engine checks every piece of evidence before the model is published.

## Where risks come from

- **The scanner**: committed credentials, privileged or root containers, published database ports and unpinned images.
- **The graph**: frontends that talk to databases, shared data stores, call cycles and long synchronous chains.
- **The analyst**: what only the code shows, such as a route without authentication.

## Known limitations

- **Runtime behaviour**: reflection, service discovery, and URLs or topics computed at runtime show up as `unverified`.
- **Bazel**: only packages with a deployable target become units.
- **Ruby, PHP, Rust and Elixir**: manifests and routes are detected, but fewer clients; the model flags this.
- **Very large perspectives (> 700 nodes)** use a force-directed layout instead of the hierarchical one, without routed lines.
- **Risks** come from configuration, the shape of the graph and the analyst. Archimaps does not look for vulnerabilities inside functions, such as injection: pair it with a code scanner. Development defaults, such as a password in a local `docker-compose.yml`, are reported like any other literal. Accept them with a reason.
- **Areas, rules and use cases** come from the analyst. The validator checks that the cited lines exist, not that the sentence about them is right: read the code beside it.
- **What a request goes through** comes from the imports its handler uses, not from a call graph. A file it imports may hold calls this request never makes, and the order of the inferred steps is not the order of execution. Use cases, written by the analyst, are in execution order.

## Tests

`npm test` from the collection root runs the tests in [`tests/archimaps/`](../../tests/archimaps/). They include negative assertions: no links from folder proximity, no import mistaken for a call, comments and docs ignored, placeholders and environment reads never reported as secrets.

The [`shopfront`](../../examples/archimaps/shopfront/) example is the full output for the microservices fixture. Its risks include a password in `docker-compose.yml`, images that run as root, a total taken from the client and a charge repeated on redelivery.

## Going deeper

- [`references/model.md`](../../skills/engineering/archimaps/references/model.md): the model, confidence, validation rules, `status` and CI;
- [`references/detectors.md`](../../skills/engineering/archimaps/references/detectors.md): ecosystem coverage and how to extend it;
- [`references/analyst-guide.md`](../../skills/engineering/archimaps/references/analyst-guide.md): the semantic pass;
- [`SKILL.md`](../../skills/engineering/archimaps/SKILL.md): agent instructions and the file layout.
