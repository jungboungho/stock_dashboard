import type { HoldingsState } from '../data/holdings';
import type { OcrPage, PhotoResult, PhotoRow } from '../data/photo';
import { diffPhotoAccount, findAccountNumberFor, isNhBalanceScreen, photoTotal } from '../data/photo';
import { normalizeAccountRole } from '../domain/strategy';
import { escapeHtml } from '../format';

// ─────────────────────────────────────────────────────────────
// 계좌 화면 캡처 → 글자 인식(OCR) → 확인 화면.
// 사진은 이 브라우저 안에서만 읽는다 (서버로 보내지 않음).
// 글자 인식 엔진 · 한글 데이터는 처음 한 번 CDN 에서 내려받아 브라우저에 저장된다.
// ─────────────────────────────────────────────────────────────

interface BBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
interface OcrLine {
  text: string;
  bbox: BBox;
  words?: { text: string; bbox: BBox }[];
}
type Rect = { left: number; top: number; width: number; height: number };
type Worker = { recognize(img: File | HTMLCanvasElement, opts?: { rectangle?: Rect }): Promise<{ data: { text: string; lines?: OcrLine[] } }> };
let workerPromise: Promise<Worker> | null = null;

async function imageSize(file: File): Promise<{ width: number; height: number } | null> {
  if (typeof createImageBitmap !== 'function') return null;
  try {
    const bmp = await createImageBitmap(file);
    const size = { width: bmp.width, height: bmp.height };
    bmp.close();
    return size;
  } catch {
    return null;
  }
}

/** 연한 회색 글자([100세 연금저축펀드] 등)도 또렷하게 읽히도록 계좌 박스 영역만 2배 확대해 흑백 대비를 높인다 */
async function cropHighContrast(file: File, rect: Rect): Promise<HTMLCanvasElement | null> {
  if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') return null;
  try {
    const bmp = await createImageBitmap(file, rect.left, rect.top, rect.width, rect.height);
    const scale = 2;
    const canvas = document.createElement('canvas');
    canvas.width = rect.width * scale;
    canvas.height = rect.height * scale;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      bmp.close();
      return null;
    }
    ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    bmp.close();
    const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      const lum = d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114;
      const v = lum < 215 ? 0 : 255;
      d[i] = d[i + 1] = d[i + 2] = v;
      d[i + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    return canvas;
  } catch {
    return null;
  }
}

/** NH 나무 '주식 잔고 · 손익' 표의 계좌 박스 · 종목명 열 · 숫자 열 영역 계산 */
export function nhTableRects(lines: OcrLine[], imgW: number, imgH: number): { account: Rect | null; names: Rect; nums: Rect } | null {
  const hdr =
    lines.find((l) => /현재가/.test(l.text) || (/구분/.test(l.text) && /수익률/.test(l.text))) ??
    lines.find((l) => /잔고수량/.test(l.text) && /매입가/.test(l.text));
  if (!hdr) return null;
  const top = Math.min(imgH - 20, Math.max(0, Math.round(hdr.bbox.y1) + 6));
  const foot = lines.find((l) => l.bbox.y0 > top + 20 && /변동여부|23:00|순자산액|국내주식|해외주식|관심\s*그룹/.test(l.text));
  const bottom = Math.min(imgH, Math.max(top + 20, foot ? Math.round(foot.bbox.y0) - 6 : imgH));
  if (bottom - top < 30) return null;

  // 상단 계좌번호 · 계좌명 박스 (제목 줄 아래 ~ '주식잔고' 탭 위)
  const titleLine = lines.find((l) => /주식\s*잔고/.test(l.text) && l.bbox.y0 < hdr.bbox.y0 * 0.35);
  const tabLine =
    lines.find((l) => /주식\s*잔고|매매손익/.test(l.text) && l.bbox.y0 > (titleLine?.bbox.y1 ?? 0) + 40 && l.bbox.y0 < hdr.bbox.y0) ??
    lines.find((l) => /비용포함|매입금액/.test(l.text) && l.bbox.y0 < hdr.bbox.y0);
  let account: Rect | null = null;
  if (tabLine) {
    const accTop = Math.max(0, Math.round((titleLine?.bbox.y1 ?? tabLine.bbox.y0 * 0.4) + 6));
    const accH = Math.round(tabLine.bbox.y0 - accTop - 6);
    if (accH >= 30 && accTop + accH <= imgH) {
      account = { left: Math.round(imgW * 0.02), top: accTop, width: Math.min(imgW - Math.round(imgW * 0.02), Math.round(imgW * 0.64)), height: accH };
    }
  }

  // 1열(종목명 · 구분)과 2열(평가손익 · 수익률) 사이 세로 경계 추정
  const tableWords = lines
    .filter((l) => l.bbox.y0 >= hdr.bbox.y0 && l.bbox.y1 <= bottom)
    .flatMap((l) => l.words ?? []);
  const col1Right = tableWords
    .filter((w) => /^(?:현금|신용|담보|구분)$/.test(w.text.trim()) && w.bbox.x1 < imgW * 0.36)
    .map((w) => w.bbox.x1);
  const rateWord = (hdr.words ?? []).find((w) => /수익률/.test(w.text));
  const rawSplit = col1Right.length ? Math.max(...col1Right) + 6 : Math.round(imgW * 0.275);
  const maxSplit = rateWord ? Math.min(Math.round(imgW * 0.31), Math.round(rateWord.bbox.x0) - 8) : Math.round(imgW * 0.31);
  const splitX = Math.max(Math.round(imgW * 0.24), Math.min(maxSplit, Math.round(rawSplit)));
  const rightLeft = Math.min(imgW - 10, splitX + 4);
  const rightWidth = Math.max(10, imgW - rightLeft);
  if (splitX < 40 || rightWidth < 40) return null;

  return {
    account,
    names: { left: 0, top, width: splitX, height: bottom - top },
    nums: { left: rightLeft, top, width: rightWidth, height: bottom - top },
  };
}

