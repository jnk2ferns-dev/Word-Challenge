'use strict';
const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto');
const PORT=Number(process.env.PORT||3000);
const HOST_KEY=process.env.HOST_KEY;
if(!HOST_KEY||HOST_KEY.length<20){console.error('HOST_KEY must be set to a secure 20+ character secret');process.exit(1)}
const allQuestions=JSON.parse(fs.readFileSync(path.join(__dirname,'questions.json'),'utf8'));
// Render the supplied Christmas border artwork from bundled base64 WebP parts.
let christmasBackground=null;
try{const encoded=['christmas-part0.b64','christmas-part1.b64','christmas-part2.b64'].map(f=>fs.readFileSync(path.join(__dirname,f),'utf8').trim()).join('');christmasBackground=Buffer.from(encoded,'base64')}catch(e){console.warn('Christmas background is not yet installed:',e.message)}
// Full edition: all nine questions in each of the four Word Challenge categories.
const questions=allQuestions;
function createGame(questions,capacity,testMode=false){
const state={pin:String(crypto.randomInt(100000,1000000)),phase:'lobby',index:0,started:0,endsAt:null,duration:30,players:{},responses:{},scores:{A:0,B:0},mode:'team',nextNickname:1,standings:{},teamSizes:null,teamNames:{A:'TEAM A',B:'TEAM B'},results:null};
const clients=new Set();
// Configured for large quiz events. This is a registration ceiling, not a guaranteed concurrent capacity.
const MAX_PLAYERS=capacity;
let pendingBroadcast=null;
function normal(s){return String(s??'').trim().replace(/\s+/g,' ').toLowerCase()}
function safePlayer(p){return {id:p.id,name:p.name,nickname:p.nickname,team:p.team}}
function displayName(p){return p.nickname||p.name}
function nickname(name){return name+' #'+String(state.nextNickname++).padStart(2,'0')}
function rankPlayers(){return Object.values(state.players).map(p=>{const stat=state.standings[p.id]||{correct:0,elapsed:0};return {...safePlayer(p),correct:stat.correct,averageSeconds:stat.correct?stat.elapsed/stat.correct/1000:null,elapsed:stat.elapsed}}).sort((a,b)=>b.correct-a.correct||a.elapsed-b.elapsed||String(a.nickname||a.name).localeCompare(String(b.nickname||b.name)))}
function questionChoices(q){return q.type==='boolean'?['True','False']:q.choices||[]}
function snapshot(){const q=questions[state.index];const common={id:q.id,round:q.round,prompt:q.prompt,words:q.words,type:q.type,choices:questionChoices(q),clue:q.clue};return {pin:state.pin,phase:state.phase,index:state.index,total:questions.length,question:state.phase==='question'?common:state.phase==='results'?{...common,completed:q.completed}:null,endsAt:state.endsAt,duration:state.duration,sectionRound:q.round,players:Object.values(state.players).map(safePlayer),capacity:MAX_PLAYERS,scores:state.scores,mode:state.mode,teamSizes:state.teamSizes,standings:rankPlayers().map(({elapsed,...p})=>p),teamNames:state.teamNames,results:state.results,answered:Object.keys(state.responses).length}}
function send(res,status,data){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(data))}
function push(){if(pendingBroadcast!==null)return;pendingBroadcast=setTimeout(()=>{pendingBroadcast=null;const data='data: '+JSON.stringify(snapshot())+'\n\n';for(const client of clients){try{client.write(data)}catch{clients.delete(client)}}},120)}
function pushNow(){if(pendingBroadcast!==null){clearTimeout(pendingBroadcast);pendingBroadcast=null}const data='data: '+JSON.stringify(snapshot())+'\n\n';for(const client of clients){try{client.write(data)}catch{clients.delete(client)}}}
function finish(){
 if(state.phase!=='question')return;
 const q=questions[state.index],correctCounts={A:0,B:0};let fast=null;
 for(const [id,r] of Object.entries(state.responses)){
  const p=state.players[id];if(!p)continue;
  if(normal(r.answer)!==normal(q.answer)&&!(q.acceptedAnswers||[]).some(a=>normal(a)===normal(r.answer)))continue;
  const elapsed=Math.max(0,r.at-state.started),stat=state.standings[id]||{correct:0,elapsed:0};
  state.standings[id]={correct:stat.correct+1,elapsed:stat.elapsed+elapsed};
  if(p.team)correctCounts[p.team]++;
  if(!fast||r.at<fast.at)fast={name:displayName(p),team:p.team,seconds:elapsed/1000,at:r.at};
 }
 const sizes=state.teamSizes||{A:0,B:0},total=sizes.A+sizes.B;
 // Normalize each team's accuracy to the same maximum (the total enrolled players).
 const round=state.mode==='team'?Object.fromEntries(['A','B'].map(t=>[t,sizes[t]?total*correctCounts[t]/sizes[t]:0])):{A:0,B:0};
 state.scores.A+=round.A;state.scores.B+=round.B;
 const diff=round.A-round.B;
 state.results={round,correctCounts,fast,roundWinner:Math.abs(diff)<1e-9?'draw':diff>0?'A':'B',correct:q.answer,completed:q.completed||[]};
 state.phase='results';state.endsAt=null;pushNow()
}
function action(req,res,data){let b;try{b=JSON.parse(data||'{}')}catch{return send(res,400,{error:'Invalid JSON'})}
if(b.op==='join'){
 const name=String(b.name||'').trim().replace(/\s+/g,' ').slice(0,40);
 if(testMode){
  if(String(b.pin)!==state.pin||!name)return send(res,400,{error:'Enter your assigned player name and game PIN'});
  if(!['lobby','section','question'].includes(state.phase))return send(res,409,{error:'This test has ended'});
  const player=Object.values(state.players).find(p=>normal(p.name)===normal(name)&&p.manual);
  if(!player)return send(res,404,{error:'Ask the host to add your name before joining'});
  if(player.claimed)return send(res,409,{error:'This player is already connected on another device'});
  player.claimed=true;player.token=crypto.randomBytes(24).toString('hex');
  pushNow();return send(res,200,{id:player.id,token:player.token,player:safePlayer(player)});
 }
 if(!name||/[<>\x00-\x1F]/.test(name)||String(b.pin)!==state.pin)return send(res,400,{error:'Enter your first name and game PIN'});
 if(state.phase!=='lobby')return send(res,409,{error:'Registration closed'});
 if(Object.keys(state.players).length>=MAX_PLAYERS)return send(res,409,{error:'Registration is full ('+MAX_PLAYERS+' players)'});
 const id=crypto.randomUUID(),token=crypto.randomBytes(24).toString('hex');
 state.players[id]={id,token,name,nickname:nickname(name),team:null};pushNow();return send(res,200,{id,token,player:safePlayer(state.players[id])});
}
if(b.op==='playerStatus'){const p=state.players[b.id];if(!p||p.token!==b.token)return send(res,403,{error:'Invalid participant registration'});return send(res,200,{submitted:!!state.responses[b.id],index:state.index,pin:state.pin})}
if(b.op==='answer'){
 const p=state.players[b.id];if(!p||p.token!==b.token||(state.mode==='team'&&!p.team))return send(res,403,{error:'Invalid participant registration'});
 const q=questions[state.index];
 if(String(b.questionId)!==String(q.id)||b.pin!==state.pin)return send(res,409,{error:'This question has changed'});
 if(state.responses[b.id])return send(res,200,{ok:true,alreadySubmitted:true});
 if(state.phase!=='question'||Date.now()>=state.endsAt)return send(res,409,{error:'Question closed'});
 const answer=String(b.answer||'').trim(),choices=questionChoices(q);
 if(choices.length&&!choices.includes(answer))return send(res,400,{error:'Select an answer'});
 if(!choices.length&&(!answer||answer.length>75||/[\x00-\x1F]/.test(answer)))return send(res,400,{error:'Enter an answer (maximum 75 characters)'});
 state.responses[b.id]={answer,at:Date.now()};
 if(state.endsAt-Date.now()<=1000)pushNow();else push();return send(res,200,{ok:true})
}
if(b.hostKey!==HOST_KEY)return send(res,403,{error:'Incorrect host key'});
// Standalone presentation review; no registration, timer state or score updates.
if(b.op==='reviewQuestions')return send(res,200,{questions:allQuestions});
if(testMode&&b.op==='addTestPlayer'){
 if(state.phase!=='lobby')return send(res,409,{error:'Reset the test before adding players'});
 const name=String(b.name||'').trim().slice(0,50),team=String(b.team||'').toUpperCase();
 if(!name||!['A','B'].includes(team))return send(res,400,{error:'Enter a name and select Team A or B'});
 if(Object.values(state.players).some(p=>p.team===team))return send(res,409,{error:'Team '+team+' already has a player'});
 if(Object.values(state.players).some(p=>normal(p.name)===normal(name)))return send(res,409,{error:'Use two different player names'});
 const id=crypto.randomUUID();
 state.players[id]={id,token:'',name,nickname:nickname(name),team,manual:true,claimed:false};
 pushNow();return send(res,200,{ok:true});
}

if(testMode&&b.op==='demoPlayers'){
 if(state.phase!=='lobby')return send(res,409,{error:'Reset the test before creating sample players'});
 // No registration required on other devices. Only modifies the isolated test session.
 state.players={};state.responses={};state.scores={A:0,B:0};state.results=null;
 for(const [name,team] of [['Test Player A','A'],['Test Player B','B']]){
  const id=crypto.randomUUID();
  state.players[id]={id,token:crypto.randomBytes(24).toString('hex'),name,nickname:nickname(name),team,demo:true};
 }
 pushNow();return send(res,200,{ok:true});
}
if(testMode&&b.op==='demoAnswer'){
 if(state.phase!=='question')return send(res,409,{error:'Show the question before submitting a test answer'});
 if(Date.now()>=state.endsAt)return send(res,409,{error:'Question timer ended'});
 const team=String(b.team||'').toUpperCase();
 if(!['A','B'].includes(team))return send(res,400,{error:'Choose Team A or B'});
 const player=Object.values(state.players).find(p=>p.team===team&&p.demo);
 if(!player)return send(res,409,{error:'Create the two sample players first'});
 if(state.responses[player.id])return send(res,409,{error:'This test player has already answered'});
 state.responses[player.id]={answer:String(b.correct===false?'WRONG':questions[state.index].answer),at:Date.now()};
 pushNow();return send(res,200,{ok:true});
}
if(b.op==='teamNames'){
 const names=b.names||{},next={};
 for(const t of ['A','B']){
  const val=String(names[t]??'').trim().replace(/\s+/g,' ');
  if(!val||val.length>24||/[<>\x00-\x1F]/.test(val))return send(res,400,{error:'Enter a team name of 1–24 characters'});
  next[t]=val;
 }
 if(next.A.toLocaleLowerCase()===next.B.toLocaleLowerCase())return send(res,400,{error:'Team names must be different'});
 state.teamNames=next;
 pushNow();return send(res,200,{ok:true,teamNames:next});
}
if(b.op==='mode'){if(state.phase!=='lobby'||testMode)return send(res,409,{error:'Select scoring before starting'});if(!['team','individual'].includes(b.mode))return send(res,400,{error:'Invalid scoring mode'});state.mode=b.mode}
else if(b.op==='removePlayer'){if(state.phase!=='lobby')return send(res,409,{error:'Remove players before starting'});delete state.players[b.id]}
else if(b.op==='team'){if(state.phase!=='lobby')return send(res,409,{error:'Assign teams before the game'});if(!state.players[b.id]||!['A','B'].includes(b.team))return send(res,400,{error:'Invalid team'});state.players[b.id].team=b.team}
else if(b.op==='duration'){if(!['lobby','section','results'].includes(state.phase))return send(res,409,{error:'Change timer before starting a question'});const v=Number(b.seconds);if(!Number.isInteger(v)||v<5||v>300)return send(res,400,{error:'Choose 5–300 seconds'});state.duration=v}
else if(b.op==='start'||b.op==='next'){if((b.op==='start'&&state.phase!=='lobby')||(b.op==='next'&&!['results','section'].includes(state.phase)))return send(res,409,{error:'Not ready'});if(b.op==='start'){
 const players=Object.values(state.players);
 if(!players.length)return send(res,409,{error:'Register at least one player'});
 if(state.mode==='team'&&(players.some(p=>!p.team)||!['A','B'].every(t=>players.some(p=>p.team===t))))return send(res,409,{error:'Assign all players and include at least one player on each team'});
 if(testMode&&(players.length!==2||!players.every(p=>p.claimed||p.demo)))return send(res,409,{error:'Add both test players and have each join on their device before starting'});
 state.teamSizes={A:players.filter(p=>p.team==='A').length,B:players.filter(p=>p.team==='B').length};
 }if(b.op==='start'){state.phase='section';state.endsAt=null;state.responses={};state.results=null}else{if(state.phase==='results')state.index++;if(state.index>=questions.length){state.phase='finished';state.index=questions.length-1;state.results=null}else if(state.index>0&&questions[state.index].round!==questions[state.index-1].round&&state.phase==='results'){state.phase='section';state.results=null;state.endsAt=null}else{state.phase='question';state.responses={};state.results=null;state.started=Date.now();state.endsAt=state.started+state.duration*1000}}}
else if(b.op==='reveal'){finish();return send(res,200,{ok:true})}
else if(b.op==='reset'){state.phase='lobby';state.index=0;state.endsAt=null;state.responses={};state.scores={A:0,B:0};state.results=null;state.pin=String(crypto.randomInt(100000,1000000));state.players={};state.standings={};state.teamSizes=null;state.nextNickname=1}
else return send(res,400,{error:'Unknown action'});pushNow();return send(res,200,{ok:true})}

