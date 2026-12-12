/**
 * 보내는 분 동의 문구. 문구를 바꾸면 버전을 올립니다(동의 기록에 버전이 남음).
 * 법률 검토 전 초안입니다.
 */
import type { ServiceConfig } from "./config";

export const CONSENT_VERSION = "2026-12-draft1";

export function consentItems(cfg: ServiceConfig) {
  return [
    {
      id: "collect",
      title: "[필수] 개인정보 수집·이용",
      body:
        `받는 분께 메시지를 전하기 위해 보내는 분 이름, 받는 분 호칭, 한 줄 메시지, 영상 또는 음성(얼굴·목소리 포함)을 수집합니다. ` +
        `받는 분이 처음 재생한 날부터 ${cfg.retentionAfterFirstViewDays}일, 재생하지 않으면 발송 후 ${cfg.retentionUnviewedDays}일이 지나면 자동으로 삭제합니다. ` +
        `삭제 ${cfg.deletionNoticeDays}일 전에 다운로드 안내를 보내 드립니다.`,
    },
    {
      id: "overseas",
      title: "[필수] 개인정보 국외 이전",
      body: "영상·음성 파일은 Cloudflare, Inc.(미국)의 저장·전송 서비스에 보관됩니다. 업로드할 때 전송되며, 위 보관 기간이 끝나면 삭제됩니다.",
    },
    {
      id: "responsibility",
      title: "[필수] 내용에 대한 책임",
      body: "다른 사람의 얼굴이나 목소리, 음악 등 저작물이 들어간 경우 그 권리에 대한 책임은 보내는 분께 있습니다. 부적절한 내용은 신고 시 숨김 처리될 수 있습니다.",
    },
  ] as const;
}
