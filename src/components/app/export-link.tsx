import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";

/** 표를 엑셀(CSV)로 내려받는 버튼. 내려받은 사실은 감사 로그에 남는다 */
export function ExportLink({ href, label = "엑셀로 내려받기" }: { href: string; label?: string }) {
  return (
    <Button asChild variant="outline" size="sm">
      {/* API 응답을 그대로 내려받으므로 Link(화면 이동)가 아니라 a 다 */}
      <a href={href} download>
        <Download /> {label}
      </a>
    </Button>
  );
}
