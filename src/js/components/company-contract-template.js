/**
 * Wording of the company tenancy agreement (/company-create-contract).
 *
 * Single source of truth for this template: the on-page preview and the PDF
 * both render what these functions return. The house sharing agreement on
 * /create-contract is a different contract and lives in contract-clauses.js.
 */

import { formatLeasePeriod, formatRoomType, hasAircon, numberToWords } from "./contract-clauses.js";

// ─── Inline styles ────────────────────────────────────────────────────────────
// Marked with control characters, which are stripped from everything typed into
// the form, so a value can never be read as formatting.

const MARKS = { "\u0001": ["underline", true], "\u0002": ["underline", false], "\u0003": ["bold", true], "\u0004": ["bold", false], "\u0005": ["sup", true], "\u0006": ["sup", false] };

const underline = (text) => `\u0001${text}\u0002`;
const bold = (text) => `\u0003${text}\u0004`;
const sup = (text) => `\u0005${text}\u0006`;

const clean = (value) => String(value ?? "").replace(/[\u0000-\u001f]/g, " ").trim();

/** Splits marked text into [{ text, underline, bold, sup }]. */
export function parseRuns(marked) {
  const style = { underline: false, bold: false, sup: false };
  const runs = [];
  for (const part of String(marked).split(/([\u0001-\u0006])/)) {
    if (MARKS[part]) {
      const [name, on] = MARKS[part];
      style[name] = on;
    } else if (part) {
      runs.push({ text: part, ...style });
    }
  }
  return runs;
}

// ─── Values ───────────────────────────────────────────────────────────────────

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function ordinalSuffix(day) {
  if (day >= 11 && day <= 13) return "th";
  return { 1: "st", 2: "nd", 3: "rd" }[day % 10] || "th";
}

// Date inputs give yyyy-mm-dd. Read the parts directly so no time zone can shift the day.
function dateParts(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value || "");
  return match && { day: Number(match[3]), month: MONTHS[Number(match[2]) - 1], year: match[1] };
}

function longDate(value, placeholder) {
  const date = dateParts(value);
  return date ? `${date.day} ${date.month} ${date.year}` : placeholder;
}

function money(value) {
  const amount = parseFloat(value) || 0;
  return `S$${amount.toLocaleString("en-SG", { minimumFractionDigits: amount % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;
}

const capitalise = (text) => text.charAt(0).toUpperCase() + text.slice(1);

function amountInWords(value) {
  const cents = Math.round(parseFloat(value) * 100);
  const dollars = numberToWords(Math.floor(cents / 100));
  const words = cents % 100 ? `${dollars} and cents ${numberToWords(cents % 100)}` : dollars;
  return words.split(" ").map((w) => (w === "and" ? w : capitalise(w))).join(" ");
}

// 1 → "one (1) month's", 1.5 → "one and a half (1.5) months'"
function monthsOf(value, emphasise = (text) => text) {
  const months = parseFloat(value) || 1;
  const whole = Math.floor(months);
  const half = months % 1 ? "half" : "";
  const words = whole ? numberToWords(whole) + (half && " and a half") : half;
  return `${emphasise(words)} (${months}) ${months > 1 ? "months'" : "month's"}`;
}

// Room types without a display name come back as their code, such as COMMON1
function roomName(room) {
  const name = clean(formatRoomType(room));
  if (!/^[A-Z0-9_]+$/.test(name)) return name;
  return name.replace(/_/g, " ").replace(/([A-Z])(\d)/g, "$1 $2").replace(/[A-Z]+/g, (word) => capitalise(word.toLowerCase()));
}

function propertyAddress(state) {
  const unit = clean(state.unit).replace(/^#/, "");
  const postcode = clean(state.postcode);
  let address = clean(state.address) || "[Property Address]";
  for (const suffix of [`, #${unit}`, `, ${unit}`]) {
    if (unit && address.endsWith(suffix)) address = address.slice(0, -suffix.length);
  }
  return [address, unit && `#${unit}`, postcode && `Singapore ${postcode}`].filter(Boolean).join(" ");
}

// NRIC (citizens and PRs) starts with S or T, FIN (pass holders) with F, G or M
function idLabel(nricOrFin, passport) {
  if (nricOrFin) return /^[ST]/i.test(nricOrFin) ? "NRIC" : "FIN";
  return passport ? "Passport" : "ID";
}

function tenantsOf(state) {
  const named = (state.tenantsB || []).filter((t) => clean(t.name));
  return (named.length ? named : [{}]).map((t) => {
    const fin = clean(t.fin);
    const passport = clean(t.passport);
    return {
      name: clean(t.name) || "[Tenant Name]",
      idLabel: idLabel(fin, passport),
      id: fin || passport || "[NRIC / FIN / Passport]",
    };
  });
}

