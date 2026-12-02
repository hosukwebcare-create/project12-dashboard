import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/db/client";
import { auditLogs } from "@/db/schema";
import { ForbiddenError } from "@/lib/errors";
import { toCsv } from "@/lib/rules/csv";
import { buildExport } from "@/modules/export/repo";
import { setOrder } from "@/modules/meals/repo";
import { createMember } from "@/modules/members/repo";
import { upsertCheck } from "@/modules/rounding/repo";
import { seedTwoBranches } from "./helpers";
import { resetDb } from "./setup";

describe("엑셀 내보내기", () => {
  beforeEach(resetDb);

  it("회원 명단: 이 지점 회원만, 보호자·등록기간과 함께. 지점장·본사만 받을 수 있고 감사 로그에 남는다", async () => {
    const t = await seedTwoBranches();
    await createMember(t.mgrCtx1, { name: "가나", phone: "010-1111-2222", status: "enrolled", seatId: t.seats1[0].id, memberKind: "student", focusCare: true, guardian: { name: "보호자", phone: "010-3333-4444" }, enrollment: { startDate: "2026-09-01", endDate: "2026-09-30" } });
    await createMember(t.mgrCtx1, { name: "=수식", status: "prospect", memberKind: "adult", focusCare: false });
    await createMember(t.mgrCtx2, { name: "타지점", status: "enrolled", memberKind: "student", focusCare: false });

    const all = await buildExport(t.mgrCtx1, "members", {});
    expect(all.rows.map((r) => r[1])).toEqual(["가나", "=수식"]);
    expect(all.rows[0]).toEqual([1, "가나", "등록", "학생", null, null, null, null, "010-1111-2222", "보호자", "010-3333-4444", "2026-09-01", "2026-09-30", "O", null, null, null]);
    expect((await buildExport(t.mgrCtx1, "members", { status: "enrolled" })).rows).toHaveLength(1);
    // 엑셀이 수식으로 실행하지 않게 ' 를 붙인다
    expect(toCsv(all.header, all.rows)).toContain("'=수식");
    await expect(buildExport(t.mentorCtx1, "members", {})).rejects.toThrow(ForbiddenError);
    const logs = await db.select().from(auditLogs).where(eq(auditLogs.entity, "export"));
    expect(logs).toHaveLength(2);
    expect(logs[0].after).toMatchObject({ kind: "members", rows: 2 });
  });

  it("결제·식사 정산·라운딩 요약도 표로 나온다", async () => {
    const t = await seedTwoBranches();
    const m = await createMember(t.mgrCtx1, { name: "가나", status: "enrolled", seatId: t.seats1[0].id, memberKind: "student", focusCare: false, enrollment: { startDate: "2026-09-01", endDate: "2026-09-30" } });
    const pay = await buildExport(t.mgrCtx1, "payments", { range: "all" });
    expect(pay.rows).toEqual([[1, "가나", "학생", null, "2026-09-01", "2026-09-30", 0, 0, 0, null, null, "예정", "초안", null]]);

    await setOrder(t.asstCtx1, { memberId: m, date: "2026-09-08", meal: "lunch", ordered: true }, new Date(2026, 8, 5, 10, 0));
    const meals = await buildExport(t.mgrCtx1, "meals", { month: "2026-09" });
    expect(meals.rows).toEqual([
      [1, "가나", 1, 8000, null, null, 8000, null],
      [null, "합계", 1, 8000, null, 0, 8000, null],
    ]);
    await expect(buildExport(t.mgrCtx1, "meals", {})).rejects.toThrow(/월/);

    const late = t.rules.find((r) => r.name === "지각")!;
    await upsertCheck(t.asstCtx1, { memberId: m, date: "2026-09-08", itemKey: "attendance", roundNo: 0, grade: "p", penaltyRuleId: late.id });
    await upsertCheck(t.asstCtx1, { memberId: m, date: "2026-09-09", itemKey: "attendance", roundNo: 0, grade: "a" });
    const round = await buildExport(t.mgrCtx1, "rounding", { month: "2026-09" });
    expect(round.rows).toEqual([[1, "가나", 1, 2, 1, 4, 0, 0]]);
  });
});
