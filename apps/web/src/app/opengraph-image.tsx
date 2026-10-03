import { renderShareCard, shareCardAlt, shareCardSize } from '@/lib/share-card';

export const alt = shareCardAlt;
export const size = shareCardSize;
export const contentType = 'image/png';
// Reads the wordmark file from disk.
export const runtime = 'nodejs';

export default function ShareImage() {
  return renderShareCard();
}
