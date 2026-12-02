import { and, asc, desc, eq, ilike, ne, or, sql } from "drizzle-orm";
import { db as defaultDb, type Db, type Tx } from "@/db/client";
import {
  accessLogs,
  auditLogs,
  branches,
  checks,
  counselComments,
  counselLogs,
  heroLinks,
  issues,
  memberEnrollments,
  memberFiles,
  memberGuardians,
  members,
  penaltyRules,
  seats,
  users,
  type MemberStatus,
  seatPayments,
} from "@/db/schema";
import { writeAudit } from "@/lib/audit";
import { MANAGER_ROLES, requireRole, type Ctx } from "@/lib/auth/ctx";
import { NotFoundError, ValidationError } from "@/lib/errors";
import { currentEnrollment, daysLeft } from "@/lib/rules/enrollment";
import { validateCustomValues } from "@/lib/rules/custom-fields";
import { isRealDate } from "@/lib/rules/import-parsers";
import { addDays, toDate, toDateKey, todayKey } from "@/lib/rules/week";
import { cancelOpenOrders } from "@/modules/meals/repo";
import { customFieldsFor } from "@/modules/settings/repo";
import { memberInputSchema, type MemberInput, type MemberInputParsed } from "./schema";

export type MemberListFilter = { status?: MemberStatus; focusCare?: boolean; track?: string; q?: string };

export type MemberRow = {
  id: string;
  name: string;
  seatNo: number | null;
  zone: string | null;
  status: MemberStatus;
  focusCare: boolean;
  memberKind: string;
  studentType: string | null;
  school: string | null;
  grade: string | null;
  track: string | null;
  fieldNote: string | null;
  /** 조교 역할에는 없음 */
  phone?: string | null;
};

export type MemberDetail = typeof members.$inferSelect & {
  seatNo: number | null;
  zone: string | null;
  guardians: (typeof memberGuardians.$inferSelect)[];
  enrollments: (typeof memberEnrollments.$inferSelect)[];
  currentEnrollment: (typeof memberEnrollments.$inferSelect) | null;
  daysLeft: number | null;
};

export type TimelineItem = {
  at: Date;
  kind: "counsel" | "comment" | "penalty" | "issue" | "audit";
  title: string;
  body: string | null;
  actor: string | null;
  href?: string;
};

const baseCols = {
  id: members.id,
  name: members.name,
  seatNo: seats.seatNo,
  zone: seats.zone,
  status: members.status,
  focusCare: members.focusCare,
  memberKind: members.memberKind,
  studentType: members.studentType,
  school: members.school,
  grade: members.grade,
  track: members.track,
  fieldNote: members.fieldNote,
};

export async function listMembers(ctx: Ctx, f: MemberListFilter = {}, db: Db = defaultDb, opts: { limit?: number; offset?: number; countOnly?: boolean } = {}): Promise<MemberRow[]> {
  const conds = [eq(members.branchId, ctx.branchId)];
  if (f.status) conds.push(eq(members.status, f.status));
  if (f.focusCare !== undefined) conds.push(eq(members.focusCare, f.focusCare));
  if (f.track) conds.push(eq(members.track, f.track));
  if (f.q?.trim()) {
    const q = `%${f.q.trim()}%`;
    conds.push(or(ilike(members.name, q), ilike(members.school, q), sql`cast(${seats.seatNo} as text) = ${f.q.trim()}`)!);
  }
  if (opts.countOnly) {
    return (await db.select({ n: sql<number>`count(*)::int` }).from(members).leftJoin(seats, eq(seats.id, members.seatId)).where(and(...conds))) as unknown as MemberRow[];
  }
  const cols = ctx.role === "assistant" ? baseCols : { ...baseCols, phone: members.phone };
  const query = db
    .select(cols)
    .from(members)
    .leftJoin(seats, eq(seats.id, members.seatId))
    .where(and(...conds))
    .orderBy(sql`${seats.seatNo} asc nulls last`, asc(members.name), asc(members.id));
  const rows = opts.limit ? await query.limit(opts.limit).offset(opts.offset ?? 0) : await query;
  return rows as MemberRow[];
}

