import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import test from 'node:test';
import worker from '../public/_worker.js';
import {applyExpeditionHealth,ATTEMPTS,DIFFICULTIES,expeditionOutcome,FLOORS,luckMultiplier} from '../public/expedition-rules.js';
import {createDuel,finishDuel} from '../public/duel.js';
import {CHARACTERS,WORLDS,fighter,xpFor} from '../public/game.js';
import {expeditionAction,expeditionEnemies,expeditionRecruit,expeditionRecruits,tierWeights} from '../server/expedition.js';
import {authoritative} from './private-test-catalog.mjs';
import {openDatabase} from '../server/sqlite.js';
import {createRareAlerts} from '../server/rare-alerts.js';

const {TRAITS}=authoritative.game;
const xpTo=level=>Array.from({length:level-1},(_,index)=>xpFor(index+1)).reduce((sum,cost)=>sum+cost,0);

test('50 encontros têm cenário e adversários da build; a tabela sorteia todas as raridades',()=>{
  const pools=Array.from({length:10},(_,i)=>[{id:String(i+1)}]);
  for(const difficulty of Object.keys(DIFFICULTIES)){
    let previous=0;
    const secretFactor={treino:.35,leve:.50,padrao:.65,dificil:.80,extrema:.90}[difficulty];
    for(let floor=1;floor<=FLOORS;floor++){
      const weights=tierWeights(floor,difficulty);
      const luck=luckMultiplier(floor,difficulty);
      assert.ok(luck>previous);
      previous=luck;
      assert.ok(weights[0]>=.05);
      assert.ok(weights.every(p=>p>0));
      assert.ok(Math.abs(weights.reduce((sum,p)=>sum+p,0)-1)<1e-12);
      assert.ok(Math.abs(weights[8]-.000008*luck)<1e-12);
      assert.ok(Math.abs(weights[9]-.0000025*luck)<1e-12);
      assert.ok(Math.abs(weights[6]-.00032*luck*secretFactor)<1e-12);
      let start=0;
      for(const [i,p] of weights.entries()){
        const draws=[start+p/2,0,.5,.99];
        assert.equal(expeditionRecruit(floor,difficulty,pools,()=>draws.shift(),TRAITS).id,String(i+1));
        start+=p;
      }
    }
  }
  const styles=readFileSync(new URL('../public/style.css',import.meta.url),'utf8');
  const scenes=new Map([...styles.matchAll(/\[data-world="(\d+)"\]\{--paisagem:url\("(art\/worlds\/[^"]+)"\)\}/g)]
    .map(([,world,path])=>[Number(world),path]));
  assert.match(styles,/#duel-field\{[^}]*aspect-ratio:2/);
  assert.match(styles,/#duel-field\[data-expedition\]\[data-world\]\{[^}]*center\/cover/);
  const publicRules=readFileSync(new URL('../public/expedition-rules.js',import.meta.url),'utf8');
  assert.doesNotMatch(publicRules,/tierWeights|BASE_WEIGHTS/);
  let lastWorld=null,changes=0;
  for(let floor=1;floor<=FLOORS;floor++){
    const game={fighter,WORLDS,xpTo,CHARACTERS};
    const normal=expeditionEnemies(floor,'padrao',150,game);
    const hard=expeditionEnemies(floor,'dificil',150,game);
    const extreme=expeditionEnemies(floor,'extrema',150,game);
    if(normal.world!==lastWorld)changes++;
    lastWorld=normal.world;
    assert.ok(WORLDS[normal.world],`cenário do encontro ${floor}`);
    const scene=scenes.get(normal.world);
    assert.ok(scene&&existsSync(new URL('../public/'+scene,import.meta.url)),`arte do encontro ${floor}`);
    for(const [i,enemy] of normal.right.entries()){
      assert.ok(enemy.tier<9);
      assert.ok(existsSync(new URL('../public/art/'+enemy.sprite+'.png',import.meta.url)),enemy.sprite);
      assert.ok(extreme.right[i].hp>hard.right[i].hp);
      assert.ok(hard.right[i].hp>enemy.hp);
      if(floor>=40)assert.ok(extreme.right[i].attack>hard.right[i].attack);
      for(const tuned of [hard.right[i],extreme.right[i]]){
        assert.equal(tuned.defense,enemy.defense);
        assert.equal(tuned.resistance,enemy.resistance);
      }
    }
  }
  assert.ok(changes>=40);
  const extremeWeights=Array.from({length:FLOORS},(_,i)=>tierWeights(i+1,'extrema'));
  assert.ok(Math.abs(extremeWeights.at(-1)[7]-.001100125)<1e-12);
  const noTranscendent=extremeWeights.reduce((chance,weights)=>chance*(1-weights[7]),1);
  const chanceInFiveClears=1-noTranscendent**5;
  assert.ok(chanceInFiveClears>.13&&chanceInFiveClears<.135);
});

test('Expedição salva tentativa, protege recompensa contra reenvio e preserva Arena, Torre e campanha',async t=>{
  const db=openDatabase(':memory:');
  t.after(()=>db.close());
  const messages=[];
  const rareAlerts=createRareAlerts(db,{url:'https://discord.com/api/webhooks/test',role:'123456789012345678'},{
    send:async(_,options)=>{messages.push(JSON.parse(options.body));return new Response('{}');}
  });
  let token;
  const api=async(path,body)=>worker.fetch(new Request('https://expedition.test'+path,{
    method:'POST',headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},body:JSON.stringify(body),
  }),{NEXUS_DB:db,rareAlerts});
  const registration=await api('/api/community/account',{name:'Teste Expedição'});
  assert.equal(registration.status,201);
  const auth=await registration.json();
  token=auth.token;
  const campaign=()=>JSON.parse(db.prepare('SELECT game FROM nexus_players WHERE id=?').bind(auth.player.id).first().game);
  const persist=state=>db.prepare('UPDATE nexus_players SET game=? WHERE id=?').bind(JSON.stringify(state),auth.player.id).run();
  const action=async action=>{
    const response=await api('/api/game',{visible:true,checkpoints:true,action});
    assert.equal(response.status,200);
    return response.json();
  };
  const enter={type:'expeditionStart',sequence:0,difficulty:'treino'};
  assert.equal((await action(enter)).changed,false);
  const saved=campaign();
  Object.assign(saved,{world:14,unlocked:14,completed:true,autoRoutes:false,running:false,paused:true,pending:null,
    ballSequence:25,towerCleared:18,weeklyTower:{week:'2026-11-23',cleared:7}});
  for(const [i,id] of ['yujiro','tokyo-arima','albedo','shalltear'].entries()){
    const uid='test-'+i;
    saved.collection.push({id,uid,xp:xpTo(150),shiny:false,serial:2,traitSlots:[['Instinto Superior','Zenkai']]});
    saved.team[i]=uid;
  }
  saved.leader=saved.team[0];
  saved.autoSell={enabled:true,tiers:[10],keepFirstNormal:false,shinyRule:'none',minTraitTier:9};
  persist(saved);
  let result=await action({...enter,difficulty:'toString'});
  assert.equal(result.changed,false);
  result=await action(enter);
  assert.equal(result.changed,true);
  assert.deepEqual(result.state.expedition.run.party[0].traits,['Instinto Superior','Zenkai']);
  assert.equal(result.state.expedition.attempts.treino,1);
  assert.equal((await action(enter)).changed,false);
  assert.equal((await action({type:'expeditionFight',floor:20,sequence:1})).changed,false);

  // Force the actual server draw into the last tier without changing combat randomness.
  const getRandomValues=crypto.getRandomValues.bind(crypto);
  let rewardDraw=0xffffffff;
  t.mock.method(crypto,'getRandomValues',words=>
    words instanceof Uint32Array&&words.length===2?words.fill(rewardDraw):getRandomValues(words));
  const discoveries=() => worker.fetch(new Request('https://expedition.test/api/discoveries'),{NEXUS_DB:db}).then(r=>r.json());
  assert.deepEqual(await discoveries(),{singular:false});
  const fight={type:'expeditionFight',floor:1,sequence:1};
  const replies=await Promise.all([action(fight),action(fight)]);
  assert.equal(replies.filter(reply=>reply.changed).length,1);
  await rareAlerts.flush();
  assert.equal(messages.length,1);
  assert.match(messages[0].content,/^<@&123456789012345678> .*\n“/s);
  assert.doesNotMatch(messages[0].content,/Teste Expedição|Prime|Zeno/);
  result=replies.find(reply=>reply.changed);
  const {state}=result;
  const {run}=state.expedition;
  const replay=run.replay;
  assert.equal(replay.result,'Vitória');
  const playback=applyExpeditionHealth(createDuel(replay.left,replay.right,replay.limit,replay.launchSeed),replay.left);
  assert.equal(expeditionOutcome(finishDuel(playback)),replay.result);
  assert.equal(run.status,'camp');
  assert.equal(run.floor,1);
  assert.equal(state.collection.length,saved.collection.length+1);
  assert.ok(replay.recruit.serial>0);
  assert.deepEqual(run.recruits,[{floor:1,sequence:replay.sequence,unit:replay.recruit}]);
  assert.equal(state.primeScenes[replay.recruit.id].uid,replay.recruit.uid);
  assert.equal(state.primeScenes[replay.recruit.id].seen,false);
  assert.ok(result.catalog.some(card=>card.card.id===replay.recruit.id&&card.card.tier===10));
  assert.deepEqual(await discoveries(),{singular:false,prime:true,primeCards:[{id:'prime_zeno',name:'Zeno',sprite:'ap-prime-zeno'}]});
  const rankings=await worker.fetch(new Request('https://expedition.test/api/community/rankings',{
    headers:{Authorization:'Bearer '+token},
  }),{NEXUS_DB:db}).then(r=>r.json());
  assert.deepEqual(rankings.rarity.filter(row=>row.prime),[{
    prime:true,id:replay.recruit.id,capture:replay.recruit.uid,shiny:0,rarityReference:{odds:80052860,traitKnown:true},name:'Zeno',portrait:'ap-prime-zeno',odds:replay.recruit.odds,oddsBasis:'recruitable',player:{id:auth.player.id,name:auth.player.name},
  }]);
  assert.doesNotMatch(JSON.stringify(rankings),/prime_truth|prime_tenchi|ap-prime-(truth|tenchi)/);
  assert.equal(state.ballSequence,saved.ballSequence);
  assert.equal(state.towerCleared,saved.towerCleared);
  assert.deepEqual(state.weeklyTower,saved.weeklyTower);
  assert.equal(state.wins,saved.wins);
  assert.equal(state.gold,saved.gold);

  const serverState=campaign();
  serverState.expedition.run.floor=5;
  serverState.expedition.run.health=[0,.6,1,1];
  persist(serverState);
  const rest={type:'expeditionRest',sequence:2,index:0};
  result=await action(rest);
  assert.equal(result.changed,true);
  assert.equal(result.state.expedition.run.health[0],.35);
  assert.equal((await action({...rest,sequence:3,index:1})).changed,false);
  assert.equal((await action({type:'expeditionLeave',sequence:3})).changed,true);
  const capped=campaign();
  capped.expedition.attempts.treino=ATTEMPTS;
  persist(capped);
  assert.equal((await action({...enter,sequence:4})).changed,false);
  assert.equal((await action({...enter,sequence:4,difficulty:'extrema'})).changed,true);
  const previousDay=campaign();
  previousDay.expedition.day='2020-01-01';
  previousDay.expedition.run.status='left';
  persist(previousDay);
  result=await action({...enter,sequence:5});
  assert.equal(result.changed,true);
  assert.deepEqual(result.state.expedition.attempts,{treino:1});

  const beforeSale=campaign();
  beforeSale.autoSell.tiers=[5];
  persist(beforeSale);
  const weights=tierWeights(1,'treino');
  rewardDraw=Math.floor((weights.slice(0,4).reduce((a,b)=>a+b,0)+weights[4]/2)*2**32);
  const sellFight={type:'expeditionFight',floor:1,sequence:6};
  const soldReplies=await Promise.all([action(sellFight),action(sellFight)]);
  assert.equal(soldReplies.filter(reply=>reply.changed).length,1);
  const afterSale=campaign();
  const {replay:soldReplay,recruits:soldRecruits}=afterSale.expedition.run;
  assert.equal(soldReplay.result,'Vitória');
  assert.ok(soldReplay.recruit.serial>0);
  assert.deepEqual(soldReplay.sale,{gold:350,essence:1});
  assert.deepEqual(soldRecruits,[{floor:1,sequence:7,unit:soldReplay.recruit,sale:soldReplay.sale}]);
  assert.equal(afterSale.collection.length,beforeSale.collection.length);
  assert.ok(afterSale.dex.normal.includes(soldReplay.recruit.id));
  assert.equal(afterSale.gold,beforeSale.gold+350);
  assert.equal(afterSale.items.essence,(beforeSale.items?.essence??0)+1);
});

test('a Expedição aceita vitória por PV no tempo apenas contra chefes',()=>{
  const match={result:'Vitória',sides:[{}, {slot:0,team:[{hp:1}]}]};
  assert.equal(expeditionOutcome(match),'Derrota');
  match.sides[1].team[0].bossShieldHp=1;
  assert.equal(expeditionOutcome(match),'Vitória');
  delete match.sides[1].team[0].bossShieldHp;
  match.sides[1].slot=1;
  assert.equal(expeditionOutcome(match),'Vitória');
});

test('a tentativa mantém todos os recrutas mesmo após derrota ou remoção da coleção',()=>{
  const starter={uid:'starter',id:'gojo',xp:xpTo(150)};
  const state={unlocked:14,team:[starter.uid],leader:starter.uid,positions:{},collection:[starter]};
  const game={ fighter,WORLDS,xpTo,CHARACTERS,TRAITS,readyAt:()=>0,dexMastery:()=>null,levelCap:()=>150,
    settleCapture:authoritative.game.settleCapture };
  let result='Vitória';
  const captures=[];
  const context={
    game,day:'2026-11-29',createDuel:(left,right,limit,seed)=>({launchSeed:seed,sides:[{team:left.map(f=>({...f,maxHp:f.hp}))}]}),
    finishDuel:match=>match,applyHealth:(match)=>match,outcome:()=>result,captures,
    pools:Array.from({length:10},()=>[{id:'yamcha'}]),random:()=>0.5,
  };
  const action=(type,extra={})=>expeditionAction(state,{type,sequence:state.expedition?.sequence??0,...extra},1,context);
  assert.equal(action('expeditionStart',{difficulty:'treino'}),true);
  for(let floor=1;floor<=5;floor++)assert.equal(action('expeditionFight',{floor}),true);
  const {run}=state.expedition;
  assert.deepEqual(run.recruits.map(({floor})=>floor),[1,2,3,4,5]);
  assert.equal(new Set(run.recruits.map(({unit})=>unit.uid)).size,5);
  assert.equal(new Set(run.launchSeeds).size,5);
  assert.equal(run.replay.launchSeed,run.launchSeeds.at(-1));

  const old={...run,recruits:undefined};
  const legacyRecruits=expeditionRecruits(old,state.collection);
  assert.deepEqual(legacyRecruits,run.recruits);
  const previousAttempt={...starter,uid:'expedition-1'};
  assert.deepEqual(expeditionRecruits(old,[previousAttempt,...state.collection]),run.recruits);
  state.collection.splice(1);
  result='Derrota';
  assert.equal(action('expeditionFight',{floor:6}),true);
  assert.equal(run.status,'lost');
  assert.equal(run.recruits.length,5);
  assert.equal(run.replay.recruit,undefined);
  assert.equal(captures.length,5);

  assert.equal(action('expeditionStart',{difficulty:'treino'}),true);
  assert.deepEqual(state.expedition.run.recruits,[]);
  state.expedition.run.status='camp';
  state.expedition.run.floor=49;
  result='Vitória';
  assert.equal(action('expeditionFight',{floor:50}),true);
  assert.equal(state.expedition.run.status,'complete');
  assert.deepEqual(state.expedition.run.recruits.map(({floor})=>floor),[50]);
});

test('cada Trait é mais rara na Expedição e a raridade do recruta usa a chance nova',()=>{
  const pools=Array.from({length:10},()=>[{id:'yamcha'}]);
  const roll=(value,shinyRoll=.1,difficulty='padrao',floor=1)=>{
    const draws=[0,0,shinyRoll,value];
    return expeditionRecruit(floor,difficulty,pools,()=>draws.shift(),TRAITS);
  };
  const weights=tierWeights(1,'padrao');
  let cursor=0;
  for(const trait of TRAITS){
    const factor=trait.tier<=2?2:trait.tier<=4?3:4;
    const chance=1/(trait.odds*factor);
    const sample=cursor+chance/2;
    assert.equal(roll(sample).trait,trait.name);
    assert.equal(roll(sample,.1,'extrema',50).trait,trait.name);
    const shiny=roll(sample,.01);
    assert.equal(shiny.shiny,true);
    assert.equal(shiny.odds,Math.round(1/(weights[0]*.05*chance)));
    cursor+=chance;
  }
  assert.ok(cursor<.28);
  assert.equal(roll(cursor+.001).trait,null);
  assert.equal(roll(.999).odds,Math.round(1/(weights[0]*.95*(1-cursor))));
  assert.equal(authoritative.game.recruitTrait(()=>0).probability,1/TRAITS[0].odds);
});

test('a venda de recompensas preserva cópias protegidas pelo Auto-sell',()=>{
  const {game}=authoritative;
  const keep=(unit,settings)=>{
    const state=game.fresh(Date.UTC(2026,10,30),1);
    state.autoSell={enabled:true,tiers:[1],keepFirstNormal:false,shinyRule:'none',minTraitTier:9,...settings};
    assert.equal(game.settleCapture(state,{id:'yamcha',uid:'nova',xp:0,...unit}),null);
    assert.ok(state.collection.some(copy=>copy.uid==='nova'));
  };
  keep({},{enabled:false});
  keep({},{tiers:[2]});
  keep({},{keepCharacters:['yamcha']});
  const first=game.fresh(Date.UTC(2026,10,30),1);
  first.collection=first.collection.filter(unit=>unit.id!=='yamcha');
  first.autoSell={enabled:true,tiers:[1],keepFirstNormal:true};
  assert.equal(game.settleCapture(first,{id:'yamcha',uid:'primeira',xp:0}),null);
  assert.ok(first.collection.some(unit=>unit.uid==='primeira'));
  keep({shiny:true},{shinyRule:'all'});
  keep({shiny:true},{shinyRule:'first'});
  keep({trait:'Zenkai'},{minTraitTier:6});
});
