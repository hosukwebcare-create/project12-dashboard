import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/db/client";
import { auditLogs, shiftSlots, workLogs } from "@/db/schema";
import { ForbiddenError, ValidationError } from "@/lib/errors";
import { applySheetSlotPreset, clockIn, clockOut, confirmWorkLog, dailyWorkLogs, listShiftSlots, listStaff, monthlySummary, myWorkClock, myWorkLog, myWorkProfile, patchStaffProfile, patchWorkLog, saveWorkLog, upsertShiftSlot, upsertStaffProfile, workDay } from "@/modules/worklog/repo";
import { seedTwoBranches } from "./helpers";
import { resetDb } from "./setup";

async function seedSlots() {
  const t = await seedTwoBranches();
  await upsertShiftSlot(t.mgrCtx1, { key: "t1", label: "1타임", startTime: "09:00", endTime: "09:30", minutes: 30, weekend: false, sort: 1, active: true });
  await upsertShiftSlot(t.mgrCtx1, { key: "t2", label: "2타임", startTime: "09:30", endTime: "10:30", minutes: 60, weekend: false, sort: 2, active: true });
  await upsertShiftSlot(t.mgrCtx1, { key: "w1", label: "일1타임", startTime: "10:00", endTime: "13:00", minutes: 180, weekend: true, sort: 3, active: true });
  await upsertStaffProfile(t.mgrCtx1, { userId: t.users.asst1.id, employmentType: "주간조교", hourlyRate: 10000, workDays: "월~수", direct: true });
  return t;
}

describe("근무 타임 설정", () => {
  beforeEach(resetDb);

  it("지점장만 타임을 만들고, 키는 지점 안에서 유일하다", async () => {
    const t = await seedSlots();
    expect((await listShiftSlots(t.asstCtx1)).map((s) => s.key)).toEqual(["t1", "t2", "w1"]);
    expect(await listShiftSlots(t.mgrCtx2)).toEqual([]);
    await expect(upsertShiftSlot(t.asstCtx1, { key: "x", label: "x", startTime: "09:00", endTime: "10:00", minutes: 60, weekend: false, sort: 9, active: true })).rejects.toThrow(ForbiddenError);
    await expect(upsertShiftSlot(t.mgrCtx1, { key: "t1", label: "중복", startTime: "09:00", endTime: "10:00", minutes: 60, weekend: false, sort: 9, active: true })).rejects.toThrow(ValidationError);
  });
});

