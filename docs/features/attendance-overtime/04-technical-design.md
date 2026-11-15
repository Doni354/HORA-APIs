# 04. Technical Design — Attendance & Overtime Architecture

> **Fokus Dokumen:** Arsitektur teknis backend, desain transaksi atomik Firestore, integrasi pipeline Face ID, konfigurasi Cloud Scheduler Gen2, penanganan konkurensi, dan idempotensi sistem.

---

## 1. Arsitektur Sistem Menyeluruh

Sistem Attendance & Overtime dibangun di atas ekosistem Firebase Serverless yang sudah terpasang di Vorce:

```text
┌────────────────────────────────────────────────────────────────────────┐
│                        KLIEN (FLUTTER / WEB)                           │
│  - On-Device Face ID Verification (Google ML Kit / Biometrics)        │
│  - Direct Firestore Listener (Realtime Monitoring & History)           │
│  - HTTP Client (Operasi Write: Check-in, Transition, Checkout)        │
└──────────────────┬─────────────────────────────────┬───────────────────┘
                   │ Direct Firestore Read           │ HTTPS REST API
                   ▼                                 ▼
┌──────────────────────────────────────┐  ┌──────────────────────────────┐
│            CLOUD FIRESTORE           │  │   CLOUD FUNCTIONS GEN2 (API) │
│  - companies/{id}/absensi            │  │   Region: asia-southeast2    │
│  - companies/{id}/overtimes          │  │   Runtime: Node.js 18/20     │
│  - companies/{id}/schedules          │  │   - routes/absensi.js        │
│  - companies/{id}/files              │  │   - helper/shiftSchedule.js  │
└──────────────────▲───────────────────┘  └──────────────┬───────────────┘
                   │                                     │
                   │ Transaction Mutate                  │ Presign / Verify
                   │                                     ▼
┌──────────────────┴───────────────────┐  ┌──────────────────────────────┐
│      CLOUD SCHEDULER (GEN2 CRON)     │  │       CLOUDFLARE R2          │
│  - onSchedule ("*/15 * * * *")       │  │   - Bucket: "vorce"          │
│  - Auto-close Attendance (>6h shift) │  │   - CDN: cdn.vorce.id        │
│  - Auto-close Overtime (>6h start)   │  │   - Swafoto Face ID bukti    │
└──────────────────────────────────────┘  └──────────────────────────────┘
```

---

## 2. Desain Transaksi Atomik (Atomic Transition Engine)

Tantangan utama pada fitur ini adalah memastikan bahwa transisi dari kehadiran reguler ke sesi lembur bersifat **ACID (Atomic, Consistent, Isolated, Durable)**.

### 2.1 Problem Statement: Resiko Inkonsistensi Non-Atomik

Jika operasi dilakukan dengan dua panggilan update berturutan tanpa transaksi:
1. `absensi.update({ status: 'completed' })` berhasil.
2. Jaringan terputus / server crash sebelum `overtimes.add()` tereksekusi.
3. **Akibat fatal:** Pekerja sudah dianggap pulang dari absensi reguler, namun sesi lembur tidak pernah tercipta (*Orphaned Completed Attendance*). Pekerja tidak bisa mengulang Face ID karena absensi reguler sudah tertutup.

### 2.2 Solusi Teknis: Firestore `runTransaction`

Diimplementasikan pada handler `POST /api/absensi/transition-overtime`:

