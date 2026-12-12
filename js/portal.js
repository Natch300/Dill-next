import {escapeHTML as escape, icon, field, setupComponents, brandMark} from './components.js';
import {EventHistory, HISTORY_DRAFT} from './event-history.js';
import {smoothLandingScroll, startLandingMotion, stopLandingMotion} from './landing-motion.js';
import {formats, tournamentPodium, tournamentStage, tournamentStatus} from './tournament.js';
import {isConnectionError, isLocalhost, LOCAL_PLAY_URL} from './runtime-mode.js';

const main = document.querySelector('#main');
const header = document.querySelector('#portal-header');
const footer = document.querySelector('#portal-footer');
let historyStore, notice = '', renderId = 0;
const accountConnectionMessage = 'Couldn’t reach account services. Connect to the internet to sign in or keep playing locally.';
const localPlayLink = label => `<a class="btn secondary" href="${LOCAL_PLAY_URL}">${label}</a>`;

function sharedPlayUrl() {
  const saved = localStorage.getItem('dill-next-active-play') || '';
  return /^club\.html\?session=[a-f0-9-]{36}&live=1#open\/queue$/.test(saved) ? saved : '';
}

const playOnDevice = () => isLocalhost(location.hostname) || !navigator.onLine;
const playUrl = () => playOnDevice() ? LOCAL_PLAY_URL : sharedPlayUrl() || 'club.html?play=1#open/queue';
const sessionLink = route => escape(playUrl().split('#')[0] + '#' + route);
const arrow = '<span class="action-arrow" aria-hidden="true">&#8599;</span>';
const startLink = (label = 'Start Open Play', style = 'primary') =>
  `<a class="btn ${style} launch-link" href="${escape(playUrl())}">${label} ${arrow}</a>`;

const playModes = [
  { name: 'Open Play', route: 'open/queue', icon: 'court', description: 'Check players in and call the next court.' },
  { name: 'Tournament', route: 'tournament/matches', icon: 'trophy', description: 'Run pools, brackets, and match scoring.' }
];

function brand() {
  return `<a class="brand" href="#home" aria-label="Dill Next home">${brandMark()}<span class="dill-wordmark">Dill Next</span></a>`;
}

function modeTiles() {
  return playModes.map(mode => `
    <a class="mode-tile" href="${sessionLink(mode.route)}">
      <span class="mode-icon">${icon(mode.icon)}</span>
      <span><strong>${mode.name}</strong><small>${mode.description}</small></span>
      ${arrow}
    </a>`).join('');
}

