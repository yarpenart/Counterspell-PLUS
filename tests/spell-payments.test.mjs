import test from "node:test";
import assert from "node:assert/strict";
import {spellChoices,consumeSpellPayment} from "../scripts/counterspell-payment.js";

const own="counterspell-plus", other="yarpenart-spellcaster-plus";
const gm={id:"GM",active:true,isGM:true}, player={id:"P",active:true,isGM:false};
const users=[gm,player]; users.get=id=>users.find(u=>u.id===id);
const warnings=[],errors=[],posts=[],callbacks=[];
const settings=new Map();
let respond,liveActor,seq=0;
globalThis.Hooks={on(){}};
globalThis.ui={notifications:{warn:m=>warnings.push(m),info(){},error:m=>errors.push(m)}};
globalThis.window={setTimeout,clearTimeout};
globalThis.CONST={DOCUMENT_OWNERSHIP_LEVELS:{OWNER:3}};
globalThis.CONFIG={DND5E:{abilities:{}}};
globalThis.game={system:{id:"dnd5e"},user:gm,users,items:{contents:[]},actors:{contents:[]},
  modules:new Map([[own,{active:true}]]),settings:{get:(_,key)=>settings.get(key)??(key.endsWith("Names")?"":"")},
  i18n:{localize:k=>k,format:(k,d)=>k+" "+JSON.stringify(d)},socket:{on:(_,cb)=>callbacks.push(cb),emit(){}}};
globalThis.foundry={utils:{escapeHTML:String,randomID:()=>String(++seq)},applications:{api:{DialogV2:{wait:o=>respond(o)}}}};
globalThis.ChatMessage={getSpeaker:()=>({}),create:async d=>posts.push(d)};
globalThis.fromUuidSync=uuid=>uuid===liveActor?.uuid?liveActor:null;
const {promptCounterspeller}=await import("../scripts/dialogs.js");
const {promptIdentifier}=await import("../scripts/identify-dialogs.js");
const {promptDispeller}=await import("../scripts/dispel-dialogs.js");
const {promptCurseRemover}=await import("../scripts/remove-curse-dialogs.js");
const {promptRestorer}=await import("../scripts/restoration-dialogs.js");
const {initializeWorkflow}=await import("../scripts/workflow.js");
const {initializeIdentifyWorkflow}=await import("../scripts/identify-workflow.js");
initializeWorkflow();initializeIdentifyWorkflow();
const prompts=[
  ["counterspell","counterspell",3,promptCounterspeller,"enabled"],
  ["dispel","dispel-magic",3,promptDispeller,"dispelEnabled"],
  ["removeCurse","remove-curse",3,promptCurseRemover,"removeCurseEnabled"],
  ["identify","identify",1,promptIdentifier,"identifyEnabled"],
  ["restoration","restoration",2,promptRestorer,"restorationEnabled"],
  ["lesser","lesser-restoration",2,promptRestorer,"restorationEnabled"],
  ["greater","greater-restoration",5,promptRestorer,"restorationEnabled"]
];
function setup(kind,identifier,base,prompt,setting) {
  warnings.length=errors.length=posts.length=0;
  settings.clear();settings.set(setting,true);
  settings.set("restorationRuleset",kind==="restoration"?"homebrew":"official2014");
  const pool={level:5,value:4,max:4};
  const spells={yscpvessel:pool,spell1:{value:1,max:1},spell5:{value:1,max:1},pact:{level:5,value:1,max:1}};
  const items=[];
  items.get=id=>items.find(i=>i.id===id);
  const actor=liveActor={isOwner:true,documentName:"Actor",testUserPermission:()=>true,uuid:"Actor.qa",name:"QA",items,
    system:{spells,abilities:{cha:{mod:4}},attributes:{prof:3}},async update(changes){
      for(const [path,value] of Object.entries(changes)) spells[path.split(".")[2]].value=value;
    }};
  const item={id:"id",uuid:actor.uuid+".Item.id",actor,type:"spell",name:identifier,system:{identifier,level:base}};
  items.push(item);
  const api={version:1,options:()=>pool.value>0?[{key:"v"+pool.level,label:"Vessel Magic "+pool.level,level:pool.level}]:[],
    async payWithReceipt(spell,key){assert.equal(spell,item);assert.equal(key,"v"+pool.level);
      if(!pool.value)return false;pool.value--;return {paid:true,slot:"yscpvessel"};},
    pay:()=>assert.fail("double payment")};
  game.modules.set(other,{active:true,api:{counterspellPayments:api}});
  const form=(source="spell",key="sc1:v5")=>({ability:"cha",castingSource:source,scrollLevel:5,slotKey:key,subjectName:"Ring"});
  const open=(rules="official2014")=>prompt(actor,item,rules,kind);
  const pay=(d,r=d)=>consumeSpellPayment(actor,item,d,r,kind);
  return {actor,item,pool,spells,open,form,pay,api};
}
for(const row of prompts){
  const [kind,,base,,setting]=row;
  test(kind+" participates only when its ruleset and switch are active",()=>{
    const {item}=setup(...row), handles=game.modules.get(own).api.handlesActivity;
    assert.equal(handles({item}),true);
    settings.set(setting,false);assert.equal(handles({item}),false);
  });
  for (const rules of ["official2014","homebrew"]) {
    if (kind==="restoration" && rules!=="homebrew" || ["lesser","greater"].includes(kind) && rules!=="official2014")continue;
    test(kind+" "+rules+": actual dialog, payment after review, cancellation and scroll",async()=>{
      const {form,pool,spells,open,pay}=setup(...row);
      respond=o=>{assert.match(o.content,/value="sc1:v5"[^>]*>Vessel Magic 5/);return form()};
      const d=await open(rules);
      assert.equal(d.slotLevel??d.castLevel,5);
      assert.equal(d.slotLabel,"Vessel Magic 5");
      assert.equal(pool.value,4);
      assert.equal(await pay(d,structuredClone(d)),"yscpvessel");
      assert.equal(pool.value,3);
      assert.equal(spells.spell5.value,1);assert.equal(spells.pact.value,1);
      respond=()=>null;assert.equal(await open(rules),null);
      respond=()=>form("scroll");
      const scroll=await open(rules);assert.equal(scroll.slotKey,null);await pay(scroll);
      assert.equal(pool.value,3);
      assert.deepEqual(errors,[]);
    });
  }
  test(kind+": stale pool, changed source, wrong tier, no cross-pool fallback",async()=>{
    const {form,pool,open,pay,spells,actor,item}=setup(...row);
    respond=()=>form();const d=await open();
    for(const delta of [{actorUuid:"Actor.other"},{slotKey:"pact"},{castingSource:"scroll"},
      {[kind==="identify"?"castLevel":"slotLevel"]:6},{[kind==="identify"?"spellUuid":"itemUuid"]:"other"}]){
      await assert.rejects(pay(d,{...d,...delta}),/SlotUnavailable/);
    }
    pool.level=base-1;
    assert.deepEqual(spellChoices(actor,item,kind),[]);
    pool.level=base;assert.deepEqual(spellChoices(actor,item,kind).map(c=>c.level),[base]);
    pool.value=0;assert.deepEqual(spellChoices(actor,item,kind),[]);
    await assert.rejects(pay(d),/SlotUnavailable/);
    game.modules.delete(other);await assert.rejects(pay(d),/SlotUnavailable/);
    assert.equal(spells.spell5.value,1);assert.equal(spells.pact.value,1);
  });
  test(kind+": native and pact remain usable without Spellcaster PLUS",async()=>{
    const {form,open,pay,pool,spells}=setup(...row);
    game.modules.delete(other);
    for(const key of ["spell5","pact"]){
      respond=()=>form("spell",key);
      const d=await open();assert.equal(d.slotKey,key);
      await pay(d);assert.equal(spells[key].value,0);
      await assert.rejects(pay(d),/SlotUnavailable/);
    }
    assert.equal(pool.value,4);
  });
}

