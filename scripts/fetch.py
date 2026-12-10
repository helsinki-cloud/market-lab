#!/usr/bin/env python3
"""market-lab 데이터 수집기

GitHub Actions에서 매일 실행되어 docs/data/prices.json, docs/data/features.json 을 만든다.

데이터 소스
- ETF 가격: Tiingo (TIINGO_API_KEY 있을 때). 없으면 yfinance로 대체.
- 원/달러, 원유, VIX, 금리, 달러지수: FRED (FRED_API_KEY 있으면 API, 없으면 공개 CSV).

레버리지 ETF는 상장 전 구간을 기초 1배 ETF의 일간 수익률로 '합성'해 이어 붙인다.
합성 공식(일간): L * (기초수익률 + 기초보수/252) - (L-1) * 단기금리/252 - 레버리지보수/252
"""
from __future__ import annotations

import io
import json
import math
import os
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd
import requests

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "docs" / "data"

# ticker: (표시이름, 기초 ETF(합성용), 배수, 연 보수 %)
# 보수는 근사치이며 합성 구간 계산에만 쓰인다.
ETFS: dict[str, tuple[str, str | None, int, float]] = {
    "QQQ": ("나스닥100 1배", None, 1, 0.20),
    "QLD": ("나스닥100 2배", "QQQ", 2, 0.95),
    "TQQQ": ("나스닥100 3배", "QQQ", 3, 0.84),
    "SPY": ("S&P500 1배 (SPY)", None, 1, 0.0945),
    "VOO": ("S&P500 1배 (VOO)", "SPY", 1, 0.03),
    "SSO": ("S&P500 2배", "SPY", 2, 0.89),
    "UPRO": ("S&P500 3배", "SPY", 3, 0.91),
    "DIA": ("다우존스 1배", None, 1, 0.16),
    "DDM": ("다우존스 2배", "DIA", 2, 0.95),
    "UDOW": ("다우존스 3배", "DIA", 3, 0.95),
}
ASSETS: dict[str, str] = {"GLD": "금 (GLD)", "SLV": "은 (SLV)"}

FRED: dict[str, str] = {
    "KRW": "DEXKOUS",      # 원/달러 환율 (원)
    "WTI": "DCOILWTICO",   # WTI 원유 ($/배럴)
    "VIX": "VIXCLS",       # VIX
    "DGS10": "DGS10",      # 미 10년 국채금리 (%)
    "T10Y2Y": "T10Y2Y",    # 10년-2년 금리차 (%p)
    "DFF": "DFF",          # 연방기금 실효금리 (%) - 합성용 차입비용
    "USD": "DTWEXBGS",     # 달러지수 (Broad)
}

BASES = ["QQQ", "SPY", "DIA"]  # 유사국면 기준 지수
WINDOWS = [20, 60, 120, 224]

SESSION = requests.Session()
SESSION.headers["User-Agent"] = "market-lab/1.0 (personal research)"
SECRETS: list[str] = []  # 로그에서 가릴 키


def redact(s: str) -> str:
    for k in SECRETS:
        if k:
            s = s.replace(k, "***")
    return s


def log(*a):
    print(*(redact(str(x)) for x in a), flush=True)


def get(url: str, params: dict | None = None, tries: int = 3) -> requests.Response:
    last = None
    for k in range(tries):
        try:
            r = SESSION.get(url, params=params, timeout=60)
            if r.status_code == 429:
                time.sleep(10 * (k + 1))
                continue
            r.raise_for_status()
            return r
        except Exception as e:  # noqa: BLE001
            last = e
            time.sleep(3 * (k + 1))
    raise RuntimeError(redact(f"요청 실패: {url} ({last})"))


# ---------------------------------------------------------------- 가격 수집
def from_tiingo(ticker: str, key: str) -> pd.DataFrame:
    r = get(
        f"https://api.tiingo.com/tiingo/daily/{ticker}/prices",
        {"startDate": "1990-01-01", "token": key},
    )
    df = pd.DataFrame(r.json())
    if df.empty:
        raise RuntimeError(f"{ticker}: 빈 응답")
    df["date"] = pd.to_datetime(df["date"], utc=True).dt.tz_localize(None).dt.normalize()
    df = df.set_index("date").sort_index()
    return pd.DataFrame(
        {
            "c": df["close"].astype(float),          # 실제 종가 (분할 미반영)
            "a": df["adjClose"].astype(float),       # 배당·분할 반영 종가
            "div": df["divCash"].astype(float),
            "split": df["splitFactor"].astype(float),
        }
    )


