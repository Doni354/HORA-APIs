# 07. Frontend Implementation Guide (Flutter & Web Admin)

> **Panduan Developer Klien:** Petunjuk implementasi antarmuka, penanganan state (state management), integrasi Firestore Realtime Stream, dan pemanggilan REST API untuk Flutter Mobile App & Web Admin Dashboard.

---

## 1. Peta Status Antarmuka (UI State Machine)

Klien mobile mengendalikan antarmuka berdasarkan status real-time dari dokumen Firestore (`companies/{id}/absensi` dan `companies/{id}/overtimes`), **bukan semata-mata mengandalkan timer lokal**:

```text
┌─────────────────┐
│  NOT CHECKED IN │ ──(Check-In Face ID)──▶ ┌──────────────────────┐
└─────────────────┘                         │ SHIFT ACTIVE/ONGOING │
                                            └──────────┬───────────┘
                                                       │
                                     (Jam >= scheduledShiftEnd)
                                                       │
                                                       ▼
                                            ┌──────────────────────┐
                                            │   SHIFT END DIALOG   │
                                            │ 1. Selesaikan Shift  │
                                            │ 2. Mulai Lembur      │
                                            └─────┬──────────┬─────┘
                     ┌────────────────────────────┘          └──────────────────────────┐
      [Pilih: Selesaikan Shift]                                                   [Pilih: Mulai Lembur]
                     │                                                                          │
                     ▼                                                                          ▼
          ┌─────────────────────┐                                                    ┌─────────────────────┐
          │   FACE ID PULANG    │                                                    │  FACE ID TRANSISI   │
          └──────────┬──────────┘                                                    └──────────┬──────────┘
                     │                                                                          │
                     ▼                                                                          ▼
          ┌─────────────────────┐                                                    ┌─────────────────────┐
          │   SHIFT COMPLETED   │                                                    │   OVERTIME ACTIVE   │
          └─────────────────────┘                                                    │  (Status: InProgress)│
                                                                                     └──────────┬──────────┘
                                                                                                │
                                                                                 (Waktu berjalan > 180 min)
                                                                                                │
                                                                                                ▼
                                                                                     ┌─────────────────────┐
                                                                                     │ OVERTIME MAX CAPPED │
                                                                                     │ (Diakui tetap 180m) │
                                                                                     └──────────┬──────────┘
                                                                                                │
                                               ┌────────────────────────────────────────────────┴──────────────┐
                                [Manual Face ID Check-out]                                     [Lupa Check-out >= 360 min]
                                               │                                                               │
                                               ▼                                                               ▼
                                    ┌─────────────────────┐                                         ┌─────────────────────┐
                                    │ OVERTIME COMPLETED  │                                         │   FORGOT CHECKOUT   │
                                    └─────────────────────┘                                         │   (Auto Closed)     │
                                                                                                    └─────────────────────┘
```

---

## 2. Alur Pengalaman Pengguna (User Experience Flow)

### 2.1 Kondisi 1: Shift Sedang Berjalan (Shift Active)
- **Tampilan:**
  - Card status menampilkan nama shift (contoh: "Shift Pagi"), waktu check-in, dan indikator kedatangan awal / tepat waktu.
  - Tombol utama: "Check Out Shift" (berwarna netral/oranye).
- **Interaksi:** Jika pekerja menekan tombol sebelum jam shift selesai, muncul dialog konfirmasi: *"Shift Anda dijadwalkan selesai pukul 17:00. Apakah Anda yakin ingin pulang lebih awal?"*