```javascript
// Konseptual Implementasi Transaksi Atomik
await db.runTransaction(async (transaction) => {
  const attendanceRef = db
    .collection("companies")
    .doc(companyId)
    .collection("absensi")
    .doc(attendanceId);

  const attendanceDoc = await transaction.get(attendanceRef);

  if (!attendanceDoc.exists) {
    throw new Error("ATTENDANCE_NOT_FOUND");
  }

  const attData = attendanceDoc.data();

  // Validasi Prasyarat Mutlak
  if (attData.status !== "checked-in") {
    throw new Error("INVALID_ATTENDANCE_STATUS"); // Sudah pernah checkout
  }
  if (attData.hasOvertime === true) {
    throw new Error("OVERTIME_ALREADY_EXISTS");
  }

  // Siapkan Dokumen Baru Overtime
  const overtimeRef = db
    .collection("companies")
    .doc(companyId)
    .collection("overtimes")
    .doc(); // Auto-generated ID

  const now = admin.firestore.Timestamp.now();

  // Hitung durasi absensi reguler
  const checkInDate = attData.waktuCheckIn.toDate();
  const durationMs = now.toDate() - checkInDate;
  const durationHours = (durationMs / (1000 * 60 * 60)).toFixed(2);

  // 1. Tulis perubahan pada Absensi Reguler
  transaction.update(attendanceRef, {
    waktuCheckOut: now,
    fotoCheckOut: photoURL,
    latitudeCheckOut: latitude,
    longtitudeCheckOut: longtitude,
    alamatLocCheckOut: alamat,
    durasi: durationHours,
    status: "completed",
    checkoutMethod: "TransitionToOvertime",
    hasOvertime: true,
    overtimeId: overtimeRef.id,
    overtimeStatus: "InProgress",
    updatedAt: now,
  });

  // 2. Tulis dokumen Overtime Baru
  transaction.set(overtimeRef, {
    companyId: companyId,
    attendanceId: attendanceId,
    idKaryawan: attData.idKaryawan,
    namaKaryawan: attData.namaKaryawan,
    shiftName: attData.shift || "Regular Shift",
    scheduledShiftEnd: attData.scheduledShiftEnd || null,
    startAt: now,
    endAt: null,
    systemClosedAt: null,
    startMethod: "face_id",
    endMethod: null,
    status: "InProgress",
    actualDurationMinutes: 0,
    recognizedDurationMinutes: 0,
    maxDurationMinutes: 180,
    autoCheckoutAfterMinutes: 360,
    fotoStart: photoURL,
    fotoEnd: null,
    latitudeStart: latitude,
    longtitudeStart: longtitude,
    alamatLocStart: alamat,
    latitudeEnd: null,
    longtitudeEnd: null,
    alamatLocEnd: null,
    zone: zone,
    createdAt: now,
    updatedAt: now,
  });

  return { overtimeId: overtimeRef.id, startAt: now };
});
```

### 2.3 Keuntungan Arsitektural:
- **Zero Orphaned State:** Kedua penulisan terjadi atau keduanya batal sama sekali.
- **Optimistic Concurrency Control:** Jika ada dua request serentak dari perangkat yang sama (double click / replay attack), transaksi Firestore akan mendeteksi perubahan versi dokumen dan membatalkan request kedua (`INVALID_ATTENDANCE_STATUS`).

---

## 3. Pipeline Verifikasi Wajah (Face ID) & Storage

Berdasarkan audit codebase Vorce, Face ID **tidak** diproses via model machine learning di server Node.js. 

### Alur Pipeline Aktual:

```text
1. [Mobile Client]   Karyawan memindai wajah di kamera Flutter (On-device Face Matching).
2. [Upload Storage]  Foto bukti dikompres & diunggah ke Cloudflare R2 bucket 'vorce'.
                     Endpoint berkas menghasilkan metadata di:
                     companies/{idCompany}/files/{idBerkasFoto}
3. [Token Passing]   Klien memanggil API absensi dengan menyertakan `idBerkasFoto`.
4. [Backend Link]    Backend membaca collection 'files' untuk memverifikasi URL publik (cdn.vorce.id).
5. [Doc Persistence] URL permanen disimpan pada `fotoCheckIn`, `fotoCheckOut`, atau `fotoStart`.
```

Pipeline ini sangat efisien karena:
- Tidak membebani CPU Cloud Functions dengan inferensi citra.
- Menggunakan CDN Cloudflare R2 dengan latensi sangat rendah di Indonesia.
- Rekam jejak swafoto tersimpan abadi sebagai bukti autentik kehadiran untuk keperluan audit HR.

