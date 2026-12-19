import { getSlotChoices, t } from "./utils.js";

const providerId = "yarpenart-spellcaster-plus";
const prefix = "sc1:";
const floors = Object.freeze({
  identify: 1, lesser: 2, restoration: 2, greater: 5,
  counterspell: 3, dispel: 3, removeCurse: 3
});

function provider() {
  const mod = game.modules?.get?.(providerId);
  const api = mod?.active && mod.api?.counterspellPayments;
  return api?.version === 1 && typeof api.options === "function" && typeof api.pay === "function" ? api : null;
}

export function allowsIdentifyRitual(item) {
  return provider()?.allowsRitual?.(item) !== false;
}

// An empty managed list is authoritative. Only null/undefined means that
// D&D5e itself manages this spell. Never fall back to stale imported slots.
export function spellChoices(actor, item, kind) {
  const minimum = Math.max(floors[kind], Number(item.system?.level ?? floors[kind]));
  const valid = entry => Number.isInteger(entry.level) && entry.level >= minimum && entry.level <= 9;
  const managed = provider()?.options(item);
  if (managed != null) {
    return managed.filter(valid).map(({ key, label, level }) => ({ key: prefix + key, label, level }));
  }
  const restoration = ["lesser", "greater", "restoration"].includes(kind);
  const group = restoration ? "Restoration." : kind === "removeCurse" ? "RemoveCurse." : "";
  const choices = getSlotChoices(actor, item, {
    standardLabelKey: group + "Dialog.SlotStandard",
    pactLabelKey: group + "Dialog.SlotPact",
    includeEmpty: restoration, minimumLevel: minimum
  }).filter(valid);
  // Restoration's original form also displays exhausted native tiers.
  if (restoration) {
    const first = choices.find(c => c.value > 0) ?? choices[0];
    if (first) first.selected = true;
  }
  return choices;
}

export const counterspellChoices = (actor, item) => spellChoices(actor, item, "counterspell");
export const consumeCounterspell = (actor, item, declared, reviewed) =>
  consumeSpellPayment(actor, item, declared, reviewed, "counterspell");

// The review can adjust a scroll's level. For normal casting, re-resolve
// the exact actor, spell, pool, cost and level immediately before spending.
export async function consumeSpellPayment(actor, item, declared, reviewed, kind) {
  const identify = kind === "identify";
  const uuidField = identify ? "spellUuid" : "itemUuid";
  const levelField = identify ? "castLevel" : "slotLevel";
  const group = { counterspell: "", dispel: "Dispel.", removeCurse: "RemoveCurse.", identify: "Identify." }[kind] ?? "Restoration.";
  const fail = () => { throw new Error(t(group + "Notifications.SlotUnavailable")); };
  if (!actor?.isOwner || !item || !declared || !reviewed || actor.uuid !== declared.actorUuid ||
      item.uuid !== declared[uuidField] || ["actorUuid", uuidField, "castingSource", "slotKey"].some(k => declared[k] !== reviewed[k])) fail();
  if (declared.castingSource === "scroll") return;
  const spell = actor.items.get(item.id);
  if (!spell || spell.uuid !== declared[uuidField] || spell.actor !== actor || spell.type !== "spell") fail();
  if (declared[levelField] !== reviewed[levelField]) fail();
  if (identify && declared.castingSource === "ritual") {
    if (!allowsIdentifyRitual(spell) || declared.slotKey != null || declared.castLevel !== Number(spell.system.level)) fail();
    return;
  }
  if (declared.castingSource !== "spell") fail();
  const choice = spellChoices(actor, spell, kind).find(c =>
    c.key === declared.slotKey && c.level === declared[levelField]);
  if (!choice) fail();
  if (choice.key.startsWith(prefix)) {
    const api = provider(), key = choice.key.slice(prefix.length);
    if (api?.payWithReceipt) {
      const receipt = await api.payWithReceipt(spell, key);
      if (!receipt?.paid) fail();
      return receipt.slot;
    }
    if (await api?.pay(spell, key) !== true) fail();
    return;
  }
  const current = Number(actor.system.spells[choice.key]?.value);
  if (!Number.isSafeInteger(current) || current < 1) fail();
  const update = await actor.update({ [`system.spells.${choice.key}.value`]: current - 1 });
  if (update === null || update === false || Number(actor.system.spells[choice.key].value) !== current - 1) fail();
  return choice.key;
}
