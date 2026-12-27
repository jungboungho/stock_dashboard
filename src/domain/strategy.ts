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
  /** ISA 누적 납입 한도 (원, 기본 1억) */
  isaCumulativeCap: number;
  /** 해외주식 양도소득세 연간 기본공제 (원, 기본 250만) */
  annualTaxFreeGain: number;
  /** 양도세 비과세 250만 공제를 이미 소진한 연도 (예: 2026) */
  taxFreeUsedYear: number;
  /** 사용자가 수동 체크한 마일스톤 ID 목록 */
  doneMilestones: string[];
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
  const ad = (r.annualDeposits ?? {}) as Record<string, unknown>;
  const base2x = numOr(b.base, numOr(t.nasdaq2x, d.bands.base, 0, 100), 0, 100);
  // 예전 IDX:NDX 기준 기본값(25000 / 28000)으로 저장돼 있던 설정은 IDX:COMP 사상 최고치(27,722.75)로 자동 전환
  const rawAth = numOr(r.ndxAth, d.ndxAth, 100, 1_000_000);
  const migratedAth = r.benchmark !== 'IDX:COMP' && (rawAth === 25_000 || rawAth === 28_000) ? d.ndxAth : rawAth;
  const athDate = typeof r.athDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.athDate) ? r.athDate : migratedAth === d.ndxAth ? d.athDate : null;
  const rawBreakout = numOr(r.breakoutBase, migratedAth, 100, 1_000_000);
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
    benchmark: 'IDX:COMP',
    ndxAth: migratedAth,
    athDate,
    breakoutBase,
    ndxCurrent: r.ndxCurrent == null || r.ndxCurrent === '' ? null : numOr(r.ndxCurrent, 0, 1, 1_000_000) || null,
    cooldown: Boolean(r.cooldown),
    annualDeposits: {
      isa: numOr(ad.isa, d.annualDeposits.isa, 0, 1_000_000_000),
      pension1: numOr(ad.pension1, d.annualDeposits.pension1, 0, 1_000_000_000),
      irp: numOr(ad.irp, d.annualDeposits.irp, 0, 1_000_000_000),
    },
    isaStartYear: Math.round(numOr(r.isaStartYear, d.isaStartYear, 2016, 2040)),
    isaCumulativeCap: numOr(r.isaCumulativeCap, d.isaCumulativeCap, 1_000_000, 1_000_000_000),
    annualTaxFreeGain: numOr(r.annualTaxFreeGain, d.annualTaxFreeGain, 0, 100_000_000),
    taxFreeUsedYear: Math.round(numOr(r.taxFreeUsedYear, d.taxFreeUsedYear, 2020, 2040)),
    doneMilestones: Array.isArray(r.doneMilestones) ? r.doneMilestones.filter((x): x is string => typeof x === 'string') : [],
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
const CODE_TECH1X = new Set(['381170', '379810', '133690', 'QQQM', 'QQQ']);
const CODE_SAFETY = new Set(['442570']);