function chrome(playerResults = false) {
  footer.hidden = playerResults;
  if (playerResults) {
    header.innerHTML = `<div class="portal-frame portal-nav">${brand()}</div>`;
    footer.innerHTML = '';
    return;
  }
  const shared = playOnDevice() && navigator.onLine ? sharedPlayUrl() : '';
  header.innerHTML = `
    <div class="portal-frame portal-nav">
      ${brand()}
      <nav aria-label="Website navigation" class="portal-nav-links">
        <div class="play-disclosure" data-play-disclosure>
          <button class="btn play-trigger" type="button" data-play-toggle aria-expanded="false" aria-controls="play-menu">
            <span class="menu-desktop">Play modes ${icon('chevron')}</span>
            <span class="menu-mobile">${icon('menu')} Menu</span>
          </button>
          <div class="play-menu" id="play-menu" hidden>
            <div class="menu-modes">
              <p class="menu-label">Choose a play mode</p>
              <div class="menu-mode-grid">${modeTiles()}</div>
            </div>
            <div class="menu-tools">
              <p class="menu-label">Organizer tools</p>
              <a class="menu-tool" href="${sessionLink('open/pairing')}">${icon('people')} <span>Pairing board</span> ${arrow}</a>
              <a class="menu-tool" href="${sessionLink('display')}">${icon('monitor')} <span>Court display</span> ${arrow}</a>
              ${shared ? `<a class="menu-tool" href="${escape(shared)}">${icon('globe')} <span>Resume shared session</span> ${arrow}</a>` : ''}
              <a class="menu-tool" href="#history">${icon('clock')} <span>Event history</span> ${arrow}</a>
              <a class="menu-tool menu-mobile" href="#how">${icon('layout')} <span>How it works</span> ${arrow}</a>
            </div>
          </div>
        </div>
        <a class="nav-text portal-guide" href="#how">How it works</a>
        <a class="nav-text portal-history-link" href="#history">Event history</a>
      </nav>
      <div class="portal-start">${startLink('Open Play')}</div>
    </div>`;

  footer.innerHTML = `
    <div class="portal-frame portal-footer-inner">
      <div class="footer-main">
        <div class="footer-brand">${brand()}<p>Run pickleball sessions, from player check-in to the final point.</p></div>
        <nav aria-label="Play formats" class="footer-group"><h2>Play</h2>
          ${playModes.map(mode => `<a href="${sessionLink(mode.route)}">${mode.name}</a>`).join('')}
        </nav>
        <nav aria-label="Organizer tools" class="footer-group"><h2>Organize</h2>
          <a href="${sessionLink('open/pairing')}">Pairing board</a>
          <a href="${sessionLink('display')}">Court display</a>
          <a href="#history">Event history</a>
        </nav>
        <nav aria-label="Support" class="footer-group"><h2>Help</h2>
          <a href="#how">How it works</a>
          <a href="#faq">Common questions</a>
          <a href="${LOCAL_PLAY_URL}">Play on this device</a>
        </nav>
      </div>
      <div class="footer-base">
        <span class="footer-description">Pickleball session manager</span>
        <nav aria-label="Support" class="footer-quick-links"><a href="#faq">Questions</a><a href="${LOCAL_PLAY_URL}">Play on this device</a></nav>
        <a href="#home" data-back-to-top>Back to top <span aria-hidden="true">&#8593;</span></a>
      </div>
    </div>`;
}

function setPlayMenu(open, restoreFocus = false) {
  const toggle = header.querySelector('[data-play-toggle]');
  const menu = header.querySelector('#play-menu');
  if (!toggle || !menu) return;
  menu.hidden = !open;
  toggle.setAttribute('aria-expanded', String(open));
  if (restoreFocus) toggle.focus({preventScroll: true});
}

header.addEventListener('click', event => {
  const toggle = event.target.closest('[data-play-toggle]');
  if (toggle) setPlayMenu(toggle.getAttribute('aria-expanded') === 'false');
  else if (event.target.closest('#play-menu a')) setPlayMenu(false);
});

document.addEventListener('pointerdown', event => {
  if (!event.target.closest('[data-play-disclosure]')) setPlayMenu(false);
});

header.addEventListener('focusout', event => {
  if (event.target.closest('[data-play-disclosure]') && event.relatedTarget &&
      !event.relatedTarget.closest('[data-play-disclosure]')) setPlayMenu(false);
});

document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && header.querySelector('[data-play-toggle][aria-expanded="true"]')) {
    event.preventDefault();
    setPlayMenu(false, true);
  }
});

const questions = [
  ['Do I need to sign in?', 'Run Open Play, pair players, and score games without an account. Sign in when you want to save or revisit events across devices.'],
  ['Can I play without internet?', 'You can run the downloaded project on a local server without internet. The hosted website needs internet to load.'],
  ['How does phone check-in work?', 'Turn on phone check-in for a shared session and show the QR. Players enter their name, level, and optional partner. Shared check-in needs an internet connection.'],
  ['Who controls teams and scores?', 'The organizer manages pairings, court assignments, and results. Players can check in, mark themselves ready, pause, or leave the queue.']
];

