# Laporan Audit Backend — Vorce V3 (Task, Performance & Payroll)

> **Dokumen:** Audit Kondisi Backend Aktual (*Current-State Technical Audit*)  
> **Peran:** Senior Backend Engineer & System Analyst  
> **Target Rilis:** Vorce Phase 3 (V3) — Task Management, Performance Management, Payroll & Employment Contract  
> **Tanggal Audit:** 31 Oktober 2026  
> **Status Implementasi:** Read-Only Audit (Tidak ada perubahan source code)  
> **File Output:** `docs/audit-vorce-v3-current-state.md`  

---

## 1. Executive Summary

Audit teknis ini dilakukan untuk memetakan kondisi arsitektur, skema basis data Firestore, endpoint REST API, alur otorisasi, dan keterkaitan data pada backend Vorce saat ini (`HORA-APIs/functions`). Tujuannya adalah mengukur kesiapan dan mengidentifikasi *technical debt*, *security vulnerability*, serta *architectural gap* sebelum melangkah ke pengembangan **Vorce Phase 3 (V3)** yang mengintegrasikan tiga pilar: **Task Management**, **Performance Management**, dan **Payroll & Employment Contract**.

### Temuan Kunci Eksekutif

1. **Task Management Masih Berupa Flat Task List Primitif:**
   - Modul tugas saat ini (`functions/routes/tugas.js`) hanya mengelola *to-do list* mandiri di level perusahaan (`companies/{idCompany}/tasks`).
   - **Belum ada konsep `Project`** sama sekali. Tidak ada entitas wadah, timeline proyek, PIC, maupun pemisahan data finansial proyek.
   - **Belum ada bobot, poin, prioritas, atau indikator produktivitas.** Task hanya menyimpan deskripsi teks, tenggat waktu (*deadline*), dan lampiran.
   - Status pengerjaan sangat terbatas (`Proses`, `Tunda`, `Selesai`). Makna status `Tunda` mengalami pembiasan semantik (*semantic drift*): di kode digunakan sebagai "menunggu review admin/hasil disubmit", bukan "ditunda/pending".
   - Fitur *multi-assign* hanya menyimpan array email, nama, dan foto secara statis tanpa model penugasan individual. Satu status dibagi bersama oleh semua *assignee*.

2. **Performance Management Belum Ada:**
   - Tidak ditemukan modul atau mesin kalkulasi performa kerja karyawan.
   - Endpoint `/api/arsip/Kinerja` pada `functions/routes/arsip.js:70` sebenarnya **bukan modul evaluasi kinerja**, melainkan akumulasi jam kerja absensi bulanan (`waktuCheckOut - waktuCheckIn`).
   - Tidak ada rekap tugas selesai, rasio ketepatan waktu (*on-time delivery*), skor kontribusi, maupun rating kualitas hasil kerja.

3. **Employment Contract & Hubungan Kerja Belum Dimodelkan:**
   - Manajemen karyawan (hasil Phase 1 Core HR di `functions/helper/employeeService.js` dan `functions/routes/company.js`) telah memiliki pemisahan data antara identitas global (`users/{email}`) dan data kepegawaian perusahaan (`companies/{companyId}/employees/{email}`).
   - Namun, **tidak ada pembedaan jenis hubungan kerja** (karyawan tetap, kontrak, harian, atau freelancer).
   - Tidak ada tanggal mulai/akhir kontrak (*contract duration*), riwayat perpanjangan kontrak, maupun dokumen kontrak.
   - Arsitektur user bersifat **Strict Single-Tenant** (`users/{email}.idCompany` bertipe string tunggal), sehingga satu user **tidak dapat memiliki hubungan kerja aktif di lebih dari satu perusahaan** (menghambat skenario freelancer multi-klien).

4. **Payroll & Slip Gaji Belum Ada (Kecuali Field Angka Statis):**
   - Tidak ada endpoint, koleksi, atau kalkulator penggajian di backend.
   - Field `gaji` yang ada pada profil karyawan (`companies/{idCompany}/employees/{email}.gaji`) hanya berupa nominal angka statis (misal `8500000`). Field ini semata-mata dipakai sebagai label visual pada kolom Excel laporan absensi bulanan (`/api/arsip/export/kehadiran`).
   - Tidak ada komponen tunjangan, potongan, kalkulasi lembur/terlambat, pajak (PPh 21), BPJS, riwayat pembayaran, maupun generator slip gaji (PDF/HTML).

5. **Temuan Kritis Keamanan & Konsistensi Data:**
   - **Inkonsistensi Dokumentasi vs Kode:** Dokumentasi `docs-site/docs/routes/tugas.md` mencatat adanya `title`, `priority`, dan status `Batal`. Faktanya di `functions/routes/tugas.js:136`, field `title` dan `priority` **tidak diekstrak dan tidak disimpan**, serta status `Batal` ditolak oleh backend (HTTP 400).
   - **Celah Akses Task List:** Endpoint `GET /api/tugas/list` mengembalikan seluruh task perusahaan ke semua pemanggil tanpa memfilter apakah karyawan yang bersangkutan terdaftar di `assignedTo`.
   - **Celah Akses Attachment:** Endpoint `POST /api/tugas/add-attachment` tidak memvalidasi apakah user ditugaskan pada task tersebut; siapa pun staf di perusahaan bisa menambahkan lampiran ke task orang lain.
   - **Bypass Otorisasi Arsip:** Endpoint `/api/arsip/Kinerja` dan `/api/arsip/stattugas` hanya memverifikasi keberadaan header `Bearer ` tanpa memvalidasi keaslian token JWT Firebase/Backend, serta menerima query parameter `idperusahaan` tanpa mencocokkan hak akses requester terhadap perusahaan tersebut.
   - **Nol Notifikasi Task:** Tidak ada integrasi Firebase Cloud Messaging (FCM) maupun notifikasi in-app untuk siklus hidup penugasan.

---

## 2. Kondisi Task Management Saat Ini

### 2.1 Route dan Endpoint Terkait Tugas

