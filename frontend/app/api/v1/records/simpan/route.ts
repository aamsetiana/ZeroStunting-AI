import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  clampNumeric,
  deriveStatusGizi,
  ensureSchema,
  formatBalitaRow,
  formatPenimbanganRow,
  getPool,
  handleApiError,
  isValidUuid,
  NO_STORE_HEADERS,
  type DbBalitaRow,
  type DbPenimbanganRow,
} from "@/lib/db";
import { calculateFullAntropometri } from "@/lib/who-data";

const dateStringSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Format tanggal harus YYYY-MM-DD")
  .refine((val) => {
    const [y, m, d] = val.split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    return (
      dt.getUTCFullYear() === y &&
      dt.getUTCMonth() === m - 1 &&
      dt.getUTCDate() === d
    );
  }, "Tanggal tidak valid");

const simpanSchema = z.object({
  balita_id: z.string().optional().nullable(),
  balita: z.object({
    posyandu_id: z.string().optional().nullable(),
    nama: z
      .string({ message: "Nama balita wajib diisi" })
      .trim()
      .min(1, "Nama balita wajib diisi")
      .max(200, "Nama balita maksimal 200 karakter"),
    tanggal_lahir: dateStringSchema,
    jenis_kelamin: z.enum(["L", "P"], {
      message: "Jenis kelamin harus 'L' atau 'P'",
    }),
    nama_ibu: z.string().trim().max(200).optional().nullable(),
    alamat: z.string().trim().optional().nullable(),
  }),
  penimbangan: z.object({
    balita_id: z.string().optional().nullable(),
    kader_id: z.string().optional().nullable(),
    tanggal_timbang: dateStringSchema.optional().nullable(),
    umur_bulan: z
      .number({ message: "Umur balita wajib diisi angka" })
      .int("Umur balita harus bilangan bulat (bulan)")
      .min(0, "Umur minimal 0 bulan")
      .max(60, "Umur maksimal 60 bulan"),
    berat_kg: z
      .number({ message: "Berat badan wajib diisi angka" })
      .min(1.5, "Berat badan minimal 1.5 kg")
      .max(35.0, "Berat badan maksimal 35.0 kg"),
    tinggi_cm: z
      .number({ message: "Tinggi badan wajib diisi angka" })
      .min(40.0, "Tinggi badan minimal 40.0 cm")
      .max(130.0, "Tinggi badan maksimal 130.0 cm"),
    lingkar_kepala_cm: z
      .number()
      .min(25.0, "Lingkar kepala minimal 25.0 cm")
      .max(65.0, "Lingkar kepala maksimal 65.0 cm")
      .optional()
      .nullable(),
    lingkar_lengan_cm: z
      .number()
      .min(7.0, "Lingkar lengan minimal 7.0 cm")
      .max(30.0, "Lingkar lengan maksimal 30.0 cm")
      .optional()
      .nullable(),
    input_mode: z.string().optional().nullable(),
    foto_url: z.string().optional().nullable(),
  }),
});

