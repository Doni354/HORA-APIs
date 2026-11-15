# 06. API Contract Specification — Attendance & Overtime

> **Prinsip Arsitektur:** Minimalkan GET API yang redundan. Operasi pembacaan data dilakukan secara langsung oleh Flutter/Web Admin melalui Firestore SDK yang terlindungi Security Rules. Backend API difokuskan eksklusif untuk mutasi sensitif yang membutuhkan verifikasi Face ID, kalkulasi bisnis server, dan operasi atomik.

---

## 1. Daftar Endpoint API Backend

| No | Method | Endpoint Path | Autentikasi | Peran Akses | Deskripsi Fungsi |
|---|---|---|---|---|---|
| 1 | `POST` | `/api/absensi` | ✅ Bearer | Karyawan | Check-in absensi reguler (Ditingkatkan dengan deteksi kedatangan awal & pencatatan shift end). |
| 2 | `PUT` | `/api/absensi/pulang` | ✅ Bearer | Karyawan | Check-out Opsi 1 ("Selesaikan Shift") tanpa membuat sesi lembur. |
| 3 | `POST` | `/api/absensi/transition-overtime` | ✅ Bearer | Karyawan | Check-out Opsi 2 ("Mulai Lembur"): Transisi atomik absensi reguler ke overtime dengan 1x Face ID. |
| 4 | `PUT` | `/api/absensi/overtime/checkout` | ✅ Bearer | Karyawan | Check-out mandiri sesi overtime menggunakan Face ID. |

---

## 2. Rincian Kontrak Endpoint

### 2.1 POST `/api/absensi` — Check-in Absensi Reguler (Enhanced)

Menangani check-in kehadiran harian karyawan. Menghitung status kedatangan awal (*early arrival*) dan keterlambatan (*lateness*), serta merekam batas akhir shift resmi (`scheduledShiftEnd`).

- **Method:** `POST`
- **Path:** `/api/absensi`
- **Headers:**
  ```http
  Authorization: Bearer <firebase_id_token>
  Content-Type: application/json
  ```
- **Request Body:**
  ```json
  {
    "IDKaryawan": "budi@example.com",
    "NamaKaryawan": "Budi Santoso",
    "AlamatLatitude": -6.208763,
    "AlamatLongtitude": 106.845599,
    "AlamatLoc": "Jl. Jenderal Sudirman Kav. 25, Jakarta Selatan",
    "IDPerusahaan": "comp_abc123",
    "NamaPerusahaan": "PT Vorce Indonesia Prima",
    "zone": "Asia/Jakarta",
    "idBerkasFoto": "file_doc_id_9981"
  }
  ```
- **Response Success (`200 OK`):**
  ```json
  {
    "success": true,
    "message": "Absensi Berhasil (Shift Pagi)",
    "data": {
      "id": "att_doc_xyz123",
      "shift": "Shift Pagi",
      "scheduledShiftStart": "2026-11-15T08:00:00.000Z",
      "scheduledShiftEnd": "2026-11-15T17:00:00.000Z",
      "isEarly": true,
      "earlyMinutes": 60,
      "isLate": false,
      "lateMinutes": 0,
      "fotoURL": "https://cdn.vorce.id/company_files/comp_abc123/face_checkin_01.jpg",
      "status": "checked-in"
    }
  }
  ```
- **Response Errors:**
  - `400 Bad Request`: Field wajib tidak lengkap atau sudah check-in hari ini (`"Sudah check in hari ini"`).
  - `403 Forbidden`: `NO_ACTIVE_SCHEDULE` (Tidak ada jadwal shift aktif untuk user pada hari ini).
  - `404 Not Found`: File foto tidak ditemukan di database perusahaan.
  - `409 Conflict`: `MULTIPLE_SHIFTS` (Jadwal ganda yang tidak dapat di-resolve otomatis).
- **Efek Samping Firestore:** Menulis dokumen baru ke `companies/{IDPerusahaan}/absensi/{attId}`.

