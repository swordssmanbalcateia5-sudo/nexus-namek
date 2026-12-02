import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import worker,{authorizePrivateArt} from '../public/_worker.js';
import {applyGameAction,fresh,protectedRerollTraits} from '../public/game.js';
import {openDatabase} from '../server/sqlite.js';

test('reroll só exige a confirmação das traits protegidas que podem ser perdidas',()=>{
  const state=fresh(0,7),u=state.collection[0];
  state.traitItems=4;state.items={traitLock:1};
  u.traitSlots=[['Full Counter','Zenkai'],[]];
  assert.equal(applyGameAction(state,{type:'setRerollProtection',traits:['Full Counter']},0),true);
  assert.deepEqual(protectedRerollTraits(state,u,0),['Full Counter']);
  const roll={type:'reroll',uid:u.uid,slot:0,roll:0};
  assert.equal(applyGameAction(state,roll,0),false);
  assert.equal(state.traitItems,4);
  assert.equal(applyGameAction(state,{...roll,confirmedTraits:['Full Counter']},0),true);
  assert.equal(state.traitItems,3);
  u.traitSlots[0]=['Full Counter','Zenkai'];
  assert.equal(applyGameAction(state,{...roll,roll:1,lockTrait:'Full Counter'},0),true);
  assert.equal(state.items.traitLock,0);
  assert(u.traitSlots[0].includes('Full Counter'));
  assert.equal(applyGameAction(state,{...roll,roll:2,slot:1},0),true);
});

test('catálogo autoritativo e imagens privadas exigem captura e isolam as variantes',async t=>{
  const db=openDatabase(':memory:');
  t.after(()=>db.close());
  const env={NEXUS_DB:db};
  const id='dio-over-heaven',sprite='ap-'+id;
  for(const file of ['game.js','mundo-15-kits.js','build71-kits.js','sw.js']){
    const source=await readFile(new URL('../public/'+file,import.meta.url),'utf8');
    assert(!source.includes(id),file);
    assert(!source.includes('prime_zeno'),file);
  }
  const req=(path,token,body)=>worker.fetch(new Request('https://alca.test'+path,{
    method:body===undefined?'GET':'POST',
    headers:{...(token?{Authorization:'Bearer '+token}:{}),'Content-Type':'application/json'},
    body:body===undefined?undefined:JSON.stringify(body),
  }),env).then(r=>r.json());
  const account=await req('/api/community/account',null,{name:'Dono Singular'});
  const peer=await req('/api/community/account',null,{name:'Outro Jogador'});
  const request=token=>new Request('https://alca.test/api/private-art/'+sprite,{headers:{Authorization:'Bearer '+token}});
  assert.equal(await authorizePrivateArt(db,request(account.token),sprite),false);
  const now=Date.now(),save=fresh(now,12);
  save.collection.push({id,uid:'owned',xp:0,serial:1,shiny:false});
  const store=db.prepare('UPDATE nexus_players SET game=? WHERE id=?');
  store.bind(JSON.stringify(save),account.player.id).run();
  const captured=await req('/api/game',account.token,{checkpoints:true});
  const catalog=captured.catalog.find(x=>x.card.id===id);
  assert.equal(catalog.sprite,sprite);
  assert.equal(catalog.shiny,null);
  assert.equal(await authorizePrivateArt(db,request(account.token),sprite),true);
  assert.equal(await authorizePrivateArt(db,request(account.token),sprite+'-shiny'),false);
  assert.equal(await authorizePrivateArt(db,request(peer.token),sprite),false);
  const outsider=await req('/api/game',peer.token,{checkpoints:true});
  assert(!JSON.stringify(outsider).includes(id));
  const probe=await req('/api/community/profile/'+account.player.id,peer.token);
  assert(!JSON.stringify(probe).includes(id));
});