Berdasarkan pemeriksaan pada [functions/routes/tugas.js](file:///d:/Project/HORA-APIs/functions/routes/tugas.js) dan [functions/index.js:77](file:///d:/Project/HORA-APIs/functions/index.js#L77), router dipasang pada path `/api/tugas`.

| Method | Path | Middleware | Handler & Lokasi | Hak Akses Aktual | Deskripsi Fungsi |
|---|---|---|---|---|---|
| `GET` | `/api/tugas/list` | `verifyToken` | [tugas.js:55-121](file:///d:/Project/HORA-APIs/functions/routes/tugas.js#L55-L121) | Semua akun aktif dalam perusahaan | Mengambil daftar seluruh tugas perusahaan dengan kalkulasi overdue realtime. |
| `POST` | `/api/tugas/create` | `verifyToken` | [tugas.js:126-241](file:///d:/Project/HORA-APIs/functions/routes/tugas.js#L126-L241) | Admin Only (`req.user.role === 'admin'`) | Membuat tugas baru dan mendistribusikan ke satu atau banyak email karyawan. |
| `POST` | `/api/tugas/add-attachment` | `verifyToken` | [tugas.js:246-306](file:///d:/Project/HORA-APIs/functions/routes/tugas.js#L246-L306) | Semua user perusahaan *(Celah Akses)* | Menambahkan komentar teks atau lampiran file ke dalam task. |
| `POST` | `/api/tugas/update-status` | `verifyToken` | [tugas.js:311-437](file:///d:/Project/HORA-APIs/functions/routes/tugas.js#L311-L437) | Admin atau Karyawan yang terdaftar di `assignedTo` | Mengubah status tugas (`Proses`, `Tunda`, `Selesai`) dengan aturan transisi peran. |
| `DELETE` | `/api/tugas/delete/:taskId` | `verifyToken` | [tugas.js:442-498](file:///d:/Project/HORA-APIs/functions/routes/tugas.js#L442-L498) | Admin Only (`req.user.role === 'admin'`) | Menghapus dokumen tugas secara permanen (*hard delete*). |

Selain endpoint operasional di atas, terdapat endpoint laporan tugas pada [functions/routes/arsip.js](file:///d:/Project/HORA-APIs/functions/routes/arsip.js):
- `GET /api/arsip/stattugas` ([arsip.js:953-1006](file:///d:/Project/HORA-APIs/functions/routes/arsip.js#L953-L1006)): Mengirim email laporan rekap tugas dalam rentang tanggal tertentu disertai link download.
- `GET /api/arsip/export/tugas` ([arsip.js:1011-1193](file:///d:/Project/HORA-APIs/functions/routes/arsip.js#L1011-L1193)): Streaming file Excel (`.xlsx`) matriks tugas harian tanggal 1–31 per karyawan.

### 2.2 Struktur Dokumen Firestore

Task disimpan pada path subcollection:
```text
companies/{companyId}/tasks/{taskId}
```
Dokumen task tidak memiliki subcollection. Seluruh lampiran dan komentar disimpan dalam array field `attachments`.

#### Skema Dokumen Aktual (`companies/{companyId}/tasks/{taskId}`)

```json
{
  "companyId": "comp_abc123",
  "assignedTo": ["budi@example.com", "siti@example.com"],
  "assignedToName": ["Budi Santoso", "Siti Aminah"],
  "assignedToPhoto": ["https://cdn.vorce.id/.../budi.jpg", null],
  "createdBy": "admin@example.com",
  "description": "Periksa laporan keuangan kuartal 3",
  "status": "Proses",
  "statusCode": 1,
  "attachments": [
    {
      "id": "att_xyz789",
      "type": "file",
      "text": "Berikut draf revisi",
      "file": {
        "fileId": "file_001",
        "fileName": "Draft_Laporan_v1.pdf",
        "fileUrl": "https://pub-...r2.dev/...",
        "mimeType": "application/pdf",
        "size": 1048576
      },
      "senderEmail": "budi@example.com",
      "senderName": "Budi Santoso",
      "senderRole": "staff",
      "createdAt": "Timestamp(2026-10-31T10:00:00Z)"
    }
  ],
  "deadline": "Timestamp(2026-11-05T17:00:00Z)",
  "finishedAt": null,
  "createdAt": "Timestamp(2026-10-31T08:00:00Z)",
  "updatedAt": "Timestamp(2026-10-31T10:00:00Z)"
}
```

### 2.3 Perbedaan Kritis: Kode Sumber vs Dokumentasi

Pemeriksaan silang antara [functions/routes/tugas.js](file:///d:/Project/HORA-APIs/functions/routes/tugas.js) dengan [docs-site/docs/routes/tugas.md](file:///d:/Project/HORA-APIs/docs-site/docs/routes/tugas.md) menemukan diskrepansi signifikan:

| Fitur / Parameter | Tertulis di Dokumentasi (`tugas.md`) | Implementasi Aktual di Source Code (`tugas.js`) | Dampak Teknis |
|---|---|---|---|
| **Judul Task (`title`)** | Ada di Request Body & Dokumen | **Tidak ada.** Hanya membaca `description` ([tugas.js:136](file:///d:/Project/HORA-APIs/functions/routes/tugas.js#L136)). Body `title` diabaikan. | Tampilan task di klien tidak memiliki judul; helper profil jatuh ke fallback `"Tugas"` ([employeeService.js:362](file:///d:/Project/HORA-APIs/functions/helper/employeeService.js#L362)). |
| **Prioritas (`priority`)** | `low`, `medium`, `high` | **Tidak ada.** Tidak diekstrak dari body dan tidak disimpan ke DB. | Tidak bisa memfilter/mengurutkan urgensi tugas. |
| **Status `Batal` (Code 4)** | Didukung untuk Admin | **Tidak ada.** Objek `statusMap` hanya `{ Proses: 1, Tunda: 2, Selesai: 3 }` ([tugas.js:316-320](file:///d:/Project/HORA-APIs/functions/routes/tugas.js#L316-L320)). | Request status `Batal` ditolak HTTP 400. Admin terpaksa melakukan hard delete. |
| **Nama Field Assignee** | `assignedNames`, `assignedPhotos` | `assignedToName`, `assignedToPhoto` ([tugas.js:193-194](file:///d:/Project/HORA-APIs/functions/routes/tugas.js#L193-L194)). | Integrasi frontend baru rawan membaca field yang salah (*undefined*). |
| **Filter Task Karyawan** | Karyawan hanya melihat task miliknya | `GET /list` mengembalikan **seluruh task perusahaan** ke semua staf ([tugas.js:59-64](file:///d:/Project/HORA-APIs/functions/routes/tugas.js#L59-L64)). | Kebocoran data tugas antar-staf internal perusahaan (*Information Disclosure*). |

### 2.4 Alur Pembuatan, Distribusi, dan Pengerjaan Tugas Saat Ini

```mermaid
sequenceDiagram
    autonumber
    actor Admin
    actor Employee
    participant Route as routes/tugas.js
    participant UsersCol as users/{email}
    participant TaskCol as companies/{id}/tasks
    participant LogCol as companies/{id}/logs

    Note over Admin, TaskCol: FASE 1: PEMBUATAN TUGAS (Admin Only)
    Admin->>Route: POST /api/tugas/create { assignedTo: [email1, email2], description, deadline }
    Route->>Route: Validasi role == 'admin'
    loop Untuk setiap targetEmail di assignedTo (Sequential)
        Route->>UsersCol: GET users/{targetEmail}
        UsersCol-->>Route: User Data (verifikasi idCompany, ambil username & photoURL)
    end
    Route->>TaskCol: doc().set({ companyId, assignedTo[], assignedToName[], assignedToPhoto[], description, status: "Proses", statusCode: 1, attachments: [], deadline, finishedAt: null, createdAt, updatedAt })
    Route->>LogCol: logCompanyActivity(CREATE_TASK)
    Route-->>Admin: 201 Created + Task Data

    Note over Employee, TaskCol: FASE 2: PENGERJAAN & SUBMIT BUKTI (Staff)
    Employee->>Route: POST /api/tugas/add-attachment { taskId, text, fileId }
    Route->>TaskCol: update({ attachments: arrayUnion(attachment), updatedAt })
    Route-->>Employee: 200 Attachment Added

    Employee->>Route: POST /api/tugas/update-status { taskId, status: "Tunda", text, fileId }
    Route->>Route: Cek email Employee ada di taskData.assignedTo
    Route->>TaskCol: update({ status: "Tunda", statusCode: 2, updatedAt, attachments: arrayUnion(...) })
    Route-->>Employee: 200 Status Diubah ke Tunda (Menunggu Review)

    Note over Admin, TaskCol: FASE 3: REVIEW & APPROVAL (Admin)
    alt Admin Minta Revisi
        Admin->>Route: POST /api/tugas/update-status { taskId, status: "Proses", text: "Perbaiki bagian X" }
        Route->>Route: Validasi role == 'admin' (Hanya Admin boleh kembalikan Tunda -> Proses)
        Route->>TaskCol: update({ status: "Proses", statusCode: 1, updatedAt, attachments: arrayUnion(...) })
        Route-->>Admin: 200 Status kembali Proses (Revisi)
    else Admin Menyetujui Hasil
        Admin->>Route: POST /api/tugas/update-status { taskId, status: "Selesai" }
        Route->>Route: Validasi role == 'admin' (Hanya Admin boleh menyelesaikan tugas)
        Route->>TaskCol: update({ status: "Selesai", statusCode: 3, finishedAt: now, updatedAt })
        Route-->>Admin: 200 Status Selesai
    end
```

### 2.5 Analisis Logika Status dan Transisi

Status tugas dikontrol oleh integer mapping dan percabangan pada [tugas.js:316-387](file:///d:/Project/HORA-APIs/functions/routes/tugas.js#L316-L387):

1. **`Proses` (Kode 1):** Kondisi awal saat tugas dibuat. Karyawan sedang mengerjakan.
2. **`Tunda` (Kode 2):** Kondisi saat karyawan telah selesai mengunggah hasil/lampiran dan meminta peninjauan dari admin.
   - *Masalah Semantik:* Pemilihan kata `Tunda` sangat membingungkan pengguna dan developer baru. Dalam konteks operasional, `Tunda` umumnya berarti pekerjaan ditangguhkan (*on hold* / *paused*). Namun di Vorce, `Tunda` berfungsi sebagai status **`In Review` / `Submitted`**.
3. **`Selesai` (Kode 3):** Tugas dinyatakan beres dan disetujui oleh Admin. Menetapkan field `finishedAt = Timestamp.now()`.
4. **Aturan Validasi Akses Peran:**
   - Karyawan biasa **dilarang langsung menyelesaikan tugas** (`status: Selesai`). Karyawan wajib mengubah status ke `Tunda` terlebih dahulu ([tugas.js:380-386](file:///d:/Project/HORA-APIs/functions/routes/tugas.js#L380-L386)).
   - Pengembalian status dari `Tunda` kembali ke `Proses` hanya dapat dilakukan oleh Admin ([tugas.js:361-369](file:///d:/Project/HORA-APIs/functions/routes/tugas.js#L361-L369)), yang bertindak sebagai mekanisme **Permintaan Revisi**.

### 2.6 Mekanisme Deadline dan Perhitungan Overdue

Overdue dihitung secara dinamis saat data dibaca (*read-time calculation*) pada [tugas.js:77-97](file:///d:/Project/HORA-APIs/functions/routes/tugas.js#L77-L97):
- Jika task memiliki `deadline`:
  - Jika `status === "Selesai"`, waktu pembanding (`compareTime`) adalah `finishedAt` (atau `updatedAt`).
  - Jika task belum selesai, `compareTime` adalah waktu saat query dijalankan (`now`).
  - Jika `compareTime > deadlineDate`:
    - `isOverdue = true`
    - `daysOverdue = Math.ceil(diffTime / (1000 * 60 * 60 * 24))`
    - `overdueInfo = "Terlambat ${daysOverdue} hari"`
- **Keterbatasan:** Perhitungan ini tidak membedakan jam kerja (weekend/libur nasional tetap dihitung) dan tidak menghasilkan trigger pemberitahuan otomatis ke karyawan ketika deadline mendekat atau terlewat.

### 2.7 Keterbatasan Task Management Menuju V3 (Project-Based)

1. **Tidak Ada Entitas Project:** Dokumen task langsung menempel di bawah company. Tidak ada atribut `projectId`, fase proyek, anggaran, maupun milestone.
2. **Keterbatasan Multi-Assignee:**
   - Jika satu tugas ditugaskan ke 3 orang (`budi`, `siti`, `joko`), dokumen hanya memiliki **satu status global**. Jika Budi mengirim pekerjaan dan mengubah status ke `Tunda`, status Siti dan Joko otomatis berubah menjadi `Tunda`.
   - Tidak ada pencatatan porsi kerja atau kontribusi individual per orang.
3. **Array Attachment Rawan Batas Ukuran Dokumen Firestore:** Seluruh riwayat obrolan dan lampiran dimasukkan ke array `attachments` di dalam satu dokumen. Batas dokumen Firestore sebesar 1 MB akan terancam jika diskusi revisi berlangsung panjang.
4. **Lookup User Lambat saat Create:** Fungsi create melakukan pembacaan dokumen `users` satu per satu di dalam `for`-loop ([tugas.js:168-181](file:///d:/Project/HORA-APIs/functions/routes/tugas.js#L168-L181)). Jika di-assign ke 20 orang, terjadi 20 sequential round-trip Firestore read.
5. **Denormalisasi Usang (*Stale Data*):** Nama dan foto disimpan saat tugas dibuat (`assignedToName`, `assignedToPhoto`). Bila karyawan memperbarui nama atau foto di profil, data di tugas masa lalu tidak tersinkronisasi.
6. **Tidak Ada Bobot / Poin:** Tidak ada dasar kuantitatif untuk menghitung kontribusi tugas terhadap performa kerja.

---

## 3. Kondisi Performance / Kinerja Saat Ini

### 3.1 Penelusuran Modul Kinerja

Investigasi menyeluruh terhadap codebase membuktikan bahwa **belum ada modul atau mesin kalkulasi performa kerja karyawan di backend Vorce**.

Satu-satunya endpoint yang menggunakan kata "Kinerja" adalah:
```text
GET /api/arsip/Kinerja?idperusahaan={id}&month={YYYY-MM}
```
Lokasi file: [functions/routes/arsip.js:70-160](file:///d:/Project/HORA-APIs/functions/routes/arsip.js#L70-L160).

### 3.2 Analisis Endpoint `/api/arsip/Kinerja`

Meskipun dinamai `Kinerja`, implementasi internal fungsi ini murni merupakan **akumulasi durasi jam kehadiran absensi**, bukan kinerja hasil kerja.

Logika perhitungan pada [arsip.js:112-141](file:///d:/Project/HORA-APIs/functions/routes/arsip.js#L112-L141):
1. Mengambil data dari subcollection `companies/{idperusahaan}/absensi` dengan filter tanggal dari tanggal 1 sampai akhir bulan yang diminta.
2. Memeriksa keberadaan `data.waktuCheckIn` dan `data.waktuCheckOut`.
3. Menghitung selisih waktu:
   $$\text{diffMs} = \text{waktuCheckOut} - \text{waktuCheckIn}$$
4. Menjumlahkan `totalMs` dan `jumlahKehadiran` per `idKaryawan`.
5. Mengonversi milidetik ke string format waktu menggunakan helper `msToTimeStr(item.totalMs)` (menghasilkan format `JJ:MM:DD`).
6. Output response JSON:
   ```json
   [
     {
       "namaKaryawan": "Budi Santoso",
       "totalKehadiran": 22,
       "totalDurasiKinerja": "176:30:00"
     }
   ]
   ```

### 3.3 Status Indikator Kinerja Saat Ini

Berdasarkan audit parameter kinerja yang diminta:

| Indikator Kinerja V3 | Ketersediaan di Backend | Penjelasan & Bukti Kode |
|---|---|---|
| **Perhitungan Produktivitas** | **TIDAK TERSEDIA** | Tidak ada formula rasio pekerjaan terhadap waktu kerja. |
| **Rekap Tugas Selesai per Karyawan** | **TIDAK TERSEDIA** | Detail profil karyawan di [employeeService.js:359](file:///d:/Project/HORA-APIs/functions/helper/employeeService.js#L359) justru **mengecualikan tugas yang berstatus Selesai** (`item.status !== "Selesai"`). Hanya tugas aktif yang dihitung. |
| **Tingkat Keterlambatan Task** | **TIDAK TERSEDIA** | Overdue dihitung secara runtime saat melihat daftar task, tetapi tidak pernah diakumulasikan ke profil atau riwayat karyawan. |
| **Sistem Poin / Score / Bobot** | **TIDAK TERSEDIA** | Tidak ada field poin di task, user, maupun employee. |
| **Rating / Evaluasi Kualitas** | **TIDAK TERSEDIA** | Tidak ada scoring form saat admin menyetujui tugas. Status langsung beralih ke `Selesai`. |
| **Riwayat Pekerjaan Selesai** | **TIDAK TERSEDIA** | Tidak ada subcollection atau endpoint riwayat pekerjaan selesai per karyawan. |
| **Dashboard / Laporan Kinerja** | **TIDAK TERSEDIA** | Laporan yang tersedia hanya ekspor Excel matriks kehadiran ([arsip.js:434](file:///d:/Project/HORA-APIs/functions/routes/arsip.js#L434)) dan matriks tugas harian ([arsip.js:1011](file:///d:/Project/HORA-APIs/functions/routes/arsip.js#L1011)). |

### 3.4 Data Mentah Eksisting yang Berpotensi Digunakan untuk V3 Performance

Meskipun modul performa belum dibangun, data mentah dari modul lain sudah tersimpan rapi dan dapat dijadikan parameter penilaian:

1. **Kedisiplinan & Ketepatan Waktu Absensi:**
   - Subcollection `companies/{id}/absensi`.
   - Field `telat: boolean` mencatat apakah karyawan terlambat masuk shift.
   - Field `waktuCheckIn`, `waktuCheckOut`, dan `durasi` mencatat total jam kerja nyata.
2. **Komitmen Kehadiran:**
   - Subcollection `companies/{id}/leaves`.
   - Jumlah hari cuti/izin (`tipeIzin`, `status == "approved"`).
3. **Ketepatan Waktu Penyelesaian Tugas:**
   - Subcollection `companies/{id}/tasks`.
   - Perbandingan antara `deadline` dengan `finishedAt` untuk menghitung rasio *On-Time Delivery*.
   - Frekuensi revisi (dapat dihitung dari berapa kali status dikembalikan dari `Tunda` ke `Proses`).

---

## 4. Kondisi Employee Management dan Employment Contract

### 4.1 Arsitektur Data: `users` vs `companies/{companyId}/employees`

Sistem mengadopsi arsitektur dua lapis hasil refactor Phase 1 Core HR:

```text
Firestore Root
├── users/{email}                                   --> Akun Global User (Identitas Personal & Auth)
│   ├── uid, username, alamatEmail, photoURL
│   ├── noTelp, noWA, gender, alamatLoc
│   ├── idCompany                                   --> Pointer ke 1 Perusahaan Aktif (atau null)
│   ├── role ("admin" | "staff" | "candidate" | "user" | "rejected")
│   ├── status ("active" | "pending_approval" | "fired" | "resigned" | "rejected")
│   └── usedStorage, max_storage (Personal Storage)
│
└── companies/{companyId}                           --> Data Perusahaan
    ├── namaPerusahaan, createdBy, ownerUid, totalEmployees
    └── employees/{email}                           --> Record Kepegawaian Internal Perusahaan (HR Source of Truth)
        ├── userEmail, role, jabatan, status ("applicant" | "active" | "resigned" | "terminated")
        ├── joinDate, leaveBalance, shiftQuota, gaji
        ├── cvUrl, applicantDesc, appliedAt
        ├── deactivatedAt, deactivatedBy, deactivationReason
        └── createdAt, updatedAt
```

Logika normalisasi profil ditangani oleh fungsi `normalizeEmployee` pada [functions/helper/employeeService.js:18-70](file:///d:/Project/HORA-APIs/functions/helper/employeeService.js#L18-L70).

### 4.2 Endpoint Manajemen Karyawan

Terdapat dua kelompok endpoint manajemen karyawan: endpoint RESTful aktif (rekomendasi Phase 1) dan endpoint legasi yang masih dipertahankan untuk backward compatibility.

| Kategori | Method & Path | Lokasi File & Baris | Deskripsi |
|---|---|---|---|
| **RESTful (Aktif)** | `GET /api/company/employees` | [company.js:1375](file:///d:/Project/HORA-APIs/functions/routes/company.js#L1375) | List karyawan dengan pagination, filter status, filter role, dan pencarian teks. |
| **RESTful (Aktif)** | `GET /api/company/employees/:email` | [company.js:1412](file:///d:/Project/HORA-APIs/functions/routes/company.js#L1412) | Detail lengkap profil karyawan + agregasi aktivitas 4 modul. |
| **RESTful (Aktif)** | `PATCH /api/company/employees/:email` | [company.js:1444](file:///d:/Project/HORA-APIs/functions/routes/company.js#L1444) | Memperbarui role, jabatan, leaveBalance, shiftQuota, dan gaji. |
| **RESTful (Aktif)** | `POST /api/company/employees/:email/deactivate` | [company.js:1478](file:///d:/Project/HORA-APIs/functions/routes/company.js#L1478) | Menonaktifkan karyawan (*resigned* / *terminated*) secara non-destruktif. |
| **RESTful (Aktif)** | `GET /api/company/applicants` | [company.js:1515](file:///d:/Project/HORA-APIs/functions/routes/company.js#L1515) | Mengambil daftar pelamar kerja (*candidate*) yang menunggu approval. |
| **Legasi** | `POST /api/company/verify-employee` | [company.js:61](file:///d:/Project/HORA-APIs/functions/routes/company.js#L61) | Menerima / menolak pelamar dan menginisialisasi gaji & kuota cuti. |
| **Legasi** | `POST /api/company/fire-employee` | [company.js:185](file:///d:/Project/HORA-APIs/functions/routes/company.js#L185) | Memecat karyawan (mengubah status ke fired/terminated). |
| **Legasi** | `POST /api/company/update-role` | [company.js:263](file:///d:/Project/HORA-APIs/functions/routes/company.js#L263) | Promote Staff ke Admin atau Demote Admin ke Staff. |
| **Legasi** | `GET /api/profile/list-employees` | [profile.js:48](file:///d:/Project/HORA-APIs/functions/routes/profile.js#L48) | List pegawai lama yang membaca langsung dari root `users`. |

### 4.3 Analisis Mendalam Field `gaji`

Field `gaji` merupakan salah satu fokus utama audit. Berikut temuan faktualnya:

1. **Format Penyimpanan:** Disimpan sebagai tipe data `Number` pada dokumen `companies/{companyId}/employees/{email}`.
2. **Validasi:** Divalidasi pada [employeeService.js:489-497](file:///d:/Project/HORA-APIs/functions/helper/employeeService.js#L489-L497) dengan aturan harus berupa angka $\ge 0$.
3. **Nilai Default:** Default `0` jika tidak diisi saat verifikasi pelamar ([company.js:108](file:///d:/Project/HORA-APIs/functions/routes/company.js#L108)).
4. **Tujuan Eksisting Sebenarnya:**
   Sebagaimana tercatat pada dokumentasi desain [docs-site/docs/routes/company.md:228](file:///d:/Project/HORA-APIs/docs-site/docs/routes/company.md#L228):
   > *"Perusahaan membutuhkan penanda standar kompensasi karyawan saat melihat rekap absensi bulanan di Excel (`/arsip/export/kehadiran`). Tanpa perlu membangun modul payroll kompleks, field `gaji` berfungsi sebagai referensi data operasional HR yang ringkas dan fungsional."*
5. **Kesimpulan Teknis:** Field `gaji` saat ini **hanya berupa angka nominal statis**. Field ini **tidak terhubung ke mesin kalkulasi apa pun**, tidak memperhitungkan hari masuk kerja, tidak memproses potongan cuti/absen, dan tidak menghasilkan slip gaji.

### 4.4 Status Kontrak Kerja & Employment Contract

Berdasarkan pemeriksaan kode:

- **Jenis Hubungan Kerja:** **TIDAK ADA.** Tidak ada enum atau atribut `employmentType` seperti `tetap`, `kontrak`, `harian`, atau `freelance`. Semua akun yang diterima berstatus sama sebagai anggota perusahaan dengan role `staff` atau `admin`.
- **Durasi & Masa Berlaku Kontrak:** **TIDAK ADA.** Hanya ada field `joinDate` (tanggal mulai bergabung). Tidak ada field `contractStartDate`, `contractEndDate`, maupun sistem pengingat perpanjangan kontrak.
- **Riwayat Perubahan Jabatan & Gaji:** **TIDAK ADA.** Perubahan role, jabatan, atau gaji lewat `PATCH /employees/:email` langsung menimpa (*overwrite*) nilai lama di Firestore. Riwayat historis hanya tercatat sebagai string log teks bebas di `companies/{id}/logs` tanpa struktur data yang dapat di-query.
- **Multi-Hubungan Kerja (Multi-Tenancy):** **TIDAK BISA.**
  Pada [company.js:942-948](file:///d:/Project/HORA-APIs/functions/routes/company.js#L942-L948), jika seorang user yang sudah menjadi staf/admin di satu perusahaan mencoba melamar ke perusahaan lain, sistem menolak keras:
  ```json
  { "message": "Akun ini sudah terdaftar sebagai staff di PT Lain. Harap gunakan email berbeda." }
  ```
  Ini merupakan batasan arsitektural fundamental karena `users/{email}.idCompany` berupa string tunggal.

### 4.5 Mekanisme Deaktivasi (Resign & Termination)

Proses penonaktifan karyawan ditangani secara *non-destruktif* oleh `deactivateEmployee` pada [employeeService.js:542-640](file:///d:/Project/HORA-APIs/functions/helper/employeeService.js#L542-L640):
1. **Di Level Perusahaan (`companies/{id}/employees/{email}`):**
   - Dokumen **tidak dihapus**.
   - Status diubah menjadi `"resigned"` atau `"terminated"`.
   - Dicatat metadata: `deactivatedAt`, `deactivatedBy`, dan `deactivationReason`.
2. **Di Level User Global (`users/{email}`):**
   - Field `idCompany` diset menjadi `null`.
   - Field `role` diubah menjadi `"rejected"`, status diubah menjadi `"resigned"` atau `"fired"`.
   - Tujuannya adalah mencabut akses token user ke data perusahaan dan membebaskan kuota kursi (*totalEmployees* berkurang 1).
3. **Dampak pada Sistem Tugas:**
   - Riwayat penugasan di `companies/{id}/tasks` tetap utuh mencantumkan email dan nama karyawan yang bersangkutan.
   - Namun, karyawan yang dinonaktifkan **tidak dapat lagi login untuk melihat tugas lamanya** karena `idCompany`-nya sudah dilepas.

---

## 5. Kondisi Payroll & Slip Gaji Saat Ini

Audit eksplisit terhadap kemungkinan implementasi penggajian:

```text
Status Modul Payroll: TIDAK TERSEDIA (NOT AVAILABLE)
```

Tabel verifikasi fitur payroll pada backend:

| Fitur Payroll V3 | Kondisi di Backend Saat Ini | Catatan Analisis Kode |
|---|---|---|
| **Collection & Route Payroll** | **TIDAK ADA** | Tidak ada route `/api/payroll` atau `/api/salary` di [functions/index.js](file:///d:/Project/HORA-APIs/functions/index.js). |
| **Kalkulasi Gaji Bulanan** | **TIDAK ADA** | Tidak ada logika prorata, perhitungan hari kerja, atau skema gaji bulanan. |
| **Komponen Pendapatan (Allowances)** | **TIDAK ADA** | Tidak ada struktur tunjangan transport, makan, jabatan, atau komunikasi. |
| **Komponen Potongan (Deductions)** | **TIDAK ADA** | Tidak ada potongan keterlambatan, mangkir, kasbon/pinjaman, BPJS, atau PPh 21. |
| **Integrasi Absensi ke Gaji** | **TIDAK ADA** | Absensi hanya diekspor ke Excel. Data alpha/izin tidak memotong nominal `gaji`. |
| **Integrasi Poin Kinerja ke Gaji** | **TIDAK ADA** | Tidak ada konversi poin task ke rupiah. |
| **Periode Penggajian (Pay Period)** | **TIDAK ADA** | Tidak ada penetapan cut-off absensi/gaji bulanan. |
| **Penyimpanan Slip Gaji** | **TIDAK ADA** | Tidak ada skema dokumen slip gaji di Firestore. |
| **Generator PDF Slip Gaji** | **TIDAK ADA** | Tidak ada dependency generator PDF (`pdfkit`, `puppeteer`, `html-pdf`) di [package.json:17-34](file:///d:/Project/HORA-APIs/functions/package.json#L17-L34). |
| **Workflow Approval Pembayaran** | **TIDAK ADA** | Tidak ada status `draft`, `reviewed`, `approved`, `paid` untuk penggajian. |
| **Kompensasi Berbasis Proyek/Freelance**| **TIDAK ADA** | Belum ada pemisahan antara fixed salary dengan fee berbasis deliverable proyek. |

---

## 6. Analisis Hubungan Antar-Modul

Diagram berikut menggambarkan hubungan data faktual saat ini (*As-Is*) dibandingkan kebutuhan ideal Phase 3 (*Target V3*):

### 6.1 Diagram Relasi Modul Saat Ini (As-Is)

```mermaid
classDiagram
    direction TB
    class UserGlobal {
        +String email (PK)
        +String uid
        +String idCompany (Single FK)
        +String role
        +String status
    }

    class CompanyEmployee {
        +String userEmail (PK)
        +String role
        +String jabatan
        +String status
        +Number gaji (Nominal statis)
        +Timestamp joinDate
    }

    class Task {
        +String taskId (PK)
        +String companyId (FK)
        +Array assignedTo (String Emails)
        +String description
        +String status (Proses|Tunda|Selesai)
        +Timestamp deadline
        +Timestamp finishedAt
        +Array attachments
    }

    class Attendance {
        +String idKaryawan
        +Date tanggal
        +Timestamp waktuCheckIn
        +Timestamp waktuCheckOut
        +Boolean telat
    }

    class ExcelAttendanceExport {
        +String Nama
        +Grid Hari_1_sampai_31
        +String Gaji_Label (Display Only)
    }

    UserGlobal "1" -- "0..1" CompanyEmployee : Menautkan profil
    CompanyEmployee "1" ..> "0..*" Task : Dicocokkan via string email di assignedTo[]
    CompanyEmployee "1" ..> "0..*" Attendance : Dicocokkan via idKaryawan
    CompanyEmployee "1" ..> "1" ExcelAttendanceExport : Lookup nominal gaji untuk dicetak
```

### 6.2 Evaluasi Keterhubungan Tiap Area untuk V3

#### 1. Employee ↔ Task
- **Saat Ini:** Relasi longgar (*loosely coupled*). Dokumen task menyimpan array email string `assignedTo`. Detail employee di `employeeService.js` melakukan *in-memory filter* terhadap 20 task terbaru untuk mencari tugas aktif.
- **Kebutuhan V3:** Diperlukan relasi assignment eksplisit yang mencatat status penerimaan tugas per individu, riwayat pengerjaan, dan kontribusi penyelesaian tugas karyawan setelah dinonaktifkan.

#### 2. Employee ↔ Employment Contract
- **Saat Ini:** **Terputus total.** Tidak ada entitas kontrak kerja.
- **Kebutuhan V3:** Perlu entitas kontrak kerja (`companies/{id}/contracts`) yang mereferensikan employee, jenis hubungan kerja (Tetap, Kontrak, Freelance, Harian), masa berlaku, dan skema kompensasi.

#### 3. Project ↔ Task
- **Saat Ini:** **Belum ada entitas Project.** Task menggantung langsung di bawah perusahaan.
- **Kebutuhan V3:** Entitas Project (`companies/{id}/projects`) menjadi induk dari task. Task wajib memiliki referensi `projectId`. Data finansial proyek harus diisolasi pada subcollection khusus admin agar tidak bocor ke pekerja.

#### 4. Task ↔ Performance
- **Saat Ini:** **Terputus total.** Task selesai tidak menghasilkan skor atau metrik apa pun.
- **Kebutuhan V3:** Task membutuhkan bobot tugas (`basePoints`), penyesuaian deadline, dan perhitungan poin akhir (*finalPoints*) yang dicatat ke buku besar kinerja (*performance ledger*) karyawan setelah disetujui admin.

#### 5. Performance ↔ Payroll
- **Saat Ini:** **Terputus total.**
- **Kebutuhan V3:** Kinerja menjadi input variabel untuk penggajian. Poin kinerja bukan nilai rupiah langsung, melainkan dikonversi menjadi insentif/bonus atau penentu pemenuhan target berdasarkan skema penggajian yang disepakati.

#### 6. Employment Contract ↔ Payroll
- **Saat Ini:** **Terputus total.** Nilai gaji statis disimpan di profil tanpa skema kontrak.
- **Kebutuhan V3:** Kontrak kerja menjadi penentu rumus penggajian:
  - *Karyawan Tetap:* Gaji pokok bulanan + tunjangan tetap - potongan BPJS/PPh21.
  - *Karyawan Kontrak:* Gaji pokok + tunjangan sesuai durasi kontrak.
  - *Pekerja Harian:* Tarif harian $\times$ jumlah kehadiran nyata dari modul Absensi.
  - *Freelance:* Nilai kompensasi berbasis task/milestone yang disetujui, tanpa potongan absensi kantor.

---

## 7. Daftar Existing, Needs Improvement, dan Not Available

Berikut adalah klasifikasi kesiapan seluruh komponen backend menghadapi pengembangan V3:

### 7.1 Existing (Bisa Langsung Digunakan Kembali)
1. **Infrastruktur Auth & Token Verifier:** `functions/middleware/token.js` mampu memverifikasi Firebase ID Token dan Custom JWT, mengidentifikasi user, role, dan perusahaan.
2. **Arsitektur Dua Lapis Karyawan (Phase 1):** Pemisahan data user global (`users/{email}`) dan data profil HR internal (`companies/{companyId}/employees/{email}`).
3. **Mekanisme Offboarding Non-Destruktif:** Fungsi `deactivateEmployee` mempertahankan histori karyawan (`resigned`/`terminated`) di perusahaan sambil mencabut hak akses ke sistem.
4. **Endpoint RESTful Profil Karyawan:** `GET /employees`, `GET /employees/:email`, dan `PATCH /employees/:email` sudah mendukung integrasi data.
5. **Agregasi Paralel Multi-Modul:** Fungsi `getEmployeeDetail` menggunakan `Promise.allSettled` untuk merangkum riwayat absensi, cuti, reimburse, dan task tanpa risiko kegagalan berantai.
6. **Ekspor Data Excel Fondasi:** Engine `ExcelJS` dan helper styling di `functions/helper/excel.js` sudah mapan untuk kebutuhan pelaporan.
7. **Pencatatan Audit Trail Perusahaan:** Helper `logCompanyActivity` siap dipakai mencatat seluruh event penting V3.

### 7.2 Needs Improvement (Perlu Disesuaikan untuk V3)
1. **Endpoint `GET /api/tugas/list`:**
   - *Masalah:* Tidak ada filter `assignedTo` untuk staf. Staf bisa melihat task seluruh divisi.
   - *Penyesuaian:* Tambahkan query filtering berbasis peran; staf hanya menerima task di mana emailnya terdaftar.
2. **Endpoint `POST /api/tugas/create`:**
   - *Masalah:* Body `title` dan `priority` diabaikan; lookup user sequential di dalam loop lambat.
   - *Penyesuaian:* Simpan `title`, `priority`, `projectId`, dan `basePoints`. Ubah lookup user menggunakan batch `db.getAll()` atau filter `in`.
3. **Endpoint `POST /api/tugas/add-attachment`:**
   - *Masalah:* Siapa saja dalam perusahaan bisa menambahkan attachment ke task apa pun.
   - *Penyesuaian:* Tambahkan validasi otorisasi bahwa pemanggil adalah Admin atau terdaftar di `assignedTo`.
4. **Semantik Status Tugas (`tugas.js`):**
   - *Masalah:* Penggunaan istilah `Tunda` untuk mewakili "Menunggu Review Admin".
   - *Penyesuaian:* Standarisasi siklus status yang jelas (misal: `Draft`, `Todo`, `In_Progress`, `In_Review`, `Revision`, `Completed`, `Cancelled`) dengan tetap menjaga mapping kompatibilitas data lama.
5. **Struktur Model Assignment Karyawan:**
   - *Masalah:* Multi-assign menggunakan array flat primitif.
   - *Penyesuaian:* Modelkan penugasan agar setiap karyawan memiliki catatan status penyerahan dan perolehan poinnya masing-masing.
6. **Keamanan Endpoint Arsip (`routes/arsip.js`):**
   - *Masalah:* Otorisasi longgar (hanya cek `Bearer ` string tanpa memverifikasi payload token dan hak akses perusahaan).
   - *Penyesuaian:* Pasang middleware `verifyToken` standar pada seluruh endpoint arsip.

### 7.3 Not Available (Belum Tersedia & Harus Dibangun dari Awal)
1. **Modul Project Management:**
   - Koleksi `companies/{companyId}/projects`.
   - Endpoint CRUD Project (Create, Read, Update, Archive).
   - Koleksi terisolasi untuk keuangan proyek: `companies/{companyId}/projectFinances` (khusus admin).
2. **Sistem Pembobotan & Poin Kinerja:**
   - Field bobot tugas (`basePoints`).
   - Mekanisme approval penilaian admin yang menghasilkan `finalPoints`.
   - Rekap poin kontribusi karyawan per periode.
3. **Modul Performance Management:**
   - Endpoint rekap kinerja karyawan (Task Completion Rate, On-Time vs Overdue, Average Quality Score).
   - Agregasi performa lintas modul (Absensi + Task Delivery).
4. **Modul Employment Contract:**
   - Skema kontrak kerja (`contractType`: Tetap, Kontrak, Freelance, Harian).
   - Manajemen masa berlaku kontrak (`startDate`, `endDate`, durasi, status aktif).
   - Dokumen lampiran kontrak.
   - Riwayat historis kompensasi dan jabatan (*Career & Salary History*).
5. **Modul Payroll & Slip Gaji:**
   - Koleksi penggajian (`payrolls` / `payslips`).
   - Engine kalkulasi gaji bulanan berdasarkan jenis kontrak, absensi, dan komponen tunjangan/potongan.
   - Fitur generate slip gaji (PDF engine) dan riwayat pembayaran.
6. **Notifikasi Task (FCM & In-App):**
   - Trigger push notification FCM saat ada penugasan baru, revisi, atau tugas selesai.
   - Entri notifikasi in-app pada subcollection `users/{email}/notifications`.

---

## 8. Temuan Kritis dan Potensi Kendala

### 8.1 Celah Keamanan (Security Vulnerabilities)

1. **Information Disclosure pada Daftar Tugas:**
   Pada [functions/routes/tugas.js:59-64](file:///d:/Project/HORA-APIs/functions/routes/tugas.js#L59-L64):
   ```javascript
   let query = db.collection("companies").doc(idCompany).collection("tasks").orderBy("updatedAt", "desc");
   const snapshot = await query.get();
   ```
   Query ini dieksekusi tanpa memeriksa apakah user adalah admin atau staf. Seluruh tugas rahasia perusahaan (misalnya tugas audit keuangan atau investigasi internal) dapat dibaca oleh staf mana pun yang memiliki token login aktif di perusahaan tersebut.

2. **Broken Object Level Authorization (BOLA) pada Attachment Tugas:**
   Pada [functions/routes/tugas.js:246-284](file:///d:/Project/HORA-APIs/functions/routes/tugas.js#L246-L284):
   Tidak ada pengecekan apakah `req.user.email` terdaftar di dalam `taskData.assignedTo`. Staf A dapat mengunggah attachment ke dalam tugas milik Staf B.

3. **Bypass Otorisasi pada Endpoint Arsip & Ekspor:**
   Pada [functions/routes/arsip.js:76-79](file:///d:/Project/HORA-APIs/functions/routes/arsip.js#L76-L79):
   ```javascript
   if (!authHeader.startsWith("Bearer ")) {
     return res.status(203).send("Unauthorized");
   }
   ```
   Backend tidak memverifikasi apakah token tersebut sah via Firebase Auth / JWT secret, dan tidak memeriksa apakah requester berhak mengakses data dari `idperusahaan` yang diminta lewat query URL. Siapa pun dengan token sembarang dapat menarik data jam kerja (`/api/arsip/Kinerja`) dan laporan tugas (`/api/arsip/stattugas`) dari ID perusahaan mana pun.

### 8.2 Inkonsistensi & Risiko Data Duplikat

1. **Denormalisasi Statis Identitas Assignee:**
   Dokumen task menyimpan salinan `assignedToName` dan `assignedToPhoto`. Ketika karyawan mengganti foto profil atau nama di `users/{email}`, nama dan foto di dokumen tugas masa lalu tidak ikut terupdate.
2. **Dual-Path Endpoint Karyawan:**
   Adanya endpoint legasi `/api/company/verify-employee` dan `/api/company/fire-employee` yang berjalan berdampingan dengan endpoint RESTful baru `/api/company/employees/:email/deactivate`. Jika klien lama memanggil endpoint legasi, terdapat risiko field baru tidak terinisialisasi secara sempurna.

### 8.3 Kendala Arsitektural Menghadapi Pekerja Freelance

- Skema `users/{email}.idCompany` yang bertipe *scalar string tunggal* membuat platform Vorce secara fundamental **tidak mendukung multi-company concurrency**.
- Seorang pekerja lepas (*freelancer*) yang mengerjakan proyek di Perusahaan A tidak bisa menerima penugasan dari Perusahaan B menggunakan akun email yang sama.
- Jika V3 ingin mendukung freelancer profesional lintas perusahaan, arsitektur data hubungan kerja harus dipisahkan dari tabel induk user dan dimodelkan sebagai hubungan relasional many-to-many.

---

## 9. Kesimpulan Kesiapan Backend Menghadapi V3

### Skor Kesiapan per Area

```text
┌───────────────────────────────────────────────┬──────────┬────────────────────────┐
│ Area Pengembangan                             │ Kesiapan │ Status Rekayasa        │
├───────────────────────────────────────────────┼──────────┼────────────────────────┤
│ 1. Task Management Fondasi (CRUD, Attachment) │ 60%      │ Perlu Refactor & Fitur │
│ 2. Project-Based Task Container               │ 0%       │ Harus Dibuat dari Awal │
│ 3. Pembobotan & Poin Kinerja Task             │ 0%       │ Harus Dibuat dari Awal │
│ 4. Performance Management & Scoring Engine    │ 5%       │ Harus Dibuat dari Awal │
│ 5. Employee Management (Phase 1 Source)       │ 80%      │ Sudah Mapan (Tersedia) │
│ 6. Employment Contract Management             │ 0%       │ Harus Dibuat dari Awal │
│ 7. Payroll & Slip Gaji Engine                 │ 0%       │ Harus Dibuat dari Awal │
└───────────────────────────────────────────────┴──────────┴────────────────────────┘
```

### Rekomendasi Langkah Teknis untuk Tim Backend

1. **Pertahankan Fondasi Employee Management Phase 1:**
   Gunakan `companies/{companyId}/employees/{email}` sebagai jangkar utama seluruh data kepegawaian. Jangan kembali ke pembacaan langsung dari root `users`.
2. **Lakukan Refactor Otorisasi & Perbaikan Bug Tugas Terlebih Dahulu:**
   Tutup celah keamanan pada `GET /api/tugas/list` dan `POST /api/tugas/add-attachment`, serta simpan parameter `title` dan `priority` yang hilang sebelum menambahkan fitur baru.
3. **Bangun Entitas Project Sebelum Menghubungkan Bobot Poin:**
   Rancang struktur `companies/{companyId}/projects/{projectId}` dan pastikan field finansial dipisahkan secara tegas pada subcollection tersendiri agar aman dari kebocoran data ke pekerja.
4. **Pertahankan Prinsip: "Poin Bukan Uang":**
   Poin tugas harus menjadi indikator kontribusi kerja murni untuk evaluasi performa. Mekanisme kompensasi finansial (gaji/fee) harus dikelola oleh modul Payroll berdasarkan skema Kontrak Kerja, bukan dihitung secara ad-hoc di dalam dokumen task.
5. **Siapkan Kompatibilitas Mundur untuk Task Lama:**
   Task yang sudah ada di Firestore tidak memiliki `projectId` dan `points`. Backend V3 harus memperlakukan task tanpa `projectId` sebagai "Tugas Mandiri / Tanpa Proyek" agar tidak menyebabkan error crash pada aplikasi klien yang sudah berjalan.

---
*Laporan audit backend ini disusun secara objektif berdasarkan pembacaan source code aktual Vorce untuk menjadi dasar diskusi perancangan arsitektur teknis V3 bersama tim UI/UX dan Frontend.*
