#!/usr/bin/env python3
"""Management interviews on Indian business TV (YouTube), matched to listed companies. Stdlib only.

Usage: interviews.py SITE_DIR [--budget SECONDS]
  reads   SITE_DIR/data/cc_index.json            the listed universe (symbol, name, ...) used by the Concalls page
  updates SITE_DIR/data/interviews.json          [[symbol, published ISO, video id, channel code, title], ...] newest first
          SITE_DIR/data/interviews_state.json    per-channel progress (newest seen, backfill page token)

Source:
  YOUTUBE_API_KEY set  -> YouTube Data API v3, each channel's uploads playlist (1 quota unit per 50 videos). New videos
                          every run; on first use it also walks back BACKFILL_DAYS, resuming across runs (page budget).
  otherwise            -> the channels' public RSS feeds (only the latest 15 videos each), so it only collects going forward.

A video counts when its title names a listed company AND carries a management cue (CEO, MD, CFO, Chairman, Founder, ...).
Company names are matched longest-first on word boundaries; well-known short forms (L&T, HUL, SBI, Paytm ...) are added by
hand, and an all-caps symbol (BEML, IRCTC) counts when it appears in capitals in a title that isn't itself shouted.
"""
import datetime as dt, json, os, re, sys, time, urllib.parse, urllib.request, xml.etree.ElementTree as ET

CHANNELS = {   # code: (name, channel id)
    "cnbc": ("CNBC-TV18", "UCmRbHAgG2k2vDUvb3xsEunQ"),
    "etnow": ("ET Now", "UCI_mwTKUhicNzFrhm33MzBQ"),
    "ndtvp": ("NDTV Profit", "UC3uJIdRFTGgLWrUziaHbzrg"),
    "zeebiz": ("Zee Business", "UCkXopQ3ubd-rnXnStZqCl2w"),
    "awaaz": ("CNBC Awaaz", "UCQIycDaLsBpMKjOCeaKUYVg"),
    "bs": ("Business Standard", "UCQsob4fGjHWhYHW0OLb6rew"),
    "mc": ("Moneycontrol", "UChftTVI0QJmyXkajQYt2tiQ"),
}
BACKFILL_DAYS = 365
KEEP_DAYS = 400
UA = "Mozilla/5.0 (MarketPulse interviews collector)"

CUE = re.compile(
    r"\b(CEO|MD|CFO|COO|CTO|CMD|MD\s*&\s*CEO|Chairman|Chairperson|Chairwoman|Vice[- ]Chairman|Founder|Co-?founder|"
    r"Managing Director|Executive Director|Whole[- ]?time Director|Joint MD|Group CEO|Group CFO|Management|Mgmt|"
    r"Top Brass|in conversation with|exclusive interview|speaks to|Says (?:Co|Company|Mgmt))\b|सीईओ|एमडी|चेयरमैन|फाउंडर|मैनेजमेंट|बातचीत|खास चर्चा",
    re.I)
CAPS_CUE = re.compile(r"\b(CEO|MD|CFO|COO|CMD)\b")   # these only count in capitals ("md" / "ed" in normal words don't)

