# 10. Phased Implementation Plan & Rollout Strategy

> **Tujuan Dokumen:** Menguraikan rencana kerja implementasi bertahap, peta dependensi, mitigasi risiko teknis, dan kriteria penerimaan (*Acceptance Criteria*) untuk pengembangan fitur Attendance & Overtime Vorce.

---

## 1. Tahapan Eksekusi (Implementation Phases)

```mermaid
flowchart LR
    P1[Fase 1: Fondasi Helper & Index] --> P2[Fase 2: Enhanced Check-In & Pulang]
    P2 --> P3[Fase 3: Atomic Transition API]
    P3 --> P4[Fase 4: Overtime Checkout API]
    P4 --> P5[Fase 5: Cloud Scheduler Gen2]
    P5 --> P6[Fase 6: Frontend Flutter]
    P6 --> P7[Fase 7: Web Admin Monitoring]
    P7 --> P8[Fase 8: E2E QA & Rollout]
```

---

### Fase 1: Fondasi Helper, Skema, dan Indeks Firestore
- **Tujuan:** Menyiapkan fungsi pembantu waktu dan infrastruktur basis data tanpa mengubah alur kerja yang sudah aktif.
- **Tugas Spesifik:**
  1. Perbarui [`functions/helper/shiftScheduleService.js`](file:///d:/Project/HORA-APIs/functions/helper/shiftScheduleService.js):
     - Tambahkan fungsi `calculateEarlyArrival(shift, checkInTime, zone)`.
     - Tambahkan fungsi resolusi jam akhir shift eksplisit (`resolveScheduledShiftBoundaries`).
  2. Daftarkan indeks komposit baru pada `firestore.indexes.json` (untuk `absensi` dan `overtimes`).
  3. Konfigurasikan Firestore Security Rules untuk subkoleksi `companies/{companyId}/overtimes` (`allow write: if false; allow read: if isCompanyMember()`).
- **Deliverables:** Unit test helper lulus, indeks Firestore selesai di-deploy.

---

### Fase 2: Peningkatan Check-in & Standard Check-out
- **Tujuan:** Menyimpan batas jam shift dan kedatangan awal saat absensi dibuat.
- **Tugas Spesifik:**
  1. Perbarui endpoint `POST /api/absensi` di [`functions/routes/absensi.js`](file:///d:/Project/HORA-APIs/functions/routes/absensi.js):
     - Hitung `earlyArrivalMinutes` dan simpan ke dokumen absensi.
     - Simpan `scheduledShiftStart` dan `scheduledShiftEnd` sebagai Timestamp UTC.
     - Inisialisasi field relasi overtime: `hasOvertime: false`, `overtimeId: null`, `overtimeStatus: null`.
  2. Perbarui endpoint `PUT /api/absensi/pulang`:
     - Tambahkan field `checkoutMethod: "Manual"`.
     - Validasi status absensi harus `checked-in`.
- **Deliverables:** Check-in mencatat early arrival; backward compatibility dengan data lama tetap terjaga.

---

### Fase 3: Endpoint Atomic Transition "Mulai Lembur"
- **Tujuan:** Menyediakan endpoint aman untuk transisi absensi reguler ke sesi lembur.
- **Tugas Spesifik:**
  1. Buat endpoint baru `POST /api/absensi/transition-overtime` di `functions/routes/absensi.js`.
  2. Implementasikan Firestore `db.runTransaction`:
     - Verifikasi status absensi masih `checked-in` dan belum memiliki overtime.
     - Update absensi: `status = "completed"`, `waktuCheckOut = now`, `hasOvertime = true`, `overtimeId = newId`, `checkoutMethod = "TransitionToOvertime"`.
     - Insert overtime doc baru di `companies/{id}/overtimes/{newId}` dengan `status = "InProgress"`.
  3. Integrasikan logging aktivitas via `logCompanyActivity(OVERTIME_START)`.
- **Deliverables:** Pengujian transaksi atomik (uji rollback saat foto invalid atau status bentrok).

---

### Fase 4: Endpoint Selesai Lembur (Overtime Check-out)
- **Tujuan:** Menyediakan endpoint penyelesaian sesi lembur mandiri bagi pekerja.
- **Tugas Spesifik:**
  1. Buat endpoint baru `PUT /api/absensi/overtime/checkout` di `functions/routes/absensi.js`.
  2. Terapkan kalkulasi durasi:
     - $\text{actualDurationMinutes} = \text{round}((\text{now} - \text{startAt}) / 60000)$.
     - $\text{recognizedDurationMinutes} = \min(\text{actualDurationMinutes}, 180)$.
  3. Update dokumen overtime dan sinkronisasi field `overtimeStatus` serta `overtimeRecognizedMinutes` pada dokumen induk absensi.
- **Deliverables:** Uji coba durasi < 180 menit, tepat 180 menit, dan > 180 menit terkunci pada 180.

---

### Fase 5: Background Cloud Scheduler Gen2
- **Tujuan:** Penutupan otomatis sesi absensi dan lembur yang terlupakan.
- **Tugas Spesifik:**
  1. Tambahkan fungsi terjadwal `scheduledAttendanceAutoCheckout` pada [`functions/scheduler/scheduler.js`](file:///d:/Project/HORA-APIs/functions/scheduler/scheduler.js) dengan cron `*/15 * * * *`.
  2. Implementasikan Fase A: Query absensi `checked-in`, tutup absensi yang melewati $\text{scheduledShiftEnd} + 6\text{ jam}$ menjadi `ForgotCheckout`.
  3. Implementasikan Fase B: Query lembur `InProgress`, tutup lembur yang melewati $\text{startAt} + 6\text{ jam}$ menjadi `ForgotCheckout` dengan durasi diakui 180 menit.
  4. Daftarkan ekspor fungsi pada [`functions/index.js`](file:///d:/Project/HORA-APIs/functions/index.js).
- **Deliverables:** Scheduler aktif di Cloud Functions Gen2 `asia-southeast2` dengan penanganan transaksi aman.

---

### Fase 6: Implementasi Frontend Flutter (Mobile Client)
- **Tujuan:** Memperbarui antarmuka aplikasi pekerja untuk mendukung transisi lembur dan pemantauan timer.
- **Tugas Spesifik:**
  1. Tambahkan State Machine kehadiran pada modul absensi (State: `ShiftOngoing`, `ShiftEndedPrompt`, `OvertimeActive`, `ForgotCheckout`).
  2. Tampilkan Bottom Sheet dua pilihan saat shift berakhir ("Selesaikan Shift" vs "Mulai Lembur").
  3. Pasang alur Face ID tunggal untuk transisi lembur dan check-out lembur.
  4. Tambahkan card timer lembur aktif dengan indikator batas 3 jam.
  5. Sambungkan Firestore Stream untuk mendengarkan perubahan status real-time.
- **Deliverables:** Pengujian manual di perangkat fisik Android dan iOS.

---

### Fase 7: Integrasi Web Admin Dashboard & Monitoring
- **Tujuan:** Memberikan visibilitas aktivitas lembur kepada administrator perusahaan.
- **Tugas Spesifik:**
  1. Pasang widget Realtime Monitoring "Karyawan Sedang Lembur" berbasis Firestore snapshot stream.
  2. Buat tabel Riwayat Lembur dengan filter tanggal dan filter karyawan.
  3. Pastikan tidak ada penambahan endpoint API GET yang redundan.
- **Deliverables:** Admin dapat melihat daftar lembur aktif secara langsung (live update tanpa refresh).

---

### Fase 8: Pengujian End-to-End, QA, dan Deployment
- **Tujuan:** Verifikasi komprehensif seluruh skenario uji sebelum rilis produksi.
- **Tugas Spesifik:**
  1. Eksekusi seluruh skenario uji pada dokumen `09-test-cases.md`.
  2. Uji konkurensi: Menekan tombol check-out tepat saat scheduler berjalan.
  3. Verifikasi performa ekspor Excel eksisting di `routes/arsip.js` (memastikan tidak terjadi regresi).
  4. Deployment bertahap ke Firebase staging/production.
- **Deliverables:** Fitur rilis ke produksi dengan status stabil.

---

## 2. Manajemen Dependensi & Risiko

| Risiko Teknis | Dampak | Probabilitas | Strategi Mitigasi |
|---|:---:|:---:|---|
| **Data Lama Belum Memiliki `scheduledShiftEnd`** | Scheduler error saat membaca record absensi lama yang dibuat sebelum fitur ini aktif. | Sedang | Scheduler menambahkan fallback: jika `scheduledShiftEnd` tidak ada, gunakan `waktuCheckIn + 14 jam` atau abaikan dokumen yang berumur lebih dari 3 hari. |
| **Race Condition Manual vs Scheduler** | Status manual ditimpa oleh status `ForgotCheckout`. | Rendah | Menggunakan Firestore `runTransaction` dengan pemeriksaan ulang status sebelum update dilakukan. |
| **Pekerja Lupa Check-out Lembur** | Data lembur menggantung tanpa durasi final. | Tinggi | Otomatisasi penutupan via Scheduler setelah 6 jam dengan penetapan durasi diakui 180 menit. |
| **Gangguan Jaringan Saat Transisi** | Karyawan mengira transisi gagal padahal data sudah tertulis di server. | Sedang | Klien menggunakan Firestore Realtime Listener yang akan otomatis memindahkan tampilan ke mode lembur begitu data terdeteksi di server. |

---

## 3. Kriteria Penerimaan (Definition of Done)

Fitur dinyatakan selesai dan siap dirilis ke produksi jika memenuhi kriteria berikut:
1. ✅ Karyawan yang check-in sebelum jam shift tercatat menit kedatangan awalnya (`isEarly: true`), tanpa memicu sesi lembur.
2. ✅ Saat shift berakhir, pekerja dapat memilih antara "Selesaikan Shift" (pulang normal) atau "Mulai Lembur".
3. ✅ Pilihan "Mulai Lembur" hanya membutuhkan **satu kali proses Face ID** dan berhasil menutup absensi reguler serta membuka sesi lembur secara atomik.
4. ✅ Durasi lembur yang diakui terkunci maksimal pada 180 menit (3 jam) meskipun lembur aktual berjalan lebih lama.
5. ✅ Absensi reguler yang terbengkalai otomatis ditutup oleh Cloud Scheduler setelah 6 jam pasca shift berakhir dengan status `ForgotCheckout`.
6. ✅ Sesi lembur yang terbengkalai otomatis ditutup oleh Cloud Scheduler setelah 6 jam pasca mulai dengan status `ForgotCheckout` dan durasi diakui 180 menit.
7. ✅ Admin dapat memantau pekerja yang sedang lembur secara realtime melalui query langsung Firestore.
8. ✅ Tidak ada penambahan endpoint API GET baru yang sekadar membungkus kueri Firestore.
9. ✅ Tidak ada modul approval, request lembur, atau perhitungan payroll uang yang ditambahkan.
10. ✅ Seluruh 23 skenario uji pada `09-test-cases.md` lulus verifikasi.

