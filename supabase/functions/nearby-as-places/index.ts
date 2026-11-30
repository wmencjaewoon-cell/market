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
type SearchPlan = { kind: SearchKind; query: string };

function searchPlan(result: Record<string, unknown>): SearchPlan[] {
  const action =
    typeof result.recommended_action === 'string'
      ? result.recommended_action
      : '';

  const allowSupplies =
    action === 'self_repair';

  const allowService =
    action === 'complex' ||
    action === 'expert_required';

  // 추가 확인 단계나 긴급 상황에서는
  // 일반 철물점/수리업체 검색을 하지 않습니다.
  if (!allowSupplies && !allowService) {
    return [];
  }

  const toolsAndParts = [
    ...(Array.isArray(result.tools) ? result.tools : []),
    ...(Array.isArray(result.parts) ? result.parts : []),
  ]
    .filter(value => typeof value === 'string')
    .join(' ')
    .toLowerCase();  const text = [result.issue_area, result.problem_summary, result.recommended_action, toolsAndParts]
    .filter(value => typeof value === 'string').join(' ').toLowerCase();
  const plan: SearchPlan[] = [];
  const add = (
  kind: SearchKind,
  ...queries: string[]
) => {
  if (kind === 'supplies' && !allowSupplies) {
    return;
  }

  if (kind === 'service' && !allowService) {
    return;
  }

  for (const query of queries) {
    if (
      !plan.some(
        item =>
          item.kind === kind &&
          item.query === query,
      )
    ) {
      plan.push({ kind, query });
    }
  }
};

  if (
  /수전|수도|수도꼭지|누수|물샘|물이\s*새|물이\s*떨어|배관|변기|화장실|욕실|급수\s*호스|급수\s*밸브/.test(
    text,
  )
) {
  add(
    'supplies',
    '철물점',
    '배관자재',
  );

  add(
    'service',
    '변기수리',
    '배관수리',
    '수도설비',
    '누수수리',
  );
} else if (/문|경첩|손잡이|도어|열쇠/.test(text)) {
    add('supplies', '철물점');
    add('service', '문수리', '열쇠', '집수리');
  } else if (/전등|조명|스위치|콘센트|전기/.test(text)) {
    add('supplies', '전기자재', '조명가게', '철물점');
    add('service', '전기수리', '전기공사업체', '집수리');
  } else if (/배수|하수구|싱크대|막힘/.test(text)) {
    add('supplies', '철물점', '생활용품점');
    add('service', '하수구 막힘', '배관수리', '수도설비');
  } else {
    add('supplies', '철물점');
    add('service', '집수리', '인테리어 보수');
  }
  add('service', '집수리');

  // AI가 제안한 실제 준비물에 맞는 생활 판매점만 추가해 전문 부품 구매처로 오인되는 것을 줄인다.
  if (/건전지|배터리|테이프|장갑|케이블타이|드라이버|렌치|스패너|플라이어|니퍼|줄자|접착제|후크|나사|못|걸레|브러시|청소솔/.test(toolsAndParts)) {
    add('supplies', '다이소', '생활용품점');
  }
  if (/세제|락스|베이킹소다|식초|걸레|수건|휴지|키친타월|비닐|쓰레기봉투|흡수|청소/.test(toolsAndParts)) {
    add('supplies', '슈퍼마켓', '대형마트');
  }
  if (/건전지|배터리|장갑|휴지|키친타월|수건|비닐|테이프|생수|손전등/.test(toolsAndParts)) {
    add('supplies', '편의점');
  }

  return plan;
}