return {state,questions,clients,snapshot,action,finish};
}
module.exports={createGame};
if(require.main===module){
const mainGame=createGame(allQuestions,Math.max(100,Math.min(500,Number(process.env.MAX_PLAYERS)||200)),false);
const testGame=createGame([allQuestions.find(q=>q.id===30&&q.round===4)],2,true);
if(!testGame.questions[0])throw Error('Test question 30 missing');
function send(res,status,data){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(data))}
const christmasAudioFiles=new Set(["Background_Christmas_Starter_Track1.wav","Suspence_Christmas_Track2.wav","Suspence_Christmas_Track3.wav","Joy_Christmas_Track4.wav","Congratulatory_Track.wav"]);
for(const name of christmasAudioFiles){const p=path.join(__dirname,name);if(name==='Congratulatory_Track.wav'&&!fs.existsSync(p)){console.warn('New finale WAV awaiting upload');continue}const fd=fs.openSync(p,'r');const head=Buffer.alloc(12);const size=fs.statSync(p).size;try{fs.readSync(fd,head,0,12,0)}finally{fs.closeSync(fd)}if(size<44||head.toString('ascii',0,4)!=='RIFF'||head.toString('ascii',8,12)!=='WAVE')throw Error('Invalid Christmas WAV: '+name);console.log('Verified Christmas audio '+name+' ('+size+' bytes)')}
const allowed=new Set(['index.html','app.js','style.css','word-challenge-1.svg','correct-answer.b64','suspense-audio.mp3','final-victory.b64']);
http.createServer((req,res)=>{
 const pathname=new URL(req.url,'http://localhost').pathname;
 const directTestRoutes={'/test-host':'host','/test-player':'player','/test-screen':'screen'};
 if(directTestRoutes[pathname]){res.writeHead(302,{'Location':'/?view='+directTestRoutes[pathname]+'&test=1','Cache-Control':'no-store'});return res.end()}
 const test=pathname.startsWith('/test/');
 const game=test?testGame:mainGame;
 const resource=test?pathname.slice(5):pathname;
 if(req.method==='GET'&&christmasAudioFiles.has(resource.slice(1))){const file=path.join(__dirname,resource.slice(1));if(!fs.existsSync(file))return send(res,404,{error:'Audio unavailable'});res.writeHead(200,{'Content-Type':'audio/wav','Content-Length':fs.statSync(file).size,'Cache-Control':'public, max-age=3600'});const stream=fs.createReadStream(file);stream.on('error',()=>res.destroy());return stream.pipe(res)}
 if(req.method==='GET'&&resource==='/health')return send(res,200,{ok:true});
 if(req.method==='GET'&&resource==='/christmas-bg.webp'){if(!christmasBackground)return send(res,404,{error:'Background unavailable'});res.writeHead(200,{'Content-Type':'image/webp','Content-Length':christmasBackground.length,'Cache-Control':'public, max-age=3600'});return res.end(christmasBackground)}
 if(req.method==='GET'&&resource==='/events'){
  res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache, no-transform','Connection':'keep-alive','X-Accel-Buffering':'no'});
  res.write('data: '+JSON.stringify(game.snapshot())+'\n\n');
  game.clients.add(res);req.on('close',()=>game.clients.delete(res));return;
 }
 if(req.method==='GET'&&resource==='/state')return send(res,200,game.snapshot());
 if(req.method==='POST'&&resource==='/api'){
  let body='';req.on('data',chunk=>{body+=chunk;if(body.length>12000)req.destroy()});
  req.on('end',()=>game.action(req,res,body));return;
 }
 let filename=pathname==='/'?'index.html':pathname.slice(1);
 if(req.method!=='GET'||!allowed.has(filename))return send(res,404,{error:'Not found'});
 res.writeHead(200,{'Content-Type':filename.endsWith('.js')?'application/javascript':filename.endsWith('.css')?'text/css':filename.endsWith('.svg')?'image/svg+xml':filename.endsWith('.b64')?'text/plain':filename.endsWith('.mp3')?'audio/mpeg':'text/html','Cache-Control':'no-cache'});
 fs.createReadStream(path.join(__dirname,filename)).pipe(res);
}).listen(PORT,'0.0.0.0',()=>console.log('The Christmas Quiz server on '+PORT));
// Restore automatic answer reveal at timeout; host can still reveal early.
setInterval(()=>{for(const game of [mainGame,testGame])if(game.state.phase==='question'&&Date.now()>=game.state.endsAt)game.finish()},250);
setInterval(()=>{for(const game of [mainGame,testGame])for(const client of game.clients)try{client.write(': ping\n\n')}catch{game.clients.delete(client)}},15000);


}
