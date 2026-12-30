import { describe, expect, it } from 'vitest';
import {
  applyIsaAccountNumber,
  classifyPosition,
  defaultStrategyConfig,
  evaluateRegime,
  evaluateStrategy,
  normalizeStrategyConfig,
  reconcileStrategyState,
  strategyFromText,
  strategyToText,
  syncHighWatermark,
} from '../src/domain/strategy';
import type { Position } from '../src/data/model';

const pos = (accountId: string, code: string, name: string, valueKRW: number, costKRW = valueKRW): Position => ({
  key: code,
  code,
  name,
  accountId,
  currency: /^[A-Z]+$/.test(code) ? 'USD' : 'KRW',
  quantity: 10,
  avgPrice: 100,
  price: 100,
  costKRW,
  valueKRW,
  attrs: {},
});

describe('전략 설정 및 종목 분류', () => {
  it('기본 설정 직렬화/역직렬화가 왕복 일치한다', () => {
    const cfg = defaultStrategyConfig();
    cfg.ndxAth = 29_123;
    cfg.bands.mdd10 = 52;
    cfg.cooldown = true;
    const restored = strategyFromText(strategyToText(cfg));
    expect(restored).toEqual(cfg);
    expect(normalizeStrategyConfig(null)).toEqual(defaultStrategyConfig());
  });

  it('실제 보유 종목 코드를 전략 자산군으로 정확히 분류한다', () => {
    expect(classifyPosition({ code: '418660', name: 'TIGER 미국나스닥100레버리지(합성)' })).toBe('nasdaq2x');
    expect(classifyPosition({ code: 'QLD', name: '프로셰어즈 QQQ 2배 ETF' })).toBe('nasdaq2x');
    expect(classifyPosition({ code: 'SCHD', name: '슈왑 미국 배당주 ETF' })).toBe('dividend');
    expect(classifyPosition({ code: '381170', name: 'TIGER 미국테크TOP10 INDXX' })).toBe('tech1x');
    expect(classifyPosition({ code: '379810', name: 'KODEX 미국나스닥100' })).toBe('tech1x');
    expect(classifyPosition({ code: '442570', name: 'RISE TDF2050액티브 적격' })).toBe('safety');
    expect(classifyPosition({ code: 'TSLA', name: '테슬라' })).toBe('cleanup');
    expect(classifyPosition({ code: '441640', name: 'KODEX 미국배당커버드콜액티브' })).toBe('cleanup');
    expect(classifyPosition({ code: '360750', name: 'TIGER 미국S&P500' })).toBe('cleanup');
    // TIGER 미국배당다우존스(458730): 연금계좌는 TOP10 교체 대상(cleanup), ISA에서는 SCHD(dividend)로 판단
    expect(classifyPosition({ code: '458730', name: 'TIGER 미국배당다우존스', accountId: '연금1' })).toBe('cleanup');
    expect(classifyPosition({ code: '458730', name: 'TIGER 미국배당다우존스', accountId: 'ISA' })).toBe('dividend');
    expect(classifyPosition({ code: 'TLT', name: '아이셰어즈 20+년 미국 국채 ETF' })).toBe('cleanup');
  });
  it('예전 NDX 기본값(25000/28000)은 나스닥 종합 사상 최고치(27,722.75)로 자동 전환된다', () => {
    const oldSaved = normalizeStrategyConfig({ ndxAth: 25_000 });
    expect(oldSaved.benchmark).toBe('IDX:COMP');
    expect(oldSaved.ndxAth).toBe(27_722.75);
  });
});

