import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});

type SearchKind = 'supplies' | 'service';
type SearchPlan = {
  kind: SearchKind;
  query: string;
  items: string[];
};

type NearbyPlace = {
  name: string;
  distance_m: number;
  category: string;
  address: string;
  phone: string | null;
  latitude: number;
  longitude: number;
  features: string[];
  kind: SearchKind;
  // 판매점/수리 업체 후보를 찾은 검색 근거. 실제 재고나 수리 가능 여부는 아님.
  matched_items: string[];
  matched_queries: string[];
  id?: unknown;
  intro?: string | null;
  verified?: boolean;
  accepts_inquiries?: boolean;
  place_url?: string | null;
};

type Candidate = {
  origin: 'internal' | 'external';
  key: string;
  // Private ranking; not a claim about actual stock or repair ability.
  relevance: number;
  place: NearbyPlace;
};

const MAX_RESULTS_PER_KIND = 5;
const MAX_PURCHASE_ITEMS = 6;
const MAX_TERMS_PER_ITEM = 4;
const MAX_SERVICE_TERMS = 4;
const SEARCH_CONCURRENCY = 8;

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function itemKey(value: string): string {
  return value.replace(/\s/g, '').toLowerCase();
}

function compact(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/[^가-힣a-z0-9]/g, '');
}

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))];
}

// AI 검색어는 주소/URL/설명문이 아닌 짧은 업종명이어야 합니다.
// Python 및 _shared/asAnalysis.ts의 검색어 형식 제한과 동일합니다.
function searchTerms(value: unknown, limit = MAX_TERMS_PER_ITEM): string[] {
  if (!Array.isArray(value)) return [];
  const result: string[] = [];
  const seen = new Set<string>();

  for (const item of value) {
    if (typeof item !== 'string') continue;
    const term = item.trim();
    if (
      !/^[가-힣A-Za-z0-9][가-힣A-Za-z0-9 ·&()\-]{0,39}$/.test(term)
      || !/[가-힣A-Za-z]/.test(term)
    ) continue;

    const cleaned = term.replace(/ +/g, ' ');
    const key = compact(cleaned);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(cleaned);
    if (result.length >= limit) break;
  }
  return result;
}

function stringItems(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
      .map(item => item.trim())
      .filter(Boolean)
    : [];
}

// AI를 호출하기 전에 위험 정책으로 종료되거나 AI의 검색어가
// 안전 정책으로 제거된 경우에만 사용할 전문 업체 검색 보완 규칙.
// 물품과 판매점을 연결하는 규칙이 아닙니다.
function hazardServiceTerms(hazards: string[]): string[] {
  const byHazard: Record<string, string[]> = {
    electrical: ['전기공사', '전기수리'],
    electrical_leak: ['전기공사', '전기안전점검'],
    gas: ['가스설비', '가스안전점검'],
    hidden_pipe: ['누수탐지', '배관수리'],
    structural: ['건축구조안전진단', '건축구조기술사'],
    major_leak: ['누수탐지', '배관수리'],
    heating: ['보일러수리', '보일러서비스'],
  };

  return searchTerms(
    hazards.flatMap(hazard => Object.prototype.hasOwnProperty.call(byHazard, hazard)
      ? byHazard[hazard]
      : []),
    MAX_SERVICE_TERMS,
  );
}

