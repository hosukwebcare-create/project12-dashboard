import { redirect } from "next/navigation";
import { setupState } from "@/modules/setup/repo";
import { FirstBranchForm, SetupForm } from "./setup-form";

export const metadata = { title: "처음 설정" };
export const dynamic = "force-dynamic";

/**
 * 사용자가 한 명도 없을 때는 본사 계정과 첫 지점을 만든다.
 * 사용자는 있는데 지점이 없을 때(지점 없이 계정만 만든 경우)는 첫 지점만 만든다 — 그 상태로는 아무도 로그인할 수 없다.
 */
export default async function SetupPage() {
  const state = await setupState();
  if (state === "ready") redirect("/login");
  return (
    <main className="mx-auto max-w-2xl px-6 py-12">
      <div className="mb-8 text-lg font-semibold tracking-tight">Project 12</div>
      {state === "fresh" ? (
        <>
          <h1 className="text-2xl font-semibold tracking-tight">처음 설정</h1>
          <p className="mt-1 mb-8 text-sm text-muted-foreground">운영 데이터가 비어 있습니다. 본사 관리자 계정과 첫 지점을 만듭니다. 이 화면은 설정이 끝나면 더 이상 열리지 않습니다.</p>
          <SetupForm />
        </>
      ) : (
        <>
          <h1 className="text-2xl font-semibold tracking-tight">첫 지점 만들기</h1>
          <p className="mt-1 mb-8 text-sm text-muted-foreground">계정은 있지만 지점이 아직 없습니다. 지점이 하나는 있어야 로그인할 수 있습니다. 본사 관리자 계정으로 확인한 뒤 첫 지점을 만드세요.</p>
          <FirstBranchForm />
        </>
      )}
    </main>
  );
}
