/* market-lab 화면 */
(function () {
  "use strict";
  const $ = s => document.querySelector(s);
  const $$ = s => Array.from(document.querySelectorAll(s));
  let P = null, F = null;
  const charts = {};

  const ETF_ORDER = ["QQQ", "QLD", "TQQQ", "SPY", "VOO", "SSO", "UPRO", "DIA", "DDM", "UDOW"];
  const ALL_TICKERS = ETF_ORDER.concat(["GLD", "SLV"]);
  const COLORS = {
    QQQ: "#2f5bd3", QLD: "#5b86f0", TQQQ: "#98b4ff",
    SPY: "#d23b3b", VOO: "#b8336a", SSO: "#f07a5b", UPRO: "#ffb199",
    DIA: "#1f8a5b", DDM: "#3fbf85", UDOW: "#97e0bd",
    GLD: "#c9a227", SLV: "#8f99a8",
  };
  const FEATURE_LABELS = {
    r20: "20일 수익률", r60: "60일 수익률", r120: "120일 수익률", r224: "224일 수익률",
    vol20: "20일 변동성", dd: "52주 고점 대비",
    GOLD_r60: "금 60일", GOLD_r224: "금 224일", SILVER_r60: "은 60일",
    OIL_r60: "원유 60일", OIL_r224: "원유 224일",
    KRW_r60: "원/달러 60일", USD_r60: "달러지수 60일",
    VIX_lvl: "VIX 수준", DGS10_lvl: "10년 금리", DGS10_chg60: "10년 금리 60일 변화", T10Y2Y_lvl: "장단기 금리차",
  };
  const FEATURE_GROUPS = [
    ["기준 지수", ["r20", "r60", "r120", "r224", "vol20", "dd"], true],
    ["원자재", ["GOLD_r60", "GOLD_r224", "SILVER_r60", "OIL_r60", "OIL_r224"], false],
    ["환율 · 달러", ["KRW_r60", "USD_r60"], false],
    ["금리 · 변동성", ["VIX_lvl", "DGS10_lvl", "DGS10_chg60", "T10Y2Y_lvl"], false],
  ];
  const DEFAULT_ON = new Set(["r20", "r60", "r120", "r224", "vol20", "dd", "GOLD_r60", "OIL_r60", "KRW_r60", "VIX_lvl", "DGS10_lvl", "DGS10_chg60", "T10Y2Y_lvl"]);

  // ------------------------------------------------------------ 포맷
  const pct = (x, d = 1) => x == null || !isFinite(x) ? "–" : (x > 0 ? "+" : "") + (x * 100).toFixed(d) + "%";
  const cls = x => x == null ? "" : x > 0 ? "up" : x < 0 ? "down" : "";
  const pctCell = (x, d) => `<td class="${cls(x)}">${pct(x, d)}</td>`;
  const won = x => x == null || !isFinite(x) ? "–" : Math.round(x).toLocaleString("ko-KR") + "원";
  const usd = x => x == null || !isFinite(x) ? "–" : "$" + x.toLocaleString("en-US", { maximumFractionDigits: 2, minimumFractionDigits: 2 });
  const num = (x, d = 2) => x == null || !isFinite(x) ? "–" : x.toLocaleString("en-US", { maximumFractionDigits: d, minimumFractionDigits: d });
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  function store(k, v) { try { localStorage.setItem("ml:" + k, JSON.stringify(v)); } catch (e) { /* 무시 */ } }
  function load(k, def) { try { const v = localStorage.getItem("ml:" + k); return v == null ? def : JSON.parse(v); } catch (e) { return def; } }

  // ------------------------------------------------------------ 탭
  $$(".tabs button").forEach(b => b.addEventListener("click", () => {
    $$(".tabs button").forEach(x => x.classList.toggle("on", x === b));
    $$(".tab").forEach(t => t.classList.toggle("on", t.id === "tab-" + b.dataset.tab));
    store("tab", b.dataset.tab);
  }));

  // ------------------------------------------------------------ 차트 공통
  function downsample(labels, sets, max = 1500) {
    const n = labels.length; if (n <= max) return [labels, sets];
    const step = Math.ceil(n / max), keep = [];
    for (let i = 0; i < n; i += step) keep.push(i);
    if (keep[keep.length - 1] !== n - 1) keep.push(n - 1);
    return [keep.map(i => labels[i]), sets.map(s => Object.assign({}, s, { data: keep.map(i => s.data[i]) }))];
  }
  function lineChart(id, labels, datasets, yfmt, extra = {}) {
    if (typeof Chart === "undefined") return;
    const [L, D] = downsample(labels, datasets);
    if (charts[id]) charts[id].destroy();
    charts[id] = new Chart(document.getElementById(id), {
      type: "line",
      data: { labels: L, datasets: D.map(d => Object.assign({ pointRadius: 0, borderWidth: 1.6, spanGaps: true, tension: 0 }, d)) },
      options: Object.assign({
        animation: false, responsive: true, maintainAspectRatio: false,
        interaction: { mode: "index", intersect: false },
        plugins: { legend: { labels: { boxWidth: 12 } }, tooltip: { callbacks: { label: c => `${c.dataset.label}: ${yfmt(c.parsed.y)}` } } },
        scales: { x: { ticks: { maxTicksLimit: 10, autoSkip: true } }, y: { ticks: { callback: v => yfmt(v) } } },
      }, extra),
    });
  }
  function chips(container, items, selected, onChange) {
    const el = $(container); el.innerHTML = "";
    items.forEach(([key, text]) => {
      const b = document.createElement("button");
      b.className = "chip" + (selected.has(key) ? " on" : ""); b.textContent = text; b.type = "button";
      b.addEventListener("click", () => { selected.has(key) ? selected.delete(key) : selected.add(key); b.classList.toggle("on"); onChange(); });
      el.appendChild(b);
    });
  }

  // ------------------------------------------------------------ 현황
  function renderStatus() {
    const D = P.dates;
    let h = `<tr><th>종목</th><th class="l">이름</th><th>종가</th><th>1일</th><th>20일</th><th>60일</th><th>120일</th><th>224일</th><th>52주 고점 대비</th></tr>`;
    ETF_ORDER.concat(["GLD", "SLV"]).forEach(t => {
      const T = P.tickers[t]; if (!T) return;
      const i = ML.lastIdx(T.a), a = T.a.map((v, j) => j < T.first_real ? null : v);
      h += `<tr><td><b>${t}</b></td><td class="l">${esc(T.label)}</td><td>${usd(T.c[i])}</td>` +
        [1, 20, 60, 120, 224].map(w => pctCell(ML.trailing(a, i, w))).join("") + pctCell(ML.drawdown(a, i, 252)) + `</tr>`;
    });
    $("#st-etf").innerHTML = h;

    const M = P.macro;
    const rows = [
      ["WTI 원유", M.WTI, v => usd(v), "ret"],
      [`원/달러 환율 <span class="muted small">${esc(P.krw_source || "")}</span>`, M.KRW, v => num(v, 1) + "원", "ret"],
      ["달러지수 (Broad)", M.USD, v => num(v, 2), "ret"],
      ["VIX", M.VIX, v => num(v, 2), "ret"],
      ["미 10년 국채금리", M.DGS10, v => num(v, 2) + "%", "diff"],
      ["10년-2년 금리차", M.T10Y2Y, v => num(v, 2) + "%p", "diff"],
      ["연방기금금리", M.DFF, v => num(v, 2) + "%", "diff"],
    ];
    let m = `<tr><th>지표</th><th>최근값</th><th>기준일</th><th>1일</th><th>20일</th><th>60일</th><th>120일</th><th>224일</th><th>52주 고점 대비</th></tr>`;
    rows.forEach(([name, arr, f, kind]) => {
      if (!arr) return;
      const i = ML.lastIdx(arr);
      const ch = w => {
        if (i - w < 0 || arr[i - w] == null) return "<td>–</td>";
        if (kind === "diff") { const d = arr[i] - arr[i - w]; return `<td class="${cls(d)}">${(d > 0 ? "+" : "") + d.toFixed(2)}%p</td>`; }
        return pctCell(arr[i] / arr[i - w] - 1);
      };
      m += `<tr><td>${name}</td><td>${f(arr[i])}</td><td>${D[i]}</td>` + [1, 20, 60, 120, 224].map(ch).join("") +
        (kind === "ret" ? pctCell(ML.drawdown(arr, i, 252)) : "<td>–</td>") + `</tr>`;
    });
    $("#st-macro").innerHTML = m;

    const sel = new Set(load("st-sel", ["QQQ", "SPY", "DIA", "GLD"]));
    let period = load("st-period", "3y");
    const draw = () => {
      store("st-sel", Array.from(sel)); store("st-period", period);
      const end = D.length - 1;
      const back = { "1y": 252, "3y": 756, "5y": 1260, "10y": 2520, all: end }[period] || 756;
      const s0 = Math.max(0, end - back);
      const labels = D.slice(s0, end + 1);
      const sets = [];
      ALL_TICKERS.filter(t => sel.has(t) && P.tickers[t]).forEach(t => {
        const T = P.tickers[t];
        let s = Math.max(s0, T.first_real); while (s <= end && T.a[s] == null) s++;
        if (s > end) return;
        const base = T.a[s];
        sets.push({ label: t, borderColor: COLORS[t], data: labels.map((_, k) => { const j = s0 + k; return j < s || T.a[j] == null ? null : T.a[j] / base - 1; }) });
      });
      lineChart("st-chart", labels, sets, v => pct(v, 0));
    };
    chips("#st-pick", ALL_TICKERS.filter(t => P.tickers[t]).map(t => [t, t]), sel, draw);
    const pe = $("#st-period"); pe.innerHTML = "";
    [["1y", "1년"], ["3y", "3년"], ["5y", "5년"], ["10y", "10년"], ["all", "전체"]].forEach(([k, t]) => {
      const b = document.createElement("button"); b.className = "chip" + (k === period ? " on" : ""); b.textContent = t; b.type = "button";
      b.addEventListener("click", () => { period = k; $$("#st-period .chip").forEach(x => x.classList.toggle("on", x === b)); draw(); });
      pe.appendChild(b);
    });
    draw();
  }

  // ------------------------------------------------------------ 유사국면
  function buildAnalogControls() {
    const saved = new Set(load("an-cols", Array.from(DEFAULT_ON)));
    const box = $("#an-cols"); box.innerHTML = "";
    FEATURE_GROUPS.forEach(([title, keys]) => {
      const fs = document.createElement("fieldset");
      fs.innerHTML = `<legend>${title}</legend>` + keys.map(k =>
        `<label class="inline"><input type="checkbox" data-col="${k}" ${saved.has(k) ? "checked" : ""}> ${FEATURE_LABELS[k]}</label>`).join("");
      box.appendChild(fs);
    });
    ["an-base", "an-k", "an-gap", "an-ex"].forEach(id => { const v = load(id, null); if (v != null) $("#" + id).value = v; });
    $("#an-run").addEventListener("click", runAnalog);
    $("#an-base").addEventListener("change", runAnalog);
  }
  function colName(base, key) { return FEATURE_GROUPS[0][1].includes(key) ? `${base}_${key}` : key; }
  function fmtFeature(key, v) {
    if (v == null) return "–";
    const k = key.replace(/^(QQQ|SPY|DIA)_/, "");
    if (k === "VIX_lvl") return Math.exp(v).toFixed(1);
    if (k === "DGS10_lvl" || k === "T10Y2Y_lvl") return v.toFixed(2) + "%";
    if (k === "DGS10_chg60") return (v > 0 ? "+" : "") + v.toFixed(2) + "%p";
    if (k === "vol20") return (v * 100).toFixed(1) + "%";
    if (k === "dd") return pct(v);
    return pct(Math.exp(v) - 1); // 로그수익률 → 단순수익률
  }

  function runAnalog() {
    const base = $("#an-base").value;
    const keys = $$("#an-cols input:checked").map(x => x.dataset.col);
    store("an-cols", keys);
    ["an-base", "an-k", "an-gap", "an-ex"].forEach(id => store(id, $("#" + id).value));
    const cols = keys.map(k => colName(base, k));
    const R = ML.findAnalogs(F, P, { cols, k: +$("#an-k").value, gap: +$("#an-gap").value, excludeRecent: +$("#an-ex").value });
    const out = $("#an-out");
    if (R.error) { out.innerHTML = `<div class="card warn">${R.error}</div>`; return; }
    const D = P.dates, H = [[21, "1개월"], [63, "3개월"], [126, "6개월"], [252, "12개월"]];

    // 1) 비교표
    let t = `<tr><th>날짜</th><th>거리</th>` + R.cols.map(c => `<th>${FEATURE_LABELS[c.replace(/^(QQQ|SPY|DIA)_/, "")] || c}</th>`).join("") +
      H.map(([, n]) => `<th>${base} 이후 ${n}</th>`).join("") + `</tr>`;
    t += `<tr class="now"><td>지금 (${R.date})</td><td>–</td>` + R.cols.map(c => `<td>${fmtFeature(c, F.cols[c][R.q])}</td>`).join("") + H.map(() => "<td></td>").join("") + `</tr>`;
    R.picks.forEach(p => {
      t += `<tr><td>${D[p.i]}</td><td>${p.d.toFixed(2)}</td>` + R.cols.map(c => `<td>${fmtFeature(c, F.cols[c][p.i])}</td>`).join("") +
        H.map(([h]) => pctCell(ML.fwdReturn(P, base, p.i, h))).join("") + `</tr>`;
    });

    // 2) 요약표
    let s = `<tr><th>종목</th>` + H.map(([, n]) => `<th class="l">${n} 후: 중앙값 (최저 ~ 최고) · 상승</th>`).join("") + `</tr>`;
    ETF_ORDER.concat(["GLD", "SLV"]).forEach(tk => {
      if (!P.tickers[tk]) return;
      const T = P.tickers[tk];
      const synthUsed = R.picks.some(p => p.i < T.first_real);
      s += `<tr><td><b>${tk}</b>${synthUsed ? '<span class="tag">합성 포함</span>' : ""}</td>` + H.map(([h]) => {
        const S = ML.summarize(R.picks.map(p => ML.fwdReturn(P, tk, p.i, h)));
        if (!S) return "<td class='l'>–</td>";
        return `<td class="l"><span class="${cls(S.med)}">${pct(S.med)}</span> <span class="muted">(${pct(S.min, 0)} ~ ${pct(S.max, 0)})</span> · ${S.pos}/${S.n}</td>`;
      }).join("") + `</tr>`;
    });

    out.innerHTML = `
      <div class="card">
        <h2>결과: ${base} 기준, ${R.picks.length}개 사례</h2>
        <p class="muted small">비교 가능 기간: ${R.poolStart} ~ ${D[Math.max(0, R.q - (+$("#an-ex").value))]} (후보 ${R.poolSize.toLocaleString()}일). 거리가 작을수록 비슷합니다(지표별 표준편차 단위의 평균 거리).</p>
        <div class="tablewrap"><table>${t}</table></div>
      </div>
      <div class="card">
        <h2>비슷했던 시점들 이후 각 ETF 수익률</h2>
        <div class="tablewrap"><table>${s}</table></div>
        <p class="muted small">"상승"은 해당 기간 뒤 수익률이 플러스였던 사례 수입니다. 사례가 10개 안팎이라 표본이 작고, 사례마다 결과가 크게 갈립니다. 예측이 아니라 참고용 통계로 보세요.</p>
      </div>
      <div class="card">
        <h2>${base} 경로 비교 (기준일 = 100)</h2>
        <div class="chartbox"><canvas id="an-chart"></canvas></div>
      </div>`;

    // 3) 경로 차트: -120 ~ +252 거래일
    const A = P.tickers[base].a, pre = 120, post = 252;
    const labels = []; for (let k = -pre; k <= post; k++) labels.push(k === 0 ? "기준일" : (k > 0 ? "+" : "") + k);
    const path = i => labels.map((_, k) => { const j = i - pre + k; return j < 0 || j >= A.length || A[j] == null ? null : A[j] / A[i] * 100; });
    const sets = R.picks.map((p, n) => ({ label: D[p.i], data: path(p.i), borderColor: `hsla(${(n * 37) % 360},55%,55%,0.55)`, borderWidth: 1.2 }));
    const cur = path(R.q).map((v, k) => k - pre > 0 ? null : v);
    sets.unshift({ label: "지금", data: cur, borderColor: "#111", borderWidth: 3 });
    lineChart("an-chart", labels, sets, v => v == null ? "–" : v.toFixed(1));
  }

  // ------------------------------------------------------------ 백테스트
  const btSel = new Set();
  function btForm() {
    return {
      start: $("#bt-start").value, end: $("#bt-end").value,
      unit: ($$("input[name=bt-unit]").find(x => x.checked) || {}).value || "shares",
      shares: +$("#bt-shares").value, amount: +$("#bt-amount").value, currency: $("#bt-cur").value,
      fractional: $("#bt-frac").checked, freq: $("#bt-freq").value, every: +$("#bt-every").value,
      weekday: +$("#bt-wd").value, monthday: +$("#bt-md").value, lump: +$("#bt-lump").value,
      fee: +$("#bt-fee").value, spread: +$("#bt-spread").value, view: $("#bt-view").value,
      reinvest: $("#bt-reinv").checked, withholding: $("#bt-wh").checked, useSynthetic: $("#bt-synth").checked,
    };
  }
  function btApply(o) {
    const set = (id, v) => { if (v != null) $("#" + id).value = v; };
    set("bt-start", o.start); set("bt-end", o.end); set("bt-shares", o.shares); set("bt-amount", o.amount); set("bt-cur", o.currency);
    set("bt-freq", o.freq); set("bt-every", o.every); set("bt-wd", o.weekday); set("bt-md", o.monthday); set("bt-lump", o.lump);
    set("bt-fee", o.fee); set("bt-spread", o.spread); set("bt-view", o.view);
    if (o.unit) $$("input[name=bt-unit]").forEach(x => { x.checked = x.value === o.unit; });
    ["frac:fractional", "reinv:reinvest", "wh:withholding", "synth:useSynthetic"].forEach(p => { const [id, k] = p.split(":"); if (o[k] != null) $("#bt-" + id).checked = o[k]; });
    btVisibility();
  }
  function btVisibility() {
    const unit = btForm().unit, freq = $("#bt-freq").value;
    $$("[data-show]").forEach(el => { el.style.display = el.dataset.show === unit ? "" : "none"; });
    $$("[data-freq]").forEach(el => { el.style.display = el.dataset.freq.split(" ").includes(freq) ? "" : "none"; });
  }
  function buildBacktestControls() {
    const last = P.dates[P.dates.length - 1];
    $("#bt-end").value = last; $("#bt-end").max = last; $("#bt-start").min = P.dates[0];
    load("bt-sel", ["QQQ", "TQQQ", "VOO"]).forEach(t => btSel.add(t));
    chips("#bt-pick", ALL_TICKERS.filter(t => P.tickers[t]).map(t => [t, t]), btSel, () => store("bt-sel", Array.from(btSel)));
    const saved = load("bt-form", null); if (saved) { saved.end = saved.end && saved.end <= last ? saved.end : last; btApply(saved); }
    $$("input[name=bt-unit]").forEach(x => x.addEventListener("change", btVisibility));
    $("#bt-freq").addEventListener("change", btVisibility);
    $$("[data-preset]").forEach(b => b.addEventListener("click", () => {
      const p = {
        daily1: { unit: "shares", shares: 1, freq: "tdays", every: 1, lump: 0 },
        monthly50: { unit: "amount", amount: 500000, currency: "KRW", freq: "monthly", monthday: 1, lump: 0, fractional: true },
        weekly10: { unit: "amount", amount: 100000, currency: "KRW", freq: "weekly", weekday: 1, lump: 0, fractional: true },
      }[b.dataset.preset];
      btApply(p); runBacktest();
    }));
    $("#bt-run").addEventListener("click", runBacktest);
    btVisibility();
  }

  function runBacktest() {
    const o = btForm(); store("bt-form", o);
    const tickers = ALL_TICKERS.filter(t => btSel.has(t) && P.tickers[t]);
    const out = $("#bt-out");
    if (!tickers.length) { out.innerHTML = `<div class="card warn">종목을 하나 이상 고르세요.</div>`; return; }
    if (!o.start) { out.innerHTML = `<div class="card warn">시작일을 입력하세요.</div>`; return; }
    const res = tickers.map(t => ML.backtest(P, t, o));
    const ok = res.filter(r => !r.error);
    const errs = res.filter(r => r.error).map((r, k) => `${tickers[res.indexOf(r)]}: ${r.error}`);

    const rows = [
      ["실제 시작일", r => r.start + (r.synthetic ? `<span class="tag">합성 ~${r.syntheticUntil}</span>` : "")],
      ["종료일", r => r.end],
      ["매수 횟수", r => r.buys.toLocaleString() + "회"],
      ["투자원금 (원)", r => won(r.invKRW)],
      ["평가액 (원)", r => `<b>${won(r.endKRW)}</b>`],
      ["수익 (원)", r => `<span class="${cls(r.endKRW - r.invKRW)}">${won(r.endKRW - r.invKRW)}</span>`],
      ["수익률 (원)", r => `<span class="${cls(r.retKRW)}"><b>${pct(r.retKRW)}</b></span>`],
      ["연환산 수익률 (원, IRR)", r => `<span class="${cls(r.irrKRW)}">${pct(r.irrKRW)}</span>`],
      ["투자원금 ($)", r => usd(r.invUSD)],
      ["평가액 ($)", r => usd(r.endUSD)],
      ["수익률 ($)", r => `<span class="${cls(r.retUSD)}">${pct(r.retUSD)}</span>`],
      ["연환산 수익률 ($, IRR)", r => `<span class="${cls(r.irrUSD)}">${pct(r.irrUSD)}</span>`],
      ["최대 평가손실률 (원)", r => r.worstKRW ? `<span class="${cls(r.worstKRW.r)}">${pct(r.worstKRW.r)}</span> <span class="muted small">${r.worstKRW.date}</span>` : "–"],
      ["기간 중 가격 최대낙폭", r => `<span class="down">${pct(r.priceMDD)}</span> <span class="muted small">${r.priceMDDDate || ""}</span>`],
      ["보유 주수", r => num(r.shares, 4) + "주"],
      ["미투자 잔액 ($)", r => usd(r.leftover)],
      ["받은 배당 (세후, $)", r => usd(r.divTotal) + (o.reinvest ? " <span class='muted small'>재투자</span>" : "")],
      ["양도세 추정 (원)", r => won(r.taxKRW)],
      ["세후 평가액 추정 (원)", r => won(r.endKRW - r.taxKRW)],
    ];
    let t = `<tr><th>항목</th>` + ok.map(r => `<th><span style="color:${COLORS[r.ticker]}">●</span> ${r.ticker}</th>`).join("") + `</tr>`;
    rows.forEach(([name, f]) => { t += `<tr><td>${name}</td>` + ok.map(r => `<td>${f(r)}</td>`).join("") + `</tr>`; });

    out.innerHTML = `
      ${errs.length ? `<div class="card warn">${errs.map(esc).join("<br>")}</div>` : ""}
      <div class="card">
        <h2>결과</h2>
        <div class="tablewrap"><table>${t}</table></div>
        <p class="muted small">양도세 추정은 종료일에 전부 팔았다고 가정해 (원화 수익 − 250만원 기본공제) × 22%로 단순 계산한 값입니다. 실제 세금은 매도 시점·연도별 손익통산에 따라 달라집니다.
        종목마다 데이터 시작일이 다르면 "실제 시작일"이 달라지니 비교할 때 확인하세요.</p>
      </div>
      <div class="card">
        <h2>평가액 추이 (${o.view === "KRW" ? "원" : "달러"})</h2>
        <div class="chartbox"><canvas id="bt-chart"></canvas></div>
      </div>`;
    if (!ok.length) return;

    // 차트: 날짜 합집합
    const all = Array.from(new Set(ok.flatMap(r => r.series.dates))).sort();
    const key = o.view === "KRW" ? ["valKRW", "invKRW"] : ["valUSD", "invUSD"];
    const sets = [];
    ok.forEach(r => {
      const m = new Map(r.series.dates.map((d, k) => [d, k]));
      sets.push({ label: `${r.ticker} 평가액`, borderColor: COLORS[r.ticker], data: all.map(d => m.has(d) ? r.series[key[0]][m.get(d)] : null) });
    });
    const sameInv = o.unit === "amount" && new Set(ok.map(r => r.start)).size === 1;
    (sameInv ? [ok[0]] : ok).forEach(r => {
      const m = new Map(r.series.dates.map((d, k) => [d, k]));
      sets.push({ label: sameInv ? "투자원금" : `${r.ticker} 투자원금`, borderColor: sameInv ? "#888" : COLORS[r.ticker], borderDash: [5, 4], borderWidth: 1.2,
        data: all.map(d => m.has(d) ? r.series[key[1]][m.get(d)] : null) });
    });
    const f = o.view === "KRW" ? (v => v == null ? "–" : (v >= 1e8 ? (v / 1e8).toFixed(2) + "억" : Math.round(v / 1e4).toLocaleString() + "만")) : (v => v == null ? "–" : "$" + Math.round(v).toLocaleString());
    lineChart("bt-chart", all, sets, f);
  }

  // ------------------------------------------------------------ 시작
  async function init() {
    try {
      const [p, f] = await Promise.all([fetch("data/prices.json", { cache: "no-cache" }), fetch("data/features.json", { cache: "no-cache" })]);
      if (!p.ok || !f.ok) throw new Error("데이터 파일 없음");
      P = await p.json(); F = await f.json();
    } catch (e) {
      $("#updated").textContent = "데이터 없음";
      const nd = $("#nodata"); nd.hidden = false;
      nd.innerHTML = `<b>아직 데이터가 없습니다.</b><br>GitHub 저장소의 Actions 탭에서 <b>Update data</b> 워크플로를 한 번 실행하세요 (Run workflow). 1~2분 뒤 새로고침하면 됩니다.`;
      return;
    }
    const last = P.dates[P.dates.length - 1];
    $("#updated").textContent = `가격 기준일 ${last} · 갱신 ${P.updated.replace("T", " ").replace("Z", " UTC")}`;
    renderStatus();
    buildAnalogControls(); runAnalog();
    buildBacktestControls();
    const tab = load("tab", "status"); const b = $(`.tabs button[data-tab="${tab}"]`); if (b) b.click();
  }
  init();
})();
