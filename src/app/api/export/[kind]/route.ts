import { NextResponse, type NextRequest } from "next/server";
import { tryGetCtx } from "@/lib/auth/ctx";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { withRequestRls } from "@/lib/rls";
import { toCsv } from "@/lib/rules/csv";
import { buildExport, EXPORT_KINDS, type ExportKind } from "@/modules/export/repo";

/** 화면의 표를 CSV 로 내려받는다(엑셀에서 바로 열림). 지점장·본사만 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ kind: string }> }) {
  const ctx = await tryGetCtx();
  if (!ctx) return NextResponse.json({ error: "로그인이 필요합니다" }, { status: 401 });
  const { kind } = await params;
  if (!(EXPORT_KINDS as readonly string[]).includes(kind)) return NextResponse.json({ error: "없는 내보내기입니다" }, { status: 404 });
  const q = req.nextUrl.searchParams;
  try {
    const table = await withRequestRls(() => buildExport(ctx, kind as ExportKind, { month: q.get("month") ?? undefined, status: q.get("status") ?? undefined, range: q.get("range") ?? undefined, id: q.get("id") ?? undefined }));
    const filename = `${table.name}-${ctx.branchName}.csv`;
    return new NextResponse(toCsv(table.header, table.rows), {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        // 헤더에는 ASCII 만 허용되므로 한글 이름은 RFC 5987 로 붙인다
        "Content-Disposition": `attachment; filename="export-${kind}.csv"; filename*=UTF-8''${encodeURIComponent(filename)}`,
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    if (e instanceof ForbiddenError) return NextResponse.json({ error: e.message }, { status: 403 });
    if (e instanceof NotFoundError) return NextResponse.json({ error: e.message }, { status: 404 });
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}
