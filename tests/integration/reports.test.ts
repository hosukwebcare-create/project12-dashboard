import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/db/client";
import { memberEnrollments } from "@/db/schema";
import { ForbiddenError } from "@/lib/errors";
import { setOrder } from "@/modules/meals/repo";
import { changeStatus, createMember, renewEnrollment } from "@/modules/members/repo";
import { saveSeatPayment } from "@/modules/payments/repo";
import { monthlyReport } from "@/modules/reports/repo";
import { upsertCheck } from "@/modules/rounding/repo";
import { seedTwoBranches } from "./helpers";
import { resetDb } from "./setup";

describe("월간 요약", () => {
  beforeEach(resetDb);

  it("달마다 신규·재등록·퇴원·받은 돈·출석률·벌점·식수를 주고, 다른 지점 것은 섞이지 않는다", async () => {
    const t = await seedTwoBranches();
    const base = { status: "enrolled" as const, memberKind: "student" as const, focusCare: false };
    const a = await createMember(t.mgrCtx1, { ...base, name: "가", seatId: t.seats1[0].id, enrollment: { startDate: "2026-08-03", endDate: "2026-09-02" } });
    await renewEnrollment(t.mgrCtx1, a); // 09-03 ~ 10-03
    const g = await createMember(t.mgrCtx1, { ...base, name: "나", seatId: t.seats1[1].id, enrollment: { startDate: "2026-08-10", endDate: "2026-09-09" } });
    await changeStatus(t.mgrCtx1, g, "withdrawn", undefined, new Date("2026-09-20T10:00:00+09:00"));
    await createMember(t.mgrCtx2, { ...base, name: "타지점", enrollment: { startDate: "2026-09-01", endDate: "2026-09-30" } });
    const [enr] = await db.select().from(memberEnrollments).where(eq(memberEnrollments.memberId, a)).orderBy(memberEnrollments.startDate);
    await saveSeatPayment(t.mgrCtx1, { enrollmentId: enr.id, memberId: a, periodStart: "2026-08-03", periodEnd: "2026-09-02", baseAmount: 500000, discount: 0, paidAt: "2026-08-04", status: "pending" });
    const late = t.rules.find((r) => r.name === "지각")!;
    await upsertCheck(t.asstCtx1, { memberId: a, date: "2026-09-07", itemKey: "attendance", roundNo: 0, grade: "a" });
    await upsertCheck(t.asstCtx1, { memberId: a, date: "2026-09-08", itemKey: "attendance", roundNo: 0, grade: "p", penaltyRuleId: late.id });
    await setOrder(t.asstCtx1, { memberId: a, date: "2026-09-08", meal: "lunch", ordered: true }, new Date(2026, 8, 5, 10, 0));

    const r = await monthlyReport(t.mgrCtx1, "2026-09", "2026-09-25", 3);
    expect(r.months.map((m) => m.yearMonth)).toEqual(["2026-07", "2026-08", "2026-09"]);
    expect(r.months[0]).toMatchObject({ newMembers: 0, receivedSeat: 0, attendanceRate: null });
    expect(r.months[1]).toMatchObject({ newMembers: 2, renewals: 0, withdrawn: 0, receivedSeat: 500000 });
    expect(r.months[2]).toMatchObject({ newMembers: 0, renewals: 1, withdrawn: 1, attendanceRate: 50, penaltyPoints: 4, meals: 1 });
    expect(r.now).toMatchObject({ enrolled: 1, seats: 5 });
    await expect(monthlyReport(t.mentorCtx1, "2026-09", "2026-09-25")).rejects.toThrow(ForbiddenError);
  });
});
