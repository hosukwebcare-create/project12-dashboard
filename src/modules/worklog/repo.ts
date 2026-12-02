import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lte, ne, sql } from "drizzle-orm";
import { db as defaultDb, type Db } from "@/db/client";
import { memberships, shiftSlots, staffProfiles, staffRateHistory, users, workLogs, type SlotAudience, type StaffGroup } from "@/db/schema";
import { writeAudit } from "@/lib/audit";
import { MANAGER_ROLES, requireRole, type Ctx } from "@/lib/auth/ctx";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { monthDates } from "@/lib/rules/meals";
import { addDays, toDate, toDateKey, todayKey, weekStart } from "@/lib/rules/week";
import { computeHoursX100, DEFAULT_TARGET_HOURS_X100, elapsedToHoursX100, EMPLOYMENT_TYPES, isEmptyWorkLog, isWorkedDay, LEGACY_SLOT_FIX, minutesToHoursX100, SHEET_SLOT_PRESET, SLOT_AUDIENCES, slotsForAudience, STALE_CLOCK_HOURS, staffGroupOf } from "@/lib/rules/worklog";

export type ShiftSlot = typeof shiftSlots.$inferSelect;
export type ShiftSlotInput = { id?: string; key: string; label: string; startTime: string; endTime: string; minutes: number; weekend: boolean; audience?: SlotAudience | null; sort: number; active: boolean };
export { EMPLOYMENT_TYPES };

export async function listShiftSlots(ctx: Pick<Ctx, "branchId">, db: Db = defaultDb, includeInactive = false): Promise<ShiftSlot[]> {
  const conds = [eq(shiftSlots.branchId, ctx.branchId)];
  if (!includeInactive) conds.push(eq(shiftSlots.active, true));
  return db.select().from(shiftSlots).where(and(...conds)).orderBy(asc(shiftSlots.sort), asc(shiftSlots.key));
}

export async function upsertShiftSlot(ctx: Ctx, input: ShiftSlotInput, db: Db = defaultDb): Promise<string> {
  requireRole(ctx, ...MANAGER_ROLES);
  const key = input.key.trim().toLowerCase();
  if (!/^[a-z0-9_]{1,20}$/.test(key)) throw new ValidationError("타임 키는 영문·숫자 1~20자");
  if (!input.label.trim()) throw new ValidationError("타임 이름을 입력하세요");
  // 시트에 시각이 적힌 타임은 원장 하나뿐이다. 나머지는 이름과 인정 시간만 있으므로 비워 둘 수 있게 한다
  const time = (t: string) => (t.trim() === "" ? "" : t.trim());
  const startTime = time(input.startTime);
  const endTime = time(input.endTime);
  for (const t of [startTime, endTime]) if (t !== "" && !/^\d{2}:\d{2}$/.test(t)) throw new ValidationError("시각은 HH:mm 형식");
  if (!Number.isInteger(input.minutes) || input.minutes < 0 || input.minutes > 1440) throw new ValidationError("인정 시간(분)은 0~1440");
  const conds = [eq(shiftSlots.branchId, ctx.branchId), eq(shiftSlots.key, key)];
  if (input.id) conds.push(ne(shiftSlots.id, input.id));
  const [dup] = await db.select({ id: shiftSlots.id }).from(shiftSlots).where(and(...conds)).limit(1);
  if (dup) throw new ValidationError(`타임 키 '${key}'가 이미 있습니다`);
  if (input.audience && !SLOT_AUDIENCES.includes(input.audience)) throw new ValidationError("근무 형태가 올바르지 않습니다");
  const vals = { key, label: input.label.trim(), startTime, endTime, minutes: input.minutes, hours: minutesToHoursX100(input.minutes), weekend: input.weekend, audience: input.audience ?? null, sort: input.sort, active: input.active };
  if (input.id) {
    const [existing] = await db.select().from(shiftSlots).where(and(eq(shiftSlots.id, input.id), eq(shiftSlots.branchId, ctx.branchId))).limit(1);
    if (!existing) throw new NotFoundError("타임을 찾을 수 없습니다");
    if (existing.key !== key) {
      // 근무 기록은 타임을 키로 가리킨다. 키를 바꾸면 그 기록들이 '없는 타임'이 되어 고칠 수도 없고, 다시 저장하면 시간이 빠진다
      const [used] = await db
        .select({ id: workLogs.id })
        .from(workLogs)
        .where(and(eq(workLogs.branchId, ctx.branchId), sql`${workLogs.slotKeys} @> ${JSON.stringify([existing.key])}::jsonb`))
        .limit(1);
      if (used) throw new ValidationError("이 타임으로 적은 근무 기록이 있어 키를 바꿀 수 없습니다. 이름·시간만 바꾸거나, 이 타임을 쉬게 두고 새 타임을 만드세요");
    }
    await db.update(shiftSlots).set(vals).where(eq(shiftSlots.id, input.id));
    return input.id;
  }
  const [row] = await db.insert(shiftSlots).values({ ...vals, branchId: ctx.branchId }).returning({ id: shiftSlots.id });
  return row.id;
}

/**
 * 동탄점 시트의 타임표를 이 지점에 넣는다. 이미 있는 키는 건드리지 않아 여러 번 눌러도 같다.
 * 처음 만든 직군 타임(asst·mgr·mentor)은 시작~끝 길이를 인정 시간으로 써서 시트보다 길게 잡혔다.
 * 그 키를 가리키는 근무 기록이 있으므로 지우지 않고 시트 값으로 고친 뒤 쉬게 두고, 기록의 시간도 다시 계산한다.
 */
