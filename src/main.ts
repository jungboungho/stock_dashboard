import './style.css';
import { DummyProvider } from './data/dummy';
import { loadPortfolio } from './data/provider';
import { makeDummyModel } from './data/dummyModel';
import { bookUsdKrw, makeExcelModel } from './data/excelModel';
import { parseStockBook, parseSyncSettings, settingValue, summaryEndCells, upgradeBook, type ExcelBook, type ExcelGroup } from './data/excel/parse';
import { readWorkbook } from './data/excel/xlsx';
import { upsertSheets } from './data/excel/write';
import { buildExportSheets, groupsForExport, monthlyFromSheets, settingsWithNhAccounts, summaryLinkCells, upsertDaily } from './data/excel/export';
import { accountTotals, allHoldingQuoteTargets, applyQuotes, applySync, holdingKey, isLiveMovable, removeHolding, setCash, upsertHolding, type HoldingRow, type HoldingsState } from './data/holdings';
import { checkProxy, fetchIndexHigh, fetchQuotes, fetchSync, loadSyncSettings, normalizeUrl, saveSyncSettings } from './data/sync';
import type { DashboardData, Position } from './data/model';
import { periodStats, rebasedReturns, summarizeDividends, type PeriodStats } from './domain/portfolio';
import { lastYearRange, presetRange, previousRange, PRESETS, type DateRange, type Preset } from './domain/period';
import {
  addManualStock,
  aggregateByKey,
  applyStore,
  assignStock,
  CASH_ID,
  createGroup,
  customGroupRows,
  emptyStore,
  deleteGroup,
  deleteManualStock,
  loadStore,
  moveGroup,
  renameGroup,
  saveStore,
  seedStore,
  setPrice,
  UNGROUPED,
  UNGROUPED_ID,
  updateManualStock,
  type CustomGroupRow,
  type GroupStore,
  type MemberRow,
} from './domain/groups';
import { yearlyReturns } from './domain/yearly';
import {
  applyIsaAccountNumber,
  evaluateStrategy,
  loadStrategyConfig,
  normalizeAccountRole,
  reconcileStrategyState,
  saveStrategyConfig,
  STRATEGY_SETTING,
  STRATEGY_SETTING_NOTE,
  strategyFromText,
  strategyToText,
  syncHighWatermark,
  type StrategyConfig,
} from './domain/strategy';
import { renderStrategyPane } from './ui/strategy';
import type { Currency, DailySnapshot } from './types';
import { arrow, escapeHtml, number, pct, pctSigned, shortDate, tone, won, wonShort, wonSigned } from './format';
import {
  applyChartDefaults,
  renderCompare,
  renderDividends,
  renderDepositChart,
  renderDonut,
  renderTrend,
  renderYtd,
  token,
  type AnyChart,
  type ReturnMode,
  type TrendCharts,
} from './ui/charts';
import { openConfirm, openForm, parseNumber } from './ui/dialog';
import { openPhotoReview, recognizeImages } from './ui/photo';
import { initPwa } from './ui/pwa';
import { animateHeroValue, cancelHeroAnimation, computeTickDiff, pulseLiveHeartbeat, setLiveBadgeState, type LiveSnapshot, type TickDiff } from './ui/liveFx';
import {
  addMarketItems,
  marketInfo,
  marketKind,
  marketWatchItem,
  missingMarketItems,
  addWatchGroup,
  addWatchItem,
  applyWatchQuotes,
  deleteWatchGroup,
  moveWatchItem,
  removeWatchItem,
  renameWatchGroup,
  WATCH_UNGROUPED,
  watchItemsIn,
  watchQuoteTargets,
  type Watchlist,
  type WatchItem,
} from './data/watchlist';
import { DUMMY_WATCHLIST } from './data/dummyWatchlist';
import { ensureWritable, isZipBytes, openPicker, recallExcelBytes, recallHandle, rememberExcelBytes, rememberHandle, savePicker, writeErrorText, XLSX_TYPES, type FileHandle } from './data/fileHandle';
import {
  COLUMNS_SETTING,
  COLUMNS_SETTING_NOTE,
  HOLD_COLUMNS,
  defaultPrefs,
  loadPrefs,
  moveColumn,
  prefsFromText,
  prefsToText,
  samePrefs,
  savePrefs,
  toggleColumn,
  visibleColumns,
  type ColumnPrefs,
  type HoldColumn,
} from './ui/columns';
import {
  applyPhoto,
  guessAccountByHoldings,
  guessAccountByTotal,
  matchAccountByNumber,
  matchHoldings,
  parseAccountScreen,
  PHOTO_ACCOUNTS_SETTING,
  PHOTO_ACCOUNTS_SETTING_NOTE,
  photoAccountsFromText,
  photoAccountsToText,
  replaceAccountNumberMapping,
} from './data/photo';
import { fillFromInstruments, listInfo, loadInstrumentList, loadInstruments, refreshInstruments, searchInstruments, type Instrument } from './data/instruments';
import { applyLedger, resolveCode } from './data/dividends';

// ─── 상태 ────────────────────────────────────────────────────

const EXCEL_KEY = 'stock-dashboard:excel:v1';
const CUSTOM = 'custom';

interface State {
  accountKey: string;
  preset: Preset | null;
  rangeA: DateRange;
  compare: boolean;
  rangeB: DateRange;
  mode: ReturnMode;
  groupDim: string;
  selectedGroup: string | null;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

let dummyModel: DashboardData;
let excelBook: ExcelBook | null = null;
/** 마지막으로 읽은 엑셀 원본 (엑셀 업데이트 때 다른 시트를 그대로 두기 위해) */
let excelBytes: Uint8Array | null = null;
/** PC 크롬 · 엣지: 고른 파일에 바로 저장 */
let excelHandle: FileHandle | null = null;
let pendingPick: 'import' | 'export' = 'import';
/** 보유 종목 표의 계좌 필터 */
let holdAccount = 'ALL';

/** 쓰지 못한 ③ 결과 (파일 골라 저장 · 내려받기 버튼용) */
let pendingOut: Uint8Array | null = null;
let model: DashboardData;
let store: GroupStore;
let state: State;
let snaps: DailySnapshot[] = [];
/** 자산 추이에서 고른 계좌 (비어 있으면 전체) */
let trendAccounts: string[] = [];
/** 연도별 수익률에서 고른 계좌 (비어 있으면 전체) */
let yearAccounts: string[] = [];
type YearPreset = '3y' | '5y' | 'all' | 'custom';
/** 연도별 수익률 차트 표시 범위 (기본: 최근 3년) */
let yearPreset: YearPreset = '3y';
let selectedYears = new Set<number>();
/** 강조할 연도 (null 이면 진행 중/가장 최근 연도) */
let focusYear: number | null = null;
/** 분석 → 전략 설정 및 실시간 나스닥100(IDX:NDX) 조회 캐시 */
let strategyCfg: StrategyConfig = loadStrategyConfig();
let liveNdxPrice: number | null = null;
let fetchingNdx = false;
let ndxFetchedAt = 0;
let dimColorOrder: Record<string, string[]> = {};
const charts: { trend?: TrendCharts; compare?: AnyChart; donut?: AnyChart; div?: AnyChart; ytd?: AnyChart; dep?: AnyChart } = {};

const allIds = () => model.accounts.map((a) => a.id);
const accountIds = () => (state.accountKey === 'ALL' ? allIds() : [state.accountKey]);
const accountName = (id: string) => model.accounts.find((a) => a.id === id)?.name ?? id;
const lastDate = () => snaps.at(-1)?.date ?? model.asOf;
const firstActiveDate = () => snaps.find((s) => s.principal > 0)?.date ?? snaps[0]?.date ?? model.asOf;
const cashTotal = () => Object.values(model.cash(accountIds())).reduce((a, b) => a + b, 0);
const dividends = () => model.dividends(accountIds());

/** 원본 종목 + 직접 추가 종목 (계좌 하나만 볼 때는 직접 추가 종목 제외) */
function positions(): Position[] {
  const ps = applyStore(model.positions(accountIds()), store, model.usdKrw);
  return state.accountKey === 'ALL' ? ps : ps.filter((p) => !p.manual);
}

/** 그룹 설정 저장 위치: 내 데이터(엑셀 → 마이데이터로 바뀌어도 유지)와 샘플을 나눈다 */
const MINE = 'mine';
const storeKey = () => (model.source === 'dummy' ? 'dummy' : MINE);

function persist() {
  saveStore(storeKey(), store);
}

// ─── 시작 ────────────────────────────────────────────────────

async function main() {
  restoreTheme();
  dummyModel = makeDummyModel(await loadPortfolio(new DummyProvider()));
  excelBook = loadExcel();
  // 새로고침 전에 고른 엑셀 파일 · 원본 바이트 (같은 이름일 때만) → ③ 엑셀 업데이트가 다시 고르지 않고 저장
  if (excelBook) {
    const name = excelBook.fileName;
    void recallHandle().then((h) => (excelHandle = h && h.name === name ? h : null));
    void recallExcelBytes(name).then((b) => {
      if (b && !excelBytes) excelBytes = b;
    });
  }
  buildControls();
  initPwa([$('install-btn'), $('more-install-row')], () => showNote('홈 화면에 앱으로 설치되었습니다.'));
  instrumentsLabel();
  setModel(excelBook ? makeExcelModel(excelBook) : dummyModel);
  initLiveQuotes();
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', renderAll);
}

function loadExcel(): ExcelBook | null {
  try {
    const raw = localStorage.getItem(EXCEL_KEY);
    return raw ? upgradeBook(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

function saveExcelLocal(): boolean {
  if (!excelBook) return false;
  try {
    localStorage.setItem(EXCEL_KEY, JSON.stringify(excelBook));
    return true;
  } catch {
    return false;
  }
}

/** 엑셀 '그룹' 시트 → 그룹 설정 */
function storeFromGroups(groups: ExcelGroup[]): GroupStore {
  let st = emptyStore();
  for (const g of groups) {
    try {
      const res = createGroup(st, g.name);
      st = res.store;
      for (const k of g.keys) st = assignStock(st, k, res.id);
    } catch {
      /* 이름이 겹치거나 잘못된 그룹은 건너뜀 */
    }
  }
  return st;
}

function importExcel(bytes: Uint8Array, fileName: string, handle: FileHandle | null) {
  const wb = readWorkbook(bytes);
  const book = parseStockBook(wb, fileName);
  // '설정' 시트에 중계 서버 주소 · 토큰이 있으면 이 브라우저의 동기화 설정으로 저장
  let syncNote = '';
  const sync = parseSyncSettings(wb);
  if (sync) {
    try {
      saveSyncSettings({ url: normalizeUrl(sync.url), token: sync.token, accountMap: sync.accountMap });
      syncNote = ' 동기화 설정도 엑셀에서 가져왔습니다.';
    } catch (e) {
      syncNote = ` '설정' 시트의 중계 서버 주소를 쓸 수 없습니다 (${e instanceof Error ? e.message : String(e)}).`;
    }
  }
  // '설정' 시트의 보유종목 컬럼 · 전략 설정 → 이 브라우저 설정으로 동기화
  const colsText = settingValue(wb, COLUMNS_SETTING);
  const cols = colsText ? prefsFromText(colsText) : null;
  if (cols && !samePrefs(cols, holdCols)) {
    holdCols = cols;
    savePrefs(cols);
    syncNote += ' 보유 종목 컬럼 설정도 엑셀에서 가져왔습니다.';
  }
  const stratText = settingValue(wb, STRATEGY_SETTING);
  const strat = stratText ? strategyFromText(stratText) : null;
  if (strat) {
    strategyCfg = strat;
    saveStrategyConfig(strat);
    syncNote += ' 전략 설정도 엑셀에서 가져왔습니다.';
  }
  const photoMapText = settingValue(wb, PHOTO_ACCOUNTS_SETTING);
  const excelPhotoMap = photoMapText ? photoAccountsFromText(photoMapText) : null;
  if (excelPhotoMap && Object.keys(excelPhotoMap).length) {
    let merged = loadPhotoAccountMap();
    for (const [num, acct] of Object.entries(excelPhotoMap)) {
      merged = replaceAccountNumberMapping(merged, acct, num).map;
    }
    savePhotoAccountMap(merged);
  }
  excelBook = book;
  excelBytes = bytes;
  excelHandle = handle;
  void rememberHandle(handle);
  void rememberExcelBytes(bytes, fileName);
  holdAccount = 'ALL';
  // 엑셀의 그룹 시트가 기준 (샘플 데이터의 그룹과는 따로 저장)
  saveStore(MINE, storeFromGroups(book.groups));
  const saved = saveExcelLocal();
  setModel(makeExcelModel(book));
  instrumentsLabel();
  const n = book.holdings.rows.length;
  showNote(
    `${fileName}을(를) 불러왔습니다 · 보유종목 ${n}개 · 그룹 ${book.groups.length}개. ${n ? '"② 최신 정보 가져오기"로 현재가를 반영하세요.' : '보유 종목 표에서 계좌별로 종목을 추가하거나 "② 최신 정보 가져오기"를 누르세요.'}${syncNote}${saved ? '' : ' (브라우저 저장 공간이 부족해 새로고침하면 다시 불러와야 합니다)'}`,
  );
}

async function pickExcel(mode: 'import' | 'export') {
  pendingPick = mode;
  if (openPicker) {
    try {
      const [h] = await openPicker({ types: XLSX_TYPES, multiple: false });
      let file: File;
      try {
        file = await h.getFile();
      } catch {
        // 구글 드라이브 같은 동기화 폴더는 브라우저가 '바로 저장' 방식으로 열지 못할 때가 있다 → 일반 파일 선택으로
        showNote(
          `이 위치의 파일은 브라우저가 바로 열 수 없어 일반 방식으로 엽니다. <button type="button" class="btn primary" data-act="pick-excel-fallback">${mode === 'export' ? '업데이트할' : '불러올'} 파일 다시 고르기</button> (이 방식에서는 ③ 엑셀 업데이트가 파일을 내려받습니다)`,
          false,
          true,
        );
        return;
      }
      await onPicked(new Uint8Array(await file.arrayBuffer()), file.name, h);
    } catch (e) {
      if ((e as DOMException)?.name !== 'AbortError') showNote(`엑셀을 열지 못했습니다: ${e instanceof Error ? e.message : String(e)}`, true);
    }
    return;
  }
  $<HTMLInputElement>('excel-input').click();
}

async function onPicked(bytes: Uint8Array, name: string, handle: FileHandle | null) {
  if (pendingPick === 'export') {
    if (!isZipBytes(bytes)) {
      showNote('선택한 파일이 비어 있거나 올바른 엑셀(.xlsx) 파일이 아닙니다. 지금 쓰는 주식.xlsx를 골라 주세요.', true);
      return;
    }
    excelBytes = bytes;
    void rememberExcelBytes(bytes, excelBook?.fileName ?? name);
    excelHandle = handle;
    if (handle) void rememberHandle(handle);
    await exportExcel();
    return;
  }
  showNote('엑셀을 읽는 중…');
  try {
    importExcel(bytes, name, handle);
  } catch (ex) {
    showNote(`엑셀을 읽지 못했습니다: ${ex instanceof Error ? ex.message : String(ex)}`, true);
  }
}

function setModel(next: DashboardData) {
  model = next;
  const all = model.positions(model.accounts.map((a) => a.id));
  // 샘플은 기본 그룹을 만들어 두고, 내 데이터는 엑셀 '그룹' 시트(없으면 빈 상태)에서 시작
  store = loadStore(storeKey()) ?? (model.source === 'dummy' ? seedStore(all, model.defaultGroups) : storeFromGroups(excelBook?.groups ?? []));
  persist();
  refreshColorOrder();

  state = {
    accountKey: 'ALL',
    preset: '1Y',
    rangeA: { start: model.asOf, end: model.asOf },
    compare: false,
    rangeB: { start: model.asOf, end: model.asOf },
    mode: 'simple',
    groupDim: CUSTOM,
    selectedGroup: null,
  };
  $<HTMLInputElement>('compare-toggle').checked = false;
  buildSourceControls();
  recomputeAccount();
  applyPreset(model.source === 'excel' ? 'ALL' : '1Y');
}

function recomputeAccount() {
  snaps = model.snapshots(accountIds());
}

/** 기본 그룹 기준의 색 순서를 전체 계좌 기준으로 고정 (필터를 바꿔도 같은 그룹은 같은 색) */
function refreshColorOrder() {
  const all = model.positions(allIds());
  dimColorOrder = {};
  for (const d of model.dimensions) {
    const totals = new Map<string, number>();
    for (const p of all) {
      const k = dimKey(p, d.id);
      totals.set(k, (totals.get(k) ?? 0) + p.valueKRW);
    }
    dimColorOrder[d.id] = [...totals].sort((a, b) => b[1] - a[1]).map(([k]) => k);
  }
}

/** 보유 종목이 바뀜 (편집 · 동기화) → 저장하고 다시 그림 */
function holdingsChanged(next: HoldingsState) {
  if (!excelBook) return;
  excelBook.holdings = next;
  // 오늘(보유종목 기준일) 값을 일별 자산추이에 기록
  if (next.asOf) excelBook.dailyLog = upsertDaily(excelBook.dailyLog, next, bookUsdKrw(excelBook), next.asOf.slice(0, 10));
  saveExcelLocal();
  refreshColorOrder();
  recomputeAccount();
  buildSourceControls();
  if (state.preset) applyPreset(state.preset);
  else renderAll();
}

// ─── 컨트롤 ──────────────────────────────────────────────────

function segButtons(container: HTMLElement, items: { id: string; label: string }[], onClick: (id: string) => void) {
  container.innerHTML = items.map((i) => `<button type="button" data-id="${escapeHtml(i.id)}">${escapeHtml(i.label)}</button>`).join('');
  container.onclick = (e) => {
    const b = (e.target as HTMLElement).closest('button');
    if (b?.dataset.id) onClick(b.dataset.id);
  };
}

function pressed(container: HTMLElement, id: string | null, attr = 'id') {
  container.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset[attr] === id)));
}

// ─── 5탭 앱 네비게이션 · 분석 서브탭 ──────────────────────────

type AppTab = 'home' | 'holdings' | 'watchlist' | 'analytics' | 'more';
type AnalyticsSub = 'strategy' | 'alloc' | 'trend' | 'div' | 'deposit';

const TAB_TITLES: Record<AppTab, string> = {
  home: '홈',
  holdings: '보유 종목',
  watchlist: '관심 종목',
  analytics: '분석',
  more: '더보기',
};

let activeTab: AppTab = (() => {
  try {
    const s = sessionStorage.getItem('stock-dashboard:tab') as AppTab | null;
    return s && s in TAB_TITLES ? s : 'home';
  } catch {
    return 'home';
  }
})();
let activeAnalytics: AnalyticsSub = 'strategy';

function resizeActiveCharts() {
  requestAnimationFrame(() => {
    if (activeTab === 'home') {
      charts.ytd?.resize();
    } else if (activeTab === 'analytics') {
      if (activeAnalytics === 'alloc') charts.donut?.resize();
      if (activeAnalytics === 'trend') {
        charts.trend?.value.resize();
        charts.trend?.ret.resize();
        charts.compare?.resize();
      }
      if (activeAnalytics === 'div') charts.div?.resize();
      if (activeAnalytics === 'deposit') charts.dep?.resize();
    }
  });
}

function setTab(tab: AppTab) {
  activeTab = tab;
  try {
    sessionStorage.setItem('stock-dashboard:tab', tab);
  } catch {
    /* 무시 */
  }
  $('view-title').textContent = TAB_TITLES[tab];
  for (const el of document.querySelectorAll<HTMLElement>('.tab-view[data-panel]')) {
    el.classList.toggle('active', el.dataset.panel === tab);
  }
  for (const b of document.querySelectorAll<HTMLButtonElement>('[data-tab]')) {
    const on = b.dataset.tab === tab;
    b.classList.toggle('active', on);
    b.setAttribute('aria-current', on ? 'page' : 'false');
  }
  const filtersNav = $('account-seg').closest<HTMLElement>('.filters');
  if (filtersNav) filtersNav.hidden = tab === 'watchlist' || tab === 'more';
  window.scrollTo({ top: 0 });
  if (model && tab === 'analytics' && activeAnalytics === 'strategy') {
    renderStrategySection();
    if (Date.now() - ndxFetchedAt > 60_000) void fetchStrategyNdx();
  }
  resizeActiveCharts();
  onTabActivated(tab);
}

function setAnalyticsSub(sub: AnalyticsSub) {
  activeAnalytics = sub;
  for (const b of $('analytics-seg').querySelectorAll<HTMLButtonElement>('button[data-sub]')) {
    const on = b.dataset.sub === sub;
    b.setAttribute('aria-selected', String(on));
    b.setAttribute('aria-pressed', String(on));
  }
  for (const p of document.querySelectorAll<HTMLElement>('.analytics-pane[data-pane]')) {
    p.classList.toggle('active', p.dataset.pane === sub);
  }
  $('analytics-preset').hidden = !(sub === 'div' || sub === 'deposit');
  if (model && sub === 'strategy') {
    renderStrategySection();
    if (activeTab === 'analytics' && Date.now() - ndxFetchedAt > 60_000) void fetchStrategyNdx();
  }
  resizeActiveCharts();
}

/** 숨겨진 섹션(배당 · 계좌별 입금이 없을 때)은 분석 서브탭에서도 숨김 */
function syncNavItems() {
  const showDiv = model.hasDividends;
  const showDep = !!model.deposits?.rows.length;
  const divBtn = $('analytics-seg').querySelector<HTMLButtonElement>('button[data-sub="div"]');
  const depBtn = $('analytics-seg').querySelector<HTMLButtonElement>('button[data-sub="deposit"]');
  if (divBtn) divBtn.hidden = !showDiv;
  if (depBtn) depBtn.hidden = !showDep;
  if ((activeAnalytics === 'div' && !showDiv) || (activeAnalytics === 'deposit' && !showDep)) {
    setAnalyticsSub('strategy');
  } else {
    setAnalyticsSub(activeAnalytics);
  }
}

function buildNav() {
  for (const container of [$('side-nav'), $('bottom-nav')]) {
    container.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-tab]');
      if (!b?.dataset.tab) return;
      setTab(b.dataset.tab as AppTab);
    });
  }
  $('analytics-seg').addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-sub]');
    if (!b?.dataset.sub) return;
    setAnalyticsSub(b.dataset.sub as AnalyticsSub);
  });

  // 더보기 탭의 각 항목은 대응하는 메뉴/테마 버튼으로 연결
  document.addEventListener('click', (e) => {
    const row = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-trigger]');
    if (!row?.dataset.trigger) return;
    document.getElementById(row.dataset.trigger)?.click();
  });

  // 기간: 사이드바 · 홈 추이 카드 · 모바일 분석 탭이 같은 상태를 공유
  segButtons($('side-preset'), PRESETS, (id) => applyPreset(id as Preset));
  segButtons($('analytics-preset'), PRESETS, (id) => applyPreset(id as Preset));
  const onSideDate = () => {
    const a = { start: $<HTMLInputElement>('side-start').value, end: $<HTMLInputElement>('side-end').value };
    if (a.start && a.end && a.start <= a.end) {
      state.rangeA = a;
      state.preset = null;
      if (state.compare) state.rangeB = previousRange(state.rangeA);
      renderAll();
    }
  };
  $('side-start').addEventListener('change', onSideDate);
  $('side-end').addEventListener('change', onSideDate);
  setTab(activeTab);
}

