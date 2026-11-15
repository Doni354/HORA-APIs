# 01. Requirements Specification — Attendance & Overtime Enhancement

> **Fitur:** Attendance & Overtime Enhancement  
> **Modul Terkait:** Attendance, Shift Schedule, Overtime, Face ID, Admin Monitoring  
> **Status Dokumen:** Final Draft  
> **Target Pengguna:** Pekerja (Staff/Employee Mobile App) & Administrator (HR/Company Admin Web & Mobile)

---

## 1. Latar Belakang & Tujuan Bisnis

Aplikasi Vorce telah memiliki modul absensi berbasis jadwal shift kerja (*shift schedule*), pencatatan kehadiran datang/pulang dengan swafoto Face ID, dan deteksi keterlambatan. Namun, dalam operasional lapangan, terdapat sejumlah kendala dan kebutuhan krusial yang belum terakomodasi:
1. **Ketiadaan Pilihan Lembur saat Shift Selesai:** Pekerja yang diminta atau harus melanjutkan pekerjaan setelah jam shift berakhir terpaksa melakukan check-out biasa atau membiarkan sesi terbuka tanpa kepastian status.
2. **Friksi Transisi Kerja:** Jika lembur diperlakukan sebagai proses terpisah yang mengharuskan check-out lalu login/check-in ulang, terjadi beban operasional (*double Face ID*) yang tidak praktis bagi pekerja.
3. **Kasus Karyawan Lupa Check-out (*Forgotten Checkout*):** Banyak pekerja lupa melakukan check-out saat pulang, menyebabkan absensi menggantung tanpa batas waktu, merusak statistik durasi kerja nyata, dan menyulitkan rekap HR.
4. **Kebutuhan Visibilitas Lembur bagi Admin:** Pihak manajemen membutuhkan visibilitas mengenai siapa saja yang sedang dan telah melakukan lembur, berapa lama durasi nyata dan durasi yang diakui, tanpa memerlukan alur approval atau birokrasi pengajuan lembur yang rumit.

Tujuan utama dari pengembangan fitur ini adalah menyediakan mekanisme check-out absensi yang fleksibel berdasarkan shift, integrasi transisi lembur yang mulus dan atomik, penutupan sesi otomatis bagi pekerja yang lupa check-out, serta penyediaan data monitoring aktivitas lembur yang transparan bagi administrator.

---

## 2. Batasan Ruang Lingkup (Scope & Non-Goals)

Untuk menjaga fokus implementasi, efisiensi arsitektur, dan kepatuhan terhadap rancangan sistem Vorce, batasan ruang lingkup ditetapkan secara tegas sebagai berikut:

### 2.1 In-Scope (Termasuk dalam Pengembangan)

- **Pencatatan Kedatangan Lebih Awal (*Early Arrival*):** Menghitung dan mencatat selisih menit kedatangan sebelum jam shift resmi dimulai secara terpisah tanpa memperlakukannya sebagai lembur.
- **Pilihan Check-out pada Akhir Shift:** Antarmuka pekerja menyediakan dua opsi saat shift berakhir:
  1. *Selesaikan Shift:* Check-out reguler biasa.
  2. *Mulai Lembur:* Transisi langsung dari absensi reguler ke sesi overtime.
- **Atomic Transition Absensi ke Overtime:** Verifikasi Face ID tunggal yang secara atomik menutup absensi reguler dan membuka sesi lembur baru dengan timestamp yang sama.
- **Pencatatan Sesi Overtime:**
  - Check-out lembur mandiri menggunakan Face ID kapan saja.
  - Perhitungan dua nilai durasi terpisah: **Durasi Aktual** (*actual duration*) dan **Durasi Diakui** (*recognized duration*).
  - Pembatasan (*capping*) durasi yang diakui maksimal **180 menit (3 jam)**.
  - Sesi lembur tetap dapat berjalan hingga 360 menit (6 jam) tanpa auto-close sebelum batas 6 jam tercapai.
- **Automatic Check-out (Scheduler):**
  - *Regular Attendance:* Otomatis ditutup setelah **6 jam dari jam berakhirnya shift resmi** (*scheduled shift end*).
  - *Overtime Session:* Otomatis ditutup setelah **6 jam (360 menit) dari waktu mulai lembur**.
  - Status penutupan otomatis ditandai sebagai `ForgotCheckout` dengan metode `Automatic`.
- **Admin Monitoring:**
  - Menampilkan daftar pekerja yang sedang aktif lembur (*InProgress*).
  - Menampilkan riwayat lembur per karyawan dan per perusahaan.
  - Rekapitulasi durasi aktual vs durasi diakui dan metode check-out.
  - Query langsung dari klien admin ke Firestore untuk efisiensi beban backend.

### 2.2 Non-Goals (TIDAK Termasuk dalam Pengembangan)

