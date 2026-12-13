import { publishFacebook } from "./platforms/facebook.js";
import { publishInstagram } from "./platforms/instagram.js";
import { publishLinkedIn } from "./platforms/linkedin.js";
import { publishTikTok } from "./platforms/tiktok.js";
import { publishYouTube, type YouTubeOptions } from "./platforms/youtube.js";
import type { PostContent, PublishResult, Target } from "./types.js";

export async function publish(target: Target, content: PostContent, yt: YouTubeOptions = {}): Promise<PublishResult> {
  switch (target) {
    case "instagram_reel":
      return publishInstagram("reel", content);
    case "instagram_story":
      return publishInstagram("story", content);
    case "instagram_image":
      return publishInstagram("image", content);
    case "facebook_reel":
      return publishFacebook("reel", content);
    case "facebook_story":
      return publishFacebook("story", content);
    case "facebook_photo":
      return publishFacebook("photo", content);
    case "youtube_short":
      return publishYouTube("short", content, yt);
    case "youtube_video":
      return publishYouTube("video", content, yt);
    case "tiktok_video":
      return publishTikTok(content);
    case "linkedin_video":
      return publishLinkedIn("video", content);
    case "linkedin_image":
      return publishLinkedIn("image", content);
  }
}
