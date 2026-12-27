import { describe, expect, it } from 'vitest';
import {
  applyPhoto,
  diffPhotoAccount,
  extractAccountNumber,
  guessAccountByHoldings,
  guessAccountByTotal,
  isNhBalanceScreen,
  isShinhanBalanceScreen,
  matchAccountByNumber,
  matchHoldings,
  parseAccountScreen,
  photoAccountsFromText,
  photoAccountsToText,
  photoTotal,
  replaceAccountNumberMapping,
} from '../src/data/photo';
import { emptyHoldings, type HoldingsState } from '../src/data/holdings';
import { nhTableRects } from '../src/ui/photo';

// 실제 OCR 결과의 모양(아이콘 찌꺼기, '주'→'%', 두 줄 이름, 메뉴 줄)을 흉내 낸 가상 값
const ISA_TEXT = `1:25 BW ㆍ all €
J 15&  gaol < =
o
1,000,500&
-3,000%(-0.30%) 일간 수익
계좌      수익      세금      배당      추이      비중
투자
시세 평가                        총수익 ㆍ 직접설정순
KODEX                           400,000
S  미국배당커버드콜액티브          -20,000원 (-4.76%)
40주
S  TIGER 0|2S&P500            350,000
35%                                   +10,000% (+2.94%)
TIGER                            250,000
(er  미국나스닥100레버리지.        이 12.345원(-4.7350)
20주
현금
(w]  원                                     500원
@ 관리
친구와 함께 하는 게임  다운로드`;

const IRP_TEXT = `© 신한투자증권(주) IRP ^ wos
300,100&
투자
시세 평가   총수익 ㆍ 직접설정순
TIGER 미국테크10610                      200,000원
(er  INDXX                       +50,000%! (+33.33%)
80%
현금성자산                               100원
증권사 미제공                                        0.00원 (0.00%)
흔 관리`;

const US_TEXT = `03 종합   gages
1,500,000 v
-1,000원(-0.1%) 일간 수익
투자
시세 평가   총수익 ㆍ 직접설정순
@  TSLA                           900,000원
10주                                       +400,000원 (+80.00%)
숭  ㅠㅠ                             500,000원
5주                                         -10,000원 (-1.96%)
현금
(w]  원                                 60,000원
@  달러                               $10.50`;

function holdings(): HoldingsState {
  const h = emptyHoldings();
  h.rows = [
    { account: 'ISA', code: '441640', name: 'KODEX 미국배당커버드콜액티브', currency: 'KRW', quantity: 30, avgPrice: 10000, price: 10000, costKRW: 300000 },
    { account: 'ISA', code: '360750', name: 'TIGER 미국S&P500', currency: 'KRW', quantity: 35, avgPrice: 9000, price: 9000 },
    { account: 'ISA', code: '418660', name: 'TIGER 미국나스닥100레버리지(합성)', currency: 'KRW', quantity: 20, avgPrice: 15000, price: 12000, costKRW: 300000 },
    { account: 'IRP', code: '381170', name: 'TIGER 미국테크TOP10 INDXX', currency: 'KRW', quantity: 70, avgPrice: 2000, price: 2500 },
    { account: '종합', code: 'TSLA', name: '테슬라', currency: 'USD', quantity: 10, avgPrice: 30, price: 60 },
    { account: '종합', code: 'TLT', name: '아이셰어즈 20+년 미국 국채 ETF', currency: 'USD', quantity: 5, avgPrice: 75, price: 70 },
  ];
  return h;
}

const ACCOUNTS = ['종합', 'ISA', '금계좌', '연금1', '연금2', 'IRP'];

