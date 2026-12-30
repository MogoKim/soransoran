'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { TOUCH_MIN } from '@/lib/spacing'
import { useFormState } from 'react-dom'
import PostEditor from '@/components/features/PostEditor'
import WriteFooter, { WriteFooterSpacer } from '@/components/features/WriteFooter'
import WriteTopBar from '@/components/features/WriteTopBar'
import { createPost, type ActionState } from '@/lib/actions/posts'
import { WRITABLE_BOARDS, WRITE_PRESELECTED_BOARD_SLUG, type WritableBoardSlug } from '@/lib/board-registry'
import { MAX_MEMBER_POST_TAGS } from '@/lib/member-post-tags'
import type { TagChip } from '@/lib/queries/tags'
import { cn } from '@/lib/utils'
import { trackEvent } from '@/lib/analytics/track'
import { clearWriteAuthMarker, takeWriteAuthMarker } from '@/lib/analytics/write-auth-marker'
import { firstImageUrl } from '@/lib/post-media'
import {
  MAX_POST_TITLE_LENGTH,
  POST_CONTENT_PLACEHOLDER,
  POST_TITLE_PLACEHOLDER,
  POST_BLOCK_BOARD,
  postSubmitBlock,
} from '@/lib/post-policy'
import {
  findLatestDraft,
  readDraft,
  removeDraft,
  saveDraft,
  type PostDraft,
} from '@/lib/write-draft'
import { toEditorHtml } from '@/lib/post-content-format'
import OnboardingNotice from '@/components/features/onboarding/onboarding-notice'
import WriteLoginPrompt from '@/components/features/WriteLoginPrompt'
import FieldErrorNotice from '@/components/features/FieldErrorNotice'
import { usePostGuardError } from '@/components/features/use-post-guard-error'

const DRAFT_SAVE_DELAY_MS = 1000

/**
 * 임시저장이 막힌 브라우저(사파리 시크릿 등)에서 로그인하러 나가기 전에 하는 말.
 *
 * 🔴 조용히 넘기지 않는다. 여기서 아무 말도 하지 않으면 사용자는 "글은 그대로 있어요"
 *    를 믿고 나갔다가 빈 화면으로 돌아온다. 우리가 지킬 수 없는 약속을 한 셈이 된다.
 */
const DRAFT_SAVE_FAILED =
  '이 브라우저에서는 임시저장이 안 돼요. 글을 복사해 두신 뒤 로그인해 주세요'

/** 게시판을 아직 고르지 않았다 — select 의 빈 값 */
type UnpickedBoard = ''

/**
 * 아무 문자열이나 받아 레지스트리에 실재하는 slug 로 만든다. 못 찾으면 미리 골라 둘 게시판, 그것도 없으면 "안 고름".
 *
 * 🔴 돌려주는 타입이 WritableBoardSlug(또는 안 고름)다. 이 화면에 들어오는 slug 는 주소(`?board=`)와
 *    임시저장(localStorage)에서 오는데 둘 다 사람이 고칠 수 있는 값이다.
 *    그대로 두면 계측 파라미터에 임의 문자열이 실릴 수 있다 — 여기서 한 번 좁히고,
 *    그 뒤로는 타입이 그 자리를 지킨다.
 * 🔴 `?board=` 가 없거나 쓸 수 없는 보드(매거진 · 옛 게시판)면 미리 고르지 않는다(전환 뒤) —
 *    나이대 게시판을 화면이 대신 고르면 30대 게시판에 40대 글이 쌓인다(board-registry WRITE_PRESELECTED_BOARD_SLUG).
 */
function resolveBoardSlug(slug: string | undefined): WritableBoardSlug | UnpickedBoard {
  const found = WRITABLE_BOARDS.find((b) => b.slug === slug)
  return found ? found.slug : (WRITE_PRESELECTED_BOARD_SLUG ?? '')
}

/** 이 화면으로 돌아올 주소 — 고른 게시판이 있을 때만 붙인다 */
function writePathFor(boardSlug: WritableBoardSlug | UnpickedBoard): string {
  return boardSlug ? `/write?board=${encodeURIComponent(boardSlug)}` : '/write'
}

