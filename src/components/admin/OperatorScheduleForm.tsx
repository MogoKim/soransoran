'use client'

import { useEffect, useMemo, useRef, useState, useTransition } from 'react'
import { useFormState, useFormStatus } from 'react-dom'

import PostEditor from '@/components/features/PostEditor'
import { adminButtonClass } from '@/components/admin/AdminButton'
import { AdminNotice, adminBadgeClass } from '@/components/admin/AdminUi'
import { createOperatorContent, type ComposeActionState } from '@/lib/actions/operator-compose'
import { MAX_COMMENT_LENGTH } from '@/lib/comment-policy'
import { MAX_POST_CONTENT_LENGTH, MAX_POST_TITLE_LENGTH } from '@/lib/post-policy'
import type { SchedulePreviewView } from '@/lib/operator-schedule-compose'
import type { TagChip } from '@/lib/queries/tags'

/**
 * 예약 글 입력 — 게시판 · 제목 · 본문 · 태그 · 글쓴이 조건 · 시간대(기본 「지금 바로」) · 날 · 댓글 대본 → 미리보기 → 저장.
 * 「지금 바로」면 날 칸을 숨기고 오늘을 보낸다 — 서버는 그 날을 읽지 않고 지금에서 창을 만든다.
 * 정책 정본: docs/operations/OPERATOR-LANE-POLICY.md (S1 · O7 · O8 · 고르는 순서).
 *
 * 🔴 사람을 고르지 않는다. 글쓴이 · 댓글러 · 시각은 서버가 미리보기에서 고르고(previewSchedule),
 *    **저장은 그 미리보기를 그대로 넣는다(S1).** 그래서 저장 버튼은 미리보기 결과 안에만 있고,
 *    미리보기 뒤 입력을 바꾸면 닫힌다 — 본 것과 저장되는 것이 갈라지지 않게.
 * 🔴 액션을 바꿔 끼우지 않는다 — 같은 입구(createOperatorContent)에 mode=schedule · intent 로 보낸다.
 *    미리보기와 저장은 상태가 따로라 `useFormState` 를 둘 쓴다(둘 다 같은 입구다).
 * 🔴 값(게시판 · 나이대 · 시간대 · 태그 상한)은 서버가 props 로 넘긴다 — 핵심 모듈은 서버 전용이라 import type 만 쓴다.
 * 🔴 본문 작성기 · 사진 업로드는 즉시 글쓰기와 같은 것(PostEditor · /api/admin/uploads)이다.
 * 🔴 운영 콘솔 버튼은 먹색 면(admin-action 토큰) — 고객 CTA 흰 글씨 규칙을 쓰지 않는다.
 */

const ADMIN_UPLOAD_ENDPOINT = '/api/admin/uploads'

export type ScheduleBoardOption = { type: string; label: string; ageBand: string | null }
/** 시간대 칸 — 시각이 없는 칸(「지금 바로」)은 startHour · endHour 가 없다 */
export type ScheduleTimeBandOption = { id: string; label: string; startHour?: number; endHour?: number }
/** 「지금 바로」 칸 id — 서버 `TIME_BANDS` 의 맨 앞 칸과 같은 값(핵심 모듈은 서버 전용이라 값을 import 하지 않는다) */
const NOW_BAND_ID = 'now'

type Tri = 'any' | 'yes' | 'no'
/** 대본 한 줄 — target: new(새 댓글) · reply:<i>(i번 줄에 답글) · author:<i>(글쓴이가 i번 줄에 답글) */
type DraftLine = { key: number; body: string; target: string }