describe("시트 타임표", () => {
  beforeEach(resetDb);

  it("시트 타임표를 넣으면 근무 형태별 타임이 생기고 평일 공통 타임은 쉬게 된다. 지난 기록의 시간은 그대로다", async () => {
    const t = await seedSlots();
    await saveWorkLog(t.asstCtx1, { date: "2026-09-03", slotKeys: ["t1", "t2"], overtimeX100: 0, overtimeReason: null, note: null });
    await expect(applySheetSlotPreset(t.asstCtx1)).rejects.toThrow(ForbiddenError);

    expect(await applySheetSlotPreset(t.mgrCtx1)).toEqual({ added: 11, retired: 2, fixed: 0, recomputed: 0 });
    const active = await listShiftSlots(t.mgrCtx1);
    // 일요일 타임(w1)은 평일 타임이 아니므로 그대로 남는다. 야간조교 타임은 만들지 않는다
    expect(active.map((s) => s.key)).toEqual(["w1", "d1", "d2", "d3", "d4", "d5", "d6", "d7", "dsun1", "dsun2", "c1", "m1"]);
    expect(active.filter((s) => s.audience === "주간조교" && !s.weekend).map((s) => s.minutes)).toEqual([60, 15, 15, 15, 15, 15, 15]);
    expect(active.find((s) => s.key === "m1")).toMatchObject({ audience: "원장", minutes: 360, hours: 600, startTime: "16:00" });
    // 다시 눌러도 같다
    expect(await applySheetSlotPreset(t.mgrCtx1)).toEqual({ added: 0, retired: 0, fixed: 0, recomputed: 0 });
    // 다른 지점은 건드리지 않는다
    expect(await listShiftSlots(t.mgrCtx2)).toEqual([]);

    // 쉬게 된 타임으로 적어 둔 지난 근무를 메모만 고쳐 다시 저장해도 시간이 사라지지 않는다
    await saveWorkLog(t.asstCtx1, { date: "2026-09-03", slotKeys: ["t1", "t2"], overtimeX100: 0, overtimeReason: null, note: "메모 추가" });
    expect(await myWorkLog(t.asstCtx1, "2026-09-03")).toMatchObject({ hoursX100: 150, note: "메모 추가" });
  });

  it("주간조교가 평일을 다 체크하면 시트와 같은 2.5시간이 된다. 야간조교 타임은 쉬게 둔다", async () => {
    const t = await seedSlots();
    // 없어진 형태라 새로 만들 수는 없다
    await expect(upsertShiftSlot(t.mgrCtx1, { key: "n1", label: "1타임", startTime: "", endTime: "", minutes: 10, weekend: false, audience: "야간조교", sort: 20, active: true })).rejects.toThrow(/근무 형태/);
    // 예전에 넣어 둔 야간조교 타임
    await db.insert(shiftSlots).values({ branchId: t.b1.id, key: "n2", label: "2타임", startTime: "", endTime: "", hours: 17, minutes: 10, weekend: false, audience: "야간조교", sort: 21, active: true });
    const r = await applySheetSlotPreset(t.mgrCtx1);
    expect(r.retired).toBe(3); // 평일 공통 2개 + 야간조교 1개
    expect((await listShiftSlots(t.mgrCtx1)).some((s) => s.audience === "야간조교")).toBe(false);
    await saveWorkLog(t.asstCtx1, { date: "2026-09-04", slotKeys: ["d1", "d2", "d3", "d4", "d5", "d6", "d7"], overtimeX100: 0, overtimeReason: null, note: null });
    expect(await myWorkLog(t.asstCtx1, "2026-09-04")).toMatchObject({ hoursX100: 250 });
    // 일요일은 일1·일2타임으로 1시간
    await saveWorkLog(t.asstCtx1, { date: "2026-09-06", slotKeys: ["dsun1", "dsun2"], overtimeX100: 0, overtimeReason: null, note: null });
    expect(await myWorkLog(t.asstCtx1, "2026-09-06")).toMatchObject({ hoursX100: 100 });
  });

  it("먼저 넣었던 직군 타임은 시트 값으로 고치고, 그 타임으로 적은 근무 기록도 다시 계산한다", async () => {
    const t = await seedSlots();
    // 처음 만든 직군 타임: 시작~끝 길이를 그대로 인정 시간으로 써서 조교 7.17시간이었다
    await db.insert(shiftSlots).values([
      { branchId: t.b1.id, key: "asst", label: "조교 근무", startTime: "07:50", endTime: "15:00", hours: 717, minutes: null, weekend: false, audience: null, sort: 10, active: true },
      { branchId: t.b1.id, key: "mgr", label: "원장 근무", startTime: "16:00", endTime: "23:00", hours: 700, minutes: null, weekend: false, audience: null, sort: 11, active: true },
    ]);
    await saveWorkLog(t.asstCtx1, { date: "2026-09-08", slotKeys: ["asst"], overtimeX100: 0, overtimeReason: null, note: null });
    expect(await myWorkLog(t.asstCtx1, "2026-09-08")).toMatchObject({ hoursX100: 717 });
    // 본사가 확인한 날은 손대지 않는다
    await saveWorkLog(t.asstCtx1, { date: "2026-09-09", slotKeys: ["asst"], overtimeX100: 0, overtimeReason: null, note: null });
    const confirmed = await myWorkLog(t.asstCtx1, "2026-09-09");
    await confirmWorkLog(t.hqCtx1, confirmed!.id);

    expect(await applySheetSlotPreset(t.mgrCtx1)).toEqual({ added: 11, retired: 2, fixed: 2, recomputed: 1 });
    const all = await listShiftSlots(t.mgrCtx1, undefined, true);
    expect(all.find((s) => s.key === "asst")).toMatchObject({ minutes: 150, hours: 250, audience: "주간조교", active: false });
    expect(all.find((s) => s.key === "mgr")).toMatchObject({ minutes: 360, hours: 600, audience: "원장", active: false });
    expect(await myWorkLog(t.asstCtx1, "2026-09-08")).toMatchObject({ hoursX100: 250 });
    expect(await myWorkLog(t.asstCtx1, "2026-09-09")).toMatchObject({ hoursX100: 717 });
  });

  it("직군은 근무 형태가 있으면 그것으로, 없으면 계정 역할로 정한다", async () => {
    const t = await seedSlots();
    expect(await myWorkProfile(t.asstCtx1)).toEqual({ employmentType: "주간조교", group: "assistant" });
    expect(await myWorkProfile(t.mentorCtx1)).toEqual({ employmentType: "컨설팅", group: "mentor" });
    expect(await myWorkProfile(t.mgrCtx1)).toEqual({ employmentType: "원장", group: "manager" });
    await upsertStaffProfile(t.mgrCtx1, { userId: t.users.mentor1.id, employmentType: "원장", hourlyRate: null, workDays: null, direct: true });
    expect(await myWorkProfile(t.mentorCtx1)).toEqual({ employmentType: "원장", group: "manager" });
    await saveWorkLog(t.mentorCtx1, { date: "2026-09-03", slotKeys: ["t1"], overtimeX100: 0, overtimeReason: null, note: null });
    expect((await dailyWorkLogs(t.mgrCtx1, "2026-09-03")).map((d) => [d.userName, d.group])).toEqual([["멘토1", "manager"]]);
  });
});