// ─── Clauses ──────────────────────────────────────────────────────────────────

/**
 * Numbered in order. A clause with `when: false` is left out and the rest close
 * up, so clauses refer to each other by key through `no()`, never by number.
 */
function buildClauses(state) {
  const { company } = state;
  const aircon = hasAircon(state.room);
  const acFee = aircon && parseFloat(company.acMonthlyFee) > 0 ? money(company.acMonthlyFee) : null;
  const repairCap = underline(money(company.minorRepairCap));

  const deposit = (parseFloat(state.depositMonths) || 1) * (parseFloat(state.monthlyRental) || 0);
  const received = parseFloat(state.partialDepositAmount) || 0;
  const partialDeposit = state.partialDepositReceived && received > 0
    ? ` The Landlord has received ${money(received)} of this deposit. The balance of ${money(Math.max(deposit - received, 0))} is payable${state.remainingDepositDate ? ` by ${longDate(state.remainingDepositDate)}` : " on the signing of this agreement"}.`
    : "";

  const moveOutFee = parseFloat(company.moveOutCleaningFee) > 0
    ? `At the expiration of this Agreement, a mandatory moving-out cleaning fee of ${money(company.moveOutCleaningFee)} shall be deducted from the security deposit. `
    : "At the expiration of this Agreement, ";

  const clauses = [
    { text: `The Tenant agrees to pay the Landlord an equivalent of ${monthsOf(state.depositMonths, underline)} rent as deposit. This deposit is security for the due performance and observance by the Tenant of all covenants, conditions, and stipulations on the part of the Tenant herein contained, failing which the Tenant shall forfeit to the Landlord the said deposit or such part thereof as may be necessary to remedy any such default.${partialDeposit}` },
    { text: "Such deposit shall be refunded within 30 days after the expiry of the Agreement, after deductions for damages caused by the Tenant (if any). This deposit shall not be utilized as set off for any rent due and payable during the currency of this Agreement." },
    { text: `The Tenant must pay the monthly rental in advance on or before the ${underline(`1${sup("st")}`)} day of each calendar month. Where the tenancy does not commence on the 1${sup("st")} day of the calendar month, a pro-rated advance rent for the Tenant’s first month of stay shall be payable latest on the signing of this agreement. The full monthly rent shall apply to all subsequent months of the tenancy.` },
    { when: Boolean(acFee), text: `The Tenant must also pay a mandatory monthly air-conditioner servicing fee of ${acFee}, which is due together with the rent. For the first month, this fee will be pro-rated based on the tenancy commencement date.` },
    { text: `The rental includes utilities (i.e. water, electricity, gas)${aircon ? ", broadband bills and air conditioner servicing charges" : " and broadband bills"}. The Landlord shall bear up to ${money(state.electricityBudget)} for the monthly utilities. Any excess thereof shall be borne equally by the occupiers of the premises. All utilities are subjected to fair use, including but not limited to switching off lights, air-conditioners, gas and appliances when not in use. Where there is evidence of unfair usage of utilities or common area appliances, a penalty as determined by the Landlord based on the month’s utility bill shall be payable. If lights${aircon ? " and/or air-conditioner" : ""} in the Room are found to be switched on when not in use, a penalty of S$50 per incident shall be imposed.` },
    { when: parseFloat(company.lateFeePerDay) > 0, text: `In the event there is rent or payments remaining unpaid after becoming payable (whether formally demanded or not), the Landlord reserves the right to claim a late fee from the Tenant. The Tenant shall have a grace period of maximum three (3) calendar days before the late fee is imposed, calculated from the 4${sup("th")} calendar day after the date due to the date of actual payment, at ${money(company.lateFeePerDay)} per unpaid day.` },
    { text: "In case of (a) non-payment of the rent or any part thereof three (3) calendar days after becoming due and payable (whether formally demanded or not), or (b) the Room is used for illegal purposes, or (c) any unauthorized occupant or visitor is found to be residing in the Room or premises, or (d) there is any change in the immigration and/or employment status of the Tenant and the Tenant is no longer allowed to lawfully reside in the Republic of Singapore, or (e) where the Tenant was given notice by the Landlord or its representative of the Tenant’s breach of Agreement clauses and the Tenant fails to rectify such breach within three (3) calendar days from the service of such notice, the Landlord has the right to disable the Tenant’s access to the premises, re-enter and take possession of the said Room without prior notice, and the Agreement will be terminated forthwith and the deposit will be confiscated by the Landlord." },
    { text: "Notwithstanding anything contained in this Agreement, in the event of premature termination, the Tenant is to give one (1) month’s notice in writing of the Tenant’s intention to terminate the Agreement or pay one (1) month’s rent within seven calendar days in lieu of such notice. The security deposit shall be forfeited to the Landlord without prejudice to the right of action of the Landlord for claim to losses and damages or otherwise in respect of any such breach or any antecedent breach. The Landlord may also determine this tenancy by giving not less than two (2) months’ notice in writing and the security deposit shall be refunded, without prejudice to any right of action of the Landlord for claim to losses and damages or otherwise in respect of any breach or antecedent breach." },
    { text: "No alterations, additions, nailing, drilling, hacking, or any changes of whatsoever nature whether structural or non-structural is allowed in the Room(s) without the Landlord’s permission. There shall be no hanging of pictures or paintings. Any appliance or electrical items that would, in the opinion of the Landlord, cause an increment in the utilities bill must be approved by the Landlord in advance. No alter, remove or add any lock or security device and/or accompanying keys, access cards or transponders without the prior written consent of the Landlord." },
    { text: "The Tenant is not allowed to assign, sublet the Room or part with the possession of the said premises or any part thereof without the Landlord’s prior written permission." },
    { text: "Only the Tenant is permitted to occupy and stay in the said Room. The Tenant is not allowed to have any other individuals stay overnight without the Landlord’s prior written permission. Unauthorized occupants or visitors found staying overnight shall result in immediate termination of this Agreement and forfeiture of deposit." },
    { text: "Visitors are to leave the premises by 11pm, provided that there is no nuisance or inconvenience caused to the other occupiers or neighboring household units. In the event multiple complaints are received from other occupiers or neighbors, the Landlord reserves the right to terminate this tenancy by giving not less than two (2) weeks’ notice in writing and the security deposit shall be forfeited." },
    { text: "To safeguard the security of all occupiers in the Premises, the Tenant is not allowed to disclose or share the unique digital lock pin and/or room key(s) with any other individuals or to allow unauthorized occupants to enter the premises unaccompanied by the Tenant. Unauthorized disclosure of lock pin or sharing of room key shall result in immediate termination of this Agreement and forfeiture of deposit, without prejudice to any right of action of the Landlord for claim to losses and damages or otherwise in respect of any breach or antecedent breach." },
    { text: "The Tenant shall not do or permit to be done in or upon the Room or premises any act or thing which may become a nuisance or annoyance to or in any way interfere with the quiet enjoyment of other adjoining occupiers or give reasonable cause for complaint from the occupiers of neighbouring premises." },
    { text: "The Tenant shall accept the current condition and current furnishing of the Room and premises. Any additional item shall be at the Tenant’s expense and shall not be considered part of the inventory. The Tenant is not allowed to dispose or remove any items, furniture and/or fittings from the Room or premises except with the prior written permission of the Landlord. Missing or damaged items, furniture and/or fittings will be charged according to the replacement costs specified in Appendix A. Where unspecified, an amount determined by the Landlord based on the market value of the items, furniture and/or fittings (or part thereof) shall be payable." },
    { text: "The Tenant is to give notice forthwith to the Landlord of any damage in or accident at the Room and/or premises, or any defect in the furniture, appliances, fittings, fixtures or other facility belonging to the Landlord." },
    { text: "The Tenant is to take reasonable care to maintain the interior of the said Room and premises, including the sanitary and water apparatus and the furniture, doors and windows thereof in good and tenantable repair and condition throughout the tenancy period. This includes, but shall not be limited to, performing regular cleaning of the said Room and common areas, and clearing chokes and drains blocked due to usage. The Landlord retains the right to conduct regular inspection of the premises. If the premises are found to be in a poorly maintained state, a one-time cleaning fee of S$400 shall be shared among the occupiers of the unit." },
    { text: "The Tenant shall ensure that the Room and premises are kept pest-, mosquito-, and rodent-free. The Tenant shall, where necessary, maintain the clean and sanitary condition of the premises and shall be responsible for engaging qualified professionals including cleaners and / or exterminators to remedy insect / vermin infestations, mould / mildew build-up or other odours at the Tenant’s expense. Such costs for common areas shall be borne equally by the occupiers of the premises." },
    { when: aircon, text: (no) => `The Tenant is responsible for the maintenance of the Room’s air-conditioner${acFee ? ` and shall bear a monthly servicing fee of ${acFee}, over and above the monthly rental` : ""}. The quarterly maintenance of the air-conditioner includes (a) general air-con servicing and cleaning by the Landlord’s appointed air-con contractors in the Room, (b) top-up of gas, if needed, and (c) chemical cleaning, if needed. ${acFee ? "The servicing fee paid monthly" : "The quarterly maintenance"} does not include the minor repairs and replacement of parts and other expendable items. Should repairs and replacement of parts be required, the cost to be borne by the Tenant shall fall under what’s stipulated in clauses ${no("warranty")} and ${no("minorRepairs")}. In the event the Tenant’s Room is locked or inaccessible during the scheduled air-con servicing and/or any scheduled air-con checks or repairs, the Landlord or the Landlord’s representative reserves the right to permit the appointed contractors to access the Room using a spare key, without prior notice to the Tenant. The Tenant shall not hold the Landlord and their representatives liable for the damage or loss of any chattel or personal property of the Tenant due to the Landlord exercising their right under this clause.` },
    { text: "The Tenant permits the Landlord’s appointed housekeeping service provider access to the Room during the scheduled weekly housekeeping for the purpose of general household cleaning, unless specifically indicated otherwise by the Tenant. The complimentary housekeeping service is not provided should the scheduled service fall on a public holiday, and no replacement session shall be provided." },
    { text: "The Tenant shall be responsible for the care of his personal belongings. The Landlord shall not be liable for the damage or loss of any chattel or personal property of the Tenant." },
    { text: "The Tenant shall replace any lost key(s) and access card(s) at the Tenant’s expense." },
    { key: "warranty", text: (no) => `The Tenant is entitled to a one-week warranty period from the commencement date of the tenancy or the move-in date, whichever is earlier, which covers the breakdown of electronic equipment or any other features which are part of the function of the property. After the first week, any repair or replacement shall be at the cost of the Tenant (with regard to items, furniture and/or fittings in the Room) or shared among the occupiers of the property (with regard to items, furniture and/or fittings in the common areas and premises), as stipulated in clause ${no("warranty")}.` },
    { key: "minorRepairs", text: `Subsequent to the warranty period and throughout the tenancy, the Tenant is to bear the cost and be responsible for all minor repairs and routine maintenance of the Room and premises including, but not limited to, the furniture, fixtures, appliances, fittings, replacement or repairs of electric bulbs, tubes or starters, overflow of toilet valves, clogging of plumbing system and cooker hood filters not exceeding ${repairCap} per job/repair, per item. In the event any repair and/or maintenance exceeds ${repairCap} per job/repair, per item, the Tenant shall be responsible for the first ${repairCap} and the Landlord shall be responsible for the balance of the total cost, provided such damage is not due to negligence of the Tenant, and provided always that the Tenant sought prior written consent of the Landlord before proceeding with such repair works. Such costs for common areas shall be borne equally by the occupiers of the premises.` },
    { text: "The Tenant shall permit the Landlord and its representative and contractors to enter upon the said premises at all reasonable times by prior appointment (except in the case of emergency where no appointment is required) for the purpose of viewing the condition thereof or of doing such works and things as may be required for any repairs, alterations or improvements whether of the said premises or of any parts of any building to which the said premises may form a part of or adjoin. In the event the Tenant’s Room is locked or inaccessible during the scheduled appointments, the Landlord or the Landlord’s representative reserves the right to permit the appointed contractors to access the Room using a spare key, with prior approval by Landlord and without prior notice to the Tenant. The Tenant shall not hold the Landlord and their representatives liable for the damage or loss of any chattel or personal property of the Tenant due to the Landlord exercising their right under this clause. The Tenant shall not undertake or authorise any repairs without prior written consent from the Landlord. If the Tenant proceeds to initiate maintenance or repair works which the Landlord is obliged to carry out under this Agreement without first providing the Landlord with sufficient opportunity to initiate the same, the Tenant shall not be entitled to recover the costs and expenses incurred in connection with the same." },
    { text: "Smoking and vaping is prohibited in the Room and premises for the comfort of all occupiers and to prevent fire hazards. No smoke cigarettes, cigars or similar tobacco products are permitted within the Premises. A penalty of S$200 shall be imposed in breach of this clause." },
    { text: "The Tenant is not allowed to bring into the Room and/or premises any object which is of a dangerous, inflammable or explosive nature, or use any equipment or device which will cause an overload of the electrical supply or which is likely to cause any damage to the Room and/or premises." },
    { text: "The Tenant is not allowed to keep any pets and other animals in the Room and premises." },
    { text: "The Landlord shall not be liable to the Tenant or the Tenant’s servants or agents or other persons in the said premises or persons calling upon the Tenant for any accidents happening, injury suffered, damage to or loss of any chattel / personal property sustained on the said premises." },
    { text: "In the event of compositions, fines or levies being imposed by the relevant government authorities including but not limited to the Urban Redevelopment Authority and the Building and Construction Authority for breaches of legislation or regulations, the Tenant shall be responsible for prompt payment of the same where the offence/offending conduct is attributable to the Tenant." },
    { text: "The Tenant is to comply with all such rules and regulations and terms and conditions as may be imposed from time to time on occupiers of the building by the Management Corporation or other bodies (where applicable) for the proper management of the same." },
    {
      text: "Compliance with Immigration Act and Women’s Charter (Amendment) Act 2019:",
      subs: [
        { level: 1, label: "(a)", text: "The Tenant shall ensure that the Tenant and/or the occupiers of the Room(s) are lawfully resident in the Republic of Singapore. The Tenant covenants with the Landlord that where any of the occupiers are foreigners:" },
        { level: 2, label: "(i)", text: "the Tenant shall personally verify from original documentation that they have a valid employment pass, work permit, travel document or other papers granted by the Immigration & Checkpoints Authority, Ministry of Manpower or other relevant government authorities." },
        { level: 2, label: "(ii)", text: "the Tenant shall ensure that the Tenant and/or occupiers are in compliance with all relevant legislation, rules and regulations including the Immigration Act, Employment of Foreign Manpower Act (if applicable) and any other applicable law in the Republic of Singapore which relates to foreign residents." },
        { level: 1, label: "(b)", text: "The Tenant shall produce the following documents and provide copies for retention by the Landlord and/or its representative:" },
        { level: 2, label: "(i)", text: `the original identity cards/passports and other relevant documents of all occupiers evidencing their legal entry into Singapore for their stay/work ${bold("before the commencement of this Agreement and before any new permitted occupier moves in")}, and` },
        { level: 2, label: "(ii)", text: `the original identity cards/passports and other relevant documents of all occupiers evidencing the renewal or extension of their lawful stay in Singapore ${bold("before the expiry thereof")}.` },
        { level: 1, label: "(c)", text: "In respect of any change in the particulars, immigration status or employment status of the Tenant or the occupier(s), the Tenant shall inform the Landlord of the same in writing not less than 14 days prior to such change. If the change cannot be anticipated, the Tenant shall inform the Landlord as soon as practicable upon knowledge of such change." },
      ],
    },
    { text: "Where the Tenant notifies the Landlord of a change in occupiers, the Landlord is required to conduct all the necessary due diligence checks on the original NRIC/passports/passes/permits, acquire copies and conduct validity checks of the passes and identity documents of the new occupiers." },
    { text: "The Tenant shall indemnify and keep the Landlord indemnified (against any fines, summons, convictions etc.) to the fullest extent as allowed by the laws of the Republic of Singapore, for any violation or non-conformance by the Tenant and/or permitted occupants, of the Immigration Act and/or the Employment of Foreign Workers Act." },
    { text: "The Tenant shall inform the Landlord of his intention to renew the Agreement at least 2 months prior to its expiry. The renewal of the Agreement shall be subject to the Landlord’s review and decision. Should the Tenant fail to inform the Landlord of his decision by the stipulated timeline, the Landlord reserves the right to market the room and conduct viewings for the Room and premises immediately, without prior notice." },
    { text: "During the 3 months immediately preceding the expiration or termination of this Agreement, the Tenant is to allow the Landlord and its representatives to bring interested parties to enter and view the said premises for the purpose of taking a tenancy thereof. Viewings may be assumed to be conducted by the Landlord and its representatives between 9:00am and 9:00pm daily during this period. In the event the Tenant’s Room is locked or inaccessible during this stipulated viewing period, the Landlord or the Landlord’s representative reserves the right to access the Room using a spare key, with prior approval by Landlord and without prior notice, for the purpose of viewing. The Tenant shall be responsible for the care of his personal belongings during this period, and shall not hold the Landlord and their representatives liable for the damage or loss of any chattel or personal property of the Tenant due to the Landlord exercising their right under this clause." },
    { text: "During the tenancy, the Tenant shall permit persons authorized or accompanied by the Landlord and/or its representatives to enter and view the premises in the event of a prospective sale thereof. The said premises shall be sold subject to the tenancy created hereunder. In the event the Tenant’s Room is locked or inaccessible during the scheduled viewings, the Landlord or the Landlord’s representative reserves the right to access the Room using a spare key with prior approval by Landlord and without prior notice." },
    { text: `${moveOutFee}${moveOutFee.endsWith(", ") ? "the" : "The"} Tenant shall peaceably and quietly deliver up to the Landlord the Room and all allocated spaces in the common areas in clean condition and free from waste, including such items, furniture and/or fittings, in similar condition as were delivered to the Tenant at the commencement of the tenancy. Failure to do so will incur further charges, including but not limited to an additional cleaning and disposal charge of S$400, payable by the Tenant and deducted from the security deposit. All items in the inventory list must be returned in good working condition. Missing or damaged items will be charged according to the replacement costs specified in Appendix A and deducted from the security deposit. Tenant will need to bear additional cost if the security deposit is insufficient to cover the cost of ratifying the damage.` },
    { text: "The Tenant shall ensure that all payments due to the Landlord are paid before the expiration of this Agreement or before departing the country, whichever is earlier. In the event there are outstanding payments upon the Tenant’s departure from the country, the Tenant agrees that the Landlord has the rights to report the matter to the Ministry of Manpower (MOM) and this may be taken against any of their future applications to MOM for permission to work in Singapore." },
    { text: "If the Tenant continues to occupy the Room or fails to deliver vacant possession after the expiration or determination of this tenancy, without any express agreement between the Landlord and the Tenant, the Tenant shall pay to the Landlord for every day of such holding over double the amount of rent payable or double the prevailing market rent, whichever is higher (pursuant to Section 28(4) of the Civil Law Act (Cap. 43, 1999 Ed)), and such holding over shall not constitute a renewal of this Agreement. The provisions herein shall not be construed as the Landlord’s consent for the Tenant to hold over after the expiration or determination of this Agreement." },
    { text: "The Landlord shall not be held to be in breach of the terms of this Agreement if it is prevented from performing its obligations by reason of force majeure including disease outbreak fire flood earthquakes storms typhoons acts of God governmental restrictions acts of terrorism bomb hoaxes accidents epidemics occurrences or incidences of infectious illnesses or diseases strikes lockouts or other labour disputes or shortage of material equipment or transportation civil commotion war enemy action or by other causes beyond its control, provided that notice is given to the Tenant as soon as possible of the occurrence of the aforesaid events. To notify the Landlord immediately of any outbreak of fire at the premises or any damage or destruction to the premises or any part thereof or to the Landlord’s furniture fixtures and fittings by whatever cause." },
    { when: parseFloat(company.marketingFee) > 0, text: () => `If this tenancy is terminated prematurely due to the fault of the Tenant or when the Tenant exercises the early termination clause aforesaid, the Tenant shall reimburse to the Landlord, in respect of the unexpired portion of the tenancy, a proportionate part of the marketing fees of Dollars ${amountInWords(company.marketingFee)} (${money(company.marketingFee)}), inclusive of Goods and Services Tax, paid by the Landlord to marketing agent. The Landlord shall be entitled to deduct such refund from the deposit held by the Landlord. This fee will be waived when Tenant finds a replacement for the agreed tenancy period.` },
    { text: "It is expressly understood by the Landlord and the Tenant that the commission paid to their respective companies as the marketing fees in this transaction has been fully earned, and therefore no claims shall be made by the Landlord or Tenant against the respective companies (if any) for a refund of the marketing fees should the Landlord or Tenant prematurely terminate the Tenancy herein for any reasons whatsoever." },
    { text: "The stamp duty on the original and duplicate of this Agreement and administrative charges payable shall be borne by the Tenant and shall be paid on the date of signing of this Agreement." },
    { text: "This Agreement shall be subject to the laws of the Republic of Singapore." },
  ].filter((clause) => clause.when !== false);

  const no = (key) => clauses.findIndex((clause) => clause.key === key) + 1;
  return clauses.flatMap(({ text, subs = [] }, index) => [
    { level: 0, label: `${index + 1}.`, text: typeof text === "function" ? text(no) : text },
    ...subs,
  ]);
}

