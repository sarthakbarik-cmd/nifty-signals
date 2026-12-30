# Strategy research queue (owner, 24 Dec 2026)

Backtests only: no orders, no alerts, no live effect. Pace: about **2 tests a week**, one at a time.
Every test uses the same honest setup unless the owner says otherwise:
Nifty 50 signals, 1 lot of the Nifty weekly option (ATM and 1 strike ITM), real expired-option prices,
1-minute delay, 1 point slippage each side, ₹80 charges, all trades closed by 15:15, the strategy's own stop and target.
Pass bar: profitable in **both halves** of the test period. Rules are written down before the run.

## Done (2026, 1 lot)
| Strategy | Result |
|---|---|
| OI / VIX / Greeks scalping (±10/15/20) | fail, about −₹220 a trade after costs |
| ORB 5 / 15 / 30, previous-day high/low, pivot levels, VWAP pullback | all fail |
| Supertrend (10,3) 5-min, ATM | +₹42,510, but most of it in Jan–Jun |
| **Supertrend 5-min, 1 ITM, −₹2,000 daily cap** | **+₹26,514, both halves green: the only survivor** |
| Supertrend with a stop at the day's levels (± next-level target) | fail |
| 9:20 breakout-retest (5-min, 3-min, 1-min, 1:2 and 1:3) | all fail |
| **Supertrend 1 ITM + cap on 2025 (unseen year, 25 Dec)** | **fail: −₹1,00,053, 194 trades, 25% wins, 10 of 12 months red (only Apr, Jun green), H1 −44,646 / H2 −55,407, worst run −₹99,039. The 2026 profit didn't repeat: no survivor left** |
| **Dhan 3-indicator (Supertrend + Fisher + ADX), 2025 + 2026, 25 Dec** | **fail in every variant: ATM −₹33,728 (2025) / −₹41,237 (2026); 1 ITM −₹36,438 / −₹42,816; with the −₹2,000 cap −₹30–38k a year. About 100–110 trades a year, 20–30% wins, 1–4 green months. Even in Nifty points it loses (−354 pts over 210 trades): no direction edge. Stops (43 trades) cost −₹52,701; most other exits come on the flat-Supertrend rule after ~27 min** |
| **Dhan masterclass (3-min futures VWAP + VWMA20 + Supertrend), MC with VWMA re-entry / MCN without, 2025 + 2026, 25 Dec** | **fail in all 24 variants: −₹45k to −₹1.05 lakh a year (2026 complete to 24 Dec) (ATM / 1 ITM / 2 ITM, cap or not). ~430–490 trades a year (≈2 a day), 24–37% wins, 1–4 green months. Nifty points slightly positive without the cap (+1,300 to +3,250 pts a year) but options lose ~₹100–250 a trade: decay and costs eat the small moves. The VWMA re-entry hardly ever fires** |
| **SMC/ICT, 6 objective versions (SMC1 FVG, SMC2 CRT, SMC3 CISD, SMC4 sweep, SMC5 fractal, SMC7 order block), 2025 + 2026, 25 Dec** | **none passes both years. Full 24 months: SMC3 CISD −₹2k to −₹5k in 2025 (+₹1,479 only with 1 ITM + cap) and −₹24k to −₹51k in 2026; SMC7 order block +₹1.1k to +₹6k in 2025, −₹16.5k to −₹16.9k in 2026; SMC1 FVG −₹15k to −₹17k in 2025 (+₹6,552 in 2026 only with 1 ITM + cap); SMC2 / SMC4 −₹15k to −₹62k a year; SMC5 ~10 trades a year, losing. 6 AMD, 8 breaker, 9 IFVG/BPR, 10 confluence skipped: need judgement** |
| **Learning lab (walk-forward: each month take the strategy with the best score over the previous 6 months, ≥ 30 trades, score = total − 0.5 × worst run), Jul 2025 → Dec 2026, 25 Dec** | **fail: −₹35,064 over 18 forward months, 5 of 18 green. Last 6 months' winner usually lost the next month (e.g. Supertrend picked Mar–Aug 2026: +₹6k, +₹11k, then −₹12.7k, −₹3k, −₹9k). Past results don't carry forward: no lasting edge in any rule tested** |

## Next
1. ~~Supertrend 1 ITM + cap on 2025~~: done, failed (above).
2. ~~Dhan 3-indicator setup~~: done, failed (above).
3. ~~Dhan masterclass~~: done, failed (above). Strategy 2 (Super Scalper) not testable: proprietary.
4. ~~Walk-forward learning lab~~: done, failed (above).
5. ~~SMC/ICT list~~: 6 objective versions done, all failed (above); 4 skipped (judgement).
6. **Next (owner, 25 Dec): one trade a day — the owner enters, the app manages stop / cost / level trail / exit (plan L), shadow-tested first.**

## Portfolio step (Dhan "Hedge Fund Trick" video, owner 24 Dec 2026)
Source: http://www.youtube.com/watch?v=TrIgZ5L7WrE. Combine strategies whose daily results have low (≈ 0) or
negative correlation, so one's bad months are offset by another's.
- Only strategies that pass on their OWN count: combining a winner with a loser only dilutes it.
  Checked 24 Dec on 2026 daily P&L: Supertrend 1 ITM + cap vs the failed ones → correlation 0.02 (9:20 retest) to
  0.40 (ORB 30); every combination earned less than Supertrend alone (e.g. + 9:20 retest −₹1,481, + ORB 30 +₹1,459,
  against +₹26,514 alone).
- When 2+ strategies pass: measure daily-P&L correlation, keep pairs below 0.3, and report the combined equity curve,
  worst losing run and green months.
- Low-correlation candidates to look for while staying buying-only: mean reversion (fading stretched moves, e.g.
  far from VWAP or RSI extremes) alongside trend following. Option selling would be the classic pair, but it's outside
  the buying-only rule.
- Regime switch (pause a strategy in conditions that hurt it, e.g. sideways days for trend following) becomes a rule
  in the learning lab.

## Learning lab (walk-forward), owner 24 Dec 2026
Inspired by Dhan's "AI trading brain" video, built on our own tester: no Dhan data, no forum files, no orders.
- **Rule library**: entry signals and filters from the tests (Supertrend flip, ADX rising, Fisher cross near zero,
  VWAP/VWMA side, ORB/levels, time-of-day windows), strike depth (ATM / 1 ITM / 2 ITM), the −₹2,000 daily cap on/off.
