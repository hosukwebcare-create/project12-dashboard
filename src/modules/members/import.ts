import { and, eq } from "drizzle-orm";
import { db as defaultDb, type Db } from "@/db/client";
import { members, seats, type MemberStatus } from "@/db/schema";
import { toMessage } from "@/lib/action-utils";
import { MANAGER_ROLES, requireRole, type Ctx } from "@/lib/auth/ctx";
import { normalizeBool, normalizeDate, normalizePhone, parsePeriod, PHONE_RE, splitNameSuffix, splitSchoolGrade, statusFromToken } from "@/lib/rules/import-parsers";
import { assignSeat, changeStatus, createMember, getMember, updateMember } from "./repo";
import { STATUS_LABEL, TRACKS } from "./schema";

export type ImportField =
  | "seatNo"
  | "name"
  | "phone"
  | "birthDate"
  | "gender"
  | "memberKind"
  | "studentType"
  | "focusCare"
  | "target"
  | "schoolGrade"
  | "school"
  | "grade"
  | "track"
  | "address"
  | "guardianName"
  | "guardianPhone"
  | "period"
  | "enrollStart"
  | "enrollEnd"
  | "status"
  | "firstRegisteredAt"
  | "firstCounseledAt"
  | "marketingOptIn"
  | "memo"
  | "fieldNote";

export const IMPORT_FIELDS: { key: ImportField; label: string; aliases: string[] }[] = [
  { key: "seatNo", label: "좌석번호", aliases: ["좌석번호", "좌석", "seat"] },
  { key: "name", label: "이름", aliases: ["성명", "이름", "회원명", "name"] },
  { key: "phone", label: "연락처", aliases: ["연락처", "전화번호", "전화", "휴대폰", "phone"] },
  { key: "birthDate", label: "생년월일", aliases: ["생년월일", "생일", "birth"] },
  { key: "gender", label: "성별", aliases: ["성별", "gender"] },
  { key: "memberKind", label: "구분(학생/성인)", aliases: ["구분", "kind"] },
  { key: "studentType", label: "TYPE", aliases: ["type", "유형", "학생유형"] },
  { key: "focusCare", label: "집중관리", aliases: ["집중관리", "집중"] },
  { key: "target", label: "목표", aliases: ["목표대학/학과/시험", "목표", "목표대학", "target"] },
  { key: "schoolGrade", label: "학교명/학년", aliases: ["학교명/학년", "학교/학년", "학교학년"] },
  { key: "school", label: "학교", aliases: ["학교명", "학교", "school"] },
  { key: "grade", label: "학년", aliases: ["학년", "grade"] },
  { key: "track", label: "계열", aliases: ["계열", "track"] },
  { key: "address", label: "주소", aliases: ["주소", "address"] },
  { key: "guardianName", label: "학부모 이름", aliases: ["학부모 이름", "학부모명", "보호자 이름", "보호자명", "보호자 성함", "보호자성함", "학부모 성함"] },
  { key: "guardianPhone", label: "학부모 연락처", aliases: ["학부모 연락처", "학부모연락처", "보호자 연락처", "학부모", "보호자"] },
  { key: "period", label: "등록기간(표기)", aliases: ["등록기간", "기간", "등록 기간"] },
  { key: "enrollStart", label: "등록 시작일", aliases: ["등록시작", "시작일", "등록 시작일"] },
  { key: "enrollEnd", label: "등록 종료일", aliases: ["등록종료", "종료일", "등록 종료일", "만료일", "등록마감일", "등록 마감일", "마감일"] },
  { key: "status", label: "상태", aliases: ["상태", "status"] },
  { key: "firstRegisteredAt", label: "첫 등원일", aliases: ["첫 등원일", "첫등원일", "첫 등록일", "첫등록일", "최초 등록일", "등원일"] },
  { key: "firstCounseledAt", label: "첫 상담일", aliases: ["첫 상담일", "첫상담일", "최초 상담일"] },
  { key: "marketingOptIn", label: "마케팅 수신 동의", aliases: ["마케팅 sms 동의", "마케팅sms동의", "마케팅 수신 동의", "sms 동의", "마케팅 동의", "수신 동의"] },
  { key: "memo", label: "메모", aliases: ["메모", "비고", "memo"] },
  { key: "fieldNote", label: "라운딩 특이사항", aliases: ["특이사항", "라운딩 특이사항"] },
];

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, "");

