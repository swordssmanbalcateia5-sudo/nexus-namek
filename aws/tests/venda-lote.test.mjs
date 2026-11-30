import assert from 'node:assert/strict';
import test from 'node:test';
import * as client from '../public/game.js';
import {authoritative} from './private-test-catalog.mjs';

// As regras de venda existem em duas cópias: game.js (navegador e modo solo) e o motor dentro do
// _worker.js (servidor). Os testes rodam nas duas para que elas não se separem.
const engines=[['cliente',client],['servidor',authoritative.game]];
const now=Date.UTC(2026,10,1);
const {saleHorizon,battleRewards,advance,COLLECTOR_LIMITS}=client;

function base(game){
  const state=game.fresh(now,9);
  const ofTier=tier=>Object.values(game.CHARACTERS).filter(c=>c.tier===tier&&!state.collection.some(u=>u.id===c.id)).map(c=>c.id);
  const [c1,c2]=ofTier(1),[m1]=ofTier(5);
  let index=0;
  const add=(id,extra={})=>{
    const unit={uid:`catch-${++index}`,id,xp:100*index,serial:index,shiny:false,trait:null,odds:50,...extra};
    state.collection.push(unit);
    return unit;
  };
  const units={c1a:add(c1),c1b:add(c1),c1c:add(c1),c2a:add(c2),c2b:add(c2),m1a:add(m1),m1b:add(m1)};
  state.index=index;
  return {state,units,add,ids:{c1,c2,m1}};
}
const sale=(game,state,rules,horizon)=>{
  const preview=game.raritySellCandidates(state,{...rules,expeditionUpTo:horizon.expeditionUpTo},horizon.upTo);
  return {preview,action:{type:'sellRarity',...rules,upTo:horizon.upTo,expeditionUpTo:horizon.expeditionUpTo,
    expectedCount:preview.length,expectedGold:client.raritySaleValue(preview).gold}};
};

test('o recruta da luta em andamento não entra na venda por raridade',()=>{
  // Motor real: o número do recruta já está reservado em state.index enquanto a luta acontece.
  const state=client.fresh(now,1);
  state.autoSell={collectorOdds:0};
  let t=now;
  for(let i=0;i<20000&&!(state.pending?.recruit&&battleRewards(state.pending).won);i++){t+=250;advance(state,t);}
  const battle=state.pending;
  assert.ok(battle?.recruit,'precisa de uma luta com recruta');
  const tier=client.CHARACTERS[battle.recruit.id].tier;
  state.collection.push({uid:'catch-0',id:battle.recruit.id,xp:0,serial:1,shiny:false,trait:null});
  const rules={tiers:[tier],keepBest:false,keepShiny:false,minTraitTier:client.TIERS.length+1};
  const horizon=saleHorizon(state);
  const {preview,action}=sale(client,state,rules,horizon);
  // O limite antigo (state.index) já incluía o recruta que ainda não chegou.
  const reserved=`catch-${state.index}`;
  const oldLimit=state.index;
  assert.ok(horizon.upTo<oldLimit);
  advance(state,battle.end+1);
  assert.ok(state.collection.some(u=>u.uid===reserved),'o recruta chegou');
  assert.ok(client.raritySellCandidates(state,rules,oldLimit).length>preview.length,'o limite antigo mudaria a lista');
  assert.equal(client.applyGameAction(state,action,t,client.raritySaleSnapshot(preview)),true);
  assert.ok(state.collection.some(u=>u.uid===reserved),'o recruta novo continua na coleção');
});

