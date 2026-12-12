import {stageHistory} from './event-history.js';
import { ClubStore } from './club-store.js';
import { PairingBoard } from './pairing-board.js';
import { modes, skills, player, activeMatch, nextGroup, nextCourtGroup, eligible, estimateWait, busyPlayers, clearableOpenEntries, openCourtTarget, openPlayRules, openPlayTargets, openPlayUsesCourt, tournamentUsesCourt, availablePairMatchPlayers, openReplacementPlayers, canClearTournamentEntrants } from './engine.js';
import { COURT_CAPACITY, courtCapacity, courtPlayerIds, courtCheckIn } from './court-queues.js';
import { formats, divisions, standings, tournamentRules, hasPlayoffs, supportsThirdPlace, tournamentStage, tournamentTarget, tournamentPodium } from './tournament.js';
import { scoreCall, serviceCourt, gamePoint } from './scoring.js';
import { escapeHTML as esc, icon, brandMark, button as btn, picker, field, stepper, initials, formatDate, contrastText, setupComponents } from './components.js';
import { LOCAL_PLAY_URL, isConnectionError, isLocalhost } from './runtime-mode.js';
import { playersWithResults, previewPlayerResults } from './player-results.js';

const store = new ClubStore();
const main = document.querySelector('#main'), dialog = document.querySelector('#sheet');
let mode = 'open', tab = 'courts', scoringId = null, round = 1, bracketSection = 'Winners', toastTimer, search = '';
let lastFocus = null;
let poolFilter='all', roundFilter='all', matchStatusFilter='all', playoffViewedEvent=null, queueSearch='';
let matchFiltersOpen=false, matchFiltersEvent=null;
let routeCourtId = null;
let podiumRevealKey = '';
const s = () => store.state;
const organizer = () => store.role === 'organizer';
const staffInvites = new Map();
const phoneLayout = window.matchMedia('(max-width: 650px), (max-width: 900px) and (pointer: coarse) and (max-height: 500px)');
const pairingBoard=new PairingBoard({store,render,notify,confirmReload:confirmPairingReload});
const modeIcon = { open: 'court', tournament: 'trophy' };
const gameRules=m=>m.mode==='tournament'?tournamentRules(s().tournament?.id===m.eventId?s().tournament:s().events.find(t=>t.id===m.eventId),m,s().matches):openPlayRules(s(),m);
const stateLabel = { available: 'Available', called: 'Called', playing: 'In play', reserved: 'Reserved', closed: 'Closed', assigned: 'Assigned', final: 'Final', ready: 'Ready', waiting: 'Waiting', bye: 'Bye', void: 'Not needed', cancelled: 'Cancelled' };
const badge = status => `<span class="badge ${status}">${esc(stateLabel[status] || status)}</span>`;
const empty = (title, detail, action = '') => `<div class="empty">${icon('court')}<h3>${title}</h3><p>${detail}</p>${action}</div>`;
function notify(message, error = false) { const toast = document.querySelector('#toast'); toast.textContent = message; toast.className = `show ${error ? 'is-error' : ''}`; clearTimeout(toastTimer); toastTimer = setTimeout(() => toast.classList.remove('show'), error ? 10000 : 4500); }
function go(nextMode, nextTab = 'courts', courtId = null) { location.hash = `${nextMode}/${nextTab}${courtId?'/'+courtId:''}`; }
function readRoute() {
  const previousMode = mode;
  const previousTab = tab;
  const previousCourt = routeCourtId;
  let [m, t, courtId] = location.hash.slice(1).split('/');
  if (m === 'mixer' || m === 'challenge') {
    m = 'open';
    t = 'queue';
    courtId = s().courts.some(court => court.id === courtId) ? courtId : null;
    const url = new URL(location.href);
    url.hash = `${m}/${t}${courtId ? '/'+courtId : ''}`;
    history.replaceState(history.state, '', url);
  }
  mode = Object.hasOwn(modes, m) || m === 'display' ? m : 'open';
  const tabs = tabsFor(mode);
  tab = tabs.some(([id]) => id === t) || (mode==='tournament'&&t==='check-in') ? t : tabs[0]?.[0] || 'courts';
  routeCourtId = ['queue','pairing','check-in'].includes(tab) && s().courts.some(court=>court.id===courtId) ? courtId : null;
  const changed = previousMode!==mode || previousTab!==tab || previousCourt!==routeCourtId;
  if(changed){
    queueSearch = '';
    if(mode!==previousMode){round=1;bracketSection='Winners';}
  }
  render();
  if(changed&&phoneLayout.matches)window.scrollTo({top:0,behavior:'instant'});
}
function tabsFor(m) {
  return m === 'tournament' ? [['matches','Matches'],['bracket','Bracket'],['winners','Winners'],['standings','Standings'],['entries','Entrants'],['pairing','Pairing board'],['courts','Courts']]
    : [['courts','Courts'],['queue','Queue'],['pairing','Pairing board'],['history','Results']];
}
function courtQueueTab(kind){
  return kind==='tournament'?'check-in':'queue';
}
function courtQueueHash(kind,courtId){
  return `#${kind}/${courtQueueTab(kind)}/${courtId}`;
}
function courtCount(kind,courtId){
  return courtPlayerIds(s(),kind,courtId).size;
}
function courtCountText(count,capacity,separator=' of '){
  return capacity===null?String(count):`${count}${separator}${capacity}`;
}
function playerCountText(count,capacity){
  return `${courtCountText(count,capacity)} ${capacity===null&&count===1?'player':'players'}`;
}
function courtForMode(kind,courtId){
  return kind==='tournament'?tournamentUsesCourt(s(),courtId):openPlayUsesCourt(s(),courtId);
}
function availableMatchCourts(kind){
  return s().courts.filter(court=>court.status==='available'&&courtForMode(kind,court.id));
}
function navItems(mobile = false) {
  return Object.entries(modes).map(([key, label]) => `
    <a href="#${key}/${tabsFor(key)[0][0]}" ${mode === key ? 'aria-current="page"' : ''} aria-label="${label}">
      <span class="nav-glyph">${icon(modeIcon[key])}</span><span>${label}</span>
      ${mobile?'':`<span class="nav-indicator">${icon('chevron-right')}</span>`}
    </a>`).join('');
}

function workspaceBrand(href) {
  return `<a class="brand" href="${href}" aria-label="Dill Next">${brandMark()}<span class="dill-wordmark">Dill Next</span></a>`;
}

function renderHeader() {
  const display = mode === 'display' || store.role === 'display';
  const inWorkspace = organizer() && !display;
  const connected = store.live && store.status.startsWith('Live');
  const connectionLabel = store.role==='scorer' ? (connected?'Staff scoring':store.staffError?'Link unavailable':'Connecting') : store.live ? (connected ? 'Shared session' : 'Reconnecting') : 'Saved on this device';
  const sidebar = document.querySelector('#workspace-sidebar');
  sidebar.hidden = !inWorkspace;
  sidebar.innerHTML = inWorkspace ? `
    <div class="workspace-identity">${workspaceBrand('#open/courts')}<span>Organizer</span></div>
    <div class="workspace-nav-group">
      <p>Play modes</p>
      <nav class="mode-nav" aria-label="Play modes">${navItems()}</nav>
    </div>
    <div class="workspace-sidebar-bottom">
      <div class="sidebar-session">
        <span class="sidebar-session-icon">${icon('court')}</span>
        <div><strong>${esc(s().session.title)}</strong><small>${s().courts.length} courts in this session</small></div>
      </div>
      <a class="workspace-exit" href="./">${icon('globe')} <span>Public website</span>${icon('arrow')}</a>
    </div>` : '';

  const currentSection = tab==='check-in'?'Court check-in':tabsFor(mode).find(([id]) => id === tab)?.[1];
  const context = inWorkspace ? `
    <div class="workspace-crumb" aria-label="Current location">
      ${icon(modeIcon[mode])}<span>${esc(modes[mode])}</span>
      ${icon('chevron-right')}<strong>${esc(currentSection)}</strong>
    </div>` : '';
  const tools = inWorkspace ? `
    ${btn(icon('monitor')+'<span>Court display</span>', 'display', 'aria-label="Court display"', 'workspace-tool')}
    ${btn(icon('settings'), 'settings', 'aria-label="Session settings"', 'icon-btn workspace-tool')}
    ${btn(icon('clock'), 'account', 'aria-label="My event history"', 'icon-btn workspace-tool')}` : '';
  document.querySelector('#header').innerHTML = `
    <div class="workspace-topbar">
      ${workspaceBrand(inWorkspace?'#open/courts':'./')}
      ${context}
      <div class="topbar-access">
        <span class="connection ${connected?'live':''}" title="${esc(store.status)}"><i aria-hidden="true"></i><span>${connectionLabel}</span></span>
        <div class="top-actions">${tools}</div>
      </div>
    </div>`;
  document.querySelector('#mobile-nav').innerHTML=inWorkspace?navItems(true):'';
  document.body.classList.toggle('organizer-shell',inWorkspace);
  document.body.classList.toggle('display-mode',display);
}

function sessionOverview() {
  const state = s();
  const event = mode === 'tournament' ? state.tournament : null;
  const occupied = state.courts.filter(court => court.matchId).length;
  const sessionData = {
    open: [state.settings.openSize === 4 ? 'Doubles' : 'Singles', eligible(state).reduce((count, row) => count + row.playerIds.length, 0), 'Waiting players'],
    tournament: [formats[event?.format] || 'Registration', event?.entrants.length || 0, 'Entrants']
  };
  const [format, count, countLabel] = sessionData[mode];
  const played = state.matches.filter(match => match.status === 'final' && match.mode === mode && (!event || match.eventId === event.id)).length;
  const title = event?.name || state.session.title;
  const scopedControls = routeCourtId&&['queue','check-in'].includes(tab);
  const action = mode === 'tournament' ? ['New event','new-event'] : ['Add player','add-player'];
  const stats = [
    {name:'Courts occupied', value:occupied, total:state.courts.length, glyph:'court'},
    {name:countLabel, value:count, glyph:'people'},
    {name:'Games finished', value:played, glyph:'check'}
  ];
  return `
    <section class="session-banner workspace-overview" aria-labelledby="session-title">
      <div class="workspace-title-row">
        <div class="workspace-title">
          <div class="workspace-mode-mark">${icon(modeIcon[mode])}</div>
          <div class="workspace-title-copy">
            <h1 id="session-title">${esc(modes[mode])}<span class="heading-dot">.</span></h1>
            <p>${title !== modes[mode] ? `<span>${esc(title)}</span>` : ''}<span class="format-chip">${esc(format)}</span></p>
          </div>
        </div>
        ${scopedControls?'':`<div class="heading-actions">
          ${btn(icon('qr')+' Check-in QR','share',routeCourtId?`data-court="${routeCourtId}"`:'','quiet')}
          ${btn(icon('plus')+' '+action[0],action[1],routeCourtId?`data-court="${routeCourtId}"`:'','primary')}
        </div>`}
      </div>
      <div class="workspace-stats" aria-label="Session overview">
        ${stats.map(stat => `<article class="workspace-stat">
          <span class="workspace-stat-icon">${icon(stat.glyph)}</span>
          <div><span>${stat.name}</span><strong>${stat.value}${stat.total?`<small> / ${stat.total}</small>`:''}</strong></div>
          ${stat.total?`<progress aria-label="Courts occupied" max="${stat.total}" value="${stat.value}"></progress>`:''}
        </article>`).join('')}
      </div>
    </section>`;
}
function workspaceFooter() {
  return `<footer class="page-footer workspace-footer">
    <span>${icon('clock')} <span>Times shown in Philippine time</span></span>
    <nav aria-label="Workspace links"><a href="./#how">How it works</a><a href="./#history">Event history</a><a href="./">Dill Next website ${icon('arrow')}</a></nav>
  </footer>`;
}
function sectionNavigation() {
  const glyphs = { courts:'court',queue:'people',pairing:'layout',history:'file',matches:'play',bracket:'bracket',winners:'trophy',standings:'layers',entries:'people' };
  return `<div class="section-bar"><nav class="section-tabs" aria-label="${esc(modes[mode])} sections">
    ${tabsFor(mode).map(([id,label])=>`<a href="#${mode}/${id}${routeCourtId&&mode==='open'&&['queue','pairing'].includes(id)?'/'+routeCourtId:''}" ${tab===id||tab==='check-in'&&id==='courts'?'aria-current="page"':''} ${id==='pairing'?'aria-label="Pairing board"':''}>
      ${icon(glyphs[id])}${id==='pairing'?'<span class="section-label"><span class="section-label-full">Pairing board</span><span class="section-label-short" aria-hidden="true">Pairing</span></span>':label}${id==='queue'?`<span class="section-count">${eligible(s(),'open',routeCourtId).length}</span>`:''}
    </a>`).join('')}
  </nav></div>`;
}
const shellObserver = new ResizeObserver(entries=>{
  for(const {target} of entries){
    if(target.id==='mobile-nav')updateDockOffset(target);
    else updateSectionOffset(target);
  }
});
function updateSectionOffset(bar){
  const sticky = getComputedStyle(bar).position==='sticky';
  main.style.setProperty('--phone-section-offset',`${sticky?Math.ceil(bar.getBoundingClientRect().height)+4:4}px`);
}
function updateDockOffset(dock){
  const box = dock.getBoundingClientRect();
  const clearance = box.width>box.height ? Math.ceil(box.height)+16 : 0;
  document.documentElement.style.setProperty('--phone-dock-clearance',`${clearance}px`);
}
function render() {
  shellObserver.disconnect();
  const pairingScroll=pairingBoard.captureScroll();
  const focusedSearch = document.activeElement?.matches('[data-queue-search]') ? document.activeElement : null;
  const checkedEntries = tab==='queue' ? new Set([...main.querySelectorAll('[name="stackEntry"]:checked')].map(input=>input.value)) : null;
  const previousSections = main.querySelector('.section-tabs');
  const previousSectionScroll = previousSections?.scrollLeft ?? 0;
  const previousSectionHash = previousSections?.querySelector('[aria-current]')?.hash;
  const focusedNav = document.activeElement?.closest('.section-tabs a, .mode-nav a, #mobile-nav a');
  const focusedNavGroup = focusedNav?.closest('nav');
  document.documentElement.style.setProperty('--accent', s().settings.accent);
  document.documentElement.style.setProperty('--on-accent', contrastText(s().settings.accent));
  renderHeader();
  if(store.role==='scorer'){renderStaffScoring();return;}
  const dock=document.querySelector('#mobile-nav');
  updateDockOffset(dock);
  shellObserver.observe(dock);
  if (store.role === 'display' || mode === 'display') { main.innerHTML = displayView(); return; }
  if (['guest','member'].includes(store.role)) { document.body.classList.add('player-mode'); main.innerHTML = guestView() + (store.role==='member'?`<section class="member-courts"><h2>Club court board</h2><div class="court-grid">${s().courts.map(c=>courtCard(c,true)).join('')}</div></section>`:''); return; } document.body.classList.remove('player-mode');
  if(store.role==='visitor'){main.innerHTML=`<section class="welcome"><h1>This is a shared session.</h1><p>Open the player check-in link from its organizer. To manage it, use the browser that started the session.</p><a class="btn primary" href="${LOCAL_PLAY_URL}">Open Play on this device</a></section>`;return;}
  main.innerHTML = `${sessionOverview()}
    ${sectionNavigation()}
    ${workspaceView()}
    ${workspaceFooter()}`;
  const sections = main.querySelector('.section-tabs');
  const sectionBar = sections.parentElement;
  updateSectionOffset(sectionBar);
  shellObserver.observe(sectionBar);
  const current = sections.querySelector('[aria-current]');
  if(current && sections.scrollWidth > sections.clientWidth){
    if(current.hash === previousSectionHash) sections.scrollLeft = previousSectionScroll;
    else {
      const track = sections.getBoundingClientRect();
      const link = current.getBoundingClientRect();
      sections.scrollLeft += Math.max(0, link.right - track.right);
    }
  }
  if(tab==='pairing'){pairingBoard.filterRoster();pairingBoard.restoreScroll(pairingScroll);requestAnimationFrame(()=>pairingBoard.drawConnections());}
  if(tab==='queue'){
    if(checkedEntries.size){
      for(const input of main.querySelectorAll('[name="stackEntry"]'))input.checked=checkedEntries.has(input.value);
      syncQueueSelection();
    }
    filterQueue();
    const searchInput = main.querySelector('[data-queue-search]');
    if(focusedSearch&&searchInput){
      searchInput.focus({preventScroll:true});
      searchInput.setSelectionRange(focusedSearch.selectionStart,focusedSearch.selectionEnd);
    }
  }
  if(focusedNavGroup){
    const selector = focusedNavGroup.id?'#mobile-nav':focusedNavGroup.classList.contains('mode-nav')?'.mode-nav':'.section-tabs';
    const replacement = [...document.querySelectorAll(`${selector} a`)].find(link=>link.hash===focusedNav.hash);
    replacement?.focus({preventScroll:true});
  }
  if (scoringId && dialog.open) renderScoring(scoringId);
  if(mode==='tournament'&&tab==='bracket')requestAnimationFrame(drawBracketConnections);
}
function workspaceView(){
  if(routeCourtId&&!courtForMode(mode,routeCourtId)){
    return `<section class="panel">${courtQueuePicker(mode,tab)}${empty('This court is unavailable here','Choose a court assigned to this play mode.',`<a class="btn secondary" href="#${mode}/courts">View courts</a>`)}</section>`;
  }
  if(tab==='pairing')return (mode==='open'?courtQueuePicker('open','pairing'):'')+pairingBoard.viewHTML(mode,routeCourtId);
  if(mode==='tournament'){
    if(tab==='courts'){
      const event=s().tournament;
      const action=event?.status==='completed'?'':event?btn(icon('court')+' Tournament courts','tournament-courts','','secondary small'):btn('Create tournament','new-event','','primary small');
      return courtsBoard('Tournament courts',action);
    }
    if(tab==='check-in')return tournamentCheckInView();
    return tournamentView();
  }
  if(tab==='history')return historyView();
  return tab==='queue'?queueView():courtWorkspace();
}
function drawBracketConnections() {
  const board=main.querySelector('.bracket');if(!board||innerWidth<=650)return;
  board.querySelector('.bracket-connectors')?.remove();
  const bounds=board.getBoundingClientRect(), visible=new Map([...board.querySelectorAll('[data-match]')].map(el=>[el.dataset.match,el]));
  const paths=[];
  for(const m of s().matches){const dest=visible.get(m.id);if(!dest)continue;for(const source of m.sources||[]){const src=visible.get(source.match);if(!src)continue;
    const a=src.getBoundingClientRect(),b=dest.getBoundingClientRect(),x1=a.right-bounds.left+board.scrollLeft,y1=a.top+a.height/2-bounds.top,x2=b.left-bounds.left+board.scrollLeft,y2=b.top+b.height/2-bounds.top,mid=(x1+x2)/2;
    paths.push(`<path d="M${x1},${y1}H${mid}V${y2}H${x2}"/>`);
  }}
  board.insertAdjacentHTML('afterbegin',`<svg class="bracket-connectors" width="${board.scrollWidth}" height="${board.scrollHeight}" aria-hidden="true">${paths.join('')}</svg>`);
}
window.addEventListener('resize',()=>requestAnimationFrame(drawBracketConnections));
main.addEventListener('change',event=>{
  const {name,value}=event.target;
  if(!['poolFilter','roundFilter','matchStatusFilter'].includes(name))return;
  if(name==='poolFilter')poolFilter=value;
  if(name==='roundFilter')roundFilter=value;
  if(name==='matchStatusFilter')matchStatusFilter=value;
  matchFiltersOpen=event.target.closest('.match-filter-panel').open;
  render();
  main.querySelector(`[name="${name}"]`)?.closest('.picker')?.querySelector('.picker-trigger')?.focus({preventScroll:true});
});
main.addEventListener('toggle',event=>{
  if(event.target.matches?.('.match-filter-panel')&&event.target.isConnected&&phoneLayout.matches){
    matchFiltersOpen=event.target.open;
  }
},true);
function manageCourtsButton() {
  return btn(icon('settings')+' Manage courts', 'manage-courts', '', 'small');
}
function courtQueuePicker(kind,subtab=courtQueueTab(kind)){
  const courts = s().courts.filter(court=>courtForMode(kind,court.id));
  const scoped = courts.some(court=>court.id===routeCourtId);
  const capacity=courtCapacity(s());
  const options = courts.map(court=>`<option value="${court.id}" ${court.id===routeCourtId?'selected':''}>${esc(court.name)} · ${courtCountText(courtCount(kind,court.id),capacity,'/')}${court.status==='closed'?' · Closed':''}</option>`).join('');
  return `<div class="court-queue-switch">
    <label for="court-queue-select">${kind==='tournament'?'Check-in court':'Court queue'}</label>
    <select id="court-queue-select" data-queue-tab="${subtab}">
      ${routeCourtId&&!scoped?`<option value="${routeCourtId}" selected disabled>Court unavailable</option>`:''}
      ${kind==='tournament'?'<option value="">Choose a court</option>':'<option value="">Unassigned</option>'}
      ${options}
    </select>
  </div>`;
}
main.addEventListener('change',event=>{
  if(event.target.id==='court-queue-select')go(mode,event.target.dataset.queueTab,event.target.value || null);
});
function scopeButtons(kind,court){
  const capacity=courtCapacity(s());
  const disabled = court.status==='closed'||(capacity!==null&&courtCount(kind,court.id)>=capacity)||kind==='tournament'&&!s().tournament;
  return `<div class="court-scope-actions">
    ${btn(icon('plus')+' Add player','add-player',`data-court="${court.id}" ${disabled?'disabled':''}`,'primary small')}
    ${btn(icon('qr')+' Court QR','share',`data-court="${court.id}" ${court.status==='closed'||kind==='tournament'&&!s().tournament?'disabled':''}`,'secondary small')}
  </div>`;
}
function hasScopedLine(courtId){
  return s().open.some(entry=>entry.courtId===courtId);
}

