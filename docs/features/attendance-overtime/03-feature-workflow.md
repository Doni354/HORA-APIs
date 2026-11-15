# 03. Feature Workflow — Attendance & Overtime Lifecycle

> **Tujuan Dokumen:** Memvisualisasikan seluruh alur kerja (workflow), diagram sekuens (sequence diagram), dan mesin transisi status (state machine) untuk pekerja dan administrator dalam fitur Attendance & Overtime Vorce.

---

## 1. Alur Perjalanan Pengguna (User Journey)

### 1.1 Perjalanan Pekerja (Employee / Staff)

```mermaid
flowchart TD
    Start([Pekerja Datang ke Lokasi]) --> CheckIn[Lakukan Face ID Check-in]
    CheckIn --> CalcArrival{Hitung Waktu Datang}
    CalcArrival -->|Sebelum Shift| EarlyRec[Catat Menit Kedatangan Awal\nBukan Lembur]
    CalcArrival -->|Tepat Waktu / Toleransi| NormalRec[Catat Hadir Normal]
    CalcArrival -->|Lewat Toleransi| LateRec[Catat Menit Keterlambatan]
    
    EarlyRec --> WorkShift[Pekerja Menjalankan Shift]
    NormalRec --> WorkShift
    LateRec --> WorkShift
    
    WorkShift --> ShiftEnd{Shift Selesai?}
    ShiftEnd -->|Shift Belum Selesai| WorkShift
    ShiftEnd -->|Shift Berakhir| PromptChoice[UI Menampilkan 2 Pilihan:\n1. Selesaikan Shift\n2. Mulai Lembur]
    
    PromptChoice -->|Pilih: Selesaikan Shift| FaceIDOut[Verifikasi Face ID Pulang]
    FaceIDOut --> RegularClose[Absensi Reguler Selesai\nStatus: completed\nSelesai]
    
    PromptChoice -->|Pilih: Mulai Lembur| FaceIDTrans[Verifikasi Face ID Transisi\n1x Pengambilan Foto]
    FaceIDTrans --> AtomicTrans[Backend Atomic Transaction:\n1. Check-out Absensi Reguler\n2. Buka Sesi Overtime Baru]
    
    AtomicTrans --> OTActive[Sesi Lembur Berjalan\nStatus: InProgress]
    
    OTActive --> OTCheckOutAction{Aksi Pekerja}
    OTCheckOutAction -->|Lakukan Face ID Check-out Lembur| OTManualOut[Manual Check-out Lembur\nHitung Durasi Aktual & Diakui\nStatus: Completed]
    
    OTCheckOutAction -->|Lupa Check-out >= 6 Jam| OTAutoOut[Cloud Scheduler Otomatis Menutup\nStatus: ForgotCheckout\nDurasi Diakui: Max 180 Menit]
    
    WorkShift -->|Pekerja Lupa Check-out Reguler\n>= 6 Jam Pasca Shift| RegularAutoOut[Cloud Scheduler Menutup Absensi\nStatus: ForgotCheckout\nMetode: Automatic]
```

---

## 2. Diagram Sekuens (Sequence Diagrams)

### 2.1 Alur 1: Check-in Absensi Reguler dengan Deteksi Kedatangan Awal / Keterlambatan

