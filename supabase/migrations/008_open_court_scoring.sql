-- Run after 007. Open Play score targets and temporary scoring links for a single called game.
begin;

create function public.validate_open_court_scoring() returns trigger
language plpgsql set search_path='' as $$
begin
  if exists (
    select 1 from jsonb_array_elements(new.payload->'courts') c
    where c ? 'openTarget' and c->'openTarget' not in ('11'::jsonb, '15'::jsonb, '21'::jsonb)
  ) then
    raise exception 'Choose an Open Play court target of 11, 15, or 21 points';
  end if;
  if exists (
    select 1 from jsonb_array_elements(new.payload->'matches') m
    where m->>'mode' = 'open' and m->'rules' <> 'null'::jsonb
      and (coalesce(m#>'{rules,target}','null'::jsonb) not in ('11'::jsonb, '15'::jsonb, '21'::jsonb)
        or m#>'{rules,margin}' is distinct from '2'::jsonb)
  ) then
    raise exception 'Open Play games must be to 11, 15, or 21 points and win by two';
  end if;
  return new;
end $$;

create trigger validate_open_court_scoring before insert or update of payload on public.club_state
for each row execute function public.validate_open_court_scoring();

create table public.open_score_invites (
  club_id uuid not null references public.club_state(club_id) on delete cascade,
  session_id uuid not null,
  court_id uuid not null,
  match_id uuid not null,
  token_hash text unique not null,
  expires_at timestamptz not null,
  primary key (club_id, match_id)
);
alter table public.open_score_invites enable row level security;
revoke all on public.open_score_invites from public, anon, authenticated;

create function public.create_open_score_invite(p_club uuid, p_match uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  st public.club_state;
  court_id uuid;
  code text = replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  expiry timestamptz;
begin
  if not public.is_organizer(p_club) then raise exception 'Organizer access required' using errcode='42501'; end if;
  select * into st from public.club_state where club_id=p_club for update;
  select (m->>'courtId')::uuid into court_id from jsonb_array_elements(st.payload->'matches') m
    where m->>'id'=p_match::text and m->>'mode'='open' and m->>'status' in ('called','playing');
  if court_id is null then raise exception 'Call an Open Play game before sharing scoring'; end if;
  expiry = clock_timestamp() + interval '2 hours';
  delete from public.open_score_invites i where i.club_id=p_club and (i.match_id=p_match or i.expires_at <= clock_timestamp());
  insert into public.open_score_invites(club_id,session_id,court_id,match_id,token_hash,expires_at)
    values(p_club,(st.payload#>>'{session,id}')::uuid,court_id,p_match,encode(sha256(convert_to(code,'UTF8')),'hex'),expiry);
  return jsonb_build_object('token',code,'expires_at',expiry,'court_id',court_id,'match_id',p_match);
end $$;

create function public.revoke_open_score_invite(p_club uuid, p_match uuid) returns void
language plpgsql security definer set search_path='' as $$
begin
  if not public.is_organizer(p_club) then raise exception 'Organizer access required' using errcode='42501'; end if;
  perform 1 from public.club_state where club_id=p_club for update;
  delete from public.open_score_invites where club_id=p_club and match_id=p_match;
end $$;

create or replace function public.revoke_invites(p_club uuid) returns void
language plpgsql security definer set search_path='' as $$
begin
  if not public.is_organizer(p_club) then raise exception 'Organizer access required' using errcode='42501'; end if;
  perform 1 from public.club_state where club_id=p_club for update;
  update public.club_invites set revoked=true where club_id=p_club;
  delete from public.open_score_invites where club_id=p_club;
end $$;

create function public.cleanup_open_score_invites() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  delete from public.open_score_invites i where i.club_id=new.club_id and (
    i.expires_at <= clock_timestamp()
    or i.session_id::text is distinct from new.payload#>>'{session,id}'
    or not exists (
      select 1 from jsonb_array_elements(new.payload->'matches') m
      where m->>'id'=i.match_id::text and m->>'courtId'=i.court_id::text
        and m->>'mode'='open' and m->>'status' in ('called','playing')
    )
  );
  return new;
end $$;

create trigger cleanup_open_score_invites after update of payload on public.club_state
for each row execute function public.cleanup_open_score_invites();

create function public.open_score_revision(p_court jsonb, p_match jsonb) returns text
language sql immutable set search_path='' as $$
  select encode(sha256(convert_to(jsonb_build_array(p_court,p_match)::text,'UTF8')),'hex')
$$;

create function public.open_score_snapshot(p_payload jsonb, p_court jsonb, p_match jsonb) returns jsonb
language sql immutable set search_path='' as $$
  select jsonb_build_object(
    'court', jsonb_build_object('id',p_court->'id','name',p_court->'name','status',p_court->'status',
      'matchId',p_court->'matchId','openTarget',coalesce(p_court->'openTarget','11'::jsonb)),
    'match', jsonb_build_object('id',p_match->'id','mode',p_match->'mode','status',p_match->'status',
      'sides',p_match->'sides','courtId',p_match->'courtId','result',p_match->'result',
      'scoring',p_match->'scoring','started',p_match->'started','finished',p_match->'finished',
      'winner',p_match->'winner','rules',p_match->'rules','firstServingSide',p_match->'firstServingSide'),
    'revision', public.open_score_revision(p_court,p_match),
    'players', coalesce((
      select jsonb_agg(jsonb_build_object('id',p->'id','name',p->'name'))
      from jsonb_array_elements(p_payload->'players') p
      where exists (select 1 from jsonb_array_elements(p_match->'sides') side
        where side->'playerIds' ? (p->>'id'))
    ),'[]'::jsonb)
  )
$$;

create function public.read_open_score(p_token text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  board jsonb;
begin
  if auth.uid() is null then raise exception 'Scorer access required' using errcode='42501'; end if;
  select public.open_score_snapshot(st.payload,c,m) into board
  from public.open_score_invites i join public.club_state st using (club_id)
    cross join lateral jsonb_array_elements(st.payload->'matches') m
    cross join lateral jsonb_array_elements(st.payload->'courts') c
  where i.token_hash=encode(sha256(convert_to(p_token,'UTF8')),'hex') and i.expires_at>clock_timestamp()
    and st.payload#>>'{session,id}'=i.session_id::text
    and m->>'id'=i.match_id::text and m->>'courtId'=i.court_id::text
    and m->>'mode'='open' and m->>'status' in ('called','playing')
    and c->>'id'=i.court_id::text and c->>'matchId'=i.match_id::text;
  if board is null then raise exception 'Scoring link has expired or this game is no longer active'; end if;
  return board;
end $$;

-- Apply the same side-out scoring transitions as the browser, including the first server in doubles.
create function public.open_staff_rally(p_score jsonb, p_side int) returns jsonb
language plpgsql immutable set search_path='' as $$
declare
  a int = (p_score#>>'{points,0}')::int;
  b int = (p_score#>>'{points,1}')::int;
  serving int = (p_score->>'serving')::int;
  server int = (p_score->>'server')::int;
  server_index int = (p_score->>'serverIndex')::int;
  doubles boolean = (p_score->>'doubles')::boolean;
  winner int;
begin
  if p_score->>'winner' is not null then raise exception 'The game is complete. Save the result or undo the last rally.'; end if;
  if p_side = serving then
    if serving = 0 then a = a + 1; else b = b + 1; end if;
  elsif doubles and server = 1 then
    server = 2;
    server_index = 1 - server_index;
  else
    serving = 1 - serving;
    server = 1;
    server_index = case when doubles then
      (p_score->'right'->>serving)::int # (case when serving=0 then a else b end % 2)
      else 0 end;
  end if;
  if greatest(a,b) >= (p_score->>'target')::int and abs(a-b) >= (p_score->>'margin')::int then
    winner = case when a>b then 0 else 1 end;
  end if;
  return p_score || jsonb_build_object(
    'points',jsonb_build_array(a,b),'serving',serving,'server',server,'serverIndex',server_index,'winner',winner,
    'history',p_score->'history' || jsonb_build_array(p_score-'history')
  );
end $$;

create function public.score_open_match(p_token text, p_expected text, p_action text, p_data jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  i public.open_score_invites;
  st public.club_state;
  token_key text = encode(sha256(convert_to(p_token,'UTF8')),'hex');
  p jsonb;
  c jsonb;
  m jsonb;
  c_index text;
  m_index text;
  score jsonb;
  history jsonb;
  right_players jsonb;
  serving int;
  target int;
  doubles boolean;
  participants jsonb;
  returning_scope text;
  tail numeric;
begin
  if auth.uid() is null then raise exception 'Scorer access required' using errcode='42501'; end if;
  select st1.* into st from public.open_score_invites inv
    join public.club_state st1 using (club_id)
    where inv.token_hash=token_key and inv.expires_at>clock_timestamp() for update of st1;
  select * into i from public.open_score_invites
    where token_hash=token_key and club_id=st.club_id and expires_at>clock_timestamp();
  p = st.payload;
  select value, (position - 1)::text into m, m_index
    from jsonb_array_elements(p->'matches') with ordinality as matches(value,position)
    where value->>'id'=i.match_id::text and value->>'courtId'=i.court_id::text
      and value->>'mode'='open' and value->>'status' in ('called','playing');
  select value, (position - 1)::text into c, c_index
    from jsonb_array_elements(p->'courts') with ordinality as courts(value,position)
    where value->>'id'=i.court_id::text and value->>'matchId'=i.match_id::text;
  if m is null or c is null or p#>>'{session,id}' is distinct from i.session_id::text then
    raise exception 'Scoring link has expired or this game is no longer active';
  end if;
  if p_expected is distinct from public.open_score_revision(c,m) then
    raise exception 'STALE_SCORE: Reload this court before scoring again' using errcode='40001';
  end if;
  if p_action is null or p_action not in ('start-score','rally','undo','save-result') then
    raise exception 'This action is unavailable from a scoring link' using errcode='42501';
  end if;

  score = nullif(m->'scoring','null'::jsonb);
  participants = (m#>'{sides,0,playerIds}') || (m#>'{sides,1,playerIds}');
  if p_action = 'start-score' then
    if score is not null then raise exception 'Scoring has already started'; end if;
    if p_data ? 'serving' and coalesce(p_data->'serving','null'::jsonb) not in ('0'::jsonb,'1'::jsonb) then
      raise exception 'Choose which side serves first';
    end if;
    right_players = coalesce(p_data->'right','[0,0]'::jsonb);
    if right_players not in ('[0,0]'::jsonb,'[0,1]'::jsonb,'[1,0]'::jsonb,'[1,1]'::jsonb) then
      raise exception 'Choose a right-side player for each team';
    end if;
    serving = coalesce((p_data->>'serving')::int,(m->>'firstServingSide')::int,0);
    if serving not in (0,1) then raise exception 'Choose which side serves first'; end if;
    doubles = jsonb_array_length(m#>'{sides,0,playerIds}') = 2;
    target = coalesce((m#>>'{rules,target}')::int,(c->>'openTarget')::int,11);
    score = jsonb_build_object('points','[0,0]'::jsonb,'serving',serving,'server',case when doubles then 2 else 1 end,
      'serverIndex',case when doubles then (right_players->>serving)::int else 0 end,
      'right',right_players,'doubles',doubles,'target',target,'margin',2,'winner',null,'history','[]'::jsonb);
    m = m || jsonb_build_object('status','playing','started',clock_timestamp(),
      'rules',jsonb_build_object('target',target,'margin',2));
    c = c || '{"status":"playing"}'::jsonb;
    p = jsonb_set(p,'{open}',(
      select coalesce(jsonb_agg(case when (entry->'playerIds') ?| array(select jsonb_array_elements_text(participants))
        then entry || '{"status":"playing"}'::jsonb else entry end order by position),'[]'::jsonb)
      from jsonb_array_elements(p->'open') with ordinality as waiting(entry,position)
    ));
  else
    if m->>'status'<>'playing' or score is null then raise exception 'Start scoring first'; end if;
    if p_action = 'rally' then
      if coalesce(p_data->'side','null'::jsonb) not in ('0'::jsonb,'1'::jsonb) then
        raise exception 'Choose the side that won the rally';
      end if;
      score = public.open_staff_rally(score,(p_data->>'side')::int);
    elsif p_action = 'undo' then
      history = score->'history';
      if jsonb_array_length(history)=0 then raise exception 'There are no rallies to undo'; end if;
      score = (history->-1) || jsonb_build_object('history',history - (-1));
    else
      if score->>'winner' is null then raise exception 'Finish scoring before saving the result'; end if;
      m = m || jsonb_build_object('status','final','result',score->'points','courtId',null,
        'playedCourtId',i.court_id,'finished',clock_timestamp(),'winner',m->'sides'->((score->>'winner')::int)->'id',
        'rules',jsonb_build_object('target',score->'target','margin',score->'margin'));
      c = c || '{"status":"available","matchId":null}'::jsonb;
      select entry->>'courtId' into returning_scope
        from jsonb_array_elements(p->'open') entry
        where (entry->'playerIds') ?| array(select jsonb_array_elements_text(participants)) limit 1;
      select greatest(floor(extract(epoch from clock_timestamp()) * 1000),max((entry->>'arrived')::numeric + 1))
        into tail from jsonb_array_elements(p->'open') entry
        where entry->>'courtId' is not distinct from returning_scope;
      p = jsonb_set(p,'{open}',(
        with entries as (
          select entry, position, (entry->'playerIds') ?| array(select jsonb_array_elements_text(participants)) as played
          from jsonb_array_elements(p->'open') with ordinality as queue(entry,position)
        ), marked as (
          select *, count(*) filter (where played) over (order by position) as played_position from entries
        )
        select coalesce(jsonb_agg(case when played
          then entry || jsonb_build_object('arrived',tail+played_position-1,'status','waiting','readyIds','[]'::jsonb)
          else entry end order by position),'[]'::jsonb) from marked
      ));
    end if;
  end if;

  m = m || jsonb_build_object('scoring',score);
  p = jsonb_set(jsonb_set(p,array['matches',m_index],m),array['courts',c_index],c);
  update public.club_state set payload=p,version=st.version+1,updated_at=now() where club_id=st.club_id;
  insert into public.club_audit(club_id,actor,action,version) values(st.club_id,auth.uid(),'staff:' || p_action,st.version+1);
  return public.open_score_snapshot(p,c,m);
end $$;

revoke all on function public.validate_open_court_scoring(), public.cleanup_open_score_invites(),
  public.open_score_revision(jsonb,jsonb), public.open_score_snapshot(jsonb,jsonb,jsonb), public.open_staff_rally(jsonb,int),
  public.create_open_score_invite(uuid,uuid), public.revoke_open_score_invite(uuid,uuid),
  public.read_open_score(text), public.score_open_match(text,text,text,jsonb) from public, anon, authenticated;
grant execute on function public.create_open_score_invite(uuid,uuid), public.revoke_open_score_invite(uuid,uuid),
  public.read_open_score(text), public.score_open_match(text,text,text,jsonb) to authenticated;

commit;