export async function applySheetSlotPreset(ctx: Ctx, db: Db = defaultDb): Promise<{ added: number; retired: number; fixed: number; recomputed: number }> {
  requireRole(ctx, ...MANAGER_ROLES);
  return db.transaction(async (tx) => {
    const existing = await tx.select().from(shiftSlots).where(eq(shiftSlots.branchId, ctx.branchId));
    const keys = new Set(existing.map((s) => s.key));
    const maxSort = existing.reduce((m, s) => Math.max(m, s.sort), 0);
    const fresh = SHEET_SLOT_PRESET.filter((p) => !keys.has(p.key));
    if (fresh.length) {
      await tx.insert(shiftSlots).values(
        fresh.map((p, k) => ({ branchId: ctx.branchId, key: p.key, label: p.label, startTime: p.startTime, endTime: p.endTime, minutes: p.minutes, hours: minutesToHoursX100(p.minutes), weekend: p.sunday, audience: p.audience, sort: maxSort + 1 + k, active: true })),
      );
    }
    const wrong = existing.filter((s) => LEGACY_SLOT_FIX[s.key] !== undefined && s.minutes === null);
    for (const s of wrong) {
      const fix = LEGACY_SLOT_FIX[s.key];
      await tx.update(shiftSlots).set({ minutes: fix.minutes, hours: minutesToHoursX100(fix.minutes), audience: fix.audience, active: false }).where(eq(shiftSlots.id, s.id));
    }
    // 근무 형태 없이 쓰던 평일 타임과 없어진 야간조교 타임은 지우지 않고 '사용 안 함'으로 돌린다 — 지난 근무 기록이 그 키를 가리키고 있다
    const retire = existing.filter((s) => s.active && ((!s.weekend && s.audience === null) || s.audience === "야간조교") && LEGACY_SLOT_FIX[s.key] === undefined);
    if (retire.length) await tx.update(shiftSlots).set({ active: false }).where(inArray(shiftSlots.id, retire.map((s) => s.id)));

    // 길게 잡힌 타임으로 저장된 근무 기록을 시트 값으로 다시 계산한다.
    // 본사 확인이 끝난 날과 출퇴근을 찍은 날은 손대지 않는다 — 그 시간은 시계가 잰 사실이다.
    let recomputed = 0;
    if (wrong.length) {
      const wrongKeys = new Set(wrong.map((s) => s.key));
      const all = await tx.select().from(shiftSlots).where(eq(shiftSlots.branchId, ctx.branchId));
      const specs = all.map((s) => ({ key: s.key, hoursX100: s.hours, minutes: s.minutes, weekend: s.weekend }));
      const logs = await tx.select().from(workLogs).where(eq(workLogs.branchId, ctx.branchId));
      for (const log of logs) {
        if (log.hqConfirmedAt || (log.clockInAt && log.clockOutAt)) continue;
        if (!log.slotKeys.some((k) => wrongKeys.has(k))) continue;
        const next = computeHoursX100(specs, log.slotKeys);
        if (next === log.hoursX100) continue;
        await tx.update(workLogs).set({ hoursX100: next, updatedAt: new Date() }).where(eq(workLogs.id, log.id));
        recomputed += 1;
      }
    }
    await writeAudit(tx, ctx, "shift_slot", ctx.branchId, "update", { retired: retire.map((s) => s.key), fixed: wrong.map((s) => s.key) }, { added: fresh.map((p) => p.key), recomputed });
    return { added: fresh.length, retired: retire.length, fixed: wrong.length, recomputed };
  });
}

export type StaffProfileInput = { userId: string; employmentType: string; hourlyRate: number | null; workDays: string | null; direct: boolean; targetHoursX100?: number | null; weeklyTargetHoursX100?: number | null };

/** 'YYYY-MM' 또는 날짜 → 그 달 1일. 시급은 달 단위로 바뀐다 */
function monthStartOf(v: string): string {
  return `${v.slice(0, 7)}-01`;
}

/**
 * 시급 이력에서 날짜별 시급을 찾는 함수를 만든다. 그날 이전에 시작한 가장 늦은 시급을 쓰고,
 * 이력이 시작되기 전의 날짜에는 가장 이른 시급을 쓴다(이력을 남기기 전부터 일한 사람).
 */
function rateFinder(history: { userId: string; effectiveFrom: string; hourlyRate: number | null }[]) {
  const byUser = new Map<string, { from: string; rate: number | null }[]>();
  for (const h of history) byUser.set(h.userId, [...(byUser.get(h.userId) ?? []), { from: h.effectiveFrom, rate: h.hourlyRate }]);
  for (const list of byUser.values()) list.sort((a, b) => (a.from < b.from ? -1 : 1));
  return (userId: string, date: string): number | null => {
    const list = byUser.get(userId);
    if (!list?.length) return null;
    let hit = list[0];
    for (const h of list) if (h.from <= date) hit = h;
    return hit.rate;
  };
}

/**
 * rateFrom: 시급을 바꿀 때 그 시급이 시작되는 달('YYYY-MM' 또는 날짜). 주지 않으면 이번 달부터다.
 * 그 달 1일부터 적용되고, 그 전의 근무는 예전 시급으로 남는다 — 시급을 올려도 지난 달 급여 자료가 바뀌지 않는다.
 */