describe("일별 현황 표에서 바로 고치기", () => {
  beforeEach(resetDb);

  it("직원 전원이 줄로 나오고, 기록이 없는 사람도 빠지지 않는다", async () => {
    const t = await seedSlots();
    await saveWorkLog(t.asstCtx1, { date: "2026-09-03", slotKeys: ["t1"], overtimeX100: 0, overtimeReason: null, note: null });
    const rows = await workDay(t.mgrCtx1, "2026-09-03");
    expect(rows.map((r) => [r.name, r.group, r.log ? r.log.hoursX100 : null]).sort()).toEqual([
      ["멘토1", "mentor", null],
      ["조교1", "assistant", 50],
      ["지점장1", "manager", null],
    ]);
    await expect(workDay(t.asstCtx1, "2026-09-03")).rejects.toThrow(ForbiddenError);
  });

  it("타임 체크·초과근무를 칸 하나씩 고쳐도 나머지(메모)는 그대로다", async () => {
    const t = await seedSlots();
    await saveWorkLog(t.asstCtx1, { date: "2026-09-03", slotKeys: ["t1"], overtimeX100: 0, overtimeReason: null, note: "메모" });
    let log = await patchWorkLog(t.mgrCtx1, { userId: t.users.asst1.id, date: "2026-09-03", slotKeys: ["t1", "t2"] });
    expect(log).toMatchObject({ slotKeys: ["t1", "t2"], hoursX100: 150, note: "메모" });
    log = await patchWorkLog(t.mgrCtx1, { userId: t.users.asst1.id, date: "2026-09-03", overtimeX100: 30, overtimeReason: "커피머신" });
    expect(log).toMatchObject({ slotKeys: ["t1", "t2"], overtimeX100: 30, overtimeReason: "커피머신", note: "메모" });
    await expect(patchWorkLog(t.mgrCtx1, { userId: t.users.asst1.id, date: "2026-09-03", overtimeX100: 30, overtimeReason: "" })).rejects.toThrow(/사유/);
    // 기록이 없던 사람도 표에서 바로 만든다
    log = await patchWorkLog(t.mgrCtx1, { userId: t.users.mentor1.id, date: "2026-09-03", slotKeys: ["t2"] });
    expect(log).toMatchObject({ hoursX100: 100 });
    await expect(patchWorkLog(t.asstCtx1, { userId: t.users.asst1.id, date: "2026-09-03", slotKeys: [] })).rejects.toThrow(ForbiddenError);
  });

  it("근무 형태·요일·시급을 한 칸씩 고친다. 청소조교는 따로 묶이고, 없어진 야간조교는 고를 수 없다", async () => {
    const t = await seedSlots();
    await patchStaffProfile(t.mgrCtx1, t.users.asst1.id, { employmentType: "청소조교" });
    let me = (await listStaff(t.mgrCtx1)).find((s) => s.userId === t.users.asst1.id)!;
    expect(me).toMatchObject({ employmentType: "청소조교", group: "cleaner", hourlyRate: 10000, workDays: "월~수" });
    await patchStaffProfile(t.mgrCtx1, t.users.asst1.id, { workDays: "목~일" });
    await patchStaffProfile(t.mgrCtx1, t.users.asst1.id, { hourlyRate: 10500 });
    me = (await listStaff(t.mgrCtx1)).find((s) => s.userId === t.users.asst1.id)!;
    expect(me).toMatchObject({ employmentType: "청소조교", workDays: "목~일", hourlyRate: 10500 });
    await expect(patchStaffProfile(t.mgrCtx1, t.users.asst1.id, { employmentType: "야간조교" })).rejects.toThrow(/근무 형태/);
    await expect(patchStaffProfile(t.asstCtx1, t.users.asst1.id, { workDays: "월" })).rejects.toThrow(ForbiddenError);
  });
});

describe("일별 현황 표 점검에서 고친 것", () => {
  beforeEach(resetDb);

  it("시트에서 옮긴 사유 없는 초과근무가 있는 날도 타임 체크를 고칠 수 있다. 초과근무를 바꿀 때만 사유가 필요하다", async () => {
    const t = await seedSlots();
    await db.insert(workLogs).values({ branchId: t.b1.id, userId: t.users.asst1.id, date: "2026-09-03", slotKeys: ["t1"], hoursX100: 50, overtimeX100: 50, overtimeReason: null });
    const log = await patchWorkLog(t.mgrCtx1, { userId: t.users.asst1.id, date: "2026-09-03", slotKeys: ["t1", "t2"] });
    expect(log).toMatchObject({ slotKeys: ["t1", "t2"], hoursX100: 150, overtimeX100: 50, overtimeReason: null });
    // 조교가 자기 화면에서 초과근무 칸을 그대로 두고 저장해도 된다
    await saveWorkLog(t.asstCtx1, { date: "2026-09-03", slotKeys: ["t1"], overtimeX100: 50, overtimeReason: null, note: "메모" });
    await expect(patchWorkLog(t.mgrCtx1, { userId: t.users.asst1.id, date: "2026-09-03", overtimeX100: 100 })).rejects.toThrow(/사유/);
  });

  it("체크를 다 풀면 그날 기록이 지워지고, 메모만 있는 날은 남기되 근무일로 세지 않는다", async () => {
    const t = await seedSlots();
    const asst = t.users.asst1.id;
    await patchWorkLog(t.mgrCtx1, { userId: asst, date: "2026-09-03", slotKeys: ["t1"] });
    expect(await patchWorkLog(t.mgrCtx1, { userId: asst, date: "2026-09-03", slotKeys: [] })).toBeNull();
    expect(await myWorkLog(t.asstCtx1, "2026-09-03")).toBeNull();
    expect(await saveWorkLog(t.asstCtx1, { date: "2026-09-04", slotKeys: [], overtimeX100: 0, overtimeReason: null, note: "병원" })).not.toBeNull();
    await saveWorkLog(t.asstCtx1, { date: "2026-09-05", slotKeys: ["t1"], overtimeX100: 0, overtimeReason: null, note: null });
    const row = (await monthlySummary(t.mgrCtx1, "2026-09")).find((r) => r.userId === asst)!;
    expect(row).toMatchObject({ days: 1, hoursX100: 50 });
    // 출근만 누른 날은 체크를 풀어도 남는다(시계가 잰 기록)
    await clockIn(t.asstCtx1, "2026-09-06", new Date("2026-09-06T09:00:00+09:00"));
    await saveWorkLog(t.asstCtx1, { date: "2026-09-06", slotKeys: [], overtimeX100: 0, overtimeReason: null, note: null });
    expect(await myWorkLog(t.asstCtx1, "2026-09-06")).not.toBeNull();
  });

  it("근무 형태·시급·근무 요일을 바꾸면 바뀐 칸만 이전 값과 함께 감사 로그에 남는다", async () => {
    const t = await seedSlots();
    const staffAudit = () => db.select().from(auditLogs).where(eq(auditLogs.entity, "staff_profile"));
    const before = (await staffAudit()).length;
    await patchStaffProfile(t.mgrCtx1, t.users.asst1.id, { hourlyRate: 10500 });
    const rows = await staffAudit();
    expect(rows).toHaveLength(before + 1);
    const last = rows.find((r) => r.action === "update")!;
    expect(last).toMatchObject({ entityId: t.users.asst1.id, actorId: t.users.mgr1.id, before: { hourlyRate: 10000 }, after: { hourlyRate: 10500 } });
    // 같은 값으로 다시 저장하면 남기지 않는다
    await patchStaffProfile(t.mgrCtx1, t.users.asst1.id, { hourlyRate: 10500 });
    expect(await staffAudit()).toHaveLength(before + 1);
  });
});