export const MEMBER_PAGE_SIZE = 50;

/** 회원 목록을 한 쪽씩. 퇴원 회원이 쌓여도 한 번에 다 읽지 않는다. total 은 조건에 맞는 전체 수 */
export async function listMembersPage(ctx: Ctx, f: MemberListFilter = {}, page = 1, db: Db = defaultDb, pageSize = MEMBER_PAGE_SIZE): Promise<{ rows: MemberRow[]; total: number; page: number; pages: number }> {
  const all = await listMembers(ctx, f, db, { countOnly: true });
  const total = all.length ? Number((all[0] as unknown as { n: number }).n) : 0;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const p = Math.min(Math.max(1, Math.floor(page) || 1), pages);
  const rows = await listMembers(ctx, f, db, { limit: pageSize, offset: (p - 1) * pageSize });
  return { rows, total, page: p, pages };
}

export type MemberHit = { id: string; name: string; seatNo: number | null; status: MemberStatus; school: string | null; grade: string | null; phone?: string | null; guardianPhone?: string | null };

/**
 * 상단 검색창: 이름·학교·좌석번호, (조교가 아니면) 연락처 숫자로 회원을 찾는다. 등록 회원이 먼저 나온다.
 * 숫자 4자리 이상은 본인·보호자 연락처에서도 찾는다 — 전화가 왔을 때 뒷번호로 찾는 일이 많다.
 */
export async function searchMembers(ctx: Ctx, query: string, db: Db = defaultDb, limit = 30): Promise<MemberHit[]> {
  const q = query.trim();
  if (!q) return [];
  const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const canSeePhone = ctx.role !== "assistant";
  const digits = q.replace(/\D/g, "");
  const conds = [ilike(members.name, like), ilike(members.school, like)];
  if (/^\d{1,3}$/.test(q)) conds.push(eq(seats.seatNo, Number(q)));
  if (canSeePhone && digits.length >= 4) {
    const d = `%${digits}%`;
    conds.push(sql`regexp_replace(coalesce(${members.phone}, ''), '\\D', '', 'g') like ${d}`);
    conds.push(sql`exists (select 1 from ${memberGuardians} where ${memberGuardians.memberId} = ${members.id} and regexp_replace(coalesce(${memberGuardians.phone}, ''), '\\D', '', 'g') like ${d})`);
  }
  const rows = await db
    .select({ id: members.id, name: members.name, seatNo: seats.seatNo, status: members.status, school: members.school, grade: members.grade, phone: members.phone })
    .from(members)
    .leftJoin(seats, eq(seats.id, members.seatId))
    .where(and(eq(members.branchId, ctx.branchId), or(...conds)))
    .orderBy(sql`case ${members.status} when 'enrolled' then 0 when 'paused' then 1 when 'prospect' then 2 else 3 end`, sql`${seats.seatNo} asc nulls last`, asc(members.name))
    .limit(limit);
  return rows.map((r) => (canSeePhone ? r : { ...r, phone: undefined }));
}

/**
 * 재등록: 다음 등록기간을 하나 더 쌓는다. 회원 정보 수정 화면에서 날짜를 고치는 것과 결과는 같지만,
 * 버튼 한 번으로 끝나고 "기간을 고친 것인지 새로 등록한 것인지" 헷갈릴 일이 없다.
 * 기간을 주지 않으면 지난 기간 다음 날부터 같은 길이로 잡는다.
 */
