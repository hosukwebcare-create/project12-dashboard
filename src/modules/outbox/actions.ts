"use server";

import { withActionRls, withQuietActionRls } from "@/lib/rls";
import { JOB_LOCK, withJobLock } from "@/lib/scheduler";
import { revalidatePath } from "next/cache";
import { toMessage, type ActionState } from "@/lib/action-utils";
import { getCtx } from "@/lib/auth/ctx";
import { dispatchOutbox, retryFailedEvents, upsertWebhookEndpoint } from "./repo";

export async function upsertWebhookAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return withActionRls(async () => {
    const ctx = await getCtx();
    try {
      await upsertWebhookEndpoint(ctx, {
        id: String(fd.get("id") ?? "") || undefined,
        name: String(fd.get("name") ?? ""),
        url: String(fd.get("url") ?? ""),
        events: fd.getAll("events").map(String),
        active: fd.get("active") === "on" || fd.get("active") === "true",
      });
    } catch (e) {
      return { error: toMessage(e) };
    }
    revalidatePath("/settings/webhooks");
    return { ok: true };
  });
}

export async function dispatchNowAction(): Promise<void> {
  await withQuietActionRls(
    async () => {
      const ctx = await getCtx();
      await retryFailedEvents(ctx);
    },
    () => {},
  );
  // 전송은 요청 트랜잭션 밖에서, 배치와 같은 잠금으로. 안에서 보내다 실패하면 "받았다"는 기록이 되돌려져 같은 글이 또 올라간다
  try {
    await withJobLock(JOB_LOCK.outbox, () => dispatchOutbox(undefined, 100));
  } catch (e) {
    console.error("[outbox] 전송 실패 — 다음 배치가 다시 보낸다", e instanceof Error ? e.message : e);
  }
  revalidatePath("/settings/webhooks");
}
