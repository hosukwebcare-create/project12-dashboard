import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/db/client";
import { mealOrders, memberEnrollments } from "@/db/schema";
import { ForbiddenError } from "@/lib/errors";
import { createMember } from "@/modules/members/repo";
import { bulkSetSeatFeePlan, listFeePlans, parseWon, paymentSummary, paymentTargets, saveSeatPayment, setSeatFeePlan, upsertFeePlan } from "@/modules/payments/repo";
import { seedTwoBranches } from "./helpers";
import { resetDb } from "./setup";

const TODAY = "2026-09-07";

/** 시트의 요금 체계를 그대로 옮긴 것: 1인실 학생 510,000 / 성인 640,000 */
async function seedPlans(ctx: Parameters<typeof upsertFeePlan>[0]) {
  const single = await upsertFeePlan(ctx, { name: "1인실", studentPrice: 510000, adultPrice: 640000, sort: 1, active: true });
  const open = await upsertFeePlan(ctx, { name: "오픈실", studentPrice: 450000, adultPrice: 580000, sort: 2, active: true });
  return { single, open };
}

describe("좌석 이용료 요금표", () => {
  beforeEach(resetDb);

  it("지점장만 요금표를 만들고, 금액은 0 이상이어야 한다", async () => {
    const t = await seedTwoBranches();
    await expect(upsertFeePlan(t.mentorCtx1, { name: "1인실", studentPrice: 1, adultPrice: 1, sort: 1, active: true })).rejects.toThrow(ForbiddenError);
    await expect(upsertFeePlan(t.mgrCtx1, { name: "", studentPrice: 1, adultPrice: 1, sort: 1, active: true })).rejects.toThrow(/등급 이름/);
    await expect(upsertFeePlan(t.mgrCtx1, { name: "1인실", studentPrice: -1, adultPrice: 1, sort: 1, active: true })).rejects.toThrow(/학생 요금/);

    await seedPlans(t.mgrCtx1);
    expect((await listFeePlans(t.mgrCtx1)).map((p) => p.name)).toEqual(["1인실", "오픈실"]);
    expect(await listFeePlans(t.mgrCtx2)).toEqual([]); // 지점마다 따로
  });

  it("좌석 번호 범위로 등급을 한 번에 지정한다", async () => {
    const t = await seedTwoBranches();
    const { single } = await seedPlans(t.mgrCtx1);
    expect(await bulkSetSeatFeePlan(t.mgrCtx1, 1, 3, single)).toBe(3);
    await expect(bulkSetSeatFeePlan(t.mgrCtx1, 5, 2, single)).rejects.toThrow(/범위/);
  });
});

