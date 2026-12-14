# VORCE V3 — FRONTEND INTEGRATION & HANDOFF GUIDE
## Project Management, Task Management V3, Performance Management & Phase 0 Security Changes

> **Target Pembaca:** Frontend Developer (Flutter Mobile & Web Admin) & Tim UI/UX  
> **Tanggal:** 29 November 2026  
> **Base URL API:** `https://asia-southeast2-<project-id>.cloudfunctions.net/api` (atau domain Cloud Run aktif Vorce)  
> **Prinsip Utama Integrasi:**
> - **READ (Baca Data):** Gunakan **Direct Firestore Read** langsung via Firestore SDK (0 endpoint `GET` baru untuk Project, Task V3, Point Ledger, dan Performance).
> - **WRITE (Mutasi Data):** **WAJIB** memanggil Backend REST API dengan header `Authorization: Bearer <token>`. Penulisan langsung dari Client SDK ditolak oleh `firestore.rules` (`allow write: if false`).

---

## 1. Apa yang Berubah & Checklist Wajib untuk Tim FE (Phase 0 Security Impact)

Sebelum membangun fitur V3, tim FE **wajib memperhatikan perubahan keamanan & perilaku endpoint lama** berikut agar tidak terjadi error setelah deploy backend:

| # | Endpoint / Modul | Perubahan di Backend | Yang Harus Dilakukan Tim FE |
|---|---|---|---|
| **1** | `POST /api/absensi` *(Check-in)* | Saat ini **soft-compat** (jika token dikirim akan divalidasi penuh; jika belum dikirim tetap jalan dengan warning log). | **Segera tambahkan header `Authorization: Bearer <token>`** pada request check-in di rilis FE berikutnya. Setelah semua user update, BE akan mengaktifkan `STRICT_CHECKIN_AUTH=true`. |
| **2** | `PUT /api/absensi/pulang`, `POST /api/absensi/transition-overtime`, `PUT /api/absensi/overtime/checkout` | Kini memakai middleware `verifyToken` penuh + validasi `idCompany` + validasi pemilik record. Token palsu/expired langsung ditolak `403`. | Pastikan selalu mengirim JWT Vorce atau Firebase ID Token yang masih aktif (`getIdToken()`). |
| **3** | `GET /api/absensi/HomeA` & `GET /api/absensi/indie` | `/HomeA` dikunci **Admin Only** + `idCompany` sama. `/indie` dikunci milik sendiri untuk non-admin. Response kini **menambahkan field baru**: `status`, `isEarly`, `earlyArrivalMinutes`, `kedatanganAwal`, `checkoutMethod`, `hasOvertime`, `overtimeId`, `overtimeStatus`, `overtimeRecognizedMinutes`, `scheduledShiftStart`, `scheduledShiftEnd`, `systemClosedAt`, `employeeEmail`. | Tidak ada breaking change untuk field lama; FE bisa langsung memanfaatkan field baru tersebut atau membaca Firestore langsung. |
| **4** | `GET /api/tugas/list`, `GET /api/izin/list`, `GET /api/reimburse/list` | Untuk non-admin (`staff`), kini **hanya mengembalikan data milik user yang login** (sebelumnya mengembalikan data seluruh perusahaan). | Pastikan UI Staff tidak berasumsi bisa melihat izin/reimburse/task milik rekan lain dari endpoint ini. |
| **5** | `GET /api/company/employees` & `GET /api/company/employees/:email` | Field `gaji` otomatis **dihapus dari response** jika requester bukan Admin dan bukan pemilik profil. Bug `attendanceThisMonthCount` yang sebelumnya mentok di 5 sudah diperbaiki. | Handle `gaji` secara nullable (`emp['gaji'] ?? null`) di UI Staff. |
| **6** | `GET /api/arsip/Kinerja`, `/stat*`, `/export/*` | `/Kinerja` & `/stat*` kini wajib `verifyToken` **Admin Only**. Link download Excel di email (`/export/*`) kini menyertakan `?token=...` yang berlaku **24 jam** (atau header `Authorization: Bearer <adminToken>` jika dipanggil dari app). | Pastikan panggilan `/Kinerja` dan `/stat*` memakai token Admin valid. Link di email bekerja otomatis tanpa ubahan FE. |
| **7** | `POST /api/tugas/add-attachment`, `POST /api/tugas/update-status`, `DELETE /api/tugas/delete/:taskId` | Tetap jalan untuk **Task Legacy** (tanpa `schemaVersion`). Jika dipanggil untuk **Task V3 (`schemaVersion == 3`)**, backend menolak dengan HTTP `400` (`USE_V3_ENDPOINT` / `USE_V3_CANCEL`). | Cek `task.schemaVersion == 3` di FE. Jika V3, arahkan tombol aksi ke endpoint `/api/tugas/v3/*`. |
| **8** | `firestore.rules` & `firestore.indexes.json` | Sudah ditambahkan ke repositori dan didaftarkan di `firebase.json`. | **Penting saat deploy:** Pastikan DevOps/BE menjalankan `firebase deploy --only firestore:rules,firestore:indexes,functions` sebelum FE mencoba query V3. |

