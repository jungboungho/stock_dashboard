// ─────────────────────────────────────────────────────────────
// 공격형 바벨 · 세금 최적화 리밸런싱 전략 엔진
//  - 평시 목표 비중 (기본: 나스닥2배 45% · 배당주 SCHD 28% · 테크TOP10 24.5% · 안전자산 TDF 2.5%)
//  - 나스닥 종합지수(IDX:COMP) 전고점 대비 MDD(-10/-20/-30%) · 신고가(+10/+20%) 동적 2배 밴드
//  - 5개 계좌(ISA · 연금1 · IRP · 연금2 · 종합)별 세금 최적화 매도/매수 액션 계산
//  - 연간 정기입금(ISA 2,000만 · 연금1 624만 · IRP 300만) 진행률 및 절세 마일스톤 추적
// ─────────────────────────────────────────────────────────────

import type { DashboardData, Position } from '../data/model';

export type StrategyBucketId = 'nasdaq2x' | 'dividend' | 'tech1x' | 'safety' | 'cleanup' | 'cash';
export type RegimeId = 'ath20' | 'ath10' | 'base' | 'mdd10' | 'mdd20' | 'mdd30';

export interface StrategyConfig {
  /** 평시 자산군 목표 비중 (%) — 합계 100% 권장 */
  targets: {
    nasdaq2x: number;
    dividend: number;
    tech1x: number;
    safety: number;
  };
  /** 나스닥 종합(IDX:COMP) 구간별 나스닥 2배 목표 비중 (%) */
  bands: {
    ath20: number;
    ath10: number;
    base: number;
    mdd10: number;
    mdd20: number;
    mdd30: number;
  };
  /** 종합계좌 SCHD 안전벨트② (하락장 연쇄 물타기 방지 · 하한 + 구간당 1회 분할캡) */
  schdSeatbelt: {
    /** 종합계좌 SCHD 최소 보유 하한 (전체 자산 대비 %, 기본 15%) */
    minFloorPct: number;
    /** MDD -20% 구간 종합 SCHD→QLD 1회 최대 전환 한도 (전체 자산 대비 %p, 기본 3%) */
    mdd20MaxStepPct: number;
    /** MDD -30% 구간 종합 SCHD→QLD 1회 최대 전환 한도 (전체 자산 대비 %p, 기본 4%) */
    mdd30MaxStepPct: number;
  };
  /** 기준 지수 코드 (기본: IDX:COMP 나스닥 종합) */
  benchmark: 'IDX:COMP';
  /** 나스닥 종합(IDX:COMP) 역대 최고점 (자동 갱신 · MDD 계산 기준) */
  ndxAth: number;
  /** 역대 최고점 달성일 (YYYY-MM-DD) */
  athDate: string | null;
  /** 직전 사이클 고점 (신고가 +10%/+20% 축소 계산 기준 · 축소 완료 또는 MDD -10% 진입 시 역대 최고점과 동기화) */
  breakoutBase: number;
  /** 수동 입력 현재가 (실시간 IDX:COMP 시세가 없을 때 폴백) */
  ndxCurrent: number | null;
  /** 신고가 축소 후 새 고점 대비 -10% 전까지 2배 재확대 금지 쿨다운 */
  cooldown: boolean;
  /** 연간 정기입금 목표 (원) */
  annualDeposits: {
    isa: number;
    pension1: number;
    irp: number;
  };
  /** ISA 최초 납입 연도 (3년 의무기간 계산용) */
  isaStartYear: number;
  /** ISA 만기 리셋 기준일 (YYYY-MM-DD, 같은 해 재개설 시 해지 출금 이후 납입분만 누적 한도에 집계) */
  isaStartDate?: string;
  /** 현재 활성 ISA 계좌번호 (만기 재개설로 새 번호가 감지되면 자동 리셋에 활용) */
  isaAccountNumber?: string;
  /** ISA 누적 납입 한도 (원, 기본 1억) */
  isaCumulativeCap: number;
  /** 해외주식 양도소득세 연간 기본공제 (원, 기본 250만) */
  annualTaxFreeGain: number;
  /** 양도세 비과세 250만 공제를 이미 소진한 연도 (예: 2026) */
  taxFreeUsedYear: number;
  /** 사용자가 수동 체크했거나 계좌 업데이트로 자동 완료 기록된 마일스톤 ID 목록 */
  doneMilestones: string[];
  /** 종합계좌 고차익 정리 대상(TSLA 등) 보유 이력 — 매도 완료 감지 시 해당 연도 250만 공제 자동 완료 처리 */
  hadGeneralGainCleanup?: boolean;
  /** MDD -20/-30% 진입 시점의 종합 SCHD 기준 수량 — 계좌 업데이트로 수량 감소(>=3%) 감지 시 1회 분할 전환 자동 완료 */
  mddSchdBaseline?: { key: string; schdQty: number };
}

export const STRATEGY_KEY = 'stock-dashboard:strategy:v1';
export const STRATEGY_SETTING = '전략 설정';
export const STRATEGY_SETTING_NOTE = '분석 → 전략 탭의 목표 비중 · MDD 밴드 · 정기입금 설정 (대시보드가 관리)';

/** 나스닥 종합지수 사상 최고치 (2026-10-06 장중 27,722.75 / 종가 27,599.89) */
export const DEFAULT_COMP_ATH = 27_722.75;
export const DEFAULT_COMP_ATH_DATE = '2026-10-06';

export function defaultStrategyConfig(): StrategyConfig {
  return {
    targets: {
      nasdaq2x: 45,
      dividend: 28,
      tech1x: 24.5,
      safety: 2.5,
    },
    bands: {
      ath20: 35,
      ath10: 40,
      base: 45,
      mdd10: 50,
      mdd20: 55,
      mdd30: 60,
    },
    schdSeatbelt: {
      minFloorPct: 15,
      mdd20MaxStepPct: 3,
      mdd30MaxStepPct: 4,
    },
    benchmark: 'IDX:COMP',
    ndxAth: DEFAULT_COMP_ATH,
    athDate: DEFAULT_COMP_ATH_DATE,
    breakoutBase: DEFAULT_COMP_ATH,
    ndxCurrent: null,
    cooldown: false,
    annualDeposits: {
      isa: 20_000_000,
      pension1: 6_240_000,
      irp: 3_000_000,
    },
    isaStartYear: 2024,
    isaCumulativeCap: 100_000_000,
    annualTaxFreeGain: 2_500_000,
    taxFreeUsedYear: 2026,
    doneMilestones: [],
  };
}

const numOr = (v: unknown, fallback: number, min = 0, max = 1e12) => {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) && n >= min && n <= max ? n : fallback;
};

export function normalizeStrategyConfig(raw: unknown): StrategyConfig {
  const d = defaultStrategyConfig();
  if (!raw || typeof raw !== 'object') return d;
  const r = raw as Record<string, unknown>;
  const t = (r.targets ?? {}) as Record<string, unknown>;
  const b = (r.bands ?? {}) as Record<string, unknown>;
  const sb = (r.schdSeatbelt ?? {}) as Record<string, unknown>;
  const ad = (r.annualDeposits ?? {}) as Record<string, unknown>;
  const base2x = numOr(b.base, numOr(t.nasdaq2x, d.bands.base, 0, 100), 0, 100);
  // 예전 IDX:NDX 기준 기본값(25000 / 28000)으로 저장돼 있던 설정은 IDX:COMP 사상 최고치(27,722.75)로 자동 전환
  const rawAth = numOr(r.ndxAth, d.ndxAth, 100, 1e9);
  const migratedAth = r.benchmark !== 'IDX:COMP' && (rawAth === 25_000 || rawAth === 28_000) ? d.ndxAth : rawAth;
  const athDate = typeof r.athDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.athDate) ? r.athDate : migratedAth === d.ndxAth ? d.athDate : null;
  const rawBreakout = numOr(r.breakoutBase, migratedAth, 100, 1e9);
  const breakoutBase = Math.min(rawBreakout, migratedAth);
  return {
    targets: {
      nasdaq2x: numOr(t.nasdaq2x, base2x, 0, 100),
      dividend: numOr(t.dividend, d.targets.dividend, 0, 100),
      tech1x: numOr(t.tech1x, d.targets.tech1x, 0, 100),
      safety: numOr(t.safety, d.targets.safety, 0, 100),
    },
    bands: {
      ath20: numOr(b.ath20, d.bands.ath20, 0, 100),
      ath10: numOr(b.ath10, d.bands.ath10, 0, 100),
      base: base2x,
      mdd10: numOr(b.mdd10, d.bands.mdd10, 0, 100),
      mdd20: numOr(b.mdd20, d.bands.mdd20, 0, 100),
      mdd30: numOr(b.mdd30, d.bands.mdd30, 0, 100),
    },
    schdSeatbelt: {
      minFloorPct: numOr(sb.minFloorPct, d.schdSeatbelt.minFloorPct, 0, 40),
      mdd20MaxStepPct: numOr(sb.mdd20MaxStepPct, d.schdSeatbelt.mdd20MaxStepPct, 0, 20),
      mdd30MaxStepPct: numOr(sb.mdd30MaxStepPct, d.schdSeatbelt.mdd30MaxStepPct, 0, 20),
    },
    benchmark: 'IDX:COMP',
    ndxAth: migratedAth,
    athDate,
    breakoutBase,
    ndxCurrent: r.ndxCurrent == null || r.ndxCurrent === '' ? null : numOr(r.ndxCurrent, 0, 1, 1e9) || null,
    cooldown: Boolean(r.cooldown),
    annualDeposits: {
      isa: numOr(ad.isa, d.annualDeposits.isa, 0, 1e10),
      pension1: numOr(ad.pension1, d.annualDeposits.pension1, 0, 1e10),
      irp: numOr(ad.irp, d.annualDeposits.irp, 0, 1e10),
    },
    isaStartYear: Math.round(numOr(r.isaStartYear, d.isaStartYear, 2016, 2100)),
    ...(typeof r.isaStartDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.isaStartDate) ? { isaStartDate: r.isaStartDate } : {}),
    ...(typeof r.isaAccountNumber === 'string' && r.isaAccountNumber.trim() ? { isaAccountNumber: r.isaAccountNumber.trim() } : {}),
    isaCumulativeCap: numOr(r.isaCumulativeCap, d.isaCumulativeCap, 1_000_000, 1e10),
    annualTaxFreeGain: numOr(r.annualTaxFreeGain, d.annualTaxFreeGain, 0, 1e9),
    taxFreeUsedYear: Math.round(numOr(r.taxFreeUsedYear, d.taxFreeUsedYear, 2020, 2100)),
    doneMilestones: Array.isArray(r.doneMilestones) ? r.doneMilestones.filter((x): x is string => typeof x === 'string') : [],
    ...(r.hadGeneralGainCleanup ? { hadGeneralGainCleanup: true } : {}),
    ...(r.mddSchdBaseline &&
    typeof r.mddSchdBaseline === 'object' &&
    typeof (r.mddSchdBaseline as Record<string, unknown>).key === 'string' &&
    Number.isFinite(Number((r.mddSchdBaseline as Record<string, unknown>).schdQty)) &&
    Number((r.mddSchdBaseline as Record<string, unknown>).schdQty) > 0
      ? {
          mddSchdBaseline: {
            key: String((r.mddSchdBaseline as Record<string, unknown>).key),
            schdQty: Number((r.mddSchdBaseline as Record<string, unknown>).schdQty),
          },
        }
      : {}),
  };
}