export async function upsertStaffProfile(ctx: Ctx, input: StaffProfileInput, db: Db = defaultDb, rateFrom: string = todayKey()): Promise<void> {
  requireRole(ctx, ...MANAGER_ROLES);
  const [ms] = await db.select().from(memberships).where(and(eq(memberships.userId, input.userId), eq(memberships.branchId, ctx.branchId))).limit(1);
  if (!ms) throw new NotFoundError("이 지점 소속 사용자가 아닙니다");
  if (!(EMPLOYMENT_TYPES as readonly string[]).includes(input.employmentType)) {
    // 없어진 형태(야간조교)는 이미 그렇게 적힌 사람의 다른 칸을 고칠 때만 그대로 둔다
    const [cur] = await db.select({ t: staffProfiles.employmentType }).from(staffProfiles).where(eq(staffProfiles.userId, input.userId)).limit(1);
    if (cur?.t !== input.employmentType) throw new ValidationError("근무 형태가 올바르지 않습니다");
  }
  if (input.hourlyRate !== null && (!Number.isInteger(input.hourlyRate) || input.hourlyRate < 0)) throw new ValidationError("시급은 0 이상의 정수");
  if (input.targetHoursX100 !== null && input.targetHoursX100 !== undefined && (input.targetHoursX100 < 0 || input.targetHoursX100 > 2400)) throw new ValidationError("하루 근무 예정 시간은 0~24시간");
  if (input.weeklyTargetHoursX100 !== null && input.weeklyTargetHoursX100 !== undefined && (input.weeklyTargetHoursX100 < 0 || input.weeklyTargetHoursX100 > 16800)) throw new ValidationError("주 소정근로시간은 0~168시간");
  const vals = { branchId: ctx.branchId, employmentType: input.employmentType, hourlyRate: input.hourlyRate, workDays: input.workDays, direct: input.direct, targetHoursX100: input.targetHoursX100 ?? null, weeklyTargetHoursX100: input.weeklyTargetHoursX100 ?? null };
  await db.transaction(async (tx) => {
    const [before] = await tx.select().from(staffProfiles).where(eq(staffProfiles.userId, input.userId)).limit(1);
    const history = await tx.select({ userId: staffRateHistory.userId, effectiveFrom: staffRateHistory.effectiveFrom, hourlyRate: staffRateHistory.hourlyRate }).from(staffRateHistory).where(and(eq(staffRateHistory.branchId, ctx.branchId), eq(staffRateHistory.userId, input.userId)));
    // 처음 정하는 시급은 '처음부터' 그 값이다(그 전 근무가 시급 없음으로 계산되지 않게). 그 뒤의 변경은 그 달 1일부터다
    const first = history.length === 0 && (before?.hourlyRate ?? null) === null;
    const from = first ? "2000-01-01" : monthStartOf(rateFrom);
    // 바뀌었는지는 '그 달에 적용되던 시급'과 견준다. 지난 달 화면에서 고칠 때 지금 시급과 견주면 같은 값이라며 저장을 건너뛴다
    const effective = history.length ? rateFinder(history)(input.userId, from) : (before?.hourlyRate ?? null);
    const rateChanged = effective !== (input.hourlyRate ?? null);
    // 지점장은 자기 시급과 다른 지점장의 시급을 정할 수 없다(자기 급여를 스스로 올리는 일이 없게). 본사가 정한다
    if (rateChanged && ctx.role === "branch_manager" && (input.userId === ctx.userId || ms.role === "branch_manager")) throw new ForbiddenError("지점장 본인과 다른 지점장의 시급은 본사에서 정합니다");
    if (!rateChanged) vals.hourlyRate = before?.hourlyRate ?? input.hourlyRate;
    if (rateChanged) {
      // 이력이 아직 없는 사람(이 기능 전부터 있던 직원)은 지금까지의 시급을 '처음부터'로 먼저 남긴다
      const any = history.length > 0;
      if (!any && before && before.hourlyRate !== null) await tx.insert(staffRateHistory).values({ branchId: ctx.branchId, userId: input.userId, effectiveFrom: "2000-01-01", hourlyRate: before.hourlyRate, createdBy: ctx.userId });
      await tx
        .insert(staffRateHistory)
        .values({ branchId: ctx.branchId, userId: input.userId, effectiveFrom: from, hourlyRate: input.hourlyRate, createdBy: ctx.userId })
        .onConflictDoUpdate({ target: [staffRateHistory.branchId, staffRateHistory.userId, staffRateHistory.effectiveFrom], set: { hourlyRate: input.hourlyRate, createdBy: ctx.userId } });
      // 직원 정보의 시급은 '가장 최근 시급'이다. 지난 달의 시급을 고친 것이면 그 뒤에 정한 시급이 그대로 최신이다
      const [latest] = await tx.select({ rate: staffRateHistory.hourlyRate }).from(staffRateHistory).where(and(eq(staffRateHistory.branchId, ctx.branchId), eq(staffRateHistory.userId, input.userId))).orderBy(desc(staffRateHistory.effectiveFrom)).limit(1);
      vals.hourlyRate = latest?.rate ?? null;
    }
    await tx
      .insert(staffProfiles)
      .values({ userId: input.userId, ...vals })
      .onConflictDoUpdate({ target: staffProfiles.userId, set: vals });
    // 시급·근무 형태는 급여에 닿는다. 바뀐 칸만 이전 값과 함께 남긴다
    const fields = ["employmentType", "hourlyRate", "workDays", "direct", "targetHoursX100", "weeklyTargetHoursX100"] as const;
    const changed = fields.filter((f) => (f === "hourlyRate" ? rateChanged : (before?.[f] ?? null) !== (vals[f] ?? null)));
    if (changed.length) {
      await writeAudit(
        tx,
        ctx,
        "staff_profile",
        input.userId,
        before ? "update" : "create",
        before ? Object.fromEntries(changed.map((f) => [f, before[f]])) : null,
        { ...Object.fromEntries(changed.map((f) => [f, f === "hourlyRate" ? input.hourlyRate : vals[f]])), ...(rateChanged ? { rateFrom: from } : {}) },
      );
    }
  });
}

/**
 * 직원 근무 정보 한두 칸만 고친다. 일별 현황 표(근무 형태·근무 요일)와 월 집계(시급)에서
 * 설정 화면으로 가지 않고 그 자리에서 고치려는 것 — 나머지 칸은 저장된 값을 그대로 둔다.
 */
export async function patchStaffProfile(ctx: Ctx, userId: string, patch: Partial<Omit<StaffProfileInput, "userId">>, db: Db = defaultDb, rateFrom?: string): Promise<void> {
  requireRole(ctx, ...MANAGER_ROLES);
  const cur = (await listStaff(ctx, db)).find((s) => s.userId === userId);
  if (!cur) throw new NotFoundError("이 지점 소속 사용자가 아닙니다");
  await upsertStaffProfile(
    ctx,
    {
      userId,
      employmentType: patch.employmentType ?? cur.employmentType,
      hourlyRate: patch.hourlyRate !== undefined ? patch.hourlyRate : cur.hourlyRate,
      workDays: patch.workDays !== undefined ? patch.workDays : cur.workDays,
      direct: patch.direct ?? cur.direct,
      targetHoursX100: patch.targetHoursX100 !== undefined ? patch.targetHoursX100 : cur.targetHoursX100,
      weeklyTargetHoursX100: patch.weeklyTargetHoursX100 !== undefined ? patch.weeklyTargetHoursX100 : cur.weeklyTargetHoursX100,
    },
    db,
    rateFrom,
  );
}

export type StaffRow = { userId: string; name: string; role: string; employmentType: string; hourlyRate: number | null; workDays: string | null; direct: boolean; targetHoursX100: number | null; weeklyTargetHoursX100: number | null; hasProfile: boolean; group: StaffGroup };

