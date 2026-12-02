import Link from "next/link";
import { PageHeader } from "@/components/app/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { getCtx, MANAGER_ROLES } from "@/lib/auth/ctx";
import { guarded } from "@/lib/page-guard";
import { toDateKey, todayKey, weekStart } from "@/lib/rules/week";
import { searchMembers } from "@/modules/members/repo";
import { STATUS_LABEL } from "@/modules/members/schema";

export const metadata = { title: "회원 찾기" };

/** 상단 검색창의 결과. 찾은 회원에서 상세·상담·결제·라운딩 기록으로 바로 넘어간다 */
async function SearchPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const ctx = await getCtx();
  const q = ((await searchParams).q ?? "").trim();
  const rows = await searchMembers(ctx, q);
  const canCounsel = ctx.role !== "assistant";
  const canPay = MANAGER_ROLES.includes(ctx.role);
  const week = toDateKey(weekStart(todayKey()));
  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title="회원 찾기" description={q ? `${ctx.branchName} · \u201c${q}\u201d ${rows.length}명${rows.length === 30 ? " (30명까지 표시)" : ""}` : ctx.branchName} />
      <form className="mb-4 flex gap-2" role="search">
        <Input name="q" defaultValue={q} autoFocus placeholder="이름 · 학교 · 좌석번호 · 연락처 뒷자리" aria-label="회원 찾기" className="max-w-md bg-card" />
        <Button type="submit">찾기</Button>
      </form>
      {!q ? (
        <p className="text-sm text-muted-foreground">이름 일부, 학교, 좌석번호, 연락처 숫자(4자리 이상)로 찾을 수 있습니다. 보호자 연락처로도 찾습니다.</p>
      ) : rows.length === 0 ? (
        <p className="rounded-md bg-card px-4 py-10 text-center text-sm text-muted-foreground ring-1 ring-border">찾는 회원이 없습니다. 다른 지점 회원이라면 상단에서 지점을 바꿔 다시 찾으세요.</p>
      ) : (
        <ul className="divide-y divide-border overflow-hidden rounded-md bg-card ring-1 ring-border">
          {rows.map((m) => (
            <li key={m.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
              <span className="w-10 text-right text-sm text-muted-foreground tabular-nums">{m.seatNo ? `${m.seatNo}번` : "-"}</span>
              <div className="min-w-0 flex-1">
                <Link href={`/members/${m.id}`} className="font-semibold hover:underline">
                  {m.name}
                </Link>
                <span className="ml-2 rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground">{STATUS_LABEL[m.status]}</span>
                <p className="mt-0.5 text-[13px] text-muted-foreground">
                  {[m.school ? `${m.school}${m.grade ? ` ${m.grade}` : ""}` : null, m.phone ?? null].filter(Boolean).join(" · ") || "\u00a0"}
                </p>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <Button asChild size="sm" variant="outline">
                  <Link href={`/members/${m.id}`}>상세</Link>
                </Button>
                {canCounsel ? (
                  <Button asChild size="sm" variant="outline">
                    <Link href={`/counsel/entry?memberId=${m.id}&logType=weekly&periodDate=${week}`}>상담</Link>
                  </Button>
                ) : null}
                <Button asChild size="sm" variant="outline">
                  <Link href={`/members/${m.id}?week=${week}`}>라운딩 · 벌점</Link>
                </Button>
                {canPay ? (
                  <Button asChild size="sm" variant="outline">
                    <Link href={`/payments?status=all&range=all&member=${m.id}`}>결제</Link>
                  </Button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default guarded(SearchPage);
