# VORCE V3 — BACKEND TECHNICAL DESIGN & IMPLEMENTATION PLAN
## Project Management, Task Management & Performance Management

> **Dokumen:** Rancangan Teknis & Rencana Implementasi Backend (*Backend Technical Design & Implementation Plan*)  
> **Peran:** Senior Backend Architect & Technical Planner  
> **Repositori:** `HORA-APIs` (`functions/`)  
> **Tanggal:** 29 November 2026  
> **Basis Audit Aktual:** [`docs/audit-vorce-v3-project-task-performance-current-state.md`](file:///d:/Project/HORA-APIs/docs/audit-vorce-v3-project-task-performance-current-state.md) (Commit `35cb507`)  
> **Status:** Planning & Design Document — **Belum ada implementasi / perubahan source code**

---

## 1. Executive Summary

Dokumen ini merupakan cetak biru teknis (*Technical Design & Implementation Plan*) untuk pengembangan **Vorce V3** yang mencakup tiga pilar utama: **Project Management**, **Task Management V3**, dan **Performance Management**, disertai fondasi pengamanan prasyarat (**Phase 0**) berdasarkan hasil audit kode aktual per commit `35cb507`.

### Prinsip Arsitektur Inti Vorce V3

1. **Direct Firestore Read First (Hemat Biaya Cloud Functions):**  
   Sesuai strategi efisiensi biaya Vorce, endpoint `GET` REST diminimalkan hingga mendekati nol. Seluruh operasi pembacaan (daftar Project, detail Task, riwayat submission/revisi, ledger Point, serta dashboard Performance) dilakukan oleh Frontend secara langsung ke **Cloud Firestore SDK** yang diproteksi **Firestore Security Rules** (isolasi tenant perusahaan + `allow write: if false`). Backend API difokuskan eksklusif untuk **operasi mutasi** yang membutuhkan otorisasi PIC/Admin, validasi plafon transaksional, server timestamp, dan update agregasi.
2. **Pemisahan Tegas Point vs Anggaran Operasional vs Payroll:**  
   - **Point** adalah nilai kontribusi pekerjaan non-finansial yang bersumber **eksklusif dari Task yang telah disetujui (Approved)**.
   - **Anggaran Project (`Maximum Budget` & `Task Budget`)** adalah plafon dana operasional kerja untuk membantu PIC mengelola proyek — **bukan** gaji, fee, atau komponen payroll.
   - **Attendance & Overtime** hanya menghasilkan **statistik pendukung** di Performance, tidak pernah menambah atau mengurangi Point, dan tidak digabungkan menjadi skor kinerja tunggal.
3. **Otorisasi Berbasis PIC Project (Resource-Scoped Authorization):**  
   Struktur organisasi langsung `Company → Project → Task` tanpa Divisi/Subproject. Admin mengatur administrasi Project & penunjukan PIC; seluruh siklus operasional Task (buat, kelola, alokasi Point/Budget, review, revisi, perpanjang deadline, approve, adjust Point, batalkan) menjadi wewenang eksklusif **PIC Project** (Admin non-PIC tidak otomatis boleh mengelola Task).
4. **Kompatibilitas Penuh terhadap Task Legacy & Koordinasi FE:**  
   Task lama (tanpa `projectId` dan tanpa Point) tetap dapat dibaca tanpa crash dan tidak diberi Project/Point fiktif. Setiap perbaikan celah keamanan Phase 0 maupun perubahan kontrak didokumentasikan secara eksplisit lengkap dengan **FE Impact & Action Checklist** agar tim Frontend mengetahui secara pasti apa yang perlu disesuaikan.

### Ringkasan Tahapan Implementasi

| Phase | Fokus Utama | Ketergantungan | Output Kunci |
|---|---|---|---|
| **Phase 0** | Security & Data Foundation (Coordinated Hardening) | Audit `35cb507` | `verifyToken`, tenant isolation, `firestore.rules`, `firestore.indexes.json`, fix timezone & `attendanceThisMonthCount`, FE Migration Guide. |
| **Phase 1** | Project Management & PIC Authorization | Phase 0 | Koleksi `projects`, `picAuthorizationHelper`, CRUD Project & PIC oleh Admin, manajemen plafon Point & Budget. |
| **Phase 2** | Task Management V3 (Project-Based) | Phase 1 | Koleksi `tasks` V3 (multi-assignee individual Point, 1-person collective submission, revisi ber-notes, perpanjangan deadline oleh PIC, soft-cancel, kompatibel legacy). |
| **Phase 3** | Point Allocation, Saldo Plafon & Point Ledger | Phase 1 & 2 | Dual balance (`allocatedPoint` vs `awardedPoint`), Hard Block guard saat create/approve, koleksi immutable `point_ledger`. |
| **Phase 4** | Performance Management (Pre-Aggregated) | Phase 0, 2, 3 | Ringkasan pre-aggregated di Firestore (`performance_monthly` & `project_performance`) untuk Task Performance, Attendance Stats, dan Overtime Stats (0 GET API). |
| **Phase 5** | API & FE Integration Contract | Phase 1–4 | Kontrak final seluruh endpoint Mutasi + kontrak Direct Firestore Read + Firestore Security Rules + FE Checklist. |

---

## 2. Business Rules yang Sudah Final

Seluruh keputusan bisnis berikut telah disepakati bersama Product Owner / Lead Engineer dan menjadi dasar baku desain teknis:

### 2.1 Aturan Project & PIC
1. Struktur hierarki mutlak: **`Company → Project → Task`** (tidak ada Divisi atau Subproject).
2. Hanya **Admin** yang dapat membuat Project, mengubah konfigurasi administratif Project (nama, deskripsi, periode, `Maximum Point`, `Maximum Budget`, status Project), dan menunjuk/mencabut **PIC**.
3. Satu Project dapat memiliki **satu atau beberapa PIC**, yang dapat berasal dari **Staff maupun Admin**.
4. **PIC Project** memegang kendali penuh atas seluruh operasi Task dalam Project tersebut: membuat/mengelola Task, mengalokasikan Point & anggaran operasional Task, melakukan review, meminta revisi (wajib menyertakan `notes`), **memperpanjang deadline**, menyetujui hasil (approval), menyesuaikan Point per individu, dan membatalkan Task.
5. **Admin yang bukan PIC** tidak diperbolehkan melakukan operasi Task (termasuk tidak boleh memperpanjang deadline atau menyetujui Task), kecuali Admin tersebut juga terdaftar dalam daftar PIC Project terkait.
6. Plafon `Maximum Point` dan `Maximum Budget` adalah **batas maksimal**, bukan target yang wajib dihabiskan.

### 2.2 Aturan Task, Multi-Assignee & Point
7. **Multi-Assignee Point Penuh:** Jika Task berbobot `10` Point diberikan kepada 2 orang (Budi & Siti), masing-masing mendapat alokasi penuh `10` Point (total alokasi terhadap plafon Project = `20` Point, bukan dibagi 5–5).
8. **Pengumpulan Kolektif (1 Orang Mewakili Grup):** Untuk Task multi-assignee, cukup **1 orang** di antara assignee yang melakukan submit evidence atas nama tanggung jawab bersama (*Task-level submission & collective approval*).
9. **Penyesuaian Point Individual saat Approval:** Saat PIC menyetujui Task, PIC dapat memberikan adjustment (`+` atau `-`) yang berbeda untuk setiap assignee secara terpisah, wajib menyertakan alasan, dan seluruh perubahannya tercatat berhistori.
10. **Saldo Plafon & Hard Block:**
    - Alokasi Point dicegat (*hard block*) saat pembuatan/edit Task bila melewati sisa plafon (`allocatedPoint + awardedPoint + taskAllocation > maxPoint`).
    - Point baru benar-benar dipotong permanen (`awardedPoint`) dan masuk ke Task Performance setelah Task **di-ACC (Approved)**.
    - Saat ACC, jika adjustment positif membuat total Point melewati `Maximum Point`, backend melakukan **HARD BLOCK** (menolak request; PIC harus mengurangi alokasi lain atau membiarkan Point tetap, atau Admin menaikkan `Maximum Point`).
    - Jika Task dibatalkan atau assignee dilepas **sebelum ACC**, alokasi Point & Budget otomatis kembali ke sisa plafon (`allocatedPoint`/`allocatedBudget` berkurang).
    - Task yang sudah **Approved (Selesai)** bersifat **FINAL** (tidak bisa di-reopen).
11. **Ketepatan Waktu Berdasarkan Submission:** Overdue/keterlambatan pengumpulan diukur dari **waktu submission yang disetujui (`submittedAt`) terhadap `currentDeadline`**, bukan waktu approval PIC (`approvedAt`).

### 2.3 Aturan Budget, Performance, & Efisiensi API
12. **Visibilitas Budget pada Direct Firestore Read:** Untuk menghemat biaya API & jumlah read Firestore, field `maxBudget`/`allocatedBudget` disimpan langsung di dokumen `projects/{projectId}` dan `budget` langsung di `tasks/{taskId}`. Frontend menentukan apakah angka anggaran ditampilkan di UI sesuai peran, sementara Firestore Rules tetap menegakkan isolasi antar-perusahaan dan `allow write: if false`.
13. **Pemisahan Performance:** Performance terdiri dari 3 modul terpisah — **Task Performance (Point)**, **Attendance Statistics (Statistik Factual)**, dan **Overtime Statistics (Statistik Factual)** — tanpa formula penggabungan skor dan tanpa payroll.
14. **Pre-Aggregated Summary (0 GET API):** Agregasi Performance bulanan & per-project dihitung dan diperbarui otomatis oleh backend ke dokumen ringkasan Firestore saat event terjadi, sehingga FE cukup melakukan Direct Firestore Read.
15. **Scope Alpha & Koreksi Absensi:** Perhitungan ketidakhadiran (`alpha`) dan fitur koreksi absensi/overtime oleh Admin **ditunda di luar scope V3** agar data Attendance Statistics tetap 100% faktual dan akurat terhadap kondisi jadwal shift eksisting (CRUD shift via FE).

---

## 3. Arsitektur Target V3

### 3.1 Arsitektur High-Level (Command / Query Separation)

Vorce V3 mengadopsi pola pemisahan jalur baca dan tulis (*CQRS-lite*) berbasis Firebase:

```mermaid
flowchart TB
    subgraph Client["Frontend (Flutter Mobile & Web Admin)"]
        FE_Read["Direct Firestore Read\n(Snapshots / One-time Query)\n- Projects, Tasks, Point Ledger\n- Performance Monthly & Project Summary\n- Absensi, Overtimes, Leaves"]
        FE_Write["HTTPS REST Mutations\n(Authorization: Bearer JWT/Firebase Token)\n- Project & PIC CRUD\n- Task Lifecycle & Approval\n- Attendance & Overtime Actions"]
    end

    subgraph Security["Firebase Security Layer"]
        Rules["Firestore Security Rules\n- Tenant Isolation (companyId)\n- allow write: if false\n(Cegah manipulasi client)"]
        MW["Backend Middleware\n- verifyToken (JWT/Firebase)\n- resolveCompanyContext\n- projectAuthHelper (Admin vs PIC)"]
    end

    subgraph Backend["Cloud Functions Gen2 (asia-southeast2)"]
        ProjAPI["routes/project.js\n+ helper/projectService.js"]
        TaskAPI["routes/tugas.js (V3)\n+ helper/taskService.js"]
        AbsAPI["routes/absensi.js\n+ scheduler/scheduler.js"]
        PerfSvc["helper/performanceService.js\n(Event-driven Pre-Aggregator)"]
    end

    subgraph DB["Cloud Firestore (companies/{companyId}/...)"]
        ColProj["projects/{projectId}"]
        ColTask["tasks/{taskId}\n(+ sub: submissions, history)"]
        ColLedger["point_ledger/{entryId}"]
        ColPerfM["performance_monthly/{YYYY-MM}_{email}"]
        ColPerfP["project_performance/{projectId}_{email}"]
        ColAbs["absensi / overtimes / leaves"]
    end

    FE_Read --> Rules --> DB
    FE_Write --> MW --> ProjAPI & TaskAPI & AbsAPI
    ProjAPI --> ColProj
    TaskAPI --> ColProj & ColTask & ColLedger & PerfSvc
    AbsAPI --> ColAbs & PerfSvc
    PerfSvc --> ColPerfM & ColPerfP
```

### 3.2 Diagram Relasi Data Konseptual

```mermaid
erDiagram
    COMPANY ||--o{ EMPLOYEE : "has (companies/{id}/employees)"
    COMPANY ||--o{ PROJECT : "owns (companies/{id}/projects)"
    COMPANY ||--o{ TASK : "contains (companies/{id}/tasks)"
    COMPANY ||--o{ POINT_LEDGER : "records (companies/{id}/point_ledger)"
    COMPANY ||--o{ PERF_MONTHLY : "summarizes (performance_monthly)"
    COMPANY ||--o{ PERF_PROJECT : "summarizes (project_performance)"
    COMPANY ||--o{ ABSENSI : "tracks (absensi)"
    COMPANY ||--o{ OVERTIME : "tracks (overtimes)"
    COMPANY ||--o{ LEAVE : "tracks (leaves)"

    PROJECT ||--o{ TASK : "groups (task.projectId)"
    PROJECT ||--o{ PERF_PROJECT : "aggregates"
    EMPLOYEE }o--o{ PROJECT : "manages as PIC (project.picEmails[])"
    EMPLOYEE }o--o{ TASK : "assigned (task.assignments map)"
    TASK ||--o{ POINT_LEDGER : "generates upon approval"
    ABSENSI ||--o| OVERTIME : "transitions atomically"
```

### 3.3 Tabel Hak Akses Menyeluruh (RBAC + Project PIC)

| Aksi / Resource | Admin (Bukan PIC) | Admin (Sekaligus PIC) | Staff (PIC Project) | Staff (Assignee) | Staff (Non-Assignee) |
|---|:---:|:---:|:---:|:---:|:---:|
| Buat / Edit / Arsipkan Project | ✅ | ✅ | ❌ | ❌ | ❌ |
| Tambah / Hapus PIC Project | ✅ | ✅ | ❌ | ❌ | ❌ |
| Ubah `Maximum Point` / `Maximum Budget` Project | ✅ | ✅ | ❌ | ❌ | ❌ |
| Buat / Edit / Batalkan Task di Project | ❌ | ✅ | ✅ | ❌ | ❌ |
| Alokasi Point & Budget Task | ❌ | ✅ | ✅ | ❌ | ❌ |
| Submit Evidence / Hasil Task | ❌ | ❌ *(kecuali juga assignee)* | ❌ *(kecuali juga assignee)* | ✅ *(1 org wakil grup)* | ❌ |
| Review & Minta Revisi Task (wajib `notes`) | ❌ | ✅ | ✅ | ❌ | ❌ |
| Perpanjang Deadline Task (wajib `reason`) | ❌ | ✅ | ✅ | ❌ | ❌ |
| Approve Task & Adjust Point Individual | ❌ | ✅ | ✅ | ❌ | ❌ |
| Baca Project & Task (Direct Firestore) | ✅ (Company) | ✅ (Company) | ✅ (Company) | ✅ (Company) | ✅ (Company)* |
| Baca Performance & Statistik Semua Karyawan | ✅ | ✅ | ✅ (Project-nya) | ❌ (Milik sendiri) | ❌ (Milik sendiri) |

> *Catatan: Untuk kemudahan kolaborasi & efisiensi Direct Firestore Read, isolasi baca utama ditegakkan pada level tenant perusahaan (`companyId`). Jika ke depan diperlukan pembatasan baca Task hanya untuk assignee/PIC/Admin, aturan Firestore Rules pada koleksi `tasks` dapat diperketat menggunakan `request.auth.token.email in resource.data.assignedTo || isProjectPic || isCompanyAdmin`.*

---

## 4. Phase 0 — Security & Data Foundation

Berdasarkan temuan P0/P1 pada [`audit-vorce-v3-project-task-performance-current-state.md`](file:///d:/Project/HORA-APIs/docs/audit-vorce-v3-project-task-performance-current-state.md), Phase 0 menerapkan **Coordinated Hardening**: perbaikan keamanan & konsistensi data yang langsung dieksekusi sebelum V3, dipisahkan tegas dari perubahan yang memerlukan koordinasi rilis dengan FE.

### 4.1 Wajib Dikerjakan Sebelum Phase 1 (Pre-V3 Blocker)

| # | Item Perbaikan | Referensi Kode Aktual | Tindakan Teknis | Dampak ke FE |
|---|---|---|---|---|
| **0.1** | Pasang `verifyToken` & ownership check pada endpoint checkout/overtime | [`absensi.js:339, 435, 608`](file:///d:/Project/HORA-APIs/functions/routes/absensi.js#L339) | Ganti cek prefix `"Bearer "` manual menjadi middleware `verifyToken`. Validasi `req.user.idCompany === IDPerusahaan` dan `req.user.email === absensiData.idKaryawan` (atau `uid` cocok). | **Rendah** — FE sudah mengirim `Authorization: Bearer <token>`, pastikan token yang dikirim adalah JWT Vorce / Firebase ID Token valid (bukan dummy string). |
| **0.2** | Tenant & role isolation pada `GET /absensi/HomeA` & `/indie` | [`absensi.js:43, 111`](file:///d:/Project/HORA-APIs/functions/routes/absensi.js#L43) | Paksa `idPerusahaan === req.user.idCompany`. Pada `/HomeA` wajib `req.user.role === "admin"`. Pada `/indie`, staff hanya boleh query `idkaryawan === req.user.email`/`uid`. Tambahkan mapping field baru (`status`, `isEarly`, `earlyArrivalMinutes`, `checkoutMethod`, `hasOvertime`, `overtimeId`, `overtimeStatus`, `overtimeRecognizedMinutes`, `scheduledShiftEnd`, `systemClosedAt`). | **Rendah (Non-breaking additive)** — Field lama dipertahankan; FE tidak bisa lagi query lintas company. |
| **0.3** | Perbaikan kontrol akses `tugas.js`, `izin.js`, `reimburse.js`, & `company.js` | [`tugas.js:55, 246`](file:///d:/Project/HORA-APIs/functions/routes/tugas.js#L55), [`izin.js:164`](file:///d:/Project/HORA-APIs/functions/routes/izin.js#L164), [`reimburse.js:44`](file:///d:/Project/HORA-APIs/functions/routes/reimburse.js#L44), [`company.js:1381`](file:///d:/Project/HORA-APIs/functions/routes/company.js#L1381) | - `POST /tugas/add-attachment`: cek pengirim adalah assignee/PIC/Admin.<br>- `GET /izin/list` & `GET /reimburse/list`: filter `where("userId", "==", req.user.email)` jika bukan Admin.<br>- `GET /company/employees/:email`: sembunyikan field `gaji` jika requester bukan Admin dan bukan pemilik profil; atau batasi staff hanya boleh melihat profil miliknya sendiri. | **Sedang (Wajib Koordinasi FE)** — Halaman list izin/reimburse/detail pegawai di FE staff tidak lagi menerima data milik pegawai lain / field `gaji` orang lain. |
| **0.4** | Kelola `firestore.rules` & `firestore.indexes.json` di repositori | [`firebase.json`](file:///d:/Project/HORA-APIs/firebase.json) | Tambahkan konfigurasi `"firestore": { "rules": "firestore.rules", "indexes": "firestore.indexes.json" }` di `firebase.json`. Definisikan rules tenant isolation + `allow write: if false` untuk `absensi`, `overtimes`, `tasks`, `projects`, `point_ledger`, `performance_monthly`, `project_performance`. Definisikan composite & `COLLECTION_GROUP` index `(status, autoCheckoutCutoff)` untuk `scheduledAttendanceAutoCheckout`. | **Tinggi (Enabler FE)** — Memungkinkan FE melakukan Direct Firestore Read dengan aman tanpa error `PERMISSION_DENIED` atau `FAILED_PRECONDITION`. |
| **0.5** | Standarisasi identifier karyawan (`email` vs `uid`) | [`absensi.js:252`](file:///d:/Project/HORA-APIs/functions/routes/absensi.js#L252), [`employeeService.js:268`](file:///d:/Project/HORA-APIs/functions/helper/employeeService.js#L268) | Tetapkan **email (lowercase, trimmed)** sebagai canonical key (`employeeEmail`) pada seluruh dokumen baru (`projects`, `tasks`, `point_ledger`, `performance_*`). Pada `POST /api/absensi`, simpan juga `employeeEmail` (resolved dari `req.user.email` / lookup `users`) berdampingan dengan `idKaryawan` demi backward compatibility. | **Nol Breaking Change** — Field `idKaryawan` tetap dipertahankan. |
| **0.6** | Perbaikan bug timezone & `attendanceThisMonthCount` | [`absensi.js:216`](file:///d:/Project/HORA-APIs/functions/routes/absensi.js#L216), [`employeeService.js:270, 305`](file:///d:/Project/HORA-APIs/functions/helper/employeeService.js#L270), [`shiftScheduleService.js:157-224`](file:///d:/Project/HORA-APIs/functions/helper/shiftScheduleService.js#L157), [`scheduler.js:297`](file:///d:/Project/HORA-APIs/functions/scheduler/scheduler.js#L297) | - Double check-in pakai batas hari dalam timezone `zone` (`Asia/Jakarta`), bukan `new Date().setHours(0,0,0,0)` UTC.<br>- Perbaiki `calculateLateness`/`calculateEarlyArrival` untuk shift lintas malam (bandingkan terhadap `scheduledShiftStart` UTC).<br>- Pisahkan query `attendanceThisMonthCount` di `employeeService.js` dari `limit(5)` recent attendance.<br>- Samakan `actualDurationMinutes` auto-close overtime dengan `(endAt - startAt)` (`360` menit) dan tambahkan `logCompanyActivity` di `scheduler.js`. | **Nol Breaking Change** — Angka statistik menjadi akurat. |
| **0.7** | Buat reusable Authorization Helper (`helper/authHelper.js`) | Baru (refaktor dari [`company.js:1328`](file:///d:/Project/HORA-APIs/functions/routes/company.js#L1328)) | Ekstrak `resolveCompanyContext(req)` + helper `requireAdmin(req)` agar seluruh route V3 dan legacy memakai validasi tenant yang seragam. | **Nol Breaking Change**. |

### 4.2 Koordinasi Rilis Terencana dengan Tim FE (Breaking Changes Terkelola)

| # | Item Perbaikan | Referensi Kode Aktual | Strategi Koordinasi FE |
|---|---|---|---|
| **0.8** | Wajibkan `verifyToken` pada `POST /api/absensi` (Check-in) | [`absensi.js:186`](file:///d:/Project/HORA-APIs/functions/routes/absensi.js#L186) | **Wajib diinformasikan ke FE:** Sebelumnya check-in tidak meminta Bearer token. Lakukan rollout 2 tahap: (1) FE merilis update yang mengirim `Authorization: Bearer <token>` pada `POST /api/absensi`; (2) BE mengaktifkan strict `verifyToken` setelah versi FE lama tidak aktif. |
| **0.9** | Proteksi `GET /api/arsip/Kinerja`, `/stat*`, dan `/export/*` | [`arsip.js:70, 165, 211, 254, 434, 717, 777, 953, 1011`](file:///d:/Project/HORA-APIs/functions/routes/arsip.js#L70) | - `/Kinerja` & `/stat*`: pasang `verifyToken` + cek `role === "admin"` & `idCompany`.<br>- `/export/*` (link di email): karena diklik dari browser tanpa header Authorization, terbitkan **signed short-lived JWT download token** (`?token=...`, expired 24 jam) saat `/stat*` mengirim email. FE tidak perlu berubah kecuali memanggil `/export/*` langsung dari app. |
| **0.10** | Perbaiki `DELETE /api/company/delete-company` | [`company.js:1269`](file:///d:/Project/HORA-APIs/functions/routes/company.js#L1269) | Lengkapi daftar `subCollections` yang dibersihkan agar mencakup `absensi`, `overtimes`, `employees`, `schedules`, `shifts`, `faceid`, `reimbursements`, `projects`, `point_ledger`, `performance_monthly`, `project_performance`. |

### 4.3 Technical Debt di Luar Blocker V3 (Bisa Dikerjakan Paralel/Setelah V3)

- Validasi kepemilikan `uploadedBy` dan umur file pada `getFileUrlById` di [`absensi.js:20-37`](file:///d:/Project/HORA-APIs/functions/routes/absensi.js#L20-L37) untuk mencegah replay `idBerkasFoto`.
- Perbaikan grouping `arsip.js` (`/export/kehadiran`, `/export/tugas`) agar mengelompokkan berdasarkan `email`/`idKaryawan` alih-alih `namaKaryawan` string.
- Menyatukan format respons `PUT /api/absensi/pulang` (saat ini plain text `"updated"`) ke JSON (butuh koordinasi FE agar tidak merusak parser lama).
- Audit konsistensi endpoint legacy `POST /api/company/fire-employee` vs `POST /api/company/employees/:email/deactivate`.

---

## 5. Phase 1 — Project Management

### 5.1 Struktur Data Firestore (`companies/{companyId}/projects/{projectId}`)

Mengikuti pola konvensi Vorce (*1-level flat subcollection* di bawah `companies/{companyId}` seperti `absensi`, `overtimes`, `employees`, `tasks`):

```json
{
  "companyId": "comp_abc123",
  "name": "Peluncuran Aplikasi Mobile Q4",
  "description": "Pengembangan dan perilisan fitur V3",
  "status": "active",
  "startDate": "Timestamp",
  "endDate": "Timestamp",

  "picEmails": ["budi@company.com", "admin2@company.com"],
  "pics": [
    {
      "email": "budi@company.com",
      "name": "Budi Santoso",
      "photoURL": "https://cdn.vorce.id/...",
      "assignedAt": "Timestamp",
      "assignedBy": "owner@company.com"
    }
  ],

  "maxPoint": 1000,
  "allocatedPoint": 20,
  "awardedPoint": 0,

  "maxBudget": 15000000,
  "allocatedBudget": 2500000,

  "taskStats": {
    "total": 1,
    "active": 1,
    "completed": 0,
    "cancelled": 0
  },

  "createdBy": "owner@company.com",
  "createdAt": "Timestamp",
  "updatedAt": "Timestamp",
  "archivedAt": null,
  "cancelledAt": null
}
```

**Penjelasan Desain Field:**
- **Sisa Plafon (Derived, tidak rawan drift):**
  - `remainingPoint = maxPoint - allocatedPoint - awardedPoint`
  - `remainingBudget = maxBudget - allocatedBudget`
- **Bentuk Dokumen PIC:** Disimpan ganda secara konsisten di dalam dokumen Project:
  - `picEmails: string[]` — digunakan untuk query cepat `where("picEmails", "array-contains", email)` oleh FE (menampilkan daftar Project yang dikelola PIC) dan pengecekan cepat di Firestore Rules / Backend Middleware.
  - `pics: Array<Object>` — menyimpan metadata tampilan (`name`, `photoURL`, `assignedAt`, `assignedBy`) agar FE tidak perlu melakukan $N+1$ query ke `users` saat merender daftar PIC.
- **Status Project:** `"active"` | `"completed"` | `"archived"` | `"cancelled"`.
  - Project berstatus `"archived"` atau `"cancelled"` bersifat **read-only** (PIC tidak bisa membuat Task baru atau mengubah alokasi).
- **Tanpa Divisi / Subproject:** Tidak ada field `parentProjectId` atau `divisionId`.

### 5.2 Aturan Akses & Helper Otorisasi PIC (`helper/projectAuthHelper.js`)

Untuk menggantikan pola hardcode `req.user.role === "admin"` di `tugas.js`, dibangun helper otorisasi terpusat:
1. **`assertCompanyAdmin(req, companyId)`:** Memastikan `req.user.idCompany === companyId` dan `req.user.role === "admin"`. Dipakai untuk Create/Update/Archive/Cancel Project dan Manage PIC.
2. **`assertProjectPic(req, companyId, projectId, transaction?)`:**
   - Membaca dokumen `companies/{companyId}/projects/{projectId}` (mendukung read dalam transaksi Firestore agar anti-race-condition).
   - Memastikan Project eksis dan berada di `companyId` yang sama.
   - Memastikan `project.picEmails.includes(req.user.email)` — **tanpa pengecualian untuk Admin non-PIC!**
   - Jika tidak terdaftar di `picEmails` $\rightarrow$ HTTP `403 Forbidden` (`code: "NOT_PROJECT_PIC"`).

### 5.3 Validasi Bisnis & Transaksi Plafon Project

1. **Validasi Penunjukan PIC:** Setiap email di `picEmails` wajib berstatus `"active"` di `companies/{companyId}/employees/{email}` (boleh `role: "staff"` maupun `role: "admin"`). Minimal 1 PIC wajib ada pada Project `"active"`.
2. **Pengubahan Plafon oleh Admin (`PATCH /api/projects/:projectId`):**
   - Dilakukan di dalam `db.runTransaction`:
   - `newMaxPoint` **tidak boleh lebih kecil** dari `allocatedPoint + awardedPoint` saat ini (`HTTP 400 CEILING_BELOW_USED`).
   - `newMaxBudget` **tidak boleh lebih kecil** dari `allocatedBudget` saat ini (`HTTP 400 BUDGET_BELOW_ALLOCATED`).
3. **Pencabutan PIC & Karyawan Resign:**
   - Jika seorang PIC dinonaktifkan (`deactivateEmployee` di [`employeeService.js:544`](file:///d:/Project/HORA-APIs/functions/helper/employeeService.js#L544)), `deactivateEmployee` tidak menghapus histori Project-nya, tetapi login/aksesnya otomatis terblokir karena `users/{email}.idCompany = null`. Admin dapat mengganti/menambah PIC baru kapan saja.
4. **Pembatalan / Pengarsipan Project:**
   - Project tidak boleh dihapus permanen (*hard delete*) agar histori Task & Performance tetap utuh.
   - Jika Project dibatalkan saat masih ada Task aktif (`status` belum `approved`/`cancelled`), validasi menolak pembatalan sampai PIC menyelesaikan/membatalkan Task aktifnya, atau opsi cascade-cancel yang dicatat jelas di audit log.
5. **Audit Log:** Seluruh mutasi mencatat log ke `companies/{companyId}/logs` via `logCompanyActivity`: `CREATE_PROJECT`, `UPDATE_PROJECT`, `UPDATE_PROJECT_PLAFON`, `UPDATE_PROJECT_PICS`, `ARCHIVE_PROJECT`, `CANCEL_PROJECT`.

---

## 6. Phase 2 — Task Management V3

### 6.1 Strategi Transisi dari Legacy Task

Berdasarkan audit [`functions/routes/tugas.js`](file:///d:/Project/HORA-APIs/functions/routes/tugas.js), seluruh task lama berada di `companies/{companyId}/tasks/{taskId}` tanpa `projectId` dan memakai status `"Proses" | "Tunda" | "Selesai"`.

**Rekomendasi: Refactor Terstruktur di Koleksi yang Sama (`companies/{companyId}/tasks`) dengan Field `schemaVersion: 3`**
- **Alasan:** Menjaga satu koleksi `tasks` memudahkan FE membaca riwayat gabungan dan menjaga kompatibilitas endpoint lama, tanpa perlu memindahkan (*copy-delete*) ribuan dokumen legacy.
- **Pembeda Jelas:**
  - Task V3 memiliki `schemaVersion: 3` dan `projectId: "<id>"` (wajib).
  - Task Legacy tidak memiliki `schemaVersion` (atau `projectId: null`) dan tidak pernah masuk ke kalkulasi Point Performance V3.

### 6.2 Perbandingan Alternatif Multi-Assignee (Evaluasi Teknis)

| Dimensi Evaluasi | Alternatif A: Task-Level Submission & Approval *(DIPILIH)* | Alternatif B: Per-Assignee Submission & Approval |
|---|---|---|
| **Alur Kerja** | 1 orang di antara assignee mengumpulkan hasil atas nama grup. PIC mereview, meminta revisi, atau menyetujui 1 Task sekaligus, lalu menetapkan adjustment Point untuk tiap individu saat ACC. | Setiap assignee mengunggah hasil sendiri, punya status sendiri, bisa direvisi/di-ACC pada waktu berbeda dalam 1 Task yang sama. |
| **Kompleksitas Backend** | **Rendah–Sedang:** 1 state machine di level Task, 1 transaksi approval yang sekaligus memposting Point Ledger untuk semua assignee. | **Tinggi:** Butuh state machine per-assignment + agregator status parent Task, risiko transaksi parsial dan sinkronisasi deadline/revisi rumit. |
| **Pengalaman Pengguna (UX)** | **Sederhana & Natural:** Sesuai kerja tim lapangan di mana 1 Task adalah tanggung jawab bersama; 1 orang cukup upload bukti kerja kelompok. | **Berisik:** Untuk 1 tugas kelompok, semua anggota terpaksa upload file bukti yang sama berulang kali. |
| **Kebutuhan Individual Point** | **100% Terpenuhi:** Map `assignments[emailKey]` menyimpan `initialPoint`, `adjustmentPoint`, `finalPoint`, `adjustmentReason` per individu. | Terpenuhi, tetapi dengan overhead state yang jauh lebih besar. |

> **Keputusan Final:** Mengadopsi **Alternatif A (Task-Level Submission & Collective Approval + Individual Point Assignment & Adjustment)** sesuai arahan bisnis.

### 6.3 Struktur Data Task V3 (`companies/{companyId}/tasks/{taskId}`)

```json
{
  "schemaVersion": 3,
  "companyId": "comp_abc123",
  "projectId": "proj_xyz789",
  "projectName": "Peluncuran Aplikasi Mobile Q4",
  "picEmail": "budi@company.com",

  "title": "Integrasi Halaman Pembayaran",
  "description": "Implementasi UI dan endpoint verifikasi pembayaran.",
  "priority": "high",

  "status": "in_progress",
  "pointPerAssignee": 10,
  "totalAllocatedPoint": 20,
  "totalFinalPoint": null,
  "budget": 1500000,

  "assignedTo": ["andi@company.com", "siti@company.com"],
  "assignments": {
    "andi_at_company_com": {
      "email": "andi@company.com",
      "name": "Andi Pratama",
      "photoURL": "https://cdn.vorce.id/...",
      "initialPoint": 10,
      "adjustmentPoint": 0,
      "finalPoint": null,
      "adjustmentReason": null,
      "adjustedBy": null,
      "adjustedAt": null
    },
    "siti_at_company_com": {
      "email": "siti@company.com",
      "name": "Siti Aminah",
      "photoURL": "https://cdn.vorce.id/...",
      "initialPoint": 10,
      "adjustmentPoint": 0,
      "finalPoint": null,
      "adjustmentReason": null,
      "adjustedBy": null,
      "adjustedAt": null
    }
  },

  "startDate": "Timestamp | null",
  "initialDeadline": "Timestamp",
  "currentDeadline": "Timestamp",
  "deadlineExtensionCount": 0,

  "firstSubmittedAt": null,
  "lastSubmittedAt": null,
  "lastSubmittedBy": null,
  "revisionCount": 0,
  "approvedAt": null,
  "approvedBy": null,
  "isLateSubmission": null,

  "cancelledAt": null,
  "cancelledBy": null,
  "cancellationReason": null,

  "createdBy": "budi@company.com",
  "createdAt": "Timestamp",
  "updatedAt": "Timestamp"
}
```

> **Pencegahan Batas 1 MB Firestore (Menjawab Temuan Audit [`tugas.js:280`](file:///d:/Project/HORA-APIs/functions/routes/tugas.js#L280)):**  
> Riwayat submission, evidence, revisi, dan perpanjangan deadline **TIDAK** ditumpuk dalam satu array tanpa batas di dokumen utama Task, melainkan disimpan dalam subcollection terstruktur:
> - `companies/{companyId}/tasks/{taskId}/submissions/{submissionId}`: menyimpan `{ cycleNumber, submittedBy, submittedByName, notes, files: [{ fileId, fileName, fileUrl, mimeType, size }], submittedAt, isLateAtSubmission, reviewStatus ("pending" | "revision_requested" | "approved"), reviewedBy, reviewedAt, revisionNotes }`.
> - `companies/{companyId}/tasks/{taskId}/events/{eventId}`: log terstruktur untuk setiap perubahan penting (`TASK_CREATED`, `SUBMITTED`, `REVISION_REQUESTED`, `DEADLINE_EXTENDED` berisi `{ oldDeadline, newDeadline, reason, actorEmail }`, `ASSIGNEE_CHANGED`, `APPROVED`, `CANCELLED`).

### 6.4 State Machine & Alur Submission, Revisi, Perpanjangan Deadline, Approval

Mengatasi *semantic drift* status `"Tunda"` pada kode lama ([`tugas.js:318`](file:///d:/Project/HORA-APIs/functions/routes/tugas.js#L318)), Task V3 menggunakan status eksplisit dan jelas:

```mermaid
stateDiagram-v2
    [*] --> in_progress: PIC Create Task\n(allocatedPoint += N * point)

    in_progress --> submitted: Assignee (1 org wakil) Submit Evidence\n(firstSubmittedAt / lastSubmittedAt = now)
    submitted --> revision_requested: PIC Minta Revisi\n(WAJIB revisionNotes, revisionCount++)
    revision_requested --> submitted: Assignee Resubmit Evidence\n(lastSubmittedAt = now)

    in_progress --> in_progress: PIC Perpanjang Deadline\n(Catat old->new deadline + reason)
    revision_requested --> revision_requested: PIC Perpanjang Deadline\n(Catat old->new deadline + reason)

    submitted --> approved: PIC Approve + Individual Point Adjust\n(Hard Block cek plafon -> Posting Point Ledger & Performance)

    in_progress --> cancelled: PIC Batalkan Task\n(Kembalikan allocatedPoint & allocatedBudget)
    submitted --> cancelled: PIC Batalkan Task\n(Kembalikan allocatedPoint & allocatedBudget)
    revision_requested --> cancelled: PIC Batalkan Task\n(Kembalikan allocatedPoint & allocatedBudget)

    approved --> [*]: FINAL (Immutable)
    cancelled --> [*]: FINAL (Non-destructive)
```

### 6.5 Aturan Akurasi Ketepatan Waktu (Anti-Penalty Approval Delay)

Menjawab cacat logika overdue di [`tugas.js:84-96`](file:///d:/Project/HORA-APIs/functions/routes/tugas.js#L84-L96):
- Ketika assignee melakukan submit, backend mencatat `submittedAt = Timestamp.now()` dan mengevaluasi `isLateAtSubmission = submittedAt > currentDeadline`.
- Ketika PIC melakukan approval pada `approvedAt`, ketepatan waktu Task dikunci berdasarkan **`lastSubmittedAt` (submission yang disetujui) dibandingkan `currentDeadline`** — **BUKAN** `approvedAt`!
- Contoh: `currentDeadline` = 10 Des 17:00. Assignee submit 10 Des 16:30 (`isLateSubmission = false`). PIC baru ACC 12 Des 09:00 (`approvedAt` = 12 Des). Hasilnya: **Tepat Waktu (`isLateSubmission = false`)**, dan Point masuk ke periode bulan **Desember** berdasarkan `approvedAt`.

### 6.6 Notifikasi Task V3

Memanfaatkan pola yang sudah ada di codebase (`users/{email}/notifications` seperti [`company.js:360`](file:///d:/Project/HORA-APIs/functions/routes/company.js#L360) + FCM `sendEachForMulticast` seperti [`FCM/fcm.js:139`](file:///d:/Project/HORA-APIs/functions/FCM/fcm.js#L139)) via helper baru `helper/notificationService.js`:
- **Task Assigned / Edited / Deadline Extended / Cancelled** $\rightarrow$ kirim in-app + FCM ke seluruh `assignedTo`.
- **Task Submitted / Resubmitted** $\rightarrow$ kirim in-app + FCM ke seluruh `project.picEmails`.
- **Revision Requested** $\rightarrow$ kirim in-app + FCM ke seluruh `assignedTo` (termasuk ringkasan `revisionNotes`).
- **Task Approved (+ Final Point)** $\rightarrow$ kirim in-app + FCM personal ke masing-masing assignee dengan perolehan Point finalnya.

---

## 7. Phase 3 — Point Allocation & Tracking

### 7.1 Model Saldo Plafon Project & Walkthrough Perhitungan

Project menyimpan 3 komponen Point secara transaksional:
- `maxPoint`: Plafon maksimal yang ditetapkan Admin.
- `allocatedPoint`: Total Point yang sedang dialokasikan pada Task yang **belum selesai & belum dibatalkan**.
- `awardedPoint`: Total Point final yang **sudah disetujui (Approved)** dan masuk ke Task Performance pekerja.
- **Sisa Tersedia (`remainingPoint`):** `maxPoint - allocatedPoint - awardedPoint`.

#### Simulasi Alur Nyata (Sesuai Contoh Bisnis)

| Langkah | Aksi | `maxPoint` | `allocatedPoint` | `awardedPoint` | `remainingPoint` | Validasi Guard |
|---|---|---:|---:|---:|---:|---|
| 0 | Admin buat Project (`maxPoint: 1000`) | 1000 | 0 | 0 | **1000** | `maxPoint >= 0` |
| 1 | PIC buat Task A (`pointPerAssignee: 10`, assignee: Budi & Siti $\rightarrow$ alokasi `20`) | 1000 | **20** | 0 | **980** | Cek `0 + 0 + 20 <= 1000` ✅ |
| 2 | PIC ACC Task A dengan adjustment: Budi `10 + 2 = 12`, Siti `10 - 1 = 9` (total final = `21`, selisih `+1`) | 1000 | **0** *(20 dilepas)* | **21** *(+12 Budi, +9 Siti)* | **979** | Cek `(20 - 20) + 0 + 21 <= 1000` ✅ |
| 3 | Misal sisa tinggal `0`, PIC ACC Task B dengan adjustment `+5` | 1000 | — | — | — | Cek `> 1000` $\rightarrow$ ❌ **HTTP 400 `POINT_CEILING_EXCEEDED` (HARD BLOCK)** |

### 7.2 Desain Point Ledger (`companies/{companyId}/point_ledger/{entryId}`)

Agar riwayat Point tidak pernah hilang atau tertimpa angka total, setiap persetujuan Task menulis **1 dokumen ledger immutable per assignee** di dalam **transaksi Firestore yang sama** saat approval:

```json
{
  "companyId": "comp_abc123",
  "projectId": "proj_xyz789",
  "projectName": "Peluncuran Aplikasi Mobile Q4",
  "taskId": "task_001",
  "taskTitle": "Integrasi Halaman Pembayaran",
  "employeeEmail": "budi@company.com",
  "employeeName": "Budi Santoso",

  "initialPoint": 10,
  "adjustmentPoint": 2,
  "finalPoint": 12,
  "adjustmentReason": "Menyelesaikan dokumentasi tambahan sebelum deadline",

  "isLateSubmission": false,
  "submittedAt": "Timestamp",
  "approvedAt": "Timestamp",
  "approvedBy": "pic@company.com",
  "periodMonth": "2026-12",

  "createdAt": "Timestamp"
}
```

- **Validasi Nilai Final Individual:** `finalPoint = initialPoint + adjustmentPoint` wajib $\ge 0$ (tidak boleh menghasilkan Point negatif; jika `adjustmentPoint !== 0`, `adjustmentReason` wajib diisi).
- **`periodMonth` (`"YYYY-MM"`):** Dihitung oleh server dalam timezone perusahaan (`Asia/Jakarta`) dari `approvedAt` sehingga query bulanan oleh FE/BE tidak pernah meleset akibat offset UTC!

### 7.3 Matriks Penanganan Kasus Khusus Plafon

| Kasus Khusus | Perilaku Transaksional Backend |
|---|---|
| **Task dibatalkan (sebelum ACC)** | Transaksi: `project.allocatedPoint -= task.totalAllocatedPoint`, `project.allocatedBudget -= task.budget`, `task.status = "cancelled"`. Tidak ada entri di `point_ledger`. |
| **Assignee dihapus dari Task (sebelum ACC)** | Transaksi: hapus dari `assignedTo` & `assignments`, `task.totalAllocatedPoint -= pointPerAssignee`, `project.allocatedPoint -= pointPerAssignee`. Minimal 1 assignee tersisa. |
| **Assignee ditambah ke Task (sebelum ACC)** | Transaksi: cek Hard Block `allocatedPoint + awardedPoint + pointPerAssignee <= maxPoint`. Jika lolos, tambah `allocatedPoint` dan masukkan ke `assignments`. |
| **Task direvisi (`revision_requested`)** | Tidak mengubah `allocatedPoint` maupun `awardedPoint` (alokasi tetap ter-reserve). |
| **Point disesuaikan saat ACC (`+/-`)** | Transaksi: cek Hard Block `(allocatedPoint - task.totalAllocatedPoint) + awardedPoint + sum(finalPoints) <= maxPoint`. Jika lolos: pindahkan ke `awardedPoint`, tulis `point_ledger`, dan update ringkasan Performance. |
| **Task sudah Approved (upaya buka kembali)** | **Ditolak (`HTTP 409 TASK_ALREADY_APPROVED`).** Task yang sudah ACC bersifat final/immutable demi integritas ledger & Performance. |
| **Admin mengubah `maxPoint` / `maxBudget`** | Transaksi: tolak jika `newMaxPoint < allocatedPoint + awardedPoint` atau `newMaxBudget < allocatedBudget`. |

---

## 8. Phase 4 — Performance Management

### 8.1 Evaluasi Strategi Agregasi (Read-Time vs Scheduler vs Pre-Aggregated)

| Kriteria | Pre-Aggregated Summary di Firestore *(DIPILIH)* | Read-Time via Backend GET API | Scheduled Batch Cron |
|---|---|---|---|
| **Biaya API & Firestore Read** | **Sangat Rendah (0 GET API, 1 Firestore read per view)** | Tinggi (Cloud Function invocation + puluhan/ratusan read per buka halaman) | Sedang (cron tetap jalan + delay data) |
| **Kecepatan & UX FE** | **Instan & Realtime** (mendukung Firestore `snapshots()`) | Lambat seiring pertumbuhan data | Tidak realtime (stale sampai cron jalan) |
| **Akurasi Timezone & Histori Resign** | **Sangat Tinggi** (`periodMonth` dikunci server WIB saat event; tetap utuh meski user resign) | Tinggi (jika query benar) | Tinggi |
| **Kompleksitas Implementasi** | Sedang — perlu `helper/performanceService.js` dipanggil di titik mutasi (Task Approve, Attendance, Overtime, Leave Approve) | Rendah di write, tinggi di query optimization | Sedang |

> **Keputusan Final:** Menggunakan **Pre-Aggregated Summary di Firestore (0 GET API)** yang diperbarui secara atomik/konsisten melalui `helper/performanceService.js`, sehingga FE cukup membaca 1 dokumen ringkasan langsung dari Firestore.

### 8.2 Struktur Dokumen Ringkasan Performance (Tiga Bagian Terpisah)

#### A. Ringkasan Bulanan per Karyawan: `companies/{companyId}/performance_monthly/{YYYY-MM}_{safeEmail}`

Menyimpan **3 blok data terpisah** (TIDAK ADA field skor gabungan!):

```json
{
  "companyId": "comp_abc123",
  "periodMonth": "2026-12",
  "employeeEmail": "budi@company.com",
  "employeeName": "Budi Santoso",

  "taskPerformance": {
    "totalPoint": 45,
    "completedTaskCount": 4,
    "onTimeTaskCount": 3,
    "lateTaskCount": 1,
    "positiveAdjustmentTotal": 5,
    "negativeAdjustmentTotal": -1,
    "projectBreakdown": {
      "proj_xyz789": { "projectName": "Peluncuran V3", "point": 30, "taskCount": 3 }
    }
  },

  "attendanceStats": {
    "totalPresent": 20,
    "onTimeCount": 17,
    "lateCount": 3,
    "totalLateMinutes": 35,
    "earlyArrivalCount": 8,
    "totalEarlyMinutes": 180,
    "forgotCheckoutCount": 1,
    "completedCheckoutCount": 19,
    "totalWorkMinutes": 9600,
    "approvedLeaveCount": 1,
    "approvedLeaveDays": 2
  },

  "overtimeStats": {
    "totalSessions": 4,
    "completedSessions": 3,
    "forgotCheckoutSessions": 1,
    "totalActualMinutes": 540,
    "totalRecognizedMinutes": 480
  },

  "updatedAt": "Timestamp"
}
```

#### B. Ringkasan per Project per Karyawan: `companies/{companyId}/project_performance/{projectId}_{safeEmail}`

Khusus untuk tampilan **Task Performance berdasarkan Project**:

```json
{
  "companyId": "comp_abc123",
  "projectId": "proj_xyz789",
  "projectName": "Peluncuran Aplikasi Mobile Q4",
  "employeeEmail": "budi@company.com",
  "employeeName": "Budi Santoso",
  "totalPoint": 30,
  "completedTaskCount": 3,
  "onTimeTaskCount": 2,
  "lateTaskCount": 1,
  "lastApprovedAt": "Timestamp",
  "updatedAt": "Timestamp"
}
```

### 8.3 Titik Pemicu Update `performanceService.js` (Event Hooks)

| Sumber Event | Lokasi Trigger di Backend | Blok Ringkasan yang Diperbarui |
|---|---|---|
| **Task Approved** | `POST /api/tugas/:taskId/approve` (dalam transaksi) | `taskPerformance` di `performance_monthly` (pakai `periodMonth` dari `approvedAt`) + `project_performance` + tulis `point_ledger`. |
| **Attendance Check-in** | `POST /api/absensi` ([`absensi.js:290`](file:///d:/Project/HORA-APIs/functions/routes/absensi.js#L290)) | `attendanceStats`: `totalPresent += 1`, `onTimeCount`/`lateCount`, `totalLateMinutes`, `earlyArrivalCount`, `totalEarlyMinutes`. |
| **Attendance Check-out / Transition** | `PUT /api/absensi/pulang` & `POST /api/absensi/transition-overtime` | `attendanceStats`: `completedCheckoutCount += 1`, `totalWorkMinutes += durasi`. |
| **Attendance Auto-Close** | `scheduledAttendanceAutoCheckout` Fase A ([`scheduler.js:244`](file:///d:/Project/HORA-APIs/functions/scheduler/scheduler.js#L244)) | `attendanceStats`: `forgotCheckoutCount += 1`, `totalWorkMinutes += durasi`. |
| **Overtime Check-out / Auto-Close** | `PUT /api/absensi/overtime/checkout` & `scheduler.js` Fase B | `overtimeStats`: `totalSessions += 1`, `completedSessions`/`forgotCheckoutSessions += 1`, `totalActualMinutes`, `totalRecognizedMinutes`. |
| **Leave Approved** | `PUT /api/izin/:leaveId` ([`izin.js:261`](file:///d:/Project/HORA-APIs/functions/routes/izin.js#L261)) | `attendanceStats`: `approvedLeaveCount += 1`, `approvedLeaveDays += jumlahHari`. *(Handle transisi status jika diubah dari approved ke rejected).* |

### 8.4 Penegasan Scope Attendance & Overtime Statistics

- **Tanpa `alpha` di V3:** Mengacu hasil audit, jadwal shift (`shifts`/`schedules`) di-CRUD langsung oleh FE dan belum ada kalender hari libur nasional. Menghitung `alpha` secara paksa berisiko menghasilkan tuduhan mangkir palsu. `attendanceStats` V3 hanya menghitung fakta yang tercatat di `absensi` & `leaves`.
- **Tanpa Point dari Absensi/Lembur:** `attendanceStats` dan `overtimeStats` 100% terpisah dari `taskPerformance.totalPoint`.
- **Karyawan Resign/Terminated:** Karena dokumen `performance_monthly`, `project_performance`, dan `point_ledger` berada di subkoleksi company dan dikunci dengan `employeeEmail`, seluruh histori performa tetap dapat dibaca Admin meski karyawan sudah nonaktif.
- **Task Legacy Dikecualikan:** Task lama tanpa `schemaVersion: 3` tidak pernah memicu `point_ledger` maupun `performance_monthly`.

---

## 9. Phase 5 — API & FE Integration Contract

Mengikuti prinsip **Minimalkan GET API**, tabel di bawah memisahkan secara tegas **Backend Mutation APIs** (wajib lewat Express/Cloud Functions) dan **Direct Firestore Reads** (dibaca langsung oleh FE).

### 9.1 Kontrak Backend Mutation APIs

#### A. Modul Project & PIC (`/api/projects`)

| Method & Path | Aktor | Input Utama | Response Utama | Validasi & Kemungkinan Error |
|---|---|---|---|---|
| `POST /api/projects` | **Admin** | `name`, `description`, `startDate`, `endDate`, `maxPoint`, `maxBudget`, `picEmails[]` | `201` `{ id, project }` | `picEmails` min 1 karyawan aktif; `maxPoint >= 0`, `maxBudget >= 0`. Error: `400`, `403`, `404` (PIC invalid). |
| `PATCH /api/projects/:projectId` | **Admin** | `name?`, `description?`, `startDate?`, `endDate?`, `maxPoint?`, `maxBudget?` | `200` `{ project }` | Transaksional: `maxPoint >= allocatedPoint + awardedPoint`, `maxBudget >= allocatedBudget`. Error: `400 CEILING_BELOW_USED`, `403`, `404`, `409` (archived/cancelled). |
| `PUT /api/projects/:projectId/pics` | **Admin** | `picEmails[]` | `200` `{ picEmails, pics }` | Min 1 PIC aktif di perusahaan sama (Admin/Staff). Error: `400`, `403`, `404`. |
| `POST /api/projects/:projectId/status` | **Admin** | `status` (`"active" \| "completed" \| "archived" \| "cancelled"`), `reason?` | `200` `{ status }` | Cegah cancel/complete jika masih ada Task aktif belum selesai/dibatalkan. Error: `400`, `403`, `409 ACTIVE_TASKS_EXIST`. |

#### B. Modul Task V3 (`/api/tugas`)

| Method & Path | Aktor | Input Utama | Response Utama | Validasi & Kemungkinan Error |
|---|---|---|---|---|
| `POST /api/tugas/v3` | **PIC Project** | `projectId`, `title`, `description`, `priority`, `assignedTo[]`, `pointPerAssignee`, `budget`, `startDate?`, `deadline` | `201` `{ taskId, task, projectBalance }` | Cek `assertProjectPic`; Project `"active"`; Hard Block plafon Point (`pointPerAssignee * N`) & Budget; semua assignee karyawan aktif. Error: `400 POINT_CEILING_EXCEEDED / BUDGET_CEILING_EXCEEDED`, `403 NOT_PROJECT_PIC`, `404`. |
| `PATCH /api/tugas/v3/:taskId` | **PIC Project** | `title?`, `description?`, `priority?`, `assignedTo?`, `pointPerAssignee?`, `budget?` | `200` `{ task, projectBalance }` | Hanya selama status belum `approved`/`cancelled`. Transaksional hitung selisih alokasi Point & Budget (Hard Block). Error: `400`, `403 NOT_PROJECT_PIC`, `409 TASK_LOCKED`. |
| `POST /api/tugas/v3/:taskId/submit` | **Assignee (1 wakil)** | `notes`, `fileIds[]` | `201` `{ submissionId, status: "submitted", isLateAtSubmission }` | Pengirim ada di `assignedTo`; status harus `in_progress` atau `revision_requested`; validasi `fileIds` di `companies/{id}/files`. Error: `400`, `403 NOT_ASSIGNEE`, `409 INVALID_STATUS`. |
| `POST /api/tugas/v3/:taskId/request-revision` | **PIC Project** | `revisionNotes` *(wajib)* | `200` `{ status: "revision_requested", revisionCount }` | Cek `assertProjectPic`; status harus `submitted`; `revisionNotes` tidak boleh kosong. Error: `400 NOTES_REQUIRED`, `403 NOT_PROJECT_PIC`, `409`. |
| `POST /api/tugas/v3/:taskId/extend-deadline` | **PIC Project** | `newDeadline`, `reason` *(wajib)* | `200` `{ initialDeadline, currentDeadline, deadlineExtensionCount }` | Cek `assertProjectPic` *(Admin non-PIC ditolak)*; status belum `approved`/`cancelled`; `newDeadline > currentDeadline`; catat event `DEADLINE_EXTENDED`. Error: `400`, `403 NOT_PROJECT_PIC`, `409`. |
| `POST /api/tugas/v3/:taskId/approve` | **PIC Project** | `adjustments: [{ email, adjustmentPoint, reason? }]`, `approvalNotes?` | `200` `{ status: "approved", finalAssignments, projectBalance }` | Cek `assertProjectPic`; status harus `submitted`; `finalPoint >= 0`; jika `adjustmentPoint !== 0` wajib `reason`; **Hard Block** cek total final terhadap `maxPoint`; atomik update Project `awardedPoint` + Task + `point_ledger` + `performance_monthly` + `project_performance`. Error: `400 POINT_CEILING_EXCEEDED / REASON_REQUIRED`, `403`, `409`. |
| `POST /api/tugas/v3/:taskId/cancel` | **PIC Project** | `reason` *(wajib)* | `200` `{ status: "cancelled", releasedPoint, releasedBudget }` | Cek `assertProjectPic`; status belum `approved`/`cancelled`; atomik kembalikan `allocatedPoint` & `allocatedBudget` ke Project. Error: `400`, `403`, `409`. |

> **Catatan Performance Overview & Detail:** Karena mengadopsi **Pre-Aggregated Summary di Firestore (0 GET API)**, tidak dibutuhkan endpoint `GET /api/performance/*` maupun `GET /api/projects` / `GET /api/tugas/v3/list`. *(Jika di kemudian hari dibutuhkan export Excel Performance, dapat ditambahkan endpoint export terproteksi di `routes/arsip.js`).*

### 9.2 Kontrak Direct Firestore Read untuk Frontend

| Kebutuhan Layar FE | Path Koleksi Firestore | Filter & Order yang Digunakan FE | Hak Akses Security Rules |
|---|---|---|---|
| **Daftar Project Perusahaan** | `companies/{id}/projects` | `where("status", "==", "active")` + `orderBy("createdAt", "desc")` | Anggota perusahaan (`isCompanyMember`) |
| **Daftar Project yang Dikelola PIC** | `companies/{id}/projects` | `where("picEmails", "array-contains", myEmail)` + `orderBy("updatedAt", "desc")` | Anggota perusahaan |
| **Daftar Task per Project** | `companies/{id}/tasks` | `where("projectId", "==", projectId)` + `orderBy("updatedAt", "desc")` | Anggota perusahaan |
| **Daftar Task Saya (Assignee)** | `companies/{id}/tasks` | `where("assignedTo", "array-contains", myEmail)` + `orderBy("currentDeadline", "asc")` | Anggota perusahaan |
| **Riwayat Submission & Revisi Task** | `companies/{id}/tasks/{taskId}/submissions` | `orderBy("submittedAt", "desc")` | Anggota perusahaan |
| **Histori Event & Perpanjangan Deadline** | `companies/{id}/tasks/{taskId}/events` | `orderBy("createdAt", "desc")` | Anggota perusahaan |
| **Performance Bulanan (Task + Absensi + Lembur)** | `companies/{id}/performance_monthly/{YYYY-MM}_{safeEmail}` | Direct `.doc(...).get()` / `.snapshots()` *(1 read!)* | Admin (semua) atau karyawan pemilik (`employeeEmail == myEmail`) |
| **Rekap Bulanan Semua Karyawan (Admin)** | `companies/{id}/performance_monthly` | `where("periodMonth", "==", "2026-12")` + `orderBy("taskPerformance.totalPoint", "desc")` | Admin perusahaan |
| **Task Performance per Project** | `companies/{id}/project_performance` | `where("projectId", "==", projectId)` + `orderBy("totalPoint", "desc")` | Admin atau PIC Project atau milik sendiri |
| **Ledger Riwayat Point & Adjustment** | `companies/{id}/point_ledger` | `where("employeeEmail", "==", email)` + `where("periodMonth", "==", "2026-12")` + `orderBy("approvedAt", "desc")` | Admin atau PIC Project atau karyawan pemilik |
| **Detail Sesi Absensi / Lembur** | `companies/{id}/absensi` & `companies/{id}/overtimes` | Filter `idKaryawan` / `status` / tanggal | Admin (semua) atau karyawan pemilik |

### 9.3 Ringkasan Dampak & Checklist Aksi untuk Tim Frontend (FE Handoff Notes)

Bagian ini disiapkan khusus agar tim FE langsung memahami perubahan yang perlu dikerjakan:
1. **Perubahan Keamanan Phase 0 (Wajib Dicek FE):**
   - Pastikan seluruh panggilan `PUT /api/absensi/pulang`, `POST /api/absensi/transition-overtime`, `PUT /api/absensi/overtime/checkout`, dan `POST /api/absensi` (check-in, dikoordinasikan jadwal rilisnya) selalu mengirimkan `Authorization: Bearer <valid_jwt_atau_firebase_id_token>`.
   - Halaman Staff untuk `GET /izin/list`, `GET /reimburse/list`, `GET /tugas/list` kini hanya mengembalikan data milik user yang login (tidak lagi data seluruh company).
   - Halaman detail profil karyawan lain tidak lagi menerima field `gaji` jika user bukan Admin.
   - Link export Excel (`/arsip/export/*`) dari email tetap bekerja (akan membawa `?token=...` otomatis dari backend).
2. **Adopsi Direct Firestore Read (Mengurangi Beban API):**
   - FE membaca Project, Task V3, Submissions, Events, Point Ledger, dan `performance_monthly` / `project_performance` langsung via Firestore SDK (tanpa memanggil API `GET`).
   - Pastikan FE menangani error `PERMISSION_DENIED` secara graceful dan **tidak pernah** mencoba menulis langsung ke koleksi `projects`, `tasks`, `point_ledger`, `performance_*`, `absensi`, `overtimes` (karena `allow write: if false`).
3. **Kontrol Visibilitas UI untuk Budget & Role PIC:**
   - FE menyembunyikan tampilan `maxBudget`, `allocatedBudget`, dan `task.budget` dari UI jika user bukan Admin dan bukan PIC Project (`!project.picEmails.includes(myEmail) && role !== 'admin'`).
   - Tombol aksi Task (*Buat Task, Edit, Revisi, Perpanjang Deadline, Approve, Batalkan*) hanya ditampilkan jika `project.picEmails.includes(myEmail)` — **jangan** menampilkannya hanya berdasarkan `role === 'admin'`.
4. **Kompatibilitas Task Legacy:**
   - Saat membaca `companies/{id}/tasks`, cek `doc.schemaVersion === 3`. Jika tidak ada (`legacy`), render dengan kartu/tampilan lama (`description`, status `Proses`/`Tunda`/`Selesai`, tanpa badge Point/Project).

---

## 10. Data Migration & Backward Compatibility

1. **Apakah Perlu Migration Script?**
   - **Task Legacy:** **TIDAK perlu migrasi destruktif** terhadap dokumen lama di `companies/{id}/tasks`. Task lama dibiarkan utuh apa adanya tanpa `projectId` dan tanpa Point retrospektif.
   - **Performance Backfill (Opsional & Terbatas):** Script opsional `functions/scripts/backfillPerformanceStats.js` hanya diperlukan **jika** Admin ingin melihat statistik *Attendance* & *Overtime* untuk bulan berjalan sebelum fitur V3 live. Script ini **TIDAK BOLEH** mengisi `taskPerformance` dari task legacy.
2. **Cara Membedakan Task V3 vs Legacy:**
   - Task V3 selalu memiliki `schemaVersion: 3` dan `projectId: "<string>"`.
   - Query Task per Project otomatis hanya menyentuh Task V3 (`where("projectId", "==", projectId)`).
3. **Apakah Task Lama Boleh Diedit/Diselesaikan?**
   - Endpoint legacy (`POST /api/tugas/update-status`, `POST /api/tugas/add-attachment`) tetap dipertahankan sementara (*deprecated mode*) khusus untuk menyelesaikan sisa Task lama (`!doc.schemaVersion`), dan menolak jika dipanggil pada Task V3 (`HTTP 400 USE_V3_ENDPOINT`).
   - Endpoint `POST /api/tugas/create` legacy diberi flag deprecation dan dapat dimatikan setelah FE V3 resmi menggantikan UI pembuatan task lama.
4. **Menjamin Aplikasi Versi Lama Tidak Crash:**
   - Field-field baru pada `absensi` dan `overtimes` bersifat *additive* (tidak mengubah tipe field lama seperti `durasi`, `waktuCheckIn`, `telat`).
   - Pembacaan `GET /api/tugas/list` untuk klien lama memfilter `!doc.schemaVersion` atau memetakan field kompatibel (`description`, `assignedTo`, `assignedToName`, `status`) agar model JSON parser versi mobile lama tidak crash selama masa transisi update aplikasi.

---

## 11. Testing Strategy

### 11.1 Test Cases — Phase 0 (Security & Foundation)
- **SEC-01:** Request ke `PUT /pulang`, `POST /transition-overtime`, `PUT /overtime/checkout` dengan header `"Bearer token_palsu"` $\rightarrow$ ditolak `403`.
- **SEC-02:** User Company A memanggil `GET /absensi/HomeA?IDPerusahaan=comp_B` atau `GET /absensi/indie` milik user lain $\rightarrow$ ditolak `403`.
- **SEC-03:** Staff memanggil `GET /company/employees/admin@company.com` $\rightarrow$ field `gaji` tidak dikembalikan / ditolak `403`.
- **SEC-04:** User mengakses `GET /arsip/export/kehadiran` tanpa signed token (setelah rollout) $\rightarrow$ ditolak `401`.
- **SEC-05:** Client SDK mencoba menulis langsung ke `projects`, `tasks`, `point_ledger`, `performance_monthly` via Firestore Rules emulator $\rightarrow$ ditolak `PERMISSION_DENIED`.
- **BUG-01:** Karyawan dengan 15 absensi di bulan ini $\rightarrow$ `getEmployeeDetail` mengembalikan `attendanceThisMonthCount === 15` (bukan mentok di 5).
- **BUG-02:** Check-in pukul `00:30 WIB` (17:30 UTC hari sebelumnya) tidak bentrok dengan absensi kemarin.

### 11.2 Test Cases — Phase 1 (Project & PIC)
- **PRJ-01:** Staff mencoba `POST /api/projects` $\rightarrow$ ditolak `403`.
- **PRJ-02:** Admin membuat Project dengan 2 PIC (1 Staff, 1 Admin) $\rightarrow$ sukses `201`, `picEmails` tersimpan.
- **PRJ-03:** Admin non-PIC mencoba `POST /api/tugas/v3` di Project tersebut $\rightarrow$ ditolak `403 NOT_PROJECT_PIC`.
- **PRJ-04:** Staff PIC Project A mencoba membuat Task di Project B (bukan PIC-nya) $\rightarrow$ ditolak `403 NOT_PROJECT_PIC`.
- **PRJ-05:** Admin mencoba menurunkan `maxPoint` lebih kecil dari `allocatedPoint + awardedPoint` $\rightarrow$ ditolak `400 CEILING_BELOW_USED`.

### 11.3 Test Cases — Phase 2 & 3 (Task, Multi-Assignee, Point & Plafon)
- **TSK-01 (Single & Multi-Assignee Point Penuh):** Task bobot `10` untuk Budi & Siti $\rightarrow$ `totalAllocatedPoint = 20`, masing-masing `initialPoint = 10`, `project.allocatedPoint += 20`.
- **TSK-02 (Hard Block Create):** Alokasi Task melebihi sisa `maxPoint` atau `maxBudget` $\rightarrow$ ditolak `400` dan saldo Project tidak berubah.
- **TSK-03 (1-Person Collective Submit & Approval Delay):** Budi submit pukul 16:30 sebelum deadline 17:00; PIC baru approve 2 hari kemudian $\rightarrow$ `isLateSubmission === false` (Tepat Waktu!).
- **TSK-04 (Revision & Deadline Extension):** PIC minta revisi tanpa `revisionNotes` $\rightarrow$ `400`; dengan `revisionNotes` $\rightarrow$ `status: "revision_requested"`, `revisionCount: 1`. Admin non-PIC coba perpanjang deadline $\rightarrow$ `403 NOT_PROJECT_PIC`. PIC perpanjang deadline + alasan $\rightarrow$ `currentDeadline` terupdate, `initialDeadline` tetap utuh, event `DEADLINE_EXTENDED` tercatat.
- **TSK-05 (Individual Point Adjustment):** Approve Task A dengan Budi `+2` (`12`) dan Siti `-1` (`9`) $\rightarrow$ `allocatedPoint` turun `20`, `awardedPoint` naik `21`, 2 dokumen `point_ledger` tercipta dengan alasan masing-masing.
- **TSK-06 (Hard Block Approval):** Sisa plafon `0`, PIC coba adjustment `+2` saat approval $\rightarrow$ ditolak `400 POINT_CEILING_EXCEEDED`, transaksi rollback utuh.
- **TSK-07 (Cancellation & Assignee Removal):** Cancel Task sebelum ACC $\rightarrow$ `allocatedPoint` dan `allocatedBudget` kembali ke Project; tidak ada entri `point_ledger`. Coba cancel/reopen Task yang sudah `approved` $\rightarrow$ ditolak `409`.

### 11.4 Test Cases — Phase 4 (Performance Management)
- **PRF-01:** Task baru berstatus `in_progress` atau `submitted` $\rightarrow$ `taskPerformance.totalPoint` di `performance_monthly` **tetap 0** hingga di-approve.
- **PRF-02:** Task disetujui tanggal 1 Desember pukul `01:00 WIB` (30 Nov `18:00 UTC`) $\rightarrow$ `periodMonth` tercatat `"2026-12"` (mengikuti WIB, bukan November UTC!).
- **PRF-03:** Check-in, checkout, lupa checkout (`ForgotCheckout`), dan overtime 240 menit (diakui 180) memperbarui `attendanceStats` & `overtimeStats`, sementara `taskPerformance.totalPoint` **tidak bertambah maupun berkurang**.
- **PRF-04:** Karyawan di-deactivate (`resigned`) $\rightarrow$ Admin tetap dapat membaca `performance_monthly`, `project_performance`, dan `point_ledger` historis milik karyawan tersebut.
- **PRF-05:** Task legacy tanpa `schemaVersion: 3` tidak terhitung dalam `taskPerformance`.

---

## 12. Dependencies, Implementation Order & Daftar File Terdampak

### 12.1 Urutan Implementasi Berdasarkan Dependency

```mermaid
flowchart LR
    P0["Phase 0\nSecurity, Rules, Indexes,\nTimezone & Auth Helper"] --> P1["Phase 1\nProject & PIC Management"]
    P1 --> P2["Phase 2\nTask V3 & Subcollections\n(Submissions, Events)"]
    P2 --> P3["Phase 3\nPoint Plafon Guards\n& Point Ledger"]
    P0 --> P4["Phase 4\nPerformance Pre-Aggregator\n(Task + Absensi + OT + Leave)"]
    P3 --> P4
    P4 --> P5["Phase 5\nFE Integration Handoff,\nRules Verification & E2E Tests"]
```

### 12.2 Daftar File Source yang Berpotensi Dibuat / Diubah (Belum Dikerjakan)

| Status | Path File | Ringkasan Peran Perubahan |
|---|---|---|
| `[NEW]` | `firestore.rules` | Security Rules tenant isolation + `allow write: if false` untuk seluruh koleksi operasional & Performance. |
| `[NEW]` | `firestore.indexes.json` | Definisi composite & `COLLECTION_GROUP` indexes (`absensi`, `overtimes`, `projects`, `tasks`, `point_ledger`, `performance_monthly`, `project_performance`). |
| `[MODIFY]` | [`firebase.json`](file:///d:/Project/HORA-APIs/firebase.json) | Daftarkan referensi `firestore.rules` dan `firestore.indexes.json`. |
| `[NEW]` | `functions/helper/authHelper.js` | Helper terpusat `resolveCompanyContext`, `requireAdmin`, `assertProjectPic`. |
| `[NEW]` | `functions/helper/projectService.js` | Logika bisnis CRUD Project, validasi PIC, dan manajemen transaksi plafon Point/Budget. |
| `[NEW]` | `functions/helper/taskV3Service.js` | Logika bisnis Task V3, submission, revisi, deadline extension, approval transaksional, dan `point_ledger`. |
| `[NEW]` | `functions/helper/performanceService.js` | Pre-aggregator `performance_monthly` & `project_performance` (Task, Attendance, Overtime, Leave). |
| `[NEW]` | `functions/helper/notificationService.js` | Helper terpusat pengiriman in-app notification (`users/{email}/notifications`) + FCM multicast. |
| `[NEW]` | `functions/routes/project.js` | Router `/api/projects` (Phase 1). |
| `[MODIFY]` | [`functions/index.js`](file:///d:/Project/HORA-APIs/functions/index.js) | Mount `app.use("/api/projects", projectRoutes)`. |
| `[MODIFY]` | [`functions/routes/tugas.js`](file:///d:/Project/HORA-APIs/functions/routes/tugas.js) | Hardening endpoint legacy + tambah endpoint `/v3/*` (Phase 0 & Phase 2/3). |
| `[MODIFY]` | [`functions/routes/absensi.js`](file:///d:/Project/HORA-APIs/functions/routes/absensi.js) | Pasang `verifyToken` & tenant isolation, fix timezone double check-in, hook `performanceService` (Phase 0 & Phase 4). |
| `[MODIFY]` | [`functions/scheduler/scheduler.js`](file:///d:/Project/HORA-APIs/functions/scheduler/scheduler.js) | Samakan `actualDurationMinutes` auto-close, tambah `logCompanyActivity`, hook `performanceService` (Phase 0 & Phase 4). |
| `[MODIFY]` | [`functions/helper/shiftScheduleService.js`](file:///d:/Project/HORA-APIs/functions/helper/shiftScheduleService.js) | Fix edge-case overnight pada `calculateLateness`/`calculateEarlyArrival` (Phase 0). |
| `[MODIFY]` | [`functions/routes/izin.js`](file:///d:/Project/HORA-APIs/functions/routes/izin.js) | Fix filter role di `GET /list` + hook `performanceService` saat leave approved (Phase 0 & Phase 4). |
| `[MODIFY]` | [`functions/routes/reimburse.js`](file:///d:/Project/HORA-APIs/functions/routes/reimburse.js) | Fix filter role di `GET /list` (Phase 0). |
| `[MODIFY]` | [`functions/routes/company.js`](file:///d:/Project/HORA-APIs/functions/routes/company.js) | Proteksi field `gaji` pada employee detail + lengkapi daftar subkoleksi di `delete-company` (Phase 0). |
| `[MODIFY]` | [`functions/helper/employeeService.js`](file:///d:/Project/HORA-APIs/functions/helper/employeeService.js) | Fix bug `attendanceThisMonthCount` `limit(5)` (Phase 0). |
| `[MODIFY]` | [`functions/routes/arsip.js`](file:///d:/Project/HORA-APIs/functions/routes/arsip.js) | Pasang `verifyToken` di `/Kinerja` & `/stat*`, signed token di `/export/*` (Phase 0 — dikoordinasikan dgn FE). |
| `[NEW]` | `functions/__tests__/v3_project_task_performance.test.js` | Automated Jest + Supertest suite untuk seluruh test case Bagian 11. |

---

## 13. Risks & Technical Decisions

| Risiko / Trade-Off | Analisis & Dampak | Mitigasi yang Dirancang |
|---|---|---|
| **Visibilitas Budget pada Direct Firestore Read** | Karena `maxBudget` & `budget` tetap disimpan di dokumen `projects` & `tasks` (sesuai keputusan efisiensi API & read), secara teknis user yang menginspeksi raw Firestore network payload dapat melihat angka budget karena Firestore Rules bersifat *document-level*. | Trade-off ini disepakati demi kesederhanaan FE & efisiensi biaya. Isolasi lintas-company & `allow write: if false` tetap dikunci mutlak. Jika di masa depan ada klien enterprise yang menuntut proteksi tingkat database, field budget dapat dipindahkan ke subdokumen `financials/summary` tanpa mengubah model Point. |
| **Contention Transaksi pada Dokumen Project** | Jika beberapa PIC membuat/menyetujui Task di Project yang sama pada milidetik bersamaan, transaksi Firestore bisa mengalami contention. | Firestore SDK otomatis melakukan retry transaksi hingga 5 kali; payload transaksi dijaga sekecil mungkin (hanya read Project + Task yang dibutuhkan). |
| **Batas Transaksi & Inkonsistensi `performance_monthly`** | Jika mutasi absensi/overtime berhasil namun update `performance_monthly` gagal, angka ringkasan bisa meleset. | Gunakan `FieldValue.increment` di dalam transaksi atau batch yang sama; sediakan utility recompute per bulan/per employee sebagai *safety net* operasional jika sewaktu-waktu dibutuhkan rekonsiliasi. |
| **Kegagalan Deploy Index Firestore** | Query Direct Read FE dan `collectionGroup` scheduler akan gagal jika index belum aktif di Firebase Console. | Seluruh index wajib dideklarasikan di `firestore.indexes.json` dan di-deploy **sebelum** Cloud Functions V3 dan FE V3 naik ke produksi. |
| **Key Email pada Map Firestore (`assignments`)** | Email mengandung titik (`.`) yang dianggap nested path oleh Firestore update dot-notation (`assignments.budi@mail.com` akan pecah di `.com`). | Gunakan helper key sanitization konsisten (seperti pola `safeEmail` di [`middleware/token.js:112`](file:///d:/Project/HORA-APIs/functions/middleware/token.js#L112), misal ganti `.` menjadi `_dot_` dan `@` menjadi `_at_`), sementara email asli tetap disimpan utuh di field `email` dan array `assignedTo[]`. |
| **Ketidaksinkronan Rollout FE untuk `POST /api/absensi`** | Mengaktifkan `verifyToken` pada `POST /api/absensi` sebelum seluruh pengguna update aplikasi mobile akan memblokir check-in pengguna versi lama. | Terapkan *Coordinated Hardening*: FE merilis pengiriman Bearer token terlebih dahulu, baru BE mengaktifkan penolakan ketat setelah adopsi versi baru tercapai. |

---

## 14. Needs Business Decision (Sisa Keputusan Minor untuk Konfirmasi Lintas Tim)

Sebagian besar keputusan strategis sudah final melalui sesi diskusi teknis. Hanya tersisa 3 butir minor yang perlu disepakati bersama tim UI/UX & Product sebelum implementasi kode dimulai:

1. **Perilaku Pembatalan Project yang Masih Memiliki Task Aktif:**
   - *Rekomendasi:* Tolak pembatalan Project (`HTTP 409 ACTIVE_TASKS_EXIST`) selama masih ada Task berstatus `in_progress`, `submitted`, atau `revision_requested`, sehingga PIC harus menyelesaikan atau membatalkan Task-nya secara sadar terlebih dahulu.
   - *Alternatif:* Cascade-cancel seluruh Task aktif secara otomatis saat Admin membatalkan Project.
2. **Visibilitas Point Rekan Kerja pada Layar UI (Keputusan UI/UX & FE):**
   - Karena data `assignments` berada di dokumen Task yang dibaca langsung oleh FE, secara data Point bukan rahasia finansial. Tim UI/UX & FE perlu menyepakati apakah pada detail Task multi-assignee seorang pekerja dapat melihat Point awal & penyesuaian rekan satu task-nya, atau UI hanya menampilkan Point milik user yang sedang login (sementara PIC & Admin melihat semuanya).
3. **Batas Waktu Validitas Signed Token Link Download Email (`/api/arsip/export/*`):**
   - *Rekomendasi:* Token bertanda tangan pada link download laporan di email berlaku **24 jam** (cukup nyaman bagi Admin membuka email, tetapi membatasi risiko tautan bocor permanen).
   - *Alternatif:* Berlaku 7 hari.

---

## Checklist Pemeriksaan Konsistensi Akhir

- [x] Seluruh aturan bisnis selaras dengan hasil audit kode aktual [`audit-vorce-v3-project-task-performance-current-state.md`](file:///d:/Project/HORA-APIs/docs/audit-vorce-v3-project-task-performance-current-state.md).
- [x] Urutan Phase 0 → Phase 5 memiliki dependensi yang jelas dan terukur.
- [x] Anggaran operasional (`maxBudget`/`budget`) dan `Point` terpisah tegas dan tidak terkait payroll.
- [x] Point diberikan penuh per individu pada multi-assignee dan disesuaikan per individu saat approval (dengan submission kolektif 1 orang).
- [x] Attendance & Overtime tetap murni statistik pendukung tanpa penambahan/pengurangan Point dan tanpa skor gabungan.
- [x] Otorisasi PIC mengakomodasi Staff sebagai PIC dan membatasi Admin non-PIC dari seluruh operasi Task (termasuk perpanjangan deadline).
- [x] Task legacy tanpa `projectId` tetap kompatibel dan tidak diberi Point fiktif.
- [x] Prinsip Direct Firestore Read (0 GET API baru) terpenuhi lengkap dengan panduan dampak perubahan keamanan untuk tim FE.
- [x] Tidak ada perubahan pada source code.