export async function listStaff(ctx: Ctx, db: Db = defaultDb): Promise<StaffRow[]> {
  const rows = await db
    .select({ userId: users.id, name: users.name, role: memberships.role, employmentType: staffProfiles.employmentType, hourlyRate: staffProfiles.hourlyRate, workDays: staffProfiles.workDays, direct: staffProfiles.direct, targetHoursX100: staffProfiles.targetHoursX100, weeklyTargetHoursX100: staffProfiles.weeklyTargetHoursX100 })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .leftJoin(staffProfiles, eq(staffProfiles.userId, users.id))
    .where(and(eq(memberships.branchId, ctx.branchId), eq(users.active, true)));
  return rows
    .map((r) => ({ ...r, employmentType: r.employmentType ?? (r.role === "assistant" ? "주간조교" : r.role === "mentor" ? "컨설팅" : "원장"), direct: r.direct ?? true, targetHoursX100: r.targetHoursX100 ?? null, weeklyTargetHoursX100: r.weeklyTargetHoursX100 ?? null, hasProfile: r.employmentType !== null, group: staffGroupOf(r.role, r.employmentType) }))
    .sort((a, b) => a.name.localeCompare(b.name, "ko"));
}

export type WorkLogInput = { userId?: string; date: string; slotKeys: string[]; overtimeX100: number; overtimeReason: string | null; note: string | null };
export type WorkLogRow = typeof workLogs.$inferSelect;

/**
 * 하루 근무 기록을 저장한다. 체크를 다 풀어 아무것도 남지 않으면 그 기록을 지우고 null 을 돌려준다
 * (빈 줄이 월 집계의 근무일 수와 내 근무 목록에 끼지 않게).
 */
export async function saveWorkLog(ctx: Ctx, input: WorkLogInput, db: Db = defaultDb): Promise<string | null> {
  const userId = input.userId ?? ctx.userId;
  if (userId !== ctx.userId) requireRole(ctx, ...MANAGER_ROLES);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) throw new ValidationError("날짜 형식 오류");
  if (!Number.isInteger(input.overtimeX100) || input.overtimeX100 < 0) throw new ValidationError("초과근무 시간이 올바르지 않습니다");
  if (input.overtimeX100 > MAX_OVERTIME_X100) throw new ValidationError(`초과근무는 하루 ${MAX_OVERTIME_X100 / 100}시간까지 적을 수 있습니다`);
  const [ms] = await db.select().from(memberships).where(and(eq(memberships.userId, userId), eq(memberships.branchId, ctx.branchId))).limit(1);
  if (!ms) throw new NotFoundError("이 지점 소속 사용자가 아닙니다");

  return db.transaction(async (tx) => {
    const [existing] = await tx.select().from(workLogs).where(and(eq(workLogs.branchId, ctx.branchId), eq(workLogs.userId, userId), eq(workLogs.date, input.date))).limit(1);
    if (existing?.hqConfirmedAt) throw new ValidationError("본사 확인이 완료된 근무는 수정할 수 없습니다");
    // 초과근무를 새로 적거나 바꿀 때는 사유가 있어야 한다. 시트에서 옮겨 온 사유 없는 초과근무는 그대로 두면 다른 칸을 고칠 수 있다
    const reason = input.overtimeReason?.trim() || null;
    const keepsImported = existing !== undefined && existing.overtimeX100 === input.overtimeX100 && !existing.overtimeReason;
    if (input.overtimeX100 > 0 && !reason && !keepsImported) throw new ValidationError("초과근무는 사유를 입력해야 합니다");
    // 지난 날짜에는 지금은 쓰지 않는 타임이 체크돼 있을 수 있다. 그 시간도 계속 인정한다
    const slots = await listShiftSlots(ctx, db, true);
    const slotKeys = await allowedSlotKeys(ctx, userId, input.date, input.slotKeys, slots, existing?.slotKeys ?? [], db);
    // 급여의 기준은 타임이다(시트의 규칙: 주간조교가 평일 타임을 다 체크하면 2.5시간). 출퇴근 시각은 출근 증빙으로 남는다.
    //  - 타임을 체크한 날은 타임 시간. 출퇴근 버튼을 눌렀어도 그 사이 시간(예: 9시간)이 타임 시간을 덮지 않는다.
    //  - 타임을 하나도 체크하지 않은 날만 출퇴근으로 잰 시간을 쓴다.
    //  - 체크가 그대로면(메모·초과근무만 고침) 저장된 시간을 둔다. 다시 계산하면 그 뒤에 바뀐 타임 설정이 지난 근무에 소급된다.
    const sameSlots = existing !== undefined && existing.slotKeys.length === slotKeys.length && existing.slotKeys.every((k) => slotKeys.includes(k));
    const hoursX100 =
      existing !== undefined && sameSlots
        ? existing.hoursX100
        : slotKeys.length === 0 && existing?.clockInAt && existing.clockOutAt
          ? elapsedToHoursX100(existing.clockInAt.getTime(), existing.clockOutAt.getTime()) // 타임을 다 풀면 출퇴근으로 잰 시간으로 돌아간다
          : computeHoursX100(slots.map((s) => ({ key: s.key, hoursX100: s.hours, minutes: s.minutes, weekend: s.weekend })), slotKeys);
    const vals = { slotKeys, hoursX100, overtimeX100: input.overtimeX100, overtimeReason: input.overtimeX100 > 0 ? reason : null, note: input.note?.trim() || null };
    const [row] = await tx
      .insert(workLogs)
      .values({ branchId: ctx.branchId, userId, date: input.date, ...vals })
      .onConflictDoUpdate({ target: [workLogs.branchId, workLogs.userId, workLogs.date], set: { ...vals, updatedAt: new Date() } })
      .returning({ id: workLogs.id });
    if (userId !== ctx.userId) await writeAudit(tx, ctx, "work_log", row.id, existing ? "update" : "create", existing ? { slotKeys: existing.slotKeys, overtimeX100: existing.overtimeX100 } : null, { ...vals, userId, date: input.date });
    if (isEmptyWorkLog({ ...vals, clockInAt: existing?.clockInAt ?? null })) {
      await tx.delete(workLogs).where(eq(workLogs.id, row.id));
      return null;
    }
    return row.id;
  });
}

/** 하루에 적을 수 있는 초과근무 상한(×100). 잘못 친 값이 급여로 넘어가지 않게 한다 */
export const MAX_OVERTIME_X100 = 1200;