---

### 2.2 PUT `/api/absensi/pulang` — Check-out Reguler (Opsi 1: Selesaikan Shift)

Dipanggil ketika pekerja menyelesaikan jam kerjanya dan memilih **"Selesaikan Shift"**.

- **Method:** `PUT`
- **Path:** `/api/absensi/pulang?id={attendanceId}`
- **Headers:**
  ```http
  Authorization: Bearer <firebase_id_token>
  Content-Type: application/json
  ```
- **Query Parameters:**
  - `id` (string, wajib): ID dokumen absensi aktif yang akan diselesaikan.
- **Request Body:**
  ```json
  {
    "IDPerusahaan": "comp_abc123",
    "LatitudePulang": -6.208812,
    "LongtitudePulang": 106.845621,
    "AlamatPulang": "Jl. Jenderal Sudirman Kav. 25, Jakarta Selatan",
    "idBerkasFoto": "file_doc_id_9985",
    "zone": "Asia/Jakarta"
  }
  ```
- **Response Success (`200 OK`):**
  ```json
  {
    "success": true,
    "message": "Shift berhasil diselesaikan. Selamat beristirahat!",
    "data": {
      "attendanceId": "att_doc_xyz123",
      "status": "completed",
      "waktuCheckOut": "2026-11-15T17:02:15.000Z",
      "durasi": "9.04",
      "checkoutMethod": "Manual",
      "hasOvertime": false
    }
  }
  ```
- **Response Errors:**
  - `400 Bad Request`: Query `id` atau parameter body tidak lengkap.
  - `401 Unauthorized`: Token tidak ada atau invalid.
  - `404 Not Found`: Dokumen absensi tidak ditemukan di company tersebut.
  - `409 Conflict`: Absensi sudah berstatus selain `checked-in` (misal sudah pernah checkout sebelumnya).
- **Efek Samping Firestore:** Memperbarui dokumen `companies/{id}/absensi/{attendanceId}` (`status: "completed"`, `hasOvertime: false`).

---

### 2.3 POST `/api/absensi/transition-overtime` — Mulai Lembur (Opsi 2: Atomic Transition)

Dipanggil saat pekerja memilih **"Mulai Lembur"** di akhir shift. Menutup absensi reguler dan membuka sesi lembur baru dalam **satu transaksi database atomik**.

- **Method:** `POST`
- **Path:** `/api/absensi/transition-overtime`
- **Headers:**
  ```http
  Authorization: Bearer <firebase_id_token>
  Content-Type: application/json
  ```
- **Request Body:**
  ```json
  {
    "attendanceId": "att_doc_xyz123",
    "IDPerusahaan": "comp_abc123",
    "Latitude": -6.208812,
    "Longtitude": 106.845621,
    "Alamat": "Jl. Jenderal Sudirman Kav. 25, Jakarta Selatan",
    "idBerkasFoto": "file_doc_id_9990",
    "zone": "Asia/Jakarta"
  }
  ```
- **Response Success (`201 Created`):**
  ```json
  {
    "success": true,
    "message": "Shift reguler selesai dan sesi lembur berhasil dimulai.",
    "data": {
      "attendanceId": "att_doc_xyz123",
      "overtimeId": "ot_doc_abc789",
      "attendanceStatus": "completed",
      "overtimeStatus": "InProgress",
      "startAt": "2026-11-15T17:05:00.000Z",
      "maxDurationMinutes": 180,
      "autoCheckoutAfterMinutes": 360
    }
  }
  ```
- **Response Errors:**
  - `400 Bad Request`: Data body tidak lengkap.
  - `404 Not Found`: Dokumen absensi tidak ditemukan atau file foto tidak valid.
  - `409 Conflict`: Absensi sudah tidak aktif (`status != "checked-in"`) atau lembur sudah pernah dibuat (`hasOvertime == true`).
  - `500 Internal Server Error`: Transaksi Firestore gagal di-commit.