export async function renewEnrollment(ctx: Ctx, id: string, input: { startDate?: string; endDate?: string; planType?: "regular" | "short" } = {}, db: Db = defaultDb): Promise<{ startDate: string; endDate: string }> {
  requireRole(ctx, ...MANAGER_ROLES);
  return db.transaction(async (tx) => {
    const before = await findOwned(ctx, id, tx);
    const [latest] = await tx.select().from(memberEnrollments).where(eq(memberEnrollments.memberId, id)).orderBy(desc(memberEnrollments.endDate)).limit(1);
    if (!latest && !(input.startDate && input.endDate)) throw new ValidationError("지난 등록기간이 없어 기간을 직접 적어야 합니다");
    const days = latest ? Math.round((toDate(latest.endDate).getTime() - toDate(latest.startDate).getTime()) / 86_400_000) : 0;
    const startDate = input.startDate || toDateKey(addDays(latest!.endDate, 1));
    const endDate = input.endDate || toDateKey(addDays(startDate, days));
    if (!isRealDate(startDate) || !isRealDate(endDate)) throw new ValidationError("등록기간 날짜가 올바르지 않습니다");
    if (endDate < startDate) throw new ValidationError("종료일은 시작일 이후여야 합니다");
    if (latest && startDate <= latest.endDate) throw new ValidationError(`지난 등록기간(~${latest.endDate})과 겹칩니다. 기간을 고치려면 정보 수정을 쓰세요`);
    await tx.insert(memberEnrollments).values({ memberId: id, startDate, endDate, planType: input.planType ?? (latest?.planType as "regular" | "short" | undefined) ?? "regular", note: null });
    await writeAudit(tx, ctx, "member", id, "update", { enrollment: latest ? `${latest.startDate}~${latest.endDate}` : null }, { renewed: `${startDate}~${endDate}`, name: before.m.name });
    return { startDate, endDate };
  });
}

/** 대시보드의 '기간 지난 회원' 일괄 처리. 한 명이 실패해도 나머지는 처리하고 실패한 사람을 돌려준다 */
export async function bulkSettleExpired(ctx: Ctx, ids: string[], intent: "renew" | "withdraw", db: Db = defaultDb, now: Date = new Date()): Promise<{ done: number; failed: { id: string; message: string }[] }> {
  requireRole(ctx, ...MANAGER_ROLES);
  let done = 0;
  const failed: { id: string; message: string }[] = [];
  for (const id of [...new Set(ids)].slice(0, 200)) {
    try {
      await db.transaction(async (tx) => {
        if (intent === "renew") await renewEnrollment(ctx, id, {}, tx);
        else await changeStatus(ctx, id, "withdrawn", tx, now);
      });
      done++;
    } catch (e) {
      failed.push({ id, message: e instanceof Error ? e.message : "처리 실패" });
    }
  }
  return { done, failed };
}

async function findOwned(ctx: Ctx, id: string, db: Db | Tx) {
  const [row] = await db
    .select({ m: members, seatNo: seats.seatNo, zone: seats.zone })
    .from(members)
    .leftJoin(seats, eq(seats.id, members.seatId))
    .where(and(eq(members.id, id), eq(members.branchId, ctx.branchId)))
    .limit(1);
  if (!row) throw new NotFoundError("회원을 찾을 수 없습니다");
  return row;
}

export async function getMember(ctx: Ctx, id: string, db: Db = defaultDb): Promise<MemberDetail> {
  const row = await findOwned(ctx, id, db);
  const enrollments = await db
    .select()
    .from(memberEnrollments)
    .where(eq(memberEnrollments.memberId, id))
    .orderBy(desc(memberEnrollments.startDate));
  const cur = currentEnrollment(enrollments, todayKey());
  const restricted = ctx.role === "assistant";
  const guardians = restricted ? [] : await db.select().from(memberGuardians).where(eq(memberGuardians.memberId, id));
  if (!restricted) {
    await db.insert(accessLogs).values({ actorId: ctx.userId, branchId: ctx.branchId, entity: "member", entityId: id });
  }
  return {
    ...row.m,
    phone: restricted ? null : row.m.phone,
    address: restricted ? null : row.m.address,
    birthDate: restricted ? null : row.m.birthDate,
    seatNo: row.seatNo,
    zone: row.zone,
    guardians,
    enrollments,
    currentEnrollment: cur,
    daysLeft: cur ? daysLeft(cur, todayKey()) : null,
  };
}

