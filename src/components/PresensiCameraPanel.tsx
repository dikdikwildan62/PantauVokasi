import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  BellRing,
  Camera,
  CheckCircle2,
  Clock,
  FileText,
  Lock,
  MapPin,
  Navigation,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Upload,
  X,
} from 'lucide-react';
import {
  nowHHMM,
  recordAbsensiCheckIn,
  recordAbsensiCheckOut,
  todayLocalISO,
} from '../lib/pklService';
import {
  buildSafeGoogleMapsUrl,
  calculateHaversineMeters,
  captureWatermarkedSelfie,
  compressProofImageFile,
  DEFAULT_RADIUS_TOLERANSI_METER,
  evaluateAttendanceReminder,
  getNowTimeParts,
  getStatusKehadiranLabel,
  isLateCheckIn,
  isSafeImageDataUrl,
  isValidCoordinates,
  JAM_MASUK_TARGET,
  JAM_PULANG_TARGET,
} from '../lib/presensiUtils';
import type {
  AbsensiPKL,
  MasterSiswaPKL,
  MitraDudi,
  PenempatanPKL,
  UserRole,
} from '../types/pkl';

interface PresensiCameraPanelProps {
  actorUid: string;
  actorName: string;
  effectiveRole: UserRole;
  activePlacement: PenempatanPKL | null;
  todayRecord: AbsensiPKL | undefined;
  mitraDudi: MitraDudi[];
  masterSiswa: MasterSiswaPKL[];
}

type GpsState =
  | { status: 'loading' }
  | { status: 'ready'; lat: number; lng: number; accuracy: number; updatedAt: string }
  | { status: 'error'; message: string };

type CameraMode = 'masuk' | 'pulang' | null;

