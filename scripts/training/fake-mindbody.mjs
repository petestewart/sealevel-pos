/**
 * A FAKE Mindbody Public API v6, for training screenshots only.
 *
 * Serves invented classes, students, passes and products so the real app
 * can be run and photographed without touching the studio's account. It
 * holds its state in memory: a check-in flips a visit, a booking adds
 * one, a new client is appended, and a restart puts everything back.
 *
 * Nothing here is a model of Mindbody's behaviour beyond what the app
 * reads. It is NOT a test double and nothing should rely on it.
 *
 *   node scripts/training/fake-mindbody.mjs        # listens on :4010
 *   MINDBODY_API_BASE_URL=http://localhost:4010/public/v6 npm run dev
 */

import http from "node:http";

const PORT = Number(process.env.FAKE_MB_PORT ?? 4010);
const TZ = "America/Los_Angeles";
const TAX = 0.1035;

/* ---------- time ---------------------------------------------------- */

function wall(d) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(d);
  const g = (t) => parts.find((p) => p.type === t)?.value ?? "00";
  return `${g("year")}-${g("month")}-${g("day")}T${g("hour")}:${g("minute")}:${g("second")}`;
}
const MIN = 60_000;
const now = new Date();
/* The "current" class starts at the next quarter hour, at least 10 min out. */
const anchor = new Date(Math.ceil((now.getTime() + 10 * MIN) / (15 * MIN)) * 15 * MIN);
const at = (mins) => wall(new Date(anchor.getTime() + mins * MIN));
const day = (offsetDays) => wall(new Date(now.getTime() + offsetDays * 86_400_000)).slice(0, 10);

/* ---------- staff ---------------------------------------------------- */

const staff = [
  { Id: 100000140, FirstName: "Sealevel", LastName: "API", Active: true, ClassTeacher: false },
  { Id: 100000201, FirstName: "Maya", LastName: "Chen", Active: true, ClassTeacher: true },
  { Id: 100000202, FirstName: "Jordan", LastName: "Reyes", Active: true, ClassTeacher: true },
  { Id: 100000203, FirstName: "Priya", LastName: "Nair", Active: true, ClassTeacher: true },
];
const staffName = (s) => ({ ...s, Name: `${s.FirstName} ${s.LastName}` });
const logins = {
  "maya@sealevelhotyoga.com": 100000201,
  "jordan@sealevelhotyoga.com": 100000202,
  "priya@sealevelhotyoga.com": 100000203,
};

/* ---------- catalog -------------------------------------------------- */

const services = [
  { Id: "s1", ProductId: 1001, Name: "Drop In", Price: 25, OnlinePrice: 25, TaxRate: 0, Count: 1, Type: "Series", RevenueCategory: "Classes" },
  { Id: "s2", ProductId: 1002, Name: "5 Class Series", Price: 115, OnlinePrice: 115, TaxRate: 0, Count: 5, Type: "Series", RevenueCategory: "Classes" },
  { Id: "s3", ProductId: 1003, Name: "10 Class Series", Price: 210, OnlinePrice: 210, TaxRate: 0, Count: 10, Type: "Series", RevenueCategory: "Classes" },
  { Id: "s4", ProductId: 1004, Name: "New Student 2 Week Unlimited", Price: 49, OnlinePrice: 49, TaxRate: 0, Count: 999, Type: "Series", IsIntroOffer: true, RevenueCategory: "Classes" },
  { Id: "s5", ProductId: 1005, Name: "Month Unlimited", Price: 189, OnlinePrice: 189, TaxRate: 0, Count: 999, Type: "Series", RevenueCategory: "Classes" },
  { Id: "s6", ProductId: 1006, Name: "Guest Pass (for auto-debit members)", Price: 0, OnlinePrice: 0, TaxRate: 0, Count: 1, Type: "Series", RevenueCategory: "Classes" },
  { Id: "s7", ProductId: 1007, Name: "Towel Rental", Price: 3, OnlinePrice: 3, TaxRate: TAX, Count: 1, Type: "Series", RevenueCategory: "Towel and Mat" },
  { Id: "s8", ProductId: 1008, Name: "Mat Rental", Price: 3, OnlinePrice: 3, TaxRate: TAX, Count: 1, Type: "Series", RevenueCategory: "Towel and Mat" },
];
/* T220: the Welcome Back pass and three promotion codes for it, only with
 * FAKE_MB_PROMO=1. WB-GOOD takes $28 off 581 once (a real checkout spends
 * it); WB-OLD has expired; anything else is unknown. The refusal words
 * are invented: what Mindbody really says is the sandbox probe's job. */
const PROMO = process.env.FAKE_MB_PROMO === "1";
if (PROMO) {
  services.push(
    { Id: "000581", ProductId: 581, Name: "Welcome Back \u2013 2 Weeks Unlimited ($49)", Price: 49, OnlinePrice: 49, TaxRate: 0, Count: 99999, Type: "Unlimited", IsIntroOffer: true, IntroOfferType: "NewAndExistingClients", RevenueCategory: "Classes" },
  );
}
/* T221: per-client refusals, the shapes site 471 answered live: an intro
 * offer for a client who is not new, a once-per-client offer already
 * used, a members-only pass. Jordan Kim (10110) and Taylor Brooks (10107)
 * are returning students; everyone else is new. */
const clientRefusals = PROMO
  ? {
      "10110:581": "Client has hit the purchase count for this intro series.",
      "10110:1004": "Only new clients qualify for this intro series.",
      "10107:1004": "Only new clients qualify for this intro series.",
    }
  : {};
const promoCodes = {
  "WB-GOOD": { off: 28, item: "581", used: false },
  "WB-OLD": { off: 28, item: "581", expired: true },
  /* T298: BLACK26 as site 471 answered it on 2026-11-23: 15% off passes,
   * nothing off retail (a 200 with no discount, not a refusal), reusable. */
  BLACK26: { pct: 15 },
};
/** The refusal for a code on this cart, or null when it applies. */
function promoRefusal(code, lines) {
  const c = promoCodes[code];
  if (!c) return "Invalid promotion code.";
  if (c.pct) return null;
  if (c.expired) return "This promotion code has expired.";
  if (c.used) return "This promotion code has reached its maximum number of uses.";
  if (!lines.some((l) => String(l.found?.ProductId) === c.item)) return "The promotion code does not apply to any item in the cart.";
  return null;
}

/* T219: a workshop sold as two passes, with a course to sign the buyer up
 * for. Only with FAKE_MB_WORKSHOP=1, so the training screenshots' shelf
 * does not change under them. */
const WORKSHOP = process.env.FAKE_MB_WORKSHOP === "1";
if (WORKSHOP) {
  services.push(
    { Id: "s9", ProductId: 1009, Name: "Gratitude Yin Sound Bath", Price: 45, OnlinePrice: 45, TaxRate: 0, Count: 1, Type: "Series", RevenueCategory: "Workshops" },
    { Id: "s10", ProductId: 1010, Name: "Gratitude Yin Sound Bath (Members)", Price: 35, OnlinePrice: 35, TaxRate: 0, Count: 1, Type: "Series", RevenueCategory: "Workshops" },
  );
}
const products = [
  { Id: "p100", ProductId: 2001, Name: "Water Bottle (1L)", Price: 3, OnlinePrice: 3, TaxRate: TAX, CategoryId: 36 },
  { Id: "p101", ProductId: 2002, Name: "Coconut Water", Price: 4.5, OnlinePrice: 4.5, TaxRate: TAX, CategoryId: 36 },
  { Id: "p102", ProductId: 2003, Name: "Electrolyte Packet", Price: 2, OnlinePrice: 2, TaxRate: TAX, CategoryId: 36 },
  /* T256: the item beside ADD CREDIT on Pete's screenshot, $3.62 + tax = $4.00. */
  { Id: "p104", ProductId: 2005, Name: "Boxed Water", Price: 3.62, OnlinePrice: 3.62, TaxRate: TAX, CategoryId: 36 },
  { Id: "p103", ProductId: 2004, Name: "Kombucha", Price: 5, OnlinePrice: 5, TaxRate: TAX, CategoryId: 36 },
  { Id: "p200", ProductId: 2101, Name: "Sealevel Tank Top", Price: 32, OnlinePrice: 32, TaxRate: TAX, CategoryId: 26 },
  { Id: "p201", ProductId: 2102, Name: "Sealevel Shorts", Price: 38, OnlinePrice: 38, TaxRate: TAX, CategoryId: 26 },
  { Id: "p300", ProductId: 2201, Name: "Yoga Mat Towel", Price: 45, OnlinePrice: 45, TaxRate: TAX, CategoryId: 32 },
  { Id: "p301", ProductId: 2202, Name: "Studio Yoga Mat", Price: 68, OnlinePrice: 68, TaxRate: TAX, CategoryId: 32 },
  /* T297: the card processing fee, $0.01 a unit, tax exempt, in no
   * counter category, filed as live 589 is since 2026-11-24 ("Fees" 100002, TaxRate 0): POS_CARD_FEE_PRODUCT_ID=p900. */
  { Id: "p900", ProductId: 2900, Name: "Credit card fee (2.6%: 0.01)", Price: 0.01, OnlinePrice: 0.01, TaxRate: 0, CategoryId: 100002, SecondaryCategoryId: 0 },
  /* The studio's own Rentals category (100001, 2026-11-24). */
  { Id: "p950", ProductId: 2950, Name: "Mat & Towel COMBO", Price: 4.52, OnlinePrice: 4.52, TaxRate: TAX, CategoryId: 100001 },
];
/* T302: the rest of the fee family, as on 471: one untaxed product per
 * amount, $0.02 to $0.26, in the fee product's own category. */
