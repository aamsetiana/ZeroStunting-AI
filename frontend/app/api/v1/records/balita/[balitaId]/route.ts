import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  clampNumeric,
  deriveStatusGizi,
  ensureSchema,
  formatBalitaRow,
  getPool,
  handleApiError,
  isValidUuid,
  NO_STORE_HEADERS,
  toNumber,
  type DbBalitaRow,
  type DbPenimbanganRow,
} from "@/lib/db";
import { calculateFullAntropometri } from "@/lib/who-data";

const updateBalitaSchema = z.object({
  nama: z.string().trim().min(1, "Nama balita tidak boleh kosong").max(200).optional(),
  tanggal_lahir: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Format tanggal harus YYYY-MM-DD")
    .optional(),
  jenis_kelamin: z.enum(["L", "P"]).optional(),
  nama_ibu: z.string().max(200).optional().nullable(),
  alamat: z.string().optional().nullable(),
  umur_bulan: z.number().int().min(0).max(60).optional().nullable(),
  berat_kg: z.number().min(1.5).max(35.0).optional().nullable(),
  tinggi_cm: z.number().min(40.0).max(130.0).optional().nullable(),
  lingkar_kepala_cm: z.number().min(25.0).max(65.0).optional().nullable(),
  lingkar_lengan_cm: z.number().min(7.0).max(30.0).optional().nullable(),
});