/**
 * 저장할 타임 키를 정리한다. 중복을 없애고, 이 지점에 없는 키는 거부한다.
 * 직원이 자기 근무를 적을 때는 근무 체크 화면이 보여 주는 타임(자기 근무 형태 + 이미 체크해 둔 것)만 새로 체크할 수 있다.
 * 조교가 요청을 조작해 원장 6시간 타임을 체크하는 식으로 근무시간을 부풀리는 것을 막는다. 남의 근무를 고치는 관리자는 제한하지 않는다.
 */
async function allowedSlotKeys(ctx: Ctx, userId: string, date: string, requested: string[], slots: ShiftSlot[], existingKeys: string[], db: Db): Promise<string[]> {
  const keys = [...new Set(requested)];
  const known = new Set(slots.map((s) => s.key));
  const unknown = keys.filter((k) => !known.has(k));
  if (unknown.length > 0) throw new ValidationError("없는 타임이 들어 있습니다. 화면을 새로 고친 뒤 다시 체크하세요");
  if (userId !== ctx.userId || ctx.role === "hq_admin") return keys;
  const profile = await myWorkProfile(ctx, db);
  const sunday = toDate(date).getDay() === 0;
  const visible = new Set([...slotsForAudience(slots.filter((s) => s.active), profile.employmentType, sunday).map((s) => s.key), ...existingKeys]);
  if (keys.some((k) => !visible.has(k))) throw new ValidationError("내 근무 형태의 타임만 체크할 수 있습니다. 다른 타임은 지점장에게 요청하세요");
  return keys;
}

/**
 * 근무 기록의 일부만 고친다. 일별 현황 표에서 칸 하나(타임 체크, 초과근무)를 바꿀 때 쓰며,
 * 나머지(메모 등)는 저장된 값을 그대로 둔다.
 */
export async function patchWorkLog(ctx: Ctx, input: { userId: string; date: string; slotKeys?: string[]; overtimeX100?: number; overtimeReason?: string | null }, db: Db = defaultDb): Promise<WorkLogRow | null> {
  requireRole(ctx, ...MANAGER_ROLES);
  const [cur] = await db.select().from(workLogs).where(and(eq(workLogs.branchId, ctx.branchId), eq(workLogs.userId, input.userId), eq(workLogs.date, input.date))).limit(1);
  await saveWorkLog(
    ctx,
    {
      userId: input.userId,
      date: input.date,
      slotKeys: input.slotKeys ?? cur?.slotKeys ?? [],
      overtimeX100: input.overtimeX100 ?? cur?.overtimeX100 ?? 0,
      overtimeReason: input.overtimeReason !== undefined ? input.overtimeReason : (cur?.overtimeReason ?? null),
      note: cur?.note ?? null,
    },
    db,
  );
  // 체크를 다 풀어 기록이 지워졌으면 null
  const [after] = await db.select().from(workLogs).where(and(eq(workLogs.branchId, ctx.branchId), eq(workLogs.userId, input.userId), eq(workLogs.date, input.date))).limit(1);
  return after ?? null;
}

export type WorkDayRow = {
  userId: string;
  name: string;
  role: string;
  employmentType: string;
  workDays: string | null;
  group: StaffGroup;
  log: WorkLogRow | null;
  hqConfirmedByName: string | null;
  /** 지점에서 빠졌거나 쉬게 된 사람. 그날 기록이 있어 표에 남는다 */
  former: boolean;
};

/**
 * 일별 현황 표: 지점 직원 전원 × 그날 기록. 시트의 하루 탭처럼 기록이 없는 사람도 줄이 있어서
 * 누가 빠졌는지 보이고, 지점장이 그 줄에서 바로 체크한다.
 */
export async function workDay(ctx: Ctx, date: string, db: Db = defaultDb): Promise<WorkDayRow[]> {
  requireRole(ctx, ...MANAGER_ROLES);
  const [staff, logs] = await Promise.all([listStaff(ctx, db), dailyWorkLogs(ctx, date, db)]);
  const logBy = new Map(logs.map((l) => [l.userId, l]));
  const rows: WorkDayRow[] = staff.map((s) => {
    const l = logBy.get(s.userId);
    return { userId: s.userId, name: s.name, role: s.role, employmentType: s.employmentType, workDays: s.workDays, group: s.group, log: l ?? null, hqConfirmedByName: l?.hqConfirmedByName ?? null, former: false };
  });
  const inStaff = new Set(staff.map((s) => s.userId));
  for (const l of logs) {
    if (inStaff.has(l.userId)) continue;
    rows.push({ userId: l.userId, name: l.userName, role: "", employmentType: l.employmentType, workDays: null, group: l.group, log: l, hqConfirmedByName: l.hqConfirmedByName, former: true });
  }
  return rows;
}

/**
 * 지금 근무 중인지, 게이지가 어디까지 찼는지. 대시보드와 근무 화면이 같이 쓴다.
 * 경과 시간은 화면에서 1초마다 다시 세므로 여기서는 기준 시각만 넘긴다.
 */
export type WorkClockState = {
  date: string;
  userName: string;
  /** 주간조교·컨설팅 같은 근무 형태. 카드에 이름표로 붙는다 */
  employmentType: string;
  clockInAt: string | null;
  clockOutAt: string | null;
  /** 이미 기록된 인정 시간 ×100 (퇴근을 눌렀거나 타임을 체크한 경우) */
  hoursX100: number;
  targetHoursX100: number;
  /** 본사 확인이 끝나면 더 이상 누를 수 없다 */
  locked: boolean;
  /** 서버가 이 화면을 그린 시각. 첫 그림과 브라우저의 첫 그림이 어긋나지 않게 기준을 맞춘다 */
  nowIso: string;
  week: {
    startDate: string;
    endDate: string;
    /** 이번 주에 이미 기록된 시간 ×100 (오늘 근무 중인 시간은 뺀 값 — 화면에서 더한다) */
    workedX100: number;
    overtimeX100: number;
    targetX100: number;
  };
};

/**
 * 지점에 소속되지 않은 사람(본사 관리자)은 출퇴근을 찍지 않으므로 null 을 준다.
 * 화면마다 조건을 따로 쓰면 한 곳을 빠뜨린다 — 실제로 근무 화면이 그랬다.
 */
