-- Run after 010. Keep at least one court without imposing a venue-wide maximum.
begin;

create or replace function public.validate_club(p jsonb) returns void language plpgsql set search_path='' as $$
declare m jsonb; c jsonb; side jsonb; e jsonb; ids text[]; active_ids text[]='{}'; cid text; court_ids text[]='{}'; a int; b int; target int; margin int;
begin
  if p->>'schema' is distinct from '1' or jsonb_typeof(p->'players') is distinct from 'array' or jsonb_typeof(p->'courts') is distinct from 'array' or jsonb_typeof(p->'matches') is distinct from 'array' or jsonb_typeof(p->'open') is distinct from 'array' or jsonb_typeof(p->'mixer') is distinct from 'array' or jsonb_typeof(p->'challenge') is distinct from 'array' or jsonb_typeof(p->'events') is distinct from 'array' or jsonb_typeof(p->'settings') is distinct from 'object' then raise exception 'Invalid club payload'; end if;
  if jsonb_array_length(p->'courts') < 1 then raise exception 'Add at least one court'; end if;
  if p#>>'{settings,accent}' !~ '^#[0-9a-fA-F]{6}$' then raise exception 'Invalid accent'; end if;
  if (p#>>'{settings,challengeLimit}')::int not between 1 and 5 or (p#>>'{settings,openSize}')::int not in (2,4) then raise exception 'Invalid play settings'; end if;
  if (select count(*) from jsonb_array_elements(p->'players')) <> (select count(distinct x->>'id') from jsonb_array_elements(p->'players') x) then raise exception 'Duplicate player identity'; end if;
  for e in select value from jsonb_array_elements(p->'players') loop
    if length(btrim(e->>'name')) not between 1 and 60 or e->>'skill' not in ('Beginner','Intermediate','Advanced') then raise exception 'Invalid player'; end if;
  end loop;
  for e in select value from jsonb_array_elements(p->'open') loop
    if jsonb_array_length(e->'playerIds') not between 1 and 2 then raise exception 'Invalid queue entry'; end if;
  end loop;
  if exists(select id from jsonb_array_elements(p->'open') q cross join lateral jsonb_array_elements_text(q->'playerIds') id group by id having count(*)>1) then raise exception 'Duplicate active check-in'; end if;
  for m in select value from jsonb_array_elements(p->'matches') loop
    cid=m->>'courtId';
    if cid is not null then
      if m->>'status' not in ('called','assigned','playing') then raise exception 'Inactive match cannot occupy court'; end if;
      if cid=any(court_ids) then raise exception 'Court already booked'; end if; court_ids=array_append(court_ids,cid);
      select value into c from jsonb_array_elements(p->'courts') where value->>'id'=cid;
      if c is null or c->>'matchId' is distinct from m->>'id' or c->>'status' not in ('called','reserved','playing') then raise exception 'Court assignment is inconsistent'; end if;
      if jsonb_array_length(m->'sides')<>2 or m#>>'{sides,0,id}' is null or m#>>'{sides,1,id}' is null then raise exception 'Match requires two sides'; end if;
      for side in select value from jsonb_array_elements(m->'sides') loop
        for e in select value from jsonb_array_elements(side->'playerIds') loop
          if e#>>'{}'=any(active_ids) then raise exception 'Player already on court'; end if;
          if not exists(select 1 from jsonb_array_elements(p->'players') x where x->>'id'=e#>>'{}') then raise exception 'Unknown player'; end if;
          active_ids=array_append(active_ids,e#>>'{}');
        end loop;
      end loop;
    end if;
    if m ? 'rules' and m->'rules'<>'null'::jsonb then
      if jsonb_typeof(m->'rules') is distinct from 'object' or m#>>'{rules,target}' is null or m#>>'{rules,margin}' is null or (m#>>'{rules,target}')::numeric not between 1 and 99 or (m#>>'{rules,target}')::numeric<>trunc((m#>>'{rules,target}')::numeric) or (m#>>'{rules,margin}')::numeric not between 1 and 5 or (m#>>'{rules,margin}')::numeric<>trunc((m#>>'{rules,margin}')::numeric) then raise exception 'Invalid match scoring rules'; end if;
      if m->'scoring'<>'null'::jsonb and (m#>>'{scoring,target}' is distinct from m#>>'{rules,target}' or m#>>'{scoring,margin}' is distinct from m#>>'{rules,margin}') then raise exception 'Live scoring rules do not match this game'; end if;
    end if;
    if m->>'status'='final' and m->'result'<>'null'::jsonb then
      a=(m#>>'{result,0}')::int; b=(m#>>'{result,1}')::int;
      target=11; margin=2;
      if m->>'mode'='tournament' then
        if m->>'eventId'=p#>>'{tournament,id}' then target=(p#>>'{tournament,target}')::int; margin=(p#>>'{tournament,margin}')::int;
        else select (value->>'target')::int,(value->>'margin')::int into target,margin from jsonb_array_elements(p->'events') where value->>'id'=m->>'eventId'; end if;
      end if;
      target=coalesce((m#>>'{rules,target}')::int,target); margin=coalesce((m#>>'{rules,margin}')::int,margin);
      if target is null or margin is null then raise exception 'Missing tournament scoring rules'; end if;
      if a<0 or b<0 or greatest(a,b)<target or abs(a-b)<margin or (greatest(a,b)<>target and abs(a-b)<>margin) then raise exception 'Invalid final score'; end if;
    end if;
  end loop;
  for c in select value from jsonb_array_elements(p->'courts') loop
    if c->>'matchId' is not null and not exists(select 1 from jsonb_array_elements(p->'matches') x where x->>'id'=c->>'matchId' and x->>'courtId'=c->>'id') then raise exception 'Court has no matching game'; end if;
  end loop;
end $$;

create or replace function public.validate_tournament_courts() returns trigger
language plpgsql set search_path='' as $$
declare
  p jsonb = new.payload;
  selected jsonb = p#>'{tournament,courtIds}';
  tournament_status text = p#>>'{tournament,status}';
begin
  if selected is null then return new; end if;
  if tournament_status is null or tournament_status not in ('registration','active','completed') then
    raise exception 'Invalid tournament status for a court reservation';
  end if;
  if jsonb_typeof(selected) <> 'array' then raise exception 'Choose at least one tournament court'; end if;
  if jsonb_array_length(selected) < 1 then
    raise exception 'Choose at least one tournament court';
  end if;
  if exists (select 1 from jsonb_array_elements(selected) c where jsonb_typeof(c) <> 'string') then
    raise exception 'Choose valid tournament court IDs';
  end if;
  if (select count(distinct c) from jsonb_array_elements_text(selected) c) <> jsonb_array_length(selected) then
    raise exception 'Choose each tournament court only once';
  end if;
  if tournament_status in ('registration','active') and exists (
    select 1 from jsonb_array_elements_text(selected) id
    where not exists (select 1 from jsonb_array_elements(p->'courts') c where c->>'id'=id)
  ) then raise exception 'Keep the reserved courts in this session while the tournament is running'; end if;

  if tournament_status in ('registration','active') and (
    exists (select 1 from jsonb_array_elements(p->'open') e where selected ? (e->>'courtId'))
    or exists (
      select 1 from jsonb_array_elements(p->'matches') m
      where m->>'mode'='open' and selected ? (m->>'courtId')
    )
  ) then
    raise exception 'Move Open Play check-ins and finish or release Open Play games before reserving their courts';
  end if;

  if exists (
    select 1 from public.court_queue_entries(p) e
    where e.play_mode='tournament' and not (selected ? e.court_id)
  ) or exists (
    select 1 from jsonb_array_elements(p->'matches') m
    where m->>'mode'='tournament' and m->>'courtId' is not null
      and (tournament_status not in ('registration','active') or not (selected ? (m->>'courtId'))
        or m->>'eventId' is distinct from p#>>'{tournament,id}')
  ) then
    raise exception 'Move tournament check-ins and finish or release tournament games before changing their courts';
  end if;
  return new;
end $$;

create or replace function public.platform_action(p_action text,p_data jsonb default '{}') returns jsonb language plpgsql security definer set search_path='' as $$
declare u uuid=public.require_player(); c public.clubs; pass public.owner_passes; inv public.membership_invites; req public.membership_requests; cid uuid; target uuid; name text; tagline text; logo text; count int; token text; selected_role text;
begin
 if not exists(select 1 from public.player_profiles where id=u) then raise exception 'Complete your player profile first';end if;
 if p_action='purchase-pass' then
   -- Serialized per player; retries return the same unused, zero-price prototype pass.
   perform 1 from public.player_profiles where id=u for update;
   select * into pass from public.owner_passes where user_id=u and club_id is null;
   if pass.id is null then insert into public.owner_passes(user_id) values(u) returning * into pass;end if;
   return jsonb_build_object('pass',to_jsonb(pass));
 elsif p_action='create-club' then
   select * into pass from public.owner_passes where id=(p_data->>'pass_id')::uuid and user_id=u and club_id is null for update;
   if pass.id is null then raise exception 'Get an unused Club Owner Pass first';end if;
   name=btrim(p_data->>'name');tagline=coalesce(p_data->>'tagline','');logo=coalesce(p_data->>'logo','');count=(p_data->>'courts')::int;
   if name is null or length(name) not between 1 and 60 or length(tagline)>100 or count is null or count < 1 or length(logo)>220000 or (logo<>'' and logo!~'^data:image/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$') then raise exception 'Check the club name, logo and tagline, and add at least one court';end if;
   cid=gen_random_uuid();insert into public.clubs(id,name,owner_id,tagline,logo) values(cid,name,u,tagline,logo) returning * into c;
   insert into public.club_members values(cid,u,'owner');update public.owner_passes set club_id=cid where id=pass.id;
   insert into public.club_state(club_id,payload) values(cid,public.new_club_payload(name,logo,tagline,count));
   return jsonb_build_object('club',to_jsonb(c));
 elsif p_action='request-membership' then
   select * into inv from public.membership_invites where token_hash=encode(sha256(convert_to(p_data->>'token','UTF8')),'hex') and not revoked and expires_at>now();
   if inv.id is null then raise exception 'This membership invitation has expired or been revoked';end if;
   if exists(select 1 from public.club_members where club_id=inv.club_id and user_id=u) then raise exception 'Already a member';end if;
   if exists(select 1 from public.membership_requests where club_id=inv.club_id and user_id=u and status='pending') then raise exception 'Your request is already pending';end if;
   insert into public.membership_requests(club_id,user_id,invite_id,note) values(inv.club_id,u,inv.id,left(coalesce(p_data->>'note',''),200)) on conflict(club_id,user_id) do update set status='pending',note=excluded.note,invite_id=excluded.invite_id,created_at=now(),reviewed_by=null returning * into req;
   return jsonb_build_object('request',to_jsonb(req));
 end if;
 cid=(p_data->>'club_id')::uuid;select * into c from public.clubs where id=cid for update;
 if c.id is null then raise exception 'Club not found';end if;
 if p_action='membership-invite' then
   if not public.is_organizer(cid) then raise exception 'Club management access required' using errcode='42501';end if;
   token=replace(gen_random_uuid()::text||gen_random_uuid()::text,'-','');
   insert into public.membership_invites(club_id,token_hash,expires_at) values(cid,encode(sha256(convert_to(token,'UTF8')),'hex'),now()+interval '7 days');
   return jsonb_build_object('invite',jsonb_build_object('token',token));
 end if;
 if c.owner_id is distinct from u then raise exception 'Only this club owner can do that' using errcode='42501';end if;
 if p_action='review-request' then
   select * into req from public.membership_requests where id=(p_data->>'request_id')::uuid and club_id=cid and status='pending' for update;
   if req.id is null then raise exception 'Request is no longer pending';end if;
   if p_data->>'decision' not in('accepted','rejected') then raise exception 'Invalid decision';end if;
   update public.membership_requests set status=p_data->>'decision',reviewed_by=u where id=req.id;
   if p_data->>'decision'='accepted' then insert into public.club_members values(cid,req.user_id,'member') on conflict do nothing;end if;
 elsif p_action='member-role' then
   target=(p_data->>'user_id')::uuid;selected_role=p_data->>'role';
   if target=u or selected_role not in('vice','member','remove') then raise exception 'Invalid member role change';end if;
   if not exists(select 1 from public.club_members where club_id=cid and user_id=target) then raise exception 'Approve this member first';end if;
   if selected_role='remove' then
     if exists(select 1 from public.court_players where club_id=cid and player_id=target) then raise exception 'Release this member’s active court first';end if;
     delete from public.club_members where club_id=cid and user_id=target;
     update public.membership_requests set status='removed' where club_id=cid and user_id=target;
   else update public.club_members set role=selected_role where club_id=cid and user_id=target;end if;
 elsif p_action='revoke-membership-invites' then update public.membership_invites set revoked=true where club_id=cid;
 else raise exception 'Unknown platform action';end if;
 return '{}'::jsonb;
end $$;

commit;
