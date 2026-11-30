// Strips every non-digit from the input in place. The caret stays where it was in the text the user
// sees: setting the value would otherwise throw it to the end
export function keepDigitsOnly(input: HTMLInputElement) {
  const { value, selectionStart } = input;
  const digits = value.replace(/\D/g, '');
  if (digits === value) return;
  const caret = value.slice(0, selectionStart ?? value.length).replace(/\D/g, '').length;
  input.value = digits;
  input.setSelectionRange(caret, caret);
}
