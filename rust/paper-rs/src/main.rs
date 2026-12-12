//! Rust port of scripts/paper.py: the same paper-trading rules (1 lot; straddle, strangle, double calendar, 21/50 EMA;
//! delta-neutral rolls; 30% stop-loss), run side by side with the Python engine on the same prices.
//!
//! It is a child process of scripts/tick.py (through scripts/paper_rs.py) and speaks one JSON message per line:
//!   in  {"op":"init","state":{..}}  {"op":"plan","plans":[..]}  {"op":"seed","n","tok","c":[[t,v]..],"now"}
//!       {"op":"step","now":epoch,"open":{"NSE":bool,"MCX":bool}}  {"op":"view","now"}  {"op":"dump"}
//!   out one reply per message; during a step it may ask {"op":"quotes","toks":{exch:[tok..]}} and reads {"op":"q","q":{..}}
//! Log lines go to stderr with an "RS" prefix. `paper-rs --bench` times the option-delta routine.
//! Keep the rules in step with scripts/paper.py (the parity test, rust/paper-rs/parity.py, compares the two).
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::io::{self, BufRead, Write};
use std::time::{Duration, Instant};

const SL_PCT: f64 = 0.30;
const STRANGLE_OTM: f64 = 0.01;
const EMA_FAST: usize = 21;
const EMA_SLOW: usize = 50;
const BAR: i64 = 900;
const MIN_BARS: usize = 60;
const MAX_TRADES: usize = 20000;
const DELTA_BAND: f64 = 0.30;
const ADJ_GAP: f64 = 120.0;
const RATE: f64 = 0.065;
const MIN_GAIN: f64 = 0.05;
const IST: i64 = 19800;

fn times(mkt: &str) -> (i64, i64) {
    if mkt == "MCX" { (9 * 60 + 15, 23 * 60 + 15) } else { (9 * 60 + 20, 15 * 60 + 15) }
}
fn close_t(mkt: &str) -> i64 {
    if mkt == "MCX" { 23 * 60 + 30 } else { 15 * 60 + 30 }
}

// ------------------------------------------------------------------ dates (IST calendar days since 1970-01-01)
fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = (if y >= 0 { y } else { y - 399 }) / 400;
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + doe - 719468
}
fn civil_from_days(z: i64) -> (i64, i64, i64) {
    let z = z + 719468;
    let era = (if z >= 0 { z } else { z - 146096 }) / 146097;
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (if m <= 2 { y + 1 } else { y }, m, d)
}
fn day_iso(d: i64) -> String {
    let (y, m, dd) = civil_from_days(d);
    format!("{:04}-{:02}-{:02}", y, m, dd)
}
fn parse_day(s: &str) -> Option<i64> {
    let y: i64 = s.get(0..4)?.parse().ok()?;
    let m: i64 = s.get(5..7)?.parse().ok()?;
    let d: i64 = s.get(8..10)?.parse().ok()?;
    Some(days_from_civil(y, m, d))
}
fn today_of(now: f64) -> i64 {
    (now.floor() as i64 + IST).div_euclid(86400)
}
fn at(day: i64, minute: i64) -> f64 {
    (day * 86400 + minute * 60 - IST) as f64
}
/// Python's now.isoformat(timespec="seconds") for an IST datetime
fn iso_dt(now: f64) -> String {
    let s = now.floor() as i64 + IST;
    let r = s.rem_euclid(86400);
    format!("{}T{:02}:{:02}:{:02}+05:30", day_iso(s.div_euclid(86400)), r / 3600, r % 3600 / 60, r % 60)
}
fn parse_dt(s: &str) -> Option<f64> {
    let d = parse_day(s)?;
    if s.len() < 19 {
        return Some(at(d, 0));
    }
    let h: i64 = s.get(11..13)?.parse().ok()?;
    let mi: i64 = s.get(14..16)?.parse().ok()?;
    let se: i64 = s.get(17..19)?.parse().ok()?;
    let mut off = IST;
    if let (Some(sg), Some(oh), Some(om)) = (s.get(19..20), s.get(20..22), s.get(23..25)) {
        if sg == "+" || sg == "-" {
            let v = oh.parse::<i64>().ok()? * 3600 + om.parse::<i64>().ok()? * 60;
            off = if sg == "-" { -v } else { v };
        }
    }
    Some((d * 86400 + h * 3600 + mi * 60 + se - off) as f64)
}
/// Angel's exchFeedTime "11-Dec-2026 15:29:59" -> day (None when it does not parse, like Python's ValueError)
fn feed_day(ft: &str) -> Option<i64> {
    let head: String = ft.chars().take(11).collect();
    let p: Vec<&str> = head.split('-').collect();
    if p.len() != 3 || p[0].is_empty() || p[0].len() > 2 || p[2].len() != 4 {
        return None;
    }
    let d: i64 = p[0].parse().ok()?;
    let y: i64 = p[2].parse().ok()?;
    let mons = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
    let m = mons.iter().position(|x| *x == p[1].to_lowercase())? as i64 + 1;
    Some(days_from_civil(y, m, d))
}

/// Python's round(x, n): correctly rounded, ties to even
fn rnd(x: f64, n: usize) -> f64 {
    format!("{:.*}", n, x).parse().unwrap_or(x)
}