describe("근무일지", () => {
  beforeEach(resetDb);

  it("조교가 자기 근무를 저장하면 시간이 계산되고, 초과근무는 사유가 필요하다", async () => {
    const t = await seedSlots();
    await saveWorkLog(t.asstCtx1, { date: "2026-09-03", slotKeys: ["t1", "t2"], overtimeX100: 0, overtimeReason: null, note: null });
    const mine = await myWorkLog(t.asstCtx1, "2026-09-03");
    expect(mine).toMatchObject({ slotKeys: ["t1", "t2"], hoursX100: 150, overtimeX100: 0 });
    await expect(saveWorkLog(t.asstCtx1, { date: "2026-09-03", slotKeys: ["t1"], overtimeX100: 81, overtimeReason: "", note: null })).rejects.toThrow(/사유/);
    await saveWorkLog(t.asstCtx1, { date: "2026-09-03", slotKeys: ["t1"], overtimeX100: 81, overtimeReason: "외출 확인, 남자 화장실 정리", note: null });
    expect(await myWorkLog(t.asstCtx1, "2026-09-03")).toMatchObject({ hoursX100: 50, overtimeX100: 81 });
  });

  it("지점장은 다른 직원의 근무를 대신 입력하고 일별 현황을 본다", async () => {
    const t = await seedSlots();
    await saveWorkLog(t.mgrCtx1, { userId: t.users.asst1.id, date: "2026-09-03", slotKeys: ["t2"], overtimeX100: 0, overtimeReason: null, note: "대리 입력" });
    await saveWorkLog(t.mentorCtx1, { date: "2026-09-03", slotKeys: ["t1"], overtimeX100: 0, overtimeReason: null, note: null });
    const day = await dailyWorkLogs(t.mgrCtx1, "2026-09-03");
    expect(day.map((d) => [d.userName, d.hoursX100])).toEqual([
      ["멘토1", 50],
      ["조교1", 100],
    ]);
    // 조교는 남의 근무를 입력할 수 없다
    await expect(saveWorkLog(t.asstCtx1, { userId: t.users.mentor1.id, date: "2026-09-03", slotKeys: ["t1"], overtimeX100: 0, overtimeReason: null, note: null })).rejects.toThrow(ForbiddenError);
  });

  it("본사 확인 후에는 잠기고, 월 집계에 확인 시간·예상 급여가 나온다", async () => {
    const t = await seedSlots();
    const id = (await saveWorkLog(t.asstCtx1, { date: "2026-09-03", slotKeys: ["t1", "t2"], overtimeX100: 50, overtimeReason: "마감 정리", note: null }))!;
    await saveWorkLog(t.asstCtx1, { date: "2026-09-04", slotKeys: ["t2"], overtimeX100: 0, overtimeReason: null, note: null });
    await expect(confirmWorkLog(t.mgrCtx1, id)).rejects.toThrow(ForbiddenError);
    await confirmWorkLog(t.hqCtx1, id);
    await expect(saveWorkLog(t.asstCtx1, { date: "2026-09-03", slotKeys: ["t1"], overtimeX100: 0, overtimeReason: null, note: null })).rejects.toThrow(/확인/);
    const sum = await monthlySummary(t.mgrCtx1, "2026-09");
    const row = sum.find((r) => r.userId === t.users.asst1.id)!;
    expect(row).toMatchObject({ userName: "조교1", employmentType: "주간조교", days: 2, hoursX100: 250, overtimeX100: 50, confirmedX100: 200, hourlyRate: 10000, estimatedPay: 30000 });
    // 날짜별 총 근무시간(시트의 근무통계): 근무시간 + 초과, 본사 확인 여부
    expect(row.byDate).toEqual({ "2026-09-03": { x100: 200, confirmed: true }, "2026-09-04": { x100: 100, confirmed: false } });
    await expect(monthlySummary(t.asstCtx1, "2026-09")).rejects.toThrow(ForbiddenError);
  });
});