for (let c = 2; c <= 26; c++) {
  products.push({
    Id: `p9${String(c).padStart(2, "0")}x`, ProductId: 2900 + c,
    Name: `Credit card fee (2.6%: 0.${String(c).padStart(2, "0")})`,
    Price: c / 100, OnlinePrice: c / 100, TaxRate: 0, CategoryId: 100002, SecondaryCategoryId: 0,
  });
}
const contracts = [
  {
    Id: 347,
    Name: "Monthly Committed Membership",
    FirstPaymentAmountTotal: 149,
    RecurringPaymentAmountTotal: 149,
    TotalContractAmountTotal: 1788,
    AutopayEnabled: true,
    AutopaySchedule: { FrequencyType: "SetNumberOfAutopays", FrequencyValue: 1, FrequencyTimeUnit: "Monthly" },
    NumberOfAutopays: 12,
    ClientsChargedOn: "OnSaleDate",
    AgreementTerms:
      "<p>This membership renews monthly for twelve months at $149.00 per month, charged to the card on file on the same day each month.</p><p>After twelve months it continues month to month until cancelled in writing with 30 days notice.</p>",
    SoldOnline: true,
  },
];
const giftcards = [
  { Id: 282, ProductId: 282, Description: "Gift Card (Custom Amount)", CardValue: 0, SalePrice: 0, EditableByConsumer: true, SoldOnline: true, LocationIds: [1] },
  { Id: 283, ProductId: 283, Description: "Single Class Gift Card", CardValue: 25, SalePrice: 25, EditableByConsumer: false, SoldOnline: true, LocationIds: [1] },
  { Id: 284, ProductId: 284, Description: "Five Class Gift Card", CardValue: 115, SalePrice: 115, EditableByConsumer: false, SoldOnline: true, LocationIds: [1] },
];
const allItems = () => [
  ...services.map((s) => ({ ...s, _kind: "Service" })),
  ...products.map((p) => ({ ...p, _kind: "Product" })),
];

/* ---------- clients -------------------------------------------------- */

let uniq = 900000;
function client(id, first, last, extra = {}) {
  return {
    Id: String(id),
    UniqueId: ++uniq,
    FirstName: first,
    LastName: last,
    Email: `${first}.${last}`.toLowerCase().replace(/[^a-z.]/g, "") + "@example.com",
    MobilePhone: "(206) 555-01" + String(uniq % 100).padStart(2, "0"),
    Status: "Active",
    Active: true,
    Liability: { IsReleased: true, AgreementDate: "2025-03-14T10:12:00", ReleasedBy: null },
    AccountBalance: 0,
    MembershipIcon: 0,
    RedAlert: null,
    YellowAlert: null,
    Notes: null,
    BirthDate: null,
    CreationDate: "2025-03-14T10:12:00",
    /* T216's star: a date before today means "been before". The two
     * first-timers below override it with null, which is what a client
     * who has never taken a class carries. */
    FirstClassDate: "2025-03-14T00:00:00",
    SendAccountEmails: true,
    SendAccountTexts: false,
    SendPromotionalEmails: true,
    SendPromotionalTexts: false,
    SendScheduleEmails: true,
    SendScheduleTexts: false,
    ...extra,
  };
}
const clients = [
  client(10199, "Counter", "Walk-in"),
  client(10101, "Alex", "Morgan", { MembershipIcon: 1 }),
  client(10102, "Sam", "Okafor"),
  client(10103, "Riley", "Thompson", { YellowAlert: "Bad left knee, offer a block" }),
  client(10104, "Dana", "Whitfield", { MembershipIcon: 1, AccountBalance: -12.5 }),
  client(10105, "Chris", "Albright", { Liability: { IsReleased: false }, FirstClassDate: null }),
  client(10106, "Jamie", "Ortiz", { RedAlert: "Front desk: ask Jamie to update the card on file before class" }),
  client(10107, "Taylor", "Brooks"),
  client(10108, "Morgan", "Lee", { MembershipIcon: 1 }),
  client(10109, "Casey", "Park"),
  client(10110, "Jordan", "Kim", { Notes: "Prefers the back row. Training for a marathon." }),
  client(10111, "Avery", "Santos"),
  client(10112, "Quinn", "Delgado"),
  client(10113, "Devon", "Hart", { MembershipIcon: 1 }),
  client(10114, "Elena", "Petrova"),
  client(10115, "Noah", "Bennett"),
  client(10116, "Dennis", "Carver", { FirstClassDate: null }),
  client(10117, "Denise", "Fowler", { Liability: { IsReleased: false } }),
  client(10118, "Sofia", "Marquez"),
  client(10119, "Liam", "O'Connell"),
  client(10120, "Harper", "Nguyen"),
];
/* T257: FAKE_MB_SHARED_ID=1 puts a second, inactive record under Sam
 * Okafor's id 10102, as 10814 was on site 471 (T114), so a screen can be
 * seen refusing to guess. Off by default. */
if (process.env.FAKE_MB_SHARED_ID === "1") {
  clients.push(client(10102, "Kati", "Oldrecord", { Status: "Inactive", Active: false }));
}
const byId = (id) => clients.find((c) => c.Id === String(id));

