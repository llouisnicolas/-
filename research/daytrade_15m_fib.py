#!/usr/bin/env python3
"""PNZ day-trade 15m research: fixed 0.618 limit retracement, CVD/OI/funding/SR,
risk 1%, separate historical trades and 10,000-bootstrap simulations.
Uses Binance Vision archives rather than TradingView. Never trades.
"""
from __future__ import annotations
import bisect, collections, concurrent.futures, csv, datetime as dt, io, json
import math, os, random, statistics, urllib.error, urllib.request, zipfile
from pathlib import Path

SYMBOLS = ["BTCUSDT","ETHUSDT","BNBUSDT","SOLUSDT","XRPUSDT","DOGEUSDT",
           "ADAUSDT","AVAXUSDT","LINKUSDT","SUIUSDT","AAVEUSDT","CETUSUSDT"]
MONTHS = ["2026-09","2026-10","2026-11"]
FUT = "https://data.binance.vision/data/futures/um/monthly/klines"
SPOT = "https://data.binance.vision/data/spot/monthly/klines"
OI = "https://data.binance.vision/data/futures/um/daily/metrics"
FUND = "https://data.binance.vision/data/futures/um/monthly/fundingRate"
MS = 60_000
BAR = 15 * MS
DAY = 24 * 60 * MS
LOCAL_OFFSET = 8 * 60 * MS
FEE = 0.0005                  # assumed taker fee for *both* limit and exits
SLIPPAGE = 0.0002             # conservative simulated adverse slippage per fill
STOP_BUFFER = 0.001           # stop 0.10% below sweep low
FUND_MAX = 0.0003             # last settled rate <= +0.03%, not predicted future funding
FIB = 0.618
MIN_VOL = 1.5
ENTRY_WAIT = 4                # place a limit for at most 4 completed 15m candles, same Taipei date
MIN_RR = 1.5                 # target is prior confirmed S/R (resistance), not arbitrary 2R
RISK = 0.01
MAX_NOTIONAL_MULTIPLE = 10
SIM_N = 10000
SIM_TRADES = 100
SEED = 151618
OUT = Path("results/daytrade15m")
OUT.mkdir(parents=True, exist_ok=True)
DEFAULT_TZ = dt.timezone.utc

def day(t):
    return (t + LOCAL_OFFSET)//DAY

def to_ms(s):
    s = str(s).strip()
    if not s:
        raise ValueError("empty time")
    if s.isdigit():
        t = int(s)
        return t//1000 if t > 10**14 else t
    return int(dt.datetime.fromisoformat(s.replace("Z","+00:00")).replace(tzinfo=DEFAULT_TZ).timestamp()*1000) if "+" not in s else int(dt.datetime.fromisoformat(s.replace("Z","+00:00")).timestamp()*1000)

def fetch_zip(url):
    req = urllib.request.Request(url, headers={"User-Agent":"PNZ-Research-Binance-Vision/1.0"})
    with urllib.request.urlopen(req, timeout=40) as r:
        b = r.read()
    with zipfile.ZipFile(io.BytesIO(b)) as z:
        names = [n for n in z.namelist() if n.endswith(".csv")]
        if not names:
            raise ValueError("missing csv")
        return z.read(names[0]).decode("utf-8-sig")

def task(symbol, kind, suffix):
    if kind == "fut":
        url = f"{FUT}/{symbol}/15m/{symbol}-15m-{suffix}.zip"
    elif kind == "spot":
        url = f"{SPOT}/{symbol}/15m/{symbol}-15m-{suffix}.zip"
    elif kind == "oi":
        url = f"{OI}/{symbol}/{symbol}-metrics-{suffix}.zip"
    else:
        url = f"{FUND}/{symbol}/{symbol}-fundingRate-{suffix}.zip"
    try:
        return symbol, kind, suffix, fetch_zip(url), None
    except urllib.error.HTTPError as e:
        return symbol, kind, suffix, None, f"HTTP {e.code}"
    except Exception as e:
        return symbol, kind, suffix, None, type(e).__name__ + ": " + str(e)[:100]

