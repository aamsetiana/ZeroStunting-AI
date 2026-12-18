import crypto from "node:crypto";
import { NextRequest, NextResponse, connection } from "next/server";
import { z } from "zod";
import {
  ensureSchema,
  getPool,
  handleApiError,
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
  total_balita?: number;
}

const createPosyanduSchema = z.object({
  nama: z
    .string({ message: "Nama Posyandu wajib diisi" })
    .trim()
    .min(1, "Nama Posyandu wajib diisi")
    .max(200, "Nama Posyandu maksimal 200 karakter"),
  desa: z.string().trim().max(200).optional().nullable(),
  kecamatan: z.string().trim().max(200).optional().nullable(),
  kabupaten: z.string().trim().max(200).optional().nullable(),
  provinsi: z.string().trim().max(200).optional().nullable(),
});

export async function GET() {
  await connection();

  try {
    await ensureSchema();
    const pool = getPool();
    const res = await pool.query<PosyanduDbRow>(
      `SELECT p.id, p.nama, p.desa, p.kecamatan, p.kabupaten, p.provinsi, p.created_at,
              COUNT(b.id)::int AS total_balita
       FROM posyandu p
       LEFT JOIN balita b ON b.posyandu_id = p.id
       GROUP BY p.id
       ORDER BY p.created_at ASC`
    );

    const payload = res.rows.map((r) => ({
      id: r.id,
      nama: r.nama,
      desa: r.desa ?? null,
      kecamatan: r.kecamatan ?? null,
      kabupaten: r.kabupaten ?? null,
      provinsi: r.provinsi ?? null,
      created_at:
        r.created_at instanceof Date
          ? r.created_at.toISOString()
          : r.created_at ?? null,
      total_balita: Number(r.total_balita ?? 0),
    }));

    return NextResponse.json(payload, { status: 200, headers: NO_STORE_HEADERS });
  } catch (err) {
    return handleApiError(err, "Gagal mengambil daftar posyandu");
  }
}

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

  const parsed = createPosyanduSchema.safeParse(body);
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
    const id = crypto.randomUUID();
    const inserted = await pool.query<PosyanduDbRow>(
      `INSERT INTO posyandu (id, nama, desa, kecamatan, kabupaten, provinsi)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, nama, desa, kecamatan, kabupaten, provinsi, created_at`,
      [
        id,
        payload.nama.trim(),
        payload.desa?.trim() || null,
        payload.kecamatan?.trim() || null,
        payload.kabupaten?.trim() || null,
        payload.provinsi?.trim() || null,
      ]
    );

    const row = inserted.rows[0];
    return NextResponse.json(
      {
        id: row.id,
        nama: row.nama,
        desa: row.desa ?? null,
        kecamatan: row.kecamatan ?? null,
        kabupaten: row.kabupaten ?? null,
        provinsi: row.provinsi ?? null,
        created_at:
          row.created_at instanceof Date
            ? row.created_at.toISOString()
            : row.created_at ?? null,
        total_balita: 0,
      },
      { status: 201, headers: NO_STORE_HEADERS }
    );
  } catch (err) {
    return handleApiError(err, "Gagal menambah posyandu baru");
  }
}
