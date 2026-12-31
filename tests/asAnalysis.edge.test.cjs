const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const { test } = require('node:test');
const ts = require('typescript');

const owner = '00000000-0000-4000-8000-000000000001';
const analysisId = '10000000-0000-4000-8000-000000000001';
const input = {
  description: '손잡이가 헐거워요', categories: ['가구/수납'], symptoms: [], safety_answer: 'none', hazards: [],
  consent_version: '2026-09-28', media: [{ mime_type: 'image/jpeg', bytes: 100, duration_seconds: null }],
};

async function withHandler(overrides, callback) {
  const previous = global.Deno;
  const originalFetch = global.fetch;
  global.fetch = async (url, init) => {
    calls.push({ url, headers: init.headers, payload: init.body ? JSON.parse(init.body) : null });
    if (overrides.search) return Response.json({ documents: overrides.search(new URL(url).searchParams.get('query')) });
    return overrides.response ?? Response.json({ accepted: true, analysis_id: analysisId }, { status: 202 });
  };
  let handler;
  const calls = [];
  const environment = { SUPABASE_URL: 'https://test.invalid', SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'service', AS_AI_BACKEND_URL: 'https://core.invalid', AS_AI_BACKEND_SECRET: 'test', AS_AI_CALLBACK_SECRET: 'callback', AS_AI_MODEL: 'test-model', AS_AI_ENABLED: 'true', ...overrides.env };
  const row = { id: analysisId, user_id: owner, status: 'uploading', attempts: 0, result: null, error_message: null, created_at: new Date().toISOString(), input_payload: input, provider_file_names: ['files/private'], ...overrides.record };
  const db = {
    storage: { from: () => ({ createSignedUrl: async path => ({ data: { signedUrl: 'https://test.invalid/' + path } }) }) },
    rpc: async (name, args) => {
      calls.push({ name, args });
      const error = overrides.rpcErrors?.[name] || overrides.rpcError;
      if (error) return { data: null, error: { message: error } };
      return { data: name === 'complete_as_ai_analysis' ? { ...row, status: 'completed', result: args.p_result } : row, error: null };
    },
    from: table => {
      const filters = [];
      const builder = {
        select: () => builder,
        eq: (field, value) => { filters.push([field, value]); return builder; },
        neq: (field, value) => { filters.push([field, 'neq', value]); return builder; },
        not: () => builder,
        limit: () => builder,
        gte: () => builder, lte: () => builder,
        range: (start, end) => ({ data: (overrides.stores ?? []).slice(start, end + 1), error: overrides.storeError }),
        order: () => builder,
        update: values => { calls.push({ table, values, filters }); return builder; },
        then: (resolve, reject) => Promise.resolve({ data: table === 'as_ai_media' ? overrides.media ?? [] : [], error: null }).then(resolve, reject),
        maybeSingle: async () => {
          calls.push({ table, filters });
          if (table === 'user_homes' && overrides.home) return { data: overrides.home };
          if (table === 'profiles') return { data: { status: overrides.status || 'active', role: overrides.role === undefined ? 'admin' : overrides.role }, error: null };
          return { data: overrides.missing ? null : row, error: null };
        },
      };
      return builder;
    },
  };
  const createClient = (_url, key) => key === 'anon'
    ? { auth: { getUser: async () => ({ data: { user: overrides.unauthorized ? null : { id: owner } }, error: null }) } }
    : db;
  const load = filename => {
    const compiled = ts.transpileModule(readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
    const loaded = new Module(filename, module);
    loaded.paths = module.paths;
    const original = loaded.require.bind(loaded);
    loaded.require = name => {
      if (name.startsWith('https://esm.sh/')) return { createClient };
      if (!name.endsWith('.ts')) return original(name);
      const exports = load(path.resolve(path.dirname(filename), name));
      return exports;
    };
    loaded._compile(compiled.outputText, filename);
    return loaded.exports;
  };
  global.Deno = { env: { get: name => environment[name] }, serve: fn => { handler = fn; } };
  try {
    load(path.resolve(__dirname, '../supabase/functions', overrides.nearby ? 'nearby-as-places/index.ts' : overrides.callback ? 'complete-as-ai-analysis/index.ts' : 'analyze-as-issue/index.ts'));
    const invoke = (body, authenticated = true) => handler(new Request('https://test.invalid/function', {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...(authenticated ? { Authorization: 'Bearer test', 'X-WMENC-AI-SECRET': 'callback' } : {}) }, body: JSON.stringify(body),
    }));
    await callback(invoke, calls);
  } finally { global.Deno = previous; global.fetch = originalFetch; }
}

