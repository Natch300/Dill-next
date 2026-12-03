-- Run after 001 and 002. Retains legacy club records but removes their role in the new UI.
-- Open Play needs no account. Optional sharing uses an anonymous Auth session;
-- optional history uses a separate, non-anonymous account.
begin;
create table if not exists public.shared_play_sessions (
  club_id uuid primary key references public.clubs on delete cascade,
  organizer_id uuid not null references auth.users on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.shared_play_sessions enable row level security;
revoke all on public.shared_play_sessions from anon,authenticated;

create or replace function public.start_open_play(p_payload jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare cid uuid=(p_payload#>>'{session,id}')::uuid; st public.club_state;
begin
  if auth.uid() is null then raise exception 'A temporary browser session is required'; end if;
  if cid is null or octet_length(p_payload::text)>5000000 then raise exception 'Invalid session'; end if;
  -- Lock by session identity to make a retry safe even after a lost network response.
  perform pg_advisory_xact_lock(hashtextextended(cid::text,0));
  if exists(select 1 from public.clubs where id=cid) then
    if not exists(select 1 from public.shared_play_sessions where club_id=cid and organizer_id=auth.uid()) then raise exception 'Session belongs to another organizer'; end if;
    select * into st from public.club_state where club_id=cid;
    return jsonb_build_object('club_id',cid,'payload',st.payload,'version',st.version);
  end if;
  if (select count(*) from public.shared_play_sessions where organizer_id=auth.uid() and created_at>now()-interval '24 hours')>=20 then raise exception 'Daily shared session limit reached'; end if;
  perform public.validate_club(p_payload);
  insert into public.clubs(id,name) values(cid,left(coalesce(p_payload#>>'{session,title}','Open Play'),100));
  insert into public.club_members(club_id,user_id,role) values(cid,auth.uid(),'organizer');
  insert into public.shared_play_sessions(club_id,organizer_id) values(cid,auth.uid());
  insert into public.club_state(club_id,payload,version) values(cid,p_payload,1);
  return jsonb_build_object('club_id',cid,'payload',p_payload,'version',1);
end $$;
revoke all on function public.start_open_play(jsonb) from public,anon;
grant execute on function public.start_open_play(jsonb) to authenticated;

create table if not exists public.event_history (
  user_id uuid not null references auth.users on delete cascade,
  event_id uuid not null,
  title text not null check(length(title) between 1 and 100),
  saved_at timestamptz not null default now(),
  summary jsonb not null,
  snapshot jsonb not null check(octet_length(snapshot::text)<=5000000),
  primary key(user_id,event_id)
);
alter table public.event_history enable row level security;
revoke all on public.event_history from anon,authenticated;
grant select,insert,update on public.event_history to authenticated;
-- Anonymous play identities cannot store account history.
create or replace function public.is_history_user() returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select 1 from auth.users where id=auth.uid() and not coalesce(is_anonymous,false));
$$;
revoke all on function public.is_history_user() from public,anon;
grant execute on function public.is_history_user() to authenticated;
create policy history_owner on public.event_history for all to authenticated
using(user_id=auth.uid() and public.is_history_user())
with check(user_id=auth.uid() and public.is_history_user());
commit;
