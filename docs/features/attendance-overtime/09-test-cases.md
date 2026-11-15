# 09. Test Cases & Quality Assurance Matrix

> **Tujuan Dokumen:** Menyediakan matriks pengujian end-to-end yang komprehensif untuk memvalidasi fungsionalitas, integritas data, ketahanan batas durasi (*boundary limits*), penanganan konkurensi, dan keamanan sistem Attendance & Overtime.

---

## 1. Matriks Kasus Uji (Test Matrix Overview)

| Kategori | ID | Judul Skenario Uji | Tingkat Prioritas |
|---|---|---|:---:|
| **Absensi Reguler** | TC-01 | Check-in Tepat Waktu (Normal On-Time) | P0 (Kritis) |
| | TC-02 | Check-in Datang Lebih Awal (Early Arrival 60 Menit) | P0 (Kritis) |
| | TC-03 | Check-in Terlambat Melewati Toleransi | P1 (Tinggi) |
| | TC-04 | Tolak Double Check-in pada Hari yang Sama | P0 (Kritis) |
| | TC-05 | Tolak Check-in Tanpa Jadwal Shift Aktif | P1 (Tinggi) |
| **Pilihan Akhir Shift** | TC-06 | Opsi 1: Selesaikan Shift Normal (Tanpa Lembur) | P0 (Kritis) |
| | TC-07 | Opsi 2: Mulai Lembur via Atomic Transition (1x Face ID) | P0 (Kritis) |
| | TC-08 | Verifikasi Integritas Timestamp Identik pada Transisi | P0 (Kritis) |
| | TC-09 | Cegah Transisi Ganda pada Absensi yang Sama | P0 (Kritis) |
| **Siklus Overtime** | TC-10 | Check-out Lembur Normal (Durasi 60 Menit) | P0 (Kritis) |
| | TC-11 | Check-out Lembur Tepat Batas Maksimal (180 Menit) | P0 (Kritis) |
| | TC-12 | Check-out Lembur Melewati 3 Jam (Durasi 240 Menit Capped ke 180) | P0 (Kritis) |
| | TC-13 | Check-out Lembur Menjelang Batas 6 Jam (350 Menit Capped ke 180) | P1 (Tinggi) |
| **Auto-Checkout Scheduler** | TC-14 | Auto-Close Absensi Reguler (6 Jam Pasca Shift Berakhir) | P0 (Kritis) |
| | TC-15 | Tidak Ada Auto-Close Reguler Sebelum Batas 6 Jam Tercapai | P1 (Tinggi) |
| | TC-16 | Auto-Close Overtime (6 Jam Pasca Mulai Lembur) | P0 (Kritis) |
| | TC-17 | Tidak Ada Auto-Close Overtime Sebelum Batas 6 Jam Tercapai | P1 (Tinggi) |
| **Konkurensi & Resiliensi** | TC-18 | Race Condition: Manual Check-out Bersamaan dengan Scheduler | P0 (Kritis) |
| | TC-19 | Double Submission Proteksi pada Tombol Transisi Lembur | P1 (Tinggi) |
| | TC-20 | Penanganan Shift Lintas Malam (Overnight Shift 22:00 - 06:00) | P1 (Tinggi) |
| | TC-21 | Putus Jaringan Setelah Database Commit (Idempotency) | P1 (Tinggi) |
| **Keamanan & Permissions** | TC-22 | Blokir Akses Menulis Langsung dari SDK Firestore Klien | P0 (Kritis) |
| | TC-23 | Isolasi Akses Baca Data Lembur Lintas Perusahaan | P0 (Kritis) |

---

## 2. Rincian Skenario Uji Kunci

### TC-02: Check-in Datang Lebih Awal (Early Arrival 60 Menit)
- **Prekondisi:** Karyawan memiliki shift kerja aktif mulai pukul `08:00` s/d `17:00`.
- **Langkah Uji:**
  1. Karyawan melakukan Face ID check-in pada pukul `07:00` WIB.
  2. Klien memanggil `POST /api/absensi`.
- **Hasil yang Diharapkan:**
  - Status HTTP `200 OK`.
  - Dokumen Firestore mencatat `earlyArrivalMinutes: 60`, `isEarly: true`, `telat: null`.
  - **Verifikasi Khusus:** Tidak ada dokumen sesi lembur yang terbentuk.

---

### TC-07: Opsi 2: Mulai Lembur via Atomic Transition (1x Face ID)
- **Prekondisi:** Karyawan sedang dalam status absensi aktif `checked-in` (jam shift telah berakhir pukul 17:00).
- **Langkah Uji:**
  1. Karyawan memilih opsi "Mulai Lembur" di aplikasi.
  2. Karyawan memindai wajah (Face ID) 1 kali.
  3. Klien mengunggah foto dan memanggil `POST /api/absensi/transition-overtime`.