test('AI endpoint rejects absent/invalid authentication and blocked/deleting accounts', async () => {
  await withHandler({}, async (invoke, calls) => { assert.equal((await invoke({ action: 'prepare', id: analysisId, input }, false)).status, 401); assert.equal(calls.length, 0); });
  await withHandler({ unauthorized: true }, async invoke => assert.equal((await invoke({ action: 'prepare', id: analysisId, input })).status, 401));
  for (const status of ['blocked', 'deletion_pending']) await withHandler({ status }, async invoke => assert.equal((await invoke({ action: 'prepare', id: analysisId, input })).status, 403));
});
test('disabled or unconfigured AI fails explicitly without reserving quota or fabricating a report', async () => {
  for (const env of [{ AS_AI_ENABLED: 'false' }, { AS_AI_BACKEND_URL: '' }, { AS_AI_BACKEND_SECRET: '' }]) {
    await withHandler({ env }, async (invoke, calls) => {
      const response = await invoke({ action: 'prepare', id: analysisId, input });
      assert.equal(response.status, 503);
      const data = await response.json();
      assert.equal(data.code, 'AS_AI_UNAVAILABLE'); assert.equal(data.analysis, undefined);
      assert.equal(calls.filter(call => call.name).length, 0);
    });
  }
});
test('admin pilot rejects ordinary users on prepare AND execute without spending quota', async () => {
  for (const role of ['user', 'store', null]) {
    for (const access of [undefined, 'admin', 'PUBLIC', 'invalid']) {
      await withHandler({ role, env: { AS_AI_ACCESS_MODE: access } }, async (invoke, calls) => {
        for (const action of ['prepare', 'analyze']) {
          const response = await invoke({ action, id: analysisId, input, role: 'admin', user_metadata: { role: 'admin' } });
          assert.equal(response.status, 403);
          assert.equal((await response.json()).code, 'AS_AI_ADMIN_ONLY');
        }
        assert.equal(calls.filter(call => call.name).length, 0);
      });
    }
  }
});
test('public rollout requires an explicit server flag and does not bypass the kill switch', async () => {
  await withHandler({ role: 'user', env: { AS_AI_ACCESS_MODE: 'public' } }, async (invoke, calls) => {
    assert.equal((await invoke({ action: 'prepare', id: analysisId, input })).status, 200);
    assert.equal(calls.filter(call => call.name === 'reserve_as_ai_analysis').length, 1);
  });
  await withHandler({ role: 'admin', env: { AS_AI_ENABLED: 'false', AS_AI_ACCESS_MODE: 'admin' } }, async (invoke, calls) => {
    assert.equal((await invoke({ action: 'prepare', id: analysisId, input })).status, 503);
    assert.equal(calls.filter(call => call.name).length, 0);
  });
});
test('pilot restriction does not hide an ordinary user own existing analysis history', async () => {
  await withHandler({ role: 'user' }, async (invoke, calls) => {
    assert.equal((await invoke({ action: 'status', id: analysisId })).status, 200);
    const filters = calls.find(call => call.table === 'as_ai_analyses').filters;
    assert.ok(filters.some(([field, value]) => field === 'user_id' && value === owner));
    assert.equal(calls.filter(call => call.name).length, 0);
  });
});
test('prepare derives owner and paths from authenticated identity, not caller-supplied user/URL', async () => {
  await withHandler({}, async (invoke, calls) => {
    const response = await invoke({ action: 'prepare', id: analysisId, input, user_id: 'attacker', media_url: 'https://attacker.invalid/private' });
    assert.equal(response.status, 200);
    const reserved = calls.find(call => call.name === 'reserve_as_ai_analysis').args;
    assert.equal(reserved.p_user_id, owner);
    assert.equal(reserved.p_media[0].path, `${owner}/${analysisId}/0.jpg`);
    const data = await response.json();
    assert.equal(data.analysis.input_payload, undefined);
    assert.equal(data.analysis.provider_file_names, undefined);
  });
});
test('text-only preparation reserves quota with an empty attachment manifest', async () => {
  await withHandler({}, async (invoke, calls) => {
    const response = await invoke({ action: 'prepare', id: analysisId, input: { ...input, media: [] } });
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).media, []);
    const reserved = calls.find(call => call.name === 'reserve_as_ai_analysis').args;
    assert.equal(reserved.p_user_id, owner);
    assert.deepEqual(reserved.p_media, []);
    assert.equal(reserved.p_input.description, input.description);
  });
});
test('status is owner-scoped and does not leak provider file references', async () => {
  await withHandler({}, async (invoke, calls) => {
    const response = await invoke({ action: 'status', id: analysisId, user_id: 'other-user' });
    assert.equal(response.status, 200);
    const filters = calls.find(call => call.table === 'as_ai_analyses').filters;
    assert.ok(filters.some(([field, value]) => field === 'user_id' && value === owner));
    assert.equal((await response.json()).analysis.provider_file_names, undefined);
  });
  await withHandler({ missing: true }, async invoke => assert.equal((await invoke({ action: 'status', id: analysisId })).status, 404));
});
test('quota errors and malformed input remain explicit failures', async () => {
  await withHandler({ rpcError: 'ANALYSIS_DAILY_LIMIT' }, async invoke => {
    const response = await invoke({ action: 'prepare', id: analysisId, input });
    assert.equal(response.status, 429); assert.match((await response.json()).error, /24시간.*한도/);
  });
  await withHandler({}, async (invoke, calls) => {
    assert.equal((await invoke({ action: 'prepare', id: analysisId, input: { ...input, consent_version: '' } })).status, 400);
    assert.equal((await invoke({ action: 'prepare', id: 'not-a-uuid', input })).status, 400);
    assert.equal(calls.filter(call => call.name).length, 0);
  });
});