function searchPlan(
  result: Record<string, unknown>,
  input: Record<string, unknown> | null = null,
): SearchPlan[] {
  const action = asString(result.recommended_action);
  const searchable =
    action === 'self_repair'
    || action === 'complex'
    || action === 'expert_required';

  // 질문 단계와 긴급 상황에서는 매장 또는 일반 수리 업체를 검색하지 않습니다.
  if (!searchable) return [];

  const plan = new Map<string, SearchPlan>();

  function add(kind: SearchKind, query: string, item?: string) {
    const key = `${kind}:${compact(query)}`;
    const existing = plan.get(key);
    if (existing) {
      if (item && !existing.items.includes(item)) existing.items.push(item);
      return;
    }
    plan.set(key, { kind, query, items: item ? [item] : [] });
  }

  const hazards = stringItems(result.hazards);
  const explicitInputHazards = stringItems(input?.hazards);
  const allHazards = uniqueStrings([...hazards, ...explicitInputHazards]);
  const allowSupplies =
    result.safety_uncertain === false
    && Array.isArray(result.hazards)
    && result.hazards.length === 0
    && allHazards.length === 0
    && input?.safety_answer !== 'unsure'
    && input?.safety_answer !== 'hazard'
    && (action === 'self_repair'
      ? result.risk_level === 'low'
      : result.risk_level === 'low' || result.risk_level === 'medium');

  // 반드시 최종 안전 정책을 통과한 실제 물품 목록과 대조합니다.
  // 전문가 작업용 공구는 구매 검색 대상이 아닙니다.
  if (allowSupplies) {
    const actualItems = action === 'self_repair'
      ? [...stringItems(result.tools), ...stringItems(result.parts), ...stringItems(result.materials)]
      : stringItems(result.likely_parts);
    const allowedItems = new Map(
      actualItems.map(item => [itemKey(item), item]),
    );
    const seenItems = new Set<string>();

    const entries = Array.isArray(result.purchase_search)
      ? result.purchase_search
      : [];

    for (const entry of entries) {
      const data = asObject(entry);
      if (!data) continue;
      const key = itemKey(asString(data.item));
      const actualItem = allowedItems.get(key);
      if (!actualItem || seenItems.has(key)) continue;

      const terms = searchTerms(data.store_types);
      if (!terms.length) continue;
      seenItems.add(key);
      for (const term of terms) add('supplies', term, actualItem);
      if (seenItems.size >= MAX_PURCHASE_ITEMS) break;
    }
  }

  // 일반적인 완료 결과는 AI가 직접 고른 업체 종류를 사용합니다.
  // 실제 위험 분류가 있으면 해당 위험 분야의 전문 업체로 한정합니다.
  const hazardTerms = hazardServiceTerms(allHazards);
  let serviceTerms = allHazards.length > 0
    ? hazardTerms
    : searchTerms(result.service_search, MAX_SERVICE_TERMS);

  // 이전 분석 데이터 또는 안전 정책에서 검색어가 없어진 경우.
  // 부품 판매점을 임의로 추정하지 않고, 확인된 문제 분야의 수리 검색만 보완합니다.
  if (!serviceTerms.length && allHazards.length === 0) {
    const area = asString(result.issue_area);
    const genericArea = /^(확인필요|위험징후확인필요|미분류|일반|기타|알수없음|잘모르겠어요|문제)$/;
    if (area && !genericArea.test(compact(area))) {
      serviceTerms = searchTerms([`${area} 수리`], MAX_SERVICE_TERMS);
    }
  }

  for (const term of serviceTerms) add('service', term);
  return [...plan.values()];
}

// 검색어를 새로 결정하는 규칙이 아니라, AI 검색어와 실제 업체의
// 이름/업종 표기가 일치하는지 확인하기 위한 보조 정규화입니다.
function queryKeys(query: string): string[] {
  const full = compact(query);
  const keys = [full];
  let current = full;

  const suffix = /(?:전문업체|전문점|판매점|서비스센터|공사업체|시공업체|수리업체|업체|가게|매장|공사|시공|설치|수리|수선|보수|정비|판매|점검|탐지|서비스|점)$/;
  while (current) {
    const next = current.replace(suffix, '');
    if (next === current || next.length < 2) break;
    keys.push(next);
    current = next;
  }

  return uniqueStrings(keys.filter(key => key.length >= 2));
}

// A compound Core query may include a part that a trade listing omits.
function serviceSubjects(query: string) {
  return uniqueStrings(query.split(/[\s·&()/-]+/).map(token => queryKeys(token).at(-1) ?? '')
    .filter(key => key.length >= 2 && !/^(?:전문|전문업체|업체|서비스|출장|가정용|수리|교체|수선|시공|공사|설치|정비|보수|점검|안전|탐지|센터|설비|인테리어|건설|건축)$/.test(key)));
}

