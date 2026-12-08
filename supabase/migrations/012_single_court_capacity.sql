-- Run after 011. Cap court queues only when the session has multiple courts.
begin;

create or replace function public.validate_court_queues() returns trigger
language plpgsql set search_path='' as $$
declare
  p jsonb = new.payload;
  full_mode text;
  full_court_id text;
  full_court_name text;
begin
  if p ? 'courtCheckIns' and jsonb_typeof(p->'courtCheckIns') is distinct from 'array' then
    raise exception 'Invalid tournament check-ins';
  end if;
  if exists (
    select 1 from jsonb_array_elements(coalesce(p->'courtCheckIns','[]'::jsonb)) e
    where e->>'mode' is distinct from 'tournament'
  ) then raise exception 'Invalid tournament check-in mode'; end if;

  if exists (
    select 1 from public.court_queue_entries(p) e
    where e.play_mode is null or e.play_mode not in ('open','challenge','mixer','tournament')
       or not exists (select 1 from jsonb_array_elements(p->'courts') c where c->>'id' = e.court_id)
       or (e.play_mode = 'tournament' and (e.event_id is null or e.event_id is distinct from p#>>'{tournament,id}'))
       or jsonb_typeof(e.player_ids) is distinct from 'array'
  ) then raise exception 'Invalid court queue scope'; end if;

  if exists (
    select 1 from public.court_queue_entries(p) e
    where jsonb_array_length(e.player_ids) not between 1 and
      case when e.play_mode = 'mixer'
        or (e.play_mode = 'open' and p#>>'{settings,openSize}' = '2')
        or (e.play_mode = 'tournament' and position('doubles' in p#>>'{tournament,division}') = 0) then 1 else 2 end
      or (e.play_mode='challenge' and jsonb_array_length(e.player_ids) <> 2)
  ) then raise exception 'Invalid number of players in court check-in'; end if;

  if exists (
    select 1 from public.court_queue_entries(p) e
    cross join lateral jsonb_array_elements_text(e.player_ids) ids(player_id)
    where not exists (select 1 from jsonb_array_elements(p->'players') player where player->>'id'=ids.player_id)
  ) then raise exception 'Unknown player in court check-in'; end if;

  if exists (
    select 1
    from (
      select play_mode, court_id, player_ids from public.court_queue_entries(p)
      union all
      select 'challenge', null, e->'playerIds' from jsonb_array_elements(p->'challenge') e
      where e->>'courtId' is null
      union all
      select 'mixer', null, jsonb_build_array(e->>'playerId') from jsonb_array_elements(p->'mixer') e
      where e->>'courtId' is null
    ) e
    cross join lateral jsonb_array_elements_text(e.player_ids) ids(player_id)
    group by e.play_mode, ids.player_id having count(*) > 1 and count(e.court_id) > 0
  ) then raise exception 'Player is already checked in for this mode'; end if;

  if jsonb_array_length(p->'courts') > 1 then
    select play_mode, court_id into full_mode, full_court_id from (
      select e.play_mode, e.court_id, ids.player_id
      from public.court_queue_entries(p) e
      cross join lateral jsonb_array_elements_text(e.player_ids) ids(player_id)
      union all
      select m->>'mode', m->>'courtId', ids.player_id
      from jsonb_array_elements(p->'matches') m
      cross join lateral jsonb_array_elements(m->'sides') side
      cross join lateral jsonb_array_elements_text(side->'playerIds') ids(player_id)
      where m->>'courtId' is not null and m->>'status' in ('called','assigned','playing')
    ) players_on_court
    group by play_mode, court_id having count(distinct player_id) > 16
    order by play_mode, court_id limit 1;

    if found then
      if tg_op = 'UPDATE' and jsonb_array_length(old.payload->'courts') = 1 then
        select court->>'name' into full_court_name
        from jsonb_array_elements(p->'courts') court where court->>'id' = full_court_id;
        raise exception 'Reduce % on % to 16 players before adding another court.',
          case full_mode when 'open' then 'Open Play' when 'tournament' then 'Tournament' else full_mode end,
          coalesce(full_court_name, 'the current court');
      end if;
      raise exception 'That court is full. The limit is 16 players.';
    end if;
  end if;

  return new;
end $$;

create or replace function public.read_board(p_token text) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare i public.club_invites; st public.club_state; p jsonb;
begin
  i = public.valid_invite(p_token);
  if auth.uid() is null or not exists (select 1 from public.guest_access where user_id=auth.uid() and invite_id=i.id) then
    raise exception 'Accept the session invitation first' using errcode='42501';
  end if;
  select * into st from public.club_state where club_id=i.club_id;
  p = case when i.court_id is null then public.public_board_projection(st.payload)
    else public.court_board_projection(st.payload, i.court_id, i.play_mode) end;
  return jsonb_build_object('payload', p, 'version', st.version, 'court_id', i.court_id,
    'play_mode', i.play_mode, 'event_id', i.event_id, 'court_count', jsonb_array_length(st.payload->'courts'));
end $$;

commit;
