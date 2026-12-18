import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import { Pool } from "pg";
import type { LocalAntropometriResult } from "@/lib/who-data";

export class DatabaseNotConfiguredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DatabaseNotConfiguredError";
  }
}

export const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const NO_STORE_HEADERS = {
  "Cache-Control": "no-store",
} as const;

export function isValidUuid(val?: string | null): val is string {
  return typeof val === "string" && UUID_REGEX.test(val.trim());
}

/**
 * Clamp numeric values so Z-scores stay within NUMERIC(5,2) bounds (-99.99..99.99)
 * and reject NaN/Infinity before SQL insertion.
 */
export function clampNumeric(
  val: number | null | undefined,
  min = -99.99,
  max = 99.99
): number | null {
  if (val === null || val === undefined || !Number.isFinite(val)) {
    return null;
  }
  const clamped = Math.max(min, Math.min(max, val));
  return Number(clamped.toFixed(2));
}

export function toNumber(val: unknown): number | null {
  if (val === null || val === undefined || val === "") return null;
  const num = typeof val === "number" ? val : Number(val);
  return Number.isFinite(num) ? num : null;
}

export function resolveDatabaseUrl(): string | null {
  const envUrl =
    process.env.DATABASE_URL ||
    process.env.POSTGRES_URL ||
    process.env.POSTGRES_PRISMA_URL ||
    process.env.SUPABASE_DB_URL;

  if (envUrl && envUrl.trim()) {
    return envUrl.trim();
  }

  // Fallback untuk development / run lokal agar langsung membaca backend/.env
  if (process.env.NODE_ENV !== "production" || !process.env.VERCEL) {
    try {
      const backendEnvPath = path.resolve(process.cwd(), "../backend/.env");
      if (fs.existsSync(backendEnvPath)) {
        const content = fs.readFileSync(backendEnvPath, "utf8");
        for (const rawLine of content.split(/\r?\n/)) {
          const line = rawLine.trim();
          if (!line || line.startsWith("#")) continue;
          const eqIdx = line.indexOf("=");
          if (eqIdx === -1) continue;
          const key = line.slice(0, eqIdx).trim();
          if (key !== "DATABASE_URL") continue;
          let value = line.slice(eqIdx + 1).trim();
          if (
            (value.startsWith('"') && value.endsWith('"')) ||
            (value.startsWith("'") && value.endsWith("'"))
          ) {
            value = value.slice(1, -1).trim();
          }
          if (value) return value;
        }
      }
    } catch {
      // Abaikan jika gagal membaca file .env lokal
    }
  }

  return null;
}

const globalForDb = globalThis as typeof globalThis & {
  __anantaPgPool?: Pool;
  __anantaSchemaPromise?: Promise<void>;
};

export function getPool(): Pool {
  if (globalForDb.__anantaPgPool) {
    return globalForDb.__anantaPgPool;
  }

  const rawUrl = resolveDatabaseUrl();
  if (!rawUrl) {
    throw new DatabaseNotConfiguredError(
      "Database belum terhubung di server. Tambahkan environment variable DATABASE_URL (PostgreSQL Neon/Supabase) pada pengaturan Vercel lalu redeploy."
    );
  }

  const normalizedUrl = rawUrl.startsWith("postgres://")
    ? rawUrl.replace("postgres://", "postgresql://")
    : rawUrl;

  const parsed = new URL(normalizedUrl);
  const isLocal =
    parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
  const sslDisabled = parsed.searchParams.get("sslmode") === "disable";

  // Hapus parameter query yang sering menimbulkan konflik di node-postgres
  parsed.searchParams.delete("sslmode");
  parsed.searchParams.delete("channel_binding");

  const pool = new Pool({
    connectionString: parsed.toString(),
    ssl: isLocal || sslDisabled ? false : { rejectUnauthorized: false },
    max: 5,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000,
  });

  globalForDb.__anantaPgPool = pool;
  return pool;
}

const DEFAULT_SEED_POSYANDU = [
  {
    id: "3af3c817-92e7-405c-90c1-3ce96ed0c5c4",
    nama: "Posyandu Dahlia 01",
    desa: "Karangkancana",
    kecamatan: "Ciwaru",
    kabupaten: "Kuningan",
    provinsi: "Jawa Barat",
    kader: {
      nama: "Kania Salsabila",
      email: "dahlia01@ananta.id",
      phone: "0812-3456-7890",
      role: "kader",
    },
  },
  {
    id: "4102e5e9-54b5-4951-bacd-af9ee45b8a5e",
    nama: "Posyandu Dahlia 02",
    desa: "Karangkancana",
    kecamatan: "Ciwaru",
    kabupaten: "Kuningan",
    provinsi: "Jawa Barat",
    kader: {
      nama: "Siti Aminah",
      email: "dahlia02@ananta.id",
      phone: "0813-2233-4455",
      role: "kader",
    },
  },
  {
    id: "a4d5c979-d6e5-49e5-b150-6fe089ed0a6e",
    nama: "Posyandu Dahlia 03",
    desa: "Karangkancana",
    kecamatan: "Ciwaru",
    kabupaten: "Kuningan",
    provinsi: "Jawa Barat",
    kader: {
      nama: "Ratna Dewi",
      email: "dahlia03@ananta.id",
      phone: "0814-5566-7788",
      role: "kader",
    },
  },
] as const;

