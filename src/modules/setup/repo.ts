import { eq, sql } from "drizzle-orm";
import { db as defaultDb, type Db } from "@/db/client";
import { boardItems, branches, mealSettings, memberships, penaltyRules, seats, users } from "@/db/schema";
import { hashPassword, validatePassword } from "@/lib/auth/password";
import { ValidationError } from "@/lib/errors";
import { authenticate, LOCK_MINUTES } from "@/modules/auth/login";

/** 사용자가 한 명도 없으면 처음 설정이 필요한 상태 */
export async function needsSetup(db: Db = defaultDb): Promise<boolean> {
  const [u] = await db.select({ id: users.id }).from(users).limit(1);
  return !u;
}

/**
 * fresh: 사용자가 없다(처음 설정). no_branch: 사용자는 있는데 지점이 하나도 없다 —
 * 지점이 없으면 본사 관리자도 로그인할 수 없으므로(모든 화면이 지점 문맥에서 돈다) 첫 지점부터 만들어야 한다.
 */
export type SetupState = "fresh" | "no_branch" | "ready";
export async function setupState(db: Db = defaultDb): Promise<SetupState> {
  if (await needsSetup(db)) return "fresh";
  const [b] = await db.select({ id: branches.id }).from(branches).limit(1);
  return b ? "ready" : "no_branch";
}

export async function needsFirstBranch(db: Db = defaultDb): Promise<boolean> {
  return (await setupState(db)) === "no_branch";
}

/** 본사 기본 벌점 규칙·현황판 항목이 비어 있으면 넣는다 (있으면 손대지 않음) */
export async function ensureDefaults(db: Db = defaultDb): Promise<{ rules: boolean; items: boolean }> {
  const out = { rules: false, items: false };
  const [rule] = await db.select({ id: penaltyRules.id }).from(penaltyRules).limit(1);
  if (!rule) {
    await db.insert(penaltyRules).values([
      { name: "이동금지 위반", points: 5, sort: 1 },
      { name: "휴대폰 전원 미차단", points: 2, sort: 2 },
      { name: "무단 미등원", points: 8, sort: 3 },
      { name: "졸음", points: 3, sort: 4 },
      { name: "연속 졸음", points: 6, sort: 5 },
      { name: "지각", points: 4, sort: 6 },
    ]);
    out.rules = true;
  }
  const [item] = await db.select({ id: boardItems.id }).from(boardItems).limit(1);
  if (!item) {
    await db.insert(boardItems).values([
      { key: "attendance", label: "출석", kind: "daily", sort: 1 },
      { key: "planner", label: "플래너", kind: "daily", sort: 2 },
      { key: "round", label: "라운딩", kind: "round", sort: 3 },
      { key: "vocab", label: "영단어", kind: "daily", sort: 4 },
      { key: "checkout", label: "점검완료", kind: "daily", sort: 5 },
    ]);
    out.items = true;
  }
  return out;
}

export type BranchSetup = { code: string; name: string; seatCount: number; roundsPerDay: number; managerLoginId?: string; managerName?: string; managerPassword?: string };

export type SetupInput = {
  hqLoginId: string;
  hqName: string;
  hqPassword: string;
  branch?: BranchSetup | null;
};

const LOGIN_RE = /^[a-zA-Z0-9_.-]{2,30}$/;
const CODE_RE = /^[A-Z0-9_-]{2,10}$/;

/** 지점 입력을 검증하고 대문자로 맞춘 코드를 돌려준다 */
function validateBranch(b: BranchSetup, hqLoginId: string): string {
  const code = b.code.trim().toUpperCase();
  if (!CODE_RE.test(code)) throw new ValidationError("지점 코드는 영문 대문자·숫자 2~10자");
  if (!b.name.trim()) throw new ValidationError("지점 이름을 입력하세요");
  if (!Number.isInteger(b.seatCount) || b.seatCount < 0 || b.seatCount > 500) throw new ValidationError("좌석 수는 0~500");
  if (!Number.isInteger(b.roundsPerDay) || b.roundsPerDay < 1 || b.roundsPerDay > 24) throw new ValidationError("하루 회차는 1~24");
  if (b.managerLoginId) {
    if (!LOGIN_RE.test(b.managerLoginId.trim())) throw new ValidationError("지점장 아이디는 영문·숫자 2~30자");
    if (b.managerLoginId.trim() === hqLoginId) throw new ValidationError("지점장 아이디는 본사 아이디와 달라야 합니다");
    const mErr = validatePassword(b.managerPassword ?? "");
    if (mErr) throw new ValidationError(`지점장 비밀번호: ${mErr}`);
  }
  return code;
}

