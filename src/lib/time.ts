const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

/** 한국 날짜 'YYYY-MM-DD' */
export function kstDate(ms: number = Date.now()): string {
  return new Date(ms + KST_OFFSET_MS).toISOString().slice(0, 10);
}

export const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** '2026.12.12', '2026/12/12', '20261212', '2026-12-12 14:00' 등을 'YYYY-MM-DD'로 */
export function normalizeDate(input: string): string | null {
  const m = input.trim().match(/^(\d{4})[.\-/]?(\d{1,2})[.\-/]?(\d{1,2})/);
  if (!m) return null;
  const [, y, mo, d] = m;
  const out = `${y}-${mo!.padStart(2, "0")}-${d!.padStart(2, "0")}`;
  const t = Date.parse(`${out}T00:00:00Z`);
  return Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== out ? null : out;
}