> [!IMPORTANT]
> Fitur-fitur berikut secara eksplisit **DITIADAKAN** dan **TIDAK BOLEH** diimplementasikan pada fase ini:
> - **Tidak ada Pengajuan Lembur (*Overtime Request*):** Karyawan tidak perlu mengisi formulir izin lembur sebelum mulai.
> - **Tidak ada Persetujuan Atasan (*Manager/Admin Approval*):** Sesi lembur langsung aktif begitu pekerja melakukan transisi Face ID.
> - **Tidak ada Verifikasi/Validasi Mandor Pasca-Lembur:** Admin hanya memantau, tidak ada tombol approve/reject lembur.
> - **Tidak ada Integrasi Payroll / Perhitungan Upah Lembur:** Sistem tidak menghitung nominal uang lembur, tarif per jam, uang makan, atau integrasi slip gaji.
> - **Tidak ada Sistem Penggajian Mandiri:** Data lembur hanya menghasilkan metrik durasi waktu (menit/jam), bukan nilai finansial rupiah.

---

## 3. Functional Requirements (FR)

### FR-01: Pencatatan Check-in & Early/Late Arrival
- **Deskripsi:** Saat pekerja melakukan check-in melalui `POST /api/absensi`, sistem memvalidasi shift aktif dan menghitung selisih waktu terhadap jam mulai shift.
- **Aturan Waktu:**
  - Jika check-in dilakukan sebelum `shift.startTime`, sistem mencatat selisih menit sebagai `earlyArrivalMinutes` (dan label display teks `kedatanganAwal`). Kedatangan lebih awal ini **bukan** lembur.
  - Jika check-in dilakukan setelah `shift.startTime + shift.lateTolerance`, sistem mencatat selisih menit sebagai keterlambatan (`telat`).
  - Dokumen absensi menyimpan `scheduledShiftStart` dan `scheduledShiftEnd` sebagai acuan pasti penghitungan auto-close.

### FR-02: Dua Opsi Check-out saat Shift Selesai
- **Deskripsi:** Ketika waktu jam kerja shift telah selesai, UI aplikasi Flutter menampilkan dialog/action sheet dengan dua opsi:
  1. **"Selesaikan Shift"**: Pekerja pulang biasa.
  2. **"Mulai Lembur"**: Pekerja melanjutkan pekerjaan di luar jam shift.
- **Opsi 1 (Selesaikan Shift):**
  - Mengambil foto wajah (Face ID) via perangkat.
  - Mengunggah foto ke Cloud Storage (R2) via endpoint berkas, memperoleh `idBerkasFoto`.
  - Memanggil `PUT /api/absensi/pulang`.
  - Status absensi berubah menjadi `checked-out` (atau `completed`).
  - Selesai tanpa membuat entitas lembur.
- **Opsi 2 (Mulai Lembur):**
  - Mengambil foto wajah (Face ID) satu kali.
  - Mengunggah foto ke Cloud Storage (R2), memperoleh `idBerkasFoto`.
  - Memanggil endpoint transisi `POST /api/absensi/transition-overtime`.
  - Sistem secara atomik menutup absensi reguler dan menerbitkan sesi lembur baru.

### FR-03: Atomic Transition (Check-out Reguler + Check-in Lembur)
- **Deskripsi:** Transisi dilakukan dalam satu transaksi Firestore (`runTransaction`) di backend.
- **Operasi Database:**
  1. Update dokumen `absensi` aktif:
     - `waktuCheckOut = now`
     - `status = "completed"`
     - `fotoCheckOut = photoURL`
     - `hasOvertime = true`
     - `overtimeId = newOvertimeDocId`
     - `overtimeStatus = "InProgress"`
  2. Insert dokumen baru pada koleksi `overtimes`:
     - `attendanceId = absensiId`
     - `startAt = now`
     - `startMethod = "face_id"`
     - `status = "InProgress"`
     - `fotoStart = photoURL`
     - `actualDurationMinutes = 0`
     - `recognizedDurationMinutes = 0`
- **Jaminan Konsistensi:** Jika salah satu langkah gagal, seluruh transaksi di-rollback.

### FR-04: Overtime Session Lifecycle & Duration Capping
- **Deskripsi:** Sesi lembur berlangsung mandiri sejak transisi hingga pekerja melakukan check-out lembur atau sistem menutupnya otomatis.
- **Aturan Durasi:**
  - Pekerja dapat check-out kapan saja via Face ID melalui endpoint `PUT /api/absensi/overtime/checkout`.
  - Durasi aktual dihitung dari `endAt - startAt` dalam satuan menit bulat.
  - Formula durasi diakui:
    $$\text{recognizedDurationMinutes} = \min(\text{actualDurationMinutes}, 180)$$
  - Baik durasi aktual maupun durasi diakui wajib disimpan secara terpisah dalam dokumen overtime.
  - Jika durasi aktual melebihi 180 menit (misal 240 menit), pekerja tetap bebas melanjutkan lembur dan melakukan Face ID check-out normal; durasi diakui tetap terkunci pada 180 menit.

