import { z } from "zod";
import { isRealDate, normalizePhone, PHONE_RE } from "@/lib/rules/import-parsers";

const emptyToNull = (v: unknown) => (typeof v === "string" && v.trim() === "" ? null : v);
// 오류 문구에 어느 칸인지 넣는다. 이름 없는 "Too big: expected string…" 은 스무 칸짜리 폼에서 쓸모가 없다
const topic = (label: string) => `${label}${(label.charCodeAt(label.length - 1) - 0xac00) % 28 === 0 ? "는" : "은"}`;
const optText = (label: string, max = 200) => z.preprocess(emptyToNull, z.string().trim().max(max, `${topic(label)} ${max}자 이내로 입력하세요`).nullable()).optional();
const optDate = (label: string) =>
  z
    .preprocess(
      emptyToNull,
      z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/, `${label} 형식은 YYYY-MM-DD 입니다`)
        .refine(isRealDate, `${label}이 없는 날짜입니다`)
        .nullable(),
    )
    .optional();
/** 띄어쓰기·하이픈 유무와 상관없이 받아 한 가지 표기(010-1234-5678)로 맞춘다. 표기가 섞이면 이관 때 같은 사람을 못 찾는다 */
const phone = (label: string) =>
  z
    .preprocess((v) => (typeof v === "string" ? (v.trim() === "" ? null : normalizePhone(v)) : v), z.string().regex(PHONE_RE, `${label} 형식이 올바르지 않습니다 (예: 010-1234-5678)`).nullable())
    .optional();
export const MEMBER_STATUSES = ["prospect", "enrolled", "paused", "withdrawn"] as const;
export const STATUS_LABEL: Record<(typeof MEMBER_STATUSES)[number], string> = {
  prospect: "상담",
  enrolled: "등록",
  paused: "휴원",
  withdrawn: "퇴원",
};
export const TRACKS = ["문과", "이과", "예체능"] as const;
export const STUDENT_TYPES = ["재학생", "N수생", "검정고시", "기타"] as const;

export const memberInputSchema = z.object({
  name: z.string().trim().min(1, "이름을 입력하세요").max(30, "이름은 30자 이내"),
  phone: phone("회원 연락처"),
  birthDate: optDate("생년월일"),
  gender: optText("성별", 4),
  memberKind: z.enum(["student", "adult"]).default("student"),
  studentType: optText("구분", 20),
  school: optText("학교", 50),
  grade: optText("학년", 10),
  track: optText("계열", 10),
  target: optText("목표", 100),
  address: optText("주소", 200),
  status: z.enum(MEMBER_STATUSES).default("prospect"),
  focusCare: z.coerce.boolean().default(false),
  seatId: z.preprocess(emptyToNull, z.string().uuid().nullable()).optional(),
  firstRegisteredAt: optDate("최초 등록일"),
  firstCounseledAt: optDate("최초 상담일"),
  /** 동의·거부·미확인 세 값. 빈 문자열은 미확인(null) 이다 */
  marketingOptIn: z.preprocess((v) => (v === "" || v === undefined || v === null ? null : v === "true" || v === true), z.boolean().nullable()).optional(),
  memo: optText("메모", 2000),
  fieldNote: optText("현장 메모", 100),
  guardian: z
    .object({ name: optText("보호자 이름", 30), relation: optText("보호자 관계", 10), phone: phone("보호자 연락처") })
    .nullable()
    .optional(),
  custom: z.record(z.string(), z.unknown()).optional(),
  enrollment: z
    .object({
      startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "등록 시작일을 입력하세요").refine(isRealDate, "등록 시작일이 없는 날짜입니다"),
      endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "등록 종료일을 입력하세요").refine(isRealDate, "등록 종료일이 없는 날짜입니다"),
      planType: z.enum(["regular", "short"]).default("regular"),
      note: optText("등록 메모", 100),
    })
    .nullable()
    .optional()
    .refine((e) => !e || e.startDate <= e.endDate, { message: "종료일은 시작일 이후여야 합니다" }),
});

export type MemberInput = z.input<typeof memberInputSchema>;
export type MemberInputParsed = z.output<typeof memberInputSchema>;

/** FormData → 중첩 객체 (guardian.name, enrollment.startDate 같은 점 표기 지원) */
export function formToMemberInput(fd: FormData): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const keys = Array.from(new Set(Array.from(fd.keys())));
  for (const key of keys) {
    const all = fd.getAll(key).filter((v): v is string => typeof v === "string");
    if (all.length === 0) continue;
    const value: string | string[] = all.length > 1 ? all : all[0];
    const parts = key.split(".");
    let cur = out;
    for (let i = 0; i < parts.length - 1; i++) {
      cur[parts[i]] ??= {};
      cur = cur[parts[i]] as Record<string, unknown>;
    }
    cur[parts[parts.length - 1]] = value;
  }
  // 체크박스는 체크했을 때만 전송된다
  out.focusCare = fd.get("focusCare") === "on" || fd.get("focusCare") === "true";
  const e = out.enrollment as Record<string, unknown> | undefined;
  if (e && !e.startDate && !e.endDate) out.enrollment = null;
  return out;
}