async function assertSeatInBranch(ctx: Ctx, seatId: string, db: Db | Tx) {
  const [seat] = await db.select().from(seats).where(and(eq(seats.id, seatId), eq(seats.branchId, ctx.branchId))).limit(1);
  if (!seat) throw new NotFoundError("좌석을 찾을 수 없습니다");
  return seat;
}

async function assertSeatFree(seatId: string, exceptMemberId: string | null, db: Db | Tx) {
  const conds = [eq(members.seatId, seatId), eq(members.status, "enrolled")];
  if (exceptMemberId) conds.push(ne(members.id, exceptMemberId));
  const [occupant] = await db.select({ name: members.name }).from(members).where(and(...conds)).limit(1);
  if (occupant) throw new ValidationError(`이미 사용 중인 좌석입니다 (${occupant.name})`);
}

function memberColumns(input: MemberInputParsed) {
  return {
    name: input.name,
    phone: input.phone ?? null,
    birthDate: input.birthDate ?? null,
    gender: input.gender ?? null,
    memberKind: input.memberKind,
    studentType: input.studentType ?? null,
    school: input.school ?? null,
    grade: input.grade ?? null,
    track: input.track ?? null,
    target: input.target ?? null,
    address: input.address ?? null,
    focusCare: input.focusCare,
    firstRegisteredAt: input.firstRegisteredAt ?? null,
    firstCounseledAt: input.firstCounseledAt ?? null,
    marketingOptIn: input.marketingOptIn ?? null,
    memo: input.memo ?? null,
    fieldNote: input.fieldNote ?? null,
  };
}

function parse(input: MemberInput): MemberInputParsed {
  const r = memberInputSchema.safeParse(input);
  if (!r.success) throw new ValidationError(r.error.issues.map((i) => i.message).join(", "));
  return r.data;
}

export async function createMember(ctx: Ctx, rawInput: MemberInput, db: Db = defaultDb): Promise<string> {
  requireRole(ctx, ...MANAGER_ROLES);
  const input = parse(rawInput);
  const seatId = input.status === "enrolled" ? (input.seatId ?? null) : null;
  return db.transaction(async (tx) => {
    if (seatId) {
      await assertSeatInBranch(ctx, seatId, tx);
      await assertSeatFree(seatId, null, tx);
    }
    const defs = await customFieldsFor(ctx, "member", tx);
    const custom = validateCustomValues(defs, input.custom ?? {});
    const [m] = await tx
      .insert(members)
      .values({ ...memberColumns(input), branchId: ctx.branchId, status: input.status, seatId, custom })
      .returning();
    const g = input.guardian;
    if (g && (g.name || g.phone)) {
      await tx.insert(memberGuardians).values({ memberId: m.id, name: g.name ?? null, relation: g.relation ?? null, phone: g.phone ?? null });
    }
    if (input.enrollment) {
      await tx.insert(memberEnrollments).values({ memberId: m.id, ...input.enrollment, note: input.enrollment.note ?? null });
    }
    await writeAudit(tx, ctx, "member", m.id, "create", null, { name: m.name, status: m.status, seatId });
    return m.id;
  });
}

