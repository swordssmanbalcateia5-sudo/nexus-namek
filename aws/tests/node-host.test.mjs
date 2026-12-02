import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import worker from '../public/_worker.js';
import {makeBattle} from '../public/game.js';
import {openDatabase} from '../server/sqlite.js';

async function freePort(){
  const server=createServer();
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const {port}=server.address();
  await new Promise(resolve=>server.close(resolve));
  return port;
}

async function start(database){
  const port=await freePort();
  const origin='http://127.0.0.1:'+port;
  const child=spawn(process.execPath,['server/index.js'],{
    env:{...process.env,ALCA_HOST:'127.0.0.1',ALCA_PORT:String(port),ALCA_DB:database,ALCA_PUBLIC_URL:origin,
      GOOGLE_CLIENT_ID:'test-client',GOOGLE_CLIENT_SECRET:'test-secret'},stdio:'pipe',
  });
  const closed=once(child,'exit');
  const stop=async()=>{child.kill();await closed;};
  try{
    for(let i=0;i<80;i++){
      if(child.exitCode!==null)throw Error('O servidor Node terminou antes do teste.');
      const health=await fetch(origin+'/api/health').catch(()=>null);
      if(health){
        assert.equal(health.status,200);
        assert.equal((await health.json()).build,'nexus-namek-97');
        return {origin,stop};
      }
      await new Promise(resolve=>setTimeout(resolve,30));
    }
    throw Error('O servidor Node não respondeu.');
  }catch(error){await stop();throw error;}
}