---

## 2. Helper Wajib di Frontend (`sanitizeEmailKey` & `periodMonth`)

Beberapa key map dan Document ID di Firestore memakai format email yang disanitasi agar aman dari karakter `.` dan `@`. **Gunakan fungsi yang persis sama di Flutter/Web:**

```dart
// Dart / Flutter Helper — WAJIB sama dengan backend `helper/authHelper.js`
String sanitizeEmailKey(String email) {
  return email
      .trim()
      .toLowerCase()
      .replaceAll('@', '_at_')
      .replaceAll('.', '_dot_');
}

// Contoh hasil:
// "Budi.Santoso@vorce.id" -> "budi_dot_santoso_at_vorce_dot_id"
```

---

## 3. Panduan Direct Firestore Read (Collection, Doc ID, Exact Keys & Query)

Seluruh koleksi di bawah ini berada di bawah `companies/{companyId}/...` (kecuali `notifications` di `users/{email}/notifications`). **Semua koleksi ini bersifat Read-Only dari Client SDK (`allow write: if false`).**

### 3.1 Koleksi Project — `companies/{companyId}/projects/{projectId}`

**Hak Baca Firestore Rules:** Semua anggota perusahaan (`isCompanyMember`).

| Key Field | Tipe | Keterangan & Penggunaan di FE |
|---|---|---|
| `companyId` | `String` | ID perusahaan |
| `name` | `String` | Nama project |
| `description` | `String` | Deskripsi project |
| `status` | `String` | `"ongoing"` \| `"completed"` \| `"archived"` \| `"cancelled"` |
| `startDate` | `Timestamp?` | Opsional (bisa `null`) |
| `endDate` | `Timestamp?` | Opsional (bisa `null`) |
| `picEmails` | `List<String>` | Array email lowercase PIC. **Dipakai FE untuk query & gating tombol PIC!** |
| `pics` | `List<Map>` | `[{ email, name, photoURL, assignedAt, assignedBy }]` untuk tampilan avatar/nama PIC |
| `maxPoint` | `num` | Plafon maksimal Point |
| `allocatedPoint` | `num` | Point yang sedang dialokasikan pada Task aktif (belum di-ACC) |
| `awardedPoint` | `num` | Point yang sudah final diberikan setelah Task di-ACC |
| `maxBudget` | `num` | Plafon maksimal anggaran operasional *(FE atur tampil/sembunyi sesuai role)* |
| `allocatedBudget` | `num` | Total anggaran operasional yang dialokasikan ke Task |
| `taskStats` | `Map` | `{ total, active, completed, cancelled }` |
| `createdBy`, `createdAt`, `updatedAt` | `String / Timestamp` | Metadata |
| `completedAt`, `archivedAt`, `cancelledAt`, `cancellationReason` | `Timestamp? / String?` | Metadata status akhir |

**Rumus Sisa Plafon di FE:**
- `remainingPoint = maxPoint - allocatedPoint - awardedPoint`
- `remainingBudget = maxBudget - allocatedBudget`

**Contoh Query Flutter:**
```dart
// 1. Daftar Project aktif (ongoing)
FirebaseFirestore.instance
    .collection('companies').doc(companyId)
    .collection('projects')
    .where('status', isEqualTo: 'ongoing')
    .orderBy('createdAt', descending: true)
    .snapshots();

// 2. Daftar Project yang saya kelola sebagai PIC
FirebaseFirestore.instance
    .collection('companies').doc(companyId)
    .collection('projects')
    .where('picEmails', arrayContains: myEmail.toLowerCase())
    .orderBy('updatedAt', descending: true)
    .snapshots();
```

---

### 3.2 Koleksi Task V3 — `companies/{companyId}/tasks/{taskId}`

**Hak Baca Firestore Rules:** Semua anggota perusahaan (`isCompanyMember`).