def parse_bars(raw):
    bars = []
    for row in csv.reader(io.StringIO(raw)):
        if not row or "open" in row[0].lower() or len(row) < 11:
            continue
        try:
            t = to_ms(row[0])
            op,hi,lo,cl,vq,buyq = map(float,(row[1],row[2],row[3],row[4],row[7],row[10]))
            if min(op,hi,lo,cl)>0 and vq >=0 and 0<=buyq<=vq*1.001:
                bars.append((t,op,hi,lo,cl,vq,2*buyq-vq))
        except (ValueError,IndexError,OverflowError):
            pass
    return bars

def parse_oi(raw):
    out=[]
    for row in csv.DictReader(io.StringIO(raw)):
        try:
            d={k.strip():v for k,v in row.items() if k}
            t=to_ms(d["create_time"])
            oi=float(d["sum_open_interest"])
            if oi>0: out.append((t,oi))
        except (ValueError,KeyError,TypeError):
            pass
    return out

def parse_funding(raw):
    out=[]
    for row in csv.DictReader(io.StringIO(raw)):
        try:
            d={k.strip():v for k,v in row.items() if k}
            t=to_ms(d["calc_time"])
            rate=float(d["last_funding_rate"])
            if math.isfinite(rate):out.append((t,rate))
        except (ValueError,KeyError,TypeError):
            pass
    return out

def ema(xs, n):
    alpha=2/(n+1)
    out=xs[0]
    for x in xs[1:]:
        out = alpha*x + (1-alpha)*out
    return out

def oi_change(oi, timestamps, close_t):
    # 10-minute embargo after 5m OI report to avoid uncertain label publication;
    # stricter than as-of at close (Binance had timestamp-convention changes in 2026).
    cutoff=close_t-10*MS
    k=bisect.bisect_right(timestamps,cutoff)-1
    if k<0 or cutoff-oi[k][0]>10*MS:
        return None
    ref_time=oi[k][0]-45*MS
    j=bisect.bisect_right(timestamps,ref_time)-1
    if j<0 or ref_time-oi[j][0]>5*MS or oi[j][1]<=0:
        return None
    return oi[k][1]/oi[j][1]-1

def last_settled(funding, timestamps, when):
    j=bisect.bisect_right(timestamps,when)-1
    if j<0 or when-timestamps[j]>24*60*MS:
        return None
    return funding[j][1]

def pivots_resistance(bars, i, entry):
    """Two-right-bar confirmed previous swing highs in past 48h, prior to signal."""
    start=max(2,i-192)
    levels=[]
    for j in range(start,i-1):
        if bars[j][2]>max(bars[j-1][2],bars[j-2][2]) and bars[j][2]>=max(bars[j+1][2],bars[j+2][2]):
            if bars[j][2]>entry:
                levels.append(bars[j][2])
    return min(levels) if levels else None