export function PresensiCameraPanel({
  actorUid,
  actorName,
  effectiveRole,
  activePlacement,
  todayRecord,
  mitraDudi,
  masterSiswa,
}: PresensiCameraPanelProps) {
  const today = todayLocalISO();
  const [nowClock, setNowClock] = useState<Date>(() => new Date());
  const [lokasiNote, setLokasiNote] = useState('Hadir di unit kerja mitra DU/DI');
  const [gpsState, setGpsState] = useState<GpsState>({ status: 'loading' });
  const [notifPerm, setNotifPerm] = useState<NotificationPermission>(() =>
    typeof Notification !== 'undefined' ? Notification.permission : 'denied'
  );
  const notifiedKeyRef = useRef<string>('');

  // Live Camera Modal state (NO <input type="file"> allowed for regular check-in/out)
  const [cameraMode, setCameraMode] = useState<CameraMode>(null);
  const [cameraError, setCameraError] = useState<string>('');
  const [cameraReady, setCameraReady] = useState(false);
  const [capturedPhoto, setCapturedPhoto] = useState<{
    dataUrl: string;
    byteSize: number;
    format: 'webp' | 'jpeg';
    jam: string;
  } | null>(null);
  const [submittingCamera, setSubmittingCamera] = useState(false);

  // Out-of-radius / Izin / Sakit / Tugas Luar Modal state
  const [absenceModalOpen, setAbsenceModalOpen] = useState(false);
  const [absenceType, setAbsenceType] = useState<'izin' | 'sakit' | 'tugas_luar'>('tugas_luar');
  const [absenceReason, setAbsenceReason] = useState('');
  const [absenceProof, setAbsenceProof] = useState<{
    dataUrl: string;
    byteSize: number;
    format: 'webp' | 'jpeg';
  } | null>(null);
  const [absenceError, setAbsenceError] = useState('');
  const [submittingAbsence, setSubmittingAbsence] = useState(false);

  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  // Update clock every 15 seconds for live WIB display & reminder evaluation
  useEffect(() => {
    const timer = window.setInterval(() => setNowClock(new Date()), 15000);
    return () => window.clearInterval(timer);
  }, []);

  // Match assigned Mitra DU/DI & Master Siswa record
  const assignedDudi = useMemo(() => {
    if (!activePlacement) return undefined;
    const byUid = mitraDudi.find(
      (d) => d.dudiUid && activePlacement.dudiUid && d.dudiUid === activePlacement.dudiUid
    );
    if (byUid) return byUid;
    const targetName = activePlacement.perusahaanName.trim().toLowerCase();
    return mitraDudi.find((d) => d.namaPerusahaan.trim().toLowerCase() === targetName);
  }, [activePlacement, mitraDudi]);

  const matchedMasterSiswa = useMemo(() => {
    if (!activePlacement) return undefined;
    const byUid = masterSiswa.find(
      (s) => s.siswaUid && activePlacement.siswaUid && s.siswaUid === activePlacement.siswaUid
    );
    if (byUid) return byUid;
    const targetName = activePlacement.siswaName.trim().toLowerCase();
    return masterSiswa.find((s) => s.namaSiswa.trim().toLowerCase() === targetName);
  }, [activePlacement, masterSiswa]);

  const dudiCoordsValid = isValidCoordinates(assignedDudi?.latitude, assignedDudi?.longitude);
  const radiusLimit =
    typeof assignedDudi?.radiusToleransiMeter === 'number' &&
    assignedDudi.radiusToleransiMeter >= 10
      ? assignedDudi.radiusToleransiMeter
      : DEFAULT_RADIUS_TOLERANSI_METER;

  const refreshGpsLocation = useCallback(() => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setGpsState({
        status: 'error',
        message: 'Perangkat/browser tidak mendukung geolokasi GPS.',
      });
      return;
    }
    setGpsState({ status: 'loading' });
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const { hhmmss } = getNowTimeParts();
        setGpsState({
          status: 'ready',
          lat: Number(pos.coords.latitude.toFixed(6)),
          lng: Number(pos.coords.longitude.toFixed(6)),
          accuracy: Math.round(pos.coords.accuracy),
          updatedAt: hhmmss,
        });
      },
      (err) => {
        const msg =
          err.code === err.PERMISSION_DENIED
            ? 'Izin lokasi GPS ditolak. Aktifkan izin lokasi di browser agar jarak ke DU/DI dapat divalidasi.'
            : 'Tidak dapat membaca sinyal GPS saat ini. Pastikan GPS aktif dan coba perbarui lokasi.';
        setGpsState({ status: 'error', message: msg });
      },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 }
    );
  }, []);

  useEffect(() => {
    refreshGpsLocation();
  }, [refreshGpsLocation]);

  // Compute geofencing distance & lock state
  const geofenceInfo = useMemo(() => {
    if (!dudiCoordsValid || !assignedDudi) {
      return {
        configured: false,
        distanceMeter: null as number | null,
        withinRadius: false,
      };
    }
    if (gpsState.status !== 'ready') {
      return {
        configured: true,
        distanceMeter: null as number | null,
        withinRadius: false,
      };
    }
    const distance = calculateHaversineMeters(
      gpsState.lat,
      gpsState.lng,
      Number(assignedDudi.latitude),
      Number(assignedDudi.longitude)
    );
    return {
      configured: true,
      distanceMeter: distance,
      withinRadius: distance <= radiusLimit,
    };
  }, [dudiCoordsValid, assignedDudi, gpsState, radiusLimit]);

  // Reminder evaluation & browser Notification API dispatch
  const reminder = useMemo(
    () => evaluateAttendanceReminder(todayRecord, nowClock),
    [todayRecord, nowClock]
  );

  useEffect(() => {
    if (
      typeof Notification === 'undefined' ||
      notifPerm !== 'granted' ||
      !reminder.isUrgentWindow ||
      (reminder.kind !== 'masuk' && reminder.kind !== 'pulang')
    ) {
      return;
    }
    const key = `${today}_${reminder.kind}`;
    if (notifiedKeyRef.current === key) return;
    notifiedKeyRef.current = key;
    try {
      new Notification(`PantauVokasi · ${reminder.title}`, {
        body: reminder.message,
      });
    } catch {
      // Ignore environments restricting Notification constructor
    }
  }, [notifPerm, reminder, today]);

  const handleRequestNotificationPermission = async () => {
    if (typeof Notification === 'undefined') return;
    try {
      const res = await Notification.requestPermission();
      setNotifPerm(res);
    } catch {
      // Ignore permission rejection
    }
  };

  // Live Camera Lifecycle & Cleanup
  const stopCameraStream = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraReady(false);
  }, []);

  const startFrontCamera = useCallback(async () => {
    stopCameraStream();
    setCameraError('');
    setCapturedPhoto(null);

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      !navigator.mediaDevices.getUserMedia
    ) {
      setCameraError(
        'Kamera langsung tidak tersedia pada perangkat atau browser ini. Gunakan HTTPS atau perangkat berkamera.'
      );
      return;
    }

    try {
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: 'user' },
            width: { ideal: 640 },
            height: { ideal: 480 },
          },
          audio: false,
        });
      } catch {
        // Fallback to default camera if facingMode constraint is unsupported on desktop
        stream = await navigator.mediaDevices.getUserMedia({
          video: true,
          audio: false,
        });
      }

      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => {});
        setCameraReady(true);
      }
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        setCameraError(
          'Izin kamera depan ditolak. Wajib mengaktifkan kamera langsung untuk mengambil swafoto presensi.'
        );
      } else {
        setCameraError(
          'Kamera depan gagal dibuka. Pastikan tidak sedang dipakai aplikasi lain lalu coba lagi.'
        );
      }
    }
  }, [stopCameraStream]);

  useEffect(() => {
    if (cameraMode) {
      void startFrontCamera();
    } else {
      stopCameraStream();
    }
    return () => {
      stopCameraStream();
    };
  }, [cameraMode, startFrontCamera, stopCameraStream]);

  const handleOpenCamera = (mode: 'masuk' | 'pulang') => {
    setFeedback(null);
    setCameraMode(mode);
  };

  const handleCaptureSelfie = () => {
    if (!videoRef.current || !cameraReady || !activePlacement) return;
    if (gpsState.status !== 'ready') {
      setCameraError('Titik GPS belum siap. Perbarui lokasi GPS terlebih dahulu.');
      return;
    }
    try {
      const { hhmm, hhmmss } = getNowTimeParts();
      const result = captureWatermarkedSelfie(videoRef.current, {
        namaSiswa: activePlacement.siswaName,
        namaPerusahaan: activePlacement.perusahaanName,
        tanggal: today,
        jam: hhmmss,
        lat: gpsState.lat,
        lng: gpsState.lng,
        jarakMeter: geofenceInfo.distanceMeter,
        tipeLabel: cameraMode === 'pulang' ? 'PULANG' : 'MASUK',
      });
      setCapturedPhoto({ ...result, jam: hhmm });
      stopCameraStream();
    } catch (err) {
      setCameraError(
        err instanceof Error ? err.message : 'Gagal menangkap swafoto.'
      );
    }
  };

  const handleSubmitSelfieAttendance = async () => {
    if (!activePlacement || !capturedPhoto || !cameraMode || submittingCamera) {
      return;
    }
    if (gpsState.status !== 'ready') {
      setCameraError('Koordinat GPS tidak valid.');
      return;
    }

    setSubmittingCamera(true);
    setCameraError('');
    try {
      if (cameraMode === 'masuk') {
        const statusKehadiran = isLateCheckIn(capturedPhoto.jam)
          ? 'terlambat'
          : 'hadir';
        await recordAbsensiCheckIn({
          placement: activePlacement,
          actorUid,
          actorName,
          actorRole: effectiveRole,
          tanggal: today,
          jamMasuk: capturedPhoto.jam,
          statusKehadiran,
          catatanLokasi: lokasiNote,
          fotoMasukUrl: capturedPhoto.dataUrl,
          masukLat: gpsState.lat,
          masukLng: gpsState.lng,
          masukJarakMeter: geofenceInfo.distanceMeter,
          masterSiswaRecord: matchedMasterSiswa,
        });
        setFeedback({
          type: 'success',
          text: `Absen Masuk tercatat pukul ${capturedPhoto.jam} WIB (${getStatusKehadiranLabel(
            statusKehadiran
          )}) · Jarak ${geofenceInfo.distanceMeter ?? '-'} m.`,
        });
      } else if (todayRecord) {
        await recordAbsensiCheckOut(todayRecord.id, capturedPhoto.jam, lokasiNote, {
          actorUid,
          fotoPulangUrl: capturedPhoto.dataUrl,
          pulangLat: gpsState.lat,
          pulangLng: gpsState.lng,
          pulangJarakMeter: geofenceInfo.distanceMeter,
        });
        setFeedback({
          type: 'success',
          text: `Absen Pulang tercatat pukul ${capturedPhoto.jam} WIB dengan swafoto & GPS terverifikasi.`,
        });
      }
      setCameraMode(null);
      setCapturedPhoto(null);
    } catch (err) {
      setCameraError(
        err instanceof Error ? err.message : 'Gagal menyimpan presensi ke server.'
      );
    } finally {
      setSubmittingCamera(false);
    }
  };

  const handleProofFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !activePlacement) return;
    setAbsenceError('');
    try {
      const { hhmmss } = getNowTimeParts();
      const compressed = await compressProofImageFile(file, {
        namaSiswa: activePlacement.siswaName,
        namaPerusahaan: activePlacement.perusahaanName,
        tanggal: today,
        jam: hhmmss,
        lat: gpsState.status === 'ready' ? gpsState.lat : 0,
        lng: gpsState.status === 'ready' ? gpsState.lng : 0,
        jarakMeter: geofenceInfo.distanceMeter,
        tipeLabel: absenceType.toUpperCase(),
      });
      setAbsenceProof(compressed);
    } catch (err) {
      setAbsenceError(
        err instanceof Error ? err.message : 'Gagal memproses gambar bukti.'
      );
    }
  };

  const handleSubmitAbsence = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activePlacement || todayRecord || submittingAbsence) return;
    if (absenceReason.trim().length < 5) {
      setAbsenceError('Mohon tuliskan alasan izin/sakit/tugas luar minimal 5 karakter.');
      return;
    }
    setSubmittingAbsence(true);
    setAbsenceError('');
    try {
      const jam = nowHHMM();
      await recordAbsensiCheckIn({
        placement: activePlacement,
        actorUid,
        actorName,
        actorRole: effectiveRole,
        tanggal: today,
        jamMasuk: jam,
        statusKehadiran: absenceType,
        catatanLokasi: `${getStatusKehadiranLabel(absenceType)} · ${absenceReason.trim().slice(0, 140)}`,
        buktiIzinUrl: absenceProof?.dataUrl || '',
        masukLat: gpsState.status === 'ready' ? gpsState.lat : null,
        masukLng: gpsState.status === 'ready' ? gpsState.lng : null,
        masukJarakMeter: geofenceInfo.distanceMeter,
        alasanKetidakhadiran: absenceReason.trim(),
        masterSiswaRecord: matchedMasterSiswa,
      });
      setFeedback({
        type: 'success',
        text: `Pengajuan ${getStatusKehadiranLabel(absenceType)} hari ini berhasil dikirim dan disinkronkan.`,
      });
      setAbsenceModalOpen(false);
      setAbsenceReason('');
      setAbsenceProof(null);
    } catch (err) {
      setAbsenceError(
        err instanceof Error ? err.message : 'Gagal mengirim pengajuan ketidakhadiran.'
      );
    } finally {
      setSubmittingAbsence(false);
    }
  };

  const canCheckInRegular =
    Boolean(activePlacement) &&
    !todayRecord &&
    geofenceInfo.configured &&
    geofenceInfo.withinRadius;

  const canCheckOutRegular =
    Boolean(activePlacement) &&
    Boolean(todayRecord) &&
    !todayRecord?.jamPulang &&
    (todayRecord?.statusKehadiran === 'hadir' ||
      todayRecord?.statusKehadiran === 'terlambat') &&
    geofenceInfo.configured &&
    geofenceInfo.withinRadius;

  const { hhmmss } = getNowTimeParts(nowClock);

  return (
    <div className="space-y-4">
      {/* Smart Check-In / Check-Out Reminder Banner */}
      <div
        className={`rounded-2xl border p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
          reminder.isUrgentWindow ? 'pv-warn-box' : 'pv-surface'
        }`}
      >
        <div className="flex items-start gap-3 min-w-0">
          <div className="w-10 h-10 rounded-xl pv-surface-subtle border flex items-center justify-center shrink-0">
            {reminder.isUrgentWindow ? (
              <BellRing className="w-5 h-5 text-[var(--pv-warn-accent)]" />
            ) : (
              <Bell className="w-5 h-5 pv-accent-text" />
            )}
          </div>
          <div className="min-w-0">
            <div className="font-display text-sm font-bold pv-heading">
              {reminder.title}
            </div>
            <p className="text-xs pv-text-secondary mt-0.5 leading-relaxed break-words">
              {reminder.message}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {typeof Notification !== 'undefined' && notifPerm === 'default' && (
            <button
              type="button"
              onClick={() => void handleRequestNotificationPermission()}
              className="min-h-[40px] px-3.5 py-2 rounded-xl pv-btn-ghost text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <Bell className="w-3.5 h-3.5 pv-accent-text" />
              <span>Aktifkan Pengingat</span>
            </button>
          )}
          {typeof Notification !== 'undefined' && notifPerm === 'granted' && (
            <span className="text-[11px] font-semibold pv-accent-text whitespace-nowrap">
              Notifikasi Perangkat Aktif
            </span>
          )}
        </div>
      </div>

      {/* Main Presensi Geofence & Camera Card */}
      <div className="pv-surface border rounded-2xl p-4 sm:p-6 space-y-5 min-w-0">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="text-xs font-semibold pv-accent-text">
              Presensi GPS &amp; Swafoto Langsung · {today}
            </div>
            <h2 className="mt-1 font-display text-lg sm:text-xl font-bold pv-heading">
              Absensi Masuk ({JAM_MASUK_TARGET}) &amp; Pulang ({JAM_PULANG_TARGET})
            </h2>
            <p className="mt-1 text-xs pv-text-muted break-words">
              {activePlacement
                ? `${activePlacement.perusahaanName} · Pembimbing: ${activePlacement.guruName}`
                : 'Menunggu penempatan PKL oleh Admin Sekolah'}
            </p>
          </div>
          <div className="text-right font-mono tabular-nums shrink-0">
            <div className="text-lg font-bold pv-heading">{hhmmss}</div>
            <div className="text-[11px] pv-text-muted">WIB · Sen–Jum</div>
          </div>
        </div>

        {/* Today's Check-in & Check-out Cards */}
        <div className="grid grid-cols-2 gap-3">
          <div className="p-3.5 rounded-xl pv-surface-subtle border">
            <div className="text-[11px] pv-text-muted">Jam Masuk</div>
            <div className="mt-1 font-mono text-xl font-bold pv-heading tabular-nums">
              {todayRecord?.jamMasuk || '--:--'}
            </div>
            {todayRecord && (
              <div className="mt-1 text-[11px] font-semibold pv-accent-text">
                {getStatusKehadiranLabel(todayRecord.statusKehadiran)}
              </div>
            )}
          </div>
          <div className="p-3.5 rounded-xl pv-surface-subtle border">
            <div className="text-[11px] pv-text-muted">Jam Pulang</div>
            <div className="mt-1 font-mono text-xl font-bold pv-heading tabular-nums">
              {todayRecord?.jamPulang || '--:--'}
            </div>
            {todayRecord?.verifikasiDudi && (
              <div className="mt-1 text-[11px] pv-text-muted capitalize">
                DU/DI: {todayRecord.verifikasiDudi}
              </div>
            )}
          </div>
        </div>

        {/* GPS Geofencing Status Box */}
        <div
          className={`rounded-xl border p-3.5 sm:p-4 space-y-2.5 ${
            !geofenceInfo.configured || gpsState.status !== 'ready'
              ? 'pv-surface-subtle'
              : geofenceInfo.withinRadius
                ? 'pv-accent-soft'
                : 'pv-warn-box'
          }`}
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-start gap-2.5 min-w-0">
              {gpsState.status === 'ready' && geofenceInfo.configured ? (
                geofenceInfo.withinRadius ? (
                  <CheckCircle2 className="w-5 h-5 pv-accent-text shrink-0 mt-0.5" />
                ) : (
                  <ShieldAlert className="w-5 h-5 text-[var(--pv-warn-accent)] shrink-0 mt-0.5" />
                )
              ) : (
                <MapPin className="w-5 h-5 pv-accent-text shrink-0 mt-0.5" />
              )}

              <div className="min-w-0">
                <div className="text-xs sm:text-sm font-bold pv-heading">
                  {!geofenceInfo.configured
                    ? 'Koordinat GPS DU/DI Belum Diatur Admin'
                    : gpsState.status === 'loading'
                      ? 'Mendeteksi Titik Koordinat GPS Anda...'
                      : gpsState.status === 'error'
                        ? 'Sinyal GPS Tidak Tersedia'
                        : geofenceInfo.withinRadius
                          ? `Di Lokasi DU/DI — Jarak: ${geofenceInfo.distanceMeter} meter`
                          : `Di Luar Area DU/DI — Jarak: ${geofenceInfo.distanceMeter} meter`}
                </div>

                <div className="mt-0.5 text-[11px] pv-text-secondary font-mono tabular-nums break-words">
                  {gpsState.status === 'ready' && (
                    <>
                      Posisi Anda: {gpsState.lat.toFixed(6)}, {gpsState.lng.toFixed(6)} (±
                      {gpsState.accuracy} m) · Radius izin: {radiusLimit} m
                    </>
                  )}
                  {gpsState.status === 'error' && (
                    <span className="font-sans">{gpsState.message}</span>
                  )}
                  {!geofenceInfo.configured && (
                    <span className="font-sans">
                      {' '}
                      Hubungi Admin Sekolah untuk mengisi Latitude &amp; Longitude DU/DI di menu Master DU/DI.
                    </span>
                  )}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {gpsState.status === 'ready' &&
                buildSafeGoogleMapsUrl(gpsState.lat, gpsState.lng) && (
                  <a
                    href={buildSafeGoogleMapsUrl(gpsState.lat, gpsState.lng) || '#'}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="min-h-[36px] px-3 py-1.5 rounded-lg pv-surface border text-[11px] font-semibold inline-flex items-center gap-1 pv-accent-text"
                  >
                    <Navigation className="w-3.5 h-3.5" />
                    <span>Peta Saya</span>
                  </a>
                )}
              <button
                type="button"
                onClick={refreshGpsLocation}
                className="min-h-[36px] px-3 py-1.5 rounded-lg pv-surface border text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${gpsState.status === 'loading' ? 'animate-spin' : ''}`}
                />
                <span>Perbarui GPS</span>
              </button>
            </div>
          </div>

          {geofenceInfo.configured &&
            gpsState.status === 'ready' &&
            !geofenceInfo.withinRadius && (
              <div className="pt-2 border-t border-black/10 dark:border-white/10 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                <span className="flex items-center gap-1.5 font-medium">
                  <Lock className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    Absen reguler dikunci karena jarak melebihi {radiusLimit} m. Gunakan pengajuan Tugas Luar/Izin jika sedang bertugas di luar kantor.
                  </span>
                </span>
                {!todayRecord && (
                  <button
                    type="button"
                    onClick={() => {
                      setAbsenceType('tugas_luar');
                      setAbsenceModalOpen(true);
                    }}
                    className="min-h-[38px] px-3.5 py-1.5 rounded-xl pv-btn-primary text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Ajukan Izin / Tugas Luar
                  </button>
                )}
              </div>
            )}
        </div>

        <div>
          <label className="block text-xs font-medium pv-text-secondary mb-1.5">
            Keterangan Lokasi / Unit Kerja Hari Ini
          </label>
          <input
            type="text"
            value={lokasiNote}
            onChange={(e) => setLokasiNote(e.target.value)}
            className="w-full min-h-[44px] px-3.5 py-2 text-sm rounded-xl border pv-input"
            placeholder="Contoh: Divisi IT Support / Workshop Engine Bay"
          />
        </div>

        {feedback && (
          <div
            className={`p-3.5 rounded-xl border text-xs font-medium flex items-center justify-between gap-2 ${
              feedback.type === 'success' ? 'pv-accent-soft' : 'pv-danger-box'
            }`}
          >
            <span>{feedback.text}</span>
            <button
              type="button"
              onClick={() => setFeedback(null)}
              aria-label="Tutup pesan"
              className="p-1 rounded-lg hover:opacity-75 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Primary Action Buttons */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <button
            type="button"
            disabled={!canCheckInRegular}
            onClick={() => handleOpenCamera('masuk')}
            className="min-h-[48px] px-4 py-3 rounded-xl pv-btn-primary text-xs sm:text-sm font-semibold flex items-center justify-center gap-2 disabled:opacity-45 cursor-pointer"
          >
            <Camera className="w-4 h-4 text-[var(--pv-accent-icon-on-primary)] shrink-0" />
            <span>
              {todayRecord ? 'Sudah Absen Masuk' : 'Absen Masuk (Swafoto)'}
            </span>
          </button>

          <button
            type="button"
            disabled={!canCheckOutRegular}
            onClick={() => handleOpenCamera('pulang')}
            className="min-h-[48px] px-4 py-3 rounded-xl pv-btn-accent text-xs sm:text-sm font-semibold flex items-center justify-center gap-2 disabled:opacity-45 cursor-pointer"
          >
            <Clock className="w-4 h-4 shrink-0" />
            <span>
              {todayRecord?.jamPulang ? 'Sudah Absen Pulang' : 'Absen Pulang (Swafoto)'}
            </span>
          </button>

          <button
            type="button"
            disabled={!activePlacement || Boolean(todayRecord)}
            onClick={() => setAbsenceModalOpen(true)}
            className="min-h-[48px] px-4 py-3 rounded-xl pv-btn-ghost text-xs sm:text-sm font-semibold flex items-center justify-center gap-2 disabled:opacity-45 cursor-pointer"
          >
            <FileText className="w-4 h-4 pv-accent-text shrink-0" />
            <span>Izin / Sakit / Tugas Luar</span>
          </button>
        </div>

        <p className="text-[11px] pv-text-muted leading-relaxed">
          Keamanan Presensi: Absen Masuk &amp; Pulang wajib menggunakan swafoto kamera depan secara langsung dengan watermark otomatis (Nama, DU/DI, Jam WIB, GPS) terkompresi &lt; 80 KB. Unggah foto galeri dinonaktifkan.
        </p>
      </div>

      {/* MODAL 1: LIVE FRONT-CAMERA SELFIE CAPTURE (NO FILE INPUT ALLOWED) */}
      {cameraMode && activePlacement && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="live-camera-title"
          className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5"
          onClick={() => setCameraMode(null)}
        >
          <div
            className="w-full max-w-lg pv-surface-elevated border rounded-2xl overflow-hidden flex flex-col max-h-[92dvh]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b pv-divider flex items-center justify-between gap-3 shrink-0">
              <div className="min-w-0">
                <h3
                  id="live-camera-title"
                  className="font-display text-sm sm:text-base font-bold pv-heading"
                >
                  {cameraMode === 'masuk'
                    ? 'Swafoto Langsung — Absen Masuk'
                    : 'Swafoto Langsung — Absen Pulang'}
                </h3>
                <p className="text-[11px] pv-text-muted truncate">
                  {activePlacement.siswaName} · {activePlacement.perusahaanName}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCameraMode(null)}
                aria-label="Tutup kamera"
                className="p-2 rounded-xl pv-btn-ghost cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 sm:p-5 space-y-4 overflow-y-auto">
              {/* Geofence Verification Badge */}
              <div className="p-3 rounded-xl pv-accent-soft border text-xs flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>
                    Di Lokasi DU/DI — Jarak: {geofenceInfo.distanceMeter ?? '-'} meter
                  </span>
                </span>
                <span className="font-mono text-[11px] tabular-nums">
                  {gpsState.status === 'ready'
                    ? `${gpsState.lat.toFixed(5)}, ${gpsState.lng.toFixed(5)}`
                    : ''}
                </span>
              </div>

              {cameraError && (
                <div className="p-3 rounded-xl pv-danger-box border text-xs flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{cameraError}</span>
                </div>
              )}

              {/* Live Video Preview OR Captured Watermarked Selfie Preview */}
              <div className="relative rounded-2xl overflow-hidden bg-slate-950 border border-slate-800 aspect-[4/3] flex items-center justify-center">
                {capturedPhoto && isSafeImageDataUrl(capturedPhoto.dataUrl) ? (
                  <img
                    src={capturedPhoto.dataUrl}
                    alt="Pratinjau Swafoto Presensi dengan Watermark"
                    className="w-full h-full object-contain"
                  />
                ) : (
                  <>
                    <video
                      ref={videoRef}
                      autoPlay
                      playsInline
                      muted
                      className="w-full h-full object-cover scale-x-[-1]"
                    />
                    {!cameraReady && !cameraError && (
                      <div className="absolute inset-0 flex items-center justify-center text-xs text-slate-300">
                        Membuka kamera depan perangkat...
                      </div>
                    )}
                    {cameraReady && (
                      <div className="absolute bottom-0 inset-x-0 bg-gradient-to-t from-slate-950/90 via-slate-950/60 to-transparent px-3 py-2.5 text-[10px] font-mono text-slate-200 pointer-events-none">
                        <div className="font-sans font-bold text-white truncate">
                          {activePlacement.siswaName} · {activePlacement.perusahaanName}
                        </div>
                        <div className="text-emerald-300">
                          {today} {hhmmss} WIB · GPS:{' '}
                          {gpsState.status === 'ready'
                            ? `${gpsState.lat.toFixed(5)}, ${gpsState.lng.toFixed(5)}`
                            : '-'}
                        </div>
                      </div>
                    )}
                  </>
                )}
              </div>

              {capturedPhoto ? (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs pv-surface-subtle border rounded-xl px-3.5 py-2.5">
                    <span className="pv-text-secondary font-medium">
                      Watermark lokasi &amp; waktu terpasang
                    </span>
                    <span className="font-mono font-semibold pv-accent-text tabular-nums">
                      {(capturedPhoto.byteSize / 1024).toFixed(1)} KB ·{' '}
                      {capturedPhoto.format.toUpperCase()} (&lt; 80 KB)
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      disabled={submittingCamera}
                      onClick={() => void startFrontCamera()}
                      className="min-h-[44px] px-4 py-2.5 rounded-xl pv-btn-ghost text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <RotateCcw className="w-4 h-4" />
                      <span>Foto Ulang</span>
                    </button>
                    <button
                      type="button"
                      disabled={submittingCamera}
                      onClick={() => void handleSubmitSelfieAttendance()}
                      className="min-h-[44px] px-4 py-2.5 rounded-xl pv-btn-primary text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
                    >
                      <CheckCircle2 className="w-4 h-4" />
                      <span>
                        {submittingCamera ? 'Menyimpan...' : 'Kirim Absen'}
                      </span>
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap items-center justify-end gap-2.5">
                  <button
                    type="button"
                    onClick={() => setCameraMode(null)}
                    className="min-h-[44px] px-4 py-2.5 rounded-xl pv-btn-ghost text-xs font-semibold cursor-pointer"
                  >
                    Batal
                  </button>
                  <button
                    type="button"
                    disabled={!cameraReady || gpsState.status !== 'ready'}
                    onClick={handleCaptureSelfie}
                    className="min-h-[44px] px-5 py-2.5 rounded-xl pv-btn-primary text-xs font-semibold inline-flex items-center gap-2 disabled:opacity-50 cursor-pointer"
                  >
                    <Camera className="w-4 h-4" />
                    <span>Ambil Swafoto &amp; Lanjut</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* MODAL 2: OUT-OF-RADIUS / IZIN / SAKIT / TUGAS LUAR */}
      {absenceModalOpen && activePlacement && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="absence-modal-title"
          className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5"
          onClick={() => setAbsenceModalOpen(false)}
        >
          <div
            className="w-full max-w-md pv-surface-elevated border rounded-2xl overflow-hidden flex flex-col max-h-[90dvh]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b pv-divider flex items-center justify-between gap-3">
              <h3
                id="absence-modal-title"
                className="font-display text-sm sm:text-base font-bold pv-heading"
              >
                Pengajuan Izin / Sakit / Tugas Luar
              </h3>
              <button
                type="button"
                onClick={() => setAbsenceModalOpen(false)}
                aria-label="Tutup form"
                className="p-2 rounded-xl pv-btn-ghost cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form
              onSubmit={(e) => void handleSubmitAbsence(e)}
              className="p-5 space-y-4 text-xs overflow-y-auto"
            >
              <div>
                <label className="block font-semibold pv-heading mb-1.5">
                  Jenis Pengajuan ({today})
                </label>
                <select
                  value={absenceType}
                  onChange={(e) =>
                    setAbsenceType(
                      e.target.value as 'izin' | 'sakit' | 'tugas_luar'
                    )
                  }
                  className="w-full min-h-[42px] px-3 py-2 rounded-xl border pv-input"
                >
                  <option value="tugas_luar">Tugas Luar / Dinas Lapangan</option>
                  <option value="izin">Izin Keperluan Penting</option>
                  <option value="sakit">Sakit (Dengan Surat/Bukti)</option>
                </select>
              </div>

              <div>
                <label className="block font-semibold pv-heading mb-1.5">
                  Alasan &amp; Keterangan Lokasi *
                </label>
                <textarea
                  rows={3}
                  required
                  value={absenceReason}
                  onChange={(e) => setAbsenceReason(e.target.value)}
                  placeholder="Jelaskan lokasi penugasan luar, keperluan izin, atau kondisi sakit..."
                  className="w-full px-3 py-2 rounded-xl border pv-input"
                />
              </div>

              <div>
                <label className="block font-semibold pv-heading mb-1.5">
                  Lampiran Surat / Foto Bukti (Opsional, Kompres &lt; 80 KB)
                </label>
                <label className="min-h-[42px] px-3.5 py-2 rounded-xl pv-btn-ghost border inline-flex items-center gap-2 cursor-pointer">
                  <Upload className="w-4 h-4 pv-accent-text" />
                  <span>
                    {absenceProof
                      ? `Bukti Terlampir (${(absenceProof.byteSize / 1024).toFixed(1)} KB)`
                      : 'Pilih Foto Surat / Bukti'}
                  </span>
                  <input
                    type="file"
                    accept="image/*"
                    onChange={(e) => void handleProofFileChange(e)}
                    className="hidden"
                  />
                </label>
                {absenceProof && isSafeImageDataUrl(absenceProof.dataUrl) && (
                  <img
                    src={absenceProof.dataUrl}
                    alt="Pratinjau Bukti Izin"
                    className="mt-2.5 max-h-40 rounded-xl border object-contain"
                  />
                )}
              </div>

              {absenceError && (
                <div className="p-3 rounded-xl pv-danger-box border">
                  {absenceError}
                </div>
              )}

              <div className="pt-2 border-t pv-divider flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setAbsenceModalOpen(false)}
                  className="min-h-[42px] px-4 py-2 rounded-xl pv-btn-ghost font-semibold cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={submittingAbsence}
                  className="min-h-[42px] px-4 py-2 rounded-xl pv-btn-primary font-semibold cursor-pointer disabled:opacity-60"
                >
                  {submittingAbsence ? 'Mengirim...' : 'Kirim Pengajuan'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
