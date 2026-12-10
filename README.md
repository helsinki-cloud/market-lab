# Market Lab

미국 지수추종 ETF(나스닥100·S&P500·다우존스 1/2/3배)와 금·은·원유·환율·금리를 한 화면에서 보는 개인용 도구.

- **현황**: ETF와 거시지표의 1·20·60·120·224일 변화, 52주 고점 대비, 누적 수익률 비교 차트
- **유사국면**: 지금의 지표 조합(지수 20/60/120/224일 수익률, 변동성, 고점 대비, 금·은·원유·원/달러·달러지수, VIX, 금리)과 가장 가까운 과거 날짜를 찾고, 그 뒤 1·3·6·12개월 동안 각 ETF가 어떻게 됐는지 보여줌
- **백테스트**: 종목·기간·매수 단위(주수/금액, 원/달러)·주기(N거래일, N일, 매주 요일, 매월 날짜)·일시금·배당 재투자·배당세·수수료·환전 스프레드를 자유롭게 설정

## 구조

```
scripts/fetch.py            데이터 수집 (GitHub Actions에서 매일 실행)
.github/workflows/update.yml  매일 한국시간 화~토 08:20 자동 갱신 + 수동 실행
docs/                       GitHub Pages 웹페이지 (index.html, app.js, lib.js)
docs/data/                  수집된 데이터 (prices.json, features.json)
```

## 처음 설정 (한 번만)

1. **API 키 등록**: 저장소 Settings → Secrets and variables → Actions → New repository secret
   - `TIINGO_API_KEY` : https://www.tiingo.com 무료 가입 후 Account → API Token
   - `FRED_API_KEY` : https://fred.stlouisfed.org 무료 가입 후 My Account → API Keys
   - `ECOS_API_KEY` : 한국은행 ECOS 인증키 (원/달러 매매기준율. 없으면 FRED 환율 사용)
   - 키가 없어도 동작은 합니다 (Yahoo Finance·FRED 공개 CSV로 대체). 다만 Yahoo는 비공식이라 자주 막히므로 Tiingo 키를 권장합니다.
2. **Pages 켜기**: Settings → Pages → Source: *Deploy from a branch* → Branch: `main` / 폴더 `/docs` → Save
3. **첫 데이터 수집**: Actions 탭 → *Update data* → *Run workflow*. 1~2분 뒤 페이지 새로고침.

## 데이터와 계산에 대해

- 가격: Tiingo(실제 종가, 배당·분할 반영 종가, 배당금, 분할). 수익률 비교·유사국면은 배당 반영 종가를 씁니다.
- 레버리지 ETF 상장 전 구간은 **합성**입니다: `배수 × (기초 ETF 일간수익률 + 기초보수/252) − (배수−1) × 연방기금금리/252 − 레버리지 보수/252`. 실제 ETF와 오차가 있을 수 있고, 보수는 근사치입니다.
  - QLD·TQQQ ← QQQ(1999~), SSO·UPRO·VOO ← SPY(1993~), DDM·UDOW ← DIA(1998~)
- 금·은은 GLD(2004~)·SLV(2006~) ETF 가격을 씁니다 (FRED의 LBMA 금 가격은 2022년에 삭제됨).
- 원/달러는 한국은행 ECOS 매매기준율(통계표 731Y001)을 우선 쓰고, 빠진 날짜는 FRED `DEXKOUS`(뉴욕 정오 기준)로 채웁니다. ECOS 키가 없거나 실패하면 FRED만 씁니다. 원화 백테스트는 매수일 환율로 환전, 평가액은 종료일 환율로 환산합니다.
- 양도세 추정은 종료일 일괄 매도 가정 `(원화 수익 − 250만원) × 22%`의 단순 계산입니다.
- 유사국면은 과거 통계일 뿐 예측이 아닙니다.

## 공개 범위

무료 GitHub에서 Pages는 공개 저장소에서만 쓸 수 있어 페이지 주소를 아는 사람은 볼 수 있습니다. 검색엔진 수집은 `robots.txt`와 `noindex`로 막아 두었고, API 키는 Secrets에만 있어 페이지·코드에 노출되지 않습니다.