| Key Field | Tipe | Keterangan & Penggunaan di FE |
|---|---|---|
| `schemaVersion` | `int` | **`3`** untuk Task V3. Jika `null` / tidak ada $\rightarrow$ **Task Legacy**! |
| `companyId` | `String` | ID perusahaan |
| `projectId` | `String` | ID project induk |
| `projectName` | `String` | Nama project (denormalized untuk kartu cepat) |
| `picEmail` | `String` | Email PIC pembuat task |
| `title` | `String` | Judul task |
| `description` | `String` | Deskripsi task |
| `priority` | `String` | `"low"` \| `"medium"` \| `"high"` \| `"urgent"` |
| `status` | `String` | `"in_progress"` \| `"submitted"` \| `"revision_requested"` \| `"approved"` \| `"cancelled"` |
| `pointPerAssignee` | `num` | Bobot Point awal per pekerja (penuh, tidak dibagi) |
| `totalAllocatedPoint` | `num` | `pointPerAssignee * assignedTo.length` |
| `totalFinalPoint` | `num?` | Diisi total final Point semua assignee setelah `approved` |
| `budget` | `num` | Alokasi anggaran operasional task *(FE atur tampil/sembunyi sesuai role)* |
| `assignedTo` | `List<String>` | Array email lowercase assignee (untuk query `array-contains`) |
| `assignedToName`, `assignedToPhoto` | `List<String?>` | Snapshot nama & foto |
| `assignments` | `Map<String, Map>` | Map dengan key **`sanitizeEmailKey(email)`**! Isi tiap item:<br>`{ email, name, photoURL, initialPoint, adjustmentPoint, finalPoint, adjustmentReason, adjustedBy, adjustedAt }` |
| `startDate` | `Timestamp?` | Opsional |
| `initialDeadline` | `Timestamp` | Deadline awal saat task dibuat (tidak pernah berubah) |
| `currentDeadline` | `Timestamp` | Deadline aktif (berubah jika diperpanjang PIC) |
| `deadlineExtensionCount` | `int` | Berapa kali deadline diperpanjang |
| `firstSubmittedAt`, `lastSubmittedAt` | `Timestamp?` | Waktu pengumpulan pertama & terakhir |
| `lastSubmittedBy`, `lastSubmissionId` | `String?` | Siapa yang mengumpulkan (1 org wakil grup) & ID submission terbaru |
| `isLateSubmission` | `bool?` | Ketepatan waktu berbasis `lastSubmittedAt > currentDeadline` (**bukan** `approvedAt`) |
| `revisionCount` | `int` | Jumlah revisi yang diminta PIC |
| `lastRevisionNotes`, `lastRevisionAt`, `lastRevisionBy` | `String? / Timestamp?` | Catatan revisi terakhir dari PIC |
| `approvedAt`, `approvedBy`, `approvalNotes` | `Timestamp? / String?` | Metadata approval |
| `cancelledAt`, `cancelledBy`, `cancellationReason` | `Timestamp? / String?` | Metadata pembatalan |

**Cara Membaca Point Individual dari `assignments` di FE:**
```dart
final myKey = sanitizeEmailKey(myEmail);
final myAssignment = task['assignments']?[myKey];
// myAssignment['initialPoint'], myAssignment['adjustmentPoint'], myAssignment['finalPoint'], myAssignment['adjustmentReason']
```

**Contoh Query Flutter:**
```dart
// 1. Semua Task dalam 1 Project
FirebaseFirestore.instance
    .collection('companies').doc(companyId)
    .collection('tasks')
    .where('projectId', isEqualTo: projectId)
    .orderBy('updatedAt', descending: true)
    .snapshots();

// 2. Semua Task V3 yang ditugaskan ke saya
FirebaseFirestore.instance
    .collection('companies').doc(companyId)
    .collection('tasks')
    .where('assignedTo', arrayContains: myEmail.toLowerCase())
    .orderBy('currentDeadline', descending: false)
    .snapshots();
```

---

### 3.3 Subcollection Bukti & Histori Task

1. **Riwayat Submission:** `companies/{companyId}/tasks/{taskId}/submissions/{submissionId}` (`orderBy('submittedAt', descending: true)`)
   - Exact Keys: `cycleNumber`, `submittedBy`, `submittedByName`, `notes`, `files` (`[{ fileId, fileName, fileUrl, mimeType, size }]`), `submittedAt`, `isLateAtSubmission`, `reviewStatus` (`"pending"` | `"revision_requested"` | `"approved"`), `reviewedBy`, `reviewedAt`, `revisionNotes`.
