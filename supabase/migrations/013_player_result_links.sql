-- Run after 012. Scoped read-only links for a player's completed matches.
begin;

create table public.player_result_links (
  club_id uuid not null references public.shared_play_sessions(club_id) on delete cascade,
  session_id uuid not null,
  player_id uuid not null,
  token_hash text not null unique,
  expires_at timestamptz not null,
  primary key (club_id, player_id)
);
alter table public.player_result_links enable row level security;
revoke all on public.player_result_links from public, anon, authenticated;

create function public.create_player_results_link(p_club uuid, p_player uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  book jsonb;
  code text = replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  expiry timestamptz = clock_timestamp() + interval '7 days';
begin
  if not public.is_organizer(p_club) then
    raise exception 'Organizer access required' using errcode='42501';
  end if;
  select st.payload into book
  from public.club_state st join public.shared_play_sessions shared using (club_id)
  where st.club_id = p_club for update of st;
  if book is null then raise exception 'Enable online sharing for this session first.'; end if;

  if not exists (select 1 from jsonb_array_elements(book->'players') player where player->>'id' = p_player::text) then
    raise exception 'Choose a registered player in this session.';
  end if;
  if not exists (
    select 1 from jsonb_array_elements(book->'matches') game
    where game->>'status' = 'final' and game->>'mode' in ('open', 'tournament')
      and (game#>'{sides,0,playerIds}' ? p_player::text or game#>'{sides,1,playerIds}' ? p_player::text)
  ) then
    raise exception 'This player needs a completed game before sharing results.';
  end if;

  insert into public.player_result_links (club_id, session_id, player_id, token_hash, expires_at)
  values (p_club, (book#>>'{session,id}')::uuid, p_player, encode(sha256(convert_to(code,'UTF8')),'hex'), expiry)
  on conflict (club_id, player_id) do update set session_id = excluded.session_id,
    token_hash = excluded.token_hash, expires_at = excluded.expires_at;
  return jsonb_build_object('token', code, 'expires_at', expiry);
end $$;

create function public.read_player_results(p_token text) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  book jsonb;
  selected_id text;
  selected_name text;
  games jsonb;
begin
  if p_token ~ '^[0-9a-f]{64}$' then
    select st.payload, link.player_id::text, player->>'name' into book, selected_id, selected_name
    from public.player_result_links link join public.club_state st using (club_id)
    cross join lateral jsonb_array_elements(st.payload->'players') player
    where link.token_hash = encode(sha256(convert_to(p_token,'UTF8')),'hex') and link.expires_at > now()
      and link.session_id::text = st.payload#>>'{session,id}' and player->>'id' = link.player_id::text;
  end if;
  if book is null then raise exception 'This player results link has expired or is unavailable.'; end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', game->>'id', 'label', game->>'label', 'mode', game->>'mode',
    'side_a', game#>>'{sides,0,name}', 'side_b', game#>>'{sides,1,name}',
    'score', score, 'finished', game->>'finished',
    'outcome', case when score is null then 'Unscored'
      when (score->0 > score->1) = (game#>'{sides,0,playerIds}' ? selected_id) then 'Win'
      else 'Loss' end,
    'court_name', (select court->>'name' from jsonb_array_elements(book->'courts') court
      where court->>'id' = game->>'playedCourtId' limit 1)
  ) order by game->>'finished' desc nulls last, position desc), '[]'::jsonb) into games
  from jsonb_array_elements(book->'matches') with ordinality as results(game, position)
  cross join lateral (select case when jsonb_typeof(game#>'{result,0}') = 'number'
    and jsonb_typeof(game#>'{result,1}') = 'number' then jsonb_build_array(game#>'{result,0}', game#>'{result,1}') end as score) final_score
  where game->>'status' = 'final' and game->>'mode' in ('open', 'tournament')
    and (game#>'{sides,0,playerIds}' ? selected_id or game#>'{sides,1,playerIds}' ? selected_id);

  return jsonb_build_object('player_name', selected_name, 'session_title', book#>>'{session,title}', 'matches', games);
end $$;

revoke all on function public.create_player_results_link(uuid,uuid), public.read_player_results(text) from public, anon, authenticated;
grant execute on function public.create_player_results_link(uuid,uuid) to authenticated;
grant execute on function public.read_player_results(text) to anon, authenticated;

commit;
