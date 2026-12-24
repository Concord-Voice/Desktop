import type { ImgHTMLAttributes, ReactNode } from 'react';
import { useAuthenticatedMediaUrl } from '../../hooks/ui/useAuthenticatedMediaUrl';

type AuthenticatedMediaImageProps = Readonly<
  Omit<ImgHTMLAttributes<HTMLImageElement>, 'src' | 'alt'> & {
    source?: string | null;
    /** Required: pass "" for a decorative image. */
    alt: string;
    /** Rendered while the authenticated image URL is still loading. */
    fallback?: ReactNode;
  }
>;

export function AuthenticatedMediaImage({
  source,
  alt,
  fallback,
  ...props
}: AuthenticatedMediaImageProps) {
  const url = useAuthenticatedMediaUrl(source);
  if (!url && fallback !== undefined) return <>{fallback}</>;
  return <img {...props} alt={alt} src={url} />;
}