export function loadStrategyConfig(): StrategyConfig {
  try {
    const raw = localStorage.getItem(STRATEGY_KEY);
    return raw ? normalizeStrategyConfig(JSON.parse(raw)) : defaultStrategyConfig();
  } catch {
    return defaultStrategyConfig();
  }
}

export function saveStrategyConfig(cfg: StrategyConfig): void {
  try {
    localStorage.setItem(STRATEGY_KEY, JSON.stringify(cfg));
  } catch {
    /* 저장 공간 부족 무시 */
  }
}

export function strategyToText(cfg: StrategyConfig): string {
  return JSON.stringify(cfg);
}

export function strategyFromText(text: string): StrategyConfig | null {
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? normalizeStrategyConfig(parsed) : null;
  } catch {
    return null;
  }
}

// ─── 종목 분류 ────────────────────────────────────────────────

const CODE_2X = new Set(['418660', 'QLD', 'TQQQ']);
const CODE_SCHD = new Set(['SCHD']);
/** 국내 상장 미국배당다우존스 ETF (ISA에서는 SCHD 동급으로 취급, 연금·IRP에서는 TOP10 교체 대상) */
const CODE_KR_SCHD = new Set(['458730', '446720', '402970', '489250']);
const CODE_TECH1X = new Set(['381170', '379810', '133690', 'QQQM', 'QQQ']);
const CODE_SAFETY = new Set(['442570']);

export function classifyPosition(
  p: Pick<Position, 'code' | 'name' | 'accountId'>,
  accountName?: string,
): Exclude<StrategyBucketId, 'cash'> {
  const code = (p.code ?? '').trim().toUpperCase();
  const name = (p.name ?? '').trim();
  const acc = (accountName ?? p.accountId ?? '').replace(/\s+/g, '').toLowerCase();
  const isPension = acc.includes('연금') || acc.includes('irp');
  if (CODE_2X.has(code) || /나스닥.*(2배|레버리지)|QQQ\s*2배|\bQLD\b/i.test(name)) return 'nasdaq2x';
  if (CODE_SCHD.has(code) || /슈왑\s*미국\s*배당|Schwab\s+US\s+Dividend/i.test(name)) return 'dividend';
  if ((CODE_KR_SCHD.has(code) || (/미국배당다우존스/i.test(name) && !/커버드콜/i.test(name))) && !isPension) return 'dividend';
  if (CODE_TECH1X.has(code) || /테크\s*TOP\s*10|미국나스닥\s*100|\bQQQM?\b/i.test(name)) return 'tech1x';
  if (CODE_SAFETY.has(code) || /\bTDF\b|국고채/i.test(name)) return 'safety';
  return 'cleanup';
}

export function isTop10Holding(p: Pick<Position, 'code' | 'name'>): boolean {
  const code = (p.code ?? '').trim().toUpperCase();
  return code === '381170' || /테크\s*TOP\s*10/i.test(p.name ?? '');
}

// ─── MDD / 신고가 밴드 판정 ───────────────────────────────────

export interface BandRow {
  id: RegimeId;
  label: string;
  triggerPct: number;
  target2xPct: number;
  triggerPrice: number;
  action: string;
  active: boolean;
}

export interface RegimeEvaluation {
  id: RegimeId;
  label: string;
  ndxAth: number;
  athDate: string | null;
  breakoutBase: number;
  ndxCurrent: number | null;
  /** 역대 최고점(ndxAth) 대비 낙폭 (항상 <= 0%) */
  deltaPct: number | null;
  /** 직전 사이클 고점(breakoutBase) 대비 돌파율 */
  breakoutPct: number | null;
  target2xPct: number;
  base2xPct: number;
  actionText: string;
  cooldownActive: boolean;
  nextUp: { label: string; triggerPrice: number; pctAway: number } | null;
  nextDown: { label: string; triggerPrice: number; pctAway: number } | null;
  bands: BandRow[];
}

/**
 * 실시간 시세 · NH 기간 최고점 응답으로 역대 최고점(ndxAth)을 자동 상향 갱신한다.
 *  - 신고점 달성 시 ndxAth·athDate 를 즉시 자동 갱신 (breakoutBase 는 축소 전까지 유지해 +10/+20% 판정 가능)
 *  - 역대 최고점 대비 MDD -10% 이상 하락하면 새 하락 사이클 시작으로 보고 쿨다운 해제 + breakoutBase 를 새 최고점에 정렬
 */
export function syncHighWatermark(
  cfg: StrategyConfig,
  observed: { price?: number | null; date?: string | null; periodHigh?: number | null; periodHighDate?: string | null },
): { config: StrategyConfig; changed: boolean; athUpdated: boolean } {
  let nextAth = cfg.ndxAth;
  let nextAthDate = cfg.athDate;
  let athUpdated = false;

  const candidates: { val: number; date: string | null }[] = [];
  if (observed.periodHigh && observed.periodHigh > 0) candidates.push({ val: observed.periodHigh, date: observed.periodHighDate ?? null });
  if (observed.price && observed.price > 0) candidates.push({ val: observed.price, date: observed.date ?? new Date().toISOString().slice(0, 10) });

  for (const c of candidates) {
    const rounded = Math.ceil(c.val * 100) / 100;
    if (rounded > nextAth + 1e-6) {
      nextAth = rounded;
      nextAthDate = c.date ?? nextAthDate;
      athUpdated = true;
    } else if (Math.abs(c.val - nextAth) < 0.05 && !nextAthDate && c.date) {
      nextAthDate = c.date;
    }
  }

  let nextCooldown = cfg.cooldown;
  let nextBreakout = cfg.breakoutBase;
  if (observed.price && observed.price > 0 && nextAth > 0) {
    const mddPct = Math.round((observed.price / nextAth - 1) * 1e8) / 1e6;
    if (mddPct <= -10) {
      if (nextCooldown) nextCooldown = false;
      if (nextBreakout < nextAth) nextBreakout = nextAth;
    }
  }

  const changed = athUpdated || nextAthDate !== cfg.athDate || nextCooldown !== cfg.cooldown || nextBreakout !== cfg.breakoutBase;
  if (!changed) return { config: cfg, changed: false, athUpdated: false };
  return {
    config: { ...cfg, ndxAth: nextAth, athDate: nextAthDate, cooldown: nextCooldown, breakoutBase: nextBreakout },
    changed: true,
    athUpdated,
  };
}

