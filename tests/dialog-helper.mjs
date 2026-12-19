// Exercise the same button callbacks DialogV2 uses. In particular, a nullish
// callback may fall back to the action string instead of resolving to null.
export function press(dialog, action, fields, valid = true) {
  const button = dialog.buttons.find(b => b.action === action);
  const form = { reportValidity: () => valid, fields };
  return button.callback(null, {form}) ?? button.action;
}

export function submit(dialog, fields, valid = true) {
  return press(dialog, "confirm", fields, valid);
}

export class FormDataExtended {
  constructor(form) { this.object = form.fields; }
}