function productPreview() {
  return `
    <div class="feature-grid">
      <article class="feature-card feature-pair" data-motion="reveal">
        <div data-spotlight-mount aria-hidden="true"></div>
        <div class="feature-copy"><p class="feature-label">${icon('people')} Pairing board</p>
          <h3>Set the teams before you call the court.</h3>
          <p>Drag players into partner slots, or tap a player and then a slot.</p>
          <a class="feature-link" href="${sessionLink('open/pairing')}">Open pairing board ${arrow}</a>
        </div>
        <div class="pair-sample" aria-hidden="true">
          <div class="sample-bar"><span>Player list</span><span>Assigned teams</span></div>
          <div class="pair-sample-grid">
            <div class="sample-stack"><span><i>AL</i>Alex</span><span><i>RV</i>River</span><span><i>SA</i>Sam</span></div>
            <div class="sample-slots"><div><i>AL</i><i>RV</i> Team A</div><span>+ Drop player here</span></div>
          </div>
        </div>
      </article>
      <article class="feature-card feature-bracket" data-motion="reveal">
        <div class="feature-copy"><p class="feature-label">${icon('trophy')} Tournament</p>
          <h3>See who advances.</h3><p>Run pools or a knockout bracket from the first match to the final.</p>
          <a class="feature-link" href="${sessionLink('tournament/bracket')}">Open brackets ${arrow}</a>
        </div>
        <div class="bracket-sample" aria-hidden="true">
          <div><span>Semifinals</span><strong>Team A <b>15</b></strong><strong>Team B <b>11</b></strong></div>
          <div class="sample-final"><span>Final</span><strong>Winner of SF1</strong></div>
        </div>
      </article>
      <article class="feature-card feature-score" data-motion="reveal">
        <div class="feature-copy"><p class="feature-label">${icon('play')} Live scoring</p>
          <h3>Keep score courtside.</h3><p>Tap the rally winner and see the next serve. Save the result when the game ends.</p>
          <a class="feature-link" href="${sessionLink('open/courts')}">View courts ${arrow}</a>
        </div>
        <div class="score-sample" aria-hidden="true">
          <div><small>Team A</small><strong>08</strong></div><div><small>Team B</small><strong>06</strong></div>
        </div>
      </article>
    </div>`;
}

function landing() {
  return `
    <section class="public-hero" aria-labelledby="hero-title">
      <figure class="hero-visual">
        <img class="hero-photo" src="assets/rally-hero.webp" alt="Two pickleball players mid-rally on an indoor court" width="1536" height="1024" fetchpriority="high">
      </figure>
      <div class="hero-stage portal-frame">
        <div class="hero-copy">
          <p class="hero-kicker" data-motion="hero">${icon('ball')} Pickleball session manager</p>
          <h1 id="hero-title" data-motion="hero">Own the <em>next point.</em></h1>
          <p class="hero-description" data-motion="hero">Call courts, build teams, and score every rally. One workspace from the first warm-up through match point.</p>
          <div class="hero-activate" data-motion="hero">
            <div class="hero-actions">${startLink()}<a class="btn hero-guide" href="#how">See how it works ${icon('chevron')}</a></div>
            <p class="hero-note">${icon('check')} No account needed to start.</p>
          </div>
        </div>
        <aside class="hero-score" aria-label="Starting score for doubles is zero, zero, two" data-motion="hero">
          <span class="hero-score-label">${icon('ball')} Doubles score call</span>
          <strong aria-hidden="true">0<span>&ndash;</span>0<span>&ndash;</span>2</strong>
          <a href="${sessionLink('open/courts')}">View courts ${arrow}</a>
        </aside>
      </div>
    </section>
    <nav class="hero-format portal-frame" aria-label="Open a workspace">
      ${playModes.map(mode => `<a href="${sessionLink(mode.route)}">${icon(mode.icon)} <span>${mode.name}</span>${arrow}</a>`).join('')}
    </nav>

    <section class="features-section portal-frame" id="how" aria-labelledby="feature-heading">
      <div class="portal-section-heading" data-motion="reveal"><h2 id="feature-heading">From check-in to match point.</h2><p>Set up your session, see who's up next, and keep the games moving.</p></div>
      ${productPreview()}
    </section>

    <section class="modes-section portal-frame" aria-labelledby="mode-heading" data-motion="reveal">
      <div class="portal-section-heading"><h2 id="mode-heading">Choose your play mode.</h2><p>Run a drop-in queue or organize a tournament. Both use the same courts.</p></div>
      <div class="landing-mode-grid">${modeTiles()}</div>
    </section>

    <section class="portal-frame faq-section" id="faq" aria-labelledby="faq-title" data-motion="reveal">
      <div><h2 id="faq-title">Before you play.</h2><p>Check-in, access, and session setup.</p></div>
      <div class="faq-list">${questions.map(([question, answer]) => `
        <details name="play-faq"><summary>${question}<span aria-hidden="true">${icon('plus')}</span></summary><p>${answer}</p></details>`).join('')}</div>
    </section>

    <section class="portal-frame portal-cta" id="story" data-motion="reveal">
      <div><h2>Ready to run a session?</h2><p>Start with empty courts and add your players as they arrive.</p></div>${startLink()}
    </section>`;
}

