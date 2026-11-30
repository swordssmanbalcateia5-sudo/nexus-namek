import worker,{canStreamPrime} from '../public/_worker.js';
import {openDatabase} from '../server/sqlite.js';
import {authoritative,hydrateTestCatalog} from './private-test-catalog.mjs';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {cp,mkdir,mkdtemp,open,rm,symlink,writeFile} from 'node:fs/promises';
import {request} from 'node:http';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {advance,applyGameAction,CHARACTERS,dexSummary,fighter,fresh,rollRecruit,spriteFor} from '../public/game.js';
import {AVULSOS,AV_BARRAGES,primeKits} from '../public/build71-kits.js';
import {createDuel,stepDuel,finishDuel} from '../public/duel.js';

hydrateTestCatalog();

const now=Date.UTC(2026,10,1);
const tokenHeaders=token=>({Authorization:'Bearer '+token});
const dummy={name:'Alvo de teste',hp:1e5,attack:1,magic:1,defense:0,resistance:0,speed:100,kind:'dummy',color:'Verde'};
function encounter(state,kind,won){
  state.running=false;
  state.index++;
  const battle={
    start:now,end:now+1000,area:0,level:1,enemy:dummy,team:[],recruit:{id:kind,shiny:false,trait:null,odds:30000000},
    result:{winner:won?0:1,reason:'eliminação',events:[]},xpBonus:0,goldReward:1,
  };
  state.pending=battle;
  return advance(state,battle.end).at(-1);
}

test('Prime fica fora da contagem de maestria e só desbloqueia a cutscene após uma captura confirmada',()=>{
  const roll=(allowPrime=true)=>{
    const values=[0,.99999999,.40,.9,.9];
    return authoritative.game.rollRecruit(()=>values.shift(),.5,'Dragon Ball',36,0,0,allowPrime);
  };
  assert.equal(roll().id,'prime_truth');
  assert.equal(CHARACTERS[roll(false).id].tier,9);
  const state=fresh(now,10),id='prime_truth';
  assert.equal(applyGameAction(state,{type:'watchPrime',id},now),false);
  assert.equal(encounter(state,id,false).recruit,null);
  assert.equal(state.primeScenes,undefined);
  const first=encounter(state,id,true).recruit;
  assert.equal(state.primeScenes[id].uid,first.uid);
  assert.equal(dexSummary(state).characters.some(c=>c.id===id),false);
  state.awayWindow={recruitUids:[first.uid]};
  assert.equal(applyGameAction(state,{type:'watchPrime',id},now),false);
  delete state.awayWindow;
  state.awayReports=[{end:now,recruitUids:[]},{end:now+100,recruitUids:[first.uid]}];
  assert.equal(applyGameAction(state,{type:'watchPrime',id,reportEnd:now+100},now),false);
  state.awayReports.shift();
  assert.equal(applyGameAction(state,{type:'watchPrime',id},now),false);
  assert.equal(applyGameAction(state,{type:'watchPrime',id,reportEnd:now+100},now),true);
  assert.equal(applyGameAction(state,{type:'watchPrime',id,reportEnd:now+100},now),false);
  encounter(state,id,true);
  assert.deepEqual(state.primeScenes[id],{uid:first.uid,seen:true});
});

const build71Cards=Object.values(CHARACTERS).filter(c=>AVULSOS[c.kind]||primeKits[c.kind]);
const pngSignature=Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]);

test('o catálogo tem os 14 avulsos e os três Prime',()=>{
  assert.equal(build71Cards.length,17);
});

function reportReplayStage(card,stage){
  if(process.env.ALCA_DEPLOY_SMOKE==='1')
    console.error(`[build71] ${card.id} · ${stage}`);
}

for(const card of build71Cards){
  test(`${card.id}: artes, campo, banco e replay idêntico ao servidor`,async()=>{
    const {duelEngine}=authoritative;
    const kit=(AVULSOS[card.kind]??primeKits[card.kind]);
    for(const shiny of [false,true]){
      reportReplayStage(card,shiny?'arte shiny':'arte base');
      const artPath=new URL((card.tier>=9?'../private/art/':'../public/art/')+spriteFor({id:card.id,shiny})+'.png',import.meta.url);
      const art=await open(artPath,'r');
      try{
        const header=Buffer.alloc(pngSignature.length);
        const {bytesRead}=await art.read(header,0,header.length,0);
        assert.equal(bytesRead,header.length,artPath.pathname);
        assert.deepEqual(header,pngSignature,artPath.pathname);
      }finally{await art.close();}
    }
    for(const bench of [false,true]){
      const unit=fighter({id:card.id,uid:card.id,xp:0,shiny:true});
      const party=bench?[dummy,unit]:[unit];
      function setup(sim){
        const m=sim.createDuel(party,[dummy],5,718);
        for(const [i,s] of m.sides.entries()){
          Object.assign(s,{x:i?49:32,y:25,vx:0,vy:0});
          for(const f of s.team)f.ready=Infinity;
        }
        m.sides[0].team[+bench].ready=0;
        return m;
      }
      const position=bench?'banco':'campo';
      reportReplayStage(card,position+' · simulação do servidor');
      const live=duelEngine.finishDuel(setup(duelEngine));
      reportReplayStage(card,position+' · simulação do replay');
      const replay=finishDuel(setup({createDuel}));
      const name=(bench?kit.bench:kit.main).name;
      assert.ok(replay.skills.some(skill=>skill.name===name),card.id+' '+name);
      assert.deepEqual(replay.combat.log,live.combat.log,card.id);
      assert.equal(replay.result,live.result,card.id);
    }
  });
}