// Store-category validation, not a product-to-store lookup table.
// Parent categories and incidental words in business names are not enough.
function matchScore(
  entry: SearchPlan,
  name: string,
  category: string,
  intro = '',
  acceptsInquiries = false,
): number {
  const nameKey = compact(name);
  const leaf = compact(category.split('>').at(-1) ?? '');
  const path = compact(category);
  const description = compact(intro);
  const keys = queryKeys(entry.query);
  const query = keys[0] ?? '';
  if (!query || (!leaf && entry.kind === 'supplies')) return 0;

  const serviceRole = /수리|수선|설치|시공|공사|보수|정비|설비|출장|서비스센터|as센터|리모델링|집수리|열쇠|안전진단|기술사|점검|탐지/;
  const retailRole = /도매|소매|판매|자재|철물|공구|생활용품|편의점|마트|슈퍼|다이소|용품점|전문점|매장|상점|상회|백화점/;
  const leafService = serviceRole.test(leaf);
  const leafRetail = retailRole.test(leaf);
  const leafMatch = keys.some(key => leaf.includes(key));
  const nameMatch = keys.some(key => nameKey.includes(key));

  // These are aliases for GENERAL retail categories, never rules mapping
  // a particular tool/part to a retailer. Only the actual leaf counts.
  const generalRetailCategories: Array<[RegExp, RegExp]> = [
    [/^(생활용품점?|종합생활용품점?|생활잡화점?)$/, /^(생활용품점?|종합생활용품점?|생활잡화점?|다이소)$/],
    [/^(마트|대형마트|중소형마트|할인마트|슈퍼|슈퍼마켓|슈퍼마켓점)$/, /^(마트|대형마트|중소형마트|할인마트|슈퍼|슈퍼마켓|할인점|농협하나로마트)$/],
    [/^편의점$/, /^편의점$/],
    [/^(전문)?(자재점|자재판매점|자재판매|자재)$/, /^(자재점|자재판매|자재판매점|건축자재|건축자재판매)$/],
  ];
  const generalRetail = generalRetailCategories.find(([term]) => term.test(query));
  const generalRetailLeaf = generalRetailCategories.some(([, actual]) => actual.test(leaf));

  if (entry.kind === 'supplies') {
    if (leafService && !leafRetail) return 0;
    // E.g. a shoe shop called "...mart" is not a general mart.
    // A bedding shop under a household-goods parent is not a general shop.
    if (generalRetail) return generalRetail[1].test(leaf) ? 1 : 0;
    // An explicitly requested chain/name can qualify only with a genuine
    // general retail category. No automatic convenience-store addition.
    if (generalRetailLeaf && nameKey.startsWith(query)) return 2;
    // Specialty queries must match the actual business category, not merely
    // an ancestor or an unrelated word embedded in the business name.
    if (leafMatch && (leafRetail || retailRole.test(path))) return 3;
    // Some verified stores use a generic retail leaf: a specific term in
    // the name can corroborate that leaf, but not an unrelated specialty.
    if (generalRetailLeaf && nameMatch) return 2;
    return 0;
  }

  // Broad industry terms alone do not prove a small repair is available.
  // Prefer explicit repair/installation categories and relevant businesses.
  if (/^(인테리어|건설|건축|시공|시공업체|공사|공사업체|수리|수리업체|서비스|전문업체|업체)$/.test(query)) return 0;
  const serviceQuery = serviceRole.test(query);
  const explicitServiceInIntro = serviceQuery && description.includes(query);
  const explicitServiceInName = serviceQuery && nameKey.includes(query);
  if (!leaf || (leafRetail && !leafService)) return 0;
  // A coincidental business name cannot override an unrelated trade category.
  const subjects = serviceSubjects(entry.query);
  const trade = subjects.some(key => leaf.includes(key));
  const genericService = /^(?:수리|수리서비스|수리센터|서비스센터|수선|시설관리|설비|주택수리|집수리|생활수리|기타수리|기타수리서비스|건설공사|설비공사)$/;
  const namedTrade = subjects.some(subject => nameKey.includes(subject));
  if (!leafMatch && !trade && !genericService.test(leaf)) return 0;
  // A manufacturer with a different specialty can share the parent trade.
  // Require a matching service phrase, not just a service word in its name.
  if (!leafService && !acceptsInquiries && !explicitServiceInName && !explicitServiceInIntro) return 0;
  if (leafService && leafMatch) return 3;
  if ((leafService && nameMatch) || explicitServiceInName || explicitServiceInIntro) return 2;
  if (trade && (leafService || acceptsInquiries)) return 2;
  if (namedTrade && leafService) return 1;
  if (acceptsInquiries && serviceRole.test(description) && subjects.some(key => description.includes(key))) return 1;
  return 0;
}

