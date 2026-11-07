export function selectTextAfterFocus(field: HTMLInputElement | HTMLTextAreaElement) {
  requestAnimationFrame(() => {
    if (!field.isConnected || field.ownerDocument.activeElement !== field) return;
    field.select();
    field.scrollIntoView({ block: "nearest", inline: "nearest" });
  });
}
