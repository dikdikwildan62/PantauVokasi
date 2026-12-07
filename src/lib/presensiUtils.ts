import { parseLocalDate } from './pklMaster';
import type { AbsensiPKL } from '../types/pkl';

export const DEFAULT_RADIUS_TOLERANSI_METER = 100;
export const MAX_SELFIE_WIDTH_PX = 480;
export const DEFAULT_SELFIE_QUALITY = 0.7;
export const MAX_SELFIE_BYTES = 80 * 1024; // Strictly < 80 KB
export const MAX_DATA_URL_LENGTH = 120000;

export const JAM_MASUK_TARGET = '07:30';
export const JAM_PULANG_TARGET = '16:00';

const SAFE_IMAGE_DATA_URL_RE =
  /^data:image\/(webp|jpeg|png);base64,[A-Za-z0-9+/=]+$/;

const HARI_SHORT = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'] as const;
const HARI_FULL = [
  'Minggu',
  'Senin',
  'Selasa',
  'Rabu',
  'Kamis',
  'Jumat',
  'Sabtu',
] as const;
const BULAN_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'Mei',
  'Jun',
  'Jul',
  'Agt',
  'Sep',
  'Okt',
  'Nov',
  'Des',
] as const;

export function toLocalIsoDate(d: Date = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function getNowTimeParts(d: Date = new Date()): {
  hhmm: string;
  hhmmss: string;
} {
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return {
    hhmm: `${hh}:${mm}`,
    hhmmss: `${hh}:${mm}:${ss}`,
  };
}

export function isValidCoordinates(
  lat?: number | null,
  lng?: number | null
): boolean {
  if (lat === null || lat === undefined || lng === null || lng === undefined) {
    return false;
  }
  const nLat = Number(lat);
  const nLng = Number(lng);
  if (!Number.isFinite(nLat) || !Number.isFinite(nLng)) return false;
  if (nLat < -90 || nLat > 90 || nLng < -180 || nLng > 180) return false;
  if (nLat === 0 && nLng === 0) return false;
  return true;
}

/**
 * Computes great-circle distance in meters using the Haversine formula.
 */
export function calculateHaversineMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371000; // Earth mean radius in meters
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c);
}

/**
 * Returns a validated Google Maps link or null if coordinates are unsafe/unset.
 */
export function buildSafeGoogleMapsUrl(
  lat?: number | null,
  lng?: number | null
): string | null {
  if (!isValidCoordinates(lat, lng)) return null;
  const safeLat = Number(lat).toFixed(6);
  const safeLng = Number(lng).toFixed(6);
  return `https://www.google.com/maps?q=${encodeURIComponent(`${safeLat},${safeLng}`)}`;
}

/**
 * Strictly validates embedded selfie/proof image data URLs against XSS vectors.
 */
export function isSafeImageDataUrl(url?: string | null): url is string {
  if (typeof url !== 'string' || url.length === 0) return false;
  if (url.length > MAX_DATA_URL_LENGTH) return false;
  return SAFE_IMAGE_DATA_URL_RE.test(url);
}

export function estimateDataUrlBytes(dataUrl: string): number {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx === -1) return dataUrl.length;
  const b64 = dataUrl.slice(commaIdx + 1);
  const padding = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((b64.length * 3) / 4) - padding);
}

export interface SelfieWatermarkMeta {
  namaSiswa: string;
  namaPerusahaan: string;
  tanggal: string;
  jam: string;
  lat: number;
  lng: number;
  jarakMeter?: number | null;
  tipeLabel?: string;
}

