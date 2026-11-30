import assert from 'node:assert/strict';
import test from 'node:test';
import worker,{runModeAutomations} from '../public/_worker.js';
import {openDatabase} from '../server/sqlite.js';
import {authoritative} from './private-test-catalog.mjs';

async function account(t){
  const db=openDatabase(':memory:');
  t.after(()=>db.close());
  let token,now=Date.UTC(2026,10,30,16);
  t.mock.method(Date,'now',()=>now);
  const getRandomValues=crypto.getRandomValues.bind(crypto);
  let rewardDraw=120;
  t.mock.method(crypto,'getRandomValues',words=>
    words instanceof Uint32Array?words.fill(words.length===2?rewardDraw:120):getRandomValues(words));
  const post=async(path,body)=>{
    const res=await worker.fetch(new Request('http://localhost'+path,{method:'POST',
      headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},
      body:JSON.stringify(body)}),{NEXUS_DB:db,AUTOMATIC_MODES:true});
    const data=await res.json();
    assert.ok(res.ok,JSON.stringify(data));
    return data;
  };
  const created=await post('/api/community/account',{name:'Equipe AFK'});
  token=created.token;
  const {id}=created.player;
  const read=()=>db.prepare('SELECT game,last_seen,play_ms FROM nexus_players WHERE id=?').bind(id).first();
  const load=()=>JSON.parse(read().game);
  const edit=fn=>{
    const state=load();
    fn(state);
    db.prepare('UPDATE nexus_players SET game=?,revision=revision+1 WHERE id=?').bind(JSON.stringify(state),id).run();
  };
  edit(state=>{
    state.unlocked=14;state.running=false;state.paused=true;state.pending=null;
    const roster=['jotaro-over-heaven','aizen-transcendente','ultimate-madoka','gojo'];
    state.team=roster.map((id,i)=>{
      const uid='slot-'+i;
      state.collection.push({id,uid,xp:authoritative.game.xpTo(150),stars:5,traitSlots:[['Made in Heaven','Zenkai'],[]]});
      return uid;
    });
    state.leader=state.team[0];
  });
  return {
    load,edit,read,
    forcePrime:()=>{rewardDraw=0xffffffff;},
    discovery:()=>worker.fetch(new Request('http://localhost/api/discoveries'),{NEXUS_DB:db}).then(r=>r.json()),
    tick:at=>{now=at;return runModeAutomations(db,undefined,now);},
    toggle:(mode,enabled=true,skip=true)=>post('/api/game/mode-auto',{mode,enabled,skip}),
    action:action=>post('/api/game',{action,checkpoints:true,visible:false}),
  };
}

test('a Expedição continua sem requisições, passa pelo acampamento e para ao concluir',async t=>{
  const player=await account(t);
  const started=await player.action({type:'expeditionStart',sequence:0,difficulty:'treino'});
  assert.equal(started.changed,true);
  assert.equal(started.automaticModes,true);
  const {modeAuto}=await player.toggle('expedition');
  const presence=player.read();
  assert.deepEqual(await player.discovery(),{singular:false});
  player.forcePrime();
  assert.equal(player.tick(modeAuto.due-1),0);
  assert.equal(player.tick(modeAuto.due),1);
  let state=player.load();
  assert.equal(state.expedition.run.replay.floor,1);
  assert.equal(state.expedition.run.recruits.length,1);
  assert.ok(state.expedition.run.recruits[0].unit.serial>0);
  assert.equal(state.modeAuto.due,modeAuto.due+2500);
  assert.equal(player.tick(modeAuto.due),0);
  assert.equal(player.read().last_seen,presence.last_seen);
  assert.equal(player.read().play_ms,presence.play_ms);
  assert.deepEqual(await player.discovery(),{singular:false,prime:true,primeCards:[{id:'prime_zeno',name:'Zeno',sprite:'ap-prime-zeno'}]});

  player.edit(draft=>{draft.expedition.run.floor=5;});
  player.tick(state.modeAuto.due);
  state=player.load();
  assert.equal(state.expedition.run.replay.floor,6);

  player.edit(draft=>{
    draft.expedition.run.floor=49;
    draft.expedition.run.health=draft.expedition.run.party.map(()=>1);
  });
  player.tick(state.modeAuto.due);
  state=player.load();
  assert.equal(state.expedition.run.status,'complete');
  assert.equal(state.expedition.run.replay.floor,50);
  assert.equal(state.modeAuto,undefined);
  assert.equal(player.tick(modeAuto.due+86400000),0);
});

test('a Torre espera a equipe, permite pausar e para na primeira derrota',async t=>{
  const player=await account(t);
  let {modeAuto}=await player.toggle('tower',true,false);
  player.edit(state=>{state.recovery={[state.team[0]]:modeAuto.due+9000};});
  player.tick(modeAuto.due);
  let state=player.load();
  assert.ok(!state.ballRun);
  assert.equal(state.modeAuto.due,modeAuto.due+9000);
  const first=state.modeAuto.due;
  player.tick(first);
  state=player.load();
  assert.equal(state.towerCleared,1);
  assert.equal(state.automaticTowerReplay.result,'Vitória');
  assert.equal(state.modeAuto.due,first+2000+Math.ceil(state.ballRun.seconds*1000));
  const manual=await player.action({type:'tower',sequence:state.ballSequence,floor:2});
  assert.equal(manual.changed,false);
  assert.equal((await player.toggle('tower',false)).modeAuto,null);
  assert.equal(player.tick(state.modeAuto.due),0);

  player.edit(draft=>{
    draft.team=[draft.collection.find(unit=>unit.id==='yamcha').uid];
    draft.leader=draft.team[0];
    draft.towerCleared=999;
  });
  ({modeAuto}=await player.toggle('tower'));
  player.tick(modeAuto.due);
  state=player.load();
  assert.equal(state.automaticTowerReplay.floor,1000);
  assert.equal(state.automaticTowerReplay.result,'Derrota');
  assert.equal(state.towerCleared,999);
  assert.equal(state.modeAuto,undefined);
  assert.equal(player.tick(modeAuto.due+86400000),0);
});

test('a Expedição para ao perder e não consome outra tentativa',async t=>{
  const player=await account(t);
  player.edit(state=>{
    state.team=[state.collection.find(unit=>unit.id==='yamcha').uid];
    state.leader=state.team[0];
  });
  const started=await player.action({type:'expeditionStart',sequence:0,difficulty:'extrema'});
  assert.equal(started.changed,true);
  player.edit(state=>{
    state.expedition.run.floor=50;
    state.expedition.run.health=[.001];
  });
  const {modeAuto}=await player.toggle('expedition');
  player.tick(modeAuto.due);
  const saved=player.load();
  assert.equal(saved.expedition.run.replay.result,'Derrota');
  assert.equal(saved.expedition.run.status,'lost');
  assert.equal(saved.modeAuto,undefined);
  assert.deepEqual(saved.expedition.attempts,{extrema:1});
  assert.equal(player.tick(modeAuto.due+86400000),0);
});