// ─── Attachments ──────────────────────────────────────────────────────────────

const REPLACEMENT_COSTS = [
  ["Room Key", 50], ["Access Card", 50], ["Emergency Jar Key with lock", 50], ["Wardrobe / Drawer Key", 50],
  ["Wardrobe", 300], ["Bed Frame", 300], ["Mattress", 300], ["Bedsheet Set", 100], ["Comforter / Blanket", 100],
  ["Waterproof Mattress Protector", 80], ["Aircon Controller", 70], ["Study Table", 70], ["Chair", 70],
  ["Bedside Table", 50], ["Rug", 50], ["Pillow", 30], ["Table Lamp", 30], ["Trash bin", 30], ["Laundry Bag", 30],
  ["Artificial Plant", 30], ["Poster frame", 30],
];

const ID_CHECKS = [
  ["1) Check original NRIC(s) for forgery and make copies.", `1) Check original passport and immigration pass / work pass / student pass or other passes${sup("1")} and make copies.`],
  ["2) Check photograph(s) on NRIC(s) against the actual person(s) to confirm identity.", "2) Cross check particulars in these passes with passport(s) and check photograph(s) against the actual person(s) to confirm identity."],
  ["3) Verify the validity of the NRIC(s) at ICA website and keep copies of the ICA verification.", "3) Verify the validity of the passes with MOM database and/or ICA database, and keep copies of the MOM/ICA verification."],
];

