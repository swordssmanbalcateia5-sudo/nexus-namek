import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import worker from '../public/_worker.js';
import {AFK_ENCOUNTER_LIMIT,advance,applyGameAction,dexMastery,fresh} from '../public/game.js';
import {openDatabase} from '../server/sqlite.js';

const HOUR=3600000;

test('o cache da maestria acompanha recrutas, vendas e novas descobertas',()=>{
  const start=Date.UTC(2026,10,1);
  const state=fresh(start,4242);
  state.clock=start;state.nextAt=start;state.upgrades.sorte=6;
  const same=()=>assert.deepEqual(dexMastery(state),dexMastery(structuredClone(state)));
  same();
  for(let hour=1;hour<=12;hour++){
    advance(state,start+hour*HOUR);
    same();
    const spare=state.collection.find(unit=>!state.team.includes(unit.uid)&&!unit.locked);
    if(spare){applyGameAction(state,{type:'sell',uid:spare.uid},start+hour*HOUR);same();}
  }
  state.dex={...state.dex,normal:[...state.dex.normal]};
  state.dex.normal.pop();
  same();
});

async function freePort(){
  const server=createServer();
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const {port}=server.address();
  await new Promise(resolve=>server.close(resolve));
  return port;
}

function rewind(database,id,ms){
  const db=new DatabaseSync(database);
  const game=JSON.parse(db.prepare('SELECT game FROM nexus_players WHERE id=?').get(id).game);
  for(const key of ['clock','nextAt','partyRecovery'])if(Number.isFinite(game[key]))game[key]-=ms;
  if(game.awayWindow)game.awayWindow.start-=ms;
  for(const uid in game.recovery??{})game.recovery[uid]-=ms;
  if(game.pending){game.pending.start-=ms;game.pending.end-=ms;}
  db.prepare('UPDATE nexus_players SET game=?,revision=revision+1 WHERE id=?').run(JSON.stringify(game),id);
  db.close();
}

// O deploy em instâncias pequenas exercita a mesma recuperação HTTP com um save menor.
const smokeRecovery=process.env.ALCA_TEST_RECOVERY_MINUTES==='20';
const recoveryMinutes=smokeRecovery?20:12*60;

test('o servidor Node conclui '+(smokeRecovery?'20 min':'12 h')+' offline com progresso e pausa entre lotes', {timeout:210000}, async t=>{
  const dir=await mkdtemp(join(tmpdir(),'alca-recuperacao-'));
  const database=join(dir,'alca.sqlite');
  const port=await freePort(),origin='http://127.0.0.1:'+port;
  const child=spawn(process.execPath,['server/index.js'],{
    env:{...process.env,ALCA_HOST:'127.0.0.1',ALCA_PORT:String(port),ALCA_DB:database,ALCA_PUBLIC_URL:origin,
      ...(smokeRecovery?{ALCA_RECOVERY_BATCH:'24'}:{})},
    stdio:['ignore','ignore','inherit']
  });
  const closed=once(child,'exit');
  const started=performance.now();
  let requests=0,encounters=0,previous=Infinity;
  try{
    let ready=false;
    const startup=performance.now()+15000;
    while(performance.now()<startup&&child.exitCode===null&&child.signalCode===null){
      const health=await fetch(origin+'/api/health',{signal:AbortSignal.timeout(1500),headers:{Connection:'close'}}).catch(()=>null);
      if(health?.ok){await health.json();ready=true;break;}
      await delay(100);
    }
    assert.ok(ready,'o servidor temporário não respondeu no /api/health');
    async function post(path,body,token){
      const response=await fetch(origin+path,{method:'POST',signal:AbortSignal.timeout(10000),
        headers:{'Content-Type':'application/json',Connection:'close',...(token?{Authorization:'Bearer '+token}:{})},body:JSON.stringify(body)});
      const data=await response.json();
      assert.ok(response.ok,path+' retornou HTTP '+response.status+': '+(data.code??data.error??''));
      return data;
    }
    const {token,player}=await post('/api/community/account',{name:'Volta Offline'});
    rewind(database,player.id,recoveryMinutes*60000);
    // O orçamento do servidor é medido em milissegundos. Máquinas com menos CPU
    // podem precisar de mais lotes, desde que cada lote encaminhe a recuperação.
    const deadline=performance.now()+180000;
    for(;;){
      assert.ok(performance.now()<deadline,'recuperação não terminou no prazo do teste');
      const data=await post('/api/game',{visible:true,observationAge:0,checkpoints:true},token);
      requests++;
      if(!data.catchingUp){encounters+=data.offline.total;break;}
      assert.equal(data.retryIn,100,'o servidor Node pede uma pausa entre lotes');
      assert.ok(Number.isInteger(data.processed)&&data.processed>0,'o lote precisa concluir encontros');
      assert.ok(data.remaining>0&&data.remaining<previous,'o tempo restante diminui a cada lote');
      previous=data.remaining;
      encounters+=data.processed;
      assert.ok(encounters<=AFK_ENCOUNTER_LIMIT,'recuperação excedeu o teto AFK');
      await delay(data.retryIn);
    }
    if(smokeRecovery)assert.ok(requests>1,'o teste da EC2 precisa atravessar um checkpoint');
    assert.ok(encounters>(smokeRecovery?30:1000)&&encounters<=AFK_ENCOUNTER_LIMIT,`processados ${encounters} encontros`);
  }finally{
    t.diagnostic(`Recuperação: ${requests} requisições, ${encounters} encontros, ${Math.round(performance.now()-started)} ms`);
    if(child.exitCode!==null||child.signalCode!==null)t.diagnostic('Servidor temporário encerrou antes da limpeza: '+JSON.stringify({code:child.exitCode,signal:child.signalCode}));
    child.kill();
    const stop=setTimeout(()=>child.kill('SIGKILL'),3000).unref();
    try{await closed;}finally{clearTimeout(stop);}
    await rm(dir,{recursive:true,force:true});
  }
});