```mermaid
sequenceDiagram
    autonumber
    actor Employee as Pekerja (Flutter)
    participant Storage as Cloudflare R2
    participant Route as routes/absensi.js
    participant Service as shiftScheduleService.js
    participant DB as Firestore (companies/{id}/absensi)

    Employee->>Employee: Verifikasi Wajah (On-Device Face ID)
    Employee->>Storage: Upload Swafoto Check-in (via /berkas)
    Storage-->>Employee: Kembalikan idBerkasFoto & URL
    
    Employee->>Route: POST /api/absensi { IDKaryawan, Lat, Lng, idBerkasFoto, zone }
    Route->>Service: resolveUserShift(companyId, userId, now, zone)
    Service-->>Route: Return { schedule, shift }
    
    Route->>DB: Query Cek Double Check-in Hari Ini
    alt Sudah Check-in
        Route-->>Employee: HTTP 400 "Sudah check-in hari ini"
    end
    
    Route->>Service: calculateEarlyArrival(shift, now, zone)
    Service-->>Route: Return { isEarly, earlyMinutes }
    
    Route->>Service: calculateLateness(shift, now, zone)
    Service-->>Route: Return { isLate, lateMinutes }
    
    Route->>DB: Insert doc companies/{id}/absensi/{docId}
    Note over Route, DB: Simpan scheduledShiftStart, scheduledShiftEnd,<br/>earlyArrivalMinutes, telat, status: "checked-in"
    
    Route-->>Employee: HTTP 200 OK + { id, shift, isEarly, earlyMinutes, isLate, lateMinutes }
```

---

### 2.2 Alur 2: Check-out Akhir Shift — Pilihan 1: "Selesaikan Shift"

```mermaid
sequenceDiagram
    autonumber
    actor Employee as Pekerja (Flutter)
    participant Storage as Cloudflare R2
    participant Route as routes/absensi.js (/pulang)
    participant DB as Firestore (companies/{id}/absensi)

    Employee->>Employee: Pilih "Selesaikan Shift" di UI
    Employee->>Employee: Verifikasi Wajah (Face ID)
    Employee->>Storage: Upload Swafoto Pulang
    Storage-->>Employee: Kembalikan idBerkasFoto
    
    Employee->>Route: PUT /api/absensi/pulang?id={attendanceId} { IDPerusahaan, Lat, Lng, idBerkasFoto }
    Route->>DB: Get doc companies/{id}/absensi/{attendanceId}
    
    alt Dokumen Tidak Ada / Bukan checked-in
        Route-->>Employee: HTTP 400/404 Error Status
    end
    
    Route->>Route: Hitung durasi kerja reguler (now - waktuCheckIn)
    Route->>DB: Update absensi doc
    Note over Route, DB: waktuCheckOut = now, status = "completed",<br/>checkoutMethod = "Manual", durasi = durationHours
    
    Route-->>Employee: HTTP 200 OK "Absensi selesai"
```

---

### 2.3 Alur 3: Check-out Akhir Shift — Pilihan 2: "Mulai Lembur" (Atomic Transition)

> [!IMPORTANT]
> Transisi ini merupakan titik kritis konsistensi data. Hanya diperlukan **satu kali proses Face ID** dari pekerja untuk mengeksekusi dua tindakan database secara bersamaan.

```mermaid
sequenceDiagram
    autonumber
    actor Employee as Pekerja (Flutter)
    participant Storage as Cloudflare R2
    participant Route as routes/absensi.js (/transition-overtime)
    participant DB as Firestore (runTransaction)

    Employee->>Employee: Pilih "Mulai Lembur" di UI
    Employee->>Employee: Verifikasi Wajah (Face ID Transisi 1x)
    Employee->>Storage: Upload Swafoto Transisi
    Storage-->>Employee: Kembalikan idBerkasFoto
    
    Employee->>Route: POST /api/absensi/transition-overtime { attendanceId, IDPerusahaan, Lat, Lng, idBerkasFoto, zone }
    
    Route->>DB: Jalankan db.runTransaction(...)
    Note over Route, DB: 1. Baca absensi doc { attendanceId }<br/>2. Validasi status == 'checked-in' & hasOvertime != true<br/>3. Verifikasi file foto URL
    
    Route->>DB: Update Dokumen Absensi Reguler:
    Note over Route, DB: waktuCheckOut = serverTimestamp,<br/>status = "completed",<br/>hasOvertime = true, overtimeId = newOTId,<br/>overtimeStatus = "InProgress", checkoutMethod = "TransitionToOvertime"
    
    Route->>DB: Insert Dokumen Baru companies/{id}/overtimes/{newOTId}:
    Note over Route, DB: attendanceId = attendanceId,<br/>idKaryawan, namaKaryawan, shiftName,<br/>startAt = serverTimestamp, endAt = null,<br/>status = "InProgress", startMethod = "face_id",<br/>actualDurationMinutes = 0, recognizedDurationMinutes = 0
    
    DB-->>Route: Transaksi Berhasil Di-commit
    Route-->>Employee: HTTP 201 Created + { attendanceId, overtimeId, startAt, status: "InProgress" }
    Employee->>Employee: Tampilkan Layanan Aktif Lembur di UI Dashboard
```