2. **Histori Event & Perpanjangan Deadline:** `companies/{companyId}/tasks/{taskId}/events/{eventId}` (`orderBy('createdAt', descending: true)`)
   - Exact Keys: `type` (`"TASK_CREATED"` | `"TASK_UPDATED"` | `"ASSIGNEE_OR_TASK_UPDATED"` | `"SUBMITTED"` | `"RESUBMITTED"` | `"REVISION_REQUESTED"` | `"DEADLINE_EXTENDED"` | `"APPROVED"` | `"CANCELLED"`), `actorEmail`, `actorName`, `createdAt`, plus detail per tipe:
     - `DEADLINE_EXTENDED`: `oldDeadline`, `newDeadline`, `reason`
     - `REVISION_REQUESTED`: `revisionNumber`, `notes`, `submissionId`
     - `APPROVED`: `totalFinalPoint`, `isLateSubmission`, `approvalNotes`, `assigneeResults[]`
     - `CANCELLED`: `reason`, `releasedPoint`, `releasedBudget`, `cascadeFromProject?`

---

### 3.4 Performance Bulanan — `companies/{companyId}/performance_monthly/{YYYY-MM}_{safeEmail}`

> **0 GET API! Cukup 1 Firestore Read per karyawan per bulan!**

**Pola Document ID:** `"${year}-${monthPadded}_${sanitizeEmailKey(email)}"`  
Contoh untuk Budi bulan Desember 2026: `2026-12_budi_at_vorce_dot_id`

**Hak Baca Firestore Rules:** Admin (semua karyawan) atau karyawan pemilik (`employeeEmail == myEmail`).

| Blok | Exact Keys di Dalam Dokumen | Catatan Penting |
|---|---|---|
| **Root** | `companyId`, `periodMonth` (`"YYYY-MM"`), `employeeEmail`, `employeeName`, `updatedAt` | Dokumen otomatis terbentuk saat event pertama bulan itu terjadi. Jika doc tidak ada (`!snap.exists`), tampilkan nilai default `0`. |
| **`taskPerformance`** | `totalPoint`, `completedTaskCount`, `onTimeTaskCount`, `lateTaskCount`, `positiveAdjustmentTotal`, `negativeAdjustmentTotal`, `projectBreakdown` (`Map<projectId, { projectName, point, taskCount }>`) | **Satu-satunya sumber Point.** Bertambah hanya saat Task di-ACC. |
| **`attendanceStats`** | `totalPresent`, `onTimeCount`, `lateCount`, `totalLateMinutes`, `earlyArrivalCount`, `totalEarlyMinutes`, `activityPoints`, `earlyBonusPoints`, `latePenaltyPoints`, `completedCheckoutCount`, `forgotCheckoutCount`, `totalWorkMinutes`, `approvedLeaveCount`, `approvedLeaveDays` | **Statistik kehadiran & Poin Keaktifan** (terpisah dari `taskPerformance.totalPoint`; tanpa `alpha`).<br>**Rumus Poin Keaktifan per check-in:**<br>- Datang lebih awal: `+1 poin/menit` (di-cap max **`+30`** per shift)<br>- Terlambat (melewati `lateTolerance`): **`-1 poin/menit`** (tanpa batas bawah, boleh negatif mis. `-60`)<br>- Tepat waktu / dalam toleransi: `0`<br>- `activityPoints = earlyBonusPoints + latePenaltyPoints` (di dokumen `absensi` juga disimpan field `activityPoint` per hari & dikembalikan pada response `POST /api/absensi`). |
| **`overtimeStats`** | `totalSessions`, `completedSessions`, `forgotCheckoutSessions`, `totalActualMinutes`, `totalRecognizedMinutes` | **Statistik faktual saja** (tidak menghasilkan Point). |

**Contoh Query Flutter:**
```dart
// 1. Performance 1 karyawan pada 1 bulan (1 Document Read!)
final docId = '2026-12_${sanitizeEmailKey(targetEmail)}';
FirebaseFirestore.instance
    .collection('companies').doc(companyId)
    .collection('performance_monthly').doc(docId)
    .snapshots();

// 2. Leaderboard / Rekap bulanan semua karyawan (Admin Only)
FirebaseFirestore.instance
    .collection('companies').doc(companyId)
    .collection('performance_monthly')
    .where('periodMonth', isEqualTo: '2026-12')
    .orderBy('taskPerformance.totalPoint', descending: true)
    .snapshots();
```

---

### 3.5 Task Performance per Project — `companies/{companyId}/project_performance/{projectId}_{safeEmail}`