export async function recognizeImages(files: File[], onProgress: (msg: string) => void): Promise<OcrPage[]> {
  if (!workerPromise) {
    onProgress('글자 인식 준비 중… (처음 한 번은 한글 인식 데이터를 내려받아 조금 걸립니다)');
    workerPromise = import('tesseract.js').then((m) => m.createWorker(['kor', 'eng']) as unknown as Promise<Worker>);
    workerPromise.catch(() => (workerPromise = null));
  }
  const worker = await workerPromise;
  const out: OcrPage[] = [];
  for (const [i, f] of files.entries()) {
    onProgress(`사진 읽는 중… ${i + 1} / ${files.length}`);
    const full = await worker.recognize(f);
    const page: OcrPage = { text: full.data.text };
    // NH 잔고 표는 종목명 열과 숫자 열이 세로선으로 맞붙어 있어 열별로 한 번 더 읽으면 정확도가 크게 오른다
    if (isNhBalanceScreen(page.text) && full.data.lines?.length) {
      try {
        const dim = await imageSize(f);
        const imgW = dim?.width ?? Math.max(...full.data.lines.map((l) => l.bbox.x1)) + 12;
        const imgH = dim?.height ?? Math.max(...full.data.lines.map((l) => l.bbox.y1)) + 12;
        const rects = nhTableRects(full.data.lines, imgW, imgH);
        if (rects) {
          onProgress(`표 세부 영역 읽는 중… ${i + 1} / ${files.length}`);
          if (rects.account) {
            const hi = await cropHighContrast(f, rects.account);
            page.accountText = hi ? (await worker.recognize(hi)).data.text : (await worker.recognize(f, { rectangle: rects.account })).data.text;
          }
          const [namesRes, numsRes] = [await worker.recognize(f, { rectangle: rects.names }), await worker.recognize(f, { rectangle: rects.nums })];
          page.namesText = namesRes.data.text;
          page.numsText = numsRes.data.text;
        }
      } catch {
        /* 열 크롭이 실패하면 전체 인식 텍스트로 파싱 */
      }
    }
    out.push(page);
  }
  return out;
}