def signal_at(fut, spot, i, oi, oi_t, funding, f_t):
    if i<200 or i+1>=len(fut):
        return None,"insufficient"
    # 23 closed candles, exactly contiguous. No signal from missing candles.
    for k in range(i-21,i+1):
        if fut[k][0]-fut[k-1][0]!=BAR:
            return None,"futures-gap"
    baseline=fut[i-22:i-2]  # 20 prior closed 15m bars
    recent=fut[i-2:i+1]      # last 3 bars
    floor=min(x[3] for x in baseline)
    if recent[-1][4]<=floor:
        return None,"not-reclaimed"
    sweep_idx=next((j for j,b in enumerate(recent) if b[3]<floor),None)
    if sweep_idx is None:
        return None,"no-sweep"
    after=recent[sweep_idx:]
    baseq=sum(x[5] for x in baseline)/20
    if baseq<=0 or max(x[5] for x in after)/baseq<MIN_VOL:
        return None,"volume"
    lows=min(x[3] for x in after)
    high=max(x[2] for x in after)
    fib=high-FIB*(high-lows)
    # Need a retest of the reclaimed former support, not a falling knife below it.
    if fib<=floor:
        return None,"fib-below-range"
    stop=lows*(1-STOP_BUFFER)
    if fib<=stop:
        return None,"stop-invalid"
    prior_close=[x[4] for x in fut[i-70:i+1]]
    if ema(prior_close[-50:],20)<=ema(prior_close[-70:],50) or fut[i][4]<=ema(prior_close[-70:],50):
        return None,"trend"
    # Close-time aligned futures CVD: last 3 closed candles must show net taker buying.
    if sum(x[6] for x in recent)<=0:
        return None,"futures-cvd"
    spot3=[spot.get(fut[j][0]) for j in (i-2,i-1,i)]
    if any(x is None for x in spot3):
        return None,"missing-spot"
    if sum(x[6] for x in spot3)<=0:
        return None,"spot-cvd"
    close_t=fut[i][0]+BAR-1
    o=oi_change(oi,oi_t,close_t)
    if o is None:return None,"missing-oi"
    if o<=0:return None,"oi-not-rising"
    f=last_settled(funding,f_t,close_t)
    if f is None:return None,"missing-funding"
    if f>FUND_MAX:return None,"high-positive-funding"
    resistance=pivots_resistance(fut,i,fib)
    if resistance is None:return None,"no-resistance"
    target=resistance*(1-0.001) # take profit 0.10% before prior confirmed S/R
    if (target-fib)/(fib-stop)<MIN_RR:
        return None,"rr-insufficient"
    return {"floor":floor,"low":lows,"high":high,"limit":fib,"stop":stop,"target":target,
            "oi_growth_pct":o*100,"funding_at_signal_pct":f*100,
            "futures_cvd3":sum(x[6] for x in recent),
            "spot_cvd3":sum(x[6] for x in spot3)},"signal"

def execute_trade(fut, i, s, funding, f_t, symbol):
    # 15m candles: same local calendar day as signal and entry; expire at 4 bars.
    sig_day=day(fut[i][0])
    for a in range(i+1,min(i+1+ENTRY_WAIT,len(fut))):
        if day(fut[a][0])!=sig_day:
            break
        b=fut[a]
        if b[3]>s["limit"]:
            continue
        entry=min(b[1],s["limit"])*(1+SLIPPAGE)
        stop=s["stop"]
        target=s["target"]
        if entry<=stop or target<=entry:
            return None,"entry-invalid"
        worst_stop=stop*(1-SLIPPAGE)
        risk_unit=entry-worst_stop+FEE*(entry+worst_stop)
        if risk_unit<=0:
            return None,"zero-risk"
        exposure=RISK*entry/risk_unit
        if exposure>MAX_NOTIONAL_MULTIPLE:
            return None,"leverage-cap"
        closed=None
        end=None
        fill=None
        # Pessimistic same-bar ordering: if both target and stop touched, stop.
        # A target touched in the fill bar is NOT credited: could precede fill.
        for j in range(a,len(fut)):
            candle=fut[j]
            if day(candle[0])!=sig_day:
                closed="end-of-day"
                end=j-1
                fill=fut[end][4]*(1-SLIPPAGE)
                break
            if j>a and fut[j][0]-fut[j-1][0]!=BAR:
                closed="data-gap";end=j-1;fill=fut[end][4]*(1-SLIPPAGE)
                break
            if candle[1]<=stop:
                closed="gap-stop";end=j;fill=candle[1]*(1-SLIPPAGE)
                break
            if candle[3]<=stop:
                closed="stop";end=j;fill=worst_stop
                break
            if j>a and candle[2]>=target:
                closed="resistance";end=j;fill=target*(1-SLIPPAGE)
                break
        if end is None:
            end=len(fut)-1;closed="data-end";fill=fut[end][4]*(1-SLIPPAGE)
        entry_t=fut[a][0]
        end_t=fut[end][0]+BAR-1
        start_k=bisect.bisect_right(f_t,entry_t)
        stop_k=bisect.bisect_right(f_t,end_t)
        # Funding settled during hold; approximate notional entry exposure for payments.
        paid_fraction=sum(rate for _,rate in funding[start_k:stop_k])
        net_unit=fill-entry-FEE*(entry+fill)-entry*paid_fraction
        r=net_unit/risk_unit
        return {
            "symbol":symbol,"timeframe":"15m",
            "signal_ms":fut[i][0]+BAR-1,"entry_ms":entry_t,
            "exit_ms":end_t,"entry":entry,"stop":stop,"target":target,
            "exit":fill,"exit_reason":closed,"net_r":round(r,8),
            "fee_per_side_pct":FEE*100,"slippage_per_side_pct":SLIPPAGE*100,
            "funding_paid_pct":round(paid_fraction*100,8),
            "leverage_equivalent":round(exposure,4),
            "rr_before_fees":round((target-entry)/(entry-stop),4),
            "oi_growth_pct":round(s["oi_growth_pct"],5),
            "funding_at_signal_pct":round(s["funding_at_signal_pct"],6),
        },"trade"
    return None,"unfilled"

