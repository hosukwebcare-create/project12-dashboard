import { and, asc, eq, isNotNull, isNull, lte, or } from "drizzle-orm";
import { db as defaultDb, type Db, type Tx } from "@/db/client";
import { eventOutbox, webhookEndpoints } from "@/db/schema";
import { MANAGER_ROLES, requireRole, type Ctx } from "@/lib/auth/ctx";
import { NotFoundError, ValidationError } from "@/lib/errors";
import { assertResolvesSafe, assertSafeWebhookUrl } from "@/lib/net";
import { buildWebhookRequest, webhookFormat } from "@/lib/rules/webhook";

export const OUTBOX_EVENTS = [
  { key: "issue.created", label: "이슈 보고" },
  { key: "penalty.high", label: "고벌점 (5점 이상)" },
  { key: "session.completed", label: "라운딩 회차 완료" },
  { key: "handover.request", label: "해 주세요 올라옴" },
  { key: "handover.notice", label: "인수인계 공지" },
] as const;
export type OutboxEventType = (typeof OUTBOX_EVENTS)[number]["key"];
export const HIGH_PENALTY_THRESHOLD = 5;

export type WebhookInput = { id?: string; name: string; url: string; events: string[]; active: boolean };
export type WebhookRow = typeof webhookEndpoints.$inferSelect;

export async function listWebhookEndpoints(ctx: Ctx, db: Db = defaultDb): Promise<WebhookRow[]> {
  requireRole(ctx, ...MANAGER_ROLES);
  return db.select().from(webhookEndpoints).where(eq(webhookEndpoints.branchId, ctx.branchId)).orderBy(asc(webhookEndpoints.name));
}

export async function upsertWebhookEndpoint(ctx: Ctx, input: WebhookInput, db: Db = defaultDb): Promise<string> {
  requireRole(ctx, ...MANAGER_ROLES);
  if (!input.name.trim()) throw new ValidationError("이름을 입력하세요");
  const url = assertSafeWebhookUrl(input.url);
  await assertResolvesSafe(url);
  const events = input.events.filter((e) => OUTBOX_EVENTS.some((x) => x.key === e));
  const vals = { name: input.name.trim(), url: url.toString(), events, active: input.active };
  if (input.id) {
    const [existing] = await db.select().from(webhookEndpoints).where(and(eq(webhookEndpoints.id, input.id), eq(webhookEndpoints.branchId, ctx.branchId))).limit(1);
    if (!existing) throw new NotFoundError("웹훅을 찾을 수 없습니다");
    await db.update(webhookEndpoints).set(vals).where(eq(webhookEndpoints.id, input.id));
    return input.id;
  }
  const [row] = await db.insert(webhookEndpoints).values({ ...vals, branchId: ctx.branchId }).returning({ id: webhookEndpoints.id });
  return row.id;
}

/** 지점에 이 이벤트를 받는 활성 웹훅이 있을 때만 이벤트를 쌓는다 */
export async function enqueueEvent(tx: Db | Tx, branchId: string, type: OutboxEventType, payload: Record<string, unknown>, text: string): Promise<boolean> {
  const endpoints = await tx.select({ events: webhookEndpoints.events }).from(webhookEndpoints).where(and(eq(webhookEndpoints.branchId, branchId), eq(webhookEndpoints.active, true)));
  if (!endpoints.some((e) => e.events.includes(type))) return false;
  await tx.insert(eventOutbox).values({ branchId, type, payload, text });
  return true;
}

export type Sender = (url: string, body: string, headers?: Record<string, string>) => Promise<{ ok: boolean; status: number }>;

export const fetchSender: Sender = async (url, body, headers = { "Content-Type": "application/json" }) => {
  // 저장 시점 검증과 별개로, DNS 리바인딩에 대비해 전송 직전에도 해석 결과를 확인한다
  await assertResolvesSafe(new URL(url));
  const res = await fetch(url, { method: "POST", headers, body, signal: AbortSignal.timeout(10_000) });
  return { ok: res.ok, status: res.status };
};

