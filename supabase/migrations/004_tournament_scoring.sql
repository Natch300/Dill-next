-- Run after 003. Per-game rules keep stage targets consistent for live and reported results.
-- Existing games without rules keep the original event-wide target.
begin;
create or replace function public.validate_club(p jsonb) returns void language plpgsql set search_path='' as $$
declare m jsonb; c jsonb; side jsonb; e jsonb; ids text[]; active_ids text[]='{}'; cid text; court_ids text[]='{}'; a int; b int; target int; margin int;
begin
  if p->>'schema' is distinct from '1' or jsonb_typeof(p->'players') is distinct from 'array' or jsonb_typeof(p->'courts') is distinct from 'array' or jsonb_typeof(p->'matches') is distinct from 'array' or jsonb_typeof(p->'open') is distinct from 'array' or jsonb_typeof(p->'mixer') is distinct from 'array' or jsonb_typeof(p->'challenge') is distinct from 'array' or jsonb_typeof(p->'events') is distinct from 'array' or jsonb_typeof(p->'settings') is distinct from 'object' then raise exception 'Invalid club payload'; end if;
  if jsonb_array_length(p->'courts') not between 1 and 8 then raise exception 'Court count must be 1–8'; end if;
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

commit;