function drawWatermarkOverlay(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  meta: SelfieWatermarkMeta
): void {
  const barHeight = Math.max(68, Math.round(height * 0.22));
  const yStart = height - barHeight;

  const grad = ctx.createLinearGradient(0, yStart - 16, 0, height);
  grad.addColorStop(0, 'rgba(15, 23, 42, 0.05)');
  grad.addColorStop(0.25, 'rgba(15, 23, 42, 0.82)');
  grad.addColorStop(1, 'rgba(2, 6, 23, 0.94)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, yStart - 16, width, barHeight + 16);

  const padX = 12;
  const fontPrimary = Math.max(11, Math.round(width * 0.029));
  const fontMono = Math.max(10, Math.round(width * 0.025));

  ctx.textBaseline = 'top';

  // Top badge line: Siswa & DU/DI
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `700 ${fontPrimary}px Inter, system-ui, sans-serif`;
  const line1 = `${meta.tipeLabel ? `[${meta.tipeLabel}] ` : ''}${meta.namaSiswa}`.slice(
    0,
    46
  );
  ctx.fillText(line1, padX, yStart + 6, width - padX * 2);

  // Company line
  ctx.fillStyle = '#CBD5E1';
  ctx.font = `600 ${fontMono}px Inter, system-ui, sans-serif`;
  ctx.fillText(meta.namaPerusahaan.slice(0, 52), padX, yStart + 6 + fontPrimary + 3, width - padX * 2);

  // Date/Time & GPS line
  const coordStr = isValidCoordinates(meta.lat, meta.lng)
    ? `${meta.lat.toFixed(6)}, ${meta.lng.toFixed(6)}`
    : 'GPS tidak tersedia';
  const distStr =
    typeof meta.jarakMeter === 'number' && Number.isFinite(meta.jarakMeter)
      ? ` (${meta.jarakMeter} m)`
      : '';

  ctx.fillStyle = '#34D399';
  ctx.font = `600 ${fontMono}px ui-monospace, SFMono-Regular, monospace`;
  ctx.fillText(
    `${meta.tanggal} ${meta.jam} WIB`,
    padX,
    yStart + 6 + fontPrimary + fontMono + 7,
    width - padX * 2
  );
  ctx.fillText(
    `GPS: ${coordStr}${distStr}`,
    padX,
    yStart + 6 + fontPrimary + fontMono * 2 + 10,
    width - padX * 2
  );
}

function encodeCanvasUnderBudget(
  sourceCanvas: HTMLCanvasElement,
  targetMaxBytes: number = MAX_SELFIE_BYTES
): { dataUrl: string; byteSize: number; format: 'webp' | 'jpeg' } {
  const mimeCandidates: Array<{ mime: 'image/webp' | 'image/jpeg'; format: 'webp' | 'jpeg' }> = [
    { mime: 'image/webp', format: 'webp' },
    { mime: 'image/jpeg', format: 'jpeg' },
  ];

  const qualitySteps = [DEFAULT_SELFIE_QUALITY, 0.62, 0.54, 0.46];

  for (const { mime, format } of mimeCandidates) {
    for (const q of qualitySteps) {
      const url = sourceCanvas.toDataURL(mime, q);
      // Some browsers fallback to image/png if image/webp encoding is unsupported
      if (mime === 'image/webp' && !url.startsWith('data:image/webp')) {
        break;
      }
      const bytes = estimateDataUrlBytes(url);
      if (bytes <= targetMaxBytes && url.length <= MAX_DATA_URL_LENGTH) {
        return { dataUrl: url, byteSize: bytes, format };
      }
    }
  }

  // Progressive downscale fallback if frame was unusually detailed
  const fallbackWidths = [380, 300, 220];
  const fallbackQualities = [0.58, 0.45, 0.35];
  for (const w of fallbackWidths) {
    const scaledCanvas = document.createElement('canvas');
    const targetW = Math.min(w, sourceCanvas.width);
    const scale = targetW / Math.max(1, sourceCanvas.width);
    scaledCanvas.width = Math.max(48, targetW);
    scaledCanvas.height = Math.max(48, Math.round(sourceCanvas.height * scale));
    const sCtx = scaledCanvas.getContext('2d');
    if (!sCtx) continue;
    sCtx.drawImage(sourceCanvas, 0, 0, scaledCanvas.width, scaledCanvas.height);

    for (const { mime, format } of mimeCandidates) {
      for (const q of fallbackQualities) {
        const url = scaledCanvas.toDataURL(mime, q);
        if (mime === 'image/webp' && !url.startsWith('data:image/webp')) {
          break;
        }
        const bytes = estimateDataUrlBytes(url);
        if (bytes <= targetMaxBytes && url.length <= MAX_DATA_URL_LENGTH) {
          return { dataUrl: url, byteSize: bytes, format };
        }
      }
    }
  }

  const tinyFallback = sourceCanvas.toDataURL('image/jpeg', 0.3);
  return {
    dataUrl: tinyFallback,
    byteSize: estimateDataUrlBytes(tinyFallback),
    format: 'jpeg',
  };
}

/**
 * Captures a live frame from the front-facing video element, stamps bottom watermark,
 * resizes to max 480px width, and compresses to WebP/JPEG strictly < 80 KB.
 */
export function captureWatermarkedSelfie(
  videoEl: HTMLVideoElement,
  meta: SelfieWatermarkMeta
): { dataUrl: string; byteSize: number; format: 'webp' | 'jpeg' } {
  const rawW = videoEl.videoWidth || 640;
  const rawH = videoEl.videoHeight || 480;
  const targetW = Math.min(MAX_SELFIE_WIDTH_PX, rawW);
  const targetH = Math.max(240, Math.round((rawH / rawW) * targetW));

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Kanvas perangkat tidak tersedia untuk memproses swafoto.');
  }

  // Mirror horizontally for natural front-camera selfie framing while keeping watermark readable
  ctx.save();
  ctx.translate(targetW, 0);
  ctx.scale(-1, 1);
  ctx.drawImage(videoEl, 0, 0, targetW, targetH);
  ctx.restore();

  drawWatermarkOverlay(ctx, targetW, targetH, meta);

  const encoded = encodeCanvasUnderBudget(canvas);
  if (!isSafeImageDataUrl(encoded.dataUrl)) {
    throw new Error('Gagal menghasilkan format gambar swafoto yang aman.');
  }
  return encoded;
}

