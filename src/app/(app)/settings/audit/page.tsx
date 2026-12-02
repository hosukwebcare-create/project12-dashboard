import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getCtx } from "@/lib/auth/ctx";
import { fmtDateTime } from "@/lib/format";
import { auditFacets, listAuditLogs } from "@/modules/settings/repo";
import { guarded } from "@/lib/page-guard";

export const metadata = { title: "감사 로그" };

const ENTITY_LABEL: Record<string, string> = {
  member: "회원",
  branch: "지점",
  issue: "이슈",
  user: "사용자",
  check: "라운딩·체크",
  counsel_log: "상담일지",
  counsel_appointment: "상담 일정",
  meal_order: "식사 주문",
  meal_settings: "식사 설정",
  meal_settlement: "식사 정산",
  seat_payment: "좌석 결제",
  work_log: "근무 기록",
  staff_profile: "직원 근무 정보",
  shift_slot: "근무 타임",
  export: "엑셀 내려받기",
};
const ACTION_LABEL: Record<string, string> = { create: "생성", update: "수정", status: "상태 변경", seat: "좌석 변경", delete: "삭제" };

function fmt(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

type Search = { entity?: string; action?: string; actor?: string; from?: string; to?: string; q?: string };
const selectClass = "h-9 rounded-md border border-input bg-card px-2 text-sm";

async function AuditPage({ searchParams }: { searchParams: Promise<Search> }) {
  const ctx = await getCtx();
  const sp = await searchParams;
  const filter = { entity: sp.entity || undefined, action: sp.action || undefined, actorId: sp.actor || undefined, from: sp.from || undefined, to: sp.to || undefined, q: sp.q || undefined };
  const filtered = Object.values(filter).some(Boolean);
  const [rows, facets] = await Promise.all([listAuditLogs(ctx, { ...filter, limit: filtered ? 1000 : 200 }), auditFacets(ctx)]);
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          감사 로그 ({filtered ? "찾은" : "최근"} {rows.length}건)
        </CardTitle>
        <CardDescription>회원·이슈·설정·사용자의 변경 이력입니다. 삭제되지 않습니다. 대상·동작·사람·기간으로 좁히거나, 이름 같은 글자로 변경 내용을 찾을 수 있습니다.</CardDescription>
      </CardHeader>
      <CardContent>
        <form className="mb-4 flex flex-wrap items-end gap-2" role="search" aria-label="감사 로그 찾기">
          <select name="entity" defaultValue={sp.entity ?? ""} className={selectClass} aria-label="대상">
            <option value="">대상 전체</option>
            {facets.entities.map((e) => (
              <option key={e} value={e}>
                {ENTITY_LABEL[e] ?? e}
              </option>
            ))}
          </select>
          <select name="action" defaultValue={sp.action ?? ""} className={selectClass} aria-label="동작">
            <option value="">동작 전체</option>
            {facets.actions.map((a) => (
              <option key={a} value={a}>
                {ACTION_LABEL[a] ?? a}
              </option>
            ))}
          </select>
          <select name="actor" defaultValue={sp.actor ?? ""} className={selectClass} aria-label="행위자">
            <option value="">사람 전체</option>
            {facets.actors.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
          <Input name="from" type="date" defaultValue={sp.from ?? ""} className="w-38" aria-label="시작일" />
          <span className="pb-2 text-sm text-muted-foreground">~</span>
          <Input name="to" type="date" defaultValue={sp.to ?? ""} className="w-38" aria-label="종료일" />
          <Input name="q" defaultValue={sp.q ?? ""} placeholder="내용·이름으로 찾기" className="w-48" aria-label="내용으로 찾기" />
          <Button type="submit" size="sm">
            찾기
          </Button>
          {filtered ? (
            <Button asChild variant="ghost" size="sm">
              <Link href="/settings/audit">조건 지우기</Link>
            </Button>
          ) : null}
        </form>
        {filtered && rows.length === 1000 ? <p className="mb-2 text-xs text-warning">1,000건까지만 보여 줍니다. 기간을 좁혀 주세요.</p> : null}
        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">{filtered ? "조건에 맞는 기록이 없습니다" : "기록이 없습니다"}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-muted-foreground">
                <tr>
                  <th className="py-1 pr-3">일시</th>
                  <th className="py-1 pr-3">행위자</th>
                  <th className="py-1 pr-3">대상</th>
                  <th className="py-1 pr-3">동작</th>
                  <th className="py-1 pr-3">변경 전</th>
                  <th className="py-1">변경 후</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id} className="border-t align-top">
                    <td className="py-1.5 pr-3 whitespace-nowrap tabular-nums">{fmtDateTime(r.at)}</td>
                    <td className="py-1.5 pr-3 whitespace-nowrap">{r.actorName ?? "-"}</td>
                    <td className="py-1.5 pr-3 whitespace-nowrap">{ENTITY_LABEL[r.entity] ?? r.entity}</td>
                    <td className="py-1.5 pr-3 whitespace-nowrap">{ACTION_LABEL[r.action] ?? r.action}</td>
                    <td className="max-w-64 py-1.5 pr-3 break-all text-xs text-muted-foreground">{fmt(r.before)}</td>
                    <td className="max-w-64 py-1.5 break-all text-xs">{fmt(r.after)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export default guarded(AuditPage);
