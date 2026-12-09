import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const filters = new Set([
  'all', 'ai_only', 'inquiry', 'self_repair', 'complex', 'expert_required',
  'needs_more_info', 'emergency', 'completed', 'failed',
]);

function profileMap(rows: Record<string, any>[] | null) {
  return new Map((rows ?? []).map(row => [row.id, { display_name: row.display_name, email: row.email }]));
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'POST 요청만 지원합니다.' }, 405);

  const url = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !anonKey || !serviceKey) return json({ error: '서버 설정이 필요합니다.' }, 503);

  const authorization = req.headers.get('Authorization');
  if (!authorization?.startsWith('Bearer ')) return json({ error: '로그인이 필요합니다.' }, 401);
  const viewer = createClient(url, anonKey, { global: { headers: { Authorization: authorization } } });
  const { data: { user }, error: authError } = await viewer.auth.getUser();
  if (authError || !user) return json({ error: '로그인 상태를 확인해 주세요.' }, 401);

  const db = createClient(url, serviceKey, { auth: { persistSession: false } });
  const { data: admin, error: adminError } = await db.from('profiles')
    .select('id,role,status').eq('id', user.id).maybeSingle();
  if (adminError) return json({ error: '관리자 권한을 확인하지 못했습니다.' }, 500);
  if (!admin || admin.role !== 'admin' || admin.status === 'blocked') {
    return json({ error: '관리자만 AI 사용내역을 조회할 수 있습니다.' }, 403);
  }

  let body: Record<string, any>;
  try { body = await req.json(); } catch { return json({ error: '잘못된 요청입니다.' }, 400); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ error: '잘못된 요청입니다.' }, 400);
  const action = typeof body.action === 'string' ? body.action : '';
  const offset = Number.isInteger(body.offset) ? Math.max(0, Math.min(body.offset, 2_147_483_647)) : 0;
  const limit = Number.isInteger(body.limit) ? Math.max(1, Math.min(body.limit, 50)) : 30;

  if (action === 'search-users' || action === 'users') {
    const search = typeof body.search === 'string' ? body.search.trim().slice(0, 120) : '';
    const sort = action === 'users' ? 'recent' : body.sort === 'least_used' ? 'least_used' : 'most_used';
    const { data: summaries, error } = await db.rpc('admin_search_as_ai_users', {
      p_search: search,
      p_sort: sort,
      p_offset: offset,
      p_limit: limit + 1,
    });
    if (error?.code === 'PGRST202' || error?.code === '42883') {
      return json({ error: 'AI 사용내역 DB 업데이트가 필요합니다. 사용자 검색용 SQL을 적용해 주세요.' }, 503);
    }
    if (error) return json({ error: '사용자별 AI 분석 횟수를 조회하지 못했습니다.' }, 500);
    const rows = summaries ?? [];
    return json({
      users: rows.slice(0, limit).map((row: Record<string, any>) => ({
        user_id: row.user_id,
        user: { display_name: row.display_name, email: row.email },
        analysis_count: Number(row.analysis_count),
        completed_count: Number(row.completed_count),
        failed_count: Number(row.failed_count),
        inquiry_count: Number(row.inquiry_count),
        latest_at: row.latest_at,
      })),
      has_more: rows.length > limit,
    });
  }

  if (action === 'user-history') {
    const userId = typeof body.user_id === 'string' ? body.user_id.toLowerCase() : '';
    if (!uuid.test(userId)) return json({ error: '사용자 ID가 올바르지 않습니다.' }, 400);
    const { data: analyses, error, count } = await db.from('as_ai_analyses').select(
      'id,user_id,input_payload,status,result,model,created_at,completed_at,error_message,linked_request_id',
      { count: 'exact' },
    ).eq('user_id', userId).order('created_at', { ascending: false })
      .order('id', { ascending: false }).range(offset, offset + limit - 1);
    if (error) return json({ error: '사용자의 AI 분석 기록을 조회하지 못했습니다.' }, 500);
    const page = analyses ?? [];
    const ids = page.map(row => row.id);
    const [{ data: media, error: mediaError }, { data: requests, error: requestError }, { data: profiles, error: profileError }] = await Promise.all([
      ids.length ? db.from('as_ai_media').select('analysis_id').in('analysis_id', ids) : Promise.resolve({ data: [], error: null }),
      ids.length ? db.from('estimate_requests').select('id,ai_analysis_id').in('ai_analysis_id', ids) : Promise.resolve({ data: [], error: null }),
      db.from('profiles').select('id,display_name,email').eq('id', userId),
    ]);
    if (mediaError || requestError || profileError) return json({ error: '사용자의 AI 분석 연결 정보를 조회하지 못했습니다.' }, 500);
    const mediaCounts = new Map<string, number>();
    for (const row of media ?? []) mediaCounts.set(row.analysis_id, (mediaCounts.get(row.analysis_id) ?? 0) + 1);
    const requestIds = new Map((requests ?? []).map(row => [row.ai_analysis_id, row.id]));
    const users = profileMap(profiles);
    return json({
      user_id: userId,
      user: users.get(userId) ?? null,
      total: count ?? 0,
      items: page.map(row => ({
        ...row,
        user: users.get(userId) ?? null,
        media_count: mediaCounts.get(row.id) ?? 0,
        estimate_request_id: requestIds.get(row.id) ?? row.linked_request_id ?? null,
      })),
      has_more: offset + page.length < (count ?? 0),
    });
  }

  if (action === 'delete-estimate') {
    const requestId = Number(body.estimate_request_id);
    if (!Number.isSafeInteger(requestId) || requestId <= 0) return json({ error: '문의번호가 올바르지 않습니다.' }, 400);
    const { data: request, error: requestError } = await db.from('estimate_requests')
      .select('id,ai_analysis_id,assigned_store_user_id,preferred_store_user_id,estimate_request_images(image_path)').eq('id', requestId).maybeSingle();
    if (requestError) return json({ error: '삭제할 문의를 확인하지 못했습니다.' }, 500);
    if (!request) return json({ error: '삭제할 문의를 찾을 수 없습니다.' }, 404);
    const paths = (request.estimate_request_images ?? []).flatMap((item: Record<string, any>) =>
      typeof item.image_path === 'string' && item.image_path ? [item.image_path] : []
    );
    let { error: deleteError } = await db.from('estimate_requests').delete().eq('id', requestId);
    if (deleteError) {
      const { data: project } = await db.from('store_projects').select('id').eq('estimate_request_id', requestId).maybeSingle();
      const { error: lifecycleError } = await viewer.rpc('delete_estimate_project_thread', {
        p_estimate_request_id: requestId,
        p_project_id: project?.id ?? null,
        p_store_user_id: request.assigned_store_user_id || request.preferred_store_user_id || null,
      });
      deleteError = lifecycleError;
    }
    if (deleteError) return json({ error: `연결된 견적·현장 데이터를 정리하지 못했습니다. ${deleteError.message}` }, 409);
    if (paths.length) {
      const { error: storageError } = await db.storage.from('estimate-images').remove(paths);
      if (storageError) console.error('Deleted estimate but failed to remove media', requestId, storageError.message);
    }
    await db.from('admin_logs').insert({
      admin_id: user.id, action: 'admin_delete_estimate_request', target_table: 'estimate_requests',
      target_id: String(requestId), detail: { ai_analysis_id: request.ai_analysis_id, media_count: paths.length },
    });
    return json({ deleted: true });
  }

  if (action === 'list') {
    const filter = typeof body.filter === 'string' && filters.has(body.filter) ? body.filter : 'all';
    let query = db.from('as_ai_analyses').select(
      'id,user_id,input_payload,status,result,model,created_at,completed_at,error_message,linked_request_id',
    );
    if (filter === 'completed' || filter === 'failed') query = query.eq('status', filter);
    else if (['self_repair', 'complex', 'expert_required', 'needs_more_info', 'emergency'].includes(filter)) {
      query = query.eq('result->>recommended_action', filter);
    } else if (filter === 'ai_only') query = query.is('linked_request_id', null);
    else if (filter === 'inquiry') query = query.not('linked_request_id', 'is', null);

    const { data: analyses, error } = await query.order('created_at', { ascending: false })
      .order('id', { ascending: false }).range(offset, offset + limit);
    if (error) return json({ error: 'AI 사용내역을 조회하지 못했습니다.' }, 500);
    const page = (analyses ?? []).slice(0, limit);
    const ids = page.map(row => row.id);
    const userIds = [...new Set(page.map(row => row.user_id))];
    const [{ data: media, error: mediaError }, { data: requests, error: requestError }, { data: profiles, error: profileError }] = await Promise.all([
      ids.length ? db.from('as_ai_media').select('analysis_id').in('analysis_id', ids) : Promise.resolve({ data: [], error: null }),
      ids.length ? db.from('estimate_requests').select('id,ai_analysis_id').in('ai_analysis_id', ids) : Promise.resolve({ data: [], error: null }),
      userIds.length ? db.from('profiles').select('id,display_name,email').in('id', userIds) : Promise.resolve({ data: [], error: null }),
    ]);
    if (mediaError || requestError || profileError) return json({ error: 'AI 사용내역의 연결 정보를 조회하지 못했습니다.' }, 500);
    const mediaCounts = new Map<string, number>();
    for (const row of media ?? []) mediaCounts.set(row.analysis_id, (mediaCounts.get(row.analysis_id) ?? 0) + 1);
    const requestIds = new Map((requests ?? []).map(row => [row.ai_analysis_id, row.id]));
    const users = profileMap(profiles);
    return json({
      items: page.map(row => ({
        ...row,
        user: users.get(row.user_id) ?? null,
        media_count: mediaCounts.get(row.id) ?? 0,
        estimate_request_id: requestIds.get(row.id) ?? row.linked_request_id ?? null,
      })),
      has_more: (analyses ?? []).length > limit,
    });
  }

  const id = typeof body.id === 'string' ? body.id : '';
  const needsAnalysisId = action === 'detail' || action === 'media-url' || action === 'delete-analysis';
  if (needsAnalysisId && !uuid.test(id)) return json({ error: '분석 ID가 올바르지 않습니다.' }, 400);

  if (action === 'delete-analysis') {
    const { data: analysis, error: analysisError } = await db.from('as_ai_analyses')
      .select('id,linked_request_id,as_ai_media(path)').eq('id', id).maybeSingle();
    if (analysisError) return json({ error: '삭제할 AI 분석을 확인하지 못했습니다.' }, 500);
    if (!analysis) return json({ error: '삭제할 AI 분석을 찾을 수 없습니다.' }, 404);
    const paths = (analysis.as_ai_media ?? []).flatMap((item: Record<string, any>) =>
      typeof item.path === 'string' && item.path ? [item.path] : []
    );
    const { error: deleteError } = await db.from('as_ai_analyses').delete().eq('id', id);
    if (deleteError) return json({ error: 'AI 분석 기록을 삭제하지 못했습니다.' }, 500);
    if (paths.length) {
      const { error: storageError } = await db.storage.from('as-analysis-media').remove(paths);
      if (storageError) console.error('Deleted analysis but failed to remove media', id, storageError.message);
    }
    await db.from('admin_logs').insert({
      admin_id: user.id, action: 'admin_delete_as_ai_analysis', target_table: 'as_ai_analyses',
      target_id: id, detail: { linked_request_id: analysis.linked_request_id, media_count: paths.length },
    });
    return json({ deleted: true });
  }

  if (action === 'media-url') {
    const path = typeof body.path === 'string' ? body.path : '';
    if (!path || path.length > 1000) return json({ error: '미디어 경로가 올바르지 않습니다.' }, 400);
    const { data: media, error } = await db.from('as_ai_media').select('path')
      .eq('analysis_id', id).eq('path', path).maybeSingle();
    if (error) return json({ error: '첨부파일을 확인하지 못했습니다.' }, 500);
    if (!media) return json({ error: '이 분석에 속한 첨부파일이 아닙니다.' }, 404);
    const { data, error: signError } = await db.storage.from('as-analysis-media').createSignedUrl(path, 300);
    if (signError || !data?.signedUrl) return json({ error: '첨부파일 임시 주소를 만들지 못했습니다.' }, 500);
    return json({ signed_url: data.signedUrl, expires_in: 300 });
  }

  if (action === 'detail') {
    const { data: analysis, error } = await db.from('as_ai_analyses').select(
      'id,user_id,input_payload,status,result,model,created_at,completed_at,error_message,linked_request_id',
    ).eq('id', id).maybeSingle();
    if (error) return json({ error: 'AI 분석 상세를 조회하지 못했습니다.' }, 500);
    if (!analysis) return json({ error: 'AI 분석 기록을 찾을 수 없습니다.' }, 404);

    const homeId = typeof analysis.input_payload?.home_id === 'string' ? analysis.input_payload.home_id : null;
    const [{ data: profiles, error: profileError }, { data: media, error: mediaError }, { data: request, error: requestError }, homeResult] = await Promise.all([
      db.from('profiles').select('id,display_name,email').eq('id', analysis.user_id),
      db.from('as_ai_media').select('sort_order,path,mime_type,bytes,duration_seconds').eq('analysis_id', id).order('sort_order'),
      db.from('estimate_requests').select('id,status,created_at,preferred_store_user_id,assigned_store_user_id,preferred_staff_user_id,assigned_staff_user_id').eq('ai_analysis_id', id).maybeSingle(),
      homeId ? db.from('user_homes').select('id,name,road_address,jibun_address,detail_address,zonecode,building_name,building_type,area_sqm,area_pyeong,building_year').eq('id', homeId).eq('user_id', analysis.user_id).maybeSingle() : Promise.resolve({ data: null, error: null }),
    ]);
    if (profileError || mediaError || requestError || homeResult.error) return json({ error: 'AI 분석의 상세 연결 정보를 조회하지 못했습니다.' }, 500);

    let estimateRequest: Record<string, any> | null = request;
    if (request) {
      const storeId = request.assigned_store_user_id || request.preferred_store_user_id;
      const staffId = request.assigned_staff_user_id || request.preferred_staff_user_id;
      const [{ data: store }, { data: staff }] = await Promise.all([
        storeId ? db.from('profiles').select('id,display_name,email').eq('id', storeId).maybeSingle() : Promise.resolve({ data: null }),
        staffId ? db.from('store_staff_members').select('staff_user_id,display_name,position').eq('staff_user_id', staffId).maybeSingle() : Promise.resolve({ data: null }),
      ]);
      estimateRequest = { ...request, store: store ?? null, staff: staff ?? null };
    }

    return json({
      detail: {
        ...analysis,
        user: profileMap(profiles).get(analysis.user_id) ?? null,
        media: media ?? [], media_count: (media ?? []).length,
        estimate_request_id: request?.id ?? analysis.linked_request_id ?? null,
        estimate_request: estimateRequest,
        home: homeResult.data ?? null,
      },
    });
  }

  return json({ error: '지원하지 않는 작업입니다.', code: 'UNSUPPORTED_ACTION' }, 400);
});