function distanceMeters(lat1: number, lng1: number, lat2: number, lng2: number) {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLng = (lng2 - lng1) * rad;
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLng / 2) ** 2;
  const bounded = Math.max(0, Math.min(1, a));
  return Math.round(6371000 * 2 * Math.atan2(Math.sqrt(bounded), Math.sqrt(1 - bounded)));
}

function coordinate(value: unknown, bound: number): number | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (typeof value === 'string' && !value.trim()) return null;
  const number = Number(value);
  return Number.isFinite(number) && Math.abs(number) <= bound ? number : null;
}

function distanceLabel(distance: number): string {
  return `우리집에서 ${distance < 1000 ? `${distance}m` : `${(distance / 1000).toFixed(1)}km`}`;
}

function matchFeatures(kind: SearchKind, action: string): string[] {
  return kind === 'supplies'
    ? [
        '판매 품목·재고 확인 필요',
        ...(action !== 'self_repair' ? ['전문가 점검·호환 규격 확인 후 구매'] : []),
      ]
    : ['해당 수리 가능 여부 문의 필요'];
}

function matchedItems(matches: SearchPlan[]): string[] {
  return uniqueStrings(matches.flatMap(match => match.items));
}

function matchedQueries(matches: SearchPlan[]): string[] {
  return uniqueStrings(matches.map(match => match.query));
}

function samePlace(a: Candidate, b: Candidate): boolean {
  if (a.place.kind !== b.place.kind) return false;
  if (a.key === b.key) return true;

  const aName = compact(a.place.name);
  const bName = compact(b.place.name);
  if (!aName || aName !== bName) return false;

  const aAddress = compact(a.place.address);
  const bAddress = compact(b.place.address);
  if (aAddress && aAddress === bAddress) return true;

  // 도로명 주소와 지번/상세 주소의 표기가 다른 경우도 처리합니다.
  return distanceMeters(
    a.place.latitude, a.place.longitude,
    b.place.latitude, b.place.longitude,
  ) <= 60;
}

