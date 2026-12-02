import { and, asc, eq, gte, lte, sql } from "drizzle-orm";
import { db as defaultDb, type Db } from "@/db/client";
import { checks, memberEnrollments, memberGuardians, members, seats, type MemberStatus } from "@/db/schema";
import { writeAudit } from "@/lib/audit";
import { MANAGER_ROLES, requireRole, type Ctx } from "@/lib/auth/ctx";
import { ValidationError } from "@/lib/errors";
import { monthDates } from "@/lib/rules/meals";
import { monthlySettlement } from "@/modules/meals/repo";
import { STATUS_LABEL } from "@/modules/members/schema";
import { roundGrid } from "@/modules/mock-exams/repo";
import { PAYMENT_STATUS_LABEL, paymentTargets } from "@/modules/payments/repo";

export const EXPORT_KINDS = ["members", "payments", "meals", "mock-exam", "rounding"] as const;
export type ExportKind = (typeof EXPORT_KINDS)[number];
export type ExportTable = { name: string; header: string[]; rows: (string | number | null)[][] };

const MONTH = /^\d{4}-\d{2}$/;

/**
 * 화면의 표를 엑셀로 가져갈 수 있게 표 하나로 만든다(세무·본사 보고용). 지점장·본사만 쓸 수 있고,
 * 개인정보가 통째로 나가는 일이라 누가 무엇을 몇 줄 내려받았는지 감사 로그에 남긴다.
 */
export async function buildExport(ctx: Ctx, kind: ExportKind, params: { month?: string; status?: string; range?: string; id?: string }, db: Db = defaultDb): Promise<ExportTable> {
  requireRole(ctx, ...MANAGER_ROLES);
  const table = await build(ctx, kind, params, db);
  await writeAudit(db, ctx, "export", ctx.branchId, "create", null, { kind, name: table.name, rows: table.rows.length });
  return table;
}