---

### 2.4 Alur 4: Manual Check-out Selesai Lembur

```mermaid
sequenceDiagram
    autonumber
    actor Employee as Pekerja (Flutter)
    participant Storage as Cloudflare R2
    participant Route as routes/absensi.js (/overtime/checkout)
    participant DB as Firestore (runTransaction)

    Employee->>Employee: Klik "Selesaikan Lembur" di UI
    Employee->>Employee: Verifikasi Wajah (Face ID Check-out Lembur)
    Employee->>Storage: Upload Swafoto Selesai Lembur
    Storage-->>Employee: Kembalikan idBerkasFoto
    
    Employee->>Route: PUT /api/absensi/overtime/checkout { overtimeId, IDPerusahaan, Lat, Lng, idBerkasFoto }
    
    Route->>DB: Jalankan db.runTransaction(...)
    Route->>DB: Baca overtime doc { overtimeId }
    Note over Route, DB: Validasi status == 'InProgress'
    
    Route->>Route: Hitung Durasi:
    Note over Route, Route: actualDurationMinutes = round((now - startAt) / 60000)<br/>recognizedDurationMinutes = min(actualDurationMinutes, 180)
    
    Route->>DB: Update Overtime Doc:
    Note over Route, DB: endAt = serverTimestamp, endMethod = "face_id",<br/>status = "Completed",<br/>actualDurationMinutes, recognizedDurationMinutes
    
    Route->>DB: Update Parent Absensi Doc:
    Note over Route, DB: overtimeStatus = "Completed",<br/>overtimeRecognizedMinutes = recognizedDurationMinutes
    
    DB-->>Route: Commit Transaksi
    Route-->>Employee: HTTP 200 OK + { overtimeId, actualDurationMinutes, recognizedDurationMinutes, status: "Completed" }
```

---

### 2.5 Alur 5: Automatic Check-out Absensi Reguler (Scheduler)

```mermaid
sequenceDiagram
    autonumber
    participant Cron as Cloud Scheduler (Gen2 onSchedule)
    participant Function as autoCloseAttendanceJob
    participant DB as Firestore (companies/{id}/absensi)

    Cron->>Function: Trigger otomatis (Interval per 15 menit)
    Function->>DB: Query absensi where status == 'checked-in'
    
    loop Setiap dokumen absensi terbuka
        Function->>Function: Periksa: Apakah now >= scheduledShiftEnd + 6 jam?
        alt Belum lewat 6 jam
            Function->>Function: Abaikan (Shift masih aktif / dalam batas toleransi)
        else Sudah lewat 6 jam (Lupa Check-out)
            Function->>DB: Jalankan Transaksi Penutupan Otomatis:
            Note over Function, DB: Re-verify status == 'checked-in'<br/>waktuCheckOut = scheduledShiftEnd + 6 jam (atau now)<br/>systemClosedAt = now<br/>status = "ForgotCheckout"<br/>checkoutMethod = "Automatic"
        end
    end
    Function-->>Cron: Job Selesai (Log summary jumlah doc yang ditutup)
```

---

### 2.6 Alur 6: Automatic Check-out Sesi Overtime (Scheduler)

