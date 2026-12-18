import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { NO_STORE_HEADERS } from "@/lib/db";
import { calculateFullAntropometri } from "@/lib/who-data";

const calculateSchema = z.object({
  nama_anak: z.string().trim().max(200).optional().nullable(),
  umur_bulan: z
    .number({ message: "Umur balita harus berupa angka" })
    .int("Umur balita harus bilangan bulat (bulan)")
    .min(0, "Umur minimal 0 bulan")
    .max(60, "Umur maksimal 60 bulan"),
  berat_kg: z
    .number({ message: "Berat badan harus berupa angka" })
    .min(1.0, "Berat badan minimal 1.0 kg")
    .max(35.0, "Berat badan maksimal 35.0 kg"),
  tinggi_cm: z
    .number({ message: "Tinggi/panjang badan harus berupa angka" })
    .min(40.0, "Tinggi/panjang badan minimal 40.0 cm")
    .max(130.0, "Tinggi/panjang badan maksimal 130.0 cm"),
  jenis_kelamin: z.enum(["L", "P"], {
    message: "Jenis kelamin harus 'L' atau 'P'",
  }),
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

  const parsed = calculateSchema.safeParse(body);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    return NextResponse.json(
      { detail: firstIssue?.message ?? "Data pengukuran tidak valid." },
      { status: 422, headers: NO_STORE_HEADERS }
    );
  }

  const data = parsed.data;
  const result = calculateFullAntropometri({
    nama_anak: data.nama_anak || undefined,
    umur_bulan: data.umur_bulan,
    berat_kg: data.berat_kg,
    tinggi_cm: data.tinggi_cm,
    jenis_kelamin: data.jenis_kelamin,
    lingkar_kepala_cm: data.lingkar_kepala_cm ?? undefined,
    lingkar_lengan_cm: data.lingkar_lengan_cm ?? undefined,
  });

  return NextResponse.json(result, { status: 200, headers: NO_STORE_HEADERS });
}
