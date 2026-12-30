import type { Metadata } from 'next'
import PageShell from '@/components/layouts/PageShell'
import { NavRow } from '@/components/ui/nav-row'
import { SectionHeader } from '@/components/ui/section-header'
import { TextLink } from '@/components/ui/text-link'
import { HUBS } from '@/content/hubs'
import { SITE } from '@/lib/brand'
import { SHOW_TAGS, WRITABLE_BOARDS } from '@/lib/board-registry'
import { GUEST_PASSWORD_LENGTH } from '@/lib/guest-comment-policy'
import { tagHref } from '@/lib/list-query'
import { getAllMagazineArticles } from '@/lib/magazine'
import { serializeJsonLd } from '@/lib/post-structured-data'

/**
 * 소개 — 「소란소란은 어떤 곳인가요」 상시 한 쪽(검색 성장 설계 §3-5 ①).
 *
 * 🔴 목적은 검색 · AI 답변이 소란소란을 한 주제의 사이트가 아니라 「생활 전반을 이야기하는 곳」으로 읽게 하는 것이다.
 *    그래서 첫 문장과 Organization JSON-LD 의 description 이 **같은 상수(SITE.description)** 다 —
 *    두 곳에 따로 적으면 한쪽만 고쳐지는 날 검색엔진이 두 가지 설명을 본다.
 * 🔴 나이 표현(35세 이상 여성)은 소개 · 매거진 안에서만 쓴다. 커뮤니티 화면(신뢰 띠 · 허브 · 글 상세)에는 쓰지 않는다.
 * 🔴 sameAs 는 비워 둔다 — 공식 프로필 주소가 저장소에 없다. 수집에 쓰는 계정 주소는 어떤 경우에도 넣지 않는다.
 * 🔴 DB 를 읽지 않는다. 매거진 목록은 코드 상수라 요청 때 공개 시각으로 거른다(머리줄 HeaderAuth 가 세션을 읽어 이 쪽도 요청마다 그려진다).
 */

export const metadata: Metadata = {
  title: `${SITE.name}은 어떤 곳인가요`,
  description: SITE.description,
  alternates: { canonical: '/about' },
  openGraph: { type: 'website', title: `${SITE.name}은 어떤 곳인가요`, description: SITE.description, url: '/about' },
}

/**
 * 소개에 거는 허브 수 — hubs.ts 는 대화가 많은 주제부터 적혀 있어 앞에서 자른다.
 * 28개를 다 걸면 모바일에서 소개보다 목록이 길어진다. 나머지는 각 허브 · 게시판에서 이어진다.
 */
const ABOUT_HUB_TAKE = 12
/** 소개에 거는 매거진 수 — 최신 순 */
const ABOUT_MAGAZINE_TAKE = 3

/** 글을 올릴 수 있는 게시판 이름 — 게시판 표에서 읽는다(게시판이 바뀌어도 옛 이름을 안내하지 않는다) */
const BOARD_NAMES = WRITABLE_BOARDS.map((b) => b.label).join(' · ')

const organizationLd = {
  '@context': 'https://schema.org',
  '@type': 'Organization',
  name: SITE.name,
  url: SITE.url,
  description: SITE.description,
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mt-12">
      <SectionHeader title={title} />
      <div className="mt-3.5 flex flex-col gap-3 leading-relaxed text-content-primary">{children}</div>
    </section>
  )
}

function LinkRows({ rows }: { rows: { href: string; label: string }[] }) {
  return (
    <ul className="m-0 list-none p-0">
      {rows.map((row) => (
        <li key={row.href}>
          <NavRow href={row.href} label={row.label} />
        </li>
      ))}
    </ul>
  )
}

export default function AboutPage() {
  const magazines = getAllMagazineArticles().slice(0, ABOUT_MAGAZINE_TAKE)
  const hubs = SHOW_TAGS ? HUBS.slice(0, ABOUT_HUB_TAKE) : []

  return (
    <PageShell>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: serializeJsonLd(organizationLd) }} />
      <main className="mx-auto max-w-3xl px-5 pb-16">
        <h1 className="pt-8 text-xl font-bold text-content-primary">{SITE.name}은 어떤 곳인가요</h1>

        <p className="mt-4 leading-relaxed text-content-primary">{SITE.description}</p>

        <Section title="누가 이야기하나요">
          <p>
            35세 이상 여성들이 모여 이야기하는 곳이에요. 아이 키우는 일, 회사와 살림, 부모님 돌봄, 달라지는 몸과
            마음처럼 비슷한 시기를 지나며 생기는 고민을 서로 묻고 답합니다.
          </p>
          <p>글은 {BOARD_NAMES} 게시판에 올라와요.</p>
        </Section>

        {hubs.length > 0 ? (
          <Section title="무엇을 이야기하나요">
            <p>요즘 이야기가 많이 오가는 주제예요. 누르면 같은 고민을 나눈 글이 모여 있어요.</p>
            <LinkRows rows={hubs.map((hub) => ({ href: tagHref(hub.tagSlug), label: hub.title }))} />
          </Section>
        ) : null}

        <Section title="어떻게 참여하나요">
          <ol className="m-0 flex list-none flex-col gap-3 p-0">
            <li>
              <strong>읽기</strong> — 로그인하지 않아도 모든 글과 댓글을 읽을 수 있어요.
            </li>
            <li>
              <strong>한마디 남기기</strong> — 글 아래 칸에 바로 댓글을 남길 수 있어요. 로그인하지 않아도 이름과 숫자
              비밀번호 {GUEST_PASSWORD_LENGTH}자리면 됩니다.
            </li>
            <li>
              <strong>회원으로 함께하기</strong> — 카카오로 로그인하면 글을 쓸 수 있고, 내 글과 댓글에 답이 달리면
              알림으로 알려드려요.
            </li>
          </ol>
          <p>
            함께 지키는 약속은{' '}
            <TextLink href="/rules">
              커뮤니티 규칙
            </TextLink>
            에, 처음 오신 분들이 많이 묻는 것은{' '}
            <TextLink href="/faq">
              자주 묻는 질문
            </TextLink>
            에 적어 두었어요.
          </p>
        </Section>

        <Section title="매거진">
          <p>질문 하나에 차근차근 답하는 글을 {SITE.name} 편집팀이 씁니다.</p>
          <LinkRows
            rows={[
              ...magazines.map((article) => ({ href: `/magazine/${article.slug}`, label: article.title })),
              { href: '/magazine', label: '매거진 전체 보기' },
            ]}
          />
        </Section>
      </main>
    </PageShell>
  )
}