function distanceMeters(lat1: number, lng1: number, lat2: number, lng2: number) {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLng = (lng2 - lng1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLng / 2) ** 2;
  return Math.round(6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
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

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ error: '잘못된 요청입니다.' }, 400); }
  const analysisId = typeof body.analysis_id === 'string' ? body.analysis_id : '';
  const homeId = typeof body.home_id === 'string' ? body.home_id : '';
  if (!uuid.test(analysisId) || !uuid.test(homeId)) return json({ error: '분석 또는 집 번호가 올바르지 않습니다.' }, 400);

  const db = createClient(url, serviceKey, { auth: { persistSession: false } });
  const [{ data: analysis, error: analysisError }, { data: home, error: homeError }] = await Promise.all([
    db.from('as_ai_analyses').select('id,status,result,input_payload').eq('id', analysisId).eq('user_id', user.id).maybeSingle(),
    db.from('user_homes').select('id,latitude,longitude').eq('id', homeId).eq('user_id', user.id).maybeSingle(),
  ]);
  if (analysisError || !analysis || analysis.status !== 'completed' || !analysis.result) return json({ error: '완료된 본인 분석을 찾을 수 없습니다.' }, 404);
  if (homeError || !home || analysis.input_payload?.home_id !== homeId) return json({ error: '분석에 사용한 집을 확인할 수 없습니다.' }, 403);
  const homeLat = Number(home.latitude); const homeLng = Number(home.longitude);
  if (!Number.isFinite(homeLat) || !Number.isFinite(homeLng)) return json({ error: '집 위치가 없어 주변 업체를 검색할 수 없습니다.', code: 'HOME_LOCATION_MISSING' }, 422);

  const plan = searchPlan(
  analysis.result as Record<string, unknown>,
);

if (!plan.length) {
  return json({
    internal: [],
    external: [],
  });
}