export async function myWorkClock(ctx: Ctx, date: string, db: Db = defaultDb, now: Date = new Date()): Promise<WorkClockState | null> {
  const [ms] = await db.select({ role: memberships.role }).from(memberships).where(and(eq(memberships.userId, ctx.userId), eq(memberships.branchId, ctx.branchId))).limit(1);
  if (!ms) return null;
  // 자정을 넘겨 일하는 사람: 오늘 출근 기록이 없고 어제 열어 둔 출근이 아직 근무 시간 안이면 그 근무를 이어서 보여 준다.
  // 그러지 않으면 자정 뒤에 화면을 다시 연 사람은 '출근 전'만 보여 퇴근을 누를 수 없다.
  const prev = toDateKey(addDays(date, -1));
  const [open] = await db
    .select({ clockInAt: workLogs.clockInAt })
    .from(workLogs)
    .where(and(eq(workLogs.branchId, ctx.branchId), eq(workLogs.userId, ctx.userId), eq(workLogs.date, prev), isNotNull(workLogs.clockInAt), isNull(workLogs.clockOutAt), isNull(workLogs.hqConfirmedAt)))
    .limit(1);
  if (open?.clockInAt && now.getTime() - open.clockInAt.getTime() <= STALE_CLOCK_HOURS * 3_600_000) {
    const [todayRow] = await db.select({ clockInAt: workLogs.clockInAt }).from(workLogs).where(and(eq(workLogs.branchId, ctx.branchId), eq(workLogs.userId, ctx.userId), eq(workLogs.date, date))).limit(1);
    if (!todayRow?.clockInAt) date = prev;
  }
  const from = toDateKey(weekStart(date));
  const to = toDateKey(addDays(from, 6));
  const [weekRows, profileRows] = await Promise.all([
    db
      .select()
      .from(workLogs)
      .where(and(eq(workLogs.branchId, ctx.branchId), eq(workLogs.userId, ctx.userId), gte(workLogs.date, from), lte(workLogs.date, to))),
    db.select({ target: staffProfiles.targetHoursX100, weekly: staffProfiles.weeklyTargetHoursX100, employmentType: staffProfiles.employmentType }).from(staffProfiles).where(eq(staffProfiles.userId, ctx.userId)).limit(1),
  ]);
  const profile = profileRows[0];
  const row = weekRows.find((r) => r.date === date);
  const target = profile?.target ?? DEFAULT_TARGET_HOURS_X100;
  // 오늘 근무 중인 시간은 아직 기록에 없다. 화면에서 흐르는 시간을 더해 보여 준다.
  // 지금 근무 중인 날은 화면이 흐르는 시간을 더하므로, 그날 타임 체크로 잡힌 시간까지 더하면 두 번 센다
  const running = Boolean(row?.clockInAt && !row.clockOutAt);
  const workedX100 = weekRows.reduce((a, r) => a + (running && r.date === date ? 0 : r.hoursX100), 0);
  return {
    date,
    userName: ctx.userName,
    employmentType: profile?.employmentType ?? (ms.role === "assistant" ? "주간조교" : ms.role === "mentor" ? "컨설팅" : "원장"),
    clockInAt: row?.clockInAt?.toISOString() ?? null,
    clockOutAt: row?.clockOutAt?.toISOString() ?? null,
    hoursX100: row?.hoursX100 ?? 0,
    targetHoursX100: target,
    locked: Boolean(row?.hqConfirmedAt),
    nowIso: now.toISOString(),
    week: {
      startDate: from,
      endDate: to,
      workedX100,
      overtimeX100: weekRows.reduce((a, r) => a + r.overtimeX100, 0),
      targetX100: profile?.weekly ?? target * 5,
    },
  };
}

/** 퇴근을 실수로 눌렀을 때 다시 출근해서 되돌릴 수 있는 시간 */
export const CLOCK_REOPEN_MINUTES = 30;

/** 출근. 이미 근무 중이면 아무 일도 하지 않는다(두 번 눌러도 시작 시각이 밀리지 않게) */
export async function clockIn(ctx: Ctx, date: string, now = new Date(), db: Db = defaultDb): Promise<void> {
  await assertBranchMember(ctx, ctx.userId, db);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new ValidationError("날짜 형식 오류");
  // 출근은 오늘 날짜에만 누른다. 지난 날짜를 다시 열면 그 사이 며칠이 통째로 근무시간이 된다
  if (date !== toDateKey(now)) throw new ValidationError("출근은 오늘 날짜에만 누를 수 있습니다");
  await db.transaction(async (tx) => {
    const [existing] = await tx.select().from(workLogs).where(and(eq(workLogs.branchId, ctx.branchId), eq(workLogs.userId, ctx.userId), eq(workLogs.date, date))).limit(1);
    if (existing?.hqConfirmedAt) throw new ValidationError("본사 확인이 완료된 근무는 고칠 수 없습니다");
    if (existing?.clockInAt && !existing.clockOutAt) return; // 이미 근무 중
    // 퇴근을 눌렀다가 곧바로 다시 출근하면 처음 출근 시각을 유지하고 퇴근만 지운다(실수로 누른 퇴근).
    // 한참 뒤라면 퇴근해 있던 시간까지 근무로 잡히므로 받지 않는다.
    if (existing?.clockOutAt && now.getTime() - existing.clockOutAt.getTime() > CLOCK_REOPEN_MINUTES * 60_000) {
      throw new ValidationError(`이미 퇴근한 날입니다. 퇴근 후 ${CLOCK_REOPEN_MINUTES}분이 지나 다시 열 수 없습니다 — 고칠 내용은 지점장에게 요청하세요`);
    }
    const vals = existing?.clockInAt ? { clockOutAt: null } : { clockInAt: now, clockOutAt: null };
    await tx
      .insert(workLogs)
      .values({ branchId: ctx.branchId, userId: ctx.userId, date, clockInAt: now })
      .onConflictDoUpdate({ target: [workLogs.branchId, workLogs.userId, workLogs.date], set: { ...vals, updatedAt: now } });
  });
}

