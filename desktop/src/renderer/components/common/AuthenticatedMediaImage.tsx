import { useState, type ImgHTMLAttributes, type ReactNode } from 'react';
import { useAuthenticatedMediaUrl } from '../../hooks/ui/useAuthenticatedMediaUrl';
import { useImageContrastBackdrop } from '../../hooks/ui/useImageContrastBackdrop';

type AuthenticatedMediaImageProps = Readonly<
  Omit<ImgHTMLAttributes<HTMLImageElement>, 'src' | 'alt'> & {
    source?: string | null;
    /** Required: pass "" for a decorative image. */
    alt: string;
    /** Rendered while the authenticated image URL is still loading or fails to decode. */
    fallback?: ReactNode;
    /** Automatically compute a WCAG-contrasting neutral backdrop for transparent images. */
    adaptiveBackdrop?: boolean;
  }
>;

export function AuthenticatedMediaImage({
  source,
  alt,
  fallback,
  adaptiveBackdrop = true,
  onError,
  onLoad,
  style,
  ...props
}: AuthenticatedMediaImageProps) {
  const url = useAuthenticatedMediaUrl(source);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const { backdrop, onImageLoad } = useImageContrastBackdrop(url, adaptiveBackdrop);
  if (fallback !== undefined && (!url || url === failedUrl)) return <>{fallback}</>;
  return (
    <img
      {...props}
      alt={alt}
      src={url}
      style={backdrop ? { backgroundColor: backdrop, ...style } : style}
      onLoad={(event) => {
        onImageLoad(event.currentTarget);
        onLoad?.(event);
      }}
      onError={(event) => {
        if (url) setFailedUrl(url);
        onError?.(event);
      }}
    />
  );
}
