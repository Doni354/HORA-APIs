# 02. Current Implementation Analysis — Vorce Codebase Audit

> **Tujuan Dokumen:** Memetakan kondisi aktual arsitektur, endpoint API, skema Firestore, dan alur kerja absensi Vorce yang berjalan saat ini di `HORA-APIs/functions/`.  
> **Status:** Berdasarkan inspeksi langsung source code (Tanpa asumsi teoritis).

---

## 1. Inventarisasi File & Modul Terkait

Berdasarkan penelusuran struktur direktori pada repository `d:/Project/HORA-APIs`, komponen yang secara langsung mengelola kehadiran, shift, foto wajah, dan penjadwalan meliputi:

| Path File | Modul / Peran | Tanggung Jawab Utama |
|---|---|---|
| [`functions/routes/absensi.js`](file:///d:/Project/HORA-APIs/functions/routes/absensi.js) | Route Absensi | Menangani HTTP `POST /api/absensi` (Check-in), `PUT /api/absensi/pulang` (Check-out), `GET /HomeA` (Admin), dan `GET /indie` (Karyawan). |
| [`functions/helper/shiftScheduleService.js`](file:///d:/Project/HORA-APIs/functions/helper/shiftScheduleService.js) | Shift Schedule Helper | Menyediakan fungsi `resolveUserShift`, `calculateLateness`, dan class `ShiftScheduleError`. |
| [`functions/scheduler/scheduler.js`](file:///d:/Project/HORA-APIs/functions/scheduler/scheduler.js) | Scheduled Cloud Functions | Menjalankan cron job pembersihan akun (`scheduledAccountCleanup`) dan berkas orphan (`cleanupOrphanUploads`) berbasis Firebase Functions Gen2 `onSchedule`. |
| [`functions/routes/login.js`](file:///d:/Project/HORA-APIs/functions/routes/login.js#L1288-L1372) | Face ID Enrolment | Menyimpan pendaftaran citra wajah karyawan ke subkoleksi `companies/{idCompany}/faceid/{docId}`. |
| [`functions/routes/berkas.js`](file:///d:/Project/HORA-APIs/functions/routes/berkas.js) | Media Storage Handler | Menangani upload swafoto ke Cloudflare R2 bucket (`vorce`) dan mencatat metadata di `companies/{id}/files/{idBerkas}`. |
| [`functions/helper/employeeService.js`](file:///d:/Project/HORA-APIs/functions/helper/employeeService.js#L260-L315) | Core HR Aggregator | Mengambil 5 absensi terbaru dan agregasi kehadiran bulanan dari subkoleksi `companies/{id}/absensi`. |
| [`functions/routes/arsip.js`](file:///d:/Project/HORA-APIs/functions/routes/arsip.js#L96-L141) | Laporan & Ekspor Excel | Mengagregasi data absensi untuk rekap kinerja dan streaming export file Excel (`.xlsx`) via endpoint `/api/arsip/export/kehadiran`. |

---

## 2. Analisis Implementasi Aktual vs Asumsi

Tabel berikut membandingkan asumsi umum dengan fakta yang ditemukan pada actual codebase:

| Aspek Sistem | Asumsi Awal / Hipotesis | Fakta Aktual Codebase Vorce | Dampak Teknis / Rekomendasi |
|---|---|---|---|
| **Nama Koleksi Absensi** | `attendance` | `companies/{companyId}/absensi` ([absensi.js:54-57](file:///d:/Project/HORA-APIs/functions/routes/absensi.js#L54-L57)) | Seluruh query dan relasi **wajib** menggunakan nama subkoleksi bahasa Indonesia: `absensi`, bukan `attendance`. |
| **Hierarki Subkoleksi** | Nested bertingkat | Bersifat **Flat 1-Level Subcollection** di bawah `companies/{companyId}` ([absensi.js](file:///d:/Project/HORA-APIs/functions/routes/absensi.js), [company.js](file:///d:/Project/HORA-APIs/functions/routes/company.js)) | Struktur koleksi lembur harus mempertimbangkan pola flat (`companies/{id}/overtimes`) atau subkoleksi di bawah absensi (`companies/{id}/absensi/{attId}/overtimes`). |
| **Mekanisme Face ID** | Machine Learning model di server backend Node.js | **On-Device Matching di Flutter + Upload Bukti Foto ke Cloudflare R2** ([login.js:1336](file:///d:/Project/HORA-APIs/functions/routes/login.js#L1336), [absensi.js:229](file:///d:/Project/HORA-APIs/functions/routes/absensi.js#L229)) | Backend tidak memproses inferensi AI wajah. Backend hanya menerima `idBerkasFoto` yang valid dari koleksi `files`, lalu memverifikasi keberadaan URL-nya. |
| **Pencatatan Kedatangan Awal (*Early Arrival*)** | Sudah tersimpan otomatis | **Belum disimpan sama sekali.** Kode hanya menghitung `calculateLateness`. Jika tidak telat, `telat: null` ([absensi.js:235-249](file:///d:/Project/HORA-APIs/functions/routes/absensi.js#L235-L249)). | Perlu penambahan logika `calculateEarlyArrival` dan field baru `earlyArrivalMinutes` pada dokumen absensi. |
| **Status Absensi** | Berupa enum numerik / boolean | String literal: `"checked-in"` saat masuk dan `"checked-out"` saat pulang ([absensi.js:260](file:///d:/Project/HORA-APIs/functions/routes/absensi.js#L260), [absensi.js:364](file:///d:/Project/HORA-APIs/functions/routes/absensi.js#L364)) | Status baru harus kompatibel: `"completed"`, `"ForgotCheckout"`, dan status overtime tersendiri (`"InProgress"`, `"Completed"`, `"ForgotCheckout"`). |
| **Penyimpanan Durasi Kerja** | Objek terstruktur / menit | String desimal jam: `(durationMs / 3600000).toFixed(2)` contoh `"8.50"` ([absensi.js:354](file:///d:/Project/HORA-APIs/functions/routes/absensi.js#L354)) | Untuk overtime, wajib menggunakan integer menit bulat (`actualDurationMinutes`, `recognizedDurationMinutes`) untuk akurasi formula capping. |
| **Jadwal Shift Kerja** | Jam statis global | Menggunakan jadwal dinamis berbasis `schedules` (Master Shift & Inline Shift) ([shiftScheduleService.js:18-22](file:///d:/Project/HORA-APIs/functions/helper/shiftScheduleService.js#L18-L22)) | Resolusi jam berakhirnya shift (`scheduledShiftEnd`) harus diekstrak dan disimpan saat check-in agar scheduler dapat menghitung batas 6 jam auto-close. |
| **Background Scheduler** | Cron OS / external webhook | Firebase Functions v2 Scheduler (`onSchedule`) di region `asia-southeast2` ([scheduler.js:18](file:///d:/Project/HORA-APIs/functions/scheduler/scheduler.js#L18)) | Auto-checkout dapat diimplementasikan langsung menggunakan `onSchedule` v2 tanpa memerlukan infrastruktur tambahan. |

---

## 3. Detail Audit Komponen Existing

### 3.1 Alur Check-in Saat Ini (`POST /api/absensi`)
Diperiksa dari [`functions/routes/absensi.js:179-295`](file:///d:/Project/HORA-APIs/functions/routes/absensi.js#L179-L295):
1. **Validasi Input:** Memeriksa `IDKaryawan`, `NamaKaryawan`, `AlamatLongtitude`, `AlamatLatitude`, `IDPerusahaan`, `NamaPerusahaan`, dan `idBerkasFoto`.
2. **Shift Resolution:** Memanggil `resolveUserShift(IDPerusahaan, IDKaryawan, now, zone)`. Mencocokkan hari dalam seminggu (`days`) dan tanggal jadwal (`startDate` s/d `endDate`).
3. **Pencegahan Double Check-in:** Melakukan query ke `companies/{id}/absensi` dengan filter `idKaryawan == IDKaryawan` dan `tanggal` dalam rentang midnight hari ini hingga besok.
4. **Verifikasi Foto:** Memanggil `getFileUrlById(IDPerusahaan, idBerkasFoto)`. Jika dokumen file tidak ada di `companies/{id}/files`, request ditolak HTTP 404.
5. **Keterlambatan:** Memanggil `calculateLateness(shift, now, zone)`. Menghasilkan string `"X menit"` jika telat.
6. **Penyimpanan Firestore:** Menyimpan record ke `companies/{IDPerusahaan}/absensi/{docId}` dengan `status: "checked-in"`.

**Temuan Kritis Check-in:**
- Dokumen absensi yang disimpan **tidak menyertakan jam akhir shift (`shift.endTime`) secara eksplisit**. Dokumen hanya menyimpan `shift: shift.name`, `shiftId`, dan `scheduleId`.
- Hal ini menyebabkan scheduler masa depan tidak dapat mengetahui kapan shift karyawan seharusnya berakhir tanpa melakukan fetch ulang ke schedule/shift terkait!
- **Solusi:** Saat check-in, simpan field eksplisit `scheduledShiftStart: Timestamp` dan `scheduledShiftEnd: Timestamp`.

### 3.2 Alur Check-out Saat Ini (`PUT /api/absensi/pulang`)
Diperiksa dari [`functions/routes/absensi.js:298-374`](file:///d:/Project/HORA-APIs/functions/routes/absensi.js#L298-L374):
1. Menerima query parameter `?id=absensiDocId` dan body `IDPerusahaan`, `LatitudePulang`, `LongtitudePulang`, `AlamatPulang`, dan `idBerkasFoto`.
2. Memeriksa keberadaan dokumen `companies/{IDPerusahaan}/absensi/{id}`.
3. Mengambil URL foto dari berkas.
4. Menghitung durasi: `checkOutTime - waktuCheckIn` dalam jam desimal (`.toFixed(2)`).
5. Memperbarui dokumen:
   ```javascript
   await docRef.update({
     waktuCheckOut: Timestamp.now(),
     fotoCheckOut: photoURL,
     latitudeCheckOut: LatitudePulang,
     longtitudeCheckOut: LongtitudePulang,
     alamatLocCheckOut: AlamatPulang,
     durasi: durationHours,
     status: "checked-out",
     updatedAt: Timestamp.now(),
   });
   ```

**Temuan Kritis Check-out:**
- Check-out bersifat mutlak menutup absensi. Tidak ada opsi atau percabangan untuk melanjutkan lembur.
- Otorisasi di `PUT /pulang` hanya memeriksa header `Authorization: Bearer <token>` tanpa memvalidasi apakah token tersebut milik karyawan yang bersangkutan atau milik admin (`verifyToken` tidak dipasang sebagai Express middleware).
- Perhitungan durasi berupa string desimal jam `"8.50"`, bukan integer menit.

### 3.3 Layanan Shift Schedule (`functions/helper/shiftScheduleService.js`)
Service ini mendukung 2 mode:
1. **Mode A (Master Shift):** Mengambil data dari `companies/{companyId}/shifts/{shiftId}` (`startTime`, `endTime`, `lateTolerance`).
2. **Mode B (Inline Shift):** Membaca langsung `startTime` dan `endTime` dari `companies/{companyId}/schedules/{scheduleId}`.
3. Fungsi `calculateLateness` mem-parsing format waktu `"HH:MM"`, menghitung deadline dengan toleransi (`startTime + lateTolerance`), lalu membandingkannya dengan jam check-in lokal.

**Temuan:**
- Service ini belum memiliki fungsi `calculateEarlyArrival`.
- Perhitungan waktu shift sudah mempertimbangkan timezone lokal via `toLocaleDateString("en-CA", { timeZone: zone })`.

### 3.4 Layanan Background Scheduler (`functions/scheduler/scheduler.js`)
Pada file ini sudah berjalan dua scheduler:
1. `scheduledAccountCleanup` (`0 19 * * *` UTC / 02:00 WIB)
2. `cleanupOrphanUploads` (`0 * * * *` Setiap jam)

Keduanya menggunakan konfigurasi standar Firebase Functions Gen2:
```javascript
const { onSchedule } = require("firebase-functions/v2/scheduler");
```
Ini membuktikan arsitektur Cloud Functions Gen2 sudah teruji dan stabil untuk menjalankan job otomatis berkala di Vorce.

---

## 4. Gap Analysis (Kebutuhan Baru vs Kondisi Kode)

| No | Kebutuhan Fitur Baru | Kondisi Saat Ini di Codebase | Gap yang Harus Diselesaikan |
|---|---|---|---|
| 1 | Pencatatan Kedatangan Lebih Awal (*Early Arrival*) | Hanya menghitung `isLate` & `lateMinutes`. | Buat fungsi `calculateEarlyArrival` di `shiftScheduleService.js`, tambahkan field `earlyArrivalMinutes` di Firestore. |
| 2 | Pilihan "Selesaikan Shift" vs "Mulai Lembur" | Check-out hanya punya satu jalur tunggal (`PUT /pulang`). | Perbarui UI Flutter untuk mendeteksi akhir shift dan tawarkan 2 opsi. |
| 3 | Transisi Atomik Absensi ke Lembur | Belum ada endpoint transisi. | Buat endpoint `POST /api/absensi/transition-overtime` yang menjalankan transaksi database penutupan absensi + pembukaan overtime. |
| 4 | Sesi Lembur Mandiri (Non-Payroll) | Tidak ada koleksi atau model lembur sama sekali. | Bentuk skema koleksi `overtimes`, endpoint `PUT /api/absensi/overtime/checkout`, serta formula capping 180 menit. |
| 5 | Auto-Checkout Absensi Reguler (6 Jam Pasca Shift) | Tidak ada pemeriksaan absensi yang terbengkalai. | Buat job `onSchedule` yang mencari absensi `checked-in` lewat dari `scheduledShiftEnd + 6 jam`, ubah status ke `ForgotCheckout`. |
| 6 | Auto-Checkout Lembur (6 Jam Pasca Start) | Tidak ada penutupan lembur otomatis. | Integrasikan job `onSchedule` untuk mencari lembur `InProgress` lewat dari `startAt + 6 jam`, set status `ForgotCheckout` dan cap 180 menit. |
| 7 | Admin Monitoring Overtime | Endpoint `HomeA` hanya mengembalikan data flat absensi reguler. | Kembangkan antarmuka web/mobile admin untuk melakukan direct query ke Firestore pada koleksi `overtimes` dan `absensi`. |

---

## 5. Kesimpulan Analisis

Fondasi sistem absensi Vorce sudah cukup matang (tersedia manajemen shift, kalkulasi keterlambatan, upload foto ke Cloudflare R2, dan Cloud Functions Gen2 Scheduler). Namun, struktur data absensi saat ini masih pasif dan linier. 

Pengembangan Attendance & Overtime Enhancement ini dapat dibangun secara harmonis di atas pondasi tersebut dengan menambahkan field pelengkap pada `absensi`, merancang modul baru `overtimes` yang terikat secara relasional, memperluas `shiftScheduleService.js`, dan menambahkan Cloud Scheduler periodik tanpa merusak kompatibilitas fitur ekspor arsip maupun HR analytics yang sudah berjalan.

