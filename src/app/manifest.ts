import type { MetadataRoute } from "next";

/**
 * 홈 화면에 설치(휴대폰·태블릿의 '홈 화면에 추가')했을 때의 이름·아이콘·시작 화면.
 * 설치하면 주소창 없이 앱처럼 뜬다. 태블릿으로 라운딩을 도는 조교는 시작 화면이 라운딩이 되도록 홈(/)에서 역할에 따라 넘긴다.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Project 12 통합관리",
    short_name: "Project 12",
    description: "관리형 스터디카페 통합관리형 대시보드",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#f1f1f2",
    theme_color: "#1b1b1f",
    lang: "ko",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
