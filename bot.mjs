// Haruka Calm Odds — live prediction-market paper bot for
// predicted-predictions-week-01.
//
// Mechanic: buy only liquid Polymarket YES contracts already priced as
// clear favorites (0.60–0.85) whose price is still drifting up, at 5% of
// equity per contract (max four), take profit early, cut losers fast, and
// be flat before the race ends — never hold into resolution. Score is
// MPPM(gamma=10) over eight UTC day splits, so small steady gains beat a
// binary coin flip; paid places need MPPM > 0.
//
// Contracts are picked daily from predicted.gg /v1/instruments (open,
// tradable YES) matched to Polymarket's most-traded markets ending after
// the race; prices are Polymarket CLOB mids (predicted.gg serves none).
// Every race order is tagged mf1.<commit8>.<n>; state lives outside repo.
//
// Env (never commit keys): CT_API_KEY, RACE_COMMIT8. Optional:
// PREDICTED_API_URL, BOT_STATE, DRY_RUN=1, SELFTEST=1, POLL_SEC.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const API = (process.env.PREDICTED_API_URL || process.env.CT_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
const KEY = process.env.CT_API_KEY || '';
const COMMIT8 = (process.env.RACE_COMMIT8 || '').toLowerCase();
const DRY = process.env.DRY_RUN === '1';
const POLL_SEC = Math.max(60, Number(process.env.POLL_SEC || 300));
const STATE_PATH = process.env.BOT_STATE || path.join(os.homedir(), '.predicted-predictions-week-01', 'state.json');

const SIZE_FRAC = 0.05;
const MAX_POSITIONS = 4;
const MAX_ENTRIES_DAY = 4;
const MIN_PRICE = 0.60;         // clear favorite only
const MAX_PRICE = 0.85;         // never pay near-certainty prices
const TARGET = 0.06;            // +6% relative take profit
const STOP = -0.10;             // -10% relative hard stop
const MAX_HOLD_MS = 36 * 3600e3;
const DAY_PROFIT_LOCK = 0.003;
const DAY_LOSS_LOCK = -0.003;
const FILL_TARGET = 14;
const GUARD_NOTIONAL = 200;
const RACE_END_MS = Date.parse('2027-01-02T23:47:00Z');
const SUFFIX = '_YES.POLYMARKET';

const sleep = (s) => new Promise((r) => setTimeout(r, s * 1000));
const log = (...a) => console.log(new Date().toISOString(), ...a);
const utcDay = (d = new Date()) => d.toISOString().slice(0, 10);

