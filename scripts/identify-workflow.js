import { consumeSpellPayment } from "./counterspell-payment.js";
import { ownsActor } from "./participants.js";
import { MODULE_ID, RULESETS, SOCKET_NAME } from "./config.js";
import { promptGMIdentifyReview, promptIdentifier } from "./identify-dialogs.js";
import {
  escapeHTML,
  getActivityItem,
  getActorFromUuidSync,
  getItemActor,
  getPrimaryGM,
  isIdentifyActivity,
  randomRequestId,
  speakerFor,
  t,
  tf
} from "./utils.js";

const pendingRequests = new Map();
const activeActors = new Set();
const REQUEST_TIMEOUT = 180_000;

function debug(...args) {
  console.debug(`${MODULE_ID} | Identify |`, ...args);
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
      ui.notifications.warn(t("Identify.Notifications.RequestTimeout"));
      resolve({approved:false, reason:"timeout"});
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

// Never infer a free cast from a missing slot. The owning module checks
// the selected embedded feature, the current form and the shared spell list.
function changedMinor() {
  return Object.assign(new Error(t("Identify.Notifications.MinorChanged")), { reason: "changed" });
}

function minorPayment(actor, item, declared) {
  if (declared.castingSource !== "minorMagick") return null;
  const ll = game.modules.get("kompendium-ll");
  const api = ll?.active && ll.api?.minorMagickIdentify;
  if (getPrimaryGM()?.id !== game.user.id || declared.slotKey != null ||
      declared.castLevel !== 1 || item.system.level !== 1 ||
      !api?.available?.(actor, item, declared.minor)) throw changedMinor();
  return api;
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
  if (!String(message.type).startsWith("identify-")) return;

  try {
    let result = { approved: false, reason: "cancelled" };
    if (message.type === "identify-gm-review" && game.user.isGM) {
      const declared = message.payload?.identifier;
      const sender = game.users.get(message.senderId);
      const actor = getActorFromUuidSync(declared?.actorUuid);
      const item = actor?.items.find(i => i.uuid === declared?.spellUuid);
      if (!sender?.active || sender.id !== declared?.userId || !ownsActor(actor, sender) ||
          !item || !isIdentifyActivity({item})) throw new Error(t("Identify.Notifications.ActorNotFound"));
      const minor = minorPayment(actor, item, declared);
      if (minor) {
        declared.ruleset = game.settings.get(MODULE_ID, "identifyRuleset");
        declared.slotLabel = null;
        declared.actorName = actor.name;
        declared.spellName = item.name;
      }
      const review = await promptGMIdentifyReview({ ...declared });
      if (review) {
        if (!sender.active || !ownsActor(actor, sender)) throw new Error(t("Identify.Notifications.ActorNotFound"));
        if (minor) {
          if (getActorFromUuidSync(declared.actorUuid) !== actor || !isIdentifyActivity({item}) ||
              minorPayment(actor, item, declared) !== minor) throw changedMinor();
          const outcome = typeof minor.payWithStatus === "function"
            ? await minor.payWithStatus(actor, item, declared.minor)
            : await minor.pay(actor, item, declared.minor) === true ? "paid" : "unavailable";
          if (outcome === "cancelled") {
            return answerRequest(message, { approved: false, reason: "cancelled" });
          }
          if (outcome === "changed") throw changedMinor();
          if (outcome !== "paid") throw new Error(t("Identify.Notifications.SlotUnavailable"));
        } else {
          await consumeSpellPayment(actor, item, declared, review, "identify");
        }
        await completeIdentification(review);
        result = { approved: true };
      }
    }
    await answerRequest(message, result);
  } catch (error) {
    // Never send internal error text or GM review details over the socket.
    const changed = error?.reason === "changed";
    if (changed) ui.notifications.warn(t("Identify.Notifications.MinorChanged"));
    else {
      console.error(`${MODULE_ID} | Identify remote workflow failed`, error);
      ui.notifications.error(error?.message || t("Identify.Notifications.GenericError"));
    }
    await answerRequest(message, { approved: false, reason: changed ? "changed" : "error" });
  }
}

function privateRecipients(identifier) {
  return [...new Set([
    ...game.users.filter(user => user.isGM).map(user => user.id),
    identifier.userId
  ].filter(Boolean))];
}

function castingSourceLabel(identifier) {
  return t(`Identify.Dialog.Source.${identifier.castingSource}`);
}

async function enrichRevealedText(value) {
  const content = String(value ?? "");
  const editor = foundry.applications?.ux?.TextEditor?.implementation;
  if (typeof editor?.enrichHTML === "function") {
    return editor.enrichHTML(content, { async: true });
  }
  return escapeHTML(content).replaceAll("\n", "<br>");
}

async function postIdentificationResult(identifier) {
  const hasDocument = Boolean(identifier.actualItemUuid);
  const description = hasDocument && identifier.mundaneItem
    ? t("Identify.Chat.MundaneItem")
    : hasDocument && identifier.revealDescription
    ? await enrichRevealedText(identifier.revealDescription)
    : hasDocument
      ? t("Identify.Chat.DetailsSoon")
      : t("Identify.Chat.MissingItemDetailsSoon");
  const curseDetails = identifier.revealCurse && identifier.curseDetails
    ? await enrichRevealedText(identifier.curseDetails)
    : "";
  const curse = curseDetails
    ? `<section class="csp-identify-curse"><h4>${t("Identify.Chat.CurseTitle")}</h4>${curseDetails}</section>`
    : "";
  await ChatMessage.create({
    speaker: speakerFor(getActorFromUuidSync(identifier.actorUuid), identifier.actorName),
    whisper: privateRecipients(identifier),
    content: `
      <div class="counterspell-plus-chat csp-identify-result success">
        <header class="csp-identify-result-header">
          <img src="${escapeHTML(identifier.itemImg)}" alt="">
          <div>
            <h3>${escapeHTML(t("Identify.Chat.Success"))}</h3>
            <strong>${escapeHTML(identifier.finalItemName)}</strong>
          </div>
        </header>
        <p>${tf("Identify.Chat.CastSummary", {
          caster: escapeHTML(identifier.actorName),
          level: identifier.castLevel,
          source: escapeHTML(castingSourceLabel(identifier))
        })}</p>
        <section class="csp-identify-description">${description}</section>
        ${curse}
        <small>${t("Identify.Chat.PrivateRecipients")}</small>
      </div>`
  });
}

async function openRiskSave(identifier) {
  if (!identifier.risk || identifier.ruleset !== RULESETS.HOMEBREW) return;
  const api = typeof game.statShift?.openHomebrew === "function"
    ? game.statShift.openHomebrew
    : game.statShift?.openHomebrewSave;
  if (typeof api !== "function") {
    ui.notifications.warn(t("Identify.Notifications.StatShiftMissing"));
    await ChatMessage.create({
      speaker: speakerFor(null, t("Identify.Chat.GMNotice")),
      whisper: game.users.filter(user => user.isGM).map(user => user.id),
      content: `<div class="counterspell-plus-chat csp-identify-risk-warning"><strong>${escapeHTML(t("Identify.Notifications.StatShiftMissing"))}</strong></div>`
    });
    return;
  }

  await api.call(game.statShift, {
    actorUuid: identifier.actorUuid,
    sourceLabel: tf("Identify.StatShift.Source", { item: identifier.finalItemName }),
    requireSave: true,
    lockSaveRequirement: true,
    defaults: {
      title: tf("Identify.StatShift.Title", { item: identifier.finalItemName }),
      effectName: tf("Identify.StatShift.EffectName", { item: identifier.finalItemName }),
      description: tf("Identify.StatShift.Description", { level: identifier.castLevel }),
      dc: 15,
      rollBonus: identifier.castLevel,
      rollMode: identifier.rollMode,
      mode: "add",
      durationValue: 1,
      durationUnit: "hours",
      successIcon: "icons/sundries/scrolls/scroll-bound-blue-red.webp",
      failureIcon: "icons/sundries/scrolls/scroll-bound-blue-red.webp",
      applySuccess: false,
      applyFailure: true
    }
  });
}

async function completeIdentification(identifier) {
  await openRiskSave(identifier);
  await postIdentificationResult(identifier);
}

async function startIdentify(activity, minor = null) {
  const item = getActivityItem(activity);
  const actor = getItemActor(item);
  if (!item || !actor) {
    ui.notifications.error(t("Identify.Notifications.ActorNotFound"));
    return;
  }
  if (activeActors.has(actor.uuid)) {
    ui.notifications.warn(t("Identify.Notifications.AlreadyPending"));
    return;
  }
  const gm = getPrimaryGM();
  if (!gm) {
    ui.notifications.error(t("Identify.Notifications.NoGM"));
    return;
  }

  activeActors.add(actor.uuid);
  try {
    const ruleset = game.settings.get(MODULE_ID, "identifyRuleset");
    const identifier = await promptIdentifier(actor, item, ruleset, {minor});
    if (!identifier) return;
    const result = await requestRemote("identify-gm-review", gm.id, { identifier });
    if (!result?.approved) {
      // Local GM errors and request timeouts have already been shown once.
      if (result?.reason === "timeout") return;
      if (result?.reason === "changed" || result?.reason === "error") {
        if (gm.id !== game.user.id) {
          if (result.reason === "changed") ui.notifications.warn(t("Identify.Notifications.MinorChanged"));
          else ui.notifications.error(t("Identify.Notifications.GenericError"));
        }
        return;
      }
      ui.notifications.info(t(gm.id === game.user.id
        ? "Identify.Notifications.Cancelled" : "Identify.Notifications.CancelledByGM"));
      return;
    }
    ui.notifications.info(t("Identify.Notifications.Approved"));
  } catch (error) {
    console.error(`${MODULE_ID} | Identify workflow failed`, error);
    ui.notifications.error(error?.message || t("Identify.Notifications.GenericError"));
  } finally {
    activeActors.delete(actor.uuid);
  }
}

export function initializeIdentifyWorkflow() {
  game.socket.on(SOCKET_NAME, handleSocket);
  Hooks.on("dnd5e.preUseActivity", activity => {
    if (!isIdentifyActivity(activity)) return;
    queueMicrotask(() => void startIdentify(activity));
    return false;
  });

  game.counterspellPlus = game.counterspellPlus ?? {};
  game.counterspellPlus.startIdentifyFromActivity = activity => startIdentify(activity);
  game.counterspellPlus.minorMagickIdentify = {
    matches: item => isIdentifyActivity({item}),
    start: (item, request) => startIdentify({item}, request)
  };
  debug("Ready");
}