describe("출퇴근 시계", () => {
  beforeEach(resetDb);

  const D = "2026-09-10";
  const at = (h: number, m = 0) => new Date(`${D}T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00+09:00`);

  it("출근하면 시작 시각이 남고, 퇴근하면 그 사이가 인정 시간이 된다", async () => {
    const t = await seedSlots();

    let s = (await myWorkClock(t.asstCtx1, D))!;
    expect(s).toMatchObject({ clockInAt: null, clockOutAt: null, hoursX100: 0 });
    expect(s.targetHoursX100).toBe(800); // 설정 전에는 8시간

    await clockIn(t.asstCtx1, D, at(9, 3));
    s = (await myWorkClock(t.asstCtx1, D))!;
    expect(s.clockInAt).toBe(at(9, 3).toISOString());
    expect(s.clockOutAt).toBeNull();

    await clockOut(t.asstCtx1, D, at(18, 12));
    s = (await myWorkClock(t.asstCtx1, D))!;
    expect(s.clockOutAt).toBe(at(18, 12).toISOString());
    expect(s.hoursX100).toBe(915); // 9시간 9분
  });

  it("두 번 눌러도 시작 시각이 밀리지 않고, 퇴근을 두 번 눌러도 시간이 늘지 않는다", async () => {
    const t = await seedSlots();
    await clockIn(t.asstCtx1, D, at(9));
    await clockIn(t.asstCtx1, D, at(11));
    expect((await myWorkClock(t.asstCtx1, D))!.clockInAt).toBe(at(9).toISOString());

    await clockOut(t.asstCtx1, D, at(17));
    await clockOut(t.asstCtx1, D, at(19));
    expect((await myWorkClock(t.asstCtx1, D))!.hoursX100).toBe(800);
  });

  it("실수로 퇴근을 눌렀다면 다시 출근해도 처음 출근 시각이 남는다", async () => {
    const t = await seedSlots();
    await clockIn(t.asstCtx1, D, at(9));
    await clockOut(t.asstCtx1, D, at(12));
    await clockIn(t.asstCtx1, D, at(12, 1));
    const s = (await myWorkClock(t.asstCtx1, D))!;
    expect(s.clockInAt).toBe(at(9).toISOString());
    expect(s.clockOutAt).toBeNull();
    await clockOut(t.asstCtx1, D, at(18));
    expect((await myWorkClock(t.asstCtx1, D))!.hoursX100).toBe(900);
  });

  it("출근하지 않고 퇴근할 수 없다", async () => {
    const t = await seedTwoBranches();
    await expect(clockOut(t.asstCtx1, D, at(18))).rejects.toThrow(/출근을 먼저/);
  });

  it("급여 기준은 타임이다: 타임을 체크한 날은 출퇴근으로 9시간을 찍어도 타임 시간이 인정 시간이다", async () => {
    const t = await seedSlots();
    // 출근 → 타임 체크 → 퇴근 (현장의 보통 순서)
    await clockIn(t.asstCtx1, D, at(9));
    await saveWorkLog(t.asstCtx1, { date: D, slotKeys: ["t1", "t2"], overtimeX100: 0, overtimeReason: null, note: null });
    expect(await clockOut(t.asstCtx1, D, at(18))).toBe(150);
    const s = (await myWorkClock(t.asstCtx1, D))!;
    expect(s.hoursX100).toBe(150);
    expect(s.clockOutAt).toBe(at(18).toISOString()); // 출퇴근 시각은 증빙으로 남는다
    // 퇴근한 뒤에 타임을 고쳐도 타임 시간을 따른다
    await saveWorkLog(t.asstCtx1, { date: D, slotKeys: ["t1"], overtimeX100: 0, overtimeReason: null, note: null });
    expect((await myWorkLog(t.asstCtx1, D))!.hoursX100).toBe(50);
    // 타임을 다 풀면 출퇴근으로 잰 시간으로 돌아간다
    await saveWorkLog(t.asstCtx1, { date: D, slotKeys: [], overtimeX100: 0, overtimeReason: null, note: null });
    expect((await myWorkLog(t.asstCtx1, D))!.hoursX100).toBe(900);
  });

  it("본사 확인이 끝난 날은 출퇴근을 고칠 수 없다", async () => {
    const t = await seedSlots();
    await clockIn(t.asstCtx1, D, at(9));
    await clockOut(t.asstCtx1, D, at(18));
    const [row] = await dailyWorkLogs(t.mgrCtx1, D);
    await confirmWorkLog(t.hqCtx1, row.id);
    await expect(clockIn(t.asstCtx1, D, at(19))).rejects.toThrow(/본사 확인/);
    expect((await myWorkClock(t.asstCtx1, D))!.locked).toBe(true);
  });

  it("이번 주 누적·연장·목표를 함께 준다", async () => {
    const t = await seedSlots();
    // 지난 이틀치 기록 (같은 주)
    const monday = "2026-09-07";
    await clockIn(t.asstCtx1, monday, new Date(`${monday}T09:00:00+09:00`));
    await clockOut(t.asstCtx1, monday, new Date(`${monday}T14:00:00+09:00`));
    await saveWorkLog(t.asstCtx1, { date: "2026-09-08", slotKeys: ["t2"], overtimeX100: 50, overtimeReason: "정리", note: null });

    const s = (await myWorkClock(t.asstCtx1, "2026-09-10"))!;
    expect(s.week).toMatchObject({ startDate: monday, endDate: "2026-09-13", workedX100: 600, overtimeX100: 50 });
    expect(s.week.targetX100).toBe(4000); // 하루 8시간 × 5
    expect(s.userName).toBeTruthy();
    expect(s.employmentType).toBe("주간조교");
  });

  it("주 소정근로시간을 따로 정하면 그 값이 기준이 된다", async () => {
    const t = await seedTwoBranches();
    await upsertStaffProfile(t.mgrCtx1, { userId: t.users.asst1.id, employmentType: "주간조교", hourlyRate: null, workDays: null, direct: true, targetHoursX100: 500, weeklyTargetHoursX100: 2000 });
    const s = (await myWorkClock(t.asstCtx1, D))!;
    expect(s.targetHoursX100).toBe(500);
    expect(s.week.targetX100).toBe(2000);
    await expect(
      upsertStaffProfile(t.mgrCtx1, { userId: t.users.asst1.id, employmentType: "주간조교", hourlyRate: null, workDays: null, direct: true, weeklyTargetHoursX100: 20000 }),
    ).rejects.toThrow(/0~168시간/);
  });

  it("지점에 소속되지 않은 본사 관리자는 출퇴근 카드를 받지 않는다", async () => {
    const t = await seedTwoBranches();
    expect(await myWorkClock(t.hqCtx1, D)).toBeNull();
    await expect(clockIn(t.hqCtx1, D)).rejects.toThrow(/지점 소속/);
  });

  it("지점장이 정한 하루 근무 예정 시간이 게이지 목표가 된다", async () => {
    const t = await seedTwoBranches();
    await upsertStaffProfile(t.mgrCtx1, { userId: t.users.asst1.id, employmentType: "주간조교", hourlyRate: null, workDays: null, direct: true, targetHoursX100: 450 });
    expect((await myWorkClock(t.asstCtx1, D))!.targetHoursX100).toBe(450);
    await expect(
      upsertStaffProfile(t.mgrCtx1, { userId: t.users.asst1.id, employmentType: "주간조교", hourlyRate: null, workDays: null, direct: true, targetHoursX100: 3000 }),
    ).rejects.toThrow(/0~24시간/);
  });
});