test('database failure codes distinguish exhausted analyses from daily quota and busy work', async () => {
  for (const code of ['ANALYSIS_RETRY_LIMIT', 'ANALYSIS_EXPIRED', 'ANALYSIS_DAILY_LIMIT', 'ANALYSIS_RATE_LIMIT', 'ANALYSIS_BUSY', 'ANALYSIS_LEASE_EXPIRED']) {
    for (const action of ['prepare', 'analyze']) {
      await withHandler({ rpcError: `${code}: private-database-detail` }, async (invoke, calls) => {
        const response = await invoke({ action, id: analysisId, input });
        assert.ok([409, 429].includes(response.status));
        const data = await response.json();
        assert.equal(data.code, code);
        assert.doesNotMatch(data.error, /private-database-detail/);
        assert.equal(calls.filter(call => call.name).length, 1, 'failure must not reserve a replacement analysis automatically');
      });
    }
  }
  await withHandler({ rpcError: 'unexpected private-database-detail' }, async invoke => {
    const data = await (await invoke({ action: 'analyze', id: analysisId })).json();
    assert.equal(data.code, 'AS_AI_DATABASE_ERROR');
    assert.doesNotMatch(data.error, /private-database-detail/);
  });
});

const preliminaryAnswer = {
  issue_area: '수납장 손잡이', problem_summary: '고정부가 헐거워졌을 수 있습니다.',
  observations: [], possible_causes: ['고정부의 느슨함'], hazards: [], safety_uncertain: true,
  risk_level: 'unknown', recommended_action: 'needs_more_info', repairability: 'unknown',
  reason: '사진이 없어 상태 확인이 필요합니다.', follow_up_questions: [], limitations: ['외관을 확인하지 못했습니다.'], guide_key: null,
};
test('Core receives signed media and previous answers without home identifiers or addresses', async () => {
  const answer = { value: 'free_text', question: '언제?', label: '어제부터' };
  const media = [...input.media, { mime_type: 'video/mp4', bytes: 99, duration_seconds: 60 }];
  const record = { status: 'processing', input_payload: { ...input, media, home_id: owner,
    clarification_history: [{ ...answer, question: '어디?', label: '오른쪽' }], clarification_answer: answer } };
  await withHandler({ record, media: media.map((item, i) => ({ ...item, path: String(i) })) }, async (invoke, calls) => {
    const response = await invoke({ action: 'analyze', id: analysisId, user_id: 'other' });
    assert.equal((await response.json()).analysis.status, 'processing');
    const { payload } = calls.find(call => call.url === 'https://core.invalid/analyze-supabase/start');
    assert.equal(payload.user_id, owner);
    assert.equal(payload.home_id, undefined);
    assert.equal(payload.media.length, 2);
    assert.equal(payload.description, input.description);
    assert.deepEqual(payload.clarification_history, record.input_payload.clarification_history);
    assert.deepEqual(payload.clarification_answer, answer);
    assert.ok(!calls.some(call => call.name === 'complete_as_ai_analysis'));
  });
});

