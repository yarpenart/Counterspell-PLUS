import { MODULE_ID } from "./config.js";

export function t(key) {
  return game.i18n.localize(`COUNTERSPELL_PLUS.${key}`);
}

export function tf(key, data) {
  return game.i18n.format(`COUNTERSPELL_PLUS.${key}`, data);
}

export function escapeHTML(value) {
  return foundry.utils.escapeHTML(String(value ?? ""));
}

export function normalizeName(value) {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLocaleLowerCase();
}

export function getActivityItem(activity) {
  const candidates = [activity?.item, activity?.parent, activity?.subject];
  return candidates.find(candidate => candidate?.documentName === "Item" || candidate?.type === "spell") ?? null;
}

export function getItemActor(item) {
  return item?.actor ?? (item?.parent?.documentName === "Actor" ? item.parent : null);
}

export function isCounterspellActivity(activity) {
  if (!game.settings.get(MODULE_ID, "enabled")) return false;

  const item = getActivityItem(activity);
  if (!item || item.type !== "spell") return false;

  const identifier = normalizeName(item.system?.identifier);
  if (identifier === "counterspell") return true;

  const configured = game.settings.get(MODULE_ID, "counterspellNames")
    .split(",")
    .map(normalizeName)
    .filter(Boolean);
  const itemName = normalizeName(item.name);

  return configured.some(name => itemName === name || itemName.startsWith(`${name} (`));
}

export function isDispelMagicActivity(activity) {
  if (!game.settings.get(MODULE_ID, "dispelEnabled")) return false;

  const item = getActivityItem(activity);
  if (!item || item.type !== "spell") return false;

  const identifier = normalizeName(item.system?.identifier);
  if (identifier === "dispel-magic" || identifier === "dispelmagic") return true;

  const configured = game.settings.get(MODULE_ID, "dispelMagicNames")
    .split(",")
    .map(normalizeName)
    .filter(Boolean);
  const itemName = normalizeName(item.name);

  return configured.some(name => itemName === name || itemName.startsWith(`${name} (`));
}

export function isRemoveCurseActivity(activity) {
  if (!game.settings.get(MODULE_ID, "removeCurseEnabled")) return false;

  const item = getActivityItem(activity);
  if (!item || item.type !== "spell") return false;

  const identifier = normalizeName(item.system?.identifier);
  if (identifier === "remove-curse" || identifier === "removecurse") return true;

  const configured = game.settings.get(MODULE_ID, "removeCurseNames")
    .split(",")
    .map(normalizeName)
    .filter(Boolean);
  const itemName = normalizeName(item.name);

  return configured.some(name => itemName === name || itemName.startsWith(`${name} (`));
}

function matchesConfiguredItemName(item, setting) {
  const configured = String(game.settings.get(MODULE_ID, setting) ?? "")
    .split(",")
    .map(normalizeName)
    .filter(Boolean);
  const itemName = normalizeName(item?.name);
  return configured.some(name => itemName === name || itemName.startsWith(`${name} (`));
}

export function getRestorationActivityType(activity) {
  if (!game.settings.get(MODULE_ID, "restorationEnabled")) return null;

  const item = getActivityItem(activity);
  if (!item || item.type !== "spell") return null;

  const ruleset = game.settings.get(MODULE_ID, "restorationRuleset");
  const identifier = normalizeName(item.system?.identifier).replaceAll("-", "");

  if (ruleset === "official2014") {
    if (identifier === "lesserrestoration" || matchesConfiguredItemName(item, "lesserRestorationNames")) {
      return "lesser";
    }
    if (identifier === "greaterrestoration" || matchesConfiguredItemName(item, "greaterRestorationNames")) {
      return "greater";
    }
    return null;
  }

  if (identifier === "restoration" || matchesConfiguredItemName(item, "restorationNames")) {
    return "restoration";
  }
  return null;
}

export function isIdentifyActivity(activity) {
  if (!game.settings.get(MODULE_ID, "identifyEnabled")) return false;

  const item = getActivityItem(activity);
  if (!item || item.type !== "spell") return false;

  const identifier = normalizeName(item.system?.identifier).replaceAll("-", "");
  if (identifier === "identify") return true;
  return matchesConfiguredItemName(item, "identifyNames");
}

export function isCounterspellName(name) {
  const normalized = normalizeName(name);
  return normalized.startsWith("counterspell")
    || normalized.startsWith("kontrzaklecie")
    || normalized.startsWith("kontrczar");
}

export function getPrimaryGM() {
  return game.users
    .filter(user => user.active && user.isGM)
    .sort((a, b) => a.id.localeCompare(b.id))[0] ?? null;
}