function authView(signup) {
  const tabs = `
    <nav class="auth-switch" aria-label="Account">
      <a href="#signin" ${signup ? '' : 'aria-current="page"'}>Sign in</a>
      <a href="#signup" ${signup ? 'aria-current="page"' : ''}>Create account</a>
    </nav>`;

  return `
    <section class="auth-layout portal-frame">
      <div class="auth-intro">
        ${brandMark()}
        <h1>Keep your game history.</h1>
        <p>Save players and results to revisit on any device.</p>
      </div>
      <form id="auth-form" class="panel auth-card">
        ${tabs}
        <h2>${signup ? 'Create your history account' : 'Welcome back'}</h2>
        <p>${signup ? 'Set up an account to keep your saved sessions in one place.' : 'Sign in to see your saved sessions.'}</p>
        ${signup ? field('name', 'Your name', 'text', '', 'required maxlength="60" autocomplete="nickname"') : ''}
        ${field('email', 'Email', 'email', '', 'required autocomplete="email"')}
        ${field('password', 'Password', 'password', '', `required minlength="8" autocomplete="${signup ? 'new-password' : 'current-password'}"`)}
        <input name="signup" type="hidden" value="${signup}">
        <p class="form-error" role="alert"></p>
        <button class="btn primary full" type="submit">${signup ? 'Create history account' : 'Sign in'} ${arrow}</button>
        <div class="archive-actions"><span class="muted">Account access requires internet.</span>${localPlayLink('Keep playing locally')}</div>
      </form>
    </section>`;
}

function pending() {
  try { return JSON.parse(localStorage.getItem(HISTORY_DRAFT) || 'null'); }
  catch { return null; }
}

const dateLabel = value => new Date(value).toLocaleString('en-PH', {timeZone: 'Asia/Manila'});
const archiveSummary = (players, games) => `
  <div class="archive-metrics"><span>${icon('people')} ${escape(players)} ${players === 1 ? 'player' : 'players'}</span><span>${icon('trophy')} ${escape(games)} completed ${games === 1 ? 'game' : 'games'}</span></div>`;
const archiveKind = kind => kind === 'tournament'
  ? `<span class="archive-kind">${icon('trophy')} Tournament</span>`
  : `<span class="archive-kind">${icon('court')} Open Play</span>`;
const archiveStatus = {registration: 'Registration', draft: 'Registration', active: 'In progress', completed: 'Completed'};

