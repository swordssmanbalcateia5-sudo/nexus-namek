import {authoritative,hydrateTestCatalog} from './private-test-catalog.mjs';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import worker from '../public/_worker.js';
import {openDatabase} from '../server/sqlite.js';
import {createDuel,stepDuel} from '../public/duel.js';
import {CHARACTERS,fighter,fresh,makeBattle,spriteFor} from '../public/game.js';

hydrateTestCatalog();

const ids=['dio-over-heaven','goku-xeno-limite-rompido','saitama-eco-do-futuro'];
test('os três Singulares entram na Arena com arte e habilidades de campo e banco',()=>{
  const unit=id=>fighter({uid:id,id,xp:0});
  for(const id of ids){
    assert.equal(CHARACTERS[id].tier,9);
    for(const shiny of [true,false]){
      const path=new URL('../private/art/'+spriteFor({id,shiny})+'.png',import.meta.url);
      assert.equal(readFileSync(path).subarray(1,4).toString(),'PNG');
    }
    const tank={...unit('piccolo'),kind:'tanker-test',hp:500000};
    for(const reserve of [false,true]){
      const lineup=reserve?[tank,unit(id)]:[unit(id)];
      const match=createDuel(lineup,[tank],20,123);
      for(let i=0;i<260;i++)stepDuel(match);
      assert.ok(match.skills.some(s=>s.side===0&&s.slot===Number(reserve)&&s.role===(reserve?'reserva':'principal')));
      assert.ok(match.combat.log.every(e=>e.hp===undefined||Number.isFinite(e.hp)));
    }
  }
});

test('uma derrota mantém o segredo e capturas simultâneas revelam a raridade com seriais distintos',async t=>{
  const db=openDatabase(':memory:');
  t.after(()=>db.close());
  const env={NEXUS_DB:db};
  const request=async(path,body,token)=>{
    const res=await worker.fetch(new Request('https://alca.test'+path,body===undefined?{}:{
      method:'POST',headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},body:JSON.stringify(body)
    }),env);
    return [res.status,await res.json()];
  };
  assert.deepEqual(await request('/api/discoveries'),[200,{singular:false}]);
  const [registered,account]=await request('/api/community/account',{name:'Teste Singular'});
  const [registeredPeer,peer]=await request('/api/community/account',{name:'Outro Singular'});
  assert.equal(registered,201);
  assert.equal(registeredPeer,201);
  const now=Date.now();
  const state=fresh(now-500,7);
  state.pending=makeBattle(state,now-200);
  state.pending.end=now-1;
  state.pending.recruit={id:ids[0],shiny:false,trait:null,oddsBasis:'recruitable',odds:100000};
  state.pending.result={winner:1,reason:'eliminação',events:[]};
  const seedBattle=(id=account.player.id)=>db.prepare('UPDATE nexus_players SET game=? WHERE id=?').bind(JSON.stringify(state),id).run();
  seedBattle();
  assert.equal((await request('/api/game',{},account.token))[0],200);
  assert.deepEqual(await request('/api/discoveries'),[200,{singular:false}]);
  state.pending.result.winner=0;
  seedBattle();
  seedBattle(peer.player.id);
  const [[status,synced],[peerStatus,peerSynced]]=await Promise.all([
    request('/api/game',{},account.token),request('/api/game',{},peer.token)
  ]);
  assert.equal(status,200);
  assert.equal(peerStatus,200);
  const recruited=synced.state.collection.find(unit=>unit.id===ids[0]);
  const peerRecruited=peerSynced.state.collection.find(unit=>unit.id===ids[0]);
  assert.deepEqual([recruited.serial,peerRecruited.serial].sort((a,b)=>a-b),[1,2]);
  assert.deepEqual(await request('/api/discoveries'),[200,{singular:true,singularTotal:6,
    singularCards:[{id:ids[0],name:'DIO Over Heaven',sprite:'ap-dio-over-heaven'}]}]);
  const [sold]=await request('/api/game',{action:{type:'sell',uid:recruited.uid}},account.token);
  assert.equal(sold,200);
  assert.deepEqual(await request('/api/discoveries'),[200,{singular:true,singularTotal:6,
    singularCards:[{id:ids[0],name:'DIO Over Heaven',sprite:'ap-dio-over-heaven'}]}]);
});
