import { NextResponse } from "next/server";

import { CARD_FEE_METHODS, cardFeeEnv } from "@/lib/cardfee";

import {
  actorFields,
  type ActorFallback,
  endedStaffSession,
  requireActor,
  runAsActor,
  staffSessionEndedResponse,
} from "@/lib/actor";
import {
  requireSession,
  spendCompToken,
  teacherLogTag,
  verifyCompToken,
  type TeacherIdentity,
} from "@/lib/auth";
import {
  COMP_DETAIL_MAX,
  COMP_DETAIL_MIN,
  discountCents,
  discountPercentLabel,
  discountRecordLine,
  discountRefusal,
  isCompKind,
  isFullDiscount,
  parseDiscount,
  spreadDiscount,
  subtotalCents,
  type CompReason,
  type Discount,
  compNeedsDetail,
} from "@/lib/comp";
import {
  APPROVE_PURPOSE,
  approvalOverrideLine,
  customerConfirmsSale,
} from "@/lib/approval";
import { cartSha256 } from "@/lib/cartsha";
import { READER_OFF_SENTENCE, cardReaderEnabled } from "@/lib/cardreader";
import { cancelAttempt, captureHold, claimHold, findSaleForHold, lowerHold, markUnresolved, releaseHold } from "@/lib/readerpayment";
import { findReaderPayment } from "@/lib/db";
import { currentShelfConfig } from "@/lib/catalog";
import {
  beginFinalisation,
  cancelRequest,
  consumeRequest,
  currentRequest,
  displayState,
  loadRequest,
  releaseFinalisation,
} from "@/lib/display";
import { isApproveTicket } from "@/lib/displayticket";
import { insertCompReceipt, type CompReceiptItem } from "@/lib/db";
import {
  giftCardBalance,
  giftCardLastFour,
  parseGiftCardNumber,
} from "@/lib/giftcard";
import {
  freshGiftCardId,
  giftCardProductIds,
  giftCardProducts,
  logGiftCardSale,
  parseGiftCardLines,
  purchaseGiftCard,
  resolveGiftCardUnits,
  type GiftCardUnit,
} from "@/lib/giftcardsale";
import { fileFormulaNote } from "@/lib/formulanote";
import {
  OVERRIDE_PURPOSE,
  overrideRecordLine,
  parseOverride,
  type OverrideAsk,
} from "@/lib/override";
import { actorOf, type StaffSession } from "@/lib/staffsession";
import {
  resolveSubstitute,
  substituteSentence,
  type ResolvedSubstitute,
} from "@/lib/substitute";
import { beginIdempotent } from "@/lib/idemstore";
import { startSaleLog, summarizeCheckoutRequest } from "@/lib/salelog";
import {
  claimCharge,
  heldSentence,
  outcomeOf,
  settleCharge,
  type ChargeHold,
  type SettledKind,
} from "@/lib/chargehold";
import {
  DISPLAY_CARD_GONE,
  claimDisplayCard,
  settleDisplayCard,
} from "@/lib/displaycard";
import { traceMindbody } from "@/lib/mbtrace";
import { closeTicketOffer, displayRequestClosed } from "@/lib/display";
import {
  parsePromotionCode,
  promotionRefusal,
  type PromotionOutcome,
} from "@/lib/promocode";
import { enrolAfterCheckout } from "@/lib/enrolonpurchase";
import { dryRunState, mindbodyHttpStatus, target } from "@/lib/mindbody";

import {
  parseTypedCard,
  typedCardLastFour,
  type TypedCard,
} from "@/lib/typedcard";
import { saveClientCard } from "@/lib/clientcard";
import {
  asksAccountCredit,
  balanceAgrees,
  creditShapeRefusal,
  expectedBalance,
  parseAccountCredit,
} from "@/lib/accountcredit";
import { asksNoChargeCredit } from "@/lib/nochargecredit";
import { giveNoChargeCredit } from "@/lib/nochargecreditsale";
import { presetRefusal, staffDiscountWaivesPin } from "@/lib/staffdiscount";

import {
  assertBasket,
  cardFeeFamily,
  sellableCardFeeCents,
  cardChargeable,
  checkoutCart,
  clientPaymentProfile,
  groupByRecipient,
  houseClientId,
  latestSale,
  parseCartLines,
  passWithoutOwner,
  priceCartWithPromotion,
  creditSaleProblem,
  purchaseCredit,
  rehearseCheckout,
  saleById,
  roundToCents,
  splitDiscount,
  type BasketVerdict,
  type CartLine,
  type CheckoutOutcome,
  type CheckoutPayment,
  type CreditTender,
} from "@/lib/sale";

export const dynamic = "force-dynamic";

/**
 * T256: the account credit branch's switch, ON. It was off while one
 * question stood: on prod (2026-11-18) a real $1.00 credit purchase booked
 * TWO $1.00 lines (sale 428932). The controlled run that followed (sale
 * 428953) was clean, rehearse-then-charge booking ONE line, and the $2.00
 * was two processes buying credit for one client within seconds, which
 * T253's server hold now refuses. Every answer is still checked against
 * the amount, the sale's one line and the balance. Kept as a switch so a
 * repeat of 428932 can be stopped with one line. See docs/TICKETS.md T256.
 */
const ACCOUNT_CREDIT_ENABLED = true;

/**
 * POST /api/checkout -- the one route that moves money. Fires only from
 * an explicit Charge tap; nothing in this app auto-charges.
 *
 * Body: { items: CartLine[], clientId?: string,
 *         method: "storedcard"|"typedcard"|"credit"|"cash"|"giftcard"|"comp",
 *         giftCard?: { number },
 *         typedCard?: { number, expMonth, expYear, cvv, billingName,
 *                       postalCode, address?, city?, state?, keep? },
 *         cashTendered?: number,
 *         sendEmail?: boolean,
 *         discount?: { mode: "amount"|"percent", value: number },
 *         teacherToken?: string,
 *         compReason?: { kind, detail } }
 *         -- T53: `sendEmail` is the pay-mode "Email receipt" toggle.
 *         It is honoured only on a NAMED client's sale: an anonymous
 *         sale rides the house client, whose inbox is nobody's. T82:
 *         a comped sale receipts exactly like a paid one (Pete:
 *         "Receipts should get emailed even with comp, today it
 *         disallows it"), so nothing about the discount is read here.
 *         Sent to Mindbody as the checkout's `SendEmail` and the credit
 *         purchase's `SendEmailReceipt`; the answer carries
 *         `receiptRequested` and `emailReceipt` (true only when Mindbody
 *         CONFIRMED one went, which only /sale/purchaseaccountcredit
 *         reports; a cart checkout answers nothing, so it stays null and
 *         the done screen says "requested", not "emailed").
 *         -- T79: `discount` is a discount on the WHOLE cart (Pete: "if
 *         it's $100 sale i should be able to comp $60 of it and they pay
 *         $40 ... 100% discount would be a comp in essense"). Validated
 *         by parseDiscount against the lines' pre-tax subtotal and
 *         refused for a cart with a package line (Mindbody ignores a
 *         discount on a package). The per-line amounts are recomputed
 *         SERVER-SIDE from the cart lines (sale.ts spreadDiscount) and
 *         sent as CheckoutItemWrapper.DiscountAmount; nothing per-line
 *         from the browser is read. A discount needs `teacherToken` and
 *         `compReason`, both refused without one. Method "comp" is the
 *         100% case only: the discount must cover the whole subtotal,
 *         no tender is read, and the write goes out first with the
 *         discount lines and NO Payments; if Mindbody ANSWERS a 4xx
 *         naming payment -- a definite refusal, so nothing was written,
 *         never a 5xx, a dead transport or an error raised on our own
 *         side -- ONE retry goes out in the proven T43 shape (no DiscountAmount, one Comp payment for the full
 *         undiscounted total, rehearsed first), and the answer and the
 *         record carry `discountShape: "lines" | "comp-payment"`. Any
 *         other method (or a split) needs a discount that leaves
 *         something to pay, and pays Mindbody's discounted total the
 *         ordinary way.
 *         -- T48: `teacherToken` is REQUIRED with a discount and refused
 *         without one. It is the one-shot value /api/teacher/verify
 *         signed for the teacher whose PIN matched, ten minutes old at
 *         most; without a valid one the discount is 401 `reason:
 *         "teacher"` before anything else is read, in every
 *         configuration (POS_PIN set or not), and the dialog goes back
 *         to its PIN step. The teacher on the receipt, the `[comp]` line
 *         and the Notes record is the one the token names, never a name
 *         from the browser.
 *         -- T43/T45: `compReason` is data: `kind` from comp.ts's
 *         COMP_KINDS (trade, damaged, other since T79), `detail` trimmed
 *         and at most 200 characters (at least 3 for trade and other,
 *         else may be empty). Checked before any Mindbody call. None of
 *         it reaches the checkout payload, whose request has no notes
 *         field; it is recorded in comp_receipts when a database is
 *         configured and ALWAYS as one `[comp]` server log line, and
 *         after a REAL discounted sale for a named client it is filed
 *         on the client (see recordDiscount below). Each item may carry
 *         a `name` on a discounted sale, for that record only; it is
 *         never forwarded.
 *         -- T83: `method: "giftcard"` spends a gift card, and needs
 *         `giftCard: { number }`, the barcode id off the card. The
 *         balance is re-read here (`GET /sale/giftcardbalance`) and an
 *         amount above it is refused 409 with the balance named and
 *         nothing written; the number goes out only inside the
 *         `GiftCard` Payments entry and appears in NO log line, note,
 *         receipt row or response, which carry the last four alone. A
 *         gift card needs no client, like cash: an anonymous sale rides
 *         the house client.
 *         -- T94: `overdraftToken`, a one-shot token from
 *         /api/teacher/verify, is what allows an account charge ABOVE the
 *         live balance (Pete: "Accounts should be able to be charged even
 *         if there is insufficient balance ... This will require the
 *         teacher's PIN to authorize"). Without it the 409 stands. It is
 *         refused beside any method that is not an account charge, spent
 *         once like a discount's token, and the shortfall is this route's
 *         own arithmetic on the profile it re-read; the browser's balance
 *         decides nothing. The overdraft is logged with the teacher's
 *         staff id and filed on the client (T45's note path) after the
 *         charge resolved. The DebitAccount payment shape is unchanged:
 *         whether Mindbody itself accepts a DebitAccount above the
 *         balance is an OPEN QUESTION for a live probe, and its refusal
 *         is a plain refusal, never retried in another shape.
 *         -- T108: `method: "credit"` also buys a GIFT CARD now (Pete:
 *         "Account credit for gift cards should be allowed."), as one
 *         DebitAccount payment per part of the ticket. The balance is
 *         re-read here and has to cover the WHOLE ticket, cart and cards
 *         together, because the parts are charged one after another off
 *         the same account and a gift card ticket takes one form of
 *         payment. An `overdraftToken` on a ticket holding a gift card is
 *         refused before it is verified or spent: charging an account
 *         past its balance to create a bearer instrument is the one shape
 *         of this a teacher may not authorize alone.
 *         -- T93: `method: "typedcard"` charges a card TYPED at the
 *         counter (Pete: "this will open a credit card manual entry
 *         modal ... If it is a walk in sale, they can just use it for
 *         the sale"), as a `CreditCard` Payments entry. It needs
 *         `typedCard`, validated here by parseTypedCard (Luhn, expiry
 *         not past, CVV, name, postal code) exactly as the modal
 *         validated it, because a browser's checks are a courtesy and
 *         not a rule. Like cash and a gift card it needs no client; a
 *         walk-in sale rides the house client. `typedCard.keep` asks
 *         for the card to be kept on file and is REFUSED without an
 *         attached client (a card on the house client belongs to
 *         nobody); when it is asked for, the store runs AFTER a
 *         successful charge, through T84's /api/client-card path
 *         (saveClientCard), so a refused charge stores nothing and a
 *         stored card never precedes a charge. Its outcome is reported
 *         separately as `cardKept` / `cardKeptError`: a store that
 *         failed after a charge that succeeded is said so in words and
 *         never hidden. The number and the CVV go out only inside the
 *         CreditCard payment and appear in NO log line, note, receipt
 *         row or response: those carry `typedCard: { lastFour }` and
 *         nothing more.
 *         -- T112: `override` is the authorization to sell a pass
 *         Mindbody's own business rules refused (Pete: "this needs to
 *         have the ability to override, like other things in the app.
 *         teacher PIN and reason can be given"). It is
 *         `{ token, reason, metadataId, pass, refusal, mode }`, the token
 *         a one-shot from /api/teacher/verify signed for purpose
 *         "override" and the reason T43/T45/T67's own kinds, both refused
 *         without the other. Two modes, and neither of them may set a
 *         price, skip a rehearsal, skip the total assertion (T75), skip
 *         the basket assertion (T103) or turn any money rail off:
 *           "attempt"    -- the refused pass itself is on the ticket, and
 *                           the REHEARSAL runs under the teacher's own
 *                           token instead of the service account, which
 *                           is the one difference the flag makes. The
 *                           charge already ran under that token since
 *                           T49. Mindbody may refuse it again, and then
 *                           the sale fails with Mindbody's sentence.
 *           "substitute" -- Pete's fallback ("if that doesn't work then
 *                           we can use the 'Returning Student 2-week
 *                           unlimited' item and discount it to be at the
 *                           standard 2-week special price behind the
 *                           scenes"). A DIFFERENT pass is on the ticket,
 *                           named by the stored mapping and not by the
 *                           browser, and the discount that brings it to
 *                           the refused pass's price is computed HERE
 *                           from the live catalog (resolveSubstitute)
 *                           and rides T79's path: the same spread, the
 *                           same bound, the same comp receipt. A
 *                           `discount` from the browser is refused
 *                           beside it, and so is a gift card on the
 *                           ticket or a line bought for someone else,
 *                           because one ticket then means two carts and
 *                           "which one was overridden" would be a guess.
 *         The token is spent once here, before the rehearsal, exactly as
 *         a discount's and an overdraft's are. The whole story is filed
 *         on the client (T45/T62's note path) and logged once.
 *         -- T220: `promotionCode`, a Mindbody promotion code typed at
 *         the counter (Pete: the $28-off codes on pass 581, "that needs
 *         to be added immediately"). Validated by parsePromotionCode and
 *         refused before any Mindbody call beside a discount, a
 *         substitution, a gift card or a line bought for another client
 *         (promotionRefusal). It rides the single-cart rehearsal
 *         (priceCartWithPromotion) and EVERY real checkout after it as
 *         the cart's `PromotionCode`, so the total charged is the total
 *         Mindbody rehearsed WITH the code, and nothing here computes
 *         what the code is worth. A code the rehearsal refuses, or one
 *         it takes nothing off for, refuses the sale 409 `reason:
 *         "promotion"` with Mindbody's sentence and nothing charged:
 *         the teacher quoted a price with the code, so the sale is never
 *         quietly charged without it. T75's subtotal assertion, T103's
 *         basket assertion, T113's key, T49's token, dry run and the
 *         write guard all apply unchanged; the code is in T203's cart
 *         sha, so an approval binds to the coded ticket. The answer
 *         carries `promotion: { code, discount }` on a sale that stands.
 *   or, since T28, `split` instead of `method`:
 *       { items, clientId, split: { legs: [{method, amount}, {method,
 *         amount}] } } -- exactly two legs, methods from the whitelist
 *         minus comp (T83: a `giftcard` leg carries its own `number`
 *         and is balance-checked exactly as the whole-sale case is;
 *         T93: a `typedcard` leg carries its own `typedCard`), amounts in whole cents that sum EXACTLY to the
 *         rehearsed server total, charged as two Payments entries in ONE
 *         checkoutshoppingcart call (no two-write seam; a refusal
 *         refuses the whole sale).
 *
 * The payment table, every row ONE checkoutshoppingcart after the
 * Test: true rehearsal, and never routed through account credit (the
 * design doc: a card sale bought as credit plus redemption would record
 * a $150 membership as a credit purchase and wreck the reporting Pete
 * reads):
 *
 * - credit, chosen -> one checkout on DebitAccount
 * - card           -> one checkout on StoredCard or CreditCard, for the
 *                     rehearsed total, whatever it is
 *
 * T238 (Pete, 2026-11-15: "change it so any amount can be charged")
 * retired the studio's $10 card floor, and with it the under-$10 path
 * that bought $10 of account credit on the card and spent it. A card,
 * a split's card leg and each cart of a typed-card ticket are charged
 * exactly what they pay; only a card charge of nothing (zero or less,
 * `cardChargeable`) is refused. So P4 is moot. T82 retires P2 and
 * rule 1 both (Pete: "Credit should be an option, not forced. If the
 * client has credit, they can choose to not use it and pay with cash or
 * card, etc"): credit is a tender like the others, never applied
 * automatically and never required, so a cash or card sale is NOT
 * refused because credit could have covered it. A credit line is still
 * refused above the live balance.
 *
 * The response never lies about an outcome:
 * - 200 { ok: true, ... }            the sale completed, saleId attached.
 * - 200 { ok: false, suppressed }    dry run or the write guard ate the
 *                                    write. The UI renders this amber,
 *                                    NEVER as a completed sale.
 * - 4xx/502 { error, stage, ... }    a definite failure, with Mindbody's
 *                                    reason. `stage` says how far it got.
 * - `ambiguous: true` on an error    the transport failed (timeout,
 *                                    reset) so the write MAY have gone
 *                                    through: the UI must say so and must
 *                                    not invite a retry.
 *
 * T49, two additions and nothing else:
 * - Every money write runs AS THE SIGNED-IN TEACHER when there is one
 *   (runAsActor), so Mindbody's sale names them. A 4xx refusal of the
 *   teacher's token retries once as the service account and the answer
 *   carries `actorFallback`; a 100% discount (a comp) NEVER falls back
 *   (a refused comp is refused, with the message). The rehearsal stays
 *   on the service account. The payload, the single flight, the
 *   rehearsal order, the suppression and the outcome wording are
 *   T24/T28/T43's exactly.
 * - After a REAL checkout, the numeric Sale.Id is looked up (latestSaleId,
 *   bounded at 8s) and answered as `saleId`, with the cart GUID as
 *   `cartId`; a failed or ambiguous lookup answers the GUID as `saleId`,
 *   as before. The comp receipt and the Notes record carry the same id.
 */

/** Is the outcome of a money write UNKNOWN after this error? Two shapes
 *  qualify: the transport died (timeout/reset: fetch throws a DOMException
 *  named TimeoutError/AbortError, or a TypeError) so Mindbody may never
 *  have answered; or Mindbody answered with a 500-class status, which is
 *  the server failing MID-request -- possibly after the charge processed
 *  -- not refusing it. Only a definite refusal (a 4xx answer) may be
 *  reported as "nothing was charged"; everything else must not invite a
 *  retry. */
function isAmbiguous(err: unknown): boolean {
  if (err instanceof TypeError) return true;
  const name = (err as { name?: unknown })?.name;
  if (name === "TimeoutError" || name === "AbortError") return true;
  const status = mindbodyHttpStatus(err);
  return status !== null && status >= 500;
}

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

type Method =
  | "storedcard"
  /** T93: a card typed at the counter for this sale. */
  | "typedcard"
  | "credit"
  | "cash"
  | "giftcard"
  | "comp"
  /** T226: the studio's Square Terminal, against a hold /api/reader/collect
   *  made (`reader: { attemptId }`). */
  | "reader";

/* T28: the methods a split leg may use. Comp is deliberately excluded --
 * a comp is the whole sale given away, armed by its own dialog in the
 * UI, and half-comping through a split would dodge that dialog; since
 * T79 a partial discount is the cart's, not a leg's. */
type SplitMethod = "storedcard" | "typedcard" | "credit" | "cash" | "giftcard";

interface SplitLeg {
  method: SplitMethod;
  amount: number;
  /** T83: a gift card leg's barcode id. Present for that method and
   *  refused on every other, so a number can never ride a leg that
   *  would not spend it. */
  giftCardNumber?: string;
  /** T93: a typed card leg's card. Present for that method and refused
   *  on every other, for the same reason a gift card number is. */
  typedCard?: TypedCard;
}

/**
 * T255: how many parts a split may have. T28 built exactly two; Pete
 * asked for a sale "split between multiple credit cards (including the
 * saved card), along with the other payment methods you can split between
 * today", which is the saved card, a typed card or more, and the account,
 * cash and a gift card beside them. Four covers every pairing of those a
 * counter is likely to see and keeps the line list on one screen. Every
 * method appears at most ONCE except a typed card, which is the only one
 * a customer can hold several of: there is one card on file, one account,
 * one cash drawer and (T83) one gift card held at a time.
 */
const MAX_SPLIT_LEGS = 4;

/** T79: which shape a 100% discount went out in. */
type DiscountShape = "lines" | "comp-payment";

/** Parse one untrusted split leg; a string return is the 400 reason. */
function parseSplitLeg(raw: unknown): SplitLeg | string {
  const method = (raw as { method?: unknown })?.method;
  if (
    method !== "storedcard" &&
    method !== "typedcard" &&
    method !== "credit" &&
    method !== "cash" &&
    method !== "giftcard"
  ) {
    return (
      "each split leg's method must be storedcard, typedcard, credit, " +
      "cash or giftcard"
    );
  }
  /* T83: the gift card's number belongs to its own leg, and nowhere
   * else. A number on a cash leg is a mistake, not something to
   * ignore. */
  const numberRaw = (raw as { number?: unknown })?.number;
  let giftCardNumber: string | undefined;
  if (method === "giftcard") {
    const parsed = parseGiftCardNumber(numberRaw);
    if (typeof parsed === "string") return parsed;
    giftCardNumber = parsed.number;
  } else if (numberRaw !== undefined) {
    return "only a giftcard leg carries a number";
  }
  /* T93: the typed card belongs to its own leg, and nowhere else. */
  const typedRaw = (raw as { typedCard?: unknown })?.typedCard;
  let typedCard: TypedCard | undefined;
  if (method === "typedcard") {
    const parsed = parseTypedCard(typedRaw);
    if (parsed.card === null) return parsed.error;
    typedCard = parsed.card;
  } else if (typedRaw !== undefined) {
    return "only a typedcard leg carries a typedCard";
  }
  const amount = (raw as { amount?: unknown })?.amount;
  if (
    typeof amount !== "number" ||
    !Number.isFinite(amount) ||
    amount <= 0
  ) {
    return "each split leg needs a positive amount";
  }
  /* Whole cents only: a sub-cent leg could never sum to a real total and
   * is a typo, not a tender. The epsilon absorbs float dust (10.05 * 100
   * is 1005.0000000000001 in a double) without admitting 10.005. */
  const cents = Math.round(amount * 100);
  if (Math.abs(amount * 100 - cents) > 1e-6) {
    return "split leg amounts must be whole cents";
  }
  /* Snap to the exact cent value: everything downstream -- the sum
   * check, the balance comparisons, and above all the
   * Payments entry sent to Mindbody -- must carry the validated cent
   * amount, never the raw float it arrived as (10.000000001 passes the
   * epsilon but is not a tender anyone typed). */
  return {
    method,
    amount: cents / 100,
    ...(giftCardNumber === undefined ? {} : { giftCardNumber }),
    ...(typedCard === undefined ? {} : { typedCard }),
  };
}

/**
 * T241: the `displayCard` reference on a checkout body, or null when it
 * has none, or the 400 reason. Only on the single-method `typedcard`
 * shape, and never beside a `typedCard` the browser typed itself: a
 * student's card pays the whole sale, and a request carrying two cards
 * is a mistake, not something to pick between.
 */
function readDisplayCardRef(
  payload: unknown,
):
  | { requestId: string; presenter: string; lastFour: string }
  | { error: string }
  | null {
  const body = (payload ?? {}) as Record<string, unknown>;
  const ref = body["displayCard"];
  if (ref === undefined || ref === null) return null;
  const requestId = (ref as { requestId?: unknown })?.requestId;
  if (typeof requestId !== "string" || requestId.trim() === "") {
    return { error: "displayCard needs the display request's id" };
  }
  if (body["method"] !== "typedcard" || body["split"] !== undefined) {
    return {
      error:
        "a card from the customer screen pays the whole sale, as method typedcard",
    };
  }
  if (body["typedCard"] !== undefined) {
    return {
      error: "send a typed card or a card from the customer screen, not both",
    };
  }
  const presenter = (ref as { presenter?: unknown })?.presenter;
  const lastFour = (ref as { lastFour?: unknown })?.lastFour;
  return {
    requestId: requestId.trim(),
    presenter: typeof presenter === "string" ? presenter : "",
    lastFour: typeof lastFour === "string" ? lastFour : "",
  };
}

/** T241 review: an answer that spent the customer's card says so, so the
 *  teacher's iPad takes the line off rather than offering a dead card. */
async function withDisplayCardSpent(res: Response): Promise<Response> {
  const body = await res.clone().json().catch(() => null);
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    return res;
  }
  return NextResponse.json(
    { ...body, displayCardSpent: true },
    { status: res.status },
  );
}

