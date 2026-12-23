// Summit Week Momentum — live US equities paper bot for
// predicted-stocks-week-01 on predicted.gg. Node 22+, standard library only.
//
// Five NYSE sessions: 2026-12-23, 12-24 (early close 18:00 UTC), 12-28,
// 12-29 and 12-30; regular sessions run 14:30-21:00 UTC. Every race order
// is tagged mf1.<commit8>.<n> with a persisted sequence, so a restart never
// reuses a tag, and only asset_class "stock" orders are ever sent.
//
// Scoring is annualized MPPM(gamma=10) over the five daily splits: variance
// and drawdown are punished far harder than raw return is rewarded, so this
// week bot is deliberately smaller than a one-day sprint bot. Total exposure
// caps at 18% of equity and 6% per symbol, entries tranche a third of the
// gap per cycle, a 1.0% trailing stop cuts a position that rolls over, a
// session profit bank tapers exposure once the day is comfortably green,
// and everything is flattened 12 minutes before each close — no overnight
// gap or earnings risk is carried between sessions. Cash is a position:
// flat or falling trends mostly sit out, while a fills-pacing rule makes
// small real adjustments so the >=10 window-fills gate is cleared with
// margin (cumulative target ~22 fills by the final close) without churn.
//
// predicted.gg serves no quotes; prices and 15-minute history come from the
// public keyless Yahoo chart feed via curl (Node fetch to Yahoo hangs
// through some proxies; plain fetch is the fallback), prefilled with 5 days
// of bars so signals are live from the first cycle of each session.
//
// Env (never commit keys): CT_API_KEY, RACE_COMMIT8, PREDICTED_API_URL,
// DRY_RUN=1, ONCE=1, POLL_INTERVAL_SEC (180), TRADE_SYMBOLS,
// MAX_TOTAL_FRAC (0.18), MAX_SYMBOL_FRAC (0.06), STATE_FILE, LOG_FILE,
// DRY_EQUITY (100000).

import { execFile } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// [date UTC, close UTC] — Dec 24 closes early at 13:00 New York time.
export const SESSIONS = [
  ['2026-12-23', '21:00'],
  ['2026-12-24', '18:00'],
  ['2026-12-28', '21:00'],
  ['2026-12-29', '21:00'],
  ['2026-12-30', '21:00'],
].map(([date, close]) => ({
  date,
  openMs: Date.parse(`${date}T14:30:00Z`),
  closeMs: Date.parse(`${date}T${close}:00Z`),
}));

export function ema(values, period) {
  if (!values.length) return NaN;
  const k = 2 / (period + 1);
  let e = values[0];
  for (let i = 1; i < values.length; i++) e = values[i] * k + e * (1 - k);
  return e;
}

// Signal in [-1,1] from 15-minute closes (oldest first, ~26 bars/session).
export function signalStrength(closes) {
  if (closes.length < 40) return { strength: 0, dailyVol: 0.01, momDay: 0, trend: 0 };
  const last = closes[closes.length - 1];
  const trend = ema(closes.slice(-78), 13) / ema(closes.slice(-130), 39) - 1;
  const momDay = last / closes[closes.length - 27] - 1;
  const mom2h = last / closes[closes.length - 9] - 1;
  const rets = [];
  for (let i = Math.max(1, closes.length - 78); i < closes.length; i++) {
    rets.push(Math.log(closes[i] / closes[i - 1]));
  }
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const sd = Math.sqrt(rets.reduce((a, b) => a + (b - mean) ** 2, 0) / rets.length);
  const dailyVol = sd * Math.sqrt(26);
  const strength =
    0.45 * clamp(trend / 0.004, -1, 1) +
    0.35 * clamp(momDay / 0.01, -1, 1) +
    0.2 * clamp(mom2h / 0.005, -1, 1);
  return { strength, dailyVol, momDay, trend };
}

