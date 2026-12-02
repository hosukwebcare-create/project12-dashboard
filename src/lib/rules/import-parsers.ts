import { toDate } from "./week";

/**
 * 이름 뒤 표기를 분리한다. "이상윤/S" → 단기, "장지아/3" → 뜻이 확인되지 않은 표기(tag)로 보존.
 * "김지민B" 처럼 붙여 쓴 동명이인 구분 문자는 이름의 일부로 둔다. "박민서B/S", "장은진/,S" 도 처리.
 */
export function splitNameSuffix(raw: string): { name: string; short: boolean; tag: string | null } {
  const t = raw.trim();
  const i = t.indexOf("/");
  if (i < 0) return { name: t, short: false, tag: null };
  const tokens = t
    .slice(i + 1)
    .split(/[\/,\s]+/)
    .map((x) => x.trim())
    .filter(Boolean);
  const short = tokens.some((x) => /^s$/i.test(x));
  const rest = tokens.filter((x) => !/^s$/i.test(x));
  return { name: t.slice(0, i).trim(), short, tag: rest.length ? "/" + rest.join("/") : null };
}

/** 좌석번호 칸에 적힌 상태 낱말("상담", "종료") → 회원 상태 */
export function statusFromToken(raw: string): "prospect" | "enrolled" | "paused" | "withdrawn" | null {
  const s = raw.trim();
  if (!s) return null;
  if (/^(상담|미등록|대기|문의)$/.test(s)) return "prospect";
  if (/^(종료|퇴원|퇴실|탈퇴|만료)$/.test(s)) return "withdrawn";
  if (/^(휴원|휴식|휴학|일시정지)$/.test(s)) return "paused";
  if (/^(등록|재원|이용중)$/.test(s)) return "enrolled";
  return null;
}

/** 하이픈 표기로 맞춘 전화번호의 형식. 휴대폰과 일반전화(지역번호·070)를 받는다 — 보호자 연락처에는 집·직장 번호가 섞여 있다 */
export const PHONE_RE = /^0\d{1,2}-\d{3,4}-\d{4}$/;

/** "한백고3" / "가온고 2" → 학교·학년 */
export function splitSchoolGrade(raw: string): { school: string | null; grade: string | null } {
  const s = raw.trim();
  if (!s) return { school: null, grade: null };
  const m = s.match(/^(.*?)\s*(\d)\s*(학년)?$/);
  if (m && m[1].trim()) return { school: m[1].trim(), grade: m[2] };
  return { school: s, grade: null };
}

/** 'YYYY-MM-DD' 가 달력에 있는 날짜인지. "2026-02-30" 같은 값은 DB 가 거부한다 */
export function isRealDate(key: string): boolean {
  const m = key.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return d.getFullYear() === Number(m[1]) && d.getMonth() === Number(m[2]) - 1 && d.getDate() === Number(m[3]);
}

/**
 * 시트의 기간 표기를 날짜 쌍으로.
 * "7월16~8월17일[33일]" / "7월21일~8월17일 [28일]" / "2026-08-18 ~ 2026-09-17"
 * 연도가 없으면 시작일이 기준일에 가장 가까운 해로 읽는다(작년·올해·내년 중). 기준일의 연도를 그대로 쓰면
 * 1월에 가져오는 "12월16~1월15일" 이 한 해 뒤로 밀린다. 종료가 시작보다 앞서면 다음 해로 본다.
 * 없는 날짜(2월 30일)가 들어 있으면 null.
 */
export function parsePeriod(raw: string, today: string): { startDate: string; endDate: string } | null {
  const s = raw.trim();
  if (!s) return null;
  const iso = s.match(/(\d{4}-\d{2}-\d{2})\s*~\s*(\d{4}-\d{2}-\d{2})/);
  if (iso) return isRealDate(iso[1]) && isRealDate(iso[2]) ? { startDate: iso[1], endDate: iso[2] } : null;
  const ko = s.match(/(\d{1,2})\s*월\s*(\d{1,2})\s*일?\s*~\s*(\d{1,2})\s*월\s*(\d{1,2})\s*일?/);
  if (!ko) return null;
  const [sm, sd, em, ed] = [Number(ko[1]), Number(ko[2]), Number(ko[3]), Number(ko[4])];
  const key = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const base = toDate(today);
  const thisYear = base.getFullYear();
  let best: { startDate: string; endDate: string; gap: number } | null = null;
  for (const y of [thisYear - 1, thisYear, thisYear + 1]) {
    const startDate = key(y, sm, sd);
    const endDate = em < sm || (em === sm && ed < sd) ? key(y + 1, em, ed) : key(y, em, ed);
    if (!isRealDate(startDate) || !isRealDate(endDate)) continue;
    const gap = Math.abs(toDate(startDate).getTime() - base.getTime());
    if (!best || gap < best.gap) best = { startDate, endDate, gap };
  }
  return best ? { startDate: best.startDate, endDate: best.endDate } : null;
}

/**
 * 전화번호를 하이픈 표기로. 휴대폰(010-1234-5678), 지역번호(031-123-4567, 02-123-4567) 를 알아본다.
 * 숫자 칸으로 저장돼 맨 앞 0 이 빠진 휴대폰 번호(1012345678)는 0 을 되살린다.
 * 전화번호로 볼 수 없으면 원문을 돌려준다 — 호출한 쪽이 형식 검사로 걸러낸다.
 */
export function normalizePhone(raw: string): string | null {
  let digits = raw.replace(/\D/g, "");
  if (!digits) return raw.trim() || null;
  if (digits.length === 10 && digits.startsWith("10")) digits = `0${digits}`;
  if (digits.startsWith("02") && (digits.length === 9 || digits.length === 10)) return `02-${digits.slice(2, digits.length - 4)}-${digits.slice(-4)}`;
  if (digits.startsWith("0") && digits.length === 11) return `${digits.slice(0, 3)}-${digits.slice(3, 7)}-${digits.slice(7)}`;
  if (digits.startsWith("0") && digits.length === 10) return `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}`;
  return raw.trim();
}

/** "2026-09-01" / "2026.9.1" / "2026. 9. 7." / "2026년 9월 1일" → "2026-09-01". 읽을 수 없거나 없는 날짜면 null */
export function normalizeDate(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  const m = s.match(/^(\d{4})\s*(?:[./-]|년)\s*(\d{1,2})\s*(?:[./-]|월)\s*(\d{1,2})\s*(?:일|\.)?$/);
  if (!m) return null;
  const key = `${m[1]}-${String(Number(m[2])).padStart(2, "0")}-${String(Number(m[3])).padStart(2, "0")}`;
  return isRealDate(key) ? key : null;
}

export function normalizeBool(raw: string): boolean {
  return /^(o|y|yes|true|1|예|○|◯|v)$/i.test(raw.trim());
}
