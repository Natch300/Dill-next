-- Run after 008. Reserve selected courts for the current tournament.
begin;

create function public.court_invite_matches_booking(p jsonb, p_court uuid, p_mode text, p_event uuid)
returns boolean language sql immutable set search_path='' as $$
  select case
    when p_mode='open' then not (
      coalesce(p#>>'{tournament,status}' in ('registration','active'),false)
      and coalesce((p#>'{tournament,courtIds}') ? p_court::text,false)
    )
    when p_mode='tournament' then
      coalesce(p#>>'{tournament,status}' in ('registration','active') and p_event::text=p#>>'{tournament,id}',false)
      and ((p#>'{tournament,courtIds}') is null or (p#>'{tournament,courtIds}') ? p_court::text)
    else true
  end
$$;

create function public.validate_tournament_courts() returns trigger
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
  if jsonb_array_length(selected) < 1 or jsonb_array_length(selected) > 8 then
    raise exception 'Choose 1–8 tournament courts';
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

create trigger validate_tournament_courts before insert or update of payload on public.club_state
for each row execute function public.validate_tournament_courts();

-- The insert guard shares the session lock with reservation updates. A link
-- created just before a reservation change is revoked by the update trigger.
create function public.check_court_invite_booking() returns trigger
language plpgsql set search_path='' as $$
declare p jsonb;
begin
  if new.revoked or new.court_id is null then return new; end if;
  select payload into p from public.club_state where club_id=new.club_id for share;
  if not public.court_invite_matches_booking(p,new.court_id,new.play_mode,new.event_id) then
    if new.play_mode='open' then raise exception 'This court is reserved for the tournament'; end if;
    raise exception 'Choose a court assigned to the current tournament';
  end if;
  return new;
end $$;

create trigger check_court_invite_booking before insert on public.club_invites
for each row execute function public.check_court_invite_booking();

create function public.revoke_unavailable_court_links() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  update public.club_invites i set revoked=true
  where i.club_id=new.club_id and i.court_id is not null and not i.revoked
    and not public.court_invite_matches_booking(new.payload,i.court_id,i.play_mode,i.event_id);
  return new;
end $$;

create trigger revoke_unavailable_court_links after update of payload on public.club_state
for each row when (
  old.payload#>>'{tournament,id}' is distinct from new.payload#>>'{tournament,id}'
  or old.payload#>>'{tournament,status}' is distinct from new.payload#>>'{tournament,status}'
  or old.payload#>'{tournament,courtIds}' is distinct from new.payload#>'{tournament,courtIds}'
)
execute function public.revoke_unavailable_court_links();

update public.club_invites i set revoked=true
from public.club_state st
where i.club_id=st.club_id and i.court_id is not null and not i.revoked
  and not public.court_invite_matches_booking(st.payload,i.court_id,i.play_mode,i.event_id);

revoke all on function public.court_invite_matches_booking(jsonb,uuid,text,uuid),
  public.validate_tournament_courts(), public.check_court_invite_booking(), public.revoke_unavailable_court_links()
from public, anon, authenticated;

commit;
