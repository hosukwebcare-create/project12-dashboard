import { beforeEach, describe, expect, it } from "vitest";
import { db, withRls } from "@/db/client";
import { feePlans, members } from "@/db/schema";
import { toMessage } from "@/lib/action-utils";
import { settleAction } from "@/lib/rls";
import { seedTwoBranches } from "./helpers";
import { resetDb } from "./setup";

/**
 * 서버 액션은 요청 트랜잭션(withRls) 안에서 오류를 잡아 { error } 를 돌려준다.
 * 그런데 DB 가 거부한 쿼리가 하나라도 있으면 postgres.js 가 콜백이 끝난 뒤 그 오류를 다시 던져서,
 * 사용자는 안내 문구 대신 "문제가 발생했습니다" 오류 화면을 보게 된다. settleAction 이 그걸 안내로 바꾼다.
 */
describe("DB 가 거부한 입력을 서버 액션이 다루는 방식", () => {
  beforeEach(resetDb);

  async function seed() {
    const t = await seedTwoBranches();
    const scope = { branchId: t.b1.id, userId: t.users.mgr1.id, isHq: false };
    await db.insert(feePlans).values({ branchId: t.b1.id, name: "1인실", studentPrice: 1, adultPrice: 1 });
    // 서버 액션과 같은 모양: 같은 이름의 등급을 한 번 더 넣는다 (fee_plans_branch_name_uq 위반)
    const action = () =>
      withRls(scope, async (): Promise<{ ok?: boolean; error?: string }> => {
        try {
          await db.insert(feePlans).values({ branchId: t.b1.id, name: "1인실", studentPrice: 2, adultPrice: 2 });
          return { ok: true };
        } catch (e) {
          return { error: toMessage(e) };
        }
      });
    return { t, scope, action };
  }

  it("원인 재현: 액션이 오류를 잡아도 요청 트랜잭션은 그 DB 오류로 실패한다", async () => {
    const { action } = await seed();
    await expect(action()).rejects.toThrow();
  });

  it("중복 값은 오류 화면 대신 '이미 있습니다' 안내로 돌아온다", async () => {
    const { action } = await seed();
    const res: { ok?: boolean; error?: string } = await settleAction(action);
    expect(res.ok).toBeUndefined();
    expect(res.error).toMatch(/이미/);
  });

  it("오류를 삼키고 성공을 돌려준 액션도 저장된 것이 없으므로 실패로 알린다", async () => {
    const { t, scope } = await seed();
    const res = await settleAction(() =>
      withRls(scope, async (): Promise<{ ok?: boolean; error?: string }> => {
        await db.insert(members).values({ branchId: t.b1.id, name: "저장될뻔" });
        await db.insert(feePlans).values({ branchId: t.b1.id, name: "1인실", studentPrice: 2, adultPrice: 2 }).catch(() => {});
        return { ok: true };
      }),
    );
    expect(res.error).toBeTruthy();
    expect(await db.select().from(members)).toHaveLength(0); // 함께 되돌려졌다
  });

  it("형식이 틀린 값(없는 날짜, 잘못된 id)은 무엇이 틀렸는지 알려 준다", async () => {
    const { t, scope } = await seed();
    const bad = await settleAction(() =>
      withRls(scope, async (): Promise<{ error?: string }> => {
        await db.insert(members).values({ branchId: t.b1.id, name: "날짜", birthDate: "2026-02-30" });
        return {};
      }),
    );
    expect(bad.error).toMatch(/날짜/);
    const badId = await settleAction(() =>
      withRls(scope, async (): Promise<{ error?: string }> => {
        await db.insert(members).values({ branchId: t.b1.id, name: "좌석", seatId: "not-a-uuid" });
        return {};
      }),
    );
    expect(badId.error).toMatch(/새로 고친/);
  });

  it("DB 오류가 아닌 예외(프로그램 오류)는 숨기지 않고 그대로 던진다", async () => {
    const { scope } = await seed();
    await expect(settleAction(() => withRls(scope, async (): Promise<{ error?: string }> => { throw new TypeError("버그"); }))).rejects.toThrow("버그");
  });
});
