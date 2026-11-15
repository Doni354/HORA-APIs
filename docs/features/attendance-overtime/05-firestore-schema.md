# 05. Firestore Schema & Security Rules Specification

> **Fokus Dokumen:** Desain skema data Firestore, perbandingan opsi struktur koleksi, definisi detail tipe field, indeks komposit, dan aturan keamanan (Firestore Security Rules).

---

## 1. Evaluasi Struktur Koleksi Firestore

Berdasarkan instruksi perancangan, terdapat dua pendekatan utama dalam meletakkan data sesi lembur (*overtime*):

### Opsi A: Nested Subcollection di Bawah Absensi
`companies/{companyId}/absensi/{attendanceId}/overtime/{overtimeId}`

- **Kelebihan:**
  - Secara hirarkis sangat erat: lembur secara fisik berada di bawah record absensi reguler induknya.
  - Sangat mudah dipahami secara relasional (1 absensi memiliki 0 atau 1 overtime).
- **Kekurangan:**
  - **Query monitoring admin menjadi rumit:** Jika admin ingin melihat "Siapa saja karyawan di perusahaan ini yang sedang lembur detik ini?", admin terpaksa menggunakan `collectionGroup("overtime")` atau membaca seluruh dokumen absensi lalu men-fetch subkoleksi masing-masing (masalah $N+1$ query).
  - `collectionGroup` membutuhkan konfigurasi index global tambahan dan memperumit pembatasan hak akses berbasis tenant `companyId`.
  - Tidak sesuai dengan pola struktur koleksi Vorce yang ada saat ini.

### Opsi B: Flat Subcollection di Bawah Company (Direkomendasikan)
`companies/{companyId}/overtimes/{overtimeId}`

- **Kelebihan:**
  - **Konsisten dengan Konvensi Eksisting Vorce:** Semua modul di Vorce berkedudukan sebagai 1-level subcollection langsung di bawah company:
    - `companies/{id}/absensi`
    - `companies/{id}/tasks`
    - `companies/{id}/files`
    - `companies/{id}/leaves`
    - `companies/{id}/employees`
    - `companies/{id}/schedules`
  - **Sangat Efisien untuk Direct Query:** Admin dapat langsung melakukan query atau realtime listener ke `companies/{companyId}/overtimes.where("status", "==", "InProgress")` tanpa `collectionGroup`.
  - Karyawan dapat memantau lembur aktifnya sendiri dengan query langsung `where("idKaryawan", "==", myEmail).where("status", "==", "InProgress")`.
  - Dokumen induk absensi tetap menyimpan referensi `hasOvertime: true`, `overtimeId: "..."`, dan `overtimeStatus: "..."` (denormalized reference) untuk relasi cepat.
- **Kekurangan:**
  - Membutuhkan penulisan referensi relasi dua arah (`attendanceId` di overtime doc, dan `overtimeId` di absensi doc). Namun hal ini dijamin aman oleh transaksi atomik backend.

> [!TIP]
> **Keputusan Arsitektur:** Vorce mengadopsi **Opsi B (Flat Subcollection `companies/{companyId}/overtimes`)** demi konsistensi arsitektur, kemudahan query realtime admin, dan eliminasi kompleksitas `collectionGroup`.

---

## 2. Skema Dokumen Firestore

### 2.1 Dokumen Absensi Reguler (Dimodifikasi)
**Path:** `companies/{companyId}/absensi/{attendanceId}`

