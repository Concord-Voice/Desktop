import { useState, useRef, useCallback } from 'react';
import { useAuthenticatedMediaUrl } from '../ui/useAuthenticatedMediaUrl';

const formatImageLimit = (bytes: number): string => `${Math.round(bytes / (1024 * 1024))}MB`;

export interface UseImageUploadOptions {
  maxSize: number;
  allowedTypes: string[];
  onError: (message: string | undefined) => void;
  initialUrl?: string | null;
}

export interface UseImageUploadReturn {
  preview: string | null;
  imageUrl: string | null;
  removed: boolean;
  /** A new image was uploaded since the last reset, even if its URL is the same. */
  uploaded: boolean;
  pendingFile: File | null;
  showCrop: boolean;
  fileInputRef: React.RefObject<HTMLInputElement | null>;
  handleClick: () => void;
  handleKeyDown: (e: React.KeyboardEvent) => void;
  handleChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  handleCropConfirm: (url: string) => void;
  handleCropCancel: () => void;
  handleRemove: () => void;
  reset: (newInitialUrl?: string | null) => void;
}

export function useImageUpload({
  maxSize,
  allowedTypes,
  onError,
  initialUrl,
}: UseImageUploadOptions): UseImageUploadReturn {
  // Keep the display source separate from the raw wire value. Managed media
  // is fetched with the account session by useAuthenticatedMediaUrl.
  const [previewSource, setPreviewSource] = useState<string | null>(initialUrl ?? null);
  const preview = useAuthenticatedMediaUrl(previewSource) ?? null;
  const [imageUrl, setImageUrl] = useState<string | null>(initialUrl ?? null);
  const [removed, setRemoved] = useState(false);
  const [uploaded, setUploaded] = useState(false);
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [showCrop, setShowCrop] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const clearFileInput = useCallback(() => {
    if (fileInputRef.current) fileInputRef.current.value = '';
  }, []);

  const handleClick = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        handleClick();
      }
    },
    [handleClick]
  );

  const handleChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (!file) return;

      if (!allowedTypes.includes(file.type)) {
        onError('Only PNG, JPEG, GIF, and WebP images are allowed');
        clearFileInput();
        return;
      }

      if (file.size > maxSize) {
        onError(`Image must be smaller than ${formatImageLimit(maxSize)}`);
        clearFileInput();
        return;
      }

      onError(undefined);
      setPendingFile(file);
      setShowCrop(true);
    },
    [allowedTypes, maxSize, onError, clearFileInput]
  );

  const handleCropConfirm = useCallback(
    (url: string) => {
      setPreviewSource(url);
      setImageUrl(url);
      setRemoved(false);
      setUploaded(true);
      setPendingFile(null);
      setShowCrop(false);
      clearFileInput();
    },
    [clearFileInput]
  );

  const handleCropCancel = useCallback(() => {
    setPendingFile(null);
    setShowCrop(false);
    clearFileInput();
  }, [clearFileInput]);

  const handleRemove = useCallback(() => {
    setPreviewSource(null);
    setImageUrl(null);
    setRemoved(true);
    setUploaded(false);
    clearFileInput();
  }, [clearFileInput]);

  const reset = useCallback((newInitialUrl: string | null = null) => {
    setPreviewSource(newInitialUrl);
    setImageUrl(newInitialUrl);
    setRemoved(false);
    setUploaded(false);
    setPendingFile(null);
    setShowCrop(false);
  }, []);

  return {
    preview,
    imageUrl,
    removed,
    uploaded,
    pendingFile,
    showCrop,
    fileInputRef,
    handleClick,
    handleKeyDown,
    handleChange,
    handleCropConfirm,
    handleCropCancel,
    handleRemove,
    reset,
  };
}