def backtest_one(symbol, futures, spots, ois, funding):
    fut=sorted({x[0]:x for x in futures}.values())
    spot={x[0]:x for x in spots}
    oi=sorted({x[0]:x for x in ois}.values())
    fund=sorted({x[0]:x for x in funding}.values())
    oi_t=[x[0] for x in oi];f_t=[x[0] for x in fund]
    rejected=collections.Counter()
    all_trades=[]
    i=200
    while i<len(fut)-1:
        sig,why=signal_at(fut,spot,i,oi,oi_t,fund,f_t)
        if sig is None:
            rejected[why]+=1
            i+=1
            continue
        trade,why2=execute_trade(fut,i,sig,fund,f_t,symbol)
        rejected["valid-signal"]+=1
        if trade:
            all_trades.append(trade)
            # don't overlap positions on same symbol
            nxt=bisect.bisect_right([b[0] for b in fut],trade["exit_ms"])
            i=max(i+1,nxt)
        else:
            rejected[why2]+=1
            i+=1
    return all_trades,dict(rejected),{"futures_15m":len(fut),"spot_15m":len(spot),
                                     "open_interest_5m":len(oi),"funding_events":len(fund)}

def stat(trades):
    n=len(trades)
    if not n:return {"trades":0,"win_rate_pct":None,"avg_r":None}
    vals=[x["net_r"] for x in trades]
    wins=sum(x>0 for x in vals)
    return {"trades":n,"wins":wins,"losses":n-wins,"win_rate_pct":round(100*wins/n,3),
            "loss_rate_pct":round(100*(n-wins)/n,3),"avg_r":round(statistics.mean(vals),5),
            "median_r":round(statistics.median(vals),5),
            "net_r_sum":round(sum(vals),4)}

def pct(arr,p):
    a=sorted(arr);x=(len(a)-1)*p;k=int(x);h=min(len(a)-1,k+1)
    return a[k]+(a[h]-a[k])*(x-k)

