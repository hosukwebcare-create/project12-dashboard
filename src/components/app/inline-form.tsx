"use client";

import { Check } from "lucide-react";
import { useRouter } from "next/navigation";
import { startTransition, useActionState, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { ActionState } from "@/lib/action-utils";
import { cn } from "@/lib/utils";

type Props = {
  action: (prev: ActionState, fd: FormData) => Promise<ActionState>;
  submitLabel?: string;
  className?: string;
  /**
   * 폼에 id 를 주면 표의 다른 칸에 있는 입력도 `form={id}` 로 이 폼에 묶을 수 있다.
   * 표에서 한 줄이 한 폼이면서 칸마다 머리글이 따로 있어야 할 때 쓴다.
   */
  id?: string;
  children?: React.ReactNode;
};

/**
 * 서버 액션의 오류·성공 상태를 보여주는 가벼운 폼 래퍼. 필드는 서버 컴포넌트에서 children으로 넘긴다.
 * 폼 action 속성 대신 onSubmit에서 액션을 호출하는 이유: React는 action 속성으로 제출된 폼을 결과와 무관하게 초기화하므로,
 * 검증 오류가 나면 입력한 값이 모두 사라진다. 여기서는 성공했을 때만 초기화한다.
 */
export function InlineForm({ action, submitLabel = "저장", className, id, children }: Props) {
  const [state, formAction, pending] = useActionState<ActionState, FormData>(action, {});
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state.ok && !state.error) {
      const form = formRef.current;
      if (form) {
        // React 는 select 의 defaultValue 를 처음 그릴 때만 적용한다. reset() 은 그 처음 값으로 되돌리므로,
        // 그대로 두면 저장은 됐는데 화면은 예전 값을 보여 주고, 그 줄을 다시 저장하면 예전 값이 도로 써진다.
        // 방금 저장한 선택을 기본값으로 삼은 뒤 reset 한다. (form.elements 는 form= 속성으로 묶인 칸도 포함한다)
        for (const el of Array.from(form.elements)) {
          if (el instanceof HTMLSelectElement) for (const o of Array.from(el.options)) o.defaultSelected = o.selected;
        }
        // 포커스가 있는 숫자 칸에는 React 가 새 기본값을 넣지 않는다. 포커스를 풀어 새로 받은 값이 보이게 한다
        const active = document.activeElement;
        if (active instanceof HTMLInputElement && active.form === form) active.blur();
        form.reset();
      }
      router.refresh();
    }
  }, [state, router]);
  // "저장됨"은 저장 직후에만 뜬다. 다시 만지기 시작하거나 몇 초 지나면 그 결과를 '본 것'으로 치워 옛 표시가 남지 않는다
  const [seen, setSeen] = useState<ActionState | null>(null);
  const saved = Boolean(state.ok && !state.error) && seen !== state;
  useEffect(() => {
    if (!saved) return;
    const t = setTimeout(() => setSeen(state), 4000);
    return () => clearTimeout(t);
  }, [saved, state]);
  return (
    <form
      ref={formRef}
      id={id}
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        startTransition(() => formAction(fd));
      }}
      onInput={() => setSeen(state)}
      className={cn("flex flex-wrap items-end gap-2", className)}
    >
      {children}
      {/* 결과는 버튼 자리에서 보인다. 표 한 칸이 폼일 때 글자를 옆에 붙이면 칸이 늘어나 행 높이가 뛴다 */}
      <Button type="submit" size="sm" variant="outline" disabled={pending} className={cn(saved && "border-success/40 text-success hover:text-success")}>
        {pending ? (
          "저장 중…"
        ) : saved ? (
          <span className="inline-flex items-center gap-1 animate-in fade-in duration-200">
            <Check className="size-3.5" aria-hidden />
            저장됨
          </span>
        ) : (
          submitLabel
        )}
      </Button>
      {state.error ? <span className="basis-full text-xs break-keep text-destructive">{state.error}</span> : null}
    </form>
  );
}
