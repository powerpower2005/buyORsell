# 전체 종목 데이터 감사 — 2026-11-16

등록되어 있던 21개 종목 전부를 검사했다. CRD:NTYSE는 기존 제외를 유지하고 원본 파일을 `data-quarantine/`로 옮겼다. 유효한 20개 종목의 전체 보관 기간을 격리된 Google Sheets에서 다시 조회하고 Yahoo OHLC 및 거래일과 교차 비교했다. 국내 의심 구간은 Naver와 공식 분할 공시도 대조했다.

**15개 종목의 기존 일봉 21개를 수정하고 누락된 거래일 260개를 복구했다.** 주봉·월봉은 모두 일봉에서 다시 생성했다. 원본/최종 해시와 개별 수정 전후 값은 [감사 JSON](../data-repairs/2026-11-16-universe.json), 공급자 원본과 보정값·근거는 [검사 정책](../config/collection-integrity.json)에 남겼다.

## 2027-01-02 · 전일 가격 반복

[전체 수집](https://github.com/powerpower2005/buyORsell/actions/runs/53247673806)에서 12월 누락 6종목은 모두 통과했다. Bloom Energy (BE:NYSE)는 2024년 10월 15일에 전날의 네 가격과 거래량 11,890주가 여섯 차례 반복됐다. [격리 조회](https://github.com/powerpower2005/buyORsell/actions/runs/53248465005)에서도 재현됐다. 시가 10.38달러, 거래량 4,116,070주인 기존 Google 일봉의 네 가격이 Yahoo와 일치했다.

이전 수집본에서도 Salesforce (CRM:NYSE), Robinhood Markets (HOOD:NASDAQ), Tesla (TSLA:NASDAQ)에 동일 날짜의 전일 가격과 부분 거래량이 있었다. [종목별 자료와 근거](../config/collection-integrity.json)에서 이 네 종목의 반복 가격은 Yahoo의 14일 가격과, 복원하는 Google 가격은 15일 가격과 모두 센트 단위로 일치했다. 검사 정책 1.1.12는 해당 응답과 거래량까지 같을 때만 보정하고, 나머지 입력은 기존처럼 검증한다.

## 2027-01-02 · 12월 일봉 대조

[복구 실행](https://github.com/powerpower2005/buyORsell/actions/runs/53201358004)과 [격리 재조회](https://github.com/powerpower2005/buyORsell/actions/runs/53247032892)에서 GLW·HOOD·MU·PLTR·TSLA·VRT의 2026년 12월 24일 일봉이 빠졌다. [저장된 Google Finance 일봉](https://github.com/powerpower2005/buyORsell/tree/c4d8442523725877fbfc986843ee8b432c780a34/data)의 네 가격이 여섯 종목 모두 Yahoo와 센트 단위로 일치했다. 23일과 28일의 가격과 거래량은 격리 조회와 같았다. 누락된 날은 이 두 일봉이 그대로일 때만 저장본의 가격과 거래량을 적용한다.

나스닥100의 12월 15일 시가에 전일 종가 25,951.63이 들어온 경우에는 저장본과 Yahoo가 일치한 26,196.82를 적용한다. 코닝의 12월 18일 시가는 같은 방식으로 109.99달러에서 110.00달러로 바로잡는다. [검사 정책 1.1.11](../config/collection-integrity.json)에 종목·날짜별 입력과 결과, 근거 링크를 남겼다. 다른 필드가 달라지면 중단한다.

격리 재조회에 정책을 적용해 7개 종목의 전체 7,216개 일봉을 Yahoo와 다시 대조했다. 미확인 날짜는 없었다. [회귀 테스트](../scripts/tests/universe-integrity.test.mjs)는 이웃 일봉 변경, 미확인 당일 응답, 독립 자료 결측과 재실행을 검사한다. 이전 나스닥100 시가 오류 네 건도 보관 기간에 따라 테스트 자료가 사라지지 않도록 검증 당시의 입력으로 고정했다.

## 발견한 문제와 복구 기준

- **종목 혼입:** CRD:NTYSE의 484개 봉 전체가 SK하이닉스와 일치했다. 잘못된 거래소 코드를 다른 회사로 추정해 교체하지 않는다. 발송·추적 제외 상태를 유지하고 활성 데이터 인덱스에서도 제거한다. SOXX를 제외한 다른 활성 종목끼리의 동일 날짜·OHLCV 완전 일치는 발견되지 않았다.
- **공급자에 남아 있는 분할 오류:** 앞선 SOXX 복구는 Google 재조회와 일치했지만, Google 자체의 2024-03-07 OHLC가 주변 가격의 약 3배였다. Yahoo의 현재 분할 보정 OHLC를 직접 사용해 종가 237.75 → 79.25로 바로잡았다. Google의 원거래일 주식 수 기준 거래량은 유지한다. 앞선 검증 보고서는 그 당시의 Google 일치 증거이며, 이번 교차 검증을 대체하지 않는다.
- **누락:** PLTR 258개 거래일은 Google 전체 재조회로 복구하고 Yahoo 날짜/가격으로 교차 확인했다. LS ELECTRIC은 2023-01-20, 2026-06-22 두 거래일을 Naver·Yahoo 일치 값으로 복구했다. 2023-01-20 거래량은 두 공급자의 분할 보정 417,570주를 공식 5:1 분할에 따라 Google의 원거래일 기준 **83,514주**로 변환했다. 전후 봉 해시가 달라지면 이 추가 규칙은 중단한다.
- **거래정지를 누락으로 오인하지 않음:** LS ELECTRIC의 2026-04-08~10은 [회사 공식 분할 공고](https://www.ls-electric.com/ko/company/invest/data/%EC%A3%BC%EC%8B%9D%EB%B6%84%ED%95%A0%EA%B3%B5%EA%B3%A0_260326.pdf)에 따른 거래정지다. Yahoo의 거래량 0인 채움 행을 거래봉으로 추가하지 않았다.
- **오래된 불완전한 봉:** 2024-10-15와 2025-05-22 일부 미국 종목에 일중 일부로 보이는 작은 거래량·다른 가격이 남아 있었다. 재조회로 정상화된 HOOD/INTC는 Google 값을 반영하고, 여전히 불완전한 항목은 Yahoo 전체 거래일 값을 사용한다. 최초 오염이 발생한 정확한 요청 로그는 없으므로 이 항목을 종목 혼입으로 단정하지 않는다.
- **재조회가 항상 개선되지는 않음:** QQQ 2024-10-15와 NDX 2022-12-22는 새 Google 응답이 기존 정상 봉보다 잘못됐다. 독립 자료가 뒷받침한 기존 정상 값은 보존하고 공급자 재발을 막는 정확한 보정 규칙을 남겼다. NDX 2024-01-24의 저가보다 낮은 시가도 수정했다.
- **국내 지수:** KOSPI 2025-04-10, 2026-06-11 시가/고저 범위는 서로 일치하는 Naver·Yahoo 값으로 정정했다. KOSPI 2026-06-29는 Yahoo의 거래량 0·평평한 봉이 불완전하고 Google·Naver가 일치하므로 기존 값을 유지했다.
- **실제 큰 변동 보존:** BE 2024-11-15 약 +59.19%는 실제 거래 자료로 확인됐다. [AEP 계약 발표](https://investor.bloomenergy.com/press-releases/press-release-details/2024/Bloom-Energy-Announces-Gigawatt-Fuel-Cell-Procurement-Agreement-with-AEP-to-Power-AI-Data-Centers/default.aspx)와 독립 가격을 근거로 해당 전후 두 봉의 해시만 예외로 등록했다.

## 수집 v3 자동 검사

1. 요청마다 새 시트를 사용하고 거래소·종목 코드를 고정한다. 다른 거래소로 자동 우회하거나 격리 종목을 재수집하지 않는다.
2. 날짜 범위·순서·중복·유한값·OHLC 범위·거래량과 다른 활성 종목의 동일 OHLCV를 검사한다.
3. 전체 보관 기간을 갱신하고 기존 날짜가 빠지면 실패한다. 겹치는 기간의 일부만 갱신해서 분할 보정 기준을 혼합하지 않는다.
4. Yahoo의 별도 요청으로 동일 기간 OHLC와 거래일을 비교한다. 가격 차이가 **2% 또는 0.025 중 큰 값**을 넘으면 중단한다. 신규 40% 초과 종가 단절도 검토 전 저장하지 않는다. 이 값은 오류 탐지 기준이며 매매 신호 기준이 아니다.
5. 검증된 공급자 오류는 날짜뿐 아니라 **원본 OHLCV 전체가 일치할 때만** 보정한다. 공급자가 이미 정정한 값도 허용한다. 새 분할 등으로 값이 다시 달라지면 중단한다. 누락일 추가에는 앞뒤 정상 봉까지 일치해야 한다.
6. 백필 품질 실패·독립 공급자 통신 실패를 빈 자료로 무시하지 않는다. 검사를 통과한 뒤에만 저장한다. 최종 병합 데이터 및 원격 커밋 재시도 후에도 전체 일봉·주봉·월봉·인덱스를 검사한다.

보조 공급자 역시 완전하지 않다. 이번 19,556개 일봉 중 **17개 국내 봉은 Yahoo 값이 누락되거나 OHLC 범위를 벗어나 독립 검증 불가**로 기록했다. 이 봉을 잘못된 Yahoo 값으로 덮어쓰지 않았다. v3.0은 독립 유효 가격 검증률 99% 이상을 요구했으나, 아래 v3.1 후속 검사에서 이 허용을 제거했다. 현재는 모든 봉에 유효한 독립 가격 자료를 요구한다. 2% 미만 공급자 차이까지 같은 값이라고 보장하지 않으며, 거래량은 분할 보정 방식이 달라 일반적인 수치 일치 검사를 하지 않는다. Google 재조회 일치와 독립 교차 검증 범위를 구분한다.

## 실행·버전

- `npm run test:collection`, `npm run test:stale-refresh`, `npm run validate-data`
- Actions **Fetch Quote**: ticker=`ALL`, `audit_universe=true`, `audit_require_match=true`. 전체 활성 종목을 읽기 전용 재조회하며 하나라도 불일치/검증 실패면 작업을 실패시킨다. 원본 관측과 검증 보고서는 `universe-audit` artifact에 남는다. 비밀 값은 출력하지 않는다.
- 초기 감사: [43735622929](https://github.com/powerpower2005/buyORsell/actions/runs/43735622929). 복구 후 재수집 검증 결과는 최종 영구 검증 보고서에 기록한다.
- `sheets_fetch`: **2.0.0 → 3.0.0**. `universe_integrity`: **1.0.0**. `universe_recovery`: **1.0.0**. `history_refresh`는 2.0.0 유지.
- 지표·시그널 공식과 개별 버전은 변경하지 않았다. 데이터가 바뀐 종목의 과거 계산 결과는 바뀔 수 있다. stocker는 해당 종목만 복구 기준점을 설정해 과거 신호를 재발송하지 않고 기존 추적 스냅샷을 보존한다.

## 종목별 결과

| 종목 | 기존 일봉 수정 | 누락일 복구 | 최종 일봉 수 |
| --- | ---: | ---: | ---: |
| 000660:KRX | 0 | 0 | 978 |
| 005930:KRX | 0 | 0 | 978 |
| 009150:KRX | 0 | 0 | 972 |
| 010120:KRX | 1 | 2 | 969 |
| AAPL:NASDAQ | 2 | 0 | 979 |
| BE:NYSE | 3 | 0 | 958 |
| CRM:NYSE | 0 | 0 | 965 |
| GLW:NYSE | 1 | 0 | 974 |
| HOOD:NASDAQ | 1 | 0 | 978 |
| INTC:NASDAQ | 2 | 0 | 961 |
| KOSPI:KRX | 2 | 0 | 978 |
| LITE:NASDAQ | 1 | 0 | 961 |
| MU:NASDAQ | 1 | 0 | 979 |
| NDX:INDEXNASDAQ | 2 | 0 | 985 |
| NVDA:NASDAQ | 1 | 0 | 985 |
| PLTR:NASDAQ | 0 | 258 | 1032 |
| QQQ:NASDAQ | 0 | 0 | 978 |
| SOXX:NASDAQ | 1 | 0 | 984 |
| TSLA:NASDAQ | 2 | 0 | 984 |
| VRT:NYSE | 1 | 0 | 978 |
| CRD:NTYSE | 원본 484개 격리 | 0 | 활성 제외 |

### 복구 후 실제 재수집 검증

[두 번째 전체 수집](https://github.com/powerpower2005/buyORsell/actions/runs/43736872548)에서 활성 20개 종목, 19,556개 일봉의 날짜·OHLCV·해시가 복구본과 전부 일치했다. 이는 **검증된 보정 규칙을 적용한 수집 결과**이며, Google의 원시 오류가 없어졌다는 뜻은 아니다. 독립 검증 불가 국내 17봉도 그대로 명시했다. [영구 검증 보고서](../data-repairs/2026-11-16-universe-verification.json). 수집 회귀 테스트 20개, 신선도 검사, 전체 60개 파일 검증과 프로덕션 빌드가 통과했다.

## 후속 국내 교차 검증 — 수집 3.1.0 / 복구 1.1.0

Yahoo로 검증하지 못한 17개 국내 봉을 식별자가 일치하는 Naver 원본으로 대조했다. 16개는 기존 OHLC와 일치했다. **LS ELECTRIC 2024-11-07**은 Google 종가 29,740이 잘못됐고 Yahoo도 종가가 저가 아래로 잘못되어 앞선 99% 규칙의 미검증 구간에 들어 있었다. Naver의 유효한 OHLC에 따라 저가 29,740 → 29,760, 종가 29,740 → 31,640으로 복구했다. 거래량은 원거래일 기준 469,664주를 보존했다. 앞선 감사·검증 보고서는 v1의 시점별 증거로 그대로 유지하며 이 추가 보정이 최종본이다. [17봉 전체 근거와 추가 수정 전후](../data-repairs/2026-11-16-domestic-supplement.json).

이제 국내 Yahoo 참조 봉이 누락·비정상이면 Naver를 추가 조회하고 **전 봉 검증 완료**를 요구한다. 둘 다 확인하지 못하면 저장을 중단한다. `Validation:fchart.stock.naver.com`과 보완 검증 날짜를 남기며 1% 미검증 허용은 제거했다. LS ELECTRIC만 복구 ID `universe-history-2026-11-16-v2`로 갱신한다. 나머지 복구 ID와 추적 규칙은 유지한다.

### 최종 전 봉 검증 완료

[수집 3.1.0 실제 전체 재조회](https://github.com/powerpower2005/buyORsell/actions/runs/43738533313)에서 20개 종목 19,556개 일봉이 최종 복구본과 정확히 일치했다. 국내 17봉은 Naver 보완 검증까지 완료하여 미검증 봉은 **0개**다. [최종 영구 검증 보고서](../data-repairs/2026-11-16-universe-v2-verification.json). 테스트 21개 및 전체 60개 데이터 파일 검사도 통과했다.

## AAPL 2024-10-15 일봉 재확인 — 검사 정책 1.1.1

2026-11-16 읽기 전용 재수집에서 GOOGLEFINANCE의 AAPL 일봉은 시가 233.61, 고가 237.49, 저가 232.37, 종가 233.85달러, 거래량 64,751,367주였다. Quantellect의 분할 조정 일봉은 다섯 값이 모두 일치했다. Yahoo Finance는 같은 가격과 거래량 64,751,400주를 반환했다. [GOOGLEFINANCE 관측 파일](https://github.com/powerpower2005/buyORsell/actions/runs/43862645641/artifacts/14223344552) · [Quantellect](https://www.quantellect.ai/us/stocks/nasdaq/aapl/price-history/2024-10) · [Yahoo Finance 원본](https://query1.finance.yahoo.com/v8/finance/chart/AAPL?period1=1728950400&period2=1729036800&interval=1d&events=splits)

검사 정책은 다시 수집한 전체 거래일 봉을 그대로 사용한다. 기존 거래량 954,380주의 불완전한 봉과 OHLCV가 모두 일치할 때는 64,751,367주의 전체 거래일 봉으로 보정한다. 새로 달라진 원본은 재검토가 필요하다.

## NVDA 2024-10-15 전일 가격 반복 — 검사 정책 1.1.2

2026-11-17 재조회에서 NVDA 10월 15일 행의 시가·고가·저가·종가는 10월 14일 가격과 모두 같았고 거래량은 8,137,379주였다. 앞선 전체 거래일 관측과 기존 저장 파일은 시가 137.87, 고가 138.57, 저가 128.74, 종가 131.60달러, 거래량 377,831,021주로 일치했다. Yahoo는 같은 OHLC와 거래량 377,831,000주를 확인했다. [실패 원본](https://github.com/powerpower2005/buyORsell/actions/runs/44094312999/artifacts/14333731991) · [정상 GOOGLEFINANCE 관측](https://github.com/powerpower2005/buyORsell/actions/runs/43862645641/artifacts/14223344552) · [Yahoo 독립 조회](https://query1.finance.yahoo.com/v8/finance/chart/NVDA?period1=1728950400&period2=1729036800&interval=1d&events=splits)

잘못된 날짜·OHLCV와 정확히 일치할 때 검증된 GOOGLEFINANCE 정규장 행을 적용한다. 교정 뒤에도 전체 기간의 독립 가격·거래일 비교를 수행한다. 알 수 없는 원본 변형은 실패시킨다. 기존 게시 데이터의 해당 행이 이미 정규장 값이므로 이번 변경으로 저장된 과거 행을 재작성하거나 차트 시그널의 기준점을 다시 잡을 필요는 없다.

## 반복 배치 실패의 제공사 보정 — 검사 정책 1.1.5

2026-11-24 전체 감사에서 예약 배치의 네 건이 재현됐다. INTC·LITE·PLTR의 2024-10-15 GOOGLEFINANCE 행은 세 종목 모두 10월 14일 시가·고가·저가·종가를 반복했고 거래량도 정규장 저장본보다 작았다. 당시 저장된 정규장 가격은 Yahoo의 같은 거래일 가격을 현재 허용 범위 안에서 충족했다. NDX의 2022-12-05 시가 11,994.26은 당일 고가 11,957.36보다 높았다. Yahoo는 저장된 시가 11,899.54와 나머지 가격을 확인했다. [실패한 예약 배치](https://github.com/powerpower2005/buyORsell/actions/runs/45387907748) · [전체 감사 원본](https://github.com/powerpower2005/buyORsell/actions/runs/45411127033/artifacts/14927244780).

검사 정책에 네 종목·날짜의 관측 OHLCV와 검증값을 기록했다. 원본 행이 정확히 일치할 때만 정규장 저장본을 사용하며, 이미 검증값으로 반환되는 행도 허용한다. 원본 재현에서는 기존 설정으로 네 건 모두 실패했고 보정 후 각 1,032개 일봉의 가격과 거래일이 Yahoo 독립 검증을 통과했다.

## NDX 2023-07-25 시가 보정 — 검사 정책 1.1.6

2026-11-26 예약 수집과 자동 복구에서 NDX 일봉의 가격 범위 오류가 반복됐다. 격리 조회에서 GOOGLEFINANCE는 7월 24일 종가 15,448.02를 7월 25일 시가로 반환했다. 이 값은 7월 25일 저가 15,482.04보다 낮다. 저장된 7월 25일 시가 15,483.06과 고가·저가·종가는 Yahoo와 일치했고 종가 15,561.42는 Nasdaq의 FRED 시계열에서도 확인했다. [격리 조회 원본](https://github.com/powerpower2005/buyORsell/actions/runs/45810715210/artifacts/15113751019) · [Yahoo 가격](https://query1.finance.yahoo.com/v8/finance/chart/%5ENDX?period1=1690243200&period2=1690329600&interval=1d&events=splits) · [Nasdaq 종가](https://fred.stlouisfed.org/data/NASDAQ100)

이 관측값과 날짜·OHLCV가 정확히 일치할 때만 시가를 15,483.06으로 바꾼다. 정상 공급자 응답은 그대로 사용하고, 다른 원본값은 다시 검토한다. 회귀 테스트에서 보정 전 가격 범위 실패, 보정 후 저장값 및 독립 가격과의 일치, 다른 원본값 거부를 확인했다.

감사에서 저장한 2022-10-17~2026-11-24 NDX 원본을 보정 후 다시 검증했다. 전체 1,031개 거래일의 가격 범위·저장 날짜 보존·Yahoo 독립 가격 검사를 통과했다.

## 2026-11-27 미국 단축장 일봉 복구 — 검사 정책 1.1.7

2026-12-01 복구에서 AAPL·BE·CRM·INTC·LITE·TSLA·VRT의 11월 27일 일봉이 GOOGLEFINANCE 응답에 없었다. 전체 보관 구간, 11월 25일~12월 1일 구간, 해당 거래일만 포함한 구간에서 동일한 누락을 재현했다. NYSE와 Nasdaq은 11월 27일 오후 1시(미 동부시간)에 장을 마감했고, Yahoo와 Nasdaq 거래 이력은 7개 종목 모두 일봉을 반환했다. [실패 실행](https://github.com/powerpower2005/buyORsell/actions/runs/46566094339) · [Google Finance 조회 결과](https://github.com/powerpower2005/buyORsell/actions/runs/46567525491/artifacts/15448187980) · [NYSE 일정](https://www.nyse.com/trade/hours-calendars) · [Nasdaq 일정](https://www.nasdaq.com/market-activity/stock-market-holiday-schedule).

CRM·INTC·LITE·VRT는 Yahoo와 Nasdaq 가격으로 확인한 기존 Google Finance 일봉을 보존한다. 아직 게시되지 않은 AAPL·BE·TSLA는 Yahoo의 가격과 대조한 Nasdaq OHLCV를 사용하며 시세 파일에 `Nasdaq:api.nasdaq.com`을 기록한다. 일봉 복구는 종목·거래일별로 등록하며 11월 25일과 30일의 Google Finance OHLCV가 조회에서 모두 일치할 때만 누락일을 삽입한다. 삽입 뒤에도 전체 구간을 독립 가격과 대조한다. 각 종목의 정확한 가격·거래량과 조회 링크는 [수집 무결성 설정](../config/collection-integrity.json)에 있다.

2026-12-01 검증에서 격리 조회의 양옆 일봉으로 7개 보정을 재현하고 전후 3거래일의 OHLC를 Yahoo와 대조했다. 수집 테스트 36개, 거래일 최신성 검사, 활성 일봉 20개와 주봉·월봉을 포함한 60개 파일 검사, 워크플로 구문 검사가 통과했다.

## 2026-12-05 공급자 재조회 — 검사 정책 1.1.8

12월 5일에는 GOOGLEFINANCE가 11월 27일 단축장 일봉을 다시 반환했다. AAPL의 값은 승인본과 일치했다. BE·INTC·LITE·TSLA의 값에는 종가 차이가 있었고 CRM·VRT는 거래량이 달랐다. AAPL·CRM·INTC·LITE·TSLA의 11월 30일 기준봉은 OHLC가 같고 거래량만 갱신됐다. Yahoo의 11월 27일 OHLC와 대조해 기존 승인 일봉을 유지하고, 재현한 공급자 행과 기준봉만 정확한 값으로 등록했다. 등록 값과 같은 날의 미검토 응답 및 가격 기준이 달라진 기준봉은 계속 중단한다. [실패 보고서](https://github.com/powerpower2005/buyORsell/actions/runs/47391591535#artifacts) · [공급자 재조회](https://github.com/powerpower2005/buyORsell/actions/runs/47478687704#artifacts) · [보정 근거](../config/collection-integrity.json)

LS ELECTRIC의 12월 4일은 GOOGLEFINANCE와 Yahoo의 재조회에서 정규장 OHLC `172700 / 173900 / 154500 / 155700`이 일치했다. Naver 차트 응답의 종가는 `160600`으로 달랐다. 회복한 공급자값은 전체 보관 구간의 검사를 다시 거치며 가격 불일치 예외를 추가하지 않았다. [Yahoo 일봉](https://query1.finance.yahoo.com/v8/finance/chart/010120.KS?period1=1796342400&period2=1796428800&interval=1d) · [Naver 일봉](https://fchart.stock.naver.com/sise.nhn?symbol=010120&timeframe=day&count=12&requestType=0)