### 2.2 Kondisi 2: Jam Shift Telah Berakhir (Shift End Prompt)
- **Pemicu:** Waktu lokal perangkat pekerja telah melewati `scheduledShiftEnd`.
- **Tampilan:** Card status berubah warna menjadi hijau lembut/aksen netral dengan label *"Jam Shift Telah Berakhir"*.
- **Aksi:** Menekan tombol "Check Out" memunculkan Bottom Sheet / Dialog dengan 2 pilihan jelas:
  1. **Tombol "Selesaikan Shift" (Opsi 1):**
     - Deskripsi: *"Akhiri hari kerja dan simpan absensi reguler."*
     - Aksi: Buka kamera Face ID $\rightarrow$ upload $\rightarrow$ panggil `PUT /api/absensi/pulang`.
  2. **Tombol "Mulai Lembur" (Opsi 2):**
     - Deskripsi: *"Lanjutkan pekerjaan di luar jam shift resmi. Satu kali foto wajah untuk menyelesaikan shift sekaligus memulai lembur."*
     - Aksi: Buka kamera Face ID $\rightarrow$ upload $\rightarrow$ panggil `POST /api/absensi/transition-overtime`.

### 2.3 Kondisi 3: Sesi Lembur Sedang Berjalan (Overtime InProgress)
- **Tampilan Dashboard Karyawan:**
  - Banner dinamis berwarna biru tua / amber: **"Sesi Lembur Berjalan"**.
  - Waktu mulai lembur (contoh: *"Dimulai: 17:05 WIB"*).
  - Timer berjalan (*elapsed time counter*): Menampilkan durasi jam dan menit yang telah dilalui.
  - Tombol tunggal: **"Selesaikan Lembur"** (merah/oranye tegas).
- **Indikator Capping (Setelah 3 Jam):**
  - Ketika durasi berjalan melebihi 180 menit (3 jam), timer tetap menghitung waktu aktual, namun muncul badge informasi:
    > ℹ️ *Batas maksimal durasi lembur yang diakui (3 Jam) telah tercapai. Durasi lembur yang diakui: 180 Menit.*
  - Karyawan tidak dihentikan paksa. Tombol "Selesaikan Lembur" tetap aktif.

### 2.4 Kondisi 4: Penanganan Otomatis `ForgotCheckout`
- **Pemicu:** Dokumen absensi reguler atau overtime menerima perubahan status menjadi `ForgotCheckout` dari Firestore stream.
- **Tampilan Klien:**
  - Banner peringatan kuning/merah:
    > ⚠️ *Sesi absensi Anda ditutup otomatis oleh sistem karena melebihi batas 6 jam tanpa check-out.*
  - Tampilan dashboard kembali bersih ke state normal siap untuk shift berikutnya.

---

## 3. Integrasi Direct Firestore (Kode Flutter Dart)

### 3.1 Mendengarkan Status Absensi & Lembur Aktif (Karyawan)

Gunakan `rxdart` atau `StreamBuilder` untuk menggabungkan status absensi dan lembur secara reaktif:

```dart
class AttendanceStreamService {
  final FirebaseFirestore _firestore = FirebaseFirestore.instance;

  // Stream Absensi Aktif Hari Ini
  Stream<DocumentSnapshot?> streamActiveAttendance(String companyId, String userEmail) {
    return _firestore
        .collection('companies')
        .doc(companyId)
        .collection('absensi')
        .where('idKaryawan', isEqualTo: userEmail)
        .where('status', isEqualTo: 'checked-in')
        .limit(1)
        .snapshots()
        .map((snap) => snap.docs.isNotEmpty ? snap.docs.first : null);
  }

  // Stream Sesi Lembur Aktif
  Stream<DocumentSnapshot?> streamActiveOvertime(String companyId, String userEmail) {
    return _firestore
        .collection('companies')
        .doc(companyId)
        .collection('overtimes')
        .where('idKaryawan', isEqualTo: userEmail)
        .where('status', isEqualTo: 'InProgress')
        .limit(1)
        .snapshots()
        .map((snap) => snap.docs.isNotEmpty ? snap.docs.first : null);
  }
}
```

### 3.2 Stream Realtime Monitoring Lembur (Khusus Web / Mobile Admin)

