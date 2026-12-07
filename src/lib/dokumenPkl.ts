import QRCode from 'qrcode';
import * as XLSX from 'xlsx';
import type {
  KopSuratSettings,
  MasterSiswaComputed,
  PklSettings,
  SertifikatPkl,
} from '../types/pkl';
import { DEFAULT_KOP_SURAT } from './pklMaster';
import { estimateDataUrlBytes, isSafeImageDataUrl } from './presensiUtils';
import { sanitizeSpreadsheetExportCell } from './security';

export type JenisSuratAdmin =
  | 'permohonan_izin'
  | 'pengantar_penyerahan'
  | 'surat_tugas_guru';

export interface SuratStudentRow {
  nisNisn: string;
  namaSiswa: string;
  kelas: string;
  programKeahlian: string;
  namaPerusahaan?: string;
}

export interface SuratAdminParams {
  jenis: JenisSuratAdmin;
  nomorSurat: string;
  tanggalSurat: string;
  periodeLabel: string;
  kopSurat?: KopSuratSettings;
  namaPerusahaan?: string;
  alamatPerusahaan?: string;
  namaPimpinanDudi?: string;
  guruNama?: string;
  guruNip?: string;
  guruJabatan?: string;
  siswaList: SuratStudentRow[];
  catatanTambahan?: string;
}

function escapeHtml(raw: string): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatTanggalIndonesia(isoOrText: string): string {
  const clean = (isoOrText || '').trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(clean);
  if (!match) return clean || '-';
  const months = [
    'Januari',
    'Februari',
    'Maret',
    'April',
    'Mei',
    'Juni',
    'Juli',
    'Agustus',
    'September',
    'Oktober',
    'November',
    'Desember',
  ];
  const monthIdx = Math.max(0, Math.min(11, Number(match[2]) - 1));
  return `${Number(match[3])} ${months[monthIdx]} ${match[1]}`;
}

/**
 * Compresses an uploaded Logo Sekolah, TTD Digital, or Kunjungan Foto Bukti
 * into a safe PNG/WebP/JPEG data URL strictly under maxBytes (< 95 KB for Firestore).
 */
export async function compressImageAssetToDataUrl(
  file: File,
  options?: { maxWidth?: number; maxBytes?: number; preserveAlpha?: boolean }
): Promise<{ dataUrl: string; byteSize: number }> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Berkas harus berupa gambar (.png, .jpg, atau .webp).');
  }
  const maxWidth = options?.maxWidth ?? 520;
  const maxBytes = Math.min(options?.maxBytes ?? 84 * 1024, 84 * 1024);
  const preserveAlpha = options?.preserveAlpha ?? false;

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Gagal membaca berkas gambar.'));
      el.src = objectUrl;
    });

    const rawW = img.naturalWidth || maxWidth;
    const rawH = img.naturalHeight || Math.round(maxWidth * 0.75);
    const scaleFactors = [1, 0.72, 0.5, 0.35];

    for (const factor of scaleFactors) {
      const targetW = Math.max(48, Math.round(Math.min(maxWidth, rawW) * factor));
      const targetH = Math.max(32, Math.round((rawH / rawW) * targetW));

      const canvas = document.createElement('canvas');
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Kanvas browser tidak tersedia.');

      if (!preserveAlpha) {
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, targetW, targetH);
      }
      ctx.drawImage(img, 0, 0, targetW, targetH);

      const candidates: Array<{ mime: string; q?: number }> = preserveAlpha
        ? [
            { mime: 'image/webp', q: 0.82 },
            { mime: 'image/webp', q: 0.68 },
            { mime: 'image/webp', q: 0.52 },
            { mime: 'image/png' },
            { mime: 'image/jpeg', q: 0.7 },
          ]
        : [
            { mime: 'image/webp', q: 0.75 },
            { mime: 'image/jpeg', q: 0.72 },
            { mime: 'image/jpeg', q: 0.56 },
            { mime: 'image/jpeg', q: 0.42 },
          ];

      for (const c of candidates) {
        const url = canvas.toDataURL(c.mime, c.q);
        const bytes = estimateDataUrlBytes(url);
        if (isSafeImageDataUrl(url) && url.length <= 115000 && bytes <= maxBytes) {
          return { dataUrl: url, byteSize: bytes };
        }
      }
    }

    throw new Error('Ukuran gambar terlalu besar setelah dikompresi (maksimal 85 KB).');
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export async function generateQrSvgString(text: string, width: number = 112): Promise<string> {
  return QRCode.toString(text, {
    type: 'svg',
    width,
    margin: 1,
    color: {
      dark: '#0f172a',
      light: '#ffffff',
    },
  });
}