test('only authenticated, validated callbacks invoke atomic completion', async () => {
  const lease = '20000000-0000-4000-8000-000000000001';
  const record = { status: 'processing', lease_id: lease };
  const raw = { ...preliminaryAnswer, safe_checks: [], professional_checks: [], likely_parts: [], tools: [], parts: [],
    repair_steps: [], stop_conditions: [], clarification: { question: '어디인가요?', options: [
      { value: 'left', label: '왼쪽' }, { value: 'right', label: '오른쪽' }] } };
  const body = { analysis_id: analysisId, user_id: owner, lease_id: lease, raw_result: raw, model: 'test-model' };
  await withHandler({ record, callback: true }, async (invoke, calls) => {
    assert.equal((await invoke(body, false)).status, 401);
    assert.equal((await invoke({ ...body, lease_id: owner })).status, 409);
    await invoke({ ...body, raw_result: {} });
    assert.ok(calls.some(call => call.name === 'fail_as_ai_analysis'));
    assert.equal((await invoke(body)).status, 200);
    const completed = calls.filter(call => call.name === 'complete_as_ai_analysis');
    assert.equal(completed.length, 1);
    assert.equal(completed[0].args.p_result.schema_version, 3);
    assert.equal(completed[0].args.p_result.recommended_action, 'needs_more_info');
    assert.equal(completed[0].args.p_model, 'test-model');
    assert.equal(completed[0].args.p_lease, lease);
  });
});

test('clarification uses the authenticated owner and rejects forged histories or ambiguous answers', async () => {
  await withHandler({}, async (invoke, calls) => {
    const body = { id: analysisId, action: 'clarify', question: '어디?', text: '오른쪽' };
    assert.equal((await invoke({ ...body, value: 'one' })).status, 400);
    assert.equal((await invoke({ action: 'prepare', id: analysisId, input: { ...input,
      clarification_answer: { value: 'one', label: '오른쪽', question: '어디?' } } })).status, 400);
    assert.equal((await invoke(body)).status, 200);
    const call = calls.find(call => call.name === 'reopen_as_ai_analysis_for_clarification');
    assert.equal(call.args.p_user_id, owner);
    assert.equal(call.args.p_text, '오른쪽');
  });
});

