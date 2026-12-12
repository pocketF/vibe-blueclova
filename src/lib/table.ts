/**
 * 엑셀에서 복사해 붙여넣은 표(탭 구분) 또는 CSV를 읽습니다.
 * 첫 줄은 머리글이어야 하고, 카페24 주문 엑셀의 한글 머리글을 그대로 받아들입니다.
 */

export function parseDelimited(text: string): string[][] {
  const src = text.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  const firstLine = src.split("\n", 1)[0] ?? "";
  const delim = firstLine.includes("\t") ? "\t" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
    } else if (ch === '"' && field === "") quoted = true;
    else if (ch === delim) {
      row.push(field);
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.map((r) => r.map((c) => c.trim())).filter((r) => r.some((c) => c !== ""));
}

export type ColumnAliases<K extends string> = Record<K, string[]>;

function norm(h: string): string {
  return h.replace(/[\s()_\-·]/g, "").toLowerCase();
}

/** 머리글 → 필드 이름 매핑. 첫 번째로 맞는 별칭을 씁니다. */
export function mapHeader<K extends string>(header: string[], aliases: ColumnAliases<K>): Partial<Record<K, number>> {
  const out: Partial<Record<K, number>> = {};
  const normalized = header.map(norm);
  for (const key of Object.keys(aliases) as K[]) {
    for (const alias of aliases[key]) {
      const idx = normalized.indexOf(norm(alias));
      if (idx >= 0) {
        out[key] = idx;
        break;
      }
    }
  }
  return out;
}
