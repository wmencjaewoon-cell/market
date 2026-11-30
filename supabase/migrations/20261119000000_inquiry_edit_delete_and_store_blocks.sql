-- Inquiry ownership controls, repeat inquiry support, and store-scoped requester blocks.

create table if not exists public.store_inquiry_blocks (
  id bigserial primary key,
  store_user_id uuid not null references public.profiles(id) on delete cascade,
  blocked_user_id uuid not null references public.profiles(id) on delete cascade,
  blocked_by uuid not null references public.profiles(id) on delete cascade default auth.uid(),
  reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint store_inquiry_blocks_no_self check (store_user_id <> blocked_user_id),
  constraint store_inquiry_blocks_store_user_unique unique (store_user_id, blocked_user_id)
);

create index if not exists store_inquiry_blocks_blocked_user_idx
on public.store_inquiry_blocks (blocked_user_id, store_user_id);

alter table public.store_inquiry_blocks enable row level security;

create or replace function public.can_manage_store_inquiries(p_store_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select auth.uid() is not null and (
    exists (
      select 1
      from public.profiles p
      where p.id = auth.uid()
        and p.id = p_store_user_id
        and p.user_type = 'store'
        and coalesce(p.business_verified, false)
        and coalesce(p.status, 'active') = 'active'
    )
    or exists (
      select 1
      from public.store_staff_members m
      join public.profiles store_profile on store_profile.id = m.store_user_id
      where m.staff_user_id = auth.uid()
        and m.store_user_id = p_store_user_id
        and m.role = 'manager'
        and m.status = 'active'
        and store_profile.user_type = 'store'
        and coalesce(store_profile.business_verified, false)
        and coalesce(store_profile.status, 'active') = 'active'
    )
    or exists (
      select 1 from public.profiles admin_profile
      where admin_profile.id = auth.uid()
        and admin_profile.role = 'admin'
        and coalesce(admin_profile.status, 'active') = 'active'
    )
  );
$$;

revoke all on function public.can_manage_store_inquiries(uuid) from public;
grant execute on function public.can_manage_store_inquiries(uuid) to authenticated;

drop policy if exists store_inquiry_blocks_manage_select on public.store_inquiry_blocks;
create policy store_inquiry_blocks_manage_select
on public.store_inquiry_blocks
for select
to authenticated
using (public.can_manage_store_inquiries(store_user_id));

revoke all on public.store_inquiry_blocks from anon, authenticated;
grant select on public.store_inquiry_blocks to authenticated;

create or replace function public.set_store_inquiry_block(
  p_store_user_id uuid,
  p_blocked_user_id uuid,
  p_blocked boolean,
  p_reason text default null
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.can_manage_store_inquiries(p_store_user_id) then
    raise exception '이 가게의 문의 차단 권한이 없습니다.';
  end if;

  if p_blocked_user_id is null or p_blocked_user_id = p_store_user_id then
    raise exception '차단할 사용자를 확인해 주세요.';
  end if;

  if p_blocked then
    insert into public.store_inquiry_blocks (
      store_user_id, blocked_user_id, blocked_by, reason, updated_at
    ) values (
      p_store_user_id, p_blocked_user_id, auth.uid(), nullif(trim(p_reason), ''), now()
    )
    on conflict (store_user_id, blocked_user_id) do update
    set blocked_by = excluded.blocked_by,
        reason = excluded.reason,
        updated_at = now();
  else
    delete from public.store_inquiry_blocks
    where store_user_id = p_store_user_id
      and blocked_user_id = p_blocked_user_id;
  end if;

  return p_blocked;
end;
$$;

revoke all on function public.set_store_inquiry_block(uuid, uuid, boolean, text) from public;
grant execute on function public.set_store_inquiry_block(uuid, uuid, boolean, text) to authenticated;

create or replace function public.inquiry_is_untouched(p_request_id bigint, p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.estimate_requests r
    where r.id = p_request_id
      and r.user_id = p_user_id
      and coalesce(r.status, 'open') = 'open'
  )
  and not exists (
    select 1
    from public.estimate_request_store_statuses s
    where s.estimate_request_id = p_request_id
      and coalesce(s.status, 'new') <> 'new'
  )
  and not exists (
    select 1 from public.estimate_quotes q
    where q.estimate_request_id = p_request_id
  )
  and not exists (
    select 1 from public.chat_rooms c
    where c.estimate_request_id = p_request_id
  );
$$;

revoke all on function public.inquiry_is_untouched(bigint, uuid) from public;

create or replace function public.update_my_inquiry(
  p_request_id bigint,
  p_title text,
  p_category text,
  p_description text,
  p_region text default null,
  p_address text default null,
  p_applicant_name text default null,
  p_applicant_phone text default null,
  p_desired_date text default null,
  p_preferred_contact text default null,
  p_budget text default null
)
returns public.estimate_requests
language plpgsql
security definer
set search_path = public
as $$
declare
  v_request public.estimate_requests%rowtype;
begin
  if auth.uid() is null then
    raise exception '로그인이 필요합니다.';
  end if;

  if nullif(trim(p_title), '') is null
     or nullif(trim(p_category), '') is null
     or nullif(trim(p_description), '') is null then
    raise exception '제목, 분야, 문의 내용을 입력해 주세요.';
  end if;

  select * into v_request
  from public.estimate_requests
  where id = p_request_id and user_id = auth.uid()
  for update;

  if not found then
    raise exception '문의를 찾을 수 없습니다.';
  end if;

  if not public.inquiry_is_untouched(p_request_id, auth.uid()) then
    raise exception '가게에서 처리를 시작한 문의는 수정할 수 없습니다.';
  end if;

  -- jsonb_populate_record keeps the real desired_date column type (text/date) used by the base schema.
  v_request := jsonb_populate_record(v_request, jsonb_build_object(
    'title', trim(p_title),
    'category', trim(p_category),
    'description', trim(p_description),
    'region', nullif(trim(p_region), ''),
    'address', nullif(trim(p_address), ''),
    'applicant_name', nullif(trim(p_applicant_name), ''),
    'applicant_phone', nullif(trim(p_applicant_phone), ''),
    'desired_date', nullif(trim(p_desired_date), ''),
    'preferred_contact', nullif(trim(p_preferred_contact), ''),
    'budget', nullif(trim(p_budget), '')
  ));

  update public.estimate_requests
  set title = v_request.title,
      category = v_request.category,
      description = v_request.description,
      region = v_request.region,
      address = v_request.address,
      applicant_name = v_request.applicant_name,
      applicant_phone = v_request.applicant_phone,
      desired_date = v_request.desired_date,
      preferred_contact = v_request.preferred_contact,
      budget = v_request.budget,
      updated_at = now()
  where id = p_request_id
  returning * into v_request;

  return v_request;
end;
$$;

revoke all on function public.update_my_inquiry(bigint, text, text, text, text, text, text, text, text, text, text) from public;
grant execute on function public.update_my_inquiry(bigint, text, text, text, text, text, text, text, text, text, text) to authenticated;

create or replace function public.delete_my_inquiry(p_request_id bigint)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception '로그인이 필요합니다.';
  end if;

  perform 1 from public.estimate_requests
  where id = p_request_id and user_id = auth.uid()
  for update;

  if not found then
    raise exception '문의를 찾을 수 없습니다.';
  end if;

  if not public.inquiry_is_untouched(p_request_id, auth.uid()) then
    raise exception '가게에서 처리를 시작한 문의는 삭제할 수 없습니다.';
  end if;

  update public.estimate_requests
  set status = 'hidden', updated_at = now()
  where id = p_request_id and user_id = auth.uid();

  return true;
end;
$$;

revoke all on function public.delete_my_inquiry(bigint) from public;
grant execute on function public.delete_my_inquiry(bigint) to authenticated;

create or replace function public.enforce_inquiry_account_and_store_block()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_store_user_id uuid;
  v_status text;
  v_restricted_until timestamptz;
begin
  -- Service-role maintenance is not an end-user submission.
  if auth.uid() is null then
    return new;
  end if;

  if new.user_id is distinct from auth.uid() then
    raise exception '본인 계정으로만 문의할 수 있습니다.';
  end if;

  select coalesce(status, 'active'), restricted_until
  into v_status, v_restricted_until
  from public.profiles
  where id = new.user_id;

  if v_status in ('blocked', 'deletion_pending')
     or (v_status = 'suspended' and (v_restricted_until is null or v_restricted_until > now())) then
    raise exception '이용이 제한된 계정은 문의를 등록할 수 없습니다.';
  end if;

  v_store_user_id := coalesce(new.assigned_store_user_id, new.preferred_store_user_id);
  if v_store_user_id is not null and exists (
    select 1 from public.store_inquiry_blocks b
    where b.store_user_id = v_store_user_id
      and b.blocked_user_id = new.user_id
  ) then
    raise exception '이 가게에 문의할 수 없습니다. 필요하면 관리자에게 문의해 주세요.';
  end if;

  return new;
end;
$$;

drop trigger if exists estimate_requests_account_and_store_block on public.estimate_requests;
create trigger estimate_requests_account_and_store_block
before insert on public.estimate_requests
for each row execute function public.enforce_inquiry_account_and_store_block();

-- Older deployments used an ad-hoc trigger with this exact error message to allow only
-- one active inquiry per store. Remove only that narrowly identified trigger.
do $$
declare
  trigger_row record;
begin
  for trigger_row in
    select t.tgname
    from pg_trigger t
    join pg_class c on c.oid = t.tgrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relname = 'estimate_requests'
      and not t.tgisinternal
      and t.tgname <> 'estimate_requests_account_and_store_block'
      and pg_get_functiondef(t.tgfoid) ilike '%이미 이 가게에 진행 중인 견적문의%'
  loop
    execute format('drop trigger if exists %I on public.estimate_requests', trigger_row.tgname);
  end loop;
end;
$$;