function courtsBoard(title, quickAction = '') {
  const courts = s().courts.filter(court=>courtForMode(mode,court.id));
  const available = availableMatchCourts(mode).length;
  return `
    <section class="courts-board" aria-labelledby="courts-title">
      <div class="section-title court-title">
        <div>
          <h2 id="courts-title">${title}</h2>
          <span class="court-availability"><i aria-hidden="true"></i>${available} of ${courts.length} available</span>
        </div>
        <div class="court-toolbar">${manageCourtsButton()}${quickAction}</div>
      </div>
      <div class="court-grid">${s().courts.map(court=>courtCard(court)).join('')}</div>
    </section>`;
}
function courtWorkspace() {
  const next=nextCourtGroup(s());
  const waiting=eligible(s());
  const count=waiting.reduce((total,entry)=>total+entry.playerIds.length,0);
  const canCall=Boolean(next.group?.length);
  const call = btn(icon('play')+' Call next group','call-first-court',canCall?'':'disabled','primary small');
  return `
    <div class="workspace">
      ${courtsBoard('The courts',`<div class="court-quick-actions">${call}</div>`)}
      <aside class="queue-panel">
        <div class="section-title"><h2>Up next</h2><span class="count">${count} waiting</span></div>
        ${queuePreview(waiting,canCall?next:null)}
      </aside>
    </div>`;
}
function canEditCalledLineup(match) {
  return match?.mode==='open'&&match.courtId&&match.status==='called'&&!match.scoring;
}
function canHandleOpenDeparture(match) {
  return match?.mode==='open'&&match.courtId&&['called','playing'].includes(match.status)
    && match.scoring?.winner==null;
}
function courtMatchContent(match) {
  const scores = match.scoring?.points || match.result || [0,0];
  const ready = match.mode==='open' ? s().open
    .filter(entry=>match.sides.some(side=>side.playerIds.some(id=>entry.playerIds.includes(id))))
    .reduce((count,entry)=>count+entry.readyIds.length,0) : 0;
  const readiness = match.mode==='open' ? `${ready}/${match.sides.flatMap(side=>side.playerIds).length} ready` : 'Ready to play';
  return `
    <div class="court-match">
      <div class="match-meta"><span>${match.directPairing?'Pair vs. pair':esc(modes[match.mode])}${match.label?' &middot; '+esc(match.label):''}</span><span>${match.started?icon('clock')+' '+elapsed(match.started):readiness}</span></div>
      <div class="court-teams">${match.sides.map((side,i)=>`
        <div class="team-row ${match.scoring?.serving===i?'serving-team':''}" role="group" aria-label="Side ${i+1}">
          <div class="team-names">${side.playerIds.map((id,j)=>{
            const name = player(s(),id)?.name || side.name;
            return `<div><span class="avatar tone-${(i*2+j)%4}" aria-hidden="true">${initials(name)}</span><strong>${esc(name)}</strong></div>`;
          }).join('')}</div>
          <span class="court-score ${match.scoring?.serving===i?'serving':''}">${scores[i]}<span class="court-sr-only"> points</span></span>
        </div>`).join('')}
      </div>
      <p class="service-line">${icon(match.scoring?'ball':'clock')}${match.scoring?`Serving ${esc(scoreCall(match.scoring))} &middot; ${serviceCourt(match.scoring)} court`:canEditCalledLineup(match)&&Number.isInteger(match.firstServingSide)?`Side ${match.firstServingSide===1?'B':'A'} serves first`:'Waiting for play to start'}</p>
    </div>`;
}
function courtActions(court, match) {
  const canBook = !match&&court.status==='available'&&mode==='open';
  const call = canBook?nextCourtGroup(s(),court.id):null;
  if (!match) return `<div class="court-actions${canBook?' has-pair-match':''}">
    ${call ? btn(icon('play')+' Call next group','call-next',`data-court="${court.id}" ${call.group?.length?'':'disabled'}`,'secondary full'):''}
    ${canBook?btn(icon('people')+' Pair vs. pair','pair-match',`data-id="${court.id}"`,'quiet'):''}
    ${btn(court.status==='closed'?'Reopen court':icon('pause'), 'court-toggle', `data-id="${court.id}" data-status="${court.status==='closed'?'available':'closed'}" aria-label="${court.status==='closed'?'Reopen':'Close'} ${esc(court.name)}"`,court.status==='closed'?'secondary full':'icon-btn quiet')}
  </div>`;
  const matchId = `data-id="${match.id}"`;
  return `<div class="court-actions${canEditCalledLineup(match)?' has-lineup-edit':''}">
    ${btn(icon('play')+(match.scoring?' Continue scoring':' Score game'),'score',matchId,'primary full')}
    ${canEditCalledLineup(match)?btn('Edit teams','edit-open-lineup',matchId,'secondary') : ''}
    <details>
      <summary aria-label="Options for ${esc(court.name)}">${icon('more')}</summary>
      <div class="court-action-menu">
        ${canHandleOpenDeparture(match)?btn('Player left','player-left',matchId,'quiet full'):''}
        ${match.mode==='open'?btn('Share scoring link','share-staff-score',matchId,'quiet full'):''}
        ${btn('Report final score','report',matchId,'quiet full')}
        ${match.mode==='open'?btn('Finish without score','finish-without',matchId,'quiet full'):''}
        ${btn('Release / cancel call','release',matchId,'quiet full')}
        ${canEditCalledLineup(match)&&!match.directPairing?btn('Mark a no-show','no-show',matchId,'quiet full'):''}
      </div>
    </details>
  </div>`;
}
function courtCard(court,display=false) {
  const match = activeMatch(s(),court);
  const manage = !display&&organizer();
  const allowed = !manage||courtForMode(mode,court.id);
  const exclusive = manage&&(mode==='open'&&!allowed?'Tournament only':mode==='tournament'&&s().tournament?.status!=='completed'&&s().tournament?.courtIds&&!allowed?'Open Play only':'');
  const count = manage?courtCount(mode,court.id):0;
  const capacity=courtCapacity(s());
  return `<article class="court-card ${court.status}" id="court-${court.id}">
    <div class="court-head"><span class="court-number">${icon('court')}<span class="court-name" title="${esc(court.name)}">${esc(court.name)}</span></span>${exclusive?'<span class="badge court-use-badge">'+exclusive+'</span>':badge(court.status)}</div>
    ${match ? courtMatchContent(match) : `<div class="empty-court">
      <div class="court-drawing" aria-hidden="true"><i></i><b></b></div>
      <h3>${court.status==='closed'?'Court closed':!allowed?(exclusive?'Reserved for another mode':s().tournament?.status==='completed'?'Tournament complete':'Choose courts after creating the event'):'Ready for the next game'}</h3>
    </div>`}
    ${manage&&allowed&&(!match||match.mode===mode)?courtActions(court,match):''}
    ${manage&&allowed?`<div class="court-check-in-bar">
      <a class="court-line-link" href="${courtQueueHash(mode,court.id)}" aria-label="${esc(court.name)} ${mode==='tournament'?'check-in':'queue'}, ${playerCountText(count,capacity)}">
        ${icon('people')} <span>${mode==='tournament'?'Check-in':'Queue'} <strong>${courtCountText(count,capacity,'/')}</strong></span>
      </a>
      <div class="court-check-in-tools">
        ${mode==='open'?btn(icon('settings')+` To ${match?.mode==='open'?gameRules(match).target:openCourtTarget(court)}`,'open-court-scoring',`data-id="${court.id}" aria-label="Scoring rules for ${esc(court.name)}"`,'quiet small'):''}
        ${btn(icon('qr')+' QR','share',`data-court="${court.id}" aria-label="Check-in QR for ${esc(court.name)}" ${court.status==='closed'||mode==='tournament'&&!s().tournament?'disabled':''}`,'quiet small')}
      </div>
    </div>`:''}
  </article>`;
}
function elapsed(value) { const min=Math.max(0,Math.floor((Date.now()-new Date(value))/60000)); return `${min} min`; }
function queueCallStatus(waiting,group){
  if(group.length)return 'Group ready. Waiting for an available court.';
  const size=s().settings.openSize;
  const needed=size-waiting.reduce((total,entry)=>total+entry.playerIds.length,0);
  if(size===4&&needed===2&&waiting.length===1){
    return 'Select the waiting pair and a pair or two solos from this queue’s next stack, then use Call selected group. For two volunteers, use Pair vs. pair on a free court.';
  }
  if(needed>0)return `${needed} more ${needed===1?'player':'players'} needed for ${size===4?'doubles':'singles'}. Add or move players into this queue.`;
  return 'No automatic group is ready. Use Mixed skills or select a group manually.';
}
function queuePreview(waiting,call) {
  const previewEntry=call?call.group[0]:waiting[0];
  const scope=previewEntry?.courtId??null;
  const queue=s().courts.find(court=>court.id===scope);
  const list=waiting.filter(entry=>(entry.courtId??null)===scope);
  const group=call?.group??nextGroup(s(),scope);
  const queueLink=queue?courtQueueHash('open',scope):'#open/queue';
  const names=group.length
    ? group.flatMap(entry=>entry.playerIds.map(id=>esc(player(s(),id)?.name.split(' ')[0]))).join(' <span>·</span> ')
    : list.length?esc(list[0].name):'';
  const status=call?`Ready on ${call.court.name}`:list.length?queueCallStatus(list,group):'Add players to see who’s up next.';
  return `<div class="next-group">
    <span class="eyebrow">${esc(queue?`${queue.name} queue`:'Unassigned queue')}</span>
    ${names?`<h3>${names}</h3>`:''}
    <p>${esc(status)}</p>
    ${btn(icon('play')+' Call next','call-next',call?`data-court="${call.court.id}"`:'disabled','primary full')}
  </div>
  <div class="queue-mini">${list.slice(0,5).map((entry,i)=>`
    <div class="queue-mini-row">
      <span class="queue-position">${String(i+1).padStart(2,'0')}</span>
      <span class="avatar tone-${i%4}">${initials(player(s(),entry.playerIds[0])?.name||entry.name)}</span>
      <div><strong>${esc(entry.name)}</strong><small>${esc([...new Set(entry.playerIds.map(id=>player(s(),id)?.skill))].join(' / '))}</small></div>
      <span class="wait-time">${elapsed(entry.arrived)}</span>
    </div>`).join('')}</div>
  <a class="view-link" href="${queueLink}">View full queue ${icon('people')}</a>`;
}
function entryActions(entry) {
  const id = `data-id="${entry.id}"`;
  if (entry.status==='called') return btn('Mark ready','ready-all',id,'small');
  if (!['waiting','paused'].includes(entry.status)) return '';
  const attrs = `${id} data-mode="open"`;
  const lineAction = (label,value,style) => btn(label,'queue-action',`${attrs} data-value="${value}"`,style);
  const paused = entry.status==='paused';
  return `
    <div class="queue-row-shortcuts">
      ${btn(icon('people')+' Substitute','substitute',attrs,'small')}
      ${lineAction(paused?'Resume':'Pause',paused?'resume':'pause','small quiet')}
    </div>
    <details class="queue-more">
      <summary aria-label="More actions for ${esc(entry.name)}">${icon('more')}</summary>
      <div class="queue-action-menu">
        <div class="queue-phone-actions">
          ${btn('Substitute','substitute',attrs,'quiet full')}
          ${lineAction(paused?'Resume':'Pause',paused?'resume':'pause','quiet full')}
        </div>
        ${entry.playerIds.length===2?btn('Unpair','unpair',id,'quiet full'):''}
        ${btn('Change court','move-queue-entry',attrs,'quiet full')}
        ${lineAction('Move to back','back','quiet full')}
        ${entry.playerIds.length>1?btn('Remove a player','remove-queue-player',attrs,'quiet full'):''}
        ${lineAction(entry.playerIds.length>1?'Remove pair from queue':'Remove from queue','remove','quiet full')}
      </div>
    </details>`;
}
function queueEntry(entry,index) {
  const members = entry.playerIds.map(id=>player(s(),id)).filter(Boolean);
  const canSelect = entry.status==='waiting';
  const filterText = [entry.name, ...members.flatMap(member=>[member.name,member.skill,member.source])].filter(Boolean).join(' ');
  return `<article class="queue-row" data-queue-text="${esc(filterText.toLowerCase())}">
    <span class="queue-position">${String(index+1).padStart(2,'0')}</span>
    ${canSelect?`<label class="stack-select"><input type="checkbox" name="stackEntry" value="${entry.id}" aria-label="Select ${esc(entry.name)}"></label>`:''}
    <div class="queue-person">
      <span class="queue-entry-avatar avatar tone-${index%4}" aria-hidden="true">${initials(entry.name)}</span>
      <div><strong>${esc(entry.name)}</strong><small>${esc(members.map(p=>p.skill).join(' ? '))}${members.some(p=>p.source==='visitor')?' ? Visitor':''}</small></div>
    </div>
    <div class="queue-entry-status">${badge(entry.status)}<small>${elapsed(entry.arrived)}</small></div>
    <div class="row-actions">${entryActions(entry)}</div>
  </article>`;
}
function queueView() {
  const court = s().courts.find(item=>item.id===routeCourtId);
  const scope = court?.id ?? null;
  const list = s().open.filter(entry=>(entry.courtId??null)===scope).sort((a,b)=>a.arrived-b.arrived);
  const waiting = eligible(s(),'open',scope);
  const waitingPlayers=waiting.reduce((total,entry)=>total+entry.playerIds.length,0);
  const wait = estimateWait(s(),0,scope);
  const canCall = !!nextCourtGroup(s(),scope,true).group?.length;
  const callStatus=!canCall&&waiting.length?queueCallStatus(waiting,nextGroup(s(),scope)):'';
  return `<section class="panel queue-console">
    ${courtQueuePicker('open')}
    <div class="queue-console-head">
      <div class="section-title">
        <div><h2>${court?esc(court.name)+' queue':'Player queue'}</h2><p>${waitingPlayers} waiting${court?` · ${playerCountText(courtCount('open',court.id),courtCapacity(s()))}`:` · Unassigned`}${wait===null?'':` · From ${wait} min estimated wait`}</p>${callStatus?`<p class="queue-call-status" role="status">${esc(callStatus)}</p>`:''}</div>
        ${btn(icon('play')+' Call next','call-next',`data-scope-only="true" ${court?`data-court="${court.id}"`:''} ${canCall?'':'disabled'}`,'primary')}
      </div>
      ${court?scopeButtons('open',court):''}
      <div class="queue-controls">
        <div class="segmented" aria-label="Skill matching">${['mixed','same'].map(value=>btn(value==='mixed'?'Mixed skills':'Same skill','matching',`data-value="${value}" aria-pressed="${s().settings.matching===value}"`,s().settings.matching===value?'selected':'')).join('')}</div>
        <a class="btn quiet small" href="#open/pairing${court?'/'+court.id:''}">${icon('people')} Pairing board ${icon('chevron-right')}</a>
        ${clearableOpenEntries(s(),scope).length?btn('Clear queue','clear-open-queue',`data-court="${esc(scope||'')}"`,'quiet small queue-clear'):''}
      </div>
    </div>
    ${list.length?`<label class="queue-search">
      ${icon('search')} <span class="court-sr-only">Find a queue entry</span>
      <input type="search" placeholder="Find a player or pair" value="${esc(queueSearch)}" data-queue-search>
    </label>`:''}
    ${list.length?`<div class="manual-stack">
      <div><strong>Build a group</strong><p data-queue-selection aria-live="polite">Select players to call or pair.</p></div>
      <div class="manual-stack-actions">${btn('Pair selected solos','pair-selected','disabled','small')}${btn('Call selected group','call-selected','disabled','secondary small')}</div>
    </div>`:''}
    <p class="queue-search-note" data-queue-search-note role="status" hidden></p>
    <div class="queue-list">${list.map(queueEntry).join('')||
      empty('Your queue is empty','Add players individually or check in a pair to prepare the first game.',court?'':btn('Add player','add-player','','primary'))}</div>
  </section>`;
}
function filterQueue(){
  const note = main.querySelector('[data-queue-search-note]');
  if(!note)return;
  const query = queueSearch.trim().toLowerCase();
  const rows = [...main.querySelectorAll('[data-queue-text]')];
  let matches = 0;
  let retained = false;
  for(const row of rows){
    const match = row.dataset.queueText.includes(query);
    if(match)matches++;
    const selected = !!row.querySelector('input:checked');
    if(selected&&!match)retained=true;
    row.hidden = !match && !selected;
  }
  note.hidden = !query;
  const message = matches ? `${matches} matching ${matches===1?'entry':'entries'}.` : 'No queue entries match your search.';
  note.textContent = query ? message + (retained ? ' Selected entries stay visible.' : '') : '';
}
function syncQueueSelection() {
  const summary = main.querySelector('[data-queue-selection]');
  if (!summary) return;
  const selected = [...main.querySelectorAll('[name="stackEntry"]:checked')];
  const entries = selected.map(input=>s().open.find(entry=>entry.id===input.value)).filter(Boolean);
  const players = entries.reduce((count,entry)=>count+entry.playerIds.length,0);
  summary.textContent = players ? `${players} of ${s().settings.openSize} players selected` : 'Select players to call or pair.';
  const court=s().courts.find(item=>item.id===routeCourtId);
  const hasCourt=court?court.status==='available':s().courts.some(item=>item.status==='available'&&!hasScopedLine(item.id));
  main.querySelector('[data-action="call-selected"]').disabled = players!==s().settings.openSize||!hasCourt;
  main.querySelector('[data-action="pair-selected"]').disabled = s().settings.openSize!==4 || entries.length!==2 || players!==2;
}
main.addEventListener('change',event=>{
  if(event.target.name==='stackEntry'){syncQueueSelection();filterQueue();}
});
main.addEventListener('input',event=>{
  if(!event.target.matches('[data-queue-search]'))return;
  queueSearch = event.target.value;
  filterQueue();
});
const actionDisclosures = '.court-actions details[open], .queue-more[open]';
document.addEventListener('toggle',event=>{
  const menu=event.target;
  if(!phoneLayout.matches||!menu.matches?.(actionDisclosures))return;
  const trigger=menu.querySelector('summary').getBoundingClientRect();
  const dock=document.querySelector('#mobile-nav').getBoundingClientRect();
  const viewportBottom=window.visualViewport?.height??innerHeight;
  const contentBottom=dock.width>dock.height&&dock.top>viewportBottom/2 ? dock.top : viewportBottom;
  const contentTop=main.querySelector('.section-bar')?.getBoundingClientRect().bottom??0;
  const panel=menu.querySelector('.court-action-menu, .queue-action-menu');
  const above=Math.max(0,trigger.top-Math.max(0,contentTop)-10);
  const below=Math.max(0,contentBottom-trigger.bottom-10);
  const openAbove=panel.scrollHeight>below&&above>below;
  menu.classList.toggle('action-menu-above',openAbove);
  panel.style.setProperty('--action-menu-room',`${Math.max(92,openAbove?above:below)}px`);
},true);
document.addEventListener('click',event=>{
  document.querySelectorAll(actionDisclosures).forEach(menu=>{
    if(!menu.contains(event.target))menu.open=false;
  });
});
document.addEventListener('keydown',event=>{
  if(event.key!=='Escape')return;
  const menu = document.activeElement.closest(actionDisclosures);
  if(!menu)return;
  event.preventDefault();
  menu.open=false;
  menu.querySelector('summary').focus();
});
function historyView() {
  const games=s().matches.filter(m=>m.mode==='open'&&m.status==='final').reverse();
  return `<section class="panel session-results"><div class="section-title"><h2>Session results</h2><span class="muted">${games.length} completed games</span></div><div class="history-actions">${playerResultsButton()}${btn('Save event to my history','save-history','','secondary')}<a class="btn quiet" href="./#history">View saved events</a><p class="muted">Sign in to save a private event snapshot across devices.</p></div>${games.length?`<div class="results-list">${games.map(m=>`<article class="result-row"><div><strong>${esc(m.sides[0].name)}</strong><span class="muted"> vs </span><strong>${esc(m.sides[1].name)}</strong><small>${formatDate(m.finished)}</small></div><span class="result-score">${m.result?m.result.join(' – '):'Unscored'}</span>${badge('final')}</article>`).join('')}</div>`:empty('The first result is waiting.','Completed games will be saved here.')}</section>`;
}
function playerResultsButton(){
  return playersWithResults(s()).length?btn(icon('qr')+' Player results QR','player-results','','secondary'):'';
}
const podiumLabels = {1:'Champion',2:'Runner-up',3:'Third place'};
function podiumNames(row){
  const players=row.playerIds.map(id=>player(s(),id)?.name).filter(Boolean);
  if(players.length!==row.playerIds.length||row.name===players.join(' & '))return '';
  if(players.length===1&&row.name===players[0])return '';
  return `<p>${esc(players.join(' & '))}</p>`;
}
function tournamentPodiumView(tournament,podium,display=false){
  if(!podium.length)return '';
  const key=JSON.stringify([display,tournament.id,podium]);
  const reveal=key!==podiumRevealKey;
  podiumRevealKey=key;
  const [winner,...placements]=podium;
  return `<section class="tournament-podium${reveal?' podium-reveal':''}" aria-label="Tournament podium">
    <div class="podium-champion">
      <div class="podium-current">
        <p class="podium-context">${esc(tournament.name)}${tournament.division?` <span>·</span> ${esc(tournament.division)}`:''}</p>
        <span class="podium-placement"><b>1</b> ${podiumLabels[winner.place]}</span>
        <h${display?2:3}>${esc(winner.name)}</h${display?2:3}>
        ${podiumNames(winner)}
      </div>
      <span class="podium-trophy" aria-hidden="true">${icon('trophy')}</span>
    </div>
    ${placements.length?`<ol class="podium-placements" start="2">
      ${placements.map(row=>`<li class="podium-place podium-place-${row.place}">
        <span class="podium-placement"><b>${row.place}</b> ${podiumLabels[row.place]}</span>
        <strong>${esc(row.name)}</strong>
        ${podiumNames(row)}
      </li>`).join('')}
    </ol>`:''}
  </section>`;
}
function saveTournamentButton(tournament){
  return btn(icon('file')+' Save tournament to my history','save-tournament-history',`data-id="${esc(tournament.id)}"`,'secondary');
}
function previousTournamentsView(){
  if(!s().events.length)return '';
  return `<section class="panel previous-tournaments">
    <h3>Previous tournaments in this session</h3>
    <ul>
      ${[...s().events].reverse().map(event=>`<li>
        <div><strong>${esc(event.name)}</strong><small>${esc(event.division)} · ${esc(formats[event.format])}</small></div>
        ${btn('Save to my history','save-tournament-history',`data-id="${esc(event.id)}" aria-label="Save ${esc(event.name)} to my history"`,'secondary small')}
      </li>`).join('')}
    </ul>
  </section>`;
}
function tournamentWinnersView(tournament){
  const podium=tournamentPodium(tournament,s().matches);
  const resultsButton=tournament?playerResultsButton():'';
  const detail=tournament?.status==='registration'?'Generate the matches to begin the tournament.':tournament?'The podium appears when all required results are saved.':'Create a tournament to get started.';
  const action=tournament?'<a class="btn secondary" href="#tournament/matches">View matches</a>':btn('Create tournament','new-event','','primary');
  return `<div class="tournament-winners">
    <div class="section-title"><h2>Winners</h2>${tournament?saveTournamentButton(tournament):''}</div>
    ${resultsButton?`<div class="history-actions">${resultsButton}</div>`:''}
    ${podium.length?tournamentPodiumView(tournament,podium):`<section class="panel">${empty('Results pending',detail,action)}</section>`}
    ${previousTournamentsView()}
  </div>`;
}
function tournamentEntrantsView(tournament, meta){
  const registration=tournament.status==='registration';
  const entrants=tournament.entrants;
  const clear=canClearTournamentEntrants(tournament,s().matches)?btn('Clear entrants','clear-entrants','','quiet'):'';
  const register=registration&&entrants.length?btn(icon('plus')+' Register entrant','register','','secondary'):'';
  return `<section class="panel">${meta}
    <div class="section-title">
      <h3>Entrants <span class="count">${entrants.length}/24</span></h3>
      ${clear||register?`<div class="row">${clear}${register}</div>`:''}
    </div>
    ${entrants.map((entrant,i)=>`<div class="queue-row">
      <span class="queue-position">${i+1}</span>
      <div class="queue-person"><strong>${esc(entrant.name)}</strong><small>${entrant.playerIds.map(id=>esc(player(s(),id)?.name)).join(' & ')}</small></div>
      ${entrant.pool?badge('Pool '+entrant.pool):''}
      ${btn('Substitute player','substitute',`data-mode="tournament" data-id="${esc(entrant.id)}"`,'secondary')}
      ${registration?btn(icon('close'),'remove-entrant',`data-id="${esc(entrant.id)}" aria-label="Remove ${esc(entrant.name)}"`,'icon-btn quiet'):''}
    </div>`).join('')||empty('Who’s in?','Register singles or doubles entrants. Each player can appear once.',btn('Register entrant','register','','primary'))}
  </section>`;
}
function tournamentView() {
  if(tab==='winners')return tournamentWinnersView(s().tournament);
  const t=s().tournament;if(!t)return empty('Make it a tournament.','Set the format, invite your players, and let the games begin.',btn('Create tournament','new-event','','primary'));
  if(matchFiltersEvent!==t.id){
    matchFiltersEvent=t.id;
    matchFiltersOpen=false;
    poolFilter=roundFilter=matchStatusFilter='all';
  }
  const matches=s().matches.filter(m=>m.eventId===t.id), remaining=matches.filter(m=>m.section==='Pool play'&&m.status!=='final').length;
  const playoffs=matches.filter(m=>m.section==='Playoffs');
  if(playoffs.length&&playoffViewedEvent!==t.id){playoffViewedEvent=t.id;bracketSection='Playoffs';round=1;poolFilter='all';roundFilter='all';}
  const playoffNotice=hasPlayoffs(t)&&t.status==='active'?`<div class="playoff-notice" role="status">${remaining?`<p>${remaining} pool game${remaining===1?'':'s'} remaining. The top ${t.qualify} from each pool advance automatically.</p>`:playoffs.length?`<div><strong>Pool play complete. Your playoff bracket is ready.</strong><p>${t.qualifiers.length} qualifiers advance. Open the bracket to follow the knockout rounds.</p></div>${btn('View playoff bracket','view-playoffs','','primary')}`:`<div><strong>Pool play complete. Continue to the knockout rounds.</strong><p>Create the playoff bracket using these saved pool results.</p></div>${btn('Create playoff bracket','advance-playoffs','','primary')}`}</div>`:'';
  const courtNames=s().courts.filter(court=>t.courtIds?.includes(court.id)).map(court=>court.name).join(', ');
  const courtSummary=courtNames?(t.status==='completed'?'Court reservations released':`Reserved courts · ${courtNames}`):'All courts shared with Open Play';
  const targets=`${tournamentTarget(t,'early')} early / ${tournamentTarget(t,'semifinal')} semifinal / ${tournamentTarget(t,'final')} final${t.playForThird?` / ${tournamentTarget(t,'thirdPlace')} third place`:''}`;
  const eventSummary=`<div class="event-summary"><div><h2>${esc(t.name)}</h2><p>${esc(t.division)} · ${esc(formats[t.format])} · To ${targets}, win by ${t.margin}</p><p>${esc(courtSummary)}</p>${t.start?`<p>${icon('calendar')}${formatDate(t.start)}${t.end?' – '+formatDate(t.end):''} · Asia/Manila</p>`:''}</div>${saveTournamentButton(t)}${btn('Scoring settings','tournament-scoring','','secondary')}${t.status==='registration'?btn('Generate matches','generate-tournament','','primary'):badge(t.status==='completed'?'Completed':'In progress')}</div>`;
  const winnersLink=t.status==='completed'?'<a class="btn secondary tournament-winners-link" href="#tournament/winners">View winners</a>':'';
  const meta=eventSummary+playoffNotice+winnersLink;
  if(tab==='entries')return tournamentEntrantsView(t,meta);
  if(tab==='standings')return `<section class="panel">${meta}${['round','pool','playoffs'].includes(t.format)?`${[...new Set(t.entrants.map(e=>e.pool).filter(Boolean))].map(pool=>`<h3>${t.format==='round'?'Overall standings':'Pool '+pool}</h3>${standingsTable(standings(t,matches,pool))}`).join('')}<p class="rules-note">Ranked by wins, point difference, then points scored. Registration order breaks remaining ties. Playoff results do not count toward pool standings.</p>${t.qualifiers?.length?`<h3>Playoff qualifiers</h3>${t.qualifiers.map(q=>`<div class="queue-row"><strong>Seed ${q.seed}</strong><span>${esc(t.entrants.find(e=>e.id===q.id)?.name)}</span><small>Pool ${q.pool} · finish ${q.finish}</small></div>`).join('')}<p class="rules-note">Qualifiers seeded by pool finish, win rate, point difference per game, points per game, then registration order.</p>`:''}`:empty('Follow the bracket.','Elimination tournaments determine the winner through their final match.',`<a class="btn primary" href="#tournament/bracket">Open bracket</a>`)}</section>`;
  if(t.status==='registration')return `<section class="panel">${meta}${empty('Build your starting lineup.','Add at least two entrants, then generate matches.',`<a class="btn primary" href="#tournament/entries">Manage entrants</a>`)}</section>`;
  if(tab==='bracket') {
    const sections=[...new Set(matches.map(m=>m.section))];if(!sections.includes(bracketSection))bracketSection=sections[0];
    const filtered=matches.filter(m=>m.section===bracketSection), rounds=[...new Set(filtered.map(m=>m.round))].sort((a,b)=>a-b);if(!rounds.includes(round))round=rounds[0];
    const roundIndex=rounds.indexOf(round);
    return `<section class="panel bracket-panel">
      ${eventSummary}
      ${winnersLink}
      ${remaining===0&&!playoffs.length?playoffNotice:''}
      <div class="bracket-toolbar">
        <div class="segmented" role="group" aria-label="Bracket sections">${sections.map(section=>btn(section,'bracket-section',`data-value="${section}" aria-pressed="${bracketSection===section}"`,bracketSection===section?'selected':'')).join('')}</div>
      </div>
      <div class="round-start" aria-hidden="true"></div>
      <div class="mobile-round">
        <button class="btn" data-action="round-prev" ${roundIndex<=0?'disabled':''} aria-label="Previous round">${icon('chevron-left')}</button>
        <label class="round-picker">
          <span class="court-sr-only">Jump to round</span>
          <select data-bracket-round>${rounds.map(value=>`<option value="${value}" ${value===round?'selected':''}>${bracketRoundTitle(t,filtered,value)}</option>`).join('')}</select>
          ${icon('chevron')}
        </label>
        <button class="btn" data-action="round-next" ${roundIndex>=rounds.length-1?'disabled':''} aria-label="Next round">${icon('chevron-right')}</button>
      </div>
      <div class="bracket">${rounds.map(r=>`<div class="bracket-round ${r===round?'current':''}" data-round="${r}"><h3>${bracketRoundTitle(t,filtered,r)}</h3><div class="round-matches">${filtered.filter(m=>m.round===r).map(m=>matchCard(m)).join('')}</div></div>`).join('')}</div>
      ${remaining>0||playoffs.length?playoffNotice:''}
    </section>`;
  }
  const pools=[...new Set(matches.map(match=>match.pool).filter(Boolean))];
  const rounds=[...new Set(matches.map(match=>match.round))].sort((a,b)=>a-b);
  const statusOptions=[
    {value:'all',label:'All matches'},
    {value:'ready',label:'Ready to play'},
    {value:'active',label:'On court'},
    {value:'final',label:'Completed'}
  ];
  const visibleMatches=matches.filter(match=>{
    if(['bye','void'].includes(match.status))return false;
    const status=['assigned','playing'].includes(match.status)?'active':match.status;
    return (poolFilter==='all'||match.pool===poolFilter)
      &&(roundFilter==='all'||String(match.round)===roundFilter)
      &&(matchStatusFilter==='all'||status===matchStatusFilter);
  });
  const filtering=[poolFilter,roundFilter,matchStatusFilter].some(value=>value!=='all');
  return `<section class="panel match-center">
    ${meta}
    <div class="section-title"><h3>Match center</h3><span class="muted">${matches.filter(m=>m.status==='final').length} completed · ${matches.filter(m=>m.status==='ready').length} ready</span></div>
    <details class="match-filter-panel" ${!phoneLayout.matches||matchFiltersOpen?'open':''}>
      <summary>Match filters${filtering?` <span class="count">${visibleMatches.length} shown</span>`:''}${icon('chevron')}</summary>
      <div class="match-filters">
        ${picker('matchStatusFilter','Status',statusOptions,matchStatusFilter)}
        ${pools.length?picker('poolFilter','Pool',[{value:'all',label:'All pools'},...pools.map(pool=>({value:pool,label:'Pool '+pool}))],poolFilter):''}
        ${rounds.length>1?picker('roundFilter','Round',[{value:'all',label:'All rounds'},...rounds.map(value=>({value:String(value),label:'Round '+value}))],roundFilter):''}
      </div>
    </details>
    <div class="match-grid">${visibleMatches.map(matchCard).join('')||empty('No matches in this view.','Try a different filter.')}</div>
  </section>`;
}
function chooseBracketRound(next, focusSelector){
  round=next;
  render();
  const control=main.querySelector(focusSelector);
  const picker=main.querySelector('[data-bracket-round]');
  (control?.disabled ? picker : control)?.focus({preventScroll:true});
  const start=main.querySelector('.round-start');
  const sectionBar=main.querySelector('.section-bar');
  if(start?.getClientRects().length&&start.getBoundingClientRect().top<sectionBar.getBoundingClientRect().bottom){
    start.scrollIntoView({block:'start',behavior:'instant'});
  }
}
main.addEventListener('change',event=>{
  if(event.target.matches('[data-bracket-round]'))chooseBracketRound(Number(event.target.value),'[data-bracket-round]');
});
function bracketRoundTitle(t,matches,r){const m=matches.find(g=>g.round===r);if(!m||m.section==='Pool play')return 'Round '+r;if(t.format==='double')return m.section==='Finals'?(m.resetOf?'Reset final':'Grand final'):'Round '+r;return ({semifinal:'Semifinals',final:'Final'})[tournamentStage(t,m,matches)]||'Round '+r;}
function sourceLabel(m,i) {
  const source=m.sources?.[i];
  if(!source)return 'To be decided';
  if('entrant'in source)return 'Bye';
  const parent=s().matches.find(g=>g.id===source.match);
  return `${source.outcome==='loser'?'Loser':'Winner'} of ${parent?(m.thirdPlace?'semifinal ':'')+parent.label:'previous match'}`;
}
function matchCard(m) {
  const rules=gameRules(m);
  const matchId=`data-id="${m.id}"`;
  const scorable=['ready','assigned','playing'].includes(m.status);
  return `<article class="match-card ${m.status}${m.thirdPlace?' third-place-match':''}" data-match="${m.id}">
    <div class="row between">
      <strong class="match-label">${m.thirdPlace?icon('trophy'):''}${esc(m.label||'Match')}</strong>
      ${badge(m.status)}
    </div>
    ${m.sides.map((side,i)=>{
      const won=side?.id&&m.winner===side.id;
      const details=m.thirdPlace&&won?'Third place':side&&m.sources?.[i]?.match?sourceLabel(m,i):'';
      return `<div class="bracket-side ${won?'won':''}">
        <span>${esc(side?.name||sourceLabel(m,i))}${details?`<small>${esc(details)}</small>`:''}</span>
        <strong>${m.scoring?.points[i]??m.result?.[i]??'\u2014'}</strong>
      </div>`;
    }).join('')}
    <p class="match-target">${m.pool?'Pool '+esc(m.pool)+' &middot; ':''}To ${rules.target} &middot; win by ${rules.margin}</p>
    ${organizer()&&mode!=='display'?`<div class="match-buttons">
      ${scorable?btn(m.scoring?'Continue scoring':'Live scoring','score',matchId,'primary'):m.status==='final'?btn('Edit score','edit-score',matchId,'quiet'):''}
      ${scorable?btn('Report final score','report',matchId,'quiet'):''}
      ${m.status==='ready'?btn('Assign court','assign',matchId,'quiet'):''}
      ${m.courtId?btn('Release court','release',matchId,'quiet'):''}
    </div>`:''}
  </article>`;
}
function standingsTable(rows) {
  return `<div class="table-scroll"><table><thead><tr><th scope="col">Rank</th><th scope="col">Entrant</th><th scope="col">Played</th><th scope="col">Wins</th><th scope="col">+/−</th><th scope="col">Points</th></tr></thead><tbody>${rows.map((r,i)=>`<tr><td><span class="rank ${i===0?'first':''}">${i+1}</span></td><th scope="row">${esc(r.name)}</th><td>${r.played}</td><td>${r.wins}</td><td>${r.diff>0?'+':''}${r.diff}</td><td>${r.pf}</td></tr>`).join('')}</tbody></table></div>`;
}
function tournamentCheckInView(){
  const court = s().courts.find(item=>item.id===routeCourtId);
  const event = s().tournament;
  if(!court)return `<section class="panel">${courtQueuePicker('tournament')}<h2>Court check-in</h2>${event?.status==='completed'?'<p>This tournament is complete.</p>':''}</section>`;
  const checkedIn = (s().courtCheckIns||[]).filter(entry=>entry.courtId===court.id&&entry.eventId===event?.id);
  const busy = busyPlayers(s());
  return `<section class="panel court-arrivals">
    ${courtQueuePicker('tournament')}
    <div class="section-title"><div><h2>${esc(court.name)} check-in</h2>
      <p>${playerCountText(courtCount('tournament',court.id),courtCapacity(s()))} · ${esc(event?.name||'No active tournament')}</p></div>
      ${event?`<a class="btn quiet small" href="#tournament/entries">Manage entrants</a>`:btn('Create tournament','new-event','','secondary')}
    </div>
    ${event?`${scopeButtons('tournament',court)}
      <p class="muted">Check-in records arrivals. Use Entrants and Matches to manage the bracket and court assignments.</p>
      <div class="queue-list">${checkedIn.map(entry=>{
        const people=entry.playerIds.map(id=>player(s(),id));
        const attrs=`data-mode="tournament" data-id="${entry.id}" ${entry.playerIds.some(id=>busy.has(id))?'disabled':''}`;
        return `<div class="queue-row"><div class="queue-person"><strong>${people.map(person=>esc(person?.name)).join(' &amp; ')}</strong><small>Checked in</small></div>
          ${btn('Change court','move-queue-entry',attrs,'quiet small')}
          ${btn('Remove','queue-action',attrs+' data-value="remove"','quiet small')}
        </div>`;
      }).join('')||empty('No arrivals yet','Add a player or share this court’s check-in QR.')}</div>`:''}
  </section>`;
}
function displayView() {
  const state = s();
  const tournament = state.tournament;
  const matches = tournament ? state.matches.filter(match => match.eventId === tournament.id) : [];
  const podium = tournamentPodium(tournament,matches);
  const queue = eligible(state);
  const occupied = state.courts.filter(court => court.matchId).length;
  const available = state.courts.filter(court => court.status === 'available').length;
  const time = new Intl.DateTimeFormat('en-PH', {
    timeZone: 'Asia/Manila',
    hour: 'numeric',
    minute: '2-digit'
  }).format(new Date());
  return `
    <header class="display-heading">
      <div>
        <span class="eyebrow">Court display</span>
        <h1>${esc(state.session.title)}</h1>
      </div>
      <div class="display-clock">${time}<small>Philippine time</small></div>
    </header>
    ${tournamentPodiumView(tournament,podium,true)}
    <section class="display-board" aria-labelledby="display-courts-title">
      <div class="display-board-header">
        <h2 id="display-courts-title">Courts</h2>
        <div class="display-court-summary">
          <span class="court-availability"><i aria-hidden="true"></i>${available} available</span>
          <span class="display-active-count">${occupied} occupied</span>
        </div>
      </div>
      <div class="court-grid display-courts">${state.courts.map(court=>courtCard(court,true)).join('')}</div>
    </section>
    <div class="display-bottom">
      <section class="panel">
        <h2>Up next</h2>
        ${queue.slice(0,8).map((entry,i)=>`<div class="queue-row"><span class="queue-position">${i+1}</span><strong>${esc(entry.name)}</strong></div>`).join('')||'<p>No players waiting.</p>'}
      </section>
      ${tournament&&!podium.length?`<section class="panel"><h2>${esc(tournament.name)}</h2>${['round','pool','playoffs'].includes(tournament.format)?standingsTable(standings(tournament,matches)):matches.filter(match=>!['void','bye'].includes(match.status)).slice(-3).map(matchCard).join('')}</section>`:''}
    </div>
    ${store.role!=='display'?'<a class="btn secondary" href="#open/courts">Return to clubhouse</a>':''}`;
}
function guestView() {
  if(store.courtScope)return courtGuestView(store.courtScope);
  const entry = s().open.find(row=>row.playerIds.includes(store.userId));
  const match = s().matches.find(game=>game.courtId&&game.sides.some(side=>side.playerIds.includes(store.userId)));
  const court = s().courts.find(court=>court.id===match?.courtId);
  const canPause = ['waiting','paused'].includes(entry?.status);
  return `
    <section class="guest-welcome guest-checkin">
      <div class="guest-checkin-intro">
        <span class="guest-symbol" aria-hidden="true">${icon(entry?'check':'qr')}</span>
        <span class="eyebrow">${store.role==='member'?'Open Play':'Player check-in'}</span>
        <h1>${entry?'You?re in. Let?s play.':'Your next game starts here.'}</h1>
        <p>${esc(s().session.title)}</p>
      </div>
      ${entry?`<section class="panel guest-checkin-entry">
        <div class="section-title"><h2>${esc(entry.name)}</h2>${badge(entry.status)}</div>
        <p>${court?`Head to ${esc(court.name)}. Your group is waiting.`:'Your court will appear here when the organizer calls your group.'}</p>
        ${entry.status==='called'?btn('I?m ready','guest-ready','','primary full'):
          canPause?`<div class="guest-checkin-actions">${btn(entry.status==='paused'?'Resume my place':'Pause my place','guest-pause','','secondary')}${btn('Leave queue','guest-leave','','quiet')}</div>`:''}
      </section>`:`<form id="guest-form" class="panel guest-checkin-entry">
        <div class="section-title"><div><h2>Join the queue</h2><p>Enter the name the organizer should call.</p></div></div>
        ${field('name','Your display name','text','','required maxlength="60" autocomplete="nickname"')}
        ${picker('skill','Skill level',skills,'Intermediate')}
        ${s().settings.openSize===4?field('partner','Partner?s name (optional)','text','','maxlength="60"'):''}
        <p class="muted">Your name and match details appear on the shared session board.</p>
        <p class="form-error" role="alert"></p>
        <button class="btn primary full" type="submit">${icon('check')} Join Open Play</button>
      </form>`}
      ${court?courtCard(court,true):''}
    </section>`;
}
function courtGuestView(scope){
  const {courtId,mode:kind}=scope;
  const court=s().courts.find(item=>item.id===courtId);
  const entry=courtCheckIn(s(),kind,courtId,store.userId);
  const match=s().matches.find(game=>game.mode===kind&&game.courtId===courtId&&game.sides.some(side=>side?.playerIds.includes(store.userId)));
  const count=courtCount(kind,courtId);
  // A shared check-in includes just its own court. Older boards omit the venue count.
  const capacity=store.live&&store.scopedCourtCount!==1?COURT_CAPACITY:courtCapacity(s());
  const paused=entry?.status==='paused';
  const called=kind==='open'&&entry?.status==='called';
  const status=match?(match.status==='playing'?'playing':'called'):paused?'Paused':kind==='tournament'?'Checked in':'waiting';
  const allowPartner=kind==='open'?s().settings.openSize===4:s().tournament?.division?.includes('doubles');
  const canJoin=court&&court.status!=='closed'&&(capacity===null||count<capacity);
  return `<section class="guest-welcome guest-checkin court-guest">
    <div class="guest-checkin-intro">
      <span class="guest-symbol" aria-hidden="true">${icon(entry||match?'check':'qr')}</span>
      <span class="eyebrow">${esc(modes[kind])} · Court check-in</span>
      <h1>${esc(court?.name||'Court unavailable')}</h1>
      <p>${playerCountText(count,capacity)} checked in</p>
    </div>
    ${entry||match?`<section class="panel guest-checkin-entry">
      <div class="section-title"><h2>${esc(entry?.name||player(s(),store.userId)?.name||'You’re checked in')}</h2>${badge(status)}</div>
      <p>${match?`Head to ${esc(court?.name||'your court')}.`:kind==='tournament'?'The organizer will announce your match.':'The organizer will call your group when the court is ready.'}</p>
      ${called?btn('I’m ready','guest-ready','','primary full'):!match&&entry?`<div class="guest-checkin-actions">
        ${kind==='tournament'?'':btn(paused?'Resume my place':'Pause my place','guest-pause','','secondary')}
        ${btn('Leave court queue','guest-leave','','quiet')}
      </div>`:''}
    </section>`:canJoin?`<form id="guest-form" class="panel guest-checkin-entry">
      <div class="section-title"><h2>Join this court</h2></div>
      ${field('name','Your display name','text','','required maxlength="60" autocomplete="nickname"')}
      ${picker('skill','Skill level',skills,'Intermediate')}
      ${allowPartner?field('partner','Partner’s name (optional)','text','','maxlength="60"'):''}
      ${kind==='tournament'?'<p class="muted">This records your arrival. The organizer manages tournament entries.</p>':''}
      <p class="muted">Your name appears on this court’s board.</p>
      <p class="form-error" role="alert"></p>
      <button class="btn primary full" type="submit">${icon('check')} Check in</button>
    </form>`:`<section class="panel guest-checkin-entry"><h2>${!court||court.status==='closed'?'Court unavailable':'Court queue is full'}</h2><p>Ask the organizer about another court for ${esc(modes[kind])}.</p></section>`}
    ${match&&court?courtCard(court,true):''}
  </section>`;
}