for(const [side,game] of engines){
  test(`${side}: capturas da Expedição que chegam depois da prévia ficam fora da venda`,()=>{
    const {state,ids}=base(game);
    state.collection.push({uid:'expedition-3',id:ids.c1,xp:10,shiny:false,trait:null,odds:50});
    const rules={tiers:[1],keepBest:true};
    const {preview,action}=sale(game,state,rules,saleHorizon(state));
    state.collection.push({uid:'expedition-4',id:ids.c1,xp:5,shiny:false,trait:null,odds:50});
    assert.ok(preview.some(u=>u.uid==='expedition-3'));
    assert.equal(game.applyGameAction(state,action,now,game.raritySaleSnapshot(preview)),true);
    assert.ok(state.collection.some(u=>u.uid==='expedition-4'));
  });

  test(`${side}: um recruta melhor que chega depois não troca a cópia protegida`,()=>{
    const {state,units,add,ids}=base(game);
    const rules={tiers:[1],keepBest:true};
    const {preview,action}=sale(game,state,rules,saleHorizon(state));
    assert.ok(!preview.some(u=>u.uid===units.c1c.uid),'c1c é a melhor cópia vista');
    add(ids.c1,{xp:999999});
    assert.equal(game.applyGameAction(state,action,now,game.raritySaleSnapshot(preview)),true);
    assert.ok(state.collection.some(u=>u.uid===units.c1c.uid));
  });

  test(`${side}: a venda em lote protege despertadas, presets e peças de coleção`,()=>{
    const {state,units,add,ids}=base(game);
    const awakened=add(ids.c1,{xp:1,stars:1});
    const collector=add(ids.c2,{xp:1,odds:2000000});
    state.presets={arena:{team:[units.c1a.uid],slots:[units.c1a.uid,null,null,null],leader:units.c1a.uid,positions:{}}};
    const lot=new Set(game.duplicateSellCandidates(state).map(u=>u.uid));
    for(const unit of [awakened,collector,units.c1a])assert.ok(!lot.has(unit.uid),unit.uid);
    assert.ok(lot.has(units.c1b.uid)&&lot.has(units.c2a.uid));
    for(const unit of [awakened,collector,units.c1a])
      assert.equal(game.applyGameAction(state,{type:'sellBatch',uids:[unit.uid],includeCommonTraits:false},now),false,unit.uid);
  });

  test(`${side}: a venda em lote mantém traços antigos ausentes do catálogo`,()=>{
    const {state,add,ids}=base(game);
    const legacy=add(ids.c1,{xp:0,trait:'Traço removido do catálogo'});
    add(ids.c1,{xp:9000,stars:5});
    const known=add(ids.c1,{xp:1,trait:'Concentração Total'});
    const candidates=game.duplicateSellCandidates(state,{includeCommonTraits:true});
    assert.ok(!candidates.some(unit=>unit.uid===legacy.uid));
    assert.ok(candidates.some(unit=>unit.uid===known.uid));
    assert.equal(game.applyGameAction(state,{type:'sellBatch',uids:[legacy.uid],includeCommonTraits:true},now),false);
  });

  test(`${side}: peças de coleção ficam fora da venda por raridade, com limite configurável`,()=>{
    const {state,units}=base(game);
    units.c1a.odds=500000;
    const rules={tiers:[1],keepBest:false};
    assert.ok(!game.raritySellCandidates(state,rules).some(u=>u.uid===units.c1a.uid),'padrão: 1 em 100 mil');
    state.autoSell={collectorOdds:1000000};
    assert.ok(game.raritySellCandidates(state,rules).some(u=>u.uid===units.c1a.uid));
    state.autoSell={collectorOdds:0};
    assert.ok(game.raritySellCandidates(state,rules).some(u=>u.uid===units.c1a.uid));
    // Sem chance registrada (saves antigos, iniciais) a cópia não conta como peça de coleção.
    state.autoSell={};
    units.c1a.odds=null;
    assert.ok(game.raritySellCandidates(state,rules).some(u=>u.uid===units.c1a.uid));
  });

  test(`${side}: a venda paga e remove exatamente as cópias, também para clientes sem expeditionUpTo`,()=>{
    const {state,ids}=base(game);
    for(let i=0;i<14;i++)state.collection.push({uid:`expedition-${10+i}`,id:ids.m1,xp:i,shiny:false,trait:null,odds:20000});
    const rules={tiers:[5],keepBest:true,keepShiny:true,minTraitTier:1};
    // Cliente em cache: manda só upTo, sem limite da Expedição.
    const preview=game.raritySellCandidates(state,rules,state.index);
    const action={type:'sellRarity',...rules,upTo:state.index,expectedCount:preview.length,expectedGold:client.raritySaleValue(preview).gold};
    const before={gold:state.gold,size:state.collection.length};
    assert.equal(game.applyGameAction(state,action,now,game.raritySaleSnapshot(preview)),true);
    assert.equal(state.gold-before.gold,client.raritySaleValue(preview).gold);
    assert.equal(before.size-state.collection.length,preview.length);
    for(const unit of preview)assert.ok(!state.collection.some(u=>u.uid===unit.uid),unit.uid);
  });
}