def montecarlo(trades):
    pool=[t["net_r"] for t in trades]
    if len(pool)<30:return None
    rng=random.Random(SEED)
    bands={j:[] for j in range(0,SIM_TRADES+1,10)}
    finals=[];maxdd=[]
    for _ in range(SIM_N):
        equity=100.;peak=100.;worst=0.
        bands[0].append(100)
        for j in range(1,SIM_TRADES+1):
            equity*=max(0.,1+RISK*rng.choice(pool))
            peak=max(peak,equity);worst=max(worst,1-equity/peak)
            if j%10==0:bands[j].append(equity)
        finals.append(equity-100);maxdd.append(100*worst)
    return {"paths":SIM_N,"trades_per_path":SIM_TRADES,"risk_pct":1,
            "profitable_pct":round(100*sum(x>0 for x in finals)/SIM_N,3),
            "loss_pct":round(100*sum(x<0 for x in finals)/SIM_N,3),
            "median_return_pct":round(pct(finals,.5),3),
            "p05_return_pct":round(pct(finals,.05),3),
            "p95_return_pct":round(pct(finals,.95),3),
            "p95_drawdown_pct":round(pct(maxdd,.95),3),
            "bands":[{"trades":j,"p05":round(pct(v,.05),3),
                      "median":round(pct(v,.5),3),
                      "p95":round(pct(v,.95),3)} for j,v in bands.items()],
            "seed":SEED}

def plot(trades,mc):
    try:
        import matplotlib
        matplotlib.use("Agg")
        import matplotlib.pyplot as plt
    except ImportError:
        return "matplotlib missing"
    if mc:
        b=mc["bands"]
        x=[a["trades"] for a in b]
        fig,ax=plt.subplots(figsize=(10,5.6))
        ax.fill_between(x,[a["p05"] for a in b],[a["p95"] for a in b],alpha=.25,label="5%-95%")
        ax.plot(x,[a["median"] for a in b],label="Median")
        ax.axhline(100,linestyle="--",label="Initial 100")
        ax.set(title="PNZ 15m Fibonacci 0.618 | 10,000 bootstrap paths",
               xlabel="Completed trades",ylabel="Equity index")
        ax.legend();fig.tight_layout();fig.savefig(OUT/"equity_10000.png",dpi=160);plt.close(fig)
    if trades:
        r=[t["net_r"] for t in trades]
        fig,ax=plt.subplots(figsize=(10,5.6))
        ax.hist(r,bins=55)
        ax.set(title="Observed historical executed day trades | net R",
               xlabel="Net R after assumptions",ylabel="Trades")
        fig.tight_layout();fig.savefig(OUT/"historical_trade_results.png",dpi=160);plt.close(fig)
    return "charts saved"

def all_days():
    start=dt.date(2026,9,1);end=dt.date(2026,12,1)
    while start<end:
        yield start.isoformat()
        start+=dt.timedelta(days=1)

