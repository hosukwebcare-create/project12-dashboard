import { and, count, eq, gte, isNotNull, lte, sql } from "drizzle-orm";
import { db as defaultDb, type Db } from "@/db/client";
import { checks, mealOrders, mealSettlements, memberEnrollments, members, seatPayments, seats, workLogs } from "@/db/schema";
import { MANAGER_ROLES, requireRole, type Ctx } from "@/lib/auth/ctx";
import { ValidationError } from "@/lib/errors";
import { monthDates } from "@/lib/rules/meals";
import { paymentSummary, type PaymentSummary } from "@/modules/payments/repo";

export type MonthStat = {
  yearMonth: string;
  newMembers: number;
  renewals: number;
  withdrawn: number;
  receivedSeat: number;
  receivedMeal: number;
  /** 출석 a 인 날 ÷ 출석이 적힌 날 (%). 기록이 없으면 null */
  attendanceRate: number | null;
  penaltyPoints: number;
  meals: number;
  workHoursX100: number;
};

export type MonthlyReport = {
  branchName: string;
  months: MonthStat[];
  now: { enrolled: number; paused: number; seats: number; money: PaymentSummary };
};

function monthsBack(endMonth: string, n: number): string[] {
  const [y, m] = endMonth.split("-").map(Number);
  return Array.from({ length: n }, (_, k) => {
    const d = new Date(y, m - 1 - (n - 1 - k), 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  });
}

/**
 * 월간 요약: 고른 달까지 n 개월의 흐름(등록·퇴원·받은 돈·출석률·벌점·식수·근무)과 지금의 회원·미납.
 * 화면마다 '지금 숫자'만 있어 달마다 어떻게 변했는지 볼 수 없던 것을 한 장에 모은다(본사 보고·인쇄용).
 */
export async function monthlyReport(ctx: Ctx, endMonth: string, today: string, n = 6, db: Db = defaultDb): Promise<MonthlyReport> {
  requireRole(ctx, ...MANAGER_ROLES);
  if (!/^\d{4}-\d{2}$/.test(endMonth)) throw new ValidationError("월 형식 오류");
  const list = monthsBack(endMonth, n);
  const from = `${list[0]}-01`;
  const lastDates = monthDates(endMonth);
  const to = lastDates[lastDates.length - 1];
  const b = ctx.branchId;
  const ym = (col: unknown) => sql<string>`to_char(${col}, 'YYYY-MM')`;

  const [starts, gone, seatPaid, mealPaid, checkRows, mealRows, workRows, statusRows, [seatCnt], money] = await Promise.all([
    db
      .select({
        ym: ym(memberEnrollments.startDate),
        isFirst: sql<boolean>`${memberEnrollments.startDate} = (select min(e2.start_date) from member_enrollments e2 where e2.member_id = ${memberEnrollments.memberId})`,
        n: count(),
      })
      .from(memberEnrollments)
      .innerJoin(members, eq(members.id, memberEnrollments.memberId))
      .where(and(eq(members.branchId, b), gte(memberEnrollments.startDate, from), lte(memberEnrollments.startDate, to)))
      .groupBy(sql`1`, sql`2`),
    db.select({ ym: ym(members.withdrawnAt), n: count() }).from(members).where(and(eq(members.branchId, b), eq(members.status, "withdrawn"), gte(members.withdrawnAt, from), lte(members.withdrawnAt, to))).groupBy(sql`1`),
    db
      .select({ ym: ym(seatPayments.paidAt), amount: sql<number>`coalesce(sum(${seatPayments.paidAmount}), 0)::int` })
      .from(seatPayments)
      .where(and(eq(seatPayments.branchId, b), eq(seatPayments.status, "paid"), gte(seatPayments.paidAt, from), lte(seatPayments.paidAt, to)))
      .groupBy(sql`1`),
    db
      .select({ ym: ym(mealSettlements.paidAt), amount: sql<number>`coalesce(sum(${mealSettlements.paidAmount}), 0)::int` })
      .from(mealSettlements)
      .where(and(eq(mealSettlements.branchId, b), isNotNull(mealSettlements.paidAt), gte(mealSettlements.paidAt, from), lte(mealSettlements.paidAt, to)))
      .groupBy(sql`1`),
    db
      .select({
        ym: ym(checks.date),
        attended: sql<number>`count(*) filter (where ${checks.itemKey} = 'attendance' and ${checks.grade} = 'a')::int`,
        attendance: sql<number>`count(*) filter (where ${checks.itemKey} = 'attendance')::int`,
        points: sql<number>`coalesce(sum(${checks.points}) filter (where ${checks.grade} = 'p'), 0)::int`,
      })
      .from(checks)
      .where(and(eq(checks.branchId, b), gte(checks.date, from), lte(checks.date, to)))
      .groupBy(sql`1`),
    db.select({ ym: ym(mealOrders.date), n: count() }).from(mealOrders).where(and(eq(mealOrders.branchId, b), eq(mealOrders.ordered, true), gte(mealOrders.date, from), lte(mealOrders.date, to))).groupBy(sql`1`),
    db
      .select({ ym: ym(workLogs.date), x100: sql<number>`coalesce(sum(${workLogs.hoursX100} + ${workLogs.overtimeX100}), 0)::int` })
      .from(workLogs)
      .where(and(eq(workLogs.branchId, b), gte(workLogs.date, from), lte(workLogs.date, to)))
      .groupBy(sql`1`),
    db.select({ status: members.status, n: count() }).from(members).where(eq(members.branchId, b)).groupBy(members.status),
    db.select({ n: count() }).from(seats).where(eq(seats.branchId, b)),
    paymentSummary(ctx, today, db),
  ]);
  const pick = <T extends { ym: string }>(rows: T[], m: string) => rows.find((r) => r.ym === m);
  const byStatus = new Map(statusRows.map((r) => [r.status, Number(r.n)]));
  return {
    branchName: ctx.branchName,
    months: list.map((m) => {
      const c = pick(checkRows, m);
      return {
        yearMonth: m,
        newMembers: Number(starts.find((r) => r.ym === m && r.isFirst)?.n ?? 0),
        renewals: Number(starts.find((r) => r.ym === m && !r.isFirst)?.n ?? 0),
        withdrawn: Number(pick(gone, m)?.n ?? 0),
        receivedSeat: Number(pick(seatPaid, m)?.amount ?? 0),
        receivedMeal: Number(pick(mealPaid, m)?.amount ?? 0),
        attendanceRate: c && c.attendance > 0 ? Math.round((c.attended / c.attendance) * 100) : null,
        penaltyPoints: Number(c?.points ?? 0),
        meals: Number(pick(mealRows, m)?.n ?? 0),
        workHoursX100: Number(pick(workRows, m)?.x100 ?? 0),
      };
    }),
    now: { enrolled: byStatus.get("enrolled") ?? 0, paused: byStatus.get("paused") ?? 0, seats: Number(seatCnt?.n ?? 0), money },
  };
}