/* Each client's passes (ClientServices). */
let csId = 50000;
function pass(clientId, productId, remaining, extra = {}) {
  const svc = services.find((s) => s.ProductId === productId);
  return {
    Id: ++csId,
    ClientId: String(clientId),
    ProductId: productId,
    Name: svc.Name,
    Count: svc.Count,
    Remaining: remaining,
    Current: true,
    ActiveDate: day(-20) + "T00:00:00",
    ExpirationDate: day(70) + "T00:00:00",
    PaymentDate: day(-20) + "T09:41:00",
    Program: { Id: 1, Name: "Classes" },
    ...extra,
  };
}
const exp = (d) => ({ ExpirationDate: day(d) + "T00:00:00" });
const clientServices = [
  pass(10101, 1005, 999, exp(23)),
  pass(10102, 1003, 6, exp(88)),
  pass(10103, 1002, 1, exp(12)),
  pass(10104, 1005, 999, exp(17)),
  pass(10106, 1003, 3, exp(51)),
  pass(10108, 1005, 999),
  pass(10108, 1006, 1, { ExpirationDate: day(40) + "T00:00:00" }),
  pass(10109, 1004, 999, { ExpirationDate: day(9) + "T00:00:00" }),
  pass(10110, 1002, 4, exp(64)),
  pass(10111, 1003, 8, exp(120)),
  pass(10113, 1005, 999, exp(6)),
  pass(10114, 1001, 1, exp(30)),
  pass(10118, 1003, 2, exp(45)),
  pass(10120, 1002, 3, exp(33)),
];
const contractsHeld = {
  10101: [{ Id: 7001, ContractName: "Monthly Committed Membership", StartDate: day(-200) + "T00:00:00", EndDate: day(165) + "T00:00:00", AgreementDate: day(-200) + "T00:00:00" }],
  10104: [{ Id: 7002, ContractName: "Monthly Committed Membership", StartDate: day(-90) + "T00:00:00", EndDate: day(275) + "T00:00:00", AgreementDate: day(-90) + "T00:00:00" }],
};
const cards = {
  10101: { CardType: "Visa", LastFour: "4242", ExpMonth: "08", ExpYear: "2028", CardHolder: "Alex Morgan" },
  10102: { CardType: "Mastercard", LastFour: "5100", ExpMonth: "02", ExpYear: "2029", CardHolder: "Sam Okafor" },
  10103: { CardType: "Visa", LastFour: "3344", ExpMonth: "04", ExpYear: "2028", CardHolder: "Riley Thompson" },
  10107: { CardType: "Mastercard", LastFour: "8210", ExpMonth: "09", ExpYear: "2027", CardHolder: "Taylor Brooks" },
  10104: { CardType: "Visa", LastFour: "1881", ExpMonth: "11", ExpYear: "2027", CardHolder: "Dana Whitfield" },
  10106: { CardType: "Amex", LastFour: "0005", ExpMonth: "05", ExpYear: "2028", CardHolder: "Jamie Ortiz" },
  10110: { CardType: "Visa", LastFour: "7311", ExpMonth: "01", ExpYear: "2030", CardHolder: "Jordan Kim" },
  10116: { CardType: "Visa", LastFour: "9024", ExpMonth: "06", ExpYear: "2027", CardHolder: "Dennis Carver" },
};
for (const c of clients) {
  const card = cards[c.Id];
  if (card) c.ClientCreditCard = { ...card, Address: "", City: "", State: "", PostalCode: "98103" };
}

/* ---------- classes and visits -------------------------------------- */

const classDefs = [
  { Id: 30001, start: -300, len: 90, name: "Hot 26", teacher: 100000202, cap: 40 },
  { Id: 30002, start: -150, len: 60, name: "Hot 26 Fusion", teacher: 100000203, cap: 40 },
  { Id: 30003, start: 0, len: 90, name: "Hot 26", teacher: 100000201, cap: 40 },
  { Id: 30004, start: 120, len: 60, name: "Hot Flow", teacher: 100000202, cap: 4 },
  { Id: 30005, start: 240, len: 90, name: "Hot 26", teacher: 100000203, cap: 40 },
];
/* T219: the course, ClassScheduleId 743, sixteen days out at 7pm, and its
 * one session. `enrolled` is who addclienttoenrollment has booked. */
const enrollments = WORKSHOP
  ? [
      {
        Id: 743,
        ClassDescription: { Id: 9743, Name: "Gratitude Yin Sound Bath" },
        StartDate: `${day(16)}T00:00:00`,
        EndDate: `${day(16)}T00:00:00`,
        StartTime: "1900-01-01T19:00:00",
        EndTime: "1900-01-01T20:30:00",
        cap: 2,
        enrolled: [],
      },
    ]
  : [];
const enrollmentRow = (e) => ({
  Id: e.Id,
  ClassDescription: e.ClassDescription,
  StartDate: e.StartDate,
  EndDate: e.EndDate,
  StartTime: e.StartTime,
  EndTime: e.EndTime,
  Classes: [
    {
      Id: 124900 + (e.Id % 100),
      ClassScheduleId: e.Id,
      StartDateTime: `${e.StartDate.slice(0, 10)}T${e.StartTime.slice(11)}`,
      EndDateTime: `${e.EndDate.slice(0, 10)}T${e.EndTime.slice(11)}`,
      MaxCapacity: e.cap,
      TotalBooked: e.enrolled.length,
      IsCanceled: false,
    },
  ],
});
let visitSeq = 800000;
const visits = {}; /* classId -> visit[] */
function visit(classId, clientId, productId, signedIn = false) {
  const cs = productId
    ? clientServices.find((s) => s.ClientId === String(clientId) && s.ProductId === productId)
    : null;
  const c = byId(clientId);
  return {
    Id: ++visitSeq,
    ClassId: classId,
    ClientId: String(clientId),
    ClientUniqueId: c.UniqueId,
    Name: classDefs.find((d) => d.Id === classId).name,
    StartDateTime: at(classDefs.find((d) => d.Id === classId).start),
    SignedIn: signedIn,
    ServiceName: cs ? cs.Name : null,
    Service: cs ? { ...cs, Remaining: Math.max(cs.Remaining - 1, 0) } : null,
    LateCancelled: false,
    MakeUp: false,
  };
}
visits[30001] = [visit(30001, 10101, 1005, true), visit(30001, 10111, 1003, true), visit(30001, 10113, 1005, true)];
visits[30002] = [visit(30002, 10104, 1005, true), visit(30002, 10120, 1002, true)];
visits[30003] = [
  visit(30003, 10101, 1005, true),
  visit(30003, 10102, 1003, true),
  visit(30003, 10103, 1002),
  visit(30003, 10104, 1005),
  visit(30003, 10105, null),
  visit(30003, 10106, 1003),
  visit(30003, 10107, null),
  visit(30003, 10108, 1005),
  visit(30003, 10109, 1004),
  visit(30003, 10110, 1002),
];
visits[30004] = [
  visit(30004, 10111, 1003),
  visit(30004, 10113, 1005),
  visit(30004, 10114, 1001),
  visit(30004, 10118, 1003),
];
visits[30005] = [visit(30005, 10120, 1002)];
const waitlist = {}; /* classId -> entries */

function classRow(d) {
  const s = staff.find((x) => x.Id === d.teacher);
  const booked = (visits[d.Id] ?? []).filter((v) => !v.LateCancelled).length;
  return {
    Id: d.Id,
    ClassScheduleId: d.Id - 20000,
    StartDateTime: at(d.start),
    EndDateTime: at(d.start + d.len),
    IsCanceled: false,
    IsAvailable: booked < d.cap,
    MaxCapacity: d.cap,
    TotalBooked: booked,
    TotalSignedIn: (visits[d.Id] ?? []).filter((v) => v.SignedIn).length,
    WebCapacity: d.cap,
    TotalBookedWaitlist: (waitlist[d.Id] ?? []).length,
    ClassDescription: { Id: d.Id, Name: d.name, Program: { Id: 1, Name: "Classes" } },
    Staff: staffName(s),
    Location: { Id: 1, Name: "Fremont neighborhood, Seattle" },
  };
}

/* ---------- sales ---------------------------------------------------- */

const sales = [];
let saleSeq = 3100000;
/* T257: a few sales already on the books, so a profile's "Recent
 * purchases" has something to show: Alex Morgan (10101) has four in the
 * last month (one of two lines, one with a line returned, one paid two
 * ways) and one 50 days back, outside the default 30. Each ago() is a
 * studio wall-clock time that many days and hours before now. */
