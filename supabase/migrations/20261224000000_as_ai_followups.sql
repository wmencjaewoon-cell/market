begin;

-- The app and callback already emit v3. Keep existing reports readable.
alter table public.as_ai_analyses drop constraint if exists as_ai_analyses_result_schema_check;
alter table public.as_ai_analyses add constraint as_ai_analyses_result_schema_check
  check (status <> 'completed' or (result is not null and coalesce(result->>'schema_version', '') in ('1', '2', '3')));

create or replace function public.complete_as_ai_analysis(p_id uuid, p_user_id uuid, p_lease uuid, p_result jsonb, p_model text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare a public.as_ai_analyses;
begin
  perform pg_advisory_xact_lock(hashtextextended('as-ai:' || p_user_id::text, 0));
  select * into a from public.as_ai_analyses where id = p_id and user_id = p_user_id for update;
  if not found then raise exception 'ANALYSIS_NOT_FOUND'; end if;
  if a.status = 'completed' then return to_jsonb(a); end if;
  if a.status <> 'processing' or a.lease_id is null or a.lease_id is distinct from p_lease
    or a.processing_started_at is null or a.processing_started_at <= now() - interval '10 minutes' then raise exception 'ANALYSIS_LEASE_EXPIRED'; end if;
  if p_result is null or jsonb_typeof(p_result) is distinct from 'object'
    or coalesce(p_result->>'schema_version', '') not in ('1', '2', '3') then raise exception 'INVALID_ANALYSIS_RESULT'; end if;
  if (select count(*) from public.as_ai_analyses where user_id = p_user_id
    and status = 'completed' and completed_at > now() - interval '24 hours') >= 5 then raise exception 'ANALYSIS_DAILY_LIMIT'; end if;
  update public.as_ai_analyses set status = 'completed', result = p_result, model = p_model,
    completed_at = now(), error_message = null where id = p_id returning * into a;
  return to_jsonb(a);
end;
$$;

-- Lock the exact question before replacing the result. A retry must never
-- apply a previous selection to a new card with the same option values.
create or replace function public.reopen_as_ai_analysis_for_clarification(
  p_id uuid, p_user_id uuid, p_question text, p_value text, p_text text
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  a public.as_ai_analyses;
  card jsonb;
  history jsonb;
  answer jsonb;
begin
  perform pg_advisory_xact_lock(hashtextextended('as-ai:' || p_user_id::text, 0));
  select * into a from public.as_ai_analyses where id = p_id and user_id = p_user_id for update;
  if not found then raise exception 'ANALYSIS_NOT_FOUND'; end if;
  if a.created_at < now() - interval '1 day' then raise exception 'ANALYSIS_EXPIRED'; end if;
  card := a.result->'clarification';
  if a.status <> 'completed' or a.linked_request_id is not null
    or a.result->>'recommended_action' is distinct from 'needs_more_info'
    or nullif(p_question, '') is null or card->>'question' is distinct from p_question then
    raise exception 'ANALYSIS_CLARIFICATION_NOT_REQUIRED';
  end if;
  history := coalesce(a.input_payload->'clarification_history', '[]'::jsonb);
  if jsonb_typeof(a.input_payload->'clarification_answer') = 'object' then
    history := history || jsonb_build_array(a.input_payload->'clarification_answer');
  end if;
  if jsonb_array_length(history) >= 5 or exists (
    select 1 from jsonb_array_elements(history) h where h->>'question' = p_question
  ) then raise exception 'ANALYSIS_CLARIFICATION_NOT_REQUIRED'; end if;

  if p_text is not null and p_value is null and length(trim(p_text)) between 1 and 120 then
    answer := jsonb_build_object('value', 'free_text', 'label', trim(p_text));
  elsif p_value is not null and p_text is null then
    select opt into answer from jsonb_array_elements(card->'options') opt where opt->>'value' = p_value;
  end if;
  if answer is null then raise exception 'INVALID_CLARIFICATION_OPTION'; end if;
  answer := answer || jsonb_build_object('question', p_question);

  -- Reuse the original manifest, owner, age and rate-limit timestamp.
  update public.as_ai_analyses set
    input_payload = input_payload || jsonb_build_object('clarification_history', history, 'clarification_answer', answer),
    status = 'uploading', attempts = 0, result = null, lease_id = null,
    completed_at = null, error_message = null, model = null
    where id = p_id returning * into a;
  return to_jsonb(a);
end;
$$;

revoke all on function public.reopen_as_ai_analysis_for_clarification(uuid,uuid,text,text,text) from public, anon, authenticated;
grant execute on function public.reopen_as_ai_analysis_for_clarification(uuid,uuid,text,text,text) to service_role;
notify pgrst, 'reload schema';
commit;
