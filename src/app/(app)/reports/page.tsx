import { ChevronLeft, ChevronRight } from "lucide-react";
import Link from "next/link";
import { ExportLink } from "@/components/app/export-link";
import { PageHeader } from "@/components/app/page-header";
import { PrintButton } from "@/components/app/print-button";
import { Button } from "@/components/ui/button";
import { getCtx } from "@/lib/auth/ctx";
import { guarded } from "@/lib/page-guard";
import { formatHours } from "@/lib/rules/worklog";
import { todayKey } from "@/lib/rules/week";
import { cn } from "@/lib/utils";
import { monthlyReport, type MonthStat } from "@/modules/reports/repo";

export const metadata = { title: "월간 요약" };
export const dynamic = "force-dynamic";

const won = (n: number) => n.toLocaleString("ko-KR");

function shiftMonth(ym: string, by: number): string {
  const d = new Date(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)) - 1 + by, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function Tile({ label, value, unit, sub, tone }: { label: string; value: string; unit?: string; sub?: string; tone?: "up" | "down" }) {
  return (
    <div className="bg-card px-5 py-4">
      <p className="text-[13px] text-muted-foreground">{label}</p>
      <p className="mt-1.5 text-[26px] leading-none font-semibold tracking-tight tabular-nums">
        {value}
        {unit ? <span className="ml-1 text-sm font-normal text-muted-foreground">{unit}</span> : null}
      </p>
      {sub ? <p className={cn("mt-1.5 text-xs", tone === "up" ? "text-success" : tone === "down" ? "text-destructive" : "text-muted-foreground")}>{sub}</p> : null}
    </div>
  );
}

/** 지난달과 견준 말. 금액·명수는 차이, 비율은 %p */
function versus(cur: number | null, prev: number | null, unit: string): { text: string; tone?: "up" | "down" } {
  if (cur === null || prev === null) return { text: "지난달 자료 없음" };
  const d = cur - prev;
  if (d === 0) return { text: "지난달과 같음" };
  return { text: `지난달보다 ${won(Math.abs(d))}${unit} ${d > 0 ? "늘음" : "줄음"}`, tone: d > 0 ? "up" : "down" };
}

type Metric = { label: string; unit: string; value: (m: MonthStat) => number | null; fmt?: (n: number) => string };
const METRICS: Metric[] = [
  { label: "신규 등록", unit: "명", value: (m) => m.newMembers },
  { label: "재등록", unit: "명", value: (m) => m.renewals },
  { label: "퇴원", unit: "명", value: (m) => m.withdrawn },
  { label: "받은 돈", unit: "원", value: (m) => m.receivedSeat + m.receivedMeal },
  { label: "출석률", unit: "%", value: (m) => m.attendanceRate },
  { label: "벌점 합계", unit: "점", value: (m) => m.penaltyPoints },
  { label: "식수", unit: "식", value: (m) => m.meals },
  { label: "근무시간", unit: "h", value: (m) => m.workHoursX100, fmt: (n) => formatHours(n) },
];

