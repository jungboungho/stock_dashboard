import { MARKET_BY_CODE } from '../../proxy/src/markets';
import { DISCOVER_GROUP, marketWatchItem, type WatchItem, type Watchlist } from './watchlist';

// 샘플 화면의 관심 종목 (2026-12-24 기준 임의 값, 화면에서는 읽기 전용)
//  [코드, 현재가, 등락률, 종가, 종가 등락률]
type Vals = [price: number, change: number, close: number, closeChange: number];
type Row = [string, ...Vals];

const DISCOVER: Row[] = [
  ['IDX:KOSPI', 4980.5, 0.0068, 4980.5, 0.0068],
  ['IDX:COMP', 24620.4, 0.0042, 24517.42, 0.0095],
  ['IDX:SPX', 7245.8, 0.0028, 7225.56, 0.0074],
  ['IDX:DJI', 49650.2, 0.0019, 49556.04, 0.0052],
  ['IDX:SOX', 6840.6, -0.0046, 6872.21, 0.0138],
  ['FX:USDKRW', 1345.2, -0.0018, 1347.62, -0.0011],
  ['FX:JPYKRW', 835.6, 0.0012, 834.6, -0.0024],
  ['GOLD:KRX', 156400, 0.0077, 156400, 0.0077],
];

const WORLD: Row[] = [
  ['IDX:N225', 42850.4, 0.0054, 42850.4, 0.0054],
  ['IDX:SHANG', 3510.2, -0.0022, 3510.2, -0.0022],
  ['IDX:HSI', 23180.6, 0.0091, 23180.6, 0.0091],
  ['IDX:SENSEX', 85420.3, 0.0036, 85420.3, 0.0036],
  ['IDX:DAX', 23480.7, -0.0031, 23553.71, 0.0025],
  ['IDX:SX5E', 5690.8, -0.0019, 5701.63, 0.0014],
  ['FX:EURKRW', 1468.4, 0.0009, 1467.08, -0.0012],
];

const STOCKS: (Omit<WatchItem, 'group'> & { row: Vals })[] = [
  { code: '005930', name: '삼성전자', currency: 'KRW', row: [82400, 0.011, 82400, 0.011] },
  { code: '000660', name: 'SK하이닉스', currency: 'KRW', row: [248500, -0.006, 248500, -0.006] },
  { code: 'NVDA', name: '엔비디아', currency: 'USD', row: [164.8, 0.0055, 163.9, 0.0184] },
];

const item = (base: Omit<WatchItem, 'group'>, group: string, [price, change, close, closeChange]: Vals): WatchItem => ({ ...base, group, price, change, close, closeChange });
const market = (group: string) => ([code, ...rest]: Row) => item(marketWatchItem(MARKET_BY_CODE[code]), group, rest);

export const DUMMY_WATCHLIST: Watchlist = {
  groups: [DISCOVER_GROUP, '해외 지수', '반도체'],
  items: [...DISCOVER.map(market(DISCOVER_GROUP)), ...WORLD.map(market('해외 지수')), ...STOCKS.map(({ row, ...s }) => item(s, '반도체', row))],
  quotedAt: '2026-12-24T15:30:00',
};