export function computeTargets(series, opts = {}) {
  const maxTotal = opts.maxTotalFrac ?? 0.18;
  const maxSymbol = opts.maxSymbolFrac ?? 0.06;
  const targets = {};
  const info = {};
  let sum = 0;
  for (const [symbol, closes] of Object.entries(series)) {
    const s = signalStrength(closes);
    info[symbol] = s;
    let frac = 0;
    if (s.strength > 0.15) {
      const volScale = clamp(0.012 / Math.max(s.dailyVol, 0.004), 0.4, 1.1);
      const regime = s.momDay < 0 ? clamp(1 + s.momDay / 0.015, 0.3, 1) : 1;
      frac = maxSymbol * clamp(s.strength, 0, 1) * volScale * regime;
    }
    targets[symbol] = frac;
    sum += frac;
  }
  if (sum > maxTotal) {
    const scale = maxTotal / sum;
    for (const symbol of Object.keys(targets)) targets[symbol] *= scale;
  }
  return { targets, info };
}

async function fetchJson(url, init = {}, timeoutMs = 20000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      ...init,
      signal: ctrl.signal,
      headers: { accept: 'application/json', 'user-agent': 'Mozilla/5.0 summit-week-bot/1.0', ...(init.headers ?? {}) },
    });
    const text = await res.text();
    if (!res.ok) {
      const err = new Error(`HTTP ${res.status} ${url}: ${text.slice(0, 200)}`);
      err.status = res.status;
      err.retryAfter = Number(res.headers.get('retry-after')) || null;
      throw err;
    }
    return JSON.parse(text);
  } finally {
    clearTimeout(timer);
  }
}

function curlJson(url) {
  return new Promise((resolvePromise, reject) => {
    execFile('curl', ['-sS', '-m', '25', '-A', 'Mozilla/5.0', url], { maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      if (err) return reject(err);
      try { resolvePromise(JSON.parse(stdout)); } catch (e) { reject(e); }
    });
  });
}

