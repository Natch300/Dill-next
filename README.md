# Dill Next

A pickleball organizer for Open Play and tournaments. Add players, arrange partners, manage court queues, and record results without signing in. An optional account keeps private event-history snapshots across devices.

## Run locally

```powershell
npm install
npm run build
npm start
```

Open **http://localhost:5173** and select **Start Open Play**. Requires Node.js 22+. After dependencies are installed and assets built, the local server works without internet. Open Play, tournament brackets, scoring, and Court Display use this browser's data. Shared check-in, staff scoring links, and account history need internet.

On localhost, **Start Open Play** opens your saved browser session even if you previously enabled phone check-in. When connected, **Play modes → Resume shared session** opens the online copy. Changes you make to the local copy after sharing stay separate from the online copy.

The public homepage uses GSAP for entrances, Lenis for pointer scrolling, and React Bits' Spotlight Card for the pairing preview. These assets are served locally and the homepage follows the device's reduced-motion preference. Spotlight Card source and its license are in `ui/react-bits`. [React Bits source revision](https://github.com/DavidHDev/react-bits/tree/a30a9da9b40a91c5672fc8cd77785719e8e5b1e6/src/content/Components/SpotlightCard)

## Android app introduction

```powershell
npm run build:apk
npm run preview:apk
```

Open **http://localhost:5174/apk/**. Finishing or skipping the introduction opens Open Play and remembers the choice on this device. Add `?intro=1` to replay it. The public web build remains in `dist/`.

The separate `dist-apk/` folder contains the web assets for a future Android wrapper. If you use AndroidX `WebViewAssetLoader`, mount this folder's contents under `/assets/`, enable JavaScript and DOM storage, and launch `https://appassets.androidplatform.net/assets/apk/index.html`. [Android local content guide](https://developer.android.com/develop/ui/views/layout/webapps/load-local-content)

## Main workflow

1. Start with three empty courts and no sample players.
2. In **Session settings**, name the event and choose courts, singles/doubles and matchmaking rules.
3. Add players with names, levels and optional partners.
4. Use **Pairing board** to arrange partners, save, then select opponents in the queue and call a court.
5. Score the game or report a result. Current **Results** are always accessible without an account.
6. Optionally choose **Save event to my history**, sign in, confirm the event name and save.
7. **Session settings > Start a new session** clears working players, queues and results while retaining court settings. Save history first if wanted. Active games must be finished or released.

The working session persists in this browser and is available to tabs on the same origin. Clearing site data removes it. Open the local workspace directly at `club.html?offline=1#open/queue`.

## Court queues and QR check-in

Open **Courts** in Open Play or Tournament. Each court card shows its check-in count, a link to its queue or check-in list, and a QR button. From that court’s queue or check-in list, add players manually, choose another court, or generate the QR after enabling phone check-in. Players who scan it join the court and mode tied to that code.

In **Manage courts**, enter the total number of courts at the venue. You can add courts beyond Court 8. Each additional court has its own queue, QR code, and scoring settings. Shared sessions need migration 011 to save more than eight courts.

Choose **Download print sign** after generating a QR. The portrait PNG includes the court or session name, scan instructions, and the expiry time. Print it using your print dialog’s fit-to-page setting and replace it when the code expires.

### Open Play scoring

On each Open Play court, choose **Scoring rules** to play to **11**, **15**, or **21**. Win by two always applies. At 10–10 in a game to 11, 11–10 is still in play and 12–10 can finish it. Changing the court target applies before scoring starts and leaves started games on their original target.

After calling a group, open the court’s options and select **Share scoring link**. Staff can scan the QR or open the link on another device to start scoring, record rallies, undo, and save the result. The link covers only that game and expires after two hours, when the game is saved or released, or when you revoke it. Staff scoring on another device needs a shared online session and migration 008. You can still score locally on the organizer’s device.

With one configured court, Open Play and tournament court check-ins have no player limit. With two or more courts, each court has up to 16 Open Play places and 16 tournament check-ins, including paused, called, and playing participants. Partners use two places. If a single-court queue already exceeds 16, reduce it before adding another court. A physical court can host one game at a time. Tournament check-in records arrivals for the current event. Tournament registration, seeding, and match assignment happen in **Entrants** and **Matches**.

Older check-ins and the general session QR use **Unassigned**. Use **Change court** to move a waiting player or pair. The court’s own queue only calls its own players. On **Courts**, a free court with an empty queue can also take an unassigned group. Check-in from another phone requires a shared session, a reachable website address, and the Supabase setup below.

A doubles call needs four eligible players from the same queue. With a pair waiting, use **Call selected group** to choose that pair and a pair or two solo players from the next stack in the same queue. On a free court, use **Pair vs. pair** to book the waiting pair against two volunteers. For games called from the queue, returning players join the back of their original queue. **Up next** shows who is waiting and what the queue needs before it can call a group.

After an Open Play group is called, choose **Edit teams** on the court card to adjust partners, swap sides, or set the first serving side. The edit applies to that game before scoring starts. Original queue pairs stay together when they rejoin the queue.

If a called player leaves, open the court’s options and select **Player left**. Before the game starts, choose a replacement to keep the matchup on court. You can also remove the departing player and release the court for the next group. This discards any unfinished live score. Everyone else keeps their original queue place, including the departing player’s partner.

On the Open Play **Queue** tab, **Clear queue** removes the selected court’s waiting and paused entries after confirmation. Called and playing groups keep their places. Use the entry menu to remove a solo, a pair, or one player from a pair. Their player profiles and previous results are kept.

Legacy starter records are imported once from `jn-courtyard-demo-v1`: added players are retained, sample participants and their games are removed, and the original value remains as backup. Existing platform data is not deleted. Owner-pass, membership approval and vice-owner flows are retired from the website. Earlier SQL and compatibility code remain to preserve existing records.

### Pair vs. pair

On a free Open Play court, choose **Pair vs. pair**, select four players or add walk-ins, then choose **Book court**. Keep checked-in partners together when choosing the pairs. Use **Score game** or **Share scoring link** for a staff scorer. The game uses the court’s point target and win-by-two rule. Existing check-ins keep their queue places and walk-ins join the game directly. In shared sessions, apply migration 010 to preserve queue positions when staff save these results.

### Tournament winners

Open **Tournament → Winners** after saving all required results. Elimination events show the champion, runner-up, and the winner of the third-place match when played. Round-robin events use the top three places from the final standings. **Court Display** automatically puts the podium above the live court board.

Choose **Save tournament to my history** from Winners or the tournament summary. Sign in to your history account to save the tournament separately from Open Play. Reopen it in **My history** to view entrants, match results, and winners. If you replace a tournament within the same session, you can still save it from **Previous tournaments in this session** on the Winners tab.

### Reserving tournament courts

Choose **Reserve selected courts** when creating a tournament, or edit the selection under **Tournament → Courts → Tournament courts**. The selected courts handle tournament matches and check-ins. Other courts stay available for Open Play. **Share all courts** uses the common court list. Finish active games and move or remove affected check-ins before reassigning a busy court. Completing the event frees its reserved courts for Open Play. In shared sessions, migration 009 enforces reservations and expires incompatible court QR codes.

## Pairing and brackets

Drag players from the side list into partner slots. Dropping an assigned player onto an occupied slot swaps them. Active and paused Open Play participants cannot be rearranged. New pairs take the later partner's queue time. Players left out remain queued; moving one partner leaves the other as a solo entry. Saving partners does not call a court.

Create a tournament first, arrange its players on **Pairing board**, then use **Bracket preview**. Drop players into opening slots or swap whole teams by their headings. Save the lineup, then choose **Generate matches** in Entrants. **Substitute player** remains available after generation and keeps the team's seeds and opponents.

Choose **Tournament → Entrants → Clear entrants** to start the lineup over. Clearing also removes an unplayed draw and reopens registration. The action is available before assigning or starting a match, and keeps player profiles, court check-ins, and the Open Play queue.

Formats: single elimination, double elimination, round robin, and pool play with playoffs. The legacy `playoffs` format remains supported; `pool` now also advances to playoffs. Up to 24 entrants; doubles need two distinct players per entrant. Byes and later rounds are automatic. Pools need at least three entrants each; playoff seeds come from completed pool results. Double elimination includes a conditional reset final.

Pool events automatically generate playoffs when every pool game has a final score. The bracket switches to Playoffs and clears old pool filters. Two pools with two qualifiers each produce two semifinals and a final, with pool winners facing the other pool's runners-up. Other qualifier counts can produce additional knockout rounds or byes. Existing completed pools without a knockout draw show **Create playoff bracket**; this preserves their saved scores and never duplicates an existing draw.

## Substitute an absent player

Choose **Substitute player** in Tournament > Entrants or Pairing board, select the person being replaced, and choose an available existing player or enter a new substitute's name and level. The team keeps its ID, seed, pool and standings. Upcoming match sides update; completed matches retain the original player identities and names. A substitution log stays with the event.

Finish or release the team's active game first. A substitute cannot already be on a court or in another team in that tournament. In Open Play, use **Substitute** on a waiting or paused entry. The updated entry moves to the back of the queue and its readiness resets. Past results retain the original player.

Tap a name and then a slot instead of dragging. Keyboard users can use Tab and Enter. Phone grips support dragging with edge scrolling. Drafts survive changing play tabs, but not reload. Concurrent updates keep the draft visible and block saving until the saved lineup is reloaded.

The Open Play player list follows the selected court’s waiting queue. Tournament lists entrants and players added to its Pairing Board. To bring someone back from the saved roster, choose **Add player → Use an existing player** on either board. Clearing a queue or tournament lineup removes its players from that board.

The player list, page position and horizontal bracket scroll stay in place after drops and board updates.

## Tournament scoring

Choose separate **Early rounds / pool games**, **Semifinals**, and **Finals** targets when creating an event. Enable **Play a third-place match** to set a separate **Third place** target. The defaults are 11, 15, 21, and 15 points, respectively. Each target accepts a whole number from 1 to 99. Set the win margin separately. Older events without a third-place target use the finals target until edited in **Scoring settings**.

Each ready match offers **Live scoring** and **Report final score**. Live scoring lets you choose a free court and first service, then opens large team score buttons. Tap the side that won each rally; traditional side-out rules determine whether to award a point or change service. Undo reverses the last rally. Keyboard focus stays on the same team after each press.

Scoring settings affect games that have not started. Started and completed games retain their target and win margin, including when correcting results later. Each match displays its own target. In double elimination, the upper and lower bracket finals use the semifinal target. The grand final and reset final use the finals target. Pools and round robin use the early-round target, and pool playoffs use their elimination stage. An event is marked **Completed** once every required match has a saved result, including third place when scheduled.

## Optional phone QR check-in

On localhost, open **Check-in QR** or a **Court QR**, then choose **Generate local QR → Open check-in in new tab**. The preview updates your local queue without internet. For players checking in from other phones, use the HTTPS deployment and enable phone check-in there.

**Check-in QR > Enable phone check-in** explicitly copies the current session to Supabase and creates a temporary anonymous organizer identity in this browser. It does not require a sign-in form, owner pass or membership approval.

- Player check-in and read-only display links are separate, revocable and valid for 12 hours.
- Players enter a name, level and optional partner. They can ready, pause/resume or leave their entry. The organizer controls teams and courts, and can share scoring access for a single game with staff.
- All devices need internet. Phones cannot open the computer's localhost URL; use the HTTPS deployment or a reachable network address.
- Keep the organizer browser's site data. History accounts do not transfer organizer control. History and temporary play Auth use separate storage keys.
- Existing local tabs reopen the shared session instead of continuing a separate queue. Starting a new session revokes its QR/display links.
- Shared writes use version checks. Connection loss pauses edits; offline writes are not replayed.

## Optional account history

From **Open Play → Results** or **Tournament → Winners**, choose **Player results QR** and select a player. In a shared session, you can generate a phone QR for that player’s completed games, scores, and outcomes. The link works without an account for seven days. Generating another QR for the same player replaces their previous link. On localhost or with a local session, **Preview results** opens the player report in the same browser. Online results links require migration 013.

**Save event to my history** stages a snapshot locally. Sign in only to keep it across devices, then confirm and save. Saving the same event again updates its snapshot. Saved events are read-only and show players and completed-game results.

Account sign-in and saved event history require internet. Choose **Keep playing locally** to return to the workspace while you’re offline.

Signing in alone never uploads a session. History sign-out does not sign out the organizer. Account-specific row-level security protects history; anonymous play identities cannot access it. A failed upload leaves the pending snapshot on the device.

## Supabase setup

No SQL is needed for one-device play. For shared check-in and history:

1. Run these files in SQL Editor, in order, once each:
   - `supabase/migrations/001_club.sql`
   - `supabase/migrations/002_player_platform.sql`
   - `supabase/migrations/003_open_play.sql`
   - `supabase/migrations/004_tournament_scoring.sql`
   - `supabase/migrations/005_court_queues.sql`
   - `supabase/migrations/006_called_open_play.sql`
   - `supabase/migrations/007_retire_extra_modes.sql`
   - `supabase/migrations/008_open_court_scoring.sql`
   - `supabase/migrations/009_tournament_courts.sql`
   - `supabase/migrations/010_direct_pair_matches.sql`
   - `supabase/migrations/011_remove_court_limit.sql`
   - `supabase/migrations/012_single_court_capacity.sql`
   - `supabase/migrations/013_player_result_links.sql`
2. If the project already has migrations, apply the outstanding files in order. **007** retires Social Mixer and Challenge Court from shared sessions. It disables their QR codes, clears their queues, and frees courts from unfinished games while keeping completed match records. The seed files are optional.
3. Enable **Anonymous Sign-Ins** in Authentication for temporary organizers and QR guests. Enable Email/Password for optional history accounts.
4. Configure Auth site and allowed redirect URLs for your Vercel URL and `http://localhost:5173`. Email confirmation follows project settings.
5. Set public configuration in Vercel Environment Variables or an untracked `.env.local`:

```dotenv
NEXT_PUBLIC_SUPABASE_URL=https://YOUR_PROJECT.supabase.co
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=YOUR_PUBLISHABLE_KEY
```

Build again after config changes. Never put a service-role key in the frontend. Database tests run against local PGlite and do not apply migrations to remote Supabase.

## Vercel

Import `Natch300/Dill-next`. Framework: **Other**. Install: `npm ci`. Build: `npm run build`. Output: `dist`. These settings are in `vercel.json`. Add public Supabase variables and deploy. Open Play remains account-free on Vercel.

Only app pages, styles, JavaScript, vendor bundles, assets and public config are published. SQL, environment files, tests and server scripts are excluded. Fonts and QR generation are served locally.

## Verification

With the local server running:

```powershell
npm test
npm run test:db
npm run test:browser
npm run test:offline
npm run test:pairing
npm run test:scoring
npm run test:substitutions
npm run test:platform
npm run build
```

Rules tests cover scoring, pairing, brackets, conflicts and migration. Database tests execute migrations and authorization policies against PostgreSQL via PGlite. Browser tests cover desktop/touch/keyboard controls, responsive layouts and persistence. `test:platform` mocks Supabase HTTP to verify optional accounts and separate Auth identities; it is not a live hosted-service test. Screenshots are in ignored `test-results/`.