- **Each month**: pick the best combination using ONLY the previous 6 months (at least 30 trades in that window;
  ranked by profit per trade with a drawdown penalty), then trade the next month with those rules locked.
- **Roll forward** month by month over Oct 2024 → Dec 2026 (data available back to Oct 2024).
- **Report**: only the forward (unseen) months count, plus a log of which rules were kept or dropped each month.
- **Pass bar**: forward results profitable in both halves → then a paper trial. Real orders stay off unless the owner
  decides otherwise. Lot sizing by "probability" only after an edge is proven.
- Free: Supabase + Upstox, research only.

## Queue: Neeraj Joshi, "10 Trading Strategies That Work Every Day" (SMC / ICT)
Source: http://www.youtube.com/watch?v=mnI8i_DLwSc. All use a 1:2 target. Higher-timeframe parts (1H/4H/Daily) are
built from Nifty minute candles; entries on 5-min or 15-min, intraday only.
| # | Strategy | Setup | Entry / stop |
|---|---|---|---|
| 1 | FVG (fair value gap) | 1H/4H big candle: gap between the candle before's low and the candle after's high | 15-min retrace into the gap; stop below the low |
| 2 | CRT (candle range theory) | Last 1H/4H/Daily candle's high/low; the next candle sweeps one side and closes back inside | 5-min small FVG, enter on its tap; stop just beyond |
| 3 | CISD | After an impulsive run, line at the close of the last opposite candle; a close beyond it = CISD | 5/15-min retest of the line; stop beyond the swing |
| 4 | Liquidity sweep | 15-min swing high/low swept and closed back inside | Next candle; stop beyond the swept wick |
| 5 | Fractal scalping | Williams fractal high/low on 4H | 5-min sweep and close back inside → next candle; stop at the extreme |
| 6 | AMD model | Sideways range, false break, close back inside | Lower-timeframe FVG retest; stop beyond the level |
| 7 | Order block | 1H last opposite candle before a strong impulse | 15-min entry on return to the block; stop beyond the block |
| 8 | Breaker block | A failed order block flips (FVG confluence preferred) | 15-min retest; stop beyond the recent high/low |
| 9 | IFVG / BPR | A broken FVG flips role; an opposite FVG in the same area = BPR | Retest (4H/1H, refined on 5-min); stop beyond |
| 10 | Confluence | Liquidity sweep only when an FVG and a CISD line up in the same area | As in 4, with both filters |

**Objective versions tested (25 Dec 2026)**, Nifty spot; 15m / 1H (from 09:15) / 4H (09:15–13:15, 13:15–15:30)
built from 5-min bars. Signal candles 09:30–14:30, entry on the signal candle's close (option fill 2 min later), target
2R, risk 5–80 pts (else skip), one position at a time, 15:15 exit, ATM and 1 ITM, with/without the −₹2,000 cap.
- **SMC1 FVG**: 1H gap ≥ 10 pts (3rd candle's low − 1st candle's high, or mirrored). A later 15m candle dips into the
  gap (low ≤ gap top) and closes bullish above the gap bottom → CE; stop = gap bottom − 5. A 15m close through the
  gap retires it; each gap trades once.