export async function POST(request: NextRequest) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { detail: "Format JSON request tidak valid." },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const parsed = simpanSchema.safeParse(body);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    return NextResponse.json(
      { detail: firstIssue?.message ?? "Data formulir tidak valid." },
      { status: 422, headers: NO_STORE_HEADERS }
    );
  }

  const payload = parsed.data;

  try {
    await ensureSchema();
    const pool = getPool();
    const client = await pool.connect();

    try {
      await client.query("BEGIN");

      // 1. Pastikan posyandu tersedia & valid di database
      let posyanduId: string | null = null;
      if (isValidUuid(payload.balita.posyandu_id)) {
        const posCheck = await client.query<{ id: string }>(
          "SELECT id FROM posyandu WHERE id = $1 LIMIT 1",
          [payload.balita.posyandu_id.trim()]
        );
        if (posCheck.rows[0]) {
          posyanduId = posCheck.rows[0].id;
        }
      }
      if (!posyanduId) {
        const defaultPos = await client.query<{ id: string }>(
          "SELECT id FROM posyandu ORDER BY created_at ASC LIMIT 1"
        );
        if (!defaultPos.rows[0]) {
          throw new Error(
            "Belum ada data Posyandu di database. Tambahkan Posyandu terlebih dahulu."
          );
        }
        posyanduId = defaultPos.rows[0].id;
      }

      // 2. Ambil kader default jika tidak dispesifikasikan
      let kaderId: string | null = null;
      if (isValidUuid(payload.penimbangan.kader_id)) {
        const kaderCheck = await client.query<{ id: string }>(
          "SELECT id FROM kader WHERE id = $1 LIMIT 1",
          [payload.penimbangan.kader_id.trim()]
        );
        if (kaderCheck.rows[0]) {
          kaderId = kaderCheck.rows[0].id;
        }
      }
      if (!kaderId) {
        const defaultKader = await client.query<{ id: string }>(
          "SELECT id FROM kader WHERE posyandu_id = $1 LIMIT 1",
          [posyanduId]
        );
        kaderId = defaultKader.rows[0]?.id ?? null;
      }

      // 3. Cari Balita jika sudah terdaftar sebelumnya atau buat record baru
      const targetBalitaId = payload.balita_id || payload.penimbangan.balita_id;
      let existingBalita: DbBalitaRow | null = null;

      if (isValidUuid(targetBalitaId)) {
        const foundById = await client.query<DbBalitaRow>(
          `SELECT id, posyandu_id, nama, TO_CHAR(tanggal_lahir, 'YYYY-MM-DD') AS tanggal_lahir,
                  jenis_kelamin, nama_ibu, alamat, created_at
           FROM balita
           WHERE id = $1
           LIMIT 1`,
          [targetBalitaId.trim()]
        );
        if (foundById.rows[0]) {
          existingBalita = foundById.rows[0];
        }
      }

      const cleanNama = payload.balita.nama.trim();
      if (!existingBalita) {
        const foundByName = await client.query<DbBalitaRow>(
          `SELECT id, posyandu_id, nama, TO_CHAR(tanggal_lahir, 'YYYY-MM-DD') AS tanggal_lahir,
                  jenis_kelamin, nama_ibu, alamat, created_at
           FROM balita
           WHERE LOWER(TRIM(nama)) = LOWER($1) AND posyandu_id = $2
           LIMIT 1`,
          [cleanNama, posyanduId]
        );
        if (foundByName.rows[0]) {
          existingBalita = foundByName.rows[0];
        }
      }

      const cleanNamaIbu = payload.balita.nama_ibu?.trim() || null;
      const cleanAlamat = payload.balita.alamat?.trim() || null;

      let balitaRow: DbBalitaRow;
      if (existingBalita) {
        const updated = await client.query<DbBalitaRow>(
          `UPDATE balita
           SET posyandu_id = $1,
               alamat = COALESCE($2, alamat),
               nama_ibu = COALESCE($3, nama_ibu),
               tanggal_lahir = COALESCE($4::date, tanggal_lahir)
           WHERE id = $5
           RETURNING id, posyandu_id, nama, TO_CHAR(tanggal_lahir, 'YYYY-MM-DD') AS tanggal_lahir,
                     jenis_kelamin, nama_ibu, alamat, created_at`,
          [
            posyanduId,
            cleanAlamat,
            cleanNamaIbu,
            payload.balita.tanggal_lahir,
            existingBalita.id,
          ]
        );
        balitaRow = updated.rows[0];
      } else {
        const newBalitaId = crypto.randomUUID();
        const inserted = await client.query<DbBalitaRow>(
          `INSERT INTO balita (id, posyandu_id, nama, tanggal_lahir, jenis_kelamin, nama_ibu, alamat)
           VALUES ($1, $2, $3, $4::date, $5, $6, $7)
           RETURNING id, posyandu_id, nama, TO_CHAR(tanggal_lahir, 'YYYY-MM-DD') AS tanggal_lahir,
                     jenis_kelamin, nama_ibu, alamat, created_at`,
          [
            newBalitaId,
            posyanduId,
            cleanNama,
            payload.balita.tanggal_lahir,
            payload.balita.jenis_kelamin,
            cleanNamaIbu,
            cleanAlamat,
          ]
        );
        balitaRow = inserted.rows[0];
      }

      // 4. Hitung Z-score WHO
      const whoRes = calculateFullAntropometri({
        nama_anak: cleanNama,
        umur_bulan: payload.penimbangan.umur_bulan,
        berat_kg: payload.penimbangan.berat_kg,
        tinggi_cm: payload.penimbangan.tinggi_cm,
        jenis_kelamin: payload.balita.jenis_kelamin,
        lingkar_kepala_cm: payload.penimbangan.lingkar_kepala_cm ?? undefined,
        lingkar_lengan_cm: payload.penimbangan.lingkar_lengan_cm ?? undefined,
      });

      const statusGizi = deriveStatusGizi(whoRes);
      const rawMode = (payload.penimbangan.input_mode || "form").toLowerCase();
      const safeMode = rawMode.includes("ocr") ? "ocr" : "form";
      const tanggalTimbang =
        payload.penimbangan.tanggal_timbang ||
        new Date().toISOString().split("T")[0];

      // 5. Simpan record Penimbangan
      const newPenimbanganId = crypto.randomUUID();
      const insertedPen = await client.query<DbPenimbanganRow>(
        `INSERT INTO penimbangan (
           id, balita_id, kader_id, tanggal_timbang, umur_bulan,
           berat_kg, tinggi_cm, lingkar_kepala_cm, lingkar_lengan_cm,
           zscore_bbu, zscore_pbu, zscore_bbpb, zscore_lku,
           status_gizi, status_lingkar_kepala, status_lingkar_lengan,
           input_mode, foto_url
         )
         VALUES (
           $1, $2, $3, $4::date, $5,
           $6, $7, $8, $9,
           $10, $11, $12, $13,
           $14, $15, $16,
           $17, $18
         )
         RETURNING id, balita_id, kader_id,
                   TO_CHAR(tanggal_timbang, 'YYYY-MM-DD') AS tanggal_timbang,
                   umur_bulan, berat_kg, tinggi_cm, lingkar_kepala_cm, lingkar_lengan_cm,
                   zscore_bbu, zscore_pbu, zscore_bbpb, zscore_lku,
                   status_gizi, status_lingkar_kepala, status_lingkar_lengan,
                   input_mode, foto_url, rekomendasi_gizi, created_at`,
        [
          newPenimbanganId,
          balitaRow.id,
          kaderId,
          tanggalTimbang,
          payload.penimbangan.umur_bulan,
          payload.penimbangan.berat_kg,
          payload.penimbangan.tinggi_cm,
          payload.penimbangan.lingkar_kepala_cm ?? null,
          payload.penimbangan.lingkar_lengan_cm ?? null,
          clampNumeric(whoRes.bbu.zscore),
          clampNumeric(whoRes.pbu.zscore),
          clampNumeric(whoRes.bbpb.zscore),
          clampNumeric(whoRes.lku?.zscore),
          statusGizi,
          whoRes.lku?.status ?? null,
          whoRes.lila?.status ?? null,
          safeMode,
          payload.penimbangan.foto_url ?? null,
        ]
      );

      await client.query("COMMIT");

      return NextResponse.json(
        {
          message: "Data balita dan penimbangan berhasil disimpan ke database.",
          balita: formatBalitaRow(balitaRow),
          penimbangan: formatPenimbanganRow(insertedPen.rows[0]),
        },
        { status: 201, headers: NO_STORE_HEADERS }
      );
    } catch (txErr) {
      await client.query("ROLLBACK").catch(() => {});
      throw txErr;
    } finally {
      client.release();
    }
  } catch (err) {
    return handleApiError(err, "Gagal menyimpan data balita dan penimbangan");
  }
}