function newKey(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID()
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`
}

const TRI_LABEL: Record<Tri, string> = { any: '상관없음', yes: '있음', no: '없음' }
const FIELD = 'min-h-[52px] rounded-md border border-interactive bg-surface-card px-3 text-content-primary lg:min-h-[44px]'

function scriptOf(lines: readonly DraftLine[]): { body: string; replyTo: number | null; byAuthor: boolean }[] {
  return lines.map((l) => {
    const [kind, at] = l.target.split(':')
    const idx = at === undefined ? null : Number(at)
    return { body: l.body, replyTo: kind === 'new' || idx === null ? null : idx, byAuthor: kind === 'author' }
  })
}

/** 줄을 지우면 뒤 줄의 답글 대상 번호를 당기고, 지운 줄을 가리키던 줄은 새 댓글로 돌린다 */
function removeLine(lines: readonly DraftLine[], i: number): DraftLine[] {
  return lines.filter((_, j) => j !== i).map((l) => {
    const [kind, at] = l.target.split(':')
    if (kind === 'new' || at === undefined) return l
    const idx = Number(at)
    if (idx === i) return { ...l, target: 'new' }
    return idx > i ? { ...l, target: `${kind}:${idx - 1}` } : l
  })
}

function countImages(html: string): number {
  return (html.match(/<img\b/gi) ?? []).length
}

export default function OperatorScheduleForm({
  boards,
  ageBands,
  timeBands,
  tags,
  maxTags,
  todayKst,
}: {
  boards: ScheduleBoardOption[]
  ageBands: readonly string[]
  timeBands: readonly ScheduleTimeBandOption[]
  tags: readonly TagChip[]
  maxTags: number
  /** 오늘(KST) `YYYY-MM-DD` — 서버가 정한다(화면 시계와 어긋나지 않게). 「지금 바로」면 이 값을 보낸다 */
  todayKst: string
}) {
  const [boardType, setBoardType] = useState(boards[0]?.type ?? '')
  const [title, setTitle] = useState('')
  const [postBody, setPostBody] = useState('')
  const [postText, setPostText] = useState('')
  const [uploading, setUploading] = useState(false)
  const [editorKey, setEditorKey] = useState(0)
  const [pickedTags, setPickedTags] = useState<string[]>([])
  const [tagsOpen, setTagsOpen] = useState(false)
  const [bands, setBands] = useState<string[]>([])
  const [children, setChildren] = useState<Tri>('any')
  const [work, setWork] = useState<Tri>('any')
  const [date, setDate] = useState(todayKst)
  /** 기본값 = 맨 앞 칸(「지금 바로」) */
  const [timeBand, setTimeBand] = useState(timeBands[0]?.id ?? '')
  const isNow = timeBand === NOW_BAND_ID
  const [lines, setLines] = useState<DraftLine[]>([{ key: 0, body: '', target: 'new' }])
  const [nextLineKey, setNextLineKey] = useState(1)
  const [photoRights, setPhotoRights] = useState(false)
  const [seed, setSeed] = useState(newKey)
  const [requestKey, setRequestKey] = useState(newKey)
  /** 저장이 끝나면 지난 미리보기를 내린다 — 다음 미리보기를 보내면 다시 연다 */
  const [showPreview, setShowPreview] = useState(false)

  const [previewState, previewAction] = useFormState<ComposeActionState, FormData>(createOperatorContent, {})
  const [saveState, saveAction] = useFormState<ComposeActionState, FormData>(createOperatorContent, {})
  const [reseeding, startReseed] = useTransition()
  const formRef = useRef<HTMLFormElement>(null)

  const board = boards.find((b) => b.type === boardType) ?? null
  const images = countImages(postBody)
  const script = useMemo(() => scriptOf(lines), [lines])

  /**
   * 🔴 입력 지문 — 미리보기를 보낼 때 같이 보내고 서버가 그대로 돌려준다.
   *    돌아온 지문과 지금 지문이 다르면 「미리보기 뒤 입력이 바뀌었다」 — 저장을 닫는다(S1).
   */
  const fingerprint = useMemo(
    () => JSON.stringify([boardType, title, postBody, pickedTags, board?.ageBand ? [] : bands, children, work, date, timeBand, script, images > 0 && photoRights]),
    [boardType, title, postBody, pickedTags, board?.ageBand, bands, children, work, date, timeBand, script, images, photoRights],
  )

  const preview: SchedulePreviewView | null =
    showPreview && previewState.schedule?.step === 'preview' ? previewState.schedule.preview : null
  const stale = preview !== null && preview.fingerprint !== fingerprint

  // 🔴 저장이 끝난 요청마다(doneKey) 입력을 비우고 새 요청 키 · 새 씨앗을 만든다(OperatorComposeForm 과 같은 계약)
  useEffect(() => {
    if (saveState.doneKey === undefined) return
    setTitle('')
    setPostBody('')
    setPostText('')
    setEditorKey((k) => k + 1)
    setPickedTags([])
    setLines([{ key: 0, body: '', target: 'new' }])
    setNextLineKey(1)
    setPhotoRights(false)
    setShowPreview(false)
    setSeed(newKey())
    setRequestKey(newKey())
  }, [saveState.doneKey])

  const reseed = () => {
    const form = formRef.current
    if (!form) return
    const fresh = newKey()
    setSeed(fresh)
    const fd = new FormData(form)
    fd.set('seed', fresh)
    setShowPreview(true)
    startReseed(() => previewAction(fd))
  }

  const canPreview = boardType !== '' && !uploading

  return (
    <div className="mt-4 flex flex-col gap-6">
      <form
        ref={formRef}
        action={(fd) => {
          if (!canPreview) return
          setShowPreview(true)
          previewAction(fd)
        }}
        className="flex min-w-0 flex-col gap-4"
      >
        <input type="hidden" name="mode" value="schedule" />
        <input type="hidden" name="intent" value="preview" />
        <input type="hidden" name="seed" value={seed} />
        <input type="hidden" name="fingerprint" value={fingerprint} />
        <input type="hidden" name="boardType" value={boardType} />
        <input type="hidden" name="content" value={postBody} readOnly />
        <input type="hidden" name="script" value={JSON.stringify(script)} readOnly />
        <input type="hidden" name="children" value={children} />
        <input type="hidden" name="work" value={work} />
        {board?.ageBand ? null : bands.map((b) => <input key={b} type="hidden" name="ageBands" value={b} />)}
        {pickedTags.map((slug) => <input key={slug} type="hidden" name="tags" value={slug} readOnly />)}
        {images > 0 && photoRights ? <input type="hidden" name="photoRights" value="yes" /> : null}

        <label className="flex flex-col gap-1">
          <span className="text-sm font-bold text-content-primary">어느 게시판에</span>
          <select value={boardType} onChange={(e) => setBoardType(e.target.value)} className={FIELD}>
            {boards.map((b) => (
              <option key={b.type} value={b.type}>{b.label}</option>
            ))}
          </select>
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-sm font-bold text-content-primary">제목</span>
          <input name="title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={MAX_POST_TITLE_LENGTH} className={FIELD} />
        </label>

        <div className="flex flex-col gap-1">
          <span className="text-sm font-bold text-content-primary">내용</span>
          <PostEditor
            key={editorKey}
            value={postBody}
            onChange={setPostBody}
            onTextChange={setPostText}
            onBusyChange={setUploading}
            placeholder="정한 시각에 Persona 이름으로 올라갈 글입니다. 사진·유튜브·굵게를 쓸 수 있어요."
            uploadEndpoint={ADMIN_UPLOAD_ENDPOINT}
          />
          <span className="text-xs text-content-muted">
            {postText.length} / {MAX_POST_CONTENT_LENGTH}자{uploading ? ' · 사진을 올리는 중이에요.' : ''}
          </span>
        </div>

        {images > 0 ? (
          <label className="flex min-h-[52px] items-start gap-3 rounded-md border border-subtle bg-surface-card px-3 py-3 lg:min-h-[44px]">
            <input type="checkbox" checked={photoRights} onChange={(e) => setPhotoRights(e.target.checked)} className="mt-1 h-5 w-5 shrink-0" />
            <span className="text-sm text-content-primary">
              사진 {images}장을 써도 됩니다 — 직접 찍었거나 · 허락을 받았거나 · 무료 라이선스입니다.
            </span>
          </label>
        ) : null}

        {tags.length > 0 ? (
          <div className="flex flex-col">
            <button
              type="button"
              aria-expanded={tagsOpen}
              onClick={() => setTagsOpen((v) => !v)}
              className="flex min-h-[52px] items-center justify-between gap-2 border-b border-subtle text-left text-sm text-content-secondary lg:min-h-[44px]"
            >
              <span className="break-keep">
                {pickedTags.length > 0
                  ? pickedTags.map((slug) => `#${tags.find((t) => t.slug === slug)?.label ?? slug}`).join(' ')
                  : `태그 붙이기 (선택 · ${maxTags}개까지)`}
              </span>
              <span aria-hidden className="shrink-0">{tagsOpen ? '접기 ▲' : '펼치기 ▼'}</span>
            </button>
            {tagsOpen ? (
              <ul aria-label="태그" className="m-0 flex list-none flex-wrap gap-x-1.5 p-0 pt-1">
                {tags.map((tag) => {
                  const picked = pickedTags.includes(tag.slug)
                  const full = !picked && pickedTags.length >= maxTags
                  return (
                    <li key={tag.slug}>
                      <button
                        type="button"
                        aria-pressed={picked}
                        disabled={full}
                        onClick={() => setPickedTags((prev) => (prev.includes(tag.slug) ? prev.filter((s) => s !== tag.slug) : [...prev, tag.slug]))}
                        className="inline-flex min-h-[52px] items-center disabled:opacity-40 lg:min-h-[44px]"
                      >
                        <span
                          className={`whitespace-nowrap rounded-full border px-3 py-1 text-sm ${
                            picked ? 'border-brand bg-surface-soft font-bold text-content-primary' : 'border-interactive text-content-secondary'
                          }`}
                        >
                          #{tag.label}
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            ) : null}
          </div>
        ) : null}

        {/* ── 글쓴이 조건 — 사람은 서버가 고른다 ── */}
        <fieldset className="m-0 flex flex-col gap-3 border-0 p-0">
          <legend className="mb-1 p-0 text-sm font-bold text-content-primary">글쓴이 조건</legend>
          {board?.ageBand ? (
            <p className="m-0 text-sm text-content-secondary">
              나이대: <strong className="text-content-primary">{board.ageBand}</strong> (게시판에서 정해집니다)
            </p>
          ) : (
            <div className="flex flex-col gap-1">
              <span className="text-sm text-content-secondary">나이대 (고르지 않으면 상관없음)</span>
              <div className="flex flex-wrap gap-2">
                {ageBands.map((b) => {
                  const on = bands.includes(b)
                  return (
                    <button
                      key={b}
                      type="button"
                      aria-pressed={on}
                      onClick={() => setBands((prev) => (prev.includes(b) ? prev.filter((x) => x !== b) : [...prev, b]))}
                      className={`inline-flex min-h-[52px] items-center rounded-md border px-4 text-sm lg:min-h-[44px] ${
                        on ? 'border-[color:var(--admin-accent)] bg-[color:var(--admin-row-selected)] font-bold text-content-primary' : 'border-interactive bg-surface-card text-content-secondary'
                      }`}
                    >
                      {b}
                    </button>
                  )
                })}
              </div>
            </div>
          )}
          <TriPicker label="자녀" value={children} onChange={setChildren} />
          <TriPicker label="직장" value={work} onChange={setWork} />
        </fieldset>

        {/* ── 언제 — 「지금 바로」면 날 칸 없이 오늘을 보낸다 ── */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1">
            <span className="text-sm font-bold text-content-primary">시간대</span>
            <select name="timeBand" value={timeBand} onChange={(e) => setTimeBand(e.target.value)} className={FIELD}>
              {timeBands.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}{t.startHour !== undefined && t.endHour !== undefined ? ` (${t.startHour}~${t.endHour}시)` : ''}
                </option>
              ))}
            </select>
          </label>
          {isNow ? (
            <input type="hidden" name="date" value={todayKst} />
          ) : (
            <label className="flex flex-col gap-1">
              <span className="text-sm font-bold text-content-primary">날</span>
              <input type="date" name="date" value={date} min={todayKst} onChange={(e) => setDate(e.target.value)} className={FIELD} />
            </label>
          )}
        </div>

        {/* ── 댓글 대본 ── */}
        <div className="flex flex-col gap-3">
          <span className="text-sm font-bold text-content-primary">댓글 대본 (줄마다 다른 Persona · 시각은 자동 댓글과 같은 간격)</span>
          <ol className="m-0 flex list-none flex-col gap-3 p-0">
            {lines.map((l, i) => (
              <li key={l.key} className="flex flex-col gap-2 border-l-2 border-subtle pl-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className={adminBadgeClass('neutral')}>{i + 1}번</span>
                  <select
                    aria-label={`${i + 1}번 줄 종류`}
                    value={l.target}
                    onChange={(e) => setLines((prev) => prev.map((x, j) => (j === i ? { ...x, target: e.target.value } : x)))}
                    className={`${FIELD} min-w-0 flex-1`}
                  >
                    <option value="new">새 댓글</option>
                    {lines.slice(0, i).map((_, j) => (
                      <option key={`r${j}`} value={`reply:${j}`}>{j + 1}번 댓글에 답글</option>
                    ))}
                    {lines.slice(0, i).map((p, j) => (p.target === 'new' ? (
                      <option key={`a${j}`} value={`author:${j}`}>글쓴이가 {j + 1}번에 답글</option>
                    ) : null))}
                  </select>
                  {lines.length > 1 ? (
                    <button
                      type="button"
                      onClick={() => setLines((prev) => removeLine(prev, i))}
                      className={adminButtonClass('ghost', 'px-3')}
                      aria-label={`${i + 1}번 줄 지우기`}
                    >
                      지우기
                    </button>
                  ) : null}
                </div>
                <textarea
                  aria-label={`${i + 1}번 줄 본문`}
                  value={l.body}
                  onChange={(e) => setLines((prev) => prev.map((x, j) => (j === i ? { ...x, body: e.target.value } : x)))}
                  rows={2}
                  maxLength={MAX_COMMENT_LENGTH}
                  className="w-full rounded-md border border-interactive bg-surface-card p-3 text-content-primary"
                />
              </li>
            ))}
          </ol>
          <button
            type="button"
            onClick={() => {
              setLines((prev) => [...prev, { key: nextLineKey, body: '', target: 'new' }])
              setNextLineKey((k) => k + 1)
            }}
            className={adminButtonClass('secondary', 'self-start')}
          >
            + 줄 더하기
          </button>
        </div>

        {previewState.error ? <p className="m-0 text-sm text-state-danger">{previewState.error}</p> : null}
        <PreviewSubmit disabled={!canPreview} />
      </form>

      {preview ? (
        <PreviewPanel
          preview={preview}
          stale={stale}
          reseeding={reseeding}
          onReseed={reseed}
          tags={tags}
        >
          {preview.ok && !stale ? (
            <form action={saveAction} className="flex flex-col gap-2">
              <input type="hidden" name="mode" value="schedule" />
              <input type="hidden" name="intent" value="save" />
              <input type="hidden" name="requestKey" value={requestKey} />
              <input type="hidden" name="planJson" value={preview.planJson} readOnly />
              <input type="hidden" name="issuedAt" value={preview.issuedAt} />
              <input type="hidden" name="token" value={preview.token} />
              {saveState.error ? <p className="m-0 text-sm text-state-danger">{saveState.error}</p> : null}
              <SaveSubmit />
            </form>
          ) : null}
        </PreviewPanel>
      ) : null}

      {saveState.ok && saveState.schedule?.step === 'saved' && !showPreview ? (
        <p className="m-0 text-sm text-state-success" data-schedule-saved="">
          예약했습니다 — 글 시각 {saveState.schedule.publishAtLabel}. 아래 「예약 목록」 에서 볼 수 있습니다.
        </p>
      ) : null}
    </div>
  )
}