**Pola Document ID:** `"${projectId}_${sanitizeEmailKey(email)}"`  
**Hak Baca Firestore Rules:** Admin, PIC Project terkait, atau karyawan pemilik.  
**Exact Keys:** `companyId`, `projectId`, `projectName`, `employeeEmail`, `employeeName`, `totalPoint`, `completedTaskCount`, `onTimeTaskCount`, `lateTaskCount`, `lastApprovedAt`, `updatedAt`.

```dart
// Semua perolehan Point pekerja pada 1 Project
FirebaseFirestore.instance
    .collection('companies').doc(companyId)
    .collection('project_performance')
    .where('projectId', isEqualTo: projectId)
    .orderBy('totalPoint', descending: true)
    .snapshots();
```

---

### 3.6 Point Ledger (Riwayat Perolehan & Penyesuaian Point) — `companies/{companyId}/point_ledger/{entryId}`

**Hak Baca Firestore Rules:** Admin, PIC Project terkait, atau karyawan pemilik.  
**Exact Keys:** `companyId`, `projectId`, `projectName`, `taskId`, `taskTitle`, `employeeEmail`, `employeeName`, `initialPoint`, `adjustmentPoint`, `finalPoint`, `adjustmentReason`, `isLateSubmission`, `submittedAt`, `approvedAt`, `approvedBy`, `periodMonth`, `createdAt`.

```dart
// Riwayat Point 1 karyawan pada bulan tertentu
FirebaseFirestore.instance
    .collection('companies').doc(companyId)
    .collection('point_ledger')
    .where('employeeEmail', isEqualTo: targetEmail.toLowerCase())
    .where('periodMonth', isEqualTo: '2026-12')
    .orderBy('approvedAt', descending: true)
    .snapshots();
```

---

### 3.7 In-App Notifications — `users/{email}/notifications/{notifId}`

- Exact Keys: `title`, `body`, `type`, `data` (`{ companyId, projectId?, taskId?, finalPoint?, ... }`), `isRead`, `createdAt`.
- Daftar `type` baru V3:
  - `project_pic_assigned`, `project_cancelled`
  - `task_assigned`, `task_submitted`, `task_revision`, `task_deadline_extended`, `task_approved`, `task_cancelled`
  - `auto_checkout_attendance`, `auto_checkout_overtime`
- FE diizinkan oleh Firestore Rules untuk mengupdate field `isRead: true` dan `readAt: Timestamp.now()` secara langsung tanpa perlu API!

---

## 4. Kontrak API Mutasi V3 (Request & Response)

Semua endpoint di bawah wajib menyertakan header:
```http
Authorization: Bearer <jwt_atau_firebase_id_token>
Content-Type: application/json
```

Format Error Standar semua endpoint V3:
```json
{
  "success": false,
  "code": "ERROR_CODE",
  "message": "Pesan error dalam bahasa Indonesia siap ditampilkan ke user"
}
```

---

### 4.1 Project Management Endpoints (`/api/projects`) — **Admin Only**

#### 1) `POST /api/projects` — Buat Project Baru
**Request Body:**
```json
{
  "name": "Peluncuran Aplikasi V3",
  "description": "Pengembangan fitur Project, Task & Performance",
  "startDate": "2026-12-01T00:00:00.000Z",
  "endDate": "2026-12-31T23:59:59.000Z",
  "maxPoint": 1000,
  "maxBudget": 15000000,
  "picEmails": ["pic_staff@vorce.id", "admin2@vorce.id"]
}
```
> *Catatan: `description`, `startDate`, dan `endDate` bersifat opsional (boleh `null` atau tidak dikirim). Status awal otomatis `"ongoing"`.*

**Response `201 Created`:**
```json
{
  "success": true,
  "message": "Project berhasil dibuat.",
  "data": {
    "id": "proj_abc123",
    "companyId": "comp_vorce",
    "name": "Peluncuran Aplikasi V3",
    "status": "ongoing",
    "picEmails": ["pic_staff@vorce.id", "admin2@vorce.id"],
    "pics": [{ "email": "pic_staff@vorce.id", "name": "Budi", "photoURL": "..." }],
    "maxPoint": 1000,
    "allocatedPoint": 0,
    "awardedPoint": 0,
    "remainingPoint": 1000,
    "maxBudget": 15000000,
    "allocatedBudget": 0,
    "remainingBudget": 15000000
  }
}
```
**Error Codes:** `400 MISSING_NAME / INVALID_MAX_POINT / INVALID_MAX_BUDGET / MISSING_PIC / INVALID_COMPANY_MEMBER / INVALID_DATE_RANGE`, `403 ADMIN_ONLY`.