test('as barragens respeitam alcance e dano por golpe',()=>{
  for(const [kind,kit] of Object.entries(AV_BARRAGES)){
    const unit=fighter({id:build71Cards.find(c=>c.kind===kind).id,uid:kind,xp:0});
    const m=createDuel([unit],[dummy],3,42);
    m.sides[0].team[0].ready=Infinity;
    Object.assign(m.sides[0],{x:20,y:25,vx:0,vy:0});
    Object.assign(m.sides[1],{x:85,y:25,vx:0,vy:0});
    stepDuel(m);
    assert.equal(m.sides[0].team[0].avBarrageReady,undefined);
    m.sides[1].x=20+kit.reach-1;
    stepDuel(m);
    assert.equal(m.avBasicQueue[0].cfg.ratio,.20);
    assert.equal(m.avBasicQueue[0].barrage,true);
  }
});

function localRequest(origin,path,{data,token,label=path}={}){
  return new Promise((resolve,reject)=>{
    const req=request(origin+path,{
      method:data===undefined?'GET':'POST',
      agent:false,
      signal:AbortSignal.timeout(path==='/api/health'?2000:12000),
      headers:{Origin:origin,...(data===undefined?{}:{'Content-Type':'application/json'}),
        ...(token?tokenHeaders(token):{})},
    },res=>{
      const chunks=[];
      res.on('data',chunk=>chunks.push(chunk));
      res.on('error',cause=>reject(new Error('Falha lendo '+label,{cause})));
      res.on('end',()=>{
        const body=Buffer.concat(chunks);
        resolve({status:res.statusCode,headers:res.headers,body,json:()=>JSON.parse(body.toString('utf8'))});
      });
    });
    req.on('error',cause=>reject(new Error('Falha na requisição '+label+' ('+(cause.code??cause.message)+')',{cause})));
    req.end(data===undefined?undefined:JSON.stringify(data));
  });
}

async function verifyPrimeVideoAccess(t){
  const db=openDatabase(':memory:');
  t.after(()=>db.close());
  const origin='http://127.0.0.1:4173';
  const request=(path,token,data)=>new Request(origin+path,{
    method:data===undefined?'GET':'POST',
    headers:{Origin:origin,...(token?tokenHeaders(token):{}),...(data===undefined?{}:{'Content-Type':'application/json'})},
    body:data===undefined?undefined:JSON.stringify(data),
  });
  const post=(path,data,token)=>worker.fetch(request(path,token,data),{NEXUS_DB:db});
  const register=async name=>{
    const response=await post('/api/community/account',{name});
    assert.equal(response.status,201);
    return response.json();
  };
  const {player,token}=await register('Prime Teste Um'),other=await register('Prime Teste Dois');
  const allowed=async(kind,access)=>Boolean(await canStreamPrime(db,request('/api/prime-video/'+kind,access),kind));
  assert.equal(await allowed('prime_zeno'),false);
  assert.equal(await allowed('prime_zeno',token),false);
  const state=JSON.parse(db.prepare('SELECT game FROM nexus_players WHERE id=?').bind(player.id).first().game);
  const save=()=>db.prepare('UPDATE nexus_players SET game=? WHERE id=?').bind(JSON.stringify(state),player.id).run();
  state.collection.push({id:'prime_zeno',uid:'p1',xp:0,serial:1,shiny:false});
  save();
  assert.equal(await allowed('prime_zeno',token),false);
  state.primeScenes={prime_zeno:{uid:'p1',seen:false}};
  save();
  assert.equal(await allowed('prime_zeno',token),true);
  assert.equal(await allowed('prime_truth',token),false);
  assert.equal(await allowed('prime_zeno',other.token),false);
  const ack=()=>post('/api/game',{checkpoints:true,action:{type:'watchPrime',id:'prime_zeno'}},token).then(r=>r.json());
  assert.equal((await ack()).changed,true);
  assert.equal((await ack()).changed,false);
  assert.equal(await allowed('prime_zeno',token),true);
  const media=await open(new URL('../private/cutscenes/prime_zeno.mp4',import.meta.url),'r');
  try{
    const header=Buffer.alloc(8);
    assert.equal((await media.read(header,0,header.length,0)).bytesRead,header.length);
    assert.equal(header.subarray(4).toString(),'ftyp');
  }finally{await media.close();}
}

