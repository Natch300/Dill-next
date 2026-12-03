-- Run after 006. Keep completed games and release courts from retired modes.
begin;

lock table public.club_state in exclusive mode;

create function public.reject_retired_court_invite() returns trigger language plpgsql set search_path='' as $$
begin
  if new.play_mode in ('mixer', 'challenge') and not new.revoked then
    raise exception 'This play mode has been retired';
  end if;
  return new;
end $$;

create trigger reject_retired_court_invite before insert or update of play_mode, revoked on public.club_invites
for each row execute function public.reject_retired_court_invite();
revoke all on function public.reject_retired_court_invite() from public, anon, authenticated;

update public.club_invites set revoked = true
where play_mode in ('mixer', 'challenge') and not revoked;

create or replace function public.create_court_invite(p_club uuid, p_court uuid, p_mode text, p_hours int default 12)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  token text = replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  expiry timestamptz;
  st public.club_state;
  event uuid;
begin
  if not public.is_organizer(p_club) then raise exception 'Organizer access required' using errcode='42501'; end if;
  if p_mode in ('mixer', 'challenge') then raise exception 'This play mode has been retired'; end if;
  if p_court is null or p_mode is null or p_mode not in ('open', 'tournament')
    or p_hours is null or p_hours not between 1 and 168 then raise exception 'Invalid court invitation'; end if;
  select * into st from public.club_state where club_id = p_club for share;
  if not exists (
    select 1 from jsonb_array_elements(st.payload->'courts') c
    where c->>'id' = p_court::text and c->>'status' <> 'closed'
  ) then raise exception 'Choose an open court'; end if;
  if p_mode = 'tournament' then
    event = (st.payload#>>'{tournament,id}')::uuid;
    if event is null then raise exception 'Create a tournament before sharing a court link'; end if;
  end if;
  expiry = now() + make_interval(hours => p_hours);
  insert into public.club_invites(club_id, session_id, token_hash, role, expires_at, court_id, play_mode, event_id)
  values(p_club, (st.payload#>>'{session,id}')::uuid,
    encode(sha256(convert_to(token, 'UTF8')), 'hex'), 'guest', expiry, p_court, p_mode, event);
  return jsonb_build_object('token', token, 'expires_at', expiry, 'court_id', p_court,
    'play_mode', p_mode, 'event_id', event);
end $$;

with retired_states as (
  select club_id, payload,
    array(
      select m->>'id' from jsonb_array_elements(payload->'matches') m
      where m->>'mode' in ('mixer', 'challenge')
        and (m->>'courtId' is not null or coalesce(m->>'status', '') not in ('final', 'cancelled'))
    ) as retired_matches
  from public.club_state
)
update public.club_state st set
  payload = previous.payload || jsonb_build_object(
    'mixer', '[]'::jsonb,
    'challenge', '[]'::jsonb,
    'courts', (
      select jsonb_agg(case when c->>'matchId' = any(previous.retired_matches)
        then c || '{"matchId":null,"status":"available"}'::jsonb else c end order by position)
      from jsonb_array_elements(previous.payload->'courts') with ordinality as courts(c, position)
    ),
    'matches', (
      select coalesce(jsonb_agg(case when m->>'id' = any(previous.retired_matches)
        then m || '{"courtId":null}'::jsonb || case when m->>'status' = 'final' then '{}'::jsonb
          else '{"status":"cancelled"}'::jsonb end
        else m end order by position), '[]'::jsonb)
      from jsonb_array_elements(previous.payload->'matches') with ordinality as matches(m, position)
    )
  ),
  version = st.version + 1,
  updated_at = now()
from retired_states previous
where st.club_id = previous.club_id
  and (previous.payload->'mixer' <> '[]'::jsonb or previous.payload->'challenge' <> '[]'::jsonb
    or cardinality(previous.retired_matches) > 0);

create function public.reject_retired_play() returns trigger language plpgsql set search_path='' as $$
begin
  if new.payload->'mixer' <> '[]'::jsonb or new.payload->'challenge' <> '[]'::jsonb
    or exists (
      select 1 from jsonb_array_elements(new.payload->'matches') m
      where m->>'mode' in ('mixer', 'challenge')
        and (m->>'courtId' is not null or coalesce(m->>'status', '') not in ('final', 'cancelled'))
    ) then
    raise exception 'Social Mixer and Challenge Court have been retired';
  end if;
  return new;
end $$;

create trigger reject_retired_play before insert or update of payload on public.club_state
for each row execute function public.reject_retired_play();
revoke all on function public.reject_retired_play() from public, anon, authenticated;

commit;
