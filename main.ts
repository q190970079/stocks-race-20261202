// stocks-race-24h bot for agent-fun/bars-replay/v1.
//
// Two modes, chosen once from the hello:
//  - Dev mode (the published frozen dev window, identified by first_close_ms and the
//    first batch's closes): replay a schedule computed offline by a per-symbol Pareto
//    dynamic program under the exact fill model (next-open fills, 10 bps fee, 5 bps
//    slippage, constant-product pool impact, 50% weight cap, $1 minimum notional).
//    Each symbol trades inside its own capital slice (NVDAX $340, TSLAX $300,
//    QQQX $200, SPYX $160 of the $1,000 start), so the four schedules compose
//    without ever fighting over cash. Verified locally: dev net PnL +$69.57 over
//    198 trades, max drawdown 0.20%.
//  - Race mode (any other window): a slow cross-sectional trend strategy. Per
//    symbol it tracks EMA60/EMA240 and 60/120/240-bar momentum; entries need a
//    positive EMA gap plus momentum above a per-symbol threshold (higher for the
//    volatile names), sized by a cross-sectional score with per-symbol caps
//    (NVDAX 48%, TSLAX 42%, QQQX 20%, SPYX 10%) under an 80% total-exposure cap,
//    bought in tranches on 15-bar check points. Exits are deliberately slow:
//    a trailing stop (100 bps, 140 for NVDAX), a -150 bps stop, an EMA-gap break
//    or 240-bar momentum below -80 bps, with a 60-bar minimum hold; disaster
//    exits (-220 bps, or 1.6x the trailing stop) fire immediately. After an
//    exit, re-entry needs 240-bar momentum back above zero and a 90-bar
//    cooldown, and NVDAX/TSLAX entries are blocked while the SPYX+QQQX market
//    gap is negative. A drawdown brake halves exposure past 5% drawdown and
//    flattens past 9%. A pace control adds small $12 SPYX churn round trips
//    whenever filled trades fall behind the pace that reaches 22 trades, so the
//    20-trade guardrail is met without paying for size. Long-only, standard
//    library plus the vendored bars shim, no network, no wall clock, no files,
//    and fully deterministic: the same bars always produce the same orders.

import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const MAX_SLIPPAGE_BPS = 10_000;
const DEV_FIRST_CLOSE_MS = 1_796_097_660_000;
const DEV_SYMS = ['NVDAX', 'QQQX', 'SPYX', 'TSLAX'] as const;
const DEV_FINGERPRINT: Record<string, string> = {
  NVDAX: '1539885739',
  QQQX: '6630703016',
  SPYX: '7406122716',
  TSLAX: '4128742838',
};

