import {submit, press, FormDataExtended} from "./dialog-helper.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { counterspellChoices, consumeCounterspell } from "../scripts/counterspell-payment.js";
const other = "yarpenart-spellcaster-plus", own = "counterspell-plus";
const warnings = [], once = {}, handlers = [];
let answer;
globalThis.Hooks = { once:(key,fn)=>once[key]=fn, on:(name,fn)=>handlers.push(name) };
globalThis.ui = { notifications:{ warn:value=>warnings.push(value) } };
globalThis.CONFIG = { DND5E:{abilities:{}} };
globalThis.foundry = { utils:{escapeHTML:String}, applications:{ux:{FormDataExtended},api:{DialogV2:{wait:async o=>answer(o)}}} };
globalThis.game = { system:{id:"dnd5e"}, user:{id:"player",isGM:false},
  modules:new Map([[own,{active:true}]]), socket:{on(){}},
  settings:{register(){},get:(_,k)=>k==="enabled"}, i18n:{localize:k=>k,format:k=>k} };
const { promptCounterspeller } = await import("../scripts/dialogs.js");
function setup() {
  game.modules.delete(other);
  const spells = { spell2:{value:2,max:2},spell3:{value:1,max:2},spell4:{max:0,value:3},pact:{level:5,value:1,max:1} };
  const actor = { isOwner:true, uuid:"Actor.one", system:{spells,abilities:{int:{mod:3}}},
    items:new Map(), async update(data) { for(const [key,v] of Object.entries(data)) spells[key.split(".")[2]].value=v; } };
  const item = {id:"counter", uuid:actor.uuid+".Item.counter", actor, type:"spell",name:"Counterspell",system:{identifier:"counterspell",level:3}};
  actor.items.set(item.id,item);
  const payment = {actorUuid:actor.uuid,itemUuid:item.uuid,slotKey:"spell3",slotLevel:3,castingSource:"spell"};
  const pay = (review=payment)=>consumeCounterspell(actor,item,payment,review);
  return {actor,item,spells,payment,pay,choices:()=>counterspellChoices(actor,item).map(c=>c.key)};
}
test("Counterspell PLUS starts alone and registers all five workflows", async () => {
  const {item} = setup();
  const manifest = JSON.parse(readFileSync(new URL("../module.json",import.meta.url)));
  assert.ok(!manifest.relationships.requires?.some(r=>r.id===other));
  await import("../scripts/main.js");
  once.init();
  once.ready();
  assert.equal(handlers.filter(h=>h==="dnd5e.preUseActivity").length,5);
  assert.equal(game.modules.get(own).api.handlesActivity({item}),true);
});
test("standalone normal and pact spending including depleted and phantom slots",async()=>{
  const {choices,spells,payment,pay} = setup();
  assert.deepEqual(choices(),["spell3","pact"]);
  await pay();
  await assert.rejects(pay(),/SlotUnavailable/);
  Object.assign(payment,{slotKey:"pact",slotLevel:5});
  await pay();
  assert.deepEqual(choices(),[]);
  assert.equal(spells.spell4.value,3);
});
test("inactive, older and unmanaged installations keep normal casting",async()=>{
  const {choices,pay} = setup();
  const api = {version:1,options:()=>assert.fail(),pay:()=>assert.fail()};
  game.modules.set(other,{active:false,api:{counterspellPayments:api}});
  assert.deepEqual(choices(),["spell3","pact"]);
  game.modules.get(other).active = true;
  api.version = 0;
  assert.deepEqual(choices(),["spell3","pact"]);
  api.version = 1;
  api.options = ()=>null;
  await pay();
  assert.deepEqual(choices(),["pact"]);
});
test("provider removed or balance exhausted while waiting never charges another pool", async()=>{
  const {choices,spells,payment,pay} = setup();
  let calls = 0;
  const api = {version:1,options:()=>[{key:"sp3",level:3,label:"5 SP"}],pay:async()=>++calls===1};
  game.modules.set(other,{active:true,api:{counterspellPayments:api}});
  assert.deepEqual(choices(),["sc1:sp3"]);
  payment.slotKey = "sc1:sp3";
  await pay();
  await assert.rejects(pay(),/SlotUnavailable/);
  api.options = ()=>[];
  assert.deepEqual(choices(),[]);
  await assert.rejects(pay(),/SlotUnavailable/);
  game.modules.delete(other);
  await assert.rejects(pay(),/SlotUnavailable/);
  assert.equal(calls,2);
  assert.equal(spells.spell3.value,1);
});
test("invalid payment changes and loss of permission are rejected",async()=>{
  const {pay,payment,actor,spells} = setup();
  for(const change of [{slotKey:"pact"},{actorUuid:"x"},{slotLevel:4},{itemUuid:"x"},{castingSource:"scroll"}])
    await assert.rejects(pay({...payment,...change}),/SlotUnavailable/);
  actor.isOwner = false;
  await assert.rejects(pay(),/SlotUnavailable/);
  actor.isOwner = true;
  actor.items.clear();
  await assert.rejects(pay(),/SlotUnavailable/);
  assert.equal(spells.spell3.value,1);
});
test("scroll supports GM level correction without spending any slot",async()=>{
  const {payment,pay,spells} = setup();
  Object.assign(payment,{slotKey:null,castingSource:"scroll"});
  await pay({...payment,slotLevel:6});
  assert.equal(spells.spell3.value,1);
});
test("cancel, close and empty dialog do not trigger no-slots warning",async()=>{
  const {actor,item} = setup();
  for(const action of [o=>press(o,"cancel"),()=>null,()=>"cancel",()=>({})]) {
    answer = action;
    assert.equal(await promptCounterspeller(actor,item,"official2014"),null);
  }
  assert.deepEqual(warnings,[]);
  answer=o=>submit(o,{castingSource:"spell",slotKey:"spell3",ability:"int"});
  assert.equal((await promptCounterspeller(actor,item,"official2014")).slotLevel,3);
  assert.equal(actor.system.spells.spell3.value,1);
});