const allowedKinds = new Set<SearchKind>(
  plan.map(item => item.kind),
);
  const { data: stores, error: storesError } = await db.from('profiles').select(
    'id,display_name,store_category,store_intro,store_address,store_detail_address,phone,is_phone_public,business_verified,store_accepts_inquiries,store_latitude,store_longitude',
  ).eq('user_type', 'store').eq('business_verified', true).neq('store_accepts_inquiries', false)
    .not('store_latitude', 'is', null).not('store_longitude', 'is', null).limit(300);
  if (storesError) return json({ error: '앱 내 업체를 검색하지 못했습니다.' }, 500);

  const allInternal = (stores ?? []).flatMap(
  (store: Record<string, unknown>) => {
    const lat = Number(store.store_latitude);
    const lng = Number(store.store_longitude);

    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lng)
    ) {
      return [];
    }

    const distance = distanceMeters(
      homeLat,
      homeLng,
      lat,
      lng,
    );

    if (distance > 30000) {
      return [];
    }

    const category =
      typeof store.store_category === 'string'
        ? store.store_category
        : '';

    // 검색 관련성 확인에는 소개글도 사용할 수 있습니다.
    const actualText = [
      store.display_name,
      category,
      store.store_intro,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();

    // supplies / service 분류에는 소개글을 사용하지 않습니다.
    // 소개글에 "자재"라는 단어가 있다는 이유로
    // 인테리어 업체가 철물점으로 분류되는 것을 방지합니다.
    const classificationText = [
      store.display_name,
      category,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();

    const isService =
      /인테리어|리모델링|집수리|주택수리|부분수리|시공|건설|건축|설비|배관|누수|전기공사/.test(
        classificationText,
      );

    const isSupplies =
      /철물|공구|자재상|건축자재|배관자재|전기자재|생활용품|조명가게|조명매장|조명판매/.test(
        classificationText,
      );

    const kind: SearchKind =
      isService
        ? 'service'
        : isSupplies
          ? 'supplies'
          : 'service';

    // 현재 AI 판정에서 필요하지 않은 종류는 제외합니다.
    //
    // self_repair:
    // supplies만 허용
    //
    // complex / expert_required:
    // service만 허용
    if (!allowedKinds.has(kind)) {
      return [];
    }

    const relevant =
      plan.some(item => {
        if (item.kind !== kind) {
          return false;
        }

        const keyword = item.query
          .replace(/(가게|업체)$/g, '')
          .trim();

        return (
          keyword.length >= 2 &&
          actualText.includes(keyword)
        );
      })
      || (
        kind === 'service' &&
        /인테리어|리모델링|집수리|주택수리|부분수리|시공|건축|설비|배관|누수|전기공사/.test(
          classificationText,
        )
      )
      || (
        kind === 'supplies' &&
        /철물|공구|자재상|건축자재|배관자재|전기자재|생활용품|조명가게|조명매장|조명판매/.test(
          classificationText,
        )
      );

    if (!relevant) {
      return [];
    }

    const features = ['앱 인증 업체'];

    if (store.store_accepts_inquiries === true) {
      features.push('A/S 문의 가능');
    }

    if (category) {
      features.push(`${category} 전문`);
    }

    features.push(
      `우리집에서 ${
        distance < 1000
          ? `${distance}m`
          : `${(distance / 1000).toFixed(1)}km`
      }`,
    );

    return [{
      id: store.id,
      name: store.display_name || '업체',
      distance_m: distance,
      category: category || '업종 미등록',
      address: [
        store.store_address,
        store.store_detail_address,
      ]
        .filter(Boolean)
        .join(' '),
      phone:
        store.is_phone_public === true
          ? store.phone || null
          : null,
      intro: store.store_intro || null,
      verified: true,
      accepts_inquiries:
        store.store_accepts_inquiries === true,
      latitude: lat,
      longitude: lng,
      features,
      kind,
    }];
  },
).sort(
  (a, b) =>
    a.distance_m - b.distance_m,
);
  const internal = (
  ['supplies', 'service'] as SearchKind[]
)
  .filter(kind => allowedKinds.has(kind))
  .flatMap(kind =>
    allInternal
      .filter(place => place.kind === kind)
      .slice(0, 10),
  );

  const restKey = Deno.env.get('KAKAO_REST_API_KEY');
  if (!restKey) return json({ internal, external: [], warning: '외부 지역검색 설정이 없어 앱 인증 업체만 표시합니다.' });
  const searches = await Promise.all(plan.map(async item => {
    try {
      const endpoint = `https://dapi.kakao.com/v2/local/search/keyword.json?query=${encodeURIComponent(item.query)}&x=${homeLng}&y=${homeLat}&radius=20000&sort=distance&size=10`;
      const response = await fetch(endpoint, { headers: { Authorization: `KakaoAK ${restKey}` } });
      if (!response.ok) return { ok: false, items: [] };
      const data = await response.json();
      return {
        ok: true,
        items: (data.documents ?? []).map((place: Record<string, unknown>) => ({ place, kind: item.kind })),
      };
    } catch {
      return { ok: false, items: [] };
    }
  }));
  const responses = searches.flatMap(search => search.items);
  const seen = new Set<string>();
  const allExternal = responses.flat().flatMap(({ place, kind }: { place: Record<string, unknown>; kind: SearchKind }) => {
    const key = `${kind}:${String(place.id || `${place.x}:${place.y}`)}`;
    if (seen.has(key)) return [];
    seen.add(key);
    const distance = Number(place.distance);
    return [{
      name: place.place_name, distance_m: Number.isFinite(distance) ? distance : null,
      category: place.category_name || '지역 업체', address: place.road_address_name || place.address_name || '',
      phone: place.phone || null, place_url: place.place_url || null,
      latitude: Number(place.y), longitude: Number(place.x), kind,
      features: [place.category_name, Number.isFinite(distance) ? `우리집에서 ${distance < 1000 ? `${distance}m` : `${(distance / 1000).toFixed(1)}km`}` : null].filter(Boolean),
    }];
  }).sort((a, b) => (a.distance_m ?? Number.MAX_SAFE_INTEGER) - (b.distance_m ?? Number.MAX_SAFE_INTEGER));
  const external = (
  ['supplies', 'service'] as SearchKind[]
)
  .filter(kind => allowedKinds.has(kind))
  .flatMap(kind =>
    allExternal
      .filter(place => place.kind === kind)
      .slice(0, 10),
  );
  const warning = searches.some(search => !search.ok)
    ? '일부 외부 지역검색을 불러오지 못해 확인 가능한 업체만 표시합니다.'
    : undefined;
  return json({ internal, external, warning });
});