test('o vídeo privado exige captura do Prime específico na conta autenticada',async t=>{
  if(process.env.ALCA_DEPLOY_SMOKE==='1')return verifyPrimeVideoAccess(t);
  const dir=await mkdtemp(join(tmpdir(),'alca71-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'save.sqlite');
  const fixture=Buffer.alloc(8);
  const media=await open(new URL('../private/cutscenes/prime_zeno.mp4',import.meta.url),'r');
  try{assert.equal((await media.read(fixture,0,fixture.length,0)).bytesRead,fixture.length);}
  finally{await media.close();}
  assert.equal(fixture.subarray(4).toString(),'ftyp');
  // Use the real video header but complete the HTTP transfer with a tiny fixture.
  await mkdir(join(dir,'private/cutscenes'),{recursive:true});
  await writeFile(join(dir,'private/cutscenes/prime_zeno.mp4'),fixture);
  await writeFile(join(dir,'package.json'),'{"type":"module"}');
  await cp(new URL('../server',import.meta.url),join(dir,'server'),{recursive:true});
  await symlink(fileURLToPath(new URL('../public',import.meta.url)),join(dir,'public'),'dir');
  const listener=createServer();
  listener.listen(0,'127.0.0.1');
  await once(listener,'listening');
  const {port}=listener.address();
  await new Promise(resolve=>listener.close(resolve));
  const origin='http://127.0.0.1:'+port;
  const child=spawn(process.execPath,['--preserve-symlinks','server/index.js'],{
    cwd:dir,
    env:{...process.env,ALCA_DB:file,ALCA_HOST:'127.0.0.1',ALCA_PORT:String(port),ALCA_PUBLIC_URL:origin},
    stdio:['ignore','pipe','pipe'],
  });
  const closed=once(child,'exit');
  let stderr='';
  child.stderr.on('data',chunk=>{stderr=(stderr+chunk).slice(-3000);});
  child.stdout.resume();
  try{
    let ready=false;
    for(const deadline=Date.now()+10000;Date.now()<deadline;){
      if(child.exitCode!==null||child.signalCode!==null)break;
      if(await localRequest(origin,'/api/health').then(r=>r.status===200).catch(()=>false)){
        ready=true;
        break;
      }
      await new Promise(resolve=>setTimeout(resolve,50));
    }
    assert.ok(ready,'Servidor de teste não iniciou: '+stderr);
    const post=(path,data,token)=>localRequest(origin,path,{data,token});
    const register=async name=>{
      const response=await post('/api/community/account',{name});
      assert.equal(response.status,201,'cadastro '+name);
      return response.json();
    };
    const {player,token}=await register('Prime Teste Um'),other=await register('Prime Teste Dois');
    const get=(kind,access,label)=>localRequest(origin,'/api/prime-video/'+kind,{token:access,label});
    assert.equal((await get('prime_zeno',undefined,'vídeo sem sessão')).status,404);
    assert.equal((await get('prime_zeno',token,'vídeo antes da captura')).status,404);
    assert.equal((await localRequest(origin,'/private/cutscenes/prime_zeno.mp4')).status,404);
    const db=new DatabaseSync(file);
    try{
      const state=JSON.parse(db.prepare('SELECT game FROM nexus_players WHERE id=?').get(player.id).game);
      state.collection.push({id:'prime_zeno',uid:'p1',xp:0,serial:1,shiny:false});
      db.prepare('UPDATE nexus_players SET game=? WHERE id=?').run(JSON.stringify(state),player.id);
      assert.equal((await get('prime_zeno',token,'vídeo sem evento de captura')).status,404);
      state.primeScenes={prime_zeno:{uid:'p1',seen:false}};
      db.prepare('UPDATE nexus_players SET game=? WHERE id=?').run(JSON.stringify(state),player.id);
    }finally{db.close();}
    assert.equal((await get('prime_truth',token,'vídeo de outro personagem')).status,404);
    assert.equal((await get('prime_zeno',other.token,'vídeo em outra conta')).status,404);
    const res=await get('prime_zeno',token,'leitura inicial do vídeo autorizado');
    assert.equal(res.status,200);
    assert.equal(res.headers['content-type'],'video/mp4');
    assert.match(res.headers['cache-control'],/no-store/);
    assert.deepEqual(res.body,fixture);
    assert.equal(Number(res.headers['content-length']),fixture.length);
    const ack=()=>post('/api/game',{checkpoints:true,action:{type:'watchPrime',id:'prime_zeno'}},token).then(r=>r.json());
    assert.equal((await ack()).changed,true);
    assert.equal((await ack()).changed,false);
    const replay=await get('prime_zeno',token,'reprodução após assistir');
    assert.equal(replay.status,200);
    assert.deepEqual(replay.body,fixture);
  }finally{
    // Stop only the disposable test server, even after a broken HTTP connection.
    child.kill('SIGKILL');
    await closed;
  }
});