EXTRA = {   # short forms used on TV -> symbol
    "L&T": "LT", "Larsen": "LT", "M&M": "M&M", "Mahindra & Mahindra": "M&M", "HUL": "HINDUNILVR", "Hindustan Unilever": "HINDUNILVR",
    "SBI": "SBIN", "State Bank": "SBIN", "Paytm": "PAYTM", "Zomato": "ETERNAL", "Eternal": "ETERNAL", "Blinkit": "ETERNAL",
    "Nykaa": "NYKAA", "Policybazaar": "POLICYBZR", "PB Fintech": "POLICYBZR", "LIC": "LICI", "Swiggy": "SWIGGY",
    "Maruti": "MARUTI", "Maruti Suzuki": "MARUTI", "Bajaj Finance": "BAJFINANCE", "Bajaj Finserv": "BAJAJFINSV", "Bajaj Auto": "BAJAJ-AUTO",
    "Hero MotoCorp": "HEROMOTOCO", "Hero Moto": "HEROMOTOCO", "Eicher": "EICHERMOT", "Royal Enfield": "EICHERMOT",
    "Dr Reddy's": "DRREDDY", "Dr. Reddy's": "DRREDDY", "Dr Reddy": "DRREDDY", "Sun Pharma": "SUNPHARMA", "Kotak Bank": "KOTAKBANK",
    "Kotak Mahindra Bank": "KOTAKBANK", "ICICI Bank": "ICICIBANK", "HDFC Bank": "HDFCBANK", "Axis Bank": "AXISBANK", "IndusInd": "INDUSINDBK",
    "Adani Ports": "ADANIPORTS", "Adani Enterprises": "ADANIENT", "Adani Green": "ADANIGREEN", "Adani Power": "ADANIPOWER",
    "JSW Steel": "JSWSTEEL", "Tata Steel": "TATASTEEL", "Tata Power": "TATAPOWER", "Tata Consumer": "TATACONSUM", "Tata Elxsi": "TATAELXSI",
    "Tata Motors": "TATAMOTORS", "Wipro": "WIPRO", "HCLTech": "HCLTECH", "HCL Tech": "HCLTECH", "Tech Mahindra": "TECHM", "LTIMindtree": "LTIM",
    "IndiGo": "INDIGO", "InterGlobe": "INDIGO", "Jio Financial": "JIOFIN", "Vodafone Idea": "IDEA", "Bharti Airtel": "BHARTIARTL",
    "Airtel": "BHARTIARTL", "Asian Paints": "ASIANPAINT", "Ultratech": "ULTRACEMCO", "UltraTech": "ULTRACEMCO", "Grasim": "GRASIM",
    "Apollo Hospitals": "APOLLOHOSP", "Max Healthcare": "MAXHEALTH", "Info Edge": "NAUKRI", "Naukri": "NAUKRI", "Delhivery": "DELHIVERY",
    "Titan": "TITAN", "RIL": "RELIANCE", "Reliance Industries": "RELIANCE", "ONGC": "ONGC", "Ola Electric": "OLAELEC", "Mamaearth": "HONASA", "Honasa": "HONASA", "Dixon": "DIXON", "Dmart": "DMART", "DMart": "DMART", "Avenue Supermarts": "DMART",
}
CAPS_STOP = {"LIVE", "CEO", "CFO", "COO", "CMD", "IPO", "GDP", "RBI", "SEBI", "NSE", "FII", "DII", "USA", "UK", "US", "EU", "AGI",
             "AI", "EV", "IT", "FMCG", "PSU", "NEWS", "TV", "MD", "ED", "Q1", "Q2", "Q3", "Q4", "FY", "GST", "UPI", "NBFC", "OMC", "PLI",
             "NEW", "BIG", "TOP", "BUY", "SELL", "HOLD", "WATCH", "OUT", "ALL", "ONE", "FIRST", "BEST", "GOLD", "POWER", "INDIA", "BANK",
             "MARKET", "STOCK", "STOCKS", "NIFTY", "SENSEX", "TRUMP", "IRAN", "CHINA", "WAR", "OIL"}
NAME_STOP = {"take", "focus", "plan", "prime", "vision", "future", "trust", "value", "bliss", "india"}
OK_NEXT = {"Founder", "Chairman", "Chairperson", "Management", "Mgmt", "Shares", "Share", "Stock", "Results", "On", "Says", "Group",
           "Boss", "President", "Promoter", "Exclusive", "Earnings", "Order", "Orders", "Deal", "Plans", "Outlook", "Guidance", "Q", "Ltd", "Q1", "Q2", "Q3", "Q4",
           "Limited", "Top", "Executive", "Managing", "Director", "Co", "Cofounder", "In", "To", "And", "Is", "Ka", "Ke", "Ki"}
POSSESSIVE = re.compile(r"['’]s\s+(?:[A-Z][A-Za-z.]+\s+){1,3}(?:On|on|Says|says|Explains|Speaks|Shares|Decodes|Talks)\b|['’]s\s+(?:[A-Z][A-Za-z.]+\s+){0,2}[A-Z][A-Za-z.]+\s*:")
SUFFIX = re.compile(r"[\s,]*(?:\b(?:Limited|Ltd\.?|Pvt|Private)|\(India\)|\(I\))\s*\.?$", re.I)


def clean_name(n):
    n = re.sub(r"\s+", " ", n.replace("&amp;", "&")).strip()
    for _ in range(3):
        n = SUFFIX.sub("", n).strip(" .,")
    n = re.sub(r"^The\s+", "", n, flags=re.I)
    return n


