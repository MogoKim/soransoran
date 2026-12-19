/**
 * 허브 — 태그 페이지에 얹는 질문 제목과 두 문장 설명.
 *
 * 허브는 태그에서 따라온다. 여기 적힌 태그만 허브 제목·설명을 가지며, 글 소속은 PostTag 가 정한다.
 * 🔴 커뮤니티 화면이라 나이(30대·40대·35세 이상 …)를 쓰지 않는다. 나이는 매거진 글 안에서만.
 * 🔴 설명은 사실만 — 「N명」「전문가」 같은 말은 쓰지 않는다. 글 수는 화면이 DB 에서 센다.
 * 🔴 magazineSlug 는 대표 매거진 하나(공개 글이 아니면 화면이 그리지 않는다). 없으면 null.
 */
export type Hub = {
  tagSlug: string
  /** 사람이 검색창에 치는 문장 */
  title: string
  /** 두 문장 · 120자 안 */
  description: string
  magazineSlug: string | null
}

export const HUBS: readonly Hub[] = [
  { tagSlug: 'parenting', title: '아이 키우다 지칠 때 다들 어떻게 버티세요?', description: '아이 때문에 울컥하고 지치는 날의 이야기들이에요. 같은 처지의 엄마들이 어떻게 넘겼는지 읽고, 내 이야기도 남겨 보세요.', magazineSlug: null },
  { tagSlug: 'relationships', title: '친구가 점점 줄어드는데 저만 그런가요?', description: '연락이 뜸해진 친구, 어색해진 모임, 새로 사람 사귀기의 이야기예요. 비슷한 마음을 가진 사람들의 경험이 모여 있어요.', magazineSlug: 'fewer-friends-50s' },
  { tagSlug: 'husband', title: '남편이랑 대화가 안 될 때 어떻게 하세요?', description: '말이 안 통하는 날, 서운한 날, 그래도 같이 사는 이야기예요. 부부 사이의 크고 작은 고민을 서로 묻고 답해요.', magazineSlug: 'husband-doesnt-understand' },
  { tagSlug: 'health', title: '여기저기 아픈데 병원은 어디부터 가야 하나요?', description: '피로, 통증, 검사 결과처럼 몸이 보내는 신호에 대한 이야기예요. 어디서 어떻게 확인했는지 경험을 나눠요.', magazineSlug: 'seasonal-change-fatigue' },
  { tagSlug: 'housekeeping', title: '살림 잘하는 집은 청소·정리를 어떻게 하나요?', description: '청소, 정리, 세탁, 집안 살림의 요령과 푸념이 함께 있어요. 오늘 해낸 작은 살림 이야기부터 남겨 보세요.', magazineSlug: null },
  { tagSlug: 'menopause', title: '갱년기 증상은 어떻게 시작되고 어떻게 지나가나요?', description: '열감, 불면, 기분 변화처럼 갱년기에 겪는 몸과 마음의 이야기예요. 먼저 지나간 사람들의 경험이 모여 있어요.', magazineSlug: 'when-does-menopause-start' },
  { tagSlug: 'hobby', title: '새로 시작할 만한 취미 뭐가 있을까요?', description: '배우기 시작한 것, 다시 꺼낸 것, 혼자 즐기는 것들의 이야기예요. 취미를 고르고 이어 가는 경험을 나눠요.', magazineSlug: null },
  { tagSlug: 'cooking', title: '매일 저녁 반찬 다들 뭐 해 드세요?', description: '오늘 저녁 메뉴 고민부터 손맛 비결까지 요리 이야기예요. 간단한 한 끼 아이디어를 서로 주고받아요.', magazineSlug: null },
  { tagSlug: 'work', title: '회사 그만두고 싶을 때 어떻게 버티세요?', description: '직장에서의 사람, 일, 그만둘지 말지의 고민이 모여 있어요. 같은 자리에 있는 사람들의 솔직한 이야기를 읽어 보세요.', magazineSlug: null },
  { tagSlug: 'fashion', title: '옷 어떻게 입어야 단정하고 편할까요?', description: '매일 입는 옷, 신발, 가방 고르기의 이야기예요. 편하면서 괜찮아 보이는 차림을 서로 추천해요.', magazineSlug: null },
  { tagSlug: 'money', title: '재테크 지금 시작해도 늦지 않을까요?', description: '저축, 투자, 연금, 집값처럼 돈에 대한 이야기예요. 큰돈이 아니어도 각자의 방법과 고민을 나눠요.', magazineSlug: 'pension-early-vs-normal' },
  { tagSlug: 'in-laws', title: '시댁 스트레스 다들 어디까지 참으세요?', description: '명절, 전화, 말 한마디로 쌓이는 시댁 이야기예요. 어디까지 맞추고 어디서 선을 긋는지 경험을 나눠요.', magazineSlug: null },
  { tagSlug: 'exercise', title: '운동 뭐부터 시작하면 좋을까요?', description: '걷기, 홈트, 헬스장처럼 운동을 시작하고 이어 가는 이야기예요. 작심삼일을 넘긴 사람들의 방법이 있어요.', magazineSlug: 'walking-minutes-50s' },
  { tagSlug: 'travel', title: '여자끼리 여행 다들 어디로 다녀오셨어요?', description: '근교 나들이부터 해외까지 다녀온 곳과 계획 중인 곳의 이야기예요. 가 본 사람의 팁을 묻고 답해요.', magazineSlug: null },
  { tagSlug: 'parents', title: '부모님 건강·돌봄 형제끼리 어떻게 나누나요?', description: '부모님의 건강, 병원, 돌봄과 형제 사이의 이야기예요. 비슷한 상황을 지나는 사람들의 경험이 있어요.', magazineSlug: null },
  { tagSlug: 'teen-mom', title: '중고등 아이 공부 엄마는 어디까지 관여하나요?', description: '사춘기 아이의 공부, 학원, 말다툼의 이야기예요. 중고등 엄마들이 어떻게 거리를 두는지 읽어 보세요.', magazineSlug: null },
  { tagSlug: 'hair', title: '새치 염색·머리 스타일 어떻게 하세요?', description: '새치, 염색 주기, 머릿결, 스타일 고민의 이야기예요. 미용실에서 뭐라고 말해야 할지도 서로 알려 줘요.', magazineSlug: 'gray-hair-leave-as-is' },
  { tagSlug: 'diet', title: '예전처럼 안 빠지는 살 어떻게 빼세요?', description: '식단, 간식, 몸무게 정체기의 솔직한 이야기예요. 무리하지 않고 이어 가는 각자의 방법을 나눠요.', magazineSlug: 'belly-fat-menopause' },
  { tagSlug: 'procedure-review', title: '피부과 시술 해 보신 분들 후기 어떠세요?', description: '레이저, 보톡스, 필러 같은 시술을 받아 본 사람들의 이야기예요. 효과와 아쉬움을 있는 그대로 적어요.', magazineSlug: null },
  { tagSlug: 'skin', title: '피부가 갑자기 건조하고 처질 때 어떻게 관리하세요?', description: '건조, 탄력, 트러블처럼 달라진 피부의 이야기예요. 매일 하는 관리와 바꿔 본 제품을 서로 묻고 답해요.', magazineSlug: 'dry-skin-menopause' },
  { tagSlug: 'college-entrance', title: '고3 엄마는 입시를 어떻게 준비하나요?', description: '수시, 정시, 재수 고민과 고3 집안 분위기의 이야기예요. 먼저 치른 엄마들의 경험이 모여 있어요.', magazineSlug: null },
  { tagSlug: 'solo', title: '혼자 보내는 시간 다들 어떻게 채우세요?', description: '혼자 사는 날, 혼자 남는 시간의 이야기예요. 외로움도 자유도 있는 그대로 적고 서로 읽어요.', magazineSlug: 'alone-pastime' },
  { tagSlug: 'home-buying', title: '내 집 마련 지금 해도 될까요?', description: '전세, 매매, 대출, 이사 고민의 이야기예요. 집을 사거나 알아보는 사람들이 경험을 나눠요.', magazineSlug: null },
  { tagSlug: 'job-return', title: '경력 단절 뒤 재취업 어디서부터 시작하나요?', description: '다시 일을 시작하려는 사람들의 자격증, 면접, 첫 출근 이야기예요. 같은 길을 먼저 간 경험이 있어요.', magazineSlug: 'rehire-where-to-start' },
  { tagSlug: 'elementary-mom', title: '초등 엄마는 학원·숙제를 어디까지 챙기나요?', description: '초등 아이의 학교, 학원, 친구, 숙제의 이야기예요. 하루하루 챙기는 일의 요령과 푸념을 나눠요.', magazineSlug: null },
  { tagSlug: 'cosmetics', title: '화장품 다들 뭐 쓰세요?', description: '기초부터 색조까지 써 보고 좋았던 것과 실망한 것의 이야기예요. 내 피부에 맞는 걸 찾는 경험을 나눠요.', magazineSlug: null },
  { tagSlug: 'checkup', title: '건강검진 어떤 항목을 꼭 받아야 하나요?', description: '국가검진, 추가 검사, 결과지 읽기의 이야기예요. 검진 전후로 궁금한 것을 서로 묻고 답해요.', magazineSlug: 'national-checkup-eligibility' },
  { tagSlug: 'hair-loss', title: '여자 탈모 병원에 가야 할까요?', description: '머리숱이 줄고 빠질 때의 걱정과 해 본 것들의 이야기예요. 병원, 샴푸, 영양제 경험을 있는 그대로 나눠요.', magazineSlug: 'hair-loss-menopause' },
]