---

#### 2) `PATCH /api/projects/:projectId` — Ubah Info & Plafon Project
**Request Body** *(kirim hanya field yang diubah)*:
```json
{
  "name": "Peluncuran Aplikasi V3 (Revisi)",
  "maxPoint": 1200,
  "maxBudget": 20000000,
  "endDate": "2027-01-15T23:59:59.000Z"
}
```
**Response `200 OK`:** `{ "success": true, "message": "Project berhasil diperbarui.", "data": { ...project } }`  
**Error Codes:** `400 CEILING_BELOW_USED / BUDGET_BELOW_ALLOCATED`, `403 ADMIN_ONLY`, `404 PROJECT_NOT_FOUND`, `409 PROJECT_LOCKED`.

---

#### 3) `PUT /api/projects/:projectId/pics` — Ubah Daftar PIC Project
**Request Body:**
```json
{
  "picEmails": ["pic_baru@vorce.id", "admin2@vorce.id"]
}
```
**Response `200 OK`:** `{ "success": true, "message": "Daftar PIC project berhasil diperbarui.", "data": { ...project } }`  
**Error Codes:** `400 MISSING_PIC / INVALID_COMPANY_MEMBER`, `403 ADMIN_ONLY`, `409 PROJECT_LOCKED`.

---

#### 4) `POST /api/projects/:projectId/status` — Ubah Status Project (Termasuk Cascade Cancel)
**Request Body:**
```json
{
  "status": "cancelled",
  "reason": "Proyek dihentikan atas permintaan klien"
}
```
- Nilai `status`: `"ongoing"` | `"completed"` | `"archived"` | `"cancelled"`.
- **Perilaku `cancelled`:** Semua Task aktif (`in_progress`, `submitted`, `revision_requested`) di dalam Project ini **otomatis dibatalkan** dan saldo `allocatedPoint`/`allocatedBudget`-nya dilepaskan. Task yang sudah `approved` tetap utuh dan Point-nya tetap tercatat di Performance. **Tampilkan dialog konfirmasi di FE sebelum memanggil status `cancelled`!**

**Response `200 OK`:**
```json
{
  "success": true,
  "message": "Status project berhasil diubah menjadi cancelled.",
  "data": { "...project..." },
  "cascadeSummary": {
    "cancelledTaskCount": 3,
    "releasedPoint": 60,
    "releasedBudget": 4500000
  }
}
```

---

### 4.2 Task V3 Endpoints (`/api/tugas/v3`) — **PIC Project / Assignee**

#### 1) `POST /api/tugas/v3` — Buat Task Baru (**PIC Project Only**)
**Request Body:**
```json
{
  "projectId": "proj_abc123",
  "title": "Integrasi Halaman Pembayaran",
  "description": "Implementasi UI dan verifikasi transaksi",
  "priority": "high",
  "assignedTo": ["budi@vorce.id", "siti@vorce.id"],
  "pointPerAssignee": 10,
  "budget": 1500000,
  "startDate": "2026-12-02T00:00:00.000Z",
  "deadline": "2026-12-10T17:00:00.000Z"
}
```
> *Catatan: `pointPerAssignee: 10` dengan 2 assignee mengalokasikan **20 Point** dari plafon Project (10 penuh per orang). `budget` opsional (default `0`). `startDate` opsional.*

**Response `201 Created`:**
```json
{
  "success": true,
  "message": "Task V3 berhasil dibuat.",
  "data": { "id": "task_001", "schemaVersion": 3, "status": "in_progress", "totalAllocatedPoint": 20, "..." : "..." },
  "projectBalance": {
    "maxPoint": 1000, "allocatedPoint": 20, "awardedPoint": 0, "remainingPoint": 980,
    "maxBudget": 15000000, "allocatedBudget": 1500000, "remainingBudget": 13500000
  }
}
```
**Error Codes:** `400 POINT_CEILING_EXCEEDED / BUDGET_CEILING_EXCEEDED / INVALID_COMPANY_MEMBER`, `403 NOT_PROJECT_PIC` *(termasuk jika dipanggil Admin yang bukan PIC!)*, `409 PROJECT_NOT_ONGOING`.

---

