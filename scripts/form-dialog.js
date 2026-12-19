import { t } from "./utils.js";

export function validLevel(value, minimum = 0) {
  return (typeof value === "number" || (typeof value === "string" && value.trim() !== ""))
    && Number.isInteger(Number(value)) && Number(value) >= minimum && Number(value) <= 9;
}

// DialogV2 may resolve a nullish button result to the action name. Only a
// successful confirmation of this particular form may supply a declaration.
export function formDialog(defaultWidth, extraClass) {
  const classes = ["counterspell-plus-dialog"];
  if (extraClass) classes.push(extraClass);
  return async function waitForm({ title, content, confirmLabel, width = defaultWidth, onRender }) {
    let submitted = null;
    const confirmed = await foundry.applications.api.DialogV2.wait({
      window: { title }, position: { width }, classes: [...classes],
      content, render: onRender, rejectClose: false, modal: false,
      buttons: [
        {
          action: "cancel", label: t("Dialog.Cancel"), icon: "fa-solid fa-xmark",
          callback: () => false
        },
        {
          action: "confirm", label: confirmLabel, icon: "fa-solid fa-check", default: true,
          callback: (_event, button) => {
            const form = button.form;
            if (!form || !form.reportValidity()) return false;
            const data = new foundry.applications.ux.FormDataExtended(form).object;
            if (!data || typeof data !== "object" || Array.isArray(data) || !Object.keys(data).length) return false;
            submitted = data;
            return true;
          }
        }
      ]
    });
    return confirmed === true ? submitted : null;
  };
}