// ------------------------------------------------------------------ greeks
fn ncdf(x: f64) -> f64 {
    0.5 * (1.0 + libm::erf(x / std::f64::consts::SQRT_2))
}
/// Black-76 on the forward F (undiscounted), and its delta w.r.t. F
fn bs(f: f64, k: f64, t: f64, vol: f64, typ: &str) -> (f64, f64) {
    let v = vol * t.sqrt();
    let d1 = ((f / k).ln() + v * v / 2.0) / v;
    let d2 = d1 - v;
    if typ == "CE" {
        (f * ncdf(d1) - k * ncdf(d2), ncdf(d1))
    } else {
        (k * ncdf(-d2) - f * ncdf(-d1), ncdf(d1) - 1.0)
    }
}
/// Option delta from its premium: implied vol by bisection, then Black-76 (index: forward = spot * e^rT)
fn delta(spot: f64, k: f64, t: f64, price: f64, typ: &str, fut: bool) -> f64 {
    let df = (-RATE * t).exp();
    let f = if fut { spot } else { spot / df };
    let target = price / df;
    let intr = f64::max(0.0, if typ == "CE" { f - k } else { k - f });
    if target <= intr + 1e-6 {
        return if intr > 0.0 { if typ == "CE" { 1.0 } else { -1.0 } } else { 0.0 };
    }
    let (mut lo, mut hi) = (0.005, 4.0);
    for _ in 0..60 {
        let mid = (lo + hi) / 2.0;
        if bs(f, k, t, mid, typ).0 > target { hi = mid } else { lo = mid }
    }
    let d = bs(f, k, t, (lo + hi) / 2.0, typ).1;
    if fut { d * df } else { d * (f / spot) * df }
}
fn ema(vals: &[f64], n: usize) -> Vec<f64> {
    let k = 2.0 / (n as f64 + 1.0);
    let mut out = Vec::with_capacity(vals.len());
    let mut e: Option<f64> = None;
    for &v in vals {
        let x = match e { None => v, Some(p) => p + k * (v - p) };
        e = Some(x);
        out.push(x);
    }
    out
}
fn nearest(ks: &[f64], s: f64) -> Result<f64, String> {
    let mut best: Option<f64> = None;
    for &k in ks {
        if best.map_or(true, |b| (k - s).abs() < (b - s).abs()) {
            best = Some(k);
        }
    }
    best.ok_or_else(|| "empty strike list".to_string())
}

// ------------------------------------------------------------------ quotes
fn num(v: Option<&Value>) -> f64 {
    match v {
        Some(Value::Number(n)) => n.as_f64().unwrap_or(0.0),
        Some(Value::String(s)) => s.trim().parse().unwrap_or(0.0),
        _ => 0.0,
    }
}
fn nonempty(q: Option<&Value>) -> Option<&Value> {
    q.filter(|v| v.as_object().map_or(false, |o| !o.is_empty()))
}
/// Same as paper.opx: bid/ask mid when the spread is within 5%; a wide market keeps the previous mark inside [bid, ask];
/// one side empty: the previous mark, else the last trade. prev = 0 means none.
fn opx(q: Option<&Value>, prev: f64) -> f64 {
    let q = match nonempty(q) { Some(q) => q, None => return 0.0 };
    let (mut b, mut a) = (0.0, 0.0);
    if let Some(d) = q.get("depth") {
        let bp = d.get("buy").and_then(|x| x.get(0)).and_then(|x| x.get("price"));
        let sp = d.get("sell").and_then(|x| x.get(0)).and_then(|x| x.get("price"));
        if let (Some(bp), Some(sp)) = (bp, sp) {
            b = num(Some(bp));
            a = num(Some(sp));
        }
    }
    let ltp = num(q.get("ltp"));
    if b > 0.0 && a >= b {
        let mid = (a + b) / 2.0;
        if a - b <= 0.05 * mid || prev == 0.0 {
            return rnd(mid, 2);
        }
        return rnd(prev.max(b).min(a), 2);
    }
    if prev != 0.0 { prev } else { ltp }
}
fn fresh(q: Option<&Value>, today: i64) -> bool {
    let s = |k: &str| q.and_then(|q| q.get(k)).and_then(|v| v.as_str()).filter(|s| !s.is_empty());
    match feed_day(s("exchFeedTime").or_else(|| s("exchTradeTime")).unwrap_or("")) {
        Some(d) => d == today,
        None => true,
    }
}

// ------------------------------------------------------------------ state (same JSON as paper.json)
#[derive(Serialize, Deserialize, Clone, Default)]
struct Leg {
    tok: String,
    exch: String,
    sym: String,
    #[serde(rename = "type")]
    typ: String,
    strike: f64,
    expiry: String,
    side: i64,
    qty: i64,
    #[serde(default)]
    entry: f64,
    #[serde(default)]
    mark: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    exit: Option<f64>,
}

#[derive(Serialize, Deserialize, Clone, Default)]
struct Adj {
    t: String,
    spot: f64,
    before: f64,
    after: f64,
    moves: Vec<(String, f64, f64, f64, f64, f64)>,
}

