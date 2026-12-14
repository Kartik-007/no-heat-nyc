import { renderShareImage, SHARE_SIZE, SHARE_TITLE } from "@/lib/og/share-image";

export const alt = SHARE_TITLE;
export const size = SHARE_SIZE;
export const contentType = "image/png";

export default function Image() {
  return renderShareImage();
}