export async function updateMember(ctx: Ctx, id: string, rawInput: MemberInput, db: Db = defaultDb, today: string = todayKey()): Promise<void> {
  requireRole(ctx, ...MANAGER_ROLES);
  const input = parse(rawInput);
  await db.transaction(async (tx) => {
    const before = await findOwned(ctx, id, tx);
    const cols = memberColumns(input);
    const defs = await customFieldsFor(ctx, "member", tx);
    const custom = input.custom ? { ...before.m.custom, ...validateCustomValues(defs, input.custom) } : before.m.custom;
    await tx.update(members).set({ ...cols, custom }).where(eq(members.id, id));

    const g = input.guardian;
    if (g) {
      const [existing] = await tx.select().from(memberGuardians).where(eq(memberGuardians.memberId, id)).limit(1);
      const vals = { name: g.name ?? null, relation: g.relation ?? null, phone: g.phone ?? null };
      if (existing) await tx.update(memberGuardians).set(vals).where(eq(memberGuardians.id, existing.id));
      else if (vals.name || vals.phone) await tx.insert(memberGuardians).values({ memberId: id, ...vals });
    }
    const e = input.enrollment;
    if (e) {
      const [latest] = await tx.select().from(memberEnrollments).where(eq(memberEnrollments.memberId, id)).orderBy(desc(memberEnrollments.startDate)).limit(1);
      const vals = { startDate: e.startDate, endDate: e.endDate, planType: e.planType, note: e.note ?? null };
      if (!latest) await tx.insert(memberEnrollments).values({ memberId: id, ...vals });
      else {
        // 등록기간 한 건이 결제 한 건이다. 지난 기간이 끝난 뒤에 시작하는 기간은 재등록이므로 새로 쌓는다 —
        // 같은 줄을 덮어쓰면 지난달 결제(완료)가 새 기간에 그대로 붙어, 이번 달은 받을 돈으로 잡히지 않는다.
        // 아직 시작도 안 했고 결제 기록도 없는 기간을 통째로 옮기는 것은 오타 수정으로 본다.
        const [payment] = await tx.select({ id: seatPayments.id }).from(seatPayments).where(eq(seatPayments.enrollmentId, latest.id)).limit(1);
        const renewal = e.startDate > latest.endDate && (latest.startDate <= today || payment !== undefined);
        if (renewal) await tx.insert(memberEnrollments).values({ memberId: id, ...vals });
        else {
          await tx.update(memberEnrollments).set(vals).where(eq(memberEnrollments.id, latest.id));
          // 아직 받지 않은 결제 건은 고친 기간을 따라간다 (받은 건은 그때의 기간을 기록으로 남긴다)
          await tx.update(seatPayments).set({ periodStart: e.startDate, periodEnd: e.endDate }).where(and(eq(seatPayments.enrollmentId, latest.id), eq(seatPayments.status, "pending")));
        }
      }
    }
    const changed: Record<string, [unknown, unknown]> = {};
    for (const k of Object.keys(cols) as (keyof typeof cols)[]) {
      if ((before.m[k] ?? null) !== (cols[k] ?? null)) changed[k] = [before.m[k] ?? null, cols[k] ?? null];
    }
    if (Object.keys(changed).length) {
      const b: Record<string, unknown> = {};
      const a: Record<string, unknown> = {};
      for (const [k, [x, y]] of Object.entries(changed)) {
        b[k] = x;
        a[k] = y;
      }
      await writeAudit(tx, ctx, "member", id, "update", b, a);
    }
  });
}

export async function changeStatus(ctx: Ctx, id: string, status: MemberStatus, db: Db = defaultDb, now: Date = new Date()): Promise<void> {
  requireRole(ctx, ...MANAGER_ROLES);
  await db.transaction(async (tx) => {
    const before = await findOwned(ctx, id, tx);
    const keepSeat = status === "enrolled" || status === "paused";
    const seatId = keepSeat ? before.m.seatId : null;
    // 휴원 중인 회원의 자리는 비어 보여서 다른 회원이 배정받을 수 있다. 등록으로 되돌릴 때 그 자리가 찼으면
    // 유일 제약 오류(오류 화면)로 끝나지 않게 먼저 알려 준다
    if (status === "enrolled" && seatId) {
      const [occupant] = await tx.select({ name: members.name }).from(members).where(and(eq(members.seatId, seatId), eq(members.status, "enrolled"), ne(members.id, id))).limit(1);
      if (occupant) throw new ValidationError(`원래 좌석(${before.seatNo ?? "-"}번)은 지금 다른 회원(${occupant.name})이 쓰고 있습니다. 좌석 배정에서 다른 좌석을 고른 뒤 등록으로 바꾸세요`);
    }
    const withdrawnAt = status === "withdrawn" ? (before.m.withdrawnAt ?? toDateKey(now)) : null;
    await tx.update(members).set({ status, seatId, withdrawnAt }).where(eq(members.id, id));
    // 퇴원·상담으로 바뀌면 앞날 식사 주문도 취소한다 (마감이 지나 이미 업체에 넘어간 것은 남긴다)
    if (!keepSeat) await cancelOpenOrders(ctx, id, now, tx);
    await writeAudit(tx, ctx, "member", id, "status", { status: before.m.status, seatId: before.m.seatId }, { status, seatId });
  });
}

