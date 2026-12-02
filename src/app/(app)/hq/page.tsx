import { ChevronLeft, ChevronRight } from "lucide-react";
import Link from "next/link";
import { switchBranch } from "@/app/(auth)/login/actions";
import { PageHeader } from "@/components/app/page-header";
import { Button } from "@/components/ui/button";
import { getCtx } from "@/lib/auth/ctx";
import { guarded } from "@/lib/page-guard";
import { formatHours } from "@/lib/rules/worklog";
import { todayKey } from "@/lib/rules/week";
import { cn } from "@/lib/utils";
import { hqBoard, type HqBranchRow } from "@/modules/hq/repo";

export const metadata = { title: "전 지점 현황" };
export const dynamic = "force-dynamic";

const won = (n: number) => n.toLocaleString("ko-KR");
// 머리글은 두 줄이다: 위는 묶음(회원 · 오늘 운영 · 챙길 것 · 받을 돈), 아래는 칸 이름. 묶음 사이에만 세로선을 둔다
const GH = "px-3 pt-2 pb-1 text-left text-[11px] font-semibold tracking-wide text-muted-foreground bg-muted/50 border-l border-border first:border-l-0";
const TH = "px-3 pb-2 text-right text-xs font-medium whitespace-nowrap text-muted-foreground bg-muted/50";
const TD = "px-3 py-3 text-right text-sm tabular-nums whitespace-nowrap";
const SEP = "border-l border-border";

/** 0 은 흐리게 — 표에서 눈이 값이 있는 칸으로 먼저 간다 */
function Num({ v, unit, alert }: { v: number; unit?: string; alert?: boolean }) {
  if (v === 0) return <span className="text-muted-foreground">0</span>;
  return (
    <span className={cn("font-medium text-foreground", alert && "font-semibold text-destructive")}>
      {won(v)}
      {unit ? <span className="ml-0.5 text-xs font-normal text-muted-foreground">{unit}</span> : null}
    </span>
  );
}

/** 금액과 건수를 두 줄로. 한 줄에 붙이면 숫자 두 개가 섞여 읽힌다 */
function Money({ amount, count, unit, extra }: { amount: number; count: number; unit: string; extra?: React.ReactNode }) {
  return (
    <div className="leading-tight">
      <div>{amount === 0 ? <span className="text-muted-foreground">0</span> : <span className="font-medium">{won(amount)}<span className="ml-0.5 text-xs font-normal text-muted-foreground">원</span></span>}</div>
      <div className="mt-0.5 text-xs text-muted-foreground">
        {count}
        {unit}
        {extra}
      </div>
    </div>
  );
}

function Tile({ label, value, unit, sub, tone }: { label: string; value: string; unit?: string; sub?: string; tone?: "alert" }) {
  return (
    <div className="bg-card px-5 py-4">
      <p className="text-[13px] text-muted-foreground">{label}</p>
      <p className={cn("mt-1.5 text-[26px] leading-none font-semibold tracking-tight tabular-nums", tone === "alert" && "text-destructive")}>
        {value}
        {unit ? <span className="ml-1 text-sm font-normal text-muted-foreground">{unit}</span> : null}
      </p>
      {sub ? <p className="mt-1.5 text-xs text-muted-foreground">{sub}</p> : null}
    </div>
  );
}

function shiftMonth(ym: string, by: number): string {
  const d = new Date(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)) - 1 + by, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function Section({ title, aside, children }: { title: string; aside?: string; children: React.ReactNode }) {
  return (
    <section className="overflow-hidden rounded-md bg-card ring-1 ring-border">
      <header className="flex items-baseline justify-between gap-4 border-b border-border px-4 py-2">
        <h2 className="text-sm font-bold">{title}</h2>
        {aside ? <span className="text-xs text-muted-foreground">{aside}</span> : null}
      </header>
      <div className="overflow-x-auto">{children}</div>
    </section>
  );
}

