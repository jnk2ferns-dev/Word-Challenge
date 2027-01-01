const testMode=new URLSearchParams(location.search).get('test')==='1';
const sessionSuffix=testMode?'_test':'';
const endpointPrefix=testMode?'/test':'';
let view=new URLSearchParams(location.search).get('view')||'host';
const reviewMode=view==='review';
let state=null,playerId=localStorage.getItem('qm_player'+sessionSuffix)||'',playerToken=localStorage.getItem('qm_token'+sessionSuffix)||'',hostKey=sessionStorage.getItem('qm_host')||'',selected='',submittedFor=-1,lastResult=-1,submittingAnswer=false,joiningQuiz=false;
let hostAuthenticated=false,hostLoginPending=false,hostLoginError='';
const el=document.getElementById('app');
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function setView(v){document.querySelectorAll('.quiz-full-bleed-guide').forEach(n=>n.remove());if(v==='player'){stopAllQuizAudio()}view=v;history.replaceState(null,'','?view='+v+(testMode?'&test=1':''));document.body.classList.toggle('screen-mode',v==='screen');document.body.classList.toggle('player-mode',v==='player');if(v==='host'&&hostKey&&!hostAuthenticated&&!hostLoginPending&&!hostPreviewMode)verifyHostLogin(hostKey,false);render()}
async function launchSlideshow(){
 // Fullscreen requires a direct tap/click in supported browsers.
 try{
  unlockAudio();
  if(document.documentElement.requestFullscreen){await document.documentElement.requestFullscreen({navigationUI:'hide'});}
  else if(document.documentElement.webkitRequestFullscreen){document.documentElement.webkitRequestFullscreen();}
  else{document.getElementById('slideshow-help')?.classList.remove('hidden');return}
  document.body.classList.add('slideshow-playing');
 }catch(e){
  document.getElementById('slideshow-help')?.classList.remove('hidden');
 }
 render();
}
function exitSlideshow(){if(document.fullscreenElement&&document.exitFullscreen)document.exitFullscreen();document.body.classList.remove('slideshow-playing');render()}
document.body.classList.toggle('screen-mode',view==='screen'||reviewMode);
document.body.classList.toggle('review-mode',reviewMode);
document.body.classList.toggle('player-mode',view==='player');
document.body.classList.toggle('test-big-screen',testMode&&view==='screen');
document.addEventListener('fullscreenchange',()=>{document.body.classList.toggle('slideshow-playing',!!document.fullscreenElement);if(state)render()});