/** 퇴근 시각을 찍는다. 그날 체크한 타임이 없으면 출근부터 지금까지를 인정 시간으로 적는다 */
export async function clockOut(ctx: Ctx, date: string, now = new Date(), db: Db = defaultDb): Promise<number> {
  await assertBranchMember(ctx, ctx.userId, db);
  return db.transaction(async (tx) => {
    const [existing] = await tx.select().from(workLogs).where(and(eq(workLogs.branchId, ctx.branchId), eq(workLogs.userId, ctx.userId), eq(workLogs.date, date))).limit(1);
    if (!existing?.clockInAt) throw new ValidationError("출근을 먼저 눌러야 합니다");
    if (existing.hqConfirmedAt) throw new ValidationError("본사 확인이 완료된 근무는 고칠 수 없습니다");
    if (existing.clockOutAt) return existing.hoursX100; // 이미 퇴근
    // 퇴근을 잊은 채 다음 날 누르면 그 사이가 통째로 근무시간이 된다. 화면도 이 시간을 넘으면 경고한다
    if (now.getTime() - existing.clockInAt.getTime() > STALE_CLOCK_HOURS * 3_600_000) {
      throw new ValidationError(`출근한 지 ${STALE_CLOCK_HOURS}시간이 넘어 퇴근을 기록할 수 없습니다. 퇴근을 누르지 않은 날은 지점장에게 근무 타임을 체크해 달라고 요청하세요`);
    }
    // 타임을 체크한 날은 타임 시간이 급여 기준이라 건드리지 않는다. 체크한 타임이 없을 때만 잰 시간을 인정 시간으로 적는다
    const hoursX100 = existing.slotKeys.length > 0 ? existing.hoursX100 : elapsedToHoursX100(existing.clockInAt.getTime(), now.getTime());
    await tx.update(workLogs).set({ clockOutAt: now, hoursX100, updatedAt: now }).where(eq(workLogs.id, existing.id));
    return hoursX100;
  });
}

async function assertBranchMember(ctx: Ctx, userId: string, db: Db): Promise<void> {
  const [ms] = await db.select().from(memberships).where(and(eq(memberships.userId, userId), eq(memberships.branchId, ctx.branchId))).limit(1);
  if (!ms) throw new ForbiddenError("이 지점 소속 사용자만 출퇴근을 기록할 수 있습니다");
}

/** 내 근무 형태와 직군. 근무 체크 화면이 이 형태의 타임만 보여준다 */
export async function myWorkProfile(ctx: Ctx, db: Db = defaultDb): Promise<{ employmentType: string; group: StaffGroup }> {
  const [p] = await db.select({ employmentType: staffProfiles.employmentType }).from(staffProfiles).where(and(eq(staffProfiles.userId, ctx.userId), eq(staffProfiles.branchId, ctx.branchId))).limit(1);
  const employmentType = p?.employmentType ?? (ctx.role === "assistant" ? "주간조교" : ctx.role === "mentor" ? "컨설팅" : "원장");
  return { employmentType, group: staffGroupOf(ctx.role, p?.employmentType) };
}

export async function myWorkLog(ctx: Ctx, date: string, db: Db = defaultDb): Promise<WorkLogRow | null> {
  const [row] = await db.select().from(workLogs).where(and(eq(workLogs.branchId, ctx.branchId), eq(workLogs.userId, ctx.userId), eq(workLogs.date, date))).limit(1);
  return row ?? null;
}

export type DailyWorkRow = WorkLogRow & { userName: string; employmentType: string; group: StaffGroup; hqConfirmedByName: string | null };

export async function dailyWorkLogs(ctx: Ctx, date: string, db: Db = defaultDb): Promise<DailyWorkRow[]> {
  requireRole(ctx, ...MANAGER_ROLES);
  const rows = await db
    .select({ w: workLogs, userName: users.name, employmentType: staffProfiles.employmentType, role: memberships.role })
    .from(workLogs)
    .innerJoin(users, eq(users.id, workLogs.userId))
    .leftJoin(staffProfiles, eq(staffProfiles.userId, workLogs.userId))
    .leftJoin(memberships, and(eq(memberships.userId, workLogs.userId), eq(memberships.branchId, workLogs.branchId)))
    .where(and(eq(workLogs.branchId, ctx.branchId), eq(workLogs.date, date)));
  const confirmerIds = [...new Set(rows.map((r) => r.w.hqConfirmedBy).filter((x): x is string => Boolean(x)))];
  const confirmers = confirmerIds.length ? await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, confirmerIds)) : [];
  const nameById = new Map(confirmers.map((c) => [c.id, c.name]));
  return rows
    .map((r) => ({ ...r.w, userName: r.userName, employmentType: r.employmentType ?? "-", group: staffGroupOf(r.role ?? "", r.employmentType), hqConfirmedByName: r.w.hqConfirmedBy ? (nameById.get(r.w.hqConfirmedBy) ?? null) : null }))
    .sort((a, b) => a.userName.localeCompare(b.userName, "ko"));
}

/** 본사 확인. 확인한 사람 이름을 돌려준다(이미 확인된 것은 처음 확인한 사람·시각을 그대로 두고 그 이름을) */
export async function confirmWorkLog(ctx: Ctx, id: string, db: Db = defaultDb): Promise<string | null> {
  if (ctx.role !== "hq_admin") throw new ForbiddenError("본사 확인은 본사 관리자만 할 수 있습니다");
  const [row] = await db.select().from(workLogs).where(and(eq(workLogs.id, id), eq(workLogs.branchId, ctx.branchId))).limit(1);
  if (!row) throw new NotFoundError("근무 기록을 찾을 수 없습니다");
  if (row.hqConfirmedAt) {
    if (!row.hqConfirmedBy) return null;
    const [u] = await db.select({ name: users.name }).from(users).where(eq(users.id, row.hqConfirmedBy)).limit(1);
    return u?.name ?? null;
  }
  await db.update(workLogs).set({ hqConfirmedBy: ctx.userId, hqConfirmedAt: new Date() }).where(eq(workLogs.id, id));
  return ctx.userName;
}

export async function unconfirmWorkLog(ctx: Ctx, id: string, db: Db = defaultDb): Promise<void> {
  if (ctx.role !== "hq_admin") throw new ForbiddenError("본사 확인은 본사 관리자만 할 수 있습니다");
  await db.update(workLogs).set({ hqConfirmedBy: null, hqConfirmedAt: null }).where(and(eq(workLogs.id, id), eq(workLogs.branchId, ctx.branchId)));
}