const identify=prompts.find(([k])=>k==="identify");
test("Identify ritual works on an empty pool but not on an unprepared daily copy",async()=>{
  const {pool,open,pay,form,api}=setup(...identify);
  pool.value=0;
  respond=()=>form("ritual");
  const ritual=await open();
  assert.equal(ritual.castLevel,1);assert.equal(ritual.slotKey,null);
  await pay(ritual);assert.equal(pool.value,0);
  api.allowsRitual=()=>false;
  assert.equal(await open(),null);
  await assert.rejects(pay(ritual),/SlotUnavailable/);
});

test("Identify through the real review workflow charges only after approval and keeps the result private",async()=>{
  const {pool,form,item}=setup(...identify);
  const run=game.counterspellPlus.startIdentifyFromActivity;
  for(const [mode,approve] of [["spell",false],["spell",true],["ritual",true],["scroll",true]]){
    const value=pool.value,count=posts.length;
    let calls=0;
    respond=o=>{
      assert.equal(pool.value,value);
      if(!calls++)return form(mode);
      if(mode==="spell")assert.match(o.content,/Vessel Magic 5/);
      return approve?{finalItemName:"Ring"}:null;
    };
    await run({item});
    assert.deepEqual(errors,[]);
    assert.equal(calls,2);assert.equal(pool.value,value-Number(approve&&mode==="spell"));
    assert.equal(posts.length,count+Number(approve));
    if(approve)assert.deepEqual(posts.at(-1).whisper,["GM"]);
  }
});

test("Player to GM Identify checks owner, selected source and actual spell",async()=>{
  const {pool,open,form,actor}=setup(...identify);
  respond=()=>form();
  const declaration={...await open(),userId:"P"};
  const review=callbacks.at(-1);
  respond=()=>({finalItemName:"Ring"});
  await review({type:"identify-gm-review",recipientId:gm.id,senderId:"P",requestId:"s1",payload:{identifier:declaration}});
  assert.equal(pool.value,3);
  assert.deepEqual(posts[0].whisper,["GM","P"]);
  actor.testUserPermission=()=>false;
  const original=console.error;
  try {
    console.error=()=>{};
    await review({type:"identify-gm-review",recipientId:gm.id,senderId:"P",requestId:"s2",payload:{identifier:declaration}});
  } finally {console.error=original}
  assert.equal(pool.value,3);assert.equal(posts.length,1);assert.equal(errors.length,1);
});