```dart
// Stream untuk Card Live Monitoring Admin: "Siapa yang sedang lembur?"
Stream<List<OvertimeModel>> streamLiveCompanyOvertimes(String companyId) {
  return FirebaseFirestore.instance
      .collection('companies')
      .doc(companyId)
      .collection('overtimes')
      .where('status', isEqualTo: 'InProgress')
      .orderBy('startAt', descending: true)
      .snapshots()
      .map((snap) => snap.docs.map((doc) => OvertimeModel.fromFirestore(doc)).toList());
}
```

---

## 4. Integrasi Pemanggilan API (REST Client Flutter)

### 4.1 Eksekusi Transisi "Mulai Lembur" (Opsi 2)

```dart
Future<void> submitTransitionOvertime({
  required String attendanceId,
  required String companyId,
  required double latitude,
  required double longitude,
  required String address,
  required String photoFileId,
}) async {
  final String? token = await FirebaseAuth.instance.currentUser?.getIdToken();
  final url = Uri.parse('https://asia-southeast2-vorce-app.cloudfunctions.net/api/absensi/transition-overtime');

  final response = await http.post(
    url,
    headers: {
      'Authorization': 'Bearer $token',
      'Content-Type': 'application/json',
    },
    body: jsonEncode({
      'attendanceId': attendanceId,
      'IDPerusahaan': companyId,
      'Latitude': latitude,
      'Longtitude': longitude,
      'Alamat': address,
      'idBerkasFoto': photoFileId,
      'zone': 'Asia/Jakarta',
    }),
  );

  if (response.statusCode == 201) {
    // Transisi sukses! Sesi lembur aktif akan ter-update otomatis via Firestore Stream
  } else {
    final error = jsonDecode(response.body);
    throw Exception(error['message'] ?? 'Gagal memulai lembur');
  }
}
```

### 4.2 Eksekusi Check-out Lembur

```dart
Future<void> submitCheckoutOvertime({
  required String overtimeId,
  required String companyId,
  required double latitude,
  required double longitude,
  required String address,
  required String photoFileId,
}) async {
  final String? token = await FirebaseAuth.instance.currentUser?.getIdToken();
  final url = Uri.parse('https://asia-southeast2-vorce-app.cloudfunctions.net/api/absensi/overtime/checkout');

  final response = await http.put(
    url,
    headers: {
      'Authorization': 'Bearer $token',
      'Content-Type': 'application/json',
    },
    body: jsonEncode({
      'overtimeId': overtimeId,
      'IDPerusahaan': companyId,
      'LatitudePulang': latitude,
      'LongtitudePulang': longitude,
      'AlamatPulang': address,
      'idBerkasFoto': photoFileId,
      'zone': 'Asia/Jakarta',
    }),
  );

  if (response.statusCode == 200) {
    // Lembur selesai! Dashboard akan otomatis mereset tampilan via Stream
  } else {
    final error = jsonDecode(response.body);
    throw Exception(error['message'] ?? 'Gagal menyelesaikan lembur');
  }
}
```

---

## 5. Pertimbangan UX & Pencegahan Double Submission

1. **Debounce & Loading Overlay:**
   Saat tombol "Mulai Lembur" atau "Selesaikan Lembur" ditekan, aplikasi **wajib menampilkan full-screen modal loading spinner** dengan status *"Sedang memproses verifikasi dan transisi..."* untuk mencegah pengguna melakukan tap ganda (*double click*).
2. **Offline Detection:**
   Jika perangkat tidak memiliki koneksi internet, jangan biarkan pekerja mengambil Face ID transisi. Tampilkan dialog: *"Koneksi internet diperlukan untuk memverifikasi transisi lembur."*
3. **Komponen Visual UI Baru yang Diperlukan:**
   - `ShiftCompletionModal`: Dialog pilihan "Selesaikan Shift" vs "Mulai Lembur".
   - `OvertimeActiveCard`: Card timer lembur di beranda Flutter.
   - `OvertimeStatusBadge`: Badge status (`InProgress`, `Completed`, `ForgotCheckout`).
   - `OvertimeHistoryTable`: Tabel rekap lembur di Admin Panel (Web).