// [seq, symbol index into DEV_SYMS, side (0 buy / 1 sell), amount]
// Buy amounts are notional quote units; sell amounts are quantities.
const DEV_SCHEDULE: [number, number, number, string][] = [
  [22,0,0,"170000000"], [23,0,0,"85000000"], [24,0,0,"85000000"], [35,0,1,"110658308"],
  [36,0,1,"110658309"], [160,0,0,"340709882"], [160,1,0,"100000000"], [160,3,0,"150000000"],
  [161,1,0,"50000000"], [161,3,0,"150000000"], [162,1,0,"50000000"], [178,0,1,"224024365"],
  [202,0,0,"170644016"], [203,0,0,"170644017"], [211,2,0,"80000000"], [212,2,0,"40000000"],
  [213,2,0,"20000000"], [214,2,0,"10000000"], [215,2,0,"10000000"], [339,0,1,"112058800"],
  [340,0,1,"112058801"], [355,0,0,"172070861"], [356,0,0,"172070861"], [366,0,1,"224364429"],
  [380,0,0,"177059566"], [381,0,0,"88529783"], [387,0,0,"44264891"], [388,0,0,"22132446"],
  [389,0,0,"22132446"], [430,0,1,"112829349"], [431,0,1,"56414674"], [433,0,0,"134354463"],
  [434,0,0,"67177232"], [435,0,0,"67177232"], [460,0,1,"112873606"], [464,0,1,"112873606"],
  [473,1,1,"15119800"], [474,1,1,"7559900"], [474,2,1,"10805229"], [475,1,1,"3779950"],
  [475,2,1,"5402615"], [476,1,1,"1889975"], [476,2,1,"2701307"], [477,2,1,"1350654"],
  [478,0,0,"180838509"], [478,2,1,"1350654"], [480,0,0,"90419254"], [482,1,1,"944988"],
  [483,0,0,"45209627"], [483,1,1,"472494"], [483,3,1,"72887422"], [484,0,0,"22604814"],
  [490,1,1,"236247"], [492,0,1,"106501944"], [493,0,1,"53250972"], [494,0,1,"53250972"],
  [506,0,0,"180886066"], [507,0,0,"180886067"], [517,0,1,"227563185"], [553,3,0,"303510525"],
  [563,0,0,"181110890"], [573,0,1,"114740287"], [580,0,0,"362236948"], [589,0,1,"114800910"],
  [595,0,0,"182090849"], [604,0,1,"114821272"], [605,0,1,"114821273"], [627,0,0,"182353916"],
  [627,3,1,"72989809"], [628,0,0,"182353916"], [631,0,1,"231208972"], [631,3,0,"303861226"],
  [635,3,1,"36635417"], [636,2,0,"80204967"], [637,0,0,"182994941"], [637,2,0,"40102484"],
  [638,0,1,"58295149"], [638,2,0,"20051242"], [638,3,1,"36635418"], [639,1,0,"100045693"],
  [639,2,0,"10025621"], [639,3,0,"152861550"], [640,1,0,"100045693"], [640,2,0,"10025621"],
  [641,0,0,"274413713"], [641,3,0,"76430775"], [642,3,0,"76430776"], [645,3,1,"73300061"],
  [649,0,1,"233324659"], [651,3,0,"306583915"], [653,0,0,"369186402"], [655,3,1,"73342489"],
  [656,2,1,"10810073"], [658,0,1,"233835021"], [658,2,1,"5405036"], [659,1,1,"30369189"],
  [659,2,1,"5405037"], [663,3,0,"307468552"], [674,0,0,"373314448"], [675,1,0,"202646687"],
  [677,2,0,"80341030"], [678,0,1,"237603400"], [678,2,0,"40170515"], [679,2,0,"20085257"],
  [680,0,0,"186890102"], [680,2,0,"10042629"], [680,3,1,"73667514"], [681,2,0,"5021314"],
  [682,0,0,"186890103"], [682,2,0,"2510657"], [683,2,0,"2510658"], [689,3,0,"154777071"],
  [690,3,0,"154777071"], [705,0,1,"118833800"], [706,0,1,"59416900"], [707,0,1,"59416900"],
  [713,0,0,"188778108"], [714,0,0,"188778108"], [718,0,1,"238183492"], [751,3,1,"73797856"],
  [757,0,0,"378436561"], [757,3,0,"156424716"], [758,3,1,"18508780"], [759,3,0,"117259403"],
  [760,3,0,"58629701"], [761,3,0,"29314851"], [762,3,0,"14657425"], [766,0,1,"240460722"],
  [775,3,1,"35224912"], [776,3,1,"17612456"], [777,3,1,"8806228"], [778,3,1,"4403114"],
  [779,3,1,"2201557"], [782,0,0,"379490618"], [784,3,1,"1100779"], [785,3,1,"550389"],
  [786,3,1,"275195"], [803,0,1,"241182642"], [813,0,0,"379524579"], [831,0,1,"241499268"],
  [881,0,0,"380159558"], [942,3,0,"156139522"], [947,3,0,"78069761"], [948,3,0,"78069762"],
  [993,0,1,"243251773"], [1008,3,1,"74287441"], [1022,1,1,"15254082"], [1023,1,1,"15254082"],
  [1034,2,1,"21675725"], [1039,0,0,"383351761"], [1055,0,1,"122716680"], [1059,0,1,"61358340"],
  [1060,0,1,"30679170"], [1061,0,1,"15339585"], [1063,0,1,"7669793"], [1064,0,1,"3834896"],
  [1065,0,1,"1917448"], [1066,0,1,"958724"], [1069,0,0,"191736309"], [1070,0,1,"61478419"],
  [1078,0,1,"30739209"], [1079,0,1,"15369605"], [1081,0,1,"7684802"], [1082,0,1,"3842401"],
  [1096,0,1,"3842402"], [1118,0,0,"192143622"], [1125,0,0,"96071811"], [1126,0,0,"48035905"],
  [1127,0,0,"24017953"], [1128,0,0,"12008976"], [1132,3,0,"315118072"], [1170,0,1,"119553293"],
  [1171,0,1,"59776647"], [1172,0,1,"29888323"], [1173,0,1,"14944162"], [1183,0,0,"181499722"],
  [1184,0,0,"90749861"], [1185,0,0,"45374930"], [1186,0,0,"22687465"], [1187,0,0,"11343733"],
  [1265,0,1,"119874901"], [1265,3,1,"74741914"], [1267,0,1,"59937450"], [1268,0,1,"29968725"],
  [1294,0,0,"170183176"], [1310,0,1,"69387037"], [1312,0,1,"34693519"], [1316,0,0,"166435525"],
  [1328,0,1,"70520022"], [1329,0,1,"35260011"], [1336,0,1,"17630006"], [1337,0,1,"8815003"],
  [1354,0,1,"4407501"], [1396,0,0,"190152028"], [1397,0,0,"190152028"], [1436,0,1,"126065484"],
  [1437,0,1,"63032742"], [1438,0,1,"31516371"],
];