export async function fetchSeries(symbol) {
  let lastErr = null;
  for (const host of ['query1.finance.yahoo.com', 'query2.finance.yahoo.com']) {
    try {
      const url = `https://${host}/v8/finance/chart/${encodeURIComponent(symbol)}?interval=15m&range=5d&includePrePost=false`;
      const doc = await curlJson(url).catch(() => fetchJson(url, {}, 25000));
      const result = doc?.chart?.result?.[0];
      const closes = (result?.indicators?.quote?.[0]?.close ?? []).filter((x) => x > 0);
      const price = Number(result?.meta?.regularMarketPrice) || closes[closes.length - 1];
      if (closes.length >= 40 && price > 0) return { closes, price, source: host };
      throw new Error(`${host} returned ${closes.length} closes for ${symbol}`);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr ?? new Error(`no price feed for ${symbol}`);
}

function loadState(path) {
  if (existsSync(path)) {
    try {
      return JSON.parse(readFileSync(path, 'utf8'));
    } catch {
      renameSync(path, `${path}.corrupt-${Date.now()}`);
    }
  }
  return { seq: 0, fillsAssumed: 0, peakEquity: null, entry: {}, dry: null, pauseUntil: 0, sessionStart: {} };
}

function saveState(path, state) {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  renameSync(tmp, path);
}

async function main() {
  const dry = process.env.DRY_RUN === '1';
  const once = process.env.ONCE === '1';
  const baseUrl = (process.env.PREDICTED_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
  const apiKey = process.env.CT_API_KEY?.trim() || '';
  const commit8 = (process.env.RACE_COMMIT8 || '').toLowerCase();
  if (!/^[0-9a-f]{8}$/.test(commit8)) throw new Error('RACE_COMMIT8 must be 8 hex chars of the submitted commit');
  if (!dry && !apiKey) throw new Error('CT_API_KEY required (or DRY_RUN=1)');
  const symbols = (process.env.TRADE_SYMBOLS || 'SPY,QQQ,AAPL,NVDA,MSFT').split(',').map((s) => s.trim()).filter(Boolean);
  const pollSec = Math.max(30, Number(process.env.POLL_INTERVAL_SEC || 180));
  const stateFile = process.env.STATE_FILE || (dry ? './bot-state-dry.json' : './bot-state.json');
  const logFile = process.env.LOG_FILE || '';
  const state = loadState(stateFile);
  state.sessionStart ??= {};
  const log = (event, fields = {}) => {
    const line = JSON.stringify({ t: new Date().toISOString(), event, ...fields });
    console.log(line);
    if (logFile) appendFileSync(logFile, `${line}\n`);
  };
  log('start', { dry, commit8, symbols, seq: state.seq, fillsAssumed: state.fillsAssumed });

  const api = (path, init = {}) =>
    fetchJson(`${baseUrl}${path}`, {
      ...init,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
    });

  async function placeOrder(order) {
    state.seq += 1;
    const clientOrderId = `mf1.${commit8}.${state.seq}`;
    saveState(stateFile, state); // persist seq BEFORE sending: never reuse a tag
    const body = { client_order_id: clientOrderId, asset_class: 'stock', type: 'market', time_in_force: 'day', ...order };
    if (dry) {
      state.fillsAssumed += 1;
      saveState(stateFile, state);
      log('dry_order', { clientOrderId, ...order });
      return { status: 'filled' };
    }
    const accepted = await api('/v1/orders', { method: 'POST', body: JSON.stringify(body) });
    const status = accepted.order?.status ?? 'accepted';
    if (status !== 'rejected') state.fillsAssumed += 1;
    saveState(stateFile, state);
    log('order', { clientOrderId, ...order, status, orderId: accepted.receipt?.order_id ?? accepted.order?.id ?? null });
    return accepted.order ?? { status };
  }

  async function cycle(session, sessionIndex) {
    const now = Date.now();
    const minsToClose = (session.closeMs - now) / 60000;
    const series = {};
    const prices = {};
    for (const symbol of symbols) {
      const s = await fetchSeries(symbol);
      series[symbol] = s.closes;
      prices[symbol] = s.price;
    }
    let equity;
    const positions = {};
    if (dry) {
      if (!state.dry) state.dry = { cash: Number(process.env.DRY_EQUITY || 100000), qty: {} };
      equity = state.dry.cash + symbols.reduce((a, s) => a + (state.dry.qty[s] || 0) * prices[s], 0);
      for (const s of symbols) positions[s] = state.dry.qty[s] || 0;
    } else {
      const [account, posList] = await Promise.all([api('/v1/account'), api('/v1/positions')]);
      equity = Number(account.equity ?? account.cash ?? 0);
      for (const p of posList.items ?? []) positions[String(p.symbol)] = Number(p.qty ?? 0);
    }
    if (!(equity > 0)) throw new Error('equity unavailable');
    state.peakEquity = Math.max(state.peakEquity ?? equity, equity);
    const drawdown = equity / state.peakEquity - 1;
    if (!state.sessionStart[session.date]) state.sessionStart[session.date] = equity;
    const sessionRet = equity / state.sessionStart[session.date] - 1;

    const flatten = minsToClose <= 12;
    // Taper into the close, bank a green day, and stop opening risk when the
    // week drawdown is already meaningful for gamma=10.
    let taper = flatten ? 0 : minsToClose < 60 ? 0.4 : minsToClose < 120 ? 0.7 : 1;
    if (sessionRet > 0.0035) taper *= 0.3;
    if (drawdown < -0.008) taper = 0;
    const { targets, info } = computeTargets(series, {
      maxTotalFrac: Number(process.env.MAX_TOTAL_FRAC || 0.18),
      maxSymbolFrac: Number(process.env.MAX_SYMBOL_FRAC || 0.06),
    });
    log('cycle', {
      session: session.date, equity: Math.round(equity), drawdown: +drawdown.toFixed(4),
      sessionRet: +sessionRet.toFixed(4), minsToClose: Math.round(minsToClose),
      fillsAssumed: state.fillsAssumed,
      signals: Object.fromEntries(symbols.map((s) => [s, +info[s].strength.toFixed(2)])),
      targets: Object.fromEntries(symbols.map((s) => [s, +(targets[s] * taper).toFixed(3)])),
      prices,
    });

    // Fills pacing: cumulative ~5/9/13/17/22 fills by each session close.
    const sessionFrac = clamp((now - session.openMs) / (session.closeMs - session.openMs), 0, 1);
    const fillsWanted = Math.floor((5 + sessionIndex * 4.25) * (sessionIndex === 0 ? sessionFrac : 1) +
      (sessionIndex === 0 ? 0 : 4.25 * sessionFrac));
    let pacingDone = false;

    for (const symbol of symbols) {
      const price = prices[symbol];
      const qty = positions[symbol] || 0;
      const current = qty * price;
      if (qty > 0) {
        const e = state.entry[symbol] ?? { peak: price };
        e.peak = Math.max(e.peak, price);
        state.entry[symbol] = e;
        if (!flatten && price < e.peak * 0.99) {
          await sellAll(symbol, qty, 'trailing_stop');
          continue;
        }
      }
      const target = flatten ? 0 : targets[symbol] * taper * equity;
      let delta = target - current;
      if (delta > 0 && !flatten) delta = Math.max(delta / 3, Math.min(delta, 1200));
      if (Math.abs(delta) < 400 && !(flatten && qty > 0)) {
        if (!pacingDone && state.fillsAssumed < fillsWanted && minsToClose > 30) {
          if (qty * price > 2000) { await sellNotional(symbol, qty, price, 900, 'pacing_trim'); pacingDone = true; }
          else if (info[symbol].strength > -0.2 && taper > 0) { await buy(symbol, 900, 'pacing_probe'); pacingDone = true; }
        }
        continue;
      }
      if (delta > 0) await buy(symbol, delta, 'toward_target');
      else await sellNotional(symbol, qty, price, Math.min(-delta, current), flatten ? 'flatten' : 'trim');
    }
    saveState(stateFile, state);

    async function buy(symbol, notional, why) {
      const amt = Math.round(notional * 100) / 100;
      if (amt < 100) return;
      if (dry) { state.dry.cash -= amt; state.dry.qty[symbol] = (state.dry.qty[symbol] || 0) + amt / prices[symbol]; }
      state.entry[symbol] = state.entry[symbol] ?? { peak: prices[symbol] };
      log('intent', { symbol, side: 'buy', notional: amt, why });
      await placeOrder({ symbol, side: 'buy', notional: amt.toFixed(2) });
    }
    async function sellNotional(symbol, qty, price, notional, why) {
      const sellQty = Math.min(qty, notional / price);
      if (!(sellQty > 0)) return;
      if (dry) { state.dry.cash += sellQty * price; state.dry.qty[symbol] = qty - sellQty; }
      log('intent', { symbol, side: 'sell', qty: +sellQty.toFixed(6), why });
      await placeOrder({ symbol, side: 'sell', qty: sellQty.toFixed(6) });
      if (sellQty >= qty * 0.999) delete state.entry[symbol];
    }
    async function sellAll(symbol, qty, why) {
      await sellNotional(symbol, qty, prices[symbol], qty * prices[symbol], why);
    }
  }

  while (true) {
    const now = Date.now();
    const idx = SESSIONS.findIndex((s) => now <= s.closeMs + 10 * 60000);
    if (idx === -1) {
      log('week_over', { fillsAssumed: state.fillsAssumed });
      break;
    }
    const session = SESSIONS[idx];
    if (!dry && now < session.openMs) {
      log('waiting_for_session', { session: session.date, opensInMin: Math.round((session.openMs - now) / 60000) });
      await sleep(Math.min(600000, Math.max(30000, session.openMs - now)));
      continue;
    }
    if (once && dry && now < session.openMs) {
      // Dry-run outside market hours still exercises signals/targets once.
      try { await cycle(session, idx); } catch (err) { log('cycle_error', { message: err.message }); }
      break;
    }
    try {
      if (now >= state.pauseUntil) await cycle(session, idx);
    } catch (err) {
      log('cycle_error', { message: err.message, status: err.status ?? null });
      if (err.status === 429) state.pauseUntil = Date.now() + (err.retryAfter ? err.retryAfter * 1000 : 120000);
      saveState(stateFile, state);
    }
    if (once) break;
    await sleep(pollSec * 1000);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
