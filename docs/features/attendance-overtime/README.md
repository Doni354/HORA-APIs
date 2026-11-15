# Dokumentasi Teknis: Attendance & Overtime Enhancement — Vorce

> **Status:** Planning & Technical Design Specification  
> **Target Rilis:** Vorce Attendance & Overtime Enhancement  
> **Tanggal:** 15 November 2026  
> **Komponen Terkait:** Cloud Functions Gen2 (`functions/`), Firestore Schema, Cloud Scheduler, Flutter Client, Web Admin  
> **Lokasi Dokumen:** `docs/features/attendance-overtime/`

---

## 1. Executive Summary

Dokumentasi ini memuat rancangan arsitektur, spesifikasi teknis, skema basis data Firestore, kontrak API, panduan implementasi frontend (Flutter & Web Admin), aturan bisnis, kasus uji, dan rencana implementasi bertahap untuk peningkatan modul **Attendance & Overtime** pada aplikasi Vorce.

Pengembangan ini menjawab empat kebutuhan utama:
1. **Perbaikan Mekanisme Check-out Berdasarkan Shift:** Memberikan pilihan bagi pekerja yang telah menyelesaikan shift untuk "Selesaikan Shift" atau "Mulai Lembur".
2. **Atomic Transition Attendance-ke-Overtime:** Transisi dari absensi reguler ke sesi lembur dilakukan melalui **satu kali proses verifikasi Face ID** secara atomik (tanpa jeda, tanpa risiko inkonsistensi data).
3. **Manajemen Sesi Overtime Independen (Non-Payroll):** Pencatatan lembur sebagai sesi mandiri dengan aturan capping durasi diakui maksimal 180 menit (3 jam) tanpa sistem permohonan/approval atasan maupun kalkulasi nominal upah.
4. **Automatic Check-out Scheduler:** Penanganan pekerja yang lupa check-out (6 jam setelah shift berakhir untuk absensi reguler; 6 jam setelah lembur dimulai untuk overtime) dengan status `ForgotCheckout` yang dieksekusi oleh Firebase Cloud Functions Scheduler.
5. **Prinsip Direct Firestore vs Minimal Backend API:** Operasi pembacaan data (monitoring admin, riwayat lembur, live indicator) diprioritaskan membaca langsung dari Firestore dengan Security Rules yang ketat. Backend API hanya melayani operasi write atomik, validasi Face ID, dan background scheduler.

---

## 2. Struktur Navigasi Dokumen

Rangkaian spesifikasi ini dibagi ke dalam 10 dokumen modular:

| No | Dokumen | Fokus Utama |
|---|---|---|
| **01** | [01-requirements.md](file:///d:/Project/HORA-APIs/docs/features/attendance-overtime/01-requirements.md) | Business requirements, functional requirements, scope & non-goals. |
| **02** | [02-current-implementation-analysis.md](file:///d:/Project/HORA-APIs/docs/features/attendance-overtime/02-current-implementation-analysis.md) | Analisis codebase aktual, audit `absensi.js`, `shiftScheduleService.js`, Face ID flow, dan gap analysis. |
| **03** | [03-feature-workflow.md](file:///d:/Project/HORA-APIs/docs/features/attendance-overtime/03-feature-workflow.md) | Sequence diagrams & state transitions untuk seluruh lifecycle absensi & lembur. |
| **04** | [04-technical-design.md](file:///d:/Project/HORA-APIs/docs/features/attendance-overtime/04-technical-design.md) | Arsitektur teknis backend, atomic Firestore transaction, Cloud Scheduler Gen2, integrasi Face ID, idempotensi. |
| **05** | [05-firestore-schema.md](file:///d:/Project/HORA-APIs/docs/features/attendance-overtime/05-firestore-schema.md) | Evaluasi skema database, perbandingan Option A vs Option B, definisi field, indexes, dan Firestore Security Rules. |
| **06** | [06-api-contract.md](file:///d:/Project/HORA-APIs/docs/features/attendance-overtime/06-api-contract.md) | Spesifikasi lengkap endpoint HTTP (Request/Response/Error/Side-effects) dan query Firestore langsung. |
| **07** | [07-frontend-implementation.md](file:///d:/Project/HORA-APIs/docs/features/attendance-overtime/07-frontend-implementation.md) | Panduan komprehensif Flutter & Admin Web: UI/UX state machine, Firestore streams, debounce, handling edge-case. |
| **08** | [08-business-rules.md](file:///d:/Project/HORA-APIs/docs/features/attendance-overtime/08-business-rules.md) | Katalog lengkap seluruh aturan bisnis keterlambatan, kedatangan awal, durasi lembur, dan auto-close. |
| **09** | [09-test-cases.md](file:///d:/Project/HORA-APIs/docs/features/attendance-overtime/09-test-cases.md) | Matriks skenario uji normal, boundary, concurrency/race-condition, network disruption, dan security. |
| **10** | [10-implementation-plan.md](file:///d:/Project/HORA-APIs/docs/features/attendance-overtime/10-implementation-plan.md) | Rencana pentahapan kerja backend, frontend, mitigasi risiko, dependensi, dan kriteria penerimaan. |

---

## 3. Ringkasan Prinsip Arsitektur Utama

1. **Autoritatif Server Timestamp:**
   Seluruh penghitungan waktu (masuk, keluar, transisi lembur, dan auto-checkout) bersumber mutlak dari `admin.firestore.Timestamp.now()`. Waktu lokal pada perangkat klien hanya digunakan untuk rendering antarmuka visual.
2. **Jaminan Atomisitas Transisi (Zero Orphaned State):**
   Mulai lembur mengeksekusi penutupan absensi reguler dan pembuatan sesi overtime di dalam satu `db.runTransaction()`. Jika salah satu gagal (misal file foto korup atau koneksi terputus), seluruh operasi dibatalkan seketika.
3. **Efisiensi Beban Server (Direct Firestore Reads):**
   Tidak ada pembuatan endpoint `GET` REST baru hanya untuk membungkus pembacaan dokumen Firestore. Klien mobile dan web membaca langsung koleksi `absensi` dan `overtimes` melalui Firestore SDK dengan filtering company dan user ID.
4. **Idempotensi Penjadwal Otomatis (Scheduler):**
   Fungsi terjadwal Cloud Scheduler Gen2 memeriksa timestamp cutoff dan status aktif secara defensif menggunakan transaksi per dokumen untuk mencegah benturan (*race condition*) dengan tindakan manual karyawan.

