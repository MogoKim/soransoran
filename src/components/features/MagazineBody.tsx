import Image from 'next/image'
import { Fragment } from 'react'
import { BRAND_NAME } from '@/lib/brand-name'
import { TOUCH_MIN } from '@/lib/spacing'
import Link from 'next/link'
import type { MagazineArticle, MagazineBlock } from '@/content/magazine/types'
import { postHref } from '@/lib/post-href'
import { DISCOVERY_ELIGIBLE_WHERE } from '@/lib/post-visibility'
import { prisma } from '@/lib/prisma'
import { getBlockedUserIds } from '@/lib/queries/posts'

/** 커뮤니티 상세 본문과 같은 가독성 기준 */
const TEXT_CLASS = 'break-keep leading-[1.85] text-content-primary [overflow-wrap:anywhere]'

const MEDICAL_NOTICE =
  '이 글은 정보 제공을 위한 것이며 의학적 진단이나 치료를 대신하지 않습니다. 증상이 있다면 의료진과 상담하세요.'

/**
 * CTA 목적지 — 원고의 href 로 바로 간다(게시판 · 허브 `/tag/<slug>`).
 * 🔴 사이트 안 경로만 연다. `//` 로 시작하면 다른 사이트 주소라 매거진으로 되돌린다.
 */
function ctaHref(rawHref: string): string {
  return /^\/(?![/\\])/.test(rawHref) ? rawHref : '/magazine'
}

/** 인용 한 줄에 보이는 본문 길이 */
const QUOTE_CHARS = 200

/**
 * 「소란소란 대화에서」 — 원고의 댓글 id(≤3)로 지금 보이는 Persona 댓글만 읽는다.
 * 🔴 글이 숨겨지거나(추천 표면 조건) 댓글이 지워지면 그 줄이 빠진다. 보는 사람의 차단 목록도 건다 —
 *    Persona 댓글은 작성 회원이 없지만, 실회원 인용을 여는 날 빠뜨리지 않게 필터를 같이 둔다.
 *    댓글은 `authorId notIn` 만 쓰면 작성 회원이 없는(null) 줄이 통째로 사라지므로 null 을 따로 허용한다.
 * 🔴 DB 가 실패하면 인용 절만 비우고 글은 그대로 낸다 — 매거진 글 전체를 DB 장애에 묶지 않는다.
 */
async function loadQuotes(commentIds: readonly string[]) {
  const ids = [...new Set(commentIds)].slice(0, 3)
  if (ids.length === 0) return []
  try {
    const blockedIds = await getBlockedUserIds()
    const blocked = blockedIds.length > 0
    const rows = await prisma.comment.findMany({
      where: {
        id: { in: ids },
        isDeleted: false,
        personaId: { not: null },
        ...(blocked ? { OR: [{ authorId: null }, { authorId: { notIn: blockedIds } }] } : {}),
        post: { ...DISCOVERY_ELIGIBLE_WHERE, ...(blocked ? { authorId: { notIn: blockedIds } } : {}) },
      },
      select: { id: true, content: true, post: { select: { id: true, boardType: true, title: true } } },
    })
    return ids.flatMap((id) => rows.filter((row) => row.id === id))
  } catch {
    return []
  }
}

async function QuotesBlock({ commentIds }: { commentIds: string[] }) {
  const quotes = await loadQuotes(commentIds)
  if (quotes.length === 0) return null
  return (
    <ul className="mt-6 flex flex-col gap-4">
      {quotes.map((quote) => {
        const text = [...quote.content.trim()]
        return (
          <li key={quote.id} className="border-l-4 border-subtle pl-4">
            <p className="text-meta font-bold text-content-muted">{BRAND_NAME} 대화에서</p>
            <blockquote className={`mt-1 ${TEXT_CLASS}`}>
              {text.length > QUOTE_CHARS ? `${text.slice(0, QUOTE_CHARS).join('')}…` : text.join('')}
            </blockquote>
            <Link
              href={postHref(quote.post)}
              className={`mt-1 inline-flex ${TOUCH_MIN} items-center break-keep text-link underline underline-offset-2`}
            >
              {quote.post.title}
            </Link>
          </li>
        )
      })}
    </ul>
  )
}