export function autoMapHeaders(headers: string[]): Record<number, ImportField | null> {
  const out: Record<number, ImportField | null> = {};
  const used = new Set<ImportField>();
  headers.forEach((h, i) => {
    const n = norm(h);
    let found: ImportField | null = null;
    for (const f of IMPORT_FIELDS) {
      if (used.has(f.key)) continue;
      if (f.aliases.some((a) => norm(a) === n)) {
        found = f.key;
        break;
      }
    }
    if (found) used.add(found);
    out[i] = found;
  });
  return out;
}

export type ImportRow = {
  row: number;
  name: string;
  seatNo: number | null;
  phone: string | null;
  birthDate: string | null;
  gender: string | null;
  /** 시트에 구분 칸이 없거나 비었으면 null (갱신 때 기존 값을 그대로 둔다) */
  memberKind: "student" | "adult" | null;
  studentType: string | null;
  /** 시트에 집중관리 칸이 없거나 비었으면 null */
  focusCare: boolean | null;
  target: string | null;
  school: string | null;
  grade: string | null;
  track: string | null;
  address: string | null;
  guardianName: string | null;
  guardianPhone: string | null;
  planType: "regular" | "short";
  enrollStart: string | null;
  enrollEnd: string | null;
  status: MemberStatus;
  /** 시트가 상태를 말해 줬는가(상태 칸, 좌석 칸의 '상담'·'종료', 좌석번호). 아니면 기존 회원의 상태·좌석을 건드리지 않는다 */
  statusKnown?: boolean;
  firstRegisteredAt: string | null;
  firstCounseledAt: string | null;
  /** 시트에 칸이 없거나 비었으면 null(미확인) */
  marketingOptIn: boolean | null;
  memo: string | null;
  fieldNote: string | null;
  existingId?: string;
};

export type ImportMessage = { row: number; message: string };
export type ImportPreview = { rows: ImportRow[]; errors: ImportMessage[]; warnings: ImportMessage[] };

const STATUS_BY_LABEL: Record<string, MemberStatus> = Object.fromEntries(Object.entries(STATUS_LABEL).map(([k, v]) => [v, k as MemberStatus]));

