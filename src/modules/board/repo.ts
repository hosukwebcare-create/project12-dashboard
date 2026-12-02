import { createHash, randomBytes } from "node:crypto";
import { and, asc, eq, inArray, isNotNull } from "drizzle-orm";
import { db as defaultDb, type Db } from "@/db/client";
import { branches, checks, members, seats, type Grade } from "@/db/schema";
import { MANAGER_ROLES, requireRole, type Ctx } from "@/lib/auth/ctx";
import { NotFoundError } from "@/lib/errors";
import { maskName } from "@/lib/rules/masking";
import { sumPoints } from "@/lib/rules/penalty";
import { ATTENDANCE_KEY, ROUND_KEY } from "@/lib/rules/rounding";
import { toDateKey, todayKey, weekDays, weekStart } from "@/lib/rules/week";
import { penaltyRulesFor } from "@/modules/rounding/repo";
import { boardItemsFor } from "@/modules/settings/repo";

export type BoardData = {
  branchName: string;
  weekStart: string;
  /** 서버(매장 시간)의 오늘. 모니터 기기의 시계가 틀려도 오늘 칸이 보이게 화면은 이 값으로 가린다 */
  today: string;
  days: string[];
  rules: { name: string; points: number }[];
  items: { key: string; label: string; kind: "daily" | "round" }[];
  roundsPerDay: number;
  /** weeklyAttendance: 이번 주 출석이 a 인 날 수. 시트 맨 아래 '출석 합계' 줄(=countif(그날 출석,"a") 을 날마다 더한 것)과 같다 */
  seats: { seatNo: number; name: string; weeklyPoints: number; weeklyAttendance: number }[];
  /** `${seatNo}|${date}|${itemKey}|${roundNo}` */
  cells: Record<string, { grade: Grade; points: number }>;
  generatedAt: string;
};

function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export async function issueBoardToken(ctx: Ctx, db: Db = defaultDb): Promise<string> {
  requireRole(ctx, ...MANAGER_ROLES);
  const token = randomBytes(16).toString("hex");
  await db.update(branches).set({ boardTokenHash: hashToken(token) }).where(eq(branches.id, ctx.branchId));
  return token;
}

export async function verifyBoardToken(branchId: string, token: string | null | undefined, db: Db = defaultDb): Promise<boolean> {
  if (!token) return false;
  const [b] = await db.select({ hash: branches.boardTokenHash }).from(branches).where(and(eq(branches.id, branchId), eq(branches.active, true))).limit(1);
  return Boolean(b?.hash) && b!.hash === hashToken(token);
}

export async function boardData(branchId: string, weekStartInput: string, db: Db = defaultDb): Promise<BoardData> {
  const [branch] = await db.select().from(branches).where(and(eq(branches.id, branchId), eq(branches.active, true))).limit(1);
  if (!branch) throw new NotFoundError("지점을 찾을 수 없습니다");
  const ws = toDateKey(weekStart(weekStartInput));
  const days = weekDays(ws).map(toDateKey);
  const scope = { branchId };
  const [items, rules, memberRows] = await Promise.all([
    boardItemsFor(scope, db),
    penaltyRulesFor(scope, db),
    db
      .select({ id: members.id, name: members.name, seatNo: seats.seatNo })
      .from(members)
      .innerJoin(seats, eq(seats.id, members.seatId))
      .where(and(eq(members.branchId, branchId), eq(members.status, "enrolled"), isNotNull(members.seatId)))
      .orderBy(asc(seats.sort), asc(seats.seatNo)),
  ]);
  const seatByMember = new Map(memberRows.map((m) => [m.id, m.seatNo]));
  const checkRows = memberRows.length
    ? await db
        .select({ memberId: checks.memberId, date: checks.date, itemKey: checks.itemKey, roundNo: checks.roundNo, grade: checks.grade, points: checks.points })
        .from(checks)
        .where(and(eq(checks.branchId, branchId), inArray(checks.date, days), inArray(checks.memberId, memberRows.map((m) => m.id))))
    : [];
  const cells: BoardData["cells"] = {};
  const pointsByMember = new Map<string, { grade: Grade; points: number }[]>();
  const attendedByMember = new Map<string, number>();
  for (const c of checkRows) {
    const seatNo = seatByMember.get(c.memberId);
    if (seatNo === undefined) continue;
    cells[`${seatNo}|${c.date}|${c.itemKey}|${c.roundNo}`] = { grade: c.grade, points: c.points };
    pointsByMember.set(c.memberId, [...(pointsByMember.get(c.memberId) ?? []), { grade: c.grade, points: c.points }]);
    if (c.itemKey === ATTENDANCE_KEY && c.roundNo === 0 && c.grade === "a") attendedByMember.set(c.memberId, (attendedByMember.get(c.memberId) ?? 0) + 1);
  }
  // 하루 표처럼, 이번 주에 하루 회차 수보다 많은 회차가 기록돼 있으면(시트에서 옮긴 R12 등) 그 줄까지 보여 준다
  const maxRound = checkRows.reduce((m, c) => (c.itemKey === ROUND_KEY ? Math.max(m, c.roundNo) : m), 0);
  return {
    branchName: branch.name,
    weekStart: ws,
    today: todayKey(),
    days,
    rules: rules.map((r) => ({ name: r.name, points: r.points })),
    items: items.map((i) => ({ key: i.key, label: i.label, kind: i.kind })),
    roundsPerDay: Math.max(branch.settings.roundsPerDay, maxRound),
    seats: memberRows.map((m) => ({
      seatNo: m.seatNo,
      name: branch.settings.maskNames ? maskName(m.name) : m.name,
      weeklyPoints: sumPoints(pointsByMember.get(m.id) ?? []),
      weeklyAttendance: attendedByMember.get(m.id) ?? 0,
    })),
    cells,
    generatedAt: new Date().toISOString(),
  };
}