/**
 * Compresses an uploaded proof letter/document image for Izin / Sakit / Tugas Luar ONLY
 * (never used for regular Hadir/Terlambat selfie check-in/out).
 */
export async function compressProofImageFile(
  file: File,
  meta: SelfieWatermarkMeta
): Promise<{ dataUrl: string; byteSize: number; format: 'webp' | 'jpeg' }> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Lampiran bukti harus berupa berkas gambar (.jpg, .png, atau .webp).');
  }
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Gagal membaca gambar bukti.'));
      el.src = objectUrl;
    });

    const rawW = img.naturalWidth || 480;
    const rawH = img.naturalHeight || 360;
    const targetW = Math.min(MAX_SELFIE_WIDTH_PX, rawW);
    const targetH = Math.max(200, Math.round((rawH / rawW) * targetW));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Kanvas perangkat tidak tersedia.');
    }
    ctx.drawImage(img, 0, 0, targetW, targetH);
    drawWatermarkOverlay(ctx, targetW, targetH, meta);
    const encoded = encodeCanvasUnderBudget(canvas);
    if (!isSafeImageDataUrl(encoded.dataUrl)) {
      throw new Error('Ukuran atau format gambar bukti tidak memenuhi batas aman.');
    }
    return encoded;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/**
 * Returns true if the YYYY-MM-DD date falls on Senin - Jumat (weekday).
 */
export function isWeekdayISO(isoDate: string): boolean {
  const parsed = parseLocalDate(isoDate);
  if (!parsed) return false;
  const day = parsed.getDay();
  return day >= 1 && day <= 5;
}

export function formatHariTanggalID(isoDate: string): string {
  const parsed = parseLocalDate(isoDate);
  if (!parsed) return isoDate;
  const hari = HARI_SHORT[parsed.getDay()];
  const tgl = String(parsed.getDate()).padStart(2, '0');
  const bln = BULAN_SHORT[parsed.getMonth()];
  return `${hari}, ${tgl} ${bln} ${parsed.getFullYear()}`;
}

export function formatHariFullID(isoDate: string): string {
  const parsed = parseLocalDate(isoDate);
  if (!parsed) return isoDate;
  return HARI_FULL[parsed.getDay()];
}

/**
 * Generates the 5 active workdays (Senin - Jumat) for the selected week offset
 * (0 = current week, -1 = last week, etc.), strictly excluding Saturday & Sunday.
 */
export function getWorkweekDates(
  weekOffset: number = 0,
  refDate: Date = new Date()
): Array<{
  tanggal: string;
  hariShort: string;
  hariFull: string;
  labelShort: string;
  isToday: boolean;
}> {
  const todayIso = toLocalIsoDate(refDate);
  const base = new Date(refDate.getFullYear(), refDate.getMonth(), refDate.getDate());
  const dayOfWeek = base.getDay(); // 0=Sun, 1=Mon...6=Sat
  const diffToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
  const monday = new Date(
    base.getFullYear(),
    base.getMonth(),
    base.getDate() + diffToMonday + weekOffset * 7
  );

  const days: Array<{
    tanggal: string;
    hariShort: string;
    hariFull: string;
    labelShort: string;
    isToday: boolean;
  }> = [];

  for (let i = 0; i < 5; i += 1) {
    const d = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i);
    const iso = toLocalIsoDate(d);
    const tgl = String(d.getDate()).padStart(2, '0');
    const bln = BULAN_SHORT[d.getMonth()];
    days.push({
      tanggal: iso,
      hariShort: HARI_SHORT[d.getDay()],
      hariFull: HARI_FULL[d.getDay()],
      labelShort: `${tgl} ${bln}`,
      isToday: iso === todayIso,
    });
  }

  return days;
}

