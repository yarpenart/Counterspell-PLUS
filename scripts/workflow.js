import { consumeCounterspell } from "./counterspell-payment.js";
import { resolveD20Options } from "./roll-traits.js";
import { selectTargetParticipant } from "./participants.js";
import { promptCasting } from "./casting-session.js";
import { MODULE_ID, RULESETS, SOCKET_NAME } from "./config.js";
import {
  promptGMReview,
  promptTargetPlayer
} from "./dialogs.js";
import {
  applyRollMode,
  bonusRollPart,
  escapeHTML,
  getActivityItem,
  getActorFromUuidSync,
  getItemActor,
  getHomebrewProficiencyMultiplier,
  getPrimaryGM,
  getSpecialMinimum,
  isCounterspellActivity,
  isDispelMagicActivity,
  isRemoveCurseActivity,
  isIdentifyActivity,
  getRestorationActivityType,
  isCounterspellName,
  randomRequestId,
  speakerFor,
  t,
  tf,
  usesHomebrewProficiency,
  validateBonusFormula
} from "./utils.js";

const pendingRequests = new Map();
const activeActors = new Set();
const REQUEST_TIMEOUT = 180_000;

function debug(...args) {
  console.debug(`${MODULE_ID} |`, ...args);
}

function emitTo(recipientId, message) {
  const envelope = { ...message, recipientId };
  if (recipientId === game.user.id) {
    void handleSocket(envelope);
    return;
  }
  game.socket.emit(SOCKET_NAME, envelope);
}

function requestRemote(type, recipientId, payload) {
  return new Promise(resolve => {
    const requestId = randomRequestId();
    const timer = window.setTimeout(() => {
      pendingRequests.delete(requestId);
      ui.notifications.warn(t("Notifications.RequestTimeout"));
      resolve(null);
    }, REQUEST_TIMEOUT);

    pendingRequests.set(requestId, result => {
      window.clearTimeout(timer);
      resolve(result);
    });

    emitTo(recipientId, {
      type,
      requestId,
      senderId: game.user.id,
      payload
    });
  });
}

async function answerRequest(message, result) {
  emitTo(message.senderId, {
    type: "response",
    replyTo: message.requestId,
    senderId: game.user.id,
    result
  });
}

function createD20Roll(parts, data, { advantage = false, disadvantage = false, minimum } = {}) {
  const RollClass = CONFIG.Dice.D20Roll;
  const formula = ["1d20", ...parts].join(" + ");
  if ( RollClass ) {
    return new RollClass(formula, data, {
      advantage,
      disadvantage,
      minimum,
      criticalSuccess: 20,
      criticalFailure: 1
    });
  }

  const baseDie = advantage && !disadvantage
    ? "2d20kh"
    : disadvantage && !advantage
      ? "2d20kl"
      : "1d20";
  const die = Number.isFinite(minimum) ? `${baseDie}min${minimum}` : baseDie;
  return new Roll([die, ...parts].join(" + "), data);
}

function getNaturalD20(roll) {
  const die = roll?.dice?.find(term => term.faces === 20);
  const keptResult = die?.results?.find(result => result.active === true)
    ?? die?.results?.find(result => result.active !== false);
  const natural = Number(keptResult?.result ?? die?.total);
  return Number.isFinite(natural) ? natural : null;
}

function highlightNaturalD20(message, html) {
  if (!message.getFlag(MODULE_ID, "highlightD20")) return;
  const total = html.querySelector(".dice-total");
  if (!total) return;

  total.classList.remove("critical", "fumble");
  const contentVisible = message.isContentVisible !== false && /\d/.test(total.textContent ?? "");
  if (!contentVisible) return;

  const natural = getNaturalD20(message.rolls?.[0]);
  if (natural === 20) total.classList.add("critical");
  else if (natural === 1) total.classList.add("fumble");
}

function getFixedDefenseBase(sourceType) {
  const isGlyph = sourceType === "glyph";
  const setting = isGlyph ? "glyphDefenseBase" : "scrollDefenseBase";
  const fallback = isGlyph ? 10 : 7;
  const configured = Number(game.settings.get(MODULE_ID, setting));
  return Number.isFinite(configured) ? configured : fallback;
}