---

## 4. Analisis & Desain Auto-Checkout: FE vs BE vs Hybrid (Cost & Reliability Assessment)

Pekerja yang lupa melakukan check-out membutuhkan mekanisme penutupan otomatis (*Forgotten Checkout*). Diperlukan evaluasi mendalam mengenai trade-off antara eksekusi di sisi Frontend (HP) vs Backend Scheduler (Cloud Functions).

### 4.1 Evaluasi Pendekatan 1: Pure Frontend (Klien HP)
Dalam pendekatan ini, aplikasi di ponsel pekerja bertugas menjalankan timer atau mendeteksi saat 6 jam terlampaui lalu menembak API/Firestore untuk auto-checkout.

- **Kelebihan:** 
  - Tidak ada cron job berkala di backend.
- **Keterbatasan Fatal Arsitektural (OS Mobile Limitations):**
  1. **iOS Background Execution & App Suspended:** Sistem operasi iOS (Apple) secara ketat mematikan (*kill/suspend*) proses latar belakang aplikasi pihak ketiga dalam hitungan 30 detik setelah aplikasi di-minimize atau layar dikunci. Tidak ada aplikasi yang diizinkan menjalankan kode timer selama 6 jam di background tanpa persistent background location atau VOIP.
  2. **Android Doze Mode & Battery Optimization:** Android menempatkan aplikasi ke mode *Deep Sleep (Doze)* saat ponsel diam. Alarm dan job background ditunda hingga ponsel dicolok charger atau layar dinyalakan.
  3. **Ponsel Mati / Baterai Habis:** Jika baterai ponsel pekerja habis saat perjalanan pulang atau pekerja mematikan ponsel sebelum tidur, timer lokal mati total.
  4. **Ponsel Offline / Mode Pesawat:** Jika pekerja mematikan koneksi internet di rumah, HP tidak bisa mengirim sinyal ke server.
  5. **Kasus "Lazy Check" (Hanya Cek saat App Dibuka Lagi):**
     - Jika pekerja baru membuka aplikasi 3 hari kemudian (misal hari Jumat sore lupa checkout, baru buka Senin pagi), maka selama 3 hari penuh di dashboard monitoring Admin, pekerja tersebut tercatat "Masuk / Masih Lembur".
     - Rekap harian admin pada Jumat malam menjadi rusak.
     - Jika pekerja sakit/cuti di hari berikutnya, sesi absensi menggantung tanpa batas waktu.

### 4.2 Evaluasi Pendekatan 2: Naive Backend Polling (Anti-Pattern)
Jika backend scheduler melakukan looping ke seluruh company $\rightarrow$ looping ke seluruh karyawan $\rightarrow$ fetch shift $\rightarrow$ fetch absensi:
- **Biaya Membengkak:** Ribuan dokumen dibaca setiap kali cron berjalan.
- Polling jenis ini sangat boros biaya dan **TIDAK DIGUNAKAN** di Vorce.

### 4.3 Solusi Terbaik: Cost-Optimized Targeted BE Scheduler + FE Lazy Sync (Hybrid)

Vorce menerapkan solusi **Targeted Query** berbasis Firestore Index yang menjamin biaya server mendekati **Rp 0 (masuk dalam Free Tier Google Cloud)**:

#### Mekanisme Targeted Query (Zero-Wasted Reads):
1. Saat check-in berhasil dibuat, backend langsung menghitung dan menyimpan field:
   `autoCheckoutCutoff: Timestamp` ($\text{scheduledShiftEnd} + 6\text{ jam}$).
2. Saat lembur dimulai, dokumen overtime menyimpan field:
   `autoCheckoutCutoff: Timestamp` ($\text{startAt} + 6\text{ jam}$).
