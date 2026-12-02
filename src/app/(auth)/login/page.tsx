import { redirect } from "next/navigation";
import { setupState } from "@/modules/setup/repo";
import { LoginForm } from "./login-form";

export const metadata = { title: "로그인" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string; setup?: string }> }) {
  const { next, setup } = await searchParams;
  // 계정이 없거나(처음 설정) 지점이 하나도 없으면(아무도 로그인할 수 없다) 설정 화면으로 보낸다
  if ((await setupState()) !== "ready") redirect("/setup");
  return (
    <main className="grid min-h-screen lg:grid-cols-[1.1fr_1fr]">
      {/* 왼쪽 패널은 흰 바탕이다. 예전 어두운 패널 시절의 text-white 를 그대로 두면 글씨가 사라진다. */}
      <section className="hidden border-r border-border bg-card text-card-foreground lg:flex lg:flex-col lg:justify-center lg:p-12">
        <div className="text-lg font-semibold tracking-tight">Project 12</div>
        <h2 className="mt-3 text-[28px] leading-tight font-semibold tracking-tight">통합관리형 대시보드</h2>
      </section>
      <section className="flex items-center justify-center p-6 sm:p-10">
        <div className="w-full max-w-sm">
          <div className="mb-8 text-lg font-semibold tracking-tight lg:hidden">Project 12</div>
          <h1 className="text-2xl font-semibold tracking-tight">로그인</h1>
          <p className="mt-1 mb-6 text-sm text-muted-foreground">{setup === "done" ? "처음 설정이 끝났습니다. 방금 만든 본사 계정으로 들어가세요." : "지점에서 받은 계정으로 들어갑니다."}</p>
          <LoginForm next={next ?? ""} />
          <p className="mt-6 text-xs leading-relaxed text-muted-foreground">비밀번호를 5회 틀리면 10분간 잠깁니다. 잊었다면 지점장에게 재설정을 요청하세요.</p>
        </div>
      </section>
    </main>
  );
}
