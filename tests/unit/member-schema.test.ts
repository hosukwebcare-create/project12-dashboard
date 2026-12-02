import { describe, expect, it } from "vitest";
import { memberInputSchema } from "@/modules/members/schema";

const base = { name: "홍길동", status: "prospect", memberKind: "student", focusCare: false } as const;
const messages = (input: unknown) => {
  const r = memberInputSchema.safeParse(input);
  return r.success ? [] : r.error.issues.map((i) => i.message);
};

describe("회원 입력 검증", () => {
  it("연락처는 띄어쓰기·하이픈 유무와 상관없이 받고 한 가지 표기로 맞춘다. 보호자는 일반전화도 된다", () => {
    const r = memberInputSchema.parse({ ...base, phone: "010 1234 5678", guardian: { name: "보호자", phone: "031-123-4567" } });
    expect(r.phone).toBe("010-1234-5678");
    expect(r.guardian?.phone).toBe("031-123-4567");
    expect(memberInputSchema.parse({ ...base, phone: "01012345678" }).phone).toBe("010-1234-5678");
  });

  it("틀린 연락처는 누구의 연락처인지 알려 준다", () => {
    expect(messages({ ...base, phone: "010-12-34" })).toEqual(["회원 연락처 형식이 올바르지 않습니다 (예: 010-1234-5678)"]);
    expect(messages({ ...base, guardian: { phone: "모름" } })).toEqual(["보호자 연락처 형식이 올바르지 않습니다 (예: 010-1234-5678)"]);
  });

  it("글자 수를 넘으면 어느 칸인지 한국어로 알려 준다", () => {
    expect(messages({ ...base, grade: "고등학교 3학년 재학중" })).toEqual(["학년은 10자 이내로 입력하세요"]);
  });

  it("없는 날짜는 저장 전에 걸러진다", () => {
    expect(messages({ ...base, birthDate: "2026-02-30" })).toEqual(["생년월일이 없는 날짜입니다"]);
    expect(messages({ ...base, enrollment: { startDate: "2026-02-01", endDate: "2026-02-31" } })).toEqual(["등록 종료일이 없는 날짜입니다"]);
  });
});