- **SMC2 CRT**: a 1H candle trades above the previous hour's high and closes back inside its range → PE; stop = its
  high + 2 (mirrored for lows). Entered on the 1H close (the video's 5-min FVG refinement not used).
- **SMC3 CISD**: ≥ 3 same-colour 5-min candles moving ≥ 25 pts; line = the run's first open; a close beyond the line
  within 6 candles = CISD; entry on a retest within the next 6 candles (touch the line ± 2, close back beyond);
  stop = the run's extreme ± 2.
- **SMC4 Liquidity sweep**: confirmed 15m swing high/low (2 candles each side), not yet taken out; a 15m candle trades
  beyond it and closes back inside → trade the reversal; stop = that candle's wick ± 2.
- **SMC5 Fractal**: as SMC4 but the levels are 4H Williams fractals from earlier days, sweep and close back on 5-min.
- **SMC7 Order block**: 1H last opposite candle before a 1H candle that closes beyond it with range ≥ 1.5 × the
  average of the previous 10 hours; a later 15m candle returns into the block and closes in the impulse direction
  → entry; stop = beyond the block ± 2; each block trades once, retired on a close through it.
- **Not tested** (need judgment that can't be fixed fairly): 6 AMD (what counts as "the range"), 8 breaker block and
  9 IFVG/BPR (which failed block/gap "flips" count, and confluence), 10 confluence (stacks 3 discretionary filters;
  can be built later from SMC4 + SMC1 + SMC3 if any of them shows an edge).

## Queue: Dhan channel (Dr. Priyanka), "3-Indicator Setup for Option Buying"
Source: http://www.youtube.com/watch?v=rgVCDtx1yLc. Analysis on the underlying's spot chart (Nifty 50), 5-min
candles, trade the ATM strike; aims to trade only when there's enough momentum/trend strength.
Rules (from the owner's summary), with the numbers fixed before testing:
- **Supertrend (10, 3)**, 5-min Nifty spot: green → calls only, red → puts only.
- **Fisher Transform (9)**: fresh momentum = the Fisher line crosses its trigger (previous value) upward for calls /
  downward for puts, with the Fisher value between −1.0 and +1.0 ("near zero"). Choppy = an opposite cross in the
  last 3 candles → ignore.
- **ADX (14)** rising: ADX now > ADX 2 candles ago (either direction). Falling ADX → no entry.
- **Entry**: all three agree on the signal candle → the NEXT 5-min candle must break the signal candle's high (calls)
  / low (puts); filled at the next minute after the break. No break in that candle → cancelled. 09:30–14:30.
- **Stop**: the lower low (calls) / higher high (puts) of the signal candle and the one before it.
- **Exit**: Supertrend changes colour, or goes flat (line unchanged for 3 candles), or 15:15. One position at a time.
- Variants: ATM (as in the video) and 1 ITM; with and without the −₹2,000 daily cap.
Close to the only survivor so far (Supertrend + flip exit) with two extra filters, so it's queued right after the
2025 check.

## Queue: Dhan masterclass, Dr. Gokul Chhabra, "FREE Option Buying Masterclass"
Source: http://www.youtube.com/watch?v=2RnBT9DDDNI. Analysis on the **Nifty futures** chart (current expiry, real
volume); spot only to pick the strike; options only for execution.
**Strategy 1: 3-minute futures setup (VWAP + VWMA 20 + Supertrend 10,3)**, numbers fixed before testing:
- Ignore 09:15–09:45; everything closed by 15:15.
- Entry: a 3-min futures candle closes above VWAP, VWMA(20) and the Supertrend line (green) → buy a call; below all
  three (red) → buy a put. Must be fresh: the candle before was not already aligned. Price between any two lines → no trade.
- Stop: a 3-min close beyond the Supertrend line. At +1R (R = entry − Supertrend line at entry, futures points) the
  stop moves to cost, then trails with Supertrend until it flips.
- Re-entry after a stop at cost while the trend holds: a candle dips to the VWMA (low ≤ VWMA) and closes back above
  (all three still aligned).
- Strike: about 2 ITM (delta 0.60–0.75), also 1 ITM and ATM for comparison. Expiry: next week's on expiry day and
  the day before (our test already does this).
**Strategy 2: confirmation on the option's 1-min chart (Dhan Super Scalper)**: the Super Scalper is Dhan's own
indicator and its formula isn't public, so it can't be tested exactly. Proxy variant: also require on the option's
1-min chart a fast EMA (9) above a slow EMA (21) with price above both; stop just below the slow EMA; 1:2 target.
**Mixed-index filter** (skip the day when Nifty and Bank Nifty disagree): optional variant, Bank Nifty used only as
a filter, not traded.
**Data check first**: needs Nifty futures 1-min candles with volume for expired contracts (Upstox expired
instruments); to be confirmed before this test.

Before each test, "impulsive", "big candle", "sideways range" and "swing" get fixed numeric definitions
(e.g. candle range ≥ 2× the 20-candle average; swing = 2 candles each side), written in the code header.

Suggested order (the most mechanical first): 4 → 2 → 7 → 1 → 3 → 5 → 10 → 6 → 8 → 9.

## Owner's ideas, batch 1 (25 Dec 2026) — rules fixed before testing (OW1A … OW6 in popbt.ts)
Nifty 50 signals (5-min closes unless noted), ATM weekly option, 1 lot, ±1 pt slippage, ₹80 charges, one trade per idea
per day, signals 09:20–14:30, all closed by 15:15. First pass: 2026 only; anything that passes is retested on 2025.
- **OW1A** 5-min close below the previous-day low → PE. **OW1B** after that, a 5-min close back above PDL → CE (level target PDH).
- **OW2A** 5-min close above the previous-day high → CE. **OW2B** after that, a 5-min close back below PDH → PE (level target PDL).
- **OW3** gap up (open ≥ previous close + 50) → PE at 09:16. **OW4** gap down (open ≤ previous close − 50) → CE at 09:16.
- **OW5** gap-up day: after 09:30, a 5-min close above the first-15-min high → CE, below its low → PE (whichever first).
- **OW6** no-trade-zone day (09:20 price inside the CPR or within ±20 of PDC): Nifty touches PDL → CE, PDH → PE
  (fill next minute; level target = pivot).
- Exit variants on the option price: **S20T50** (SL 20, target 50) · **S20** (SL 20, else 15:15) · **T50** (target 50, no SL)
  · **NONE** (hold to 15:15) · **LVL** (SL 20 + the Nifty level target, for OW1B / OW2B / OW6).
**Batch 1 results, 2026 (25 Dec):** candidate = **OW6** (no-trade-zone day: CE at a PDL touch / PE at a PDH touch):
LVL (SL 20 + pivot target) +₹16,881, 40 trades, 45% wins, 9/12 green months, H1 +7,022 / H2 +9,859, best day +5,205;
S20T50 +₹9,862, 9/12 green, H1 +3,190 / H2 +6,672. Near-misses: OW4 gap-down CE S20T50 +₹15,493 (H2 −2,892),
OW1A PDL-break PE S20T50 +₹1,062. Fail (a half negative or one-day driven): OW1A S20 +30,365 (H2 −13,879), OW3 S20
+20,557 (H1 −12,006, one day +27,509), OW1B / OW2A / OW2B / OW5 mostly negative; holding with no SL is the worst
variant almost everywhere. → 2025 retest of OW6, OW4, OW1A running.
**2025 retest (25 Dec): all fail.** OW6 LVL −₹31,832 (59 trades, 25% wins, 2/12 green; H1 −14,337 / H2 −17,495),
OW6 S20T50 −₹26,872; OW4 S20T50 −₹32,667; OW1A S20 −₹48,753. Every variant of all three is negative in 2025 → the
2026 profits were that year's market, not an edge. Batch 1 closed: no candidate.

## Iron condor (Dhan video, owner 25 Dec 2026) — option SELLING, paper backtest only (owner asked explicitly)
Rules fixed before testing (`_shared/ic.ts`, `popbt` body `{"sim":"IC","month":"YYYY-MM"}`):
- Entry 09:30 on the first trading day of each month, Jan 2025 → Oct 2026 (later months' expiries haven't expired yet).
- Expiry: first monthly expiry ≥ entry + 35 days (≈ 35–65 days out, "next monthly").
- Sell the CE and PE nearest 0.30 delta; buy wings nearest 0.16 delta (100-point strikes; delta from each option's own
  price, Black-Scholes, r 6.5%). R:R filter (max loss ÷ max profit ≤ 1.8) recorded, reported both with and without it.
- Exits: profit at 65% of the credit (checked at each close) · time: last trading day ≤ expiry − 8 days, at the close ·
  stop: **LEG** = either short trades at 2.25× its entry (1-min of that day, whole condor closed at that minute) or
  **NET** = loss ≥ credit at a close.
- 1 lot of 65 for both years, ±1 point per leg each way, real charges per leg (STT on sells, brokerage, GST…).
- Monthly entries can overlap (2 condors open at once ≈ double margin) — noted in the report.
**Result (25 Dec), 21 monthly entries Jan 2025 – Oct 2026 (Apr 2026 skipped: Upstox has no 09:30 put prices):**
- **LEG stop (short at 2.25×):** +₹4,000 total (2025 +775 / 2026 +3,225), 33% wins, avg win +₹11,640 / avg loss
  −₹5,534, worst −₹9,995; 7 targets, 14 stops. With the 1:1.8 R:R filter: 14 trades, +₹8,206 (2025 +346 / 2026 +7,860).
- **NET stop (loss = credit):** −₹83,617 (2025 −14,545 / 2026 −69,072), worst −₹20,844 → fail.
- Avg max profit ₹15,994 / max loss ₹28,268 per lot → margin ≈ ₹40–60k. LEG ≈ +₹2,300 a year on that margin ≈ 4–5% a
  year: below a fixed deposit, with month-to-month swings of −₹10k to +₹15k. Verdict: no edge worth the risk; not adopted.
- Owner 26 Dec 2026: iron condor dropped; back to options buying only.

## Three ideas (26 Dec 2026, owner approved) — rules fixed before testing
Pass bar: ≥ 60% wins, total profit, both halves positive, and still positive without the 2 best trades.
- **1. Trend Rider 60** (`trbt` `{"set":"c60"}`, tests trc_*): live Trend Rider entry unchanged (15-min EMA20/50 trend + CPR side,
  pullback to EMA20, confirmation candle, trigger ±5; ATR(14) stop, 2R target, max 2 a day, 09:30–14:30), out after 60 min.
  Deciding test: **C60** on Jan–Nov 2025 (no earlier result for those months). Side versions: C60I 1 strike ITM · C60T only with
  the 09:20 trend · C60S 2 lots (lot 1 at +1R, then lot 2's stop at cost, 2R / 60 min). Real charges, ±0.5 pt slippage as in the
  Dec 2025 – Dec 2026 test. Also Nifty points for 2022–2024 (no option prices before Oct 2024).
- **2. Late-day momentum** (`popbt` `{"sim":"LATE"}`): 09:15 open → 09:29 close move > 0.75 × SD of the previous 60 mornings → buy
  that side at 14:45, sell at 15:15, no stop. 2 ITM (main) and ATM; ±1 pt, real charges. Nifty points from 2022.
- **3. Dip in an uptrend** (`popbt` `{"sim":"DIP"}`): Nifty > 200-day average and RSI(2) < 10 → monthly CE 100 pts ITM (≥ 10 days
  left); sell when Nifty > 5-day average or after 5 sessions. C decided 15:20 / traded 15:21 (main) · CS + 25% premium stop ·
  N next session 09:20. Holds overnight. Nifty-only check on daily candles from 2006.

**Results (26 Dec 2026): none of the three passes.** 1 lot unless noted, costs included.
- **1. Trend Rider 60: fail.** Jan–Nov 2025: +₹9,023, 44 trades, 52% wins, H1 −1,449 / H2 +10,472, −₹481 without the 2 best, avg win
  1,807 / loss 1,549, worst −₹4,158, worst run −₹13,247. Dec 2025 – 24 Dec 2026: +₹23,360, 39 trades, 59%. Both: +₹32,383, 83 trades,
  55%. Versions, 2025 / 2026: C60I (1 ITM) +10,740 / +25,838 · C60T (09:20 trend) −1,482 / +21,023 · C60S (2 lots) +1,595 / +24,492
  (worst run −₹29,911). Nifty points: 2022 (Mar–Dec) −132 (45%), 2023 −203 (37%), 2024 +369 (45%), 2025 +488 (51%), 2026 +1,014 (68%).
- **2. Late-day momentum: fail.** 2 ITM: 2025 +₹6,462 (48%), 2026 −₹25,462 (41%); ATM +2,622 / −25,930. Nifty points: 2022 (Apr–Dec)
  −205, 2023 −148, 2024 −650, 2025 +697, 2026 +316.
- **3. Dip in an uptrend: fail.** Nifty alone 2006–2026: 191 trades, 65% wins, avg +0.25% (win +1.42%, loss −1.98%). Monthly ITM CE:
  Oct–Dec 2024 −₹70,105 (5 trades), 2025 +₹28,745 (11, 64%), 2026 +₹991 (3) = −₹40,369; CS (25% stop) −₹6,169; N −₹44,048.

## Owner's setup from marked charts (26 Dec 2026, owner approved the backtest) — rules fixed before testing
From the owner's marks on 15 Sep, 13 Oct and 23 Nov 2026 (`_shared/brk.ts`, `trbt` `{"set":"brk"}`, tests brk_*). The two entries are tested separately.
- **Both:** closed 15-min Nifty candles; break candle body ≥ 60% of its range and its close on the trade side of EMA20; entry at the open of the
  next candle, 09:45–14:15; first signal of the day only (one trade per setup per day); ATM weekly option (next week's on expiry day and the day
  before), 1 lot, ±1 pt slippage, real charges; exits decided on Nifty 1-min candles, stop first; out at 15:15.
- **A, red-green break:** the candle before is the opposite colour; the break candle closes beyond that candle's body and crosses a level (R1, R2, PDH,
  PDC, CPR top/bottom, PDL, S1, S2, or the 09:15 candle's high/low). EMA20 alone isn't a level. Stop = 5 pts beyond the two candles' extreme.
- **B, range breakout:** the previous 6 candles of the day span ≤ 2.5 × ATR(14); the break candle closes outside that range. Stop = 5 pts beyond the break candle.
- **F (line filter), tested with and without:** Supertrend(10,3) agrees and EMA20 is on the trade side of EMA50 by ≥ 0.8 × ATR(14).
- **Exits:** T3 = fixed stop, target 1:3 · TR = the same, but from +1R the stop goes to the entry and then trails 1R behind the best price.
- **Periods:** Nifty points Jan 2022 – Sep 2024 (no option prices); real option prices Oct 2024 – 24 Dec 2026. An option trade needs about 8 Nifty pts to break even.
- **Pass bar:** profit in 2025 and in 2026, still positive without the 2 best trades, and more than 8 pts a trade on 2022–24. Win rate is reported against
  the 60% rule; the owner decides whether that rule fits a 1:3 target.
- **Known bias:** the numbers (60% body, 0.8 ATR, 2.5 ATR, first-candle level) were chosen looking at 10 days of Sep–Dec 2026, so that stretch is reported separately.

**Results (26 Dec 2026): no version passes the full bar; BF_TR (range breakout + line filter + cost/trail) is the closest.** 1 lot, costs included, Oct 2024 – 24 Dec 2026:
| Version | Trades | Wins | Total ₹ | Oct–Dec 2024 | 2025 | 2026 | Without best 2 | Worst run | Feb 2022 – Sep 2024, Nifty pts a trade |
|---|---|---|---|---|---|---|---|---|---|
| A_T3 | 341 | 37% | −73,192 | +13,157 | −55,805 | −30,544 | −105,143 | −134,316 | +2.2 |
| A_TR | 341 | 39% | −38,020 | +18,436 | −40,405 | −16,051 | −69,971 | −103,429 | +0.2 |
| AF_T3 | 143 | 39% | +12,477 | +5,579 | −3,120 | +10,018 | −13,230 | −25,025 | −1.8 |
| AF_TR | 143 | 43% | +26,316 | +9,495 | +41 | +16,780 | +609 | −22,571 | −3.0 |
| B_T3 | 393 | 33% | −81,455 | −22,548 | −56,024 | −2,883 | −99,511 | −91,133 | +3.3 |
| B_TR | 393 | 38% | −76,598 | −20,394 | −35,541 | −20,663 | −94,351 | −93,034 | +1.9 |
| BF_T3 | 154 | 38% | +22,976 | −15,262 | −632 | +38,870 | +5,798 | −23,674 | +2.0 |
| **BF_TR** | 154 | 42% | **+34,798** | −9,987 | +7,460 | +37,325 | +17,620 | −15,815 | 0.0 |
- The line filter turned both entries from a loss to a profit in the option period, but didn't help in 2022–24. Cost/trail beat the fixed stop in every pair.
- 1:3 was reached in 22 of 157 BF_T3 and 15 of 146 AF_T3 trades. Worst single trade about −₹5,000 a lot (BF_TR average loss −₹1,314).
- Without Sep–Dec 2026 (the months the charts came from): BF_TR +₹6,797, AF_TR +₹8,779 over 23 months.
- BF_TR: 14 of 27 months green; H1/H2 2025 +4,929 / +2,531, H1/H2 2026 +14,972 / +22,353. AF_TR: all the profit is from puts (PE +38,174, CE −11,858), seen after the fact.

## Two-chart stop (26 Dec 2026, owner approved) — rules fixed before testing
Same trades as BF_TR (154), cross-check on AF_TR (143); entries unchanged, 1 lot, ±1 pt, real charges, stored 1-min paths (`_shared/twosl.ts`, `trbt` `{"set":"two"}`, tests two_*).
- **N** = today's Nifty-only stop with cost/trail. **CAP** = N + exit when a 1-min option candle CLOSES at a net loss ≥ ₹2,000. **CAPE** = CAP + a resting
  option order at a net loss of ₹3,000 (reacts to the low). **COST** = N + after Nifty reaches +1R, exit when the option closes at net zero or below.
  **SKIP** = N without trades whose Nifty stop is wider than 50 points (≈ ₹2,000 expected loss); no replacement trade that day.
  **ALLNS** = CAP + emergency + COST. **ALL** = ALLNS + SKIP.
- Every version is also priced with Nifty-stop exits at the option's LOW of that minute ("stress").
- **Adopt a part** if the worst trade and the worst losing run shrink and the total falls by less than 10%, on BF, and AF doesn't contradict it.
- Known before the run: the BF trades with stops above 70 points made most of its profit, so SKIP is expected to cost money.

**Results (26 Dec 2026).** N reproduces BF_TR / AF_TR exactly (297 of 297 trades). 1 lot, Oct 2024 – 24 Dec 2026, costs included:
| Range breakout (BF) | Trades | Wins | Total ₹ | 2025 | 2026 | Worst trade | Worst run | Stress total |
|---|---|---|---|---|---|---|---|---|
| N (Nifty only) | 154 | 42% | +34,798 | +7,460 | +37,325 | −4,983 | −15,815 | +16,902 |
| **CAP** | 154 | 41% | **+35,573** | +9,867 | +36,871 | **−2,456** | −16,730 | +20,464 |
| CAPE | 154 | 41% | +35,573 | +9,867 | +36,871 | −2,456 | −16,730 | +20,464 |
| COST | 154 | 41% | +32,743 | +8,161 | +37,287 | −4,983 | −15,815 | +15,298 |
| SKIP | 112 | 38% | −2,099 | −3,407 | +10,969 | −2,773 | −22,392 | −15,366 |
| ALLNS | 154 | 40% | +33,518 | +10,568 | +36,833 | −2,456 | −16,730 | +18,860 |
| ALL | 112 | 37% | −4,524 | −4,308 | +11,518 | −2,407 | −21,510 | −16,787 |
- Red-green cross-check (AF) totals: N +26,316 · CAP +24,869 (worst −5,226 → −3,409, run −22,571 → −22,125) · CAPE +24,123 · COST +16,379 · SKIP +9,011.
- **CAP** halves the worst trade at no cost in total; it misses the strict bar only on the worst run (₹915 deeper on BF). It fired 18 times on BF: 14 smaller
  losses, 4 worse (2 of them would have become winners). The emergency order never fired on BF, once on AF (the 26 May 2026 spike, ₹846 worse).
- **COST** and **SKIP** rejected. The 42 BF trades with stops above 50 points made +36,897, more than the whole profit; the 112 others lost 2,099.
- Stress (every Nifty-stop exit at the option's low of that minute) halves the profit: exit quality matters.

## Paper: range breakout beside Trend Rider (owner approved 26 Dec 2026)
- From the first trading day after 26 Dec 2026. Rules: range breakout + EMA/Supertrend filter, trail from +1R, ₹2,000 cap on the option's 1-min close, ₹3,000 emergency. 1 lot, one trade a day. Code: `_shared/brklive.ts`, `paper` action `breakout`, table `paper_breakout`.
- Worked out at 15:36 from the day's 1-min candles (retry 15:44). No orders, no messages of its own: one line in the 16:00 summary and a card in Reports → Trend, compared with Trend Rider over the same days.
- Review after 20 trades. The rules don't change before that.
- Candlestick pattern alerts and tracking (Signal Desk "candle at a key level") were removed and restored the same day on the owner's request: they stay on, beside the PDH/PDL breakout alerts.

## DD Nifty 4-indicator setup (Upsurge Club podcast, from the owner's PDF; owner approved the backtest 26 Dec 2026) — rules fixed before testing
`_shared/dd.ts`, `trbt` `{"set":"dd"}`, tests dd_*. Source: the owner's written summary of the video; it describes calls only, puts are the mirror.
- **Candles:** 5-min Nifty spot, 09:15–15:29, indicators run on across days. Decided on closed candles; entry in the next minute. Signal candle closes 09:20–14:30.
- **Steps, added one by one:** S1 Supertrend(10,3) green → CE, red → PE · S2 + RSI(14, Wilder) > 70 / < 30 · S3 + close above R1 / below S1 (standard daily
  pivots) · S4 + close outside the Bollinger band (20, 2 SD). Entry whenever flat and all conditions of the step are true.
- **Exit:** a 5-min close that turns the Supertrend (stop and trail in one), else 15:15. Next entry only after that. No overnight.
- **Versions of S4:** every signal (A) or only the day's first (F) · strike ATM or P1 (premium nearest 1% of Nifty at the signal, 50-pt strikes) · N = Supertrend
  exit only, C = also out when the option's 1-min close is a net loss ≥ ₹2,000 (then nothing more until the Supertrend turns). S1–S3: every signal, ATM, N.
- **Money:** 1 lot, weekly expiry (next week's on expiry day and the day before), ±1 pt slippage, real charges, real option candles Oct 2024 – 24 Dec 2026.
  Nifty points only for 2022 – Sep 2024 (about 8 pts a trade needed to cover option costs).
- **Pass bar:** profit in 2025 and in 2026, and still positive without the 2 best trades. Compared with Trend Rider 60 and the range breakout with cap.
- **Trend-day check:** what S4 did on 15 Sep, 13 Oct, 20 Nov and 23 Nov 2026.

**Results (26 Dec 2026): S4 with the 1% strike and Supertrend exit is the first setup to pass the bar, but 2025 is thin and the drawdown is large.** 1 lot, costs included, Oct 2024 – 24 Dec 2026:
| Version | Trades | Wins | Total ₹ | Oct–Dec 2024 | 2025 | 2026 | Without best 2 | Worst trade | Worst run | Green months |
|---|---|---|---|---|---|---|---|---|---|---|
| S2 (ST + RSI), ATM | 579 | 37% | −71,318 | +22,566 | −83,274 | −10,610 | −113,524 | −9,111 | −149,747 | 6/27 |
| S3 (+ R1/S1), ATM | 391 | 42% | +28,456 | +19,449 | −36,168 | +45,175 | −9,519 | −9,111 | −65,145 | 10/27 |
| S4 (+ Bollinger), ATM | 344 | 42% | +64,714 | +24,410 | −16,027 | +56,331 | +26,739 | −9,111 | −39,867 | 12/27 |
| **S4, 1% strike, every signal** | 344 | 45% | **+122,941** | +38,843 | +6,777 | +77,321 | +80,554 | −9,027 | −36,931 | 15/27 |
| **S4, 1% strike, first of the day** | 324 | 45% | **+112,993** | +38,183 | +2,564 | +72,246 | +70,606 | −9,027 | −37,426 | 13/27 |
| S4, 1% strike, ₹2,000 cap, first | 324 | 36% | +33,709 | −14,075 | +11,031 | +36,753 | −8,678 | −5,132 | −33,670 | 12/27 |
| S4, ATM, ₹2,000 cap, first | 324 | 35% | −20,432 | −16,220 | −15,180 | +10,968 | −58,407 | −8,354 | −39,305 | 12/27 |
| Trend Rider 60 | 91 | 55% | +41,281 | +8,898 | +8,573 | +23,810 | +30,479 | −4,158 | −14,968 | 18/27 |
| Range breakout, cap + emergency | 154 | 41% | +35,573 | −11,165 | +9,867 | +36,871 | +18,395 | −2,456 | −16,730 | 15/27 |
- Nifty points a trade, S4 every signal: 2022 +11.2 · 2023 +12.1 · 2024 +24.4 · 2025 +8.8 · 2026 +24.7 (S1 3.0 / 2.9 / 7.4 / 2.0 / 10.8). S1 wasn't priced with options.
- Every filter added points a trade in every year. The live-priced trades match a separate local run (348 trades, 6,699.4 points). 4 trades have no option prices
  (26 Dec 2024 and 27 Mar 2025 expiries missing at Upstox).
- **Fragile to fills:** with 2 points of slippage a side instead of 1, 2025 turns to −12,853 (2026 +57,041).
- **The ₹2,000 option cap breaks it:** it closed 168 of 344 trades and cut the total by about ₹88,000. The initial Supertrend distance is 85 Nifty points at the median, and 36% of trades lose more than ₹2,000.
- Worst run Nov 2024 → 17 Mar 2025. Signals before 10:00 made +104,462 of the total; from 12:00 on −8,880 (seen after the fact, not a rule).
- Same days as the range breakout: 111 of its 154 trade days; daily P&L correlation 0.35 (Trend Rider 0.18).
- Trend days: 15 Sep PE +617 · 13 Oct CE +5,745 · 20 Nov CE +3,195 · 23 Nov PE +2,495, all held to 15:15.

## Paper: DD Nifty beside Trend Rider and the range breakout (owner approved 26 Dec 2026)
- From the first trading day after 26 Dec 2026, with the original rules: S4, strike nearest 1% of Nifty, out only on a Supertrend turn or at 15:15, **no ₹2,000 option stop** (owner). First trade of the day, 1 lot.
- Code: `_shared/ddlive.ts`, `paper` action `dd` (15:37, retry 15:45), table `paper_dd`. No orders, no messages: one line in the 16:00 summary and a card in Reports → Trend.
- Review after 40 trades (about 12 a month). The rules don't change before that.

## Random-entry comparison (owner approved 27 Dec 2026) — rules fixed before testing
Question: do the entry signals add anything, or would any entry on those days with the same exits have done as well? `_shared/rnd.ts`, `trbt` `{"set":"rnd"}`, tests rnd_TR / rnd_BF / rnd_DD. Backtest only.
- **Setups:** Trend Rider 60 (`trc_C60`), range breakout with cap + emergency (`two_BF_CAPE`), DD Nifty S4, 1% strike, first of the day (`dd_S4_P1_N`, n = 0). Oct 2024 – 24 Dec 2026, 1 lot.
- **Same as the real trade:** the day, number of trades, expiry, strike rule, SL distance in Nifty points, target multiple, trailing, time limit, option stops, slippage and charges.
- **Random:** the entry minute (8 per real trade, evenly from the setup's own window: Trend Rider 09:30–14:44, range breakout 11:00–14:15, DD Nifty the 5-min closes 09:20–14:30) and the side
  (each minute is priced as both CE and PE). DD Nifty's exit is the first Supertrend turn after entry, else 15:15, whichever side was bought.
- **Test 1, random time and side (main):** 10,000 random versions of the whole period, one random draw per real trade. Pass = the real total beats at least 95% of them, and the real result is above the random average in both 2025 and 2026.
- **Test 2, same minute, coin-flip side:** the real entry minute, side by coin flip. Shows whether the direction is right. Same 95% bar.
- **Test 3, DD Nifty only:** random time but always on the Supertrend's side: do RSI, R1/S1 and Bollinger add anything to the Supertrend?
- Known limits: a random entry on a signal day also gets the bigger move that made it a signal day, so test 1 is a little hard on the setups; test 2 isn't affected. The real trades must first reproduce their stored P&L in the same code.

**Results (27 Dec 2026): all three setups beat random entries.** All 569 real trades replayed to their stored P&L; 8 of about 4,550 random minutes had a missing option price. 1 lot, costs included.
| | Trend Rider 60 | Range breakout | DD Nifty |
|---|---|---|---|
| Real total | +41,281 | +35,573 | +112,993 |
| Test 1: random time and side, average total | −12,811 | −15,054 | −66,605 |
| Test 1: random versions beaten (10,000) | 99.95% | 97.9% | 99.8% |
| Random versions that still made a profit | 21% | 27% | 15% |
| 2025 real / random | +8,573 / −5,515 | +9,867 / −12,212 | +2,564 / −35,283 |
| 2026 real / random | +23,810 / −5,921 | +36,871 / −5,117 | +72,246 / −28,011 |
| Test 2: same minute, coin-flip side, average total | +7,676 | −7,373 | −79,012 |
| Test 2: versions beaten (10,000) | 98.8% | 97.5% | 99.6% |
| Average within 60 min after the signal, same side (real entry, same trades) | −21 (+377) | −42 (+168) | +38 (+343) |
- **Test 3, DD Nifty vs a random time on the Supertrend's side: not passed as written.** Average +114,691, DD beats only 50% of them. But entries before the signal come from days known only afterwards to have
  broken out: they alone make +300,312 on 122 trades. Counting only entries after the signal (checked afterwards, not a rule set beforehand): −26,163 against the real +123,337 on the same 315 trades.
  So the filters add nothing to timing inside a day chosen with hindsight; they do find the day. A fair test is Supertrend alone on every day with option prices (S1, not priced).
- **Late entries lose the edge:** in all three, buying the same side at a random minute up to an hour after the signal makes about nothing.
- Limits: the three were chosen from about 160 saved test versions on this same period, so beating random here is partly selection. Range breakout is the weakest pass. Only the paper trades from 28 Dec 2026 are new data.

## PARKED (owner 30 Dec 2026): protect the day's profit from +₹500 — discuss another day, nothing changed
- December so far: 16 days touched +₹500, 7 of them ended in loss (−₹10,564 together). Actual total before 30 Dec: +₹277.
- **A, live profit:** best ≥ ₹500 → exit all + lock at half of the day's best; the present 70% rule from ₹1,500. Estimate about +₹8,100; saves all 7 days, cuts 5 good ones (9 Dec 2,525 → ~420, 28 Dec 1,277 → ~250).
- **B, booked profit only:** closed trades ≥ ₹500 → later trades can't take the day below half of it. Estimate about +₹4,100; saves 3 days, cuts none.
- Estimates from 1-min candles and the guard's recorded best, before extra slippage. ₹500 = ~8 premium points at 1 lot, under 3 at 3 lots.
- **Fix first:** with "Profit protection starts at" below ₹1,000 the fixed ₹1,000 floor (`protect.ts` floorFor) makes the guard exit and lock at once; raising it again waits until the 1st.

## Failed breakout (owner approved the backtest 30 Dec 2026) — rules fixed before testing
Idea from 30 Dec 2026: Nifty broke PDH and R1 in the first hour, a 15-min candle closed back below both at 10:30, then fell about 470 points from the high. That day made the rules, so it is **left out of the score**. `_shared/fbo.ts`, `trbt` `{"set":"fbo"}`, tests fbo_*.
- **Break:** a 15-min candle closing by 11:00 **closes** above both PDH and R1 (T version: only trades above both). Mirror: below both PDL and S1.
- **Failure:** a later 15-min candle closes back below both (above both PDL and S1). A new 15-min close beyond both levels cancels it; it can fail again.
- **Entry:** the first closed 5-min candle from the failure on, up to 14:30, with the 5-min Supertrend(10,3) on the reversal's side; filled in the next minute. PE after a failed up-break, CE after a failed down-break.
- **Exit:** a 5-min close that turns the Supertrend, else 15:15. One trade a day, the first. 1 lot, weekly expiry (next week's on expiry day and the day before), ±1 pt slippage, real charges.
- **Versions:** CL (close, main) and T (touch) · ATM (main) and P1 (premium nearest 1% of Nifty) · N no option stop · S1 out when the option's 1-min close is a net loss ≥ ₹1,000 (the guard's per-trade stop) · S2 the same at ₹2,000.
- **Periods:** Nifty points Feb 2022 – 29 Dec 2026; real option prices Oct 2024 – 29 Dec 2026.
- **Random check (main version):** same days, same exit and strike rule; 8 random 5-min closes 09:45–14:30, both sides (test 1), and the real minute with a coin-flip side (test 2).
- **Pass bar:** profit in 2025 and in 2026, still positive without the 2 best trades, and at least 95% of random versions beaten. Under 30 trades a year = too few to decide, whatever the result.

**Results (30 Dec 2026): fail, dropped.** 1 lot, costs included, Oct 2024 – 29 Dec 2026 (1 trade without option prices):
| Version | Trades | Wins | Total ₹ | Oct–Dec 2024 | 2025 | 2026 | Worst run |
|---|---|---|---|---|---|---|---|
| **CL, ATM, no option stop (main)** | 89 | 35% | **−68,663** | −3,521 | −37,783 | −27,359 | −79,050 |
| CL, ATM, ₹1,000 stop | 89 | 18% | −66,746 | −11,661 | −20,746 | −34,339 | −68,486 |
| CL, ATM, ₹2,000 stop | 89 | 27% | −72,740 | −13,984 | −26,811 | −31,945 | −82,635 |
| CL, 1% strike, no stop | 89 | 36% | −67,734 | −3,787 | −35,061 | −28,886 | −82,299 |
| T (touch), ATM, no stop | 153 | 37% | −49,977 | −7,788 | −67,001 | +24,812 | −90,654 |
| T, 1% strike, no stop | 153 | 39% | −40,935 | −5,617 | −68,195 | +32,877 | −92,900 |
- All 12 versions lose. The main one beats only 2.9% of random entries on the same days (random average −23,684) and 9.7% with a coin-flip side: worse than random.
- Nifty points a trade (CL): 2022 +14.1 · 2023 +19.4 · 2024 +5.9 · 2025 −14.1 · 2026 −3.5; all 217 trades +5.1, below the ~8 needed for option costs. Moves of 200+ points: 8 of 217 trades in five years (none in 2025).
- 30 Dec 2026 itself (left out of the score): PE 10:45 at 25,368, held to 15:15, +308 points; 25350 PE 112.35 → 296.65. A rare day, not a repeatable pattern.
- Side effect to know about: a failed deploy sent the first two requests to the old `trbt`, which recalculated the tra_ rows (Trend Rider round 2) for Nov and Dec 2026 with the same rules; tra_C60 Nov still equals trc_C60 (−138). `trbt` now refuses an unknown set.

## Trend Rider without the room rule (owner approved 30 Dec 2026) — rules fixed before testing
Why: the room rule ("no level closer than 2× the risk") skipped 653 of 846 signals in 2025–2026, among them 15 Sep, 20 Nov and 30 Dec 2026. `_shared/trn.ts`, `trbt` `{"set":"trn"}`, tests trn_*.
- **Unchanged in all versions:** Trend Rider's signal (15-min EMA20/50 trend, CPR side, pullback, confirmation candle, trigger ±5), 1 × ATR(14) stop, 09:30–14:30, max 2 trades a day, never two at once, ATM weekly option, real charges, ±0.5 pt slippage.
- **Two changes, tested apart and together:** room rule on (C) or off (NR) · exit after 60 min or at the 2R target (60), or held (H): no target and no time limit, out at the stop, when a closed 5-min candle turns the Supertrend(10,3) against the trade, or at 15:15. If the Supertrend is against the trade at entry, only a later turn from the trade's side counts.
- **Versions:** C60 (today's rules, must equal trc_C60) · NR60 · CH · NRH. Option stops for NR60 and NRH: N none · S1 out at a net loss ≥ ₹1,000 (the guard's per-trade stop) · S2 ≥ ₹2,000, both on the option's 1-min close.
- **Periods:** Nifty points Feb 2022 – 29 Dec 2026; option prices Oct 2024 – 29 Dec 2026. 30 Dec 2026 is left out of the score (it prompted the test).
- **Random check:** NR60_N and NRH_N against random minutes 09:30–14:44, both sides, same SL distance and exits (test 1), and the real minute with a coin-flip side (test 2).
- **Pass bar:** profit in 2025 and in 2026, still positive without the 2 best trades, ≥ 95% of random versions beaten, and a better total than C60 with a worst run no more than twice C60's.

**Results (30 Dec 2026): fail. The room rule stays; Trend Rider is unchanged.** 1 lot, costs included, Oct 2024 – 29 Dec 2026:
| Version | Trades | Wins | Total ₹ | Oct–Dec 2024 | 2025 | 2026 | Without best 2 | Worst run |
|---|---|---|---|---|---|---|---|---|
| **C60 (today's rules; equals trc_C60)** | 91 | 55% | **+41,281** | +8,898 | +8,573 | +23,810 | +30,479 | −14,968 |
| CH (room rule, held) | 90 | 40% | +21,492 | +11,426 | +7,226 | +2,840 | −1,719 | −14,166 |
| NR60 (no room rule, 60 min) | 374 | 44% | +21,042 | +16,535 | −12,739 | +17,246 | +9,972 | −24,237 |
| NR60, ₹1,000 / ₹2,000 option stop | 374 | 38 / 44% | −6,293 / +12,622 | | −28,782 / −18,480 | +6,971 / +14,252 | −17,363 / +1,552 | −41,016 / −28,393 |
| NRH (no room rule, held) | 344 | 35% | +33,278 | +7,401 | −27,282 | +53,159 | +1,708 | −43,829 |
| NRH, ₹1,000 / ₹2,000 option stop | 344 | 28 / 34% | +26,910 / +40,979 | | −21,902 / −19,246 | +46,656 / +53,421 | −4,660 / +9,409 | −39,308 / −40,573 |
- Against the pass bar: every version without the room rule loses in 2025, and none beats C60's total.
- Signals the room rule blocks: 306 trades over 60 min = −15,630 (−51 each); held = 279 trades, +20,749 (2025 −25,876, 2026 +48,630).
- Nifty points 2022–2026: C60 +1,507 (7.5 a trade), CH +2,371 (11.8), NR60 +2,608 (3.2), NRH +6,728 (8.9; positive every year). The points edge of NRH does not survive option costs: +13.5 points a trade in the option period = +₹97.
- Random check, 25 of 27 months (Oct and Nov 2024 stopped at the Upstox request limit twice): NR60 beats 99.3% of random entries and 86.5% of coin-flip sides; NRH 99.3% and 86.2%. So the direction test is below 95% for both.
- 30 Dec 2026 (left out of the score): without the room rule PE 12:16 at 25,212; 60-min version hit the target, +102 points; held to 15:15, +152 points, 25200 PE 124.35 → 196.90, about +₹4,650 before charges. C60: no trade.