export async function generateQrDataUrl(text: string, width: number = 140): Promise<string> {
  return QRCode.toDataURL(text, {
    width,
    margin: 1,
    color: {
      dark: '#0f172a',
      light: '#ffffff',
    },
  });
}

export function buildKopSuratHeaderHtml(kop?: KopSuratSettings): string {
  const k = { ...DEFAULT_KOP_SURAT, ...(kop || {}) };
  const logoProvinsiImg = isSafeImageDataUrl(k.logoProvinsiDataUrl)
    ? `<img src="${k.logoProvinsiDataUrl}" alt="Logo Resmi Provinsi" style="width:70px;height:70px;object-fit:contain;" />`
    : `<div style="width:68px;height:68px;"></div>`;
  const logoSekolahImg = isSafeImageDataUrl(k.logoDataUrl)
    ? `<img src="${k.logoDataUrl}" alt="Logo Sekolah" style="width:70px;height:70px;object-fit:contain;" />`
    : `<div style="width:64px;height:64px;border:2px solid #1e293b;border-radius:10px;display:inline-flex;align-items:center;justify-content:center;font-weight:700;font-size:18px;color:#0f172a;">SMK</div>`;

  return `
    <table style="width:100%;border-collapse:collapse;border-bottom:3px double #0f172a;margin-bottom:18px;">
      <tr>
        <td style="width:76px;text-align:left;vertical-align:middle;padding-bottom:12px;">${logoProvinsiImg}</td>
        <td style="text-align:center;vertical-align:middle;padding:0 12px 12px 12px;">
          <div style="font-size:11px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:#334155;">
            ${escapeHtml(k.subJudul)}
          </div>
          <div style="font-size:18px;font-weight:800;letter-spacing:0.02em;color:#0f172a;margin:2px 0;">
            ${escapeHtml(k.namaSekolah)}
          </div>
          <div style="font-size:11px;color:#334155;">${escapeHtml(k.alamatSekolah)}</div>
          <div style="font-size:10.5px;color:#475569;">${escapeHtml(k.kontakSekolah)}</div>
        </td>
        <td style="width:76px;text-align:right;vertical-align:middle;padding-bottom:12px;">${logoSekolahImg}</td>
      </tr>
    </table>
  `;
}