def build_matcher(companies):
    """companies: [[symbol, name, ...]]. Returns match(text) -> [symbols]."""
    names = {}
    syms = {c[0] for c in companies}
    for c in companies:
        s, n = c[0], clean_name(c[1])
        if len(n) >= 4 and len(n.split()) >= 1:
            names.setdefault(n.lower(), s)
            n2 = re.sub(r"\s+(Industries|Corporation|Corp|Company|Co|Enterprises|Technologies|Holdings)$", "", n, flags=re.I)
            # shortened forms only when still distinctive (2+ words, or a single long word)
            if n2 != n and (len(n2.split()) >= 2 or len(n2) >= 7):
                names.setdefault(n2.lower(), s)
    for k, s in EXTRA.items():
        if s in syms:
            names[k.strip().lower()] = s
    keys = sorted(names, key=len, reverse=True)
    rx = re.compile(r"(?<![\w&])(" + "|".join(re.escape(k) for k in keys) + r")(?![\w&])", re.I)
    caps = {s for s in syms if re.fullmatch(r"[A-Z]{3,10}", s) and s not in CAPS_STOP}

    def match(text, caps_ok=True, spans=False):
        found, sp = [], []
        for m in rx.finditer(text):
            s = names[m.group(1).lower()]
            if m.group(1).lower() in NAME_STOP or text[max(0, m.start() - 3):m.start()] in ("'s ", "’s "):
                continue   # "Editor's Take", "Lawyer's Take"
            if " " not in m.group(1) and (not caps_ok or not m.group(1)[0].isupper()):
                continue   # one-word names ("Take", "Trent") only in a title, and only capitalised
            if " " not in m.group(1):   # one-word name followed by another capitalised word is usually a person ("Atul Lall")
                nxt = re.match(r"\s+([A-Z][a-z]+)\b", text[m.end():])
                if nxt and nxt.group(1) not in OK_NEXT:
                    continue
            sp.append((s, m.start(), m.end()))
            if s not in found:
                found.append(s)
        words = re.findall(r"[A-Za-z]+", text)
        shouted = words and sum(w.isupper() for w in words) / len(words) > 0.5
        if caps_ok and not shouted:
            for w in re.findall(r"\b[A-Z]{3,10}\b", text):
                if w in caps and w not in found:
                    found.append(w)
            for m in re.finditer(r"\b[A-Z]{3,10}\b", text):
                if m.group(0) in caps and not any(m.start() >= a and m.end() <= b for _, a, b in sp):
                    sp.append((m.group(0), m.start(), m.end()))
        return (found, sp) if spans else found
    return match


ROLE = re.compile(r"\b(CEO|CFO|COO|CTO|CMD|MD|ED|Chairman|Chairperson|Chairwoman|Founder|Co-?founder|Managing Director|"
                  r"Executive Director|President|Promoter)\b|सीईओ|एमडी|चेयरमैन|फाउंडर")
NOT_MGMT = re.compile(r"\b(Jefferies|CLSA|Morgan Stanley|Goldman|Nomura|Macquarie|Bernstein|Citi|HSBC|UBS|Brokerage|Brokerages|Buy Call|"
                      r"Sell Call|Target Price|Analysts?|Experts?|Expert Analysis|Spotlight|Stocks? To (?:Buy|Watch|Trade)|Shares to Trade|"
                      r"Likely To|Birthday|Wedding|Celebrat\w*|Editor|Cover Story|Closing Trades?|Opening Trades?|Stocks? In News|Can The Stock|"
                      r"Market Outlook|Market Wrap|Breaking|Stock Rally|Shares? Rally|Top Gainers|Top Losers|Kya Karein|Listing|Stock Falls|Appointment|"
                      r"Transition|Leadership Change|Raid\w*|Probe|Steps? Down|Resign\w*|Award|Stock In Action|Share Price)\b", re.I)
ANCHORS = {"Anuj Singhal", "Anil Singhvi", "Latha Venkatesh", "Shereen Bhan", "Nikunj Dalmia", "Ayesha Faridi", "Sonia Shenoy",
           "Mangalam Maloo", "Prashant Nair", "Tanvir Gill", "Niraj Shah", "Swati Khandelwal", "Business News", "Breaking News",
           "Market News", "Stock Market", "Share Market", "Market Today", "Business Standard", "Zee Business", "Moneycontrol"}
PERSON_NOT = re.compile(r"Nifty|Sensex|\bStocks?\b|Market|Rally|Promo|Top Stories|Bell\b|Mantra|Trending|Breakdown|Library|Horror|"
                        r"Analysis|\bvs\.?\b|present|Present|Decoded|Explained|Bullish|Bearish|Upper Circuit|Lower Circuit|Share Price|"
                        r"Buyback|Visuals|Dead|Crash|Fire|Election|BNP|Paribas|Kotak Institutional|Securities")
