import { describe, expect, it } from 'vitest';
import { computeTickDiff, type LiveSnapshot } from '../src/ui/liveFx';

const base = (): LiveSnapshot => ({
  totalValue: 100_000_000,
  accountValues: { 종합: 70_000_000, ISA: 30_000_000 },
  holdingValues: {
    '종합:NVDA': { price: 140, valueKRW: 20_000_000 },
    'ISA:005930': { price: 70_000, valueKRW: 30_000_000 },
  },
  watchPrices: {
    '발견:IDX:KOSPI': 2500,
    '발견:FX:USDKRW': 1450,
  },
});

describe('실시간 시세 틱 diff (computeTickDiff)', () => {
  it('가격·총자산이 모두 보합이면 방향 없이 changedCount = 0 을 반환한다', () => {
    const prev = base();
    const diff = computeTickDiff(prev, base());
    expect(diff.totalDir).toBeNull();
    expect(diff.accountDirs).toEqual({});
    expect(diff.holdingDirs).toEqual({});
    expect(diff.watchDirs).toEqual({});
    expect(diff.changedCount).toBe(0);
  });

  it('상승·하락 종목과 계좌·총자산 변동 방향을 정확히 구분한다', () => {
    const prev = base();
    const next = base();
    next.totalValue = 100_500_000;
    next.accountValues['종합'] = 70_800_000;
    next.accountValues['ISA'] = 29_700_000;
    next.holdingValues['종합:NVDA'] = { price: 145.6, valueKRW: 20_800_000 };
    next.holdingValues['ISA:005930'] = { price: 69_300, valueKRW: 29_700_000 };
    next.watchPrices['발견:FX:USDKRW'] = 1452.5;

    const diff = computeTickDiff(prev, next);
    expect(diff.totalDir).toBe('up');
    expect(diff.totalFrom).toBe(100_000_000);
    expect(diff.totalTo).toBe(100_500_000);
    expect(diff.accountDirs).toEqual({ 종합: 'up', ISA: 'down' });
    expect(diff.holdingDirs).toEqual({ '종합:NVDA': 'up', 'ISA:005930': 'down' });
    expect(diff.watchDirs).toEqual({ '발견:FX:USDKRW': 'up' });
    expect(diff.changedCount).toBe(3);
  });

  it('미국 주가가 보합이라도 환율 변동으로 원화 평가금이 바뀌면 플래시 대상으로 잡는다', () => {
    const prev = base();
    const next = base();
    next.holdingValues['종합:NVDA'] = { price: 140, valueKRW: 19_980_000 };
    next.totalValue = 99_980_000;

    const diff = computeTickDiff(prev, next);
    expect(diff.holdingDirs['종합:NVDA']).toBe('down');
    expect(diff.totalDir).toBe('down');
    expect(diff.changedCount).toBe(1);
  });

  it('1원 미만 미세 반올림 오차는 변동으로 취급하지 않는다', () => {
    const prev = base();
    const next = base();
    next.totalValue = 100_000_000.4;
    next.accountValues['종합'] = 70_000_000.3;
    next.holdingValues['종합:NVDA'] = { price: 140, valueKRW: 20_000_000.4 };

    const diff = computeTickDiff(prev, next);
    expect(diff.totalDir).toBeNull();
    expect(diff.accountDirs).toEqual({});
    expect(diff.holdingDirs).toEqual({});
    expect(diff.changedCount).toBe(0);
  });
});
