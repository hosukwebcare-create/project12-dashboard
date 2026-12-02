import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getCtx } from "@/lib/auth/ctx";
import { fmtDateTime } from "@/lib/format";
import { guarded } from "@/lib/page-guard";
import { ERROR_LOG_RETENTION_DAYS, listErrorLogs } from "@/modules/errors/repo";

export const metadata = { title: "오류 기록" };
export const dynamic = "force-dynamic";

const SOURCE_LABEL: Record<string, string> = { render: "화면", action: "저장·버튼", route: "API", proxy: "접속 처리" };

async function ErrorLogsPage() {
  const ctx = await getCtx();
  const { rows, last24h: recent } = await listErrorLogs(ctx);
  return (
    <Card>
      <CardHeader>
        <CardTitle>오류 기록 (최근 {rows.length}건 · 24시간 {recent}건)</CardTitle>
        <CardDescription>
          사용자가 오류 화면(&ldquo;다시 시도&rdquo; 버튼이 있는 화면)을 본 일이 여기에 남습니다. 입력이 틀려서 안내 문구가 뜬 것은 오류가 아니라 남지 않습니다. 회원 이름·연락처 같은 값은 남기지 않고, {ERROR_LOG_RETENTION_DAYS}일이 지나면
          자동으로 지워집니다. 같은 주소에서 거듭 나면 개발 쪽에 이 화면을 보여 주세요.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">기록된 오류가 없습니다</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-muted-foreground">
                <tr>
                  <th className="py-1 pr-3">일시</th>
                  <th className="py-1 pr-3">어디서</th>
                  <th className="py-1 pr-3">주소</th>
                  <th className="py-1 pr-3">내용</th>
                  <th className="py-1 pr-3">오류 번호</th>
                  <th className="py-1">버전</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id} className="border-t align-top">
                    <td className="py-1.5 pr-3 whitespace-nowrap tabular-nums">{fmtDateTime(r.at)}</td>
                    <td className="py-1.5 pr-3 whitespace-nowrap">{SOURCE_LABEL[r.source] ?? r.source}</td>
                    <td className="py-1.5 pr-3 font-mono text-[13px] break-all">
                      {r.method ? `${r.method} ` : ""}
                      {r.path}
                    </td>
                    <td className="py-1.5 pr-3 break-words">
                      {r.name ? <span className="font-medium">{r.name}: </span> : null}
                      {r.message}
                    </td>
                    <td className="py-1.5 pr-3 font-mono text-[13px] text-muted-foreground">{r.digest ?? "-"}</td>
                    <td className="py-1.5 font-mono text-[13px] text-muted-foreground">{r.commit ?? "-"}</td>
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

export default guarded(ErrorLogsPage);