test('a arte privada que volta a carregar substitui o retrato de um resumo já aberto',async()=>{
  const app=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
  const code=app.slice(app.indexOf('const hiddenCards='),app.indexOf('const note ='));
  const sprite='ap-singular-test',id='singular_test';
  const image={src:'art/fighter.png',dataset:{privatePortrait:sprite}};
  let attempts=0;
  const runtime=vm.createContext({
    CHARACTERS:{},SKILL_EFFECTS:{},collectedSingularKits:{},collectedPrimeKits:{},secretEffectURLs:new Map(),PRIME_TIER:10,
    URL:{createObjectURL:()=> 'blob:tenchi'},esc:value=>value,
    document:{querySelectorAll:()=>[image]},
    community:{generation:()=>1,secretArt:async()=>{
      if(++attempts===1)throw Error('arte temporariamente indisponível');
      return new Blob(['png'],{type:'image/png'});
    }},
    catalog:[{card:{id,kind:id,tier:9,sprite},sprite,shiny:null}],sprite,
  });
  vm.runInContext(code,runtime);
  const evaluate=code=>vm.runInContext(code,runtime);
  assert.equal(await evaluate('syncSecretCatalog(catalog)'),false);
  assert.match(evaluate('img(sprite)'),/data-private-portrait="ap-singular-test"/);
  assert.equal(image.src,'art/fighter.png');
  assert.equal(await evaluate('syncSecretCatalog(catalog)'),true);
  assert.equal(image.src,'blob:tenchi');
  assert.equal(image.dataset.privatePortrait,undefined);
  assert.doesNotMatch(evaluate('img(sprite)'),/data-private-portrait/);
  assert.equal(await evaluate('syncSecretCatalog(catalog)'),false);
  assert.equal(attempts,2);
});

test('Índice revela personagens públicos sem contar capturas de outras contas',async()=>{
  const app=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
  const code=app.slice(app.indexOf('function renderSecretDex('),app.indexOf('function renderDex('));
  const runtime=vm.createContext({
    TIERS:[,,,,,,,, 'Singular','Prime'],publicSecrets:new Map(),esc:value=>value,state:{collection:[]},indexUids:[],
    CHARACTERS:{prime_tenchi:{tier:10}},
    img:sprite=>'<img src="'+sprite+'">',spriteFor:unit=>'ap-prime-tenchi',
    unitLabel:unit=>'Kami Tenchi',
  });
  vm.runInContext(code,runtime);
  const evaluate=code=>vm.runInContext(code,runtime);
  assert.equal(evaluate('renderSecretDex(indexUids,10,false,3)'),'');
  const revealed=evaluate('renderSecretDex(indexUids,10,true,3)');
  assert.match(revealed,/>Prime <small>0\/3<\/small>/);
  assert.doesNotMatch(revealed,/Kami Tenchi|ap-prime/);
  evaluate('publicSecrets.set("prime_tenchi",{id:"prime_tenchi",name:"Kami Tenchi",sprite:"ap-prime-tenchi",tier:10})');
  const publicIndex=evaluate('renderSecretDex(indexUids,10,true,3)');
  assert.match(publicIndex,/Kami Tenchi<\/strong><small>Não descoberto/);
  assert.match(publicIndex,/>Prime <small>0\/3<\/small>/);
  assert.equal((publicIndex.match(/class="silhouette"/g)??[]).length,2);
  evaluate('state.collection.push({id:"prime_tenchi",uid:"own"},{id:"prime_tenchi",uid:"copy"})');
  assert.match(evaluate('renderSecretDex(indexUids,10,true,3)'),/<img src="ap-prime-tenchi">.*Kami Tenchi.*2 na coleção/);
  assert.equal(runtime.indexUids.join(','),'own');
  evaluate('state.dex={normal:["prime_tenchi"]};state.collection=[]');
  assert.match(evaluate('renderSecretDex([],10,true,3)'),/Já descoberto · 0 cópias/);
});

test('cutscene pendente abre após captura e pode ser retomada após falha',async()=>{
  const app=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
  const playback=app.slice(app.indexOf('const primeDialog='),app.indexOf("document.addEventListener('change',event=>",app.indexOf('const primeDialog=')));
  const queue=app.slice(app.indexOf('function queuePrime(){'),app.indexOf("$('#away-dialog').addEventListener('cancel'"));
  const videoHandlers=new Map(), elements=new Map(), actions=[];
  const element=selector=>{
    if(!elements.has(selector))elements.set(selector,{open:false,hidden:true,
      showModal(){this.open=true;},close(){this.open=false;},
      addEventListener(name,listen){if(selector==='#prime-video')videoHandlers.set(name,listen);},
      pause(){},removeAttribute(){},load(){},async play(){}});
    return elements.get(selector);
  };
  let downloads=0,readyToPlay;
  const played=new Promise(resolve=>{readyToPlay=resolve;});
  element('#prime-video').play=async()=>readyToPlay();
  const id='prime_tenchi';
  const state={collection:[{id}],primeScenes:{[id]:{uid:'capture',seen:false}}};
  const runtime=vm.createContext({
    $:element,AbortController,URL:{createObjectURL:()=> 'blob:video',revokeObjectURL(){}},
    community:{ready:()=>true,generation:()=>1,primeVideo:async()=>{
      if(++downloads===1)throw Error('Cutscene indisponível.');
      return new Blob(['video'],{type:'video/mp4'});
    }},
    transaction:async action=>{actions.push(action);state.primeScenes[id].seen=true;return true;},
    document:{hidden:false,hasFocus:()=>true},state,
    fightContext:null,savedFights:new Map(),requestingExpedition:false,expeditionPlaying:()=>false,
  });
  vm.runInContext(playback+queue,runtime);
  vm.runInContext('queuePrime()',runtime);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(downloads,1);
  assert.equal(element('#prime-retry').hidden,false);
  assert.equal(state.primeScenes[id].seen,false);
  assert.equal(actions.length,0);
  element('#prime-retry').onclick();
  await played;
  assert.equal(downloads,2);
  assert.equal(actions.length,0);
  assert.equal(element('#prime-video').muted,false);
  await videoHandlers.get('playing')();
  element('#prime-close').onclick();
  vm.runInContext('attemptedPrime.clear();queuePrime()',runtime);
  assert.equal(element('#prime-dialog').open,false);
  assert.equal(downloads,2);
  assert.equal(actions.length,1);
  assert.equal(actions[0].id,id);
  assert.equal(state.primeScenes[id].seen,true);
});

