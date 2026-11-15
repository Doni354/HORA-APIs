# 08. Comprehensive Business Rules — Attendance & Overtime

> **Tujuan Dokumen:** Mengodifikasi seluruh formula perhitungan, aturan validasi, pembatasan durasi, dan penanganan kasus khusus (*edge cases*) agar diimplementasikan secara konsisten oleh seluruh developer backend dan frontend.

---

## 1. Aturan Kehadiran Reguler (Regular Attendance Rules)

### BR-01: Validasi Jadwal Shift Aktif
- Sebelum check-in diizinkan, pekerja wajib memiliki jadwal shift aktif pada hari tersebut.
- Shift di-resolve melalui `shiftScheduleService.resolveUserShift` berdasarkan `days` dan `startDate` – `endDate`.
- Jika tidak ditemukan shift aktif, sistem mengembalikan error `NO_ACTIVE_SCHEDULE` (HTTP 403).

### BR-02: Aturan Kedatangan Lebih Awal (*Early Arrival*)
- Kedatangan lebih awal dihitung jika waktu check-in aktual lebih awal dari jam mulai shift resmi:
  $$\text{earlyArrivalMinutes} = \max\left(0, \frac{\text{shiftStartTime} - \text{checkInTime}}{60.000\text{ ms}}\right)$$
- **Prinsip Utama:** Kedatangan lebih awal **TIDAK PERNAH** dianggap atau dikonversi menjadi sesi lembur.
- Contoh:
  - Jadwal shift mulai pukul `07:00`.
  - Karyawan check-in pukul `06:00`.
  - Sistem mencatat `earlyArrivalMinutes = 60` (`isEarly = true`).
  - Tidak ada durasi lembur yang tercipta.

### BR-03: Aturan Keterlambatan (*Lateness*)
- Keterlambatan dihitung jika waktu check-in aktual melewati batas toleransi shift:
  $$\text{deadlineMinutes} = \text{startTimeMinutes} + \text{lateTolerance}$$
- Jika $\text{checkInMinutes} > \text{deadlineMinutes}$, maka:
  $$\text{lateMinutes} = \text{checkInMinutes} - \text{deadlineMinutes}$$
  dan dicatat pada field `telat: "X menit"`.
- Jika dalam batas toleransi atau lebih awal, `telat` bernilai `null`.

### BR-04: Pencegahan Double Check-in
- Satu pekerja hanya diperbolehkan memiliki **maksimal 1 dokumen absensi aktif** per hari kalender pada satu perusahaan.
- Query pemeriksaan memeriksa apakah sudah ada dokumen absensi dengan `idKaryawan == userEmail` pada rentang tanggal kalender lokal hari ini (00:00 s/d 23:59).

---

## 2. Aturan Transisi Lembur (Overtime Transition Rules)

### BR-05: Prasyarat Mutlak Mulai Lembur
Sesi lembur **hanya dapat dimulai** jika memenuhi seluruh kondisi berikut:
1. Pekerja memiliki dokumen absensi reguler yang sedang aktif (`status == "checked-in"`).
2. Dokumen absensi tersebut belum pernah melakukan transisi lembur (`hasOvertime != true`).
3. Waktu server saat ini **wajib telah mencapai atau melewati jam berakhirnya shift resmi** (`now >= scheduledShiftEnd`). Lembur **TIDAK BOLEH** dimulai sebelum jam shift selesai. Jika pekerja pulang lebih awal sebelum jam shift berakhir, pekerja hanya dapat memilih "Selesaikan Shift" (pulang biasa).
4. Transisi dilakukan melalui verifikasi Face ID yang valid.
5. Pekerja tidak dapat memulai lembur langsung tanpa melewati absensi shift reguler terlebih dahulu.

### BR-06: Integritas Timestamp Transisi Tunggal
- Saat pekerja memilih "Mulai Lembur", penutupan absensi reguler (`waktuCheckOut`) dan pembukaan sesi lembur (`startAt`) menggunakan **nilai timestamp server yang identik** (`admin.firestore.Timestamp.now()`).
- Hal ini mencegah adanya celah waktu kosong (*gap*) atau waktu tumpang tindih (*overlap*) antara shift reguler dan lembur.

---

## 3. Aturan Durasi Lembur & Pembatasan (Duration Capping Rules)

### BR-07: Perhitungan Durasi Aktual (*Actual Duration*)
- Dihitung saat pekerja melakukan check-out lembur manual atau saat scheduler melakukan auto-close:
  $$\text{actualDurationMinutes} = \text{round}\left(\frac{\text{endAt} - \text{startAt}}{60.000\text{ ms}}\right)$$

### BR-08: Pembatasan Durasi Diakui (*Recognized Duration Capping*)
- Durasi lembur yang diakui oleh sistem perusahaan dibatasi maksimal **180 menit (3 jam)**.
- Formula matematis:
  $$\text{recognizedDurationMinutes} = \min(\text{actualDurationMinutes}, 180)$$
- Nilai durasi aktual dan durasi diakui disimpan berdampingan secara terpisah.

### BR-09: Tabel Matriks Perhitungan Durasi Lembur