PERSON_BIZ = re.compile(r"\bQ[1-4]\b|FY\d\d|Guidance|Outlook|Margins?|Revenue|EBITDA|Order|Growth|Target|Update|Plans?|Expansion|"
                        r"Demerger|Capex|Capacity|Launch|Acquisition|Strategy|Roadmap|Results")
BROKER = re.compile(r"Securities|Broking|Motilal Oswal|Nuvama|Emkay|Anand Rathi|Geojit|Angel One|IIFL|ICICI Securities|Prabhudas|"
                    r"JM Financial|Equirus|Choice International|Kotak|SBI Funds", re.I)


def classify(title, match, names_of):
    """-> symbols this video is a management interview of ([] if none). Title only."""
    found, sp = match(title, spans=True)
    if not found:
        return []
    role = ROLE.search(title)
    blank = title
    for _, a, b in sp:   # a company name is not itself a cue ("SBI Funds Management")
        blank = blank[:a] + " " * (b - a) + blank[b:]
    hit = []
    # "‘Margins To Remain Tight’: Blue Star MD ..." / "... Guidance Of ₹26,000/mt: Galaxy Surfactants | CNBC TV18"
    seg = re.search(r":\s*([^:|]+?)\s*(?:\||$)", title)
    if seg:
        for s, a, b in sp:
            if a >= seg.start(1) and b <= seg.end(1) and len(seg.group(1)) - (b - a) <= 3:
                hit.append(s)
    # "Bharat Forge's Baba Kalyani On ...", "Sun Pharma's Dilip Shanghvi: ..."
    for s, a, b in sp:
        if POSSESSIVE.match(title, b) and s not in hit:
            hit.append(s)
    # ET Now style: "Lodha Developers Confident Of ... | Q2 Earnings | Abhishek Lodha | Business News" (a person named after the story)
    if not hit and not NOT_MGMT.search(title) and not PERSON_NOT.search(title) and PERSON_BIZ.search(title):
        parts = [x.strip() for x in title.split("|")]
        if len(parts) >= 2 and any(a < len(parts[0]) for _, a, b in sp) and any(
                re.fullmatch(r"(?:[A-Z][a-z]+\.?\s?|[A-Z]\.\s?){2,3}", x) and x not in ANCHORS for x in parts[1:]):
            hit = [s for s, a, b in sp if a < len(parts[0])][:1]
    if not hit:
        if NOT_MGMT.search(title):
            return []
        m = CUE.search(blank)
        if not m:
            return []
        tok = m.group(1)
        if tok and tok.upper() in ("MD", "ED", "CEO", "CFO", "COO", "CMD", "CTO") and not CAPS_CUE.search(blank) \
                and not re.search(r"\b(CEO|CFO|CTO|CMD)\b", blank, re.I):
            return []
        hit = found[:2]
    # brokerages are mostly quoted as analysts: keep them only with an explicit executive role
    return [s for s in hit if role or not BROKER.search(names_of.get(s, ""))][:2]


def get(url, tries=3):
    for k in range(tries):
        try:
            return urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": UA}), timeout=30).read()
        except Exception as e:  # noqa: BLE001
            if k == tries - 1:
                raise
            time.sleep(2 + 3 * k)


def rss(cid):
    ns = {"a": "http://www.w3.org/2005/Atom", "yt": "http://www.youtube.com/xml/schemas/2015", "media": "http://search.yahoo.com/mrss/"}
    root = ET.fromstring(get(f"https://www.youtube.com/feeds/videos.xml?channel_id={cid}"))
    for e in root.findall("a:entry", ns):
        d = e.find("media:group/media:description", ns)
        yield dict(vid=e.findtext("yt:videoId", namespaces=ns), title=e.findtext("a:title", namespaces=ns) or "",
                   desc=(d.text if d is not None else "") or "", pub=e.findtext("a:published", namespaces=ns))


def api_page(key, cid, token=None):
    q = dict(part="snippet", maxResults=50, playlistId="UU" + cid[2:], key=key,
             fields="nextPageToken,items(snippet(title,description,publishedAt,resourceId/videoId))")
    if token:
        q["pageToken"] = token
    J = json.loads(get("https://www.googleapis.com/youtube/v3/playlistItems?" + urllib.parse.urlencode(q)))
    vids = [dict(vid=i["snippet"]["resourceId"]["videoId"], title=i["snippet"]["title"], desc=i["snippet"].get("description", ""),
                 pub=i["snippet"]["publishedAt"]) for i in J.get("items", [])]
    return vids, J.get("nextPageToken")


