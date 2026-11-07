export function selectTextAfterFocus(field: HTMLInputElement | HTMLTextAreaElement) {
  requestAnimationFrame(() => {
    if (field.isConnected && field.ownerDocument.activeElement === field) field.select();
  });
}
