import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import worker from '../public/_worker.js';
import {openDatabase} from '../server/sqlite.js';
import {CHARACTERS,SALE_PRICES,TRAITS,applyGameAction,fresh,raritySaleSnapshot,raritySaleValue,raritySellCandidates,saleHorizon} from '../public/game.js';

const now=Date.UTC(2026,10,1);
const ofTier=tier=>Object.values(CHARACTERS).filter(c=>c.tier===tier).map(c=>c.id);
const traitOfTier=tier=>TRAITS.find(t=>t.tier===tier).name;

function collection(){
  const state=fresh(now,9);
  // Personagens fora do time inicial: c1 só com cópias simples, c3 com as cópias protegidas.
  const [c1,c2,c3]=ofTier(1).filter(id=>!state.collection.some(u=>u.id===id)),[u1]=ofTier(2),[m1]=ofTier(5);
  let index=0;
  const add=(id,extra={})=>{const unit={uid:`catch-${++index}`,id,xp:100*index,serial:index,shiny:false,trait:null,odds:null,...extra};state.collection.push(unit);return unit;};
  const units={
    c1a:add(c1),c1b:add(c1),c1c:add(c1),c2a:add(c2),
    shiny:add(c3,{shiny:true}),locked:add(c3,{locked:true}),awakened:add(c3,{stars:1}),
    weakTrait:add(c3,{trait:traitOfTier(1)}),rareTrait:add(c3,{trait:traitOfTier(3)}),
    u1a:add(u1),u1b:add(u1),m1a:add(m1),m1b:add(m1),
  };
  state.index=index;
  state.presets={arena:{team:[units.c2a.uid],slots:[units.c2a.uid,null,null,null],leader:units.c2a.uid,positions:{}}};
  return {state,units};
}

test('a venda por raridade respeita todas as proteções',()=>{
  const {state,units}=collection();
  const sold=new Set(raritySellCandidates(state,{tiers:[1]}).map(u=>u.uid));
  for(const key of ['shiny','locked','awakened','weakTrait','rareTrait','c2a'])assert.ok(!sold.has(units[key].uid),key);
  for(const uid of state.team)assert.ok(!sold.has(uid),'titular');
  // A melhor cópia de cada personagem fica (a de mais XP entre cópias iguais).
  assert.ok(!sold.has(units.c1c.uid));
  assert.ok(sold.has(units.c1a.uid)&&sold.has(units.c1b.uid));
  // Só a raridade escolhida.
  assert.ok(!sold.has(units.u1a.uid)&&!sold.has(units.m1a.uid));
});

test('as proteções opcionais podem ser desligadas',()=>{
  const {state,units}=collection();
  const sold=new Set(raritySellCandidates(state,{tiers:[1],keepBest:false,keepShiny:false,minTraitTier:3}).map(u=>u.uid));
  for(const key of ['c1c','shiny','weakTrait'])assert.ok(sold.has(units[key].uid),key);
  for(const key of ['locked','awakened','rareTrait','c2a'])assert.ok(!sold.has(units[key].uid),key);
});

test('a ação vende exatamente o que foi mostrado e paga ouro e Essência',()=>{
  const {state,units}=collection();
  const rules={tiers:[2,5],keepBest:true,keepShiny:true,minTraitTier:1};
  const preview=raritySellCandidates(state,rules,state.index);
  const {gold,essence}=raritySaleValue(preview);
  assert.equal(gold,SALE_PRICES[1]+SALE_PRICES[4]);
  assert.equal(essence,1);
  const before={gold:state.gold,essence:state.items?.essence??0,size:state.collection.length};
  assert.equal(applyGameAction(state,{type:'sellRarity',...rules,upTo:state.index,expectedCount:preview.length,expectedGold:gold+1},now,raritySaleSnapshot(preview)),false,'ouro diferente');
  assert.equal(applyGameAction(state,{type:'sellRarity',...rules,upTo:state.index,expectedCount:preview.length,expectedGold:gold},now,raritySaleSnapshot(preview)),true);
  assert.equal(state.gold,before.gold+gold);
  assert.equal(state.items.essence,before.essence+essence);
  assert.equal(state.collection.length,before.size-2);
  assert.ok(state.collection.some(u=>u.uid===units.u1b.uid)&&state.collection.some(u=>u.uid===units.m1b.uid));
});