/** 메뉴바 · 분석 기간 표시를 지금 상태에 맞춤 */
function syncSidePeriod() {
  pressed($('side-preset'), state.preset);
  pressed($('analytics-preset'), state.preset);
  const start = $<HTMLInputElement>('side-start');
  const end = $<HTMLInputElement>('side-end');
  start.min = end.min = firstActiveDate();
  start.max = end.max = lastDate();
  start.value = state.rangeA.start;
  end.value = state.rangeA.end;
}

function buildControls() {
  buildNav();
  buildColumnControls();
  buildWatchControls();
  segButtons($('preset-seg'), PRESETS, (id) => applyPreset(id as Preset));

  $('return-mode').addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest('button');
    if (!b?.dataset.mode) return;
    state.mode = b.dataset.mode as ReturnMode;
    renderTrendSection();
  });

  const onDate = () => {
    const a = { start: $<HTMLInputElement>('a-start').value, end: $<HTMLInputElement>('a-end').value };
    if (a.start && a.end && a.start <= a.end) {
      state.rangeA = a;
      state.preset = null;
    }
    const b = { start: $<HTMLInputElement>('b-start').value, end: $<HTMLInputElement>('b-end').value };
    if (b.start && b.end && b.start <= b.end) state.rangeB = b;
    renderAll();
  };
  for (const id of ['a-start', 'a-end', 'b-start', 'b-end']) $(id).addEventListener('change', onDate);

  $<HTMLInputElement>('compare-toggle').addEventListener('change', (e) => {
    state.compare = (e.target as HTMLInputElement).checked;
    if (state.compare) state.rangeB = previousRange(state.rangeA);
    renderTrendSection();
  });
  $('b-prev').addEventListener('click', () => {
    state.rangeB = previousRange(state.rangeA);
    renderTrendSection();
  });
  $('b-lastyear').addEventListener('click', () => {
    state.rangeB = lastYearRange(state.rangeA);
    renderTrendSection();
  });

  $('theme-toggle').addEventListener('click', () => {
    const dark = document.documentElement.dataset.theme
      ? document.documentElement.dataset.theme === 'dark'
      : window.matchMedia('(prefers-color-scheme: dark)').matches;
    const next = dark ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem('theme', next);
    } catch {
      /* 무시 */
    }
    updateThemeLabel();
    renderAll();
  });

  // 동기화 메뉴 (PC 드롭다운 · 모바일 바텀시트)
  const menu = $('sync-menu');
  const backdrop = $('menu-backdrop');
  const btn = $('sync-btn');
  const setMenu = (open: boolean) => {
    menu.hidden = !open;
    backdrop.hidden = !open;
    btn.setAttribute('aria-expanded', String(open));
    if (open && window.innerWidth >= 720) {
      const r = btn.getBoundingClientRect();
      menu.style.top = `${Math.round(r.bottom + 8)}px`;
      menu.style.right = `${Math.max(12, Math.round(window.innerWidth - r.right))}px`;
    } else {
      menu.style.top = '';
      menu.style.right = '';
    }
    if (open) (menu.querySelector('button:not([hidden])') as HTMLElement | null)?.focus();
  };
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    setMenu(menu.hidden);
  });
  backdrop.addEventListener('click', () => setMenu(false));
  document.addEventListener('click', (e) => {
    if (!menu.hidden && !menu.contains(e.target as Node)) setMenu(false);
  });
  menu.addEventListener('keydown', (e) => {
    const items = [...menu.querySelectorAll<HTMLButtonElement>('button:not([hidden])')];
    const i = items.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'Escape') {
      setMenu(false);
      btn.focus();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
    }
  });
  $('menu-sync').addEventListener('click', () => {
    setMenu(false);
    void runSync();
  });
  $('side-sync').addEventListener('click', () => void runSync());
  $('quick-sync-btn').addEventListener('click', () => void runSync());
  $('live-btn').addEventListener('click', () => setLiveMode(!liveMode));
  $('menu-excel').addEventListener('click', () => {
    setMenu(false);
    void pickExcel('import');
  });
  $('menu-photo').addEventListener('click', () => {
    setMenu(false);
    pickPhotos();
  });
  $('holding-photo').addEventListener('click', () => pickPhotos());
  $<HTMLInputElement>('photo-input').addEventListener('change', async (e) => {
    const input = e.target as HTMLInputElement;
    const files = [...(input.files ?? [])];
    input.value = '';
    if (files.length) await updateFromPhotos(files);
  });
  $('instruments-btn').addEventListener('click', () => {
    setMenu(false);
    void updateInstrumentList();
  });
  $('menu-export').addEventListener('click', () => {
    setMenu(false);
    void exportExcel();
  });
  $('menu-clear').addEventListener('click', () => {
    setMenu(false);
    confirmClearData();
  });

  $<HTMLInputElement>('excel-input').addEventListener('change', async (e) => {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    await onPicked(new Uint8Array(await file.arrayBuffer()), file.name, null);
  });

  // 그룹 도구
  $('group-add').addEventListener('click', () => dialogNewGroup());
  $('stock-add').addEventListener('click', () => addStockDialog(null));
  $('holding-add').addEventListener('click', () => dialogHolding(undefined, null));
  $('cash-edit').addEventListener('click', () => dialogCash(holdAccount === 'ALL' ? null : holdAccount));

  // 그룹 표 줄 클릭 → 상세 펼치기
  $('group-table').addEventListener('click', (e) => {
    const tr = (e.target as HTMLElement).closest<HTMLTableRowElement>('tr[data-group]');
    if (!tr) return;
    const id = tr.dataset.group!;
    state.selectedGroup = state.selectedGroup === id ? null : id;
    renderAllocation();
  });
  $('group-table').addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && (e.target as HTMLElement).matches('tr[data-group]')) {
      e.preventDefault();
      (e.target as HTMLElement).click();
    }
  });

  // 상세 · 보유종목 표의 버튼들 (이벤트 위임)
  document.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-act]');
    if (!b) return;
    const { act, key, group } = b.dataset;
    if (act === 'edit-stock' && key) dialogEditStock(key);
    if (act === 'ungroup' && key) mutate(() => assignStock(store, key, null));
    if (act === 'delete-stock' && key) confirmDeleteStock(key);
    if (act === 'rename-group' && group) dialogRenameGroup(group);
    if (act === 'delete-group' && group) confirmDeleteGroup(group);
    if (act === 'up-group' && group) mutate(() => moveGroup(store, group, -1));
    if (act === 'down-group' && group) mutate(() => moveGroup(store, group, 1));
    if (act === 'add-to-group' && group) dialogAddToGroup(group);
    if (act === 'new-stock-in-group' && group) addStockDialog(group);
    if (act === 'pick-excel-fallback') $<HTMLInputElement>('excel-input').click();
    if (act === 'save-pick') void pickSaveTarget();
    if (act === 'save-download' && pendingOut && excelBook) {
      downloadExcel(pendingOut, excelBook.fileName);
      showNote(`${excelBook.fileName}을(를) 내려받았습니다. 구글 드라이브의 원본과 바꿔 주세요.`);
      pendingOut = null;
    }
    const { account } = b.dataset;
    if (act === 'edit-holding' && key && account) dialogHolding({ account, key }, null);
    if (act === 'delete-holding' && key && account) confirmDeleteHolding(account, key);
    if (act === 'jump-account' && account) {
      holdAccount = account;
      renderHoldings();
      setTab('holdings');
    }
  });

  // 모바일 보유 종목 카드 탭 → 수정 다이얼로그
  $('hold-cards').addEventListener('click', (e) => {
    if ((e.target as HTMLElement).closest('button')) return;
    const card = (e.target as HTMLElement).closest<HTMLElement>('.stock-card[data-key]');
    if (!card) return;
    const key = card.dataset.key!;
    const acc = card.dataset.account ?? '';
    if (excelBook && model.source === 'excel') dialogHolding({ account: acc, key }, null);
    else dialogEditStock(key);
  });
}

function updateAsofLabel() {
  const synced = excelBook?.holdings.syncedAt;
  const quoted = excelBook?.holdings.asOf;
  const watchQuoted = excelBook?.watchlist.quotedAt;
  const latestTime = [quoted, activeTab === 'watchlist' ? watchQuoted : undefined].filter(Boolean).sort().at(-1);
  const isLiveQuote = Boolean(latestTime && (!synced || latestTime > synced));
  const asofEl = $('asof');
  if (model.source === 'dummy') {
    asofEl.textContent = `샘플 데이터 · ${model.asOf} 기준`;
    return;
  }
  const timePart = isLiveQuote
    ? `<span class="asof-live">${escapeHtml(liveTimeLabel(latestTime!))} 시세</span>`
    : synced
      ? `<span class="asof-live">${escapeHtml(timeLabel(synced))} 동기화</span>`
      : model.updatedAt
        ? `${escapeHtml(model.updatedAt.slice(0, 10))} 불러옴`
        : '';
  const tail = [escapeHtml(excelBook?.fileName ?? model.sourceLabel), `${escapeHtml(model.asOf)} 기준`].filter(Boolean).join(' · ');
  asofEl.innerHTML = timePart ? `${timePart} · ${tail}` : tail;
}

function buildSourceControls() {
  const synced = excelBook?.holdings.syncedAt;
  updateAsofLabel();
  const canLive = Boolean(excelBook && loadSyncSettings()?.token);
  $('live-btn').hidden = !canLive;
  setLiveBadgeState($('live-btn'), !liveMode ? 'off' : isQuoteTab(activeTab) ? 'active' : 'idle');
  $('menu-clear').hidden = model.source === 'dummy';
  $('more-clear-row').hidden = model.source === 'dummy';
  const syncText = loadSyncSettings()
    ? `NH 계좌 잔고 · 모든 종목 현재가${synced ? ` · 마지막 ${timeLabel(synced)}` : ''}`
    : '엑셀 "설정" 시트에 중계 서버 주소 · 접속 토큰이 필요합니다';
  $('sync-state').textContent = syncText;
  $('more-sync-sub').textContent = syncText;
  $('more-excel-sub').textContent = excelBook ? `불러온 파일: ${excelBook.fileName}` : '주식.xlsx 읽기 (브라우저 안에서만 처리)';
  $('side-sync-state').textContent = !excelBook
    ? '엑셀을 먼저 불러오세요'
    : synced
      ? `마지막 ${timeLabel(synced)}`
      : loadSyncSettings()
        ? 'NH 잔고 · 현재가 · 관심 종목 시세'
        : '중계 서버 설정이 필요합니다';
  const exportText = excelHandle ? `${excelHandle.name}에 바로 저장` : '보유종목 · 그룹 · 일별 / 월별 자산추이 시트를 넣은 엑셀 파일 저장';
  $('export-state').textContent = exportText;
  $('more-export-sub').textContent = exportText;
  updateThemeLabel();

  const accSeg = $('account-seg');
  accSeg.hidden = !model.accountFilter;
  if (model.accountFilter) {
    segButtons(accSeg, [{ id: 'ALL', label: '전체 계좌' }, ...model.accounts.map((a) => ({ id: a.id, label: a.name }))], (id) => {
      state.accountKey = id;
      state.selectedGroup = null;
      recomputeAccount();
      if (state.preset) applyPreset(state.preset);
      else renderAll();
      onFilterChanged();
    });
  }

  if (model.source === 'dummy') {
    showNote(
      `샘플 데이터입니다. 오른쪽 위 "마이데이터 동기화 → ① 엑셀 불러오기"로 내 데이터를 불러오면 실제 값으로 바뀝니다. 처음이라면 <a href="${import.meta.env.BASE_URL}template.xlsx" download>엑셀 양식 내려받기</a>`,
      false,
      true,
    );
  } else {
    $('source-note').hidden = true;
  }

  $('foot').textContent =
    model.source === 'dummy'
      ? '샘플 데이터는 종목 이름만 실제이고 가격 · 거래 · 배당은 모두 임의 값입니다.'
      : '불러온 엑셀 값과 그룹 설정은 이 브라우저에만 저장됩니다. 동기화는 설정한 내 중계 서버로만 요청합니다.';
}