export function evaluateRegime(cfg: StrategyConfig, liveNdxPrice?: number | null): RegimeEvaluation {
  const ndxCurrent = liveNdxPrice && liveNdxPrice > 0 ? liveNdxPrice : cfg.ndxCurrent;
  // 현재가가 기록된 최고점을 넘었으면 평가 시점에도 즉시 최신 고점으로 반영 (올림 반올림으로 양수 MDD 오차 방지)
  const ath = ndxCurrent && ndxCurrent > cfg.ndxAth ? Math.ceil(ndxCurrent * 100) / 100 : cfg.ndxAth;
  const breakoutBase = Math.min(cfg.breakoutBase || ath, ath);
  const deltaPct = ndxCurrent && ath > 0 ? Math.min(0, Math.round((ndxCurrent / ath - 1) * 1e8) / 1e6) : null;
  const breakoutPct = ndxCurrent && breakoutBase > 0 ? Math.round((ndxCurrent / breakoutBase - 1) * 1e8) / 1e6 : null;

  let id: RegimeId = 'base';
  if (deltaPct !== null && breakoutPct !== null) {
    if (deltaPct <= -30) id = 'mdd30';
    else if (deltaPct <= -20) id = 'mdd20';
    else if (deltaPct <= -10) id = 'mdd10';
    else if (breakoutPct >= 20) id = 'ath20';
    else if (breakoutPct >= 10) id = 'ath10';
    else id = 'base';
  }

  const bandDefs: { id: RegimeId; label: string; triggerPct: number; basePrice: number; target2xPct: number; action: string }[] = [
    { id: 'ath20', label: '신고가 +20% 돌파', triggerPct: 20, basePrice: breakoutBase, target2xPct: cfg.bands.ath20, action: '과열 2배 축소 → ISA TIGER 미국배당다우존스(SCHD) 우선 · 충족 후 나스닥1배' },
    { id: 'ath10', label: '신고가 +10% 돌파', triggerPct: 10, basePrice: breakoutBase, target2xPct: cfg.bands.ath10, action: '과열 2배 축소(ISA 배당다우존스/나스닥1배) · 축소 후 새 고점 대비 -10%까지 쿨다운' },
    { id: 'base', label: '평시 (고점 ~ -9.9%)', triggerPct: 0, basePrice: ath, target2xPct: cfg.bands.base, action: '-5% 노이즈 무시 · 유지 (배당·신규입금으로만 부족 비중 보정)' },
    {
      id: 'mdd10',
      label: 'MDD -10% 도달',
      triggerPct: -10,
      basePrice: ath,
      target2xPct: cfg.bands.mdd10,
      action: 'ISA 대기(나스닥1배 → 배당다우존스) → 2배 스위칭 (세금 0원 · 종합 SCHD 무매도)',
    },
    {
      id: 'mdd20',
      label: 'MDD -20% 도달',
      triggerPct: -20,
      basePrice: ath,
      target2xPct: cfg.bands.mdd20,
      action: `ISA 대기분 소진 후 종합 SCHD→QLD 1회 최대 +${cfg.schdSeatbelt.mdd20MaxStepPct}%p (하한 ${cfg.schdSeatbelt.minFloorPct}% 유지)`,
    },
    {
      id: 'mdd30',
      label: 'MDD -30% (상한선)',
      triggerPct: -30,
      basePrice: ath,
      target2xPct: cfg.bands.mdd30,
      action: `최대 상한선 · 종합 SCHD→QLD 1회 최대 +${cfg.schdSeatbelt.mdd30MaxStepPct}%p (하한 ${cfg.schdSeatbelt.minFloorPct}% 사수 · 추가 증액 금지)`,
    },
  ];

  const activeDef = bandDefs.find((b) => b.id === id)!;
  const bands: BandRow[] = bandDefs.map((b) => ({
    id: b.id,
    label: b.label,
    triggerPct: b.triggerPct,
    target2xPct: b.target2xPct,
    action: b.action,
    triggerPrice: Math.round(b.basePrice * (1 + b.triggerPct / 100) * 100) / 100,
    active: b.id === id,
  }));

  let nextUp: RegimeEvaluation['nextUp'] = null;
  let nextDown: RegimeEvaluation['nextDown'] = null;
  if (ndxCurrent && ath > 0 && breakoutBase > 0) {
    const upTargets = [10, 20].filter((p) => breakoutPct! < p);
    if (upTargets.length) {
      const p = upTargets[0];
      const tp = Math.round(breakoutBase * (1 + p / 100) * 100) / 100;
      nextUp = { label: `신고가 +${p}%`, triggerPrice: tp, pctAway: (tp / ndxCurrent - 1) * 100 };
    }
    const downTargets = [-10, -20, -30].filter((p) => deltaPct! > p);
    if (downTargets.length) {
      const p = downTargets[0];
      const tp = Math.round(ath * (1 + p / 100) * 100) / 100;
      nextDown = { label: `MDD ${p}%`, triggerPrice: tp, pctAway: (tp / ndxCurrent - 1) * 100 };
    }
  }

  return {
    id,
    label: activeDef.label,
    ndxAth: ath,
    athDate: cfg.athDate,
    breakoutBase,
    ndxCurrent,
    deltaPct,
    breakoutPct,
    target2xPct: activeDef.target2xPct,
    base2xPct: cfg.bands.base,
    actionText: activeDef.action,
    cooldownActive: cfg.cooldown && (id === 'base' || id === 'ath10' || id === 'ath20'),
    nextUp,
    nextDown,
    bands,
  };
}

// ─── 전체 전략 평가 ───────────────────────────────────────────

export interface BucketStatus {
  id: StrategyBucketId;
  label: string;
  currentKRW: number;
  currentPct: number;
  targetPct: number;
  targetKRW: number;
  gapKRW: number;
  gapPct: number;
  status: 'ok' | 'over' | 'under' | 'cleanup';
  items: { account: string; code: string; name: string; valueKRW: number }[];
}

export interface AccountActionItem {
  kind: 'sell' | 'buy' | 'hold' | 'rebalance';
  code: string;
  name: string;
  amountKRW: number;
  quantity?: number;
  note: string;
}

export interface AccountPlaybook {
  account: string;
  totalKRW: number;
  weightPct: number;
  role: string;
  ruleSummary: string;
  status: 'aligned' | 'action-now' | 'action-scheduled';
  statusLabel: string;
  taxBadge: string;
  estimatedTaxKRW: number;
  /** 종합계좌 등 정리 대상 종목의 합산 평가차익(원) */
  sellGainKRW?: number;
  actions: AccountActionItem[];
}

export type ChecklistUrgency = 'now' | 'scheduled' | 'done';
export type ChecklistCategory = 'mdd' | 'ratio' | 'account' | 'deposit' | 'tax';

export interface ChecklistItem {
  /** 상황별 고유 ID (연도 · MDD/신고가 사이클 · 계좌 포함 → 다음 해/사이클에 자동 재생성) */
  id: string;
  urgency: ChecklistUrgency;
  category: ChecklistCategory;
  badge: string;
  title: string;
  detail: string;
  amountKRW?: number;
  autoDone: boolean;
  done: boolean;
  /** 신고가 +10%/+20% 축소 체크 시 기준선 동기화 + 쿨다운 ON 연동 */
  syncBreakoutOnCheck?: boolean;
  /** ISA 3년 만기 리셋 체크 시 isaStartYear 를 올해로 갱신해 다음 3년/1억 사이클 시작 */
  resetIsaCycleOnCheck?: boolean;
  /** MDD -20/-30% 체크 시 해당 구간의 종합 SCHD 1회 분할 전환 마일스톤도 함께 잠금 */
  recordSchdSplitId?: string;
}

export interface DepositTrack {
  id: 'isa' | 'pension1' | 'irp';
  label: string;
  yearDepositedKRW: number;
  annualGoalKRW: number;
  remainingKRW: number;
  progressPct: number;
  ruleNote: string;
  cumulativeKRW?: number;
  cumulativeCapKRW?: number;
}

export interface StrategyEvaluation {
  totalKRW: number;
  effectiveExposurePct: number;
  targetExposurePct: number;
  regime: RegimeEvaluation;
  buckets: BucketStatus[];
  accountPlans: AccountPlaybook[];
  checklist: ChecklistItem[];
  deposits: DepositTrack[];
  year: number;
  month: number;
  /** 종합계좌 SCHD 총 수량 (안전벨트 1회 분할 전환 자동 감지용) */
  generalSchdQty: number;
  /** 현재 MDD -20/-30% 구간의 종합 SCHD 1회 전환 마일스톤 ID */
  mddSchdSplitId: string | null;
  /** 안전벨트 적용 후 현재 구간에서 종합 SCHD→QLD로 허용된 1회 전환 금액 */
  mddSchdAllowedKRW: number;
}

const BUCKET_META: Record<StrategyBucketId, string> = {
  nasdaq2x: '나스닥 2배 레버리지',
  dividend: '배당주 (SCHD)',
  tech1x: '미국테크TOP10 · 1배',
  safety: '법정 안전자산 (TDF)',
  cleanup: '교체 · 정리 대상',
  cash: '현금 (대기)',
};

export function normalizeAccountRole(name: string): 'isa' | 'pension1' | 'irp' | 'pension2' | 'general' | 'other' {
  const n = name.replace(/\s+/g, '').toLowerCase();
  if (n.includes('isa')) return 'isa';
  if (n.includes('irp')) return 'irp';
  if (n === '연금2' || n.includes('연금저축2')) return 'pension2';
  if (n.includes('연금')) return 'pension1';
  if (n.includes('종합') || n.includes('개인')) return 'general';
  return 'other';
}

