begin;

create index if not exists as_ai_analyses_user_created_idx
  on public.as_ai_analyses (user_id, created_at desc, id desc);

-- 관리자 Edge Function이 사용자별 전체 분석 횟수를 페이지 단위로 읽는다.
-- 앱 사용자는 직접 실행할 수 없고, 호출 전 Edge Function에서 관리자 권한을 다시 확인한다.
create or replace function public.admin_list_as_ai_users(
  p_offset integer default 0,
  p_limit integer default 30
)
returns table (
  user_id uuid,
  analysis_count bigint,
  completed_count bigint,
  failed_count bigint,
  inquiry_count bigint,
  latest_at timestamptz
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select
    analysis.user_id,
    count(*)::bigint as analysis_count,
    count(*) filter (where analysis.status = 'completed')::bigint as completed_count,
    count(*) filter (where analysis.status = 'failed')::bigint as failed_count,
    count(*) filter (
      where analysis.linked_request_id is not null
        or exists (
          select 1
          from public.estimate_requests request
          where request.ai_analysis_id = analysis.id
        )
    )::bigint as inquiry_count,
    max(analysis.created_at) as latest_at
  from public.as_ai_analyses analysis
  group by analysis.user_id
  order by max(analysis.created_at) desc, analysis.user_id
  offset greatest(coalesce(p_offset, 0), 0)
  limit greatest(least(coalesce(p_limit, 30), 51), 1);
$$;

revoke all on function public.admin_list_as_ai_users(integer, integer) from public, anon, authenticated;
grant execute on function public.admin_list_as_ai_users(integer, integer) to service_role;

commit;
