"use server";

import { revalidatePath } from "next/cache";
import type { SeatPaymentStatus } from "@/db/schema";
import { toMessage, type ActionState } from "@/lib/action-utils";
import { getCtx } from "@/lib/auth/ctx";
import { withActionRls } from "@/lib/rls";
import { parseWon } from "@/lib/rules/money";
import { bulkSetSeatFeePlan, saveSeatPayment, setSeatFeePlan, upsertFeePlan } from "./repo";

/** 빈 칸은 d, 숫자가 아닌 글자는 NaN 으로 넘겨 저장하는 쪽이 문구와 함께 거절하게 한다 (0 으로 바꾸면 0원이 말없이 저장된다) */
const num = (v: FormDataEntryValue | null, d = 0) => parseWon(v) ?? d;

export async function upsertFeePlanAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return withActionRls(async () => {
    const ctx = await getCtx();
    try {
      await upsertFeePlan(ctx, {
        id: String(fd.get("id") ?? "") || undefined,
        name: String(fd.get("name") ?? ""),
        studentPrice: num(fd.get("studentPrice")),
        adultPrice: num(fd.get("adultPrice")),
        sort: num(fd.get("sort")),
        active: fd.get("active") === "on" || fd.get("active") === "true",
      });
    } catch (e) {
      return { error: toMessage(e) };
    }
    revalidatePath("/settings/fees");
    revalidatePath("/payments");
    return { ok: true };
  });
}

export async function setSeatFeePlanAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return withActionRls(async () => {
    const ctx = await getCtx();
    try {
      await setSeatFeePlan(ctx, String(fd.get("seatId") ?? ""), String(fd.get("feePlanId") ?? "") || null);
    } catch (e) {
      return { error: toMessage(e) };
    }
    revalidatePath("/settings/fees");
    return { ok: true };
  });
}

export async function bulkSetSeatFeePlanAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return withActionRls(async () => {
    const ctx = await getCtx();
    try {
      await bulkSetSeatFeePlan(ctx, num(fd.get("from"), 1), num(fd.get("to"), 1), String(fd.get("feePlanId") ?? "") || null);
      revalidatePath("/settings/fees");
      revalidatePath("/payments");
      return { ok: true };
    } catch (e) {
      return { error: toMessage(e) };
    }
  });
}

export async function saveSeatPaymentAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return withActionRls(async () => {
    const ctx = await getCtx();
    try {
      await saveSeatPayment(ctx, {
        id: String(fd.get("id") ?? "") || undefined,
        enrollmentId: String(fd.get("enrollmentId") ?? ""),
        memberId: String(fd.get("memberId") ?? ""),
        periodStart: String(fd.get("periodStart") ?? ""),
        periodEnd: String(fd.get("periodEnd") ?? ""),
        planName: String(fd.get("planName") ?? "") || null,
        baseAmount: num(fd.get("baseAmount"), Number.NaN), // 금액 칸을 비우면 0원 청구가 되므로 받지 않는다
        discount: num(fd.get("discount")),
        paidAt: String(fd.get("paidAt") ?? "") || null,
        paidAmount: parseWon(fd.get("paidAmount")),
        status: (String(fd.get("status") ?? "pending") || "pending") as SeatPaymentStatus,
        note: String(fd.get("note") ?? "") || null,
      });
    } catch (e) {
      return { error: toMessage(e) };
    }
    revalidatePath("/payments");
    revalidatePath("/");
    return { ok: true };
  });
}
