import { desc, lt } from "drizzle-orm";
import { db as defaultDb, type Db } from "@/db/client";
import { errorLogs } from "@/db/schema";
import type { Ctx } from "@/lib/auth/ctx";
import { pgError } from "@/lib/db-errors";
import { ForbiddenError } from "@/lib/errors";

export type ErrorLogInput = { source: string; method?: string | null; path: string; error: unknown };
export const ERROR_LOG_RETENTION_DAYS = 90;

/**
 * 오류에서 남길 글자를 고른다. drizzle 의 "Failed query: … params: …" 에는 그 요청의 값(이름·연락처)이 들어 있어
 * 그대로 남기지 않는다. DB 오류는 코드와 제약 이름만, 그 밖에는 메시지 앞부분만 남긴다.
 */
export function describeError(e: unknown): { name: string | null; message: string; digest: string | null } {
  const digest = typeof e === "object" && e !== null && "digest" in e ? String((e as { digest: unknown }).digest) : null;
  const pg = pgError(e);
  if (pg) return { name: "PostgresError", message: `${pg.code} ${pg.constraint_name ?? ""} ${pg.message}`.replace(/\s+/g, " ").trim().slice(0, 300), digest };
  if (e instanceof Error) return { name: e.name, message: (e.message.startsWith("Failed query:") ? "Failed query (원문 생략)" : e.message.split("params:")[0]).slice(0, 300) || e.name, digest };
  return { name: null, message: String(e).slice(0, 300), digest };
}

/** 오류를 남긴다. 기록이 실패해도(DB 가 죽은 경우 등) 본 요청을 더 망치지 않는다 */
export async function recordError(input: ErrorLogInput, db: Db = defaultDb): Promise<void> {
  try {
    const d = describeError(input.error);
    await db.insert(errorLogs).values({
      source: input.source,
      method: input.method ?? null,
      path: input.path.split("?")[0].slice(0, 200), // 쿼리는 버린다(검색어·토큰이 섞인다)
      name: d.name,
      message: d.message,
      digest: d.digest,
      commit: (process.env.RAILWAY_GIT_COMMIT_SHA ?? process.env.GIT_COMMIT ?? "").slice(0, 7) || null,
    });
  } catch (err) {
    console.error("[error-log] 오류 기록 실패", err instanceof Error ? err.message : err);
  }
}

export async function listErrorLogs(ctx: Ctx, limit = 200, db: Db = defaultDb, now = new Date()) {
  if (!ctx.isHqAdmin) throw new ForbiddenError("본사 관리자만 볼 수 있습니다");
  const rows = await db.select().from(errorLogs).orderBy(desc(errorLogs.at)).limit(limit);
  const since = now.getTime() - 86_400_000;
  return { rows, last24h: rows.filter((r) => r.at.getTime() >= since).length };
}

export async function purgeErrorLogs(now = new Date(), db: Db = defaultDb): Promise<number> {
  const rows = await db.delete(errorLogs).where(lt(errorLogs.at, new Date(now.getTime() - ERROR_LOG_RETENTION_DAYS * 86_400_000))).returning({ id: errorLogs.id });
  return rows.length;
}
