import React, { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';

interface QRCodeCanvasProps {
  value: string;
  size?: number;
  ariaLabel?: string;
}

/** Draws `value` locally. The canvas stays mounted on failure, so a new value can recover. */
export const QRCodeCanvas: React.FC<QRCodeCanvasProps> = ({
  value,
  size = 180,
  ariaLabel = 'Authenticator setup QR code',
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [failedValue, setFailedValue] = useState<string | null>(null);
  const failed = failedValue === value;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !value) return;
    let cancelled = false;
    QRCode.toCanvas(canvas, value, { width: size, margin: 2, errorCorrectionLevel: 'M' }, (err) => {
      if (!cancelled) setFailedValue(err ? value : null);
    });
    return () => {
      cancelled = true;
    };
  }, [value, size]);

  return (
    <>
      {failed && (
        <div className="mfa-qr-fallback" role="alert">
          Unable to render QR code. Use the manual setup key below.
        </div>
      )}
      <canvas
        ref={canvasRef}
        width={size}
        height={size}
        className="mfa-qr-canvas"
        aria-label={ariaLabel}
        role="img"
        hidden={failed}
      />
    </>
  );
};

export default QRCodeCanvas;