const ago = (days, hours = 0) => wall(new Date(now.getTime() - days * 86_400_000 - hours * 3_600_000));
const seeded = [
  { ClientId: "10101", SaleDateTime: ago(50), PurchasedItems: [{ Id: 1003, IsService: true, Description: "10 Class Series", Quantity: 1, UnitPrice: 210, TotalAmount: 210 }], Payments: [{ Type: "Visa", Amount: 210 }] },
  { ClientId: "10101", SaleDateTime: ago(21, 3), PurchasedItems: [{ Id: 1005, IsService: true, Description: "Month Unlimited", Quantity: 1, UnitPrice: 189, TotalAmount: 189 }], Payments: [{ Type: "Visa", Amount: 189 }] },
  { ClientId: "10101", SaleDateTime: ago(9, 5), PurchasedItems: [{ Id: 2001, IsService: true, BarcodeId: "p100", Description: "Water Bottle (1L)", Quantity: 2, UnitPrice: 3, TotalAmount: 6.62 }, { Id: 1007, IsService: true, Description: "Towel Rental", Quantity: 1, UnitPrice: 3, TotalAmount: 3.31 }], Payments: [{ Type: "Cash", Amount: 9.93 }] },
  { ClientId: "10101", SaleDateTime: ago(4, 2), PurchasedItems: [{ Id: 2101, IsService: true, BarcodeId: "p200", Description: "Sealevel Tank Top", Quantity: 1, UnitPrice: 32, TotalAmount: 35.31, Returned: true }], Payments: [{ Type: "Account", Amount: 35.31 }] },
  { ClientId: "10101", SaleDateTime: ago(1, 1), PurchasedItems: [{ Id: 2201, IsService: true, BarcodeId: "p300", Description: "Yoga Mat Towel", Quantity: 1, UnitPrice: 45, TotalAmount: 49.66 }], Payments: [{ Type: "Account", Amount: 20 }, { Type: "Cash", Amount: 29.66 }] },
  { ClientId: "10102", SaleDateTime: ago(12), PurchasedItems: [{ Id: 1003, IsService: true, Description: "10 Class Series", Quantity: 1, UnitPrice: 210, TotalAmount: 210 }], Payments: [{ Type: "Mastercard", Amount: 210 }] },
];
for (const x of seeded) sales.push({ Id: ++saleSeq, LocationId: 1, ...x });
/* The type word clientpurchases reports for a payment the app sent, and
 * its amount. Never the card number or anything else in Metadata. */
function paymentRow(p) {
  if (typeof p?.Amount === "number" && !p?.Metadata) return { Type: String(p.Type ?? "Payment"), Amount: p.Amount };
  const meta = typeof p?.Metadata === "string" ? (() => { try { return JSON.parse(p.Metadata); } catch { return {}; } })() : (p?.Metadata ?? {});
  const word = p?.Type === "Custom" ? (Number(meta.Id ?? meta.id) === 9 ? "Other" : Number(meta.Id ?? meta.id) === 7 ? "Comp/Guest" : "Custom") : { Cash: "Cash", StoredCard: "Visa", CreditCard: "Credit Card", DebitAccount: "Account", Comp: "Comp", GiftCard: "Gift Card" }[p?.Type] ?? String(p?.Type ?? "Payment");
  return { Type: word, Amount: Number(meta.Amount ?? meta.amount ?? 0) };
}
/* T257: POST /__fake/fail-purchases?n=1 makes the next N clientpurchases
 * reads answer a 500. Not part of any Mindbody API. */
let failPurchases = 0;
/* T274: see /__fake/short-sale. */
let shortSales = 0;
/* T259: POST /__fake/fail-paymenttypes?n=1 makes the next N
 * /site/paymenttypes reads answer a 500. Not part of any Mindbody API. */
let failPaymentTypes = 0;
function priceCart(body) {
  let sub = 0;
  let tax = 0;
  const lines = [];
  for (const it of body.Items ?? []) {
    const meta = it?.Item?.Metadata ?? {};
    const id = String(meta.Id ?? "");
    const found = allItems().find((x) => String(x.ProductId) === id || String(x.Id) === id);
    const qty = Number(it.Quantity ?? 1);
    const price = found ? found.Price : 0;
    sub += price * qty;
    tax += price * qty * (found?.TaxRate ?? 0);
    lines.push({ found, qty, id, type: it?.Item?.Type });
  }
  let disc = 0;
  for (const it of body.Items ?? []) {
    const d = Number(it?.DiscountAmount ?? 0);
    if (Number.isFinite(d)) disc += d;
  }
  /* T220: a promotion code's discount, on the line it is for. */
  if (typeof body.PromotionCode === "string" && promoCodes[body.PromotionCode]) {
    const c = promoCodes[body.PromotionCode];
    if (c.pct) {
      for (const l of lines) if (l.type === "Service") disc += ((l.found?.Price ?? 0) * l.qty * c.pct) / 100;
    } else {
      const hit = lines.find((l) => String(l.found?.ProductId) === c.item);
      if (hit) disc += Math.min(c.off, hit.found.Price * hit.qty);
    }
  }
  /* Tax on the discounted amount, proportionally (passes carry none). */
  const pctCode = typeof body.PromotionCode === "string" && promoCodes[body.PromotionCode]?.pct;
  if (sub > 0 && disc > 0 && !pctCode) tax = tax * ((sub - disc) / sub);
  const r = (n) => Math.round(n * 100) / 100;
  return { sub: r(sub), tax: r(tax), disc: r(disc), total: r(sub - disc + tax), lines };
}

/* ---------- the server ----------------------------------------------- */

function send(res, status, obj) {
  const text = JSON.stringify(obj);
  res.writeHead(status, { "content-type": "application/json" });
  res.end(text);
}
function all(params, key) {
  const out = [];
  for (const [k, v] of params) if (k.toLowerCase() === key.toLowerCase() || k.toLowerCase() === `request.${key.toLowerCase()}`) out.push(v);
  return out;
}
function one(params, key) {
  return all(params, key)[0] ?? null;
}
const page = (arr) => ({ PaginationResponse: { RequestedLimit: 200, RequestedOffset: 0, PageSize: arr.length, TotalResults: arr.length } });

const server = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    const url = new URL(req.url, "http://x");
    const path = url.pathname.replace(/^\/public\/v6/, "").toLowerCase();
    const q = url.searchParams;
    let body = {};
    try {
      body = raw ? JSON.parse(raw) : {};
    } catch {}
    try {
      handle(req.method, path, q, body, res);
    } catch (e) {
      console.error("[fake-mb] error", path, e);
      send(res, 500, { Error: { Message: String(e), Code: "Fake" } });
    }
  });
});

/* T253: a driver can make the next N real (not Test) checkouts answer a
 * 500, which the app reads as an unknown outcome, by POSTing
 * /__fake/fail-checkout?n=1. Not part of any Mindbody API. */
let failCheckouts = 0;
/* And POST /__fake/delay-checkout?ms=20000&n=1 holds the next N real
 * checkouts that long before answering (T253 review: a slow Mindbody). */
let delayCheckouts = { n: 0, ms: 0 };
/* T245: POST /__fake/refuse-execute?n=1 makes the next N updateclientvisit
 * calls carrying `Execute` answer a 400, as Mindbody refusing a late
 * cancel would. Not part of any Mindbody API. */
let refuseExecutes = 0;
/* T256: POST /__fake/fail-credit?n=1 makes the next N real account credit
 * purchases take the money and answer a 500 (an unknown outcome), and
 * POST /__fake/lose-credit?n=1 makes them book the sale and leave the
 * balance where it was. Not part of any Mindbody API. */
let failCredits = 0;
let refuseCheckouts = 0;
let loseCredits = 0;
/* And POST /__fake/delay-execute?ms=3000&n=1 holds the next N of them
 * that long, so the row's spinner can be seen. */
let delayExecutes = { n: 0, ms: 0 };