function timeLabel(iso: string) {
  if (/T00:00(:00)?$/.test(iso) || /^\d{4}-\d{2}-\d{2}$/.test(iso)) return shortDate(iso.slice(0, 10)); // 엑셀 기준일 (시각 없음)
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso.slice(0, 10) : d.toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function liveTimeLabel(iso: string) {
  if (/T00:00(:00)?$/.test(iso) || /^\d{4}-\d{2}-\d{2}$/.test(iso)) return shortDate(iso.slice(0, 10));
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? timeLabel(iso) : d.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function showNote(html: string, error = false, raw = false) {
  const el = $('source-note');
  el.hidden = false;
  el.classList.toggle('error', error);
  if (raw) el.innerHTML = html;
  else el.textContent = html;
}

function updateThemeLabel() {
  const dark = document.documentElement.dataset.theme
    ? document.documentElement.dataset.theme === 'dark'
    : window.matchMedia('(prefers-color-scheme: dark)').matches;
  const el = document.getElementById('more-theme-sub');
  if (el) el.textContent = dark ? '현재 다크 모드 · 누르면 라이트로 전환' : '현재 라이트 모드 · 누르면 다크로 전환';
}

function restoreTheme() {
  try {
    const t = localStorage.getItem('theme');
    if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t;
  } catch {
    /* 무시 */
  }
  updateThemeLabel();
}

function applyPreset(p: Preset) {
  state.preset = p;
  state.rangeA = presetRange(p, firstActiveDate(), lastDate());
  if (state.compare) state.rangeB = previousRange(state.rangeA);
  renderAll();
}

/** 그룹 · 종목 변경 공통 처리: 저장 후 다시 그림 */
function mutate(fn: () => GroupStore) {
  store = fn();
  persist();
  renderAllocation();
  renderHoldings();
}

// ─── 렌더링 ──────────────────────────────────────────────────

function renderAll() {
  applyChartDefaults();
  pressed($('account-seg'), state.accountKey);
  renderKpis();
  renderTrendSection();
  renderYearly();
  renderDeposits();
  renderAllocation();
  renderStrategySection();
  renderDividendSection();
  renderHoldings();
  renderWatchlist();
  syncSidePeriod();
  syncNavItems();
}

function signed(n: number, text: string) {
  return `<span class="${tone(n)}">${arrow(n)} ${text}</span>`;
}

function renderKpis(diff?: TickDiff) {
  if (!diff?.totalDir) cancelHeroAnimation();
  const last = snaps.at(-1);
  if (!last) {
    $('kpis').innerHTML = '<div class="hero-card"><div class="hero-label">데이터가 없습니다</div></div>';
    return;
  }
  const prev = snaps.at(-2) ?? last;
  const change = last.value - prev.value - last.netFlow;
  const days = Math.max(1, (Date.parse(last.date) - Date.parse(firstActiveDate())) / 86_400_000);
  const annual = Math.pow(1 + last.twr, 365 / days) - 1;
  const years = yearlyReturns(snaps, state.accountKey === 'ALL' ? model.yearStarts : undefined, model.asOf);
  const thisYear = years.at(-1);
  const monthly = model.source === 'excel';

  const metrics = [
    { label: '투자 원금', value: won(last.principal), delta: `${firstActiveDate()}부터` },
    { label: '시간가중 (TWR)', value: `<span class="${tone(last.twr)}">${pctSigned(last.twr)}</span>`, delta: `연환산 ${pctSigned(annual)}` },
  ];
  if (thisYear) {
    metrics.push({
      label: `${thisYear.year}년 연초대비`,
      value: `<span class="${tone(thisYear.returnRate)}">${pctSigned(thisYear.returnRate)}</span>`,
      delta: model.goal !== null ? `목표 ${pct(model.goal, 0)} 대비 ${pctSigned(thisYear.returnRate - model.goal).replace('%', '%p')}` : `손익 ${wonSigned(thisYear.profit)}`,
    });
  }
  if (model.hasDividends) {
    const div = summarizeDividends(dividends(), last.date);
    metrics.push({ label: '최근 12개월 배당', value: won(div.trailing12m), delta: `평가금 대비 ${pct(div.trailing12m / last.value)}` });
  }

  let acctBar = '';
  if (excelBook && model.source === 'excel') {
    const totals = accountTotals(excelBook.holdings, model.usdKrw);
    const accs = holdingAccounts().filter((a) => totals[a] && totals[a].value + totals[a].cash > 0);
    if (accs.length) {
      acctBar = `<div class="home-accounts" aria-label="계좌별 바로가기">${accs
        .map((a) => {
          const v = totals[a].value + totals[a].cash;
          const accDir = diff?.accountDirs[a];
          const cls = accDir ? ` tick-pill-${accDir}` : '';
          return `<button type="button" class="acct-pill${cls}" data-act="jump-account" data-account="${escapeHtml(a)}"><span>${escapeHtml(a)}</span><strong>${wonShort(v)}</strong></button>`;
        })
        .join('')}</div>`;
    }
  }

  const pillTick = diff?.totalDir ? ` tick-pill-${diff.totalDir}` : '';
  $('kpis').innerHTML = `<div class="hero-card">
      <div class="hero-top">
        <div>
          <div class="hero-label">${monthly ? '내 총자산' : '총 평가금'}</div>
          <div class="hero-value" id="hero-value">${won(last.value)}</div>
          <div class="hero-profit-row">
            <span class="hero-pill ${tone(last.profit)}${pillTick}">${wonSigned(last.profit)} (${pctSigned(last.simpleReturn)})</span>
            <span class="hero-delta">${monthly ? shortDate(prev.date) : '전일'} 대비 ${signed(change, wonSigned(change))}</span>
          </div>
        </div>
      </div>
      <div class="hero-metrics">${metrics
        .map((m) => `<div class="hero-metric"><div class="label">${m.label}</div><div class="value">${m.value}</div><div class="delta">${m.delta}</div></div>`)
        .join('')}</div>
    </div>${acctBar}`;

  if (diff?.totalDir && diff.totalFrom !== null && diff.totalTo !== null) {
    animateHeroValue($('hero-value'), diff.totalFrom, diff.totalTo, diff.totalDir, won);
  }
}

/** 자산 추이용 스냅샷: 전체, 또는 고른 계좌들의 합 */
function trendSnaps(): DailySnapshot[] {
  if (!trendAccounts.length || !model.accountSnapshots) return snaps;
  return model.accountSnapshots(trendAccounts);
}

function renderTrendAccounts() {
  const list = model.trendAccounts ?? [];
  const row = $('trend-accounts-row');
  row.hidden = !list.length || !model.accountSnapshots;
  trendAccounts = trendAccounts.filter((a) => list.includes(a));
  if (row.hidden) {
    $('trend-accounts-note').hidden = true;
    return;
  }
  const box = $('trend-accounts');
  box.innerHTML = [{ id: '', label: '전체 계좌' }, ...list.map((a) => ({ id: a, label: a }))]
    .map((i) => `<button type="button" data-acc="${escapeHtml(i.id)}" aria-pressed="${i.id ? trendAccounts.includes(i.id) : !trendAccounts.length}">${escapeHtml(i.label)}</button>`)
    .join('');
  box.onclick = (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-acc]');
    if (!b) return;
    const a = b.dataset.acc!;
    if (!a) trendAccounts = [];
    else trendAccounts = trendAccounts.includes(a) ? trendAccounts.filter((x) => x !== a) : [...trendAccounts, a];
    // 모든 계좌를 고르면 '전체'와 같으므로 전체로
    if (trendAccounts.length === list.length) trendAccounts = [];
    renderTrendSection();
  };
}

function renderTrendSection() {
  const { rangeA, rangeB, compare, mode } = state;
  renderTrendAccounts();
  const snaps = trendSnaps();
  const note = $('trend-accounts-note');
  note.hidden = !trendAccounts.length;
  if (trendAccounts.length) {
    const first = snaps[0]?.date;
    note.textContent = snaps.length < 2
      ? `${trendAccounts.join(' + ')}: 계좌별 기록이 아직 ${snaps.length}일뿐입니다. 동기화 · 사진 업데이트 · 편집할 때마다 그날 값이 쌓입니다 (원금은 입금내역 기준).`
      : `${trendAccounts.join(' + ')}: 계좌별 기록이 있는 ${first}부터 표시합니다 (원금은 입금내역 기준).`;
  }
  pressed($('preset-seg'), state.preset);
  pressed($('return-mode'), mode, 'mode');
  const min = firstActiveDate();
  const max = lastDate();
  for (const id of ['a-start', 'a-end', 'b-start', 'b-end']) {
    const el = $<HTMLInputElement>(id);
    el.min = id.startsWith('a') ? min : (snaps[0]?.date ?? min);
    el.max = max;
  }
  $<HTMLInputElement>('a-start').value = rangeA.start;
  $<HTMLInputElement>('a-end').value = rangeA.end;
  $<HTMLInputElement>('b-start').value = rangeB.start;
  $<HTMLInputElement>('b-end').value = rangeB.end;
  $('compare-row').hidden = !compare;
  $('compare-panel').hidden = !compare;

  $('trend-legend').innerHTML = [
    `<span class="item"><span class="swatch line" style="background:${token('--value-line')}"></span>${model.source === 'excel' && !trendAccounts.length ? '총자산 (월말)' : '평가금'}</span>`,
    `<span class="item"><span class="swatch" style="background:${token('--principal-fill')};border:2px solid ${token('--principal')}"></span>원금</span>`,
    `<span class="item"><span class="swatch" style="background:${token('--up-fill')}"></span>수익금 (+)</span>`,
    `<span class="item"><span class="swatch" style="background:${token('--down-fill')}"></span>손실 (−)</span>`,
    `<span class="item"><span class="swatch line" style="background:${token('--text-secondary')}"></span>${mode === 'twr' ? '시간가중수익률' : '단순 수익률'} (아래)</span>`,
  ].join('');

  const inA = snaps.filter((s) => s.date >= rangeA.start && s.date <= rangeA.end);
  charts.trend = renderTrend($<HTMLCanvasElement>('value-chart'), $<HTMLCanvasElement>('return-chart'), inA, mode, charts.trend);

  const txs = dividends();
  const a = periodStats(snaps, txs, rangeA.start, rangeA.end);
  if (!compare) {
    $('period-stats').innerHTML = statsStrip(a);
    charts.compare?.destroy();
    charts.compare = undefined;
    return;
  }
  const b = periodStats(snaps, txs, rangeB.start, rangeB.end);
  $('period-stats').innerHTML = compareTable(a, b);
  $('compare-legend').innerHTML = [
    `<span class="item"><span class="swatch line" style="background:${token('--series-1')}"></span>기간 A ${rangeA.start} ~ ${rangeA.end}</span>`,
    `<span class="item"><span class="swatch line" style="background:${token('--series-2')}"></span>기간 B ${rangeB.start} ~ ${rangeB.end}</span>`,
  ].join('');
  charts.compare = renderCompare(
    $<HTMLCanvasElement>('compare-chart'),
    rebasedReturns(snaps, rangeA.start, rangeA.end),
    rebasedReturns(snaps, rangeB.start, rangeB.end),
    charts.compare,
  );
}

function statsStrip(s: PeriodStats) {
  const cells = [
    { label: '기간 수익금', value: signed(s.periodProfit, wonSigned(s.periodProfit)) },
    { label: '기간 수익률 (TWR)', value: signed(s.twr, pctSigned(s.twr)) },
    { label: '기간 순입금', value: wonSigned(s.netFlow) },
    ...(model.hasDividends ? [{ label: '기간 배당', value: won(s.dividends) }] : []),
    { label: '자산 변화', value: `${wonShort(s.startValue)} → ${wonShort(s.endValue)}` },
  ];
  return `<div class="stats" style="--cols:${cells.length}">${cells.map((c) => `<div><div class="label">${c.label}</div><div class="value">${c.value}</div></div>`).join('')}</div>`;
}

function compareTable(a: PeriodStats, b: PeriodStats) {
  const rows: { label: string; a: number; b: number; fmt: (n: number) => string; colored?: boolean; diff?: (a: number, b: number) => string }[] = [
    { label: '기간 수익금', a: a.periodProfit, b: b.periodProfit, fmt: wonSigned, colored: true },
    { label: '기간 수익률 (TWR)', a: a.twr, b: b.twr, fmt: pctSigned, colored: true, diff: (x, y) => `${(x - y) * 100 > 0 ? '+' : ''}${((x - y) * 100).toFixed(2)}%p` },
    { label: '기간 순입금', a: a.netFlow, b: b.netFlow, fmt: wonSigned },
    ...(model.hasDividends ? [{ label: '기간 배당', a: a.dividends, b: b.dividends, fmt: won }] : []),
    { label: '시작 원금', a: a.startPrincipal, b: b.startPrincipal, fmt: won },
    { label: '종료 원금', a: a.endPrincipal, b: b.endPrincipal, fmt: won },
    { label: '시작 자산', a: a.startValue, b: b.startValue, fmt: won },
    { label: '종료 자산', a: a.endValue, b: b.endValue, fmt: won },
  ];
  const cell = (n: number, r: (typeof rows)[number]) => (r.colored ? signed(n, r.fmt(n)) : r.fmt(n));
  return `<div class="table-wrap" style="margin-top:14px"><table class="data">
    <thead><tr><th>항목</th><th><span class="tag tag-a">기간 A</span><br>${a.start} ~ ${a.end}</th><th><span class="tag tag-b">기간 B</span><br>${b.start} ~ ${b.end}</th><th>차이 (A − B)</th></tr></thead>
    <tbody>${rows
      .map((r) => `<tr><td>${r.label}</td><td>${cell(r.a, r)}</td><td>${cell(r.b, r)}</td><td>${r.diff ? r.diff(r.a, r.b) : wonSigned(r.a - r.b)}</td></tr>`)
      .join('')}</tbody></table></div>`;
}

// ─── 연도별 수익률 ───────────────────────────────────────────

function renderYearAccounts() {
  const list = model.trendAccounts ?? [];
  const row = $('year-accounts-row');
  row.hidden = !list.length || !model.accountSnapshots;
  yearAccounts = yearAccounts.filter((a) => list.includes(a));
  if (row.hidden) return;
  const box = $('year-accounts');
  box.innerHTML = [{ id: '', label: '전체 계좌' }, ...list.map((a) => ({ id: a, label: a }))]
    .map((i) => `<button type="button" data-acc="${escapeHtml(i.id)}" aria-pressed="${i.id ? yearAccounts.includes(i.id) : !yearAccounts.length}">${escapeHtml(i.label)}</button>`)
    .join('');
  box.onclick = (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-acc]');
    if (!b) return;
    const a = b.dataset.acc!;
    if (!a) yearAccounts = [];
    else yearAccounts = yearAccounts.includes(a) ? yearAccounts.filter((x) => x !== a) : [...yearAccounts, a];
    if (yearAccounts.length === list.length) yearAccounts = [];
    renderYearly();
  };
}

function visibleChartYears(available: number[]): number[] {
  if (!available.length) return [];
  if (yearPreset === '3y') return available.slice(-3);
  if (yearPreset === '5y') return available.slice(-5);
  if (yearPreset === 'all') return available;
  const picked = available.filter((y) => selectedYears.has(y));
  return picked.length ? picked : available.slice(-3);
}

function renderYearly() {
  renderYearAccounts();
  const useAccounts = yearAccounts.length > 0 && !!model.accountSnapshots;
  const ySnaps = useAccounts ? model.accountSnapshots!(yearAccounts) : snaps;
  const rows = yearlyReturns(ySnaps, !useAccounts && state.accountKey === 'ALL' ? model.yearStarts : undefined, model.asOf);
  const goal = useAccounts ? null : model.goal;
  const maxAbs = Math.max(0.0001, ...rows.map((r) => Math.abs(r.returnRate)));

  const withMonths = rows.filter((r) => r.months.length);
  const availYears = withMonths.map((r) => r.year);
  const shownYears = visibleChartYears(availYears);
  const shownSet = new Set(shownYears);
  const defaultFocus = withMonths.find((r) => r.inProgress)?.year ?? shownYears.at(-1) ?? null;
  if (focusYear !== null && !shownSet.has(focusYear)) focusYear = null;
  const activeFocus = focusYear ?? defaultFocus;

  const tableEl = $('year-table');
  tableEl.innerHTML = `<thead><tr><th>연도</th><th>연초 자산</th><th>연중 순입금</th><th>연말 자산</th><th>손익</th><th>연초대비 수익률</th>${goal !== null ? '<th>목표 대비</th>' : ''}</tr></thead>
    <tbody>${[...rows]
      .reverse()
      .map(
        (r) => `<tr data-year="${r.year}" class="${r.year === focusYear ? 'year-focus' : ''}" title="누르면 이 연도 곡선을 강조합니다">
          <td><b>${r.year}</b>${r.inProgress ? ' <span class="chip">진행 중</span>' : ''}</td>
          <td>${wonShort(r.start)}</td>
          <td>${r.flow ? (r.flow > 0 ? '+' : '') + wonShort(r.flow) : '-'}</td>
          <td>${wonShort(r.end)}</td>
          <td>${signed(r.profit, wonShort(r.profit))}</td>
          <td>${signed(r.returnRate, pctSigned(r.returnRate))}<span class="bar-cell"><span class="${tone(r.returnRate)}-bg" style="width:${(Math.abs(r.returnRate) / maxAbs) * 100}%"></span></span></td>
          ${goal !== null ? `<td>${r.returnRate >= goal ? '<span class="chip ok">달성</span>' : `<span class="muted">${((r.returnRate - goal) * 100).toFixed(1)}%p</span>`}</td>` : ''}
        </tr>`,
      )
      .join('')}</tbody>`;
  tableEl.onclick = (e) => {
    const tr = (e.target as HTMLElement).closest<HTMLTableRowElement>('tr[data-year]');
    if (!tr) return;
    const y = Number(tr.dataset.year);
    if (!availYears.includes(y)) return;
    if (focusYear === y) {
      focusYear = null;
    } else {
      focusYear = y;
      if (!shownSet.has(y)) {
        selectedYears = new Set([...shownYears, y]);
        yearPreset = 'custom';
      }
    }
    renderYearly();
  };

  // 최근 3년 / 5년 / 전체 프리셋 (4개년 이상일 때만 표시)
  const presetEl = $('ytd-preset');
  presetEl.hidden = availYears.length <= 3;
  if (!presetEl.hidden) {
    const presets: { id: YearPreset; label: string }[] = [
      { id: '3y', label: '최근 3년' },
      ...(availYears.length > 5 ? [{ id: '5y' as const, label: '최근 5년' }] : []),
      { id: 'all', label: `전체 ${availYears.length}년` },
    ];
    segButtons(presetEl, presets, (id) => {
      yearPreset = id as YearPreset;
      selectedYears = new Set(visibleChartYears(availYears));
      focusYear = null;
      renderYearly();
    });
    pressed(presetEl, yearPreset === 'custom' ? null : yearPreset);
  }

  const allYears = rows.map((r) => r.year);
  const colorOf = (y: number) => {
    const i = allYears.indexOf(y);
    return i >= 0 && i < 8 ? token(`--series-${i + 1}`) : token('--series-other');
  };
  const shownRows = withMonths.filter((r) => shownSet.has(r.year));
  const series = shownRows.map((r) => ({
    year: r.year,
    color: colorOf(r.year),
    points: r.months,
    emphasis: (shownRows.length <= 1 || r.year === activeFocus ? 'focus' : 'context') as 'focus' | 'context',
  }));

  const legendEl = $('ytd-legend');
  legendEl.innerHTML =
    withMonths
      .map((r) => {
        const on = shownSet.has(r.year);
        const focused = on && r.year === activeFocus;
        return `<button type="button" class="year-chip${focused ? ' focused' : ''}" data-y="${r.year}" aria-pressed="${on}" title="${on ? '누르면 차트에서 숨김' : '누르면 차트에 표시'}"><span class="swatch line" style="background:${colorOf(r.year)}"></span>${r.year}년</button>`;
      })
      .join('') +
    (goal !== null ? `<span class="item"><span class="swatch line dashed"></span>목표 ${pct(goal, 0)}</span>` : '');
  legendEl.onclick = (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-y]');
    if (!b) return;
    const y = Number(b.dataset.y);
    const next = new Set(shownYears);
    if (next.has(y)) {
      if (next.size <= 1) return; // 최소 1개 연도는 유지
      next.delete(y);
      if (focusYear === y) focusYear = null;
    } else {
      next.add(y);
    }
    selectedYears = next;
    yearPreset = next.size === availYears.length ? 'all' : 'custom';
    renderYearly();
  };

  charts.ytd = renderYtd($<HTMLCanvasElement>('ytd-chart'), series, goal, charts.ytd);
  const noMonthly = rows.filter((r) => !r.months.length).map((r) => r.year);
  $('ytd-note').textContent = noMonthly.length
    ? `${noMonthly.join(', ')}년은 월별 자산 기록이 없어 연간 수익률만 표에 표시합니다.`
    : availYears.length > 1
      ? `${activeFocus}년 선을 굵게 강조했습니다 · 연도 칩으로 표시 ON/OFF, 표 행을 누르면 해당 연도를 강조합니다.`
      : '';
}

// ─── 계좌별 입금 ─────────────────────────────────────────────