/** 지점·좌석·식사 설정·(선택) 지점장을 만든다. 트랜잭션 안에서 부른다 */
async function insertBranch(tx: Db, b: BranchSetup, code: string, mgrHash: string | null): Promise<string> {
  const [existing] = await tx.select({ id: branches.id }).from(branches).where(eq(branches.code, code)).limit(1);
  if (existing) throw new ValidationError(`지점 코드 ${code} 는 이미 있습니다`);
  const [br] = await tx
    .insert(branches)
    .values({ code, name: b.name.trim(), settings: { roundsPerDay: b.roundsPerDay, maskNames: false } })
    .returning({ id: branches.id });
  if (b.seatCount > 0) await tx.insert(seats).values(Array.from({ length: b.seatCount }, (_, i) => ({ branchId: br.id, seatNo: i + 1, zone: "A", sort: i + 1 })));
  await tx.insert(mealSettings).values({ branchId: br.id });
  if (b.managerLoginId && mgrHash) {
    const loginId = b.managerLoginId.trim();
    const [taken] = await tx.select({ id: users.id }).from(users).where(eq(users.loginId, loginId)).limit(1);
    if (taken) throw new ValidationError("지점장 아이디가 이미 사용 중입니다");
    const [m] = await tx.insert(users).values({ loginId, name: (b.managerName ?? "").trim() || "지점장", passwordHash: mgrHash }).returning({ id: users.id });
    await tx.insert(memberships).values({ userId: m.id, branchId: br.id, role: "branch_manager" });
  }
  return br.id;
}

/**
 * 처음 설정: 본사 관리자 + 기본 규칙 + (선택) 첫 지점과 지점장. 사용자가 이미 있으면 거부한다.
 * 운영 DB 에 시드 대신 쓰는 진입점이며, 웹 화면(/setup)과 scripts/bootstrap.ts 가 함께 쓴다.
 * 웹 화면은 첫 지점을 반드시 받는다 — 지점이 없으면 로그인할 수 없다. 지점 없이 만든 경우는 createFirstBranch 로 잇는다.
 */
export async function runSetup(input: SetupInput, db: Db = defaultDb): Promise<{ hqUserId: string; branchId: string | null }> {
  if (!(await needsSetup(db))) throw new ValidationError("이미 설정이 끝났습니다. 로그인 화면으로 이동하세요");
  const hqLoginId = input.hqLoginId.trim();
  if (!LOGIN_RE.test(hqLoginId)) throw new ValidationError("본사 아이디는 영문·숫자 2~30자");
  if (!input.hqName.trim()) throw new ValidationError("본사 담당자 이름을 입력하세요");
  const pwErr = validatePassword(input.hqPassword);
  if (pwErr) throw new ValidationError(`본사 비밀번호: ${pwErr}`);
  const b = input.branch;
  const code = b ? validateBranch(b, hqLoginId) : "";

  const hqHash = await hashPassword(input.hqPassword);
  const mgrHash = b?.managerLoginId ? await hashPassword(b.managerPassword ?? "") : null;
  return db.transaction(async (tx) => {
    // 처음 설정 화면이 열려 있는 동안 두 요청이 동시에 오면 본사 계정이 둘 생길 수 있다. 잠금을 잡고 다시 확인한다
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('byeolha.setup'))`);
    if (!(await needsSetup(tx))) throw new ValidationError("이미 설정이 끝났습니다. 로그인 화면으로 이동하세요");
    const [hq] = await tx.insert(users).values({ loginId: hqLoginId, name: input.hqName.trim(), passwordHash: hqHash, isHqAdmin: true }).returning({ id: users.id });
    await ensureDefaults(tx);
    const branchId = b ? await insertBranch(tx, b, code, mgrHash) : null;
    return { hqUserId: hq.id, branchId };
  });
}

/** 첫 지점 만들기에서 본사 계정 확인이 실패했을 때. 화면 쪽이 로그인 실패와 같게 다룬다(IP 제한·보안 기록) */
export class SetupAuthError extends ValidationError {
  constructor(message: string, readonly userId?: string) {
    super(message);
  }
}

/**
 * 사용자는 있는데 지점이 하나도 없을 때만 쓰는 복구 경로. 로그인할 지점이 없으므로 세션 대신
 * 본사 관리자의 아이디·비밀번호를 직접 확인한다(실패는 로그인 실패처럼 계정 잠금에 반영된다).
 */
export async function createFirstBranch(input: { hqLoginId: string; hqPassword: string; branch: BranchSetup }, db: Db = defaultDb, now: Date = new Date()): Promise<string> {
  const state = await setupState(db);
  if (state === "fresh") throw new ValidationError("처음 설정을 먼저 끝내세요");
  if (state === "ready") throw new ValidationError("이미 지점이 있습니다. 로그인 화면으로 이동하세요");
  const hqLoginId = input.hqLoginId.trim();
  const code = validateBranch(input.branch, hqLoginId);

  const auth = await authenticate(hqLoginId, input.hqPassword, now, db);
  if (!auth.ok) {
    throw new SetupAuthError(auth.reason === "locked" ? `로그인 시도가 너무 많아 잠겼습니다. ${LOCK_MINUTES}분 후 다시 시도하세요` : "아이디 또는 비밀번호가 올바르지 않습니다", auth.userId);
  }
  const [u] = await db.select({ isHqAdmin: users.isHqAdmin }).from(users).where(eq(users.id, auth.userId)).limit(1);
  if (!u?.isHqAdmin) throw new ValidationError("본사 관리자 계정으로만 첫 지점을 만들 수 있습니다");

  const mgrHash = input.branch.managerLoginId ? await hashPassword(input.branch.managerPassword ?? "") : null;
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('byeolha.setup'))`);
    if ((await setupState(tx)) !== "no_branch") throw new ValidationError("이미 지점이 있습니다. 로그인 화면으로 이동하세요");
    await ensureDefaults(tx);
    return insertBranch(tx, input.branch, code, mgrHash);
  });
}
