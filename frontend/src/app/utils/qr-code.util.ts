import * as QRCode from 'qrcode';

export function generateRealQrDataUrl(payload: string, size = 240): string {
  if (typeof document === 'undefined') return '';

  try {
    const qr = QRCode.create(payload, { errorCorrectionLevel: 'M' });
    const count = qr.modules.size;
    const data = qr.modules.data;

    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) return '';

    const quiet = 4;
    const totalModules = count + quiet * 2;
    const moduleSize = size / totalModules;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, size, size);

    ctx.fillStyle = '#18181b';
    for (let r = 0; r < count; r++) {
      for (let c = 0; c < count; c++) {
        if (data[r * count + c]) {
          const x = Math.floor((c + quiet) * moduleSize);
          const y = Math.floor((r + quiet) * moduleSize);
          const w = Math.ceil(moduleSize);
          const h = Math.ceil(moduleSize);
          ctx.fillRect(x, y, w, h);
        }
      }
    }

    return canvas.toDataURL('image/png');
  } catch (err) {
    console.error('Failed to generate QR code:', err);
    return '';
  }
}