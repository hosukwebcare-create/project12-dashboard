"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useActionState, useEffect } from "react";
import { Button } from "@/components/ui/button";
import type { ActionState } from "@/lib/action-utils";
import { keepInput } from "@/lib/keep-input";

type Row = { memberId: string; name: string; seatNo: number | null; endDate: string; daysLeft: number };

/**
 * 등록 기간이 지난 회원을 골라 한꺼번에 재등록(지난 기간 다음 날부터 같은 길이) 또는 퇴원 처리한다.
 * 예전에는 한 명씩 회원 화면에 들어가 날짜를 고치거나 상태를 바꿔야 했다.
 */
export function ExpiredBulk({ rows, action }: { rows: Row[]; action: (prev: ActionState, fd: FormData) => Promise<ActionState> }) {
  const [state, formAction, pending] = useActionState<ActionState, FormData>(action, {});
  const router = useRouter();
  useEffect(() => {
    if (state.ok || state.error) router.refresh();
  }, [state, router]);
  return (
    <form onSubmit={keepInput(formAction)} className="border-t border-border">
      <p className="bg-destructive/5 px-4 py-2 text-xs font-medium text-destructive">등록 기간이 지난 회원 {rows.length}명 — 골라서 한 번에 처리할 수 있습니다</p>
      <ul className="divide-y divide-border">
        {rows.map((r) => (
          <li key={r.memberId} className="flex items-center gap-3 px-4 py-1.5 text-[13px]">
            <input type="checkbox" name="memberId" value={r.memberId} defaultChecked className="size-4" aria-label={`${r.name} 선택`} />
            <span className="w-8 text-right text-muted-foreground tabular-nums">{r.seatNo ?? "-"}</span>
            <Link href={`/members/${r.memberId}`} className="min-w-0 flex-1 truncate font-medium hover:underline">
              {r.name}
            </Link>
            <span className="font-semibold whitespace-nowrap text-destructive tabular-nums">{-r.daysLeft}일 지남</span>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center gap-2 border-t border-border px-4 py-2">
        <Button type="submit" name="intent" value="renew" size="sm" disabled={pending}>
          고른 회원 재등록
        </Button>
        <Button type="submit" name="intent" value="withdraw" size="sm" variant="outline" disabled={pending}>
          고른 회원 퇴원
        </Button>
        <span className="text-xs text-muted-foreground">재등록은 지난 기간 다음 날부터 같은 길이로 잡습니다</span>
        {state.error ? (
          <span role="alert" className="basis-full text-xs text-destructive">
            {state.error}
          </span>
        ) : state.ok ? (
          <span className="basis-full text-xs text-success">처리했습니다</span>
        ) : null}
      </div>
    </form>
  );
}