describe('나스닥 종합 MDD · 신고가 동적 밴드 판정', () => {
  const cfg = defaultStrategyConfig();
  cfg.ndxAth = 20_000;

  it('전고점 대비 -5%는 노이즈로 평시(45%)를 유지한다', () => {
    const r = evaluateRegime(cfg, 19_000);
    expect(r.id).toBe('base');
    expect(r.target2xPct).toBe(45);
    expect(r.nextDown?.label).toBe('MDD -10%');
    expect(r.nextUp?.label).toBe('신고가 +10%');
  });

  it('MDD -10% / -20% / -30% 단계별로 2배 목표 비중이 50/55/60%로 확대된다', () => {
    expect(evaluateRegime(cfg, 18_000)).toMatchObject({ id: 'mdd10', target2xPct: 50 });
    expect(evaluateRegime(cfg, 16_000)).toMatchObject({ id: 'mdd20', target2xPct: 55 });
    expect(evaluateRegime(cfg, 13_500)).toMatchObject({ id: 'mdd30', target2xPct: 60 });
  });

  it('신고가 +10% / +20% 돌파 시 2배 목표 비중이 40/35%로 축소된다', () => {
    const c = { ...cfg, ndxAth: 20_000, breakoutBase: 20_000 };
    expect(evaluateRegime(c, 22_100)).toMatchObject({ id: 'ath10', target2xPct: 40, ndxAth: 22_100 });
    expect(evaluateRegime(c, 24_200)).toMatchObject({ id: 'ath20', target2xPct: 35, ndxAth: 24_200 });
  });

  it('신고점 달성 시 syncHighWatermark가 역대 최고점을 자동 갱신하고, 새 고점 대비 MDD -10%에서 쿨다운을 해제한다', () => {
    const base = { ...defaultStrategyConfig(), ndxAth: 27_722.75, breakoutBase: 27_722.75, cooldown: true };
    // 1) 신고점 31,000 돌파 → 역대 최고점은 31,000으로 자동 상향, breakoutBase는 27,722.75 유지해 +10% 돌파 감지
    const up = syncHighWatermark(base, { price: 31_000, date: '2027-06-15' });
    expect(up.athUpdated).toBe(true);
    expect(up.config.ndxAth).toBe(31_000);
    expect(up.config.athDate).toBe('2027-06-15');
    expect(up.config.breakoutBase).toBe(27_722.75);
    expect(evaluateRegime(up.config, 31_000)).toMatchObject({ id: 'ath10', target2xPct: 40 });

    // 2) 새 최고점 31,000 대비 -10% (27,900) 하락 → MDD -10% 진입 + 쿨다운 자동 해제 + breakoutBase 동기화
    const down = syncHighWatermark(up.config, { price: 27_900, date: '2027-08-01' });
    expect(down.config.ndxAth).toBe(31_000);
    expect(down.config.cooldown).toBe(false);
    expect(down.config.breakoutBase).toBe(31_000);
    expect(evaluateRegime(down.config, 27_900)).toMatchObject({ id: 'mdd10', target2xPct: 50 });
  });
});

