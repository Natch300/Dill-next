import { toDataURL } from '../vendor/qrcode.js';
import { formatDate } from './components.js';

const width = 2480;
const height = 3508;
const center = width / 2;
const ink = '#101622';
const lime = '#d7fa52';
const white = '#ffffff';
const display = '"Barlow Condensed", "Arial Narrow", Arial, sans-serif';
const body = '"DM Sans", Arial, sans-serif';

function loadImage(source) {
  const image = new Image();
  image.src = source;
  return image.decode().then(() => image);
}

function roundBox(ctx, x, y, w, h, radius, fill, outline) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, radius);
  ctx.fillStyle = fill;
  ctx.fill();
  if (outline) {
    ctx.strokeStyle = outline;
    ctx.lineWidth = 4;
    ctx.stroke();
  }
}

function drawHeading(ctx, title) {
  const words = title.trim().split(/\s+/);
  const maxWidth = 1920;
  let size = 254;
  let lines = [title];
  ctx.font = `800 ${size}px ${display}`;
  if (ctx.measureText(title).width > maxWidth) {
    // Find an even two-line break instead of leaving one short word on its own line.
    let bestWidth = Infinity;
    for (let i = 1; i < words.length; i++) {
      const pair = [words.slice(0, i).join(' '), words.slice(i).join(' ')];
      const longest = Math.max(...pair.map(line => ctx.measureText(line).width));
      if (longest < bestWidth) {
        lines = pair;
        bestWidth = longest;
      }
    }
    const longest = Math.max(...lines.map(line => ctx.measureText(line).width));
    size = Math.min(size, Math.floor(size * maxWidth / longest));
  }
  ctx.font = `800 ${size}px ${display}`;
  const lineHeight = size * 0.96;
  lines.forEach((line, index) => {
    ctx.fillText(line, center, 775 + (index - (lines.length - 1) / 2) * lineHeight, maxWidth);
  });
}

function drawCourtGraphic(ctx) {
  roundBox(ctx, 236, 1260, 2008, 1640, 66, '#f5f7ef', '#d5ddc8');
  ctx.strokeStyle = '#c4ceb6';
  ctx.lineWidth = 6;
  ctx.strokeRect(320, 1344, 1840, 1472);
  ctx.beginPath();
  for (const y of [1760, 2400]) {
    ctx.moveTo(320, y);
    ctx.lineTo(2160, y);
  }
  ctx.moveTo(center, 1344);
  ctx.lineTo(center, 2816);
  ctx.stroke();
  ctx.beginPath();
  ctx.setLineDash([24, 14]);
  ctx.moveTo(320, 2080);
  ctx.lineTo(2160, 2080);
  ctx.stroke();
  ctx.setLineDash([]);

  roundBox(ctx, 540, 1380, 1400, 1400, 44, white, '#a8b59c');
  ctx.strokeStyle = '#697c57';
  ctx.lineWidth = 8;
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (const x of [584, 1896]) {
    const dx = x < center ? 1 : -1;
    for (const y of [1424, 2736]) {
      const dy = y < 2080 ? 1 : -1;
      ctx.moveTo(x, y + dy * 56);
      ctx.lineTo(x, y);
      ctx.lineTo(x + dx * 56, y);
    }
  }
  ctx.stroke();
}

export async function renderQrPrintSign({ url, title, instruction, modeLabel, expiresAt }) {
  const qrSource = await toDataURL(url, {
    errorCorrectionLevel: 'M', scale: 1, margin: 4, color: { dark: '#000000', light: white }
  });
  const [qr, logo] = await Promise.all([
    loadImage(qrSource),
    loadImage(new URL('../assets/dill-mark.svg', import.meta.url).href),
    document.fonts.load(`800 254px ${display}`).catch(() => []),
    document.fonts.load(`600 74px ${body}`).catch(() => []),
    document.fonts.load(`400 54px ${body}`).catch(() => [])
  ]);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('This device could not draw the print sign.');

  ctx.fillStyle = white;
  ctx.fillRect(0, 0, width, height);
  roundBox(ctx, 158, 158, 2164, 3192, 74, '#fcfcf8', '#d5ddc8');
  ctx.textBaseline = 'middle';
  ctx.drawImage(logo, 252, 250, 130, 130);
  ctx.fillStyle = ink;
  ctx.font = `800 110px ${display}`;
  ctx.fillText('DILL NEXT', 422, 318);

  if (modeLabel) {
    ctx.font = `600 50px ${body}`;
    const modeWidth = Math.min(Math.ceil(ctx.measureText(modeLabel).width), 760);
    const chipWidth = modeWidth + 116;
    const chipLeft = 2228 - chipWidth;
    roundBox(ctx, chipLeft, 269, chipWidth, 92, 46, '#f0f4e6', '#d5ddc8');
    ctx.fillStyle = ink;
    ctx.textAlign = 'center';
    ctx.fillText(modeLabel, chipLeft + chipWidth / 2, 316, modeWidth);
  }

  ctx.fillStyle = '#d5ddc8';
  ctx.fillRect(252, 443, 1976, 4);
  roundBox(ctx, center - 66, 564, 132, 16, 8, lime);
  ctx.textAlign = 'center';
  ctx.fillStyle = ink;
  drawHeading(ctx, title);
  ctx.font = `600 74px ${body}`;
  ctx.fillText(instruction, center, 1080, 1900);

  drawCourtGraphic(ctx);
  // The source is one pixel per QR module. Draw whole modules and keep its four-module white border.
  const qrSize = qr.naturalWidth * Math.floor(1200 / qr.naturalWidth);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(qr, Math.floor((width - qrSize) / 2), 2080 - Math.floor(qrSize / 2), qrSize, qrSize);

  if (expiresAt) {
    ctx.fillStyle = '#536074';
    ctx.font = `400 54px ${body}`;
    ctx.fillText(`QR valid until ${formatDate(expiresAt)} PHT`, center, 3116, 1900);
  }

  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => {
      if (blob) resolve(blob);
      else reject(new Error('This device could not save the PNG.'));
    }, 'image/png');
  });
}