export function isLateCheckIn(hhmm: string): boolean {
  const clean = (hhmm || '').trim();
  if (!/^\d{2}:\d{2}$/.test(clean)) return false;
  return clean > JAM_MASUK_TARGET;
}

export function getStatusKehadiranLabel(
  status: AbsensiPKL['statusKehadiran']
): string {
  switch (status) {
    case 'hadir':
      return 'Hadir';
    case 'terlambat':
      return 'Terlambat';
    case 'izin':
      return 'Izin';
    case 'sakit':
      return 'Sakit';
    case 'tugas_luar':
      return 'Tugas Luar';
    case 'alpha':
      return 'Alpa';
  }
}

export interface AttendanceReminderState {
  kind: 'masuk' | 'pulang' | 'belum_masuk' | 'selesai' | 'akhir_pekan';
  isUrgentWindow: boolean;
  title: string;
  message: string;
}

export function evaluateAttendanceReminder(
  todayRecord: AbsensiPKL | undefined,
  refDate: Date = new Date()
): AttendanceReminderState {
  const todayIso = toLocalIsoDate(refDate);
  if (!isWeekdayISO(todayIso)) {
    return {
      kind: 'akhir_pekan',
      isUrgentWindow: false,
      title: 'Hari Libur Akhir Pekan (Sabtu–Minggu)',
      message:
        'Jadwal absensi PKL reguler berlaku setiap hari kerja Senin–Jumat (Masuk 07:30 · Pulang 16:00).',
    };
  }

  const minutesNow = refDate.getHours() * 60 + refDate.getMinutes();

  if (!todayRecord) {
    if (minutesNow >= 7 * 60 && minutesNow <= 8 * 60) {
      return {
        kind: 'masuk',
        isUrgentWindow: true,
        title: `Waktunya Absen Masuk (${JAM_MASUK_TARGET} WIB)`,
        message:
          'Anda belum melakukan presensi pagi hari ini. Pastikan berada di lokasi DU/DI dan lakukan swafoto langsung.',
      };
    }
    if (minutesNow > 8 * 60 && minutesNow < 15 * 60 + 45) {
      return {
        kind: 'belum_masuk',
        isUrgentWindow: true,
        title: 'Presensi Masuk Hari Ini Belum Tercatat',
        message: `Jam masuk ${JAM_MASUK_TARGET} WIB telah terlewat. Segera lakukan Absen Masuk (status Terlambat) atau ajukan Izin/Sakit/Tugas Luar.`,
      };
    }
    return {
      kind: 'masuk',
      isUrgentWindow: false,
      title: `Jadwal Presensi Harian (${JAM_MASUK_TARGET} – ${JAM_PULANG_TARGET} WIB)`,
      message:
        'Lakukan Absen Masuk dengan validasi GPS DU/DI dan swafoto kamera depan langsung.',
    };
  }

  const isPresentType =
    todayRecord.statusKehadiran === 'hadir' ||
    todayRecord.statusKehadiran === 'terlambat';

  if (isPresentType && !todayRecord.jamPulang) {
    if (minutesNow >= 15 * 60 + 45 && minutesNow <= 18 * 60) {
      return {
        kind: 'pulang',
        isUrgentWindow: true,
        title: `Waktunya Absen Pulang (${JAM_PULANG_TARGET} WIB)`,
        message:
          'Anda sudah tercatat masuk hari ini namun belum melakukan Absen Pulang. Ambil swafoto pulang sebelum meninggalkan lokasi DU/DI.',
      };
    }
    return {
      kind: 'pulang',
      isUrgentWindow: false,
      title: `Presensi Masuk Tercatat (${todayRecord.jamMasuk} WIB)`,
      message: `Jangan lupa lakukan Absen Pulang saat jam kerja berakhir pukul ${JAM_PULANG_TARGET} WIB.`,
    };
  }

  return {
    kind: 'selesai',
    isUrgentWindow: false,
    title: 'Presensi Hari Kerja Lengkap',
    message: todayRecord.jamPulang
      ? `Masuk ${todayRecord.jamMasuk} WIB · Pulang ${todayRecord.jamPulang} WIB.`
      : `Status tercatat: ${getStatusKehadiranLabel(todayRecord.statusKehadiran)}.`,
  };
}