| Waktu Mulai | Waktu Selesai | Durasi Aktual | Durasi Diakui | Keterangan Sistem |
|:---:|:---:|:---:|:---:|---|
| 15:00 | 15:45 | 45 menit | **45 menit** | Selesai normal dalam batas |
| 15:00 | 16:00 | 60 menit | **60 menit** | Selesai normal 1 jam |
| 15:00 | 17:00 | 120 menit | **120 menit** | Selesai normal 2 jam |
| 15:00 | 18:00 | 180 menit | **180 menit** | Tepat mencapai batas maksimal 3 jam |
| 15:00 | 19:00 | 240 menit | **180 menit** | Lembur 4 jam, diakui 3 jam (Capped) |
| 15:00 | 20:00 | 300 menit | **180 menit** | Lembur 5 jam, diakui 3 jam (Capped) |
| 15:00 | 21:00 | 360 menit | **180 menit** | Batas maksimal lembur aktif (6 jam) |
| 15:00 | > 21:00 | 360 menit | **180 menit** | Ditutup otomatis oleh Cloud Scheduler |

### BR-10: Sifat Non-Terminasi Capping 3 Jam
- Ketika durasi lembur mencapai 180 menit, **sesi tidak dihentikan secara paksa**.
- Pekerja tetap berhak melanjutkan aktivitas pekerjaannya dan dapat melakukan manual Face ID check-out kapan saja hingga menit ke-359.

---

## 4. Aturan Penutupan Otomatis (Automatic Check-out Rules)

### BR-11: Penutupan Otomatis Absensi Reguler (Lupa Check-out Shift)
- **Kondisi Pemicu:** Dokumen absensi memiliki `status == "checked-in"` dan waktu server saat ini telah mencapai:
  $$\text{Waktu Evaluasi} \ge \text{scheduledShiftEnd} + 6\text{ jam (360 menit)}$$
- **Aksi Sistem:**
  1. `status` diubah menjadi `"ForgotCheckout"`.
  2. `checkoutMethod` diset menjadi `"Automatic"`.
  3. `waktuCheckOut` diset ke batas cutoff $\text{scheduledShiftEnd} + 6\text{ jam}$ (atau server time saat penutupan).
  4. `systemClosedAt` diisi server timestamp saat scheduler berjalan.
  5. **Tidak ada sesi lembur** yang otomatis diciptakan.

### BR-12: Penutupan Otomatis Sesi Lembur (Lupa Check-out Lembur)
- **Kondisi Pemicu:** Dokumen overtime memiliki `status == "InProgress"` dan waktu server saat ini telah mencapai:
  $$\text{Waktu Evaluasi} \ge \text{startAt} + 6\text{ jam (360 menit)}$$
- **Aksi Sistem:**
  1. `status` diubah menjadi `"ForgotCheckout"`.
  2. `endMethod` diset menjadi `"Automatic"`.
  3. `endAt` diset ke batas $\text{startAt} + 360\text{ menit}$.
  4. `systemClosedAt` diisi server timestamp saat scheduler berjalan.
  5. `actualDurationMinutes` diset ke `360`.
  6. `recognizedDurationMinutes` diset ke `180` (mengikuti $\min(360, 180)$).
  7. Dokumen induk absensi disinkronkan: `overtimeStatus = "ForgotCheckout"`.

---

## 5. Penanganan Kasus Khusus (Edge Cases)

### EC-01: Shift Lintas Malam (Overnight / Midnight Shift)
- Kasus: Shift dimulai pukul `22:00` dan selesai pukul `06:00` keesokan harinya.
- Penanganan: Saat check-in, backend mendeteksi jika `endTime < startTime`. Tanggal untuk `scheduledShiftEnd` secara otomatis ditambahkan $+1$ hari kalender pada timezone lokal sebelum dikonversi ke UTC Timestamp.

### EC-02: Manipulasi Jam Perangkat Pengguna
- Kasus: Pengguna memajukan/memundurkan jam pada ponsel pintar untuk menghindari status telat atau menambah durasi lembur.
- Penanganan: Seluruh validasi waktu, status keterlambatan, awal lembur, selesai lembur, dan auto-checkout **100% menggunakan `admin.firestore.Timestamp.now()` di Cloud Functions**. Waktu pada ponsel klien hanya dipakai untuk tampilan kosmetik.

### EC-03: Putus Koneksi Saat Eksekusi Transisi
- Kasus: Ponsel mengirim request transisi lembur, backend berhasil menulis ke database, namun respons HTTP terputus sebelum sampai ke klien.
- Penanganan:
  - Firestore Realtime Stream pada Flutter akan mendeteksi perubahan dokumen `status == 'completed'` dan adanya `overtimeId`.
  - UI secara otomatis berpindah ke state *Overtime Active* tanpa perlu retry manual.
  - Jika klien melakukan retry request yang sama, backend mendeteksi `hasOvertime == true` dan merespons `409 Conflict: OVERTIME_ALREADY_EXISTS` disertai data sesi lembur yang sudah aktif.

### EC-04: Upaya Transisi Sebelum Jam Shift Selesai
- Kasus: Karyawan mencoba menekan "Mulai Lembur" sebelum jam shift selesai (contoh: shift selesai pukul 17:00, pekerja mencoba transisi pukul 16:50 atau 15:00).
- Penanganan:
  - Antarmuka klien (Flutter) menonaktifkan atau menyembunyikan opsi "Mulai Lembur" hingga jam lokal mencapai `scheduledShiftEnd`. Hanya tombol "Selesaikan Shift" yang dapat diakses jika pekerja ingin pulang lebih awal.
  - Backend memvalidasi mutlak: Jika `now < scheduledShiftEnd`, request transisi `POST /api/absensi/transition-overtime` ditolak seketika dengan HTTP 400 (`code: "SHIFT_NOT_FINISHED"`, pesan: `"Shift belum selesai. Lembur hanya dapat dimulai setelah jam shift berakhir."`).

