import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/db/client";
import { errorLogs, feePlans } from "@/db/schema";
import { ForbiddenError } from "@/lib/errors";
import { listErrorLogs, purgeErrorLogs, recordError } from "@/modules/errors/repo";
import { seedTwoBranches } from "./helpers";
import { resetDb } from "./setup";

describe("오류 기록", () => {
  beforeEach(resetDb);

  it("서버 오류가 남고 본사만 본다. 주소의 쿼리와 쿼리 원문(값)은 남기지 않는다", async () => {
    const t = await seedTwoBranches();
    await recordError({ source: "render", method: "GET", path: "/members?q=홍길동", error: new TypeError("x is not a function") });
    // DB 오류: drizzle 메시지에는 그 요청의 값이 들어 있다
    await db.insert(feePlans).values({ branchId: t.b1.id, name: "비밀이름", studentPrice: 1, adultPrice: 1 });
    const dbErr = await db.insert(feePlans).values({ branchId: t.b1.id, name: "비밀이름", studentPrice: 1, adultPrice: 1 }).catch((e) => e);
    await recordError({ source: "action", method: "POST", path: "/settings/fees", error: dbErr });

    const { rows, last24h } = await listErrorLogs(t.hqCtx1);
    expect(last24h).toBe(2);
    const render = rows.find((r) => r.source === "render")!;
    expect(render).toMatchObject({ path: "/members", name: "TypeError", message: "x is not a function" });
    const action = rows.find((r) => r.source === "action")!;
    expect(action.message).toContain("23505");
    expect(JSON.stringify(rows)).not.toContain("홍길동");
    expect(action.message).not.toMatch(/insert into|params/i);
    await expect(listErrorLogs(t.mgrCtx1)).rejects.toThrow(ForbiddenError);
  });

  it("90일이 지난 기록은 지워진다", async () => {
    await db.insert(errorLogs).values([
      { source: "render", path: "/a", message: "old", at: new Date("2026-01-01T00:00:00Z") },
      { source: "render", path: "/b", message: "new", at: new Date("2026-11-30T00:00:00Z") },
    ]);
    expect(await purgeErrorLogs(new Date("2026-12-02T00:00:00Z"))).toBe(1);
    expect((await db.select().from(errorLogs)).map((r) => r.message)).toEqual(["new"]);
  });
});