#[derive(Serialize, Deserialize, Clone, Default)]
struct Pos {
    id: String,
    u: String,
    strategy: String,
    opened: String,
    day: String,
    spot: f64,
    legs: Vec<Leg>,
    qty: i64,
    premium: f64,
    #[serde(default)]
    sl: Option<f64>,
    #[serde(default)]
    mark_pnl: f64,
    #[serde(default)]
    marked: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    signal: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    booked: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    adjust: Option<Vec<Adj>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    delta: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    closed: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pnl: Option<f64>,
    #[serde(flatten)]
    extra: Map<String, Value>,
}

#[derive(Serialize, Deserialize, Clone)]
struct Cross {
    dir: String,
    t: i64,
}

#[derive(Serialize, Deserialize, Clone, Default)]
struct Ema {
    tok: String,
    #[serde(default)]
    src: String,
    #[serde(default)]
    bars: Vec<(i64, f64)>,
    #[serde(default)]
    last_eval: Option<i64>,
    #[serde(default)]
    side: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    status: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    ema21: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    ema50: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    trend: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    bar: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    close: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    last_cross: Option<Cross>,
    #[serde(flatten)]
    extra: Map<String, Value>,
}

#[derive(Serialize, Deserialize, Default)]
struct State {
    #[serde(default)]
    open: Vec<Pos>,
    #[serde(default)]
    trades: Vec<Pos>,
    #[serde(default)]
    ema: BTreeMap<String, Ema>,
    #[serde(default)]
    done: BTreeMap<String, BTreeMap<String, String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    started: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    markets: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    updated: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    rules: Option<Value>,
    #[serde(flatten)]
    extra: Map<String, Value>,
}

// ------------------------------------------------------------------ plans (built by paper.plan in Python, sent once a day)
#[derive(Deserialize)]
struct PlanIn {
    name: String,
    exps: Vec<String>,
    legs: HashMap<String, Vec<(f64, String, String, String, String)>>,
    src: HashMap<String, (String, String, String)>,
    mult: i64,
    exch: String,
    mkt: String,
}
struct Chain {
    ks: Vec<f64>,  // sorted
    ins: Vec<f64>, // Python dict order (min() over the dict breaks ties by this order)
    m: HashMap<u64, [(String, String); 2]>,
}
impl Chain {
    fn get(&self, k: f64, typ: &str) -> Option<&(String, String)> {
        self.m.get(&k.to_bits()).map(|a| &a[if typ == "CE" { 0 } else { 1 }])
    }
    fn has(&self, k: f64) -> bool {
        self.m.contains_key(&k.to_bits())
    }
}
struct Plan {
    name: String,
    exps: Vec<i64>,
    legs: HashMap<i64, Chain>,
    src: HashMap<i64, (String, String, String)>,
    mult: i64,
    exch: String,
    mkt: String,
}
fn build_plan(p: PlanIn) -> Plan {
    let mut legs = HashMap::new();
    for (e, rows) in p.legs {
        let Some(d) = parse_day(&e) else { continue };
        let ins: Vec<f64> = rows.iter().map(|r| r.0).collect();
        let mut ks = ins.clone();
        ks.sort_by(|a, b| a.partial_cmp(b).unwrap());
        let m = rows.into_iter().map(|(k, ct, cs, pt, ps)| (k.to_bits(), [(ct, cs), (pt, ps)])).collect();
        legs.insert(d, Chain { ks, ins, m });
    }
    let src = p.src.into_iter().filter_map(|(e, s)| parse_day(&e).map(|d| (d, s))).collect();
    Plan { name: p.name, exps: p.exps.iter().filter_map(|e| parse_day(e)).collect(), legs, src, mult: p.mult, exch: p.exch, mkt: p.mkt }
}
fn leg(p: &Plan, e: i64, k: f64, typ: &str, side: i64) -> Result<Leg, String> {
    let (tok, sym) = p.legs.get(&e).and_then(|c| c.get(k, typ)).ok_or_else(|| format!("no {} {} {}", p.name, k, typ))?;
    Ok(Leg { tok: tok.clone(), exch: p.exch.clone(), sym: sym.clone(), typ: typ.to_string(), strike: k, expiry: day_iso(e), side, qty: p.mult, ..Default::default() })
}
fn pnl(p: &Pos) -> f64 {
    p.legs.iter().fold(0.0, |s, l| s + l.side as f64 * (l.mark - l.entry) * l.qty as f64) + p.booked.unwrap_or(0.0)
}
fn years(e: &str, mkt: &str, now: f64) -> f64 {
    let x = at(parse_day(e).unwrap_or(0), close_t(mkt));
    (x - now).max(900.0) / (365.0 * 86400.0)
}
fn net_delta(legs: &[Leg], spot: f64, now: f64, mkt: &str) -> f64 {
    legs.iter().fold(0.0, |s, l| s + l.side as f64 * delta(spot, l.strike, years(&l.expiry, mkt, now), l.mark, &l.typ, mkt == "MCX"))
}