function renderDeposits() {
  const dep = model.deposits;
  const card = $('deposit-card');
  card.hidden = !dep || !dep.rows.length;
  if (!dep || !dep.rows.length) {
    charts.dep?.destroy();
    charts.dep = undefined;
    return;
  }
  const { rangeA } = state;
  const n = dep.accounts.length;
  const sumBy = (rows: typeof dep.rows) => {
    const t = Array(n).fill(0) as number[];
    for (const r of rows) r.amounts.forEach((a, i) => (t[i] += a));
    return t;
  };
  const totals = sumBy(dep.rows);
  const inRange = dep.rows.filter((r) => r.date >= rangeA.start && r.date <= rangeA.end);
  const rangeTotals = sumBy(inRange);
  const year = model.asOf.slice(0, 4);
  const yearTotal = sumBy(dep.rows.filter((r) => r.date.startsWith(year))).reduce((a, b) => a + b, 0);
  const grand = totals.reduce((a, b) => a + b, 0);
  const lastIn = (i: number) => [...dep.rows].reverse().find((r) => r.amounts[i] !== 0)?.date ?? '-';
  const color = (i: number) => (i < 8 ? token(`--series-${i + 1}`) : token('--series-other'));
  const latest = dep.rows.at(-1)!;
  const latestSum = latest.amounts.reduce((a, b) => a + b, 0);

  $('dep-kpis').innerHTML = [
    { label: '누적 순입금', value: won(grand) },
    { label: `${year}년 순입금`, value: wonSigned(yearTotal) },
    { label: '선택 기간 순입금', value: wonSigned(rangeTotals.reduce((a, b) => a + b, 0)) },
    { label: `최근 기록 (${latest.date})`, value: wonSigned(latestSum) },
  ]
    .map((k) => `<div><div class="label">${k.label}</div><div class="value">${k.value}</div></div>`)
    .join('');

  $('dep-table').innerHTML = `<thead><tr><th>계좌</th><th>누적 순입금</th><th>비중</th><th>선택 기간</th><th>마지막 입금</th></tr></thead>
    <tbody>${dep.accounts
      .map(
        (a, i) => `<tr>
          <td><span class="name"><span class="swatch" style="background:${color(i)}"></span>${escapeHtml(a)}</span></td>
          <td>${won(totals[i])}</td>
          <td>${grand ? pct(totals[i] / grand, 1) : '-'}</td>
          <td>${rangeTotals[i] ? wonSigned(rangeTotals[i]) : '-'}</td>
          <td>${lastIn(i)}</td></tr>`,
      )
      .join('')}</tbody>
    <tfoot><tr><td>합계</td><td>${won(grand)}</td><td>100%</td><td>${wonSigned(rangeTotals.reduce((a, b) => a + b, 0))}</td><td></td></tr></tfoot>`;

  // 월별 막대 (선택 기간)
  const months: string[] = [];
  const first = (inRange[0]?.date ?? rangeA.start).slice(0, 7);
  const last = rangeA.end.slice(0, 7);
  for (let d = new Date(`${first}-01T00:00:00Z`); d.toISOString().slice(0, 7) <= last; d.setUTCMonth(d.getUTCMonth() + 1)) months.push(d.toISOString().slice(0, 7));
  const byMonth = new Map<string, number[]>();
  for (const r of inRange) {
    const m = r.date.slice(0, 7);
    const row = byMonth.get(m) ?? (Array(n).fill(0) as number[]);
    r.amounts.forEach((a, i) => (row[i] += a));
    byMonth.set(m, row);
  }
  const series = dep.accounts
    .map((name, i) => ({ name, color: color(i), data: months.map((m) => byMonth.get(m)?.[i] ?? 0) }))
    .filter((s) => s.data.some((v) => v !== 0));
  $('dep-legend').innerHTML = series.map((s) => `<span class="item"><span class="swatch" style="background:${s.color}"></span>${escapeHtml(s.name)}</span>`).join('');
  charts.dep = renderDepositChart($<HTMLCanvasElement>('dep-chart'), months, series, charts.dep);

  $('dep-log-summary').textContent = `입금 기록 ${dep.rows.length}건 보기`;
  $('dep-log-table').innerHTML = `<thead><tr><th>날짜</th>${dep.accounts.map((a) => `<th>${escapeHtml(a)}</th>`).join('')}<th>합계</th></tr></thead>
    <tbody>${[...dep.rows]
      .reverse()
      .map((r) => `<tr><td>${r.date}</td>${r.amounts.map((a) => `<td>${a ? wonShort(a) : ''}</td>`).join('')}<td>${wonShort(r.amounts.reduce((x, y) => x + y, 0))}</td></tr>`)
      .join('')}</tbody>`;
}

// ─── 그룹별 비중 ─────────────────────────────────────────────

function dimKey(p: Position, dim: string): string {
  if (dim === 'account') return p.accountId ? accountName(p.accountId) : '직접 추가';
  return p.attrs[dim] ?? '기타';
}

interface AllocRow {
  id: string;
  name: string;
  value: number;
  cost: number;
  profit: number;
  returnRate: number;
  weight: number;
  count: number;
  color: string;
  /** 소속 종목 모두 현재가를 모름 → 손익 표시 안 함 */
  unpriced?: boolean;
}

function customColor(id: string): string {
  if (id === CASH_ID) return token('--series-cash');
  if (id === UNGROUPED_ID) return token('--series-other');
  const i = store.groups.findIndex((g) => g.id === id);
  return i >= 0 && i < 8 ? token(`--series-${i + 1}`) : token('--series-other');
}

function dimensionRows(ps: Position[], dim: string): AllocRow[] {
  const cash = model.cash(accountIds());
  const map = new Map<string, { value: number; cost: number; count: number; priced: number }>();
  const add = (k: string, v: number, c: number, n: number, priced = 0) => {
    const r = map.get(k) ?? { value: 0, cost: 0, count: 0, priced: 0 };
    r.value += v;
    r.cost += c;
    r.count += n;
    r.priced += priced;
    map.set(k, r);
  };
  for (const p of ps) add(dimKey(p, dim), p.valueKRW, p.costKRW, 1, p.price === null ? 0 : 1);
  for (const [id, c] of Object.entries(cash)) if (Math.round(c)) add(dim === 'account' ? accountName(id) : '현금', c, c, 0);
  const total = [...map.values()].reduce((s, r) => s + r.value, 0) || 1;
  const order = dimColorOrder[dim] ?? [];
  return [...map]
    .map(([k, r]) => {
      const i = order.indexOf(k);
      return {
        id: k,
        name: k,
        ...r,
        profit: r.value - r.cost,
        returnRate: r.cost > 0 ? (r.value - r.cost) / r.cost : 0,
        weight: r.value / total,
        unpriced: r.count > 0 && r.priced === 0,
        color: k === '현금' ? token('--series-cash') : i >= 0 && i < 8 ? token(`--series-${i + 1}`) : token('--series-other'),
      };
    })
    .sort((a, b) => b.value - a.value);
}

function renderAllocation() {
  const dims = [{ id: CUSTOM, label: '내 그룹' }, ...model.dimensions];
  if (!dims.some((d) => d.id === state.groupDim)) state.groupDim = CUSTOM;
  segButtons($('group-seg'), dims, (id) => {
    state.groupDim = id;
    state.selectedGroup = null;
    renderAllocation();
  });
  pressed($('group-seg'), state.groupDim);

  const ps = positions();
  const custom = state.groupDim === CUSTOM;
  $('group-toolbar').hidden = !custom;
  $('stock-add').textContent = excelBook ? '+ 종목 추가' : '+ 종목 직접 추가';
  const empty = ps.length === 0;
  $('alloc-body').hidden = empty;
  $('alloc-empty').hidden = !empty;
  $('alloc-empty').textContent = custom
    ? `보유 종목 정보가 아직 없습니다. "② 최신 정보 가져오기"나 보유 종목 표의 "+ 종목 추가"로 채우면 그룹별 비중을 볼 수 있습니다.${store.groups.length ? ` (그룹: ${store.groups.map((g) => g.name).join(', ')})` : ''}`
    : '보유 종목 정보가 아직 없습니다. "② 최신 정보 가져오기" 후 표시됩니다.';
  const unpriced = ps.filter((p) => p.price === null).length;
  $('alloc-note').textContent = unpriced ? `현재가 미입력 ${unpriced}종목은 매입가로 계산` : '';

  let rows: AllocRow[];
  let customRows: CustomGroupRow[] = [];
  if (custom) {
    customRows = customGroupRows(ps, store, cashTotal());
    rows = customRows.map((r) => ({
      ...r,
      count: r.members.length,
      color: customColor(r.id),
      unpriced: r.members.length > 0 && r.members.every((m) => m.price === null),
    }));
  } else {
    rows = dimensionRows(ps, state.groupDim);
  }
  const chartRows = rows.filter((r) => r.value > 0);
  charts.donut = renderDonut(
    $<HTMLCanvasElement>('alloc-chart'),
    chartRows.map((r) => r.name),
    chartRows.map((r) => r.value),
    chartRows.map((r) => r.color),
    charts.donut,
  );

  const total = rows.reduce((s, r) => s + r.value, 0);
  const totalCost = rows.reduce((s, r) => s + r.cost, 0);
  const isCashLike = (r: AllocRow) => r.id === CASH_ID || r.name === '현금';
  $('group-table').innerHTML = `<thead><tr><th>그룹</th><th>비중</th><th>평가금</th><th title="보유 종목의 평가금 − 매입원가 (실현손익 · 배당 제외)">평가손익</th><th>수익률</th></tr></thead>
    <tbody>${rows
      .map((r) => {
        const clickable = custom && !isCashLike(r);
        const open = state.selectedGroup === r.id;
        return `<tr ${clickable ? `data-group="${escapeHtml(r.id)}" tabindex="0" class="clickable${open ? ' open' : ''}" aria-expanded="${open}"` : ''}>
          <td><span class="name">${clickable ? `<span class="caret">${open ? '▾' : '▸'}</span>` : ''}<span class="swatch" style="background:${r.color}"></span>${escapeHtml(r.name)}${r.count ? `<span class="code">${r.count}종목</span>` : ''}</span></td>
          <td>${pct(r.weight, 1)}</td><td>${won(r.value)}</td>
          <td>${isCashLike(r) || !r.count || r.unpriced ? '-' : signed(r.profit, wonSigned(r.profit))}</td>
          <td>${isCashLike(r) || !r.count || r.unpriced ? '-' : signed(r.returnRate, pctSigned(r.returnRate))}</td></tr>`;
      })
      .join('')}</tbody>
    <tfoot><tr><td>합계</td><td>100%</td><td>${won(total)}</td><td>${ps.every((p) => p.price === null) ? '-' : signed(total - totalCost, wonSigned(total - totalCost))}</td><td></td></tr></tfoot>`;

  renderGroupDetail(custom ? customRows.find((r) => r.id === state.selectedGroup) : undefined);
}

function priceCell(m: { price: number | null; currency: Currency; priceOverridden?: boolean }) {
  if (m.price === null) return '<span class="chip warn">미입력</span>';
  const t = m.currency === 'USD' ? `$${number(m.price)}` : won(m.price);
  return m.priceOverridden ? `${t} <span class="chip" title="직접 입력한 현재가">입력</span>` : t;
}

const unitPrice = (v: number, c: Currency) => (c === 'USD' ? `$${number(v)}` : won(v));

function renderGroupDetail(row: CustomGroupRow | undefined) {
  const el = $('group-detail');
  if (!row) {
    el.innerHTML = '';
    return;
  }
  const isUser = row.id !== UNGROUPED_ID;
  const idx = store.groups.findIndex((g) => g.id === row.id);
  const gid = escapeHtml(row.id);
  const color = customColor(row.id);
  const memberRow = (m: MemberRow) => `<tr>
      <td>${escapeHtml(m.name)}${m.manual ? ' <span class="chip">직접</span>' : ''}</td>
      <td>${pct(m.groupWeight, 1)}<span class="bar-cell"><span style="width:${m.groupWeight * 100}%;background:${color}"></span></span></td>
      <td>${pct(m.weight, 1)}</td>
      <td>${number(m.quantity)}</td>
      <td>${unitPrice(m.avgPrice, m.currency)}</td>
      <td>${priceCell(m)}</td>
      <td>${won(m.valueKRW)}</td>
      <td>${m.price === null ? '-' : signed(m.profitKRW, wonSigned(m.profitKRW))}</td>
      <td>${m.price === null ? '-' : signed(m.returnRate, pctSigned(m.returnRate))}</td>
      <td class="actions">
        <button type="button" class="mini" data-act="edit-stock" data-key="${escapeHtml(m.key)}">✎ 수정</button>
        ${isUser ? `<button type="button" class="mini" data-act="ungroup" data-key="${escapeHtml(m.key)}" title="그룹에서 빼기 (미분류로)">빼기</button>` : ''}
        ${m.manual ? `<button type="button" class="mini danger" data-act="delete-stock" data-key="${escapeHtml(m.key)}">삭제</button>` : ''}
      </td></tr>`;

  el.innerHTML = `<div class="detail" style="border-left-color:${color}">
    <div class="detail-head">
      <div>
        <h3><span class="swatch" style="background:${color}"></span>${escapeHtml(row.name)}</h3>
        <p class="hint">전체의 ${pct(row.weight, 1)} · ${won(row.value)} · ${row.members.length}종목</p>
      </div>
      <div class="detail-actions">
        ${
          isUser
            ? `<button type="button" class="btn primary" data-act="add-to-group" data-group="${gid}">+ 종목 추가</button>
               <button type="button" class="btn" data-act="rename-group" data-group="${gid}">이름 변경</button>
               <button type="button" class="btn icon" data-act="up-group" data-group="${gid}" ${idx <= 0 ? 'disabled' : ''} aria-label="그룹 순서 위로">▲</button>
               <button type="button" class="btn icon" data-act="down-group" data-group="${gid}" ${idx >= store.groups.length - 1 ? 'disabled' : ''} aria-label="그룹 순서 아래로">▼</button>
               <button type="button" class="btn danger" data-act="delete-group" data-group="${gid}">그룹 삭제</button>`
            : '<span class="hint">그룹이 없는 종목입니다. ✎ 수정에서 그룹을 지정하세요.</span>'
        }
      </div>
    </div>
    ${
      row.members.length
        ? `<div class="table-wrap"><table class="data">
            <thead><tr><th>종목</th><th>그룹 내 비중</th><th>전체 비중</th><th>수량</th><th>평균단가</th><th>현재가</th><th>평가금</th><th>평가손익</th><th>수익률</th><th></th></tr></thead>
            <tbody>${row.members.map(memberRow).join('')}</tbody></table></div>`
        : `<p class="empty">아직 종목이 없습니다. <button type="button" class="link" data-act="add-to-group" data-group="${gid}">보유 종목에서 추가</button> 또는 <button type="button" class="link" data-act="new-stock-in-group" data-group="${gid}">새 종목 직접 입력</button></p>`
    }
  </div>`;
}

// ─── 그룹 · 종목 대화상자 ─────────────────────────────────────

const groupOptions = () => [{ value: UNGROUPED_ID, label: UNGROUPED }, ...store.groups.map((g) => ({ value: g.id, label: g.name }))];
const groupNameOf = (key: string) => store.groups.find((g) => g.id === store.members[key])?.name ?? UNGROUPED;

function dialogNewGroup() {
  openForm({
    title: '새 그룹',
    description: '예: 배당주, 성장주, 채권. 만든 뒤 종목을 추가하세요.',
    fields: [{ name: 'name', label: '그룹 이름', placeholder: '배당주', required: true }],
    submitLabel: '만들기',
    onSubmit: (v) => {
      const res = createGroup(store, v.name);
      state.selectedGroup = res.id;
      mutate(() => res.store);
    },
  });
}

function dialogRenameGroup(id: string) {
  const g = store.groups.find((x) => x.id === id);
  if (!g) return;
  openForm({
    title: '그룹 이름 변경',
    fields: [{ name: 'name', label: '그룹 이름', value: g.name, required: true }],
    onSubmit: (v) => mutate(() => renameGroup(store, id, v.name)),
  });
}

function confirmDeleteGroup(id: string) {
  const g = store.groups.find((x) => x.id === id);
  if (!g) return;
  const n = Object.values(store.members).filter((x) => x === id).length;
  openConfirm('그룹 삭제', `'${g.name}' 그룹을 지웁니다. 소속 종목 ${n}개는 지워지지 않고 '${UNGROUPED}'로 옮겨집니다.`, '삭제', () => {
    state.selectedGroup = null;
    mutate(() => deleteGroup(store, id));
  });
}

function dialogAddToGroup(groupId: string) {
  const g = store.groups.find((x) => x.id === groupId);
  if (!g) return;
  // 종목 하나는 그룹 하나에만: 아직 어느 그룹에도 없는(미분류) 종목만 고를 수 있다
  const known = new Set(store.groups.map((x) => x.id));
  const candidates = aggregateByKey(positions())
    .filter((p) => !known.has(store.members[p.key]))
    .sort((a, b) => b.valueKRW - a.valueKRW);
  if (!candidates.length) {
    openForm({
      title: `'${g.name}'에 종목 추가`,
      description: '모든 보유 종목이 이미 다른 그룹에 들어 있습니다. 다른 그룹의 종목을 옮기려면 그 그룹에서 "빼기"를 하거나 종목 ✎ 수정에서 그룹을 바꾸세요.',
      fields: [],
      submitLabel: '새 종목 입력',
      onSubmit: () => addStockDialog(groupId),
    });
    return;
  }
  openForm({
    title: `'${g.name}'에 종목 추가`,
    description: '어느 그룹에도 없는 종목만 보입니다 (종목 하나는 그룹 하나에만 속함). 목록에 없는 종목은 보유 종목 표의 "+ 종목 추가"로 먼저 넣으세요.',
    fields: [
      {
        name: 'key',
        label: '종목',
        type: 'select',
        options: candidates.map((p) => ({ value: p.key, label: `${p.name} · ${wonShort(p.valueKRW)}` })),
      },
    ],
    submitLabel: '추가',
    onSubmit: (v) => mutate(() => assignStock(store, v.key, groupId)),
  });
}

function dialogManualStock(groupId: string | null) {
  openForm({
    title: '종목 직접 추가',
    description: '데이터에 없는 종목(연금 · IRP 계좌 종목 등)을 직접 입력합니다. 이 브라우저에만 저장됩니다.',
    fields: [
      { name: 'name', label: '종목 이름', placeholder: 'TIGER 미국배당다우존스', required: true },
      { name: 'currency', label: '통화', type: 'select', value: 'KRW', options: [{ value: 'KRW', label: '원 (KRW)' }, { value: 'USD', label: '달러 (USD)' }] },
      { name: 'quantity', label: '수량', type: 'number', step: 'any', required: true },
      { name: 'avgPrice', label: '평균단가', type: 'number', step: 'any', required: true },
      { name: 'price', label: '현재가 (선택)', type: 'number', step: 'any', hint: '비우면 평균단가로 계산합니다' },
      { name: 'group', label: '그룹', type: 'select', value: groupId ?? UNGROUPED_ID, options: groupOptions() },
    ],
    submitLabel: '추가',
    onSubmit: (v) => {
      const res = addManualStock(
        store,
        {
          name: v.name,
          currency: v.currency as Currency,
          quantity: parseNumber(v.quantity) ?? 0,
          avgPrice: parseNumber(v.avgPrice) ?? 0,
          price: parseNumber(v.price),
        },
        v.group === UNGROUPED_ID ? null : v.group,
        model.positions(allIds()).map((p) => p.key),
      );
      if (v.group !== UNGROUPED_ID) state.selectedGroup = v.group;
      mutate(() => res.store);
    },
  });
}

function dialogEditStock(key: string) {
  const all = aggregateByKey(applyStore(model.positions(allIds()), store, model.usdKrw));
  const p = all.find((x) => x.key === key);
  if (!p) return;
  const manual = store.manual.find((m) => m.key === key);
  const original = aggregateByKey(model.positions(allIds())).find((x) => x.key === key);
  const unit = p.currency === 'USD' ? '달러' : '원';
  const fields = [
    ...(manual
      ? [
          { name: 'name', label: '종목 이름', value: manual.name, required: true },
          { name: 'quantity', label: '수량', type: 'number' as const, step: 'any', value: manual.quantity, required: true },
          { name: 'avgPrice', label: `평균단가 (${unit})`, type: 'number' as const, step: 'any', value: manual.avgPrice, required: true },
        ]
      : []),
    {
      name: 'price',
      label: `현재가 (${unit})`,
      type: 'number' as const,
      step: 'any',
      value: manual ? (store.prices[key] ?? manual.price) : (store.prices[key] ?? original?.price ?? null),
      hint: manual
        ? '비우면 평균단가로 계산합니다'
        : original?.price != null
          ? `비우면 데이터의 현재가(${unitPrice(original.price, p.currency)})로 돌아갑니다`
          : '비우면 매입가로 계산합니다',
    },
    { name: 'group', label: '그룹', type: 'select' as const, value: store.members[key] ?? UNGROUPED_ID, options: groupOptions() },
  ];
  openForm({
    title: `${p.name} 수정`,
    description: manual
      ? undefined
      : `수량 ${number(p.quantity)} · 평균단가 ${unitPrice(p.avgPrice, p.currency)} (${excelBook ? '수량 · 단가는 보유 종목 표에서 계좌별로 고칩니다' : '데이터 값이라 여기서 바꾸지 않습니다'})`,
    fields,
    onSubmit: (v) => {
      let next = store;
      const price = parseNumber(v.price);
      if (manual) {
        next = updateManualStock(next, key, { name: v.name, quantity: parseNumber(v.quantity) ?? 0, avgPrice: parseNumber(v.avgPrice) ?? 0, price });
        next = setPrice(next, key, null);
      } else if (price === null || (original?.price != null && Math.abs(price - original.price) < 1e-9)) {
        next = setPrice(next, key, null);
      } else {
        next = setPrice(next, key, price);
      }
      next = assignStock(next, key, v.group === UNGROUPED_ID ? null : v.group);
      mutate(() => next);
    },
  });
}