function TriPicker({ label, value, onChange }: { label: string; value: Tri; onChange: (v: Tri) => void }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-sm text-content-secondary">{label}</span>
      <div role="radiogroup" aria-label={label} className="flex w-full overflow-hidden rounded-md border border-interactive sm:w-auto sm:self-start">
        {(['any', 'yes', 'no'] as const).map((v) => (
          <button
            key={v}
            type="button"
            role="radio"
            aria-checked={value === v}
            onClick={() => onChange(v)}
            className={`inline-flex min-h-[52px] flex-1 items-center justify-center whitespace-nowrap border-r border-subtle px-4 text-sm font-semibold last:border-r-0 sm:flex-none lg:min-h-[44px] ${
              value === v ? 'bg-[color:var(--admin-action-bg)] text-[color:var(--admin-action-content)]' : 'bg-surface-card text-content-secondary hover:bg-surface-page'
            }`}
          >
            {TRI_LABEL[v]}
          </button>
        ))}
      </div>
    </div>
  )
}

function PreviewSubmit({ disabled }: { disabled: boolean }) {
  const { pending } = useFormStatus()
  return (
    <button type="submit" disabled={disabled || pending} className={adminButtonClass('secondary', 'self-stretch sm:self-start')}>
      {pending ? '고르는 중…' : '미리보기 (글쓴이 · 댓글러 · 시각 고르기)'}
    </button>
  )
}