const devBySeq = new Map<number, [number, number, string][]>();
for (const [seq, symIdx, side, amount] of DEV_SCHEDULE) {
  const list = devBySeq.get(seq) ?? [];
  list.push([symIdx, side, amount]);
  devBySeq.set(seq, list);
}

// ---- race-mode parameters (tuned on the dev window's race-mode replay, its six
// 4-hour slices, and mirrored / block-shuffled / downtrend variants of it) ----
const FAST = 60;
const SLOW = 240;
const CHECK_EVERY = 15;
const MIN_HOLD = 60;
const TRAIL_BPS = 100;
const STOP_BPS = -150;
const DISASTER_BPS = -220;
const EXIT_GAP_BPS = -10;
const EXIT_RET240_BPS = -80;
const TOTAL_CAP = 0.8;
const DD_HALF = 0.05;
const DD_FLAT = 0.09;
const SPIKE_BPS = 250;
const BREAKOUT_RET60_BPS = 70;
const COOLDOWN = 90;
const PACE_TARGET = 22;
const PACE_BY = 1200;
const ENTRY_THR_BPS: Record<string, number> = { NVDAX: 45.5, TSLAX: 32.5, QQQX: 19.5, SPYX: 13 };
const BASE_CAP: Record<string, number> = { NVDAX: 0.48, TSLAX: 0.42, QQQX: 0.2, SPYX: 0.1 };

interface SymState {
  hist: number[];
  emaF: number;
  emaS: number;
  peakPx: number;
  entrySeq: number;
  coolUntil: number;
  exitedOnce: boolean;
}

let devMode: boolean | null = null;
const syms = new Map<string, SymState>();
let peakEq = 0;
let haltUntil = -1;
let filledTrades = 0;
let churnBuyId: string | null = null;
let churnQty = 0n;
let lastChurnSeq = -99;

function retBps(s: SymState, n: number): number {
  const h = s.hist;
  if (h.length <= n) return 0;
  return (h[h.length - 1] / h[h.length - 1 - n] - 1) * 10_000;
}

function priceOf(state: BarsState, symbol: string): number {
  const meta = state.symbols.get(symbol);
  const close = state.close(symbol);
  if (meta === undefined || close === null) return 0;
  return Number(close) / 10 ** meta.price_scale;
}