function openSheet(title, body, className = '') {
  if(!dialog.open)lastFocus=document.activeElement;
  scoringId=null;dialog.className=className;
  document.querySelector('#sheet-content').innerHTML=`<div class="sheet-handle" aria-hidden="true"></div><div class="sheet-head"><div><span class="eyebrow">Dill Next</span><h2 id="sheet-title">${title}</h2></div>${btn(icon('close'),'close','aria-label="Close dialog"','icon-btn quiet')}</div>${body}`;
  if(!dialog.open)dialog.showModal();document.body.classList.add('modal-open');
  dialog.scrollTop=0;
}
function closeSheet() {dialog.close();scoringId=null;document.body.classList.remove('modal-open');lastFocus?.focus?.();}
function formSheet(title, id, fields, action='Save changes', extra='') {openSheet(title,`<form id="${id}" class="sheet-form">${fields}<p class="form-error" role="alert"></p><div class="sheet-footer">${extra}<button type="submit" class="btn primary">${action}</button></div></form>`);}
function confirmPairingReload(){
  openSheet('Reload saved lineup?',`<div class="sheet-form">
    <p>Reloading replaces this draft with the latest saved lineup for this board.</p>
    <p class="form-error" role="alert"></p>
    <div class="sheet-footer">
      ${btn('Keep editing','close','autofocus','secondary')}
      ${btn('Discard draft','confirm-pairing-reload','','primary')}
    </div>
  </div>`);
}
const playerOptions = (includeNone=false) => [...(includeNone?[{value:'',label:'No partner'}]:[]),...s().players.map(p=>({value:p.id,label:p.name,detail:p.skill}))];
function addPlayerSheet(courtId = routeCourtId) {
  const isTournament=mode==='tournament';
  const court=s().courts.find(item=>item.id===courtId);
  const pairingEvent=isTournament&&!court&&tab==='pairing'?s().tournament:null;
  const listedPlayers=new Set(pairingEvent?[...pairingEvent.entrants.flatMap(entrant=>entrant.playerIds),...(pairingEvent.pairingPlayerIds??[])]:[]);
  const savedPlayers=playerOptions().filter(option=>!listedPlayers.has(option.value));
  if(court&&!courtForMode(mode,court.id))throw new Error('Choose a court available for this play mode.');
  const allowPartner=isTournament?court&&s().tournament?.division.includes('doubles'):s().settings.openSize===4;
  const seating = court ? `<input type="hidden" name="courtId" value="${court.id}"><p class="callout">${esc(court.name)} · ${esc(modes[mode])} · ${playerCountText(courtCount(mode,court.id),courtCapacity(s()))}</p>`
    : !isTournament ? picker('courtId','Court queue',[{value:'',label:'Unassigned'},...courtChoices(mode)],'') : '';
  formSheet(court?`Check in at ${esc(court.name)}`:'Add a player','add-player-form',`
    ${field('name','Display name','text','','required maxlength="60"')}
    ${picker('skill','Skill level',skills,'Intermediate')}
    ${seating}
    ${allowPartner?field('partner','Partner’s name (optional)','text','','maxlength="60"'):''}
    <input type="hidden" name="mode" value="${mode}">
    ${pairingEvent?`<input type="hidden" name="pairingEventId" value="${esc(pairingEvent.id)}">`:''}
    ${savedPlayers.length?`<details><summary>Use an existing player</summary>${picker('existing','Club player',savedPlayers)}
      ${allowPartner?picker('existingPartner','Existing partner',playerOptions(true),''):''}
      ${btn('Add existing player','add-existing','','secondary')}</details>`:''}
  `,court?'Check in':pairingEvent?'Add to player list':isTournament?'Create player':'Add to Open Play');
}
function courtChoices(kind,exclude=null){
  const capacity=courtCapacity(s());
  return s().courts.filter(court=>court.status!=='closed'&&court.id!==exclude&&courtForMode(kind,court.id)).map(court=>({
    value:court.id,label:court.name,detail:playerCountText(courtCount(kind,court.id),capacity)
  }));
}
function moveQueueEntrySheet(kind,id){
  const rows=kind==='tournament'?s().courtCheckIns||[]:s()[kind];
  const entry=rows.find(row=>(row.id??row.playerId)===id);
  if(!entry)throw new Error('This entry is no longer in the queue.');
  const courts=courtChoices(kind,entry.courtId);
  if(kind!=='tournament'&&entry.courtId)courts.unshift({value:'',label:'Unassigned'});
  if(!courts.length)throw new Error('There is no other open court.');
  formSheet('Change court','move-court-form',`<input type="hidden" name="id" value="${id}"><input type="hidden" name="mode" value="${kind}">
    ${picker('courtId','Move to',courts)}
    <p class="muted">A pair moves together. A full court can’t accept more players.</p>`,'Move entry');
}
function checkInSheet() {
  formSheet('Check in players','join-form',`${picker('first','Player',playerOptions())}${s().settings.openSize===4?picker('second','Partner',playerOptions(true),''):''}<input type="hidden" name="mode" value="open">`,'Check in');
}

