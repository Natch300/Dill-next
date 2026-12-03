-- Run after 005. Called and assigned matches still appear before scoring starts.
begin;

create or replace function public.court_board_projection(p jsonb, p_court uuid, p_mode text) returns jsonb
language plpgsql immutable set search_path='' as $$
declare
  court_matches jsonb;
  needed_ids jsonb;
begin
  select coalesce(jsonb_agg((m - 'scoring') ||
    jsonb_build_object('scoring', case when jsonb_typeof(m->'scoring')='object'
      then (m->'scoring') - 'history' else 'null'::jsonb end)), '[]'::jsonb)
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

commit;