export function classifyPosition(p: Pick<Position, 'code' | 'name' | 'accountId'>): Exclude<StrategyBucketId, 'cash'> {
  const code = (p.code ?? '').trim().toUpperCase();
  const name = (p.name ?? '').trim();
  if (CODE_2X.has(code) || /나스닥.*(2배|레버리지)|QQQ\s*2배|\bQLD\b/i.test(name)) return 'nasdaq2x';
  if (CODE_SCHD.has(code) || /슈왑\s*미국\s*배당|Schwab\s+US\s+Dividend/i.test(name)) return 'dividend';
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
    if (c.val > nextAth + 1e-6) {
      nextAth = Math.round(c.val * 100) / 100;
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
  // 현재가가 기록된 최고점을 넘었으면 평가 시점에도 즉시 최신 고점으로 반영
  const ath = ndxCurrent && ndxCurrent > cfg.ndxAth ? Math.round(ndxCurrent * 100) / 100 : cfg.ndxAth;
  const breakoutBase = Math.min(cfg.breakoutBase || ath, ath);
  const deltaPct = ndxCurrent && ath > 0 ? Math.round((ndxCurrent / ath - 1) * 1e8) / 1e6 : null;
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
    { id: 'ath20', label: '신고가 +20% 돌파', triggerPct: 20, basePrice: breakoutBase, target2xPct: cfg.bands.ath20, action: '과열 구간 2배 축소 → ISA 내부 1배 나스닥100 또는 SCHD' },
    { id: 'ath10', label: '신고가 +10% 돌파', triggerPct: 10, basePrice: breakoutBase, target2xPct: cfg.bands.ath10, action: '하락장 증액분 회수 · 축소 후 새 고점 대비 -10%까지 쿨다운' },
    { id: 'base', label: '평시 (고점 ~ -9.9%)', triggerPct: 0, basePrice: ath, target2xPct: cfg.bands.base, action: '-5% 노이즈 무시 · 유지 (배당·신규입금으로만 부족 비중 보정)' },
    { id: 'mdd10', label: 'MDD -10% 도달', triggerPct: -10, basePrice: ath, target2xPct: cfg.bands.mdd10, action: 'ISA 내부 대기 1배 → 2배 스위칭 우선 (부족 시 종합 활용)' },
    { id: 'mdd20', label: 'MDD -20% 도달', triggerPct: -20, basePrice: ath, target2xPct: cfg.bands.mdd20, action: '종합 SCHD/배당·여력 자금 → QLD 확대' },
    { id: 'mdd30', label: 'MDD -30% (상한선)', triggerPct: -30, basePrice: ath, target2xPct: cfg.bands.mdd30, action: '최대 상한선(Hard Cap) 도달 · 추가 레버리지 증액 금지' },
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
  actions: AccountActionItem[];
}

export interface PriorityAction {
  priority: 'now' | 'scheduled' | 'monitor';
  badge: string;
  title: string;
  detail: string;
  amountKRW?: number;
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

export interface MilestoneItem {
  id: string;
  title: string;
  detail: string;
  timing: string;
  autoDone: boolean;
  done: boolean;
  manual: boolean;
}

export interface StrategyEvaluation {
  totalKRW: number;
  effectiveExposurePct: number;
  targetExposurePct: number;
  regime: RegimeEvaluation;
  buckets: BucketStatus[];
  accountPlans: AccountPlaybook[];
  priorities: PriorityAction[];
  deposits: DepositTrack[];
  milestones: MilestoneItem[];
  year: number;
}

const BUCKET_META: Record<StrategyBucketId, string> = {
  nasdaq2x: '나스닥 2배 레버리지',
  dividend: '배당주 (SCHD)',
  tech1x: '미국테크TOP10 · 1배',
  safety: '법정 안전자산 (TDF)',
  cleanup: '교체 · 정리 대상',
  cash: '현금 (대기)',
};

function normalizeAccountRole(name: string): 'isa' | 'pension1' | 'irp' | 'pension2' | 'general' | 'other' {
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
    const bId = classifyPosition(p);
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

  // 현재 구간(MDD/신고가)을 반영한 실효 목표 비중
  const delta2x = regime.target2xPct - config.targets.nasdaq2x;
  const effTargets: Record<StrategyBucketId, number> = {
    nasdaq2x: regime.target2xPct,
    dividend: Math.max(0, Math.round((config.targets.dividend - delta2x) * 10) / 10),
    tech1x: config.targets.tech1x,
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
      let ruleSummary = '';

      if (role === 'isa') {
        ruleSummary = 'TIGER 미국나스닥100레버리지(합성) 100% · MDD/신고가 동적 스위칭 본진';
        taxBadge = '비과세 · 9.9% 분리과세';
        const non2x = data.positions.filter((p) => classifyPosition(p) !== 'nasdaq2x');
        let buyAmount = data.cashKRW;
        for (const p of non2x) {
          actions.push({
            kind: 'sell',
            code: p.code ?? p.key,
            name: p.name,
            amountKRW: p.valueKRW,
            quantity: p.quantity,
            note: 'ISA 내부 교체 (손익통산 · 즉시 과세 없음)',
          });
          buyAmount += p.valueKRW;
        }
        if (buyAmount >= 50_000 && (non2x.length > 0 || data.cashKRW >= 100_000)) {
          actions.push({
            kind: 'buy',
            code: '418660',
            name: 'TIGER 미국나스닥100레버리지(합성)',
            amountKRW: buyAmount,
            note: 'ISA 100% 집중 배치 (연 2,000만 정기입금 동일)',
          });
          status = 'action-now';
          statusLabel = '즉시 교체 가능';
        } else if (regime.id === 'ath10' || regime.id === 'ath20') {
          const reduceKRW = Math.max(0, bucketMap.get('nasdaq2x')!.krw - (totalKRW * regime.target2xPct) / 100);
          if (reduceKRW >= 500_000) {
            actions.push({
              kind: 'rebalance',
              code: '133690',
              name: 'TIGER 미국나스닥100 (1배 대기)',
              amountKRW: Math.min(reduceKRW, accTotal),
              note: `${regime.label} 과열 축소 — ISA 내부에서 2배 → 1배 전환`,
            });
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
        const schdPos = data.positions.filter((p) => classifyPosition(p) === 'dividend');
        const schdKRW = schdPos.reduce((s, p) => s + p.valueKRW, 0);
        const schdPctAll = pctOf(schdKRW);
        const cleanupPos = data.positions.filter((p) => classifyPosition(p) === 'cleanup');
        const totalSellGain = cleanupPos.reduce((s, p) => s + (p.valueKRW - p.costKRW), 0);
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
        }
        if (schdKRW > 0) {
          actions.push({
            kind: 'hold',
            code: 'SCHD',
            name: `슈왑 미국 배당주 ETF (전체 ${schdPctAll.toFixed(1)}%)`,
            amountKRW: schdKRW,
            note:
              schdPctAll < 25
                ? '목표 하한(25%) 미만 — 배당금 · 비정기 입금을 SCHD에 우선 투입'
                : '양도세 22% 방지 위해 무매도 유지 · 배당금/입금으로 자연 비중 조절',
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
        actions,
      };
    });

  // ── 지금 해야 할 우선 액션 Top 리스트 ──
  const priorities: PriorityAction[] = [];
  const immediateAccs = accountPlans.filter((a) => a.status === 'action-now');
  for (const a of immediateAccs) {
    const sells = a.actions.filter((x) => x.kind === 'sell');
    const buys = a.actions.filter((x) => x.kind === 'buy' || x.kind === 'rebalance');
    const sellAmt = sells.reduce((s, x) => s + x.amountKRW, 0);
    priorities.push({
      priority: 'now',
      badge: '즉시 실행',
      title: `${a.account} 계좌 ${sells.length ? '교체 매매' : '리밸런싱'} (${a.taxBadge})`,
      detail: sells.length
        ? `${sells.map((s) => s.name).join(', ')} 매도 → ${buys.map((b) => b.name).join(', ')} 매수`
        : buys.map((b) => `${b.name} (${b.note})`).join(' · '),
      amountKRW: sellAmt || buys[0]?.amountKRW,
    });
  }
  const scheduledAccs = accountPlans.filter((a) => a.status === 'action-scheduled');
  for (const a of scheduledAccs) {
    const sells = a.actions.filter((x) => x.kind === 'sell');
    const sellAmt = sells.reduce((s, x) => s + x.amountKRW, 0);
    priorities.push({
      priority: 'scheduled',
      badge: a.statusLabel,
      title: `${a.account} ${sells.map((s) => s.code).join(' · ')} → QLD 전환`,
      detail: `${config.taxFreeUsedYear}년 250만 공제 소진 상태 · ${config.taxFreeUsedYear + 1}년 1월 이후 매도 시 신규 공제 적용 (예상 양도세 약 ${Math.round(a.estimatedTaxKRW / 10_000).toLocaleString()}만)`,
      amountKRW: sellAmt,
    });
  }
  if (regime.id !== 'base') {
    priorities.push({
      priority: regime.id === 'mdd10' || regime.id === 'mdd20' || regime.id === 'mdd30' ? 'now' : 'monitor',
      badge: regime.label,
      title: `나스닥 2배 목표 비중 ${regime.target2xPct}% 구간 진입`,
      detail: regime.actionText,
    });
  }
  const schdPct = pctOf(bucketMap.get('dividend')!.krw);
  if (schdPct > 0 && schdPct < 25) {
    priorities.push({
      priority: 'monitor',
      badge: '비중 하한',
      title: `SCHD 비중 ${schdPct.toFixed(1)}% (권장 하한 25% 미만)`,
      detail: '배당금 및 비정기 여력 자금을 종합계좌 SCHD에 투입해 리밸런싱 완충력을 유지하세요.',
    });
  }
  if (!priorities.length) {
    priorities.push({
      priority: 'monitor',
      badge: '유지',
      title: '현재 모든 계좌가 목표 전략에 맞게 정렬되어 있습니다',
      detail: '정기입금(ISA 2,000만 · 연금1 월 52만 · IRP 300만)과 MDD/신고가 트리거 구간만 주기적으로 점검하세요.',
    });
  }

  // ── 연간 정기입금 진행률 (입금내역 시트 자동 연동) ──
  const sumDeposits = (match: (accName: string) => boolean, onlyYear?: number) => {
    if (!deposits?.rows.length) return 0;
    const idxs = deposits.accounts.map((a, i) => (match(a) ? i : -1)).filter((i) => i >= 0);
    if (!idxs.length) return 0;
    let sum = 0;
    for (const r of deposits.rows) {
      if (onlyYear !== undefined && Number(r.date.slice(0, 4)) !== onlyYear) continue;
      for (const i of idxs) sum += r.amounts[i] ?? 0;
    }
    return Math.max(0, sum);
  };

  const isaYear = sumDeposits((a) => normalizeAccountRole(a) === 'isa', year);
  const isaCum = sumDeposits((a) => normalizeAccountRole(a) === 'isa');
  const pen1Year = sumDeposits((a) => normalizeAccountRole(a) === 'pension1', year);
  const irpYear = sumDeposits((a) => normalizeAccountRole(a) === 'irp', year);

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

  // ── 절세 · 운영 마일스톤 체크리스트 ──
  const isaDone = accountPlans.find((a) => a.role === 'isa')?.status === 'aligned';
  const pen1Done = accountPlans.find((a) => a.role === 'pension1')?.status === 'aligned';
  const genCleanupDone = !accountPlans.find((a) => a.role === 'general')?.actions.some((x) => x.kind === 'sell');
  const doneSet = new Set(config.doneMilestones);
  const isaMaturityYear = config.isaStartYear + 3;

  const milestones: MilestoneItem[] = [
    {
      id: 'switch-isa-pen1',
      title: 'ISA · 연금1 세금 0원 교체 완료',
      detail: 'ISA(커버드콜·S&P500 → 나스닥2배 100%) 및 연금1(배당·S&P500 → 테크TOP10 100%)',
      timing: '즉시 가능',
      autoDone: Boolean(isaDone && pen1Done),
      done: Boolean(isaDone && pen1Done) || doneSet.has('switch-isa-pen1'),
      manual: !(isaDone && pen1Done),
    },
    {
      id: 'switch-general-qld',
      title: '종합계좌 TSLA · TLT → QLD 전환',
      detail: `${config.taxFreeUsedYear + 1}년 1월 이후 매도로 연 250만 양도세 기본공제 신규 적용`,
      timing: `${config.taxFreeUsedYear + 1}.01 이후`,
      autoDone: genCleanupDone,
      done: genCleanupDone || doneSet.has('switch-general-qld'),
      manual: !genCleanupDone,
    },
    {
      id: `tax-free-${year + 1}`,
      title: `${year + 1}년 연말 양도세 250만 공제 리밸런싱`,
      detail: '종합계좌 실현차익 250만 원 한도 내 초과 비중 정리 · 취득단가 리셋',
      timing: `${year + 1}.12`,
      autoDone: false,
      done: doneSet.has(`tax-free-${year + 1}`),
      manual: true,
    },
    {
      id: 'isa-reset-cycle',
      title: `ISA 3년 만기 한도 리셋 (${isaMaturityYear}.03 이후 · 누적 1억 도달 시)`,
      detail: '만기 해지 → 연금저축 3,000만 이체(추가 세액공제 300만) → 새 ISA 재개설(1억 한도 리셋)',
      timing: `${isaMaturityYear}~${isaMaturityYear + 1}`,
      autoDone: false,
      done: doneSet.has('isa-reset-cycle'),
      manual: true,
    },
  ];

  return {
    totalKRW,
    effectiveExposurePct,
    targetExposurePct,
    regime,
    buckets,
    accountPlans,
    priorities,
    deposits: depositTracks,
    milestones,
    year,
  };
}