export async function ensureSchema(): Promise<void> {
  if (globalForDb.__anantaSchemaPromise) {
    return globalForDb.__anantaSchemaPromise;
  }

  const run = async () => {
    const pool = getPool();
    const client = await pool.connect();
    try {
      await client.query(`
        CREATE TABLE IF NOT EXISTS posyandu (
          id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          nama        VARCHAR(200) NOT NULL,
          desa        VARCHAR(200),
          kecamatan   VARCHAR(200),
          kabupaten   VARCHAR(200),
          provinsi    VARCHAR(200),
          created_at  TIMESTAMPTZ DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS kader (
          id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          posyandu_id  UUID NOT NULL REFERENCES posyandu(id) ON DELETE CASCADE,
          nama         VARCHAR(200) NOT NULL,
          email        VARCHAR(200) UNIQUE,
          phone        VARCHAR(20),
          role         VARCHAR(50) NOT NULL DEFAULT 'kader',
          is_active    BOOLEAN NOT NULL DEFAULT TRUE,
          created_at   TIMESTAMPTZ DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS balita (
          id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          posyandu_id     UUID NOT NULL REFERENCES posyandu(id) ON DELETE CASCADE,
          nama            VARCHAR(200) NOT NULL,
          tanggal_lahir   DATE NOT NULL,
          jenis_kelamin   VARCHAR(10) NOT NULL CHECK (jenis_kelamin IN ('L', 'P')),
          nama_ibu        VARCHAR(200),
          alamat          TEXT,
          created_at      TIMESTAMPTZ DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS penimbangan (
          id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          balita_id             UUID NOT NULL REFERENCES balita(id) ON DELETE CASCADE,
          kader_id              UUID REFERENCES kader(id) ON DELETE SET NULL,
          tanggal_timbang       DATE NOT NULL,
          umur_bulan            INTEGER NOT NULL CHECK (umur_bulan BETWEEN 0 AND 60),
          berat_kg              NUMERIC(5,2) NOT NULL CHECK (berat_kg BETWEEN 1.5 AND 35.0),
          tinggi_cm             NUMERIC(5,1) NOT NULL CHECK (tinggi_cm BETWEEN 40.0 AND 130.0),
          lingkar_kepala_cm     NUMERIC(5,2),
          lingkar_lengan_cm     NUMERIC(5,2),
          zscore_bbu            NUMERIC(5,2),
          zscore_pbu            NUMERIC(5,2),
          zscore_bbpb           NUMERIC(5,2),
          zscore_lku            NUMERIC(5,2),
          status_gizi           VARCHAR(50) CHECK (
            status_gizi IN ('normal', 'kurang', 'buruk', 'stunting', 'wasting', 'obesitas')
          ),
          status_lingkar_kepala VARCHAR(50),
          status_lingkar_lengan VARCHAR(50),
          input_mode            VARCHAR(20) DEFAULT 'form' CHECK (input_mode IN ('ocr', 'form')),
          foto_url              TEXT,
          rekomendasi_gizi      TEXT,
          created_at            TIMESTAMPTZ DEFAULT NOW()
        );

        ALTER TABLE penimbangan ADD COLUMN IF NOT EXISTS lingkar_kepala_cm NUMERIC(5,2);
        ALTER TABLE penimbangan ADD COLUMN IF NOT EXISTS lingkar_lengan_cm NUMERIC(5,2);
        ALTER TABLE penimbangan ADD COLUMN IF NOT EXISTS zscore_lku NUMERIC(5,2);
        ALTER TABLE penimbangan ADD COLUMN IF NOT EXISTS status_lingkar_kepala VARCHAR(50);
        ALTER TABLE penimbangan ADD COLUMN IF NOT EXISTS status_lingkar_lengan VARCHAR(50);

        CREATE INDEX IF NOT EXISTS idx_kader_posyandu ON kader(posyandu_id);
        CREATE INDEX IF NOT EXISTS idx_kader_email ON kader(email);
        CREATE INDEX IF NOT EXISTS idx_balita_posyandu ON balita(posyandu_id);
        CREATE INDEX IF NOT EXISTS idx_penimbangan_balita ON penimbangan(balita_id);
        CREATE INDEX IF NOT EXISTS idx_penimbangan_tanggal ON penimbangan(tanggal_timbang);
        CREATE INDEX IF NOT EXISTS idx_penimbangan_status ON penimbangan(status_gizi);
      `);

      const countRes = await client.query<{ cnt: number }>(
        "SELECT COUNT(*)::int AS cnt FROM posyandu"
      );
      if ((countRes.rows[0]?.cnt ?? 0) === 0) {
        await client.query("BEGIN");
        try {
          for (const item of DEFAULT_SEED_POSYANDU) {
            await client.query(
              `INSERT INTO posyandu (id, nama, desa, kecamatan, kabupaten, provinsi)
               VALUES ($1, $2, $3, $4, $5, $6)
               ON CONFLICT (id) DO NOTHING`,
              [
                item.id,
                item.nama,
                item.desa,
                item.kecamatan,
                item.kabupaten,
                item.provinsi,
              ]
            );
            await client.query(
              `INSERT INTO kader (id, posyandu_id, nama, email, phone, role, is_active)
               VALUES ($1, $2, $3, $4, $5, $6, TRUE)
               ON CONFLICT (email) DO NOTHING`,
              [
                crypto.randomUUID(),
                item.id,
                item.kader.nama,
                item.kader.email,
                item.kader.phone,
                item.kader.role,
              ]
            );
          }
          await client.query("COMMIT");
        } catch (seedErr) {
          await client.query("ROLLBACK");
          throw seedErr;
        }
      }
    } finally {
      client.release();
    }
  };

  globalForDb.__anantaSchemaPromise = run().catch((err) => {
    globalForDb.__anantaSchemaPromise = undefined;
    throw err;
  });

  return globalForDb.__anantaSchemaPromise;
}