export async function assignSeat(ctx: Ctx, id: string, seatId: string | null, db: Db = defaultDb): Promise<void> {
  requireRole(ctx, ...MANAGER_ROLES);
  await db.transaction(async (tx) => {
    const before = await findOwned(ctx, id, tx);
    if (seatId) {
      await assertSeatInBranch(ctx, seatId, tx);
      await assertSeatFree(seatId, id, tx);
    }
    await tx.update(members).set({ seatId }).where(eq(members.id, id));
    await writeAudit(tx, ctx, "member", id, "seat", { seatId: before.m.seatId, seatNo: before.seatNo }, { seatId });
  });
}

/**
 * 회원을 다른 지점으로 옮긴다. 지점을 넘나드는 일이라 본사 관리자만 할 수 있다.
 *
 * 무엇이 따라가고 무엇이 남는가:
 * - **따라감** — 사람에 관한 기록. 상담일지(코멘트 포함), 회원 파일, HERO 진단, 학부모·등록기간.
 *   받는 지점이 이어서 관리하려면 지난 상담 내용이 보여야 한다.
 * - **남음** — 그 지점에서 일어난 운영·정산 기록. 라운딩 체크, 식사 주문·정산, 모의고사 신청,
 *   이슈, 알림톡 발송 이력. 옮겼다고 지난달 벌점 통계나 식사 정산 금액이 바뀌면 안 된다.
 *
 * 좌석은 비운 채로 옮긴다. 받는 지점에서 자리를 정하는 것이 맞기 때문이다.
 */
export async function transferMember(ctx: Ctx, id: string, toBranchId: string, db: Db = defaultDb): Promise<void> {
  requireRole(ctx, "hq_admin");
  await db.transaction(async (tx) => {
    const before = await findOwned(ctx, id, tx);
    if (toBranchId === ctx.branchId) throw new ValidationError("이미 이 지점 소속입니다");
    const [to] = await tx.select({ id: branches.id, name: branches.name }).from(branches).where(and(eq(branches.id, toBranchId), eq(branches.active, true))).limit(1);
    if (!to) throw new NotFoundError("옮길 지점을 찾을 수 없습니다");

    await tx.update(members).set({ branchId: toBranchId, seatId: null }).where(eq(members.id, id));
    // 사람에 관한 기록만 따라간다
    await tx.update(counselLogs).set({ branchId: toBranchId }).where(eq(counselLogs.memberId, id));
    await tx.update(memberFiles).set({ branchId: toBranchId }).where(eq(memberFiles.memberId, id));
    await tx.update(heroLinks).set({ branchId: toBranchId }).where(eq(heroLinks.memberId, id));

    await writeAudit(tx, ctx, "member", id, "update", { branch: ctx.branchName, seatNo: before.seatNo }, { movedTo: to.name, seatCleared: true });
  });
}

export type BranchOption = { id: string; name: string };

/** 회원을 옮길 수 있는 지점 목록 (본사 관리자 화면용, 지금 지점 제외) */
export async function transferTargets(ctx: Ctx, db: Db = defaultDb): Promise<BranchOption[]> {
  if (ctx.role !== "hq_admin") return [];
  return db
    .select({ id: branches.id, name: branches.name })
    .from(branches)
    .where(and(eq(branches.active, true), ne(branches.id, ctx.branchId)))
    .orderBy(asc(branches.code));
}

export type SeatOccupancy = { seatId: string; seatNo: number; zone: string; active: boolean; memberId: string | null; memberName: string | null };

