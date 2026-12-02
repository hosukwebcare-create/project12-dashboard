import { startTransition, type FormEvent } from "react";

/**
 * <form action={formAction}> 대신 <form onSubmit={keepInput(formAction)}> 로 쓴다.
 *
 * React 는 action 속성으로 제출된 폼을 결과와 무관하게 초기화한다. 그래서 검증 오류가 하나만 나도
 * 사용자가 채운 입력이 전부 사라진다(회원 등록 폼이라면 20칸 넘게). onSubmit 으로 직접 부르면 입력이 남는다.
 * 성공했을 때 비워야 하는 폼은 스스로 reset 하거나 이동한다.
 */
export function keepInput(formAction: (fd: FormData) => void, before?: () => void) {
  return (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    before?.();
    const fd = new FormData(e.currentTarget);
    // 누른 버튼의 name/value 는 FormData 에 자동으로 들어가지 않는다
    const submitter = (e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | HTMLInputElement | null;
    if (submitter?.name) fd.append(submitter.name, submitter.value);
    startTransition(() => formAction(fd));
  };
}
