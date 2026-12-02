import { NextResponse } from "next/server";

import { requireSession } from "@/lib/auth";
import { staffDiscountFor } from "@/lib/staffdiscount";

export const dynamic = "force-dynamic";

/**
 * T306: GET ?clientId= (device session) answers whether this client holds
 * a teacher or trade pass in Mindbody ("Teacher Sealevel", "Cleaning
 * Trade"), which lets the Cart screen arm their own 30% preset with no
 * PIN. `{known, mark}`: `mark` is `{kind, passName}` or null; `known`
 * false means Mindbody could not be read, so the PIN is asked as usual.
 * One read of the client's passes, cached two minutes; see
 * src/lib/staffdiscount.ts. /api/checkout decides again on its own.
 */
export async function GET(request: Request) {
  const denied = requireSession(request);
  if (denied) return denied;
  const clientId = new URL(request.url).searchParams.get("clientId")?.trim() ?? "";
  if (clientId === "") {
    return NextResponse.json({ error: "clientId is required" }, { status: 400 });
  }
  const mark = await staffDiscountFor(clientId);
  return NextResponse.json({ known: mark !== undefined, mark: mark ?? null });
}