export function evaluateStrategy(params: {
  positions: Position[];
  cashByAccount: Record<string, number>;
  accountNames: Record<string, string>;
  deposits?: DashboardData['deposits'];
  asOf: string;
  config: StrategyConfig;
  liveNdxPrice?: number | null;
}): StrategyEvaluation {
  const { positions, cashByAccount, accountNames, deposits, asOf, config, liveNdxPrice } = params;
  const year = Number(asOf.slice(0, 4)) || new Date().getFullYear();
  const month = Number(asOf.slice(5, 7)) || new Date().getMonth() + 1;
  const regime = evaluateRegime(config, liveNdxPrice);

  // 계좌명 표준화
  const accLabel = (id: string | undefined) => (id ? accountNames[id] ?? id : '기타');

  const bucketMap = new Map<StrategyBucketId, { krw: number; items: BucketStatus['items'] }>();
  for (const id of ['nasdaq2x', 'dividend', 'tech1x', 'safety', 'cleanup', 'cash'] as StrategyBucketId[]) {
    bucketMap.set(id, { krw: 0, items: [] });
  }

  const byAccount = new Map<string, { positions: Position[]; cashKRW: number }>();
  const ensureAcc = (name: string) => {
    if (!byAccount.has(name)) byAccount.set(name, { positions: [], cashKRW: 0 });
    return byAccount.get(name)!;
  };

  for (const p of positions) {
    const acc = accLabel(p.accountId);
    ensureAcc(acc).positions.push(p);
    const bId = classifyPosition(p, acc);
    const b = bucketMap.get(bId)!;
    b.krw += p.valueKRW;
    b.items.push({ account: acc, code: p.code ?? p.key, name: p.name, valueKRW: p.valueKRW });
  }
  for (const [id, c] of Object.entries(cashByAccount)) {
    const acc = accLabel(id);
    if (c > 0 || byAccount.has(acc)) ensureAcc(acc).cashKRW += c;
    if (c > 0) {
      const b = bucketMap.get('cash')!;
      b.krw += c;
      b.items.push({ account: acc, code: '현금', name: `${acc} 현금`, valueKRW: c });
    }
  }

  const totalKRW = [...bucketMap.values()].reduce((s, b) => s + b.krw, 0);
  const pctOf = (krw: number) => (totalKRW > 0 ? (krw / totalKRW) * 100 : 0);

  // 현재 구간(MDD/신고가)을 반영한 실효 목표 비중 (합계 항상 100% 유지)
  //  - 하락장(delta2x > 0): 배당주(SCHD)에서 우선 이동 (초과분은 tech1x에서 보정)
  //  - 신고가 과열(delta2x < 0): SCHD 목표를 우선 30%(또는 평시 목표)까지 채우고, 남은 축소분은 나스닥 1배(tech1x) 대기로 배정
  const delta2x = regime.target2xPct - config.targets.nasdaq2x;
  let effDiv: number;
  let effTech1x: number;
  if (delta2x >= 0) {
    const rawDiv = config.targets.dividend - delta2x;
    effDiv = Math.max(0, Math.round(rawDiv * 10) / 10);
    const divOverflow = rawDiv < 0 ? -rawDiv : 0;
    effTech1x = Math.max(0, Math.round((config.targets.tech1x - divOverflow) * 10) / 10);
  } else {
    const reduce = -delta2x;
    const divCap = Math.max(config.targets.dividend, 30);
    const toDiv = Math.min(reduce, Math.max(0, divCap - config.targets.dividend));
    const to1x = reduce - toDiv;
    effDiv = Math.round((config.targets.dividend + toDiv) * 10) / 10;
    effTech1x = Math.round((config.targets.tech1x + to1x) * 10) / 10;
  }
  const effTargets: Record<StrategyBucketId, number> = {
    nasdaq2x: regime.target2xPct,
    dividend: effDiv,
    tech1x: effTech1x,
    safety: config.targets.safety,
    cleanup: 0,
    cash: 0,
  };

  const buckets: BucketStatus[] = (['nasdaq2x', 'dividend', 'tech1x', 'safety', 'cleanup', 'cash'] as StrategyBucketId[])
    .filter((id) => id !== 'cash' || bucketMap.get('cash')!.krw >= 100_000)
    .map((id) => {
      const cur = bucketMap.get(id)!;
      const currentPct = pctOf(cur.krw);
      const targetPct = effTargets[id];
      const targetKRW = (totalKRW * targetPct) / 100;
      const gapKRW = cur.krw - targetKRW;
      const gapPct = currentPct - targetPct;
      let status: BucketStatus['status'] = 'ok';
      if (id === 'cleanup') status = cur.krw > 10_000 ? 'cleanup' : 'ok';
      else if (id !== 'cash') {
        if (gapPct > 2) status = 'over';
        else if (gapPct < -2) status = 'under';
      }
      return {
        id,
        label: BUCKET_META[id],
        currentKRW: cur.krw,
        currentPct,
        targetPct,
        targetKRW,
        gapKRW,
        gapPct,
        status,
        items: cur.items.sort((a, b) => b.valueKRW - a.valueKRW),
      };
    });

  const nasdaq2xPct = pctOf(bucketMap.get('nasdaq2x')!.krw);
  const cashPct = pctOf(bucketMap.get('cash')!.krw);
  const effectiveExposurePct = Math.max(0, 100 + nasdaq2xPct - cashPct);
  const targetExposurePct = 100 + effTargets.nasdaq2x;

  // 신고가 과열 축소(ath10/ath20) 시 ISA 한도 및 종합 초과분 사전 계산
  const over2xKRW =
    regime.id === 'ath10' || regime.id === 'ath20'
      ? Math.max(0, bucketMap.get('nasdaq2x')!.krw - (totalKRW * regime.target2xPct) / 100)
      : 0;
  const isaEntry = [...byAccount.entries()].find(([name]) => normalizeAccountRole(name) === 'isa');
  const isa2xTotalKRW = isaEntry
    ? isaEntry[1].positions.filter((p) => classifyPosition(p, isaEntry[0]) === 'nasdaq2x').reduce((s, p) => s + p.valueKRW, 0)
    : 0;
  const schdNeedForTargetKRW = Math.max(0, (totalKRW * effTargets.dividend) / 100 - bucketMap.get('dividend')!.krw);
  const generalOverflowReduceKRW = Math.max(0, over2xKRW - isa2xTotalKRW);

  // 하락장 확대(MDD) 시 ISA 세금 0원 대기분 + 종합 SCHD 안전벨트② (하한 + 구간당 1회 분할캡) 사전 계산
  const doneSet = new Set(config.doneMilestones);
  const inMdd = regime.id === 'mdd10' || regime.id === 'mdd20' || regime.id === 'mdd30';
  const mddNeed2xKRW = inMdd ? Math.max(0, (totalKRW * regime.target2xPct) / 100 - bucketMap.get('nasdaq2x')!.krw) : 0;
  const isaAvailFor2xKRW = isaEntry
    ? isaEntry[1].positions
        .filter((p) => classifyPosition(p, isaEntry[0]) !== 'nasdaq2x')
        .reduce((s, p) => s + p.valueKRW, 0) + isaEntry[1].cashKRW
    : 0;
  const genEntry = [...byAccount.entries()].find(([name]) => normalizeAccountRole(name) === 'general');
  const generalSchdPositions = genEntry ? genEntry[1].positions.filter((p) => classifyPosition(p, genEntry[0]) === 'dividend') : [];
  const generalSchdKRW = generalSchdPositions.reduce((s, p) => s + p.valueKRW, 0);
  const generalSchdQty = generalSchdPositions.reduce((s, p) => s + p.quantity, 0);
  const mddRemAfterIsaKRW = Math.max(0, mddNeed2xKRW - isaAvailFor2xKRW);
  const mddSchdSplitId =
    regime.id === 'mdd20' || regime.id === 'mdd30' ? `mdd-schd:${Math.round(regime.ndxAth)}:${regime.id}` : null;
  const mddSchdAlreadyUsed = Boolean(mddSchdSplitId && doneSet.has(mddSchdSplitId));
  const schdFloorKRW = (totalKRW * config.schdSeatbelt.minFloorPct) / 100;
  const genSchdAboveFloorKRW = Math.max(0, generalSchdKRW - schdFloorKRW);
  const mddSchdStepPct =
    regime.id === 'mdd20'
      ? config.schdSeatbelt.mdd20MaxStepPct
      : regime.id === 'mdd30'
        ? config.schdSeatbelt.mdd30MaxStepPct
        : 0;
  const mddSchdAllowedKRW =
    inMdd && (regime.id === 'mdd20' || regime.id === 'mdd30') && !mddSchdAlreadyUsed && mddRemAfterIsaKRW >= 200_000
      ? Math.min(mddRemAfterIsaKRW, genSchdAboveFloorKRW, (totalKRW * mddSchdStepPct) / 100)
      : 0;
  const mddSchdBlockedReason: 'mdd10' | 'used' | 'floor' | null =
    !inMdd || mddRemAfterIsaKRW < 200_000
      ? null
      : regime.id === 'mdd10'
        ? 'mdd10'
        : mddSchdAlreadyUsed
          ? 'used'
          : genSchdAboveFloorKRW < 200_000 || mddSchdStepPct <= 0
            ? 'floor'
            : null;

  // ── 계좌별 실행 액션 플랜 ──
  const roleOrder = { isa: 0, pension1: 1, irp: 2, pension2: 3, general: 4, other: 5 };
  const accountPlans: AccountPlaybook[] = [...byAccount.entries()]
    .filter(([, data]) => data.positions.length > 0 || data.cashKRW > 10_000)
    .sort(([a], [b]) => roleOrder[normalizeAccountRole(a)] - roleOrder[normalizeAccountRole(b)])
    .map(([acc, data]) => {
      const accTotal = data.positions.reduce((s, p) => s + p.valueKRW, 0) + data.cashKRW;
      const role = normalizeAccountRole(acc);
      const actions: AccountActionItem[] = [];
      let status: AccountPlaybook['status'] = 'aligned';
      let statusLabel = '목표 일치';
      let taxBadge = '세금 0원';
      let estimatedTaxKRW = 0;
      let sellGainKRW = 0;
      let ruleSummary = '';

      if (role === 'isa') {
        ruleSummary = '나스닥2배(418660) 기본 100% · 상승 축소 시 TIGER 미국배당다우존스(SCHD) 우선 → 충족 시 나스닥1배(133690)';
        taxBadge = '비과세 · 9.9% 분리과세';
        // ISA 정리 대상(커버드콜 · S&P500 등) vs 의도적 리밸런싱 버퍼(1배 나스닥100 · TIGER 미국배당다우존스=SCHD)
        const isaCleanup = data.positions.filter((p) => {
          const b = classifyPosition(p, acc);
          return b !== 'nasdaq2x' && b !== 'tech1x' && b !== 'dividend';
        });
        const isa1xBuffer = data.positions.filter((p) => classifyPosition(p, acc) === 'tech1x');
        const isaSchdBuffer = data.positions.filter((p) => classifyPosition(p, acc) === 'dividend');
        const keepBuffer = regime.id === 'ath10' || regime.id === 'ath20' || config.cooldown || nasdaq2xPct >= regime.target2xPct - 1;
        // 하락장 확대(MDD) 시: 1순위 나스닥1배 → 2순위 TIGER 미국배당다우존스(SCHD) 순으로 2배 스위칭 (세금 0원)
        const need2xKRW = Math.max(0, (totalKRW * regime.target2xPct) / 100 - bucketMap.get('nasdaq2x')!.krw);
        const toSell: Position[] = [...isaCleanup];
        if (!keepBuffer && need2xKRW >= 100_000) {
          let rem = need2xKRW - isaCleanup.reduce((s, p) => s + p.valueKRW, 0) - data.cashKRW;
          for (const p of [...isa1xBuffer, ...isaSchdBuffer]) {
            if (rem <= 50_000) break;
            toSell.push(p);
            rem -= p.valueKRW;
          }
        }
        const sellSet = new Set(toSell);

        let buyAmount = data.cashKRW;
        for (const p of toSell) {
          const b = classifyPosition(p, acc);
          actions.push({
            kind: 'sell',
            code: p.code ?? p.key,
            name: p.name,
            amountKRW: p.valueKRW,
            quantity: p.quantity,
            note:
              b === 'tech1x'
                ? '하락/확대 구간 — ISA 1배 대기 자금 → 2배 스위칭 (1순위 · 세금 0원)'
                : b === 'dividend'
                  ? '하락/확대 구간 — ISA SCHD(배당다우존스) → 2배 스위칭 (2순위 · 세금 0원)'
                  : 'ISA 내부 교체 (손익통산 · 즉시 과세 없음)',
          });
          buyAmount += p.valueKRW;
        }
        for (const buf of [...isaSchdBuffer, ...isa1xBuffer]) {
          if (sellSet.has(buf)) continue;
          const isSchd = classifyPosition(buf, acc) === 'dividend';
          actions.push({
            kind: 'hold',
            code: buf.code ?? (isSchd ? '458730' : '133690'),
            name: `${buf.name} (${isSchd ? 'SCHD 완충' : '1배 대기 버퍼'})`,
            amountKRW: buf.valueKRW,
            note: config.cooldown ? '쿨다운 유지 중 — 새 고점 대비 MDD −10% 도달 시 2배 재투입' : isSchd ? 'SCHD 비중 보강 자산 유지 (하락장 0원 스위칭 실탄)' : '과열 축소 대기 자금 유지',
          });
        }
        if (buyAmount >= 50_000 && (toSell.length > 0 || (data.cashKRW >= 100_000 && !keepBuffer))) {
          actions.push({
            kind: 'buy',
            code: '418660',
            name: 'TIGER 미국나스닥100레버리지(합성)',
            amountKRW: buyAmount,
            note: 'ISA 집중 배치 (연 2,000만 정기입금 동일)',
          });
          status = 'action-now';
          statusLabel = '즉시 교체 가능';
        } else if (over2xKRW >= 500_000 && isa2xTotalKRW >= 500_000) {
          // 신고가 과열 축소: SCHD 부족분은 TIGER 미국배당다우존스(458730=SCHD) 우선, 나머지는 나스닥 1배(133690)
          const isaReduce = Math.min(over2xKRW, isa2xTotalKRW);
          const toSchd = Math.min(isaReduce, schdNeedForTargetKRW);
          const to1x = isaReduce - toSchd;
          if (toSchd >= 200_000) {
            actions.push({
              kind: 'rebalance',
              code: '458730',
              name: 'TIGER 미국배당다우존스 (SCHD)',
              amountKRW: toSchd,
              note: `${regime.label} 과열 축소 — SCHD 부족분 ISA 세금 0원 보강`,
            });
          }
          if (to1x >= 200_000) {
            actions.push({
              kind: 'rebalance',
              code: '133690',
              name: 'TIGER 미국나스닥100 (1배 대기)',
              amountKRW: to1x,
              note: `${regime.label} 과열 축소 — SCHD 충족 후 남은 2배 축소분 1배 대기`,
            });
          }
          if (toSchd >= 200_000 || to1x >= 200_000) {
            status = 'action-now';
            statusLabel = '과열 축소 구간';
          }
        }
      } else if (role === 'pension1') {
        ruleSummary = 'TIGER 미국테크TOP10 INDXX 100% · 매월 52만 정기 적립';
        taxBadge = '과세이연 · 세금 0원';
        const nonTop10 = data.positions.filter((p) => !isTop10Holding(p));
        let buyAmount = data.cashKRW;
        for (const p of nonTop10) {
          actions.push({
            kind: 'sell',
            code: p.code ?? p.key,
            name: p.name,
            amountKRW: p.valueKRW,
            quantity: p.quantity,
            note: '연금 내부 교체 (즉시 과세 0원)',
          });
          buyAmount += p.valueKRW;
        }
        if (buyAmount >= 50_000 && (nonTop10.length > 0 || data.cashKRW >= 100_000)) {
          actions.push({
            kind: 'buy',
            code: '381170',
            name: 'TIGER 미국테크TOP10 INDXX',
            amountKRW: buyAmount,
            note: '연금 내 2배 대체 고베타 엔진 100% 집중',
          });
          status = 'action-now';
          statusLabel = '즉시 교체 가능';
        }
      } else if (role === 'irp') {
        ruleSummary = '미국테크TOP10 70% + RISE TDF2050액티브 적격 30% (법정 안전자산)';
        taxBadge = '과세이연 · 안전자산 30%';
        const safetyKRW = data.positions.filter((p) => classifyPosition(p) === 'safety').reduce((s, p) => s + p.valueKRW, 0);
        const top10KRW = data.positions.filter((p) => isTop10Holding(p)).reduce((s, p) => s + p.valueKRW, 0);
        const others = data.positions.filter((p) => classifyPosition(p) !== 'safety' && !isTop10Holding(p));
        const safetyPct = accTotal > 0 ? (safetyKRW / accTotal) * 100 : 0;
        for (const p of others) {
          actions.push({
            kind: 'sell',
            code: p.code ?? p.key,
            name: p.name,
            amountKRW: p.valueKRW,
            quantity: p.quantity,
            note: 'TOP10 + TDF 70:30 구조로 통일',
          });
        }
        if (safetyPct < 29.5) {
          actions.push({
            kind: 'buy',
            code: '442570',
            name: 'RISE TDF2050액티브 적격',
            amountKRW: Math.max(0, accTotal * 0.3 - safetyKRW),
            note: `현재 안전자산 ${safetyPct.toFixed(1)}% — 법정 30% 이상 보충 필요`,
          });
          status = 'action-now';
          statusLabel = '안전자산 보충';
        } else if (others.length > 0 || data.cashKRW >= 100_000) {
          const addTop10 = Math.max(0, accTotal * 0.7 - top10KRW);
          if (addTop10 >= 50_000) {
            actions.push({
              kind: 'buy',
              code: '381170',
              name: 'TIGER 미국테크TOP10 INDXX',
              amountKRW: addTop10,
              note: 'IRP 70% 목표 비중 맞춤',
            });
          }
          status = 'action-now';
          statusLabel = '교체 권장';
        } else {
          actions.push({
            kind: 'hold',
            code: '381170 / 442570',
            name: `TOP10 ${(accTotal > 0 ? (top10KRW / accTotal) * 100 : 0).toFixed(1)}% · TDF ${safetyPct.toFixed(1)}%`,
            amountKRW: accTotal,
            note: '연 300만 입금 시 TOP10 210만 + TDF 90만 비율 유지',
          });
        }
      } else if (role === 'pension2') {
        ruleSummary = 'KODEX 미국나스닥100 유지 (또는 테크TOP10 통일)';
        taxBadge = '과세이연';
        actions.push({
          kind: 'hold',
          code: data.positions[0]?.code ?? '379810',
          name: data.positions[0]?.name ?? 'KODEX 미국나스닥100',
          amountKRW: accTotal,
          note: '소액 보조 계좌 · 기존 보유 유지',
        });
      } else if (role === 'general') {
        ruleSummary = 'SCHD 무매도 유지 (전체 25~30%) + 나머지 QLD · 배당/비정기 자금으로 리밸런싱';
        const schdPos = data.positions.filter((p) => classifyPosition(p, acc) === 'dividend');
        const schdKRW = schdPos.reduce((s, p) => s + p.valueKRW, 0);
        const totalSchdPctAll = pctOf(bucketMap.get('dividend')!.krw);
        const cleanupPos = data.positions.filter((p) => classifyPosition(p, acc) === 'cleanup');
        const qldPos = data.positions.filter((p) => classifyPosition(p, acc) === 'nasdaq2x');
        const qldKRW = qldPos.reduce((s, p) => s + p.valueKRW, 0);
        const totalSellGain = cleanupPos.reduce((s, p) => s + (p.valueKRW - p.costKRW), 0);
        sellGainKRW = totalSellGain;
        const usedThisYear = year <= config.taxFreeUsedYear;
        const deduction = usedThisYear ? 0 : config.annualTaxFreeGain;
        const taxableGain = Math.max(0, totalSellGain - deduction);
        estimatedTaxKRW = Math.round(taxableGain * 0.22);
        const nextTaxYear = config.taxFreeUsedYear + 1;
        taxBadge = usedThisYear ? `${nextTaxYear}.01 이후 권장 · 양도세 22%` : `공제 ${(config.annualTaxFreeGain / 10_000).toFixed(0)}만 적용 가능`;

        let toQld = data.cashKRW;
        for (const p of cleanupPos) {
          const gain = p.valueKRW - p.costKRW;
          actions.push({
            kind: 'sell',
            code: p.code ?? p.key,
            name: p.name,
            amountKRW: p.valueKRW,
            quantity: p.quantity,
            note:
              gain > 1_000_000 && usedThisYear
                ? `평가차익 +${Math.round(gain / 10_000).toLocaleString()}만 · ${nextTaxYear}년 1월 이후 매도로 250만 공제 신규 활용`
                : 'QLD 전환 대상',
          });
          toQld += p.valueKRW;
        }
        if (cleanupPos.length > 0 && toQld >= 50_000) {
          actions.push({
            kind: 'buy',
            code: 'QLD',
            name: '프로셰어즈 QQQ 2배 ETF (QLD)',
            amountKRW: toQld,
            note:
              estimatedTaxKRW > 0
                ? `전환 시 예상 양도세 약 ${Math.round(estimatedTaxKRW / 10_000).toLocaleString()}만 (익년 5월 납부 대비)`
                : '전환 매수',
          });
          status = usedThisYear ? 'action-scheduled' : 'action-now';
          statusLabel = usedThisYear ? `${nextTaxYear}.01 이후 전환` : '전환 실행 가능';
        } else if (generalOverflowReduceKRW >= 500_000 && qldKRW >= 500_000) {
          // 케이스 ⑤: ISA 2배 전량 축소 후에도 전체 2배가 목표 초과인 초강세장 → 종합 QLD → SCHD 초과분 축소
          const sellQld = Math.min(generalOverflowReduceKRW, qldKRW);
          actions.push({
            kind: 'rebalance',
            code: 'SCHD',
            name: 'QLD 일부 매도 → SCHD 전환',
            amountKRW: sellQld,
            note: `${regime.label} ISA 2배 한도 초과분 · 연 250만 공제 우선 활용 후 양도세 22% 감안 축소`,
          });
          status = 'action-now';
          statusLabel = '초과분 축소';
        } else if (mddSchdAllowedKRW >= 200_000) {
          // 안전벨트②: MDD -20/-30%에서 ISA 버퍼 소진 후 1회 분할캡(+3%p/+4%p) · SCHD 하한(15%) 이내만 QLD 전환
          actions.push({
            kind: 'rebalance',
            code: 'QLD',
            name: 'SCHD 일부 → QLD 1회 분할 전환 (안전벨트②)',
            amountKRW: mddSchdAllowedKRW,
            note: `${regime.label} 1회 한도 최대 ${mddSchdStepPct}%p · 종합 SCHD 하한 ${config.schdSeatbelt.minFloorPct}% 유지 · 추가 물타기 금지`,
          });
          status = 'action-now';
          statusLabel = '1회 분할 확대';
        }
        if (schdKRW > 0) {
          const schdHoldNote =
            mddSchdBlockedReason === 'mdd10'
              ? `안전벨트② 적용 — MDD −10%에서는 종합 SCHD 무매도 (ISA 대기분 · 신규입금만 2배 전환)`
              : mddSchdBlockedReason === 'used'
                ? `안전벨트② 적용 — 이번 ${regime.label} 구간 종합 SCHD 1회 전환 완료 (추가 물타기 차단)`
                : mddSchdBlockedReason === 'floor'
                  ? `안전벨트② 하한(${config.schdSeatbelt.minFloorPct}%) 도달 — 추가 SCHD 매도 차단 (마지막 방어선 보호)`
                  : totalSchdPctAll < 25
                    ? '목표 하한(25%) 미만 — 배당금 · 비정기 입금을 SCHD(또는 ISA 배당다우존스)에 우선 투입'
                    : '양도세 22% 방지 위해 무매도 유지 · 배당금/입금으로 자연 비중 조절';
          actions.push({
            kind: 'hold',
            code: 'SCHD',
            name: `슈왑 미국 배당주 ETF (배당 합산 ${totalSchdPctAll.toFixed(1)}%)`,
            amountKRW: schdKRW,
            note: schdHoldNote,
          });
        }
      } else {
        ruleSummary = '전략 외 계좌';
        taxBadge = '확인 필요';
        if (accTotal > 0) {
          actions.push({ kind: 'hold', code: acc, name: acc, amountKRW: accTotal, note: '전략 분류 외 자산' });
        }
      }

      return {
        account: acc,
        totalKRW: accTotal,
        weightPct: pctOf(accTotal),
        role,
        ruleSummary,
        status,
        statusLabel,
        taxBadge,
        estimatedTaxKRW,
        ...(sellGainKRW !== 0 ? { sellGainKRW } : {}),
        actions,
      };
    });

  // ── 연간 정기입금 진행률 (입금내역 시트 자동 연동) ──
  const sumDeposits = (
    match: (accName: string) => boolean,
    opts?: { onlyYear?: number; fromYear?: number; afterDate?: string; onlyPositive?: boolean },
  ) => {
    if (!deposits?.rows.length) return 0;
    const idxs = deposits.accounts.map((a, i) => (match(a) ? i : -1)).filter((i) => i >= 0);
    if (!idxs.length) return 0;
    let sum = 0;
    for (const r of deposits.rows) {
      const y = Number(r.date.slice(0, 4));
      if (opts?.onlyYear !== undefined && y !== opts.onlyYear) continue;
      if (opts?.fromYear !== undefined && y < opts.fromYear) continue;
      if (opts?.afterDate && r.date <= opts.afterDate) continue;
      for (const i of idxs) {
        const v = r.amounts[i] ?? 0;
        if (opts?.onlyPositive && v <= 0) continue;
        sum += v;
      }
    }
    return Math.max(0, sum);
  };

  // 연간 납입한도(ISA 2,000만 · 연금1 624만 · IRP 300만)는 출금으로 복원되지 않으므로 당해 양(+) 입금 합계 기준
  const isaYear = sumDeposits((a) => normalizeAccountRole(a) === 'isa', { onlyYear: year, onlyPositive: true });
  // 현재 ISA 사이클(isaStartYear · 해지 리셋일 이후) 누적 납입금만 집계해 3년 만기 재개설 후 1억 한도를 다시 추적
  const isaCum = sumDeposits((a) => normalizeAccountRole(a) === 'isa', {
    fromYear: config.isaStartYear,
    afterDate: config.isaStartDate,
    onlyPositive: true,
  });
  const pen1Year = sumDeposits((a) => normalizeAccountRole(a) === 'pension1', { onlyYear: year, onlyPositive: true });
  const irpYear = sumDeposits((a) => normalizeAccountRole(a) === 'irp', { onlyYear: year, onlyPositive: true });

  const mkTrack = (
    id: DepositTrack['id'],
    label: string,
    yearDepositedKRW: number,
    annualGoalKRW: number,
    ruleNote: string,
    extra?: { cumulativeKRW: number; cumulativeCapKRW: number },
  ): DepositTrack => ({
    id,
    label,
    yearDepositedKRW,
    annualGoalKRW,
    remainingKRW: Math.max(0, annualGoalKRW - yearDepositedKRW),
    progressPct: annualGoalKRW > 0 ? Math.min(100, (yearDepositedKRW / annualGoalKRW) * 100) : 0,
    ruleNote,
    ...extra,
  });

  const depositTracks: DepositTrack[] = [
    mkTrack('isa', 'ISA', isaYear, config.annualDeposits.isa, '전액 나스닥100레버리지(합성) 매수', {
      cumulativeKRW: isaCum,
      cumulativeCapKRW: config.isaCumulativeCap,
    }),
    mkTrack('pension1', '연금저축 1', pen1Year, config.annualDeposits.pension1, '매월 52만 · 전액 미국테크TOP10 적립'),
    mkTrack('irp', 'IRP', irpYear, config.annualDeposits.irp, 'TOP10 70% (210만) + TDF2050 30% (90만)'),
  ];

  // ── 상황별 동적 실행 체크리스트 (연도·월 · MDD/신고가 · 비율 · 계좌 · 정기입금 · 세제) ──
  const checklist: ChecklistItem[] = [];
  const pushItem = (raw: Omit<ChecklistItem, 'done'>) => {
    const done = raw.autoDone || doneSet.has(raw.id);
    checklist.push({ ...raw, done, urgency: done ? 'done' : raw.urgency });
  };
  const fmtMan = (krw: number) => `${Math.round(krw / 10_000).toLocaleString()}만`;
  const fmtNum = (n: number) => n.toLocaleString('ko-KR', { maximumFractionDigits: 2 });

  // 1) MDD / 신고가 트리거 액션
  const current2xKRW = bucketMap.get('nasdaq2x')!.krw;
  const target2xKRW = (totalKRW * regime.target2xPct) / 100;
  if (regime.id === 'mdd10' || regime.id === 'mdd20' || regime.id === 'mdd30') {
    const needKRW = Math.max(0, target2xKRW - current2xKRW);
    const isaUseKRW = Math.min(needKRW, isaAvailFor2xKRW);
    const actionableKRW = isaUseKRW + mddSchdAllowedKRW;
    const reachedTarget = nasdaq2xPct >= regime.target2xPct - 1.5;
    const seatbeltCapped = !reachedTarget && actionableKRW < 200_000 && mddSchdBlockedReason !== null;
    const autoDone = reachedTarget || seatbeltCapped;
    const routeParts = [
      isaUseKRW >= 200_000 ? `ISA 대기분 → 2배 +${fmtMan(isaUseKRW)} (세금 0원)` : '',
      mddSchdAllowedKRW >= 200_000
        ? `종합 SCHD→QLD 1회 분할 +${fmtMan(mddSchdAllowedKRW)} (한도 ${mddSchdStepPct}%p · 하한 ${config.schdSeatbelt.minFloorPct}%)`
        : '',
    ].filter(Boolean);
    const seatbeltDetail =
      mddSchdBlockedReason === 'mdd10'
        ? 'ISA 대기분 소진 완료 · 안전벨트②(MDD −10% 종합 SCHD 무매도) 적용 중 — 신규 입금 시에만 2배 보강'
        : mddSchdBlockedReason === 'used'
          ? `이번 ${regime.label} 구간 종합 SCHD 1회 분할 전환 완료 · 안전벨트②로 추가 물타기 차단`
          : mddSchdBlockedReason === 'floor'
            ? `종합 SCHD 최소 하한(${config.schdSeatbelt.minFloorPct}%) 도달 · 안전벨트②로 추가 매도 차단`
            : '';
    pushItem({
      id: `mdd:${Math.round(regime.ndxAth)}:${regime.id}`,
      urgency: 'now',
      category: 'mdd',
      badge: seatbeltCapped ? '안전벨트 잠금' : regime.label,
      title: `${regime.label} — 나스닥 2배 비중 ${regime.target2xPct}%로 확대`,
      detail: seatbeltCapped
        ? `${seatbeltDetail} (현재 2배 ${nasdaq2xPct.toFixed(1)}%)`
        : `${routeParts.join(' · ') || regime.actionText} · 현재 ${nasdaq2xPct.toFixed(1)}% → 목표 ${regime.target2xPct}%`,
      amountKRW: !autoDone && actionableKRW >= 100_000 ? actionableKRW : undefined,
      autoDone,
      ...(mddSchdAllowedKRW >= 200_000 && mddSchdSplitId ? { recordSchdSplitId: mddSchdSplitId } : {}),
    });
  } else if (regime.id === 'ath10' || regime.id === 'ath20') {
    const excessKRW = Math.max(0, current2xKRW - target2xKRW);
    const autoDone = nasdaq2xPct <= regime.target2xPct + 1.5;
    const isaExcess = Math.min(excessKRW, isa2xTotalKRW);
    const toSchd = Math.min(isaExcess, schdNeedForTargetKRW);
    const to1x = Math.max(0, isaExcess - toSchd);
    const routeHint = [
      toSchd >= 200_000 ? `ISA 배당다우존스(SCHD) +${fmtMan(toSchd)}` : '',
      to1x >= 200_000 ? `ISA 나스닥1배 +${fmtMan(to1x)}` : '',
      generalOverflowReduceKRW >= 500_000 ? `종합 QLD→SCHD +${fmtMan(generalOverflowReduceKRW)}` : '',
    ]
      .filter(Boolean)
      .join(' · ');
    pushItem({
      id: `ath:${Math.round(regime.breakoutBase)}:${regime.id}`,
      urgency: 'now',
      category: 'mdd',
      badge: regime.label,
      title: `${regime.label} — 나스닥 2배 비중 ${regime.target2xPct}%로 축소`,
      detail: `${routeHint || regime.actionText} · 체크 시 신고가 기준선 동기화 및 쿨다운 ON`,
      amountKRW: excessKRW >= 100_000 ? excessKRW : undefined,
      autoDone,
      syncBreakoutOnCheck: true,
    });
  } else if (regime.nextDown && Math.abs(regime.nextDown.pctAway) <= 2.5 && regime.deltaPct !== null) {
    pushItem({
      id: `mdd-watch:${Math.round(regime.ndxAth)}`,
      urgency: 'scheduled',
      category: 'mdd',
      badge: `임박 (${regime.nextDown.pctAway.toFixed(1)}%)`,
      title: `나스닥 종합 ${regime.nextDown.label} (${fmtNum(regime.nextDown.triggerPrice)}) 근접 — 확대 대기`,
      detail: `현재 역대 최고점 대비 ${regime.deltaPct.toFixed(2)}% · 도달 시 목표 2배 ${config.bands.mdd10}%로 확대 예정`,
      autoDone: false,
    });
  }

  // 2) 계좌별 교체 · 법정 안전자산 액션 (잔고 연동 자동 완료)
  const isaPlan = accountPlans.find((a) => a.role === 'isa');
  if (isaPlan) {
    const sells = isaPlan.actions.filter((x) => x.kind === 'sell');
    const sellAmt = sells.reduce((s, x) => s + x.amountKRW, 0);
    pushItem({
      id: 'account-isa-switch',
      urgency: 'now',
      category: 'account',
      badge: '즉시 · 세금 0원',
      title: 'ISA 계좌 교체 매매 (나스닥 2배 100%)',
      detail: sells.length
        ? `${sells.map((s) => s.name).join(', ')} 매도 → TIGER 미국나스닥100레버리지(합성) 매수`
        : 'ISA 나스닥100레버리지(합성) 100% 정렬 완료',
      amountKRW: sellAmt || undefined,
      autoDone: sells.length === 0,
    });
  }

  const pen1Plan = accountPlans.find((a) => a.role === 'pension1');
  if (pen1Plan) {
    const sells = pen1Plan.actions.filter((x) => x.kind === 'sell');
    const sellAmt = sells.reduce((s, x) => s + x.amountKRW, 0);
    pushItem({
      id: 'account-pen1-switch',
      urgency: 'now',
      category: 'account',
      badge: '즉시 · 세금 0원',
      title: '연금1 계좌 교체 매매 (미국테크TOP10 100%)',
      detail: sells.length
        ? `${sells.map((s) => s.name).join(', ')} 매도 → TIGER 미국테크TOP10 INDXX 매수`
        : '연금1 미국테크TOP10 100% 정렬 완료',
      amountKRW: sellAmt || undefined,
      autoDone: sells.length === 0,
    });
  }

  const irpPlan = accountPlans.find((a) => a.role === 'irp');
  if (irpPlan) {
    const irpNeeds = irpPlan.status !== 'aligned';
    const irpBuy = irpPlan.actions.find((x) => x.kind === 'buy');
    pushItem({
      id: 'account-irp-safety',
      urgency: 'now',
      category: 'ratio',
      badge: irpPlan.statusLabel,
      title: irpNeeds ? `IRP 리밸런싱 (${irpPlan.statusLabel})` : 'IRP TOP10 70% · TDF 30% 법정 비중 충족',
      detail: irpNeeds
        ? irpPlan.actions.map((x) => `${x.name} (${x.note})`).join(' · ')
        : irpPlan.actions[0]?.name ?? '안전자산 30% 규정 충족',
      amountKRW: irpBuy?.amountKRW,
      autoDone: !irpNeeds,
    });
  }

  const genPlan = accountPlans.find((a) => a.role === 'general');
  if (genPlan) {
    const sells = genPlan.actions.filter((x) => x.kind === 'sell');
    const sellAmt = sells.reduce((s, x) => s + x.amountKRW, 0);
    const waitingNextYear = year <= config.taxFreeUsedYear;
    pushItem({
      id: 'account-gen-qld',
      urgency: waitingNextYear ? 'scheduled' : 'now',
      category: 'account',
      badge: waitingNextYear ? `${config.taxFreeUsedYear + 1}.01 이후` : '지금 실행 · 공제 적용',
      title: sells.length ? `종합 ${sells.map((s) => s.code).join(' · ')} → QLD 전환` : '종합계좌 SCHD + QLD 전환 완료',
      detail: sells.length
        ? waitingNextYear
          ? `${config.taxFreeUsedYear}년 250만 공제 소진 → ${config.taxFreeUsedYear + 1}년 1월 이후 매도로 신규 공제 활용 (예상 양도세 약 ${fmtMan(genPlan.estimatedTaxKRW)})`
          : `${year}년 250만 공제 적용 가능 · 전환 시 예상 양도세 약 ${fmtMan(genPlan.estimatedTaxKRW)}`
        : '정리 대상 종목 없음 (SCHD 무매도 + QLD 구성 완료)',
      amountKRW: sellAmt || undefined,
      autoDone: sells.length === 0,
    });
  }

  // 3) 자산군 비율 괴리 체크 (MDD -20/-30% 확대 구간에서는 의도적 SCHD 축소이므로 하한 경고 생략)
  const schdKRW = bucketMap.get('dividend')!.krw;
  const schdPct = pctOf(schdKRW);
  const schdFloor = Math.min(25, effTargets.dividend);
  const inDeepMdd = regime.id === 'mdd20' || regime.id === 'mdd30';
  if (!inDeepMdd && schdPct > 0 && schdPct < schdFloor) {
    const needSchd = Math.max(0, (totalKRW * schdFloor) / 100 - schdKRW);
    pushItem({
      id: `ratio-schd-floor:${year}`,
      urgency: 'now',
      category: 'ratio',
      badge: '비중 하한',
      title: `SCHD 비중 ${schdPct.toFixed(1)}% (권장 하한 ${schdFloor.toFixed(0)}% 미만)`,
      detail: `배당금 및 비정기 자금을 종합계좌 SCHD에 우선 투입해 25~30% 완충력을 회복하세요 (+${fmtMan(needSchd)}).`,
      amountKRW: needSchd,
      autoDone: false,
    });
  }
  const cleanupKRW = bucketMap.get('cleanup')!.krw;
  const gap2xPct = nasdaq2xPct - regime.target2xPct;
  if (cleanupKRW < 1_000_000 && Math.abs(gap2xPct) >= 5 && regime.id === 'base') {
    const diffKRW = Math.abs(current2xKRW - target2xKRW);
    pushItem({
      id: `ratio-2x-drift:${year}-${String(month).padStart(2, '0')}`,
      urgency: 'now',
      category: 'ratio',
      badge: gap2xPct > 0 ? '2배 초과' : '2배 부족',
      title: `나스닥 2배 비중 ${nasdaq2xPct.toFixed(1)}% (목표 ${regime.target2xPct}% 대비 ${gap2xPct > 0 ? '+' : ''}${gap2xPct.toFixed(1)}%p)`,
      detail:
        gap2xPct > 0
          ? schdPct < effTargets.dividend
            ? `ISA 나스닥 2배 → TIGER 미국배당다우존스(SCHD) 전환(세금 0원) 또는 종합 배당금 SCHD 투입 (${fmtMan(diffKRW)})`
            : `ISA 나스닥 2배 → 나스닥 1배(133690) 축소(세금 0원) 또는 배당·신규입금 SCHD 투입 (${fmtMan(diffKRW)})`
          : `정기입금(ISA 2,000만) 및 ISA 대기 자금을 나스닥 2배에 우선 투입 (${fmtMan(diffKRW)})`,
      amountKRW: diffKRW,
      autoDone: false,
    });
  }

  // 4) 연간 정기입금 체크 (입금내역 시트 자동 연동 · 연도별 자동 리셋)
  for (const d of depositTracks) {
    if (d.annualGoalKRW <= 0) continue;
    const autoDone = d.remainingKRW < 100_000;
    const expectedYtd = d.id === 'pension1' ? (d.annualGoalKRW * month) / 12 : d.annualGoalKRW;
    const behind = d.id === 'pension1' ? d.yearDepositedKRW + 100_000 < expectedYtd : month <= 3 || month >= 11;
    pushItem({
      id: `deposit:${d.id}:${year}`,
      urgency: behind ? 'now' : 'scheduled',
      category: 'deposit',
      badge: autoDone ? '입금 완료' : `${year} 정기입금`,
      title: autoDone ? `${year}년 ${d.label} 정기입금 완료` : `${year}년 ${d.label} 정기입금 (잔여 ${fmtMan(d.remainingKRW)})`,
      detail: autoDone
        ? `누적 ${fmtMan(d.yearDepositedKRW)} / 목표 ${fmtMan(d.annualGoalKRW)} · ${d.ruleNote}`
        : `현재 ${fmtMan(d.yearDepositedKRW)} / 목표 ${fmtMan(d.annualGoalKRW)} · ${d.ruleNote}`,
      amountKRW: autoDone ? undefined : d.remainingKRW,
      autoDone,
    });
  }

  // 5) 연도 · 월 · ISA 누적한도 기반 세제/만기 체크
  const taxUsedThisYear = year <= config.taxFreeUsedYear;
  if (taxUsedThisYear) {
    pushItem({
      id: `tax-free:${year}`,
      urgency: 'done',
      category: 'tax',
      badge: '공제 소진',
      title: `${year}년 해외주식 양도세 250만 공제 소진 완료`,
      detail: `추가 차익 실현은 ${year + 1}년 1월 이후로 이월해 다음 연도 비과세 공제를 활용하세요.`,
      autoDone: true,
    });
  } else {
    const yearEnd = month >= 11;
    pushItem({
      id: `tax-free:${year}`,
      urgency: yearEnd ? 'now' : 'scheduled',
      category: 'tax',
      badge: yearEnd ? '연말 절세' : `${year}.12 예정`,
      title: `${year}년 해외주식 양도세 250만 공제 리밸런싱`,
      detail: '종합계좌 실현차익 250만 원(세금 0원) 한도 내 초과 비중 정리 · 취득단가 리셋 (12월 말 결제일 전 체결)',
      amountKRW: config.annualTaxFreeGain,
      autoDone: false,
    });
  }

  const isaMaturityYear = config.isaStartYear + 3;
  const isaCapReached = isaCum >= config.isaCumulativeCap;
  const isaMatured = year > isaMaturityYear || (year === isaMaturityYear && month >= 3);
  pushItem({
    id: `isa-reset:${config.isaStartYear}`,
    urgency: isaCapReached && isaMatured ? 'now' : 'scheduled',
    category: 'tax',
    badge: isaCapReached && isaMatured ? '한도 1억 도달' : isaMatured ? '만기 도래' : `${isaMaturityYear}.03 이후`,
    title: `ISA 3년 만기 한도 리셋 (누적 ${fmtMan(isaCum)} / ${fmtMan(config.isaCumulativeCap)})`,
    detail:
      '만기 해지 → 60일 이내 연금 3,000만 이체(연금1 정기입금 624만과 별도) → 새 ISA 재개설(계좌번호 변경) → 사진 업데이트 1회 확인·도미노 구 계좌 숨김·입금내역 출금/신규입금 기록 (출금 또는 새 ISA 계좌번호 감지 시 자동 리셋)',
    autoDone: false,
    resetIsaCycleOnCheck: true,
  });

  // 정렬: 지금 실행 → 예정/대기 → 완료됨
  const urgRank: Record<ChecklistUrgency, number> = { now: 0, scheduled: 1, done: 2 };
  const catRank: Record<ChecklistCategory, number> = { mdd: 0, account: 1, ratio: 2, deposit: 3, tax: 4 };
  checklist.sort((a, b) => urgRank[a.urgency] - urgRank[b.urgency] || catRank[a.category] - catRank[b.category]);

  return {
    totalKRW,
    effectiveExposurePct,
    targetExposurePct,
    regime,
    buckets,
    accountPlans,
    checklist,
    deposits: depositTracks,
    year,
    month,
    generalSchdQty,
    mddSchdSplitId,
    mddSchdAllowedKRW,
  };
}

