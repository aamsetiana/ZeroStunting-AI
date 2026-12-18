import { NextResponse } from "next/server";
import {
  ensureSchema,
  getPool,
  handleApiError,
  NO_STORE_HEADERS,
} from "@/lib/db";

export async function DELETE() {
  try {
    await ensureSchema();
    const pool = getPool();
    const client = await pool.connect();

    try {
      await client.query("BEGIN");
      const delPen = await client.query("DELETE FROM penimbangan");
      const delBal = await client.query("DELETE FROM balita");
      await client.query("COMMIT");

      return NextResponse.json(
        {
          message:
            "Semua data balita dan penimbangan berhasil dibersihkan dari database.",
          deleted_balita: delBal.rowCount ?? 0,
          deleted_penimbangan: delPen.rowCount ?? 0,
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
    return handleApiError(err, "Gagal mereset data balita");
  }
}
