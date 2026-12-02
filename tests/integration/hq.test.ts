import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/db/client";
import { memberEnrollments } from "@/db/schema";
import { ForbiddenError } from "@/lib/errors";
import { hqBoard } from "@/modules/hq/repo";
import { createIssue } from "@/modules/issues/repo";
import { changeStatus, createMember, updateMember } from "@/modules/members/repo";
import { saveSeatPayment } from "@/modules/payments/repo";
import { saveWorkLog, upsertShiftSlot, upsertStaffProfile } from "@/modules/worklog/repo";
import { seedTwoBranches } from "./helpers";
import { resetDb } from "./setup";

const TODAY = "2026-09-10";

describe("본사 전 지점 현황", () => {
  beforeEach(resetDb);

  it("지점마다 회원·그 달의 신규/재등록/퇴원·받은 돈·미납·이슈·근무를 나란히 준다", async () => {
    const t = await seedTwoBranches();
    const base = { status: "enrolled" as const, memberKind: "student" as const, focusCare: false };
    // 지점1: 9월 신규 1명, 8월부터 다니다 9월에 재등록한 1명, 9월에 퇴원한 1명
    const fresh = await createMember(t.mgrCtx1, { ...base, name: "신규", seatId: t.seats1[0].id, enrollment: { startDate: "2026-09-03", endDate: "2026-10-02" } });
    const old = await createMember(t.mgrCtx1, { ...base, name: "재등록", seatId: t.seats1[1].id, enrollment: { startDate: "2026-08-05", endDate: "2026-09-04" } });
    await updateMember(t.mgrCtx1, old, { ...base, name: "재등록", enrollment: { startDate: "2026-09-05", endDate: "2026-10-04", planType: "regular" } }, undefined, TODAY);
    const gone = await createMember(t.mgrCtx1, { ...base, name: "퇴원", seatId: t.seats1[2].id, enrollment: { startDate: "2026-07-01", endDate: "2026-07-31" } });
    await changeStatus(t.mgrCtx1, gone, "withdrawn", undefined, new Date("2026-09-08T10:00:00+09:00"));
    // 받은 돈 30만, 미납 1건
    const [enr] = await db.select().from(memberEnrollments).where(eq(memberEnrollments.memberId, fresh));
    await saveSeatPayment(t.mgrCtx1, { enrollmentId: enr.id, memberId: fresh, periodStart: "2026-09-03", periodEnd: "2026-10-02", baseAmount: 300000, discount: 0, paidAt: "2026-09-04", status: "pending" });
    await createIssue(t.asstCtx1, { memberId: null, title: "긴급", body: null, severity: "high", source: "manual" });
    await upsertShiftSlot(t.mgrCtx1, { key: "t1", label: "1타임", startTime: "", endTime: "", minutes: 120, weekend: false, sort: 1, active: true });
    await upsertStaffProfile(t.mgrCtx1, { userId: t.users.asst1.id, employmentType: "주간조교", hourlyRate: 10000, workDays: null, direct: true });
    await saveWorkLog(t.asstCtx1, { date: "2026-09-09", slotKeys: ["t1"], overtimeX100: 0, overtimeReason: null, note: null });
    // 지점2: 회원 1명뿐
    await createMember(t.mgrCtx2, { ...base, name: "타지점", seatId: t.seats2[0].id });

    const rows = await hqBoard(t.hqCtx1, TODAY);
    const b1 = rows.find((r) => r.branchId === t.b1.id)!;
    expect(b1).toMatchObject({
      seats: 5,
      enrolled: 2,
      occupancy: 40,
      newMembers: 1,
      renewals: 1,
      withdrawn: 1,
      receivedSeat: 300000,
      openIssues: 1,
      highIssues: 1,
      workHoursX100: 200,
      estimatedPay: 20000,
    });
    expect(b1.unpaidSeat.pending).toBe(2); // 재등록한 회원의 8월·9월 기간(둘 다 아직 받았다고 적지 않았다)
    const b2 = rows.find((r) => r.branchId === t.b2.id)!;
    expect(b2).toMatchObject({ enrolled: 1, newMembers: 0, withdrawn: 0, receivedSeat: 0, openIssues: 0, workHoursX100: 0 });
    // 다른 달을 고르면 그 달 기준
    expect((await hqBoard(t.hqCtx1, TODAY, "2026-08")).find((r) => r.branchId === t.b1.id)).toMatchObject({ newMembers: 1, renewals: 0, withdrawn: 0, receivedSeat: 0 });
    await expect(hqBoard(t.mgrCtx1, TODAY)).rejects.toThrow(ForbiddenError);
  });
});
