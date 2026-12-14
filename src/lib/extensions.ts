// Chrome extension ids are 32 letters, a to p. Takes a bare id or any Web Store
// link (chromewebstore.google.com/detail/.../<id>, or the older
// chrome.google.com/webstore/detail/.../<id>).
export function parseWebstoreExtensionId(input: string): string | null {
  const text = input.trim();
  if (/^[a-p]{32}$/.test(text)) return text;
  try {
    const url = new URL(/^https?:/i.test(text) ? text : `https://${text}`);
    if (!/^(chromewebstore|chrome)\.google\.com$/.test(url.hostname)) return null;
    return url.pathname.split('/').find((part) => /^[a-p]{32}$/.test(part)) ?? null;
  } catch {
    return null;
  }
}