describe("결제 대상", () => {
  beforeEach(resetDb);

  it("등록기간마다 좌석 등급·회원 구분으로 금액을 계산한다", async () => {
    const t = await seedTwoBranches();
    const { single } = await seedPlans(t.mgrCtx1);
    await setSeatFeePlan(t.mgrCtx1, t.seats1[0].id, single);

    const student = await createMember(t.mgrCtx1, { name: "학생회원", status: "enrolled", seatId: t.seats1[0].id, memberKind: "student", focusCare: false, enrollment: { startDate: TODAY, endDate: "2026-10-06" } });
    const targets = await paymentTargets(t.mgrCtx1, { today: TODAY }, db);
    const row = targets.find((r) => r.memberId === student)!;
    expect(row.planName).toBe("1인실");
    expect(row.amount).toBe(510000);
    expect(row.status).toBe("pending");
    expect(row.id).toBeNull(); // 아직 저장 전이라 초안
  });

  it("성인은 성인 요금을 쓴다", async () => {
    const t = await seedTwoBranches();
    const { single } = await seedPlans(t.mgrCtx1);
    await setSeatFeePlan(t.mgrCtx1, t.seats1[1].id, single);
    const adult = await createMember(t.mgrCtx1, { name: "성인회원", status: "enrolled", seatId: t.seats1[1].id, memberKind: "adult", focusCare: false, enrollment: { startDate: TODAY, endDate: "2026-10-06" } });
    const row = (await paymentTargets(t.mgrCtx1, { today: TODAY }, db)).find((r) => r.memberId === adult)!;
    expect(row.amount).toBe(640000);
  });

  it("등급이 없으면 금액을 못 매기고 요약에 그 수를 알린다", async () => {
    const t = await seedTwoBranches();
    await seedPlans(t.mgrCtx1);
    await createMember(t.mgrCtx1, { name: "등급없음", status: "enrolled", seatId: t.seats1[2].id, memberKind: "student", focusCare: false, enrollment: { startDate: TODAY, endDate: "2026-10-06" } });
    const row = (await paymentTargets(t.mgrCtx1, { today: TODAY }, db))[0];
    expect(row.planName).toBeNull();
    expect(row.amount).toBe(0);
    expect((await paymentSummary(t.mgrCtx1, TODAY, db)).unpriced).toBe(1);
  });

  it("저장하면 할인이 빠지고, 결제일을 넣으면 완료가 된다", async () => {
    const t = await seedTwoBranches();
    const { single } = await seedPlans(t.mgrCtx1);
    await setSeatFeePlan(t.mgrCtx1, t.seats1[0].id, single);
    const m = await createMember(t.mgrCtx1, { name: "가나", status: "enrolled", seatId: t.seats1[0].id, memberKind: "student", focusCare: false, enrollment: { startDate: TODAY, endDate: "2026-10-06" } });
    const [enr] = await db.select().from(memberEnrollments).where(eq(memberEnrollments.memberId, m));

    // 친구할인 50,000
    await saveSeatPayment(t.mgrCtx1, { enrollmentId: enr.id, memberId: m, periodStart: TODAY, periodEnd: "2026-10-06", planName: "1인실", baseAmount: 510000, discount: 50000, status: "pending" });
    let row = (await paymentTargets(t.mgrCtx1, { today: TODAY }, db))[0];
    expect(row.amount).toBe(460000);
    expect(row.status).toBe("pending");
    expect(row.id).not.toBeNull();

    // 결제일을 넣으면 완료, 결제액은 청구액으로 채워진다
    await saveSeatPayment(t.mgrCtx1, { id: row.id!, enrollmentId: enr.id, memberId: m, periodStart: TODAY, periodEnd: "2026-10-06", planName: "1인실", baseAmount: 510000, discount: 50000, paidAt: "2026-09-08", status: "pending" });
    row = (await paymentTargets(t.mgrCtx1, { today: TODAY }, db))[0];
    expect(row.status).toBe("paid");
    expect(row.paidAmount).toBe(460000);
  });

  it("할인이 금액보다 크면 거절한다", async () => {
    const t = await seedTwoBranches();
    const m = await createMember(t.mgrCtx1, { name: "가나", status: "enrolled", memberKind: "student", focusCare: false, enrollment: { startDate: TODAY, endDate: "2026-10-06" } });
    const [enr] = await db.select().from(memberEnrollments).where(eq(memberEnrollments.memberId, m));
    await expect(
      saveSeatPayment(t.mgrCtx1, { enrollmentId: enr.id, memberId: m, periodStart: TODAY, periodEnd: "2026-10-06", baseAmount: 100000, discount: 200000, status: "pending" }),
    ).rejects.toThrow(/할인이 금액보다/);
  });

  it("요약은 좌석 미납과 식사 미수를 합친다", async () => {
    const t = await seedTwoBranches();
    const { single } = await seedPlans(t.mgrCtx1);
    await setSeatFeePlan(t.mgrCtx1, t.seats1[0].id, single);
    const m = await createMember(t.mgrCtx1, { name: "가나", status: "enrolled", seatId: t.seats1[0].id, memberKind: "student", focusCare: false, enrollment: { startDate: TODAY, endDate: "2026-10-06" } });
    // 식사 미수 24,000 (8,000 × 3식, 미납). 정산 화면을 열지 않아도 주문만으로 잡혀야 한다
    await db.insert(mealOrders).values(["2026-09-01", "2026-09-02", "2026-09-03"].map((date) => ({ branchId: t.b1.id, memberId: m, date, meal: "lunch" as const, ordered: true, priceSnapshot: 8000 })));
    // 다음 달 주문은 아직 받을 돈이 아니다
    await db.insert(mealOrders).values({ branchId: t.b1.id, memberId: m, date: "2026-10-01", meal: "lunch", ordered: true, priceSnapshot: 8000 });

    const sum = await paymentSummary(t.mgrCtx1, TODAY, db);
    expect(sum.seat).toEqual({ pending: 1, amount: 510000 });
    expect(sum.meal).toEqual({ pending: 1, amount: 24000 });
    expect(sum.total).toBe(534000);
  });

  it("저장한 미납 건은 시작한 지 45일이 넘어도 목록과 미납 합계에 남는다", async () => {
    const t = await seedTwoBranches();
    const m = await createMember(t.mgrCtx1, { name: "오래된미납", status: "enrolled", memberKind: "student", focusCare: false, enrollment: { startDate: "2026-06-01", endDate: "2026-06-30" } });
    const [enr] = await db.select().from(memberEnrollments).where(eq(memberEnrollments.memberId, m));
    await saveSeatPayment(t.mgrCtx1, { enrollmentId: enr.id, memberId: m, periodStart: "2026-06-01", periodEnd: "2026-06-30", baseAmount: 510000, discount: 0, status: "pending" });

    const rows = await paymentTargets(t.mgrCtx1, { today: TODAY }, db);
    expect(rows.map((r) => [r.memberName, r.status, r.amount])).toEqual([["오래된미납", "pending", 510000]]);
    expect((await paymentSummary(t.mgrCtx1, TODAY, db)).seat).toEqual({ pending: 1, amount: 510000 });
  });

  it("진행 중인 등록기간은 시작한 지 45일이 넘어도 남는다", async () => {
    const t = await seedTwoBranches();
    const { single } = await seedPlans(t.mgrCtx1);
    await setSeatFeePlan(t.mgrCtx1, t.seats1[0].id, single);
    await createMember(t.mgrCtx1, { name: "석달등록", status: "enrolled", seatId: t.seats1[0].id, memberKind: "student", focusCare: false, enrollment: { startDate: "2026-07-01", endDate: "2026-09-30" } });

    const rows = await paymentTargets(t.mgrCtx1, { today: TODAY }, db);
    expect(rows.map((r) => [r.memberName, r.status, r.amount])).toEqual([["석달등록", "pending", 510000]]);
  });

  it("끝난 지 오래된 등록기간은 기본 목록에 없고 전체 보기에서 나온다. 완료한 지난 건은 미납으로 되살아나지 않는다", async () => {
    const t = await seedTwoBranches();
    await createMember(t.mgrCtx1, { name: "지난기록", status: "enrolled", memberKind: "student", focusCare: false, enrollment: { startDate: "2026-05-01", endDate: "2026-05-31" } });
    const paid = await createMember(t.mgrCtx1, { name: "지난완료", status: "enrolled", memberKind: "student", focusCare: false, enrollment: { startDate: "2026-05-01", endDate: "2026-05-31" } });
    const [enr] = await db.select().from(memberEnrollments).where(eq(memberEnrollments.memberId, paid));
    await saveSeatPayment(t.mgrCtx1, { enrollmentId: enr.id, memberId: paid, periodStart: "2026-05-01", periodEnd: "2026-05-31", baseAmount: 100000, discount: 0, paidAt: "2026-05-02", status: "pending" });

    expect(await paymentTargets(t.mgrCtx1, { today: TODAY }, db)).toEqual([]);
    expect((await paymentSummary(t.mgrCtx1, TODAY, db)).seat).toEqual({ pending: 0, amount: 0 });
    const all = await paymentTargets(t.mgrCtx1, { today: TODAY, all: true }, db);
    expect(all.map((r) => [r.memberName, r.status]).sort()).toEqual([["지난기록", "pending"], ["지난완료", "paid"]]);
  });

  it("요약은 넘겨받은 날짜를 기준으로 한다 (실제 시계와 무관)", async () => {
    const t = await seedTwoBranches();
    await createMember(t.mgrCtx1, { name: "먼미래", status: "enrolled", memberKind: "student", focusCare: false, enrollment: { startDate: "2031-03-01", endDate: "2031-03-31" } });
    expect((await paymentSummary(t.mgrCtx1, "2031-03-05", db)).seat.pending).toBe(1);
    expect((await paymentSummary(t.mgrCtx1, "2030-01-01", db)).seat.pending).toBe(0);
  });

  it("상태를 '완료'로 고르고 결제일을 비워 두면 오늘 받은 것으로 저장한다 (예전에는 말없이 '예정'으로 남았다)", async () => {
    const t = await seedTwoBranches();
    const m = await createMember(t.mgrCtx1, { name: "가나", status: "enrolled", memberKind: "student", focusCare: false, enrollment: { startDate: TODAY, endDate: "2026-10-06" } });
    const [enr] = await db.select().from(memberEnrollments).where(eq(memberEnrollments.memberId, m));
    const input = { enrollmentId: enr.id, memberId: m, periodStart: TODAY, periodEnd: "2026-10-06", baseAmount: 100000, discount: 0 };
    const id = await saveSeatPayment(t.mgrCtx1, { ...input, status: "paid" }, db, "2026-09-09");
    let row = (await paymentTargets(t.mgrCtx1, { today: TODAY }, db))[0];
    expect(row).toMatchObject({ status: "paid", paidAt: "2026-09-09", paidAmount: 100000 });

    // 완료된 건을 '예정'으로 되돌리면 결제일·결제액이 지워지고 다시 미납으로 잡힌다
    await saveSeatPayment(t.mgrCtx1, { ...input, id, status: "pending", paidAt: "2026-09-09" }, db, "2026-09-10");
    row = (await paymentTargets(t.mgrCtx1, { today: TODAY }, db))[0];
    expect(row).toMatchObject({ status: "pending", paidAt: null, paidAmount: null });

    // 예정 상태에서 결제일을 넣으면 완료 (기존 동작)
    await saveSeatPayment(t.mgrCtx1, { ...input, id, status: "pending", paidAt: "2026-09-11" }, db, "2026-09-11");
    expect((await paymentTargets(t.mgrCtx1, { today: TODAY }, db))[0]).toMatchObject({ status: "paid", paidAt: "2026-09-11" });
  });

  it("금액·날짜가 숫자·날짜가 아니면 0원으로 저장하지 않고 거절한다", async () => {
    const t = await seedTwoBranches();
    const m = await createMember(t.mgrCtx1, { name: "가나", status: "enrolled", memberKind: "student", focusCare: false, enrollment: { startDate: TODAY, endDate: "2026-10-06" } });
    const [enr] = await db.select().from(memberEnrollments).where(eq(memberEnrollments.memberId, m));
    const input = { enrollmentId: enr.id, memberId: m, periodStart: TODAY, periodEnd: "2026-10-06", discount: 0, status: "pending" as const };
    await expect(saveSeatPayment(t.mgrCtx1, { ...input, baseAmount: Number.NaN }, db)).rejects.toThrow(/금액/);
    await expect(saveSeatPayment(t.mgrCtx1, { ...input, baseAmount: 490000.5 }, db)).rejects.toThrow(/금액/);
    await expect(saveSeatPayment(t.mgrCtx1, { ...input, baseAmount: 490000, discount: Number.NaN }, db)).rejects.toThrow(/할인/);
    await expect(saveSeatPayment(t.mgrCtx1, { ...input, baseAmount: 490000, paidAt: "2026-02-30" }, db)).rejects.toThrow(/결제일/);
    await expect(saveSeatPayment(t.mgrCtx1, { ...input, baseAmount: 490000, paidAmount: -1 }, db)).rejects.toThrow(/결제액/);
    // 화면에서 친 글자를 숫자로 읽는 규칙
    expect(parseWon("490,000")).toBe(490000);
    expect(parseWon(" 490000원 ")).toBe(490000);
    expect(parseWon("")).toBeNull();
    expect(Number.isNaN(parseWon("49만"))).toBe(true);
    expect(Number.isNaN(parseWon("10%"))).toBe(true);
  });

  it("같은 이름의 요금 등급은 만들 수 없다고 알려 준다", async () => {
    const t = await seedTwoBranches();
    await seedPlans(t.mgrCtx1);
    await expect(upsertFeePlan(t.mgrCtx1, { name: "1인실", studentPrice: 1, adultPrice: 1, sort: 3, active: true })).rejects.toThrow(/같은 이름/);
  });

  it("멘토·조교는 결제 화면을 볼 수 없다", async () => {
    const t = await seedTwoBranches();
    await expect(paymentTargets(t.mentorCtx1, { today: TODAY }, db)).rejects.toThrow(ForbiddenError);
    await expect(paymentSummary(t.asstCtx1, TODAY, db)).rejects.toThrow(ForbiddenError);
  });
});