// ------------------------------------------------------------------ the pipe to tick.py
type Toks = BTreeMap<String, BTreeSet<String>>;
struct Io {
    lines: io::Lines<io::StdinLock<'static>>,
    out: io::Stdout,
    wait: Duration, // time spent waiting for quotes (left out of the engine's own timing)
}
impl Io {
    fn send(&mut self, v: &Value) {
        let mut o = self.out.lock();
        let _ = serde_json::to_writer(&mut o, v);
        let _ = o.write_all(b"\n");
        let _ = o.flush();
    }
    fn quotes(&mut self, toks: &Toks) -> Result<HashMap<String, Value>, String> {
        let toks: Toks = toks.iter().filter(|(_, v)| !v.is_empty()).map(|(k, v)| (k.clone(), v.clone())).collect();
        if toks.is_empty() {
            return Ok(HashMap::new());
        }
        let t0 = Instant::now();
        self.send(&json!({"op": "quotes", "toks": toks}));
        let line = self.lines.next().ok_or("quote reply missing")?.map_err(|e| e.to_string())?;
        let mut r: Value = serde_json::from_str(&line).map_err(|e| e.to_string())?;
        let mut out = HashMap::new();
        if let Value::Object(m) = r["q"].take() {
            out.extend(m);
        }
        self.wait += t0.elapsed();
        Ok(out)
    }
}

// ------------------------------------------------------------------ engine
struct Eng {
    st: State,
    plans: Vec<Plan>,
    dirty: bool,
    event: bool,
}

impl Eng {
    fn expiry(&self, i: usize, today: i64, min_dte: i64) -> Option<i64> {
        self.plans[i].exps.iter().copied().find(|&e| e - today >= min_dte)
    }

    fn close(&mut self, mut p: Pos, now: f64, reason: &str) {
        p.closed = Some(iso_dt(now));
        p.reason = Some(reason.to_string());
        for l in p.legs.iter_mut() {
            l.exit = Some(l.mark);
        }
        p.pnl = Some(rnd(pnl(&p), 2));
        eprintln!("RS PAPER close {} {} {} pnl={}", p.u, p.strategy, reason, p.pnl.unwrap_or(0.0));
        self.st.trades.push(p);
        if self.st.trades.len() > MAX_TRADES {
            let k = self.st.trades.len() - MAX_TRADES;
            self.st.trades.drain(..k);
        }
        self.dirty = true;
        self.event = true;
    }

    fn seed(&mut self, n: &str, tok: &str, c: Vec<(i64, f64)>, wall: f64) {
        if let Some(e) = self.st.ema.get_mut(n) {
            if e.tok == tok {
                let cur = (wall.floor() as i64).div_euclid(BAR) * BAR;
                let mut m: BTreeMap<i64, f64> = e.bars.iter().copied().collect();
                for (t, v) in c {
                    if t < cur {
                        m.insert(t, v);
                    }
                }
                e.bars = m.into_iter().collect();
                if e.bars.len() > 400 {
                    let k = e.bars.len() - 400;
                    e.bars.drain(..k);
                }
                self.dirty = true;
            }
        }
    }

    /// Adds the spot to the current 15-minute bar; on each newly completed bar checks for a 21/50 cross.
    fn ema_bar(&mut self, n: &str, src: &(String, String, String), spot: f64, now: f64) -> Option<&'static str> {
        if self.st.ema.get(n).map_or(true, |e| e.tok != src.1) {
            let side = self.st.ema.get(n).and_then(|e| e.side.clone());
            self.st.ema.insert(n.to_string(), Ema { tok: src.1.clone(), src: src.2.clone(), side, ..Default::default() });
        }
        let e = self.st.ema.get_mut(n).unwrap();
        let t = (now.floor() as i64).div_euclid(BAR) * BAR;
        match e.bars.last_mut() {
            Some(b) if b.0 == t => b.1 = spot,
            _ => e.bars.push((t, spot)),
        }
        if e.bars.len() > 400 {
            let k = e.bars.len() - 400;
            e.bars.drain(..k);
        }
        let done: Vec<(i64, f64)> = e.bars.iter().copied().filter(|b| b.0 < t).collect();
        if done.len() < MIN_BARS {
            e.status = Some(format!("warming up ({}/{} bars)", done.len(), MIN_BARS));
            return None;
        }
        let last = done[done.len() - 1];
        if let Some(le) = e.last_eval {
            if last.0 <= le {
                return None;
            }
        }
        let closes: Vec<f64> = done.iter().map(|b| b.1).collect();
        let (f, s) = (ema(&closes, EMA_FAST), ema(&closes, EMA_SLOW));
        let mut sig: Option<(&'static str, i64)> = None;
        if let Some(le) = e.last_eval {
            for i in 1..done.len() {
                if done[i].0 > le {
                    if f[i - 1] <= s[i - 1] && f[i] > s[i] {
                        sig = Some(("up", done[i].0));
                    } else if f[i - 1] >= s[i - 1] && f[i] < s[i] {
                        sig = Some(("down", done[i].0));
                    }
                }
            }
        }
        let (fl, sl) = (f[f.len() - 1], s[s.len() - 1]);
        e.last_eval = Some(last.0);
        e.ema21 = Some(rnd(fl, 2));
        e.ema50 = Some(rnd(sl, 2));
        e.trend = Some(if fl > sl { "up" } else { "down" }.to_string());
        e.bar = Some(last.0);
        e.close = Some(last.1);
        e.status = Some("ok".to_string());
        let out = sig.map(|(d, tt)| {
            e.last_cross = Some(Cross { dir: d.to_string(), t: tt });
            eprintln!("RS PAPER ema cross {} {} at {}", n, d, iso_dt(tt as f64));
            d
        });
        self.dirty = true;
        out
    }