async function handleSocket(message) {
  if (!message || message.recipientId !== game.user.id) return;

  if (message.type === "response") {
    const resolver = pendingRequests.get(message.replyTo);
    if (!resolver) return;
    pendingRequests.delete(message.replyTo);
    resolver(message.result ?? null);
    return;
  }

  try {
    let result = null;
    switch (message.type) {
      case "target-player":
        result = await promptTargetPlayer(message.payload.target);
        break;
      case "gm-review":
        if (game.user.isGM) {
          result = await promptGMReview(message.payload.counter, message.payload.target);
        }
        break;
      case "execute-target-roll":
        result = await executeTargetRoll(message.payload.target);
        break;
      default:
        if (["casting-", "identify-", "dispel-", "remove-curse-", "restoration-"].some(prefix => String(message.type).startsWith(prefix))) return;
        debug("Unknown socket message", message.type);
    }
    await answerRequest(message, result);
  } catch (error) {
    console.error(`${MODULE_ID} | Remote dialog failed`, error);
    await answerRequest(message, null);
  }
}



async function postRoll(roll, { actor, alias, flavor, rollMode }) {
  const messageData = {
    speaker: speakerFor(actor, alias),
    flavor,
    flags: { [MODULE_ID]: { highlightD20: true } }
  };
  const D20Roll = CONFIG.Dice.D20Roll;
  if (D20Roll && roll instanceof D20Roll) {
    return D20Roll.toMessage([roll], messageData, { rollMode });
  }
  return roll.toMessage(messageData, { rollMode });
}

async function postFixedTarget(target, total, base, proficiencyIncluded) {
  const title = target.sourceType === "glyph" ? t("Chat.GlyphDefense") : t("Chat.ScrollDefense");
  const proficiencyPart = proficiencyIncluded ? ` + ${target.creatorProf}` : "";
  const messageData = applyRollMode({
    speaker: speakerFor(null, target.actorName),
    content: `
      <div class="counterspell-plus-chat csp-fixed">
        <h3>${title}</h3>
        <p class="csp-formula">${base} + ${target.spellLevel} + ${target.creatorMod}${proficiencyPart}${target.knowledgeReduction ? ` - ${target.knowledgeReduction}` : ""} = <strong>${total}</strong></p>
      </div>`
  }, target.rollMode);
  return ChatMessage.create(messageData);
}

async function postResult({ counter, target, counterTotal, targetTotal, success, automatic = false, dc = null }) {
  const resultLabel = success ? t("Chat.Countered") : t("Chat.NotCountered");
  const resultClass = success ? "success" : "failure";
  const allRelevantRollsPublic = dc !== null
    ? counter.rollMode === "publicroll"
    : counter.rollMode === "publicroll" && target.rollMode === "publicroll";
  const detail = automatic
    ? t("Chat.AutomaticSuccess")
    : !allRelevantRollsPublic
      ? t("Chat.HiddenResults")
      : dc !== null
        ? tf("Chat.OfficialResult", { counterTotal, dc })
        : tf("Chat.OpposedResult", { counterTotal, targetTotal });
  const tieNote = counter.ruleset === RULESETS.HOMEBREW
    ? `<p class="csp-tie-note">${t("Chat.TieRule")}</p>`
    : "";

  const messageData = applyRollMode({
    speaker: speakerFor(null, counter.actorName),
    content: `
      <div class="counterspell-plus-chat">
        <h3>${escapeHTML(counter.itemName)}</h3>
        <div class="csp-result ${resultClass}">${escapeHTML(resultLabel)}</div>
        <p><strong>${escapeHTML(target.spellName)}</strong> — ${escapeHTML(target.actorName)}</p>
        <p>${escapeHTML(detail)}</p>
        ${tieNote}
      </div>`
  }, "publicroll");
  await ChatMessage.create(messageData);

  if (game.settings.get(MODULE_ID, "wildMagic") && isCounterspellName(target.spellName)) {
    const wildData = applyRollMode({
      speaker: speakerFor(null, counter.actorName),
      content: `
        <div class="counterspell-plus-chat csp-wild-magic">
          <h3>${t("Chat.WildMagicTitle")}</h3>
          <p>${t("Chat.WildMagicBody")}</p>
        </div>`
    }, "publicroll");
    await ChatMessage.create(wildData);
  }
}