```typescript
interface AttendanceDocument {
  // --- Identitas & Relasi ---
  idKaryawan: string;                 // Email / UID Karyawan (contoh: "budi@example.com")
  namaKaryawan: string;               // Nama lengkap karyawan
  idPerusahaan: string;               // ID Perusahaan (contoh: "comp_abc123")
  namaPerusahaan: string;             // Nama legal perusahaan
  
  // --- Shift & Jadwal ---
  shift: string;                      // Nama shift (contoh: "Shift Pagi")
  shiftId: string | null;             // ID dokumen master shift (jika Mode A)
  scheduleId: string;                 // ID dokumen jadwal schedule aktif
  scheduledShiftStart: Timestamp;     // [BARU] Waktu mulai shift terjadwal (UTC)
  scheduledShiftEnd: Timestamp;       // [BARU] Waktu selesai shift terjadwal (UTC)
  
  // --- Ketepatan Waktu Check-In ---
  tanggal: Timestamp;                 // Waktu check-in (tanggal record)
  waktuCheckIn: Timestamp;            // Timestamp server saat check-in
  telat: string | null;               // "X menit" jika terlambat, null jika on-time
  isEarly: boolean;                   // [BARU] true jika datang sebelum shift mulai
  earlyArrivalMinutes: number;        // [BARU] Menit kedatangan awal (0 jika tidak awal)
  kedatanganAwal: string | null;      // [BARU] Label teks e.g. "60 menit" (opsional display)
  
  // --- Lokasi & Bukti Check-In ---
  alamatLatitude: number;             // GPS Latitude check-in
  alamatLongtitude: number;            // GPS Longitude check-in (mengikuti penamaan eksisting)
  alamatLoc: string;                  // Alamat teks geocoding check-in
  fotoCheckIn: string;                // Public URL foto check-in dari R2 (cdn.vorce.id)
  
  // --- Check-Out Data ---
  waktuCheckOut: Timestamp | null;    // Timestamp server saat check-out (null jika masih in-progress)
  latitudeCheckOut: number | null;    // GPS Latitude check-out
  longtitudeCheckOut: number | null;   // GPS Longitude check-out
  alamatLocCheckOut: string | null;   // Alamat teks geocoding check-out
  fotoCheckOut: string | null;        // Public URL foto check-out dari R2
  durasi: string | null;              // Total jam kerja reguler desimal (e.g. "8.00")
  
  // --- Status & Lifecycle ---
  status: "checked-in" | "completed" | "ForgotCheckout"; // Status absensi reguler
  checkoutMethod: "Manual" | "TransitionToOvertime" | "Automatic" | null; // [BARU]
  autoCheckoutCutoff: Timestamp;      // [BARU] Batas waktu auto-close = scheduledShiftEnd + 6 jam (Untuk zero-cost targeted scheduler query)
  zone: string;                       // Zona waktu (default: "Asia/Jakarta")
  systemClosedAt: Timestamp | null;   // [BARU] Timestamp jika ditutup oleh Cloud Scheduler
  
  // --- Relasi Overtime ---
  hasOvertime: boolean;               // [BARU] true jika pekerja lanjut lembur
  overtimeId: string | null;          // [BARU] ID dokumen sesi overtime terkait
  overtimeStatus: "InProgress" | "Completed" | "ForgotCheckout" | null; // [BARU]
  overtimeRecognizedMinutes: number | null; // [BARU] Durasi lembur diakui (denormalized)
  
  // --- Metadata Audit ---
  createdAt: Timestamp;               // Waktu pembuatan dokumen
  updatedAt: Timestamp;               // Waktu modifikasi terakhir dokumen
}
```

---

### 2.2 Dokumen Sesi Overtime (Baru)
**Path:** `companies/{companyId}/overtimes/{overtimeId}`

```typescript
interface OvertimeDocument {
  // --- Identitas & Relasi ---
  companyId: string;                  // ID Perusahaan (tenant partition)
  attendanceId: string;               // Referensi dokumen absensi reguler induk
  idKaryawan: string;                 // Email / UID Karyawan
  namaKaryawan: string;               // Nama lengkap karyawan
  shiftName: string;                  // Nama shift kerja yang mendahului lembur
  scheduledShiftEnd: Timestamp | null;// Waktu shift berakhir yang memicu lembur
  
  // --- Waktu Sesi Lembur ---
  startAt: Timestamp;                 // Timestamp server saat lembur dimulai
  endAt: Timestamp | null;            // Timestamp server saat lembur selesai (null jika aktif)
  autoCheckoutCutoff: Timestamp;      // [BARU] Batas waktu auto-close = startAt + 6 jam (360 menit)
  systemClosedAt: Timestamp | null;   // Diisi timestamp jika ditutup oleh Scheduler
  
  // --- Metode Pelaksanaan ---
  startMethod: "face_id";             // Metode mulai (selalu face_id via transisi)
  endMethod: "face_id" | "Automatic" | null; // Metode selesai
  
  // --- Status & Durasi ---
  status: "InProgress" | "Completed" | "ForgotCheckout";
  actualDurationMinutes: number;      // Durasi nyata = round((endAt - startAt) / 60000)
  recognizedDurationMinutes: number;  // Durasi diakui = min(actualDurationMinutes, 180)
  maxDurationMinutes: 180;            // Batas maksimal durasi diakui (statis: 180)
  autoCheckoutAfterMinutes: 360;      // Batas maksimal penutupan otomatis (statis: 360)
  
  // --- Lokasi & Bukti Lembur ---
  fotoStart: string;                  // URL foto Face ID transisi (sama dgn fotoCheckOut reguler)
  fotoEnd: string | null;             // URL foto Face ID saat check-out lembur
  latitudeStart: number;              // Koordinat lat saat mulai lembur
  longtitudeStart: number;             // Koordinat lng saat mulai lembur
  alamatLocStart: string;             // Alamat teks saat mulai lembur
  latitudeEnd: number | null;         // Koordinat lat saat selesai lembur
  longtitudeEnd: number | null;        // Koordinat lng saat selesai lembur
  alamatLocEnd: string | null;        // Alamat teks saat selesai lembur
  
  // --- Metadata ---
  zone: string;                       // Zona waktu (contoh: "Asia/Jakarta")
  createdAt: Timestamp;               // Server timestamp saat dibuat
  updatedAt: Timestamp;               // Server timestamp saat diperbarui
}
```

