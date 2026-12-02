import { withRls, type RlsScope } from "@/db/client";
import { toMessage } from "./action-utils";
import { tryGetCtx, type Ctx } from "./auth/ctx";
import { pgError } from "./db-errors";
import { ForbiddenError, NotFoundError, ValidationError } from "./errors";

export function scopeOf(ctx: Pick<Ctx, "branchId" | "userId" | "isHqAdmin"> | null): RlsScope | null {
  return ctx ? { branchId: ctx.branchId, userId: ctx.userId, isHq: ctx.isHqAdmin } : null;
}

/**
 * 로그인 세션이 있으면 그 지점 컨텍스트의 RLS 트랜잭션 안에서 fn 을 실행한다.
 * 페이지(guarded), 서버 액션, 로그인 API 라우트가 이 래퍼를 지난다.
 */
export async function withRequestRls<T>(fn: () => Promise<T>): Promise<T> {
  const ctx = await tryGetCtx();
  return withRls(scopeOf(ctx), fn);
}

/**
 * 서버 액션의 결과를 마무리한다. run 은 요청 트랜잭션까지 포함한 실행이다.
 *
 * 액션은 트랜잭션 안에서 오류를 잡아 { error } 를 돌려주지만, DB 가 거부한 쿼리가 하나라도 있으면
 * 그 트랜잭션은 통째로 되돌려지고 postgres.js 가 콜백이 끝난 뒤 원래 DB 오류를 다시 던진다.
 * 그대로 두면 사용자는 안내 문구 대신 오류 화면을 본다. 저장된 것이 없으므로 액션이 무엇을 돌려줬든
 * (오류를 삼키고 ok 를 돌려줬더라도) 실패로 알린다. DB 오류가 아닌 예외는 건드리지 않는다.
 */
export async function settleAction<T>(run: () => Promise<T>): Promise<T | { error: string }> {
  try {
    return await run();
  } catch (e) {
    if (!pgError(e)) throw e;
    return { error: toMessage(e) };
  }
}

/** 서버 액션용 withRequestRls. 결과에 error 를 실을 수 있는 액션은 이것을 쓴다 */
export function withActionRls<T>(fn: () => Promise<T>): Promise<T | { error: string }> {
  return settleAction(() => withRequestRls(fn));
}

/**
 * 결과를 보여 줄 자리가 없는 버튼형 액션(읽음 처리, 했어요, 다시 보내기)용.
 * 방금 지워진 글에 '했어요'를 누르는 것처럼 사용자가 고칠 수 없는 실패는 오류 화면으로 보내지 않는다 —
 * onSettled 에서 화면을 새로 그리면 지금 상태가 보인다. 프로그램 오류와 로그인 이동은 그대로 던진다.
 */
export async function withQuietActionRls(fn: () => Promise<void>, onSettled: () => void): Promise<void> {
  try {
    await withRequestRls(fn);
  } catch (e) {
    const expected = e instanceof ValidationError || e instanceof ForbiddenError || e instanceof NotFoundError || pgError(e) !== null;
    if (!expected) throw e;
    console.warn(`[action] 조용히 넘긴 실패: ${toMessage(e)}`);
  }
  onSettled();
}
