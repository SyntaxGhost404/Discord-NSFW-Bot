// Shared by the router, search box and Worker. Limit the UTF-16 length
// without leaving half a character for encodeURIComponent at the boundary.
export const MAXIMUM_QUERY_LENGTH = 80;

export function normalizeQuery(value) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAXIMUM_QUERY_LENGTH)
    .replace(/[\ud800-\udfff]/gu, '')
    .trimEnd();
}
