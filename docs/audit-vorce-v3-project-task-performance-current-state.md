# VORCE V3 — BACKEND CURRENT STATE AUDIT
## Project Management, Task Management, Performance Management, Attendance & Overtime

> **Dokumen:** Laporan Audit Kondisi Backend Aktual (*Current-State Technical Audit*)  
> **Peran:** Senior Backend Engineer & System Analyst  
> **Repositori:** `HORA-APIs` (`functions/`)  
> **Tanggal Audit:** 29 November 2026  
> **Basis Commit Terakhir:** `35cb507` (*Add attendance overtime tracking and auto-close*)  
> **Status:** Read-Only Technical Audit (Tidak ada perubahan, refactor, maupun penambahan source code)  
> **Target Pengguna Dokumen:** Backend Developer, Frontend Developer, Tim UI/UX, dan Product Owner sebagai acuan penyusunan *Implementation Plan Vorce V3*

---

## 1. Executive Summary

Audit ini memeriksa kondisi aktual seluruh source code backend Vorce (`functions/`) per **29 November 2026** terhadap lima pilar target pengembangan **Vorce V3**: **Project Management**, **Task Management**, **Performance Management**, **Attendance / Absensi**, dan **Overtime / Lembur**. Pemeriksaan dilakukan langsung terhadap route, helper, service, middleware, scheduler, Firestore trigger, serta perbandingan silang terhadap dokumentasi lama (`docs/audit-vorce-v3-current-state.md`, `docs-site/`, dan `docs/features/attendance-overtime/`).

### Ringkasan Kondisi Aktual per Pilar

| Pilar V3 | Status Kesiapan Aktual | Ringkasan Fakta di Source Code |
|---|---|---|
| **1. Project Management** | **0% (Not Available)** | Belum ada koleksi `projects`, route, service, plafon Maximum Point/Budget, maupun konsep PIC Project di seluruh backend. |
| **2. Task Management** | **~25% (Legacy / Primitive)** | Hanya tersedia 5 endpoint flat task list di `routes/tugas.js` (`companies/{id}/tasks`). Tidak ada relasi Project, tidak ada Point, tidak ada anggaran, tidak ada per-assignee status/submission/revision history, dan tidak ada notifikasi. |
| **3. Authorization & PIC** | **~35% (Binary RBAC Only)** | Hanya mengenal role biner `admin` dan `staff` pada level company (`users/{email}.role`). Belum ada authorization layer berbasis kepemilikan Project/PIC, dan masih terdapat celah bypass autentikasi di beberapa endpoint `absensi.js` serta `arsip.js`. |
| **4. Attendance / Absensi** | **~75% (Updated via `35cb507`)** | Sudah memiliki shift resolution (Master & Inline), early arrival, lateness, shift boundaries (`scheduledShiftStart`/`End`), Face ID berbasis upload berkas R2, dan scheduler auto-close `ForgotCheckout`. Namun autentikasi endpoint mutasi masih lemah, `HomeA`/`indie` belum mengembalikan field baru, dan index/rules Firestore belum ada di repositori. |
| **5. Overtime / Lembur** | **~70% (Implemented via `35cb507`)** | Koleksi `companies/{id}/overtimes`, transisi atomik `POST /api/absensi/transition-overtime`, `PUT /api/absensi/overtime/checkout`, capping 180 menit, dan auto-close 6 jam sudah ada di kode. Namun belum ada validasi `verifyToken` penuh, belum ada agregasi statistik Performance, belum terintegrasi dengan `employeeService.js` maupun `arsip.js`, dan belum ada notifikasi. |
| **6. Performance Management** | **0% (Not Available)** | Belum ada modul Task Performance (Point), belum ada agregator statistik Attendance/Overtime untuk Performance. Endpoint `GET /api/arsip/Kinerja` murni menjumlahkan jam hadir absensi. |

### Temuan Kritis Tingkat Eksekutif

1. **Perubahan Signifikan Sejak Audit 31 Oktober 2026:** Commit `35cb507` (15 November 2026) telah mengimplementasikan fondasi *Attendance & Overtime Enhancement* (early arrival, atomic transition lembur, capping 180 menit, dan Gen2 Cloud Scheduler auto-checkout) di `absensi.js`, `shiftScheduleService.js`, `scheduler.js`, dan `index.js`. Audit 31 Oktober 2026 dan dokumentasi `docs-site/docs/routes/absensi.md` **sudah usang** dan tidak mencerminkan kondisi kode terbaru.
2. **Project & PIC Sama Sekali Belum Ada:** Seluruh otorisasi Task saat ini di-hardcode menggunakan `req.user.role === "admin"` (`tugas.js:128, 345, 362, 371, 448`). Model ini **bertentangan langsung** dengan aturan V3 di mana Admin non-PIC tidak otomatis boleh mengelola Task, sementara Staff yang ditunjuk sebagai PIC wajib bisa membuat, mengelola, mereview, dan menyetujui Task.
3. **Model Multi-Assignee Task Tidak Kompatibel dengan Individual Point V3:** Task eksisting memakai array paralel (`assignedTo`, `assignedToName`, `assignedToPhoto`) dengan **satu `status` global** (`Proses`, `Tunda`, `Selesai`). Tidak ada struktur per-pekerja untuk mencatat alokasi Point awal, penyesuaian Point individual saat approval, maupun submission/revisi individual.
4. **Cacat Logika Overdue terhadap Approval Delay:** Perhitungan overdue di `tugas.js:84-96` membandingkan `finishedAt` (waktu Admin menekan `Selesai`) terhadap `deadline`. Jika karyawan melakukan submission sebelum deadline namun Admin baru menyetujui setelah deadline, sistem saat ini **keliru menandai karyawan terlambat** karena tidak menyimpan timestamp submission terpisah.
5. **Celah Keamanan Autentikasi & Isolasi Tenant:** Endpoint `POST /api/absensi` tidak memakai autentikasi sama sekali; endpoint `PUT /pulang`, `POST /transition-overtime`, `PUT /overtime/checkout`, serta hampir seluruh endpoint `arsip.js` hanya mengecek prefix string `"Bearer "` tanpa memverifikasi validitas JWT/Firebase token (`verifyToken`). Selain itu `GET /tugas/list`, `GET /izin/list`, `GET /reimburse/list`, `GET /absensi/HomeA`, dan `GET /absensi/indie` memiliki celah kontrol akses/isolasi data.
6. **Risiko Kegagalan Produksi pada Scheduler Auto-Checkout:** `scheduledAttendanceAutoCheckout` bergantung pada `collectionGroup("absensi")` dan `collectionGroup("overtimes")` dengan filter komposit `(status, autoCheckoutCutoff)`, namun file `firestore.indexes.json` dan `firestore.rules` **tidak ditemukan di repositori** sehingga status deploy index/rules di Firebase Console tidak dapat diverifikasi dari codebase.

---

## 2. Kondisi Project Management

### 2.1 Hasil Penelusuran Codebase

Penelusuran menyeluruh terhadap seluruh direktori `functions/routes/`, `functions/helper/`, `functions/scheduler/`, `functions/FCM/`, dan `functions/index.js` mengonfirmasi bahwa **belum ada implementasi Project Management sama sekali**.

