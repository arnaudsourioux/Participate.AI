# Budget proxy: require a local client token

### Spec
The proxy listens on `127.0.0.1` without authentication: any local process can spend up to the cap. The agent already sends a placeholder key; make it a real local secret.

- At start, the proxy reads `BUDGET_CLIENT_TOKEN_FILE` or, if unset, generates a random token (32 bytes, base64url) and writes it to `<BUDGET_DIR>/client-token` with mode 0600.
- Every request, `GET /budget` included, must carry the token as `x-api-key` or `Authorization: Bearer <token>`; compare with `crypto.timingSafeEqual`. Otherwise 401 with an Anthropic-style error, and nothing is reserved.
- The token is never logged and never forwarded upstream (the real key is still the only upstream credential).

### Acceptance criteria
- [ ] Tests: no token, wrong token and right token (both header forms); a refused request reserves nothing; the token file has mode 0600; the token never reaches the fake upstream.
- [ ] README: `ANTHROPIC_API_KEY=$(cat .budget/client-token)` in the Claude Code example.
- [ ] `npm test --prefix tools/budget-proxy` and `node tools/coverage/check.mjs` pass.

### Verification
npm test --prefix tools/budget-proxy

### Allowed paths
tools/budget-proxy/lib/server.mjs
tools/budget-proxy/bin/budget-proxy.mjs
tools/budget-proxy/test/**
tools/budget-proxy/README.md
ARCHITECTURE.md

### Context
Found in the ARCHITECTURE.md review (PR #41). Plan section 8.
