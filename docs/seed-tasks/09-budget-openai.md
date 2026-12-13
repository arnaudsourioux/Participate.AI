# Budget proxy: OpenAI-compatible route

### Spec
Extend `tools/budget-proxy/lib/server.mjs` with `POST /v1/chat/completions` (streaming and non-streaming), for OpenCode (`baseURL`) and Codex (custom provider in `~/.codex/config.toml`).

- Same flow as `/v1/messages`: `worstCaseCost` (uses `max_completion_tokens` or `max_tokens`), `ledger.reserve`, forward with `Authorization: Bearer <real key>`, settle with `actualCost`.
- Refuse (400) a request without `max_tokens`/`max_completion_tokens`: the agent must set it.
- For streams, force `stream_options.include_usage: true` and read the final usage chunk; no usage chunk or no `[DONE]` keeps the full reservation.
- Upstream base URL per route is configurable (e.g. OpenRouter or OpenAI).
- Route selection is explicit in configuration; a route that is not configured gets 403.

### Acceptance criteria
- [ ] Fake upstream for chat completions; tests: settle, stream usage, missing usage, over cap (402, no upstream call), concurrent calls under the cap.
- [ ] README: setup lines for OpenCode and Codex.
- [ ] `npm test --prefix tools/budget-proxy` passes.

### Verification
npm test --prefix tools/budget-proxy

### Allowed paths
tools/budget-proxy/lib/server.mjs
tools/budget-proxy/bin/budget-proxy.mjs
tools/budget-proxy/test/**
tools/budget-proxy/README.md

### Context
Plan section 8, point 1. The Anthropic route is in #27.