test('Kami Tenchi revelado equipa em perfis e amistosos sem divulgar outros Prime',async t=>{
  const db=openDatabase(':memory:');
  t.after(()=>db.close());
  const api=async(path,token,body)=>{
    const res=await worker.fetch(new Request('https://alca.test'+path,{
      method:body===undefined?'GET':'POST',
      headers:{...(token?{Authorization:'Bearer '+token}:{}),'Content-Type':'application/json'},
      body:body===undefined?undefined:JSON.stringify(body),
    }),{NEXUS_DB:db});
    assert.ok(res.ok,await res.clone().text());
    return res.json();
  };
  const owner=await api('/api/community/account',null,{name:'Dono de Kami'});
  const viewer=await api('/api/community/account',null,{name:'Visitante da Arena'});
  const now=Date.now(),state=fresh(now,21);
  const unit=(id,uid,shiny=false)=>({id,uid,shiny,xp:0,serial:1});
  state.collection.push(unit('prime_tenchi','public'),unit('prime_zeno','secret'),
    unit('prime_tenchi','shiny',true),unit('dio-over-heaven','singular'));
  state.team=['public','secret','shiny','singular'];
  state.leader='public';
  for(let serial=1;serial<=30;serial++){
    state.collection.push({...unit('rimuru-tempest','rare-'+serial,true),serial,oddsBasis:'recruitable',
      odds:serial===30?5:100000+serial,trait:serial===30?'Voto de Nen':'Domínio Absoluto'});
  }
  state.collection.push({...unit('kuririn','boosted'),oddsBasis:'recruitable',odds:1e12,trait:null});
  db.prepare('UPDATE nexus_players SET game=? WHERE id=?').bind(JSON.stringify(state),owner.player.id).run();
  db.prepare('INSERT INTO nexus_prime_reveals VALUES(?,?,?,?)').bind(owner.player.id,'public','prime_tenchi',0).run();
  db.prepare('INSERT INTO nexus_prime_records(player,uid,odds) VALUES(?,?,?)').bind(owner.player.id,'public',52308).run();

  const profile=await api('/api/community/profile/'+owner.player.id,viewer.token);
  const {opponents}=await api('/api/community/arena',viewer.token);
  assert.equal(profile.leaderId,'prime_tenchi');
  assert.equal(profile.team.length,1);
  assert.equal(profile.team[0].portrait,'ap-prime-tenchi');
  assert.equal(profile.team[0].rival.sprite,'ap-prime-tenchi');
  assert.ok(profile.team[0].kit.main);
  assert.deepEqual(opponents.find(p=>p.id===owner.player.id).team,profile.team);
  assert.equal(profile.showcase.find(unit=>unit.prime).odds,52308);
  const {rarity}=await api('/api/community/rankings',viewer.token);
  const top=rarity.filter(unit=>!unit.outsideTop);
  assert.equal(top.length,30);
  assert.equal(top.at(-1).odds,5);
  assert.ok(!top.some(unit=>unit.id==='kuririn'));
  assert.ok(top.every((unit,index)=>index===0||unit.rarityReference.odds<=top[index-1].rarityReference.odds));
  assert.equal(rarity.find(unit=>unit.outsideTop).odds,52308);
  assert.doesNotMatch(JSON.stringify({profile,opponents,rarity}),/prime_zeno|ap-prime-zeno|ap-prime-tenchi-shiny|dio-over-heaven/);
});