#### 2) `PATCH /api/tugas/v3/:taskId` — Edit Task / Tambah-Lepas Assignee / Ubah Point & Budget (**PIC Project Only**)
**Request Body** *(kirim field yang diubah; jangan kirim `deadline` di sini)*:
```json
{
  "title": "Integrasi Pembayaran v2",
  "assignedTo": ["budi@vorce.id"],
  "pointPerAssignee": 12,
  "budget": 1000000
}
```
**Response `200 OK`:** `{ "success": true, "message": "Task V3 berhasil diperbarui.", "data": { ...task }, "projectBalance": { ... } }`  
**Error Codes:** `400 USE_EXTEND_DEADLINE_ENDPOINT / POINT_CEILING_EXCEEDED / BUDGET_CEILING_EXCEEDED`, `403 NOT_PROJECT_PIC`, `409 TASK_LOCKED`.

---

#### 3) `POST /api/tugas/v3/:taskId/submit` — Kirim / Kirim Ulang Bukti Pekerjaan (**Assignee Only — 1 Orang Wakil Grup**)
> *Alur file: Upload file bukti dulu via endpoint `/api/berkas/upload` atau `/api/berkas/presign` + `/confirm-upload`, lalu kirim array `fileIds` ke endpoint ini.*

**Request Body:**
```json
{
  "notes": "Semua halaman dan pengujian sudah selesai",
  "fileIds": ["file_doc_001", "file_doc_002"]
}
```
**Response `201 Created`:**
```json
{
  "success": true,
  "message": "Hasil tugas berhasil dikirim untuk direview PIC.",
  "data": {
    "submissionId": "sub_xyz",
    "status": "submitted",
    "cycleNumber": 1,
    "submittedAt": "2026-12-10T16:30:00.000Z",
    "isLateAtSubmission": false,
    "files": [{ "fileId": "file_doc_001", "fileName": "bukti.pdf", "fileUrl": "https://cdn.vorce.id/..." }]
  }
}
```
**Error Codes:** `400 EMPTY_SUBMISSION`, `403 NOT_ASSIGNEE`, `404 FILE_NOT_FOUND`, `409 INVALID_STATUS`.

---

#### 4) `POST /api/tugas/v3/:taskId/request-revision` — Minta Revisi (**PIC Project Only**)
**Request Body:**
```json
{
  "revisionNotes": "Mohon perbaiki tampilan error state di layar checkout"
}
```
**Response `200 OK`:**
```json
{
  "success": true,
  "message": "Permintaan revisi berhasil dikirim ke pekerja.",
  "data": {
    "taskId": "task_001",
    "status": "revision_requested",
    "revisionCount": 1,
    "revisionNotes": "Mohon perbaiki tampilan error state di layar checkout",
    "requestedAt": "2026-12-11T09:00:00.000Z"
  }
}
```
**Error Codes:** `400 NOTES_REQUIRED`, `403 NOT_PROJECT_PIC`, `409 INVALID_STATUS`.

---

#### 5) `POST /api/tugas/v3/:taskId/extend-deadline` — Perpanjang Deadline (**PIC Project Only**)
**Request Body:**
```json
{
  "newDeadline": "2026-12-15T17:00:00.000Z",
  "reason": "Tambahan ruang lingkup revisi integrasi webhook"
}
```
**Response `200 OK`:**
```json
{
  "success": true,
  "message": "Deadline tugas berhasil diperpanjang.",
  "data": {
    "taskId": "task_001",
    "initialDeadline": "2026-12-10T17:00:00.000Z",
    "oldDeadline": "2026-12-10T17:00:00.000Z",
    "currentDeadline": "2026-12-15T17:00:00.000Z",
    "deadlineExtensionCount": 1,
    "reason": "Tambahan ruang lingkup revisi integrasi webhook"
  }
}
```
**Error Codes:** `400 DEADLINE_NOT_EXTENDED / REASON_REQUIRED`, `403 NOT_PROJECT_PIC` *(Admin non-PIC ditolak!)*, `409 TASK_LOCKED`.

---

#### 6) `POST /api/tugas/v3/:taskId/approve` — Setujui Task & Adjustment Point Individual (**PIC Project Only**)
**Request Body:**
```json
{
  "adjustments": [
    { "email": "budi@vorce.id", "adjustmentPoint": 2, "reason": "Inisiatif membuat dokumentasi tambahan" },
    { "email": "siti@vorce.id", "adjustmentPoint": -1, "reason": "Ada 1 bagian minor yang dikerjakan ulang" }
  ],
  "approvalNotes": "Hasil akhir sangat memuaskan",
  "zone": "Asia/Jakarta"
}
```
> *Catatan:*
> - `adjustments` boleh kosong (`[]`) jika semua pekerja mendapat Point sesuai `initialPoint` tanpa perubahan.
> - Jika `adjustmentPoint != 0`, field `reason` **wajib diisi**.
> - **Hard Block:** Jika total final Point melewati `Maximum Point` Project, backend menolak dengan `400 POINT_CEILING_EXCEEDED`.
> - Setelah `approved`, Task bersifat **FINAL** dan Point otomatis masuk ke `point_ledger`, `performance_monthly`, dan `project_performance`.