---

## 3. Kebutuhan Indeks Komposit Firestore (`firestore.indexes.json`)

Agar kueri frontend dan scheduler dapat berjalan optimal tanpa error `FAILED_PRECONDITION: The query requires an index`, indeks berikut wajib didaftarkan:

```json
{
  "indexes": [
    {
      "collectionGroup": "absensi",
      "queryScope": "COLLECTION_GROUP",
      "fields": [
        { "fieldPath": "status", "order": "ASCENDING" },
        { "fieldPath": "autoCheckoutCutoff", "order": "ASCENDING" }
      ]
    },
    {
      "collectionGroup": "overtimes",
      "queryScope": "COLLECTION_GROUP",
      "fields": [
        { "fieldPath": "status", "order": "ASCENDING" },
        { "fieldPath": "autoCheckoutCutoff", "order": "ASCENDING" }
      ]
    },
    {
      "collectionGroup": "absensi",
      "queryScope": "COLLECTION",
      "fields": [
        { "fieldPath": "idKaryawan", "order": "ASCENDING" },
        { "fieldPath": "tanggal", "order": "DESCENDING" }
      ]
    },
    {
      "collectionGroup": "absensi",
      "queryScope": "COLLECTION",
      "fields": [
        { "fieldPath": "status", "order": "ASCENDING" },
        { "fieldPath": "scheduledShiftEnd", "order": "ASCENDING" }
      ]
    },
    {
      "collectionGroup": "overtimes",
      "queryScope": "COLLECTION",
      "fields": [
        { "fieldPath": "status", "order": "ASCENDING" },
        { "fieldPath": "startAt", "order": "ASCENDING" }
      ]
    },
    {
      "collectionGroup": "overtimes",
      "queryScope": "COLLECTION",
      "fields": [
        { "fieldPath": "idKaryawan", "order": "ASCENDING" },
        { "fieldPath": "startAt", "order": "DESCENDING" }
      ]
    },
    {
      "collectionGroup": "overtimes",
      "queryScope": "COLLECTION",
      "fields": [
        { "fieldPath": "startAt", "order": "DESCENDING" }
      ]
    }
  ],
  "fieldOverrides": []
}
```

---

## 4. Firestore Security Rules

Aturan keamanan menjamin data terlindungi, mencegah manipulasi durasi dari perangkat klien, dan mematuhi prinsip *Direct Firestore Read*:

```javascript
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {

    // Helper functions
    function isAuthenticated() {
      return request.auth != null;
    }
    
    function getUserEmail() {
      return request.auth.token.email;
    }
    
    function isCompanyMember(companyId) {
      return isAuthenticated() && 
        exists(/databases/$(database)/documents/companies/$(companyId)/employees/$(getUserEmail()));
    }
    
    function isCompanyAdmin(companyId) {
      return isAuthenticated() && 
        get(/databases/$(database)/documents/companies/$(companyId)/employees/$(getUserEmail())).data.role == "admin";
    }

    // -------------------------------------------------------------
    // KOLEKSI: companies/{companyId}/absensi/{attendanceId}
    // -------------------------------------------------------------
    match /companies/{companyId}/absensi/{attendanceId} {
      // Karyawan hanya boleh membaca absensi miliknya sendiri
      // Admin perusahaan boleh membaca semua absensi karyawan
      allow read: if isCompanyAdmin(companyId) || 
        (isCompanyMember(companyId) && resource.data.idKaryawan == getUserEmail());

      // SELURUH MUTASI (Create, Update, Delete) DITOLAK UNTUK CLIENT SDK
      // Semua penulisan wajib melalui Backend Cloud Functions (Admin SDK bypass rules)
      allow write: if false;
    }

    // -------------------------------------------------------------
    // KOLEKSI: companies/{companyId}/overtimes/{overtimeId}
    // -------------------------------------------------------------
    match /companies/{companyId}/overtimes/{overtimeId} {
      // Karyawan hanya boleh membaca record lemburnya sendiri
      // Admin perusahaan boleh membaca seluruh aktivitas lembur
      allow read: if isCompanyAdmin(companyId) || 
        (isCompanyMember(companyId) && resource.data.idKaryawan == getUserEmail());

      // SELURUH MUTASI DITOLAK UNTUK CLIENT SDK
      // Menjamin durasi tidak bisa dipalsukan oleh klien mobile
      allow write: if false;
    }
  }
}
```

### Penjelasan Desain Keamanan:
- **`allow write: if false`**: Menjamin bahwa integritas waktu, Face ID link, dan durasi lembur tidak dapat di-bypass oleh klien manapun menggunakan SDK Firestore langsung. Klien wajib memanggil API backend yang memiliki validasi bisnis dan server timestamp.
- **`allow read`**: Memungkinkan Flutter dan Web Admin melakukan query dan streaming realtime tanpa harus membebani backend dengan endpoint GET tambahan.