function historyView(entries) {
  const draft = pending();
  return `
    <div class="portal-frame archive-layout">
      <section class="archive-title">
        <div><span class="archive-icon">${icon('clock')}</span><h1>Event history</h1><p>Revisit saved players and results from past sessions.</p></div>
        ${startLink('Back to Open Play')}
      </section>
      ${notice ? `<p class="callout" role="status">${escape(notice)}</p>` : ''}
      ${draft ? `
        <section class="panel archive-draft">
          <div class="archive-draft-copy">${archiveKind(draft.kind)}<h2>Ready to save: ${escape(draft.title)}</h2>
            ${archiveSummary(draft.snapshot.players.length, draft.snapshot.matches.filter(match => match.status === 'final').length)}
            <p>Saving this event again replaces its previous snapshot.</p>
          </div>
          ${historyStore?.user ? `<form id="save-history-form">
            ${field('title', 'Event name', 'text', draft.title, 'required maxlength="100"')}
            <p class="form-error" role="alert"></p>
            <button class="btn primary" type="submit">Save event to my history</button>
          </form>` : '<p class="archive-draft-note">Sign in to save this snapshot. Your current session stays on this device.</p>'}
        </section>` : ''}
      ${historyStore?.user ? `
        <section class="archive-events">
          <div class="archive-section-heading"><h2>Saved events <span class="count">${entries.length}</span></h2><button class="btn secondary" data-action="logout">Sign out</button></div>
          <div class="event-cards">${entries.length ? entries.map(row => `
            <article class="panel archive-event">
              ${archiveKind(row.summary?.kind)}<h3>${escape(row.title)}</h3>
              ${archiveSummary(row.summary?.players ?? 0, row.summary?.games ?? 0)}
              <small>Saved ${escape(dateLabel(row.saved_at))}</small>
              <a class="btn secondary" href="#event/${escape(row.event_id)}">View event</a>
            </article>`).join('') : '<div class="panel archive-empty"><h3>No saved events yet</h3><p>Save an Open Play session from Results or Session settings, or save a tournament from its event page.</p></div>'}</div>
        </section>` : `
        <section class="panel archive-login">
          <div><span class="archive-icon">${icon('user')}</span><h2>Keep your history across devices</h2><p>A history account is optional. You can run a session before signing in.</p></div>
          <div class="archive-actions"><a class="btn primary" href="#signin">Sign in for history</a><a class="btn secondary" href="#signup">Create account</a></div>
        </section>`}
    </div>`;
}

function archiveResult(match, description, fallback = ['Side A', 'Side B']) {
  const points = match.result ?? match.scoring?.points;
  const status = {bye: 'Bye', void: 'Not needed', ready: 'Ready', assigned: 'On court', playing: 'In progress', waiting: 'Pending'};
  return `<article class="result-row">
    <div><strong>${escape(match.sides[0]?.name || fallback[0])}</strong> vs <strong>${escape(match.sides[1]?.name || fallback[1])}</strong>
      <small>${escape(description)}${match.finished ? ' &middot; ' + escape(dateLabel(match.finished)) : ''}</small>
    </div>
    <span class="result-score">${points ? escape(points.join(' - ')) : status[match.status] || 'Unscored'}</span>
  </article>`;
}

function archivedTournamentMatches(tournament, matches) {
  const groups = new Map();
  const sectionNames = {Winners: 'Winners bracket', Lower: 'Lower bracket'};
  for (const match of matches) {
    const section = match.section || 'Bracket';
    if (!groups.has(section)) groups.set(section, new Map());
    const rounds = groups.get(section);
    if (!rounds.has(match.round)) rounds.set(match.round, []);
    rounds.get(match.round).push(match);
  }
  return Array.from(groups, ([section, rounds]) => `
    <section class="archive-stage"><h3>${escape(sectionNames[section] || section)}</h3>
      ${Array.from(rounds.entries()).sort(([a], [b]) => a - b).map(([round, games]) => {
        const match = games.find(game => !game.thirdPlace) || games[0];
        let heading = `Round ${round}`;
        if (section === 'Finals') heading = match.resetOf ? 'Reset final' : 'Grand final';
        else if (section !== 'Pool play' && tournament.format !== 'double') {
          heading = {semifinal: 'Semifinals', final: 'Final'}[tournamentStage(tournament, match, matches)] || heading;
        }
        return `<div class="archive-round"><h4>${escape(heading)}</h4><div class="results-list">${games.map(game =>
          archiveResult(game, [game.pool ? 'Pool ' + game.pool : '', game.label].filter(Boolean).join(' · '),
            game.status === 'bye' ? ['Bye', 'Bye'] : ['To be decided', 'To be decided'])
        ).join('')}</div></div>`;
      }).join('')}
    </section>`).join('');
}