/**
 * 쓰다 만 글을 화면에 올린 까닭.
 *
 * 🔴 복원이라고 다 같은 복원이 아니다. 게시판을 직접 바꿔서 그 게시판 글이 올라온 것은
 *    로그인 왕복과 아무 상관이 없다 — 그것까지 세면 복원 지표가 게시판 전환 수가 된다.
 */
type RestoreReason = 'mount' | 'other-board' | 'board-change'

export default function PostForm({
  defaultBoardSlug,
  isLoggedIn,
  tags,
}: {
  defaultBoardSlug?: string
  /** 고를 수 있는 태그 — 표(Tag · 켜 둔 것) 전부. 비어 있으면 태그 칸을 그리지 않는다 */
  tags: readonly TagChip[]
  /**
   * 🔴 서버가 판정해 내려 준다. 클라이언트 세션 훅을 쓰지 않는 지금 구조(HeaderAuth·WriteCta)와 같다.
   *    이 값은 화면을 가르는 데만 쓰고, 저장을 막는 것은 서버(createPost)가 한다 —
   *    prop 하나로 DB 를 지킬 수는 없다.
   */
  isLoggedIn: boolean
}) {
  const [state, formAction] = useFormState<ActionState, FormData>(createPost, {})
  const [boardSlug, setBoardSlug] = useState(() => resolveBoardSlug(defaultBoardSlug))
  /** 고른 태그(최대 3) — 고른 순서대로 보낸다. 임시저장에는 싣지 않는다 */
  const [pickedTags, setPickedTags] = useState<string[]>([])
  const [tagsOpen, setTagsOpen] = useState(false)
  const [title, setTitle] = useState('')
  const [content, setContent] = useState('')
  /**
   * 🔴 글자 수는 HTML 이 아니라 글자로 센다.
   *    사진 주소 한 줄이 100 자를 넘어, HTML 길이로 재면 사진 몇 장에
   *    5000 자 상한이 차 버린다. 서버도 같은 기준으로 본다(post-html.ts).
   */
  const [text, setText] = useState('')
  /**
   * 🔴 사진을 올리는 동안 등록을 막는다.
   *    올리는 중에는 본문에 든 것이 아직 blob: 주소다. 그대로 보내면
   *    sanitize 가 걸러 내 "분명히 넣었는데 올리고 나니 없는" 글이 된다.
   */
  const [uploading, setUploading] = useState(false)
  const [restored, setRestored] = useState(false)
  /** 비회원이 등록을 눌렀을 때만 뜬다. 띄우기 전에 저장은 이미 끝나 있다. */
  const [loginPrompt, setLoginPrompt] = useState<{ warning?: string } | null>(null)
  /**
   * 다른 게시판에 쓰다 만 글.
   *
   * 🔴 로그인·온보딩을 지나며 `?board=` 가 떨어지면 폼이 엉뚱한 게시판으로 열린다.
   *    그때 이 게시판의 임시저장만 보면 방금 쓴 글을 못 찾아 빈 화면이 된다.
   * 🔴 찾아만 두고 적용하지 않는다 — 게시판을 말없이 바꾸면 엉뚱한 곳에 글이 올라간다.
   */
  const [otherDraft, setOtherDraft] = useState<PostDraft | null>(null)

  const router = useRouter()

  /**
   * 서버에 넘긴 뒤 아직 끝나지 않은 상태.
   *
   * 🔴 ref 와 state 둘 다 둔다. 막는 것은 ref 가 하고(같은 tick 에 들어오는 두 번째 제출은
   *    다음 렌더를 기다려 주지 않는다), 버튼을 눌린 채로 보이게 하는 것은 state 가 한다.
   *    하나로 합치려다 보면 둘 중 하나가 반 박자 늦는다.
   */
  const submittingRef = useRef(false)
  const [submitting, setSubmitting] = useState(false)

  /**
   * 이미 처리한 서버 응답.
   *
   * 🔴 값이 아니라 **객체 그 자체**를 기억한다. 성공 응답은 늘 {ok:true, …} 라 값으로는
   *    "새 응답" 과 "아까 그 응답" 을 가를 수 없다. useFormState 는 새 결과가 올 때만
   *    다른 객체를 주므로, 같은 객체면 이미 센 것이다.
   */
  const publishHandledRef = useRef<ActionState | null>(null)

  /**
   * 이벤트 핸들러가 재등록 없이 최신 입력을 읽게 한다.
   *
   * 🔴 서버에 넘긴 뒤에는 갱신을 멈춘다.
   *    이 줄은 렌더마다 도는데, 등록에 성공한 뒤 화면을 옮기는 사이에도 렌더는 한 번 더 온다.
   *    그때 다시 채우면 성공 effect 가 비워 둔 값이 되살아나고, 남아 있는 자동저장
   *    (1초 타이머 · visibilitychange)이 그것을 다시 적는다 — 방금 올린 글이
   *    "쓰다 만 글" 로 되돌아온다.
   *    서버가 막아 세우면 잠금이 풀리고, 그 다음 렌더부터 다시 최신 입력을 따라간다.
   */
  const draftRef = useRef<PostDraft>({ boardSlug, title, content })
  if (!submittingRef.current) draftRef.current = { boardSlug, title, content }
  /**
   * 🔴 에디터는 처음 받은 본문만 그린다(Tiptap 은 그렇게 동작한다).
   *    임시저장을 불러오거나 새로 쓸 때는 key 를 바꿔 다시 그린다 —
   *    setContent 만으로는 화면이 따라오지 않는다.
   */
  const [editorKey, setEditorKey] = useState(0)

  function applyDraft(draft: PostDraft, reason: RestoreReason) {
    setTitle(draft.title.slice(0, MAX_POST_TITLE_LENGTH))
    /**
     * 🔴 본문을 자르지 않는다. 임시저장된 것이 HTML 이라 글자 수로 자르면
     *    태그 한가운데가 끊겨 사진이 사라지거나 문단이 깨진 채 복원된다.
     *    길이는 서버가 글자 기준으로 다시 본다.
     */
    /**
     * 🔴 임시저장된 것이 평문일 수 있다 — 에디터가 들어오기 전에 쓰다 만 글이다.
     *    평문을 그대로 Tiptap 에 넣으면 줄바꿈이 접힌다. HTML 로 바꿔 넣는다.
     */
    setContent(toEditorHtml(draft.content))
    setEditorKey((n) => n + 1)
    setRestored(true)

    /**
     * 인증하러 나갔다가 돌아와 글이 살아난 경우에만 센다.
     *
     * 🔴 게시판을 직접 바꿔서 올라온 글은 왕복이 아니다. 여기서 갈라야 지표가
     *    "로그인 왕복을 견딘 글" 을 뜻한다.
     * 🔴 그냥 새로고침도 세지 않는다. 표식은 카카오로 나갈 때만 심기므로
     *    왕복이 없었으면 아래 takeWriteAuthMarker 가 false 를 준다.
     * 🔴 draft.boardSlug 를 그대로 쓰지 않는다. localStorage 값이라 사람이 고칠 수 있다 —
     *    레지스트리로 한 번 좁혀 표식 대조와 계측에 같은 값을 쓴다.
     * 🔴 표식은 가져가는 순간 지워진다(takeWriteAuthMarker). 이 자리가 두 번 불려도
     *    두 번째는 표식이 없어 조용히 끝난다.
     */
    if (reason === 'board-change') return

    const slug = resolveBoardSlug(draft.boardSlug)
    if (!slug || !takeWriteAuthMarker(slug, Date.now())) return

    trackEvent('write_draft_restored', { board_slug: slug, logged_in: isLoggedIn })
  }

  useEffect(() => {
    const slug = resolveBoardSlug(defaultBoardSlug)
    const draft = readDraft(slug)
    if (draft) {
      applyDraft(draft, 'mount')
    } else {
      // 이 게시판에 쓰던 것이 없을 때만 다른 게시판을 본다 — 있으면 그것이 답이다.
      setOtherDraft(findLatestDraft(WRITABLE_BOARDS.map((b) => b.slug).filter((s) => s !== slug)))
    }
    // 마운트 시 한 번만 복원한다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const timer = setTimeout(() => {
      saveDraft(draftRef.current, Date.now())
    }, DRAFT_SAVE_DELAY_MS)
    return () => clearTimeout(timer)
  }, [boardSlug, title, content])

  useEffect(() => {
    const save = () => {
      saveDraft(draftRef.current, Date.now())
    }
    const onHidden = () => {
      if (document.visibilityState === 'hidden') save()
    }
    window.addEventListener('beforeunload', save)
    document.addEventListener('visibilitychange', onHidden)
    return () => {
      window.removeEventListener('beforeunload', save)
      document.removeEventListener('visibilitychange', onHidden)
    }
  }, [])

  /**
   * 서버가 막아 세우면 다시 제출할 수 있게 잠금을 푼다.
   *
   * 🔴 임시저장을 되살리지 않는다. 제출 전에 지우지 않으므로 되살릴 것이 없다 —
   *    한때 여기서 saveDraft 를 다시 불렀는데, 그건 "제출 직전에 지웠다" 를 전제한 보상이었다.
   *    지우는 자리를 성공 뒤로 옮기면서 그 전제가 사라졌다. 실패한 글은 처음부터 그대로 있다.
   */
  useEffect(() => {
    if (!state.error) return
    submittingRef.current = false
    setSubmitting(false)
  }, [state])

  /**
   * 저장이 끝났다 — 세고, 치우고, 옮긴다. 순서가 곧 안전장치다.
   *
   * 🔴 이벤트가 먼저다. 아래에서 화면을 옮기므로, 세는 일을 뒤에 두면 이동이 빠른 날에
   *    놓칠 수 있다. router.replace 는 문서를 새로 받지 않는 이동이라 gtag 가 보낼 시간이 있다.
   *
   * 🔴 게시판은 **서버가 돌려준 값**을 쓴다. 화면이 들고 있던 boardSlug 는 저장 뒤에
   *    사용자가 select 를 건드리면 달라질 수 있다. 실제로 어디에 저장됐는지는 서버만 안다.
   *
   * 🔴 destination 은 이동에만 쓴다. 글 id 가 들어 있어 계측에 싣지 않는다.
   *
   * 🔴 draftRef 를 먼저 비운다. 지우기만 하면 아직 살아 있는 자동저장(1초 타이머 ·
   *    visibilitychange)이 이동하는 사이에 초안을 되살려, 이미 올린 글이
   *    "쓰다 만 글" 로 다시 나타난다. 비워 두면 saveDraft 가 hasBody 에서 스스로 멈춘다.
   */
  useEffect(() => {
    if (!state.ok || !state.destination || !state.boardSlug) return
    if (publishHandledRef.current === state) return
    publishHandledRef.current = state

    trackEvent('post_publish', { board_slug: state.boardSlug })

    draftRef.current = { boardSlug: state.boardSlug, title: '', content: '' }
    removeDraft(state.boardSlug)
    clearWriteAuthMarker()

    router.replace(state.destination)
  }, [state, router])

  function handleBoardChange(rawSlug: string) {
    // 🔴 select 의 값이라도 레지스트리로 한 번 좁힌다 — 상태 타입이 곧 계측 파라미터 타입이다.
    const nextSlug = resolveBoardSlug(rawSlug)
    /* 🔴 게시판을 고르기 전에 쓴 글은 고른 게시판으로 그대로 옮긴다. 고르기 전에는 임시저장 키가 없어
          (게시판별 키다) 비우면 쓴 글이 사라진다. 다음 자동저장이 고른 게시판 키로 적는다. */
    if (!boardSlug) {
      setBoardSlug(nextSlug)
      return
    }
    saveDraft(draftRef.current, Date.now())
    setBoardSlug(nextSlug)
    const draft = readDraft(nextSlug)
    if (draft) applyDraft(draft, 'board-change')
    else {
      setContent('')
      setText('')
      setEditorKey((n) => n + 1)
      setRestored(false)
    }
  }

  function handleReset() {
    removeDraft(boardSlug)
    setPickedTags([])
    /**
     * 🔴 왕복 표식도 함께 가져간다(이벤트는 보내지 않는다).
     *    글을 버린 사람에게 나중에 다른 글이 복원됐다고 "왕복해서 살아났다" 를 세면 거짓이 된다.
     *    이 게시판 표식일 때만 지워진다 — 다른 게시판의 왕복은 그대로 살아 있어야 한다.
     */
    if (boardSlug) takeWriteAuthMarker(boardSlug, Date.now())
    setTitle('')
    setContent('')
    setText('')
    setEditorKey((n) => n + 1)
    setRestored(false)
  }

  /**
   * 🔴 사진 판정을 서버와 같은 함수로 한다(post-media).
   *    `<img` 만 세면 아직 올리는 중인 blob: 미리보기까지 사진으로 쳐서,
   *    버튼은 열렸는데 서버가 막는 상태가 생긴다.
   */
  const hasImage = firstImageUrl(content) !== null
  const block = postSubmitBlock({
    boardMissing: boardSlug === '',
    uploading,
    title,
    textLength: text.trim().length,
    hasImage,
  })
  /** 🔴 고치기 화면과 같은 훅·같은 canSubmit 을 쓴다. 각자 적으면 한쪽만 고쳐진다. */
  const guard = usePostGuardError({
    serverFieldError: state.fieldError,
    title,
    text,
  })
  const titleBlocked = guard.error?.field === 'title'
  const contentBlocked = guard.error?.field === 'content'

  /**
   * 🔴 상단바와 하단 CTA 가 이 하나를 함께 본다.
   *    한때 하단 CTA 만 `block !== null` 로 스스로 판정해서, 서버가 막았다고 말한 화면에서
   *    아래 버튼을 다시 누를 수 있었다. 판정은 여기서 한 번만 한다.
   * 🔴 넘긴 뒤에는 다시 누를 수 없다. 서버가 막아 세우면 위 effect 가 다시 열어 준다.
   */
  const canSubmit = block === null && !submitting && !guard.blocked
  const board = WRITABLE_BOARDS.find((b) => b.slug === boardSlug)

  return (
    <form
      action={(formData) => {
        /**
         * 🔴 버튼이 잠겨 있다는 것만 믿지 않는다.
         *    제목칸에서 Enter 를 치면 브라우저가 폼을 대신 보내는 길(implicit submission)이
         *    있고, form.requestSubmit() 처럼 버튼을 거치지 않는 길도 있다.
         *    그 길로 들어오면 아직 올릴 수 없는 글에도 로그인 안내가 떠서,
         *    로그인하고 돌아온 사람이 "왜 안 올라가지" 를 그때 처음 알게 된다.
         *    글을 쓰게 하려고 부른 로그인이 헛걸음이 되는 셈이다.
         *
         * 🔴 화면과 같은 postSubmitBlock 결과를 그대로 쓴다. 여기서 조건을 다시 적으면
         *    버튼과 이 자리가 서로 다른 답을 내는 날이 온다 — 규칙은 한 곳에만 둔다.
         *
         * 🔴 막힌 이유는 이미 WriteFooter 가 그 자리에서 글로 말하고 있다.
         *    여기서는 조용히 멈추기만 한다. 같은 말을 두 번 하면 둘 다 안 읽힌다.
         *
         * 🔴 회원도 함께 멈춘다. 어차피 서버가 같은 이유로 거절하는데, 다녀오는 동안
         *    "등록 중…" 을 보여 주고 그 사이 임시저장을 지웠다 되살리기까지 한다.
         */
        // boardSlug 검사는 block(BOARD) 과 같은 판정이다 — 아래에서 타입이 고른 게시판으로 좁혀지게 한 번 더 적는다
        if (block || !boardSlug) return

        /**
         * 🔴 서버 액션을 부르기 **전에** 잠근다.
         *    같은 tick 에 두 번째 제출이 들어오는 길이 실제로 있다 — 제목칸 Enter,
         *    form.requestSubmit(), 연타. state 로 막으면 다음 렌더에야 반영되는데
         *    두 번째는 그 전에 도착한다. 성공한 뒤에 잠그면 이미 늦다.
         *
         * 🔴 푸는 자리는 실패 응답 하나뿐이다(위 effect). 성공하면 잠긴 채로
         *    저장된 글로 이동한다 — 올린 글을 한 번 더 올릴 길을 남기지 않는다.
         */
        if (submittingRef.current) return

        /**
         * 🔴 콘텐츠 가드를 **로그인 안내보다 먼저** 본다.
         *    한때는 비회원이면 무조건 로그인 안내부터 띄웠다. 그래서 금칙어가 든 글을 쓴 사람은
         *    카카오로 로그인하고 돌아온 **다음에야** "그 말은 쓸 수 없어요" 를 만났다 —
         *    글을 쓰게 하려고 부른 로그인이 헛걸음이 된다.
         *    걸리면 서버 액션도, 임시저장 로그인 안내도, write_login_prompt 계측도
         *    **아무것도 하지 않는다.** 지금 고칠 수 있는 것을 지금 말한다.
         *
         * 🔴 서버와 같은 함수(checkPostContent)를 제목 → 본문 순서로 부른다.
         *    화면이 통과시켜도 저장을 막는 최종 판정은 서버가 다시 한다.
         */
        if (guard.runBeforeSubmit()) return

        /**
         * 🔴 비회원은 여기서 멈춘다. createPost 를 부르지 않는다.
         *    서버도 세션 없이는 거부하지만, 불러 봐야 돌아오는 것은 실패뿐이고
         *    그 사이 화면은 "등록 중…" 을 보여 준다 — 될 것처럼 굴다가 안 되는 것이
         *    가장 나쁘다. 될 수 없다는 것을 아는 쪽에서 미리 멈춘다.
         *
         * 🔴 저장이 먼저다. 안내를 띄운 뒤에 저장하면 그 사이 사용자가 카카오를 눌러
         *    화면을 떠날 수 있고, 그러면 글이 저장되지 않은 채로 나간다.
         *
         * 🔴 removeDraft 를 부르지 않는다. 아래 로그인 흐름이 지우는 것은
         *    "서버에 넘긴 글" 이다. 여기서는 아무것도 넘기지 않았으므로
         *    지우면 사용자가 쓴 글만 사라진다.
         *
         * 🔴 로그인하고 돌아와도 자동으로 등록하지 않는다. 저장은 사람이 마지막으로
         *    한 번 더 확인하고 누르는 일이다 — 로그인 왕복 사이에 글이 복원되고
         *    곧바로 발행되면, 무엇이 올라갔는지 보지 못한 채 글이 공개된다.
         */
        if (!isLoggedIn) {
          const saved = saveDraft(draftRef.current, Date.now())
          /**
           * 🔴 여기가 관문이다. 글을 다 쓴 사람이 로그인 앞에서 몇 명이나 멈추는지는
           *    이 한 자리에서만 알 수 있다. block 을 이미 지났으므로 "쓸 만한 글을 쓴
           *    비회원" 이 확정돼 있고, saved 가 그 글이 살아남을 수 있는지를 말한다.
           * 🔴 렌더가 아니라 핸들러에서 부른다. effect 로 옮기면 안내를 닫았다 여는
           *    횟수를 세게 된다 — 세려는 것은 "관문에 부딪힌 횟수" 다.
           */
          trackEvent('write_login_prompt', { board_slug: boardSlug, draft_saved: saved })
          setLoginPrompt({ warning: saved ? undefined : DRAFT_SAVE_FAILED })
          return
        }

        /**
         * 🔴 여기서 임시저장을 지우지 않는다.
         *    한때는 넘기기 직전에 지우고, 서버가 막으면 되살렸다. 그 사이에 사용자가
         *    화면을 닫거나 연결이 끊기면 글이 영영 사라졌다.
         *    지우는 자리는 "저장됐다" 를 확인한 뒤 한 곳뿐이다(위 성공 effect).
         */
        submittingRef.current = true
        setSubmitting(true)
        formAction(formData)
      }}
      className="flex flex-col gap-4"
    >
      {/* 🔴 등록은 여기서 항상 누를 수 있다. 키보드가 화면 아래를 덮어도 남는다. */}
      <WriteTopBar
        title={board ? `${board.label} 글쓰기` : '글쓰기'}
        submitLabel="등록"
        pendingLabel="등록 중…"
        canSubmit={canSubmit}
        cancelHref={board?.href ?? '/'}
        busy={submitting}
      />

      {/* 🔴 칸에 붙는 안내가 있으면 위쪽 요약은 띄우지 않는다.
             같은 문장이 두 번 읽히면 무엇이 문제인지 오히려 흐려진다. */}
      {state.error && !guard.error ? (
        state.needsOnboarding ? (
          <OnboardingNotice message={state.error} callbackUrl={writePathFor(boardSlug)} />
        ) : (
          <p role="alert" className="text-sm text-state-danger">
            {state.error}
          </p>
        )
      ) : null}

      {restored ? (
        <div className="flex flex-wrap items-center gap-2">
          <p role="status" className="text-sm text-content-muted">
            쓰다 만 글을 불러왔어요.
          </p>
          <button
            type="button"
            onClick={handleReset}
            className={`inline-flex ${TOUCH_MIN} items-center px-2 text-sm text-content-muted underline`}
          >
            새로 쓰기
          </button>
        </div>
      ) : null}

      {/* 🔴 누르기 전에는 아무것도 바꾸지 않는다. 게시판이 말없이 바뀌면
             갱년기 이야기가 자유게시판에 올라간다 — 되돌릴 수 없는 실수다.
             이미 뭔가 쓰고 있는 사람은 방해하지 않는다. */}
      {otherDraft && !title && !content ? (
        <div className="flex flex-wrap items-center gap-1 rounded-lg bg-surface-soft px-3">
          <p role="status" className="flex-1 text-sm text-content-muted">
            다른 게시판에 쓰다 만 글이 있어요.
          </p>
          <button
            type="button"
            onClick={() => {
              // 🔴 임시저장에 적힌 값이라 사람이 고칠 수 있다 — 레지스트리로 좁혀 쓴다.
              setBoardSlug(resolveBoardSlug(otherDraft.boardSlug))
              applyDraft(otherDraft, 'other-board')
              setOtherDraft(null)
            }}
            className={`inline-flex ${TOUCH_MIN} shrink-0 items-center px-2 text-sm font-bold text-content-primary underline`}
          >
            이어서 쓰기
          </button>
          <button
            type="button"
            aria-label="안내 닫기"
            onClick={() => setOtherDraft(null)}
            className={`inline-flex ${TOUCH_MIN} min-w-[52px] shrink-0 items-center justify-center text-sm text-content-muted`}
          >
            ✕
          </button>
        </div>
      ) : null}

      {/* 🔴 라벨을 떼고 고른 값·쓴 글이 그대로 보이게 한다. 글쓰기 화면에는
             입력칸이 셋뿐이라 "게시판·제목·내용" 을 적어 두면 글보다 안내가 먼저 읽힌다.
             아직 안 골랐으면 첫 줄이 "게시판을 골라 주세요" 다 — 그 줄은 다시 고를 수 없다. */}
      <select
        name="boardSlug"
        aria-label="게시판"
        value={boardSlug}
        onChange={(e) => handleBoardChange(e.target.value)}
        className={cn(
          'min-h-[52px] border-b border-subtle bg-transparent',
          boardSlug ? 'text-content-primary' : 'text-content-muted',
        )}
      >
        {boardSlug ? null : (
          <option value="" disabled>
            {POST_BLOCK_BOARD}
          </option>
        )}
        {WRITABLE_BOARDS.map((b) => (
          <option key={b.slug} value={b.slug}>
            {b.label}
          </option>
        ))}
      </select>

      <div className="flex flex-col gap-1">
        <input
          ref={guard.titleRef}
          name="title"
          type="text"
          aria-label="제목"
          aria-invalid={titleBlocked || undefined}
          aria-describedby={titleBlocked ? guard.titleErrorId : undefined}
          maxLength={MAX_POST_TITLE_LENGTH}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          className="min-h-[52px] border-b border-subtle bg-transparent text-lg font-bold text-content-primary placeholder:font-normal placeholder:text-content-muted aria-[invalid]:border-state-danger"
          placeholder={POST_TITLE_PLACEHOLDER}
        />
        {titleBlocked && guard.error ? (
          <FieldErrorNotice id={guard.titleErrorId} message={guard.error.message} />
        ) : null}
      </div>

      <div className="flex flex-col gap-1">
        {/* 🔴 form 에는 hidden input 으로 낸다. Tiptap 은 name 을 가진 입력이 아니다. */}
        <input type="hidden" name="content" value={content} readOnly />
        <PostEditor
          key={editorKey}
          value={content}
          onChange={setContent}
          onTextChange={setText}
          onBusyChange={setUploading}
          placeholder={POST_CONTENT_PLACEHOLDER}
          /* 굵게·유튜브는 브라우저 안에서 끝나 임시저장에 그대로 남는다.
             사진만 서버를 거치므로 비회원에게는 열지 않는다(post-media-policy). */
          canUploadImage={isLoggedIn}
          focusSignal={guard.editorFocusSignal}
          ariaInvalid={contentBlocked}
          ariaDescribedBy={guard.contentErrorId}
        />
        {contentBlocked && guard.error ? (
          <FieldErrorNotice id={guard.contentErrorId} message={guard.error.message} />
        ) : null}
      </div>

      {/* 태그 — 고르지 않아도 된다. 접어 두고, 펼치면 표 전부를 칩으로(검색 없음).
             3개를 고르면 나머지 칩은 잠긴다. 서버도 3개 넘게 · 표에 없는 것은 거절한다(member-post-tags). */}
      {tags.length > 0 ? (
        <div className="flex flex-col">
          <button
            type="button"
            aria-expanded={tagsOpen}
            onClick={() => setTagsOpen((v) => !v)}
            className={`flex ${TOUCH_MIN} items-center justify-between gap-2 border-b border-subtle text-left text-content-secondary`}
          >
            <span className="break-keep">
              {pickedTags.length > 0
                ? pickedTags.map((slug) => `#${tags.find((t) => t.slug === slug)?.label ?? slug}`).join(' ')
                : `태그 붙이기 (선택 · ${MAX_MEMBER_POST_TAGS}개까지)`}
            </span>
            <span aria-hidden className="shrink-0 text-sm">
              {tagsOpen ? '접기 ▲' : '펼치기 ▼'}
            </span>
          </button>
          {tagsOpen ? (
            <ul aria-label="태그" className="flex list-none flex-wrap gap-x-1.5 p-0 pt-1">
              {tags.map((tag) => {
                const picked = pickedTags.includes(tag.slug)
                const full = !picked && pickedTags.length >= MAX_MEMBER_POST_TAGS
                return (
                  <li key={tag.slug}>
                    <button
                      type="button"
                      aria-pressed={picked}
                      disabled={full}
                      onClick={() =>
                        setPickedTags((prev) =>
                          prev.includes(tag.slug) ? prev.filter((s) => s !== tag.slug) : [...prev, tag.slug],
                        )
                      }
                      className={`inline-flex ${TOUCH_MIN} items-center disabled:opacity-40`}
                    >
                      <span
                        className={cn(
                          'whitespace-nowrap rounded-full border px-3 py-1 text-sm',
                          picked
                            ? 'border-brand bg-surface-soft font-bold text-content-primary'
                            : 'border-interactive text-content-secondary',
                        )}
                      >
                        #{tag.label}
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>
          ) : null}
          {pickedTags.map((slug) => (
            <input key={slug} type="hidden" name="tags" value={slug} readOnly />
          ))}
        </div>
      ) : null}

      {/* 🔴 고정된 하단 바가 본문 마지막 줄을 덮지 않게 자리를 비운다. */}
      <WriteFooterSpacer />
      <WriteFooter
        block={block}
        canSubmit={canSubmit}
        textLength={text.length}
        label="등록하기"
        pendingLabel="등록 중…"
        busy={submitting}
      />

      {/* 🔴 돌아올 곳에 board 를 싣는다. 임시저장이 게시판별 키라, 이 값이 빠지면
             로그인을 마치고 돌아와도 방금 쓴 글을 찾지 못한다.
             내부 경로 판정은 KakaoSignInButton 의 onboardingHref 하나가 한다 —
             여기서 또 거르면 규칙이 두 곳이 되고, 언젠가 서로 다른 답을 낸다. */}
      {/* 안내는 게시판을 고른 뒤에만 뜬다(제출 판정이 BOARD 에서 먼저 멈춘다) — 조건은 타입을 좁히려고 한 번 더 적는다 */}
      {loginPrompt && boardSlug ? (
        <WriteLoginPrompt
          boardSlug={boardSlug}
          callbackUrl={writePathFor(boardSlug)}
          warning={loginPrompt.warning}
          onClose={() => setLoginPrompt(null)}
        />
      ) : null}
    </form>
  )
}