test('sem orçamento de tempo (Cloudflare) os lotes e a pausa continuam como antes',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'alca-cloudflare-'));
  const database=join(dir,'alca.sqlite');
  const db=openDatabase(database);
  try{
    const call=(path,body,token)=>worker.fetch(new Request('http://127.0.0.1'+path,{method:'POST',
      headers:{'Content-Type':'application/json','CF-Connecting-IP':'203.0.113.5',...(token?{Authorization:'Bearer '+token}:{})},
      body:JSON.stringify(body)}),{NEXUS_DB:db}).then(r=>r.json());
    const {token,player}=await call('/api/community/account',{name:'Cloudflare'});
    rewind(database,player.id,12*HOUR);
    const data=await call('/api/game',{visible:true,observationAge:0,checkpoints:true},token);
    assert.equal(data.catchingUp,true);
    assert.ok(data.processed<=18);
    assert.equal(data.retryIn,undefined);
  }finally{
    db.close();
    await rm(dir,{recursive:true,force:true});
  }
});

test('com prazo curtíssimo cada lote ainda avança pelo menos um encontro',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'alca-prazo-'));
  const database=join(dir,'alca.sqlite');
  const db=openDatabase(database);
  try{
    const env={NEXUS_DB:db,RECOVERY_BUDGET_MS:'0.001'};
    const call=(path,body,token)=>worker.fetch(new Request('http://127.0.0.1'+path,{method:'POST',
      headers:{'Content-Type':'application/json','CF-Connecting-IP':'203.0.113.6',...(token?{Authorization:'Bearer '+token}:{})},
      body:JSON.stringify(body)}),env).then(r=>r.json());
    const {token,player}=await call('/api/community/account',{name:'Prazo Curto'});
    rewind(database,player.id,12*HOUR);
    let previous=Infinity;
    for(let i=0;i<5;i++){
      const data=await call('/api/game',{visible:true,observationAge:0,checkpoints:true},token);
      assert.equal(data.catchingUp,true);
      assert.ok(data.processed>=1,'o lote não pode ficar em zero');
      assert.ok(data.remaining<previous,'o tempo restante precisa cair');
      previous=data.remaining;
    }
  }finally{
    db.close();
    await rm(dir,{recursive:true,force:true});
  }
});