function handle(method, path, q, body, res) {
  console.log(`[fake-mb] ${method} ${path}${q.size ? "?" + q.toString().slice(0, 120) : ""}`);
  switch (path) {
    case "/__fake/fail-checkout": {
      failCheckouts = Number(q.get("n") ?? 1) || 0;
      return send(res, 200, { failCheckouts });
    }
    case "/__fake/fail-purchases": {
      failPurchases = Number(q.get("n") ?? 1) || 0;
      return send(res, 200, { failPurchases });
    }
    case "/__fake/void-sale": {
      /* T257: what a void in Mindbody's UI does to the list: the sale is
       * gone from clientpurchases. Not part of any Mindbody API. */
      const i = sales.findIndex((x) => String(x.Id) === String(q.get("id")));
      if (i >= 0) sales.splice(i, 1);
      return send(res, 200, { voided: i >= 0 });
    }
    case "/client/clientpurchases": {
      /* T257: the shape prod answered for sale 428528 (2026-11-18): one
       * record per purchased line with the whole Sale embedded,
       * SaleDateTime with a "Z" on wall-clock digits. Oldest first, so
       * the app's own sort is what puts the newest on top. */
      if (failPurchases > 0) {
        failPurchases -= 1;
        return send(res, 500, { Error: { Message: "Internal error (fake)", Code: "InternalError" } });
      }
      const id = String(one(q, "clientId") ?? "");
      const from = String(one(q, "startDate") ?? "0000").replace(/Z$/, "");
      const to = String(one(q, "endDate") ?? "9999").replace(/Z$/, "");
      const limit = Number(one(q, "limit") ?? 100) || 100;
      const offset = Number(one(q, "offset") ?? 0) || 0;
      const rows = [];
      for (const x of sales.slice().sort((a, b) => a.SaleDateTime.localeCompare(b.SaleDateTime))) {
        if (x.ClientId !== id || x.SaleDateTime < from || x.SaleDateTime > to) continue;
        const sale = {
          Id: x.Id,
          SaleDate: `${x.SaleDateTime.slice(0, 10)}T00:00:00Z`,
          SaleTime: x.SaleDateTime.slice(11),
          SaleDateTime: `${x.SaleDateTime}Z`,
          SalesRepId: null,
          ClientId: x.ClientId,
          PurchasedItems: x.PurchasedItems,
          LocationId: 1,
          Payments: (x.Payments ?? []).map(paymentRow),
        };
        for (const it of x.PurchasedItems) {
          const qty = Number(it.Quantity ?? 1);
          const price = Number(it.UnitPrice ?? it.Price ?? 0);
          const paid = typeof it.TotalAmount === "number" ? it.TotalAmount : Math.round(price * qty * 100) / 100;
          rows.push({ Sale: sale, Description: it.Description ?? it.Name ?? "Item", AccountPayment: false, Price: price, AmountPaid: paid, Discount: 0, Tax: 0, Returned: it.Returned === true, Quantity: qty });
        }
      }
      const pageRows = rows.slice(offset, offset + limit);
      return send(res, 200, { PaginationResponse: { RequestedLimit: limit, RequestedOffset: offset, PageSize: pageRows.length, TotalResults: rows.length }, Purchases: pageRows });
    }
    case "/__fake/fail-credit": {
      failCredits = Number(q.get("n") ?? 1) || 0;
      return send(res, 200, { failCredits });
    }
    case "/__fake/refuse-checkout": {
      refuseCheckouts = Number(q.get("n") ?? 1) || 0;
      return send(res, 200, { refuseCheckouts });
    }
    case "/__fake/lose-credit": {
      loseCredits = Number(q.get("n") ?? 1) || 0;
      return send(res, 200, { loseCredits });
    }
    case "/__fake/refuse-execute": {
      refuseExecutes = Number(q.get("n") ?? 1) || 0;
      return send(res, 200, { refuseExecutes });
    }
    case "/__fake/delay-execute": {
      delayExecutes = { n: Number(q.get("n") ?? 1) || 0, ms: Number(q.get("ms") ?? 3000) || 0 };
      return send(res, 200, delayExecutes);
    }
    case "/__fake/short-sale": {
      /* T274: the next N real checkouts RECORD their sale without its
       * last line (the answer is unchanged), so the sales log's read-back
       * has a planted difference to find. Not part of any Mindbody API. */
      shortSales = Number(q.get("n") ?? 1) || 0;
      return send(res, 200, { shortSales });
    }
    case "/__fake/delay-checkout": {
      delayCheckouts = { n: Number(q.get("n") ?? 1) || 0, ms: Number(q.get("ms") ?? 20000) || 0 };
      return send(res, 200, delayCheckouts);
    }
    case "/usertoken/issue": {
      const u = String(body.Username ?? "").toLowerCase();
      if (logins[u] && body.Password) {
        const s = staff.find((x) => x.Id === logins[u]);
        return send(res, 200, { TokenType: "Bearer", AccessToken: `tok-${s.Id}-${Date.now()}`, User: { Id: s.Id, FirstName: s.FirstName, LastName: s.LastName, Type: "Staff" } });
      }
      if (body.Password) {
        return send(res, 200, { TokenType: "Bearer", AccessToken: `tok-svc-${Date.now()}`, User: { Id: 100000140, FirstName: "Sealevel", LastName: "API", Type: "Staff" } });
      }
      return send(res, 401, { Error: { Message: "Staff identity authentication failed.", Code: "DeniedAccess" } });
    }
    case "/usertoken/revoke":
      return send(res, 200, {});
    case "/staff/staff": {
      const ids = all(q, "StaffIds").map(Number);
      const rows = (ids.length ? staff.filter((s) => ids.includes(s.Id)) : staff).map(staffName);
      return send(res, 200, { ...page(rows), StaffMembers: rows });
    }
    case "/staff/staffpermissions":
      return send(res, 200, {
        PermissionGroupName: "Front Desk",
        AllowedPermissions: ["LaunchSignInScreen", "BookClassesAndEventsWithoutPayment", "MakeSales", "CreateRetailTickets", "UseStoredCreditCards", "AddProductsOnRetailScreen"],
        DeniedPermissions: [],
        IpRestricted: false,
      });
    case "/site/sites":
      return send(res, 200, { Sites: [{ Id: 471, Name: "Sealevel Hot Yoga" }] });
    case "/site/liabilitywaiver":
      return send(res, 200, {
        LiabilityWaiver:
          "<p><b>Release of liability.</b> I understand that hot yoga is physical exercise in a heated room and carries a risk of injury, dehydration and heat illness.</p><p>I confirm that I am in good health, that I will drink water, rest when I need to, and tell the teacher about any injury or condition before class.</p><p>I release Sealevel Hot Yoga, its teachers and staff from liability for any injury arising from my participation, except where caused by gross negligence.</p><p>I agree to follow the teacher's instructions and the studio's policies.</p>",
      });
    case "/site/categories":
      return send(res, 200, { ...page([]), Categories: [] });
    case "/site/paymenttypes":
      /* T259: site 471's list holds 7 "Comp/Guest" and 9 "Other" among
       * others (prod, 2026-11-19); the app finds "Other" by NAME. */
      if (failPaymentTypes > 0) {
        failPaymentTypes -= 1;
        return send(res, 500, { Error: { Message: "Internal error (fake)", Code: "InternalError" } });
      }
      return send(res, 200, {
        PaymentTypes: [
          { Id: 1, PaymentTypeName: "Cash", Active: true, Fee: 0 },
          { Id: 2, PaymentTypeName: "Check", Active: true, Fee: 0 },
          { Id: 7, PaymentTypeName: "Comp/Guest", Active: true, Fee: 0 },
          { Id: 9, PaymentTypeName: "Other", Active: true, Fee: 0 },
        ],
      });
    case "/__fake/fail-paymenttypes": {
      failPaymentTypes = Number(q.get("n") ?? 1) || 0;
      return send(res, 200, { failPaymentTypes });
    }

    case "/class/classes": {
      const ids = all(q, "ClassIds").map(Number);
      const start = one(q, "StartDateTime");
      const end = one(q, "EndDateTime");
      let rows = classDefs.map(classRow);
      if (ids.length) rows = rows.filter((r) => ids.includes(r.Id));
      if (start) rows = rows.filter((r) => r.StartDateTime >= start.slice(0, 19));
      if (end) rows = rows.filter((r) => r.StartDateTime < end.slice(0, 19));
      return send(res, 200, { ...page(rows), Classes: rows });
    }
    case "/class/classvisits": {
      const id = Number(one(q, "ClassId"));
      const d = classDefs.find((x) => x.Id === id);
      return send(res, 200, { Class: { ...(d ? classRow(d) : {}), Visits: visits[id] ?? [] } });
    }
    case "/class/waitlistentries": {
      const ids = all(q, "ClassIds").map(Number);
      const rows = ids.flatMap((id) => waitlist[id] ?? []);
      return send(res, 200, { ...page(rows), WaitlistEntries: rows });
    }
    case "/class/addclienttoclass": {
      const classId = Number(body.ClassId);
      const c = byId(body.ClientId);
      if (!c) return send(res, 400, { Error: { Message: "Client not found.", Code: "InvalidParameter" } });
      if (body.Waitlist === true) {
        const entry = { Id: 60000 + Math.floor(Math.random() * 9999), ClassId: classId, RequestDateTime: wall(new Date()), Client: { Id: c.Id, UniqueId: c.UniqueId, FirstName: c.FirstName, LastName: c.LastName } };
        (waitlist[classId] ??= []).push(entry);
        return send(res, 200, { Visit: null, WaitlistEntryId: entry.Id });
      }
      const csIdWanted = body.ClientServiceId ? Number(body.ClientServiceId) : null;
      let cs = csIdWanted ? clientServices.find((s) => s.Id === csIdWanted) : clientServices.find((s) => s.ClientId === c.Id && s.Remaining > 0 && !/guest/i.test(s.Name));
      if (body.RequirePayment === false && !csIdWanted) cs = cs ?? null;
      const v = {
        Id: ++visitSeq,
        ClassId: classId,
        ClientId: c.Id,
        ClientUniqueId: c.UniqueId,
        Name: classDefs.find((d) => d.Id === classId)?.name,
        StartDateTime: at(classDefs.find((d) => d.Id === classId)?.start ?? 0),
        SignedIn: false,
        ServiceName: cs ? cs.Name : null,
        Service: cs ? { ...cs, Remaining: Math.max(cs.Remaining - 1, 0) } : null,
      };
      if (cs && cs.Remaining < 900) cs.Remaining -= 1;
      (visits[classId] ??= []).push(v);
      return send(res, 200, { Visit: v });
    }
    case "/enrollment/enrollments": {
      const ids = all(q, "ClassScheduleIds").map(Number);
      const rows = enrollments.filter((e) => !ids.length || ids.includes(e.Id)).map(enrollmentRow);
      return send(res, 200, { ...page(rows), Enrollments: rows });
    }
    case "/enrollment/addclienttoenrollment": {
      const e = enrollments.find((x) => x.Id === Number(body.ClassScheduleId));
      const c = byId(body.ClientId);
      if (!e) return send(res, 400, { Error: { Message: "Enrollment not found.", Code: "InvalidParameter" } });
      if (!c) return send(res, 400, { Error: { Message: "Client not found.", Code: "InvalidParameter" } });
      if (e.enrolled.includes(c.Id)) return send(res, 400, { Error: { Message: "The client is already enrolled.", Code: "ClientIsAlreadyBooked" } });
      if (body.Test !== true) e.enrolled.push(c.Id);
      console.log(`[fake-mb] enrolled ${c.Id} in ${e.Id}${body.Waitlist ? " (waiting list)" : ""}`);
      return send(res, 200, enrollmentRow(e));
    }
    case "/class/removeclientfromclass": {
      const classId = Number(body.ClassId);
      visits[classId] = (visits[classId] ?? []).filter((v) => v.ClientId !== String(body.ClientId));
      return send(res, 200, { Class: classRow(classDefs.find((d) => d.Id === classId)) });
    }
    case "/client/updateclientvisit": {
      for (const list of Object.values(visits)) {
        const v = list.find((x) => x.Id === Number(body.VisitId));
        if (v) {
          /* T242: `Test: true` validates and commits nothing (client.yml
           * UpdateClientVisitRequest), which is what the "Pay and check
           * in" dialog's per-pass check relies on. */
          if (body.Test === true) {
            if (body.ClientServiceId && !clientServices.some((s) => s.Id === Number(body.ClientServiceId))) {
              return send(res, 400, { Error: { Message: "Client service not found.", Code: "InvalidParameter" } });
            }
            return send(res, 200, { Visit: v });
          }
          /* T245: the execute codes (client.yml UpdateClientVisitRequest:
           * Cancel, Latecancel, Unlatecancel). A late cancel MARKS the
           * visit, as site 471's real one does: it stays on the class,
           * signed out, its pass still attached. Unlatecancel takes the
           * mark off. Cancel is not modelled. */
          if (typeof body.Execute === "string") {
            if (delayExecutes.n > 0 && !body.__delayed) {
              delayExecutes.n -= 1;
              const ms = delayExecutes.ms;
              setTimeout(() => handle("POST", "/client/updateclientvisit", q, { ...body, __delayed: true }, res), ms);
              return;
            }
            if (refuseExecutes > 0) {
              refuseExecutes -= 1;
              return send(res, 400, { Error: { Message: "Cancellation is outside allowed window.", Code: "InvalidParameter" } });
            }
            if (body.Execute === "Latecancel") {
              v.LateCancelled = true;
              v.SignedIn = false;
            } else if (body.Execute === "Unlatecancel") {
              v.LateCancelled = false;
            } else {
              return send(res, 400, { Error: { Message: `Execute ${body.Execute} is not supported by the fake.`, Code: "InvalidParameter" } });
            }
            console.log(`[fake-mb] visit ${v.Id} Execute=${body.Execute} keys=${Object.keys(body).filter((k) => k !== "__delayed").sort().join(",")}`);
            return send(res, 200, { Visit: v });
          }
          if (typeof body.SignedIn === "boolean") v.SignedIn = body.SignedIn;
          if (body.ClientServiceId) {
            const cs = clientServices.find((s) => s.Id === Number(body.ClientServiceId));
            if (cs) {
              v.ServiceName = cs.Name;
              v.Service = { ...cs, Remaining: Math.max(cs.Remaining - 1, 0) };
              if (cs.Remaining < 900) cs.Remaining -= 1;
            }
          }
          return send(res, 200, { Visit: v });
        }
      }
      return send(res, 400, { Error: { Message: "Visit not found.", Code: "InvalidParameter" } });
    }
    case "/client/addarrival":
      return send(res, 200, { ArrivalAdded: true });

    case "/client/clients": {
      const ids = all(q, "clientIds");
      const text = one(q, "searchText");
      let rows = clients;
      if (ids.length) rows = clients.filter((c) => ids.includes(c.Id));
      else if (text) {
        const t = text.toLowerCase().trim();
        rows = clients.filter((c) =>
          `${c.FirstName} ${c.LastName}`.toLowerCase().includes(t) ||
          c.LastName.toLowerCase().startsWith(t) ||
          c.Email.toLowerCase().includes(t),
        );
      }
      return send(res, 200, { ...page(rows), Clients: rows });
    }
    case "/client/clientservices": {
      const id = one(q, "ClientId");
      const rows = clientServices.filter((s) => s.ClientId === String(id) && s.Current !== false && (s.Remaining > 0));
      return send(res, 200, { ...page(rows), ClientServices: rows });
    }
    case "/client/clientcontracts": {
      const id = one(q, "ClientId");
      const rows = contractsHeld[id] ?? [];
      return send(res, 200, { ...page(rows), Contracts: rows });
    }
    case "/client/clientvisits": {
      const uniq = one(q, "UniqueClientId");
      const c = uniq ? clients.find((x) => String(x.UniqueId) === uniq) : byId(one(q, "ClientId"));
      const past = [];
      /* Days ago of each past visit, per client, so the roster's history
       * line varies: "3rd class this week", "5 visits in the last month",
       * "Last here 9/2", or nothing for a brand new student. */
      const pattern = {
        10101: [1, 2, 4, 9, 12], 10102: [2, 6, 13, 20], 10103: [3, 10, 17, 24, 27],
        10104: [1, 3, 5, 8], 10106: [12, 25], 10107: [65], 10108: [2, 4, 6, 9],
        10109: [1, 3], 10110: [5], 10111: [1, 8, 15], 10113: [2, 5, 7],
        10114: [40], 10118: [6, 14], 10120: [1, 4],
      }[c?.Id] ?? [];
      for (const [i, ago] of pattern.entries()) {
        past.push({ Id: 700000 + i, ClientId: c.Id, Name: i % 2 ? "Hot 26" : "Hot Flow", StartDateTime: day(-ago) + "T17:30:00", SignedIn: true, ServiceName: "10 Class Series" });
      }
      /* The first-class check (T217) asks oldest-first for everything up
       * to a class's start, so it also gets the client's bookings in
       * today's classes. The history line's call (no Order) gets only the
       * invented past, which keeps those lines as the guide shows them. */
      if (c && one(q, "Order")) {
        for (const list of Object.values(visits)) {
          for (const v of list) if (v.ClientId === c.Id) past.push(v);
        }
        const from = (one(q, "StartDate") ?? "").slice(0, 19);
        const to = (one(q, "EndDate") ?? "9999").slice(0, 19);
        const rows = past
          .filter((v) => v.StartDateTime >= from && v.StartDateTime <= to)
          .sort((a, b) => a.StartDateTime.localeCompare(b.StartDateTime))
          .slice(0, Number(one(q, "Limit") ?? 100));
        return send(res, 200, { ...page(rows), Visits: rows });
      }
      return send(res, 200, { ...page(past), Visits: past });
    }
    case "/client/requiredclientfields":
      return send(res, 200, { RequiredClientFields: ["FirstName", "LastName", "Email"] });
    case "/client/addclient": {
      const id = 10200 + clients.length;
      const c = client(id, body.FirstName ?? "New", body.LastName ?? "Client", {
        Email: body.Email ?? "",
        MobilePhone: body.MobilePhone ?? "",
        Liability: { IsReleased: false },
        CreationDate: wall(new Date()),
        FirstClassDate: null,
      });
      clients.push(c);
      return send(res, 200, { Client: c });
    }
    case "/client/updateclient": {
      const incoming = body.Client ?? {};
      const c = byId(incoming.Id);
      if (!c) return send(res, 400, { Error: { Message: "Client not found.", Code: "InvalidParameter" } });
      for (const [k, v] of Object.entries(incoming)) {
        if (k === "Id") continue;
        if (k === "Liability" || k === "LiabilityRelease") continue;
        c[k] = v;
      }
      if (incoming.LiabilityRelease === true) c.Liability = { IsReleased: true, AgreementDate: wall(new Date()) };
      return send(res, 200, { Client: c });
    }
    case "/client/addclientformulanote":
      return send(res, 400, { Error: { Message: "This site does not have formula notes enabled", Code: "InvalidParameter" } });
    case "/client/uploadclientdocument":
      return send(res, 200, { FileSize: 72, FileName: body.File?.FileName ?? "waiver.png" });

    case "/sale/services": {
      return send(res, 200, { ...page(services), Services: services.map((s) => ({ ...s, SellAtLocationIds: [1] })) });
    }
    case "/sale/products": {
      const cats = all(q, "categoryIds").map(Number);
      const ids = all(q, "productIds");
      const rows = products.filter(
        (p) => (!cats.length || cats.includes(p.CategoryId)) && (!ids.length || ids.includes(p.Id)),
      );
      return send(res, 200, { ...page(rows), Products: rows });
    }
    case "/sale/packages":
      return send(res, 200, { ...page([]), Packages: [] });
    case "/sale/contracts":
      return send(res, 200, { ...page(contracts), Contracts: contracts });
    case "/sale/giftcards":
      return send(res, 200, { ...page(giftcards), GiftCards: giftcards });
    case "/sale/giftcardbalance":
      return send(res, 200, { BarcodeId: one(q, "barcodeId"), RemainingBalance: 0 });
    case "/sale/checkoutshoppingcart": {
      if (body.Test !== true && !body.__delayed && delayCheckouts.n > 0) {
        delayCheckouts.n -= 1;
        setTimeout(() => handle(method, path, q, { ...body, __delayed: true }, res), delayCheckouts.ms);
        return;
      }
      /* T255 review: Stripe's decline test number declines a REAL
       * checkout with a 400, as a card Mindbody's processor refuses
       * would, so a split holding several cards can meet a refusal. */
      if (
        body.Test !== true &&
        (body.Payments ?? []).some(
          (pay) => pay?.Type === "CreditCard" && String(pay?.Metadata?.CreditCardNumber ?? "") === "4000000000000002",
        )
      ) {
        return send(res, 400, { Error: { Message: "Card declined (fake)", Code: "CardDeclined" } });
      }
      /* T256: POST /__fake/refuse-checkout?n=1 refuses the next N real
       * checkouts with a 400, as Mindbody refusing a cart would. */
      if (body.Test !== true && refuseCheckouts > 0) {
        refuseCheckouts -= 1;
        return send(res, 400, { Error: { Message: "Cart refused (fake)", Code: "InvalidParameter" } });
      }
      if (body.Test !== true && failCheckouts > 0) {
        failCheckouts -= 1;
        return send(res, 500, { Error: { Message: "Internal error (fake)", Code: "InternalError" } });
      }
      const p = priceCart(body);
      for (const l of p.lines) {
        const why = clientRefusals[`${body.ClientId}:${l.found?.ProductId}`];
        if (why) return send(res, 400, { Error: { Message: `mb.Core.BLL.ShoppingCart failed validation ${why}`, Code: "InvalidParameter" } });
      }
      if (typeof body.PromotionCode === "string") {
        const why = promoRefusal(body.PromotionCode, p.lines);
        if (why) return send(res, 400, { Error: { Message: why, Code: "InvalidParameter" } });
        if (body.Test !== true && !promoCodes[body.PromotionCode].pct) promoCodes[body.PromotionCode].used = true;
      }
      const purchased = p.lines.map((l) => ({
        Id: l.found?.ProductId ?? l.id,
        BarcodeId: l.found?.Id ?? null,
        Name: l.found?.Name ?? "Item",
        /* T254: live Mindbody says true for a retail product too (sale 428877). */
        IsService: true,
        Quantity: l.qty,
        Price: l.found?.Price ?? 0,
      }));
      const cart = {
        Id: `cart-${Date.now()}`,
        CartItems: p.lines.map((l) => ({ Item: { Id: l.found?.Id, ProductId: l.found?.ProductId, Name: l.found?.Name, Price: l.found?.Price, TaxRate: l.found?.TaxRate }, Quantity: l.qty })),
        SubTotal: p.sub,
        DiscountTotal: p.disc,
        TaxTotal: p.tax,
        GrandTotal: p.total,
      };
      if (body.Test === true) return send(res, 200, { ShoppingCart: cart });
      const saleId = ++saleSeq;
      /* T274: a sale's Payments read back the way Mindbody's SalePayment
       * does (sale.yml:4534: Type and Amount at the top), not in the
       * request's {Type, Metadata} shape, which no reader of a real sale
       * would ever see. */
      let recorded = purchased;
      if (shortSales > 0 && purchased.length > 0) {
        shortSales -= 1;
        recorded = purchased.slice(0, -1);
      }
      sales.push({ Id: saleId, ClientId: String(body.ClientId ?? ""), SaleDateTime: wall(new Date()), PurchasedItems: recorded, Payments: (body.Payments ?? []).map(paymentRow) });
      /* T250: an account payment comes off the account, below zero too,
       * so an overdraft reads back as the negative balance it left. */
      const payer = body.ClientId ? byId(body.ClientId) : null;
      for (const pay of body.Payments ?? []) {
        if (payer && pay?.Type === "DebitAccount") {
          const amt = Number(pay?.Metadata?.Amount ?? 0);
          payer.AccountBalance = Math.round(((payer.AccountBalance ?? 0) - amt) * 100) / 100;
        }
      }
      /* A pass sold becomes a ClientService the app re-reads. */
      for (const l of p.lines) {
        if (l.found?._kind === "Service" && body.ClientId) {
          clientServices.push(pass(body.ClientId, l.found.ProductId, l.found.Count ?? 1, { PaymentDate: wall(new Date()) }));
        }
      }
      return send(res, 200, { ShoppingCart: { ...cart, Id: String(saleId), PurchasedItems: purchased } });
    }
    case "/sale/sales": {
      /* T256: request.saleId reads one sale, which is how the app checks
       * a credit sale's one line. */
      const wantSale = one(q, "saleId");
      const list = wantSale ? sales.filter((x) => String(x.Id) === String(wantSale)) : sales;
      return send(res, 200, { ...page(list), Sales: list.slice().reverse() });
    }
    case "/sale/purchasecontract": {
      /* T299: live Mindbody's own sentence (Pete's counter, 2026-11-24). */
      if (body.ProrateDate && body.StartDate && String(body.ProrateDate).slice(0, 10) >= String(body.StartDate).slice(0, 10)) {
        return send(res, 400, { Error: { Message: "The following parameter is invalid: ProrateDate. Cannot be on or after StartDate.", Code: "InvalidParameter" } });
      }
      const c = contracts.find((x) => x.Id === Number(body.ContractId)) ?? contracts[0];
      const tax = 0;
      /* T300: a later start's first figure follows its shape. The
       * amounts are INVENTED (live Mindbody has not been seen answering
       * the unprorated shapes): prorated, a part of a payment; on the
       * start day, nothing today; taken today, the first payment. */
      const first = body.StartDate
        ? body.ProrateDate
          ? Math.round(c.FirstPaymentAmountTotal * 40) / 100
          : body.FirstPaymentOccurs === "StartDate"
            ? 0
            : c.FirstPaymentAmountTotal
        : c.FirstPaymentAmountTotal;
      console.error(`[fake] purchasecontract Test=${body.Test} StartDate=${body.StartDate ?? "-"} ProrateDate=${body.ProrateDate ?? "-"} FirstPaymentOccurs=${body.FirstPaymentOccurs} -> ${first}`);
      const totals = { SubTotal: first, Discount: 0, Tax: tax, Total: first };
      if (body.Test === true) return send(res, 200, { Totals: totals, ClientContractId: null });
      /* T305: FAKE_MB_CONTRACT_FAIL=1 answers the first REAL membership
       * purchase with a 500 and sells nothing, which is what leaves a
       * T253 "may or may not have gone through" hold on the client. */
      if (process.env.FAKE_MB_CONTRACT_FAIL === "1" && !globalThis.__contractFailed) {
        globalThis.__contractFailed = true;
        return send(res, 500, { Error: { Message: "Internal error (fake)", Code: "InternalError" } });
      }
      contractsHeld[body.ClientId] = [{ Id: 7100, ContractName: c.Name, StartDate: (body.StartDate ?? day(0)) + "T00:00:00", EndDate: day(365) + "T00:00:00" }];
      const cl = byId(body.ClientId);
      if (cl) cl.MembershipIcon = 1;
      clientServices.push(pass(body.ClientId, 1005, 999));
      return send(res, 200, { Totals: totals, ClientContractId: 7100, PaymentProcessingFailures: [] });
    }
    case "/sale/purchasegiftcard": {
      const amount = body.PaymentInfo?.Metadata?.Amount ?? body.PaymentInfo?.Amount ?? 0;
      const gc = giftcards.find((g) => g.Id === Number(body.GiftCardId));
      const value = gc && !gc.EditableByConsumer ? gc.CardValue : Number(amount);
      if (body.Test) return send(res, 200, { BarcodeId: body.BarcodeId, Value: value, AmountPaid: Number(amount), SaleId: null });
      /* T274: a real gift card sale is a sale Mindbody lists, like any
       * other, so the sales log's read-back finds it. */
      const gcSale = ++saleSeq;
      sales.push({ Id: gcSale, ClientId: String(body.PurchaserClientId ?? body.ClientId ?? ""), SaleDateTime: wall(new Date()), PurchasedItems: [{ Id: Number(body.GiftCardId), IsService: false, Description: gc?.Description ?? "Gift Card", Quantity: 1, UnitPrice: Number(amount), TotalAmount: Number(amount) }], Payments: [paymentRow(body.PaymentInfo ?? {})] });
      return send(res, 200, { BarcodeId: body.BarcodeId, Value: value, AmountPaid: Number(amount), SaleId: gcSale });
    }
    case "/sale/purchaseaccountcredit": {
      /* T256: account credit, bought with ONE PaymentInfo: Cash, the
       * StoredCard on file (by its last four) or a typed CreditCard. The
       * amount rides the payment's Metadata, as live Mindbody's does
       * (sale.yml:4774 has no Amount field). Test: true answers what a
       * real one would and changes nothing, which is what probe T256 saw
       * on prod (2026-11-18). A real one RAISES the balance by the amount
       * and books a sale. The refusal words are invented. */
      const who = byId(body.ClientId);
      if (!who) return send(res, 400, { Error: { Message: "Client not found (fake)", Code: "InvalidParameter" } });
      const pay = body.PaymentInfo ?? {};
      const meta = typeof pay.Metadata === "string" ? (() => { try { return JSON.parse(pay.Metadata); } catch { return {}; } })() : (pay.Metadata ?? {});
      const amount = Number(meta.Amount ?? meta.amount ?? NaN);
      if (!Number.isFinite(amount) || amount <= 0) {
        return send(res, 400, { Error: { Message: "Payment amount must be greater than zero (fake)", Code: "InvalidParameter" } });
      }
      if (pay.Type === "StoredCard") {
        if (!who.ClientCreditCard || String(meta.LastFour ?? "") !== who.ClientCreditCard.LastFour) {
          return send(res, 400, { Error: { Message: "No matching stored card (fake)", Code: "InvalidParameter" } });
        }
      } else if (pay.Type === "CreditCard") {
        if (body.Test !== true && String(meta.CreditCardNumber ?? "") === "4000000000000002") {
          return send(res, 400, { Error: { Message: "Card declined (fake)", Code: "CardDeclined" } });
        }
      } else if (pay.Type === "Comp") {
        /* T259: live prod refuses Comp on this call, either casing. */
        return send(res, 400, { Error: { Message: "Invalid payment method.", Code: "InvalidParameter" } });
      } else if (pay.Type === "Custom") {
        /* T259, live prod 2026-11-19: type 7 "Comp/Guest" passes Test and
         * is refused for real for any amount above zero; type 9 "Other"
         * sells for real. Any other custom id is refused (invented). */
        const typeId = Number(meta.Id ?? meta.id);
        if (typeId === 7) {
          if (body.Test !== true && amount > 0) {
            return send(res, 400, { Error: { Message: "Payment method does not allow greater than 0 dollar payments", Code: "NonZeroDollarNotAllowed" } });
          }
        } else if (typeId !== 9) {
          return send(res, 400, { Error: { Message: `Invalid custom payment type ${meta.Id} (fake)`, Code: "InvalidParameter" } });
        }
      } else if (pay.Type !== "Cash") {
        return send(res, 400, { Error: { Message: `Invalid payment method ${pay.Type} (fake)`, Code: "InvalidParameter" } });
      }
      if (body.Test === true) {
        return send(res, 200, { AmountPaid: amount, ClientId: who.Id, SaleId: 0, EmailReceipt: false, PaymentProcessingFailures: [] });
      }
      if (failCredits > 0) {
        failCredits -= 1;
        /* The money is taken and the answer is lost, which is the case a
         * 500 cannot rule out. */
        who.AccountBalance = Math.round(((who.AccountBalance ?? 0) + amount) * 100) / 100;
        return send(res, 500, { Error: { Message: "Internal error (fake)", Code: "InternalError" } });
      }
      const saleId = ++saleSeq;
      sales.push({ Id: saleId, ClientId: who.Id, SaleDateTime: wall(new Date()), PurchasedItems: [{ Id: 422, IsService: true, BarcodeId: null, Description: "account adjustment", CategoryId: 23, UnitPrice: amount, Quantity: 1, TotalAmount: amount, TaxAmount: 0 }], Payments: [paymentRow(pay)] });
      if (loseCredits > 0) {
        /* The sale books and the balance does not move: what the route's
         * fresh balance read exists to catch. */
        loseCredits -= 1;
      } else {
        who.AccountBalance = Math.round(((who.AccountBalance ?? 0) + amount) * 100) / 100;
      }
      return send(res, 200, { AmountPaid: amount, ClientId: who.Id, SaleId: saleId, EmailReceipt: body.SendEmailReceipt === true, PaymentProcessingFailures: [] });
    }
    case "/sale/returnsale":
      return send(res, 200, { ReturnSaleID: ++saleSeq });
    case "/sale/alternativepaymentmethods":
      return send(res, 400, { Error: { Message: "Not supported", Code: "Fake" } });
    default:
      console.warn(`[fake-mb] UNHANDLED ${method} ${path}`);
      return send(res, 200, {});
  }
}

server.listen(PORT, () => {
  console.log(`[fake-mb] listening on :${PORT}, current class starts ${at(0)}`);
});
