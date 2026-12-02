/**
 * 화면에서 친 금액을 정수 원으로 읽는다. "490,000" · " 490000원 " → 490000, 빈 칸 → null.
 * 숫자로 읽을 수 없으면("49만", "10%") NaN 을 돌려준다 — 0 으로 바꾸면 0원짜리 청구가 말없이 저장된다.
 * NaN 은 저장하는 쪽 검증이 문구와 함께 거절한다.
 */
export function parseWon(raw: FormDataEntryValue | string | null | undefined): number | null {
  const s = String(raw ?? "")
    .replace(/[,\s]/g, "")
    .replace(/원$/, "");
  if (s === "") return null;
  return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : Number.NaN;
}