async function api(b){const r=await fetch(endpointPrefix+'/api',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b)});const j=await r.json();if(!r.ok)throw Error(j.error||'Request failed');return j}
async function host(op,extra={}){if(!hostAuthenticated){render();return}if(soundEnabled&&audioContext?.state!=='running')audioContext?.resume().catch(()=>{});try{await api({op,hostKey,...extra})}catch(e){alert(e.message);if(e.message==='Incorrect host key'){sessionStorage.removeItem('qm_host');stopAllQuizAudio();hostKey='';hostAuthenticated=false;hostLoginError='Incorrect Host password. Please enter the password for this quiz service.';render()}}}
let audioContext=null,soundEnabled=false,lastTickKey='',victoryPlayedFor=null;
const wordTracks={opening:'wc11-opening.mp3',reveal:'wc11-reveal.mp3',finale:'wc11-finale.mp3',categories:[null,'wc11-category-1.mp3','wc11-category-2.mp3','wc11-category-3.mp3','wc11-category-4.mp3'],questions:[null,'wc11-question-1.mp3','wc11-question-2.mp3','wc11-question-3.mp3','wc11-question-4.mp3']};
const trackLoads=new Map();
let activeMusic=null,musicGeneration=0,desiredMusicKey='',victorySource=null;
let pendingMusicKey='',musicResumePending=false,musicRetryAt=0;
const fadingMusic=new Set();
function audioAllowed(){return view==='screen'||reviewMode||(view==='host'&&!hostPreviewMode&&hostAuthenticated&&!!hostKey)}
// Build a native loop region with a sample-level equal-power end/start crossfade.
// The original opening plays once, then loopStart skips the already mixed-in head.
// No setInterval restart is needed, even with extended question timers.
function prepareWordLoop(buffer,filename){
 if(filename===wordTracks.reveal)return {buffer,loopStart:0,loopEnd:buffer.duration};
 const rate=buffer.sampleRate,trim=filename===wordTracks.finale?Math.min(1.05,buffer.duration/10):0;
 const end=Math.max(2,Math.min(buffer.length,Math.round((buffer.duration-trim)*rate)));
 const overlap=Math.max(2,Math.min(Math.floor(end/8),Math.round(3*rate)));
 if(end<=overlap*2)return {buffer,loopStart:0,loopEnd:buffer.duration};
 for(let ch=0;ch<buffer.numberOfChannels;ch++){
  const samples=buffer.getChannelData(ch);
  for(let n=0;n<overlap;n++){
   const theta=(n/(overlap-1))*Math.PI/2;
   const at=end-overlap+n;
   samples[at]=samples[at]*Math.cos(theta)+samples[n]*Math.sin(theta);
  }
 }
 return {buffer,loopStart:overlap/rate,loopEnd:end/rate};
}
function loadWordTrack(filename){
 if(trackLoads.has(filename))return trackLoads.get(filename);
 const p=fetch('/'+encodeURIComponent(filename)).then(r=>{if(!r.ok)throw Error('Audio HTTP '+r.status+' '+filename);return r.arrayBuffer()}).then(b=>audioContext.decodeAudioData(b)).then(buffer=>prepareWordLoop(buffer,filename)).catch(e=>{if(trackLoads.get(filename)===p)trackLoads.delete(filename);throw e});
 trackLoads.set(filename,p);return p;
}
function unlockAudio(){
 if(!audioAllowed())return false;
 try{
  audioContext=audioContext||new(window.AudioContext||window.webkitAudioContext)();
  soundEnabled=true;
  audioContext.resume().then(()=>{if(soundEnabled)syncMusic()}).catch(e=>console.warn('Audio unlock failed',e));
  return true;
 }catch(e){return false}
}
function enableSound(){if(!audioAllowed())return;if(!unlockAudio()){alert('Sound unavailable on this device');return}syncMusic();render()}
function currentMusicRound(){return Math.max(1,Math.min(4,Number(state?.question?.round||state?.sectionRound)||1))}
function desiredMusic(){
 if(!state||!soundEnabled||!audioAllowed())return null;
 const round=currentMusicRound();
 if(state.phase==='lobby')return {key:'dashboard:'+state.pin,file:wordTracks.opening,starter:true};
 if(state.phase==='section')return {key:'category:'+state.pin+':'+round,file:wordTracks.categories[round],starter:true};
 if(state.phase==='finished')return {key:'finale:'+state.pin,file:wordTracks.finale,finale:true};
 if(state.phase==='question')return {key:'question:'+state.pin+':'+state.index+':'+state.endsAt,file:wordTracks.questions[round]};
 if(state.phase==='results')return {key:'result:'+state.pin+':'+state.index,file:wordTracks.reveal,reveal:true};
 return null;
}
function warmUpcoming(current){
 const r=currentMusicRound(),nextCategory=r<4?wordTracks.categories[r+1]:wordTracks.finale;
 const files=state?.phase==='lobby'?[wordTracks.categories[1],wordTracks.questions[1],wordTracks.reveal]:
 state?.phase==='section'?[wordTracks.questions[r],wordTracks.reveal,nextCategory]:
 state?.phase==='question'?[wordTracks.reveal,nextCategory,wordTracks.questions[r]]:
 state?.phase==='results'?[wordTracks.questions[r],nextCategory,r<4?wordTracks.questions[r+1]:wordTracks.finale]:[wordTracks.opening];
 // Retain the active and upcoming decoded buffers only, to limit mobile memory.
 const keep=new Set([current,...files]);for(const name of trackLoads.keys())if(!keep.has(name))trackLoads.delete(name);
 for(const file of new Set(files))if(file&&file!==current)loadWordTrack(file).catch(e=>console.warn('Audio preload failed',e));
}
function remainingSeconds(){return state?.phase==='question'&&state.endsAt?Math.max(0,Math.ceil((state.endsAt-Date.now())/1000)):Infinity}
// Calibrated from the eleven deployed MP3s (integrated ITU-R BS.1770 loudness).
// All music targets -22.5 LUFS; reveal targets -23 LUFS to avoid an abrupt jump.
// Values are total linear gains; the existing master envelope provides fades.
const TRACK_PLAYBACK_GAIN={"wc11-opening.mp3":0.30796,"wc11-reveal.mp3":0.28445,"wc11-finale.mp3":0.35727,"wc11-category-1.mp3":0.36433,"wc11-question-1.mp3":0.27958,"wc11-category-2.mp3":0.33612,"wc11-question-2.mp3":0.34794,"wc11-category-3.mp3":0.33729,"wc11-question-3.mp3":0.31477,"wc11-category-4.mp3":0.28087,"wc11-question-4.mp3":0.34002};
const MUSIC_MASTER_GAIN=.36, COUNTDOWN_DUCK=.38, COUNTDOWN_TICK_GAIN=.0580054;
function musicLevel(){return state?.phase==='question'&&remainingSeconds()<=10?COUNTDOWN_DUCK:1}
function disposeMusic(music){
 if(!music)return;fadingMusic.delete(music);
 try{music.source.stop()}catch(e){}try{music.source.disconnect();music.master.disconnect();music.output.disconnect()}catch(e){}
}
function fadeStopMusic(seconds=.55){
 const music=activeMusic;activeMusic=null;
 if(!music)return;
 if(seconds<=0){disposeMusic(music);return}
 const t=audioContext.currentTime;fadingMusic.add(music);
 try{const g=music.master.gain;if(g.cancelAndHoldAtTime)g.cancelAndHoldAtTime(t);else{g.cancelScheduledValues(t);g.setValueAtTime(g.value,t)}g.linearRampToValueAtTime(0,t+seconds)}catch(e){}
 try{music.source.stop(t+seconds+.04)}catch(e){}
 setTimeout(()=>disposeMusic(music),Math.ceil((seconds+.12)*1000));
}
let lastPlayedRevealKey='';
function syncMusic(){
 if(!soundEnabled||!audioAllowed()||!audioContext)return;
 const wanted=desiredMusic(),key=wanted?.key||'';
 if(wanted?.reveal&&key===lastPlayedRevealKey)return;
 if(!wanted?.reveal)lastPlayedRevealKey='';
 if(key===desiredMusicKey&&(pendingMusicKey===key||activeMusic?.key===key||!wanted))return;
 desiredMusicKey=key;pendingMusicKey=key;const generation=++musicGeneration;
 if(!wanted){fadeStopMusic();return}
 if(victorySource){try{victorySource.stop()}catch(e){}victorySource=null}victoryPlayedFor=null;
 // Keep the outgoing track alive until the incoming one is decoded, then overlap
 // their fade-out and fade-in. Cached upcoming tracks transition immediately.
 loadWordTrack(wanted.file).then(loop=>{
  if(generation!==musicGeneration||!soundEnabled||desiredMusic()?.key!==key)return;
  const ctx=audioContext,master=ctx.createGain(),output=ctx.createGain(),src=ctx.createBufferSource(),t=ctx.currentTime;
  const transition=activeMusic?.key?.startsWith('question:')&&wanted.reveal?0.25:0.55;
  output.gain.value=(TRACK_PLAYBACK_GAIN[wanted.file]??.30)/MUSIC_MASTER_GAIN;
  src.buffer=loop.buffer;src.loop=!wanted.reveal;if(src.loop){src.loopStart=loop.loopStart;src.loopEnd=loop.loopEnd;}
  src.connect(master).connect(output).connect(ctx.destination);
  master.gain.setValueAtTime(0,t);master.gain.linearRampToValueAtTime(MUSIC_MASTER_GAIN*musicLevel(),t+transition);
  src.start(t);
  fadeStopMusic(transition);
  activeMusic={key,file:wanted.file,buffer:loop.buffer,master,output,source:src};pendingMusicKey='';
  if(wanted.reveal){lastPlayedRevealKey=key;const music=activeMusic;src.onended=()=>{if(activeMusic===music){activeMusic=null;disposeMusic(music)}};}
  warmUpcoming(wanted.file);
 }).catch(e=>{if(generation===musicGeneration){pendingMusicKey='';desiredMusicKey='';musicRetryAt=Date.now()+500;console.warn('Word Challenge soundtrack unavailable',e)}});
}
function note(freq,t,dur,gain=.035,type='sine'){
 if(!audioAllowed()||!soundEnabled||!audioContext||audioContext.state!=='running')return;
 const c=audioContext,o=c.createOscillator(),g=c.createGain();o.type=type;o.frequency.setValueAtTime(freq,t);
 g.gain.setValueAtTime(.0001,t);g.gain.exponentialRampToValueAtTime(gain,t+.015);g.gain.setValueAtTime(gain,t+Math.max(.03,dur-.06));g.gain.exponentialRampToValueAtTime(.0001,t+dur);o.connect(g).connect(c.destination);o.start(t);o.stop(t+dur+.01);
}
function playVictoryOnce(){syncMusic()}
function playCorrectAnswer(){syncMusic()}
function startSuspense(){syncMusic()}
function stopSuspense(immediate=false){desiredMusicKey='';pendingMusicKey='';++musicGeneration;fadeStopMusic(immediate?0:.55);if(immediate)for(const music of [...fadingMusic])disposeMusic(music)}
function stopAllQuizAudio(){soundEnabled=false;stopSuspense(true);if(victorySource){try{victorySource.stop()}catch(e){}victorySource=null}if(audioContext)audioContext.suspend().catch(()=>{})}
function playTick(sec){
 if(!audioAllowed()||!soundEnabled||!audioContext||sec<1||sec>10)return;
 const t=audioContext.currentTime;
 if(activeMusic?.key?.startsWith('question:')){const g=activeMusic.master.gain;g.cancelScheduledValues(t);g.setTargetAtTime(MUSIC_MASTER_GAIN*COUNTDOWN_DUCK,t,.045)}
 note(690,t+.01,.095,COUNTDOWN_TICK_GAIN,'triangle');
}
function soundControl(){return ''}
function hostSoundControl(){return soundEnabled?'<button type="button" class="host-audio-toggle audio-on" onclick="stopAllQuizAudio();render()" aria-pressed="true">🔇 Mute Sound</button>':'<button type="button" class="host-audio-toggle" onclick="enableSound()" aria-pressed="false">🔊 Enable Sound</button>'}
let glowId=0;
function animatedBorder(mobile=false){const id='dotSoftGlow-'+(++glowId);return '<svg class="travel-outline'+(mobile?' participant-glow':'')+'" viewBox="0 0 1000 240" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><defs><radialGradient id="'+id+'"><stop offset="0%" stop-color="#f5fffa" stop-opacity=".98"/><stop offset="28%" stop-color="#c9fff4" stop-opacity=".83"/><stop offset="65%" stop-color="#a1f8e8" stop-opacity=".32"/><stop offset="100%" stop-color="#a1f8e8" stop-opacity="0"/></radialGradient></defs><path class="orbit-path" d="M100 3 L900 3 L997 120 L900 237 L100 237 L3 120 Z" fill="none" stroke="none"/><g class="orbit-dot"><circle r="26" fill="url(#'+id+')"/><circle r="5" fill="#f7fffb"/></g></svg>'}
let glowFrame=0,glowStart=0;
function positionGlow(timestamp){
 if(!glowStart)glowStart=timestamp;
 const dots=document.querySelectorAll('.travel-outline');
 if(dots.length){
  const fraction=((timestamp-glowStart)%5000)/5000;
  dots.forEach(svg=>{try{const path=svg.querySelector('.orbit-path'),dot=svg.querySelector('.orbit-dot');if(!path||!dot)return;const length=path.getTotalLength(),pt=path.getPointAtLength(fraction*length);let scale='';if(svg.classList.contains('participant-glow')){const w=svg.clientWidth,h=svg.clientHeight;if(w>0&&h>0){const unit=w/1000;const pixelRadius=Math.min(10,26*unit);const radiusScale=pixelRadius/26;scale=' scale('+(radiusScale*1000/w).toFixed(5)+' '+(radiusScale*240/h).toFixed(5)+')'}}dot.setAttribute('transform','translate('+pt.x.toFixed(3)+' '+pt.y.toFixed(3)+')'+scale)}catch(e){/* keep the shared animation running */}});
 }
}
function animateGlow(timestamp){positionGlow(timestamp);glowFrame=requestAnimationFrame(animateGlow)}
function startGlow(){positionGlow(performance.now());if(!glowFrame&&typeof requestAnimationFrame==='function')glowFrame=requestAnimationFrame(animateGlow)}
function questionFontSize(prompt){const len=String(prompt||'').length;return len>185?19:len>145?21:len>110?23:len>82?25:29}
/* Wrap Word Challenge 4 at its current font size using the usable width of each
   line of the original six-sided shape. Never resize the hex or the font. */
