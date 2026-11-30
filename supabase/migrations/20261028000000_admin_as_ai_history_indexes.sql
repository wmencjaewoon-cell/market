begin;

-- Admin history reads existing rows directly; no copied history table is created.
create index if not exists as_ai_analyses_created_id_idx
  on public.as_ai_analyses (created_at desc, id desc);

create index if not exists as_ai_analyses_status_created_idx
  on public.as_ai_analyses (status, created_at desc);

create index if not exists as_ai_analyses_recommended_action_created_idx
  on public.as_ai_analyses ((result->>'recommended_action'), created_at desc)
  where result is not null;

commit;