- **Route / Endpoint:** Tidak ada route `/api/project` atau sejenisnya yang didaftarkan di [`functions/index.js:69-84`](file:///d:/Project/HORA-APIs/functions/index.js#L69-L84).
- **Koleksi Firestore:** Tidak ada koleksi `projects` (baik di root maupun sebagai subcollection di bawah `companies/{companyId}`).
- **Pencarian Kata Kunci `project` dan `pic`:** Satu-satunya kemunculan kata `Project` di seluruh `functions/` hanyalah komentar contoh nama folder email di [`functions/routes/inbox.js:258`](file:///d:/Project/HORA-APIs/functions/routes/inbox.js#L258) (`// Ini agar folder custom user (misal "Project A") tetap bisa dibuka`). Tidak ada satu pun referensi `pic`, `projectId`, `maxPoint`, atau `maxBudget`.
- **Dokumen Desain Lama:** Konsep Project sempat dibahas secara konseptual pada `docs/Vorce-Task-Improvement-Implementation-Design.md` dan `docs/Vorce-Task-Improvement-Discussion-UIUX-FE.md`, namun **belum satu baris pun diimplementasikan di backend**.

### 2.2 Perbandingan Kondisi Aktual vs Target V3 (Project Management)

| Kebutuhan Target V3 | Kondisi Aktual di Backend | Status |
|---|---|---|
| Entitas Project per perusahaan (tanpa Divisi/Subproject) | Tidak ada koleksi maupun model dokumen Project | **Not Available** |
| Pembuatan Project khusus Admin (nama, deskripsi, periode) | Tidak ada endpoint | **Not Available** |
| Plafon Project: `Maximum Point` & `Maximum Budget` (operasional, non-payroll) | Tidak ada field plafon maupun mekanisme tracking sisa/terpakai | **Not Available** |
| Penunjukan satu atau beberapa PIC (dari Staff maupun Admin) | Tidak ada entitas/atribut PIC di `companies`, `employees`, maupun `users` | **Not Available** |
| Pemisahan hak administratif Project (Admin) vs operasional Task/Point/Budget (PIC) | Tidak ada authorization layer berbasis Project | **Not Available** |
| Proteksi visibilitas nominal anggaran operasional Project | Tidak ada kebijakan penyembunyian field finansial per role/PIC | **Not Available** |

---

## 3. Kondisi Task Management

### 3.1 Inventarisasi Endpoint & Integrasi Terkait Task

Modul tugas dipasang pada path `/api/tugas` ([`functions/index.js:82`](file:///d:/Project/HORA-APIs/functions/index.js#L82)) dengan implementasi utama pada [`functions/routes/tugas.js`](file:///d:/Project/HORA-APIs/functions/routes/tugas.js), serta dikonsumsi oleh modul Arsip dan Core HR:

| Method | Path | Middleware | Lokasi Kode | Akses Aktual | Deskripsi Aktual |
|---|---|---|---|---|---|
| `GET` | `/api/tugas/list` | `verifyToken` | [`tugas.js:55-121`](file:///d:/Project/HORA-APIs/functions/routes/tugas.js#L55-L121) | Semua user company *(tanpa filter assignee)* | Mengambil seluruh task company (`orderBy updatedAt desc`) + hitung overdue saat read-time. |
| `POST` | `/api/tugas/create` | `verifyToken` | [`tugas.js:126-241`](file:///d:/Project/HORA-APIs/functions/routes/tugas.js#L126-L241) | `role === "admin"` | Membuat task flat untuk 1 atau banyak email karyawan. |
| `POST` | `/api/tugas/add-attachment` | `verifyToken` | [`tugas.js:246-306`](file:///d:/Project/HORA-APIs/functions/routes/tugas.js#L246-L306) | Semua user company *(tanpa cek assignee)* | Menambahkan komentar teks dan/atau metadata file ke array `attachments`. |
| `POST` | `/api/tugas/update-status` | `verifyToken` | [`tugas.js:311-437`](file:///d:/Project/HORA-APIs/functions/routes/tugas.js#L311-L437) | Admin atau email dalam `assignedTo` | Mengubah status global (`Proses`, `Tunda`, `Selesai`) + opsional lampiran. |
| `DELETE` | `/api/tugas/delete/:taskId` | `verifyToken` | [`tugas.js:442-498`](file:///d:/Project/HORA-APIs/functions/routes/tugas.js#L442-L498) | `role === "admin"` | Menghapus permanen (*hard delete*) dokumen task. Tidak ada soft-delete/cancel. |
| `GET` | `/api/arsip/stattugas` | Manual header check *(tanpa `verifyToken`)* | [`arsip.js:953-1006`](file:///d:/Project/HORA-APIs/functions/routes/arsip.js#L953-L1006) | Siapa pun dengan string `Bearer ` | Mengirim email link download laporan tugas berdasarkan `createdAt`. |
| `GET` | `/api/arsip/export/tugas` | **Tanpa Auth** | [`arsip.js:1011-1194`](file:///d:/Project/HORA-APIs/functions/routes/arsip.js#L1011-L1194) | Publik (siapa pun yg tahu `idperusahaan`) | Stream Excel matriks jumlah task harian (tgl 1–31) per `assignedToName` & status (`Proses`, `Tunda`, `Selesai`). |
| *(Internal)* | `getEmployeeDetail` | Via `company.js` | [`employeeService.js:291-368`](file:///d:/Project/HORA-APIs/functions/helper/employeeService.js#L291-L368) | Semua user company | Mengambil 20 task terbaru lalu filter di memory yang assigned ke user & `status !== "Selesai"`. |

> **Catatan CRUD:** Tidak ada endpoint `PUT`/`PATCH` untuk mengedit isi task, mengubah daftar assignee, maupun memperpanjang deadline.

### 3.2 Struktur Firestore & Field Aktual Dokumen Task

Path koleksi aktual: `companies/{companyId}/tasks/{taskId}` (flat subcollection tanpa subcollection turunan).

Berdasarkan [`tugas.js:190-206`](file:///d:/Project/HORA-APIs/functions/routes/tugas.js#L190-L206) dan [`tugas.js:40-49`](file:///d:/Project/HORA-APIs/functions/routes/tugas.js#L40-L49):

| Field Aktual | Tipe Data | Keterangan Implementasi Aktual |
|---|---|---|
| `companyId` | `string` | ID perusahaan. |
| `assignedTo` | `string[]` | Array email karyawan (data sangat lama mungkin berupa `string` tunggal, ditangani fallback di [`tugas.js:347`](file:///d:/Project/HORA-APIs/functions/routes/tugas.js#L347)). |
| `assignedToName` | `string[]` | Array nama yang di-snapshot saat `create` (tidak sinkron jika user ganti nama). |
| `assignedToPhoto` | `(string \| null)[]` | Array `photoURL` snapshot saat `create`. |
| `createdBy` | `string` | Email pembuat task (selalu Admin saat ini). |
| `description` | `string` | Deskripsi teks tugas. **Field `title` tidak pernah disimpan.** |
| `status` | `string` | `"Proses"` \| `"Tunda"` \| `"Selesai"`. |
| `statusCode` | `number` | `1` (Proses) \| `2` (Tunda) \| `3` (Selesai). |
| `attachments` | `Array<Object>` | Array berisi `{ id, type ("text"\|"file"), text, file?: { fileId, fileName, fileUrl, mimeType, size }, senderEmail, senderName, senderRole, createdAt }`. |
| `deadline` | `Timestamp \| null` | Satu nilai deadline tunggal tanpa riwayat perubahan/perpanjangan. |
| `finishedAt` | `Timestamp \| null` | Diisi `Timestamp.now()` saat status menjadi `"Selesai"`, di-reset ke `null` bila status kembali ke `"Proses"` atau `"Tunda"` ([`tugas.js:393`](file:///d:/Project/HORA-APIs/functions/routes/tugas.js#L393)). |
| `createdAt` | `Timestamp` | Waktu pembuatan task. |
| `updatedAt` | `Timestamp` | Waktu modifikasi terakhir. |

### 3.3 Flow Aktual Task Management

```mermaid
flowchart LR
    A["Admin: POST /api/tugas/create"] --> B["Status: Proses (1)\nassignedTo: [e1, e2]"]
    B -->|"Staff/Admin: add-attachment"| B
    B -->|"Staff/Admin: update-status -> Tunda"| C["Status: Tunda (2)\n(Berfungsi sbg In Review)"]
    C -->|"Admin Only: update-status -> Proses\n(Revisi, tanpa log terstruktur)"| B
    C -->|"Admin Only: update-status -> Selesai\n(finishedAt = now)"| D["Status: Selesai (3)"]
    B -.->|"Admin Only: update-status -> Selesai\n(Langsung selesai tanpa Tunda)"| D
    B -.->|"Admin Only: DELETE /delete/:taskId"| E["Hard Delete\n(Hilang dari DB)"]
```

### 3.4 Perbedaan Dokumentasi Lama (`docs-site/docs/routes/tugas.md`) vs Kode Aktual

| Item | Tertulis di `docs-site/docs/routes/tugas.md` | Fakta di `functions/routes/tugas.js` |
|---|---|---|
| Field `title` & `priority` | Ada di request body & skema dokumen (`tugas.md:35, 39, 110-111`) | **Tidak diekstrak dan tidak disimpan** (`tugas.js:136, 190-206`). Akibatnya `employeeService.js:362` selalu jatuh ke fallback `"Tugas"`. |
| Nama array assignee | `assignedNames`, `assignedPhotos` (`tugas.md:113-114`) | Aktualnya `assignedToName`, `assignedToPhoto` (`tugas.js:193-194`). |
| Status `Batal` (Code 4) | Didukung untuk Admin (`tugas.md:77, 86, 115`) | **Tidak ada.** `statusMap` hanya 3 status (`tugas.js:316-320`); mengirim `"Batal"` ditolak HTTP 400. |
| Filter `GET /tugas/list` | Karyawan hanya melihat task miliknya (`tugas.md:19, 94`) | Variabel `role` & `email` diekstrak (`tugas.js:57`) tetapi **tidak pernah dipakai memfilter query** (`tugas.js:59-65`). Semua staf bisa membaca semua task perusahaan. |
| Transisi `Selesai -> other` | Dinyatakan dilarang mundur (`tugas.md:85`) | **Tidak diblokir untuk Admin** (`tugas.js:378-387`). Admin bisa mengubah `Selesai` kembali ke `Proses`/`Tunda` dan me-reset `finishedAt` ke `null`. |
| Struktur `attachments` | `{ text, fileId, filePath, createdBy, createdAt }` (`tugas.md:119`) | Aktualnya `{ id, type, text, file: { fileId, fileName, fileUrl, mimeType, size }, senderEmail, senderName, senderRole, createdAt }` (`tugas.js:40-49`). |

### 3.5 Audit Keterbatasan Mendalam terhadap Target Task Management V3

1. **Multi-Assignee Global State (Blocker Utama V3):**
   - Seluruh pekerja dalam `assignedTo` berbagi **satu status global** (`task.status`). Jika Budi mengirim hasil dan mengubah status ke `Tunda`, status Siti ikut berubah ke `Tunda` meskipun Siti belum selesai.
   - Tidak ada entitas assignment individual sehingga mustahil menyimpan Point awal per pekerja, penyesuaian Point individual saat approval, atau bukti kerja per pekerja secara terpisah.
2. **Ketidakakuratan Overdue terhadap Waktu Submission (`tugas.js:81-97`):**
   - Kode membandingkan `finishedAt` (saat Admin klik `Selesai`) terhadap `deadline`.
   - Tidak ada field `submittedAt` (waktu submission pertama maupun terakhir). Jika pekerja submit sebelum deadline lalu review PIC tertunda melewati deadline, sistem menandai tugas sebagai **terlambat** — bertentangan langsung dengan aturan bisnis V3.
3. **Ketiadaan Histori Terstruktur (Submission, Revisi, Deadline, Approval, Point):**
   - Semua interaksi dicampur ke satu array `attachments` tanpa tipe event (`submission` vs `revision_request` vs `comment`).
   - Tidak ada pencatatan: siapa meminta revisi, kapan revisi diminta, alasan revisi terstruktur, siapa memperpanjang deadline, deadline lama vs baru, siapa menyetujui task (`approvedBy` tidak disimpan), maupun histori penyesuaian Point.
   - `logCompanyActivity` hanya menyimpan string bebas di `companies/{id}/logs` ([`tugas.js:411-417`](file:///d:/Project/HORA-APIs/functions/routes/tugas.js#L411-L417)), tidak bisa diagregasi sebagai histori terstruktur.
4. **Masalah Performa & Skalabilitas:**
   - `POST /create` melakukan sequential `await db.collection("users").doc(targetEmail).get()` di dalam loop `for` ([`tugas.js:168-181`](file:///d:/Project/HORA-APIs/functions/routes/tugas.js#L168-L181)), tidak memakai batch `db.getAll` seperti di `employeeService.js:85`.
   - `GET /list` tanpa pagination (`limit`), memuat seluruh dokumen task perusahaan sekaligus.
   - Array `attachments` tertanam langsung di dokumen task (rawan mendekati batas 1 MB Firestore jika diskusi/evidence panjang).
   - `getEmployeeDetail` di [`employeeService.js:291-294`](file:///d:/Project/HORA-APIs/functions/helper/employeeService.js#L291-L294) hanya mengambil 20 task terakhir perusahaan lalu memfilter di memory; jika perusahaan punya >20 task aktif, task milik karyawan tertentu bisa tidak muncul di profilnya.
5. **Tidak Ada Notifikasi Task:** Tidak ada FCM push notification maupun in-app notification saat task dibuat, di-submit, direvisi, diperpanjang deadline-nya, atau disetujui.
6. **Hard Delete Merusak Audit & Histori:** `DELETE /delete/:taskId` menghapus dokumen permanen tanpa jejak di koleksi `tasks`, dan jika kelak terhubung ke alokasi Point/Budget Project, hard delete dapat merusak konsistensi plafon Project.

### 3.6 Tabel Perbandingan Task Management: Aktual vs Target V3

| Aspek Task | Kondisi Aktual | Target V3 | Status |
|---|---|---|---|
| Judul & Prioritas | Tidak ada (`description` saja) | Judul, deskripsi, prioritas | **Not Available** |
| Relasi Project & PIC | Tidak ada (`companyId` saja) | Terikat ke `projectId` & PIC pengelola | **Not Available** |
| Multi-Assignee | Array paralel + 1 status global | Assignment individual per pekerja | **Needs Improvement** |
| Point per Pekerja & Penyesuaian Individual | Tidak ada | Point penuh per pekerja + penyesuaian individual berhistori saat approval | **Not Available** |
| Alokasi Anggaran Operasional Task | Tidak ada | Alokasi budget dari plafon Project (diatur PIC) | **Not Available** |
| Timeline & Histori Waktu | Hanya `createdAt`, `deadline`, `finishedAt`, `updatedAt` | Pisahkan dibuat, deadline awal/perpanjangan, submission, revisi, approval, selesai aktual | **Needs Improvement** |
| Evidence & Submission | Array `attachments` campur komentar | Evidence terstruktur + riwayat submission | **Needs Improvement** |
| Review, Revisi, Perpanjangan Deadline | Hanya toggle `Tunda <-> Proses` oleh Admin | Review & revisi oleh PIC, perpanjangan deadline oleh Admin (berhistori) | **Needs Improvement** |
| Pembatalan Task | Hard delete saja | Status pembatalan / non-destruktif | **Needs Improvement** |
| Notifikasi | Tidak ada | Push / In-app notification | **Not Available** |

---

## 4. Kondisi Authorization dan PIC

### 4.1 Mekanisme Autentikasi & Token Saat Ini

Satu-satunya middleware autentikasi terpusat adalah `verifyToken` di [`functions/middleware/token.js:9-145`](file:///d:/Project/HORA-APIs/functions/middleware/token.js#L9-L145):

1. **Dual Token Verification:**
   - Prioritas 1: Verifikasi custom JWT Vorce (`JWT_SECRET`, [`token.js:24-42`](file:///d:/Project/HORA-APIs/functions/middleware/token.js#L24-L42)).
   - Prioritas 2: Fallback verifikasi Firebase Auth ID Token via `admin.auth().verifyIdToken(token)` ([`token.js:45-62`](file:///d:/Project/HORA-APIs/functions/middleware/token.js#L45-L62)).
2. **Lookup Identitas & Role:**
   - Membaca dokumen global `users/{email}` ([`token.js:72-74`](file:///d:/Project/HORA-APIs/functions/middleware/token.js#L72-L74)).
   - Jika belum ada, melakukan auto-provisioning sebagai akun personal `role: "user"`, `idCompany: null` ([`token.js:79-97`](file:///d:/Project/HORA-APIs/functions/middleware/token.js#L79-L97)).
3. **Device Lock Validation:**
   - Jika `userData.idCompany` dan `decoded.deviceId` ada, mengecek `companies/{idCompany}.deviceLockEnabled` dan `deviceBindings[safeEmail]` ([`token.js:104-123`](file:///d:/Project/HORA-APIs/functions/middleware/token.js#L104-L123)).
4. **Payload `req.user` yang Dihasilkan ([`token.js:126-136`](file:///d:/Project/HORA-APIs/functions/middleware/token.js#L126-L136)):**
   ```js
   { email, uid, role, idCompany, status, nama, deviceId, fcmToken, authType }
   ```

### 4.2 Sistem Role & Hak Akses Saat Ini

- **Daftar Role yang Digunakan di Codebase:**
  - `admin`: Hak penuh perusahaan (membuat/hapus task, approve izin, manage employee, promote/demote role, device lock, hapus company).
  - `staff`: Karyawan operasional (check-in/out, ajukan izin/reimburse, update status task ke `Tunda`).
  - `candidate`: Pelamar yang menunggu verifikasi Admin ([`company.js:85`](file:///d:/Project/HORA-APIs/functions/routes/company.js#L85)).
  - `user`: Akun personal tanpa perusahaan ([`token.js:85`](file:///d:/Project/HORA-APIs/functions/middleware/token.js#L85)).
  - `rejected`: Mantan karyawan / pelamar ditolak ([`employeeService.js:604`](file:///d:/Project/HORA-APIs/functions/helper/employeeService.js#L604)).
  - *(Legacy anomali: `login.js:846` sempat menyebut `"employee"`, namun seluruh endpoint operasional hanya memakai `"staff"`).*
- **Owner Protection:** Identitas pemilik perusahaan diidentifikasi lewat `company.createdBy === email || user.uid === company.ownerUid` ([`employeeService.js:429-431, 582`](file:///d:/Project/HORA-APIs/functions/helper/employeeService.js#L429-L431), [`company.js:324`](file:///d:/Project/HORA-APIs/functions/routes/company.js#L324)).
- **Helper Permission Terpusat:** **TIDAK ADA.** Tidak ada file `permissionHelper.js` atau RBAC/ABAC middleware reusable. Setiap route menulis `if (req.user.role !== "admin")` secara manual dan inkonsisten.
- **Tenant Isolation Helper:** Hanya ada satu helper lokal `resolveCompanyContext(req)` di [`company.js:1328-1341`](file:///d:/Project/HORA-APIs/functions/routes/company.js#L1328-L1341) yang digunakan khusus untuk endpoint Employee V2. Modul lain tidak memakainya.

### 4.3 Audit Celah Otorisasi Aktual di Seluruh Modul Terkait

| Endpoint | Lokasi | Temuan Celah Otorisasi Aktual |
|---|---|---|
| `POST /api/absensi` | [`absensi.js:186`](file:///d:/Project/HORA-APIs/functions/routes/absensi.js#L186) | **Tanpa `verifyToken` sama sekali.** Siapa pun dapat memalsukan check-in karyawan lain. |
| `PUT /api/absensi/pulang` | [`absensi.js:339-343`](file:///d:/Project/HORA-APIs/functions/routes/absensi.js#L339-L343) | Hanya cek `authHeader.startsWith("Bearer ")` tanpa verifikasi token, tanpa cek company, tanpa cek kepemilikan `idKaryawan`. |
| `POST /api/absensi/transition-overtime` | [`absensi.js:435-439`](file:///d:/Project/HORA-APIs/functions/routes/absensi.js#L435-L439) | Hanya cek prefix `"Bearer "` tanpa `verifyToken`, tanpa cek company/ownership. |
| `PUT /api/absensi/overtime/checkout` | [`absensi.js:608-612`](file:///d:/Project/HORA-APIs/functions/routes/absensi.js#L608-L612) | Hanya cek prefix `"Bearer "` tanpa `verifyToken`, tanpa cek company/ownership. |
| `GET /api/absensi/HomeA` & `/indie` | [`absensi.js:43, 111`](file:///d:/Project/HORA-APIs/functions/routes/absensi.js#L43) | Memakai `verifyToken`, tetapi `idPerusahaan` dan `idkaryawan` diambil bebas dari `req.query` **tanpa dicocokkan dengan `req.user.idCompany` / `req.user.email` / `req.user.role`** (Cross-tenant IDOR). |
| `GET /api/arsip/Kinerja`, `/stattugas`, `/statkehadiran`, `/statlaporan`, `/statreimburse` | [`arsip.js:76, 171, 216, 723, 959`](file:///d:/Project/HORA-APIs/functions/routes/arsip.js#L76) | Hanya cek prefix `"Bearer "` (mengembalikan HTTP 203 jika kosong), tanpa verifikasi token & tanpa cek tenant/role Admin. |
| `GET /api/arsip/export/*` | [`arsip.js:254, 434, 777, 1011`](file:///d:/Project/HORA-APIs/functions/routes/arsip.js#L434) | **Tanpa autentikasi sama sekali.** Link export mengandung data sensitif (termasuk kolom `Gaji` di `/export/kehadiran`). |
| `GET /api/tugas/list` | [`tugas.js:55-65`](file:///d:/Project/HORA-APIs/functions/routes/tugas.js#L55-L65) | Mengembalikan semua task perusahaan ke semua staff. |
| `POST /api/tugas/add-attachment` | [`tugas.js:246-265`](file:///d:/Project/HORA-APIs/functions/routes/tugas.js#L246-L265) | Tidak memvalidasi apakah `req.user.email` terdaftar di `assignedTo` atau admin. |
| `GET /api/izin/list` & `GET /api/reimburse/list` | [`izin.js:164-175`](file:///d:/Project/HORA-APIs/functions/routes/izin.js#L164-L175), [`reimburse.js:44-54`](file:///d:/Project/HORA-APIs/functions/routes/reimburse.js#L44-L54) | Komentar menulis *"Filter by Role"*, tetapi query mengembalikan seluruh data perusahaan ke semua staff. |
| `GET /api/company/employees/:email` | [`company.js:1381-1410`](file:///d:/Project/HORA-APIs/functions/routes/company.js#L1381-L1410) | Tidak membatasi role; staff dapat membaca detail profil karyawan lain termasuk field `gaji` ([`employeeService.js:59`](file:///d:/Project/HORA-APIs/functions/helper/employeeService.js#L59)). |

### 4.4 Evaluasi Kesiapan Otorisasi terhadap Kebutuhan PIC V3

| Persyaratan Otorisasi V3 | Dapat Didukung Sistem Saat Ini? | Keterangan Gap |
|---|---|---|
| 1. Admin menunjuk satu atau banyak PIC | **Belum** | Belum ada relasi Project–PIC maupun endpoint pengelolaan PIC. |
| 2. Staff menjadi PIC Project | **Belum** | Role global `staff` saat ini diblokir total dari operasi pembuatan/review/approval task (`tugas.js:128, 362, 371`). Harus ada resource-scoped authorization berbasis keanggotaan PIC pada Project, bukan menaikkan role global Staff menjadi Admin. |
| 3. Admin bukan PIC tidak otomatis boleh kelola Task | **Belum** | Saat ini `role === "admin"` otomatis bypass seluruh validasi task (`tugas.js:128, 345, 362, 371, 448`). Di V3, pengecekan `role === "admin"` untuk operasi Task harus diganti menjadi pengecekan apakah user adalah PIC dari Project terkait. |
| 4. PIC hanya mengelola Project tanggung jawabnya | **Belum** | Belum ada validasi `projectId` + lookup daftar PIC pada setiap aksi Task. |
| 5. PIC mengalokasikan Point dan anggaran Project | **Belum** | Belum ada pemeriksaan plafon Project maupun guard otorisasi PIC. |
| 6. Nominal anggaran tidak terbuka ke seluruh pekerja | **Belum** | Pola `GET /list` saat ini me-return `...doc.data()` mentah ke seluruh staff (`tugas.js:101`, `reimburse.js:66`). Di V3 wajib ada *response projection / field filtering* berdasarkan peran (Admin/PIC vs Assignee non-PIC). |
| 7. Point tidak diperlakukan sebagai rahasia finansial | **Perlu Perancangan** | Karena tidak ada field Point saat ini, mekanisme proyeksi response nanti harus memisahkan visibilitas Point (non-finansial, fleksibel sesuai UI/UX) dari visibilitas Budget (terbatas Admin/PIC). |

---

## 5. Kondisi Attendance / Absensi (Audit Terbaru)

> [!IMPORTANT]
> Pemeriksaan ini didasarkan pada source code terbaru pasca commit `35cb507` (15 November 2026), **bukan** audit lama 31 Oktober 2026.

### 5.1 Lokasi Implementasi & Komponen Aktif

| Komponen | File & Baris | Status Aktual |
|---|---|---|
| Route Absensi & Overtime | [`functions/routes/absensi.js:1-728`](file:///d:/Project/HORA-APIs/functions/routes/absensi.js#L1-L728) | **Ada di Kode** |
| Shift Schedule Service | [`functions/helper/shiftScheduleService.js:1-283`](file:///d:/Project/HORA-APIs/functions/helper/shiftScheduleService.js#L1-L283) | **Ada di Kode** |
| Auto-Checkout Scheduler | [`functions/scheduler/scheduler.js:204-339`](file:///d:/Project/HORA-APIs/functions/scheduler/scheduler.js#L204-L339) | **Ada di Kode** *(eksport di [`index.js:43`](file:///d:/Project/HORA-APIs/functions/index.js#L43))* |
| Enrolmen Face ID | [`functions/routes/login.js:1292-1372`](file:///d:/Project/HORA-APIs/functions/routes/login.js#L1292-L1372) | **Ada di Kode** |
| Upload Foto Bukti (R2) | [`functions/routes/berkas.js:90-200+`](file:///d:/Project/HORA-APIs/functions/routes/berkas.js#L90-L200) | **Ada di Kode** |
| Perizinan / Cuti (`leaves`) | [`functions/routes/izin.js:1-449`](file:///d:/Project/HORA-APIs/functions/routes/izin.js#L1-L449) | **Ada di Kode** |
| Agregasi Profil Karyawan | [`functions/helper/employeeService.js:267-316`](file:///d:/Project/HORA-APIs/functions/helper/employeeService.js#L267-L316) | **Ada di Kode** *(hanya baca 5 terakhir, belum baca overtime/field baru)* |
| Laporan & Export Excel | [`functions/routes/arsip.js:70-160, 434-712`](file:///d:/Project/HORA-APIs/functions/routes/arsip.js#L434-L712) | **Ada di Kode** *(belum mencakup status baru & overtime)* |
| `firestore.indexes.json` & `firestore.rules` | *(Tidak ditemukan di repositori)* | **Hanya Didokumentasikan** di `docs/features/attendance-overtime/05-firestore-schema.md` |

### 5.2 Struktur Collection & Field Aktual Absensi

Path koleksi aktual: **`companies/{companyId}/absensi/{attendanceId}`** (bukan `attendance`).

Field yang disimpan saat `POST /api/absensi` ([`absensi.js:251-288`](file:///d:/Project/HORA-APIs/functions/routes/absensi.js#L251-L288)) dan diperbarui saat check-out / transisi / auto-close:

- **Identitas & Lokasi:** `idKaryawan`, `namaKaryawan`, `idPerusahaan`, `namaPerusahaan`, `alamatLatitude`, `alamatLongtitude`, `alamatLoc`, `latitudeCheckOut`, `longtitudeCheckOut`, `alamatLocCheckOut`, `zone`.
- **Shift & Jadwal:** `shift` (nama shift), `shiftId` (`string | null`), `scheduleId`, `scheduledShiftStart` (`Timestamp`), `scheduledShiftEnd` (`Timestamp`), `autoCheckoutCutoff` (`Timestamp` = `scheduledShiftEnd + 6 jam`).
- **Ketepatan Waktu:**
  - `tanggal` (`Timestamp`), `waktuCheckIn` (`Timestamp`), `waktuCheckOut` (`Timestamp | null`).
  - `telat`: `string | null` (contoh `"15 menit"` atau `null`, dihitung via `calculateLateness` di [`shiftScheduleService.js:157-190`](file:///d:/Project/HORA-APIs/functions/helper/shiftScheduleService.js#L157-L190)).
  - `isEarly`: `boolean`, `earlyArrivalMinutes`: `number`, `kedatanganAwal`: `string | null` (contoh `"60 menit"`, dihitung via `calculateEarlyArrival` di [`shiftScheduleService.js:203-224`](file:///d:/Project/HORA-APIs/functions/helper/shiftScheduleService.js#L203-L224)). Kedatangan awal **tidak** dianggap lembur.
- **Foto Bukti:** `fotoCheckIn` (URL R2), `fotoCheckOut` (URL R2 atau `null`).
- **Status & Durasi:**
  - `status`: `"checked-in"` $\rightarrow$ `"completed"` (via `/pulang` atau `/transition-overtime`) atau `"ForgotCheckout"` (via scheduler). *(Data lama sebelum `35cb507` menggunakan `"checked-out"`).*
  - `checkoutMethod`: `"Manual"` | `"TransitionToOvertime"` | `"Automatic"` | `null`.
  - `durasi`: `string | null` (jam desimal 2 digit, misal `"8.50"`).
  - `systemClosedAt`: `Timestamp | null` (diisi scheduler saat auto-close).
- **Denormalisasi Relasi Overtime:** `hasOvertime` (`boolean`), `overtimeId` (`string | null`), `overtimeStatus` (`"InProgress" | "Completed" | "ForgotCheckout" | null`), `overtimeRecognizedMinutes` (`number | null`).
- **Metadata:** `createdAt`, `updatedAt`.

### 5.3 Audit Detail 15 Aspek Attendance

1. **Check-in & Check-out:** Berjalan via `POST /api/absensi` dan `PUT /api/absensi/pulang?id={docId}`. Double check-in dicegah di [`absensi.js:215-233`](file:///d:/Project/HORA-APIs/functions/routes/absensi.js#L215-L233), namun memakai `new Date().setHours(0,0,0,0)` (timezone server UTC di Cloud Functions, **tidak timezone-safe** untuk WIB/WITA/WIT).
2. **Verifikasi Face ID:** Registrasi wajah disimpan di `companies/{idCompany}/faceid/{docId}` ([`login.js:1329-1344`](file:///d:/Project/HORA-APIs/functions/routes/login.js#L1329-L1344)). Matching wajah **tidak dilakukan di backend**; dilakukan on-device di Flutter, lalu foto diunggah ke R2 (`/api/berkas`) menghasilkan `idBerkasFoto`. Backend hanya memeriksa keberadaan `idBerkasFoto` di `companies/{id}/files` via `getFileUrlById` ([`absensi.js:20-37`](file:///d:/Project/HORA-APIs/functions/routes/absensi.js#L20-L37)) **tanpa memvalidasi `uploadedBy` maupun umur file** (rentan pemakaian ulang `idBerkasFoto` lama).
3. **Shift & Jadwal Kerja:** CRUD shift/schedule dilakukan langsung oleh FE ke Firestore (`companies/{id}/shifts` dan `companies/{id}/schedules`). Backend membaca via `resolveUserShift` ([`shiftScheduleService.js:30-145`](file:///d:/Project/HORA-APIs/functions/helper/shiftScheduleService.js#L30-L145)) yang mendukung Mode A (Master Shift) dan Mode B (Inline Shift), serta `resolveShiftBoundaries` ([`shiftScheduleService.js:237-275`](file:///d:/Project/HORA-APIs/functions/helper/shiftScheduleService.js#L237-L275)) yang sudah menangani shift lintas malam (*overnight*, misal `22:00–06:00`).
4. **Early Check-in & Lateness:** Keduanya sudah terimplementasi di `shiftScheduleService.js` dan lulus 15 unit test di [`functions/__tests__/attendance_overtime.test.js`](file:///d:/Project/HORA-APIs/functions/__tests__/attendance_overtime.test.js). *Catatan edge-case:* `calculateLateness` dan `calculateEarlyArrival` masih membandingkan jam:menit dalam hari yang sama; untuk shift lintas malam (misal mulai `23:55`, check-in `00:05`), perbandingan menit mentah `00:05 < 23:55` akan salah terbaca sebagai *early arrival* alih-alih telat.
5. **Izin, Cuti, dan Ketidakhadiran:**
   - Izin/cuti dikelola di [`functions/routes/izin.js`](file:///d:/Project/HORA-APIs/functions/routes/izin.js) pada koleksi `companies/{id}/leaves` dengan status `pending` / `approved` / `rejected`, kuota bulanan `company.leaveQuota`, dan array `history`.
   - **Ketidakhadiran (`alpha`):** **TIDAK ADA mekanisme pencatatan maupun perhitungan otomatis jumlah ketidakhadiran (`alpha`).** Tidak ada job yang membandingkan jadwal `schedules` terhadap `absensi` + `leaves`. Status `alpha` yang pernah disebut di `docs-site/docs/features/attendance.md:86` **tidak pernah diimplementasikan**.
6. **Lupa Check-out & Auto-Close:** Sudah diimplementasikan di `scheduledAttendanceAutoCheckout` Fase A ([`scheduler.js:231-271`](file:///d:/Project/HORA-APIs/functions/scheduler/scheduler.js#L231-L271)) yang berjalan setiap jam (`0 * * * *`), menutup dokumen `checked-in` dengan `autoCheckoutCutoff <= now` dalam `runTransaction` ke `status: "ForgotCheckout"`, `checkoutMethod: "Automatic"`.
   - *Gap:* Dokumen absensi lama (sebelum `35cb507`) tidak punya field `autoCheckoutCutoff`, sehingga tidak tertangkap query scheduler.
   - *Gap:* Scheduler tidak memanggil `logCompanyActivity` (berbeda dari dokumentasi `04-technical-design.md:260`).
7. **Koreksi Absensi oleh Admin & Histori Perubahan:** **TIDAK TERSEDIA.** Tidak ada endpoint bagi Admin untuk mengoreksi jam masuk/pulang atau status `ForgotCheckout`, dan tidak ada array `history` perubahan pada dokumen `absensi`.
8. **Agregasi Statistik & Endpoint Read:**
   - `GET /api/absensi/HomeA` ([`absensi.js:73-96`](file:///d:/Project/HORA-APIs/functions/routes/absensi.js#L73-L96)) dan `GET /api/absensi/indie` ([`absensi.js:147-171`](file:///d:/Project/HORA-APIs/functions/routes/absensi.js#L147-L171)) **belum memetakan field baru** (`status`, `isEarly`, `earlyArrivalMinutes`, `checkoutMethod`, `hasOvertime`, `overtimeId`, `overtimeStatus`, `overtimeRecognizedMinutes`, `scheduledShiftEnd`, `systemClosedAt`).
   - `employeeService.js:267-316` hanya membaca `limit(5)` absensi terakhir, sehingga `attendanceThisMonthCount` ([`employeeService.js:305`](file:///d:/Project/HORA-APIs/functions/helper/employeeService.js#L305)) **selalu maksimal bernilai 5** (bug logika agregasi bulanan!).
   - `arsip.js` (`/Kinerja` & `/export/kehadiran`) tidak membedakan antara `completed` vs `ForgotCheckout` dan tidak menampilkan data early arrival maupun lembur.

### 5.4 Status Verifikasi Referensi Perubahan Absensi

| Konsep yang Pernah Dibahas | Status Aktual di Codebase | Bukti & Catatan |
|---|---|---|
| Face ID untuk check-in & check-out shift | **Ada (On-device + R2 `idBerkasFoto`)** | [`absensi.js:236, 386`](file:///d:/Project/HORA-APIs/functions/routes/absensi.js#L236); verifikasi wajah tidak terjadi di server, hanya validasi eksistensi file foto. |
| Mulai lembur via Face ID sekaligus akhiri absensi reguler | **Sudah Ada di Kode** | [`absensi.js:435-603`](file:///d:/Project/HORA-APIs/functions/routes/absensi.js#L435-L603) menggunakan `db.runTransaction`. Namun endpoint belum memakai `verifyToken`. |
| Batas maksimal durasi lembur diperhitungkan 3 jam (180 menit) | **Sudah Ada di Kode** | [`absensi.js:656`](file:///d:/Project/HORA-APIs/functions/routes/absensi.js#L656) dan [`scheduler.js:298`](file:///d:/Project/HORA-APIs/functions/scheduler/scheduler.js#L298): `Math.min(actualDurationMinutes, 180)`. |
| Penanganan lupa check-out setelah 6 jam | **Sudah Ada di Kode *(Belum Terverifikasi Deploy Index)*** | [`scheduler.js:214-337`](file:///d:/Project/HORA-APIs/functions/scheduler/scheduler.js#L214-L337); namun `firestore.indexes.json` belum ada di repositori. |

---

## 6. Kondisi Overtime / Lembur (Audit Terbaru)

### 6.1 Struktur Koleksi & Field Aktual Overtime

Path koleksi aktual: **`companies/{companyId}/overtimes/{overtimeId}`** (1-level subcollection di bawah `companies/{companyId}`, terhubung ke absensi reguler melalui `attendanceId`).

Field aktual yang ditulis oleh `POST /api/absensi/transition-overtime` ([`absensi.js:521-550`](file:///d:/Project/HORA-APIs/functions/routes/absensi.js#L521-L550)) dan diperbarui saat checkout manual/otomatis:

- **Relasi & Identitas:** `companyId`, `attendanceId`, `idKaryawan`, `namaKaryawan`, `shiftName`, `scheduledShiftEnd`, `zone`.
- **Waktu & Batas:** `startAt` (`Timestamp`), `endAt` (`Timestamp | null`), `autoCheckoutCutoff` (`Timestamp` = `startAt + 6 jam`), `systemClosedAt` (`Timestamp | null`), `maxDurationMinutes` (`180`), `autoCheckoutAfterMinutes` (`360`).
- **Status & Metode:** `status` (`"InProgress" | "Completed" | "ForgotCheckout"`), `startMethod` (`"face_id"`), `endMethod` (`"face_id" | "Automatic" | null`).
- **Durasi:** `actualDurationMinutes` (`number`), `recognizedDurationMinutes` (`number`, di-cap $\le 180$).
- **Bukti & Lokasi:** `fotoStart`, `fotoEnd`, `latitudeStart`, `longtitudeStart`, `alamatLocStart`, `latitudeEnd`, `longtitudeEnd`, `alamatLocEnd`.
- **Metadata:** `createdAt`, `updatedAt`.

### 6.2 Endpoint & Flow Aktual Overtime

```mermaid
sequenceDiagram
    actor Staff as Karyawan (Flutter)
    participant API as routes/absensi.js
    participant DB as Firestore (Transaction)
    participant Cron as scheduler.js (Hourly)

    Staff->>API: POST /api/absensi/transition-overtime (1x Face ID / idBerkasFoto)
    API->>DB: runTransaction: cek status=='checked-in', hasOvertime!=true, now>=scheduledShiftEnd
    API->>DB: Update absensi (status='completed', hasOvertime=true, overtimeId)
    API->>DB: Create overtimes/{id} (status='InProgress', autoCheckoutCutoff=now+6h)
    API-->>Staff: 201 Created

    alt Selesai Manual (Kapan Saja < 6 Jam)
        Staff->>API: PUT /api/absensi/overtime/checkout (Face ID / idBerkasFoto)
        API->>DB: runTransaction: actual=round((now-start)/60000), recognized=min(actual,180)
        API->>DB: Update overtimes (status='Completed') & absensi (overtimeStatus='Completed')
        API-->>Staff: 200 OK
    else Lupa Check-out (>= 6 Jam)
        Cron->>DB: collectionGroup('overtimes') where status=='InProgress' & cutoff<=now
        Cron->>DB: runTransaction: status='ForgotCheckout', endMethod='Automatic', recognized=min(actual,180)
        Cron->>DB: Update parent absensi (overtimeStatus='ForgotCheckout')
    end
```

### 6.3 Audit 15 Aspek Overtime & Perbedaan Rancangan vs Implementasi

1. **Endpoint Lembur:** Hanya ada 2 endpoint mutasi (`POST /api/absensi/transition-overtime` dan `PUT /api/absensi/overtime/checkout`). **Tidak ada endpoint `GET` lembur** di backend (sesuai prinsip *Direct Firestore Read* pada `docs/features/attendance-overtime/06-api-contract.md`).
2. **Validasi Jam Shift:** Transisi menolak jika `nowMs < scheduledEndMs` (`SHIFT_NOT_FINISHED`, [`absensi.js:489-494`](file:///d:/Project/HORA-APIs/functions/routes/absensi.js#L489-L494)). Namun jika dokumen absensi lama tidak memiliki field `scheduledShiftEnd`, guard ini dilewati (*bypassed*).
3. **Validasi Approval:** Sesuai rancangan awal, **tidak ada** workflow request maupun approval lembur.
4. **Capping & Penanganan Melebihi Batas:** Durasi aktual tetap dihitung utuh, sementara `recognizedDurationMinutes` dikunci maksimal `180` menit. Sesi yang lewat 180 menit tetap aktif hingga batas auto-close 360 menit.
5. **Inkonsistensi Perhitungan Auto-Close (`scheduler.js:295-307`):**
   - Pada Fase B scheduler, `endAt` diisi `data.autoCheckoutCutoff` (`startAt + 360 menit`), tetapi `actualDurationMinutes` dihitung dari `nowMs - startMs` (bisa 360–419 menit karena cron berjalan per jam). Ini berbeda dari dokumentasi `04-technical-design.md:219` dan `08-business-rules.md:104` yang menetapkan `actualDurationMinutes = 360`. (`recognizedDurationMinutes` tetap aman di `180`).
6. **Inkonsistensi Dokumentasi vs Kode Lainnya:**
   - `06-api-contract.md` mendokumentasikan `PUT /api/absensi/pulang` merespons JSON terstruktur dan seluruh endpoint memakai validasi Bearer token penuh; faktanya `/pulang` mengembalikan plain text `"updated"` ([`absensi.js:422`](file:///d:/Project/HORA-APIs/functions/routes/absensi.js#L422)) dan ketiga endpoint checkout/overtime hanya memeriksa prefix `"Bearer "` tanpa `verifyToken`.
   - `04-technical-design.md:260` mendokumentasikan audit log `AUTO_CHECKOUT_ATTENDANCE` dan `AUTO_CHECKOUT_OVERTIME`; faktanya `scheduler.js` belum memanggil `logCompanyActivity`.
   - `05-firestore-schema.md` mendokumentasikan `firestore.rules` dan `firestore.indexes.json`; faktanya file-file tersebut tidak ada di repo sehingga keamanan *Direct Firestore Read* bagi FE/Admin **belum dapat diverifikasi dari source code**.
7. **Notifikasi Lembur:** **Tidak tersedia** (nol FCM dan nol in-app notification saat lembur dimulai, mendekati batas, selesai, maupun `ForgotCheckout`).
8. **Riwayat & Agregasi Statistik Performance:** **Belum ada agregasi backend.** Modul `employeeService.js` dan `arsip.js` **sama sekali belum membaca koleksi `overtimes`**.
9. **Integrasi Penghapusan Perusahaan:** `DELETE /api/company/delete-company` ([`company.js:1269`](file:///d:/Project/HORA-APIs/functions/routes/company.js#L1269)) hanya menghapus `["files", "logs", "leaves", "tasks"]` — **tidak menghapus `overtimes` maupun `absensi`**, sehingga berpotensi meninggalkan data yatim (*orphaned*) yang tetap dipindai `collectionGroup` scheduler.

---

## 7. Kondisi Performance Data Source

### 7.1 Audit Modul Performance Saat Ini

- **Modul Performance Management:** **TIDAK TERSEDIA.**
- **Satu-satunya endpoint bernama "Kinerja":** `GET /api/arsip/Kinerja?idperusahaan={id}&month={YYYY-MM}` ([`arsip.js:70-160`](file:///d:/Project/HORA-APIs/functions/routes/arsip.js#L70-L160)). Endpoint ini hanya membaca `companies/{id}/absensi` dalam satu bulan dan mengembalikan `{ namaKaryawan, totalKehadiran, totalDurasiKinerja }` (total selisih `waktuCheckOut - waktuCheckIn`).
- **Kepatuhan terhadap Prinsip Pemisahan V3:**
  - **Task Performance (Menghasilkan Point):** Belum ada data Point, belum ada riwayat submission/revisi/approval, belum ada agregasi per Project maupun per bulan.
  - **Attendance Statistics (Statistik Saja, Tanpa Point):** Data mentah kehadiran tersedia di `absensi` dan `leaves`, tetapi belum ada agregator statistik bulanan (total hadir, tepat waktu, telat, early, lupa checkout, izin/cuti, ketidakhadiran/alpha).
  - **Overtime Statistics (Statistik Saja, Tanpa Point):** Data mentah sesi lembur tersedia di `overtimes` (frekuensi, `actualDurationMinutes`, `recognizedDurationMinutes`, `status`, `endMethod`), tetapi belum ada agregator per karyawan / per periode bulanan.

### 7.2 Matriks Sumber Data Performance

| Sumber | Koleksi Aktual | Field Aktual Tersedia | Kegunaan pada Performance V3 | Gap Kritis terhadap V3 |
|---|---|---|---|---|
| **Task** | `companies/{id}/tasks` | `companyId`, `assignedTo[]`, `assignedToName[]`, `status`, `statusCode`, `deadline`, `finishedAt`, `attachments[]`, `createdAt`, `updatedAt`, `createdBy` | **Task Performance & Point** *(Satu-satunya sumber Point)* | Tidak ada `projectId`, tidak ada Point awal/penyesuaian/final per pekerja, tidak ada `submittedAt`, tidak ada histori revisi/approval/perpanjangan deadline, `status` masih global. |
| **Attendance** | `companies/{id}/absensi` | `idKaryawan`, `namaKaryawan`, `tanggal`, `waktuCheckIn`, `waktuCheckOut`, `shift`, `shiftId`, `scheduleId`, `scheduledShiftStart`, `scheduledShiftEnd`, `telat`, `isEarly`, `earlyArrivalMinutes`, `durasi`, `status`, `checkoutMethod`, `systemClosedAt`, `hasOvertime`, `overtimeId`, `overtimeStatus`, `overtimeRecognizedMinutes` | **Statistik Kehadiran** *(Pendukung saja, bukan Point)* | Tidak ada catatan ketidakhadiran (`alpha`), `telat` bertipe string (`"15 menit"`) bukan integer menit, data historis sebelum `35cb507` tidak memiliki `status: "completed"` / `isEarly` / `checkoutMethod`, `idKaryawan` campuran email & UID. |
| **Overtime** | `companies/{id}/overtimes` | `companyId`, `attendanceId`, `idKaryawan`, `namaKaryawan`, `shiftName`, `startAt`, `endAt`, `status`, `startMethod`, `endMethod`, `actualDurationMinutes`, `recognizedDurationMinutes`, `maxDurationMinutes`, `systemClosedAt`, `createdAt` | **Statistik Lembur** *(Pendukung saja, bukan Point)* | Belum ada agregasi bulanan/per karyawan di backend, belum terhubung ke `employeeService` maupun `arsip`, `idKaryawan` mewarisi ketidakseragaman email/UID dari `absensi`. |
| **Employee** | `companies/{id}/employees/{email}` & `users/{email}` | `userEmail`, `uid`, `username`, `photoURL`, `role`, `jabatan`, `status` (`active`, `applicant`, `resigned`, `terminated`), `joinDate`, `leaveBalance`, `shiftQuota`, `gaji`, `deactivatedAt`, `deactivatedBy`, `deactivationReason` | **Identitas & Status Pekerja** | Tidak ada metadata keanggotaan PIC Project; karyawan nonaktif masih bisa dicari via subkoleksi `employees` (non-destruktif), namun `users/{email}.idCompany` diset `null`. |
| **Leave** | `companies/{id}/leaves` | `userId`, `userName`, `tipeIzin`, `startDate`, `endDate`, `status` (`pending`, `approved`, `rejected`), `keterangan`, `processedBy`, `processedAt`, `history[]`, `createdAt` | **Statistik Izin / Cuti** | `startDate`/`endDate` disimpan via `new Date(...)` tanpa normalisasi timezone; `employeeService.js` hanya ambil 3 izin terbaru tanpa agregasi total hari izin per bulan. |

### 7.3 Evaluasi Kemampuan Query & Agregasi

| Dimensi Pencarian | Task | Attendance | Overtime | Leave | Hambatan Query Aktual |
|---|---|---|---|---|---|
| **Per Perusahaan** | ✅ Subcollection | ✅ Subcollection | ✅ Subcollection | ✅ Subcollection | Sudah terpartisi per `companies/{companyId}`. |
| **Per Karyawan** | ⚠️ Array `assignedTo` (`array-contains`) | ⚠️ `idKaryawan` (campuran email & UID) | ⚠️ `idKaryawan` (campuran email & UID) | ✅ `userId` (email) | `absensi` & `overtimes` tidak konsisten menyimpan email vs UID (terlihat workaround `in: [email, targetUid]` di [`employeeService.js:268`](file:///d:/Project/HORA-APIs/functions/helper/employeeService.js#L268)). |
| **Per Project** | ❌ Tidak bisa | N/A | N/A | N/A | Field `projectId` belum ada. |
| **Per Periode Bulanan** | ⚠️ Hanya filter `createdAt` (bukan waktu approval) | ✅ Filter `tanggal` | ✅ Filter `startAt` | ⚠️ Rentang `startDate`–`endDate` lintas bulan | Task belum punya `approvedAt` untuk laporan perolehan Point bulanan; `absensi`/`overtimes` membutuhkan composite index `(idKaryawan, tanggal/startAt)` yang belum tercatat di repo. |
| **Per Status Pekerjaan** | ⚠️ Hanya 3 status global | ✅ `status` | ✅ `status` | ✅ `status` | Task belum mendukung status per assignee maupun status `Batal`/revisi. |

---

## 8. Hubungan Antar-Modul & Konsistensi Data Historis

### 8.1 Peta Keterkaitan Modul Aktual

```mermaid
flowchart TD
    Users["users/{email}\n(Auth, Global Role, idCompany)"] -->|"1:1 (saat aktif)"| Emp["companies/{id}/employees/{email}\n(HR Record, non-destruktif)"]
    Comp["companies/{companyId}"] --> Emp
    Comp --> Shifts["shifts & schedules\n(CRUD murni dari FE)"]
    Comp --> Abs["absensi/{attId}"]
    Comp --> OT["overtimes/{otId}"]
    Comp --> Leaves["leaves/{leaveId}"]
    Comp --> Tasks["tasks/{taskId}"]
    Comp --> Files["files/{fileId}\n(Metadata R2)"]
    Comp --> Logs["logs/{logId}\n(Audit teks bebas)"]

    Shifts -.->|"Read-only saat check-in\n(shiftScheduleService)"| Abs
    Files -->|"fotoCheckIn/Out, fotoStart/End"| Abs
    Files -->|"fotoStart/End"| OT
    Files -->|"attachments"| Tasks
    Files -->|"attachmentFileId"| Leaves
    Abs <-->|"overtimeId <-> attendanceId\n(Atomic Transaction)"| OT
    Emp -.->|"getEmployeeDetail\n(limit 5 abs, 3 leave, 20 task;\nOT TIDAK DIBACA)"| Abs
    Emp -.-> Leaves
    Emp -.-> Tasks
```

### 8.2 Audit Penanganan Riwayat & Konsistensi Data (10 Skenario Kritis)

| Skenario Historis | Kondisi Penanganan Aktual di Backend | Risiko untuk V3 |
|---|---|---|
| **1. Task lama tanpa Project** | Seluruh task eksisting di `companies/{id}/tasks` tidak memiliki `projectId`. | Implementasi V3 wajib menjaga backward compatibility (tidak memberi `projectId` atau Point fiktif pada task lama). |
| **2. Task dengan beberapa assignee** | Disimpan sebagai array paralel (`assignedTo[]`, `assignedToName[]`, `assignedToPhoto[]`) dengan 1 status global. | Tidak bisa memetakan Point atau status per individu tanpa model assignment baru. |
| **3. Task yang dibatalkan** | Tidak didukung (`Batal` ditolak HTTP 400); Admin terpaksa memakai `DELETE /delete/:taskId` (*hard delete*). | Menghilangkan jejak histori dan berisiko merusak perhitungan plafon Point/Budget Project. |
| **4. Task direvisi berulang kali** | Status bolak-balik `Tunda <-> Proses` menimpa field `status` dan `updatedAt` tanpa counter revisi maupun record siklus revisi terpisah. | Jumlah revisi tidak dapat dihitung akurat untuk Task Performance. |
| **5. Karyawan resign / terminated** | `deactivateEmployee` ([`employeeService.js:544-640`](file:///d:/Project/HORA-APIs/functions/helper/employeeService.js#L544-L640)) mempertahankan dokumen di `companies/{id}/employees/{email}` (`status: "resigned" | "terminated"`) dan melepas `users/{email}.idCompany = null`. | **Fondasi HR sudah baik (non-destruktif).** Namun endpoint legacy `POST /api/company/fire-employee` ([`company.js:185-258`](file:///d:/Project/HORA-APIs/functions/routes/company.js#L185-L258)) perlu dicek konsistensinya agar semua offboarding tetap non-destruktif. |
| **6. Riwayat task karyawan nonaktif** | Dokumen task tidak dihapus saat karyawan keluar; email tetap ada di `assignedTo[]`. | **Risiko:** `GET /api/company/employees/:email` tetap bisa membaca karyawan nonaktif via subkoleksi `employees`, tetapi `activeTasks` hanya menampilkan tugas yang belum selesai dan tidak menampilkan riwayat tugas selesai. |
| **7. Riwayat absensi & lembur** | Dokumen `absensi` dan `overtimes` tetap tersimpan di subkoleksi company meski karyawan keluar. | **Risiko:** `arsip.js` mengelompokkan data berdasarkan `namaKaryawan` (string, bukan email/ID) di [`arsip.js:550, 1054`](file:///d:/Project/HORA-APIs/functions/routes/arsip.js#L550). Jika dua karyawan bernama sama atau berganti nama, rekap tercampur/terpecah. |
| **8. Perubahan deadline** | Tidak ada fitur edit/perpanjangan deadline. | Belum ada penyimpanan `initialDeadline` vs `currentDeadline` maupun log alasan/aktor perpanjangan. |
| **9. Perubahan Point** | Tidak ada sistem Point. | Belum ada ledger/riwayat penyesuaian Point individual. |
| **10. Laporan historis bulanan** | `arsip.js` mem-parsing `new Date(y, m, 1)` dalam timezone server (UTC), bukan timezone perusahaan (`Asia/Jakarta`). | Data pada tanggal 1 pukul 00:00–06:59 WIB dapat salah masuk ke bulan sebelumnya! |

---

## 9. Klasifikasi Hasil Audit

### A. Existing (Sudah Berjalan & Dapat Digunakan Kembali)

1. **Infrastruktur Core Backend:** Cloud Functions Gen2 (`asia-southeast2`), Express router modular (`functions/index.js`), Firestore Admin SDK, Cloudflare R2 storage (`routes/berkas.js`), dan `logCompanyActivity` (`helper/logCompanyActivity.js`).
2. **Core HR & Non-Destructive Offboarding:** Pemisahan `users/{email}` vs `companies/{id}/employees/{email}`, `normalizeEmployee`, `batchFetchUsers` (`db.getAll`), dan `deactivateEmployee` (`helper/employeeService.js`) yang menjaga histori karyawan resign/terminated.
3. **Shift Resolution & Early/Late Calculation:** `resolveUserShift` (Master Shift & Inline Shift), `calculateLateness`, `calculateEarlyArrival`, dan `resolveShiftBoundaries` (termasuk overnight shift) di `helper/shiftScheduleService.js`.
4. **Fondasi Attendance & Overtime Atomic Flow:** Koleksi `companies/{id}/absensi` dan `companies/{id}/overtimes`, transaksi atomik `POST /api/absensi/transition-overtime` (termasuk validasi `now >= scheduledShiftEnd`), `PUT /api/absensi/overtime/checkout`, dan capping `recognizedDurationMinutes = min(actual, 180)`.
5. **Cloud Scheduler Gen2 Pattern:** Infrastruktur `onSchedule` di `scheduler/scheduler.js` (`scheduledAccountCleanup`, `cleanupOrphanUploads`, `scheduledAttendanceAutoCheckout`).
6. **Leave Management (`routes/izin.js`):** Workflow pengajuan, approval/reject, dan pola array `history` sebagai referensi audit trail.
7. **Pola In-App Notification Dasar:** Subkoleksi `users/{email}/notifications` (sudah dipakai di `company.js:360-370`) dan pola FCM multicast di `FCM/fcm.js`.

### B. Needs Improvement (Ada tetapi Perlu Disesuaikan)

1. **Autentikasi & Otorisasi Endpoint Absensi, Overtime & Arsip:** Mengganti cek string `"Bearer "` manual (dan endpoint tanpa auth) dengan middleware `verifyToken` + validasi isolasi tenant `idCompany` + validasi kepemilikan resource.
2. **Isolasi Akses Endpoint List & Detail:** Memperbaiki `GET /tugas/list`, `POST /tugas/add-attachment`, `GET /izin/list`, `GET /reimburse/list`, `GET /absensi/HomeA`, `GET /absensi/indie`, dan `GET /company/employees/:email` agar data sensitif (`gaji`, izin/reimburse/task orang lain) tidak bocor ke sesama staff.
3. **Model Data & Workflow Task (`routes/tugas.js`):** Refactor dari single-status multi-assignee flat task menjadi task terikat Project dengan assignment individual, status semantik jelas (mengatasi bias `Tunda`), histori submission/revisi/approval/perpanjangan deadline, soft-cancel, dan perhitungan overdue berbasis waktu submission.
4. **Sinkronisasi Response & Agregasi Attendance/Overtime:**
   - Menambahkan field baru absensi & ringkasan overtime pada `HomeA`/`indie` (jika masih dipakai).
   - Memperbaiki bug `attendanceThisMonthCount` di `employeeService.js:305` (saat ini terpotong `limit(5)`).
   - Menyeragamkan `idKaryawan` (email vs UID) dan grouping laporan `arsip.js` (pakai ID/email, bukan `namaKaryawan`).
   - Memperbaiki timezone parsing di double check-in (`absensi.js:216`) dan `arsip.js` (`/Kinerja`, `/export/*`).
   - Menambahkan `logCompanyActivity`, menyelaraskan `actualDurationMinutes` vs `endAt`, dan memastikan `firestore.indexes.json` + `firestore.rules` terkelola di repositori untuk `scheduledAttendanceAutoCheckout`.
5. **Cleanup Penghapusan Perusahaan:** Melengkapi daftar `subCollections` di `DELETE /api/company/delete-company` (`company.js:1269`) agar mencakup `absensi`, `overtimes`, `employees`, `schedules`, `shifts`, `faceid`, `reimbursements`, dan kelak `projects`.
6. **Edge Case Shift Lintas Malam & Validasi Foto:** Memperbaiki perbandingan menit lintas tengah malam pada `calculateLateness`/`calculateEarlyArrival` serta validasi kepemilikan `uploadedBy` pada `getFileUrlById`.
7. **Sinkronisasi Dokumentasi:** Memperbarui `docs-site/docs/routes/tugas.md`, `absensi.md`, dan menyelaraskan `docs/features/attendance-overtime/06-api-contract.md` dengan perilaku aktual endpoint.

### C. Not Available (Belum Tersedia & Harus Dirancang)

1. **Modul Project Management:** Koleksi, CRUD Project oleh Admin, manajemen plafon `Maximum Point` dan `Maximum Budget` (terpakai vs tersisa), serta penunjukan multi-PIC.
2. **Project-Scoped & PIC Authorization Layer:** Middleware/helper validasi peran PIC vs Admin non-PIC vs Assignee, serta field-level visibility filter untuk melindungi nominal anggaran operasional.
3. **Sistem Point Task & Histori Penyesuaian Individual:** Alokasi Point penuh per pekerja (akumulasi ke plafon Project), penyesuaian individual (+/-) oleh PIC saat approval, serta ledger histori penyesuaian beserta alasan.
4. **Workflow Revisi & Perpanjangan Deadline Task:** Pencatatan siklus submission, permintaan revisi (aktor, waktu, alasan), dan perpanjangan deadline oleh Admin (aktor, deadline lama vs baru).
5. **Modul Performance Management (Terpisah):**
   - **Task Performance Engine:** Agregasi Point per pekerja berdasarkan Project dan periode bulanan (hanya setelah approval), jumlah task selesai/terlambat, dan riwayat lengkap.
   - **Attendance Statistics Aggregator:** Rekap bulanan hadir, tepat waktu, terlambat, early arrival, lupa checkout, izin/cuti, durasi kerja, serta mekanisme perhitungan ketidakhadiran (`alpha`).
   - **Overtime Statistics Aggregator:** Rekap bulanan frekuensi lembur, total durasi aktual vs diakui, dan status sesi.
6. **Koreksi Absensi oleh Admin & Histori Perubahan Absensi/Lembur.**
7. **Notifikasi Operasional (FCM & In-App):** Untuk siklus Project/PIC, Task (assign, submit, revisi, deadline diperpanjang, approve), dan Attendance/Overtime (auto-close `ForgotCheckout`).

### D. Needs Business Decision (Memerlukan Keputusan Bisnis Final Sebelum Desain V3)

1. **Pengaruh Penyesuaian Point Individual terhadap Plafon `Maximum Point` Project:** Jika PIC menambah Point (+2) saat approval sehingga total Point terpakai melebihi `Maximum Point` Project, apakah sistem harus menolak keras (*hard block*), mengizinkan dengan peringatan, atau mewajibkan Admin menaikkan plafon terlebih dahulu?
2. **Pengembalian Plafon Point & Budget saat Task Dibatalkan atau Assignee Dihapus:** Apakah alokasi Point dan anggaran operasional dari task yang dibatalkan (*cancelled*) otomatis dikembalikan ke sisa plafon Project?
3. **Batas Kewenangan Admin dalam Perpanjangan Deadline:** Dalam target workflow disebutkan *"Admin dapat memperpanjang deadline jika dibutuhkan dalam proses revisi"*. Perlu konfirmasi apakah hanya Admin (termasuk Admin non-PIC) yang boleh memperpanjang deadline, atau PIC juga boleh, dan apakah perpanjangan deadline hanya boleh dilakukan saat status revisi atau kapan saja?
4. **Aturan Multi-Assignee saat Approval Parsial:** Dalam satu task yang dikerjakan 2 pekerja (Budi & Siti), apakah PIC dapat menyetujui pekerjaan Budi terlebih dahulu sementara Siti masih diminta revisi (per-assignee independent lifecycle), atau seluruh assignee harus menunggu sampai semua siap baru task di-approve?
5. **Definisi Ketidakhadiran (`alpha`) untuk Attendance Statistics:** Bagaimana sistem menentukan hari kerja wajib karyawan untuk menghitung `alpha` apabila karyawan belum pernah di-assign ke `schedules` tertentu, atau pada hari libur nasional (karena saat ini belum ada master kalender hari libur)?
6. **Akses Koreksi Absensi & Lembur oleh Admin:** Apakah Admin diizinkan mengoreksi status `ForgotCheckout` pada absensi maupun overtime, dan jika diizinkan apakah memerlukan alasan wajib + audit history?
7. **Visibilitas Point Antar-Pekerja:** Point bukan informasi finansial rahasia, namun perlu keputusan UI/UX apakah sesama rekan dalam satu task/project dapat melihat Point awal dan penyesuaian final rekan kerjanya, atau hanya melihat Point miliknya sendiri (sedangkan PIC/Admin melihat semuanya).
8. **Kebijakan Akses Direct Firestore vs Backend API untuk Project/Task/Performance:** Mengingat Vorce mengoptimalkan biaya Cloud Functions (CRUD shift & read monitoring overtime diarahkan via Direct Firestore), perlu ditetapkan secara eksplisit mana operasi V3 yang wajib lewat Backend API (mutasi sensitif, validasi plafon/PIC/budget) dan mana yang dibaca langsung dari Firestore (dengan konsekuensi wajib merapikan `firestore.rules` di repositori).

---

## 10. Temuan Kritis dan Risiko

| ID | Prioritas | Kategori | Temuan Kritis & Lokasi | Dampak jika Tidak Ditangani Sebelum/Saat V3 |
|---|---|---|---|---|
| **RISK-01** | **P0** | Authorization / Security | `POST /api/absensi` tanpa auth; `PUT /pulang`, `POST /transition-overtime`, `PUT /overtime/checkout`, dan `arsip.js` hanya cek string `"Bearer "` tanpa `verifyToken`; `/arsip/export/*` publik tanpa auth. | Pemalsuan data absensi/lembur oleh pihak luar dan kebocoran data gaji karyawan ke publik. |
| **RISK-02** | **P0** | Data & Budget Leakage | `GET /tugas/list`, `GET /izin/list`, `GET /reimburse/list`, `GET /company/employees/:email`, `GET /absensi/HomeA` & `/indie` tidak menerapkan filter role/tenant secara ketat. | Jika pola `...doc.data()` yang sama dipakai pada Task/Project V3, nominal anggaran operasional Project & gaji karyawan akan bocor ke seluruh staff. |
| **RISK-03** | **P0** | Operational / Query Failure | `scheduledAttendanceAutoCheckout` (`scheduler.js:231, 276`) memakai `collectionGroup` composite query `(status, autoCheckoutCutoff)`, tetapi `firestore.indexes.json` dan `firestore.rules` **tidak ada di repositori**. | Scheduler berisiko gagal total (`FAILED_PRECONDITION`) di produksi dan Direct Firestore Read tidak memiliki kontrak aturan keamanan yang terverifikasi. |
| **RISK-04** | **P0** | Data Model / Multi-Assignee | `companies/{id}/tasks` memakai 1 status global & array paralel tanpa model assignment individual (`tugas.js:192-198`). | Tidak mungkin mengimplementasikan Point penuh per pekerja, penyesuaian individual, maupun histori revisi/submission tanpa merombak struktur task. |
| **RISK-05** | **P1** | Authorization Architecture | Seluruh guard Task di-hardcode `role === "admin"`; belum ada konsep Project PIC. | Bertentangan langsung dengan aturan akses V3 (Staff bisa jadi PIC; Admin non-PIC tidak otomatis mengelola Task). |
| **RISK-06** | **P1** | Performance Accuracy | Overdue task dihitung dari `finishedAt` (waktu approval Admin), bukan waktu submission pekerja (`tugas.js:84-96`). | Merusak keadilan metrik ketepatan waktu Task Performance ketika PIC terlambat mereview. |
| **RISK-07** | **P1** | Data Consistency | Ketidakseragaman `idKaryawan` (email vs UID) pada `absensi`/`overtimes`, grouping laporan berdasarkan `namaKaryawan` (`arsip.js:550, 1054`), serta `telat` string vs boolean (`employeeService.js:313`). | Agregasi statistik Performance per karyawan rawan salah hitung atau terpecah saat karyawan ganti nama. |
| **RISK-08** | **P1** | Bug & Timezone | `attendanceThisMonthCount` selalu mentok di 5 (`employeeService.js:270, 305`); double check-in (`absensi.js:216`) & filter bulan `arsip.js:93` memakai timezone UTC server; `calculateLateness` salah untuk shift mulai dekat tengah malam. | Statistik bulanan tidak akurat dan karyawan shift malam atau check-in dini hari WIB dapat mengalami kesalahan pencatatan. |
| **RISK-09** | **P2** | Orphaned Data & Legacy | `DELETE /company/delete-company` (`company.js:1269`) tidak menghapus `absensi`, `overtimes`, `employees`, `shifts`, `schedules`; `DELETE /tugas/delete/:taskId` melakukan hard delete. | Data yatim tetap terpindai `collectionGroup` scheduler dan histori task hilang permanen. |
| **RISK-10** | **P2** | Notifications | Nol notifikasi FCM maupun in-app untuk Task, Attendance, Overtime, dan Auto-Checkout. | Pekerja dan PIC tidak mendapat pemberitahuan saat task di-assign, direvisi, disetujui, atau sesi absensi ditutup otomatis. |

---

## 11. Kesimpulan Kesiapan Backend V3

### Penilaian Kesiapan Menyeluruh

Backend Vorce saat ini berada pada status **Cukup Siap secara Infrastruktur Dasar, namun Belum Siap secara Domain & Otorisasi untuk Vorce V3**:

1. **Fondasi yang Sudah Kuat:** Arsitektur Cloud Functions Gen2, R2 media pipeline, manajemen karyawan non-destruktif (`companies/{id}/employees`), resolusi shift fleksibel, serta alur atomik Attendance–Overtime (`35cb507`) sudah tersedia dan dapat langsung dijadikan pijakan tanpa perlu dibangun ulang dari nol.
2. **Pekerjaan Pra-Syarat (Hardening) yang Wajib Masuk Awal Implementation Plan V3:**
   - Menutup seluruh celah autentikasi (`verifyToken`), isolasi tenant (`idCompany`), dan proteksi field sensitif pada endpoint `absensi.js`, `arsip.js`, `tugas.js`, `izin.js`, dan `company.js`.
   - Mengelola `firestore.indexes.json` dan `firestore.rules` secara resmi di repositori agar selaras dengan query scheduler dan pola *Direct Firestore Read*.
   - Menstandarkan identifier karyawan (`email` vs `uid`) lintas koleksi `absensi`, `overtimes`, `leaves`, `tasks`, dan `employees` untuk menjamin akurasi agregasi Performance.
3. **Domain Baru yang Harus Dibangun Terstruktur di V3:**
   - Membangun modul **Project Management** dan **PIC Authorization Layer** terlebih dahulu sebagai fondasi seluruh aturan akses Task.
   - Membangun ulang **Task Management V3** (terhubung ke Project, mendukung multi-assignee individual, histori waktu submission/revisi/deadline/approval, dan pencatatan Point individual) dengan tetap menjaga kompatibilitas baca terhadap task legacy tanpa `projectId`.
   - Membangun modul **Performance Management** yang secara tegas memisahkan tiga tampilan/agregasi independen: **Task Performance (Point)**, **Attendance Statistics (Statistik)**, dan **Overtime Statistics (Statistik)** — tanpa menggabungkannya menjadi satu skor kinerja gabungan dan tanpa mencampurkannya dengan payroll.
4. **Langkah Selanjutnya:** Menyelesaikan 8 butir *Needs Business Decision* (Bagian 9.D) bersama Product Owner, Frontend, dan UI/UX sebelum menyusun *Technical Design & Implementation Plan Vorce V3*.