test('503, 429 and invalid Core acceptance never invoke quota completion', async () => {
  for (const status of [503, 429, 202]) {
    await withHandler({ record: { input_payload: { ...input, media: [] } }, response: Response.json({}, { status }) }, async (invoke, calls) => {
      const response = await invoke({ action: 'analyze', id: analysisId });
      assert.equal(response.status, 502);
      assert.equal(calls.filter(call => call.name === 'complete_as_ai_analysis').length, 0);
      const failure = calls.find(call => call.values?.status === 'failed');
      assert.ok(failure.filters.some(filter => filter[0] === 'lease_id'));
      assert.ok(failure.filters.some(filter => filter[0] === 'status' && filter[1] === 'neq' && filter[2] === 'completed'));
    });
  }
});
test('saved results are reused without another AI call or completion', async () => {
  await withHandler({ record: { status: 'completed', result: preliminaryAnswer } }, async (invoke, calls) => {
    assert.equal((await invoke({ action: 'analyze', id: analysisId })).status, 200);
    assert.equal(calls.filter(call => call.url || call.name === 'complete_as_ai_analysis').length, 0);
  });
});
test('completion failures return sanitized codes without fabricating a completed answer', async () => {
  for (const [error, status] of [['ANALYSIS_DAILY_LIMIT', 429], ['ANALYSIS_LEASE_EXPIRED', 409], ['private database detail', 409]]) {
    await withHandler({ record: { input_payload: { ...input, description: '가스 냄새', media: [] } }, rpcErrors: { complete_as_ai_analysis: error } }, async (invoke, calls) => {
      const response = await invoke({ action: 'analyze', id: analysisId });
      assert.equal(response.status, status);
      const data = await response.json();
      assert.equal(data.analysis, undefined);
      assert.doesNotMatch(data.error, /private database detail/);
      assert.ok(calls.some(call => call.values?.status === 'failed'));
    });
  }
});

test('prepare blocks exhausted or expired attachment drafts before returning upload paths', async () => {
  for (const [record, code] of [
    [{ status: 'failed', attempts: 2 }, 'ANALYSIS_RETRY_LIMIT'],
    [{ created_at: new Date(Date.now() - 90000000).toISOString() }, 'ANALYSIS_EXPIRED'],
  ]) {
    await withHandler({ record }, async invoke => {
      const response = await invoke({ action: 'prepare', id: analysisId, input });
      assert.equal(response.status, 409);
      const data = await response.json();
      assert.equal(data.code, code);
      assert.equal(data.media, undefined);
    });
  }
  for (const status of ['completed', 'processing']) {
    await withHandler({ record: { status, attempts: 2 } }, async invoke => {
      const response = await invoke({ action: 'prepare', id: analysisId, input });
      assert.equal(response.status, 200, 'completed/busy work must not tell the client to reserve another analysis');
      assert.equal((await response.json()).analysis.status, status);
    });
  }
});