- **Hasil yang Diharapkan:**
  - Status HTTP `201 Created`.
  - Dokumen `companies/{id}/absensi/{attId}` diperbarui:
    - `status = "completed"`
    - `hasOvertime = true`
    - `overtimeId = "ot_xxx"`
    - `waktuCheckOut` terisi server timestamp $T_1$.
  - Dokumen `companies/{id}/overtimes/{ot_xxx}` terbuat:
    - `attendanceId = "{attId}"`
    - `status = "InProgress"`
    - `startAt` terisi server timestamp $T_1$ (persis sama dengan `waktuCheckOut`).
    - `actualDurationMinutes = 0`, `recognizedDurationMinutes = 0`.
  - UI klien berpindah seketika ke card "Sesi Lembur Berjalan".

---

### TC-12: Check-out Lembur Melewati 3 Jam (Durasi 240 Menit Capped ke 180)
- **Prekondisi:** Sesi lembur aktif berjalan selama 240 menit (4 jam sejak start pukul 17:00 s/d 21:00).
- **Langkah Uji:**
  1. Karyawan menekan tombol "Selesaikan Lembur".
  2. Karyawan memindai wajah Face ID check-out.
  3. Klien memanggil `PUT /api/absensi/overtime/checkout`.
- **Hasil yang Diharapkan:**
  - Status HTTP `200 OK`.
  - Dokumen overtime diupdate:
    - `status = "Completed"`
    - `actualDurationMinutes = 240`
    - `recognizedDurationMinutes = 180` (Terkunci pada nilai maksimal 180 menit).
    - `endMethod = "face_id"`
  - Parent absensi doc mencatat `overtimeRecognizedMinutes: 180`.

---

### TC-14: Auto-Close Absensi Reguler (6 Jam Pasca Shift Berakhir)
- **Prekondisi:** Dokumen absensi memiliki `status == "checked-in"`. Shift dijadwalkan berakhir pukul `17:00` WIB. Karyawan lupa melakukan check-out hingga pukul `23:05` WIB (> 6 jam pasca shift).
- **Langkah Uji:**
  1. Cloud Scheduler mengeksekusi job `scheduledAttendanceAutoCheckout`.
- **Hasil yang Diharapkan:**
  - Dokumen absensi diperbarui:
    - `status = "ForgotCheckout"`
    - `checkoutMethod = "Automatic"`
    - `systemClosedAt` terisi waktu saat scheduler mengeksekusi.
  - Tidak ada sesi lembur yang dibuat.
  - Log audit tercatat pada `companies/{id}/logs`.

---

### TC-16: Auto-Close Sesi Overtime (6 Jam Pasca Mulai Lembur)
- **Prekondisi:** Karyawan memulai lembur pukul `17:00` WIB, namun lupa check-out hingga pukul `23:15` WIB (> 360 menit sejak mulai).
- **Langkah Uji:**
  1. Cloud Scheduler mengeksekusi job auto-close overtime.
- **Hasil yang Diharapkan:**
  - Dokumen overtime diperbarui:
    - `status = "ForgotCheckout"`
    - `endMethod = "Automatic"`
    - `actualDurationMinutes = 360`
    - `recognizedDurationMinutes = 180`
  - Dokumen induk absensi terupdate: `overtimeStatus = "ForgotCheckout"`.

---

### TC-18: Race Condition: Manual Check-out Bersamaan dengan Scheduler
- **Prekondisi:** Sesi lembur tepat memasuki menit ke-361. Scheduler sedang mengambil daftar dokumen untuk auto-close, dan pada milidetik yang sama karyawan menekan check-out Face ID di ponsel.
- **Langkah Uji:**
  1. Trigger bersamaan pemanggilan `PUT /api/absensi/overtime/checkout` dan eksekusi scheduler.
- **Hasil yang Diharapkan:**
  - Transaksi database yang tiba lebih dulu (misal Manual Checkout) berhasil memperbarui status menjadi `Completed`.
  - Transaksi kedua (Scheduler) membaca ulang dokumen, melihat status bukan lagi `InProgress`, lalu membatalkan mutasi secara aman (*graceful abort*).
  - Tidak terjadi error database atau penimpaan status yang valid.

---

### TC-22: Blokir Akses Menulis Langsung dari SDK Firestore Klien
- **Prekondisi:** Penyerang memiliki Firebase Auth Token yang valid sebagai karyawan.
- **Langkah Uji:**
  1. Penyerang memanggil Firestore SDK langsung:
     ```javascript
     firestore.collection('companies/comp_abc/overtimes').doc('ot_123').update({
       recognizedDurationMinutes: 180
     });
     ```
- **Hasil yang Diharapkan:**
  - Operasi ditolak seketika oleh Firestore Security Rules dengan error:
    `FirebaseError: Missing or insufficient permissions`.
  - Integritas data tetap terjaga.

