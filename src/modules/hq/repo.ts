import { and, asc, count, eq, gte, isNotNull, lte, sql } from "drizzle-orm";
import { db as defaultDb, type Db } from "@/db/client";
import { branches, mealSettlements, memberEnrollments, members, seatPayments, seats } from "@/db/schema";
import type { Ctx } from "@/lib/auth/ctx";
import { ForbiddenError, ValidationError } from "@/lib/errors";
import { monthDates } from "@/lib/rules/meals";
import { dashboard } from "@/modules/dashboard/repo";
import { paymentSummary } from "@/modules/payments/repo";
import { monthlySummary } from "@/modules/worklog/repo";

export type HqBranchRow = {
  branchId: string;
  branchName: string;
  seats: number;
  enrolled: number;
  paused: number;
  /** 등록 회원 ÷ 좌석 (%) */
  occupancy: number | null;
  // --- 고른 달 ---
  /** 그 달에 처음 등록기간이 시작된 회원 */
  newMembers: number;
  /** 그 달에 시작한 등록기간 중 첫 등록이 아닌 것 */
  renewals: number;
  withdrawn: number;
  /** 그 달에 받은 돈: 좌석 이용료 + 식사비 (결제일 기준) */
  receivedSeat: number;
  receivedMeal: number;
  workHoursX100: number;
  estimatedPay: number;
  // --- 지금 ---
  sessionsDone: number;
  roundsPerDay: number;
  weeklyPoints: number;
  openIssues: number;
  highIssues: number;
  missingWeekly: number;
  expired: number;
  expiringSoon: number;
  unpaidSeat: { pending: number; amount: number };
  unpaidMeal: { pending: number; amount: number };
  unpriced: number;
};

/**
 * 본사용 전 지점 비교. 지점을 하나씩 전환해 가며 보지 않고 한 표에서 나란히 본다.
 * '지금' 칸(라운딩·이슈·미납)은 today 기준, '그 달' 칸(신규·퇴원·받은 돈·근무)은 yearMonth 기준이다.
 * 숫자는 각 지점 화면이 쓰는 것과 같은 함수로 낸다 — 여기 숫자와 지점 화면 숫자가 달라지지 않게.
 */
export async function hqBoard(ctx: Ctx, today: string, yearMonth: string = today.slice(0, 7), db: Db = defaultDb): Promise<HqBranchRow[]> {
  if (!ctx.isHqAdmin) throw new ForbiddenError("본사 관리자만 볼 수 있습니다");
  if (!/^\d{4}-\d{2}$/.test(yearMonth)) throw new ValidationError("월 형식 오류");
  const dates = monthDates(yearMonth);
  const [from, to] = [dates[0], dates[dates.length - 1]];
  const list = await db.select({ id: branches.id, name: branches.name, settings: branches.settings }).from(branches).where(eq(branches.active, true)).orderBy(asc(branches.code));
  const out: HqBranchRow[] = [];
  for (const b of list) {
    const bctx: Ctx = { ...ctx, branchId: b.id, branchName: b.name, settings: b.settings };
    const [[seatCnt], statusRows, starts, [wd], [seatPaid], [mealPaid], d, money, work] = await Promise.all([
      db.select({ n: count() }).from(seats).where(eq(seats.branchId, b.id)),
      db.select({ status: members.status, n: count() }).from(members).where(eq(members.branchId, b.id)).groupBy(members.status),
      // 그 달에 시작한 등록기간과, 그것이 그 회원의 첫 등록기간인지
      db
        .select({
          isFirst: sql<boolean>`${memberEnrollments.startDate} = (select min(e2.start_date) from member_enrollments e2 where e2.member_id = ${memberEnrollments.memberId})`,
          n: count(),
        })
        .from(memberEnrollments)
        .innerJoin(members, eq(members.id, memberEnrollments.memberId))
        .where(and(eq(members.branchId, b.id), gte(memberEnrollments.startDate, from), lte(memberEnrollments.startDate, to)))
        .groupBy(sql`1`),
      db.select({ n: count() }).from(members).where(and(eq(members.branchId, b.id), eq(members.status, "withdrawn"), gte(members.withdrawnAt, from), lte(members.withdrawnAt, to))),
      db
        .select({ amount: sql<number>`coalesce(sum(${seatPayments.paidAmount}), 0)` })
        .from(seatPayments)
        .where(and(eq(seatPayments.branchId, b.id), eq(seatPayments.status, "paid"), gte(seatPayments.paidAt, from), lte(seatPayments.paidAt, to))),
      db
        .select({ amount: sql<number>`coalesce(sum(${mealSettlements.paidAmount}), 0)` })
        .from(mealSettlements)
        .where(and(eq(mealSettlements.branchId, b.id), isNotNull(mealSettlements.paidAt), gte(mealSettlements.paidAt, from), lte(mealSettlements.paidAt, to))),
      dashboard(bctx, today, db),
      paymentSummary(bctx, today, db),
      monthlySummary(bctx, yearMonth, db),
    ]);
    const byStatus = new Map(statusRows.map((r) => [r.status, Number(r.n)]));
    const enrolled = byStatus.get("enrolled") ?? 0;
    const seatTotal = Number(seatCnt?.n ?? 0);
    out.push({
      branchId: b.id,
      branchName: b.name,
      seats: seatTotal,
      enrolled,
      paused: byStatus.get("paused") ?? 0,
      occupancy: seatTotal > 0 ? Math.round((enrolled / seatTotal) * 100) : null,
      newMembers: Number(starts.find((s) => s.isFirst)?.n ?? 0),
      renewals: Number(starts.find((s) => !s.isFirst)?.n ?? 0),
      withdrawn: Number(wd?.n ?? 0),
      receivedSeat: Number(seatPaid?.amount ?? 0),
      receivedMeal: Number(mealPaid?.amount ?? 0),
      workHoursX100: work.reduce((a, r) => a + r.hoursX100 + r.overtimeX100, 0),
      estimatedPay: work.reduce((a, r) => a + (r.estimatedPay ?? 0), 0),
      sessionsDone: d.sessionsDone,
      roundsPerDay: d.roundsPerDay,
      weeklyPoints: d.weeklyPoints,
      openIssues: d.openIssueCount,
      highIssues: d.openIssueSeverities.filter((s) => s === "high").length,
      missingWeekly: d.missingWeekly,
      expired: d.expiring.filter((e) => e.daysLeft < 0).length,
      expiringSoon: d.expiring.filter((e) => e.daysLeft >= 0).length,
      unpaidSeat: money.seat,
      unpaidMeal: money.meal,
      unpriced: money.unpriced,
    });
  }
  return out;
}