export async function POST(request: Request) {
  const denied = requireSession(request);
  if (denied) return denied;
  /* T50: no staff session, no write. Before the body is read, so a
   * signed-out iPad hears only the 401 and never a validation detail
   * or a Mindbody read made on its behalf. */
  const staff = await requireActor(request);
  if (staff.denied) return staff.denied;
  const { session } = staff;
  let payload: any;
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid JSON body" }, { status: 400 });
  }

  /* T113: the one new gate, and everything below it is unchanged. The
   * tap's own key decides whether this is a fresh tap or the same tap
   * arriving twice; a key already answered replays that answer and sends
   * nothing to Mindbody. It sits after the two session checks, so an
   * unauthenticated request can neither read the store nor put a key in
   * it, and before every validation and every Mindbody call, so a replay
   * costs nothing at all. See src/lib/idemstore.ts. */
  const idemGate = await beginIdempotent(
    request,
    payload,
    String(session.staffId),
  );
  if (idemGate.replay !== null) return idemGate.replay;

  /* T274: a NEW tap (a replayed key returned above and gets no row) opens
   * its sale_log row here, before any hold, PIN or Mindbody call, and
   * every way out below passes through `gate.record` or
   * `gate.recordThrow`, which close it with exactly what the iPad is told.
   * The close is not awaited: the write chain keeps its order, and a slow
   * database must not hold the answer. See src/lib/salelog.ts. */
  const saleLog = await startSaleLog({
    route: "/api/checkout",
    request,
    staffId: session.staffId,
    staffName: session.name,
    clientIds: chargeClientIds(payload),
    summary: summarizeCheckoutRequest(payload),
  });
  const gate: typeof idemGate = {
    replay: null,
    record: async (res) => {
      const out = await idemGate.record(res);
      void saleLog.finish(out);
      return out;
    },
    recordThrow: (err) => {
      const out = idemGate.recordThrow(err);
      void saleLog.finish(out);
      return out;
    },
  };

  /* T253 (and its review): a charge for any client on this ticket that
   * is still in flight, or that may have moved money and no teacher has
   * acknowledged, holds every NEW charge for them. Asked AFTER the gate,
   * so a key it already knows (the same tap again) replays its first
   * answer verbatim, and the refusal is RECORDED against this key, so a
   * delayed duplicate of a refused tap arriving after Understood replays
   * the refusal instead of charging. Before any PIN, approval, display
   * card or Mindbody call. A charge that passes writes a `pending` hold
   * for each of its clients AHEAD of running (claimCharge), so a second
   * iPad or a relaunched app cannot charge them while this one is still
   * waiting on Mindbody; every way out of here below settles it. The
   * house client is never held: a walk-in ticket that ends unknown leaves
   * a studio-wide notice instead. See src/lib/chargehold.ts. */
  const walkinTicket = isWalkinTicket(payload);
  const claim = await claimCharge({
    clientIds: chargeClientIds(payload),
    walkin: walkinTicket,
    staffId: String(session.staffId),
    route: "/api/checkout",
  });
  if ("refused" in claim) {
    const holds = claim.refused;
    console.warn(
      `[charge-hold] refused a charge: client(s) ${holds
        .map((h) => h.clientId)
        .join(",")} held by ${holds.map((h) => `${h.id}(${h.kind})`).join(",")} staff=${session.staffId}`,
    );
    return gate.record(
      NextResponse.json(
        { error: heldSentence(holds), reason: "held", stage: "held", holds },
        { status: 409 },
      ),
    );
  }
  const ticket = claim.ticket;
  /* What this charge has been settled as so far: "open" until the
   * checkout answered, then its kind (null is definite). */
  let settledAs: SettledKind | null | "open" = "open";
  const settle = async (
    kind: SettledKind | null,
    message: unknown,
    saleId: unknown,
  ) => {
    settledAs = kind;
    return settleCharge(ticket, { kind, message, saleId });
  };
  try {
    /* T241: a card the STUDENT typed on the customer iPad. The browser
     * sends only the display request's id (`displayCard: { requestId }`);
     * the card itself is taken here from the server's memory, BELOW the
     * idempotency gate (so a replay never touches it) and claimed for this
     * one checkout, which must come from the teacher and the tab whose
     * ticket the student typed it on (T241 review), then spent once it has
     * answered, unless the answer is a refusal that provably asked
     * Mindbody to write nothing. From here on it is a typed card like T93's, through the same `typedCard` path, under the
     * teacher's token: dry run, the write guard, T75, T103 and T240's
     * tender binding apply unchanged (the method is still `typedcard`). */
    const displayRef = readDisplayCardRef(payload);
    if (displayRef !== null && "error" in displayRef) {
      await settle(null, null, null);
      return await gate.record(
        NextResponse.json({ error: displayRef.error }, { status: 400 }),
      );
    }
    const displayCard = displayRef;
    let charged = payload;
    if (displayCard !== null) {
      /* Second review (D): a ticket this process closed (cancelled,
       * refused, retired, expired) takes its card with it, whatever race
       * its drop lost. */
      const dclaim = displayRequestClosed(displayCard.requestId)
        ? ({ ok: false, error: DISPLAY_CARD_GONE, code: "gone" } as const)
        : claimDisplayCard(displayCard.requestId, {
            clientId:
              typeof payload?.clientId === "string" ? payload.clientId : "",
            staffId: String(session.staffId),
            presenter: displayCard.presenter,
            lastFour: displayCard.lastFour,
          });
      if (!dclaim.ok) {
        await settle(null, null, null);
        return await gate.record(
          NextResponse.json(
            { error: dclaim.error, reason: "displaycard", card: dclaim.code },
            { status: 409 },
          ),
        );
      }
      /* Third review: the ticket takes no pick and no new card while this
       * charge runs, nor after it, until the teacher's iPad offers again. */
      closeTicketOffer(displayCard.requestId);
      const { displayCard: _ref, ...rest } = payload;
      charged = { ...rest, typedCard: dclaim.card };
    }
    /* T220: what the rehearsal took off for a promotion code, filled in
     * by runCheckout and added to the answer of a sale that stands. */
    const promo: { applied: PromotionOutcome | null } = { applied: null };
    let ran: Response;
    let writes = 0;
    try {
      const traced = await traceMindbody(() =>
        runCheckout(request, session, charged, promo),
      );
      ran = traced.value;
      writes = traced.writes;
    } catch (err) {
      if (displayCard !== null) settleDisplayCard(displayCard.requestId, true);
      throw err;
    }
    /* T226: a card reader sale that did NOT stand, for any reason the
     * reader branch never saw (a dry run or a refusal before the method
     * dispatch, an approval, a PIN), releases its hold here, at the one
     * exit. Only a hold still `authorized` is touched: one that was never
     * approved stays with the reader, and one a sale claimed is the
     * branch's to settle. */
    if (
      payload?.method === "reader" &&
      typeof payload?.reader?.attemptId === "string"
    ) {
      ran = await releaseUnsoldHold(ran, payload.reader.attemptId);
    }
    /* T253: the pending holds become what this answer leaves: cleared on
     * a definite answer, held on one that may have moved money, and the
     * answer names the holds it left, so the iPad that tapped can
     * acknowledge exactly those. Inside T113's record, so a replay
     * carries them too. */
    const out = await outcomeOf(ran);
    const left = await settle(
      out.kind,
      out.body?.error ??
        (out.kind !== null ? "The charge did not say what happened." : null),
      out.body?.saleId ?? null,
    );
    ran = withHolds(ran, left, out.body);
    /* T241 review: spent by every answer that asked Mindbody to write
     * anything (sent, suppressed or refused alike: a rehearsal is a POST
     * too), and kept only for a refusal that provably asked nothing, our
     * own validation turning the request away. The answer says which, so
     * the teacher's iPad can let go of a spent card's line. */
    let spent = false;
    if (displayCard !== null) {
      spent = !(ran.status >= 400 && writes === 0);
      settleDisplayCard(displayCard.requestId, spent);
    }
    const answered = await withPromotion(
      spent ? await withDisplayCardSpent(ran) : ran,
      promo.applied,
    );
    /* T219: a sold pass that comes with a place in a course or a class
     * books that place, here, at the one point every charge path passes
     * through, and INSIDE the record, so a request arriving twice
     * replays the first answer, places included, and books nobody
     * twice. It reads only an answer that is a sale which stands, and
     * it never turns one into an error. See src/lib/enrolonpurchase.ts. */
    const rules = (await currentShelfConfig().catch(() => null))?.config
      .enrolments ?? [];
    return await gate.record(
      await enrolAfterCheckout(answered, payload, session, rules),
    );
  } catch (err) {
    /* T253 review (5): a throw anywhere after the claim (the checkout,
     * or withPromotion, the display card, the enrolment or the record
     * after it) answers 502 ambiguous, so the pending holds become
     * ambiguous holds too, even over a definite answer settled above:
     * the teacher is about to read "may or may not have gone through". */
    if (settledAs === "open" || settledAs === null) {
      await settle(
        "ambiguous",
        "The checkout stopped before it could say what happened.",
        null,
      ).catch(() => undefined);
    }
    return gate.recordThrow(err);
  }
}

/** T226: see the call in POST. Answers the response, with
 *  `readerReleased: true` added when it released a hold. */
async function releaseUnsoldHold(res: Response, attemptId: string): Promise<Response> {
  const body = await res.clone().json().catch(() => null);
  if (res.status === 200 && body?.ok === true) return res;
  const row = await findReaderPayment(attemptId);
  if (row === null || row === "unavailable" || row.state !== "authorized") return res;
  const after = await cancelAttempt(
    attemptId,
    "The sale did not go through, so the card was not charged.",
  );
  console.log(`[reader] ${attemptId} released at the exit: now ${after?.state ?? "unknown"}`);
  if (body === null || typeof body !== "object") return res;
  const headers = new Headers(res.headers);
  headers.delete("content-length");
  headers.set("content-type", "application/json");
  return new NextResponse(JSON.stringify({ ...body, readerReleased: true }), {
    status: res.status,
    headers,
  });
}

/**
 * T253: every client a charge is for: the payer and each T90 recipient.
 * Read off the raw body, before any validation, because the hold check
 * runs first. The house client is dropped by `claimCharge`: a blocking
 * hold on it would stop every walk-in sale in the studio.
 */
function chargeClientIds(payload: any): string[] {
  const ids = new Set<string>();
  const payer = typeof payload?.clientId === "string" ? payload.clientId.trim() : "";
  if (payer !== "") ids.add(payer);
  if (Array.isArray(payload?.items)) {
    for (const line of payload.items) {
      const id =
        typeof line?.forClientId === "string" ? line.forClientId.trim() : "";
      if (id !== "") ids.add(id);
    }
  }
  return [...ids];
}

/** T253 review (4): a ticket that rides the house client: no client id
 *  sent (the route charges it to POS_HOUSE_CLIENT_ID), or the house
 *  client's own id. Decided here, never by a flag the browser sends. */
function isWalkinTicket(payload: any): boolean {
  const payer = typeof payload?.clientId === "string" ? payload.clientId.trim() : "";
  const house = houseClientId();
  return payer === "" || (house !== null && payer === house);
}

/** T253: the answer, with the holds it left named on it (`chargeHolds`,
 *  ids and clients only). Any other answer goes back untouched. */
function withHolds(res: Response, holds: ChargeHold[], body: any): Response {
  if (holds.length === 0 || body === null || typeof body !== "object") {
    return res;
  }
  const headers = new Headers(res.headers);
  headers.delete("content-length");
  headers.set("content-type", "application/json");
  return new NextResponse(
    JSON.stringify({
      ...body,
      chargeHolds: holds.map((h) => ({ id: h.id, clientId: h.clientId })),
    }),
    { status: res.status, headers },
  );
}

/**
 * T220: a sale that stands, sold with a promotion code, says so: the
 * answer gains `promotion: { code, discount }`, the discount being the
 * rehearsal's own DiscountTotal, which is what the screen's done block
 * names. Anything else (a refusal, a suppression, a partial, a sale
 * sold with no code) is returned exactly as it was.
 */
async function withPromotion(
  res: Response,
  applied: PromotionOutcome | null,
): Promise<Response> {
  if (applied === null || res.status !== 200) return res;
  const answer = await res.clone().json().catch(() => null);
  if (answer === null || answer.ok !== true || answer.suppressed) return res;
  console.log(
    `[promo] sold code=${applied.code} discount=${applied.discount ?? "?"} ` +
      `sale=${answer.saleId ?? "none"}`,
  );
  return NextResponse.json({
    ...answer,
    promotion: { code: applied.code, discount: applied.discount },
  });
}

/** The checkout itself: exactly what it was before T113, apart from
 *  taking its session and its already-parsed body as arguments. T220
 *  adds `promo`, where the rehearsal leaves what a code took off. */