test('Node serve o jogo e conserva a conta ao importar e reabrir um SQLite',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'alca-node-'));
  let server;
  try{
    const initial=join(dir,'original.sqlite'),target=join(dir,'importado.sqlite');
    server=await start(initial);
    const post=(path,body,token)=>fetch(server.origin+path,{
      method:'POST',headers:{'Content-Type':'application/json',Origin:server.origin,...(token?{Authorization:'Bearer '+token}:{})},body:JSON.stringify(body),
    });
    const html=await (await fetch(server.origin)).text();
    assert.match(html,/<title>Alca RNG/);
    assert.match(html,/name="nexus-build" content="nexus-namek-97"/);
    assert.match(await (await fetch(server.origin+'/sw.js')).text(),/const CACHE = 'nexus-namek-97'/);
    assert.equal((await fetch(server.origin+'/_worker.js')).status,404);
    assert.equal((await fetch(server.origin+'/art/ap-jotaro-over-heaven.png')).status,404);
    assert.equal((await fetch(server.origin+'/api/private-art/ap-jotaro-over-heaven')).status,404);
    assert.equal((await post('/api/game',{})).status,401);
    assert.equal((await post('/api/game',{overflow:'x'.repeat(110*1024)})).status,413);
    const registration=await post('/api/community/account',{name:'Teste Alca Node'});
    assert.equal(registration.status,201);
    const {token,player}=await registration.json();
    const session=await post('/api/game',{visible:true,checkpoints:true},token);
    assert.equal(session.status,200);
    assert.ok((await session.json()).state.pending);
    const oauth=await post('/api/auth/google/start',{intent:'login'});
    assert.equal(oauth.status,200);
    const redirect=new URL((await oauth.json()).url);
    assert.equal(redirect.searchParams.get('redirect_uri'),server.origin+'/api/auth/google/callback');
    assert.match(oauth.headers.get('set-cookie'),/Secure/);

    await server.stop();
    server=null;
    const database=new DatabaseSync(initial);
    const legacy=JSON.parse(database.prepare('SELECT game FROM nexus_players WHERE id=?').get(player.id).game);
    Object.assign(legacy,{world:9,unlocked:9,completed:true,autoRoutes:false,running:false,paused:true,pending:null});
    const prime={id:'prime_tenchi',uid:'expedition-33',xp:0,serial:1,shiny:false,odds:31578947,oddsBasis:'recruitable'};
    const singular={id:'dio-over-heaven',uid:'catch-19',xp:0,serial:2,shiny:false,odds:25000000,oddsBasis:'recruitable'};
    legacy.collection.push(prime,singular);
    legacy.team=[singular.uid,prime.uid];
    legacy.leader=singular.uid;
    legacy.dex={normal:['goku-xeno-limite-rompido'],shiny:[],traits:[]};
    legacy.expedition={sequence:33,run:{recruits:[{floor:31,sequence:33,unit:prime}],replay:{recruit:prime}}};
    database.prepare('UPDATE nexus_players SET game=? WHERE id=?').run(JSON.stringify(legacy),player.id);
    database.exec('UPDATE nexus_schema_version SET version=4; INSERT INTO nexus_discoveries(tier) VALUES(9);');
    for(const [index,event] of ['INSERT','UPDATE OF game'].entries()){
      database.exec(`CREATE TRIGGER nexus_issue_${index} AFTER ${event} ON nexus_players
        WHEN json_extract(NEW.game,'$.issuance.revision')=(SELECT revision+1 FROM nexus_serials WHERE id=1)
        BEGIN UPDATE nexus_serials SET revision=revision+1,counts=json_patch(counts,json_extract(NEW.game,'$.issuance.counts')) WHERE id=1; END`);
    }
    const originalSerials=database.prepare('SELECT counts FROM nexus_serials WHERE id=1').get().counts;
    const quote=value=>value===null?'NULL':typeof value==='number'?String(value):"'"+value.replaceAll("'","''")+"'";
    const schema=database.prepare('SELECT type,name,sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT LIKE ? ORDER BY rowid').all('sqlite_%');
    const tables=schema.filter(r=>r.type==='table');
    const inserts=tables.flatMap(({name})=>database.prepare('SELECT * FROM "'+name+'"').all().map(row=>
      'INSERT INTO "'+name+'" VALUES ('+Object.values(row).map(quote).join(',')+');'));
    const dump=join(dir,'backup-d1.sql');
    await writeFile(dump,[...tables.map(r=>r.sql+';'),...inserts,...schema.filter(r=>r.type!=='table').map(r=>r.sql+';')].join('\n'));
    database.close();
    execFileSync(process.execPath,['server/import-d1.js',dump,target]);
    server=await start(target);
    const migrated=new DatabaseSync(target,{readOnly:true});
    try{
      assert.equal(migrated.prepare('SELECT version FROM nexus_schema_version WHERE id=1').get().version,11);
      assert.equal(migrated.prepare("SELECT count(*) AS total FROM sqlite_schema WHERE name IN ('nexus_issue_0','nexus_issue_1')").get().total,0);
      assert.equal(migrated.prepare('SELECT counts FROM nexus_serials WHERE id=1').get().counts,originalSerials);
    }finally{migrated.close();}
    const discoveries=await (await fetch(server.origin+'/api/discoveries')).json();
    assert.equal(discoveries.singular,true);
    assert.equal(discoveries.singularTotal,6);
    assert.deepEqual(discoveries.singularCards.map(card=>card.id),[singular.id,'goku-xeno-limite-rompido']);
    assert.deepEqual(discoveries.primeCards,[{id:prime.id,name:'Kami Tenchi',sprite:'ap-prime-tenchi'}]);
    assert.equal((await fetch(server.origin+'/api/private-art/ap-dio-over-heaven')).status,200);
    assert.equal((await fetch(server.origin+'/api/private-art/ap-dio-over-heaven-shiny')).status,404);
    assert.equal((await fetch(server.origin+'/api/characters/prime_zeno')).status,404);
    assert.equal((await fetch(server.origin+'/api/characters/'+singular.id+'?shiny=1')).status,404);
    const cardPath=server.origin+'/api/characters/'+singular.id;
    const definition=await (await fetch(cardPath)).json();
    assert.equal(definition.card.id,singular.id);
    assert.equal(definition.unit,undefined);
    const capturedCard=cardPath+'?'+new URLSearchParams({player:player.id,capture:singular.uid});
    assert.equal((await fetch(capturedCard)).status,401);
    const actual=await (await fetch(capturedCard,{headers:{Authorization:'Bearer '+token}})).json();
    assert.equal(actual.unit.serial,singular.serial);
    assert.equal(actual.unit.odds,singular.odds);
    const rankings=await fetch(server.origin+'/api/community/rankings',{headers:{Authorization:'Bearer '+token}}).then(r=>r.json());
    assert.deepEqual(rankings.rarity.filter(row=>row.prime),[{
      prime:true,id:prime.id,capture:prime.uid,shiny:0,rarityReference:{odds:31578947,traitKnown:false},name:'Kami Tenchi',portrait:'ap-prime-tenchi',odds:prime.odds,oddsBasis:'recruitable',player:{id:player.id,name:player.name},
    }]);
    assert.equal(rankings.rarity.find(row=>row.portrait==='ap-dio-over-heaven').odds,singular.odds);
    assert.equal(rankings.rarity.find(row=>row.portrait==='ap-goku-xeno-limite-rompido').odds,undefined);
    assert.doesNotMatch(JSON.stringify(rankings),/prime_zeno|prime_truth|ap-prime-(zeno|truth)/);
    const showcase=await fetch(server.origin+'/api/community/profile',{headers:{Authorization:'Bearer '+token}}).then(r=>r.json());
    assert.deepEqual(showcase.team.map(unit=>unit.id),[singular.id,prime.id]);
    assert.equal(showcase.showcase.find(unit=>unit.portrait==='ap-dio-over-heaven').odds,singular.odds);
    assert.deepEqual(showcase.showcase.find(unit=>unit.prime),{
      prime:true,id:prime.id,capture:prime.uid,shiny:0,rarityReference:{odds:31578947,traitKnown:false},name:'Kami Tenchi',portrait:'ap-prime-tenchi',odds:prime.odds,oddsBasis:'recruitable',
    });
    const resumed=await post('/api/game',{visible:true,checkpoints:true},token);
    assert.equal(resumed.status,200);
    const resumedData=await resumed.json();
    assert.equal(resumedData.player.id,player.id);
    assert.deepEqual(resumedData.state.primeScenes.prime_tenchi,{uid:prime.uid,seen:false});
    const clipPath='/api/prime-video/prime_tenchi';
    assert.equal((await fetch(server.origin+clipPath)).status,404);
    const clip=await fetch(server.origin+clipPath,{headers:{Authorization:'Bearer '+token}});
    assert.equal(clip.status,200);
    assert.equal(clip.headers.get('content-type'),'video/mp4');
    await clip.body.cancel();
    assert.deepEqual(resumedData.state.collection,legacy.collection);
    assert.equal(resumedData.state.gold,legacy.gold);
    assert.equal(resumedData.state.world,9);
    assert.equal(resumedData.state.unlocked,10);
    const travel=await post('/api/game',{visible:true,checkpoints:true,action:{type:'world',index:10}},token);
    assert.equal(travel.status,200);
    assert.equal((await travel.json()).state.world,10);
    const sprites=['tenchi','truth','zeno'];
    const captured=new DatabaseSync(target);
    try{
      const save=JSON.parse(captured.prepare('SELECT game FROM nexus_players WHERE id=?').get(player.id).game);
      save.collection.push(...sprites.map(name=>({id:'prime_'+name,uid:'prime-'+name,xp:0,serial:2,shiny:true})));
      captured.prepare('UPDATE nexus_players SET game=? WHERE id=?').run(JSON.stringify(save),player.id);
    }finally{captured.close();}
    const own=await (await post('/api/game',{checkpoints:true},token)).json();
    for(const name of sprites){
      const catalog=own.catalog.find(entry=>entry.card.id==='prime_'+name);
      assert.equal(catalog.sprite,'ap-prime-'+name);
      assert.equal(catalog.shiny,catalog.sprite+'-shiny');
      for(const sprite of [catalog.sprite,catalog.shiny]){
        assert.equal((await fetch(server.origin+'/art/'+sprite+'.png')).status,404);
        const url=server.origin+'/api/private-art/'+sprite;
        const anonymous=await fetch(url);
        assert.equal(anonymous.status,sprite==='ap-prime-tenchi'?200:404);
        await anonymous.body?.cancel();
        const served=await fetch(url,{headers:{Authorization:'Bearer '+token}});
        assert.equal(served.status,200,sprite);
        assert.equal(served.headers.get('content-type'),'image/png');
        assert.match(served.headers.get('cache-control'),/no-store/);
        const bytes=await readFile(new URL('../private/art/'+sprite+'.png',import.meta.url));
        assert.deepEqual(Buffer.from(await served.arrayBuffer()),bytes,sprite);
      }
    }
  }finally{if(server)await server.stop();await rm(dir,{recursive:true,force:true});}
});

