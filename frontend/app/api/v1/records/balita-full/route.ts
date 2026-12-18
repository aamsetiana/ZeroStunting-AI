import { NextRequest, NextResponse, connection } from "next/server";
import {
  ensureSchema,
  formatBalitaRow,
  getPool,
  handleApiError,
  isValidUuid,
  NO_STORE_HEADERS,
  type DbBalitaRow,
  type DbPenimbanganRow,
} from "@/lib/db";

export async function GET(request: NextRequest) {
  await connection();

  try {
    await ensureSchema();
    const pool = getPool();

    const searchParams = request.nextUrl.searchParams;
    const rawPosyanduId = searchParams.get("posyandu_id");
    const posyanduId = isValidUuid(rawPosyanduId) ? rawPosyanduId.trim() : null;

    const rawLimit = Number(searchParams.get("limit") ?? 200);
    const limit = Number.isFinite(rawLimit)
      ? Math.max(1, Math.min(500, Math.trunc(rawLimit)))
      : 200;

    const balitaRes = posyanduId
      ? await pool.query<DbBalitaRow>(
          `SELECT id, posyandu_id, nama, TO_CHAR(tanggal_lahir, 'YYYY-MM-DD') AS tanggal_lahir,
                  jenis_kelamin, nama_ibu, alamat, created_at
           FROM balita
           WHERE posyandu_id = $1
           ORDER BY created_at DESC
           LIMIT $2`,
          [posyanduId, limit]
        )
      : await pool.query<DbBalitaRow>(
          `SELECT id, posyandu_id, nama, TO_CHAR(tanggal_lahir, 'YYYY-MM-DD') AS tanggal_lahir,
                  jenis_kelamin, nama_ibu, alamat, created_at
           FROM balita
           ORDER BY created_at DESC
           LIMIT $1`,
          [limit]
        );

    const balitas = balitaRes.rows;
    if (balitas.length === 0) {
      return NextResponse.json([], { status: 200, headers: NO_STORE_HEADERS });
    }

    const balitaIds = balitas.map((b) => b.id);
    const penRes = await pool.query<DbPenimbanganRow>(
      `SELECT id, balita_id, kader_id,
              TO_CHAR(tanggal_timbang, 'YYYY-MM-DD') AS tanggal_timbang,
              umur_bulan, berat_kg, tinggi_cm, lingkar_kepala_cm, lingkar_lengan_cm,
              zscore_bbu, zscore_pbu, zscore_bbpb, zscore_lku,
              status_gizi, status_lingkar_kepala, status_lingkar_lengan,
              input_mode, foto_url, rekomendasi_gizi, created_at
       FROM penimbangan
       WHERE balita_id = ANY($1::uuid[])
       ORDER BY tanggal_timbang DESC, created_at DESC`,
      [balitaIds]
    );

    const penMap = new Map<string, DbPenimbanganRow[]>();
    for (const row of penRes.rows) {
      const list = penMap.get(row.balita_id);
      if (list) {
        list.push(row);
      } else {
        penMap.set(row.balita_id, [row]);
      }
    }

    const response = balitas.map((b) =>
      formatBalitaRow(b, penMap.get(b.id) ?? [])
    );
    return NextResponse.json(response, {
      status: 200,
      headers: NO_STORE_HEADERS,
    });
  } catch (err) {
    return handleApiError(err, "Gagal mengambil daftar balita");
  }
}