/** 지점 이름을 누르면 그 지점으로 전환해 대시보드로 간다 */
function BranchCell({ row, current }: { row: HqBranchRow; current: boolean }) {
  return (
    <td className="px-3 py-3 text-left text-sm whitespace-nowrap">
      <form action={switchBranch}>
        <input type="hidden" name="branchId" value={row.branchId} />
        <button type="submit" className={cn("font-semibold underline-offset-4 hover:underline", current && "text-primary")} title={`${row.branchName} 지점으로 전환`}>
          {row.branchName}
        </button>
      </form>
    </td>
  );
}

async function HqPage({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const ctx = await getCtx();
  const sp = await searchParams;
  const today = todayKey();
  const thisMonth = today.slice(0, 7);
  const month = sp.month && /^\d{4}-\d{2}$/.test(sp.month) && sp.month <= thisMonth ? sp.month : thisMonth;
  const rows = await hqBoard(ctx, today, month);
  const sum = (f: (r: HqBranchRow) => number) => rows.reduce((a, r) => a + f(r), 0);
  const totalSeats = sum((r) => r.seats);
  const totalEnrolled = sum((r) => r.enrolled);
  const totalUnpaid = sum((r) => r.unpaidSeat.amount + r.unpaidMeal.amount);
  const urgent = sum((r) => r.highIssues + r.expired);

  return (
    <div className="space-y-5">
      <PageHeader
        title="전 지점 현황"
        description={`본사 · 지점 ${rows.length}곳 · 지점 이름을 누르면 그 지점으로 전환합니다`}
        actions={
          <div className="flex items-center gap-1">
            <Button asChild variant="outline" size="icon" className="size-9">
              <Link href={`/hq?month=${shiftMonth(month, -1)}`} aria-label="이전 달">
                <ChevronLeft />
              </Link>
            </Button>
            <span className="min-w-20 text-center text-sm font-semibold tabular-nums">{month}</span>
            {month < thisMonth ? (
              <Button asChild variant="outline" size="icon" className="size-9">
                <Link href={`/hq?month=${shiftMonth(month, 1)}`} aria-label="다음 달">
                  <ChevronRight />
                </Link>
              </Button>
            ) : null}
          </div>
        }
      />

      {/* 맨 위: 전 지점 합계 네 가지. 표를 읽기 전에 전체 크기와 급한 것부터 보인다 */}
      <div className="grid gap-px overflow-hidden rounded-md bg-border ring-1 ring-border sm:grid-cols-2 lg:grid-cols-4">
        <Tile label="등록 회원" value={won(totalEnrolled)} unit={`/ ${won(totalSeats)}석`} sub={totalSeats > 0 ? `가동률 ${Math.round((totalEnrolled / totalSeats) * 100)}% · 휴원 ${sum((r) => r.paused)}명` : undefined} />
        <Tile label={`${month} 받은 돈`} value={won(sum((r) => r.receivedSeat + r.receivedMeal))} unit="원" sub={`좌석 ${won(sum((r) => r.receivedSeat))} · 식사 ${won(sum((r) => r.receivedMeal))}`} />
        <Tile label="지금 받을 돈" value={won(totalUnpaid)} unit="원" sub={`좌석 미납 ${sum((r) => r.unpaidSeat.pending)}건 · 식사 미수 ${sum((r) => r.unpaidMeal.pending)}명`} />
        <Tile label="바로 챙길 것" value={String(urgent)} unit="건" tone={urgent > 0 ? "alert" : undefined} sub={`긴급 이슈 ${sum((r) => r.highIssues)} · 등록 기간 지남 ${sum((r) => r.expired)}`} />
      </div>

      <Section title="지금" aside="오늘 기준 · 각 지점 화면과 같은 숫자">
        <table className="w-full min-w-[60rem]">
          <thead>
            <tr>
              <th className={GH} rowSpan={2}>
                <span className="text-xs font-medium">지점</span>
              </th>
              <th className={GH} colSpan={3}>
                회원
              </th>
              <th className={GH} colSpan={2}>
                오늘 운영
              </th>
              <th className={GH} colSpan={4}>
                챙길 것
              </th>
              <th className={GH} colSpan={2}>
                받을 돈
              </th>
            </tr>
            <tr>
              <th className={cn(TH, SEP)}>등록 / 좌석</th>
              <th className={TH}>가동률</th>
              <th className={TH}>휴원</th>
              <th className={cn(TH, SEP)}>라운딩</th>
              <th className={TH}>주간 벌점</th>
              <th className={cn(TH, SEP)}>미해결 이슈</th>
              <th className={TH}>상담 미작성</th>
              <th className={TH}>기간 지남</th>
              <th className={TH}>만료 임박</th>
              <th className={cn(TH, SEP)}>좌석 미납</th>
              <th className={TH}>식사 미수</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {rows.map((r) => (
              <tr key={r.branchId} className={cn("hover:bg-accent/30", r.branchId === ctx.branchId && "bg-accent/30")}>
                <BranchCell row={r} current={r.branchId === ctx.branchId} />
                <td className={cn(TD, SEP)}>
                  <span className="font-medium">{r.enrolled}</span>
                  <span className="text-muted-foreground"> / {r.seats}</span>
                </td>
                <td className={TD}>
                  {r.occupancy === null ? (
                    <span className="text-muted-foreground">-</span>
                  ) : (
                    <span className="inline-flex items-center justify-end gap-2">
                      <span className="hidden h-1.5 w-14 overflow-hidden rounded-full bg-muted sm:block" aria-hidden>
                        <span className="block h-full rounded-full bg-primary" style={{ width: `${Math.min(100, r.occupancy)}%` }} />
                      </span>
                      {r.occupancy}%
                    </span>
                  )}
                </td>
                <td className={TD}>
                  <Num v={r.paused} />
                </td>
                <td className={cn(TD, SEP)}>
                  <span className={cn(r.sessionsDone === 0 && "text-muted-foreground")}>{r.sessionsDone}</span>
                  <span className="text-muted-foreground"> / {r.roundsPerDay}</span>
                </td>
                <td className={TD}>
                  <Num v={r.weeklyPoints} unit="점" />
                </td>
                <td className={cn(TD, SEP)}>
                  <Num v={r.openIssues} unit="건" />
                  {r.highIssues > 0 ? <span className="ml-1.5 rounded bg-destructive px-1.5 py-0.5 text-xs font-semibold text-white">긴급 {r.highIssues}</span> : null}
                </td>
                <td className={TD}>
                  <Num v={r.missingWeekly} unit="명" />
                </td>
                <td className={TD}>
                  <Num v={r.expired} unit="명" alert />
                </td>
                <td className={TD}>
                  <Num v={r.expiringSoon} unit="명" />
                </td>
                <td className={cn(TD, SEP)}>
                  <Money amount={r.unpaidSeat.amount} count={r.unpaidSeat.pending} unit="건" extra={r.unpriced > 0 ? <span className="ml-1.5 text-warning">금액 미정 {r.unpriced}</span> : null} />
                </td>
                <td className={TD}>
                  <Money amount={r.unpaidMeal.amount} count={r.unpaidMeal.pending} unit="명" />
                </td>
              </tr>
            ))}
          </tbody>
          {rows.length > 1 ? (
            <tfoot>
              <tr className="border-t-2 border-border bg-muted/30 font-semibold">
                <td className="px-3 py-3 text-left text-sm">합계</td>
                <td className={cn(TD, SEP)}>
                  {totalEnrolled}
                  <span className="font-normal text-muted-foreground"> / {totalSeats}</span>
                </td>
                <td className={TD}>{totalSeats > 0 ? `${Math.round((totalEnrolled / totalSeats) * 100)}%` : "-"}</td>
                <td className={TD}>{sum((r) => r.paused)}</td>
                <td className={cn(TD, SEP)}>
                  {sum((r) => r.sessionsDone)}
                  <span className="font-normal text-muted-foreground"> / {sum((r) => r.roundsPerDay)}</span>
                </td>
                <td className={TD}>{won(sum((r) => r.weeklyPoints))}</td>
                <td className={cn(TD, SEP)}>{sum((r) => r.openIssues)}</td>
                <td className={TD}>{sum((r) => r.missingWeekly)}</td>
                <td className={TD}>{sum((r) => r.expired)}</td>
                <td className={TD}>{sum((r) => r.expiringSoon)}</td>
                <td className={cn(TD, SEP)}>{won(sum((r) => r.unpaidSeat.amount))}</td>
                <td className={TD}>{won(sum((r) => r.unpaidMeal.amount))}</td>
              </tr>
            </tfoot>
          ) : null}
        </table>
      </Section>

      <Section title={`${month} 한 달`} aside="신규·재등록은 그 달에 시작한 등록기간 · 받은 돈은 결제일 기준">
        <table className="w-full min-w-[52rem]">
          <thead>
            <tr>
              <th className={GH} rowSpan={2}>
                <span className="text-xs font-medium">지점</span>
              </th>
              <th className={GH} colSpan={3}>
                회원 변동
              </th>
              <th className={GH} colSpan={3}>
                받은 돈
              </th>
              <th className={GH} colSpan={2}>
                근무
              </th>
            </tr>
            <tr>
              <th className={cn(TH, SEP)}>신규 등록</th>
              <th className={TH}>재등록</th>
              <th className={TH}>퇴원</th>
              <th className={cn(TH, SEP)}>좌석 이용료</th>
              <th className={TH}>식사비</th>
              <th className={TH}>합계</th>
              <th className={cn(TH, SEP)}>근무시간</th>
              <th className={TH}>예상 급여</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {rows.map((r) => (
              <tr key={r.branchId} className={cn("hover:bg-accent/30", r.branchId === ctx.branchId && "bg-accent/30")}>
                <BranchCell row={r} current={r.branchId === ctx.branchId} />
                <td className={cn(TD, SEP)}>
                  <Num v={r.newMembers} unit="명" />
                </td>
                <td className={TD}>
                  <Num v={r.renewals} unit="명" />
                </td>
                <td className={TD}>
                  <Num v={r.withdrawn} unit="명" />
                </td>
                <td className={cn(TD, SEP)}>
                  <Num v={r.receivedSeat} unit="원" />
                </td>
                <td className={TD}>
                  <Num v={r.receivedMeal} unit="원" />
                </td>
                <td className={cn(TD, "font-semibold")}>
                  <Num v={r.receivedSeat + r.receivedMeal} unit="원" />
                </td>
                <td className={cn(TD, SEP)}>{r.workHoursX100 === 0 ? <span className="text-muted-foreground">0</span> : `${formatHours(r.workHoursX100)}h`}</td>
                <td className={TD}>
                  <Num v={r.estimatedPay} unit="원" />
                </td>
              </tr>
            ))}
          </tbody>
          {rows.length > 1 ? (
            <tfoot>
              <tr className="border-t-2 border-border bg-muted/30 font-semibold">
                <td className="px-3 py-3 text-left text-sm">합계</td>
                <td className={cn(TD, SEP)}>{sum((r) => r.newMembers)}</td>
                <td className={TD}>{sum((r) => r.renewals)}</td>
                <td className={TD}>{sum((r) => r.withdrawn)}</td>
                <td className={cn(TD, SEP)}>{won(sum((r) => r.receivedSeat))}</td>
                <td className={TD}>{won(sum((r) => r.receivedMeal))}</td>
                <td className={TD}>{won(sum((r) => r.receivedSeat + r.receivedMeal))}</td>
                <td className={cn(TD, SEP)}>{formatHours(sum((r) => r.workHoursX100))}h</td>
                <td className={TD}>{won(sum((r) => r.estimatedPay))}</td>
              </tr>
            </tfoot>
          ) : null}
        </table>
      </Section>
      <p className="text-xs text-muted-foreground">예상 급여는 날짜마다 그날의 시급으로 계산한 값입니다(근무 › 월 집계와 같음). 받은 돈은 결제일을 적은 건만 셉니다.</p>
    </div>
  );
}

export default guarded(HqPage);
