"use server";

import { withActionRls } from "@/lib/rls";
import { revalidatePath } from "next/cache";
import type { BranchRole } from "@/db/schema";
import { toMessage, type ActionState } from "@/lib/action-utils";
import { getCtx } from "@/lib/auth/ctx";
import { issueBoardToken } from "@/modules/board/repo";
import type { CustomFieldType } from "@/lib/rules/custom-fields";
import { addUserToBranch, bulkCreateSeats, removeUserFromBranch, setJandiToken, setUserPin, unlockUser, updateBranchSettings, upsertBoardItem, upsertCustomFieldDef, upsertHqAdmin, upsertPenaltyRule, upsertSeat, upsertUser, type CustomFieldEntity } from "./repo";

const num = (v: FormDataEntryValue | null, d = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
};
const bool = (v: FormDataEntryValue | null) => v === "on" || v === "true";

export async function updateBranchSettingsAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return withActionRls(async () => {
    const ctx = await getCtx();
    try {
      const schedule = String(fd.get("roundSchedule") ?? "")
        .split(/[\n,]/)
        .map((s) => s.trim())
        .filter(Boolean);
      await updateBranchSettings(ctx, {
        roundsPerDay: num(fd.get("roundsPerDay"), 12),
        maskNames: bool(fd.get("maskNames")),
        roundSchedule: schedule,
      });
    } catch (e) {
      return { error: toMessage(e) };
    }
    revalidatePath("/", "layout");
    return { ok: true };
  });
}

/** 잔디 아웃고잉 웹훅 토큰 저장(clear=1 이면 연동 해제) */
export async function setJandiTokenAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return withActionRls(async () => {
    const ctx = await getCtx();
    try {
      await setJandiToken(ctx, fd.get("clear") === "1" ? null : String(fd.get("token") ?? ""));
    } catch (e) {
      return { error: toMessage(e) };
    }
    revalidatePath("/settings/branch");
    return { ok: true };
  });
}

export type TokenState = ActionState & { token?: string };

export async function issueBoardTokenAction(): Promise<TokenState> {
  return withActionRls(async () => {
    const ctx = await getCtx();
    try {
      const token = await issueBoardToken(ctx);
      return { ok: true, token };
    } catch (e) {
      return { error: toMessage(e) };
    }
  });
}

export async function upsertPenaltyRuleAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return withActionRls(async () => {
    const ctx = await getCtx();
    try {
      await upsertPenaltyRule(ctx, {
        id: String(fd.get("id") ?? "") || undefined,
        name: String(fd.get("name") ?? ""),
        points: num(fd.get("points")),
        sort: num(fd.get("sort")),
        active: bool(fd.get("active")),
        global: bool(fd.get("global")),
      });
    } catch (e) {
      return { error: toMessage(e) };
    }
    revalidatePath("/settings/penalty-rules");
    return { ok: true };
  });
}

export async function upsertSeatAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return withActionRls(async () => {
    const ctx = await getCtx();
    try {
      await upsertSeat(ctx, { id: String(fd.get("id") ?? "") || undefined, seatNo: num(fd.get("seatNo")), zone: String(fd.get("zone") ?? "A"), sort: num(fd.get("sort")), active: bool(fd.get("active")) });
    } catch (e) {
      return { error: toMessage(e) };
    }
    revalidatePath("/settings/seats");
    return { ok: true };
  });
}

export async function bulkCreateSeatsAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return withActionRls(async () => {
    const ctx = await getCtx();
    try {
      const n = await bulkCreateSeats(ctx, num(fd.get("from"), 1), num(fd.get("to"), 1), String(fd.get("zone") ?? "A"));
      revalidatePath("/settings/seats");
      return { ok: true, error: n === 0 ? "추가할 좌석이 없습니다 (모두 존재)" : undefined };
    } catch (e) {
      return { error: toMessage(e) };
    }
  });
}

