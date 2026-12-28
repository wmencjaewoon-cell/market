import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4';
import { applyAsSafetyPolicy, parseAnalysisInput, type AsGuide } from '../_shared/asAnalysis.ts';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const json = (body: unknown, status = 200) => Response.json(body, {
  status, headers: { 'Cache-Control': 'no-store' },
});

async function secretMatches(provided: string, expected: string) {
  const digest = async (value: string) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
  const [left, right] = await Promise.all([digest(provided), digest(expected)]);
  let difference = left.length ^ right.length;
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    difference |= (left[index] ?? 0) ^ (right[index] ?? 0);
  }
  return difference === 0;
}

Deno.serve(async req => {
  if (req.method !== 'POST') return json({ error: 'POST 요청만 지원합니다.' }, 405);
  const expectedSecret = Deno.env.get('AS_AI_CALLBACK_SECRET') ?? '';
  const providedSecret = req.headers.get('X-WMENC-AI-SECRET') ?? '';
  if (!expectedSecret || !providedSecret || !await secretMatches(providedSecret, expectedSecret)) {
    return json({ error: '서버 간 인증에 실패했습니다.' }, 401);
  }

  const url = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !serviceKey) return json({ error: 'callback 서버 설정이 필요합니다.' }, 503);

  let body: Record<string, unknown>;
  try {
    const raw = await req.text();
    if (raw.length > 100000) return json({ error: 'callback payload가 너무 큽니다.' }, 413);
    body = JSON.parse(raw);
  } catch { return json({ error: 'callback payload가 올바르지 않습니다.' }, 400); }

  const analysisId = typeof body.analysis_id === 'string' ? body.analysis_id : '';
  const userId = typeof body.user_id === 'string' ? body.user_id : '';
  const leaseId = typeof body.lease_id === 'string' ? body.lease_id : '';
  const model = typeof body.model === 'string' ? body.model.trim() : '';
  const errorMessage = typeof body.error_message === 'string' ? body.error_message.trim().slice(0, 500) : '';
  if (!uuid.test(analysisId) || !uuid.test(userId) || !uuid.test(leaseId)) {
    return json({ error: '분석, 사용자 또는 lease 번호가 올바르지 않습니다.' }, 400);
  }
  if (model.length > 200) return json({ error: '모델 이름이 올바르지 않습니다.' }, 400);

  const db = createClient(url, serviceKey, { auth: { persistSession: false } });
  if (errorMessage || body.status === 'failed') {
    const { data, error } = await db.rpc('fail_as_ai_analysis', {
      p_id: analysisId, p_user_id: userId, p_lease: leaseId, p_error: errorMessage || 'AI 분석 결과를 생성하지 못했습니다.',
    });
    if (error) return json({ error: '분석 실패 상태를 저장하지 못했습니다.' }, 409);
    return json({ completed: false, failed: true, analysis: data });
  }

  const rawResult = body.raw_result;
  if (!rawResult || typeof rawResult !== 'object' || Array.isArray(rawResult)) {
    return json({ error: 'AI 원본 결과가 올바르지 않습니다.' }, 400);
  }

  const [{ data: analysis, error: analysisError }, { data: guides, error: guidesError }] = await Promise.all([
    db.from('as_ai_analyses').select('id,user_id,status,lease_id,input_payload')
      .eq('id', analysisId).eq('user_id', userId).maybeSingle(),
    db.from('as_repair_guides').select('*').eq('status', 'published')
      .not('reviewed_at', 'is', null).not('reviewed_by', 'is', null),
  ]);
  if (analysisError || !analysis) return json({ error: '분석 기록을 찾을 수 없습니다.' }, 404);
  if (analysis.status === 'completed') return json({ completed: true, duplicate: true });
  if (analysis.status !== 'processing' || analysis.lease_id !== leaseId) {
    return json({ error: '만료되었거나 현재 작업과 일치하지 않는 lease입니다.' }, 409);
  }
  if (guidesError) return json({ error: '검수된 수리 가이드를 조회하지 못했습니다.' }, 500);

  let result;
  try {
    const input = parseAnalysisInput(analysis.input_payload);
    const raw = rawResult as Record<string, unknown>;
    const presentation = raw.presentation ?? body.presentation ?? raw.diagnostics ?? body.diagnostics;
    result = applyAsSafetyPolicy(input, { ...raw, presentation }, (guides ?? []) as AsGuide[]);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'AI 결과 안전 검증에 실패했습니다.';
    const { error: failError } = await db.rpc('fail_as_ai_analysis', {
      p_id: analysisId, p_user_id: userId, p_lease: leaseId, p_error: message.slice(0, 500),
    });
    if (failError) return json({ error: '안전정책 실패 상태를 저장하지 못했습니다.' }, 409);
    return json({ completed: false, failed: true, error: 'AI 결과가 안전정책 검증을 통과하지 못했습니다.' });
  }

  const {
  data: saved,
  error: saveError,
} = await db.rpc(
  'complete_as_ai_analysis',
  {
    p_id:
      analysisId,

    p_user_id:
      userId,

    p_lease:
      leaseId,

    p_result:
      result,

    p_model:
      result.source === 'ai'
        ? model || null
        : null,
  },
);

if (saveError) {
  console.error(
    'complete_as_ai_analysis callback failed',
    {
      analysis_id:
        analysisId,

      lease_id:
        leaseId,

      result_schema_version:
        result.schema_version,

      result_source:
        result.source,

      message:
        saveError.message,

      details:
        saveError.details,

      hint:
        saveError.hint,

      code:
        saveError.code,
    },
  );

  return json(
    {
      error:
        '최종 분석 결과를 저장하지 못했습니다.',

      database_error:
        saveError.message,

      database_code:
        saveError.code,
    },
    409,
  );
}

if (!saved) {
  console.error(
    'complete_as_ai_analysis returned empty result',
    {
      analysis_id:
        analysisId,

      lease_id:
        leaseId,

      result_schema_version:
        result.schema_version,

      result_source:
        result.source,
    },
  );

  return json(
    {
      error:
        '최종 분석 결과를 저장하지 못했습니다.',

      database_error:
        'EMPTY_COMPLETE_RESULT',
    },
    409,
  );
}

return json(
  {
    completed:
      true,

    analysis:
      saved,
  },
);
});