test('resource search uses only safe report items and never forwards private data to public search', async () => {
  const result = { recommended_action: 'self_repair', risk_level: 'low', diy_possible: true,
    hazards: [], safety_uncertain: false, procedure_source: 'ai', issue_area: '수납장',
    tools: [], parts: ['손잡이'], purchase_search: [{ item: '손잡이' }, { item: '위조' }] };
  const request = { action: 'resources', id: analysisId, kind: 'products', item: '손잡이' };
  for (const change of [{ safety_uncertain: true }, { hazards: ['gas'] }, { recommended_action: 'expert_required' }, { risk_level: 'high' }]) {
    await withHandler({ record: { status: 'completed', result: { ...result, ...change } } }, async (invoke, calls) => {
      assert.equal((await invoke(request)).status, 403);
      assert.ok(!calls.some(call => call.url));
    });
  }
  const response = Response.json({ status: 'success', results: [
    { title: '손잡이', product_url: 'https://store.example/item', link_type: 'product_page', link_status: 'verified' },
    { title: '위험', product_url: 'javascript:alert(0)', link_type: 'product_page', link_status: 'verified' },
    { title: '품절', product_url: 'https://store.example/bad', link_type: 'product_page', link_status: 'removed_or_discontinued' },
  ], merchant_search_links: [{ merchant: '판매처', url: 'https://store.example/search' }] });
  await withHandler({ record: { status: 'completed', result }, response }, async (invoke, calls) => {
    assert.equal((await invoke({ ...request, item: '위조' })).status, 403);
    const { resources } = await (await invoke(request)).json();
    assert.deepEqual(resources.map(item => item.title), ['손잡이', '판매처 상품 검색']);
    const call = calls.find(call => call.url);
    assert.equal(call.url, 'https://core.invalid/api/v1/search/products?query=' + encodeURIComponent('손잡이') + '&limit=4');
    assert.deepEqual(call.headers, {});
    assert.ok(calls.find(call => call.table === 'as_ai_analyses').filters.some(([key, value]) => key === 'user_id' && value === owner));
  });
  await withHandler({ record: { status: 'completed', result }, response: Response.json({ status: 'partial', results: [
    { thumbnail_url: 'http://unsafe.invalid', image_url: 'https://img.example/1', source_url: 'https://source.example/item' },
    { image_url: 'https://127.0.0.1/test' },
  ] }) }, async invoke => {
    const { resources } = await (await invoke({ ...request, kind: 'images' })).json();
    assert.equal(resources.length, 1);
    assert.equal(resources[0].image, 'https://img.example/1');
  });
});

test('local hazard referrals use the authenticated home and only server-selected service searches', async () => {
  const options = { nearby: true, home: { latitude: 37, longitude: 127 }, env: { KAKAO_REST_API_KEY: 'mock' } };
  await withHandler(options, async (invoke, calls) => {
    const body = { home_id: owner, policy_hazards: ['gas'], purchase_search: ['ignored'], latitude: 0 };
    assert.equal((await invoke({ ...body, policy_hazards: ['forged'] })).status, 400);
    assert.equal((await invoke(body)).status, 200);
    assert.ok(calls.find(call => call.table === 'user_homes').filters.some(([key, value]) => key === 'user_id' && value === owner));
    const searches = calls.filter(call => call.url).map(call => new URL(call.url).searchParams);
    assert.ok(searches.length);
    assert.ok(searches.every(params => params.get('y') === '37' && params.get('query').includes('가스')));
  });
  await withHandler({ nearby: true, missing: true }, async (invoke, calls) => {
    assert.equal((await invoke({ home_id: owner, policy_hazards: ['gas'] })).status, 403);
    assert.ok(!calls.some(call => call.url));
  });
});

test('callback preserves professional evidence and handles a failed job even without an error message', async () => {
  const lease_id = '20000000-0000-4000-8000-000000000001';
  const raw_result = { ...preliminaryAnswer, recommended_action: 'expert_required', risk_level: 'medium', safety_uncertain: false,
    tools: [], parts: [], repair_steps: [], stop_conditions: [], safe_checks: [], professional_checks: ['결합 상태 확인'],
    likely_parts: ['손잡이'], professional_tools: ['고정구'], repair_overview: ['파손된 고정부 복구'], service_search: ['가구 수리'] };
  const body = { analysis_id: analysisId, user_id: owner, lease_id, raw_result, presentation: { difficulty: 'moderate' } };
  await withHandler({ record: { status: 'processing', lease_id }, callback: true }, async (invoke, calls) => {
    assert.equal((await (await invoke({ ...body, status: 'failed' })).json()).failed, true);
    assert.equal((await invoke(body)).status, 200);
    const completed = calls.filter(call => call.name === 'complete_as_ai_analysis');
    assert.equal(completed.length, 1);
    const saved = completed[0].args.p_result;
    for (const field of ['reason','risk_level','recommended_action','possible_causes','professional_checks','professional_tools','repair_overview','service_search']) {
      assert.deepEqual(saved[field], raw_result[field], field);
    }
    assert.equal(saved.difficulty, 'moderate');
  });
});

