"use server";

import { withActionRls } from "@/lib/rls";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { MemberStatus } from "@/db/schema";
import { toMessage, type ActionState } from "@/lib/action-utils";
import { getCtx } from "@/lib/auth/ctx";
import { assignSeat, changeStatus, createMember, transferMember, updateMember } from "./repo";
import { bulkSettleExpired, renewEnrollment } from "./repo";
import { formToMemberInput, MEMBER_STATUSES, type MemberInput } from "./schema";

export async function createMemberAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return withActionRls(async () => {
    const ctx = await getCtx();
    let id: string;
    try {
      id = await createMember(ctx, formToMemberInput(fd) as MemberInput);
    } catch (e) {
      return { error: toMessage(e) };
    }
    revalidatePath("/members");
    redirect(`/members/${id}`);
  });
}

export async function updateMemberAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return withActionRls(async () => {
    const ctx = await getCtx();
    const id = String(fd.get("id") ?? "");
    try {
      await updateMember(ctx, id, formToMemberInput(fd) as MemberInput);
    } catch (e) {
      return { error: toMessage(e) };
    }
    revalidatePath("/members");
    revalidatePath(`/members/${id}`);
    redirect(`/members/${id}`);
  });
}

export async function changeStatusAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return withActionRls(async () => {
    const ctx = await getCtx();
    const id = String(fd.get("id") ?? "");
    const status = String(fd.get("status") ?? "") as MemberStatus;
    if (!MEMBER_STATUSES.includes(status)) return { error: "상태를 고르세요" };
    try {
      await changeStatus(ctx, id, status);
    } catch (e) {
      return { error: toMessage(e) };
    }
    revalidatePath("/members");
    revalidatePath(`/members/${id}`);
    return { ok: true };
  });
}

export async function assignSeatAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return withActionRls(async () => {
    const ctx = await getCtx();
    const id = String(fd.get("id") ?? "");
    const seatId = String(fd.get("seatId") ?? "") || null;
    try {
      await assignSeat(ctx, id, seatId);
    } catch (e) {
      return { error: toMessage(e) };
    }
    revalidatePath("/members");
    revalidatePath(`/members/${id}`);
    return { ok: true };
  });
}

export async function transferMemberAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return withActionRls(async () => {
    const ctx = await getCtx();
    const id = String(fd.get("id") ?? "");
    try {
      await transferMember(ctx, id, String(fd.get("toBranchId") ?? ""));
    } catch (e) {
      return { error: toMessage(e) };
    }
    revalidatePath("/members");
    revalidatePath(`/members/${id}`);
    return { ok: true };
  });
}

/** 재등록(다음 등록기간 추가). 날짜를 비우면 지난 기간 다음 날부터 같은 길이로 잡는다 */
export async function renewMemberAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return withActionRls(async () => {
    const ctx = await getCtx();
    const id = String(fd.get("id") ?? "");
    try {
      await renewEnrollment(ctx, id, { startDate: String(fd.get("startDate") ?? "") || undefined, endDate: String(fd.get("endDate") ?? "") || undefined });
    } catch (e) {
      return { error: toMessage(e) };
    }
    revalidatePath("/members");
    revalidatePath(`/members/${id}`);
    revalidatePath("/payments");
    revalidatePath("/");
    return { ok: true };
  });
}

/** 대시보드: 기간 지난 회원을 골라 한꺼번에 재등록 또는 퇴원 */
export async function settleExpiredAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return withActionRls(async () => {
    const ctx = await getCtx();
    const ids = fd.getAll("memberId").map(String).filter(Boolean);
    const intent = fd.get("intent") === "withdraw" ? "withdraw" : "renew";
    if (ids.length === 0) return { error: "처리할 회원을 고르세요" };
    try {
      const r = await bulkSettleExpired(ctx, ids, intent);
      revalidatePath("/", "layout");
      if (r.failed.length) return { error: `${r.done}명 처리, ${r.failed.length}명 실패: ${r.failed[0].message}` };
    } catch (e) {
      return { error: toMessage(e) };
    }
    return { ok: true };
  });
}