function confirmDeleteStock(key: string) {
  const m = store.manual.find((x) => x.key === key);
  if (!m) return;
  openConfirm('종목 삭제', `직접 추가한 '${m.name}'을(를) 지웁니다.`, '삭제', () => mutate(() => deleteManualStock(store, key)));
}

function confirmClearData() {
  openConfirm('불러온 데이터 지우기', '이 브라우저에 저장된 내 데이터(엑셀에서 불러온 값)와 그룹 설정을 지웁니다. 원본 엑셀 파일은 그대로입니다.', '지우기', () => {
    try {
      localStorage.removeItem(EXCEL_KEY);
      localStorage.removeItem('stock-dashboard:groups:v1:mine');
    } catch {
      /* 무시 */
    }
    excelBook = null;
    excelBytes = null;
    excelHandle = null;
    void rememberHandle(null);
    void rememberExcelBytes(null);
    setModel(dummyModel);
  });
}

let syncing = false;
let quoting = false;
const LIVE_KEY = 'stock-dashboard:live:v1';
const LIVE_YIELD_MS = 50;
const LIVE_MIN_CYCLE_MS = 500;
const LIVE_SLOT_MS = 210;
const LIVE_PAUSE_POLL_MS = 1_000;
const LIVE_ERR_SLEEP_MS = 2_000;
const LIVE_IDLE_SLEEP_MS = 30_000;
const CLOSED_FRESH_MS = 5 * 60_000;
const LIVE_SAVE_INTERVAL_MS = 10_000;
type QuoteScope = 'holdings' | 'watchlist';
type VisibleQuoteReq = { scope: QuoteScope; targets: { code: string; currency: Currency }[]; includeFx: boolean };
/** 실시간 연속 시세 갱신: 기본값 ON (초당 5건 페이싱 기준 최소 주기만 맞춰 즉시 재갱신). OFF 면 화면 진입 시 1회만 */
let liveMode = (() => {
  try {
    return localStorage.getItem(LIVE_KEY) !== '0';
  } catch {
    return true;
  }
})();
let liveReady = false;
let liveGen = 0;
let liveTimer: number | null = null;
let pendingRestart = false;
let liveDirtySave = false;
let lastLiveSaveAt = 0;
/** 장 마감 종목의 최근 조회 시각 (마감 후 한 번 받았으면 연속 루프에서 중복 호출 생략) */
const closedFetchedAt = new Map<string, number>();

const isQuoteTab = (tab: AppTab) => tab === 'home' || tab === 'holdings' || tab === 'watchlist';

function clearLiveTimer() {
  if (liveTimer !== null) {
    window.clearTimeout(liveTimer);
    liveTimer = null;
  }
}

function stopLiveLoop() {
  liveGen += 1;
  pendingRestart = false;
  clearLiveTimer();
}

function flushLiveSave(force = false) {
  if (!liveDirtySave || !excelBook) return;
  if (!force && Date.now() - lastLiveSaveAt < LIVE_SAVE_INTERVAL_MS) return;
  saveExcelLocal();
  liveDirtySave = false;
  lastLiveSaveAt = Date.now();
}

function canRunLiveTick(): boolean {
  if (document.hidden || syncing || !excelBook || !loadSyncSettings()?.token) return false;
  if (!isQuoteTab(activeTab)) return false;
  const dialogOpen = document.getElementById('dialog-backdrop')?.hidden === false;
  const menuOpen = document.getElementById('sync-menu')?.hidden === false;
  return !dialogOpen && !menuOpen;
}

/**
 * 현재 탭 · 선택한 계좌/그룹에 실제로 화면에 보이는 종목 중 조회할 대상을 추린다.
 *  - 장 운영 중인 종목은 매 틱 포함
 *  - 장 마감 종목(평일 08:00~20:05 외 국내 주식 등)은 첫 1회만 포함하고, 최근 5분 내 이미 받았으면 연속 루프에서 생략
 */
function visibleQuoteRequest(tab: AppTab, liveOnly: boolean): VisibleQuoteReq | null {
  if (!excelBook || !isQuoteTab(tab)) return null;
  const now = new Date();
  const nowMs = now.getTime();
  const shouldFetch = (code: string, currency: Currency) => {
    if (isLiveMovable(code, currency, now)) return true;
    if (liveOnly) return false;
    const prev = closedFetchedAt.get(code) ?? 0;
    return nowMs - prev >= CLOSED_FRESH_MS;
  };
  if (tab === 'watchlist') {
    const visible = watchItemsIn(excelBook.watchlist, watchGroups);
    const seen = new Map<string, Currency>();
    for (const item of visible) if (item.code && shouldFetch(item.code, item.currency)) seen.set(item.code, item.currency);
    const targets = [...seen].map(([code, currency]) => ({ code, currency }));
    return targets.length ? { scope: 'watchlist', targets, includeFx: false } : null;
  }
  const matchAccount = (account: string) => {
    if (state.accountKey !== 'ALL' && account !== state.accountKey) return false;
    if (tab === 'holdings' && holdAccount !== 'ALL' && account !== holdAccount) return false;
    return true;
  };
  const allTargets = allHoldingQuoteTargets(excelBook.holdings, matchAccount);
  const targets = allTargets.filter((t) => shouldFetch(t.code, t.currency));
  const includeFx =
    allTargets.some((t) => t.currency === 'USD') ||
    excelBook.holdings.cash.some((c) => c.currency === 'USD' && c.amount > 0 && matchAccount(c.account));
  return targets.length || includeFx ? { scope: 'holdings', targets, includeFx } : null;
}

function sleepForLoop(gen: number, ms: number): Promise<void> {
  return new Promise((resolve) => {
    clearLiveTimer();
    liveTimer = window.setTimeout(() => {
      liveTimer = null;
      resolve();
    }, ms);
    if (gen !== liveGen) {
      clearLiveTimer();
      resolve();
    }
  });
}

/** 현재 화면 자산 · 보유종목 · 관심종목 스냅샷 (직전 틱과 비교해 플래시/롤링 계산용) */
function captureLiveSnapshot(): LiveSnapshot {
  const accountValues: Record<string, number> = {};
  const holdingValues: Record<string, { price: number | null; valueKRW: number }> = {};
  const watchPrices: Record<string, number | null> = {};
  if (excelBook && model.source === 'excel') {
    const usdKrw = model.usdKrw;
    for (const [acc, t] of Object.entries(accountTotals(excelBook.holdings, usdKrw))) {
      accountValues[acc] = t.value + t.cash;
    }
    for (const r of excelBook.holdings.rows) {
      const fx = r.currency === 'USD' ? usdKrw : 1;
      const valueKRW = r.quantity * (r.price ?? r.avgPrice) * fx;
      holdingValues[`${r.account}:${holdingKey(r)}`] = { price: r.price, valueKRW };
    }
    for (const i of excelBook.watchlist.items) {
      watchPrices[`${i.group}:${i.code}`] = i.price ?? null;
    }
  }
  return {
    totalValue: snaps.at(-1)?.value ?? null,
    accountValues,
    holdingValues,
    watchPrices,
  };
}

async function executeLiveQuote(req: VisibleQuoteReq): Promise<boolean> {
  if (!excelBook || syncing || quoting) return false;
  const settings = loadSyncSettings();
  if (!settings?.token) return false;
  quoting = true;
  try {
    const res = await fetchQuotes(settings, req.targets, req.includeFx);
    if (!excelBook || syncing) return false;
    const prevSnap = captureLiveSnapshot();
    const fetchedNow = Date.now();
    for (const t of req.targets) {
      if (!isLiveMovable(t.code, t.currency) && res.prices[t.code] > 0) closedFetchedAt.set(t.code, fetchedNow);
    }
    if (req.scope === 'watchlist') {
      excelBook.watchlist = applyWatchQuotes(excelBook.watchlist, res);
      if (res.prices['IDX:COMP'] > 0) recordCompPrice({ price: res.prices['IDX:COMP'], date: res.asOf.slice(0, 10) });
      liveDirtySave = true;
      flushLiveSave();
      const diff = computeTickDiff(prevSnap, captureLiveSnapshot());
      updateAsofLabel();
      if (activeTab === 'watchlist') renderWatchlist(diff);
      pulseLiveHeartbeat(document.getElementById('live-btn'), $('asof'), diff.changedCount);
    } else {
      const next = applyQuotes(excelBook.holdings, res);
      excelBook.holdings = next;
      if (next.asOf) excelBook.dailyLog = upsertDaily(excelBook.dailyLog, next, bookUsdKrw(excelBook), next.asOf.slice(0, 10));
      liveDirtySave = true;
      flushLiveSave();
      recomputeAccount();
      const diff = computeTickDiff(prevSnap, captureLiveSnapshot());
      updateAsofLabel();
      // 차트 깜빡임 방지: 실시간 루프에서는 숫자 · 카드 · 표만 가볍게 갱신
      if (activeTab === 'home') renderKpis(diff);
      else if (activeTab === 'holdings') renderHoldings(diff);
      pulseLiveHeartbeat(document.getElementById('live-btn'), $('asof'), diff.changedCount);
    }
    return true;
  } catch {
    return false;
  } finally {
    quoting = false;
  }
}

async function runLiveLoop(gen: number, continuous: boolean) {
  let tick = 0;
  while (gen === liveGen) {
    if (!canRunLiveTick()) {
      if (!continuous || !liveMode || document.hidden || !isQuoteTab(activeTab)) return;
      await sleepForLoop(gen, LIVE_PAUSE_POLL_MS);
      continue;
    }
    // 1회차(tick === 0)에는 장 마감 종목도 최신화(5분 내 미조회 시), 2회차부터는 장 운영 중인 종목만 연속 갱신
    const req = visibleQuoteRequest(activeTab, tick > 0);
    if (!req) {
      if (!continuous || !liveMode) return;
      setLiveBadgeState(document.getElementById('live-btn'), 'idle');
      // 보이는 종목이 모두 장 마감(예: 야간 국내 전용 계좌)이면 30초마다 개장 여부만 확인
      await sleepForLoop(gen, LIVE_IDLE_SLEEP_MS);
      continue;
    }
    if (liveMode) setLiveBadgeState(document.getElementById('live-btn'), 'active');
    const started = Date.now();
    const ok = await executeLiveQuote(req);
    tick += 1;
    if (gen !== liveGen) return;
    if (pendingRestart) {
      pendingRestart = false;
      tick = 0;
      continue; // 조회 중 탭 · 필터가 바뀌었으면 대기 없이 새 대상 즉시 조회
    }
    if (!continuous || !liveMode) return;
    if (!ok) {
      await sleepForLoop(gen, LIVE_ERR_SLEEP_MS);
      continue;
    }
    // Worker 내부가 이미 초당 5건(210ms)으로 페이싱하므로 고정 sleep 없이 최소 주기(>=500ms, 종목수×210ms)만 보장
    const callCount = req.targets.length + (req.includeFx ? 1 : 0);
    const minCycle = Math.max(LIVE_MIN_CYCLE_MS, callCount * LIVE_SLOT_MS);
    const wait = Math.max(LIVE_YIELD_MS, minCycle - (Date.now() - started));
    await sleepForLoop(gen, wait);
  }
}

/** 화면 진입 · 필터 변경 · 실시간 ON 시 시작 (ON=1초 간격 연속 반복, OFF=1회만 갱신) */
function startTabQuotes(continuous = liveMode) {
  if (!liveReady || !excelBook || !loadSyncSettings()?.token) return;
  if (!isQuoteTab(activeTab)) {
    stopLiveLoop();
    return;
  }
  if (quoting) {
    pendingRestart = true;
    return;
  }
  stopLiveLoop();
  const gen = liveGen;
  void runLiveLoop(gen, continuous);
}

function setLiveMode(on: boolean) {
  liveMode = on;
  try {
    localStorage.setItem(LIVE_KEY, on ? '1' : '0');
  } catch {
    /* 무시 */
  }
  setLiveBadgeState(document.getElementById('live-btn'), !on ? 'off' : isQuoteTab(activeTab) ? 'active' : 'idle');
  if (on) startTabQuotes(true);
  else stopLiveLoop();
}

function onTabActivated(tab: AppTab) {
  if (!liveReady) return;
  setLiveBadgeState(document.getElementById('live-btn'), !liveMode ? 'off' : isQuoteTab(tab) ? 'active' : 'idle');
  if (!isQuoteTab(tab)) {
    stopLiveLoop();
    return;
  }
  startTabQuotes(liveMode);
}

function onFilterChanged() {
  if (!liveReady || !isQuoteTab(activeTab)) return;
  startTabQuotes(liveMode);
}

function initLiveQuotes() {
  liveReady = true;
  setLiveBadgeState(document.getElementById('live-btn'), !liveMode ? 'off' : isQuoteTab(activeTab) ? 'active' : 'idle');
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      stopLiveLoop();
      flushLiveSave(true);
    } else {
      startTabQuotes(liveMode);
    }
  });
  window.addEventListener('pagehide', () => flushLiveSave(true));
  if (!document.hidden) startTabQuotes(liveMode);
}

/** 메뉴 · 사이드바 · 상단 갱신(↻) 버튼 어디서 눌러도 화면과 무관하게 전체 동기화 (계좌 잔고 · 배당 · 전체 시세) */
async function runSync() {
  if (syncing) return;
  stopLiveLoop();
  syncing = true;
  const btn = $<HTMLButtonElement>('side-sync');
  const qbtn = $<HTMLButtonElement>('quick-sync-btn');
  btn.disabled = true;
  qbtn.disabled = true;
  qbtn.classList.add('spinning');
  btn.textContent = '가져오는 중…';
  try {
    await runSyncOnce();
  } finally {
    syncing = false;
    btn.disabled = false;
    qbtn.disabled = false;
    qbtn.classList.remove('spinning');
    btn.textContent = '최신 정보 가져오기';
    if (liveMode && isQuoteTab(activeTab) && !document.hidden) {
      const gen = liveGen;
      void sleepForLoop(gen, LIVE_MIN_CYCLE_MS).then(() => {
        if (gen === liveGen && liveMode && !document.hidden) startTabQuotes(true);
      });
    }
  }
}

async function runSyncOnce() {
  if (!excelBook) {
    showNote('먼저 "① 엑셀 불러오기"로 주식.xlsx를 불러오세요. 엑셀의 계좌 · 입금 기록 위에 최신 잔고와 현재가를 반영합니다.', true);
    return;
  }
  const settings = loadSyncSettings();
  if (!settings?.token) {
    dialogSettings(true);
    return;
  }
  showNote('NH 계좌 잔고와 현재가를 가져오는 중…');
  try {
    const book = excelBook;
    const prevSnap = captureLiveSnapshot();
    const res = await fetchSync(settings, book.holdings, book.holdings.syncedAccounts, watchQuoteTargets(book.watchlist));
    book.watchlist = applyWatchQuotes(book.watchlist, res);
    if (res.prices['IDX:COMP'] > 0) recordCompPrice({ price: res.prices['IDX:COMP'], date: res.asOf.slice(0, 10) });
    const next = applySync(book.holdings, res);
    // NH 배당: 중계 서버 장부(그날 환율로 원화금액 고정) 그대로, 직접 적은 기록은 유지
    let newDividends = 0;
    if (res.dividends) {
      const list = await loadInstruments(settings).catch((): Instrument[] => []);
      const merged = applyLedger(book.dividends, res.dividends, res.usdKrw ?? bookUsdKrw(book), (d) => resolveCode(d, next, list));
      book.dividends = merged.rows;
      newDividends = merged.added;
    }
    // NH 가 응답한 계좌(이름 있는 것 · 없는 것)를 기억 → ③ 엑셀 업데이트 때 '설정' 시트에 줄 추가
    const seen = new Map((book.nhAccounts ?? []).map((a) => [a.suffix, a.name]));
    for (const a of res.accounts) if (a.suffix) seen.set(a.suffix, a.name);
    for (const u of res.unmapped ?? []) if (!seen.get(u.suffix)) seen.set(u.suffix, null);
    book.nhAccounts = [...seen].map(([suffix, name]) => ({ suffix, name }));
    const syncedNow = Date.now();
    for (const r of next.rows) if (r.code && !isLiveMovable(r.code, r.currency)) closedFetchedAt.set(r.code, syncedNow);
    for (const w of book.watchlist.items) if (w.code && !isLiveMovable(w.code, w.currency)) closedFetchedAt.set(w.code, syncedNow);
    holdingsChanged(next);
    const diff = computeTickDiff(prevSnap, captureLiveSnapshot());
    if (activeTab === 'home') renderKpis(diff);
    else if (activeTab === 'holdings') renderHoldings(diff);
    else if (activeTab === 'watchlist') renderWatchlist(diff);
    pulseLiveHeartbeat(document.getElementById('live-btn'), $('asof'), diff.changedCount);
    const apiNames = res.accounts.map((a) => a.name);
    const priced = new Set(next.rows.filter((r) => !apiNames.includes(r.account) && r.code && res.prices[r.code]).map((r) => r.code)).size;
    const accounts = res.accounts.map((a) => `${a.name} ${a.rows.length}종목`).join(', ');
    // NH 가 새로 응답하는 계좌: 이름이 없으면 반영하지 않고(엑셀 값 유지) 알려만 준다
    const unmappedNote = res.unmapped?.length
      ? ` NH가 새 계좌도 응답합니다: ${res.unmapped.map((u) => `끝자리 ${u.suffix}(종목 ${u.holdings}개)`).join(', ')}. 엑셀 '설정' 시트에 "NH 계좌 ${res.unmapped[0].suffix}" | 계좌 이름(예: ISA) 줄을 넣고 다시 불러오면 다음 동기화부터 최신으로 바뀝니다 — 지금은 엑셀 값 유지.`
      : '';
    showNote(
      `동기화했습니다 · ${accounts || 'NH 계좌 없음'} · 다른 계좌 현재가 ${priced}종목 반영${res.usdKrw ? ` · 환율 ${number(res.usdKrw)}원` : ''}${newDividends ? ` · 새 배당 ${newDividends}건` : ''}.${unmappedNote}${res.warnings.length ? ` 확인 필요: ${res.warnings.join(' / ')}` : ''} 수정을 마치면 "③ 엑셀 업데이트"로 저장하세요.`,
      res.warnings.length > 0 || unmappedNote !== '',
    );
  } catch (ex) {
    showNote(`동기화하지 못했습니다: ${ex instanceof Error ? ex.message : String(ex)}`, true);
  }
}

