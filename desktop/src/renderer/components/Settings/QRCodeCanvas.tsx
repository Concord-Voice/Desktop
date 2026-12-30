import React, { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';

interface QRCodeCanvasProps {
  value: string;
  size?: number;
  ariaLabel?: string;
}

export const QRCodeCanvas: React.FC<QRCodeCanvasProps> = ({
  value,
  size = 180,
  ariaLabel = 'Authenticator setup QR code',
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [renderError, setRenderError] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !value) return;
    let cancelled = false;
    setRenderError(false);
    QRCode.toCanvas(
      canvas,
      value,
      {
        width: size,
        margin: 2,
        errorCorrectionLevel: 'M',
      },
      (err) => {
        if (!cancelled && err) {
          setRenderError(true);
        }
      }
    );
    return () => {
      cancelled = true;
    };
  }, [value, size]);

  if (renderError) {
    return (
      <div className="mfa-qr-fallback" role="alert">
        Unable to render QR code. Use the manual setup key below.
      </div>
    );
  }

  return (
    <canvas
      ref={canvasRef}
      width={size}
      height={size}
      className="mfa-qr-canvas"
      aria-label={ariaLabel}
      role="img"
    />
  );
};

export default QRCodeCanvas;