describe('계좌 화면 사진 읽기', () => {
  it('두 줄 이름 · 수량 표기 오류 · 부호 없는 손익을 읽고, 합계가 화면 총액과 맞는다', () => {
    const r = parseAccountScreen(ISA_TEXT, ACCOUNTS);
    expect(r.account).toBeNull(); // 'ISA' 제목을 못 읽음
    expect(r.total).toBe(1_000_500);
    expect(r.rows.map((x) => [x.quantity, x.value, x.pnl])).toEqual([
      [40, 400_000, -20_000],
      [35, 350_000, 10_000],
      [20, 250_000, null], // 손익 부호를 못 읽음 → 비움
    ]);
    expect(r.cashKRW).toBe(500);
    expect(r.rows[0].ocrName).toContain('미국배당커버드콜액티브'); // '배당'이 들어간 이름도 메뉴로 오인하지 않음
  });

  it('계좌 이름(IRP) · 현금성자산', () => {
    const r = parseAccountScreen(IRP_TEXT, ACCOUNTS);
    expect(r).toMatchObject({ account: 'IRP', total: 300_100, cashKRW: 100 });
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({ quantity: 80, value: 200_000, pnl: 50_000 });
    expect(r.rows[0].ocrName).toContain('INDXX');
  });

  it('달러 현금 · 이름을 못 읽은 종목은 같은 수량으로 맞춘다', () => {
    const r = matchHoldings(parseAccountScreen(US_TEXT, ACCOUNTS), holdings());
    expect(r).toMatchObject({ account: '종합', cashKRW: 60_000, cashUSD: 10.5 });
    expect(r.rows.map((x) => [x.code, x.matched])).toEqual([
      ['TSLA', 'name'],
      ['TLT', 'quantity'],
    ]);
    expect(r.rows[1].currency).toBe('USD');
  });

  it('계좌를 못 읽으면 총액이 가까운 계좌, 이름은 비슷한 보유 종목으로', () => {
    const h = holdings();
    const parsed = parseAccountScreen(ISA_TEXT, ACCOUNTS);
    parsed.account = guessAccountByTotal(parsed.total, { ISA: 1_010_000, 종합: 5_000_000 });
    expect(parsed.account).toBe('ISA');
    const r = matchHoldings(parsed, h);
    expect(r.rows.map((x) => x.code)).toEqual(['441640', '360750', '418660']);
  });

  it('적용: 그 계좌만 바뀌고, 손익을 못 읽은 종목은 예전 매입금액(수량 비례) 유지', () => {
    const h = holdings();
    const parsed = matchHoldings({ ...parseAccountScreen(ISA_TEXT, ACCOUNTS), account: 'ISA' }, h);
    const next = applyPhoto(h, 'ISA', parsed.rows, parsed.cashKRW, parsed.cashUSD, 1400);
    const isa = next.rows.filter((r) => r.account === 'ISA');
    expect(isa.map((r) => [r.code, r.quantity, r.costKRW, r.price])).toEqual([
      ['441640', 40, 420_000, 10_000],
      ['360750', 35, 340_000, 10_000],
      ['418660', 20, 300_000, 12_500],
    ]);
    expect(next.rows.filter((r) => r.account !== 'ISA')).toEqual(h.rows.filter((r) => r.account !== 'ISA'));
    expect(next.cash).toEqual([{ account: 'ISA', currency: 'KRW', amount: 500 }]);
  });
});

describe('OCR 오류 대응', () => {
  it("'원'을 숫자로 읽은 금액(21,833,1208)과 '…'로 줄인 이름", () => {
    const text = `ISA
1,000,500원
투자
시세 평가   총수익 ㆍ 직접설정순
KODEX                           400,0008
S  미국배당커버드콜액티브          -20,000원 (-4.76%)
40주
TIGER                            350,000원
(er  미국나스닥100레버리지...        -10,000원(-2.8%)
35주
현금
(w]  원                                     250,500원`;
    const r = matchHoldings(parseAccountScreen(text, ACCOUNTS), holdings());
    expect(r.rows.map((x) => [x.code, x.quantity, x.value, x.pnl])).toEqual([
      ['441640', 40, 400_000, -20_000],
      ['418660', 35, 350_000, -10_000],
    ]);
    expect(r.rows[1].matched).toBe('name');
  });
});

describe('다른 계좌 종목과의 오인 방지', () => {
  it("이 계좌에 없는 종목이 다른 계좌의 'TIGER 미국…' 종목과 맞춰지지 않는다", () => {
    const h = holdings();
    h.rows = h.rows.filter((r) => r.code !== '418660'); // ISA 에서 레버리지 ETF 없음
    h.rows.push({ account: '연금1', code: '360750', name: 'TIGER 미국S&P500', currency: 'KRW', quantity: 7, avgPrice: 9000, price: 9000 });
    const parsed = { account: 'ISA', total: null, cashKRW: null, cashUSD: null, rows: [{ name: 'TIGER 미국나스닥100레버리지.', ocrName: 'TIGER 미국나스닥100레버리지.', code: '', currency: 'KRW' as const, quantity: 20, value: 250_000, pnl: null, matched: null }] };
    expect(matchHoldings(parsed, h).rows[0].matched).toBeNull();
  });
});