export const VALIDITY_CHECKS = [
  { descriptions: ["Validity of NRIC", "Validity of Student Passes/ Dependant’s Passes/ Long-Term Social Visit Passes"], url: "https://www.ica.gov.sg/eservicesandforms", qr: "8tk0vz 4iiatd 6hgk7x 6h7jod 6hdrvh 4j5s8x 8tz2pr v6dc 6ldunw 3x9p0x 5x69xc 55uvca 68i51o 426ci9 5ymmcs 3868aa 4djqk 7nrkl1 5cy1t0 4l9hrm 5xygaf pdlr 8tcggs 4jfdw2 6gzh87 6hgmnj 6hgem6 4iwh9m 8txfr0" },
  { descriptions: ["Validity of Employment Passes/S Passes"], url: "https://www.mom.gov.sg/passes-and-permits/employment-pass", qr: "3xg9pbz 20ob3up 2vpskm5 2vgrgwt 2vlztct 205cbi9 3xbl6yn fncw 2gq34if mh0wm4 qe0krh 2j8rkis 1w5vbkx 2gt79rc 1mwd658 3njblil 2tobt2o 3e8rdn9 2zxq6wd qsawgu 34plag9 2lgstys 2dzlibj 2pvbidy 36lyyuy bu0wm 3xak76c 20fyivz 2vl01dd 2vr2g13 2vgi0xj 20e1pfj 3xby2rc" },
  { descriptions: ["Validity of Work Permits"], url: "https://www.mom.gov.sg/passes-and-permits/work-permit-for-foreign-worker", qr: "1qvbol1b w4lfs5d 19zwjyot 1a0txsv1 1a0a6p25 w9fzzgh 1qt5f2wv 8bq41s yi9ivw9 51tcz6a vjmzw2w vzyi7p2 1f3bm9jb 1ebeafmi 5m1daf0 1jpw7dit nlj5rzi 1mktizyu 1h3cgd1s 1p7cxc9a 14cxs3qc 12sjg434 pio8u2k 15l2y7p hbhfhan 1lmjeuxo 8j6vbqc 2dsu7ae 1oubz1mk 88pnv6 1qu7o6ds w2nysrh 1a0ane9q 19yethsx 19xuvu8c w3xl0eu 1qv1po13" },
];

