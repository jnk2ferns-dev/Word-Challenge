const assert=require('node:assert/strict');process.env.HOST_KEY='local-testing-only-secret';
const path=require('node:path');const fs=require('node:fs');const root=__dirname;
for(const dir of ['.']){
 const {createGame}=require(path.join(root,dir,'server.js'));
 const questions=[{id:1,round:1,type:'text',prompt:'Type RED',answer:'RED',choices:[]},{id:2,round:2,type:'choice',prompt:'Pick one',answer:'BLUE',choices:['RED','BLUE']},{id:3,round:3,type:'boolean',prompt:'The sky is blue',answer:'True'},{id:4,round:4,type:'picture',prompt:'Guess the word',clue:'🌧️ + 🎀',answer:'RAINBOW'}];
 function call(game,body,code=200){let status,data;game.action({}, {writeHead(n){status=n},end(x){data=JSON.parse(x)}},JSON.stringify(body));assert.equal(status,code,JSON.stringify(data));return data}
 const host=(g,op,extra={},code=200)=>call(g,{op,hostKey:process.env.HOST_KEY,...extra},code);
 const join=(g,name)=>call(g,{op:'join',name,pin:g.state.pin});
 const ans=(g,p,answer,code=200)=>call(g,{op:'answer',id:p.id,token:p.token,pin:g.state.pin,questionId:questions[g.state.index].id,answer},code);
 const g=createGame(questions,20);assert.deepEqual(host(g,'hostLogin'),{ok:true});call(g,{op:'hostLogin',hostKey:'wrong'},403);call(g,{op:'mode',mode:'individual',hostKey:'wrong'},403);assert.equal(g.state.mode,'team');const a=join(g,'Alex'),b=join(g,'Alex'),c=join(g,'Sam');
 assert.notEqual(a.player.nickname,b.player.nickname);assert.equal('phone' in g.state.players[a.id],false);
 host(g,'team',{id:a.id,team:'A'});host(g,'team',{id:b.id,team:'A'});host(g,'team',{id:c.id,team:'B'});
 host(g,'start');host(g,'next');ans(g,a,'RED');ans(g,b,'red');ans(g,c,'RED');ans(g,a,'RED');assert.equal(g.snapshot().answered,3);
 host(g,'reveal');assert.deepEqual(g.state.scores,{A:3,B:3});assert.equal(g.snapshot().standings[0].correct,1);
 host(g,'next');host(g,'next');ans(g,a,'BLUE');ans(g,b,'RED');ans(g,c,'BLUE');host(g,'reveal');assert.deepEqual(g.state.results.round,{A:1.5,B:3});
 host(g,'next');host(g,'next');assert.deepEqual(g.snapshot().question.choices,['True','False']);ans(g,a,'True');ans(g,c,'False');host(g,'reveal');
 host(g,'next');host(g,'next');assert.equal(g.snapshot().question.clue,'🌧️ + 🎀');ans(g,a,'rainbow');host(g,'reveal');host(g,'next');assert.equal(g.state.phase,'finished');assert.equal(g.snapshot().standings[0].id,a.id);
 host(g,'reset');assert.equal(g.snapshot().standings.length,0);
 const i=createGame(questions,20);host(i,'mode',{mode:'individual'});const x=join(i,'Alex'),y=join(i,'Sam');host(i,'start');host(i,'next');
 ans(i,x,'RED');ans(i,y,'BLUE');host(i,'reveal');assert.equal(i.snapshot().standings[0].id,x.id);assert.equal(i.snapshot().mode,'individual');
 assert.equal(JSON.parse(fs.readFileSync(path.join(root,dir,'questions.json'))).length,36);console.log('Quiz upgrade server checks passed');
}
