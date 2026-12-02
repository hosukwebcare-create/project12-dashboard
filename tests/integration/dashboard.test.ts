import { beforeEach, describe, expect, it } from "vitest";
import { dashboard } from "@/modules/dashboard/repo";
import { createIssue } from "@/modules/issues/repo";
import { createMember, updateMember } from "@/modules/members/repo";
import { completeSession, startSession, upsertCheck } from "@/modules/rounding/repo";
import { seedTwoBranches } from "./helpers";
import { resetDb } from "./setup";

const TODAY = "2026-09-05"; // 토요일, 주 시작 2026-08-31

describe("대시보드", () => {
  beforeEach(resetDb);

  it("회차 진행, 미해결 이슈, 주간 벌점 상위, 상담 미작성, 만료 임박을 모은다", async () => {
    const t = await seedTwoBranches();
    const a = await createMember(t.mgrCtx1, { name: "가", status: "enrolled", seatId: t.seats1[0].id, memberKind: "student", focusCare: false, enrollment: { startDate: "2026-08-01", endDate: "2026-09-10", planType: "regular" } });
    const b = await createMember(t.mgrCtx1, { name: "나", status: "enrolled", seatId: t.seats1[1].id, memberKind: "student", focusCare: false, enrollment: { startDate: "2026-08-01", endDate: "2026-10-30", planType: "regular" } });
    const sid = await startSession(t.asstCtx1, TODAY);
    const sleepy = t.rules.find((r) => r.name === "졸음")!;
    const late = t.rules.find((r) => r.name === "지각")!;
    await upsertCheck(t.asstCtx1, { memberId: a, date: TODAY, itemKey: "round", roundNo: 1, sessionId: sid, grade: "p", penaltyRuleId: sleepy.id });
    await upsertCheck(t.asstCtx1, { memberId: b, date: "2026-09-03", itemKey: "attendance", roundNo: 0, grade: "p", penaltyRuleId: late.id });
    await upsertCheck(t.asstCtx1, { memberId: b, date: "2026-08-30", itemKey: "attendance", roundNo: 0, grade: "p", penaltyRuleId: late.id }); // 지난주
    await completeSession(t.asstCtx1, sid);
    await createIssue(t.asstCtx1, { memberId: a, title: "이슈1", body: null, severity: "high", source: "manual" });

    const d = await dashboard(t.mgrCtx1, TODAY);
    expect(d.sessionsDone).toBe(1);
    expect(d.roundsPerDay).toBe(12);
    expect(d.openIssues.map((i) => i.title)).toEqual(["이슈1"]);
    expect(d.topPenalties.map((p) => [p.name, p.points])).toEqual([
      ["나", 4],
      ["가", 3],
    ]);
    expect(d.missingWeekly).toBe(2);
    expect(d.expiring.map((e) => [e.name, e.endDate])).toEqual([["가", "2026-09-10"]]);
    expect(d.recentRounds).toHaveLength(7);
    expect(d.recentRounds[0].date).toBe("2026-08-30");
    expect(d.recentRounds[6]).toEqual({ date: TODAY, done: 1 });
  });

  it("미해결 이슈 건수와 주간 벌점 합계는 화면에 보여 주는 5줄에 잘리지 않는다", async () => {
    const t = await seedTwoBranches();
    const late = t.rules.find((r) => r.name === "지각")!;
    // 가장 먼저 등록한 긴급 이슈: 최신순 5건에는 못 들지만 긴급이라 목록 맨 위에 와야 한다
    await createIssue(t.asstCtx1, { memberId: null, title: "긴급", body: null, severity: "high", source: "manual" });
    for (let i = 0; i < 7; i++) {
      const m = await createMember(t.mgrCtx1, { name: `회원${i}`, status: "enrolled", memberKind: "student", focusCare: false });
      await upsertCheck(t.asstCtx1, { memberId: m, date: TODAY, itemKey: "attendance", roundNo: 0, grade: "p", penaltyRuleId: late.id });
      await createIssue(t.asstCtx1, { memberId: m, title: `이슈${i}`, body: null, severity: "low", source: "manual" });
    }
    const d = await dashboard(t.mgrCtx1, TODAY);
    expect(d.openIssues).toHaveLength(5); // 목록은 5줄만
    expect(d.openIssues[0].title).toBe("긴급");
    expect(d.openIssueCount).toBe(8);
    expect(d.openIssueSeverities.filter((s) => s === "high")).toHaveLength(1);
    expect(d.topPenalties).toHaveLength(5);
    expect(d.weeklyPoints).toBe(28); // 지각 4점 × 7명

    const { hqOverview } = await import("@/modules/dashboard/repo");
    const b1 = (await hqOverview(t.hqCtx1, TODAY)).find((b) => b.branchId === t.b1.id)!;
    expect(b1.openIssues).toBe(8);
    expect(b1.weeklyPoints).toBe(28);
  });

  it("등록 기간이 이미 지난 회원도 만료 목록에 남는다. 재등록해 새 기간이 있으면 빠진다", async () => {
    const t = await seedTwoBranches();
    await createMember(t.mgrCtx1, { name: "지남", status: "enrolled", memberKind: "student", focusCare: false, enrollment: { startDate: "2026-08-04", endDate: "2026-09-03", planType: "regular" } });
    const renewed = await createMember(t.mgrCtx1, { name: "재등록", status: "enrolled", memberKind: "student", focusCare: false, enrollment: { startDate: "2026-08-04", endDate: "2026-09-03", planType: "regular" } });
    await updateMember(t.mgrCtx1, renewed, { name: "재등록", status: "enrolled", memberKind: "student", focusCare: false, enrollment: { startDate: "2026-09-04", endDate: "2026-10-03", planType: "regular" } }, undefined, TODAY);
    await createMember(t.mgrCtx1, { name: "퇴원함", status: "withdrawn", memberKind: "student", focusCare: false, enrollment: { startDate: "2026-08-04", endDate: "2026-09-03", planType: "regular" } });

    const d = await dashboard(t.mgrCtx1, TODAY);
    expect(d.expiring.map((e) => [e.name, e.endDate, e.daysLeft])).toEqual([["지남", "2026-09-03", -2]]);
  });

  it("타 지점 데이터는 섞이지 않는다", async () => {
    const t = await seedTwoBranches();
    await createMember(t.mgrCtx2, { name: "타", status: "enrolled", seatId: t.seats2[0].id, memberKind: "student", focusCare: false });
    const d = await dashboard(t.mgrCtx1, TODAY);
    expect(d.missingWeekly).toBe(0);
    expect(d.topPenalties).toEqual([]);
  });
});

describe("본사 전 지점 요약", () => {
  beforeEach(resetDb);

  it("지점별 등록 회원·오늘 회차·미해결 이슈·상담 미작성을 모은다", async () => {
    const t = await seedTwoBranches();
    const { hqOverview } = await import("@/modules/dashboard/repo");
    await createMember(t.mgrCtx1, { name: "가", status: "enrolled", seatId: t.seats1[0].id, memberKind: "student", focusCare: false });
    await createMember(t.mgrCtx2, { name: "나", status: "enrolled", seatId: t.seats2[0].id, memberKind: "student", focusCare: false });
    await createMember(t.mgrCtx2, { name: "다", status: "prospect", memberKind: "student", focusCare: false });
    await createIssue(t.asstCtx1, { memberId: null, title: "x", body: null, severity: "low", source: "manual" });
    const rows = await hqOverview(t.hqCtx1, TODAY);
    expect(rows.map((r) => [r.branchName, r.enrolled, r.openIssues, r.missingWeekly])).toEqual([
      ["지점1", 1, 1, 1],
      ["지점2", 1, 0, 1],
    ]);
    await expect(hqOverview(t.mgrCtx1, TODAY)).rejects.toThrow();
  });
});