export function getAbilityEntries(actor, selected) {
  const abilities = actor?.system?.abilities ?? {};
  return Object.keys(abilities).map(key => {
    const config = CONFIG.DND5E.abilities?.[key];
    const labelKey = typeof config === "object" ? config.label : config;
    const label = labelKey ? game.i18n.localize(labelKey) : key.toUpperCase();
    return {
      key,
      label,
      mod: Number(abilities[key]?.mod ?? 0),
      selected: key === selected
    };
  });
}

export function getDefaultAbility(actor) {
  const configured = actor?.system?.attributes?.spellcasting;
  if (configured && actor.system.abilities?.[configured]) return configured;
  return ["int", "wis", "cha"].find(key => actor?.system?.abilities?.[key])
    ?? Object.keys(actor?.system?.abilities ?? {})[0]
    ?? "int";
}

export function getAbilityData(actor, ability) {
  return {
    ability,
    abilityMod: Number(actor?.system?.abilities?.[ability]?.mod ?? 0),
    proficiency: Number(actor?.system?.attributes?.prof ?? 0)
  };
}

export function getSlotChoices(actor, item, {
  standardLabelKey = "Dialog.SlotStandard",
  pactLabelKey = "Dialog.SlotPact",
  includeEmpty = false,
  minimumLevel = Math.max(1, Number(item?.system?.level ?? 3))
} = {}) {
  const choices = [];
  const available = slot => (slot?.max == null || slot.max > 0 || slot.override > 0)
    ? Math.max(0, Number(slot?.value ?? 0)) : 0;

  for (let level = minimumLevel; level <= 9; level += 1) {
    const key = `spell${level}`;
    const slot = actor?.system?.spells?.[key];
    const value = available(slot);
    if (!includeEmpty && !value) continue;
    choices.push({
      key,
      level,
      value,
      label: tf(standardLabelKey, { level, value })
    });
  }

  const pact = actor?.system?.spells?.pact;
  const pactLevel = Number(pact?.level ?? 0);
  const pactValue = available(pact);
  if (pactLevel >= minimumLevel && (includeEmpty || pactValue > 0)) {
    choices.push({
      key: "pact",
      level: pactLevel,
      value: pactValue,
      label: tf(pactLabelKey, { level: pactLevel, value: pactValue })
    });
  }

  return choices;
}

export function getRollModeEntries(selected) {
  const modes = [
    { key: "publicroll", label: t("Dialog.RollModePublic") },
    { key: "gmroll", label: t("Dialog.RollModePrivate") },
    { key: "blindroll", label: t("Dialog.RollModeBlind") }
  ];
  return modes.map(mode => ({
    ...mode,
    selected: mode.key === selected
  }));
}

export function getActorFromUuidSync(uuid) {
  if (!uuid) return null;
  const document = fromUuidSync(uuid);
  if (!document) return null;
  if (document.documentName === "Actor") return document;
  return document.actor ?? null;
}