async function executeTargetRoll(target) {
  const proficiencyIncluded = usesHomebrewProficiency();
  if (["scroll", "glyph"].includes(target.sourceType)) {
    const base = getFixedDefenseBase(target.sourceType);
    const proficiency = proficiencyIncluded ? target.creatorProf : 0;
    const total = base + target.spellLevel + target.creatorMod + proficiency - Number(target.knowledgeReduction ?? 0);
    await postFixedTarget(target, total, base, proficiencyIncluded);
    return { total };
  }

  const targetActor = getActorFromUuidSync(target.actorUuid);
  const bonusPart = bonusRollPart(target.bonusFormula);
  const targetMultiplier = getHomebrewProficiencyMultiplier(target.abjurer);
  const targetProfPart = targetMultiplier === 2 ? "2 * @prof" : targetMultiplier === 1 ? "@prof" : null;
  const targetParts = ["@slot", "@mod", targetProfPart, bonusPart].filter(Boolean);
  const targetRoll = await createD20Roll(targetParts, {
    slot: target.spellLevel,
    mod: target.abilityMod,
    prof: target.proficiency
  }, {
    ...resolveD20Options(target, { minimumSetting: "counterspellSpecialMinimum" })
  }).evaluate();
  await postRoll(targetRoll, {
    actor: targetActor,
    alias: target.actorName,
    flavor: tf("Chat.TargetRoll", { spell: target.spellName, actor: target.actorName }),
    rollMode: target.rollMode
  });
  return { total: targetRoll.total };
}

async function resolveHomebrew(counter, target) {
  const counterActor = getActorFromUuidSync(counter.actorUuid);
  const isFixedSource = ["scroll", "glyph"].includes(target.sourceType);
  const knowledgeAdvantage = Boolean(counter.knowsTargetSpell)
    && target.sourceType === "spell"
    && !isCounterspellName(target.spellName);
  const bonusPart = bonusRollPart(counter.bonusFormula);
  const specialMinimum = counter.specialSpellcaster
    ? getSpecialMinimum("counterspellSpecialMinimum")
    : undefined;
  const proficiencyMultiplier = getHomebrewProficiencyMultiplier(counter.abjurer);
  const proficiencyPart = proficiencyMultiplier === 2
    ? "2 * @prof"
    : proficiencyMultiplier === 1
      ? "@prof"
      : null;
  const counterParts = ["@slot", "@mod", proficiencyPart, bonusPart].filter(Boolean);
  const counterRoll = await createD20Roll(counterParts, {
    slot: counter.slotLevel,
    mod: counter.abilityMod,
    prof: counter.proficiency
  }, {
    ...resolveD20Options(counter, { bonusAdvantageSources: knowledgeAdvantage ? 1 : 0, minimumSetting: "counterspellSpecialMinimum" })
  }).evaluate();

  await postRoll(counterRoll, {
    actor: counterActor,
    alias: counter.actorName,
    flavor: `${tf(resolveD20Options(counter, { bonusAdvantageSources: knowledgeAdvantage ? 1 : 0 }).advantage ? "Chat.CounterspellRollAdvantage" : "Chat.CounterspellRoll", { actor: counter.actorName })}${specialMinimum ? ` — ${tf("Chat.SpecialMinimum", { minimum: specialMinimum })}` : ""}`,
    rollMode: counter.rollMode
  });

  const resolvedTarget = {
    ...target,
    knowledgeReduction: isFixedSource && counter.knowsTargetSpell ? 5 : 0
  };
  const targetResult = await requestRemote("execute-target-roll", target.rollUserId, { target: resolvedTarget });
  if (!targetResult) throw new Error(t("Notifications.TargetRollFailed"));
  const targetTotal = Number(targetResult.total);

  await postResult({
    counter,
    target,
    counterTotal: counterRoll.total,
    targetTotal,
    success: counterRoll.total > targetTotal
  });
  return counterRoll.total > targetTotal;
}

async function resolveOfficial2014(counter, target) {
  if (counter.slotLevel >= target.spellLevel) {
    await postResult({
      counter,
      target,
      counterTotal: null,
      targetTotal: null,
      success: true,
      automatic: true
    });
    return true;
  }

  const counterActor = getActorFromUuidSync(counter.actorUuid);
  const dc = 10 + target.spellLevel;
  const bonusPart = bonusRollPart(counter.bonusFormula);
  const specialMinimum = counter.specialSpellcaster
    ? getSpecialMinimum("counterspellSpecialMinimum")
    : undefined;
  const roll = await createD20Roll(["@mod", counter.abjurer ? "@prof" : null, bonusPart].filter(Boolean), { mod: counter.abilityMod, prof: counter.proficiency }, {
    ...resolveD20Options(counter, { minimumSetting: "counterspellSpecialMinimum" })
  }).evaluate();
  await postRoll(roll, {
    actor: counterActor,
    alias: counter.actorName,
    flavor: `${tf("Chat.OfficialRoll", { dc })}${specialMinimum ? ` — ${tf("Chat.SpecialMinimum", { minimum: specialMinimum })}` : ""}`,
    rollMode: counter.rollMode
  });
  await postResult({
    counter,
    target,
    counterTotal: roll.total,
    targetTotal: null,
    success: roll.total >= dc,
    dc
  });
  return roll.total >= dc;
}

