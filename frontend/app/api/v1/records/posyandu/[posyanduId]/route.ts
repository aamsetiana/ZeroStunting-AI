import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  ensureSchema,
  getPool,
  handleApiError,
  isValidUuid,
  NO_STORE_HEADERS,
} from "@/lib/db";

interface PosyanduDbRow {
  id: string;
  nama: string;
  desa: string | null;
  kecamatan: string | null;
  kabupaten: string | null;
  provinsi: string | null;
  created_at: string | Date | null;
}

const updatePosyanduSchema = z.object({
  nama: z
    .string()
    .trim()
    .min(1, "Nama Posyandu tidak boleh kosong")
    .max(200)
    .optional(),
  desa: z.string().max(200).optional().nullable(),
  kecamatan: z.string().max(200).optional().nullable(),
  kabupaten: z.string().max(200).optional().nullable(),
  provinsi: z.string().max(200).optional().nullable(),
});

export async function PUT(
  request: NextRequest,
  context: { params: Promise<{ posyanduId: string }> }
) {
  const { posyanduId } = await context.params;
  if (!isValidUuid(posyanduId)) {
    return NextResponse.json(
      { detail: "ID Posyandu tidak valid." },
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

  const parsed = updatePosyanduSchema.safeParse(body);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    return NextResponse.json(
      { detail: firstIssue?.message ?? "Data Posyandu tidak valid." },
      { status: 422, headers: NO_STORE_HEADERS }
    );
  }

  const payload = parsed.data;

  try {
    await ensureSchema();
    const pool = getPool();

    const existingRes = await pool.query<PosyanduDbRow>(
      `SELECT id, nama, desa, kecamatan, kabupaten, provinsi, created_at
       FROM posyandu WHERE id = $1 LIMIT 1`,
      [posyanduId]
    );
    const existing = existingRes.rows[0];
    if (!existing) {
      return NextResponse.json(
        { detail: "Posyandu tidak ditemukan." },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }

    const nextNama =
      payload.nama !== undefined ? payload.nama.trim() : existing.nama;
    const nextDesa =
      payload.desa !== undefined
        ? payload.desa?.trim() || null
        : existing.desa;
    const nextKecamatan =
      payload.kecamatan !== undefined
        ? payload.kecamatan?.trim() || null
        : existing.kecamatan;
    const nextKabupaten =
      payload.kabupaten !== undefined
        ? payload.kabupaten?.trim() || null
        : existing.kabupaten;
    const nextProvinsi =
      payload.provinsi !== undefined
        ? payload.provinsi?.trim() || null
        : existing.provinsi;

    const updatedRes = await pool.query<PosyanduDbRow>(
      `UPDATE posyandu
       SET nama = $1, desa = $2, kecamatan = $3, kabupaten = $4, provinsi = $5
       WHERE id = $6
       RETURNING id, nama, desa, kecamatan, kabupaten, provinsi, created_at`,
      [nextNama, nextDesa, nextKecamatan, nextKabupaten, nextProvinsi, posyanduId]
    );
    const updated = updatedRes.rows[0];

    const countRes = await pool.query<{ cnt: number }>(
      "SELECT COUNT(*)::int AS cnt FROM balita WHERE posyandu_id = $1",
      [posyanduId]
    );

    return NextResponse.json(
      {
        id: updated.id,
        nama: updated.nama,
        desa: updated.desa ?? null,
        kecamatan: updated.kecamatan ?? null,
        kabupaten: updated.kabupaten ?? null,
        provinsi: updated.provinsi ?? null,
        created_at:
          updated.created_at instanceof Date
            ? updated.created_at.toISOString()
            : updated.created_at ?? null,
        total_balita: Number(countRes.rows[0]?.cnt ?? 0),
      },
      { status: 200, headers: NO_STORE_HEADERS }
    );
  } catch (err) {
    return handleApiError(err, "Gagal memperbarui data posyandu");
  }
}

export async function DELETE(
  _request: NextRequest,
  context: { params: Promise<{ posyanduId: string }> }
) {
  const { posyanduId } = await context.params;
  if (!isValidUuid(posyanduId)) {
    return NextResponse.json(
      { detail: "ID Posyandu tidak valid." },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  try {
    await ensureSchema();
    const pool = getPool();
    const client = await pool.connect();

    try {
      await client.query("BEGIN");

      const existingRes = await client.query<{ id: string; nama: string }>(
        "SELECT id, nama FROM posyandu WHERE id = $1 LIMIT 1",
        [posyanduId]
      );
      if (!existingRes.rows[0]) {
        await client.query("ROLLBACK");
        return NextResponse.json(
          { detail: "Posyandu tidak ditemukan." },
          { status: 404, headers: NO_STORE_HEADERS }
        );
      }

      const countRes = await client.query<{ cnt: number }>(
        "SELECT COUNT(*)::int AS cnt FROM posyandu"
      );
      if ((countRes.rows[0]?.cnt ?? 0) <= 1) {
        await client.query("ROLLBACK");
        return NextResponse.json(
          {
            detail:
              "Tidak dapat menghapus satu-satunya posyandu. Minimal harus ada satu unit posyandu di sistem.",
          },
          { status: 400, headers: NO_STORE_HEADERS }
        );
      }

      const deletedRes = await client.query<{ nama: string }>(
        "DELETE FROM posyandu WHERE id = $1 RETURNING nama",
        [posyanduId]
      );
      await client.query("COMMIT");

      return NextResponse.json(
        {
          message: `Posyandu '${deletedRes.rows[0]?.nama ?? existingRes.rows[0].nama}' berhasil dihapus.`,
        },
        { status: 200, headers: NO_STORE_HEADERS }
      );
    } catch (txErr) {
      await client.query("ROLLBACK").catch(() => {});
      throw txErr;
    } finally {
      client.release();
    }
  } catch (err) {
    return handleApiError(err, "Gagal menghapus posyandu");
  }
}