function fitTriviaFourText(node,shape){
 if(!node||!shape)return;
 const raw=node.dataset.triviaFourText||(node.dataset.triviaFourText=node.textContent.trim());
 node.style.removeProperty('line-height');node.style.removeProperty('letter-spacing');
 node.style.removeProperty('overflow-y');node.style.removeProperty('max-height');node.style.removeProperty('width');
 node.textContent=raw;
 const style=getComputedStyle(node),size=parseFloat(style.fontSize),w=shape.clientWidth,h=shape.clientHeight;
 if(!size||!w||!h)return;
 const ctx=document.createElement('canvas').getContext('2d');
 if(!ctx)return;
 ctx.font=style.fontWeight+' '+size+'px '+style.fontFamily;
 const words=raw.split(/\s+/),N=words.length;
 let chosen=null;
 // Prefer ordinary tracking and the normal line spacing; only tighten
 // spacing when necessary for the longer questions on narrow screens.
 outer:for(const tracking of [0,-.01,-.02,-.035,-.05]){
  const widths=Array.from({length:N},(_,i)=>Array.from({length:N-i},(_,j)=>{
   const t=words.slice(i,i+j+1).join(' ');
   return ctx.measureText(t).width+Math.max(0,t.length-1)*tracking*size;
  }));
  for(const ratio of [1.08,1.04,1,.97,.94,.92]){
   const lineHeight=size*ratio;
   for(let count=1;count<=N&&count*lineHeight<=h-4;count++){
    // The flat top and bottom are 80% of the shape width; middle is 100%.
    const available=Array.from({length:count},(_,i)=>{
     const distance=Math.abs(i-(count-1)/2)*lineHeight+size*.5;
     const polygon=w*(1-.2*Math.min(1,distance/(h/2)))-8;
     return Math.min(polygon,node.clientWidth-2);
    });
    const memo=new Map();
    function find(line,start){
     if(line===count)return start===N?{cost:0,lines:[]}:null;
     if(N-start<count-line)return null;
     const key=line+':'+start;if(memo.has(key))return memo.get(key);
     let best=null;
     for(let end=start+1;end<=N-(count-line-1);end++){
      const measured=widths[start][end-start-1];
      if(measured>available[line])break;
      const rest=find(line+1,end);if(!rest)continue;
      const orphanPenalty=(count>1&&end-start===1)?(line===count-1 ? .28 : .12):0;
      const cost=Math.pow((available[line]-measured)/available[line],2)+orphanPenalty+rest.cost;
      if(!best||cost<best.cost)best={cost,lines:[words.slice(start,end).join(' '),...rest.lines]};
     }
     memo.set(key,best);return best;
    }
    const result=find(0,0);
    if(result){chosen={lines:result.lines,lineHeight,tracking};break outer;}
   }
  }
 }
 if(chosen){
  node.style.setProperty('line-height',chosen.lineHeight+'px','important');
  node.style.setProperty('letter-spacing',chosen.tracking*size+'px','important');
  const frag=document.createDocumentFragment();
  chosen.lines.forEach((line,i)=>{if(i)frag.appendChild(document.createTextNode('\n'));const span=document.createElement('span');span.className='trivia-four-line';span.textContent=line;frag.appendChild(span)});
  node.replaceChildren(frag);
 }else{
  // An exceptionally small viewport may not physically fit every word.
  // Keep the original font and hexagon, and make the text readable by scrolling.
  node.style.setProperty('line-height','1','important');
  node.style.setProperty('width','80%','important');
  node.style.setProperty('max-height',Math.max(1,h-8)+'px','important');
  node.style.setProperty('overflow-y','auto','important');
 }
}
function fitQuestionText(){
 // Fixed, consistent font on every question and answer slide. Scale only
 // with the overall stage (iPad, TV, laptop), never with question length.
 const slides=document.querySelectorAll('.ppt-stage');
 slides.forEach(stage=>{
  const scale=Math.max(.1,stage.clientWidth/1100);
  const size=31*scale;
  stage.querySelectorAll('.question-copy').forEach(n=>{
   const triviaFour=!!n.closest('.trivia-four-prompt');
   n.style.fontSize=(triviaFour?Math.max(1,size-4/3):size).toFixed(2)+'px';
   n.style.lineHeight='1.08';
   n.style.textAlign='center';
   const shape=n.closest('.trivia-four-prompt');if(shape)fitTriviaFourText(n,shape);
  });
 });
}
function fitRibbonCaptions(){document.querySelectorAll('.ribbon-caption span').forEach(n=>n.style.removeProperty('transform'))}
function fitHostQuestion(){document.querySelectorAll('[data-fit-host]').forEach(n=>{let size=testMode?56:48;n.style.fontSize=size+'px';const parent=n.closest('.host-content');const allowance=parent?Math.max(105,parent.clientHeight*.52):280;while(size>22&&(n.scrollHeight>allowance||n.scrollWidth>n.clientWidth+2)){size-=2;n.style.fontSize=size+'px'}if(n.dataset.questionRound==='4')n.style.fontSize=Math.max(1,size-4/3).toFixed(2)+'px'})}
function confetti(){let pieces='';const colors=['#f1792c','#fff','#ffd54b','#086b59','#ed3434','#1878ff'];for(let i=0;i<76;i++){const x=(i*37.37)%100,delay=((i*13)%35)/10,duration=3+((i*7)%24)/10;pieces+='<i style="--x:'+x+'%;--delay:'+delay+'s;--speed:'+duration+'s;--c:'+colors[i%colors.length]+';--spin:'+(i%2?'720deg':'-540deg')+'"></i>'}return '<div class="confetti" aria-hidden="true">'+pieces+'</div>'}
function challengeLabel(r){return r===1?'What Word Comes After':r===2?'What Word Comes Before':r===3?'What Word Ends with &ldquo;TRY&rdquo;':'2 Meanings 1 Word'}
function teamLabel(t){return esc(state?.teamNames?.[t]||'TEAM '+t)}
function teamNameEditor(){
 const a=esc(state?.teamNames?.A||'TEAM A'),b=esc(state?.teamNames?.B||'TEAM B');
 return `<div class="host-team-naming"><div class="team-editor-title">Team names <small>Optional · defaults: TEAM A / TEAM B</small></div><div class="team-editor-grid"><label for="teamNameA">Team A</label><input id="teamNameA" maxlength="24" value="${a}" autocomplete="off" aria-label="Team A name"><label for="teamNameB">Team B</label><input id="teamNameB" maxlength="24" value="${b}" autocomplete="off" aria-label="Team B name"><button type="button" class="secondary team-save-btn" onclick="saveTeamNames()">Save Names</button></div></div>`;
}
function saveTeamNames(){
 const A=document.getElementById('teamNameA')?.value||'';
 const B=document.getElementById('teamNameB')?.value||'';
 host('teamNames',{names:{A,B}});
}
function individualMode(){return state?.mode==='individual'}
function nick(p){return esc(p?.nickname||p?.name||'')}
function points(n){return String(Math.round((Number(n)||0)*100)/100)}
function winningTeam(){const d=state.scores.A-state.scores.B;return Math.abs(d)<1e-9?'draw':d>0?'A':'B'}
function choicesFor(q){return q.type==='boolean'?['True','False']:q.choices||[]}
function clueWords(q){const options=choicesFor(q);return options.length?options:q.words||[]}
function pictureClue(q){return q.clue?'<div class="picture-clue">'+esc(q.clue)+'</div>':''}
function leaderboard(limit=3){return (state.standings||[]).slice(0,limit)}
function podium(){
 const top=leaderboard();
 if(!top.length)return '<div class="podium-empty">No correct answers yet.</div>';
 return '<div class="podium-grid">'+[1,0,2].filter(i=>top[i]).map(i=>{const p=top[i];return '<div class="podium-place place-'+(i+1)+'"><span class="medal">'+['🥇','🥈','🥉'][i]+'</span><b>'+nick(p)+'</b>'+(!individualMode()&&p.team?'<small>'+teamLabel(p.team)+'</small>':'')+'<strong>'+p.correct+' correct</strong><small>'+(p.averageSeconds==null?'—':Number(p.averageSeconds).toFixed(2)+'s avg')+'</small><div class="podium-base">'+(i+1)+'</div></div>'}).join('')+'</div>';
}
function fastestText(r){return r.fast?esc(r.fast.name)+(r.fast.team&&!individualMode()?' · '+teamLabel(r.fast.team):'')+' · '+r.fast.seconds.toFixed(2)+'s':'No correct answers'}
function outcomeText(r){return individualMode()?(r.fast?'FASTEST CORRECT: '+esc(r.fast.name):'NO CORRECT ANSWERS'):(r.roundWinner==='draw'?'ROUND DRAW — EQUAL POINTS':teamLabel(r.roundWinner)+' WINS THIS QUESTION!')}
function individualScores(){return '<div class="individual-scores">'+leaderboard().map((p,i)=>'<div><span>'+(i+1)+'. '+nick(p)+'</span><strong>'+p.correct+'</strong></div>').join('')+'</div>'}
function scores(){if(individualMode())return '<div class="ppt-scores individual-ppt-scores">'+individualScores()+'</div>';return '<div class="ppt-scores">'+['A','B'].map(t=>'<div class="ppt-score team-'+t.toLowerCase()+' '+(state.results?.roundWinner===t?'highlight':'')+'"><span>'+teamLabel(t)+'</span><strong>'+points(state.scores[t])+'</strong><small>POINTS'+(state.results?' · +'+points(state.results.round[t])+' this question':'')+'</small>'+(state.results?.roundWinner===t?'<em>WINNER</em>':'')+'</div>').join('')+'</div>'}
function banner(round){const label=challengeLabel(round);return '<div class="ppt-ribbon"><svg class="ribbon-art" viewBox="0 0 1100 130" preserveAspectRatio="none" aria-hidden="true"><path d="M14 32 L283 20 L284 104 L14 121 L149 77 Z" fill="#EE752D" stroke="white" stroke-width="2.5"/><path d="M1086 32 L817 20 L816 104 L1086 121 L951 77 Z" fill="#EE752D" stroke="white" stroke-width="2.5"/><path d="M282 10 L818 10 L818 106 L282 106 Z" fill="#EE752D" stroke="white" stroke-width="2.5"/><path d="M306 106 L415 122 L415 106 Z M685 106 L685 122 L794 106 Z" fill="#EE752D" stroke="white" stroke-width="2"/></svg><div class="ribbon-caption"><span>The Quiz Master Show:</span><span>Word Challenge: '+label+'</span></div></div>'}
function shapeOutline(option=false){return '<svg class="white-shape-outline" viewBox="0 0 1000 240" preserveAspectRatio="none" aria-hidden="true"><polygon points="'+(option?'160,2 840,2 998,120 840,238 160,238 2,120':'100,2 900,2 998,120 900,238 100,238 2,120')+'" fill="none" stroke="white" stroke-width="2" vector-effect="non-scaling-stroke" stroke-linejoin="round"/></svg>'}
function questionPanel(q){return '<div class="question-track"><div class="ppt-prompt'+(q.round===4?' trivia-four-prompt':'')+'"><span class="question-copy" data-target-size="'+questionFontSize(q.prompt)+'">'+esc(q.prompt)+'</span></div></div>'}
function question(){const q=state.question,values=clueWords(q);return '<div class="ppt-question '+(values.length?'word-mode':'definition-mode')+'">'+banner(q.round)+questionPanel(q)+pictureClue(q)+(values.length?'<div class="ppt-words" style="grid-template-columns:repeat('+values.length+',minmax(0,1fr))">'+values.map(w=>'<div class="ppt-hex">'+esc(w)+'</div>').join('')+'</div>':'')+'</div>'}
function results(){const r=state.results,q=state.question,options=choicesFor(q),values=options.length?options:r.completed||[];return '<div class="ppt-stage '+(values.length?'word-slide':'definition-slide')+' '+(options.length?'choice-slide ':'')+'category-'+q.round+' results-stage"><div class="ppt-question '+(values.length?'word-mode':'definition-mode')+'">'+banner(q.round)+questionPanel(q)+pictureClue(q)+(values.length?'<div class="ppt-words" style="grid-template-columns:repeat('+values.length+',minmax(0,1fr))">'+values.map(w=>'<div class="ppt-hex revealed '+(options.length?(w===r.correct?'correct-choice':'incorrect-choice'):'')+'">'+esc(w)+'</div>').join('')+'</div>':'')+'</div><div class="ppt-answer answer-green">'+esc(r.correct)+'</div><div class="ppt-outcome">'+outcomeText(r)+'</div><div class="ppt-fast">⚡ FASTEST CORRECT: '+fastestText(r)+'</div>'+scores()+'</div>'}
function finale(){
 const w=winningTeam(),winner=leaderboard()[0],teamWinners=w==='draw'?['A','B']:[w];
 const title=individualMode()?(winner&&winner.correct?'Congratulations '+nick(winner)+'!':'Quiz complete!'):(w==='draw'?"It's a tie! Congratulations to both teams!":'Congratulations '+teamLabel(w)+'!');
 const teamCards=individualMode()?'':'<div class="upgrade-team-finals">'+['A','B'].map(t=>'<div class="final-tally-team final-'+t.toLowerCase()+(teamWinners.includes(t)?' final-winner-flash':'')+'"><span>'+teamLabel(t)+(teamWinners.includes(t)?' · WINNER':'')+'</span><strong>'+points(state.scores[t])+'</strong><small>POINTS</small>'+(teamWinners.includes(t)?'<div class="member-list">'+state.players.filter(p=>p.team===t).map(nick).join(', ')+'</div>':'')+'</div>').join('')+'</div>';
 return '<section class="upgrade-finale">'+confetti()+'<p class="final-kicker">QUIZ COMPLETE</p><h1>'+title+'</h1>'+teamCards+'<h2>Top 3 players</h2>'+podium()+'</section>';
}
function categoryTitleMarkup(round){
 const n=Number(round)||1;
 const examples={1:'TOOTH / PAINT / SHOE → BRUSH',2:'SHELL / SIDE / FOOD → SEA',3:'The act of going in → ENTRY',4:'Flying mammal / cricket equipment → BAT'};
 const sub=n===3?'What Word Ends with “TRY”':challengeLabel(n);
 return '<div class="category-title-copy"><div class="category-title-line">Word Challenge '+n+'</div><div class="category-subtitle-line">'+esc(sub)+'</div><div class="category-example-line">Example: '+esc(examples[n]||'')+'</div></div>';
}
function sectionScreen(){return '<div class="ppt-stage opening-stage category-main-stage"><div class="title-hex category-title-hex">'+categoryTitleMarkup(state.sectionRound)+'</div></div>'}
function screen(){if(state.phase==='lobby')return '<div class="ppt-stage opening-stage intro-slide"><div class="title-hex"><span>'+esc(quizTitle())+'</span></div></div>';if(state.phase==='section')return sectionScreen();if(state.phase==='finished')return finale();if(state.phase==='results')return results();return '<div class="ppt-stage '+(clueWords(state.question).length?'word-slide':'definition-slide')+'">'+question()+'<div class="ppt-count"><span class="timer" id="clock"></span></div>'+scores()+'</div>'}
// Standalone font-size proof: identical host content/scoreboard geometry but no live actions.
const hostPreviewMode=new URLSearchParams(location.search).get('preview')==='longest';
document.body.classList.toggle('single-preview-mode',hostPreviewMode);
const hostPreviewQuestion="A sports field and the highness or lowness of a sound?";
let hostPreviewFont=56; // 48px baseline + 8px = approximately six typographic points.
function adjustHostPreview(delta){hostPreviewFont=Math.max(44,Math.min(72,hostPreviewFont+delta));render()}
function hostFontPreview(){
 return '<div class="single-question-preview"><div class="single-question-inner"><div class="single-question-category">WORD CHALLENGE 4 · LONGEST QUESTION</div><div class="single-question-text" style="font-size:'+hostPreviewFont+'px">'+esc(hostPreviewQuestion)+'</div></div><div class="single-question-toolbar"><span>'+hostPreviewFont+' px</span><button onclick="adjustHostPreview(-2)" aria-label="Reduce font size">A−</button><button onclick="adjustHostPreview(2)" aria-label="Increase font size">A+</button><button onclick="previewFullscreen()">⛶ Full Screen</button></div></div>'
}
async function previewFullscreen(){try{if(document.fullscreenElement){await document.exitFullscreen()}else if(document.documentElement.requestFullscreen){await document.documentElement.requestFullscreen({navigationUI:'hide'})}else if(document.documentElement.webkitRequestFullscreen){document.documentElement.webkitRequestFullscreen()}else{alert('This browser does not support website fullscreen. Try a desktop browser.') }}catch(e){alert('Fullscreen is not available in this browser. You can still view the question on this page.')}}
function hostFlashLabel(){
 if(!state)return '';
 const label=state.phase==='lobby'?quizTitle():state.phase==='section'?'Word Challenge '+state.sectionRound:state.phase==='question'||state.phase==='results'?'QUESTION '+(state.index+1):'QUIZ COMPLETE';
 if(state.phase==='section')return '<div class="host-glow-shape category-title-hex">'+categoryTitleMarkup(state.sectionRound)+'</div>';
 return '<div class="host-glow-shape"><span>'+esc(label)+'</span></div>';
}
function hostSubmissionCount(final=false){const total=state.players.length,answered=state.answered||0;return '<div class="host-submission-count" id="host-submission-count" aria-live="polite"><strong>'+answered+' / '+total+'</strong><span>'+(final?'FINAL ANSWERS RECEIVED':'PLAYERS SUBMITTED')+'</span></div>'}