def from_yahoo(ticker: str) -> pd.DataFrame:
    import yfinance as yf

    h = yf.Ticker(ticker).history(period="max", auto_adjust=False, actions=True)
    if h.empty:
        raise RuntimeError(f"{ticker}: 빈 응답")
    h.index = pd.to_datetime(h.index).tz_localize(None).normalize()
    # yfinance의 Close는 이미 분할 반영 → split 은 1로 둔다
    return pd.DataFrame(
        {
            "c": h["Close"].astype(float),
            "a": h["Adj Close"].astype(float),
            "div": h.get("Dividends", 0.0),
            "split": 1.0,
        }
    ).sort_index()


def fetch_price(ticker: str, key: str | None) -> tuple[pd.DataFrame, str]:
    if key:
        try:
            return from_tiingo(ticker, key), "tiingo"
        except Exception as e:  # noqa: BLE001
            log(f"  Tiingo 실패 → yfinance로 재시도: {e}")
    return from_yahoo(ticker), "yahoo"


def fetch_fred(series: str, key: str | None) -> pd.Series:
    if key:
        r = get(
            "https://api.stlouisfed.org/fred/series/observations",
            {"series_id": series, "api_key": key, "file_type": "json"},
        )
        obs = r.json()["observations"]
        s = pd.Series(
            pd.to_numeric([o["value"] for o in obs], errors="coerce"),
            index=pd.to_datetime([o["date"] for o in obs]),
        )
    else:
        r = get("https://fred.stlouisfed.org/graph/fredgraph.csv", {"id": series})
        df = pd.read_csv(io.StringIO(r.text))
        s = pd.Series(
            pd.to_numeric(df.iloc[:, 1], errors="coerce").values,
            index=pd.to_datetime(df.iloc[:, 0]),
        )
    return s.dropna().sort_index()


ECOS_FX_TABLE = "731Y001"  # 주요국 통화의 대원화환율 (일별)


def fetch_ecos_krw(key: str) -> pd.Series:
    """한국은행 ECOS 원/미국달러 매매기준율 (일별).
    항목코드는 통계표의 항목 목록에서 '미국달러'를 찾아 쓴다 (없으면 0000001)."""
    base = "https://ecos.bok.or.kr/api"
    item = "0000001"
    try:
        r = get(f"{base}/StatisticItemList/{key}/json/kr/1/200/{ECOS_FX_TABLE}")
        rows = r.json().get("StatisticItemList", {}).get("row", [])
        for row in rows:
            name = str(row.get("ITEM_NAME", ""))
            if "미국달러" in name and "매매기준율" in name:
                item = row["ITEM_CODE"]
                break
        else:
            for row in rows:
                if "미국달러" in str(row.get("ITEM_NAME", "")):
                    item = row["ITEM_CODE"]
                    break
        names = {row.get("ITEM_CODE"): row.get("ITEM_NAME") for row in rows}
        log(f"  ECOS 항목: {item} = {names.get(item, '(목록에서 못 찾음, 기본값 사용)')}")
    except Exception as e:  # noqa: BLE001
        log(f"  ECOS 항목 목록 조회 실패, 기본 항목 {item} 사용: {e}")

    end = datetime.now(timezone.utc).strftime("%Y%m%d")
    out: dict[pd.Timestamp, float] = {}
    start, step = 1, 10000
    while True:
        url = f"{base}/StatisticSearch/{key}/json/kr/{start}/{start + step - 1}/{ECOS_FX_TABLE}/D/19900101/{end}/{item}"
        js = get(url).json()
        if "StatisticSearch" not in js:
            msg = js.get("RESULT", {}).get("MESSAGE", str(js)[:200])
            if out:
                break
            raise RuntimeError(f"ECOS 응답 오류: {msg}")
        blk = js["StatisticSearch"]
        for row in blk.get("row", []):
            v = pd.to_numeric(str(row.get("DATA_VALUE", "")).replace(",", ""), errors="coerce")
            if pd.notna(v):
                out[pd.to_datetime(row["TIME"], format="%Y%m%d")] = float(v)
        total = int(blk.get("list_total_count", 0))
        start += step
        if start > total:
            break
    s = pd.Series(out).sort_index()
    if s.empty:
        raise RuntimeError("ECOS 데이터 없음")
    med = float(s.tail(250).median())
    if not (500 < med < 3000):
        raise RuntimeError(f"ECOS 값이 원/달러 범위가 아님 (최근 중앙값 {med})")
    return s


