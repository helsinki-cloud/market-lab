/* market-lab 계산 로직 (브라우저·Node 공용) */
(function (root) {
  "use strict";

  // ------------------------------------------------------------ 날짜 유틸
  function parseISO(s) { const [y, m, d] = s.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d)); }
  function toISO(dt) { return dt.toISOString().slice(0, 10); }
  function addDays(s, n) { const d = parseISO(s); d.setUTCDate(d.getUTCDate() + n); return toISO(d); }
  function daysInMonth(y, m0) { return new Date(Date.UTC(y, m0 + 1, 0)).getUTCDate(); }
  function monthTarget(y, m0, day) {
    const dd = Math.min(day, daysInMonth(y, m0));
    return toISO(new Date(Date.UTC(y, m0, dd)));
  }
  function nextMonthTarget(s, day) {
    const d = parseISO(s); let y = d.getUTCFullYear(), m = d.getUTCMonth() + 1;
    if (m > 11) { m = 0; y++; }
    return monthTarget(y, m, day);
  }
  function weekday(s) { return parseISO(s).getUTCDay(); } // 0=일
  function yearFrac(a, b) { return (parseISO(b) - parseISO(a)) / (365.25 * 864e5); }

  // 날짜 문자열 → 그 날짜 이상인 첫 인덱스
  function idxOnOrAfter(dates, s) {
    let lo = 0, hi = dates.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (dates[mid] < s) lo = mid + 1; else hi = mid; }
    return lo;
  }
  function idxOnOrBefore(dates, s) {
    const i = idxOnOrAfter(dates, s);
    if (i < dates.length && dates[i] === s) return i;
    return i - 1;
  }

  // ------------------------------------------------------------ 환율
  function fxAt(P, i) {
    const k = P.macro.KRW; if (!k) return null;
    for (let j = i; j >= 0 && j > i - 30; j--) if (k[j] != null) return k[j];
    return null;
  }

  // ------------------------------------------------------------ XIRR
  // flows: [{date:'YYYY-MM-DD', amt}] (투자 = 음수, 회수 = 양수)
  function xirr(flows) {
    if (flows.length < 2) return null;
    const t0 = flows[0].date;
    const ts = flows.map(f => yearFrac(t0, f.date));
    const f = r => flows.reduce((s, x, k) => s + x.amt / Math.pow(1 + r, ts[k]), 0);
    let lo = -0.9999, hi = 10, flo = f(lo), fhi = f(hi);
    if (!isFinite(flo) || !isFinite(fhi) || flo * fhi > 0) return null;
    for (let it = 0; it < 200; it++) {
      const mid = (lo + hi) / 2, fm = f(mid);
      if (Math.abs(fm) < 1e-7) return mid;
      if (flo * fm < 0) { hi = mid; fhi = fm; } else { lo = mid; flo = fm; }
    }
    return (lo + hi) / 2;
  }

  // ------------------------------------------------------------ 백테스트
  /*
   opts = {
     start, end,                 // 'YYYY-MM-DD'
     unit: 'shares' | 'amount',
     shares,                     // unit=shares: 1회 매수 주수
     amount, currency: 'KRW'|'USD', // unit=amount
     fractional: bool,           // 금액 매수 시 소수점 매수
     freq: 'tdays'|'cdays'|'weekly'|'monthly',
     every,                      // tdays/cdays: N
     weekday,                    // weekly: 1=월 ~ 5=금
     monthday,                   // monthly: 1~31 (없는 날은 말일)
     lump,                       // 시작일 일시금 (currency 기준, 0 가능)
     reinvest: bool, withholding: bool,
     fee,                        // 매수 수수료 % (예: 0.25)
     spread,                     // 환전 스프레드 % (예: 1.0)
     useSynthetic: bool
   }
  */
  function backtest(P, ticker, o) {
    const T = P.tickers[ticker], D = P.dates;
    if (!T) return { error: "종목 데이터 없음" };
    const firstAvail = o.useSynthetic ? T.first : T.first_real;
    let s = Math.max(idxOnOrAfter(D, o.start), firstAvail);
    const e = Math.min(idxOnOrBefore(D, o.end || D[D.length - 1]), D.length - 1);
    if (s > e) return { error: "기간 안에 데이터가 없습니다" };
    while (s <= e && T.c[s] == null) s++;
    if (s > e) return { error: "기간 안에 데이터가 없습니다" };

    const fee = (o.fee || 0) / 100, spr = (o.spread || 0) / 100;
    const wh = o.withholding ? 0.15 : 0;
    let shares = 0, leftover = 0, divCash = 0, invUSD = 0, invKRW = 0, buys = 0, divTotal = 0;
    const flowsKRW = [], flowsUSD = [];
    const out = { dates: [], valKRW: [], valUSD: [], invKRW: [], invUSD: [] };
    let worstKRW = { r: Infinity, date: null }, worstUSD = { r: Infinity, date: null };

    // 다음 매수 목표일
    let nextT = null, tcount = 0;
    const startISO = D[s];
    if (o.freq === "cdays") nextT = startISO;
    else if (o.freq === "weekly") {
      let x = startISO; while (weekday(x) !== Number(o.weekday)) x = addDays(x, 1); nextT = x;
    } else if (o.freq === "monthly") {
      const d0 = parseISO(startISO);
      const t = monthTarget(d0.getUTCFullYear(), d0.getUTCMonth(), Number(o.monthday));
      nextT = t >= startISO ? t : nextMonthTarget(startISO, Number(o.monthday));
    }

    function buy(i, budgetUSD, budgetKRW) {
      const px = T.c[i], fx = fxAt(P, i);
      if (o.unit === "shares" && budgetUSD == null) {
        const n = Number(o.shares) || 0; if (n <= 0) return;
        const cost = n * px * (1 + fee);
        shares += n; invUSD += cost;
        const krw = fx ? cost * fx * (1 + spr) : 0; invKRW += krw;
        flowsKRW.push({ date: D[i], amt: -krw }); flowsUSD.push({ date: D[i], amt: -cost });
        buys++; return;
      }
      invUSD += budgetUSD; invKRW += budgetKRW;
      flowsKRW.push({ date: D[i], amt: -budgetKRW }); flowsUSD.push({ date: D[i], amt: -budgetUSD });
      const avail = budgetUSD + leftover, unit = px * (1 + fee);
      if (o.fractional) { shares += avail / unit; leftover = 0; }
      else { const n = Math.floor(avail / unit + 1e-9); shares += n; leftover = avail - n * unit; }
      buys++;
    }
    function budget(i, amt) {
      const fx = fxAt(P, i);
      if (o.currency === "KRW") {
        if (!fx) return null;
        return [amt / (fx * (1 + spr)), amt];
      }
      return [amt, fx ? amt * fx * (1 + spr) : 0];
    }

    for (let i = s; i <= e; i++) {
      const px = T.c[i]; if (px == null) continue;
      const d = D[i];
      // 기업행위 (매수 전에 적용: 당일 매수분은 배당 대상 아님)
      const sp = T.split[i]; if (sp && shares > 0) shares *= sp;
      const dv = T.div[i];
      if (dv && shares > 0) {
        const amt = shares * dv * (1 - wh); divTotal += amt;
        if (o.reinvest) shares += amt / px; else divCash += amt;
      }
      // 일시금
      if (i === s && o.lump > 0) {
        const b = budget(i, Number(o.lump));
        if (b) { buy(i, b[0], b[1]); buys--; } // 일시금은 매수 횟수에서 제외
      }
      // 정기 매수 여부
      let doBuy = false;
      if (o.freq === "tdays") { doBuy = tcount % Math.max(1, Number(o.every) || 1) === 0; tcount++; }
      else if (nextT && d >= nextT) {
        doBuy = true;
        if (o.freq === "cdays") { const N = Math.max(1, Number(o.every) || 1); while (nextT <= d) nextT = addDays(nextT, N); }
        else if (o.freq === "weekly") { while (nextT <= d) nextT = addDays(nextT, 7); }
        else if (o.freq === "monthly") { while (nextT <= d) nextT = nextMonthTarget(nextT, Number(o.monthday)); }
      }
      if (doBuy) {
        if (o.unit === "shares") buy(i, null, null);
        else { const b = budget(i, Number(o.amount) || 0); if (b && b[0] > 0) buy(i, b[0], b[1]); }
      }
      const fx = fxAt(P, i);
      const vUSD = shares * px + leftover + divCash;
      const vKRW = fx ? vUSD * fx * (1 - spr) : null;
      out.dates.push(d); out.valUSD.push(vUSD); out.valKRW.push(vKRW);
      out.invUSD.push(invUSD); out.invKRW.push(invKRW);
      if (invKRW > 0 && vKRW != null) { const r = vKRW / invKRW - 1; if (r < worstKRW.r) worstKRW = { r, date: d }; }
      if (invUSD > 0) { const r = vUSD / invUSD - 1; if (r < worstUSD.r) worstUSD = { r, date: d }; }
    }
    const L = out.dates.length - 1;
    const endUSD = out.valUSD[L], endKRW = out.valKRW[L];
    const gainKRW = endKRW - invKRW;
    const fKRW = flowsKRW.concat([{ date: out.dates[L], amt: endKRW }]);
    const fUSD = flowsUSD.concat([{ date: out.dates[L], amt: endUSD }]);
    // 가격 자체의 최대낙폭 (기간 중)
    let peak = -Infinity, mdd = 0, mddDate = null;
    for (let i = s; i <= e; i++) { const a = T.a[i]; if (a == null) continue; if (a > peak) peak = a; const dd = a / peak - 1; if (dd < mdd) { mdd = dd; mddDate = D[i]; } }
    return {
      ticker, label: T.label, start: out.dates[0], end: out.dates[L],
      synthetic: s < T.first_real, syntheticUntil: T.first_real < D.length ? D[T.first_real] : null,
      buys, shares, leftover, divCash, divTotal,
      invUSD, invKRW, endUSD, endKRW,
      retUSD: invUSD > 0 ? endUSD / invUSD - 1 : null,
      retKRW: invKRW > 0 ? endKRW / invKRW - 1 : null,
      irrUSD: xirr(fUSD), irrKRW: xirr(fKRW),
      worstKRW: isFinite(worstKRW.r) ? worstKRW : null,
      worstUSD: isFinite(worstUSD.r) ? worstUSD : null,
      priceMDD: mdd, priceMDDDate: mddDate,
      taxKRW: Math.max(0, gainKRW - 2500000) * 0.22,
      series: out,
    };
  }

  // ------------------------------------------------------------ 유사국면
  /*
   F = features.json, P = prices.json
   opts = { cols: [...], k, gap, excludeRecent }
  */
  function findAnalogs(F, P, o) {
    const n = P.dates.length;
    const cols = o.cols.filter(c => F.cols[c]);
    if (!cols.length) return { error: "선택한 지표가 없습니다" };
    const X = cols.map(c => F.cols[c]);
    const mu = [], sd = [];
    X.forEach(x => {
      let s = 0, s2 = 0, m = 0;
      for (const v of x) if (v != null) { s += v; s2 += v * v; m++; }
      const mean = s / m; mu.push(mean); sd.push(Math.sqrt(Math.max(s2 / m - mean * mean, 1e-12)));
    });
    const ok = i => X.every(x => x[i] != null);
    let q = n - 1; while (q >= 0 && !ok(q)) q--;
    if (q < 0) return { error: "현재 시점 지표를 계산할 수 없습니다" };
    const z = (j, i) => (X[j][i] - mu[j]) / sd[j];
    const zq = cols.map((_, j) => z(j, q));
    const cand = [];
    const lastCand = q - (o.excludeRecent || 252);
    let firstValid = null;
    for (let i = 0; i <= lastCand; i++) {
      if (!ok(i)) continue;
      if (firstValid == null) firstValid = i;
      let d = 0; for (let j = 0; j < cols.length; j++) { const t = z(j, i) - zq[j]; d += t * t; }
      cand.push({ i, d: Math.sqrt(d / cols.length) });
    }
    cand.sort((a, b) => a.d - b.d);
    const picks = [], gap = o.gap || 21;
    for (const c of cand) {
      if (picks.every(p => Math.abs(p.i - c.i) >= gap)) picks.push(c);
      if (picks.length >= (o.k || 10)) break;
    }
    return {
      q, date: P.dates[q], cols, mu, sd, picks,
      poolStart: firstValid != null ? P.dates[firstValid] : null,
      poolSize: cand.length,
      values: i => cols.map(c => F.cols[c][i]),
    };
  }

  function fwdReturn(P, ticker, i, h) {
    const a = P.tickers[ticker] && P.tickers[ticker].a; if (!a) return null;
    if (i + h >= a.length || a[i] == null || a[i + h] == null) return null;
    return a[i + h] / a[i] - 1;
  }

  function summarize(vals) {
    const v = vals.filter(x => x != null).sort((a, b) => a - b);
    if (!v.length) return null;
    const med = v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2;
    return { n: v.length, med, mean: v.reduce((s, x) => s + x, 0) / v.length, min: v[0], max: v[v.length - 1], pos: v.filter(x => x > 0).length };
  }

  // ------------------------------------------------------------ 현황
  function trailing(arrv, i, h) {
    if (i - h < 0 || arrv[i] == null || arrv[i - h] == null || arrv[i - h] === 0) return null;
    return arrv[i] / arrv[i - h] - 1;
  }
  function lastIdx(arrv) { let i = arrv.length - 1; while (i >= 0 && arrv[i] == null) i--; return i; }
  function drawdown(arrv, i, look) {
    let m = -Infinity; for (let j = Math.max(0, i - look + 1); j <= i; j++) if (arrv[j] != null && arrv[j] > m) m = arrv[j];
    return arrv[i] != null && isFinite(m) ? arrv[i] / m - 1 : null;
  }

  const api = { parseISO, toISO, addDays, idxOnOrAfter, idxOnOrBefore, fxAt, xirr, backtest, findAnalogs, fwdReturn, summarize, trailing, lastIdx, drawdown };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.ML = api;
})(typeof window !== "undefined" ? window : globalThis);