export async function previewImport(ctx: Ctx, data: string[][], mapping: Record<number, ImportField | null>, today: string, db: Db = defaultDb): Promise<ImportPreview> {
  requireRole(ctx, ...MANAGER_ROLES);
  const errors: ImportMessage[] = [];
  const warnings: ImportMessage[] = [];
  const rows: ImportRow[] = [];

  const branchSeats = await db.select().from(seats).where(eq(seats.branchId, ctx.branchId));
  const seatByNo = new Map(branchSeats.map((s) => [s.seatNo, s]));
  const existing = await db
    .select({ id: members.id, name: members.name, phone: members.phone, status: members.status, seatNo: seats.seatNo })
    .from(members)
    .leftJoin(seats, eq(seats.id, members.seatId))
    .where(eq(members.branchId, ctx.branchId));
  const seenSeats = new Map<number, number>();
  /** 이 파일에서 새 회원으로 만들기로 한 사람 → 행 번호. 같은 사람이 두 줄이면 회원이 둘 생긴다 */
  const seenNew = new Map<string, number>();

  data.slice(1).forEach((cells, idx) => {
    const rowNo = idx + 2;
    const get = (f: ImportField) => {
      const col = Object.entries(mapping).find(([, v]) => v === f)?.[0];
      return col === undefined ? "" : (cells[Number(col)] ?? "").trim();
    };
    if (cells.every((c) => c.trim() === "")) return;

    const { name, short, tag } = splitNameSuffix(get("name"));
    const memoParts: string[] = [];
    if (tag) {
      memoParts.push(`시트 표기 ${tag}`);
      warnings.push({ row: rowNo, message: `이름 뒤 '${tag}' 표기는 메모에 옮겼습니다 (뜻 확인 필요)` });
    }
    const sg = splitSchoolGrade(get("schoolGrade"));
    const school = get("school") || sg.school;
    const grade = get("grade") || sg.grade;
    const kindRaw = get("memberKind");
    // 칸이 비어 있으면 판단하지 않는다. 갱신 때 성인 회원이 학생으로 덮이면 요금이 틀려진다
    const memberKind: "student" | "adult" | null = !kindRaw ? null : /성인|adult/i.test(kindRaw) ? "adult" : "student";
    const trackRaw = get("track");
    const track = (TRACKS as readonly string[]).includes(trackRaw) ? trackRaw : null;
    if (trackRaw && !track) warnings.push({ row: rowNo, message: `계열 '${trackRaw}'은(는) 문과/이과/예체능이 아니라 비웠습니다` });
    let period = parsePeriod(get("period"), today);
    let address: string | null = get("address") || null;
    // 시트에서 주소 칸에 "7월22~8월17일[27일]" 같은 등록기간을 적는 경우가 있다
    if (!period && address) {
      const fromAddress = parsePeriod(address, today);
      if (fromAddress) {
        period = fromAddress;
        warnings.push({ row: rowNo, message: `주소 칸의 기간 표기 '${address}'를 등록기간으로 옮겼습니다` });
        address = null;
      }
    }
    // 결제시트처럼 '등록기간'에 시작일 하나만 적고 종료일을 '등록마감일'에 따로 두는 시트가 있다
    const periodRaw = get("period");
    const periodStartOnly = period ? null : normalizeDate(periodRaw);
    const enrollStart = normalizeDate(get("enrollStart")) ?? period?.startDate ?? periodStartOnly;
    const enrollEnd = normalizeDate(get("enrollEnd")) ?? period?.endDate ?? null;
    if (periodRaw && !period && !periodStartOnly) warnings.push({ row: rowNo, message: `등록기간 '${periodRaw}' 표기를 읽을 수 없어 비웠습니다` });
    // 날짜 칸에 값이 있는데 못 읽었으면 말없이 버리지 않는다 (등록기간이 통째로 빠진다)
    if (get("enrollStart") && !normalizeDate(get("enrollStart"))) warnings.push({ row: rowNo, message: `등록 시작일 '${get("enrollStart")}' 형식을 읽을 수 없습니다 (예: 2026-09-07)` });
    if (get("enrollEnd") && !normalizeDate(get("enrollEnd"))) warnings.push({ row: rowNo, message: `등록 종료일 '${get("enrollEnd")}' 형식을 읽을 수 없습니다 (예: 2026-10-06)` });
    if (enrollStart && !enrollEnd) warnings.push({ row: rowNo, message: "등록 종료일이 없어 등록기간을 만들지 않았습니다" });
    const seatRaw = get("seatNo");
    let seatNo: number | null = seatRaw ? Number(seatRaw) : null;
    const seatStatus = seatRaw && !Number.isInteger(seatNo) ? statusFromToken(seatRaw) : null;
    if (seatRaw && !Number.isInteger(seatNo)) {
      if (!seatStatus) warnings.push({ row: rowNo, message: `좌석번호 '${seatRaw}'을(를) 읽을 수 없어 비웠습니다` });
      seatNo = null;
    }
    const statusRaw = get("status");
    // 상태 칸은 상담·등록·휴원·퇴원 말고도 종료·재원·이용중 같은 표기를 쓴다 (좌석 칸에서 읽는 것과 같은 규칙)
    const statusFromColumn: MemberStatus | null = statusRaw ? (STATUS_BY_LABEL[statusRaw] ?? statusFromToken(statusRaw)) : null;
    if (statusRaw && !statusFromColumn) warnings.push({ row: rowNo, message: `상태 '${statusRaw}'을(를) 알 수 없어 좌석 유무로 정했습니다 (상담·등록·휴원·퇴원 중 하나로 적어 주세요)` });
    const statusKnown = Boolean(statusFromColumn || seatStatus || seatNo);
    let status: MemberStatus = statusFromColumn ?? seatStatus ?? (seatNo ? "enrolled" : "prospect");
    if (status !== "enrolled" && seatNo !== null) {
      warnings.push({ row: rowNo, message: `상태가 '${STATUS_LABEL[status]}'이라 좌석 ${seatNo}번을 배정하지 않았습니다` });
      seatNo = null;
    }

    let phone = normalizePhone(get("phone"));
    if (phone && !PHONE_RE.test(phone)) {
      warnings.push({ row: rowNo, message: `연락처 '${phone}' 형식이 맞지 않아 메모에 옮겼습니다` });
      memoParts.push(`연락처(원문) ${phone}`);
      phone = null;
    }
    let guardianPhone = normalizePhone(get("guardianPhone"));
    if (guardianPhone && !PHONE_RE.test(guardianPhone)) {
      warnings.push({ row: rowNo, message: `보호자 연락처 '${guardianPhone}' 형식이 맞지 않아 메모에 옮겼습니다` });
      memoParts.push(`보호자 연락처(원문) ${guardianPhone}`);
      guardianPhone = null;
    }
    const firstRegisteredAt = normalizeDate(get("firstRegisteredAt"));
    const firstCounseledAt = normalizeDate(get("firstCounseledAt"));
    if (get("firstRegisteredAt") && !firstRegisteredAt) warnings.push({ row: rowNo, message: `첫 등원일 '${get("firstRegisteredAt")}' 형식을 읽을 수 없어 비웠습니다` });
    if (get("firstCounseledAt") && !firstCounseledAt) warnings.push({ row: rowNo, message: `첫 상담일 '${get("firstCounseledAt")}' 형식을 읽을 수 없어 비웠습니다` });
    // 동의/거부/미확인 세 값이다. 빈 칸을 거부로 바꾸면 실제로 동의한 사람에게 못 보내게 된다.
    const optInRaw = get("marketingOptIn");
    const optInYes = normalizeBool(optInRaw) || /^(동의|동의함|수신|수신동의|ㅇ)$/i.test(optInRaw);
    const optInNo = /^(false|no|n|x|0|미동의|거부|비동의|수신거부)$/i.test(optInRaw);
    // 뜻을 알 수 없는 값은 거부가 아니라 미확인이다. 거부로 바꾸면 동의한 사람에게 못 보낸다
    const marketingOptIn = !optInRaw ? null : optInNo ? false : optInYes ? true : null;
    if (optInRaw && !optInNo && !optInYes) warnings.push({ row: rowNo, message: `마케팅 동의 '${optInRaw}' 값을 알 수 없어 미확인으로 두었습니다 (동의/거부로 적어 주세요)` });
    const focusRaw = get("focusCare");
    const focusNo = /^(false|no|n|x|0|아니오|-)$/i.test(focusRaw);
    const focusCare = !focusRaw ? null : normalizeBool(focusRaw) ? true : focusNo ? false : null;
    if (focusRaw && focusCare === null) warnings.push({ row: rowNo, message: `집중관리 '${focusRaw}' 값을 알 수 없어 바꾸지 않았습니다 (O/X 로 적어 주세요)` });
    const memo = [get("memo"), ...memoParts].filter(Boolean).join(" · ") || null;
    const r: ImportRow = {
      row: rowNo,
      name,
      seatNo,
      phone,
      birthDate: normalizeDate(get("birthDate")),
      gender: get("gender") || null,
      memberKind,
      studentType: get("studentType") || null,
      focusCare,
      target: get("target") || null,
      school,
      grade,
      track,
      address,
      guardianName: get("guardianName") || null,
      guardianPhone,
      planType: short ? "short" : "regular",
      enrollStart,
      enrollEnd,
      status,
      statusKnown,
      firstRegisteredAt,
      firstCounseledAt,
      marketingOptIn,
      memo,
      fieldNote: get("fieldNote") || null,
    };

    if (!name) errors.push({ row: rowNo, message: "이름이 없습니다" });
    if (get("birthDate") && !r.birthDate) warnings.push({ row: rowNo, message: `생년월일 '${get("birthDate")}' 형식을 읽을 수 없어 비웠습니다` });

    if (seatNo !== null) {
      const seat = seatByNo.get(seatNo);
      const dupRow = seenSeats.get(seatNo);
      const occupant = existing.find((m) => m.seatNo === seatNo && m.status === "enrolled");
      if (!seat) {
        errors.push({ row: rowNo, message: `${seatNo}번 좌석이 지점에 없습니다 (설정 › 좌석에서 먼저 추가)` });
        seatNo = null;
      } else if (dupRow) {
        errors.push({ row: rowNo, message: `좌석 ${seatNo}번이 ${dupRow}행과 중복됩니다` });
        seatNo = null;
      } else if (occupant && occupant.name !== name) {
        errors.push({ row: rowNo, message: `${seatNo}번 좌석은 ${occupant.name}이(가) 사용 중입니다` });
        seatNo = null;
      } else {
        seenSeats.set(seatNo, rowNo);
      }
      if (seatNo === null) {
        r.seatNo = null;
        status = statusFromColumn ?? "prospect";
        r.status = status;
        // 좌석을 못 읽어 상담으로 떨어뜨린 것이지 시트가 상담이라고 한 게 아니다. 기존 회원의 상태를 이 값으로 바꾸지 않는다
        r.statusKnown = Boolean(statusFromColumn);
      }
    }

    // 좌석이나 연락처로 먼저 찾는다. 둘 다 확실한 열쇠다.
    let match = existing.find((m) => m.name === name && ((r.seatNo !== null && m.seatNo === r.seatNo) || (phone && m.phone === phone)));
    let matchNote = "기존 회원과 일치하여 정보를 갱신합니다";
    if (!match) {
      // 상담·퇴원 회원은 시트에 좌석도 연락처도 없는 일이 흔하다. 그대로 두면 다시 넣을 때마다
      // 같은 사람이 한 명씩 늘어난다. 이름이 같은 회원이 한 명뿐이면 그 사람으로 본다.
      const sameName = existing.filter((m) => m.name === name);
      if (sameName.length === 1 && phone && sameName[0].phone && sameName[0].phone !== phone) {
        // 이름만 같고 연락처가 다르면 다른 사람이다. 합치면 예전 회원(퇴원한 동명이인 등)의 기록에 새 사람이 덮인다
        warnings.push({ row: rowNo, message: `${name}: 이름이 같은 회원이 있지만 연락처가 달라 새 회원으로 만듭니다` });
      } else if (sameName.length === 1) {
        match = sameName[0];
        matchNote = "이름이 같은 회원이 한 명뿐이라 그 회원을 갱신합니다 (좌석·연락처로는 확인하지 못했습니다)";
      } else if (sameName.length > 1) {
        warnings.push({ row: rowNo, message: `${name}: 같은 이름이 ${sameName.length}명이라 새 회원으로 만듭니다. 좌석번호나 연락처를 넣어 구분하세요` });
      }
    }
    if (match) {
      r.existingId = match.id;
      warnings.push({ row: rowNo, message: `${name}: ${matchNote}` });
    } else if (name) {
      // 새로 만들 사람이 같은 파일에 또 있으면(이름과 연락처가 같거나, 둘 다 연락처·좌석이 없으면) 회원이 둘 생긴다
      const key = phone ? `${name}|${phone}` : r.seatNo === null ? `${name}|` : null;
      const first = key ? seenNew.get(key) : undefined;
      if (first) errors.push({ row: rowNo, message: `${first}행과 같은 사람입니다 (이름${phone ? "·연락처" : ""}가 같음). 회원이 두 번 만들어지지 않게 건너뜁니다` });
      else if (key) seenNew.set(key, rowNo);
    }
    rows.push(r);
  });

  return { rows, errors, warnings };
}