# ---------------------------------------------------------------- 합성
def synthesize(real: pd.DataFrame, base_a: pd.Series, lev: int, er_lev: float,
               er_base: float, dff: pd.Series) -> tuple[pd.DataFrame, int | None]:
    """real: 달력에 맞춰진 해당 ETF. 상장 전 구간을 base 수익률로 채운다.
    반환: (채워진 DataFrame, 실데이터 시작 위치)"""
    df = real.copy()
    a = df["a"].to_numpy(dtype=float, copy=True)
    c = df["c"].to_numpy(dtype=float, copy=True)
    first = np.flatnonzero(~np.isnan(a))
    if len(first) == 0:
        return df, None
    p = int(first[0])
    b = base_a.to_numpy(dtype=float)
    rf = (dff.to_numpy(dtype=float) / 100.0)
    rf = np.where(np.isnan(rf), 0.0, rf)
    for i in range(p, 0, -1):
        if np.isnan(b[i]) or np.isnan(b[i - 1]) or b[i - 1] <= 0:
            break
        rb = b[i] / b[i - 1] - 1.0
        r = lev * (rb + er_base / 100 / 252) - (lev - 1) * rf[i] / 252 - er_lev / 100 / 252
        r = max(r, -0.99)
        a[i - 1] = a[i] / (1 + r)
        c[i - 1] = c[i] / (1 + r)
    df["a"] = a
    df["c"] = c
    df["div"] = df["div"].where(df.index >= df.index[p], 0.0)
    df["split"] = df["split"].where(df.index >= df.index[p], 1.0)
    return df, p


# ---------------------------------------------------------------- 직렬화
def num(x, sig: int = 6):
    if x is None:
        return None
    try:
        f = float(x)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(f):
        return None
    return float(f"{f:.{sig}g}")


def arr(s: pd.Series, sig: int = 6) -> list:
    return [num(v, sig) for v in s.to_numpy()]


def sparse(s: pd.Series, skip: float) -> dict:
    out = {}
    for i, v in enumerate(s.to_numpy(dtype=float)):
        if math.isfinite(v) and abs(v - skip) > 1e-12:
            out[str(i)] = num(v, 8)
    return out


