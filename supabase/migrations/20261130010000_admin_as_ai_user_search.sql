begin;

create index if not exists as_ai_analyses_user_created_idx
  on public.as_ai_analyses (user_id, created_at desc, id desc);

-- Search and sort the account totals before paging. Only the administrator Edge Function calls this.
create or replace function public.admin_search_as_ai_users(
  p_search text,
  p_sort text,
  p_offset integer,
  p_limit integer
)
returns table (
  user_id uuid,
  display_name text,
  email text,
  analysis_count bigint,
  completed_count bigint,
  failed_count bigint,
  inquiry_count bigint,
  latest_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  with search_term as (
    select lower(left(btrim(coalesce(p_search, '')), 120)) as value
  ),
  account_totals as (
    select
      analysis.user_id,
      profile.display_name::text,
      profile.email::text,
      count(*) as analysis_count,
      count(*) filter (where analysis.status = 'completed') as completed_count,
      count(*) filter (where analysis.status = 'failed') as failed_count,
      count(*) filter (
        where analysis.linked_request_id is not null
          or exists (
            select 1 from public.estimate_requests request
            where request.ai_analysis_id = analysis.id
          )
      ) as inquiry_count,
      max(analysis.created_at) as latest_at
    from public.as_ai_analyses analysis
    left join public.profiles profile on profile.id = analysis.user_id
    cross join search_term term
    where term.value = ''
      or strpos(analysis.user_id::text, term.value) > 0
      or strpos(lower(coalesce(profile.display_name, '')), term.value) > 0
      or strpos(lower(coalesce(profile.email, '')), term.value) > 0
    group by analysis.user_id, profile.display_name, profile.email
  )
  select account.*
  from account_totals account
  order by
    case when p_sort = 'least_used' then account.analysis_count end asc,
    case when coalesce(p_sort, 'most_used') = 'most_used' then account.analysis_count end desc,
    account.latest_at desc,
    account.user_id asc
  offset greatest(coalesce(p_offset, 0), 0)
  limit greatest(least(coalesce(p_limit, 30), 51), 1);
$$;

revoke all on function public.admin_search_as_ai_users(text, text, integer, integer) from public, anon, authenticated;
grant execute on function public.admin_search_as_ai_users(text, text, integer, integer) to service_role;

notify pgrst, 'reload schema';

commit;
