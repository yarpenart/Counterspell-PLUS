import {submit, press, FormDataExtended} from "./dialog-helper.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import {spellChoices,consumeSpellPayment} from "../scripts/counterspell-payment.js";

const own="counterspell-plus", other="yarpenart-spellcaster-plus";
const gm={id:"GM",active:true,isGM:true}, player={id:"P",active:true,isGM:false};
const users=[gm,player]; users.get=id=>users.find(u=>u.id===id);
const warnings=[],errors=[],infos=[],posts=[],callbacks=[];
const settings=new Map();
let respond,liveActor,seq=0;
globalThis.Hooks={on(){}};
globalThis.ui={notifications:{warn:m=>warnings.push(m),info:m=>infos.push(m),error:m=>errors.push(m)}};
globalThis.window={setTimeout,clearTimeout};
globalThis.CONST={DOCUMENT_OWNERSHIP_LEVELS:{OWNER:3}};
globalThis.CONFIG={DND5E:{abilities:{}}};
globalThis.game={system:{id:"dnd5e"},user:gm,users,items:{contents:[]},actors:{contents:[]},
  modules:new Map([[own,{active:true}]]),settings:{get:(_,key)=>settings.get(key)??(key.endsWith("Names")?"":"")},
  i18n:{localize:k=>k,format:(k,d)=>k+" "+JSON.stringify(d)},socket:{on:(_,cb)=>callbacks.push(cb),emit(){}}};
