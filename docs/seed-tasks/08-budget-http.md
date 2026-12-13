# Budget proxy: local HTTP proxy for the Anthropic Messages API

### Spec
Add `tools/budget-proxy/lib/server.mjs` and `tools/budget-proxy/bin/budget-proxy.mjs`:

- Listens on `127.0.0.1` only. The agent points `ANTHROPIC_BASE_URL` at it and never sees the real key (read by the proxy from an env var or file, never logged).
- Only `POST /v1/messages` (streaming and non-streaming) and `POST /v1/messages/count_tokens` are forwarded; everything else gets 403.
- Before forwarding: compute the worst case with `prices.worstCaseCost`, call `ledger.reserve`; refuse with HTTP 402 and an Anthropic-style error body when refused.
- After the response: settle with `actualCost` from `usage` (for streams, from `message_start` and `message_delta` events). If usage is missing, the request fails or the stream is cut, the reservation stays fully spent.
- `GET /budget` returns `{ cap_usd, spent_usd, reserved_usd, remaining_usd, state }`.
- Upstream URL is configurable so tests use a local fake.

### Acceptance criteria
- [ ] Tests with a fake upstream: allowed call settles, call over the cap gets 402 without reaching upstream, 20 concurrent calls never exceed the cap, stream cut mid-way keeps the reservation, unknown path gets 403.
- [ ] README explains the setup for Claude Code (`ANTHROPIC_BASE_URL`) and that the container must not reach the provider directly.
- [ ] `npm test --prefix tools/budget-proxy` passes.

### Verification
npm test --prefix tools/budget-proxy

### Allowed paths
tools/budget-proxy/lib/server.mjs
tools/budget-proxy/bin/budget-proxy.mjs
tools/budget-proxy/test/server.test.mjs
tools/budget-proxy/test/fake-upstream.mjs
tools/budget-proxy/README.md

### Context
Plan section 8, points 1 to 4. OpenAI-compatible routes (OpenCode, Codex), per-machine shares and the provider-side second cap come in later tasks.
