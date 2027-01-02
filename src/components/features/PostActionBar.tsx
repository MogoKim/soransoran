'use client'

import { useEffect, useRef, useState, useTransition } from 'react'
import { loginHref } from '@/lib/callback-url'
import { togglePostLike } from '@/lib/actions/likes'
import { togglePostScrap } from '@/lib/actions/scraps'
import {
  canWebShare,
  copyShareLink,
  preloadKakaoSdk,
  shareOrCopy,
  shareToKakao,
} from '@/lib/share-link'
import BottomSheet from '@/components/ui/BottomSheet'
import { Button } from '@/components/ui/button'
import { TextLink } from '@/components/ui/text-link'
import { MoreMenu, ShareMenu } from '@/components/features/PostActionMenus'
import BlockMemberForm, { BLOCK_NEEDS_LOGIN } from '@/components/features/BlockMemberForm'
import ReportButton from '@/components/features/ReportButton'
import { ACTION_BAR_MARK } from '@/lib/comment-compose-bar'

/**
 * 로그인이 없어 막힌 자리에서 하는 말. 사전 차단과 서버 응답이 같은 문장을 쓰게 묶는다.
 *
 * 🔴 서버가 돌려준 "로그인이 필요합니다." 를 그대로 보여주지 않는다.
 *    같은 버튼·같은 자리인데 사전 차단은 "로그인하시면 …" + 로그인하기 링크이고
 *    서버 경로만 딱딱한 문장에 **갈 곳이 없었다.** 같은 상황이면 같게 말한다.
 *    (`post-media-policy` 도 401 문구를 그대로 띄우지 않는다 — 같은 판단이다)
 *
 * 🔴 문자열 비교는 **단기 선택**이다. 서버 문구가 바뀌면 매핑이 조용히 끊긴다.
 *    길게는 서버가 `code: 'LOGIN_REQUIRED'` 를 돌려주고 화면이 문구를 정하는 쪽이 맞다.
 *    이번에는 서버 액션도 응답 타입도 건드리지 않는다 — 화면에서만 잇는다.
 */
const SERVER_LOGIN_REQUIRED = '로그인이 필요합니다.'
const LIKE_NEEDS_LOGIN = '로그인하시면 공감을 남기실 수 있어요.'
const SCRAP_NEEDS_LOGIN = '로그인하시면 스크랩을 쓰실 수 있어요.'

/**
 * 글 아래 행동 줄 — 읽고 → 공감하고 → 나누는 동선의 마디.
 *
 * 🔴 면이 있는 것은 공감 하나다 — 이 줄의 주된 반응이다. 공유·더보기는 오른쪽 끝에 면 없는 글자로 둔다.
 *    셋을 같은 면으로 채우면 무엇을 누르라는 줄인지 보이지 않는다.
 *
 * 🔴 공감과 스크랩은 로그인 사용자에게 실제로 저장한다
 *    (togglePostLike · togglePostScrap). 비로그인에게는 로그인 안내만 한다.
 *
 * 🔴 무슨 일이 일어났는지 문장으로 알린다 — 눌렀는데 화면이 말이 없으면
 *    됐는지 안 됐는지 알 수 없고, 사람은 한 번 더 누른다.
 *
 * 🔴 공유는 갈래를 열어 보여준다. 우리 손님이 글을 나르는 길은 대부분 카카오톡인데,
 *    OS 공유 시트는 기기마다 목록이 달라 카카오톡을 찾아 헤매게 된다.
 *    카카오톡을 첫 줄에 두고, 나머지 길은 아래에 남긴다.
 *
 * 🔴 줄마다 하는 일과 이름이 같아야 한다. "링크 복사" 라 적고 공유 시트를 띄우지 않는다.
 */
