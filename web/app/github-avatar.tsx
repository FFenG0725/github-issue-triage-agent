'use client';

import { useState, type ReactNode } from 'react';

export function GitHubAvatar({ url, size, fallback }: { url?: string; size: number; fallback: ReactNode }) {
  const [failedUrl, setFailedUrl] = useState<string>();
  return <span className="github-avatar" style={{ width: size, height: size }} aria-hidden="true">
    {url && failedUrl !== url
      ? <img src={url} alt="" width={size} height={size} referrerPolicy="no-referrer" onError={() => setFailedUrl(url)}/>
      : fallback}
  </span>;
}