test('recrutas que chegam depois da prévia não entram na venda',()=>{
  const {state}=collection();
  const rules={tiers:[1]};
  const upTo=state.index;
  const preview=raritySellCandidates(state,rules,upTo);
  const {gold}=raritySaleValue(preview);
  // Uma luta termina no meio do caminho e traz outro Comum repetido.
  state.collection.push({uid:`catch-${++state.index}`,id:ofTier(1)[0],xp:0,serial:99,shiny:false,trait:null,odds:null});
  assert.equal(applyGameAction(state,{type:'sellRarity',...rules,upTo,expectedCount:preview.length,expectedGold:gold},now,raritySaleSnapshot(preview)),true);
  assert.ok(state.collection.some(u=>u.uid===`catch-${state.index}`),'o recruta novo continua na coleção');
});


test('trocar duas travas sem alterar quantidade nem ouro invalida a prévia',()=>{
  const {state,units}=collection();
  const rules={tiers:[1]};
  const preview=raritySellCandidates(state,rules,state.index);
  units.c1a.locked=true;
  units.locked.locked=false;
  const current=raritySellCandidates(state,rules,state.index);
  assert.equal(current.length,preview.length);
  assert.equal(raritySaleValue(current).gold,raritySaleValue(preview).gold);
  const action={type:'sellRarity',...rules,upTo:state.index,expectedCount:preview.length,expectedGold:raritySaleValue(preview).gold};
  assert.equal(applyGameAction(state,action,now,raritySaleSnapshot(preview)),false);
});


test('a API só executa a venda quando o conjunto confirmado corresponde ao save',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'alca-venda-'));
  const db=openDatabase(join(dir,'game.sqlite'));
  try{
    const {state,units}=collection();
    const rules={tiers:[1]};
    const copy=state.collection.find(unit=>unit.uid===units.c1a.uid);
    state.collection.push({...copy,uid:'expedition-3',xp:0});
    const horizon=saleHorizon(state);
    const sale=raritySellCandidates(state,{...rules,expeditionUpTo:horizon.expeditionUpTo},horizon.upTo);
    assert.ok(sale.some(unit=>unit.uid==='expedition-3'));
    const time=Date.now();
    Object.assign(state,{clock:time,nextAt:time+60000,running:false,paused:true,pending:null});
    const post=(path,body,token)=>worker.fetch(new Request('http://localhost'+path,{
      method:'POST',headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},
      body:JSON.stringify(body)
    }),{NEXUS_DB:db});
    const {token,player}=await (await post('/api/community/account',{name:'Teste Venda'})).json();
    const changed={...state,collection:state.collection.map(u=>({...u}))};
    changed.collection.find(u=>u.uid===units.c1a.uid).locked=true;
    changed.collection.find(u=>u.uid===units.locked.uid).locked=false;
    const save=s=>db.prepare('UPDATE nexus_players SET game=?,revision=revision+1 WHERE id=?').bind(JSON.stringify(s),player.id).run();
    const action={type:'sellRarity',...rules,...horizon,expectedCount:sale.length,expectedGold:raritySaleValue(sale).gold,
      expectedSale:createHash('sha256').update(raritySaleSnapshot(sale)).digest('hex')};
    save(changed);
    const refused=await post('/api/game',{action,checkpoints:true},token);
    assert.equal(refused.status,200);
    assert.equal((await refused.json()).changed,false);
    const newer={...state,collection:[...state.collection,{...copy,uid:'expedition-4',xp:0}]};
    save(newer);
    const accepted=await post('/api/game',{action,checkpoints:true},token);
    assert.equal(accepted.status,200);
    const result=await accepted.json();
    assert.equal(result.changed,true);
    assert.equal(result.state.collection.length,newer.collection.length-sale.length);
    assert.ok(result.state.collection.some(unit=>unit.uid==='expedition-4'));
    assert.ok(!result.state.collection.some(unit=>unit.uid==='expedition-3'));
  }finally{
    db.close();
    await rm(dir,{recursive:true,force:true});
  }
});