    fn step(&mut self, io: &mut Io, now: f64, nse: bool, mcx: bool) -> Result<(), String> {
        let today = today_of(now);
        let tiso = day_iso(today);
        // drop stale positions first (a missed exit: workflow gap, holiday): close at the last price seen
        let open = std::mem::take(&mut self.st.open);
        let mut keep = Vec::with_capacity(open.len());
        let mut shut = Vec::new();
        for p in open {
            if p.strategy != "ema" && p.day < tiso {
                shut.push((p, "closed at last price seen (no data at exit time)"));
            } else if p.strategy == "ema" && p.legs.iter().map(|l| l.expiry.as_str()).min().map_or(false, |m| m < tiso.as_str()) {
                shut.push((p, "expired (last price seen)"));
            } else {
                keep.push(p);
            }
        }
        self.st.open = keep;
        for (p, r) in shut {
            self.close(p, now, r);
        }
        let live: Vec<usize> = (0..self.plans.len()).filter(|&i| if self.plans[i].mkt == "MCX" { mcx } else { nse }).collect();
        if live.is_empty() {
            return Ok(());
        }
        let mut src: Toks = BTreeMap::new();
        for &i in &live {
            let p = &self.plans[i];
            for e in p.exps.iter().take(3) {
                let (x, t, _) = &p.src[e];
                src.entry(x.clone()).or_default().insert(t.clone());
            }
        }
        let q1 = io.quotes(&src)?;
        let px = |q: Option<&Value>| nonempty(q).map_or(0.0, |q| num(q.get("ltp")));
        let mut ready: Vec<(usize, HashMap<i64, f64>)> = Vec::new();
        for &i in &live {
            let p = &self.plans[i];
            let sp: HashMap<i64, f64> = p.exps.iter().map(|e| (*e, px(q1.get(&p.src[e].1)))).collect();
            if let Some(e0) = p.exps.first() {
                if sp.get(e0).copied().unwrap_or(0.0) != 0.0 && fresh(q1.get(&p.src[e0].1), today) {
                    ready.push((i, sp));
                }
            }
        }
        let ready_ix: HashMap<String, usize> = ready.iter().enumerate().map(|(j, (i, _))| (self.plans[*i].name.clone(), j)).collect();
        // intended actions
        let mut wants: Vec<(usize, &'static str, Vec<Leg>, f64)> = Vec::new();
        for (i, sp) in &ready {
            let i = *i;
            let (n, mkt) = (self.plans[i].name.clone(), self.plans[i].mkt.clone());
            let (o, x) = times(&mkt);
            let (o_t, x_t) = (at(today, o), at(today, x));
            if let Some(e1) = self.expiry(i, today, 1) {
                let s1 = sp.get(&e1).copied().unwrap_or(0.0);
                if s1 != 0.0 {
                    let srce = self.plans[i].src[&e1].clone();
                    if let Some(sig) = self.ema_bar(&n, &srce, s1, now) {
                        if let Some(e) = self.st.ema.get_mut(&n) {
                            e.side = Some(if sig == "up" { "PE" } else { "CE" }.to_string());
                        }
                    }
                }
            }
            self.st.done.entry(n.clone()).or_default();
            if self.st.started.is_none() {
                self.st.started = Some(tiso.clone());
            }
            let first = self.st.started.as_deref() == Some(tiso.as_str());
            let end = if first { x_t - 1800.0 } else { (o_t + 3600.0).min(x_t) };
            if o_t <= now && now < end {
                if let Some(e) = self.expiry(i, today, if mkt == "NSE" { 0 } else { 1 }) {
                    let s = sp.get(&e).copied().unwrap_or(0.0);
                    if s != 0.0 {
                        let p = &self.plans[i];
                        let ch = p.legs.get(&e).ok_or("no chain")?;
                        let atm = nearest(&ch.ks, s)?;
                        let d = &self.st.done[&n];
                        if d.get("straddle") != Some(&tiso) {
                            wants.push((i, "straddle", vec![leg(p, e, atm, "CE", -1)?, leg(p, e, atm, "PE", -1)?], s));
                        }
                        if d.get("strangle") != Some(&tiso) {
                            let kc = nearest(&ch.ks, s * (1.0 + STRANGLE_OTM))?;
                            let kp = nearest(&ch.ks, s * (1.0 - STRANGLE_OTM))?;
                            wants.push((i, "strangle", vec![leg(p, e, kc, "CE", -1)?, leg(p, e, kp, "PE", -1)?], s));
                        }
                        let f = p.exps.iter().copied().find(|&x| x > e);
                        if let Some(f) = f {
                            if d.get("calendar") != Some(&tiso) && p.legs.get(&f).map_or(false, |c| c.has(atm)) {
                                wants.push((i, "calendar", vec![leg(p, e, atm, "CE", -1)?, leg(p, e, atm, "PE", -1)?, leg(p, f, atm, "CE", 1)?, leg(p, f, atm, "PE", 1)?], s));
                            }
                        }
                    }
                }
            }
            let side = self.st.ema.get(&n).and_then(|e| e.side.clone()).filter(|s| !s.is_empty());
            let cur = self.st.open.iter().find(|p| p.u == n && p.strategy == "ema");
            if let Some(side) = side {
                if cur.map_or(true, |c| c.legs[0].typ != side) {
                    if let Some(e) = self.expiry(i, today, 1) {
                        let s = sp.get(&e).copied().unwrap_or(0.0);
                        if s != 0.0 {
                            let p = &self.plans[i];
                            let k = nearest(&p.legs.get(&e).ok_or("no chain")?.ins, s)?;
                            wants.push((i, "ema", vec![leg(p, e, k, &side, -1)?], s));
                        }
                    }
                }
            }
        }
        // one quote call for every leg: open positions + new ones
        let mut toks: Toks = BTreeMap::new();
        for p in &self.st.open {
            if ready_ix.contains_key(&p.u) {
                for l in &p.legs {
                    toks.entry(l.exch.clone()).or_default().insert(l.tok.clone());
                }
            }
        }
        for (_, _, legs, _) in &wants {
            for l in legs {
                toks.entry(l.exch.clone()).or_default().insert(l.tok.clone());
            }
        }
        let q2 = io.quotes(&toks)?;
        // mark, stop-loss, exits, rolls
        let open = std::mem::take(&mut self.st.open);
        let mut keep = Vec::with_capacity(open.len());
        let mut shut: Vec<(usize, Pos, String)> = Vec::new(); // (order, position, reason)
        for (ord, mut p) in open.into_iter().enumerate() {
            let Some(&j) = ready_ix.get(&p.u) else {
                keep.push((ord, p));
                continue;
            };
            let (i, sp) = (&ready[j].0, &ready[j].1);
            let pl = &self.plans[*i];
            for l in p.legs.iter_mut() {
                let v = opx(q2.get(&l.tok), l.mark);
                if v > 0.0 {
                    l.mark = v;
                }
            }
            p.mark_pnl = rnd(pnl(&p), 2);
            p.marked = iso_dt(now);
            self.dirty = true;
            let x_t = at(today, times(&pl.mkt).1);
            let mut reason: Option<String> = None;
            if p.strategy == "ema" {
                let side = self.st.ema.get(&p.u).and_then(|e| e.side.clone()).filter(|s| !s.is_empty());
                if let Some(side) = side.filter(|s| *s != p.legs[0].typ) {
                    reason = Some(format!("21 EMA crossed {} 50 EMA", if side == "PE" { "above" } else { "below" }));
                } else if p.legs[0].expiry == tiso && now >= x_t {
                    reason = Some("rolled at expiry".to_string());
                }
            } else if p.mark_pnl <= -p.sl.unwrap_or(f64::INFINITY) {
                reason = Some("stop-loss".to_string());
            } else if now >= x_t {
                reason = Some("exit time".to_string());
            } else if (p.strategy == "straddle" || p.strategy == "strangle") && now < x_t - 300.0 {
                let spot = parse_day(&p.legs[0].expiry).and_then(|e| sp.get(&e)).copied().unwrap_or(0.0);
                if spot != 0.0 {
                    match adjust(io, &mut p, pl, spot, now) {
                        Ok(true) => {
                            self.dirty = true;
                            self.event = true;
                        }
                        Ok(false) => {}
                        Err(err) => eprintln!("RS WARN paper adjust {} {}: {}", p.u, p.strategy, err),
                    }
                }
            }
            match reason {
                Some(r) => shut.push((ord, p, r)),
                None => keep.push((ord, p)),
            }
        }
        self.st.open = keep.into_iter().map(|(_, p)| p).collect();
        for (_, p, r) in shut {
            self.close(p, now, &r);
        }
        // entries
        for (i, strat, mut legs, spot) in wants {
            let n = self.plans[i].name.clone();
            if strat == "ema" && self.st.open.iter().any(|p| p.u == n && p.strategy == "ema") {
                continue; // the opposite position could not be closed this tick
            }
            let prices: Vec<f64> = legs.iter().map(|l| opx(q2.get(&l.tok), 0.0)).collect();
            if !prices.iter().all(|&v| v > 0.0) {
                continue;
            }
            for (l, v) in legs.iter_mut().zip(&prices) {
                l.entry = *v;
                l.mark = *v;
            }
            let base = legs.iter().fold(0.0, |s, l| s + l.side as f64 * l.entry).abs();
            let qty = legs[0].qty;
            let msg = legs.iter().map(|l| format!("{} {}@{}", if l.side < 0 { "S" } else { "B" }, l.sym, l.entry)).collect::<Vec<_>>().join(" ");
            let mut p = Pos {
                id: format!("{}-{}-{}", n, strat, now.floor() as i64),
                u: n.clone(),
                strategy: strat.to_string(),
                opened: iso_dt(now),
                day: tiso.clone(),
                spot: rnd(spot, 2),
                legs,
                qty,
                premium: rnd(base, 2),
                sl: if strat != "ema" { Some(rnd(base * SL_PCT * qty as f64, 2)) } else { None },
                mark_pnl: 0.0,
                marked: iso_dt(now),
                ..Default::default()
            };
            if strat == "ema" {
                p.signal = self.st.ema.get(&n).and_then(|e| e.last_cross.as_ref()).map(|c| Value::String(c.dir.clone()));
            } else {
                self.st.done.entry(n.clone()).or_default().insert(strat.to_string(), tiso.clone());
            }
            eprintln!("RS PAPER open {} {} {}", n, strat, msg);
            self.st.open.push(p);
            self.dirty = true;
            self.event = true;
        }
        let mut mk = Map::new();
        for p in &self.plans {
            mk.insert(p.name.clone(), json!({"open": ready_ix.contains_key(&p.name), "exch": p.mkt}));
        }
        self.st.markets = Some(Value::Object(mk));
        self.st.updated = Some(iso_dt(now));
        Ok(())
    }

    fn view(&self, now: f64) -> Value {
        let d = day_iso(today_of(now));
        let today: Vec<&Pos> = self.st.trades.iter().filter(|t| t.closed.as_deref().map_or(false, |c| c.get(..10) == Some(d.as_str()))).collect();
        json!({"updated": self.st.updated, "open": self.st.open, "today": today})
    }

    fn dump(&mut self) -> Value {
        let lots: Map<String, Value> = self.plans.iter().map(|p| (p.name.clone(), json!(p.mult))).collect();
        self.st.rules = Some(json!({"sl_pct": SL_PCT, "delta_band": DELTA_BAND, "adjust_gap_s": ADJ_GAP as i64, "strangle_otm": STRANGLE_OTM,
            "ema": [EMA_FAST, EMA_SLOW], "bar_minutes": BAR / 60, "times": {"NSE": ["09:20", "15:15"], "MCX": ["09:15", "23:15"]},
            "lots": lots, "engine": "rust"}));
        serde_json::to_value(&self.st).unwrap_or(Value::Null)
    }
}

/// Delta-neutral roll of a short straddle / strangle (see paper.py). Ok(true) when it changed legs.
fn adjust(io: &mut Io, p: &mut Pos, pl: &Plan, spot: f64, now: f64) -> Result<bool, String> {
    let mkt = pl.mkt.as_str();
    let fut = mkt == "MCX";
    let nd = net_delta(&p.legs, spot, now, mkt);
    p.delta = Some(rnd(nd, 3));
    let last = p.adjust.as_ref().and_then(|a| a.last()).map(|a| a.t.clone()).unwrap_or_else(|| p.opened.clone());
    let last_t = parse_dt(&last).ok_or("bad time")?;
    if nd.abs() <= DELTA_BAND || now - last_t < ADJ_GAP {
        return Ok(false);
    }
    let e = parse_day(&p.legs[0].expiry).ok_or("bad expiry")?;
    let ch = match pl.legs.get(&e) {
        Some(c) if !c.ks.is_empty() => c,
        _ => return Ok(false),
    };
    let ks = &ch.ks;
    let atm = nearest(ks, spot)?;
    // nd < 0: price rose, the call is tested -> move the put up (toward ATM); nd > 0: move the call down
    let typ = if nd < 0.0 { "PE" } else { "CE" };
    let oi = p.legs.iter().position(|l| l.typ == typ).ok_or("no leg to roll")?;
    let old_k = p.legs[oi].strike;
    let mut cands: Vec<f64> = ks.iter().copied().filter(|&k| if typ == "PE" { old_k < k && k <= atm } else { atm <= k && k < old_k }).collect();
    cands.sort_by(|a, b| (a - atm).abs().partial_cmp(&(b - atm).abs()).unwrap());
    cands.truncate(40);
    let t = years(&day_iso(e), mkt, now);
    let tok = |k: f64, ty: &str| ch.get(k, ty).map(|x| x.0.clone()).ok_or_else(|| format!("no {} {}", k, ty));
    let mut best: Option<(f64, f64, f64)> = None;
    if !cands.is_empty() {
        let mut want: Toks = BTreeMap::new();
        for &k in &cands {
            want.entry(pl.exch.clone()).or_default().insert(tok(k, typ)?);
        }
        let qs = io.quotes(&want)?;
        let rest = p.legs.iter().enumerate().filter(|(j, _)| *j != oi).fold(0.0, |s, (_, l)| s + l.side as f64 * delta(spot, l.strike, t, l.mark, &l.typ, fut));
        for &k in &cands {
            let v = opx(qs.get(&tok(k, typ)?), 0.0);
            if v > 0.0 {
                let nd2 = rest - delta(spot, k, t, v, typ, fut);
                if best.map_or(true, |b| nd2.abs() < b.2.abs()) {
                    best = Some((k, v, nd2));
                }
            }
        }
    }
    let mut moves: Vec<(usize, f64, f64)>;
    let mut after: f64;
    if let Some(b) = best.filter(|b| b.2.abs() <= DELTA_BAND) {
        moves = vec![(oi, b.0, b.1)];
        after = b.2;
    } else {
        // even ATM is not enough: re-centre both legs
        let (tc, tp) = if p.strategy == "straddle" {
            (atm, atm)
        } else {
            (nearest(ks, spot * (1.0 + STRANGLE_OTM))?, nearest(ks, spot * (1.0 - STRANGLE_OTM))?)
        };
        let tgt = |ty: &str| if ty == "CE" { tc } else { tp };
        if p.legs.iter().all(|l| l.strike == tgt(&l.typ)) {
            return Ok(false);
        }
        let mut want: Toks = BTreeMap::new();
        want.entry(pl.exch.clone()).or_default().insert(tok(tc, "CE")?);
        want.entry(pl.exch.clone()).or_default().insert(tok(tp, "PE")?);
        let qs = io.quotes(&want)?;
        let mut mv = Vec::new();
        for (j, l) in p.legs.iter().enumerate() {
            let k = tgt(&l.typ);
            let v = opx(qs.get(&tok(k, &l.typ)?), 0.0);
            if v <= 0.0 {
                return Ok(false);
            }
            if l.strike != k {
                mv.push((j, k, v));
            }
        }
        let mut a = 0.0;
        for l in &p.legs {
            let (k, m) = match mv.iter().find(|x| p.legs[x.0].typ == l.typ) {
                Some(x) => (x.1, x.2),
                None => (l.strike, l.mark),
            };
            a += l.side as f64 * delta(spot, k, t, m, &l.typ, fut);
        }
        moves = mv;
        after = a;
        if let Some(b) = best {
            if b.2.abs() < after.abs() {
                // partial roll of the cheap leg beats re-centring
                moves = vec![(oi, b.0, b.1)];
                after = b.2;
            }
        }
    }
    if after.abs() > nd.abs() - MIN_GAIN {
        return Ok(false); // strikes too coarse to help: leave it
    }
    let mut done = Vec::new();
    for (j, k, v) in moves {
        let l = p.legs[j].clone();
        let booked = l.side as f64 * (l.mark - l.entry) * l.qty as f64;
        p.booked = Some(rnd(p.booked.unwrap_or(0.0) + booked, 2));
        let mut nl = leg(pl, e, k, &l.typ, l.side)?;
        nl.entry = v;
        nl.mark = v;
        p.legs[j] = nl;
        done.push((l.typ.clone(), l.strike, l.entry, l.mark, k, v));
    }
    let after = net_delta(&p.legs, spot, now, mkt);
    let txt = done.iter().map(|d| format!("{} {}->{}", d.0, d.1, d.4)).collect::<Vec<_>>().join(", ");
    p.adjust.get_or_insert_with(Vec::new).push(Adj { t: iso_dt(now), spot: rnd(spot, 2), before: rnd(nd, 3), after: rnd(after, 3), moves: done });
    p.delta = Some(rnd(after, 3));
    eprintln!("RS PAPER adjust {} {} delta {:+.2}->{:+.2} {}", p.u, p.strategy, nd, after, txt);
    Ok(true)
}

fn bench() {
    let n = 200_000;
    let t0 = Instant::now();
    let mut acc = 0.0;
    for i in 0..n {
        acc += delta(std::hint::black_box(26000.0 + (i % 100) as f64), 26100.0, 0.02, 120.5, "CE", false);
    }
    let ns = t0.elapsed().as_nanos() as f64 / n as f64;
    println!("{}", json!({"delta_ns": ns, "check": acc / n as f64}));
}

fn main() {
    if std::env::args().nth(1).as_deref() == Some("--bench") {
        bench();
        return;
    }
    let mut io = Io { lines: io::stdin().lock().lines(), out: io::stdout(), wait: Duration::ZERO };
    let mut eng = Eng { st: State::default(), plans: Vec::new(), dirty: false, event: false };
    while let Some(Ok(line)) = io.lines.next() {
        let mut m: Value = match serde_json::from_str(&line) {
            Ok(v) => v,
            Err(e) => {
                eprintln!("RS WARN bad message: {}", e);
                io.send(&json!({"op": "err", "err": e.to_string()}));
                continue;
            }
        };
        if !m.is_object() {
            io.send(&json!({"op": "err", "err": "message is not an object"}));
            continue;
        }
        let now = m["now"].as_f64().unwrap_or(0.0);
        let reply = match m["op"].as_str().unwrap_or("") {
            "init" => match serde_json::from_value::<State>(m["state"].take()) {
                Ok(s) => {
                    eng.st = s;
                    json!({"op": "ok", "open": eng.st.open.len(), "trades": eng.st.trades.len()})
                }
                Err(e) => {
                    eprintln!("RS WARN state did not load ({}); starting empty", e);
                    eng.st = State::default();
                    json!({"op": "ok", "err": e.to_string()})
                }
            },
            "plan" => match serde_json::from_value::<Vec<PlanIn>>(m["plans"].take()) {
                Ok(v) => {
                    eng.plans = v.into_iter().map(build_plan).collect();
                    json!({"op": "ok", "plans": eng.plans.len()})
                }
                Err(e) => json!({"op": "err", "err": e.to_string()}),
            },
            "seed" => {
                let c: Vec<(i64, f64)> = serde_json::from_value(m["c"].take()).unwrap_or_default();
                eng.seed(m["n"].as_str().unwrap_or(""), m["tok"].as_str().unwrap_or(""), c, now);
                json!({"op": "ok"})
            }
            "step" => {
                eng.dirty = false;
                eng.event = false;
                io.wait = Duration::ZERO;
                let t0 = Instant::now();
                let nse = m["open"]["NSE"].as_bool().unwrap_or(false);
                let mcx = m["open"]["MCX"].as_bool().unwrap_or(false);
                let r = eng.step(&mut io, now, nse, mcx);
                let ms = t0.elapsed().saturating_sub(io.wait).as_secs_f64() * 1000.0;
                if let Err(e) = &r {
                    eprintln!("RS WARN paper: {}", e);
                }
                json!({"op": "done", "ms": ms, "dirty": eng.dirty, "event": eng.event, "err": r.err()})
            }
            "view" => json!({"op": "view", "v": eng.view(now)}),
            "dump" => json!({"op": "dump", "s": eng.dump()}),
            other => json!({"op": "err", "err": format!("unknown op {}", other)}),
        };
        io.send(&reply);
    }
}