test('Auto-sell: proteções simples e conversão dos saves antigos',()=>{
  const {game}=authoritative;
  const capture=(settings,unit,owned=[])=>{
    const state=game.fresh(now,1);
    state.collection=state.collection.filter(u=>u.id!=='yamcha');
    state.collection.push(...owned.map((extra,i)=>({id:'yamcha',uid:'velha-'+i,xp:0,odds:50,...extra})));
    state.autoSell={enabled:true,tiers:[1],minTraitTier:9,...settings};
    return game.settleCapture(state,{id:'yamcha',uid:'nova',xp:0,odds:50,...unit})?'vendida':'mantida';
  };
  // 1ª cópia de cada variante: o 1º Shiny fica mesmo sem proteger todos os Shinies.
  assert.equal(capture({keepFirst:true,keepShiny:false},{shiny:true},[{}]),'mantida');
  assert.equal(capture({keepFirst:true,keepShiny:false},{shiny:true},[{shiny:true}]),'vendida');
  assert.equal(capture({keepFirst:false,keepShiny:true},{shiny:true},[{shiny:true}]),'mantida');
  assert.equal(capture({keepFirst:true,keepShiny:true},{},[{}]),'vendida');
  assert.equal(capture({keepFirst:true,keepShiny:true},{},[]),'mantida');
  // Peça de coleção: nunca vendida, nem com todas as outras proteções desligadas.
  assert.equal(capture({keepFirst:false,keepShiny:false},{shiny:true,odds:5000000},[{}]),'mantida');
  assert.equal(capture({keepFirst:false,keepShiny:false,collectorOdds:0},{shiny:true,odds:5000000},[{}]),'vendida');
  // Saves antigos: a conversão escolhe a opção que protege mais.
  assert.deepEqual(['all','first','none'].map(shinyRule=>{
    const s=game.saleSettings({keepFirstNormal:true,shinyRule});
    return [s.keepFirst,s.keepShiny];
  }),[[true,true],[true,false],[true,false]]);
  assert.deepEqual(Object.entries(game.saleSettings({keepFirstNormal:false,shinyRule:'first'})).filter(([k])=>['keepFirst','keepShiny'].includes(k)),
    [['keepFirst',true],['keepShiny',false]]);
  assert.equal(game.saleSettings({}).collectorOdds,100000);
  assert.deepEqual(COLLECTOR_LIMITS,[0,10000,100000,1000000]);
});

test('Auto-sell: a ação aceita os campos novos e os de clientes em cache',()=>{
  for(const [,game] of engines){
    const state=game.fresh(now,1);
    assert.equal(game.applyGameAction(state,{type:'autoSell',keepFirst:false,keepShiny:false,collectorOdds:1000000},now),true);
    assert.deepEqual([state.autoSell.keepFirst,state.autoSell.keepShiny,state.autoSell.collectorOdds],[false,false,1000000]);
    assert.equal(game.applyGameAction(state,{type:'autoSell',shinyRule:'all'},now),true);
    assert.equal(state.autoSell.keepShiny,true);
    assert.equal(game.applyGameAction(state,{type:'autoSell',keepFirstNormal:true},now),true);
    assert.equal(state.autoSell.keepFirst,true);
    game.applyGameAction(state,{type:'autoSell',collectorOdds:123},now);
    assert.equal(state.autoSell.collectorOdds,1000000,'limite fora da lista é ignorado');
  }
});