function manageCourtsSheet() {
  formSheet('Manage courts', 'manage-courts-form', `
    <p>Set the number of courts at your venue. This court list is shared across all play modes.</p>
    ${stepper('courts', 'Number of courts', s().courts.length, 1, null)}
    <p class="muted">One court has no player limit. With two or more courts, each court has ${COURT_CAPACITY} player places per play mode.</p>
    <p class="muted">Reducing the count removes the highest-numbered courts first. Finish games and move or remove their check-ins before saving.</p>`,
    'Save court count');
}

function settingsSheet(){formSheet('Session settings','settings-form',`${field('sessionTitle','Session name','text',s().session.title,'required maxlength="100"')}<h3>Courts & play</h3>${stepper('courts','Number of courts',s().courts.length,1,null)}${picker('openSize','Open Play',[{value:4,label:'Doubles - four players'},{value:2,label:'Singles - two players'}],s().settings.openSize)}${picker('matching','Matchmaking',[{value:'mixed',label:'Mixed skills'},{value:'same',label:'Same skill'}],s().settings.matching)}<h3>Session color</h3><accent-picker value="${s().settings.accent}"></accent-picker><div class="history-actions">${btn('Save event to my history','save-history','','secondary')}${btn('Start a new session','new-session','','quiet')}<p class="muted">No account is needed to play. Saving event history across devices is optional.</p></div>`);}

