import { createHash } from "node:crypto";
import { NextResponse } from "next/server";

import { verifyCompToken } from "@/lib/auth";
import { staffDiscountWaivesPin } from "@/lib/staffdiscount";
import { pairedDeviceId, testReaderOnProdRefusal } from "@/lib/cardreader";
import {
  discountRefusal,
  isFullDiscount,
  parseDiscount,
  subtotalCents,
  type Discount,
} from "@/lib/comp";
import { cartSha256 } from "@/lib/cartsha";
import { allowedWriteClientIds } from "@/lib/mindbody";
import { parsePromotionCode } from "@/lib/promocode";
import { readerGate } from "@/lib/readergate";
import { startAttempt } from "@/lib/readerpayment";
import { houseClientId, parseCartLines, rehearseCheckout } from "@/lib/sale";
import { toCents } from "@/lib/square";

export const dynamic = "force-dynamic";

/**
 * T225: "Charge on reader", first half. Takes the ticket the checkout
 * will sell, rehearses it with Mindbody (`Test: true`, exactly as the
 * checkout does), and puts the rehearsal's GrandTotal on the Terminal as
 * a HOLD (`autocomplete: false`). Nothing is sold here and nothing is
 * taken: the second half is `/api/checkout` with `method: "reader"`
 * (T226), which re-rehearses, checks the amount to the cent against this
 * hold, sells, and only then completes the payment.
 *
 * One cart, a named client or the house client, a promotion code and,
 * since T286, a teacher's discount (Pete: "still cant charge with a
 * discount, WHY?"). An override, a split, a gift card, account credit or
 * a line for someone else is refused in words (PLAN T233, T234) so the
 * hold can never be for a different total than the sale.
 *
 * T286: the discount is checked here exactly as /api/checkout checks it
 * (package refusal, parseDiscount's bounds, a comp token of THIS
 * teacher's) but the token is NOT spent: it is spent by the checkout
 * that sells, as for every other tender. The rehearsal carries the
 * discount, so the hold is the DISCOUNTED total, and the checkout's own
 * discounted rehearsal must match it to the cent before anything is
 * taken. A discount that takes the whole sale is refused: there is
 * nothing for a card to pay.
 *
 * Refused before Square is asked: the switch off (readerGate), no
 * Terminal paired, a test reader on the live studio for a client the
 * write guard does not name, a dry run or write guard suppressing the
 * rehearsal ("The card reader was not used."), and a rehearsal that
 * refused or disagreed.
 */

const NOT_YET =
  "is not on the card reader yet. Use another way to pay for this sale. Nothing was charged.";

