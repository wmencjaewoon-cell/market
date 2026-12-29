import type { AsAnalysisResult } from './asAnalysis.ts';

export type AsResource = { title: string; url: string; image?: string; specifications?: string; price?: number; merchant?: string; detail?: boolean };
export type AsResourceKind = 'images' | 'products';

// Only the public item names from the final, policy-filtered report are searchable.
export function resourceItems(result: AsAnalysisResult, kind: AsResourceKind): string[] {
  if (result.recommended_action !== 'self_repair' || result.diy_possible !== true ||
    result.risk_level !== 'low' || result.safety_uncertain !== false || result.hazards?.length !== 0 ||
    !['ai', 'guide'].includes(result.procedure_source)) return [];
  const items = [...(result.parts ?? []), ...(result.materials ?? []), ...(result.tools ?? [])]
    .map(name => name.replace(/^(?:공구|부품|자재|재료|소모재)\s*[:：·]\s*/, ''));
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

  // Only use a short, public step heading. Do not forward instructions or user text.
  const heading = step.split(/[:：\n]/, 1)[0].trim()
    .replace(/^(?:step\s*)?\d+[.)]\s*/i, '').replace(/\s+/g, ' ');
  if (!heading || heading.length > 45 || !/^[가-힣a-z0-9 ·()+×/,-]+$/i.test(heading)
    || /\d{3}[- ]?\d{3,4}[- ]?\d{4}|\d+동\s*\d+호/.test(heading)) return '';
  return heading.includes(area) ? heading : area + ' ' + heading;
}

function compact(value: string) {
  return value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

// Require both the repair subject and the step context in the search metadata.
export function matchesStepPhoto(area: string, query: string, title: unknown, description: unknown) {
  if (typeof title !== 'string' || !title.trim()) return false;
  const subject = compact(area);
  const heading = query.replace(area, '').trim();
  const words = heading.split(/\s+/).map(word => compact(word).replace(/하기$|기$/, match =>
    compact(word).length - match.length >= 2 ? '' : match)).filter(word => word.length >= 2 && !subject.includes(word));
  const metadata = compact(title + ' ' + (typeof description === 'string' ? description : ''));
  return !!subject && compact(title).includes(subject) && words.length > 0 && words.every(word => metadata.includes(word));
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
export function parseResources(kind: AsResourceKind, response: unknown, step?: { area: string; query: string }): AsResource[] {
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
      if (step && !matchesStepPhoto(step.area, step.query, hit.title, hit.description)) continue;
      const image = publicUrl(hit.thumbnail_url) ?? publicUrl(hit.image_url);
      if (image) add(publicUrl(hit.source_url) ?? publicUrl(hit.image_url), hit.title || hit.source_domain || '이미지 출처', image);
    } else if (hit.link_type === 'product_page' && hit.link_status === 'verified') {
      const url = publicUrl(hit.product_url);
      if (!url || typeof hit.title !== 'string' || !hit.title.trim()) continue;
      const specs = hit.specifications && typeof hit.specifications === 'object' && !Array.isArray(hit.specifications)
        ? Object.entries(hit.specifications).filter(([, v]) => typeof v === 'string' && v.trim())
          .slice(0, 5).map(([key, value]) => key + ' ' + value).join(' · ').slice(0, 240) : '';
      links.set(url, {
        url, detail: true, title: hit.title.trim().slice(0, 120),
        merchant: typeof hit.merchant === 'string' ? hit.merchant.slice(0, 60) : undefined,
        specifications: specs || undefined,
        price: hit.currency === 'KRW' && Number.isFinite(hit.price) && hit.price > 0 ? hit.price : undefined,
        image: ['merchant_official', 'manufacturer_official', 'matched_search'].includes(hit.image_status)
          ? publicUrl(hit.image_url) : undefined,
      });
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
  return [...links.values()].sort((a, b) => Number(!!b.detail) - Number(!!a.detail)).slice(0, 4);
}
