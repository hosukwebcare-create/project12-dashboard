"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { toMessage } from "@/lib/action-utils";
import { checkLoginIp, clearLoginFailures, recordLoginFailure } from "@/lib/auth/login-throttle";
import { clientIp, userAgentOf } from "@/lib/client-ip";
import { recordSecurityEvent } from "@/modules/security/events";
import { createFirstBranch, runSetup, SetupAuthError, type BranchSetup } from "@/modules/setup/repo";

export type SetupState = { error?: string };

const str = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();

function branchFrom(fd: FormData): BranchSetup {
  return {
    code: str(fd, "branchCode"),
    name: str(fd, "branchName"),
    seatCount: Number(str(fd, "seatCount") || "0"),
    roundsPerDay: Number(str(fd, "roundsPerDay") || "12"),
    managerLoginId: str(fd, "managerLoginId") || undefined,
    managerName: str(fd, "managerName") || undefined,
    managerPassword: String(fd.get("managerPassword") ?? "") || undefined,
  };
}

/** 처음 설정 화면 제출. 사용자가 이미 있으면 저장소 함수가 거부한다 */
export async function setupAction(_prev: SetupState, fd: FormData): Promise<SetupState> {
  const hqPassword = String(fd.get("hqPassword") ?? "");
  if (hqPassword !== String(fd.get("hqPasswordConfirm") ?? "")) return { error: "본사 비밀번호 확인이 일치하지 않습니다" };
  // 지점이 하나도 없으면 본사 관리자도 로그인할 수 없다. 화면에서는 첫 지점을 반드시 받는다
  if (!str(fd, "branchCode") || !str(fd, "branchName")) return { error: "첫 지점의 코드와 이름을 입력하세요. 지점이 하나는 있어야 로그인할 수 있습니다" };
  try {
    await runSetup({ hqLoginId: str(fd, "hqLoginId"), hqName: str(fd, "hqName"), hqPassword, branch: branchFrom(fd) });
  } catch (e) {
    return { error: toMessage(e) };
  }
  redirect("/login?setup=done");
}

/** 사용자는 있는데 지점이 없을 때: 본사 계정을 확인하고 첫 지점을 만든다. 실패는 로그인 실패와 같게 센다 */
export async function firstBranchAction(_prev: SetupState, fd: FormData): Promise<SetupState> {
  const hqLoginId = str(fd, "hqLoginId");
  const hqPassword = String(fd.get("hqPassword") ?? "");
  if (!hqLoginId || !hqPassword) return { error: "본사 관리자 아이디와 비밀번호를 입력하세요" };
  const h = await headers();
  const meta = { ip: clientIp(h), userAgent: userAgentOf(h) };
  const gate = checkLoginIp(meta.ip);
  if (!gate.ok) {
    await recordSecurityEvent({ kind: "login.ip_blocked", loginId: hqLoginId, ...meta });
    return { error: `시도가 너무 많습니다. ${Math.ceil(gate.retryAfterSec / 60)}분 후 다시 시도하세요` };
  }
  try {
    await createFirstBranch({ hqLoginId, hqPassword, branch: branchFrom(fd) });
  } catch (e) {
    if (e instanceof SetupAuthError) {
      recordLoginFailure(meta.ip);
      await recordSecurityEvent({ kind: "login.failure", userId: e.userId ?? null, loginId: hqLoginId, ...meta, detail: { via: "first_branch" } });
    }
    return { error: toMessage(e) };
  }
  clearLoginFailures(meta.ip);
  redirect("/login?setup=done");
}
