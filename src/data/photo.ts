import type { Currency } from '../types';
import { holdingKey, rowCostKRW, rowValueKRW, type HoldingRow, type HoldingsState } from './holdings';

// ─────────────────────────────────────────────────────────────
// 증권사 앱 계좌 화면 캡처(OCR 글자) → 계좌의 종목 · 수량 · 평가금 · 손익 · 현금
//  지원 형식:
//   1) 도미노/통합형: [계좌 이름] [총액] … '투자' 목록(종목명 평가금 / 수량 손익) … '현금' 목록
//   2) NH 나무 '주식 잔고 · 손익' 표: 요약(매입금액 · 평가금액 · 총자산 · 예수금) + 4열 표(종목명/국가·구분 | 평가손익/수익률 | 잔고수량/평가금액 | 매입가/현재가)
//   3) 신한 SOL증권 '잔고' 카드: 요약(평가금액 · 매수금액 · 투자가능금액) + 종목 카드(종목명 평가금 / 현금 N주 손익 / 매수금액·평균단가 / 평가금액·현재가)
//  OCR 은 '주'·'원' 같은 글자를 자주 틀리므로 숫자와 줄 구조로 읽고,
//  종목 이름은 지금 보유 종목과 비슷한 이름 → 같은 수량 → 비슷한 금액 순으로 맞춘다.
// ─────────────────────────────────────────────────────────────

export interface OcrPage {
  text: string;
  /** NH 잔고 표처럼 계좌 박스가 테두리 안에 있을 때 따로 읽은 상단 계좌 영역 텍스트 */
  accountText?: string;
  /** NH 잔고 표처럼 세로 열이 촘촘한 화면에서 열 단위로 다시 읽은 보조 텍스트 */
  namesText?: string;
  numsText?: string;
}

export interface PhotoRow {
  name: string;
  /** 지금 보유 종목과 맞춘 경우 그 종목의 코드 · 통화 */
  code: string;
  currency: Currency;
  quantity: number | null;
  /** 평가금 (원) */
  value: number | null;
  /** 평가손익 (원), 못 읽으면 null */
  pnl: number | null;
  /** OCR 원문 이름 (확인용) */
  ocrName: string;
  /** name/quantity/value: 지금 보유 종목과 맞춤 · list: NH 종목 목록에서 찾음 */
  matched: 'name' | 'quantity' | 'value' | 'list' | null;
  /** 종목 목록에서 앞부분이 같은 종목이 여러 개일 때 고를 후보 */
  candidates?: { code: string; name: string; market?: 'KR' | 'US' }[];
}

export interface PhotoResult {
  account: string | null;
  /** 계좌 유형 힌트(예: '연금' — 연금1 · 연금2처럼 여러 개일 때 추측 범위를 좁히는 용도) */
  accountHint?: string | null;
  /** 화면에서 읽은 계좌번호(예: 206-02-801564). 파일명은 쓰지 않는다 */
  accountNumber?: string | null;
  /** NH '주식 잔고 · 손익' 같은 주식 전용 잔고 화면인지 (금현물 계좌 오인 방지) */
  stockScreen?: boolean;
  /** 화면 맨 위 총액 (원) */
  total: number | null;
  rows: PhotoRow[];
  cashKRW: number | null;
  cashUSD: number | null;
}

/**
 * 쉼표로 묶인 금액. '원'을 숫자 하나로 잘못 읽는 경우(21,833,1208)가 있어,
 * 세 자리씩 맞게 묶인 뒤에 붙은 숫자 한 개는 금액에서 뺀다.
 */
const AMOUNT = /[+\-−~]?\d{1,3}(?:[,.]\d{3})+(?=\d?(?![\d.,]*\d))/g;
const toNum = (s: string) => Number(s.replace(/[+\-−~,.]/g, '')) * (/^[\-−~]/.test(s) ? -1 : 1);
const signed = (s: string) => /^[+\-−~]/.test(s);
/** 앱 화면의 메뉴 · 광고 줄 (종목 이름에 '배당' 같은 글자가 들어가므로 줄 모양으로 거른다) */
const STOP = /^(?:시세\s*평가.*|.*총\s*수익.*|.*직접설정.*|.*일간\s*수익.*|계좌\s+수익.*|.*세금\s+배당.*|.*\s관리$|.*관리$|친구와.*|.*다운로드.*|AD\s.*|.*국민 협동.*|자산\s+관심.*|증권사 미제공.*)$/;

export const norm = (s: string) => s.replace(/[\s()·.,|_\-]/g, '').toUpperCase();
export function similarity(a: string, b: string): number {
  const A = norm(a);
  const B = norm(b);
  if (!A || !B) return 0;
  if (A === B) return 1;
  const grams = (s: string) => {
    const m = new Map<string, number>();
    for (let i = 0; i < s.length - 1; i++) m.set(s.slice(i, i + 2), (m.get(s.slice(i, i + 2)) ?? 0) + 1);
    return m;
  };
  const ga = grams(A);
  const gb = grams(B);
  let inter = 0;
  for (const [g, n] of ga) inter += Math.min(n, gb.get(g) ?? 0);
  return (2 * inter) / (A.length - 1 + B.length - 1 || 1);
}

/** 앱이 긴 이름을 '…'로 줄인 경우: 줄이기 전 앞부분이 보유 종목 이름의 앞부분과 같으면 맞춘다 */
function prefixScore(ocr: string, name: string): number {
  if (!/(\.{1,3}|…)\s*$/.test(ocr.trim())) return 0;
  const head = norm(ocr.replace(/(\.{1,3}|…)\s*$/, ''));
  return head.length >= 6 && norm(name).startsWith(head) ? 0.95 : 0;
}

