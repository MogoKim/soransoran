import Image from 'next/image'
import { ListRow } from '@/components/ui/list'
import { MetaLine } from '@/components/ui/meta-line'
import { MAGAZINE_CLUSTER_LABELS, type MagazineArticle } from '@/content/magazine/types'
import { BRAND_NAME } from '@/lib/brand-name'
import { formatMagazinePublishedDate } from '@/lib/magazine-date'

/**
 * 매거진 한 줄 — /magazine 목록과 홈 「읽어볼 이야기」가 같이 쓴다.
 *
 * @param brief 홈처럼 지나가는 자리 — 소개 글과 글쓴이를 뺀다.
 *
 * 🔴 그림이 없는 글은 그림 칸 자체를 두지 않는다. 빈 상자를 세우면 「이미지를 못 불러왔다」로 읽힌다.
 */
export default function MagazineCard({ article, brief = false }: { article: MagazineArticle; brief?: boolean }) {
  const image = article.heroImage

  return (
    <ListRow
      href={`/magazine/${article.slug}`}
      title={article.title}
      excerpt={brief ? undefined : article.description}
      meta={
        <MetaLine
          items={[
            MAGAZINE_CLUSTER_LABELS[article.cluster],
            brief ? null : `${BRAND_NAME} 편집팀`,
            formatMagazinePublishedDate(article.publishedAt),
          ]}
        />
      }
      thumb={
        image ? (
          <Image src={image.src} alt={image.alt} fill sizes="(max-width: 640px) 112px, 160px" className="object-cover" />
        ) : undefined
      }
    />
  )
}
