import { getSlotChoices, t } from "./utils.js";

const providerId = "yarpenart-spellcaster-plus";
const prefix = "sc1:";

function provider() {
  const mod = game.modules?.get?.(providerId);
  const api = mod?.active && mod.api?.counterspellPayments;
  return api?.version === 1 && typeof api.options === "function" && typeof api.pay === "function" ? api : null;
}

// null means ordinary D&D5e casting. An empty list means a managed caster
// with no remaining payments. Do not use stale imported slots in that case.
export function counterspellChoices(actor, item) {
  const managed = provider()?.options(item);
  if (managed == null) {
    return getSlotChoices(actor, item).filter(entry => {
      const slot = actor.system.spells[entry.key];
      return slot.max == null || slot.max > 0 || slot.override > 0;
    });
  }
  return managed.map(({ key, label, level }) => ({ key: prefix + key, label, level }));
}

export async function consumeCounterspell(actor, item, declared, reviewed) {
  const fail = () => { throw new Error(t("Notifications.SlotUnavailable")); };
  if (!actor || !item || !actor.isOwner || actor.uuid !== declared.actorUuid || item.uuid !== declared.itemUuid
    || ["actorUuid", "itemUuid", "castingSource", "slotKey"].some(k => declared[k] !== reviewed[k])) fail();
  if (declared.castingSource === "scroll") return;
  if (declared.castingSource !== "spell" || declared.slotLevel !== reviewed.slotLevel) fail();
  const spell = actor.items.get(item.id);
  if (!spell || spell.uuid !== declared.itemUuid || spell.actor !== actor || spell.type !== "spell") fail();
  const choice = counterspellChoices(actor, spell).find(c => c.key === declared.slotKey && c.level === declared.slotLevel);
  if (!choice) fail();
  if (choice.key.startsWith(prefix)) {
    if (await provider()?.pay(spell, choice.key.slice(prefix.length)) !== true) fail();
    return;
  }
  const current = Number(actor.system.spells[choice.key].value);
  if (!Number.isSafeInteger(current) || current < 1) fail();
  const update = await actor.update({ [`system.spells.${choice.key}.value`]: current - 1 });
  if (update === null || update === false || Number(actor.system.spells[choice.key].value) !== current - 1) fail();
}