/**
 * 계좌 잔고 · 입금내역이 업데이트되었을 때 수동 체크 없이도 완료된 체크리스트 항목과
 * 연관 상태(과열 축소 쿨다운 · ISA 다음 사이클 · 해당 연도 250만 공제 소진)를 자동 반영한다.
 */
export function reconcileStrategyState(
  cfg: StrategyConfig,
  ev: StrategyEvaluation,
  deposits?: DashboardData['deposits'],
): { config: StrategyConfig; changed: boolean } {
  let next = cfg;
  let changed = false;
  const doneSet = new Set(cfg.doneMilestones);

  // 1) 과열 축소(ath10/ath20) 또는 MDD 확대(mdd10/20/30)가 실제 계좌 비중으로 이미 충족되었으면 자동 체크 + 상태 동기화
  //    (단, 안전벨트 잠금으로만 대기 중인 MDD 항목은 새 ISA 현금 유입 시 다시 안내할 수 있도록 영구 고정하지 않음)
  for (const item of ev.checklist) {
    if (!item.autoDone || item.badge === '안전벨트 잠금') continue;
    if (item.category === 'mdd' && !doneSet.has(item.id)) {
      doneSet.add(item.id);
      changed = true;
      if (item.syncBreakoutOnCheck) {
        next = { ...next, ndxAth: ev.regime.ndxAth, breakoutBase: ev.regime.ndxAth, cooldown: true };
      }
    }
  }

  // 1-b) 안전벨트②: MDD -20/-30%에서 종합 SCHD 1회 분할 전환이 계좌 수량 감소(>=3%)로 감지되면 자동 잠금
  const splitId = ev.mddSchdSplitId;
  if (splitId && !doneSet.has(splitId) && ev.mddSchdAllowedKRW >= 200_000 && ev.generalSchdQty > 0) {
    const base = next.mddSchdBaseline;
    if (!base || base.key !== splitId) {
      next = { ...next, mddSchdBaseline: { key: splitId, schdQty: ev.generalSchdQty } };
      changed = true;
    } else if (ev.generalSchdQty <= base.schdQty * 0.97) {
      doneSet.add(splitId);
      const { mddSchdBaseline: _cleared, ...rest } = next;
      next = rest;
      changed = true;
    }
  } else if (next.mddSchdBaseline && (!splitId || doneSet.has(splitId))) {
    const { mddSchdBaseline: _cleared, ...rest } = next;
    next = rest;
    changed = true;
  }

  // 2) 종합계좌 고차익 정리 종목(TSLA 등, 차익 >= 250만) 보유 → 매도 완료 시 해당 연도 250만 공제 자동 완료 처리
  const genPlan = ev.accountPlans.find((a) => a.role === 'general');
  const hasHighGainSell = Boolean(
    genPlan &&
      (genPlan.estimatedTaxKRW > 0 || (genPlan.sellGainKRW ?? 0) >= next.annualTaxFreeGain) &&
      genPlan.actions.some((a) => a.kind === 'sell'),
  );
  if (hasHighGainSell && !next.hadGeneralGainCleanup) {
    next = { ...next, hadGeneralGainCleanup: true };
    changed = true;
  } else if (!hasHighGainSell && next.hadGeneralGainCleanup && genPlan && !genPlan.actions.some((a) => a.kind === 'sell')) {
    const updatedTaxYear = Math.max(next.taxFreeUsedYear, ev.year);
    doneSet.add(`tax-free:${ev.year}`);
    const { hadGeneralGainCleanup: _removed, ...rest } = next;
    next = { ...rest, taxFreeUsedYear: updatedTaxYear };
    changed = true;
  }

  // 3) 입금내역에 ISA 3년 만기 해지 출금(<= -3,000만, 만기 연도 이후)이 기록되면 ISA 리셋 자동 체크 + 새 사이클 시작
  const isaMaturityYear = next.isaStartYear + 3;
  if (deposits?.rows.length) {
    const isaIdxs = deposits.accounts.map((a, i) => (normalizeAccountRole(a) === 'isa' ? i : -1)).filter((i) => i >= 0);
    if (isaIdxs.length) {
      const resetRow = deposits.rows.find((r) => {
        const y = Number(r.date.slice(0, 4));
        if (y < isaMaturityYear) return false;
        if (next.isaStartDate && r.date <= next.isaStartDate) return false;
        const amt = isaIdxs.reduce((s, i) => s + (r.amounts[i] ?? 0), 0);
        return amt <= -30_000_000;
      });
      if (resetRow) {
        const resetYear = Number(resetRow.date.slice(0, 4));
        doneSet.add(`isa-reset:${next.isaStartYear}`);
        // 출금 이후 같은 해 또는 다음 해에 새 ISA 입금이 있으면 그 연도로, 없으면 출금 연도로 전진
        const nextPositive = deposits.rows.find((r) => {
          if (r.date <= resetRow.date) return false;
          return isaIdxs.reduce((s, i) => s + (r.amounts[i] ?? 0), 0) > 0;
        });
        const newStart = nextPositive ? Number(nextPositive.date.slice(0, 4)) : resetYear;
        if (newStart > next.isaStartYear) {
          next = { ...next, isaStartYear: newStart, isaStartDate: resetRow.date };
          changed = true;
        }
      }
    }
  }

  if (!changed) return { config: cfg, changed: false };
  return { config: normalizeStrategyConfig({ ...next, doneMilestones: [...doneSet] }), changed: true };
}