// NH 나무 '주식 잔고 · 손익' 4열 표 형식 (실제 OCR 오인 패턴 포함)
const NH_ISA_TEXT = `7:49 BW
< 통합?     주식 잔고 ㆍ손익 ㅜ
208-02-841396       v | 예수금 | 전체잔고
154중개형] 정병호
주식잔고             매매손익
비용포함 Ww 6
매입금액           69,613,028 _ 평가손익               -987,598
평가금액          68,625430 、 수익률                -1.41%
총자산 ?        68,641,284 、 국내마2예수금 。  15,854
£29: 평가손익 * BT4Y : 매입가 ㆍ
국가* 구분* 。 수익률 ＊ _ 평가금액 *    현재가 _ㆍ
TIGER
미국5&0500      -710,558       463     25,764
국내             현금          -5.95% 11,218,490            24,230
ㅠ668미국나스닥
100러버리지(합성) 3043515              1,105             29,465
국내              현금            9.34% 35,603,100             32,220
KODEX 미국배당
커버드콜액티브          -3,320,555              1,952             12,871
국내             현금 -13.21% 21,803,840            11,170
<) 23:00~03:00 :잔고, 순자산액 등 변동여부 있음`;

const NH_PENSION_FULL_TEXT = `7:49 BVH
< 통합?   주식 잔고 ㆍ손익 ㅜ
206-02-603940      I (PE | —
[1004 연금저축펀드] 정병호
주식잔고           매매손익
매입금액    67,870239 _ 평가손익     5,287,966
평가금액          73,158,205 、 수익률<                 7.79%
총자산 ?        73,163,408 、 국내마2예수금 5203
22%: WEY. 잔고수량 ㆍ 、 매입가 ㆍ
be 구분* 、 수익률 ＊ _ WY. 현재가 ＊
TIGER
15290     -953,001      754    25,493
국내              현금           -4.95% 18,269,420             24,230
TIGER
Lc 2           5,979,467               503            15,667
국내     #2 75.87% 13,860,165    27,555
KODEX 미국배당
oan | EEE     1,583    12,792
국내             #2 12.68% 17,682,110            11,170
TIGER
바래 | 22935             1,614            12,711
국내     #2 13.79% 23346510    14,465
© 23:00~03:00 : 잔고, 순자산액 등 변동여부 있음`;

const NH_PENSION_NAMES = `TIGER
미국50500
국내            현금
TIGER
미국테크10010
국내            현금
KODEX 미국배당
커버드콜액티브
국내            현금
TIGER
미국배당다우존스
국내            현금`;

const NH_PENSION_NUMS = `-953,001             754          25,493
-4.95% 18,269,420         24,230
5,979,467            503         15,667
75.87% 13,860,165         27,555
-2,567,855          1,583         12,792
-12.68% 17,682,110       11,170
2,829,355        1,614       12,711
13.79% 23,346,510             14,465`;