def main():
    # Dataset universe FIXED before viewing new outcomes; includes all 12, not three hand-picked winners.
    tasks=[(s,k,m) for s in SYMBOLS for m in MONTHS for k in ("fut","spot","fund")]
    tasks += [(s,"oi",d) for s in SYMBOLS for d in all_days()]
    raw={s:{"fut":[],"spot":[],"oi":[],"fund":[]} for s in SYMBOLS}
    fails=[]
    print(f"PNZ_15M Starting {len(tasks)} archive downloads, {len(SYMBOLS)} symbols, 91 days, 15m only",flush=True)
    with concurrent.futures.ThreadPoolExecutor(max_workers=20) as ex:
        fs={ex.submit(task,*args):args for args in tasks}
        n=0
        for future in concurrent.futures.as_completed(fs):
            s,k,m,txt,error=future.result()
            n+=1
            if error:
                fails.append({"symbol":s,"dataset":k,"date":m,"error":error})
            else:
                if k in ("fut","spot"):raw[s][k].extend(parse_bars(txt))
                elif k=="oi":raw[s][k].extend(parse_oi(txt))
                else:raw[s][k].extend(parse_funding(txt))
            if n%200==0:
                print(f"PNZ_15M archive progress {n}/{len(tasks)}, failed {len(fails)}",flush=True)
    trades=[];rejected={};coverage={}
    for s in SYMBOLS:
        series=raw[s]
        new,rej,cov=backtest_one(s,series["fut"],series["spot"],series["oi"],series["fund"])
        rejected[s]=rej;coverage[s]=cov;trades+=new
        print(f"PNZ_15M {s}: {cov}, executed {len(new)}, signals {rej.get('valid-signal',0)}",flush=True)
    mc=montecarlo(trades)
    result={
        "status":"complete" if mc else "insufficient historical trades for 10000 empirical bootstrap paths",
        "source":"Binance Vision futures and spot klines 15m, daily 5m OI, monthly settled funding; NOT TradingView",
        "months":MONTHS,"symbols_requested":SYMBOLS,
        "coverage":coverage,"failures_count":len(fails),"failures_sample":fails[:30],
        "observed":stat(trades),
        "by_symbol":{s:stat([t for t in trades if t["symbol"]==s]) for s in SYMBOLS},
        "signal_diagnostics":rejected,
        "montecarlo":mc,
        "rules":{
            "timeframe":"15m","day_timezone":"Asia/Taipei","long_only":True,
            "signal":"20-candle range low sweep, 3-candle reclaim, volume >=1.5x",
            "trend":"EMA20 > EMA50, close > EMA50 on 15m",
            "futures_spot_cvd":"net taker-buy quote delta last 3 closed bars must both be positive",
            "open_interest":"45-min growth >0 using 5m archive 10-min reporting embargo",
            "funding":"last settled funding <= +0.03%, NOT next future funding",
            "limit":"fib 0.618 retracement from sweep low to impulse high, limit valid 4 bars",
            "no_fill":"excluded from trade win rate, counted in diagnostics",
            "stop":"sweep low minus 0.1%",
            "take_profit":"nearest pre-existing confirmed 15m swing-high resistance minus 0.1%; RR >=1.5 pretrade",
            "exit":"stop/target or at latest last 15m candle of Taipei calendar day",
            "same_bar":"stop assumed first; target not credited on fill candle",
            "assumed_fee_each_side_pct":FEE*100,
            "assumed_slippage_each_side_pct":SLIPPAGE*100,
            "funding_payment":"settled funding during position approximated using entry notional",
            "risk_per_trade_pct":1,"max_notional_per_equity":MAX_NOTIONAL_MULTIPLE,
            "max_concurrent_positions":"only prevents overlap per symbol, not cross-asset",
        },
        "limitations":[
            "No TradingView Strategy Tester run.",
            "Not 10000 independent historical trades; bootstrap draws 100 trades/path from observed trades with replacement.",
            "Results from only 12 fixed Binance pairs, September-November 2026, survivorship and market-regime bias.",
            "OI CSV timestamp shifted by 2026 Binance labeling issues; 10m embargo reduces but cannot eliminate lookahead risk.",
            "Intrabar fill order of limit, stop, target not known from 15m OHLC; assumes stop-first and disallows same-entry-bar target.",
            "Spot/futures CVD is taker-buy proxy from bars, not tick-by-tick exchange order-flow CVD.",
            "Funding filter uses last settled rate, not predicted funding; actual exchange fees may differ.",
            "Per-trade 1% risk is approximate with gaps, stop slippage, and funding.",
            "No out-of-sample or walk-forward validation; correlated coins can create overlapping market risk.",
        ],
    }
    with (OUT/"report.json").open("w") as f:json.dump(result,f,indent=2)
    if trades:
        with (OUT/"trades.csv").open("w",newline="") as f:
            w=csv.DictWriter(f,fieldnames=trades[0].keys());w.writeheader();w.writerows(trades)
    print("PNZ_15M CHARTS",plot(trades,mc),flush=True)
    concise={k:result[k] for k in ("status","months","observed","by_symbol","montecarlo","failures_count")}
    print("PNZ_15M_RESULT="+json.dumps(concise,separators=(",",":")),flush=True)
    print("PNZ_15M_DIAGNOSTIC="+json.dumps(rejected,separators=(",",":")),flush=True)

if __name__=="__main__":
    main()