function archivedWinners(tournament, matches) {
  const podium = tournamentPodium(tournament, matches);
  const placements = {1: 'Champion', 2: 'Runner-up', 3: 'Third place'};
  return `<section class="panel archive-winners"><h2>Winners</h2>${podium.length ? `
    <ol class="archive-podium">${podium.map(entry => `
      <li><span class="archive-placement">${placements[entry.place]}</span><strong>${escape(entry.name)}</strong></li>`).join('')}</ol>`
    : '<p>No winners were recorded when this snapshot was saved.</p>'}</section>`;
}

function eventView(detail) {
  const snapshot = detail.snapshot, games = snapshot.matches.filter(match => match.status === 'final');
  const tournament = detail.summary?.kind === 'tournament' ? snapshot.tournament : null;
  const metadata = tournament && [formats[tournament.format], tournament.division, archiveStatus[tournamentStatus(tournament, snapshot.matches)]].filter(Boolean).join(' · ');
  return `
    <div class="portal-frame archive-layout">
      <section class="archive-title"><div>${archiveKind(detail.summary?.kind)}<h1>${escape(detail.title)}</h1>
        ${metadata ? `<p class="archive-event-meta">${escape(metadata)}</p>` : ''}
        ${archiveSummary(snapshot.players.length, games.length)}</div><a class="btn secondary" href="#history">All events</a></section>
      ${tournament ? archivedWinners(tournament, snapshot.matches) : ''}
      <div class="archive-report">
        ${tournament ? `<section class="panel"><h2>Tournament matches</h2>${archivedTournamentMatches(tournament, snapshot.matches) || '<p>No matches had been created when this snapshot was saved.</p>'}</section>`
          : `<section class="panel"><h2>Game results</h2><div class="results-list">${games.map(match => archiveResult(match, match.label || match.mode)).join('') || '<p>No completed games in this snapshot.</p>'}</div></section>`}
        <section class="panel"><h2>Players</h2><div class="history-players">${snapshot.players.map(player => `<span>${escape(player.name)} <small>${escape(player.skill)}</small></span>`).join('')}</div></section>
      </div>
    </div>`;
}

function playerMatchResult(match) {
  const [sideA, sideB] = [match.side_a || 'Side A', match.side_b || 'Side B'];
  const mode = match.mode === 'tournament' ? 'Tournament' : 'Open Play';
  const context = [mode, match.label, match.court_name].filter(Boolean).map(escape).join(' · ');
  const outcome = ['Win', 'Loss', 'Unscored'].includes(match.outcome) ? match.outcome : 'Unscored';
  const score = Array.isArray(match.score) && match.score.length === 2 ? match.score : null;
  return `<article class="player-match-result">
    <div class="player-match-details">
      <p class="player-match-context">${context}</p>
      <h3>${escape(sideA)} <span>vs</span> ${escape(sideB)}</h3>
      ${match.finished ? `<time datetime="${escape(match.finished)}">${escape(dateLabel(match.finished))}</time>` : ''}
    </div>
    <div class="player-match-score">
      ${score ? `<strong aria-label="${escape(`${sideA} ${score[0]}, ${sideB} ${score[1]}`)}">${escape(score.join('–'))}</strong>` : ''}
      <span class="player-match-outcome" data-outcome="${outcome.toLowerCase()}">${outcome}</span>
    </div>
  </article>`;
}

function playerResultsView(report) {
  const games = report.matches ?? [];
  return `<div class="portal-frame archive-layout player-results-layout" data-player-results>
    <section class="archive-title">
      <div><span class="archive-icon">${icon('trophy')}</span><h1>${escape(report.player_name)}’s results</h1>
        <p>${escape(report.session_title)}</p>
      </div>
    </section>
    <section class="panel" aria-labelledby="player-games-heading">
      <h2 id="player-games-heading">Completed games <span class="count">${games.length}</span></h2>
      <div class="player-results-list">${games.map(playerMatchResult).join('') || '<p>No completed games yet.</p>'}</div>
    </section>
  </div>`;
}