function selectPlaces(candidates: Candidate[]) {
  const unique: Candidate[] = [];

  // 중복인 경우 인증 업체의 정보와 문의 기능을 우선 보존합니다.
  for (const candidate of candidates) {
    const index = unique.findIndex(other => samePlace(other, candidate));
    if (index < 0) {
      unique.push(candidate);
      continue;
    }
    const previous = unique[index];
    const preferred =
      previous.origin === 'internal' || candidate.origin !== 'internal'
        ? previous
        : candidate;
    unique[index] = {
      ...preferred,
      relevance: Math.max(previous.relevance, candidate.relevance),
      place: {
        ...preferred.place,
        matched_items: uniqueStrings([
          ...previous.place.matched_items,
          ...candidate.place.matched_items,
        ]),
        matched_queries: uniqueStrings([
          ...previous.place.matched_queries,
          ...candidate.place.matched_queries,
        ]),
      },
    };
  }

  // 내부/외부 통합: 구체적인 업종 적합성 우선, 같은 수준이면 거리순으로 선택합니다.
  const selected = (['supplies', 'service'] as SearchKind[]).flatMap(kind =>
    unique
      .filter(candidate => candidate.place.kind === kind)
      .sort((a, b) => b.relevance - a.relevance || a.place.distance_m - b.place.distance_m)
      .slice(0, MAX_RESULTS_PER_KIND),
  );

  // 기존 앱과 웹의 응답 계약은 유지합니다.
  return {
    internal: selected.filter(item => item.origin === 'internal').map(item => item.place),
    external: selected.filter(item => item.origin === 'external').map(item => item.place),
  };
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'POST 요청만 지원합니다.' }, 405);

  const url = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !anonKey || !serviceKey) return json({ error: '서버 설정이 필요합니다.' }, 503);

  const auth = req.headers.get('Authorization');
  if (!auth?.startsWith('Bearer ')) return json({ error: '로그인이 필요합니다.' }, 401);
  const viewer = createClient(url, anonKey, { global: { headers: { Authorization: auth } } });
  const { data: { user }, error: authError } = await viewer.auth.getUser();
  if (authError || !user) return json({ error: '로그인 상태를 확인해 주세요.' }, 401);

  let body: Record<string, unknown> | null;
  try { body = asObject(await req.json()); }
  catch { return json({ error: '잘못된 요청입니다.' }, 400); }
  if (!body) return json({ error: '잘못된 요청입니다.' }, 400);

  const analysisId = asString(body.analysis_id);
  const homeId = asString(body.home_id);
  // A local safety stop has no analysis row or AI consent. Only accept known
  // hazard codes, never caller-supplied search terms, products or coordinates.
  const hazards = stringItems(body.policy_hazards);
  const localPolicy = !analysisId && hazards.length > 0 && hazards.length <= 7 && hazardServiceTerms(hazards).length > 0;
  if ((!localPolicy && !uuid.test(analysisId)) || !uuid.test(homeId)) {
    return json({ error: '분석 또는 집 번호가 올바르지 않습니다.' }, 400);
  }

  const db = createClient(url, serviceKey, { auth: { persistSession: false } });
  const [{ data: analysis, error: analysisError }, { data: home, error: homeError }] = await Promise.all([
    localPolicy ? { data: {
      status: 'completed', input_payload: { home_id: homeId, hazards },
      result: { recommended_action: 'expert_required', hazards, safety_uncertain: true },
    }, error: null } : db.from('as_ai_analyses').select('id,status,result,input_payload')
      .eq('id', analysisId).eq('user_id', user.id).maybeSingle(),
    db.from('user_homes').select('id,latitude,longitude')
      .eq('id', homeId).eq('user_id', user.id).maybeSingle(),
  ]);

  if (analysisError || !analysis || analysis.status !== 'completed' || !analysis.result) {
    return json({ error: '완료된 본인 분석을 찾을 수 없습니다.' }, 404);
  }
  if (homeError || !home || analysis.input_payload?.home_id !== homeId) {
    return json({ error: '분석에 사용한 집을 확인할 수 없습니다.' }, 403);
  }

  const homeLat = coordinate(home.latitude, 90);
  const homeLng = coordinate(home.longitude, 180);
  if (homeLat === null || homeLng === null) {
    return json({ error: '집 위치가 없어 주변 업체를 검색할 수 없습니다.', code: 'HOME_LOCATION_MISSING' }, 422);
  }

  const result = asObject(analysis.result);
  if (!result) return json({ error: '완료된 분석 결과를 확인할 수 없습니다.' }, 404);
  const plan = searchPlan(result, asObject(analysis.input_payload));
  const action = asString(result.recommended_action);

  if (!plan.length) return json({ internal: [], external: [] });

  // Filter around the registered home before pagination. The exact 20 km
  // distance test below still applies to every verified store.
  const stores: unknown[] = [];
  const longitudeSpan = 0.19 / Math.max(0.001, Math.cos(homeLat * Math.PI / 180));
  let storesError = false;
  const pageSize = 300;
  for (let start = 0; ; start += pageSize) {
    const { data, error } = await db.from('profiles').select(
      'id,display_name,store_category,store_intro,store_address,store_detail_address,phone,is_phone_public,business_verified,store_accepts_inquiries,store_latitude,store_longitude',
    ).eq('user_type', 'store').eq('business_verified', true)
      .gte('store_latitude', homeLat - 0.19).lte('store_latitude', homeLat + 0.19)
      .gte('store_longitude', homeLng - longitudeSpan).lte('store_longitude', homeLng + longitudeSpan)
      .order('id').range(start, start + pageSize - 1);
    if (error) { storesError = true; break; }
    stores.push(...(data ?? []));
    if (!data || data.length < pageSize) break;
  }

  const candidates: Candidate[] = [];
  for (const rawStore of stores ?? []) {
    const store = asObject(rawStore);
    if (!store) continue;
    const lat = coordinate(store.store_latitude, 90);
    const lng = coordinate(store.store_longitude, 180);
    if (lat === null || lng === null) continue;

    const distance = distanceMeters(homeLat, homeLng, lat, lng);
    if (distance > 20000) continue;

    const name = asString(store.display_name) || '업체';
    const category = asString(store.store_category);
    const intro = asString(store.store_intro);
    const acceptsInquiries = store.store_accepts_inquiries === true;

    for (const kind of ['supplies', 'service'] as SearchKind[]) {
      // A/S 문의를 받지 않는 판매점도 구매처로 검색할 수 있습니다.
      // 수리 업체에는 A/S 문의를 받을 수 있는 인증 업체만 표시합니다.
      if (kind === 'service' && !acceptsInquiries) continue;

      const matches = plan.filter(entry =>
        entry.kind === kind && matchScore(entry, name, category, intro, acceptsInquiries) > 0,
      );
      if (!matches.length) continue;

      const features = ['앱 인증 업체'];
      if (acceptsInquiries) features.push('A/S 문의 가능');
      if (category) features.push(`${category} 전문`);
      features.push(distanceLabel(distance), ...matchFeatures(kind, action));

      candidates.push({
        origin: 'internal',
        key: `${kind}:internal:${String(store.id)}`,
        relevance: Math.max(...matches.map(entry => matchScore(entry, name, category, intro, acceptsInquiries))),
        place: {
          id: store.id,
          name,
          distance_m: distance,
          category: category || '업종 미등록',
          address: [asString(store.store_address), asString(store.store_detail_address)].filter(Boolean).join(' '),
          phone: store.is_phone_public === true ? asString(store.phone) || null : null,
          intro: intro || null,
          verified: true,
          accepts_inquiries: acceptsInquiries,
          latitude: lat,
          longitude: lng,
          features,
          kind,
          matched_items: matchedItems(matches),
          matched_queries: matchedQueries(matches),
        },
      });
    }
  }

  const radii = [3000, 5000, 10000, 20000];
  const within = (radius: number) => candidates.filter(c => c.place.kind !== 'service' || c.place.distance_m <= radius);
  const hasService = (radius: number) => candidates.some(c => c.place.kind === 'service' && c.place.distance_m <= radius);
  const restKey = Deno.env.get('KAKAO_REST_API_KEY');
  if (!restKey) {
    if (storesError && !stores.length) return json({ error: '주변 업체를 검색하지 못했습니다.' }, 503);
    const serviceRadius = radii.find(hasService) ?? 20000;
    return json({
      ...selectPlaces(within(serviceRadius)), service_radius_m: serviceRadius,
      warning: '외부 지역검색 설정이 없어 앱 인증 업체만 표시합니다.',
    });
  }

  let partialFailure = storesError;
  // Count hits before filtering without recording user IDs, coordinates, queries or names.
  const stats = {
    supplies: { requests: 0, failed: 0, hits: 0, matched: 0 },
    service: { requests: 0, failed: 0, hits: 0, matched: 0 },
  };
  // Limit the combined work across parallel supplies and service searches.
  const searchExternal = async (entries: SearchPlan[], radius: number, concurrency = SEARCH_CONCURRENCY / 2) => {
    // 동일 검색어는 searchPlan에서 합쳐졌습니다.
    // 최대 6개 물품 × 4개 유형 + 4개 수리 검색어, 종류별 동시 호출 4개 제한.
    for (let offset = 0; offset < entries.length; offset += concurrency) {
      const batch = entries.slice(offset, offset + concurrency);

      const searches = await Promise.all(batch.map(async entry => {
        try {
          const params = new URLSearchParams({
            query: entry.query,
            x: String(homeLng),
            y: String(homeLat),
            radius: String(radius),
            sort: 'distance',
            size: '15',
          });
          const endpoint = `https://dapi.kakao.com/v2/local/search/keyword.json?${params}`;
          const response = await fetch(endpoint, {
            headers: { Authorization: `KakaoAK ${restKey}` },
            signal: AbortSignal.timeout(3000),
          });
          if (!response.ok) return { ok: false, entry, documents: [] as unknown[] };
          const data = asObject(await response.json());
          if (!data || !Array.isArray(data.documents)) {
            return { ok: false, entry, documents: [] as unknown[] };
          }
          return { ok: true, entry, documents: data.documents as unknown[] };
        } catch {
          return { ok: false, entry, documents: [] as unknown[] };
        }
      }));

      for (const search of searches) {
        const counters = stats[search.entry.kind];
        counters.requests++;
        counters.hits += search.documents.length;
        if (!search.ok) {
          counters.failed++;
          partialFailure = true;
        }
        for (const rawPlace of search.documents) {
          const place = asObject(rawPlace);
          if (!place) continue;

          const name = asString(place.place_name);
          const category = asString(place.category_name);
          const lat = coordinate(place.y, 90);
          const lng = coordinate(place.x, 180);
          if (!name || lat === null || lng === null) continue;

          // Use the actual leaf category before considering distance.
          const relevance = matchScore(search.entry, name, category);
          if (!relevance) continue;

          const distance = distanceMeters(homeLat, homeLng, lat, lng);
          if (distance > radius) continue;
          counters.matched++;
          const kind = search.entry.kind;
          const features = [
            category,
            distanceLabel(distance),
            ...matchFeatures(kind, action),
          ].filter(Boolean);

          const address = asString(place.road_address_name) || asString(place.address_name);
          const externalId = asString(place.id) || `${compact(name)}:${lat}:${lng}`;

          candidates.push({
            origin: 'external',
            key: `${kind}:external:${externalId}`,
            relevance,
            place: {
              name,
              distance_m: distance,
              category: category || '지역 업체',
              address,
              phone: asString(place.phone) || null,
              place_url: asString(place.place_url) || null,
              latitude: lat,
              longitude: lng,
              kind,
              features,
              matched_items: search.entry.items,
              matched_queries: [search.entry.query],
            },
          });
        }
      }
    }
  };
  const supplies = plan.filter(entry => entry.kind === 'supplies');
  const services = plan.filter(entry => entry.kind === 'service');
  const shorter: SearchPlan[] = [];
  if (services.length
    && result.safety_uncertain === false
    && result.risk_level !== 'high'
    && analysis.input_payload?.safety_answer === 'none'
    && !stringItems(result.hazards).length && !stringItems(analysis.input_payload?.hazards).length) {
    // Retry at most two shorter trade queries. Never broaden a safety referral.
    const tried = new Set(plan.map(entry => compact(entry.query)));
    for (const entry of plan) {
      if (entry.kind !== 'service') continue;
      const subjects = serviceSubjects(entry.query);
      if (!subjects.length) continue;
      const alternatives = subjects.length === 1
        ? [subjects[0] + ' 수리', subjects[0] + ' 보수']
        : [subjects[0] + ' 수리', subjects[subjects.length - 1] + ' 수리'];
      for (const query of alternatives) {
        if (tried.has(compact(query))) continue;

        tried.add(compact(query));

        shorter.push({
          kind: 'service',
          query,
          items: [],
        });

        if (shorter.length === 2) break;
      }
      if (shorter.length === 2) break;
    }
  }

  let serviceRadius = 20000;
  const findServices = async () => {
    if (!services.length) return;
    for (const radius of radii) {
      serviceRadius = radius;
      await searchExternal(services, radius);
      if (!hasService(radius) && shorter.length) await searchExternal(shorter, radius);
      if (hasService(radius)) break;
    }
  };
  await Promise.all([searchExternal(supplies, 20000), findServices()]);

  console.info('as_place_search', { ...stats, radius: serviceRadius });
  const warning = partialFailure
    ? '일부 업체 정보를 불러오지 못해 확인 가능한 업체만 표시합니다.'
    : undefined;

  return json({ ...selectPlaces(within(serviceRadius)), warning, service_radius_m: serviceRadius });
});