/** Rows of booleans for a code in VALIDITY_CHECKS. Each word is one row in base 36. */
export function qrModules(qr) {
  const rows = qr.split(" ");
  return rows.map((row) => [...parseInt(row, 36).toString(2).padStart(rows.length, "0")].map((bit) => bit === "1"));
}

const NOTES = {
  tenants: "Pursuant to the Women’s Charter and the Immigration Act, real estate salespersons who facilitate rental transactions for their clients (whether representing the landlord or the tenant) are required to conduct due diligence checks on the tenants and occupiers. This checklist guides real estate salespersons on carrying out the due diligence checks, including making and keeping copies of the relevant documents.",
  explanatory: [
    `Where there is any suspicion (e.g. a tenant or occupier refuses to provide the necessary identification documents for checks or make copies), or in situations where the identity of a tenant or occupier cannot be verified, the real estate salesperson has to inform the landlord and report the matter to the Police (${underline("https://www.police.gov.sg/I-Witness")}). The real estate salesperson should record accordingly in the “Remarks” column, including whether a Police report is made.`,
    "Estate agents and real estate salespersons are reminded to comply with the provision of the Personal Data Protection Act (PDPA), including Section 24 which states that an organisation shall protect personal data in its possession or under its control by making reasonable security arrangements to prevent unauthorised access, collection, use, disclosure, copying, modification, disposal or similar risks.",
  ],
  footnotes: [
    `${sup("1")} The issuance of physical Long-Term Pass (LTP) cards, which comprises the ICA-issued Long-Term Visit Pass and Student’s pass, and Dependent’s pass issued by the Ministry of Social and Family Development, will cease from 27 Feb 2023. Only digital LTPs will be issued. Physical LTP cards issued prior to 27 Feb 2023 will remain valid until they expire or are cancelled. For digital LTPs, RES may take photographs of the digital passes and keep as copies.`,
    `${sup("2")} Each real estate salesperson is to keep his own record of the checks conducted, which includes:`,
  ],
  records: [
    "This Checklist, duly completed and signed;",
    "For each SC / SPR tenant and occupier: a copy of the NRIC and verification of NRIC with ICA;",
    "For each foreign tenant and foreign occupier: a copy of the immigration pass / work pass / student pass, a copy of the verification of the passes with MOM / ICA website, and a copy of the Passport.",
    "The real estate salesperson is required to submit these documents to the estate agent. The estate agent shall keep the records for 5 years.",
  ],
};