async function startCounterspell(activity) {
  const item = getActivityItem(activity);
  const actor = getItemActor(item);
  if (!item || !actor) {
    ui.notifications.error(t("Notifications.ActorNotFound"));
    return;
  }

  if (activeActors.has(actor.uuid)) {
    ui.notifications.warn(t("Notifications.AlreadyPending"));
    return;
  }

  const gm = getPrimaryGM();
  if (!gm) {
    ui.notifications.error(t("Notifications.NoGM"));
    return;
  }

  activeActors.add(actor.uuid);
  try {
    const targetParticipant = await selectTargetParticipant();
    if (!targetParticipant) return;
    const session = { actor, item, userId: game.user.id };
    const ruleset = game.settings.get(MODULE_ID, "ruleset");
    let counter = await promptCasting(session, "counterspell", ruleset);
    if (!counter) return;
    counter.targetParticipant = targetParticipant;

    const warp = counter.castingSource === "spell" && !!actor.getFlag?.("kompendium-ll","activeArchon") &&
      actor.items.some(i=>i.flags?.["kompendium-ll"]?.vessel?.key==="warp-magic");
    let target = await requestRemote("target-player", targetParticipant.userId, {
      target: {
        actorUuid: targetParticipant.actorUuid,
        spellName: counter.targetSpellName || "",
        sourceType: "spell", spellLevel: 3,
        rollMode: game.settings.get("core", "rollMode") || "publicroll",
        ruleset, bonusFormula: "", disadvantage: warp
      }
    });
    if (!target) {
      ui.notifications.info(t("Notifications.CancelledByTarget"));
      return;
    }

    if (warp && target.sourceType==="spell") target.disadvantage=true;
    const declared = { ...counter };
    const review = await requestRemote("gm-review", gm.id, { counter, target });
    if (!review?.counter || !review?.target) {
      ui.notifications.info(t("Notifications.CancelledByGM"));
      return;
    }
    counter = review.counter;
    target = review.target;
    if (warp && target.sourceType==="spell") target.disadvantage=true;

    const validCounterBonus = validateBonusFormula(counter.bonusFormula);
    const validTargetBonus = ruleset !== RULESETS.HOMEBREW
      || target.sourceType !== "spell"
      || validateBonusFormula(target.bonusFormula);
    if (!validCounterBonus || !validTargetBonus) {
      ui.notifications.error(t("Notifications.InvalidBonusFormula"));
      return;
    }

    const payment = await consumeCounterspell(actor, item, declared, counter);
    const success = ruleset === RULESETS.OFFICIAL_2014
      ? await resolveOfficial2014(counter, target) : await resolveHomebrew(counter, target);
    const pool = actor.system.spells?.yscpvessel;
    if (success && warp && payment === "yscpvessel" && pool && pool.value < pool.max)
      await actor.update({"system.spells.yscpvessel.value":Math.min(pool.max,pool.value+1)});
  } catch (error) {
    console.error(`${MODULE_ID} | Counterspell workflow failed`, error);
    ui.notifications.error(error?.message || t("Notifications.GenericError"));
  } finally {
    activeActors.delete(actor.uuid);
  }
}

export function initializeWorkflow() {
  game.socket.on(SOCKET_NAME, handleSocket);
  Hooks.on("renderChatMessageHTML", highlightNaturalD20);

  Hooks.on("dnd5e.preUseActivity", activity => {
    if (!isCounterspellActivity(activity)) return;
    queueMicrotask(() => void startCounterspell(activity));
    return false;
  });

  const mod = game.modules.get(MODULE_ID);
  if (mod) (mod.api ??= {}).handlesActivity = activity =>
    isCounterspellActivity(activity) || isDispelMagicActivity(activity) ||
    isRemoveCurseActivity(activity) || isIdentifyActivity(activity) || !!getRestorationActivityType(activity);
  game.counterspellPlus = {
    startFromActivity: startCounterspell,
    version: game.modules.get(MODULE_ID)?.version
  };

  debug("Ready");
}