const won = (n: number | null) => (n === null ? '' : String(Math.round(n)));
const fmt = (n: number) => `${Math.round(n).toLocaleString('ko-KR')}원`;
const fmtSigned = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(Math.round(n)).toLocaleString('ko-KR')}원`;
const fmtQty = (n: number) => `${Number(n.toFixed(4)).toLocaleString('ko-KR')}주`;
const fmtSignedQty = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${Number(Math.abs(n).toFixed(4)).toLocaleString('ko-KR')}주`;
const fmtUsd = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const fmtSignedUsd = (n: number) =>
  `${n > 0 ? '+' : n < 0 ? '−' : ''}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export interface ReviewedAccount {
  account: string;
  rows: PhotoRow[];
  cashKRW: number | null;
  cashUSD: number | null;
  /** 원본 results 배열의 인덱스 */
  sourceIndex?: number;
}

export interface PhotoReviewContext {
  holdings?: HoldingsState;
  rememberedAccounts?: Record<string, string>;
  isaAccountNumber?: string;
  /** ISA 3년 만기 도래 여부 (새 ISA 계좌번호 감지 시 자동 리셋 안내용) */
  isaResetReady?: boolean;
}

function renderAcctMetaHtml(res: PhotoResult, selectedAccount: string, ctx?: PhotoReviewContext): string {
  const num = res.accountNumber?.trim();
  if (!num) return '';
  const isIsa = selectedAccount ? normalizeAccountRole(selectedAccount) === 'isa' : false;
  const prevFromMap = selectedAccount && ctx?.rememberedAccounts ? findAccountNumberFor(ctx.rememberedAccounts, selectedAccount) : null;
  const prevNum = isIsa ? (ctx?.isaAccountNumber ?? prevFromMap) : prevFromMap;
  const isChanged = Boolean(selectedAccount && prevNum && prevNum !== num);
  const autoReset = isChanged && isIsa && Boolean(ctx?.isaResetReady);
  return `
    <span class="chip">계좌번호 ${escapeHtml(num)}</span>
    ${
      isChanged
        ? `<span class="chip warn">${
            autoReset
              ? `새 ISA 계좌번호 감지 (${escapeHtml(prevNum!)} → ${escapeHtml(num)}) · 적용 시 계좌번호 교체 & 만기 리셋 자동 반영`
              : `새 계좌번호 감지 (${escapeHtml(prevNum!)} → ${escapeHtml(num)}) · 적용 시 매핑 자동 교체`
          }</span>`
        : ''
    }
  `;
}

function renderDiffHtml(
  selectedAccount: string,
  rows: PhotoRow[],
  cashKRW: number | null,
  cashUSD: number | null,
  usdKrw: number,
  ctx?: PhotoReviewContext,
): string {
  if (!ctx?.holdings) return '';
  if (!selectedAccount) {
    return `<div class="photo-diff empty"><span class="hint">적용할 계좌를 고르면 기존 잔고 대비 변경점이 표시됩니다.</span></div>`;
  }
  const d = diffPhotoAccount(ctx.holdings, selectedAccount, rows, cashKRW, cashUSD, usdKrw);
  const pills: string[] = [];
  if (d.added.length) pills.push(`<span class="photo-diff-pill add">+추가 ${d.added.length}</span>`);
  if (d.qtyChanged.length) pills.push(`<span class="photo-diff-pill mod">수량변경 ${d.qtyChanged.length}</span>`);
  if (d.removed.length) pills.push(`<span class="photo-diff-pill del">−제외 ${d.removed.length}</span>`);
  const cashChanged = Math.abs(d.cashKRW.delta) >= 1000 || Math.abs(d.cashUSD.delta) >= 0.01;
  if (cashChanged) pills.push(`<span class="photo-diff-pill cash">현금 변동</span>`);
  if (!pills.length) pills.push(`<span class="photo-diff-pill same">구성 동일</span>`);

  const items: string[] = [];
  for (const a of d.added) {
    items.push(
      `<li class="add"><span class="tag">+추가</span><span class="nm">${escapeHtml(a.name)}${a.code ? ` <small>(${escapeHtml(a.code)})</small>` : ''}</span><span class="chg">${fmtQty(a.qty)} · ${fmt(a.valueKRW)}</span></li>`,
    );
  }
  for (const m of d.qtyChanged) {
    const cls = m.deltaQty > 0 ? 'up' : 'down';
    items.push(
      `<li class="mod"><span class="tag">수량</span><span class="nm">${escapeHtml(m.name)}${m.code ? ` <small>(${escapeHtml(m.code)})</small>` : ''}</span><span class="chg">${fmtQty(m.prevQty)} → <b>${fmtQty(m.nextQty)}</b> <b class="${cls}">(${fmtSignedQty(m.deltaQty)})</b></span></li>`,
    );
  }
  for (const r of d.removed) {
    items.push(
      `<li class="del"><span class="tag">−제외</span><span class="nm">${escapeHtml(r.name)}${r.code ? ` <small>(${escapeHtml(r.code)})</small>` : ''}</span><span class="chg">${fmtQty(r.prevQty)} → 0주 <small>(기존 ${fmt(r.prevValueKRW)})</small></span></li>`,
    );
  }
  if (Math.abs(d.cashKRW.delta) >= 1000) {
    const cls = d.cashKRW.delta > 0 ? 'up' : 'down';
    items.push(
      `<li class="cash"><span class="tag">현금</span><span class="nm">원화 예수금</span><span class="chg">${fmt(d.cashKRW.prev)} → <b>${fmt(d.cashKRW.next)}</b> <b class="${cls}">(${fmtSigned(d.cashKRW.delta)})</b></span></li>`,
    );
  }
  if (Math.abs(d.cashUSD.delta) >= 0.01) {
    const cls = d.cashUSD.delta > 0 ? 'up' : 'down';
    items.push(
      `<li class="cash"><span class="tag">달러</span><span class="nm">외화 예수금</span><span class="chg">${fmtUsd(d.cashUSD.prev)} → <b>${fmtUsd(d.cashUSD.next)}</b> <b class="${cls}">(${fmtSignedUsd(d.cashUSD.delta)})</b></span></li>`,
    );
  }

  const deltaCls = d.deltaTotalKRW > 0 ? 'up' : d.deltaTotalKRW < 0 ? 'down' : '';
  const bodyHtml = items.length
    ? `<ul class="photo-diff-list">${items.join('')}</ul>${
        d.unchangedCount ? `<div class="photo-diff-foot">수량 변동 없음 ${d.unchangedCount}종목 (평가금·손익만 갱신)</div>` : ''
      }`
    : `<div class="photo-diff-foot">${
        d.unchangedCount
          ? `기존 보유 ${d.unchangedCount}종목과 수량·구성이 같습니다 (평가금·손익만 갱신)`
          : '기존 보유 종목과 동일하게 빈 계좌입니다'
      }</div>`;

  return `<div class="photo-diff${d.hasStructuralChanges ? ' has-changes' : ''}">
    <div class="photo-diff-head">
      <div class="photo-diff-title">
        <strong>기존 ${escapeHtml(selectedAccount)} 대비 변경점</strong>
        ${pills.join('')}
      </div>
      <span class="photo-diff-total">${fmt(d.prevTotalKRW)} → <b>${fmt(d.nextTotalKRW)}</b> <b class="${deltaCls}">(${fmtSigned(d.deltaTotalKRW)})</b></span>
    </div>
    ${bodyHtml}
  </div>`;
}

/** 읽은 결과를 표로 보여주고, 고친 값으로 onApply. 계좌를 고르지 않은 화면은 건너뛴다 */
export function openPhotoReview(
  results: PhotoResult[],
  accounts: string[],
  usdKrw: number,
  onApply: (list: ReviewedAccount[]) => void,
  ctx?: PhotoReviewContext,
): void {
  let dlg = document.getElementById('photo-dialog') as HTMLDialogElement | null;
  if (!dlg) {
    dlg = document.createElement('dialog');
    dlg.id = 'photo-dialog';
    dlg.className = 'dialog wide';
    document.body.appendChild(dlg);
  }
  const matchLabel: Record<string, string> = { name: '이름', quantity: '수량', value: '금액', list: '종목 목록' };
  const pick = (r: PhotoRow) =>
    r.candidates && r.candidates.length > 1
      ? `<select name="pick" class="pick" aria-label="같은 앞부분의 종목 중 고르기">${r.candidates
          .map((c) => `<option value="${escapeHtml(c.code)}" data-name="${escapeHtml(c.name)}" ${c.code === r.code ? 'selected' : ''}>${escapeHtml(c.name)} (${escapeHtml(c.code)}${c.market === 'US' ? ' · 미국' : ''})</option>`)
          .join('')}</select><small class="ocr">앞부분이 같은 종목 ${r.candidates.length}개 — 맞는 종목을 고르세요</small>`
      : '';
  const rowHtml = (r: PhotoRow, si: number, ri: number) => `<tr data-s="${si}" data-r="${ri}">
      <td><input name="name" value="${escapeHtml(r.name)}" aria-label="종목 이름" />${pick(r)}${r.ocrName && r.ocrName !== r.name ? `<small class="ocr" title="사진에서 읽은 글자">읽은 글자: ${escapeHtml(r.ocrName)}</small>` : ''}</td>
      <td><input name="code" value="${escapeHtml(r.code)}" aria-label="종목코드" class="code-in" /></td>
      <td><input name="quantity" inputmode="decimal" value="${r.quantity ?? ''}" aria-label="수량" class="num" /></td>
      <td><input name="value" inputmode="numeric" value="${won(r.value)}" aria-label="평가금 (원)" class="num" /></td>
      <td><input name="pnl" inputmode="numeric" value="${won(r.pnl)}" aria-label="평가손익 (원)" class="num" placeholder="모름" /></td>
      <td>${
        r.matched === 'list'
          ? `<span class="chip warn" title="보유하지 않은 종목 — NH 종목 목록에서 찾음">새 종목</span>`
          : r.matched
            ? `<span class="chip" title="지금 보유 종목과 ${matchLabel[r.matched]}(으)로 맞춤">${matchLabel[r.matched]}</span>`
            : '<span class="chip warn" title="종목 목록에서도 찾지 못함 — 이름 · 코드를 확인하세요">확인 필요</span>'
      }</td>
      <td><button type="button" class="mini danger" data-del aria-label="이 줄 빼기">✕</button></td>
    </tr>`;
  const section = (res: PhotoResult, si: number) => {
    const sum = photoTotal(res.rows, res.cashKRW, res.cashUSD, usdKrw);
    const ok = res.total !== null && Math.abs(sum - res.total) <= Math.max(1000, res.total * 0.002);
    return `<section class="photo-sec" data-s="${si}">
      <div class="photo-head">
        <label class="field inline"><span>계좌</span><select name="account">
          <option value="">— 고르세요 (건너뜀) —</option>
          ${accounts.map((a) => `<option value="${escapeHtml(a)}" ${a === res.account ? 'selected' : ''}>${escapeHtml(a)}</option>`).join('')}
        </select></label>
        <span class="hint">화면 총액 ${res.total !== null ? fmt(res.total) : '못 읽음'} · 읽은 합계 <b class="sum">${fmt(sum)}</b>
          <span class="chip ${ok ? 'ok' : 'warn'} check">${ok ? '일치' : '확인 필요'}</span></span>
      </div>
      <div class="photo-acct-meta">${renderAcctMetaHtml(res, res.account ?? '', ctx)}</div>
      <div class="photo-diff-wrap">${renderDiffHtml(res.account ?? '', res.rows, res.cashKRW, res.cashUSD, usdKrw, ctx)}</div>
      <div class="table-wrap"><table class="data photo-table">
        <thead><tr><th class="left">종목</th><th class="left">코드</th><th>수량</th><th>평가금(원)</th><th>평가손익(원)</th><th></th><th></th></tr></thead>
        <tbody>${res.rows.map((r, ri) => rowHtml(r, si, ri)).join('')}</tbody>
      </table></div>
      <div class="photo-foot">
        <button type="button" class="btn" data-add="${si}">+ 줄 추가</button>
        <label class="field inline"><span>현금(원)</span><input name="cashKRW" inputmode="numeric" class="num" value="${won(res.cashKRW)}" /></label>
        <label class="field inline"><span>달러($)</span><input name="cashUSD" inputmode="decimal" class="num" value="${res.cashUSD ?? ''}" /></label>
      </div>
    </section>`;
  };

  dlg.innerHTML = `<form method="dialog" class="dialog-form" novalidate>
      <h3>사진으로 계좌 업데이트 — 확인</h3>
      <p class="hint">사진에서 읽은 값입니다. 틀린 칸은 고쳐 주세요. 적용하면 고른 계좌의 종목 · 현금을 이 값으로 <b>통째로 바꿉니다</b>. 평가손익이 빈 종목은 예전 매입금액을 유지합니다.</p>
      ${results.map(section).join('')}
      <p class="form-error" role="alert"></p>
      <div class="dialog-actions">
        <button type="button" class="btn" value="cancel">취소</button>
        <button type="submit" class="btn primary">적용</button>
      </div>
    </form>`;
  const form = dlg.querySelector('form')!;
  const err = dlg.querySelector<HTMLElement>('.form-error')!;
  const num = (v: string) => {
    const t = v.replace(/[,\s원$]/g, '');
    if (!t) return null;
    const n = Number(t);
    if (!Number.isFinite(n)) throw new Error(`숫자가 아닙니다: ${v}`);
    return n;
  };
  const read = (si: number): ReviewedAccount => {
    const sec = form.querySelector<HTMLElement>(`section[data-s="${si}"]`)!;
    const rows: PhotoRow[] = [...sec.querySelectorAll<HTMLTableRowElement>('tbody tr')].map((tr) => {
      const v = (n: string) => tr.querySelector<HTMLInputElement>(`input[name="${n}"]`)!.value;
      const orig = results[si].rows[Number(tr.dataset.r)];
      const code = v('code').trim().toUpperCase();
      return {
        name: v('name').trim(),
        code,
        currency: orig && orig.code === code ? orig.currency : /^[A-Z.]{1,6}$/.test(code) ? 'USD' : 'KRW',
        quantity: num(v('quantity')),
        value: num(v('value')),
        pnl: num(v('pnl')),
        ocrName: orig?.ocrName ?? '',
        matched: orig?.matched ?? null,
      };
    });
    const g = (n: string) => num(sec.querySelector<HTMLInputElement>(`input[name="${n}"]`)!.value);
    return { account: sec.querySelector<HTMLSelectElement>('select[name="account"]')!.value, rows, cashKRW: g('cashKRW'), cashUSD: g('cashUSD'), sourceIndex: si };
  };
  const refresh = (si: number) => {
    try {
      const r = read(si);
      const sec = form.querySelector<HTMLElement>(`section[data-s="${si}"]`)!;
      const sum = photoTotal(r.rows, r.cashKRW, r.cashUSD, usdKrw);
      const total = results[si].total;
      const ok = total !== null && Math.abs(sum - total) <= Math.max(1000, total * 0.002);
      sec.querySelector('.sum')!.textContent = fmt(sum);
      const chip = sec.querySelector('.check')!;
      chip.textContent = ok ? '일치' : '확인 필요';
      chip.className = `chip ${ok ? 'ok' : 'warn'} check`;
      const metaEl = sec.querySelector('.photo-acct-meta');
      if (metaEl) metaEl.innerHTML = renderAcctMetaHtml(results[si], r.account, ctx);
      const diffEl = sec.querySelector('.photo-diff-wrap');
      if (diffEl) diffEl.innerHTML = renderDiffHtml(r.account, r.rows, r.cashKRW, r.cashUSD, usdKrw, ctx);
    } catch {
      /* 숫자 입력 중 */
    }
  };
  form.onchange = (e) => {
    const sel = e.target as HTMLSelectElement;
    const sec = sel.closest<HTMLElement>('section[data-s]');
    if (sel.name === 'pick') {
      const tr = sel.closest('tr')!;
      const opt = sel.selectedOptions[0];
      tr.querySelector<HTMLInputElement>('input[name="name"]')!.value = opt.dataset.name ?? '';
      tr.querySelector<HTMLInputElement>('input[name="code"]')!.value = opt.value;
      if (sec) refresh(Number(sec.dataset.s));
      return;
    }
    if (sel.name === 'account' && sec) {
      refresh(Number(sec.dataset.s));
    }
  };
  form.oninput = (e) => {
    const sec = (e.target as HTMLElement).closest<HTMLElement>('section[data-s]');
    if (sec) refresh(Number(sec.dataset.s));
  };
  form.onclick = (e) => {
    const t = e.target as HTMLElement;
    if (t.closest('[data-del]')) {
      const tr = t.closest('tr')!;
      const si = Number(tr.dataset.s);
      tr.remove();
      refresh(si);
    }
    const add = t.closest<HTMLElement>('[data-add]');
    if (add) {
      const si = Number(add.dataset.add);
      const body = form.querySelector(`section[data-s="${si}"] tbody`)!;
      body.insertAdjacentHTML('beforeend', rowHtml({ name: '', code: '', currency: 'KRW', quantity: null, value: null, pnl: null, ocrName: '', matched: null }, si, -1));
      refresh(si);
    }
  };
  dlg.querySelector<HTMLButtonElement>('button[value="cancel"]')!.onclick = () => dlg!.close();
  form.onsubmit = (e) => {
    e.preventDefault();
    try {
      const list = results.map((_, si) => read(si)).filter((r) => r.account);
      if (!list.length) throw new Error('적용할 계좌를 하나 이상 고르세요');
      const dup = list.map((r) => r.account).find((a, i, all) => all.indexOf(a) !== i);
      if (dup) throw new Error(`'${dup}' 계좌가 두 번 골라졌습니다. 사진마다 다른 계좌를 고르세요`);
      for (const r of list) {
        for (const row of r.rows) {
          if (!row.name) throw new Error(`${r.account}: 종목 이름이 빈 줄이 있습니다 (필요 없으면 ✕로 빼세요)`);
          if (!(row.quantity && row.quantity > 0) || !(row.value && row.value > 0)) throw new Error(`${r.account} · ${row.name}: 수량과 평가금을 확인하세요`);
        }
      }
      onApply(list);
      dlg!.close();
    } catch (ex) {
      err.textContent = ex instanceof Error ? ex.message : String(ex);
    }
  };
  dlg.showModal();
}
