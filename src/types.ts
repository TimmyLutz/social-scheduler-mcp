export const TARGETS = [
  "instagram_reel",
  "instagram_story",
  "instagram_image",
  "facebook_reel",
  "facebook_story",
  "facebook_photo",
  "youtube_short",
  "youtube_video",
  "tiktok_video",
  "linkedin_video",
  "linkedin_image",
] as const;

export type Target = (typeof TARGETS)[number];

export const TARGET_DESCRIPTIONS: Record<Target, string> = {
  instagram_reel: "Instagram Reel (Video, 9:16, MP4/MOV)",
  instagram_story: "Instagram Story (Bild oder Video)",
  instagram_image: "Instagram Feed-Bild (JPEG)",
  facebook_reel: "Facebook-Seiten-Reel (Video 9:16, 3–90 s)",
  facebook_story: "Facebook-Seiten-Story (Bild oder Video bis 60 s)",
  facebook_photo: "Facebook-Seiten-Foto-Post",
  youtube_short: "YouTube Short (vertikales Video, ≤ 3 min)",
  youtube_video: "Normales YouTube-Video",
  tiktok_video: "TikTok-Video (ohne App-Audit nur privat/SELF_ONLY)",
  linkedin_video: "LinkedIn-Post mit Video (Profil oder Unternehmensseite)",
  linkedin_image: "LinkedIn-Post mit Bild",
};

export interface PostContent {
  /** Public http(s) URL of the media file, or "media://<filename>" for files in MEDIA_DIR. */
  mediaUrl: string;
  /** Explicit media kind; detected from the file extension when missing. */
  mediaType?: "image" | "video";
  caption?: string;
  /** YouTube title (falls back to first line of caption). */
  title?: string;
  tags?: string[];
  /** Instagram reel cover image URL. */
  coverUrl?: string;
  /** Instagram reels: also show in the main feed (default true). */
  shareToFeed?: boolean;
  /** YouTube privacy status (default public). */
  youtubePrivacy?: "public" | "unlisted" | "private";
  /** YouTube "made for kids" flag (default false). */
  madeForKids?: boolean;
  /** Mark content as AI-generated where the platform supports it. */
  aiGenerated?: boolean;
  /** TikTok privacy level (PUBLIC_TO_EVERYONE, MUTUAL_FOLLOW_FRIENDS, FOLLOWER_OF_CREATOR, SELF_ONLY). */
  tiktokPrivacy?: string;
  /** Disable comments where supported (TikTok). */
  disableComments?: boolean;
}

export type JobStatus = "scheduled" | "running" | "published" | "failed" | "cancelled";

export interface PublishResult {
  /** Platform id of the published item. */
  id?: string;
  url?: string;
  info?: string;
}

export interface Job {
  id: string;
  /** Jobs created together (one schedule call, several targets) share a group id. */
  groupId: string;
  target: Target;
  content: PostContent;
  /** ISO 8601 UTC time when the job should run. */
  runAt: string;
  status: JobStatus;
  attempts: number;
  createdAt: string;
  updatedAt: string;
  lastError?: string;
  result?: PublishResult;
  note?: string;
}