describe("NH 나무 '주식 잔고 · 손익' 화면 읽기", () => {
  it('기존 화면과 NH 잔고 표 형식을 정확히 구분한다', () => {
    expect(isNhBalanceScreen(NH_ISA_TEXT)).toBe(true);
    expect(isNhBalanceScreen(NH_PENSION_FULL_TEXT)).toBe(true);
    expect(isNhBalanceScreen(ISA_TEXT)).toBe(false);
    expect(isNhBalanceScreen(IRP_TEXT)).toBe(false);
    expect(isNhBalanceScreen(US_TEXT)).toBe(false);
  });

  it('ISA중개형(154중개형 OCR 오인 포함) 전체 텍스트에서 계좌 · 총자산 · 예수금 · 모든 종목을 읽는다', () => {
    const r = parseAccountScreen(NH_ISA_TEXT, ACCOUNTS);
    expect(r.account).toBe('ISA');
    expect(r.total).toBe(68_641_284);
    expect(r.cashKRW).toBe(15_854);
    expect(r.rows.map((x) => [x.ocrName, x.quantity, x.value, x.pnl])).toEqual([
      ['TIGER 미국S&P500', 463, 11_218_490, -710_558],
      ['미국나스닥 100레버리지(합성)', 1_105, 35_603_100, 3_043_515],
      ['KODEX 미국배당 커버드콜액티브', 1_952, 21_803_840, -3_320_555],
    ]);
    expect(photoTotal(r.rows, r.cashKRW, r.cashUSD, 1400)).toBe(68_641_284);
  });

  it('열 분리 크롭 텍스트가 있으면 4개 종목 이름과 정확한 평가손익을 모두 읽는다', () => {
    const r = parseAccountScreen(NH_PENSION_FULL_TEXT, ACCOUNTS, { namesText: NH_PENSION_NAMES, numsText: NH_PENSION_NUMS });
    expect(r.account).toBeNull();
    expect(r.accountHint).toBe('연금');
    expect(r.total).toBe(73_163_408);
    expect(r.cashKRW).toBe(5_203);
    expect(r.rows.map((x) => [x.ocrName, x.quantity, x.value, x.pnl])).toEqual([
      ['TIGER 미국S&P500', 754, 18_269_420, -953_001],
      ['TIGER 미국테크TOP10', 503, 13_860_165, 5_979_467],
      ['KODEX 미국배당 커버드콜액티브', 1_583, 17_682_110, -2_567_855],
      ['TIGER 미국배당다우존스', 1_614, 23_346_510, 2_829_355],
    ]);
    expect(photoTotal(r.rows, r.cashKRW, r.cashUSD, 1400)).toBe(73_163_408);
  });

  it('전체 텍스트만 있을 때도 깨진 평가손익(EEE · 22935)을 매입가로 복구하고 합계가 일치한다', () => {
    const r = parseAccountScreen(NH_PENSION_FULL_TEXT, ACCOUNTS);
    expect(r.rows.map((x) => [x.quantity, x.value])).toEqual([
      [754, 18_269_420],
      [503, 13_860_165],
      [1_583, 17_682_110],
      [1_614, 23_346_510],
    ]);
    // 3번째(EEE)와 4번째(22935)는 value - qty * avgPrice 로 복구
    expect(r.rows[2].pnl).toBe(17_682_110 - 1_583 * 12_792);
    expect(r.rows[3].pnl).toBe(23_346_510 - 1_614 * 12_711);
    expect(photoTotal(r.rows, r.cashKRW, r.cashUSD, 1400)).toBe(73_163_408);
  });

  it("연금저축 힌트로 비슷한 금액의 다른 계좌(ISA · 금계좌)로 오인하지 않고, 계좌번호 끝자리 매핑도 지원한다", () => {
    expect(guessAccountByTotal(73_163_408, { ISA: 73_000_000, 연금1: 3_400_000, 연금2: 70_000_000 }, '연금')).toBe('연금2');
    // 연금 계좌가 totals 에 아직 없어도 금계좌로 절대 오인하지 않음
    expect(guessAccountByTotal(3_387_380, { 금계좌: 3_390_000, 종합: 50_000_000 }, '연금')).toBeNull();
    // 원금 보조 기준(maxDiff=0.35)으로 연금1(6800만)과 연금2(366만) 중 연금2 선택
    expect(guessAccountByTotal(3_387_380, { 금계좌: 3_390_000, 연금1: 68_000_000, 연금2: 3_662_202 }, '연금', 0.35)).toBe('연금2');
    expect(matchAccountByNumber(NH_PENSION_FULL_TEXT, { '3940': '연금2', '1396': 'ISA' })).toBe('연금2');
    // 연금 계좌가 하나뿐이면 바로 매칭
    const single = parseAccountScreen(NH_PENSION_FULL_TEXT, ['종합', 'ISA', '연금']);
    expect(single.account).toBe('연금');
  });

  it('NH 표 영역 계산(nhTableRects)이 종목명 열과 숫자 열을 겹치지 않게 나눈다', () => {
    const rects = nhTableRects(
      [
        {
          text: '국가 구분 수익률 평가금액 현재가',
          bbox: { x0: 60, y0: 899, x1: 849, y1: 925 },
          words: [
            { text: '구분', bbox: { x0: 156, y0: 899, x1: 220, y1: 925 } },
            { text: '수익률', bbox: { x0: 305, y0: 899, x1: 381, y1: 925 } },
          ],
        },
        {
          text: '국내 현금 -4.95% 18,269,420 24,230',
          bbox: { x0: 15, y0: 1040, x1: 847, y1: 1069 },
          words: [{ text: '현금', bbox: { x0: 185, y0: 1040, x1: 226, y1: 1069 } }],
        },
        { text: '23:00~03:00 : 잔고, 순자산액 등 변동여부 있음', bbox: { x0: 42, y0: 1690, x1: 675, y1: 1719 } },
      ],
      860,
      2000,
    );
    expect(rects).not.toBeNull();
    expect(rects!.names).toEqual({ left: 0, top: 931, width: 232, height: 753 });
    expect(rects!.nums).toEqual({ left: 236, top: 931, width: 624, height: 753 });
  });

  it('연금 헤더를 놓쳐도 보유 종목 겹침과 금계좌 제외 규칙으로 금계좌 대신 연금2를 고른다', () => {
    const h = emptyHoldings();
    h.rows = [
      { account: '금계좌', code: 'M04020000', name: '금 99.99_1Kg', currency: 'KRW', quantity: 25, avgPrice: 130_000, price: 135_000 },
      { account: '연금2', code: '379810', name: 'KODEX 미국나스닥100', currency: 'KRW', quantity: 130, avgPrice: 26_000, price: 24_665 },
    ];
    const totals = { 금계좌: 3_385_000, 연금2: 3_210_000 };
    const parsed = {
      account: null,
      accountHint: null, // 연한 회색 '[100세 연금저축펀드]' 를 OCR 이 놓친 상황
      stockScreen: true,
      total: 3_387_380,
      cashKRW: 8_275,
      cashUSD: null,
      rows: [{ name: 'KODEX 미국나스닥100', ocrName: 'KODEX 미국나스닥100', code: '', currency: 'KRW' as const, quantity: 137, value: 3_379_105, pnl: -283_097, matched: null }],
    };
    // 1) 보유 종목 겹침으로 연금2 선택 (금계좌 총액이 더 가까워도!)
    expect(guessAccountByHoldings(parsed, h, totals)).toBe('연금2');
    // 2) 총액 추측도 주식 잔고 화면(excludeGold=true)에서는 금계좌를 제외하고 연금2 선택
    expect(guessAccountByTotal(parsed.total, totals, null, 0.15, true)).toBe('연금2');
    // 3) NH 금계좌가 연금 계좌(206-02-801564)와 끝자리 4자리가 겹쳐도 주식 잔고/연금 힌트에서는 금계좌로 오인하지 않음
    expect(matchAccountByNumber('206-02-801564', { '1564': '금계좌' }, { hint: '연금', excludeGold: true })).toBeNull();
    expect(matchAccountByNumber('206-02-801564', { '1564': '금계좌' }, { excludeGold: true })).toBeNull();
  });
});

