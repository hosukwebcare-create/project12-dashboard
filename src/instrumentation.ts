/**
 * 서버가 켜질 때 한 번 실행된다 (Next.js instrumentation). Node 런타임에서만 자동 마이그레이션과 배치 스케줄러를 켠다.
 * 실제 구현은 instrumentation-node.ts 에 있고, 엣지 번들에 node 모듈이 섞이지 않도록 동적으로 불러온다.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { sessionSecretOk } = await import("./lib/auth/session");
  if (!sessionSecretOk()) console.error("[startup] SESSION_SECRET 이 없거나 32자 미만입니다 — 이 상태로는 아무도 로그인할 수 없고 /api/health 가 503 을 돌려줍니다");
  const { autoMigrate } = await import("./instrumentation-node");
  await autoMigrate();
  const { warnIfDbRoleUnsafe } = await import("./lib/db-role");
  await warnIfDbRoleUnsafe();
  const { startScheduler } = await import("./lib/scheduler");
  startScheduler();
}

/**
 * 서버가 잡은 오류를 남긴다(화면 렌더링·서버 액션·API). 사용자가 오류 화면을 봤다는 사실을
 * 본사가 설정 › 오류 기록에서 확인할 수 있다 — 예전에는 사용자가 말해 주기 전에는 알 길이 없었다.
 */
export async function onRequestError(err: unknown, request: { path: string; method: string }, context: { routeType?: string }): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { recordError } = await import("./modules/errors/repo");
  await recordError({ source: context.routeType ?? "render", method: request.method, path: request.path, error: err });
}

