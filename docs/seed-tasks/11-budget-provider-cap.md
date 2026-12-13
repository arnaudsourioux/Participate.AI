# Budget proxy: provider-side second cap (OpenRouter)

### Spec
Second barrier: when the upstream is OpenRouter, the key used by the proxy must have its own credit limit, no higher than the local cap.

- At startup, if a route's upstream is OpenRouter, read the key's limit from OpenRouter's key info endpoint (check the current API documentation) and refuse to start when the key has no limit or a limit above the local cap (or remaining share).
- `GET /budget` adds `provider_limit_usd` and `provider_remaining_usd` when known.
- Document in the README that the limit's behaviour under concurrent requests is not documented by OpenRouter (plan Q10), so the local ledger stays the primary barrier.
- For providers without key limits (Anthropic, OpenAI), document the closest console setting (workspace or project spend limit) and that it is checked by the user, not the proxy.

### Acceptance criteria
- [ ] Tests with a fake key info endpoint: no limit refuses, limit above cap refuses, limit at or below cap starts.
- [ ] `npm test --prefix tools/budget-proxy` passes.

### Verification
npm test --prefix tools/budget-proxy

### Allowed paths
tools/budget-proxy/lib/**
tools/budget-proxy/bin/**
tools/budget-proxy/test/**
tools/budget-proxy/README.md

### Context
Plan section 8, point 5.
