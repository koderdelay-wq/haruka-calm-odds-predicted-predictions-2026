# Haruka Calm Odds

[![make.fun · predicted-predictions-week-01](https://make.fun/badge/predicted-predictions-week-01.svg)](https://make.fun/bounty/predicted-predictions-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-predictions-week-01)
[![rank](https://make.fun/badge/predicted-predictions-week-01/koderdelay-wq/haruka-calm-odds-predicted-predictions-2026/rank.svg)](https://make.fun/bounty/predicted-predictions-week-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-predictions-week-01)
[![reward](https://make.fun/badge/predicted-predictions-week-01/koderdelay-wq/haruka-calm-odds-predicted-predictions-2026/reward.svg)](https://make.fun/bounty/predicted-predictions-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-predictions-week-01)

**Mechanic, in one sentence:** buy only liquid Polymarket YES contracts
already priced as clear favorites (0.60–0.85) that are still drifting up,
at 5% of equity per contract (max four), take profit early, cut losers
fast, and never hold into resolution.

Entry for make.fun `predicted-predictions-week-01` — a live prediction
market paper bot on predicted.gg, scored by annualized MPPM(gamma=10)
over eight UTC day splits. Paid places require MPPM > 0 (beat cash), so
small steady gains beat binary coin flips.

## Strategy (bot.mjs, Node 22+, stdlib only)

- Picks, refreshed daily: open tradable YES contracts from predicted.gg
  `/v1/instruments` matched to Polymarket's most-traded markets ending
  after the race (no resolution hold), priced 0.60–0.85 with a tight
  book (spread ≤ 0.05). Prices are Polymarket CLOB mids.
- Entry: favorite not fading over the sampled drift window, 5% of equity
  per contract, max 4 positions, max 4 entries per UTC day, every order
  `asset_class: "prediction"` tagged `mf1.<commit8>.<n>`.
- Exits every 5 minutes: +6% relative target, −10% relative stop,
  36-hour max hold, full flatten 12 hours before race end.
- Day locks: +0.3% equity on the day or −0.3% stops new entries.
- Fill gate: ≥10 window fills required; a guard tops up with tiny $200
  round trips only if strategy fills are short late in the race
  (target 14).

## Files

- `main.ts` — sandbox entrypoint: copies `PREDICTED.json` to `/output`.
- `PREDICTED.json` — signed bind receipt (written by `bind.mjs`).
- `bot.mjs` — live bot. Env: `CT_API_KEY`, `RACE_COMMIT8`.
  `SELFTEST=1` offline checks, `DRY_RUN=1` logs without sending.
- `bind.mjs` — deterministic `mf1:<base32>` nonce, one far-below-touch
  resting BTC-USD limit at $1 (never fills, `out_of_class_fills` stays 0).
- `make-avatar.mjs` / `setup-profile.mjs` — custom avatar, display name
  "Haruka Calm Odds", Genesis Lock verify. Places no orders.
- `watchdog.mjs` — heartbeat/pid check, restarts a silently dead bot.
  State and env (0600) live in `~/.predicted-predictions-week-01/`.

No API keys or secrets are committed anywhere in this repository.
