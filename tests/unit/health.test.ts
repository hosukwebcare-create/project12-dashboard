import { describe, expect, it } from "vitest";
import { healthProblems } from "@/lib/health";

describe("상태 점검 판정", () => {
  it("세션 키와 스키마가 정상이면 문제 없음", () => {
    expect(healthProblems({ sessionSecretOk: true, schema: "17/17" })).toEqual([]);
  });

  it("세션 키가 없으면 아무도 로그인할 수 없으므로 배포를 통과시키지 않는다", () => {
    expect(healthProblems({ sessionSecretOk: false, schema: "17/17" })).toEqual(["session_secret"]);
  });

  it("마이그레이션이 코드보다 뒤처져 있으면 문제로 본다", () => {
    expect(healthProblems({ sessionSecretOk: true, schema: "15/17" })).toEqual(["schema"]);
    expect(healthProblems({ sessionSecretOk: true, schema: "0/17" })).toEqual(["schema"]);
  });

  it("스키마를 못 읽었거나(권한 없음) DB 가 코드보다 앞서 있으면(롤백 배포) 막지 않는다", () => {
    expect(healthProblems({ sessionSecretOk: true, schema: null })).toEqual([]);
    expect(healthProblems({ sessionSecretOk: true, schema: "18/17" })).toEqual([]);
  });
});
