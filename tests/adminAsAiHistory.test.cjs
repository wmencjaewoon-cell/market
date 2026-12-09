/* global __dirname */
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const ts = require('typescript');

function compileSource(filename) {
  return ts.transpileModule(readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
}

function harness(response, error = null) {
  const calls = [];
  const supabase = {
    functions: {
      async invoke(name, options) {
        calls.push({ name, body: options.body, signal: options.signal });
        return { data: response, error };
      },
    },
  };
  const filename = path.resolve(__dirname, '../lib/adminAsAiHistory.ts');
  const loaded = new Module(filename, module);
  loaded.require = name => {
    assert.equal(name, './supabase');
    return { supabase };
  };
  loaded._compile(compileSource(filename), filename);
  return { api: loaded.exports, calls };
}

test('requests account totals with the search and sort applied to every page', async () => {
  const expected = { users: [], has_more: false };
  const { api, calls } = harness(expected);
  const signal = new AbortController().signal;
  assert.equal(await api.fetchAdminAsAiUsers({ search: '  김수리  ', sort: 'least_used', offset: 30, signal }), expected);
  assert.deepEqual(calls, [{
    name: 'admin-as-ai-history',
    body: { action: 'search-users', search: '김수리', sort: 'least_used', offset: 30, limit: 30 },
    signal,
  }]);
});

test('requests one user AI conversation history without exposing service credentials', async () => {
  const expected = { user_id: 'user-id', user: null, total: 0, items: [], has_more: false };
  const { api, calls } = harness(expected);
  assert.equal(await api.fetchAdminAsAiUserHistory('user-id', 60), expected);
  assert.deepEqual(calls, [{
    name: 'admin-as-ai-history',
    body: { action: 'user-history', user_id: 'user-id', offset: 60, limit: 30 },
    signal: undefined,
  }]);
});

test('recognizes an older deployed function without changing detail validation errors', async () => {
  const oldServer = () => harness(null, {
    message: 'Function returned a non-2xx status code',
    context: Response.json({ error: '분석 ID가 올바르지 않습니다.' }, { status: 400 }),
  }).api;
  await assert.rejects(oldServer().fetchAdminAsAiUsers(), /서버 업데이트가 필요합니다/);
  await assert.rejects(oldServer().fetchAdminAsAiUserHistory('user-id'), /서버 업데이트가 필요합니다/);
  await assert.rejects(oldServer().fetchAdminAsAiDetail('bad-id'), /분석 ID가 올바르지 않습니다/);
});

const viewerId = '00000000-0000-4000-8000-000000000001';
const lowId = '00000000-0000-4000-8000-00000000000a';
const highId = '00000000-0000-4000-8000-00000000000b';

function edgeHarness({ role = 'admin', rpcError = null } = {}) {
  let handler;
  const calls = [];
  const env = { SUPABASE_URL: 'https://test.invalid', SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'service' };
  const db = {
    from(table) {
      assert.equal(table, 'profiles');
      const builder = {
        select: () => builder,
        eq(column, value) {
          assert.deepEqual([column, value], ['id', viewerId]);
          return builder;
        },
        maybeSingle: async () => ({ data: { role, status: 'active' }, error: null }),
      };
      return builder;
    },
    async rpc(name, args) {
      calls.push({ name, args: { ...args } });
      return {
        data: [
          { user_id: lowId, display_name: '김수리', email: null, analysis_count: '1', completed_count: '1', failed_count: '0', inquiry_count: '0', latest_at: '2026-11-27T01:00:00Z' },
          { user_id: highId, display_name: '김현장', email: null, analysis_count: '3', completed_count: '2', failed_count: '1', inquiry_count: '1', latest_at: '2026-11-28T01:00:00Z' },
        ],
        error: rpcError,
      };
    },
  };
  runInNewContext(compileSource(path.resolve(__dirname, '../supabase/functions/admin-as-ai-history/index.ts')), {
    Response,
    exports: {},
    Deno: { env: { get: name => env[name] }, serve: fn => { handler = fn; } },
    require(name) {
      assert.ok(name.startsWith('https://esm.sh/@supabase/supabase-js@'));
      return {
        createClient: (_url, key) => key === 'anon'
          ? { auth: { getUser: async () => ({ data: { user: { id: viewerId } }, error: null }) } }
          : db,
      };
    },
  });
  const invoke = body => handler(new Request('https://test.invalid/admin-as-ai-history', {
    method: 'POST',
    headers: { Authorization: 'Bearer test', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }));
  return { invoke, calls };
}

test('the account search action pages grouped rows and requires administrator authorization', async () => {
  const request = { action: 'search-users', search: ' 김 ', sort: 'least_used', offset: 30, limit: 1 };
  const { invoke, calls } = edgeHarness();
  const response = await invoke(request);
  assert.equal(response.status, 200);
  const { users, has_more } = await response.json();
  assert.equal(has_more, true);
  assert.deepEqual(users.map(user => [user.user_id, user.user.display_name, user.analysis_count]), [[lowId, '김수리', 1]]);
  assert.deepEqual(calls, [{
    name: 'admin_search_as_ai_users',
    args: { p_search: '김', p_sort: 'least_used', p_offset: 30, p_limit: 2 },
  }]);

  const nonAdmin = edgeHarness({ role: 'user' });
  assert.equal((await nonAdmin.invoke(request)).status, 403);
  assert.equal(nonAdmin.calls.length, 0);
});

test('the Edge Function distinguishes missing SQL from unknown actions and invalid detail IDs', async () => {
  const { invoke } = edgeHarness({ rpcError: { code: 'PGRST202' } });
  const missing = await invoke({ action: 'search-users' });
  assert.equal(missing.status, 503);
  assert.match((await missing.json()).error, /DB 업데이트가 필요합니다/);
  const unsupported = await invoke({ action: 'unknown' });
  assert.equal((await unsupported.json()).code, 'UNSUPPORTED_ACTION');
  const detail = await invoke({ action: 'detail' });
  assert.equal(detail.status, 400);
  assert.match((await detail.json()).error, /분석 ID/);
});

const sqlModules = process.env.AS_SQL_TEST_MODULES;
test('database account search and usage sort operate across stored history before paging', { skip: !sqlModules }, async () => {
  const { PGlite } = require(path.join(sqlModules, '@electric-sql/pglite'));
  const db = new PGlite();
  try {
    const noProfile = '00000000-0000-4000-8000-00000000000c';
    const migration = readFileSync(path.resolve(__dirname, '../supabase/migrations/20261130010000_admin_as_ai_user_search.sql'), 'utf8');
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role;
      create table public.profiles (id uuid primary key, display_name text, email text);
      create table public.estimate_requests (id bigint primary key, ai_analysis_id uuid unique);
      create table public.as_ai_analyses (
        id uuid primary key, user_id uuid not null, status text not null,
        created_at timestamptz not null, linked_request_id bigint
      );
    `);
    await db.query('insert into profiles values ($1,$2,$3), ($4,$5,$6), ($7,$8,$9)', [
      lowId, '김수리', 'one@example.invalid', highId, '김현장', 'busy@example.invalid', viewerId, '미사용', null,
    ]);
    for (const [index, id, status] of [
      [1, lowId, 'completed'], [2, highId, 'completed'], [3, highId, 'completed'], [4, highId, 'failed'],
      [5, noProfile, 'completed'],
    ]) {
      await db.query('insert into as_ai_analyses values ($1,$2,$3,$4,null)', [
        `10000000-0000-4000-8000-${String(index).padStart(12, '0')}`, id, status,
        `2026-11-2${index}T01:00:00Z`,
      ]);
    }
    await db.exec(migration);
    const query = async (search, sort = 'most_used', offset = 0, limit = 30) => (
      await db.query('select * from public.admin_search_as_ai_users($1,$2,$3,$4)', [search, sort, offset, limit])
    ).rows.map(row => [row.user_id, Number(row.analysis_count)]);
    const { rows: [grants] } = await db.query(`
      select has_function_privilege('authenticated', 'public.admin_search_as_ai_users(text,text,integer,integer)', 'EXECUTE') as ordinary_user
    `);
    assert.equal(grants.ordinary_user, false);
    await db.exec('set role service_role');
    assert.deepEqual(await query(''), [[highId, 3], [noProfile, 1], [lowId, 1]]);
    assert.deepEqual(await query('김', 'least_used'), [[lowId, 1], [highId, 3]]);
    assert.deepEqual(await query('김', 'most_used', 1, 1), [[lowId, 1]]);
    assert.deepEqual(await query('00000000000A'), [[lowId, 1]]);
    assert.deepEqual(await query('BUSY@EXAMPLE'), [[highId, 3]]);
    assert.deepEqual(await query('%_'), []);
    assert.deepEqual(await query('미사용'), []);
  } finally {
    await db.close();
  }
});
