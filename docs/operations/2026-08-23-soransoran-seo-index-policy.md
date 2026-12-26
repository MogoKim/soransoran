# 소란소란 SEO 색인 정책

> 작성일: 2026-08-23 · 기준 커밋: `3cbd842`
> 성격: **판단 기준 문서**. 실행 절차서가 아니다.
> 색인 표면(`robots.ts` · sitemap(`src/lib/sitemap-files.ts`) · `canonical` · `robots` metadata · 구조화 데이터 ·
> `SORAN_ALLOW_INDEXING`)을 바꾸기 전에 이 문서를 먼저 읽는다.
> 2026-12-04 코드와 맞춤(#937): 목록 1쪽 색인 · 글 상세 구조화 데이터. (S4) RSS · llms.txt · IndexNow. 2026-12-18: sitemap 파일 1개면 urlset 직접.

---

## 0. 한 줄 판정

> 소란소란의 색인 표면은 **공개된 커뮤니티 글**(회원 · Persona · 운영자 글)과 매거진이다.
> Micro Seed · 가입 인사 · 기능 화면 · 운영 화면 · 발행 경로가 없는 빈 면은 색인 대상이 아니다.
> 판정 함수는 `src/lib/post-visibility.ts` 의 `SEARCH_INDEXABLE_WHERE`(기본 3축 + 자동 글은 글+공개 댓글 ≥500 자격 · `Post.searchEligibleAt`) 하나다(2026-12-23 검색 절벽 B-중).
> 기본 3축(`SEARCH_BASE_WHERE`)은 허브 8편 셈 · 상세 본문 노출(description · OG · canonical) · 발행 정합이 읽는다.

우나어의 네이버 색인 붕괴(4,600 → 0)는 기술 실수가 아니라
**"이 사이트가 무엇인가"를 검색엔진이 판단하지 못한 것**이었다.
소란소란이 지킬 자산은 **이 사이트가 무엇인지 분명한 것**이다 — 35+ 여성의 지금 이야기가 사는 커뮤니티다.

---

## 1. 전략 원칙 10개

앞으로의 모든 색인 판단은 이 10개를 기준으로 한다.

**원칙 1 — 색인 표면은 "공개된 커뮤니티 글"과 매거진이다.**
공개 대상은 홈 · 커뮤니티 글(회원 · Persona · 운영자 글) · 매거진이다. Micro Seed 와 가입 인사(영구 noindex)는 뺀다.
기능 화면(`/write` · `/login`)과 운영 화면(`/admin/*`)은 영원히 색인 대상이 아니다.

**원칙 2 — 무엇이 대표 문서인지 검색엔진이 헷갈리지 않게 한다.**
우나어 실패의 핵심 가설은 "사이트 안에서 무엇이 공식/원본/대표 문서이고
무엇이 외부 반응 기반 글인지 네이버가 구분하지 못했다"였다.
소란소란의 커뮤니티 글은 원문을 복제하지 않고 새로 쓴 글이며, 글마다 주소 하나 · canonical 하나다.
**원문 복제 · 같은 글의 주소 둘 · 정본 없는 재발행을 만들지 않는다.**

**원칙 3 — 빈 페이지는 sitemap에 넣지 않는다.**
"준비 중입니다"만 있는 URL을 제출하는 것은 크롤 예산을 버리고 품질 평가를 낮춘다.
콘텐츠가 생기면 그때 넣는다.

**원칙 4 — canonical은 자기 자신을 가리킨다. 상속에 기대지 않는다.**
`src/app/layout.tsx`의 `alternates: { canonical: '/' }`는 **전역 상속**된다.
개별 지정이 없는 페이지는 자기 자신이 아니라 홈을 정본으로 신고한다.
색인 대상 페이지는 반드시 자기 경로를 명시한다.

**원칙 5 — 색인하지 않을 페이지는 canonical이 아니라 noindex로 막는다.**
canonical은 "정본이 어디냐"이고 noindex는 "색인하지 마라"다.
기능 페이지에 canonical을 붙이면 오히려 색인 요청 신호가 된다.

**원칙 6 — 네이버를 기본값으로 삼고, 구글 전용 예외를 만들지 않는다.**
우나어는 `googleBot` 전용 noindex(E0 정책)를 운영하다 정책이 복잡해졌다.
`src/app/robots.ts` 주석에 "우나어의 robots를 복사하지 않았다"는 판단이 이미 기록돼 있다.

**원칙 7 — 수집 요청으로 문제를 풀지 않는다.**
우나어가 실측으로 폐기한 오해다: "수집 요청을 많이 하면 회복된다."
수집 성공은 색인·노출을 보장하지 않는다.
색인이 안 되면 재제출이 아니라 **원인을 찾는다**.

**원칙 8 — 삭제·차단된 콘텐츠는 즉시 색인 표면에서 사라진다.**
`status='PUBLISHED'` 필터가 sitemap과 상세 조회 양쪽에 걸려 있어,
soft delete 즉시 sitemap에서 빠지고 상세는 404가 된다.
**이 이중 필터를 풀지 않는다.**

**원칙 9 — UGC의 외부 링크는 신뢰를 넘기지 않는다.**
본문은 평문 렌더이고 `content-guard`가 링크 도배를 막는다.
**자동 링크화를 도입하는 날 `rel="ugc nofollow"`가 동시에 필요하다.**

**원칙 10 — 색인 정책 변경은 실측 후에만 한다.**
추측으로 건드리지 않는다. 변경 전후를 운영 HTML로 대조한다.
`robots.ts`는 요청마다 낸다(2026-12-18 · sitemap 파일 수를 읽는다). env 는 배포에 묶여 있어 바꾸면 재배포가 필요하다.

---

## 2. route별 색인 정책

| route | robots | canonical | sitemap | robots.txt | 이유 |
|---|---|---|---|---|---|
| `/` | index | `/` | ✅ | — | 브랜드 대표 문서 |
| `/community/[boardSlug]` (글 쓰는 게시판 목록) | **1쪽만 index** · 그 밖 noindex, follow | 지금 보는 쪽 | ✅ 1쪽 | — | 1쪽 = 최신순 · 태그 거르기 없음 · 1쪽. 2쪽부터 · `?tag=` 는 noindex, follow(`src/lib/list-index.ts`). 스위치 꺼짐이면 글 쓰는 새 게시판이 없어 전부 noindex |
| `/community/menopause` · `/community/free` (옛 게시판 목록) | **noindex, follow** (모든 쪽) | 지금 보는 쪽 | ❌ | — | 쓰기가 닫힌 게시판이다 |
| `/community/all` (전체글) | **1쪽만 index** · 그 밖 noindex, follow | 지금 보는 쪽 | ✅ 1쪽 | — | 메뉴에 전체글 칸이 있을 때만 연다(꺼짐 404) |
| `/tag/[slug]` (태그) | 기본 자격 글 **8편 이상**이면 1쪽만 index · 그 밖 noindex, follow | 지금 보는 쪽 | ✅ 1쪽(8편 이상) | — | 8편 = 기본 3축 글(`INDEXABLE_TAG_POST_WHERE` ← `SEARCH_BASE_WHERE`)로 센다(`TAG_PAGE_INDEX_MIN_POSTS` · 2026-12-20 10 → 8 · 허브 28) · 얇은 쪽을 내지 않는다 · 허브는 묶음이 내용이라 글자 자격은 세지 않는다(2026-12-23). 꺼 둔 태그 · 스위치 꺼짐은 404 |
| `/post/[postId]` (새 글) | index(자동 글은 자격 뒤 · 그 전 noindex,follow · 공유 카드·description 유지) | 자기 경로 | ✅ (`SEARCH_INDEXABLE_WHERE`) | — | 피벗 뒤 새 글의 유일한 주소 — 게시판이 주소에 없다 |
| `/community/*/[postId]` (옛 글) | index(자동 글은 자격 뒤 · 그 전 noindex,follow · 공유 카드·description 유지) | 자기 경로 | ✅ (`SEARCH_INDEXABLE_WHERE`) | — | 옛 갱년기톡 · 자유게시판 글 — 주소 · canonical 그대로 · 이동 0 |
| `/terms` · `/privacy` · `/about` | index | 자기 경로 | ❌ | — | 신뢰 신호. sitemap 필수는 아님 · `/about`(소개 · Organization JSON-LD · 2026-12-23)은 네이버 실험 창(~1-5) 동안 sitemap 변경 0 이라 그 뒤 판단 |
| `/magazine` | index | **자기 경로** (쪽·분류 포함) | ✅ 목록 + 공개 글 전부 | — | 발행 완료 · 공개 34건 (2026-09-21 코드 대조) |
| `/best` | **noindex, follow** | `/best` 유지 | ❌ | — | 모아보기 로직 없음 (원칙 3) |
| `/write` | **noindex, nofollow** | 상속(무시됨) | ❌ | — | 로그인 필수 기능 화면 |
| `/login` | **noindex, nofollow** | 상속(무시됨) | ❌ | — | 기능 화면 |
| `/admin/reports` | **noindex, nofollow** | 상속(무시됨) | ❌ | ✅ `/admin/` | 운영 화면. 이중 차단 |
| `/api/*` | — | — | ❌ | ✅ `/api/` | — |

**`follow` 차이의 근거**
`/best`는 상단 메뉴에서 도달하는 정식 면이라 크롤러가 다른 게시판으로
이동할 수 있게 `follow: true`. `/write` · `/login`은 로그인 흐름뿐이라 `follow: false`.
(`/magazine` 도 발행 전에는 같은 이유로 `follow: true` 였다 — 지금은 index 라 해당하지 않는다)

**noindex 페이지의 canonical**
noindex가 붙으면 canonical 값은 크롤러가 무시한다.
`/best`의 canonical을 유지하는 이유는 모아보기 구현 시 되돌리기 쉽게 두기 위해서다.

**`/magazine` 의 canonical — 목록별 자기 경로 (2026-09-21)**
`/magazine` 은 index 이므로 canonical 이 실제로 읽힌다.
쪽·분류를 나눈 뒤에도 **지금 보고 있는 목록**을 가리킨다.

```
/magazine                            → /magazine
/magazine?page=2                     → /magazine?page=2
/magazine?page=1                     → /magazine            (기본값은 뺀다)
/magazine?cluster=sleep              → /magazine?cluster=sleep
/magazine?cluster=sleep&page=2       → /magazine?cluster=sleep&page=2
/magazine?cluster=all                → /magazine            (기본값은 뺀다)
/magazine?cluster=<모르는 값>        → /magazine            (전체로 정규화)
```

2쪽 이후를 `/magazine` 으로 몰지 않는다 — 그러면 그 화면들이 1쪽의 복제로 처리되어
깊은 글로 가는 내부 링크가 색인에서 끊긴다.
범위를 넘긴 쪽은 빈 200 이 아니라 **404** 다(soft-404 방지).
규칙 정본은 `buildMagazineListHref()` 하나이고 `npm run check:pagination` 이 고정한다.
목록 정책 전체는 [매거진 전략서](./2026-08-23-soransoran-magazine-strategy.md) §6 D7.

**커뮤니티 목록 1쪽 색인 (2026-12-04 · #937)**
목록 화면의 robots 와 sitemap 의 목록 줄은 `src/lib/list-index.ts` 하나를 읽는다 — 둘이 갈리면 sitemap 에 noindex 쪽이 실린다.
Micro Seed 원문 발췌는 목록 카드에서 Micro Seed 글의 미리보기를 그리지 않는 것으로 막는다(`post-visibility` `withListPreview`).
그래서 목록을 noindex 로 둘 이유가 없어졌고, 1쪽만 낸다.

**sitemap — 파일 1개 = urlset 직접 · ≥2 = 목차 + robots 줄 (2026-12-18)**

```
파일 하나에 글 5,000 편까지 · 오래된 글부터 채운다(넘어도 말없이 빠지지 않는다 — F5)
0 번 파일 = 홈 · /magazine · 공개 매거진 글 · 목록 1쪽 줄 + 글

파일 1개   /sitemap.xml         0 번 파일(urlset)을 직접 낸다 — robots.txt · 검색 콘솔이 들고 있는 주소 그대로
           /sitemap/0.xml       301 → https://soransoran.com/sitemap.xml (SITE.url 기준) · 그 밖 번호 404
           robots.txt           Sitemap: /sitemap.xml 한 줄
파일 ≥2    /sitemap.xml         목차(sitemapindex) — /sitemap/<n>.xml 목록
           /sitemap/<n>.xml     파일 하나 · 목차에 없는 번호 · 꼴이 아닌 주소는 404
           robots.txt           Sitemap: /sitemap.xml + 파일마다 한 줄(구글은 robots 의 줄을 직접 읽는다)
```

판단은 `src/lib/sitemap-files.ts` 의 `renderSitemapRoot` 하나다. 12-04~12-18 목차형 동안 구글이 안쪽을 읽지 않아
12-02~12-11 글 약 460편이 발견되지 않았다 — 구글이 따라오지 않는 층에 글 목록을 두지 않는다.

글의 `lastmod` = max(글 쓴 때, 마지막 공개 댓글 때)(`src/lib/post-last-modified.ts`). `updatedAt` 을 쓰지 않는다 —
조회 · 공감에도 움직여 읽기만 한 글이 "바뀐 글" 로 다시 제출된다. 게시판 · 전체글 · 태그 줄의 `lastmod` 는 그 목록의 가장 새 글 때다(태그 줄은 색인 대상 글로 잰다 · 2026-12-20).

**글 상세 구조화 데이터 (2026-12-04 · #937)**
색인 대상 글(`isSearchIndexable`)에만 `DiscussionForumPosting`(제목 · 요약 · 쓴 때 · 수정일 · 닉네임 · 실제 댓글 수 · 위 댓글 10개)과
`BreadcrumbList` 를 그린다(`src/lib/post-structured-data.ts`). 숫자는 실제 값이고 `dateModified` 는 sitemap `lastmod` 와 같은 값이다.
상세 메타는 `og:site_name` · `og:locale` 를 다시 적고, `article:published_time` · `article:modified_time` 은 쓴 때 · 수정일과 같은 값이다.
`npm run check:post-structured-data` 가 필수 칸 · `</script>` 이스케이프를 고정한다.

**RSS · llms.txt · IndexNow (2026-12-04 · S4)**
**IndexNow = 새 글 1회 알림 · 갱신은 sitemap.** IndexNow 는 자동 글이 검색 자격을 얻은 때(`searchEligibleAt`)도 1회 알린다(2026-12-23).
셋 다 새 판정을 만들지 않는다 — 글 범위는 sitemap 과 같은
`src/lib/search-targets.ts` 의 `SEARCH_TARGET_POST_WHERE`(= `SEARCH_INDEXABLE_WHERE` + 커뮤니티 게시판) 하나이고,
색인 스위치도 robots 와 같은 `isIndexingAllowed()`(`SORAN_ALLOW_INDEXING`) 하나다.

```
/rss.xml            색인 대상 글 최신 50편 · title · canonical link · pubDate(publishAt ?? createdAt) ·
                    description = 상세 meta description 과 같은 120자 요약(postMetaDescription) · 본문 전문 0
                    색인 스위치 꺼짐 = 글 0편 빈 채널 · 레이아웃 <link rel="alternate" type="application/rss+xml">
/llms.txt           SITE.description 한 줄 · sitemap 이 싣는 목록 1쪽(게시판 · 모아보기 전체글) · 매거진 · sitemap · RSS 주소(고정 텍스트)
/indexnow-key.txt   env INDEXNOW_KEY 그대로(text/plain) · 키가 없거나 꼴이 틀리면 404
IndexNow            Vercel cron 10분마다 /api/internal/indexnow(CRON_SECRET Bearer — post-exposure-cleanup 과 같다)
                    최근 12분 안에 공개된(publishAt ?? createdAt) 또는 검색 자격을 얻은(searchEligibleAt) 색인 대상 글만 · 최대 1000개 · 상태 저장 없음(같은 주소 많아야 2번)
                    api.indexnow.org · searchadvisor.naver.com 두 곳에 JSON POST · 타임아웃 10초 · 실패는 상태 코드만 로그
                    새 댓글(lastmod) · 수정 시각은 보지 않는다 — Persona 댓글마다 같은 주소를 다시 보내지 않는다(원칙 7 · §5)
                    키 없음 · 색인 스위치 꺼짐 · 0개 → 요청 0
```

`npm run check:seo-s4` 가 위를 가짜 DB · 가짜 fetch 로 고정한다(CI 무조건 step).

---

## 3. UGC 색인 리스크 정책

| 항목 | 정책 |
|---|---|
| 사용자 글 색인 기준 | `status='PUBLISHED'` 전량 색인. **길이로 거르지 않는다** |
| 삭제 글 | soft delete 즉시 sitemap 제외 + 상세 404 |
| 삭제 댓글 | 상세에서 미노출 + 댓글 수에도 미집계 |
| 신고 글 | 자동 숨김 없음(운영자 판단). 현재 규모에선 수동으로 충분 |
| 차단 사용자 글 | 뷰어별 개인 설정이므로 **sitemap에 반영하지 않는다**(의도된 설계). 화면에서만 필터 |
| 외부 링크 `rel` | 현재 평문 렌더라 불필요. **링크화 도입 시 `rel="ugc nofollow"` 동시 필수** |
| 빈 면 | 커뮤니티 게시판은 글 0이어도 index(곧 채워짐). **`/best` 는 noindex** — 모아보기 로직이 없어 구조적으로 비어 있다. (`/magazine` 도 발행 전에는 같은 이유였다. **2026-09-21 현재 공개 34건이라 index 다.** 공개 글이 0건으로 돌아가면 다시 건다) |
| 저품질·짧은 글 | 기술적으로 거르지 않는다. `content-guard`가 **입구에서** 방어(최소 길이·링크 도배·금칙어) |

**핵심 구분**: "아직 글이 없는 게시판"(곧 채워짐)과 "구조적으로 빈 면"(발행 경로 자체가 없음)은 다르다.
전자는 index, 후자는 noindex다.

---

## 4. 우나어에서 반복하면 안 되는 실패 패턴

| # | 패턴 | 우나어 결과 |
|---|---|---|
| F1 | 외부글 수집·재발행 | 원본성 신호 붕괴. "제목만 바꿔도 해결 안 됨"이 실측으로 확인 |
| F2 | 대표 문서 불분명 | 홈조차 "수집 완료·미색인". 색인 4,600 → **0** |
| F3 | duplicate title/canonical | 24건 잔존. 정리에만 여러 PR |
| F4 | soft 404 | 사후 수습 PR 필요 |
| F5 | sitemap cap 초과 누락 | `take: 5000`에 걸려 274건 누락 |
| F6 | 구글 전용 noindex(E0) | 정책 분기 복잡화. 관찰 WAIT 장기화 |
| F7 | 수집 요청 반복 의존 | 효과 없음이 실측으로 확인 |
| F8 | 광고·트래킹이 본문 흐름 절단 | 읽기 흐름 파괴 |

**F1 · F2가 결정적이다.** 나머지는 기술적으로 수습 가능하지만, 이 둘은 사이트 정체성의 문제다.

---

## 4.5 예약 공개 글의 색인 원칙 (7-A)

매거진이 `publishAt` 기반 예약 공개로 바뀐다.
**운영 정본은 [매거진 성장 운영 전략서](./2026-08-23-soransoran-magazine-seo-production-strategy.md) §6** 이고,
여기서는 색인 표면에 걸리는 부분만 정한다.

| 상태 | sitemap | 상세 URL | 목록·관련글·시리즈 UI |
|---|---|---|---|
| 공개됨 (`publishAt <= now` · QA PASS · LOW/MEDIUM) | **포함** | 200 | 노출 |
| **미래 `publishAt`** | **제외** | **404** | 숨김 |
| `BLOCKED` · `HIGH` 미승인 | **제외** | **404** | 숨김 |
| QA FAIL · hero REQUIRED 누락 | **제외** | **404** | 숨김 |

**왜 미래 글이 404 여야 하는가**
sitemap 에서 뺐는데 상세가 200 이면 크롤러가 링크를 타고 들어와 **미완성 글을 색인**한다.
반대로 sitemap 에 넣고 상세가 404 면 크롤 예산을 버리고 신뢰를 깎는다.
**다섯 표면(sitemap · 상세 · 목록 · 관련글 · 시리즈 UI)이 항상 같은 판정을 써야 한다.**

⚠️ 한 곳이라도 빠지면 사고다. 구현 시 다섯 곳을 **같은 함수 하나**로 판정한다.

---

## 5. Search Console / Naver 제출 게이트

### 보류 기준 (해제 전까지 제출 금지)

> 아래 **해제 조건 4개를 전부** 충족하기 전에는 제출하지 않는다.

**이유**
- 이 상태로 제출하면 첫 크롤에서 "콘텐츠 거의 없는 사이트"로 평가가 굳는다.
- 우나어 실측 교훈: 수집 성공이 색인·노출을 보장하지 않는다(원칙 7).
- 첫인상을 되돌리는 비용이 늦게 시작하는 비용보다 크다.

### 해제 조건 — 4개 AND (하나라도 미달이면 제출 금지)

| # | 조건 | 왜 필요한가 |
|---|---|---|
| **A** | sitemap의 글 상세 URL **20건 이상** | 크롤러가 볼 것이 있어야 한다 |
| **B** | **공개 커뮤니티 글 10건 이상** (Micro Seed · 가입 인사 제외 — 원칙 1) | 커뮤니티가 목적지다 |
| **C** | **최근 14일 내 커뮤니티 글 3건 이상** | 살아있는 사이트라는 증거 |
| **D** | `robots` · `canonical` · `sitemap` · `vercel.app` 감사 **PASS** (§7) | 노출면이 깨진 채로 제출하지 않는다 |

**A와 B를 분리하는 이유**: 매거진은 편집팀 글이라 A만으로도 20건을 넘길 수 있다.
매거진 20건 + 회원 글 3건 상태로 제출하면 "편집팀 블로그"로 인식된다.
매거진은 커뮤니티로 보내는 **통로**이고(매거진 전략 원칙 9), 통로만 색인되고
목적지가 비어 있으면 유입이 그대로 이탈한다. North Star 는 주간 재방문 참여 유저다.

**C가 필요한 이유**: 누적 10건이어도 전부 3개월 전 글이면 크롤러에게는 방치된 사이트다.

### 해제 시 순서

1. **Naver Search Advisor 먼저** (유입 비중 근거)
2. Google Search Console
3. 제출 후 **2주간 색인 수 관찰**

### 제출 후 금지 사항

- **재제출 남발 금지.** 색인이 늦다고 수집 요청을 반복하지 않는다.
- **색인 0이면 재제출이 아니라 원인 조사**(원칙 7). 우나어가 실측으로 폐기한 오해가
  "수집 요청을 많이 하면 회복된다"였다. 4,600건이 0이 된 원인은 지금도 미확정이다.
- 2주 관찰 기간에는 `sitemap`·`robots`·`canonical` 을 **건드리지 않는다.**
  변수를 바꾸면 원인 분리가 불가능해진다.

### 5-4. 한 번 색인된 글은 빼지 않는다 (2026-12-25 창업자 결정 · 234편 승계)

- 검색 자격(`searchEligibleAt`)이 한 번 찍힌 글은 뒤에 규칙이 바뀌어도 sitemap · `index` 에서 **빼지 않는다**.
  색인됐던 주소가 사라지면 검색 엔진이 사이트 전체를 다시 의심한다(원칙 7 · 우나어 4,600건 0 사고).
- **초기 상태 = 「본문 ≥500자」 ∪ 「구글 노출 이력이 있는 글」**. 새 자격 규칙을 들일 때는 이 합집합을 먼저 적재한 뒤 규칙을 켠다 —
  2026-12-25 밤 234편이 그렇게 승계됐다(sitemap 글 ≥895 유지).
- 규칙을 새로 넣는 설계는 「지금 데이터에 적용하면 몇 편이 어떻게 바뀌나」 숫자 한 줄을 설계 §에 적는다(2026-12-25 딥다이브 C ③).

---

## 6. 되돌리기 조건

| 상황 | 조치 |
|---|---|
| ~~매거진 발행 경로 구현~~ | ✅ **완료 (과거 조치)** — `robots` 제거 + sitemap 재포함이 이미 반영돼 있다. 되돌릴 조건은 "공개 글 0건" 하나뿐이고 지금은 34건이다 |
| 베스트 모아보기 구현 | `src/app/best/page.tsx` 동일 |
| UGC 자동 링크화 도입 | 같은 PR에서 `rel="ugc nofollow"` 적용 (원칙 9) |
| 게시판 추가 | `board-registry`에 등록하면 sitemap·메뉴가 함께 따라온다 |

**되돌릴 때도 원칙 3을 지킨다** — 발행 경로가 생겨도 **실제 콘텐츠가 있을 때** 넣는다.

---

## 7. 변경 시 PASS 기준

색인 표면을 건드린 뒤 배포하면 아래를 실측한다.

```
1. /                    robots meta 없음 (홈 index 유지 — 가장 중요)
                        canonical = https://soransoran.com
2. /community/<글 쓰는 게시판> · /community/all
                        1쪽 robots meta 없음 · 2쪽 · ?tag= 는 noindex, follow · canonical 지금 보는 쪽
   /community/menopause · /community/free   noindex, follow
   /tag/<slug>          색인 대상 글 8편 이상이면 1쪽만 index · 아니면 noindex, follow
3. /post/[id]           robots meta 없음 · canonical 자기 경로 (새 글)
   /community/*/[id]    robots meta 없음 · canonical 자기 경로 (옛 글 — 넘김 0)
4. /magazine            robots meta 없음 · canonical 자기 경로(쪽·분류 포함) · HTTP 200
                        범위 초과 쪽은 404 (빈 200 아님)
   /best                noindex, follow · canonical 유지 · HTTP 200
5. /write · /login      noindex, nofollow · HTTP 200
6. /robots.txt          Allow: / · Disallow: /api/ · /admin/ · 전체 Disallow: / 0건
7. /sitemap.xml         파일 1개면 urlset 직접(홈 + /magazine 목록 + 공개 매거진 글 + 목록 1쪽 줄 + 공개 커뮤니티 글)
                        · /sitemap/0.xml 은 301 → /sitemap.xml · 파일 ≥2 면 목차 + robots.txt 에 파일마다 Sitemap 줄
                        /best · /write · /login · /admin/reports · 옛 게시판 목록 0건
8. 전 route             vercel.app 0건
```

**4·5번의 HTTP 200 유지가 중요하다** — 사용자는 정상 이용하고 크롤러만 제외하는 것이 목적이다.

---

## 8. 알려진 이슈

### I1 — 게시판 slug를 검증하지 않는다 (2026-08-23 발견 · 미수정)

글 상세는 `postId`만으로 조회하고 `boardSlug`가 그 글의 게시판인지 확인하지 않는다.

```
/community/menopause/{갱년기톡 글 id}   200   canonical = /community/menopause/{id}
/community/free/{같은 갱년기톡 글 id}    200   canonical = /community/free/{id}   ← 잘못된 자기참조
```

**왜 문제인가** — 같은 글이 게시판 수만큼의 URL을 갖고, 각 URL이 **자기 자신을 canonical로 신고**한다.
색인되면 duplicate content가 된다. 우나어 실패 패턴 F3와 같은 계열이다.

**현재 완화 요인**
- sitemap에는 올바른 경로만 들어간다(잘못된 URL은 제출되지 않음)
- 내부 링크가 전부 올바른 경로를 쓴다
- 게시판이 2개라 변형 URL이 글당 1개뿐

**권장 조치** — 상세 페이지에서 `post.boardType`과 `boardSlug`가 일치하지 않으면 `notFound()`.

⚠️ 이 문서는 판단 기준 문서다. 조치는 별도 배치에서 한다.

---

## 9. 관련 문서

| 문서 | 위치 | 내용 |
|---|---|---|
| 세션 핸드오프 | `docs/operations/2026-08-22-soransoran-public-launch-handoff.md` | 현재 상태 스냅샷 |
| 우나어 네이버 색인 붕괴 | 우나어 repo `docs/operations/2026-08-20-naver-survival-representative-index-strategy.md` | 실패 원인 · 폐기된 오해 (읽기 전용) |

⚠️ 이 문서는 **판단 기준**이다. 실측 수치는 핸드오프 문서에 둔다.