test('registered home finds trade listings, excludes unrelated retailers, and keeps supply matches separate', async () => {
  const result = { recommended_action: 'self_repair', issue_area: '가구 손잡이', risk_level: 'low', safety_uncertain: false,
    hazards: [], parts: ['손잡이'], purchase_search: [{ item: '손잡이', store_types: ['철물점'] }], service_search: ['가구 손잡이 수리'] };
  const store = { store_latitude: 37.01, store_longitude: 127, store_category: '가구', store_accepts_inquiries: true };
  const options = { nearby: true, home: { latitude: 37, longitude: 127 }, env: { KAKAO_REST_API_KEY: 'mock' },
    record: { status: 'completed', input_payload: { home_id: owner, safety_answer: 'none' }, result },
    stores: [
      ...Array.from({ length: 300 }, (_, id) => ({ ...store, id, display_name: '무관', store_category: '욕실' })),
      { ...store, id: 'open', display_name: '목공소' }, { ...store, id: 'closed', display_name: '가구 수리', store_accepts_inquiries: false },
    ], search: query => [
      { id: 'retail', x: 127, y: 37, place_name: '가구점', category_name: '매장 > 가구판매점' },
      { id: 'supplies', x: 127, y: 37, place_name: '시장철물', category_name: '쇼핑 > 철물점' },
      { id: 'trade', x: 127.01, y: 37, place_name: '동네가구수리', category_name: '생활 > 수리서비스' },
    ] };
  const body = { analysis_id: analysisId, home_id: owner };
  await withHandler(options, async (invoke, calls) => {
    assert.equal((await invoke({ ...body, home_id: analysisId })).status, 403);
    const data = await (await invoke(body)).json();
    assert.deepEqual(data.internal.map(place => place.id), ['open']);
    assert.deepEqual(data.external.map(place => place.name).sort(), ['동네가구수리', '시장철물'].sort());
    assert.deepEqual(data.external.find(place => place.kind === 'supplies').matched_items, ['손잡이']);
    assert.ok(calls.filter(call => call.url).every(call => new URL(call.url).searchParams.get('y') === '37'));
  });
  await withHandler({ ...options, storeError: true, search: query => query === '가구 수리'
    ? [{ x: 127, y: 37, place_name: '가구수리센터', category_name: '수리' }] : [] }, async invoke => {
    const data = await (await invoke(body)).json();
    assert.ok(data.warning);
    assert.equal(data.external[0].kind, 'service');
  });
});

test('repair search expands only after trade and distance checks and stops at the first relevant ring', async () => {
  const result = { recommended_action: 'expert_required', hazards: [], service_search: ['가구 수리'] };
  const record = { status: 'completed', input_payload: { home_id: owner }, result };
  const place = { x: 127, y: 37.01, place_name: '가구수리', category_name: '생활 > 가구수리' };
  for (const [y, expected] of [[37.01, 3000], [37.04, 5000], [37.07, 10000], [37.15, 20000], [37.22, null]]) {
    const options = { nearby: true, record, home: { latitude: 37, longitude: 127 }, env: { KAKAO_REST_API_KEY: 'mock' },
      search: () => [{ ...place, category_name: '자동차 > 자동차정비' }, { ...place, category_name: '음식점' }, { ...place, y }] };
    await withHandler(options, async (invoke, calls) => {
      const data = await (await invoke({ analysis_id: analysisId, home_id: owner })).json();
      const radii = calls.filter(c => c.url).map(c => Number(new URL(c.url).searchParams.get('radius')));
      assert.deepEqual(radii, [3000, 5000, 10000, 20000].filter(r => r <= (expected ?? 20000)));
      assert.equal(data.external.length, expected ? 1 : 0);
      if (expected) assert.equal(data.external[0].latitude, y);
    });
  }
});