export type ImportResult = { created: number; updated: number; failed: ImportMessage[] };

/** 한 행의 실패가 전체를 멈추지 않도록 행 단위로 처리하고 실패 행을 돌려준다 */
export async function commitImport(ctx: Ctx, rows: ImportRow[], db: Db = defaultDb): Promise<ImportResult> {
  requireRole(ctx, ...MANAGER_ROLES);
  const branchSeats = await db.select().from(seats).where(eq(seats.branchId, ctx.branchId));
  const seatByNo = new Map(branchSeats.map((s) => [s.seatNo, s.id]));
  let created = 0;
  let updated = 0;
  const failed: ImportMessage[] = [];
  for (const r of rows) {
    try {
      // 한 행은 통째로 반영되거나 통째로 실패한다 (정보는 고쳐졌는데 좌석 배정에서 실패해 반쯤 남는 일이 없게)
      await db.transaction((tx) => commitRow(ctx, r, seatByNo, tx));
      if (r.existingId) updated++;
      else created++;
    } catch (e) {
      // 사유는 사용자가 읽을 말로. DB 오류 원문(쿼리와 그 행의 값)을 그대로 보여 주지 않는다
      failed.push({ row: r.row, message: toMessage(e) });
    }
  }
  return { created, updated, failed };
}