function hostTeamScore(t){
 const winner=state.phase==='results'&&state.results?.roundWinner===t;
 const finalWinner=state.phase==='finished'&&winningTeam()===t;
 return '<div class="host-team-score host-team-'+t.toLowerCase()+(winner?' host-question-winner':'')+(finalWinner?' final-winner-flash':'')+'">'+(winner?'<em class="host-winner-label">WINNER</em>':'')+'<span>'+teamLabel(t)+'</span><strong>'+points(state.scores[t])+'</strong></div>';
}
function loginHost(){const key=document.getElementById('hostkey')?.value.trim()||'';if(!key){hostLoginError='Enter the Host password.';render();return}verifyHostLogin(key,true)}
async function verifyHostLogin(key,withSound){
 if(hostLoginPending)return;
 hostAuthenticated=false;hostLoginPending=true;hostLoginError='';
 if(withSound){try{audioContext=audioContext||new(window.AudioContext||window.webkitAudioContext)();audioContext.resume().catch(()=>{})}catch(e){}}
 render();
 try{
  await api({op:'hostLogin',hostKey:key});
  hostKey=key;hostAuthenticated=true;sessionStorage.setItem('qm_host',hostKey);
 }catch(e){
  hostKey='';hostAuthenticated=false;sessionStorage.removeItem('qm_host');stopAllQuizAudio();
  hostLoginError=e.message==='Incorrect host key'?'Incorrect Host password. Use the HOST_KEY for this quiz service in Render.':'Could not verify the password. Please try again.';
 }finally{hostLoginPending=false;render()}
 if(hostAuthenticated&&withSound&&view==='host')enableSound();
}
function scoringSetup(){
 if(testMode)return '';
 return '<div class="host-mode-selector"><div><strong>Scoring mode</strong><small>Choose before the quiz starts</small></div><div class="mode-choices"><button class="'+(!individualMode()?'mode-active':'')+'" onclick="host(\'mode\',{mode:\'team\'})">Teams</button><button class="'+(individualMode()?'mode-active':'')+'" onclick="host(\'mode\',{mode:\'individual\'})">Individuals</button></div></div>';
}
function registrationList(){
 const rows=state.players.map(p=>'<div class="player registered-player"><div class="registration-identity"><b>'+nick(p)+'</b><p>'+(individualMode()?'Individual player':p.team?teamLabel(p.team):'Unassigned')+'</p></div><div class="registration-actions">'+(individualMode()?'':'<button type="button" class="assign-team assign-a'+(p.team==='A'?' team-assigned':'')+'" aria-pressed="'+(p.team==='A')+'" onclick="host(\'team\',{id:\''+p.id+'\',team:\'A\'})">'+teamLabel('A')+'</button><button type="button" class="assign-team assign-b'+(p.team==='B'?' team-assigned':'')+'" aria-pressed="'+(p.team==='B')+'" onclick="host(\'team\',{id:\''+p.id+'\',team:\'B\'})">'+teamLabel('B')+'</button>')+'<button type="button" class="remove-player" onclick="if(confirm(\'Remove this registration?\'))host(\'removePlayer\',{id:\''+p.id+'\'})">Remove</button></div></div>').join('');
 return '<section class="host-registration" aria-label="Registered players"><h2>Registered players <span class="registered-count">'+state.players.length+'</span></h2>'+(individualMode()?'':'<p class="team-counts">Assign each player to a team · '+teamLabel('A')+': '+state.players.filter(p=>p.team==='A').length+' · '+teamLabel('B')+': '+state.players.filter(p=>p.team==='B').length+'</p>')+'<div class="players">'+(rows||'<p class="registration-empty">Waiting for participants to register.</p>')+'</div></section>';
}
function hostView(){
if(hostPreviewMode)return hostFontPreview();
if(!hostAuthenticated)return '<div class="panel"><h2>Host login</h2><p>Enter the private host password set in Render for this quiz service.</p>'+(hostLoginError?'<p role="alert" style="color:#ff8787">'+esc(hostLoginError)+'</p>':'')+'<form onsubmit="event.preventDefault();loginHost()"><input id="hostkey" type="password" placeholder="Host password" autocomplete="current-password" '+(hostLoginPending?'disabled':'')+'><button type="submit" '+(hostLoginPending?'disabled':'')+'>'+(hostLoginPending?'Verifying…':'Open dashboard')+'</button></form></div>';
const active=state.phase!=='lobby';
const header=active
?'<div class="host-topbar"><div class="host-heading"><b>'+ (testMode?'ONE-QUESTION LIVE TEST':'HOST CONTROL') +'</b><small>Word Challenge '+state.sectionRound+' · '+(state.phase==='finished'?'Complete':'Question '+(state.index+1)+' / '+state.total)+'</small></div><span class="host-info">PIN <strong>'+state.pin+'</strong></span><span class="host-info">Players <strong>'+state.players.length+' / '+state.capacity+'</strong></span><a class="host-screen-link" href="/?view=screen'+(testMode?'&test=1':'')+'" target="_blank">Presentation ↗</a><a class="host-preview-link" href="/?view=review" target="_blank">Review All 78 Slides ↗</a><a class="host-preview-link" href="/?view=host&preview=longest" target="_blank">Font Preview ↗</a>'+hostSoundControl()+'</div>'
:'<div class="host-topbar"><div class="host-heading"><b>HOST DASHBOARD</b><small>Registration and team assignments</small></div><span class="host-info">Game PIN <strong>'+state.pin+'</strong></span><span class="host-info">Registered <strong>'+state.players.length+' / '+state.capacity+'</strong></span><a class="host-screen-link" href="/?view=screen'+(testMode?'&test=1':'')+'" target="_blank">Presentation ↗</a><a class="host-preview-link" href="/?view=review" target="_blank">Review All 78 Slides ↗</a><a class="host-preview-link" href="/?view=host&preview=longest" target="_blank">Font Preview ↗</a>'+hostSoundControl()+'</div>';
if(!active){
const demoSetup=testMode?'<div class="demo-setup"><strong>Word Challenge 4 — Question 30</strong><span>Enter both player names below, one for each team. Each player then joins using the same name and Game PIN on their own device.</span><div class="test-manual-add"><input id="testPlayerA" maxlength="50" placeholder="Team A player name" aria-label="Team A player name"><button onclick="host(\'addTestPlayer\',{name:document.getElementById(\'testPlayerA\').value,team:\'A\'})">Add to Team A</button><input id="testPlayerB" maxlength="50" placeholder="Team B player name" aria-label="Team B player name"><button onclick="host(\'addTestPlayer\',{name:document.getElementById(\'testPlayerB\').value,team:\'B\'})">Add to Team B</button></div><a class="host-screen-link" href="/?view=player&test=1" target="_blank">Player registration ↗</a></div>':'';
return '<div class="host-console host-lobby">'+header+hostFlashLabel()+demoSetup+scoringSetup()+'<div class="host-lobby-layout">'+registrationList()+'<aside class="host-lobby-settings">'+(individualMode()?'':teamNameEditor())+'<div class="host-prestart"><label for="duration">Question timer</label><input id="duration" type="number" min="5" max="300" value="'+state.duration+'"><button class="secondary" onclick="host(\'duration\',{seconds:Number(document.getElementById(\'duration\').value)})">Save</button><button class="host-primary" onclick="host(\'start\')">Start Word Challenge '+(testMode?'4':'1')+'</button></div></aside></div></div>'
}
let title='',content='',action='';
if(state.phase==='section'){
title='Word Challenge '+state.sectionRound;
content='<p class="host-muted">Ready to display Question '+(state.index+1)+'</p>';
action='<button class="host-primary" onclick="host(\'next\')">Show Question '+(state.index+1)+' →</button>';
}else if(state.phase==='question'){
const q=state.question;
title='Question '+(state.index+1)+' of '+state.total;
content='<div class="host-question-label host-category-cue">WORD CHALLENGE '+q.round+': '+challengeLabel(q.round)+'</div><div class="host-question-text" data-fit-host="true" data-question-round="'+q.round+'">'+esc(q.prompt)+'</div>'+pictureClue(q)+(clueWords(q).length?'<div class="host-word-row">'+clueWords(q).map(w=>'<span>'+esc(w)+'</span>').join('')+'</div>':'')+'<div class="host-answer-status"><span class="host-timer" id="clock"></span>'+hostSubmissionCount()+'</div>';
action='<button class="host-primary" onclick="host(\'reveal\')">Close Answers & Reveal Results</button>';
}else if(state.phase==='results'){
const r=state.results;
title='Question '+(state.index+1)+' Results';
content='<div class="host-question-label host-category-cue">WORD CHALLENGE '+state.question.round+': '+challengeLabel(state.question.round)+'</div>'+hostSubmissionCount(true)+'<div class="host-answer-label">CORRECT ANSWER</div><div class="host-answer">'+esc(r.correct)+'</div>'+(r.completed?.length?'<div class="host-word-row">'+r.completed.map(w=>'<span class="host-correct-choice">'+esc(w)+'</span>').join('')+'</div>':'')+'<div class="host-result-winner">'+outcomeText(r)+'</div><div class="host-fastest">⚡ '+fastestText(r)+'</div>'+(individualMode()?'':'<div class="host-round-points">This question: '+teamLabel('A')+' +'+points(r.round.A)+' · '+teamLabel('B')+' +'+points(r.round.B)+'</div>');
action='<button class="host-primary" onclick="host(\'next\')">'+(state.index+1===state.total?'Finish Quiz':'Next Question →')+'</button>';
}else{
title='Quiz Complete';
content=finale();
}
const timerControl=['section','results'].includes(state.phase)?'<div class="host-timer-control"><label for="duration">Next timer</label><input id="duration" type="number" min="5" max="300" value="'+state.duration+'"><button class="secondary" onclick="host(\'duration\',{seconds:Number(document.getElementById(\'duration\').value)})">Save</button></div>':'';
const reset='<button class="host-reset" onclick="if(confirm(\'Reset quiz and registered players?\')){host(\'reset\');localStorage.removeItem(\'qm_player\'+sessionSuffix);localStorage.removeItem(\'qm_token\'+sessionSuffix)}">Reset quiz</button>';
return '<div class="host-console host-active">'+header+'<div class="host-main"><div class="host-content">'+hostFlashLabel()+'<h2>'+title+'</h2>'+content+'</div><aside class="host-sidebar"><div class="host-side-title">CUMULATIVE SCORES</div>'+(individualMode()?individualScores():hostTeamScore('A')+hostTeamScore('B'))+'<div class="host-side-note">'+state.players.length+' registered players</div>'+(individualMode()?'':'<details class="host-team-rename-details"><summary>Rename Teams</summary>'+teamNameEditor()+'</details>')+'</aside></div><div class="host-controls">'+timerControl+action+reset+'</div></div>'
}
function quizTitle(){return "The Word Challenge Quiz"}
function participantSlide(q,revealed=false){
 const r=revealed?state.results:null;
 const values=revealed?(r?.completed||[]):(q.words||[]);
 const isChoice=q.type==='choice';
 const shapes=values.length?`<div class="ppt-words participant-options">${values.map((word,i)=>{
  let className='ppt-hex'+(revealed?' revealed':'')+(isChoice&&revealed?(word===r.correct?' correct-choice':' incorrect-choice'):'');
  if(isChoice&&!revealed)return `<button type="button" class="${className} participant-pick ${selected===word?'selected':''}" onclick="choose(${i})" aria-pressed="${selected===word}"><span class="participant-option-label">${esc(word)}</span></button>`;
  return `<div class="${className}"><span class="participant-option-label">${esc(word)}</span></div>`;
 }).join('')}</div>`:'';
 const answerClass='answer-green';
 const info=revealed?`
  <div class="ppt-answer participant-answer ${answerClass}">${esc(r.correct)}</div>
  <div class="ppt-outcome participant-outcome">${r.roundWinner==='draw'?'ROUND DRAW — EQUAL POINTS':teamLabel(r.roundWinner)+' WINS THIS QUESTION!'}</div>
  <div class="ppt-fast participant-fast">⚡ FASTEST CORRECT: ${r.fast?esc(r.fast.name)+' ('+teamLabel(r.fast.team)+' · '+r.fast.seconds.toFixed(1)+'s)':'No correct answer submitted'}</div>`:'';
 const scores=`<div class="participant-scoreboard">${['A','B'].map(t=>`<div class="participant-score team-${t.toLowerCase()} ${revealed&&r?.roundWinner===t?'highlight':''}"><span>${teamLabel(t)}</span><strong>${state.scores[t]}</strong>${revealed?`<small>+${r.round[t]} this question</small>`:''}</div>`).join('')}</div>`;
 return `<section class="participant-preview ${revealed?'participant-revealed':''} category-${q.round}">
  ${banner(q.round)}
  <div class="participant-question-track"><div class="ppt-prompt ${q.round===4?'trivia-four-prompt':''}"><span class="question-copy">${esc(q.prompt)}</span>${animatedBorder(true)}</div></div>
  ${shapes}${info}${scores}
 </section>`;
}
function participantIntro(label){
 return `<section class="participant-preview participant-intro ${state.phase==='lobby'?'participant-opening':'participant-category'}"><div class="title-hex${state.phase==='section'?' category-title-hex':''}">${state.phase==='section'?'<span class="category-size-reference" aria-hidden="true">'+esc(label)+'</span>'+categoryTitleMarkup(state.sectionRound):'<span>'+esc(label)+'</span>'}${animatedBorder(true)}</div></section>`;
}
function playerView(){
 const p=state.players.find(x=>x.id===playerId);
 if(!p||!playerToken)return `<div class="player-app upgrade-player"><form class="mobile-card join-card" onsubmit="event.preventDefault();join()"><p class="eyebrow">${esc(quizTitle())}</p><h2>Ready to play?</h2><label for="name">First name</label><input id="name" maxlength="40" placeholder="${testMode?'As entered by Host':'Your first name'}" autocomplete="given-name" required><input type="hidden" id="pin" value="${esc(state.pin)}"><button type="submit" class="submit-button">Join quiz</button><p class="muted">Game PIN is automatic.${testMode?' Ask the Host to add your name first.':' Your unique nickname is assigned when you join.'}</p></form></div>`;
 const head=`<div class="mobile-head"><div><small>${esc(quizTitle())}</small><strong>${nick(p)}</strong></div><span class="team-chip team-chip-${p.team||'waiting'}">${individualMode()?'Individual':p.team?teamLabel(p.team):'Unassigned'}</span></div>`;
 if(state.phase==='lobby'||state.phase==='section')return `<div class="player-app upgrade-player">${head}${participantIntro(state.phase==='lobby'?quizTitle():challengeLabel(state.sectionRound))}<div class="mobile-card centered"><h2>${state.phase==='lobby'?'You’re in!':'Get ready!'}</h2><p>${state.phase==='lobby'&&!individualMode()&&!p.team?'The Host will assign your team.':'Waiting for the Host to begin.'}</p></div></div>`;
 if(state.phase==='finished')return `<div class="player-app upgrade-player player-finale">${head}${finale()}</div>`;
 const q=state.question,r=state.results,revealed=state.phase==='results',done=submittedFor===state.index,options=choicesFor(q);
 const modeLabel=options.length?(q.type==='boolean'?'TRUE OR FALSE':'SELECT AN ANSWER'):q.clue?'PICTURE PUZZLE':'TYPE YOUR ANSWER';
 const choices=options.length?`<div class="mobile-options">${options.map((word,i)=>`<button type="button" class="mobile-option ${selected===word?'selected':''} ${revealed&&word===r.correct?'correct-option':''}" onclick="choose(${i})" aria-pressed="${selected===word}" ${done||revealed?'disabled':''}>${esc(word)}</button>`).join('')}</div>`:'';
 const words=!options.length&&q.words?.length?`<div class="mobile-clue-words">${(revealed&&r.completed?.length?r.completed:q.words).map(w=>`<span>${esc(w)}</span>`).join('')}</div>`:'';
 const question=`<div class="mobile-question-card"><div class="mobile-question-meta"><span>${state.index+1} / ${state.total} · ${modeLabel}</span>${revealed?'<span>REVEALED</span>':'<span class="timer" id="clock"></span>'}</div><div class="progress-track"><div style="width:${(state.index+1)/state.total*100}%"></div></div><h2>${esc(q.prompt)}</h2>${pictureClue(q)}${words}${choices}</div>`;
 let controls='';
 if(revealed)controls=`<div class="mobile-card reveal-card"><small>CORRECT ANSWER</small><h2>${esc(r.correct)}</h2><p>${outcomeText(r)}</p><p>⚡ ${fastestText(r)}</p>${individualMode()?individualScores():`<div class="mobile-team-results">${['A','B'].map(t=>`<div><b>${teamLabel(t)}</b><strong>${points(state.scores[t])}</strong><small>+${points(r.round[t])} this question</small></div>`).join('')}</div>`}</div>`;
 else if(done)controls='<div class="mobile-card participant-entry"><div class="mobile-success">✓ Answer submitted</div><p class="muted">You can review the question while you wait.</p></div>';
 else controls=`<form class="mobile-card participant-entry participant-answer-form upgrade-answer" onsubmit="event.preventDefault();submitAnswer()">
 ${options.length?'':`<label for="textanswer">Your answer</label><input id="textanswer" type="text" maxlength="75" inputmode="text" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" enterkeyhint="send" placeholder="Type your answer" value="${esc(selected)}" oninput="selected=this.value" onkeydown="if(event.key==='Enter'&&!event.isComposing){event.preventDefault();submitAnswer()}">`}
 <div class="answer-feedback" role="status"></div><button type="submit" class="submit-button" ${options.length&&!selected?'disabled':''}>Submit answer</button></form>`;
 return `<div class="player-app upgrade-player player-game ${revealed?'player-results':'player-question'}">${head}<div class="upgrade-game">${question}${controls}</div></div>`;
}
function choose(i){
 if(state.phase!=='question'||submittedFor===state.index||submittingAnswer)return;
 selected=choicesFor(state.question)[i];
 document.querySelectorAll('.mobile-option').forEach((node,index)=>{node.classList.toggle('selected',index===i);node.setAttribute('aria-pressed',String(index===i))});
 const button=document.querySelector('.participant-entry .submit-button');if(button)button.disabled=false;
}
async function join(){
 if(joiningQuiz)return;
 const name=document.getElementById('name')?.value.trim()||'',pin=state.pin;
 const button=document.querySelector('.player-app .submit-button');
 joiningQuiz=true;if(button){button.disabled=true;button.textContent='Joining…';}
 try{
  const r=await api({op:'join',name,pin});
  playerId=r.id;playerToken=r.token;
  localStorage.setItem('qm_player'+sessionSuffix,playerId);localStorage.setItem('qm_token'+sessionSuffix,playerToken);
  if(state.pin===pin&&!state.players.some(p=>p.id===playerId))state={...state,players:[...state.players,r.player||{id:playerId,name,team:null}]};
  render();
 }catch(e){alert(e.message);}
 finally{joiningQuiz=false;if(button?.isConnected){button.disabled=false;button.textContent='Join quiz';}}
}
async function submitAnswer(){
 if(submittingAnswer||!state||state.phase!=='question'||submittedFor===state.index)return;
 const field=document.getElementById('textanswer'),q=state.question,index=state.index,pin=state.pin;
 const answer=(choicesFor(q).length?selected:(field?.value??selected)).trim();
 const feedback=document.querySelector('.answer-feedback');
 if(!answer){if(feedback)feedback.textContent='Enter or select an answer.';return}
 submittingAnswer=true;
 const button=document.querySelector('.participant-entry .submit-button');if(button){button.disabled=true;button.textContent='Submitting…'}
 try{
  await api({op:'answer',id:playerId,token:playerToken,answer,questionId:q.id,pin});
  if(state.pin===pin&&state.index===index){selected=answer;submittedFor=index;localStorage.setItem('qm_answered'+sessionSuffix,pin+':'+index);if(field)field.blur();render()}
 }catch(e){
  if(state.pin===pin&&state.index===index){if(feedback)feedback.textContent=e.message;if(button){button.disabled=false;button.textContent='Submit answer'}}
 }finally{if(state.pin===pin&&state.index===index)submittingAnswer=false}
}

// Fit actual rendered text after viewport grid sizing, without changing the
// Host or Big Screen question font. Important for long clues on iPad landscape.
function fitCategoryTitles(){
 document.querySelectorAll('.category-title-hex').forEach(shape=>{
  const copy=shape.querySelector('.category-title-copy');if(!copy)return;
  copy.style.removeProperty('font-size');
  const lines=[...copy.children],width=copy.clientWidth-4;
  if(width<=0)return;
  const range=document.createRange();
  let ratio=1;
  for(const line of lines){range.selectNodeContents(line);const w=range.getBoundingClientRect().width;if(w>width)ratio=Math.min(ratio,width/w);}
  const h=copy.getBoundingClientRect().height,limit=shape.clientHeight*.82;
  if(h>limit&&limit>0)ratio=Math.min(ratio,limit/h);
  if(ratio<1){const size=parseFloat(getComputedStyle(copy).fontSize);if(size>0)copy.style.setProperty('font-size',Math.floor(size*ratio*10)/10+'px');}
 });
}
function fitParticipantOpeningTitle(){
 const label=document.querySelector('body.player-mode .upgrade-player .participant-opening .title-hex>span');
 if(!label)return;
 label.style.removeProperty('font-size');
 const available=label.getBoundingClientRect().width-4;
 if(available<=0)return;
 const range=document.createRange();
 range.selectNodeContents(label);
 const measured=range.getBoundingClientRect().width;
 const size=parseFloat(window.getComputedStyle(label).fontSize);
 if(measured>available&&size>0){
  label.style.setProperty('font-size',(Math.floor(size*available/measured*10)/10)+'px','important');
 }
}
function fitParticipantText(){
 if(view==='player'&&state?.phase==='lobby'){fitParticipantOpeningTitle();return;}
 if(view!=='player'||!state||!['question','results'].includes(state.phase))return;
 const panel=document.querySelector('.player-game .participant-preview');
 if(!panel)return;
 const reduce=(node,limit,minSize)=>{
  if(!node||!limit||limit<1)return;
  node.style.removeProperty('font-size');
  let px=parseFloat(window.getComputedStyle(node).fontSize)||16;
  let count=0;
  while(px>minSize&&count++<40&&
        (node.scrollHeight>limit+2||node.scrollWidth>node.clientWidth+2)){
   px=Math.max(minSize,px-.6);
   node.style.setProperty('font-size',px.toFixed(1)+'px','important');
  }
 };
 const question=panel.querySelector('.question-copy');
 const shape=panel.querySelector('.ppt-prompt');
 if(question&&shape){if(panel.classList.contains('category-4')){question.style.removeProperty('font-size');fitTriviaFourText(question,shape);}else reduce(question,Math.max(20,shape.clientHeight-9),9);}
 panel.querySelectorAll('.ppt-hex').forEach(n=>reduce(n,n.clientHeight,9));
 // A single compound word must remain on one line inside its hexagon.
 // Measure the actual rendered label and reduce it rather than splitting
 // trailing letters across lines on narrow portrait phones.
 panel.querySelectorAll('.participant-option-label').forEach(label=>{
  const single=!/\s/.test(label.textContent||'');
  label.classList.toggle('one-word',single);
  const box=label.closest('.ppt-hex');
  const maximum=Math.max(12,(box?.clientHeight||label.clientHeight)-4);
  reduce(label,maximum,7.5);
  if(single&&label.clientWidth>0&&label.scrollWidth>label.clientWidth){
   const scale=Math.max(.62,Math.min(1,(label.clientWidth-2)/label.scrollWidth));
   label.style.transform='scaleX('+scale.toFixed(3)+')';
   label.style.transformOrigin='center';
  }else{
   label.style.transform='';
  }
 });
 panel.querySelectorAll('.participant-answer,.participant-outcome,.participant-fast').forEach(n=>reduce(n,n.clientHeight,9));
 panel.querySelectorAll('.participant-score').forEach(n=>{
  const name=n.querySelector('span');if(name)reduce(name,Math.max(20,n.clientHeight-5),9)
 });
}
window.addEventListener('resize',()=>{fitQuestionText();fitCategoryTitles();if(view==='player')requestAnimationFrame(()=>{fitParticipantText();syncParticipantGuides()})});
if(window.visualViewport)window.visualViewport.addEventListener('resize',()=>{fitCategoryTitles();if(view==='player')requestAnimationFrame(()=>{fitParticipantText();syncParticipantGuides()})});
function syncParticipantGuides(){document.querySelectorAll('.quiz-full-bleed-guide').forEach(n=>n.remove());}
window.addEventListener('scroll',()=>{if(view==='player')requestAnimationFrame(syncParticipantGuides)},{passive:true});
/* Independent, host-authenticated slide review. The live quiz is never started or changed. */
let reviewQuestions=[],reviewSlides=[],reviewPosition=0,reviewError='',reviewLoading=false,reviewControlsHidden=false;
function makeReviewSlides(questions){
 const slides=[{type:'intro',label:'Word Challenge opening'}];
 for(let round=1;round<=4;round++){
  slides.push({type:'section',round,label:'Word Challenge '+round});
  for(const q of questions.filter(q=>q.round===round)){
   slides.push({type:'question',round,question:q,label:'Challenge '+round+' · Question '+q.id});
   slides.push({type:'answer',round,question:q,label:'Challenge '+round+' · Answer '+q.id});
  }
 }
 slides.push({type:'final',label:'Final congratulations'});
 return slides;
}
function reviewStateFor(slide){
 const q=slide.question||reviewQuestions.find(x=>x.round===slide.round)||reviewQuestions[0];
 const phase=slide.type==='intro'?'lobby':slide.type==='section'?'section':slide.type==='question'?'question':slide.type==='answer'?'results':'finished';
 const now=Date.now();
 return {pin:'REVIEW',phase,index:reviewQuestions.findIndex(x=>x.id===q.id),sectionRound:slide.round||q.round,total:reviewQuestions.length,
 question:q,duration:q.seconds||30,started:now,endsAt:phase==='question'?now+(q.seconds||30)*1000:null,
 players:[],answered:0,capacity:200,scores:{A:0,B:0},
 results:phase==='results'?{correct:q.answer,completed:q.completed||[],round:{A:0,B:0},roundWinner:'draw',fast:null}:null};
}
async function loadReviewQuestions(){
 if(!hostKey)return renderReview();
 reviewLoading=true;reviewError='';renderReview();
 try{
  const r=await api({op:'reviewQuestions',hostKey});
  if(!Array.isArray(r.questions)||r.questions.length!==36)throw Error('The full 36-question review is unavailable');
  reviewQuestions=r.questions;reviewSlides=makeReviewSlides(reviewQuestions);reviewPosition=0;
  state=reviewStateFor(reviewSlides[0]);
  reviewLoading=false;renderReview();
 }catch(e){
  reviewLoading=false;reviewError=e.message;
  if(e.message==='Incorrect host key'){sessionStorage.removeItem('qm_host');hostKey=''}
  renderReview();
 }
}
function reviewLogin(){
 hostKey=document.getElementById('reviewKey')?.value.trim()||'';
 if(!hostKey){reviewError='Please enter your Host password';renderReview();return}
 sessionStorage.setItem('qm_host',hostKey);
 loadReviewQuestions();
}
function reviewGo(position){
 if(!reviewSlides.length)return;
 const next=Math.max(0,Math.min(reviewSlides.length-1,position));
 if(next===reviewPosition&&state)return;
 reviewPosition=next;lastTickKey='';victoryPlayedFor=null;
 const slide=reviewSlides[reviewPosition];
 state=reviewStateFor(slide);
 renderReview();
 if(soundEnabled)syncMusic();
}
function reviewStep(direction){reviewGo(reviewPosition+direction)}
let reviewIgnoreTapUntil=0;
function reviewTapSlide(){if(Date.now()>=reviewIgnoreTapUntil)reviewStep(1)}
function reviewToggleControls(){reviewControlsHidden=!reviewControlsHidden;document.body.classList.toggle('review-minimal',reviewControlsHidden);renderReview()}
function reviewSlideHTML(slide){
 if(slide.type==='answer'){
  // Reuse the exact live answer slide layout and highlight colours; exclude invented player results.
  return results().replace('ROUND DRAW — EQUAL POINTS','ANSWER REVEAL — PREVIEW ONLY')
    .replace('⚡ FASTEST CORRECT: No correct answers','⚡ FASTEST CORRECT: Displayed during live gameplay');
 }
 if(slide.type==='final'){
  return finale().replace('No correct answers yet.','Individual podium appears during live gameplay.');
 }
 return screen();
}
function renderReview(){
 if(!reviewSlides.length){
  let message=reviewLoading?'<p>Loading all Word Challenge slides...</p>':reviewError?'<p class="review-error">'+esc(reviewError)+'</p>':'<p>Enter the Word Challenge Host password to review all questions and answers without running a game.</p>';
  el.innerHTML='<div class="review-access"><div class="review-access-card"><h1>Word Challenge</h1><h2>Presentation Review</h2>'+message
   +(reviewLoading?'':'<form onsubmit="event.preventDefault();reviewLogin()"><input type="password" id="reviewKey" placeholder="Host password" aria-label="Host password" autocomplete="current-password"><button type="submit">Open Slide Review</button></form>')
   +'<p class="muted">This review does not register players, start the live quiz or change scores.</p></div></div>';
  return;
 }
 const slide=reviewSlides[reviewPosition],title=esc(slide.label);
 const jumpOptions=[{position:0,name:'Opening'},{position:reviewSlides.findIndex(s=>s.type==='section'&&s.round===1),name:'Challenge 1'},{position:reviewSlides.findIndex(s=>s.type==='section'&&s.round===2),name:'Challenge 2'},{position:reviewSlides.findIndex(s=>s.type==='section'&&s.round===3),name:'Challenge 3'},{position:reviewSlides.findIndex(s=>s.type==='section'&&s.round===4),name:'Challenge 4'},{position:reviewSlides.length-1,name:'Final slide'}];
 const chooser='<select aria-label="Jump to category" onchange="reviewGo(Number(this.value))"><option value="" selected disabled>Jump to...</option>'+jumpOptions.map(o=>'<option value="'+o.position+'">'+o.name+'</option>').join('')+'</select>';
 const controls='<div class="review-toolbar" role="toolbar" aria-label="Presentation review controls">'
  +'<button onclick="reviewStep(-1)" '+(reviewPosition===0?'disabled':'')+'>◀ Previous</button>'
  +'<div class="review-progress"><strong>Slide '+(reviewPosition+1)+' / '+reviewSlides.length+'</strong><span>'+title+'</span></div>'
  +'<button onclick="reviewStep(1)" '+(reviewPosition===reviewSlides.length-1?'disabled':'')+'>Next ▶</button>'
  +chooser
  +(!soundEnabled?'<button onclick="reviewEnableSound()">🔊 Sound On</button>':'<button onclick="stopAllQuizAudio();renderReview()">🔇 Mute</button>')
  +'<button onclick="previewFullscreen()">⛶ Full Screen</button>'
  +'<button class="review-hide" onclick="reviewToggleControls()">Hide Controls</button>'
  +'</div>';
 el.innerHTML='<div class="view-review view-screen"><div class="review-slide-frame" title="Tap slide for next" onclick="reviewTapSlide()">'+reviewSlideHTML(slide)+'</div>'
  +(reviewControlsHidden?'<button class="review-restore" onclick="reviewToggleControls()">Show Controls</button>':controls)
  +'</div>';
 document.querySelectorAll('.ppt-prompt,.title-hex,.host-glow-shape,.ppt-hex').forEach(n=>{if(!n.querySelector('.white-shape-outline'))n.insertAdjacentHTML('beforeend',shapeOutline(n.classList.contains('ppt-hex')))});document.querySelectorAll('.ppt-prompt,.title-hex,.host-glow-shape').forEach(node=>{if(!node.querySelector('.travel-outline'))node.insertAdjacentHTML('beforeend',animatedBorder())});
 fitQuestionText();fitCategoryTitles();startGlow();tick();
}
document.addEventListener('keydown',e=>{
 if(!reviewMode||!reviewSlides.length||/INPUT|TEXTAREA|SELECT|BUTTON/.test(e.target.tagName))return;
 if(['ArrowRight','PageDown',' '].includes(e.key)){e.preventDefault();reviewStep(1)}
 if(['ArrowLeft','PageUp'].includes(e.key)){e.preventDefault();reviewStep(-1)}
 if(e.key.toLowerCase()==='h')reviewToggleControls();
});
let reviewTouchX=null,reviewTouchY=null;
document.addEventListener('touchstart',e=>{if(!reviewMode||!e.touches.length||e.target.closest('.review-toolbar'))return;reviewTouchX=e.touches[0].clientX;reviewTouchY=e.touches[0].clientY},{passive:true});
document.addEventListener('touchend',e=>{if(!reviewMode||reviewTouchX===null||!e.changedTouches.length)return;const dx=e.changedTouches[0].clientX-reviewTouchX,dy=e.changedTouches[0].clientY-reviewTouchY;reviewTouchX=null;if(Math.abs(dx)>55&&Math.abs(dx)>Math.abs(dy)*1.5){reviewIgnoreTapUntil=Date.now()+900;reviewStep(dx<0?1:-1)}},{passive:true});


function reviewEnableSound(){enableSound();}
function render(){if(reviewMode){renderReview();return;}if(!state&&!hostPreviewMode)return;
const presentationControls=view==='screen'&&!document.fullscreenElement
?'<div class="slideshow-toolbar"><button class="launch-slideshow" onclick="launchSlideshow()">⛶ Full Screen Slideshow</button>'+(!soundEnabled?'<button class="screen-audio-btn" onclick="enableSound()">🔊 Enable Sound</button>':'')+'<div id="slideshow-help" class="slideshow-help hidden">This browser does not allow websites to hide its tabs or address bar. Use a browser with fullscreen support or open this screen from your TV browser in fullscreen mode.</div></div>'
:'';
const otherSound=view==='screen'&&!soundEnabled?'<button class="screen-enable-audio" onclick="enableSound()">🔊 Enable quiz sound</button>':view==='player'||view==='screen'?'':soundControl();
document.querySelectorAll('.quiz-full-bleed-guide').forEach(n=>n.remove());el.innerHTML='<div class="view-'+view+'">'+(hostPreviewMode?'':presentationControls+otherSound)+(hostPreviewMode?hostFontPreview():view==='host'?hostView():view==='screen'?screen():playerView())+'</div>';
document.querySelectorAll('.ppt-prompt,.title-hex,.host-glow-shape,.ppt-hex').forEach(n=>{if(!n.querySelector('.white-shape-outline'))n.insertAdjacentHTML('beforeend',shapeOutline(n.classList.contains('ppt-hex')))});document.querySelectorAll('.ppt-prompt,.title-hex,.host-glow-shape').forEach(node=>{if(!node.querySelector('.travel-outline'))node.insertAdjacentHTML('beforeend',animatedBorder())});fitQuestionText();fitHostQuestion();fitCategoryTitles();startGlow();tick();if(view==='player')requestAnimationFrame(()=>{fitParticipantText();syncParticipantGuides()})}
function tick(){
 if(!state?.endsAt||state.phase!=='question')return;
 const secs=remainingSeconds(),n=document.getElementById('clock');
 if(!n)return;
 const display=Math.floor(secs/60)+':'+String(secs%60).padStart(2,'0');
 if(n.textContent!==display)n.textContent=display;
 const key=state.pin+':'+state.index+':'+state.endsAt+':'+secs;
 if(secs>=1&&secs<=10&&key!==lastTickKey&&soundEnabled&&audioAllowed()&&audioContext?.state==='running'){
  lastTickKey=key;
  requestAnimationFrame(()=>requestAnimationFrame(()=>{
   if(!state?.endsAt||state.phase!=='question'||!soundEnabled||!audioAllowed()||audioContext?.state!=='running')return;
   const current=state.pin+':'+state.index+':'+state.endsAt+':'+remainingSeconds();
   if(current===key&&document.getElementById('clock')?.textContent===display)playTick(secs);
  }));
 }
}
function applyQuizState(incoming){
 const old=state;
 state=incoming;
 syncMusic();
 if(old?.index!==state.index||old?.pin!==state.pin){selected='';submittedFor=-1;submittingAnswer=false}
 if(view==='player'&&localStorage.getItem('qm_answered'+sessionSuffix)===state.pin+':'+state.index)submittedFor=state.index;
 if(view==='host'&&!hostPreviewMode&&!hostAuthenticated&&document.getElementById('hostkey'))return;
 const preserveTyping=view==='player'&&old?.phase==='question'&&state.phase==='question'&&old.index===state.index&&old.pin===state.pin&&!!document.querySelector('.upgrade-game');
 const preserveProjection=view==='screen'&&old&&old.phase===state.phase&&old.index===state.index&&old.sectionRound===state.sectionRound;
 const preserveHostQuestion=view==='host'&&old?.phase==='question'&&state.phase==='question'&&old.index===state.index&&old.endsAt===state.endsAt&&old.players.length===state.players.length&&document.getElementById('host-submission-count');
 const registrationPin=view==='player'&&document.getElementById('pin');
 if(registrationPin&&!(playerToken&&state.players.some(p=>p.id===playerId))&&state.phase==='lobby'){registrationPin.value=state.pin;}
 else if(preserveHostQuestion){const count=document.getElementById('host-submission-count').querySelector('strong');if(count)count.textContent=(state.answered||0)+' / '+state.players.length;tick();}
 else if(!preserveTyping&&!preserveProjection)render();else tick();
 if(view==='player'&&state.phase==='question'&&playerToken&&(!old||old.index!==state.index||old.phase!=='question')){const pin=state.pin,index=state.index;api({op:'playerStatus',id:playerId,token:playerToken}).then(r=>{if(r.submitted&&state.pin===pin&&state.index===index&&submittedFor!==index){submittedFor=index;render()}}).catch(()=>{});}
 syncMusic();
}
function showConnectionProblem(){
 if(state)return;
 el.innerHTML='<div class="panel center"><h2>Unable to connect to the test quiz</h2><p>The game server may be starting or the connection was interrupted.</p><button onclick="location.reload()">Reconnect</button><p class="muted">If this continues, open '+(testMode?'the dedicated test link':'the quiz link')+' again in Safari or Chrome.</p></div>';
}
async function refreshQuizState(){
 try{
  const response=await fetch(endpointPrefix+'/state',{cache:'no-store'});
  if(!response.ok)throw Error('Quiz state '+response.status);
  const incoming=await response.json();
  if(!state||connection.readyState!==EventSource.OPEN)applyQuizState(incoming);
 }catch(e){console.warn('Quiz connection issue:',e);showConnectionProblem()}
}
let connection=null;
if(!reviewMode){
connection=new EventSource(endpointPrefix+'/events');
connection.onerror=()=>{refreshQuizState()};
connection.onmessage=e=>{try{applyQuizState(JSON.parse(e.data))}catch(error){console.error('Quiz update error:',error);showConnectionProblem()}};
refreshQuizState();
setInterval(()=>{if(connection.readyState!==EventSource.OPEN)refreshQuizState()},4000);
}
// Use a frame-aligned visual clock on the presentation screen, with the
// existing periodic clock for host and participant devices.
setInterval(()=>{if(view==='host'||!audioAllowed())tick()},250);
function maintainQuestionMusic(){
 if(!soundEnabled||!audioAllowed()||!audioContext||!desiredMusic())return;
 if(audioContext.state!=='running'){if(!musicResumePending){musicResumePending=true;audioContext.resume().catch(e=>console.warn('Audio resume failed',e)).finally(()=>{musicResumePending=false})}return;}
 if(Date.now()<musicRetryAt)return;
 const wanted=desiredMusic();if(!wanted)return;
 if(activeMusic?.key!==wanted.key&&pendingMusicKey!==wanted.key)syncMusic();
}
setInterval(maintainQuestionMusic,500);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)maintainQuestionMusic()});
function presentationClock(){if(audioAllowed())tick();requestAnimationFrame(presentationClock)}
requestAnimationFrame(presentationClock);

if(hostPreviewMode)render();
if(view==='host'&&!hostPreviewMode&&hostKey)verifyHostLogin(hostKey,false);
if(reviewMode){if(hostKey)loadReviewQuestions();else renderReview();}