// 신한 SOL증권 '잔고' (퇴직연금 IRP · 보유 카드 형식, 실제 OCR 오인 포함)
const SHINHAN_IRP_TEXT = `8:38 BI ㆍ al @
< 전고 ~
퇴직연금 IFA _해외주식 RIA FU ㅠ
033-11-284735 [IRP] 정병호
전체 불31306웨 금융상품 모든 연금
보유 손익 _ 내역 _ 배당
평가금액
으
31,600,270원
49,563,4908! (+43.40%)
매수금액 22,036,780원
투자가능금액 0원
평가금액 v 은 i=
TIGER O|ZEISTOP10INDXX ~~ 21,575,565원
현금 783주 410,182,4902 (+89.37%)
매수금액 11,393,075원、 평균단가 14,551원
평가금액 21,575,565원_ 현재가 27,555원
미567062050액티브 적격 10,024,705원
현금 619주 v619,0008! (-5.829%)
매수금액 10,643,705원、 평균단가 17,195원
평가금액 _10,024,705원 _ 현재가 16,195원
홈 _ 관심 _잔고 현재가 FE OD`;

describe("신한 SOL증권 '잔고' 카드 화면 읽기", () => {
  it('신한 잔고 화면과 NH · 기존 화면을 정확히 구분한다', () => {
    expect(isShinhanBalanceScreen(SHINHAN_IRP_TEXT)).toBe(true);
    expect(isShinhanBalanceScreen(NH_ISA_TEXT)).toBe(false);
    expect(isShinhanBalanceScreen(NH_PENSION_FULL_TEXT)).toBe(false);
    expect(isShinhanBalanceScreen(ISA_TEXT)).toBe(false);
    expect(isShinhanBalanceScreen(IRP_TEXT)).toBe(false);
  });

  it('IRP 계좌 · 계좌번호 · 투자가능금액 · 보유 종목(수량 · 평가금 · 매수금액 기준 정확한 손익)을 읽는다', () => {
    const r = parseAccountScreen(SHINHAN_IRP_TEXT, ACCOUNTS);
    expect(r.account).toBe('IRP');
    expect(r.accountNumber).toBe('033-11-284735');
    expect(r.total).toBe(31_600_270);
    expect(r.cashKRW).toBe(0);
    expect(r.rows.map((x) => [x.quantity, x.value, x.pnl])).toEqual([
      [783, 21_575_565, 10_182_490],
      [619, 10_024_705, -619_000],
    ]);
    expect(photoTotal(r.rows, r.cashKRW, r.cashUSD, 1400)).toBe(31_600_270);
  });
});