export default function PostActionBar({
  postId,
  title,
  currentPath,
  isLoggedIn,
  likeCount,
  addedLikes,
  isLiked,
  isScrapped,
  isOwn,
}: {
  postId: string
  title: string
  currentPath: string
  isLoggedIn: boolean
  likeCount: number
  /** 보이는 공감에 더할 몫(display-counts · 서버가 계산). 숫자는 실제 count 위에 얹어 그린다 — 누른 뒤에도 몫은 그대로다 */
  addedLikes: number
  isLiked: boolean
  isScrapped: boolean
  /** 내가 쓴 글인가(서버가 판정). 글쓴이 회원 번호는 브라우저로 넘기지 않는다 */
  isOwn: boolean
}) {
  /** 🔴 로그인 링크는 안내마다 다르다. 문장과 함께 들고 다니지 않으면
      공유 성공 안내에까지 "로그인" 이 붙는다(실측으로 잡은 문제). */
  const [notice, setNotice] = useState<{ text: string; login?: true } | null>(null)
  const [sheetOpen, setSheetOpen] = useState(false)
  const [shareOpen, setShareOpen] = useState(false)
  /* 🔴 서버에는 navigator 가 없다. 첫 렌더에서 이 값을 읽으면 서버·브라우저 화면이
     달라져 hydration 이 어긋난다 — 마운트 뒤에 정한다. */
  const [webShareReady, setWebShareReady] = useState(false)
  const shareRef = useRef<HTMLDivElement>(null)
  const [reportOpen, setReportOpen] = useState(false)
  const [blockOpen, setBlockOpen] = useState(false)
  const [liked, setLiked] = useState(isLiked)
  const [count, setCount] = useState(likeCount)
  const [, startTransition] = useTransition()
  /* 🔴 useTransition 의 pending 은 다음 렌더에 반영된다. 연타는 그 사이에 들어온다 —
     같은 tick 에서 막으려면 ref 가 필요하다. */
  const inFlight = useRef(false)
  const [scrapped, setScrapped] = useState(isScrapped)
  const scrapInFlight = useRef(false)

  /* 🔴 카카오 SDK 는 이 화면에서만 미리 받아둔다. 클릭한 뒤에 받으면 iOS 가
     사용자 조작으로 보지 않아 공유창이 열리지 않는다. */
  useEffect(() => {
    preloadKakaoSdk()
    setWebShareReady(canWebShare())
  }, [])

  /* 열린 목록은 바깥을 누르거나 Esc 로 닫힌다 — 닫는 법이 하나뿐이면 갇힌 것처럼 느낀다 */
  useEffect(() => {
    if (!shareOpen) return

    function onPointerDown(event: MouseEvent | TouchEvent) {
      const target = event.target
      if (target instanceof Node && shareRef.current?.contains(target)) return
      setShareOpen(false)
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') setShareOpen(false)
    }

    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [shareOpen])

  async function onKakaoShare() {
    setShareOpen(false)
    const result = await shareToKakao(title, currentPath)
    setNotice({
      text:
        result === 'shared' ? '카카오톡 공유창을 열었어요.'
          : result === 'copied' ? '카카오톡 공유를 쓸 수 없어 링크를 복사했어요. 붙여넣어 보내주세요.'
          : '공유가 안 됐어요. 주소창의 주소를 복사해 주세요.',
    })
  }

  async function onWebShare() {
    setShareOpen(false)
    const result = await shareOrCopy(title, currentPath)
    if (result === 'cancelled') return // 닫은 것은 실패가 아니다
    setNotice({
      text:
        result === 'shared' ? '공유했어요.'
          : result === 'copied' ? '링크를 복사했어요.'
          : '링크 복사가 안 됐어요. 주소창의 주소를 복사해 주세요.',
    })
  }

  async function onCopyLink() {
    setShareOpen(false)
    const copied = await copyShareLink(currentPath)
    setNotice({
      text: copied
        ? '링크를 복사했어요.'
        : '링크 복사가 안 됐어요. 주소창의 주소를 복사해 주세요.',
    })
  }

  /**
   * 🔴 비로그인에게는 지금 할 수 있는 일만 말한다.
   *
   * 🔴 화면을 먼저 바꾸고 서버에 보낸다. 실패하면 이전 값으로 되돌린다 —
   *    누른 뒤 아무 일도 안 일어나는 순간이 있으면 다시 누르게 되고, 그 두 번째가 취소가 된다.
   */
  function onLike() {
    if (!isLoggedIn) {
      setNotice({ text: LIKE_NEEDS_LOGIN, login: true })
      return
    }
    if (inFlight.current) return
    inFlight.current = true

    const prevLiked = liked
    const prevCount = count
    setLiked(!prevLiked)
    setCount(prevLiked ? Math.max(0, prevCount - 1) : prevCount + 1)
    setNotice(null)

    startTransition(async () => {
      const result = await togglePostLike(postId)
      inFlight.current = false

      if (result.error) {
        setLiked(prevLiked)
        setCount(prevCount)
        setNotice(
          result.error === SERVER_LOGIN_REQUIRED
            ? { text: LIKE_NEEDS_LOGIN, login: true }
            : { text: result.error },
        )
        return
      }
      // 서버가 센 값이 정답이다 — 그 사이 다른 사람이 누른 것까지 반영된다
      if (typeof result.likeCount === 'number') setCount(result.likeCount)
      if (typeof result.liked === 'boolean') setLiked(result.liked)
    })
  }

  /** 🔴 공감과 같은 형태다 — 시트를 먼저 닫고, 화면을 바꾼 뒤, 실패하면 되돌린다. */
  function onScrap() {
    setSheetOpen(false)

    if (!isLoggedIn) {
      setNotice({ text: SCRAP_NEEDS_LOGIN, login: true })
      return
    }
    if (scrapInFlight.current) return
    scrapInFlight.current = true

    const prev = scrapped
    setScrapped(!prev)
    setNotice({ text: prev ? '스크랩을 해제했어요.' : '스크랩했어요. 내 정보에서 다시 보실 수 있어요.' })

    startTransition(async () => {
      const result = await togglePostScrap(postId)
      scrapInFlight.current = false

      if (result.error) {
        setScrapped(prev)
        setNotice(
          result.error === SERVER_LOGIN_REQUIRED
            ? { text: SCRAP_NEEDS_LOGIN, login: true }
            : { text: result.error },
        )
        return
      }
      if (typeof result.scrapped === 'boolean') setScrapped(result.scrapped)
    })
  }

  /** 확인은 시트를 닫고 아래에 편다(신고와 같은 자리). 둘을 함께 펴지 않는다. */
  function onBlock() {
    setSheetOpen(false)
    if (!isLoggedIn) {
      setNotice({ text: BLOCK_NEEDS_LOGIN, login: true })
      return
    }
    setReportOpen(false)
    setBlockOpen(true)
  }

  return (
    /**
     * 🔴 이 줄이 화면에 들어오는 순간이 하단 댓글 바가 뜨는 기준이다.
     *    "다 읽고 무엇을 할지 고르는 자리" 라서, 읽기의 끝을 길이나 비율로
     *    어림하지 않고 가리킨다. 표시를 지우면 바가 조용히 뜨지 않게 된다.
     */
    <div {...{ [ACTION_BAR_MARK]: '' }} className="mt-7">
      <div className="flex items-center gap-2 border-y border-subtle py-4">
        <Button
          variant={liked ? 'selected' : 'quiet'}
          onClick={onLike}
          aria-label={liked ? '공감 취소' : '공감'}
          aria-pressed={liked}
          className="min-w-[calc(4.75rem_+_2.6em)]"
        >
          <svg
            aria-hidden
            viewBox="0 0 24 24"
            className="h-5 w-5"
            fill={liked ? 'currentColor' : 'none'}
            stroke="currentColor"
            strokeWidth={1.8}
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M12 20s-7.2-4.6-7.2-9.4A4 4 0 0 1 12 7.6a4 4 0 0 1 7.2 3C19.2 15.4 12 20 12 20Z" />
          </svg>
          {/* 🔴 0 은 감춘다(창업자 11-24). 보이는 값(실제 + addedLikes)으로 판정한다.
                폭은 버튼의 최소 폭(가운데 정렬)이 잡는다 — 처음 눌러 "공감 1" 이 돼도 버튼이 커지지 않는다.
                최소 폭 = 고정 부분 4.75rem(좌우 여백 px-5 · 아이콘 h-5 · 간격 gap-2 두 번 — rem 이라 글자 크기를 따라가지 않는다)
                + 글자 부분 2.6em("공감" + 숫자 한 자리 — 글자 크기 3단계를 따라간다).
                보이지 않는 0 칸으로 폭을 잡으면 면 안에서 글자가 왼쪽으로 쏠려 보인다(11-25 #895). */}
          <span>공감</span>
          {count + addedLikes > 0 ? <span className="tabular-nums">{count + addedLikes}</span> : null}
        </Button>

        {/* 끝 버튼의 점이 본문 오른쪽 선에 맞도록 버튼 안 여백(8px)만큼 뺀다 */}
        <div className="-mr-2 ml-auto flex items-center gap-x-1">
          {/* 🔴 목록은 이 버튼에 붙여 오른쪽 끝을 맞춘다. 화면 왼쪽으로 펼쳐지므로
                좁은 폭에서도 밖으로 나가지 않는다. */}
          <div className="relative" ref={shareRef}>
            <Button
              variant="text"
              onClick={() => setShareOpen((open) => !open)}
              aria-label="공유"
              aria-haspopup="menu"
              aria-expanded={shareOpen}
            >
              <svg
                aria-hidden
                viewBox="0 0 24 24"
                className="h-5 w-5"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.8}
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M4 12v7a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-7" />
                <path d="M12 15V3.8" />
                <path d="M8.2 7.6 12 3.8l3.8 3.8" />
              </svg>
              <span>공유</span>
            </Button>

            {shareOpen ? (
              <ShareMenu
                webShareReady={webShareReady}
                onKakaoShare={onKakaoShare}
                onWebShare={onWebShare}
                onCopyLink={onCopyLink}
              />
            ) : null}
          </div>

          <Button
            variant="text"
            onClick={() => {
              setShareOpen(false)
              setSheetOpen(true)
            }}
            aria-label="더보기"
            className="min-w-[52px]"
            aria-haspopup="dialog"
            aria-expanded={sheetOpen}
          >
            <svg aria-hidden viewBox="0 0 24 24" className="ml-auto h-[22px] w-[22px]" fill="currentColor">
              <circle cx="5" cy="12" r="1.8" />
              <circle cx="12" cy="12" r="1.8" />
              <circle cx="19" cy="12" r="1.8" />
            </svg>
          </Button>
        </div>
      </div>

      {/* 안내는 화면을 가리지 않는다 — 줄 아래에 남고, 다음 동작에서 갈린다 */}
      {notice ? (
        <p role="status" className="mt-2 text-sm text-content-secondary">
          {notice.text}
          {notice.login ? (
            <>
              {' '}
              <TextLink href={loginHref(currentPath)}>로그인하기</TextLink>
            </>
          ) : null}
        </p>
      ) : null}

      {/* 신고 폼은 시트를 닫고 이 자리에 편다 — 시트 안에 폼을 겹쳐 넣으면 되돌아갈 길이 사라진다 */}
      {reportOpen ? (
        <div className="mt-2">
          <ReportButton postId={postId} defaultOpen />
        </div>
      ) : null}

      {blockOpen ? (
        <div className="mt-2">
          <BlockMemberForm postId={postId} onClose={() => setBlockOpen(false)} />
        </div>
      ) : null}

      <BottomSheet open={sheetOpen} onClose={() => setSheetOpen(false)} title="더보기">
        <MoreMenu
          scrapped={scrapped}
          onScrap={onScrap}
          onBlock={isOwn ? undefined : onBlock}
          onReport={() => {
            setSheetOpen(false)
            setBlockOpen(false)
            setReportOpen(true)
          }}
        />
      </BottomSheet>
    </div>
  )
}