function Block({ block }: { block: MagazineBlock }) {
  switch (block.type) {
    case 'h2':
      return <h2 className="mt-8 text-xl font-bold text-content-primary">{block.text}</h2>
    case 'h3':
      return <h3 className="mt-6 text-lg font-bold text-content-primary">{block.text}</h3>
    case 'list':
      return block.ordered ? (
        <ol className={`mt-3 flex list-decimal flex-col gap-2 pl-5 ${TEXT_CLASS}`}>
          {block.items.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ol>
      ) : (
        <ul className={`mt-3 flex list-disc flex-col gap-2 pl-5 ${TEXT_CLASS}`}>
          {block.items.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      )
    case 'callout':
      return <p className={`mt-4 rounded-lg bg-surface-soft p-4 ${TEXT_CLASS}`}>{block.text}</p>
    case 'cta':
      return (
        <div className="mt-8 border-t border-subtle pt-6">
          {block.text ? <p className={TEXT_CLASS}>{block.text}</p> : null}
          {/* 🔴 이 CTA 는 라벨이 길다. "크게" 에서 한 줄에 안 들어가므로 두 줄을 허용한다 —
                 문구를 줄이지 않고 높이가 자라게 둔다(min-h 52px 는 하한일 뿐이다).
                 items-center 만으로는 두 줄이 왼쪽으로 몰려 보여 가운데 정렬을 함께 건다. */}
          <Link
            href={ctaHref(block.href)}
            className={`mt-3 inline-flex ${TOUCH_MIN} items-center justify-center rounded-lg bg-cta px-6 py-2 text-center text-lg font-bold leading-snug text-cta-content no-underline transition duration-150 hover:brightness-95 active:scale-95`}
          >
            {block.label}
          </Link>
        </div>
      )
    case 'quotes':
      return <QuotesBlock commentIds={block.commentIds} />
    case 'image':
      return (
        <Image
          src={block.image.src}
          alt={block.image.alt}
          width={block.image.width}
          height={block.image.height}
          className="mt-5 h-auto w-full rounded-lg"
        />
      )
    default:
      return <p className={`mt-4 ${TEXT_CLASS}`}>{block.text}</p>
  }
}

function MagazineBrandBanner({ src }: { src: string }) {
  return (
    <aside aria-label={`${BRAND_NAME} 소개`} className="my-7 overflow-hidden rounded-xl border border-subtle bg-surface-soft sm:flex">
      <div className="relative aspect-[3/1] sm:aspect-auto sm:w-1/3">
        <Image src={src} alt="" fill sizes="(min-width: 640px) 220px, 100vw" className="object-cover" />
      </div>
      <div className="min-w-0 flex-1 p-4 sm:p-5">
        <p className="break-keep text-lg font-bold leading-snug text-content-primary">자매처럼 편하게, 속마음까지 {BRAND_NAME}.</p>
        <p className="mt-2 break-keep text-content-primary">고민과 일상을 눈치 보지 않고 나눠요.</p>
        <Link href="/" className={`mt-3 inline-flex ${TOUCH_MIN} items-center justify-center rounded-lg bg-cta px-5 py-2 text-center text-lg font-bold text-cta-content`}>
          {BRAND_NAME} 둘러보기
        </Link>
      </div>
    </aside>
  )
}

/** 첫 CTA 앞에서 중간에 가장 가까운 절을 고른다. 짧은 글이나 이미지가 없는 글에는 넣지 않는다. */
function bannerIndex(body: MagazineBlock[]) {
  const firstCta = body.findIndex(block => block.type === 'cta')
  const length = firstCta < 0 ? body.length : firstCta
  if (length < 2) return -1
  const mid = length / 2
  let best = -1
  for (let i = 1; i < length; i++) {
    if (body[i].type === 'h2' && (best < 0 || Math.abs(i - mid) < Math.abs(best - mid))) best = i
  }
  if (best >= 0) return best
  for (let i = Math.ceil(mid); i < length; i++) {
    if (body[i - 1].type !== 'h2' && body[i - 1].type !== 'h3') return i
  }
  return -1
}

export default function MagazineBody({ article }: { article: MagazineArticle }) {
  const bannerAt = article.heroImage ? bannerIndex(article.body) : -1
  return (
    <div>
      {article.body.map((block, index) => (
        <Fragment key={`${block.type}-${index}`}>
          {index === bannerAt && article.heroImage ? <MagazineBrandBanner src={article.heroImage.src} /> : null}
          <Block block={block} />
        </Fragment>
      ))}

      {article.medical ? (
        <p className="mt-8 border-t border-subtle pt-4 text-sm text-content-muted">
          {MEDICAL_NOTICE}
        </p>
      ) : null}
    </div>
  )
}
