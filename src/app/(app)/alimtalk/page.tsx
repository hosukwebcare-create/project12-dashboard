import Link from "next/link";
import { AlimtalkComposer } from "@/components/app/alimtalk-composer";
import { PageHeader } from "@/components/app/page-header";
import { Button } from "@/components/ui/button";
import { getCtx, MANAGER_ROLES, requireRole } from "@/lib/auth/ctx";
import { guarded } from "@/lib/page-guard";
import { getProvider } from "@/modules/alimtalk/provider";
import { buildRecipients, listTemplates } from "@/modules/alimtalk/repo";
import { paymentTargets } from "@/modules/payments/repo";

export const metadata = { title: "알림톡" };

async function AlimtalkPage({ searchParams }: { searchParams: Promise<{ unpaid?: string }> }) {
  const ctx = await getCtx();
  requireRole(ctx, ...MANAGER_ROLES);
  // 결제 대상 화면에서 넘어온 경우: 좌석 이용료가 미납(예정)인 회원을 미리 골라 둔다
  const unpaid = (await searchParams).unpaid === "1";
  const unpaidIds = unpaid ? [...new Set((await paymentTargets(ctx)).filter((r) => r.status === "pending" && r.amount > 0).map((r) => r.memberId))] : [];
  const [templates, memberRecipients, guardianRecipients] = await Promise.all([
    listTemplates(ctx),
    buildRecipients(ctx, { group: "all", recipientType: "member" }),
    buildRecipients(ctx, { group: "all", recipientType: "guardian" }),
  ]);
  const gPhone = new Map(guardianRecipients.map((r) => [r.memberId, Boolean(r.phone)]));
  const focusIds = new Set((await buildRecipients(ctx, { group: "focus", recipientType: "member" })).map((r) => r.memberId));
  const members = memberRecipients.map((r) => ({ id: r.memberId, name: r.name, seatNo: r.seatNo, focusCare: focusIds.has(r.memberId), hasPhone: Boolean(r.phone), hasGuardianPhone: gPhone.get(r.memberId) ?? false }));
  let providerName = "mock";
  try {
    providerName = getProvider().name;
  } catch {
    providerName = "미설정";
  }
  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader
        title="카카오 알림톡"
        description={`${ctx.branchName} · 주간리포트 안내·공지 발송`}
        actions={
          <Button asChild variant="outline" size="sm">
            <Link href="/alimtalk/history">발송 이력</Link>
          </Button>
        }
      />
      <AlimtalkComposer templates={templates.map((t) => ({ id: t.id, name: t.name, body: t.body, variables: t.variables }))} members={members} branchName={ctx.branchName} providerName={providerName} initialPicked={unpaidIds} pickedNote={unpaid ? `좌석 이용료 미납 회원 ${unpaidIds.length}명을 골라 두었습니다 (금액이 정해진 건만). 보내기 전에 대상을 확인하세요.` : undefined} />
    </div>
  );
}

export default guarded(AlimtalkPage);
