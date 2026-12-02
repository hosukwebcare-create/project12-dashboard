import { beforeEach, describe, expect, it } from "vitest";
import { NotFoundError } from "@/lib/errors";
import { setOrder } from "@/modules/meals/repo";
import { createMember } from "@/modules/members/repo";
import { memberOverview } from "@/modules/overview/repo";
import { upsertCheck } from "@/modules/rounding/repo";
import { seedTwoBranches } from "./helpers";
import { resetDb } from "./setup";

describe("회원 종합", () => {
  beforeEach(resetDb);

  it("최근 4주 출석·벌점, 이번 달 식사를 모으고, 결제 이력은 지점장·본사에게만 준다", async () => {
    const t = await seedTwoBranches();
    const m = await createMember(t.mgrCtx1, { name: "가나", status: "enrolled", seatId: t.seats1[0].id, memberKind: "student", focusCare: false });
    const late = t.rules.find((r) => r.name === "지각")!;
    // 오늘 2026-09-10(목): 이번 주 시작 09-07, 4주 창은 08-17 ~ 09-13
    await upsertCheck(t.asstCtx1, { memberId: m, date: "2026-09-07", itemKey: "attendance", roundNo: 0, grade: "a" });
    await upsertCheck(t.asstCtx1, { memberId: m, date: "2026-09-08", itemKey: "attendance", roundNo: 0, grade: "p", penaltyRuleId: late.id });
    await upsertCheck(t.asstCtx1, { memberId: m, date: "2026-08-18", itemKey: "attendance", roundNo: 0, grade: "a" });
    await upsertCheck(t.asstCtx1, { memberId: m, date: "2026-08-10", itemKey: "attendance", roundNo: 0, grade: "a" }); // 창 밖
    await setOrder(t.asstCtx1, { memberId: m, date: "2026-09-15", meal: "lunch", ordered: true }, new Date(2026, 8, 5, 10, 0));

    const o = await memberOverview(t.mgrCtx1, m, "2026-09-10");
    expect(o.weeks.map((w) => [w.weekStart, w.attended, w.attendanceDays, w.points])).toEqual([
      ["2026-08-17", 1, 1, 0],
      ["2026-08-24", 0, 0, 0],
      ["2026-08-31", 0, 0, 0],
      ["2026-09-07", 1, 2, 4],
    ]);
    expect(o).toMatchObject({ attendanceRate: 67, points4w: 4, mealsThisMonth: { count: 1, amount: 8000 }, payments: [] });
    expect((await memberOverview(t.asstCtx1, m, "2026-09-10")).payments).toBeNull();
    await expect(memberOverview(t.mgrCtx2, m, "2026-09-10")).rejects.toThrow(NotFoundError);
  });
});