async function ReportsPage({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const ctx = await getCtx();
  const sp = await searchParams;
  const today = todayKey();
  const thisMonth = today.slice(0, 7);
  const month = sp.month && /^\d{4}-\d{2}$/.test(sp.month) && sp.month <= thisMonth ? sp.month : thisMonth;
  const r = await monthlyReport(ctx, month, today, 6);
  const cur = r.months[r.months.length - 1];
  const prev = r.months[r.months.length - 2];
  const received = (m: MonthStat) => m.receivedSeat + m.receivedMeal;
  const vReceived = versus(received(cur), received(prev), "원");
  const vAttend = versus(cur.attendanceRate, prev.attendanceRate, "%p");
  const net = cur.newMembers - cur.withdrawn;

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <PageHeader
        title="월간 요약"
        description={`${r.branchName} · ${month}${month === thisMonth ? " (진행 중)" : ""}`}
        actions={
          <div className="flex flex-wrap items-center gap-2 print:hidden">
            <Button asChild variant="outline" size="icon" className="size-9">
              <Link href={`/reports?month=${shiftMonth(month, -1)}`} aria-label="이전 달">
                <ChevronLeft />
              </Link>
            </Button>
            {month < thisMonth ? (
              <Button asChild variant="outline" size="icon" className="size-9">
                <Link href={`/reports?month=${shiftMonth(month, 1)}`} aria-label="다음 달">
                  <ChevronRight />
                </Link>
              </Button>
            ) : null}
            <ExportLink href={`/api/export/rounding?month=${month}`} label="회원별 출석·벌점 엑셀" />
            <PrintButton />
          </div>
        }
      />

      <div className="grid gap-px overflow-hidden rounded-md bg-border ring-1 ring-border sm:grid-cols-2 lg:grid-cols-4">
        <Tile label={`${month} 받은 돈`} value={won(received(cur))} unit="원" sub={`좌석 ${won(cur.receivedSeat)} · 식사 ${won(cur.receivedMeal)} · ${vReceived.text}`} tone={vReceived.tone} />
        <Tile label="회원 변동" value={`${net > 0 ? "+" : ""}${net}`} unit="명" sub={`신규 ${cur.newMembers} · 재등록 ${cur.renewals} · 퇴원 ${cur.withdrawn}`} tone={net > 0 ? "up" : net < 0 ? "down" : undefined} />
        <Tile label="출석률" value={cur.attendanceRate === null ? "-" : String(cur.attendanceRate)} unit={cur.attendanceRate === null ? undefined : "%"} sub={vAttend.text} tone={vAttend.tone} />
        <Tile label="지금 받을 돈" value={won(r.now.money.total)} unit="원" sub={`좌석 미납 ${r.now.money.seat.pending}건 · 식사 미수 ${r.now.money.meal.pending}명 · 등록 ${r.now.enrolled}/${r.now.seats}석`} />
      </div>

      <section className="overflow-hidden rounded-md bg-card ring-1 ring-border">
        <div className="flex items-baseline justify-between gap-4 border-b border-border px-4 py-2">
          <h2 className="text-sm font-bold">최근 6개월 흐름</h2>
          <span className="text-xs text-muted-foreground">막대는 그 줄에서 가장 큰 달을 기준으로 한 길이입니다</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[46rem] text-sm">
            <thead>
              <tr className="bg-muted/50 text-xs text-muted-foreground">
                <th className="px-4 py-2 text-left font-medium">항목</th>
                {r.months.map((m) => (
                  <th key={m.yearMonth} className={cn("px-3 py-2 text-right font-medium tabular-nums", m.yearMonth === month && "text-foreground")}>
                    {Number(m.yearMonth.slice(5))}월
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {METRICS.map((metric) => {
                const values = r.months.map(metric.value);
                const max = Math.max(1, ...values.map((v) => v ?? 0));
                return (
                  <tr key={metric.label}>
                    <th scope="row" className="px-4 py-2.5 text-left font-medium whitespace-nowrap">
                      {metric.label} <span className="text-xs font-normal text-muted-foreground">({metric.unit})</span>
                    </th>
                    {r.months.map((m, k) => {
                      const v = values[k];
                      return (
                        <td key={m.yearMonth} className="px-3 py-2.5 text-right align-bottom tabular-nums">
                          <div className={cn(v ? "font-medium" : "text-muted-foreground")}>{v === null ? "-" : metric.fmt ? metric.fmt(v) : won(v)}</div>
                          <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden>
                            <div className={cn("h-full rounded-full", m.yearMonth === month ? "bg-primary" : "bg-primary/40")} style={{ width: `${v ? Math.max(4, Math.round((v / max) * 100)) : 0}%` }} />
                          </div>
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
      <p className="text-xs text-muted-foreground">
        신규·재등록은 그 달에 시작한 등록기간으로 셉니다(첫 등록기간이면 신규). 받은 돈은 결제일을 적은 건만, 출석률은 출석 a 인 날 ÷ 출석이 적힌 날입니다. 급여는 근무 › 월 집계에서 봅니다.
      </p>
    </div>
  );
}

export default guarded(ReportsPage);