function SaveSubmit() {
  const { pending } = useFormStatus()
  return (
    <button type="submit" disabled={pending} className={adminButtonClass('primary', 'self-stretch sm:self-start')}>
      {pending ? '예약하는 중…' : '이대로 예약'}
    </button>
  )
}

function PreviewPanel({
  preview, stale, reseeding, onReseed, tags, children,
}: {
  preview: SchedulePreviewView
  stale: boolean
  reseeding: boolean
  onReseed: () => void
  tags: readonly TagChip[]
  children: React.ReactNode
}) {
  if (!preview.ok) {
    return (
      <div className="flex flex-col gap-3" data-schedule-preview="blocked">
        {preview.issues.length > 0 ? (
          <AdminNotice tone="warning" title="걸린 검사가 있습니다 — 고쳐 쓴 뒤 다시 미리보기">
            <ul className="m-0 flex list-none flex-col gap-2 p-0">
              {preview.issues.map((issue, i) => (
                <li key={i} className="break-words">
                  <strong>{issue.where}</strong> · {issue.message}
                  {issue.snippet ? (
                    <span className="mt-1 block rounded bg-surface-card px-2 py-1 text-content-secondary">
                      {issue.snippet.before}
                      <mark className="bg-[color:var(--admin-warning-soft)] font-bold text-content-primary underline">{issue.snippet.hit}</mark>
                      {issue.snippet.after}
                    </span>
                  ) : null}
                  {issue.names.length > 0 && !issue.snippet ? <span className="block text-content-secondary">{issue.names.join(' · ')}</span> : null}
                </li>
              ))}
            </ul>
          </AdminNotice>
        ) : null}
        {preview.authorReasons.length > 0 ? (
          <AdminNotice tone="warning" title="조건에 맞는 글쓴이가 없습니다 — 조건을 넓혀 주세요">
            <ReasonList reasons={preview.authorReasons} />
          </AdminNotice>
        ) : null}
        {preview.commenterReasons.length > 0 ? (
          <AdminNotice tone="warning" title="댓글 줄보다 고를 수 있는 사람이 적습니다 — 줄을 줄여 주세요">
            <ReasonList reasons={preview.commenterReasons} />
          </AdminNotice>
        ) : null}
      </div>
    )
  }
  return (
    <div className="rounded-md border border-subtle border-l-[3px] border-l-content-primary bg-surface-card p-4" data-schedule-preview="ok">
      <p className="m-0 text-xs font-bold tracking-wide text-content-muted">이대로 예약됩니다</p>
      {stale ? (
        <div className="mt-2">
          <AdminNotice tone="warning" title="미리보기 뒤 입력이 바뀌었습니다">다시 미리보기를 눌러야 예약할 수 있습니다.</AdminNotice>
        </div>
      ) : null}
      <dl className="m-0 mt-2 grid grid-cols-[5.5rem_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
        <dt className="text-content-muted">글쓴이</dt>
        <dd className="m-0 break-words text-content-primary">
          <strong data-preview-author="">{preview.authorName}</strong> <span className={adminBadgeClass('neutral')}>{preview.authorCode}</span>
          {preview.authorAutoPostedToday ? <span className={`${adminBadgeClass('info')} ml-1`}>그날 자동 글도 있음</span> : null}
        </dd>
        <dt className="text-content-muted">글 시각</dt>
        <dd className="m-0 text-content-primary" data-preview-publish-at="">{preview.publishAtLabel}</dd>
        <dt className="text-content-muted">게시판</dt>
        <dd className="m-0 text-content-primary">{preview.boardLabel}</dd>
        <dt className="text-content-muted">제목</dt>
        <dd className="m-0 break-words text-content-primary">{preview.title}</dd>
        {preview.tagSlugs.length > 0 ? (
          <>
            <dt className="text-content-muted">태그</dt>
            <dd className="m-0 break-words text-content-primary">
              {preview.tagSlugs.map((s) => `#${tags.find((t) => t.slug === s)?.label ?? s}`).join(' ')}
            </dd>
          </>
        ) : null}
      </dl>
      <p className="m-0 mt-2 line-clamp-4 whitespace-pre-wrap break-words rounded bg-surface-page p-3 text-sm text-content-primary">
        {preview.contentText}
      </p>
      {preview.lines.length > 0 ? (
        <ol className="m-0 mt-3 flex list-none flex-col gap-2 p-0" aria-label="댓글 대본">
          {preview.lines.map((l) => (
            <li key={l.n} className={`text-sm ${l.replyToN !== null ? 'pl-4' : ''}`} data-preview-line={l.n}>
              <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className={adminBadgeClass('neutral')}>{l.n}번</span>
                {l.replyToN !== null ? <span className="text-content-muted">↳ {l.replyToN}번에 {l.byAuthor ? '글쓴이 답글' : '답글'}</span> : null}
                <strong className="text-content-primary">{l.nickname}</strong>
                <span className="text-xs text-content-muted">{l.atLabel}</span>
              </span>
              <span className="mt-0.5 block whitespace-pre-wrap break-words text-content-secondary">{l.body}</span>
            </li>
          ))}
        </ol>
      ) : (
        <p className="m-0 mt-3 text-sm text-content-muted">댓글 대본이 없습니다 — 글만 올라갑니다.</p>
      )}
      <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-start">
        {children}
        <button type="button" onClick={onReseed} disabled={reseeding} className={adminButtonClass('secondary', 'self-stretch sm:self-start')}>
          {reseeding ? '고르는 중…' : '다시 고르기'}
        </button>
      </div>
    </div>
  )
}

function ReasonList({ reasons }: { reasons: { code: string; count: number; label: string }[] }) {
  return (
    <ul className="m-0 flex list-none flex-col gap-1 p-0">
      {reasons.map((r) => (
        <li key={r.code}>{r.label}{r.count > 0 ? ` — ${r.count}명` : ''}</li>
      ))}
    </ul>
  )
}
