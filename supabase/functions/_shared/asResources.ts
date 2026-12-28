import type { AsAnalysisResult } from './asAnalysis.ts';

export type AsResource = { title: string; url: string; image?: string };
export type AsResourceKind = 'images' | 'products';

// Only the public item names from the final, policy-filtered report are searchable.
export function resourceItems(result: AsAnalysisResult, kind: AsResourceKind): string[] {
  if (result.recommended_action !== 'self_repair' || result.diy_possible !== true ||
    result.risk_level !== 'low' || result.safety_uncertain !== false || result.hazards?.length !== 0 ||
    !['ai', 'guide'].includes(result.procedure_source)) return [];
  const items = [...(result.parts ?? []), ...(result.tools ?? [])];
  // Store types are for nearby lookup. Online search works without them.
  const names = kind === 'images' ? [result.issue_area, ...items] : items;
  const unique = new Map<string, string>();
  for (const item of names) {
    if (typeof item !== 'string' || item.length > 160 || !/^[가-힣a-z0-9][가-힣a-z0-9 .·&()+×/,-]*$/i.test(item)
      || /\d{3}[- ]?\d{3,4}[- ]?\d{4}/.test(item)) continue;
    const key = item.normalize('NFKC').replace(/\s/g, '').toLowerCase();
    if (!unique.has(key)) unique.set(key, item);
  }
  return [...unique.values()];
}

export function stepPhoto(
  result: AsAnalysisResult,
  step: string,
) {
  const area = result.issue_area;

  if (
    !resourceItems(result, 'images').includes(area) ||
    area.length > 40
  ) return '';

  const title = step.split(/[:：\n]/, 1)[0];

  const verb = title.match(
    /재장착|장착|설치|분리|교체|조립|조정|조이기|조임|고정|연결|청소|세척|부착|규격|정렬/
  )?.[0];

  return verb ? area + ' ' + verb : '';
}

function publicUrl(value: unknown) {
  if (typeof value !== 'string') return;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password && url.hostname.includes('.')
      && !/^[\d.]+$|\.(?:local|localhost|internal)$/i.test(url.hostname)) return url.href;
  } catch { /* Skip unusable sources. */ }
}

// Match Web's thumbnail preference and merchant fallback. Never present a
// removed, inaccessible or unverified detail page as a verified product.
export function parseResources(kind: AsResourceKind, response: unknown): AsResource[] {
  const data = response as { results?: unknown; merchant_search_links?: unknown } | null;
  if (!data) return [];
  const links = new Map<string, AsResource>();
  const add = (url: string | undefined, title: unknown, image?: string) => {
    if (url && !links.has(url) && typeof title === 'string' && title.trim()) {
      links.set(url, { title: title.trim().slice(0, 120), url, image });
    }
  };
  for (const hit of Array.isArray(data.results) ? data.results : []) {
    if (!hit || typeof hit !== 'object') continue;
    if (kind === 'images') {
      const image = publicUrl(hit.thumbnail_url) ?? publicUrl(hit.image_url);
      if (image) add(publicUrl(hit.source_url) ?? publicUrl(hit.image_url), hit.title || hit.source_domain || '이미지 출처', image);
    } else if (hit.link_type === 'product_page' && hit.link_status === 'verified') {
      if (
          typeof hit.title !== 'string' ||
          !hit.title.trim()
        ) continue;

        const price =
          hit.currency === 'KRW' &&
          Number.isFinite(hit.price) &&
          hit.price > 0
            ? ' · 검색가 ' +
              hit.price.toLocaleString('ko-KR') +
              '원'
            : '';

        const photo = [
          'merchant_official',
          'manufacturer_official',
          'matched_search',
        ].includes(hit.image_status)
          ? publicUrl(hit.image_url)
          : undefined;

        add(
          publicUrl(hit.product_url),
          hit.title + price,
          photo,
        );
    } else if (hit.merchant) {
      const search = hit.link_type === 'search_page' || hit.link_type === 'comparison_page';
      add(publicUrl(hit.fallback_search_url) ?? (search ? publicUrl(hit.product_url) ?? publicUrl(hit.source_url) : undefined),
        `${hit.merchant} 상품 검색`);
    }
  }
  if (kind === 'products' && Array.isArray(data.merchant_search_links)) {
    for (const link of data.merchant_search_links) {
      if (link?.merchant) add(publicUrl(link.url), `${link.merchant} 상품 검색`);
    }
  }
  return [...links.values()].slice(0, 4);
}