async function runCheckout(
  request: Request,
  session: StaffSession,
  payload: any,
  promo: { applied: PromotionOutcome | null },
) {
  /* T259: account credit given at NO CHARGE, paid "Other", behind the
   * teacher's `credit`-purpose PIN and a reason. It stands alone on the
   * ticket and takes no tender, so it leaves here before the method,
   * cart, discount and approval checks below, none of which apply.
   * T203's customer approval in particular does NOT: nothing is charged
   * to the customer, so like "Check in free (comp)" it presents nothing
   * on the customer screen and asks for no approval. T113's key and
   * T253's hold were taken in POST above and apply unchanged; dry run and
   * the write guard apply inside. See src/lib/nochargecreditsale.ts. */
  if (ACCOUNT_CREDIT_ENABLED && asksNoChargeCredit(payload)) {
    return giveNoChargeCredit(session, payload ?? {});
  }

  /* T95: the gift card lines, read before the cart lines because they
   * change what an EMPTY cart means. A ticket holding only gift cards
   * has no Mindbody cart at all (a gift card is not a cart item; it
   * sells through /sale/purchasegiftcard), so `items` may legitimately
   * be absent, and parseCartLines refuses an empty array. Nothing about
   * a card's price or value is read from the browser: the product id is
   * all that travels, and the live list below prices it. */
  const giftParsed = parseGiftCardLines(payload?.giftCards);
  if (giftParsed.error !== null) {
    return NextResponse.json({ error: giftParsed.error }, { status: 400 });
  }
  const giftLines = giftParsed.lines;
  /* T256: an account credit ticket has no cart either. */
  const creditAsk = asksAccountCredit(payload);
  const rawItems: unknown = payload?.items;
  const cartLinesOmitted =
    (giftLines.length > 0 || creditAsk) &&
    (rawItems === undefined ||
      rawItems === null ||
      (Array.isArray(rawItems) && rawItems.length === 0));
  const parsed = cartLinesOmitted
    ? ({ items: [] as CartLine[], error: null } as const)
    : parseCartLines(rawItems);
  if (parsed.error !== null) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }
  const items = parsed.items;

  /* T28: an optional `split` -- two to four payment legs since T255, in
   * the teacher's order, charged in ONE checkoutshoppingcart call so
   * there is no seam between them. Mutually exclusive with `method`: a
   * request carrying both is refused rather than guessed at. */
  let split: SplitLeg[] | null = null;
  if (payload?.split !== undefined && payload?.split !== null) {
    if (payload?.method !== undefined) {
      return NextResponse.json(
        { error: "send method or split, not both" },
        { status: 400 },
      );
    }
    const legsRaw: unknown = payload.split?.legs;
    if (
      !Array.isArray(legsRaw) ||
      legsRaw.length < 2 ||
      legsRaw.length > MAX_SPLIT_LEGS
    ) {
      return NextResponse.json(
        { error: `split.legs must be two to ${MAX_SPLIT_LEGS} legs` },
        { status: 400 },
      );
    }
    const legs: SplitLeg[] = [];
    for (const raw of legsRaw) {
      const leg = parseSplitLeg(raw);
      if (typeof leg === "string") {
        return NextResponse.json({ error: leg }, { status: 400 });
      }
      legs.push(leg);
    }
    /* T255: every method once, except a typed card, which a customer can
     * hold several of. */
    const once = legs.filter((l) => l.method !== "typedcard");
    if (new Set(once.map((l) => l.method)).size !== once.length) {
      return NextResponse.json(
        {
          error:
            "a split may use each method once, except a typed card, " +
            "which may appear more than once",
        },
        { status: 400 },
      );
    }
    /* One card on file per client: two "keep" cards would be the second
     * replacing the first a moment later, which nobody asked for. */
    if (legs.filter((l) => l.typedCard?.keep === true).length > 1) {
      return NextResponse.json(
        { error: "only one typed card in a split can be kept on file" },
        { status: 400 },
      );
    }
    split = legs;
  }

  const method: unknown = payload?.method;
  if (
    split === null &&
    method !== "storedcard" &&
    method !== "typedcard" &&
    method !== "credit" &&
    method !== "cash" &&
    method !== "giftcard" &&
    method !== "comp" &&
    method !== "reader"
  ) {
    return NextResponse.json(
      {
        error:
          "method must be storedcard, typedcard, credit, cash, giftcard, " +
          "comp or reader",
      },
      { status: 400 },
    );
  }

  /* T226: the card reader sells only what /api/reader/collect would hold:
   * one cart, no override, gift card, account credit, typed card,
   * overdraft or line for someone else (a discount is allowed since
   * T286, checked below exactly as for any tender). Refused here, before
   * anything else is read and before any PIN is spent, with the switch
   * and the hold's own id checked at the charge. */
  let readerAttemptId: string | null = null;
  if (method === "reader") {
    const unsupported: [unknown, string][] = [
      [payload?.giftCards, "A gift card"],
      [payload?.accountCredit, "Account credit"],
      [payload?.override, "An override"],
      [payload?.typedCard ?? payload?.displayCard, "A typed card"],
      [payload?.overdraftToken, "An account overdraft"],
    ];
    for (const [v, what] of unsupported) {
      if (v !== undefined && v !== null) {
        return NextResponse.json(
          { error: `${what} is not on the card reader yet. Nothing was charged.`, reason: "unsupported" },
          { status: 409 },
        );
      }
    }
    if (
      Array.isArray(payload?.items) &&
      payload.items.some(
        (l: any) => typeof l?.forClientId === "string" && l.forClientId.trim() !== "",
      )
    ) {
      return NextResponse.json(
        { error: "A line for someone else is not on the card reader yet. Nothing was charged.", reason: "unsupported" },
        { status: 409 },
      );
    }
    const id = (payload?.reader as { attemptId?: unknown } | undefined)?.attemptId;
    if (typeof id !== "string" || !/^[0-9a-f-]{36}$/.test(id)) {
      return NextResponse.json(
        { error: "reader.attemptId is required with method reader" },
        { status: 400 },
      );
    }
    if (!(await cardReaderEnabled()).on) {
      return NextResponse.json(
        { error: READER_OFF_SENTENCE, reason: "reader-off" },
        { status: 403 },
      );
    }
    readerAttemptId = id;
  } else if (payload?.reader !== undefined) {
    return NextResponse.json(
      { error: "reader applies only to method reader" },
      { status: 400 },
    );
  }

  /* T83: the gift card's number on the single-method shape, validated
   * before anything else is read. It is a bearer secret: from here it
   * reaches the Payments entry and nothing else, and only
   * giftCardLastFour() of it is ever answered. */
  const giftCardRaw: unknown = (payload?.giftCard as { number?: unknown })
    ?.number;
  let giftCardNumber: string | null = null;
  if (method === "giftcard") {
    const parsed = parseGiftCardNumber(giftCardRaw);
    if (typeof parsed === "string") {
      return NextResponse.json({ error: parsed }, { status: 400 });
    }
    giftCardNumber = parsed.number;
  } else if (payload?.giftCard !== undefined) {
    return NextResponse.json(
      { error: "giftCard applies only to method giftcard" },
      { status: 400 },
    );
  }

  /* T93: the typed card on the single-method shape, validated by the same
   * rule the modal greys its button with. Refused on every other method:
   * a card riding a request that would not charge it is a mistake, not
   * something to ignore. */
  let typedCard: TypedCard | null = null;
  if (method === "typedcard") {
    const parsed = parseTypedCard(payload?.typedCard);
    if (parsed.card === null) {
      return NextResponse.json({ error: parsed.error }, { status: 400 });
    }
    typedCard = parsed.card;
  } else if (payload?.typedCard !== undefined) {
    return NextResponse.json(
      { error: "typedCard applies only to method typedcard" },
      { status: 400 },
    );
  }

  /* T256: an account credit ticket, refused in every shape it may not
   * take HERE, before the gift card shapes, the override, the approval,
   * the discount and every token, so nothing it could never be sold in
   * costs a PIN or a metered call. A client is required, and never the
   * house client: credit on the walk-in account belongs to nobody. */
  let creditAmount: number | null = null;
  if (creditAsk && !ACCOUNT_CREDIT_ENABLED) {
    return NextResponse.json(
      {
        error:
          "Adding account credit is not switched on yet. Nothing was charged.",
        stage: "method",
      },
      { status: 409 },
    );
  }
  if (creditAsk) {
    const shape = creditShapeRefusal(payload ?? {});
    if (shape !== null) {
      return NextResponse.json({ error: shape, stage: "method" }, { status: 409 });
    }
    const parsedCredit = parseAccountCredit(payload.accountCredit);
    if ("error" in parsedCredit) {
      return NextResponse.json({ error: parsedCredit.error }, { status: 400 });
    }
    const payer =
      typeof payload?.clientId === "string" ? payload.clientId.trim() : "";
    const house = houseClientId();
    if (payer === "" || (house !== null && payer === house)) {
      return NextResponse.json(
        {
          error:
            payer === ""
              ? "Account credit goes on a client's account. Attach the " +
                "client first. Nothing was charged."
              : "The walk-in account is nobody's, so it holds no credit. " +
                "Attach the client the credit is for. Nothing was charged.",
          stage: "method",
        },
        { status: 409 },
      );
    }
    creditAmount = parsedCredit.amount;
  }

  /* ==================================================================
   * T95: the shapes a gift card ticket will not be sold in.
   *
   * Up here, ahead of the generic checks, because those would refuse the
   * same requests for the wrong reason: a split's card leg would be
   * refused for having no client, and a discount would be refused for
   * having no subtotal to take it off. Both are true and neither is what
   * a teacher needs to read. Nothing below costs a Mindbody call; the
   * selling itself is further down, after the cart's own validation.
   * ================================================================== */
  if (giftLines.length > 0) {
    const refuse = (error: string) =>
      NextResponse.json({ error, stage: "method" }, { status: 409 });
    if (items.some((line) => line.forClientId != null)) {
      return refuse(
        "A gift card and a line bought for another client cannot be on one " +
          "ticket. The card is a bearer instrument and belongs to whoever " +
          "holds it, so sell it on its own. Nothing was charged.",
      );
    }
    if (split !== null) {
      return refuse(
        "A gift card purchase takes one form of payment. Remove a part of " +
          "the split, or sell the card on its own. Nothing was charged.",
      );
    }
    /* T102 (Pete: "a gift card should be able to be discounted. The app
     * prohibits it rn.", and on refusing the custom amount card by
     * construction: "NO. the gift card can be discounted regardless.
     * Mindbody UI lets you do that."). So a discount IS offered on every
     * gift card, fixed and custom alike, with the teacher's PIN exactly
     * as T79 asks for it. The only thing standing between a discount and
     * a card worth less than the ticket promised is the rehearsal, and it
     * fires on what Mindbody ANSWERS rather than on a rule of ours: see
     * the Value assertion further down.
     *
     * A discount that takes the whole ticket is still refused: a card
     * comped to nothing is a bearer instrument handed over for free,
     * which is not a comp and is not something Pete asked for. Refused
     * HERE because the generic "a gift card is paid for with cash, a card
     * on file, or account credit" below is true and is not what a teacher
     * needs to read. */
    if (method === "comp") {
      return refuse(
        "A gift card cannot be comped: a card given away for nothing is " +
          "still worth its face value to whoever holds it. Discount part " +
          "of the ticket instead. Nothing was charged.",
      );
    }
    if (method === "giftcard") {
      return refuse(
        "A gift card cannot buy a gift card. Take cash or a card. Nothing " +
          "was charged.",
      );
    }
    /* T108 (Pete: "Account credit for gift cards should be allowed.").
     * T95 refused it for want of knowing: "whether Mindbody allows it has
     * not been established". It is established now. A live `Test: true`
     * probe on 2026-09-17 paid the editable custom-amount product (282)
     * with `{ type: "DebitAccount", amount }` and Mindbody answered
     * `Value` and `AmountPaid` equal to the amount, at $37.00 and at
     * $63.50. So account credit is a tender for a gift card like cash and
     * a card on file, and the balance check further down is the same one
     * every other credit charge gets.
     *
     * What stays refused is charging an account PAST its balance to buy
     * one. T94's "Charge full amount" knowingly leaves a negative balance
     * on a teacher's PIN; spending money a client does not have in order
     * to create a bearer instrument is cash extraction rather than a
     * purchase, and it is the one shape of this a studio would not want a
     * teacher to be able to do alone. Pete asked for account credit, not
     * for an overdraft into a gift card, so THIS LINE IS THE
     * COORDINATOR'S CALL AND NOT PETE'S INSTRUCTION: it is two refusals,
     * here and in the screen's tender reason, and lifting it is deleting
     * both.
     *
     * Refused here, in the shapes block, because the token is verified at
     * line ~720 and SPENT at ~1032: a refusal that came later would cost
     * a teacher their one-shot authorization on a ticket that could never
     * have been charged. Nothing above has called Mindbody. */
    if (method === "credit" && payload?.overdraftToken !== undefined) {
      return refuse(
        "An account cannot be charged past its balance to buy a gift card: " +
          "a card bought with money that is not on the account is still " +
          "worth its face value to whoever holds it. Take cash or a card " +
          "for the card, or sell the card on its own and spend the account " +
          "on the rest of the ticket. Nothing was charged.",
      );
    }
    if (
      method !== "cash" &&
      method !== "storedcard" &&
      method !== "credit"
    ) {
      return refuse(
        "A gift card is paid for with cash, a card on file, or account " +
          "credit. Nothing was charged.",
      );
    }
  }

  /**
   * T112: the override, read and VERIFIED before any Mindbody call and
   * before the discount, because everything it can do is refused without
   * a good token and a refusal that costs a metered call is a refusal
   * that could have been free.
   */
  const overrideRaw: unknown = payload?.override;
  let override: OverrideAsk | null = null;
  let overrideTeacher: TeacherIdentity | null = null;
  if (overrideRaw !== undefined && overrideRaw !== null) {
    const asked = parseOverride(overrideRaw);
    if (typeof asked === "string") {
      return NextResponse.json({ error: asked }, { status: 400 });
    }
    override = asked;
    /* T94 review's rule: the token's own purpose and this teacher's own
     * id. A PIN typed to discount a sale or to overdraw an account does
     * not authorize this, and a token carried across a sign-out names
     * somebody who is not behind the tap. */
    overrideTeacher = verifyCompToken(override.token, OVERRIDE_PURPOSE);
    /* T306: any teacher's PIN, not only the signed-in one's. */
    if (overrideTeacher === null) {
      return NextResponse.json(
        {
          error: "Enter your PIN to override this pass.",
          reason: "teacher",
        },
        { status: 401 },
      );
    }
    /* One ticket, one cart, so that "which cart was overridden" is never
     * a guess. A gift card is its own /sale/purchasegiftcard call beside
     * the cart (T95) and a T90 line is its own cart under another
     * client's id, and an override that silently applied to all of them
     * would be a rail we could not describe. Refused in words, before
     * the token is spent, so nothing is lost by selling them separately.
     */
    if (giftLines.length > 0) {
      return NextResponse.json(
        {
          error:
            "Sell the overridden pass on its own ticket, without gift " +
            "cards on it. Nothing was charged and your PIN was not used.",
          stage: "method",
        },
        { status: 409 },
      );
    }
    if (items.some((line) => line.forClientId)) {
      return NextResponse.json(
        {
          error:
            "An overridden pass cannot share a ticket with a line bought " +
            "for someone else. Sell them one after the other. Nothing was " +
            "charged and your PIN was not used.",
          stage: "method",
        },
        { status: 409 },
      );
    }
    /* T112 review: an ATTEMPT must be about a pass that is actually on
     * this ticket. A substitution's own line is checked further down
     * (against the mapping, which is the only thing that says which line
     * that is), and this is the same check for the mode that has none:
     * without it an override envelope could ride on any ticket at all,
     * spending the teacher's PIN, running the rehearsal under their
     * token, and filing "<pass> sold past Mindbody's refusal" on a
     * client for a sale that never held the pass. A record that names a
     * sale nothing was overridden in is worse than no record. Refused
     * before the token is spent and before any Mindbody call. */
    if (
      override.mode === "attempt" &&
      !items.some(
        (line) =>
          line.type === "Service" &&
          String(line.metadataId) === override?.metadataId,
      )
    ) {
      return NextResponse.json(
        {
          error:
            "That pass is not on this ticket, so there is nothing to " +
            "override. Put it back on the ticket and try again. Nothing " +
            "was charged and your PIN was not used.",
          stage: "method",
        },
        { status: 409 },
      );
    }
  }

  /**
   * =================================================================
   * T203 (Phase 2.5 item 4): the customer's approval, when the studio
   * has asked for one.
   *
   * The setting is `customer_confirms_sale` in app_settings (with
   * POS_CUSTOMER_CONFIRMS_SALE as the no-database fallback), and this is
   * the ONLY place it is enforced: the browser's copy decides what the
   * sale screen draws and nothing else, so a browser that omits both
   * fields, or lies about the setting, is refused here.
   *
   * With the setting on, this charge must carry EITHER
   *
   *   `displayApprovalId`, naming a completed, unconsumed, unexpired
   *   `ticket`/`approve` request for THIS client whose recorded cart
   *   hash equals the hash of the cart being charged, OR
   *
   *   `approvalOverride: { token }`, the D1 override: the signed-in
   *   teacher's own PIN, minted with purpose "approve", spent once, and
   *   filed on the client with their name.
   *
   * Everything here is decided BEFORE any Mindbody call, beside the
   * override and the discount checks for the same reason: a refusal that
   * costs a metered call is a refusal that could have been free. Nothing
   * is optimistic and nothing auto-charges: approval is a precondition
   * the server checks, and the charge still goes out only on the
   * teacher's own Charge action.
   *
   * The approval is CONSUMED after the charge resolved (see
   * `recordApproval` below), never here: a refused charge must leave it
   * spendable for a retry of the same cart, and a consumed one can never
   * be spent twice.
   * ================================================================= */
  const confirmSetting = await customerConfirmsSale();
  /** The approval this charge is riding on, spent once the write
   *  resolved; null when the setting is off or a PIN stood in for it. */
  let approvalId: string | null = null;
  let approvalTeacher: TeacherIdentity | null = null;
  let approvalToken: string | null = null;
  if (confirmSetting.on) {
    const overrideAsk: unknown = payload?.approvalOverride;
    if (overrideAsk !== undefined && overrideAsk !== null) {
      const token = (overrideAsk as { token?: unknown })?.token;
      /* T94 review's rule, as T112 copies it: the token's own PURPOSE and
       * this teacher's own id. A PIN typed to discount a sale, to
       * overdraw an account or to override a pass does not approve one,
       * and a token carried across a sign-out names somebody who is not
       * behind the tap. */
      approvalTeacher =
        typeof token === "string"
          ? verifyCompToken(token, APPROVE_PURPOSE)
          : null;
      /* T306: any teacher's PIN, not only the signed-in one's. */
      if (approvalTeacher === null) {
        return NextResponse.json(
          {
            error: "Enter your PIN to approve this sale.",
            reason: "teacher",
          },
          { status: 401 },
        );
      }
      approvalToken = token as string;
    }
    if (approvalTeacher === null) {
      const askedId: unknown = payload?.displayApprovalId;
      const wanted =
        typeof askedId === "string" && askedId.trim().length > 0
          ? askedId.trim()
          : null;
      const payer =
        typeof payload?.clientId === "string" ? payload.clientId.trim() : "";
      const refuse = (error: string) =>
        NextResponse.json(
          { error, stage: "approval", reason: "approval" },
          { status: 409 },
        );
      if (wanted === null) {
        /* No approval and no PIN. Which sentence depends on whether
         * there was a screen to approve on at all: a teacher whose
         * display is dark needs to be told the way OUT of this, not told
         * again that nobody tapped Approve. */
        const screen = await displayState();
        return refuse(
          screen.paired && screen.connected
            ? "The customer has not approved this sale on the customer screen."
            : "The customer screen is not connected, so the sale needs your PIN.",
        );
      }
      const held = await loadRequest(wanted);
      /* T208 review: SPENT is tested first, and on its own. A consumed
       * request carries no result (T204's review nulls it with the
       * `consumed_at`, so the row keeps nothing about the customer), so
       * the `approved !== true` test below would have swallowed every
       * re-used approval into the generic sentence. "Already used on a
       * sale" is the one a teacher can act on: ask them again, rather
       * than wonder whether the screen registered the tap. It is a
       * refusal either way and nothing is charged. */
      if (
        held !== null &&
        isApproveTicket(held.kind, held.payload) &&
        held.consumedAt !== null
      ) {
        return refuse(
          "That approval has already been used on a sale. Ask the customer " +
            "again.",
        );
      }
      if (
        held === null ||
        !isApproveTicket(held.kind, held.payload) ||
        held.status !== "completed" ||
        held.result?.approved !== true ||
        Date.now() >= held.expiresAt
      ) {
        return refuse(
          "The customer has not approved this sale on the customer screen.",
        );
      }
      if (String(held.private.clientId ?? "") !== payer) {
        return refuse(
          "That approval was for a different customer. Ask them again.",
        );
      }
      /* T240: an approval that NAMED the tender binds it. The hash is
       * this body's own `method` or `split`, so a teacher who switched
       * from the account to the card after the student approved
       * "Account balance" is asked again rather than charged on it. An
       * approval presented without a tender (a page from before T240)
       * is checked exactly as it always was. */
      const tenderBound = held.private.tenderBound === true;
      if (
        String(held.private.cartSha256 ?? "") !==
        cartSha256(payload, { tender: tenderBound })
      ) {
        return refuse(
          tenderBound
            ? "The ticket or the payment changed after the customer approved " +
                "it. Ask them again."
            : "The ticket changed after the customer approved it. Ask them again.",
        );
      }
      approvalId = held.id;
    }
  }

  /* T79: the discount, checked before the token, the reason and the
   * client, and before any Mindbody call. A package-bearing cart is
   * refused (Mindbody ignores DiscountAmount on a package, so the sale
   * would silently discount less than the screen said); the bounds are
   * parseDiscount's, against the lines' own pre-tax subtotal. */
  const discountRaw: unknown = payload?.discount;
  let discount: Discount | null = null;
  if (discountRaw !== undefined && discountRaw !== null) {
    const refusal = discountRefusal(items);
    if (refusal !== null) {
      return NextResponse.json({ error: refusal }, { status: 400 });
    }
    /* T102: on a ticket holding gift cards the subtotal is not known
     * here. A card's price comes from the LIVE product list, read
     * further down, so the SHAPE is validated now against a bound that
     * cannot bite and the bound itself is checked there, by this same
     * validator and in the same words, against the whole ticket. */
    const d = parseDiscount(
      discountRaw,
      giftLines.length > 0 ? Number.MAX_SAFE_INTEGER : subtotalCents(items),
    );
    if (typeof d === "string") {
      return NextResponse.json({ error: d }, { status: 400 });
    }
    discount = d;
  }
  /* T112: a substitution IS a discount, computed below from the live
   * catalog. A second one from the browser would have to be merged with
   * it into the one whole-cart figure Mindbody's cart takes, and the
   * merge is exactly the arithmetic nobody should be doing at a counter.
   * Take the discount off, or sell the substitute on its own ticket. */
  if (override?.mode === "substitute" && discount !== null) {
    return NextResponse.json(
      {
        error:
          "A substituted pass is already discounted to the refused pass's " +
          "price, so this ticket cannot take another discount. Take the " +
          "discount off, or sell the substitute on its own. Nothing was " +
          "charged and your PIN was not used.",
        stage: "method",
      },
      { status: 409 },
    );
  }
  /* T297: a card processing fee line is the card fee and nothing else.
   * It is sold only on a plain one-cart ticket paid by ONE card (on file,
   * typed, or the reader), with no discount, override, gift card, account
   * credit or line for someone else, and only when the server's own rule
   * is on and the line counts tax-exempt cents (T302: /api/catalog serves
   * the fee as a $0.01 unit, and src/lib/sale.ts sends Mindbody the one
   * product priced at exactly that many cents). Refused
   * here, before any Mindbody call, in words; the quantity is checked
   * against Mindbody's own total after the rehearsal. */
  const feeRule = cardFeeEnv();
  const feeLines = items.filter(
    (l) => l.type === "Product" && feeRule !== null && String(l.metadataId) === feeRule.productId,
  );
  if (feeLines.length > 0) {
    const feeWhy =
      feeLines.length > 1
        ? "the fee is on the ticket twice"
        : feeLines.some((l) => Math.round(l.price * 100) !== 1 || !l.taxExempt)
          ? "the fee line is not counted in tax-exempt cents"
          : split !== null
            ? "a split payment does not carry the fee"
            : typeof method !== "string" || !(CARD_FEE_METHODS as readonly string[]).includes(method)
              ? "only a card payment carries the fee"
              : discount !== null || override !== null
                ? "a discounted ticket does not carry the fee"
                : giftLines.length > 0 || creditAsk
                  ? "a gift card or account credit ticket does not carry the fee"
                  : items.some((l) => l.forClientId)
                    ? "a ticket with a line for someone else does not carry the fee"
                    : null;
    if (feeWhy !== null) {
      return NextResponse.json(
        {
          error: `The card processing fee cannot go on this sale: ${feeWhy}. Take the fee off and charge again. Nothing was charged.`,
          stage: "method",
          reason: "cardfee",
        },
        { status: 409 },
      );
    }
  }
  /* T102: `full` is the CART's 100% case, the one that sends method comp
   * and no tender. A gift card ticket never reaches it: method comp is
   * refused above, and the gift card block below refuses any discount
   * that leaves a part of the ticket with nothing to pay. */
  const full =
    giftLines.length === 0 &&
    discount !== null &&
    isFullDiscount(items, discount);
  /* Method comp IS the 100% discount: nothing else may use it, and a
   * discount that leaves something to pay needs a tender. */
  if (method === "comp" && !full) {
    return NextResponse.json(
      {
        error:
          discount === null
            ? "a comp needs a discount covering the entire sale " +
              "(discount: { mode: \"percent\", value: 100 })"
            : "the discount leaves something to pay; choose how they are paying",
      },
      { status: 400 },
    );
  }
  if (method !== "comp" && full) {
    return NextResponse.json(
      {
        error:
          "the discount covers the entire sale, so there is nothing to " +
          "pay; send method comp",
      },
      { status: 400 },
    );
  }

  /* T220: the promotion code, read and refused in its impossible shapes
   * HERE, beside the discount and the override and for their reason: a
   * refusal that costs a metered call, or a teacher's PIN, is a refusal
   * that could have been free. Nothing above this has called Mindbody or
   * spent a token. */
  const promoParsed = parsePromotionCode(payload?.promotionCode);
  if ("error" in promoParsed) {
    return NextResponse.json({ error: promoParsed.error }, { status: 400 });
  }
  const promotionCode = promoParsed.code;
  if (promotionCode !== null) {
    const payerForPromo =
      typeof payload?.clientId === "string" ? payload.clientId.trim() : "";
    const refusal = promotionRefusal({
      discount: discount !== null,
      substitute: override?.mode === "substitute",
      otherClientLines: items.some(
        (line) => line.forClientId && line.forClientId !== payerForPromo,
      ),
      giftCards: giftLines.length > 0,
    });
    if (refusal !== null) {
      return NextResponse.json(
        { error: refusal, stage: "method", reason: "promotion" },
        { status: 409 },
      );
    }
  }
  /* T48: who is discounting. Checked FIRST, before the client, the
   * reason and the rehearsal: a discount with nobody's PIN behind it
   * costs no Mindbody call at all and is refused the same way with the
   * device lock on or off. Pete's live test had a real $2 comp go
   * through with teacher=none; this is the line that makes that
   * impossible. T79: every discount asks, not only a 100% one. */
  const teacherTokenRaw: unknown = payload?.teacherToken;
  if (discount === null && teacherTokenRaw !== undefined) {
    return NextResponse.json(
      { error: "teacherToken applies only to a discounted sale" },
      { status: 400 },
    );
  }
  let teacher: TeacherIdentity | null = null;
  /* T306: a client marked as a teacher or on trade takes their own
   * preset (30%) with no PIN. Decided HERE from our own table, never
   * from anything the browser says about the client, and only when no
   * token was sent: a token that came is checked as before. The record
   * names the teacher signed in. */
  let staffDiscountMark: Awaited<ReturnType<typeof staffDiscountWaivesPin>> = null;
  if (discount !== null && teacherTokenRaw === undefined) {
    staffDiscountMark = await staffDiscountWaivesPin({
      clientId: payload?.clientId,
      discount,
      reasonKind: (payload?.compReason as { kind?: unknown } | undefined)?.kind,
    });
    if (staffDiscountMark !== null) {
      teacher = { id: session.staffId, name: session.name };
    }
  }
  if (discount !== null && staffDiscountMark === null) {
    teacher =
      typeof teacherTokenRaw === "string"
        ? verifyCompToken(teacherTokenRaw, "comp")
        : null;
    /* T306 (Pete: "when a PIN is required, anyone's PIN should be able
     * to be used"): the token names whoever's PIN was typed, which need
     * not be the teacher signed in. T94 review's same-teacher check is
     * gone for that reason; the purpose, the ten minutes and the one
     * spend still hold. */
    if (teacher === null) {
      return NextResponse.json(
        { error: "Enter your PIN to discount this sale.", reason: "teacher" },
        { status: 401 },
      );
    }
  }
  /**
   * T94: an AUTHORIZED account overdraft (Pete: "Accounts should be able
   * to be charged even if there is insufficient balance ... This will
   * require the teacher's PIN to authorize"). `overdraftToken` is a
   * one-shot token from /api/teacher/verify, exactly as a discount's is,
   * and it is the ONLY thing that lets the credit check below pass an
   * amount above the live balance. Its own field rather than
   * `teacherToken`: a discounted sale can also overdraw the account, and
   * one one-shot token cannot answer for two authorizations.
   *
   * It applies to an account charge and nothing else, so a request that
   * carries one with no credit line is refused rather than ignored: a
   * token quietly dropped is a teacher's PIN spent on nothing.
   */
  const overdraftTokenRaw: unknown = payload?.overdraftToken;
  const creditAsked =
    method === "credit" ||
    (split !== null && split.some((l) => l.method === "credit"));
  if (overdraftTokenRaw !== undefined && !creditAsked) {
    return NextResponse.json(
      { error: "overdraftToken applies only to an account payment" },
      { status: 400 },
    );
  }
  /* T94 review: T90 refuses an account payment outright on a ticket
   * holding a line for another client, and no PIN moves that: the
   * balance belongs to the payer and v6 has no per-item payer. Refused
   * HERE, before the token is spent, so a refusal nothing could have
   * satisfied does not cost a teacher their one-shot authorization. */
  const payerRaw =
    typeof payload?.clientId === "string" ? payload.clientId.trim() : "";
  if (
    overdraftTokenRaw !== undefined &&
    items.some((line) => line.forClientId && line.forClientId !== payerRaw)
  ) {
    return NextResponse.json(
      {
        error:
          "The account balance pays only for the client on the sale. Take " +
          "cash, a card at the reader, or a gift card for lines bought " +
          "for someone else. Nothing was charged.",
        stage: "method",
      },
      { status: 409 },
    );
  }
  let overdraftTeacher: TeacherIdentity | null = null;
  if (overdraftTokenRaw !== undefined) {
    overdraftTeacher =
      typeof overdraftTokenRaw === "string"
        ? verifyCompToken(overdraftTokenRaw, "overdraft")
        : null;
    /* Its own purpose, signed in: a PIN typed to discount a sale is not
     * a PIN typed to overdraw an account, and separate request fields
     * are no separation while one token answers for both. And this
     * teacher's, for the reason the discount token's check gives. */
    /* T306: any teacher's PIN, not only the signed-in one's. */
    if (overdraftTeacher === null) {
      return NextResponse.json(
        {
          error: "Enter your PIN to charge past the account balance.",
          reason: "teacher",
        },
        { status: 401 },
      );
    }
  }

  const clientId =
    typeof payload?.clientId === "string" && payload.clientId.trim()
      ? payload.clientId.trim()
      : undefined;
  if ((method === "storedcard" || method === "credit") && !clientId) {
    return NextResponse.json(
      { error: `${method} needs a client attached to the sale` },
      { status: 400 },
    );
  }
  /* T53: the receipt decision, made once here from what the toggle said
   * and who the sale is for. Never for the house client (no clientId); a
   * non-boolean is false, never an error, because a receipt must not
   * stand between a teacher and a charge. T82: a comp receipts too, so
   * the discount is not read here at all. */
  const sendEmail =
    payload?.sendEmail === true &&
    clientId !== undefined &&
    /* T53 review: the house client attached BY NAME (it is a real
     * client, so search can find it) is still nobody's inbox. */
    clientId !== houseClientId();
  /* A client-bound leg needs the client it is bound to. T83 made this
   * conditional: cash and a gift card are both bearer tenders, so
   * "gift card $40 plus $9 cash" is a walk-in sale with nobody
   * attached, and it rides the house client exactly as a whole-sale
   * cash payment does. A storedcard or credit leg still refuses
   * without a client, before any Mindbody call. */
  const boundLeg =
    split === null
      ? null
      : (split.find((l) => l.method === "storedcard" || l.method === "credit") ??
        null);
  if (boundLeg !== null && !clientId) {
    return NextResponse.json(
      { error: `a ${boundLeg.method} leg needs a client attached to the sale` },
      { status: 400 },
    );
  }
  /* T93: the typed card, on the single shape or on a leg. T255: a split
   * may carry several typed cards, and at most one of them is kept (the
   * parse above refuses two). `typed` is the one being kept when there
   * is one, which is the only thing the check below reads it for. */
  const typedLegs =
    split === null ? [] : split.filter((l) => l.method === "typedcard");
  const typed =
    typedCard ??
    typedLegs.find((l) => l.typedCard?.keep === true)?.typedCard ??
    typedLegs[0]?.typedCard ??
    null;
  /* "and keep on file" needs somebody to keep it FOR. A walk-in sale
   * rides the house client, which is a catch-all record shared by every
   * anonymous sale, so a card kept on it belongs to nobody and would be
   * offered as "the card on file" to the next walk-in. Refused before any
   * Mindbody call, never silently downgraded to a charge-only: the
   * teacher chose "keep", and a request that cannot honour that must say
   * so rather than do half of it. */
  if (typed?.keep === true) {
    const house = houseClientId();
    if (!clientId || (house !== null && clientId === house)) {
      return NextResponse.json(
        {
          error:
            "Keeping a card on file needs a client attached to the sale. " +
            "Attach them, or use the card once. Nothing was charged.",
        },
        { status: 400 },
      );
    }
  }
  /* Mindbody requires a client on EVERY sale, pricing included (confirmed
   * live 2026-08-30). An anonymous cash/comp sale rides the configured
   * house client server-side -- the UI still says "nobody" -- and without
   * one it is refused here, before any Mindbody call, with the same
   * reason the disabled Charge button gave. During guarded testing
   * POS_WRITE_CLIENT_IDS must include this id or the write guard
   * suppresses every anonymous sale; see the T24 ticket notes. */
  /* T43: a discount needs its reason, and nothing else may carry one.
   * The check is before the house-client substitution and the
   * rehearsal so a reasonless discount costs no metered call. */
  const compReasonRaw: unknown = payload?.compReason;
  if (discount === null && compReasonRaw !== undefined) {
    return NextResponse.json(
      { error: "compReason applies only to a discounted sale" },
      { status: 400 },
    );
  }
  let compReason: CompReason | null = null;
  if (discount !== null) {
    /* T45: the reason is data. A kind from the closed list and the
     * detail within its bounds (required for trade and other, the kinds
     * that say nothing by themselves). */
    const raw =
      compReasonRaw && typeof compReasonRaw === "object"
        ? (compReasonRaw as Record<string, unknown>)
        : null;
    if (raw === null || !isCompKind(raw["kind"])) {
      return NextResponse.json(
        {
          error:
            "a discount needs a compReason with a kind of trade, damaged, " +
            "other, teacher or cleaner",
        },
        { status: 400 },
      );
    }
    const kind = raw["kind"];
    const detailRaw = raw["detail"];
    if (detailRaw !== undefined && typeof detailRaw !== "string") {
      return NextResponse.json(
        { error: "compReason.detail must be a string when present" },
        { status: 400 },
      );
    }
    const detail = typeof detailRaw === "string" ? detailRaw.trim() : "";
    if (detail.length > COMP_DETAIL_MAX) {
      return NextResponse.json(
        {
          error: `compReason.detail is at most ${COMP_DETAIL_MAX} characters`,
        },
        { status: 400 },
      );
    }
    if (compNeedsDetail(kind) && detail.length < COMP_DETAIL_MIN) {
      return NextResponse.json(
        {
          error:
            `a discount of kind ${kind} needs a detail of ${COMP_DETAIL_MIN} to ` +
            `${COMP_DETAIL_MAX} characters`,
        },
        { status: 400 },
      );
    }
    {
      const presetWhy = presetRefusal(kind, discount);
      if (presetWhy !== null) {
        return NextResponse.json({ error: presetWhy }, { status: 400 });
      }
    }
    if (raw["forStaffId"] !== undefined) {
      /* T79: the Teacher kind is gone with its staff id. */
      return NextResponse.json(
        { error: "compReason.forStaffId is no longer a field" },
        { status: 400 },
      );
    }
    compReason = { kind, detail };
  }
  /* The comp receipt's line list: OUR record of what was given away
   * (type, id, name, quantity, price), read off the validated items with
   * the names the browser sent alongside them. Never forwarded: the
   * Mindbody payload is built from `items` alone, exactly as before. */
  const compItems: CompReceiptItem[] = items.map((line, i) => {
    const rawName: unknown = Array.isArray(payload?.items)
      ? payload.items[i]?.name
      : undefined;
    return {
      type: line.type,
      id: String(line.metadataId),
      name:
        typeof rawName === "string" && rawName.trim()
          ? rawName.trim().slice(0, 120)
          : null,
      quantity: line.quantity,
      price: line.price,
    };
  });

  /** T48: whether the discount is the BROWSER's (and so has a comp token
   *  to spend for it) or T112's substitution, computed below. Captured
   *  before the injection, because the one-shot spend further down must
   *  not reach for a token that was never sent. */
  const browserDiscount = discount !== null;

  /**
   * T112: the substitution, priced. Pete: "if that doesn't work then we
   * can use the 'Returning Student 2-week unlimited' item and discount it
   * to be at the standard 2-week special price behind the scenes."
   *
   * Everything that decides what gets sold and for how much is read
   * HERE, from the stored mapping and the live catalog: which pass is the
   * substitute, what it costs today, what the refused pass costs today,
   * and so what the discount is. The browser names the REFUSED pass and
   * nothing else, so a browser cannot choose the product or the figure;
   * a request whose cart does not hold the substitute the mapping names
   * is refused rather than quietly discounted, which is what stops a
   * discount being applied to some other line by asking for it.
   *
   * The discount itself then rides T79's path exactly: parseDiscount's
   * own bound, spreadDiscount's spread, the rehearsal's strict
   * DiscountTotal check, the comp receipt and the log line. One
   * consequence, recorded rather than hidden: a whole-cart discount is
   * SPREAD over the cart's lines in proportion to their prices (T79),
   * so on a ticket holding other lines Mindbody files part of the
   * substitution's discount against them. The total charged and the
   * amount discounted are exact to the cent either way, and the note
   * filed on the client names both passes and both prices.
   */
  let substitution: ResolvedSubstitute | null = null;
  if (override?.mode === "substitute") {
    try {
      substitution = await resolveSubstitute(override.metadataId);
    } catch (err) {
      return NextResponse.json(
        {
          error:
            "Could not read the catalog to price the substitute pass: " +
            `${errMessage(err)} Nothing was charged and your PIN was not used.`,
          stage: "method",
        },
        { status: 502 },
      );
    }
    if (substitution === null) {
      return NextResponse.json(
        {
          error:
            "There is no substitute pass configured for that one, or the " +
            "catalog cannot price one today. Nothing was charged and your " +
            "PIN was not used.",
          stage: "method",
        },
        { status: 409 },
      );
    }
    const subLine = items.find(
      (line) =>
        line.type === "Service" &&
        String(line.metadataId) === substitution?.metadataId,
    );
    if (subLine === undefined) {
      return NextResponse.json(
        {
          error:
            `This ticket does not hold ${substitution.name}, which is the ` +
            "pass configured to stand in for the refused one. Nothing was " +
            "charged and your PIN was not used.",
          stage: "method",
        },
        { status: 409 },
      );
    }
    if (substitution.discount > 0) {
      /* T112 review: the check the browser's own discount gets at the top
       * of its branch, applied to this one too (as /api/price-cart
       * already does). Mindbody ignores DiscountAmount on a Package, so
       * the rehearsal's strict check would catch it a metered call later
       * and tell a teacher "this is a bug to report" about a ticket they
       * can simply split. Refused here instead, in T79's own words,
       * before the token is spent and before any Mindbody call. */
      const refusal = discountRefusal(items);
      if (refusal !== null) {
        return NextResponse.json(
          {
            error: `${refusal} Nothing was charged and your PIN was not used.`,
            stage: "method",
          },
          { status: 400 },
        );
      }
      /* Per UNIT times the quantity on the line, then through
       * parseDiscount so the bound and the whole-cents rule are T79's
       * and not a second copy of them. */
      const want = roundToCents(substitution.discount * subLine.quantity);
      const d = parseDiscount({ mode: "amount", value: want }, subtotalCents(items));
      if (typeof d === "string") {
        return NextResponse.json(
          {
            error:
              `The substitute's discount cannot be applied to this ticket: ${d}. ` +
              "Nothing was charged and your PIN was not used.",
            stage: "method",
          },
          { status: 409 },
        );
      }
      discount = d;
      /* The reason and the teacher are the override's own: the PIN that
       * authorized the substitution is the PIN behind its discount, and
       * the comp record names them exactly as T79's does. */
      compReason = override.reason;
      teacher = overrideTeacher;
    }
  }

  /* T92: the same rule the pricing route applies, at the last gate
   * before a client id is chosen. A Service or a Package with neither an
   * attached client nor a T90 recipient is refused in words and NEVER
   * filed under the house client: a pass sold onto the walk-in
   * placeholder is a pass nobody can use. Retail is untouched. */
  const orphanPass = passWithoutOwner(items, clientId);
  if (orphanPass !== null) {
    return NextResponse.json(
      { error: orphanPass, stage: "method" },
      { status: 400 },
    );
  }
  /**
   * T103: a gift card product id may never reach a cart line.
   *
   * Settled by two live comped sales on 2026-09-17. As a cart line the
   * editable custom-amount product prices at $0.00 (a cart prices from
   * the product's own SalePrice and that product has none), which hands
   * out a free card; a fixed product prices and discounts correctly and
   * then books the payment against nothing, because BOTH sales came back
   * holding no items at all. So the cart is not the route for a gift
   * card and `purchasegiftcard` is, which is also the only route that
   * can set the barcode a teacher writes on blank stock.
   *
   * Refused HERE, before any Mindbody call and before the teacher's
   * one-shot token is spent: this is the "catch it before the charge"
   * half of T103, and the basket assertion after the charge is only
   * ever the half that reports. The browser never builds such a line
   * (gift cards travel as `giftCards`, beside the cart), so this is the
   * rail for a request that did not come from it.
   *
   * A read that does not ANSWER refuses the ticket rather than waving it
   * through: a guard switched off by a failed read is not a guard. The
   * list is giftCardProducts' own two-minute cache, unrefreshed on
   * purpose (the gift card sale path in this same request reads it too,
   * and the alternative is a metered call on every sale to close a
   * window two minutes wide), and it carries every id the site listed,
   * including the ones the shelf drops.
   */
  if (items.length > 0) {
    let giftIds: Set<number>;
    try {
      giftIds = await giftCardProductIds();
    } catch (err) {
      return NextResponse.json(
        {
          error:
            "Could not check the ticket against the gift cards Mindbody " +
            `offers: ${errMessage(err)} Nothing was charged.`,
          stage: "method",
        },
        { status: 502 },
      );
    }
    const asCard = items.find(
      (line) =>
        (line.type === "Product" || line.type === "Service") &&
        giftIds.has(Number(line.metadataId)),
    );
    if (asCard !== undefined) {
      return NextResponse.json(
        {
          error:
            "That is a gift card, and a gift card is not a cart line: sold " +
            "that way Mindbody takes the money and issues no card. Sell it " +
            /* T104 review: from a Gift cards CELL. The box this named
               was T101's list, which T104 replaced with one cell per
               product in the grid, so the sentence was pointing a
               teacher at a screen that no longer exists. */
            "from a Gift cards cell, which sets the id to write on the " +
            "card. Nothing was charged.",
          stage: "method",
        },
        { status: 409 },
      );
    }
  }
  const saleClientId = clientId ?? houseClientId() ?? undefined;
  if (!saleClientId) {
    return NextResponse.json(
      {
        error:
          "Mindbody requires a client on every sale. Attach a client, or " +
          "set POS_HOUSE_CLIENT_ID to a house walk-in client for " +
          "anonymous counter sales. Nothing was charged.",
        stage: "method",
      },
      { status: 409 },
    );
  }
  /* Tendered cash is DISPLAY-ONLY arithmetic for the change line; the
   * spec gives Cash no tendered/change metadata to send, so it is
   * validated for sanity and then deliberately not forwarded. */
  const cashTendered: unknown = payload?.cashTendered;
  if (
    cashTendered !== undefined &&
    (typeof cashTendered !== "number" || !Number.isFinite(cashTendered) ||
      cashTendered < 0)
  ) {
    return NextResponse.json(
      { error: "cashTendered must be a non-negative number when present" },
      { status: 400 },
    );
  }
  /* In a split, a cash leg needs no tender math: the leg's amount IS
   * what is collected, so a tendered figure has no meaning here. */
  if (split !== null && cashTendered !== undefined) {
    return NextResponse.json(
      {
        error:
          "a split's cash leg records its leg amount; cashTendered does " +
          "not apply",
      },
      { status: 400 },
    );
  }

  /* T48: the teacher token is SPENT here, after every check above and
   * before the rehearsal, which is the first Mindbody call: a second
   * charge on the same token, however it got here, goes back to the PIN
   * step and costs no call. */
  if (
    browserDiscount &&
    staffDiscountMark === null &&
    !spendCompToken(teacherTokenRaw as string)
  ) {
    return NextResponse.json(
      { error: "Enter your PIN to discount this sale.", reason: "teacher" },
      { status: 401 },
    );
  }

  /* T112: the override's token, spent in the same place and for the same
   * reason. It is spent HERE, at the ticket that will be charged, and
   * deliberately NOT by /api/override-pass: that route reaches no cart,
   * so a pass Mindbody refused again must not cost the teacher their one
   * authorization. Whichever mode it authorized, it is spent once. */
  if (override !== null && !spendCompToken(override.token)) {
    return NextResponse.json(
      { error: "Enter your PIN to override this pass.", reason: "teacher" },
      { status: 401 },
    );
  }

  /* T203: and the approval override's token, one-shot in the same place
   * and for the same reason. A PIN that approved one sale does not
   * approve the next one. */
  if (approvalToken !== null && !spendCompToken(approvalToken)) {
    return NextResponse.json(
      { error: "Enter your PIN to approve this sale.", reason: "teacher" },
      { status: 401 },
    );
  }
  if (approvalToken !== null) {
    /* The screen is not waiting on anybody any more: the teacher approved
     * it themselves, and the PIN is spent (T203 review: after the spend,
     * so a checkout refused before this point leaves the customer's
     * Approve screen up). Only an APPROVE ticket comes down, so a waiver
     * or a sign-up somebody else put up is left alone, and a cancel never
     * fails a charge. */
    const held = currentRequest();
    if (
      held !== null &&
      held.status === "pending" &&
      isApproveTicket(held.kind, held.payload)
    ) {
      /* T241 third review: owner-checked like every other teacher cancel.
       * The approval this PIN stood in for is this tab's own; another
       * iPad's approval (and the card its student typed) is left alone. */
      await cancelRequest(Date.now(), {
        teacher: {
          presenter:
            typeof payload?.presenter === "string" ? payload.presenter : null,
        },
      }).catch(() => undefined);
    }
  }

  /**
   * T203: the approval, spent once the charge has resolved, and the
   * override's own record when a PIN stood in for it.
   *
   * SPENT AFTER, never before: a refused charge must leave the approval
   * usable for a retry of the SAME cart (a different cart hashes
   * differently and is refused), and a spent one can never be spent
   * twice. The claim is synchronous (`beginFinalisation`, T202's rule)
   * so two answers arriving together cannot both spend it. It runs after
   * the money moved and can never change that outcome: a consume that
   * fails is one log line.
   *
   * The PIN override is filed on the client the way T45/T62 file a
   * comp's reason, on a real sale for a named client, and its staff id
   * is in the log line either way.
   *
   * T203 review: built HERE, above every write path, and called from
   * each of them. The gift card ticket and the T90 ticket answer without
   * reaching `recordDiscount`, and an approval left unspent after a REAL
   * charge could carry a second charge of the same cart under a fresh
   * idempotency key. Idempotent, so a path may call it twice.
   */
  let approvalRecorded = false;
  const recordApproval = async (
    saleId: string | null,
    suppressed: boolean,
  ): Promise<Record<string, unknown>> => {
    if (approvalRecorded) return {};
    approvalRecorded = true;
    if (approvalId !== null) {
      if (beginFinalisation(approvalId)) {
        try {
          const spent = await consumeRequest(approvalId);
          if (spent === null) {
            console.warn(
              `[customer-confirms] approval ${approvalId} could not be ` +
                "spent after the charge; it will expire on its own",
            );
          }
        } finally {
          releaseFinalisation(approvalId);
        }
      }
      return { approvedOnDisplay: true };
    }
    if (approvalTeacher === null) return {};
    console.log(
      `[customer-confirms] override sale=${suppressed ? "suppressed" : (saleId ?? "unknown")} ` +
        `client=${clientId ?? "house"} ` +
        teacherLogTag(approvalTeacher),
    );
    let via: "formula" | "notes" | null = null;
    const house = houseClientId();
    const onHouse = clientId !== undefined && house !== null && clientId === house;
    if (onHouse) console.log(`[customer-confirms] note skipped: house client`);
    if (!suppressed && clientId !== undefined && !onHouse) {
      const filed = await fileFormulaNote({
        session,
        clientId,
        note: approvalOverrideLine(approvalTeacher.name, saleId),
        route: "/api/checkout approval-note",
        logTag: "[customer-confirms]",
      });
      via = filed.via;
    }
    return {
      approvalOverride: {
        teacher: approvalTeacher.name,
        noteVia: via,
      },
    };
  };

  /* T94: the overdraft token is spent in the same place and for the same
   * reason: a token is never reused across two checkouts, and a replayed
   * one costs no Mindbody call. It is spent whether or not the balance
   * turns out to need it, because it was entered for THIS sale: a token
   * left unspent because the balance had meanwhile covered the total
   * would still be a live authorization for the next one. */
  if (overdraftTeacher !== null && !spendCompToken(overdraftTokenRaw as string)) {
    return NextResponse.json(
      {
        error: "Enter your PIN to charge past the account balance.",
        reason: "teacher",
      },
      { status: 401 },
    );
  }

  /* T89 review: dry run can be the server's (POS_DRY_RUN) or this
   * browser's own (the pos_dry_run cookie), so the label asks
   * dryRunState() rather than reading the env flag. Reading isDryRun()
   * here labelled a cookie suppression "write-guard", which names the
   * wrong rail to whoever is looking at why a sale did not go out. */
  const suppressionKind = async () =>
    (await dryRunState()).on ? "dry-run" : "write-guard";

  /**
   * T83: what Mindbody says is on the gift card RIGHT NOW, and the
   * refusal when the tender asks for more than that. The browser's
   * "Check balance" answer is never the basis for the money decision,
   * for the same reason the card and the credit balance are re-read
   * here: it may be minutes old, and the same card may have been spent
   * at the counter in between. A READ, so a failure here charged
   * nothing. Answers null when the amount is good, else the response to
   * send.
   */
  const giftCardRefusal = async (
    number: string,
    amount: number,
    part: string,
  ): Promise<NextResponse | null> => {
    let balance: number;
    try {
      balance = await giftCardBalance(number);
    } catch (err) {
      return NextResponse.json(
        {
          error: `Could not read the gift card: ${errMessage(err)} Nothing was charged.`,
          stage: "method",
        },
        { status: 502 },
      );
    }
    if (balance <= 0) {
      return NextResponse.json(
        {
          error: "That gift card has nothing left on it. Nothing was charged.",
          stage: "method",
          giftCardBalance: balance,
        },
        { status: 409 },
      );
    }
    if (roundToCents(amount) > roundToCents(balance)) {
      return NextResponse.json(
        {
          error:
            `The gift card has ${balance.toFixed(2)} on it, which does not ` +
            `cover the ${amount.toFixed(2)} ${part}. Nothing was charged.`,
          stage: "method",
          giftCardBalance: balance,
        },
        { status: 409 },
      );
    }
    return null;
  };

  /**
   * T93: "and keep on file", AFTER a charge that stood.
   *
   * The checkout's own `saveInfo` key would store the card in the same
   * call, but T84 already has a proven store path -- one
   * `/client/updateclient` carrying ClientCreditCard, the same validation
   * and a read-back so the answer is Mindbody's card and not an echo --
   * and using it means the charge is settled BEFORE anything is stored:
   * a refused charge stores nothing, and a stored card never precedes a
   * charge. The order is the point.
   *
   * The cost is that the store can fail on its own after a charge that
   * succeeded, and that is reported rather than hidden: `cardKept: false`
   * with `cardKeptError` in words, which the screen renders as "Charged.
   * The card was not kept on file: ...". This can NEVER change the sale's
   * outcome: it throws nothing, and a dead staff token here is reported
   * as a store that failed, not as a sale that did not happen (the sale
   * did happen).
   *
   * Called only on a real success. `keep` was refused above for a
   * house-client cart, so clientId is a named client here.
   */
  const keepTypedCard = async (
    card: TypedCard,
  ): Promise<Record<string, unknown>> => {
    if (!card.keep || !clientId) return {};
    try {
      const run = await runAsActor(session, "/api/checkout keep-card", (actor) =>
        saveClientCard(
          clientId,
          {
            number: card.number,
            expMonth: card.expMonth,
            expYear: card.expYear,
            cardHolder: card.billingName,
            postalCode: card.postalCode,
          },
          actor,
        ),
      );
      if (run.result.suppressed) {
        return {
          cardKept: false,
          cardKeptError:
            run.result.suppressed === "dry-run"
              ? "dry run is on, so nothing was sent to Mindbody."
              : "the write guard allows only the clients listed in " +
                "POS_WRITE_CLIENT_IDS.",
        };
      }
      /* A failed read-back is not a failed save (T84 review): the card is
       * on file either way, so this is reported as kept. */
      return {
        cardKept: true,
        cardKeptLastFour: run.result.card?.lastFour ?? null,
      };
    } catch (err) {
      /* No card detail in this line: the exchange is in the call log with
       * the number redacted. */
      console.warn(
        `[card] charged, but keeping the typed card on client ${clientId} ` +
          `failed: ${errMessage(err)}`,
      );
      return { cardKept: false, cardKeptError: errMessage(err) };
    }
  };

  /* ==================================================================
   * T103: a payment with no purchased items is not a sale.
   *
   * Two live comped sales on 2026-09-17 came back with
   * `PurchasedItems: []`: Mindbody priced the line, applied the
   * discount, took the payment and sold nothing, and this route would
   * have answered a completed sale. So every cart checkout's answer is
   * now asserted against what was sent, line for line, by the id that
   * was sent and the quantity (src/lib/sale.ts assertBasket), and an
   * answer that does not hold the ticket is refused.
   *
   * This half can only ever REPORT: it runs on the answer to the real
   * charge, so by the time it fires Mindbody has the money. That is why
   * it is its own outcome rather than a generic failure. It says the
   * payment went through, names the sale so it can be found, files the
   * same sentence on the client the way T45/T62 file a comp's reason,
   * and offers no retry, because a retry here is a second charge (T24).
   * Everything that can be caught BEFORE the charge is caught before
   * it: the rehearsal, and the gift card line refusal above.
   * ================================================================== */

  /** The verdict for one cart's answer: the answer's own basket when it
   *  carried one, else the basket of the sale the id lookup read anyway.
   *  Null means neither SAID what the sale holds, which is logged and
   *  never dressed up as either verdict: a refusal has to rest on
   *  evidence, and a sale id lookup that has not caught up is not it. */
  const basketVerdict = (
    lines: readonly CartLine[],
    outcome: CheckoutOutcome,
    fromSale: unknown[] | null,
    saleId: string | null,
  ): BasketVerdict | null => {
    if (outcome.suppressed !== null) return null;
    const verdict =
      outcome.basket ??
      (fromSale === null ? null : assertBasket(lines, fromSale, "sale"));
    if (verdict === null) {
      console.warn(
        `[basket] unverified sale=${saleId ?? "unknown"} ` +
          `client=${saleClientId}: neither the checkout answer nor the sale ` +
          "said what it holds",
      );
      return verdict;
    }
    /* T103 review: asserted, but not against this. Logged in the same
     * words as the case above, because it is the same posture -- no
     * evidence, so no refusal -- and the counter is told nothing. */
    if (verdict.unassertable !== null) {
      console.warn(
        `[basket] unverified sale=${saleId ?? "unknown"} ` +
          `client=${saleClientId}: ` +
          (verdict.unassertable === "package"
            ? "a package line has no basket of its own to assert"
            : "the sale that was read holds none of this ticket " +
              `(${verdict.unordered.join(", ")}), which is a lookup that ` +
              "may have found the wrong sale, not a sale that sold nothing"),
      );
    } else if (verdict.unordered.length > 0) {
      /* Recorded, never a refusal: Mindbody files lines of its own. */
      console.log(
        `[basket] sale=${saleId ?? "unknown"} holds ${verdict.unordered.length} ` +
          `line(s) this ticket did not order (${verdict.unordered.join(", ")})`,
      );
    }
    return verdict;
  };

  /** What the teacher is told. It names the money first, because that is
   *  the part nothing here can undo, then the sale, then the one move
   *  left: escalate. No retry is offered anywhere in this sentence. */
  const soldNothingWords = (
    verdict: BasketVerdict,
    saleId: string | null,
    /** What was actually taken. Zero is the comp's case: no money moved,
     *  and a sentence that said it did would send a teacher looking for
     *  a charge nobody made. */
    paid: number | null,
  ): string =>
    (paid !== null && paid <= 0
      ? `Mindbody recorded the sale and sold nothing: ${verdict.problem}. ` +
        "No money moved, so there is nothing to refund. "
      : `The payment went through and nothing was sold: ${verdict.problem}. ` +
        "Mindbody has the money. ") +
    `The sale is ${
      saleId ?? "not identified (no id came back: find it by today's date in Mindbody)"
    }. ` +
    "This cannot be retried, rolled back or refunded from here. Do not " +
    "charge again: tell the studio, and have the sale fixed in Mindbody.";

  /** The one answer for a sale that holds nothing it was paid for: the
   *  record written first (the log line always, the client's note on top
   *  of it, neither able to change the outcome), then the 502 the screen
   *  renders as its own stop. */
  const soldNothingAnswer = async (o: {
    verdict: BasketVerdict;
    saleId: string | null;
    cartId: string | null;
    /** The client the sale was addressed to; the note is filed on them,
     *  never on the house client, which names nobody. */
    onClientId: string;
    paid: number | null;
    extra?: Record<string, unknown>;
  }): Promise<NextResponse> => {
    /* T203 review: money moved, so the approval is spent. Idempotent for
     * the two multi-sale paths that already spent it. */
    await recordApproval(o.saleId, false);
    const words = soldNothingWords(o.verdict, o.saleId, o.paid);
    /* T75's per-line idiom in the log: ours against theirs, per line, so
     * the refusal is fixable by whoever reads it afterwards. */
    const audit = o.verdict.audit
      .map(
        (a) =>
          `${a.type}:${a.metadataId} ours x${a.orderedQuantity} theirs ` +
          `${a.soldQuantity === null ? "none" : `x${a.soldQuantity}`}`,
      )
      .join(" | ");
    console.error(
      `[sold-nothing] ${target()} sale=${o.saleId ?? "unknown"} ` +
        `cart=${o.cartId ?? "unknown"} client=${o.onClientId} ` +
        `paid=${o.paid === null ? "unknown" : o.paid.toFixed(2)} ` +
        `problem=${JSON.stringify(o.verdict.problem ?? "")} ` +
        `lines=${JSON.stringify(audit)}` +
        (o.verdict.unordered.length > 0
          ? ` unordered=${o.verdict.unordered.join(",")}`
          : ""),
    );
    const house = houseClientId();
    if (house === null || o.onClientId !== house) {
      try {
        await fileFormulaNote({
          session,
          clientId: o.onClientId,
          note: words,
          route: "/api/checkout sold-nothing",
          logTag: "[sold-nothing]",
        });
      } catch (err) {
        /* The money moved whatever this did; a failed note is a log line
         * and never the outcome. */
        console.error(
          `[sold-nothing] the note could not be filed: ${errMessage(err)}`,
        );
      }
    }
    return NextResponse.json(
      {
        error: words,
        stage: "checkout",
        soldNothing: true,
        /* Not ambiguous: the answer came back and said this. Not
         * `partial` either, whose screen invites ringing up the rest. */
        ambiguous: false,
        saleId: o.saleId,
        cartId: o.cartId,
        basket: o.verdict.audit,
        ...(o.paid === null ? {} : { total: o.paid }),
        ...(o.extra ?? {}),
      },
      { status: 502 },
    );
  };
  /* ==================================================================
   * T256: selling account credit.
   *
   * Pete: "we need to add the ability to add credit to a student's
   * account", and, of a ticket holding credit beside other items, "that's
   * fine with me" to two Mindbody steps behind one Finalize.
   *
   * The API has no way to sell the studio's ADD CREDIT item at a price in
   * a cart (T256: nineteen Test shapes all priced it at $0.00), so credit
   * is `POST /sale/purchaseaccountcredit` (purchaseCredit), ONE payment.
   *
   *   Credit only: one purchase of the credit amount on the tender.
   *
   *   Credit plus other lines, ONE card swipe: step 1 buys credit for the
   *   WHOLE ticket (the credit plus the cart's rehearsed GrandTotal) on
   *   the tender; step 2 checks the cart out paid from the account
   *   (DebitAccount) for its GrandTotal. Net: the account rises by the
   *   credit, the tender is charged the total once, and the lines are
   *   sold. If step 2 fails after step 1 stood, the money is safe on the
   *   account and the answer says so, as a partial (T253 holds the
   *   client, nothing retries).
   *
   * Both steps are rehearsed with `Test: true` before step 1: the cart
   * through the ordinary rehearsal (T75's total assertion), the credit
   * with its real payment and AmountPaid asserted to the cent. After
   * step 1: AmountPaid, the sale read by its id holding exactly ONE line
   * of that amount, and a fresh balance that rose by it; anything else is
   * money-moved-wrong (ambiguous, held) and step 2 never runs. After step
   * 2: T103/T254's basket assertion, and a final balance read that must
   * sit at the starting balance plus the credit.
   *
   * The shapes it may not take were refused at the top, before any PIN,
   * approval or Mindbody call; T203's approval was checked against a cart
   * hash carrying the credit amount and the tender, and its PIN token has
   * been spent above with every other one. No retry anywhere.
   * ================================================================== */
  if (creditAmount !== null) {
    const amount = creditAmount;
    const creditClient = clientId as string;
    const hasLines = items.length > 0;
    const usd = (n: number) => `$${n.toFixed(2)}`;
    const log = (outcome: string, extra = "") =>
      console.log(
        `[credit] ${target()} ${outcome} client=${creditClient} ` +
          `credit=${amount.toFixed(2)} lines=${items.length} ` +
          `method=${String(method)} staff=${session.staffId}${extra}`,
      );

    /* A READ, so a failure here charged nothing. The balance is what
     * every check after the charge is measured from, so a sale it cannot
     * be measured against is not one to make. */
    let before;
    try {
      before = await clientPaymentProfile(creditClient);
    } catch (err) {
      return NextResponse.json(
        {
          error:
            "Could not read the client's account balance: " +
            `${errMessage(err)} Nothing was charged.`,
          stage: "method",
        },
        { status: 502 },
      );
    }
    if (before.balance === null) {
      return NextResponse.json(
        {
          error:
            "Mindbody reports no account balance for this client, so the " +
            "credit could not be checked afterwards. Nothing was charged.",
          stage: "method",
        },
        { status: 409 },
      );
    }
    const startBalance = before.balance;

    /* Step 2's rehearsal, the ordinary one, FIRST: a cart Mindbody would
     * refuse is caught before any money moves. */
    let cartTotal = 0;
    if (hasLines) {
      let cartPriced;
      try {
        cartPriced = await rehearseCheckout(items, creditClient, null);
      } catch (err) {
        return NextResponse.json(
          { error: `${errMessage(err)} Nothing was charged.`, stage: "rehearsal" },
          { status: 502 },
        );
      }
      if (cartPriced.suppressed) {
        log("suppressed-rehearsal");
        return NextResponse.json({
          ok: false,
          suppressed: await suppressionKind(),
          ...(await recordApproval(null, true)),
        });
      }
      if (cartPriced.disagrees || cartPriced.grandTotal === null) {
        return NextResponse.json(
          {
            error:
              "Totals disagree between our math and Mindbody's. Nothing was " +
              "charged; this is a bug to report, not a state to charge from.",
            stage: "rehearsal",
          },
          { status: 409 },
        );
      }
      cartTotal = roundToCents(cartPriced.grandTotal);
    }
    /* What the tender is charged: the whole ticket, once. */
    const purchase = roundToCents(amount + cartTotal);
    if (
      typeof cashTendered === "number" &&
      method === "cash" &&
      Math.round(cashTendered * 100) < Math.round(purchase * 100)
    ) {
      return NextResponse.json(
        { error: "Tendered cash is less than the total." },
        { status: 400 },
      );
    }
    let payment: CreditTender;
    if (method === "storedcard") {
      if (!before.card) {
        return NextResponse.json(
          { error: "No card on file for this client.", stage: "method" },
          { status: 409 },
        );
      }
      if (before.card.expired) {
        return NextResponse.json(
          {
            error: `The card on file (ending ${before.card.lastFour}) is expired.`,
            stage: "method",
          },
          { status: 409 },
        );
      }
      payment = {
        type: "StoredCard",
        amount: purchase,
        lastFour: before.card.lastFour,
      };
    } else if (method === "typedcard") {
      payment = {
        type: "CreditCard",
        amount: purchase,
        card: typedCard as TypedCard,
      };
    } else {
      payment = { type: "Cash", amount: purchase };
    }

    /* Step 1's rehearsal, as the service account (T112's rule for every
     * rehearsal), with the real payment, so a card or a client Mindbody
     * will not sell credit to stops here with nothing spent. */
    let trial;
    try {
      trial = await purchaseCredit({
        clientId: creditClient,
        payment,
        test: true,
      });
    } catch (err) {
      log("refused-rehearsal", ` reason=${JSON.stringify(errMessage(err))}`);
      return NextResponse.json(
        {
          error: `Mindbody refused the account credit: ${errMessage(err)} Nothing was charged.`,
          stage: "rehearsal",
        },
        { status: 502 },
      );
    }
    if (trial.suppressed) {
      log(`suppressed-${trial.suppressed}`);
      return NextResponse.json({
        ok: false,
        suppressed: trial.suppressed,
        ...(await recordApproval(null, true)),
      });
    }
    if (
      trial.amountPaid === null ||
      Math.round(trial.amountPaid * 100) !== Math.round(purchase * 100) ||
      trial.failures.length > 0 ||
      (trial.clientId !== null && trial.clientId !== creditClient)
    ) {
      log(
        "refused-rehearsal-disagrees",
        ` paid=${trial.amountPaid ?? "none"} asked=${purchase.toFixed(2)} ` +
          `client=${trial.clientId ?? "none"} failures=${trial.failures.length}`,
      );
      return NextResponse.json(
        {
          error:
            trial.amountPaid === null
              ? "Mindbody did not say what the account credit would cost, so " +
                "it cannot be sold. Nothing was charged."
              : trial.failures.length > 0
                ? `Mindbody would not take this payment: ${trial.failures.join(" ")} Nothing was charged.`
                : Math.round(trial.amountPaid * 100) !== Math.round(purchase * 100)
                  ? `Mindbody's rehearsal would charge ${usd(trial.amountPaid)}, ` +
                    `not the ${usd(purchase)} asked, so nothing was charged. ` +
                    "Check the client's sales in Mindbody for one still open, " +
                    "then try again."
                  : "Mindbody's rehearsal named a different client. Nothing " +
                    "was charged; this is a bug to report.",
          stage: "rehearsal",
        },
        { status: 409 },
      );
    }

    /* ---------------- step 1: the credit ---------------- */
    let fallbackNote: ActorFallback | null = null;
    let sold;
    try {
      const run = await runAsActor(session, "/api/checkout", (actor) =>
        purchaseCredit({
          clientId: creditClient,
          payment,
          test: false,
          actor,
          sendEmailReceipt: sendEmail,
        }),
      );
      if (run.actorFallback) fallbackNote = run.actorFallback;
      sold = run.result;
    } catch (err) {
      const ended = staffSessionEndedResponse(err);
      if (ended) return ended;
      const ambiguous = isAmbiguous(err);
      log(
        ambiguous ? "unknown" : "refused",
        ` reason=${JSON.stringify(errMessage(err))}`,
      );
      return NextResponse.json(
        {
          error: ambiguous
            ? `The account credit purchase did not answer, so ${usd(purchase)} ` +
              "MAY have been taken and the credit may or may not be on the " +
              "account" +
              (hasLines ? ". The items were not sent" : "") +
              ". Check Mindbody before charging again. Nothing was retried."
            : `Not charged: ${errMessage(err)}`,
          stage: "checkout",
          ambiguous,
          ...(ambiguous ? await recordApproval(null, false) : {}),
        },
        { status: 502 },
      );
    }
    if (sold.suppressed) {
      /* The rehearsal went out and this did not: the guard judges by
       * client id and nothing changed, so this should be unreachable.
       * Reported as suppression, never as a sale. */
      log(`suppressed-${sold.suppressed}`);
      return NextResponse.json({
        ok: false,
        suppressed: sold.suppressed,
        ...(await recordApproval(null, true)),
        ...actorFields({ actorFallback: fallbackNote, staffSessionEnded: false }),
      });
    }
    const creditSaleId = sold.saleId === null ? null : String(sold.saleId);
    const approvalFields = await recordApproval(creditSaleId, false);

    /* What Mindbody SAID it took, what the sale it booked HOLDS, and what
     * the account reads now. Each a check on its own; any one failing is
     * money that moved in a way nobody asked for. */
    const problems: string[] = [];
    if (sold.failures.length > 0) {
      problems.push(`Mindbody reported a payment problem (${sold.failures.join(" ")})`);
    }
    if (sold.amountPaid === null) {
      problems.push("Mindbody did not say what it charged");
    } else if (Math.round(sold.amountPaid * 100) !== Math.round(purchase * 100)) {
      problems.push(
        `Mindbody says it charged ${usd(sold.amountPaid)}, not ${usd(purchase)}`,
      );
    }
    if (sold.clientId !== null && sold.clientId !== creditClient) {
      problems.push(`Mindbody's answer names client ${sold.clientId}`);
    }
    let linesChecked = false;
    if (sold.saleId !== null) {
      const read = await saleById(sold.saleId);
      if (read.found && read.purchasedItems !== null) {
        linesChecked = true;
        const lineProblem = creditSaleProblem(read.purchasedItems, purchase);
        if (lineProblem !== null) problems.push(lineProblem);
      } else {
        /* T103's posture: a refusal rests on evidence, and a list that
         * has not caught up is not evidence. The balance check below
         * still stands between this and a done screen. */
        console.warn(
          `[credit] sale ${sold.saleId} not readable yet: its lines are unverified`,
        );
      }
    } else {
      problems.push("Mindbody gave no sale id for the credit");
    }
    let afterCredit: number | null = null;
    let afterCreditError: string | null = null;
    try {
      afterCredit = (await clientPaymentProfile(creditClient)).balance;
    } catch (err) {
      afterCreditError = errMessage(err);
    }
    const wantAfterCredit = expectedBalance(startBalance, purchase) as number;
    if (afterCredit === null) {
      problems.push(
        "the balance could not be read back" +
          (afterCreditError ? ` (${afterCreditError})` : ""),
      );
    } else if (!balanceAgrees(afterCredit, wantAfterCredit)) {
      problems.push(
        `the account reads ${usd(afterCredit)} afterwards, not the ` +
          `${usd(wantAfterCredit)} it should (${usd(startBalance)} plus ${usd(purchase)})`,
      );
    }
    const creditFields = {
      amount,
      purchased: purchase,
      saleId: creditSaleId,
      balanceBefore: startBalance,
      linesChecked,
    };
    if (problems.length > 0) {
      log(
        "unverified",
        ` sale=${creditSaleId ?? "none"} paid=${sold.amountPaid ?? "none"} ` +
          `before=${startBalance} after=${afterCredit ?? "none"} ` +
          `problems=${JSON.stringify(problems)}`,
      );
      return NextResponse.json(
        {
          error:
            `The account credit purchase answered, but ${problems.join("; ")}. ` +
            "The money may have moved and the credit may not be on the " +
            `account as asked. The sale is ${creditSaleId ?? "not identified"}.` +
            (hasLines ? " The items were not sold." : "") +
            " Do not charge again: check the account in Mindbody. Nothing " +
            "was retried.",
          stage: "checkout",
          ambiguous: true,
          saleId: creditSaleId,
          total: purchase,
          accountCredit: { ...creditFields, balanceAfter: afterCredit, verified: false },
          ...approvalFields,
        },
        { status: 502 },
      );
    }
    const kept =
      method === "typedcard" ? await keepTypedCard(typedCard as TypedCard) : {};
    const lastFourField =
      method === "storedcard"
        ? { lastFour: (payment as { lastFour: string }).lastFour }
        : method === "typedcard"
          ? { lastFour: typedCardLastFour((typedCard as TypedCard).number) }
          : {};

    if (!hasLines) {
      log("sold", ` sale=${creditSaleId} before=${startBalance} after=${afterCredit}`);
      return NextResponse.json({
        ok: true,
        method: method as Method,
        total: purchase,
        saleId: creditSaleId,
        accountCredit: { ...creditFields, balanceAfter: afterCredit, verified: true },
        ...lastFourField,
        receiptRequested: sendEmail,
        emailReceipt: sendEmail ? sold.emailReceipt : null,
        ...kept,
        ...approvalFields,
        ...actorFields({ actorFallback: fallbackNote, staffSessionEnded: false }),
      });
    }

    /* ---------------- step 2: the lines, paid from the account -------- */
    const onAccount = usd(purchase);
    const owed = usd(cartTotal);
    const safeWords =
      `${onAccount} was added to ${typeof payload?.clientName === "string" && payload.clientName.trim() ? payload.clientName.trim().slice(0, 80) : "the client"}'s ` +
      `account (sale ${creditSaleId}).`;
    const startedAt = new Date();
    let cartOutcome: CheckoutOutcome;
    try {
      const run = await runAsActor(session, "/api/checkout", (actor) =>
        checkoutCart(
          items,
          creditClient,
          { type: "DebitAccount", amount: cartTotal },
          actor,
          sendEmail,
          null,
        ),
      );
      if (run.actorFallback) fallbackNote = run.actorFallback;
      cartOutcome = run.result;
    } catch (err) {
      const ambiguous = isAmbiguous(err);
      const ended = endedStaffSession(err);
      log(
        ambiguous ? "partial-unknown" : "partial-refused",
        ` credit-sale=${creditSaleId} reason=${JSON.stringify(errMessage(err))}`,
      );
      return NextResponse.json(
        {
          error: ambiguous
            ? `${safeWords} The items' sale did not answer, so it MAY have ` +
              `gone through on the account for ${owed}. Check Mindbody before ` +
              "selling them again. Nothing was retried."
            : `${safeWords} The items were not sold (${errMessage(err)}): ` +
              `their ${owed} is on the account. Sell them again (paying by ` +
              "account uses it). Nothing was retried.",
          stage: "checkout",
          partial: true,
          ambiguous,
          total: purchase,
          saleId: creditSaleId,
          accountCredit: { ...creditFields, balanceAfter: afterCredit, verified: true },
          ...(ended ? { staffSessionEnded: true } : {}),
          ...lastFourField,
          ...kept,
          ...approvalFields,
        },
        { status: 502 },
      );
    }
    if (cartOutcome.suppressed) {
      log(`partial-suppressed-${cartOutcome.suppressed}`, ` credit-sale=${creditSaleId}`);
      return NextResponse.json(
        {
          error:
            `${safeWords} The items were not sent to Mindbody ` +
            `(${cartOutcome.suppressed}): their ${owed} is on the account. ` +
            "Sell them again paying by account.",
          stage: "checkout",
          partial: true,
          ambiguous: false,
          total: purchase,
          saleId: creditSaleId,
          accountCredit: { ...creditFields, balanceAfter: afterCredit, verified: true },
          ...approvalFields,
        },
        { status: 502 },
      );
    }
    const found = await latestSale(creditClient, startedAt);
    const cartSaleId = found.id === null ? cartOutcome.saleId : String(found.id);
    const verdict = basketVerdict(items, cartOutcome, found.purchasedItems, cartSaleId);
    if (verdict !== null && !verdict.ok) {
      return await soldNothingAnswer({
        verdict,
        saleId: cartSaleId,
        cartId: cartOutcome.saleId,
        onClientId: creditClient,
        paid: cartTotal,
        extra: {
          summary:
            `${safeWords} The items' ${owed} was then taken from the account ` +
            "and the sale holds nothing.",
          accountCredit: { ...creditFields, balanceAfter: afterCredit, verified: true },
          ...approvalFields,
        },
      });
    }
    /* The final word on the account: where it started plus the credit. */
    let finalBalance: number | null = null;
    try {
      finalBalance = (await clientPaymentProfile(creditClient)).balance;
    } catch (err) {
      console.warn(`[credit] final balance read failed: ${errMessage(err)}`);
    }
    const wantFinal = expectedBalance(startBalance, amount) as number;
    if (finalBalance === null || !balanceAgrees(finalBalance, wantFinal)) {
      log(
        "unverified-final",
        ` credit-sale=${creditSaleId} cart-sale=${cartSaleId ?? "none"} ` +
          `final=${finalBalance ?? "unread"} want=${wantFinal}`,
      );
      return NextResponse.json(
        {
          error:
            `${safeWords} The items were sold from the account (sale ` +
            `${cartSaleId ?? "not identified"}), but the account ` +
            (finalBalance === null
              ? "could not be read back"
              : `reads ${usd(finalBalance)}, not the ${usd(wantFinal)} it ` +
                `should (${usd(startBalance)} plus ${usd(amount)} of credit)`) +
            ". The credit has not been seen on the account. Check it in " +
            "Mindbody before charging again. Nothing was retried.",
          stage: "checkout",
          ambiguous: true,
          total: purchase,
          saleId: cartSaleId,
          accountCredit: { ...creditFields, balanceAfter: finalBalance, verified: false },
          ...approvalFields,
        },
        { status: 502 },
      );
    }
    log(
      "sold",
      ` credit-sale=${creditSaleId} cart-sale=${cartSaleId ?? "none"} ` +
        `charged=${purchase} cart=${cartTotal} before=${startBalance} final=${finalBalance}`,
    );
    return NextResponse.json({
      ok: true,
      method: method as Method,
      total: purchase,
      saleId: cartSaleId,
      cartId: cartOutcome.saleId,
      accountCredit: {
        ...creditFields,
        balanceAfter: finalBalance,
        verified: true,
        cartSaleId,
        cartTotal,
      },
      ...lastFourField,
      receiptRequested: sendEmail,
      emailReceipt: sendEmail ? sold.emailReceipt : null,
      ...kept,
      ...approvalFields,
      ...actorFields({ actorFallback: fallbackNote, staffSessionEnded: false }),
    });
  }

  /* ===========================================================   * T90: lines bought for another client.
  /* ==================================================================
   * T95: selling a gift card.
   *
   * Pete: "A customer needs to be able to buy a gift card ... Gift card
   * will be an item in the store, and when it's clicked a box pops up
   * where the teacher must enter the amount ... The price is always the
   * value, and the ID is set automatically."
   *
   * A gift card is NOT a cart item. It sells through
   * /sale/purchasegiftcard, one call per card, each with its own
   * PaymentInfo and its own sale in Mindbody's books. So a ticket
   * holding gift cards checks out as: the ordinary cart (when there are
   * other lines) PLUS one purchase per card, sequentially, in this one
   * request, with the T90 posture throughout. Every part is rehearsed
   * with `Test: true` before any of them is charged; there is no retry,
   * no roll back and no refund; and the answer names exactly what
   * landed.
   *
   * The barcode id is generated HERE, checked against Mindbody for an
   * existing card first (the spec says a known id RELOADS that card,
   * which must never happen by accident) and shown to the teacher
   * afterwards so they can write it on the card.
   * ================================================================== */
  if (giftLines.length > 0) {
    /* The shape refusals ran above, before the cart's own validation. */
    /* The live product list, which is where a card's VALUE and PRICE come
     * from: a fixed product carries both, and the ONE editable product
     * (T96) is priced by the amount the teacher typed, which is the only
     * figure on this ticket that does not come from Mindbody. A read, so
     * a failure here charged nothing. */
    let products;
    try {
      products = await giftCardProducts();
    } catch (err) {
      return NextResponse.json(
        {
          error:
            "Could not read the gift cards Mindbody offers: " +
            `${errMessage(err)} Nothing was charged.`,
          stage: "method",
        },
        { status: 502 },
      );
    }
    /* T97: the shelf config, so a preset the studio turned off cannot be
     * sold by a browser holding an older list. Local and unmetered, read
     * per request exactly as /api/catalog and /api/gift-cards read it; a
     * database that does not answer means the code default, which hides
     * nothing, and the sale goes through as it did before T97. */
    const { config: shelf } = await currentShelfConfig();
    const resolved = resolveGiftCardUnits(giftLines, products, shelf);
    if (resolved.error !== null) {
      return NextResponse.json(
        { error: resolved.error, stage: "method" },
        { status: 409 },
      );
    }
    const units = resolved.units;

    /* ================================================================
     * T102: the discount, across the WHOLE ticket.
     *
     * A gift card is not a cart line, so there is no DiscountAmount to
     * send with it: the one figure /sale/purchasegiftcard takes is the
     * PaymentInfo amount (the T96 probes read the whole field list, and
     * that endpoint carries no price, value, discount or promotion
     * field). So a discounted card is a card paid for with less, and
     * whether the card is then still worth its face value is Mindbody's
     * answer to give, not ours to assume. The rehearsal below asks it.
     *
     * The spread is T79's, over the cart lines and the cards together in
     * one list, so the parts sum to the armed figure to the cent exactly
     * as T90's carts do. The cart's share rides as an `amount` discount
     * for its own cart (splitDiscount's argument: re-spread inside the
     * cart it sums back to the cents handed to it); each card's share
     * comes off what is charged for it.
     * ================================================================ */
    /** What each card is CHARGED, after its share of the discount. The
     *  unit's own `amount` stays what the ticket priced it at. */
    let charged: number[] = units.map((u) => u.amount);
    /** Each card's share of the discount, in cents, for the record. */
    let cardOff: number[] = units.map(() => 0);
    /** The cart lines' share, as the discount their cart carries, and
     *  the same figure in cents for the record. */
    let cartDiscount: Discount | null = null;
    let cartOffCents = 0;
    /** The whole ticket's pre-tax figures, for the record and the
     *  answer's `discount` block. */
    const ticketSubtotal = roundToCents(
      (subtotalCents(items) +
        units.reduce((n, u) => n + Math.round(u.amount * 100), 0)) /
        100,
    );
    if (discount !== null) {
      /* The bound parseDiscount could not check above, in its own words:
       * the ticket's subtotal is the cart's lines plus the cards. */
      const bounded = parseDiscount(
        discountRaw,
        Math.round(ticketSubtotal * 100),
      );
      if (typeof bounded === "string") {
        return NextResponse.json({ error: bounded }, { status: 400 });
      }
      discount = bounded;
      const spreadLines = [
        ...items.map((line) => ({ price: line.price, quantity: line.quantity })),
        ...units.map((u) => ({ price: u.amount, quantity: 1 })),
      ];
      const spread = spreadDiscount(spreadLines, discount);
      const cartCents = spread
        .slice(0, items.length)
        .reduce((n, c) => n + c, 0);
      cardOff = spread.slice(items.length);
      charged = units.map((u, i) =>
        roundToCents(u.amount - (cardOff[i] ?? 0) / 100),
      );
      /* Every part of the ticket must keep something to pay. A card
       * discounted to nothing is the free bearer instrument method comp
       * was refused for, and a CART discounted to nothing would need the
       * 100% no-Payments shape, which cannot be mixed with cards paid
       * for in the same breath. */
      const freeCard = charged.findIndex((amount) => amount <= 0);
      if (freeCard >= 0) {
        return NextResponse.json(
          {
            error:
              "That discount would give the " +
              `${(units[freeCard] as GiftCardUnit).cardValue.toFixed(2)} gift ` +
              "card away for nothing, and a free card is still worth its " +
              "face value to whoever holds it. Discount less. Nothing was " +
              "charged.",
            stage: "method",
          },
          { status: 409 },
        );
      }
      if (items.length > 0 && cartCents >= subtotalCents(items)) {
        return NextResponse.json(
          {
            error:
              "That discount takes the whole of the rest of the ticket, " +
              "which a ticket holding a gift card cannot be charged for. " +
              "Discount less, or sell the comped lines on their own. " +
              "Nothing was charged.",
            stage: "method",
          },
          { status: 409 },
        );
      }
      cartOffCents = cartCents;
      cartDiscount =
        cartCents > 0 ? { mode: "amount", value: cartCents / 100 } : null;
    }
    const cardsTotal = roundToCents(charged.reduce((n, a) => n + a, 0));

    /* The cart half, when the ticket has one: rehearsed exactly as every
     * other sale is, and its total is Mindbody's. */
    let cartTotal = 0;
    if (items.length > 0) {
      let cartPriced;
      try {
        cartPriced = await rehearseCheckout(items, saleClientId, cartDiscount);
      } catch (err) {
        return NextResponse.json(
          { error: errMessage(err), stage: "rehearsal" },
          { status: 502 },
        );
      }
      if (cartPriced.suppressed) {
        return NextResponse.json({
          ok: false,
          suppressed: await suppressionKind(),
        });
      }
      if (cartPriced.disagrees || cartPriced.grandTotal === null) {
        return NextResponse.json(
          {
            error:
              "Totals disagree between our math and Mindbody's. Nothing was " +
              "charged; this is a bug to report, not a state to charge from.",
            stage: "rehearsal",
          },
          { status: 409 },
        );
      }
      cartTotal = cartPriced.grandTotal;
    }
    /* A gift card carries no tax (the amount sent with the purchase is
     * what it charges), so the ticket's total is Mindbody's cart total
     * plus each card's amount. */
    const ticketTotal = roundToCents(cartTotal + cardsTotal);
    if (
      typeof cashTendered === "number" &&
      method === "cash" &&
      cashTendered < ticketTotal
    ) {
      return NextResponse.json(
        { error: "Tendered cash is less than the total." },
        { status: 400 },
      );
    }

    /* Each part is its own Mindbody sale and so its own card charge, for
     * exactly what that part costs (T238: no card floor). A part that
     * would charge the card nothing is refused, since that is not a
     * tender; the discount checks above already keep every part paying
     * something, so this is the last word, not the usual one. */
    const parts: number[] = [
      ...(items.length > 0 ? [cartTotal] : []),
      ...charged,
    ];
    let cardOnFile: { lastFour: string } | null = null;
    if (method === "storedcard") {
      let profile;
      try {
        profile = await clientPaymentProfile(clientId as string);
      } catch (err) {
        return NextResponse.json(
          {
            error:
              "Could not read the client's payment profile: " +
              `${errMessage(err)} Nothing was charged.`,
            stage: "method",
          },
          { status: 502 },
        );
      }
      if (!profile.card) {
        return NextResponse.json(
          { error: "No card on file for this client.", stage: "method" },
          { status: 409 },
        );
      }
      if (profile.card.expired) {
        return NextResponse.json(
          {
            error: `The card on file (ending ${profile.card.lastFour}) is expired.`,
            stage: "method",
          },
          { status: 409 },
        );
      }
      const nothing = parts.find((p) => !cardChargeable(p));
      if (nothing !== undefined) {
        return NextResponse.json(
          {
            error:
              "A gift card is its own sale in Mindbody, so the card is " +
              "charged once per part of this ticket, and one part comes " +
              `to ${nothing.toFixed(2)}, which is nothing to charge a ` +
              "card. Sell the parts separately. Nothing was charged.",
            stage: "method",
          },
          { status: 409 },
        );
      }
      cardOnFile = { lastFour: profile.card.lastFour };
    }
    /* T108: the account balance, read HERE at charge time exactly as the
     * card on file is, so the figure the browser held decides nothing.
     *
     * What has to be covered is the WHOLE ticket, not a part of it: every
     * part is its own DebitAccount payment and they are charged one after
     * another off the same account, so a balance that covers the cart but
     * not the cards would leave the account short half way through, with
     * cards already sold and no way back (there is no retry and no
     * rollback here). A gift card ticket also takes ONE form of payment
     * (the split refusal above), so there is no second tender to carry
     * the rest, and the overdraft that could have carried it is refused
     * above. So the one question is whether the balance reaches the whole
     * ticket, and a balance that does not is a plain refusal with nothing
     * charged. */
    if (method === "credit") {
      let profile;
      try {
        profile = await clientPaymentProfile(clientId as string);
      } catch (err) {
        return NextResponse.json(
          {
            error:
              "Could not read the client's account balance: " +
              `${errMessage(err)} Nothing was charged.`,
            stage: "method",
          },
          { status: 502 },
        );
      }
      /* T108 review: to the CENT, and never rounded UP. A balance that
       * arrives with more precision than a cent made the refusal name the
       * same figure twice ("Account credit is 50.00, which does not cover
       * the 50.00 ticket", off a balance of 49.999), which reads like a
       * bug to whoever is holding the queue up. Flooring names the figure
       * that can actually be spent and keeps the refusal on the safe
       * side: a fraction of a cent never counts as covering anything.
       * `creditBalance` below stays the figure Mindbody gave, because
       * that is what the screen puts back on the tile. */
      const spendable =
        profile.balance === null
          ? null
          : Math.floor(profile.balance * 100 + 1e-6) / 100;
      if (spendable === null || spendable < ticketTotal) {
        return NextResponse.json(
          {
            error:
              spendable === null
                ? "Mindbody reports no account balance for this client. " +
                  "Nothing was charged."
                : `Account credit is ${spendable.toFixed(2)}, which ` +
                  `does not cover the ${ticketTotal.toFixed(2)} ticket. A ` +
                  "gift card takes one form of payment and an account " +
                  "cannot be charged past its balance for one, so take cash " +
                  "or a card. Nothing was charged.",
            stage: "method",
            creditBalance: profile.balance,
          },
          { status: 409 },
        );
      }
    }
    const paymentFor = (amount: number): CheckoutPayment =>
      method === "storedcard"
        ? {
            type: "StoredCard",
            amount,
            lastFour: (cardOnFile as { lastFour: string }).lastFour,
          }
        : method === "credit"
          ? /* T108: one DebitAccount per part, the same shape the cart's
             *  own credit payment has used since T24. */
            { type: "DebitAccount", amount }
          : { type: "Cash", amount };

    /* An id per CARD, each checked against Mindbody before it is used.
     * A read, so nothing has been charged if this fails, and it fails
     * loudly rather than risk reloading a card someone is holding. */
    const ids: string[] = [];
    try {
      /* T95 review: each id is drawn clear of the ones this ticket has
       * already claimed as well as of Mindbody's own cards. An id
       * repeated inside one ticket would read FREE (it is not a card
       * yet) and the second purchase would RELOAD the first card. */
      for (let i = 0; i < units.length; i++) {
        ids.push(await freshGiftCardId(ids));
      }
    } catch (err) {
      return NextResponse.json(
        { error: `${errMessage(err)} Nothing was charged.`, stage: "method" },
        { status: 502 },
      );
    }

    /* REHEARSE EVERY PURCHASE FIRST (T90's rule), with the real id and
     * the real payment, under `Test: true`: a card Mindbody will not sell
     * stops the whole ticket with nothing spent. It is also the one place
     * that can catch a product whose value is not what the shelf said. */
    for (const [i, unit] of units.entries()) {
      let trial;
      try {
        trial = await purchaseGiftCard({
          productId: unit.productId,
          purchaserClientId: saleClientId,
          barcodeId: ids[i] as string,
          payment: paymentFor(charged[i] as number),
          test: true,
          sendEmailReceipt: false,
        });
      } catch (err) {
        return NextResponse.json(
          {
            error:
              `Mindbody refused the $${unit.cardValue.toFixed(2)} gift card: ` +
              `${errMessage(err)} Nothing was charged.`,
            stage: "rehearsal",
          },
          { status: 502 },
        );
      }
      if (trial.suppressed) {
        /* Dry run and the write guard both intercept a `Test: true` POST
         * (the wrapper counts every POST as a write), so this is the
         * ordinary suppressed answer: nothing was sent, nothing charged. */
        return NextResponse.json({ ok: false, suppressed: trial.suppressed });
      }
      /* T96: BOTH of Mindbody's figures, to the cent, for EVERY card,
       * fixed or editable. `Value` is its own word on what the card would
       * be worth and `AmountPaid` on what it would cost, and the two are
       * compared with the value and the amount on the ticket.
       *
       * This is the assertion the whole rehearsal exists for. Site 471's
       * nine fixed gift card products, paid an amount that disagreed with
       * their price, split three ways to six: some issued a card worth
       * what was paid, some a card worth their own CardValue while
       * booking the smaller payment, and no documented field says which.
       * A card worth more than the studio was paid for it is money out of
       * the till, so a disagreement refuses the WHOLE ticket with nothing
       * charged.
       *
       * A MISSING figure refuses too, which is stricter than T95 was.
       * Both fields are documented on the answer (sale.yml:4920, 4924)
       * and the live probe saw both on every product at every amount; an
       * answer without them does not say what is about to be handed over,
       * and silence is not agreement where a bearer instrument is. */
      if (trial.amountPaid === null || trial.value === null) {
        return NextResponse.json(
          {
            error:
              "Mindbody did not say what the " +
              `$${unit.cardValue.toFixed(2)} gift card would be worth or what ` +
              "it would cost, so it cannot be sold. Nothing was charged.",
            stage: "rehearsal",
          },
          { status: 502 },
        );
      }
      if (roundToCents(trial.amountPaid) !== (charged[i] as number)) {
        return NextResponse.json(
          {
            error:
              `Mindbody charges ${trial.amountPaid.toFixed(2)} for that gift ` +
              `card, not the ${(charged[i] as number).toFixed(2)} on the ` +
              "ticket. Nothing was charged; tap Recheck prices and try again.",
            stage: "rehearsal",
          },
          { status: 409 },
        );
      }
      /* T102: THE guard on a discounted card, and the only one. The
       * endpoint has no field for a price that differs from a value, so
       * a card paid less for may come back worth less, which would make
       * the discount a smaller card rather than a cheaper one. Whether
       * it does is a property of the product (six of site 471's nine
       * fixed products followed the payment, three their own CardValue,
       * with every documented field identical), so it is READ off the
       * rehearsal per card and per sale, never predicted. Its own
       * sentence ahead of the general mismatch below, because "worth
       * less than the ticket said" needs to name what to do. */
      if (
        (cardOff[i] ?? 0) > 0 &&
        roundToCents(trial.value) < unit.cardValue
      ) {
        return NextResponse.json(
          {
            error:
              `Remove the discount: this gift card can't be sold for ` +
              `less than its value. The discount comes off what's on the ` +
              `card, so this would hand over a $${trial.value.toFixed(2)} ` +
              `card instead of a $${unit.cardValue.toFixed(2)} one. Giving ` +
              `it away? Ring it at full price and take the payment as cash. ` +
              "Nothing was charged.",
            stage: "rehearsal",
          },
          { status: 409 },
        );
      }
      if (roundToCents(trial.value) !== unit.cardValue) {
        return NextResponse.json(
          {
            error:
              `Mindbody prices that gift card at ${trial.value.toFixed(2)}, ` +
              `not the ${unit.cardValue.toFixed(2)} on the ticket. Nothing ` +
              "was charged; this is a bug to report, not a state to charge " +
              "from.",
            stage: "rehearsal",
          },
          { status: 409 },
        );
      }
    }

    /* ---------------- the real calls, in order ---------------- */
    const startedAt = new Date();
    /** What landed, in the order it was charged. */
    const sold: {
      value: number;
      price: number;
      barcodeId: string;
      saleId: string | null;
    }[] = [];
    let cartSale: {
      total: number;
      saleId: string | null;
      cartId: string | null;
    } | null = null;
    let failure: { what: string; message: string; ambiguous: boolean } | null =
      null;
    /** T103: set when the cart half's answer did not hold the cart. It
     *  stops the ticket where a failure stops it, and answers in its own
     *  words: the money moved and nothing was sold, so no card after it
     *  is charged on the strength of it. */
    let soldNothing: {
      verdict: BasketVerdict;
      saleId: string | null;
      cartId: string | null;
      paid: number;
    } | null = null;
    let fallbackNote: ActorFallback | null = null;
    let gone: Response | null = null;
    let suppressedKind: string | null = null;
    /* T53: the one confirmation Mindbody gives here. A cart checkout
     * answers nothing either way; a gift card purchase answers
     * EmailReceipt, and only its own `true` counts. */
    let receiptConfirmed: boolean | null = null;

    if (items.length > 0) {
      try {
        const run = await runAsActor(session, "/api/checkout", (actor) =>
          checkoutCart(
            items,
            saleClientId,
            paymentFor(cartTotal),
            actor,
            sendEmail,
            cartDiscount,
          ),
        );
        if (run.actorFallback) fallbackNote = run.actorFallback;
        const outcome = run.result;
        if (outcome.suppressed) {
          /* The rehearsal was not suppressed and this was: the guard
           * judges by client id and nothing changed between them, so this
           * should be unreachable. Reported as suppression, never as a
           * sale, and nothing after it runs. */
          suppressedKind = outcome.suppressed;
        } else {
          const found = await latestSale(saleClientId, startedAt);
          const saleId =
            found.id === null ? outcome.saleId : String(found.id);
          cartSale = {
            total: cartTotal,
            saleId,
            cartId: outcome.saleId,
          };
          /* T103: what this sale HOLDS, before any card is charged. */
          const verdict = basketVerdict(
            items,
            outcome,
            found.purchasedItems,
            saleId,
          );
          if (verdict !== null && !verdict.ok) {
            soldNothing = {
              verdict,
              saleId,
              cartId: outcome.saleId,
              paid: cartTotal,
            };
          }
        }
      } catch (err) {
        const ended = staffSessionEndedResponse(err);
        if (ended) return ended;
        failure = {
          what: "the rest of the ticket",
          message: isAmbiguous(err)
            ? "it did not answer, so it MAY have gone through. Check the " +
              "dev drawer or Mindbody before charging again"
            : errMessage(err),
          ambiguous: isAmbiguous(err),
        };
      }
    }

    /** T95 review: how many cards were actually sent to Mindbody, which
     *  is what the "was not attempted" list is measured from. Zero when
     *  the cart half failed first. */
    let cardsAttempted = 0;
    /* T103: the cart half took money and sold nothing, so no card is
     * charged on the strength of it, exactly as a failure stops the
     * ticket. The answer waits until the record below is written (T103
     * review: the cart IS a sale and its discount is on the studio
     * either way, which is why every other path records first). */
    if (failure === null && suppressedKind === null && soldNothing === null) {
      for (const [i, unit] of units.entries()) {
        const id = ids[i] as string;
        cardsAttempted += 1;
        try {
          const run = await runAsActor(session, "/api/checkout", (actor) =>
            purchaseGiftCard({
              productId: unit.productId,
              purchaserClientId: saleClientId,
              barcodeId: id,
              payment: paymentFor(charged[i] as number),
              actor,
              test: false,
              sendEmailReceipt: sendEmail,
            }),
          );
          if (run.actorFallback) fallbackNote = run.actorFallback;
          const outcome = run.result;
          if (outcome.suppressed) {
            suppressedKind = outcome.suppressed;
            break;
          }
          if (outcome.emailReceipt === true) receiptConfirmed = true;
          /* Mindbody's own BarcodeId when it echoes one, ours when it
           * does not: what goes on the card has to be what the card is
           * known by, and Mindbody holds the record. */
          sold.push({
            value: outcome.value ?? unit.cardValue,
            price: outcome.amountPaid ?? (charged[i] as number),
            barcodeId: outcome.barcodeId ?? id,
            saleId: outcome.saleId === null ? null : String(outcome.saleId),
          });
          logGiftCardSale({
            outcome: "yes",
            value: outcome.value ?? unit.cardValue,
            price: outcome.amountPaid ?? (charged[i] as number),
            saleId: outcome.saleId,
            clientId: saleClientId,
            staffId: session.staffId,
          });
        } catch (err) {
          const ended = staffSessionEndedResponse(err);
          if (ended && sold.length === 0 && cartSale === null) {
            gone = ended;
            break;
          }
          failure = {
            what: `the $${unit.cardValue.toFixed(2)} gift card`,
            message: isAmbiguous(err)
              ? "it did not answer, so it MAY have gone through. Check the " +
                "dev drawer or Mindbody before charging again"
              : errMessage(err),
            ambiguous: isAmbiguous(err),
          };
          logGiftCardSale({
            outcome: failure.ambiguous ? "unknown" : "no",
            value: unit.cardValue,
            price: charged[i] as number,
            saleId: null,
            clientId: saleClientId,
            staffId: session.staffId,
          });
          /* No retry, no roll back, no refund, and no later card charged
           * on the strength of a broken one. */
          break;
        }
      }
    }
    if (gone) return gone;

    /* T203 review: the approval is spent HERE, the moment this ticket's
     * writes resolved, before the answer is built. `gone` above is the
     * one exit with nothing sold and nothing suppressed, so an approval
     * survives it for the retry; every answer below either took money,
     * MAY have, or was suppressed, and each of those spends it. */
    const approvalFields = await recordApproval(
      cartSale?.saleId ?? sold[0]?.saleId ?? null,
      suppressedKind !== null && cartSale === null && sold.length === 0,
    );

    /* ================================================================
     * T102: T79's record, for the ticket that just resolved.
     *
     * Written here rather than through recordDiscount (which is built
     * further down, out of the single cart's rehearsal) for the same
     * reason T90's carts write their own: this ticket is several
     * Mindbody sales, and the figures are the ticket's, not one cart's.
     * The record is a side effect of an ANSWER: it names what actually
     * landed, so a ticket that broke half way through records the half
     * that stood and the discount that came off it, never the armed
     * figure. One log line always (the T29 charter: a record with no
     * database at all), the receipt row and the client note on top.
     * ================================================================ */
    let discountFields: Record<string, unknown> = {};
    if (discount !== null && compReason !== null) {
      const landedCards = sold.length;
      const suppressedHere =
        suppressedKind !== null && cartSale === null && landedCards === 0;
      /* What came off what actually went through. */
      const offCents =
        (cartSale !== null ? cartOffCents : 0) +
        cardOff.slice(0, landedCards).reduce((n, c) => n + c, 0);
      const off = roundToCents(offCents / 100);
      const onTicket = roundToCents(
        (cartSale?.total ?? 0) + sold.reduce((n, c) => n + c.price, 0),
      );
      const subtotalHere = roundToCents(
        ((cartSale !== null ? subtotalCents(items) : 0) +
          units
            .slice(0, landedCards)
            .reduce((n, u) => n + Math.round(u.amount * 100), 0)) /
          100,
      );
      const line = discountRecordLine({
        discount,
        discounted: off,
        subtotal: subtotalHere,
        paid: onTicket,
        full: false,
        reason: compReason,
        teacherName: teacher?.name ?? null,
      });
      const recordSaleId = cartSale?.saleId ?? sold[0]?.saleId ?? null;
      let noteId: number | null = null;
      const house = houseClientId();
      if (
        !suppressedHere &&
        clientId !== undefined &&
        (house === null || clientId !== house)
      ) {
        const filed = await fileFormulaNote({
          session,
          clientId,
          note: [
            `${line}${teacher ? "." : ""}`,
            recordSaleId ? `Sale ${recordSaleId}.` : null,
          ]
            .filter(Boolean)
            .join(" "),
          route: "/api/checkout formula-note",
          logTag: "[comp]",
        });
        noteId = filed.id;
      }
      console.log(
        `[comp] ${target()} sale=${suppressedHere ? "suppressed" : (recordSaleId ?? "unknown")} ` +
          `client=${clientId ?? "house"} total=${off.toFixed(2)} ` +
          `reason=${JSON.stringify(line)} kind=${compReason.kind} ` +
          `discount=${discount.mode}:${discount.value} ` +
          `off=${off.toFixed(2)} paid=${onTicket.toFixed(2)} ` +
          `shape=lines giftcards=${landedCards} ` +
          teacherLogTag(teacher) +
          (noteId !== null ? ` note=${noteId}` : ""),
      );
      await insertCompReceipt({
        saleId: suppressedHere ? null : recordSaleId,
        cartId: suppressedHere ? null : (cartSale?.cartId ?? null),
        clientId: clientId ?? null,
        totalCents: Math.round(off * 100),
        items: [
          ...(cartSale !== null ? compItems : []),
          ...sold.map((card, i) => ({
            type: "GiftCard",
            id: String((units[i] as GiftCardUnit).productId),
            name: `Gift card ${card.value.toFixed(2)}`,
            quantity: 1,
            price: card.price,
          })),
        ],
        reason: line,
        target: target(),
        suppressed: suppressedHere,
        teacherId: teacher === null ? null : String(teacher.id),
        teacherName: teacher?.name ?? null,
        kind: compReason.kind,
        detail: compReason.detail ? compReason.detail : null,
        formulaNoteId: noteId,
        discountAmount: off,
        discountPercent: discount.mode === "percent" ? discount.value : null,
        saleTotal: onTicket,
      });
      discountFields = {
        discountShape: "lines",
        discount: {
          mode: discount.mode,
          value: discount.value,
          amount: off,
          subtotal: subtotalHere,
          percent: discountPercentLabel(discount, off, subtotalHere),
          full: false,
          reason: compReason,
          teacher: teacher ? { id: teacher.id, name: teacher.name } : null,
        },
      };
    }

    const landedWords: string[] = [
      ...(cartSale !== null
        ? [`the ticket ($${cartSale.total.toFixed(2)})`]
        : []),
      ...sold.map((c) => `a $${c.value.toFixed(2)} gift card`),
    ];

    /* T103: the cart half sold nothing. Answered here, after the record,
     * naming the cards that were never attempted. */
    if (soldNothing !== null) {
      const untried = units
        .map((u) => `the $${u.cardValue.toFixed(2)} gift card`)
        .join(", ");
      return await soldNothingAnswer({
        verdict: soldNothing.verdict,
        saleId: soldNothing.saleId,
        cartId: soldNothing.cartId,
        onClientId: saleClientId,
        paid: soldNothing.paid,
        extra: {
          ...(untried ? { summary: `${untried} was not attempted.` } : {}),
          ...discountFields,
          ...approvalFields,
        },
      });
    }

    if (failure !== null) {
      /* T95 review: what was never attempted. A CARD failed at index
       * sold.length, so everything after it is untried; a CART failure
       * happened before any card, so every card is untried. Slicing from
       * `sold.length + 1` in both cases silently dropped the first card
       * from the sentence when the cart was the thing that broke. */
      const notDone = units
        .slice(cardsAttempted)
        .map((u) => `the $${u.cardValue.toFixed(2)} gift card`);
      return NextResponse.json(
        {
          error: [
            landedWords.length > 0 ? `Sold ${landedWords.join(", ")}.` : "",
            `${failure.what} was NOT sold: ${failure.message}.`,
            notDone.length > 0
              ? `${notDone.join(", ")} was not attempted.`
              : "",
            "Nothing was retried or refunded.",
          ]
            .filter(Boolean)
            .join(" "),
          stage: "checkout",
          ambiguous: failure.ambiguous,
          partial: landedWords.length > 0,
          total: ticketTotal,
          giftCardsSold: sold,
          ...(cartSale !== null ? { cartSold: cartSale } : {}),
          ...discountFields,
          ...approvalFields,
        },
        { status: 502 },
      );
    }
    if (suppressedKind !== null) {
      return NextResponse.json({
        ok: false,
        suppressed: suppressedKind,
        ...(landedWords.length > 0
          ? {
              summary:
                `Sold ${landedWords.join(", ")}. The rest was not sent to ` +
                `Mindbody (${suppressedKind}).`,
              giftCardsSold: sold,
            }
          : {}),
        ...discountFields,
        ...approvalFields,
        ...actorFields({
          actorFallback: fallbackNote,
          staffSessionEnded: false,
        }),
      });
    }
    return NextResponse.json({
      ok: true,
      method: method as Method,
      total: ticketTotal,
      saleId: cartSale?.saleId ?? sold[0]?.saleId ?? null,
      cartId: cartSale?.cartId ?? null,
      /* What the done screen shows large, one per card: the id to write
       * on it and what it is worth. The done screen and the emailed
       * receipt are the only two places the id is meant to be read. */
      giftCardsSold: sold,
      ...(cartSale !== null ? { cartSold: cartSale } : {}),
      receiptRequested: sendEmail,
      emailReceipt: sendEmail ? receiptConfirmed : null,
      ...discountFields,
      ...approvalFields,
      ...actorFields({ actorFallback: fallbackNote, staffSessionEnded: false }),
    });
  }

  /* ==================================================================
   * T90: lines bought for another client.
   *
   * Pete: "a client can purchase something for another client (like a
   * membership, pass, etc.) that option needs to exist in the app." One
   * ClientId per Mindbody cart and no per-item recipient, so this ticket
   * is one sale PER recipient, run SEQUENTIALLY (the paying client's
   * cart first) in this one request: one tap, one flight, and each cart
   * rehearsed before any of them is charged.
   *
   * Honest partial results are the whole point of the block below:
   * nothing is retried, rolled back or refunded, and when cart two fails
   * after cart one charged the answer names both.
   * ================================================================== */
  /* T90 review: a line "for" the client paying is that client's own. */
  const groups = groupByRecipient(items, saleClientId);
  if (groups.length > 1 || groups[0]?.forClientId != null) {
    /* Display names for the wording only. They arrive beside the items
     * (like T43's `name`), are never forwarded to Mindbody, and no
     * decision is made on them: the carts are addressed by id. */
    const rawItems: unknown[] = Array.isArray(payload?.items)
      ? payload.items
      : [];
    const indexOf = new Map<CartLine, number>();
    items.forEach((line, i) => indexOf.set(line, i));
    const trimmed = (v: unknown): string | null =>
      typeof v === "string" && v.trim() ? v.trim().slice(0, 120) : null;
    const nameOfLine = (line: CartLine): string => {
      const raw = rawItems[indexOf.get(line) ?? -1] as
        | Record<string, unknown>
        | undefined;
      return trimmed(raw?.["name"]) ?? `${line.type} ${line.metadataId}`;
    };
    const nameOfGroup = (group: (typeof groups)[number]): string => {
      if (group.forClientId === null) {
        /* The payer's own name when the browser sent it, for the same
         * reason the recipients' names ride along: the sentence a
         * teacher reads should name people. Display only. */
        const named = trimmed(payload?.clientName);
        if (named) return named;
        return clientId ? "the client on the sale" : "the walk-in account";
      }
      for (const line of group.items) {
        const raw = rawItems[indexOf.get(line) ?? -1] as
          | Record<string, unknown>
          | undefined;
        const named = trimmed(raw?.["forClientName"]);
        if (named) return named;
      }
      return `client ${group.forClientId}`;
    };
    const itemsOf = (group: (typeof groups)[number]): string =>
      group.items.map(nameOfLine).join(", ");

    /* A split cannot be spread over carts: its two legs sum to ONE
     * total, and there is no matrix of legs against recipients here.
     * Refused in words rather than guessed at. */
    if (split !== null) {
      return NextResponse.json(
        {
          error:
            "A split payment cannot pay for a line bought for another " +
            "client. Take one tender for the whole ticket, or sell the " +
            "other client's line on its own. Nothing was charged.",
          stage: "method",
        },
        { status: 409 },
      );
    }
    /* The card on file and the account balance belong to the client
     * paying, and a recipient's cart cannot draw on them: v6 has no
     * per-item payer, and PayerClientId needs a stored "Pays for"
     * relationship (T63). Never attempted, so no refusal has to be read
     * as proof it charged nothing. */
    if (method === "storedcard" || method === "credit") {
      return NextResponse.json(
        {
          error:
            "The card on file pays only for the client on the sale. Take " +
            "cash, a card at the reader, or a gift card for lines bought " +
            "for someone else. Nothing was charged.",
          stage: "method",
        },
        { status: 409 },
      );
    }
    /* T93 x T90 review (Pete, 2026-09-14: "Allow two charges."): a typed
     * card DOES pay a ticket holding a line for another client. This
     * branch is one Mindbody cart per recipient, so the card is charged
     * once per cart, each for that cart's own rehearsed total, in the
     * T90 order (the payer's cart first), whatever that total is (T238:
     * no card floor). A cart that would charge the card nothing is
     * refused below, once every cart has been priced and before any is
     * charged, and a second charge refused or ambiguous after the first stood is
     * reported as exactly that by the loop's existing wording: never
     * retried, never refunded. */

    const perCart =
      discount === null
        ? groups.map(() => null)
        : splitDiscount(items, discount, groups);

    /* Every cart is rehearsed BEFORE any is charged, so a cart Mindbody
     * will not price stops the whole ticket with nothing spent. */
    const rehearsed: {
      group: (typeof groups)[number];
      clientId: string;
      discount: Discount | null;
      total: number;
      subtotal: number;
      discounted: number;
    }[] = [];
    for (const [i, group] of groups.entries()) {
      const cartClientId = group.forClientId ?? saleClientId;
      const cartDiscount = perCart[i] ?? null;
      let cartPriced;
      try {
        cartPriced = await rehearseCheckout(
          group.items,
          cartClientId,
          cartDiscount,
        );
      } catch (err) {
        return NextResponse.json(
          { error: errMessage(err), stage: "rehearsal" },
          { status: 502 },
        );
      }
      if (cartPriced.suppressed) {
        /* T90 review: one suppressed cart suppresses the whole ticket,
         * BEFORE any of them is charged. Dry run suppresses every cart
         * anyway; the write guard judges each by its own client id, so
         * the listed cart could have gone out alone, and deliberately
         * does not: a ticket the teacher rang up as one sale must not
         * half exist because a test rail let one client through. The
         * sentence names the cart that stopped it, since otherwise
         * nothing on screen says which. */
        const kind = await suppressionKind();
        return NextResponse.json({
          ok: false,
          suppressed: kind,
          summary:
            `Nothing was sent to Mindbody (${kind}). The cart for ` +
            `${nameOfGroup(group)} was suppressed, and a ticket holding a ` +
            "line for another client goes out whole or not at all.",
        });
      }
      if (cartPriced.disagrees || cartPriced.grandTotal === null) {
        return NextResponse.json(
          {
            error:
              `${nameOfGroup(group)}: ` +
              (cartPriced.discountDisagrees
                ? `the discount disagrees: ours $${cartPriced.expectedDiscount.toFixed(2)}, ` +
                  `Mindbody's $${(cartPriced.discountTotal ?? 0).toFixed(2)}. `
                : "totals disagree between our math and Mindbody's. ") +
              "Nothing was charged; this is a bug to report, not a state " +
              "to charge from.",
            stage: "rehearsal",
          },
          { status: 409 },
        );
      }
      rehearsed.push({
        group,
        clientId: cartClientId,
        discount: cartDiscount,
        total: cartPriced.grandTotal,
        subtotal: cartPriced.expectedSubtotal,
        discounted: cartPriced.expectedDiscount,
      });
    }
    /* The armed discount must arrive at Mindbody whole: the carts' own
     * discounts, as Mindbody just priced them, have to sum to the cent
     * to the figure the teacher armed, or nothing goes out. */
    if (discount !== null) {
      const armedCents = discountCents(items, discount);
      const sumCents = rehearsed.reduce(
        (n, c) => n + Math.round(c.discounted * 100),
        0,
      );
      if (sumCents !== armedCents) {
        return NextResponse.json(
          {
            error:
              `The discount splits to $${(sumCents / 100).toFixed(2)} across ` +
              `the carts but was armed at $${(armedCents / 100).toFixed(2)}. ` +
              "Nothing was charged; this is a bug to report, not a state " +
              "to charge from.",
            stage: "rehearsal",
          },
          { status: 409 },
        );
      }
    }
    const ticketTotal = roundToCents(
      rehearsed.reduce((n, c) => n + c.total, 0),
    );
    /* The whole ticket's pre-tax figures, as the carts were just priced:
     * what the answer's `discount` block reports. */
    const ticketSubtotal = roundToCents(
      rehearsed.reduce((n, c) => n + c.subtotal, 0),
    );
    const ticketDiscounted = roundToCents(
      rehearsed.reduce((n, c) => n + c.discounted, 0),
    );
    if (
      typeof cashTendered === "number" &&
      method === "cash" &&
      cashTendered < ticketTotal
    ) {
      return NextResponse.json(
        { error: "Tendered cash is less than the total." },
        { status: 400 },
      );
    }
    /* Each cart is its OWN authorization on the same card, for exactly
     * that cart's total (T238 retired the $10 floor that used to apply
     * per cart here). A cart that comes to nothing cannot be a card
     * charge, so it is refused after every cart has been priced and
     * before any has been charged; the sentence names the cart, since
     * otherwise nothing on screen says which one stopped it. */
    if (method === "typedcard") {
      const nothing = rehearsed.find((c) => !cardChargeable(c.total));
      if (nothing !== undefined) {
        return NextResponse.json(
          {
            error:
              `The cart for ${nameOfGroup(nothing.group)} comes to ` +
              `${nothing.total.toFixed(2)}, and a typed card is charged ` +
              "once per cart, so that cart would charge the card nothing. " +
              "Take cash for this ticket, or sell that line on its own. " +
              "Nothing was charged.",
            stage: "method",
          },
          { status: 409 },
        );
      }
    }
    /* T83's gift card does not care whose cart it pays, so it pays all of
     * them: ONE live balance read against the whole ticket (a read, so a
     * refusal here charged nothing), and then each cart's own share. */
    if (method === "giftcard") {
      const refusedCard = await giftCardRefusal(
        giftCardNumber as string,
        ticketTotal,
        "total",
      );
      if (refusedCard) return refusedCard;
    }

    /** One cart's outcome, in the order the carts ran. */
    const sales: {
      forClientId: string | null;
      clientId: string;
      name: string;
      items: string;
      productIds: string[];
      total: number;
      saleId: string | null;
      cartId: string | null;
      suppressed: string | null;
    }[] = [];
    let failure: { name: string; message: string; ambiguous: boolean } | null =
      null;
    let fallbackNote: ActorFallback | null = null;
    let sessionEnded = false;
    let gone: Response | null = null;
    /** T103: the cart whose answer did not hold it. Like a failure, it
     *  stops the ticket where it happened: no later cart is charged on
     *  the strength of a sale that sold nothing. */
    let soldNothing: {
      verdict: BasketVerdict;
      saleId: string | null;
      cartId: string | null;
      clientId: string;
      paid: number;
    } | null = null;

    for (const cart of rehearsed) {
      const startedAt = new Date();
      const isComp = method === "comp";
      try {
        const run = await runAsActor(
          session,
          "/api/checkout",
          (actor) =>
            isComp
              ? checkoutCart(
                  cart.group.items,
                  cart.clientId,
                  [],
                  actor,
                  sendEmail,
                  cart.discount,
                )
              : checkoutCart(
                  cart.group.items,
                  cart.clientId,
                  method === "giftcard"
                    ? {
                        type: "GiftCard",
                        amount: cart.total,
                        cardNumber: giftCardNumber as string,
                      }
                    : method === "typedcard"
                      ? {
                          /* T93 review: this cart's own authorization on
                           * the card, for the total Mindbody just
                           * rehearsed for it. */
                          type: "CreditCard",
                          amount: cart.total,
                          card: typedCard as TypedCard,
                        }
                      : { type: "Cash", amount: cart.total },
                  actor,
                  sendEmail,
                  cart.discount,
                ),
          /* A comp is never redone as the studio account (T49). */
          isComp ? { fallback: false } : undefined,
        );
        const outcome = run.result;
        if (run.actorFallback) fallbackNote = run.actorFallback;
        if (run.staffSessionEnded) sessionEnded = true;
        const ids =
          outcome.suppressed !== null
            ? { saleId: null, cartId: null, purchasedItems: null }
            : await (async () => {
                const found = await latestSale(cart.clientId, startedAt);
                return {
                  saleId:
                    found.id === null ? outcome.saleId : String(found.id),
                  cartId: outcome.saleId,
                  purchasedItems: found.purchasedItems,
                };
              })();
        /* T103: what this cart's own sale holds, asserted against this
         * cart's own lines, before the next cart is charged. */
        const verdict = basketVerdict(
          cart.group.items,
          outcome,
          ids.purchasedItems,
          ids.saleId,
        );
        if (verdict !== null && !verdict.ok) {
          soldNothing = {
            verdict,
            saleId: ids.saleId,
            cartId: ids.cartId,
            clientId: cart.clientId,
            paid: isComp ? 0 : cart.total,
          };
        }
        sales.push({
          forClientId: cart.group.forClientId,
          clientId: cart.clientId,
          name: nameOfGroup(cart.group),
          items: itemsOf(cart.group),
          productIds: cart.group.items.map((l) => String(l.metadataId)),
          total: isComp ? 0 : cart.total,
          saleId: ids.saleId,
          cartId: ids.cartId,
          suppressed: outcome.suppressed,
        });
        /* T79's record, per cart: each cart IS a sale, so each one's
         * discount is filed on its own client with its own figures. */
        if (discount !== null && compReason !== null) {
          const paid = isComp ? 0 : cart.total;
          const line = discountRecordLine({
            discount,
            discounted: cart.discounted,
            subtotal: cart.subtotal,
            paid,
            full,
            reason: compReason,
            teacherName: teacher?.name ?? null,
          });
          const suppressedHere = outcome.suppressed !== null;
          let noteId: number | null = null;
          const house = houseClientId();
          if (
            !suppressedHere &&
            cart.clientId !== house
          ) {
            const filed = await fileFormulaNote({
              session,
              clientId: cart.clientId,
              note: [
                `${line}${teacher ? "." : ""}`,
                ids.saleId ? `Sale ${ids.saleId}.` : null,
              ]
                .filter(Boolean)
                .join(" "),
              route: "/api/checkout formula-note",
              logTag: "[comp]",
            });
            noteId = filed.id;
          }
          console.log(
            `[comp] ${target()} sale=${suppressedHere ? "suppressed" : (ids.saleId ?? "unknown")} ` +
              `client=${cart.clientId} total=${cart.discounted.toFixed(2)} ` +
              `reason=${JSON.stringify(line)} kind=${compReason.kind} ` +
              `discount=${discount.mode}:${discount.value} ` +
              `off=${cart.discounted.toFixed(2)} paid=${paid.toFixed(2)} ` +
              `shape=lines for=${cart.group.forClientId ?? "self"} ` +
              teacherLogTag(teacher) +
              (noteId !== null ? ` note=${noteId}` : ""),
          );
          await insertCompReceipt({
            saleId: suppressedHere ? null : ids.saleId,
            cartId: suppressedHere ? null : ids.cartId,
            clientId: cart.clientId,
            totalCents: Math.round(cart.discounted * 100),
            items: cart.group.items.map((l) => ({
              type: l.type,
              id: String(l.metadataId),
              name: nameOfLine(l),
              quantity: l.quantity,
              price: l.price,
            })),
            reason: line,
            target: target(),
            suppressed: suppressedHere,
            teacherId: teacher === null ? null : String(teacher.id),
            teacherName: teacher?.name ?? null,
            kind: compReason.kind,
            detail: compReason.detail ? compReason.detail : null,
            formulaNoteId: noteId,
            discountAmount: cart.discounted,
            discountPercent: discount.mode === "percent" ? discount.value : null,
            saleTotal: paid,
          });
        }
        /* The record above is written first (this cart IS a sale, and a
         * discount on it is on the studio either way), then the ticket
         * stops here. */
        if (soldNothing !== null) break;
      } catch (err) {
        const ended = staffSessionEndedResponse(err);
        if (ended && sales.length === 0) {
          gone = ended;
          break;
        }
        failure = {
          name: nameOfGroup(cart.group),
          message: isAmbiguous(err)
            ? "it did not answer, so it MAY have gone through. Check the " +
              "dev drawer or Mindbody before charging again"
            : errMessage(err),
          ambiguous: isAmbiguous(err),
        };
        /* Nothing after a failure runs: no retry, no roll back, no
         * refund, and no later cart charged on the strength of a broken
         * one. */
        break;
      }
    }
    if (gone) return gone;

    /* T203 review: the approval is spent HERE, once this ticket's carts
     * resolved and before any answer below (the sold-nothing stop, the
     * failure, the suppressed and the done answer) is built. `gone` is
     * the one exit with no cart attempted, so an approval survives it. */
    const approvalFields = await recordApproval(
      sales.find((sale) => sale.suppressed === null)?.saleId ?? null,
      sales.every((sale) => sale.suppressed !== null),
    );

    /* T93 review: "keep on file" stores the card ONCE, on the attached
     * client, after that client's own cart has gone through; a recipient
     * never gets the card, and a ticket whose carts all failed stores
     * nothing. `keep` was refused above without an attached client, so
     * there is somebody to keep it for. A ticket made entirely of lines
     * for other people has no payer cart at all, and then the first cart
     * that stood is what the store waits on: the card was used, and the
     * teacher asked for it to be kept. */
    let typedKeep: Record<string, unknown> = {};
    const typedFour =
      method === "typedcard" && typedCard !== null
        ? { typedCard: { lastFour: typedCardLastFour(typedCard.number) } }
        : {};
    if (method === "typedcard" && typedCard?.keep === true) {
      const payerCart = sales.find((sale) => sale.forClientId === null);
      const waitOn = payerCart ?? sales[0];
      if (waitOn !== undefined && waitOn.suppressed === null) {
        typedKeep = await keepTypedCard(typedCard);
      }
    }

    const landed = sales.filter((sale) => sale.suppressed === null);
    const suppressedSales = sales.filter((sale) => sale.suppressed !== null);
    /* T103: one cart's answer did not hold that cart. The ticket stopped
     * there, so what is reported is the cart that took the money, the
     * carts that stood before it, and the ones never attempted; nothing
     * is retried and nothing is refunded. */
    if (soldNothing !== null) {
      const untried = rehearsed
        .slice(sales.length)
        .map((c) => `${itemsOf(c.group)} for ${nameOfGroup(c.group)}`)
        .join("; ");
      return await soldNothingAnswer({
        verdict: soldNothing.verdict,
        saleId: soldNothing.saleId,
        cartId: soldNothing.cartId,
        onClientId: soldNothing.clientId,
        paid: soldNothing.paid,
        extra: {
          sales,
          ...(untried ? { summary: `${untried} was not attempted.` } : {}),
          ...(sessionEnded ? { staffSessionEnded: true } : {}),
        },
      });
    }
    const said = (list: typeof sales): string =>
      list
        .map((sale) => `${sale.items} for ${sale.name}`)
        .join("; ");
    const soldLine = landed.length > 0 ? `Sold ${said(landed)}.` : "";
    const suppressedLine =
      suppressedSales.length > 0
        ? `${said(suppressedSales)} was not sent to Mindbody ` +
          `(${suppressedSales[0]?.suppressed}).`
        : "";

    if (failure !== null) {
      const notSold = rehearsed
        .slice(sales.length)
        .map((c) => `${itemsOf(c.group)} for ${nameOfGroup(c.group)}`)
        .join("; ");
      return NextResponse.json(
        {
          error: [
            soldLine,
            suppressedLine,
            `${notSold} was NOT sold: ${failure.message}.`,
            "Nothing was retried or refunded.",
          ]
            .filter(Boolean)
            .join(" "),
          stage: "checkout",
          ambiguous: failure.ambiguous,
          partial: landed.length > 0,
          sales,
          total: ticketTotal,
          ...typedFour,
          ...typedKeep,
          ...approvalFields,
          ...(sessionEnded ? { staffSessionEnded: true } : {}),
        },
        { status: 502 },
      );
    }
    if (landed.length === 0) {
      /* Every cart suppressed: the ordinary suppressed answer, which the
       * screen renders amber and never as a sale. */
      return NextResponse.json({
        ok: false,
        suppressed: sales[0]?.suppressed ?? (await suppressionKind()),
        sales,
        ...approvalFields,
        ...actorFields({
          actorFallback: fallbackNote,
          staffSessionEnded: sessionEnded,
        }),
      });
    }
    if (suppressedSales.length > 0) {
      /* Mixed, and the write guard judges each cart by its own client
       * id, so this is reachable: some carts went out and some did not.
       * Never reported as done. */
      return NextResponse.json({
        ok: false,
        suppressed: suppressedSales[0]?.suppressed,
        summary: `${soldLine} ${suppressedLine}`.trim(),
        sales,
        total: ticketTotal,
        ...typedFour,
        ...typedKeep,
        ...approvalFields,
        ...actorFields({
          actorFallback: fallbackNote,
          staffSessionEnded: sessionEnded,
        }),
      });
    }
    return NextResponse.json({
      ok: true,
      method: method as Method,
      total: method === "comp" ? 0 : ticketTotal,
      /* The ticket's own sale ids, one per recipient; `saleId` stays the
       * first cart's so every existing reader keeps working. */
      saleId: sales[0]?.saleId ?? null,
      cartId: sales[0]?.cartId ?? null,
      sales,
      carts: sales.length,
      ...(method === "giftcard"
        ? { giftCard: { lastFour: giftCardLastFour(giftCardNumber as string) } }
        : {}),
      ...typedFour,
      ...typedKeep,
      ...approvalFields,
      receiptRequested: sendEmail,
      emailReceipt: null,
      ...(discount !== null && compReason !== null
        ? {
            discountShape: "lines",
            discount: {
              mode: discount.mode,
              value: discount.value,
              amount: ticketDiscounted,
              subtotal: ticketSubtotal,
              percent: discountPercentLabel(
                discount,
                ticketDiscounted,
                ticketSubtotal,
              ),
              full,
              reason: compReason,
              teacher: teacher ? { id: teacher.id, name: teacher.name } : null,
            },
          }
        : {}),
      ...actorFields({
        actorFallback: fallbackNote,
        staffSessionEnded: sessionEnded,
      }),
    });
  }

  /* Step 1, every path: the Test: true rehearsal, which is also where
   * the AUTHORITATIVE total comes from. The browser's number is never
   * trusted; the amount charged below is the one Mindbody just priced.
   * T79: rehearsed WITH the discount lines the real call will carry, so
   * the total is the discounted one and the DiscountTotal check runs.
   * A cart Mindbody will not accept fails HERE, before any money moves,
   * and the failure costs nothing. */
  let priced;
  try {
    /* T112: the ONE thing an "attempt" override changes. The rehearsal
     * has always run on the service account (rehearseCheckout), and the
     * service account is the one whose refusal put the teacher here, so
     * asking it again would fail the sale before the teacher's own token
     * was ever asked. The charge below already runs under that token
     * (T49). Every other rail is untouched: this is still a `Test: true`
     * call, its total is still the only one that may be charged, and
     * T75's assertion still runs against it. */
    const rehearsalActor =
      override?.mode === "attempt" ? actorOf(session) : null;
    if (promotionCode !== null) {
      /* T220: rehearsed WITH the code, judged by Mindbody. Never a
       * discount beside it (refused above), so this is the same Test
       * call with one key more. A code the rehearsal refuses or takes
       * nothing off for refuses the SALE: the price the teacher quoted
       * had the code in it, and charging the uncoded total on the same
       * tap would be a different sale from the one on the screen. */
      const judged = await priceCartWithPromotion(
        items,
        saleClientId,
        rehearsalActor,
        promotionCode,
      );
      if (!judged.priced.suppressed && !judged.promotion.applied) {
        return NextResponse.json(
          {
            error:
              `${judged.promotion.refusal ?? "Mindbody did not accept that code."} ` +
              "The code was not applied and nothing was charged.",
            stage: "rehearsal",
            reason: "promotion",
            promotion: judged.promotion,
          },
          { status: 409 },
        );
      }
      priced = judged.priced;
      if (judged.promotion.applied) promo.applied = judged.promotion;
    } else {
      priced = await rehearseCheckout(
        items,
        saleClientId,
        discount,
        rehearsalActor,
      );
    }
  } catch (err) {
    return NextResponse.json(
      { error: errMessage(err), stage: "rehearsal" },
      { status: 502 },
    );
  }
  if (priced.suppressed) {
    /* The rehearsal never left the building, so the real write would not
     * either. Report suppression for the whole checkout; nothing was
     * charged and no total exists. */
    return NextResponse.json({
      ok: false,
      suppressed: await suppressionKind(),
    });
  }
  if (priced.disagrees || priced.grandTotal === null) {
    return NextResponse.json(
      {
        error: priced.discountDisagrees
          ? `The discount disagrees: ours $${priced.expectedDiscount.toFixed(2)}, ` +
            `Mindbody's $${(priced.discountTotal ?? 0).toFixed(2)}. Nothing was ` +
            "charged; this is a bug to report, not a state to charge from."
          : "Totals disagree between our math and Mindbody's. Nothing was " +
            "charged; this is a bug to report, not a state to charge from.",
        stage: "rehearsal",
      },
      { status: 409 },
    );
  }
  const total = priced.grandTotal;
  /* T297: the fee line's quantity must be the fee on what the sale costs
   * WITHOUT it, by the same rule the ticket used. The line is $0.01 tax
   * exempt (checked above), so the sale without it is the total less its
   * quantity in cents. A ticket priced before the total moved is refused
   * rather than charged a fee nobody saw. */
  const feeLine = feeLines[0];
  if (feeLine !== undefined && feeRule !== null) {
    const totalCentsNow = Math.round(total * 100);
    /* T302: only an amount the studio has a product for carries a fee
     * (src/lib/sale.ts cardFeeFamily; the rehearsal just read it). */
    const family = await cardFeeFamily().catch(() => null);
    const want = sellableCardFeeCents(totalCentsNow - feeLine.quantity, family);
    if (want !== feeLine.quantity) {
      console.warn(
        `[card-fee] refused: line ${feeLine.quantity}c, rule ${want}c on ${(totalCentsNow - feeLine.quantity) / 100}`,
      );
      return NextResponse.json(
        {
          error:
            want === 0
              ? "This sale carries no card fee. Take the fee off and charge again. Nothing was charged."
              : `The card processing fee on this sale is $${(want / 100).toFixed(2)}, not $${(feeLine.quantity / 100).toFixed(2)}. Nothing was charged; charge again.`,
          stage: "rehearsal",
          reason: "cardfee",
        },
        { status: 409 },
      );
    }
  }

  /* T49: the ids a real sale is answered with. `cartId` is
   * ShoppingCart.Id, the GUID every path has always answered as
   * `saleId`; `saleId` becomes the numeric Sale.Id when the lookup finds
   * one and stays the GUID when it does not. Never called for a
   * suppressed write (there is no sale to find). `startedAt` is taken
   * here, before any write below goes out: a sale timed before it is
   * not this one (review). */
  const startedAt = new Date();
  const saleIds = async (
    cartId: string | null,
  ): Promise<{
    saleId: string | null;
    cartId: string | null;
    /** T103: the found sale's own `PurchasedItems`, from the read this
     *  lookup already makes, for the answers that carried no basket of
     *  their own. Null when the sale was not found. */
    purchasedItems: unknown[] | null;
  }> => {
    if (cartId === null) {
      return { saleId: null, cartId: null, purchasedItems: null };
    }
    const found = await latestSale(saleClientId, startedAt);
    return {
      saleId: found.id === null ? cartId : String(found.id),
      cartId,
      purchasedItems: found.purchasedItems,
    };
  };

  /** T103, for the eight single-cart paths: the stop when the answer to
   *  the charge does not hold the ticket, or null when it does (and when
   *  nothing was sent at all). Called after the record is written and
   *  before the completed-sale answer, never in place of the suppression
   *  branch: a suppressed write sold nothing because it never went. */
  const basketStop = async (
    lines: readonly CartLine[],
    outcome: CheckoutOutcome,
    ids: { saleId: string | null; cartId: string | null; purchasedItems: unknown[] | null },
    paid: number | null,
    extra?: Record<string, unknown>,
  ): Promise<NextResponse | null> => {
    const verdict = basketVerdict(
      lines,
      outcome,
      ids.purchasedItems,
      ids.saleId,
    );
    if (verdict === null || verdict.ok) return null;
    return await soldNothingAnswer({
      verdict,
      saleId: ids.saleId,
      cartId: ids.cartId,
      onClientId: saleClientId,
      paid,
      ...(extra ? { extra } : {}),
    });
  };

  /* A PRESENT tendered amount below the total is a short tender, zero
   * included ("" was never sent; an explicit 0 is an entry). Display-only
   * or not, the server refuses to record a cash sale the drawer cannot
   * cover. */
  if (
    typeof cashTendered === "number" &&
    method === "cash" &&
    cashTendered < total
  ) {
    return NextResponse.json(
      { error: "Tendered cash is less than the total." },
      { status: 400 },
    );
  }

  /* ------------------------ T79: the record -------------------------
   * T43: ALWAYS one server log line, so a discount is on record even
   * with no database (the T29 charter: DATABASE_URL unset runs on
   * fallbacks); the table row on top of it when there is one. Written
   * only once the Mindbody call has resolved, with the sale id it
   * returned, or `suppressed` for a write the guard or dry run ate.
   * Nothing here touches the payload, the single flight or the outcome
   * wording: the record is a side effect of an answer, never a step
   * before one. The wording is discountRecordLine's, the one place it
   * lives ("Discount $60.00 (60%) on $100.00, paid $40.00: Trade,
   * massage swap. By Kim Farrell", or "Comped $100.00: ..." at 100%).
   *
   * `subtotal` and `discounted` are the pre-tax figures the server
   * spread (expectedSubtotal and expectedDiscount, which the rehearsal
   * just proved equal to Mindbody's SubTotal and DiscountTotal); `paid`
   * is Mindbody's grand total, what the client pays. */
  const subtotal = priced.expectedSubtotal;
  const discounted = priced.expectedDiscount;
  const recordLine = (paid: number): string =>
    compReason === null || discount === null
      ? ""
      : discountRecordLine({
          discount,
          discounted,
          subtotal,
          paid,
          full,
          reason: compReason,
          teacherName: teacher?.name ?? null,
        });
  /* T45: the log line's data tags, on every [comp] line. */
  const compTags = (paid: number, shape: DiscountShape) =>
    `reason=${JSON.stringify(recordLine(paid))} ` +
    `kind=${compReason?.kind ?? "none"} ` +
    `discount=${discount ? `${discount.mode}:${discount.value}` : "none"} ` +
    `off=${discounted.toFixed(2)} paid=${paid.toFixed(2)} shape=${shape} ` +
    teacherLogTag(teacher);

  /* T45: the note on the client. Mindbody's checkout carries no notes
   * field, but a client has Formula Notes (`POST
   * /client/addclientformulanote`, client.yml), which is where a record
   * of the discount belongs for the studio's own eyes; on site 471,
   * which has them disabled, the same sentence lands as a T58-signed
   * Notes entry (T62, src/lib/formulanote.ts). Filed only after a REAL
   * sale (not suppressed, not refused, not ambiguous) for a NAMED
   * client: the house client is a catch-all and a note on it names
   * nobody. The write itself goes through mindbody() with the client
   * id in the options, as the signed-in teacher with the ordinary
   * fallback, bounded to FORMULA_NOTE_WAIT_MS, never throwing. It runs
   * AFTER the outcome is decided and can never change it: the sale
   * already happened, so a failure here is one log line and a null on
   * the receipt. */
  const fileDiscountNote = async (
    saleId: string | null,
    paid: number,
  ): Promise<{ id: number | null; via: "formula" | "notes" | null }> => {
    const none = { id: null, via: null };
    if (compReason === null) return none;
    const house = houseClientId();
    if (clientId === undefined || (house !== null && clientId === house)) {
      console.log(`[comp] formula-note skipped: house client`);
      return none;
    }
    const note = [
      `${recordLine(paid)}${teacher ? "." : ""}`,
      saleId ? `Sale ${saleId}.` : null,
    ]
      .filter(Boolean)
      .join(" ");
    const filed = await fileFormulaNote({
      session,
      clientId,
      note,
      route: "/api/checkout formula-note",
      logTag: "[comp]",
    });
    return { id: filed.id, via: filed.via };
  };

  /**
   * T94: the overdraft this charge actually IS, filled in by whichever
   * credit check found the balance short with a PIN behind it. Null until
   * then, so a sale that stayed inside the balance records nothing even
   * when a token was presented.
   */
  let overdraft: {
    charged: number;
    balance: number;
    teacher: TeacherIdentity;
  } | null = null;

  /**
   * T94: the record of an overdraft, once the charge it describes has
   * resolved. One server log line ALWAYS (the teacher's staff id and the
   * shortfall, never the token), and on a real sale for a named client
   * the same sentence filed on the client the way a comp's reason is
   * (T45, with T62's Notes fallback), through mindbody() with the client
   * id so dry run and the write guard apply to it as to any write. It is
   * filed AFTER the money moved and can never change that outcome; a
   * suppressed sale files nothing, and says so.
   */
  const recordOverdraft = async (
    saleId: string | null,
    suppressed: boolean,
  ): Promise<Record<string, unknown>> => {
    if (overdraft === null) return {};
    const short = roundToCents(overdraft.charged - overdraft.balance);
    console.log(
      `[overdraft] ${target()} sale=${suppressed ? "suppressed" : (saleId ?? "unknown")} ` +
        `client=${clientId ?? "house"} charged=${overdraft.charged.toFixed(2)} ` +
        `balance=${overdraft.balance.toFixed(2)} short=${short.toFixed(2)} ` +
        `teacher=${overdraft.teacher.id}`,
    );
    let via: "formula" | "notes" | null = null;
    const house = houseClientId();
    const onHouse = clientId !== undefined && house !== null && clientId === house;
    if (onHouse) console.log(`[overdraft] note skipped: house client`);
    if (!suppressed && clientId !== undefined && !onHouse) {
      /* T94 review: an account can already be negative when it is
       * charged again, and "$-5.00" is not how money reads. */
      const usd = (n: number) =>
        `${n < 0 ? "-" : ""}$${Math.abs(n).toFixed(2)}`;
      const note =
        `Account charged ${usd(overdraft.charged)} against a ` +
        `${usd(overdraft.balance)} balance, authorized by ` +
        `${overdraft.teacher.name || `staff ${overdraft.teacher.id}`}.` +
        (saleId ? ` Sale ${saleId}.` : "");
      const filed = await fileFormulaNote({
        session,
        clientId,
        note,
        route: "/api/checkout overdraft-note",
        logTag: "[overdraft]",
      });
      via = filed.via;
    }
    return {
      overdraft: {
        charged: overdraft.charged,
        balanceBefore: overdraft.balance,
        shortfall: short,
        teacher: overdraft.teacher.name,
        noteVia: via,
      },
    };
  };

  /**
   * T112: the record of an override, once the charge it describes has
   * resolved. This matters more than the button does: an override is
   * exactly the thing the studio will go looking for months later, and
   * the whole story has to be in one sentence rather than spread over a
   * log nobody keeps. ALWAYS one server log line, and on a real sale for
   * a named client the same sentence filed on the client the way a
   * comp's reason is (T45, with T62's Notes fallback), through
   * mindbody() with the client id so dry run and the write guard apply
   * to it as to any write.
   *
   * It runs AFTER the money moved and can never change that outcome. It
   * is idempotent, because it is reached from recordDiscount, which the
   * paths below call once each: a second call would file a second note
   * for one sale.
   */
  let overrideRecorded = false;
  const recordOverride = async (
    saleId: string | null,
    suppressed: boolean,
  ): Promise<Record<string, unknown>> => {
    if (override === null || overrideRecorded) return {};
    overrideRecorded = true;
    const note = overrideRecordLine({
      ask: override,
      teacherName: overrideTeacher?.name ?? null,
      saleId: suppressed ? null : saleId,
      substitute:
        substitution === null
          ? null
          : {
              name: substitution.name,
              price: substitution.price,
              sellAt: substitution.sellAt,
              discount: substitution.discount,
            },
    });
    console.log(
      `[override] ${target()} mode=${override.mode} ` +
        `sale=${suppressed ? "suppressed" : (saleId ?? "unknown")} ` +
        `client=${clientId ?? "house"} pass=${override.metadataId} ` +
        `substitute=${substitution?.metadataId ?? "none"} ` +
        `reason=${JSON.stringify(note)} kind=${override.reason.kind} ` +
        teacherLogTag(overrideTeacher),
    );
    let via: "formula" | "notes" | null = null;
    const house = houseClientId();
    const onHouse = clientId !== undefined && house !== null && clientId === house;
    if (onHouse) console.log(`[override] note skipped: house client`);
    if (!suppressed && clientId !== undefined && !onHouse) {
      const filed = await fileFormulaNote({
        session,
        clientId,
        note,
        route: "/api/checkout override-note",
        logTag: "[override]",
      });
      via = filed.via;
    }
    return {
      override: {
        mode: override.mode,
        pass: override.pass || override.metadataId,
        teacher: overrideTeacher?.name ?? null,
        noteVia: via,
        ...(substitution === null
          ? {}
          : {
              substitute: {
                name: substitution.name,
                price: substitution.price,
                sellAt: substitution.sellAt,
                discount: substitution.discount,
                sentence: substituteSentence(substitution),
              },
            }),
      },
    };
  };

  /** After any path's write resolved: the note (real sales only), the
   *  log line and the receipt row. Answers the fields the response
   *  carries for a discounted sale, or nothing when there is none.
   *  T112: and the override's own record, which every path reaches
   *  through here. */
  const recordDiscount = async (o: {
    saleId: string | null;
    cartId: string | null;
    suppressed: boolean;
    paid: number;
    shape: DiscountShape;
    /** The comp-payment shape comps the whole undiscounted total, tax
     *  included; that is the amount on the studio for that shape. */
    onStudio: number;
  }): Promise<Record<string, unknown>> => {
    const over = {
      ...(await recordApproval(o.saleId, o.suppressed)),
      ...(await recordOverride(o.saleId, o.suppressed)),
    };
    if (discount === null || compReason === null) return over;
    /* T112: a substitution's discount is already written down in full by
     * the override's own note, which names both passes, both prices and
     * the discount between them. A second note saying "Discount $20.00
     * on $79.00: Trade" would be the same sale twice on the client's
     * record, so the note is the override's and the comp RECEIPT row
     * below is still written: the studio's discount reporting must not
     * lose a discount for being filed under another name. */
    const filed =
      o.suppressed || substitution !== null
        ? { id: null, via: null }
        : await fileDiscountNote(o.saleId, o.paid);
    console.log(
      `[comp] ${target()} sale=${o.suppressed ? "suppressed" : (o.saleId ?? "unknown")} ` +
        `client=${clientId ?? "house"} total=${o.onStudio.toFixed(2)} ` +
        compTags(o.paid, o.shape) +
        (filed.id !== null ? ` note=${filed.id}` : ""),
    );
    await insertCompReceipt({
      saleId: o.suppressed ? null : o.saleId,
      cartId: o.suppressed ? null : o.cartId,
      clientId: clientId ?? null,
      totalCents: Math.round(o.onStudio * 100),
      items: compItems,
      reason: recordLine(o.paid),
      target: target(),
      suppressed: o.suppressed,
      teacherId: teacher === null ? null : String(teacher.id),
      teacherName: teacher?.name ?? null,
      kind: compReason.kind,
      detail: compReason.detail ? compReason.detail : null,
      formulaNoteId: filed.id,
      discountAmount: discounted,
      discountPercent: discount.mode === "percent" ? discount.value : null,
      saleTotal: o.paid,
    });
    return {
      ...over,
      noteVia: filed.via,
      discountShape: o.shape,
      discount: {
        mode: discount.mode,
        value: discount.value,
        amount: discounted,
        subtotal,
        percent: discountPercentLabel(discount, discounted, subtotal),
        full,
        reason: compReason,
        teacher: teacher ? { id: teacher.id, name: teacher.name } : null,
      },
    };
  };

  /* -------------------------- T28: split ---------------------------- */
  if (split !== null) {
    const legs = split;

    /* The legs must sum EXACTLY to the rehearsed server total, compared
     * after cent rounding. The client sends AMOUNTS only, so the
     * teacher's chosen split is honored -- but the SUM is the server's
     * total, never the browser's: each leg is charged only because
     * together they equal the number Mindbody just priced. */
    const legSum = roundToCents(legs.reduce((sum, l) => sum + l.amount, 0));
    if (legSum !== roundToCents(total)) {
      return NextResponse.json(
        {
          error:
            `The split's legs sum to ${legSum.toFixed(2)}, but Mindbody's ` +
            `total is ${total.toFixed(2)}. Nothing was charged; re-enter ` +
            "the split against the current total.",
          stage: "method",
          total,
        },
        { status: 409 },
      );
    }

    /* Both methods pass their T24 availability checks server-side, on a
     * profile read at charge time -- the browser's snapshot is never the
     * basis for a money decision. A failure here is a failed READ;
     * nothing has been charged. T83: read only when a leg is bound to
     * the client, since a cash-and-gift-card split may have no client
     * at all; the checks below each require it and are the only readers
     * of it. */
    let profile: Awaited<ReturnType<typeof clientPaymentProfile>> | null = null;
    if (boundLeg !== null) {
      try {
        profile = await clientPaymentProfile(clientId as string);
      } catch (err) {
        return NextResponse.json(
          {
            error: `Could not read the client's payment profile: ${errMessage(err)} Nothing was charged.`,
            stage: "method",
          },
          { status: 502 },
        );
      }
    }

    const creditLeg = legs.find((l) => l.method === "credit") ?? null;
    if (creditLeg !== null) {
      /* A credit leg is a bound leg, so the profile above was read. */
      const balance = profile?.balance ?? null;
      /* T94: a PIN authorizes charging past the balance, and only a PIN
       * does. The browser's number decides nothing: the shortfall is
       * computed here, from the balance just read. */
      if (
        (balance ?? 0) < creditLeg.amount &&
        overdraftTeacher !== null &&
        clientId !== undefined
      ) {
        overdraft = {
          charged: creditLeg.amount,
          balance: balance ?? 0,
          teacher: overdraftTeacher,
        };
      } else if (balance === null || balance < creditLeg.amount) {
        return NextResponse.json(
          {
            error:
              balance === null
                ? "Mindbody reports no account balance for this client."
                : `Account credit is ${balance.toFixed(2)}, which ` +
                  `does not cover the ${creditLeg.amount.toFixed(2)} credit leg.`,
            stage: "method",
            creditBalance: balance,
          },
          { status: 409 },
        );
      }
    }

    const cardLeg = legs.find((l) => l.method === "storedcard") ?? null;
    if (cardLeg !== null) {
      /* A card leg is a bound leg, so the profile above was read. */
      const onFile = profile?.card ?? null;
      if (!onFile) {
        return NextResponse.json(
          { error: "No card on file for this client.", stage: "method" },
          { status: 409 },
        );
      }
      if (onFile.expired) {
        return NextResponse.json(
          {
            error: `The card on file (ending ${onFile.lastFour}) is expired.`,
            stage: "method",
          },
          { status: 409 },
        );
      }
      /* T238: the card leg is charged exactly its amount, however
       * small, in the same one checkout as the other leg. There is no
       * card floor to check: parseSplitLeg has already refused a leg of
       * zero or less, which is the one card amount that is not a tender. */
    }

    /* T83: the gift card leg, checked against the live balance the same
     * way the credit leg is checked against the account. */
    const giftLeg = legs.find((l) => l.method === "giftcard") ?? null;
    if (giftLeg !== null) {
      const refused = await giftCardRefusal(
        giftLeg.giftCardNumber as string,
        giftLeg.amount,
        "gift card part",
      );
      if (refused) return refused;
    }

    /* T93's typed card leg, like the stored one, is charged exactly its
     * amount (T238: no card floor; parseSplitLeg refused zero or less). */

    const toPayment = (leg: SplitLeg): CheckoutPayment =>
      leg.method === "storedcard"
        ? {
            type: "StoredCard",
            amount: leg.amount,
            lastFour: (profile?.card as { lastFour: string }).lastFour,
          }
        : leg.method === "typedcard"
          ? {
              type: "CreditCard",
              amount: leg.amount,
              card: leg.typedCard as TypedCard,
            }
          : leg.method === "credit"
            ? { type: "DebitAccount", amount: leg.amount }
            : leg.method === "giftcard"
              ? {
                  type: "GiftCard",
                  amount: leg.amount,
                  cardNumber: leg.giftCardNumber as string,
                }
              : { type: "Cash", amount: leg.amount };

    try {
      /* ONE checkoutshoppingcart call carrying every Payments entry in
       * the teacher's order: no partial seam exists, so a refusal
       * refuses the WHOLE sale and nothing partial can stand. T255: with
       * several cards that matters more, not less. A decline on the
       * second card must not leave the first one charged, and in one
       * call it cannot. */
      const run = await runAsActor(session, "/api/checkout", (actor) =>
        checkoutCart(
          items,
          /* T83: the house client when nobody is attached, exactly as
           * every other anonymous sale. Identical to `clientId`
           * whenever there is one. */
          saleClientId,
          legs.map(toPayment),
          actor,
          sendEmail,
          discount,
          promotionCode,
        ),
      );
      const outcome = run.result;
      if (outcome.suppressed) {
        const rec = await recordDiscount({
          saleId: null,
          cartId: null,
          suppressed: true,
          paid: total,
          shape: "lines",
          onStudio: discounted,
        });
        return NextResponse.json({
          ok: false,
          suppressed: outcome.suppressed,
          ...rec,
          ...(await recordOverdraft(null, true)),
          ...actorFields(run),
        });
      }
      const ids = await saleIds(outcome.saleId);
      const rec = await recordDiscount({
        ...ids,
        suppressed: false,
        paid: total,
        shape: "lines",
        onStudio: discounted,
      });
      /* T103 review: the T94 overdraft record belongs with the discount
       * record, BEFORE the stop below: the account was charged past its
       * balance on a teacher's PIN whatever the sale turned out to hold. */
      const od = await recordOverdraft(ids.saleId, false);
      /* T103: the answer is refused when the sale does not hold what
       * was sent. The money has already moved, so this reports it; it
       * never retries and never claims a sale. */
      const nothingSold = await basketStop(items, outcome, ids, total, {
        ...od,
      });
      if (nothingSold) return nothingSold;
      return NextResponse.json({
        ok: true,
        method: "split",
        total,
        saleId: ids.saleId,
        cartId: ids.cartId,
        legs: legs.map((l) => ({
          method: l.method,
          amount: l.amount,
          ...(l.method === "typedcard"
            ? {
                lastFour: typedCardLastFour((l.typedCard as TypedCard).number),
              }
            : {}),
        })),
        /* T83: the last four, never the number. */
        ...(giftLeg === null
          ? {}
          : {
              giftCard: {
                lastFour: giftCardLastFour(giftLeg.giftCardNumber as string),
              },
            }),
        /* T93: the same rule for a typed card leg, and the keep outcome
         * reported separately from the charge. */
        ...(typed === null
          ? {}
          : {
              /* T255: the kept card when one was kept, else the first;
               * each typed leg also carries its own last four above. */
              typedCard: { lastFour: typedCardLastFour(typed.number) },
              ...(await keepTypedCard(typed)),
            }),
        receiptRequested: sendEmail,
        emailReceipt: null,
        ...rec,
        ...od,
        ...actorFields(run),
      });
    } catch (err) {
      /* Same posture as the single-method catch below: only a definite
       * 4xx refusal reports "not charged"; a 5xx or dead transport is
       * honest ambiguity and invites no retry. */
      const gone = staffSessionEndedResponse(err);
      if (gone) return gone;
      /* T255 review: a split holding TWO OR MORE cards (the stored card
       * and/or typed cards) is the one refusal that is not definite.
       * Nobody has seen whether Mindbody voids card A's authorization
       * when card B declines in the same checkout (probe B8), and T255 is
       * what first makes several cards reachable. Until that is known a
       * 4xx there is answered as ambiguous: T253's hold stands, the
       * screen says it may have gone through, and nothing invites a
       * retry. A split with one card or none is unchanged. */
      const cardLegs = legs.filter(
        (l) => l.method === "storedcard" || l.method === "typedcard",
      ).length;
      const status = mindbodyHttpStatus(err);
      const multiCardRefusal =
        cardLegs >= 2 &&
        !isAmbiguous(err) &&
        status !== null &&
        status >= 400 &&
        status < 500;
      const ambiguous = isAmbiguous(err) || multiCardRefusal;
      if (multiCardRefusal) {
        console.warn(
          `[split] ${target()} ${cardLegs} card legs refused ${status}; ` +
            `answered as ambiguous (probe B8): ${JSON.stringify(errMessage(err))}`,
        );
      }
      return NextResponse.json(
        {
          error: multiCardRefusal
            ? `Mindbody refused the payment: ${errMessage(err).trim().replace(/([^.!?])$/, "$1.")} This ` +
              "split had more than one card, and whether a card it had " +
              "already approved was released is not known, so it MAY " +
              "have been charged. Check Mindbody and the cards before " +
              "charging again."
            : ambiguous
              ? "The charge did not answer. It MAY have gone through. Check " +
                "the dev drawer or Mindbody before charging again."
              : errMessage(err),
          stage: "checkout",
          ambiguous,
        },
        { status: 502 },
      );
    }
  }

  const m = method as Method;
  try {
    if (m === "comp") {
      /* T79: the 100% discount. First the discount lines with NO
       * Payments (whether Mindbody takes a $0 cart that way is
       * unverified); if Mindbody refuses that with an error naming
       * payment, and ONLY a definite refusal (an ambiguous outcome may
       * already have written the sale, and is never retried), ONE
       * retry goes out in T43's proven shape: no DiscountAmount, one
       * Comp payment for the full undiscounted total, which a second
       * Test: true rehearsal prices first (a read in all but name; it
       * moves nothing). The answer says which shape Mindbody took. A
       * comp never falls back to the service account. */
      let run;
      let shape: DiscountShape = "lines";
      let onStudio = discounted;
      try {
        run = await runAsActor(
          session,
          "/api/checkout",
          (actor) =>
            checkoutCart(items, saleClientId, [], actor, sendEmail, discount),
          { fallback: false },
        );
      } catch (first) {
        const message = errMessage(first);
        /* The ONE documented fallback opens on a DEFINITE 4xx answer
         * from Mindbody naming payment, and on nothing else. Asking
         * !isAmbiguous() was not that: an error with no HTTP status at
         * all reads as not-ambiguous, so an error raised on our own
         * side before the request -- a staff session the token check
         * just ended, or checkoutCart's own "needs a payment" argument
         * guards, which carry the word -- would have opened it and sent
         * a second write. A 4xx is the only answer that says Mindbody
         * read the cart and refused it. */
        const status = mindbodyHttpStatus(first);
        const refusedForPayment =
          status !== null &&
          status >= 400 &&
          status < 500 &&
          !endedStaffSession(first) &&
          /payment/i.test(message);
        if (!refusedForPayment) {
          console.log(
            `[comp] ${target()} sale=none outcome=${isAmbiguous(first) ? "ambiguous" : "refused"} ` +
              `client=${clientId ?? "house"} total=${discounted.toFixed(2)} ` +
              compTags(0, "lines") +
              ` error=${JSON.stringify(message)}`,
          );
          throw first;
        }
        console.log(
          `[comp] ${target()} no-payment shape refused (${JSON.stringify(message)}); ` +
            "retrying once as a Comp payment",
        );
        let plain;
        try {
          /* T112: as the rehearsal above, for the same reason. */
          plain = await rehearseCheckout(
            items,
            saleClientId,
            null,
            override?.mode === "attempt" ? actorOf(session) : null,
          );
        } catch (err) {
          return NextResponse.json(
            { error: errMessage(err), stage: "rehearsal" },
            { status: 502 },
          );
        }
        if (plain.suppressed) {
          return NextResponse.json({
            ok: false,
            suppressed: await suppressionKind(),
          });
        }
        if (plain.disagrees || plain.grandTotal === null) {
          return NextResponse.json(
            {
              error:
                "Totals disagree between our math and Mindbody's. Nothing was " +
                "charged; this is a bug to report, not a state to charge from.",
              stage: "rehearsal",
            },
            { status: 409 },
          );
        }
        shape = "comp-payment";
        onStudio = plain.grandTotal;
        const compTotal = plain.grandTotal;
        try {
          run = await runAsActor(
            session,
            "/api/checkout",
            (actor) =>
              checkoutCart(
                items,
                saleClientId,
                { type: "Comp", amount: compTotal },
                actor,
                sendEmail,
              ),
            { fallback: false },
          );
        } catch (err) {
          /* A refused or unanswered comp records no receipt (there is
           * no sale to receipt), but the attempt and its outcome go in
           * the log; the error itself is answered by the catch below
           * exactly as it always was. */
          console.log(
            `[comp] ${target()} sale=none outcome=${isAmbiguous(err) ? "ambiguous" : "refused"} ` +
              `client=${clientId ?? "house"} total=${compTotal.toFixed(2)} ` +
              compTags(0, shape) +
              ` error=${JSON.stringify(errMessage(err))}`,
          );
          throw err;
        }
      }
      const outcome = run.result;
      const ids =
        outcome.suppressed !== null
          ? { saleId: null, cartId: null, purchasedItems: null }
          : await saleIds(outcome.saleId);
      const rec = await recordDiscount({
        ...ids,
        suppressed: outcome.suppressed !== null,
        paid: 0,
        shape,
        onStudio,
      });
      /* T103: the answer is refused when the sale does not hold what
       * was sent. A comp moved no money, and the sentence says so; what
       * it never does is claim a sale or invite a retry. */
      const nothingSold = await basketStop(items, outcome, ids, 0);
      if (nothingSold) return nothingSold;
      if (outcome.suppressed) {
        return NextResponse.json({
          ok: false,
          suppressed: outcome.suppressed,
          ...rec,
          ...actorFields(run),
        });
      }
      return NextResponse.json({
        ok: true,
        method: m,
        total: 0,
        saleId: ids.saleId,
        cartId: ids.cartId,
        /* T82: a comp receipts like any sale (Pete: "Receipts should get
         * emailed even with comp, today it disallows it"). The cart
         * checkout confirms nothing either way, so emailReceipt stays
         * null and the done screen says "requested". */
        receiptRequested: sendEmail,
        emailReceipt: null,
        ...rec,
        ...actorFields(run),
      });
    }

    if (m === "reader") {
      /* T226: the Square Terminal. The card was tapped and HELD before
       * this request (/api/reader/collect); nothing has been taken. The
       * hold is claimed only once Square and the row agree with THIS
       * sale to the cent (claimHold), the sale is made in Mindbody under
       * the studio's custom payment method, and then, and only then, the
       * money is taken (captureHold). A refusal, a suppression or a
       * basket that holds nothing RELEASES the hold; no answer KEEPS it
       * for a person. No path here can take the money for a sale that
       * did not stand. */
      if (readerAttemptId === null || saleClientId === undefined) {
        return NextResponse.json(
          { error: "reader.attemptId is required with method reader" },
          { status: 400 },
        );
      }
      const claim = await claimHold({
        attemptId: readerAttemptId,
        staffId: String(session.staffId),
        clientId: saleClientId,
        cartSha: cartSha256(payload),
        amountCents: Math.round(total * 100),
      });
      if (!claim.ok) {
        return NextResponse.json(
          { error: claim.error, stage: "reader", reason: "reader" },
          { status: 409 },
        );
      }
      const attemptId = claim.row.id;
      /* T297: Pete, "Skip on reader debit". Square read the card at the
       * tap; a DEBIT card pays no card fee. The fee comes off the ticket
       * here, the sale without it is rehearsed again (Mindbody's figure,
       * never ours), and the hold is LOWERED to that figure before the
       * sale, so nothing is refunded later. Any doubt keeps the fee, as
       * the sign says, except a Square answer nobody can read, which
       * releases the hold rather than sell against an unknown amount. */
      let saleItems = items;
      let saleTotal = total;
      let holdRow = claim.row;
      let feeWaivedCents = 0;
      if (feeLine !== undefined && claim.cardType === "DEBIT") {
        const without = items.filter((l) => l !== feeLine);
        let plain: Awaited<ReturnType<typeof rehearseCheckout>> | null = null;
        try {
          plain =
            promotionCode !== null
              ? await priceCartWithPromotion(without, saleClientId, null, promotionCode).then(
                  (j) => (j.promotion.applied ? j.priced : null),
                )
              : await rehearseCheckout(without, saleClientId, null);
        } catch (err) {
          console.warn(`[card-fee] ${claim.row.id} debit: the rehearsal without the fee failed, fee kept: ${errMessage(err)}`);
        }
        const plainCents =
          plain && !plain.suppressed && !plain.disagrees && plain.grandTotal !== null
            ? Math.round(plain.grandTotal * 100)
            : null;
        if (plainCents !== null && plainCents === Math.round(total * 100) - feeLine.quantity) {
          const lowered = await lowerHold(claim.row, plainCents);
          if (lowered.kind === "lowered") {
            saleItems = without;
            saleTotal = plainCents / 100;
            holdRow = lowered.row;
            feeWaivedCents = feeLine.quantity;
          } else if (lowered.kind === "unknown") {
            console.warn(`[card-fee] ${claim.row.id} debit: ${lowered.why}; hold released`);
            await releaseHold(claim.row.id, "Square did not confirm the amount without the card fee. The card was not charged.");
            return NextResponse.json(
              {
                error: "Square did not confirm the amount for a debit card. The card was not charged. Run it again.",
                stage: "reader",
                reason: "reader",
                readerReleased: true,
              },
              { status: 409 },
            );
          } else {
            console.warn(`[card-fee] ${claim.row.id} debit: ${lowered.why}; fee kept`);
          }
        } else if (plainCents !== null) {
          console.warn(`[card-fee] ${claim.row.id} debit: without the fee Mindbody priced ${plainCents}c, not ${Math.round(total * 100) - feeLine.quantity}c; fee kept`);
        }
      }
      const cardTail = {
        reader: {
          attemptId,
          cardBrand: claim.row.cardBrand,
          lastFour: claim.row.lastFour,
        },
      };
      let run;
      try {
        run = await runAsActor(session, "/api/checkout", (actor) =>
          checkoutCart(
            saleItems,
            saleClientId,
            { type: "Custom", amount: saleTotal, id: claim.mindbodyPaymentId },
            actor,
            sendEmail,
            discount,
            promotionCode,
          ),
        );
      } catch (err) {
        if (isAmbiguous(err)) {
          /* T228: no answer. Before keeping the hold for a person, look
           * for the sale itself for about 25 seconds: found, it stands,
           * and the money is taken exactly as for a sale that answered. */
          for (let tries = 0; tries < 5; tries++) {
            await new Promise((r) => setTimeout(r, 5000));
            const found = await findSaleForHold(holdRow);
            if (found.saleId !== null) {
              const captured = await captureHold(attemptId, found.saleId);
              const state = captured?.state ?? "sold";
              /* T286: the sale stands, so its discount and approval are
               * filed and spent as for any other tender. */
              const lateRec = await recordDiscount({
                saleId: found.saleId,
                cartId: null,
                suppressed: false,
                paid: saleTotal,
                shape: "lines",
                onStudio: discounted,
              });
              console.warn(
                `[reader] ${attemptId} Mindbody did not answer; found sale ${found.saleId} and took the payment (${state})`,
              );
              return NextResponse.json({
                ok: true,
                method: m,
                total: saleTotal,
                /* T297: a debit card on the reader paid no card fee. */
                ...(feeWaivedCents > 0 ? { cardFeeWaived: feeWaivedCents / 100 } : {}),
                saleId: found.saleId,
                cartId: null,
                receiptRequested: sendEmail,
                emailReceipt: null,
                ...lateRec,
                reader: {
                  ...cardTail.reader,
                  state,
                  warning:
                    state === "captured"
                      ? `Mindbody answered late, so the sale was looked up (sale ${found.saleId}) before the card was charged.`
                      : "Sold. Taking the card payment did not answer yet; the app keeps trying. Do not run the card again.",
                },
              });
            }
          }
          await markUnresolved(
            attemptId,
            "Mindbody did not answer. The card is on hold and has NOT been charged. Do not run the card again: check Mindbody for the sale.",
          );
          return NextResponse.json(
            {
              error:
                "Mindbody did not answer. The card is on hold and has NOT been charged. Do not run the card again.",
              stage: "checkout",
              ambiguous: true,
              ...cardTail,
            },
            { status: 502 },
          );
        }
        await releaseHold(attemptId, "Mindbody refused the sale. The card was not charged.");
        return NextResponse.json(
          {
            error: `${errMessage(err).trim().replace(/([^.!?])$/, "$1.")} The card was not charged.`,
            stage: "checkout",
            ambiguous: false,
            readerReleased: true,
            ...cardTail,
          },
          { status: 409 },
        );
      }
      const outcome = run.result;
      if (outcome.suppressed !== null) {
        await releaseHold(attemptId, "The sale was not sent (dry run or the write guard). The card was not charged.");
        const suppressedRec = await recordDiscount({
          saleId: null,
          cartId: null,
          suppressed: true,
          paid: saleTotal,
          shape: "lines",
          onStudio: discounted,
        });
        return NextResponse.json({
          ok: false,
          suppressed: outcome.suppressed,
          ...suppressedRec,
          readerReleased: true,
          ...cardTail,
          ...actorFields(run),
        });
      }
      const ids = await saleIds(outcome.saleId);
      const verdict = basketVerdict(saleItems, outcome, ids.purchasedItems, ids.saleId);
      if (verdict !== null && !verdict.ok) {
        /* T103 on the reader: the sale holds none of the ticket. Unlike
         * every other tender the money has NOT moved, so the hold is
         * released and the Mindbody sale is flagged to void. */
        await releaseHold(
          attemptId,
          `Mindbody recorded sale ${ids.saleId ?? "?"} without the items, so the card was NOT charged. Void that sale in Mindbody.`,
        );
        return NextResponse.json(
          {
            error:
              `Mindbody answered with a sale that holds none of this ticket (sale ${ids.saleId ?? "not identified"}). ` +
              "The card was NOT charged. Void that sale in Mindbody, then try again.",
            stage: "checkout",
            readerReleased: true,
            saleId: ids.saleId,
            ...cardTail,
          },
          { status: 409 },
        );
      }
      const captured = await captureHold(attemptId, ids.saleId);
      const state = captured?.state ?? "sold";
      /* T286: filed after the money is taken, as cash files it after the
       * sale: the discount's note and receipt row, and the customer's
       * approval spent. */
      const rec = await recordDiscount({
        ...ids,
        suppressed: false,
        paid: saleTotal,
        shape: "lines",
        onStudio: discounted,
      });
      return NextResponse.json({
        ok: true,
        method: m,
        total: saleTotal,
        /* T297: a debit card on the reader paid no card fee. */
        ...(feeWaivedCents > 0 ? { cardFeeWaived: feeWaivedCents / 100 } : {}),
        saleId: ids.saleId,
        cartId: ids.cartId,
        receiptRequested: sendEmail,
        emailReceipt: null,
        ...rec,
        reader: {
          ...cardTail.reader,
          state,
          /* `sold`: the sale stands and taking the money did not answer
           * yet; the sweep keeps trying, and it is never a second
           * charge. `uncollected`: Square refused to take it. */
          ...(state === "captured"
            ? {}
            : state === "uncollected"
              ? { warning: "Sold in Mindbody, but the card was NOT charged. Tell the studio owner." }
              : { warning: "Sold. Taking the card payment did not answer yet; the app keeps trying. Do not run the card again." }),
        },
        ...actorFields(run),
      });
    }

    if (m === "cash") {
      /* T49: cash takes the ordinary one loud fallback. */
      const run = await runAsActor(session, "/api/checkout", (actor) =>
        checkoutCart(
          items,
          saleClientId,
          { type: "Cash", amount: total },
          actor,
          sendEmail,
          discount,
          promotionCode,
        ),
      );
      const outcome = run.result;
      const ids =
        outcome.suppressed !== null
          ? { saleId: null, cartId: null, purchasedItems: null }
          : await saleIds(outcome.saleId);
      const rec = await recordDiscount({
        ...ids,
        suppressed: outcome.suppressed !== null,
        paid: total,
        shape: "lines",
        onStudio: discounted,
      });
      /* T103: the answer is refused when the sale does not hold what
       * was sent. The money has already moved, so this reports it; it
       * never retries and never claims a sale. */
      const nothingSold = await basketStop(items, outcome, ids, total);
      if (nothingSold) return nothingSold;
      if (outcome.suppressed) {
        return NextResponse.json({
          ok: false,
          suppressed: outcome.suppressed,
          ...rec,
          ...actorFields(run),
        });
      }
      return NextResponse.json({
        ok: true,
        method: m,
        total,
        saleId: ids.saleId,
        cartId: ids.cartId,
        receiptRequested: sendEmail,
        emailReceipt: null,
        ...rec,
        ...actorFields(run),
      });
    }

    if (m === "typedcard") {
      /* T93: a whole sale on a card typed at the counter. Like cash and a
       * gift card it needs no client (a walk-in rides the house client).
       * T238: charged exactly the rehearsed total, however small; only a
       * total of nothing is refused, since that is not a card charge. */
      const card = typedCard as TypedCard;
      if (!cardChargeable(total)) {
        return NextResponse.json(
          {
            error:
              `The total is ${total.toFixed(2)}, so there is nothing to ` +
              "charge to a card. Nothing was charged.",
            stage: "method",
          },
          { status: 409 },
        );
      }
      const run = await runAsActor(session, "/api/checkout", (actor) =>
        checkoutCart(
          items,
          saleClientId,
          { type: "CreditCard", amount: total, card },
          actor,
          sendEmail,
          discount,
          promotionCode,
        ),
      );
      const outcome = run.result;
      const ids =
        outcome.suppressed !== null
          ? { saleId: null, cartId: null, purchasedItems: null }
          : await saleIds(outcome.saleId);
      const rec = await recordDiscount({
        ...ids,
        suppressed: outcome.suppressed !== null,
        paid: total,
        shape: "lines",
        onStudio: discounted,
      });
      /* T103: the answer is refused when the sale does not hold what
       * was sent. The money has already moved, so this reports it; it
       * never retries and never claims a sale. */
      const nothingSold = await basketStop(items, outcome, ids, total);
      if (nothingSold) return nothingSold;
      if (outcome.suppressed) {
        /* Suppression is never success, so nothing is kept on file
         * either: the charge did not happen. */
        return NextResponse.json({
          ok: false,
          suppressed: outcome.suppressed,
          ...rec,
          ...actorFields(run),
        });
      }
      return NextResponse.json({
        ok: true,
        method: m,
        total,
        saleId: ids.saleId,
        cartId: ids.cartId,
        /* The last four, which is all the done screen and any record ever
         * see of the number. */
        typedCard: { lastFour: typedCardLastFour(card.number) },
        /* T93: the store runs only now, after the charge stood. */
        ...(await keepTypedCard(card)),
        receiptRequested: sendEmail,
        emailReceipt: null,
        ...rec,
        ...actorFields(run),
      });
    }

    if (m === "giftcard") {
      /* T83: a whole sale on one gift card. Like cash it needs no
       * client (an anonymous sale rides the house client) and takes the
       * ordinary one loud fallback; unlike cash it is checked against a
       * live balance first, because the card can be short. */
      const number = giftCardNumber as string;
      const refused = await giftCardRefusal(number, total, "total");
      if (refused) return refused;
      const run = await runAsActor(session, "/api/checkout", (actor) =>
        checkoutCart(
          items,
          saleClientId,
          { type: "GiftCard", amount: total, cardNumber: number },
          actor,
          sendEmail,
          discount,
          promotionCode,
        ),
      );
      const outcome = run.result;
      const ids =
        outcome.suppressed !== null
          ? { saleId: null, cartId: null, purchasedItems: null }
          : await saleIds(outcome.saleId);
      const rec = await recordDiscount({
        ...ids,
        suppressed: outcome.suppressed !== null,
        paid: total,
        shape: "lines",
        onStudio: discounted,
      });
      /* T103: the answer is refused when the sale does not hold what
       * was sent. The money has already moved, so this reports it; it
       * never retries and never claims a sale. */
      const nothingSold = await basketStop(items, outcome, ids, total);
      if (nothingSold) return nothingSold;
      if (outcome.suppressed) {
        return NextResponse.json({
          ok: false,
          suppressed: outcome.suppressed,
          ...rec,
          ...actorFields(run),
        });
      }
      return NextResponse.json({
        ok: true,
        method: m,
        total,
        saleId: ids.saleId,
        cartId: ids.cartId,
        /* The last four, which is all the done screen and the record
         * ever see of the number. */
        giftCard: { lastFour: giftCardLastFour(number) },
        receiptRequested: sendEmail,
        emailReceipt: null,
        ...rec,
        ...actorFields(run),
      });
    }

    /* Card and credit both re-read the client server-side at charge time:
     * the balance or card the browser saw at attach may be minutes old,
     * and a money decision is made only on what Mindbody says NOW. A
     * failure here is a failed READ; nothing has been charged. */
    let profile;
    try {
      profile = await clientPaymentProfile(clientId as string);
    } catch (err) {
      return NextResponse.json(
        {
          error: `Could not read the client's payment profile: ${errMessage(err)} Nothing was charged.`,
          stage: "method",
        },
        { status: 502 },
      );
    }

    if (m === "credit") {
      /* A WHOLE-SALE credit payment: this one line is the entire sale,
       * so the balance has to cover the whole total, and it is checked
       * here against the live read even if the browser thought it was
       * fine. Not assumption P2, which T82 retired with rule 1 (see the
       * header): partial credit is not ignored any more, it is a credit
       * LEG of a split, refused above the live balance in the split's
       * own branch. */
      /* T94: the same authorization, on the whole-sale path. The
       * shortfall is this route's arithmetic on this route's read. */
      if (
        (profile.balance ?? 0) < total &&
        overdraftTeacher !== null &&
        clientId !== undefined
      ) {
        overdraft = {
          charged: total,
          balance: profile.balance ?? 0,
          teacher: overdraftTeacher,
        };
      } else if (profile.balance === null || profile.balance < total) {
        return NextResponse.json(
          {
            error:
              profile.balance === null
                ? "Mindbody reports no account balance for this client."
                : `Account credit is ${profile.balance.toFixed(2)}, which does not cover the ${total.toFixed(2)} total.`,
            stage: "method",
            creditBalance: profile.balance,
          },
          { status: 409 },
        );
      }
      const run = await runAsActor(session, "/api/checkout", (actor) =>
        checkoutCart(
          items,
          clientId,
          { type: "DebitAccount", amount: total },
          actor,
          sendEmail,
          discount,
          promotionCode,
        ),
      );
      const outcome = run.result;
      if (outcome.suppressed) {
        const rec = await recordDiscount({
          saleId: null,
          cartId: null,
          suppressed: true,
          paid: total,
          shape: "lines",
          onStudio: discounted,
        });
        return NextResponse.json({
          ok: false,
          suppressed: outcome.suppressed,
          ...rec,
          ...(await recordOverdraft(null, true)),
          ...actorFields(run),
        });
      }
      const ids = await saleIds(outcome.saleId);
      const rec = await recordDiscount({
        ...ids,
        suppressed: false,
        paid: total,
        shape: "lines",
        onStudio: discounted,
      });
      /* T103 review: the T94 record is written before the stop, like the
       * discount record: the account was charged past its balance on a
       * teacher's PIN whatever the sale turned out to hold. */
      const od = await recordOverdraft(ids.saleId, false);
      /* T103: the answer is refused when the sale does not hold what
       * was sent. The money has already moved, so this reports it; it
       * never retries and never claims a sale. */
      const nothingSold = await basketStop(items, outcome, ids, total, {
        ...od,
      });
      if (nothingSold) return nothingSold;
      return NextResponse.json({
        ok: true,
        method: m,
        total,
        saleId: ids.saleId,
        cartId: ids.cartId,
        receiptRequested: sendEmail,
        emailReceipt: null,
        ...rec,
        ...od,
        ...actorFields(run),
      });
    }

    /* m === "storedcard" */
    const card = profile.card;
    if (!card) {
      return NextResponse.json(
        { error: "No card on file for this client.", stage: "method" },
        { status: 409 },
      );
    }
    if (card.expired) {
      return NextResponse.json(
        {
          error: `The card on file (ending ${card.lastFour}) is expired.`,
          stage: "method",
        },
        { status: 409 },
      );
    }

    /* T82: rule 1 is gone. It refused this card because account credit
     * could have covered the total, which made credit compulsory for
     * anyone holding any; Pete: "Credit should be an option, not
     * forced." A card sale for a client with credit is now an ordinary
     * card sale. Nothing else about the card path changes: the card is
     * still re-read here, still refused when expired or absent, and a
     * credit LINE is still refused above the live balance in its own
     * branch.
     *
     * T238: and there is ONE card path. The card is charged exactly the
     * rehearsed total, however small, in one checkout on StoredCard,
     * never routed through account credit. The $10 floor that sent a
     * smaller sale through a $10 credit purchase and a DebitAccount
     * checkout is retired (Pete: "change it so any amount can be
     * charged"), and with it that two-write seam. Only a total of
     * nothing is refused, since that is not a card charge. */
    if (!cardChargeable(total)) {
      return NextResponse.json(
        {
          error:
            `The total is ${total.toFixed(2)}, so there is nothing to ` +
            "charge to a card. Nothing was charged.",
          stage: "method",
        },
        { status: 409 },
      );
    }
    const run = await runAsActor(session, "/api/checkout", (actor) =>
      checkoutCart(
        items,
        clientId,
        { type: "StoredCard", amount: total, lastFour: card.lastFour },
        actor,
        sendEmail,
        discount,
        promotionCode,
      ),
    );
    const outcome = run.result;
    if (outcome.suppressed) {
      const rec = await recordDiscount({
        saleId: null,
        cartId: null,
        suppressed: true,
        paid: total,
        shape: "lines",
        onStudio: discounted,
      });
      return NextResponse.json({
        ok: false,
        suppressed: outcome.suppressed,
        ...rec,
        ...actorFields(run),
      });
    }
    const ids = await saleIds(outcome.saleId);
    const rec = await recordDiscount({
      ...ids,
      suppressed: false,
      paid: total,
      shape: "lines",
      onStudio: discounted,
    });
    /* T103: the answer is refused when the sale does not hold what
     * was sent. The money has already moved, so this reports it; it
     * never retries and never claims a sale. */
    const nothingSold = await basketStop(items, outcome, ids, total);
    if (nothingSold) return nothingSold;
    return NextResponse.json({
      ok: true,
      method: m,
      total,
      saleId: ids.saleId,
      cartId: ids.cartId,
      receiptRequested: sendEmail,
      emailReceipt: null,
      ...rec,
      ...actorFields(run),
    });
  } catch (err) {
    /* T50 review: a dead teacher token (a comp's included) is refused
     * at Mindbody's gate before anything ran, so nothing was charged:
     * 401 reason "staff", and the sign-in gate says why. */
    const gone = staffSessionEndedResponse(err);
    if (gone) return gone;
    const ambiguous = isAmbiguous(err);
    return NextResponse.json(
      {
        error: ambiguous
          ? "The charge did not answer. It MAY have gone through. Check " +
            "the dev drawer or Mindbody before charging again."
          : errMessage(err),
        stage: "checkout",
        ambiguous,
      },
      { status: 502 },
    );
  }
}
