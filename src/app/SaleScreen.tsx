"use client";

import { notePinsRequired, usePinsRequired } from "./pins";
import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

import PasswordInput from "./PasswordInput";
import { actorFallbackLine } from "./actornote";
import CardModal from "./CardModal";
import { toggleTheme } from "./theme";
import ApprovalDialog, { type ApprovalArmed } from "./ApprovalDialog";
import { useDisplayMirror } from "./useDisplayMirror";
import ApprovalWait from "./ApprovalWait";
import { PromoPicker } from "./PromoPicker";
import { useSaleApproval } from "./useSaleApproval";
import ReaderWait from "./ReaderWait";
import { useReaderPayment } from "./useReaderPayment";
import { useTenderPick, type TenderPick } from "./useTenderPick";
import { cancelOnDisplay, presenterId } from "./presenter";
import { cardFeeCents, cardFeeWords, type CardFeeRule } from "@/lib/cardfee";
import type { TypedCard } from "@/lib/typedcard";
import type { ContractBilling } from "@/lib/contractbilling";
import {
  TENDER_CHOICES,
  displayFirstName,
  tenderWord,
} from "@/lib/displayticket";
import type {
  TicketLine,
  TicketMode,
  TicketPayload,
  TicketTender,
  TenderOffer,
} from "@/lib/displayticket";
import { IDEMPOTENCY_HEADER, newIdempotencyKey } from "@/lib/idemkey";
import {
  NO_CHARGE_MAX_USD,
  NO_CHARGE_PURPOSE,
  NO_CHARGE_TITLE,
  noChargeCapSentence,
} from "@/lib/nochargecredit";
import WaiverOverrideDialog, {
  type WaiverOverrideArmed,
} from "./WaiverOverrideDialog";
import {
  acknowledgeServerHold,
  CART_HELD_KEY,
  fetchServerHolds,
  fetchWalkinNotices,
  holdIdsFrom,
  readRosterHeld,
  serverHoldsFrom,
  writeRosterHeld,
  type RosterHeld,
  type ServerHold,
} from "./heldcharge";

import {
  COMP_DETAIL_MAX,
  COMP_DETAIL_MIN,
  COMP_KIND_LABELS,
  COMP_KINDS,
  compHeadline,
  compNeedsDetail,
  compReasonLine,
  compValid,
  CONTRACT_PURPOSE,
  DISCOUNT_PERCENT_MAX,
  DISCOUNT_PERCENT_MIN,
  discountCents,
  discountPercentLabel,
  discountRefusal,
  isFullDiscount,
  isPinShape,
  PIN_MAX,
  PIN_MIN,
  spreadDiscount,
  STAFF_DISCOUNT_PERCENT,
  subtotalCents,
  isStaffPresetKind,
  type StaffPresetKind,
  type CompKind,
  type CompReason,
  type Discount,
  type DiscountLine,
} from "@/lib/comp";
import OverrideDialog, {
  type OverrideArmed,
  type OverrideTarget,
  type SubstituteOffer,
} from "./OverrideDialog";

/**
 * The sale screen (T23, PLAN 2.1 UI). A full-screen overlay over the
 * roster: receipt-style cart on the left, category chips and the item
 * shelf on the right, per the approved mockup (counter-refresh panel 5).
 *
 * Since T24 the payment seam is live: the method cards light up per real
 * availability (card on file, balance covering the total), and the Charge
 * button POSTs /api/checkout, the one route that moves money -- always
 * from an explicit tap, always pessimistic, with suppression, failure,
 * a partial ticket and an unanswered write each rendered as exactly what
 * they are. The whole payment area still lives behind the
 * <PaymentPanel> boundary, apart from the cart and the pricing loop.
 *
 * Pricing is live and pessimistic: every cart change debounces ~400ms and
 * then asks Mindbody, the SERVER total is what renders, and the two
 * honest failure shapes render loudly -- `disagrees` as a stop-treatment
 * error showing both numbers (the design doc: never swallow a pricing
 * mismatch), `suppressed` as the amber dry-run notice where totals would
 * be, never a made-up number.
 */

/** Mirrors /api/config's payload, as page.tsx holds it. */
export interface ModeConfig {
  /** T298: the promotion code every sale gets today, or null. */
  autoPromoCode?: string | null;
  /** T312: the Promo button's presets. */
  promoPresets?: { name: string; note: string; code: string }[];
  dryRun: boolean;
  /** T89: who asked for the dry run, "env" (the server) or "browser"
   *  (this iPad's own, which the banner names). Absent before the config
   *  loads and null when nothing is suppressed. */
  dryRunSource?: string | null;
  target: string;
  siteId: string | null;
  configError: string | null;
  writeClientIds: string[];
  /** T223: the Square card reader's switch and mode, for the TEST line. */
  reader?: { enabled: boolean; mode: string } | null;
  banner: string | null;
  /** T38: the server's STUDIO_TAX_RATE, mirrored for the while-pricing
   *  estimate only. Null before the config loads and on the lock
   *  screen's trimmed answer; a line with no rate of its own then shows
   *  its tax as pending rather than guessing one. */
  studioTaxRate?: number | null;
  /** T41: whether POS_HOUSE_CLIENT_ID is set on the server, which is
   *  what an anonymous (unattached) sale rides: Mindbody prices and
   *  charges nothing without a client (confirmed live 2026-08-30).
   *  Absent on the lock screen's trimmed answer and before config loads. */
  houseClient?: boolean;
  /** T207: "automatic" or "review", the studio's rule for a completed
   *  self-serve sign-up. Read by page.tsx's tray runner and by nothing
   *  on this screen; absent on the lock screen's trimmed answer and
   *  before the config loads, which both read as automatic (the
   *  default) only once the answer has actually arrived. */
  signupMode?: string;
  /** T203: whether the studio asks the customer to approve each sale.
   *  T209 reads it here as well as in SaleScreen's own /api/config
   *  fetch, because the roster's "Pay and check in" is a second charge
   *  path and has to ask the same question. Absent on the lock screen's
   *  trimmed answer and before the config loads, which both read as OFF:
   *  /api/checkout enforces the setting itself on every charge, so a
   *  stale copy can cost a teacher a refusal and can never cost a
   *  student an unapproved charge. */
  customerConfirmsSale?: boolean;
}

/**
 * T41: the attach modal's footer sentence, in page.tsx, promised "close
 * to sell anonymously" while the Pay button stayed disabled on Pete's
 * counter, because anonymous needs the house client and his server had
 * none. The sentence now depends on the same flag the totals read.
 * Exported for page.tsx; null config (not loaded yet) makes no promise.
 */
export function attachSearchHint(config: ModeConfig | null): string {
  if (config?.houseClient === true) {
    return "Search for the client the sale is for, or close to sell anonymously.";
  }
  if (config?.houseClient === false) {
    return (
      "Search for the client the sale is for. Anonymous sales need " +
      "POS_HOUSE_CLIENT_ID set on the server."
    );
  }
  return "Search for the client the sale is for.";
}

/** T41: the one line the totals area shows for an unattached cart when no
 *  house client is configured. Names the variable, because "attach a
 *  client" alone hid that anonymous was ever an option. */
export const NEEDS_HOUSE_CLIENT_LINE =
  "Anonymous sales need POS_HOUSE_CLIENT_ID set on the server; attach a " +
  "client instead.";

/**
 * The mode banner, shared verbatim between the roster page and the sale
 * overlay: a teacher mid-sale must not have to leave the screen to know
 * whether the counter is live.
 */
/**
 * What the counter has to be TOLD about the mode, or null for nothing.
 *
 * T111, Pete with the live shelf on screen: "let's also get rid of the
 * LIVE. Taps check real students in. Production site 471. banner at this
 * point. The settings pop up should show that info enough without
 * polluting the main screen."
 *
 * So the rule is no longer "always say where we are", it is "say it
 * whenever a tap would NOT do what a teacher expects". The reason the
 * banner was put here has always been the second one: a teacher must
 * never believe a tap was real when it was suppressed, and never believe
 * it was suppressed when it was real. In ordinary production, live and
 * writing, a tap does exactly what it looks like, so there is nothing to
 * say and the screen stays clean; that is the state the counter is in all
 * day. Every other state still says so, in the same banner in the same
 * place, and the drawer's Settings tab carries the full detail (studio,
 * site, where the target came from, dry run, the write guard) for the
 * quiet case.
 *
 * `live` picks the amber treatment: green for a dry run (nothing reaches
 * Mindbody at all) and amber for a state where writes DO go out but not
 * where a teacher would assume, which is the sandbox or the write guard.
 *
 * The text is also the key its dismissal is stored under, so any change
 * of mode brings a hidden banner back.
 */
export function modeNotice(config: {
  dryRun: boolean;
  dryRunSource?: string | null;
  target: string;
  siteId?: string | null;
  writeClientIds?: string[];
  /** T223: the Square card reader, when /api/config reports it. */
  reader?: { enabled: boolean; mode: string } | null;
}): { text: string; live: boolean } | null {
  const base = baseModeNotice(config);
  /* T223: a card reader switched on in Square's TEST mode on the live
   * studio takes no money for what it sells, so it is said loudly, beside
   * whatever else the banner says (the server refuses those sales unless
   * the write guard narrows them to its test clients). */
  if (
    config.reader?.enabled === true &&
    config.reader.mode !== "production" &&
    config.target === "prod"
  ) {
    const line = "Card reader in TEST mode: reader sales take no money.";
    return base === null
      ? { text: line, live: true }
      : { text: `${base.text} ${line}`, live: base.live };
  }
  return base;
}

function baseModeNotice(config: {
  dryRun: boolean;
  dryRunSource?: string | null;
  target: string;
  siteId?: string | null;
  writeClientIds?: string[];
}): { text: string; live: boolean } | null {
  /* The site is named on every one of these lines: which studio a
     suppressed or sandboxed tap belonged to is half the answer. The id is
     absent from the lock screen's trimmed config, and then the word alone
     stands. */
  const where =
    `${config.target === "prod" ? "Production" : "Sandbox"} site` +
    (config.siteId ? ` ${config.siteId}.` : ".");
  if (config.dryRun) {
    return {
      text:
        /* T89: a dry run this browser asked for says so, since the
           counter beside it may be writing for real. */
        (config.dryRunSource === "browser"
          ? "Dry run on this iPad. Nothing is written to Mindbody."
          : "Dry run. Nothing is written to Mindbody.") + ` ${where}`,
      live: false,
    };
  }
  if (config.target !== "prod") {
    /* Writes go out here, and they land on a site with none of the
       studio's students on it: the one thing a teacher must not read as a
       check-in. */
    return {
      text: `SANDBOX. Taps check nobody in at the studio. ${where}`,
      live: true,
    };
  }
  const ids = config.writeClientIds ?? [];
  if (ids.length > 0) {
    return {
      text:
        `LIVE for client ${ids.join(", ")} only. Every other tap is ` +
        `suppressed. ${where}`,
      live: true,
    };
  }
  /* Live, writing, unrestricted production: a tap does what it says, so
     the screen says nothing (Pete, T111). */
  return null;
}

/** The mode line a teacher hid, shared by the banner's three homes (the
 *  roster, the sale overlay, the sign-in gate) and by nothing else: in
 *  memory only, so a reload shows the banner again. */
let hiddenModeLine: string | null = null;
const bannerListeners = new Set<() => void>();

/** The mode banner, with an X (Pete: "have an X on the right so I can
 *  hide it"). Hiding lasts until the page reloads or the line changes
 *  (dry run, target, site, the guard), so a counter that switched to
 *  sandbox or dry run cannot keep a stale dismissal. Since T111 there is
 *  no banner at all in ordinary production; see modeNotice. */
export function ModeBanner({ config }: { config: ModeConfig | null }) {
  const notice = config && !config.configError ? modeNotice(config) : null;
  const line = notice?.text ?? null;
  const [, bump] = useState(0);
  useEffect(() => {
    const l = () => bump((n) => n + 1);
    bannerListeners.add(l);
    return () => {
      bannerListeners.delete(l);
    };
  }, []);
  if (notice === null || hiddenModeLine === line) return null;
  return (
    <p className={notice.live ? "banner live" : "banner"}>
      <span className="banner-text">{line}</span>
      <button
        type="button"
        className="banner-x"
        aria-label="Hide this banner"
        title="Hide until the page reloads or the mode changes"
        onClick={() => {
          hiddenModeLine = line;
          bannerListeners.forEach((l) => l());
        }}
      >
        <CloseIcon />
      </button>
    </p>
  );
}

/** Mirrors src/lib/sale.ts CatalogItem, as /api/catalog serves it. */
interface ShelfItem {
  id: string | number;
  name: string;
  price: number;
  taxExempt: boolean;
  /** The item's own tax rate at the studio, when Mindbody returned one.
   *  Rides every cart line so expectedTotal taxes each line at ITS rate
   *  (the sandbox taxes at 13%, not Fremont's 10.35%; found live). */
  taxRate: number | null;
  type: "Product" | "Service" | "Package";
  categoryId: number | null;
  /** T74: a pass's sub-category label (the shelf config's group), null
   *  when ungrouped. Absent on products and packages. */
  group?: string | null;
  /** T297: this is the card processing fee's product, sold at a quantity
   *  of cents. Set only on the item /api/catalog serves as `cardFee`. */
  cardFee?: true;
}

/** T297: the card fee as /api/catalog serves it, or null when it is off. */
interface CardFeeOffer {
  item: ShelfItem;
  rule: CardFeeRule;
  /** T302: the fee amounts, in cents, the studio has a product for. A
   *  sale whose fee is not on this list carries no fee. */
  available: ReadonlySet<number>;
}

/** T297: is this line the card processing fee? It is put on and taken
 *  off by the Cart screen, never by a tap, and it is never counted as an
 *  item. */
function isCardFeeLine(line: CartEntry): boolean {
  return (line.item as ShelfItem).cardFee === true;
}

/** T297: the ticket's lines that are not the card fee, as a string, so an
 *  effect about the ticket's CONTENTS does not fire when the fee moves. */
function ticketContentKey(cart: readonly CartEntry[]): string {
  return cart
    .filter((l) => !isCardFeeLine(l))
    .map((l) => `${l.key}*${l.quantity}@${l.item.price}#${String(l.item.id)}`)
    .join("|");
}

/** T297: how many ITEMS a ticket holds: the fee is not one. */
function itemCountOf(cart: readonly CartEntry[]): number {
  return cart.reduce((n, l) => (isCardFeeLine(l) ? n : n + l.quantity), 0);
}

/**
 * T95: one gift card the site SELLS, as /api/gift-cards serves it
 * (mirrors src/lib/giftcardsale.ts GiftCardProduct).
 *
 * The FIXED products are the preset amounts. T96: the one EDITABLE
 * product is the pad's, never a chip: Mindbody prices it from the amount
 * paid, so any amount between the two constants below sells through it.
 */
interface GiftCardProduct {
  id: number;
  /** What the card is worth. Zero on the editable product, where the
   *  teacher's amount is the value. */
  cardValue: number;
  /** What it costs. Pete: "The price is always the value", which is how
   *  the studio configures them; both figures are carried so a product
   *  that disagrees shows honestly rather than being averaged. */
  salePrice: number;
  description: string | null;
  /** T96: `EditableByConsumer`. True on the custom-amount product. */
  editable: boolean;
}

/** T96: the amounts a custom gift card may be sold for. Mirrors
 *  MIN_GIFT_CARD_AMOUNT and MAX_GIFT_CARD_AMOUNT in
 *  src/lib/giftcardsale.ts, which is where they are ENFORCED: this copy
 *  only decides what the box lets a teacher tap Done on. */
const MIN_GIFT_CARD_AMOUNT = 1;
const MAX_GIFT_CARD_AMOUNT = 1000;

/** Mirrors src/lib/sale.ts AutopayScheduleInfo. */
interface AutopayScheduleInfo {
  frequencyType: string | null;
  frequencyValue: number | null;
  frequencyTimeUnit: string | null;
}

/** Mirrors src/lib/sale.ts ContractSummary, as /api/catalog serves it.
 *  A contract is NOT a shelf item: it never enters the cart, and sells
 *  through the dedicated dialog below. */
interface ContractInfo {
  id: number;
  name: string;
  firstPaymentTotal: number | null;
  recurringPaymentTotal: number | null;
  totalContractTotal: number | null;
  depositAmount: number | null;
  autopayEnabled: boolean;
  autopaySchedule: AutopayScheduleInfo | null;
  numberOfAutopays: number | null;
  autopayTriggerType: string | null;
  actionUponCompletionOfAutopays: string | null;
  clientsChargedOn: string | null;
  clientsChargedOnSpecificDate: string | null;
  /** T99: already PLAIN TEXT. The server reduces Mindbody's HTML
   *  through src/lib/richtext.ts before serving it, and it is rendered
   *  as text here, never injected. */
  agreementTerms: string | null;
  soldOnline: boolean;
}

interface ShelfCategory {
  label: string;
  categoryIds: number[];
  /** T76: the rail section this entry lives under (categories.ts
   *  CounterSection). Optional only so an older payload still draws a
   *  rail (see `sectionOf`). */
  section?: string;
}

/** Mirrors src/lib/bundles.ts CounterBundle, as /api/catalog serves it. */
interface ShelfBundle {
  name: string;
  lines: { type: "Product" | "Service"; id: string | number; quantity: number }[];
}

interface CatalogState {
  categories: ShelfCategory[];
  bundles: ShelfBundle[];
  products: ShelfItem[];
  /** T297: the card processing fee, or null when it is off. */
  cardFee: CardFeeOffer | null;
  passes: ShelfItem[];
  /** T30: packages ride the cart like any shelf item. */
  packages: ShelfItem[];
  /** T30: contracts feed the Memberships chip and its dialog only. */
  contracts: ContractInfo[];
  /** T74: pass sub-category labels in rail order, only those with a
   *  visible pass. Empty means the Passes shelf is one plain grid. */
  passGroups: string[];
  /** T76: the shared favorites from app_settings, or null when nothing
   *  is stored for this target (no database, no row), in which case the
   *  device's own localStorage list applies. */
  favorites: FavPair[] | null;
}

/** A bundle every line of which resolved against the loaded catalog; only
 *  these render. `total` is the local sum of line prices, shelf-display
 *  only: the cart's real total still comes from /api/price-cart line by
 *  line, exactly as if each item had been tapped individually. */
interface ResolvedBundle {
  name: string;
  total: number;
  items: { item: ShelfItem; quantity: number }[];
}

/**
 * The pinned Favorites chip. Not a Mindbody category: its shelf is the
 * per-device starred items plus the hardcoded bundles, both resolved
 * against the already-loaded catalog, zero extra calls. The label cannot
 * collide with categories.ts (labels there are hand-picked).
 */
const FAVORITES_LABEL = "Favorites";

/** T30's two extra chips. Not Mindbody categories: Packages is fed by
 *  /sale/packages and Memberships by /sale/contracts, both riding the
 *  same /api/catalog response. Each renders only when it has content.
 *  Labels cannot collide with categories.ts (hand-picked there). */
const PACKAGES_LABEL = "Packages";
const MEMBERSHIPS_LABEL = "Memberships";

/** T76: the rail's top level after Favorites, in its fixed order. Passes
 *  and Retail are SECTIONS whose children are the pass sub-categories
 *  (plus Packages and Memberships) and the retail categories; Rentals is
 *  a leaf. The strings are categories.ts's `section` names, so the
 *  Passes header and the config entry that IS Passes share one label.
 *  The T39.2 "more" fold (RAIL_LIMIT) was retired here: the hierarchy
 *  holds every entry without folding. */
const PASSES_SECTION = "Passes";
const RETAIL_SECTION = "Retail";
const RENTALS_SECTION = "Rentals";
type RailSection =
  | typeof PASSES_SECTION
  | typeof RETAIL_SECTION
  | typeof RENTALS_SECTION;

/** A category's section, tolerating the pre-T76 payload (no `section`):
 *  no ids is Passes, a rental-sounding label is Rentals, the rest is
 *  Retail. The T67 harness feeds that older shape. */
function sectionOf(c: ShelfCategory): RailSection {
  if (
    c.section === PASSES_SECTION ||
    c.section === RETAIL_SECTION ||
    c.section === RENTALS_SECTION
  ) {
    return c.section;
  }
  if (c.categoryIds.length === 0) return PASSES_SECTION;
  return /rental|towel/i.test(c.label) ? RENTALS_SECTION : RETAIL_SECTION;
}

/** T76: "TEACHER ..." retail items are the staff's own stock (Food/Drink
 *  carries a TEACHER-prefixed twin of several drinks). A retail child
 *  with any of them gets General | Teacher sub-tabs: General hides
 *  them, Teacher shows them alone. Case-insensitive, trimmed. */
function isTeacherItem(item: ShelfItem): boolean {
  return /^teacher\b/i.test(item.name.trim());
}

/** One starred type+id pair, as persisted. Packages star like anything
 *  else on the shelf (T30): they are ordinary cart items. The shared
 *  list (T76) carries string ids; a device's older localStorage list
 *  may carry a pass's numeric id; itemKey stringifies, so both match. */
interface FavPair {
  type: "Product" | "Service" | "Package";
  id: string | number;
}

/** localStorage key, PER TARGET: sandbox stars must never render on the
 *  studio's shelf (item ids differ per site, so at best they would miss;
 *  at worst a sandbox id could collide with an unrelated prod item).
 *  Since T76 this is the fallback behind the shared list in the
 *  database: what the screen uses when /api/catalog serves no
 *  favorites, and what a star tap keeps writing so nothing regresses
 *  without a database. */
function favoritesKey(target: string): string {
  return `pos.favorites.${target}`;
}

/** A stored or served favorites list, kept only if it is one. */
function readFavPairs(parsed: unknown): FavPair[] {
  return Array.isArray(parsed)
    ? parsed.filter(
        (p): p is FavPair =>
          p !== null &&
          typeof p === "object" &&
          (p.type === "Product" ||
            p.type === "Service" ||
            p.type === "Package") &&
          (typeof p.id === "string" || typeof p.id === "number"),
      )
    : [];
}

/** T297: /api/catalog's `cardFee`, or null when it is off or malformed. */
function readCardFee(raw: any): CardFeeOffer | null {
  const item = raw?.item;
  if (
    !item ||
    (typeof item.id !== "string" && typeof item.id !== "number") ||
    typeof raw?.rate !== "number" ||
    typeof raw?.underCents !== "number"
  ) {
    return null;
  }
  const available: number[] = Array.isArray(raw?.availableCents)
    ? raw.availableCents.filter((c: unknown): c is number => Number.isInteger(c) && (c as number) > 0)
    : [];
  if (available.length === 0) return null;
  return {
    item: { ...(item as ShelfItem), type: "Product", cardFee: true },
    rule: { productId: String(item.id), rate: raw.rate, underCents: raw.underCents },
    available: new Set(available),
  };
}

/** Same key shape the cart uses, so an item is one identity everywhere. */
function itemKey(type: string, id: string | number): string {
  return `${type}-${id}`;
}

/** /api/catalog's payload into shelf state. Shared by the first load and
 *  T38's Recheck, so the two cannot drift. */
function parseCatalog(body: any): CatalogState {
  return {
    categories: body?.categories ?? [],
    bundles: body?.bundles ?? [],
    products: body?.products ?? [],
    cardFee: readCardFee(body?.cardFee),
    passes: body?.passes ?? [],
    packages: body?.packages ?? [],
    contracts: body?.contracts ?? [],
    passGroups: Array.isArray(body?.passGroups) ? body.passGroups : [],
    favorites: Array.isArray(body?.favorites)
      ? readFavPairs(body.favorites)
      : null,
  };
}

/** T74's label for passes the payload left ungrouped. Since T76 every
 *  pass on the Passes shelf carries a group (the rule fills what no T74
 *  group names), so this is a fallback for an older payload only; it is
 *  never a group label (shelfconfig's RESERVED_GROUP_LABEL refuses it). */
const OTHER_GROUP_LABEL = "Other";

/** One block of the grid: a kicker (null for the bare grid) over its
 *  items, or over contracts for the Memberships block (a contract is
 *  not a shelf item, T30; it renders its own card and opens the
 *  membership dialog). */
interface ShelfSection {
  /** T95: this block is the Gift card cell, which is not a catalog item
   *  and opens the amount box instead of ringing anything up. */
  giftCard?: boolean;
  /** T256: this block is the Add credit cell, which opens the credit
   *  keypad. */
  accountCredit?: boolean;
  label: string | null;
  items: ShelfItem[];
  contracts: ContractInfo[];
}

/**
 * T76: the Passes section's children in rail order: the pass groups
 * with an item on the Passes shelf (the payload's order: the fixed
 * labels, custom labels after), an Other fallback when a pass carries
 * no known group, then Packages and Memberships when they have
 * something to sell. Pete's list did not name the last two; they have
 * nowhere else to live.
 */
function passChildren(catalog: CatalogState, passes: ShelfItem[]): string[] {
  /* Packages and Memberships arrive inside passGroups in the configured
   * order (shelfconfig, 2026-09-14); a payload from before that names
   * neither, so they are appended when they have something to sell. */
  const isPinned = (l: string) => l === PACKAGES_LABEL || l === MEMBERSHIPS_LABEL;
  const has = (l: string) =>
    l === PACKAGES_LABEL
      ? catalog.packages.length > 0
      : l === MEMBERSHIPS_LABEL
        ? catalog.contracts.length > 0
        : passes.some((i) => i.group === l);
  const ordered = catalog.passGroups.filter(has);
  const groups = ordered.filter((l) => !isPinned(l));
  const other = passes.some((i) => !i.group || !groups.includes(i.group));
  const missing = [PACKAGES_LABEL, MEMBERSHIPS_LABEL].filter(
    (l) => has(l) && !ordered.includes(l),
  );
  /* Other sits after the last pass group, before any pinned cell the
   * order put at the end. */
  const lastGroup = ordered.reduce((at, l, i) => (isPinned(l) ? at : i), -1);
  const out = [...ordered];
  if (other) out.splice(lastGroup + 1, 0, OTHER_GROUP_LABEL);
  return [...out, ...missing];
}

/**
 * The Passes shelf's blocks: with no child chosen, every child under
 * its kicker (the T74 "All" rendering); a chosen child's block alone,
 * unlabelled. A child the catalog no longer offers reads as All.
 */
function passSections(
  catalog: CatalogState,
  passes: ShelfItem[],
  children: string[],
  child: string | null,
): ShelfSection[] {
  const groups = children.filter(
    (l) =>
      l !== OTHER_GROUP_LABEL && l !== PACKAGES_LABEL && l !== MEMBERSHIPS_LABEL,
  );
  const block = (label: string): ShelfSection => {
    if (label === PACKAGES_LABEL) {
      return { label, items: catalog.packages, contracts: [] };
    }
    if (label === MEMBERSHIPS_LABEL) {
      return { label, items: [], contracts: catalog.contracts };
    }
    if (label === OTHER_GROUP_LABEL) {
      return {
        label,
        items: passes.filter((i) => !i.group || !groups.includes(i.group)),
        contracts: [],
      };
    }
    return { label, items: passes.filter((i) => i.group === label), contracts: [] };
  };
  if (child !== null && children.includes(child)) {
    return [{ ...block(child), label: null }];
  }
  return children.map(block);
}

/**
 * T41: what one category button shows. "Passes" (the entry with no
 * category ids) is every pricing option the server left unrouted; any
 * other button is its retail products plus the pricing options
 * /api/catalog stamped with its id (towel and mat rentals are services
 * in a service category, never products). One function for the shelf
 * and the rail, so the rail can hide exactly the buttons whose shelf
 * would be empty.
 */
function categoryShelf(
  catalog: CatalogState,
  category: ShelfCategory,
): ShelfItem[] {
  if (category.categoryIds.length === 0) {
    return catalog.passes.filter((p) => p.categoryId === null);
  }
  const wanted = (p: ShelfItem) =>
    p.categoryId !== null && category.categoryIds.includes(p.categoryId);
  return [...catalog.products.filter(wanted), ...catalog.passes.filter(wanted)];
}

/**
 * T255: the cart screen's item search (Pete: "in the cart page, we need a
 * search bar where people can search for an item and have it come up",
 * with "gift card" as his example). It searches what is ALREADY loaded --
 * the catalog payload and the gift card list -- and makes no call: the
 * shelf is the live catalog, read when the screen opened and refreshed by
 * the header's own refresh, so there is nothing fresher to ask.
 *
 * Every word of the query must appear somewhere in the item's words,
 * which are its name and the shelf it lives on, so "gift card" finds the
 * gift cards, "towel" finds what is filed under Towel and Mat, and "10
 * class" finds the ten-class pass without caring about word order.
 */
const SHELF_SEARCH_MIN = 2;
const SHELF_SEARCH_LIMIT = 60;
function shelfMatches(
  words: readonly string[],
  ...fields: (string | null | undefined)[]
): boolean {
  const hay = fields
    .filter((f): f is string => typeof f === "string" && f.length > 0)
    .join(" ")
    .toLowerCase();
  return words.every((w) => hay.includes(w));
}
function shelfQueryWords(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter((w) => w.length > 0);
}

/**
 * One rung-up line. Keyed by type+id AND recipient (cartKey below), so
 * re-tapping an item bumps its quantity instead of adding a duplicate
 * line, and the same item bought for two different people is two lines.
 */
interface CartEntry {
  key: string;
  item: CartItem;
  quantity: number;
  /**
   * T90 (Pete: "another client can be selected and the pass is
   * attributed to them"): who this line is FOR, when it is not the
   * client paying. Null for the ordinary line. The ticket reads
   * "Drop In (Alison Stewart)", and the charge sends the line with its
   * `forClientId` so /api/checkout files it as its own Mindbody sale
   * under that client (one ClientId per cart; see src/lib/sale.ts
   * groupByRecipient).
   */
  forClient?: SaleRecipient | null;
}

/**
 * T95: a gift card ON THE TICKET. It looks like a shelf item to every
 * part of the ticket (a name, a price, a stepper) and is NOT one to the
 * charge: a gift card is not a cart item, so these lines are held out of
 * the Mindbody cart and sent as `giftCards` instead, one
 * /sale/purchasegiftcard call per card (see /api/checkout).
 *
 * `id` is the gift card PRODUCT's id, which is all the server needs; the
 * price here is display only, exactly as a shelf item's is, and
 * /api/checkout re-reads the live product to price the sale.
 */
interface GiftCardItem {
  id: number;
  name: string;
  /**
   * T104, Pete: "the ticket rows currently list the gift card items as
   * 'Gift card $123' next to the price, so it looks like 'Gift card $123
   * $123'. this is redundant ... instead, the ticket rows should also say
   * the name of the gift card in small/lighter text under the title of
   * 'Gift card'". So `name` is the title, "Gift card", and this is the
   * line under it: the studio's own name for the product, the T101
   * `giftCardName`. The custom amount card has no product name worth
   * showing and says what it is instead (see `giftCardSubName`).
   */
  subName: string;
  price: number;
  /** A gift card is not taxed: the product's SalePrice is what the
   *  purchase charges, and there is no tax line on it. */
  taxExempt: true;
  taxRate: null;
  type: "GiftCard";
  categoryId: null;
  /** What the card will be worth, which is not always what it costs. */
  cardValue: number;
  /** T96: sold through the editable product, and so for an amount the
   *  teacher typed rather than for the product's own figures. The amount
   *  travels to /api/checkout, which is the only line on a ticket where
   *  a number comes from the browser; the route re-reads the product and
   *  refuses an amount on anything else. */
  editable: boolean;
}

/**
 * T256: account credit ON THE TICKET (Pete: "we need to add the ability
 * to add credit to a student's account"). Like a gift card it is NOT a
 * cart item: the API cannot price the studio's ADD CREDIT item in a cart
 * (nineteen Test shapes, all $0.00), so it sells through
 * /sale/purchaseaccountcredit and the charge sends `accountCredit: {
 * amount }` beside the cart. It may share the ticket with ordinary lines
 * (Pete, of two Mindbody steps behind one Finalize: "that's fine with
 * me"): /api/checkout buys credit for the whole ticket on the tender and
 * pays the other lines from the account. It never shares one with a gift
 * card or a line for someone else, it is always quantity one, and it
 * needs a real client, never the house client. `price` is the amount the teacher typed on the keypad, which
 * is all that travels; /api/checkout rehearses it with `Test: true` and
 * asserts what Mindbody would charge before a cent moves.
 */
interface CreditItem {
  id: "credit";
  name: string;
  price: number;
  /** No tax: the credit is money on the account, not a sale of goods. */
  taxExempt: true;
  taxRate: null;
  type: "AccountCredit";
  categoryId: null;
  /**
   * T259: set while the credit is armed to be GIVEN at no charge: the
   * client and the amount the teacher's `credit`-purpose PIN was typed
   * for, the one-shot token and the reason. The line then charges
   * nothing (the ticket's total is $0.00) and stands alone. Anything that
   * changes the amount builds a new item without it, and SaleScreen drops
   * the line when the client changes or another line joins it.
   */
  noCharge?: NoChargeArm;
}

/** T259: a no-charge credit's authorization, for one amount and one
 *  client. Never stored anywhere but this line. */
interface NoChargeArm {
  clientId: string;
  cents: number;
  token: string;
  reason: string;
  teacherName: string;
}

/** T259: the line's armed no-charge credit, when the cart is exactly that
 *  one line, for this amount and this client; else null. */
function armedNoCharge(
  cart: readonly CartEntry[],
  clientId: string | null,
): NoChargeArm | null {
  if (cart.length !== 1) return null;
  const line = cart[0];
  if (line === undefined || !isCreditLine(line)) return null;
  const nc = (line.item as CreditItem).noCharge;
  if (nc === undefined || clientId === null || nc.clientId !== clientId) return null;
  if (Math.round(line.item.price * 100) !== nc.cents || line.quantity !== 1) return null;
  return nc;
}

/** T259: what the ticket's credit lines CHARGE: a no-charge credit adds
 *  nothing to the total, ordinary credit its amount. */
function creditCharged(cart: readonly CartEntry[]): number {
  return roundToCents(
    cart
      .filter(isCreditLine)
      .filter((l) => (l.item as CreditItem).noCharge === undefined)
      .reduce((n, l) => n + l.item.price * l.quantity, 0),
  );
}

/** Anything a ticket line can be. */
type CartItem = ShelfItem | GiftCardItem | CreditItem;

/** T95: is this line a gift card to be SOLD (rather than a cart item)? */
function isGiftCardLine(line: CartEntry): boolean {
  return line.item.type === "GiftCard";
}

/** T256: is this line account credit? */
function isCreditLine(line: CartEntry): boolean {
  return line.item.type === "AccountCredit";
}

/** T256: a line that is not a Mindbody cart item: a gift card or account
 *  credit, each sold through its own call. Everything that talks to the
 *  cart (the pricing loop, the cart's own total) leaves these out. */
function isOffCartLine(line: CartEntry): boolean {
  return isGiftCardLine(line) || isCreditLine(line);
}

/** T256: the one credit line's key and title. */
const CREDIT_LINE_KEY = "AccountCredit-credit:self";
const ACCOUNT_CREDIT_TITLE = "Account credit";
/** T256: the Retail child the Add credit cell lives under. */
const ACCOUNT_CREDIT_LABEL = "Account credit";
/** T256: keep in sync with CREDIT_MAX_USD in src/lib/sale.ts, which is
 *  where it is enforced; this copy only says it on the keypad. */
const CREDIT_MAX_DOLLARS = 2000;
/** T256: the two things account credit cannot share a ticket with. A
 *  gift card is its own Mindbody sale with its own payment, and a line
 *  for someone else would be paid from THIS client's account. */
const CREDIT_WITH_GIFT =
  "Account credit and a gift card are two separate sales in Mindbody. " +
  "Sell one, then the other.";
const CREDIT_WITH_OTHER =
  "Account credit cannot share a ticket with a line bought for someone " +
  "else: the rest of the ticket is paid from this client's account.";

function creditItem(amount: number, noCharge?: NoChargeArm): CreditItem {
  return {
    id: "credit",
    name: noCharge ? NO_CHARGE_TITLE : ACCOUNT_CREDIT_TITLE,
    price: roundToCents(amount),
    taxExempt: true,
    taxRate: null,
    type: "AccountCredit",
    categoryId: null,
    ...(noCharge ? { noCharge } : {}),
  };
}

/**
 * The ticket line for one gift card. T95 read "Gift card $50.00" beside
 * the row's own $50.00 figure, which is the redundancy T104 removes: the
 * title is "Gift card" and the product's name goes UNDER it, in the
 * sub-line the row already has. `amount` is the teacher's figure on the
 * editable product, and the product's own value and price on a fixed one.
 */
function giftCardItem(product: GiftCardProduct, amount?: number): GiftCardItem {
  const value = product.editable ? (amount ?? 0) : product.cardValue;
  const price = product.editable ? (amount ?? 0) : product.salePrice;
  return {
    id: product.id,
    name: GIFT_CARD_TITLE,
    subName: giftCardSubName(product, value, price),
    price,
    taxExempt: true,
    taxRate: null,
    type: "GiftCard",
    categoryId: null,
    cardValue: value,
    editable: product.editable,
  };
}

/** T96: the gift card line's key. The product id is not enough any more:
 *  two custom cards of different amounts are the same product and must
 *  be two lines, while a second card of the SAME amount still bumps the
 *  one line to two. */
function giftCardKey(item: GiftCardItem): string {
  return `${cartKey(item, null)}:${Math.round(item.price * 100)}`;
}

/**
 * T101, Pete: "The gift card section was supposed to have a list of
 * items but instead it has dollar amounts as the button labels. List the
 * items names and the dollar amount for each one."
 *
 * What a gift card product is CALLED. Mindbody's `GiftCard` schema
 * carries no Name at all (docs/mindbody-openapi/sale.yml: Id,
 * LocationIds, Description, EditableByConsumer, CardValue, SalePrice,
 * ...), so the studio's product name arrives in `Description`; the
 * drawer's Shelf tab already reads it that way
 * (src/app/api/admin/shelf/route.ts). A product with none falls back to
 * its amount, which is exactly what the chip read before this ticket.
 */
/** T104: every gift card line's title. The amount is the row's own
 *  column, so it is not repeated here. */
const GIFT_CARD_TITLE = "Gift card";

/**
 * T104: the line under that title.
 *
 * A fixed product carries the studio's name for the pre-printed card
 * ("5 class pack"), which is exactly what Pete asked to see. Two cases
 * have no name to show and say what they are instead, rather than leaving
 * the line empty: the EDITABLE product, which is not a stocked card at
 * all but the amount the teacher typed ("custom amount", the words on
 * the cell that sold it), and a fixed product the studio gave no
 * description, which is "set amount" for the same reason -- T101's
 * `giftCardName` falls back to "$50.00 gift card" there, and that would
 * print the figure twice, which is the bug this ticket removes.
 *
 * A card worth more or less than it costs also names its VALUE, since
 * the row's figure is what is CHARGED and the value would otherwise be
 * nowhere on the ticket (site 471 prices every card at its value, so
 * this is the case that would have gone unnoticed).
 */
function giftCardSubName(
  product: GiftCardProduct,
  value: number,
  price: number,
): string {
  const base = product.editable
    ? "custom amount"
    : typeof product.description === "string" && product.description.trim()
      ? product.description.trim()
      : "set amount";
  return Math.round(value * 100) === Math.round(price * 100)
    ? base
    : `${base}, a ${money(value)} card`;
}

function giftCardName(p: GiftCardProduct): string {
  return typeof p.description === "string" && p.description.trim()
    ? p.description.trim()
    : `${money(p.cardValue)} gift card`;
}

/**
 * T104 review: what a gift card product is CALLED on screen, wherever
 * the figure is already beside it.
 *
 * `giftCardName` above falls back to "$50.00 gift card", which is right
 * for a spoken label standing on its own ("One fewer $50.00 gift card")
 * and wrong everywhere the amount is drawn next to it: the pad's chips
 * read "$40.00 gift card" over "$40.00", and their title read "$40.00
 * gift card: a $40.00 gift card". That is Pete's complaint ("so it looks
 * like 'Gift card $123 $123'. this is redundant") on the one surface the
 * ticket left alone, and it made one product read two ways, since the
 * new cell beside it already says "Gift card" there.
 */
function giftCardTitle(p: GiftCardProduct): string {
  return typeof p.description === "string" && p.description.trim()
    ? p.description.trim()
    : GIFT_CARD_TITLE;
}

/**
 * T107, Pete: "I will rename the items, but let's improve the display of
 * this. Make it so "Gift Card" is automatically put on the second line of
 * the button's text", then: "change it so there is a gift icon on that
 * second line where 'Gift Card' would be. So, essentially, replace 'Gift
 * Card' with the gift icon."
 *
 * The studio is renaming its cards in Mindbody so most end in "Gift
 * Card", and today they wrap wherever the box happens to break, so "1
 * Week Unlimited Gift / Card" and "1 month Unlimited Yoga / Gift Card"
 * read differently from each other. A name that ENDS with those two words
 * is split here: the LEAD is drawn on the first line and the second line
 * carries the gift glyph in place of the words, so every cell breaks in
 * the same place and the words the whole shelf shares are not repeated
 * seven times.
 *
 * A name that does not end that way ("5 Class Pack") returns null and is
 * drawn exactly as it is today, with no icon. So is a product called only
 * "Gift Card", because the pattern wants a lead: a glyph with nothing
 * above it names nothing.
 *
 * This is for a NAME on a control and nothing else. The cell's own
 * aria-label and title still carry the WHOLE name as one string, the
 * glyph is decorative, and every sentence and every server-side refusal
 * is untouched: a teacher on a screen reader hears exactly what they
 * heard before.
 *
 * Only the LEAD comes back. The two words it matched are not needed by
 * anyone: the cell draws the glyph in their place and the ticket row
 * (the only other caller) drops them too.
 */
function giftCardNameLead(name: string): string | null {
  return /^(.*\S)\s+gift\s+card\s*$/i.exec(name)?.[1] ?? null;
}

/** T96: the product the pad sells through, or null when the site has
 *  none. Mirrors editableGiftCardProduct in src/lib/giftcardsale.ts,
 *  including the lowest-id rule. */
function editableGiftCard(
  products: readonly GiftCardProduct[],
): GiftCardProduct | null {
  let best: GiftCardProduct | null = null;
  for (const p of products) {
    if (!p.editable) continue;
    if (best === null || p.id < best.id) best = p;
  }
  return best;
}

/** T95: the Retail child the Gift card cell lives under. Not a Mindbody
 *  category: its shelf is one fixed cell, and it renders only when the
 *  site actually offers gift cards. */
const GIFT_CARDS_LABEL = "Gift cards";

/** T90: a line's recipient, as the search modal picked them. */
export interface SaleRecipient {
  id: string;
  name: string;
}

/**
 * T92: does this item have to belong to a Mindbody account? A Service is
 * a pricing option and a Package is a bundle of them, so both land on a
 * person; a Product is a thing off the shelf and lands on nobody (Pete:
 * "A walk-in should not be able to buy passes, only retail items").
 */
function isPassItem(item: CartItem): boolean {
  /* A T95 gift card is not a pass: it is a bearer instrument that needs
   * no owner, which is why T92's rule does not reach it (and why the
   * checkout refuses a gift card beside a line bought for someone
   * else). CartItem, not ShelfItem, so a cart line can be asked. */
  return item.type === "Service" || item.type === "Package";
}

/** T92: the lineKey the pass-owner modal borrows for the T90 recipient
 *  search, for an item that is NOT in the cart yet. Nothing enters the
 *  cart until it has a home, so the pick comes back against this
 *  sentinel rather than a real line. */
const PENDING_PASS_KEY = "t92-pending-pass";

/**
 * T100: one refused pass the note offers to sell as a gift card. The
 * name is for the control's label when more than one line went, and the
 * cents are what the amount box opens on, so the teacher confirms a
 * figure rather than typing the price of something that just left the
 * ticket.
 */
interface RefusedGiftOffer {
  /** The refused ITEM's key, which is also this offer's React key: T90
   *  lets the same pass sit on the ticket twice (one line for the payer,
   *  one for somebody else) and a refusal takes both, but there is one
   *  pass to gift and so one offer (T100 review). */
  key: string;
  name: string;
  cents: number;
  /** T112: the shelf item itself, so the two offers added here can put
   *  the pass BACK on the ticket (for another client, or on an
   *  override) rather than only describing it. */
  item: ShelfItem;
  /** T112: Mindbody's own sentence for THIS pass, which the override
   *  dialog shows and the record repeats. The notice's `text` can name
   *  several lines at once; this is the one that named this one. */
  reason: string;
}

/**
 * T112: an armed override. Pete: "this needs to have the ability to
 * override, like other things in the app. teacher PIN and reason can be
 * given", and, for the case where Mindbody refuses anyway: "if that
 * doesn't work then we can use the 'Returning Student 2-week unlimited'
 * item and discount it to be at the standard 2-week special price behind
 * the scenes".
 *
 * Like ArmedDiscount, the SHAPE is the rule: there is no way to hold an
 * armed override with nobody behind it. The token is the one-shot value
 * /api/teacher/verify signed for purpose "override"; the pricing loop and
 * the charge both hand it back, and the server spends it once, at the
 * charge.
 */
interface ArmedOverride {
  mode: "attempt" | "substitute";
  /** The REFUSED pass's id. The server resolves everything else from it,
   *  so this is the only id the browser gets to choose. */
  metadataId: string;
  /** The refused pass's name and Mindbody's sentence, for the record. */
  pass: string;
  refusal: string;
  reason: CompReason;
  teacher: StaffChoice;
  token: string;
  /** The substitute, when the substitution is what was taken. */
  substitute: SubstituteOffer | null;
}

/** The envelope the two routes take. One place, so the cart that was
 *  priced and the cart that gets charged carry the same authorization. */
function overrideEnvelope(o: ArmedOverride) {
  return {
    token: o.token,
    reason: o.reason,
    metadataId: o.metadataId,
    pass: o.pass,
    refusal: o.refusal,
    mode: o.mode,
  };
}

/** What the ticket says while an override is armed. Nobody tenders a
 *  sale without reading which pass is really on it and whose
 *  authorization put it there. */
function overrideNotice(o: ArmedOverride): string {
  if (o.substitute !== null) {
    return (
      `${o.substitute.name} is on the ticket in place of ${o.pass}, which ` +
      `Mindbody refused. ${o.substitute.sentence} Authorized by ` +
      `${o.teacher.name}.`
    );
  }
  return (
    `${o.pass} is on the ticket on your override: Mindbody priced it under ` +
    `${o.teacher.name}'s own login. It can still refuse the sale itself, ` +
    `and it will say so.`
  );
}

/** The cart key: the item's identity, plus whose line it is. */
function cartKey(
  item: { type: string; id: string | number },
  forClientId: string | null,
): string {
  return `${itemKey(item.type, item.id)}:${forClientId ?? "self"}`;
}

/** How the ticket, the pay screen, the done screen and the receipt lines
 *  all name a line: "Drop In", or "Drop In (Alison Stewart)". */
function lineLabel(line: CartEntry): string {
  return line.forClient ? `${line.item.name} (${line.forClient.name})` : line.item.name;
}

/**
 * T104: the same line as ONE string, for every place that has no room
 * for a second (an aria-label, the quantity pad's line, the recheck's
 * list of what was dropped). The row shows the amount in its own column
 * and the name under the title; a label reading only "Gift card" would
 * name neither the card nor its figure on a ticket holding three.
 */
function lineText(line: CartEntry): string {
  const item = line.item;
  if (item.type !== "GiftCard") return lineLabel(line);
  /* T104 review: the figure this leads with is the one the sub-line does
     NOT already carry. A card worth what it costs is named by its value,
     which is also the row's own figure; a card priced under its value has
     that value in the sub-line ("Friends and family, a $60.00 card"), and
     leading with it too read "Gift card $60.00, Friends and family, a
     $60.00 card". Each figure once, and the one this label owes a teacher
     reading a ticket of three is what the line CHARGES. */
  const same =
    Math.round(item.cardValue * 100) === Math.round(item.price * 100);
  return `${item.name} ${money(same ? item.cardValue : item.price)}, ${item.subName}`;
}

/**
 * T104 review: the same line NAMED but with no figure on it, for the one
 * sentence that supplies its own two ("X: $50.00 is now $45.00"). With
 * `lineText` there it read "Gift card $50.00, 5 class pack: $50.00 is now
 * $45.00", which is Pete's complaint again in the sentence this ticket
 * claims to have cleaned.
 */
function lineNameOnly(line: CartEntry): string {
  const item = line.item;
  if (item.type !== "GiftCard") return lineLabel(line);
  return `${item.name}, ${item.subName}`;
}

/** T104: the line under a row's title, or null when it has none. Only a
 *  gift card has one today.
 *
 *  T107: a trailing "Gift Card" comes OFF this line, so a product the
 *  studio called "Single Class Gift Card" reads "Gift card" over "Single
 *  Class" rather than saying those words twice in two type sizes (the
 *  coordinator proposed it and Pete agreed: "I was tralking only about
 *  the button. GO aheard and do the gift icon on the button and do your
 *  choice on the ticket"). Display only, and only here: `item.subName` is
 *  still the whole name, which is what `lineText` and `lineNameOnly`
 *  build the row's title, its spoken label, the quantity pad's line and
 *  the recheck's sentences from. Trimming `subName` itself took the words
 *  off the title too, which is the opposite of the point.
 *
 *  A card whose value is not its price carries that value in this line
 *  ("Single Class Gift Card, a $60.00 card"), so the words are trimmed
 *  from the NAME part and the rest of the line is left alone. */
function lineSubName(line: CartEntry): string | null {
  const item = line.item;
  if (item.type !== "GiftCard") return null;
  const cut = item.subName.indexOf(", a ");
  const name = cut === -1 ? item.subName : item.subName.slice(0, cut);
  const rest = cut === -1 ? "" : item.subName.slice(cut);
  return `${giftCardNameLead(name) ?? name}${rest}`;
}

/**
 * T201: the ticket as the CUSTOMER DISPLAY renders it (Phase 2.5 item 2,
 * design "Scene 2"). The same lines the teacher's ticket shows, named the
 * way the ticket names them, with no id of any kind on them: the payload
 * carries no client id, no pricing option id, no product id and nothing
 * about a card, and /api/display/present rebuilds it field by field
 * besides.
 */
function displayTicketLines(cart: readonly CartEntry[]): TicketLine[] {
  return cart.map((line) =>
    /* T297: the fee is one line of its amount, never "23 x $0.01". */
    isCardFeeLine(line)
      ? {
          name: line.item.name,
          quantity: 1,
          unitPrice: roundToCents(line.item.price * line.quantity),
          linePrice: roundToCents(line.item.price * line.quantity),
        }
      : {
    name: lineNameOnly(line),
    quantity: line.quantity,
    unitPrice: line.item.price,
    /* The line's extended price, derived exactly as the teacher's ticket
     * derives it from the catalog's unit price. Every TOTAL below is
     * Mindbody's own. */
    linePrice: roundToCents(line.item.price * line.quantity),
  });
}

/**
 * T201: one ticket payload, built the same way for the live mirror and
 * for the post-sale summary.
 *
 * The rule that shapes it: **no figure here is this screen's arithmetic
 * standing in for Mindbody's.** A cart that is being priced, that was
 * suppressed, or whose total Mindbody disagreed with carries NO totals at
 * all, and the display draws the lines and waits. The one addition is the
 * gift cards' own prices, which is the addition the teacher's ticket
 * already makes and which /api/checkout rehearses with `Test: true`
 * before a cent moves.
 */
function displayTicketPayload(input: {
  mode: TicketMode;
  cart: readonly CartEntry[];
  priced: PricedResult | null;
  pricing: boolean;
  clientName: string | null;
  giftCardsCharged: number;
  giftDiscountOff: number;
  /** T240: how the student is paying, in words, or null with no tender
   *  on the ticket yet (the display then names none). */
  tenders: readonly TicketTender[] | null;
  /** T241: the other ways to pay the student may pick on the display,
   *  or null for none (the server drops an offer that cannot apply). */
  choices?: readonly TenderOffer[] | null;
  /** T289: the card reader declined the card. T296: or is asking for it. */
  readerNote?: "waiting" | "declined" | null;
}): TicketPayload {
  const saleLines = input.cart.filter((line) => !isOffCartLine(line));
  /* T256: account credit is untaxed and priced by the amount typed, so it
     adds to the total the way a gift card's own price does. */
  /* T259: a no-charge credit adds nothing. */
  const creditDue = creditCharged(input.cart);
  const priced = input.pricing ? null : input.priced;
  const usable =
    priced !== null && !priced.suppressed && !priced.disagrees;
  const cartTotal = saleLines.length === 0 ? 0 : usable ? priced.grandTotal : null;
  const discountTotal = roundToCents(
    (usable ? (priced.discountTotal ?? 0) : 0) + input.giftDiscountOff,
  );
  return {
    ...(input.mode === "live" && input.readerNote
      ? { readerNote: input.readerNote }
      : {}),
    mode: input.mode,
    clientFirstName: displayFirstName(input.clientName),
    lines: displayTicketLines(input.cart),
    subtotal:
      usable && priced.subTotal !== null
        ? roundToCents(priced.subTotal + creditDue)
        : saleLines.length === 0 && creditDue > 0
          ? creditDue
          : null,
    ...(discountTotal > 0 ? { discountTotal } : {}),
    tax: usable ? priced.taxTotal : saleLines.length === 0 && creditDue > 0 ? 0 : null,
    total:
      cartTotal === null
        ? null
        : roundToCents(cartTotal + input.giftCardsCharged + creditDue),
    ...(input.tenders !== null && input.tenders.length > 0
      ? { tenders: [...input.tenders] }
      : {}),
    ...(input.choices !== undefined &&
    input.choices !== null &&
    input.choices.length > 0
      ? { choices: input.choices.map((c) => ({ ...c })) }
      : {}),
  };
}

/** Mirrors src/lib/sale.ts PricedCart, as /api/price-cart returns it. */
interface PricedResult {
  /** True when the cart has no client and no POS_HOUSE_CLIENT_ID is
   *  configured: Mindbody refuses to price a client-less cart (confirmed
   *  live 2026-08-30), so the route answered instantly with only the
   *  local expectedTotal. Rendered as a muted estimate, never an error
   *  and NEVER a chargeable total. */
  needsClient?: boolean;
  suppressed: boolean;
  subTotal: number | null;
  discountTotal: number | null;
  taxTotal: number | null;
  grandTotal: number | null;
  expectedTotal: number;
  /** T75: the shelf's pre-tax sum, the figure `disagrees` compares. */
  expectedSubtotal: number;
  /** T79: the server's spread of the armed discount (0 without one),
   *  and whether Mindbody's DiscountTotal disagreed with it; `disagrees`
   *  covers that case too. */
  expectedDiscount?: number;
  discountDisagrees?: boolean;
  disagrees: boolean;
  /** T30: true when the cart holds a package line. The server skips the
   *  strict disagree assertion for these carts (a package row carries no
   *  usable tax info), so the receipt shows a quiet "priced by Mindbody"
   *  line and the server total stands as the only number. */
  packagePricing?: boolean;
  usedPaymentStub: boolean;
  /** T38: present only when `disagrees` is true; one entry per cart
   *  line, both sides' pricing. Diagnostic, never charged. */
  lineAudit?: LineAudit[];
  /** T90: one entry per Mindbody cart when the ticket holds a line for
   *  another client, the payer's first, each with the total MINDBODY
   *  priced for it. Absent for an ordinary one-cart ticket. Read by T93's
   *  typed card, which is authorized once per cart and has to say so
   *  before the tap. Never a browser estimate: a cart Mindbody could not
   *  price carries a null grandTotal and the sentence says so. */
  carts?: { forClientId: string | null; grandTotal: number | null }[];
  /** T297: set by the Cart screen, not the route: the card fee's quantity
   *  (cents) on the cart this answer priced, and that cart's contents
   *  without the fee, so the fee is only ever judged against the pricing
   *  of the ticket on screen. */
  feeCents?: number;
  contentKey?: string;
  /** T220: what became of the promotion code this pricing carried
   *  (src/lib/promocode.ts PromotionOutcome). Applied means the totals
   *  above are the coded cart's, Mindbody's own; not applied means they
   *  are the cart's without it and `refusal` says why. */
  promotion?: {
    code: string;
    applied: boolean;
    discount: number | null;
    refusal: string | null;
  };
}

/** Mirrors src/lib/sale.ts LineAudit. Built server-side only for a
 *  disagreeing cart (Pete, fifth live test: $130.20 ours against
 *  Mindbody's $258.85, and the stop could not say which line). A null
 *  Mindbody side means no line of theirs matched ours by id, which is
 *  the loudest finding here: the item we sent is not the item priced. */
interface LineAudit {
  name: string | null;
  type: "Product" | "Service" | "Package";
  metadataId: string;
  quantity: number;
  ourPrice: number;
  /** 0 for an exempt line; null when the catalog carried no rate and the
   *  server taxed it at the studio fallback. */
  ourTaxRate: number | null;
  ourExtended: number;
  theirPrice: number | null;
  theirTaxRate: number | null;
  theirQuantity: number | null;
}

/** The client a sale is for, when attached. A subset of the search
 *  result shape, so page.tsx maps into it without this file importing
 *  page types. */
export interface SaleClient {
  id: string;
  name: string;
  balance: number | null;
}

/** Keep in sync with src/lib/sale.ts MAX_LINE_QUANTITY (the server
 *  rejects past it; this clamp is only what keeps the steppers honest). */
const MAX_LINE_QUANTITY = 99;

/** How long a cart holds still before it is priced. Long enough that a
 *  run of +/+/+ taps costs one metered Test call, short enough that the
 *  total never feels stale. */
const PRICE_DEBOUNCE_MS = 400;

function money(n: number): string {
  return n.toLocaleString([], { style: "currency", currency: "USD" });
}

/** A tax rate as the audit table prints it: "10.35%", "no tax". */
function pct(rate: number | null): string {
  if (rate === null) return "no rate";
  if (rate === 0) return "no tax";
  return `${(rate * 100).toLocaleString([], { maximumFractionDigits: 2 })}%`;
}

/** Mirrors src/lib/sale.ts roundToCents (not imported: that module pulls
 *  the server-side Mindbody client, which has no place in the browser
 *  bundle). Same epsilon, same half-up, so the estimate lands on the
 *  same cent expectedTotal would. */
function roundToCents(amount: number): number {
  return Math.round((amount + Number.EPSILON) * 100) / 100;
}

/**
 * T38: what the browser can say about a cart BEFORE Mindbody answers
 * (Pete: "loading items to the cart should optimistically be added.
 * currently it's a bit slow due to the network request being awaited").
 * The cart already carries each line's shelf price, exemption and own
 * tax rate; the one thing it may lack is a rate for a line the catalog
 * returned none for, and for that the server's fallback rides in on
 * /api/config. With no fallback in hand the estimate stops at the
 * subtotal and says tax is pending: a rate invented here would be a
 * number with no source, and the design doc's rule is that no such
 * number reaches the screen.
 *
 * Same arithmetic as expectedTotal (per-line rate, one round at the end)
 * so the estimate and the assertion the server makes agree to the cent
 * when the catalog is current. This is an ESTIMATE: it renders muted and
 * labelled, the totals swap to Mindbody's the moment they land, and
 * nothing in the payment seam can read it. `chargeable` requires a
 * fresh server price and did not change.
 */
function estimateCart(
  cart: readonly CartEntry[],
  fallbackRate: number | null,
): { subTotal: number; taxTotal: number | null; grandTotal: number | null } {
  let subTotal = 0;
  let total = 0;
  let taxKnown = true;
  for (const line of cart) {
    const extended = line.item.price * line.quantity;
    subTotal += extended;
    const rate = line.item.taxExempt
      ? 0
      : (line.item.taxRate ?? fallbackRate);
    if (rate === null) {
      taxKnown = false;
      continue;
    }
    total += extended * (1 + rate);
  }
  subTotal = roundToCents(subTotal);
  if (!taxKnown) return { subTotal, taxTotal: null, grandTotal: null };
  const grandTotal = roundToCents(total);
  return {
    subTotal,
    taxTotal: roundToCents(grandTotal - subTotal),
    grandTotal,
  };
}

/* T70: the icons are the mockups' (docs/design/mockups/visual-pass/
 * Buy.dc.html, Payment.dc.html): inline SVG, stroke 2, SQUARE caps, no
 * fill, in currentColor so each takes its cell's colour. Square caps are
 * part of the look; the round 2.4 strokes they replace are gone. */
function Icon(props: { d?: string; size?: number; children?: ReactNode }) {
  const size = props.size ?? 20;
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="square"
      aria-hidden="true"
    >
      {props.children}
      {props.d ? <path d={props.d} /> : null}
    </svg>
  );
}

function CloseIcon() {
  return <Icon d="M6 6l12 12M18 6 6 18" />;
}

/** Two arcs with arrowheads (the common "refresh" glyph), round caps so
 *  the arrowheads read cleanly at 22px; the square-capped house Icon
 *  drew this one badly (Pete: "the icon you're using is poor quality"). */
function RefreshIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width={22}
      height={22}
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" />
      <path d="M21 3v5h-5" />
      <path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" />
      <path d="M8 16H3v5" />
    </svg>
  );
}

/** T76: the section header's disclosure mark, pointing right when the
 *  section is closed and turned down by CSS when it is open. */
function ChevronIcon() {
  return (
    <span className="cat-chev" aria-hidden="true">
      <Icon size={20} d="M9 6l6 6-6 6" />
    </span>
  );
}

function MinusIcon() {
  return <Icon d="M5 12h14" />;
}

/** T99: the start-date calendar's month arrows, the same glyphs the
 *  roster calendar uses in page.tsx. */
function ChevronLeftIcon() {
  return <Icon d="m15 6-6 6 6 6" size={22} />;
}

function ChevronRightIcon() {
  return <Icon d="m9 6 6 6-6 6" size={22} />;
}

/** T82 (Pete): "in the number pad entry for amounts (discount, cash)
 *  change 'del' to a delete icon (backspace with X)". The house Icon at
 *  24: the tab pointing left at the entry it deletes from, with the X
 *  inside it. The key keeps its size and its stop colour; the word it
 *  replaces rides the aria-label. */
function BackspaceIcon() {
  return (
    <Icon
      d="M9.5 5H20a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H9.5L3 12l6.5-7zM12.5 9.5l5 5M17.5 9.5l-5 5"
      size={24}
    />
  );
}

function PlusIcon() {
  return <Icon d="M12 5v14M5 12h14" size={22} />;
}

/** T91: the New client cell's glyph, the same head-and-plus the roster's
 *  own New client control uses, so one idiom means "register somebody". */
function PersonPlusIcon() {
  return (
    <Icon d="M2 21c0-4 3.6-6 8-6c1.4 0 2.7.3 3.8.9M19 14v6M16 17h6" size={22}>
      <circle cx="10" cy="8" r="4" />
    </Icon>
  );
}

/** The sun cell in the header: light becomes dark and back (theme.ts). */
function SunIcon() {
  return (
    <Icon
      d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5 19 19M19 5l-1.5 1.5M6.5 17.5 5 19"
      size={22}
    >
      <circle cx="12" cy="12" r="4" />
    </Icon>
  );
}

/** The check on the bar's Charged state and the done block. */
function CheckIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="22"
      height="22"
      fill="none"
      stroke="currentColor"
      strokeWidth="3"
      strokeLinecap="square"
      aria-hidden="true"
    >
      <path d="m4 12.5 5 5L20 6.5" />
    </svg>
  );
}

/* T51 (Pete: "'Card', 'Cash' and 'Account' should have icons next to
 * them"): a card with its stripe, a banknote, a person for the account,
 * the first two as Payment.dc.html draws them. */
function CardIcon() {
  return (
    <Icon d="M2 10h20" size={24}>
      <rect x="2" y="5" width="20" height="14" />
    </Icon>
  );
}

function CashIcon() {
  return (
    <Icon size={24}>
      <rect x="2" y="6" width="20" height="12" />
      <circle cx="12" cy="12" r="2.5" />
    </Icon>
  );
}

/**
 * The gift glyph (T83's tender tile, T104/T107's gift card cells).
 *
 * T111, Pete with a screenshot of the shelf: "gift icon looks like a one
 * row table, not a gift." It was drawn in T83 for the payment tile, as a
 * card with a ribbon across it, and at the ~20px a cell's second line
 * gives it (T107) a rectangle with one horizontal line in it is exactly a
 * one row table. So it is a WRAPPED BOX now: the lid band, the body under
 * it, the ribbon down the middle and a two loop bow on top, which is the
 * shape a person recognises as a gift without reading anything.
 *
 * ONE glyph for both homes, deliberately. A gift card tender and a gift
 * card product are the same object to a teacher, and the tile's old card
 * shape was a rectangle with a stripe sitting two tiles from the Card
 * tile's rectangle with a stripe; the box tells them apart at a glance,
 * which is what the tile's icon is for.
 *
 * Geometry for the size it is really drawn at: the bow's loops are 6 of
 * the 24 units tall, not 5, so they survive the cell's ~20px, and the
 * body is a path rather than a rect so no stroke doubles along the lid.
 * currentColor as every icon here, so both palettes and the pressed
 * accent come for free.
 */
function GiftCardIcon() {
  return (
    <Icon
      d="M12 9v12M5 13v8h14v-8M7 9a3 3 0 0 1 0-6 5 8 0 0 1 5 6 5 8 0 0 1 5-6 3 3 0 0 1 0 6"
      size={24}
    >
      <rect x="3" y="9" width="18" height="4" />
    </Icon>
  );
}

/** T93: the number keypad at the Card tile's right edge (Pete: "the Card
 *  button should have a number keypad icon on its right"). Twelve squares
 *  in a 3x4 grid, drawn with the Icon stroke so it reads as a keypad at
 *  44px and inherits its colour from the button it sits in. */
/** T255: the shelf search's magnifying glass, the roster's own glyph. */
function SearchGlassIcon() {
  return (
    <Icon size={24}>
      <circle cx="11" cy="11" r="7" />
      <path d="m16.5 16.5 4.5 4.5" />
    </Icon>
  );
}

function KeypadIcon() {
  return (
    <Icon size={22}>
      {[3, 9, 15].map((x) =>
        [3, 8.5, 14, 19.5].map((y) => (
          <rect key={`${x}-${y}`} x={x} y={y} width="3" height="3" />
        )),
      )}
    </Icon>
  );
}

/** T282: Square's mark on the card reader tile (Pete: "add a square logo
 *  on the right to card reader"), so a teacher knows which device it is.
 *  The rounded ring with a square inside, drawn in `currentColor` so it
 *  follows the theme like every other glyph. Decorative: the tile's name
 *  says what it is. */
function SquareMark() {
  return (
    <svg width="30" height="30" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path
        fill="currentColor"
        fillRule="evenodd"
        d="M6.5 1.5h11a5 5 0 0 1 5 5v11a5 5 0 0 1-5 5h-11a5 5 0 0 1-5-5v-11a5 5 0 0 1 5-5Zm.5 4a1.5 1.5 0 0 0-1.5 1.5v10a1.5 1.5 0 0 0 1.5 1.5h10a1.5 1.5 0 0 0 1.5-1.5V7a1.5 1.5 0 0 0-1.5-1.5H7Z"
      />
      <rect x="9" y="9" width="6" height="6" rx="1" fill="currentColor" />
    </svg>
  );
}

function AccountIcon() {
  return (
    <Icon d="M4 21c0-4 3.6-6 8-6s8 2 8 6" size={24}>
      <circle cx="12" cy="8" r="4" />
    </Icon>
  );
}

/** The favorite star (Buy.dc.html). Outline at rest; `.shelf-star.on`
 *  fills it with the gold token. */
function StarIcon() {
  return (
    <Icon
      d="m12 4 2.5 5.2 5.5.8-4 3.9 1 5.6-5-2.9-5 2.9 1-5.6-4-3.9 5.5-.8Z"
      size={18}
    />
  );
}

/** The card on file, as /api/stored-card serves it. */
export interface StoredCardInfo {
  lastFour: string;
  expMonth: string | null;
  expYear: string | null;
  expired: boolean;
}

/** The attached client's payment profile as /api/stored-card serves it,
 *  with its fetch lifecycle. Held by SaleScreen, refetched after every
 *  charge that may have moved money (a sale spends credit, so the number
 *  beside the name goes stale the moment it completes). */
interface CardLookup {
  /** Who this lookup is FOR: a stale answer for the previous client must
   *  never gate the current one's methods. */
  clientId: string;
  loading: boolean;
  /** T240: when this read was STARTED (performance.now(), the same clock
   *  a refusal's report is stamped with). A balance a refused
   *  charge reported is fresher than a read begun before it and staler
   *  than one begun after, and this is what tells the two apart. */
  startedAt: number;
  card: StoredCardInfo | null;
  /** Account credit, as of this lookup. Null when Mindbody reports none
   *  or the read failed. */
  balance: number | null;
  error: string | null;
  /** T53: the email on file and the two email consent flags, from the
   *  same read (they ride the client row the card does). The flags are
   *  null until the read lands or when it failed: unknown is not false,
   *  and the gate treats the two differently. */
  email: string | null;
  sendAccountEmails: boolean | null;
  sendPromotionalEmails: boolean | null;
  /** T256: whether this client is the house walk-in client, which holds
   *  no account credit. Unknown (absent) until the read lands. */
  houseClient?: boolean;
}

/** T53: what the pay surface knows about emailing a receipt: the address
 *  it would go to, and the reason it cannot (null when it can). Computed
 *  by SaleScreen from the attach-time lookup and the gate's outcome. */
interface ReceiptState {
  email: string | null;
  why: string | null;
}

/** A source of tender. Comp is deliberately absent: it is a whole-sale
 *  gesture with its own hold, not a tender line, and /api/checkout
 *  refuses it inside a split for the same reason. T83 added
 *  "giftcard", the one source whose line cannot be added by a single
 *  tap: it needs a number and a balance read first (the gift-card
 *  modal), and only then becomes an ordinary line. */
type TenderSource =
  | "storedcard"
  /** T93: a card TYPED at the counter for this sale. Like "giftcard" its
   *  line cannot be added by a single tap (it needs the number, the
   *  expiry, the CVV and the rest first), and it has no tile of its own:
   *  it is the keypad square inside the Card tile, which is live even
   *  when the tile body is not (no card on file, or no client at all). */
  | "typedcard"
  | "credit"
  | "cash"
  | "giftcard"
  /** T227: the studio's Square Terminal. Its line is the WHOLE sale: the
   *  card is held on the reader, the sale is made in Mindbody, then the
   *  money is taken (useReaderPayment, /api/checkout method "reader"). */
  | "reader";

/** Keep in sync with src/lib/giftcard.ts. Mirrored rather than
 *  imported: that module reaches Mindbody, and nothing server-side
 *  belongs in the browser bundle. The server validates the number
 *  again and is the only judge that matters. */
const GIFT_CARD_MIN = 4;
const GIFT_CARD_MAX = 32;
/** Digits, letters and dashes: Mindbody types a barcode id as a plain
 *  string and documents no format. Everything else a scanner or a
 *  keyboard can emit (spaces included) is dropped as it arrives. */
const GIFT_CARD_STRIP = /[^0-9A-Za-z-]/g;

/**
 * T83: the gift card the tender is spending, once its number has been
 * entered and Mindbody has answered a balance. One at a time: two gift
 * cards would be two lines, and two lines is the maximum a checkout
 * takes, so the second would leave no room for the change.
 *
 * `number` is a bearer secret and lives ONLY here, in this component's
 * state, for as long as the tender does: it goes to /api/checkout with
 * the charge and nowhere else. `lastFour` is the part that reaches the
 * screen.
 */
interface GiftCardHeld {
  number: string;
  lastFour: string;
  balanceCents: number;
}

/**
 * T93: the card typed at the counter, held for as long as its tender line
 * is. The whole card is a secret and lives ONLY here, in this component's
 * state: it goes to /api/checkout with the charge and nowhere else, and
 * `lastFour` is the only part that ever reaches the screen. It is dropped
 * whenever the line goes -- the line removed, the cart changed, the
 * client changed, a discount change, the sale done -- by the same effect
 * that drops a gift card. T93 review: leaving pay mode is NOT one of
 * them, and deliberately: T39.6 keeps this panel mounted so the tender
 * survives Back to items, and T83's gift card number is held across it
 * for the same reason. The modal is dismissed either way, so nothing
 * half typed survives, and the screen shows the last four alone.
 */
interface TypedCardHeld {
  /** The card, or null for one the STUDENT typed on the customer iPad
   *  (T241): the server holds that one in memory and this browser never
   *  sees a digit of it beyond the last four. */
  card: TypedCard | null;
  lastFour: string;
  /** T241: the display request the server holds the student's card on.
   *  The charge sends this id, never a number. */
  displayRequestId?: string;
  /** "Keep on file", T93's, from whichever form the card was typed on. */
  keep: boolean;
}

/**
 * The gift-card modal's draft: the number being entered, then the
 * amount, over the same keypad. It is NOT a tender line yet -- Done on
 * the amount step is what adds one -- so a cancelled or refused check
 * leaves the payment exactly as it was.
 */
interface GiftDraft {
  step: "number" | "amount";
  number: string;
  /** Mindbody's answer, in cents; null until "Check balance" returns. */
  balanceCents: number | null;
  checking: boolean;
  /** Mindbody's own words for a card it would not answer for. */
  error: string | null;
  /** Digits typed on the amount step, in cents; empty means the
   *  default (the smaller of the balance and what is still due). */
  entry: string;
}

/**
 * T35: one line of the tender against the amount due. A whole sale is
 * one line; a split is two, which is the maximum /api/checkout accepts.
 * `cents` is what was ENTERED, in integer cents so lines can only sum
 * exactly: only cash may be entered above what it covers, and that
 * surplus is the teacher's change, never money charged.
 */
interface TenderLine {
  id: number;
  source: TenderSource;
  cents: number;
  /**
   * T255: this line is the WHOLE payment, taken by one tap for the whole
   * due, and nobody has typed a figure into it since. Such a line follows
   * the total (capped by its source's own rule) instead of being cleared
   * when a discount moves it: Pete had to deselect and reselect the
   * method after every discount before Finalize Sale would light. A
   * typed figure, a second line or an overdraft PIN each end it, because
   * then the amount is somebody's choice and not "all of it". T239's
   * automatic credit line is never `whole`: it has its own effect.
   */
  whole?: boolean;
}

/** T255: the most parts a payment may have. Keep in sync with
 *  MAX_SPLIT_LEGS in src/app/api/checkout/route.ts, which is where it is
 *  enforced; this copy only greys the tiles with the reason. */
const MAX_TENDER_LINES = 4;

/** What the last Charge tap came back as. Every shape here is an HONEST
 *  outcome: suppression is amber and never a receipt, a split failure is
 *  a stop block, an unanswered write says it may have gone through. */
type ChargeResult =
  | {
      kind: "paid";
      summary: string;
      detail: string | null;
      /** T39.7: the done block's figures, captured at the tap because
       *  the cart is cleared in the same commit. Display only: the
       *  total is the server's answer (or the rehearsed figure it
       *  confirmed), the count is the cart's, the change is what the
       *  drawer owes back on a cash over-tender. */
      total: number;
      count: number;
      changeCents: number;
      comped: boolean;
      /** T43: the reason the teacher gave for a discount, for the done
       *  screen's "Comped: <reason>" or "Discount $60.00 (60%): <reason>"
       *  line. Null on an undiscounted sale. */
      compReason: CompReason | null;
      /** T79: the discount as the server recorded it: the dollars off
       *  the pre-tax subtotal, that subtotal, and the percent label.
       *  Null on an undiscounted sale. */
      discount: { amount: number; subtotal: number; percent: string } | null;
      /** T49: the amber line when the sale ran as the studio account
       *  after the signed-in teacher's token was refused; else null. */
      actorNote: string | null;
      /** T53: "Receipt emailed to x" when Mindbody confirmed one,
       *  "Receipt requested for x" when it was asked for and the
       *  answer carries no confirmation (a cart checkout never does);
       *  null when no receipt was requested. */
      receiptLine: string | null;
      /** T95: the cards this sale created, each with the id to write on
       *  it. The done screen is one of the two places the id is meant to
       *  be read (the other is the emailed receipt); it is a bearer
       *  secret everywhere else. Empty on a sale with no gift card. */
      giftCards: { value: number; barcodeId: string }[];
      /** T219: what each sold pass that comes with a place came to, in
       *  the route's own words: signed up, waiting list, or NOT signed up
       *  and why. `ok: false` is amber, because the sale stands and the
       *  place does not. Empty on a sale that sold no such pass. */
      enrolments: { ok: boolean; sentence: string }[];
      /** T256: the account credit this sale bought, in the route's
       *  figures: what went on the account (`amount`), what the tender
       *  was charged for the credit purchase (`purchased`, the whole
       *  ticket on a mixed one), the balance READ FROM MINDBODY after,
       *  and both sale ids. Absent on a sale with no credit. */
      credit?: {
        amount: number;
        purchased: number;
        balanceAfter: number | null;
        saleId: string | null;
        cartSaleId: string | null;
        cartTotal: number | null;
        /** T259: given at no charge: who gave it, and whether the
         *  record of it landed on the client (and why not). */
        noCharge?: {
          teacher: string;
          noted: boolean;
          noteProblem: string | null;
        } | null;
      } | null;
    }
  /* T90: `summary` is the route's own sentence for a ticket where some
     carts went out and some were suppressed (the write guard judges each
     cart by its own client id). Null on the ordinary whole-ticket
     suppression. */
  | { kind: "suppressed"; mode: string; summary?: string | null }
  /* T95: some of the ticket went out and some did not, and the route's
     sentence says exactly which. Its own kind because the one thing that
     must not happen next is a second tap on Finalize Sale.

     T102 review: `giftCards` is the cards that DID sell before the
     ticket broke. They are real cards, charged for, and their ids have
     to be written on card stock exactly as a whole sale's do: the
     route's sentence names them by value and deliberately not by id, so
     without this the one place the id was ever readable would be the
     screen a partial sale never reaches. */
  | {
      kind: "partial";
      message: string;
      giftCards: { value: number; barcodeId: string }[];
      /* T249: set when this result was brought back from the tab's
         record rather than answered just now: when it was, and what of
         it is not kept (a gift card id never is). */
      restored?: string | null;
    }
  /* T103: the sale took the money and holds none of what was ordered.
     Its own kind, and the loudest one here: every other outcome either
     says nothing was charged or says a sale stands, and this says
     neither. There is no retry affordance, because a retry is a second
     charge; the one move left is to escalate. `basket` is the route's
     per-line audit (T75's idiom), which is what makes the refusal
     fixable by whoever reads it afterwards. */
  | {
      kind: "sold-nothing";
      message: string;
      saleId: string | null;
      basket: BasketRow[];
      /* T103 review: what the rest of the ticket did, when there was a
         rest: the gift cards never attempted, the carts that stood. It
         is the route's sentence and it is shown, because a teacher who
         is told to escalate has to know what else is outstanding. */
      summary: string | null;
      /* T249: as on `partial`. */
      restored?: string | null;
    }
  | { kind: "ambiguous"; message: string }
  | { kind: "error"; message: string };

/** T103: one line of the sold-nothing audit, as /api/checkout answers
 *  it: what was ordered against what the sale holds. */
interface BasketRow {
  type: string;
  metadataId: string;
  name: string | null;
  orderedQuantity: number;
  soldQuantity: number | null;
}

/** The audit off a checkout answer, defensively: a screen that has just
 *  been told the money moved must render whatever it got. */
function basketRows(raw: unknown): BasketRow[] {
  if (!Array.isArray(raw)) return [];
  return (raw as Record<string, unknown>[])
    .filter((r) => r && typeof r === "object")
    .map((r) => ({
      type: typeof r["type"] === "string" ? (r["type"] as string) : "line",
      metadataId: String(r["metadataId"] ?? ""),
      name: typeof r["name"] === "string" ? (r["name"] as string) : null,
      orderedQuantity:
        typeof r["orderedQuantity"] === "number"
          ? (r["orderedQuantity"] as number)
          : 0,
      soldQuantity:
        typeof r["soldQuantity"] === "number"
          ? (r["soldQuantity"] as number)
          : null,
    }));
}

/**
 * T95: the cards a checkout answer says it sold, each with the id to
 * write on it. T102 review: read in ONE place, because a whole sale and
 * a partial one both have to show them, and a partial that quietly
 * dropped them lost those ids for good.
 */
function soldGiftCards(raw: unknown): { value: number; barcodeId: string }[] {
  if (!Array.isArray(raw)) return [];
  return (raw as { value?: unknown; barcodeId?: unknown }[])
    .filter(
      (c) => typeof c?.barcodeId === "string" && typeof c?.value === "number",
    )
    .map((c) => ({
      value: c.value as number,
      barcodeId: c.barcodeId as string,
    }));
}


/** T43: a discount needs a reason; T45: the reason is a KIND from
 *  comp.ts's closed list and an optional note. The dialog's draft is
 *  that shape with nothing chosen yet; compValid (shared with
 *  /api/checkout) says when it is complete, so what the dialog accepts
 *  is what the route accepts. T79 dropped the Teacher kind and its
 *  picker. */
interface CompDraft {
  kind: CompKind | null;
  detail: string;
}
const EMPTY_COMP_DRAFT: CompDraft = { kind: null, detail: "" };

/** T79: the amount step's draft. `mode` is the segment (Entire sale is
 *  percent 100 with the keys off); `entry` the digits typed since the
 *  dialog opened, accumulating into CENTS for an amount (2-0-0-0 reads
 *  $20.00, the T36 pad's idiom) and into whole percent for a percent.
 *  T106, Pete: "percentage should be the first/default option, not
 *  dollar amount", so a freshly opened dialog is in PERCENT and a typed
 *  5 means 5%. The mode KEY stays `"whole"`: it is not user-facing, and
 *  renaming it would touch the refusal-reopen path for nothing. */
type DiscountDraftMode = "amount" | "percent" | "whole";
interface DiscountDraft {
  mode: DiscountDraftMode;
  entry: string;
}
const EMPTY_DISCOUNT_DRAFT: DiscountDraft = { mode: "percent", entry: "" };

/** A teacher as /api/teacher/verify names them: id and name. */
interface StaffChoice {
  id: number;
  name: string;
}

/** T48/T79: an armed discount carries the discount, its reason AND who
 *  is discounting: the teacher /api/teacher/verify named for the PIN
 *  typed in the dialog, and the one-shot token it signed, which the
 *  charge hands to /api/checkout. The state shape is the rule: there is
 *  no way to hold an armed discount with nobody behind it. It lives in
 *  SaleScreen (it is cart state: the pricing loop sends it) and the
 *  panel reads and sets it through props. */
interface ArmedDiscount {
  discount: Discount;
  reason: CompReason;
  teacher: StaffChoice;
  token: string;
  /** T311: armed with no PIN, because the client is marked as a teacher
   *  or on trade and this is their own preset. `token` is empty and no
   *  teacherToken is sent; /api/checkout decides the same thing again
   *  from its own table. Tied to the client it was armed for. */
  noPin?: { clientId: string };
}

/** The discount dialog's steps (T48): the amount and reason (T43/T45/
 *  T79), then the PIN, then "Discounting as <name>" with the button that
 *  arms; `enroll` is the side form reached from the PIN step to set or
 *  change a PIN through a Mindbody sign-in. */
type CompStep = "reason" | "pin" | "ready" | "enroll";

const EMPTY_ENROLL = { username: "", password: "", pin: "", confirm: "" };

/** The reason a complete draft describes. The caller has checked
 *  compValid; a null kind here is a programming error, not a state. */
function draftToReason(d: CompDraft): CompReason | null {
  if (d.kind === null) return null;
  return { kind: d.kind, detail: d.detail.trim() };
}

/** T79: the discount a draft describes against a cart's pre-tax subtotal
 *  (in cents), or null while nothing valid is entered. The clamps are
 *  parseDiscount's, so the server accepts exactly what this returns. */
function draftToDiscount(d: DiscountDraft, subtotal: number): Discount | null {
  if (subtotal <= 0) return null;
  if (d.mode === "whole") return { mode: "percent", value: 100 };
  const n = d.entry === "" ? 0 : Number(d.entry);
  if (!Number.isFinite(n) || n <= 0) return null;
  if (d.mode === "percent") {
    return n >= DISCOUNT_PERCENT_MIN && n <= DISCOUNT_PERCENT_MAX
      ? { mode: "percent", value: n }
      : null;
  }
  return n <= subtotal ? { mode: "amount", value: n / 100 } : null;
}

/**
 * T90: one Mindbody sale this charge made. A ticket with no line for
 * another client makes exactly one; a ticket with lines for two other
 * people makes three, the paying client's first. Reported up through
 * `onSold` so a caller can act on what each client just bought (T88).
 */
export interface SoldSale {
  /** The client the sale was filed under: the recipient, or the payer. */
  clientId: string | null;
  /** The recipient, or null when the line was the payer's own. */
  forClientId: string | null;
  saleId: string | null;
  /** Every line's metadataId, as the cart sent them. */
  productIds: string[];
  total: number;
}

/** T79: the discount's lines, as the spread reads a cart entry. */
function discountLines(cart: readonly CartEntry[]): DiscountLine[] {
  return cart.map((l) => ({ price: l.item.price, quantity: l.quantity }));
}

/**
 * T102: the lines a discount spreads over on a ticket that holds gift
 * cards, in the order /api/checkout builds the same list: the cart lines
 * first, each with its quantity, then ONE entry per CARD, because each
 * card is its own /sale/purchasegiftcard call with its own payment. Both
 * sides spread the same list, so the figures on screen are the figures
 * the server arrives at, to the cent. (They are still only the browser's
 * copy: the server spreads again from what it was sent, and Mindbody's
 * own DiscountTotal is what the cart half is asserted against.)
 */
function ticketDiscountLines(cart: readonly CartEntry[]): DiscountLine[] {
  return [
    ...cart
      .filter((l) => !isOffCartLine(l))
      .map((l) => ({ price: l.item.price, quantity: l.quantity })),
    ...cart
      .filter(isGiftCardLine)
      .flatMap((l) =>
        Array.from({ length: l.quantity }, () => ({
          price: l.item.price,
          quantity: 1,
        })),
      ),
  ];
}

/** T102: an armed discount, divided the way the ticket is charged. */
interface TicketDiscountParts {
  /** The whole ticket's discount, in cents. */
  offCents: number;
  /** The gift cards' share of it, in cents. */
  giftCents: number;
  /** What each CARD is charged, in dollars, in ticket order. */
  cardCharges: number[];
  /** The cart lines' share, as the discount the pricing call and the
   *  cart's own checkout carry: re-spread inside the cart it sums back
   *  to exactly these cents (T90's splitDiscount argument). */
  cartShare: Discount | null;
}

function ticketDiscountParts(
  cart: readonly CartEntry[],
  discount: Discount | null,
): TicketDiscountParts {
  const cards = cart
    .filter(isGiftCardLine)
    .flatMap((l) => Array.from({ length: l.quantity }, () => l.item.price));
  if (discount === null) {
    return {
      offCents: 0,
      giftCents: 0,
      cardCharges: cards.map((price) => roundToCents(price)),
      cartShare: null,
    };
  }
  const cartLines = cart.filter((l) => !isOffCartLine(l)).length;
  const spread = spreadDiscount(ticketDiscountLines(cart), discount);
  const cartCents = spread.slice(0, cartLines).reduce((n, c) => n + c, 0);
  const cardCents = spread.slice(cartLines);
  return {
    offCents: spread.reduce((n, c) => n + c, 0),
    giftCents: cardCents.reduce((n, c) => n + c, 0),
    cardCharges: cards.map((price, i) =>
      roundToCents(price - (cardCents[i] ?? 0) / 100),
    ),
    cartShare:
      cartCents > 0 ? { mode: "amount", value: cartCents / 100 } : null,
  };
}

/**
 * THE T24 SEAM, now live, and since the second live test the whole LEFT
 * column: the tender block above the receipt, the receipt itself (passed
 * in, so the cart and pricing loop stay outside the seam), the comp hold,
 * the charge button and the outcome panel. The invariants inherited from
 * T23 are kept verbatim: never charge an empty, in-flight, suppressed, or
 * disagreeing cart; the button restates the server's number or none. On
 * top of them: nothing fires without an explicit tap, one charge can be
 * in flight at a time (ref-guarded, button disabled), and a failed or
 * ambiguous outcome renders with enough truth that re-tapping cannot
 * quietly double-charge.
 *
 * T35 replaced the method row, the cash-tender modal and split mode with
 * ONE model: tender lines against an amount due; T36 put the amount
 * editor back in a modal, in the old cash modal's idiom, generalized to
 * every source. What that left alone is the money: the request shapes, the
 * single flight, the availability rules, the honest outcomes and the
 * server's authority over every number are all exactly as they were.
 */
/** T241 third review: where an unknown charge outcome is kept across a
 *  reload of this tab. No card data, ever. T249: and, in the same
 *  record, a charge still in flight, a sold-nothing or partial outcome
 *  not yet acknowledged, and the lock a part-sold ticket carries, so a
 *  closed and reopened Cart screen, a reload or an evicted tab comes
 *  back holding all of them. */
const UNCERTAIN_KEY = CART_HELD_KEY;

/** T249: this page load, so a record can tell a Cart screen reopened in
 *  the same page from one restored after a reload. */
const PAGE_LOAD_ID = Math.random().toString(36).slice(2);

/**
 * T249: the record, as written. Every field is something the screen
 * already shows; none is a card number, a CVV, a gift card's number or a
 * gift card id (a partial's ids are never kept: `giftIdsPending` only
 * says some were still unwritten). `stage` is "charging" from the TAP
 * until a definite answer, then the outcome that needs acknowledging,
 * or null once it has been and only the lock is left.
 */
interface HeldRecord {
  v: 2;
  at: number;
  page: string;
  requestId: string | null;
  stage: "charging" | "ambiguous" | "sold-nothing" | "partial" | null;
  message: string | null;
  saleId: string | null;
  summary: string | null;
  basket: BasketRow[];
  giftIdsPending: boolean;
  restored: string | null;
  lock: string | null;
  /** The ticket the lock was about, as line keys and quantities: the
   *  lock comes back only onto the same ticket. */
  ticket: string | null;
  /** T252: the clients this ticket was for (the payer and any T90
   *  recipient), so the roster's "Pay and check in" holds THOSE students
   *  while an outcome here waits (src/app/heldcharge.ts). Ids only. */
  clientIds: string[];
  /** T253: the server holds this outcome made (the checkout answer's
   *  `chargeHolds`), so its Understood acknowledges them for every iPad,
   *  and a restore whose holds were acknowledged elsewhere lets go. */
  serverHoldIds?: string[];
}

/** T252: the clients a ticket is for, for the record above. */
function ticketClients(
  client: SaleClient | null,
  cart: readonly CartEntry[],
): string[] {
  const ids = new Set<string>();
  if (client !== null) ids.add(client.id);
  for (const line of cart) {
    if (line.forClient) ids.add(line.forClient.id);
  }
  return [...ids];
}

/** T249: a sentence off the server is kept as shown, less any run of
 *  digits long enough to be a card number (none should ever be there;
 *  this is the belt to that). */
function storableSentence(text: string | null): string | null {
  return text === null ? null : text.replace(/\d[\d -]{11,}\d/g, "[number]");
}

/** T249: the ticket a part-sold lock is about. */
function ticketPrint(cart: readonly CartEntry[]): string {
  return cart
    .map((line) => `${line.key}x${line.quantity}`)
    .sort()
    .join("|");
}

function writeHeldRecord(record: HeldRecord | null) {
  try {
    if (record === null) window.sessionStorage.removeItem(UNCERTAIN_KEY);
    else window.sessionStorage.setItem(UNCERTAIN_KEY, JSON.stringify(record));
  } catch {
    /* No storage: the hold lasts as long as this page, as before. */
  }
}

function PaymentPanel(props: {
  cart: readonly CartEntry[];
  priced: PricedResult | null;
  pricing: boolean;
  client: SaleClient | null;
  cardLookup: CardLookup | null;
  /**
   * T39.6: whether the payment surface is on screen. SaleScreen keeps this
   * panel MOUNTED in both modes and hides it in shelf mode, so the tender
   * lines and the keypad survive Back to items without lifting T35's
   * state out of here. Going hidden dismisses an open keypad (reported
   * up, so Escape is not left blocked) and clears an armed comp: comp is
   * never armed while invisible (T33's rule, layout plan 5).
   */
  visible: boolean;
  /**
   * T70: the ticket's tender slot, under its Total (Payment.dc.html).
   * The panel renders one "<Method> received $X" line per tender and the
   * change or the shortfall through it, so the ticket reads the lines
   * this render computed. T85 leaves this portal alone: the slot is in
   * the ticket, which is another column.
   */
  ticketSlot: HTMLElement | null;
  /** T39.6: what SaleScreen wants said above the figures in pay mode --
   *  the suppressed notice, the disagree stop with T38's audit table --
   *  so the figures never stand next to a total they contradict. The
   *  ticket keeps its own copy. */
  notice: ReactNode;
  /** Clear the cart: the sale is recorded on Mindbody's side. T90: with
   *  every sale it made, one per recipient (T88 will read it). */
  onSold: (sales: readonly SoldSale[]) => void;
  /** The paid receipt's Done: close the overlay back to the roster. */
  onDone: () => void;
  /** T49: a charge answered that the signed-in teacher's Mindbody token
   *  is no longer valid and the staff session has ended; the header
   *  control goes back to "Sign in". */
  onStaffSessionEnded: () => void;
  /** T259: the armed no-charge credit's PIN token is no good any more, so
   *  SaleScreen takes the line off and says this sentence. */
  onNoChargeDropped: (sentence: string) => void;
  /**
   * T101: why the ticket's rows must not be edited, or null when they
   * may be. Pay mode's rows became editable with this ticket, and two
   * states of this panel are not the mode: a ticket that was PARTLY sold
   * (T95's partial latch, where gift cards are already real cards in
   * Mindbody) and a settled sale. Both are facts only the panel knows, so
   * it says so and SaleScreen locks the rows.
   */
  onTicketLock: (why: string | null) => void;
  /**
   * A charge finished in a state that may have moved money, so everything
   * this screen shows about the client (credit above all, and the roster
   * underneath) is now a stale snapshot. Fired for a completed sale, for
   * a ticket that took money (partial, or sold nothing), and for an
   * ambiguous outcome -- never for a definite refusal or a suppressed
   * write, where nothing changed. Re-reading is the honest move in each:
   * it is a read, and it cannot make a wrong number righter than the
   * truth.
   */
  onClientDataStale: () => void;
  /** Mirrors the in-flight charge up to SaleScreen so ambient Escape
   *  cannot close the overlay while money is moving. */
  onBusyChange: (busy: boolean) => void;
  /** Mirrors an open payment surface up to SaleScreen so the Escape that
   *  closes it cannot also close the overlay. Since T36 that surface is
   *  the amount modal: one keypad over a scrim, for whichever tender
   *  line was tapped. */
  onModalChange: (open: boolean) => void;
  /**
   * T102: whether the done screen is HOLDING the teacher on it, because
   * a gift card id is on it and nobody has said it is written down yet.
   * SaleScreen blocks Escape and its own close on it, and the nav bar
   * greys the items that would leave. The one way out is the screen's
   * own "Written on the card".
   */
  onHoldChange: (held: boolean) => void;
  /** T249: why the Cart screen may not be closed (an outcome that may
   *  have moved money and is not acknowledged, or a part-sold ticket),
   *  and whether that reason is on this panel; null when it may. */
  onLeaveHold: (hold: { why: string; result: boolean } | null) => void;
  /** Bumped by SaleScreen when "Empty cart" is confirmed on a client
   *  change (third live test): the cart is gone, so every tender line and
   *  any armed comp goes with it. */
  cartResetNonce: number;
  /** T79: the armed discount, SaleScreen's state (the pricing loop sends
   *  it with the cart), read here and set through `onDiscountChange`:
   *  the dialog arms it, a tap on the armed control, a client change,
   *  a completed sale, leaving pay mode and an emptied cart clear it. */
  discount: ArmedDiscount | null;
  /** T311: the attached client's staff discount mark, when known:
   *  "teacher" or "trade" take their own 30% preset with no PIN. */
  staffMark: { clientId: string; kind: "teacher" | "trade" } | null;
  /** T311: bumped by the Cart screen's Discount control, which opens
   *  this panel's dialog without leaving the cart. */
  discountAsk: number;
  /** T311: why the dialog cannot open on this ticket, or null, for the
   *  Cart screen's own Discount control. */
  onDiscountBlock: (why: string | null) => void;
  /**
   * T112: the armed override, when the ticket holds an overridden pass or
   * the substitute that stood in for one. The panel does exactly one
   * thing with it: hands its envelope to /api/checkout, which verifies
   * the token, spends it once and files the record. It is SaleScreen's
   * state because it is cart state (the pricing loop sends it too), and
   * the panel never sets it: an override is armed in its own dialog, off
   * the refused-line notice, and nothing on the payment surface can arm
   * one.
   */
  override: ArmedOverride | null;
  /**
   * T220: the promotion code Mindbody's last pricing APPLIED, or null.
   * The panel sends it on the charge and in the approval cart, and does
   * nothing else with it: the code is SaleScreen's cart state, entered
   * beside the ticket, and only a code the pricing said worked is ever
   * charged with (a pending or refused one is never sent).
   */
  promotionCode: string | null;
  /** T220: the charge's rehearsal refused the code (used up since it
   *  priced, say). Mindbody's sentence goes up so the code leaves the
   *  ticket and the ticket reprices without it. */
  onPromotionRefused: (sentence: string) => void;
  onDiscountChange: (next: ArmedDiscount | null) => void;
  /** T53: whether a receipt can be emailed, and where. The toggle
   *  below the tender reads it; the Charge tap sends the toggle. */
  receipt: ReceiptState;
  /** T88: how the check-in that was waiting on this sale went, in
   *  page.tsx's words. Shown on the done screen: the sale stands either
   *  way, and a failed check-in must be read where the teacher is. */
  pendingResult: { ok: boolean; text: string } | null;
  /**
   * T201: put the post-sale summary on the customer display. Called for
   * the two outcomes the teacher's own screen reads as done -- a
   * completed sale, and a suppressed one under dry run or the write
   * guard -- and for NO other: a refused, partial, ambiguous or
   * sold-nothing charge must never thank a student for a sale that did
   * not happen. The panel builds it at the TAP, because the cart is
   * cleared in the same commit the sale lands in.
   */
  onDisplaySummary: (payload: TicketPayload) => void;
  /** T240: the tender in the customer screen's words, reported up as it
   *  changes, so the live mirror (SaleScreen's) can name it. Null with
   *  no tender on the ticket. */
  onTenderChange: (tenders: TicketTender[] | null) => void;
  /** T289: the card reader declined the card (or null again), reported
   *  up for the live mirror, as the tender is. */
  onReaderNote: (note: "waiting" | "declined" | null) => void;
  /** T297: whether the tender is ONE card (on file, typed, the reader),
   *  so SaleScreen puts the card fee on the ticket; "frozen" while a
   *  charge or an approval holds the ticket still, so nothing moves. */
  onFeeTender: (state: "card" | "none" | "frozen") => void;
  /** T297: why Finalize must wait for the card fee (it is being put on,
   *  taken off or priced), or null when the fee is settled. */
  cardFeeWait: string | null;
  /** T241: the ways to pay the student may switch to on the display,
   *  reported up for the live mirror. Null for none. */
  onChoicesChange: (choices: TenderOffer[] | null) => void;
  /** T241: where SaleScreen's live mirror hands a `tender-pick` event
   *  off the teacher's stream. This panel sets it. */
  pickInbox: { current: ((value: unknown) => void) | null };
  /** T241: the live mirror's own request id, so a pick is acted on only
   *  for a ticket this screen is showing. */
  mirrorRequestId: () => string | null;
  /**
   * T203: whether the studio has turned `customer_confirms_sale` on, as
   * /api/config reports it. It decides what this panel DRAWS and nothing
   * else: /api/checkout reads the setting itself on every charge and
   * refuses a charge that carries neither a display approval nor a PIN,
   * so a browser with a stale copy is refused rather than obeyed.
   */
  customerConfirmsSale: boolean;
}) {
  const {
    cart,
    priced,
    pricing,
    client,
    cardLookup,
    visible,
    ticketSlot,
    notice,
    onTicketLock,
    onSold,
    onDone,
    onStaffSessionEnded,
    onClientDataStale,
    onBusyChange,
    onModalChange,
    onHoldChange,
    cartResetNonce,
    discount: comp,
    onDiscountChange: setComp,
    staffMark,
    discountAsk,
    onDiscountBlock,
    override: armedOverride,
    promotionCode,
    onPromotionRefused,
    receipt,
    pendingResult,
    customerConfirmsSale,
  } = props;

  /**
   * T35: ONE tender model. There is no split MODE and no single-method
   * arming any more -- there is a LIST of tender lines against an amount
   * due, and a split is simply the case where the list has two. Tapping a
   * source adds a line pre-filled with the whole remaining due, clamped by
   * that source's rule, so the ordinary whole-sale case is one tap and no
   * typing.
   *
   * Amounts live in integer CENTS throughout, so lines can only ever sum
   * exactly; the dollars figures below are derived for display and for
   * the request, never accumulated.
   */
  const [lines, setLines] = useState<readonly TenderLine[]>([]);
  const nextLineId = useRef(1);
  /**
   * T239 (Pete, asked whether the Cart screen should start on account
   * credit when the balance covers the sale, as the roster's pay dialog
   * does: "yes"). The id of the ONE account-credit line this screen put
   * on the ticket by itself, or null. It is an ordinary tender line in
   * every way the charge can see (T82: credit is a tender, not a rule);
   * the id only says the teacher did not choose it, so it may follow the
   * total, come off by itself, and give way to the first other source
   * tapped. `tenderTouched` is the teacher having made ANY tender gesture
   * on this ticket (a tile, a line's amount or X, a modal, Finalize),
   * after which nothing is chosen for them again until the tender starts
   * over (`resetTender`: a new client, an emptied ticket, a sale done).
   */
  const [autoLineId, setAutoLineId] = useState<number | null>(null);
  const [tenderTouched, setTenderTouched] = useState(false);
  /** T241: a student's pick moved the tender under a live approval, which
   *  is asked again in place rather than ended (the effect below the
   *  tender words reads the ref; the nonce runs the ask). */
  const pickReask = useRef(false);
  const [reaskNonce, setReaskNonce] = useState(0);
  /** T241 second review (N1): a charge on the student's card ended with
   *  an outcome that may have moved money. No way to pay is offered on
   *  the display until the teacher has dealt with that result. */
  const [pickHold, setPickHold] = useState(false);
  const touchTender = () => {
    setTenderTouched(true);
    setAutoLineId(null);
  };
  /**
   * T203: the customer's approval, when the studio has asked for one.
   *
   * T209 lifted the whole of it into `useSaleApproval`, because
   * /api/checkout enforces the setting on EVERY charge and this screen
   * was the only one that asked: the roster's "Pay and check in" reached
   * the route with no approval and no scene ever appeared on the
   * student's iPad. Nothing about what a teacher sees here moved; the
   * hook holds the same state machine, the same poll and the same three
   * ways out, and `ApprovalWait` draws the same panel, so the two
   * screens cannot drift.
   *
   * Nothing here decides whether the sale may be charged: the server
   * does, on every charge, from the setting and the stored approval.
   *
   * The two closures below are rebuilt every render and read by the hook
   * through refs, so they see THIS render's cart and charge while the
   * wait stays keyed to the request id. They name `approvalCart` and
   * `doCharge`, which are declared further down: the bodies only run on
   * a tap, long after both exist.
   */
  /** T241: the doors a pick and a cancelled scene come in by, filled in
   *  further down once the handlers that answer them exist. */
  const pickReceive = useRef<(value: unknown) => void>(() => undefined);
  const sceneGone = useRef<(requestId: string) => void>(() => undefined);
  /* T227: the Square card reader, behind its switch. */
  const reader = useReaderPayment();
  /** T227: the reader's card, in words, for the done block. */
  const readerCardAtTap = useRef<string | null>(null);
  const approvalFlow = useSaleApproval({
    on: customerConfirmsSale,
    build: () => ({
      payload: displayTicketPayload({
        mode: "approve",
        cart,
        priced,
        pricing: false,
        clientName: client?.name ?? null,
        giftCardsCharged,
        giftDiscountOff: roundToCents(armedParts.giftCents / 100),
        /* T240: the server rewrites these from the cart's own tender,
           so what the student reads is what it hashes. */
        tenders: displayTenders,
        /* T241: the student may switch on the approval too. */
        choices: displayChoices,
      }),
      cart: approvalCart(),
    }),
    charge: (approved) => void doCharge(approved),
    /* T209 review: a present refused 401 `reason: "staff"` is this
       screen's own onStaffSessionEnded, exactly as the charge path
       reads it off a checkout answer. */
    onStaffSessionEnded,
    /* T241: a pick that rode the approval poll's answer. */
    onPick: (value) => pickReceive.current(value),
    /* T241: an approval taken down lets go of a card the student typed
       on it (the server drops it with the scene), so the line goes too. */
    onSceneCancelled: (requestId) => sceneGone.current(requestId),
  });
  const approval = approvalFlow.approval;
  const approvalNote = approvalFlow.note;
  const waitingForScreen = approvalFlow.waitingForScreen;
  const approvalReset = approvalFlow.reset;
  const approvalAbandon = approvalFlow.abandon;
  /**
   * T240: the approval names the tender, so from the Finalize tap until
   * it is answered (the present's round trip included, `pending`) the
   * tender controls are locked: the tiles, the keypad square, each
   * line's amount and its X. Cancel on the approval panel is the way
   * back to them. What the student approves is what is charged.
   */
  /* (T241 third review: `tenderHeld` is defined below, once the result
   * it also reads exists.) */
  /** Comp stays OUT of the list: it is a whole-sale gesture with its own
   *  hold, not a tender. Arming it clears the lines; adding a line
   *  disarms it. The two can never both be set.
   *
   *  T43 (Pete: "is there a way to force the teacher to write a reason
   *  for comping?"): an armed comp IS its reason. The state is the
   *  reason or null, not a boolean beside a string, so no render can
   *  find comp armed with nothing written; `chargeable` still checks the
   *  text in the same render, belt and braces. */
  /* T79: `comp` is the armed discount (SaleScreen's state, see the
   * props). `comped` is the 100% case, the one that reads "Comped",
   * takes no tender and sends method comp; `discounted` is any armed
   * discount, whose remainder is paid the ordinary way. The spread is
   * recomputed from the CART on every render, so a line added under an
   * armed discount re-spreads it (the amounts on screen are only ever
   * the browser's copy; the server spreads again from the lines). */
  /**
   * T95: the ticket's gift cards, which are not cart lines. Everything
   * here that talks about the CART (the discount spread, the pre-tax
   * subtotal, the priced total) reads `saleLines`; the cards are added on
   * top, because each one is its own /sale/purchasegiftcard call with its
   * own price and no tax.
   */
  const giftCardLines = cart.filter(isGiftCardLine);
  const saleLines = cart.filter((line) => !isOffCartLine(line));
  const hasGiftCard = giftCardLines.length > 0;
  /* T256: account credit on the ticket. It may sit beside ordinary cart
   * lines (the route buys credit for the whole total, then pays the lines
   * from the account) but never beside a gift card, so the total is the
   * credit typed plus the cart's priced total. */
  const creditLines = cart.filter(isCreditLine);
  const hasCredit = creditLines.length > 0;
  const creditTotal = roundToCents(
    creditLines.reduce((n, l) => n + l.item.price * l.quantity, 0),
  );
  /* T259: a credit armed to be GIVEN at no charge: the ticket is that
   * one line, for the amount and the client the teacher's PIN was typed
   * for. It takes no tender, its total is $0.00, and it skips T203's
   * approval (nothing is charged to the customer). */
  const freeCredit = armedNoCharge(cart, client?.id ?? null);
  /** What the credit lines add to the total: nothing for a free one. */
  const creditDue = creditCharged(cart);
  const giftCardsTotal = roundToCents(
    giftCardLines.reduce((n, l) => n + l.item.price * l.quantity, 0),
  );

  /* T102: the discount is the whole TICKET's, cards included (Pete: "a
   * gift card should be able to be discounted. The app prohibits it
   * rn."), so every figure below spreads over the cart lines and the
   * cards together. With no gift card on the ticket this is the cart's
   * own list and nothing about T79 changes. */
  const ticketSubtotalCents = subtotalCents(ticketDiscountLines(cart));
  const armedParts = ticketDiscountParts(cart, comp?.discount ?? null);
  const armedCents = armedParts.offCents;
  /** What the cards are charged once their share of the discount is
   *  off: what the ticket adds to the cart's total. */
  const giftCardsCharged = roundToCents(
    giftCardsTotal - armedParts.giftCents / 100,
  );
  const comped =
    comp !== null &&
    isFullDiscount(ticketDiscountLines(cart), comp.discount);
  const discounted = comp !== null;
  /** The reason dialog the Discount tap opens (T43): open, the amount
   *  draft (T79) and the reason draft the chips and the note field
   *  build. Nothing arms until the button on the ready step is tapped
   *  with both drafts complete and, since T48, a PIN verified. */
  const [reasonOpen, setReasonOpen] = useState(false);
  const reasonOpenRef = useRef(false);
  reasonOpenRef.current = reasonOpen;
  /** T313: whether approvals ask for a PIN at all. */
  const withPin = usePinsRequired();
  const [reasonDraft, setReasonDraft] = useState<CompDraft>(EMPTY_COMP_DRAFT);
  const [discountDraft, setDiscountDraft] = useState<DiscountDraft>(
    EMPTY_DISCOUNT_DRAFT,
  );
  const discountDraftRef = useRef(discountDraft);
  discountDraftRef.current = discountDraft;
  const [reasonStep, setReasonStep] = useState<CompStep>("reason");
  /** T311: the teacher signed in, read when the dialog opens; the name
   *  on a discount armed with no PIN. */
  const signedInRef = useRef<StaffChoice | null>(null);
  /** T48: the PIN step. The digits typed (never sent anywhere but
   *  /api/teacher/verify, never kept once answered), the line under the
   *  dots, the lockout, and once a PIN matched, who it named and the
   *  token to charge with. */
  const [pinEntry, setPinEntry] = useState("");
  const pinEntryRef = useRef("");
  /** The signed-in teacher's PIN length, read from /api/teacher when the
   *  PIN step opens (Pete: "I should not have to click Done, it should
   *  automatically enable Done on the last digit"): at that many digits
   *  the entry submits itself. Null (a PIN set before the length was
   *  recorded, no database, or the read failed) keeps the Done key. */
  const [pinLength, setPinLength] = useState<number | null>(null);
  const [pinMsg, setPinMsg] = useState<string | null>(null);
  const [pinShake, setPinShake] = useState(0);
  const [pinBusy, setPinBusy] = useState(false);
  const pinBusyRef = useRef(false);
  const [pinLockedUntil, setPinLockedUntil] = useState<number | null>(null);
  const [pinNow, setPinNow] = useState(() => Date.now());
  const [verified, setVerified] = useState<{
    teacher: StaffChoice;
    token: string;
  } | null>(null);
  /**
   * T94: an AUTHORIZED account overdraft (Pete: "Accounts should be able
   * to be charged even if there is insufficient balance ... This will
   * require the teacher's PIN to authorize"). It belongs to one credit
   * line and to one amount: the line's id, the cents the PIN authorized,
   * the balance it was authorized against, who authorized it, and the
   * one-shot token /api/checkout checks. Anything that moves that line
   * or that amount drops the whole thing (the effect below), so a
   * negative balance is never charged on a figure nobody authorized.
   */
  const [overdraft, setOverdraft] = useState<{
    lineId: number;
    cents: number;
    balanceCents: number;
    token: string;
    teacherName: string;
  } | null>(null);
  /** The amount modal's own PIN step: "off" is the keypad, "pin" is the
   *  PIN pad in its place. Its digits never leave this component except
   *  to /api/teacher/verify. */
  const [odStep, setOdStep] = useState<"off" | "pin">("off");
  const [odEntry, setOdEntry] = useState("");
  const odEntryRef = useRef("");
  const [odMsg, setOdMsg] = useState<string | null>(null);
  const [odBusy, setOdBusy] = useState(false);
  const odBusyRef = useRef(false);

  /** T48: the enrollment form's fields and outcome. The password lives
   *  in this state only until the post answers. */
  const [enroll, setEnroll] = useState(EMPTY_ENROLL);
  const [enrollMsg, setEnrollMsg] = useState<{
    text: string;
    ok: boolean;
  } | null>(null);
  const [enrollBusy, setEnrollBusy] = useState(false);
  useEffect(() => {
    if (pinLockedUntil === null) return;
    const t = setInterval(() => setPinNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [pinLockedUntil]);
  const pinLockedFor =
    pinLockedUntil !== null
      ? Math.max(0, Math.ceil((pinLockedUntil - pinNow) / 1000))
      : 0;
  const pinKeysOff = pinBusy || pinLockedFor > 0;
  /** T71: the note field, focused once a kind is chosen. It is disabled
   *  until then (Pete: "greyed out until the category is chosen"), so
   *  autoFocus on open would land nowhere; the focus follows the chip
   *  tap instead, and only for the kinds that need the note written. */
  const noteRef = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => {
    if (!reasonOpen || reasonDraft.kind === null) return;
    if (!compNeedsDetail(reasonDraft.kind)) return;
    noteRef.current?.focus();
  }, [reasonOpen, reasonDraft.kind]);
  /** Choose a kind. T79: no kind brings anything else up any more. */
  const chooseKind = (kind: CompKind) => {
    setReasonDraft((d) => ({ ...d, kind }));
  };
  /** T311: a preset is a reason AND a figure: 30% and Teacher or
   *  Cleaner, no note. */
  const choosePreset = (kind: StaffPresetKind) => {
    setDiscountDraft({ mode: "percent", entry: String(STAFF_DISCOUNT_PERCENT) });
    setReasonDraft({ kind, detail: "" });
  };
  /* ---------------- T79: the amount step's keypad ------------------ */
  /** The discount the drafts describe right now, against the cart's
   *  pre-tax subtotal, or null while the entry is incomplete. */
  const draftDiscount = draftToDiscount(discountDraft, ticketSubtotalCents);
  /* T311: a preset is the studio's percent and nothing else, so a figure
   * moved off it takes the preset's reason off too, and a reason chip
   * is chosen as usual (the route refuses a preset at any other
   * percent). */
  useEffect(() => {
    if (!isStaffPresetKind(reasonDraft.kind)) return;
    if (
      discountDraft.mode !== "percent" ||
      discountDraft.entry !== String(STAFF_DISCOUNT_PERCENT)
    ) {
      setReasonDraft({ kind: null, detail: "" });
    }
  }, [discountDraft, reasonDraft.kind]);
  const draftOffCents =
    draftDiscount === null
      ? 0
      : discountCents(ticketDiscountLines(cart), draftDiscount);
  const draftFull =
    draftDiscount !== null &&
    isFullDiscount(ticketDiscountLines(cart), draftDiscount);
  /** T102: a gift card comped to nothing is a bearer instrument handed
   *  over for free, which is not a comp. The route refuses it; this
   *  greys the button before the PIN is typed and says why. */
  const fullBlockedByGiftCard = hasGiftCard && draftFull;
  /** The segment. Switching drops the digits: an entry typed as cents
   *  means nothing as a percent. Entire sale needs no digits. */
  const chooseMode = (mode: DiscountDraftMode) => {
    setDiscountDraft((d) => (d.mode === mode ? d : { mode, entry: "" }));
  };
  /** A key on the amount step's pad (or the keyboard standing in for
   *  it). Amount digits accumulate into cents and clamp at the subtotal
   *  (the pad's clamp: nothing above the cap is ever held); percent
   *  digits accumulate into a whole number and a key that would pass
   *  100 is refused. Entire sale takes no key. */
  const discountTap = (key: string) => {
    const d = discountDraftRef.current;
    if (d.mode === "whole") return;
    let next: string;
    if (key === "back") {
      next = d.entry.slice(0, -1);
    } else {
      const raw = (d.entry + key).replace(/^0+(?=\d)/, "");
      if (raw.length > 7) return;
      const n = Number(raw);
      if (d.mode === "percent") {
        if (n > DISCOUNT_PERCENT_MAX) return;
        next = raw;
      } else {
        next = String(Math.min(n, ticketSubtotalCents));
      }
    }
    if (next === "0") next = "";
    setDiscountDraft({ mode: d.mode, entry: next });
  };
  /** A quick cell SETS the entry, as the pad's chips do: $5 / $10 / $20
   *  for an amount (clamped at the subtotal), 10 / 20 / 30 for a percent
   *  (T106: 30 is the studio's fixed teacher discount and 20 the fixed
   *  cleaner one, which is why those two figures and not 25 and 50). */
  const discountChip = (value: number) => {
    const d = discountDraftRef.current;
    if (d.mode === "whole") return;
    const entry =
      d.mode === "percent"
        ? String(Math.min(DISCOUNT_PERCENT_MAX, value))
        : String(Math.min(ticketSubtotalCents, value * 100));
    setDiscountDraft({ mode: d.mode, entry });
  };
  /** The figure the entry reads as, for the head: "$60.00" or "60%". */
  const discountEntered =
    discountDraft.mode === "whole"
      ? "100%"
      : discountDraft.mode === "percent"
        ? `${discountDraft.entry === "" ? 0 : Number(discountDraft.entry)}%`
        : money((discountDraft.entry === "" ? 0 : Number(discountDraft.entry)) / 100);
  /** The running effect (the brief's line): "Discount $60.00, they pay
   *  $40.00" before tax, or "Comped, they pay $0.00" at 100%. */
  const discountEffect = fullBlockedByGiftCard
    ? /* T102: the one discount a ticket with a gift card on it cannot
         take. */
      "A gift card cannot be given away for nothing. Discount less, so there is something to pay."
    : draftDiscount === null
      ? ticketSubtotalCents <= 0
        ? "Nothing to discount."
        : discountDraft.mode === "percent"
          ? `Enter 1 to 100 percent of the ${money(ticketSubtotalCents / 100)} subtotal.`
          : `Enter up to ${money(ticketSubtotalCents / 100)}, the subtotal before tax.`
      : draftFull
        ? `Comped, they pay ${money(0)}.`
        : `Discount ${money(draftOffCents / 100)}, they pay ${money(
            (ticketSubtotalCents - draftOffCents) / 100,
          )} before tax.`;
  /* The keyboard stands in for the amount pad on the reason step, but
   * only while the note is not focused (the note takes its own keys). */
  useEffect(() => {
    if (!reasonOpen || reasonStep !== "reason") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (document.activeElement === noteRef.current) return;
      if (/^[0-9]$/.test(e.key)) discountTap(e.key);
      else if (e.key === "Backspace") discountTap("back");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    /* discountTap reads the draft through a ref; the subtotal is the
     * only closed-over value that can change. */
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reasonOpen, reasonStep, ticketSubtotalCents]);
  /** Whether the pointer went down on the reason dialog's scrim, so the
   *  scrim closes on a real tap on it and not on the click a touch
   *  pointer fires when the hold that opened the dialog lifts. */
  const reasonScrimDown = useRef(false);
  /** The amount modal: the id of the tender line it is editing, or null.
   *  ONE keypad for every source, over a scrim (T36, Pete: "having it be
   *  a modal is def better than this"), so opening it moves nothing in
   *  the payment column. No OS keyboard anywhere in the payment seam. */
  const [padFor, setPadFor] = useState<number | null>(null);
  /**
   * T102 (Pete: "the gift card needs an ID, which needs to be displayed
   * so the teacher can write it on the physical card"): whether the ids
   * on the done screen have been written down.
   *
   * The id is shown ONCE. It is a bearer secret, so the call log strikes
   * it out and the sale history deliberately does not list it (a history
   * of gift card ids would let anyone holding the iPad spend a
   * customer's card), which leaves Mindbody as the only place a
   * dismissed id can be recovered from. So this is the one screen in the
   * app that traps a teacher: a stray tap on Done, Escape or the nav bar
   * costs them the number they are meant to be writing on blank card
   * stock in their hand. One tap per sale, not per card.
   */
  const [giftIdsWritten, setGiftIdsWritten] = useState(false);
  /** T83: the gift card the tender holds, and the modal's draft. */
  const [giftCard, setGiftCard] = useState<GiftCardHeld | null>(null);
  const [gift, setGift] = useState<GiftDraft | null>(null);
  /** T93: the typed card the tender holds, and whether its modal is
   *  open. The modal has no draft state here: it holds what is being
   *  typed itself and hands up a validated card, so a cancelled entry
   *  leaves this component with nothing. */
  /* T255: one held card PER typed-card line, keyed by the line's id: a
   * split may now carry several typed cards (Pete: "split between
   * multiple credit cards"). `typedCard` is the first of them, which is
   * what the single-line paths and the done screen's fallback read. */
  const [typedCards, setTypedCards] = useState<
    ReadonlyMap<number, TypedCardHeld>
  >(() => new Map());
  const typedCard: TypedCardHeld | null = (() => {
    for (const held of typedCards.values()) return held;
    return null;
  })();
  const [cardEntry, setCardEntry] = useState(false);
  /** T255: the line a "take from the last part" add just created, at $0
   *  with its keypad open. Cancelled or done with nothing typed, it goes
   *  again: it never had an amount, so removing it is not T36's trap of
   *  an editor deleting the row it was opened on. */
  const freshLineRef = useRef<number | null>(null);
  /** Digits typed since the modal opened, accumulating into CENTS
   *  (2-0-0-0 reads $20.00), exactly as the cash tender field did. Empty
   *  means nothing was typed, and Done then leaves the line as it was. */
  const [entry, setEntry] = useState("");
  const [charging, setCharging] = useState(false);
  const [result, setResult] = useState<ChargeResult | null>(null);
  /**
   * T241 third review: a charge whose outcome is UNKNOWN is showing (an
   * ambiguous answer, or the hold a student's card left). Until the
   * teacher taps that result's own Understood, nothing on this screen
   * may charge or change the tender, for EVERY tender, and the customer
   * screen offers no way to pay: a second tap after an unknown outcome
   * is the double charge this app never invites.
   */
  const outcomeOpen = result?.kind === "ambiguous" || pickHold;
  const tenderHeld = approvalFlow.pending || outcomeOpen;
  /** The display request a held outcome was about, for the record kept
   *  across a reload (no card data, ever). */
  const uncertainRequest = useRef<string | null>(null);
  /** Third review: the one handling of an unknown outcome on a student's
   *  card: the line off without a word, the pick's sentence gone (so
   *  nothing reads as "enter it again"), and the hold set. */
  const holdForUncertain = (requestId: string) => {
    uncertainRequest.current = requestId;
    tenderPick.clear();
    setLines((cur) => cur.filter((l) => l.source !== "typedcard"));
    setPickHold(true);
  };
  /** T249: when the charge a held record is about was tapped. */
  const heldAt = useRef<number | null>(null);
  /** T252: the clients a RESTORED record named, kept beside this ticket's
   *  own: after a reload the cart and its client are gone, and the record
   *  must go on holding the student it was about on the roster. */
  const heldClients = useRef<string[]>([]);
  /**
   * T253: the server's holds. `ownHoldIds` are the ones THIS screen's
   * outcome made (its Understood acknowledges them); `ticketHolds` are
   * every standing hold for a client on this ticket, the payer and each
   * T90 recipient, read when the screen opens and whenever those clients
   * change, so a hold made on another iPad, in another tab or before a
   * Home Screen relaunch is shown with its Understood BEFORE Finalize,
   * rather than met as a refusal. `ticketLocal` is the roster dialog's
   * own tab record for those clients (T252), shown the same way.
   */
  const [ownHoldIds, setOwnHoldIds] = useState<string[]>([]);
  const ownHoldIdsRef = useRef<string[]>([]);
  ownHoldIdsRef.current = ownHoldIds;
  const [ticketHolds, setTicketHolds] = useState<ServerHold[]>([]);
  const [ticketLocal, setTicketLocal] = useState<RosterHeld[]>([]);
  const [holdAckBusy, setHoldAckBusy] = useState(false);
  /** T253 review (6): an Understood the server could not record. */
  const [holdAckNote, setHoldAckNote] = useState<string | null>(null);
  /** T253 review (4): the studio-wide walk-in notices, shown on a walk-in
   *  ticket (no client attached). They refuse nothing. */
  const [walkinNotes, setWalkinNotes] = useState<ServerHold[]>([]);
  /** Whether a hold on a client of this ticket stands (shown above the
   *  foot): Finalize waits on its Understood. */
  const ticketHeld = ticketHolds.length > 0 || ticketLocal.length > 0;
  /** Third review (6): the record is not written until the mount's
   *  restore below has read it. */
  const outcomeRestored = useRef(false);
  /** T249: set once the restore has run, so the writer runs once after
   *  it even when nothing came back (a lock whose ticket is gone after a
   *  reload must leave the record, or it would come back onto the next
   *  identical ticket). */
  const [restoreDone, setRestoreDone] = useState(false);
  /**
   * T95 review: the latch on a ticket that was PARTLY sold. The route's
   * sentence says which half landed; the ticket still holds every line,
   * including the gift cards that are now real cards in Mindbody with
   * real balances. Clearing the tender is not enough on its own: a
   * teacher who re-tenders and taps Finalize again sells those cards a
   * second time, and a gift card cannot be un-sold (Pete's rule: never a
   * refund). So Finalize is refused outright until the ticket is emptied,
   * which is the only honest way on: start again with what is still
   * owed. Cleared by the cartResetNonce effect below, which is Empty cart
   * and the client-change dialog.
   */
  const [partialLock, setPartialLock] = useState<string | null>(null);
  /** T39.6: leaving pay mode with comp armed clears it (never armed while
   *  invisible), and the surface says so ONCE on return, in the quiet
   *  line, until the next tender gesture. */
  const [compCleared, setCompCleared] = useState(false);
  /** The double-fire lock. State alone re-renders too late for a fast
   *  double tap; the ref is checked synchronously in the handler. */
  const inFlight = useRef(false);

  /* While a pricing call (or its debounce) is pending, `priced` still
   * holds the PREVIOUS cart's totals. Treat that as no total at all: the
   * Charge button must never restate a number the current cart has not
   * earned, stale-but-disabled included. */
  /* T95: the CART's total, which is Mindbody's and nobody else's, and
   * zero when the ticket has no cart lines at all (a ticket of gift
   * cards alone is never priced: a gift card is not a cart item). */
  const cartTotal =
    saleLines.length === 0
      ? 0
      : !pricing && priced && !priced.suppressed && !priced.disagrees
        ? priced.grandTotal
        : null;
  /* The ticket's total: the cart's, plus each card's own price. A card is
   * untaxed and priced by its product, and /api/checkout re-reads that
   * product and rehearses every purchase with `Test: true` before a cent
   * moves, so this addition never stands in for a server figure. */
  const total =
    cartTotal === null
      ? null
      : roundToCents(cartTotal + giftCardsCharged + creditDue);

  /** A fresher balance than the attach snapshot, learned from a
   *  refusal that named the live balance (a credit line over it), so the
   *  Account tile reflects what Mindbody said at the charge.
   *
   *  T240 (T239 review, fix 2): it does not outlive the ticket or the
   *  client it was learned for. It is KEYED to the client and stamped
   *  with when it was learned, so it counts only for that client and
   *  only until a profile read BEGUN after it lands (a newer lookup is
   *  never overridden by an older refusal), and `resetTender` clears it.
   *  The client-switch effect still clears it too, but nothing depends
   *  on that running first any more. */
  const [freshReport, setFreshBalanceReport] = useState<{
    clientId: string | null;
    balance: number;
    at: number;
  } | null>(null);

  const card = cardLookup?.card ?? null;
  /* Freshest first: a refusal's reported balance, then the profile lookup
   * (refetched after every charge), then the attach snapshot the roster
   * row supplied. Only lookups for THIS client count. */
  const lookupForClient =
    cardLookup && cardLookup.clientId === (client?.id ?? null)
      ? cardLookup
      : null;
  const lookedUpBalance = lookupForClient?.balance ?? null;
  /* T240: the refusal's figure counts for its own client, and only until
   * a read begun after it. */
  const freshBalance =
    freshReport !== null &&
    freshReport.clientId === (client?.id ?? null) &&
    !(
      lookupForClient !== null &&
      !lookupForClient.loading &&
      lookupForClient.startedAt > freshReport.at
    )
      ? freshReport.balance
      : null;
  const balance = freshBalance ?? lookedUpBalance ?? client?.balance ?? null;
  /* T82: credit is a tender like any other, so a balance that covers the
   * total never refuses the card (rule 1 and assumption P2 are retired:
   * "Credit should be an option, not forced"). T238 removed the last
   * exception, the under-$10 card sale that bought $10 of credit: a card
   * is now charged what it pays, however small, so the card is offered
   * beside the balance for every total. */

  const totalCents = total === null ? null : Math.round(total * 100);
  const balanceCents = balance === null ? null : Math.round(balance * 100);
  /** T304: what the account can PAY without a PIN. A balance already
   *  below zero covers nothing, exactly like an empty one: every
   *  "min(due, balance)" below used to go negative on it, so the Account
   *  tile made no line and did nothing at all (Pete, 2026-11-26: "Trying
   *  to have someone pay with their account who has a negative balance.
   *  Doesn't even do anything when I tap account."). `balanceCents` stays
   *  the real figure for the overdraft's "balance after". */
  const spendableCents =
    balanceCents === null ? null : Math.max(0, balanceCents);

  const clientId = client?.id ?? null;

  /**
   * T90: whether any line is bought for somebody else. Two things turn
   * on it: the card on file and the account balance are the PAYING
   * client's and a recipient's cart cannot draw on them (v6 has no
   * per-item payer and PayerClientId needs a stored "Pays for"
   * relationship, T63), so both tiles are greyed with the reason in
   * words; and the charge sends each line's recipient so the route can
   * file one Mindbody sale per person. Never attempted and then read
   * back from the error: a refusal is not proof it would have charged
   * nothing.
   */
  const hasOtherClient = cart.some((line) => line.forClient);
  const otherClientWhy = hasOtherClient
    ? `The card on file pays only for ${
        client ? client.name : "the client on the sale"
      }. Take cash, a card at the reader, or a gift card for lines bought for someone else.`
    : null;

  /** T53: the "Email receipt" toggle. On by default whenever a receipt
   *  CAN go (the reason below is null), so the ordinary opted-in sale
   *  needs no tap; reset per client, since a choice made for one person
   *  is not the next one's. What is sent is `sendEmail` below, decided
   *  in the same render as `chargeable`, never from a ref or an effect. */
  const [wantReceipt, setWantReceipt] = useState(true);
  useEffect(() => {
    setWantReceipt(true);
  }, [clientId]);
  /* T82: a comp receipts like any other sale (Pete: "Receipts should get
   * emailed even with comp, today it disallows it"), so the discount is
   * not read here and the toggle is not greyed by one. What still decides
   * is `receipt.why`: somebody to email, an address, and their opt-in. */
  const sendEmail = receipt.why === null && wantReceipt;

  /** Close the amount modal without touching the lines, and tell
   *  SaleScreen the payment surface is closed -- otherwise a modal
   *  dismissed by a reset rather than by its own Cancel would leave
   *  Escape blocked. This IS Cancel: the amount the line had when the
   *  modal opened stands. */
  const dismissPad = useCallback(() => {
    setPadFor(null);
    setEntry("");
    /* T94: the modal's PIN step is the modal's, so it closes with it and
     * its digits go. An authorized overdraft is NOT dropped here: Done
     * closes this modal too, and the authorization belongs to the line
     * (the effect below drops it with the line or the figure). */
    setOdStep("off");
    odEntryRef.current = "";
    setOdEntry("");
    setOdMsg(null);
    onModalChange(false);
  }, [onModalChange]);

  /** T83: close the gift-card modal, draft and all, reporting the close
   *  upward exactly as dismissPad does. A gift card already IN the
   *  payment is untouched: this closes an editor, it does not remove a
   *  tender. */
  const dismissGift = useCallback(() => {
    setGift(null);
    onModalChange(false);
  }, [onModalChange]);

  /** T93: close the typed-card modal, reporting the close upward exactly
   *  as dismissPad does. A typed card already IN the payment is
   *  untouched: this closes an editor, it does not remove a tender. */
  const dismissCardEntry = useCallback(() => {
    setCardEntry(false);
    onModalChange(false);
  }, [onModalChange]);

  /** Close the reason dialog with nothing armed and the draft gone, and
   *  report the close upward exactly as dismissPad does: the dialog owns
   *  Escape while open, so a reset that closes it must not leave
   *  SaleScreen believing something still blocks Escape. */
  /** Everything the dialog's later steps hold, back to nothing: the
   *  digits, the verified teacher and token, the enrollment fields
   *  (password included). Run on open and on close, so no state from
   *  one comp can reach the next. */
  const resetCompSteps = useCallback(() => {
    setReasonStep("reason");
    pinEntryRef.current = "";
    setPinEntry("");
    setPinMsg(null);
    setVerified(null);
    setEnroll(EMPTY_ENROLL);
    setEnrollMsg(null);
  }, []);
  const closeReason = useCallback(() => {
    setReasonOpen(false);
    setReasonDraft(EMPTY_COMP_DRAFT);
    setDiscountDraft(EMPTY_DISCOUNT_DRAFT);
    resetCompSteps();
    onModalChange(false);
  }, [onModalChange, resetCompSteps]);

  /** Blank the whole tender: every line, the amount modal, the discount
   *  and its dialog. Used by each of the reset paths below and by a
   *  completed sale. */
  const resetTender = useCallback(() => {
    setLines([]);
    /* T240 (T239 review, fix 2): a refusal's balance belonged to the
     * ticket it refused. */
    setFreshBalanceReport(null);
    /* T239: a tender started over is judged afresh. */
    setAutoLineId(null);
    /* T241 third review: an unknown outcome's hold is NOT cleared here;
     * only its own Understood does that. */
    setTenderTouched(false);
    setComp(null);
    setCompCleared(false);
    dismissPad();
    /* T83: the gift card goes with the lines. The held number outlives
     * nothing: an effect below drops it whenever no gift card line is
     * left, so every OTHER path that clears lines (a cart edit, a
     * discount change, a client change) is covered without being
     * touched. */
    dismissGift();
    /* T93: and the typed card, the same way and for the same reason. */
    dismissCardEntry();
    closeReason();
    /* T203: an outstanding approval goes with the tender. The sale is
     * over (or the ticket is being started again), and an approval left
     * standing would be an approval for a ticket nobody is charging. The
     * server refuses a stale one anyway: it is spent on the charge, and
     * a changed cart hashes differently. */
    approvalReset();
  }, [
    dismissPad,
    dismissGift,
    dismissCardEntry,
    closeReason,
    setComp,
    approvalReset,
  ]);

  /* T101: the ticket's rows are editable in pay mode now, EXCEPT where
   * this panel knows something the ticket does not. A part-sold ticket
   * holds lines that are already sold in Mindbody (T95's latch), and a
   * settled sale is not a ticket any more; editing either would be
   * editing history. Reported up rather than inferred there, because
   * both facts live here. */
  const ticketLockWhy =
    result?.kind === "paid"
      ? "This sale is done. Start a new ticket."
      : partialLock;
  useEffect(() => {
    onTicketLock(ticketLockWhy);
  }, [ticketLockWhy, onTicketLock]);

  /* T79: the discount is cart state, so a change to it (armed, removed,
   * or a different figure) moves the total under every tender line the
   * same way a cart edit does: the lines go, and an open keypad with
   * them. */
  const discountKey =
    comp === null ? "" : `${comp.discount.mode}:${comp.discount.value}`;
  /* T255: except a line that was paying the WHOLE sale. It stays, and
   * the effect below moves it to the new total once Mindbody has priced
   * it (the total is null while that runs, so Finalize cannot fire on the
   * old figure). A 100% discount takes no tender at all, so it still
   * clears everything. */
  const keepWholeLine = useCallback(
    (cur: readonly TenderLine[]): readonly TenderLine[] =>
      !comped && cur.length === 1 && cur[0]?.whole === true ? cur : [],
    [comped],
  );
  const keepWholeRef = useRef(keepWholeLine);
  keepWholeRef.current = keepWholeLine;
  useEffect(() => {
    setLines((cur) => keepWholeRef.current(cur));
    dismissPad();
  }, [discountKey, dismissPad]);

  /* T79: a cart edit under an armed discount re-spreads it (the figures
   * are recomputed from the cart on every render), unless the cart can
   * no longer carry it: a package line arrived, or a dollar amount now
   * exceeds the smaller subtotal. Then the discount is dropped and the
   * quiet line says so, since the server would refuse it anyway and a
   * silently clamped figure is not the one the teacher entered. */
  useEffect(() => {
    if (comp === null || cart.length === 0) return;
    const lines = ticketDiscountLines(cart);
    const bad =
      discountRefusal(cart.map((l) => ({ type: l.item.type }))) !== null ||
      (comp.discount.mode === "amount" &&
        Math.round(comp.discount.value * 100) > subtotalCents(lines));
    if (bad) {
      setComp(null);
      setCompCleared(true);
    }
  }, [cart, comp, setComp]);

  /* ANY client change -- detach, attach, or the per-row Buy button
   * switching straight from one client to another -- invalidates the
   * tender: the lines were chosen against the OLD client's card, credit
   * and total, and a line armed for client A must not stay armed for
   * client B (whose card or credit may not even exist; the server would
   * refuse, but the button must not offer it). */
  useEffect(() => {
    setFreshBalanceReport(null);
    resetTender();
  }, [clientId, resetTender]);
  /* T311: a discount armed with no PIN was for THAT client's mark, so a
   * different client (or none) takes it off; the server would refuse it. */
  useEffect(() => {
    if (comp?.noPin && comp.noPin.clientId !== clientId) {
      setComp(null);
      setCompCleared(true);
    }
  }, [clientId, comp, setComp]);

  /* A cart EDIT retires a stale receipt; warnings stay until dismissed.
   * The empty cart is skipped deliberately: a successful charge clears the
   * cart in the same commit that sets the receipt, and this effect firing
   * on that clear would wipe the receipt before the teacher saw it.
   *
   * The tender lines go with the edit: every amount in them was entered
   * against the OLD cart's total, and a stale line that happened to cover
   * the new one would let the Charge button fire on numbers nobody chose.
   * Comp survives, as it always has: it is a gesture about the whole sale,
   * and the button restates whatever the fresh total turns out to be. */
  /* T297: keyed on the ticket's CONTENTS: the card fee coming and going
   * follows the tender, and must not clear the tender that put it there. */
  const contentKey = ticketContentKey(cart);
  useEffect(() => {
    if (cart.length === 0) return;
    setResult((r) => (r?.kind === "paid" ? null : r));
    setLines([]);
    dismissPad();
    /**
     * T209 review: and an outstanding approval goes with them.
     *
     * The tender lines are what `chargeable` is computed from, so
     * clearing them here used to leave a customer looking at a ticket
     * whose charge could no longer run: their Approve landed on a
     * `doCharge` that returned at its first guard, the panel vanished,
     * and nobody was told anything. Ending the wait AT the edit is what
     * makes "an outstanding approval goes with the tender" true rather
     * than nearly true. The scene comes off their screen with it, and
     * the teacher gets one sentence.
     */
    approvalAbandon(
      "The ticket changed. Charge again to ask the customer.",
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contentKey, dismissPad, approvalAbandon]);

  /* T220: a promotion code arriving or leaving changes what Mindbody
   * charges, so it is a ticket edit like any other: the customer's
   * outstanding approval was for the other price, and it ends now with
   * the same sentence rather than as a server refusal after their tap. */
  useEffect(() => {
    approvalAbandon("The ticket changed. Charge again to ask the customer.");
  }, [promotionCode, approvalAbandon]);

  /* "Empty cart" on the client-change dialog: the cart SaleScreen just
   * cleared was what the tender was for, so nothing stays armed, comp
   * included. */
  /* T249: only a bump SEEN while this panel is mounted. The panel
   * unmounts with the Cart screen, so a nonce bumped on an earlier visit
   * used to run this on the next mount, which would now wipe the lock
   * that mount restores. */
  const seenResetNonce = useRef(cartResetNonce);
  useEffect(() => {
    if (cartResetNonce === seenResetNonce.current) return;
    seenResetNonce.current = cartResetNonce;
    resetTender();
    /* T95 review: and the partial latch goes with the ticket it was
     * about. A new ticket is the honest way on from a partial sale. */
    setPartialLock(null);
  }, [cartResetNonce, resetTender]);
  /* T249: and a ticket with no lines left has nothing on it that could be
   * sold twice, whatever emptied it (a recheck that dropped every line
   * included), so the lock cannot outlive it with Empty cart disabled. */
  useEffect(() => {
    if (cart.length === 0) setPartialLock(null);
  }, [cart.length]);

  /* PaymentPanel unmounts when the overlay closes; an amount modal that
   * was somehow open must not leave SaleScreen believing something still
   * blocks Escape on the next open. */
  useEffect(() => {
    return () => onModalChange(false);
  }, [onModalChange]);

  /* T39.6: the panel going HIDDEN (Back to items, Escape out of pay mode)
   * is a path that leaves pay mode, so it dismisses an open keypad and
   * reports the close upward like every other one (T35 review), and it
   * clears an armed comp: comp arms only in pay mode and is never armed
   * while invisible. The comp button itself cannot be held while hidden
   * (display: none takes no pointer), and every mode switch is a discrete
   * event whose effects React flushes before paint, so no frame ever
   * shows the shelf with comp armed behind it. The lines stay: a
   * last-second towel must not cost a re-entered split (layout plan 2.5). */
  useEffect(() => {
    if (visible) return;
    dismissPad();
    /* T83: and the gift-card modal, whose draft is not a tender. */
    dismissGift();
    /* T93: and the typed-card modal, for the same reason. */
    dismissCardEntry();
    /* T311 (Pete: "the user should be able to apply the discount on the
     * cart page as well as the pay page"): an armed discount now SURVIVES
     * leaving pay mode, and the reason dialog can be opened from the
     * Cart screen, so this no longer closes it or clears the comp. The
     * ticket shows the discount in both modes, and the pricing loop has
     * always sent it with the cart. */
  }, [visible, dismissPad, dismissGift, dismissCardEntry]);

  /**
   * T95: each part of a gift card ticket is its own Mindbody sale and so
   * its own card charge, for exactly what that part costs (T238: no card
   * floor). The server refuses a part that would charge the card
   * nothing; this mirror only lets the tile grey with the reason instead
   * of a round trip.
   */
  const giftCardParts: number[] = [
    ...(saleLines.length > 0 && cartTotal !== null ? [cartTotal] : []),
    /* T102: what each card is CHARGED, since that is the authorization. */
    ...armedParts.cardCharges,
  ];
  const giftEmptyPart = hasGiftCard
    ? giftCardParts.find((part) => Math.round(part * 100) <= 0)
    : undefined;

  /* Source availability. An unavailable source renders greyed WITH the
   * reason, never hidden (PLAN 2.2: "account credit ($12) greyed out
   * beats a failure"). */
  /* With nobody attached the tile BODY (the card on file) cannot work,
   * but the keypad beside it can: T93 charges a card handed across the
   * counter on a walk-in sale. So the line points at the keypad rather
   * than asking for a client the sale does not need (Pete, 2026-09-17:
   * "for a walk in sale it appears i can enter a credit card, but under
   * Card it says 'Attach a client'. that text should be removed if we
   * can do a walk in sale on cc"). Account still asks for a client,
   * because account credit really does need one. */
  const cardReason = otherClientWhy
    ? otherClientWhy
    : !client
    ? "Use the keypad for a card"
    : cardLookup?.loading
      ? "Checking for a card..."
      : cardLookup?.error
        ? "Card check failed"
        : !card
          ? "No card on file"
          : card.expired
            ? `Card ...${card.lastFour} is expired`
            : null;
  const cardDetail = card && !card.expired ? `Card ...${card.lastFour}` : null;

  /** T108: what account credit cannot do on a ticket holding a gift card.
   *
   *  Pete: "Account credit for gift cards should be allowed." It is, up
   *  to the balance. Past the balance it is not, and that is the
   *  COORDINATOR'S call rather than Pete's instruction (the same refusal
   *  and the same note sit in /api/checkout's gift card shapes block):
   *  T94's "Charge full amount" knowingly leaves a negative balance on a
   *  teacher's PIN, and spending money a client does not have to create a
   *  bearer instrument is cash extraction rather than a purchase. Lifting
   *  it is deleting this and the route's refusal.
   *
   *  A gift card ticket also takes ONE form of payment (the route refuses
   *  a split on one), so there is no second tender to cover a shortfall:
   *  a balance short of the whole ticket cannot pay for it at all, and
   *  saying so on the tile is the whole of what a teacher can act on.
   *
   *  The sentence is short on purpose: the tile is 96px tall and about
   *  two lines wide in portrait, the whole of it is on the tile's title,
   *  and Cash and Card sit live beside it, which is the action.
   *
   *  T108 review, two things:
   *
   *  The word "overdraft" appeared nowhere else a teacher can see it
   *  (T94's control says "Charge full amount" and its note says "This
   *  will result in a negative account balance"), so the sentence said
   *  the one thing it had to say in a word the counter never uses. It
   *  now borrows T94's own words. It is no longer than what it replaced
   *  because it cannot be: the tile holds ONE 16px line under the name,
   *  and the plainer "and a gift card cannot go past it" took a third
   *  line and hung 15px below the 96px tile in portrait. The balance is
   *  on the badge beside it, so "on account" is what gave way.
   *
   *  And an UNKNOWN balance is not a small one. With no figure at all
   *  (the profile read has not answered, or failed, and the attach
   *  snapshot carried none) the old sentence read "Only $0.00 on
   *  account", which states as fact something nobody has been told. The
   *  tile stays off either way, since the route would refuse; it just
   *  stops naming a figure it does not have, exactly as the Card tile
   *  says "Checking for a card..." rather than "No card on file". */
  const giftCreditWhy =
    !hasGiftCard || totalCents === null
      ? null
      : balanceCents === null
        ? cardLookup?.clientId === (client?.id ?? null) && cardLookup.loading
          ? "Checking the balance..."
          : "No account balance to spend"
        : balanceCents < totalCents
          ? `Only ${money(balance ?? 0)}, and no negative balance`
          : null;

  /* Credit's own gate is the client and the balance EXISTING. Whether the
   * balance covers the whole total is no longer a blocker: a credit line
   * clamps to min(balance, due) and a second line pays the rest, which is
   * the T28 reversal of assumption P2 (partial credit) made ordinary. */
  /* T94 (Pete: "This means Account is always an option as a payment
   * method"): a zero or missing balance is no longer a reason. The
   * account can be charged past its balance with a teacher's PIN, so the
   * only thing Account still needs is somebody to charge. T90's refusal
   * stays FIRST and is not something a PIN can move: a line bought for
   * another client cannot be paid from this one's account at all, so
   * there is no overdraft to authorize there either. T108's refusal is
   * LAST: it is the only one of the three a gift card puts there. */
  const creditReason = hasCredit
    ? /* T256: account credit cannot pay for account credit, and T239's
         automatic line reads this, so it never arms on a credit ticket. */
      "Account credit cannot pay for account credit"
    : otherClientWhy
    ? otherClientWhy
    : !client
      ? "Attach a client"
      : giftCreditWhy;
  const creditLabel =
    balance !== null && balance > 0
      ? `Account (${money(balance)})`
      : "Account";
  /** T94: the tile's quiet line when there is nothing on the account.
   *  Not a refusal: the tile works, and the modal is where the overdraft
   *  is authorized. */
  /* T284 (Pete: "Account should show $0 or negative amount rather than
   * 'No balance'. subtext should just be 'requires a PIN'"). The badge
   * now carries the balance whatever it is; the note only says what a
   * charge past it takes. */
  const creditNote =
    balance !== null && balance > 0
      ? null
      : withPin
        ? "Requires a PIN"
        : "Goes below zero";

  /**
   * Whether Account is OFFERED at all. T33 hid it with no balance (Pete,
   * fourth live test: "if there's no balance, it shouldn't be a visible
   * option"); T94 reverses that for the attached case, in his words
   * ("Account is always an option as a payment method"), because an
   * empty account can now be charged with a PIN. With nobody attached
   * there is no account to charge, so the tile stays off with "Attach a
   * client" rather than absent, which is T35's rule for every other
   * source.
   *
   */
  const creditVisible = Boolean(client);

  /* A source that is no longer on screen must not stay in the tender:
   * credit can vanish under the teacher (the post-sale profile refetch
   * reports the balance the sale just spent). */
  useEffect(() => {
    if (creditVisible) return;
    setLines((cur) =>
      cur.some((l) => l.source === "credit")
        ? cur.filter((l) => l.source !== "credit")
        : cur,
    );
  }, [creditVisible]);

  /**
   * T239: the automatic account-credit line. It is put on the ticket
   * only when ALL of these hold, and taken off again by this same effect
   * when any of them stops holding while the teacher has still not
   * touched a tender:
   *
   *  - a real client is attached (an anonymous sale rides the house
   *    client, whose account is nobody's to spend), with no line bought
   *    for someone else and nothing else `creditReason` refuses;
   *  - no full comp is armed (a comp takes no tender at all). T240 (Pete:
   *    "i dont even understand the logic of this decision at all"): a
   *    PARTIAL discount no longer holds it back. The line is judged
   *    against the discounted total, and arming, changing or removing a
   *    discount clears the lines (the discountKey effect), so an
   *    untouched tender is judged again at the new figure;
   *  - Mindbody has priced the ticket, above zero;
   *  - the balance covers ALL of it. Only `freshBalance` and the profile
   *    lookup for this client count, never the roster row's snapshot: a
   *    figure nobody has read back for this ticket does not choose a
   *    tender. The server re-reads the balance at the charge and refuses
   *    a credit line above it, exactly as for a line a teacher added.
   *    T240 (T239 review, fix 1): and never while that lookup is being
   *    RE-read. After a sale the refetch keeps the old balance on screen
   *    with `loading: true`; judging on it would offer a line for money
   *    the sale just spent. So the line waits, frozen, until the read
   *    lands, and is judged then on the figure it returned;
   *
   * While it stands it follows the ticket: a new total moves its amount
   * (a cart edit clears every line and it comes back for the new total).
   *
   * And NOTHING here runs while a charge is in flight, while a customer
   * approval is outstanding, or once a sale is done, part-sold,
   * sold-nothing or of unknown outcome: the tender a customer approved,
   * or a teacher tapped Finalize on, is the one charged, and a ticket
   * whose money may have moved is not one to choose a payment for.
   * Finalize is itself a touch (`onPrimaryTap`), so the window between
   * the tap and the approval appearing is covered too.
   */
  const autoBalance = freshBalance ?? lookedUpBalance;
  const autoBalanceCents =
    autoBalance === null ? null : Math.round(autoBalance * 100);
  const autoLine =
    autoLineId === null ? undefined : lines.find((l) => l.id === autoLineId);
  /** T240 fix 1: this client's profile read is in flight. */
  const balanceSettling = lookupForClient?.loading === true;
  const autoFrozen =
    tenderTouched ||
    balanceSettling ||
    charging ||
    approval !== null ||
    waitingForScreen ||
    partialLock !== null ||
    (result !== null && result.kind !== "error" && result.kind !== "suppressed");
  /* T280 (Pete, 2026-11-22: "account should not be selected on its own,
   * teacher should have to select it"): T239's automatic line is OFF.
   * The machinery stays, so turning it back on is this one constant;
   * with it false `autoTarget` is always null and the effect below only
   * ever takes a stale automatic line off. */
  const AUTO_ACCOUNT_LINE = false;
  const autoTarget =
    AUTO_ACCOUNT_LINE &&
    client !== null &&
    !comped &&
    creditReason === null &&
    totalCents !== null &&
    totalCents > 0 &&
    autoBalanceCents !== null &&
    autoBalanceCents > 0 &&
    autoBalanceCents >= totalCents
      ? totalCents
      : null;
  const autoLineIdNow = autoLine?.id ?? null;
  const autoLineCents = autoLine?.cents ?? null;
  useEffect(() => {
    if (autoFrozen || inFlight.current) return;
    if (autoTarget === null) {
      if (autoLineIdNow === null) return;
      setLines((cur) => cur.filter((l) => l.id !== autoLineIdNow));
      setAutoLineId(null);
      return;
    }
    if (autoLineIdNow === null) {
      /* Only onto an EMPTY tender. Untouched, nothing else can be on it,
       * and if something somehow is, it is not this effect's to move. */
      if (lines.length > 0) return;
      const id = nextLineId.current++;
      setAutoLineId(id);
      setLines([{ id, source: "credit", cents: autoTarget }]);
      return;
    }
    if (autoLineCents !== autoTarget) {
      setLines((cur) =>
        cur.map((l) =>
          l.id === autoLineIdNow ? { ...l, cents: autoTarget } : l,
        ),
      );
    }
  }, [autoFrozen, autoTarget, autoLineIdNow, autoLineCents, lines.length]);

  /* T255: a whole-sale line follows the total. Only ever a single line
   * flagged `whole`, only against a total Mindbody has priced (null while
   * pricing, so the button stays dark until the new figure lands), and
   * capped the way a tap would have capped it: credit by the balance, a
   * gift card by its own. A line its cap leaves short simply shows the
   * remainder due, as a tap would have. Never while a charge is in
   * flight, an approval is out or a result stands, for the reason T239's
   * line freezes then: that tender is the one being charged. */
  const wholeFrozen =
    charging ||
    approval !== null ||
    waitingForScreen ||
    partialLock !== null ||
    (result !== null && result.kind !== "error" && result.kind !== "suppressed");
  useEffect(() => {
    if (totalCents === null || wholeFrozen || inFlight.current) return;
    setLines((cur) => {
      const only = cur.length === 1 ? cur[0] : undefined;
      if (only === undefined || only.whole !== true) return cur;
      let target = totalCents;
      if (only.source === "credit") target = Math.min(target, spendableCents ?? 0);
      if (only.source === "giftcard") {
        target = Math.min(target, giftCard?.balanceCents ?? 0);
      }
      if (target <= 0 || target === only.cents) return cur;
      return [{ ...only, cents: target }];
    });
  }, [totalCents, spendableCents, giftCard, wholeFrozen]);

  /* T297: one card line is what carries the card fee. Frozen exactly
   * when the whole line is, since that tender is the one being charged. */
  const feeTender: "card" | "none" | "frozen" = wholeFrozen
    ? "frozen"
    : lines.length === 1 &&
        (lines[0]?.source === "storedcard" ||
          lines[0]?.source === "typedcard" ||
          lines[0]?.source === "reader")
      ? "card"
      : "none";
  const { onFeeTender } = props;
  useEffect(() => {
    onFeeTender(feeTender);
  }, [feeTender, onFeeTender]);

  /* T94: an authorized overdraft belongs to a LINE and to an AMOUNT.
   * Whatever removed that line or changed that figure -- its x, Cancel,
   * a second trip through the keypad, a cart edit, a client change, a
   * discount, a completed sale -- takes the authorization and its token
   * with it, so the next charge is either inside the balance or asks for
   * the PIN again. */
  useEffect(() => {
    if (overdraft === null) return;
    const line = lines.find((l) => l.id === overdraft.lineId);
    if (line !== undefined && line.cents === overdraft.cents) return;
    setOverdraft(null);
  }, [lines, overdraft]);

  /* T83: the held gift card belongs to a LINE. Whatever removed that
   * line -- its x, a cart edit, a discount change, a client change, a
   * completed sale -- the number and the balance go with it, so a
   * later gift card tap starts from the card in the teacher's hand
   * rather than from the last one. */
  useEffect(() => {
    if (giftCard === null) return;
    if (lines.some((l) => l.source === "giftcard")) return;
    setGiftCard(null);
  }, [lines, giftCard]);

  /* T93: the typed card belongs to its LINE, exactly as the gift card
   * does. Whatever removed that line -- its x, a cart edit, a client
   * change, a discount change, a completed sale -- the card goes with it,
   * so no PAN outlives the tender it was typed for and the next Card tap
   * starts from nothing. */
  useEffect(() => {
    if (typedCards.size === 0) return;
    const live = new Set(
      lines.filter((l) => l.source === "typedcard").map((l) => l.id),
    );
    if ([...typedCards.keys()].every((id) => live.has(id))) return;
    setTypedCards((cur) => {
      const next = new Map(cur);
      for (const id of cur.keys()) if (!live.has(id)) next.delete(id);
      return next;
    });
  }, [lines, typedCards]);

  /* An amount modal whose LINE has gone must not stay open in name only.
   * Every deliberate path (removeLine, Cancel, Done, the resets)
   * dismisses it, but the credit-visibility filter above removes a line
   * WITHOUT going through them: after it fires, this panel renders no
   * modal while SaleScreen still believes one owns Escape, so the next
   * Escape press is eaten instead of closing the overlay. Reachable: a
   * modal left open on a credit line while a charge comes back
   * ambiguous, whose balance refetch then drops the credit to zero. */
  useEffect(() => {
    if (padFor === null) return;
    if (lines.some((l) => l.id === padFor)) return;
    dismissPad();
  }, [padFor, lines, dismissPad]);

  /* ---------------------- T35: the tender math ---------------------- */

  /**
   * What each line actually COVERS of the total. Only cash may be given
   * more than it owes, so a line's covered amount is its entered amount
   * capped by what is still unpaid; the surplus is change, never money
   * charged. Cash covers LAST, whatever its position in the list (T36
   * review): the other line is clamped to its cap and recomputed as the
   * remainder on Done, so it is exactly what the teacher chose to spend
   * from it, and only cash can be the line with a surplus. With cash
   * first in the list and entered above the whole total, list order
   * gave cash everything and left the partner uncovered, which refused
   * the tender with "Re-enter the amounts" and showed a different change
   * figure from the one the modal had just promised. The indexes stay
   * aligned with `lines`: the request legs read `coverage[i]`.
   */
  const coverage = useMemo(() => {
    const covered: number[] = lines.map(() => 0);
    let remaining = totalCents ?? 0;
    const order = [
      ...lines.map((_, i) => i).filter((i) => lines[i]?.source !== "cash"),
      ...lines.map((_, i) => i).filter((i) => lines[i]?.source === "cash"),
    ];
    for (const i of order) {
      const line = lines[i] as TenderLine;
      const c =
        totalCents === null ? 0 : Math.max(0, Math.min(line.cents, remaining));
      covered[i] = c;
      remaining -= c;
    }
    return covered;
  }, [lines, totalCents]);

  const coveredCents = coverage.reduce((sum, c) => sum + c, 0);
  const dueCents = totalCents === null ? null : totalCents - coveredCents;
  /** Over-tendered cash, which is the teacher's change to hand back.
   *  T255 review: CASH lines only. A card, account or gift card line
   *  whose figure is above what it covers is not change, it is a tender
   *  that no longer fits the total (`lineReason` refuses it); counting it
   *  here put "Change $X from the drawer" on the foot and the done screen
   *  for money nobody handed over. */
  const changeCents = lines.reduce(
    (sum, line, i) =>
      line.source === "cash"
        ? sum + Math.max(0, line.cents - (coverage[i] ?? 0))
        : sum,
    0,
  );

  /**
   * The most a line may be TYPED to. Cash is uncapped (null) -- it is the
   * only source that may exceed what it owes. Card caps at the total;
   * credit caps at the total and the account balance both. A clamped
   * source can never be entered above its cap: the modal clamps every
   * keystroke AND every chip, so no entry above the cap is ever held.
   *
   * With a second line present that line is recomputed as the remainder
   * (see applyPad), so the cap here is the whole total less one cent --
   * the cent that keeps the other line from falling to zero. Removing it
   * with its x is how a split becomes a whole-sale payment.
   */
  const capFor = (source: TenderSource): number | null => {
    if (source === "cash") return null;
    if (totalCents === null) return 0;
    /* T255: a cent for every OTHER part, so none can fall to zero. */
    const room = Math.max(0, totalCents - Math.max(0, lines.length - 1));
    if (source === "credit") {
      /* T94: an authorized overdraft is exactly the cap being lifted. The
       * PIN was entered against the whole remaining due, so the account
       * caps at the total like the card does and the balance stops
       * deciding. Without one the balance is still the ceiling. */
      if (overdraft !== null) return room;
      return spendableCents === null ? 0 : Math.min(room, spendableCents);
    }
    /* T83: a gift card caps at what Mindbody says is on it, exactly as
     * credit caps at the account balance. The server re-reads the
     * balance and refuses more anyway; this is what keeps the keypad
     * from ever holding a figure that would be refused. */
    if (source === "giftcard") {
      return giftCard === null ? 0 : Math.min(room, giftCard.balanceCents);
    }
    /* T93: a typed card caps at the total like the stored card does.
     * There is no balance to cap it against: the processor answers that,
     * at the charge. */
    return room;
  };

  const usedSources = new Set(lines.map((l) => l.source));

  /**
   * T239: whether a tap on `source` REPLACES the automatic credit line
   * rather than joining it. The line is a suggestion nobody made, so the
   * first other source a teacher picks takes its place, the way the
   * roster dialog's "Use the card instead" does, instead of meeting
   * "Nothing left to cover" and having to find the X first. Account
   * itself is "Already in the payment" and opens the line's keypad.
   */
  const replacesAuto = (source: TenderSource): boolean =>
    autoLine !== undefined && source !== "credit";

  /** Why this source cannot ADD a line right now, or null. */
  const addReason = (source: TenderSource, fresh = false): string | null => {
    /* T239: judged as though the automatic line were not there, since a
     * tap would take it off (`replacesAuto`). T241: `fresh` judges it as
     * though NOTHING were on the tender, which is what a student's pick
     * does to it: the pick replaces the tender, it does not join it. */
    /* T259: a credit given at no charge takes no payment at all. */
    if (freeCredit !== null) return "The credit is given at no charge";
    /* T227: the card reader pays a whole, plain sale, and nothing joins
     * it. What it does not take yet is said here, before the tap, in the
     * same words /api/reader/collect would refuse with. */
    if (source === "reader") {
      if (reader.status === null || !reader.status.enabled) return "Card reader is off";
      if (!reader.status.ready) return reader.status.why ?? "Card reader is not ready";
      /* T286: a discount is fine; one that takes the whole sale leaves
       * nothing for a card to pay. A promotion code beside it is the
       * one-discount rule, refused for every tender elsewhere. */
      if (comped) return "The discount covers the whole sale";
      if (armedOverride !== null) return "Not on the card reader yet: an override";
      if (hasCredit) return "Not on the card reader yet: account credit";
      if (hasGiftCard) return "Not on the card reader yet: a gift card";
      if (hasOtherClient) return "Not on the card reader yet: a line for someone else";
      const others = (fresh || replacesAuto(source) ? [] : lines).filter(
        (l) => l.source !== "reader",
      );
      if (others.length > 0) return "The card reader takes the whole sale";
    } else if (!fresh && usedSources.has("reader")) {
      return "The card reader takes the whole sale";
    }
    const replacing = fresh || replacesAuto(source);
    const used: ReadonlySet<TenderSource> = replacing
      ? new Set<TenderSource>()
      : usedSources;
    const lineCount = replacing ? 0 : lines.length;
    const due = replacing ? totalCents : dueCents;
    /* T255: a typed card is the one source a customer can hand over
     * twice; everything else is in the payment at most once. */
    if (used.has(source) && source !== "typedcard") {
      return "Already in the payment";
    }
    /* /api/checkout accepts one method or a split of up to four legs
     * (T255; two before it). Greyed WITH that reason, never hidden. */
    if (lineCount >= MAX_TENDER_LINES) {
      return `${MAX_TENDER_LINES} parts is the maximum`;
    }
    /* T256: account credit is ONE /sale/purchaseaccountcredit call with
     * ONE payment, paid in cash, on the card on file or on a typed card.
     * The route refuses the rest; the tiles say so first. */
    if (hasCredit) {
      if (source === "credit") {
        return "Account credit cannot pay for account credit";
      }
      if (source === "giftcard") {
        return "Account credit is bought with cash or a card";
      }
      if (lineCount >= 1) return "One payment only for account credit";
    }
    /* T241: a card the student typed on the customer screen pays the
     * whole sale (/api/checkout claims it on the single shape only), so
     * nothing joins it. T255's several typed cards are the teacher's own
     * modal's, never the display's. */
    if (!replacing && typedCard?.displayRequestId !== undefined) {
      return "A card from the customer screen pays the whole sale";
    }
    /* T90 review: a split cannot pay a ticket holding a line for
     * another client, and the route refuses one (a split's two legs sum
     * to ONE total, and there is no matrix of legs against carts). The
     * tile says so instead of letting a teacher build a tender that is
     * certain to be refused at the tap. */
    if (hasOtherClient && lineCount >= 1) {
      return "One tender only while a line is for another client";
    }
    /* T95: a gift card is a bearer instrument being SOLD, and each card
     * is its own Mindbody sale. Three things follow, and the tile says
     * each of them rather than letting a teacher build a tender the
     * route will certainly refuse. */
    if (hasGiftCard) {
      if (source === "giftcard") return "A gift card cannot buy a gift card";
      /* T108: account credit is no longer one of them (Pete: "Account
       * credit for gift cards should be allowed."). It falls through to
       * `creditReason` below, which carries the one thing still refused:
       * a balance that does not reach the whole ticket. */
      if (lineCount >= 1) {
        return "One tender only while a gift card is on the ticket";
      }
      if (source === "storedcard" && giftEmptyPart !== undefined) {
        return `A gift card is its own sale, so a ${money(giftEmptyPart)} part would go on the card alone`;
      }
    }
    /* T38: while the ticket shows the browser's estimate the sources
     * stay greyed with the reason. A tender line pre-fills from the due,
     * and the due is null until Mindbody's number lands; a line taken
     * against an estimate would be exactly the stale amount the cart-edit
     * reset exists to prevent. */
    if (total === null) {
      return pricing ? "Pricing with Mindbody..." : "No total to pay yet";
    }
    /* T255: with the total already covered, another part takes its
     * amount from the last one (addLine opens its keypad at $0.00), which
     * is how a third card joins a two-card split. A gift card cannot: its
     * modal is built around what is still due. */
    if (
      due !== null &&
      due <= 0 &&
      (lineCount === 0 || source === "giftcard")
    ) {
      return "Nothing left to cover";
    }
    if (source === "credit") return creditReason;
    /* T93 review (Pete, 2026-09-14: "Allow two charges."): a ticket
     * holding a line for another client is one Mindbody sale PER
     * RECIPIENT, and a typed card pays every one of them, authorized once
     * per cart. It is NOT greyed here; the line under the tender says how
     * many times the card will be charged and for what, and /api/checkout
     * refuses before any charge if a cart comes to nothing. */
    /* T93 allowed one card leg at a time. T255 lifts it on Pete's word
     * ("a purchase should be able to be split between multiple credit
     * cards (including the saved card)"): the stored card and any number
     * of typed cards may share a payment, each its own authorization and
     * each charged exactly what it pays (T238). They still go to Mindbody
     * in ONE call, so a decline on one leaves none of them charged. */
    /* T83: a gift card needs no client and no card on file; what it
     * needs is a number, which the modal asks for. */
    if (source === "storedcard") {
      if (cardReason !== null) return cardReason;
    }
    return null;
  };

  /**
   * Why a line already in the tender cannot be charged, or null. This is
   * T33's methodOffered check, extended to the new model: availability is
   * read off the same reasons the source buttons are greyed by, in the
   * SAME render that enables the Charge button, so the two can never
   * disagree even for the one frame before a disarm effect runs.
   */
  const lineReason = (line: TenderLine, index: number): string | null => {
    if (line.cents <= 0) return "Enter an amount";
    const covered = coverage[index] ?? 0;
    /* A non-cash line whose entered amount is not fully covered means the
     * total moved under it; only cash may exceed its coverage. Unreachable
     * in normal use (every path that changes the total clears the lines),
     * and refused here rather than silently charging a different figure
     * from the one on screen. */
    if (line.source !== "cash" && covered !== line.cents) {
      return "Re-enter the amounts against the current total";
    }
    if (covered <= 0) return "Enter an amount";
    if (line.source === "credit") {
      if (creditReason !== null) return creditReason;
      /* T94: an overdraft authorized for THIS line at THIS amount is what
       * lets the balance be exceeded. The id and the cents are both
       * checked, so a figure changed after the PIN is refused here and
       * the effect below has already dropped the token anyway. */
      /* T108: and never on a ticket holding a gift card. Unreachable as
       * built (a cart edit clears the tender, so the authorization is
       * dropped the moment a card joins the ticket, and `creditReason`
       * above already refuses a short balance there), and checked in the
       * same render that enables the button rather than relied on. */
      if (
        overdraft !== null &&
        overdraft.lineId === line.id &&
        overdraft.cents === line.cents &&
        !hasGiftCard
      ) {
        return null;
      }
      if (balanceCents === null || balanceCents < line.cents) {
        return `Only ${money(balance ?? 0)} on account`;
      }
      return null;
    }
    if (line.source === "giftcard") {
      /* Unreachable in normal use: the effect above drops the line with
       * the card. Refused rather than charged on a number this render
       * does not hold. */
      if (giftCard === null) return "Enter the gift card again";
      if (giftCard.balanceCents < line.cents) {
        return `Only ${money(giftCard.balanceCents / 100)} on the gift card`;
      }
      return null;
    }
    if (line.source === "typedcard") {
      /* Unreachable in normal use: the effect above drops the line with
       * the card. Refused rather than charged on a card this render does
       * not hold. */
      const heldCard = typedCards.get(line.id);
      if (heldCard === undefined) return "Enter the card again";
      /* T241: a card the student typed on the customer screen pays the
       * whole sale; /api/checkout takes it on the single shape only. */
      if (heldCard.displayRequestId !== undefined && lines.length !== 1) {
        return "A card from the customer screen pays the whole sale";
      }
      /* T238: a typed card is charged what it covers, however small,
       * whole sale or one leg. On a T90 ticket it is authorized once per
       * Mindbody cart, and a cart that comes to nothing cannot be a card
       * charge: /api/checkout refuses before any charge, and this says
       * so first, with Mindbody's own figure for that cart. */
      const emptyCart = (priced?.carts ?? []).find(
        (c) => c.grandTotal !== null && Math.round(c.grandTotal * 100) <= 0,
      );
      if (emptyCart !== undefined) {
        const who =
          emptyCart.forClientId === null
            ? client
              ? client.name
              : "this sale"
            : (cart.find((l) => l.forClient?.id === emptyCart.forClientId)
                ?.forClient?.name ?? "another client");
        return `The cart for ${who} comes to ${money(emptyCart.grandTotal ?? 0)}, so the card would be charged nothing for it`;
      }
      return null;
    }
    if (line.source === "storedcard") {
      /* T238: no card floor, whole sale or split leg; the card is
       * charged what it covers. */
      if (cardReason !== null) return cardReason;
      return null;
    }
    return null;
  };

  const lineReasons = lines.map((line, i) => lineReason(line, i));

  /**
   * T93 review (Pete, 2026-09-14: "Allow two charges." and "the tender
   * line ... says plainly how many times the card will be charged and for
   * what"): a typed card on a ticket holding a line for another client is
   * one authorization PER Mindbody cart, so the sentence names the count
   * and every cart's own amount before the tap that charges them.
   *
   * The amounts are MINDBODY's, cart by cart, from /api/price-cart: never
   * a browser estimate, because this sentence is what a teacher reads a
   * card holder their total from. A cart Mindbody has not priced yet
   * leaves the figures out rather than guessing at them.
   */
  const typedCharges = ((): { count: number; words: string } | null => {
    if (!lines.some((l) => l.source === "typedcard")) return null;
    const carts = priced?.carts;
    if (!carts || carts.length < 2) return null;
    const nameFor = (forClientId: string | null): string => {
      if (forClientId === null) return client ? client.name : "this sale";
      const found = cart.find((l) => l.forClient?.id === forClientId);
      return found?.forClient?.name ?? "another client";
    };
    if (carts.some((c) => c.grandTotal === null)) {
      return {
        count: carts.length,
        words: `This card will be charged ${carts.length} times, once for each person on this ticket.`,
      };
    }
    const parts = carts.map(
      (c) => `${money(c.grandTotal ?? 0)} for ${nameFor(c.forClientId)}`,
    );
    return {
      count: carts.length,
      words: `This card will be charged ${carts.length} times: ${parts.join(", ")}.`,
    };
  })();
  const firstLineProblem = lineReasons.find((r) => r !== null) ?? null;

  /* T255: every source once except a typed card, up to four parts. */
  const onceLines = lines.filter((l) => l.source !== "typedcard");
  const tenderValid =
    lines.length > 0 &&
    lines.length <= MAX_TENDER_LINES &&
    new Set(onceLines.map((l) => l.source)).size === onceLines.length &&
    /* T255 review: every non-cash part pays exactly what it covers, and
     * something. lineReason says so in words; this is the gate itself,
     * so a $0.00 take-from part or a figure the total cannot hold never
     * reaches Charge whatever a reason above it returns. */
    lines.every(
      (l, i) =>
        l.source === "cash" || (l.cents > 0 && (coverage[i] ?? 0) === l.cents),
    ) &&
    firstLineProblem === null;

  const chargeable =
    cart.length > 0 &&
    /* T297: never while the card fee is being put on or priced. */
    props.cardFeeWait === null &&
    /* T95 review: never again on a ticket that was partly sold. */
    partialLock === null &&
    !pricing &&
    total !== null &&
    !charging &&
    /* T241 third review: never while an unknown outcome is showing. */
    !outcomeOpen &&
    /* T253: nor while a client on this ticket is held by a charge that
       may have gone through, here or on any iPad. */
    !ticketHeld &&
    /* T43 review: never while the reason dialog is open. The scrim covers
       the Charge button, but a keyboard Tab leaves the dialog and lands on
       it, and Enter there charged the tender the teacher was in the middle
       of replacing with a comp. */
    !reasonOpen &&
    /* T43: a discount charges only with its reason written. The state
       shape already makes an armed discount carry one; this re-checks
       the text in the SAME render that enables the button, so no state
       slip could ever leave a reasonless discount chargeable. T48: and
       only with a teacher and their token behind it, checked the same
       way for the same reason. */
    (comp === null ||
      (comp.teacher.id > 0 &&
        (comp.token.length > 0 || comp.noPin !== undefined) &&
        compValid({ kind: comp.reason.kind, detail: comp.reason.detail }))) &&
    (comped || freeCredit !== null
      ? /* T79: a 100% discount takes no tender; the total is $0. T259:
           nor does a credit given at no charge. */
        lines.length === 0
      : /* Due EXACTLY zero: the lines cover the server's total to the
           cent, no more and no less (cash surplus is change, not
           coverage). */
        dueCents === 0 && tenderValid);

  /** T102: the done screen holds while an unwritten id is on it. T102
   *  review: and so does the PARTIAL screen, for the cards that did sell
   *  before the ticket broke. Those are charged-for bearer instruments
   *  like any others, and the partial is the one outcome where a teacher
   *  is being told something went wrong at the same moment: exactly when
   *  a stray tap is likeliest. */
  const heldGiftIds =
    result?.kind === "paid" || result?.kind === "partial"
      ? result.giftCards
      : [];
  const holdingGiftIds = heldGiftIds.length > 0 && !giftIdsWritten;
  useEffect(() => {
    onHoldChange(holdingGiftIds);
  }, [holdingGiftIds, onHoldChange]);
  /* The hold belongs to ONE result: a new sale arms it again, and a
   * cleared result never leaves the overlay stuck. */
  useEffect(() => {
    if (result?.kind !== "paid" && result?.kind !== "partial") {
      setGiftIdsWritten(false);
    }
  }, [result]);
  useEffect(() => () => onHoldChange(false), [onHoldChange]);

  /**
   * T249: the tab's record of anything here that must not be lost with
   * the Cart screen. `PaymentPanel` unmounts when the overlay closes and
   * the cart does not, so before this a sold-nothing or partial answer
   * (and its lock) was gone on reopen and Finalize took a second payment
   * from the ticket that had already paid. Written at the TAP (doCharge,
   * synchronously, and here) so a reload or an evicted tab during the
   * charge comes back as "the last charge needs checking"; kept while an
   * unknown, sold-nothing or partial outcome waits for its own Understood
   * and while the lock stands; removed on a definite answer (paid,
   * suppressed, refused) and once both are gone. No card data, ever.
   */
  const heldStage: HeldRecord["stage"] = charging
    ? "charging"
    : result?.kind === "ambiguous" ||
        result?.kind === "sold-nothing" ||
        result?.kind === "partial"
      ? result.kind
      : pickHold
        ? "ambiguous"
        : null;
  useEffect(() => {
    if (!outcomeRestored.current) return;
    if (heldStage === null && partialLock === null) {
      heldAt.current = null;
      heldClients.current = [];
      writeHeldRecord(null);
      return;
    }
    const shown =
      result?.kind === "ambiguous" ||
      result?.kind === "sold-nothing" ||
      result?.kind === "partial"
        ? result
        : null;
    writeHeldRecord({
      v: 2,
      at: heldAt.current ?? Date.now(),
      page: PAGE_LOAD_ID,
      requestId: uncertainRequest.current,
      stage: heldStage,
      message: storableSentence(shown?.message ?? null),
      saleId: shown?.kind === "sold-nothing" ? shown.saleId : null,
      summary: storableSentence(
        shown?.kind === "sold-nothing" ? shown.summary : null,
      ),
      basket: shown?.kind === "sold-nothing" ? shown.basket : [],
      giftIdsPending: shown?.kind === "partial" && holdingGiftIds,
      restored:
        shown?.kind === "sold-nothing" || shown?.kind === "partial"
          ? (shown.restored ?? null)
          : null,
      lock: partialLock,
      ticket: partialLock !== null ? ticketPrint(cart) : null,
      clientIds: [
        ...new Set([...heldClients.current, ...ticketClients(client, cart)]),
      ],
      serverHoldIds: ownHoldIds,
    });
  }, [heldStage, result, partialLock, holdingGiftIds, cart, restoreDone, client, ownHoldIds]);
  /* The restore, once per mount, AFTER the writer so the writer skips
   * the mount. A reopen in the same page brings each outcome back as
   * itself; after a reload it says so, and a charge that was still in
   * flight is an unknown outcome, never a clean ticket. The lock comes
   * back only onto the ticket it was about: after a reload the cart is
   * gone, and a new ticket is the honest way on. */
  useEffect(() => {
    try {
      const raw = window.sessionStorage.getItem(UNCERTAIN_KEY);
      if (raw !== null) {
        const saved = JSON.parse(raw) as Partial<Record<keyof HeldRecord, unknown>>;
        uncertainRequest.current =
          typeof saved.requestId === "string" ? saved.requestId : null;
        heldAt.current = typeof saved.at === "number" ? saved.at : Date.now();
        heldClients.current = Array.isArray(saved.clientIds)
          ? saved.clientIds.filter((c): c is string => typeof c === "string")
          : [];
        if (Array.isArray(saved.serverHoldIds)) {
          setOwnHoldIds(
            saved.serverHoldIds.filter((c): c is string => typeof c === "string"),
          );
        }
        const when =
          typeof saved.at === "number"
            ? new Date(saved.at).toLocaleTimeString([], {
                hour: "numeric",
                minute: "2-digit",
              })
            : null;
        const at = when !== null ? ` at ${when}` : "";
        const samePage = saved.page === PAGE_LOAD_ID;
        /* A record from before T249 carries no stage: it was always an
         * unknown outcome. */
        const stage = saved.v === 2 ? saved.stage : "ambiguous";
        const said =
          typeof saved.message === "string" && saved.message.length > 0
            ? saved.message
            : null;
        if (stage === "charging") {
          setResult({
            kind: "ambiguous",
            message: `A charge from this iPad${at} had not answered when ${
              samePage ? "the Cart screen closed" : "the page reloaded"
            }.`,
          });
          setPickHold(true);
        } else if (stage === "ambiguous") {
          setResult({
            kind: "ambiguous",
            message: samePage
              ? (said ?? "")
              : `A charge from this iPad${at} was left with an unknown outcome when the page reloaded.${
                  said !== null ? ` ${said}` : ""
                }`,
          });
          setPickHold(true);
        } else if (stage === "sold-nothing" || stage === "partial") {
          const restored = samePage
            ? typeof saved.restored === "string"
              ? saved.restored
              : null
            : [
                `Recorded${at}, before this page reloaded.`,
                saved.giftIdsPending === true
                  ? "The gift card ids shown then are not kept here: read them in Mindbody."
                  : null,
              ]
                .filter(Boolean)
                .join(" ");
          if (stage === "sold-nothing") {
            setResult({
              kind: "sold-nothing",
              message: said ?? "The payment went through and nothing was sold.",
              saleId: typeof saved.saleId === "string" ? saved.saleId : null,
              basket: basketRows(saved.basket),
              summary: typeof saved.summary === "string" ? saved.summary : null,
              restored,
            });
          } else {
            setResult({
              kind: "partial",
              message: said ?? "Part of this ticket was sold and part was not.",
              giftCards: [],
              restored,
            });
          }
        }
        if (
          typeof saved.lock === "string" &&
          saved.lock.length > 0 &&
          cart.length > 0 &&
          saved.ticket === ticketPrint(cart)
        ) {
          setPartialLock(saved.lock);
        }
      }
    } catch {
      /* Nothing to restore. */
    }
    outcomeRestored.current = true;
    setRestoreDone(true);
    /* Once per mount, on the cart as it stood when the screen opened. */
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---------------- T253: the server's holds on this ticket -----------
   * Read once the restore has run (so this screen's own holds are known
   * and not shown twice), and again whenever the ticket's clients change.
   * A server that does not answer leaves what was last read; the route
   * refuses a held client whatever this screen believes. An outcome on
   * THIS screen whose holds the server no longer has was acknowledged on
   * another iPad, and lets go here too; so does a roster record. */
  const ticketClientKey = [...ticketClients(client, cart)].sort().join(",");
  const loadTicketHolds = useCallback(async () => {
    const ids = ticketClientKey === "" ? [] : ticketClientKey.split(",");
    const own = ownHoldIdsRef.current;
    const askIds = [...new Set([...ids, ...heldClients.current])];
    if (askIds.length === 0) {
      /* Nobody on the ticket and no outcome naming anybody: nothing to
       * ask, and nothing here may be released on a question not asked. */
      setTicketHolds([]);
      setTicketLocal([]);
      return;
    }
    const standing = await fetchServerHolds(askIds);
    if (standing === null) return;
    const isStanding = (id: string) => standing.some((h) => h.id === id);
    let local = readRosterHeld().filter((r) => ids.includes(r.clientId));
    for (const r of local) {
      const sids = r.serverHoldIds ?? [];
      if (r.stage !== "charging" && sids.length > 0 && !sids.some(isStanding)) {
        writeRosterHeld(r.clientId, null);
      }
    }
    local = readRosterHeld().filter((r) => ids.includes(r.clientId));
    setTicketLocal(local);
    setTicketHolds(standing.filter((h) => !own.includes(h.id)));
    if (own.length > 0 && !own.some(isStanding)) {
      /* Acknowledged elsewhere: this screen's outcome is answered. */
      setOwnHoldIds([]);
      setResult((cur) =>
        cur !== null &&
        (cur.kind === "ambiguous" ||
          cur.kind === "sold-nothing" ||
          cur.kind === "partial")
          ? null
          : cur,
      );
    }
  }, [ticketClientKey]);
  useEffect(() => {
    if (!restoreDone) return;
    void loadTicketHolds();
  }, [restoreDone, loadTicketHolds]);

  /** Understood on a hold read from the server: acknowledged there, for
   *  every iPad, then read again. */
  const acknowledgeTicketHold = async (ids: string[], localClient?: string) => {
    if (holdAckBusy) return;
    setHoldAckBusy(true);
    setHoldAckNote(null);
    try {
      let failed = false;
      for (const id of ids) {
        if (!(await acknowledgeServerHold(id))) failed = true;
      }
      if (failed) {
        setHoldAckNote(
          "The server could not record the Understood, so the hold stands. Try again in a moment.",
        );
      }
      if (localClient !== undefined) writeRosterHeld(localClient, null);
      await loadTicketHolds();
    } finally {
      setHoldAckBusy(false);
    }
  };

  /* T253 review (4): on a walk-in ticket, the walk-in notices, read when
   * the ticket becomes a walk-in one and whenever its first line goes on. */
  const walkinTicket = client === null && cart.length > 0;
  const loadWalkinNotes = useCallback(async () => {
    const notes = await fetchWalkinNotices();
    if (notes !== null) setWalkinNotes(notes);
  }, []);
  useEffect(() => {
    if (!walkinTicket) {
      setWalkinNotes([]);
      return;
    }
    void loadWalkinNotes();
  }, [walkinTicket, loadWalkinNotes]);
  const acknowledgeWalkinNote = async (id: string) => {
    if (holdAckBusy) return;
    setHoldAckBusy(true);
    setHoldAckNote(null);
    try {
      if (!(await acknowledgeServerHold(id))) {
        setHoldAckNote(
          "The server could not record the Understood. Try again in a moment.",
        );
      }
      await loadWalkinNotes();
    } finally {
      setHoldAckBusy(false);
    }
  };

  /** Understood on THIS screen's own outcome: the result goes, as it
   *  always did, and the holds it made are acknowledged on the server. */
  const understoodResult = () => {
    const ids = ownHoldIdsRef.current;
    setResult(null);
    setOwnHoldIds([]);
    /* T253 review (7): always read the server again for this ticket's
     * clients, so a hold the answer did not name (an unreadable answer,
     * a dead request) is offered here, in this view, rather than met as
     * a refusal on the next tap. A walk-in ticket reads its notices. */
    void (async () => {
      for (const id of ids) await acknowledgeServerHold(id);
      await loadTicketHolds();
      if (walkinTicket) await loadWalkinNotes();
    })();
  };
  const ticketNameOf = (id: string): string =>
    client !== null && client.id === id
      ? client.name
      : (cart.find((l) => l.forClient?.id === id)?.forClient?.name ??
        "this client");

  /**
   * T249: why the Cart screen may not be closed right now, reported up
   * so SaleScreen's close, its Escape and the nav bar's Sign-in refuse
   * with the sentence. An outcome that may have moved money waits for
   * its own Understood; a part-sold ticket waits to be emptied. The
   * nav bar's Cart stays live, because it is how a teacher reaches
   * Empty cart, and this panel stays mounted behind it. `result` says
   * whether the reason is on this panel (the shelf offers a way to it).
   */
  const leaveHold: { why: string; result: boolean } | null = outcomeOpen
    ? {
        why: "The last charge needs checking first. Tap Understood on it when you have.",
        result: true,
      }
    : result?.kind === "sold-nothing"
      ? {
          why: "This ticket took a payment and sold nothing. Read what happened and tap Understood.",
          result: true,
        }
      : result?.kind === "partial"
        ? {
            why: "Part of this ticket was sold. Read what happened and tap Understood.",
            result: true,
          }
        : partialLock !== null
          ? {
              why: "This ticket cannot be charged again. Empty the cart before leaving the Cart screen.",
              result: false,
            }
          : null;
  const leaveHoldKey =
    leaveHold === null ? "" : `${leaveHold.result ? "r" : "l"}:${leaveHold.why}`;
  const { onLeaveHold } = props;
  useEffect(() => {
    onLeaveHold(
      leaveHoldKey === ""
        ? null
        : { why: leaveHoldKey.slice(2), result: leaveHoldKey.startsWith("r") },
    );
  }, [leaveHoldKey, onLeaveHold]);
  useEffect(() => () => onLeaveHold(null), [onLeaveHold]);
  /**
   * T95: the one thing a teacher MUST take off this screen. The card
   * Mindbody sold is blank card stock in their hand, and this id is what
   * ties the two together, so it is the largest thing here after the
   * total. The id is a bearer secret everywhere else (the sale history
   * does not carry it, and nothing answers with it); this screen and the
   * emailed receipt are the two places it is meant to be READ. T109: the
   * dev drawer shows it too, on Pete's call, which is a place to debug
   * from rather than a place to read it off.
   *
   * T102: and the screen holds until the confirmation is tapped. One tap
   * for the whole sale, however many cards are on it; Done, Escape and
   * the nav bar do nothing until then. T102 review: one function,
   * because the PARTIAL outcome shows the same ids under the same hold.
   */
  const giftIdBlock = (cards: { value: number; barcodeId: string }[]) =>
    cards.length === 0 ? null : (
      <div className="pay-done-gifts">
        {cards.map((c) => (
          <div className="pay-done-gift" key={c.barcodeId}>
            <span className="pay-done-gift-label">
              Write this on the {money(c.value)} card
            </span>
            <span className="pay-done-gift-id">{c.barcodeId}</span>
          </div>
        ))}
        {holdingGiftIds ? (
          <button
            className="pay-done-gift-ack"
            onClick={() => setGiftIdsWritten(true)}
          >
            {cards.length === 1
              ? "Written on the card"
              : "Written on the cards"}
          </button>
        ) : null}
      </div>
    );

  const sourceLabel = (s: TenderSource) =>
    s === "storedcard"
      ? "Card"
      : s === "typedcard"
        ? "Card (typed)"
        : s === "credit"
          ? "Account"
          : s === "giftcard"
            ? "Gift card"
            : s === "reader"
              ? "Card reader"
              : "Cash";

  /** The tender row's name. A gift card wears its last four, which is
   *  the only part of the number that ever reaches a screen (T83). */
  const lineName = (line: TenderLine) =>
    line.source === "giftcard" && giftCard !== null
      ? `Gift card ...${giftCard.lastFour}`
      : /* T93: the typed card wears its last four for the same reason: it
           is the only part of the number that ever reaches a screen. */
        line.source === "typedcard" && typedCards.has(line.id)
        ? typedCards.get(line.id)?.displayRequestId !== undefined
          ? `Card from the customer screen ending ${typedCards.get(line.id)?.lastFour ?? ""}`
          : `Card (typed) ending ${typedCards.get(line.id)?.lastFour ?? ""}`
        : sourceLabel(line.source);

  /** One leg of a split, as the Charge button restates it. The cash leg
   *  reads "collect $X cash": the leg amount IS what is collected. */
  const legLabel = (s: TenderSource, usd: number) =>
    s === "storedcard"
      ? `${money(usd)} card`
      : s === "typedcard"
        ? `${money(usd)} typed card`
        : s === "credit"
          ? `${money(usd)} from account`
          : s === "giftcard"
            ? `${money(usd)} gift card`
            : `collect ${money(usd)} cash`;

  const soleLine = lines.length === 1 ? lines[0] : undefined;
  /** The cash line, if one is in the payment: the Cash tile reopens its
   *  keypad (T39.7). */
  const cashLine = lines.find((l) => l.source === "cash");
  /** T94: the account line, if one is in the payment. The Account tile
   *  reopens its keypad, which is Pete's second way into the overdraft
   *  ("by clicking the Account button again after all its credit is
   *  used"). */
  const creditLine = lines.find((l) => l.source === "credit");

  /** T79: what a comp puts on the studio, the pre-tax subtotal (tax on
   *  $0 is $0): the figure the Comp button and the done screen carry,
   *  since Mindbody's discounted total is $0.00 and says nothing. */
  const compAmount = ticketSubtotalCents / 100;

  const chargeLabel = freeCredit !== null
    ? `Give ${money(freeCredit.cents / 100)} credit`
    : comped
    ? total === null
      ? "Charge"
      : `Comp ${money(compAmount)}`
    : total === null
      ? "Charge"
      : lines.length === 2
        ? `Charge ${legLabel(
            (lines[0] as TenderLine).source,
            (coverage[0] ?? 0) / 100,
          )} + ${legLabel(
            (lines[1] as TenderLine).source,
            (coverage[1] ?? 0) / 100,
          )}`
        : /* T255: three or four parts do not fit the button as words;
             each part's figure is on its own row right above it. */
          lines.length > 2
          ? `Charge ${money(total)} in ${lines.length} parts`
        : soleLine === undefined
          ? "Charge"
          : soleLine.source === "cash"
            ? `Record ${money(total)} cash`
            : `Charge ${money(total)}`;

  /**
   * T240: the tender as the charge describes it, in the two shapes
   * /api/checkout accepts (`method`, or `split.legs` of method and
   * amount), WITHOUT any card or gift card number. It rides in the
   * approval cart because the approval now names the tender and the
   * server binds it (src/lib/cartsha.ts); doCharge sends the same
   * methods and the same leg amounts, with the numbers beside them.
   */
  const tenderShape = ():
    | { method: string }
    | { split: { legs: { method: string; amount: number }[] } }
    | null =>
    comped
      ? { method: "comp" }
      : /* T255: every leg of a split of up to four, so a leg whose
           amount moves after the approval is refused, nothing charged. */
        lines.length >= 2
        ? {
            split: {
              legs: lines.map((line, i) => ({
                method: line.source,
                amount: (coverage[i] ?? 0) / 100,
              })),
            },
          }
        : soleLine !== undefined
          ? { method: soleLine.source }
          : null;

  /**
   * T240 (Pete: "we should always list the payment method on the custmer
   * ipad"): the tender in the customer screen's words, for the live
   * mirror, the approval and the summary alike. One line that covers the
   * whole total is its word alone; anything else (a split, or one line
   * that does not cover the ticket yet) carries what each line covers.
   * While Mindbody is repricing there is no total to cover, so the words
   * go alone rather than beside a $0.00 nobody chose. A full comp is
   * "No charge". Null with no tender on the ticket.
   */
  const displayTenders: TicketTender[] | null = comped || freeCredit !== null
    ? [{ word: "No charge" }]
    : lines.length === 0
      ? null
      : lines.flatMap((line, i): TicketTender[] => {
          const word = tenderWord(line.source);
          if (word === null) return [];
          const covers = coverage[i] ?? 0;
          return totalCents === null ||
            (lines.length === 1 && covers >= totalCents)
            ? [{ word }]
            : [{ word, amount: covers / 100 }];
        });
  /* Reported up for the live mirror, which SaleScreen builds. Keyed by
   * its text so a re-render with the same tender sends nothing. */
  const displayTendersKey =
    displayTenders === null ? "" : JSON.stringify(displayTenders);
  const { onTenderChange, onReaderNote } = props;
  useEffect(() => {
    onTenderChange(
      displayTendersKey === ""
        ? null
        : (JSON.parse(displayTendersKey) as TicketTender[]),
    );
  }, [displayTendersKey, onTenderChange]);
  /* T289: a new tender (or none) takes a decline off the customer screen. */
  useEffect(() => {
    onReaderNote(null);
  }, [displayTendersKey, onReaderNote]);
  /* T240: the tender moving under an outstanding approval ends it, the
   * way a cart edit does: the student is reading a payment method that
   * is no longer the one that would be charged. The controls are locked
   * while one is pending, so this is the backstop for a line that moves
   * by itself (the credit-visibility filter, a reset). A no-op when
   * nothing is outstanding. */
  useEffect(() => {
    /* T241: except when a student's pick moved it under a live wait:
     * that approval is asked again in place, just below. */
    if (pickReask.current) return;
    approvalAbandon(
      "The payment changed. Charge again to ask the customer.",
    );
  }, [displayTendersKey, approvalAbandon]);

  /* ------------- T241: the student chooses how to pay -------------- */

  /**
   * The ways to pay the student may switch to on the customer iPad: the
   * sources this screen would accept for the WHOLE total on a fresh
   * tender (`addReason(source, true)`, the very rule the tiles are greyed
   * by), less the one already chosen, in the display's fixed order.
   * Offered only on a single-method tender that Mindbody has priced
   * above zero, never under a comp, and never once the charge has begun
   * or the sale has resolved: the offer is withdrawn from the live
   * mirror as soon as Finalize charges, so the server refuses a pick
   * from then on. The account is offered only when the balance this
   * ticket read back covers all of it (Pete: show the balance), and
   * never on a figure being re-read (T240's fix 1). A walk-in is the
   * house client's, so `client === null` offers neither the account nor
   * a card on file.
   */
  /* N1: the hold lifts once the teacher has dismissed the result. Third
   * review: ONLY then, by that result's own Understood or OK, never by a
   * tender edit or a ticket starting over. */
  useEffect(() => {
    if (result === null) setPickHold(false);
  }, [result]);
  const choicesFrozen =
    outcomeOpen ||
    charging ||
    partialLock !== null ||
    (result !== null &&
      result.kind !== "error" &&
      result.kind !== "suppressed") ||
    comped ||
    /* T259: nothing to pay, so nothing to choose. */
    freeCredit !== null ||
    /* A split shows no Change; one method or none yet (T241 review: a
     * card let go of leaves none, and the student may choose again). */
    lines.length > 1 ||
    totalCents === null ||
    totalCents <= 0;
  const currentSource = lines.length === 1 ? lines[0]?.source : undefined;
  /* T291 (Pete, 2026-11-23: "let's do away with the customer choosing
   * the payment method"). The student is offered no way to pay on the
   * customer screen: no Change, no "How would you like to pay?", and so
   * no "A different card" either. T241's machinery stays, so turning it
   * back on is this one constant; with no offer stored, the server
   * refuses any pick (`/api/display/choose`, `/api/display/card`). */
  const STUDENT_CHOOSES_TENDER = false;
  const displayChoices: TenderOffer[] | null = !STUDENT_CHOOSES_TENDER || choicesFrozen
    ? null
    : TENDER_CHOICES.flatMap((choice): TenderOffer[] => {
        /* T241 review: a different card stays on offer while a typed
         * card is the tender, so a student whose card was let go of
         * (or who wants another) can always enter one again. */
        if (choice === currentSource && choice !== "typedcard") return [];
        if (choice === "credit") {
          if (
            client === null ||
            balanceSettling ||
            autoBalance === null ||
            autoBalanceCents === null ||
            totalCents === null ||
            autoBalanceCents < totalCents ||
            addReason("credit", true) !== null
          ) {
            return [];
          }
          return [{ choice, available: autoBalance }];
        }
        if (addReason(choice, true) !== null) return [];
        if (choice === "typedcard") {
          return [{ choice, keep: clientId !== null && !hasOtherClient }];
        }
        return [{ choice }];
      });
  const displayChoicesKey =
    displayChoices === null || displayChoices.length === 0
      ? ""
      : JSON.stringify(displayChoices);
  const { onChoicesChange } = props;
  useEffect(() => {
    onChoicesChange(
      displayChoicesKey === ""
        ? null
        : (JSON.parse(displayChoicesKey) as TenderOffer[]),
    );
  }, [displayChoicesKey, onChoicesChange]);

  /**
   * A pick, applied to THIS screen's tender. It never charges, and it is
   * refused with nothing changed while a charge is in flight or once the
   * sale has resolved. It counts as the tender being chosen (T239's
   * automatic line never moves it back), and the teacher can change it
   * afterwards exactly as today.
   *
   * - Account balance, Card on file: one line for the whole total, ready
   *   for Finalize. Under a live approval the approval is asked again in
   *   place with the new tender (T240 binds it), and the student's next
   *   tap is Approve on that.
   * - Cash: one cash line for the whole total, and the cash keypad opens
   *   for what is handed over. Gift card: the gift card entry opens. Both
   *   need the teacher's hands first, so an outstanding approval ENDS and
   *   Finalize asks again once the tender is there.
   * - A different card: the student typed it on the display; the server
   *   holds it and this screen holds its last four and the request id.
   *   Ready for Finalize, and asked again in place like the first two.
   */
  const applyPick = (pick: TenderPick): string | null => {
    if (inFlight.current || charging) {
      return "The sale is already being charged.";
    }
    if (
      result !== null &&
      result.kind !== "error" &&
      result.kind !== "suppressed"
    ) {
      return "This sale is already done.";
    }
    if (partialLock !== null) return "Part of this ticket is already sold.";
    if (outcomeOpen) return "The last charge needs checking first.";
    if (comped) return "The sale is comped.";
    if (totalCents === null || totalCents <= 0) {
      return "The ticket is still being priced.";
    }
    const choice = pick.choice;
    if (choice === "credit") {
      if (
        balanceSettling ||
        autoBalanceCents === null ||
        autoBalanceCents < totalCents ||
        addReason("credit", true) !== null
      ) {
        return "The account balance does not cover it.";
      }
    } else {
      const why = addReason(choice, true);
      if (why !== null) return `${why}.`;
    }
    if (choice === "typedcard" && pick.lastFour === undefined) {
      return "The card did not arrive.";
    }
    /* An outstanding approval: asked again in place where the tender is
     * ready, ended where the teacher has something to enter first. */
    const held = approvalFlow.approval;
    const waiting =
      held?.stage === "waiting" ||
      (held?.stage === "pin" && held.resume !== undefined);
    const needsEntry = choice === "cash" || choice === "giftcard";
    if (approvalFlow.pending) {
      if (waiting && !needsEntry) {
        pickReask.current = true;
        setReaskNonce((n) => n + 1);
      } else {
        approvalFlow.cancel();
      }
    }
    dismissPad();
    dismissGift();
    dismissCardEntry();
    setCompCleared(false);
    clearStaleResult();
    touchTender();
    if (choice === "giftcard") {
      setLines([]);
      setGift({
        step: "number",
        number: "",
        balanceCents: null,
        checking: false,
        error: null,
        entry: "",
      });
      onModalChange(true);
      return null;
    }
    const id = nextLineId.current++;
    setLines([{ id, source: choice, cents: totalCents }]);
    /* T255: the pick replaced the tender, so the held cards go with it
     * and the student's card is the only one. */
    setTypedCards(
      choice === "typedcard"
        ? new Map([
            [
              id,
              {
                card: null,
                lastFour: pick.lastFour ?? "",
                displayRequestId: pick.requestId,
                keep: pick.keep === true,
              },
            ],
          ])
        : new Map(),
    );
    if (choice === "cash") {
      /* openPad's own body, without its tenderHeld guard: the approval
       * this pick ended is still `pending` until the next render. */
      setPadFor(id);
      setEntry("");
      setOdStep("off");
      odEntryRef.current = "";
      setOdEntry("");
      setOdMsg(null);
      onModalChange(true);
    }
    return null;
  };
  const tenderPick = useTenderPick({
    owns: (requestId) =>
      requestId === props.mirrorRequestId() ||
      requestId === approvalFlow.requestId(),
    firstName: displayFirstName(client?.name ?? null),
    /* Second review (F): a card pick refused here is released by
       request id inside the hook, as is one for a ticket this screen no
       longer owns (third review). */
    apply: applyPick,
  });
  pickReceive.current = tenderPick.receive;
  props.pickInbox.current = tenderPick.receive;
  /* An approval taken down lets go of a card the student typed on it
   * (the hub drops it with the scene), so the line goes with it and the
   * teacher is told why. */
  sceneGone.current = (requestId: string) => {
    if (typedCard?.displayRequestId !== requestId) return;
    setLines((cur) => cur.filter((l) => l.source !== "typedcard"));
    tenderPick.say(
      "The card from the customer screen was let go with the approval. Ask them to enter it again.",
    );
  };
  const askAgain = approvalFlow.askAgain;
  useEffect(() => {
    if (reaskNonce === 0) return;
    pickReask.current = false;
    askAgain();
  }, [reaskNonce, askAgain]);

  /* A student's card leaves the server's memory when it leaves this
   * tender, for whatever reason (the X, a cart edit, a client change, a
   * new ticket), rather than waiting out its 30 minutes. */
  const heldDisplayCard = typedCard?.displayRequestId ?? null;
  useEffect(() => {
    if (heldDisplayCard === null) return;
    return () => {
      void fetch("/api/display/card/release", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ requestId: heldDisplayCard }),
      }).catch(() => undefined);
    };
  }, [heldDisplayCard]);

  /**
   * T203: the cart, in exactly the shape both /api/display/present and
   * /api/checkout hash. Built in ONE place on purpose: the approval is
   * only worth anything if the ticket the customer approved and the
   * ticket that is charged hash to the same value, and two builders
   * would drift. The extra fields the charge sends (an item's name for a
   * comp receipt, the recipient's name for T90's sentence) are not in
   * the hash, so they are free to differ.
   */
  const approvalCart = () => ({
    items: saleLines.map((line) => ({
      type: line.item.type,
      metadataId: line.item.id,
      quantity: line.quantity,
      price: line.item.price,
      ...(line.forClient ? { forClientId: line.forClient.id } : {}),
    })),
    ...(hasGiftCard
      ? {
          giftCards: giftCardLines.map((line) => ({
            productId: Number(line.item.id),
            quantity: line.quantity,
            ...((line.item as GiftCardItem).editable
              ? { amount: line.item.price }
              : {}),
          })),
        }
      : {}),
    ...(clientId ? { clientId } : {}),
    /* T256: the credit amount is in the hash, so an approval binds to it. */
    ...(hasCredit ? { accountCredit: { amount: creditTotal } } : {}),
    ...(comp !== null ? { discount: comp.discount } : {}),
    /* T220: in the hash, so an approval binds to the coded ticket. */
    ...(promotionCode !== null ? { promotionCode } : {}),
    /* T240: and the tender, which the approval now names. */
    ...(tenderShape() ?? {}),
  });

  const doCharge = async (approved?: {
    /** T203: the display approval this charge is riding on, or the PIN
     *  token that stood in for it. Exactly one, and only when the
     *  setting is on; the route ignores both when it is off. */
    id?: string;
    token?: string;
  }) => {
    /* Single flight: the ref refuses a second tap even in the same
     * render tick, and the button is disabled for every later one. */
    if (inFlight.current || !chargeable) return;
    /**
     * The one payment instruction this tap sends, in the two shapes
     * /api/checkout has always accepted and which T35 does not touch:
     * one line is `{ method, cashTendered? }`, two lines are
     * `{ split: { legs } }`. A cash leg sends what it COVERS, never the
     * over-tendered figure; the tendered figure rides as `cashTendered`
     * on a single-line sale only (the route refuses it beside a split,
     * where a leg's amount already IS what is collected).
     */
    const legs = lines.map((line, i) => ({
      method: line.source,
      amount: (coverage[i] ?? 0) / 100,
      /* T83: the gift card's number rides its own leg and nothing
       * else's; the route refuses a number on any other method. */
      ...(line.source === "giftcard" && giftCard !== null
        ? { number: giftCard.number }
        : {}),
      /* T93: the typed card rides its own leg and nothing else's; the
       * route refuses a typedCard on any other method. */
      ...(line.source === "typedcard" && typedCards.get(line.id)?.card != null
        ? { typedCard: typedCards.get(line.id)?.card }
        : {}),
    }));
    /* T255: each leg's own last four, for the done screen's sentence. */
    const legFoursAtTap = lines.map((line) =>
      line.source === "typedcard"
        ? (typedCards.get(line.id)?.lastFour ?? null)
        : null,
    );
    /* T43: a comp carries its reason (the route refuses a comp without
     * one, and a reason on any other method). The reason never reaches
     * Mindbody, whose checkout request has no notes field; the route
     * records it in comp_receipts and the server log. */
    /* T255: the card held for THE sole line, never another line's. */
    const soleTyped =
      soleLine === undefined ? undefined : typedCards.get(soleLine.id);
    const tender = freeCredit !== null
      ? /* T259: a credit given at no charge sends no tender at all. */
        {}
      : comped
      ? /* T79: a 100% discount pays nothing: method comp, no tender. */
        { method: "comp" as const }
      : legs.length >= 2
        ? { split: { legs } }
        : soleLine !== undefined && legs[0] !== undefined
          ? {
              method: soleLine.source,
              ...(soleLine.source === "cash"
                ? { cashTendered: soleLine.cents / 100 }
                : {}),
              /* T83: the whole-sale gift card shape. */
              ...(soleLine.source === "giftcard" && giftCard !== null
                ? { giftCard: { number: giftCard.number } }
                : {}),
              /* T93: and the whole-sale typed card shape. */
              ...(soleLine.source === "typedcard" && soleTyped !== undefined
                ? soleTyped.displayRequestId !== undefined
                  ? /* T241: the student's card is the SERVER's; only the
                       request it is held on travels. */
                    {
                      displayCard: {
                        requestId: soleTyped.displayRequestId,
                        /* T241 review: the card is claimable only from the
                           tab whose ticket it was typed on. */
                        presenter: presenterId(),
                        /* Second review (F): and only if it is the card
                           this line names. */
                        lastFour: soleTyped.lastFour,
                      },
                    }
                  : soleTyped.card !== null
                    ? { typedCard: soleTyped.card }
                    : {}
                : {}),
            }
          : null;
    if (tender === null) return;
    /* T79: the discount rides with any tender. T45: the reason as data.
     * T48: the token names who is discounting; the route refuses a
     * discount without a valid one before any Mindbody call. The
     * per-line spread is NOT sent: the route recomputes it. */
    /* T94: an authorized overdraft rides as its OWN token, beside a
     * discount's rather than instead of it: each is one-shot and spent
     * once by the route, and one token cannot answer for two
     * authorizations. Sent only when the account line is still the
     * figure that was authorized; the route re-reads the balance and
     * refuses the charge outright without a valid token. */
    const overdraftField =
      overdraft !== null &&
      creditLine !== undefined &&
      overdraft.lineId === creditLine.id &&
      overdraft.cents === creditLine.cents
        ? { overdraftToken: overdraft.token }
        : {};
    const payment =
      comp !== null
        ? {
            ...tender,
            ...overdraftField,
            discount: comp.discount,
            compReason: comp.reason,
            ...(comp.noPin ? {} : { teacherToken: comp.token }),
          }
        : { ...tender, ...overdraftField };
    const isSplit = "split" in payment;
    /* For the done block (T39.7); the cart is gone by the time it renders. */
    const itemCount = itemCountOf(cart);
    const changeAtTap = changeCents;
    /* T53: the address the receipt was asked for, captured at the tap
     * like the count: the lookup may refetch before the done block
     * renders. */
    const receiptEmailAtTap = sendEmail ? receipt.email : null;
    /* T83: the last four for the done screen, captured at the tap: the
     * held card goes with the tender the moment the sale lands. */
    const giftLastFourAtTap = giftCard?.lastFour ?? null;
    /* T93: the same, for the typed card, and whether "keep on file" was
     * asked for: the held card goes with the tender the moment the sale
     * lands, and the done block needs both after it has. */
    /* T255: with several typed cards, the one being kept when one is,
     * else the first; each leg's own four is in legFoursAtTap. */
    const keptTyped =
      [...typedCards.values()].find((t) => t.keep) ?? typedCard;
    const typedLastFourAtTap = keptTyped?.lastFour ?? null;
    const typedKeepAtTap = keptTyped?.keep === true;
    /* T201: the ticket as it stands at the tap, for the customer
     * display's summary. Built here for the same reason the count and
     * the receipt address are: the cart is cleared in the commit the
     * sale lands in, and a summary built after it would be empty. */
    /* The tender in WORDS, which is all a student's screen ever learns
     * about how a sale was paid. Since T240 that is the word alone
     * ("Card", "Account balance"), with each leg's amount on a split:
     * no card's last four, and nothing at all of a gift card's number. */
    const displaySummaryAtTap = displayTicketPayload({
      mode: "summary",
      cart,
      priced,
      pricing: false,
      clientName: client?.name ?? null,
      giftCardsCharged,
      giftDiscountOff: roundToCents(armedParts.giftCents / 100),
      tenders: displayTenders,
    });
    /* The request this tap sends, built once: T227's card reader holds
     * EXACTLY this ticket (its cart sha is computed over it on both
     * routes), and the checkout then sells it. */
    const requestBody: Record<string, unknown> = {
      /* T241 third review: this tab, so a PIN-approved charge takes
         down only this tab's own approval. */
      presenter: presenterId(),
      items: saleLines.map((line) => ({
        type: line.item.type,
        metadataId: line.item.id,
        quantity: line.quantity,
        price: line.item.price,
        taxExempt: line.item.taxExempt,
        taxRate: line.item.taxRate,
        /* T43: on a comp only, the item's name rides along for the
         * comp receipt's record of what was given away. T90 sends it
         * on any ticket holding a line for another client too: the
         * route's partial-outcome sentence names the item and the
         * person. Never forwarded; Mindbody's cart takes ids. */
        ...(comp !== null || hasOtherClient ? { name: line.item.name } : {}),
        /* T90: this line's own Mindbody sale, under this client. */
        ...(line.forClient
          ? {
              forClientId: line.forClient.id,
              forClientName: line.forClient.name,
            }
          : {}),
      })),
      /* T95: the gift cards, beside the cart and never inside it.
         The product id and how many, and nothing else: the route
         re-reads the live product for the value and the price, and
         generates each card's id itself. */
      ...(hasGiftCard
        ? {
            giftCards: giftCardLines.map((line) => ({
              productId: Number(line.item.id),
              quantity: line.quantity,
              /* T96: the amount, and only for the editable product:
                 Mindbody has no other way of being told what a
                 custom card is worth. The route refuses an amount on
                 a fixed product and requires one here. */
              ...((line.item as GiftCardItem).editable
                ? { amount: line.item.price }
                : {}),
            })),
          }
        : {}),
      ...(clientId ? { clientId } : {}),
      /* T256: account credit, the whole of a credit ticket. The amount
         is the teacher's keypad figure; the route rehearses it with
         `Test: true` and asserts what Mindbody would charge. */
      ...(freeCredit !== null
        ? /* T259: given at no charge, on the teacher's `credit`
             PIN token and their reason. */
          {
            accountCredit: {
              amount: freeCredit.cents / 100,
              noCharge: { token: freeCredit.token, reason: freeCredit.reason },
            },
          }
        : hasCredit
          ? { accountCredit: { amount: creditTotal } }
          : {}),
      /* T112: the override's authorization, whichever of its two
         things it is. The route verifies the token, spends it once,
         runs the rehearsal under this teacher's own login for an
         attempt, computes a substitution's discount itself from the
         live catalog, and files the record. Nothing here sets a
         price or skips a rail. */
      ...(armedOverride !== null
        ? { override: overrideEnvelope(armedOverride) }
        : {}),
      /* T220: the code the pricing applied. The route rehearses WITH
         it and charges Mindbody's rehearsed total, so the figure on
         the ticket and the charge are the same Mindbody answer. */
      ...(promotionCode !== null ? { promotionCode } : {}),
      /* T90: display only, for the route's per-cart sentence; every
         decision there is made on the id. */
      ...((hasOtherClient || hasCredit) && client ? { clientName: client.name } : {}),
      /* T203: the customer's approval, or the PIN that stood in for
         it. The server checks the setting itself and refuses a
         charge that carries neither; with the setting off it reads
         neither field, so a stale dialog state cannot refuse a
         sale. */
      ...(approved?.id ? { displayApprovalId: approved.id } : {}),
      ...(approved?.token
        ? { approvalOverride: { token: approved.token } }
        : {}),
      ...payment,
      /* T53: the toggle, as this render read it. The route ignores
       * it for the house client and for a comp anyway. */
      sendEmail,
    };
    /* T227: the Square Terminal. The card is HELD on the reader first
     * (nothing taken), with the panel up and Cancel live; only an
     * approved hold goes on to /api/checkout, which sells in Mindbody and
     * then takes the money. A reader that ends without approval charged
     * nothing, so it is a plain refusal here, with nothing held. */
    if (soleLine?.source === "reader" && !comped && freeCredit === null) {
      if (inFlight.current) return;
      inFlight.current = true;
      setCharging(true);
      onBusyChange(true);
      setResult(null);
      /* T296: the Terminal is asked for the card from here, so this is
       * when the customer screen says to tap. */
      onReaderNote("waiting");
      const held = await reader.hold(requestBody, newIdempotencyKey());
      /* Approved, declined or ended: the tap line goes either way. */
      onReaderNote(held.ok ? null : held.declined === true ? "declined" : null);
      if (!held.ok) {
        /* T289: a decline stays on the customer screen until the tender
         * changes or the next attempt starts (set just above). */
        inFlight.current = false;
        setCharging(false);
        onBusyChange(false);
        setResult(
          held.unknown
            ? { kind: "ambiguous", message: held.message }
            : { kind: "error", message: held.message },
        );
        return;
      }
      requestBody["reader"] = { attemptId: held.attemptId };
      readerCardAtTap.current = held.lastFour
        ? `${held.cardBrand ? `${held.cardBrand.charAt(0)}${held.cardBrand.slice(1).toLowerCase()} ` : ""}ending ${held.lastFour}`
        : null;
    }
    /* T249: the record goes down at the TAP, before anything is sent, so
     * a reload or an evicted tab from here until a definite answer comes
     * back as a charge that needs checking. The writer effect keeps it
     * from the next render on; this is the moment before that render. */
    heldAt.current = Date.now();
    /* T253 review: seeded with THIS ticket's clients at the tap and never
     * shrunk until the record is gone, so detaching or switching the
     * client after an outcome cannot unname the student it was about. */
    heldClients.current = ticketClients(client, cart);
    setOwnHoldIds([]);
    uncertainRequest.current = typedCard?.displayRequestId ?? null;
    if (outcomeRestored.current) {
      writeHeldRecord({
        v: 2,
        at: heldAt.current,
        page: PAGE_LOAD_ID,
        requestId: uncertainRequest.current,
        stage: "charging",
        message: null,
        saleId: null,
        summary: null,
        basket: [],
        giftIdsPending: false,
        restored: null,
        lock: null,
        ticket: null,
        clientIds: ticketClients(client, cart),
        serverHoldIds: [],
      });
    }
    inFlight.current = true;
    setCharging(true);
    onBusyChange(true);
    setResult(null);
    /* T113: ONE key for THIS tap, minted here and nowhere else. Every
     * transport-level retry of the fetch below carries it unchanged, so
     * the server can tell that retry from a second tap, which mints its
     * own. The single flight above still refuses a second tap while this
     * one runs; the key is what protects the request the browser no
     * longer controls. */
    const idemKey = newIdempotencyKey();
    try {
      const res = await fetch("/api/checkout", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          [IDEMPOTENCY_HEADER]: idemKey,
        },
        body: JSON.stringify(requestBody),
      });
      let body: any = null;
      try {
        body = await res.json();
      } catch {
        /* fall through to the status-code handling below */
      }
      /* T253: the holds this answer made on the server, which this
       * outcome's Understood acknowledges for every iPad. */
      const madeHolds = holdIdsFrom(body);
      if (madeHolds.length > 0) setOwnHoldIds(madeHolds);
      /* Any answer carrying the live balance refreshes the credit gate:
       * a method-stage refusal ("credit covers this") and the split
       * failure both name the number the next decision must be made on. */
      if (typeof body?.creditBalance === "number") {
        setFreshBalanceReport({
          clientId,
          balance: body.creditBalance,
          at: performance.now(),
        });
      }
      /* T49: whatever the outcome, a dead staff token is reported up. */
      if (body?.staffSessionEnded === true) onStaffSessionEnded();
      /* T241 review: the student's card is gone from the server (it was
       * let go of, or this attempt spent it without a sale), so the line
       * naming it comes off, the student can enter it again ("A different
       * card" stays offered), and the teacher is told in one sentence. */
      /* T241 second review (N1): "enter it again" ONLY after a DEFINITE
       * outcome that charged nothing: the server refused the card itself
       * (409 `displaycard`, every case but another checkout holding it),
       * a 4xx refusal that spent it, or a whole-ticket suppression. Never
       * beside an outcome that may have moved money (no readable answer,
       * a 5xx, ambiguous, sold-nothing, partial, or a part-suppressed
       * T90 ticket): there the line comes off without a word, the result
       * block says what is known, and no way to pay is offered until the
       * teacher has dealt with it (`choicesFrozen` holds while that
       * result stands), because a second charge after an unknown outcome
       * is the thing this app never invites. */
      if (typedCard?.displayRequestId !== undefined) {
        /* Third review: a claim refused because the card was already
         * SPENT by an earlier attempt, or is being charged right now, is
         * an unknown outcome too, never "nothing was charged". */
        const cardBusy =
          res.status === 409 &&
          body?.reason === "displaycard" &&
          (body?.card === "spent" || body?.card === "charging");
        const uncertain =
          cardBusy ||
          body === null ||
          res.status >= 500 ||
          body?.ambiguous === true ||
          body?.soldNothing === true ||
          body?.partial === true ||
          (body?.suppressed && typeof body?.summary === "string");
        const refusedCard =
          res.status === 409 && body?.reason === "displaycard" && !cardBusy;
        const definite =
          !uncertain &&
          (refusedCard ||
            (body?.displayCardSpent === true &&
              ((res.status >= 400 && res.status < 500) ||
                (res.ok && body?.suppressed))));
        if (definite) {
          setLines((cur) => cur.filter((l) => l.source !== "typedcard"));
          tenderPick.say(
            refusedCard && typeof body?.error === "string"
              ? body.error
              : "The customer's card is no longer held. Ask them to enter it again.",
          );
        } else if (uncertain) {
          holdForUncertain(typedCard.displayRequestId);
          if (cardBusy) {
            /* The route's own sentence says what is known; it is shown
             * as the unknown outcome it is, never as "Not charged". */
            setResult({
              kind: "ambiguous",
              message: typeof body?.error === "string" ? body.error : "",
            });
            onClientDataStale();
            return;
          }
        }
      }
      if (body === null && (res.ok || res.status >= 500)) {
        /* A 200 whose body could not be read, or a 500-class answer with
         * no readable verdict (a gateway 502/504 serves HTML): the route
         * may have run, and charged, before the answer was lost, so this
         * must NOT render as "not charged". Only a readable refusal or a
         * 4xx earns the definite error branch below. */
        setResult({
          kind: "ambiguous",
          message: res.ok
            ? "The server answered but the outcome could not be read."
            : `The server's answer (HTTP ${res.status}) carried no readable outcome.`,
        });
        onClientDataStale();
      } else if (res.ok && body?.ok === true) {
        /* The paid summary names how it was paid; a split names BOTH
         * legs, amounts included, so the drawer count and the statement
         * both have their line. */
        /* T83: the gift card's last four, the server's copy for
           preference; never the number, which this screen holds and
           never shows. */
        const giftFour =
          typeof body?.giftCard?.lastFour === "string"
            ? body.giftCard.lastFour
            : giftLastFourAtTap;
        /* T93: the server's copy of the typed card's last four for
           preference, as for the gift card; never the number. */
        const typedFour =
          typeof body?.typedCard?.lastFour === "string"
            ? body.typedCard.lastFour
            : typedLastFourAtTap;
        const legDesc = (
          m: TenderSource,
          usd: number,
          four: string | null = null,
        ) =>
          m === "storedcard"
            ? `${money(usd)} on the stored card${card ? ` ...${card.lastFour}` : ""}`
            : m === "typedcard"
              ? `${money(usd)} on the card ending ${four ?? typedFour ?? "----"}`
            : m === "credit"
              ? `${money(usd)} from account`
              : m === "giftcard"
                ? `${money(usd)} on the gift card${giftFour ? ` ...${giftFour}` : ""}`
                : `${money(usd)} cash`;
        const methodName = isSplit
          ? legs
              .map((leg, i) =>
                legDesc(leg.method, leg.amount, legFoursAtTap[i] ?? null),
              )
              .join(" + ")
          : comped
            ? "comp"
            : soleLine === undefined
              ? "the payment"
              : soleLine.source === "storedcard"
                ? `stored card${card ? ` ...${card.lastFour}` : ""}`
                : soleLine.source === "typedcard"
                  ? `card ending ${typedFour ?? "----"}`
                : soleLine.source === "credit"
                  ? "account balance"
                  : soleLine.source === "giftcard"
                    ? `gift card${giftFour ? ` ...${giftFour}` : ""}`
                    : soleLine.source === "reader"
                      ? `card reader${readerCardAtTap.current ? `, ${readerCardAtTap.current}` : ""}`
                      : "cash";
        /* T90: the sales the route made, in the order it made them.
           One cart answers as it always did, so the fallback below is
           that one sale built from what this tap sent. */
        const soldSales: SoldSale[] = Array.isArray(body?.sales)
          ? body.sales.map((sale: any) => ({
              clientId:
                typeof sale?.clientId === "string" ? sale.clientId : null,
              forClientId:
                typeof sale?.forClientId === "string" ? sale.forClientId : null,
              saleId: typeof sale?.saleId === "string" ? sale.saleId : null,
              productIds: Array.isArray(sale?.productIds)
                ? sale.productIds.map((id: unknown) => String(id))
                : [],
              total: typeof sale?.total === "number" ? sale.total : 0,
            }))
          : [
              {
                clientId,
                forClientId: null,
                saleId:
                  typeof body?.saleId === "string" ? body.saleId : null,
                productIds: cart.map((line) => String(line.item.id)),
                total: typeof body?.total === "number" ? body.total : 0,
              },
            ];
        onSold(soldSales);
        /* The sale stands, so every client number this screen holds is a
         * pre-sale snapshot: drop the one learned from a refusal and let
         * the refetch onClientDataStale triggers be the answer. */
        setFreshBalanceReport(null);
        onClientDataStale();
        /* T79: the discount as the SERVER recorded it (its own spread
         * and Mindbody's totals), never the browser's copy. */
        const disc = body?.discount;
        /* T256: the credit as the route recorded and verified it. */
        const ac = body?.accountCredit;
        const creditDone =
          ac && typeof ac.amount === "number"
            ? {
                amount: ac.amount,
                purchased:
                  typeof ac.purchased === "number" ? ac.purchased : ac.amount,
                balanceAfter:
                  typeof ac.balanceAfter === "number" ? ac.balanceAfter : null,
                saleId: typeof ac.saleId === "string" ? ac.saleId : null,
                cartSaleId:
                  typeof ac.cartSaleId === "string" ? ac.cartSaleId : null,
                cartTotal: typeof ac.cartTotal === "number" ? ac.cartTotal : null,
                noCharge:
                  ac.noCharge && typeof ac.noCharge === "object"
                    ? {
                        teacher: String(ac.noCharge.teacher ?? ""),
                        noted: ac.noCharge.noted === true,
                        noteProblem:
                          typeof ac.noCharge.noteError === "string"
                            ? ac.noCharge.noteError
                            : typeof ac.noCharge.noteSuppressed === "string"
                              ? `suppressed (${ac.noCharge.noteSuppressed})`
                              : null,
                      }
                    : null,
              }
            : null;
        setResult({
          kind: "paid",
          credit: creditDone,
          /* T95: what Mindbody recorded, one entry per card. */
          giftCards: soldGiftCards(body?.giftCardsSold),
          enrolments: Array.isArray(body?.enrolments)
            ? body.enrolments
                .filter((e: any) => typeof e?.sentence === "string")
                .map((e: any) => ({ ok: e.ok === true, sentence: e.sentence }))
            : [],
          total: comped
            ? typeof disc?.subtotal === "number"
              ? disc.subtotal
              : compAmount
            : typeof body?.total === "number"
              ? body.total
              : total,
          count: itemCount,
          changeCents: changeAtTap,
          comped,
          compReason: comp?.reason ?? null,
          discount:
            comp !== null && typeof disc?.amount === "number"
              ? {
                  amount: disc.amount,
                  subtotal:
                    typeof disc.subtotal === "number" ? disc.subtotal : compAmount,
                  percent:
                    typeof disc.percent === "string"
                      ? disc.percent
                      : discountPercentLabel(comp.discount, disc.amount, compAmount),
                }
              : null,
          actorNote: body?.actorFallback
            ? actorFallbackLine(body.actorFallback)
            : null,
          /* T53: the server's word, not the toggle's: `receiptRequested`
           * says the request carried it, `emailReceipt` true says
           * Mindbody confirmed one went. Anything short of that
           * confirmation is "requested", because the done screen must
           * never claim a receipt the response did not confirm. */
          receiptLine:
            body?.receiptRequested === true && receiptEmailAtTap
              ? body?.emailReceipt === true
                ? `Receipt emailed to ${receiptEmailAtTap}.`
                : `Receipt requested for ${receiptEmailAtTap}.`
              : null,
          summary:
            freeCredit !== null && creditDone !== null
              ? /* T259: nothing was paid, so the line says what was done. */
                `${money(creditDone.amount)} of credit given at no charge${
                  client ? ` to ${client.name}` : ""
                }, recorded in Mindbody as paid "Other".`
              : `Paid ${money(body?.total ?? total)} by ${methodName}${
                  client ? ` for ${client.name}` : ""
                }.`,
          detail: [
            /* T227: a reader sale whose money-taking had not answered yet,
               or that Square refused, says so where the teacher looks. */
            typeof body?.reader?.warning === "string" ? body.reader.warning : null,
            /* T297: the reader read a debit card, so the card fee came
               off before the sale. */
            typeof body?.cardFeeWaived === "number"
              ? `Debit card: no card fee (${money(body.cardFeeWaived)} taken off).`
              : null,
            /* T90: a ticket that became more than one Mindbody sale
               lists every one of them, with whose it was; a single-sale
               ticket reads exactly as it always did. */
            /* T256: a ticket with credit is one or two Mindbody sales, and
               the done screen names both. */
            creditDone !== null
              ? creditDone.cartTotal !== null
                ? `Sale ${creditDone.saleId ?? "unknown"} put ${money(
                    creditDone.purchased,
                  )} on the account; sale ${
                    creditDone.cartSaleId ?? "unknown"
                  } paid the ${money(creditDone.cartTotal)} of items from it.`
                : `Sale ${creditDone.saleId ?? "unknown"}.`
              : Array.isArray(body?.sales) && body.sales.length > 1
              ? body.sales
                  .map(
                    (sale: any) =>
                      `Sale ${sale?.saleId ?? "unknown"} for ${
                        sale?.name ?? "the client on the sale"
                      }.`,
                  )
                  .join(" ")
              : body?.saleId
                ? `Sale ${body.saleId}.`
                : null,
            /* T93: the store runs after the charge, so it can fail on its
               own. Say which happened; never let a failed store read as a
               failed sale, and never let it pass silently. */
            typedKeepAtTap
              ? body?.cardKept === true
                ? "The card was kept on file."
                : `The card was not kept on file: ${
                    typeof body?.cardKeptError === "string" && body.cardKeptError
                      ? body.cardKeptError
                      : "Mindbody did not confirm it."
                  }`
              : null,
            /* T220: the code and what Mindbody took off for it, in the
               server's words; the code is spent now. */
            typeof body?.promotion?.code === "string"
              ? `Promotion code ${body.promotion.code}${
                  typeof body.promotion.discount === "number"
                    ? ` took ${money(body.promotion.discount)} off`
                    : " applied"
                }.`
              : null,
          ]
            .filter(Boolean)
            .join(" ") || null,
        });
        /* T201: and the student's screen says thank you, with what was
           bought, what was charged and how. The hub takes it down by
           itself after a few seconds, so a teacher who walks away cannot
           leave this ticket in front of the next person in the queue. */
        /* T259: a credit given at no charge presents nothing there. */
        if (freeCredit === null) props.onDisplaySummary({
          ...displaySummaryAtTap,
          charged: typeof body?.total === "number" ? body.total : (total ?? 0),
          /* T53's rule, on the student's screen too: only a receipt
             Mindbody CONFIRMED is one this screen promises. */
          emailedReceipt: body?.emailReceipt === true ? true : null,
        });
        /* The sale is over: the tender goes with it. */
        resetTender();
      } else if (res.ok && body?.suppressed) {
        /* T90: the write guard judges each cart by its own client id, so
           part of a ticket can go out while the rest is suppressed. The
           route's own sentence says which, and it is shown rather than
           the bare mode. */
        setResult({
          kind: "suppressed",
          mode: String(body.suppressed),
          summary: typeof body?.summary === "string" ? body.summary : null,
        });
        /* T201: what the teacher's screen shows as done, the display
           shows. Nothing moved, and the display says so in its own
           corner: the dry run and sandbox mark is on this screen exactly
           so a scene here never has to lie about the mode. */
        if (freeCredit === null) props.onDisplaySummary({
          ...displaySummaryAtTap,
          charged: total ?? 0,
          emailedReceipt: null,
        });
      } else if (body?.soldNothing === true) {
        /* T103: Mindbody took the payment and the sale holds nothing
           that was ordered. The tender is cleared and the ticket locked
           so a second Finalize tap is impossible (a retry here is a
           second charge), the cart is left alone so the teacher can see
           what was rung up, and the sentence is the route's: it names
           the sale and says to escalate. */
        resetTender();
        onClientDataStale();
        setPartialLock(
          "This ticket took a payment and sold nothing. It cannot be " +
            "charged again: tell the studio and have the sale fixed in " +
            "Mindbody.",
        );
        setResult({
          kind: "sold-nothing",
          message: String(
            body?.error ??
              "The payment went through and nothing was sold.",
          ),
          saleId: typeof body?.saleId === "string" ? body.saleId : null,
          basket: basketRows(body?.basket),
          summary: typeof body?.summary === "string" ? body.summary : null,
        });
      } else if (body?.partial === true) {
        /* T95 (T90's posture): part of this ticket is SOLD and part is
         * not. The tender is cleared so a bare re-tap of Finalize Sale is
         * impossible, the cart is left alone so the teacher can see what
         * was on it, and nothing is retried, rolled back or refunded. */
        resetTender();
        onClientDataStale();
        setPartialLock(
          body?.accountCredit
            ? body?.ambiguous === true
              ? /* T256 review: step 2 did not ANSWER, so the items MAY
                   have been sold on the account. Never tell the teacher
                   they were not: selling them again would take the
                   account twice. */
                "The credit was bought, and the items MAY have been sold " +
                  "on the account. Check Mindbody before selling them " +
                  "again; this ticket cannot be charged again."
              : /* T256: step 1 bought the credit and step 2 was refused;
                   their money is on the account. */
                "The credit was bought and the items were not sold. Empty " +
                  "the ticket and sell the items again; this ticket cannot " +
                  "be charged again."
            : "Part of this ticket was sold. Empty the ticket and ring up " +
                "only what is still owed; this ticket cannot be charged again.",
        );
        setResult({
          kind: "partial",
          message: String(
            body?.error ?? "Part of this ticket was sold and part was not.",
          ),
          /* T102 review: the cards that DID sell. The route's sentence
             names them by value and never by id, so these are the only
             copy of the ids anywhere the teacher can read, and the screen
             holds on them exactly as the done screen does. */
          giftCards: soldGiftCards(body?.giftCardsSold),
        });
      } else if (body?.ambiguous === true) {
        setResult({
          kind: "ambiguous",
          message: String(body?.error ?? "The charge did not answer."),
        });
        onClientDataStale();
      } else if (res.status === 409 && body?.reason === "held") {
        /* T253: refused because the server holds a client on this ticket
         * (a charge that may have gone through, from any iPad). Nothing
         * was charged; the hold is shown above Finalize with its
         * Understood, which is the way on. */
        setTicketHolds(serverHoldsFrom(body?.holds));
      } else if (
        res.status === 401 &&
        body?.reason === "teacher" &&
        freeCredit !== null
      ) {
        /* T259: the `credit` PIN token was refused (spent by an earlier
         * answer, ten minutes gone, or a restart rotated the key).
         * Nothing was given and nothing is retried: the armed line comes
         * off, and the teacher gives it again from Add credit, PIN and
         * reason, which is the right price for trying twice (T48). */
        props.onNoChargeDropped(
          "The approval for the no-charge credit was used or ran out, so the " +
            "line came off the ticket. This tap gave nothing. If an " +
            "earlier try said it may have gone through, check their " +
            "account balance before giving it again from Add credit.",
        );
        setResult({
          kind: "error",
          message: String(
            body?.error ?? "The approval ran out. Nothing was given.",
          ),
        });
      } else if (
        res.status === 401 &&
        body?.reason === "teacher" &&
        comp !== null
      ) {
        /* T48: the teacher token was refused (ten minutes ran out
         * between the PIN and the tap, or a restart rotated the key).
         * Nothing was charged and nothing is retried: the discount
         * disarms, and the dialog comes back at the PIN step with the
         * amount and the reason kept, so the fix is the PIN again
         * rather than the whole dialog. */
        setComp(null);
        setReasonDraft({ kind: comp.reason.kind, detail: comp.reason.detail });
        setDiscountDraft(
          comp.discount.mode === "percent"
            ? comp.discount.value === 100
              ? { mode: "whole", entry: "" }
              : { mode: "percent", entry: String(comp.discount.value) }
            : {
                mode: "amount",
                entry: String(Math.round(comp.discount.value * 100)),
              },
        );
        resetCompSteps();
        if (withPin) {
          setReasonStep("pin");
          setPinMsg("Your PIN check ran out. Enter it again.");
        } else {
          /* T313: no PIN to ask for; the drafts are kept, so Apply is
             one tap. */
          setResult({
            kind: "error",
            message:
              "The discount's approval ran out. Nothing was charged. " +
              "Apply the discount again.",
          });
        }
        setReasonOpen(true);
        onModalChange(true);
      } else {
        setResult({
          kind: "error",
          message: String(body?.error ?? `HTTP ${res.status}`),
        });
        /* T220: a refused code leaves the ticket, which reprices
         * without it; nothing was charged and the sentence above says so. */
        if (body?.reason === "promotion" && promotionCode !== null) {
          onPromotionRefused(
            String(
              body?.promotion?.refusal ??
                body?.error ??
                "Mindbody did not accept that code.",
            ),
          );
        }
      }
    } catch {
      /* The request itself died between us and the server: the outcome
       * is UNKNOWN, and the one wrong move is to invite a retry. Third
       * review: and a student's card on the tender is handled exactly as
       * for any other unknown outcome. */
      if (typedCard?.displayRequestId !== undefined) {
        holdForUncertain(typedCard.displayRequestId);
      }
      setResult({ kind: "ambiguous", message: "" });
      onClientDataStale();
    } finally {
      inFlight.current = false;
      setCharging(false);
      onBusyChange(false);
      /* T227: the reader's panel goes once the sale has answered. */
      reader.done();
      /* T94 review: the route spends the one-shot token before its first
         Mindbody call, so once this request has been answered at all the
         authorization is gone whatever the outcome. Holding it would let
         a second Finalize tap ride a dead token into a 401 nobody can
         clear, or read as still-authorized after an ambiguous answer.
         The line keeps its figure, so the tender refuses it with "Only
         $X on account" and the modal offers the PIN again, which is the
         right price for trying twice (T48). */
      if ("overdraftToken" in overdraftField) setOverdraft(null);
    }
  };

  /* T203's wait, its busy retry and its primary tap all live in
   * `useSaleApproval` since T209 (declared above, with this screen's
   * ticket and this screen's charge). The poll, the 2 second retry on a
   * busy screen and the rule that the charge follows the customer's own
   * tap are unchanged; they are simply somewhere both charge screens
   * can reach them. */
  const onPrimaryTap = () => {
    /* T241 review: the synchronous half of the settle above. */
    if (tenderPick.settlingNow()) return;
    /* T259: a credit given at no charge is NOT put to the customer:
     * nothing is charged to them, so there is nothing to approve, and
     * like "Check in free (comp)" it presents nothing on the customer
     * screen. The teacher's PIN and reason are its authorization. */
    if (freeCredit !== null) {
      touchTender();
      void doCharge();
      return;
    }
    /* T239: Finalize is the teacher accepting the tender on screen, so
     * nothing automatic moves it from here on, including in the moment
     * before an approval's request id comes back. */
    touchTender();
    approvalFlow.begin();
  };

  /** Retire a stale warning when the teacher changes the tender; a paid
   *  receipt stays until Done. */
  const clearStaleResult = () =>
    setResult((r) => (r && r.kind !== "paid" ? r : null));

  /**
   * T239: a modal source (gift card, typed card) opening over the
   * automatic credit line takes that line off as it opens, so the modal
   * works against the whole total exactly as on an empty tender. The
   * open is the teacher's choice either way: Cancel leaves no tender
   * rather than putting the suggestion back. False when there is nothing
   * to cover, which is the open's own old guard.
   */
  const takeAutoFor = (source: TenderSource): boolean => {
    const replacing = replacesAuto(source);
    const due = replacing ? totalCents : dueCents;
    if (due === null || due <= 0) return false;
    const auto = replacing ? autoLine : undefined;
    if (auto !== undefined) {
      setLines((cur) => cur.filter((l) => l.id !== auto.id));
    }
    touchTender();
    return true;
  };

  /** Tapping a source ADDS a line for the whole remaining due, clamped by
   *  that source's rule: one tap, no typing, for the ordinary whole-sale
   *  case. */
  const addLine = (source: TenderSource) => {
    if (addReason(source) !== null || charging || tenderHeld) return;
    /* T239: a tap that replaces the automatic line pays what that line
     * was paying, the whole total. */
    const replacing = replacesAuto(source);
    const due = replacing ? totalCents : dueCents;
    if (due === null) return;
    /* T255: nothing left to cover, but a part already in the payment:
     * the new part starts at $0.00 with its keypad open, and what is
     * typed there comes off the last part (applyPad). addReason has
     * already refused this with no parts at all, and for a gift card. */
    const takeFrom = due <= 0;
    if (takeFrom && lines.length === 0) return;
    /* T83: a gift card line comes from the modal (openGift), which has
     * the number and the balance the line needs. A bare tap could only
     * ever make a line with no card behind it. */
    if (source === "giftcard") return;
    /* T93: and the typed card, for the same reason: a bare tap could only
     * make a line with no card behind it. Its line comes from the modal
     * (openCardEntry). */
    if (source === "typedcard") return;
    const cents = takeFrom
      ? 0
      : source === "credit"
        ? Math.min(due, spendableCents ?? 0)
        : due;
    /* T94: an account with nothing on it still takes a line, at $0.00,
     * and the keypad opens on it straight away: that modal is where the
     * overdraft is authorized, and a tile that did nothing at all was
     * the old "no balance, no option" behaviour Pete reversed. Every
     * other source still needs something to cover. */
    const emptyAccount = source === "credit" && cents === 0;
    if (cents <= 0 && !emptyAccount && !takeFrom) return;
    const id = nextLineId.current++;
    /* T79: a PARTIAL discount survives a tender -- the remainder is
     * exactly what this line is paying, and dropping the discount here
     * repriced the cart at full price under a line entered against the
     * discounted total (the T79 UI run caught it). A 100% discount
     * leaves nothing due, so the guard above already returned and no
     * tender can reach an armed comp. */
    setCompCleared(false);
    const auto = replacing ? autoLine : undefined;
    /* T255: the first line, for the whole due, is the whole payment and
     * follows the total; a second line makes every line somebody's
     * choice. */
    setLines((cur) => {
      const kept =
        auto === undefined ? cur : cur.filter((l) => l.id !== auto.id);
      return [
        ...kept.map((l) => (l.whole ? { ...l, whole: false } : l)),
        { id, source, cents, whole: kept.length === 0 && cents === due },
      ];
    });
    touchTender();
    if (takeFrom) {
      openPad(id);
      freshLineRef.current = id;
    } else if (emptyAccount) openPad(id);
    else dismissPad();
    clearStaleResult();
  };

  const removeLine = (id: number) => {
    if (tenderHeld) return;
    if (freshLineRef.current === id) freshLineRef.current = null;
    setLines((cur) => cur.filter((l) => l.id !== id));
    /* T239: taking a line off, the automatic one included, is choosing. */
    touchTender();
    if (padFor === id) dismissPad();
    setCompCleared(false);
    clearStaleResult();
  };

  /** Tapping a line's amount opens the amount modal for THAT line. Entry
   *  starts empty, register-style: the first digit replaces the figure
   *  rather than appending to it, and an empty entry on Done means the
   *  line keeps the amount it already had. */
  const openPad = (id: number) => {
    if (tenderHeld) return;
    /* T227: the card reader's line is always the whole sale. */
    if (lines.find((l) => l.id === id)?.source === "reader") return;
    /* T239: so is opening a line's amount, on the automatic line too. */
    touchTender();
    setPadFor(id);
    setEntry("");
    /* T94 review: the modal always opens on its keypad. The PIN step
       belongs to one trip through it, and a step left standing would put
       a PIN pad in front of the next amount somebody taps. */
    setOdStep("off");
    odEntryRef.current = "";
    setOdEntry("");
    setOdMsg(null);
    onModalChange(true);
    setCompCleared(false);
    clearStaleResult();
  };

  /* ------------------ T83: the gift-card modal ---------------------
   * Pete: "Add gift card as a form of payment". A gift card is not a
   * one-tap tender like the other three: it needs the number off the
   * card and a balance read before an amount can mean anything, so the
   * tile opens this modal at its number step, "Check balance" answers
   * the balance, and only Done adds the tender line. Nothing about the
   * money moves here: the line it adds is an ordinary line, capped by
   * the balance, and /api/checkout re-reads that balance and refuses
   * more whatever this screen believes. */

  /** Open the modal for a new gift card. Refused for the same reasons
   *  the tile is greyed, so a keyboard Enter cannot get past them. */
  const openGift = () => {
    if (addReason("giftcard") !== null || charging || tenderHeld) return;
    if (!takeAutoFor("giftcard")) return;
    setGift({
      step: "number",
      number: "",
      balanceCents: null,
      checking: false,
      error: null,
      entry: "",
    });
    dismissPad();
    onModalChange(true);
    setCompCleared(false);
    clearStaleResult();
  };

  /* ------------------ T93: the typed-card modal --------------------
   * Pete: "the Card button should have a number keypad icon on its
   * right. this will open a credit card manual entry modal ... If it is
   * a walk in sale, they can just use it for the sale". Like the gift
   * card this is not a one-tap tender: it needs the number, the expiry,
   * the CVV and the rest before an amount can mean anything. Nothing
   * about the money moves here either: the modal's "Use this card" adds
   * an ordinary tender line and holds the card, and Finalize Sale is the
   * one tap that charges it. */

  /** Open the modal. Refused for the same reasons the keypad square is
   *  greyed, so a keyboard Enter cannot get past them. */
  const openCardEntry = () => {
    if (addReason("typedcard") !== null || charging || tenderHeld) return;
    /* T255: with the total covered by parts somebody chose, a second (or
     * third) card still opens: its line takes its amount from the last
     * part. Otherwise T239's rule, the automatic line making way. */
    const takeFrom =
      !replacesAuto("typedcard") &&
      dueCents !== null &&
      dueCents <= 0 &&
      lines.length > 0;
    if (takeFrom) touchTender();
    else if (!takeAutoFor("typedcard")) return;
    setCardEntry(true);
    dismissPad();
    onModalChange(true);
    setCompCleared(false);
    clearStaleResult();
  };

  /** "Use this card": the card is held and its tender line added, for the
   *  whole remaining due (the ordinary one-tap amount, changeable on the
   *  line like every other). The line is an ordinary tender line from
   *  here on, and /api/checkout validates the card again. */
  const applyTypedCard = (card: TypedCard, lastFour: string) => {
    if (dueCents === null) return;
    if (addReason("typedcard") !== null || tenderHeld) return;
    /* T255: a card added when the total is already covered starts at
     * $0.00 and takes its amount from the last part on the keypad. */
    const takeFrom = dueCents <= 0;
    if (takeFrom && lines.length === 0) return;
    const id = nextLineId.current++;
    setTypedCards((cur) =>
      new Map(cur).set(id, { card, lastFour, keep: card.keep }),
    );
    setLines((cur) => [
      ...cur.map((l) => (l.whole ? { ...l, whole: false } : l)),
      {
        id,
        source: "typedcard" as TenderSource,
        cents: takeFrom ? 0 : dueCents,
        whole: cur.length === 0,
      },
    ]);
    setCompCleared(false);
    clearStaleResult();
    dismissCardEntry();
    if (takeFrom) {
      openPad(id);
      freshLineRef.current = id;
    }
  };

  /** Whatever a scanner or a keyboard put in the field, as a barcode
   *  id: the characters Mindbody's ids are made of, and no more than
   *  one can hold. */
  const setGiftNumber = (raw: string) => {
    const number = raw.replace(GIFT_CARD_STRIP, "").slice(0, GIFT_CARD_MAX);
    setGift((cur) => (cur === null ? cur : { ...cur, number, error: null }));
  };

  const giftNumberReady =
    gift !== null && gift.number.length >= GIFT_CARD_MIN;

  /** The most this gift card may be tendered: what is on it, and what
   *  is still due, whichever is smaller. Pete's rule, and the cap the
   *  keypad clamps to. */
  const giftCapCents =
    gift === null || gift.balanceCents === null || dueCents === null
      ? 0
      : Math.min(gift.balanceCents, dueCents);

  /** What Done would add: what was typed, or the cap as the default. */
  const giftDraftCents =
    gift === null
      ? 0
      : gift.entry === ""
        ? giftCapCents
        : Math.min(parseInt(gift.entry, 10) || 0, giftCapCents);

  /** "Check balance": one read through /api/gift-card, which answers
   *  the balance and nothing else. A refusal is Mindbody's own words
   *  and leaves the modal on the number step, since the fix is usually
   *  a digit. */
  const checkGiftBalance = async () => {
    if (gift === null || !giftNumberReady || gift.checking) return;
    const number = gift.number;
    setGift((cur) => (cur === null ? cur : { ...cur, checking: true, error: null }));
    try {
      /* T83 review: a POST with the number in the BODY. The read is a
         GET at Mindbody, but our own query strings are printed by the
         dev server's request log and by any proxy log in front of the
         app, and a gift card number must not be sitting in either. */
      const res = await fetch("/api/gift-card", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ number }),
      });
      const body = await res.json().catch(() => null);
      const balance = body?.balance;
      if (!res.ok || typeof balance !== "number") {
        setGift((cur) =>
          cur === null
            ? cur
            : {
                ...cur,
                checking: false,
                error: String(
                  body?.error ?? `The balance check failed (HTTP ${res.status}).`,
                ),
              },
        );
        return;
      }
      const balanceCents = Math.round(balance * 100);
      if (balanceCents <= 0) {
        setGift((cur) =>
          cur === null
            ? cur
            : {
                ...cur,
                checking: false,
                error: "That card has nothing left on it.",
              },
        );
        return;
      }
      setGift((cur) =>
        cur === null || cur.number !== number
          ? cur
          : { ...cur, step: "amount", balanceCents, checking: false, error: null },
      );
    } catch {
      setGift((cur) =>
        cur === null
          ? cur
          : {
              ...cur,
              checking: false,
              error: "The balance check did not answer. Try it again.",
            },
      );
    }
  };

  /** A key on the gift-card modal's pad. On the number step the digits
   *  are the barcode; on the amount step they accumulate into cents and
   *  are clamped to the cap on every keystroke, exactly as the tender
   *  pad clamps. */
  const giftTap = (key: string) => {
    if (gift === null || gift.checking) return;
    if (gift.step === "number") {
      if (key === "back") {
        setGift((cur) =>
          cur === null
            ? cur
            : { ...cur, number: cur.number.slice(0, -1), error: null },
        );
        return;
      }
      setGiftNumber(gift.number + key);
      return;
    }
    if (key === "back") {
      setGift((cur) =>
        cur === null ? cur : { ...cur, entry: cur.entry.slice(0, -1) },
      );
      return;
    }
    const digits = (gift.entry + key).replace(/^0+(?=\d)/, "");
    if (digits.length > 7) return;
    const typed = digits === "" ? 0 : parseInt(digits, 10);
    if (!Number.isFinite(typed)) return;
    const clamped = Math.min(typed, giftCapCents);
    setGift((cur) =>
      cur === null
        ? cur
        : { ...cur, entry: clamped === typed ? digits : String(clamped) },
    );
  };

  /** Done on the amount step: the card is held (its number, for the
   *  charge, and its balance, for the cap) and its tender line is
   *  added. The line is an ordinary tender line from here on. */
  const applyGift = () => {
    if (gift === null || gift.step !== "amount" || gift.balanceCents === null) {
      return;
    }
    const cents = giftDraftCents;
    if (cents <= 0) return;
    setGiftCard({
      number: gift.number,
      lastFour: gift.number.slice(-4),
      balanceCents: gift.balanceCents,
    });
    const id = nextLineId.current++;
    setLines((cur) => [
      ...cur.map((l) => (l.whole ? { ...l, whole: false } : l)),
      {
        id,
        source: "giftcard" as TenderSource,
        cents,
        whole: cur.length === 0 && cents === dueCents,
      },
    ]);
    setCompCleared(false);
    clearStaleResult();
    dismissGift();
  };

  /* Escape closes the gift-card modal as Cancel, and never mid-check:
   * a balance read in flight answers into a draft this press would
   * have removed, and its setGift would then reopen nothing. */
  useEffect(() => {
    if (gift === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !gift.checking) dismissGift();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [gift, dismissGift]);

  const padIndex = lines.findIndex((l) => l.id === padFor);
  const padLine = padIndex >= 0 ? lines[padIndex] : undefined;
  /* The OTHER line of a two-line tender, and what Done would recompute it
   * to. Editing one line moves the other, so the modal says so rather
   * than calling a part-payment "short". T255: with more parts it is the
   * one applyPad moves: the newest, or the one before it when the newest
   * is being edited, against the parts that stay put. */
  const padNewest = lines[lines.length - 1];
  const padPartner =
    lines.length >= 2 && padIndex >= 0 && padNewest !== undefined
      ? padNewest.id !== padLine?.id
        ? padNewest
        : lines[lines.length - 2]
      : undefined;
  const padFixed = lines
    .filter((l) => l.id !== padLine?.id && l.id !== padPartner?.id)
    .reduce((sum, l) => sum + l.cents, 0);
  /* T255 review: a non-cash part may be typed only as high as leaves
   * the part it takes from a cent, the way two parts always did (capFor's
   * total less one cent). With three or four parts the parts that stay
   * put count against it too, so a third card can never be typed above
   * what the others can give up: such a figure used to stand on its row
   * while the charge sent only what it covered, and the surplus read as
   * cash change. Cash is never clamped: it is the one source that may be
   * given more than it owes. */
  const padCap = ((): number | null => {
    if (padLine === undefined) return null;
    const base = capFor(padLine.source);
    if (base === null || padPartner === undefined || totalCents === null) {
      return base;
    }
    return Math.max(0, Math.min(base, totalCents - padFixed - 1));
  })();

  /** Hold a typed or chipped figure to its source's cap. Cash returns
   *  null from capFor and is therefore never clamped: it is the one
   *  source that may be given more than it owes. */
  const clampPad = (cents: number) =>
    padCap === null ? cents : Math.min(cents, padCap);

  /** What THIS line has to cover for the due to reach zero, given the
   *  other line as it currently stands. It is the modal's "Amount due"
   *  row, the Exact chip's figure, and what a cash surplus is measured
   *  against. */
  const padDueCents =
    padIndex < 0 || dueCents === null
      ? null
      : dueCents + (coverage[padIndex] ?? 0);

  /** The amount the modal would apply: what has been typed, or the
   *  line's existing amount when nothing has been. */
  const draftCents =
    padLine === undefined
      ? 0
      : entry === ""
        ? padLine.cents
        : parseInt(entry, 10);

  const padRest =
    totalCents === null
      ? null
      : Math.max(0, totalCents - draftCents - padFixed);
  const padPartnerCents =
    padPartner === undefined || padRest === null || padRest <= 0
      ? null
      : padPartner.source === "credit"
        ? Math.min(padRest, spendableCents ?? 0)
        : padPartner.source === "giftcard"
          ? Math.min(padRest, giftCard?.balanceCents ?? 0)
          : padRest;
  /** Over the due is the teacher's change, and only ever on CASH (T255
   *  review: a non-cash figure is clamped, and if one ever stood above its
   *  due it would not be change); under it, on a single-line tender, is
   *  short. */
  const padSurplus =
    padDueCents === null
      ? null
      : padLine?.source !== "cash" && draftCents > padDueCents
        ? null
        : draftCents - padDueCents;

  /** One key. Digits accumulate into CENTS, and a clamped source is
   *  clamped on every keystroke, so the entry can never hold an amount
   *  above the cap even mid-typing. */
  const padTap = (key: string) => {
    if (padLine === undefined) return;
    if (key === "back") {
      setEntry((cur) => cur.slice(0, -1));
      return;
    }
    const digits = (entry + key).replace(/^0+(?=\d)/, "");
    if (digits.length > 7) return;
    const typed = digits === "" ? 0 : parseInt(digits, 10);
    if (!Number.isFinite(typed)) return;
    const clamped = clampPad(typed);
    setEntry(clamped === typed ? digits : String(clamped));
  };

  /** A chip SETS the amount, as the old cash modal's chips did. Cash
   *  only, per Pete: the other sources can never exceed their due, so a
   *  $20 chip on a $14 card line would only ever be a clamp. */
  const padChip = (cents: number) => {
    if (padLine === undefined) return;
    setEntry(String(Math.max(0, clampPad(cents))));
  };

  /** Done: apply what was typed to the line, and close. Nothing typed
   *  leaves the line exactly as it was -- it does NOT remove it, since
   *  Cancel covers that intent and an editing modal that deletes the row
   *  it was opened on is a trap. */
  /** T255: remove the line a "take from" add created, if it is still the
   *  one at $0 nobody typed into. True when it was removed. */
  const dropIfFresh = (id: number): boolean => {
    if (freshLineRef.current !== id) return false;
    freshLineRef.current = null;
    const line = lines.find((l) => l.id === id);
    if (line === undefined || line.cents !== 0) return false;
    setLines((cur) => cur.filter((l) => l.id !== id));
    return true;
  };
  /** Cancel, Escape and the scrim: the line is left exactly as it was
   *  (T36), except T255's part added for nothing, which goes. */
  const cancelPad = () => {
    if (padFor !== null) dropIfFresh(padFor);
    dismissPad();
  };
  const cancelPadRef = useRef(cancelPad);
  cancelPadRef.current = cancelPad;

  const applyPad = () => {
    const line = padLine;
    /* T255: a part added for nothing and given nothing goes again. */
    if (line !== undefined && entry === "" && dropIfFresh(line.id)) {
      dismissPad();
      return;
    }
    if (freshLineRef.current === line?.id) freshLineRef.current = null;
    if (line !== undefined && entry !== "") {
      const cents = clampPad(parseInt(entry, 10));
      /* Editing one line of a two-line tender RECOMPUTES the other as the
       * remainder (clamped by its own rule), so the lines can only ever
       * sum to the server's total. The one exception is a cash line above
       * the whole total: there is no remainder left to give the other
       * line, so it keeps what it has and the surplus is change. */
      /* T255: with more than two parts the remainder still lands on ONE
       * other part: the newest, or, when the newest is the one being
       * edited, the part added just before it. With two parts that is
       * "the other line", exactly as T36 built it, and it is what lets a
       * third card join: its amount comes off the card before it. */
      setLines((cur) => {
        const others = cur.filter((l) => l.id !== line.id);
        const newest = cur[cur.length - 1];
        const target =
          cur.length < 2 || newest === undefined
            ? undefined
            : newest.id !== line.id
              ? newest
              : others[others.length - 1];
        const fixed = others
          .filter((l) => l.id !== target?.id)
          .reduce((sum, l) => sum + l.cents, 0);
        const rest =
          totalCents === null ? null : totalCents - cents - fixed;
        return cur.map((l) => {
          /* T255: a typed figure is a choice, not "all of it". */
          if (l.id === line.id) return { ...l, cents, whole: false };
          if (target === undefined || l.id !== target.id) return l;
          if (rest === null || rest <= 0) return l;
          let other = rest;
          if (l.source === "credit") other = Math.min(rest, spendableCents ?? 0);
          if (l.source === "giftcard") {
            other = Math.min(rest, giftCard?.balanceCents ?? 0);
          }
          return { ...l, cents: other, whole: false };
        });
      });
      clearStaleResult();
    }
    dismissPad();
  };

  /* ------------- T94: the overdraft and its PIN step ---------------
   * Pete: "there should be red button in the lower left that says Charge
   * Full Amount with black text underneath it saying 'This will result in
   * a negative account balance'. This will require the teacher's PIN to
   * authorize."
   *
   * The button only appears where it is TRUE: the account cannot cover
   * what is still due, either because the balance ran out under the cap
   * or because there is nothing on it at all. It authorizes one figure,
   * the whole remaining due, and holds the one-shot token beside the
   * line; nothing about the money happens here, and /api/checkout
   * re-reads the balance and computes the shortfall itself. */

  /** Whether this modal may offer the overdraft: an account line, a due
   *  to settle, and a balance that does not reach it. */
  const overdraftOffered =
    padLine !== undefined &&
    padLine.source === "credit" &&
    padDueCents !== null &&
    padDueCents > 0 &&
    overdraft === null &&
    /* T108: not on a ticket holding a gift card. The PIN must not even be
     * asked for there: the route refuses an overdraftToken on such a
     * ticket outright, so a PIN typed here would be spent on a refusal
     * nothing could satisfy. The tile is greyed with `giftCreditWhy`
     * before a line exists, so this is the second of the two sides. */
    !hasGiftCard &&
    (balanceCents ?? 0) < padDueCents;

  /** What the overdraft leaves on the account, in cents and negative:
   *  the authorized amount less the balance it was authorized against. */
  const overdraftAfterCents =
    overdraft === null ? null : overdraft.balanceCents - overdraft.cents;

  const startOverdraftPin = () => {
    if (!overdraftOffered || charging) return;
    odEntryRef.current = "";
    setOdEntry("");
    setOdMsg(null);
    setOdStep("pin");
    /* T313: with PINs off the tap itself is the authorization. */
    if (!withPin) void submitOverdraftPin();
  };

  const cancelOverdraftPin = () => {
    if (odBusyRef.current) return;
    odEntryRef.current = "";
    setOdEntry("");
    setOdMsg(null);
    setOdStep("off");
  };

  /** One key on the modal's PIN pad. The last digit IS Done once the
   *  teacher's PIN length is known, exactly as the discount pad does. */
  const overdraftTap = (key: string) => {
    if (odBusyRef.current || pinLockedFor > 0) return;
    setOdMsg(null);
    const cur = odEntryRef.current;
    const next =
      key === "back"
        ? cur.slice(0, -1)
        : cur.length >= PIN_MAX
          ? cur
          : cur + key;
    odEntryRef.current = next;
    setOdEntry(next);
    if (key !== "back" && pinLength !== null && next.length === pinLength) {
      void submitOverdraftPin();
    }
  };

  /** The PIN, once: a match sets the account line to the whole remaining
   *  due, holds the token beside it and closes the modal; a miss says so
   *  and stays on the pad. The digits are never kept. */
  const submitOverdraftPin = async () => {
    const digits = odEntryRef.current;
    const line = padLine;
    const full = padDueCents;
    if (odBusyRef.current) return;
    if (withPin && (pinLockedFor > 0 || !isPinShape(digits))) return;
    if (line === undefined || full === null || full <= 0) return;
    odBusyRef.current = true;
    setOdBusy(true);
    setOdMsg(null);
    try {
      const res = await fetch("/api/teacher/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        /* T94 review: what this PIN authorizes, signed into the token.
           A discount's token cannot stand in for it, nor it for one. */
        body: JSON.stringify(
          withPin
            ? { pin: digits, purpose: "overdraft" }
            : { purpose: "overdraft" },
        ),
      });
      const body = await res.json().catch(() => ({}));
      odEntryRef.current = "";
      setOdEntry("");
      if (
        res.ok &&
        body?.ok === true &&
        typeof body?.token === "string" &&
        body.token.length > 0
      ) {
        setOverdraft({
          lineId: line.id,
          cents: full,
          balanceCents: balanceCents ?? 0,
          token: body.token,
          teacherName: String(body?.teacher?.name ?? ""),
        });
        setLines((cur) =>
          /* T255: the PIN authorized THIS figure, so it must not follow. */
          cur.map((l) =>
            l.id === line.id ? { ...l, cents: full, whole: false } : l,
          ),
        );
        clearStaleResult();
        dismissPad();
        return;
      }
      if (body?.pinRequired === true) {
        /* T313: PINs were switched on since this page last heard. */
        notePinsRequired(true);
        return;
      }
      if (res.status === 429) {
        const secs = Number(body?.retryAfterSeconds ?? 30);
        setPinLockedUntil(
          Date.now() + (Number.isFinite(secs) ? secs : 30) * 1000,
        );
        setPinNow(Date.now());
        setOdMsg(null);
      } else {
        setOdMsg(String(body?.error ?? "That was not accepted."));
      }
    } catch {
      odEntryRef.current = "";
      setOdEntry("");
      setOdMsg("The server did not answer. Try it again.");
    } finally {
      odBusyRef.current = false;
      setOdBusy(false);
    }
  };

  /* The signed-in teacher's PIN length for THIS pad too, so the last
   * digit submits itself here as it does on the discount pad. */
  useEffect(() => {
    if (odStep !== "pin") return;
    let live = true;
    fetch("/api/teacher")
      .then((r) => (r.ok ? r.json() : null))
      .then((b) => {
        if (!live) return;
        const n = b?.pinLength;
        setPinLength(
          typeof n === "number" &&
            Number.isInteger(n) &&
            n >= PIN_MIN &&
            n <= PIN_MAX
            ? n
            : null,
        );
      })
      .catch(() => {
        if (live) setPinLength(null);
      });
    return () => {
      live = false;
    };
  }, [odStep]);

  /* Escape closes the amount modal, and closes it as CANCEL (never
   * mid-charge). SaleScreen skips its own overlay-close for the same
   * press via onModalChange. */
  useEffect(() => {
    if (padFor === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !charging) cancelPadRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [padFor, charging]);

  /* T43: the reason dialog owns Escape the same way, and closes as
   * Cancel: nothing armed, the draft gone. */
  useEffect(() => {
    if (!reasonOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeReason();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [reasonOpen, closeReason]);

  /* T67 (Pete: "get rid of the feature that forces holding down 'Comp
   * this sale'. the popup is enough friction"): a plain tap opens the
   * reason dialog. Nothing is armed by the tap itself; only Comp in the
   * dialog, with a reason complete and a PIN verified, arms. The 700ms
   * hold that used to gate this (T39.6, T43) is gone with its timer,
   * its click-swallowing ref and the "hold to arm" hint. */
  const openComp = (fromCart = false) => {
    if ((!visible && !fromCart) || charging) return;
    /* T311: who is signed in, for a discount armed with no PIN. */
    fetch("/api/teacher")
      .then((r) => (r.ok ? r.json() : null))
      .then((b) => {
        const t = b?.teacher;
        if (t && typeof t.id === "number") {
          signedInRef.current = { id: t.id, name: String(t.name ?? "") };
        }
      })
      .catch(() => undefined);
    setReasonDraft(EMPTY_COMP_DRAFT);
    setDiscountDraft(EMPTY_DISCOUNT_DRAFT);
    resetCompSteps();
    setReasonOpen(true);
    onModalChange(true);
    setCompCleared(false);
  };
  /** Next on the reason step (T48): on to the PIN. Refused, and the
   *  dialog left on the reason, unless both drafts are complete (T79: a
   *  valid amount or percent; a kind, and the note for trade and
   *  other); the button is disabled on the same test, so this guard is
   *  for a keyboard Enter on an incomplete draft. */
  const toPinStep = () => {
    if (
      !compValid(reasonDraft) ||
      draftDiscount === null ||
      charging ||
      reasonDraft.kind === null
    ) {
      return;
    }
    /* T311: the client's own preset needs no PIN. Armed at once, under
     * the teacher signed in; /api/checkout checks the mark itself. */
    if (presetNoPin) {
      armNoPin();
      return;
    }
    pinEntryRef.current = "";
    setPinEntry("");
    setPinMsg(null);
    setVerified(null);
    setReasonStep("pin");
    /* T313: with PINs off, Apply is the approval. */
    if (!withPin) void submitPin();
  };
  /** Back from the PIN step keeps the reason; the digits go. */
  const backToReason = () => {
    if (pinBusy) return;
    pinEntryRef.current = "";
    setPinEntry("");
    setPinMsg(null);
    setReasonStep("reason");
  };
  /** A key on the PIN step's pad, or the keyboard standing in for it. */
  const pinTap = (key: string) => {
    if (pinBusyRef.current || pinLockedFor > 0) return;
    setPinMsg(null);
    const cur = pinEntryRef.current;
    const next =
      key === "back"
        ? cur.slice(0, -1)
        : cur.length >= PIN_MAX
          ? cur
          : cur + key;
    pinEntryRef.current = next;
    setPinEntry(next);
    /* The last digit IS Done when the teacher's PIN length is known. */
    if (key !== "back" && pinLength !== null && next.length === pinLength) {
      void submitPin();
    }
  };
  /* Read the signed-in teacher's PIN length when the PIN step opens; a
   * local call, not metered. Any failure leaves null and the Done key. */
  useEffect(() => {
    if (reasonStep !== "pin") return;
    let live = true;
    fetch("/api/teacher")
      .then((r) => (r.ok ? r.json() : null))
      .then((b) => {
        if (!live) return;
        const n = b?.pinLength;
        setPinLength(
          typeof n === "number" && Number.isInteger(n) && n >= PIN_MIN && n <= PIN_MAX
            ? n
            : null,
        );
      })
      .catch(() => {
        if (live) setPinLength(null);
      });
    return () => {
      live = false;
    };
  }, [reasonStep]);
  /** Done on the PIN step: one post to /api/teacher/verify. A match
   *  moves to "Comping as <name>" with the token in hand; a miss clears
   *  the digits and says so; the lockout counts down under the dots. */
  const submitPin = async () => {
    const digits = pinEntryRef.current;
    if (pinBusyRef.current) return;
    if (withPin && (pinLockedFor > 0 || !isPinShape(digits))) return;
    pinBusyRef.current = true;
    setPinBusy(true);
    setPinMsg(null);
    try {
      const res = await fetch("/api/teacher/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(withPin ? { pin: digits } : {}),
      });
      const body = await res.json().catch(() => ({}));
      pinEntryRef.current = "";
      setPinEntry("");
      if (
        res.ok &&
        body?.ok === true &&
        typeof body?.teacher?.id === "number" &&
        typeof body?.token === "string" &&
        body.token.length > 0
      ) {
        const who = {
          teacher: { id: body.teacher.id, name: String(body.teacher.name ?? "") },
          token: body.token,
        };
        /* Cancelled while the check was out: nothing arms. */
        if (!reasonOpenRef.current) return;
        if (!withPin) {
          confirmComp(who);
          return;
        }
        setVerified(who);
        setReasonStep("ready");
        return;
      }
      if (body?.pinRequired === true) {
        /* T313: PINs were switched on since this page last heard. */
        notePinsRequired(true);
        return;
      }
      if (res.status === 429) {
        const secs = Number(body?.retryAfterSeconds ?? 30);
        setPinLockedUntil(
          Date.now() + (Number.isFinite(secs) ? secs : 30) * 1000,
        );
        setPinNow(Date.now());
      } else if (res.status === 401) {
        setPinMsg(
          typeof body?.error === "string"
            ? body.error
            : "That PIN does not match any teacher.",
        );
        setPinShake((g) => g + 1);
      } else {
        setPinMsg(
          typeof body?.error === "string"
            ? body.error
            : "That did not go through. Try again.",
        );
      }
    } catch {
      pinEntryRef.current = "";
      setPinEntry("");
      setPinMsg("Could not reach the server. Try again.");
    } finally {
      pinBusyRef.current = false;
      setPinBusy(false);
    }
  };
  /** "Set up or change your PIN": the enrollment form. */
  const toEnrollStep = () => {
    if (pinBusy) return;
    setEnroll(EMPTY_ENROLL);
    setEnrollMsg(null);
    setReasonStep("enroll");
  };
  const backToPin = () => {
    if (enrollBusy) return;
    setEnroll(EMPTY_ENROLL);
    setEnrollMsg(null);
    setReasonStep("pin");
  };
  /** T80 (Pete: "there should be an additional box to re-enter and
   *  verify the new PIN"): the second box must match, here and at the
   *  route. The quiet line shows only once both boxes hold something,
   *  so it does not accuse a half-typed PIN. */
  const enrollMismatch =
    enroll.pin.length > 0 &&
    enroll.confirm.length > 0 &&
    enroll.pin !== enroll.confirm;
  const enrollValid =
    enroll.username.trim().length >= 3 &&
    enroll.password.length > 0 &&
    isPinShape(enroll.pin) &&
    enroll.confirm === enroll.pin;
  /** Save PIN: one post to /api/teacher/enroll with the Mindbody login
   *  and the chosen PIN. Success returns to the PIN step with the name
   *  Mindbody gave; the password is dropped either way. */
  const submitEnroll = async () => {
    if (enrollBusy || !enrollValid) return;
    setEnrollBusy(true);
    setEnrollMsg(null);
    const sent = enroll;
    try {
      const res = await fetch("/api/teacher/enroll", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          username: sent.username.trim(),
          password: sent.password,
          pin: sent.pin,
          confirm: sent.confirm,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (res.ok && body?.ok === true && body?.teacher) {
        setEnroll(EMPTY_ENROLL);
        setEnrollMsg(null);
        pinEntryRef.current = "";
        setPinEntry("");
        setPinMsg(`PIN set for ${String(body.teacher.name ?? "you")}. Enter it to go on.`);
        setReasonStep("pin");
        return;
      }
      /* A taken PIN (409) was a good sign-in: keep the password so the
       * fix is another PIN, and clear both PIN boxes so the fix is
       * typing a new one twice (T80). Any other refusal drops the
       * password instead. */
      if (res.status === 409) {
        setEnroll((e) => ({ ...e, pin: "", confirm: "" }));
      } else {
        setEnroll((e) => ({ ...e, password: "" }));
      }
      if (res.status === 429) {
        const secs = Number(body?.retryAfterSeconds ?? 30);
        setEnrollMsg({
          text: `Too many attempts. Try again in ${Number.isFinite(secs) ? secs : 30}s.`,
          ok: false,
        });
      } else {
        setEnrollMsg({
          text:
            typeof body?.error === "string"
              ? body.error
              : "Could not set that PIN. Try again.",
          ok: false,
        });
      }
    } catch {
      setEnroll((e) => ({ ...e, password: "" }));
      setEnrollMsg({ text: "Could not reach the server. Try again.", ok: false });
    } finally {
      setEnrollBusy(false);
    }
  };
  /** Discount (or Comp) on the ready step: arm the discount WITH its
   *  reason and the verified teacher. The button exists only on that
   *  step, so this guard is for a stray keyboard Enter. */
  /** T311: whether the draft is the attached client's own preset, which
   *  arms with no PIN. */
  const presetNoPin =
    staffMark !== null &&
    clientId !== null &&
    staffMark.clientId === clientId &&
    isStaffPresetKind(reasonDraft.kind) &&
    reasonDraft.kind === (staffMark.kind === "teacher" ? "teacher" : "cleaner") &&
    draftDiscount !== null &&
    draftDiscount.mode === "percent" &&
    draftDiscount.value === STAFF_DISCOUNT_PERCENT;
  const armNoPin = () => {
    const reason = draftToReason(reasonDraft);
    if (reason === null || draftDiscount === null || clientId === null) return;
    setLines((cur) =>
      cur.length === 1 && cur[0]?.whole === true ? cur : [],
    );
    dismissPad();
    setComp({
      discount: draftDiscount,
      reason,
      teacher: signedInRef.current ?? { id: 1, name: "the teacher signed in" },
      token: "",
      noPin: { clientId },
    });
    setCompCleared(false);
    clearStaleResult();
    closeReason();
  };
  const confirmComp = (who = verified) => {
    const reason = draftToReason(reasonDraft);
    if (
      reason === null ||
      !compValid(reasonDraft) ||
      draftDiscount === null ||
      /* T102: and never the 100% case with a card on the ticket. */
      fullBlockedByGiftCard ||
      charging ||
      who === null
    ) {
      return;
    }
    /* The discount moves the total, so no tender line entered against
     * the old one survives it (the discountKey effect does the same),
     * except T255's whole-sale line, which follows the new total. The
     * comped flag is the CURRENT discount's here, so the 100% case is
     * left to the effect, which reads the armed one. */
    setLines((cur) =>
      cur.length === 1 && cur[0]?.whole === true ? cur : [],
    );
    dismissPad();
    setComp({
      discount: draftDiscount,
      reason,
      teacher: who.teacher,
      token: who.token,
    });
    setCompCleared(false);
    clearStaleResult();
    closeReason();
  };
  /* T48: the keyboard stands in for the PIN pad on the PIN step only.
   * The enroll step has real inputs and the reason step its note field,
   * so neither is listened to here. */
  const reasonStepRef = useRef(reasonStep);
  reasonStepRef.current = reasonStep;
  useEffect(() => {
    if (!reasonOpen || reasonStep !== "pin") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (/^[0-9]$/.test(e.key)) pinTap(e.key);
      else if (e.key === "Backspace") pinTap("back");
      else if (e.key === "Enter") void submitPin();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    /* pinTap and submitPin read refs, so the closure is never stale. */
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reasonOpen, reasonStep, pinLockedFor > 0]);
  /** T79: why the cart cannot take a discount right now, or null: a
   *  package line (Mindbody ignores a discount on one). Read at the tap
   *  and shown in the quiet line rather than opening the dialog. */
  /* T102: a gift card no longer blocks the dialog. Pete, told the custom
     amount card would be refused by construction: "NO. the gift card can
     be discounted regardless. Mindbody UI lets you do that." What a
     discounted card is actually worth is Mindbody's answer, asserted per
     card in the rehearsal before anything is charged. */
  const discountBlock = freeCredit !== null
    ? /* T259: it is already free; the route refuses a discount too. */
      "This credit is given at no charge already."
    : hasCredit
    ? /* T256: credit is money on the account; a discount would hand over
         more than was paid. The route refuses it too. */
      "Account credit cannot be discounted."
    : discountRefusal(saleLines.map((l) => ({ type: l.item.type })));
  const [discountRefused, setDiscountRefused] = useState<string | null>(null);
  useEffect(() => {
    if (discountBlock === null) setDiscountRefused(null);
  }, [discountBlock]);
  /** Tap on Discount this sale: an armed discount is removed (the
   *  reason goes with it; the next tap asks again), an unarmed one
   *  opens the dialog, unless the cart refuses one. */
  const compClick = () => {
    if (discounted) {
      setComp(null);
      clearStaleResult();
    } else if (discountBlock !== null) {
      setDiscountRefused(discountBlock);
    } else {
      setDiscountRefused(null);
      openComp();
    }
  };
  /* T311: the Cart screen's Discount control. A bump opens this dialog
   * from the cart (the control itself removes an armed discount and
   * says why when the ticket refuses one). */
  const lastAsk = useRef(discountAsk);
  useEffect(() => {
    if (discountAsk === lastAsk.current) return;
    lastAsk.current = discountAsk;
    if (discounted || discountBlock !== null) return;
    openComp(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [discountAsk]);
  useEffect(() => {
    onDiscountBlock(discountBlock);
  }, [discountBlock, onDiscountBlock]);

  /* ONE shared quiet line under the tender: the first real problem with
   * what is on screen, else what is still owed, else the detail of what
   * is armed. The full reason also sits on each control's title attr. */
  const tenderNote = comp !== null && comped
    ? /* The canvas's line (0.2): the sale is on the studio, and since
         T43 the reason sits beside it so what was written is on the
         surface before Charge. */
      `Comped: ${compReasonLine(comp.reason)}. By ${comp.teacher.name}.`
    : comp !== null && firstLineProblem === null && (dueCents === null || dueCents <= 0 || lines.length === 0)
      ? /* T79: a partial discount, before a tender is chosen: what is
           off and why, then the ordinary lines take over. */
        `Discount ${money(armedCents / 100)} (${discountPercentLabel(
          comp.discount,
          armedCents / 100,
          compAmount,
        )}): ${compReasonLine(comp.reason)}. By ${comp.teacher.name}.` +
        (dueCents !== null && dueCents > 0 && lines.length === 0
          ? ` ${money(dueCents / 100)} to pay.`
          : "")
    : discountRefused !== null
      ? discountRefused
    : compCleared
      ? "Discount was cleared."
    : firstLineProblem !== null
      ? firstLineProblem
      : dueCents !== null && dueCents > 0 && lines.length >= 2
        ? /* Both slots are taken, so the fix is an amount, not another
             source. */
          `${money(dueCents / 100)} is still unpaid. Adjust an amount, or remove a part.`
        : dueCents !== null && dueCents > 0 && lines.length > 0
          ? `Add a source for the remaining ${money(dueCents / 100)}.`
          : lines.length === 0
            ? /* T279: with the card reader ready, a missing card on file
                 is no reason to stop anyone, so the line stays quiet. */
              (reader.status?.enabled === true && reader.status.ready) || !client
              ? ""
              : cardReason !== null
              ? /card on file/i.test(cardReason)
                ? cardReason
                : `Card on file: ${cardReason}`
              : /* Only for a credit source that is actually on screen: a
                   reason for an absent control explains nothing. */
                creditVisible && creditReason !== null
                ? `Account: ${creditReason}`
                : (cardDetail ?? "")
            : "";

  /* T39.8 dropped T33's tile icons for 1a's plain tiles; T51 brings a
     glyph back beside each name at Pete's ask ("'Card', 'Cash' and
     'Account' should have icons next to them"). The label text is as it
     was; the icon rides in the name span and inherits its colour. */
  /* T279 (Pete, after the first live reader sale, 2026-11-22: "Card
     should be 'Card on file'. Account shouldn't be in the payment
     already (ESPECIALLY WHEN THE CLIENT HAS NO CREDIT!) ... it's also
     not in a good order and it's weird with an odd amount of buttons").
     The order is how a student most often pays: the card reader, the
     card on file, cash, a gift card. Account LEADS only when it holds a
     balance; an empty account goes LAST, because T94's overdraft is still
     reached through it, and its note says so. An odd count never leaves
     an empty cell: the account (else the last tile) takes the full row,
     `pay-tile-wide`. */
  /* T280 (Pete, same day: "stored card should be first if there is a
     stored card. should also display last 4 digits ... account should
     not be selected on its own, teacher should have to select it"). A
     usable card on file leads; otherwise the card reader does. Account
     is always LAST now, its balance on its badge, since nothing puts it
     on the payment by itself any more. */
  const storedCardFirst = cardDetail !== null;
  const readerTile = reader.status?.enabled
    ? [{ s: "reader" as TenderSource, label: "Card reader", icon: <CardIcon /> }]
    : [];
  /* T283 (Pete: "lets just make manual card entry its own button always
     so we dont have to have the extra wide account button"). Card on
     file is its own tile, offered only with a client attached (a walk-in
     has no card on file); T93's typed card is ALWAYS its own tile, the
     whole of it opening the card entry. */
  const storedTile = client
    ? [{ s: "storedcard" as TenderSource, label: "Card on file", icon: <CardIcon /> }]
    : [];
  const sources: { s: TenderSource; label: string; icon: ReactNode }[] = [
    /* T227: the Square Terminal, drawn only while the switch is on. */
    ...(storedCardFirst ? [...storedTile, ...readerTile] : [...readerTile, ...storedTile]),
    /* T285 (Pete: "cash should always be before manual card entry"). */
    { s: "cash", label: "Cash", icon: <CashIcon /> },
    { s: "typedcard", label: "Manual card entry", icon: <CardIcon /> },
    /* T83: always offered. A gift card needs no client and no card on
       file, so there is no state in which it is unusable for a reason
       worth greying it with; what it needs is the number, which its
       modal asks for. */
    { s: "giftcard", label: "Gift card", icon: <GiftCardIcon /> },
    ...(creditVisible
      ? [{ s: "credit" as TenderSource, label: "Account", icon: <AccountIcon /> }]
      : []),
  ];
  const wideSource: TenderSource | null =
    sources.length > 3 && sources.length % 2 === 1
      ? creditVisible
        ? "credit"
        : (sources[sources.length - 1]?.s ?? null)
      : null;

  /* The three figures (0.2): Due is settled once the lines cover the
   * total with at least one line present (or the sale is comped), and
   * Change is loud whenever cash was over-tendered. */
  const dueSettled = comped || freeCredit !== null
    ? total !== null
    : dueCents === 0 && lines.length > 0;

  /**
   * The one control that moves money, at the payment column's foot (T85:
   * the bar it used to be portalled into is gone), so it is gated by the
   * `chargeable` of this very render. T82: it reads "Finalize Sale" in
   * every state, with no amount and no count (Pete: "the Charge/Comp
   * button should always say 'Finalize Sale' ... No need for it to
   * contain the total items and dollar amount"). The figures above and
   * the quiet line beside it carry the numbers; a button that changed
   * its word and its figure with the tender was three labels for one
   * act. Not `disabled` but aria-disabled, like the shelf's Pay, so its
   * title can say why it cannot be tapped; the click guard and
   * doCharge's own checks refuse the tap either way. The label a screen
   * reader and the tooltip get when it IS armed is still the full
   * sentence (`chargeLabel`: "Charge $43.50", "Comp $107.45"), so what
   * the tap will do is never hidden, only off the face of the button.
   */
  /* T259: the one exception: a credit given at no charge moves no
   * money, so its button says what it does, "Give $10.00 credit". */
  const primaryLabel =
    freeCredit !== null
      ? `Give ${money(freeCredit.cents / 100)} credit`
      : "Finalize Sale";
  /* T241 review: for a moment after the student's pick moved the tender,
   * Finalize ignores taps, so the teacher sees the new method (the
   * sentence is highlighted meanwhile) before charging it. */
  const primaryOn = dueSettled && chargeable && !tenderPick.settling;
  const primaryWhy = primaryOn
    ? null
    : tenderPick.settling
      ? "The customer just changed how they are paying"
    : outcomeOpen
      ? "The last charge needs checking first. Tap Understood when you have."
    : ticketHeld
      ? "A charge for a client on this ticket may have gone through. Read it above and tap Understood."
    : charging
      ? "Charging..."
      : partialLock !== null
        ? partialLock
      : total === null
        ? pricing
          ? "Pricing with Mindbody..."
          : "No total to pay yet"
        : dueCents !== null && dueCents > 0
          ? /* T82 review: with nothing tendered the quiet line is not a
               reason -- it is the card detail ("Card ...4242"), which is
               what this title then read. The Due figure and the button's
               own "Due $107.45" are both gone, so the ONLY place left
               that says what is unpaid and what to do about it is this
               title. Say both. With a line already in the tender the
               quiet line does name the remainder or the problem, and it
               stays the title. */
            lines.length === 0
            ? `${money(dueCents / 100)} still to pay. Choose how they are paying.`
            : tenderNote || `${money(dueCents / 100)} still to pay`
          : firstLineProblem ?? (lines.length === 0 && !comped ? "Choose how they are paying" : "Not ready to charge");
  const primary =
    result?.kind === "paid" ? (
      /* T70 (Payment.dc.html): after the write the primary fills --ok
         with the check and "Charged" and the amount, inert: the done
         block above carries Done. Only a completed sale reaches it;
         suppression is never success and never fills green. */
      <span className="pay-primary done" role="status">
        <CheckIcon />
        <span>
          {result.credit?.noCharge ? "Given" : result.comped ? "Comped" : "Charged"}
        </span>
        <span className="btn-amt">
          {money(result.credit?.noCharge ? result.credit.amount : result.total)}
        </span>
      </span>
    ) : (
      <button
        className={
          (primaryOn ? "pay-primary" : "pay-primary off") +
          (charging ? " busy" : "")
        }
        aria-disabled={!primaryOn}
        aria-label={primaryOn ? chargeLabel : `${primaryLabel}: ${primaryWhy ?? ""}`}
        title={primaryOn ? chargeLabel : (primaryWhy ?? undefined)}
        onClick={() => {
          if (!primaryOn) return;
          onPrimaryTap();
        }}
      >
        {charging ? (
          /* One word through the whole tap: the spinner says the write is
             in flight, the label does not change under the thumb. */
          <>
            <span className="spinner" aria-label="working" />
            <span>{primaryLabel}</span>
          </>
        ) : (
          <span>{primaryLabel}</span>
        )}
      </button>
    );

  return (
    <>
      {/* T39.6: the payment surface, the middle column in pay mode and
          hidden (not unmounted) in shelf mode, so T35's state lives on
          across Back to items. The `hidden` attribute is the whole
          mechanism; .sale-pay[hidden] backs it in the CSS. */}
      <div className="sale-pay" hidden={!visible}>
        <div className="pay-surface">
          {notice}

          {result?.kind === "paid" ? (
            /* T39.7: the prototype's done shape (plan 0.3), for the ONE
               branch that is a completed sale: the check, the charged
               line, and the change from the drawer, which is the figure
               a teacher most needs after a cash sale. The summary and the
               sale id stay under it; the button is Done, not New sale,
               and still returns to the roster (T33). Suppression never
               reaches this branch. */
            <div className="pay-done" role="status">
              <span className="pay-done-check" aria-hidden="true">
                <CheckIcon />
              </span>
              <p className="pay-done-title">
                {result.credit?.noCharge ? "Credit given" : "Sale complete"}
              </p>
              <p className="pay-done-charged">
                {result.credit?.noCharge ? (
                  "No charge, nothing taken"
                ) : (
                  <>
                    {result.comped ? "Comped" : "Charged"} {money(result.total)}{" "}
                    {"\u00b7"} {result.count} {result.count === 1 ? "item" : "items"}
                  </>
                )}
                {result.changeCents > 0 ? (
                  <span className="pay-done-change">
                    Change {money(result.changeCents / 100)} from the drawer
                  </span>
                ) : null}
              </p>
              {giftIdBlock(result.giftCards)}
              {result.credit ? (
                /* T256: the credit, and the balance Mindbody reported
                   after it, read fresh by the route. */
                <div className="pay-done-credit">
                  <span className="pay-done-credit-label">
                    {result.credit.noCharge
                      ? `${money(result.credit.amount)} credit given.`
                      : `${money(result.credit.amount)} added to their account`}
                  </span>
                  <span className="pay-done-credit-balance">
                    {result.credit.balanceAfter !== null
                      ? `Balance now ${money(result.credit.balanceAfter)}`
                      : "Balance not read back"}
                  </span>
                  <span className="pay-done-credit-note">
                    Read from Mindbody after the sale.
                  </span>
                  {result.credit.noCharge ? (
                    /* T259: whether the reason reached their profile. A
                       filing that did not land is amber, never an error:
                       the credit stands either way. */
                    <span
                      className={
                        result.credit.noCharge.noted
                          ? "pay-done-credit-note"
                          : "pay-done-credit-note actor-note"
                      }
                      role={result.credit.noCharge.noted ? undefined : "alert"}
                    >
                      {result.credit.noCharge.noted
                        ? `Given by ${result.credit.noCharge.teacher || "you"}. The reason is filed on their profile.`
                        : `Given by ${result.credit.noCharge.teacher || "you"}. The reason was NOT filed on their profile${
                            result.credit.noCharge.noteProblem
                              ? ` (${result.credit.noCharge.noteProblem})`
                              : ""
                          }: add it in Mindbody by hand.`}
                    </span>
                  ) : null}
                </div>
              ) : null}
              {result.compReason ? (
                /* T43: the reason, under the charged line, so the done
                   screen says why the sale was on the studio. T79: a
                   partial discount names its figure and share. */
                <>
                  <p className="pay-done-reason">
                    {result.comped
                      ? `Comped: ${compHeadline(result.compReason)}`
                      : `Discount ${money(result.discount?.amount ?? 0)} (${
                          result.discount?.percent ?? ""
                        }): ${compHeadline(result.compReason)}`}
                  </p>
                  {result.compReason.detail ? (
                    <p className="pay-done-reason-detail">
                      {result.compReason.detail}
                    </p>
                  ) : null}
                </>
              ) : null}
              <p className="pay-done-line">{result.summary}</p>
              {result.detail ? (
                <p className="pay-done-detail">{result.detail}</p>
              ) : null}
              {result.actorNote ? (
                /* T49: the sale stands; who Mindbody recorded it under
                   is the one thing that differs, and it is said. */
                <p className="pay-done-detail actor-note">{result.actorNote}</p>
              ) : null}
              {result.enrolments.map((e, i) => (
                /* T219: the place a sold pass came with. A place that did
                   not happen is amber and says to book it by hand. */
                <p
                  key={i}
                  className={`pay-done-detail${e.ok ? "" : " actor-note"}`}
                  role={e.ok ? undefined : "alert"}
                >
                  {e.sentence}
                </p>
              ))}
              {result.receiptLine ? (
                /* T53: emailed only when confirmed, else requested. */
                <p className="pay-done-detail pay-done-receipt">
                  {result.receiptLine}
                </p>
              ) : null}
              {pendingResult ? (
                /* T88: the check-in this sale was for. A failure is a
                   stop, not a detail: the money moved and the student is
                   still not in the class. */
                pendingResult.ok ? (
                  <p className="pay-done-detail">{pendingResult.text}</p>
                ) : (
                  <div className="sale-stop pay-done-pending" role="alert">
                    {pendingResult.text}
                  </div>
                )
              ) : null}
              {/* Done means the sale is finished, so it goes back to the
                  roster (Pete, fourth live test): the counter's resting
                  screen is the sign-in view, not an empty cart. The
                  receipt is cleared first so reopening Buy starts clean. */}
              <button
                className={holdingGiftIds ? "pay-done-btn off" : "pay-done-btn"}
                aria-disabled={holdingGiftIds}
                title={
                  holdingGiftIds
                    ? "Write the gift card id on the card first"
                    : undefined
                }
                onClick={() => {
                  /* T102: inert, not hidden, while an id is unwritten. */
                  if (holdingGiftIds) return;
                  setResult(null);
                  onDone();
                }}
              >
                Done
              </button>
            </div>
          ) : (
            <>
              {/* T82: two figures, not three (Pete: "Remove the 'Due'
                  section at the bottom right"). Total is the server's and
                  Change is over-tendered cash, lit only when there is
                  any. What is still unpaid is said in words by the quiet
                  line in the foot and by Finalize Sale's title, which is
                  where a teacher who cannot charge looks for the why. */}
              <div className="pay-figures">
                <div className="pay-fig">
                  <span className="pay-fig-label">Total</span>
                  <span className="pay-fig-amt">
                    {total !== null ? money(total) : "--"}
                  </span>
                </div>
                <div
                  className={changeCents > 0 ? "pay-fig change" : "pay-fig"}
                >
                  <span className="pay-fig-label">Change</span>
                  <span className="pay-fig-amt">
                    {money(changeCents / 100)}
                  </span>
                </div>
              </div>

              {/* T35: tapping a source ADDS a line for the whole remaining
                  due, clamped by that source's rule. The tiles (0.2) carry
                  T35's reason when a source cannot add a line, never
                  hidden; Credit is absent when there is no balance (T33)
                  and wears it as a badge when there is. */}
              {/* T83: four tiles do not fit one row of a payment column
                  at 834px, so the row becomes a 2x2 grid at four and
                  stays one row at three (no credit). The tiles keep
                  their 96px and their dividers either way. */}
              <div
                className={
                  sources.length > 3 ? "pay-tiles wrap" : "pay-tiles"
                }
                aria-label="Payment sources"
              >
                {sources.map(({ s, label, icon }) => {
                  if (s === "typedcard") {
                    /* T283: the typed card's own tile. */
                    const why = addReason("typedcard");
                    const manualOff = why !== null;
                    return (
                      <button
                        key={s}
                        className={
                          (manualOff ? "pay-tile off" : "pay-tile") +
                          (usedSources.has("typedcard") ? " in" : "") +
                          (s === wideSource ? " pay-tile-wide" : "") +
                          " with-mark"
                        }
                        disabled={manualOff || charging || tenderHeld}
                        onClick={openCardEntry}
                        title={why ?? "Type a card number for this sale"}
                      >
                        <span className="pay-tile-name">
                          {icon}
                          {label}
                        </span>
                        <span className="pay-tile-reason">
                          {why ?? "Type the card number"}
                        </span>
                        {/* T282: the keypad glyph on the right, as on
                            "Card on file". Not a second button: the
                            whole tile already opens the card entry. */}
                        <span
                          className={
                            usedSources.has("typedcard")
                              ? "pay-tile-mark pay-keypad on"
                              : "pay-tile-mark pay-keypad"
                          }
                          aria-hidden="true"
                        >
                          <KeypadIcon />
                        </span>
                      </button>
                    );
                  }
                  const reason = addReason(s);
                  /* Layout plan 2.7: tapping Cash when a cash line is
                     already in the payment opens THAT line's keypad
                     rather than refusing, so Exact / $5 / $10 / $20 stay
                     one tap from the surface. Card and Credit keep T35's
                     refusal with its reason: their amount is a clamp,
                     and the keypad is a tap away on the line itself. */
                  /* T94: Account reopens its keypad the same way, which
                     is Pete's second door into the overdraft ("by
                     clicking the Account button again after all its
                     credit is used"). */
                  const reopen =
                    (s === "cash" &&
                      cashLine !== undefined &&
                      reason === "Already in the payment") ||
                    (s === "credit" &&
                      creditLine !== undefined &&
                      reason === "Already in the payment");
                  const off = reason !== null && !reopen;
                  /* T82: the note carries INFORMATION or nothing. T35's
                     reason when a tile cannot add a line stays, and so
                     does the cash tile's "tap to change it"; the three
                     amount notes are gone (Pete: "Remove the 'Take $230
                     in cash' line"), with "Applies first", which was
                     rule 1's word and is no longer true of credit. The
                     amount a tap adds is the remaining due, which the
                     figures and the quiet line already carry. Credit
                     keeps its balance badge. */
                  const shown = off
                    ? reason
                    : reopen
                      ? "In the payment. Tap to change it."
                      : /* T94: an empty account says so and stays
                           usable; the modal is where the overdraft is
                           authorized. */
                        s === "credit"
                        ? creditNote
                        : /* T280: the card's last four on its tile, and
                             what the Terminal takes on the reader's. */
                          s === "storedcard" && card && !card.expired
                          ? `****${card.lastFour}`
                          : s === "reader"
                            ? "Cards, Apple Pay, Google Pay"
                            : null;
                  /* In the payment: the selected marker (--accent-bg and
                     the 4px accent edge), whether or not the tile can
                     still take a tap. */
                  const inPayment = usedSources.has(s);
                  /* T283: T93's keypad square on the Card tile is gone;
                     the typed card is its own tile ("Manual card entry"). */
                  const tile = (
                    <button
                      key={s}
                      className={
                        (off ? "pay-tile off" : "pay-tile") +
                        (inPayment ? " in" : "") +
                        (s === wideSource ? " pay-tile-wide" : "") +
                        (s === "reader" ? " with-mark" : "")
                      }
                      disabled={off || charging || tenderHeld}
                      onClick={() =>
                        reopen && s === "cash" && cashLine !== undefined
                          ? openPad(cashLine.id)
                          : reopen && s === "credit" && creditLine !== undefined
                            ? openPad(creditLine.id)
                          : /* T83: the gift card asks for its number
                               first; every other source adds its line
                               on the tap. */
                            s === "giftcard"
                            ? openGift()
                            : addLine(s)
                      }
                      title={
                        reason ??
                        (s === "credit"
                          ? creditLabel
                          : s === "storedcard"
                            ? (cardDetail ?? "Card on file")
                            : s === "giftcard"
                              ? "Gift card: enter the number and check the balance"
                              : "Cash")
                      }
                    >
                      <span className="pay-tile-name">
                        {icon}
                        {label}
                      </span>
                      {shown ? (
                        <span className="pay-tile-reason">{shown}</span>
                      ) : null}
                      {s === "credit" && balance !== null ? (
                        <span
                          className={
                            balance > 0
                              ? "pay-tile-badge"
                              : balance < 0
                                ? "pay-tile-badge owed"
                                : "pay-tile-badge empty"
                          }
                        >
                          {money(balance)}
                        </span>
                      ) : null}
                      {s === "reader" ? (
                        <span className="pay-tile-mark pay-tile-square" aria-hidden="true">
                          <SquareMark />
                        </span>
                      ) : null}
                    </button>
                  );
                  return tile;
                })}
              </div>

              {/* T70: the body under the cards (Payment.dc.html): the
                  tender rows, the hint, the receipt row, the notices and
                  the foot, padded as a group; the figures and the cards
                  above run edge to edge. */}
              <div className="pay-body">
              {lines.length > 0 ? (
                <div className="tender-lines" aria-label="Payment lines">
                  {lines.map((line, i) => {
                    const covers = coverage[i] ?? 0;
                    return (
                      <div
                        className={
                          lineReasons[i] ? "tender-line bad" : "tender-line"
                        }
                        key={line.id}
                      >
                        <span className="tender-src-name">
                          {lineName(line)}
                          {/* Over-tendered cash: what the line actually
                              covers, under the name (0.2). Only cash can
                              exceed its coverage; the surplus is Change. */}
                          {line.cents > covers ? (
                            <span className="tender-sub">
                              covers {money(covers / 100)}
                            </span>
                          ) : null}
                          {/* T94: an authorized overdraft is never
                              silent. What it leaves on the account, and
                              whose PIN allowed it. */}
                          {overdraft !== null &&
                          overdraft.lineId === line.id &&
                          overdraftAfterCents !== null ? (
                            <span className="tender-sub warn-sub">
                              balance after -
                              {money(Math.abs(overdraftAfterCents) / 100)}
                              {overdraft.teacherName
                                ? `, by ${overdraft.teacherName}`
                                : ""}
                            </span>
                          ) : null}
                        </span>
                        <button
                          className={
                            padFor === line.id ? "tender-amt on" : "tender-amt"
                          }
                          disabled={charging || tenderHeld}
                          onClick={() => openPad(line.id)}
                          aria-label={`${sourceLabel(line.source)} amount ${money(line.cents / 100)}, tap to change`}
                          title="Tap to change this amount"
                        >
                          {money(line.cents / 100)}
                        </button>
                        <button
                          className="tender-x"
                          disabled={charging || tenderHeld}
                          onClick={() => removeLine(line.id)}
                          aria-label={`Remove the ${sourceLabel(line.source)} payment`}
                          title="Remove this payment"
                        >
                          <CloseIcon />
                        </button>
                      </div>
                    );
                  })}
                </div>
              ) : null}

              {/* T93 review: one typed card, one authorization per cart.
                  Said in words under the tender line it belongs to, before
                  the tap that charges them (Pete: "Allow two charges").
                  Tokens only, 16px. */}
              {typedCharges !== null ? (
                <p className="tender-note" role="status">
                  {typedCharges.words}
                </p>
              ) : null}

              <p className="pay-hint">
                {freeCredit !== null
                  ? /* T259 */
                    `Nothing to collect: ${money(freeCredit.cents / 100)} of credit is given at no charge by ${freeCredit.teacherName || "you"}. Reason: ${freeCredit.reason}`
                  : lines.length > 0
                  ? "Tap an amount to change it."
                  : "Choose how they are paying."}
              </p>

              {/* T53: the receipt toggle (Pete: "receive an email
                  receipt"). The filter-toggle idiom, 64px, accent while
                  on; off and disabled with its reason when there is
                  nobody to email, no address or no opt-in. A discount
                  never disables it (T82).

                  T82 also draws the state (Pete: "'Email reciept' should
                  have a checkbox to the left of it to indicate when its
                  toggled on and off in addition to the color change"):
                  a 24px square on the rule, filled with the accent and
                  the check when on. Drawn from tokens, not a native
                  checkbox, because a native one cannot be coloured in
                  both palettes and cannot be told not to take a tap of
                  its own inside the button. It is decoration over
                  aria-pressed, which is what a screen reader reads. */}
              <button
                type="button"
                className={
                  sendEmail ? "receipt-toggle on" : "receipt-toggle"
                }
                aria-pressed={sendEmail}
                /* T259: a credit given at no charge sends no receipt. */
                hidden={freeCredit !== null}
                disabled={receipt.why !== null || charging}
                title={receipt.why ?? "Email a receipt for this sale"}
                onClick={() => setWantReceipt((v) => !v)}
              >
                <span className="receipt-toggle-name">
                  <span
                    className={sendEmail ? "receipt-box on" : "receipt-box"}
                    aria-hidden="true"
                  >
                    {sendEmail ? <CheckIcon /> : null}
                  </span>
                  Email receipt
                </span>
                <span className="receipt-sub">
                  {receipt.why !== null
                    ? receipt.why
                    : sendEmail
                      ? `to ${receipt.email}`
                      : "Off"}
                </span>
              </button>

              {/* Bug-1 branch (b): no client, no house client, so Mindbody
                  could not price the cart and there is no total to charge.
                  The local estimate on the ticket is never chargeable. */}
              {cart.length > 0 && !pricing && priced?.needsClient ? (
                <p className="muted-note">{NEEDS_HOUSE_CLIENT_LINE}</p>
              ) : null}

              {/* T253: a client on this ticket held by a charge that may
                  have gone through, on this iPad or any other (the
                  server's record) or in the roster's own tab record.
                  Shown before Finalize, which waits on its Understood. */}
              {ticketHolds.map((h) => (
                <div key={h.id} className="sale-stop pay-split" role="alert">
                  <p className="pay-split-head">
                    {h.kind === "pending"
                      ? `A charge for ${ticketNameOf(h.clientId)} started at ${new Date(
                          h.createdAt,
                        ).toLocaleTimeString([], {
                          hour: "numeric",
                          minute: "2-digit",
                        })} and has not answered yet.`
                      : `A charge for ${ticketNameOf(h.clientId)} at ${new Date(
                      h.createdAt,
                    ).toLocaleTimeString([], {
                      hour: "numeric",
                      minute: "2-digit",
                    })} ${
                      h.kind === "sold-nothing"
                        ? "took a payment and sold nothing"
                        : h.kind === "partial"
                          ? "was only partly sold"
                          : "may or may not have gone through"
                    }.`}
                  </p>
                  {h.message ? (
                    <p className="pay-split-why">{h.message}</p>
                  ) : null}
                  {h.saleId ? (
                    <p className="pay-split-why">{`Sale ${h.saleId}.`}</p>
                  ) : null}
                  <p className="pay-split-why">
                    {h.kind === "pending"
                      ? "Another iPad (or this one, before it reloaded) is waiting on Mindbody for it. Finalize Sale waits until it has answered."
                      : "Check it in Mindbody before charging them again. Finalize Sale waits until you tap Understood."}
                  </p>
                  {h.kind === "pending" ? (
                    <button
                      className="class-change pay-dismiss"
                      disabled={holdAckBusy}
                      onClick={() => void loadTicketHolds()}
                    >
                      Check again
                    </button>
                  ) : (
                    <button
                      className="class-change pay-dismiss"
                      disabled={holdAckBusy}
                      onClick={() => void acknowledgeTicketHold([h.id])}
                    >
                      Understood
                    </button>
                  )}
                </div>
              ))}
              {holdAckNote !== null ? (
                <p className="sale-stop" role="status">
                  {holdAckNote}
                </p>
              ) : null}
              {/* T253 review (4): a walk-in sale that may have gone
                  through, studio-wide. Read on every walk-in ticket; it
                  never holds Finalize (a block on the house client would
                  stop every walk-in sale), it asks the teacher to look. */}
              {walkinNotes.map((n) => (
                <div key={n.id} className="pass-note pay-split" role="status">
                  <p className="pay-split-head">
                    {`A walk-in sale at ${new Date(n.createdAt).toLocaleTimeString(
                      [],
                      { hour: "numeric", minute: "2-digit" },
                    )} may have gone through. Check Mindbody before ringing up a walk-in again.`}
                  </p>
                  {n.message ? (
                    <p className="pay-split-why">{n.message}</p>
                  ) : null}
                  {n.saleId ? (
                    <p className="pay-split-why">{`Sale ${n.saleId}.`}</p>
                  ) : null}
                  <button
                    className="class-change pay-dismiss"
                    disabled={holdAckBusy}
                    onClick={() => void acknowledgeWalkinNote(n.id)}
                  >
                    Understood
                  </button>
                </div>
              ))}
              {ticketLocal.map((r) => (
                <div
                  key={`local-${r.clientId}`}
                  className="sale-stop pay-split"
                  role="alert"
                >
                  <p className="pay-split-head">
                    {r.stage === "charging"
                      ? `A charge for ${r.name} from Pay and check in had not answered when it was last seen. It may have gone through.`
                      : r.stage === "sold-nothing"
                        ? `A charge for ${r.name} from Pay and check in took a payment and sold nothing.`
                        : r.stage === "attach-failed"
                          ? `${r.name} was charged from Pay and check in, but the pass was not attached to the visit.`
                          : `A charge for ${r.name} from Pay and check in may or may not have gone through.`}
                  </p>
                  {r.message && r.stage !== "charging" ? (
                    <p className="pay-split-why">{r.message}</p>
                  ) : null}
                  <p className="pay-split-why">
                    Check it in Mindbody before charging them again.
                  </p>
                  <button
                    className="class-change pay-dismiss"
                    disabled={holdAckBusy}
                    onClick={() =>
                      void acknowledgeTicketHold(
                        r.serverHoldIds ?? [],
                        r.clientId,
                      )
                    }
                  >
                    Understood
                  </button>
                </div>
              ))}

              {result?.kind === "suppressed" ? (
                /* Suppression is never success: amber, no check, the
                   cart and the tender untouched. A dry run takes the
                   canvas's word for it ("Sale rehearsed", plan 0.3), which
                   is exactly what a dry run is; a write-guard suppression
                   is not a rehearsal and keeps its own wording. */
                <div className="pass-note t-suppressed" role="status">
                  {result.mode === "dry-run" ? (
                    <p className="pay-rehearsed">Sale rehearsed</p>
                  ) : null}
                  {result.summary
                    ? /* T90: part of the ticket went out and part did
                         not. The route's sentence names which, and it
                         replaces the whole-ticket wording, which would
                         be a lie here. */
                      result.summary
                    : result.mode === "dry-run"
                      ? "Dry run: nothing was charged."
                      : "Write guard: nothing was charged."}{" "}
                  {result.summary
                    ? "Nothing was retried; the cart is untouched."
                    : "The write was suppressed on the server; the cart is untouched."}
                  <button
                    className="class-change pay-dismiss"
                    onClick={() => setResult(null)}
                  >
                    OK
                  </button>
                </div>
              ) : result?.kind === "partial" ? (
                /* T95: the honest partial. The route's own sentence names
                   what landed and what did not; the tender is already
                   cleared, so there is no control here that could charge
                   the sold half again. */
                <div className="sale-stop pay-split" role="alert">
                  <p className="pay-split-head">{result.message}</p>
                  {result.restored ? (
                    <p className="pay-split-why">{result.restored}</p>
                  ) : null}
                  <p className="pay-split-why">
                    Check the dev drawer or Mindbody before charging
                    anything else. Finalize Sale is refused on this ticket
                    now: empty it and ring up only what is still owed.
                  </p>
                  {/* T102 review: the cards that DID sell, with the ids
                      to write on them, and the same hold as the done
                      screen. A partial sale is the worst moment to lose
                      an id: the teacher is reading a failure, and these
                      cards were charged for all the same. */}
                  {giftIdBlock(result.giftCards)}
                  <button
                    className={
                      holdingGiftIds
                        ? "class-change pay-dismiss off"
                        : "class-change pay-dismiss"
                    }
                    aria-disabled={holdingGiftIds}
                    title={
                      holdingGiftIds
                        ? "Write the gift card id on the card first"
                        : undefined
                    }
                    onClick={() => {
                      if (holdingGiftIds) return;
                      understoodResult();
                    }}
                  >
                    Understood
                  </button>
                </div>
              ) : result?.kind === "sold-nothing" ? (
                /* T103: the one outcome where money moved and no sale
                   exists. Same stop treatment as a partial, with the
                   per-line audit under it and no control that could
                   charge anything. */
                <div className="sale-stop pay-split" role="alert">
                  <p className="pay-split-head">{result.message}</p>
                  {result.summary ? (
                    <p className="pay-split-why">{result.summary}</p>
                  ) : null}
                  {result.restored ? (
                    <p className="pay-split-why">{result.restored}</p>
                  ) : null}
                  <p className="pay-split-why">
                    Finalize Sale is refused on this ticket now. Do not
                    charge again: this is for the studio to fix in
                    Mindbody, with the sale named above.
                  </p>
                  {result.basket.length > 0 ? (
                    <div className="audit-wrap">
                      <table className="audit">
                        <thead>
                          <tr>
                            <th>Line</th>
                            <th>Ordered</th>
                            <th>In the sale</th>
                          </tr>
                        </thead>
                        <tbody>
                          {result.basket.map((row, i) => (
                            <tr key={`${row.type}-${row.metadataId}-${i}`}>
                              <td>
                                {row.name ?? `${row.type} ${row.metadataId}`}
                              </td>
                              <td>x{row.orderedQuantity}</td>
                              <td
                                className={
                                  row.soldQuantity === null ||
                                  row.soldQuantity < row.orderedQuantity
                                    ? "audit-bad"
                                    : undefined
                                }
                              >
                                {row.soldQuantity === null
                                  ? "nothing"
                                  : `x${row.soldQuantity}`}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : null}
                  <button
                    className="class-change pay-dismiss"
                    onClick={understoodResult}
                  >
                    Understood
                  </button>
                </div>
              ) : result?.kind === "ambiguous" ? (
                <div className="sale-stop" role="alert">
                  The charge may or may not have gone through. Check the dev
                  drawer or Mindbody before charging again.
                  {result.message ? ` (${result.message})` : ""}
                  <button
                    className="class-change pay-dismiss"
                    onClick={understoodResult}
                  >
                    Understood
                  </button>
                </div>
              ) : result?.kind === "error" ? (
                <div className="sale-stop" role="alert">
                  Not charged: {result.message}
                  <button
                    className="class-change pay-dismiss"
                    onClick={() => setResult(null)}
                  >
                    OK
                  </button>
                </div>
              ) : null}

              {/* The foot (0.2), pushed to the bottom under a hairline:
                  the quiet line at the left, then Discount, then the
                  primary (T85: the action bar is gone, so the one control
                  that moves money is this column's foot, beside the
                  control it was always read with). Discount is
                  deliberately out of the tender list, and a tap only
                  opens the reason and PIN dialog (T67), so nobody comps a
                  sale by grazing a control; it lives only here, in pay
                  mode (layout plan 2.9). */}
              {/* T203: the customer's approval, while it is outstanding,
                  drawn by the shared panel (T209) so the Cart screen and
                  the roster's "Pay and check in" ask in the same words.
                  Nothing here charges: the charge follows the customer's
                  own tap, or the PIN. */}
              {/* T241: what the student chose on the customer iPad, in
                  one sentence, where the teacher is looking. */}
              {tenderPick.note !== null ? (
                <p
                  className={
                    tenderPick.settling ? "pick-note fresh" : "pick-note"
                  }
                  role="status"
                >
                  {tenderPick.note}
                </p>
              ) : null}
              <ReaderWait view={reader.view} onCancel={() => void reader.cancel()} />
              <ApprovalWait
                approval={approval}
                note={approvalNote}
                waitingForScreen={waitingForScreen}
                onCancel={approvalFlow.cancel}
                onWait={approvalFlow.keepWaiting}
                onTakeOver={approvalFlow.takeOver}
                onPin={approvalFlow.toPin}
              />

              <div className="pay-foot">
                {/* T308: a comp was armed, taken for finished, and never
                    sent. Until the sale is written, say so in the warn
                    pair, and only while the button named is tappable. */}
                <p className="pay-quiet">
                  {comped && primaryOn && !charging ? (
                    <strong className="pay-unfinished" role="status">
                      Not finished yet. Tap Finalize Sale.
                    </strong>
                  ) : null}
                  {tenderNote || " "}
                </p>
                <button
                  className={discounted ? "comp-hold on" : "comp-hold"}
                  disabled={charging}
                  onClick={compClick}
                  aria-pressed={discounted}
                  title={
                    discounted
                      ? "Tap to remove the discount"
                      : (discountBlock ?? "Discount this sale")
                  }
                >
                  {comped
                    ? "Comped. Tap to unselect."
                    : discounted
                      ? `Discount ${money(armedCents / 100)}. Tap to remove.`
                      : "Discount"}
                </button>
                {primary}
              </div>
              </div>
            </>
          )}

          {/* T85: after the write the done block is the surface, and the
              --ok "Charged $X" segment the bar used to carry stands in a
              foot of its own, where the primary was. */}
          {result?.kind === "paid" ? (
            <div className="pay-foot pay-foot-done">{primary}</div>
          ) : null}
        </div>

      {/* T203: the D1 override. The PIN is T48's, minted for the
          "approve" purpose alone, and /api/checkout verifies it, spends
          it once and files it on the client with this teacher's name. */}
      {approval?.stage === "pin" ? (
        <ApprovalDialog
          because={approval.because}
          onCancel={approvalFlow.closePin}
          onArmed={(armed: ApprovalArmed) => approvalFlow.armed(armed.token)}
        />
      ) : null}

      {/* T36: the amount modal. T35 put this keypad INLINE in the payment
          column, where it pushed the receipt down the screen; Pete, on
          the live build: "the keypad looks awful and pushes the receipt
          card down. the old keypad design was good ... having it be a
          modal is def better than this." So the old cash modal's shape
          is back -- two head rows, chips, a 3x4 keypad, Cancel and Done
          -- generalized to every source, and nothing in the column moves
          when it opens.

          It edits ONE line. Cancel (and Escape, and the scrim) leave the
          line exactly as it was; Done applies what was typed, and typing
          nothing leaves the amount alone rather than removing the row.
          The clamps are unchanged: card and credit cannot be typed or
          chipped above their cap, and cash is the only source that may
          exceed what it owes. */}
      {/* T83: the gift-card modal. The T36 amount modal in a gift-card
          variant: the barcode first, over the same keypad, then "Check
          balance", then the amount with the balance as its cap. Done is
          what adds the tender line; Cancel, Escape and the scrim leave
          the payment exactly as it was. The number is shown (the
          teacher is holding the card) and never leaves this component
          except in the charge itself. */}
      {gift !== null ? (
        <div className="modal-scrim" role="presentation" onClick={dismissGift}>
          <div
            className="modal modal-amount modal-pad"
            role="dialog"
            aria-modal="true"
            aria-label="Gift card"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="pad-left">
              <p className="modal-title pad-head">
                <span className="pad-kicker">
                  {gift.step === "number"
                    ? "Gift card number"
                    : `Gift card ...${gift.number.slice(-4)}`}
                </span>
                {/* The head's big figure is the AMOUNT, and there is no
                    amount yet on the number step: the number itself is
                    in the field below, at a length this slot cannot
                    hold (a 16-digit barcode ran off it). */}
                {gift.step === "amount" ? (
                  <span className="pad-entered-amt">
                    {money(giftDraftCents / 100)}
                  </span>
                ) : null}
              </p>
              {gift.step === "number" ? (
                <>
                  {/* A gift card carries a barcode, and the studio's
                      scanner types it like a keyboard, so this step has
                      a real field: scan it, or type it on the pad
                      beside it. inputMode numeric keeps an iPad's own
                      keypad numeric if the teacher taps the field.
                      This is the one field in the payment seam, and it
                      is not an amount: T35's "no OS keyboard" rule is
                      about money entry, and a scanner needs somewhere
                      to land. */}
                  <input
                    className="gift-number"
                    value={gift.number}
                    onChange={(e) => setGiftNumber(e.target.value)}
                    inputMode="numeric"
                    autoComplete="off"
                    autoFocus
                    spellCheck={false}
                    disabled={gift.checking}
                    aria-label="Gift card number"
                    placeholder="Scan or type the number"
                  />
                  <p
                    className={
                      gift.error
                        ? "pad-change gift-bad"
                        : "pad-change muted-note"
                    }
                  >
                    {gift.error ??
                      (giftNumberReady
                        ? "Check the balance to set the amount."
                        : `The number on the card, at least ${GIFT_CARD_MIN} characters.`)}
                  </p>
                </>
              ) : (
                <>
                  <div className="pad-row">
                    <span className="pad-label">On the card</span>
                    <span className="pad-amt">
                      {money((gift.balanceCents ?? 0) / 100)}
                    </span>
                  </div>
                  <div className="pad-row">
                    <span className="pad-label">Amount due</span>
                    <span className="pad-amt">
                      {dueCents !== null ? money(dueCents / 100) : "--"}
                    </span>
                  </div>
                  <p className="pad-change muted-note">
                    {`This card can cover ${money(giftCapCents / 100)} of it. Lower the amount to pay the rest another way.`}
                  </p>
                </>
              )}
            </div>

            <div className="pad-keys">
              {["1", "2", "3", "4", "5", "6", "7", "8", "9", "00", "0"].map(
                (k) => (
                  <button
                    key={k}
                    className="pad-key"
                    disabled={gift.checking}
                    onClick={() => giftTap(k)}
                  >
                    {k}
                  </button>
                ),
              )}
              <button
                className="pad-key del"
                aria-label="Delete last digit"
                title="Delete"
                disabled={gift.checking}
                onClick={() => giftTap("back")}
              >
                <BackspaceIcon />
              </button>
            </div>

            <div className="modal-actions">
              {gift.step === "number" ? (
                <button
                  className="modal-confirm go"
                  disabled={!giftNumberReady || gift.checking}
                  onClick={checkGiftBalance}
                >
                  {gift.checking ? "Checking..." : "Check balance"}
                </button>
              ) : (
                <button
                  className="modal-confirm go"
                  disabled={giftDraftCents <= 0}
                  onClick={applyGift}
                >
                  Done
                </button>
              )}
              <button
                className="modal-cancel"
                disabled={gift.checking}
                onClick={dismissGift}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* T93: the manual card-entry modal, the T84 box in its sale mode:
          the same fields plus the CVV, the three optional billing lines
          behind one disclosure, and for an attached client the choice
          between using the card once and keeping it on file as well. It
          charges nothing: "Use this card" adds the tender line, and the
          card goes to Mindbody only with the Finalize Sale that charges
          it. Mounted only while open, so nothing typed into it outlives
          it. */}
      {cardEntry ? (
        <CardModal
          mode="sale"
          /* T255: one card on file per client, so once a held card is
             being kept the next one is offered for this sale only. */
          clientId={
            [...typedCards.values()].some((t) => t.keep) ? null : clientId
          }
          name={client ? client.name : "Walk-in sale"}
          current={card}
          amount={
            dueCents !== null && dueCents > 0
              ? money(dueCents / 100)
              : /* T255: a further card on a covered total; its amount
                   is typed next, and comes off the last part. */
                "Part of this sale"
          }
          onClose={dismissCardEntry}
          onUse={applyTypedCard}
        />
      ) : null}

      {padLine !== undefined ? (
        <div
          className="modal-scrim"
          role="presentation"
          onClick={cancelPad}
        >
          <div
            className="modal modal-amount modal-pad"
            role="dialog"
            aria-modal="true"
            aria-label={`${sourceLabel(padLine.source)} amount`}
            onClick={(e) => e.stopPropagation()}
          >
            {/* T70: the keypad panel's three columns (Payment.dc.html):
                the kicker with the live entry, the due, the chips and
                the change line at the left; the 3x4 keys; Done. Still
                the T36 modal (Pete: "having it be a modal is def
                better"), with the panel's 2px accent border. */}
            <div className="pad-left">
            {/* T94: the PIN step takes the left half and nothing else,
                so the box does not resize under the finger that opened
                it. The keys and the two action cells below serve
                whichever step is showing. */}
            {odStep === "pin" ? (
              <>
                <p className="modal-title pad-head">
                  <span className="pad-kicker">Authorize</span>
                </p>
                <p className="pad-change muted-note">
                  {withPin
                    ? "Teacher PIN to authorize a negative balance."
                    : "This will result in a negative account balance."}
                </p>
                {withPin ? <div
                  className="lock-dots pin-dots"
                  aria-label={`${odEntry.length} digits entered`}
                >
                  {Array.from({ length: PIN_MAX }).map((_, i) => (
                    <span
                      key={i}
                      className={
                        i < odEntry.length ? "lock-dot" : "lock-dot empty"
                      }
                    />
                  ))}
                </div> : null}
                {pinLockedFor > 0 ? (
                  <p className="lock-msg">
                    Too many attempts. Try again in {pinLockedFor}s.
                  </p>
                ) : odMsg ? (
                  <p className="lock-msg">{odMsg}</p>
                ) : (
                  <p className="lock-msg lock-msg-empty" aria-hidden="true">
                    &nbsp;
                  </p>
                )}
              </>
            ) : (
              <>
            <p className="modal-title pad-head">
              <span className="pad-kicker">
                {padLine.source === "cash"
                  ? "Cash received"
                  : `${sourceLabel(padLine.source)} amount`}
              </span>
              <span className="pad-entered-amt">{money(draftCents / 100)}</span>
            </p>
            <div className="pad-row">
              <span className="pad-label">Amount due</span>
              <span className="pad-amt">
                {padDueCents !== null ? money(padDueCents / 100) : "--"}
              </span>
            </div>

            {/* Chips are CASH ONLY, per Pete ("for cash, it was helpful
                to have $5, $10, $20 buttons (but not for other forms)"):
                card and credit are clamped to the due, so a note chip on
                them could only ever land on the same figure Exact does.
                A chip SETS the amount, as the old modal's did. */}
            {padLine.source === "cash" ? (
              <div className="pad-chips">
                <button
                  className="pad-chip"
                  disabled={padDueCents === null}
                  onClick={() =>
                    padDueCents !== null && padChip(padDueCents)
                  }
                >
                  Exact
                </button>
                {[5, 10, 20].map((usd) => (
                  <button
                    key={usd}
                    className="pad-chip"
                    onClick={() => padChip(usd * 100)}
                  >
                    ${usd}
                  </button>
                ))}
              </div>
            ) : null}

            {/* The change math, and only where it is true. On a two-line
                tender the OTHER line absorbs the difference, so the
                modal says what that line becomes rather than calling a
                deliberate part-payment "short". */}
            {/* T94, Pete's words: the red cell at the lower left, with
                the plain sentence under it. Only where it is true: the
                account cannot reach what is still due. It asks for the
                PIN, it does not authorize by itself. */}
            {overdraftOffered ? (
              <>
                <button
                  className="pad-overdraft"
                  disabled={charging}
                  onClick={startOverdraftPin}
                >
                  Charge full amount
                </button>
                <p className="pad-overdraft-note">
                  This will result in a negative account balance.
                </p>
              </>
            ) : null}

            {overdraft !== null &&
            padLine !== undefined &&
            overdraft.lineId === padLine.id &&
            overdraftAfterCents !== null ? (
              <p className="pad-change balance-after">
                Balance after:{" "}
                <span className="pad-change-amt">
                  -{money(Math.abs(overdraftAfterCents) / 100)}
                </span>
              </p>
            ) : padPartnerCents !== null && padPartner !== undefined ? (
              <p className="pad-change muted-note">
                The {sourceLabel(padPartner.source).toLowerCase()} part
                becomes {money(padPartnerCents / 100)}.
              </p>
            ) : padSurplus !== null && padSurplus > 0 ? (
              <p className="pad-change">
                Change due{" "}
                <span className="pad-change-amt">{money(padSurplus / 100)}</span>
              </p>
            ) : padSurplus !== null && padSurplus < 0 ? (
              <p className="pad-change short">
                Short{" "}
                <span className="pad-change-amt">{money(-padSurplus / 100)}</span>
              </p>
            ) : (
              <p className="pad-change muted-note">
                {padCap !== null
                  ? `${sourceLabel(padLine.source)} tops out at ${money(padCap / 100)}.`
                  : "Cash may be more than the due; the change shows here."}
              </p>
            )}
              </>
            )}
            </div>

            <div className="pad-keys">
              {(odStep === "pin"
                ? ["1", "2", "3", "4", "5", "6", "7", "8", "9", "", "0"]
                : ["1", "2", "3", "4", "5", "6", "7", "8", "9", "00", "0"]
              ).map((k, i) =>
                k === "" ? (
                  <span key={`gap-${i}`} aria-hidden="true" />
                ) : (
                  <button
                    key={k}
                    className="pad-key"
                    disabled={
                      odStep === "pin" &&
                      (!withPin || odBusy || pinLockedFor > 0)
                    }
                    onClick={() =>
                      odStep === "pin" ? overdraftTap(k) : padTap(k)
                    }
                  >
                    {k}
                  </button>
                ),
              )}
              <button
                className="pad-key del"
                aria-label="Delete last digit"
                title="Delete"
                disabled={
                      odStep === "pin" &&
                      (!withPin || odBusy || pinLockedFor > 0)
                    }
                onClick={() =>
                  odStep === "pin" ? overdraftTap("back") : padTap("back")
                }
              >
                <BackspaceIcon />
              </button>
            </div>

            <div className="modal-actions">
              {odStep === "pin" ? (
                <>
                  <button
                    className="modal-confirm go"
                    disabled={
                      odBusy ||
                      (withPin &&
                        (pinLockedFor > 0 || odEntry.length < PIN_MIN))
                    }
                    title={
                      !withPin
                        ? "Try again"
                        : odEntry.length < PIN_MIN
                        ? `Enter ${PIN_MIN} to ${PIN_MAX} digits`
                        : "Check this PIN"
                    }
                    onClick={() => void submitOverdraftPin()}
                  >
                    {odBusy ? "Checking..." : withPin ? "Done" : "Try again"}
                  </button>
                  <button
                    className="modal-cancel"
                    disabled={odBusy}
                    onClick={cancelOverdraftPin}
                  >
                    Cancel
                  </button>
                </>
              ) : (
                <>
                  <button className="modal-confirm go" onClick={applyPad}>
                    Done
                  </button>
                  <button className="modal-cancel" onClick={cancelPad}>
                    Cancel
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      ) : null}

      {/* T43: the discount dialog. A tap on Discount opens it (T67);
          nothing is armed until the button on the ready step is tapped
          with the amount (T79) and the reason complete (T45) and a PIN
          verified (T48: amount and reason, then PIN, then "Discounting
          as <name>"). Cancel, Escape and the scrim leave nothing armed
          and drop the drafts and the digits. It stacks like the keypad
          (the same scrim) and owns Escape the same way. The reason never
          reaches Mindbody; the route keeps it. */}
      {reasonOpen && typeof document !== "undefined" ? createPortal(
        /* T311: portalled to the body, because the Cart screen opens it
           too and the payment surface is hidden there. */
        <div
          className="modal-scrim"
          role="presentation"
          /* T43 review: the scrim closes only on a click whose pointer
             went DOWN on it. The dialog opens while the hold's finger is
             still on Comp, and on a touch pointer the click the browser
             fires when that finger lifts is hit-tested at the lift, which
             is now this scrim; taken as a click it closed the dialog the
             moment it opened. (A mouse never showed it: the pointer's
             leave aborted the hold and the click went to the common
             ancestor.) */
          onPointerDown={(e) => {
            reasonScrimDown.current = e.target === e.currentTarget;
          }}
          onClick={() => {
            const down = reasonScrimDown.current;
            reasonScrimDown.current = false;
            if (down) closeReason();
          }}
        >
          <div
            className={
              reasonStep === "reason"
                ? "modal modal-sale modal-amount modal-reason reason-sized"
                : "modal modal-sale modal-amount modal-reason"
            }
            role="dialog"
            aria-modal="true"
            aria-label={
              reasonStep === "pin" && withPin
                ? "Who is discounting this?"
                : reasonStep === "enroll"
                  ? "Set up your PIN"
                  : "Discount this sale"
            }
            onClick={(e) => e.stopPropagation()}
          >
            {reasonStep === "reason" ? (
              <>
                <p className="modal-title">Discount this sale</p>
            <div className="pad-row">
              <span className="pad-label">Subtotal before tax</span>
              <span className="pad-amt">{money(ticketSubtotalCents / 100)}</span>
            </div>
            {/* T79: the amount step. The T70 pad panel's shape inside
                T68's one fixed box: the entry column at the left (the
                head with the live figure, the Percent | Amount | Entire
                sale segment, the running effect and the quick cells,
                then the Reason group under its own label and hairline),
                the 3x4 keys at the right. Nothing here moves when a
                segment or a chip is tapped.
                T106, Pete: "this box is laid out confusingly. the
                reasons should be labeled with Reason above them and
                seprated more from the dollar amounts." The quick cells
                and the reason chips were two .pad-chips rows of the same
                cell, one under the other, so the box read as six
                interchangeable buttons. */}
            <div className="reason-body discount-body">
            <div className="pad-left discount-left">
              <p className="pad-head discount-head">
                <span className="pad-kicker">Discount</span>
                <span className="pad-entered-amt">{discountEntered}</span>
              </p>
              <div
                className="pad-chips discount-modes"
                role="radiogroup"
                aria-label="Discount as"
              >
                {(
                  [
                    /* T106: Percent FIRST, because it is the default. */
                    ["percent", "Percent"],
                    ["amount", "Amount"],
                    ["whole", "Entire sale"],
                  ] as const
                ).map(([mode, label]) => (
                  <button
                    key={mode}
                    role="radio"
                    className={
                      discountDraft.mode === mode ? "pad-chip on" : "pad-chip"
                    }
                    aria-checked={discountDraft.mode === mode}
                    /* T102: Entire sale is 100%, and 100% off a gift
                       card is a free card. Greyed WITH the reason rather
                       than hidden, so the segment keeps one shape. */
                    disabled={mode === "whole" && hasGiftCard}
                    title={
                      mode === "whole" && hasGiftCard
                        ? "A gift card cannot be given away for nothing"
                        : undefined
                    }
                    onClick={() => chooseMode(mode)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <p
                className={
                  draftDiscount === null
                    ? "pad-change muted-note discount-effect"
                    : "pad-change discount-effect"
                }
                role="status"
              >
                {discountEffect}
              </p>
              {/* The quick cells (the pad's chips): 10% / 20% / 30% for
                  a percent, $5 / $10 / $20 for an amount; inert under
                  Entire sale, which needs no figure, and showing the
                  PERCENT cells there because Entire sale is percent 100
                  (T106: with Percent the default, the common path is
                  Percent then Entire sale, and the cells flipping from
                  percents to dollars as they grey out was a change of
                  unit in a control nobody had touched). A cell SETS the
                  entry. T106: these carry NO label of their own. The
                  head's DISCOUNT kicker already names everything above
                  the hairline, and a second label here would be a third
                  word for one group and 30px of box height for nothing.
                  What the cells are is said by the segment above them
                  and by the % or $ on their own faces. */}
              <div className="pad-chips discount-quick">
                {(discountDraft.mode === "amount"
                  ? [5, 10, 20]
                  : [10, 20, 30]
                ).map((v) => (
                  <button
                    key={v}
                    className="pad-chip"
                    disabled={
                      discountDraft.mode === "whole" || ticketSubtotalCents <= 0
                    }
                    onClick={() => discountChip(v)}
                  >
                    {discountDraft.mode === "amount" ? `$${v}` : `${v}%`}
                  </button>
                ))}
              </div>
              {/* T106: the reason is its own GROUP, under the word
                  Reason and a hairline, so the three kinds cannot read
                  as three more figures. The label is the dialog's
                  existing section idiom (.pad-kicker, the same
                  uppercase muted 16px as the head's DISCOUNT), not a
                  new treatment, and the note belongs to this group
                  because it is the reason's note. */}
              <div className="discount-reason">
              <p className="pad-kicker discount-reason-label" id="discount-reason-label">
                Reason
              </p>
              {/* T45: the chips choose a KIND (Pete: "we aren't saving an
                  enum with the row"), never paste text. T79: three, no
                  Teacher. T106 keeps the list and its order exactly: the
                  kind is stored with the sale. */}
              {/* T311: the Teacher and Cleaner presets, 30% and the
                  reason in one tap (Pete: "The reason buttons will be
                  unneeded in this situation"). Chosen, they stand in for
                  the chips and the note. */}
              <div
                className="pad-chips reason-chips"
                role="group"
                aria-label="Staff discount"
              >
                {(["teacher", "cleaner"] as const).map((kind) => (
                  <button
                    key={kind}
                    className={
                      reasonDraft.kind === kind ? "pad-chip on" : "pad-chip"
                    }
                    aria-pressed={reasonDraft.kind === kind}
                    disabled={ticketSubtotalCents <= 0}
                    onClick={() => choosePreset(kind)}
                  >
                    {`${COMP_KIND_LABELS[kind]} ${STAFF_DISCOUNT_PERCENT}%`}
                  </button>
                ))}
              </div>
              {isStaffPresetKind(reasonDraft.kind) ? (
                <p className="pad-change discount-effect" role="status">
                  {presetNoPin
                    ? `${client?.name ?? "This client"} holds a ${
                        staffMark?.kind === "trade" ? "trade" : "teacher"
                      } pass in Mindbody, so no PIN is needed.`
                    : `${COMP_KIND_LABELS[reasonDraft.kind]} discount. No reason needed.${withPin ? " A teacher's PIN is next." : ""}`}
                </p>
              ) : (
              <>
              <div
                className="pad-chips reason-chips"
                role="group"
                aria-labelledby="discount-reason-label"
              >
                {COMP_KINDS.map((kind) => (
                  <button
                    key={kind}
                    className={
                      reasonDraft.kind === kind ? "pad-chip on" : "pad-chip"
                    }
                    aria-pressed={reasonDraft.kind === kind}
                    onClick={() => chooseKind(kind)}
                  >
                    {COMP_KIND_LABELS[kind]}
                  </button>
                ))}
              </div>
              {/* T71: the note is greyed out and inert until a kind is
                  chosen, and the placeholder no longer says "(optional)":
                  for Trade and Other it is required (T67), for the rest
                  the empty field is the answer. T79: one 64px line. */}
              <textarea
                ref={noteRef}
                className="reason-input reason-note-field"
                value={reasonDraft.detail}
                maxLength={COMP_DETAIL_MAX}
                autoComplete="off"
                rows={1}
                disabled={reasonDraft.kind === null}
                placeholder={
                  reasonDraft.kind === null
                    ? "Choose a reason first"
                    : reasonDraft.kind === "trade"
                      ? /* Trade is the one reason whose note has a
                           question to answer; every other one asks for
                           the note in Pete's words (T82). */
                        "What was traded?"
                      : "Add a note"
                }
                aria-label="Note for the discount"
                onChange={(e) =>
                  setReasonDraft((d) => ({ ...d, detail: e.target.value }))
                }
                onKeyDown={(e) => {
                  /* Enter still means Next (T43); a note is one line of
                   * reason, not prose, so the field never takes a
                   * newline. */
                  if (e.key === "Enter") {
                    e.preventDefault();
                    toPinStep();
                  }
                }}
              />
              </>
              )}
              </div>
            </div>
            <div className="pad-keys">
              {["1", "2", "3", "4", "5", "6", "7", "8", "9", "00", "0"].map(
                (k) => (
                  <button
                    key={k}
                    className="pad-key"
                    disabled={discountDraft.mode === "whole"}
                    onClick={() => discountTap(k)}
                  >
                    {k}
                  </button>
                ),
              )}
              <button
                className="pad-key del"
                aria-label="Delete last digit"
                title="Delete"
                disabled={discountDraft.mode === "whole"}
                onClick={() => discountTap("back")}
              >
                <BackspaceIcon />
              </button>
            </div>
            </div>
            <div className="modal-actions">
              <button className="modal-cancel" onClick={closeReason}>
                Cancel
              </button>
              <button
                className="modal-confirm go"
                disabled={
                  !compValid(reasonDraft) ||
                  draftDiscount === null ||
                  fullBlockedByGiftCard
                }
                title={
                  fullBlockedByGiftCard
                    ? "A gift card cannot be given away for nothing"
                    : draftDiscount === null
                    ? discountDraft.mode === "percent"
                      ? "Enter 1 to 100 percent"
                      : "Enter an amount"
                    : compValid(reasonDraft)
                      ? presetNoPin || !withPin
                        ? "Apply the discount"
                        : "Next: a teacher's PIN"
                      : reasonDraft.kind === null
                        ? "Choose a reason"
                        : `Write at least ${COMP_DETAIL_MIN} characters`
                }
                onClick={toPinStep}
              >
                {presetNoPin || !withPin ? "Apply" : "Next"}
              </button>
            </div>
              </>
            ) : null}

            {/* T48: the PIN step. Every discount asks, whatever POS_PIN
                says (Pete: "comp just let me right through without
                entering a PIN ... that's exactly what we don't want").
                Six slots for a 4 to 6 digit PIN, the amount pad's keys,
                Done once four are in; a miss clears the digits and says
                so, the lockout counts down in the same line. */}
            {/* T313: PINs off. The check is one round trip, so this is a
                moment, and the place a failure is said. */}
            {reasonStep === "pin" && !withPin ? (
              <>
                <p className="modal-title">Discount this sale</p>
                <p className="reason-sub">
                  {pinBusy ? "Applying..." : (pinMsg ?? "Not applied yet.")}
                </p>
                <div className="modal-actions">
                  <button
                    className="modal-cancel"
                    disabled={pinBusy}
                    onClick={backToReason}
                  >
                    Back
                  </button>
                  <button
                    className="modal-confirm go"
                    disabled={pinBusy}
                    onClick={() => void submitPin()}
                  >
                    Try again
                  </button>
                </div>
              </>
            ) : null}
            {reasonStep === "pin" && withPin ? (
              <>
                <p className="modal-title">Who is discounting this?</p>
                <p className="reason-sub">Enter a teacher's PIN.</p>
                <div
                  key={`dots-${pinShake}`}
                  className={
                    pinMsg !== null && pinLockedFor === 0 && pinEntry === ""
                      ? "lock-dots pin-dots shake"
                      : "lock-dots pin-dots"
                  }
                  aria-label={`${pinEntry.length} digits entered`}
                >
                  {Array.from({ length: PIN_MAX }).map((_, i) => (
                    <span
                      key={i}
                      className={i < pinEntry.length ? "lock-dot" : "lock-dot empty"}
                    />
                  ))}
                </div>
                {pinLockedFor > 0 ? (
                  <p className="lock-msg">
                    Too many attempts. Try again in {pinLockedFor}s.
                  </p>
                ) : pinMsg ? (
                  <p className="lock-msg">{pinMsg}</p>
                ) : (
                  <p className="lock-msg lock-msg-empty" aria-hidden="true">
                    &nbsp;
                  </p>
                )}
                <div className="pad-keys">
                  {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((k) => (
                    <button
                      key={k}
                      className="pad-key"
                      disabled={pinKeysOff}
                      onClick={() => pinTap(k)}
                    >
                      {k}
                    </button>
                  ))}
                  <button
                    className="pad-key"
                    aria-label="Delete last digit"
                    disabled={pinKeysOff}
                    onClick={() => pinTap("back")}
                  >
                    &#9003;
                  </button>
                  <button
                    className="pad-key"
                    disabled={pinKeysOff}
                    onClick={() => pinTap("0")}
                  >
                    0
                  </button>
                  <span aria-hidden="true" />
                </div>
                <button
                  className="reason-link"
                  disabled={pinBusy}
                  onClick={toEnrollStep}
                >
                  Set up or change your PIN
                </button>
                <div className="modal-actions">
                  <button
                    className="modal-cancel"
                    disabled={pinBusy}
                    onClick={backToReason}
                  >
                    Back
                  </button>
                  <button
                    className="modal-confirm go"
                    disabled={pinKeysOff || pinEntry.length < PIN_MIN}
                    title={
                      pinEntry.length < PIN_MIN
                        ? `Enter ${PIN_MIN} to ${PIN_MAX} digits`
                        : "Check this PIN"
                    }
                    onClick={() => void submitPin()}
                  >
                    {pinBusy ? "Checking..." : "Done"}
                  </button>
                </div>
              </>
            ) : null}

            {/* T48: the PIN matched. Who is discounting is on the
                surface before the button that arms it, and only the
                button here arms. T79: the figure is restated too. */}
            {reasonStep === "ready" && verified !== null ? (
              <>
                <p className="modal-title">
                  {draftFull ? "Comp this sale" : "Discount this sale"}
                </p>
            <div className="pad-row">
              <span className="pad-label">Subtotal before tax</span>
              <span className="pad-amt">{money(ticketSubtotalCents / 100)}</span>
            </div>
                <p className="reason-who">
                  {draftFull ? "Comping" : "Discounting"} as{" "}
                  {verified.teacher.name}
                </p>
                <p className="reason-note">{discountEffect}</p>
                {(() => {
                  const r = draftToReason(reasonDraft);
                  return r ? (
                    <p className="reason-note">{compReasonLine(r)}</p>
                  ) : null;
                })()}
                <div className="modal-actions">
                  <button className="modal-cancel" onClick={closeReason}>
                    Cancel
                  </button>
                  <button
                    className="modal-confirm go"
                    disabled={
                      charging || draftDiscount === null || fullBlockedByGiftCard
                    }
                    title={
                      fullBlockedByGiftCard
                        ? "A gift card cannot be given away for nothing"
                        : draftFull
                          ? "Apply the comp to this ticket"
                          : "Apply the discount to this ticket"
                    }
                    onClick={() => confirmComp()}
                  >
                    {draftFull ? "Apply comp" : "Apply discount"}
                  </button>
                </div>
              </>
            ) : null}

            {/* T48: enrollment. A Mindbody sign-in proves who is choosing
                the PIN (Pete: "is it possible to use a mindbody sign in
                for identification of the teacher?"); the password goes
                to /api/teacher/enroll once and is kept nowhere. */}
            {reasonStep === "enroll" ? (
              <>
                <p className="modal-title">Set up your PIN</p>
                <p className="reason-sub">
                  Sign in to Mindbody once so we know it is you, then choose
                  a PIN of {PIN_MIN} to {PIN_MAX} digits. Your password is
                  checked with Mindbody and not kept.
                </p>
                <input
                  className="reason-input"
                  type="email"
                  autoComplete="username"
                  autoFocus
                  placeholder="Mindbody username (email)"
                  aria-label="Mindbody username"
                  value={enroll.username}
                  disabled={enrollBusy}
                  onChange={(e) =>
                    setEnroll((v) => ({ ...v, username: e.target.value }))
                  }
                />
                <PasswordInput
                  placeholder="Mindbody password"
                  label="Mindbody password"
                  value={enroll.password}
                  disabled={enrollBusy}
                  onChange={(password) =>
                    setEnroll((v) => ({ ...v, password }))
                  }
                />
                <PasswordInput
                  inputMode="numeric"
                  autoComplete="off"
                  maxLength={PIN_MAX}
                  placeholder={`New PIN (${PIN_MIN} to ${PIN_MAX} digits)`}
                  label="New PIN"
                  value={enroll.pin}
                  disabled={enrollBusy}
                  onChange={(raw) =>
                    setEnroll((v) => ({
                      ...v,
                      pin: raw.replace(/\D/g, "").slice(0, PIN_MAX),
                    }))
                  }
                />
                {/* T80: the same PIN again, so a typo cannot become the
                    PIN a teacher then cannot guess back. */}
                <PasswordInput
                  inputMode="numeric"
                  autoComplete="off"
                  maxLength={PIN_MAX}
                  placeholder="Re-enter PIN"
                  label="Re-enter PIN"
                  value={enroll.confirm}
                  disabled={enrollBusy}
                  onChange={(raw) =>
                    setEnroll((v) => ({
                      ...v,
                      confirm: raw.replace(/\D/g, "").slice(0, PIN_MAX),
                    }))
                  }
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void submitEnroll();
                  }}
                />
                {enrollMismatch ? (
                  <p className="reason-note">PINs do not match</p>
                ) : null}
                {enrollMsg ? (
                  <p className={enrollMsg.ok ? "reason-note" : "lock-msg"}>
                    {enrollMsg.text}
                  </p>
                ) : null}
                <div className="modal-actions">
                  <button
                    className="modal-cancel"
                    disabled={enrollBusy}
                    onClick={backToPin}
                  >
                    Back
                  </button>
                  <button
                    className="modal-confirm go"
                    disabled={!enrollValid || enrollBusy}
                    title={
                      enrollValid
                        ? "Check the sign-in and save the PIN"
                        : "Fill in the sign-in and the same PIN twice"
                    }
                    onClick={() => void submitEnroll()}
                  >
                    {enrollBusy ? "Checking..." : "Save PIN"}
                  </button>
                </div>
              </>
            ) : null}
          </div>
        </div>
      , document.body) : null}
      </div>

      {/* T70: the ticket's tender lines, under its Total, through the
          ticket's slot (Payment.dc.html: "this is the counter's actual
          question and it belongs on the receipt side"). Same render as
          the figures, so the change here is the change up there. */}
      {visible && ticketSlot && result?.kind !== "paid" && (lines.length > 0 || comped)
        ? createPortal(
            <div className="t-tender">
              {comped ? (
                <div className="t-line t-muted">
                  <span>Comped, on the studio</span>
                  <span className="amt">{total !== null ? money(total) : "--"}</span>
                </div>
              ) : (
                lines.map((line) => (
                  <div className="t-line t-muted" key={line.id}>
                    <span>{sourceLabel(line.source)} received</span>
                    <span className="amt">{money(line.cents / 100)}</span>
                  </div>
                ))
              )}
              {!comped && changeCents > 0 ? (
                <div className="t-line t-change">
                  <span>Change due</span>
                  <span className="amt">{money(changeCents / 100)}</span>
                </div>
              ) : !comped && dueCents !== null && dueCents > 0 ? (
                <div className="t-line t-still">
                  <span>Still due</span>
                  <span className="amt">{money(dueCents / 100)}</span>
                </div>
              ) : null}
            </div>,
            ticketSlot,
          )
        : null}
    </>
  );
}

/* =====================================================================
 * T30: the membership (contract) purchase dialog. A contract is not a
 * cart item -- it starts an autopay -- so it sells through its own
 * surface, and NOTHING recurring is ever started without the commitment
 * restated on the confirm button itself ("Charge $X today, then $Y
 * monthly ..."). Payment is the stored card (the schema's StoredCardInfo
 * takes only LastFour).
 *
 * T99, Pete: "we should add an option to customize the billing date. if
 * a customer wants to start their contract on a different date, we can
 * do that and pro-rate their first month." So the terms carry a start
 * control: today, or a day the teacher picks. The prorated figure is
 * whatever the Test rehearsal for THOSE dates returns; nothing here
 * computes a proration, and a rehearsal that answers no figure leaves
 * the charge refused in words rather than showing a number this app
 * made up.
 * =================================================================== */

/** T99: today as the studio's `YYYY-MM-DD`. The studio's day, never the
 *  iPad's: mirrors page.tsx's studioToday and roster.ts's STUDIO_TZ,
 *  because a membership starts on a studio date. */
const STUDIO_TZ = "America/Los_Angeles";

function studioToday(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: STUDIO_TZ }).format(
    new Date(),
  );
}

/** A `YYYY-MM-DD` as a local calendar date: the parts are used as
 *  numbers, so the browser's zone cannot shift the day. */
function keyToDate(key: string): Date {
  return new Date(
    Number(key.slice(0, 4)),
    Number(key.slice(5, 7)) - 1,
    Number(key.slice(8, 10)),
  );
}

function dateToKey(d: Date): string {
  return (
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}` +
    `-${String(d.getDate()).padStart(2, "0")}`
  );
}

/** "Tue Oct 6" for a day key, the shape the roster's day list uses. */
function dayKeyLabel(key: string): string {
  const d = keyToDate(key);
  return (
    `${d.toLocaleDateString([], { weekday: "short" })} ` +
    `${d.toLocaleDateString([], { month: "short", day: "numeric" })}`
  );
}

/** Whole days from `from` to `to`, both `YYYY-MM-DD`. */
function daysBetween(from: string, to: string): number {
  const a = keyToDate(from).getTime();
  const b = keyToDate(to).getTime();
  return Math.round((b - a) / 86400000);
}

/** How far ahead a membership may be started. Mirrors sale.ts's
 *  CONTRACT_START_MAX_DAYS, which is the gate that actually holds: this
 *  copy only greys out the days the server would refuse. */
const START_MAX_DAYS = 365;

/** How often the autopay charges, in words, from the schema's fields
 *  (AutopaySchedule, sale.yml:4757; AutopayTriggerType, 5494). */
function frequencyPhrase(c: ContractInfo): string {
  if (c.autopayTriggerType === "PricingOptionRunsOutOrExpires") {
    /* The schedule is null exactly in this case (sale.yml:5488). */
    return "each time the included pass runs out or expires";
  }
  if (!c.autopaySchedule) {
    /* A null schedule WITHOUT that trigger is a data hole, not the
     * pass-runs-out story; never claim a trigger Mindbody did not
     * state. scheduleProblem() refuses to sell this shape, so the
     * vague phrase only ever reaches the shelf card. */
    return "on the contract's autopay schedule";
  }
  const s = c.autopaySchedule;
  if (s.frequencyType === "MonthToMonth") return "monthly";
  const n = s.frequencyValue ?? 1;
  switch (s.frequencyTimeUnit) {
    case "Monthly":
      return n === 1 ? "monthly" : `every ${n} months`;
    case "Weekly":
      return n === 1 ? "weekly" : `every ${n} weeks`;
    case "Yearly":
      return n === 1 ? "yearly" : `every ${n} years`;
    default:
      return "on the contract's autopay schedule";
  }
}

/**
 * The reason this contract's recurring commitment CANNOT be stated
 * honestly, or null when it can. A recurring purchase whose terms the
 * dialog cannot restate must refuse to sell -- a vague label on the
 * commitment button ("on the contract's autopay schedule") is exactly
 * the thing the T30 confirm exists to prevent. The unsellable shapes:
 * a recurring amount Mindbody did not return, a set-schedule autopay
 * with no schedule, and a frequency time unit outside the schema's
 * Weekly | Monthly | Yearly. Refusing here costs nothing real: these
 * are data holes, and the membership can still be sold from Mindbody
 * itself.
 */
function scheduleProblem(c: ContractInfo): string | null {
  if (!c.autopayEnabled) return null;
  if (c.recurringPaymentTotal === null) {
    return (
      "Mindbody returned no recurring amount for this contract, so the " +
      "commitment cannot be stated here. Sell it from Mindbody instead."
    );
  }
  if (c.recurringPaymentTotal <= 0) return null;
  if (c.autopayTriggerType === "PricingOptionRunsOutOrExpires") return null;
  const s = c.autopaySchedule;
  if (!s) {
    return (
      "Mindbody returned no autopay schedule for this contract, so how " +
      "often it charges cannot be stated here. Sell it from Mindbody " +
      "instead."
    );
  }
  if (s.frequencyType === "MonthToMonth") return null;
  if (
    s.frequencyTimeUnit !== "Weekly" &&
    s.frequencyTimeUnit !== "Monthly" &&
    s.frequencyTimeUnit !== "Yearly"
  ) {
    return (
      "This contract's autopay frequency could not be read from " +
      "Mindbody, so the commitment cannot be stated here. Sell it from " +
      "Mindbody instead."
    );
  }
  return null;
}

function fmtDay(d: Date): string {
  return d.toLocaleDateString([], { month: "short", day: "numeric" });
}

/**
 * When the NEXT recurring charge lands, computed only where the
 * schema's ClientsChargedOn (sale.yml:5502) makes it unambiguous;
 * otherwise a descriptive clause. Returns [startingClause] to append
 * after the frequency, always beginning with a space.
 */
function chargedOnClause(c: ContractInfo): string {
  const today = new Date();
  const next = (day: number): Date => {
    const d = new Date(today.getFullYear(), today.getMonth(), day);
    if (d.getTime() <= today.getTime()) d.setMonth(d.getMonth() + 1);
    return d;
  };
  switch (c.clientsChargedOn) {
    case "OnSaleDate": {
      /* The next charge is one period after today's sign-up. */
      const s = c.autopaySchedule;
      const n = s?.frequencyValue ?? 1;
      const d = new Date(today);
      switch (s?.frequencyTimeUnit) {
        case "Weekly":
          d.setDate(d.getDate() + 7 * n);
          break;
        case "Yearly":
          d.setFullYear(d.getFullYear() + n);
          break;
        default:
          /* Monthly, and MonthToMonth's null schedule both mean a
           * month. */
          d.setMonth(d.getMonth() + n);
      }
      return ` starting ${fmtDay(d)}`;
    }
    case "FirstOfTheMonth":
      return ` starting ${fmtDay(next(1))}`;
    case "FifteenthOfTheMonth":
      return ` starting ${fmtDay(next(15))}`;
    case "LastDayOfTheMonth": {
      let d = new Date(today.getFullYear(), today.getMonth() + 1, 0);
      if (d.getTime() <= today.getTime()) {
        d = new Date(today.getFullYear(), today.getMonth() + 2, 0);
      }
      return ` starting ${fmtDay(d)}`;
    }
    case "SpecificDate": {
      const raw = c.clientsChargedOnSpecificDate;
      const d = raw ? new Date(raw) : null;
      return d && !Number.isNaN(d.getTime())
        ? ` starting ${fmtDay(d)}`
        : "";
    }
    /* The either-or variants depend on a business rule the schema does
     * not state; described, never guessed into a single date. */
    case "FirstOrFifteenthOfTheMonth":
      return ", charged on the next 1st or 15th of the month";
    case "FirstOrSixteenthOfTheMonth":
      return ", charged on the next 1st or 16th of the month";
    case "FifteenthOrEndOfTheMonth":
      return ", charged on the next 15th or end of the month";
    default:
      return "";
  }
}

/**
 * THE commitment sentence, shared verbatim by the confirm button and
 * the paid summary: "Charge $X today, then $Y monthly starting DATE".
 * `firstTotal` is the server-rehearsed first payment when available.
 *
 * T99: `startKey` is the chosen start day, or null for today. With a
 * chosen day the catalog's own first-payment figure is NOT a fallback:
 * it is the un-prorated amount, so a sentence built from it would
 * promise the wrong charge. Only the rehearsal's number is allowed
 * there, and the cadence is stated from the start date, because per
 * sale.yml:1866 what is charged today is the pro-rate amount plus
 * anything the contract requires instantly and "the rest of the
 * contract will be due on StartDate" -- which is also why
 * chargedOnClause, whose arithmetic counts from a sale made today, is
 * deliberately not used in that case.
 */
function commitmentText(
  c: ContractInfo,
  firstTotal: number | null,
  startKey: string | null,
  /** T300: how the later start is billed; ignored for today. */
  billing: ContractBilling = "prorate",
): string {
  const first = firstTotal ?? (startKey === null ? c.firstPaymentTotal : null);
  const firstText =
    first !== null
      ? money(first)
      : startKey === null
        ? "the first payment"
        : billing === "prorate"
          ? "the prorated first payment"
          : "the first payment";
  /* T300: an unprorated start paid on its start day may owe nothing
   * today; the rehearsal says so with a zero, and the sentence then
   * charges nothing rather than "Charge $0.00". */
  const todayText =
    startKey !== null && billing === "startday" && first === 0
      ? "Nothing charged today"
      : `Charge ${firstText} today`;
  const recurring = c.recurringPaymentTotal;
  if (!c.autopayEnabled || recurring === null || recurring <= 0) {
    return startKey === null
      ? `Charge ${firstText} today. No recurring payments.`
      : `${todayText}, starting ${dayKeyLabel(startKey)}. ` +
        "No recurring payments.";
  }
  if (startKey !== null) {
    /* The day is named ONCE, at the cadence, and the first payment is
     * marked prorated in a word: the button is the thing a teacher
     * reads out to a customer, and the row above already labels the
     * figure. Saying the date twice pushed the label to a fourth line
     * and grew the dialog. T300: a first payment taken today with no
     * proration does not know its next charge day (Mindbody has not
     * been seen answering it), so it names the start day only. */
    let deferred =
      billing === "today"
        ? `${todayText}, then ${money(recurring)} ${frequencyPhrase(c)}, ` +
          `membership starting ${dayKeyLabel(startKey)}`
        : `${todayText}${
            billing === "prorate" && first !== null ? ", prorated" : ""
          }, then ${money(recurring)} ${frequencyPhrase(c)} from ` +
          dayKeyLabel(startKey);
    if (c.numberOfAutopays !== null && c.numberOfAutopays > 0) {
      deferred += `, for ${c.numberOfAutopays} payment${c.numberOfAutopays === 1 ? "" : "s"}`;
    } else if (c.autopaySchedule?.frequencyType === "SetNumberOfAutopays") {
      deferred += ", for a set number of payments (see the agreement)";
    }
    if (c.actionUponCompletionOfAutopays === "ContractAutomaticallyRenews") {
      deferred += ", renewing automatically";
    }
    return deferred + ".";
  }
  let text =
    `Charge ${firstText} today, then ${money(recurring)} ` +
    frequencyPhrase(c) +
    chargedOnClause(c);
  if (c.numberOfAutopays !== null && c.numberOfAutopays > 0) {
    text += `, for ${c.numberOfAutopays} payment${c.numberOfAutopays === 1 ? "" : "s"}`;
  } else if (c.autopaySchedule?.frequencyType === "SetNumberOfAutopays") {
    /* A set-number schedule whose count Mindbody did not return: say
     * the run is limited without inventing a count, rather than
     * reading as open-ended. */
    text += ", for a set number of payments (see the agreement)";
  }
  if (c.actionUponCompletionOfAutopays === "ContractAutomaticallyRenews") {
    text += ", renewing automatically";
  }
  return text + ".";
}

/** The Test rehearsal's lifecycle inside the dialog. */
interface ContractRehearsal {
  loading: boolean;
  /** The server's first-payment Total from purchasecontract Test: true. */
  total: number | null;
  /** Non-null when the rehearsal was suppressed (prod dry run / write
   *  guard): no server total exists, and the real write would be
   *  suppressed the same way. */
  suppressed: string | null;
  error: string | null;
}

type ContractOutcome =
  | {
      kind: "paid";
      summary: string;
      detail: string | null;
      /** T49: see ChargeResult.actorNote. */
      actorNote: string | null;
    }
  | { kind: "suppressed"; mode: string }
  | { kind: "ambiguous"; message: string }
  | { kind: "error"; message: string };

function ContractDialog(props: {
  contract: ContractInfo;
  /** T205: whether the studio requires the customer's signature on this
   *  membership (`contract_requires_signature`, /api/config). It decides
   *  what this dialog draws; the server enforces it on every purchase. */
  requiresSignature: boolean;
  /** T205: whether there is a customer screen paired AND awake. With
   *  none, the design is explicit that the teacher should notice: the
   *  purchase asks for their PIN and says why. */
  displayConnected: boolean;
  client: SaleClient | null;
  cardLookup: CardLookup | null;
  onClose: () => void;
  /** Reuses the sale screen's attach flow (the search modal stacks
   *  above this dialog; attaching updates `client` live). */
  onRequestAttach: () => void;
  /** Mirrors the in-flight purchase up to SaleScreen so Escape and Back
   *  cannot close anything while money is moving. */
  onBusyChange: (busy: boolean) => void;
  /** Best-effort cache invalidation after a real purchase. */
  onPurchased: (clientId: string) => void;
  /** T49: see PaymentPanel's onStaffSessionEnded. */
  onStaffSessionEnded: () => void;
  /** True while the attach search modal is stacked above; Escape then
   *  belongs to that layer, not this dialog. */
  modalAbove: boolean;
  /** T206: re-read the card on file. The lookup belongs to the sale
   *  screen, so this dialog asks rather than reads: on OPEN, because a
   *  cached miss from before a card was added anywhere else must not
   *  decide a membership, and again after a card is saved from inside
   *  it. Pete, first drive: "I don't see a way to add a card for anyone
   *  in the sandbox", and on the sentence that pointed at the profile:
   *  "if a teacher hits this point, they should be able to add a card
   *  from here, not be forced to go back to the sign in page to do
   *  so." */
  onCardRefresh?: () => void;
}) {
  /** T313: whether approvals ask for a PIN at all. */
  const withPin = usePinsRequired();
  const {
    contract,
    requiresSignature,
    displayConnected,
    client,
    cardLookup,
    onClose,
    onRequestAttach,
    onBusyChange,
    onPurchased,
    onStaffSessionEnded,
    modalAbove,
    onCardRefresh,
  } = props;

  const [rehearsal, setRehearsal] = useState<ContractRehearsal | null>(null);
  /* T99: the chosen start day as a studio `YYYY-MM-DD`, or null for
   * today. Null is what a teacher who never opens the control has, and
   * null sends exactly what T30 sent. */
  const [startKey, setStartKey] = useState<string | null>(null);
  const [startOpen, setStartOpen] = useState(false);
  /* T300: a later start is prorated from today unless the teacher turns
   * that off; then its first payment is on the start day unless they
   * choose today. Both are kept while the day changes, and mean nothing
   * for a start today, which sends what T30 sent. */
  const [prorate, setProrate] = useState(true);
  const [payToday, setPayToday] = useState(false);
  const billing: ContractBilling | null =
    startKey === null
      ? null
      : prorate
        ? "prorate"
        : payToday
          ? "today"
          : "startday";
  /* T206: the card form, opened from the no-card notice and closed by
   * itself. It is THE card form (CardModal, T84's "file" mode), not a
   * second one, so one validator and one route cover every card this
   * app takes. Its Escape is a capturing listener that stops
   * propagation, so this dialog's own Escape does not also fire. */
  const [cardOpen, setCardOpen] = useState(false);
  /** The amber line a save can carry (T49's service-account fallback),
   *  kept in the dialog rather than dropped. */
  const [cardNote, setCardNote] = useState<string | null>(null);
  const [purchasing, setPurchasing] = useState(false);
  const [outcome, setOutcome] = useState<ContractOutcome | null>(null);
  const inFlight = useRef(false);
  const rehearseGen = useRef(0);
  /** T99: set once a purchase has landed. The card cache is invalidated
   *  on a real purchase, which moves `cardLookup` and would otherwise
   *  re-run the rehearsal below: one more metered Test call for a sale
   *  that is already done and whose figures are already on screen. A
   *  ref rather than a dependency, so a refusal still re-rehearses on
   *  the Retry and the reprice nonce exactly as before. */
  const purchased = useRef(false);
  /** Bumped by the Retry button on a failed rehearsal. */
  const [rehearseNonce, setRehearseNonce] = useState(0);
  /**
   * T205: where the customer's signature has got to, when the studio
   * requires one. Null is "not asked for, or nothing outstanding".
   *
   *   waiting  -- the contract is on the customer screen
   *   busy     -- something else holds that screen (the design's
   *               three-way choice: Wait, Take over, Sell without a
   *               signature)
   *   offline  -- no screen to sign on, so the PIN is the way forward
   *   pin      -- the D5 override dialog is open
   *
   * Nothing here decides whether the membership may be sold: the server
   * does, on every purchase, from the setting and the stored signature.
   */
  const [sign, setSign] = useState<
    | null
    | { stage: "waiting"; requestId: string }
    | { stage: "busy"; signup?: boolean }
    | { stage: "offline"; why: string }
    /** T206: the membership itself has nothing to sign, which is not a
     *  fact about the customer screen. Pete's contract attempt read
     *  "The customer screen is not connected." over a sub-line about
     *  missing terms, with the header mark saying the screen was
     *  there. */
    | { stage: "noterms"; why: string }
    | { stage: "pin"; because: string }
  >(null);
  /** The quiet sentence left behind when a signature ended without a
   *  sale ("Customer did not sign"). The dialog stays as it was. */
  const [signNote, setSignNote] = useState<string | null>(null);
  /** Whether the teacher chose "Wait" on a busy screen, so the present
   *  is retried until it goes through. */
  const [waitingForScreen, setWaitingForScreen] = useState(false);

  const clientId = client?.id ?? null;
  /* T305: the server's charge holds for this client (T253). The route
   * refuses a membership for a held client from any iPad, and its
   * sentence says "tap Understood", so the dialog reads them when it
   * opens, shows them in place of the charge, and acknowledges them
   * here rather than sending the teacher to the Cart screen (Pete, after
   * a charge that answered during a deploy left one standing). Null
   * until the first read answers. Walk-in notices refuse nothing and are
   * never shown here: a membership never rides the house client. */
  const [holds, setHolds] = useState<ServerHold[] | null>(null);
  const [holdBusy, setHoldBusy] = useState(false);
  const [holdNote, setHoldNote] = useState<string | null>(null);
  const loadHolds = useCallback(async () => {
    if (clientId === null) {
      setHolds([]);
      return;
    }
    const read = await fetchServerHolds([clientId]);
    /* A read that did not answer keeps what was known: the route is the
     * authority either way, and its 409 puts the hold back on screen. */
    if (read !== null) setHolds(read.filter((h) => h.kind !== "walkin"));
  }, [clientId]);
  useEffect(() => {
    void loadHolds();
  }, [loadHolds]);
  const standingHolds = holds ?? [];
  const card = cardLookup?.card ?? null;

  /* An unrenderable schedule refuses the sale outright: nothing
   * recurring starts without its terms stated, so terms that cannot be
   * stated mean no sale from this counter. Checked before everything
   * else -- attaching a client cannot fix it. */
  const schedProblem = scheduleProblem(contract);

  /* Why the purchase cannot proceed yet, or null. The same
   * greyed-with-the-reason posture as the method cards; the server
   * re-checks the client and card at purchase time. */
  const blockReason = schedProblem
    ? schedProblem
    : !client
    ? "A membership needs a client attached."
    : /* T214: a REFETCH keeps the card it already has, and so must the
       * block: flipping to "checking" and back re-ran the rehearsal on
       * every open, two purchasecontract calls back to back, and Mindbody
       * refused the second "PaymentAlreadyInCart". Only a lookup with no
       * card yet holds the dialog. */
      cardLookup?.loading && !card
      ? "Checking for a card on file..."
      : cardLookup?.error
        ? "The card check failed. Detach and re-attach the client to retry."
        : !card
          ? "No card on file. A membership charges the stored card."
          : card.expired
            ? `The card on file (ending ${card.lastFour}) is expired.`
            : null;

  /* T206: the card on file is read again every time this dialog opens.
   * A lookup from before (a card added on the profile, a card added on
   * another screen) can be a cached MISS, and a membership refused for
   * a card that is there is exactly what Pete hit. */
  useEffect(() => {
    onCardRefresh?.();
    /* On open only: the refresh itself changes what comes back down. */
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* T206: the one block reason whose way forward is the client's own
   * profile, where Add card is (ClientProfileCard). Computed beside the
   * reason rather than parsed out of the sentence. */
  const needsCard =
    schedProblem === null &&
    client !== null &&
    !cardLookup?.loading &&
    !cardLookup?.error &&
    !card;

  /* The Test rehearsal: purchasecontract supports Test: true, so the
   * first-payment total on the confirm is the SERVER's number. Runs
   * whenever the purchasable pair (client, usable card) is in place. */
  useEffect(() => {
    if (purchased.current) return;
    if (clientId === null || blockReason !== null) {
      setRehearsal(null);
      return;
    }
    const gen = ++rehearseGen.current;
    setRehearsal({ loading: true, total: null, suppressed: null, error: null });
    fetch("/api/purchase-contract", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        contractId: contract.id,
        clientId,
        test: true,
        /* T99: the rehearsal is priced for the SAME dates the purchase
         * will send, so the figure on the button is the figure charged. */
        ...(startKey !== null ? { startDate: startKey } : {}),
        ...(billing !== null ? { billing } : {}),
      }),
    })
      .then(async (r) => {
        const body = await r.json();
        if (rehearseGen.current !== gen) return;
        if (r.ok && body?.ok === true) {
          setRehearsal({
            loading: false,
            total:
              typeof body?.totals?.total === "number"
                ? body.totals.total
                : null,
            suppressed: null,
            error: null,
          });
        } else if (r.ok && body?.suppressed) {
          setRehearsal({
            loading: false,
            total: null,
            suppressed: String(body.suppressed),
            error: null,
          });
        } else {
          setRehearsal({
            loading: false,
            total: null,
            suppressed: null,
            error: String(body?.error ?? `HTTP ${r.status}`),
          });
        }
      })
      .catch((e) => {
        if (rehearseGen.current !== gen) return;
        setRehearsal({
          loading: false,
          total: null,
          suppressed: null,
          error: e instanceof Error ? e.message : String(e),
        });
      });
  }, [contract.id, clientId, blockReason, startKey, billing, rehearseNonce]);

  /* The commitment, restated with the server's first-payment total once
   * the rehearsal lands. Under suppression no server total exists, so
   * the catalog's figure stands with an explicit "as quoted by Mindbody
   * at charge time" note below. */
  const serverTotal = rehearsal?.total ?? null;
  const commitment = commitmentText(
    contract,
    serverTotal,
    startKey,
    billing ?? undefined,
  );

  /* T99: with a chosen start day the prorated first payment can ONLY be
   * Mindbody's. The catalog's figure is the un-prorated one, so a
   * rehearsal that answered no total leaves the charge refused, in
   * words, rather than showing an amount this app invented. Under
   * suppression the rehearsal never left the building, and that case
   * already says so on its own line; it is not a sale either way. */
  const noProratedFigure =
    startKey !== null &&
    rehearsal !== null &&
    !rehearsal.loading &&
    rehearsal.error === null &&
    rehearsal.suppressed === null &&
    serverTotal === null;

  const confirmable =
    blockReason === null &&
    !purchasing &&
    rehearsal !== null &&
    !rehearsal.loading &&
    rehearsal.error === null &&
    !noProratedFigure &&
    standingHolds.length === 0;

  /** T305: Understood on every hold standing for this client, then a
   *  fresh read. A hold the server could not record stays, said so. */
  const acknowledgeHolds = async () => {
    if (holdBusy || standingHolds.length === 0) return;
    setHoldBusy(true);
    setHoldNote(null);
    try {
      let failed = false;
      for (const h of standingHolds) {
        if (h.kind === "pending") continue;
        if (!(await acknowledgeServerHold(h.id))) failed = true;
      }
      if (failed) {
        setHoldNote(
          "The server could not record the Understood, so the hold stands. Try again in a moment.",
        );
      }
      await loadHolds();
    } finally {
      setHoldBusy(false);
    }
  };

  const doPurchase = async (auth?: {
    /** T205: the signature this membership rides on, or the PIN token
     *  that stood in for it. Exactly one, and only when the setting is
     *  on; the route ignores both when it is off. */
    displayRequestId?: string;
    token?: string;
  }) => {
    if (inFlight.current || !confirmable || clientId === null) return;
    inFlight.current = true;
    setPurchasing(true);
    onBusyChange(true);
    setOutcome(null);
    try {
      /* The number the confirm button displayed. The route rehearses
       * again at purchase time and REFUSES if Mindbody now prices the
       * first payment differently: the tap agreed to these words, so a
       * changed price must come back to the screen, never be charged
       * silently. */
      /* T99: with a chosen day only the rehearsal's figure may be
       * restated; the catalog's is the un-prorated amount. */
      const shownFirst =
        serverTotal ?? (startKey === null ? contract.firstPaymentTotal : null);
      const res = await fetch("/api/purchase-contract", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          contractId: contract.id,
          clientId,
          ...(startKey !== null ? { startDate: startKey } : {}),
          ...(billing !== null ? { billing } : {}),
          ...(shownFirst !== null ? { expectedFirstTotal: shownFirst } : {}),
          ...(auth?.displayRequestId
            ? { displayRequestId: auth.displayRequestId }
            : {}),
          ...(auth?.token ? { signatureOverride: { token: auth.token } } : {}),
        }),
      });
      let body: any = null;
      try {
        body = await res.json();
      } catch {
        /* fall through to the status handling below */
      }
      if (body?.staffSessionEnded === true) onStaffSessionEnded();
      if (body === null && (res.ok || res.status >= 500)) {
        /* Same reading as /api/checkout's caller: an unreadable answer
         * to a money write may have processed. Never "not charged". */
        setOutcome({
          kind: "ambiguous",
          message: res.ok
            ? "The server answered but the outcome could not be read."
            : `The server's answer (HTTP ${res.status}) carried no readable outcome.`,
        });
      } else if (res.ok && body?.ok === true) {
        /* The paid confirmation RESTATES what recurs; a membership that
         * quietly starts an autopay is the one outcome this dialog must
         * never produce. */
        const paidTotal =
          typeof body?.total === "number" ? body.total : serverTotal;
        purchased.current = true;
        onPurchased(clientId);
        setOutcome({
          kind: "paid",
          summary:
            `${contract.name} started for ${client?.name ?? "the client"}. ` +
            commitmentText(
              contract,
              paidTotal,
              startKey,
              billing ?? undefined,
            ).replace(
              /^Charge/,
              "Charged",
            ),
          detail: body?.clientContractId
            ? `Contract ${body.clientContractId} on their account.`
            : null,
          actorNote: body?.actorFallback
            ? actorFallbackLine(body.actorFallback)
            : null,
        });
      } else if (res.ok && body?.suppressed) {
        setOutcome({ kind: "suppressed", mode: String(body.suppressed) });
      } else if (body?.ambiguous === true) {
        setOutcome({
          kind: "ambiguous",
          message: String(body?.error ?? "The purchase did not answer."),
        });
      } else {
        if (body?.stage === "reprice") {
          /* The price moved between the label and the tap: re-rehearse
           * so the commitment button restates the CURRENT number. */
          setRehearseNonce((n) => n + 1);
        }
        if (body?.reason === "held") {
          /* T305: refused before anything reached Mindbody. The hold
           * block below says why and carries its own Understood. */
          const named = serverHoldsFrom(body?.holds).filter(
            (h) => h.kind !== "walkin",
          );
          if (named.length > 0) {
            setHolds(named);
            return;
          }
          void loadHolds();
        }
        setOutcome({
          kind: "error",
          message: String(body?.error ?? `HTTP ${res.status}`),
        });
      }
    } catch {
      setOutcome({ kind: "ambiguous", message: "" });
    } finally {
      inFlight.current = false;
      setPurchasing(false);
      onBusyChange(false);
      /* T305: whatever the answer, read the holds again, so one this
       * purchase left (an answer that may have moved money) is on screen
       * with its Understood before anyone taps the charge again. */
      void loadHolds();
    }
  };

  /* T205: the purchase, once the signature (or the PIN) is in hand. The
   * SSE listener below runs from an effect mounted once, so it reads the
   * LATEST closure through a ref rather than the one that existed when
   * the stream opened. */
  const purchaseRef = useRef(doPurchase);
  useEffect(() => {
    purchaseRef.current = doPurchase;
  });

  /**
   * Put the contract on the customer screen and wait for the signature.
   *
   * Nothing is charged here, and the browser sends nothing the student
   * reads: the server fetches the contract, prices the first payment
   * with its own `Test: true` rehearsal and hashes the terms, and keeps
   * the client, the contract, the day and that hash where the display
   * cannot see them. /api/purchase-contract checks all four before it
   * sells anything.
   */
  const presentContract = useCallback(async (): Promise<void> => {
    if (clientId === null) return;
    try {
      const res = await fetch("/api/display/present", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind: "contract",
          contractId: contract.id,
          clientId,
          ...(startKey !== null ? { startDate: startKey } : {}),
          ...(billing !== null ? { billing } : {}),
        }),
      });
      const body = await res.json().catch(() => null);
      if (res.ok && typeof body?.requestId === "string") {
        setSignNote(null);
        setSign({ stage: "waiting", requestId: body.requestId });
        return;
      }
      if (body?.reason === "busy") {
        setSign({
          stage: "busy",
          ...(body?.holdingSignup === true ? { signup: true } : {}),
        });
        return;
      }
      if (body?.reason === "noterms") {
        setSign({
          stage: "noterms",
          why:
            typeof body?.error === "string"
              ? body.error
              : "This membership has no terms written in Mindbody.",
        });
        return;
      }
      setSign({
        stage: "offline",
        why:
          typeof body?.error === "string"
            ? body.error
            : "The customer screen could not be used.",
      });
    } catch {
      setSign({
        stage: "offline",
        why: "The customer screen could not be reached.",
      });
    }
  }, [clientId, contract.id, startKey, billing]);

  /* Wait: the present is retried until the screen comes free, and the
   * contract goes up by itself the moment it does. */
  useEffect(() => {
    if (!waitingForScreen || sign?.stage !== "busy") return;
    const timer = setInterval(() => void presentContract(), 3_000);
    return () => clearInterval(timer);
  }, [waitingForScreen, sign, presentContract]);

  /* The stream, while a signature is outstanding. `completed` buys the
   * membership with no further tap (the design's whole point);
   * `refused` closes the wait with one quiet line; a disconnected screen
   * says so rather than leaving a teacher watching a dead wait. */
  useEffect(() => {
    if (sign?.stage !== "waiting") return;
    const wanted = sign.requestId;
    let source: EventSource | null = null;
    try {
      source = new EventSource("/api/display/events");
    } catch {
      return;
    }
    const parse = (ev: MessageEvent): Record<string, unknown> | null => {
      try {
        const data: unknown = JSON.parse(ev.data);
        return data && typeof data === "object"
          ? (data as Record<string, unknown>)
          : null;
      } catch {
        return null;
      }
    };
    const onCompleted = (ev: Event) => {
      const data = parse(ev as MessageEvent);
      if (data?.kind !== "contract" || data.requestId !== wanted) return;
      setWaitingForScreen(false);
      setSign(null);
      setSignNote("Signed on the customer screen.");
      void purchaseRef.current({ displayRequestId: wanted });
    };
    const onRefused = (ev: Event) => {
      const data = parse(ev as MessageEvent);
      /* BY ID, like the completion: a stream that opens with no
         `Last-Event-ID` is replayed the hub's recent events, and an
         earlier contract's refusal must not close this wait. */
      if (data?.kind !== "contract" || data.requestId !== wanted) return;
      setWaitingForScreen(false);
      setSign(null);
      setSignNote("Customer did not sign.");
    };
    const onDisconnected = () => {
      /* A stream that opens with no `Last-Event-ID` is replayed the
         hub's recent events, which can include a `disconnected` from
         before this wait began (an unpair, a screen that slept an hour
         ago). So the event is a PROMPT to ask, not an answer: only a
         screen the server says is gone now ends the wait. */
      void fetch("/api/admin/display")
        .then((r) => (r.ok ? r.json() : null))
        .then((body) => {
          if (body === null) return;
          if (body.paired === true && body.connected === true) return;
          setSign({ stage: "offline", why: "Customer screen disconnected." });
        })
        .catch(() => undefined);
    };
    source.addEventListener("completed", onCompleted);
    source.addEventListener("refused", onRefused);
    source.addEventListener("disconnected", onDisconnected);
    return () => {
      source?.removeEventListener("completed", onCompleted);
      source?.removeEventListener("refused", onRefused);
      source?.removeEventListener("disconnected", onDisconnected);
      source?.close();
    };
  }, [sign]);

  /* The dialog unmounting mid-flight must not leave the overlay
   * believing money is still moving. */
  useEffect(() => {
    return () => onBusyChange(false);
  }, [onBusyChange]);

  /* Escape closes the dialog -- never mid-purchase, and never while the
   * attach search is stacked above (that layer takes the press). */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || purchasing || modalAbove) return;
      /* T99: the start-date calendar is a layer above this dialog, so
       * Escape closes that first and the dialog stays open. */
      if (startOpen) {
        setStartOpen(false);
        return;
      }
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [purchasing, modalAbove, startOpen, onClose]);

  return (
    <div
      className="modal-scrim"
      role="presentation"
      onClick={() => {
        if (!purchasing) onClose();
      }}
    >
      <div
        className="modal modal-sale modal-contract"
        role="dialog"
        aria-modal="true"
        aria-label={`Start the ${contract.name} membership`}
        onClick={(e) => e.stopPropagation()}
      >
        <p className="modal-title">{contract.name}</p>

        {/* T305: a charge for this client that may have moved money and
            nobody has acknowledged (T253). FIRST in the dialog, where it
            cannot be scrolled past, and in place of the charge: the
            route refuses it from every iPad until this Understood. A
            charge still running cannot be acknowledged, only looked at
            again. */}
        {standingHolds.length > 0 && outcome?.kind !== "paid" ? (
          <div className="sale-stop modal-note-gap" role="alert">
            {standingHolds.map((h) => (
              <p key={h.id} className="pay-split-why">
                {contractHoldLine(h)}
                {h.saleId ? ` Sale ${h.saleId}.` : ""}
              </p>
            ))}
            <p className="pay-split-why">
              {standingHolds.some((h) => h.kind === "pending")
                ? "Nothing can be started for them until that charge answers."
                : "Check their account in Mindbody (the sale, and any membership it started). Nothing can be started for them until you tap Understood."}
            </p>
            {holdNote !== null ? (
              <p className="pay-split-why">{holdNote}</p>
            ) : null}
            <div className="contract-hold-actions">
              <button
                className="class-change pay-dismiss"
                disabled={holdBusy}
                onClick={() => void loadHolds()}
              >
                Check again
              </button>
              {standingHolds.some((h) => h.kind !== "pending") ? (
                <button
                  className="class-change pay-dismiss"
                  disabled={holdBusy}
                  onClick={() => void acknowledgeHolds()}
                >
                  {holdBusy ? "One moment..." : "Understood"}
                </button>
              ) : null}
            </div>
          </div>
        ) : null}


        {/* The terms, from the API's own numbers (Contract model,
            sale.yml:5445): first payment, the recurring amount and
            cadence, and the lifespan total where Mindbody computes one.
            The first payment upgrades to the server-rehearsed total the
            moment the Test call answers. */}
        <div className="contract-rows">
          <div className="contract-row">
            <span>
              {startKey === null || billing === "today"
                ? "First payment (today)"
                : billing === "prorate"
                  ? "First payment today (prorated)"
                  : "Due today"}
            </span>
            <span className="amt">
              {rehearsal?.loading ? (
                <span className="spinner" aria-label="working" />
              ) : serverTotal !== null ? (
                money(serverTotal)
              ) : startKey === null && contract.firstPaymentTotal !== null ? (
                money(contract.firstPaymentTotal)
              ) : (
                /* T99: no catalog fallback for a chosen day. The
                   un-prorated figure is not this charge. */
                "--"
              )}
            </span>
          </div>
          {contract.autopayEnabled &&
          contract.recurringPaymentTotal !== null &&
          contract.recurringPaymentTotal > 0 ? (
            <div className="contract-row">
              <span>Then</span>
              <span className="amt">
                {money(contract.recurringPaymentTotal)}{" "}
                {frequencyPhrase(contract)}
              </span>
            </div>
          ) : contract.autopayEnabled &&
            contract.recurringPaymentTotal === null ? (
            /* Autopay is ON but Mindbody returned no amount: never say
               "none" about a recurring charge that exists. The sale is
               refused above (scheduleProblem). */
            <div className="contract-row">
              <span>Recurring</span>
              <span>amount unavailable</span>
            </div>
          ) : (
            <div className="contract-row">
              <span>Recurring</span>
              <span>none</span>
            </div>
          )}
          {contract.totalContractTotal !== null &&
          contract.totalContractTotal > 0 ? (
            <div className="contract-row">
              <span>Contract total</span>
              <span className="amt">{money(contract.totalContractTotal)}</span>
            </div>
          ) : null}
          <div className="contract-row">
            <span>Payment</span>
            <span>
              {card && !card.expired ? `Stored card ...${card.lastFour}` : "--"}
            </span>
          </div>
        </div>

        {/* T99: the start control. One 64px row that reads "Starts
            today" until a teacher opens it; the calendar above it is
            what changes the dates sent, and every change re-runs the
            rehearsal so the figure above is always Mindbody's for THESE
            dates. */}
        <button
          className={"contract-start" + (startKey !== null ? " chosen" : "")}
          /* Once the membership has started, the day it started on is a
           * fact, not a choice: the row stays on screen and stops
           * taking taps. */
          disabled={purchasing || outcome?.kind === "paid"}
          aria-label={
            startKey === null
              ? "Starts today. Choose another start date"
              : `Starts ${dayKeyLabel(startKey)}. Choose another start date`
          }
          onClick={() => setStartOpen(true)}
        >
          <span>Starts</span>
          <span className="contract-start-day">
            {startKey === null ? "Today" : dayKeyLabel(startKey)}
            <ChevronIcon />
          </span>
        </button>

        {/* T300: how a later start is billed. Prorated from today by
            default (the member is in now, the contract's payments run
            from the day); off, the membership starts on the day, and
            its first payment is on that day unless taken today. Each
            change re-runs the rehearsal, so the figure above is always
            Mindbody's for the shape on screen. */}
        {startKey !== null ? (
          <>
            <ContractChoice
              label="Membership starts"
              disabled={purchasing || outcome?.kind === "paid"}
              options={[
                { key: "now", text: "Today, prorated" },
                { key: "day", text: dayKeyLabel(startKey) },
              ]}
              chosen={prorate ? "now" : "day"}
              onChoose={(k) => setProrate(k === "now")}
            />
            {!prorate ? (
              <ContractChoice
                label="First payment"
                disabled={purchasing || outcome?.kind === "paid"}
                options={[
                  { key: "day", text: dayKeyLabel(startKey) },
                  { key: "today", text: "Today" },
                ]}
                chosen={payToday ? "today" : "day"}
                onChoose={(k) => setPayToday(k === "today")}
              />
            ) : null}
          </>
        ) : null}

        {/* T205: the explicit way to put the contract in front of the
            student, when there is a screen to put it on. With the rule
            ON, Buy presents it first anyway (below) and this is the same
            act said plainly; with the rule OFF, this is how a studio
            that wants a signature on THIS membership still takes one.
            64px like every other tap target here. */}
        {displayConnected && sign === null && outcome?.kind !== "paid" ? (
          <button
            className="contract-start"
            disabled={
              purchasing || blockReason !== null || standingHolds.length > 0
            }
            onClick={() => void presentContract()}
          >
            <span>Sign on the customer screen</span>
            <span className="contract-start-day">Send</span>
          </button>
        ) : null}

        {contract.agreementTerms ? (
          /* The terms are PLAIN TEXT by the time they reach here: the
             server reduced Mindbody's HTML (T99, src/lib/richtext.ts).
             Rendered as text, never injected. */
          <div className="contract-agree" tabIndex={0}>
            {contract.agreementTerms}
          </div>
        ) : null}

        {blockReason !== null ? (
          <div className="pass-note modal-note-gap">
            {blockReason}
            {!client ? (
              <button
                className="class-change contract-attach"
                onClick={onRequestAttach}
              >
                Attach a client
              </button>
            ) : null}
            {/* T206: the card goes on from HERE. A teacher who has got
                this far should not have to leave the membership, find
                the roster, open a profile and come back. The same
                CardModal the profile opens, and on a save the sale
                screen's card lookup runs again, so the notice clears
                and the rehearsal starts without this dialog closing. */}
            {needsCard && client ? (
              <button
                className="class-change contract-attach"
                onClick={() => {
                  setCardNote(null);
                  setCardOpen(true);
                }}
              >
                Add card
              </button>
            ) : null}
          </div>
        ) : rehearsal?.error ? (
          <div className="sale-stop modal-note-gap">
            Mindbody refused the rehearsal: {rehearsal.error}
            <button
              className="class-change pay-dismiss"
              onClick={() => setRehearseNonce((n) => n + 1)}
            >
              Retry
            </button>
          </div>
        ) : noProratedFigure ? (
          <div className="sale-stop modal-note-gap">
            Mindbody priced this start date without a first payment
            figure, so the prorated amount cannot be shown. Start it
            today, or sell it from Mindbody with that date.
          </div>
        ) : rehearsal?.suppressed ? (
          <p className="pass-note t-suppressed modal-note-gap">
            {rehearsal.suppressed === "dry-run"
              ? "Dry run: Mindbody did not price the first payment; the amount shown is the catalog's, and the first charge is as quoted by Mindbody at charge time. The purchase itself will be suppressed too."
              : "Write guard: Mindbody did not price the first payment for this client; the purchase itself will be suppressed too."}
          </p>
        ) : null}

        {outcome?.kind === "paid" ? (
          <div className="pay-done" role="status">
            <p className="pay-done-line">{outcome.summary}</p>
            {outcome.detail ? (
              <p className="pay-done-detail">{outcome.detail}</p>
            ) : null}
            {outcome.actorNote ? (
              <p className="pay-done-detail actor-note">{outcome.actorNote}</p>
            ) : null}
            <button className="class-change" onClick={onClose}>
              Done
            </button>
          </div>
        ) : outcome?.kind === "suppressed" ? (
          <div className="pass-note t-suppressed modal-note-gap" role="status">
            {outcome.mode === "dry-run"
              ? "Dry run: no membership was started and nothing was charged."
              : "Write guard: no membership was started and nothing was charged."}
          </div>
        ) : outcome?.kind === "ambiguous" ? (
          <div className="sale-stop modal-note-gap" role="alert">
            The membership purchase may or may not have gone through, and a
            contract may now exist. Check the client&apos;s account in
            Mindbody for the contract (or the dev drawer) before trying
            again.
            {outcome.message ? ` (${outcome.message})` : ""}
          </div>
        ) : outcome?.kind === "error" ? (
          <div className="sale-stop modal-note-gap" role="alert">
            Not started: {outcome.message}
          </div>
        ) : null}

        {/* T205: the customer's signature, while it is outstanding. It
            stands where the teacher is already looking, says what is
            being waited for, and carries the ways out: Cancel (the
            dialog stays exactly as it was), and the D5 PIN override. A
            busy screen adds the design's Wait and Take over. Nothing
            here sells: the purchase follows the customer's own
            signature, or the PIN. */}
        {sign !== null ? (
          <div className="approve-wait" role="status">
            <p className="approve-wait-title">
              {sign.stage === "waiting"
                ? "Waiting for the customer to sign"
                : sign.stage === "busy"
                  ? sign.signup === true
                    ? "Someone is signing up on the customer screen."
                    : "The customer screen is busy."
                  : sign.stage === "offline"
                    ? "The customer screen is not connected."
                    : sign.stage === "noterms"
                      ? "Nothing to sign for this membership"
                      : "Selling without a signature"}
            </p>
            <p className="approve-wait-sub">
              {sign.stage === "waiting"
                ? "The contract is on their screen. The membership starts the moment they sign."
                : sign.stage === "busy"
                  ? waitingForScreen
                    ? "Waiting for it to come free. The contract goes up by itself."
                    : sign.signup === true
                      ? `Wait for them to finish, take the screen over, or sell it ${withPin ? "with your PIN" : "without a signature"}.`
                      : `Wait for it, take it over, or sell it ${withPin ? "with your PIN" : "without a signature"}.`
                  : sign.stage === "offline"
                    ? `${sign.why} ${withPin ? "This membership needs your PIN, or a screen to sign on." : "Connect one to sign on, or sell it without a signature."}`
                    : sign.stage === "noterms"
                      ? sign.why
                      : withPin
                        ? "Enter your PIN in the box."
                        : "Confirm it in the box."}
            </p>
            {sign.stage !== "pin" ? (
              <div className="approve-wait-buttons">
                <button
                  type="button"
                  className="approve-wait-btn"
                  disabled={purchasing}
                  onClick={() => {
                    setWaitingForScreen(false);
                    setSign(null);
                    setSignNote(null);
                    if (sign.stage === "waiting") {
                      void cancelOnDisplay();
                    }
                  }}
                >
                  Cancel
                </button>
                {sign.stage === "busy" && !waitingForScreen ? (
                  <button
                    type="button"
                    className="approve-wait-btn"
                    disabled={purchasing}
                    onClick={() => setWaitingForScreen(true)}
                  >
                    Wait
                  </button>
                ) : null}
                {sign.stage === "busy" ? (
                  <button
                    type="button"
                    className="approve-wait-btn"
                    disabled={purchasing}
                    onClick={() => {
                      /* Take over: the screen apologises for a few
                         seconds before the contract goes up, so the
                         student it interrupted is not simply replaced by
                         somebody else's membership. */
                      setWaitingForScreen(false);
                      void (async () => {
                        await cancelOnDisplay({ takenOver: true }).catch(() => undefined);
                        await new Promise((r) => setTimeout(r, 3_000));
                        await presentContract();
                      })();
                    }}
                  >
                    Take over
                  </button>
                ) : null}
                <button
                  type="button"
                  className="approve-wait-btn go"
                  disabled={purchasing}
                  onClick={() => {
                    setWaitingForScreen(false);
                    setSign({
                      stage: "pin",
                      because:
                        sign.stage === "offline" || sign.stage === "noterms"
                          ? sign.why
                          : sign.stage === "busy"
                            ? sign.signup === true
                              ? "Someone was signing up on the customer screen."
                              : "The customer screen is busy."
                            : "The customer has not signed on the screen.",
                    });
                  }}
                >
                  Sell without a signature
                </button>
              </div>
            ) : null}
          </div>
        ) : signNote !== null ? (
          <p className="approve-wait-sub">{signNote}</p>
        ) : null}

        {cardNote !== null ? (
          <p className="pass-note modal-note-gap">{cardNote}</p>
        ) : null}

        {outcome?.kind !== "paid" ? (
          <div className="modal-actions">
            <button
              className="modal-cancel"
              disabled={purchasing}
              onClick={onClose}
            >
              Cancel
            </button>
            {/* THE commitment button: the recurring terms ARE the label,
                so tapping it is agreeing to exactly what it says. */}
            <button
              className="modal-confirm go contract-confirm"
              disabled={!confirmable || sign !== null}
              onClick={() => {
                /* T205: with the rule on, Buy PRESENTS the contract
                   first and the purchase follows the signature. With it
                   off, or with a signature already spent on a retry,
                   this is T30's own tap unchanged. The server enforces
                   the rule either way. */
                if (requiresSignature) {
                  if (displayConnected) {
                    void presentContract();
                  } else {
                    setSign({
                      stage: "offline",
                      why: "No customer screen is paired.",
                    });
                  }
                  return;
                }
                void doPurchase();
              }}
            >
              {purchasing ? (
                <>
                  <span className="spinner" aria-label="working" /> Starting...
                </>
              ) : schedProblem ? (
                /* Never display a commitment the schedule cannot back;
                   the refusal above says why. */
                "Not sellable here"
              ) : noProratedFigure ? (
                /* T99: no invented number on the button either. */
                "No prorated figure for that date"
              ) : (
                commitment
              )}
            </button>
          </div>
        ) : null}
        {/* T205: the D5 override. The PIN is T48's, minted for the
            "contract" purpose alone, and /api/purchase-contract verifies
            it, spends it once and files it on the client with this
            teacher's name. */}
        {sign?.stage === "pin" ? (
          <ApprovalDialog
            because={sign.because}
            purpose={CONTRACT_PURPOSE}
            title="Sell this membership without a signature"
            note="Your name goes on the client's record as the person who sold it unsigned."
            onCancel={() => setSign(null)}
            onArmed={(armed: ApprovalArmed) => {
              setSign(null);
              setSignNote(null);
              void doPurchase({ token: armed.token });
            }}
          />
        ) : null}
        {/* T206: the card form, above this dialog (its scrim is
            `over-profile`, z-index 32, against this one's 30). `current`
            is null because this is only offered when there is no card
            to replace. */}
        {cardOpen && client ? (
          <CardModal
            mode="file"
            clientId={client.id}
            name={client.name}
            current={null}
            onClose={() => setCardOpen(false)}
            onSaved={(_card, note) => {
              setCardOpen(false);
              setCardNote(note);
              /* The lookup that gates this dialog is the sale screen's,
                 so the refresh is asked for rather than done here. */
              onCardRefresh?.();
            }}
          />
        ) : null}

        {startOpen ? (
          <StartDatePicker
            chosen={startKey}
            onPick={(key) => {
              /* Today's own key IS today: the same null the dialog
               * opened with, so nothing extra is sent. */
              setStartKey(key === studioToday() ? null : key);
              setStartOpen(false);
            }}
            onClose={() => setStartOpen(false)}
          />
        ) : null}
      </div>
    </div>
  );
}

/** T305: one charge hold in the contract dialog's words. The time is the
 *  studio's, as the route's own sentence writes it. */
function contractHoldLine(h: ServerHold): string {
  const when = new Date(h.createdAt).toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    timeZone: "America/Los_Angeles",
  });
  if (h.kind === "pending") {
    return `A charge for this client started at ${when} and has not answered yet.`;
  }
  if (h.kind === "sold-nothing") {
    return `A charge for this client at ${when} took a payment and sold nothing.`;
  }
  if (h.kind === "partial") {
    return `A charge for this client at ${when} was only partly sold.`;
  }
  return `A charge for this client at ${when} may or may not have gone through.`;
}

/**
 * T300: one labelled pair of 64px choices in the contract dialog. The
 * chosen one is drawn in --accent (selected) and says so to a screen
 * reader with aria-pressed.
 */
function ContractChoice(props: {
  label: string;
  options: { key: string; text: string }[];
  chosen: string;
  disabled: boolean;
  onChoose: (key: string) => void;
}) {
  const { label, options, chosen, disabled, onChoose } = props;
  return (
    <div className="contract-choice" role="group" aria-label={label}>
      <span className="contract-choice-label">{label}</span>
      <div className="contract-choice-opts">
        {options.map((o) => (
          <button
            key={o.key}
            className={
              "contract-choice-opt" + (o.key === chosen ? " chosen" : "")
            }
            aria-pressed={o.key === chosen}
            disabled={disabled}
            onClick={() => {
              if (o.key !== chosen) onChoose(o.key);
            }}
          >
            {o.text}
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * T99: the start-date calendar. The roster's month grid idiom (T46,
 * page.tsx "Pick a day") in the same classes: 64px month arrows, 64px
 * day cells, today ringed, the chosen day filled. Only today to a year
 * out is tappable, which is the window the server enforces; a day
 * outside it is disabled rather than hidden, so a teacher can see why
 * last Tuesday cannot be picked.
 */
function StartDatePicker(props: {
  chosen: string | null;
  onPick: (key: string) => void;
  onClose: () => void;
}) {
  const { chosen, onPick, onClose } = props;
  const todayKey = studioToday();
  const selected = chosen ?? todayKey;
  const [month, setMonth] = useState<{ y: number; m: number }>(() => ({
    y: Number(selected.slice(0, 4)),
    m: Number(selected.slice(5, 7)),
  }));

  const firstOfMonth = `${month.y}-${String(month.m).padStart(2, "0")}-01`;
  /* The last pickable day, the same window the server enforces. */
  const t = keyToDate(todayKey);
  const lastKey = dateToKey(
    new Date(t.getFullYear(), t.getMonth(), t.getDate() + START_MAX_DAYS),
  );
  /* A month with no pickable day in it is not worth walking to. */
  const prevMonthEnd = dateToKey(new Date(month.y, month.m - 1, 0));
  const nextMonthFirst = dateToKey(new Date(month.y, month.m, 1));
  const canGoBack = prevMonthEnd >= todayKey;
  const canGoOn = nextMonthFirst <= lastKey;

  return (
    <div className="modal-scrim" role="presentation" onClick={onClose}>
      <div
        className="modal modal-cal"
        role="dialog"
        aria-modal="true"
        aria-label="Pick a start date"
        onClick={(e) => e.stopPropagation()}
      >
        <button className="row-icon modal-x" aria-label="Close" onClick={onClose}>
          <CloseIcon />
        </button>
        <div className="cal-head">
          <button
            className="cal-nav"
            aria-label="Previous month"
            disabled={!canGoBack}
            onClick={() =>
              setMonth(({ y, m }) => (m === 1 ? { y: y - 1, m: 12 } : { y, m: m - 1 }))
            }
          >
            <ChevronLeftIcon />
          </button>
          <p className="modal-title cal-title">
            {keyToDate(firstOfMonth).toLocaleDateString([], {
              month: "long",
              year: "numeric",
            })}
          </p>
          <button
            className="cal-nav"
            aria-label="Next month"
            disabled={!canGoOn}
            onClick={() =>
              setMonth(({ y, m }) => (m === 12 ? { y: y + 1, m: 1 } : { y, m: m + 1 }))
            }
          >
            <ChevronRightIcon />
          </button>
        </div>
        <div className="cal-grid" role="grid" aria-label="Days">
          {["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"].map((d) => (
            <span key={`wd-${d}`} className="cal-wd" aria-hidden="true">
              {d}
            </span>
          ))}
          {(() => {
            const lead = keyToDate(firstOfMonth).getDay();
            const count = new Date(month.y, month.m, 0).getDate();
            const cells: ReactNode[] = [];
            for (let i = 0; i < lead; i++) {
              cells.push(<span key={`blank-${i}`} className="cal-blank" />);
            }
            for (let d = 1; d <= count; d++) {
              const key =
                `${month.y}-${String(month.m).padStart(2, "0")}` +
                `-${String(d).padStart(2, "0")}`;
              const isToday = key === todayKey;
              const past = key < todayKey;
              const tooFar = daysBetween(todayKey, key) > START_MAX_DAYS;
              cells.push(
                <button
                  key={key}
                  className={
                    "cal-day" +
                    (isToday ? " today" : "") +
                    (key === selected ? " sel" : "")
                  }
                  disabled={past || tooFar}
                  aria-pressed={key === selected}
                  aria-label={
                    dayKeyLabel(key) +
                    (isToday ? ", today" : "") +
                    (past ? ", in the past" : tooFar ? ", too far ahead" : "")
                  }
                  onClick={() => onPick(key)}
                >
                  {d}
                </button>,
              );
            }
            return cells;
          })()}
        </div>
        <div className="modal-actions">
          <button className="modal-cancel" onClick={onClose}>
            Cancel
          </button>
          <button className="modal-confirm go" onClick={() => onPick(todayKey)}>
            Today
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * T85: what the nav bar's Pay item needs from the sale, reported upward
 * whenever it changes. `payWhy` is the reason Pay cannot be entered (the
 * item's title, aria-disabled when it is not null) and `payTap` is the
 * shelf Pay button's own handler, gates included, so the bar and the
 * button can never disagree about what a tap does. `charging` locks
 * every item that would leave the pay screen.
 */
export interface SaleNavState {
  payWhy: string | null;
  charging: boolean;
  payTap: () => void;
  /** T102: why no item may leave the screen right now, or null. One
   *  case: a gift card id is on the done screen and has not been
   *  written on the card yet. */
  holdWhy: string | null;
  /** T249: why the Cart screen may not be CLOSED right now, or null: an
   *  outcome that may have moved money and has not been acknowledged, or
   *  a part-sold ticket not yet emptied. Holds Sign-in only; Cart stays
   *  live, because it is how the teacher reaches Empty cart. */
  closeWhy: string | null;
}

export default function SaleScreen(props: {
  open: boolean;
  onClose: () => void;
  /** T85: which screen the nav bar is on. The mode lives in page.tsx,
   *  because the bar is rendered there and "Buy" and "Pay" are two of
   *  its five items; the overlay only reads it and asks for changes. */
  mode: "shelf" | "pay";
  onModeChange: (mode: "shelf" | "pay") => void;
  /** T85: called whenever the nav bar's reading of Pay changes. */
  onNavState: (state: SaleNavState) => void;
  config: ModeConfig | null;
  client: SaleClient | null;
  /** T206: bumped by page.tsx whenever a card was saved anywhere (the
   *  client profile's own Add card, for instance). The card lookup
   *  below re-runs on it, so a card added while this screen is open is
   *  seen without a reload. */
  cardVersion?: number;
  /** Opens the existing search modal in attach mode (page.tsx owns it). */
  onRequestAttach: () => void;
  /** T91: opens the T59b New client form (page.tsx owns it, as it owns
   *  the attach modal, so the form stacks above this overlay). On create
   *  page.tsx attaches the new person, which clears the walk-in flag. */
  onRequestNewClient: () => void;
  /** T91: the amber note a New client create from this screen produced (a
   *  suppressed write, or the service-account fallback line), shown in
   *  the ticket's note slot; `onClientNoteRead` retires it. */
  clientNote: string | null;
  onClientNoteRead: () => void;
  onDetachClient: () => void;
  /**
   * T90: open that SAME modal to pick who ONE line is for ("Who is this
   * for?"). `hasRecipient` tells page.tsx to offer the row that clears
   * it. The pick comes back through `recipientPick`; the cart is this
   * component's, so nothing about who is attached moves.
   */
  onRequestRecipient?: (lineKey: string, hasRecipient: boolean) => void;
  /**
   * T90: the answer to the last onRequestRecipient. `nonce` is what makes
   * a repeat pick of the same person on the same line arrive; a null
   * `client` is the clear row. Applied once and then left alone.
   */
  recipientPick?: {
    nonce: number;
    lineKey: string;
    client: SaleRecipient | null;
  } | null;
  /** True while a modal (search, info view) is stacked above the overlay,
   *  so Escape peels that layer instead of closing the sale. */
  modalAbove: boolean;
  /** T30: called after a REAL contract purchase so page.tsx can drop the
   *  client's pass caches and refresh the roster, best-effort. */
  onContractPurchased?: (clientId: string) => void;
  /** Called after a charge that may have moved money for the attached
   *  client, so page.tsx can drop their pass caches and refresh the
   *  roster: a sale spends credit and can add a pass, and the row behind
   *  the overlay must not keep showing the pre-sale numbers (Pete, fourth
   *  live test). Best-effort; the sale stands whatever happens here. */
  onSaleCompleted?: (clientId: string) => void;
  /** T49: a money write answered that the signed-in teacher's token is
   *  no longer valid; page.tsx clears the header control. */
  onStaffSessionEnded?: () => void;
  /**
   * T88: every sale the last charge made, so page.tsx can finish a
   * check-in the teacher started from the pay dialog. Reported for a
   * completed sale only: a suppressed or refused charge sold nothing and
   * must never look like it did.
   */
  onSold?: (sales: readonly SoldSale[]) => void;
  /**
   * T88: the check-in waiting on this sale, set by page.tsx when the
   * teacher left the pay dialog through "Buy and check in". The screen
   * rings the pass up once (`nonce` is what makes a second visit to the
   * same pass arrive), says what the sale finishes with above the
   * ticket, and reports the pending state DEAD as soon as the ticket
   * stops holding that pass for that client.
   */
  pendingCheckIn?: {
    nonce: number;
    clientId: string;
    itemType: "Product" | "Service" | "Package";
    itemId: string | number;
    /** The quiet line, built by page.tsx from the row it captured. */
    note: string;
  } | null;
  /** T88: how the check-in after the sale went, as page.tsx worded it;
   *  shown on the done screen beside the sale's own outcome. */
  pendingCheckInResult?: { ok: boolean; text: string } | null;
  /** T88: the pending check-in cannot happen any more, and why. */
  onPendingCheckInDrop?: (reason: "cart" | "client") => void;
}) {
  /** T313: whether approvals ask for a PIN at all. */
  const withPin = usePinsRequired();
  const {
    open,
    onClose,
    mode,
    onModeChange,
    onNavState,
    config,
    client,
    cardVersion,
    onRequestAttach,
    onRequestNewClient,
    clientNote,
    onClientNoteRead,
    onDetachClient,
    onRequestRecipient,
    recipientPick,
    modalAbove,
    onContractPurchased,
    onSaleCompleted,
    onStaffSessionEnded,
    onSold,
    pendingCheckIn,
    pendingCheckInResult,
    onPendingCheckInDrop,
  } = props;

  const [catalog, setCatalog] = useState<CatalogState | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  /** The active top-level cell: Favorites, or a section name (T76:
   *  Passes, Retail, Rentals). Defaults once the catalog lands:
   *  Favorites when it has anything to show, else the first section
   *  with a shelf (see the effect below). */
  const [activeCat, setActiveCat] = useState<string | null>(null);
  /** T255: the item search. Empty is the rail's shelf, as always; a
   *  query of two letters or more replaces the grid with what matches,
   *  and any tap on the rail clears it. */
  const [shelfQuery, setShelfQuery] = useState("");
  /** T76: the chosen child of the active section (a pass group label,
   *  Packages, Memberships, or a retail category label); null shows the
   *  whole section under kickers. */
  const [activeChild, setActiveChild] = useState<string | null>(null);
  /** T76: the open section. An accordion: opening one closes the other,
   *  and a section stays open while Favorites or Rentals is shown, so a
   *  teacher coming back finds it as they left it. */
  const [expanded, setExpanded] = useState<RailSection | null>(null);
  /** T76: the retail child's General | Teacher sub-tab. Resets with the
   *  rail selection, so every child starts on General. */
  const [retailTab, setRetailTab] = useState<"general" | "teacher">("general");
  useEffect(() => {
    setRetailTab("general");
  }, [activeCat, activeChild]);

  /** A top-level tap: select it and, for a section, open it (closing
   *  the other) with no child chosen, which is the section's All view.
   *
   *  Tapping the section a SECOND time folds it away (Pete, 2026-09-17:
   *  "when a category in the store is expanded and subcategories are
   *  visible, clicking on the category name again should collapse it").
   *  Second means the section is already open AND is the shelf being
   *  shown: tapping an open section from somewhere else (Passes left
   *  open while Favorites is on screen) still goes to it, rather than
   *  folding a list the teacher was reaching for. The shelf keeps
   *  showing that section's All view while folded, so one tap changes
   *  the rail and not the goods. */
  const tapTop = useCallback(
    (label: string) => {
      const isSection = label === PASSES_SECTION || label === RETAIL_SECTION;
      if (isSection && expanded === label && activeCat === label) {
        setExpanded(null);
        setActiveChild(null);
        return;
      }
      setActiveCat(label);
      setActiveChild(null);
      setShelfQuery("");
      if (isSection) setExpanded(label);
    },
    [activeCat, expanded],
  );

  const tapChild = useCallback((section: RailSection, label: string) => {
    setActiveCat(section);
    setActiveChild(label);
    setShelfQuery("");
    if (section === PASSES_SECTION || section === RETAIL_SECTION) {
      setExpanded(section);
    }
  }, []);

  /**
   * The stars. Since T76 the source of truth is the SHARED list in the
   * database, served on the catalog payload (`favorites`); a star on
   * one iPad shows on the next load of every other. With nothing stored
   * (no database, no row yet) the per-device localStorage list applies,
   * exactly as before T76, and the first star tap on that device
   * uploads it (the one-time migration). Held as the stored pairs so
   * re-saving never mangles an id's string/number type; the Set of keys
   * is derived. Storage failing (private mode, an iPad with site data
   * blocked) degrades to an empty, non-persisting shelf, the same
   * try/catch posture as settings.ts.
   */
  const [favorites, setFavorites] = useState<FavPair[]>([]);
  const favKey = config ? favoritesKey(config.target) : null;
  /** Where the current list came from: the device until the catalog
   *  serves a stored list or a PUT reports it stored. A ref, so the
   *  localStorage load below can never overwrite a served list. */
  const favSource = useRef<"local" | "db">("local");
  /** The list as the screen shows it, mirrored in a ref so a PUT sends
   *  the latest taps and not the list of the closure it was queued
   *  from; the last list the server confirmed (or served), which is
   *  what a failed PUT reverts to; and the single flight: a star while
   *  a PUT is out marks the list dirty, and the flight sends the whole
   *  list once more when it lands, so two PUTs never race each other
   *  and a later star is never lost to an earlier answer. */
  const favLatest = useRef<FavPair[]>([]);
  const favConfirmed = useRef<FavPair[]>([]);
  const favFlying = useRef(false);
  const favDirty = useRef(false);
  const showFavorites = useCallback((list: FavPair[]) => {
    favLatest.current = list;
    setFavorites(list);
  }, []);
  /** T76: the quiet line under a star that could not be saved (the PUT
   *  failed and the tap was undone). Cleared by the next tap or by a
   *  rail change. */
  const [favNotice, setFavNotice] = useState<string | null>(null);
  useEffect(() => {
    setFavNotice(null);
  }, [activeCat, activeChild]);

  useEffect(() => {
    if (favKey === null || favSource.current === "db") return;
    let list: FavPair[] = [];
    try {
      const raw = window.localStorage.getItem(favKey);
      list = readFavPairs(raw ? JSON.parse(raw) : []);
    } catch {
      list = [];
    }
    favConfirmed.current = list;
    showFavorites(list);
  }, [favKey, showFavorites]);

  /** The catalog landing (the first load, a recheck, Refresh) sets the
   *  shelf AND, when the payload carries a stored list, the favorites,
   *  in ONE batch: the default-cell effect then sees Favorites with its
   *  content on the same render, instead of choosing Passes a tick
   *  before the shared stars arrive (which a trailing effect did, seen
   *  on a fresh device in the T76 harness). A served list wins over the
   *  device's own: it is what every other iPad sees. Not while a PUT is
   *  in flight, though: the list on its way out is newer than the one
   *  the catalog read a moment ago. */
  const landCatalog = useCallback(
    (fresh: CatalogState) => {
      if (fresh.favorites) {
        favSource.current = "db";
        if (!favFlying.current) {
          favConfirmed.current = fresh.favorites;
          showFavorites(fresh.favorites);
        }
      }
      setCatalog(fresh);
    },
    [showFavorites],
  );

  const favSet = useMemo(
    () => new Set(favorites.map((f) => itemKey(f.type, f.id))),
    [favorites],
  );

  const persistFavorites = useCallback(
    (list: FavPair[]) => {
      if (favKey === null) return;
      try {
        window.localStorage.setItem(favKey, JSON.stringify(list));
      } catch {
        /* Not persistable here; the star still works for this visit. */
      }
    },
    [favKey],
  );

  /** The whole list to the shared one, one PUT at a time. A migration
   *  is the first PUT from a device whose list came from localStorage
   *  while the table had none. A failure undoes every tap since the
   *  last confirmed list, quietly: the shared list is the truth, and a
   *  star that only this iPad can see would mislead the next one. */
  const pushFavorites = useCallback(async () => {
    if (favFlying.current) {
      favDirty.current = true;
      return;
    }
    favFlying.current = true;
    try {
      do {
        favDirty.current = false;
        const sent = favLatest.current;
        const migrating =
          favSource.current === "local" && favConfirmed.current.length > 0;
        try {
          const r = await fetch("/api/favorites", {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              favorites: sent.map((f) => ({ type: f.type, id: String(f.id) })),
            }),
          });
          const body = await r.json().catch(() => null);
          if (!r.ok || body?.ok !== true) {
            throw new Error(body?.error ?? `HTTP ${r.status}`);
          }
          favConfirmed.current = sent;
          if (body.stored === true) {
            favSource.current = "db";
            if (body.migrated === true || migrating) {
              console.info(
                `[favorites] this device's list of ${sent.length} is now the shared favorites`,
              );
            }
          }
        } catch (err) {
          const back = favConfirmed.current;
          favDirty.current = false;
          showFavorites(back);
          persistFavorites(back);
          setFavNotice(
            `The star was not saved to the shared favorites and was undone (${
              err instanceof Error ? err.message : String(err)
            }).`,
          );
        }
      } while (favDirty.current);
    } finally {
      favFlying.current = false;
    }
  }, [persistFavorites, showFavorites]);

  const toggleFavorite = useCallback(
    (item: ShelfItem) => {
      const key = itemKey(item.type, item.id);
      const prev = favLatest.current;
      const next = prev.some((f) => itemKey(f.type, f.id) === key)
        ? prev.filter((f) => itemKey(f.type, f.id) !== key)
        : [...prev, { type: item.type, id: item.id }];
      /* Optimistic on screen and in the device's own store (the
       * no-database path is exactly the pre-T76 behaviour), then the
       * whole list to the shared one. */
      setFavNotice(null);
      showFavorites(next);
      persistFavorites(next);
      void pushFavorites();
    },
    [persistFavorites, pushFavorites, showFavorites],
  );

  /** Every sellable thing the catalog loaded, for star lookup and bundle
   *  resolution. Products first, passes after, which is also the order
   *  starred items render in. */
  const allItems = useMemo<ShelfItem[]>(
    () =>
      catalog
        ? [...catalog.products, ...catalog.passes, ...catalog.packages]
        : [],
    [catalog],
  );

  /** A starred pair whose item is missing from today's catalog simply
   *  does not render; the star stays stored for when the item returns. */
  const starredItems = useMemo(
    () => allItems.filter((i) => favSet.has(itemKey(i.type, i.id))),
    [allItems, favSet],
  );

  /** One console.warn per unresolvable bundle per catalog load. The dev
   *  drawer is server-side and bundles never touch the server, so the
   *  console line is the honest cheap signal. */
  const warnedBundles = useRef(new Set<string>());
  useEffect(() => {
    warnedBundles.current = new Set();
  }, [catalog]);

  /** Bundles resolved against the loaded catalog. Any line that fails to
   *  resolve (a per-site id from the other site, a retired item, or a
   *  quantity outside the server's 1..MAX_LINE_QUANTITY integers, which
   *  would put a line in the cart that /api/price-cart refuses on every
   *  call) drops the WHOLE bundle: half a bundle rung up silently would
   *  be worse than none, and bad config should fail at render, not at
   *  ring-up. Ids compare as strings, since config may write a numeric
   *  id where the catalog carries a string barcode or vice versa. */
  const resolvedBundles = useMemo<ResolvedBundle[]>(() => {
    if (!catalog) return [];
    const out: ResolvedBundle[] = [];
    for (const bundle of catalog.bundles) {
      const items: ResolvedBundle["items"] = [];
      let bad: string | null = null;
      for (const line of bundle.lines) {
        const item = allItems.find(
          (i) => i.type === line.type && String(i.id) === String(line.id),
        );
        if (!item) {
          bad = `${line.type} ${line.id} is not in the loaded catalog`;
          break;
        }
        if (
          !Number.isInteger(line.quantity) ||
          line.quantity < 1 ||
          line.quantity > MAX_LINE_QUANTITY
        ) {
          bad =
            `${line.type} ${line.id} has quantity ${line.quantity} ` +
            `(needs a whole 1 to ${MAX_LINE_QUANTITY})`;
          break;
        }
        items.push({ item, quantity: line.quantity });
      }
      if (bad === null && items.length > 0) {
        out.push({
          name: bundle.name,
          total: items.reduce((n, l) => n + l.item.price * l.quantity, 0),
          items,
        });
      } else if (bad !== null && !warnedBundles.current.has(bundle.name)) {
        warnedBundles.current.add(bundle.name);
        console.warn(
          `[favorites] bundle "${bundle.name}" not rendered: ${bad} ` +
            `(bundle ids are per site; see src/lib/bundles.ts)`,
        );
      }
    }
    return out;
  }, [catalog, allItems]);

  const favoritesHasContent =
    starredItems.length > 0 || resolvedBundles.length > 0;

  /** T41 (Pete: "when a category has no items it should not even display
   *  in the UI as a button at all"), kept through T76: only a cell with
   *  something to sell reaches the rail. The Passes shelf is every
   *  unrouted pricing option; its children are the pass groups with an
   *  item there plus Packages and Memberships; Retail's children are the
   *  retail categories with a shelf, in config order; Rentals is its
   *  category when it has anything. Empty while the catalog loads, and
   *  the rail does not render then either. */
  const passesCategory = useMemo(
    () => catalog?.categories.find((c) => sectionOf(c) === PASSES_SECTION) ?? null,
    [catalog],
  );
  /**
   * T95: the gift cards the site sells, read separately from the catalog
   * (see /api/gift-cards for why a failed read must not take the shelf
   * with it). An empty list means no Gift card cell at all, which is the
   * honest state for a site with none configured.
   */
  const [giftProducts, setGiftProducts] = useState<GiftCardProduct[]>([]);
  const loadGiftCards = useCallback(() => {
    fetch("/api/gift-cards")
      .then((r) => r.json())
      .then((body) => {
        const list = Array.isArray(body?.products) ? body.products : [];
        setGiftProducts(
          list.filter(
            (p: GiftCardProduct) =>
              typeof p?.id === "number" &&
              typeof p?.cardValue === "number" &&
              typeof p?.salePrice === "number" &&
              typeof p?.editable === "boolean",
          ),
        );
      })
      .catch(() => {
        /* No cell, and the reason is in the call log. A gift card the
         * teacher cannot sell is better than a shelf that will not
         * load. */
        setGiftProducts([]);
      });
  }, []);

  const passesShelf = useMemo(
    () => (catalog && passesCategory ? categoryShelf(catalog, passesCategory) : []),
    [catalog, passesCategory],
  );
  const passKids = useMemo(
    () => (catalog ? passChildren(catalog, passesShelf) : []),
    [catalog, passesShelf],
  );
  const retailCategories = useMemo(() => {
    if (!catalog) return [];
    const real = catalog.categories.filter(
      (c) =>
        sectionOf(c) === RETAIL_SECTION && categoryShelf(catalog, c).length > 0,
    );
    /* T95: a Retail child of its own rather than a cell inside Other. A
     * gift card is not a Mindbody category and has no items to filter by
     * one, and the cell it holds opens a box rather than ringing
     * something up; a child keeps both facts in one place. It renders
     * only when the site offers gift cards at all. */
    /* T256: and Account credit, which is not a Mindbody category either:
     * its shelf is the one Add credit cell. Always drawn, greyed with the
     * reason when there is nobody to credit. */
    const credit = {
      label: ACCOUNT_CREDIT_LABEL,
      categoryIds: [] as number[],
      section: RETAIL_SECTION,
    };
    return giftProducts.length > 0
      ? [
          ...real,
          {
            label: GIFT_CARDS_LABEL,
            categoryIds: [],
            section: RETAIL_SECTION,
          },
          credit,
        ]
      : [...real, credit];
  }, [catalog, giftProducts]);
  /** The Rentals cell renders whenever the catalog names the category,
   *  empty or not (Pete: "Rentals was supposed to be a main category as
   *  well"): a main category that hides itself when nothing routes to
   *  it looked like a missing one. Empty, its shelf says so. */
  const rentalsCategory = useMemo(
    () =>
      catalog
        ? (catalog.categories.find((c) => sectionOf(c) === RENTALS_SECTION) ??
          null)
        : null,
    [catalog],
  );
  /** The top-level cells with something to show, in rail order after
   *  Favorites (which has its own rule: always rendered). */
  const railSections = useMemo<RailSection[]>(() => {
    const out: RailSection[] = [];
    if (passKids.length > 0) out.push(PASSES_SECTION);
    if (retailCategories.length > 0) out.push(RETAIL_SECTION);
    if (rentalsCategory) out.push(RENTALS_SECTION);
    return out;
  }, [passKids, retailCategories, rentalsCategory]);

  /** The default cell, decided when the catalog lands: Favorites when it
   *  has anything to show, else the first section with a shelf, opened.
   *  Later star changes never yank the selection around (the early
   *  return). T41: a cell that lost its last item on a recheck falls
   *  back the same way rather than leaving an active button the rail
   *  no longer shows. */
  useEffect(() => {
    if (!catalog) return;
    const stillShown =
      activeCat === FAVORITES_LABEL ||
      railSections.some((section) => section === activeCat);
    if (activeCat !== null && stillShown) return;
    const fallback = favoritesHasContent
      ? FAVORITES_LABEL
      : (railSections[0] ?? null);
    setActiveCat(fallback);
    setActiveChild(null);
    if (fallback === PASSES_SECTION || fallback === RETAIL_SECTION) {
      setExpanded(fallback);
    }
  }, [catalog, favoritesHasContent, railSections, activeCat]);

  /** A chosen child the reloaded catalog no longer offers (a recheck
   *  emptied the group, a category lost its last item) drops to its
   *  section's All view rather than an empty shelf. */
  useEffect(() => {
    if (activeChild === null) return;
    const kids =
      activeCat === PASSES_SECTION
        ? passKids
        : activeCat === RETAIL_SECTION
          ? retailCategories.map((c) => c.label)
          : [];
    if (!kids.includes(activeChild)) setActiveChild(null);
  }, [activeCat, activeChild, passKids, retailCategories]);

  const [cart, setCart] = useState<CartEntry[]>([]);
  /** T79: the armed discount, cart state: the pricing loop below sends
   *  it with the lines, and the panel arms and clears it through props.
   *  Cleared with an emptied cart (the loop) and a completed sale (the
   *  panel's reset). */
  const [armedDiscount, setArmedDiscount] = useState<ArmedDiscount | null>(
    null,
  );
  /**
   * T220: the Mindbody promotion code on this ticket, as typed (trimmed),
   * or null. It is cart state like the discount: the pricing loop sends
   * it, Mindbody decides what it is worth, and only a code the newest
   * pricing APPLIED reaches the charge (`appliedPromo` below). A code
   * Mindbody refuses leaves here with its sentence in `promoNote`, and
   * the ticket reprices without it.
   */
  const [promoCode, setPromoCode] = useState<string | null>(null);
  /** The field's text before Apply. A CODE, not an amount: T35's
   *  recorded exception, beside the gift card barcode. */
  const [promoDraft, setPromoDraft] = useState("");
  /** Mindbody's sentence for the last refused code, or ours for one it
   *  took nothing off for. Cleared by the next Apply. */
  const [promoNote, setPromoNote] = useState<string | null>(null);
  /** T298: the code on the ticket was put there automatically (today's
   *  code, /api/config `autoPromoCode`); the teacher took it off, so it
   *  stays off until the ticket is emptied; or Mindbody did not apply it
   *  to the ticket as it was (its contents key), so it is not tried
   *  again until the ticket changes. */
  const [promoAuto, setPromoAuto] = useState(false);
  const promoAutoRef = useRef(false);
  promoAutoRef.current = promoAuto;
  const [autoDismissed, setAutoDismissed] = useState(false);
  const [autoSkipKey, setAutoSkipKey] = useState<string | null>(null);
  const [priced, setPriced] = useState<PricedResult | null>(null);
  /** True from the moment the cart changes until Mindbody's answer for
   *  THAT cart lands: the debounce window counts, because the total on
   *  screen is stale for all of it. */
  const [pricing, setPricing] = useState(false);
  const [priceError, setPriceError] = useState<string | null>(null);
  /** Lines Mindbody refused and the screen removed, in words (Pete,
   *  2026-09-14: "the item should be removed from the cart and a clean
   *  message should explain why"). Shown in the totals area in the warn
   *  tokens, not the stop red: nothing is broken, one item cannot be
   *  sold to this client. Cleared by the next add and by Empty cart.
   *
   *  T100: `offers` are the refused PASSES, the way forward under the
   *  reason (Pete, 2026-09-16: "since this CAN be purchased as a gift
   *  card, we should swallow the error and pop up an option to add it as
   *  a gift card for someone else"). Recorded whatever the site sells:
   *  whether a control is drawn is decided at render, against the live
   *  gift card list, so this state can never promise a box the site has
   *  nothing to fill. */
  const [cartNotice, setCartNotice] = useState<{
    text: string;
    offers: RefusedGiftOffer[];
  } | null>(null);
  /** T112: read inside the pricing effect without making the effect
   *  depend on the object; `overrideKey` below is what reprices. */
  /** T112: the refused pass the Override dialog is open for, or null. */
  const [overrideAsk, setOverrideAsk] = useState<OverrideTarget | null>(null);
  /** T112: the armed override, which the pricing loop and the charge both
   *  carry. Cleared by anything that makes it untrue: the line leaving
   *  the ticket, the client changing, the sale completing, Empty cart. */
  const [override, setOverride] = useState<ArmedOverride | null>(null);
  /**
   * T221: the passes the attached client cannot buy, with Mindbody's own
   * sentence for each (GET /api/pass-availability, which Test-prices the
   * intro offers and member-only passes for this client). Keyed by the
   * client it was asked for, so an answer that lands after the teacher
   * switched clients greys nothing. Null until it answers, and a check
   * that could not answer leaves every pass open: the cart's own pricing
   * (T100's refused line) is still the backstop.
   */
  const [availability, setAvailability] = useState<{
    clientId: string;
    unavailable: Map<string, string>;
  } | null>(null);
  /** T221: bumped after a sale, which is what changes the answer, so the
   *  next check skips the server's two-minute cache. */
  const [availabilityNonce, setAvailabilityNonce] = useState(0);
  const overrideRef = useRef<ArmedOverride | null>(null);
  overrideRef.current = override;
  /** Stale-response guard, the codebase's activeIdRef pattern: only the
   *  newest generation's answer may write state. */
  const priceGen = useRef(0);

  /** True while /api/checkout is in flight: money is moving, so ambient
   *  Escape must not close the overlay out from under the outcome. */
  const [charging, setCharging] = useState(false);

  /** True while the payment panel's amount modal is up: the Escape that
   *  closes it must not also close the overlay. */
  const [payModalOpen, setPayModalOpen] = useState(false);

  /**
   * T39.6: the two modes (layout plan 2.5). Shelf is rail, grid, cart;
   * pay is the payment surface across the rail and grid's width with the
   * cart column unmoved. One screen, no route, nothing unmounted: the
   * PaymentPanel is hidden rather than removed in shelf mode, so a split
   * entered in pay mode survives leaving it. Reset to shelf on every open
   * and on every close (Done included), so Buy never opens on the
   * previous sale's tender.
   *
   * T85: the mode is page.tsx's state, because the nav bar renders there
   * and Buy and Pay are two of its items; these two names are the whole
   * of what that changes inside this component.
   */
  const saleMode = mode;
  const setSaleMode = onModeChange;
  /** T70: the ticket's tender slot, handed to PaymentPanel (see the
   *  panel's `ticketSlot`). A callback
   *  ref into state, since the element exists only after the first
   *  commit. */
  const [ticketSlot, setTicketSlot] = useState<HTMLElement | null>(null);
  /** T101: PaymentPanel's word on whether this ticket may still be
   *  edited (a part-sold ticket, a settled sale), and why. */
  const [ticketLock, setTicketLock] = useState<string | null>(null);
  const inPay = saleMode === "pay";
  /**
   * T101, Pete: "The pay screen should still have the option to change
   * quantities on the ticket rows like the buy screen."
   *
   * T39.6 made a ticket row read-only in pay mode, because a quantity
   * change moves the total the tender was arranged against. That is
   * still true, and it is now handled rather than forbidden: every cart
   * edit already clears the tender lines, re-spreads an armed discount
   * (or drops it when the smaller subtotal cannot carry it) and drops a
   * held card or gift card number with its line, and the pricing loop
   * reprices from Mindbody before anything can be finalised. So the
   * rule it relaxes is the MODE, not the safety: what locks a row now is
   * a charge in flight or a ticket this panel says is finished or part
   * sold.
   *
   * T101 review: it is read up HERE, above the hooks that depend on it
   * (the quantity pad's own, the swipe's), because `if (!open) return
   * null` below is an early return and no hook may sit after it.
   */
  const rowsEditable = !charging && ticketLock === null;
  /** The same two facts, readable from a handler that is not re-created
   *  per render: the window-level end of a swipe reads them at RELEASE,
   *  which is the moment that matters. */
  const rowsEditableRef = useRef(rowsEditable);
  const inPayRef = useRef(inPay);
  useEffect(() => {
    rowsEditableRef.current = rowsEditable;
    inPayRef.current = inPay;
  }, [rowsEditable, inPay]);
  /** T102: the payment panel is holding the teacher on the done screen
   *  (an unwritten gift card id). Every way out of the overlay reads it:
   *  this component's close, its Escape, and the nav bar through
   *  onNavState. */
  const [payHeld, setPayHeld] = useState(false);
  /** T249: the payment panel's word on whether the Cart screen may be
   *  closed (PaymentPanel `leaveHold`). */
  const [leaveHold, setLeaveHold] = useState<{
    why: string;
    result: boolean;
  } | null>(null);
  /** Every close goes through here so the mode resets with it. */
  const close = useCallback(() => {
    if (payHeld || leaveHold !== null) return;
    setSaleMode("shelf");
    onClose();
  }, [onClose, setSaleMode, payHeld, leaveHold]);
  const leavePay = useCallback(() => setSaleMode("shelf"), [setSaleMode]);
  /**
   * T249: the shelf's "Show the last charge" opens the payment surface
   * only to show an outcome, without Pay's gates (T51's walk-in, T53's
   * opt-in), because after a reload there is often nothing to pay and
   * Pay is off. So once that outcome is acknowledged the screen goes
   * back to the shelf by itself, and any charge after it starts from
   * Pay, gates and all.
   */
  const payViaHold = useRef(false);
  const showHeldOutcome = useCallback(() => {
    payViaHold.current = true;
    setSaleMode("pay");
  }, [setSaleMode]);
  useEffect(() => {
    if (!payViaHold.current) return;
    if (saleMode !== "pay") {
      payViaHold.current = false;
      return;
    }
    if (leaveHold === null || !leaveHold.result) {
      payViaHold.current = false;
      setSaleMode("shelf");
    }
  }, [leaveHold, saleMode, setSaleMode]);

  /**
   * T51: an anonymous sale is a CHOICE, not the absence of one. Pete,
   * from the first live sales: "there should be some friction when
   * making a walkin sale. if there is no client attached and the user
   * clicks pay, a popup should appear warning them there is no user and
   * asking them to confirm this is a walkin sale." So the sale carries an
   * explicit walk-in flag: set by the header's Walk-in button or by the
   * dialog's "Continue as walk-in", cleared when a client is attached
   * (the effect below), when the cart is emptied and when a sale
   * completes. Nothing on the server reads it: an anonymous cart still
   * rides POS_HOUSE_CLIENT_ID exactly as T41 left it, and the flag only
   * decides whether Pay asks first.
   */
  const [walkIn, setWalkIn] = useState(false);
  /** T51: the friction dialog, up when Pay was tapped with nobody
   *  attached and no walk-in declared. Scrim, X and Escape stay in shelf
   *  mode with nothing changed. */
  const [walkInPrompt, setWalkInPrompt] = useState(false);
  useEffect(() => {
    if (client !== null) setWalkIn(false);
  }, [client]);
  /** T91: the New client note is read and gone, 20 seconds, the same life
   *  the roster's actor banner gives the identical line. */
  useEffect(() => {
    if (clientNote === null) return;
    const t = setTimeout(onClientNoteRead, 20_000);
    return () => clearTimeout(t);
  }, [clientNote, onClientNoteRead]);
  const cancelWalkInPrompt = useCallback(() => setWalkInPrompt(false), []);

  /**
   * T53: the opt-in gate (Pete: "popup should gate the sale so the
   * teacher sees it and adds their opt in or moves on. if the client is
   * already opted in this whole popup should skip"). `consentPrompt` is
   * the dialog; `consentAskedFor` is the client it has been answered
   * for, so it shows at most once per sale per client: a Not now or a
   * save keeps it quiet until a different client is attached or the
   * sale ends. Scrim, X and Escape are a dismissal, not an answer: the
   * sale stays in shelf mode and Pay asks again.
   */
  const [consentPrompt, setConsentPrompt] = useState(false);
  const [consentAskedFor, setConsentAskedFor] = useState<string | null>(null);
  const [consentAccount, setConsentAccount] = useState(true);
  const [consentPromo, setConsentPromo] = useState(false);
  const [consentBusy, setConsentBusy] = useState(false);
  const [consentError, setConsentError] = useState<string | null>(null);
  /** The opt-in write went out suppressed (dry run or the write guard):
   *  the flag is NOT set in Mindbody, and the receipt toggle says why. */
  const [consentSuppressed, setConsentSuppressed] = useState<{
    clientId: string;
    mode: string;
  } | null>(null);
  const cancelConsentPrompt = useCallback(() => {
    setConsentPrompt(false);
    setConsentError(null);
  }, []);


  /** T30: the contract whose purchase dialog is open, or null. The
   *  dialog is its own modal layer; its Escape/scrim handling lives in
   *  ContractDialog, and the overlay's Escape below skips while it is
   *  up. */
  const [contractDialog, setContractDialog] = useState<ContractInfo | null>(
    null,
  );

  /** The attached client's card on file and account credit, fetched on
   *  attach via the guarded /api/stored-card route. Null when nobody is
   *  attached. */
  const [cardLookup, setCardLookup] = useState<CardLookup | null>(null);
  /** Bumped whenever a charge may have changed what Mindbody holds for
   *  this client (their credit above all): the lookup refetches, so the
   *  balance beside their name is the one AFTER the sale. Pete's fourth
   *  live test: a $5 credit spend left $40 on screen until the class was
   *  switched and switched back. */
  const [profileNonce, setProfileNonce] = useState(0);

  /** A charge finished in a state that may have moved money: refetch this
   *  client's profile (the balance chip and the method gates) and tell
   *  page.tsx to refresh the roster row underneath. Both are reads, so
   *  this is safe to fire on an ambiguous outcome too -- and that is
   *  exactly when the truth matters most. */
  const clientIdForStale = client?.id ?? null;
  const onClientDataStale = useCallback(() => {
    setProfileNonce((n) => n + 1);
    if (clientIdForStale !== null) onSaleCompleted?.(clientIdForStale);
  }, [clientIdForStale, onSaleCompleted]);

  /**
   * The keep-or-empty dialog over a client CHANGE with a held cart
   * (Pete's third live test: the cart silently surviving a switch was
   * wrong). Non-null renders it; the switch itself has ALREADY happened
   * by the time it opens -- the dialog only decides the cart's fate, so
   * neither button can lose the new client. `toName` is who is now
   * attached, or null for a detach.
   */
  const [cartPrompt, setCartPrompt] = useState<{
    count: number;
    toName: string | null;
  } | null>(null);
  /** Bumped when "Empty cart" is confirmed; PaymentPanel disarms any
   *  armed method on it (see its cartResetNonce effect). */
  const [cartResetNonce, setCartResetNonce] = useState(0);
  /** The cart as of the latest render, readable inside the client-change
   *  effect without making the cart a dependency (an edit must not
   *  re-open the dialog). */
  const cartRef = useRef<CartEntry[]>([]);
  cartRef.current = cart;
  /** Who was attached before the current render's client, for telling a
   *  from-nobody attach apart from a real switch. */
  const prevClientRef = useRef<SaleClient | null>(null);

  /*
   * Watch the attached client. THE RULE (Pete, third live test): any
   * client CHANGE with a non-empty cart asks before the cart survives --
   * EXCEPT attaching when nobody was attached, which keeps the cart
   * silently: a cart built while anonymous was built for the person now
   * being attached, and Pete's words were "when i change clients", which
   * a first attach is not. Switching A to B, or detaching, opens the
   * dialog; an empty cart never interrupts anything.
   */
  useEffect(() => {
    const prev = prevClientRef.current;
    prevClientRef.current = client;
    if ((prev?.id ?? null) === (client?.id ?? null)) return;
    /* T100 review: whoever the sale is for now, a note that says what
       Mindbody refused the LAST client is not about this sale, and since
       T100 it carries a control. Cleared on every change of client, the
       first attach included: the pricing loop reruns on the new client
       and says so again if the refusal still stands. */
    setCartNotice(null);
    /* T112: and the override goes with it. It was authorized for ONE
       client's refusal; the next client's eligibility is a different
       question, and an authorization that outlived the person it was
       about would sell a pass to somebody nobody typed a PIN for. */
    setOverride(null);
    setOverrideAsk(null);
    /* From nobody: keep silently, per the rule above. */
    if (prev === null) return;
    const count = itemCountOf(cartRef.current);
    if (count === 0) return;
    setCartPrompt({ count, toName: client?.name ?? null });
  }, [client]);

  /** Keep the items: the cart stands and reprices for the new client
   *  through the ordinary pricing loop. Also the scrim/Escape outcome:
   *  dismissal must not destroy anything. */
  const keepCart = useCallback(() => setCartPrompt(null), []);

  /** Start fresh: cart, tender and method all go (the primary action --
   *  Pete asked for a new cart per client as the default). The client
   *  switch already stands either way. */
  const emptyCart = useCallback(() => {
    setCart([]);
    setPriced(null);
    setPriceError(null);
    setCartNotice(null);
    /* T112: an emptied ticket holds no overridden pass. */
    setOverride(null);
    setCartResetNonce((n) => n + 1);
    setCartPrompt(null);
    /* T51: a walk-in was declared for THIS cart; the next one asks again. */
    setWalkIn(false);
    /* T53: and so was the opt-in question. */
    setConsentAskedFor(null);
  }, []);

  /** Escape peels the cart dialog first (keeping the items: Escape is a
   *  dismissal, and a dismissal must not empty a cart), before the
   *  overlay's own Escape handling below. */
  useEffect(() => {
    if (!cartPrompt) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") keepCart();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [cartPrompt, keepCart]);

  /**
   * T38: the always-available way out. Pete, after the $130.20 / $258.85
   * stop: "there needs to be a way out for the teacher if this ever
   * happened ... either way we need a clear button for the cart". The
   * button sits on the receipt whenever it holds anything, not only
   * inside the disagree block, and it CONFIRMS first: it destroys the
   * cart, so a stray tap in a queue must not. Non-null holds the item
   * count for the dialog's wording. Scrim and Escape cancel; only the
   * confirm button empties, and it does exactly what emptyCart does.
   */
  const [clearPrompt, setClearPrompt] = useState<number | null>(null);
  const cancelClear = useCallback(() => setClearPrompt(null), []);

  /**
   * T95: the amount box behind the Gift card cell. Pete: "when it's
   * clicked a box pops up where the teacher must enter the amount (there
   * should be preset buttons as well as a number pad)."
   *
   * `entry` is what the pad has typed, in CENTS as a digit string, the
   * T82 idiom. A preset chip adds its line at once and closes; the pad's
   * Done resolves to a product of exactly that value, and there is no
   * other way it can resolve: `purchasegiftcard` has no amount field, so
   * an amount the studio has not configured is not a card Mindbody can
   * sell. The box says so rather than pretending.
   */
  const [giftSell, setGiftSell] = useState<{
    entry: string;
    /**
     * T100 review: the refusal's own sentence, when the box was opened
     * from the note's offer. Adding to the ticket clears the note, and
     * that took Mindbody's reason off the screen at the moment the
     * teacher acted on it: the person at the counter is still asking why
     * they cannot buy the pass, and the answer had gone. So a card added
     * from the offer puts the sentence back, without its control (the
     * way forward has been taken; the Gift card cell sells another). Any
     * other add clears the note as it always did.
     */
    keepNote?: string;
  } | null>(null);
  /** The box's state, readable inside addGiftCard without making it a
   *  dependency of a callback the whole ticket hangs off. */
  const giftSellRef = useRef<{ entry: string; keepNote?: string } | null>(null);
  giftSellRef.current = giftSell;
  const closeGiftSell = useCallback(() => setGiftSell(null), []);
  /**
   * T256: the Add credit keypad. `entry` is digits in CENTS (the T82
   * idiom), as the gift card pad's is: an amount is never typed into a
   * text field in this app (T35).
   */
  const [creditSell, setCreditSell] = useState<{ entry: string } | null>(
    null,
  );
  const closeCreditSell = useCallback(() => setCreditSell(null), []);
  /** T259: the PIN-and-reason pad for a credit given at no charge, open
   *  for this many cents, or null. */
  const [freeAsk, setFreeAsk] = useState<number | null>(null);
  useEffect(() => {
    if (creditSell === null) return;
    const onKey = (e: KeyboardEvent) => {
      /* The no-charge pad over the keypad has its own Escape. */
      if (e.key === "Escape" && freeAsk === null) closeCreditSell();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [creditSell, closeCreditSell, freeAsk]);
  /**
   * T259: a no-charge credit is armed for ONE amount, ONE client and a
   * ticket holding nothing else. A client change or another line joining
   * takes the line off (never turns it into credit to be paid for, which
   * nobody asked for), with the reason; a new amount on the keypad's Done
   * builds an ordinary credit line, so it never carries the arming.
   */
  useEffect(() => {
    const line = cart.find(
      (l) => isCreditLine(l) && (l.item as CreditItem).noCharge !== undefined,
    );
    if (line === undefined) return;
    const nc = (line.item as CreditItem).noCharge as NoChargeArm;
    const why =
      cart.length !== 1
        ? "The no-charge credit came off the ticket: it stands alone, and another line joined it. Nothing was given. Give it again on a ticket of its own."
        : (client?.id ?? null) !== nc.clientId
          ? "The no-charge credit came off the ticket: it was for another client. Nothing was given."
          : Math.round(line.item.price * 100) !== nc.cents || line.quantity !== 1
            ? "The no-charge credit came off the ticket: its amount changed. Nothing was given."
            : null;
    if (why === null) return;
    setCart((lines) => lines.filter((l) => l.key !== line.key));
    setCartNotice({ text: why, offers: [] });
  }, [cart, client]);
  /** T259: the panel's word that the arming's PIN token is dead. */
  const dropNoCharge = useCallback((sentence: string) => {
    setCart((lines) =>
      lines.filter(
        (l) => !(isCreditLine(l) && (l.item as CreditItem).noCharge !== undefined),
      ),
    );
    setCartNotice({ text: sentence, offers: [] });
  }, []);
  useEffect(() => {
    if (giftSell === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeGiftSell();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [giftSell, closeGiftSell]);

  /**
   * T101, Pete: "And both sections should make the qty clickable and use
   * a number keypad to enter an amt. it should be obvious that the amt is
   * clickable."
   *
   * One pad, opened from the ticket row's quantity and from the shelf
   * card's, both of which are now controls rather than bare text. It is a
   * QUANTITY, not money: the pad has digits and a backspace and nothing
   * else, so a fraction, a sign and a letter cannot be typed at all, and
   * the two bounds are refused in words. The server refuses the same
   * range again (src/lib/sale.ts MAX_LINE_QUANTITY), because nothing the
   * browser decides is the last word on a cart line.
   */
  const [qtyPad, setQtyPad] = useState<{
    key: string;
    name: string;
    entry: string;
  } | null>(null);
  const closeQtyPad = useCallback(() => setQtyPad(null), []);
  /* A pad opened on a line the cart no longer holds is a pad about
     nothing (a recheck dropped it, the row was removed on another
     control): Done would have nowhere to land, so it closes itself
     rather than waiting to be cancelled. */
  useEffect(() => {
    if (qtyPad === null) return;
    if (!cart.some((l) => l.key === qtyPad.key)) setQtyPad(null);
  }, [cart, qtyPad]);
  /* T101 review: and a pad open when the TICKET stops being editable goes
     with it. The row's own minus and plus are disabled while a charge is
     in flight, on a part-sold ticket and on a settled sale, but this pad
     is a modal of its own and its Done was not: a pad opened a moment
     before Finalize could still have set a quantity on a ticket being
     charged. The same test closes it and disables its Done. */
  useEffect(() => {
    if (qtyPad !== null && !rowsEditable) setQtyPad(null);
  }, [qtyPad, rowsEditable]);
  useEffect(() => {
    if (qtyPad === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeQtyPad();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [qtyPad, closeQtyPad]);
  const confirmClear = useCallback(() => {
    setClearPrompt(null);
    emptyCart();
  }, [emptyCart]);

  useEffect(() => {
    if (clearPrompt === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") cancelClear();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [clearPrompt, cancelClear]);

  /** T51: Escape peels the walk-in dialog like the other confirms, and
   *  a dismissal declares nothing: the sale stays in shelf mode. */
  useEffect(() => {
    if (!walkInPrompt) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") cancelWalkInPrompt();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [walkInPrompt, cancelWalkInPrompt]);

  /**
   * T38: the second way out, for the disagree stop specifically. The
   * likeliest cause of "our math says X, Mindbody says Y" is a shelf
   * priced from the two-minute catalog cache after the studio changed a
   * price, so Recheck refetches the catalog past that cache
   * (`/api/catalog?refresh=1`), rebuilds every cart line from the fresh
   * item with the same id and quantity, and hands the result to the
   * ORDINARY pricing loop (setCart, the 400ms debounce, the POST): there
   * is no second pricing path, so every rail on the first one still
   * stands. The report says exactly what moved, per line, and names any
   * line whose id the catalog no longer has (dropped: there is nothing
   * to sell it as). It is keyed to the cart array it produced, so any
   * later edit retires it without a clearing call anywhere.
   */
  const [rechecking, setRechecking] = useState(false);
  const [recheckReport, setRecheckReport] = useState<{
    forCart: CartEntry[];
    changes: { name: string; from: number; to: number }[];
    dropped: string[];
    error: string | null;
  } | null>(null);
  const recheckPrices = useCallback(async () => {
    if (rechecking) return;
    setRechecking(true);
    try {
      const r = await fetch("/api/catalog?refresh=1");
      const body = await r.json();
      if (!r.ok) throw new Error(body?.error ?? `HTTP ${r.status}`);
      const fresh = parseCatalog(body);
      /* T95: the gift cards are their own read, so Refresh refetches them
       * too, past their own cache. A failure leaves the list alone rather
       * than emptying a shelf the teacher is standing at. */
      const freshGifts: GiftCardProduct[] = await fetch(
        "/api/gift-cards?refresh=1",
      )
        .then((gr) => gr.json())
        .then((gb) =>
          Array.isArray(gb?.products) ? gb.products : giftProducts,
        )
        .catch(() => giftProducts);
      setGiftProducts(freshGifts);
      const byKey = new Map<string, ShelfItem>();
      for (const item of [...fresh.products, ...fresh.passes, ...fresh.packages]) {
        byKey.set(itemKey(item.type, item.id), item);
      }
      const changes: { name: string; from: number; to: number }[] = [];
      const dropped: string[] = [];
      const rebuilt: CartEntry[] = [];
      for (const line of cartRef.current) {
        /* T95: a gift card line is priced by its PRODUCT, not by the
           catalog, so it is rebuilt from the fresh gift card list; a
           product the site no longer offers is dropped exactly as a
           missing catalog item is. */
        /* T256: account credit is the teacher's figure, not the
           catalog's: it survives a recheck as it is. */
        if (isCreditLine(line)) {
          rebuilt.push(line);
          continue;
        }
        if (isGiftCardLine(line)) {
          const product = freshGifts.find((g) => g.id === line.item.id);
          if (!product) {
            /* T104: the whole of it, since "Gift card" alone would name
               neither the card nor its figure. */
            dropped.push(lineText(line));
            continue;
          }
          /* T96: a custom card's amount is the teacher's, not the
             product's, so a recheck keeps it; only a fixed card is
             repriced from the list. A product that stopped being
             editable loses the amount and reports the change. */
          const fresh = product.editable
            ? giftCardItem(product, line.item.price)
            : giftCardItem(product);
          if (fresh.price !== line.item.price) {
            changes.push({
              /* T104 review: the sentence carries both figures itself. */
              name: lineNameOnly(line),
              from: line.item.price,
              to: fresh.price,
            });
          }
          rebuilt.push({ ...line, item: fresh, key: giftCardKey(fresh) });
          continue;
        }
        /* T90: the cart key carries the recipient now, so the catalog is
           asked for the ITEM's identity. */
        const item = byKey.get(itemKey(line.item.type, line.item.id));
        if (!item) {
          dropped.push(line.item.name);
          continue;
        }
        if (item.price !== line.item.price) {
          changes.push({
            name: item.name,
            from: line.item.price,
            to: item.price,
          });
        }
        rebuilt.push({ ...line, item });
      }
      /* The shelf shows the fresh prices too: a teacher who re-adds the
       * dropped item must not get the stale card back. */
      landCatalog(fresh);
      /* Always a NEW array, even when nothing changed: the teacher asked
       * for a recheck, and only a fresh POST can say whether the stop
       * stands. */
      setCart(rebuilt);
      setRecheckReport({ forCart: rebuilt, changes, dropped, error: null });
    } catch (e) {
      setRecheckReport({
        forCart: cartRef.current,
        changes: [],
        dropped: [],
        error: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setRechecking(false);
    }
  }, [rechecking, landCatalog, giftProducts]);

  /** Fetch the shelf once per screen life; the route caches server-side
   *  for two minutes anyway (T75). A failure renders with a retry button. */
  const loadCatalog = useCallback(() => {
    setCatalogLoading(true);
    setCatalogError(null);
    fetch("/api/catalog")
      .then(async (r) => {
        const body = await r.json();
        if (!r.ok) throw new Error(body?.error ?? `HTTP ${r.status}`);
        landCatalog(parseCatalog(body));
        /* The default cell is picked by the effect above, which also
           knows whether Favorites has anything to show. */
      })
      .catch((e) =>
        setCatalogError(e instanceof Error ? e.message : String(e)),
      )
      .finally(() => setCatalogLoading(false));
  }, [landCatalog]);

  useEffect(() => {
    if (open && catalog === null && !catalogLoading && catalogError === null) {
      loadCatalog();
      /* T95: beside it, never inside it. */
      loadGiftCards();
    }
  }, [open, catalog, catalogLoading, catalogError, loadCatalog, loadGiftCards]);

  /**
   * The pricing loop: debounce, then POST the cart, and let only the
   * newest generation's answer land. The effect depends on the cart and
   * the attached client id, so attaching or detaching reprices too (a
   * client can change pricing: memberships, contracts later).
   */
  const clientId = client?.id ?? null;

  /* T221: ask which passes this client cannot buy, on attach and again
   * after a sale. In the background: nothing waits for it, the shelf is
   * drawn as before, and a refused pass greys out when the answer lands
   * (a few seconds on site 471: one Test pricing per intro offer and
   * member-only pass, in parallel). */
  useEffect(() => {
    if (clientId === null) {
      setAvailability(null);
      return;
    }
    let alive = true;
    const fresh = availabilityNonce > 0 ? "&fresh=1" : "";
    fetch(
      `/api/pass-availability?clientId=${encodeURIComponent(clientId)}${fresh}`,
    )
      .then((r) => (r.ok ? r.json() : null))
      .then((body) => {
        if (!alive) return;
        const list = Array.isArray(body?.unavailable) ? body.unavailable : [];
        setAvailability({
          clientId,
          unavailable: new Map(
            list
              .filter(
                (u: any) =>
                  typeof u?.metadataId === "string" &&
                  typeof u?.reason === "string",
              )
              .map((u: any) => [u.metadataId as string, u.reason as string]),
          ),
        });
      })
      .catch(() => {
        /* Nothing known, nothing greyed. */
        if (alive) setAvailability(null);
      });
    return () => {
      alive = false;
    };
  }, [clientId, availabilityNonce]);

  /* T311: whether the attached client holds a Teacher or Cleaning Trade
   * pass in Mindbody, so their own 30% preset arms with no PIN. In the
   * background; until it answers the preset asks for a PIN as before. */
  const [staffMark, setStaffMark] = useState<
    { clientId: string; kind: "teacher" | "trade" } | null
  >(null);
  useEffect(() => {
    setStaffMark(null);
    if (clientId === null) return;
    let alive = true;
    fetch(`/api/staff-discount?clientId=${encodeURIComponent(clientId)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((b) => {
        const k = b?.mark?.kind;
        if (alive && (k === "teacher" || k === "trade")) {
          setStaffMark({ clientId, kind: k });
        }
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [clientId]);
  /* T311: the Cart screen's Discount control opens the panel's dialog. */
  const [discountAsk, setDiscountAsk] = useState(0);
  const [cartDiscountBlock, setCartDiscountBlock] = useState<string | null>(null);
  const [cartDiscountNote, setCartDiscountNote] = useState<string | null>(null);
  useEffect(() => {
    if (cartDiscountBlock === null) setCartDiscountNote(null);
  }, [cartDiscountBlock]);
  /* A discount armed for one client never follows the ticket to another.
   * Leaving pay mode used to clear it on the way to a client change, and
   * since T311 it does not. Attaching somebody to a ticket that had
   * nobody keeps it: that is the same sale getting its name. */
  const discountClientRef = useRef(clientId);
  useEffect(() => {
    const before = discountClientRef.current;
    discountClientRef.current = clientId;
    if (before === null || before === clientId || armedDiscount === null) return;
    setArmedDiscount(null);
    setCartDiscountNote("The client changed, so the discount was removed.");
  }, [clientId, armedDiscount]);
  useEffect(() => {
    if (cart.length === 0) setCartDiscountNote(null);
  }, [cart.length]);

  /** Card-on-file and account-credit lookup, on attach and again on every
   *  bump of profileNonce (after a charge). The result gates which method
   *  cards light up and what the header chip shows; /api/checkout re-reads
   *  everything server-side and trusts none of it. */
  useEffect(() => {
    if (clientId === null) {
      setCardLookup(null);
      return;
    }
    let alive = true;
    /* T240: when this read began, which is what a refused charge's
     * reported balance is compared with. */
    const startedAt = performance.now();
    /* A REFETCH for the same client keeps the numbers it already has on
     * screen while it runs: blanking them would flicker the method row and
     * the balance chip to "loading" right after a sale. A client CHANGE
     * blanks, because the previous client's card is not this one's. */
    setCardLookup((prev) =>
      prev && prev.clientId === clientId
        ? { ...prev, loading: true, startedAt, error: null }
        : {
            clientId,
            loading: true,
            startedAt,
            card: null,
            balance: null,
            error: null,
            email: null,
            sendAccountEmails: null,
            sendPromotionalEmails: null,
          },
    );
    fetch(`/api/stored-card?clientId=${encodeURIComponent(clientId)}`)
      .then(async (r) => {
        const body = await r.json();
        if (!r.ok) throw new Error(body?.error ?? `HTTP ${r.status}`);
        if (alive) {
          setCardLookup({
            clientId,
            loading: false,
            startedAt,
            card: body?.card ?? null,
            balance: typeof body?.balance === "number" ? body.balance : null,
            error: null,
            email: typeof body?.email === "string" ? body.email : null,
            sendAccountEmails:
              typeof body?.sendAccountEmails === "boolean"
                ? body.sendAccountEmails
                : null,
            sendPromotionalEmails:
              typeof body?.sendPromotionalEmails === "boolean"
                ? body.sendPromotionalEmails
                : null,
            houseClient: body?.houseClient === true,
          });
        }
      })
      .catch((e) => {
        if (alive) {
          setCardLookup({
            clientId,
            loading: false,
            startedAt,
            card: null,
            balance: null,
            error: e instanceof Error ? e.message : String(e),
            email: null,
            sendAccountEmails: null,
            sendPromotionalEmails: null,
          });
        }
      });
    return () => {
      alive = false;
    };
  }, [clientId, profileNonce, cardVersion]);

  /* T79: the discount is priced WITH the cart (the mode and the value;
   * the route spreads it over the lines itself), so an armed, removed
   * or changed discount reprices like a cart edit. The key is the
   * effect's dependency rather than the object, since the panel hands
   * back a new object per arm. */
  const armedDiscountKey =
    armedDiscount === null
      ? ""
      : `${armedDiscount.discount.mode}:${armedDiscount.discount.value}`;
  /* T112: the same idea for the override: what the pricing call would
     say differently, and nothing about the token. */
  const overrideKey =
    override === null
      ? ""
      : `${override.mode}:${override.metadataId}:${override.substitute?.metadataId ?? ""}`;
  useEffect(() => {
    const gen = ++priceGen.current;
    /* T95: a gift card is not a cart item, so it is not priced here: a
     * ticket of gift cards alone has no Mindbody cart at all, and one
     * holding both prices only its cart lines. The ticket's total is
     * that cart's total plus the cards' own prices. */
    const priceable = cart.filter((line) => !isOffCartLine(line));
    if (priceable.length === 0) {
      setPriced(null);
      setPriceError(null);
      setPricing(false);
      /* T79: an emptied cart has nothing to discount. T102: a ticket of
       * gift cards alone still HAS: the cards carry the discount
       * themselves, each one paid for with less, so it is only an empty
       * ticket that clears it. */
      if (cart.length === 0) setArmedDiscount(null);
      /* T220: and nothing to apply a code to. */
      if (priceable.length === 0) setPromoCode(null);
      return;
    }
    setPricing(true);
    setPriceError(null);
    const discount =
      armedDiscountKey === ""
        ? null
        : {
            mode: armedDiscountKey.split(":")[0] as Discount["mode"],
            value: Number(armedDiscountKey.split(":")[1]),
          };
    /* T102: the CART's share of a ticket discount, which is what this
     * cart may be priced with. The cards' share is not Mindbody's to
     * price: it comes off each card's own payment at checkout. */
    const cartShare = ticketDiscountParts(cart, discount).cartShare;
    /* T297: which ticket, and which fee, this answer is about. */
    const pricedContentKey = ticketContentKey(cart);
    const pricedFeeCents = cart.find(isCardFeeLine)?.quantity ?? 0;
    const timer = setTimeout(async () => {
      try {
        const res = await fetch("/api/price-cart", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            items: priceable.map((line) => ({
              type: line.item.type,
              metadataId: line.item.id,
              quantity: line.quantity,
              price: line.item.price,
              taxExempt: line.item.taxExempt,
              taxRate: line.item.taxRate,
              /* T90: the route prices one cart per recipient and answers
                 the sum of Mindbody's grand totals. */
              ...(line.forClient ? { forClientId: line.forClient.id } : {}),
            })),
            ...(clientId ? { clientId } : {}),
            ...(cartShare ? { discount: cartShare } : {}),
            /* T112: the authorization travels with the pricing too, so
               an overridden pass prices on the ticket instead of being
               refused off it again on the next keystroke, and a
               substitution's discount is the server's own figure. The
               token is not spent by pricing. */
            ...(overrideRef.current
              ? { override: overrideEnvelope(overrideRef.current) }
              : {}),
            /* T220: the code, judged by Mindbody on this Test call. */
            ...(promoCode !== null ? { promotionCode: promoCode } : {}),
          }),
        });
        const body = await res.json();
        if (priceGen.current !== gen) return;
        /* T220: a ticket that cannot carry a code at all (a discount
         * beside it, a line for someone else) is refused before any
         * Mindbody call. The code leaves with the sentence and the
         * ticket reprices without it, so the sale is never stuck. */
        if (!res.ok && body?.reason === "promotion" && promoCode !== null) {
          setPromoCode(null);
          if (promoAutoRef.current) {
            /* T298: today's code yields, quietly, to whatever this
             * ticket carries that a code cannot sit beside. */
            setPromoAuto(false);
          } else {
            setPromoNote(String(body?.error ?? "That code cannot go on this ticket."));
          }
          return;
        }
        if (!res.ok) {
          const refused = Array.isArray(body?.refused)
            ? (body.refused as { type: string; metadataId: string; reason: string }[])
            : [];
          if (refused.length > 0) {
            /* The refused lines leave the cart, which reprices what is
             * left through this same effect; the notice names each one
             * with Mindbody's reason. Not a priceError: the ticket that
             * remains is fine. */
            /* T90 review: the cart key carries the recipient now, so a
             * refusal (which names the ITEM) is matched on the item's
             * own key. Compared against l.key it matched nothing: the
             * refused line stayed in the cart, the notice named nobody
             * and the ticket sat with no total. */
            const keys = new Set(
              refused.map((r) => itemKey(r.type, r.metadataId)),
            );
            const of = (l: CartEntry) => itemKey(l.item.type, l.item.id);
            const gone = cart.filter((l) => keys.has(of(l)));
            const goneKeys = new Set(gone.map((l) => l.key));
            /* T100: only a PASS. A gift card stands in for a service
               this client may not buy; a refused retail product or
               package is removed with its reason and nothing else,
               because a card is not a way to sell either of those. The
               unit price is the card's amount: one card for the pass the
               counter could not ring up, whatever quantity the line
               carried.
               T100 review: one offer per ITEM, not per line. The same
               pass can be two lines (T90: one for the payer, one for
               somebody else) and both go, but there is one pass to gift,
               so two identical controls would be a choice that is not
               one. */
            const giftOffers: RefusedGiftOffer[] = [];
            for (const l of gone) {
              if (l.item.type !== "Service" || l.item.price <= 0) continue;
              const key = itemKey(l.item.type, l.item.id);
              if (giftOffers.some((o) => o.key === key)) continue;
              giftOffers.push({
                key,
                name: l.item.name,
                cents: Math.round(l.item.price * 100),
                /* T112: a Service line's item IS a ShelfItem (only a
                   gift card line is not, and those are held out of the
                   priced cart entirely), so the two offers that put the
                   pass back on the ticket have the real item to add. */
                item: l.item as ShelfItem,
                reason:
                  refused.find(
                    (x) =>
                      itemKey(x.type, x.metadataId) ===
                      itemKey(l.item.type, l.item.id),
                  )?.reason ?? "Mindbody did not accept it.",
              });
            }
            setCart((lines) => lines.filter((l) => !keys.has(of(l))));
            setRevealedKey((k) => (k !== null && goneKeys.has(k) ? null : k));
            setCartNotice({
              text: gone
                .map((l) => {
                  const r = refused.find(
                    (x) => itemKey(x.type, x.metadataId) === itemKey(l.item.type, l.item.id),
                  );
                  return `${lineLabel(l)} was removed from the sale: ${r?.reason ?? "Mindbody did not accept it."}`;
                })
                .join(" "),
              offers: giftOffers,
            });
            setPriced(null);
            return;
          }
          throw new Error(body?.error ?? `HTTP ${res.status}`);
        }
        setPriced({
          ...(body as PricedResult),
          feeCents: pricedFeeCents,
          contentKey: pricedContentKey,
        });
        /* T220: a code Mindbody refused, or took nothing off for. The
         * totals just set are already the ticket WITHOUT it (or equal to
         * it); the code leaves, with Mindbody's own sentence. */
        const promo = (body as PricedResult).promotion;
        if (
          promo !== undefined &&
          !promo.applied &&
          promo.refusal !== null &&
          promo.code === promoCode
        ) {
          setPromoCode(null);
          if (promoAutoRef.current) {
            /* T298: Mindbody did not apply today's code to this ticket
             * (BLACK26 takes nothing off retail, say). Not tried again
             * until the ticket changes, and said quietly. */
            setPromoAuto(false);
            setAutoSkipKey(pricedContentKey);
          } else {
            setPromoNote(promo.refusal);
          }
        }
      } catch (err) {
        if (priceGen.current !== gen) return;
        setPriced(null);
        setPriceError(err instanceof Error ? err.message : String(err));
      } finally {
        if (priceGen.current === gen) setPricing(false);
      }
    }, PRICE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
    /* T112: `overrideKey` is in the list so arming or dropping an
       override reprices the ticket at once; the envelope itself is read
       off a ref, as the discount's value is. */
  }, [cart, clientId, armedDiscountKey, overrideKey, promoCode]);

  /**
   * T112: an override is about ONE line. When that line leaves the ticket
   * (removed, stepped to zero, or replaced), the authorization stops
   * being about anything, and a stale one would travel with the next
   * charge. The refused pass's id for an attempt, the substitute's for a
   * substitution: in both cases it is the line the teacher's PIN was
   * typed for.
   */
  useEffect(() => {
    if (override === null) return;
    const want =
      override.substitute === null
        ? override.metadataId
        : override.substitute.metadataId;
    const held = cart.some(
      (l) => !isGiftCardLine(l) && String(l.item.id) === want,
    );
    if (!held) setOverride(null);
  }, [cart, override]);

  /* T297: the card processing fee. It is on the ticket exactly while the
   * tender is ONE card and the sale without it is under the floor, at the
   * rule's cents, judged against Mindbody's own pricing of THIS ticket
   * (never a stale answer: `contentKey`), and taken off the moment the
   * tender, the contents or the total say otherwise. Not on a discounted
   * ticket, an override, a gift card, account credit or a line for
   * someone else, which /api/checkout refuses in the same words. While a
   * charge or an approval holds the ticket the fee does not move. */
  const [feeTender, setFeeTender] = useState<"card" | "none" | "frozen">("none");
  const feeOffer = catalog?.cardFee ?? null;
  const feeHave = cart.find(isCardFeeLine)?.quantity ?? 0;
  const feeContentKey = ticketContentKey(cart);
  const feeOthers = cart.filter((l) => !isCardFeeLine(l));
  const feeAllowed =
    feeOffer !== null &&
    feeTender === "card" &&
    feeOthers.length > 0 &&
    armedDiscount === null &&
    override === null &&
    !feeOthers.some((l) => isOffCartLine(l) || (l.forClient ?? null) !== null);
  const feeWant: number | null = !feeAllowed
    ? 0
    : priced === null ||
        priced.contentKey !== feeContentKey ||
        priced.feeCents === undefined ||
        priced.needsClient === true ||
        priced.disagrees
      ? null
      : (() => {
          const totalNow = priced.suppressed ? priced.expectedTotal : priced.grandTotal;
          if (totalNow === null) return null;
          const cents = cardFeeCents(
            Math.round(totalNow * 100) - (priced.feeCents ?? 0),
            (feeOffer as CardFeeOffer).rule,
          );
          /* T302: no product of that amount, no fee. */
          return (feeOffer as CardFeeOffer).available.has(cents) ? cents : 0;
        })();
  useEffect(() => {
    if (feeTender === "frozen") return;
    if (feeWant === null || feeWant === feeHave) return;
    setCart((c) => {
      const without = c.filter((l) => !isCardFeeLine(l));
      if (feeWant === 0 || feeOffer === null) return without;
      return [
        ...without,
        {
          key: cartKey(feeOffer.item, null),
          item: feeOffer.item,
          quantity: feeWant,
        },
      ];
    });
  }, [feeTender, feeWant, feeHave, feeOffer]);
  const cardFeeWait =
    feeTender === "frozen"
      ? null
      : (feeWant === null && feeAllowed) || (feeWant !== null && feeWant !== feeHave)
        ? "Adding the card fee"
        : null;

  /** Why a code cannot go on this ticket right now, or null. The same
   *  shapes the routes refuse (src/lib/promocode.ts promotionRefusal),
   *  said before the tap so Apply is never a refusal waiting to happen. */
  const promoBlocked: string | null =
    override?.substitute != null
      ? "A substituted pass is already discounted, so it cannot take a code."
      : armedDiscount !== null
        ? "Take the discount off to use a promotion code."
        : cart.some((l) => !isGiftCardLine(l) && l.forClient)
          ? "A code applies to one person's sale. Ring up lines for someone else on their own ticket."
          : cart.some(isGiftCardLine)
            ? "A code cannot go on a ticket holding a gift card."
            : cart.some(isCreditLine)
              ? "A code cannot go on a ticket holding account credit."
              : null;

  /* T298: today's automatic promotion code goes on the ticket exactly as
   * a typed one would (the pricing loop sends it, Mindbody judges it),
   * once there is something to price and nothing a code cannot sit
   * beside. It yields to a discount, an override, a gift card, account
   * credit or a line for someone else, and comes back when they go. The
   * teacher's Remove keeps it off until the ticket is emptied; a ticket
   * Mindbody did not apply it to is not asked again until it changes. */
  const todaysCode = props.config?.autoPromoCode ?? null;
  const autoContentKey = ticketContentKey(cart);
  const autoHasLines = cart.some((l) => !isOffCartLine(l));
  useEffect(() => {
    if (cart.length > 0) return;
    setAutoDismissed(false);
    setAutoSkipKey(null);
  }, [cart.length]);
  useEffect(() => {
    if (charging) return;
    if (promoAuto && promoCode !== null && (promoBlocked !== null || todaysCode === null)) {
      setPromoCode(null);
      setPromoAuto(false);
      return;
    }
    if (todaysCode === null || promoCode !== null || autoDismissed) return;
    if (!autoHasLines || promoBlocked !== null || autoSkipKey === autoContentKey) return;
    setPromoNote(null);
    setPromoCode(todaysCode);
    setPromoAuto(true);
  }, [
    charging,
    promoAuto,
    promoCode,
    promoBlocked,
    todaysCode,
    autoDismissed,
    autoHasLines,
    autoSkipKey,
    autoContentKey,
  ]);

  /**
   * T92 (Pete: "when this is attempted, a popup should appear with an
   * option to pay for another client or create a new client"): the items
   * waiting for an owner. Non-null renders the modal. Nothing is in the
   * cart yet, and Cancel adds nothing: a pass that went in and came out
   * again would leave a teacher reading a ticket that briefly held
   * something nobody bought.
   */
  const [passPrompt, setPassPrompt] = useState<
    { item: ShelfItem; quantity: number }[] | null
  >(null);
  /** The same items, held across the answer: the recipient search and the
   *  New client form both live in page.tsx, so the answer arrives after
   *  this modal has closed. */
  const heldPass = useRef<{ item: ShelfItem; quantity: number }[] | null>(null);
  /** True while a New client create is what those held items are waiting
   *  for, so an attach that happens for any other reason does not ring
   *  them up behind the teacher's back. */
  const heldForNewClient = useRef(false);
  const forgetHeldPass = useCallback(() => {
    heldPass.current = null;
    heldForNewClient.current = false;
  }, []);
  /** Non-null renders the refusal: the names it reads out, and (T243)
   *  the cart keys of exactly those lines, so "Remove the pass and
   *  detach" removes what the teacher read about and nothing else. */
  const [detachBlock, setDetachBlock] = useState<
    { names: string[]; keys: string[] } | null
  >(null);
  const closeDetachBlock = useCallback(() => setDetachBlock(null), []);
  useEffect(() => {
    if (detachBlock === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeDetachBlock();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [detachBlock, closeDetachBlock]);

  const cancelPassPrompt = useCallback(() => {
    setPassPrompt(null);
    forgetHeldPass();
  }, [forgetHeldPass]);
  useEffect(() => {
    if (passPrompt === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") cancelPassPrompt();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [passPrompt, cancelPassPrompt]);

  /**
   * Escape peels one layer per press, in this order (T39.6, layout plan
   * 2.5): the keypad modal (the panel's own listener dismisses it and
   * `payModalOpen` keeps this handler out of the same press), then any
   * confirm (cart change, Clear cart, the contract dialog, each with its
   * own listener), then pay mode back to shelf, then the overlay, like
   * the X does -- not mid-pricing (a total is on its way, and the screen
   * waits to show it), and never mid-charge: money is moving and its
   * outcome renders HERE, so neither the overlay nor pay mode leaves.
   */
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (
        modalAbove ||
        payModalOpen ||
        cartPrompt ||
        clearPrompt !== null ||
        giftSell !== null ||
        creditSell !== null ||
        walkInPrompt ||
        consentPrompt ||
        /* T92: both own Escape through their own listeners, so this one
           must not peel the overlay in the same press. */
        passPrompt !== null ||
        detachBlock !== null ||
        contractDialog
      ) {
        return;
      }
      if (charging) return;
      /* T102: and never off a done screen still holding an id. */
      if (payHeld) return;
      if (saleMode === "pay") {
        leavePay();
        return;
      }
      if (!pricing) close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    open,
    modalAbove,
    payModalOpen,
    cartPrompt,
    clearPrompt,
    giftSell,
    creditSell,
    walkInPrompt,
    consentPrompt,
    passPrompt,
    detachBlock,
    contractDialog,
    pricing,
    charging,
    payHeld,
    saleMode,
    leavePay,
    close,
  ]);

  /* T82 gave every line its own stepper and X; Pete then asked for them
   * only on the line tapped (`revealedKey`, below), which is T39.4's
   * select-to-reveal again with the 44px icon squares.
   */

  /**
   * T92: ring up a set of items, each optionally for somebody else. One
   * adder behind the shelf tap, the bundle tap and the two pass-owner
   * answers, so every path bumps the same key with the same clamp.
   * T90's rule holds: a line's key carries its recipient, so a pass for
   * Alison and the same pass for the payer are two rows.
   */
  const addLines = useCallback(
    (entries: { item: ShelfItem; quantity: number; forClient?: SaleRecipient | null }[]) => {
      setCartNotice(null);
      setCart((lines) => {
        const next = [...lines];
        for (const entry of entries) {
          const recipient = entry.forClient ?? null;
          const key = cartKey(entry.item, recipient?.id ?? null);
          const idx = next.findIndex((l) => l.key === key);
          const have = idx >= 0 ? next[idx] : undefined;
          if (have) {
            next[idx] = {
              ...have,
              quantity: Math.min(have.quantity + entry.quantity, MAX_LINE_QUANTITY),
            };
          } else {
            next.push({
              key,
              item: entry.item,
              quantity: Math.min(entry.quantity, MAX_LINE_QUANTITY),
              ...(recipient ? { forClient: recipient } : {}),
            });
          }
        }
        return next;
      });
    },
    [],
  );

  const addItem = useCallback(
    (item: ShelfItem) => {
      /* T92: a pass tapped with nobody attached asks who it is for
         first, and adds nothing until it is answered. */
      if (client === null && isPassItem(item)) {
        setCartNotice(null);
        setPassPrompt([{ item, quantity: 1 }]);
        return;
      }
      /* T90: a shelf tap always bumps the SELF line, never a line bought
         for somebody else: "re-tapping the shelf item bumps the self
         line". The other client's line is reached through its own row. */
      addLines([{ item, quantity: 1 }]);
    },
    [client, addLines],
  );

  /**
   * T221: a tap on a pass Mindbody refuses for this client. Nothing goes
   * on the ticket; the refused-line notice opens instead, with
   * Mindbody's sentence and the same three ways forward (T112), so the
   * tile is never a dead end: buying it for somebody else is still an
   * ordinary sale.
   */
  const showUnavailable = useCallback(
    (item: ShelfItem, reason: string) => {
      setCartNotice({
        text: `${item.name} is not available for ${client?.name ?? "this client"}: ${reason}`,
        offers:
          item.price > 0
            ? [
                {
                  key: itemKey(item.type, item.id),
                  name: item.name,
                  cents: Math.round(item.price * 100),
                  item,
                  reason,
                },
              ]
            : [],
      });
    },
    [client],
  );

  /**
   * T95: one gift card onto the ticket. The same key rule as addItem, so
   * a second $50 card bumps the line to two (each unit is still its own
   * card with its own id; /api/checkout expands the quantity), and the
   * box closes on the tap.
   */
  const addGiftCard = useCallback(
    (product: GiftCardProduct, amount?: number) => {
    /* T256: a gift card is its own sale; it does not join a credit
       ticket. */
    if (cartRef.current.some(isCreditLine)) {
      setGiftSell(null);
      setCartNotice({ text: CREDIT_WITH_GIFT, offers: [] });
      return;
    }
    const item = giftCardItem(product, amount);
    const key = giftCardKey(item);
    /* T100 review: the refusal's sentence survives the card that answers
       it; see keepNote on giftSell. */
    const keep = giftSellRef.current?.keepNote;
    setCartNotice(keep === undefined ? null : { text: keep, offers: [] });
    setGiftSell(null);
    setCart((lines) => {
      const have = lines.find((l) => l.key === key);
      if (have) {
        return lines.map((l) =>
          l.key === key
            ? { ...l, quantity: Math.min(l.quantity + 1, MAX_LINE_QUANTITY) }
            : l,
        );
      }
      return [...lines, { key, item, quantity: 1 }];
    });
    },
    [],
  );

  /** One tap rings up every line of a bundle, bumping quantities exactly
   *  like addItem does (same key, same MAX clamp), so a bundle is nothing
   *  but a saved sequence of taps: the cart, the pricing loop and the
   *  charge path never know bundles exist. */
  const addBundle = useCallback(
    (bundle: ResolvedBundle) => {
      /* T92: a bundle carrying a pass obeys the same rule as a pass tap,
         and the WHOLE bundle waits: half a bundle in the cart is not what
         the teacher tapped for. Its retail lines then go to the payer and
         its pass lines to whoever the answer names. */
      if (client === null && bundle.items.some((b) => isPassItem(b.item))) {
        setCartNotice(null);
        setPassPrompt(bundle.items.map((b) => ({ item: b.item, quantity: b.quantity })));
        return;
      }
      addLines(bundle.items.map((b) => ({ item: b.item, quantity: b.quantity })));
    },
    [client, addLines],
  );

  /* ------------------------------------------------------------------
   * T88: the check-in waiting on this sale. page.tsx owns the facts (the
   * visit, the class, the pass) and does the finishing writes; this
   * screen only rings the pass up, says what the sale ends with, and
   * reports the moment the ticket stops being the sale that was
   * promised. Nothing here writes.
   * ---------------------------------------------------------------- */
  const pendingNonce = pendingCheckIn?.nonce ?? null;
  /** The nonce whose pass this screen has already rung up, so a rerender
   *  cannot ring it up twice. */
  const pendingRung = useRef<number | null>(null);
  /** The nonce whose line has actually been SEEN on the ticket. Until it
   *  has, an empty cart is the cart before the preload landed and not
   *  the teacher taking the line out. */
  const pendingSeen = useRef<number | null>(null);
  /** A settled sale empties the cart from inside this component: that is
   *  the pending check-in being earned, not the ticket being changed. */
  const pendingSold = useRef(false);
  useEffect(() => {
    /* T88 review: reset on EVERY nonce change, not only on the way back
       to null. `pendingSold` is set by any completed sale, pending or
       not, and a plain Buy sale between two check-ins used to leave it
       true with the nonce already null: the next pending check-in then
       had its drop detection switched off for good, so taking the pass
       back out of the ticket said nothing. */
    pendingRung.current = null;
    pendingSeen.current = null;
    pendingSold.current = false;
  }, [pendingNonce]);
  useEffect(() => {
    if (!pendingCheckIn || catalog === null) return;
    if (pendingRung.current === pendingCheckIn.nonce) return;
    pendingRung.current = pendingCheckIn.nonce;
    const want = itemKey(pendingCheckIn.itemType, pendingCheckIn.itemId);
    const item = [
      ...catalog.passes,
      ...catalog.packages,
      ...catalog.products,
    ].find((i) => itemKey(i.type, i.id) === want);
    if (!item) {
      /* The catalog this screen loaded does not sell it (a refresh
         between the two screens): nothing is rung up and nothing will be
         checked in, which the roster is told rather than left to a line
         that never appears. */
      onPendingCheckInDrop?.("cart");
      return;
    }
    addLines([{ item, quantity: 1 }]);
  }, [pendingCheckIn, catalog, addLines, onPendingCheckInDrop]);
  useEffect(() => {
    if (!pendingCheckIn || pendingSold.current) return;
    const want = itemKey(pendingCheckIn.itemType, pendingCheckIn.itemId);
    const has = cart.some(
      (l) => itemKey(l.item.type, l.item.id) === want && !l.forClient,
    );
    if (has) {
      pendingSeen.current = pendingCheckIn.nonce;
      if ((client?.id ?? null) !== pendingCheckIn.clientId) {
        onPendingCheckInDrop?.("client");
      }
      return;
    }
    if (pendingSeen.current !== pendingCheckIn.nonce) return;
    onPendingCheckInDrop?.("cart");
  }, [pendingCheckIn, cart, client, onPendingCheckInDrop]);

  const bumpQuantity = useCallback((key: string, delta: number) => {
    setCart((lines) =>
      lines.map((l) =>
        /* T256: account credit is always one line of one; its amount is
           changed on its own keypad. */
        l.key === key && !isCreditLine(l)
          ? {
              ...l,
              quantity: Math.min(
                Math.max(l.quantity + delta, 1),
                MAX_LINE_QUANTITY,
              ),
            }
          : l,
      ),
    );
  }, []);

  /**
   * T101: the typed quantity, from the pad. Everything the pad cannot
   * type is refused here too, so no caller can put a fraction, a
   * negative, a NaN or a figure past the cap on a line; the pad's Done is
   * disabled on the same test, and the server checks it again.
   */
  const setLineQuantity = useCallback((key: string, next: number) => {
    if (!Number.isInteger(next) || next < 1 || next > MAX_LINE_QUANTITY) return;
    setCart((lines) =>
      lines.map((l) =>
        l.key === key && !isCreditLine(l) ? { ...l, quantity: next } : l,
      ),
    );
  }, []);

  /* Select-to-reveal, back (Pete, live, on every line wearing its
   * controls: "the items on the right should only show the +/1/X
   * buttons when i click on one to make it show"). One line at a time;
   * the same tap again puts them away; a removed line clears it. */
  const [revealedKey, setRevealedKey] = useState<string | null>(null);
  /* A tap anywhere outside the revealed row puts its controls away
   * (Pete: "if i click anywhere else on the screen, the +/-/X buttons
   * should disappear"). pointerdown on the document, so a tap that
   * lands on a shelf card both adds the item and hides the controls;
   * the row itself (its controls included) is excluded so the stepper
   * keeps working. */
  useEffect(() => {
    if (revealedKey === null) return;
    const away = (e: PointerEvent) => {
      const el = e.target instanceof Element ? e.target : null;
      if (el && el.closest(".t-row.sel")) return;
      setRevealedKey(null);
    };
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
  }, [revealedKey]);
  const removeLine = useCallback((key: string) => {
    setRevealedKey((k) => (k === key ? null : k));
    setCart((lines) => lines.filter((l) => l.key !== key));
  }, []);

  /**
   * T101, Pete: "In the ticket rows on the buy screen, swiping left on a
   * row should delete the item from the cart."
   *
   * The gesture calls `removeLine`, the same removal the minus performs
   * at quantity one, so there is ONE removal with one set of
   * consequences: the tender lines go, an armed discount re-spreads, a
   * held card or gift card number drops with its line. No confirm, as
   * T82 decided for the row's own remove: one tap from the shelf puts the
   * item back, and a gesture that asks twice is not a gesture.
   *
   * It must not fight the list, which scrolls vertically under the same
   * finger. So a drag counts only when it is clearly horizontal and
   * clearly deliberate: nothing moves until it is past a wobble AND more
   * horizontal than vertical, and a drag that goes vertical first is
   * abandoned for the rest of the press. `touch-action: pan-y` on the row
   * leaves the vertical scroll to the browser. Pointer events, so a mouse
   * and a test harness drive the same code as a thumb.
   *
   * Buy screen only, which is what was asked for: pay mode keeps the
   * controls. An armed tender is not something a gesture should be able
   * to invalidate, and nothing moves while `charging` either. The minus
   * stays where it is for the keyboard and the screen reader: the gesture
   * is an addition, never the only way out.
   */
  const SWIPE_ARM = 14;
  const SWIPE_REMOVE = 96;
  const swipeRef = useRef<{
    key: string;
    /** T101 review: WHICH pointer started it. A second finger's moves were
     *  measured against the first finger's origin, so a two-finger drag
     *  dragged the row and could release it past the threshold. One
     *  gesture belongs to one pointer. */
    id: number;
    x: number;
    y: number;
    live: boolean;
    dead: boolean;
  } | null>(null);
  /** The row that is following the finger, and by how far. Null when no
   *  gesture is live, which is every render but the ones during one. */
  const [swipe, setSwipe] = useState<{ key: string; dx: number } | null>(null);
  /** A swipe that removed a line must not also read as a tap on the row
   *  it left under the finger. */
  const swipeAte = useRef(false);
  const endSwipe = useCallback(() => {
    swipeRef.current = null;
    setSwipe(null);
  }, []);
  /**
   * T101 review: the gesture ENDS on the window, not on the row, and the
   * end re-reads the rules.
   *
   * Two things were wrong with ending it on the row. A press begun on the
   * buy screen and released after pay mode had opened removed the line
   * anyway (proved in the browser: the tender went with it, but no rule on
   * that screen allows a gesture to take a row off it), and a release the
   * row never saw, because the finger left it and the pointer capture
   * could not be taken, left the row stuck mid-swipe with its Remove hint
   * showing and no way to finish. A window listener sees every release
   * wherever the finger is, and asks at that moment whether this ticket
   * may still be edited.
   */
  useEffect(() => {
    const end = (e: PointerEvent) => {
      const g = swipeRef.current;
      if (g === null || g.id !== e.pointerId) return;
      const go =
        e.type === "pointerup" &&
        g.live &&
        !g.dead &&
        e.clientX - g.x <= -SWIPE_REMOVE &&
        /* The facts as they are NOW, not as they were when the finger went
           down: a charge may have started, the ticket may have been part
           sold, and pay mode keeps the controls instead. */
        rowsEditableRef.current &&
        !inPayRef.current;
      swipeAte.current = g.live;
      endSwipe();
      if (go) removeLine(g.key);
    };
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    return () => {
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
    };
  }, [endSwipe, removeLine]);
  /* A line that leaves the cart under a live gesture takes the gesture
     with it: nothing else would put the row back where it belongs, and a
     key that comes back (the same item re-added) must not arrive already
     dragged. */
  useEffect(() => {
    if (swipe !== null && !cart.some((l) => l.key === swipe.key)) endSwipe();
  }, [cart, swipe, endSwipe]);

  /**
   * T90: put a line on somebody else's account, or take it off theirs.
   * The recipient is never the client paying (picking them is how the
   * line comes back to the payer), and the line is re-keyed, so the same
   * item for two people is two lines; a re-key that collides with a line
   * that already exists merges the quantities instead of holding two
   * rows Mindbody would price as one.
   */
  const setLineRecipient = useCallback(
    (key: string, next: SaleRecipient | null) => {
      /* T256: nothing on a credit ticket may be bought for someone else:
         its lines are paid from this client's account. */
      if (next !== null && cartRef.current.some(isCreditLine)) {
        setCartNotice({ text: CREDIT_WITH_OTHER, offers: [] });
        return;
      }
      setCart((lines) => {
        const at = lines.findIndex((l) => l.key === key);
        const line = at < 0 ? undefined : lines[at];
        if (!line) return lines;
        const recipient =
          next !== null && next.id !== (client?.id ?? null) ? next : null;
        const nextKey = cartKey(line.item, recipient?.id ?? null);
        if (nextKey === line.key) return lines;
        const rest = lines.filter((l) => l.key !== key);
        const existing = rest.findIndex((l) => l.key === nextKey);
        const merge = existing < 0 ? undefined : rest[existing];
        if (merge) {
          const merged = [...rest];
          merged[existing] = {
            ...merge,
            quantity: Math.min(
              merge.quantity + line.quantity,
              MAX_LINE_QUANTITY,
            ),
          };
          setRevealedKey(nextKey);
          return merged;
        }
        const moved: CartEntry = {
          ...line,
          key: nextKey,
          forClient: recipient,
        };
        const out = [...lines];
        out[at] = moved;
        setRevealedKey(nextKey);
        return out;
      });
    },
    [client],
  );
  /* A line cannot be "for" the person paying. Attaching somebody who is
     already a line's recipient (attaching when nobody was attached keeps
     the cart, so this is reachable) brings that line back to the payer,
     rather than leaving a second cart addressed to the same client. */
  useEffect(() => {
    const id = client?.id ?? null;
    if (id === null) return;
    for (const line of cartRef.current) {
      if (line.forClient?.id === id) setLineRecipient(line.key, null);
    }
  }, [client, setLineRecipient]);
  /* The pick, applied once per nonce. An effect rather than a callback
     because the modal that made it belongs to page.tsx. */
  const pickApplied = useRef<number | null>(null);
  useEffect(() => {
    if (!recipientPick) return;
    if (pickApplied.current === recipientPick.nonce) return;
    pickApplied.current = recipientPick.nonce;
    /* T92: a pick against the sentinel key is the answer to the
       pass-owner modal, for items that are not in the cart yet. The pass
       lines go on the named client's account and the rest of the bundle
       on the ticket itself; no pick (the clear row) adds nothing, because
       a pass with no owner is the state this whole ticket exists to
       prevent. */
    if (recipientPick.lineKey === PENDING_PASS_KEY) {
      const held = heldPass.current;
      forgetHeldPass();
      if (!held || recipientPick.client === null) return;
      addLines(
        held.map((h) => ({
          ...h,
          ...(isPassItem(h.item) ? { forClient: recipientPick.client } : {}),
        })),
      );
      return;
    }
    setLineRecipient(recipientPick.lineKey, recipientPick.client);
  }, [recipientPick, setLineRecipient, addLines, forgetHeldPass]);

  /* T92: the answer, or the lack of one. The New client form attaches the
     person it creates, so on that branch the held items ride in on the
     attach, as the payer's own lines: they are the client now.
     `heldForNewClient` marks that branch, so the OTHER branch (the
     recipient search) can never land its items on an attach instead.

     T92 review: and if no answer comes, the held items are DROPPED. Both
     doors live in page.tsx and are layers above this screen, so with no
     layer left above us the question was closed without being answered:
     the form was cancelled, the create was refused or suppressed, or the
     recipient search was dismissed. Held items that outlive their own
     question land on whoever is attached next, which is a pass rung up by
     somebody who never asked for it. Nothing enters the cart until it has
     a home, and nothing waits for a home nobody is still choosing. */
  useEffect(() => {
    if (heldPass.current === null) return;
    if (heldForNewClient.current && client !== null) {
      const held = heldPass.current;
      forgetHeldPass();
      addLines(held);
      return;
    }
    if (!modalAbove) forgetHeldPass();
  }, [client, modalAbove, addLines, forgetHeldPass]);

  /**
   * T38: how many receipt rows are clipped below the scroll box. Pete:
   * "the cart only shows a max of 4 rows, then i can't see what else is
   * put in there" -- the lines had scrolled internally since the second
   * live test, but nothing said so. Measured off the DOM (a row counts
   * once its bottom is past the visible edge) on every cart change,
   * scroll and resize; it drives the fade at the clipped edge and the
   * "N more below" line. Display only.
   */
  const linesRef = useRef<HTMLDivElement | null>(null);
  /**
   * T51 lifted this out of the Pay button so the walk-in dialog can
   * enter pay mode too; a hook, so it sits above the `!open` return.
   * Into pay mode: the rail and grid give way to the payment surface,
   * the cart stays put, and the ticket's rows lose their controls (the
   * pay-mode ticket is read-only; the way to a cart edit is Back to
   * items). The ticket starts from its first row, and T38's cue counts
   * the rest.
   */
  const enterPay = useCallback(() => {
    setSaleMode("pay");
    linesRef.current?.scrollTo({ top: 0 });
  }, [setSaleMode]);

  /**
   * T53 review: pay mode is entered for ONE "sale for", and both gates
   * (T51's walk-in dialog, T53's opt-in) run on the Pay tap for that
   * one. The header's attach, detach and walk-in controls stay live in
   * pay mode, so swapping the client there (detach Alida, attach Bob;
   * or withdraw the walk-in) would carry the surface, and its Charge,
   * to a client neither gate saw. So a change of who the sale is for
   * while in pay mode drops back to shelf mode, and the next Pay tap
   * asks whatever that person needs asking. Only a CHANGE while already
   * in pay mode (a hook, so above the `!open` return): the walk-in
   * dialog's Continue sets the flag and enters
   * pay mode in one render, and a sale's own reset (onSold clears the
   * walk-in flag under the done screen) comes with an emptied cart.
   */
  const saleFor = client !== null ? `client:${client.id}` : walkIn ? "walk-in" : "";
  const saleForRef = useRef<{ mode: typeof saleMode; who: string } | null>(null);
  useEffect(() => {
    const prev = saleForRef.current;
    saleForRef.current = { mode: saleMode, who: saleFor };
    if (
      prev !== null &&
      prev.mode === "pay" &&
      saleMode === "pay" &&
      prev.who !== saleFor &&
      cart.length > 0
    ) {
      leavePay();
    }
  }, [saleMode, saleFor, cart.length, leavePay]);

  /* T53: the gate's reading of the record, and what it does about it.
   * Below enterPay and the lookup because it calls the one and reads
   * the other. */
  /** The attach-time lookup for THIS client, once it has landed; null
   *  while loading or for a previous client. */
  const clientLookup =
    client !== null && cardLookup !== null && cardLookup.clientId === client.id
      ? cardLookup
      : null;
  const lookupLanded = clientLookup !== null && !clientLookup.loading;
  /** What the record says, once read: true, false, or null for a read
   *  that failed (unknown is skipped, not asked: a teacher must not be
   *  made to ask a question the answer to which we cannot save). */
  const accountEmailsOnFile: boolean | null = lookupLanded
    ? clientLookup.error
      ? null
      : clientLookup.sendAccountEmails === true
    : null;
  /** T53: whether Pay opens the gate: a named client, not yet asked
   *  this sale, whose record is still being read or reads as not opted
   *  in. Never with the walk-in dialog: that one needs no client. */
  const payNeedsConsent =
    client !== null &&
    consentAskedFor !== client.id &&
    (!lookupLanded || accountEmailsOnFile === false);
  const openConsentPrompt = useCallback(() => {
    setConsentError(null);
    setConsentPrompt(true);
  }, []);
  /* The boxes open pre-set to what Mindbody holds (account is the one
   * being asked for, so it opens ticked), the moment the record lands. */
  useEffect(() => {
    if (!consentPrompt || !lookupLanded) return;
    /* No email on file, no account box: the state matches the disabled,
     * unticked box it renders as, so a save can never write the flag
     * for an address that does not exist (harness scenario E). */
    setConsentAccount(Boolean(clientLookup.email));
    setConsentPromo(clientLookup.sendPromotionalEmails === true);
  }, [consentPrompt, lookupLanded, clientLookup]);
  /* The gate opened before the record landed (Pay tapped within the
   * lookup's half second): once it does, an opted-in or unreadable
   * client is waved through without a question. */
  useEffect(() => {
    if (!consentPrompt) return;
    if (client === null) {
      setConsentPrompt(false);
      return;
    }
    if (!lookupLanded || accountEmailsOnFile === false) return;
    setConsentAskedFor(client.id);
    setConsentPrompt(false);
    enterPay();
  }, [consentPrompt, client, lookupLanded, accountEmailsOnFile, enterPay]);
  useEffect(() => {
    if (!consentPrompt) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !consentBusy) cancelConsentPrompt();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [consentPrompt, consentBusy, cancelConsentPrompt]);
  /** Not now, and Continue without after a failure: answered, nothing
   *  written, on to pay mode with no receipt. */
  const skipConsent = useCallback(() => {
    if (client !== null) setConsentAskedFor(client.id);
    setConsentPrompt(false);
    setConsentError(null);
    enterPay();
  }, [client, enterPay]);
  /**
   * Save and continue: ONE /api/client-consent write carrying the boxes
   * that differ from the record (a box left as Mindbody has it is not
   * sent, so an unticked "news and offers" can never revoke an opt-in
   * the client made elsewhere), then pay mode. Nothing changed is Not
   * now. A refusal stays in the dialog with its reason; a suppressed
   * write is honest about the flag not being set and continues.
   */
  const saveConsent = useCallback(async () => {
    if (client === null || !lookupLanded || consentBusy) return;
    const flags: {
      sendAccountEmails?: boolean;
      sendPromotionalEmails?: boolean;
    } = {};
    /* Read the box as rendered: with no email on file it is off. */
    const accountTicked = consentAccount && Boolean(clientLookup.email);
    if (accountTicked !== (clientLookup.sendAccountEmails === true)) {
      flags.sendAccountEmails = accountTicked;
    }
    if (consentPromo !== (clientLookup.sendPromotionalEmails === true)) {
      flags.sendPromotionalEmails = consentPromo;
    }
    if (Object.keys(flags).length === 0) {
      skipConsent();
      return;
    }
    const clientId = client.id;
    setConsentBusy(true);
    setConsentError(null);
    try {
      const res = await fetch("/api/client-consent", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ clientId, ...flags }),
      });
      let body: any = null;
      try {
        body = await res.json();
      } catch {
        /* handled by the status below */
      }
      if (body?.staffSessionEnded === true || body?.reason === "staff") {
        /* T50: the sign-in gate is coming back over this; the opt-in
         * is simply not saved, and the question stands for next time. */
        onStaffSessionEnded?.();
        setConsentPrompt(false);
        return;
      }
      if (!res.ok || body?.ok !== true) {
        throw new Error(body?.error ?? `HTTP ${res.status}`);
      }
      if (body?.suppressed) {
        setConsentSuppressed({ clientId, mode: String(body.suppressed) });
      } else {
        setConsentSuppressed(null);
        /* The record now says what was saved; the toggle reads it from
         * here, and the post-sale refetch re-reads it from Mindbody. */
        setCardLookup((prev) =>
          prev && prev.clientId === clientId
            ? {
                ...prev,
                sendAccountEmails:
                  flags.sendAccountEmails ?? prev.sendAccountEmails,
                sendPromotionalEmails:
                  flags.sendPromotionalEmails ?? prev.sendPromotionalEmails,
              }
            : prev,
        );
      }
      setConsentAskedFor(clientId);
      setConsentPrompt(false);
      enterPay();
    } catch (e) {
      setConsentError(e instanceof Error ? e.message : String(e));
    } finally {
      setConsentBusy(false);
    }
  }, [
    client,
    lookupLanded,
    clientLookup,
    consentBusy,
    consentAccount,
    consentPromo,
    skipConsent,
    enterPay,
    onStaffSessionEnded,
  ]);
  /** T53: what the pay surface may do about a receipt, from the same
   *  record the gate read. The reason is the toggle's own words. */
  const receipt: ReceiptState =
    client === null
      ? {
          email: null,
          why: walkIn
            ? "No client to email on a walk-in sale"
            : "Attach a client to email a receipt",
        }
      : !lookupLanded
        ? { email: null, why: "Reading their email settings" }
        : clientLookup.error
          ? { email: clientLookup.email, why: "Could not read their email settings" }
          : !clientLookup.email
            ? { email: null, why: "No email on file" }
            : clientLookup.sendAccountEmails !== true
              ? {
                  email: clientLookup.email,
                  why:
                    consentSuppressed?.clientId === client.id
                      ? `Opt-in not saved (${consentSuppressed.mode})`
                      : "Not opted in to account emails",
                }
              : { email: clientLookup.email, why: null };
  const [hiddenBelow, setHiddenBelow] = useState(0);
  const measureLines = useCallback(() => {
    const el = linesRef.current;
    if (!el) {
      setHiddenBelow(0);
      return;
    }
    const visibleBottom = el.scrollTop + el.clientHeight;
    let n = 0;
    for (const child of Array.from(el.children)) {
      const row = child as HTMLElement;
      if (row.offsetTop + row.offsetHeight > visibleBottom + 6) n += 1;
    }
    setHiddenBelow(n);
  }, []);
  useEffect(() => {
    measureLines();
    window.addEventListener("resize", measureLines);
    /* T39.4: the lines box is no longer a fixed vh cap but whatever the
       column leaves it, which moves when the totals area changes shape
       (estimate to server rows, a stop appearing). A ResizeObserver on
       the box itself catches every one of those without listing them;
       the cart dependency stays for the row count changing inside an
       unchanged box. T82: no row reveals anything any more, so the
       selection is no longer a dependency. */
    const el = linesRef.current;
    const ro =
      el && typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => measureLines())
        : null;
    if (el && ro) ro.observe(el);
    return () => {
      window.removeEventListener("resize", measureLines);
      ro?.disconnect();
    };
  }, [cart, open, measureLines]);

  const cartCount = itemCountOf(cart);
  /**
   * T39.5: the shelf's Pay, the cart column's foot since T85. Since T82
   * the button's face is the word alone and the amount is in its title,
   * where it is still the SERVER's grandTotal and nothing else: while
   * T38's estimate is on the ticket there is no figure to give, because
   * a number on the one button that moves money must never be the
   * browser's. `payWhy` is the reason it is disabled, or
   * null; it is the button's title, so a greyed Pay says why when asked.
   * Pay enters pay mode (T39.6); the charge itself is the panel's, in
   * the payment column's foot.
   */
  /**
   * T95: the ticket's two halves. A gift card is not a cart item, so the
   * gift lines are held out of everything that talks to /sale (the
   * pricing loop, the cart's own total) and carried separately; the
   * ticket still reads as one ticket, exactly as T90's several carts do.
   *
   * `giftCardsTotal` is the sum of the products' own SalePrices. It is
   * not a browser estimate of a Mindbody figure: a gift card has no tax
   * and no cart to price, its price IS the live product's price, and
   * /api/checkout re-reads that product and rehearses the purchase with
   * `Test: true` before a cent moves, which is where a drifted price
   * surfaces.
   */
  const giftCardLines = cart.filter(isGiftCardLine);
  const saleLines = cart.filter((line) => !isOffCartLine(line));
  /* T256: account credit, untaxed, the amount typed. T259: what it
   * CHARGES, which is nothing for a credit given at no charge. */
  const creditLines = cart.filter(isCreditLine);
  const creditTotal = creditCharged(cart);
  const freeCreditArm = armedNoCharge(cart, client?.id ?? null);
  const giftCardsTotal = roundToCents(
    giftCardLines.reduce((n, l) => n + l.item.price * l.quantity, 0),
  );
  /* T102: the ticket's discount, divided the way it is charged. The
   * cards' share comes off their own payments (the cart's share is
   * priced by Mindbody and shows as its DiscountTotal), so the ticket's
   * total is the priced cart plus the cards LESS what came off them. */
  const ticketParts = ticketDiscountParts(cart, armedDiscount?.discount ?? null);
  const giftDiscountOff = roundToCents(ticketParts.giftCents / 100);
  const giftCardsCharged = roundToCents(giftCardsTotal - giftDiscountOff);

  /* ---------------- T201: the customer display's ticket ---------------
   * The live mirror (D3, Pete: "Live"): every time a FRESH price answer
   * lands, the ticket as it now stands goes to the display. The hook
   * owns the traffic rules -- nothing sent without a connected display,
   * one present in flight, latest wins, and a display that is busy with
   * a waiver or a sign-up is skipped in silence.
   *
   * The dependency is the priced answer and the cart, so a cart tap
   * mirrors once the price settles rather than on every tap: the figures
   * on a student's screen are Mindbody's, and a ticket that showed lines
   * from this tap beside a total from the last one would be worse than
   * one that waits. */
  /* T241: the mirror's stream carries the student's picks; the payment
   * panel's `useTenderPick` is where they land. */
  const pickInbox = useRef<((value: unknown) => void) | null>(null);
  const mirror = useDisplayMirror(props.open, {
    onPick: (value) => pickInbox.current?.(value),
  });
  /** T205/T206: whether there is a screen to sign on, LIVE. It was read
   *  once from /api/config when the overlay opened, so a display that
   *  reconnected (or was paired) while the sale was open still read as
   *  gone and the membership dialog said "The customer screen is not
   *  connected." over a green header mark. The mirror hook already
   *  holds the header's own answer: the events stream plus a 30 second
   *  poll, and since T206 a stream teardown as well. */
  const displayConnected = mirror.connected;

  /**
   * T203: whether the studio asks the customer to approve each sale
   * (`customer_confirms_sale`, /api/config). Read when the sale screen
   * opens, so a teacher who sells all morning is reading the setting as
   * it stands rather than as it was when the app booted. It decides what
   * the payment panel DRAWS; /api/checkout reads the setting itself on
   * every charge, so this copy being stale can cost a teacher a refusal
   * and can never cost a student an unapproved charge.
   */
  const [confirmsSale, setConfirmsSale] = useState(false);
  /** T205: the membership rule, and whether there is a screen to collect
   *  a signature on. Read from the same /api/config answer, and for the
   *  same reason: this copy decides what the contract dialog DRAWS, and
   *  /api/purchase-contract reads the setting itself on every purchase,
   *  so a stale copy can cost a teacher a refusal and can never cost a
   *  student an unsigned membership. The rule DEFAULTS ON here too, so a
   *  config answer that never arrives lands on the safe side. */
  const [contractSignature, setContractSignature] = useState(true);
  useEffect(() => {
    if (!props.open) return;
    let stopped = false;
    fetch("/api/config")
      .then((r) => (r.ok ? r.json() : null))
      .then((body) => {
        if (stopped || !body) return;
        setConfirmsSale(body.customerConfirmsSale === true);
        notePinsRequired(body.teacherPinsRequired);
        setContractSignature(body.contractRequiresSignature !== false);
      })
      .catch(() => undefined);
    return () => {
      stopped = true;
    };
  }, [props.open]);
  /** T240: the tender on the ticket in the customer screen's words, as
   *  the payment panel last reported it, so the live mirror names how
   *  the student is paying once a tender is on. */
  const [liveTenders, setLiveTenders] = useState<TicketTender[] | null>(
    null,
  );
  /** T241: and the ways to pay the student may switch to. */
  const [liveChoices, setLiveChoices] = useState<TenderOffer[] | null>(null);
  /** T289: the card reader declined the card, for the live mirror. */
  const [liveReaderNote, setLiveReaderNote] = useState<"waiting" | "declined" | null>(null);
  const livePayload =
    /* T259: a credit given at no charge presents nothing on the customer
       screen, like "Check in free (comp)": nothing is charged to them. */
    cart.length === 0 || freeCreditArm !== null
      ? null
      : displayTicketPayload({
          mode: "live",
          cart,
          priced,
          pricing,
          clientName: client?.name ?? null,
          giftCardsCharged,
          giftDiscountOff,
          tenders: liveTenders,
          choices: liveChoices,
          readerNote: liveReaderNote,
        });
  const liveKey = livePayload === null ? "" : JSON.stringify(livePayload);
  const liveClientId = client?.id ?? "";
  const mirrorLive = mirror.live;
  useEffect(() => {
    /* A closed sale screen shows nothing: the overlay going away is the
     * teacher moving on, and the last ticket must not outlive it. */
    if (!props.open) {
      mirrorLive(null);
      return;
    }
    mirrorLive(
      liveKey === "" ? null : (JSON.parse(liveKey) as TicketPayload),
      liveClientId,
    );
  }, [liveKey, liveClientId, props.open, mirrorLive]);

  /** T201: the summary, built by the payment panel at the tap (the cart
   *  is cleared in the same commit as the sale lands) and sent here. */
  const onDisplaySummary = useCallback(
    (payload: TicketPayload) => mirror.summary(payload),
    [mirror],
  );

  const payWhy: string | null = charging
    ? "Charging..."
    : cart.length === 0
      ? "Nothing rung up yet"
      /* T92: belt and braces. The pass-owner modal means this state
         should be unreachable, and the server refuses it besides; a Pay
         that could ever be tapped on it says why rather than sending a
         pass to the house client. */
      : client === null && cart.some((l) => isPassItem(l.item) && !l.forClient)
        ? "A pass on a walk-in sale needs a client"
        : /* T256: credit goes on a real client's account. */
          creditLines.length > 0 &&
            (client === null ||
              (cardLookup?.clientId === client.id && cardLookup.houseClient === true))
          ? "Account credit needs the client it is for attached"
        : /* T95: a ticket of gift cards alone has no cart to price. Their
             price is the live product's, and /api/checkout re-reads it and
             rehearses each purchase before a cent moves, so there is no
             server total to wait for here. */
          saleLines.length === 0
          ? null
          : pricing
        ? "Pricing with Mindbody..."
        : priceError
          ? "Pricing failed; nothing to pay against"
          : priced === null
            ? "No total yet"
            : priced.suppressed
              ? "Suppressed: Mindbody did not price this cart"
              : priced.disagrees
                ? "Totals disagree; do not charge"
                : priced.needsClient
                  ? "No house client for an anonymous sale; attach a client"
                  : priced.grandTotal === null
                    ? "No total yet"
                    : null;
  const payAmount =
    payWhy === null
      ? roundToCents((priced?.grandTotal ?? 0) + giftCardsCharged + creditTotal)
      : null;
  /** T51: whether Pay asks first. Nobody attached and no walk-in
   *  declared is the one case; with the flag set (the header's Walk-in
   *  button, or the dialog's own Continue) Pay goes straight through. */
  const payNeedsWalkInConfirm = client === null && !walkIn;
  /**
   * T85: the shelf Pay's whole handler, in one place because the nav
   * bar's Pay item taps it too. Both gates belong to the tap, not to the
   * button: T51's walk-in dialog and T53's opt-in ask before pay mode
   * opens, whichever control was tapped.
   */
  const payTap = useCallback(() => {
    if (payWhy !== null) return;
    if (payNeedsWalkInConfirm) {
      setWalkInPrompt(true);
      return;
    }
    if (payNeedsConsent) {
      openConsentPrompt();
      return;
    }
    enterPay();
  }, [
    payWhy,
    payNeedsWalkInConfirm,
    payNeedsConsent,
    openConsentPrompt,
    enterPay,
  ]);
  /* T85: what the nav bar needs, reported up. An effect after paint is
   * exactly what the T39.6 portal existed to avoid for the CHARGE
   * button, and it stays avoided: the charge is gated by `chargeable`
   * inside the render that computed it, in the payment column's foot.
   * This reports the nav item's enabled state and the tap it delegates
   * to, neither of which can move money by itself. */
  useEffect(() => {
    onNavState({
      payWhy,
      charging,
      payTap,
      holdWhy: payHeld ? "Write the gift card id on the card first" : null,
      closeWhy: leaveHold?.why ?? null,
    });
  }, [onNavState, payWhy, charging, payTap, payHeld, leaveHold]);

  if (!open) return null;

  const onFavorites = activeCat === FAVORITES_LABEL;
  const onPasses = activeCat === PASSES_SECTION;
  const onRetail = activeCat === RETAIL_SECTION;
  /** T76: the chosen retail child and its items; the General | Teacher
   *  sub-tabs render only when a TEACHER item is among them. */
  const retailChild =
    onRetail && activeChild !== null
      ? (retailCategories.find((c) => c.label === activeChild) ?? null)
      : null;
  const retailChildItems =
    catalog && retailChild ? categoryShelf(catalog, retailChild) : [];
  const teacherTabs = retailChildItems.some(isTeacherItem);
  /** What the grid shows, as blocks. Favorites is the starred items
   *  (bundles render after them); Passes is its children under kickers
   *  or one child alone (passSections); Retail is its categories under
   *  kickers or one category alone, filtered by the sub-tab when it has
   *  one; Rentals is its category. */
  const shelfSections: ShelfSection[] = onFavorites
    ? [{ label: null, items: starredItems, contracts: [] }]
    : onPasses && catalog
      ? passSections(catalog, passesShelf, passKids, activeChild)
      : onRetail && catalog
        ? retailChild
          ? [
              {
                label: null,
                /* T95: the Gift cards child's shelf is the one fixed
                   cell; there is no catalog item behind it. */
                giftCard: retailChild.label === GIFT_CARDS_LABEL,
                accountCredit: retailChild.label === ACCOUNT_CREDIT_LABEL,
                /* T100 review: the Gift cards child carries NO catalog
                   items. It is not a Mindbody category, so it holds no
                   category ids, and `categoryShelf` reads an empty id
                   list as "the passes filed under nothing": the block
                   drew every uncategorised pass above its one cell, so
                   "Drop In $28.00" sat under the Gift cards heading. */
                items:
                  retailChild.label === GIFT_CARDS_LABEL ||
                  retailChild.label === ACCOUNT_CREDIT_LABEL
                    ? []
                    : teacherTabs
                      ? retailChildItems.filter(
                          (i) => isTeacherItem(i) === (retailTab === "teacher"),
                        )
                      : retailChildItems,
                contracts: [],
              },
            ]
          : retailCategories.map((c) => ({
              label: c.label,
              giftCard: c.label === GIFT_CARDS_LABEL,
              accountCredit: c.label === ACCOUNT_CREDIT_LABEL,
              /* T100 review: see above; the Gift cards block is its cell
                 and nothing else, in the parent view too. */
              items:
                c.label === GIFT_CARDS_LABEL || c.label === ACCOUNT_CREDIT_LABEL
                  ? []
                  : categoryShelf(catalog, c),
              contracts: [],
            }))
        : activeCat === RENTALS_SECTION && catalog && rentalsCategory
          ? [
              {
                label: null,
                items: categoryShelf(catalog, rentalsCategory),
                contracts: [],
              },
            ]
          : [];
  const shelfEmpty =
    shelfSections.every(
      (section) =>
        section.items.length === 0 &&
        section.contracts.length === 0 &&
        /* T95: a Gift cards block is never empty; its cell is fixed. */
        section.giftCard !== true &&
        section.accountCredit !== true,
    ) &&
    (!onFavorites || resolvedBundles.length === 0);

  /** T74: one shelf card, shared by every section of the grid. The
   *  markup is exactly the card the grid always drew; only its home
   *  moved, so a sectioned Passes shelf and a plain one draw the same
   *  thing. */
  /**
   * T101's stepper, at a cell's lower right whenever the ticket holds
   * that line: minus, the typeable quantity, plus, with the minus drawn
   * as the remove at quantity one. T104 lifts it out of `shelfCard` so
   * every cell in the grid carries the SAME control, gift cards included
   * (Pete: "the individual gift card types should be in the grid"; a cell
   * that behaved differently from the cell beside it is the bug).
   *
   * `key` is the CART key the controls act on and `name` is what the
   * labels say. Still SIBLINGS of the add button, never inside it: nested
   * buttons are invalid HTML and double-fire, and they still stop
   * propagation, so the card's body adds one and the strip is the only
   * way DOWN.
   *
   * T104 (Pete: "the -/amt/+ buttons are in the wrong spot on individual
   * item boxes. they shoujld be in the box, not outside it, in line with
   * and to the right of the price"): it is positioned INSIDE the cell's
   * border now, on the price's own line, which is CSS (.shelf-qty is
   * absolute in .shelf-cell) rather than a change of markup, because the
   * controls may not move inside the button.
   */
  const shelfStepper = (key: string, name: string, count: number) => (
    <div className="shelf-qty">
      <button
        className={count <= 1 ? "shelf-qty-btn shelf-qty-x" : "shelf-qty-btn"}
        disabled={charging}
        aria-label={
          count <= 1 ? `Remove ${name} from the sale` : `One fewer ${name}`
        }
        title={count <= 1 ? `Remove ${name}` : `One fewer ${name}`}
        onClick={(e) => {
          e.stopPropagation();
          if (count <= 1) removeLine(key);
          else bumpQuantity(key, -1);
        }}
      >
        {count <= 1 ? <CloseIcon /> : <MinusIcon />}
      </button>
      {/* T101: the number is a CONTROL, on the same surface and border as
          the squares beside it, so it is obvious it can be tapped; it
          opens the quantity pad. */}
      <button
        className="shelf-qty-n"
        disabled={charging}
        aria-live="polite"
        aria-label={`Quantity of ${name}, tap to type it`}
        title="Tap to type a quantity"
        onClick={(e) => {
          e.stopPropagation();
          setQtyPad({ key, name, entry: "" });
        }}
      >
        {count}
      </button>
      <button
        className="shelf-qty-btn"
        disabled={count >= MAX_LINE_QUANTITY || charging}
        aria-label={`One more ${name}`}
        title={`One more ${name}`}
        onClick={(e) => {
          e.stopPropagation();
          bumpQuantity(key, 1);
        }}
      >
        <PlusIcon />
      </button>
    </div>
  );

  const shelfCard = (item: ShelfItem) => {
    const starred = favSet.has(itemKey(item.type, item.id));
    /* T101: the CART's key, which is not the catalog's. T90 gave a line
       its recipient ("Product-9001:self", "Product-9001:100041277") and
       this card kept reading the bare "Product-9001", so `count` had been
       zero for every card since: no count badge, and no T82 strip to
       adjust. A shelf tap bumps the SELF line (T90's rule, addItem), so
       this card is about that line and its controls act on it. */
    const key = cartKey(item, null);
    const count = inCart.get(key) ?? 0;
    /* T221: Mindbody refuses this pass for the attached client. The tile
     * stays on the shelf, greyed with the reason, and a tap opens the
     * same notice a refused line does (another client, Override, gift
     * card) instead of putting it on the ticket. A line already there,
     * or one an override puts back, is not touched. */
    const unavailable =
      item.type === "Service" &&
      client !== null &&
      availability?.clientId === client.id
        ? (availability.unavailable.get(String(item.id)) ?? null)
        : null;
    return (
      <div
        className={count > 0 ? "shelf-cell has-qty" : "shelf-cell"}
        key={`${item.type}-${item.id}`}
      >
        <button
          className={
            unavailable !== null && count === 0
              ? "shelf-item unavailable"
              : count > 0
                ? "shelf-item in-cart"
                : "shelf-item"
          }
          onClick={() =>
            unavailable !== null && count === 0
              ? showUnavailable(item, unavailable)
              : addItem(item)
          }
          aria-label={
            unavailable !== null && count === 0
              ? `${item.name} is unavailable for this client: ${unavailable}`
              : `Add ${item.name}, ${money(item.price)}`
          }
        >
          <span className="shelf-name">{item.name}</span>
          {unavailable !== null && count === 0 ? (
            <span className="shelf-unavailable">
              <span className="shelf-unavailable-tag">Unavailable</span>
              <span className="shelf-unavailable-why">{unavailable}</span>
            </span>
          ) : null}
          <span className="shelf-foot">
            <span className="shelf-price">
              <span className="shelf-amt">
                {money(item.price)}
              </span>
              {item.taxExempt ? (
                <span className="shelf-notax"> no tax</span>
              ) : null}
              {/* A package's shelf price is a local
                  component-sum estimate (the API gives a
                  package no price of its own); the cart
                  total is Mindbody's, as always. */}
              {item.type === "Package" ? (
                /* "est." because this number is OUR
                   component-sum guess, not a Mindbody
                   price; the cart total is Mindbody's. */
                <span className="shelf-bundle-mark">
                  {" "}
                  package, est.
                </span>
              ) : null}
            </span>
            {/* T39.3 put the count here, reading "x2", so a teacher
                could see a double tap landed without looking at the
                ticket. T101 moved the quantity into the stepper, which
                sits in this very corner and carries the same number
                between its minus and its plus: two copies of one figure
                on one card, one of them tappable and one not, is the sort
                of thing that gets reported as a bug. The card still says
                it is in the cart, in its 2px accent border. T104: the
                gift card cells carry the stepper too, so the badge has no
                user left at all. */}
          </span>
        </button>
        {count > 0 ? shelfStepper(key, item.name, count) : null}
        {/* Its own tap target beside (not inside) the add
            button: nested buttons are invalid HTML and
            double-fire. stopPropagation belt-and-braces. */}
        <button
          className={starred ? "shelf-star on" : "shelf-star"}
          aria-pressed={starred}
          aria-label={
            starred
              ? `Unstar ${item.name}`
              : `Star ${item.name} as a favorite`
          }
          title={starred ? "Unstar" : "Star"}
          onClick={(e) => {
            e.stopPropagation();
            toggleFavorite(item);
          }}
        >
          <StarIcon />
        </button>
      </div>
    );
  };

  /** T30: a contract is NOT a cart item; tapping its card opens the
   *  dedicated purchase dialog instead of ringing anything up. The card
   *  shows the recurring amount, the honest headline of an autopay.
   *  Since T76 it renders inside any Passes block (the Memberships
   *  child, or its kicker in the All view). */
  const contractCard = (c: ContractInfo) => (
    <button
      key={`contract-${c.id}`}
      className="shelf-item shelf-contract"
      onClick={() => setContractDialog(c)}
      aria-label={`Start the ${c.name} membership`}
    >
      <span className="shelf-name">
        {c.name}
        <span className="shelf-bundle-mark"> membership</span>
      </span>
      <span className="shelf-foot">
        <span className="shelf-price">
          {c.autopayEnabled &&
          c.recurringPaymentTotal !== null &&
          c.recurringPaymentTotal > 0 ? (
            <>
              <span className="shelf-amt">
                {money(c.recurringPaymentTotal)}
              </span>
              {/* T104 review: the tail is an ELEMENT, not a bare text
                  node. `.shelf-price` became a flex row that does not
                  wrap, and an anonymous flex item cannot take
                  `text-overflow`, so "each time the included pass runs
                  out or expires" (frequencyPhrase's longest branch) was
                  cut off mid-word at the cell's edge with nothing to say
                  so: 385px of text in 171px of room. In the tail's own
                  span it ellipsizes like every other tail, with the whole
                  of it on the span's title. */}
              <span className="shelf-bundle-mark" title={frequencyPhrase(c)}>
                {frequencyPhrase(c)}
              </span>
            </>
          ) : c.firstPaymentTotal !== null ? (
            <span className="shelf-amt">{money(c.firstPaymentTotal)}</span>
          ) : (
            ""
          )}
        </span>
      </span>
    </button>
  );


  /**
   * T95, amended by T96: what the amount box has typed, in cents, and
   * what it resolves to.
   *
   * The FIXED products sell at their own two figures, from their own
   * cells in the grid (T104). The PAD is free whenever the site has an
   * editable product: Mindbody prices that one from the amount paid, so
   * any figure between the two constants sells through it.
   *
   * A typed amount that IS a fixed product's value resolves to THAT
   * product, deliberately: typing $50.00 and tapping the $50.00 cell have
   * to be the same sale, and a studio that configured a fixed product for
   * an amount meant that product to be the one sold at it. T96 review:
   * only while that product's price IS its value, though, because a typed
   * figure has to be the figure charged; see giftPresetMatch below.
   * Everything else goes to the editable product. T107 removed the pad's
   * chips and changed none of this: the resolution is money and
   * reporting, not decoration, so it survived the chips it used to light.
   */
  const giftEntryCents = giftSell === null ? 0 : Number(giftSell.entry || "0");
  /** The fixed products: what the grid draws a cell for (T104), and what
   *  a typed figure can resolve to. The editable one has no amount of its
   *  own, so it is never one of them. */
  const giftPresets = giftProducts.filter((p) => !p.editable);
  const giftEditableProduct = editableGiftCard(giftProducts);
  const giftTypedPreset = giftPresets.find(
    (p) => Math.round(p.cardValue * 100) === giftEntryCents,
  );
  /**
   * T96 review: a TYPED figure is charged as typed, or it is not the sale
   * the teacher asked for. A fixed product whose price differs from its
   * value would charge the price: type $50.00 at a site whose $50.00 card
   * costs $45.00 and the customer pays $45.00 for a card they asked to
   * load with $50.00. So a typed amount resolves to a preset only when
   * that product's price IS its value to the cent; otherwise it goes to
   * the editable product, which charges exactly what was typed. Tapping
   * the chip still sells that product at its own price, because the chip
   * says both figures and the tap chose it.
   *
   * Where the site has NO editable product there is nowhere else for the
   * figure to go, so T95's behaviour stands unchanged: the preset
   * resolves and the line under the chips names both figures before Done
   * is tapped.
   */
  const giftPresetMatch =
    giftTypedPreset !== undefined &&
    (Math.round(giftTypedPreset.salePrice * 100) ===
      Math.round(giftTypedPreset.cardValue * 100) ||
      giftEditableProduct === null)
      ? giftTypedPreset
      : undefined;
  const giftCustomOk =
    giftEditableProduct !== null &&
    giftEntryCents >= MIN_GIFT_CARD_AMOUNT * 100 &&
    giftEntryCents <= MAX_GIFT_CARD_AMOUNT * 100;
  /** What Done would put on the ticket, or null when nothing can be. */
  const giftResolved: { product: GiftCardProduct; amount?: number } | null =
    giftPresetMatch !== undefined
      ? { product: giftPresetMatch }
      : giftCustomOk
        ? {
            product: giftEditableProduct as GiftCardProduct,
            amount: giftEntryCents / 100,
          }
        : null;
  /**
   * The live list of the site's set amounts: "$25.00, $50.00, $100.00".
   *
   * T107 removed the chips and KEPT this line. With no chips the pad no
   * longer shows what the site sells anywhere, and a teacher who reaches
   * this state (a site with no editable product, so only T100's offer can
   * open the pad at all) has a figure the studio has no product for and
   * no other way to learn which figures it does have: the cells that
   * would say so are behind the modal. So the amounts stay in words, and
   * they are said at an empty entry too, where "Tap an amount" used to
   * point at the chips.
   */
  const giftAmountList = giftPresets.map((p) => money(p.cardValue)).join(", ");
  /** The one effect line, in words. Since T107 it is the ONLY thing that
   *  says what Done would do, or why it will not. */
  const giftNote = (): string => {
    if (giftEntryCents === 0) {
      return giftEditableProduct !== null
        ? "Type any amount on the pad."
        : `Mindbody sells gift cards in set amounts here: ${giftAmountList}.`;
    }
    if (giftPresetMatch !== undefined) {
      return giftPresetMatch.salePrice === giftPresetMatch.cardValue
        ? `A ${money(giftPresetMatch.cardValue)} gift card. Done puts it on the ticket.`
        : `A ${money(giftPresetMatch.cardValue)} gift card, ${money(giftPresetMatch.salePrice)} to buy. Done puts it on the ticket.`;
    }
    if (giftEditableProduct === null) {
      return `Mindbody sells gift cards in set amounts here: ${giftAmountList}.`;
    }
    if (giftEntryCents < MIN_GIFT_CARD_AMOUNT * 100) {
      return `The smallest gift card this app sells is ${money(MIN_GIFT_CARD_AMOUNT)}.`;
    }
    if (giftEntryCents > MAX_GIFT_CARD_AMOUNT * 100) {
      return `The largest gift card this app sells is ${money(MAX_GIFT_CARD_AMOUNT)}.`;
    }
    return `A ${money(giftEntryCents / 100)} gift card. Done puts it on the ticket.`;
  };
  /** The T82 keypad's tap: digits append, `back` removes one, and the
   *  entry is capped so a stuck finger cannot build a nonsense figure. */
  const giftSellTap = (key: string) => {
    setGiftSell((g) => {
      if (g === null) return g;
      /* T101: `...g` matters. The box's state carries more than the
         entry (T100's kept note), and a backspace that returned a bare
         { entry } threw the rest of it away on the first delete. */
      if (key === "back") return { ...g, entry: g.entry.slice(0, -1) };
      const next = (g.entry + key).replace(/^0+(?=\d)/, "");
      return next.length > 7 ? g : { ...g, entry: next };
    });
  };
  /**
   * T101: the quantity pad's figure and its refusal, in words.
   *
   * The entry is digits only, so a fraction, a negative and a letter
   * cannot be typed; the test is still written out, because the refusal
   * has to hold for whatever reaches it, and the same range is enforced
   * again server-side. An empty entry is not a quantity either: Done is
   * off until a figure is typed, and the box shows what the line holds
   * now so nothing is guessed at.
   */
  const qtyEntry = qtyPad?.entry ?? "";
  const qtyHeld =
    qtyPad === null ? null : (cart.find((l) => l.key === qtyPad.key)?.quantity ?? null);
  const qtyValue = /^\d+$/.test(qtyEntry) ? Number(qtyEntry) : null;
  const qtyOk =
    qtyValue !== null &&
    Number.isInteger(qtyValue) &&
    qtyValue >= 1 &&
    qtyValue <= MAX_LINE_QUANTITY;
  const qtyNote = (): string => {
    if (qtyEntry === "") {
      return `Type a quantity, 1 to ${MAX_LINE_QUANTITY}.`;
    }
    if (qtyValue === null || !Number.isInteger(qtyValue)) {
      return `A quantity is a whole number, 1 to ${MAX_LINE_QUANTITY}.`;
    }
    if (qtyValue < 1) {
      return "A line on the ticket needs at least one. Remove the line instead.";
    }
    if (qtyValue > MAX_LINE_QUANTITY) {
      return `The most of one line this app rings up is ${MAX_LINE_QUANTITY}.`;
    }
    return `${qtyValue} on the ticket. Done sets it.`;
  };
  /** The T82 keypad's tap, counting in whole units rather than cents:
   *  digits append, `back` removes one, and three digits is the cap, one
   *  more than the maximum has, so the refusal above is reachable by
   *  typing rather than hidden behind a key that will not respond. */
  const qtyTap = (key: string) => {
    setQtyPad((q) => {
      if (q === null) return q;
      if (key === "back") return { ...q, entry: q.entry.slice(0, -1) };
      const next = (q.entry + key).replace(/^0+(?=\d)/, "");
      return next.length > 3 ? q : { ...q, entry: next };
    });
  };

  /**
   * T104, Pete: "the gift card UX is wrong. the individual gift card
   * types should be in the grid, not in a pop up modal. there is no need
   * for the modal."
   *
   * So the Gift cards shelf is one cell PER PRODUCT, tapped to ring up
   * that card exactly as a pass or a shirt is rung up, carrying
   * everything a shelf cell carries: the T101 stepper at its lower right
   * once the ticket holds it, the body adding one, the minus becoming the
   * remove at quantity one, and the typeable quantity. The products are
   * the ones /api/gift-cards serves, which is the studio's list minus
   * whatever T97's hide list turns off (server-side, so a hidden card is
   * absent here and refused by /api/checkout as well), cheapest first as
   * that route sorts them.
   *
   * The cell is named by the product (T101's `giftCardName`, the studio's
   * own Description) over the card's VALUE, in the shelf cell's own
   * idiom: a name at the top left, the figure at the foot. A card priced
   * differently from its value says both, as the chip it replaces did.
   * There is no star: the shared favorites validator admits Product,
   * Service and Package only (T95), and widening it is its own change.
   */
  const giftProductCell = (product: GiftCardProduct) => {
    const item = giftCardItem(product);
    const key = giftCardKey(item);
    const count = inCart.get(key) ?? 0;
    /* The spoken name, for the labels: the studio's own, or T101's
       fallback to the amount. */
    const name = giftCardName(product);
    /* What the cell READS. A product the studio gave no description falls
       back to "Gift card" rather than T101's "$50.00 gift card", because
       the amount is already the line under it and printing it twice on
       one cell is the very thing this ticket removes from the row.
       T104 review: the same helper the pad's chips read, so one product
       cannot be called two things on two surfaces. */
    const title = giftCardTitle(product);
    /* T107: null unless the studio's name ends in "Gift Card". */
    const nameLead = giftCardNameLead(title);
    return (
      <div
        className={count > 0 ? "shelf-cell has-qty" : "shelf-cell"}
        key={`giftcard-${product.id}`}
      >
        <button
          className={
            count > 0
              ? "shelf-item shelf-gift in-cart"
              : "shelf-item shelf-gift"
          }
          onClick={() => addGiftCard(product)}
          aria-label={
            title === GIFT_CARD_TITLE
              ? `Add a ${money(product.cardValue)} gift card`
              : `Add a ${money(product.cardValue)} gift card, ${title}`
          }
          title={title}
        >
          {/* A studio name can be long, so it wraps to two lines and then
              ellipsizes, exactly as T101's chip did, with the whole of it
              on the title. The cell never grows past its neighbours.
              T107: a name ENDING in "Gift Card" breaks before those two
              words instead, and the second line carries the gift glyph in
              place of them (Pete: "replace 'Gift Card' with the gift
              icon"), so every cell breaks in the same place. The lead
              takes the first line and ellipsizes there rather than
              wrapping, which is what keeps the box two lines tall: the
              cell's height and the grid's rhythm were measured in T104
              and a third line would move both. The whole name is on the
              title and on the aria-label either way, so the glyph costs
              a screen reader nothing. */}
          {nameLead === null ? (
            <span className="shelf-name shelf-gift-name">{title}</span>
          ) : (
            <span className="shelf-name shelf-gift-name shelf-gift-split">
              <span className="shelf-gift-lead">{nameLead}</span>
              <span className="shelf-gift-mark">
                <GiftCardIcon />
              </span>
            </span>
          )}
          <span className="shelf-foot">
            <span className="shelf-price">
              <span className="shelf-amt">{money(product.cardValue)}</span>
              {Math.round(product.salePrice * 100) !==
              Math.round(product.cardValue * 100) ? (
                <span className="shelf-bundle-mark">
                  {` ${money(product.salePrice)} to buy`}
                </span>
              ) : null}
            </span>
          </span>
        </button>
        {/* The labels name the CELL, which is the product, exactly as a
            pass cell's do: the cell already carries the figure, and "One
            more 5 class pack" is what a teacher would say. */}
        {count > 0 ? shelfStepper(key, name, count) : null}
      </div>
    );
  };

  /**
   * T104: the custom amount, which is the one gift card cell that opens a
   * pad rather than ringing something up. That pad is NOT the modal Pete
   * removed: an amount is never typed into a text field in this app
   * (CLAUDE.md, T35), so a figure the studio has no product for needs the
   * keypad, and this is T95/T96/T101's second state unchanged, limits,
   * preset-match rule, assertions and checkout path and all. What went is
   * the LIST state the products now are.
   *
   * It carries no stepper, because it is not one line: each amount typed
   * is its own ticket line (T96's per-amount cart key), so there is no
   * single quantity for the cell to hold. The lines it makes step on the
   * ticket like any other.
   *
   * Drawn only where the site HAS an editable product, since that product
   * is the only thing that can sell a typed figure (T96): without one the
   * pad could offer nothing the cells beside it do not already, and a
   * dead control is worse than none.
   */
  const giftCustomCell = (
    <div className="shelf-cell" key="giftcard-custom">
      <button
        className="shelf-item shelf-gift"
        onClick={() => setGiftSell({ entry: "" })}
        aria-label="Custom amount gift card, type the amount on the number pad"
      >
        {/* T107, Pete: "since we are doing that, make sure the Custom
            amount one has the gift icon as well. and change 'any amount,
            on the pad' to 'Any amount'". The same glyph in the same place
            at the same size as a product cell's, so the whole gift card
            shelf reads as one family; the glyph is decorative and the
            aria-label above still says what the cell does in words.

            T111, Pete: 'change "Custom amount" to "Custom"'. The cell is
            one word and the glyph under it now; "Any amount" in the foot
            says the rest, and the aria-label is untouched, since a screen
            reader gets no help from a glyph. */}
        <span className="shelf-name shelf-gift-name shelf-gift-split">
          <span className="shelf-gift-lead">Custom</span>
          <span className="shelf-gift-mark">
            <GiftCardIcon />
          </span>
        </span>
        <span className="shelf-foot">
          <span className="shelf-price">
            <span className="shelf-bundle-mark">Any amount</span>
          </span>
        </span>
      </button>
    </div>
  );

  /**
   * T256: why account credit cannot be added right now, or null. A real
   * client is needed and never the house client; a gift card, a line for
   * someone else, a discount or a promotion code cannot share the ticket
   * (the route refuses each, and says so before any Mindbody call). The
   * cell is greyed with the reason, never hidden.
   */
  const creditWhy: string | null =
    client === null
      ? "Attach the client to add credit"
      : cardLookup?.clientId === client.id && cardLookup.houseClient === true
        ? "The walk-in account holds no credit"
        : cart.some(isGiftCardLine)
          ? "Not on a ticket holding a gift card"
          : cart.some((l) => l.forClient)
            ? "Not beside a line for someone else"
            : armedDiscount !== null
              ? "Take the discount off first"
              : promoCode !== null && !promoAuto
                ? "Take the promotion code off first"
                : charging
                  ? "Charging..."
                  : null;
  const creditHeld = creditLines[0]?.item.price ?? null;
  /** The keypad's Done: the ticket's one credit line, set to this amount
   *  (a second Done replaces the figure rather than adding a line). */
  const addCredit = (cents: number) => {
    if (creditWhy !== null || cents <= 0 || cents > CREDIT_MAX_DOLLARS * 100) {
      return;
    }
    setCreditSell(null);
    setCartNotice(null);
    const item = creditItem(cents / 100);
    setCart((lines) =>
      lines.some(isCreditLine)
        ? lines.map((l) => (isCreditLine(l) ? { ...l, item, quantity: 1 } : l))
        : [...lines, { key: CREDIT_LINE_KEY, item, quantity: 1 }],
    );
  };
  const creditEntryCents =
    creditSell === null ? 0 : Number(creditSell.entry || "0");
  const creditOk =
    creditEntryCents > 0 && creditEntryCents <= CREDIT_MAX_DOLLARS * 100;
  /**
   * T259: "Give at no charge" is offered only for a client this screen
   * KNOWS is a real one (the lookup answered and it is not the walk-in
   * account; the house client gets no option at all), and greyed with
   * the reason when the ticket holds anything else, nothing is typed, or
   * the figure is over the slip-of-the-keypad cap.
   */
  const freeOffered =
    client !== null &&
    cardLookup !== null &&
    cardLookup.clientId === client.id &&
    !cardLookup.loading &&
    cardLookup.houseClient === false;
  const freeWhy: string | null =
    creditWhy !== null
      ? creditWhy
      : cart.some((l) => !isCreditLine(l))
        ? "Credit at no charge stands alone. Take the other lines off first."
        : creditEntryCents <= 0
          ? "Type the amount first"
          : creditEntryCents > NO_CHARGE_MAX_USD * 100
            ? noChargeCapSentence()
            : null;
  /** The pad matched the teacher's PIN with a reason: the ticket's one
   *  line becomes the no-charge credit for THIS amount and THIS client. */
  const armFree = (armed: WaiverOverrideArmed) => {
    const cents = freeAsk;
    setFreeAsk(null);
    if (cents === null || client === null || cents <= 0) return;
    if (cents > NO_CHARGE_MAX_USD * 100 || cart.some((l) => !isCreditLine(l))) return;
    setCreditSell(null);
    setCartNotice(null);
    const item = creditItem(cents / 100, {
      clientId: client.id,
      cents,
      token: armed.token,
      reason: armed.reason,
      teacherName: armed.teacher.name,
    });
    setCart([{ key: CREDIT_LINE_KEY, item, quantity: 1 }]);
  };
  const creditNote =
    creditEntryCents === 0
      ? creditHeld !== null
        ? `On the ticket now: ${money(creditHeld)}. Type the new amount.`
        : "Type the amount to add to their account."
      : creditEntryCents > CREDIT_MAX_DOLLARS * 100
        ? `The most this app adds at once is ${money(CREDIT_MAX_DOLLARS)}.`
        : `${money(creditEntryCents / 100)} onto ${client?.name ?? "the"}${client ? "'s" : ""} account, no tax. Done puts it on the ticket.`;
  const creditTap = (key: string) => {
    setCreditSell((c) => {
      if (c === null) return c;
      if (key === "back") return { entry: c.entry.slice(0, -1) };
      const next = (c.entry + key).replace(/^0+(?=\d)/, "");
      return next.length > 7 ? c : { entry: next };
    });
  };
  const creditCell = (
    <div className="shelf-cell" key="account-credit">
      <button
        className={
          creditWhy !== null
            ? "shelf-item shelf-credit unavailable"
            : creditHeld !== null
              ? "shelf-item shelf-credit in-cart"
              : "shelf-item shelf-credit"
        }
        aria-disabled={creditWhy !== null}
        onClick={() => {
          if (creditWhy !== null) {
            setCartNotice({ text: `Account credit: ${creditWhy}.`, offers: [] });
            return;
          }
          setCreditSell({ entry: "" });
        }}
        aria-label={
          creditWhy !== null
            ? `Add account credit, unavailable: ${creditWhy}`
            : "Add account credit, type the amount on the number pad"
        }
      >
        <span className="shelf-name">Add credit</span>
        {creditWhy !== null ? (
          <span className="shelf-unavailable">
            <span className="shelf-unavailable-why">{creditWhy}</span>
          </span>
        ) : null}
        <span className="shelf-foot">
          <span className="shelf-price">
            <span className="shelf-bundle-mark">
              {creditHeld !== null ? money(creditHeld) : "Any amount"}
            </span>
          </span>
        </span>
      </button>
    </div>
  );

  /** What the totals area shows, in priority order: the amber suppression
   *  notice, the loud disagreement, a failed call, the spinner, or the
   *  server's numbers. Never a locally computed total dressed as one. */
  const totals = priced;
  const showSpinner = pricing;
  /** T38: the browser's estimate for the pricing wait. Computed only
   *  while the spinner would otherwise be the whole totals area. */
  const estimate = showSpinner
    ? estimateCart(cart, config?.studioTaxRate ?? null)
    : null;
  /** The recheck report, if it is about THIS cart (any later edit makes a
   *  new array and retires it). */
  const report =
    recheckReport !== null && recheckReport.forCart === cart
      ? recheckReport
      : null;
  /** T39.4: the tax row's label carries the rate only when the server
   *  sent one (`/api/config`'s studioTaxRate, T38); never a literal. */
  const taxLabel =
    config?.studioTaxRate != null ? `Tax ${pct(config.studioTaxRate)}` : "Tax";
  /** T51: the Walk-in button carries the same reason Pay would, since
   *  declaring a walk-in with no house client to ride declares nothing
   *  Pay can use. The server's gate is unchanged (T41). */
  const walkInWhy =
    config?.houseClient === false
      ? "No house client for an anonymous sale; attach a client"
      : null;
  /**
   * T92: the ticket's own pass lines, the ones on the attached client's
   * account rather than somebody else's. Detaching would leave them with
   * no owner, and the house client is not an owner for a pass, so the
   * detach is refused with the reason rather than silently producing a
   * ticket that cannot be paid. A retail-only cart detaches as it always
   * did, and so does a cart whose only passes are for other people: those
   * lines never depended on who is paying.
   */
  const selfPassLines = cart.filter((l) => isPassItem(l.item) && !l.forClient);
  /** T39.3: quantity per shelf card, from the cart's own keys; the
   *  stepper reads it (T101, and T104 on the gift card cells) and nothing
   *  is fetched. */
  const inCart = new Map(cart.map((l) => [l.key, l.quantity]));

  /** T104: the Gift cards block's cells, in the order /api/gift-cards
   *  serves them, with the custom amount last. */
  const giftCardCells = (
    <>
      {giftPresets.map(giftProductCell)}
      {giftEditableProduct !== null ? giftCustomCell : null}
    </>
  );

  /* T255: the item search's results, from what is loaded and nothing
   * else. Each item is searched by its name and the shelf it sits on
   * (the retail category's label, or Passes and its group, or Packages),
   * each membership by its name and "Memberships", each gift card by its
   * title and "Gift cards". Deduplicated by the catalog key, since a pass
   * can be both a pass and in a category. */
  const shelfWords = shelfQueryWords(shelfQuery);
  const searching =
    catalog !== null && shelfQuery.trim().length >= SHELF_SEARCH_MIN;
  const searchHits = ((): {
    items: ShelfItem[];
    contracts: ContractInfo[];
    gifts: GiftCardProduct[];
    giftCustom: boolean;
    credit: boolean;
    more: boolean;
  } => {
    const none = { items: [], contracts: [], gifts: [], giftCustom: false, credit: false, more: false };
    if (!searching || catalog === null) return none;
    const shelfOf = (item: ShelfItem): string => {
      if (item.type === "Package") return PACKAGES_LABEL;
      const cat =
        item.categoryId === null
          ? undefined
          : catalog.categories.find((c) =>
              c.categoryIds.includes(item.categoryId as number),
            );
      if (cat) return cat.label;
      return item.type === "Service"
        ? `${PASSES_SECTION} ${item.group ?? ""}`
        : "";
    };
    const seen = new Set<string>();
    const items: ShelfItem[] = [];
    for (const item of [
      ...catalog.passes,
      ...catalog.packages,
      ...catalog.products,
    ]) {
      const key = itemKey(item.type, item.id);
      if (seen.has(key)) continue;
      /* T76's staff twins ("TEACHER ...") only when the query asks for
       * them, so a customer's drink is not found twice. */
      if (isTeacherItem(item) && !shelfWords.includes("teacher")) continue;
      if (!shelfMatches(shelfWords, item.name, shelfOf(item))) continue;
      seen.add(key);
      items.push(item);
    }
    const contracts = catalog.contracts.filter((c) =>
      shelfMatches(shelfWords, c.name, MEMBERSHIPS_LABEL, "membership"),
    );
    const gifts = giftPresets.filter((p) =>
      shelfMatches(shelfWords, giftCardTitle(p), GIFT_CARDS_LABEL, money(p.cardValue)),
    );
    const giftCustom =
      giftEditableProduct !== null &&
      shelfMatches(shelfWords, GIFT_CARDS_LABEL, "custom amount");
    /* T256: "credit", "account" and "add" find the Add credit cell. */
    const credit = shelfMatches(shelfWords, ACCOUNT_CREDIT_LABEL, "add credit");
    return {
      items: items.slice(0, SHELF_SEARCH_LIMIT),
      contracts,
      gifts,
      giftCustom,
      credit,
      more: items.length > SHELF_SEARCH_LIMIT,
    };
  })();
  const searchEmpty =
    searchHits.items.length === 0 &&
    searchHits.contracts.length === 0 &&
    searchHits.gifts.length === 0 &&
    !searchHits.giftCustom &&
    !searchHits.credit;


  /**
   * T38's audit table, one element used in two places: inside the
   * ticket's stop, and (T39.6) inside the copy of the stop the payment
   * surface shows above its figures, so the figures never stand next to
   * a total they contradict. `totals` is checked non-null by both.
   */
  const auditTable = totals ? (
    totals.lineAudit && totals.lineAudit.length > 0 ? (
      <div className="audit-wrap">
        <table className="audit">
          <thead>
            <tr>
              <th>Line</th>
              <th>Ours</th>
              <th>Mindbody</th>
            </tr>
          </thead>
          <tbody>
            {totals.lineAudit.map((a, i) => {
              const ours = cart.find(
                (l) => itemKey(l.item.type, l.item.id) === itemKey(a.type, a.metadataId),
              );
              const unmatched =
                a.theirPrice === null &&
                a.theirTaxRate === null &&
                a.theirQuantity === null;
              const priceOff =
                a.theirPrice !== null && a.theirPrice !== a.ourPrice;
              /* T75: the tax rate is shown for the record and never
                 marked bad; tax left the assertion (see
                 expectedSubtotal in src/lib/sale.ts). */
              const qtyOff =
                a.theirQuantity !== null && a.theirQuantity !== a.quantity;
              return (
                <tr key={`${a.type}-${a.metadataId}-${i}`}>
                  <td>
                    {ours?.item.name ?? a.name ?? `${a.type} ${a.metadataId}`}
                    {a.name !== null && ours && a.name !== ours.item.name ? (
                      <span className="audit-sub">
                        Mindbody calls it {a.name}
                      </span>
                    ) : null}
                  </td>
                  <td>
                    {money(a.ourPrice)} x{a.quantity}
                    <span className="audit-sub">
                      {"= "}
                      {money(a.ourExtended)} before tax
                    </span>
                  </td>
                  <td className={unmatched ? "audit-bad" : undefined}>
                    {unmatched ? (
                      "no line matched: Mindbody priced something else"
                    ) : (
                      <>
                        <span className={priceOff ? "audit-bad" : undefined}>
                          {a.theirPrice !== null ? money(a.theirPrice) : "no price"}
                        </span>{" "}
                        <span className={qtyOff ? "audit-bad" : undefined}>
                          x{a.theirQuantity ?? "?"}
                        </span>
                        <span className="audit-sub">
                          {a.theirTaxRate !== null
                            ? `${pct(a.theirTaxRate)} tax`
                            : "tax not stated"}
                        </span>
                      </>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    ) : null
  ) : null;

  /**
   * T39.6: what the payment surface says above its figures. The amber
   * suppressed notice and the disagree stop (with the audit table and
   * Recheck) render there as well as in the ticket, because in pay mode
   * the figures are the thing on screen and must not stand beside a
   * total the server did not give. Nothing else of the ticket's travels.
   */
  /** The stop's first sentence, the same in the ticket and above the
   *  figures. T79: a discount Mindbody priced differently names the two
   *  discount figures instead of the subtotals. */
  const disagreeText = (t: PricedResult): string =>
    t.discountDisagrees
      ? `The discount disagrees: ours ${money(t.expectedDiscount ?? 0)}, ` +
        `Mindbody's ${money(t.discountTotal ?? 0)}. Do not charge; this is ` +
        "a bug to report."
      : `Prices disagree before tax. The shelf says ${money(
          t.expectedSubtotal,
        )}, Mindbody says ${
          t.subTotal !== null ? money(t.subTotal) : "nothing"
        }. Do not charge; this is a bug to report.`;
  /** T79: the ticket's discount line, under Subtotal: "Comped" when the
   *  discount takes the whole subtotal, else "Discount (60%)", with
   *  Mindbody's DiscountTotal (which the check just proved equal to
   *  ours) as a negative figure. Nothing without an armed discount. */
  const discountRow = (t: PricedResult): ReactNode => {
    if (
      armedDiscount === null ||
      t.discountTotal === null ||
      /* T102: the cart's share can be zero on a ticket whose discount
       * all lands on the cards, and the row still belongs on screen. */
      (t.discountTotal <= 0 && giftDiscountOff <= 0)
    ) {
      return null;
    }
    /* T102: the row carries the WHOLE ticket's discount, against the
     * whole ticket's subtotal: Mindbody's DiscountTotal for the cart
     * (which the price check just proved equal to ours) plus what comes
     * off the cards' own payments, which Mindbody never prices. The Gift
     * cards line above stays at what the cards are worth, so the two
     * rows and the total add up. */
    const sub = roundToCents((t.subTotal ?? t.expectedSubtotal) + giftCardsTotal);
    const off = roundToCents(t.discountTotal + giftDiscountOff);
    const full = off >= sub;
    return (
      <div className="t-line t-discount">
        <span>
          {full
            ? "Comped"
            : `Discount (${discountPercentLabel(
                armedDiscount.discount,
                off,
                sub,
              )})`}
        </span>
        <span className="amt">-{money(off)}</span>
      </div>
    );
  };
  /**
   * T220: the code the NEWEST pricing applied, and only that: while the
   * ticket reprices, or when the answer was for another code, nothing is
   * charged with a code. This is the one value the panel sends.
   */
  const appliedPromo =
    !pricing &&
    promoCode !== null &&
    priced?.promotion?.applied === true &&
    priced.promotion.code === promoCode
      ? promoCode
      : null;
  const applyPromo = () => {
    const code = promoDraft.trim();
    if (code === "" || promoBlocked !== null || charging) return;
    setPromoNote(null);
    setPromoCode(code);
  };
  /**
   * T220: the promotion code field, under the ticket's totals. Its own
   * row, 64px, a real text field because a code is read off an email and
   * is NOT an amount (T35's recorded exception, beside the gift card
   * barcode and the discount reason). The figure it moves is Mindbody's:
   * the discount line above appears only from the rehearsal's own
   * DiscountTotal, and a refused code leaves with Mindbody's sentence.
   */
  const promoField: ReactNode = !cart.some((l) => !isOffCartLine(l)) ? null : (
    <div className="promo-row">
      {promoCode !== null ? (
        <div className="promo-applied">
          <span className="promo-applied-text">
            {appliedPromo !== null
              ? (promoAuto ? `Code ${promoCode} applied automatically.` : `Code ${promoCode} applied by Mindbody.`)
              : pricing
                ? `Checking code ${promoCode} with Mindbody...`
                : `Code ${promoCode}`}
          </span>
          <button
            className="promo-btn"
            disabled={charging}
            onClick={() => {
              if (promoAuto) setAutoDismissed(true);
              setPromoAuto(false);
              setPromoCode(null);
              setPromoNote(null);
            }}
          >
            Remove
          </button>
        </div>
      ) : (
        <PromoPicker
          presets={props.config?.promoPresets ?? []}
          disabled={charging}
          blocked={promoBlocked}
          onApply={(code) => {
            if (promoBlocked !== null || charging) return;
            setPromoNote(null);
            setPromoCode(code);
          }}
        />
      )}
      {promoNote !== null ? (
        <p className="promo-note bad" role="status">
          {`${promoNote} The code was not applied.`}
        </p>
      ) : todaysCode !== null && promoCode === null && autoSkipKey === autoContentKey ? (
        <p className="promo-note muted-note">
          {`Today's code ${todaysCode} does not apply to anything on this ticket.`}
        </p>
      ) : null}
    </div>
  );
  const payNotice: ReactNode =
    cart.length > 0 && !pricing && totals?.suppressed ? (
      <div className="pass-note t-suppressed">
        Suppressed (dry run or write guard): Mindbody did not price this
        cart, so there is no total to show. Nothing was written.
      </div>
    ) : cart.length > 0 && !pricing && totals?.disagrees ? (
      <div className="sale-stop">
        {disagreeText(totals)}
        {auditTable}
        <button
          className="audit-recheck"
          disabled={rechecking || charging}
          onClick={() => void recheckPrices()}
        >
          {rechecking ? (
            <>
              <span className="spinner" aria-label="working" /> Rechecking...
            </>
          ) : (
            "Recheck prices"
          )}
        </button>
      </div>
    ) : null;

  /** The balance shown beside the attached name: the profile lookup's
   *  number when it is this client's (it is refetched after every charge,
   *  so it is post-sale), otherwise the snapshot the roster row attached
   *  with. */
  const attachedBalance =
    client === null
      ? null
      : cardLookup !== null &&
          cardLookup.clientId === client.id &&
          cardLookup.balance !== null
        ? cardLookup.balance
        : client.balance;

  return (
    <div className="sale-overlay" role="dialog" aria-label="Cart">
      <div className="sale-shell">
        <ModeBanner config={config} />

        <div className="sale-top">
          {/* T85 (Pete: "'Buy' doesn't need to display on the buy page"):
              the title is gone. The nav bar's lit Cart item says which
              screen this is, from the same place on every screen, and the
              header's width goes to who the sale is for. T206 renamed the
              screen to Cart (Pete: 'we should change the "Buy" button to
              "Cart" and any references to that screen should be named
              Cart, not Buy'); the title stays hidden. */}

          {/* Who the sale is for, first in the header (Pete, fourth live
              test): identity belongs in the header, and the payment
              column gets the real estate back. Anonymous is fine;
              attaching enables stored card and account credit, and rides
              price-cart. The balance shown is the freshest one known --
              the profile lookup refetches after every charge, so a sale
              that spends credit updates it in place. */}
          {client ? (
            <div className="sale-for attached">
              {/* T39.1: 1a's card. SALE FOR over the name, the balance as
                  a pill: credit says so in the ok pair, owed money keeps
                  the stop pair and its sign. */}
              <span className="sale-for-who">
                <span className="sale-for-label">Sale for</span>
                <span className="sale-for-name">{client.name}</span>
              </span>
              {attachedBalance !== null && attachedBalance !== 0 ? (
                <span
                  className={attachedBalance < 0 ? "bal-chip neg" : "bal-chip"}
                >
                  {attachedBalance < 0
                    ? money(attachedBalance)
                    : `${money(attachedBalance)} on account`}
                </span>
              ) : null}
              <button
                className="row-icon sale-for-clear"
                aria-label={`Detach ${client.name} from this sale`}
                title="Detach"
                /* No client change while money is moving: mid-charge the
                   switch is refused entirely, not queued behind the
                   dialog. Same reason the Back button locks. */
                disabled={charging}
                onClick={() => {
                  /* T92: refused while the ticket holds a pass of their
                     own; the teacher removes those lines or keeps the
                     client. */
                  if (selfPassLines.length > 0) {
                    setDetachBlock({
                      names: selfPassLines.map((l) => l.item.name),
                      keys: selfPassLines.map((l) => l.key),
                    });
                    return;
                  }
                  onDetachClient();
                }}
              >
                <CloseIcon />
              </button>
            </div>
          ) : walkIn ? (
            /* T51: the declared walk-in wears the attached card's shape
               (Pete: "the display that normally shows a client name
               should say 'Walk-in sale'. the usual X can be there to
               cancel that and have the option to attach a client
               again"). The X clears the flag and the slot goes back to
               the two buttons. */
            <div className="sale-for attached sale-for-walkin">
              <span className="sale-for-who">
                <span className="sale-for-label">Sale for</span>
                <span className="sale-for-name">Walk-in sale</span>
              </span>
              {/* T91's dynamic New client cell stood here ("It also will
                  be a dynamic option if a pass is added to a Walk-in
                  cart"): a walk-in holding a pass had to become a client
                  for the pass to have an owner. T92 review removed it,
                  because T92 took its case away. A walk-in ticket can no
                  longer hold a pass of its own at all, so the only pass on
                  one is a pass bought FOR somebody else, which already has
                  an owner and needs no new client; the cell would have
                  appeared exactly where it was wrong. The moment Pete
                  described is now the pass-owner modal, which offers New
                  client as one of its two doors, and the walk-in card's X
                  still leads back to the row's own New client cell. */}
              <button
                className="row-icon sale-for-clear"
                aria-label="Cancel the walk-in sale"
                title="Cancel walk-in"
                /* Same lock as detach: no client change mid-charge. */
                disabled={charging}
                onClick={() => setWalkIn(false)}
              >
                <CloseIcon />
              </button>
            </div>
          ) : (
            /* T51: two buttons in the slot, Attach a client and Walk-in
               (Pete: "there should be a walk-in button next to the attach
               a client button"). The row takes the header's slack as the
               single card did. */
            <div className="sale-for-row">
              {/* A real button, not receipt text: the old dashed monospace
                  line was not recognizable as tappable in live testing,
                  which orphaned the whole attach flow (and with it stored
                  card and credit). Solid surface, icon, verb-first label. */}
              <button
                className="sale-for"
                /* Mid-charge, no client change; see the detach button. */
                disabled={charging}
                onClick={onRequestAttach}
              >
                <PlusIcon />
                <span className="sale-for-who">
                  Attach a client
                  <span className="sale-for-hint">
                    for stored card or account balance
                  </span>
                </span>
              </button>
              <button
                className="sale-walkin"
                /* With no house client on the server a walk-in cannot
                   price or pay (T41), so the button is off with that
                   reason, the same words Pay would give. */
                disabled={charging || walkInWhy !== null}
                title={walkInWhy ?? "Sell to a walk-in with no client attached"}
                onClick={() => setWalkIn(true)}
              >
                Walk-in
              </button>
              {/* T91 (Pete): "it can be accessed in the buy app with a New
                  Client button to the right of the Walk-in button." Same
                  cell idiom as Walk-in; on create the new person is
                  attached, so the row becomes the attached card. */}
              <button
                className="sale-walkin sale-new-client"
                /* Mid-charge, no client change; see the detach button. */
                disabled={charging}
                title="Register a new student in Mindbody"
                onClick={onRequestNewClient}
              >
                <PersonPlusIcon />
                <span>New client</span>
              </button>
            </div>
          )}

          {/* T85: the header's Back is gone with the action bar's Back
              to items. Both were a move between screens, and every move
              between screens is the nav bar's now: Sign-in returns to the
              roster (the cart survives, as Back's did), Buy returns to
              the shelf. The mid-charge lock lives on the bar's items. */}
          {/* T70: the sun cell (Buy.dc.html), the one theme control on
              this screen; theme.ts stores the choice and sets the
              attribute the two palette blocks key on. */}
          {/* T75 (Pete: "add a refresh"; then "Refresh should not take
              up a slot. put a small refresh icon at the top right"): a
              64px icon cell in the header, left of the sun. It refetches
              the catalog past the server cache, the same recheckPrices
              the disagree stop uses, so cart lines are rebuilt from the
              fresh shelf too. */}
          <button
            className="sale-sun sale-refresh"
            type="button"
            disabled={rechecking}
            onClick={() => void recheckPrices()}
            aria-label="Refresh the catalog from Mindbody"
            title="Refresh the catalog from Mindbody"
          >
            {rechecking ? (
              <span className="spinner" aria-label="working" />
            ) : (
              <RefreshIcon />
            )}
          </button>
          <button
            className="sale-sun"
            type="button"
            onClick={() => toggleTheme()}
            aria-label="Switch between light and dark"
            title="Light / dark"
          >
            <SunIcon />
          </button>
        </div>

        <div className={inPay ? "sale-panes pay" : "sale-panes"}>
          {/* RAIL (T39.2, T76): the first column, a hierarchy. Favorites
              first; then Passes and Retail, sections that open on a tap
              (an accordion) to show their children as indented 48px
              cells, the section header itself being the All view; then
              Rentals, a leaf; and the T75 Refresh cell at the foot,
              sticky so it stays there when the rail scrolls. Only a cell
              with something to sell renders (T41). Under 1040px the CSS
              lays the top level out as a row and the open section's
              children as a second row of chips (the `order` rules and
              the break element). */}
          {catalog && !catalogLoading && !catalogError ? (
            <nav className="sale-cats" role="tablist" aria-label="Categories">
              <button
                role="tab"
                aria-selected={onFavorites}
                className={onFavorites ? "cat-chip on" : "cat-chip"}
                onClick={() => tapTop(FAVORITES_LABEL)}
              >
                {FAVORITES_LABEL}
              </button>
              {railSections.map((section) => {
                const isSection = section !== RENTALS_SECTION;
                const label =
                  section === RENTALS_SECTION
                    ? (rentalsCategory?.label ?? RENTALS_SECTION)
                    : section;
                const selected = activeCat === section && activeChild === null;
                const open = isSection && expanded === section;
                const kids =
                  section === PASSES_SECTION
                    ? passKids
                    : section === RETAIL_SECTION
                      ? retailCategories.map((c) => c.label)
                      : [];
                return (
                  <Fragment key={section}>
                    <button
                      role="tab"
                      aria-selected={selected}
                      aria-expanded={isSection ? open : undefined}
                      className={[
                        "cat-chip",
                        isSection ? "section" : "",
                        selected ? "on" : "",
                        open ? "open" : "",
                      ]
                        .filter(Boolean)
                        .join(" ")}
                      onClick={() => tapTop(section)}
                    >
                      {label}
                      {isSection ? <ChevronIcon /> : null}
                    </button>
                    {open
                      ? kids.map((kid) => {
                          const on = activeCat === section && activeChild === kid;
                          return (
                            <button
                              key={kid}
                              role="tab"
                              aria-selected={on}
                              className={on ? "cat-chip child on" : "cat-chip child"}
                              onClick={() => tapChild(section, kid)}
                            >
                              {kid}
                            </button>
                          );
                        })
                      : null}
                  </Fragment>
                );
              })}
              {/* The line break before the children's row under 1040px;
                  nothing in the column layout. */}
              <span className="rail-break" aria-hidden="true" />
            </nav>
          ) : null}

          {/* GRID, the middle column: only the shelf since the second live
              test; the tender and the receipt are the cart column. */}
          <div className="sale-right">
            {catalogLoading ? (
              <p className="muted">
                <span className="spinner" aria-label="working" /> Loading the
                catalog...
              </p>
            ) : catalogError ? (
              <div>
                <p className="note">Catalog unavailable: {catalogError}</p>
                <button className="class-change" onClick={loadCatalog}>
                  Retry
                </button>
              </div>
            ) : catalog ? (
              <>
                {/* T255: the item search, above whatever the rail chose.
                    A query replaces the grid with what matches; the X,
                    Escape, or any tap on the rail puts the shelf back. It
                    is a name, never an amount, so a text field is right
                    here (T35's rule is about money). */}
                <div className="shelf-search" role="search">
                  <span className="shelf-search-glass" aria-hidden="true">
                    <SearchGlassIcon />
                  </span>
                  <input
                    className="shelf-search-input"
                    type="search"
                    value={shelfQuery}
                    onChange={(e) => setShelfQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Escape" && shelfQuery !== "") {
                        e.preventDefault();
                        e.stopPropagation();
                        setShelfQuery("");
                      }
                    }}
                    enterKeyHint="search"
                    placeholder="Search items"
                    aria-label="Search items"
                    autoComplete="off"
                    autoCorrect="off"
                    spellCheck={false}
                  />
                  {shelfQuery !== "" ? (
                    <button
                      type="button"
                      className="shelf-search-clear"
                      aria-label="Clear the item search"
                      onClick={() => setShelfQuery("")}
                    >
                      <CloseIcon />
                    </button>
                  ) : null}
                </div>
                {searching ? (
                  searchEmpty ? (
                    <p className="muted">
                      Nothing on the shelf matches &ldquo;{shelfQuery.trim()}&rdquo;.
                    </p>
                  ) : (
                    <>
                      <div className="shelf-grid">
                        {searchHits.items.map(shelfCard)}
                        {searchHits.contracts.map(contractCard)}
                        {searchHits.gifts.map(giftProductCell)}
                        {searchHits.giftCustom ? giftCustomCell : null}
                        {searchHits.credit ? creditCell : null}
                      </div>
                      {searchHits.more ? (
                        <p className="muted">
                          Showing the first {SHELF_SEARCH_LIMIT}. Type more to
                          narrow it.
                        </p>
                      ) : null}
                    </>
                  )
                ) : (
                <>
                {/* T76: the General | Teacher sub-tabs over a retail
                    child that carries TEACHER items (Food/Drink). The
                    T74 sub-chip idiom, 48px; no All, since General is
                    the default and hides the teacher stock. Rendered
                    outside the empty check so a tab is reachable even
                    when the other one is empty. */}
                {teacherTabs ? (
                  <div
                    className="shelf-subchips"
                    role="tablist"
                    aria-label="Who the stock is for"
                  >
                    {(["general", "teacher"] as const).map((tab) => (
                      <button
                        key={tab}
                        role="tab"
                        aria-selected={retailTab === tab}
                        className={retailTab === tab ? "sub-chip on" : "sub-chip"}
                        onClick={() => setRetailTab(tab)}
                      >
                        {tab === "general" ? "General" : "Teacher"}
                      </button>
                    ))}
                  </div>
                ) : null}
                {favNotice !== null ? (
                  <p className="muted fav-notice" role="status">
                    {favNotice}
                  </p>
                ) : null}
                {shelfEmpty ? (
                  <p className="muted">
                    {onFavorites
                      ? "Star items on any shelf, and configure bundles in src/lib/bundles.ts."
                      : activeCat === RENTALS_SECTION
                        ? "No rental came back from Mindbody. A rental is a pricing option or product named with Rental or Towel, or in the Towel and Mat category."
                        : "Nothing sellable in this category."}
                  </p>
                ) : (
                  <>
                    {shelfSections.map((section, index) => {
                      /* T92 review: the bundle cards below render into
                         THIS section's grid, so it is not an empty
                         section when there are any. A Favorites shelf
                         with bundles configured and nothing starred drew
                         nothing at all: the empty check below returned
                         null before the cards could render, so a bundle
                         was invisible until somebody happened to star an
                         item. */
                      const bundleSlot =
                        onFavorites &&
                        index === shelfSections.length - 1 &&
                        resolvedBundles.length > 0;
                      const grid = (
                        <div
                          className="shelf-grid"
                          key={section.label ?? "grid"}
                        >
                          {section.items.map(shelfCard)}
                          {section.contracts.map(contractCard)}
                          {section.giftCard ? giftCardCells : null}
                          {section.accountCredit ? creditCell : null}
                          {/* Bundles, after the starred items. One card,
                              one tap, every line into the cart. Only the
                              Favorites shelf has any, and it is always a
                              single section, so they land in the grid
                              they always did. */}
                          {onFavorites && index === shelfSections.length - 1
                            ? resolvedBundles.map((bundle) => (
                                <button
                                  key={`bundle-${bundle.name}`}
                                  className="shelf-item shelf-bundle"
                                  onClick={() => addBundle(bundle)}
                                  aria-label={`Add the ${bundle.name} bundle, ${money(bundle.total)}, ${bundle.items.length} items`}
                                >
                                  <span className="shelf-name">
                                    {bundle.name}
                                    <span className="shelf-bundle-mark"> bundle</span>
                                  </span>
                                  <span className="shelf-foot">
                                    <span className="shelf-price">
                                      <span className="shelf-amt">
                                        {money(bundle.total)}
                                      </span>
                                    </span>
                                  </span>
                                </button>
                              ))
                            : null}
                        </div>
                      );
                      /* An unlabelled section is the bare grid, so the
                         markup without groups is unchanged. A labelled
                         one carries its kicker: the roster head's 16px
                         uppercase muted idiom. A block with nothing in
                         it (a section's All view never has one, but a
                         child list can) draws nothing. */
                      if (
                        section.items.length === 0 &&
                        section.contracts.length === 0 &&
                        !bundleSlot &&
                        section.giftCard !== true &&
                        section.accountCredit !== true
                      ) {
                        return null;
                      }
                      return section.label === null ? (
                        grid
                      ) : (
                        <section
                          className="shelf-section"
                          key={section.label}
                          aria-label={section.label}
                        >
                          <h3 className="shelf-kicker">{section.label}</h3>
                          {grid}
                        </section>
                      );
                    })}
                  </>
                )}
                </>
                )}
              </>
            ) : null}
          </div>

          {/* THE PAYMENT SURFACE (T39.6): the middle column in pay mode,
              across the width the rail and grid share; hidden, not
              unmounted, in shelf mode. The tender, comp, the keypad and
              the outcomes are PaymentPanel's; the cart and the pricing
              loop stay here. */}
          <PaymentPanel
            customerConfirmsSale={confirmsSale}
            onDisplaySummary={onDisplaySummary}
            onTenderChange={setLiveTenders}
            onReaderNote={setLiveReaderNote}
            onFeeTender={setFeeTender}
            cardFeeWait={cardFeeWait}
            onChoicesChange={setLiveChoices}
            pickInbox={pickInbox}
            mirrorRequestId={mirror.requestId}
            cart={cart}
            priced={priced}
            pricing={pricing}
            client={client}
            cardLookup={cardLookup}
            visible={inPay}
            ticketSlot={ticketSlot}
            notice={payNotice}
            onSold={(sales) => {
              /* T88: the pending check-in is earned by this sale, so the
                 cart clearing below is not the ticket being changed. */
              pendingSold.current = true;
              onSold?.(sales);
              setCart([]);
              /* T100 review: and the removal note goes with the ticket it
                 was about. It outlived the sale, which left a finished
                 ticket carrying a live "Sell it as a gift card" for a
                 pass refused on the sale before: one tap and the next
                 customer's ticket opens with a card on it. */
              setCartNotice(null);
              /* T112: and the override, for the same reason and one
                 more: its token is spent, so it authorizes nothing. */
              setOverride(null);
              /* T221: a sale is what changes which passes this client
                 may buy (581 is once per client), so ask again. */
              setAvailabilityNonce((n) => n + 1);
              /* T220: and the code, which the sale just spent. */
              setPromoCode(null);
              setPromoDraft("");
              setPromoNote(null);
              setPromoAuto(false);
              /* T51: the walk-in declaration was for the sale just made. */
              setWalkIn(false);
              /* T53: so was the gate's answer; the next sale asks again. */
              setConsentAskedFor(null);
            }}
            onDone={close}
            onStaffSessionEnded={() => onStaffSessionEnded?.()}
            onNoChargeDropped={dropNoCharge}
            onBusyChange={setCharging}
            onTicketLock={setTicketLock}
            onModalChange={setPayModalOpen}
            onHoldChange={setPayHeld}
            onLeaveHold={setLeaveHold}
            cartResetNonce={cartResetNonce}
            onClientDataStale={onClientDataStale}
            discount={armedDiscount}
            onDiscountChange={setArmedDiscount}
            staffMark={staffMark}
            discountAsk={discountAsk}
            onDiscountBlock={setCartDiscountBlock}
            override={override}
            promotionCode={appliedPromo}
            onPromotionRefused={(sentence) => {
              setPromoCode(null);
              if (promoAutoRef.current) {
                /* T298: refused at the charge (it priced, then the
                 * rehearsal said no). The ticket reprices without it
                 * and it is not tried again on this ticket. */
                setPromoAuto(false);
                setAutoSkipKey(ticketContentKey(cart));
              }
              setPromoNote(sentence);
            }}
            receipt={receipt}
            pendingResult={pendingCheckInResult ?? null}
          />

          {/* CART, the right column (rail, grid, cart is the layout of
              record), the SAME element in both modes: it does not move,
              resize or remount when the mode switches (layout plan 2.5),
              so the teacher's eye keeps its anchor. In pay mode its rows
              are not selectable. */}
          <div className="sale-left">
              <div className="ticket">
            {/* T88: what this sale finishes with, above the ticket and
                quiet: the teacher chose the pass in the pay dialog, and
                the sale is the ordinary one. */}
            {pendingCheckIn ? (
              <p className="sale-pending" role="status">
                {pendingCheckIn.note}
              </p>
            ) : null}

            {/* T39.4: 1a's ticket. A head line, the count beside it, and
                no studio heading: the teacher knows where she is. */}
            <div className="t-head">
              <span className="t-head-name">Ticket</span>
              <span>
                {/* T38's cue, here since T39.4: the head never moves, so
                    the cue cannot change the box it measures. */}
                {hiddenBelow > 0 ? (
                  <>
                    <span className="t-more" aria-live="polite">
                      {hiddenBelow} more below
                    </span>
                    {/* T39.8: two facts, one separator; "2 more below 9
                        items" read as one phrase. */}
                    <span className="t-head-sep" aria-hidden="true">
                      &middot;
                    </span>
                  </>
                ) : null}
                <span className="t-head-count">
                  {cartCount} {cartCount === 1 ? "item" : "items"}
                </span>
              </span>
            </div>

            {/* T201: the one thing a teacher needs to know about the
                second screen while ringing up -- that the student can see
                this. Quiet (T111 took the top of the screen back), not a
                control, and absent entirely when there is no display or
                when something else is holding it. */}
            {mirror.showing ? (
              <p className="sale-display-line" role="status">
                <span className="display-dot" aria-hidden="true" />
                Showing on the customer screen
              </p>
            ) : mirror.closedByCustomer ? (
              /* T244: the student's Close. It stays closed until the
                 cart changes, so this is the one line that says why. */
              <p className="sale-display-line" role="status">
                The customer closed the ticket on their screen.
              </p>
            ) : null}

            {/* T91: the New client create's amber line, in the ticket's
                note slot because that is where the teacher is looking
                after the form closes. */}
            {clientNote ? (
              <div className="sale-note" role="status">
                {clientNote}
              </div>
            ) : null}
            {cartNotice ? (
              <div className="sale-note" role="status">
                {/* T100: Mindbody's sentence stays, whole. Pete's
                    "swallow the error" means do not leave the teacher
                    stuck, not hide the reason: a teacher who does not
                    know why the pass was refused cannot explain it to
                    the person at the counter. The way forward goes
                    UNDER it. */}
                <span>{cartNotice.text}</span>
                {/* T112: up to THREE ways forward per refused pass, in
                    the order a teacher reaches for them.

                    1. Buy it for another client. It is the only one that
                       sells the pass that was actually asked for, at its
                       own price, to somebody the rule does not exclude,
                       with no authorization and no substitution. Pete:
                       "there should be an option to buy a 2-week new
                       student package for another client, currently it
                       doesn't even allow for that" -- the path existed
                       (T90) and could not be reached, because the
                       refusal takes the line off the ticket before a
                       recipient can be put on it.
                    2. Override. Same pass, same person, and it costs a
                       PIN, a reason and a question Mindbody may answer
                       no to.
                    3. Sell it as a gift card (T100, unchanged). It sells
                       something ELSE: a bearer instrument, for whoever
                       ends up holding it.

                    Each is drawn only where it can actually work, which
                     is T100's rule: no dead controls. */}
                {cartNotice.offers.length > 0 ? (
                  <div className="sale-note-acts">
                    {cartNotice.offers.map((offer) => {
                      const many = cartNotice.offers.length > 1;
                      return (
                        <Fragment key={offer.key}>
                          {/* Always available, walk-in ticket included:
                              the recipient search does not need a client
                              attached to this sale, and "an intro pass
                              for a friend" is the ordinary shape of
                              this. */}
                          <button
                            className="sale-note-act"
                            onClick={() => {
                              /* T92's own path, reached from here: the
                                 item is HELD and the recipient search
                                 answers with who it is for, which is
                                 what puts it back on the ticket as a
                                 T90 line. Nothing is added until the
                                 answer comes. */
                              heldPass.current = [
                                { item: offer.item, quantity: 1 },
                              ];
                              heldForNewClient.current = false;
                              onRequestRecipient?.(PENDING_PASS_KEY, false);
                            }}
                          >
                            {many
                              ? `Buy ${offer.name} for another client`
                              : "Buy it for another client"}
                          </button>
                          {/* The override asks Mindbody about a CLIENT,
                              so it needs one attached. On a walk-in
                              ticket the way forward is the offer above,
                              which names the person itself. */}
                          {client !== null ? (
                            <button
                              className="sale-note-act"
                              onClick={() =>
                                setOverrideAsk({
                                  metadataId: String(offer.item.id),
                                  name: offer.name,
                                  refusal: offer.reason,
                                })
                              }
                            >
                              {many ? `Override ${offer.name}` : "Override"}
                            </button>
                          ) : null}
                          {/* T100, unchanged: drawn only when the site
                              actually sells gift cards (the T95 list,
                              read live). */}
                          {giftProducts.length > 0 ? (
                            <button
                              className="sale-note-act"
                              onClick={() =>
                                /* T100: the offer carries a figure, and
                                   the box it opens is the pad (T104: the
                                   only state it has left). */
                                setGiftSell({
                                  entry: String(offer.cents),
                                  keepNote: cartNotice.text,
                                })
                              }
                            >
                              {many
                                ? `Sell ${offer.name} as a gift card`
                                : "Sell it as a gift card"}
                            </button>
                          ) : null}
                        </Fragment>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            ) : null}
            {/* T112: while an override is armed the ticket says so, in
                the note slot the refusal used, and it says which pass is
                really on it. "Behind the scenes" is the CUSTOMER's
                experience: a teacher who learned from the receipt that
                they had sold a different product would never trust the
                screen again. */}
            {override !== null ? (
              <div className="sale-note" role="status">
                {overrideNotice(override)}
              </div>
            ) : null}
            {cart.length === 0 ? (
              <div className="t-lines-wrap">
                <p className="t-empty">Nothing on the ticket yet. Tap an item.</p>
                {/* T38: a recheck that dropped every line lands here,
                    and the teacher must still be told what went. */}
                {report && report.dropped.length > 0 ? (
                  <p className="muted-note t-recheck">
                    {report.dropped
                      .map((name) => `${name} is no longer in the catalog and was removed`)
                      .join(". ")}
                    .
                  </p>
                ) : null}
              </div>
            ) : (
              <>
                {/* The lines box takes whatever height the column leaves
                    it (T39.4: flex, not a vh cap), so the totals below
                    never leave the screen for any cart length. T38 made
                    the clipping visible: a fade over the last row and a
                    count riding it while rows are hidden below. */}
                <div
                  className={hiddenBelow > 0 ? "t-lines-wrap more" : "t-lines-wrap"}
                >
                <div className="t-lines" ref={linesRef} onScroll={measureLines}>
                {cart.map((line) => isCardFeeLine(line) ? (
                  /* T297: the card fee is put on by the tender, not by a
                     tap, so its row has no controls, no swipe and no
                     quantity: one line with its amount and the rule. */
                  <div className="t-row t-row-fee" key={line.key}>
                    <div className="t-row-main">
                      <div className="t-line">
                        <span className="t-name">{line.item.name}</span>
                        <span className="amt">
                          {money(line.item.price * line.quantity)}
                        </span>
                      </div>
                      {catalog?.cardFee ? (
                        <div className="t-sub-line t-sub-name">
                          {cardFeeWords(catalog.cardFee.rule)}
                        </div>
                      ) : null}
                    </div>
                  </div>
                ) : (
                  /* T82: every line carries its controls. The row is not
                     a tap target at all any more (it was a div with the
                     button role, because a <button> may not contain the
                     buttons the controls are), so nothing bubbles and
                     nothing needs stopping: the stepper changes the
                     quantity and the X removes the line, each on its own
                     44px square.

                     T39.6 made the row READ-ONLY in pay mode. T101
                     relaxes that for the quantity controls alone (Pete:
                     "The pay screen should still have the option to
                     change quantities on the ticket rows like the buy
                     screen"), so there is one row behaviour rather than
                     two; `rowsEditable` is what locks it now, and that is
                     a charge in flight or a ticket already part sold, not
                     the mode. The recipient control is untouched and
                     stays out of pay mode. */
                  <div
                    className={
                      (revealedKey === line.key && rowsEditable
                        ? "t-row sel"
                        : "t-row") +
                      (swipe?.key === line.key ? " swiping" : "")
                    }
                    key={line.key}
                    /* T101: swipe left to remove, buy screen only. */
                    onPointerDown={(e) => {
                      /* T101 review: a new press clears the last one's
                         click-swallowing flag first, whatever this press
                         turns out to be. A release that landed off the row
                         left no click behind to swallow, and the flag must
                         not eat the NEXT tap. */
                      swipeAte.current = false;
                      if (inPay || !rowsEditable || !e.isPrimary) return;
                      /* T101 review: one gesture at a time. A second
                         finger landing on another row must not take over
                         the one already in the air. */
                      if (swipeRef.current !== null) return;
                      swipeRef.current = {
                        key: line.key,
                        id: e.pointerId,
                        x: e.clientX,
                        y: e.clientY,
                        live: false,
                        dead: false,
                      };
                    }}
                    onPointerMove={(e) => {
                      const g = swipeRef.current;
                      if (!g || g.key !== line.key || g.dead) return;
                      /* T101 review: only the pointer that started it
                         moves it. A second finger's moves were measured
                         against the first finger's origin, which dragged
                         the row on a two-finger gesture. */
                      if (g.id !== e.pointerId) return;
                      /* And a gesture whose screen has changed under it
                         (pay mode opened, a charge started) is abandoned
                         where it is. */
                      if (inPay || !rowsEditable) {
                        g.dead = true;
                        setSwipe(null);
                        return;
                      }
                      const dx = e.clientX - g.x;
                      const dy = e.clientY - g.y;
                      if (!g.live) {
                        /* The list is scrolling: this press belongs to
                           it, and nothing it does afterwards removes a
                           line. */
                        if (Math.abs(dy) > Math.abs(dx) || Math.abs(dy) > 10) {
                          g.dead = true;
                          return;
                        }
                        if (dx > -SWIPE_ARM) return;
                        g.live = true;
                        try {
                          (e.currentTarget as HTMLElement).setPointerCapture(
                            e.pointerId,
                          );
                        } catch {
                          /* A harness pointer without capture still
                             swipes; the row simply stops following if the
                             finger leaves it. */
                        }
                      }
                      setSwipe({ key: line.key, dx: Math.min(0, dx) });
                    }}
                    /* T101 review: the release is handled on the window
                       (the effect beside `endSwipe`), so a finger lifted
                       off the row ends the gesture too, and the rules are
                       re-read at the moment of release. */
                    onClickCapture={(e) => {
                      /* The press that removed a line, or dragged the row
                         and changed its mind, is not also a tap on it. */
                      if (!swipeAte.current) return;
                      swipeAte.current = false;
                      e.preventDefault();
                      e.stopPropagation();
                    }}
                  >
                    {swipe?.key === line.key ? (
                      <span
                        className={
                          swipe.dx <= -SWIPE_REMOVE
                            ? "t-row-swipe armed"
                            : "t-row-swipe"
                        }
                        aria-hidden="true"
                      >
                        Remove
                      </span>
                    ) : null}
                    <div
                      className="t-row-main"
                      style={
                        swipe?.key === line.key
                          ? { transform: `translateX(${swipe.dx}px)` }
                          : undefined
                      }
                      role={rowsEditable ? "button" : undefined}
                      tabIndex={rowsEditable ? 0 : undefined}
                      aria-expanded={rowsEditable ? revealedKey === line.key : undefined}
                      aria-label={rowsEditable ? `${lineText(line)}, tap for quantity and remove` : undefined}
                      onClick={() =>
                        !rowsEditable
                          ? undefined
                          : setRevealedKey((k) => (k === line.key ? null : line.key))
                      }
                      onKeyDown={(e) => {
                        if (!rowsEditable) return;
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setRevealedKey((k) => (k === line.key ? null : line.key));
                        }
                      }}
                    >
                      <div className="t-line">
                        {/* T90 (Pete: "Item says client's name : Drop In
                            (Alison Stewart)"), and "the price should be
                            further to the right in the line item,
                            hopefully that makes room for the name": the
                            X slot at the row's right edge is gone, so
                            the figure is flush right and the name column
                            takes the rest, ellipsized with its full text
                            on the title. The name is the item's weight,
                            never bold. */}
                        <span className="t-name" title={lineText(line)}>
                          {lineLabel(line)}
                        </span>
                        <span className="amt">
                          {money(line.item.price * line.quantity)}
                        </span>
                      </div>
                      {/* T104 (Pete: "the ticket rows should also say the
                          name of the gift card in small/lighter text
                          under the title of 'Gift card'"): the line's
                          secondary text, in the sub-line the row already
                          had for `n @ price` rather than a second
                          treatment. One line, ellipsized, so it cannot
                          push the row's height around or reach the
                          stepper; the whole of it is on the title. */}
                      {lineSubName(line) !== null ? (
                        <div
                          className="t-sub-line t-sub-name"
                          /* T107: the whole name, including a trailing
                             "Gift Card" the line itself trims, exactly as
                             this title carries a name the line had to
                             ellipsize. */
                          title={
                            line.item.type === "GiftCard"
                              ? line.item.subName
                              : undefined
                          }
                        >
                          {lineSubName(line)}
                        </div>
                      ) : null}
                      {/* The sub-line only above quantity one (0.1): a
                          single item's price IS its total. No "@ 0.00"
                          clause: a zero unit price cannot reach the shelf
                          (the catalog filters it), but a line that
                          somehow carries one reads better bare. */}
                      {line.quantity > 1 && line.item.price > 0 ? (
                        <div className="t-sub-line">
                          {line.quantity} @ {line.item.price.toFixed(2)}
                        </div>
                      ) : null}
                      {!rowsEditable || revealedKey !== line.key ? null : (
                        <div className="t-ctl" onClick={(e) => e.stopPropagation()}>
                          {/* T90 (Pete: "instead of - 1 + X, the options
                              are - 1 + Other Client. a - when there is a
                              1 is an X and removes the item"): one
                              control fewer, and the minus IS the remove
                              at quantity one. The glyph changes with it,
                              so nothing says "one fewer" while it means
                              "gone". */}
                          {isCreditLine(line) ? (
                            /* T256: credit is one line of one. Its X takes
                               it off; its amount opens the credit keypad. */
                            <>
                              <button
                                className="t-ctl-btn t-ctl-x"
                                disabled={charging}
                                aria-label={`Remove ${lineText(line)}`}
                                title={`Remove ${lineText(line)}`}
                                onClick={() => removeLine(line.key)}
                              >
                                <CloseIcon />
                              </button>
                              <button
                                className="t-for"
                                disabled={charging}
                                onClick={() => setCreditSell({ entry: "" })}
                              >
                                Change amount
                              </button>
                            </>
                          ) : (
                          <>
                          <button
                            className={
                              line.quantity <= 1 ? "t-ctl-btn t-ctl-x" : "t-ctl-btn"
                            }
                            disabled={charging}
                            aria-label={
                              line.quantity <= 1
                                ? `Remove ${lineText(line)}`
                                : `One fewer ${lineText(line)}`
                            }
                            title={
                              line.quantity <= 1
                                ? `Remove ${lineText(line)}`
                                : `One fewer ${lineText(line)}`
                            }
                            onClick={() =>
                              line.quantity <= 1
                                ? removeLine(line.key)
                                : bumpQuantity(line.key, -1)
                            }
                          >
                            {line.quantity <= 1 ? <CloseIcon /> : <MinusIcon />}
                          </button>
                          {/* T101 (Pete: "both sections should make the
                              qty clickable and use a number keypad to
                              enter an amt. it should be obvious that the
                              amt is clickable"): the number wears the
                              same surface and border as the squares
                              beside it and opens the quantity pad. */}
                          <button
                            className="t-ctl-qty"
                            disabled={charging}
                            aria-live="polite"
                            aria-label={`Quantity of ${lineText(line)}, tap to type it`}
                            title="Tap to type a quantity"
                            onClick={() =>
                              setQtyPad({
                                key: line.key,
                                name: lineText(line),
                                entry: "",
                              })
                            }
                          >
                            {line.quantity}
                          </button>
                          <button
                            className="t-ctl-btn"
                            disabled={line.quantity >= MAX_LINE_QUANTITY || charging}
                            aria-label={`One more ${lineText(line)}`}
                            title={`One more ${lineText(line)}`}
                            onClick={() => bumpQuantity(line.key, 1)}
                          >
                            <PlusIcon />
                          </button>
                          </>
                          )}
                          {/* The recipient control: text, not a filled
                              button. With nobody yet it opens the SAME
                              live search the attach modal uses ("Who is
                              this for?"). With a recipient the line
                              already names them, so the control reads
                              "Remove client" and clears it in place
                              (Pete, 2026-09-14: "This shouldn't show the
                              client's name twice. It should have a
                              Remove client button."). */}

                          {/* T95: never on a gift card. A card is a
                              bearer instrument: whoever holds it spends
                              it, so there is nobody to attribute it to,
                              and Mindbody's purchase takes a PURCHASER
                              and no recipient. */}
                          {/* T101: the quantity controls above now work
                              in pay mode; the recipient control does NOT,
                              because nobody asked for it and moving a
                              line onto another account under an armed
                              tender is a different conversation. */}
                          {isOffCartLine(line) || inPay ? null : (
                          <button
                            className={line.forClient ? "t-for on" : "t-for"}
                            disabled={charging}
                            aria-label={
                              !line.forClient
                                ? `Buy ${line.item.name} for another client`
                                : client === null && isPassItem(line.item)
                                  ? /* T92 review: there is no sale's client
                                       to give a pass back to. */
                                    `${line.item.name} stays on ${line.forClient.name}; a walk-in sale cannot hold a pass for nobody`
                                  : `Remove ${line.forClient.name} from ${line.item.name}; it goes back to the sale's client`
                            }
                            title={
                              line.forClient
                                ? "Remove client"
                                : "Buy this for another client"
                            }
                            onClick={() => {
                              /* T92 review: with nobody attached, taking
                                 the recipient off a PASS leaves the line
                                 with no owner at all, and the house
                                 client is not one. Refused in words here
                                 rather than left to fail at Pay: the
                                 teacher removes the line, or keeps the
                                 client it was bought for. */
                              if (
                                line.forClient &&
                                client === null &&
                                isPassItem(line.item)
                              ) {
                                setCartNotice({
                                  text:
                                    `${line.item.name} is a pass, so it stays on ` +
                                    `${line.forClient.name}: a walk-in sale ` +
                                    `cannot hold a pass for nobody. Remove the ` +
                                    `line, or attach a client to this sale.`,
                                  offers: [],
                                });
                                return;
                              }
                              if (line.forClient) {
                                setLineRecipient(line.key, null);
                                return;
                              }
                              onRequestRecipient?.(line.key, false);
                            }}
                          >
                            {line.forClient ? "Remove client" : "Other Client"}
                          </button>
                          )}
                        </div>
                      )}
                    </div>
                    {/* T82's own X square is gone (T90): removing is
                        the minus at quantity one, which is one control
                        fewer on the row and the slot the price needed to
                        sit further right. One tap, no confirm, as it was:
                        the line is one tap to put back, and Empty cart
                        keeps the confirm because it destroys the whole
                        ticket. */}
                  </div>
                ))}
                </div>
                </div>

                <div className="t-totals">
                {/* T38: what a recheck found, kept while this cart is the
                    one it rebuilt. Rendered above whatever the totals
                    area then says, since the two are read together: the
                    changes, and whether the stop still stands. */}
                {report ? (
                  <p
                    className={
                      report.error ? "muted-note t-recheck bad" : "muted-note t-recheck"
                    }
                  >
                    {report.error
                      ? `Recheck failed: ${report.error}`
                      : report.changes.length === 0 && report.dropped.length === 0
                        ? "Rechecked against the current catalog: no price changed."
                        : [
                            ...report.changes.map(
                              (c) => `${c.name}: ${money(c.from)} is now ${money(c.to)}`,
                            ),
                            ...report.dropped.map(
                              (name) => `${name} is no longer in the catalog and was removed`,
                            ),
                          ].join(". ") + "."}
                  </p>
                ) : null}

                {/* The totals area. The server's numbers or an honest
                    absence; local math never renders as a total. */}
                {saleLines.length === 0 && creditLines.length > 0 ? (
                  /* T256: account credit alone. No cart, no tax: the
                     figure is the amount typed, which /api/checkout
                     rehearses with Test: true and asserts before a cent
                     moves. */
                  <>
                    <hr className="t-rule" />
                    <div className="t-line t-total">
                      <span>Total</span>
                      <span className="amt">{money(creditTotal)}</span>
                    </div>
                    {freeCreditArm !== null ? (
                      /* T259: given at no charge. */
                      <p className="muted-note">
                        Given at no charge by {freeCreditArm.teacherName || "you"}:
                        nothing is
                        taken. {money(freeCreditArm.cents / 100)} goes on{" "}
                        {client ? `${client.name}'s` : "the client's"} account.
                      </p>
                    ) : (
                      <p className="muted-note">
                        Account credit is not taxed. It goes on{" "}
                        {client ? `${client.name}'s` : "the client's"} account.
                      </p>
                    )}
                  </>
                ) : saleLines.length === 0 && giftCardLines.length > 0 ? (
                  /* T95: gift cards alone. There is no cart to price and
                     no tax to add: a card's price is the live product's
                     price, which /api/checkout re-reads and rehearses
                     with Test: true before anything is charged. So this
                     is not a local estimate standing in for a server
                     figure; it is the figure. */
                  <>
                    <div className="t-line t-muted">
                      <span>Gift cards</span>
                      <span className="amt">{money(giftCardsTotal)}</span>
                    </div>
                    {/* T102: the discount, off the cards' own payments.
                        There is no cart here for Mindbody to price, so
                        this figure is the spread's, and each card's
                        share is asserted against Mindbody's rehearsed
                        AmountPaid before anything is charged. */}
                    {giftDiscountOff > 0 && armedDiscount !== null ? (
                      <div className="t-line t-discount">
                        <span>
                          {`Discount (${discountPercentLabel(
                            armedDiscount.discount,
                            giftDiscountOff,
                            giftCardsTotal,
                          )})`}
                        </span>
                        <span className="amt">-{money(giftDiscountOff)}</span>
                      </div>
                    ) : null}
                    <hr className="t-rule" />
                    <div className="t-line t-total">
                      <span>Total</span>
                      <span className="amt">{money(giftCardsCharged)}</span>
                    </div>
                    <p className="muted-note">
                      A gift card is not taxed. Each card gets an id when
                      the sale lands, to write on the card.
                    </p>
                  </>
                ) : estimate ? (
                  <>
                    {/* T38: the browser's estimate while Mindbody prices
                        the cart, muted and labelled, in the same rows the
                        server's numbers will replace. The payment seam
                        cannot read it: `total` there is null until the
                        server answers, the sources grey with the reason,
                        and Charge stays disabled. */}
                    <div className="t-est" aria-busy="true">
                      <div className="t-line t-muted">
                        <span>Subtotal</span>
                        <span className="amt">{money(estimate.subTotal)}</span>
                      </div>
                      <div className="t-line t-muted">
                        <span>{taxLabel}</span>
                        <span className="amt">
                          {estimate.taxTotal !== null
                            ? money(estimate.taxTotal)
                            : "pending"}
                        </span>
                      </div>
                      <hr className="t-rule" />
                      <div className="t-line t-total t-muted">
                        <span>Estimated</span>
                        <span className="amt">
                          {estimate.grandTotal !== null
                            ? money(estimate.grandTotal)
                            : money(estimate.subTotal) + " + tax"}
                        </span>
                      </div>
                    </div>
                    {/* No spinner while Mindbody prices (Pete: "they are
                        supposed to be optimistically added and then
                        handled async"): the lines and the Estimated
                        total above are the answer until the server's
                        figures replace them. */}
                  </>
                ) : priceError ? (
                  <div className="sale-stop">
                    Pricing failed: {priceError}
                  </div>
                ) : totals?.needsClient ? (
                  <>
                    {/* Bug-1 branch (b): the LOCAL estimate, muted and
                        labelled as such. The Charge button never sees a
                        total from this state; only a server-priced total
                        charges (the T23/T24 invariant). */}
                    <div className="t-line t-total t-muted">
                      <span>Estimated</span>
                      <span className="amt">
                        {money(totals.expectedTotal)}
                      </span>
                    </div>
                    {/* T41: one honest line. The server answered
                        needsClient because POS_HOUSE_CLIENT_ID is unset
                        (with it set, an unattached cart prices and pays
                        as cash or comp like any other); the config flag
                        says the same thing before any pricing call. */}
                    <p className="muted-note">{NEEDS_HOUSE_CLIENT_LINE}</p>
                  </>
                ) : totals?.suppressed ? (
                  <div className="pass-note t-suppressed">
                    Suppressed (dry run or write guard): Mindbody did not
                    price this cart, so there is no total to show. Nothing
                    was written.
                  </div>
                ) : totals ? (
                  <>
                    {totals.disagrees ? (
                      <div className="sale-stop">
                        {disagreeText(totals)}
                        {/* T38: the per-line audit, so the stop names
                            WHICH line. A line with no Mindbody side is
                            the loudest finding: the item we sent is not
                            the item it priced. Diagnostic only. */}
                        {auditTable}
                        {/* T38: the way out of the stop. Recheck refetches
                            the catalog past its cache and reprices through
                            the ordinary loop; Clear cart is on the foot
                            row above. Neither touches the stop itself:
                            Charge is disabled while `disagrees` is true,
                            and only a fresh server price that agrees
                            lifts it. */}
                        <button
                          className="audit-recheck"
                          disabled={rechecking || charging}
                          onClick={() => void recheckPrices()}
                        >
                          {rechecking ? (
                            <>
                              <span className="spinner" aria-label="working" />{" "}
                              Rechecking...
                            </>
                          ) : (
                            "Recheck prices"
                          )}
                        </button>
                      </div>
                    ) : null}
                    {totals.subTotal !== null ? (
                      <div className="t-line t-muted">
                        <span>Subtotal</span>
                        <span className="amt">{money(totals.subTotal)}</span>
                      </div>
                    ) : null}
                    {/* T79: the discount, between Subtotal and tax, as
                        Mindbody priced it. */}
                    {discountRow(totals)}
                    {/* T220: the code's discount, Mindbody's own
                        DiscountTotal for the coded cart. Never beside
                        T79's row: a ticket takes one or the other. */}
                    {totals.promotion?.applied === true &&
                    (totals.discountTotal ?? 0) > 0 ? (
                      <div className="t-line t-discount">
                        <span>{`Code ${totals.promotion.code}`}</span>
                        <span className="amt">
                          -{money(totals.discountTotal ?? 0)}
                        </span>
                      </div>
                    ) : null}
                    {totals.taxTotal !== null ? (
                      <div className="t-line t-muted">
                        <span>{taxLabel}</span>
                        <span className="amt">{money(totals.taxTotal)}</span>
                      </div>
                    ) : null}
                    {/* T95: the cards, under the cart's tax and outside
                        it. Mindbody prices the cart; the cards are their
                        own sales at their own prices, and the ticket's
                        total is the two added up. */}
                    {giftCardsTotal > 0 ? (
                      <div className="t-line t-muted">
                        <span>Gift cards</span>
                        <span className="amt">{money(giftCardsTotal)}</span>
                      </div>
                    ) : null}
                    {/* T256: the credit, untaxed and outside the cart, as
                        the cards are. */}
                    {creditTotal > 0 ? (
                      <div className="t-line t-muted">
                        <span>Account credit, no tax</span>
                        <span className="amt">{money(creditTotal)}</span>
                      </div>
                    ) : null}
                    <hr className="t-rule" />
                    <div className="t-line t-total">
                      <span>Total</span>
                      <span className="amt">
                        {totals.grandTotal !== null
                          ? money(
                              roundToCents(
                                totals.grandTotal + giftCardsCharged + creditTotal,
                              ),
                            )
                          : ""}
                      </span>
                    </div>
                    {/* T30 carve-out, the quiet face of it: a package
                        line has no tax basis of its own, so the strict
                        disagree assertion is off for this cart and the
                        server's total simply stands. */}
                    {totals.packagePricing ? (
                      <p className="muted-note">
                        Includes a package; priced by Mindbody.
                      </p>
                    ) : null}
                    {/* The Comp-stub fact is deliberately NOT printed on
                        the receipt any more: it is developer-speak on a
                        teacher screen, and the dev drawer's call log
                        already carries which shape priced the cart. */}
                  </>
                ) : null}
                {promoField}
                {/* T311 (Pete: "the user should be able to apply the
                    discount on the cart page as well as the pay page"):
                    the same dialog as pay mode's Discount, opened from
                    the cart, and the same tap takes an armed one off. */}
                {inPay || !cart.some((l) => !isCardFeeLine(l)) ? null : (
                  <div className="cart-discount">
                    <button
                      className={
                        armedDiscount !== null ? "comp-hold on" : "comp-hold"
                      }
                      disabled={charging}
                      aria-pressed={armedDiscount !== null}
                      title={
                        armedDiscount !== null
                          ? "Tap to remove the discount"
                          : (cartDiscountBlock ?? "Discount this sale")
                      }
                      onClick={() => {
                        if (armedDiscount !== null) {
                          setArmedDiscount(null);
                        } else if (cartDiscountBlock !== null) {
                          setCartDiscountNote(cartDiscountBlock);
                        } else {
                          setCartDiscountNote(null);
                          setDiscountAsk((n) => n + 1);
                        }
                      }}
                    >
                      {armedDiscount !== null
                        ? `Discount ${
                            armedDiscount.discount.mode === "percent"
                              ? `${armedDiscount.discount.value}%`
                              : money(armedDiscount.discount.value)
                          }: ${compReasonLine(armedDiscount.reason)}. Tap to remove.`
                        : "Discount"}
                    </button>
                    {cartDiscountNote !== null ? (
                      <p className="promo-note muted-note" role="status">
                        {cartDiscountNote}
                      </p>
                    ) : null}
                  </div>
                )}
                {/* T70: the tender lines' slot (Payment.dc.html). The
                    panel fills it in pay mode through a portal; empty in
                    shelf mode. */}
                <span className="t-tender-slot" ref={setTicketSlot} />
                </div>
              </>
            )}
              </div>
            {/* T85: the bar's two shelf controls, now the cart column's
                foot: Pay under Empty cart, both the width of the column,
                outside the ticket's own scroll so neither can be scrolled
                out of reach. In pay mode the payment column's foot
                carries the primary instead, so this one is not rendered:
                two Pay buttons on one screen is the ambiguity the nav bar
                exists to end. */}
            {inPay ? null : (
              <div className="t-foot">
                {/* T249: why the Cart screen cannot be closed yet, in
                    words, where the teacher who just tapped Sign-in is
                    looking. An outcome waiting for its Understood is on
                    the payment surface, which is reached from here even
                    with nothing left to pay (after a reload the ticket
                    is gone and Pay is off): it only shows the result,
                    and nothing there can charge while it stands. */}
                {leaveHold !== null ? (
                  <div className="sale-stop t-foot-hold" role="alert">
                    <p className="t-foot-hold-why">{leaveHold.why}</p>
                    {leaveHold.result ? (
                      <button
                        className="class-change t-foot-hold-go"
                        onClick={showHeldOutcome}
                      >
                        Show the last charge
                      </button>
                    ) : null}
                  </div>
                ) : null}
                {/* T51's Empty cart, behind T38's confirm exactly. */}
                <button
                  className="t-foot-empty"
                  disabled={cart.length === 0 || charging}
                  onClick={() => setClearPrompt(cartCount)}
                >
                  Empty cart
                </button>
                {/* T82: the word only, no count and no amount (Pete, of
                    its pay-mode twin: "No need for it to contain the
                    total items and dollar amount"; the two controls are
                    read as one pair and the ticket above carries both
                    figures already). The count and the total stay in the
                    ticket's head and totals, and the title still says
                    the amount or why the tap is refused. The pricing
                    spinner stays: it is the one thing the ticket cannot
                    say in the foot's place. */}
                <button
                  className={payWhy === null ? "t-foot-pay" : "t-foot-pay off"}
                  aria-disabled={payWhy !== null}
                  title={payWhy ?? `Pay ${money(payAmount ?? 0)}`}
                  onClick={payTap}
                >
                  <span>Pay</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* The keep-or-empty dialog (third live test). The client switch
          already happened; this only decides the cart, so no path out of
          here can lose the attach. Scrim and Escape KEEP the items (a
          dismissal must not destroy a cart); "Empty cart" is the primary
          button because a new cart per client is Pete's default. */}
      {/* T30: the membership purchase dialog. The attach search modal
          stacks above it (modalAbove), so its attach button reuses the
          exact flow the sale's own attach uses; the client prop updates
          live and the dialog rehearses. Busy state rides setCharging so
          Back and Escape lock while the purchase is in flight. */}
      {contractDialog ? (
        <ContractDialog
          contract={contractDialog}
          requiresSignature={contractSignature}
          displayConnected={displayConnected}
          client={client}
          cardLookup={cardLookup}
          onClose={() => setContractDialog(null)}
          onRequestAttach={onRequestAttach}
          onBusyChange={setCharging}
          onPurchased={(cid) => {
            /* A contract's first payment can spend credit and always
               changes what the client holds: same refresh as a sale. */
            setProfileNonce((n) => n + 1);
            onContractPurchased?.(cid);
          }}
          onStaffSessionEnded={() => onStaffSessionEnded?.()}
          modalAbove={modalAbove}
          /* T206: the dialog asks for the card on file to be read again,
             on open and after a save, through the same lookup a charge
             refreshes. */
          onCardRefresh={() => setProfileNonce((n) => n + 1)}
        />
      ) : null}

      {cartPrompt ? (
        <div className="modal-scrim" role="presentation" onClick={keepCart}>
          <div
            className="modal modal-sale"
            role="dialog"
            aria-modal="true"
            aria-label="Start a new cart?"
            onClick={(e) => e.stopPropagation()}
          >
            <p className="modal-title">Start a new cart?</p>
            <p className="modal-note">
              This cart has {cartPrompt.count}{" "}
              {cartPrompt.count === 1 ? "item" : "items"}.{" "}
              {cartPrompt.toName
                ? `Keep them for ${cartPrompt.toName}?`
                : "Keep them?"}
            </p>
            <div className="modal-actions">
              <button className="modal-cancel" onClick={keepCart}>
                Keep items
              </button>
              <button className="modal-confirm go" onClick={emptyCart}>
                Empty cart
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* T51: the friction on Pay with nobody attached and no walk-in
          declared. The house confirm shape with the modal-x, since a
          dismissal here is an ordinary "not that": scrim, X and Escape
          leave the sale in shelf mode with nothing declared. Attach a
          client opens the same attach modal the header button does;
          Continue declares the walk-in and enters pay mode. */}
      {walkInPrompt ? (
        <div
          className="modal-scrim"
          role="presentation"
          onClick={cancelWalkInPrompt}
        >
          <div
            className="modal modal-sale modal-walkin"
            role="dialog"
            aria-modal="true"
            aria-label="No client attached"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              className="row-icon modal-x"
              aria-label="Close"
              onClick={cancelWalkInPrompt}
            >
              <CloseIcon />
            </button>
            <p className="modal-title">No client attached</p>
            <p className="modal-note">
              This will be recorded as a walk-in sale under the studio&apos;s
              walk-in account. Attach a client if you know who this is.
            </p>
            <div className="modal-actions">
              <button
                className="modal-cancel"
                onClick={() => {
                  setWalkInPrompt(false);
                  onRequestAttach();
                }}
              >
                Attach a client
              </button>
              <button
                className="modal-confirm go"
                onClick={() => {
                  setWalkInPrompt(false);
                  setWalkIn(true);
                  enterPay();
                }}
              >
                Continue as walk-in
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* T112: the Override dialog. T79's shape and T48's authorization;
          see src/app/OverrideDialog.tsx. It sells nothing itself: it
          hands back either an armed attempt (Mindbody has agreed to price
          the pass under this teacher's login) or the substitution Pete
          asked for, and the ordinary Pay flow does the selling. */}
      {overrideAsk !== null ? (
        <OverrideDialog
          target={overrideAsk}
          clientId={client?.id ?? null}
          onCancel={() => setOverrideAsk(null)}
          onArmed={(armed: OverrideArmed) => {
            const ask = overrideAsk;
            setOverrideAsk(null);
            if (ask === null) return;
            setOverride({
              mode: armed.mode,
              metadataId: ask.metadataId,
              pass: ask.name,
              refusal: ask.refusal,
              reason: armed.reason,
              teacher: armed.teacher,
              token: armed.token,
              substitute: armed.substitute,
            });
            /* The line goes on the ticket: the refused pass itself for an
               attempt, the substitute for a substitution. The substitute
               is looked up in the LIVE catalog first, so its ticket row,
               its sub-category and its stepper read like any other pass;
               the server's own figures stand in when the shelf does not
               hold it (it may be hidden from the shelf and still
               sellable). */
            const sub = armed.substitute;
            const item: ShelfItem | undefined =
              sub === null
                ? (catalog?.passes ?? []).find(
                    (p) => String(p.id) === ask.metadataId,
                  ) ??
                  cartNotice?.offers.find((o) => o.key === itemKey("Service", ask.metadataId))
                    ?.item
                : ((catalog?.passes ?? []).find(
                    (p) => String(p.id) === sub.metadataId,
                  ) ?? {
                    id: sub.metadataId,
                    name: sub.name,
                    price: sub.price,
                    taxExempt: sub.taxExempt,
                    taxRate: sub.taxRate,
                    type: "Service" as const,
                    categoryId: null,
                  });
            if (item !== undefined) addLines([{ item, quantity: 1 }]);
            /* addLines clears the notice, as every add does. The armed
               line above replaces it and says more. */
          }}
        />
      ) : null}

      {/* T92 (Pete: "when this is attempted, a popup should appear with an
          option to pay for another client or create a new client"): the
          pass tapped with nobody attached. Statically sized, the walk-in
          dialog's frame, X / scrim / Escape cancel and add nothing. */}
      {passPrompt !== null ? (
        <div className="modal-scrim" role="presentation" onClick={cancelPassPrompt}>
          <div
            className="modal modal-sale modal-passowner"
            role="dialog"
            aria-modal="true"
            aria-label="Who is this pass for?"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              className="row-icon modal-x"
              aria-label="Close"
              onClick={cancelPassPrompt}
            >
              <CloseIcon />
            </button>
            <p className="modal-title">Who is this pass for?</p>
            <p className="modal-note">
              A walk-in cannot buy a pass for themselves. Passes go on a
              Mindbody account.
            </p>
            <div className="modal-actions">
              <button
                className="modal-cancel"
                onClick={() => {
                  heldPass.current = passPrompt;
                  heldForNewClient.current = false;
                  setPassPrompt(null);
                  onRequestRecipient?.(PENDING_PASS_KEY, false);
                }}
              >
                Another client
              </button>
              <button
                className="modal-confirm go"
                onClick={() => {
                  heldPass.current = passPrompt;
                  heldForNewClient.current = true;
                  setPassPrompt(null);
                  onRequestNewClient();
                }}
              >
                New client
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* T92: the detach refused, with the lines that refused it. One way
          out (keep the client): the teacher removes those lines on the
          ticket if the client is really leaving the sale. */}
      {detachBlock !== null ? (
        <div className="modal-scrim" role="presentation" onClick={closeDetachBlock}>
          <div
            className="modal modal-sale modal-passowner"
            role="dialog"
            aria-modal="true"
            aria-label="The ticket holds a pass"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              className="row-icon modal-x"
              aria-label="Close"
              onClick={closeDetachBlock}
            >
              <CloseIcon />
            </button>
            <p className="modal-title">The ticket holds a pass</p>
            <p className="modal-note">
              {detachBlock.names.length === 1
                ? `${detachBlock.names[0]} is on this client's account, and a pass cannot be sold to a walk-in.`
                : `${detachBlock.names.length} passes are on this client's account, and a pass cannot be sold to a walk-in.`}{" "}
              Remove {detachBlock.names.length === 1 ? "the pass" : "the passes"} and
              detach, or keep the client on this sale.
            </p>
            <div className="modal-actions">
              {/* T243 (Pete: "there should be a button on the modal that
                  will remove it for them"): the same removal the ticket's
                  own X performs, for exactly the lines that refused the
                  detach (a line already gone is skipped, and a line for
                  someone else or a retail line is never touched), then
                  the same detach the client's X would have run. */}
              <button
                className="modal-confirm"
                disabled={charging}
                onClick={() => {
                  const present = new Set(cart.map((l) => l.key));
                  for (const key of detachBlock.keys) {
                    if (present.has(key)) removeLine(key);
                  }
                  closeDetachBlock();
                  onDetachClient();
                }}
              >
                {detachBlock.names.length === 1
                  ? "Remove the pass and detach"
                  : "Remove the passes and detach"}
              </button>
              <button className="modal-confirm go" onClick={closeDetachBlock}>
                Keep the client
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* T53: the opt-in gate, the walk-in dialog's shape. While the
          record is still being read it says so and waits; once read, an
          opted-in client never sees it (the effect above waves them
          through). Scrim, X and Escape dismiss without answering. */}
      {consentPrompt && client !== null ? (
        <div
          className="modal-scrim"
          role="presentation"
          onClick={consentBusy ? undefined : cancelConsentPrompt}
        >
          <div
            className="modal modal-sale modal-consent"
            role="dialog"
            aria-modal="true"
            aria-label="Email receipt?"
            aria-busy={consentBusy || !lookupLanded}
            onClick={(e) => e.stopPropagation()}
          >
            <button
              className="row-icon modal-x"
              aria-label="Close"
              disabled={consentBusy}
              onClick={cancelConsentPrompt}
            >
              <CloseIcon />
            </button>
            <p className="modal-title">Email receipt?</p>
            {!lookupLanded ? (
              <p className="modal-note">
                <span className="spinner" aria-label="working" /> Reading{" "}
                {client.name}&apos;s email settings...
              </p>
            ) : (
              <>
                <p className="modal-note consent-who">
                  <span className="consent-name">{client.name}</span>
                  {clientLookup.email ? (
                    <span className="consent-email">{clientLookup.email}</span>
                  ) : (
                    <span className="consent-email consent-none">
                      No email on file
                    </span>
                  )}
                </p>
                {!clientLookup.email ? (
                  <p className="consent-hint">
                    Add an email to their profile in Mindbody first; the
                    receipt has nowhere to go without one.
                  </p>
                ) : null}
                <div className="consent-opts">
                  <label
                    className={
                      clientLookup.email ? "consent-opt" : "consent-opt off"
                    }
                  >
                    <input
                      type="checkbox"
                      checked={consentAccount && Boolean(clientLookup.email)}
                      disabled={!clientLookup.email || consentBusy}
                      onChange={(e) => setConsentAccount(e.target.checked)}
                    />
                    <span>Send receipts and account emails</span>
                  </label>
                  <label className="consent-opt">
                    <input
                      type="checkbox"
                      checked={consentPromo}
                      disabled={consentBusy}
                      onChange={(e) => setConsentPromo(e.target.checked)}
                    />
                    <span>Send studio news and offers</span>
                  </label>
                </div>
                {consentError ? (
                  <div className="sale-stop consent-error" role="alert">
                    Could not save the opt-in: {consentError}
                  </div>
                ) : null}
                <div className="modal-actions">
                  <button
                    className="modal-cancel"
                    disabled={consentBusy}
                    onClick={skipConsent}
                  >
                    {consentError ? "Continue without" : "Not now"}
                  </button>
                  <button
                    className="modal-confirm go"
                    disabled={consentBusy}
                    onClick={() => void saveConsent()}
                  >
                    {consentBusy ? (
                      <span className="spinner" aria-label="saving" />
                    ) : consentError ? (
                      "Try again"
                    ) : (
                      "Save and continue"
                    )}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      ) : null}

      {/* T38: Clear cart's confirmation. Same idiom as the dialog above,
          with the stop pairing on the confirm because this one IS
          destructive and was asked for deliberately. Scrim and Escape
          cancel; nothing but the confirm button empties. */}
      {/* T95: the gift card amount box. Pete: "when it's clicked a box
          pops up where the teacher must enter the amount (there should be
          preset buttons as well as a number pad)."

          T96: the pad is FREE, because the site has one product Mindbody
          prices from the amount paid, so any figure from $1.00 to
          $1,000.00 is a card it can sell, cents and all; the effect line
          says what Done would do or why it will not, and both limits are
          refused in words. A site with no editable product keeps T95's
          behaviour exactly: Done resolves to a fixed product of exactly
          the typed value, or the box names the amounts this studio sells
          and adds nothing. T107 took the preset buttons out (the products
          are cells in the grid since T104), so the pad is the pad. One
          fixed size, the T82 keypad idiom, the T36 modal shape. Scrim,
          Cancel and Escape leave the ticket exactly as it was. */}
      {/* T104, Pete: "the individual gift card types should be in the
          grid, not in a pop up modal. there is no need for the modal."
          T101's LIST state is gone: the products are cells in the grid
          now. What is left is the state that cannot be a cell, because an
          amount is never typed into a text field in this app (CLAUDE.md,
          T35): the keypad, opened by the Custom amount cell and by T100's
          offer, which arrives with a figure already in hand. One state,
          one fixed size. */}
      {/* T256: the Add credit keypad. The T82 keypad idiom and the gift
          card pad's shape: the figure, the keys, one effect line, Done and
          Cancel. Scrim, Cancel and Escape leave the ticket as it was. */}
      {creditSell !== null ? (
        <div className="modal-scrim" role="presentation" onClick={closeCreditSell}>
          <div
            className="modal modal-amount modal-pad"
            role="dialog"
            aria-modal="true"
            aria-label="Account credit"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="pad-left">
              <p className="modal-title pad-head">
                <span className="pad-kicker">Account credit</span>
                <span className="pad-entered-amt">
                  {money(creditEntryCents / 100)}
                </span>
              </p>
              <p
                className={
                  creditEntryCents > 0 && !creditOk
                    ? "pad-change gift-note gift-bad"
                    : "pad-change gift-note muted-note"
                }
              >
                {creditWhy ?? creditNote}
              </p>
            </div>
            <div className="pad-keys">
              {["1", "2", "3", "4", "5", "6", "7", "8", "9", "00", "0"].map(
                (k) => (
                  <button key={k} className="pad-key" onClick={() => creditTap(k)}>
                    {k}
                  </button>
                ),
              )}
              <button
                className="pad-key del"
                aria-label="Delete last digit"
                title="Delete"
                onClick={() => creditTap("back")}
              >
                <BackspaceIcon />
              </button>
            </div>
            <div className="modal-actions">
              <button
                className="modal-confirm go"
                disabled={!creditOk || creditWhy !== null}
                onClick={() => addCredit(creditEntryCents)}
              >
                Done
              </button>
              <button className="modal-cancel" onClick={closeCreditSell}>
                Cancel
              </button>
            </div>
            {freeOffered ? (
              /* T259 (Pete, 2026-11-19): credit GIVEN, not sold. The
                 teacher's own PIN (the `credit` purpose) and a required
                 reason, then the ticket carries it alone at $0.00. */
              <div className="credit-free">
                <button
                  className="credit-free-btn"
                  aria-disabled={freeWhy !== null}
                  title={freeWhy ?? "Give this credit at no charge, with a reason"}
                  onClick={() => {
                    if (freeWhy !== null) return;
                    setFreeAsk(creditEntryCents);
                  }}
                >
                  Give at no charge
                </button>
                <p
                  className={
                    freeWhy !== null && creditEntryCents > 0
                      ? "credit-free-why gift-bad"
                      : "credit-free-why muted-note"
                  }
                >
                  {freeWhy ??
                    `${money(creditEntryCents / 100)} onto their account and nothing taken. Needs ${withPin ? "your PIN and " : ""}a reason.`}
                </p>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
      {freeAsk !== null && typeof document !== "undefined" ? createPortal(
        /* Portalled to the body, like the waiver pad it is on the roster:
           inside the sale overlay (which ends at the nav bar) the PIN pad
           and the reason do not fit an iPad's height. */
        <WaiverOverrideDialog
          flow="checkin"
          name={`${money(freeAsk / 100)} onto ${client?.name ?? "the client"}'s account`}
          copy={{
            purpose: NO_CHARGE_PURPOSE,
            kicker: "Give credit (no charge)",
            title: `Give ${money(freeAsk / 100)} credit`,
            sub: "No money is taken. Your name and the reason are recorded on their profile.",
            placeholder: "Why is this credit free?",
          }}
          onCancel={() => setFreeAsk(null)}
          onArmed={armFree}
        />,
        document.body,
      ) : null}

      {giftSell !== null ? (
        <div className="modal-scrim" role="presentation" onClick={closeGiftSell}>
          <div
            className="modal modal-amount modal-pad"
            role="dialog"
            aria-modal="true"
            aria-label="Gift card"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="pad-left">
              <p className="modal-title pad-head">
                <span className="pad-kicker">Gift card</span>
                <span className="pad-entered-amt">
                  {money(giftEntryCents / 100)}
                </span>
              </p>
              {/* T107, Pete: "gift card presets after i press Custom
                  look awful. why are they even there? the custom modal is
                  for custom amounts. not preset amounts. remove them."
                  The chips were here from T95, when this modal was the
                  only way to sell a gift card. T104 gave every product
                  its own cell in the grid, so the chips became a second,
                  worse copy of the shelf squeezed into a keypad dialog,
                  with the studio's long names wrapping and clipping. What
                  is left is the pad: the kicker, the figure, the keys,
                  one effect line, Done and Cancel. The RESOLUTION rule
                  did not move (giftPresetMatch): a typed figure that
                  equals a fixed product's value still sells through THAT
                  product while its price is its value, so Mindbody still
                  records the product the studio configured. It just has
                  no lit chip to show for it, which makes the effect line
                  the only thing that says what Done will do. */}
              <p
                className={
                  giftEntryCents > 0 && giftResolved === null
                    ? "pad-change gift-note gift-bad"
                    : "pad-change gift-note muted-note"
                }
              >
                {giftNote()}
              </p>
            </div>

            <div className="pad-keys">
              {["1", "2", "3", "4", "5", "6", "7", "8", "9", "00", "0"].map(
                (k) => (
                  <button
                    key={k}
                    className="pad-key"
                    onClick={() => giftSellTap(k)}
                  >
                    {k}
                  </button>
                ),
              )}
              <button
                className="pad-key del"
                aria-label="Delete last digit"
                title="Delete"
                onClick={() => giftSellTap("back")}
              >
                <BackspaceIcon />
              </button>
            </div>

            <div className="modal-actions">
              <button
                className="modal-confirm go"
                disabled={giftResolved === null}
                onClick={() =>
                  giftResolved === null
                    ? undefined
                    : addGiftCard(giftResolved.product, giftResolved.amount)
                }
              >
                Done
              </button>
              <button className="modal-cancel" onClick={closeGiftSell}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* T101: the quantity pad, opened from a ticket row's quantity or
          from a shelf card's. The T82 keypad idiom, counting whole units:
          no dot, no sign, so the only things left to refuse are the two
          bounds and an empty entry, each in words, with Done off until
          the figure is one the server will also accept. */}
      {qtyPad !== null ? (
        <div className="modal-scrim" role="presentation" onClick={closeQtyPad}>
          <div
            className="modal modal-amount modal-pad"
            role="dialog"
            aria-modal="true"
            aria-label="Quantity"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="pad-left">
              <p className="modal-title pad-head">
                <span className="pad-kicker">Quantity</span>
                <span
                  className={
                    qtyEntry === ""
                      ? "pad-entered-amt pad-entered-held"
                      : "pad-entered-amt"
                  }
                >
                  {qtyEntry === "" ? (qtyHeld ?? 1) : qtyEntry}
                </span>
              </p>
              <p className="qty-pad-name" title={qtyPad.name}>
                {qtyPad.name}
              </p>
              <p
                className={
                  qtyEntry !== "" && !qtyOk
                    ? "pad-change gift-note gift-bad"
                    : "pad-change gift-note muted-note"
                }
              >
                {qtyNote()}
              </p>
            </div>

            <div className="pad-keys">
              {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((k) => (
                <button
                  key={k}
                  className="pad-key"
                  onClick={() => qtyTap(k)}
                >
                  {k}
                </button>
              ))}
              <button
                className="pad-key pad-key-wide"
                onClick={() => qtyTap("0")}
              >
                0
              </button>
              <button
                className="pad-key del"
                aria-label="Delete last digit"
                title="Delete"
                onClick={() => qtyTap("back")}
              >
                <BackspaceIcon />
              </button>
            </div>

            <div className="modal-actions">
              <button
                className="modal-confirm go"
                /* T101 review: and off whenever the row's own stepper is
                   off, so this pad cannot be the one control that edits a
                   ticket being charged, part sold or already settled. The
                   effect above closes it on the same test; this is the
                   same rail on the tap itself. */
                disabled={!qtyOk || !rowsEditable}
                onClick={() => {
                  if (qtyValue === null || !qtyOk || !rowsEditable) return;
                  setLineQuantity(qtyPad.key, qtyValue);
                  setQtyPad(null);
                }}
              >
                Done
              </button>
              <button className="modal-cancel" onClick={closeQtyPad}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {clearPrompt !== null ? (
        <div className="modal-scrim" role="presentation" onClick={cancelClear}>
          <div
            className="modal modal-sale"
            role="dialog"
            aria-modal="true"
            aria-label="Clear the cart?"
            onClick={(e) => e.stopPropagation()}
          >
            <p className="modal-title">Clear the cart?</p>
            <p className="modal-note">
              {clearPrompt === 1
                ? "This removes the one item rung up."
                : `This removes all ${clearPrompt} items rung up.`}
              {client ? ` ${client.name} stays attached.` : ""}
            </p>
            <div className="modal-actions">
              <button className="modal-cancel" onClick={cancelClear}>
                Keep items
              </button>
              <button className="modal-confirm" onClick={confirmClear}>
                Clear cart
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