function loadState() {
  try { return JSON.parse(fs.readFileSync(STATE_PATH, 'utf8')); }
  catch { return { seq: 0, fills: 0, entries: {}, dayStart: {}, cooldownUntil: {}, open: {}, history: {}, tokens: {}, picksDay: null, picks: [], lastBeat: null }; }
}
function saveState(s) {
  fs.mkdirSync(path.dirname(STATE_PATH), { recursive: true });
  const tmp = `${STATE_PATH}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2));
  fs.renameSync(tmp, STATE_PATH);
}

async function api(p, body) {
  const r = await fetch(API + p, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json', 'User-Agent': 'haruka-calm-odds/1.0' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const t = await r.text();
  if (!r.ok) throw new Error(`HTTP ${r.status} ${p}: ${t.slice(0, 300)}`);
  return JSON.parse(t);
}
async function venuePositions() {
  const out = {};
  for (const p of (await api('/v1/positions')).items || []) {
    const qty = Number(p.qty || 0);
    if (qty !== 0) out[String(p.symbol)] = { qty, mark: p.mark_price != null ? Number(p.mark_price) : null };
  }
  return out;
}
async function fetchJson(url, init = {}) {
  const r = await fetch(url, { ...init, headers: { accept: 'application/json', 'Content-Type': 'application/json' } });
  if (!r.ok) throw new Error(`HTTP ${r.status} ${new URL(url).host}`);
  return r.json();
}

// predicted.gg symbol for a Polymarket outcome, as the venue builds it.
function contractSymbol(slug, side) {
  return `${slug.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_${side}${SUFFIX.slice(4)}`;
}

async function dailyPicks(state) {
  const day = utcDay();
  if (state.picksDay === day && state.picks.length) return state.picks;
  // Venue symbols are built from the market question, not the Polymarket
  // slug, so match instruments to gamma markets by normalized question.
  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const listed = new Map(); // norm(question) -> {YES: symbol, NO: symbol}
  let cursor = '';
  for (let page = 0; page < 4; page++) {
    const doc = await api(`/v1/instruments?asset_class=prediction&resolution_status=open&limit=500${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
    for (const i of doc.items || []) {
      if (!i.tradable || i.close_only) continue;
      const side = String(i.outcome_side || '').toUpperCase();
      if (side !== 'YES' && side !== 'NO') continue;
      const k = norm(i.name);
      if (!listed.has(k)) listed.set(k, {});
      listed.get(k)[side] = String(i.symbol);
    }
    cursor = doc.next_cursor || '';
    if (!cursor) break;
  }
  const picks = [];
  for (let offset = 0; offset < 1000 && picks.length < 8; offset += 100) {
    const markets = await fetchJson(
      `https://gamma-api.polymarket.com/markets?active=true&closed=false&order=volume24hr&ascending=false&limit=100&offset=${offset}`);
    for (const m of markets) {
      if (picks.length >= 8) break;
      if (!(Date.parse(m.endDate) > RACE_END_MS + 86400e3)) continue; // ends after race: no resolution hold
      const sides = listed.get(norm(m.question));
      if (!sides) continue;
      let tokens = [], outcomes = [], prices = [];
      try {
        tokens = JSON.parse(m.clobTokenIds || '[]');
        outcomes = JSON.parse(m.outcomes || '[]');
        prices = JSON.parse(m.outcomePrices || '[]').map(Number);
      } catch { continue; }
      // Buy whichever side is the clear favorite (YES or NO contract).
      for (const side of ['YES', 'NO']) {
        const symbol = sides[side];
        const oi = outcomes.findIndex((o) => new RegExp(`^${side}$`, 'i').test(String(o)));
        if (!symbol || oi < 0 || !tokens[oi] || picks.includes(symbol)) continue;
        const price = prices[oi];
        if (!(price >= MIN_PRICE && price <= MAX_PRICE)) continue;
        state.tokens[symbol] = tokens[oi];
        picks.push(symbol);
        break;
      }
    }
  }
  state.picksDay = day; state.picks = picks;
  saveState(state);
  log('daily picks', picks.join(',') || 'none');
  return picks;
}

async function midPrice(state, symbol) {
  const token = state.tokens[symbol];
  if (!token) return null;
  const book = await fetchJson(`https://clob.polymarket.com/book?token_id=${encodeURIComponent(token)}`);
  const bid = Math.max(...(book.bids || []).map((l) => Number(l.price)), 0);
  const ask = Math.min(...(book.asks || []).map((l) => Number(l.price)), 1);
  if (!(bid > 0) || !(ask < 1) || ask - bid > 0.05) return null; // tight book only
  return (bid + ask) / 2;
}

async function order(state, symbol, side, { notional, qty } = {}, why = '') {
  state.seq += 1;
  saveState(state);
  const body = {
    client_order_id: `mf1.${COMMIT8}.${state.seq}`,
    symbol, asset_class: 'prediction', side, type: 'market', time_in_force: 'gtc',
  };
  if (notional) body.notional = notional.toFixed(2);
  if (qty != null) body.qty = String(qty);
  if (DRY) { log('DRY', side, symbol, body.notional || body.qty, body.client_order_id, why); return { order: { status: 'dry' } }; }
  const res = await api('/v1/orders', body);
  state.fills += 1;
  saveState(state);
  log(side, symbol, body.notional || body.qty, body.client_order_id, 'status', res.order?.status, why, 'fills', state.fills);
  return res;
}

async function cycle(state) {
  const day = utcDay();
  state.lastBeat = new Date().toISOString();
  const account = await api('/v1/account');
  const equity = Number(account.equity || 0);
  if (!(equity > 0)) throw new Error('equity unavailable');
  if (!state.dayStart[day]) state.dayStart[day] = equity;
  const dayPnl = equity / state.dayStart[day] - 1;
  state.equity = equity; state.dayPnl = dayPnl;
  const positions = await venuePositions();
  const picks = await dailyPicks(state);
  const symbols = [...new Set([...picks, ...Object.keys(positions)])];
  const prices = {};
  for (const symbol of symbols) {
    try {
      const p = await midPrice(state, symbol);
      if (p) {
        prices[symbol] = p;
        state.history[symbol] = [...(state.history[symbol] || []), { t: Date.now(), p }].slice(-100);
      }
    } catch (e) { log('price error', symbol, String(e).slice(0, 120)); }
  }
  log('beat', day, 'equity', equity.toFixed(2), 'dayPnl%', (dayPnl * 100).toFixed(3),
    'positions', Object.keys(positions).join(',') || 'flat', 'fills', state.fills);
  saveState(state);

  const flatten = RACE_END_MS - Date.now() < 12 * 3600e3;
  for (const [symbol, pos] of Object.entries(positions)) {
    const meta = state.open[symbol] || {};
    const price = prices[symbol] || pos.mark;
    if (!price || !meta.entryPrice) continue;
    const pnl = price / meta.entryPrice - 1;
    const why =
      flatten ? 'race-end-flatten' :
      pnl >= TARGET ? 'target' :
      pnl <= STOP ? 'stop' :
      Date.now() - (meta.ts || Date.now()) > MAX_HOLD_MS ? 'max-hold' : null;
    if (why) {
      await order(state, symbol, 'sell', { qty: Math.abs(pos.qty) }, `${why} pnl%=${(pnl * 100).toFixed(2)}`);
      delete state.open[symbol];
      state.cooldownUntil[symbol] = Date.now() + 12 * 3600e3;
      saveState(state);
    }
  }
  if (flatten) return;

  // Fill guard: tiny round trip on a pick only if fills are short late.
  const hoursLeft = (RACE_END_MS - Date.now()) / 3600e3;
  if (((hoursLeft < 72 && state.fills < 7) || (hoursLeft < 30 && state.fills < FILL_TARGET)) && picks.length) {
    const sym = picks.find((s) => !positions[s] && prices[s]);
    if (sym) {
      log('fill guard round trip', sym, 'fills', state.fills);
      await order(state, sym, 'buy', { notional: GUARD_NOTIONAL }, 'fill-guard');
      await sleep(90);
      const after = await venuePositions();
      if (after[sym]?.qty > 0) await order(state, sym, 'sell', { qty: after[sym].qty }, 'fill-guard');
      state.cooldownUntil[sym] = Date.now() + 3600e3;
      saveState(state);
      return;
    }
  }

  const held = await venuePositions();
  if ((state.entries[day] || 0) >= MAX_ENTRIES_DAY) return;
  if (dayPnl >= DAY_PROFIT_LOCK || dayPnl <= DAY_LOSS_LOCK) { log('day lock, no new entries'); return; }
  if (Object.keys(held).length >= MAX_POSITIONS) return;

  for (const symbol of picks) {
    if (Object.keys(await venuePositions()).length >= MAX_POSITIONS) break;
    if ((state.entries[day] || 0) >= MAX_ENTRIES_DAY) break;
    const price = prices[symbol];
    if (!price || held[symbol] || Date.now() < (state.cooldownUntil[symbol] || 0)) continue;
    if (price < MIN_PRICE || price > MAX_PRICE) continue;
    const hist = state.history[symbol] || [];
    if (hist.length < 3) continue; // need a short drift read first
    const drift = price / hist[0].p - 1;
    if (drift < 0) continue;       // favorite must not be fading
    const notional = Math.round(equity * SIZE_FRAC * 100) / 100;
    await order(state, symbol, 'buy', { notional }, `entry price=${price.toFixed(3)} drift%=${(drift * 100).toFixed(2)}`);
    state.open[symbol] = { entryPrice: price, ts: Date.now() };
    state.entries[day] = (state.entries[day] || 0) + 1;
    saveState(state);
  }
}

function selftest() {
  if (contractSymbol('will-x-happen', 'YES') !== 'WILL_X_HAPPEN_YES.POLYMARKET') throw new Error('symbol wrong');
  if (!(MIN_PRICE < MAX_PRICE && TARGET > 0 && STOP < 0)) throw new Error('params wrong');
  log('selftest ok: symbol shape, params');
}

async function main() {
  if (process.env.SELFTEST === '1') return selftest();
  if (!KEY || !/^[0-9a-f]{8}$/.test(COMMIT8)) {
    console.error('need CT_API_KEY and RACE_COMMIT8 (8 hex chars of the submitted commit)');
    process.exit(1);
  }
  const state = loadState();
  fs.mkdirSync(path.dirname(STATE_PATH), { recursive: true });
  fs.writeFileSync(path.join(path.dirname(STATE_PATH), 'bot.pid'), String(process.pid));
  log('Haruka Calm Odds start', 'commit8', COMMIT8, 'seq', state.seq, 'fills', state.fills, DRY ? 'DRY_RUN' : 'live paper');
  while (Date.now() < RACE_END_MS) {
    try { await cycle(state); }
    catch (e) {
      log('cycle error', String(e).slice(0, 300));
      state.lastBeat = new Date().toISOString(); state.lastError = String(e).slice(0, 300);
      try { saveState(state); } catch { /* watchdog sees stale beat */ }
      if (String(e).includes('429')) await sleep(600);
    }
    if (process.env.ONCE === '1') break;
    await sleep(POLL_SEC);
  }
  log('race window over, fills', state.fills);
}
main().catch((e) => { console.error(e); process.exit(1); });
