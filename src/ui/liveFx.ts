// ─────────────────────────────────────────────────────────────
// 실시간 시세 갱신 시각 이펙트 (토스증권 + 업비트 하이브리드)
//  1) 홈 총자산 숫자 롤링 보간 + 미세 컬러 틴트
//  2) 보유 · 관심 종목 방향성 틱 플래시 (상승 빨강 / 하락 파랑)
//  3) 상단 [● 실시간] 실제 응답 하트비트 리플 + 상태(실시간 / 대기 / 꺼짐)
// ─────────────────────────────────────────────────────────────

export type TickDir = 'up' | 'down';
export type LiveBadgeState = 'off' | 'active' | 'idle';

export interface LiveSnapshot {
  totalValue: number | null;
  accountValues: Record<string, number>;
  holdingValues: Record<string, { price: number | null; valueKRW: number }>;
  watchPrices: Record<string, number | null>;
}

export interface TickDiff {
  totalFrom: number | null;
  totalTo: number | null;
  totalDir: TickDir | null;
  accountDirs: Record<string, TickDir>;
  holdingDirs: Record<string, TickDir>;
  watchDirs: Record<string, TickDir>;
  changedCount: number;
}

const EPS_PRICE = 1e-9;
const EPS_KRW = 1;

function dirOf(prev: number | null | undefined, next: number | null | undefined, eps: number): TickDir | null {
  if (prev == null || next == null || !Number.isFinite(prev) || !Number.isFinite(next)) return null;
  const d = next - prev;
  if (Math.abs(d) < eps) return null;
  return d > 0 ? 'up' : 'down';
}

/** 직전 스냅샷과 새 스냅샷의 변동 방향만 추출 (보합은 제외) */
export function computeTickDiff(prev: LiveSnapshot, next: LiveSnapshot): TickDiff {
  const totalDir = dirOf(prev.totalValue, next.totalValue, EPS_KRW);
  const accountDirs: Record<string, TickDir> = {};
  for (const [acc, val] of Object.entries(next.accountValues)) {
    const d = dirOf(prev.accountValues[acc], val, EPS_KRW);
    if (d) accountDirs[acc] = d;
  }

  const holdingDirs: Record<string, TickDir> = {};
  for (const [key, cur] of Object.entries(next.holdingValues)) {
    const old = prev.holdingValues[key];
    if (!old) continue;
    // 개별 주가 변동 우선, 보합이라도 USD/KRW 환율 변동으로 원화 평가금이 바뀌었으면 반영
    const d = dirOf(old.price, cur.price, EPS_PRICE) ?? dirOf(old.valueKRW, cur.valueKRW, EPS_KRW);
    if (d) holdingDirs[key] = d;
  }

  const watchDirs: Record<string, TickDir> = {};
  for (const [key, cur] of Object.entries(next.watchPrices)) {
    if (!(key in prev.watchPrices)) continue;
    const d = dirOf(prev.watchPrices[key], cur, EPS_PRICE);
    if (d) watchDirs[key] = d;
  }

  const itemChanges = Object.keys(holdingDirs).length + Object.keys(watchDirs).length;
  const changedCount = itemChanges || (totalDir ? 1 : 0);

  return {
    totalFrom: prev.totalValue,
    totalTo: next.totalValue,
    totalDir,
    accountDirs,
    holdingDirs,
    watchDirs,
    changedCount,
  };
}

// ─── 홈 총자산 숫자 롤링 보간 ────────────────────────────────

let heroRaf: number | null = null;
let heroDisplayed: number | null = null;

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

export function cancelHeroAnimation() {
  if (heroRaf !== null && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(heroRaf);
  }
  heroRaf = null;
  heroDisplayed = null;
}

/** 총자산 숫자를 from → to 로 부드럽게 롤링 보간 (360ms ease-out cubic) */
export function animateHeroValue(
  el: HTMLElement | null,
  from: number,
  to: number,
  dir: TickDir,
  format: (n: number) => string,
  durationMs = 360,
) {
  if (!el) return;
  const startVal = heroDisplayed ?? from;
  if (heroRaf !== null && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(heroRaf);
    heroRaf = null;
  }
  if (prefersReducedMotion() || Math.abs(to - startVal) < EPS_KRW || typeof requestAnimationFrame !== 'function') {
    heroDisplayed = null;
    el.textContent = format(to);
    return;
  }

  el.classList.remove('tick-text-up', 'tick-text-down');
  void el.offsetWidth;
  el.classList.add(dir === 'up' ? 'tick-text-up' : 'tick-text-down');

  const t0 = performance.now();
  const delta = to - startVal;
  const step = (now: number) => {
    if (!el.isConnected) {
      heroRaf = null;
      heroDisplayed = null;
      return;
    }
    const p = Math.min(1, (now - t0) / durationMs);
    const eased = 1 - (1 - p) ** 3;
    const cur = startVal + delta * eased;
    heroDisplayed = cur;
    el.textContent = format(Math.round(cur));
    if (p < 1) {
      heroRaf = requestAnimationFrame(step);
    } else {
      heroRaf = null;
      heroDisplayed = null;
      el.textContent = format(to);
    }
  };
  el.textContent = format(Math.round(startVal));
  heroRaf = requestAnimationFrame(step);
}

// ─── 상단 [● 실시간] 상태 · 응답 하트비트 ────────────────────

export function setLiveBadgeState(btn: HTMLElement | null, state: LiveBadgeState) {
  if (!btn) return;
  btn.setAttribute('aria-pressed', String(state !== 'off'));
  btn.dataset.state = state;
  const label = btn.querySelector('span:last-child');
  if (label) label.textContent = state === 'idle' ? '대기' : '실시간';
  btn.title =
    state === 'off'
      ? '실시간 자동 갱신 꺼짐 (누르면 켜기)'
      : state === 'idle'
        ? '표시 중인 종목이 장 마감 상태입니다 (개장 시 자동 재개 · 누르면 끄기)'
        : '현재 탭 장중 종목 실시간 연속 자동 갱신 중 (누르면 끄기)';
}

/** 실제 /quotes · /sync 응답이 도착한 순간 1회 하트비트 리플 + 시각 하이라이트 */
export function pulseLiveHeartbeat(btn: HTMLElement | null, asofEl: HTMLElement | null, changedCount: number) {
  if (prefersReducedMotion()) return;
  if (btn && !btn.hidden) {
    btn.classList.remove('live-beat', 'live-beat-move');
    void btn.offsetWidth;
    btn.classList.add('live-beat');
    if (changedCount > 0) btn.classList.add('live-beat-move');
  }
  const timeEl = asofEl?.querySelector<HTMLElement>('.asof-live') ?? asofEl;
  if (timeEl) {
    timeEl.classList.remove('asof-beat');
    void timeEl.offsetWidth;
    timeEl.classList.add('asof-beat');
  }
}
