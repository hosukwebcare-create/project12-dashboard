import { describe, expect, it } from "vitest";
import { isRealDate, normalizeDate, normalizePhone, parsePeriod } from "@/lib/rules/import-parsers";

describe("기간 표기 읽기", () => {
  it("연도가 있는 표기와 올해 안의 기간", () => {
    expect(parsePeriod("2026-08-18 ~ 2026-09-17", "2026-09-07")).toEqual({ startDate: "2026-08-18", endDate: "2026-09-17" });
    expect(parsePeriod("7월16~8월17일[33일]", "2026-09-07")).toEqual({ startDate: "2026-07-16", endDate: "2026-08-17" });
    expect(parsePeriod("7월21일~8월17일 [28일]", "2026-07-25")).toEqual({ startDate: "2026-07-21", endDate: "2026-08-17" });
  });

  it("연도 없는 기간은 오늘에 가장 가까운 해로 읽는다 — 해가 바뀐 직후에 한 해 뒤로 밀리지 않는다", () => {
    // 1월에 가져오는 12월~1월 기간: 예전에는 2027-12-16 ~ 2028-01-15 가 됐다
    expect(parsePeriod("12월16~1월15일", "2027-01-05")).toEqual({ startDate: "2026-12-16", endDate: "2027-01-15" });
    expect(parsePeriod("11월20~12월19일", "2027-01-05")).toEqual({ startDate: "2026-11-20", endDate: "2026-12-19" });
    // 12월에 미리 적어 둔 다음 달 기간
    expect(parsePeriod("1월2~1월29일", "2026-12-20")).toEqual({ startDate: "2027-01-02", endDate: "2027-01-29" });
    // 연말을 걸치는 기간을 12월에 읽는다
    expect(parsePeriod("12월16~1월15일", "2026-12-20")).toEqual({ startDate: "2026-12-16", endDate: "2027-01-15" });
  });

  it("없는 날짜가 들어 있으면 다음 달로 넘기지 않고 읽지 못한 것으로 한다", () => {
    expect(parsePeriod("2월30~3월15일", "2026-03-01")).toBeNull();
    expect(parsePeriod("2026-02-30 ~ 2026-03-15", "2026-03-01")).toBeNull();
  });
});

describe("날짜 읽기", () => {
  it("여러 표기를 YYYY-MM-DD 로", () => {
    expect(normalizeDate("2026.9.1")).toBe("2026-09-01");
    expect(normalizeDate("2026년 9월 1일")).toBe("2026-09-01");
    expect(normalizeDate("2026. 9. 7.")).toBe("2026-09-07");
    expect(normalizeDate("2024-02-29")).toBe("2024-02-29");
  });

  it("없는 날짜는 받지 않는다 (DB 오류로 이어지던 값)", () => {
    expect(normalizeDate("2026.2.30")).toBeNull();
    expect(normalizeDate("2025-06-31")).toBeNull();
    expect(normalizeDate("2026-02-29")).toBeNull();
    expect(isRealDate("2026-02-30")).toBe(false);
    expect(isRealDate("2026-02-28")).toBe(true);
    expect(isRealDate("26-02-28")).toBe(false);
  });
});

describe("전화번호 읽기", () => {
  it("휴대폰과 일반전화를 하이픈 표기로", () => {
    expect(normalizePhone("01012345678")).toBe("010-1234-5678");
    expect(normalizePhone("010 1234 5678")).toBe("010-1234-5678");
    expect(normalizePhone("011-234-5678")).toBe("011-234-5678");
    expect(normalizePhone("0311234567")).toBe("031-123-4567");
    expect(normalizePhone("02-123-4567")).toBe("02-123-4567");
    expect(normalizePhone("0212345678")).toBe("02-1234-5678");
  });

  it("숫자 칸이라 맨 앞 0 이 빠진 휴대폰 번호를 되살린다", () => {
    expect(normalizePhone("1012345678")).toBe("010-1234-5678");
  });

  it("전화번호로 볼 수 없는 값은 원문을 그대로 돌려준다 (호출한 쪽이 걸러 메모로 옮긴다)", () => {
    expect(normalizePhone("없음")).toBe("없음");
    expect(normalizePhone("12345")).toBe("12345");
    expect(normalizePhone("")).toBeNull();
  });
});