export function deriveStatusGizi(whoRes: LocalAntropometriResult): string {
  if (whoRes.ada_risiko_stunting) return "stunting";
  if (whoRes.ada_risiko_wasting) return "wasting";
  if (whoRes.ada_risiko_underweight) return "kurang";
  return "normal";
}

export interface DbBalitaRow {
  id: string;
  posyandu_id: string;
  nama: string;
  tanggal_lahir: string;
  jenis_kelamin: "L" | "P";
  nama_ibu: string | null;
  alamat: string | null;
  created_at: string | Date | null;
}

export interface DbPenimbanganRow {
  id: string;
  balita_id: string;
  kader_id: string | null;
  tanggal_timbang: string;
  umur_bulan: number;
  berat_kg: string | number;
  tinggi_cm: string | number;
  lingkar_kepala_cm: string | number | null;
  lingkar_lengan_cm: string | number | null;
  zscore_bbu: string | number | null;
  zscore_pbu: string | number | null;
  zscore_bbpb: string | number | null;
  zscore_lku: string | number | null;
  status_gizi: string | null;
  status_lingkar_kepala: string | null;
  status_lingkar_lengan: string | null;
  input_mode: string | null;
  foto_url: string | null;
  rekomendasi_gizi: string | null;
  created_at: string | Date | null;
}

export function formatPenimbanganRow(row: DbPenimbanganRow) {
  return {
    id: row.id,
    balita_id: row.balita_id,
    kader_id: row.kader_id ?? null,
    tanggal_timbang: row.tanggal_timbang,
    umur_bulan: Number(row.umur_bulan),
    berat_kg: toNumber(row.berat_kg) ?? 0,
    tinggi_cm: toNumber(row.tinggi_cm) ?? 0,
    lingkar_kepala_cm: toNumber(row.lingkar_kepala_cm),
    lingkar_lengan_cm: toNumber(row.lingkar_lengan_cm),
    zscore_bbu: toNumber(row.zscore_bbu),
    zscore_pbu: toNumber(row.zscore_pbu),
    zscore_bbpb: toNumber(row.zscore_bbpb),
    zscore_lku: toNumber(row.zscore_lku),
    status_gizi: row.status_gizi ?? null,
    status_lingkar_kepala: row.status_lingkar_kepala ?? null,
    status_lingkar_lengan: row.status_lingkar_lengan ?? null,
    input_mode: row.input_mode ?? "form",
    foto_url: row.foto_url ?? null,
    rekomendasi_gizi: row.rekomendasi_gizi ?? null,
    created_at:
      row.created_at instanceof Date
        ? row.created_at.toISOString()
        : row.created_at ?? null,
  };
}

export function formatBalitaRow(
  row: DbBalitaRow,
  penimbangans?: DbPenimbanganRow[]
) {
  const base = {
    id: row.id,
    posyandu_id: row.posyandu_id,
    nama: row.nama,
    tanggal_lahir: row.tanggal_lahir,
    jenis_kelamin: row.jenis_kelamin,
    nama_ibu: row.nama_ibu ?? null,
    alamat: row.alamat ?? null,
    created_at:
      row.created_at instanceof Date
        ? row.created_at.toISOString()
        : row.created_at ?? null,
  };

  if (penimbangans) {
    return {
      ...base,
      penimbangans: penimbangans.map(formatPenimbanganRow),
    };
  }
  return base;
}

export function handleApiError(err: unknown, fallbackMsg: string): NextResponse {
  if (err instanceof DatabaseNotConfiguredError) {
    return NextResponse.json(
      { detail: err.message },
      { status: 503, headers: NO_STORE_HEADERS }
    );
  }

  console.error(`[API Error] ${fallbackMsg}:`, err);
  const message =
    err instanceof Error && err.message ? `${fallbackMsg}: ${err.message}` : fallbackMsg;

  return NextResponse.json(
    { detail: message },
    { status: 500, headers: NO_STORE_HEADERS }
  );
}