function scoringFields(tournament) {
  const stages = [
    { stage: 'early', name: 'earlyTarget', label: 'Early rounds / pool games', glyph: 'court' },
    { stage: 'semifinal', name: 'semifinalTarget', label: 'Semifinals', glyph: 'bracket' },
    { stage: 'final', name: 'finalTarget', label: 'Finals', glyph: 'trophy' },
    { stage: 'thirdPlace', name: 'thirdPlaceTarget', label: 'Third place', glyph: 'flag' },
  ];
  return `
    <fieldset class="stage-editor">
      <legend>Scoring targets</legend>
      <p id="stage-target-help" class="stage-editor-help">Set the points needed to win at each stage. Choose 1 to 99.</p>
      <div class="stage-targets">
        ${stages.map(({stage, name, label, glyph}) => `
          <fieldset class="stage-card stage-card--${stage}" ${stage==='thirdPlace'&&!tournament.playForThird?'hidden disabled':''}>
            <div class="stage-card-title">
              <span class="stage-card-icon">${icon(glyph)}</span>
              <label for="field-${name}">${label}</label>
            </div>
            <div class="stage-point-control">
              <button type="button" data-step="-1" aria-label="Decrease ${label} target">${icon('minus')}</button>
              <input id="field-${name}" name="${name}" type="number" inputmode="numeric" min="1" max="99" step="1"
                value="${esc(tournamentTarget(tournament,stage))}" aria-describedby="stage-target-help" required>
              <button type="button" data-step="1" aria-label="Increase ${label} target">${icon('plus')}</button>
            </div>
          </fieldset>`).join('')}
      </div>
      <div class="stage-margin">
        ${stepper('margin', 'Win by', tournament.margin, 1, 5)}
        <p class="muted">The lead a side needs to finish a game. Applies to every stage.</p>
      </div>
      <details class="stage-format-help">
        <summary>How stages are applied ${icon('chevron')}</summary>
        <p>Pool and round-robin games use the early-round target. In double elimination, the upper and lower bracket finals use the semifinal target. The grand final and reset final use the finals target. The third-place match has its own target.</p>
      </details>
    </fieldset>`;
}
function thirdPlaceField(tournament){
  return `<div class="third-place-option">
    <label for="play-for-third">
      <input type="checkbox" id="play-for-third" name="playForThird" value="true"
        aria-describedby="third-place-help" ${tournament.playForThird?'checked':''}>
      <span>Play a third-place match</span>
    </label>
    <p id="third-place-help">With at least four entrants in the knockout draw, the two semifinal losers play for third. Set its point target under Scoring targets.</p>
  </div>`;
}
function tournamentScoringSheet(){
  const t=s().tournament;
  formSheet('Tournament scoring','tournament-scoring-form',`
    <input type="hidden" name="eventId" value="${t.id}">
    ${t.status==='registration'&&supportsThirdPlace(t)?thirdPlaceField(t):''}
    ${scoringFields(t)}
    <p class="callout">Scoring changes apply to games that haven’t started.</p>
  `);
}
const formatDetails = {
  single: 'A loss ends the run.',
  double: 'Stay in contention after one loss.',
  round: 'Every entrant plays every other entrant.',
  pool: 'Pool standings determine who advances to playoffs.',
};