/**
 * 사진 업데이트로 ISA 계좌번호가 인식/적용되었을 때 처리한다.
 *  - 처음 인식된 번호는 `isaAccountNumber`에 기록만 한다.
 *  - 만기 도래(isaStartYear + 3 이상) 상태에서 기존 ISA 계좌번호와 다른 새 번호가 적용되면
 *    `isa-reset:{isaStartYear}`를 자동 완료하고 새 3년·1억 사이클로 자동 전진한다.
 */
export function applyIsaAccountNumber(
  cfg: StrategyConfig,
  newAccountNumber: string,
  asOf: string,
  prevKnownIsaNumber?: string | null,
): { config: StrategyConfig; changed: boolean; isaResetTriggered: boolean; prevNumber: string | null } {
  const cleanNew = newAccountNumber.trim();
  if (!cleanNew) return { config: cfg, changed: false, isaResetTriggered: false, prevNumber: null };

  const prevNumber = (cfg.isaAccountNumber ?? prevKnownIsaNumber ?? '').trim() || null;
  const date = /^\d{4}-\d{2}-\d{2}/.test(asOf) ? asOf.slice(0, 10) : new Date().toISOString().slice(0, 10);
  const year = Number(date.slice(0, 4));
  const matured = Number.isFinite(year) && year >= cfg.isaStartYear + 3;

  if (prevNumber && prevNumber !== cleanNew && matured) {
    const doneSet = new Set(cfg.doneMilestones);
    doneSet.add(`isa-reset:${cfg.isaStartYear}`);
    return {
      config: normalizeStrategyConfig({
        ...cfg,
        isaStartYear: year,
        isaStartDate: date,
        isaAccountNumber: cleanNew,
        doneMilestones: [...doneSet],
      }),
      changed: true,
      isaResetTriggered: true,
      prevNumber,
    };
  }

  if (cfg.isaAccountNumber === cleanNew) {
    return { config: cfg, changed: false, isaResetTriggered: false, prevNumber };
  }

  return {
    config: normalizeStrategyConfig({ ...cfg, isaAccountNumber: cleanNew }),
    changed: true,
    isaResetTriggered: false,
    prevNumber,
  };
}