/** 자동으로 다시 보내는 횟수와 간격(분). 다 실패하면 failed 로 두고 사람이 '다시 보내기'를 누른다 */
export const OUTBOX_MAX_ATTEMPTS = 5;
const RETRY_DELAY_MIN = [1, 5, 15, 60];

/**
 * 대기 이벤트를 구독 웹훅으로 전송한다. 메신저는 주소로 알아낸다(webhookFormat):
 * Slack/Mattermost/Rocket.Chat 은 { text } JSON, 잔디(wh.jandi.com)는 잔디 커넥트 형식.
 *
 * 실패하면 간격을 두고 스스로 다시 보낸다(메신저가 잠깐 안 받는 일은 흔하다). 받은 채널은 deliveredTo 에 적어 두어
 * 다시 보낼 때 같은 글이 두 번 올라가지 않게 한다.
 */
export async function dispatchOutbox(sender: Sender = fetchSender, limit = 50, db: Db = defaultDb, now: Date = new Date()): Promise<{ sent: number; failed: number }> {
  const pending = await db
    .select()
    .from(eventOutbox)
    .where(and(eq(eventOutbox.status, "pending"), or(isNull(eventOutbox.nextAttemptAt), lte(eventOutbox.nextAttemptAt, now))))
    .orderBy(asc(eventOutbox.createdAt))
    .limit(limit);
  let sent = 0;
  let failed = 0;
  for (const ev of pending) {
    const endpoints = await db.select().from(webhookEndpoints).where(and(eq(webhookEndpoints.branchId, ev.branchId), eq(webhookEndpoints.active, true)));
    const delivered = new Set(ev.deliveredTo);
    const targets = endpoints.filter((e) => e.events.includes(ev.type) && !delivered.has(e.id));
    let allOk = true;
    let lastError: string | null = null;
    for (const t of targets) {
      try {
        const req = buildWebhookRequest(webhookFormat(t.url), ev);
        const r = await sender(t.url, req.body, req.headers);
        if (r.ok) delivered.add(t.id);
        else {
          allOk = false;
          lastError = `${t.name}: HTTP ${r.status}`;
        }
      } catch (e) {
        allOk = false;
        lastError = `${t.name}: ${e instanceof Error ? e.message : "오류"}`;
      }
    }
    const attempts = ev.attempts + 1;
    const deliveredTo = [...delivered];
    if (allOk) {
      sent++;
      await db.update(eventOutbox).set({ status: "sent", sentAt: now, attempts, lastError: null, deliveredTo, nextAttemptAt: null }).where(eq(eventOutbox.id, ev.id));
    } else {
      failed++;
      const giveUp = attempts >= OUTBOX_MAX_ATTEMPTS;
      const delayMin = RETRY_DELAY_MIN[Math.min(attempts - 1, RETRY_DELAY_MIN.length - 1)];
      await db
        .update(eventOutbox)
        .set({ status: giveUp ? "failed" : "pending", attempts, lastError, deliveredTo, nextAttemptAt: giveUp ? null : new Date(now.getTime() + delayMin * 60_000) })
        .where(eq(eventOutbox.id, ev.id));
    }
  }
  return { sent, failed };
}

/** 사람이 누르는 '다시 보내기': 포기한 것과 기다리는 것을 모두 지금 보내게 한다. 이미 받은 채널은 건너뛴다 */
export async function retryFailedEvents(ctx: Ctx, db: Db = defaultDb): Promise<number> {
  requireRole(ctx, ...MANAGER_ROLES);
  const rows = await db
    .update(eventOutbox)
    .set({ status: "pending", nextAttemptAt: null })
    .where(and(eq(eventOutbox.branchId, ctx.branchId), or(eq(eventOutbox.status, "failed"), and(eq(eventOutbox.status, "pending"), isNotNull(eventOutbox.nextAttemptAt)))))
    .returning({ id: eventOutbox.id });
  return rows.length;
}

export async function recentEvents(ctx: Ctx, db: Db = defaultDb) {
  requireRole(ctx, ...MANAGER_ROLES);
  return db.select().from(eventOutbox).where(eq(eventOutbox.branchId, ctx.branchId)).orderBy(asc(eventOutbox.status), asc(eventOutbox.createdAt)).limit(50);
}
