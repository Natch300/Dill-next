import {escapeHTML as esc,icon,initials} from './components.js';
import {busyPlayers} from './engine.js';
import {entryPlayers,queueEntries} from './court-queues.js';
import {formats,hasPlayoffs,tournamentStage} from './tournament.js';
import {newPairingRow,placePlayer,swapTeams,previewPairingBracket} from './pairing-model.js';

const draftKey=(kind,id)=>`${kind}:${id??'unassigned'}`;

export class PairingBoard{
  constructor({store,render,notify,confirmReload}){
    this.store=store;this.redraw=render;this.notify=notify;this.confirmReload=confirmReload;this.drafts=new Map();this.selected=null;this.search='';this.unplacedOnly=false;this.busy=false;this.reloading=false;this.view='table';this.section=null;
    this.mobileQuery=window.matchMedia('(max-width: 700px), (max-width: 900px) and (pointer: coarse)');
    this.mobilePage='players';
    this.rosterScroll=0;
    document.addEventListener('click',event=>this.click(event));
    document.addEventListener('input',event=>{
      if(event.target.matches('[data-pair-search]')){this.search=event.target.value;this.filterRoster();}
      if(event.target.matches('[data-pair-name]')){
        const row=this.draft?.rows.find(r=>r.id===event.target.dataset.pairName);
        if(row){
          row.name=event.target.value;
          this.draft.dirty=true;
          const caption=event.target.closest('details')?.querySelector('summary span');
          if(caption){
            caption.textContent=row.name||'Team options';
            const mobileCaption=caption.closest('.pair-team-row').querySelector('.pair-team-caption');
            mobileCaption.textContent=row.name;
            mobileCaption.hidden=!row.name;
          }
          this.updateDraftStatus();
        }
      }
    });
    document.addEventListener('change',event=>{
      if(event.target.matches('[data-pair-round-jump]'))this.scrollBracketTo(Number(event.target.value));
      if(event.target.matches('[data-pair-team-jump]')){
        const row=document.getElementById(`pair-team-${event.target.value}`);
        if(row){
          event.target.selectedIndex=0;
          row.scrollIntoView({block:'start',behavior:'instant'});
          row.querySelector('[data-pair-team]').focus({preventScroll:true});
        }
      }
    });
    document.addEventListener('dragstart',event=>{
      const el=event.target.closest('[data-pair-player],[data-pair-team]');
      if(!el||el.disabled||this.busy)return;
      if(this.mobileQuery.matches){event.preventDefault();return;}
      this.drag=this.pick(el);event.dataTransfer.setData('application/x-dill-pairing',JSON.stringify(this.drag));event.dataTransfer.effectAllowed='move';
    });
    document.addEventListener('dragover',event=>{
      const target=this.dropTarget(event.target);
      if(!target)return;
      event.preventDefault();
      event.dataTransfer.dropEffect='move';
      this.highlightDrop(target);
    });
    document.addEventListener('dragleave',event=>{
      const target=event.target.closest('[data-pair-slot],[data-pair-team]');
      if(target&&!target.contains(event.relatedTarget))target.classList.remove('drop-over');
    });
    document.addEventListener('drop',event=>{const target=this.dropTarget(event.target);if(!target)return;event.preventDefault();this.move(this.drag,target);this.endDrag();});
    document.addEventListener('dragend',()=>this.endDrag());
    // Touch dragging starts on the grip; tapping the card remains an alternative.
    document.addEventListener('pointerdown',event=>{
      if(this.mobileQuery.matches||event.pointerType!=='touch'||!event.target.closest('.pair-grip')||this.busy)return;
      const el=event.target.closest('[data-pair-player],[data-pair-team]');if(!el||el.disabled)return;
      event.preventDefault();this.drag=this.pick(el);this.touch={id:event.pointerId,x:event.clientX,y:event.clientY};
      this.ghost=document.createElement('div');
      this.ghost.className='pair-drag-ghost';
      this.ghost.setAttribute('aria-hidden','true');
      this.ghost.textContent=el.querySelector('strong')?.textContent||el.lastElementChild.textContent;
      document.body.append(this.ghost);
      this.positionGhost(event);
      this.scrollTouchDrag();
    },{passive:false});
    document.addEventListener('pointermove',event=>{if(this.touch?.id!==event.pointerId)return;event.preventDefault();this.positionGhost(event);},{passive:false});
    document.addEventListener('pointerup',event=>{if(this.touch?.id!==event.pointerId)return;const target=this.dropTarget(document.elementFromPoint(event.clientX,event.clientY));if(target)this.move(this.drag,target);this.suppressClickUntil=performance.now()+400;this.endDrag();});
    document.addEventListener('pointercancel',()=>{if(this.touch)this.endDrag();});
    document.addEventListener('keydown',event=>{
      if(event.key!=='Escape'||event.defaultPrevented||event.target.closest('dialog')||!this.selected&&!this.drag&&!this.mobileTarget)return;
      this.selected=null;
      this.mobileTarget=null;
      this.endDrag();
      this.refresh(this.mobileQuery.matches?`[data-pair-page="${this.mobilePage}"]`:undefined);
    });
    document.addEventListener('scroll',event=>{
      if(event.target.matches?.('.pair-bracket-scroll'))this.updateBracketNav(event.target);
    },{capture:true,passive:true});
    window.addEventListener('resize',()=>this.drawConnections());
  }
  pick(el){return el.dataset.pairTeam?{kind:'team',id:el.dataset.pairTeam}:{kind:'player',id:el.dataset.pairPlayer};}
  dropTarget(element){
    if(!this.drag||this.busy||this.stale)return null;
    const target=element?.closest(this.drag.kind==='team'?'[data-pair-team]':'[data-pair-slot]');
    return target&&!target.disabled?target:null;
  }
  highlightDrop(target){
    document.querySelectorAll('.drop-over').forEach(el=>{if(el!==target)el.classList.remove('drop-over');});
    target?.classList.add('drop-over');
  }
  positionGhost(event){if(this.ghost){this.touch.x=event.clientX;this.touch.y=event.clientY;this.ghost.style.left=event.clientX+12+'px';this.ghost.style.top=event.clientY-30+'px';}}
  scrollTouchDrag(){
    if(!this.touch)return;
    const {x,y}=this.touch,edge=64;
    if(y<edge||y>innerHeight-edge)window.scrollBy(0,y<edge?-10:10);
    const board=document.querySelector('.pair-bracket-scroll'),bounds=board?.getBoundingClientRect();
    if(bounds&&y>bounds.top&&y<bounds.bottom&&x>bounds.left&&x<bounds.right){if(x<bounds.left+edge||x>bounds.right-edge)board.scrollBy(x<bounds.left+edge?-10:10,0);}
    this.highlightDrop(this.dropTarget(document.elementFromPoint(x,y)));
    this.dragFrame=requestAnimationFrame(()=>this.scrollTouchDrag());
  }
  endDrag(){cancelAnimationFrame(this.dragFrame);this.drag=null;this.touch=null;this.ghost?.remove();this.ghost=null;document.querySelectorAll('.drop-over').forEach(el=>el.classList.remove('drop-over'));}
  allowedPlayers(){
    const s=this.store.state;
    if(this.kind==='tournament'){
      const t=s.tournament;
      const ids=new Set([...(t?.pairingPlayerIds??[]),...(t?.entrants??[]).flatMap(entryPlayers)]);
      return s.players.filter(player=>ids.has(player.id));
    }
    const waiting=new Set(queueEntries(s,'open',this.courtId).filter(entry=>entry.status==='waiting').flatMap(entryPlayers));
    const busy=busyPlayers(s);
    return s.players.filter(player=>waiting.has(player.id)&&!busy.has(player.id));
  }
  discardDraft(kind,id){
    const key=draftKey(kind,id);
    this.drafts.delete(key);
    if(this.key===key){
      this.selected=null;
      this.mobileTarget=null;
      this.mobileResult='';
    }
  }
  keepDraftAfterAddingPlayer(eventId,before){
    const key=draftKey('tournament',eventId);
    const draft=this.drafts.get(key);
    if(!draft?.dirty||draft.version!==before||this.store.version!==before+1)return;
    draft.version=this.store.version;
    if(this.key===key)this.refresh();
  }
  prepare(kind,courtId){
    this.kind=kind;const s=this.store.state,t=s.tournament;
    this.courtId=kind==='open'?courtId:null;
    const key=draftKey(kind,kind==='tournament'?t?.id:this.courtId);
    if(this.key!==key){
      this.selected=null;this.view='table';this.search='';this.unplacedOnly=false;
      this.mobilePage='players';this.rosterScroll=0;this.bracketScroll=0;this.mobileResult='';this.mobileTarget=null;
    }
    this.key=key;this.size=kind==='tournament'?(t?.division.includes('doubles')?2:1):s.settings.openSize/2;
    let draft=this.drafts.get(key);
    if(!draft||(!draft.dirty&&draft.version!==this.store.version)){
      const allowed=new Set(this.allowedPlayers().map(p=>p.id));
      const entries=kind==='tournament'?(t?.entrants||[]):queueEntries(s,'open',this.courtId).filter(e=>e.status==='waiting'&&e.playerIds.every(id=>allowed.has(id))).sort((a,b)=>a.arrived-b.arrived);
      const rows=entries.map(e=>({id:e.id,name:e.name===e.playerIds.map(id=>s.players.find(p=>p.id===id)?.name).join(' & ')?'':e.name,playerIds:[...e.playerIds,...Array(Math.max(0,this.size-e.playerIds.length)).fill(null)]}));
      while(rows.length<2)rows.push(newPairingRow(this.size));
      draft={version:this.store.version,rows,dirty:false};this.drafts.set(key,draft);
    }
    this.draft=draft;this.stale=draft.version!==this.store.version;
  }
  viewHTML(kind,courtId=null){
    this.prepare(kind,courtId);
    const tournament=this.store.state.tournament;
    const isTournament=kind==='tournament';
    if(isTournament&&!tournament)return `<section class="panel pair-event-empty">
      <div class="pair-empty-icon">${icon('trophy')}</div>
      <h2>Create your event first</h2>
      <p>Choose a format, arrange your teams, then preview the matchups.</p>
      <button class="btn primary" data-action="new-event">${icon('plus')} Create tournament</button>
    </section>`;
    if(isTournament&&tournament.status!=='registration')return this.substitutionHTML(tournament);

    const disabled=this.busy||this.stale;
    const players=this.allowedPlayers();
    const used=new Set(this.draft.rows.flatMap(row=>row.playerIds).filter(Boolean));
    const total=this.draft.rows.length;
    const complete=this.draft.rows.filter(row=>row.playerIds.every(Boolean)).length;
    const entryType=this.size===1?'entry':'team';
    const selectedPlayer=this.selected?.kind==='player'?players.find(player=>player.id===this.selected.id):null;
    const selectedTeam=this.selected?.kind==='team'?this.draft.rows.findIndex(row=>row.id===this.selected.id)+1:0;
    const targetPosition=this.mobileTarget?this.draft.rows.findIndex(row=>row.id===this.mobileTarget.rowId)+1:0;
    if(!targetPosition)this.mobileTarget=null;
    const selectionText=selectedPlayer
      ?`<strong>${esc(selectedPlayer.name)}</strong> · Choose a slot`
      :selectedTeam?`<strong>${this.size===1?'Entry':'Team'} ${selectedTeam}</strong> · Choose where to swap`
        :'Drag a player into a slot, or select a player and then tap a slot.';
    const mobileSelection=this.mobileTarget
      ?`<strong>${this.size===1?'Entry':'Team'} ${targetPosition}, slot ${this.mobileTarget.slot+1}</strong> · Choose a player`
      :selectionText;
    const saveLabel=this.busy&&!this.reloading?'Saving…':isTournament?'Save lineup':'Save partners to queue';

    return `<section class="pairing-workspace ${selectedPlayer?'has-selected-player':''} ${selectedTeam?'has-selected-team':''}" data-pair-mobile-page="${this.mobilePage}">
      <div class="pairing-heading">
        <div class="pair-title">
          <span class="pair-title-icon" aria-hidden="true">${icon(isTournament?'trophy':'people')}</span>
          <div><h2>${isTournament?'Lineup &amp; bracket planner':'Partner table'}</h2>
          ${isTournament?`<p>${esc(formats[tournament.format])} · ${esc(tournament.division)}</p>`:''}</div>
        </div>
        <div class="pairing-save">
          ${this.mobileNavHTML(isTournament)}
          <span class="pair-draft-status" role="status" data-pair-draft data-dirty="${this.draft.dirty}">${this.draftStatus()}</span>
          <button class="btn quiet pair-reload" data-pair-action="reload" aria-label="Reload saved lineup" title="Reload saved lineup" ${this.busy?'disabled':''}>${icon('refresh')} <span class="pair-reload-label">Reload saved lineup</span></button>
          <button class="btn primary" data-pair-action="save" aria-label="${saveLabel}" ${disabled?'disabled':''}>${icon('check')} <span class="pair-save-label">${saveLabel}</span><span class="pair-save-short" aria-hidden="true">${this.busy&&!this.reloading?'…':'Save'}</span></button>
          ${this.selected||this.mobileTarget?`<div class="pair-mobile-selection"><p role="status">${mobileSelection}</p><button class="btn quiet" type="button" data-pair-action="cancel-selection" aria-label="Clear selection">${icon('close')}</button></div>`:''}
          ${this.mobileResult?`<p class="pair-mobile-result" role="status">${icon('check')} <span>${esc(this.mobileResult)}</span></p>`:''}
        </div>
      </div>
      ${this.stale?'<div class="callout pair-warning" role="alert">The club changed while you were arranging players. Your draft is kept. Reload the saved lineup before making changes.</div>':''}
      <div class="pairing-layout">
        ${this.rosterHTML(players,used,disabled)}
        <div class="pairing-canvas" id="pair-canvas">
          <div class="pairing-toolbar">
            ${isTournament?`<div class="segmented pair-view-switch" aria-label="Board view">
              <button class="btn ${this.view==='table'?'selected':''}" data-pair-action="table" aria-pressed="${this.view==='table'}">${icon('people')} Partner table</button>
              <button class="btn ${this.view==='bracket'?'selected':''}" data-pair-action="bracket" aria-pressed="${this.view==='bracket'}">${icon('trophy')} Bracket preview</button>
            </div>`:`<div class="pair-canvas-heading"><h3>${this.size===1?'Singles lineup':'Doubles lineup'}</h3><p>${used.size} player${used.size===1?'':'s'} placed</p></div>`}
            ${this.view==='table'&&total>4?`<label class="pair-team-jump"><span class="sr-only">Jump to ${entryType}</span><select data-pair-team-jump><option value="">Find ${entryType}</option>${this.draft.rows.map((row,index)=>`<option value="${row.id}">${index+1}${row.name?' · '+esc(row.name):''}</option>`).join('')}</select></label>`:''}
            <button class="btn secondary pair-new-team" data-pair-action="add-row" ${disabled||total>=(isTournament?24:128)?'disabled':''}>${icon('plus')} Add ${entryType}</button>
          </div>
          <div class="pair-stage-summary">
            <div class="pair-selection">
              ${icon(this.selected?'check':'people')}<p role="status">${selectionText}</p>
              ${this.selected?`<button class="btn quiet" data-pair-action="cancel-selection">Clear selection</button>`:''}
            </div>
            <div class="pair-progress"><span><strong>${complete}/${total}</strong> ${this.size===1?'entries':'teams'} full</span><progress value="${complete}" max="${total||1}" aria-label="${complete} of ${total} ${this.size===1?'entries':'teams'} full"></progress></div>
          </div>
          ${this.view==='bracket'&&isTournament?this.bracketHTML():this.teamTableHTML()}
          <p class="pair-board-tip">${icon('check')} <span>${isTournament?'Save your lineup, then use Generate matches in Entrants. Select two team headers to swap their positions.':'Only waiting players can be rearranged. New pairs take the later partner’s queue time.'}</span></p>
        </div>
      </div>
    </section>`;
  }
  mobileNavHTML(isTournament){
    const pages=[['players','Players','people'],['teams',this.size===1?'Entries':'Teams','layout']];
    if(isTournament)pages.push(['bracket','Bracket','bracket']);
    return `<div class="pair-mobile-switch" role="group" aria-label="Pairing board view">
        ${pages.map(([page,label,glyph])=>`<button class="btn" type="button" data-pair-page="${page}" aria-controls="${page==='players'?'pair-roster':'pair-canvas'}" aria-pressed="${this.mobilePage===page}">${icon(glyph)} ${label}</button>`).join('')}
    </div>`;
  }
  draftStatus(){
    if(this.reloading)return 'Reloading lineup';
    if(this.busy)return 'Saving';
    if(this.stale)return 'Lineup needs reload';
    return this.draft.dirty?'Unsaved changes':'No pending changes';
  }
  updateDraftStatus(){
    const status=document.querySelector('[data-pair-draft]');
    const text=this.draftStatus();
    if(status){
      status.dataset.dirty=String(this.draft.dirty);
      if(status.textContent!==text)status.textContent=text;
    }
  }
  rosterHTML(players,used,disabled){
    return `<aside class="pairing-roster" id="pair-roster" aria-labelledby="pair-roster-title">
      <div class="pair-roster-heading">
        <div><h3 id="pair-roster-title">Player list</h3><p data-pair-count aria-live="polite">${players.length} available</p></div>
        <button class="btn secondary pair-add-player" data-action="add-player">${icon('plus')} Add player</button>
      </div>
      <label class="pair-search">
        <span class="sr-only">Find a player</span>
        ${icon('search')}
        <input type="search" data-pair-search value="${esc(this.search)}" placeholder="Search name or level">
      </label>
      <div class="pair-roster-filters" aria-label="Filter players">
        <button class="btn quiet" data-pair-action="show-all" aria-pressed="${!this.unplacedOnly}">All players</button>
        <button class="btn quiet" data-pair-action="show-unplaced" aria-pressed="${this.unplacedOnly}">Unplaced</button>
      </div>
      <p class="pair-mobile-help">Tap a player, then tap their slot.</p>
      <div class="pair-player-list">
        ${players.map(player=>this.rosterPlayerHTML(player,used.has(player.id),disabled)).join('')}
        <p class="pair-roster-empty" data-pair-empty></p>
      </div>
      <div class="pair-roster-foot"><strong>${icon('check')} ${used.size} placed</strong><span>${Math.max(0,players.length-used.size)} unplaced</span></div>
    </aside>`;
  }
  rosterPlayerHTML(player,placed,disabled){
    const selected=this.selected?.id===player.id;
    return `<button type="button" class="pair-player ${placed?'is-placed':''} ${selected?'is-selected':''}" draggable="${!disabled}"
        data-pair-player="${player.id}" data-search="${esc((player.name+' '+player.skill).toLowerCase())}" ${disabled?'disabled':''} aria-pressed="${selected}">
      <span class="pair-grip" aria-hidden="true">⠿</span>
      <span class="pair-avatar" aria-hidden="true">${initials(player.name)}</span>
      <span class="pair-player-name"><strong>${esc(player.name)}</strong><small>${esc(player.skill)}${placed?' · Placed':''}</small></span>
    </button>`;
  }
  substitutionHTML(tournament){
    const players=this.store.state.players;
    const busy=busyPlayers(this.store.state);
    return `<section class="panel pair-substitutions">
      <div class="section-title"><div><h2>Tournament teams</h2><p>Substitute a player for upcoming games.</p></div><a class="btn secondary" href="#tournament/bracket">View bracket</a></div>
      <div class="substitute-teams">${tournament.entrants.map(entry=>`<article class="pair-team-row">
        <div class="pair-sub-team-title"><h3>${esc(entry.name)}</h3>${entry.pool?`<span class="pair-placed">Pool ${esc(entry.pool)}</span>`:''}</div>
        <ul class="pair-sub-lineup">${entry.playerIds.map(id=>{
          const player=players.find(player=>player.id===id);
          return `<li><span class="pair-avatar" aria-hidden="true">${initials(player?.name||'')}</span><span>${esc(player?.name)}</span></li>`;
        }).join('')}</ul>
        ${entry.playerIds.some(id=>busy.has(id))?'<p class="pair-game-active">Finish or release the active game to substitute.</p>':''}
        <button class="btn primary" data-action="substitute" data-mode="tournament" data-id="${entry.id}">Substitute player</button>
      </article>`).join('')}</div>
    </section>`;
  }
  slotHTML(row,slot){
    const id=row.playerIds[slot],p=this.store.state.players.find(p=>p.id===id),disabled=this.busy||this.stale;
    const placing=this.selected?.kind==='player';
    const isSelected=placing&&this.selected.id===id;
    return `<div class="pair-slot-wrap">
      <button type="button" class="pair-slot ${id?'filled':''} ${isSelected?'is-selected':''}"
        data-pair-slot="${row.id}" data-slot="${slot}" ${id?`data-pair-player="${id}" draggable="${!disabled}"`:''} ${disabled?'disabled':''}
        aria-label="${esc(row.name||'Team '+(this.draft.rows.indexOf(row)+1))}, player ${slot+1}${p?': '+esc(p.name):', empty'}">
        ${p?`<span class="pair-grip" aria-hidden="true">⠿</span><span class="pair-avatar" aria-hidden="true">${initials(p.name)}</span>`:`<span class="pair-slot-icon">${icon('plus')}</span>`}
        <span class="pair-slot-label"><strong>${p?esc(p.name):`Player ${slot+1} slot`}</strong>
          <small class="pair-slot-drag-hint">${p?esc(p.skill):'Drop a name here'}</small>
          <small class="pair-slot-hint">${p?esc(p.skill):placing?'Tap to place':'Choose a player'}</small>
        </span>
      </button>
      ${id?`<button class="pair-clear" data-pair-action="clear" data-row="${row.id}" data-slot="${slot}" aria-label="Remove ${esc(p?.name||'player')} from this slot" ${disabled?'disabled':''}>${icon('close')}</button>`:''}
    </div>`;
  }
  teamHTML(row,index){
    const selected=this.selected?.kind==='team'&&this.selected.id===row.id;
    return `<button class="pair-team-heading ${selected?'is-selected':''}" data-pair-team="${row.id}" draggable="${!this.busy&&!this.stale}" ${this.busy||this.stale?'disabled':''}
        aria-label="Team position ${index+1}: ${esc(row.name||'Unnamed team')}" aria-pressed="${selected}">
      <span class="pair-grip" aria-hidden="true">⠿</span><span>${this.size===1?'Entry':'Team'} ${String(index+1).padStart(2,'0')}</span>
    </button>`;
  }
  teamTableHTML(){
    return this.draft.rows.length
      ?`<div class="pairing-table">${this.draft.rows.map((row,index)=>this.rowHTML(row,index)).join('')}</div>`
      :`<div class="pair-table-empty"><span class="pair-title-icon">${icon('people')}</span><h3>The lineup is empty</h3><p>Use Add ${this.size===1?'entry':'team'} above, then place players in the open slots.</p></div>`;
  }
  rowHTML(row,index){
    const count=row.playerIds.filter(Boolean).length;
    const disabled=this.busy||this.stale;
    return `<article class="pair-team-row" id="pair-team-${row.id}">
      <div class="pair-team-top">${this.teamHTML(row,index)}<span class="pair-placed ${count===this.size?'is-complete':''}" aria-label="${count} of ${this.size} players placed">${count}/${this.size}<span class="pair-placed-label">placed</span></span></div>
      <div class="pair-team-caption" ${row.name?'':'hidden'}>${esc(row.name)}</div>
      <div class="pair-slots">${row.playerIds.map((_,slot)=>this.slotHTML(row,slot)).join('')}</div>
      <details class="pair-team-options" data-pair-options="${row.id}">
        <summary aria-label="Options for ${this.size===1?'entry':'team'} ${index+1}">${icon('settings')} <span>${row.name?esc(row.name):'Team options'}</span> ${icon('chevron')}</summary>
        <div class="pair-team-settings">
          <label class="pair-team-name">${this.size===1?'Entry':'Team'} name <span>(optional)</span><input data-pair-name="${row.id}" maxlength="80" value="${esc(row.name)}" ${disabled?'disabled':''} placeholder="Use player names"></label>
          <button class="btn quiet small" data-pair-action="remove-row" data-row="${row.id}" ${disabled?'disabled':''}>Remove row</button>
        </div>
      </details>
    </article>`;
  }
  bracketHTML(){
    let preview;
    try{preview=previewPairingBracket(this.store.state.tournament,this.draft.rows,this.store.state.players);}catch(error){return `<div class="empty"><h3>Add the teams for this format</h3><p>${esc(error.message)}</p><p>Use Add team and the partner table, then return to this preview.</p></div>`;}
    const sections=[...new Set(preview.matches.map(m=>m.section))];if(!sections.includes(this.section))this.section=sections[0];
    const matches=preview.matches.filter(m=>m.section===this.section),rounds=[...new Set(matches.map(m=>m.round))].sort((a,b)=>a-b);
    const columns=rounds.map(round=>{
      const games=matches.filter(match=>match.round===round);
      const first=games[0];
      const stage=tournamentStage(preview.event,first,matches);
      const title=first.section==='Finals'?(first.resetOf?'Reset final':'Grand final'):preview.event.format!=='double'?({semifinal:'Semifinals',final:'Final'})[stage]:null;
      return {games,title:title||'Round '+round};
    });
    const content=columns.map(({games,title})=>{
      return `<section class="pair-bracket-round"><h3>${title}</h3>${games.map(m=>`<article class="pair-bracket-match${m.thirdPlace?' third-place-match':''}" data-preview-match="${m.id}" data-preview-label="${esc(m.label)}" data-preview-sources="${m.sources.map(source=>source.match).filter(Boolean).join(' ')}"><div class="row between"><strong class="match-label">${m.thirdPlace?icon('trophy'):''}${esc(m.label)}</strong><small>${esc(m.pool?'Pool '+m.pool:m.section)}</small></div>${m.sources.map(source=>{
      if(source.entrant){const row=this.draft.rows.find(r=>r.id===source.entrant);return `<div class="pair-bracket-side">${this.teamHTML(row,this.draft.rows.indexOf(row))}${row.playerIds.map((_,slot)=>this.slotHTML(row,slot)).join('')}</div>`;}
      if('entrant'in source)return '<div class="pair-bracket-future">Bye · advances automatically</div>';
      const previous=preview.matches.find(g=>g.id===source.match);
      return `<div class="pair-bracket-future">${source.outcome==='loser'?'Loser':'Winner'} of ${previous?esc((m.thirdPlace?'semifinal ':'')+previous.label):'previous match'}</div>`;
      }).join('<div class="pair-versus">vs</div>')}</article>`).join('')}</section>`;
    }).join('');
    return `<div class="pair-bracket-frame">
      <div class="pair-bracket-toolbar">
        <div class="pair-bracket-tabs" aria-label="Bracket sections">${sections.map(section=>`<button class="btn quiet" aria-pressed="${section===this.section}" data-pair-action="section" data-section="${esc(section)}">${esc(section)}</button>`).join('')}</div>
        ${columns.length>1?`<label class="pair-round-jump"><span class="sr-only">Jump to round</span><select data-pair-round-jump>${columns.map(({title},index)=>`<option value="${index}">${title}</option>`).join('')}</select></label>`:''}
        <div class="pair-bracket-nav" aria-label="Scroll bracket">
          <button class="btn quiet icon-btn" data-pair-action="bracket-prev" aria-label="Earlier rounds" disabled><span aria-hidden="true">&#8592;</span></button>
          <button class="btn quiet icon-btn" data-pair-action="bracket-next" aria-label="Later rounds" disabled><span aria-hidden="true">&#8594;</span></button>
        </div>
      </div>
      <p class="pair-bracket-hint">${hasPlayoffs(preview.event)||preview.event.format==='round'?'Moving a team updates all its scheduled games.':'Place players in the opening matches. Winners advance along the bracket.'}${hasPlayoffs(preview.event)?' Playoffs appear after the pool results are in.':''}${preview.event.playForThird&&hasPlayoffs(preview.event)?' The playoff draw includes a third-place match when at least four entrants qualify.':''}</p>
      <div class="pair-bracket-scroll" tabindex="0" aria-label="Bracket preview, scroll horizontally for later rounds"><div class="pair-bracket">${content}</div></div>
    </div>`;
  }
  filterRoster(){
    const list=document.querySelector('.pair-player-list');
    if(!list)return;
    const players=[...list.querySelectorAll('.pair-player[data-search]')];
    const search=this.search.toLowerCase().trim();
    for(const player of players){
      player.hidden=!player.dataset.search.includes(search)||(this.unplacedOnly&&player.classList.contains('is-placed'));
    }
    const visible=players.filter(player=>!player.hidden).length;
    const count=document.querySelector('[data-pair-count]');
    count.textContent=search||this.unplacedOnly?`${visible} of ${players.length} shown`:`${players.length} available`;
    const empty=list.querySelector('[data-pair-empty]');
    empty.hidden=visible>0;
    empty.textContent=players.length?'No players match these filters.':this.kind==='tournament'
      ?'No players in this lineup. Add a player or choose a saved player.'
      :'No waiting players in this queue. Add a player or check in a saved player.';
  }
  captureScroll(){
    if(!document.querySelector('.pairing-workspace'))return null;
    const roster=document.querySelector('.pair-player-list');
    const bracket=document.querySelector('.pair-bracket-scroll');
    if(roster?.getClientRects().length)this.rosterScroll=roster.scrollTop;
    if(bracket?.getClientRects().length)this.bracketScroll=bracket.scrollLeft;
    return {
      key:this.key,
      roster:this.rosterScroll,
      bracket:this.bracketScroll,
      teamOptions:[...document.querySelectorAll('[data-pair-options][open]')].map(details=>details.dataset.pairOptions),
      x:scrollX,
      y:scrollY
    };
  }
  restoreScroll(saved){
    if(!saved||saved.key!==this.key)return;
    const roster=document.querySelector('.pair-player-list'),bracket=document.querySelector('.pair-bracket-scroll');
    for(const details of document.querySelectorAll('[data-pair-options]')){
      details.open=saved.teamOptions.includes(details.dataset.pairOptions);
    }
    if(roster?.getClientRects().length)roster.scrollTop=saved.roster;
    if(bracket?.getClientRects().length)bracket.scrollLeft=saved.bracket;
    window.scrollTo({left:saved.x,top:saved.y,behavior:'instant'});
  }
  updateBracketNav(scroller=document.querySelector('.pair-bracket-scroll')){
    if(!scroller)return;
    const toolbar=scroller.closest('.pair-bracket-frame').querySelector('.pair-bracket-nav');
    const remaining=scroller.scrollWidth-scroller.clientWidth;
    toolbar.hidden=remaining<=2;
    toolbar.firstElementChild.disabled=scroller.scrollLeft<=1;
    toolbar.lastElementChild.disabled=scroller.scrollLeft>=remaining-1;
    const jump=scroller.closest('.pair-bracket-frame').querySelector('[data-pair-round-jump]');
    const columns=[...scroller.querySelectorAll('.pair-bracket-round')];
    if(jump&&this.mobileQuery.matches){
      const offsets=columns.map(column=>Math.min(remaining,column.offsetLeft));
      jump.value=String(offsets.reduce((closest,left,index)=>Math.abs(left-scroller.scrollLeft)<=Math.abs(offsets[closest]-scroller.scrollLeft)?index:closest,0));
    }
  }
  scrollBracketTo(index){
    const scroller=document.querySelector('.pair-bracket-scroll');
    const column=scroller?.querySelectorAll('.pair-bracket-round')[index];
    if(!column)return;
    scroller.scrollTo({left:column.offsetLeft,behavior:'instant'});
    if(this.mobileQuery.matches){
      const nav=scroller.closest('.pairing-workspace').querySelector('.pairing-save');
      const frame=scroller.closest('.pair-bracket-frame');
      const distance=frame.getBoundingClientRect().top-nav.getBoundingClientRect().height-12;
      if(distance>0)window.scrollBy({top:distance,behavior:'instant'});
    }
  }
  scrollBracket(direction){
    const scroller=document.querySelector('.pair-bracket-scroll');
    const column=scroller?.querySelector('.pair-bracket-round');
    if(!column)return;
    const gap=parseFloat(getComputedStyle(column.parentElement).columnGap)||0;
    const reduceMotion=window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    scroller.scrollBy({left:direction*(column.offsetWidth+gap),behavior:reduceMotion?'instant':'smooth'});
  }
  drawConnections(){
    const board=document.querySelector('.pair-bracket');
    if(!board?.getClientRects().length)return;
    board.querySelector('.pair-connectors')?.remove();
    const bounds=board.getBoundingClientRect(),matches=new Map([...board.querySelectorAll('[data-preview-match]')].map(el=>[el.dataset.previewMatch,el])),paths=[];
    for(const el of matches.values())for(const id of el.dataset.previewSources.split(' ').filter(Boolean)){
      const parent=matches.get(id);if(!parent)continue;const a=parent.getBoundingClientRect(),b=el.getBoundingClientRect();
      const x1=a.right-bounds.left,y1=a.top+a.height/2-bounds.top,x2=b.left-bounds.left,y2=b.top+b.height/2-bounds.top,middle=(x1+x2)/2;
      paths.push(`<path d="M ${x1} ${y1} H ${middle} V ${y2} H ${x2}"/>`);
    }
    board.insertAdjacentHTML('afterbegin',`<svg class="pair-connectors" width="${board.scrollWidth}" height="${board.scrollHeight}" aria-hidden="true">${paths.join('')}</svg>`);
    this.updateBracketNav();
  }
  refresh(focus){
    this.redraw();
    this.filterRoster();
    if(focus){
      const target=[...document.querySelectorAll(focus)].find(element=>element.getClientRects().length);
      target?.focus({preventScroll:true});
    }
  }
  async reloadSavedLineup(){
    const key=this.key;
    this.busy=true;
    this.reloading=true;
    this.refresh();
    try{
      await this.store.refresh();
      if(this.store.role!=='organizer')throw new Error('Reconnect to the organizer session before reloading the lineup.');
      this.drafts.delete(key);
      if(this.key===key){
        this.selected=null;
        this.mobileTarget=null;
        this.mobileResult='';
      }
      this.notify('Saved lineup reloaded');
    }finally{
      this.reloading=false;
      this.busy=false;
      this.refresh('[data-pair-action="reload"]');
    }
  }
  showMobilePane(page){
    this.mobilePage=page;
    if(page!=='players')this.view=page==='teams'?'table':'bracket';
    this.refresh(`[data-pair-page="${page}"]`);
    const root=document.querySelector('.pairing-workspace');
    const layout=root.querySelector('.pairing-layout').getBoundingClientRect();
    const nav=root.querySelector('.pairing-save').getBoundingClientRect();
    if(layout.top<nav.bottom)window.scrollBy({top:layout.top-nav.bottom,behavior:'instant'});
  }
  matchFocus(target,selector){
    const match=target.closest('[data-preview-label]');
    return match?`[data-preview-label="${CSS.escape(match.dataset.previewLabel)}"] ${selector}`:selector;
  }
  move(selection,target){
    if(!selection||!document.querySelector('.pairing-workspace')||this.busy||this.stale)return;
    try{
      if(selection.kind==='player'){
        if(!target.dataset.pairSlot)throw new Error('Drop the player into a player slot.');
        if(!this.allowedPlayers().some(p=>p.id===selection.id))throw new Error('This player is no longer available. Reload the lineup.');
        this.draft.rows=placePlayer(this.draft.rows,selection.id,target.dataset.pairSlot,Number(target.dataset.slot));
      }else{
        if(!target.dataset.pairTeam)throw new Error('Drop a team on another team heading to swap positions.');
        this.draft.rows=swapTeams(this.draft.rows,selection.id,target.dataset.pairTeam);
      }
      const focus=target.dataset.pairSlot
        ?`[data-pair-slot="${target.dataset.pairSlot}"][data-slot="${target.dataset.slot}"]`
        :`[data-pair-team="${target.dataset.pairTeam}"]`;
      if(this.mobileQuery.matches){
        const rowId=target.dataset.pairSlot||target.dataset.pairTeam;
        const position=this.draft.rows.findIndex(row=>row.id===rowId)+1;
        const label=this.size===1?'Entry':'Team';
        const player=this.store.state.players.find(p=>p.id===selection.id);
        this.mobileResult=selection.kind==='player'? `${player.name} placed in ${label.toLowerCase()} ${position}.` : `${label} moved to position ${position}.`;
      }
      this.draft.dirty=true;this.selected=null;this.mobileTarget=null;this.refresh(this.matchFocus(target,focus));
    }catch(error){this.notify(error.message,true);}
  }
  async click(event){
    if(performance.now()<(this.suppressClickUntil||0))return;
    const root=event.target.closest('.pairing-workspace');if(!root||this.busy)return;
    const action=event.target.closest('[data-pair-action]'),slot=event.target.closest('[data-pair-slot]'),team=event.target.closest('[data-pair-team]'),person=event.target.closest('[data-pair-player]');
    const mobile=this.mobileQuery.matches;
    const pane=event.target.closest('[data-pair-page]');
    if(event.target.closest('button:disabled'))return;
    try{
      if(pane&&mobile){this.showMobilePane(pane.dataset.pairPage);return;}
      if(action){const a=action.dataset.pairAction;
        if(a==='show-all'||a==='show-unplaced'){
          this.unplacedOnly=a==='show-unplaced';
          this.refresh(`[data-pair-action="${a}"]`);
          return;
        }
        if(a==='cancel-selection'){this.selected=null;this.mobileTarget=null;this.refresh(mobile?`[data-pair-page="${this.mobilePage}"]`:'[data-pair-search]');return;}
        if(a==='bracket-prev'||a==='bracket-next'){this.scrollBracket(a==='bracket-prev'?-1:1);return;}
        if(a==='reload'){
          if(this.draft.dirty)this.confirmReload();
          else await this.reloadSavedLineup();
          return;
        }
        if(a==='table'||a==='bracket'){
          this.view=a;
          this.mobilePage=a==='table'?'teams':'bracket';
          this.refresh(`[data-pair-action="${a}"]`);
          return;
        }
        if(a==='section'){
          this.section=action.dataset.section;
          this.refresh('[data-pair-action="section"][aria-pressed="true"]');
          document.querySelector('.pair-bracket-scroll').scrollLeft=0;
          return;
        }
        if(this.stale)throw new Error('Reload the saved lineup before making changes.');
        this.mobileResult='';
        if(a==='add-row')this.draft.rows.push(newPairingRow(this.size));
        if(a==='remove-row')this.draft.rows=this.draft.rows.filter(r=>r.id!==action.dataset.row);
        if(a==='clear')this.draft.rows.find(r=>r.id===action.dataset.row).playerIds[Number(action.dataset.slot)]=null;
        if(a==='save'){
          const rows=this.draft.rows.filter(row=>row.playerIds.some(Boolean));
          if(this.kind==='tournament'&&this.draft.rows.some(row=>row.playerIds.some(id=>!id)))throw new Error('Fill every partner slot, or remove empty and incomplete rows.');
          if(!rows.length)throw new Error('Place at least one player before saving.');
          if(this.draft.version!==this.store.version)throw new Error('The club changed. Reload the saved lineup first.');
          const kind=this.kind,key=this.key,eventId=this.store.state.tournament?.id;
          this.busy=true;this.refresh();
          try{await this.store.run(kind==='open'?'save-open-pairings':'set-tournament-lineup',{eventId,courtId:this.courtId,rows:rows.map(row=>({...row,playerIds:row.playerIds.filter(Boolean)}))});this.drafts.delete(key);this.selected=null;this.mobileTarget=null;this.notify(kind==='open'?'Partners saved to the queue':'Lineup saved. Generate matches when you are ready.');}
          finally{this.busy=false;this.refresh();}return;
        }
        this.draft.dirty=true;this.refresh();return;
      }
      if(this.stale)return;
      if(slot&&this.selected?.kind==='player'&&(!mobile||this.selected.id!==slot.dataset.pairPlayer)){this.move(this.selected,slot);return;}
      if(mobile&&slot&&!person&&!this.selected){
        const match=slot.closest('[data-preview-label]')?.dataset.previewLabel;
        this.mobileTarget={rowId:slot.dataset.pairSlot,slot:Number(slot.dataset.slot),page:this.mobilePage,match,section:this.section};
        this.mobileResult='';
        this.showMobilePane('players');
        return;
      }
      if(team&&this.selected?.kind==='team'&&this.selected.id!==team.dataset.pairTeam){this.move(this.selected,team);return;}
      const pick=team||person;
      if(pick){
        const next=this.pick(pick);
        const target=this.mobileTarget;
        if(mobile&&target&&pick.classList.contains('pair-player')){
          if(target.match)this.section=target.section;
          this.showMobilePane(target.page);
          const slotSelector=`[data-pair-slot="${target.rowId}"][data-slot="${target.slot}"]`;
          const selector=target.match?`[data-preview-label="${CSS.escape(target.match)}"] ${slotSelector}`:slotSelector;
          const destination=document.querySelector(selector);
          if(destination){
            this.move(next,destination);
            document.querySelector(selector)?.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});
            return;
          }
        }
        this.mobileTarget=null;
        this.selected=this.selected?.kind===next.kind&&this.selected.id===next.id?null:next;
        this.mobileResult='';
        if(mobile&&this.selected&&pick.classList.contains('pair-player')){this.showMobilePane('teams');return;}
        const focus=slot
          ?`[data-pair-slot="${slot.dataset.pairSlot}"][data-slot="${slot.dataset.slot}"]`
          :`[data-${next.kind==='team'?'pair-team':'pair-player'}="${next.id}"]`;
        this.refresh(this.matchFocus(pick,focus));
      }
    }catch(error){this.notify(error.message,true);}
  }
}
