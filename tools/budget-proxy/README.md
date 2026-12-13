# Budget proxy

Local proxy that enforces the golden rule of Participate.AI: **the cap set by the user is an absolute maximum**. Every request reserves its worst-case cost before it is sent; the reservation is written to disk (fsync) first, then replaced by the actual cost.

Status: work in progress (plan section 8). Modules:

- `lib/ledger.mjs`: reservation journal (`journal.jsonl`), integer micro-dollars, fail closed.
- `lib/prices.mjs`: signed price table (Ed25519, refused when older than 30 days), worst-case and actual cost.
- `lib/server.mjs`, `bin/budget-proxy.mjs`: local HTTP proxy for the Anthropic Messages API.

Rules enforced by the ledger:

- A reservation that would bring `spent + reserved` above the cap is refused.
- A reservation left open by a crash counts as fully spent on restart.
- A corrupt or partial journal, a changed cap or a write error refuses every new reservation.
- An actual cost above its reservation blocks the ledger until an operator reopens it with `--accept-breach` (see below).
- One proxy per journal directory: opening the ledger creates `journal.lock` (pid and start time) and a second proxy on the same `BUDGET_DIR` refuses to start, so two processes cannot each spend the full cap. The lock is removed on a clean stop (SIGINT, SIGTERM, start-up refusal).
- A stale lock (after `kill -9`, a second SIGINT/SIGTERM during shutdown, a crash or a power loss) is never removed automatically. Check that no proxy runs (the pid in `journal.lock`, e.g. `ps -p <pid>`), then delete the file: `rm <BUDGET_DIR>/journal.lock`. Reservations left open count as spent on the next start.

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `BUDGET_CAP_USD` | required | Hard cap in USD |
| `BUDGET_DIR` | `./.budget` | Journal directory; one proxy per directory (`journal.lock`) |
| `BUDGET_PRICES` | required | Signed price table (JSON) |
| `BUDGET_PRICES_PUBKEY` | required | Ed25519 public key (PEM) that signed the table |
| `BUDGET_PRICES_MAX_AGE_DAYS` | 30 | Refuse a price table older than this |
| `BUDGET_UPSTREAM_KEY_FILE` | none | File holding the real provider key (preferred) |
| `BUDGET_UPSTREAM_KEY` | none | The real provider key, if no key file |
| `BUDGET_UPSTREAM_URL` | `https://api.anthropic.com` | Provider base URL |
| `BUDGET_PORT` | 8787 | Port on 127.0.0.1 (0 = any free port) |
| `BUDGET_CLIENT_TOKEN_FILE` | none | Local token agents must send; if unset, a new one is written to `<BUDGET_DIR>/client-token` at each start |

## Running it with Claude Code

```sh
BUDGET_CAP_USD=5 \
BUDGET_PRICES=prices.signed.json BUDGET_PRICES_PUBKEY=price-key.pub.pem \
BUDGET_UPSTREAM_KEY_FILE=/run/secrets/anthropic-key \
node tools/budget-proxy/bin/budget-proxy.mjs        # listens on 127.0.0.1:8787

ANTHROPIC_BASE_URL=http://127.0.0.1:8787 ANTHROPIC_API_KEY=$(cat .budget/client-token) claude
```

- The proxy holds the real key; the agent only gets a local client token. At each start the proxy writes a new random token to `<BUDGET_DIR>/client-token` (mode 0600), or uses the one in `BUDGET_CLIENT_TOKEN_FILE`. Every request, `GET /budget` included, must send it as `x-api-key` or `Authorization: Bearer <token>`; otherwise 401 and nothing is reserved. The token is never logged or forwarded upstream. Requests are forwarded with the real key, which is never logged or returned.
- `--accept-breach`: when an actual cost exceeded its reservation (usually a wrong or stale price table), the proxy refuses to start and prints spent, reserved and cap. Check the journal (`BUDGET_DIR/journal.jsonl`) and the price table, fix the table, then start once with `--accept-breach`: one `ack` entry is written and the ledger works again. On a healthy ledger the flag writes nothing. It is a command-line flag, not an environment variable, so it cannot stay set by accident; unknown options are refused.
- Only `POST /v1/messages` (streaming or not) and `POST /v1/messages/count_tokens` are forwarded; other routes get 403. `GET /budget` returns cap, spent, reserved, remaining and state.
- A request is refused with 400 when its worst case cannot be bounded (unknown model, missing `max_tokens`, server tools such as web search), and with 402 when its worst case does not fit in the remaining budget.
- After the response, the reservation is replaced by the cost computed from `usage`. Upstream errors, missing or malformed usage, cut streams and client disconnects keep the full reservation as spent.
- `BUDGET_PORT=0` picks a free port (the bound port is printed). SIGINT or SIGTERM stops accepting requests, lets running ones settle, then closes the journal.
- **The agent's container must not reach the provider directly** (network policy allowing only the proxy). Otherwise the agent can bypass the cap with its own key.

Not yet covered: OpenAI-compatible routes (OpenCode, Codex), per-machine budget shares, provider-side second cap.

Tests: `npm test --prefix tools/budget-proxy` (no dependencies).
