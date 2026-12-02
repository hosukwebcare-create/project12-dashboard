import { and, desc, eq, gte, lte, sql } from "drizzle-orm";
import { db as defaultDb, type Db } from "@/db/client";
import { checks, mealOrders, members, mockExamApplications, mockExamRounds, seatPayments } from "@/db/schema";
import { MANAGER_ROLES, type Ctx } from "@/lib/auth/ctx";
import { NotFoundError } from "@/lib/errors";
import { monthDates } from "@/lib/rules/meals";
import { addDays, toDateKey, weekStart } from "@/lib/rules/week";

export type MemberOverview = {
  /** 최근 4주(이번 주 포함), 오래된 주부터 */
  weeks: { weekStart: string; attended: number; attendanceDays: number; points: number }[];
  /** 4주 합산 출석률(%). 기록이 없으면 null */
  attendanceRate: number | null;
  points4w: number;
  mealsThisMonth: { count: number; amount: number };
  mockExams: { name: string; yearMonth: string; paid: boolean }[];
  /** 지점장·본사에게만 */
  payments: { periodStart: string; periodEnd: string; amount: number; status: string; paidAt: string | null }[] | null;
};

/**
 * 회원 한 명의 종합: 최근 4주 출석·벌점, 이번 달 식사, 모의고사, 결제 이력.
 * 학부모 상담 때 메뉴를 돌아다니지 않고 회원 화면 한 장에서 보려는 것이다. 결제는 볼 수 있는 역할에게만 준다.
 */
export async function memberOverview(ctx: Ctx, memberId: string, today: string, db: Db = defaultDb): Promise<MemberOverview> {
  const [m] = await db.select({ id: members.id }).from(members).where(and(eq(members.id, memberId), eq(members.branchId, ctx.branchId))).limit(1);
  if (!m) throw new NotFoundError("회원을 찾을 수 없습니다");
  const thisWeek = toDateKey(weekStart(today));
  const from = toDateKey(addDays(thisWeek, -21));
  const to = toDateKey(addDays(thisWeek, 6));
  const month = monthDates(today.slice(0, 7));
  const canSeeMoney = MANAGER_ROLES.includes(ctx.role);
  const [checkRows, [meal], exams, pays] = await Promise.all([
    db
      .select({ date: checks.date, itemKey: checks.itemKey, grade: checks.grade, points: checks.points })
      .from(checks)
      .where(and(eq(checks.branchId, ctx.branchId), eq(checks.memberId, memberId), gte(checks.date, from), lte(checks.date, to))),
    db
      .select({ n: sql<number>`count(*)::int`, amount: sql<number>`coalesce(sum(${mealOrders.priceSnapshot}), 0)::int` })
      .from(mealOrders)
      .where(and(eq(mealOrders.branchId, ctx.branchId), eq(mealOrders.memberId, memberId), eq(mealOrders.ordered, true), gte(mealOrders.date, month[0]), lte(mealOrders.date, month[month.length - 1]))),
    db
      .select({ name: mockExamRounds.name, yearMonth: mockExamRounds.yearMonth, paidAt: mockExamApplications.paidAt })
      .from(mockExamApplications)
      .innerJoin(mockExamRounds, eq(mockExamRounds.id, mockExamApplications.roundId))
      .where(and(eq(mockExamApplications.memberId, memberId), eq(mockExamApplications.applied, true), eq(mockExamRounds.branchId, ctx.branchId)))
      .orderBy(desc(mockExamRounds.yearMonth))
      .limit(3),
    canSeeMoney
      ? db
          .select({ periodStart: seatPayments.periodStart, periodEnd: seatPayments.periodEnd, amount: seatPayments.amount, status: seatPayments.status, paidAt: seatPayments.paidAt })
          .from(seatPayments)
          .where(and(eq(seatPayments.branchId, ctx.branchId), eq(seatPayments.memberId, memberId)))
          .orderBy(desc(seatPayments.periodStart))
          .limit(4)
      : Promise.resolve(null),
  ]);
  const weeks = Array.from({ length: 4 }, (_, k) => {
    const ws = toDateKey(addDays(from, k * 7));
    const we = toDateKey(addDays(ws, 6));
    const rows = checkRows.filter((c) => c.date >= ws && c.date <= we);
    const att = rows.filter((c) => c.itemKey === "attendance");
    return { weekStart: ws, attended: att.filter((c) => c.grade === "a").length, attendanceDays: att.length, points: rows.filter((c) => c.grade === "p").reduce((a, c) => a + c.points, 0) };
  });
  const days = weeks.reduce((a, w) => a + w.attendanceDays, 0);
  return {
    weeks,
    attendanceRate: days > 0 ? Math.round((weeks.reduce((a, w) => a + w.attended, 0) / days) * 100) : null,
    points4w: weeks.reduce((a, w) => a + w.points, 0),
    mealsThisMonth: { count: Number(meal?.n ?? 0), amount: Number(meal?.amount ?? 0) },
    mockExams: exams.map((e) => ({ name: e.name, yearMonth: e.yearMonth, paid: Boolean(e.paidAt) })),
    payments: pays,
  };
}
