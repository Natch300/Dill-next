-- Run after 004. Court invitations carry the scope on the server.
begin;

alter table public.club_invites
  add column court_id uuid,
  add column play_mode text,
  add column event_id uuid,
  add constraint valid_court_invite_scope check (
    (court_id is null and play_mode is null and event_id is null)
    or (role = 'guest' and court_id is not null and play_mode is not null
      and play_mode in ('open', 'challenge', 'mixer', 'tournament')
      and (play_mode = 'tournament') = (event_id is not null))
  );

-- Keep the existing JSON state shape. Older entries without a court stay in the
-- unassigned list. Tournament arrivals are separate from bracket entrants.
create function public.court_queue_entries(p jsonb)
returns table(play_mode text, court_id text, event_id text, player_ids jsonb)
language sql immutable set search_path='' as $$
  select 'open', e->>'courtId', null::text, e->'playerIds'
  from jsonb_array_elements(p->'open') e where e->>'courtId' is not null
  union all
  select 'challenge', e->>'courtId', null::text, e->'playerIds'
  from jsonb_array_elements(p->'challenge') e where e->>'courtId' is not null
  union all
  select 'mixer', e->>'courtId', null::text, jsonb_build_array(e->>'playerId')
  from jsonb_array_elements(p->'mixer') e where e->>'courtId' is not null
  union all
  select 'tournament', e->>'courtId', e->>'eventId', e->'playerIds'
  from jsonb_array_elements(coalesce(p->'courtCheckIns', '[]'::jsonb)) e;
$$;

