'use client'

import { useState } from 'react'
import { useFormState, useFormStatus } from 'react-dom'

import { adminButtonClass } from '@/components/admin/AdminButton'
import { AdminBadge, AdminEmptyState } from '@/components/admin/AdminUi'
import { createOperatorContent, type ComposeActionState } from '@/lib/actions/operator-compose'
import type { ScheduleStatus } from '@/lib/operator-schedule'
import type { ScheduleListRow } from '@/lib/queries/operator-schedule'

/**
 * 예약 목록 — 예정 · 완료 · 실패 · 취소 탭. 정책 정본: docs/operations/OPERATOR-LANE-POLICY.md (S2).
 *
 * 🔴 줄 진행(쓴 줄 / 전체)과 건너뛴 줄 · 실패 이유를 그대로 보인다 — 실행기가 몰래 바꾸지 않았다는 것을 여기서 본다.
 * 🔴 취소는 예정(SCHEDULED)에만 있다. 이미 나간 글 · 댓글은 그대로 두고 남은 걸음만 멈춘다.
 *    위험 조치라 채우지 않은 외곽선 버튼 + 확인창이다(운영 콘솔 danger 규칙).
 * 🔴 취소도 같은 입구(createOperatorContent · mode=schedule-cancel)로 간다.
 */

const TABS: readonly { status: ScheduleStatus; label: string }[] = [
  { status: 'SCHEDULED', label: '예정' },
  { status: 'DONE', label: '완료' },
  { status: 'FAILED', label: '실패' },
  { status: 'CANCELLED', label: '취소' },
]

export default function OperatorScheduleList({ rows, unavailable = false }: { rows: ScheduleListRow[]; unavailable?: boolean }) {
  const [tab, setTab] = useState<ScheduleStatus>('SCHEDULED')
  const shown = rows.filter((r) => r.status === tab)
  const countOf = (s: ScheduleStatus) => rows.filter((r) => r.status === s).length

  return (
    <div className="mt-3 flex flex-col gap-3">
      <div role="tablist" aria-label="예약 상태" className="flex w-full overflow-x-auto border-b border-[color:var(--admin-border)]">
        {TABS.map((t) => (
          <button
            key={t.status}
            type="button"
            role="tab"
            aria-selected={tab === t.status}
            onClick={() => setTab(t.status)}
            className={`inline-flex min-h-[52px] shrink-0 items-center gap-1 whitespace-nowrap border-b-2 px-4 text-sm font-semibold lg:min-h-[44px] ${
              tab === t.status
                ? 'border-[color:var(--admin-accent)] text-[color:var(--admin-accent-text)]'
                : 'border-transparent text-content-secondary hover:text-content-primary'
            }`}
          >
            {t.label} <span className="text-xs text-content-muted">{countOf(t.status)}</span>
          </button>
        ))}
      </div>

      {unavailable ? (
        <AdminEmptyState>예약 표가 아직 이 환경에 없습니다. DB 더하기(0034) 뒤에 목록이 보입니다.</AdminEmptyState>
      ) : shown.length === 0 ? (
        <AdminEmptyState>
          {tab === 'SCHEDULED' ? '예정된 예약 글이 없습니다. 위에서 미리보기 뒤 예약해 보세요.' : '이 상태의 예약이 없습니다.'}
        </AdminEmptyState>
      ) : (
        <ul className="m-0 flex list-none flex-col border-y border-[color:var(--admin-border)] p-0">
          {shown.map((r) => (
            <li key={r.id} className="border-b border-[color:var(--admin-divider)] px-1 py-4 last:border-b-0" data-schedule-row={r.id}>
              <div className="flex flex-wrap items-center gap-2">
                <AdminBadge>{r.boardLabel}</AdminBadge>
                <span className="text-sm font-bold text-content-primary">{r.authorName}</span>
                <AdminBadge>{r.authorCode}</AdminBadge>
                <span className="ml-auto text-xs text-content-muted">{r.publishAtLabel}</span>
              </div>
              <p className="m-0 mt-1 break-words text-sm text-content-primary">{r.title}</p>
              <p className="m-0 mt-1 text-sm text-content-secondary" data-schedule-progress="">
                글 {r.posted ? '나감' : '아직'} · 댓글 {r.progress.written}/{r.progress.total}
                {r.progress.skipped > 0 ? ` · 건너뜀 ${r.progress.skipped}` : ''}
                {r.status === 'SCHEDULED' && r.nextStepAtLabel ? ` · 다음 ${r.nextStepAtLabel}` : ''}
              </p>
              {r.error ? <p className="m-0 mt-1 break-words text-sm text-state-danger">{r.error}</p> : null}
              {r.skippedReasons.length > 0 ? (
                <p className="m-0 mt-1 break-words text-xs text-content-muted">건너뛴 이유: {r.skippedReasons.join(' · ')}</p>
              ) : null}
              <div className="mt-1 flex flex-wrap items-center gap-3">
                {r.postHref ? (
                  <a href={r.postHref} className="inline-flex min-h-[52px] items-center text-sm font-semibold text-link underline lg:min-h-[44px]">
                    올라간 글 보기
                  </a>
                ) : null}
                {r.status === 'SCHEDULED' ? <CancelForm id={r.id} title={r.title} /> : null}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function CancelForm({ id, title }: { id: string; title: string }) {
  const [state, action] = useFormState<ComposeActionState, FormData>(createOperatorContent, {})
  return (
    <form
      action={(fd) => {
        // 🔴 위험 조치 확인 — 나간 글 · 댓글은 그대로 남고 남은 걸음만 멈춘다는 것을 말한다
        if (!window.confirm(`「${title}」 예약을 취소할까요?\n이미 올라간 글 · 댓글은 그대로 두고, 남은 것만 멈춥니다.`)) return
        action(fd)
      }}
      className="flex flex-col gap-1"
    >
      <input type="hidden" name="mode" value="schedule-cancel" />
      <input type="hidden" name="id" value={id} />
      <CancelSubmit />
      {state.error ? <span className="text-sm text-state-danger">{state.error}</span> : null}
      {state.ok ? <span className="text-sm text-state-success">취소했습니다.</span> : null}
    </form>
  )
}

function CancelSubmit() {
  const { pending } = useFormStatus()
  return (
    <button type="submit" disabled={pending} className={adminButtonClass('danger')}>
      {pending ? '취소하는 중…' : '예약 취소'}
    </button>
  )
}
