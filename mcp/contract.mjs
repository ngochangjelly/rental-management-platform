/**
 * Turns a create_contract request into PDFs.
 *
 * Layout and clause wording come from the web app (src/js/components). The
 * auto-fill rules below mirror the Create Contract form in
 * contract-management.js (handleTenantSelection / handleTenantBMultiSelection),
 * which are tied to the DOM there — keep them in step.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { buildContractFilename, drawContractPdf } from "../src/js/components/contract-pdf.js";
import { API_URL, getProperty, listInvestors, listTenants } from "./api.mjs";

const { jsPDF } = createRequire(import.meta.url)("jspdf");

const OUTPUT_DIR =
  process.env.CONTRACT_OUTPUT_DIR || path.join(os.homedir(), "Downloads", "contracts");

const font = (name) =>
  fs.readFileSync(new URL(`../public/fonts/${name}.ttf`, import.meta.url)).toString("base64");

const fold = (s) =>
  String(s || "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/đ/gi, "d")
    .toLowerCase()
    .trim();

export const propertyAddress = (p) => {
  const base = p.address || p.location || p.name || p.propertyId;
  return p.unit ? `${base}, ${p.unit}` : base;
};

export const association = (tenant, propertyId) =>
  tenant.properties?.find((p) => p.propertyId === propertyId);

const isoDate = (value) => (value ? new Date(value).toISOString().split("T")[0] : "");

// Accepts a record id, FIN or (partial, accent-insensitive) name
function findPerson(people, query, what) {
  const byId = people.find((p) => [p._id, p.id, p.fin, p.investorId].includes(query));
  if (byId) return byId;

  const q = fold(query);
  const exact = people.filter((p) => fold(p.name) === q);
  const matches = exact.length ? exact : people.filter((p) => fold(p.name).includes(q));
  if (matches.length === 1) return matches[0];

  const names = (list) => list.map((p) => `${p.name} (${p._id || p.investorId})`).join(", ");
  throw new Error(
    matches.length
      ? `"${query}" matches several ${what}s: ${names(matches)}. Use the id.`
      : `No ${what} matches "${query}". Available: ${names(people) || "none"}`,
  );
}

async function findTenantA(args, tenants) {
  if (args.tenantADetails) return args.tenantADetails;
  if (args.tenantA) {
    const inProperty = tenants.filter((t) => fold(t.name).includes(fold(args.tenantA)) || t._id === args.tenantA);
    if (inProperty.length) return findPerson(inProperty, args.tenantA, "tenant");
    return findPerson(await listInvestors(), args.tenantA, "tenant or investor");
  }
  return tenants.find((t) => association(t, args.propertyId)?.isMainTenant === true) || null;
}

// Signature images are stored as URLs or data URIs; jsPDF takes PNG/JPEG bytes
function signatureDrawer(warnings) {
  return async (pdf, url, x, y, width, height) => {
    try {
      const response = await fetch(url.startsWith("/") ? `${API_URL}${url}` : url);
      const bytes = new Uint8Array(await response.arrayBuffer());
      const type = bytes[0] === 0x89 ? "PNG" : bytes[0] === 0xff ? "JPEG" : null;
      if (!response.ok || !type) throw new Error("not a PNG or JPEG");
      pdf.addImage(bytes, type, x, y, width, height);
    } catch (error) {
      warnings.push(`Signature image could not be added (${error.message})`);
    }
  };
}

function writeNew(dir, filename, bytes) {
  fs.mkdirSync(dir, { recursive: true });
  const { name, ext } = path.parse(filename);
  for (let n = 1; ; n++) {
    const target = path.join(dir, n === 1 ? filename : `${name} (${n})${ext}`);
    try {
      fs.writeFileSync(target, bytes, { flag: "wx" });
      return target;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
  }
}

export async function createContract(args) {
  const { propertyId } = args;
  const [property, tenants] = await Promise.all([getProperty(propertyId), listTenants(propertyId)]);
  const warnings = [];

  const tenantA = await findTenantA(args, tenants);
  if (!tenantA) {
    throw new Error("This property has no main tenant. Pass tenantA (name or id) or tenantADetails.");
  }

  const tenantB = [
    ...(args.tenantB || []).map((q) => findPerson(tenants, q, "tenant")),
    ...(args.newTenantB || []),
  ];
  if (!tenantB.length) throw new Error("Pass tenantB (existing tenants) or newTenantB (details).");

  // Terms default to the selected Tenant B's room assignment at this property
  const assigned = tenantB.find((t) => {
    const a = association(t, propertyId);
    return a?.moveinDate || a?.moveoutDate;
  });
  const room = assigned ? association(assigned, propertyId) : {};
  const total = (field) => tenantB.reduce((sum, t) => sum + (parseFloat(t[field]) || 0), 0);
  const pick = (given, fallback) => (given === undefined ? fallback : given);

  const contractData = {
    address: propertyAddress(property),
    unit: property.unit || "",
    room: pick(args.room, room.room || ""),
    noAircon: pick(args.noAircon, typeof room.noAircon === "boolean" ? room.noAircon : undefined),
    agreementDate: args.agreementDate || new Date().toLocaleDateString("en-CA"),
    leasePeriod: args.leasePeriod || "",
    moveInDate: args.moveInDate || isoDate(room.moveinDate),
    moveOutDate: args.moveOutDate || isoDate(room.moveoutDate),
    monthlyRental: pick(args.monthlyRental, total("rent") || ""),
    securityDeposit: pick(args.securityDeposit, total("deposit") || ""),
    partialDepositReceived: args.partialDepositAmount !== undefined,
    partialDepositAmount: args.partialDepositAmount,
    depositMonths: args.depositMonths,
    advanceMonths: args.advanceMonths,
    electricityBudget: String(args.electricityBudget ?? "400"),
    electricityFree: !!args.electricityFree,
    cleaningFee: String(args.cleaningFee ?? (assigned?.cleaningFee || "20")),
    paymentMethod: args.paymentMethod || "BANK_TRANSFER",
    fullPaymentReceived: !!args.fullPaymentReceived,
    pestControlClause: !!args.pestControlClause,
    airconFreeOfCharge: !!args.airconFreeOfCharge,
    forfeitAcCleanFee: !!args.forfeitAcCleanFee,
    acDeduction6Month: args.acDeduction6Month ?? 100,
    acDeduction1Year: args.acDeduction1Year ?? 200,
  };

  const missing = ["room", "moveInDate", "moveOutDate", "monthlyRental"].filter((k) => !contractData[k]);
  if (missing.length) {
    throw new Error(`Not on record for the selected Tenant B, please pass: ${missing.join(", ")}`);
  }
  if (contractData.moveOutDate <= contractData.moveInDate) {
    throw new Error(`moveOutDate ${contractData.moveOutDate} is not after moveInDate ${contractData.moveInDate}`);
  }
  if (!contractData.securityDeposit) {
    warnings.push("No deposit on record: the contract shows one month's rent as the deposit");
  }
  for (const t of [tenantA, ...tenantB]) {
    if (!(t.passportNumber || t.passport || t.finNumber || t.fin)) {
      warnings.push(`${t.name} has no passport or FIN number`);
    }
  }

  // Saved signatures are applied for main tenants only, as in the web form
  const signatureOf = (t) =>
    args.includeSignatures !== false && t?.properties?.some((p) => p.isMainTenant) ? t.signature : null;
  const signatures = { tenantA: signatureOf(tenantA), tenantB: signatureOf(assigned) };

  let settlement = null;
  if (args.showSettlementAccounts) {
    const sgd = property.settlementSgd || {};
    const vnd = property.settlementVnd || {};
    const filled = (a) => !!(a.bankName || a.accountNumber || a.accountHolderName);
    if (filled(sgd) || filled(vnd)) {
      settlement = { sgd, vnd, hasSgd: filled(sgd), hasVnd: filled(vnd) };
    } else {
      warnings.push("This property has no settlement accounts saved");
    }
  }

  const summary = {
    tenantA: tenantA.name,
    tenantB: tenantB.map((t) => t.name),
    ...Object.fromEntries(
      ["address", "room", "agreementDate", "moveInDate", "moveOutDate", "monthlyRental",
        "securityDeposit", "cleaningFee", "electricityBudget", "paymentMethod"]
        .map((k) => [k, contractData[k]]),
    ),
    signed: { tenantA: !!signatures.tenantA, tenantB: !!signatures.tenantB },
  };
  if (args.dryRun) return { dryRun: true, ...summary, warnings };

  const fonts = { regular: font("NotoSerif-Regular"), bold: font("NotoSerif-Bold") };
  const additionalClauses = (args.additionalClauses || []).map((text) => ({ text }));
  const languages = args.language === "both" ? ["en", "vi"] : [args.language || "en"];
  const files = [];

  for (const language of languages) {
    const pdf = new jsPDF("p", "mm", "a4");
    await drawContractPdf(pdf, {
      language,
      contractData,
      tenantA,
      tenantB,
      address: contractData.address,
      additionalClauses,
      signatures,
      settlement,
      fonts,
      addImage: signatureDrawer(warnings),
    });
    const filename = buildContractFilename({
      contractData,
      tenantB,
      address: contractData.address,
      language,
    });
    files.push(writeNew(OUTPUT_DIR, filename, Buffer.from(pdf.output("arraybuffer"))));
  }

  return { files, ...summary, warnings: [...new Set(warnings)] };
}