export type MonthlyRow = {
  userId: string;
  userName: string;
  employmentType: string;
  group: StaffGroup;
  days: number;
  hoursX100: number;
  overtimeX100: number;
  confirmedX100: number;
  /** 이 달 말 기준 시급 */
  hourlyRate: number | null;
  estimatedPay: number | null;
  /** 이 달 안에서 시급이 바뀌었다(날짜마다 그날의 시급으로 계산됨) */
  mixedRate: boolean;
  /**
   * 날짜별 총 근무시간(근무시간 + 초과) ×100. 시트의 '근무통계_N월' 탭(근무자 × 날짜, 각 칸은 그날 탭의 총 근무시간)과 같다.
   * 일하지 않은 날(메모만 있는 날)은 없다.
   */
  byDate: Record<string, { x100: number; confirmed: boolean }>;
};

export async function monthlySummary(ctx: Ctx, yearMonth: string, db: Db = defaultDb): Promise<MonthlyRow[]> {
  requireRole(ctx, ...MANAGER_ROLES);
  if (!/^\d{4}-\d{2}$/.test(yearMonth)) throw new ValidationError("월 형식 오류");
  const dates = monthDates(yearMonth);
  const rows = await db
    .select({ w: workLogs, userName: users.name, employmentType: staffProfiles.employmentType, hourlyRate: staffProfiles.hourlyRate, role: memberships.role })
    .from(workLogs)
    .innerJoin(users, eq(users.id, workLogs.userId))
    .leftJoin(staffProfiles, eq(staffProfiles.userId, workLogs.userId))
    .leftJoin(memberships, and(eq(memberships.userId, workLogs.userId), eq(memberships.branchId, workLogs.branchId)))
    .where(and(eq(workLogs.branchId, ctx.branchId), gte(workLogs.date, dates[0]), lte(workLogs.date, dates[dates.length - 1])));
  const history = await db.select({ userId: staffRateHistory.userId, effectiveFrom: staffRateHistory.effectiveFrom, hourlyRate: staffRateHistory.hourlyRate }).from(staffRateHistory).where(eq(staffRateHistory.branchId, ctx.branchId));
  // 이력이 없는 사람(예전 자료)은 직원 정보의 시급을 그대로 쓴다
  const rateOn = rateFinder(history);
  const hasHistory = new Set(history.map((h) => h.userId));
  const monthEnd = dates[dates.length - 1];
  /** 사람별 (시간×시급) 합. 달 중간에 시급이 바뀌어도 날짜마다 그날의 시급으로 센다 */
  const payX100 = new Map<string, number>();
  const ratesSeen = new Map<string, Set<number | null>>();
  const map = new Map<string, MonthlyRow>();
  for (const r of rows) {
    const rate = hasHistory.has(r.w.userId) ? rateOn(r.w.userId, r.w.date) : r.hourlyRate;
    if (r.w.hoursX100 + r.w.overtimeX100 > 0) ratesSeen.set(r.w.userId, (ratesSeen.get(r.w.userId) ?? new Set()).add(rate));
    if (rate !== null) payX100.set(r.w.userId, (payX100.get(r.w.userId) ?? 0) + (r.w.hoursX100 + r.w.overtimeX100) * rate);
    const cur = map.get(r.w.userId) ?? { userId: r.w.userId, userName: r.userName, employmentType: r.employmentType ?? "-", group: staffGroupOf(r.role ?? "", r.employmentType), days: 0, hoursX100: 0, overtimeX100: 0, confirmedX100: 0, hourlyRate: hasHistory.has(r.w.userId) ? rateOn(r.w.userId, monthEnd) : r.hourlyRate, estimatedPay: null, mixedRate: false, byDate: {} };
    // 메모만 있거나 비어 있는 날은 근무일로 세지 않는다
    if (isWorkedDay(r.w)) {
      cur.days += 1;
      cur.byDate[r.w.date] = { x100: r.w.hoursX100 + r.w.overtimeX100, confirmed: Boolean(r.w.hqConfirmedAt) };
    }
    cur.hoursX100 += r.w.hoursX100;
    cur.overtimeX100 += r.w.overtimeX100;
    if (r.w.hqConfirmedAt) cur.confirmedX100 += r.w.hoursX100 + r.w.overtimeX100;
    map.set(r.w.userId, cur);
  }
  return [...map.values()]
    .map((r) => ({ ...r, estimatedPay: payX100.has(r.userId) ? Math.round(payX100.get(r.userId)! / 100) : r.hourlyRate === null ? null : 0, mixedRate: (ratesSeen.get(r.userId)?.size ?? 0) > 1 }))
    .sort((a, b) => a.userName.localeCompare(b.userName, "ko"));
}

export async function monthLogsForUser(ctx: Ctx, userId: string, yearMonth: string, db: Db = defaultDb): Promise<WorkLogRow[]> {
  if (userId !== ctx.userId) requireRole(ctx, ...MANAGER_ROLES);
  const dates = monthDates(yearMonth);
  return db
    .select()
    .from(workLogs)
    .where(and(eq(workLogs.branchId, ctx.branchId), eq(workLogs.userId, userId), gte(workLogs.date, dates[0]), lte(workLogs.date, dates[dates.length - 1])))
    .orderBy(asc(workLogs.date));
}

export type BranchWorkSummary = { branchId: string; branchName: string; staff: number; hoursX100: number; overtimeX100: number; confirmedX100: number; estimatedPay: number };

/** 본사용 지점별 월 근무 집계 */
export async function hqWorklogSummary(ctx: Ctx, yearMonth: string, db: Db = defaultDb): Promise<BranchWorkSummary[]> {
  if (!ctx.isHqAdmin) throw new ForbiddenError("본사 관리자만 볼 수 있습니다");
  const { branches } = await import("@/db/schema");
  const list = await db.select({ id: branches.id, name: branches.name, settings: branches.settings }).from(branches).where(eq(branches.active, true)).orderBy(asc(branches.code));
  const out: BranchWorkSummary[] = [];
  for (const b of list) {
    const rows = await monthlySummary({ ...ctx, branchId: b.id, branchName: b.name, settings: b.settings }, yearMonth, db);
    out.push({
      branchId: b.id,
      branchName: b.name,
      staff: rows.length,
      hoursX100: rows.reduce((a, r) => a + r.hoursX100, 0),
      overtimeX100: rows.reduce((a, r) => a + r.overtimeX100, 0),
      confirmedX100: rows.reduce((a, r) => a + r.confirmedX100, 0),
      estimatedPay: rows.reduce((a, r) => a + (r.estimatedPay ?? 0), 0),
    });
  }
  return out;
}