/** 이름 앞의 아이콘 OCR 찌꺼기 (S, (er, @, 숭 …) 제거 */
function cleanName(s: string): string {
  return s
    .replace(/^[^A-Za-z가-힣]*/, '')
    .replace(/^(?:[A-Za-z]{1,2}|\(er|er|숭|으|ㅇ|[가-힣])\s+(?=\S{2,})/, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function detectAccount(lines: string[], accounts: string[], accountText?: string): { account: string | null; hint: string | null } {
  const stopIdx = lines.findIndex((l) => /^주식\s*잔고$|^매매손익$|^매입금액|^투자$/.test(l));
  const headLines = stopIdx > 0 ? lines.slice(0, stopIdx) : lines.slice(0, 5);
  const head = [accountText ?? '', ...headLines].join(' ');
  const alias: [RegExp, string][] = [
    [/금현물|금\s*계좌/, '금계좌'],
    [/IRP/i, 'IRP'],
    [/ISA|중개형/i, 'ISA'],
  ];
  const byName = [...accounts].sort((a, b) => b.length - a.length).find((a) => head.includes(a));
  if (byName) return { account: byName, hint: null };
  for (const [re, name] of alias) if (re.test(head) && accounts.includes(name)) return { account: name, hint: null };
  if (/연금|저축\s*펀드|100[세A4M]\s*[^\n]{0,6}펀드/.test(head)) {
    const pensions = accounts.filter((a) => a.includes('연금'));
    if (pensions.length === 1) return { account: pensions[0], hint: null };
    if (pensions.length > 1) return { account: null, hint: '연금' };
  }
  return { account: null, hint: null };
}

/** 화면 텍스트에서 증권 계좌번호(NH 3-2-6, 타사 3-2-6-2 · 3-6-2 · 3-3-6 · 4-4 등)를 추출한다. 날짜(YYYY-MM-DD)는 제외 */
export function extractAccountNumber(text: string): string | null {
  const re = /\b(\d{3}-\d{2}-\d{6}(?:-\d{2})?|\d{3}-\d{6}-\d{2}|\d{3}-\d{3}-\d{6}|\d{4}-\d{4})\b/g;
  for (const m of text.matchAll(re)) {
    const val = m[1];
    if (/^(?:19|20)\d\d-(?:0[1-9]|1[0-2])-\d{2}$/.test(val)) continue;
    return val;
  }
  return null;
}

export const PHOTO_ACCOUNTS_SETTING = '사진 계좌번호 매핑';
export const PHOTO_ACCOUNTS_SETTING_NOTE = '사진 업데이트에서 학습한 계좌번호 → 계좌 이름 매핑 (대시보드가 관리)';

/** 특정 계좌에 새 계좌번호를 연결할 때, 같은 계좌에 묶여 있던 기존(구) 계좌번호 매핑을 교체한다 */
export function replaceAccountNumberMapping(
  map: Record<string, string>,
  account: string,
  accountNumber: string,
): { map: Record<string, string>; prevNumber: string | null; changed: boolean } {
  const cleanNum = accountNumber.trim();
  if (!cleanNum || !account.trim()) return { map, prevNumber: null, changed: false };
  const prevEntry = Object.entries(map).find(([num, name]) => name === account && num !== cleanNum);
  const prevNumber = prevEntry?.[0] ?? null;
  if (map[cleanNum] === account && !prevEntry) {
    return { map, prevNumber: null, changed: false };
  }
  const next: Record<string, string> = {};
  for (const [num, name] of Object.entries(map)) {
    if (name === account && num !== cleanNum) continue;
    next[num] = name;
  }
  next[cleanNum] = account;
  return { map: next, prevNumber, changed: true };
}

/** 기억된 매핑에서 특정 계좌의 현재 계좌번호를 찾는다 */
export function findAccountNumberFor(map: Record<string, string>, account: string): string | null {
  const hit = Object.entries(map).find(([, name]) => name === account);
  return hit ? hit[0] : null;
}

export function photoAccountsToText(map: Record<string, string>): string {
  return JSON.stringify(map);
}

export function photoAccountsFromText(text: string): Record<string, string> | null {
  try {
    const raw = JSON.parse(text);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof k === 'string' && typeof v === 'string' && k.trim() && v.trim()) out[k.trim()] = v.trim();
    }
    return out;
  } catch {
    return null;
  }
}

const isGoldAccount = (name: string) => /금계좌|금현물|^금$/.test(name.trim());

/** NH 계좌번호(예: 206-02-801564)가 화면에 있으면 accountMap 끝자리로 계좌 이름을 찾는다 (힌트 · 금계좌 제외 조건 준수) */
export function matchAccountByNumber(
  text: string,
  accountMap?: Record<string, string>,
  opts?: { hint?: string | null; excludeGold?: boolean },
): string | null {
  if (!accountMap) return null;
  const entries = Object.entries(accountMap);
  if (!entries.length) return null;
  for (const m of text.matchAll(/\b\d{3}-\d{2}-(\d{6})\b/g)) {
    const digits = m[0].replace(/-/g, '');
    const hit = entries.find(([suffix, name]) => {
      if (!digits.endsWith(suffix)) return false;
      if (opts?.hint && !name.includes(opts.hint)) return false;
      if (opts?.excludeGold && isGoldAccount(name)) return false;
      return true;
    });
    if (hit) return hit[1];
  }
  return null;
}

/** NH 나무 '주식 잔고 · 손익' 표 형식인지 판별 */
export function isNhBalanceScreen(text: string): boolean {
  const signals = [/주식\s*잔고|매매손익/, /매입금액|평가금액/, /총자산/, /예수금/, /잔고수량|매입가|현재가/];
  const hits = signals.filter((re) => re.test(text)).length;
  if (hits >= 3) return true;
  return /잔고수량/.test(text) && /매입가|현재가/.test(text);
}

/** 신한 SOL증권 '잔고' 카드 형식인지 판별 (퇴직연금 · 국내주식 · 해외주식 보유 화면) */
export function isShinhanBalanceScreen(text: string): boolean {
  const signals = [
    /매수금액/,
    /평균단가/,
    /투자가능금액/,
    /평가금액[^\n]*현재가/,
    /(?:현금|신용|담보)\s*[\d,]+(?:\.\d+)?\s*(?:주|%|&)/,
  ];
  return signals.filter((re) => re.test(text)).length >= 2 && (/매수금액/.test(text) || /평균단가/.test(text));
}

// ─── 신한 SOL증권 '잔고' 카드 파서 ────────────────────────────

const SHINHAN_QTY = /(?:현금|신용|담보)\s*([\d,]+(?:\.\d+)?)\s*(?:주|%|&)?/;
const SHINHAN_FOOTER = /^(?:홈\s*[|_]?\s*관심|※)/;
const SHINHAN_SORT = /^평가금액\s*(?:순|v|∨|▼|\^)/;

/** '21,575,565원' · '0원' · '21,575,5658'(원을 숫자로 오인) 에서 금액 추출 */
function parseShinhanAmount(text: string): number | null {
  const comma = /\d{1,3}(?:,\d{3})+(?=\d?(?![\d,]*\d))(?:\.\d+)?/.exec(text);
  if (comma) return Number(comma[0].replace(/,/g, ''));
  const plain = /(\d+(?:\.\d+)?)\s*원/.exec(text) ?? /(\d+(?:\.\d+)?)/.exec(text);
  return plain ? Number(plain[1]) : null;
}

export function parseShinhanBalanceScreen(text: string, accounts: string[]): PhotoResult {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const firstQtyIdx = lines.findIndex((l) => SHINHAN_QTY.test(l));
  const cardStart = firstQtyIdx > 0 ? firstQtyIdx - 1 : lines.length;
  const summaryLines = lines.slice(0, cardStart);
  const cardLines = lines.slice(cardStart);

  const { account, hint } = detectAccount(summaryLines, accounts);
  const accountNumber = extractAccountNumber(summaryLines.join('\n'));

  // 상단 요약: 평가금액 · 투자가능금액(예수금)
  let evalTotal: number | null = null;
  let cashKRW: number | null = null;
  let cashUSD: number | null = null;

  for (let i = 0; i < summaryLines.length; i++) {
    const l = summaryLines[i];
    if (SHINHAN_SORT.test(l)) continue;
    if (/^평가금액/.test(l) && evalTotal === null) {
      const same = parseShinhanAmount(l.slice(l.indexOf('평가금액') + 4));
      if (same !== null) {
        evalTotal = same;
      } else {
        for (let j = i + 1; j <= Math.min(summaryLines.length - 1, i + 3); j++) {
          if (/매수금액|투자가능/.test(summaryLines[j])) break;
          const v = parseShinhanAmount(summaryLines[j]);
          if (v !== null && v >= 100) {
            evalTotal = v;
            break;
          }
        }
      }
    }
    if (/투자가능금액|예수금/.test(l) && /\d/.test(l)) {
      const after = l.replace(/^.*?(?:투자가능금액|예수금)/, '');
      const usd = /\$\s*([\d,]+\.\d{1,2})/.exec(after);
      if (usd) cashUSD = Number(usd[1].replace(/,/g, ''));
      else {
        const v = parseShinhanAmount(after);
        if (v !== null) cashKRW = (cashKRW ?? 0) + v;
      }
    }
  }

  // 종목 카드 파싱: [종목명 평가금] → [현금 N주 손익] → [매수금액 평균단가] → [평가금액 현재가]
  type Card = {
    names: string[];
    headerVal: number | null;
    qty: number | null;
    buyCost: number | null;
    avgPrice: number | null;
    evalVal: number | null;
    curPrice: number | null;
    usd: boolean;
  };
  const rows: PhotoRow[] = [];
  let cur: Card | null = null;
  const fresh = (): Card => ({ names: [], headerVal: null, qty: null, buyCost: null, avgPrice: null, evalVal: null, curPrice: null, usd: false });

  const flush = () => {
    if (!cur) return;
    const value = cur.evalVal ?? cur.headerVal;
    const quantity = cur.qty ?? (value && cur.curPrice && cur.curPrice > 0 ? Math.round(value / cur.curPrice) : null);
    if (value !== null && value > 0) {
      let pnl: number | null = null;
      if (cur.buyCost !== null) pnl = Math.round(value - cur.buyCost);
      else if (quantity && cur.avgPrice && cur.avgPrice > 0) pnl = Math.round(value - quantity * cur.avgPrice);
      const ocrName = repairOcrName(cleanName(cur.names.join(' ')));
      rows.push({
        name: ocrName,
        ocrName,
        code: '',
        currency: cur.usd ? 'USD' : 'KRW',
        quantity,
        value,
        pnl,
        matched: null,
      });
    }
    cur = null;
  };

  for (const line of cardLines) {
    if (SHINHAN_FOOTER.test(line)) break;
    if (SHINHAN_SORT.test(line)) continue;

    if (/매수금액/.test(line)) {
      cur ??= fresh();
      const [left, right] = line.split(/평균단가/);
      const buy = parseShinhanAmount(left.slice(left.indexOf('매수금액') + 4));
      if (buy !== null) cur.buyCost = buy;
      if (right) {
        const avg = parseShinhanAmount(right);
        if (avg !== null) cur.avgPrice = avg;
      }
      if (line.includes('$')) cur.usd = true;
      continue;
    }

    if (/평가금액/.test(line) && /현재가/.test(line)) {
      cur ??= fresh();
      const [left, right] = line.split(/현재가/);
      const ev = parseShinhanAmount(left.slice(left.indexOf('평가금액') + 4));
      if (ev !== null) cur.evalVal = ev;
      if (right) {
        const pr = parseShinhanAmount(right);
        if (pr !== null) cur.curPrice = pr;
      }
      if (line.includes('$')) cur.usd = true;
      continue;
    }

    const qm = SHINHAN_QTY.exec(line);
    if (qm) {
      cur ??= fresh();
      cur.qty = Number(qm[1].replace(/,/g, ''));
      continue;
    }

    // 새 종목 헤더 줄: 이미 이전 카드가 수량/평가금을 채웠으면 flush 후 새 카드 시작
    if (cur && (cur.evalVal !== null || cur.buyCost !== null || cur.qty !== null)) flush();
    cur ??= fresh();
    const valMatch = /\d{1,3}(?:,\d{3})+(?=\d?(?![\d,]*\d))(?:\s*원)?\s*$/.exec(line);
    if (valMatch) {
      cur.headerVal = parseShinhanAmount(valMatch[0]);
      const namePart = line.slice(0, valMatch.index).replace(/[~_\-·ㆍ]+$/g, '').trim();
      if (namePart) cur.names.push(namePart);
    } else if (line) {
      cur.names.push(line);
    }
  }
  flush();

  const total = evalTotal !== null ? evalTotal + (cashKRW ?? 0) : null;
  return { account, accountHint: hint, accountNumber, stockScreen: true, total, rows, cashKRW, cashUSD };
}

// ─── NH 나무 '주식 잔고 · 손익' 파서 ──────────────────────────

const NH_NUM = /[+\-−=~]?\d[\d,]*(?:\.\d+)?/g;
const NH_PCT = /[+\-−=~\/]?(?:\d+(?:\.\d+)?|[\d\/]+\.\d+)\s*%/;
const NH_DELIM = /(?:^|\s)(국내|미국|해외|중국|홍콩|일본|베트남)\s*(?:현금|신용|담보|대출|융자|대주|#2|FE:|\S{1,3}(?=\s+[+\-−=~\/]?[\d.]+%))/;
const NH_FOOTER = /변동여부|23:00|순자산액|국내주식|해외주식|관심\s*그룹|주식\s*잔고.*주문/;

function parseNhNum(tok: string): number {
  const neg = /^[\-−=~]/.test(tok);
  const val = Number(tok.replace(/[+\-−=~,]/g, ''));
  return neg ? -Math.abs(val) : val;
}

/** 공백으로 구분된 순수 숫자 토큰만 뽑는다 ('미국나스닥100'의 100은 제외) */
function standaloneNumbers(line: string): number[] {
  const out: number[] = [];
  for (const raw of line.split(/\s+/)) {
    const t = raw.replace(/^[|[\](]+|[|[\])]+$/g, '');
    if (/^[+\-−=~]?\d[\d,]*(?:\.\d+)?$/.test(t)) out.push(parseNhNum(t));
  }
  return out;
}

/** ETF / 종목명에서 자주 발생하는 OCR 오인 보정 */
function repairOcrName(name: string): string {
  return name
    .replace(/^ㅠ668\s*/, 'TIGER ')
    .replace(/5[&8]?[0P]500/gi, 'S&P500')
    .replace(/([가-힣A-Za-z])10[068]10(?=\s|$)/g, '$1TOP10')
    .replace(/러버리지/g, '레버리지')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

interface NhNumRow {
  pnl: number | null;
  quantity: number | null;
  avgPrice: number | null;
  value: number | null;
  price: number | null;
}

/**
 * 2줄(위: [평가손익,] 잔고수량, 매입가 / 아래: 수익률%, 평가금액, 현재가)에서 값을 정리하고
 * 평가금액 − 수량 × 매입가 와 대조해 평가손익 부호 오류 · OCR 깨짐을 보정한다.
 */
function reconcileNhRow(topNums: number[], botNums: number[]): NhNumRow | null {
  const value = botNums.length >= 2 ? botNums[botNums.length - 2] : botNums[0] ?? null;
  const price = botNums.length >= 2 ? botNums[botNums.length - 1] : null;
  if (value === null || !(value > 0)) return null;

  let pnl: number | null = null;
  let quantity: number | null = null;
  let avgPrice: number | null = null;
  if (topNums.length >= 3) {
    [pnl, quantity, avgPrice] = topNums.slice(-3);
  } else if (topNums.length === 2) {
    [quantity, avgPrice] = topNums;
  } else if (topNums.length === 1) {
    quantity = topNums[0];
  }
  if (quantity !== null) quantity = Math.abs(quantity);
  if (avgPrice !== null) avgPrice = Math.abs(avgPrice);

  // 수량 × 현재가 ≈ 평가금액인데 수량이 빠져 있거나 깨졌으면 역산하지는 않고 그대로 두되, 평가손익은 매입가와 대조
  if (quantity && quantity > 0 && avgPrice && avgPrice > 0) {
    const expected = value - quantity * avgPrice;
    const tol = Math.max(5000, Math.abs(expected) * 0.05 + value * 0.005);
    if (pnl === null) {
      pnl = Math.round(expected);
    } else if (Math.abs(pnl - expected) > tol) {
      if (Math.abs(-pnl - expected) <= tol) pnl = -pnl;
      else pnl = Math.round(expected);
    }
  }
  return { pnl, quantity, avgPrice, value, price };
}

function parseNhNamesColumn(namesText: string): { name: string; currency: Currency }[] {
  const out: { name: string; currency: Currency }[] = [];
  let buf: string[] = [];
  for (const raw of namesText.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (NH_FOOTER.test(line)) break;
    const delim = /^(국내|미국|해외|중국|홍콩|일본|베트남)(?:\s|$)/.exec(line);
    if (delim) {
      const name = repairOcrName(cleanName(buf.join(' ')));
      if (name) out.push({ name, currency: delim[1] === '미국' ? 'USD' : 'KRW' });
      buf = [];
      continue;
    }
    buf.push(line.replace(/[|_]+$/g, '').trim());
  }
  return out;
}

function parseNhNumsColumn(numsText: string): NhNumRow[] {
  const lines = numsText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !NH_FOOTER.test(l) && /\d/.test(l));
  const out: NhNumRow[] = [];
  let topNums: number[] | null = null;
  for (const line of lines) {
    const pct = NH_PCT.exec(line);
    if (pct) {
      const afterPct = line.slice(pct.index + pct[0].length);
      const botNums = standaloneNumbers(afterPct);
      const row = reconcileNhRow(topNums ?? [], botNums);
      if (row) out.push(row);
      topNums = null;
      continue;
    }
    const nums = standaloneNumbers(line);
    if (nums.length >= 2) topNums = nums;
  }
  return out;
}

function parseNhSummary(lines: string[]): { total: number | null; evalTotal: number | null; cashKRW: number | null; cashUSD: number | null } {
  let total: number | null = null;
  let evalTotal: number | null = null;
  let cashKRW: number | null = null;
  let cashUSD: number | null = null;

  for (const l of lines) {
    if (/평가금액/.test(l) && evalTotal === null && !/현재가|수익률\s*\*/.test(l)) {
      const after = l.slice(l.indexOf('평가금액') + 4);
      const m = after.match(NH_NUM);
      if (m) evalTotal = Math.abs(parseNhNum(m[0]));
    }
    if (/총자산/.test(l) && total === null) {
      const after = l.slice(l.indexOf('총자산') + 3);
      const beforeCash = after.split(/국내|해외|외화|예수금/)[0];
      const m = beforeCash.match(NH_NUM);
      if (m) total = Math.abs(parseNhNum(m[0]));
    }
    const cashMatch = /(?:국내|해외|외화)?[^\s]{0,5}예수금/.exec(l);
    if (cashMatch) {
      const after = l.slice(cashMatch.index + cashMatch[0].length);
      const usd = /\$\s*([\d,]+\.\d{1,2})/.exec(after);
      if (usd) {
        cashUSD = Number(usd[1].replace(/,/g, ''));
      } else {
        const m = after.match(NH_NUM);
        if (m) {
          const val = Math.abs(parseNhNum(m[0]));
          if (/외화|해외/.test(cashMatch[0]) && m[0].includes('.')) cashUSD = val;
          else cashKRW = (cashKRW ?? 0) + val;
        }
      }
    }
  }
  if (cashKRW === null && total !== null && evalTotal !== null && total >= evalTotal && total - evalTotal < total * 0.5) {
    cashKRW = total - evalTotal;
  }
  return { total, evalTotal, cashKRW, cashUSD };
}

function parseNhTableFromFullText(lines: string[]): PhotoRow[] {
  const rows: PhotoRow[] = [];
  let nameBuf: string[] = [];
  let topNums: number[] | null = null;

  for (const line of lines) {
    if (NH_FOOTER.test(line)) break;
    const pct = NH_PCT.exec(line);
    const delim = NH_DELIM.exec(line);
    if (pct && (delim || /^(?:국내|미국|해외|중국|홍콩|일본|베트남)(?:\s|$)/.test(line))) {
      const afterPct = line.slice(pct.index + pct[0].length);
      const botNums = standaloneNumbers(afterPct);
      const parsed = reconcileNhRow(topNums ?? [], botNums);
      if (parsed) {
        const ocrName = repairOcrName(cleanName(nameBuf.join(' ')));
        const country = delim?.[1] ?? (/^(미국|해외)/.exec(line)?.[1] ?? '국내');
        rows.push({
          name: ocrName,
          ocrName,
          code: '',
          currency: country === '미국' ? 'USD' : 'KRW',
          quantity: parsed.quantity,
          value: parsed.value,
          pnl: parsed.pnl,
          matched: null,
        });
      }
      nameBuf = [];
      topNums = null;
      continue;
    }

    const nums = standaloneNumbers(line);
    if (nums.length >= 2) {
      // 종목명(앞부분) + 숫자열(뒷부분): 첫 번째 standalone 숫자가 나타나는 위치 앞을 종목명으로
      const tokens = line.split(/\s+/);
      const firstNumIdx = tokens.findIndex((raw) => /^[+\-−=~]?\d[\d,]*(?:\.\d+)?$/.test(raw.replace(/^[|[\](]+|[|[\])]+$/g, '')));
      const prefix = firstNumIdx > 0 ? tokens.slice(0, firstNumIdx).join(' ').replace(/[|]+$/g, '').trim() : '';
      if (prefix && !/^EEE$/.test(prefix)) nameBuf.push(prefix);
      topNums = nums;
    } else if (line && !/^[|_\-*ㆍ.,]+$/.test(line)) {
      if (topNums) {
        // 이전 줄이 미완성으로 끝났으면 새로 시작
        nameBuf = [line];
        topNums = null;
      } else {
        nameBuf.push(line);
      }
    }
  }
  return rows;
}

export function parseNhBalanceScreen(text: string, accounts: string[], extra?: Pick<OcrPage, 'accountText' | 'namesText' | 'numsText'>): PhotoResult {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const { account, hint } = detectAccount(lines, accounts, extra?.accountText);

  // 표 머리글 위치 찾기 ('현재가'가 있는 두 번째 머리글 줄, 없으면 '잔고수량'/'매입가' 줄)
  let bodyStart = lines.findIndex((l) => /현재가/.test(l) || (/구분/.test(l) && /수익률/.test(l)));
  if (bodyStart < 0) bodyStart = lines.findIndex((l) => /잔고수량|매입가/.test(l));
  const summaryLines = bodyStart > 0 ? lines.slice(0, bodyStart) : lines;
  const tableLines = bodyStart >= 0 ? lines.slice(bodyStart + 1) : [];

  const { total, cashKRW, cashUSD } = parseNhSummary(summaryLines);

  let rows: PhotoRow[] = [];
  if (extra?.namesText && extra?.numsText) {
    const names = parseNhNamesColumn(extra.namesText);
    const nums = parseNhNumsColumn(extra.numsText);
    if (nums.length > 0 && names.length === nums.length) {
      rows = nums.map((num, i) => ({
        name: names[i].name,
        ocrName: names[i].name,
        code: '',
        currency: names[i].currency,
        quantity: num.quantity,
        value: num.value,
        pnl: num.pnl,
        matched: null,
      }));
    }
  }
  if (!rows.length) rows = parseNhTableFromFullText(tableLines);

  const accountNumber = extractAccountNumber([extra?.accountText ?? '', ...summaryLines].join('\n'));
  return { account, accountHint: hint, accountNumber, stockScreen: true, total, rows, cashKRW, cashUSD };
}

export function parseAccountScreen(text: string, accounts: string[], extra?: Pick<OcrPage, 'accountText' | 'namesText' | 'numsText'>): PhotoResult {
  if (isShinhanBalanceScreen(text)) return parseShinhanBalanceScreen(text, accounts);
  if (isNhBalanceScreen(text)) return parseNhBalanceScreen(text, accounts, extra);
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.replace(/\(\s*[+\-−]?[\d.,]+\s*%?\s*\)?\s*$/, ' ').replace(/\(\s*[+\-−]?[\d.,]+\s*%?\s*\)/g, ' ').trim()) // (+14.77%) 같은 수익률 괄호 제거
    .filter(Boolean);
  const { account, hint } = detectAccount(lines, accounts, extra?.accountText);
  const res: PhotoResult = { account, accountHint: hint, total: null, rows: [], cashKRW: null, cashUSD: null };

  // 총액: '일간 수익' 줄 앞의 첫 큰 금액
  const dayIdx = lines.findIndex((l) => /일간/.test(l));
  for (const l of lines.slice(0, dayIdx > 0 ? dayIdx : 6)) {
    const m = l.match(AMOUNT);
    if (m && !signed(m[0]) && toNum(m[0]) >= 1000) {
      res.total = toNum(m[0]);
      break;
    }
    if (/^\D{0,3}0\s*원/.test(l)) {
      res.total = 0; // 빈 계좌
      break;
    }
  }

  type Cur = { names: string[]; value: number | null; pnl: number | null; quantity: number | null };
  let cur: Cur | null = null;
  const flush = () => {
    if (cur && cur.value !== null) {
      const ocrName = cleanName(cur.names.join(' '));
      res.rows.push({ name: ocrName, ocrName, code: '', currency: 'KRW', quantity: cur.quantity, value: cur.value, pnl: cur.pnl, matched: null });
    }
    cur = null;
  };

  let section: 'none' | 'invest' | 'cash' = 'none';
  for (const raw of lines) {
    if (/^투자$|총\s*수익|직접설정/.test(raw)) {
      section = 'invest';
      continue;
    }
    if (/^현금$/.test(raw) || /^현금\s*$/.test(raw)) {
      flush();
      section = 'cash';
      continue;
    }
    const cashLike = /현금성자산/.test(raw);
    if (section === 'cash' || cashLike) {
      const usd = /\$\s*([\d,]+\.\d{1,2})/.exec(raw);
      if (usd) res.cashUSD = Number(usd[1].replace(/,/g, ''));
      else if (/원|현금성자산/.test(raw)) {
        const m = raw.match(AMOUNT) ?? raw.match(/\d[\d,]*(?=\s*원)/g);
        if (m) res.cashKRW = (res.cashKRW ?? 0) + Math.abs(toNum(m[m.length - 1]));
      }
      if (cashLike) flush();
      continue;
    }
    if (section !== 'invest' || STOP.test(raw)) {
      if (STOP.test(raw) && section === 'invest' && /관리/.test(raw)) {
        flush();
        section = 'none';
      }
      continue;
    }

    // 수량 줄: 앞에 글자 없이 숫자로 시작 (117주, 1,952%, 783&)
    // (종목 줄은 항상 이름으로 시작하므로, 숫자로 시작하는 줄은 수량 줄)
    const lead = /^[^\dA-Za-z가-힣+\-−]{0,3}(\d{1,3}(?:,\d{3})+|\d+)(?=\D|$)/.exec(raw);
    const amounts = [...raw.matchAll(AMOUNT)];
    const c0 = cur as Cur | null;
    if (lead && c0 && c0.value !== null && c0.quantity === null) {
      c0.quantity = Number(lead[1].replace(/,/g, ''));
      const end = lead.index + lead[0].length;
      const rest = amounts.filter((x) => x.index! >= end);
      const p = rest.find((x) => signed(x[0])) ?? rest[0];
      if (p && c0.pnl === null) c0.pnl = toNum(p[0]);
      continue;
    }

    const value = amounts.find((a) => !signed(a[0]));
    const pnl = amounts.find((a) => signed(a[0]));
    const text = raw.replace(AMOUNT, ' ').replace(/[원%&¥¢!$]+/g, ' ').trim();
    if (value) {
      const c = cur as Cur | null;
      if (c && c.value !== null && c.quantity === null) {
        // 평가금 다음에 나온 두 번째 금액 = 손익인데 부호를 못 읽음 → 손익은 비워 두고(예전 매입금액 유지) 이름만 이어 붙임
        const before = raw.slice(0, value.index).replace(/[원%&¥¢!$]+/g, ' ');
        if (cleanName(before)) c.names.push(before);
        continue;
      }
      if (c && c.value !== null) flush();
      if (!cur) cur = { names: [], value: null, pnl: null, quantity: null };
      const cc = cur as Cur;
      if (cc.value === null) {
        cc.value = toNum(value[0]);
        const before = raw.slice(0, value.index).replace(/[원%&¥¢!$]+/g, ' ');
        if (cleanName(before)) cc.names.push(before);
      }
      if (pnl) cc.pnl = toNum(pnl[0]);
      continue;
    }
    if (pnl && cur) {
      (cur as Cur).pnl = toNum(pnl[0]);
      const before = cleanName(raw.slice(0, pnl.index));
      if (before) (cur as Cur).names.push(before);
      continue;
    }
    // 글자만 있는 줄: 다음 종목 이름의 앞부분이거나 지금 종목 이름의 뒷부분
    if (cleanName(text)) {
      const c = cur as Cur | null;
      if (c && c.value !== null && c.quantity === null) c.names.push(text);
      else if (c && c.value !== null && c.quantity !== null) {
        flush();
        cur = { names: [text], value: null, pnl: null, quantity: null };
      } else {
        if (!cur) cur = { names: [], value: null, pnl: null, quantity: null };
        (cur as Cur).names.push(text);
      }
    }
  }
  flush();
  return res;
}

/**
 * 사진에 나온 보유 종목들이 기존 어느 계좌의 보유 종목과 가장 잘 겹치는지 찾는다.
 * (총액이 우연히 비슷한 다른 계좌 — 예: 금계좌 vs 연금2 — 로 잘못 잡히는 문제를 막는다)
 */
export function guessAccountByHoldings(
  res: Pick<PhotoResult, 'rows' | 'total' | 'accountHint' | 'stockScreen'>,
  h: HoldingsState,
  totals: Record<string, number>,
): string | null {
  if (!res.rows.length) return null;
  const hasGoldRow = res.rows.some((r) => /금현물|KRX\s*금|M04020000/.test(r.ocrName || r.name));
  const excludeGold = !!res.stockScreen && !hasGoldRow;
  const byAccount = new Map<string, HoldingRow[]>();
  for (const row of h.rows) {
    if (res.accountHint && !row.account.includes(res.accountHint)) continue;
    if (excludeGold && isGoldAccount(row.account)) continue;
    byAccount.set(row.account, [...(byAccount.get(row.account) ?? []), row]);
  }
  let best: { account: string; score: number; matched: number } | null = null;
  let secondScore = -1;
  for (const [account, acctRows] of byAccount) {
    let matched = 0;
    const used = new Set<HoldingRow>();
    for (const pr of res.rows) {
      const hit = acctRows.find(
        (hr) => !used.has(hr) && Math.max(similarity(pr.ocrName, hr.name), hr.code ? similarity(pr.ocrName, hr.code) : 0, prefixScore(pr.ocrName, hr.name)) >= 0.6,
      );
      if (hit) {
        used.add(hit);
        matched++;
      }
    }
    if (!matched) continue;
    const jaccard = matched / (res.rows.length + acctRows.length - matched);
    const total = totals[account];
    const diff = total && res.total ? Math.abs(total - res.total) / Math.max(res.total, 1) : 1;
    const score = jaccard * 2 + (diff < 0.25 ? 1 - diff : 0);
    if (!best || score > best.score) {
      secondScore = best?.score ?? -1;
      best = { account, score, matched };
    } else if (score > secondScore) {
      secondScore = score;
    }
  }
  if (!best) return null;
  return best.score - secondScore >= 0.15 || best.score >= 1.5 ? best.account : null;
}

/**
 * 계좌를 못 읽었으면 총액이 가장 가까운 계좌로.
 * 힌트(예: '연금')가 있으면 그 유형 계좌 안에서만 찾는다 — 다른 유형(금계좌 · ISA 등)으로 오인하지 않도록.
 */
export function guessAccountByTotal(total: number | null, totals: Record<string, number>, hint?: string | null, maxDiff = 0.15, excludeGold = false): string | null {
  if (!total) return null;
  const candidates = Object.entries(totals).filter(([a]) => (!hint || a.includes(hint)) && (!excludeGold || !isGoldAccount(a)));
  let best: string | null = null;
  let diff = Infinity;
  for (const [a, t] of candidates) {
    if (!(t > 0)) continue;
    const d = Math.abs(t - total) / Math.max(total, 1);
    if (d < diff) [best, diff] = [a, d];
  }
  return diff < maxDiff ? best : null;
}

/** 읽은 종목을 지금 보유 종목(그 계좌 우선, 그다음 전체)과 맞춘다 */
export function matchHoldings(res: PhotoResult, h: HoldingsState): PhotoResult {
  const inAccount = h.rows.filter((r) => r.account === res.account);
  const pool = [...inAccount, ...h.rows.filter((r) => r.account !== res.account)];
  const used = new Set<HoldingRow>();
  const take = (row: PhotoRow, r: HoldingRow, how: PhotoRow['matched']) => {
    used.add(r);
    return { ...row, name: r.name, code: r.code, currency: r.currency, matched: how };
  };
  // 1) 이름
  let rows = res.rows.map((row) => {
    let best: HoldingRow | null = null;
    let score = 0;
    for (const r of pool) {
      if (used.has(r) && r.account === res.account) continue;
      const s = Math.max(similarity(row.ocrName, r.name), r.code ? similarity(row.ocrName, r.code) : 0, prefixScore(row.ocrName, r.name));
      if (s > score) [best, score] = [r, s];
    }
    // 'TIGER 미국…'처럼 앞부분만 같은 다른 종목과 맞추지 않도록 충분히 비슷할 때만.
    // 이름이 깨졌으면 아래 수량 · 금액 맞추기와 종목 목록 검색이 이어받는다
    return best && score >= 0.6 ? take(row, best, 'name') : row;
  });
  // 2) 같은 계좌의 같은 수량, 3) 비슷한 평가금
  rows = rows.map((row) => {
    if (row.matched) return row;
    const free = inAccount.filter((r) => !used.has(r));
    const q = free.find((r) => row.quantity !== null && r.quantity === row.quantity);
    if (q) return take(row, q, 'quantity');
    const v = free.find((r) => row.value && Math.abs(r.quantity * (r.price ?? r.avgPrice) - row.value) / row.value < 0.15);
    return v ? take(row, v, 'value') : row;
  });
  return { ...res, rows };
}

/** 확인한 결과로 그 계좌의 종목 · 현금을 바꾼다 */
export function applyPhoto(h: HoldingsState, account: string, rows: PhotoRow[], cashKRW: number | null, cashUSD: number | null, usdKrw: number): HoldingsState {
  const old = new Map(h.rows.filter((r) => r.account === account).map((r) => [holdingKey(r), r]));
  const next: HoldingRow[] = rows
    .filter((r) => r.name.trim() && r.quantity && r.quantity > 0 && r.value && r.value > 0)
    .map((r) => {
      const qty = r.quantity!;
      const value = r.value!;
      const prev = old.get(holdingKey({ code: r.code, name: r.name }));
      const fx = r.currency === 'USD' ? usdKrw : 1;
      // 손익을 못 읽었으면 예전 매입금액(수량 비례) 유지
      const cost = r.pnl !== null ? value - r.pnl : prev ? (rowCostKRW(prev, usdKrw) / prev.quantity) * qty : value;
      return {
        account,
        code: r.code.trim().toUpperCase(),
        name: r.name.trim(),
        currency: r.currency,
        quantity: qty,
        price: Math.round((value / qty / fx) * 100) / 100,
        avgPrice: Math.round((cost / qty / fx) * 100) / 100,
        costKRW: Math.round(cost),
      };
    });
  const cash = h.cash.filter((c) => c.account !== account);
  cash.push({ account, currency: 'KRW', amount: cashKRW ?? 0 });
  if (cashUSD) cash.push({ account, currency: 'USD', amount: cashUSD });
  return { ...h, rows: [...h.rows.filter((r) => r.account !== account), ...next], cash, asOf: new Date().toISOString() };
}

/** 확인 화면용: 읽은 합계와 화면 총액 비교 */
export function photoTotal(rows: PhotoRow[], cashKRW: number | null, cashUSD: number | null, usdKrw: number): number {
  return rows.reduce((s, r) => s + (r.value ?? 0), 0) + (cashKRW ?? 0) + (cashUSD ?? 0) * usdKrw;
}

export interface PhotoDiffAdded {
  name: string;
  code: string;
  qty: number;
  valueKRW: number;
}
export interface PhotoDiffRemoved {
  name: string;
  code: string;
  prevQty: number;
  prevValueKRW: number;
}
export interface PhotoDiffQtyChanged {
  name: string;
  code: string;
  prevQty: number;
  nextQty: number;
  deltaQty: number;
  prevValueKRW: number;
  nextValueKRW: number;
}
export interface PhotoAccountDiff {
  added: PhotoDiffAdded[];
  removed: PhotoDiffRemoved[];
  qtyChanged: PhotoDiffQtyChanged[];
  unchangedCount: number;
  cashKRW: { prev: number; next: number; delta: number };
  cashUSD: { prev: number; next: number; delta: number };
  prevTotalKRW: number;
  nextTotalKRW: number;
  deltaTotalKRW: number;
  hasStructuralChanges: boolean;
}

/** 사진 적용 전, 기존 계좌 잔고 대비 종목 추가·제외·수량 변경·현금 변동을 계산한다 */
export function diffPhotoAccount(
  h: HoldingsState,
  account: string,
  nextRows: PhotoRow[],
  nextCashKRW: number | null,
  nextCashUSD: number | null,
  usdKrw: number,
): PhotoAccountDiff {
  const prevRows = h.rows.filter((r) => r.account === account);
  const validNext = nextRows.filter((r) => r.name.trim() && (r.quantity ?? 0) > 0 && (r.value ?? 0) > 0);

  const usedPrev = new Set<HoldingRow>();
  const findPrev = (nr: PhotoRow): HoldingRow | undefined => {
    const key = holdingKey({ code: nr.code, name: nr.name });
    let hit = prevRows.find((p) => !usedPrev.has(p) && holdingKey(p) === key);
    if (!hit && nr.code.trim()) {
      const c = nr.code.trim().toUpperCase();
      hit = prevRows.find((p) => !usedPrev.has(p) && p.code.trim().toUpperCase() === c);
    }
    if (!hit) {
      const n = norm(nr.name);
      hit = prevRows.find((p) => !usedPrev.has(p) && norm(p.name) === n);
    }
    if (hit) usedPrev.add(hit);
    return hit;
  };

  const added: PhotoDiffAdded[] = [];
  const qtyChanged: PhotoDiffQtyChanged[] = [];
  let unchangedCount = 0;

  for (const nr of validNext) {
    const qty = nr.quantity!;
    const valueKRW = Math.round(nr.value!);
    const prev = findPrev(nr);
    if (!prev) {
      added.push({ name: nr.name.trim(), code: nr.code.trim().toUpperCase(), qty, valueKRW });
      continue;
    }
    const prevValueKRW = Math.round(rowValueKRW(prev, usdKrw));
    const deltaQty = Math.round((qty - prev.quantity) * 10000) / 10000;
    if (Math.abs(deltaQty) > 1e-4) {
      qtyChanged.push({
        name: nr.name.trim() || prev.name,
        code: (nr.code.trim() || prev.code).toUpperCase(),
        prevQty: prev.quantity,
        nextQty: qty,
        deltaQty,
        prevValueKRW,
        nextValueKRW: valueKRW,
      });
    } else {
      unchangedCount += 1;
    }
  }

  const removed: PhotoDiffRemoved[] = prevRows
    .filter((p) => !usedPrev.has(p))
    .map((p) => ({
      name: p.name,
      code: p.code,
      prevQty: p.quantity,
      prevValueKRW: Math.round(rowValueKRW(p, usdKrw)),
    }));

  const prevCashKRW = Math.round(h.cash.filter((c) => c.account === account && c.currency === 'KRW').reduce((s, c) => s + c.amount, 0));
  const prevCashUSD = Math.round(h.cash.filter((c) => c.account === account && c.currency === 'USD').reduce((s, c) => s + c.amount, 0) * 100) / 100;
  const curCashKRW = Math.round(nextCashKRW ?? 0);
  const curCashUSD = Math.round((nextCashUSD ?? 0) * 100) / 100;

  const prevTotalKRW = Math.round(
    prevRows.reduce((s, p) => s + rowValueKRW(p, usdKrw), 0) + prevCashKRW + prevCashUSD * usdKrw,
  );
  const nextTotalKRW = Math.round(photoTotal(validNext, curCashKRW, curCashUSD, usdKrw));
  const cashKRWDelta = curCashKRW - prevCashKRW;
  const cashUSDDelta = Math.round((curCashUSD - prevCashUSD) * 100) / 100;

  const hasStructuralChanges =
    added.length > 0 ||
    removed.length > 0 ||
    qtyChanged.length > 0 ||
    Math.abs(cashKRWDelta) >= 1000 ||
    Math.abs(cashUSDDelta) >= 0.01;

  return {
    added,
    removed,
    qtyChanged,
    unchangedCount,
    cashKRW: { prev: prevCashKRW, next: curCashKRW, delta: cashKRWDelta },
    cashUSD: { prev: prevCashUSD, next: curCashUSD, delta: cashUSDDelta },
    prevTotalKRW,
    nextTotalKRW,
    deltaTotalKRW: nextTotalKRW - prevTotalKRW,
    hasStructuralChanges,
  };
}

export { rowValueKRW };