globalThis.foundry={utils:{escapeHTML:String,randomID:()=>String(++seq)},applications:{ux:{FormDataExtended},api:{DialogV2:{wait:o=>respond(o)}}}};
globalThis.ChatMessage={getSpeaker:()=>({}),create:async d=>posts.push(d)};
globalThis.fromUuidSync=uuid=>uuid===liveActor?.uuid?liveActor:null;
const {promptCounterspeller}=await import("../scripts/dialogs.js");
const {promptIdentifier}=await import("../scripts/identify-dialogs.js");
const {promptDispeller}=await import("../scripts/dispel-dialogs.js");
const {promptCurseRemover}=await import("../scripts/remove-curse-dialogs.js");
const {promptRestorer}=await import("../scripts/restoration-dialogs.js");
const {initializeWorkflow}=await import("../scripts/workflow.js");
const {initializeIdentifyWorkflow}=await import("../scripts/identify-workflow.js");
const {initializeDispelWorkflow}=await import("../scripts/dispel-workflow.js");
const {initializeRemoveCurseWorkflow}=await import("../scripts/remove-curse-workflow.js");
const {initializeRestorationWorkflow}=await import("../scripts/restoration-workflow.js");
const {promptTargetConfirmation}=await import("../scripts/participants.js");
initializeWorkflow();
initializeDispelWorkflow();
initializeRemoveCurseWorkflow();
initializeRestorationWorkflow();
initializeIdentifyWorkflow();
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
  warnings.length=errors.length=infos.length=posts.length=0;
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
      respond=o=>{assert.match(o.content,/value="sc1:v5"[^>]*>Vessel Magic 5/);return submit(o,form())};
      const d=await open(rules);
      assert.equal(d.slotLevel??d.castLevel,5);
      assert.equal(d.slotLabel,"Vessel Magic 5");
      assert.equal(pool.value,4);
      assert.equal(await pay(d,structuredClone(d)),"yscpvessel");
      assert.equal(pool.value,3);
      assert.equal(spells.spell5.value,1);assert.equal(spells.pact.value,1);
      respond=()=>null;assert.equal(await open(rules),null);
      respond=o=>submit(o,form("scroll"));
      const scroll=await open(rules);assert.equal(scroll.slotKey,null);await pay(scroll);
      assert.equal(pool.value,3);
      assert.deepEqual(errors,[]);
    });
  }
  test(kind+": stale pool, changed source, wrong tier, no cross-pool fallback",async()=>{
    const {form,pool,open,pay,spells,actor,item}=setup(...row);
    respond=o=>submit(o,form());const d=await open();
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
      respond=o=>submit(o,form("spell",key));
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
  respond=o=>submit(o,form("ritual"));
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
      if(!calls++)return submit(o,form(mode));
      if(mode==="spell")assert.match(o.content,/Vessel Magic 5/);
      return approve?submit(o,{finalItemName:"Ring"}):null;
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
  respond=o=>submit(o,form());
  const declaration={...await open(),userId:"P"};
  const review=callbacks.at(-1);
  respond=o=>submit(o,{finalItemName:"Ring"});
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

const dismissals = {
  Cancel: o => press(o, "cancel"),
  action: () => "cancel",
  close: () => null,
  escape: () => undefined,
  false: () => false,
  unconfirmed: () => true,
  empty: o => submit(o, {}),
  invalid: o => submit(o, {finalItemName:"Ring",spellLevel:1}, false),
  stale: () => ({castingSource:"spell",slotKey:"sc1:v5",userId:"GM",actorUuid:"special:unknown",
    targetUuid:"special:unknown",effectId:"disease",finalItemName:"Ring",spellLevel:1,level0:1})
};

function route(kind, form, rules) {
  const api = game.counterspellPlus;
  const participant = {userId:"GM",actorUuid:"special:unknown"};
  const target = {actorUuid:"special:unknown", spellName:"QA", spellLevel:"1", sourceType:"spell",
    rollMode:"gmroll", defenseRollMode:"gmroll", ability:"cha"};
  const review = {level0:"1",name0:"QA",mod0:"0",prof0:"2"};
  switch (kind) {
    case "counterspell":
      return [api.startFromActivity, [participant,form(),target,{spellLevel:"1",spellName:"QA"}]];
    case "dispel":
      return [api.startDispelFromActivity, [participant,form(),target,review]];
    case "removeCurse":
      return [api.startRemoveCurseFromActivity, [form(),{targetUuid:"special:unknown",effectCount:1,
        defenseRollMode:"gmroll"},target,...(rules==="official2014"?[{bonus0:""}]:[]),review]];
    case "identify":
      return [api.startIdentifyFromActivity, [form(),{finalItemName:"Ring"}]];
    default: {
      const effectId = kind === "lesser" ? "disease" : "petrified";
      return [api.startRestorationFromActivity, [form(),{effectId},{targetUuid:"special:unknown",effectId}]];
    }
  }
}

function flowSetup(row, rules) {
  const state = setup(...row);
  for (const key of ["ruleset","dispelRuleset","removeCurseRuleset","identifyRuleset"]) settings.set(key,rules);
  game.actors = [state.actor];
  game.actors.contents = [state.actor];
  globalThis.canvas = {tokens:{placeables:[]}};
  const [run, steps] = route(row[0],state.form,rules);
  return {...state,steps,cast:()=>run({item:state.item})};
}

for (const row of prompts) {
  const [kind] = row;
  for (const rules of ["official2014","homebrew"]) {
    if (kind==="restoration" && rules!=="homebrew" || ["lesser","greater"].includes(kind) && rules!=="official2014") continue;
    test(kind+" "+rules+": dismiss at each step without payment, roll, result or warning", async () => {
      const {steps,pool,cast,spells} = flowSetup(row,rules);
      let rolls = 0;
      CONFIG.Dice = {D20Roll:class {constructor(){rolls++}}};
      for (let stop = 0; stop < steps.length; stop++) {
        for (const [label, dismiss] of Object.entries(dismissals)) {
          let count = 0;
          respond = o => {
            const index = count++;
            assert.equal(o.rejectClose,false);
            if (index >= stop) return dismiss(o);
            return submit(o,steps[index]);
          };
          await cast();
          const context = label+" at step "+stop;
          assert.equal(count,stop+1,context);
          assert.deepEqual([pool.value,spells.spell5.value,spells.pact.value,rolls,posts.length],[4,1,1,0,0],context);
          assert.deepEqual([...warnings,...errors],[],context);
        }
      }
    });
    if (rules==="official2014" || kind==="restoration") {
      test(kind+": fully confirmed workflow spends exactly once", async () => {
        const {steps,pool,cast} = flowSetup(row,rules);
        let count = 0;
        respond = o => submit(o,steps[count++]);
        await cast();
        assert.deepEqual([...warnings,...errors],[]);
        assert.equal(count,steps.length);
        assert.equal(pool.value,3);
        assert.ok(posts.length);
      });
    }
  }
}

test("A participant can dismiss the optional target confirmation silently", async () => {
  flowSetup(identify,"official2014");
  for (const dismiss of Object.values(dismissals)) {
    respond = dismiss;
    assert.equal(await promptTargetConfirmation({identify:true}),null);
  }
  assert.deepEqual([...warnings,...errors],[]);
});

test("Restoration refuses an unknown or missing effect on either screen", async () => {
  for (const row of prompts.slice(4)) {
    const {steps,cast,pool} = flowSetup(row,"official2014");
    for (const stop of [1,2]) {
      for (const effectId of [undefined,"unsupported"]) {
        let count = 0;
        respond = o => {
          const index = count++;
          return submit(o,index === stop ? {...steps[index],known:true,effectId} : steps[index]);
        };
        await cast();
        assert.equal(count,stop+1);
        assert.deepEqual([pool.value,posts.length],[4,0]);
        assert.deepEqual([...warnings,...errors],[]);
      }
    }
  }
});

for(const source of ["approve","cancel","decline","stale","missing","paid","changed","cancelled"]){
  test("Minor Magick · Identify "+source,async()=>{
    const {actor,item,pool,form}=setup(...identify);
    const request={aspect:"first",form:null,key:"identify"};
    let left=1,dialogs=0;
    const ll={active:true,api:{minorMagickIdentify:{
      available:(a,i,r)=>a===actor && i===item && r.aspect==="first" && !!left,
      pay:async()=>{left--;return true}
    }}};
    const withStatus=["paid","changed","cancelled"].includes(source);
    let statusCalls=0;
    if(withStatus){
      ll.api.minorMagickIdentify.payWithStatus=async()=>{
        statusCalls++;
        if(source==="paid")left--;
        return source;
      };
    }
    if(source!=="missing")game.modules.set("kompendium-ll",ll);
    respond=o=>{
      dialogs++;
      assert.match(o.content,/Source.minorMagick/);
      assert.doesNotMatch(o.content,/name="slotKey"/);
      if(dialogs===1)return source==="cancel"?null:submit(o,form("minorMagick"));
      if(source==="stale")left=0;
      return source==="decline"?press(o,"cancel"):submit(o,{finalItemName:"Ring"});
    };
    const original=console.error;
    try {
      console.error=()=>{};
      const integration=game.counterspellPlus.minorMagickIdentify;
      assert.equal(integration.matches(item),true);
      await integration.start(item,request);
    } finally {console.error=original;game.modules.delete("kompendium-ll")}
    assert.equal(pool.value,4);
    assert.equal(dialogs,["cancel","missing"].includes(source)?1:2);
    const paid=source==="approve" || source==="paid";
    const changed=["stale","missing","changed"].includes(source);
    const notice="COUNTERSPELL_PLUS.Identify.Notifications.";
    assert.equal(statusCalls,Number(withStatus));
    assert.deepEqual(errors,[]);
    assert.deepEqual(warnings,changed?[notice+"MinorChanged"]:[]);
    assert.deepEqual(infos,paid?[notice+"Approved"]:
      ["decline","cancelled"].includes(source)?[notice+"Cancelled"]:[]);
    assert.equal(left,paid || source==="stale"?0:1);
    assert.equal(posts.length,Number(paid));
    if(paid)assert.deepEqual(posts[0].whisper,["GM"]);
  });
}