describe('사진 업데이트 계좌번호 교체 · 기존 계좌 대비 변경점(diff)', () => {
  it('NH 및 타사 계좌번호 형식을 추출하고 날짜(YYYY-MM-DD)는 제외한다', () => {
    expect(extractAccountNumber('2026-12-27 206-02-801564 [중개형 ISA]')).toBe('206-02-801564');
    expect(extractAccountNumber('2028-04-01 미래에셋 123-456789-01')).toBe('123-456789-01');
    expect(extractAccountNumber('한투 123-45-678901-01')).toBe('123-45-678901-01');
    expect(extractAccountNumber('키움 1234-5678')).toBe('1234-5678');
    expect(extractAccountNumber('기준일 2026-12-27 총자산 1,000,000원')).toBeNull();
  });

  it('같은 계좌에 새 계좌번호를 연결하면 구 계좌번호 매핑을 깔끔하게 교체하고 직렬화 왕복이 일치한다', () => {
    const prev = { '206-01-111111': 'ISA', '206-02-801564': '연금2' };
    const rep = replaceAccountNumberMapping(prev, 'ISA', '206-05-999999');
    expect(rep.changed).toBe(true);
    expect(rep.prevNumber).toBe('206-01-111111');
    expect(rep.map).toEqual({ '206-02-801564': '연금2', '206-05-999999': 'ISA' });
    expect(photoAccountsFromText(photoAccountsToText(rep.map))).toEqual(rep.map);
  });

  it('기존 계좌 대비 종목 추가 · 제외 · 수량 변경 · 현금 변동 · 총액 차이를 정확히 계산한다', () => {
    const h: HoldingsState = {
      ...emptyHoldings(),
      rows: [
        { account: 'ISA', code: '418660', name: 'TIGER 미국나스닥100레버리지(합성)', currency: 'KRW', quantity: 1000, avgPrice: 30_000, price: 32_000, costKRW: 30_000_000 },
        { account: 'ISA', code: '441640', name: 'KODEX 미국배당커버드콜액티브', currency: 'KRW', quantity: 500, avgPrice: 12_000, price: 11_000, costKRW: 6_000_000 },
        { account: 'ISA', code: '360750', name: 'TIGER 미국S&P500', currency: 'KRW', quantity: 100, avgPrice: 25_000, price: 25_000, costKRW: 2_500_000 },
      ],
      cash: [{ account: 'ISA', currency: 'KRW', amount: 50_000 }],
    };

    const diff = diffPhotoAccount(
      h,
      'ISA',
      [
        { name: 'TIGER 미국나스닥100레버리지(합성)', ocrName: '', code: '418660', currency: 'KRW', quantity: 1200, value: 39_600_000, pnl: 3_000_000, matched: 'name' },
        { name: 'TIGER 미국S&P500', ocrName: '', code: '360750', currency: 'KRW', quantity: 100, value: 2_600_000, pnl: 100_000, matched: 'name' },
        { name: 'TIGER 미국배당다우존스', ocrName: '', code: '458730', currency: 'KRW', quantity: 300, value: 4_500_000, pnl: 0, matched: 'list' },
      ],
      15_000,
      null,
      1400,
    );

    expect(diff.hasStructuralChanges).toBe(true);
    expect(diff.added).toEqual([{ name: 'TIGER 미국배당다우존스', code: '458730', qty: 300, valueKRW: 4_500_000 }]);
    expect(diff.removed).toEqual([{ name: 'KODEX 미국배당커버드콜액티브', code: '441640', prevQty: 500, prevValueKRW: 5_500_000 }]);
    expect(diff.qtyChanged).toHaveLength(1);
    expect(diff.qtyChanged[0]).toMatchObject({ code: '418660', prevQty: 1000, nextQty: 1200, deltaQty: 200 });
    expect(diff.unchangedCount).toBe(1);
    expect(diff.cashKRW).toEqual({ prev: 50_000, next: 15_000, delta: -35_000 });
    expect(diff.prevTotalKRW).toBe(40_050_000);
    expect(diff.nextTotalKRW).toBe(46_715_000);
    expect(diff.deltaTotalKRW).toBe(6_665_000);
  });
});
