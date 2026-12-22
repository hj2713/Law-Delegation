/**
 * Shared Blob-based file download utilities.
 *
 * Uses Blob + URL.createObjectURL instead of encodeURI("data:...") so characters
 * like "#", "%", "&", and UTF-8 punctuation are never truncated or corrupted.
 */

export function downloadBlob(
  content: BlobPart | BlobPart[],
  filename: string,
  mimeType: string,
): void {
  const parts = Array.isArray(content) ? content : [content];
  const blob = new Blob(parts, { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = window.document.createElement("a");
  link.href = url;
  link.download = filename;
  link.style.display = "none";
  window.document.body.appendChild(link);
  link.click();
  window.document.body.removeChild(link);
  // Delay revoke slightly so browsers complete the download stream cleanly.
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  const raw =
    typeof value === "object"
      ? JSON.stringify(value)
      : String(value);
  if (/[",\r\n]/.test(raw)) {
    return `"${raw.replace(/"/g, '""')}"`;
  }
  return raw;
}

export function downloadCsv(
  headers: string[],
  rows: unknown[][],
  filename: string,
  options: { bom?: boolean } = {},
): void {
  const { bom = true } = options;
  const lines = [
    headers.map(escapeCsvCell).join(","),
    ...rows.map((row) => row.map(escapeCsvCell).join(",")),
  ];
  const payload = (bom ? "\uFEFF" : "") + lines.join("\r\n");
  downloadBlob(payload, filename, "text/csv;charset=utf-8");
}

export function downloadJson(data: unknown, filename: string): void {
  const payload = JSON.stringify(data, null, 2);
  downloadBlob(payload, filename, "application/json;charset=utf-8");
}

export function downloadJsonl(records: unknown[], filename: string): void {
  const payload = records.map((record) => JSON.stringify(record)).join("\n");
  downloadBlob(payload, filename, "application/x-ndjson;charset=utf-8");
}

export function sanitizeFilename(name: string, fallback = "export"): string {
  const cleaned = (name || "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return cleaned || fallback;
}