function tournamentCourtFields(courtIds){
  const reserved=Array.isArray(courtIds);
  return `<fieldset class="tournament-court-fields">
    <legend>Tournament court use</legend>
    <div class="tournament-court-modes">
      <label><input type="radio" name="courtPolicy" value="shared" ${reserved?'':'checked'}> Share all courts</label>
      <label><input type="radio" name="courtPolicy" value="reserved" ${reserved?'checked':''}> Reserve selected courts</label>
    </div>
    <p class="muted">Reserved courts are for this tournament through its last match. Other courts stay available for Open Play.</p>
    <fieldset class="tournament-court-list" ${reserved?'':'hidden disabled'}>
      <legend>Courts to reserve</legend>
      ${s().courts.map(court=>`<label><input type="checkbox" name="tournamentCourtId" value="${court.id}" ${courtIds?.includes(court.id)?'checked':''}> ${esc(court.name)}</label>`).join('')}
    </fieldset>
  </fieldset>`;
}
function tournamentCourtsSheet(){
  const event=s().tournament;
  if(!event||event.status==='completed')throw new Error('Open a current tournament to reserve courts.');
  formSheet('Tournament courts','tournament-courts-form',`
    <input type="hidden" name="eventId" value="${event.id}">
    ${tournamentCourtFields(event.courtIds)}`,'Save court selection');
}
function eventSheet(){
  const targets=scoringFields({target:11,margin:2,roundTargets:{early:11,semifinal:15,final:21,thirdPlace:15}});
  formSheet('Create a tournament','event-form',`
    ${s().tournament?'<div class="callout">This replaces the active event after confirmation. Previous results are retained in the event archive.</div>':''}
    ${field('name','Tournament name','text','Dill Next Cup','required maxlength="80"')}
    ${picker('format','Format',Object.entries(formats).filter(([value])=>value!=='playoffs').map(([value,label])=>({value,label,detail:formatDetails[value]})),'single')}
    ${picker('division','Division',divisions,'Open doubles')}
    ${tournamentCourtFields()}
    ${thirdPlaceField({})}
    <div class="pool-options" hidden>${stepper('pools','Number of pools',2,2,6)}${stepper('qualify','Advance from each pool',2,1,3)}</div>
    ${phoneLayout.matches?`<details class="event-options"><summary>Customize scoring ${icon('chevron')}</summary>${targets}</details>`:targets}
    <details class="event-schedule" ${phoneLayout.matches?'':'open'}>
      <summary>Schedule <span class="muted">Optional</span> ${icon('chevron')}</summary>
      <date-range></date-range>
    </details>
    ${s().tournament?'<label class="checkbox"><input type="checkbox" name="confirm" required> Replace the current event and retain its history</label>':''}
  `,'Create event');
}
dialog.addEventListener('change',event=>{
  const {name,form,value}=event.target;
  if(name==='courtPolicy'){
    const list=form.querySelector('.tournament-court-list');
    list.hidden=list.disabled=value==='shared';
    return;
  }
  if(name==='format'&&form?.id==='event-form'){
    const supported=supportsThirdPlace({format:value});
    form.querySelector('.third-place-option').hidden=!supported;
    form.elements.playForThird.disabled=!supported;
    form.querySelector('.pool-options').hidden=!hasPlayoffs({format:value});
  }else if(name!=='playForThird')return;
  const toggle=form.elements.playForThird;
  const card=form.querySelector('.stage-card--thirdPlace');
  card.hidden=card.disabled=toggle.disabled||!toggle.checked;
});
dialog.addEventListener('invalid',event=>{
  const section=event.target.closest('.event-options');
  if(section)section.open=true;
},true);
function substituteSheet(which,id){
  const t=s().tournament, entries=which==='tournament'?t?.entrants:s().open;
  const entry=entries?.find(e=>e.id===id);
  if(!entry)throw new Error('This team is no longer available. Reload the lineup.');
  const ids=entry.playerIds,used=new Set(entries.flatMap(e=>e.playerIds)),busy=busyPlayers(s());
  if(ids.some(id=>busy.has(id)))throw new Error('Finish or release the active game before replacing a player.');
  const candidates=s().players.filter(p=>!used.has(p.id)&&!busy.has(p.id));
  formSheet('Substitute a player','substitute-form',`<input type="hidden" name="mode" value="${which}"><input type="hidden" name="entryId" value="${id}"><input type="hidden" name="eventId" value="${t?.id||''}"><p><strong>${esc(entry.name||player(s(),ids[0])?.name)}</strong></p>${picker('outgoingId','Player being replaced',ids.map(id=>({value:id,label:player(s(),id).name})))}${picker('replacementId','Substitute',[{value:'new',label:'Add a new player'},...candidates.map(p=>({value:p.id,label:p.name,detail:p.skill}))],'new')}<div id="new-substitute">${field('name','New substitute name','text','','maxlength="60"')}${picker('skill','Substitute skill level',skills,'Intermediate')}</div><p class="callout">${which==='tournament'?'The team keeps its seed, pool and results. Only upcoming games use the substitute. Completed games keep the original players.':'The updated entry moves to the back of the queue. Previous results keep the original players.'}</p>`,'Save substitute');
}
function registerSheet() {
  const t=s().tournament;formSheet('Register entrant','register-form',`${field('name',t.division.includes('doubles')?'Team name':'Entry name (optional)')}${picker('first','First player',playerOptions())}${t.division.includes('doubles')?picker('second','Second player',playerOptions(),s().players[1]?.id):''}<p class="muted">Need someone new in your lineup?</p>${btn('Create a player first','add-player','','secondary')}`,'Register entrant');
}
function editCalledLineupSheet(id) {
  const match=s().matches.find(game=>game.id===id);
  if(!canEditCalledLineup(match))throw new Error('The lineup can be edited after the call and before scoring starts.');
  const court=s().courts.find(item=>item.id===match.courtId);
  const choices=match.sides.flatMap(side=>side.playerIds.map(playerId=>({value:playerId,label:player(s(),playerId)?.name||'Unknown player'})));
  formSheet('Edit called lineup','called-lineup-form',`
    <input type="hidden" name="matchId" value="${esc(id)}">
    <p><strong>${esc(court?.name||'Open Play')}</strong> · After the coin toss, pick a player to swap their spot.</p>
    <div class="called-lineup">
      ${match.sides.map((side,i)=>`<fieldset>
        <legend>Side ${i===0?'A':'B'}</legend>
        ${side.playerIds.map((playerId,j)=>picker(`side${i}player${j}`,side.playerIds.length===1?'Player':`Player ${j+1}`,choices,playerId)).join('')}
      </fieldset>`).join('')}
    </div>
    ${picker('serving','First serving side',[{value:0,label:'Side A'},{value:1,label:'Side B'}],match.firstServingSide??0)}
    <p class="muted">These teams are for this game. Queue partners stay together when they rejoin.</p>
    <p class="court-sr-only" role="status" data-lineup-status></p>
  `,'Save lineup',btn('Swap sides','swap-called-sides','','secondary'));
  const form=dialog.querySelector('#called-lineup-form');
  for(const slot of form.querySelectorAll('input[name^="side"]'))slot.dataset.previous=slot.value;
}
function pairMatchSheet(id){
  const court=availableMatchCourts('open').find(item=>item.id===id);
  if(!court)throw new Error('Choose a free Open Play court.');
  const choices=availablePairMatchPlayers(s(),id).map(person=>{
    const entry=courtCheckIn(s(),'open',undefined,person.id);
    const partner=entry?.playerIds.find(id=>id!==person.id);
    return {value:person.id,label:person.name,detail:partner?`Queued with ${player(s(),partner)?.name}`:entry?'Waiting in Open Play':'Available player'};
  });
  const options=[{value:'',label:'Choose player'},{value:'new',label:'Add a walk-in'},...choices];
  formSheet(`Pair vs. pair · ${esc(court.name)}`,'pair-match-form',`
    <input type="hidden" name="courtId" value="${court.id}">
    <p><strong>To ${openCourtTarget(court)}, win by two.</strong> Book this court for a doubles game. Waiting players keep their places in the queue.</p>
    <div class="called-lineup">
      ${[0,1].map(side=>`<fieldset><legend>Pair ${side===0?'A':'B'}</legend>
        ${[0,1].map(position=>{
          const slot=`side${side}player${position}`;
          return `${picker(slot,`Player ${position+1}`,options)}
           <div data-pair-walk-in="${slot}" hidden>${field(slot+'Name',`Player ${position+1} name`,'text','','maxlength="60" disabled')}</div>`;
        }).join('')}
      </fieldset>`).join('')}
    </div>
  `,'Book court');
}
function playerLeftSheet(matchId){
  const match=s().matches.find(game=>game.id===matchId);
  if(match?.scoring?.winner!=null)throw new Error('Save the result first, then remove the player from the queue.');
  if(!canHandleOpenDeparture(match)){
    throw new Error('This game is no longer on a court.');
  }
  const fromScoring=scoringId===matchId;
  const court=s().courts.find(item=>item.id===match.courtId);
  openSheet('Player left',`<form id="player-left-form" class="sheet-form">
    <input type="hidden" name="matchId" value="${esc(matchId)}">
    <input type="hidden" name="expectedStatus" value="${esc(match.status)}">
    <p><strong>${esc(court?.name||'Open Play')}</strong> · Select the player who left.</p>
    ${picker('playerId','Who left?',[{value:'',label:'Choose player'},...match.sides.flatMap(side=>side.playerIds.map(id=>({value:id,label:player(s(),id)?.name||side.name})))])}
    <div data-departure-replacement></div>
    <p class="callout" data-departure-outcome>${departureNote(match,false)}</p>
    <p class="form-error" role="alert"></p>
    <div class="sheet-footer">
      ${fromScoring?btn('Keep scoring','score',`data-id="${esc(matchId)}"`,'secondary'):btn('Keep game','close','','secondary')}
      <button class="btn primary" type="submit" disabled>Remove player and release court</button>
    </div>
  </form>`);
}
function departureNote(match,replacing){
  if(replacing)return 'The replacement takes this spot on court. The departing player is removed from the queue and any checked-in partner keeps their place.';
  const release='The court opens for the next group. Only the departing player leaves the queue. Everyone else keeps their place.';
  return match?.scoring?`${release} The live score will be discarded.`:release;
}
dialog.addEventListener('change',event=>{
  const {form,name,value}=event.target;
  if(form?.id!=='player-left-form'||!['playerId','replacementId'].includes(name))return;
  const match=s().matches.find(game=>game.id===form.elements.matchId.value);
  if(name==='playerId'){
    const canReplace=Boolean(value)&&canEditCalledLineup(match);
    const choices=canReplace?openReplacementPlayers(s(),match.id,value):[];
    form.querySelector('[data-departure-replacement]').innerHTML=choices.length
      ?picker('replacementId','Replacement (optional)',[{value:'',label:'No replacement'},...choices.map(person=>({value:person.id,label:person.name,detail:person.skill}))])
      :canReplace?'<p class="muted">No eligible replacements are available.</p>':'';
  }
  const replacing=Boolean(form.elements.replacementId?.value);
  const submit=form.querySelector('[type="submit"]');
  submit.disabled=!form.elements.playerId.value;
  submit.textContent=replacing?'Replace player':'Remove player and release court';
  form.querySelector('[data-departure-outcome]').textContent=departureNote(match,replacing);
});
function updateLineupSlot(slot,playerId){
  const picker=slot.closest('.picker');
  const options=picker.querySelectorAll('[role="option"]');
  const choice=[...options].find(option=>option.dataset.value===playerId);
  slot.value=playerId;
  slot.dataset.previous=playerId;
  picker.querySelector('.picker-value').textContent=choice.querySelector('.picker-option-copy > span').textContent;
  for(const option of options)option.setAttribute('aria-selected',String(option===choice));
}
dialog.addEventListener('change',event=>{
  const slot=event.target;
  const form=slot.form;
  if(form?.id==='pair-match-form'&&slot.name.startsWith('side')){
    const entry=form.querySelector(`[data-pair-walk-in="${slot.name}"]`);
    if(entry){
      const input=entry.querySelector('input');
      entry.hidden=input.disabled=slot.value!=='new';
      input.required=!input.disabled;
      if(!input.disabled)input.focus();
    }
    return;
  }
  if(form?.id!=='called-lineup-form'||!slot.name.startsWith('side'))return;
  const other=[...form.querySelectorAll('input[name^="side"]')].find(input=>input!==slot&&input.value===slot.value);
  if(other){
    updateLineupSlot(other,slot.dataset.previous);
    form.querySelector('[data-lineup-status]').textContent='Players swapped.';
  }
  slot.dataset.previous=slot.value;
});
function clearOpenQueueSheet(courtId){
  const entries=clearableOpenEntries(s(),courtId);
  if(!entries.length)throw new Error('There are no waiting or paused players to remove.');
  const court=s().courts.find(item=>item.id===courtId);
  const count=entries.reduce((total,entry)=>total+entry.playerIds.length,0);
  openSheet('Clear queue?',`<form id="clear-open-queue-form" class="sheet-form">
    <input type="hidden" name="courtId" value="${esc(courtId||'')}">
    ${entries.map(entry=>`<input type="hidden" name="entryId" value="${esc(entry.id)}">`).join('')}
    <p>Remove ${count} waiting or paused ${count===1?'player':'players'} from ${esc(court?court.name+'’s queue':'the Unassigned queue')}?</p>
    <p class="muted">This frees their queue places. Called and active games, player profiles, and results are kept.</p>
    <p class="form-error" role="alert"></p>
    <div class="sheet-footer">${btn('Keep queue','close','autofocus','secondary')}<button type="submit" class="btn primary">Confirm</button></div>
  </form>`);
}
function clearTournamentEntrantsSheet(){
  const tournament=s().tournament;
  if(!canClearTournamentEntrants(tournament,s().matches))throw new Error('Only a tournament with no assigned courts or started matches can be cleared.');
  const discardDraw=s().matches.some(match=>match.eventId===tournament.id);
  const count=tournament.entrants.length;
  const pending=tournament.pairingPlayerIds??[];
  formSheet('Clear tournament entrants?','clear-entrants-form',`
    <input type="hidden" name="eventId" value="${esc(tournament.id)}">
    <input type="hidden" name="discardDraw" value="${discardDraw}">
    ${tournament.entrants.map(entrant=>`<input type="hidden" name="entryId" value="${esc(entrant.id)}">`).join('')}
    ${pending.map(id=>`<input type="hidden" name="pairingPlayerId" value="${esc(id)}">`).join('')}
    ${count?`<p>Remove ${count} ${count===1?'entrant':'entrants'} from <strong>${esc(tournament.name)}</strong>?</p>`:`<p>Clear the Pairing Board player list for <strong>${esc(tournament.name)}</strong>?</p>`}
    ${count&&pending.length?'<p>This also clears players waiting to be placed on the Pairing Board.</p>':''}
    ${discardDraw?'<p>This also removes the unplayed bracket and reopens registration.</p>':''}
    <p class="muted">Player profiles, court check-ins, and the Open Play queue stay in place.</p>`,
    'Clear entrants',btn('Keep entrants','close','autofocus','secondary'));
}
function removeQueuePlayerSheet(id){
  const entry=s().open.find(row=>row.id===id);
  if(!entry||!['waiting','paused'].includes(entry.status)||entry.playerIds.length<2)throw new Error('Choose a waiting or paused pair.');
  const choices=entry.playerIds.map(playerId=>({value:playerId,label:player(s(),playerId)?.name||'Unknown player'}));
  formSheet('Remove a player from the queue','remove-queue-player-form',`
    <input type="hidden" name="entryId" value="${esc(id)}">
    ${picker('playerId','Player to remove',choices)}
    <p class="muted">Their partner keeps their place as a solo entry.</p>
  `,'Remove player');
}
function startScoreFields(match) {
  const {target,margin}=gameRules(match);
  const doubles=match.sides[0].playerIds.length===2;
  return `
    <input type="hidden" name="matchId" value="${match.id}">
    <p class="callout">To ${target} points, win by ${margin}. Only the serving side scores.</p>
    ${!match.courtId?picker('courtId','Available court',availableMatchCourts(match.mode).map(court=>({value:court.id,label:court.name}))):''}
    ${picker('serving','First serving side',match.sides.map((side,index)=>({value:index,label:side.name})),match.firstServingSide??0)}
    ${doubles?match.sides.map((side,index)=>picker('right'+index,`${side.name} · starts on right`,side.playerIds.map((id,position)=>({value:position,label:player(s(),id)?.name||side.name})),0)).join(''):''}
    <p class="muted">Starting call ${doubles?'0–0–2':'0–0'}.</p>`;
}
function scoreSheet(id) {
  const match=s().matches.find(game=>game.id===id);
  if(!match)return;
  if(!match.courtId&&!availableMatchCourts(match.mode).length){notify('No court is free for this mode. Finish or release a game, or report a final score.',true);return;}
  if(match.scoring){openSheet('Live scoring','');scoringId=id;renderScoring(id);return;}
  formSheet('Start the game','start-score-form',startScoreFields(match),'Start scoring');
}
function renderStaffScoring(){
  const board=store.staffBoard;
  if(store.staffError||!board){
    main.innerHTML=store.staffError
      ? '<section class="welcome"><h1>Scoring link unavailable</h1><p>Ask the organizer for the current game’s scoring link.</p></section>'
      : '<section class="welcome"><h1>Connecting to staff scoring</h1><p>Keep this page open to connect to your court.</p></section>';
    return;
  }
  const {court,match}=board;
  if(match.status==='final'){
    main.innerHTML=`<section class="panel staff-score-page staff-score-final">
      <span class="eyebrow">${esc(court.name)} · Open Play</span>
      <h1>Result saved</h1>
      <div class="staff-final-sides">${match.sides.map((side,index)=>`<div><strong>${esc(side.name)}</strong><span>${match.result[index]}</span></div>`).join('')}</div>
      <p>Share the next game’s scoring link to score again.</p>
    </section>`;
    return;
  }
  if(match.scoring){
    if(!main.querySelector('.staff-score-page.wide-scorer'))main.innerHTML='<section class="staff-score-page scoring-sheet wide-scorer"></section>';
    renderScoring(match.id,main.querySelector('.staff-score-page'),true);
    return;
  }
  main.innerHTML=`<section class="panel staff-score-page">
    <span class="eyebrow">${esc(court.name)} · Open Play</span>
    <h1>Staff scoring</h1>
    <form id="start-score-form" class="staff-start-form">
      ${startScoreFields(match)}
      <p class="form-error" role="alert"></p>
      <button type="submit" class="btn primary full" ${store.status.startsWith('Live')?'':'disabled'}>Start scoring</button>
    </form>
  </section>`;
}
function renderScoring(id, container=dialog.querySelector('#sheet-content'), staff=false) {
  const match = s().matches.find(game => game.id === id);
  if (!match?.scoring) {
    if(!staff&&dialog.open)closeSheet();
    return;
  }
  const score = match.scoring;
  const court = s().courts.find(item => item.id === match.courtId);
  const servingPlayer = player(s(), match.sides[score.serving].playerIds[score.serverIndex]);
  const complete = score.winner !== null;
  const { action: lastAction, side: lastSide } = document.activeElement?.dataset || {};
  const extended=match.mode==='open'&&Math.min(...score.points)>=score.target-score.margin+1;
  const available=!staff||store.status.startsWith('Live');
  const scoreStatus = complete ? 'Game complete' : gamePoint(score) ? 'Game point' : extended ? 'Win by two' : 'Score call';
  const rallyPads = match.sides.map((side, index) => {
    const serving = index === score.serving && !complete;
    return btn(`
      <span class="score-team-label"><span>Side ${index === 0 ? 'A' : 'B'}</span>${serving ? `<span class="serving-chip">${icon('ball')} Serving</span>` : ''}</span>
      <span class="score-pad-name">${esc(side.name)}</span>
      <strong class="score-pad-points">${score.points[index]}</strong>
      <span class="score-pad-hint">${icon(complete ? 'check' : 'plus')} ${complete ? (index === score.winner ? 'Winner' : 'Final score') : 'Won the rally'}</span>`,
      'rally', `data-id="${id}" data-side="${index}" aria-label="${esc(side.name)} won the rally" ${complete||!available ? 'disabled' : ''}`,
      `rally-btn score-pad side-${index} ${serving ? 'serving-side' : ''}`);
  }).join('');
  if(!staff)dialog.className = 'scoring-sheet wide-scorer';
  container.innerHTML = `
    <div class="sheet-head">
      <div class="scorer-title"><span class="scorer-icon">${icon('bolt')}</span><div>
        <span class="eyebrow">${esc(court?.name || 'Game')} &middot; ${esc(modes[match.mode])}</span>
        <h2 id="sheet-title">${complete ? 'Game complete' : staff?'Staff scoring':'Live scoring'}</h2>
      </div></div>
      ${staff?'':btn(icon('close'), 'close', 'aria-label="Close scoring"', 'icon-btn quiet')}
    </div>
    <div class="scorer-grid">
      <div class="score-call" aria-live="polite">
        <span class="scorer-status"><i></i>${scoreStatus}</span>
        <strong>${esc(scoreCall(score))}</strong>
        <p>${complete ? `${esc(match.sides[score.winner].name)} wins` : `${esc(servingPlayer?.name || match.sides[score.serving].name)} serving &middot; ${serviceCourt(score)} court${score.doubles ? ' &middot; Server '+score.server : ''}`}</p>
        <div class="scorer-target"><span>Target <b>${score.target}</b></span><span>Win by <b>${score.margin}</b></span></div>
      </div>
      <div class="scoring-controls">
        <p class="scoring-rule">${icon('ball')} ${complete ? 'Review the score before saving the result.' : 'Tap the side that won the rally.'} <span>To ${score.target}, win by ${score.margin}. Only the serving side scores.</span></p>
        <div class="rally-buttons">${rallyPads}</div>
        <div class="row between scorer-actions">
          ${btn(icon('undo')+' Undo rally','undo',`data-id="${id}" ${score.history.length&&available ? '' : 'disabled'}`,'secondary')}
          ${complete ? btn('Save result','save-tracked',`data-id="${id}" ${available?'':'disabled'}`,'primary') : staff?'':btn('Report final score','report',`data-id="${id}"`,'quiet')}
        </div>
        <p class="form-error" role="alert"></p>
        <div class="score-secondary-actions">
          <small class="muted">${available?`${score.history.length} rallies recorded.${staff?'':' Closing keeps the score.'}`:'Reconnecting. Scoring is paused.'}</small>
          ${!staff&&!complete&&match.mode==='open'?btn('Player left','player-left',`data-id="${id}"`,'quiet small'):''}
        </div>
      </div>
    </div>`;
  if(lastAction)container.querySelector(`[data-action="${lastAction}"]${lastSide!==undefined?`[data-side="${lastSide}"]`:''}`)?.focus({preventScroll:true});
}