- **Efek Samping Firestore:**
  1. Dokumen `companies/{id}/absensi/{attendanceId}` diupdate (`status: "completed"`, `hasOvertime: true`, `overtimeId: "ot_doc_abc789"`).
  2. Dokumen baru dibuat di `companies/{id}/overtimes/ot_doc_abc789` (`status: "InProgress"`).

---

### 2.4 PUT `/api/absensi/overtime/checkout` — Selesai Lembur (Manual Face ID)

Dipanggil saat pekerja mengakhiri sesi lembur secara mandiri.

- **Method:** `PUT`
- **Path:** `/api/absensi/overtime/checkout`
- **Headers:**
  ```http
  Authorization: Bearer <firebase_id_token>
  Content-Type: application/json
  ```
- **Request Body:**
  ```json
  {
    "overtimeId": "ot_doc_abc789",
    "IDPerusahaan": "comp_abc123",
    "LatitudePulang": -6.208900,
    "LongtitudePulang": 106.845700,
    "AlamatPulang": "Jl. Jenderal Sudirman Kav. 25, Jakarta Selatan",
    "idBerkasFoto": "file_doc_id_9998",
    "zone": "Asia/Jakarta"
  }
  ```
- **Response Success (`200 OK`):**
  ```json
  {
    "success": true,
    "message": "Lembur berhasil diselesaikan.",
    "data": {
      "overtimeId": "ot_doc_abc789",
      "status": "Completed",
      "startAt": "2026-11-15T17:05:00.000Z",
      "endAt": "2026-11-15T19:35:00.000Z",
      "actualDurationMinutes": 150,
      "recognizedDurationMinutes": 150,
      "endMethod": "face_id"
    }
  }
  ```
- **Response Errors:**
  - `400 Bad Request`: Parameter wajib tidak lengkap.
  - `404 Not Found`: Sesi lembur tidak ditemukan.
  - `409 Conflict`: Sesi lembur sudah berstatus `Completed` atau `ForgotCheckout`.
- **Efek Samping Firestore:**
  1. Update `companies/{id}/overtimes/{overtimeId}` (`status: "Completed"`, durasi aktual & diakui).
  2. Sinkronisasi status ke parent absensi (`overtimeStatus: "Completed"`).

---

## 3. Spesifikasi Direct Firestore Query (Pengganti GET API)

Karena Vorce tidak menggunakan GET API untuk pembacaan data Firestore standar, tabel berikut adalah spesifikasi kueri yang wajib digunakan oleh pengembang Flutter dan Web:

| Keperluan Tampilan | Path Koleksi | Kriteria Filter (Where) | Urutan (Order) | Limit | Mode Baca |
|---|---|---|---|---|---|
| **Cek Absensi Aktif Hari Ini (Karyawan)** | `companies/{id}/absensi` | `idKaryawan == userEmail`<br/>`status == "checked-in"` | - | `limit(1)` | Realtime Stream (`snapshots`) |
| **Cek Sesi Lembur Aktif (Karyawan)** | `companies/{id}/overtimes` | `idKaryawan == userEmail`<br/>`status == "InProgress"` | - | `limit(1)` | Realtime Stream (`snapshots`) |
| **Monitoring Lembur Live (Admin)** | `companies/{id}/overtimes` | `status == "InProgress"` | `startAt: DESC` | `limit(50)` | Realtime Stream (`snapshots`) |
| **Rekap Lembur Periode (Admin)** | `companies/{id}/overtimes` | `startAt >= startOfDay`<br/>`startAt <= endOfDay` | `startAt: DESC` | `limit(100)` | One-time Read (`get()`) |
| **Riwayat Lembur Karyawan (Admin / Staff)** | `companies/{id}/overtimes` | `idKaryawan == targetEmail` | `startAt: DESC` | `limit(30)` | Paginated Read (`startAfter`) |