function dialogSettings(thenSync = false) {
  const cur = loadSyncSettings();
  openForm({
    title: '동기화 설정',
    description: 'NH 투자증권 Open API 중계 서버(내 Cloudflare Worker 또는 PC에서 실행한 서버)의 주소와 접속 토큰입니다. 엑셀 \'설정\' 시트에 "중계 서버 주소" · "접속 토큰"을 적어 두면 엑셀을 불러올 때 자동으로 채워집니다. 둘 다 비우면 연결을 끊습니다.',
    fields: [
      { name: 'url', label: '중계 서버 주소', value: cur?.url ?? '', placeholder: 'https://stock-dashboard-proxy.<이름>.workers.dev' },
      { name: 'token', label: '접속 토큰', value: cur?.token ?? '', placeholder: '중계 서버의 PROXY_TOKEN' },
    ],
    submitLabel: thenSync ? '저장하고 동기화' : '저장',
    onSubmit: (v) => {
      if (!v.url.trim() && !v.token.trim()) {
        saveSyncSettings(null);
        buildSourceControls();
        return;
      }
      if (!v.token.trim()) throw new Error('접속 토큰을 입력하세요');
      const next = { url: normalizeUrl(v.url), token: v.token.trim() };
      saveSyncSettings(next);
      buildSourceControls();
      if (thenSync) void runSync();
      else
        checkProxy(next)
          .then((r) => showNote(`중계 서버에 연결했습니다 · NH 계좌: ${r.accounts.join(', ') || '없음'}`))
          .catch((ex) => showNote(`중계 서버 확인 실패: ${ex instanceof Error ? ex.message : String(ex)}`, true));
    },
  });
}

async function writeExcel(h: FileHandle, out: Uint8Array) {
  const w = await h.createWritable();
  await w.write(out);
  await w.close();
}

