import type { ReportReason } from "../lib/moderation-policy";
// Private moderator DTOs deliberately have no reporter/account/credential fields.
export type ModerationEntry = {
  id: string; createdAt: string; postId: string | null; title: string; body: string;
  username: string; roomName: string; reason: ReportReason | null; explanation: string | null;
  action: string | null; actorUsername: string | null; version: number;
};
export type ModerationReview = {
 structuredEvidence?:(import('../lib/structured-post-policy').StructuredMetadata & {revision:number;title:string;body:string;capturedAt:string;expiresAt:string})[];
  attachments?: import('../lib/video-policy').PublicAttachment[];
  images?: import("../lib/media-policy").PublicImage[];
  evidence?: {revision:number;source:"report_capture"|"legacy_current";title:string;narrative:string;interview:import("../lib/interview-policy").InterviewExperience;companyId:string|null;capturedAt:string;expiresAt:string}[];
  post: { structured?:(import('../lib/structured-post-policy').StructuredMetadata & {version:number})|null; interviewRevision?:number|null; interview?: import("../lib/interview-policy").InterviewExperience | null; isReply: boolean; rootPostId: string | null; id: string; title: string; body: string; username: string; roomName: string; hiddenAt: string | null; deletedAt: string | null; purgedAt: string | null; version: number };
  reports: { structuredRevision?:number|null;structuredEvidenceAvailable?:boolean;interviewRevision?:number|null;evidenceAvailable?:boolean;id: string; reason: ReportReason; explanation: string | null; status: string; createdAt: string }[];
  history: { id: string; action: string; version: number; createdAt: string; actorUsername: string | null }[];
};