```mermaid
sequenceDiagram
    autonumber
    participant Cron as Cloud Scheduler (Gen2 onSchedule)
    participant Function as autoCloseOvertimeJob
    participant DB as Firestore (companies/{id}/overtimes)

    Cron->>Function: Trigger otomatis (Interval per 15 menit)
    Function->>DB: Query overtimes where status == 'InProgress'
    
    loop Setiap sesi overtime terbuka
        Function->>Function: Periksa: Apakah now >= startAt + 6 jam (360 menit)?
        alt Belum lewat 360 menit
            Function->>Function: Abaikan (Karyawan masih berhak lembur & check-out)
        else Sudah lewat 360 menit (Lupa Check-out Lembur)
            Function->>DB: Jalankan Transaksi Penutupan Otomatis:
            Note over Function, DB: Re-verify status == 'InProgress'<br/>endAt = startAt + 360 menit (atau now)<br/>systemClosedAt = now<br/>status = "ForgotCheckout"<br/>endMethod = "Automatic"<br/>actualDurationMinutes = 360<br/>recognizedDurationMinutes = 180 (Capped)
            Function->>DB: Update Parent Absensi doc: overtimeStatus = "ForgotCheckout"
        end
    end
    Function-->>Cron: Job Selesai
```

---

## 3. Diagram Mesin Status (State Transition Diagrams)

### 3.1 Status Absensi Reguler (`absensi.status`)

```mermaid
stateDiagram-v2
    [*] --> checked_in: POST /api/absensi (Check-in Face ID)
    
    checked_in --> completed: PUT /api/absensi/pulang (Selesaikan Shift)\n[checkoutMethod: Manual]
    checked_in --> completed: POST /api/absensi/transition-overtime (Mulai Lembur)\n[checkoutMethod: TransitionToOvertime]
    checked_in --> ForgotCheckout: Scheduler Auto-Close (6 jam pasca shift)\n[checkoutMethod: Automatic]
    
    completed --> [*]
    ForgotCheckout --> [*]
```

### 3.2 Status Sesi Overtime (`overtimes.status`)

```mermaid
stateDiagram-v2
    [*] --> InProgress: POST /api/absensi/transition-overtime (Atomic Start)
    
    InProgress --> InProgress: Waktu berjalan (0 s/d 180 menit)\n[Durasi diakui = durasi aktual]
    InProgress --> InProgress: Waktu berjalan (181 s/d 359 menit)\n[Durasi diakui terkunci 180 menit]
    
    InProgress --> Completed: PUT /api/absensi/overtime/checkout (Face ID Karyawan)\n[endMethod: face_id]
    InProgress --> ForgotCheckout: Scheduler Auto-Close (>= 360 menit pasca start)\n[endMethod: Automatic]
    
    Completed --> [*]
    ForgotCheckout --> [*]
```

---

## 4. Alur Monitoring Administrator (Admin Monitoring Flow)

Sesuai prinsip arsitektur Vorce, administrator **tidak memerlukan API GET khusus** untuk menampilkan daftar lembur. Aplikasi Admin (Web/Flutter) melakukan **pembacaan langsung ke Firestore** menggunakan Firestore Realtime Listener (`snapshots()`):

```mermaid
sequenceDiagram
    autonumber
    actor Admin as Administrator (Web / Flutter)
    participant FS as Cloud Firestore SDK (Direct Read)
    
    Note over Admin, FS: 1. Live Indicator (Siapa yang sedang lembur detik ini?)
    Admin->>FS: Stream companies/{companyId}/overtimes<br/>.where("status", "==", "InProgress")
    FS-->>Admin: Realtime snapshot daftar karyawan aktif lembur
    
    Note over Admin, FS: 2. Rekap Harian / Filter Periode
    Admin->>FS: Query companies/{companyId}/overtimes<br/>.where("startAt", ">=", startDate)<br/>.where("startAt", "<=", endDate)<br/>.orderBy("startAt", "desc")
    FS-->>Admin: Data list lembur lengkap dengan durasi aktual, diakui, & status
    
    Note over Admin, FS: 3. Riwayat Lembur Per Karyawan
    Admin->>FS: Query companies/{companyId}/overtimes<br/>.where("idKaryawan", "==", employeeEmail)<br/>.orderBy("startAt", "desc")
    FS-->>Admin: List riwayat lembur spesifik karyawan tersebut
```