function downloadExcel(out: Uint8Array, name: string) {
  const url = URL.createObjectURL(new Blob([out as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/**
 * '저장' 창으로 업데이트할 엑셀을 고른다 (쓰기 권한이 함께 옴).
 * 만들어 둔 결과(pendingOut)가 있으면 그대로 쓰고, 없으면 고른 파일을 읽어 ③ 엑셀 업데이트를 이어서 한다.
 */
/** 바로 저장하지 못했을 때: 파일 골라 저장 · 내려받기 */
function showSaveChoices(reason: string) {
  showNote(
    `${escapeHtml(reason)}. <button type="button" class="btn primary" data-act="save-pick">파일 골라 저장</button> <button type="button" class="btn" data-act="save-download">내려받기</button> — "파일 골라 저장"에서 구글 드라이브의 주식.xlsx 를 고르고 바꾸기를 누르면 그 파일을 업데이트합니다. 엑셀에서 열어 두었다면 닫고 하세요.`,
    true,
    true,
  );
}

async function pickSaveTarget() {
  if (!savePicker || !excelBook || !pendingOut) return;
  try {
    const h = await savePicker({ suggestedName: excelBook.fileName, types: XLSX_TYPES });
    await writeExcel(h, pendingOut);
    const written = pendingOut;
    pendingOut = null;
    // 안드로이드 저장 핸들은 재읽기 시 0바이트일 수 있으므로 실제로 읽히는 경우에만 기억
    const readable = await h
      .getFile()
      .then(async (f) => f.size >= 4 && isZipBytes(new Uint8Array(await f.slice(0, 4).arrayBuffer())))
      .catch(() => false);
    if (readable) {
      excelHandle = h;
      void rememberHandle(h);
    }
    void rememberExcelBytes(written, excelBook.fileName);
    showNote(`${h.name}에 저장했습니다.`);
  } catch (e) {
    const name = (e as DOMException)?.name;
    if (name === 'AbortError') {
      if (pendingOut) showSaveChoices('저장할 파일을 고르지 않았습니다');
      return;
    }
    if (pendingOut) showSaveChoices(`저장하지 못했습니다 (${writeErrorText(e)})`);
    else showNote(`엑셀을 저장하지 못했습니다: ${writeErrorText(e)}`, true);
  }
}

async function exportExcel() {
  if (!excelBook) {
    showNote('먼저 "① 엑셀 불러오기"로 주식.xlsx를 불러오세요.', true);
    return;
  }
  pendingOut = null;
  // 1) 쓰기 권한은 버튼을 누른 직후에만 요청할 수 있다 → 다른 일보다 먼저
  let writable = false;
  let writeError = '';
  if (excelHandle) {
    try {
      writable = (await ensureWritable(excelHandle)) === 'granted';
      if (!writable) writeError = '파일 수정 허용을 누르지 않았습니다';
    } catch (e) {
      writeError = writeErrorText(e);
    }
  }
  // 2) 저장 직전의 파일을 다시 읽는다 (그사이 입금내역을 고쳤어도 지우지 않도록)
  //    단, 0바이트/손상된 핸들(예: 안드로이드 ACTION_CREATE_DOCUMENT 빈 파일)은 폐기하고 기억해 둔 원본을 사용
  let bytes: Uint8Array | null = isZipBytes(excelBytes) ? excelBytes : null;
  if (excelHandle) {
    try {
      const fresh = new Uint8Array(await (await excelHandle.getFile()).arrayBuffer());
      if (isZipBytes(fresh)) {
        bytes = fresh;
      } else {
        excelHandle = null;
        writable = false;
        void rememberHandle(null);
      }
    } catch {
      /* 못 읽으면 처음 불러온 내용 사용 */
    }
  }
  if (!bytes) {
    bytes = await recallExcelBytes(excelBook.fileName);
    if (bytes) excelBytes = bytes;
  }
  if (!bytes) {
    showNote('원본 엑셀 파일이 브라우저에 없어 한 번만 다시 골라 주세요. (한 번 불러두면 새로고침해도 자동 기억됩니다)');
    void pickExcel('export');
    return;
  }
  try {
    const book = excelBook;
    const h = book.holdings;
    const usdKrw = bookUsdKrw(book);
    const date = (h.asOf ?? new Date().toISOString()).slice(0, 10);
    const groups = groupsForExport(store);
    book.dailyLog = upsertDaily(book.dailyLog, h, usdKrw, date);
    const sheets = buildExportSheets(book, groups);
    const monthly = monthlyFromSheets(sheets);
    // Summary 기말자산: 일별 기록이 시작된 달부터 '월별 자산추이'와 수식으로 연결
    const wb = readWorkbook(bytes);
    const target = summaryEndCells(wb);
    const fromMonth = book.dailyLog[0]?.date.slice(0, 7);
    const links = target && fromMonth ? summaryLinkCells(book, target, monthly, fromMonth) : [];
    // '설정' 시트: 동기화로 확인한 NH 계좌 중 아직 없는 줄만 덧붙임 (새 계좌는 B열 비움)
    // 보유 종목 컬럼 · 전략 설정 · 사진 계좌번호 매핑도 '설정' 시트에 (다른 기기에서 ① 엑셀 불러오기로 맞춤)
    const photoMap = loadPhotoAccountMap();
    const extraSettings = [
      { label: COLUMNS_SETTING, value: prefsToText(holdCols), note: COLUMNS_SETTING_NOTE },
      { label: STRATEGY_SETTING, value: strategyToText(strategyCfg), note: STRATEGY_SETTING_NOTE },
      ...(Object.keys(photoMap).length
        ? [{ label: PHOTO_ACCOUNTS_SETTING, value: photoAccountsToText(photoMap), note: PHOTO_ACCOUNTS_SETTING_NOTE }]
        : []),
    ];
    const settingsSheet = settingsWithNhAccounts(wb, book.nhAccounts ?? [], extraSettings);
    if (settingsSheet) sheets.push(settingsSheet);
    const out = upsertSheets(bytes, sheets, target && links.length ? { sheet: target.sheet, updates: links } : undefined);
    parseStockBook(readWorkbook(out), book.fileName); // 다시 읽히는지 확인
    let where: string;
    if (excelHandle && writable) {
      try {
        await writeExcel(excelHandle, out);
      } catch (e) {
        writable = false;
        writeError = writeErrorText(e);
      }
    }
    if (excelHandle && writable) {
      where = `${excelHandle.name}에 저장했습니다`;
    } else if (excelHandle || savePicker) {
      // 바로 저장하지 못함 (또는 일반 방식으로 연 파일): 조용히 내려받지 않고 저장할 곳을 고르게 한다
      pendingOut = out;
      excelBytes = out;
      void rememberExcelBytes(out, book.fileName);
      book.groups = groups;
      book.monthlyValues = monthly;
      saveExcelLocal();
      if (!excelHandle) await pickSaveTarget(); // 아직 버튼을 누른 직후라 '저장' 창을 바로 띄울 수 있다
      else showSaveChoices(`${excelHandle.name}에 저장하지 못했습니다${writeError ? ` (${writeError})` : ''}`);
      return;
    } else {
      downloadExcel(out, book.fileName);
      where = `${book.fileName}을(를) 내려받았습니다. 구글 드라이브의 원본과 바꿔 주세요`;
    }
    excelBytes = out;
    void rememberExcelBytes(out, book.fileName);
    book.groups = groups;
    book.monthlyValues = monthly;
    saveExcelLocal();
    showNote(
      `${where} · 보유종목 ${h.rows.length}개 · 그룹 ${groups.length}개 · 일별 자산추이 ${book.dailyLog.length}일 · 월별 자산추이 ${Object.keys(monthly).length}개월${links.length ? ` · Summary 기말자산 ${fromMonth}부터 연결` : ''}${settingsSheet?.addedAccounts ? ` · 설정 시트에 NH 계좌 줄 추가 (B열이 빈 줄은 계좌 이름을 적어 주세요)` : ''}${settingsSheet?.changedValues.includes(COLUMNS_SETTING) ? ' · 보유 종목 컬럼 설정 저장' : ''}.`,
    );
  } catch (ex) {
    if ((ex as DOMException)?.name === 'AbortError') return;
    showNote(`엑셀을 저장하지 못했습니다: ${ex instanceof Error ? ex.message : String(ex)}. 엑셀에서 파일을 열어 두었다면 닫고 다시 시도하세요.`, true);
  }
}

// ─── 종목 목록 업데이트 ───────────────────────────────────────

/** 버튼 설명: 지금 쓰는 종목 목록 (공유 목록이면 다른 기기에서 받은 것도 포함) */
function instrumentsLabel() {
  const btn = $('instruments-btn');
  const setSub = (msg: string) => {
    const s1 = document.getElementById('instruments-state');
    const s2 = document.getElementById('more-instruments-sub');
    if (s1) s1.textContent = msg;
    if (s2) s2.textContent = msg;
  };
  loadInstrumentList(loadSyncSettings())
    .then((l) => {
      const i = listInfo(l);
      const where = { shared: '공유 목록', local: '브라우저 저장본', bundled: '기본 목록(국내)' }[i.source];
      const msg = `${where} · 국내 ${number(i.kr)} · 미국 ${number(i.us)}${i.updatedAt ? ` (${timeLabel(i.updatedAt)})` : ''}`;
      btn.title = msg;
      setSub(msg);
    })
    .catch(() => {
      const msg = 'NH 국내 · 미국 종목 목록 최신화';
      btn.title = msg;
      setSub(msg);
    });
}

async function updateInstrumentList() {
  const settings = loadSyncSettings();
  if (!settings?.token) {
    showNote('종목 목록은 중계 서버를 거쳐 받습니다. 먼저 "① 엑셀 불러오기"로 설정 시트가 있는 엑셀을 불러오세요.', true);
    return;
  }
  const btn = $<HTMLButtonElement>('instruments-btn');
  btn.disabled = true;
  try {
    const r = await refreshInstruments(settings, (msg) => showNote(msg));
    instrumentsLabel();
    showNote(
      r.shared
        ? `종목 목록을 최신으로 바꾸고 모든 기기에 공유했습니다 · 국내 ${number(r.kr)}종목 · 미국 ${number(r.us)}종목. 다른 기기는 다음에 열 때 이 목록을 씁니다.`
        : `종목 목록을 이 브라우저에만 저장했습니다 (공유 실패: ${r.error}) · 국내 ${number(r.kr)} · 미국 ${number(r.us)}`,
      !r.shared,
    );
  } catch (ex) {
    showNote(`종목 목록을 받지 못했습니다: ${ex instanceof Error ? ex.message : String(ex)}`, true);
  } finally {
    btn.disabled = false;
  }
}

// ─── 사진으로 계좌 업데이트 ───────────────────────────────────

function pickPhotos() {
  if (!excelBook) {
    showNote('먼저 "① 엑셀 불러오기"로 주식.xlsx를 불러오세요. 사진에서 읽은 종목은 엑셀의 계좌에 반영됩니다.', true);
    return;
  }
  $<HTMLInputElement>('photo-input').click();
}

const PHOTO_ACCT_KEY = 'stock-dashboard:photo-accounts:v1';

function loadPhotoAccountMap(): Record<string, string> {
  try {
    return (JSON.parse(localStorage.getItem(PHOTO_ACCT_KEY) ?? '{}') as Record<string, string>) ?? {};
  } catch {
    return {};
  }
}

function savePhotoAccountMap(map: Record<string, string>): void {
  try {
    localStorage.setItem(PHOTO_ACCT_KEY, JSON.stringify(map));
  } catch {
    /* 무시 */
  }
}

async function updateFromPhotos(files: File[]) {
  if (!excelBook) return;
  const book = excelBook;
  const usd = bookUsdKrw(book);
  const accounts = holdingAccounts();
  const totals = Object.fromEntries(Object.entries(accountTotals(book.holdings, usd)).map(([a, t]) => [a, t.value + t.cash]));
  // 보유종목이 아직 비어 있는 계좌(예: 처음 올리는 연금2)도 구분할 수 있게 Summary/입금내역 원금을 보조 기준으로 둔다
  const principals: Record<string, number> = {};
  for (const a of book.accounts) if (a.principal > 0) principals[a.name] = a.principal;
  for (const [i, a] of book.depositAccounts.entries()) {
    if (principals[a]) continue;
    const sum = book.deposits.reduce((s, d) => s + (d.amounts[i] ?? 0), 0);
    if (sum > 0) principals[a] = sum;
  }
  try {
    const sync = loadSyncSettings();
    const remembered = loadPhotoAccountMap();
    const listPromise = loadInstruments(sync).catch((): Instrument[] => []); // 보유 종목에 없는 종목은 NH 종목 목록에서
    const pages = await recognizeImages(files, (msg) => showNote(msg));
    const list = await listPromise;
    const results = pages.map((p) => {
      const r = parseAccountScreen(p.text, accounts, p);
      const acctSource = p.accountText ? `${p.accountText}\n${p.text}` : p.text;
      const excludeGold = !!r.stockScreen && !r.rows.some((row) => /금현물|KRX\s*금|M04020000/.test(row.ocrName || row.name));
      const holdFallback =
        files.length === 1 &&
        holdAccount !== 'ALL' &&
        (!r.accountHint || holdAccount.includes(r.accountHint)) &&
        !(excludeGold && /금계좌|금현물|^금$/.test(holdAccount))
          ? holdAccount
          : null;
      const rememberedRaw = r.accountNumber && accounts.includes(remembered[r.accountNumber]) ? remembered[r.accountNumber] : null;
      const rememberedAcct =
        rememberedRaw && (!r.accountHint || rememberedRaw.includes(r.accountHint)) && !(excludeGold && /금계좌|금현물|^금$/.test(rememberedRaw))
          ? rememberedRaw
          : null;
      const byNum = matchAccountByNumber(acctSource, sync?.accountMap, { hint: r.accountHint, excludeGold });
      const byHoldings = guessAccountByHoldings(r, book.holdings, totals);
      const byTotal = guessAccountByTotal(r.total, totals, r.accountHint, 0.15, excludeGold);
      const byPrincipal = r.accountHint ? guessAccountByTotal(r.total, principals, r.accountHint, 0.35, excludeGold) : null;
      r.account ??= rememberedAcct ?? byNum ?? byHoldings ?? byTotal ?? byPrincipal ?? holdFallback;
      if (import.meta.env.DEV) {
        console.info('[photo-account]', {
          account: r.account,
          hint: r.accountHint,
          accountNumber: r.accountNumber,
          excludeGold,
          candidates: { rememberedAcct, byNum, byHoldings, byTotal, byPrincipal, holdFallback },
          total: r.total,
          totals,
          principals,
        });
      }
      const m = matchHoldings(r, book.holdings);
      return { ...m, rows: fillFromInstruments(m.rows, list) };
    });
    showNote(`사진 ${files.length}장을 읽었습니다. 확인 화면에서 변경점을 확인하고 적용하세요.`);
    const todayIso = new Date().toISOString().slice(0, 10);
    const refYear = Math.max(Number(todayIso.slice(0, 4)), Number((model?.asOf ?? '').slice(0, 4)) || 0);
    openPhotoReview(
      results,
      accounts,
      usd,
      (applied) => {
        let h = book.holdings;
        let nextMap = { ...remembered };
        let mapChanged = false;
        let isaResetNotice = '';
        for (const r of applied) {
          h = applyPhoto(h, r.account, r.rows, r.cashKRW, r.cashUSD, usd);
          // 화면에서 읽은 계좌번호가 있으면 기존 같은 계좌의 구 번호를 교체하고 기억 (파일명은 쓰지 않음)
          const src = r.sourceIndex !== undefined ? results[r.sourceIndex] : undefined;
          if (src?.accountNumber) {
            const rep = replaceAccountNumberMapping(nextMap, r.account, src.accountNumber);
            if (rep.changed) {
              nextMap = rep.map;
              mapChanged = true;
            }
            if (normalizeAccountRole(r.account) === 'isa') {
              const isaRes = applyIsaAccountNumber(strategyCfg, src.accountNumber, todayIso, rep.prevNumber);
              if (isaRes.changed) {
                strategyCfg = isaRes.config;
                saveStrategyConfig(strategyCfg);
                if (isaRes.isaResetTriggered) {
                  isaResetNotice = ` 새 ISA 계좌번호(${src.accountNumber})가 감지되어 ISA 만기 리셋(${strategyCfg.isaStartYear}년 새 사이클)을 자동 반영했습니다.`;
                }
              }
            }
          }
        }
        if (mapChanged) savePhotoAccountMap(nextMap);
        holdingsChanged(h);
        holdAccount = applied.length === 1 ? applied[0].account : 'ALL';
        renderHoldings();
        showNote(
          `${applied.map((r) => r.account).join(', ')} 계좌를 사진 값으로 바꿨습니다.${isaResetNotice} "② 최신 정보 가져오기"로 현재가를 맞추고 "③ 엑셀 업데이트"로 저장하세요.`,
        );
      },
      {
        holdings: book.holdings,
        rememberedAccounts: remembered,
        isaAccountNumber: strategyCfg.isaAccountNumber,
        isaResetReady: refYear >= strategyCfg.isaStartYear + 3,
      },
    );
  } catch (ex) {
    showNote(`사진을 읽지 못했습니다: ${ex instanceof Error ? ex.message : String(ex)}`, true);
  }
}

// ─── 계좌별 보유 종목 (엑셀 · 동기화) ─────────────────────────

/** 대시보드에서 쓰는 계좌 목록: 입금내역 계좌 + 보유종목에 있는 계좌 */
function holdingAccounts(): string[] {
  if (!excelBook) return [];
  const h = excelBook.holdings;
  return [...new Set([...excelBook.depositAccounts, ...h.rows.map((r) => r.account), ...h.cash.map((c) => c.account)])];
}

const isApiAccount = (account: string) => !!excelBook?.holdings.syncedAccounts.includes(account);

function addStockDialog(groupId: string | null) {
  if (excelBook) dialogHolding(undefined, groupId);
  else dialogManualStock(groupId);
}

function dialogHolding(original: { account: string; key: string } | undefined, groupId: string | null) {
  if (!excelBook) return;
  const h = excelBook.holdings;
  const cur = original ? h.rows.find((r) => r.account === original.account && holdingKey(r) === original.key) : undefined;
  if (original && !cur) return;
  const account = cur?.account ?? (holdAccount !== 'ALL' ? holdAccount : holdingAccounts()[0] ?? '');
  const accounts = holdingAccounts();
  const group = cur ? (store.members[holdingKey(cur)] ?? UNGROUPED_ID) : (groupId ?? UNGROUPED_ID);
  openForm({
    title: cur ? `${cur.name} 수정` : '종목 추가',
    description: cur && isApiAccount(cur.account)
      ? `${cur.account} 계좌는 NH 동기화로 채워집니다. 여기서 고쳐도 다음 동기화 때 증권사 값으로 바뀝니다.`
      : '증권사 앱의 계좌 화면을 보고 입력하세요. 매입금액 = 평가금 − 평가손익 입니다. 종목코드를 넣으면 동기화 때 현재가가 자동으로 반영됩니다.',
    fields: [
      { name: 'account', label: '계좌', type: 'select', value: account, options: accounts.map((a) => ({ value: a, label: a })) },
      { name: 'name', label: '종목 이름', value: cur?.name ?? '', placeholder: 'TIGER 미국S&P500', required: true },
      { name: 'code', label: '종목코드 (선택)', value: cur?.code ?? '', placeholder: '360750 · SCHD', hint: '국내는 6자리 숫자, 미국은 티커' },
      { name: 'currency', label: '통화', type: 'select', value: cur?.currency ?? 'KRW', options: [{ value: 'KRW', label: '원 (KRW)' }, { value: 'USD', label: '달러 (USD)' }] },
      { name: 'quantity', label: '수량', type: 'number', step: 'any', value: cur?.quantity ?? null, required: true },
      { name: 'costKRW', label: '매입금액 (원)', type: 'number', step: 'any', value: cur?.costKRW ?? null, hint: '비우면 평균단가 × 수량으로 계산' },
      { name: 'avgPrice', label: '평균단가 (종목 통화, 선택)', type: 'number', step: 'any', value: cur?.avgPrice || null },
      { name: 'price', label: '현재가 (종목 통화, 선택)', type: 'number', step: 'any', value: cur?.price ?? null, hint: '종목코드가 있으면 동기화 때 자동으로 바뀝니다' },
      { name: 'group', label: '그룹', type: 'select', value: group, options: groupOptions() },
    ],
    submitLabel: cur ? '저장' : '추가',
    onSubmit: (v) => {
      const qty = parseNumber(v.quantity) ?? 0;
      const cost = parseNumber(v.costKRW);
      const currency = v.currency as Currency;
      let avg = parseNumber(v.avgPrice) ?? 0;
      if (!avg && cost && qty && currency === 'KRW') avg = cost / qty;
      const row: HoldingRow = { account: v.account, code: v.code, name: v.name, currency, quantity: qty, avgPrice: avg, price: parseNumber(v.price), costKRW: cost };
      const next = upsertHolding(h, row, original);
      const key = holdingKey({ code: v.code.trim().toUpperCase(), name: v.name.trim() });
      let st = assignStock(store, key, v.group === UNGROUPED_ID ? null : v.group);
      if (original && original.key !== key && !next.rows.some((r) => holdingKey(r) === original.key)) st = assignStock(st, original.key, null);
      store = st;
      persist();
      holdAccount = v.account;
      holdingsChanged(next);
    },
  });
}

function confirmDeleteHolding(account: string, key: string) {
  if (!excelBook) return;
  const r = excelBook.holdings.rows.find((x) => x.account === account && holdingKey(x) === key);
  if (!r) return;
  openConfirm('종목 삭제', `${account} 계좌의 '${r.name}'을(를) 보유 종목에서 지웁니다. 엑셀에는 "③ 엑셀 업데이트"를 해야 반영됩니다.`, '삭제', () =>
    holdingsChanged(removeHolding(excelBook!.holdings, account, key)),
  );
}

function dialogCash(account: string | null) {
  if (!excelBook) return;
  const h = excelBook.holdings;
  const accounts = holdingAccounts();
  const acc = account ?? accounts[0] ?? '';
  const amount = (a: string, c: Currency) => h.cash.find((x) => x.account === a && x.currency === c)?.amount ?? null;
  openForm({
    title: account ? `${account} 현금` : '계좌 현금',
    description: '예수금 · 현금성자산을 입력합니다.',
    fields: [
      ...(account ? [] : [{ name: 'account', label: '계좌', type: 'select' as const, value: acc, options: accounts.map((a) => ({ value: a, label: a })) }]),
      { name: 'krw', label: '원화 (원)', type: 'number', step: 'any', value: amount(acc, 'KRW') },
      { name: 'usd', label: '달러 (USD)', type: 'number', step: 'any', value: amount(acc, 'USD') },
    ],
    onSubmit: (v) => {
      const a = account ?? v.account;
      let next = setCash(h, a, 'KRW', parseNumber(v.krw) ?? 0);
      next = setCash(next, a, 'USD', parseNumber(v.usd) ?? 0);
      holdAccount = a;
      holdingsChanged({ ...next, asOf: next.asOf ?? new Date().toISOString() });
    },
  });
}

/** 나스닥 종합(IDX:COMP) 시세/기간 고점이 도착할 때마다 역대 최고점(ndxAth)을 자동 상향 갱신 */
function recordCompPrice(observed: { price?: number | null; date?: string | null; periodHigh?: number | null; periodHighDate?: string | null }) {
  if (observed.price && observed.price > 0) liveNdxPrice = observed.price;
  const res = syncHighWatermark(strategyCfg, observed);
  if (res.changed) {
    strategyCfg = res.config;
    saveStrategyConfig(strategyCfg);
  }
}

/** 전략 탭: 나스닥 종합(IDX:COMP) 실시간 지수 + NH 기간(최대 1,000영업일) 역대 최고점 자동 조회 */
function currentNdxPrice(): number | null {
  if (liveNdxPrice && liveNdxPrice > 0) return liveNdxPrice;
  const wl = excelBook?.watchlist ?? DUMMY_WATCHLIST;
  const hit = wl.items.find((i) => i.code === 'IDX:COMP' && i.price && i.price > 0);
  if (hit?.price) return hit.price;
  return null;
}

async function fetchStrategyNdx() {
  if (fetchingNdx || !excelBook) return;
  const settings = loadSyncSettings();
  if (!settings?.token) return;
  fetchingNdx = true;
  renderStrategySection();
  try {
    try {
      const hi = await fetchIndexHigh(settings, 'IDX:COMP');
      recordCompPrice({
        price: hi.price,
        date: hi.asOf.slice(0, 10),
        periodHigh: hi.high,
        periodHighDate: hi.highDate,
      });
      if (hi.price || hi.high) ndxFetchedAt = Date.now();
    } catch {
      // 구버전 Worker 폴백: 경량 /quotes 로 현재가만 조회해 신고점 갱신
      const res = await fetchQuotes(settings, [{ code: 'IDX:COMP', currency: 'USD' }], false);
      const p = res.prices['IDX:COMP'];
      if (p && p > 0) {
        recordCompPrice({ price: p, date: res.asOf.slice(0, 10) });
        ndxFetchedAt = Date.now();
      }
    }
  } catch {
    /* 오프라인/에러 시 기존 값 유지 */
  } finally {
    fetchingNdx = false;
    renderStrategySection();
  }
}

function renderStrategySection() {
  const el = document.getElementById('sec-strategy');
  if (!el || !model) return;
  const ids = allIds();
  const accountNames = Object.fromEntries(model.accounts.map((a) => [a.id, a.name]));
  const params = {
    positions: model.positions(ids),
    cashByAccount: model.cash(ids),
    accountNames,
    deposits: model.deposits,
    asOf: model.asOf,
    liveNdxPrice: currentNdxPrice(),
  };
  let ev = evaluateStrategy({ ...params, config: strategyCfg });
  // 실제 계좌 데이터(엑셀)일 때만 계좌/입금 업데이트 기반 자동 체크 · 상태 동기화 저장
  if (model.source === 'excel') {
    const rec = reconcileStrategyState(strategyCfg, ev, model.deposits);
    if (rec.changed) {
      strategyCfg = rec.config;
      saveStrategyConfig(strategyCfg);
      ev = evaluateStrategy({ ...params, config: strategyCfg });
    }
  }
  const canFetchNdx = Boolean(excelBook && loadSyncSettings()?.token);
  renderStrategyPane(el, ev, strategyCfg, {
    canFetchNdx,
    fetchingNdx,
    onFetchNdx: fetchStrategyNdx,
    onConfigChange: (next) => {
      strategyCfg = next;
      saveStrategyConfig(next);
      renderStrategySection();
    },
  });
}

// ─── 배당 ────────────────────────────────────────────────────

function renderDividendSection() {
  const card = $('div-card');
  card.hidden = !model.hasDividends;
  $('grid-2').classList.toggle('single', !model.hasDividends);
  if (!model.hasDividends) {
    charts.div?.destroy();
    charts.div = undefined;
    return;
  }
  const txs = dividends();
  const sum = summarizeDividends(txs, lastDate());
  const { rangeA } = state;
  const inRange = (m: string) => m >= rangeA.start.slice(0, 7) && m <= rangeA.end.slice(0, 7);
  const periodTotal = txs.filter((t) => t.date >= rangeA.start && t.date <= rangeA.end).reduce((s, t) => s + t.amountKRW, 0);

  $('div-kpis').innerHTML = [...sum.byYear.map((y) => ({ label: `${y.year}년`, value: won(y.amount) })), { label: '선택 기간', value: won(periodTotal) }]
    .map((k) => `<div><div class="label">${k.label}</div><div class="value">${k.value}</div></div>`)
    .join('');

  const months: string[] = [];
  const first = sum.byMonth[0]?.month ?? lastDate().slice(0, 7);
  for (let d = new Date(`${first}-01T00:00:00Z`); d.toISOString().slice(0, 7) <= lastDate().slice(0, 7); d.setUTCMonth(d.getUTCMonth() + 1)) {
    months.push(d.toISOString().slice(0, 7));
  }
  const byMonth = new Map(sum.byMonth.map((m) => [m.month, m.amount]));
  charts.div = renderDividends($<HTMLCanvasElement>('div-chart'), months, months.map((m) => byMonth.get(m) ?? 0), inRange, charts.div);

  const names = new Map(model.positions(allIds()).map((p) => [p.key, p.name]));
  for (const t of txs) if (t.code && t.name && !names.has(t.code)) names.set(t.code, t.name); // 지금은 없는 종목의 배당
  const top = sum.byInstrument.slice(0, 6);
  const total = sum.byInstrument.reduce((s, r) => s + r.amount, 0) || 1;
  $('div-table').innerHTML = `<thead><tr><th>종목 (누적 상위)</th><th>횟수</th><th>누적 배당</th><th>비중</th></tr></thead>
    <tbody>${top
      .map(
        (r) => `<tr><td>${escapeHtml(names.get(r.code) ?? r.code)}<span class="code">${escapeHtml(r.code)}</span></td><td>${r.count}</td><td>${won(r.amount)}</td>
        <td>${pct(r.amount / total, 1)}<span class="bar-cell"><span style="width:${(r.amount / top[0].amount) * 100}%"></span></span></td></tr>`,
      )
      .join('')}</tbody>`;
}

// ─── 보유 종목 ───────────────────────────────────────────────

function renderHoldings(diff?: TickDiff) {
  const excel = !!excelBook && model.source === 'excel';
  $('hold-toolbar').hidden = !excel;
  let ps = positions().sort((a, b) => b.valueKRW - a.valueKRW);
  let cashMap = model.cash(accountIds());
  if (excel) {
    const accounts = holdingAccounts();
    if (holdAccount !== 'ALL' && !accounts.includes(holdAccount)) holdAccount = 'ALL';
    const totals = accountTotals(excelBook!.holdings, model.usdKrw);
    segButtons(
      $('hold-account-seg'),
      [{ id: 'ALL', label: '전체' }, ...accounts.map((a) => ({ id: a, label: `${a}${totals[a] ? ` ${wonShort(totals[a].value + totals[a].cash)}` : ''}` }))],
      (id) => {
        holdAccount = id;
        renderHoldings();
        onFilterChanged();
      },
    );
    pressed($('hold-account-seg'), holdAccount);
    if (holdAccount !== 'ALL') {
      ps = ps.filter((p) => p.accountId === holdAccount);
      cashMap = { [holdAccount]: cashMap[holdAccount] ?? 0 };
    } else {
      ps.sort((a, b) => accounts.indexOf(a.accountId ?? '') - accounts.indexOf(b.accountId ?? '') || b.valueKRW - a.valueKRW);
    }
    $('cash-edit').textContent = holdAccount === 'ALL' ? '현금 수정' : `${holdAccount} 현금 수정`;
  }
  const multi = excel ? holdAccount === 'ALL' : model.accountFilter && accountIds().length > 1;
  const cash = Object.values(cashMap).reduce((a, b) => a + b, 0);
  const total = ps.reduce((s, p) => s + p.valueKRW, 0) + cash || 1;
  const max = Math.max(1, ...ps.map((p) => p.valueKRW));
  $('hold-empty').hidden = ps.length > 0;
  $('hold-wrap').hidden = ps.length === 0;
  $('hold-cards').hidden = ps.length === 0;
  $('hold-empty').textContent = excel
    ? `${holdAccount === 'ALL' ? '' : `${holdAccount} 계좌에 `}보유 종목이 없습니다. "+ 종목 추가"로 입력하거나 "② 최신 정보 가져오기"로 NH 계좌를 채우세요.`
    : '보유 종목 정보는 동기화 후 표시됩니다. 그룹별 비중의 "+ 종목 직접 추가"로 입력한 종목은 여기에도 나옵니다.';
  const asOf = excel && excelBook!.holdings.asOf ? ` · ${liveTimeLabel(excelBook!.holdings.asOf)} 기준` : '';
  $('hold-count').textContent = ps.length || cash ? `${aggregateByKey(ps).length}개 종목${cash ? ` · 현금 ${won(cash)}` : ''} · 합계 ${wonShort(total)}${asOf}` : '';
  // 컬럼: 설정에서 고른 순서 · 표시 (계좌 열은 전체 계좌를 볼 때만)
  const cols = visibleColumns(holdCols).filter((c) => c !== 'account' || multi);
  const meta = new Map(HOLD_COLUMNS.map((c) => [c.id, c]));
  const cell = (c: HoldColumn, p: Position): string => {
    const profit = p.valueKRW - p.costKRW;
    const rate = p.costKRW > 0 ? profit / p.costKRW : 0;
    const acc = p.accountId ?? '';
    const api = excel && isApiAccount(acc);
    switch (c) {
      case 'account':
        return `<span class="chip"${api ? ' title="NH 동기화로 채운 계좌"' : ''}>${escapeHtml(excel ? acc : acc ? accountName(acc) : '-')}${api ? ' · API' : ''}</span>`;
      case 'group':
        return `<span class="name"><span class="swatch sm" style="background:${customColor(store.members[p.key] ?? UNGROUPED_ID)}"></span>${escapeHtml(groupNameOf(p.key))}</span>`;
      case 'quantity':
        return number(p.quantity);
      case 'avg':
        return p.avgPrice ? unitPrice(p.avgPrice, p.currency) : '-';
      case 'price':
        return priceCell(p);
      case 'change':
        return p.change == null ? '<span class="muted" title="동기화 후 표시">-</span>' : signed(p.change, pctSigned(p.change));
      case 'close':
        return p.close == null ? '<span class="muted" title="동기화 후 표시">-</span>' : unitPrice(p.close, p.currency);
      case 'closeChange':
        return p.closeChange == null ? '<span class="muted" title="동기화 후 표시">-</span>' : signed(p.closeChange, pctSigned(p.closeChange));
      case 'value':
        return won(p.valueKRW);
      case 'pnl':
        return p.price === null ? '-' : signed(profit, wonSigned(profit));
      case 'rate':
        return p.price === null ? '-' : signed(rate, pctSigned(rate));
      case 'weight':
        return `${pct(p.valueKRW / total, 1)}<span class="bar-cell"><span style="width:${(p.valueKRW / max) * 100}%"></span></span>`;
    }
  };
  const th = (c: HoldColumn) => `<th draggable="true" data-col="${c}" class="${meta.get(c)!.left ? 'left ' : ''}draggable" title="끌어서 순서 바꾸기">${meta.get(c)!.label}</th>`;
  $('hold-table').innerHTML = `<thead><tr><th>종목</th>${cols.map(th).join('')}<th></th></tr></thead>
    <tbody>${ps
      .map((p) => {
        const acc = p.accountId ?? '';
        const dir = diff?.holdingDirs[`${acc}:${p.key}`];
        const rowCls = dir ? ` class="tick-row-${dir}"` : '';
        const actions = excel
          ? `<button type="button" class="mini" data-act="edit-holding" data-account="${escapeHtml(acc)}" data-key="${escapeHtml(p.key)}" aria-label="${escapeHtml(p.name)} 수정">✎</button>
             <button type="button" class="mini danger" data-act="delete-holding" data-account="${escapeHtml(acc)}" data-key="${escapeHtml(p.key)}" aria-label="${escapeHtml(p.name)} 삭제">✕</button>`
          : `<button type="button" class="mini" data-act="edit-stock" data-key="${escapeHtml(p.key)}" aria-label="${escapeHtml(p.name)} 수정">✎</button>`;
        return `<tr${rowCls}>
          <td>${escapeHtml(p.name)}${p.code && p.code !== p.name ? `<span class="code">${escapeHtml(p.code)}</span>` : ''}${p.manual ? ' <span class="chip">직접</span>' : ''}</td>
          ${cols.map((c) => `<td${meta.get(c)!.left ? ' class="left"' : ''}>${cell(c, p)}</td>`).join('')}
          <td class="actions">${actions}</td>
        </tr>`;
      })
      .join('')}</tbody>`;

  // 좁은 화면(모바일 · 폴드 접힘): 토스 스타일 종목 카드 리스트
  $('hold-cards').innerHTML = ps
    .map((p) => {
      const profit = p.valueKRW - p.costKRW;
      const rate = p.costKRW > 0 ? profit / p.costKRW : 0;
      const acc = p.accountId ?? '';
      const dir = diff?.holdingDirs[`${acc}:${p.key}`];
      const cardTick = dir ? ` tick-${dir}` : '';
      const accChip = multi ? `<span class="chip">${escapeHtml(excel ? acc : acc ? accountName(acc) : '-')}</span>` : '';
      const grp = groupNameOf(p.key);
      const grpChip = grp && grp !== UNGROUPED ? `<span class="chip">${escapeHtml(grp)}</span>` : '';
      const curPrice = p.price != null ? unitPrice(p.price, p.currency) : '-';
      const hasRate = p.change != null || p.closeChange != null;
      const rateFmt = (v: number | null | undefined) => (v == null ? '<span class="muted">-</span>' : signed(v, pctSigned(v)));
      const dailyLine = hasRate
        ? `<div class="sc-extra"><span class="nowrap">오늘 ${rateFmt(p.change)}</span><span class="sc-dot">·</span><span class="nowrap">종가 ${rateFmt(p.closeChange)}</span></div>`
        : '';
      return `<div class="stock-card${cardTick}" data-key="${escapeHtml(p.key)}" data-account="${escapeHtml(acc)}" role="button" tabindex="0">
        <div class="sc-left">
          <div class="sc-title-row">
            <span class="sc-name">${escapeHtml(p.name)}</span>
          </div>
          <div class="sc-meta">${accChip}${grpChip}<span class="nowrap">${number(p.quantity)}주 · ${curPrice}</span></div>
        </div>
        <div class="sc-right">
          <div class="sc-value">${won(p.valueKRW)}</div>
          <div class="sc-sub">${p.price === null ? '-' : `<span class="${tone(profit)}">${wonSigned(profit)} (${pctSigned(rate)})</span>`}</div>
          ${dailyLine}
        </div>
        ${excel ? `<div class="sc-actions"><button type="button" class="mini danger" data-act="delete-holding" data-account="${escapeHtml(acc)}" data-key="${escapeHtml(p.key)}" aria-label="${escapeHtml(p.name)} 삭제">✕</button></div>` : ''}
      </div>`;
    })
    .join('');
}

// ─── 보유 종목 컬럼 설정 ──────────────────────────────────────

let holdCols: ColumnPrefs = loadPrefs();

function setHoldCols(next: ColumnPrefs) {
  holdCols = next;
  savePrefs(next);
  renderHoldings();
}

function buildColumnControls() {
  $('hold-cols-btn').addEventListener('click', () => openColumnDialog());
  // 머리글을 끌어서 순서 바꾸기 (PC)
  let dragging: HoldColumn | null = null;
  const table = $('hold-table');
  table.addEventListener('dragstart', (e) => {
    const t = (e.target as HTMLElement).closest<HTMLElement>('th[data-col]');
    if (!t) return;
    dragging = t.dataset.col as HoldColumn;
    e.dataTransfer?.setData('text/plain', dragging);
    t.classList.add('dragging');
  });
  table.addEventListener('dragover', (e) => {
    const t = (e.target as HTMLElement).closest<HTMLElement>('th[data-col]');
    if (!dragging || !t) return;
    e.preventDefault();
    table.querySelectorAll('th.drop-target').forEach((x) => x.classList.remove('drop-target'));
    t.classList.add('drop-target');
  });
  table.addEventListener('dragend', () => {
    dragging = null;
    table.querySelectorAll('th.dragging, th.drop-target').forEach((x) => x.classList.remove('dragging', 'drop-target'));
  });
  table.addEventListener('drop', (e) => {
    const t = (e.target as HTMLElement).closest<HTMLElement>('th[data-col]');
    if (!dragging || !t) return;
    e.preventDefault();
    const target = t.dataset.col as HoldColumn;
    if (target !== dragging) setHoldCols(moveColumn(holdCols, dragging, holdCols.order.indexOf(target)));
    dragging = null;
  });
}

/** 컬럼 표시 · 순서 창 (변경은 바로 적용) */
function openColumnDialog() {
  let dlg = document.getElementById('cols-dialog') as HTMLDialogElement | null;
  if (!dlg) {
    dlg = document.createElement('dialog');
    dlg.id = 'cols-dialog';
    dlg.className = 'dialog';
    document.body.appendChild(dlg);
  }
  const d = dlg;
  const draw = () => {
    const meta = new Map(HOLD_COLUMNS.map((c) => [c.id, c]));
    d.innerHTML = `<div class="dialog-form">
        <h3>보유 종목 컬럼</h3>
        <p class="hint">보일 컬럼을 고르고 ▲▼로 순서를 바꿉니다. 표 머리글을 끌어서 옮길 수도 있습니다. '종목' 열은 항상 맨 앞입니다.</p>
        <ol class="col-list">${holdCols.order
          .map((c, i) => {
            const m = meta.get(c)!;
            const on = !holdCols.hidden.includes(c);
            return `<li>
              <label><input type="checkbox" data-col="${c}" ${on ? 'checked' : ''} /> ${m.label}${m.note ? ` <small>${m.note}</small>` : ''}</label>
              <span class="col-move">
                <button type="button" class="mini" data-up="${c}" ${i === 0 ? 'disabled' : ''} aria-label="${m.label} 위로">▲</button>
                <button type="button" class="mini" data-down="${c}" ${i === holdCols.order.length - 1 ? 'disabled' : ''} aria-label="${m.label} 아래로">▼</button>
              </span>
            </li>`;
          })
          .join('')}</ol>
        <div class="dialog-actions">
          <button type="button" class="btn" data-reset>기본값으로</button>
          <button type="button" class="btn primary" data-close>닫기</button>
        </div>
      </div>`;
  };
  draw();
  d.onchange = (e) => {
    const box = e.target as HTMLInputElement;
    if (box.dataset.col) setHoldCols(toggleColumn(holdCols, box.dataset.col as HoldColumn, box.checked));
  };
  d.onclick = (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button');
    if (!b) return;
    if (b.dataset.close !== undefined) return d.close();
    if (b.dataset.reset !== undefined) setHoldCols(defaultPrefs());
    const up = b.dataset.up as HoldColumn | undefined;
    const down = b.dataset.down as HoldColumn | undefined;
    if (up) setHoldCols(moveColumn(holdCols, up, holdCols.order.indexOf(up) - 1));
    if (down) setHoldCols(moveColumn(holdCols, down, holdCols.order.indexOf(down) + 1));
    draw();
    (d.querySelector(`button[data-${up ? 'up' : 'down'}="${up ?? down}"]`) as HTMLElement | null)?.focus();
  };
  d.showModal();
}

// ─── 관심 종목 ───────────────────────────────────────────────

/** 관심 종목에서 고른 그룹 (비어 있으면 전체) */
let watchGroups: string[] = [];

function watchChanged(next: Watchlist) {
  if (!excelBook) return;
  excelBook.watchlist = next;
  saveExcelLocal();
  renderWatchlist();
}

function renderWatchlist(diff?: TickDiff) {
  // 엑셀을 불러오기 전에는 샘플 목록을 읽기 전용으로 (그룹 고르기만 됨)
  const on = !!excelBook && model.source === 'excel';
  for (const id of ['watch-add', 'watch-group-add']) $(id).hidden = !on;
  const w = on ? excelBook!.watchlist : DUMMY_WATCHLIST;
  const groups = [...w.groups, ...(w.items.some((i) => !i.group) ? [WATCH_UNGROUPED] : [])];
  watchGroups = watchGroups.filter((g) => groups.includes(g));
  const box = $('watch-group-seg');
  const count = (g: string) => w.items.filter((i) => (i.group || WATCH_UNGROUPED) === g).length;
  box.innerHTML = [{ id: '', label: `전체 ${w.items.length}` }, ...groups.map((g) => ({ id: g, label: `${g} ${count(g)}` }))]
    .map((i) => `<button type="button" data-g="${escapeHtml(i.id)}" aria-pressed="${i.id ? watchGroups.includes(i.id) : !watchGroups.length}">${escapeHtml(i.label)}</button>`)
    .join('');
  box.onclick = (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-g]');
    if (!b) return;
    const g = b.dataset.g!;
    if (!g) watchGroups = [];
    else watchGroups = watchGroups.includes(g) ? watchGroups.filter((x) => x !== g) : [...watchGroups, g];
    if (watchGroups.length === groups.length) watchGroups = [];
    renderWatchlist();
    onFilterChanged();
  };
  $('watch-group-edit').hidden = !on || !w.groups.length;
  $('watch-market-add').hidden = !on || missingMarketItems(w) === 0;

  const items = watchItemsIn(w, watchGroups);
  $('watch-empty').hidden = items.length > 0;
  $('watch-wrap').hidden = items.length === 0;
  $('watch-cards').hidden = items.length === 0;
  $('watch-empty').textContent = w.items.length
    ? '고른 그룹에 종목이 없습니다.'
    : '"+ 그룹"으로 그룹을 만들고 "+ 종목 추가"로 종목을 넣으세요. 시세는 ② 최신 정보 가져오기 때 받습니다.';
  $('watch-count').textContent = !on ? `샘플 ${items.length}개 · 값은 임의` : w.quotedAt ? `${items.length}개 · ${liveTimeLabel(w.quotedAt)} 시세` : `${items.length}개`;
  const dash = '<span class="muted" title="동기화 후 표시">-</span>';
  // 지수는 포인트, 환율은 소수 둘째 자리까지 원, 금은 원/g
  const price = (v: number | null | undefined, i: WatchItem) => {
    if (v == null) return dash;
    const m = marketInfo(i.code);
    if (m) return `${number(v)}${m.unit}`;
    return unitPrice(v, i.currency);
  };
  const tag = (i: WatchItem) => {
    const kind = marketKind(i.code);
    const m = marketInfo(i.code);
    if (kind) return ` <span class="chip">${m && m.region !== '기타' ? `${m.region} ` : ''}${kind === 'index' ? '지수' : kind === 'fx' ? '환율' : '금'}</span>`;
    return i.currency === 'USD' ? ' <span class="chip">미국</span>' : '';
  };
  const rate = (v: number | null | undefined) => (v == null ? dash : signed(v, pctSigned(v)));
  $('watch-table').innerHTML = `<thead><tr><th>종목</th><th class="left">그룹</th><th>현재가</th><th>등락률</th><th>종가</th><th>종가 등락률</th><th></th></tr></thead>
    <tbody>${items
      .map((i) => {
        const g = i.group || WATCH_UNGROUPED;
        const dir = diff?.watchDirs[`${i.group}:${i.code}`];
        const rowCls = dir ? ` class="tick-row-${dir}"` : '';
        return `<tr${rowCls}>
          <td>${escapeHtml(i.name)}${i.name === i.code || marketKind(i.code) ? '' : `<span class="code">${escapeHtml(i.code)}</span>`}${tag(i)}</td>
          <td class="left"><span class="chip">${escapeHtml(g)}</span></td>
          <td>${price(i.price, i)}</td>
          <td>${rate(i.change)}</td>
          <td>${price(i.close, i)}</td>
          <td>${rate(i.closeChange)}</td>
          <td class="actions">${on ? `
            <button type="button" class="mini" data-act="watch-move" data-code="${escapeHtml(i.code)}" data-group="${escapeHtml(i.group)}" aria-label="${escapeHtml(i.name)} 그룹 바꾸기">✎</button>
            <button type="button" class="mini danger" data-act="watch-remove" data-code="${escapeHtml(i.code)}" data-group="${escapeHtml(i.group)}" aria-label="${escapeHtml(i.name)} 빼기">✕</button>` : ''}
          </td>
        </tr>`;
      })
      .join('')}</tbody>`;

  // 좁은 화면(모바일 · 폴드 접힘): 관심 종목 시세 카드 리스트
  $('watch-cards').innerHTML = items
    .map((i) => {
      const g = i.group || WATCH_UNGROUPED;
      const dir = diff?.watchDirs[`${i.group}:${i.code}`];
      const cardTick = dir ? ` tick-${dir}` : '';
      const closeInfo = i.close != null ? `종가 ${price(i.close, i)}${i.closeChange != null ? ` (${pctSigned(i.closeChange)})` : ''}` : '';
      return `<div class="stock-card${cardTick}">
        <div class="sc-left">
          <div class="sc-title-row">
            <span class="sc-name">${escapeHtml(i.name)}</span>
          </div>
          <div class="sc-meta"><span class="chip">${escapeHtml(g)}</span>${tag(i)}${closeInfo ? `<span>${closeInfo}</span>` : ''}</div>
        </div>
        <div class="sc-right">
          <div class="sc-value">${price(i.price, i)}</div>
          <div class="sc-sub">${rate(i.change)}</div>
        </div>
        ${on ? `<div class="sc-actions">
          <button type="button" class="mini" data-act="watch-move" data-code="${escapeHtml(i.code)}" data-group="${escapeHtml(i.group)}" aria-label="${escapeHtml(i.name)} 그룹 바꾸기">✎</button>
          <button type="button" class="mini danger" data-act="watch-remove" data-code="${escapeHtml(i.code)}" data-group="${escapeHtml(i.group)}" aria-label="${escapeHtml(i.name)} 빼기">✕</button>
        </div>` : ''}
      </div>`;
    })
    .join('');
}

const watchGroupOptions = () => [...(excelBook?.watchlist.groups ?? []), WATCH_UNGROUPED].map((g) => ({ value: g, label: g }));

function buildWatchControls() {
  $('watch-group-add').addEventListener('click', () => {
    if (!excelBook) return;
    openForm({
      title: '관심 종목 그룹 만들기',
      description: '예: 반도체, 배당 후보, 미국 빅테크',
      fields: [{ name: 'name', label: '그룹 이름', required: true }],
      submitLabel: '만들기',
      onSubmit: (v) => {
        const next = addWatchGroup(excelBook!.watchlist, v.name);
        watchGroups = [next.groups.at(-1)!];
        watchChanged(next);
      },
    });
  });
  $('watch-group-edit').addEventListener('click', () => {
    if (!excelBook?.watchlist.groups.length) return;
    const groups = excelBook.watchlist.groups;
    openForm({
      title: '관심 종목 그룹 편집',
      fields: [
        { name: 'group', label: '그룹', type: 'select', value: watchGroups.find((g) => groups.includes(g)) ?? groups[0], options: groups.map((g) => ({ value: g, label: g })) },
        { name: 'action', label: '할 일', type: 'select', value: 'rename', options: [{ value: 'rename', label: '이름 바꾸기' }, { value: 'delete', label: '그룹 지우기 (종목은 미분류로)' }] },
        { name: 'name', label: '새 이름', hint: '이름 바꾸기일 때만' },
      ],
      onSubmit: (v) => {
        const w = excelBook!.watchlist;
        if (v.action === 'delete') {
          watchGroups = watchGroups.filter((g) => g !== v.group);
          watchChanged(deleteWatchGroup(w, v.group));
        } else {
          watchGroups = watchGroups.map((g) => (g === v.group ? v.name.trim() : g));
          watchChanged(renameWatchGroup(w, v.group, v.name));
        }
      },
    });
  });
  $('watch-add').addEventListener('click', () => void dialogWatchAdd());
  $('watch-market-add').addEventListener('click', () => {
    if (!excelBook) return;
    watchChanged(addMarketItems(excelBook.watchlist));
    showNote('관심 종목에 "발견" 그룹(코스피 · 나스닥 · S&P500 · 다우존스 · 필라델피아 반도체 · 원/달러 · 원/엔 · 금)을 넣었습니다. 시세는 "최신 정보 가져오기" 때 받습니다. 코스닥 지수는 NH Open API 에서 조회되지 않습니다.');
  });
  document.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-act^="watch-"]');
    if (!b || !excelBook) return;
    const { act, code, group } = b.dataset;
    const w = excelBook.watchlist;
    const item = w.items.find((i) => i.code === code && i.group === group);
    if (!item) return;
    if (act === 'watch-remove') {
      openConfirm('관심 종목 빼기', `'${item.name}'을(를) ${group || WATCH_UNGROUPED}에서 뺍니다.`, '빼기', () => watchChanged(removeWatchItem(w, item.code, item.group)));
    }
    if (act === 'watch-move') {
      openForm({
        title: `${item.name} 그룹`,
        fields: [{ name: 'group', label: '그룹', type: 'select', value: item.group || WATCH_UNGROUPED, options: watchGroupOptions() }],
        onSubmit: (v) => watchChanged(moveWatchItem(w, item.code, item.group, v.group)),
      });
    }
  });
}

