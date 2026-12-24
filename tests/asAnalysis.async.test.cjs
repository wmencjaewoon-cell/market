const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const { test } = require('node:test');
const ts = require('typescript');

const read = relative => readFileSync(path.resolve(__dirname, '..', relative), 'utf8');

function clientHarness(invoke) {
  const filename = path.resolve(__dirname, '../lib/asAnalysis.ts');
  const compiled = ts.transpileModule(readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const loaded = new Module(filename, module);
  loaded.require = name => {
    if (name === './supabase') return { supabase: { functions: { invoke } } };
    if (name === './mediaUpload') return {};
    if (name === '../supabase/functions/_shared/asAnalysis') return {};
    throw new Error(`Unexpected runtime import: ${name}`);
  };
  loaded._compile(compiled.outputText, filename);
  return loaded.exports;
}

test('analyze Edge Function returns processing after a 202 background acceptance', () => {
  const source = read('supabase/functions/analyze-as-issue/index.ts');
  assert.match(source, /\/analyze-supabase\/start/);
  assert.match(source, /backendResponse\.status !== 202/);
  assert.match(source, /return json\(\{ analysis: publicRecord\(row\) \}\)/);
  assert.doesNotMatch(source, /145000|105000/);
  assert.doesNotMatch(source, /backendData\.result/);
});

test('callback applies safety policy before atomic completion and rejects public callers', () => {
  const source = read('supabase/functions/complete-as-ai-analysis/index.ts');
  const safety = source.indexOf('applyAsSafetyPolicy(');
  const completion = source.search(/db\.rpc\(\s*'complete_as_ai_analysis'/);
  assert.ok(safety > 0 && completion > safety);
  assert.match(source, /X-WMENC-AI-SECRET/);
  assert.match(source, /fail_as_ai_analysis/);
});

test('async lease stays exclusive beyond 125 seconds without changing completed-only quota', () => {
  const source = read('supabase/migrations/20261102000000_as_ai_async_processing.sql');
  assert.match(source, /interval '10 minutes'/);
  assert.match(source, /a\.lease_id is distinct from p_lease/);
  assert.match(source, /status = 'completed' and completed_at > now\(\) - interval '24 hours'\) >= 5/);
  assert.match(source, /revoke all on function public\.fail_as_ai_analysis.*authenticated/);
});

test('client polls processing every interval and returns the completed record', async () => {
  let calls = 0;
  const completed = { id: 'analysis-id', status: 'completed', result: { issue_area: '수전' }, error_message: null };
  const client = clientHarness(async (_name, options) => {
    assert.equal(options.body.action, 'status');
    calls += 1;
    return { data: { analysis: calls < 3 ? { ...completed, status: 'processing', result: null } : completed }, error: null };
  });
  const result = await client.pollAnalysisUntilComplete('analysis-id', { intervalMs: 250, timeoutMs: 2000 });
  assert.equal(result.status, 'completed');
  assert.equal(calls, 3);
});

test('client shows stored failures and a polling timeout never marks the analysis failed', async () => {
  const failed = clientHarness(async () => ({
    data: { analysis: { id: 'analysis-id', status: 'failed', result: null, error_message: '모델 처리 실패' } }, error: null,
  }));
  await assert.rejects(failed.pollAnalysisUntilComplete('analysis-id', { intervalMs: 250, timeoutMs: 500 }), /모델 처리 실패/);

  const processing = clientHarness(async () => ({
    data: { analysis: { id: 'analysis-id', status: 'processing', result: null, error_message: null } }, error: null,
  }));
  await assert.rejects(
    processing.pollAnalysisUntilComplete('analysis-id', { intervalMs: 250, timeoutMs: 500 }),
    error => error instanceof processing.AsAnalysisPollingTimeoutError && /계속 진행 중/.test(error.message),
  );
});