# ---------------------------------------------------------------- 메인
def main() -> int:
    tkey = os.environ.get("TIINGO_API_KEY", "").strip() or None
    fkey = os.environ.get("FRED_API_KEY", "").strip() or None
    ekey = os.environ.get("ECOS_API_KEY", "").strip() or None
    SECRETS.extend([k for k in (tkey, fkey, ekey) if k])
    log(f"Tiingo 키: {'있음' if tkey else '없음(yfinance 사용)'} / FRED 키: {'있음' if fkey else '없음(공개 CSV 사용)'}"
        f" / ECOS 키: {'있음' if ekey else '없음(원/달러는 FRED 사용)'}")

    raw: dict[str, pd.DataFrame] = {}
    sources: dict[str, str] = {}
    for t in list(ETFS) + list(ASSETS):
        log(f"가격 수집: {t}")
        try:
            raw[t], sources[t] = fetch_price(t, tkey)
            log(f"  {raw[t].index[0].date()} ~ {raw[t].index[-1].date()} ({len(raw[t])}행, {sources[t]})")
        except Exception as e:  # noqa: BLE001
            log(f"  실패: {e}")
        time.sleep(0.5)

    for must in BASES:
        if must not in raw:
            log(f"필수 종목 {must} 수집 실패 → 중단 (기존 데이터 유지)")
            return 1

    macro_raw: dict[str, pd.Series] = {}
    for name, sid in FRED.items():
        log(f"FRED 수집: {name} ({sid})")
        try:
            macro_raw[name] = fetch_fred(sid, fkey)
            log(f"  {macro_raw[name].index[0].date()} ~ {macro_raw[name].index[-1].date()}")
        except Exception as e:  # noqa: BLE001
            log(f"  실패: {e}")

    # 원/달러: ECOS(서울 매매기준율)를 우선, 빈 구간은 FRED(뉴욕 정오)로 보완
    krw_source = "FRED DEXKOUS" if "KRW" in macro_raw else None
    if ekey:
        log("ECOS 수집: 원/미국달러 매매기준율")
        try:
            ecos = fetch_ecos_krw(ekey)
            log(f"  {ecos.index[0].date()} ~ {ecos.index[-1].date()} ({len(ecos)}행)")
            macro_raw["KRW"] = ecos.combine_first(macro_raw["KRW"]) if "KRW" in macro_raw else ecos
            krw_source = "한국은행 ECOS 매매기준율" + (" (+FRED 보완)" if krw_source else "")
        except Exception as e:  # noqa: BLE001
            log(f"  ECOS 실패 → FRED 원/달러 사용: {e}")

    # 거래일 달력: 기준 3종목 날짜의 합집합
    cal = raw["SPY"].index.union(raw["QQQ"].index).union(raw["DIA"].index)
    cal = cal[cal >= pd.Timestamp("1993-01-29")]
    cal = cal.unique().sort_values()
    n = len(cal)

    def align(df: pd.DataFrame) -> pd.DataFrame:
        d = df[~df.index.duplicated(keep="last")].reindex(cal)
        d["c"] = d["c"].ffill(limit=5)
        d["a"] = d["a"].ffill(limit=5)
        d["div"] = d["div"].fillna(0.0)
        d["split"] = d["split"].fillna(1.0)
        return d

    macro = {}
    for name, s in macro_raw.items():
        s = s[~s.index.duplicated(keep="last")]
        macro[name] = s.reindex(cal.union(s.index)).ffill(limit=15).reindex(cal)
    dff = macro.get("DFF", pd.Series(np.nan, index=cal))

    aligned = {t: align(df) for t, df in raw.items()}

    tickers_out = {}
    for t, (label, base, lev, er) in ETFS.items():
        if t not in aligned:
            continue
        d = aligned[t]
        first_real_pos = int(np.flatnonzero(~d["a"].isna().to_numpy())[0])
        if base and base in aligned:
            d, _ = synthesize(d, aligned[base]["a"], lev, er, ETFS[base][3], dff)
        valid = np.flatnonzero(~d["a"].isna().to_numpy())
        tickers_out[t] = {
            "label": label, "base": base, "lev": lev, "er": er,
            "first": int(valid[0]), "first_real": first_real_pos,
            "c": arr(d["c"]), "a": arr(d["a"]),
            "div": sparse(d["div"], 0.0), "split": sparse(d["split"], 1.0),
            "source": sources.get(t),
        }
        aligned[t] = d
    for t, label in ASSETS.items():
        if t not in aligned:
            continue
        d = aligned[t]
        valid = np.flatnonzero(~d["a"].isna().to_numpy())
        tickers_out[t] = {
            "label": label, "base": None, "lev": 1, "er": None,
            "first": int(valid[0]), "first_real": int(valid[0]),
            "c": arr(d["c"]), "a": arr(d["a"]),
            "div": sparse(d["div"], 0.0), "split": sparse(d["split"], 1.0),
            "source": sources.get(t),
        }

    # ---------------- 유사국면 지표
    feats: dict[str, pd.Series] = {}
    with np.errstate(divide="ignore", invalid="ignore"):
        for b in BASES:
            a = aligned[b]["a"]
            lr = np.log(a / a.shift(1))
            for w in WINDOWS:
                feats[f"{b}_r{w}"] = np.log(a / a.shift(w))
            feats[f"{b}_vol20"] = lr.rolling(20).std() * math.sqrt(252)
            feats[f"{b}_dd"] = a / a.rolling(252, min_periods=200).max() - 1
        if "GLD" in aligned:
            g = aligned["GLD"]["a"]
            feats["GOLD_r60"] = np.log(g / g.shift(60))
            feats["GOLD_r224"] = np.log(g / g.shift(224))
        if "SLV" in aligned:
            s = aligned["SLV"]["a"]
            feats["SILVER_r60"] = np.log(s / s.shift(60))
        if "WTI" in macro:
            w = macro["WTI"].where(macro["WTI"] > 0)
            feats["OIL_r60"] = np.log(w / w.shift(60))
            feats["OIL_r224"] = np.log(w / w.shift(224))
        if "KRW" in macro:
            k = macro["KRW"]
            feats["KRW_r60"] = np.log(k / k.shift(60))
        if "USD" in macro:
            u = macro["USD"]
            feats["USD_r60"] = np.log(u / u.shift(60))
        if "VIX" in macro:
            feats["VIX_lvl"] = np.log(macro["VIX"])
        if "DGS10" in macro:
            feats["DGS10_lvl"] = macro["DGS10"]
            feats["DGS10_chg60"] = macro["DGS10"] - macro["DGS10"].shift(60)
        if "T10Y2Y" in macro:
            feats["T10Y2Y_lvl"] = macro["T10Y2Y"]

    OUT.mkdir(parents=True, exist_ok=True)
    updated = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    prices = {
        "updated": updated,
        "dates": [d.strftime("%Y-%m-%d") for d in cal],
        "tickers": tickers_out,
        "macro": {k: arr(v) for k, v in macro.items()},
        "krw_source": krw_source,
    }
    features = {
        "updated": updated,
        "n": n,
        "cols": {k: arr(v, 5) for k, v in feats.items()},
    }
    (OUT / "prices.json").write_text(json.dumps(prices, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    (OUT / "features.json").write_text(json.dumps(features, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    log(f"완료: {n}거래일 ({cal[0].date()} ~ {cal[-1].date()}), 종목 {len(tickers_out)}개, 지표 {len(feats)}개")
    return 0


if __name__ == "__main__":
    sys.exit(main())