export function buildSuratBodyHtml(params: SuratAdminParams): string {
  const kop = { ...DEFAULT_KOP_SURAT, ...(params.kopSurat || {}) };
  const tglIndo = formatTanggalIndonesia(params.tanggalSurat);
  const ttdImg = isSafeImageDataUrl(kop.ttdDataUrl)
    ? `<img src="${kop.ttdDataUrl}" alt="Tanda Tangan Digital &amp; Stempel" style="position:absolute;left:-88px;top:10px;width:256px;height:136px;object-fit:contain;z-index:10;pointer-events:none;mix-blend-mode:multiply;" />`
    : '';

  const studentRowsHtml =
    params.siswaList.length > 0
      ? params.siswaList
          .map(
            (s, i) => `
          <tr>
            <td style="border:1px solid #334155;padding:6px 8px;text-align:center;">${i + 1}</td>
            <td style="border:1px solid #334155;padding:6px 8px;">${escapeHtml(s.nisNisn)}</td>
            <td style="border:1px solid #334155;padding:6px 8px;font-weight:600;">${escapeHtml(s.namaSiswa)}</td>
            <td style="border:1px solid #334155;padding:6px 8px;">${escapeHtml(s.kelas)}</td>
            <td style="border:1px solid #334155;padding:6px 8px;">${escapeHtml(s.programKeahlian)}</td>
            ${
              params.jenis === 'surat_tugas_guru'
                ? `<td style="border:1px solid #334155;padding:6px 8px;">${escapeHtml(s.namaPerusahaan || '-')}</td>`
                : ''
            }
          </tr>
        `
          )
          .join('')
      : `<tr><td colspan="${params.jenis === 'surat_tugas_guru' ? 6 : 5}" style="border:1px solid #334155;padding:10px;text-align:center;color:#64748b;">Daftar siswa belum dipilih.</td></tr>`;

  let perihal = 'Permohonan Izin Praktik Kerja Lapangan (PKL)';
  let recipientBlock = `
    <p style="margin:0 0 12px 0;">
      Yth. Pimpinan / HRD <strong>${escapeHtml(params.namaPerusahaan || 'Mitra Industri/DU/DI')}</strong><br/>
      ${escapeHtml(params.alamatPerusahaan || 'Di Tempat')}
    </p>
  `;
  let introHtml = '';
  let closingHtml = '';
  let signerName = kop.kepalaSekolah;
  let signerNip = kop.nipKepalaSekolah;
  let signerTitle = `Kepala ${kop.namaSekolah}`;

  if (params.jenis === 'permohonan_izin') {
    perihal = 'Permohonan Izin Penempatan Praktik Kerja Lapangan (PKL)';
    introHtml = `
      <p style="text-align:justify;line-height:1.6;">
        Dengan hormat, dalam rangka pelaksanaan program link and match pendidikan kejuruan serta pemenuhan kurikulum
        Praktik Kerja Lapangan (PKL) siswa ${escapeHtml(kop.namaSekolah)}, kami mengajukan permohonan izin agar siswa/i kami
        dapat melaksanakan PKL di perusahaan/instansi yang Bapak/Ibu pimpin pada periode
        <strong>${escapeHtml(params.periodeLabel)}</strong>.
      </p>
      <p style="margin:8px 0;">Adapun data peserta yang kami ajukan adalah sebagai berikut:</p>
    `;
    closingHtml = `
      <p style="text-align:justify;line-height:1.6;margin-top:12px;">
        Besar harapan kami Bapak/Ibu berkenan menerima permohonan ini. Atas perhatian dan kerja sama yang baik, kami ucapkan terima kasih.
      </p>
    `;
  } else if (params.jenis === 'pengantar_penyerahan') {
    perihal = 'Surat Pengantar & Penyerahan Siswa PKL';
    introHtml = `
      <p style="text-align:justify;line-height:1.6;">
        Dengan hormat, menindaklanjuti persetujuan penempatan Praktik Kerja Lapangan (PKL) periode
        <strong>${escapeHtml(params.periodeLabel)}</strong>, bersama surat ini kami menyerahkan siswa-siswi
        ${escapeHtml(kop.namaSekolah)} untuk mengikuti kegiatan PKL dan bimbingan teknis di
        <strong>${escapeHtml(params.namaPerusahaan || 'Mitra Industri')}</strong>${
      params.namaPimpinanDudi ? ` di bawah arahan ${escapeHtml(params.namaPimpinanDudi)}` : ''
    }.
      </p>
      <p style="margin:8px 0;">Daftar siswa yang diserahkan terlampir di bawah ini:</p>
    `;
    closingHtml = `
      <p style="text-align:justify;line-height:1.6;margin-top:12px;">
        Selama pelaksanaan PKL, siswa wajib mematuhi seluruh tata tertib keselamatan kerja (K3) dan peraturan perusahaan.
        Pembimbing sekolah yang ditugaskan adalah <strong>${escapeHtml(params.guruNama || kop.ketuaPokjaPkl)}</strong>.
      </p>
    `;
  } else {
    perihal = 'Surat Tugas Monitoring & Supervisi Guru Pembimbing PKL';
    recipientBlock = '';
    signerName = kop.kepalaSekolah;
    signerNip = kop.nipKepalaSekolah;
    introHtml = `
      <div style="text-align:center;margin:10px 0 14px 0;">
        <div style="font-size:15px;font-weight:800;text-decoration:underline;letter-spacing:0.04em;">SURAT TUGAS</div>
        <div style="font-size:12px;margin-top:2px;">Nomor: ${escapeHtml(params.nomorSurat)}</div>
      </div>
      <p style="text-align:justify;line-height:1.6;">
        Kepala ${escapeHtml(kop.namaSekolah)} menugaskan kepada Guru Pembimbing PKL berikut ini:
      </p>
      <table style="width:100%;border-collapse:collapse;margin:8px 0 12px 0;font-size:12px;">
        <tr><td style="width:170px;padding:3px 0;">Nama Lengkap</td><td>: <strong>${escapeHtml(params.guruNama || '-')}</strong></td></tr>
        <tr><td style="padding:3px 0;">NIP / NUPTK</td><td>: ${escapeHtml(params.guruNip || '-')}</td></tr>
        <tr><td style="padding:3px 0;">Jabatan Tugas</td><td>: ${escapeHtml(params.guruJabatan || 'Guru Pembimbing PKL')}</td></tr>
        <tr><td style="padding:3px 0;">Periode Supervisi</td><td>: ${escapeHtml(params.periodeLabel)}</td></tr>
      </table>
      <p style="margin:6px 0;">Untuk melaksanakan monitoring, pembimbingan lapangan, dan penyusunan berita acara supervisi bagi daftar siswa & lokasi DU/DI berikut:</p>
    `;
    closingHtml = `
      <p style="text-align:justify;line-height:1.6;margin-top:12px;">
        Setelah melaksanakan tugas monitoring, guru wajib mengunggah bukti foto kunjungan dan berita acara melalui sistem PantauVokasi.
      </p>
    `;
  }

  return `
    <div style="font-family:'Times New Roman',Georgia,serif;color:#0f172a;font-size:12.5px;line-height:1.5;">
      ${buildKopSuratHeaderHtml(kop)}

      ${
        params.jenis === 'surat_tugas_guru'
          ? ''
          : `
        <table style="width:100%;margin-bottom:14px;font-size:12.5px;">
          <tr>
            <td style="width:76px;vertical-align:top;">Nomor</td>
            <td style="width:12px;vertical-align:top;">:</td>
            <td style="vertical-align:top;">${escapeHtml(params.nomorSurat)}</td>
            <td style="text-align:right;vertical-align:top;">${escapeHtml(kop.kotaTerbit)}, ${escapeHtml(tglIndo)}</td>
          </tr>
          <tr>
            <td style="vertical-align:top;">Lampiran</td>
            <td style="vertical-align:top;">:</td>
            <td colspan="2">1 (Satu) Berkas Daftar Peserta</td>
          </tr>
          <tr>
            <td style="vertical-align:top;">Perihal</td>
            <td style="vertical-align:top;">:</td>
            <td colspan="2"><strong>${escapeHtml(perihal)}</strong></td>
          </tr>
        </table>
        ${recipientBlock}
      `
      }

      ${introHtml}

      <table style="width:100%;border-collapse:collapse;font-size:11.5px;margin-top:8px;">
        <thead>
          <tr style="background:#f1f5f9;">
            <th style="border:1px solid #334155;padding:6px 8px;width:34px;">No</th>
            <th style="border:1px solid #334155;padding:6px 8px;">NIS / NISN</th>
            <th style="border:1px solid #334155;padding:6px 8px;">Nama Lengkap Siswa</th>
            <th style="border:1px solid #334155;padding:6px 8px;">Kelas</th>
            <th style="border:1px solid #334155;padding:6px 8px;">Kompetensi Keahlian</th>
            ${
              params.jenis === 'surat_tugas_guru'
                ? '<th style="border:1px solid #334155;padding:6px 8px;">Lokasi DU/DI</th>'
                : ''
            }
          </tr>
        </thead>
        <tbody>
          ${studentRowsHtml}
        </tbody>
      </table>

      ${
        params.catatanTambahan
          ? `<p style="margin-top:10px;font-size:11.5px;"><strong>Catatan Koordinator PKL:</strong> ${escapeHtml(params.catatanTambahan)}</p>`
          : ''
      }

      ${closingHtml}

      <div style="display:flex;justify-content:flex-end;margin-top:24px;">
        <div style="position:relative;width:260px;text-align:left;">
          <div style="position:relative;z-index:1;">
            <div>${escapeHtml(kop.kotaTerbit)}, ${escapeHtml(tglIndo)}</div>
            <div>${escapeHtml(signerTitle)},</div>
            <div style="height:58px;"></div>
            <div style="font-weight:700;text-decoration:underline;">${escapeHtml(signerName)}</div>
            <div style="font-size:11.5px;">NIP. ${escapeHtml(signerNip)}</div>
          </div>
          ${ttdImg}
        </div>
      </div>
    </div>
  `;
}

