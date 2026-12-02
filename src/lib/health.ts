/**
 * 상태 점검이 "떠 있지만 쓸 수 없는" 배포를 걸러내는 기준.
 * DB 연결만 보면, 세션 키 없이 올라가 아무도 로그인할 수 없는 서버나 마이그레이션이 실패해
 * 화면마다 오류가 나는 서버도 정상으로 통과한다. 그런 배포는 헬스체크에서 떨어뜨려 이전 버전이 계속 돌게 한다.
 */
export type HealthProblem = "session_secret" | "schema";

export function healthProblems(input: { sessionSecretOk: boolean; schema: string | null }): HealthProblem[] {
  const out: HealthProblem[] = [];
  if (!input.sessionSecretOk) out.push("session_secret");
  const m = input.schema?.match(/^(\d+)\/(\d+)$/);
  if (m && Number(m[1]) < Number(m[2])) out.push("schema");
  return out;
}