create function public.validate_court_queues() returns trigger
language plpgsql set search_path='' as $$
declare p jsonb = new.payload;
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

  if exists (
    select 1 from (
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
  ) then raise exception 'That court is full. The limit is 16 players.'; end if;

  return new;
end $$;

create trigger check_court_queues
before insert or update of payload on public.club_state
for each row execute function public.validate_court_queues();

create function public.create_court_invite(p_club uuid,p_court uuid,p_mode text,p_hours int default 12)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  token text = replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  expiry timestamptz;
  st public.club_state;
  event uuid;
begin
  if not public.is_organizer(p_club) then raise exception 'Organizer access required' using errcode='42501'; end if;
  if p_court is null or p_mode is null or p_mode not in ('open','challenge','mixer','tournament')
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

create or replace function public.valid_invite(p_token text) returns public.club_invites
language plpgsql stable security definer set search_path='' as $$
declare i public.club_invites;
begin
  select invitation.* into i
  from public.club_invites invitation
  join public.club_state st on st.club_id = invitation.club_id
    and st.payload#>>'{session,id}' = invitation.session_id::text
  where invitation.token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex')
    and not invitation.revoked and invitation.expires_at > now()
    and (invitation.court_id is null or exists (
      select 1 from jsonb_array_elements(st.payload->'courts') c
      where c->>'id' = invitation.court_id::text
    ))
    and (invitation.event_id is null or st.payload#>>'{tournament,id}' = invitation.event_id::text);
  if i.id is null then raise exception 'This session link has expired or been revoked' using errcode='42501'; end if;
  return i;
end $$;

create or replace function public.has_session_access(p_club uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select public.is_organizer(p_club) or exists (
    select 1 from public.guest_access a
    join public.club_invites i on i.id=a.invite_id
    join public.club_revisions r on r.club_id=i.club_id and r.session_id=i.session_id
    join public.club_state st on st.club_id=i.club_id
    where a.user_id=auth.uid() and i.club_id=p_club and not i.revoked and i.expires_at>now()
      and (i.court_id is null or exists (
        select 1 from public.courts c where c.club_id=i.club_id and c.id=i.court_id
      ))
      and (i.event_id is null or i.event_id::text=st.payload#>>'{tournament,id}')
  );
$$;

create or replace function public.accept_invite(p_token text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare i public.club_invites;
begin
  if auth.uid() is null then raise exception 'Sign in anonymously first' using errcode='42501'; end if;
  i = public.valid_invite(p_token);
  insert into public.guest_access values(auth.uid(), i.id) on conflict do nothing;
  return jsonb_build_object('role', i.role, 'club_id', i.club_id, 'court_id', i.court_id,
    'play_mode', i.play_mode, 'event_id', i.event_id);
end $$;

create function public.court_board_projection(p jsonb, p_court uuid, p_mode text) returns jsonb
language plpgsql immutable set search_path='' as $$
declare
  court_matches jsonb;
  needed_ids jsonb;
begin
  select coalesce(jsonb_agg((m - 'scoring') ||
    jsonb_build_object('scoring', (m->'scoring') - 'history')), '[]'::jsonb)
  into court_matches
  from jsonb_array_elements(p->'matches') m
  where m->>'courtId' = p_court::text and m->>'mode' = p_mode;

  select coalesce(jsonb_agg(to_jsonb(player_id)), '[]'::jsonb) into needed_ids from (
    select ids.player_id from public.court_queue_entries(p) e
    cross join lateral jsonb_array_elements_text(e.player_ids) ids(player_id)
    where e.court_id = p_court::text and e.play_mode = p_mode
    union
    select ids.player_id from jsonb_array_elements(court_matches) m
    cross join lateral jsonb_array_elements(m->'sides') side
    cross join lateral jsonb_array_elements_text(side->'playerIds') ids(player_id)
  ) scoped_players;

  return jsonb_build_object(
    'schema', p->'schema', 'session', p->'session', 'settings', p->'settings',
    'round', p->'round',
    'courts', (select coalesce(jsonb_agg(c), '[]'::jsonb) from jsonb_array_elements(p->'courts') c where c->>'id'=p_court::text),
    'players', (select coalesce(jsonb_agg(jsonb_build_object('id', e->'id', 'name', e->'name', 'skill', e->'skill')), '[]'::jsonb)
      from jsonb_array_elements(p->'players') e where needed_ids ? (e->>'id')),
    'matches', court_matches,
    'open', (select coalesce(jsonb_agg(e), '[]'::jsonb) from jsonb_array_elements(p->'open') e where p_mode='open' and e->>'courtId'=p_court::text),
    'challenge', (select coalesce(jsonb_agg(e), '[]'::jsonb) from jsonb_array_elements(p->'challenge') e where p_mode='challenge' and e->>'courtId'=p_court::text),
    'mixer', (select coalesce(jsonb_agg(e), '[]'::jsonb) from jsonb_array_elements(p->'mixer') e where p_mode='mixer' and e->>'courtId'=p_court::text),
    'courtCheckIns', (select coalesce(jsonb_agg(e), '[]'::jsonb) from jsonb_array_elements(coalesce(p->'courtCheckIns','[]'::jsonb)) e
      where p_mode='tournament' and e->>'courtId'=p_court::text),
    'tournament', case when p_mode='tournament' then jsonb_build_object(
      'id', p#>'{tournament,id}', 'name', p#>'{tournament,name}', 'division', p#>'{tournament,division}',
      'status', p#>'{tournament,status}', 'entrants', '[]'::jsonb) end
  );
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
    'play_mode', i.play_mode, 'event_id', i.event_id);
end $$;

create function public.apply_court_guest(i public.club_invites, u uuid, p_action text, p_data jsonb)
returns void language plpgsql security definer set search_path='' as $$
declare
  st public.club_state;
  invitation public.club_invites;
  p jsonb;
  court jsonb;
  queue_key text = case when i.play_mode='tournament' then 'courtCheckIns' else i.play_mode end;
  entries jsonb;
  entry jsonb;
  idx int;
  pname text;
  skill text;
  partner text;
  partner_id uuid;
  ids jsonb;
  remaining jsonb;
  remaining_name text;
  occupied boolean;
begin
  select * into st from public.club_state where club_id=i.club_id for update;
  -- Recheck after locking the session. A simultaneous organizer write may have
  -- changed the court or event while the visitor was waiting for this lock.
  select g.* into invitation from public.club_invites g
  where g.id=i.id and not g.revoked and g.expires_at>now() for share;
  p = st.payload;
  select c into court from jsonb_array_elements(p->'courts') c where c->>'id'=i.court_id::text;
  if invitation.id is null or court is null
     or i.session_id::text is distinct from p#>>'{session,id}'
     or (i.play_mode='tournament' and i.event_id::text is distinct from p#>>'{tournament,id}') then
    raise exception 'This session link has expired or been revoked' using errcode='42501';
  end if;

  entries = coalesce(p->queue_key, '[]'::jsonb);
  select e, ordinality::int-1 into entry, idx
  from jsonb_array_elements(entries) with ordinality q(e, ordinality)
  where case when i.play_mode='mixer' then e->>'playerId'=u::text
    else e->'playerIds' @> jsonb_build_array(u::text) end;
  select exists (
    select 1 from jsonb_array_elements(p->'matches') m
    cross join lateral jsonb_array_elements(m->'sides') side
    where m->>'courtId' is not null
      and case when p_action='join' then i.court_id::text <> m->>'courtId'
        and side->'playerIds' @> jsonb_build_array(u::text)
      else exists (
        select 1 from jsonb_array_elements_text(coalesce(entry->'playerIds', jsonb_build_array(u::text))) ids(player_id)
        where side->'playerIds' @> jsonb_build_array(ids.player_id)
      ) end
  ) into occupied;

  if p_action = 'join' then
    if entry is not null then raise exception 'You are already checked in for this mode'; end if;
    if court->>'status' = 'closed' then raise exception 'This court is closed'; end if;
    if occupied then raise exception 'Finish your current game before joining another court'; end if;
    pname = btrim(p_data->>'name');
    skill = p_data->>'skill';
    partner = btrim(coalesce(p_data->>'partner',''));
    if pname is null or length(pname) not between 1 and 60 or skill is null
      or skill not in ('Beginner','Intermediate','Advanced') or length(partner)>60 then
      raise exception 'Enter a valid name and skill level';
    end if;
    if i.play_mode='challenge' and partner='' then raise exception 'Enter both players for Challenge Court'; end if;
    if partner<>'' and (
      i.play_mode='mixer' or (i.play_mode='open' and p#>>'{settings,openSize}'='2')
      or (i.play_mode='tournament' and position('doubles' in p#>>'{tournament,division}')=0)
    ) then raise exception 'This check-in accepts one player'; end if;
    if not exists (select 1 from jsonb_array_elements(p->'players') e where e->>'id'=u::text) then
      p = jsonb_set(p, '{players}', (p->'players') || jsonb_build_array(jsonb_build_object(
        'id', u, 'name', pname, 'skill', skill, 'source', 'visitor', 'demo', false)));
    else
      select e->>'name' into pname from jsonb_array_elements(p->'players') e where e->>'id'=u::text;
    end if;

    ids = jsonb_build_array(u::text);
    if partner<>'' then
      partner_id = gen_random_uuid();
      p = jsonb_set(p, '{players}', (p->'players') || jsonb_build_array(jsonb_build_object(
        'id', partner_id, 'name', partner, 'skill', skill, 'source', 'visitor', 'managedBy', u, 'demo', false)));
      ids = ids || jsonb_build_array(partner_id::text);
      pname = pname || ' & ' || partner;
    end if;

    if i.play_mode='mixer' then
      entry = jsonb_build_object('playerId', u, 'courtId', i.court_id, 'paused', false, 'lastSat', 0);
    else
      entry = jsonb_build_object('id', gen_random_uuid(), 'courtId', i.court_id, 'name', pname,
        'playerIds', ids, 'arrived', floor(extract(epoch from clock_timestamp()) * 1000), 'status', 'waiting');
      if i.play_mode='tournament' then
        entry = entry || jsonb_build_object('mode', 'tournament', 'eventId', i.event_id);
      else
        entry = entry || jsonb_build_object('readyIds', '[]'::jsonb, 'streak', 0);
      end if;
    end if;
    entries = entries || jsonb_build_array(entry);
  elsif p_action not in ('ready','toggle-pause','leave') or p_action is null then
    raise exception 'Player action is not permitted' using errcode='42501';
  elsif entry is null or entry->>'courtId' is distinct from i.court_id::text then
    raise exception 'No check-in for this court and mode';
  elsif p_action='ready' then
    if i.play_mode<>'open' or entry->>'status'<>'called' then raise exception 'Wait for your Open Play court call'; end if;
    select coalesce(jsonb_agg(id),'[]'::jsonb) into ids from (
      select value as id from jsonb_array_elements(entry->'readyIds')
      union
      select to_jsonb(e->>'id') from jsonb_array_elements(p->'players') e
      where entry->'playerIds' @> jsonb_build_array(e->>'id')
        and (e->>'id'=u::text or e->>'managedBy'=u::text)
    ) owned;
    entries = jsonb_set(entries, array[idx::text, 'readyIds'], ids);
  elsif occupied or (i.play_mode in ('open','challenge') and entry->>'status' not in ('waiting','paused')) then
    raise exception 'Ask an organizer to release the active game first';
  elsif p_action='leave' then
    if i.play_mode not in ('mixer','challenge') then
      -- The organizer can pair independent guests. Preserve their place when
      -- one guest leaves, while removing a partner checked in by that guest.
      select coalesce(jsonb_agg(to_jsonb(ids.player_id) order by ids.position),'[]'::jsonb),
        string_agg(e->>'name',' & ' order by ids.position)
      into remaining, remaining_name
      from jsonb_array_elements_text(entry->'playerIds') with ordinality ids(player_id, position)
      join jsonb_array_elements(p->'players') e on e->>'id'=ids.player_id
      where ids.player_id<>u::text and (e->>'managedBy') is distinct from u::text;
    end if;
    if jsonb_array_length(remaining)>0 then
      entry = entry || jsonb_build_object('playerIds', remaining, 'name', remaining_name);
      if entry ? 'readyIds' then
        entry = jsonb_set(entry, '{readyIds}', (select coalesce(jsonb_agg(id),'[]'::jsonb)
          from jsonb_array_elements_text(entry->'readyIds') r(id) where remaining ? id));
      end if;
      entries = jsonb_set(entries, array[idx::text], entry);
    else
      entries = entries - idx;
    end if;
  elsif i.play_mode='mixer' then
    entries = jsonb_set(entries, array[idx::text,'paused'], to_jsonb(not coalesce((entry->>'paused')::boolean,false)));
  elsif i.play_mode in ('open','challenge') then
    entries = jsonb_set(entries, array[idx::text,'status'], to_jsonb(case when entry->>'status'='paused' then 'waiting' else 'paused' end));
  else
    raise exception 'Player action is not permitted' using errcode='42501';
  end if;

  p = jsonb_set(p, array[queue_key], entries);
  update public.club_state set payload=p, version=version+1, updated_at=now() where club_id=i.club_id;
  insert into public.club_audit(club_id, actor, action, version) values(i.club_id, u, 'court-guest:'||p_action, st.version+1);
end $$;

create or replace function public.guest_action(p_token text,p_action text,p_data jsonb default '{}') returns void
language plpgsql security definer set search_path='' as $$
declare i public.club_invites; u uuid=auth.uid(); p jsonb;
begin
  if u is null then raise exception 'Anonymous sign-in required' using errcode='42501'; end if;
  i = public.valid_invite(p_token);
  if i.role<>'guest' or not exists(select 1 from public.guest_access where user_id=u and invite_id=i.id) then
    raise exception 'Guest check-in access required' using errcode='42501';
  end if;
  if i.court_id is null then
    if p_action <> 'join' then
      select payload into p from public.club_state where club_id=i.club_id for update;
      if exists (select 1 from jsonb_array_elements(p->'open') e
        where e->>'courtId' is not null and e->'playerIds' @> jsonb_build_array(u::text))
      then raise exception 'Open the QR link for your court to manage this check-in'; end if;
    end if;
    perform public.apply_player_play(i.club_id, u, p_action, p_data, 'visitor');
  else
    perform public.apply_court_guest(i, u, p_action, p_data);
  end if;
end $$;

revoke all on function public.court_queue_entries(jsonb), public.validate_court_queues(),
  public.court_board_projection(jsonb,uuid,text), public.apply_court_guest(public.club_invites,uuid,text,jsonb),
  public.create_court_invite(uuid,uuid,text,int) from public,anon,authenticated;
grant execute on function public.create_court_invite(uuid,uuid,text,int) to authenticated;

commit;