export function downloadSuratWord(params: SuratAdminParams): string {
  const bodyHtml = buildSuratBodyHtml(params);
  const fullHtml = `
    <html xmlns:o="urn:schemas-microsoft-com:office:office"
          xmlns:w="urn:schemas-microsoft-com:office:word"
          xmlns="http://www.w3.org/TR/REC-html40">
      <head>
        <meta charset="utf-8" />
        <title>${escapeHtml(params.nomorSurat)}</title>
        <style>
          @page { size: A4; margin: 20mm; }
          body { font-family: 'Times New Roman', serif; color: #0f172a; }
        </style>
      </head>
      <body>${bodyHtml}</body>
    </html>
  `;

  const blob = new Blob(['\ufeff', fullHtml], {
    type: 'application/msword;charset=utf-8',
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  const safeBase = params.jenis.replace(/[^a-z_]/gi, '');
  const filename = `Surat_${safeBase}_${params.tanggalSurat || 'PKL'}.doc`;
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return filename;
}

export function exportRekapNilaiRaporExcel(params: {
  siswaRows: MasterSiswaComputed[];
  settings: PklSettings;
  filenamePrefix?: string;
}): string {
  const headers = [
    'No',
    'NIS / NISN',
    'Nama Lengkap Siswa',
    'Kelas',
    'Program Keahlian',
    'Konsentrasi',
    'Perusahaan / DU/DI',
    'Guru Pembimbing',
    'Kehadiran (%)',
    `Nilai DU/DI (${params.settings.bobotDudi}%)`,
    `Nilai Sekolah (${params.settings.bobotSekolah}%)`,
    'Nilai Akhir PKL',
    'Predikat',
    `Kelulusan (KKM ${params.settings.nilaiKkm})`,
    'Status Sertifikat',
  ];

  const predikatLabel = (nilai: number) => {
    if (nilai >= 86) return 'Sangat Baik';
    if (nilai >= 75) return 'Baik';
    if (nilai >= 60) return 'Cukup';
    return 'Kurang';
  };

  const aoa: (string | number)[][] = [headers];
  params.siswaRows.forEach((r, idx) => {
    aoa.push([
      idx + 1,
      sanitizeSpreadsheetExportCell(r.nisNisn),
      sanitizeSpreadsheetExportCell(r.namaSiswa),
      sanitizeSpreadsheetExportCell(r.kelas),
      sanitizeSpreadsheetExportCell(r.programKeahlian),
      sanitizeSpreadsheetExportCell(r.konsentrasi),
      sanitizeSpreadsheetExportCell(r.namaPerusahaan || '-'),
      sanitizeSpreadsheetExportCell(r.guruPembimbing || '-'),
      r.persentaseKehadiran,
      r.nilaiDudi,
      r.nilaiSekolah,
      r.nilaiAkhir,
      predikatLabel(r.nilaiAkhir),
      r.statusKelulusan,
      r.statusSertifikat,
    ]);
  });

  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = [
    { wch: 5 },
    { wch: 16 },
    { wch: 26 },
    { wch: 14 },
    { wch: 28 },
    { wch: 24 },
    { wch: 28 },
    { wch: 24 },
    { wch: 14 },
    { wch: 16 },
    { wch: 18 },
    { wch: 15 },
    { wch: 14 },
    { wch: 18 },
    { wch: 20 },
  ];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Rekap_Nilai_Rapor_PKL');
  const today = new Date().toISOString().slice(0, 10);
  const filename = `${params.filenamePrefix || 'Rekap_Nilai_Rapor_PKL'}_${today}.xlsx`;
  XLSX.writeFile(wb, filename);
  return filename;
}

export function buildVerifyCertificateUrl(certId: string): string {
  if (typeof window === 'undefined') return `?verify=${encodeURIComponent(certId)}`;
  return `${window.location.origin}/?verify=${encodeURIComponent(certId)}`;
}

export function buildCertificateCardHtml(params: {
  cert: SertifikatPkl;
  kop?: KopSuratSettings;
  qrSvg: string;
}): string {
  const kop = { ...DEFAULT_KOP_SURAT, ...(params.kop || {}) };
  const c = params.cert;
  const tgl = formatTanggalIndonesia(c.tanggalTerbit);
  const logoHtml = isSafeImageDataUrl(kop.logoDataUrl)
    ? `<img src="${kop.logoDataUrl}" alt="Logo" style="height:64px;width:64px;object-fit:contain;" />`
    : `<div style="width:58px;height:58px;border:2px solid #047857;border-radius:12px;display:flex;align-items:center;justify-content:center;font-weight:800;font-size:16px;color:#065f46;">PV</div>`;
  const ttdHtml = isSafeImageDataUrl(kop.ttdDataUrl)
    ? `<img src="${kop.ttdDataUrl}" alt="TTD" style="height:54px;object-fit:contain;margin:2px auto;" />`
    : `<div style="height:48px;"></div>`;

  return `
    <div style="border:6px double #047857;padding:22px 28px;background:#ffffff;color:#0f172a;font-family:Georgia,serif;position:relative;page-break-after:always;">
      <div style="display:flex;align-items:center;justify-content:space-between;border-bottom:2px solid #0f172a;padding-bottom:10px;margin-bottom:14px;">
        <div style="display:flex;align-items:center;gap:12px;">
          ${logoHtml}
          <div>
            <div style="font-size:10px;font-weight:700;letter-spacing:0.08em;color:#047857;text-transform:uppercase;">${escapeHtml(kop.subJudul)}</div>
            <div style="font-size:16px;font-weight:800;color:#0f172a;">${escapeHtml(kop.namaSekolah)}</div>
            <div style="font-size:10px;color:#475569;">${escapeHtml(kop.alamatSekolah)}</div>
          </div>
        </div>
        <div style="text-align:right;font-family:monospace;font-size:10.5px;color:#334155;">
          <div>NOMOR SERTIFIKAT</div>
          <div style="font-weight:700;color:#0f172a;">${escapeHtml(c.certNumber)}</div>
        </div>
      </div>

      <div style="text-align:center;margin:10px 0 14px 0;">
        <div style="font-size:24px;font-weight:800;letter-spacing:0.12em;color:#064e3b;">SERTIFIKAT PRAKTIK KERJA LAPANGAN</div>
        <div style="font-size:12px;color:#475569;margin-top:4px;">Diberikan sebagai pengakuan resmi atas penyelesaian Program Praktik Kerja Lapangan (PKL) kepada:</div>
        <div style="font-size:22px;font-weight:800;color:#0f172a;margin:10px 0 4px 0;text-decoration:underline;">${escapeHtml(c.siswaName)}</div>
        <div style="font-size:12.5px;color:#334155;">
          Kelas <strong>${escapeHtml(c.kelas)}</strong> · Kompetensi Keahlian <strong>${escapeHtml(c.jurusan)}</strong>
        </div>
      </div>

      <p style="text-align:center;font-size:12.5px;max-width:680px;margin:0 auto 14px auto;line-height:1.55;">
        Telah melaksanakan Praktik Kerja Lapangan (PKL) secara penuh di <strong>${escapeHtml(c.perusahaanName)}</strong>
        pada periode <strong>${escapeHtml(c.periodeLabel)}</strong> dan dinyatakan <strong>LULUS</strong> dengan hasil evaluasi:
      </p>

      <div style="display:flex;justify-content:center;gap:24px;margin-bottom:14px;">
        <div style="border:1.5px solid #cbd5e1;border-radius:8px;padding:8px 20px;text-align:center;">
          <div style="font-size:10px;text-transform:uppercase;color:#64748b;">Nilai Akhir</div>
          <div style="font-size:20px;font-weight:800;color:#047857;font-family:monospace;">${c.nilaiAkhir}</div>
        </div>
        <div style="border:1.5px solid #cbd5e1;border-radius:8px;padding:8px 20px;text-align:center;">
          <div style="font-size:10px;text-transform:uppercase;color:#64748b;">Predikat</div>
          <div style="font-size:18px;font-weight:800;color:#0f172a;">${escapeHtml(c.predikat)}</div>
        </div>
      </div>

      <div style="display:flex;align-items:flex-end;justify-content:space-between;margin-top:12px;">
        <div style="display:flex;align-items:center;gap:10px;">
          <div style="width:94px;height:94px;border:1px solid #cbd5e1;padding:4px;background:#fff;">${params.qrSvg}</div>
          <div style="font-size:9.5px;color:#475569;max-width:170px;line-height:1.35;">
            <div style="font-weight:700;color:#0f172a;">QR Validasi Keaslian</div>
            <div>ID Ledger: ${escapeHtml(c.id)}</div>
            <div>Pindai untuk verifikasi keaslian sertifikat resmi PantauVokasi.</div>
          </div>
        </div>

        <div style="text-align:center;min-width:220px;font-size:12px;">
          <div>${escapeHtml(kop.kotaTerbit)}, ${escapeHtml(tgl)}</div>
          <div>${escapeHtml(c.penandatanganJabatan)}</div>
          ${ttdHtml}
          <div style="font-weight:700;text-decoration:underline;">${escapeHtml(c.penandatanganNama)}</div>
          <div style="font-size:10.5px;">NIP. ${escapeHtml(kop.nipKepalaSekolah)}</div>
        </div>
      </div>
    </div>
  `;
}
