-- Run after 009. Staff scoring preserves the queue positions of a direct pair match.
begin;

create function public.preserve_direct_pair_queue_order() returns trigger
language plpgsql set search_path='' as $$
declare
  participants text[];
  saved_arrivals jsonb;
begin
  select array_agg(distinct player_id) into participants
  from jsonb_array_elements(old.payload->'matches') previous
  cross join lateral jsonb_array_elements(previous->'sides') side
  cross join lateral jsonb_array_elements_text(side->'playerIds') person(player_id)
  where previous->>'mode'='open' and previous->'directPairing'='true'::jsonb
    and previous->>'status' in ('called','playing') and previous->>'courtId' is not null
    and exists (
      select 1 from jsonb_array_elements(new.payload->'matches') finished
      where finished->>'id'=previous->>'id' and finished->>'mode'='open'
        and finished->'directPairing'='true'::jsonb and finished->>'status'='final'
    );
  if participants is null then return new; end if;

  select jsonb_object_agg(entry->>'id',entry->'arrived') into saved_arrivals
  from jsonb_array_elements(old.payload->'open') entry
  where (entry->'playerIds') ?| participants and entry ? 'arrived' and entry->>'id' is not null;
  if saved_arrivals is null then return new; end if;

  new.payload = jsonb_set(new.payload,'{open}',(
    select coalesce(jsonb_agg(case
      when (entry->'playerIds') ?| participants and saved_arrivals ? (entry->>'id')
      then jsonb_set(entry,'{arrived}',saved_arrivals->(entry->>'id'))
      else entry end order by position),'[]'::jsonb)
    from jsonb_array_elements(new.payload->'open') with ordinality as queue(entry,position)
  ));
  return new;
end $$;

create trigger preserve_direct_pair_queue_order before update of payload on public.club_state
for each row when (old.payload->'open' is distinct from new.payload->'open')
execute function public.preserve_direct_pair_queue_order();

revoke all on function public.preserve_direct_pair_queue_order() from public, anon, authenticated;

commit;