test('step image requests are scoped to a saved step and filter unconnected photos before picking a source', async () => {
  const result = { recommended_action: 'self_repair', risk_level: 'low', diy_possible: true,
    hazards: [], safety_uncertain: false, procedure_source: 'ai', issue_area: '서랍 손잡이', repair_steps: ['서랍 비우기: 내용물을 꺼냅니다.'] };
  const record = { status: 'completed', result };
  const request = { action: 'resources', id: analysisId, kind: 'images', item: '서랍 손잡이 서랍 비우기' };
  const hit = { image_url: 'https://img.example/1', source_url: 'https://source.example/item' };
  const response = Response.json({ status: 'success', results: [
    { ...hit, title: '무관한 사진' }, { ...hit, title: '서랍 손잡이', description: '서랍 비우기' },
  ] });
  await withHandler({ record, response }, async invoke => {
    assert.equal((await invoke({ ...request, item: '서랍 손잡이 분해' })).status, 403);
    const { resources } = await (await invoke(request)).json();
    assert.deepEqual(resources.map(r => r.title), ['서랍 손잡이']);
  });
  await withHandler({ record, response: Response.json({}, { status: 503 }) }, async invoke => {
    const failed = await invoke(request);
    assert.equal(failed.status, 502);
    assert.equal((await failed.json()).resources, undefined);
  });
});

test('a repair word in an unrelated manufacturer name is insufficient even on fallback', async () => {
  const result = { recommended_action: 'expert_required', issue_area: '서랍 손잡이', risk_level: 'low',
    safety_uncertain: false, hazards: [], service_search: ['가구 손잡이 수리'] };
  const record = { status: 'completed', input_payload: { home_id: owner, safety_answer: 'none' }, result };
  await withHandler({ nearby: true, record, home: { latitude: 37, longitude: 127 }, env: { KAKAO_REST_API_KEY: 'mock' },
    search: query => query === '가구 수리' ? [
      { x: 127, y: 37.01, place_name: '소파제작수리공장', category_name: '제조업 > 가구' },
      { x: 127, y: 37.01, place_name: '동네가구수리', category_name: '제조업 > 가구' },
    ] : [] }, async invoke => {
    const data = await (await invoke({ analysis_id: analysisId, home_id: owner })).json();
    assert.deepEqual(data.external.map(p => p.name), ['동네가구수리']);
  });
});

test('one trade expands within the same subject and separates material stores', async () => {
  const result = { recommended_action: 'self_repair', issue_area: '벽지', risk_level: 'low', safety_uncertain: false,
    hazards: [], parts: ['벽지 접착제'], service_search: ['벽지 수리'],
    purchase_search: [{ item: '벽지 접착제', store_types: ['철물점'] }] };
  const record = { status: 'completed', input_payload: { home_id: owner, safety_answer: 'none' }, result };
  await withHandler({ nearby: true, record, home: { latitude: 37, longitude: 127 }, env: { KAKAO_REST_API_KEY: 'mock' },
    search: query => query === '벽지 보수'
      ? [{ x: 127, y: 37.01, place_name: '벽지보수', category_name: '주거 > 수리서비스' }]
      : query === '철물점' ? [{ x: 127, y: 37.01, place_name: '동네철물', category_name: '쇼핑 > 철물점' }] : [],
  }, async invoke => {
    const data = await (await invoke({ analysis_id: analysisId, home_id: owner })).json();
    assert.deepEqual(data.external.map(p => p.kind).sort(), ['service', 'supplies']);
    assert.equal(data.service_radius_m, 3000);
  });
});
