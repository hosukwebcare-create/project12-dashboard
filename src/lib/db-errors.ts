/**
 * DB(Postgres)가 거부한 입력을 사용자에게 보여 줄 말로 바꾼다.
 * 검증에서 못 걸러 DB 제약까지 간 입력(중복, 없는 날짜, 잘못된 id 등)은 대부분 사용자가 고칠 수 있는 것이라
 * "처리 중 문제가 발생했습니다" 대신 무엇이 문제인지 알려 준다. 쿼리 원문·값은 내보내지 않는다.
 */

type PgLike = { code: string; constraint_name?: string; detail?: string; message: string };

/** drizzle 은 오류를 한 겹 감싸므로(cause) 안쪽까지 들여다본다 */
export function pgError(e: unknown): PgLike | null {
  let cur: unknown = e;
  for (let depth = 0; depth < 4 && cur && typeof cur === "object"; depth++) {
    const x = cur as { name?: unknown; code?: unknown; cause?: unknown };
    if (x.name === "PostgresError" && typeof x.code === "string" && /^[0-9A-Z]{5}$/.test(x.code)) return cur as PgLike;
    cur = x.cause;
  }
  return null;
}

/** 어떤 값이 겹쳤는지 알려 줄 수 있는 유일 제약 */
const UNIQUE_MESSAGES: Record<string, string> = {
  members_seat_enrolled_uq: "그 좌석은 이미 다른 회원이 쓰고 있습니다",
  seats_branch_seat_no_uq: "같은 번호의 좌석이 이미 있습니다",
  fee_plans_branch_name_uq: "같은 이름의 요금 등급이 이미 있습니다",
  users_login_id_unique: "이미 사용 중인 아이디입니다",
  branches_code_unique: "이미 사용 중인 지점 코드입니다",
  shift_slots_uq: "같은 키의 타임이 이미 있습니다",
  mock_exam_rounds_uq: "같은 달에 같은 이름의 모의고사가 이미 있습니다",
  mock_exam_applications_uq: "이미 신청한 회원입니다",
  rounding_sessions_uq: "그 회차는 이미 시작됐습니다. 화면을 새로 고쳐 확인하세요",
};

export function dbErrorMessage(e: unknown): string | null {
  const pg = pgError(e);
  if (!pg) return null;
  switch (pg.code) {
    case "23505":
      return UNIQUE_MESSAGES[pg.constraint_name ?? ""] ?? "이미 같은 값이 등록돼 있습니다. 화면을 새로 고쳐 확인한 뒤 다시 시도하세요";
    case "23503":
      return /still referenced/.test(pg.message + (pg.detail ?? ""))
        ? "다른 기록에서 쓰고 있어 지우거나 바꿀 수 없습니다"
        : "연결된 항목을 찾을 수 없습니다. 이미 지워졌을 수 있으니 화면을 새로 고친 뒤 다시 시도하세요";
    case "23502":
      return "필수 항목이 비어 있습니다";
    case "23514":
      return "허용되지 않는 값입니다";
    case "22007":
    case "22008":
      return "날짜가 올바르지 않습니다. 없는 날짜(예: 2월 30일)가 아닌지 확인하세요";
    case "22003":
      return "숫자가 너무 큽니다";
    case "22001":
      return "글자 수가 너무 깁니다";
    case "22P02":
      return "입력 형식이 올바르지 않습니다. 화면을 새로 고친 뒤 다시 시도하세요";
    case "40001":
    case "40P01":
      return "다른 사람의 저장과 겹쳤습니다. 잠시 뒤 다시 시도하세요";
    case "57014":
      return "처리 시간이 너무 길어 중단됐습니다. 잠시 뒤 다시 시도하세요";
    default:
      return "저장하지 못했습니다. 잠시 뒤 다시 시도하고, 계속되면 관리자에게 알려 주세요";
  }
}