export async function PUT(
  request: NextRequest,
  context: { params: Promise<{ balitaId: string }> }
) {
  const { balitaId } = await context.params;
  if (!isValidUuid(balitaId)) {
    return NextResponse.json(
      { detail: "ID balita tidak valid." },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { detail: "Format JSON request tidak valid." },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const parsed = updateBalitaSchema.safeParse(body);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    return NextResponse.json(
      { detail: firstIssue?.message ?? "Data pembaruan balita tidak valid." },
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

      const existingRes = await client.query<DbBalitaRow>(
        `SELECT id, posyandu_id, nama, TO_CHAR(tanggal_lahir, 'YYYY-MM-DD') AS tanggal_lahir,
                jenis_kelamin, nama_ibu, alamat, created_at
         FROM balita
         WHERE id = $1
         LIMIT 1`,
        [balitaId]
      );

      const existing = existingRes.rows[0];
      if (!existing) {
        await client.query("ROLLBACK");
        return NextResponse.json(
          { detail: "Data balita tidak ditemukan." },
          { status: 404, headers: NO_STORE_HEADERS }
        );
      }

      const nextNama =
        payload.nama !== undefined && payload.nama.trim()
          ? payload.nama.trim()
          : existing.nama;
      const nextJk = payload.jenis_kelamin ?? existing.jenis_kelamin;
      const nextTanggalLahir = payload.tanggal_lahir ?? existing.tanggal_lahir;
      const nextNamaIbu =
        payload.nama_ibu !== undefined
          ? payload.nama_ibu?.trim() || null
          : existing.nama_ibu;
      const nextAlamat =
        payload.alamat !== undefined
          ? payload.alamat?.trim() || null
          : existing.alamat;

      const updatedBalitaRes = await client.query<DbBalitaRow>(
        `UPDATE balita
         SET nama = $1,
             jenis_kelamin = $2,
             tanggal_lahir = $3::date,
             nama_ibu = $4,
             alamat = $5
         WHERE id = $6
         RETURNING id, posyandu_id, nama, TO_CHAR(tanggal_lahir, 'YYYY-MM-DD') AS tanggal_lahir,
                   jenis_kelamin, nama_ibu, alamat, created_at`,
        [nextNama, nextJk, nextTanggalLahir, nextNamaIbu, nextAlamat, balitaId]
      );
      const updatedBalita = updatedBalitaRes.rows[0];

      const hasMeasurementUpdate =
        payload.berat_kg != null ||
        payload.tinggi_cm != null ||
        payload.umur_bulan != null ||
        payload.lingkar_kepala_cm != null ||
        payload.lingkar_lengan_cm != null;

      if (hasMeasurementUpdate) {
        const latestPenRes = await client.query<DbPenimbanganRow>(
          `SELECT id, balita_id, kader_id,
                  TO_CHAR(tanggal_timbang, 'YYYY-MM-DD') AS tanggal_timbang,
                  umur_bulan, berat_kg, tinggi_cm, lingkar_kepala_cm, lingkar_lengan_cm,
                  zscore_bbu, zscore_pbu, zscore_bbpb, zscore_lku,
                  status_gizi, status_lingkar_kepala, status_lingkar_lengan,
                  input_mode, foto_url, rekomendasi_gizi, created_at
           FROM penimbangan
           WHERE balita_id = $1
           ORDER BY tanggal_timbang DESC, created_at DESC
           LIMIT 1`,
          [balitaId]
        );

        const latestPen = latestPenRes.rows[0];
        if (latestPen) {
          const umur =
            payload.umur_bulan != null
              ? payload.umur_bulan
              : Number(latestPen.umur_bulan);
          const berat =
            payload.berat_kg != null
              ? payload.berat_kg
              : toNumber(latestPen.berat_kg) ?? 0;
          const tinggi =
            payload.tinggi_cm != null
              ? payload.tinggi_cm
              : toNumber(latestPen.tinggi_cm) ?? 0;
          const lk =
            payload.lingkar_kepala_cm != null
              ? payload.lingkar_kepala_cm
              : toNumber(latestPen.lingkar_kepala_cm);
          const lila =
            payload.lingkar_lengan_cm != null
              ? payload.lingkar_lengan_cm
              : toNumber(latestPen.lingkar_lengan_cm);

          const anthro = calculateFullAntropometri({
            nama_anak: nextNama,
            umur_bulan: umur,
            berat_kg: berat,
            tinggi_cm: tinggi,
            jenis_kelamin: nextJk,
            lingkar_kepala_cm: lk ?? undefined,
            lingkar_lengan_cm: lila ?? undefined,
          });

          const statusGizi = deriveStatusGizi(anthro);

          await client.query(
            `UPDATE penimbangan
             SET umur_bulan = $1,
                 berat_kg = $2,
                 tinggi_cm = $3,
                 lingkar_kepala_cm = $4,
                 lingkar_lengan_cm = $5,
                 zscore_bbu = $6,
                 zscore_pbu = $7,
                 zscore_bbpb = $8,
                 zscore_lku = $9,
                 status_gizi = $10,
                 status_lingkar_kepala = $11,
                 status_lingkar_lengan = $12
             WHERE id = $13`,
            [
              umur,
              berat,
              tinggi,
              lk,
              lila,
              clampNumeric(anthro.bbu.zscore),
              clampNumeric(anthro.pbu.zscore),
              clampNumeric(anthro.bbpb.zscore),
              clampNumeric(anthro.lku?.zscore),
              statusGizi,
              anthro.lku?.status ?? null,
              anthro.lila?.status ?? null,
              latestPen.id,
            ]
          );
        }
      }

      const allPensRes = await client.query<DbPenimbanganRow>(
        `SELECT id, balita_id, kader_id,
                TO_CHAR(tanggal_timbang, 'YYYY-MM-DD') AS tanggal_timbang,
                umur_bulan, berat_kg, tinggi_cm, lingkar_kepala_cm, lingkar_lengan_cm,
                zscore_bbu, zscore_pbu, zscore_bbpb, zscore_lku,
                status_gizi, status_lingkar_kepala, status_lingkar_lengan,
                input_mode, foto_url, rekomendasi_gizi, created_at
         FROM penimbangan
         WHERE balita_id = $1
         ORDER BY tanggal_timbang DESC, created_at DESC`,
        [balitaId]
      );

      await client.query("COMMIT");

      return NextResponse.json(
        formatBalitaRow(updatedBalita, allPensRes.rows),
        { status: 200, headers: NO_STORE_HEADERS }
      );
    } catch (txErr) {
      await client.query("ROLLBACK").catch(() => {});
      throw txErr;
    } finally {
      client.release();
    }
  } catch (err) {
    return handleApiError(err, "Gagal memperbarui data balita");
  }
}

export async function DELETE(
  _request: NextRequest,
  context: { params: Promise<{ balitaId: string }> }
) {
  const { balitaId } = await context.params;
  if (!isValidUuid(balitaId)) {
    return NextResponse.json(
      { detail: "ID balita tidak valid." },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  try {
    await ensureSchema();
    const pool = getPool();
    const deleted = await pool.query<{ nama: string }>(
      "DELETE FROM balita WHERE id = $1 RETURNING nama",
      [balitaId]
    );

    if (deleted.rowCount === 0 || !deleted.rows[0]) {
      return NextResponse.json(
        { detail: "Data balita tidak ditemukan." },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }

    return NextResponse.json(
      {
        message: `Data balita ${deleted.rows[0].nama} berhasil dihapus dari database.`,
      },
      { status: 200, headers: NO_STORE_HEADERS }
    );
  } catch (err) {
    return handleApiError(err, "Gagal menghapus data balita");
  }
}