function playerResultsMessage(title, message, {retry = false, loading = false} = {}) {
  return `<div class="portal-frame archive-layout player-results-layout" data-player-results>
    <section class="panel archive-empty" ${loading ? 'role="status"' : ''}>
      <h1>${title}</h1>
      ${message ? `<p>${message}</p>` : ''}
      ${retry ? '<button class="btn secondary" type="button" data-action="retry-player-results">Try again</button>' : ''}
    </section>
  </div>`;
}

async function renderPlayerResults(token, {generation, focus, local}) {
  const unavailable = () => playerResultsMessage('Results link unavailable', 'Ask the organizer for a current results QR.');
  const reconnect = () => playerResultsMessage('Connect to see your results', 'Check your internet connection and try again.', {retry: true});
  if (!token) {
    main.innerHTML = unavailable();
  } else if (!local && !navigator.onLine) {
    main.innerHTML = reconnect();
  } else {
    main.innerHTML = playerResultsMessage('Loading player results…', '', {loading: true});
    try {
      const {readPlayerResults} = await import('./player-results.js');
      const report = await readPlayerResults(token, {local});
      if (generation !== renderId) return;
      main.innerHTML = report ? playerResultsView(report) : unavailable();
    } catch (error) {
      if (generation !== renderId) return;
      main.innerHTML = !local && isConnectionError(error) ? reconnect() : unavailable();
    }
  }
  if (focus) main.focus({preventScroll: true});
}

function focusSection(route, {smooth = false} = {}) {
  const section = document.getElementById(route);
  if (!section) return;
  const title = section.querySelector('h2') || section;
  title.tabIndex = -1;
  title.focus({preventScroll: true});
  if (!smooth || !smoothLandingScroll(section)) section.scrollIntoView();
}

function accountOfflineView(route){
  const signingIn=route==='signin'||route==='signup';
  return `<div class="portal-frame archive-layout"><section class="panel archive-empty" data-account-offline>
    <h1>${signingIn?'Sign in requires internet':'Event history requires internet'}</h1>
    <p>Connect to access your account. You can run your session on this device without signing in.</p>
    ${pending()?'<p>Your event is ready to save when you reconnect.</p>':''}
    <div class="archive-actions">${localPlayLink('Keep playing locally')}</div>
  </section></div>`;
}

async function render({focus = false} = {}) {
  const generation = ++renderId;
  const [route, id, localToken] = (location.hash.slice(1) || 'home').split('/');
  chrome(route === 'player-results');
  main.className = 'portal-main';

  if (route === 'player-results') {
    stopLandingMotion();
    const local = id === 'local';
    await renderPlayerResults(local ? localToken : id, {generation, focus, local});
    return;
  }
  if (!['history', 'signin', 'signup', 'event'].includes(route)) {
    if (!main.querySelector('.public-hero')) main.innerHTML = landing();
    startLandingMotion(main, {intro:route === 'home'});
    if (['story', 'how', 'faq'].includes(route)) requestAnimationFrame(() => focusSection(route));
    else if (focus) main.focus({preventScroll: true});
    return;
  }
  stopLandingMotion();
  if(!navigator.onLine){
    main.innerHTML=accountOfflineView(route);
    if(focus)main.focus({preventScroll:true});
    return;
  }
  if (route === 'signin' || route === 'signup') {
    main.innerHTML = authView(route === 'signup');
    if (focus) main.focus({preventScroll: true});
    return;
  }

  main.innerHTML = '<div class="portal-frame archive-layout"><section class="panel archive-empty" role="status">Loading your history...</section></div>';
  try {
    historyStore ||= await new EventHistory().init();
    const entries = historyStore.user && route === 'history' ? await historyStore.list() : [];
    const detail = historyStore.user && route === 'event' ? await historyStore.get(id) : null;
    if (generation !== renderId) return;
    main.innerHTML = detail ? eventView(detail) : historyView(entries);
    if (focus && document.activeElement === document.body) main.focus({preventScroll: true});
  } catch (error) {
    if (generation !== renderId) return;
    const message=isConnectionError(error)?accountConnectionMessage:error.message;
    main.innerHTML = `<div class="portal-frame archive-layout"><section class="panel archive-empty"><h1>History is unavailable right now.</h1><p>Your current session and pending snapshot are still on this device.</p><div class="archive-actions"><a class="btn quiet" href="#signin">Sign in</a> ${localPlayLink('Keep playing locally')}</div><p class="form-error" role="alert">${escape(message)}</p></section></div>`;
  }
}