test('somente uma observação recente abre uma nova janela AFK',async t=>{
  const db=openDatabase(':memory:');
  t.after(()=>db.close());
  const post=(path,body,token)=>worker.fetch(new Request('https://alca.test'+path,{
    method:'POST',headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},body:JSON.stringify(body),
  }),{NEXUS_DB:db});
  const registration=await post('/api/community/account',{name:'Teste de presença'});
  assert.equal(registration.status,201);
  const {token,player}=await registration.json();
  const state=JSON.parse(db.prepare('SELECT game FROM nexus_players WHERE id=?').bind(player.id).first().game);
  const start=Date.now()-60000;
  state.awayWindow={start,encounters:0,wins:0,gold:0,teamXp:0,reserveXp:0,recruitUids:[]};
  db.prepare('UPDATE nexus_players SET game=? WHERE id=?').bind(JSON.stringify(state),player.id).run();

  const sync=async observationAge=>{
    const res=await post('/api/game',{visible:true,checkpoints:true,observationAge},token);
    assert.equal(res.status,200);
    return (await res.json()).state.awayWindow.start;
  };
  assert.equal(await sync(40000),start);
  assert.ok(await sync(0)>start);
});

test('recuperação recusa cliente antigo sem gravar e atualiza o ranking só no final',async t=>{
  const db=openDatabase(':memory:');
  t.after(()=>db.close());
  const origin='https://alca.test';
  const post=(path,body,token,recoveryBatch)=>worker.fetch(new Request(origin+path,{
    method:'POST',
    headers:{Origin:origin,'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},
    body:JSON.stringify(body),
  }),{NEXUS_DB:db,RECOVERY_BATCH:recoveryBatch});
  const registration=await post('/api/community/account',{name:'Teste de recuperação'});
  assert.equal(registration.status,201);
  const {token,player}=await registration.json();
  const row=()=>db.prepare('SELECT game,revision,play_ms,last_seen,rare_units FROM nexus_players WHERE id=?').bind(player.id).first();
  const state=JSON.parse(row().game);
  state.clock=Date.now()-2*3600000;
  state.pending=makeBattle(state,state.clock);
  state.pending.recruit={id:'dio-over-heaven',shiny:false,trait:null,oddsBasis:'recruitable',odds:100000};
  state.pending.result={winner:0,reason:'eliminação',events:[]};
  db.prepare('UPDATE nexus_players SET game=?,last_seen=? WHERE id=?').bind(JSON.stringify(state),Date.now()-10000,player.id).run();

  const before=row();
  const serials=()=>db.prepare('SELECT counts FROM nexus_serials WHERE id=1').first().counts;
  const originalCounts=serials();
  const outdated=await post('/api/game',{visible:true},token);
  assert.equal(outdated.status,409);
  assert.equal((await outdated.json()).code,'CLIENT_UPDATE_REQUIRED');
  assert.deepEqual(row(),before);
  assert.equal(serials(),originalCounts);

  const sync=()=>post('/api/game',{visible:true,checkpoints:true},token);
  let response=await sync();
  assert.equal(response.status,200);
  let progress=await response.json();
  assert.equal(progress.catchingUp,true);
  assert.equal(row().last_seen,before.last_seen);
  assert.equal(row().rare_units,before.rare_units);
  assert.equal(row().play_ms,0);
  assert.ok(progress.processed<=19);
  response=await post('/api/game',{visible:true,checkpoints:true},token,'40');
  assert.equal(response.status,200);
  progress=await response.json();
  assert.equal(progress.catchingUp,true);
  assert.ok(progress.processed>=40&&progress.processed<=41);
  response=await post('/api/game',{visible:true,checkpoints:true,conservativeRecovery:true},token,'300');
  assert.equal(response.status,200);
  progress=await response.json();
  assert.equal(progress.catchingUp,true);
  assert.ok(progress.processed<=7);
  for(let batch=0;progress.catchingUp&&batch<200;batch++){
    response=await sync();
    assert.equal(response.status,200);
    progress=await response.json();
  }

  assert.ok(progress.state);
  assert.equal(row().play_ms,0);
  assert.ok(row().last_seen>before.last_seen);
  assert.ok(!JSON.parse(row().rare_units).some(unit=>unit.id==="dio-over-heaven"));
});

test('uma captura Prime salva sem chance aparece nos Destaques só do dono e na Comunidade',async t=>{
  const db=openDatabase(':memory:');
  t.after(()=>db.close());
  const call=(path,token,data)=>worker.fetch(new Request('https://alca.test'+path,{
    method:data?'POST':'GET',
    headers:{...(token?{Authorization:'Bearer '+token}:{}),...(data?{'Content-Type':'application/json'}:{})},
    body:data?JSON.stringify(data):undefined,
  }),{NEXUS_DB:db});
  const owner=await (await call('/api/community/account',null,{name:'Dono do Prime'})).json();
  const other=await (await call('/api/community/account',null,{name:'Outro Jogador'})).json();
  db.prepare('INSERT INTO nexus_prime_reveals(player,uid,character,shiny) VALUES(?,?,?,?)')
    .bind(owner.player.id,'legacy-capture','prime_tenchi',0).run();
  const expected={prime:true,id:'prime_tenchi',capture:'legacy-capture',shiny:0,rarityReference:null,name:'Kami Tenchi',portrait:'ap-prime-tenchi'};
  const ownerProfile=await (await call('/api/community/profile',owner.token)).json();
  assert.deepEqual(ownerProfile.showcase.find(unit=>unit.prime),expected);
  const otherProfile=await (await call('/api/community/profile',other.token)).json();
  assert.equal(otherProfile.showcase.some(unit=>unit.prime),false);
  const rankings=await (await call('/api/community/rankings',other.token)).json();
  assert.deepEqual(rankings.rarity.find(unit=>unit.prime),{
    ...expected,player:{id:owner.player.id,name:owner.player.name},
  });
});
