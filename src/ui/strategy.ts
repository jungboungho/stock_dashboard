// ─────────────────────────────────────────────────────────────
// 분석 → 전략 서브탭 렌더링 · 설정 수정 다이얼로그
// ─────────────────────────────────────────────────────────────

import {
  defaultStrategyConfig,
  normalizeStrategyConfig,
  type AccountPlaybook,
  type BucketStatus,
  type ChecklistItem,
  type StrategyConfig,
  type StrategyEvaluation,
} from '../domain/strategy';
import { escapeHtml, number, won, wonShort } from '../format';
import { openConfirm, openForm, parseNumber } from './dialog';

export interface StrategyUiHooks {
  onConfigChange: (next: StrategyConfig) => void;
  onFetchNdx?: () => Promise<void>;
  canFetchNdx: boolean;
  fetchingNdx: boolean;
}

const pct1 = (n: number) => `${n.toFixed(1)}%`;
const signedPct1 = (n: number) => `${n > 0 ? '+' : ''}${n.toFixed(1)}%p`;
const signedWonShort = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${wonShort(Math.abs(n))}`;

const BUCKET_COLOR: Record<BucketStatus['id'], string> = {
  nasdaq2x: 'var(--series-1)',
  dividend: 'var(--series-3)',
  tech1x: 'var(--series-7)',
  safety: 'var(--series-4)',
  cleanup: 'var(--up)',
  cash: 'var(--series-cash)',
};

export function renderStrategyPane(
  container: HTMLElement,
  ev: StrategyEvaluation,
  cfg: StrategyConfig,
  hooks: StrategyUiHooks,
) {
  const r = ev.regime;
  const athDateTag = r.athDate ? ` · ${r.athDate}` : '';
  const breakoutNote =
    r.ndxAth > r.breakoutBase + 0.05 && r.breakoutPct !== null
      ? ` · 신고가 돌파 기준(${number(r.breakoutBase)}) 대비 ${r.breakoutPct >= 0 ? '+' : ''}${r.breakoutPct.toFixed(2)}%`
      : '';
  const ndxDeltaText =
    r.deltaPct === null
      ? `역대 최고점 ${number(r.ndxAth)}${athDateTag} (자동 갱신)`
      : `역대 최고점 ${number(r.ndxAth)}${athDateTag} 대비 ${r.deltaPct >= 0 ? '+' : ''}${r.deltaPct.toFixed(2)}%${breakoutNote} (신고점 자동 갱신)`;
  const regimeTone =
    r.id === 'mdd10' || r.id === 'mdd20' || r.id === 'mdd30'
      ? 'down'
      : r.id === 'ath10' || r.id === 'ath20'
        ? 'up'
        : 'flat';

  const nextTriggersHtml =
    r.ndxCurrent && (r.nextUp || r.nextDown)
      ? `<div class="st-triggers">
          ${r.nextUp ? `<span class="st-trig up">▲ ${escapeHtml(r.nextUp.label)}: <b>${number(r.nextUp.triggerPrice)}</b> (+${r.nextUp.pctAway.toFixed(1)}%)</span>` : ''}
          ${r.nextDown ? `<span class="st-trig down">▼ ${escapeHtml(r.nextDown.label)}: <b>${number(r.nextDown.triggerPrice)}</b> (${r.nextDown.pctAway.toFixed(1)}%)</span>` : ''}
        </div>`
      : '';

  const nowItems = ev.checklist.filter((c) => c.urgency === 'now');
  const schedItems = ev.checklist.filter((c) => c.urgency === 'scheduled');
  const doneItems = ev.checklist.filter((c) => c.done);

  const renderCheckRow = (c: ChecklistItem) => {
    const toneCls = c.done ? 'done' : c.urgency;
    const badgeCls = c.done ? 'ok' : c.urgency === 'now' ? 'now' : 'scheduled';
    const badgeText = c.autoDone ? '자동 완료' : c.badge;
    return `<label class="st-check ${toneCls}">
      <input type="checkbox" data-mile="${escapeHtml(c.id)}" ${c.syncBreakoutOnCheck ? 'data-sync-breakout="1"' : ''} ${c.resetIsaCycleOnCheck ? 'data-reset-isa="1"' : ''} ${c.recordSchdSplitId ? `data-schd-split="${escapeHtml(c.recordSchdSplitId)}"` : ''} ${c.done ? 'checked' : ''} ${c.autoDone ? 'disabled' : ''} />
      <div class="st-check-body">
        <div class="st-check-head">
          <span class="st-badge ${badgeCls}">${escapeHtml(badgeText)}</span>
          <strong>${escapeHtml(c.title)}</strong>
          ${c.amountKRW ? `<span class="st-amt">${wonShort(c.amountKRW)}</span>` : ''}
        </div>
        <p class="st-priority-detail">${escapeHtml(c.detail)}</p>
      </div>
    </label>`;
  };

  const activeChecklistHtml =
    nowItems.length || schedItems.length
      ? `${nowItems.map(renderCheckRow).join('')}${schedItems.map(renderCheckRow).join('')}`
      : '<div class="st-priority monitor"><strong>현재 즉시 처리할 액션이 없습니다</strong><p class="st-priority-detail">정기입금과 나스닥 MDD · 신고가 트리거 도달 시 자동으로 할 일이 표시됩니다.</p></div>';

  const doneChecklistHtml = doneItems.length
    ? `<details class="st-done-details">
        <summary>완료된 항목 ${doneItems.length}건 보기</summary>
        <div class="st-checklist done-list">${doneItems.map(renderCheckRow).join('')}</div>
      </details>`
    : '';

  const bucketsHtml = ev.buckets
    .map((b) => {
      const maxScale = Math.max(60, b.currentPct, b.targetPct);
      const curW = Math.min(100, (b.currentPct / maxScale) * 100);
      const tgtL = Math.min(99, (b.targetPct / maxScale) * 100);
      const gapBadge =
        b.id === 'cleanup'
          ? b.currentKRW > 10_000
            ? `<span class="chip warn">정리 ${wonShort(b.currentKRW)}</span>`
            : '<span class="chip ok">정리 완료</span>'
          : b.id === 'cash'
            ? `<span class="chip">투입 대기</span>`
            : b.status === 'ok'
              ? '<span class="chip ok">목표 근접</span>'
              : `<span class="chip ${b.gapPct > 0 ? 'up-chip' : 'down-chip'}">${signedPct1(b.gapPct)} · ${signedWonShort(b.gapKRW)}</span>`;
      const itemsText = b.items
        .slice(0, 4)
        .map((i) => `${i.account} ${i.name} ${wonShort(i.valueKRW)}`)
        .join(' · ');
      return `<div class="st-bucket">
        <div class="st-bucket-top">
          <span class="st-bucket-name"><span class="swatch" style="background:${BUCKET_COLOR[b.id]}"></span>${escapeHtml(b.label)}</span>
          ${gapBadge}
        </div>
        <div class="st-bucket-nums">
          <strong>${pct1(b.currentPct)}</strong>
          <span class="muted">${wonShort(b.currentKRW)}</span>
          ${b.id !== 'cash' ? `<span class="st-target-lbl">목표 ${pct1(b.targetPct)} (${wonShort(b.targetKRW)})</span>` : ''}
        </div>
        <div class="st-bar-track" aria-hidden="true">
          <div class="st-bar-fill" style="width:${curW.toFixed(1)}%;background:${BUCKET_COLOR[b.id]}"></div>
          ${b.targetPct > 0 ? `<div class="st-bar-marker" style="left:${tgtL.toFixed(1)}%" title="목표 ${pct1(b.targetPct)}"></div>` : ''}
        </div>
        ${itemsText ? `<div class="st-bucket-items">${escapeHtml(itemsText)}${b.items.length > 4 ? ` 외 ${b.items.length - 4}건` : ''}</div>` : ''}
      </div>`;
    })
    .join('');

  const bandsHtml = r.bands
    .map(
      (b) => `<tr class="${b.active ? 'st-band-active' : ''}">
        <td>${b.active ? '<span class="st-now-dot" aria-hidden="true"></span>' : ''}<b>${escapeHtml(b.label)}</b></td>
        <td>${number(b.triggerPrice)}</td>
        <td><b>${b.target2xPct}%</b></td>
        <td class="left">${escapeHtml(b.action)}</td>
      </tr>`,
    )
    .join('');

  const accountHtml = ev.accountPlans
    .map((a: AccountPlaybook) => {
      const actionRows = a.actions
        .map((act) => {
          const kindLabel = act.kind === 'sell' ? '매도' : act.kind === 'buy' ? '매수' : act.kind === 'rebalance' ? '스위칭' : '유지';
          const amt = act.kind === 'sell' ? `−${wonShort(act.amountKRW)}` : act.kind === 'buy' || act.kind === 'rebalance' ? `+${wonShort(act.amountKRW)}` : wonShort(act.amountKRW);
          return `<div class="st-act-row">
            <span class="st-act-tag ${act.kind}">${kindLabel}</span>
            <div class="st-act-body">
              <div class="st-act-title"><span>${escapeHtml(act.name)}${act.quantity ? ` <small class="muted">(${number(act.quantity)}주)</small>` : ''}</span><strong>${amt}</strong></div>
              <small class="muted">${escapeHtml(act.note)}</small>
            </div>
          </div>`;
        })
        .join('');
      const stCls = a.status === 'aligned' ? 'ok' : a.status === 'action-now' ? 'now' : 'scheduled';
      return `<div class="st-acc-card">
        <div class="st-acc-head">
          <div>
            <strong>${escapeHtml(a.account)}</strong>
            <span class="muted">${wonShort(a.totalKRW)} (${pct1(a.weightPct)})</span>
          </div>
          <div class="st-acc-badges">
            <span class="chip">${escapeHtml(a.taxBadge)}</span>
            <span class="st-badge ${stCls}">${escapeHtml(a.statusLabel)}</span>
          </div>
        </div>
        <p class="st-acc-rule">${escapeHtml(a.ruleSummary)}</p>
        <div class="st-act-list">${actionRows || '<p class="muted">실행할 매매 없음</p>'}</div>
      </div>`;
    })
    .join('');

  const depositsHtml = ev.deposits
    .map((d) => {
      const cumLine =
        d.cumulativeKRW !== undefined && d.cumulativeCapKRW
          ? `<div class="st-dep-sub">누적 납입 ${wonShort(d.cumulativeKRW)} / 한도 ${wonShort(d.cumulativeCapKRW)} (${Math.min(100, (d.cumulativeKRW / d.cumulativeCapKRW) * 100).toFixed(0)}%)</div>`
          : '';
      return `<div class="st-dep-item">
        <div class="st-dep-top">
          <strong>${escapeHtml(d.label)}</strong>
          <span><b>${wonShort(d.yearDepositedKRW)}</b> / ${wonShort(d.annualGoalKRW)} (${d.progressPct.toFixed(0)}%)</span>
        </div>
        <div class="st-bar-track"><div class="st-bar-fill" style="width:${d.progressPct.toFixed(1)}%;background:var(--accent)"></div></div>
        <div class="st-dep-sub">${escapeHtml(d.ruleNote)} · 올해 잔여 ${wonShort(d.remainingKRW)}</div>
        ${cumLine}
      </div>`;
    })
    .join('');

  const totalAnnualGoal = cfg.annualDeposits.isa + cfg.annualDeposits.pension1 + cfg.annualDeposits.irp;

  container.innerHTML = `
    <div class="card-head">
      <div>
        <h2 id="strategy-title">리밸런싱 전략 점검</h2>
        <p class="hint">최종 공격형 바벨 · 세금 최적화 기준과 현재 보유 종목을 실시간 비교합니다</p>
      </div>
      <div class="action-pills">
        <button type="button" class="btn small-btn" data-st-act="edit-targets">목표 비중</button>
        <button type="button" class="btn small-btn" data-st-act="edit-bands">MDD 밴드</button>
        <button type="button" class="btn small-btn" data-st-act="edit-deposits">입금 · 세제</button>
        <button type="button" class="btn small-btn" data-st-act="reset">초기화</button>
      </div>
    </div>

    <!-- 1. 핵심 요약 KPI -->
    <div class="mini-kpis st-kpis">
      <div><div class="label">실질 주식 노출도</div><div class="value">${pct1(ev.effectiveExposurePct)} <small class="muted">/ 목표 ${pct1(ev.targetExposurePct)}</small></div></div>
      <div><div class="label">현재 나스닥 종합 구간</div><div class="value"><span class="${regimeTone}">${escapeHtml(r.label)}</span></div></div>
      <div><div class="label">목표 2배 비중</div><div class="value">${r.target2xPct}% <small class="muted">(평시 ${r.base2xPct}%)</small></div></div>
      <div><div class="label">연간 정기입금 계획</div><div class="value">${wonShort(totalAnnualGoal)}</div></div>
    </div>

    <!-- 2. 상황별 동적 실행 체크리스트 -->
    <div class="st-section">
      <div class="st-sec-head">
        <div>
          <h3>상황별 실행 체크리스트</h3>
          <p class="hint">${ev.year}년 ${ev.month}월 · 계좌·입금 업데이트 시 완료된 항목은 자동 체크됩니다 (직접 체크 가능)</p>
        </div>
        <div class="st-counts">
          ${nowItems.length ? `<span class="st-badge now">지금 실행 ${nowItems.length}</span>` : ''}
          ${schedItems.length ? `<span class="st-badge scheduled">예정 · 대기 ${schedItems.length}</span>` : ''}
          ${doneItems.length ? `<span class="st-badge ok">완료 ${doneItems.length}</span>` : ''}
        </div>
      </div>
      <div class="st-checklist">${activeChecklistHtml}</div>
      ${doneChecklistHtml}
    </div>

    <!-- 2. 자산군 목표 vs 현재 괴리율 -->
    <div class="st-section">
      <div class="st-sec-head">
        <h3>자산군 목표 vs 현재 비중</h3>
        <span class="hint">세로 점선이 목표 비중(현재 구간 반영)</span>
      </div>
      <div class="st-buckets">${bucketsHtml}</div>
    </div>

    <!-- 3. 나스닥 종합 MDD · 신고가 동적 밴드 -->
    <div class="st-section">
      <div class="st-sec-head">
        <div>
          <h3>나스닥 종합 (IDX:COMP) MDD · 신고가 트리거</h3>
          <p class="hint">현재 ${r.ndxCurrent ? `<b>${number(r.ndxCurrent)}</b>` : '미조회'} · ${escapeHtml(ndxDeltaText)}</p>
        </div>
        <div class="action-pills">
          ${hooks.canFetchNdx ? `<button type="button" class="btn small-btn" data-st-act="fetch-ndx" ${hooks.fetchingNdx ? 'disabled' : ''}>${hooks.fetchingNdx ? '조회 중…' : '↻ 나스닥 시세 · 고점'}</button>` : ''}
          ${r.id === 'ath10' || r.id === 'ath20' || r.ndxAth > r.breakoutBase + 0.05 ? `<button type="button" class="btn small-btn primary" data-st-act="confirm-reduce" title="2배 축소 완료 시 신고가 기준선을 현재 최고점(${number(r.ndxAth)})으로 동기화하고 쿨다운을 켭니다">축소 완료 · 기준 동기화</button>` : ''}
          <button type="button" class="btn small-btn${cfg.cooldown ? ' primary' : ''}" data-st-act="toggle-cooldown" title="신고가 축소 후 새 고점 대비 -10% 도달 전까지 재확대 금지">쿨다운 ${cfg.cooldown ? 'ON' : 'OFF'}</button>
        </div>
      </div>
      ${nextTriggersHtml}
      ${r.cooldownActive ? '<p class="st-cooldown-note">쿨다운 ON — 직전 축소 이후 새 고점 대비 −10% 하락 전까지 2배 재확대를 보류합니다.</p>' : ''}
      <p class="hint">안전벨트② 적용 — 종합 SCHD 최소 하한 <b>${cfg.schdSeatbelt.minFloorPct}%</b> · MDD −10% 종합 SCHD 무매도 · −20% 1회 최대 <b>+${cfg.schdSeatbelt.mdd20MaxStepPct}%p</b> · −30% 1회 최대 <b>+${cfg.schdSeatbelt.mdd30MaxStepPct}%p</b></p>
      <div class="table-wrap">
        <table class="data st-band-table">
          <thead><tr><th>구간</th><th>나스닥 기준선</th><th>목표 2배</th><th class="left">실행 규칙</th></tr></thead>
          <tbody>${bandsHtml}</tbody>
        </table>
      </div>
    </div>

    <!-- 4. 계좌별 세금 최적화 실행표 -->
    <div class="st-section">
      <div class="st-sec-head">
        <h3>계좌별 매도 · 매수 실행표</h3>
        <span class="hint">실시간 평가금 기준 자동 계산</span>
      </div>
      <div class="st-acc-grid">${accountHtml}</div>
    </div>

    <!-- 5. 정기입금 진행률 -->
    <div class="st-section">
      <div class="st-sec-head">
        <h3>${ev.year}년 정기입금 진행률</h3>
        <span class="hint">입금내역 시트 자동 집계 · 연도 변경 시 체크리스트 자동 리셋</span>
      </div>
      <div class="st-deps-grid">${depositsHtml}</div>
    </div>
  `;

  container.onclick = (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-st-act]');
    if (!btn) return;
    const act = btn.dataset.stAct;
    if (act === 'edit-targets') openTargetsDialog(cfg, hooks.onConfigChange);
    else if (act === 'edit-bands') openBandsDialog(cfg, ev.regime.ndxCurrent, hooks.onConfigChange);
    else if (act === 'edit-deposits') openDepositsDialog(cfg, hooks.onConfigChange);
    else if (act === 'toggle-cooldown') hooks.onConfigChange({ ...cfg, cooldown: !cfg.cooldown });
    else if (act === 'confirm-reduce') {
      hooks.onConfigChange({ ...cfg, ndxAth: ev.regime.ndxAth, breakoutBase: ev.regime.ndxAth, cooldown: true });
    }
    else if (act === 'fetch-ndx') void hooks.onFetchNdx?.();
    else if (act === 'reset') {
      openConfirm('전략 설정 초기화', '목표 비중 · MDD 밴드 · 정기입금 · 체크리스트를 기본 추천값으로 되돌립니다.', '초기화', () => {
        hooks.onConfigChange(defaultStrategyConfig());
      });
    }
  };

  container.onchange = (e) => {
    const box = (e.target as HTMLElement).closest<HTMLInputElement>('input[data-mile]');
    if (!box) return;
    const id = box.dataset.mile!;
    const set = new Set(cfg.doneMilestones);
    if (box.checked) set.add(id);
    else set.delete(id);
    const next: StrategyConfig = { ...cfg, doneMilestones: [...set] };
    // 신고가 +10%/+20% 축소 체크 완료 시 기준선 자동 동기화 + 쿨다운 ON
    if (box.checked && box.dataset.syncBreakout === '1') {
      next.ndxAth = ev.regime.ndxAth;
      next.breakoutBase = ev.regime.ndxAth;
      next.cooldown = true;
    }
    // ISA 3년 만기 한도 리셋 체크 시 새 ISA 시작 연도(올해)로 자동 전진
    if (box.checked && box.dataset.resetIsa === '1') {
      next.isaStartYear = ev.year;
      delete next.isaStartDate;
    }
    // MDD -20/-30% 체크 시 해당 구간의 종합 SCHD 1회 분할 전환 마일스톤도 함께 잠금 (추가 물타기 방지)
    if (box.checked && box.dataset.schdSplit) {
      set.add(box.dataset.schdSplit);
      next.doneMilestones = [...set];
      delete next.mddSchdBaseline;
    }
    hooks.onConfigChange(next);
  };
}

function openTargetsDialog(cfg: StrategyConfig, save: (next: StrategyConfig) => void) {
  openForm({
    title: '평시 자산군 목표 비중 (%)',
    description: '4개 자산군 합계가 100%가 되도록 입력하세요. 나스닥 2배 비중은 평시 밴드 기준값과 함께 연동됩니다.',
    fields: [
      { name: 'nasdaq2x', label: '나스닥 2배 레버리지 (%)', type: 'number', step: '0.5', value: cfg.targets.nasdaq2x, required: true },
      { name: 'dividend', label: '배당주 · SCHD (%)', type: 'number', step: '0.5', value: cfg.targets.dividend, required: true },
      { name: 'tech1x', label: '미국테크TOP10 · 1배 (%)', type: 'number', step: '0.5', value: cfg.targets.tech1x, required: true },
      { name: 'safety', label: '법정 안전자산 · TDF (%)', type: 'number', step: '0.5', value: cfg.targets.safety, required: true },
    ],
    onSubmit: (v) => {
      const nasdaq2x = parseNumber(v.nasdaq2x) ?? 0;
      const dividend = parseNumber(v.dividend) ?? 0;
      const tech1x = parseNumber(v.tech1x) ?? 0;
      const safety = parseNumber(v.safety) ?? 0;
      const sum = Math.round((nasdaq2x + dividend + tech1x + safety) * 10) / 10;
      if (Math.abs(sum - 100) > 0.5) throw new Error(`합계가 ${sum}%입니다. 100%로 맞춰 주세요.`);
      save(
        normalizeStrategyConfig({
          ...cfg,
          targets: { nasdaq2x, dividend, tech1x, safety },
          bands: { ...cfg.bands, base: nasdaq2x },
        }),
      );
    },
  });
}

function openBandsDialog(cfg: StrategyConfig, liveNdx: number | null, save: (next: StrategyConfig) => void) {
  openForm({
    title: 'MDD · 신고가 2배 비중 밴드',
    description: '나스닥 종합(IDX:COMP) 역대 최고점(신고점 시 자동 갱신)과 구간별 목표 2배 비중(%)을 조정합니다.',
    fields: [
      {
        name: 'ndxAth',
        label: '나스닥 종합 역대 최고점 (포인트 · 자동 갱신)',
        type: 'number',
        step: 'any',
        value: cfg.ndxAth,
        required: true,
        hint: liveNdx
          ? `현재 지수 ${number(liveNdx)} · 2026.10.06 최고점 장중 27,722.75 / 종가 27,599.89`
          : '2026.10.06 사상 최고치: 장중 27,722.75 / 종가 27,599.89',
      },
      { name: 'ndxCurrent', label: '나스닥 종합 현재가 (수동 폴백, 선택)', type: 'number', step: 'any', value: cfg.ndxCurrent, hint: '비우면 실시간 IDX:COMP 시세를 사용합니다' },
      { name: 'ath20', label: '신고가 +20% 돌파 시 목표 2배 (%)', type: 'number', step: '1', value: cfg.bands.ath20, required: true },
      { name: 'ath10', label: '신고가 +10% 돌파 시 목표 2배 (%)', type: 'number', step: '1', value: cfg.bands.ath10, required: true },
      { name: 'base', label: '평시 (고점 ~ −9.9%) 목표 2배 (%)', type: 'number', step: '1', value: cfg.bands.base, required: true },
      { name: 'mdd10', label: 'MDD −10% 도달 시 목표 2배 (%)', type: 'number', step: '1', value: cfg.bands.mdd10, required: true },
      { name: 'mdd20', label: 'MDD −20% 도달 시 목표 2배 (%)', type: 'number', step: '1', value: cfg.bands.mdd20, required: true },
      { name: 'mdd30', label: 'MDD −30% (상한선) 목표 2배 (%)', type: 'number', step: '1', value: cfg.bands.mdd30, required: true },
      {
        name: 'schdFloor',
        label: '안전벨트② — 종합 SCHD 최소 하한 (%)',
        type: 'number',
        step: '1',
        value: cfg.schdSeatbelt.minFloorPct,
        required: true,
        hint: '폭락장에서도 전체 자산 대비 이 비율 아래로는 종합 SCHD를 매도하지 않습니다 (기본 15%)',
      },
      {
        name: 'mdd20Step',
        label: '안전벨트② — MDD −20% 1회 최대 전환 (%p)',
        type: 'number',
        step: '0.5',
        value: cfg.schdSeatbelt.mdd20MaxStepPct,
        required: true,
        hint: 'ISA 대기분 소진 후 MDD −20% 구간당 종합 SCHD→QLD 1회 최대 전환 한도 (기본 3%p)',
      },
      {
        name: 'mdd30Step',
        label: '안전벨트② — MDD −30% 1회 최대 전환 (%p)',
        type: 'number',
        step: '0.5',
        value: cfg.schdSeatbelt.mdd30MaxStepPct,
        required: true,
        hint: 'ISA 대기분 소진 후 MDD −30% 구간당 종합 SCHD→QLD 1회 최대 전환 한도 (기본 4%p)',
      },
    ],
    onSubmit: (v) => {
      const ndxAth = parseNumber(v.ndxAth);
      if (!ndxAth || ndxAth <= 0) throw new Error('역대 최고점은 0보다 커야 합니다.');
      const ndxCurrent = parseNumber(v.ndxCurrent);
      const base = parseNumber(v.base) ?? cfg.bands.base;
      const ath20 = parseNumber(v.ath20) ?? cfg.bands.ath20;
      const ath10 = parseNumber(v.ath10) ?? cfg.bands.ath10;
      const mdd10 = parseNumber(v.mdd10) ?? cfg.bands.mdd10;
      const mdd20 = parseNumber(v.mdd20) ?? cfg.bands.mdd20;
      const mdd30 = parseNumber(v.mdd30) ?? cfg.bands.mdd30;
      const minFloorPct = parseNumber(v.schdFloor) ?? cfg.schdSeatbelt.minFloorPct;
      const mdd20MaxStepPct = parseNumber(v.mdd20Step) ?? cfg.schdSeatbelt.mdd20MaxStepPct;
      const mdd30MaxStepPct = parseNumber(v.mdd30Step) ?? cfg.schdSeatbelt.mdd30MaxStepPct;
      const diff = base - cfg.targets.nasdaq2x;
      save(
        normalizeStrategyConfig({
          ...cfg,
          ndxAth,
          breakoutBase: ndxAth,
          ndxCurrent,
          targets: { ...cfg.targets, nasdaq2x: base, dividend: Math.max(0, Math.round((cfg.targets.dividend - diff) * 10) / 10) },
          bands: { ath20, ath10, base, mdd10, mdd20, mdd30 },
          schdSeatbelt: { minFloorPct, mdd20MaxStepPct, mdd30MaxStepPct },
        }),
      );
    },
  });
}

function openDepositsDialog(cfg: StrategyConfig, save: (next: StrategyConfig) => void) {
  openForm({
    title: '정기입금 · 세제 기준 설정',
    description: '연간 정기입금 목표(원)와 해외주식 양도세 250만 공제 소진 연도를 관리합니다.',
    fields: [
      { name: 'isa', label: 'ISA 연간 입금 목표 (원)', type: 'number', step: '100000', value: cfg.annualDeposits.isa, required: true },
      { name: 'pension1', label: '연금저축 1 연간 입금 목표 (원)', type: 'number', step: '10000', value: cfg.annualDeposits.pension1, required: true, hint: '월 52만 × 12 = 6,240,000원' },
      { name: 'irp', label: 'IRP 연간 입금 목표 (원)', type: 'number', step: '100000', value: cfg.annualDeposits.irp, required: true },
      { name: 'isaStartYear', label: 'ISA 최초 납입 연도', type: 'number', step: '1', value: cfg.isaStartYear, required: true, hint: '3년 만기 한도 리셋 시점 계산용' },
      { name: 'taxFreeUsedYear', label: '양도세 250만 공제 소진 연도', type: 'number', step: '1', value: cfg.taxFreeUsedYear, required: true, hint: `현재 ${won(cfg.annualTaxFreeGain)} 공제 기준` },
    ],
    onSubmit: (v) => {
      save(
        normalizeStrategyConfig({
          ...cfg,
          annualDeposits: {
            isa: parseNumber(v.isa) ?? cfg.annualDeposits.isa,
            pension1: parseNumber(v.pension1) ?? cfg.annualDeposits.pension1,
            irp: parseNumber(v.irp) ?? cfg.annualDeposits.irp,
          },
          isaStartYear: Math.round(parseNumber(v.isaStartYear) ?? cfg.isaStartYear),
          taxFreeUsedYear: Math.round(parseNumber(v.taxFreeUsedYear) ?? cfg.taxFreeUsedYear),
        }),
      );
    },
  });
}