**Response `200 OK`:**
```json
{
  "success": true,
  "message": "Tugas berhasil disetujui dan Point telah dicatat ke Performance.",
  "data": {
    "taskId": "task_001",
    "status": "approved",
    "approvedAt": "2026-12-12T10:15:00.000Z",
    "periodMonth": "2026-12",
    "isLateSubmission": false,
    "totalFinalPoint": 21,
    "finalAssignments": [
      { "email": "budi@vorce.id", "name": "Budi Santoso", "initialPoint": 10, "adjustmentPoint": 2, "finalPoint": 12, "adjustmentReason": "Inisiatif membuat dokumentasi tambahan" },
      { "email": "siti@vorce.id", "name": "Siti Aminah", "initialPoint": 10, "adjustmentPoint": -1, "finalPoint": 9, "adjustmentReason": "Ada 1 bagian minor yang dikerjakan ulang" }
    ],
    "projectBalance": {
      "maxPoint": 1000, "allocatedPoint": 0, "awardedPoint": 21, "remainingPoint": 979,
      "maxBudget": 15000000, "allocatedBudget": 1500000, "remainingBudget": 13500000
    }
  }
}
```
**Error Codes:** `400 POINT_CEILING_EXCEEDED / ADJUSTMENT_REASON_REQUIRED / NEGATIVE_FINAL_POINT`, `403 NOT_PROJECT_PIC`, `409 TASK_ALREADY_APPROVED / INVALID_STATUS`.

---

#### 7) `POST /api/tugas/v3/:taskId/cancel` — Batalkan Task & Kembalikan Plafon (**PIC Project Only**)
**Request Body:**
```json
{
  "reason": "Fitur dipindahkan ke kuartal berikutnya"
}
```
**Response `200 OK`:**
```json
{
  "success": true,
  "message": "Tugas berhasil dibatalkan dan alokasi plafon dikembalikan ke Project.",
  "data": {
    "taskId": "task_001",
    "status": "cancelled",
    "cancelledAt": "2026-12-05T11:00:00.000Z",
    "releasedPoint": 20,
    "releasedBudget": 1500000,
    "projectBalance": { "...updated..." }
  }
}
```
**Error Codes:** `400 REASON_REQUIRED`, `403 NOT_PROJECT_PIC`, `409 TASK_ALREADY_APPROVED / TASK_ALREADY_CANCELLED`.

---

## 5. Checklist UI/UX Kunci untuk Tim FE

1. **Gating Tombol Aksi:**
   - Tombol **Buat Project / Edit Project / Atur PIC / Ubah Status Project** $\rightarrow$ tampilkan hanya jika `user.role == 'admin'`.
   - Tombol **Buat Task / Edit Task / Minta Revisi / Perpanjang Deadline / Approve / Batalkan Task** $\rightarrow$ tampilkan **hanya jika `project.picEmails.contains(user.email.toLowerCase())`** (JANGAN hanya cek `role == 'admin'`!).
   - Tombol **Submit Hasil** $\rightarrow$ tampilkan jika `task.assignedTo.contains(user.email.toLowerCase())` dan status `in_progress` atau `revision_requested`.
2. **Visibilitas Budget & Point:**
   - **Budget (`maxBudget`, `allocatedBudget`, `task.budget`):** Tampilkan di UI hanya untuk Admin & PIC Project.
   - **Point:** Bukan rahasia finansial; FE/UIUX bebas menampilkan Point pada kartu Project, Task, dan profil Performance sesuai desain yang disepakati.
3. **Pemisahan Layar Performance:**
   - Tampilkan **3 tab / bagian terpisah** di halaman Performance: **Task Performance (Point)**, **Statistik Absensi**, dan **Statistik Lembur**. Jangan menggabungkan ketiganya ke dalam 1 angka skor tunggal.
4. **Kompatibilitas Task Lama:**
   - Task tanpa `schemaVersion == 3` dirender sebagai Task Legacy (tanpa badge Project/Point, status `Proses`/`Tunda`/`Selesai`).