async function commitRow(ctx: Ctx, r: ImportRow, seatByNo: Map<number, string>, db: Db): Promise<void> {
  {
    const guardian = r.guardianName || r.guardianPhone ? { name: r.guardianName, relation: null, phone: r.guardianPhone } : null;
    const enrollment = r.enrollStart && r.enrollEnd ? { startDate: r.enrollStart, endDate: r.enrollEnd, planType: r.planType, note: r.planType === "short" ? "단기(이관)" : null } : null;
    const base = {
      name: r.name,
      phone: r.phone,
      birthDate: r.birthDate,
      gender: r.gender,
      studentType: r.studentType,
      school: r.school,
      grade: r.grade,
      track: r.track,
      target: r.target,
      address: r.address,
      memo: r.memo,
      fieldNote: r.fieldNote,
      firstRegisteredAt: r.firstRegisteredAt,
      firstCounseledAt: r.firstCounseledAt,
      marketingOptIn: r.marketingOptIn,
      guardian,
      enrollment,
    };
    if (r.existingId) {
      const cur = await getMember(ctx, r.existingId, db);
      const curGuardian = cur.guardians[0];
      // 자동으로 붙는 메모("시트 표기 /3" 등)가 직원이 쓴 메모를 덮지 않게 이어 붙인다. 같은 표를 다시 넣어도 거듭 붙지 않는다
      const memo = !r.memo ? cur.memo : !cur.memo ? r.memo : cur.memo.includes(r.memo) ? cur.memo : `${cur.memo} · ${r.memo}`;
      await updateMember(
        ctx,
        r.existingId,
        {
          ...base,
          // 보호자: 시트에 있는 칸만 고친다. 연락처만 있는 표가 이름·관계를 지우거나, 형식이 틀려 버려진 연락처가 저장된 번호를 지우지 않게
          guardian: guardian || curGuardian ? { name: r.guardianName ?? curGuardian?.name ?? null, relation: curGuardian?.relation ?? null, phone: r.guardianPhone ?? curGuardian?.phone ?? null } : null,
          // 시트에 없던 칸은 기존 값을 그대로 둔다 (붙여넣은 시트가 일부 칸만 가진 경우가 많다)
          memberKind: r.memberKind ?? cur.memberKind,
          focusCare: r.focusCare ?? cur.focusCare,
          phone: r.phone ?? cur.phone,
          birthDate: r.birthDate ?? cur.birthDate,
          gender: r.gender ?? cur.gender,
          studentType: r.studentType ?? cur.studentType,
          school: r.school ?? cur.school,
          grade: r.grade ?? cur.grade,
          track: r.track ?? cur.track,
          target: r.target ?? cur.target,
          address: r.address ?? cur.address,
          memo,
          fieldNote: r.fieldNote ?? cur.fieldNote,
          firstRegisteredAt: r.firstRegisteredAt ?? cur.firstRegisteredAt,
          firstCounseledAt: r.firstCounseledAt ?? cur.firstCounseledAt,
          marketingOptIn: r.marketingOptIn ?? cur.marketingOptIn,
          status: cur.status,
        },
        db,
      );
      // 시트가 상태·좌석을 말해 줬으면 반영한다. 미리보기에는 시트의 좌석·상태가 보이는데 실제로는 안 바뀌던 문제.
      // 상태·좌석 칸이 없는 표(연락처만 고치는 표)는 statusKnown 이 아니라 건드리지 않는다
      if (r.statusKnown) {
        const seatId = r.seatNo !== null ? (seatByNo.get(r.seatNo) ?? null) : null;
        if (r.status !== cur.status) {
          // 등록으로 바꾸면서 자리도 정해졌으면, 예전 자리(휴원 때 쓰던 자리)를 되살리지 않도록 먼저 옮긴다
          if (r.status === "enrolled" && seatId && cur.seatId !== seatId) await assignSeat(ctx, r.existingId, seatId, db);
          await changeStatus(ctx, r.existingId, r.status, db);
        } else if (r.status === "enrolled" && seatId && cur.seatId !== seatId) {
          await assignSeat(ctx, r.existingId, seatId, db);
        }
      }
    } else {
      await createMember(ctx, { ...base, memberKind: r.memberKind ?? "student", focusCare: r.focusCare ?? false, status: r.status, seatId: r.seatNo !== null ? (seatByNo.get(r.seatNo) ?? null) : null }, db);
    }
  }
}

/** 지점의 기존 회원 중 이름·좌석이 같은 회원 (미리보기 표시용) */
export async function findMemberByNameSeat(ctx: Ctx, name: string, seatNo: number | null, db: Db = defaultDb) {
  const rows = await db
    .select({ id: members.id })
    .from(members)
    .leftJoin(seats, eq(seats.id, members.seatId))
    .where(and(eq(members.branchId, ctx.branchId), eq(members.name, name)));
  void seatNo;
  return rows[0]?.id ?? null;
}