async function build(ctx: Ctx, kind: ExportKind, p: { month?: string; status?: string; range?: string; id?: string }, db: Db): Promise<ExportTable> {
  if (kind === "members") {
    const status = (Object.keys(STATUS_LABEL) as MemberStatus[]).find((s) => s === p.status);
    const rows = await db
      .select({
        m: members,
        seatNo: seats.seatNo,
        gName: sql<string | null>`(select g.name from ${memberGuardians} g where g.member_id = ${members.id} order by g.primary_contact desc limit 1)`,
        gPhone: sql<string | null>`(select g.phone from ${memberGuardians} g where g.member_id = ${members.id} order by g.primary_contact desc limit 1)`,
        start: sql<string | null>`(select e.start_date::text from ${memberEnrollments} e where e.member_id = ${members.id} order by e.end_date desc limit 1)`,
        end: sql<string | null>`(select e.end_date::text from ${memberEnrollments} e where e.member_id = ${members.id} order by e.end_date desc limit 1)`,
      })
      .from(members)
      .leftJoin(seats, eq(seats.id, members.seatId))
      .where(and(eq(members.branchId, ctx.branchId), status ? eq(members.status, status) : undefined))
      .orderBy(sql`${seats.seatNo} asc nulls last`, asc(members.name));
    return {
      name: `회원명단${status ? `-${STATUS_LABEL[status]}` : ""}`,
      header: ["좌석", "이름", "상태", "구분", "TYPE", "학교", "학년", "계열", "연락처", "보호자", "보호자 연락처", "등록 시작일", "등록 종료일", "집중관리", "첫 등원일", "퇴원일", "메모"],
      rows: rows.map(({ m, seatNo, gName, gPhone, start, end }) => [seatNo, m.name, STATUS_LABEL[m.status], m.memberKind === "adult" ? "성인" : "학생", m.studentType, m.school, m.grade, m.track, m.phone, gName, gPhone, start, end, m.focusCare ? "O" : "", m.firstRegisteredAt, m.withdrawnAt, m.memo]),
    };
  }
  if (kind === "payments") {
    const rows = await paymentTargets(ctx, { all: p.range === "all" }, db);
    return {
      name: `결제대상${p.range === "all" ? "-전체" : ""}`,
      header: ["좌석", "이름", "구분", "등급", "등록 시작일", "등록 종료일", "금액", "할인", "청구", "결제일", "결제액", "상태", "저장 여부", "메모"],
      rows: rows.map((r) => [r.seatNo, r.memberName, r.memberKind === "adult" ? "성인" : "학생", r.planName, r.periodStart, r.periodEnd, r.baseAmount, r.discount, r.amount, r.paidAt, r.paidAmount, PAYMENT_STATUS_LABEL[r.status], r.id ? "저장됨" : "초안", r.note]),
    };
  }
  if (kind === "meals") {
    if (!p.month || !MONTH.test(p.month)) throw new ValidationError("월(YYYY-MM)을 지정하세요");
    const st = await monthlySettlement(ctx, p.month, db);
    return {
      name: `식사정산-${p.month}`,
      header: ["좌석", "이름", "식수", "금액", "결제일", "결제액", "미수", "메모"],
      rows: [...st.rows.map((r) => [r.seatNo, r.name, r.mealCount, r.amount, r.paidAt, r.paidAmount, r.balance, r.note]), [null, "합계", st.totals.mealCount, st.totals.amount, null, st.totals.paidAmount, st.totals.amount - st.totals.paidAmount, null]],
    };
  }
  if (kind === "mock-exam") {
    if (!p.id) throw new ValidationError("회차를 지정하세요");
    const g = await roundGrid(ctx, p.id, db);
    return {
      name: `모의고사-${g.round.yearMonth}-${g.round.name}`,
      header: ["좌석", "이름", "계열", "과목", "결제일", "결제액", "비고"],
      rows: g.rows.filter((r) => r.applied).map((r) => [r.seatNo, r.name, r.track ?? r.memberTrack, r.subjects, r.paidAt, r.paidAmount, r.note]),
    };
  }
  // rounding: 회원별 한 달 요약
  if (!p.month || !MONTH.test(p.month)) throw new ValidationError("월(YYYY-MM)을 지정하세요");
  const dates = monthDates(p.month);
  const rows = await db
    .select({
      name: members.name,
      seatNo: seats.seatNo,
      attended: sql<number>`count(*) filter (where ${checks.itemKey} = 'attendance' and ${checks.grade} = 'a')::int`,
      attendanceDays: sql<number>`count(*) filter (where ${checks.itemKey} = 'attendance')::int`,
      penalties: sql<number>`count(*) filter (where ${checks.grade} = 'p')::int`,
      points: sql<number>`coalesce(sum(${checks.points}) filter (where ${checks.grade} = 'p'), 0)::int`,
      absent: sql<number>`count(*) filter (where ${checks.itemKey} = 'round' and ${checks.grade} = 'na')::int`,
      b: sql<number>`count(*) filter (where ${checks.itemKey} = 'round' and ${checks.grade} = 'b')::int`,
    })
    .from(checks)
    .innerJoin(members, eq(members.id, checks.memberId))
    .leftJoin(seats, eq(seats.id, members.seatId))
    .where(and(eq(checks.branchId, ctx.branchId), gte(checks.date, dates[0]), lte(checks.date, dates[dates.length - 1])))
    .groupBy(members.id, members.name, seats.seatNo)
    .orderBy(sql`${seats.seatNo} asc nulls last`, asc(members.name));
  return {
    name: `라운딩요약-${p.month}`,
    header: ["좌석", "이름", "출석 a 일수", "출석 기록 일수", "벌점 건수", "벌점 합계", "라운딩 b 횟수", "라운딩 부재 횟수"],
    rows: rows.map((r) => [r.seatNo, r.name, r.attended, r.attendanceDays, r.penalties, r.points, r.b, r.absent]),
  };
}