/** 종목 추가: 이름 · 코드를 치면 NH 종목 목록에서 후보를 보여준다 */
async function dialogWatchAdd() {
  if (!excelBook) return;
  const list = await loadInstruments(loadSyncSettings()).catch((): Instrument[] => []);
  const defaultGroup = watchGroups.find((g) => g !== WATCH_UNGROUPED) ?? excelBook.watchlist.groups[0] ?? WATCH_UNGROUPED;
  const resolve = (text: string): Instrument | null => {
    const t = text.trim();
    const code = /\(([^()]+)\)\s*(?:·\s*[^()·]+)?$/.exec(t)?.[1]?.trim().toUpperCase() ?? t.toUpperCase();
    return list.find((i) => i.code === code) ?? list.find((i) => i.name === t) ?? searchInstruments(list, t, 1)[0] ?? null;
  };
  openForm({
    title: '관심 종목 추가',
    description: `${list.some((i) => i.market === 'US') ? '종목 이름이나 코드(국내 6자리 · 미국 티커)를 입력하면 후보가 나옵니다.' : '종목 이름이나 코드를 입력하면 후보가 나옵니다. 미국 종목은 "종목 목록 업데이트"를 한 번 누르면 이름으로도 찾을 수 있습니다.'} 지수 · 환율 · 금은 이름이나 지역으로 찾으세요 (예: 니케이, 일본, 유로, 환율).`,
    fields: [
      { name: 'stock', label: '종목', placeholder: 'TIGER 미국S&P500 · 360750 · SCHD · 니케이 · 환율', required: true },
      { name: 'group', label: '그룹', type: 'select', value: defaultGroup, options: watchGroupOptions() },
    ],
    submitLabel: '추가',
    onSubmit: (v) => {
      let found = resolve(v.stock);
      // 목록에 없는 미국 티커도 그대로 받는다
      if (!found && /^[A-Za-z.]{1,6}$/.test(v.stock.trim())) found = { code: v.stock.trim().toUpperCase(), name: v.stock.trim().toUpperCase(), market: 'US' };
      if (!found) throw new Error('종목 목록에서 찾지 못했습니다. 이름을 더 정확히 입력하거나 코드를 넣어 보세요');
      const m = marketInfo(found.code);
      watchChanged(addWatchItem(excelBook!.watchlist, m ? marketWatchItem(m) : { code: found.code, name: found.name, currency: found.market === 'US' ? 'USD' : 'KRW' }, v.group));
      showNote(`${found.name}을(를) 관심 종목에 넣었습니다. 시세는 "② 최신 정보 가져오기" 때 받습니다.`);
    },
  });
  // 입력하는 대로 후보 (datalist)
  const input = document.getElementById('f-stock') as HTMLInputElement | null;
  if (!input) return;
  const dl = document.createElement('datalist');
  dl.id = 'watch-suggest';
  input.after(dl);
  input.setAttribute('list', dl.id);
  input.addEventListener('input', () => {
    const q = input.value.trim();
    const hits = q.length < 1 ? [] : [...list.filter((i) => i.code === q.toUpperCase()), ...searchInstruments(list, q, 12)].slice(0, 12);
    const label = (i: Instrument) => {
      const m = marketInfo(i.code);
      if (m) return ` · ${m.region} ${marketKind(i.code) === 'index' ? '지수' : marketKind(i.code) === 'fx' ? '환율' : '금'}`;
      return i.market === 'US' ? ' · 미국' : '';
    };
    dl.innerHTML = hits.map((i) => `<option value="${escapeHtml(`${i.name} (${i.code})${label(i)}`)}"></option>`).join('');
  });
}

main().catch((e) => {
  console.error(e);
  document.getElementById('app')!.insertAdjacentHTML('afterbegin', `<p class="card">데이터를 불러오지 못했습니다: ${escapeHtml(String(e))}</p>`);
});