function reportSheet(id, edit=false) {
  const m=s().matches.find(m=>m.id===id),points=m.result||m.scoring?.points||[0,0];
  const queueControl=m.directPairing?'<p class="muted">Checked-in players keep their original queue places.</p>':m.mode==='open'?'<label class="checkbox"><input type="checkbox" name="requeue" checked> Return players to the back of the queue</label>':'';
  formSheet(edit?'Correct a result':'Report final score','report-form',`<input type="hidden" name="matchId" value="${id}"><input type="hidden" name="edit" value="${edit}"><div class="form-grid">${stepper('a',m.sides[0].name,points[0],0,999)}${stepper('b',m.sides[1].name,points[1],0,999)}</div><p class="muted">To ${gameRules(m).target}, win by ${gameRules(m).margin}. A final score ends at the first winning point.</p>${queueControl}${edit?'<p class="callout">If a later match has a court or a result, release its court or clear its result first.</p>':''}`,'Save result',edit?btn('Clear result','clear-result',`data-id="${id}"`,'quiet'):'' );
}
function openCourtScoringSheet(id){
  const court=s().courts.find(item=>item.id===id);
  if(!court)return;
  const liveGame=activeMatch(s(),court);
  const note=liveGame?.mode==='open'&&liveGame.scoring
    ? `This game stays at ${gameRules(liveGame).target} points. Your choice applies to the next game.`
    : 'Your choice applies to games that haven’t started scoring.';
  formSheet(`Scoring rules · ${esc(court.name)}`,'open-court-scoring-form',`
    <input type="hidden" name="courtId" value="${court.id}">
    ${picker('target','Play to',openPlayTargets.map(target=>({value:target,label:`${target} points`})),openCourtTarget(court))}
    <p class="callout"><strong>Win by two</strong><br>At 10–10 in a game to 11, play continues until one side leads by two.</p>
    <p class="muted">${note}</p>`,'Save scoring rules');
}
async function shareStaffScoreSheet(id){
  const match=s().matches.find(game=>game.id===id);
  const court=s().courts.find(item=>item.id===match?.courtId&&item.matchId===id);
  if(!court||match.mode!=='open')throw new Error('Call an Open Play group before sharing its score.');
  const localPreview=!store.live&&(store.preferLocal||!navigator.onLine);
  const attrs=`data-score-match="${match.id}"`;
  openSheet(`Staff scoring · ${esc(court.name)}`,`<div class="sheet-form">
    ${localPreview?`<p>Score this game on the organizer’s device. A staff link for another device requires a shared online session.</p>
      ${navigator.onLine?'<p class="muted">Enabling phone check-in copies this session’s player names and results online.</p>':''}
      <div class="share-options">${btn('Score on this device','score',`data-id="${match.id}"`,'primary full')}
      ${navigator.onLine?btn('Enable phone check-in','enable-sharing',attrs,'secondary full'):''}</div>`:`
    <p>Staff can score this game from a phone. This link covers only the current matchup and closes when the game ends or is released.</p>
    ${store.live?'<div id="staff-qr-result" aria-live="polite"><p>Preparing scoring link…</p></div>':`
      <p>Enable phone check-in to connect the staff phone to this session.</p>
      ${btn('Enable phone check-in','enable-sharing',attrs,'primary full')}`}`}
    <p class="form-error" role="alert"></p>
  </div>`);
  if(store.live){
    const result=dialog.querySelector('#staff-qr-result');
    try{await renderStaffInvite(id,result);}catch(error){
      if(dialog.open&&result.isConnected){
        result.innerHTML=btn('Generate scoring link','regenerate-staff-score',`data-id="${id}"`,'primary full');
        showError(error);
      }
    }
  }
}
async function renderStaffInvite(id,result,replace=false){
  let invite=staffInvites.get(id);
  if(replace||!invite||Date.parse(invite.expires_at)<=Date.now()){
    if(!navigator.onLine)throw new Error('Connect to the internet to create a staff scoring link.');
    invite=await store.staffScoringInvite(id);
    staffInvites.set(id,invite);
  }
  const url=new URL('club.html',location.href);
  url.searchParams.set('score',invite.token);
  const {toDataURL}=await import('../vendor/qrcode.js');
  const qr=await toDataURL(url.href,{width:280,margin:4,color:{dark:'#101622',light:'#ffffff'}});
  if(!dialog.open||!result.isConnected)return;
  result.innerHTML=`<div class="qr-result">
    <img src="${qr}" alt="QR code for staff scoring" width="280" height="280">
    <label for="staff-scoring-link">Staff scoring link</label>
    <input id="staff-scoring-link" readonly value="${esc(url.href)}">
    <div class="qr-actions">${btn('Copy scoring link','copy-staff-score','','primary')}${btn('Revoke scoring link','revoke-staff-score',`data-id="${id}"`,'secondary')}</div>
    <small>Expires ${formatDate(invite.expires_at)} PHT.</small>
    ${isLocalhost(location.hostname)?'<p class="callout">Use the hosted website to open this link on a second phone.</p>':''}
  </div>`;
}
function localCheckInActions(attrs=''){
  return `<p>Open the check-in preview in a new tab to add players to this browser’s queue. Phone check-in requires a shared online session at an address phones can reach.</p>
    ${navigator.onLine?'<p class="muted">Enabling phone check-in copies this session’s player names and results online.</p>':''}
    <div class="share-options">
      ${btn(icon('qr')+' Generate local QR','create-invite',`${attrs} data-role="guest"`,'primary full')}
      ${navigator.onLine?btn('Enable phone check-in','enable-sharing',attrs,'secondary full'):''}
    </div>
    <div id="share-result" aria-live="polite"></div>`;
}
async function shareSheet(scope=null){
  const localPreview=!store.live&&(store.preferLocal||!navigator.onLine);
  if(scope?.courtId){
    const court=s().courts.find(item=>item.id===scope.courtId);
    if(!court||court.status==='closed')throw new Error('Open this court before sharing check-in.');
    if(!courtForMode(scope.mode,court.id))throw new Error('Choose a court available for this play mode before sharing check-in.');
    const capacity=courtCapacity(s());
    const attrs=`data-court="${esc(court.id)}" data-mode="${esc(scope.mode)}"`;
    openSheet(`Check-in QR · ${esc(court.name)}`,`<div class="sheet-form">
      <p>${esc(modes[scope.mode])} · ${playerCountText(courtCount(scope.mode,court.id),capacity)}</p>
      ${store.live?`<p>Players who scan this code check in to this court.${capacity===null?'':' Each person uses one place, including partners.'}</p>
        ${btn(icon('qr')+' Generate court QR','create-invite',`${attrs} data-role="guest"`,'primary full')}
        <div id="share-result" aria-live="polite"></div>
        <p class="muted">The link expires after 12 hours. Both devices need internet.</p>
        ${isLocalhost(location.hostname)?'<p class="callout">Use the hosted website to share this code with another phone. Localhost only reaches this device.</p>':''}`
        :localPreview?localCheckInActions(attrs)
        :`<p>Enable phone check-in to share this court’s queue online. You can keep adding players manually on this device.</p>
          ${btn('Enable phone check-in','enable-sharing',attrs,'primary full')}`}
      <p class="form-error" role="alert"></p>
    </div>`);
    return;
  }
  openSheet('Player check-in',`<div class="sheet-form">
    ${store.live?`<p>Players scan this QR and enter their name, skill level, and optional partner. No account or membership approval. You control the queue, teams, courts, and scores.</p>
      <div class="share-options">
        ${btn(icon('qr')+' Player check-in','create-invite','data-role="guest"','primary full')}
        ${btn(icon('monitor')+' Read-only court display','create-invite','data-role="display"','secondary full')}
      </div>
      <div id="share-result" aria-live="polite"></div>
      <p class="muted">All devices need internet. Links expire after 12 hours.</p>
      ${isLocalhost(location.hostname)?'<p class="callout">Use the hosted website to share this code with another phone. Localhost only reaches this device.</p>':''}
      ${btn('Revoke check-in and display links','revoke-invites','','quiet')}`
    :localPreview?localCheckInActions()
    :`<p>Your current session runs on this device. You can add players manually and run the games without an account.</p>
      <h3>Let players check in on their phones</h3>
      <p>Enabling phone check-in copies this session, including player names and results, to a shared online session. Players with its link can see the session board and check themselves in. Only this organizer browser can manage it.</p>
      <p class="muted">Internet is needed on every device. No sign-in form or membership is required. Keep this browser's site data to retain organizer access.</p>
      ${btn('Enable phone check-in','enable-sharing','','primary full')}`}
    <p class="form-error" role="alert"></p>
  </div>`);
}
async function downloadQrSign(button) {
  const {title,instruction,modeLabel,expiresAt}=button.dataset;
  if(Date.parse(expiresAt)<=Date.now())throw new Error('This QR code has expired. Generate a new one before printing.');
  const url=button.closest('.qr-result').querySelector('#invite-link').value;
  const label=button.innerHTML;
  button.disabled=true;
  button.textContent='Preparing PNG…';
  try {
    const {renderQrPrintSign}=await import('./qr-print-sign.js');
    const image=await renderQrPrintSign({url,title,instruction,modeLabel,expiresAt});
    const downloadUrl=URL.createObjectURL(image);
    const link=document.createElement('a');
    const name=title.normalize('NFKD').replace(/\p{Mark}/gu,'').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,60);
    link.href=downloadUrl;
    link.download=`dill-next-${name||'session'}-qr.png`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(()=>URL.revokeObjectURL(downloadUrl),30_000);
    notify('PNG download started');
  } finally {
    button.innerHTML=label;
    button.disabled=false;
  }
}
function playerResultsSheet(){
  const players=playersWithResults(s()).map(player=>({value:player.id,label:player.name,detail:player.skill}));
  if(!players.length)throw new Error('Save a game before sharing player results.');
  formSheet('Player results QR','player-results-form',`
    <p>Choose a player to show their completed games in this session.</p>
    ${picker('resultsPlayer','Player',players)}
    ${store.live
      ?'<p class="muted">Anyone with this link can view the results for 7 days. Generating a new link replaces the previous one for that player.</p>'
      :'<p class="muted">Preview the results in this browser. Sharing with a phone copies this session, including player names and scores, to an online session.</p>'}
    <div id="player-results-qr" aria-live="polite"></div>`,
    store.live?'Generate results QR':'Preview results',
    !store.live&&navigator.onLine?btn('Enable online sharing','enable-results-sharing','','secondary'):'');
}

