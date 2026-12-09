begin;

-- Install the failure callback RPC with the existing async lease checks.
create or replace function public.fail_as_ai_analysis(p_id uuid, p_user_id uuid, p_lease uuid, p_error text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare a public.as_ai_analyses;
begin
  perform pg_advisory_xact_lock(hashtextextended('as-ai:' || p_user_id::text, 0));
  select * into a from public.as_ai_analyses where id = p_id and user_id = p_user_id for update;
  if not found then raise exception 'ANALYSIS_NOT_FOUND'; end if;
  if a.status = 'completed' then return to_jsonb(a); end if;
  if a.status <> 'processing' or a.lease_id is null or a.lease_id is distinct from p_lease
    or a.processing_started_at is null or a.processing_started_at <= now() - interval '10 minutes' then raise exception 'ANALYSIS_LEASE_EXPIRED'; end if;
  update public.as_ai_analyses set status = 'failed', error_message = left(nullif(trim(p_error), ''), 500)
    where id = p_id returning * into a;
  return to_jsonb(a);
end;
$$;

revoke all on function public.fail_as_ai_analysis(uuid, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.fail_as_ai_analysis(uuid, uuid, uuid, text) to service_role;

notify pgrst, 'reload schema';

commit;