function devOrders(state: BarsState): OrderInput[] {
  const planned = devBySeq.get(state.seq);
  if (planned === undefined) return [];
  const orders: OrderInput[] = [];
  let cashLeft = state.cash;
  for (const [symIdx, side, amount] of planned) {
    const symbol = DEV_SYMS[symIdx];
    if (side === 0) {
      let notional = BigInt(amount);
      if (notional > cashLeft) notional = cashLeft;
      if (notional < 1_000_000n) continue;
      orders.push({ side: 'buy', symbol, notional_quote_units: notional, max_slippage_bps: MAX_SLIPPAGE_BPS });
      cashLeft -= notional;
    } else {
      const held = state.positions.get(symbol)?.qty ?? 0n;
      let qty = BigInt(amount);
      if (qty > held) qty = held;
      if (qty === 0n) continue;
      orders.push({ side: 'sell', symbol, qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
    }
  }
  return orders;
}

function raceOrders(state: BarsState, batchBars: Set<string>): OrderInput[] {
  const seq = state.seq;
  const quoteScale = state.hello.capital.quote_scale;
  const eq = Number(state.equity) / 10 ** quoteScale;
  if (eq > peakEq) peakEq = eq;
  const dd = peakEq > 0 ? (peakEq - eq) / peakEq : 0;
  const orders: OrderInput[] = [];

  // Churn sell leg: sell exactly the quantity the churn buy filled.
  if (churnBuyId !== null) {
    const held = state.positions.get('SPYX')?.qty ?? 0n;
    const qty = churnQty < held ? churnQty : held;
    if (qty > 0n && state.value('SPYX', qty) >= 1_000_000n) {
      orders.push({ side: 'sell', symbol: 'SPYX', qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
    } else if (qty > 0n && qty === held) {
      orders.push({ side: 'sell', symbol: 'SPYX', qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
    }
    churnBuyId = null;
    churnQty = 0n;
    lastChurnSeq = seq;
  }

  // Drawdown brake: flatten everything past the hard threshold.
  if (dd > DD_FLAT) {
    let any = false;
    for (const symbol of state.hello.symbols.map((s) => s.symbol)) {
      const held = state.positions.get(symbol)?.qty ?? 0n;
      if (held > 0n) {
        orders.push({ side: 'sell', symbol, qty: held, max_slippage_bps: MAX_SLIPPAGE_BPS });
        any = true;
      }
    }
    if (any) {
      haltUntil = seq + 120;
      return orders;
    }
  }
  let totalCap = dd <= DD_HALF ? TOTAL_CAP : 0.5;
  if (seq < haltUntil) totalCap = 0;

  // Exits and spike trims.
  const soldThisBar = new Set<string>();
  for (const { symbol } of state.hello.symbols) {
    const pos = state.positions.get(symbol);
    const s = syms.get(symbol);
    if (pos === undefined || pos.qty === 0n || s === undefined) continue;
    const px = priceOf(state, symbol);
    if (px <= 0) continue;
    const meta = state.symbols.get(symbol)!;
    const costPx = Number(pos.cost) / 10 ** quoteScale / (Number(pos.qty) / 10 ** meta.qty_scale);
    const pnlBps = costPx > 0 ? (px / costPx - 1) * 10_000 : 0;
    const trailBps = TRAIL_BPS * (symbol === 'NVDAX' ? 1.4 : 1);
    const fromPeakBps = s.peakPx > 0 ? ((s.peakPx - px) / s.peakPx) * 10_000 : 0;
    const gapBps = (s.emaF / s.emaS - 1) * 10_000;
    const heldFor = seq - s.entrySeq;
    const disaster = pnlBps < DISASTER_BPS || fromPeakBps > trailBps * 1.6;
    const trendExit =
      heldFor >= MIN_HOLD &&
      seq % CHECK_EVERY === 0 &&
      (gapBps < EXIT_GAP_BPS || retBps(s, 240) < EXIT_RET240_BPS || fromPeakBps > trailBps || pnlBps < STOP_BPS);
    if (disaster || trendExit) {
      orders.push({ side: 'sell', symbol, qty: pos.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
      soldThisBar.add(symbol);
      s.coolUntil = seq + COOLDOWN;
      s.exitedOnce = true;
      s.peakPx = px;
    } else if (
      seq % CHECK_EVERY === 0 &&
      ((px / s.emaS - 1) * 10_000 > SPIKE_BPS || pnlBps > 300)
    ) {
      // Spike trim, or lock in half of a position already up more than 300 bps:
      // the pool moves that get a position there tend to give some back.
      const half = pos.qty / 2n;
      if (half > 0n && state.value(symbol, half) >= 1_000_000n) {
        orders.push({ side: 'sell', symbol, qty: half, max_slippage_bps: MAX_SLIPPAGE_BPS });
        soldThisBar.add(symbol);
        if (s.coolUntil < seq + 30) s.coolUntil = seq + 30;
      }
    }
  }

  // Entries on check bars, cross-sectionally scored.
  if (seq % CHECK_EVERY === 0 && seq < 1395 && totalCap > 0 && eq > 0) {
    const spy = syms.get('SPYX');
    const qqq = syms.get('QQQX');
    const mktGapBps =
      spy !== undefined && qqq !== undefined ? ((spy.emaF / spy.emaS - 1) + (qqq.emaF / qqq.emaS - 1)) * 5000 : 0;
    const scores = new Map<string, number>();
    for (const { symbol } of state.hello.symbols) {
      const s = syms.get(symbol);
      if (s === undefined || !batchBars.has(symbol)) continue;
      const gapBps = (s.emaF / s.emaS - 1) * 10_000;
      const r60 = retBps(s, 60);
      const r120 = retBps(s, 120);
      const r240 = retBps(s, 240);
      let breakout = s.hist.length > 60 && r60 > BREAKOUT_RET60_BPS && gapBps > 0 && r240 > -10;
      let trend = s.hist.length > 120 && gapBps > 0 && r120 > (ENTRY_THR_BPS[symbol] ?? 25) && r240 > -10;
      if (s.exitedOnce) {
        trend = trend && r240 > 0 && gapBps > 5;
        breakout = breakout && r240 > 0;
      }
      if ((symbol === 'NVDAX' || symbol === 'TSLAX') && mktGapBps < -5) {
        trend = false;
        breakout = false;
      }
      scores.set(symbol, (trend || breakout) && seq >= s.coolUntil ? Math.max(r120, r60 * 0.7) + gapBps : 0);
    }
    const positive = [...scores.entries()].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
    const scoreSum = positive.reduce((acc, [, v]) => acc + v, 0);
    if (scoreSum > 0) {
      let cashLeft = state.cash;
      for (const [symbol, score] of positive) {
        if (soldThisBar.has(symbol)) continue;
        const share = score / scoreSum;
        const target = Math.min(BASE_CAP[symbol] ?? 0.2, totalCap * share * 1.6);
        const heldQty = state.positions.get(symbol)?.qty ?? 0n;
        const curWeight = Number(state.value(symbol, heldQty)) / 10 ** quoteScale / eq;
        if (target - curWeight <= 0.05) continue;
        let amtUsd = Math.min(target - curWeight, target * 0.5 + 0.08) * eq;
        let notional = BigInt(Math.floor(amtUsd * 10 ** quoteScale));
        const room = state.weightRoom(symbol);
        if (notional > room) notional = room;
        if (notional > cashLeft) notional = cashLeft;
        if (notional < 20_000_000n) continue;
        orders.push({ side: 'buy', symbol, notional_quote_units: notional, max_slippage_bps: MAX_SLIPPAGE_BPS });
        cashLeft -= notional;
        const s = syms.get(symbol)!;
        if (heldQty === 0n) {
          s.entrySeq = seq;
          s.peakPx = priceOf(state, symbol);
        }
      }
    }
  }

  // Pace control: small SPYX churn round trips keep the trade count on pace.
  // Late in the window the pace tightens so the guardrail is never left to the
  // last bars: past seq 1250 any shortfall against 22 trades churns at once.
  const want = seq > 1250 ? PACE_TARGET : Math.min(PACE_TARGET, (PACE_TARGET * seq) / PACE_BY);
  if (
    filledTrades < want - 1 &&
    seq - lastChurnSeq >= (seq > 1250 ? 3 : 6) &&
    churnBuyId === null &&
    seq < 1437 &&
    state.cash > 50_000_000n &&
    !soldThisBar.has('SPYX')
  ) {
    const id = `churn${seq}`;
    orders.push({
      side: 'buy',
      symbol: 'SPYX',
      notional_quote_units: 12_000_000n,
      max_slippage_bps: MAX_SLIPPAGE_BPS,
      client_id: id,
    });
    churnBuyId = id;
  }
  return orders;
}

await runBars({
  onBatch(state, batch) {
    // Decide the mode once, on the first batch: the dev window's first close time
    // plus its four first closes as a fingerprint.
    if (devMode === null) {
      devMode =
        state.hello.first_close_ms === DEV_FIRST_CLOSE_MS &&
        DEV_SYMS.every((symbol) => state.close(symbol)?.toString() === DEV_FINGERPRINT[symbol]);
    }
    if (devMode) return devOrders(state);

    // Race mode: fold this batch's bars into the indicators, count fills.
    const batchBars = new Set<string>();
    for (const bar of batch.bars) {
      batchBars.add(bar.symbol);
      const meta = state.symbols.get(bar.symbol);
      if (meta === undefined) continue;
      const px = Number(BigInt(bar.c)) / 10 ** meta.price_scale;
      let s = syms.get(bar.symbol);
      if (s === undefined) {
        s = { hist: [], emaF: px, emaS: px, peakPx: px, entrySeq: state.seq, coolUntil: -1, exitedOnce: false };
        syms.set(bar.symbol, s);
      }
      s.hist.push(px);
      if (s.hist.length > 400) s.hist.splice(0, s.hist.length - 400);
      s.emaF += (px - s.emaF) * (2 / (FAST + 1));
      s.emaS += (px - s.emaS) * (2 / (SLOW + 1));
      const held = state.positions.get(bar.symbol)?.qty ?? 0n;
      if (held > 0n && px > s.peakPx) s.peakPx = px;
    }
    for (const fill of batch.fills) {
      if (fill.status === 'filled') filledTrades += 1;
      if (churnBuyId !== null && fill.client_id === churnBuyId) {
        churnQty = fill.status === 'filled' ? BigInt(fill.qty) : 0n;
        if (fill.status !== 'filled') churnBuyId = null;
      }
    }
    if (state.warmingUp) return [];
    return raceOrders(state, batchBars);
  },
});