describe('계좌별 실행 액션 및 정기입금 평가 (evaluateStrategy)', () => {
  it('현재 5개 계좌 상태에서 ISA·연금1 즉시 교체와 종합 2027.01 전환을 정확히 계산한다', () => {
    const positions: Position[] = [
      pos('ISA', '418660', 'TIGER 미국나스닥100레버리지(합성)', 35_492_600),
      pos('ISA', '441640', 'KODEX 미국배당커버드콜액티브', 22_145_440),
      pos('ISA', '360750', 'TIGER 미국S&P500', 11_343_500),
      pos('연금1', '458730', 'TIGER 미국배당다우존스', 23_741_940),
      pos('연금1', '441640', 'KODEX 미국배당커버드콜액티브', 17_959_135),
      pos('연금1', '360750', 'TIGER 미국S&P500', 18_473_000),
      pos('연금1', '381170', 'TIGER 미국테크TOP10 INDXX', 13_943_160),
      pos('IRP', '381170', 'TIGER 미국테크TOP10 INDXX', 21_704_760),
      pos('IRP', '442570', 'RISE TDF2050액티브 적격', 10_058_750),
      pos('연금2', '379810', 'KODEX 미국나스닥100', 3_376_365),
      pos('종합', 'SCHD', '슈왑 미국 배당주 ETF', 127_651_064, 109_471_535),
      pos('종합', 'TSLA', '테슬라', 57_546_937, 22_876_724),
      pos('종합', 'QLD', '프로셰어즈 QQQ 2배 ETF', 17_489_157, 15_963_257),
      pos('종합', 'TLT', '아이셰어즈 20+년 미국 국채 ETF', 9_575_503, 9_610_255),
    ];
    const deposits = {
      accounts: ['종합', 'ISA', '연금1', 'IRP'],
      rows: [
        { date: '2024-03-01', amounts: [0, 20_000_000, 0, 0] },
        { date: '2025-01-10', amounts: [0, 20_000_000, 0, 3_000_000] },
        { date: '2026-01-15', amounts: [0, 20_000_000, 6_240_000, 3_000_000] },
      ],
    };

    const ev = evaluateStrategy({
      positions,
      cashByAccount: { ISA: 15_854, 연금1: 5_203, 종합: 78_249 },
      accountNames: { ISA: 'ISA', 연금1: '연금1', IRP: 'IRP', 연금2: '연금2', 종합: '종합' },
      deposits,
      asOf: '2026-12-27',
      config: defaultStrategyConfig(),
      liveNdxPrice: 25_000,
    });

    const isa = ev.accountPlans.find((a) => a.account === 'ISA')!;
    expect(isa.status).toBe('action-now');
    expect(isa.actions.filter((x) => x.kind === 'sell')).toHaveLength(2);
    expect(isa.actions.find((x) => x.kind === 'buy')?.code).toBe('418660');

    const pen1 = ev.accountPlans.find((a) => a.account === '연금1')!;
    expect(pen1.status).toBe('action-now');
    expect(pen1.actions.filter((x) => x.kind === 'sell')).toHaveLength(3);
    expect(pen1.actions.find((x) => x.kind === 'buy')?.code).toBe('381170');

    const irp = ev.accountPlans.find((a) => a.account === 'IRP')!;
    expect(irp.status).toBe('aligned');

    const gen = ev.accountPlans.find((a) => a.account === '종합')!;
    expect(gen.status).toBe('action-scheduled');
    expect(gen.estimatedTaxKRW).toBeGreaterThan(7_000_000); // 2026년 250만 공제 소진 반영

    const isaDep = ev.deposits.find((d) => d.id === 'isa')!;
    expect(isaDep.yearDepositedKRW).toBe(20_000_000);
    expect(isaDep.cumulativeKRW).toBe(60_000_000);

    // 2026년: ISA·연금1은 즉시 실행, 종합 TSLA·TLT는 2027.01 예정, 2026년 정기입금·IRP는 자동 완료
    expect(ev.checklist.find((c) => c.id === 'account-isa-switch')).toMatchObject({ urgency: 'now', done: false });
    expect(ev.checklist.find((c) => c.id === 'account-pen1-switch')).toMatchObject({ urgency: 'now', done: false });
    expect(ev.checklist.find((c) => c.id === 'account-gen-qld')).toMatchObject({ urgency: 'scheduled', done: false });
    expect(ev.checklist.find((c) => c.id === 'account-irp-safety')).toMatchObject({ autoDone: true, done: true });
    expect(ev.checklist.find((c) => c.id === 'deposit:isa:2026')).toMatchObject({ autoDone: true, done: true });

    // 2027년 1월 + MDD -10% 도달 시: 종합 QLD 전환 + 2027년 정기입금 + MDD -10% 확대가 모두 '지금 실행'으로 자동 승격
    const ev2027 = evaluateStrategy({
      positions,
      cashByAccount: { ISA: 15_854, 연금1: 5_203, 종합: 78_249 },
      accountNames: { ISA: 'ISA', 연금1: '연금1', IRP: 'IRP', 연금2: '연금2', 종합: '종합' },
      deposits,
      asOf: '2027-01-05',
      config: defaultStrategyConfig(),
      liveNdxPrice: 24_900, // 27,722.75 대비 -10.18%
    });
    expect(ev2027.checklist.find((c) => c.id === 'account-gen-qld')).toMatchObject({ urgency: 'now', done: false });
    expect(ev2027.checklist.find((c) => c.id === 'deposit:isa:2027')).toMatchObject({ urgency: 'now', done: false });
    expect(ev2027.checklist.find((c) => c.id.startsWith('mdd:') && c.id.endsWith(':mdd10'))).toMatchObject({ urgency: 'now', done: false });
  });

  it('15년 백테스트 회귀 검증: 쿨다운 중 ISA 1배 버퍼 유지 · MDD-20/30 중 SCHD 하한 충돌 없음 · ISA 다회차 리셋 · 100만+ 지수 직렬화', () => {
    // 1) 과열 축소 후 쿨다운 중 ISA 1배(133690) 보유 시 매도/재매수 모순이 없어야 한다
    const coolCfg = { ...defaultStrategyConfig(), ndxAth: 31_000, breakoutBase: 31_000, cooldown: true };
    const evCool = evaluateStrategy({
      positions: [
        pos('ISA', '418660', 'TIGER 미국나스닥100레버리지(합성)', 50_000_000),
        pos('ISA', '133690', 'TIGER 미국나스닥100', 20_000_000),
        pos('종합', 'SCHD', '슈왑 미국 배당주 ETF', 100_000_000),
        pos('종합', 'QLD', '프로셰어즈 QQQ 2배 ETF', 100_000_000),
      ],
      cashByAccount: {},
      accountNames: { ISA: 'ISA', 종합: '종합' },
      asOf: '2028-05-01',
      config: coolCfg,
      liveNdxPrice: 30_000,
    });
    expect(evCool.checklist.find((c) => c.id === 'account-isa-switch')).toMatchObject({ autoDone: true, done: true });

    // 2) MDD -20% 구간에서 SCHD가 20%일 때 SCHD 25% 하한 경고가 동시에 뜨지 않아야 한다
    const evMdd20 = evaluateStrategy({
      positions: [
        pos('종합', 'SCHD', '슈왑 미국 배당주 ETF', 60_000_000),
        pos('종합', 'QLD', '프로셰어즈 QQQ 2배 ETF', 150_000_000),
        pos('연금1', '381170', 'TIGER 미국테크TOP10 INDXX', 90_000_000),
      ],
      cashByAccount: {},
      accountNames: { 종합: '종합', 연금1: '연금1' },
      asOf: '2029-02-15',
      config: defaultStrategyConfig(),
      liveNdxPrice: 21_500, // 27,722.75 대비 -22.45%
    });
    expect(evMdd20.regime.id).toBe('mdd20');
    expect(evMdd20.checklist.find((c) => c.id.startsWith('ratio-schd-floor:'))).toBeUndefined();

    // 3) 100만 포인트 초과 초장기 지수(15년 강세장)도 직렬화 왕복이 보존되고, deltaPct는 항상 <= 0
    const bullCfg = normalizeStrategyConfig({ ...defaultStrategyConfig(), ndxAth: 1_150_000.55, breakoutBase: 1_150_000.55, isaStartYear: 2033 });
    expect(strategyFromText(strategyToText(bullCfg))).toEqual(bullCfg);
    const wm = syncHighWatermark(bullCfg, { price: 1_150_000.554, date: '2041-06-24' });
    expect(evaluateRegime(wm.config, 1_150_000.554).deltaPct).toBeLessThanOrEqual(0);
  });

  it('ISA에서 TIGER 미국배당다우존스(458730)를 SCHD로 판단해 과열 축소 시 우선 배정하고 쿨다운 중 유지한다', () => {
    const cfg = { ...defaultStrategyConfig(), ndxAth: 27_722.75, breakoutBase: 27_722.75 };
    // 신고가 +10% 돌파(30,600): 2배 55% → 목표 40%(-15%p 축소 필요), SCHD 현재 22% → 목표 30%(+8%p 부족)
    const evAth = evaluateStrategy({
      positions: [
        pos('ISA', '418660', 'TIGER 미국나스닥100레버리지(합성)', 110_000_000),
        pos('종합', 'QLD', '프로셰어즈 QQQ 2배 ETF', 110_000_000),
        pos('종합', 'SCHD', '슈왑 미국 배당주 ETF', 88_000_000),
        pos('연금1', '381170', 'TIGER 미국테크TOP10 INDXX', 82_000_000),
        pos('IRP', '442570', 'RISE TDF2050액티브 적격', 10_000_000),
      ],
      cashByAccount: {},
      accountNames: { ISA: 'ISA', 종합: '종합', 연금1: '연금1', IRP: 'IRP' },
      asOf: '2028-06-15',
      config: cfg,
      liveNdxPrice: 30_600,
    });
    expect(evAth.regime.id).toBe('ath10');
    const isa = evAth.accountPlans.find((a) => a.account === 'ISA')!;
    // ISA 축소 6,000만 중 SCHD 부족분(3,200만)은 458730(TIGER 미국배당다우존스), 나머지(2,800만)는 133690(나스닥1배)
    expect(isa.actions.find((a) => a.code === '458730')).toMatchObject({ kind: 'rebalance', amountKRW: 32_000_000 });
    expect(isa.actions.find((a) => a.code === '133690')).toMatchObject({ kind: 'rebalance', amountKRW: 28_000_000 });

    // 실행 후 쿨다운 ON: ISA 내 458730은 배당주(SCHD) 합산에 포함되고 매도 모순이 없어야 한다
    const evAfter = evaluateStrategy({
      positions: [
        pos('ISA', '418660', 'TIGER 미국나스닥100레버리지(합성)', 50_000_000),
        pos('ISA', '458730', 'TIGER 미국배당다우존스', 32_000_000),
        pos('ISA', '133690', 'TIGER 미국나스닥100', 28_000_000),
        pos('종합', 'QLD', '프로셰어즈 QQQ 2배 ETF', 110_000_000),
        pos('종합', 'SCHD', '슈왑 미국 배당주 ETF', 88_000_000),
        pos('연금1', '381170', 'TIGER 미국테크TOP10 INDXX', 82_000_000),
        pos('IRP', '442570', 'RISE TDF2050액티브 적격', 10_000_000),
      ],
      cashByAccount: {},
      accountNames: { ISA: 'ISA', 종합: '종합', 연금1: '연금1', IRP: 'IRP' },
      asOf: '2028-06-16',
      config: { ...cfg, ndxAth: 30_600, breakoutBase: 30_600, cooldown: true },
      liveNdxPrice: 30_500,
    });
    expect(evAfter.buckets.find((b) => b.id === 'dividend')?.currentKRW).toBe(120_000_000); // 종합 SCHD 8,800만 + ISA 458730 3,200만
    expect(evAfter.checklist.find((c) => c.id === 'account-isa-switch')).toMatchObject({ autoDone: true, done: true });
  });

  it('수동 체크 없이도 계좌/입금 업데이트가 반영되면 reconcileStrategyState가 체크리스트와 상태를 자동 완료한다', () => {
    // 1) 과열 축소(ath10: 목표 40%)를 실제 계좌에서 실행하고 수동 체크하지 않아도 자동 완료 + 쿨다운 ON + 기준선 동기화
    let cfg = { ...defaultStrategyConfig(), ndxAth: 30_600, breakoutBase: 27_722.75, cooldown: false };
    const evReduced = evaluateStrategy({
      positions: [
        pos('ISA', '418660', 'TIGER 미국나스닥100레버리지(합성)', 50_000_000),
        pos('ISA', '458730', 'TIGER 미국배당다우존스', 32_000_000),
        pos('ISA', '133690', 'TIGER 미국나스닥100', 28_000_000),
        pos('종합', 'QLD', '프로셰어즈 QQQ 2배 ETF', 110_000_000),
        pos('종합', 'SCHD', '슈왑 미국 배당주 ETF', 88_000_000),
        pos('연금1', '381170', 'TIGER 미국테크TOP10 INDXX', 82_000_000),
        pos('IRP', '442570', 'RISE TDF2050액티브 적격', 10_000_000),
      ],
      cashByAccount: {},
      accountNames: { ISA: 'ISA', 종합: '종합', 연금1: '연금1', IRP: 'IRP' },
      asOf: '2028-06-16',
      config: cfg,
      liveNdxPrice: 30_600,
    });
    const recAth = reconcileStrategyState(cfg, evReduced);
    expect(recAth.changed).toBe(true);
    expect(recAth.config.cooldown).toBe(true);
    expect(recAth.config.breakoutBase).toBe(30_600);
    expect(recAth.config.doneMilestones).toContain('ath:27723:ath10');

    // 2) 2027년 TSLA 보유 -> 매도 완료 업데이트 시 2027년 250만 공제 자동 완료 처리
    let taxCfg = defaultStrategyConfig();
    const evBeforeSell = evaluateStrategy({
      positions: [pos('종합', 'TSLA', '테슬라', 57_000_000, 22_000_000), pos('종합', 'SCHD', '슈왑 미국 배당주 ETF', 120_000_000)],
      cashByAccount: {},
      accountNames: { 종합: '종합' },
      asOf: '2027-01-05',
      config: taxCfg,
      liveNdxPrice: 25_500,
    });
    taxCfg = reconcileStrategyState(taxCfg, evBeforeSell).config;
    expect(taxCfg.hadGeneralGainCleanup).toBe(true);

    const evAfterSell = evaluateStrategy({
      positions: [pos('종합', 'QLD', '프로셰어즈 QQQ 2배 ETF', 57_000_000), pos('종합', 'SCHD', '슈왑 미국 배당주 ETF', 120_000_000)],
      cashByAccount: {},
      accountNames: { 종합: '종합' },
      asOf: '2027-01-10',
      config: taxCfg,
      liveNdxPrice: 25_500,
    });
    const recSell = reconcileStrategyState(taxCfg, evAfterSell);
    expect(recSell.config.taxFreeUsedYear).toBe(2027);
    expect(recSell.config.hadGeneralGainCleanup).toBeUndefined();
    expect(strategyFromText(strategyToText(recSell.config))).toEqual(recSell.config);
    const evPost = evaluateStrategy({
      positions: [pos('종합', 'QLD', '프로셰어즈 QQQ 2배 ETF', 57_000_000), pos('종합', 'SCHD', '슈왑 미국 배당주 ETF', 120_000_000)],
      cashByAccount: {},
      accountNames: { 종합: '종합' },
      asOf: '2027-01-10',
      config: recSell.config,
      liveNdxPrice: 25_500,
    });
    expect(evPost.checklist.find((c) => c.id === 'tax-free:2027')).toMatchObject({ autoDone: true, done: true });

    // 3) 입금내역에 ISA 3년 만기 해지 출금(-6,000만) + 새 ISA 입금(+2,000만) 기록 시 자동 리셋 및 isaStartYear 전진
    const isaDeposits = {
      accounts: ['ISA'],
      rows: [
        { date: '2024-03-01', amounts: [20_000_000] },
        { date: '2025-01-10', amounts: [20_000_000] },
        { date: '2026-01-10', amounts: [20_000_000] },
        { date: '2027-01-10', amounts: [20_000_000] },
        { date: '2028-01-10', amounts: [20_000_000] },
        { date: '2028-03-15', amounts: [-100_000_000] },
        { date: '2028-04-01', amounts: [20_000_000] },
      ],
    };
    const evIsa = evaluateStrategy({
      positions: [pos('ISA', '418660', 'TIGER 미국나스닥100레버리지(합성)', 20_000_000)],
      cashByAccount: {},
      accountNames: { ISA: 'ISA' },
      deposits: isaDeposits,
      asOf: '2028-04-05',
      config: defaultStrategyConfig(),
      liveNdxPrice: 27_000,
    });
    const recIsa = reconcileStrategyState(defaultStrategyConfig(), evIsa, isaDeposits);
    expect(recIsa.changed).toBe(true);
    expect(recIsa.config.isaStartYear).toBe(2028);
    expect(recIsa.config.isaStartDate).toBe('2028-03-15');
    expect(recIsa.config.doneMilestones).toContain('isa-reset:2024');
    // 리셋 후 재평가 시 새 ISA 누적(출금 이후 2,000만)과 2028년 정기입금 완료가 정확히 반영됨
    const evIsaAfter = evaluateStrategy({
      positions: [pos('ISA', '418660', 'TIGER 미국나스닥100레버리지(합성)', 20_000_000)],
      cashByAccount: {},
      accountNames: { ISA: 'ISA' },
      deposits: isaDeposits,
      asOf: '2028-04-05',
      config: recIsa.config,
      liveNdxPrice: 27_000,
    });
    expect(evIsaAfter.deposits.find((d) => d.id === 'isa')?.cumulativeKRW).toBe(20_000_000);
    expect(evIsaAfter.checklist.find((c) => c.id === 'deposit:isa:2028')).toMatchObject({ autoDone: true, done: true });
    expect(evIsaAfter.checklist.find((c) => c.id === 'isa-reset:2028')).toBeTruthy();
  });

  it('사진 업데이트로 만기 도래 후 새 ISA 계좌번호가 감지되면 ISA 만기 리셋을 자동 반영한다', () => {
    // 1) 최초 인식(2026년, 만기 전) → 계좌번호만 기록하고 리셋하지 않음
    const init = applyIsaAccountNumber(defaultStrategyConfig(), '206-01-111111', '2026-12-27');
    expect(init.changed).toBe(true);
    expect(init.isaResetTriggered).toBe(false);
    expect(init.config.isaAccountNumber).toBe('206-01-111111');
    expect(init.config.isaStartYear).toBe(2024);

    // 2) 만기 전(2026년) 번호 변경 → 리셋하지 않고 번호만 교체
    const preMat = applyIsaAccountNumber(init.config, '206-01-222222', '2026-12-28');
    expect(preMat.isaResetTriggered).toBe(false);
    expect(preMat.config.isaAccountNumber).toBe('206-01-222222');
    expect(preMat.config.isaStartYear).toBe(2024);

    // 3) 만기 도래(2028년 >= 2024 + 3) 후 새 ISA 계좌번호 감지 → 자동 리셋 + 새 사이클 + 왕복 직렬화 일치
    const matured = applyIsaAccountNumber(preMat.config, '206-05-999999', '2028-04-01');
    expect(matured.changed).toBe(true);
    expect(matured.isaResetTriggered).toBe(true);
    expect(matured.prevNumber).toBe('206-01-222222');
    expect(matured.config.isaAccountNumber).toBe('206-05-999999');
    expect(matured.config.isaStartYear).toBe(2028);
    expect(matured.config.isaStartDate).toBe('2028-04-01');
    expect(matured.config.doneMilestones).toContain('isa-reset:2024');
    expect(strategyFromText(strategyToText(matured.config))).toEqual(matured.config);
  });

  it('안전벨트②: MDD −10% 종합 SCHD 무매도 · −20%(+3%p)/−30%(+4%p) 1회 분할캡 · 하한 15% · 수량 감소 자동 잠금', () => {
    const cfg0 = { ...defaultStrategyConfig(), ndxAth: 27_723, breakoutBase: 27_723 };
    const basePositions = [
      pos('ISA', '418660', 'TIGER 미국나스닥100레버리지(합성)', 80_000_000),
      pos('종합', 'QLD', '프로셰어즈 QQQ 2배 ETF', 80_000_000), // 총 2배 1.6억 = 40%
      { ...pos('종합', 'SCHD', '슈왑 미국 배당주 ETF', 120_000_000), quantity: 2000 }, // 30%
      pos('연금1', '381170', 'TIGER 미국테크TOP10 INDXX', 100_000_000),
      pos('IRP', '442570', 'RISE TDF2050액티브 적격', 20_000_000),
    ];
    const accNames = { ISA: 'ISA', 종합: '종합', 연금1: '연금1', IRP: 'IRP' };

    // 1) MDD -10% (목표 2배 50%, 현재 40%, ISA 대기분 0원) → 종합 SCHD 무매도, 안전벨트 잠금
    const ev10 = evaluateStrategy({
      positions: basePositions,
      cashByAccount: {},
      accountNames: accNames,
      asOf: '2027-05-10',
      config: cfg0,
      liveNdxPrice: 24_900, // -10.18%
    });
    expect(ev10.regime.id).toBe('mdd10');
    expect(ev10.mddSchdAllowedKRW).toBe(0);
    expect(ev10.checklist.find((c) => c.id === 'mdd:27723:mdd10')).toMatchObject({ badge: '안전벨트 잠금', autoDone: true });
    // 안전벨트 잠금은 영구 doneMilestones에 고정하지 않으므로, 추후 ISA 현금 유입 시 다시 안내됨
    const rec10 = reconcileStrategyState(cfg0, ev10);
    expect(rec10.config.doneMilestones).not.toContain('mdd:27723:mdd10');
    const ev10WithIsaCash = evaluateStrategy({
      positions: basePositions,
      cashByAccount: { ISA: 20_000_000 },
      accountNames: accNames,
      asOf: '2027-05-11',
      config: rec10.config,
      liveNdxPrice: 24_900,
    });
    expect(ev10WithIsaCash.checklist.find((c) => c.id === 'mdd:27723:mdd10')).toMatchObject({ autoDone: false, done: false });

    // 2) MDD -20% (목표 2배 55%, 현재 40%, 부족 15%p=6,000만) → 1회 분할캡 +3%p(1,200만)만 허용
    const ev20 = evaluateStrategy({
      positions: basePositions,
      cashByAccount: {},
      accountNames: accNames,
      asOf: '2027-06-01',
      config: cfg0,
      liveNdxPrice: 22_000, // -20.6%
    });
    expect(ev20.regime.id).toBe('mdd20');
    expect(ev20.mddSchdAllowedKRW).toBe(12_000_000); // 4억 * 3%
    expect(ev20.accountPlans.find((a) => a.account === '종합')?.actions.some((x) => x.kind === 'rebalance' && x.code === 'QLD')).toBe(true);

    // 2-b) 첫 진입 시 기준 수량(2000주) 기록 → 계좌 업데이트로 SCHD 200주 매도(1800주) 시 1회 분할 자동 잠금!
    const rec20Entry = reconcileStrategyState(cfg0, ev20);
    expect(rec20Entry.config.mddSchdBaseline).toEqual({ key: 'mdd-schd:27723:mdd20', schdQty: 2000 });
    expect(strategyFromText(strategyToText(rec20Entry.config))).toEqual(rec20Entry.config);

    const afterSplitPos = basePositions.map((p) =>
      p.code === 'SCHD' ? { ...p, quantity: 1800, valueKRW: 108_000_000 } : p.code === 'QLD' ? { ...p, valueKRW: 92_000_000 } : p,
    );
    const ev20After = evaluateStrategy({
      positions: afterSplitPos,
      cashByAccount: {},
      accountNames: accNames,
      asOf: '2027-06-02',
      config: rec20Entry.config,
      liveNdxPrice: 21_500,
    });
    const rec20Locked = reconcileStrategyState(rec20Entry.config, ev20After);
    expect(rec20Locked.config.doneMilestones).toContain('mdd-schd:27723:mdd20');
    expect(rec20Locked.config.mddSchdBaseline).toBeUndefined();
    const ev20Locked = evaluateStrategy({
      positions: afterSplitPos,
      cashByAccount: {},
      accountNames: accNames,
      asOf: '2027-06-03',
      config: rec20Locked.config,
      liveNdxPrice: 21_000,
    });
    expect(ev20Locked.mddSchdAllowedKRW).toBe(0);
    expect(ev20Locked.checklist.find((c) => c.id === 'mdd:27723:mdd20')).toMatchObject({ badge: '안전벨트 잠금', autoDone: true });

    // 3) MDD -30%에서 종합 SCHD가 이미 16%(6,400만 / 4억) → 하한 15%(6,000만)까지 남은 1%p(400만)만 허용
    const nearFloorPos = basePositions.map((p) =>
      p.code === 'SCHD' ? { ...p, quantity: 1000, valueKRW: 64_000_000 } : p.code === '381170' ? { ...p, valueKRW: 156_000_000 } : p,
    );
    const ev30 = evaluateStrategy({
      positions: nearFloorPos,
      cashByAccount: {},
      accountNames: accNames,
      asOf: '2027-07-01',
      config: rec20Locked.config,
      liveNdxPrice: 19_000, // -31.5%
    });
    expect(ev30.regime.id).toBe('mdd30');
    expect(ev30.mddSchdAllowedKRW).toBe(4_000_000); // 4억 * 4%=1,600만보다 하한 여유분 400만이 더 작으므로 400만 캡
  });
});