export async function upsertBoardItemAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return withActionRls(async () => {
    const ctx = await getCtx();
    try {
      await upsertBoardItem(ctx, {
        id: String(fd.get("id") ?? "") || undefined,
        key: String(fd.get("key") ?? ""),
        label: String(fd.get("label") ?? ""),
        kind: fd.get("kind") === "round" ? "round" : "daily",
        sort: num(fd.get("sort")),
        active: bool(fd.get("active")),
        global: bool(fd.get("global")),
      });
    } catch (e) {
      return { error: toMessage(e) };
    }
    revalidatePath("/settings/board-items");
    return { ok: true };
  });
}

export async function upsertUserAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return withActionRls(async () => {
    const ctx = await getCtx();
    try {
      const password = String(fd.get("password") ?? "");
      // PIN 을 먼저 본다. 계정을 저장한 뒤에 PIN 오류가 나면, 비밀번호는 이미 바뀌었는데 화면은 아무것도 저장되지 않은 것처럼 보인다
      const pin = String(fd.get("pin") ?? "");
      if (pin && !/^\d{4,6}$/.test(pin)) return { error: "PIN은 숫자 4~6자리로 입력하세요 (저장된 것은 없습니다)" };
      await upsertUser(ctx, {
        id: String(fd.get("id") ?? "") || undefined,
        loginId: String(fd.get("loginId") ?? ""),
        name: String(fd.get("name") ?? ""),
        phone: fd.has("phone") ? String(fd.get("phone") ?? "") || null : undefined,
        password: password || undefined,
        role: String(fd.get("role") ?? "assistant") as BranchRole,
        active: bool(fd.get("active")),
      });
      const id = String(fd.get("id") ?? "");
      if (pin && id) await setUserPin(ctx, id, pin);
    } catch (e) {
      return { error: toMessage(e) };
    }
    revalidatePath("/settings/users");
    return { ok: true };
  });
}

export async function upsertHqAdminAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return withActionRls(async () => {
    const ctx = await getCtx();
    try {
      const password = String(fd.get("password") ?? "");
      await upsertHqAdmin(ctx, {
        id: String(fd.get("id") ?? "") || undefined,
        loginId: String(fd.get("loginId") ?? ""),
        name: String(fd.get("name") ?? ""),
        password: password || undefined,
        active: bool(fd.get("active")),
      });
    } catch (e) {
      return { error: toMessage(e) };
    }
    revalidatePath("/settings/users");
    return { ok: true };
  });
}

export async function addUserToBranchAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return withActionRls(async () => {
    const ctx = await getCtx();
    try {
      await addUserToBranch(ctx, String(fd.get("loginId") ?? ""), String(fd.get("role") ?? "assistant") as BranchRole);
    } catch (e) {
      return { error: toMessage(e) };
    }
    revalidatePath("/settings/users");
    return { ok: true };
  });
}

export async function removeUserFromBranchAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return withActionRls(async () => {
    const ctx = await getCtx();
    try {
      await removeUserFromBranch(ctx, String(fd.get("id") ?? ""));
    } catch (e) {
      return { error: toMessage(e) };
    }
    revalidatePath("/settings/users");
    return { ok: true };
  });
}

export async function unlockUserAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return withActionRls(async () => {
    const ctx = await getCtx();
    try {
      await unlockUser(ctx, String(fd.get("id") ?? ""));
    } catch (e) {
      return { error: toMessage(e) };
    }
    revalidatePath("/settings/users");
    return { ok: true };
  });
}

export async function upsertCustomFieldDefAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return withActionRls(async () => {
    const ctx = await getCtx();
    try {
      await upsertCustomFieldDef(ctx, {
        id: String(fd.get("id") ?? "") || undefined,
        entity: String(fd.get("entity") ?? "member") as CustomFieldEntity,
        key: String(fd.get("key") ?? ""),
        label: String(fd.get("label") ?? ""),
        type: String(fd.get("type") ?? "text") as CustomFieldType,
        options: String(fd.get("options") ?? "").split(",").map((s) => s.trim()).filter(Boolean),
        required: bool(fd.get("required")),
        sort: num(fd.get("sort")),
        active: bool(fd.get("active")),
      });
    } catch (e) {
      return { error: toMessage(e) };
    }
    revalidatePath("/settings/custom-fields");
    revalidatePath("/members", "layout");
    return { ok: true };
  });
}