3. Scheduler Cloud Functions **TIDAK PERNAH MELAKUKAN LOOPING COMPANY ATAU USER**. Scheduler hanya mengeksekusi satu kueri terarah:
   ```javascript
   // Query langsung dokumen yang BENAR-BENAR KEDALUWARSA
   const expiredOvertimes = await db.collectionGroup("overtimes")
     .where("status", "==", "InProgress")
     .where("autoCheckoutCutoff", "<=", now)
     .limit(50)
     .get();
   ```
4. **Analisis Biaya Riil (Cost Breakdown):**
   - Di Google Cloud Firestore: Kueri yang menghasilkan 0 dokumen hanya dihitung **1 Document Read**!
   - Jika scheduler dijalankan **1 jam sekali** (`0 * * * *`) = 24 kali per hari.
   - Total konsumsi Firestore: $24 \text{ kueri} \times 2 \text{ koleksi} = \mathbf{48\text{ reads/hari}}$ ($\approx 1.440\text{ reads/bulan}$).
   - **Batas Kuota Gratis Firestore:** **50.000 reads per HARI**.
   - **Kesimpulan Biaya:** Beban 48 reads/hari hanya memakan **0,09% dari jatah gratis**. Biaya database adalah **\$0 (GRATIS)**.
   - Cloud Functions Invocations: $24 \times 30 = 720\text{ invocations/bulan}$ (Kuota gratis Google Cloud adalah **2.000.000 invocations/bulan** $\rightarrow$ **\$0 GRATIS**).

#### Kolaborasi FE (Lazy Fallback):
- Klien Flutter tetap menyematkan pengecekan lokal: saat aplikasi dibuka/resume, jika absensi aktif lokal sudah melewati cutoff 6 jam, Flutter menampilkan dialog informatif bahwa sesi telah ditutup oleh sistem.

---

## 5. Spesifikasi Teknis Cloud Scheduler Gen2

- **Fungsi:** `scheduledAttendanceAutoCheckout`
- **Tipe:** Cloud Functions Gen2 Scheduled Function (`firebase-functions/v2/scheduler`)
- **Region:** `asia-southeast2` (Jakarta)
- **Frekuensi:** **Setiap 1 Jam** (`0 * * * *`) atau 2 kali sehari pada jam pergantian operasional (cukup fleksibel dan sangat hemat kuota).
- **Memory / Timeout:** 256MiB / 60 detik (Sangat ringan).

### 4.2 Logika Pemrosesan Terpisah

Fungsi scheduler memproses dua fase secara berurutan:

#### Fase A: Penutupan Otomatis Absensi Reguler (6 Jam Pasca Shift)
1. **Query Kriteria:**
   Mencari dokumen pada seluruh company di mana:
   - `status == "checked-in"`
   - `scheduledShiftEnd != null`
2. **Kondisi Evaluasi:**
   $$\text{now} \ge \text{scheduledShiftEnd} + 6\text{ jam (21.600.000 ms)}$$
3. **Eksekusi:**
   Menggunakan `runTransaction` per dokumen:
   - Cek ulang status `checked-in`.
   - Update `status = "ForgotCheckout"`.
   - Update `checkoutMethod = "Automatic"`.
   - Update `waktuCheckOut = scheduledShiftEnd + 6 jam` (atau `now`).
   - Update `systemClosedAt = now`.
   - Hitung durasi kerja standar dan simpan ke `durasi`.

#### Fase B: Penutupan Otomatis Overtime (6 Jam Pasca Mulai Lembur)
1. **Query Kriteria:**
   Mencari dokumen pada koleksi `overtimes` di mana:
   - `status == "InProgress"`
2. **Kondisi Evaluasi:**
   $$\text{now} \ge \text{startAt} + 6\text{ jam (360 menit)}$$