export async function listSeatsWithOccupant(ctx: Ctx, db: Db = defaultDb): Promise<SeatOccupancy[]> {
  const rows = await db
    .select({ seatId: seats.id, seatNo: seats.seatNo, zone: seats.zone, active: seats.active, memberId: members.id, memberName: members.name })
    .from(seats)
    .leftJoin(members, and(eq(members.seatId, seats.id), eq(members.status, "enrolled")))
    .where(eq(seats.branchId, ctx.branchId))
    .orderBy(asc(seats.sort), asc(seats.seatNo));
  return rows;
}

export async function memberTimeline(ctx: Ctx, id: string, db: Db = defaultDb): Promise<TimelineItem[]> {
  await findOwned(ctx, id, db);
  const items: TimelineItem[] = [];

  if (ctx.role !== "assistant") {
    const logs = await db
      .select({ l: counselLogs, issueByName: users.name })
      .from(counselLogs)
      .leftJoin(users, eq(users.id, counselLogs.issueBy))
      .where(eq(counselLogs.memberId, id));
    for (const { l, issueByName } of logs) {
      const label = l.logType === "weekly" ? "주간 상담" : "집중관리 일지";
      if (l.issueText) items.push({ at: l.issueAt ?? l.createdAt, kind: "counsel", title: `${label} · 정보 및 이슈 (${l.periodDate})`, body: l.issueText, actor: issueByName, href: `/counsel/logs/${l.id}` });
      if (l.resolutionText) items.push({ at: l.resolutionAt ?? l.updatedAt, kind: "counsel", title: `${label} · 해결 내용 (${l.periodDate})`, body: l.resolutionText, actor: null, href: `/counsel/logs/${l.id}` });
    }
    const comments = await db
      .select({ c: counselComments, author: users.name, logId: counselLogs.id })
      .from(counselComments)
      .innerJoin(counselLogs, eq(counselLogs.id, counselComments.logId))
      .leftJoin(users, eq(users.id, counselComments.authorId))
      .where(eq(counselLogs.memberId, id));
    for (const { c, author, logId } of comments) items.push({ at: c.createdAt, kind: "comment", title: "코멘트", body: c.body, actor: author, href: `/counsel/logs/${logId}` });
  }

  const penalties = await db
    .select({ c: checks, rule: penaltyRules.name, by: users.name })
    .from(checks)
    .leftJoin(penaltyRules, eq(penaltyRules.id, checks.penaltyRuleId))
    .leftJoin(users, eq(users.id, checks.createdBy))
    .where(and(eq(checks.memberId, id), eq(checks.grade, "p")));
  for (const { c, rule, by } of penalties) {
    const where = c.itemKey === "round" ? `R${c.roundNo}` : c.itemKey;
    items.push({ at: c.createdAt, kind: "penalty", title: `벌점 ${c.points}점 · ${rule ?? "규칙 없음"} (${c.date} ${where})`, body: c.note, actor: by });
  }

  const issueRows = await db
    .select({ i: issues, by: users.name })
    .from(issues)
    .leftJoin(users, eq(users.id, issues.reportedBy))
    .where(eq(issues.memberId, id));
  for (const { i, by } of issueRows) items.push({ at: i.createdAt, kind: "issue", title: `이슈 · ${i.title}`, body: i.body, actor: by, href: `/issues/${i.id}` });

  const audits = await db
    .select({ a: auditLogs, by: users.name })
    .from(auditLogs)
    .leftJoin(users, eq(users.id, auditLogs.actorId))
    .where(and(eq(auditLogs.entity, "member"), eq(auditLogs.entityId, id)));
  const actionLabel: Record<string, string> = { create: "회원 등록", update: "정보 수정", status: "상태 변경", seat: "좌석 변경" };
  for (const { a, by } of audits) {
    items.push({ at: a.at, kind: "audit", title: actionLabel[a.action] ?? a.action, body: a.after ? JSON.stringify(a.after) : null, actor: by });
  }

  return items.sort((x, y) => y.at.getTime() - x.at.getTime());
}