describe("근무시간 부풀리기 방지", () => {
  beforeEach(resetDb);
  const D = "2026-09-09"; // 수요일
  const at = (h: number, m = 0, day = D) => new Date(`${day}T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00+09:00`);

  it("같은 타임을 여러 번 보내도 한 번만 센다", async () => {
    const t = await seedSlots();
    await saveWorkLog(t.asstCtx1, { date: D, slotKeys: ["t2", "t2", "t2", "t2"], overtimeX100: 0, overtimeReason: null, note: null });
    const log = (await myWorkLog(t.asstCtx1, D))!;
    expect(log.slotKeys).toEqual(["t2"]);
    expect(log.hoursX100).toBe(100);
  });

  it("직원은 자기 근무 형태의 타임만 체크할 수 있고, 없는 타임은 거부한다. 지점장은 남의 근무에 어느 타임이든 넣을 수 있다", async () => {
    const t = await seedSlots();
    await upsertShiftSlot(t.mgrCtx1, { key: "boss", label: "원장 타임", startTime: "16:00", endTime: "23:00", minutes: 360, weekend: false, audience: "원장", sort: 9, active: true });
    await expect(saveWorkLog(t.asstCtx1, { date: D, slotKeys: ["t1", "boss"], overtimeX100: 0, overtimeReason: null, note: null })).rejects.toThrow(/내 근무 형태의 타임만/);
    await expect(saveWorkLog(t.asstCtx1, { date: D, slotKeys: ["nope"], overtimeX100: 0, overtimeReason: null, note: null })).rejects.toThrow(/없는 타임/);
    await saveWorkLog(t.mgrCtx1, { userId: t.users.asst1.id, date: D, slotKeys: ["t1", "boss"], overtimeX100: 0, overtimeReason: null, note: null });
    // 지점장이 넣어 둔 칸은 본인이 다시 저장해도 남는다(화면에도 보인다)
    await saveWorkLog(t.asstCtx1, { date: D, slotKeys: ["t1", "boss"], overtimeX100: 0, overtimeReason: null, note: "메모" });
    expect((await myWorkLog(t.asstCtx1, D))!.slotKeys).toEqual(["t1", "boss"]);
  });

  it("초과근무는 하루 12시간까지", async () => {
    const t = await seedSlots();
    await expect(saveWorkLog(t.asstCtx1, { date: D, slotKeys: ["t1"], overtimeX100: 1300, overtimeReason: "정리", note: null })).rejects.toThrow(/12시간/);
  });

  it("출근은 오늘 날짜에만 누를 수 있다 — 지난 날을 다시 열어 며칠을 근무로 만들 수 없다", async () => {
    const t = await seedSlots();
    await expect(clockIn(t.asstCtx1, "2026-09-01", at(9))).rejects.toThrow(/오늘 날짜에만/);
  });

  it(`퇴근 후 30분 안에만 다시 출근으로 되돌릴 수 있다`, async () => {
    const t = await seedSlots();
    await clockIn(t.asstCtx1, D, at(9));
    await clockOut(t.asstCtx1, D, at(12));
    await expect(clockIn(t.asstCtx1, D, at(15))).rejects.toThrow(/이미 퇴근한 날/);
    expect((await myWorkClock(t.asstCtx1, D))!.hoursX100).toBe(300);
    await clockIn(t.asstCtx1, D, at(12, 20));
    expect((await myWorkClock(t.asstCtx1, D))!.clockOutAt).toBeNull();
  });

  it("지점장은 자기 시급과 다른 지점장의 시급을 정할 수 없다", async () => {
    const t = await seedSlots();
    await expect(upsertStaffProfile(t.mgrCtx1, { userId: t.users.mgr1.id, employmentType: "원장", hourlyRate: 99999, workDays: null, direct: true })).rejects.toThrow(/본사에서/);
    // 시급을 그대로 두고 다른 칸을 고치는 것은 된다
    await upsertStaffProfile(t.mgrCtx1, { userId: t.users.mgr1.id, employmentType: "원장", hourlyRate: null, workDays: "월~금", direct: true });
    await upsertStaffProfile(t.hqCtx1, { userId: t.users.mgr1.id, employmentType: "원장", hourlyRate: 15000, workDays: "월~금", direct: true });
    // 조교 시급은 지점장이 정한다
    await upsertStaffProfile(t.mgrCtx1, { userId: t.users.asst1.id, employmentType: "주간조교", hourlyRate: 11000, workDays: null, direct: true });
  });
});