export async function POST(request: Request) {
  const gate = await readerGate(request);
  if (gate.denied) return gate.denied;
  const session = gate.session;
  let payload: any;
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid JSON body" }, { status: 400 });
  }

  const unsupported: [unknown, string][] = [
    [payload?.split, "A split payment"],
    [payload?.giftCards, "A gift card"],
    [payload?.accountCredit, "Account credit"],
    [payload?.override, "An override"],
    [payload?.typedCard ?? payload?.displayCard, "A typed card"],
  ];
  for (const [v, what] of unsupported) {
    if (v !== undefined && v !== null) {
      return NextResponse.json({ error: `${what} ${NOT_YET}`, reason: "unsupported" }, { status: 409 });
    }
  }
  if (
    Array.isArray(payload?.items) &&
    payload.items.some((l: any) => typeof l?.forClientId === "string" && l.forClientId.trim() !== "")
  ) {
    return NextResponse.json(
      { error: `A line for someone else ${NOT_YET}`, reason: "unsupported" },
      { status: 409 },
    );
  }
  const parsed = parseCartLines(payload?.items);
  if (parsed.error !== null) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }
  let discount: Discount | null = null;
  if (payload?.discount !== undefined && payload?.discount !== null) {
    const refusal = discountRefusal(parsed.items);
    if (refusal !== null) {
      return NextResponse.json({ error: refusal, reason: "discount" }, { status: 409 });
    }
    const d = parseDiscount(payload.discount, subtotalCents(parsed.items));
    if (typeof d === "string") {
      return NextResponse.json({ error: d }, { status: 400 });
    }
    if (isFullDiscount(parsed.items, d)) {
      return NextResponse.json(
        {
          error: "The discount covers the whole sale, so there is nothing to put on the card reader.",
          reason: "discount",
        },
        { status: 409 },
      );
    }
    /* T311: a marked teacher or trade client's own preset needs no PIN
     * (the checkout decides the same way from the same table), and any
     * teacher's PIN stands for the rest. */
    const waived =
      payload?.teacherToken === undefined &&
      (await staffDiscountWaivesPin({
        clientId: payload?.clientId,
        discount: d,
        reasonKind: payload?.compReason?.kind,
      })) !== null;
    const teacher = waived
      ? { id: session.staffId, name: session.name }
      : typeof payload?.teacherToken === "string"
        ? verifyCompToken(payload.teacherToken, "comp")
        : null;
    if (teacher === null) {
      return NextResponse.json(
        { error: "That approval ran out. Try again to discount this sale.", reason: "teacher" },
        { status: 401 },
      );
    }
    discount = d;
  }
  const promo = parsePromotionCode(payload?.promotionCode);
  if ("error" in promo) {
    return NextResponse.json({ error: promo.error }, { status: 400 });
  }
  if (discount !== null && promo.code !== null) {
    return NextResponse.json(
      {
        error: "A promotion code cannot be used beside a discount. Take one of them off. Nothing was charged.",
        reason: "promotion",
      },
      { status: 409 },
    );
  }
  const named = typeof payload?.clientId === "string" ? payload.clientId.trim() : "";
  const clientId = named !== "" ? named : houseClientId();
  if (clientId === null) {
    return NextResponse.json(
      { error: "Attach a client first: this counter has no walk-in client set up.", reason: "client" },
      { status: 409 },
    );
  }

  const testRefusal = testReaderOnProdRefusal();
  if (testRefusal !== null) {
    return NextResponse.json({ error: testRefusal, reason: "test-mode" }, { status: 409 });
  }
  const guard = allowedWriteClientIds();
  if (guard.size > 0 && !guard.has(clientId)) {
    return NextResponse.json(
      {
        error:
          "The write guard is narrowing sales to its test clients, and this client is not one of them. The card reader was not used.",
        reason: "write-guard",
      },
      { status: 409 },
    );
  }
  const deviceId = await pairedDeviceId();
  if (deviceId === null) {
    return NextResponse.json(
      { error: "No card reader is connected. Connect it first. Nothing was charged.", reason: "not-paired" },
      { status: 409 },
    );
  }

  let priced;
  try {
    priced = await rehearseCheckout(parsed.items, clientId, discount, null, promo.code);
  } catch (err) {
    return NextResponse.json(
      {
        error: `Mindbody would not price this sale: ${err instanceof Error ? err.message : String(err)} The card reader was not used.`,
        reason: "rehearsal",
      },
      { status: 409 },
    );
  }
  if (priced.suppressed) {
    return NextResponse.json(
      {
        ok: false,
        suppressed: true,
        error:
          "Dry run or the write guard is on, so the sale could not be priced. The card reader was not used.",
        reason: "suppressed",
      },
      { status: 409 },
    );
  }
  if (priced.grandTotal === null || priced.disagrees) {
    return NextResponse.json(
      {
        error:
          "Mindbody's total did not match the shelf, so nothing was put on the reader. Check the prices and try again.",
        reason: "rehearsal",
      },
      { status: 409 },
    );
  }
  let amountCents: number;
  try {
    amountCents = toCents(priced.grandTotal);
  } catch {
    return NextResponse.json({ error: "Mindbody's total was not whole cents.", reason: "rehearsal" }, { status: 409 });
  }

  const key = request.headers.get("idempotency-key");
  const started = await startAttempt({
    staffId: String(session.staffId),
    clientId,
    cartSha: cartSha256(payload),
    amountCents,
    deviceId,
    tapKeySha:
      key && key.trim() !== ""
        ? createHash("sha256").update(key.trim()).digest("hex").slice(0, 32)
        : null,
    note: `Sealevel counter, ${session.name}`,
  });
  if (!started.ok) {
    return NextResponse.json({ error: started.error, reason: started.reason }, { status: started.status });
  }
  return NextResponse.json({ ok: true, attempt: started.attempt, total: priced.grandTotal });
}
