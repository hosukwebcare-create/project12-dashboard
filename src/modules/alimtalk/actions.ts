"use server";

import { withActionRls, withQuietActionRls } from "@/lib/rls";
import { revalidatePath } from "next/cache";
import { toMessage, type ActionState } from "@/lib/action-utils";
import { getCtx } from "@/lib/auth/ctx";
import { JOB_LOCK, withJobLock } from "@/lib/scheduler";
import { getProvider } from "./provider";
import { buildRecipients, processQueue, queueMessages, retryFailed, upsertTemplate, type RecipientType } from "./repo";

export type SendState = ActionState & { batchId?: string; queued?: number; skipped?: number; sent?: number; failed?: number };

/**
 * 큐에 쌓인 것을 보낸다. 요청 트랜잭션 밖에서, 배치와 같은 잠금을 잡고 돈다.
 * 트랜잭션 안에서 보내면 도중에 실패했을 때 "보냈다"는 기록까지 되돌려져 같은 사람에게 또 나간다.
 * 잠금을 못 잡으면(배치가 지금 보내는 중) 그 배치가 이어서 보낸다.
 */
async function sendQueued(): Promise<{ sent: number; failed: number }> {
  try {
    return (await withJobLock(JOB_LOCK.alimtalk, () => processQueue(getProvider(), 500))) ?? { sent: 0, failed: 0 };
  } catch (e) {
    console.error("[alimtalk] 발송 실패 — 다음 배치가 다시 보낸다", e instanceof Error ? e.message : e);
    return { sent: 0, failed: 0 };
  }
}

export async function sendAlimtalkAction(_p: SendState, fd: FormData): Promise<SendState> {
  const queued: SendState = await withActionRls(async () => {
    const ctx = await getCtx();
    const group = String(fd.get("group") ?? "all") as "all" | "focus" | "members";
    const recipientType = (fd.get("recipientType") === "guardian" ? "guardian" : "member") as RecipientType;
    const memberIds = fd.getAll("memberId").map(String);
    const extraVars: Record<string, string> = {};
    for (const [k, v] of fd.entries()) {
      if (k.startsWith("var.") && typeof v === "string") extraVars[k.slice(4)] = v;
    }
    try {
      const recipients = await buildRecipients(ctx, { group, memberIds, recipientType });
      if (recipients.length === 0) return { error: "발송 대상이 없습니다" };
      const q = await queueMessages(ctx, { templateId: String(fd.get("templateId") ?? ""), recipients, extraVars });
      return { ok: true, ...q };
    } catch (e) {
      return { error: toMessage(e) };
    }
  });
  if (!queued.ok) return queued;
  // 여기서부터는 큐에 쌓인 것이 저장(커밋)된 뒤다
  const r = await sendQueued();
  revalidatePath("/alimtalk", "layout");
  return { ...queued, ...r };
}

export async function retryFailedAction(fd: FormData): Promise<void> {
  await withQuietActionRls(
    async () => {
      const ctx = await getCtx();
      await retryFailed(ctx, String(fd.get("batchId") ?? ""));
    },
    () => {},
  );
  await sendQueued();
  revalidatePath("/alimtalk", "layout");
}

export async function upsertTemplateAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return withActionRls(async () => {
    const ctx = await getCtx();
    try {
      await upsertTemplate(ctx, {
        id: String(fd.get("id") ?? "") || undefined,
        code: String(fd.get("code") ?? ""),
        name: String(fd.get("name") ?? ""),
        body: String(fd.get("body") ?? ""),
        active: fd.get("active") === "on" || fd.get("active") === "true",
      });
    } catch (e) {
      return { error: toMessage(e) };
    }
    revalidatePath("/settings/alimtalk-templates");
    revalidatePath("/alimtalk");
    return { ok: true };
  });
}
