/** RFC 4180 CSV 파서. BOM 제거, 따옴표·이스케이프·CRLF 지원, 완전히 빈 행은 버린다. delimiter 로 탭 구분도 읽는다 */
export function parseCsv(text: string, delimiter = ","): string[][] {
  const s = text.replace(/^﻿/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  const endRow = () => {
    row.push(field);
    field = "";
    if (row.some((x) => x.trim() !== "")) rows.push(row);
    row = [];
  };

  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inQuotes) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += c;
      }
      continue;
    }
    // 따옴표는 칸의 맨 앞에 있을 때만 '감싸기'다. 칸 중간의 " 는 글자다 (예: 5'8" 같은 메모)
    if (c === '"' && field === "") inQuotes = true;
    else if (c === delimiter) {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      endRow();
    } else field += c;
  }
  if (field !== "" || row.length > 0) endRow();
  return rows;
}

/**
 * 탭 구분(스프레드시트 복사·붙여넣기)도 받는다. 첫 줄에 탭이 있으면 탭 구분으로 본다 —
 * 머리글에 쉼표가 들어 있어도("목표대학, 학과") 탭으로 나눈다. 스프레드시트는 줄바꿈이 든 칸을 따옴표로 감싸 복사하므로
 * 탭 구분도 따옴표를 아는 파서로 읽는다(줄 단위로 자르면 그 칸에서 행이 쪼개진다).
 */
export function parseTable(text: string): string[][] {
  const firstLine = text.split(/\r?\n/, 1)[0] ?? "";
  if (firstLine.includes("\t")) return parseCsv(text, "\t").map((r) => r.map((x) => x.trim()));
  return parseCsv(text);
}

/** CSV 한 칸. 엑셀은 =, +, -, @ 로 시작하는 칸을 수식으로 실행하므로 글자 칸이 그렇게 시작하면 앞에 ' 를 붙인다(숫자는 그대로) */
export function csvCell(v: string | number | boolean | null | undefined): string {
  const raw = v === null || v === undefined ? "" : String(v);
  const s = typeof v === "string" && /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

/** 엑셀에서 한글이 깨지지 않게 BOM 을 붙인 CSV 본문 */
export function toCsv(header: string[], rows: (string | number | boolean | null | undefined)[][]): string {
  return "\uFEFF" + [header.map(csvCell).join(","), ...rows.map((r) => r.map(csvCell).join(","))].join("\r\n");
}