3. **Eksekusi:**
   Menggunakan `runTransaction`:
   - Cek ulang status `InProgress`.
   - Update `status = "ForgotCheckout"`.
   - Update `endMethod = "Automatic"`.
   - Update `endAt = startAt + 360 menit`.
   - Update `systemClosedAt = now`.
   - Set `actualDurationMinutes = 360`.
   - Set `recognizedDurationMinutes = 180` (karena $\min(360, 180) = 180$).
   - Sinkronisasi ke parent absensi: `overtimeStatus = "ForgotCheckout"`, `overtimeRecognizedMinutes = 180`.

### 4.3 Penanganan Race Condition antara Manual vs Auto Check-out

Misalkan seorang pekerja melakukan manual checkout tepat saat scheduler sedang berjalan:
- Transaksi Firestore memastikan bahwa jika manual checkout membaca dokumen terlebih dahulu dan mengubah status menjadi `Completed`, maka saat transaksi scheduler mencoba menulis, transaksi scheduler akan mendeteksi bahwa status bukan lagi `InProgress`, sehingga scheduler membatalkan mutasi secara aman (*no-op*).

---

## 5. Timezone & Pergantian Hari (Midnight Shift Handling)

Perusahaan di Indonesia dapat beroperasi di zona WIB (`Asia/Jakarta`), WITA (`Asia/Makassar`), atau WIT (`Asia/Jayapura`). Selain itu, terdapat shift malam (contoh: 22:00 s/d 06:00 keesokan harinya).

### Aturan Perhitungan Waktu:
1. **Penyimpanan Tanggal Mulai & Selesai Shift:**
   Saat check-in, backend menghitung jam tanggal kalender lokal shift menggunakan fungsi `toLocaleDateString("en-CA", { timeZone: zone })`.
   - Jika jam `endTime` < `startTime` (shift lintas malam, e.g. 22:00 - 06:00), tanggal akhir shift diset menjadi $\text{tanggal} + 1\text{ hari}$.
2. **Penyimpanan Nilai UTC:**
   `scheduledShiftStart` dan `scheduledShiftEnd` disimpan ke Firestore sebagai objek `admin.firestore.Timestamp` murni (UTC epoch).
3. **Perbandingan Universal:**
   Dengan menyimpan nilai UTC Timestamp, perhitungan jeda 6 jam dilakukan secara aritmetika epoch milidetik:
   ```javascript
   const cutoffTimeMs = scheduledShiftEnd.toMillis() + (6 * 60 * 60 * 1000);
   if (now.toMillis() >= cutoffTimeMs) {
     // Trigger Auto-Close
   }
   ```
   Hal ini menjamin sistem kebal terhadap anomali timezone lokal atau pergantian hari kalender.

---

## 6. Audit Trail & Logging Perusahaan

Setiap aksi kritis dicatat ke subkoleksi `companies/{companyId}/logs` menggunakan helper `logCompanyActivity`:

| Action Code | Pemicu | Deskripsi Log |
|---|---|---|
| `ATTENDANCE_CHECKIN` | `POST /api/absensi` | Karyawan [Nama] melakukan check-in (Shift [NamaShift]). Kedatangan: [Tepat Waktu / Telat X mnt / Awal Y mnt]. |
| `ATTENDANCE_CHECKOUT` | `PUT /api/absensi/pulang` | Karyawan [Nama] menyelesaikan shift reguler. |
| `OVERTIME_START` | `POST /api/absensi/transition-overtime` | Karyawan [Nama] memulai lembur setelah menyelesaikan shift [NamaShift]. |
| `OVERTIME_CHECKOUT` | `PUT /api/absensi/overtime/checkout` | Karyawan [Nama] menyelesaikan lembur. Durasi: [X] mnt (Diakui: [Y] mnt). |
| `AUTO_CHECKOUT_ATTENDANCE` | Cloud Scheduler | Sistem otomatis menutup absensi karyawan [Nama] (Lupa check-out 6 jam pasca shift). |
| `AUTO_CHECKOUT_OVERTIME` | Cloud Scheduler | Sistem otomatis menutup lembur karyawan [Nama] (Lupa check-out 6 jam pasca mulai). |