async function generatePlayerResults(form, playerId){
  const url=new URL('./',location.href);
  if(!store.live){
    url.hash=`player-results/local/${previewPlayerResults(s(),playerId)}`;
    window.open(url.href,'_blank','noopener');
    return;
  }
  const result=form.querySelector('#player-results-qr');
  result.textContent='Generating results QR…';
  try{
    const {token,expires_at}=await store.createPlayerResultsLink(playerId);
    url.hash=`player-results/${token}`;
    const {toDataURL}=await import('../vendor/qrcode.js');
    const qr=await toDataURL(url.href,{width:280,margin:4,color:{dark:'#173f35',light:'#ffffff'}});
    result.innerHTML=`<div class="qr-result">
      <img src="${qr}" alt="QR code for player results" width="280" height="280">
      <label for="player-results-link">Player results link</label>
      <input id="player-results-link" readonly value="${esc(url.href)}">
      <div class="qr-actions"><a class="btn secondary" href="${esc(url.href)}" target="_blank" rel="noopener">Open results</a>
      ${btn('Copy link','copy-player-results-link','','secondary')}</div>
      <small>Expires ${esc(formatDate(expires_at))} PHT.</small>
      ${isLocalhost(location.hostname)?'<p class="callout">Use the deployed website to generate a QR for another device.</p>':''}
    </div>`;
  }catch(error){
    result.textContent='';
    throw error;
  }
}
async function doRun(command,payload={},message) { await store.run(command,payload);if(message)notify(message); }
function confirmSheet(title,message,action,attrs='') { openSheet(title,`<div class="sheet-form"><p>${message}</p><div class="sheet-footer">${btn('Keep playing','close','','secondary')}${btn('Confirm',action,attrs,'primary')}</div><p class="form-error" role="alert"></p></div>`); }
document.addEventListener('click',async event=>{
  const target=event.target.closest('[data-action]');if(!target||!target.dataset.action||target.disabled)return;
  const action=target.dataset.action,id=target.dataset.id;
  try {
    if(action==='close'){closeSheet();return;}
    if(action==='demo'){location.href=LOCAL_PLAY_URL;return;}
    if(action==='live'){location.href='./?live=1';return;}
    if(action==='account'){location.href='./#history';return;}
    if(action==='save-history'){stageHistory(s());location.href='./#history';return;}
    if(action==='save-tournament-history'){
      if(!organizer())return;
      stageHistory(s(),'tournament',id);
      location.href='./#history';
      return;
    }
    if(action==='player-results'&&organizer()){playerResultsSheet();return;}
    if(action==='enable-results-sharing'&&organizer()){
      target.disabled=true;
      await store.enableSharing({results:true});
      return;
    }
    if(action==='copy-player-results-link'&&organizer()){
      await navigator.clipboard.writeText(dialog.querySelector('#player-results-link').value);
      notify('Link copied');
      return;
    }
    if(action==='enable-sharing'){
      target.disabled=true;
      await store.enableSharing(target.dataset.scoreMatch?{scoreMatchId:target.dataset.scoreMatch}:target.dataset.court?{courtId:target.dataset.court,mode:target.dataset.mode}:undefined);
      return;
    }
    if(action==='new-session'){openSheet('Start a new session?',`<div class="sheet-form"><p>The current players, queue, and games will be cleared on this device. Court settings are kept. Save a history snapshot first if you want to keep this event. Shared session links will be revoked.</p><div class="history-actions">${btn('Save event to my history','save-history','','secondary')}${btn('Start fresh','confirm-new-session','','primary')}${btn('Keep playing','close','','quiet')}</div><p class="form-error" role="alert"></p></div>`);return;}
    if(action==='confirm-new-session'){target.disabled=true;await store.newSession();return;}
    if(action==='signout'){await store.signOut();return;}
    if(action==='display'){if(store.role==='display')return;if(store.live)await shareSheet();else go('display');return;}
    const staffAction=store.role==='scorer'&&['rally','undo','save-tracked'].includes(action);
    if(!organizer()&&!staffAction&&!action.startsWith('guest-'))throw new Error('Organizer access is required.');
    if(action==='confirm-pairing-reload'){
      target.disabled=true;
      await pairingBoard.reloadSavedLineup();
      if(target.isConnected&&dialog.open)closeSheet();
      main.querySelector('[data-pair-action="reload"]')?.focus({preventScroll:true});
      return;
    }
    if(action==='manage-courts'){manageCourtsSheet();return;}
    if(action==='settings'){settingsSheet();return;}
    if(action==='add-player'){addPlayerSheet(target.dataset.court||routeCourtId);return;}
    if(action==='join-existing'){checkInSheet();return;}
    if(action==='add-existing'){
      const form=target.form;
      const courtId=form.elements.courtId?.value || null;
      const eventId=form.elements.pairingEventId?.value;
      if(eventId){
        target.disabled=true;
        const before=store.version;
        await doRun('stage-tournament-player',{eventId,playerId:form.elements.existing.value},'Player added to the list');
        pairingBoard.keepDraftAfterAddingPlayer(eventId,before);
        closeSheet();
        return;
      }
      if(mode==='tournament'&&!courtId){registerSheet();return;}
      const playerIds=[form.elements.existing.value,form.elements.existingPartner?.value].filter(Boolean);
      await doRun('join',{mode,playerIds,courtId},'Player checked in');
      closeSheet();
      return;
    }
    if(action==='move-queue-entry'){moveQueueEntrySheet(target.dataset.mode,id);return;}
    if(action==='substitute'){substituteSheet(target.dataset.mode,id);return;}
    if(action==='view-playoffs'){bracketSection='Playoffs';round=1;poolFilter='all';roundFilter='all';go('tournament','bracket');render();return;}
    if(action==='advance-playoffs'){const t=s().tournament;formSheet('Create playoff bracket','advance-playoffs-form',`<input type="hidden" name="eventId" value="${t.id}">${stepper('qualify','Advance from each pool',t.qualify||2,1,3)}<p>Two pools with two qualifiers each produce two semifinals and a final. More qualifiers create additional knockout rounds.</p>`,'Create playoff bracket');return;}
    if(action==='new-event'){eventSheet();return;}
    if(action==='tournament-courts'){tournamentCourtsSheet();return;}
    if(action==='tournament-scoring'){tournamentScoringSheet();return;}
    if(action==='register'){registerSheet();return;}
    if(action==='generate-tournament'){await doRun(action,{},'Matches generated');go('tournament','bracket');return;}
    if(action==='clear-entrants'){clearTournamentEntrantsSheet();return;}
    if(action==='remove-entrant'){await doRun(action,{id});return;}
    if(action==='call-next'||action==='call-first-court'){
      const scopeOnly=target.dataset.scopeOnly==='true';
      await doRun('call-next',{courtId:target.dataset.court||(scopeOnly?null:undefined),scopeOnly},'Group assigned to court');go('open','courts');return;
    }
    if(action==='call-selected'||action==='pair-selected'){const ids=[...document.querySelectorAll('[name="stackEntry"]:checked')].map(x=>x.value);await doRun(action==='pair-selected'?'pair-entries':'call-selected',{entryIds:ids,courtId:routeCourtId},action==='pair-selected'?'Partners kept together':'Selected group called');if(action==='call-selected')go('open','courts');return;}
    if(action==='unpair'){await doRun('unpair-entry',{id});return;}
    if(action==='matching'){await doRun('settings',{matching:target.dataset.value});return;}
    if(action==='court-toggle'){await doRun('court-status',{id,status:target.dataset.status});return;}
    if(action==='queue-action'){await doRun(action,{id,mode:target.dataset.mode,action:target.dataset.value});return;}
    if(action==='ready-all'){const e=s().open.find(e=>e.id===id);for(const pid of e.playerIds)await doRun('ready',{id,playerId:pid});return;}
    if(action==='pair-match'){pairMatchSheet(id);return;}
    if(action==='edit-open-lineup'){editCalledLineupSheet(id);return;}
    if(action==='swap-called-sides'){
      const form=target.form;
      for(const first of form.querySelectorAll('input[name^="side0player"]')){
        const second=form.elements[first.name.replace('side0','side1')];
        const previous=first.value;
        updateLineupSlot(first,second.value);
        updateLineupSlot(second,previous);
      }
      form.querySelector('[data-lineup-status]').textContent='Sides swapped.';
      return;
    }
    if(action==='clear-open-queue'){clearOpenQueueSheet(target.dataset.court||null);return;}
    if(action==='remove-queue-player'){removeQueuePlayerSheet(id);return;}
    if(action==='score'){scoreSheet(id);return;}
    if(action==='open-court-scoring'){openCourtScoringSheet(id);return;}
    if(action==='share-staff-score'){await shareStaffScoreSheet(id);return;}
    if(action==='copy-staff-score'){await navigator.clipboard.writeText(dialog.querySelector('#staff-scoring-link').value);notify('Staff scoring link copied');return;}
    if(action==='revoke-staff-score'){
      target.disabled=true;
      const result=dialog.querySelector('#staff-qr-result');
      await store.staffScoringInvite(id,true);
      staffInvites.delete(id);
      if(dialog.open&&result.isConnected)result.innerHTML=`<p>Scoring access revoked.</p>${btn('Generate scoring link','regenerate-staff-score',`data-id="${id}"`,'primary full')}`;
      return;
    }
    if(action==='regenerate-staff-score'){
      target.disabled=true;
      await renderStaffInvite(id,dialog.querySelector('#staff-qr-result'),true);
      return;
    }
    if(action==='rally'||action==='undo'){await doRun(action,{matchId:id,side:Number(target.dataset.side)});return;}
    if(action==='save-tracked'){await doRun('save-result',{matchId:id},store.role==='scorer'?undefined:'Result saved');if(dialog.open)closeSheet();return;}
    if(action==='report'||action==='edit-score'){reportSheet(id,action==='edit-score');return;}
    if(action==='clear-result'){await doRun('edit-result',{matchId:id,result:null},'Result cleared');closeSheet();return;}
    if(action==='release'){confirmSheet('Release this court?','This cancels the call and returns players to their queue positions. Live scoring will be discarded.','confirm-release',`data-id="${id}"`);return;}
    if(action==='confirm-release'){await doRun('cancel-match',{matchId:id},'Court released');closeSheet();return;}
    if(action==='player-left'){playerLeftSheet(id);return;}
    if(action==='no-show'){const m=s().matches.find(m=>m.id===id);formSheet('Mark a no-show','no-show-form',`<input type="hidden" name="matchId" value="${id}">${picker('absent','Absent player',m.sides.flatMap(side=>side.playerIds).map(id=>({value:id,label:player(s(),id).name})))}<p>The absent player’s entry is paused. Other players return to their original queue positions.</p>`,'Cancel call');return;}
    if(action==='finish-without'){
      const match=s().matches.find(game=>game.id===id);
      const note=match?.directPairing?'The game will be recorded as unscored. Checked-in players keep their queue places.':'The game will be recorded as unscored and the players will return to the back of the queue.';
      confirmSheet('Finish without a score?',note,'confirm-without',`data-id="${id}"`);return;
    }
    if(action==='confirm-without'){await doRun('save-result',{matchId:id,withoutScore:true},'Game completed');closeSheet();return;}
    if(action==='assign'){
      const match=s().matches.find(game=>game.id===id);
      const courts=match?availableMatchCourts(match.mode):[];
      if(!courts.length)throw new Error('No court is free for this tournament yet.');
      formSheet('Assign a court','assign-form',`<input type="hidden" name="matchId" value="${id}">${picker('courtId','Available court',courts.map(court=>({value:court.id,label:court.name})))}`,'Assign court');
      return;
    }
    if(action==='bracket-section'){
      bracketSection=target.dataset.value;
      chooseBracketRound(1,'[data-action="bracket-section"][aria-pressed="true"]');
      return;
    }
    if(action==='round-next'||action==='round-prev'){
      const active=main.querySelector('.bracket-round.current');
      const next=action==='round-next'?active?.nextElementSibling:active?.previousElementSibling;
      if(next?.dataset.round)chooseBracketRound(Number(next.dataset.round),`[data-action="${action}"]`);
      return;
    }
    if(action==='share'){await shareSheet(target.dataset.court?{courtId:target.dataset.court,mode}:null);return;}
    if(action==='create-invite'){
      target.disabled=true;
      if(store.live&&!navigator.onLine)throw new Error('Connect to the internet to create a shared check-in link.');
      const alert=dialog.querySelector('.form-error');
      if(alert)alert.textContent='';
      const role=target.dataset.role;
      const scope=target.dataset.court?{courtId:target.dataset.court,mode:target.dataset.mode}:null;
      const resultBox=dialog.querySelector('#share-result');
      const result=await store.invite(role,scope);
      const url=new URL('club.html',location.href);
      url.search=new URLSearchParams({live:store.live?'1':'0',role,invite:result.token});
      if(store.live)url.searchParams.set('session',store.clubId);
      else if(store.platformClub)url.searchParams.set('club',store.clubId);
      url.hash=role==='display'?'display/courts':`${scope?.mode||'open'}/courts`;
      const {toDataURL}=await import('../vendor/qrcode.js');const qr=await toDataURL(url.href,{width:280,margin:4,color:{dark:'#173f35',light:'#ffffff'}});
      const display=role==='display';
      const title=scope?s().courts.find(court=>court.id===scope.courtId)?.name||'Court check-in':s().session.title;
      const modeLabel=scope?modes[scope.mode]:display?'Court display':'Player check-in';
      const invitationType=scope?'court check-in':display?'read-only display':'player check-in';
      const instruction=!store.live?'Open the check-in link in this browser to preview.':scope?'Scan to check in to this court':display?'Scan to open the court display':'Scan to join this session';
      const printAttrs=`data-title="${esc(title)}" data-instruction="${esc(instruction)}" data-mode-label="${esc(modeLabel)}" data-expires-at="${esc(result.expires_at)}"`;
      if(dialog.open&&resultBox?.isConnected)resultBox.innerHTML=`<div class="qr-result">
        <img src="${qr}" alt="${store.live?'QR':'Local QR'} code for ${invitationType}" width="280" height="280">
        <p>${instruction}</p>
        <label for="invite-link">${scope?'Court check-in link':'Session link'}</label>
        <input id="invite-link" readonly value="${esc(url.href)}">
        <div class="qr-actions">
          ${store.live?btn(icon('download')+' Download print sign','download-qr-sign',printAttrs,'primary')
          :`<a class="btn primary" href="${esc(url.href)}" target="_blank" rel="noopener">Open check-in in new tab</a>`}
          ${btn('Copy link','copy-link','','secondary')}
        </div>
        <small>Expires ${formatDate(result.expires_at)} PHT.</small>
      </div>`;
      target.disabled=false;return;
    }
    if(action==='download-qr-sign'){await downloadQrSign(target);return;}
    if(action==='copy-link'){await navigator.clipboard.writeText(document.querySelector('#invite-link').value);notify('Link copied');return;}
    if(action==='revoke-invites'){await store.revokeInvites();staffInvites.clear();notify('Session links revoked');closeSheet();return;}
    if(action==='guest-ready'){await store.guest('ready',{});notify('You’re ready');return;}
    if(action==='guest-pause'){await store.guest('toggle-pause',{});return;}
    if(action==='guest-leave'){await store.guest('leave',{});return;}
  } catch(error) {showError(error);target.disabled=false;}
});
function showError(error) {
  const message=isConnectionError(error)?'Couldn’t reach Dill Next’s online service. Check your internet connection and try again.':error.message;
  const el=dialog.open?dialog.querySelector('.form-error'):document.querySelector('.form-error');
  if(el){el.textContent=message;el.tabIndex=-1;el.focus();}else notify(message,true);
}
document.addEventListener('submit',async event=>{
  event.preventDefault();
  const form=event.target, fields=new FormData(form), data=Object.fromEntries(fields), submit=form.querySelector('[type="submit"]');
  if(submit)submit.disabled=true;
  try {
    if(form.id==='signin-form'){await store.signIn(data.email,data.password);return;}
    if(form.id==='guest-form'){await store.guest('join',{name:data.name,skill:data.skill,partner:data.partner||''});return;}
    if(form.id==='player-results-form'&&organizer()){
      form.querySelector('.form-error').textContent='';
      await generatePlayerResults(form,data.resultsPlayer);
      return;
    }
    if(form.id==='add-player-form'){
      // One logical mutation keeps a new player and their check-in together.
      const before=store.version;
      await doRun('register-and-join',{name:data.name,skill:data.skill,partner:data.partner||'',mode:data.mode,courtId:data.courtId||null,eventId:data.pairingEventId},'Player added');
      if(data.pairingEventId)pairingBoard.keepDraftAfterAddingPlayer(data.pairingEventId,before);
    }
    if(form.id==='join-form')await doRun('join',{mode:data.mode,playerIds:[data.first,data.second].filter(Boolean)},'Players checked in');
    if(form.id==='move-court-form')await doRun('queue-action',{mode:data.mode,id:data.id,action:'move-court',courtId:data.courtId||null},'Queue updated');
    if(form.id==='pair-match-form'){
      const sides=[0,1].map(side=>[0,1].map(position=>{
        const slot=`side${side}player${position}`;
        return data[slot]==='new'?{name:data[slot+'Name'],skill:'Intermediate'}:data[slot];
      }));
      await doRun('book-pair-match',{courtId:data.courtId,sides},'Pair match booked. Start scoring from the court card.');
    }
    if(form.id==='called-lineup-form'){
      const sides=[0,1].map(i=>[...form.querySelectorAll(`input[name^="side${i}player"]`)].map(slot=>slot.value));
      await doRun('edit-open-lineup',{matchId:data.matchId,sides,serving:Number(data.serving)},'Called lineup updated');
    }
    if(form.id==='player-left-form'){
      const {matchId,playerId,replacementId,expectedStatus}=data;
      await doRun('open-player-left',{matchId,playerId,expectedStatus,replacementId:replacementId||undefined},
        replacementId?'Replacement added to the court':'Player removed and court released');
    }
    if(form.id==='clear-open-queue-form'){
      const courtId=data.courtId||null;
      await doRun('clear-open-queue',{courtId,entryIds:fields.getAll('entryId')},'Waiting and paused entries cleared');
      pairingBoard.discardDraft('open',courtId);
    }
    if(form.id==='remove-queue-player-form'){
      await doRun('queue-action',{mode:'open',id:data.entryId,action:'remove',playerIds:[data.playerId]},'Player removed from the queue');
    }
    if(form.id==='manage-courts-form'){
      await doRun('settings', {courts:data.courts});
      const count = s().courts.length;
      notify(`Court count saved. This session has ${count} ${count === 1 ? 'court' : 'courts'}.`);
      closeSheet();
      main.querySelector('[data-action="manage-courts"]')?.focus({preventScroll:true});
      return;
    }
    if(form.id==='settings-form')await doRun('settings',data,'Settings saved');
    if(form.id==='open-court-scoring-form')await doRun('open-court-scoring',{courtId:data.courtId,target:Number(data.target)},'Scoring rules saved');
    if(form.id==='tournament-scoring-form'){
      if(form.elements.playForThird)data.playForThird=data.playForThird==='true';
      await doRun('tournament-scoring',data,'Tournament settings saved');
    }
    if(form.id==='tournament-courts-form'){
      const courtIds=data.courtPolicy==='reserved'?fields.getAll('tournamentCourtId'):null;
      await doRun('tournament-courts',{eventId:data.eventId,courtIds},'Tournament courts updated');
    }
    if(form.id==='substitute-form')await doRun('substitute-player',data,'Substitute saved. Upcoming games updated.');
    if(form.id==='advance-playoffs-form'){await doRun('advance-playoffs',data,'Playoff bracket ready');bracketSection='Playoffs';round=1;poolFilter='all';roundFilter='all';go('tournament','bracket');}
    if(form.id==='event-form'){
      const courtIds=data.courtPolicy==='reserved'?fields.getAll('tournamentCourtId'):null;
      await doRun('new-tournament',{...data,courtIds,confirm:!!data.confirm,playForThird:data.playForThird==='true'},'Tournament created');
      go('tournament','entries');
    }
    if(form.id==='register-form')await doRun('register-entrant',{name:data.name,playerIds:[data.first,data.second].filter(Boolean)},'Entrant registered');
    if(form.id==='clear-entrants-form'){
      await doRun('clear-entrants',{eventId:data.eventId,entryIds:fields.getAll('entryId'),pairingPlayerIds:fields.getAll('pairingPlayerId'),discardDraw:data.discardDraw==='true'},'Tournament lineup cleared');
      pairingBoard.discardDraft('tournament',data.eventId);
      closeSheet();
      main.querySelector('[data-action="register"]')?.focus({preventScroll:true});
      return;
    }
    if(form.id==='start-score-form'){
      await doRun('start-score',{matchId:data.matchId,courtId:data.courtId,serving:Number(data.serving),right:[Number(data.right0||0),Number(data.right1||0)]});
      if(store.role!=='scorer'){scoringId=data.matchId;renderScoring(data.matchId);}
      return;
    }
    if(form.id==='report-form'){
      const match=s().matches.find(game=>game.id===data.matchId);
      await doRun(data.edit==='true'?'edit-result':'save-result',{matchId:data.matchId,result:[Number(data.a),Number(data.b)],requeue:match?.directPairing||!!data.requeue},'Result saved');
    }
    if(form.id==='assign-form')await doRun('assign-match',{matchId:data.matchId,courtId:data.courtId},'Court assigned');
    if(form.id==='no-show-form')await doRun('cancel-match',{matchId:data.matchId,absentId:data.absent},'Call cancelled; no-show paused');
    closeSheet();
  }catch(error){showError(error);}finally{if(submit)submit.disabled=false;}
});
setupComponents();
dialog.addEventListener('cancel',()=>{scoringId=null;document.body.classList.remove('modal-open');});
dialog.addEventListener('click',e=>{if(e.target===dialog){const r=dialog.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)closeSheet();}});
window.addEventListener('hashchange',()=>{if(location.hash!=='#main')readRoute();});
store.addEventListener('change',render);
const workspaceLaunch=document.querySelector('#workspace-launch');
function dismissWorkspaceLaunch(animate=false){
  if(!workspaceLaunch?.isConnected)return;
  workspaceLaunch.setAttribute('aria-hidden','true');
  if(!animate||window.matchMedia('(prefers-reduced-motion: reduce)').matches){
    workspaceLaunch.remove();
    return;
  }
  workspaceLaunch.classList.add('is-ready');
  const fade=workspaceLaunch.getAnimations().find(animation=>animation.animationName==='launch-dismiss');
  if(fade)fade.finished.then(()=>workspaceLaunch.remove(),()=>workspaceLaunch.remove());
  else workspaceLaunch.remove();
}
try {
  await store.init();
  readRoute();
  dismissWorkspaceLaunch(true);
  const url=new URL(location.href);
  if(url.searchParams.has('shareResults')&&organizer()){
    url.searchParams.delete('shareResults');
    history.replaceState(null,'',url);
    playerResultsSheet();
  }else if(url.searchParams.has('shareScore')&&organizer()){
    const matchId=url.searchParams.get('shareScore');
    url.searchParams.delete('shareScore');
    history.replaceState(null,'',url);
    await shareStaffScoreSheet(matchId).catch(showError);
  }else if(url.searchParams.has('share')&&organizer()){
    const courtId=url.searchParams.get('court');
    const kind=url.searchParams.get('playMode');
    for(const key of ['share','court','playMode'])url.searchParams.delete(key);
    history.replaceState(null,'',url);
    await shareSheet(courtId&&Object.hasOwn(modes,kind)?{courtId,mode:kind}:null);
  }
}catch(error){
  dismissWorkspaceLaunch();
  store.status='Setup needed';renderHeader();
  main.innerHTML=store.role==='scorer'
    ? `<section class="welcome"><h1>Couldn’t connect to staff scoring</h1><p>Check your connection and try again.</p>${btn('Try again','reload','','primary')}</section>`
    : store.token&&/expired|retired|revoked/i.test(error.message)
    ? `<section class="welcome"><h1>This link is unavailable.</h1><p>Ask the organizer for a current Open Play or Tournament QR code.</p>${btn('Open Play on this device','demo','','primary')}</section>`
    : `<section class="welcome"><h1>Connect to your session.</h1><p class="error">${isConnectionError(error)?'Check your internet connection to open a shared session.':esc(error.message)}</p><p>Try again, or start Open Play on this device.</p>${btn('Try again','reload','','primary')}${btn('Open Play on this device','demo','','secondary')}</section>`;
  document.querySelector('[data-action="reload"]')?.addEventListener('click',()=>location.reload());
}

document.addEventListener('change',event=>{if(event.target.name==='replacementId'){const fields=document.querySelector('#new-substitute');if(fields)fields.hidden=event.target.value!=='new';}});
