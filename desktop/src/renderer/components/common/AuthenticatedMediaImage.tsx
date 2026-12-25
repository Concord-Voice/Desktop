import { useState, type ImgHTMLAttributes, type ReactNode } from 'react';
import { useAuthenticatedMediaUrl } from '../../hooks/ui/useAuthenticatedMediaUrl';

type AuthenticatedMediaImageProps = Readonly<
  Omit<ImgHTMLAttributes<HTMLImageElement>, 'src' | 'alt'> & {
    source?: string | null;
    /** Required: pass "" for a decorative image. */
    alt: string;
    /** Rendered while the authenticated image URL is still loading or fails to decode. */
    fallback?: ReactNode;
  }
>;

export function AuthenticatedMediaImage({
  source,
  alt,
  fallback,
  onError,
  ...props
}: AuthenticatedMediaImageProps) {
  const url = useAuthenticatedMediaUrl(source);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  if (fallback !== undefined && (!url || url === failedUrl)) return <>{fallback}</>;
  return (
    <img
      {...props}
      alt={alt}
      src={url}
      onError={(event) => {
        if (url) setFailedUrl(url);
        onError?.(event);
      }}
    />
  );
}