describe("근무시간 정확도", () => {
  beforeEach(resetDb);
  const D = "2026-09-09"; // 수요일
  const NEXT = "2026-09-10";
  const at = (h: number, m = 0, day = D) => new Date(`${day}T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00+09:00`);

  it("퇴근을 누르지 않고 16시간이 지나면, 뒤늦은 퇴근으로 하루를 통째로 근무시간으로 만들 수 없다", async () => {
    const t = await seedSlots();
    await clockIn(t.asstCtx1, D, at(16));
    await expect(clockOut(t.asstCtx1, D, at(15, 55, NEXT))).rejects.toThrow(/16시간/);
    const log = (await myWorkLog(t.asstCtx1, D))!;
    expect(log.clockOutAt).toBeNull();
    expect(log.hoursX100).toBe(0);
  });

  it("자정을 넘겨 일한 사람은 다음 날 화면에서도 근무 중으로 보이고 퇴근할 수 있다", async () => {
    const t = await seedSlots();
    await clockIn(t.asstCtx1, D, at(22));
    const s = (await myWorkClock(t.asstCtx1, NEXT, db, at(1, 0, NEXT)))!;
    expect(s.date).toBe(D); // 어제 열어 둔 출근을 이어서 보여 준다
    expect(s.clockInAt).toBe(at(22).toISOString());
    expect(s.clockOutAt).toBeNull();
    expect(await clockOut(t.asstCtx1, s.date, at(2, 0, NEXT))).toBe(400);
    // 퇴근한 뒤에는 오늘 날짜의 빈 카드로 돌아간다
    expect((await myWorkClock(t.asstCtx1, NEXT, db, at(2, 5, NEXT)))!).toMatchObject({ date: NEXT, clockInAt: null });
    // 16시간이 넘은 어제 출근은 이어 보여 주지 않는다 (퇴근을 잊은 것)
    await clockIn(t.asstCtx1, NEXT, at(8, 0, NEXT));
    expect((await myWorkClock(t.asstCtx1, "2026-09-11", db, at(9, 0, "2026-09-11")))!).toMatchObject({ date: "2026-09-11", clockInAt: null });
  });

  it("타임 체크 없이 출퇴근만 찍은 날은 잰 시간이 인정 시간이고, 타임을 체크하면 타임 시간으로 바뀐다", async () => {
    const t = await seedSlots();
    await clockIn(t.asstCtx1, D, at(9));
    await clockOut(t.asstCtx1, D, at(23, 50)); // 퇴근을 늦게 눌러 14.83시간이 됐다
    expect((await myWorkLog(t.asstCtx1, D))!.hoursX100).toBe(1483);
    // 초과근무만 적는다 — 타임 체크는 그대로이므로 시간도 그대로
    await patchWorkLog(t.mgrCtx1, { userId: t.users.asst1.id, date: D, overtimeX100: 50, overtimeReason: "행사" });
    expect((await myWorkLog(t.asstCtx1, D))!.hoursX100).toBe(1483);
    // 지점장이 실제 맡은 타임을 체크하면 그 타임 시간으로 바로잡힌다
    await patchWorkLog(t.mgrCtx1, { userId: t.users.asst1.id, date: D, slotKeys: ["t1", "t2"] });
    expect((await myWorkLog(t.asstCtx1, D))!).toMatchObject({ hoursX100: 150, overtimeX100: 50 });
  });

  it("시급을 올려도 지난 달 예상 급여는 바뀌지 않는다. 지난 달 시급은 그 달에서 고친다", async () => {
    const t = await seedSlots(); // 조교1 시급 10,000 (처음부터)
    const log = (date: string) => saveWorkLog(t.asstCtx1, { date, slotKeys: ["t2"], overtimeX100: 0, overtimeReason: null, note: null }); // 1시간
    await log("2026-08-12");
    await log("2026-09-09");
    await log("2026-10-07");
    const pay = async (m: string) => (await monthlySummary(t.mgrCtx1, m))[0];

    // 9월부터 12,000
    await patchStaffProfile(t.mgrCtx1, t.users.asst1.id, { hourlyRate: 12000 }, undefined, "2026-09");
    expect(await pay("2026-08")).toMatchObject({ hourlyRate: 10000, estimatedPay: 10000 });
    expect(await pay("2026-09")).toMatchObject({ hourlyRate: 12000, estimatedPay: 12000 });
    expect(await pay("2026-10")).toMatchObject({ hourlyRate: 12000, estimatedPay: 12000 });
    expect((await listStaff(t.mgrCtx1)).find((x) => x.userId === t.users.asst1.id)!.hourlyRate).toBe(12000);

    // 8월 시급이 사실은 9,000 이었다: 8월에서 고친다. 9월 이후는 그대로
    await patchStaffProfile(t.mgrCtx1, t.users.asst1.id, { hourlyRate: 9000 }, undefined, "2026-08");
    expect(await pay("2026-08")).toMatchObject({ hourlyRate: 9000, estimatedPay: 9000 });
    expect(await pay("2026-09")).toMatchObject({ estimatedPay: 12000 });
    expect((await listStaff(t.mgrCtx1)).find((x) => x.userId === t.users.asst1.id)!.hourlyRate).toBe(12000); // 최신 시급은 그대로
    // 8월 화면에서 지금 시급과 같은 값(12,000)으로 고쳐도 저장된다
    await patchStaffProfile(t.mgrCtx1, t.users.asst1.id, { hourlyRate: 12000 }, undefined, "2026-08");
    expect(await pay("2026-08")).toMatchObject({ estimatedPay: 12000 });
    // 이력이 시작되기 전의 달(7월)은 가장 이른 시급을 쓴다
    await log("2026-07-08");
    expect((await pay("2026-07")).estimatedPay).toBe(10000);
  });

  it("타임의 인정 시간을 바꾼 뒤 지난 근무에 메모·초과근무만 고쳐도 그날 인정 시간은 바뀌지 않는다", async () => {
    const t = await seedSlots();
    await saveWorkLog(t.asstCtx1, { date: D, slotKeys: ["t1", "t2"], overtimeX100: 0, overtimeReason: null, note: null });
    expect((await myWorkLog(t.asstCtx1, D))!.hoursX100).toBe(150);
    const t2 = (await listShiftSlots(t.mgrCtx1)).find((s) => s.key === "t2")!;
    await upsertShiftSlot(t.mgrCtx1, { id: t2.id, key: "t2", label: "2타임", startTime: "09:30", endTime: "11:00", minutes: 90, weekend: false, sort: 2, active: true });

    await patchWorkLog(t.mgrCtx1, { userId: t.users.asst1.id, date: D, overtimeX100: 25, overtimeReason: "정리" });
    await saveWorkLog(t.asstCtx1, { date: D, slotKeys: ["t2", "t1"], overtimeX100: 25, overtimeReason: "정리", note: "메모" });
    expect((await myWorkLog(t.asstCtx1, D))!).toMatchObject({ hoursX100: 150, note: "메모" });
    // 체크를 실제로 바꾸면 지금 설정으로 다시 계산한다
    await saveWorkLog(t.asstCtx1, { date: D, slotKeys: ["t2"], overtimeX100: 25, overtimeReason: "정리", note: "메모" });
    expect((await myWorkLog(t.asstCtx1, D))!.hoursX100).toBe(150); // 90분
  });

  it("근무 기록이 가리키는 타임은 키를 바꿀 수 없다 (기록이 고아가 된다). 이름·시간은 바꿀 수 있다", async () => {
    const t = await seedSlots();
    await saveWorkLog(t.asstCtx1, { date: D, slotKeys: ["t1"], overtimeX100: 0, overtimeReason: null, note: null });
    const slots = await listShiftSlots(t.mgrCtx1);
    const t1 = slots.find((s) => s.key === "t1")!;
    const t2 = slots.find((s) => s.key === "t2")!;
    await expect(upsertShiftSlot(t.mgrCtx1, { id: t1.id, key: "morning", label: "1타임", startTime: "09:00", endTime: "09:30", minutes: 30, weekend: false, sort: 1, active: true })).rejects.toThrow(/근무 기록이 있어/);
    await upsertShiftSlot(t.mgrCtx1, { id: t1.id, key: "t1", label: "아침", startTime: "09:00", endTime: "09:30", minutes: 30, weekend: false, sort: 1, active: true });
    // 아직 아무도 체크하지 않은 타임은 키를 바꿔도 된다
    await upsertShiftSlot(t.mgrCtx1, { id: t2.id, key: "t2b", label: "2타임", startTime: "09:30", endTime: "10:30", minutes: 60, weekend: false, sort: 2, active: true });
    expect((await listShiftSlots(t.mgrCtx1)).map((s) => s.key)).toEqual(["t1", "t2b", "w1"]);
  });

  it("예상 급여는 반 원 단위에서 내려가지 않는다 (0.35시간 × 10,330원 = 3,616원)", async () => {
    const t = await seedSlots();
    await upsertStaffProfile(t.hqCtx1, { userId: t.users.asst1.id, employmentType: "주간조교", hourlyRate: 10330, workDays: "월~수", direct: true }, undefined, "2026-09");
    await saveWorkLog(t.asstCtx1, { date: D, slotKeys: [], overtimeX100: 35, overtimeReason: "정리", note: null });
    const [row] = await monthlySummary(t.mgrCtx1, "2026-09");
    expect(row.estimatedPay).toBe(3616);
  });
});