def main():
    site = sys.argv[1]
    budget = float(sys.argv[sys.argv.index("--budget") + 1]) if "--budget" in sys.argv else 240
    t0 = time.time()
    C = json.load(open(os.path.join(site, "data/cc_index.json")))
    match = build_matcher(C["companies"])
    names_of = {c[0]: c[1] for c in C["companies"]}
    p_out, p_st = os.path.join(site, "data/interviews.json"), os.path.join(site, "data/interviews_state.json")
    old = json.load(open(p_out)) if os.path.exists(p_out) else {"items": []}
    st = json.load(open(p_st)) if os.path.exists(p_st) else {}
    items = {r[2] + "|" + r[0]: r for r in old.get("items", [])}
    key = os.environ.get("YOUTUBE_API_KEY", "").strip()
    now = dt.datetime.now(dt.timezone.utc)
    cutoff = (now - dt.timedelta(days=BACKFILL_DAYS)).isoformat()
    seen = matched = units = 0

    def take(code, v):
        nonlocal seen, matched
        seen += 1
        for s in classify(v["title"], match, names_of):
            k = v["vid"] + "|" + s
            if k not in items:
                matched += 1
            items[k] = [s, v["pub"][:19] + "Z", v["vid"], code,
                        re.sub(r"\s+", " ", v["title"]).strip()[:160]]

    for code, (name, cid) in CHANNELS.items():
        S = st.setdefault(code, {})
        try:
            if key:
                # new uploads, down to the newest one seen last time (first time: down to BACKFILL_DAYS, 20 pages a run)
                token, newest, top, last = None, S.get("newest", ""), None, None
                for _ in range(20):
                    vids, token = api_page(key, cid, token); units += 1
                    top = top or (vids[0]["pub"] if vids else None)
                    for v in vids:
                        if v["pub"] > newest:
                            take(code, v)
                    last = vids[-1]["pub"] if vids else None
                    if not token or not vids or last <= newest or (not newest and last < cutoff):
                        break
                if top:
                    S["newest"] = max(newest, top)
                if not newest and "bf_token" not in S and not S.get("bf_done"):   # first run: carry on from here later
                    if token and last and last >= cutoff:
                        S["bf_token"] = token
                    else:
                        S["bf_done"] = True
                # backfill: older pages until BACKFILL_DAYS back, resuming from the saved page
                while not S.get("bf_done") and S.get("bf_token") and time.time() - t0 < budget:
                    vids, nxt = api_page(key, cid, S["bf_token"]); units += 1
                    for v in vids:
                        take(code, v)
                    S["bf_token"] = nxt
                    if not nxt or not vids or vids[-1]["pub"] < cutoff:
                        S["bf_done"] = True
                        S.pop("bf_token", None)
                S["src"] = "api"
            else:
                for v in rss(cid):
                    take(code, v)
                S["src"] = "rss"
        except Exception as e:  # noqa: BLE001
            print(f"WARN interviews {code}: {type(e).__name__}: {str(e)[:160]}", flush=True)
            if key and "quota" in str(e).lower():
                break

    keep = (now - dt.timedelta(days=KEEP_DAYS)).isoformat()[:19]
    rows = sorted((r for r in items.values() if r[1] >= keep), key=lambda r: r[1], reverse=True)
    out = dict(asof=now.isoformat(timespec="seconds"), src="api" if key else "rss",
               channels={k: v[0] for k, v in CHANNELS.items()}, items=rows,
               backfill_done=all(st.get(k, {}).get("bf_done") for k in CHANNELS) if key else False)
    if rows != old.get("items") or out["backfill_done"] != old.get("backfill_done") or out["src"] != old.get("src"):
        json.dump(out, open(p_out, "w"), separators=(",", ":"), ensure_ascii=False)
        json.dump(st, open(p_st, "w"), separators=(",", ":"))
        print(f"CHANGED interviews: {len(rows)} total, {matched} new, {seen} videos read, {units} API units", flush=True)
    else:
        json.dump(st, open(p_st, "w"), separators=(",", ":"))
        print(f"OK interviews: no new ({seen} videos read, {units} API units)", flush=True)


if __name__ == "__main__":
    main()