// ─── The whole agreement ──────────────────────────────────────────────────────

export function buildCompanyContract(state) {
  const { company } = state;
  const landlord = {
    name: clean(state.tenantA?.name) || "[Company Name]",
    uen: clean(company.uen) || "[UEN]",
    representative: clean(company.representative),
  };
  const tenants = tenantsOf(state);
  const address = propertyAddress(state);
  const signed = dateParts(state.agreementDate);
  const signedOn = signed
    ? `${underline(`${signed.day}${ordinalSuffix(signed.day)}`)} day of ${underline(signed.month)} ${signed.year}`
    : "[Agreement Date]";
  const acFee = hasAircon(state.room) && parseFloat(company.acMonthlyFee) > 0;
  const rent = parseFloat(state.monthlyRental) > 0 ? money(state.monthlyRental) : "[Monthly Rental]";
  const bank = state.settlementSgd || {};
  const accountHolder = clean(bank.accountHolderName) || landlord.name;
  const ownAccount = accountHolder.toLowerCase() === landlord.name.toLowerCase();
  const payee = ownAccount ? "the Landlord" : "the Landlord’s representative";

  return {
    title: "TENANCY AGREEMENT",
    address,
    landlord,
    tenants,
    intro: [
      `This Agreement is made on the ${signedOn} between ${underline(`${landlord.name} (UEN: ${landlord.uen})`)} (hereinafter known as the “Landlord” which expression where the context so admits shall include the Landlord’s successors and assigns) on the one part`,
      `and ${tenants.map((t) => underline(`${t.name} (${t.idLabel}: ${t.id})`)).join(" and ")} (hereinafter known as the “Tenant” which expression where the context so admits shall include the Tenant’s successors and assigns) on the other part.`,
      `The Landlord agrees to rent out ${underline("1")} room (${bold("“Room”")}), namely ${underline(roomName(state.room))} of the premises to the Tenant at the monthly rental of ${underline(rent)} for a term (${bold("“Term”")}) of ${underline(clean(formatLeasePeriod(state)))} commencing from ${underline(longDate(state.moveInDate, "[Start Date]"))} to ${underline(longDate(state.moveOutDate, "[End Date]"))}.`,
      `${capitaliseMarked(monthsOf(state.advanceMonths, underline))} advance rent is payable latest on the signing of this agreement${acFee ? `, in addition to a monthly air-conditioner servicing fee of ${money(company.acMonthlyFee)}` : ""}.`,
      `All payment of rent shall be made via Paynow or bank transfer to the account of ${payee}:`,
    ],
    bank: [
      ["Bank Name", clean(bank.bankName) || "[Bank Name]"],
      ["Name", accountHolder],
      ["UEN", ownAccount ? landlord.uen : ""],
      ["Bank SWIFT/BIC", clean(company.bankSwift)],
      ["Bank Code", clean(company.bankCode)],
      ["Bank Account Number", clean(bank.accountNumber) || "[Account Number]"],
    ].filter(([, value]) => value).map(([label, value]) => [label, underline(value)]),
    agrees: "The Tenant hereby agrees with the Landlord as follows:",
    clauses: buildClauses(state),
    // One signature block for each party that signs
    signatures: {
      landlord: ["Signed by Landlord", `Name: ${landlord.name}`, `UEN No.: ${landlord.uen}`, ...(landlord.representative ? [`Represented by: ${landlord.representative}`] : [])],
      tenants: tenants.map((t, i) => [`Signed by Tenant${tenants.length > 1 ? ` ${i + 1}` : ""}`, `Name: ${t.name}`, `Identification Number: ${t.id}`]),
    },
    closing: "By signing below both parties agree to abide by all the above terms and conditions.",
    appendix: {
      title: "Appendix A",
      subtitle: "Replacement Costs of Standalone Items and Furniture",
      items: REPLACEMENT_COSTS.filter(([item]) => item !== "Aircon Controller" || hasAircon(state.room)).map(([item, cost]) => [item, `$${cost}`]),
      note: "Compensation for damages and/or replacements of fitted furniture (including built-in carpentry) and items or furniture not specified above are to be determined by the Landlord based on the market value of the items, furniture and/or fittings (or part thereof).",
    },
    annex: {
      title: "ANNEX A",
      subtitle: "Authorized Occupants",
      occupants: "The parties hereby agree that the above stated persons are allowed to occupy the Said Premises during the term of this tenancy. In the event of any changes to the occupants, the Tenant must first get Landlord’s consent before any of the replacement occupant(s) are allowed to occupy the Said Premises.",
      idChecks: ID_CHECKS,
      // Only the person who made the checks can say so; otherwise it is left to fill in by hand
      idChecked: Boolean(company.idChecked),
      acknowledgement: "I acknowledge that the NRIC/pass/permit checks as stated have been carried out on the tenant(s) and occupier(s).",
      declaration: "We declare that we have conducted the diligence checks on the NRIC/pass/permit as stated above and we have kept the necessary records arising from the checks.",
    },
    notes: { ...NOTES, checksTitle: `Where to conduct the NRIC/pass/permit validity checks${sup("2")}` },
  };
}

// The number word may sit behind an underline mark
function capitaliseMarked(text) {
  return text.replace(/[a-z]/, (letter) => letter.toUpperCase());
}