export function getSceneCasterEntries() {
  const tokens = canvas?.tokens?.placeables ?? [];
  const tokenEntries = tokens
    .map(token => ({
      uuid: token.document.uuid,
      name: token.name,
      actor: token.actor,
      kind: "token"
    }))
    .filter(entry => entry.actor)
    .sort((a, b) => a.name.localeCompare(b.name));

  const actorIdsOnScene = new Set(tokenEntries.map(entry => entry.actor.id));
  const actorEntries = game.actors
    .filter(actor => !actorIdsOnScene.has(actor.id))
    .map(actor => ({
      uuid: actor.uuid,
      name: actor.name,
      actor,
      kind: "actor"
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  return [...tokenEntries, ...actorEntries];
}

export function getActiveOwner(actor) {
  if (!actor) return null;
  const ownerLevel = CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER;
  return game.users.find(user => user.active && !user.isGM && actor.testUserPermission(user, ownerLevel)) ?? null;
}

export function speakerFor(actor, alias) {
  if (actor) return ChatMessage.getSpeaker({ actor });
  return { alias: alias || t("Chat.UnknownCaster") };
}

export function applyRollMode(messageData, rollMode) {
  if (typeof ChatMessage.applyRollMode === "function") {
    ChatMessage.applyRollMode(messageData, rollMode);
    return messageData;
  }

  const gmIds = game.users.filter(user => user.isGM).map(user => user.id);
  if (rollMode === "gmroll") messageData.whisper = gmIds;
  if (rollMode === "blindroll") {
    messageData.whisper = gmIds;
    messageData.blind = true;
  }
  return messageData;
}

export function parseNumber(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

export function normalizeBonusFormula(value) {
  return String(value ?? "").trim();
}

export function validateBonusFormula(value) {
  const formula = normalizeBonusFormula(value);
  if (!formula) return true;
  try {
    void new Roll(formula, {});
    return true;
  } catch (_error) {
    return false;
  }
}

export function bonusRollPart(value) {
  const formula = normalizeBonusFormula(value);
  return formula ? `(${formula})` : null;
}

export function getSpecialMinimum(setting) {
  const configured = Number(game.settings.get(MODULE_ID, setting));
  if (!Number.isFinite(configured)) return 15;
  return Math.min(20, Math.max(1, Math.trunc(configured)));
}

export function usesHomebrewProficiency() {
  return Boolean(game.settings.get(MODULE_ID, "includeProficiency"));
}

export function isAbjurerOptionEnabled() {
  return Boolean(game.settings.get(MODULE_ID, "abjurerEnabled"));
}

export function getHomebrewProficiencyMultiplier(abjurer = false) {
  return (usesHomebrewProficiency() ? 1 : 0) + (abjurer ? 1 : 0);
}

export function activateAbjurerProficiency(_event, dialog) {
  const root = dialog?.element;
  const abjurer = root?.querySelector("[data-csp-abjurer]");
  const castingRoot = root?.querySelector("[data-csp-homebrew-casting]");
  const castingSource = castingRoot?.querySelector("[data-csp-casting-source-select]");
  const controlledInputs = root?.querySelectorAll("[data-csp-casting-source], [data-csp-scroll-author-prof]") ?? [];

  const updateInputs = () => {
    const selectedSource = String(castingSource?.value ?? "");
    for (const input of controlledInputs) {
      const requiredSource = input.dataset.cspCastingSource;
      const sourceDisabled = Boolean(castingSource && requiredSource && requiredSource !== selectedSource);
      const proficiencyDisabled = input.hasAttribute("data-csp-scroll-author-prof")
        && input.dataset.baseProficiency !== "true"
        && !Boolean(abjurer?.checked);
      input.disabled = sourceDisabled || proficiencyDisabled;

      const group = input.closest(".form-group");
      group?.classList.toggle("csp-field-disabled", input.disabled);
      group?.setAttribute("aria-disabled", String(input.disabled));
    }
  };

  abjurer?.addEventListener("change", updateInputs);
  castingSource?.addEventListener("change", updateInputs);
  updateInputs();
}

export function activateTargetSearch(_event, dialog) {
  const root = dialog?.element;
  const input = root?.querySelector("[data-csp-target-filter]");
  const select = root?.querySelector("[data-csp-target-select]");
  const count = root?.querySelector("[data-csp-target-count]");
  if (!input || !select) return;

  const entries = Array.from(select.options).map(option => ({
    value: option.value,
    label: option.textContent ?? option.value
  }));

  const sourceScope = root?.querySelector("[data-csp-homebrew-target-source]");
  const sourceType = sourceScope?.querySelector("[data-csp-source-type-select]");
  const manualCreatorInputs = sourceScope?.querySelectorAll("[data-csp-manual-creator]") ?? [];
  const normalSourceInputs = sourceScope?.querySelectorAll("[data-csp-normal-source]") ?? [];

  const setDisabled = (control, disabled) => {
    control.disabled = disabled;
    const group = control.closest(".form-group");
    group?.classList.toggle("csp-field-disabled", disabled);
    group?.setAttribute("aria-disabled", String(disabled));
  };

  const updateSourceControls = () => {
    if (!sourceType) return;
    const targetChoice = String(select.value ?? "");
    const glyphTarget = targetChoice === "special:glyph";
    const unknownTarget = targetChoice === "special:unknown";
    if (glyphTarget) sourceType.value = "glyph";
    sourceType.disabled = glyphTarget;

    const fixedSource = sourceType.value === "scroll" || sourceType.value === "glyph";
    for (const control of manualCreatorInputs) {
      setDisabled(control, !fixedSource && !unknownTarget);
    }
    for (const control of normalSourceInputs) {
      setDisabled(control, fixedSource);
    }
  };

  const filterEntries = () => {
    const query = normalizeName(input.value);
    const previous = select.value;
    const matches = entries.filter(entry => normalizeName(entry.label).includes(query));
    const fragment = document.createDocumentFragment();
    for (const entry of matches) {
      const option = document.createElement("option");
      option.value = entry.value;
      option.textContent = entry.label;
      fragment.append(option);
    }
    select.replaceChildren(fragment);
    if (matches.some(entry => entry.value === previous)) select.value = previous;
    if (count) count.textContent = tf("Dialog.TargetsFound", { count: matches.length });
    updateSourceControls();
  };

  input.addEventListener("input", filterEntries);
  input.addEventListener("keydown", event => {
    if (event.key !== "ArrowDown") return;
    event.preventDefault();
    select.focus();
  });
  select.addEventListener("change", updateSourceControls);
  sourceType?.addEventListener("change", updateSourceControls);
  filterEntries();
}

export function randomRequestId() {
  return foundry.utils.randomID(24);
}
