/**
 * Resolves once every <img> in a print window has loaded or failed (or after `timeoutMs`), so a
 * white-label logo is on the page before the print dialog opens. A logo that fails to load never
 * blocks printing; the document still carries the organisation's name.
 */
export function whenImagesReady(doc: Document, timeoutMs = 3000): Promise<void> {
  const pending = Array.from(doc.images).filter((img) => !img.complete);
  if (pending.length === 0) return Promise.resolve();
  return new Promise((resolve) => {
    let left = pending.length;
    const done = () => { left -= 1; if (left <= 0) resolve(); };
    pending.forEach((img) => {
      img.addEventListener("load", done, { once: true });
      img.addEventListener("error", done, { once: true });
    });
    setTimeout(resolve, timeoutMs);
  });
}
