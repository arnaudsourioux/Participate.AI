# Budget proxy: signed price table and worst-case cost

### Spec
Add `tools/budget-proxy/lib/prices.mjs`:

- `loadPriceTable(json, { publicKey, maxAgeDays, now })` checks an Ed25519 signature (Node `crypto`) over the canonical JSON of `{ issued_at, models }` and refuses a table older than `maxAgeDays` (default 30) or with a bad signature.
- Each model entry gives USD per million tokens for `input`, `output`, `cache_write`, `cache_read`. Any other priced feature (e.g. per-request fees, web search) is unsupported.
- `worstCaseCost(table, request)` returns the maximum cost in micro-dollars: input counted generously (UTF-8 bytes of the whole request body, as tokens, i.e. at least one token per byte) × the highest input-side price, plus `max_tokens` × output price.
- Fail closed: unknown model, missing or non-integer `max_tokens`, unsupported paid tool, or missing table returns `{ ok: false, reason }`.
- `actualCost(table, model, usage)` computes the settled cost from the provider's `usage` object (Anthropic and OpenAI field names).
- `tools/budget-proxy/bin/sign-prices.mjs` signs a table with a private key file (for the maintainer).

### Acceptance criteria
- [ ] Tests: valid table, tampered table, expired table, unknown model, missing max_tokens, worst case always ≥ actual cost for sample usages.
- [ ] No dependency outside Node's standard library.
- [ ] `npm test --prefix tools/budget-proxy` passes.

### Verification
npm test --prefix tools/budget-proxy

### Allowed paths
tools/budget-proxy/lib/prices.mjs
tools/budget-proxy/bin/sign-prices.mjs
tools/budget-proxy/test/prices.test.mjs
tools/budget-proxy/test/fixtures/

### Context
Plan section 8, points 2, 4 and 8 (signed price table, refused if too old). Depends on the ledger task only for the shared package.json.
