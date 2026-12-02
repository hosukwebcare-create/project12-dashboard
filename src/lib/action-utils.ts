import { dbErrorMessage, pgError } from "./db-errors";
import { ForbiddenError, NotFoundError, ValidationError } from "./errors";

export type ActionState = { error?: string; ok?: boolean };

/** 사용자에게 보여줄 수 있는 오류 메시지만 노출한다 */
export function toMessage(e: unknown): string {
  if (e instanceof ValidationError || e instanceof ForbiddenError || e instanceof NotFoundError) return e.message;
  if (e instanceof Error && /이미 사용 중|모두 진행/.test(e.message)) return e.message;
  // DB 가 거부한 입력(중복·없는 날짜·잘못된 id)은 무엇이 틀렸는지 알려 준다. 원문은 서버 로그에만 남긴다
  const pg = pgError(e);
  if (pg) {
    console.error(`[db] ${pg.code} ${pg.constraint_name ?? ""} ${pg.message}`);
    return dbErrorMessage(e) ?? "처리 중 문제가 발생했습니다";
  }
  console.error(e);
  return "처리 중 문제가 발생했습니다";
}
