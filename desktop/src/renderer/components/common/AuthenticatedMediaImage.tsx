import type { ImgHTMLAttributes } from 'react';
import { useAuthenticatedMediaUrl } from '../../hooks/ui/useAuthenticatedMediaUrl';
import { useImageContrastBackdrop } from '../../hooks/ui/useImageContrastBackdrop';

type AuthenticatedMediaImageProps = Readonly<
  Omit<ImgHTMLAttributes<HTMLImageElement>, 'src' | 'alt'> & {
    source?: string | null;
    /** Required: pass "" for a decorative image. */
    alt: string;
    /** Automatically compute a WCAG-contrasting neutral backdrop for transparent images. */
    adaptiveBackdrop?: boolean;
  }
>;

export function AuthenticatedMediaImage({
  source,
  alt,
  adaptiveBackdrop = true,
  onLoad,
  style,
  ...props
}: AuthenticatedMediaImageProps) {
  const url = useAuthenticatedMediaUrl(source);
  const { backdrop, onImageLoad } = useImageContrastBackdrop(url, adaptiveBackdrop);
  const hasExplicitBg = style?.backgroundColor !== undefined;
  const mergedStyle =
    backdrop && !hasExplicitBg ? { ...style, backgroundColor: backdrop } : style;

  return (
    <img
      {...props}
      alt={alt}
      src={url}
      style={mergedStyle}
      onLoad={(event) => {
        onImageLoad(event.currentTarget);
        onLoad?.(event);
      }}
    />
  );
}