function showError(error, source = main) {
  let alert = source.querySelector('.form-error');
  if (!alert) {
    alert = document.createElement('p');
    alert.className = 'form-error';
    alert.setAttribute('role', 'alert');
    source.prepend(alert);
  }
  alert.textContent = isConnectionError(error)?accountConnectionMessage:error.message;
}

document.addEventListener('submit', async event => {
  const form = event.target;
  if (!['auth-form', 'save-history-form'].includes(form.id)) return;
  event.preventDefault();
  const data = Object.fromEntries(new FormData(form));
  const button = form.querySelector('[type="submit"]');
  button.disabled = true;
  try {
    if(!navigator.onLine)throw new Error(accountConnectionMessage);
    historyStore ||= await new EventHistory().init();
    if (form.id === 'auth-form') {
      const result = await historyStore.signIn({...data, signup: data.signup === 'true'});
      notice = result.confirmation ? 'Check your email to confirm your account, then return to sign in. Your pending event stays on this device.' : '';
      location.hash = 'history';
    } else {
      const draft = pending();
      if (!draft) throw new Error('Return to your session and choose the event to save.');
      await historyStore.save({...draft, title: data.title});
      localStorage.removeItem(HISTORY_DRAFT);
      notice = 'Event saved to your history.';
      await render();
    }
  } catch (error) {
    showError(error, form);
  } finally {
    if (button.isConnected) button.disabled = false;
  }
});

document.addEventListener('click', async event => {
  if (event.target.closest('[data-action="retry-player-results"]')) {
    await render({focus: true});
    return;
  }
  const button = event.target.closest('[data-action="logout"]');
  if (!button) return;
  button.disabled = true;
  try {
    await historyStore.signOut();
    notice = 'Signed out. Your current session is still on this device.';
    await render();
  } catch (error) {
    showError(error, button.closest('.archive-events') || main);
    button.disabled = false;
  }
});

setupComponents();
document.addEventListener('click', event => {
  if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  const anchor = event.target.closest('a[href^="#"]');
  const section = anchor?.hash.slice(1);
  if (section === 'main' && main.querySelector('[data-player-results]')) {
    event.preventDefault();
    main.focus();
    return;
  }
  if (!['story', 'how', 'faq'].includes(section) || !main.querySelector('.public-hero')) return;
  event.preventDefault();
  if (location.hash !== anchor.hash) history.pushState(null, '', anchor.hash);
  requestAnimationFrame(() => focusSection(section, {smooth:true}));
});
window.addEventListener('hashchange', () => {
  setPlayMenu(false);
  if (location.hash === '#main') return;
  if (!['#story', '#how', '#faq'].includes(location.hash)) window.scrollTo(0, 0);
  render({focus: true});
});
window.addEventListener('online', () => {
  if(main.querySelector('[data-account-offline], [data-action="retry-player-results"]'))render();
});
window.addEventListener('pagehide', stopLandingMotion);
window.addEventListener('pageshow', event => {
  if (event.persisted && main.querySelector('.public-hero')) startLandingMotion(main);
});
footer.addEventListener('click', event => {
  if (event.target.closest('[data-back-to-top]') && location.hash === '#home') {
    event.preventDefault();
    window.scrollTo(0, 0);
    header.querySelector('.brand')?.focus({preventScroll: true});
  }
});
render();