const BY_TAG = new Map(HUBS.map((hub) => [hub.tagSlug, hub]))

/** 태그 하나의 허브 — 허브가 아닌 태그면 null */
export function hubOf(tagSlug: string): Hub | null {
  return BY_TAG.get(tagSlug) ?? null
}

/**
 * 커뮤니티 화면(태그 페이지 · 글 상세)에 그리는 대표 매거진 링크 글자.
 * 🔴 매거진 제목은 나이를 말할 수 있다(그 글 안에서만 허용 · 12-19 창업자) — 제목에 나이가 있으면 제목 대신 중립 글자를 그린다.
 *    hubs.ts 의 연결(magazineSlug)은 그대로 두고 글자만 바꾼다. 매거진 쪽 화면은 이 함수를 쓰지 않는다.
 */
const AGE_IN_TITLE = /\d{2}\s*대|\d{2}\s*세|나이/
export const MAGAZINE_LINK_NEUTRAL_LABEL = '매거진에서 자세히 읽기'
export function magazineLinkLabel(title: string): string {
  return AGE_IN_TITLE.test(title) ? MAGAZINE_LINK_NEUTRAL_LABEL : title
}

/** 글에 붙은 태그 중 첫 번째 허브 — 붙인 순서가 그 글에서 중요한 순서라 앞에서부터 본다 */
export function hubOfTags(tagSlugs: readonly string[]): Hub | null {
  for (const slug of tagSlugs) {
    const hub = hubOf(slug)
    if (hub) return hub
  }
  return null
}