### FR-05: Automatic Check-out untuk Absensi Reguler (Lupa Check-out)
- **Deskripsi:** Penanganan kondisi pekerja yang pulang tanpa melakukan check-out shift reguler.
- **Trigger:** Scheduler backend memeriksa absensi berstatus `checked-in` yang belum check-out.
- **Syarat Eksekusi:** Waktu server saat ini $\ge \text{scheduledShiftEnd} + 6\text{ jam}$ (360 menit).
- **Hasil:**
  - Status absensi diubah menjadi `ForgotCheckout`.
  - `checkoutMethod` diset menjadi `Automatic`.
  - `waktuCheckOut` diset ke cutoff waktu atau server time saat penutupan.
  - Tidak ada sesi lembur yang otomatis dibuat.

### FR-06: Automatic Check-out untuk Sesi Overtime (Lupa Check-out Lembur)
- **Deskripsi:** Penanganan kondisi pekerja yang lupa melakukan check-out sesi lembur.
- **Trigger:** Scheduler backend memeriksa sesi overtime berstatus `InProgress`.
- **Syarat Eksekusi:** Waktu server saat ini $\ge \text{startAt} + 6\text{ jam}$ (360 menit).
- **Hasil:**
  - Status overtime diubah menjadi `ForgotCheckout`.
  - `endMethod` diset menjadi `Automatic`.
  - `endAt = startAt + 360 menit` (atau server time penutupan).
  - `systemClosedAt = now`.
  - `actualDurationMinutes = 360`.
  - `recognizedDurationMinutes = 180` (karena $\min(360, 180) = 180$).
  - Dokumen induk absensi diperbarui `overtimeStatus = "ForgotCheckout"`.

### FR-07: Admin Monitoring Overtime & Absensi
- **Deskripsi:** Menyediakan kemampuan bagi admin perusahaan untuk memantau data kehadiran dan lembur.
- **Data yang Disediakan:**
  - Status lembur realtime (*InProgress*, *Completed*, *ForgotCheckout*).
  - Waktu mulai dan waktu selesai lembur.
  - Komparasi durasi aktual vs durasi yang diakui.
  - Metode check-out (Manual Face ID / Automatic Scheduler).
  - Riwayat lembur per karyawan dan filter rentang tanggal.

---

## 4. Non-Functional Requirements (NFR)

### NFR-01: Data Consistency & Atomicity
Operasi transisi lembur wajib menggunakan Firestore `Transaction`. Tidak boleh ada kondisi *split-brain* di mana absensi reguler berstatus `completed` namun dokumen lembur gagal terbentuk, atau dokumen lembur terbentuk namun absensi reguler masih `checked-in`.

### NFR-02: Server Timestamp Authoritative Source
Perangkat klien (smartphone pekerja) berpotensi mengalami ketidakakuratan jam atau manipulasi waktu manual. Oleh sebab itu, semua kalkulasi durasi, status telat, kedatangan awal, cutoff 6 jam, dan pembentukan data wajib mengacu pada waktu server (`admin.firestore.Timestamp.now()`).

### NFR-03: Idempotency & Concurrency Safety
Proses scheduler yang berjalan periodik (misal setiap 15 menit) harus bersifat idempoten. Jika pekerja melakukan manual check-out tepat bersamaan dengan eksekusi scheduler, transaksi database harus memverifikasi ulang status dokumen saat ini sebelum menulis status `ForgotCheckout`.

### NFR-04: Network Resilience & Duplicate Prevention
Klien mobile wajib menerapkan *debounce* dan status *loading lock* pada tombol submit. Jika terjadi gangguan jaringan saat transisi sedang diproses, backend harus mendeteksi apakah request tersebut duplikasi (misal memeriksa apakah absensi sudah memiliki `overtimeId`).

### NFR-05: Direct Firestore Query Pattern (Minimal API Footprint)
Sesuai arsitektur Vorce, backend API hanya digunakan untuk mutasi data sensitif (check-in, check-out, transisi, scheduler). Operasi pembacaan data monitoring oleh frontend wajib memanfaatkan pembacaan langsung ke Firestore SDK dengan Firestore Security Rules yang membatasi hak akses berdasarkan role dan company ID.

---

## 5. Matriks Peran Pengguna (User Roles & Permissions)

| Tindakan | Karyawan (Staff) | Admin Perusahaan | Sistem Scheduler (Backend) |
|---|:---:|:---:|:---:|
| Check-in Absensi Reguler (Face ID) | ✅ (Milik sendiri) | ❌ | ❌ |
| Check-out "Selesaikan Shift" (Face ID) | ✅ (Milik sendiri) | ❌ | ❌ |
| Check-out "Mulai Lembur" (Face ID Transisi) | ✅ (Milik sendiri) | ❌ | ❌ |
| Check-out Selesai Lembur (Face ID) | ✅ (Milik sendiri) | ❌ | ❌ |
| Automatic Check-out Absensi Reguler | ❌ | ❌ | ✅ |
| Automatic Check-out Overtime | ❌ | ❌ | ✅ |
| Baca Riwayat Absensi & Lembur Sendiri | ✅ (Direct Firestore) | ✅ | ✅ |
| Baca Monitoring Absensi & Lembur Semua Karyawan | ❌ (Forbidden) | ✅ (Direct Firestore) | ✅ |
| Approval / Reject Lembur | ❌ (Non-Goal) | ❌ (Non-Goal) | ❌ (Non-Goal) |

