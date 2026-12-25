/**
 * Contract PDF layout — pure functions, no DOM.
 *
 * Shared by the dashboard (ContractManagementComponent) and the MCP server
 * (mcp/), so both produce the same document. Clause wording lives in
 * contract-clauses.js; this file only lays it out on the page.
 */

import {
  formatDate,
  formatDateForFilename,
  formatRoomType,
  formatPaymentMethod,
  formatMonthsText,
  formatLeasePeriod,
  formatTenancyPeriod,
  calculateTotalRental,
  hasAircon,
  getSection1BaseClauseTexts,
  getAirconClauseIndexInSection1,
  getSection1BaseClauseTextsVi,
  buildSection2Clauses,
  buildSection2ClausesVi,
  formatDateVi,
  formatRoomTypeVi,
  formatPaymentMethodVi,
  formatMonthsTextVi,
  formatLeasePeriodVi,
  formatTenancyPeriodVi,
  EARLY_TERMINATION_TITLE,
  EARLY_TERMINATION_TITLE_VI,
  getEarlyTerminationLines,
  getEarlyTerminationLinesVi,
  formatEarlyTerminationLine,
} from "./contract-clauses.js";

/**
 * Whether the AC deduction clause applies: the room has an aircon and the fee
 * hasn't been forfeited. An explicit `noAircon` flag wins over the room type.
 */
export function acClauseVisible(contractData) {
  const aircon =
    typeof contractData.noAircon === "boolean"
      ? !contractData.noAircon
      : hasAircon(contractData.room);
  return aircon && !contractData.forfeitAcCleanFee;
}

function leasePeriodText(contractData) {
  const { leasePeriod, moveInDate, moveOutDate } = contractData;
  // A reversed date range has no meaningful length
  if (!leasePeriod?.trim() && new Date(moveOutDate) < new Date(moveInDate)) {
    return "[Lease Period]";
  }
  return formatLeasePeriod(contractData);
}

/**
 * [unit]-[tenantB]-[roomType]-[rent]-[dateRange]-[address].pdf
 */
export function buildContractFilename({ contractData, tenantB = [], address, language = "en" }) {
  const unit = contractData.unit
    ? contractData.unit.replace(/[^a-zA-Z0-9#-]/g, "_")
    : "";
  const names =
    Array.isArray(tenantB) && tenantB.length > 0
      ? tenantB.map((t) => t.name).join("_").replace(/[^a-zA-Z0-9_]/g, "_")
      : "TenantB";
  const roomType = formatRoomType(contractData.room).replace(/[^a-zA-Z0-9]/g, "_");
  const rent = contractData.monthlyRental ? `${contractData.monthlyRental}` : "0";
  const moveIn = formatDateForFilename(contractData.moveInDate);
  const moveOut = formatDateForFilename(contractData.moveOutDate);

  // Drop the unit (already the prefix), "Singapore" and the postcode
  let cleanAddress = address || "Address";
  if (contractData.unit) {
    const suffix = `, ${contractData.unit.trim()}`;
    if (cleanAddress.endsWith(suffix)) {
      cleanAddress = cleanAddress.slice(0, -suffix.length);
    }
  }
  cleanAddress = cleanAddress
    .replace(/,\s*#[^,]+$/, "")
    .trim()
    .replace(/,?\s*Singapore\s*\d*$/i, "")
    .replace(/,?\s*S\d{6}$/i, "")
    .replace(/,?\s*\d{6}$/i, "");

  const parts = [];
  if (unit) parts.push(unit);
  parts.push(names, roomType, rent);
  if (moveIn && moveOut) parts.push(`${moveIn}-${moveOut}`);
  parts.push(cleanAddress.replace(/[^a-zA-Z0-9]/g, "_") || "Address");
  return `${parts.join("-")}${language === "vi" ? "-VN" : ""}.pdf`;
}

function useFonts(pdf, fonts) {
  pdf.addFileToVFS("NotoSerif-Regular.ttf", fonts.regular);
  pdf.addFont("NotoSerif-Regular.ttf", "NotoSerif", "normal");
  pdf.addFileToVFS("NotoSerif-Bold.ttf", fonts.bold);
  pdf.addFont("NotoSerif-Bold.ttf", "NotoSerif", "bold");
  pdf.setFont("NotoSerif", "normal");
}

/**
 * Draw the contract onto a fresh A4 jsPDF document.
 *
 * @param {object} pdf - new jsPDF("p", "mm", "a4")
 * @param {object} contract
 * @param {"en"|"vi"} [contract.language]
 * @param {object} contract.contractData - terms (dates, rent, flags, …)
 * @param {object|null} contract.tenantA - { name, passport?, fin?, email? }
 * @param {object[]} contract.tenantB
 * @param {string} contract.address - full address, with or without the unit
 * @param {{text: string}[]} [contract.additionalClauses]
 * @param {{tenantA?: string, tenantB?: string}} [contract.signatures] - image URLs
 * @param {object|null} [contract.settlement] - { sgd, vnd, hasSgd, hasVnd }
 * @param {{regular: string, bold: string}} contract.fonts - base64 Noto Serif
 * @param {Function} contract.addImage - (pdf, url, x, y, w, h) => Promise
 */
export async function drawContractPdf(pdf, { language = "en", ...contract }) {
  useFonts(pdf, contract.fonts);
  await (language === "vi" ? drawVietnamese : drawEnglish)(pdf, contract);
  return pdf;
}

async function drawEnglish(pdf, {
  contractData,
  tenantA = null,
  tenantB = [],
  address,
  additionalClauses = [],
  signatures = {},
  settlement = null,
  addImage,
}) {
  // A4 dimensions in mm
  const pageWidth = 210;
  const pageHeight = 297;
  const margin = 20;
  const contentWidth = pageWidth - margin * 2;

  let currentY = margin;
  const lineHeight = 5;

  // Helper function to add page numbers at the bottom center of each page
  const addPageNumbers = () => {
    const totalPages = pdf.internal.getNumberOfPages();

    // Save current settings
    const currentFontSize = pdf.internal.getFontSize();
    const currentFont = pdf.internal.getFont();

    for (let i = 1; i <= totalPages; i++) {
      pdf.setPage(i);
      pdf.setFontSize(10);
      pdf.setFont("NotoSerif", "normal");

      // Add page number at middle bottom
      const pageText = `${i}`;
      const textWidth = pdf.getTextWidth(pageText);
      const x = (pageWidth - textWidth) / 2;
      const y = pageHeight - 10; // 10mm from bottom

      pdf.text(pageText, x, y);
    }

    // Restore settings
    pdf.setFontSize(currentFontSize);
    pdf.setFont(currentFont.fontName, currentFont.fontStyle);
  };

  // Helper function to add text with automatic page breaks
  const addText = (text, options = {}) => {
    // If text is empty/null/undefined, just add spacing if provided
    if (!text || String(text).trim() === "") {
      currentY += options.spacing || 0;
      return;
    }

    const fontSize = options.fontSize || 10;
    const isBold = options.bold || false;
    const isCenter = options.center || false;
    const leftMargin = options.indent ? margin + 10 : margin;

    pdf.setFontSize(fontSize);
    if (isBold) {
      pdf.setFont("NotoSerif", "bold");
    } else {
      pdf.setFont("NotoSerif", "normal");
    }

    // Check if we need a new page (leaving space for page number)
    if (currentY > pageHeight - margin - 20) {
      pdf.addPage();
      currentY = margin;
    }

    // Split text into lines that fit the width
    const maxWidth = contentWidth - (options.indent ? 10 : 0);
    const lines = pdf.splitTextToSize(String(text), maxWidth);

    for (let i = 0; i < lines.length; i++) {
      if (currentY > pageHeight - margin - 20) {
        pdf.addPage();
        currentY = margin;
      }

      if (isCenter) {
        const textWidth = pdf.getTextWidth(lines[i]);
        pdf.text(lines[i], (pageWidth - textWidth) / 2, currentY);
      } else {
        pdf.text(lines[i], leftMargin, currentY);
      }
      currentY += lineHeight;
    }

    currentY += options.spacing || 0;
  };

  // Generate contract content
  const tenantAInfo = tenantA
    ? {
        name: tenantA.name,
        passport: tenantA.passportNumber || tenantA.passport || "",
        fin: tenantA.finNumber || tenantA.fin || "",
        email: tenantA.email || "",
      }
    : {
          name: "[Tenant A Name]",
          passport: "[Tenant A Passport]",
          fin: "[Tenant A FIN]",
          email: "[Email]",
        };

  let tenantBInfo;
  if (
    Array.isArray(tenantB) &&
    tenantB.length > 0
  ) {
    // Multiple tenants selected
    tenantBInfo = tenantB.map((tenant) => ({
      name: tenant.name,
      passport: tenant.passportNumber || tenant.passport || "",
      fin: tenant.finNumber || tenant.fin || "",
    }));
  } else {
    // No tenant selected - show placeholder
    tenantBInfo = [
      {
        name: "[Tenant B Name]",
        passport: "[Tenant B Passport]",
        fin: "[Tenant B FIN]",
      },
    ];
  }

  const unit = contractData.unit || "";
  const rawAddr = address || "[Property Address]";
  // Strip trailing ", unit" to avoid duplication, then put unit at the front
  let cleanAddr = rawAddr;
  if (unit) {
    const suffix = `, ${unit}`;
    if (cleanAddr.endsWith(suffix)) {
      cleanAddr = cleanAddr.slice(0, -suffix.length).trim();
    }
  }
  const propertyAddressForPDF = unit ? `${unit}, ${cleanAddr}` : cleanAddr;

  // Header
  addText("HOUSE SHARING AGREEMENT", {
    fontSize: 16,
    bold: true,
    center: true,
    spacing: 10,
  });
  addText(`Full address: ${propertyAddressForPDF}`, { center: true });
  addText(`Room: ${formatRoomType(contractData.room)}`, {
    center: true,
  });
  addText(
    `THIS AGREEMENT is made on: ${
      contractData.agreementDate ||
      new Date().toISOString().split("T")[0]
    }`,
    { center: true, spacing: 15 },
  );

  // Parties
  addText("BETWEEN", { bold: true, spacing: 5 });
  addText(`Main tenant: ${tenantAInfo.name}`, { indent: true });
  if (tenantAInfo.passport) {
    addText(`Passport: ${tenantAInfo.passport}`, { indent: true });
  }
  if (tenantAInfo.fin) {
    addText(`FIN: ${tenantAInfo.fin}`, { indent: true });
  }
  addText(`Email: ${tenantAInfo.email}`, { indent: true });
  {
    const sa = settlement;
    if (sa) {
      addText("Settlement Accounts:", { indent: true, bold: true });
      if (sa.hasSgd) {
        const parts = [];
        if (sa.sgd.bankName) parts.push(`Bank: ${sa.sgd.bankName}`);
        if (sa.sgd.accountHolderName)
          parts.push(`Name: ${sa.sgd.accountHolderName}`);
        if (sa.sgd.accountNumber)
          parts.push(`Account No: ${sa.sgd.accountNumber}`);
        addText(`SGD — ${parts.join(", ")}`, { indent: true });
      }
      if (sa.hasVnd) {
        const parts = [];
        if (sa.vnd.bankName) parts.push(`Bank: ${sa.vnd.bankName}`);
        if (sa.vnd.accountHolderName)
          parts.push(`Name: ${sa.vnd.accountHolderName}`);
        if (sa.vnd.accountNumber)
          parts.push(`Account No: ${sa.vnd.accountNumber}`);
        addText(`VND — ${parts.join(", ")}`, { indent: true });
      }
    }
  }
  addText(
    "(Hereinafter called \"TenantA\" which expresses together where the context so admits, shall include all persons having title under 'TenantA') of the one part.",
    { indent: true, spacing: 10 },
  );

  addText("AND", { bold: true, spacing: 5 });
  // Handle multiple Tenant B entries
  for (let index = 0; index < tenantBInfo.length; index++) {
    const tenant = tenantBInfo[index];
    const isLastTenant = index === tenantBInfo.length - 1;

    if (tenantBInfo.length > 1) {
      addText("Tenant " + (index + 1) + ":", {
        indent: true,
        bold: true,
        spacing: 2,
      });
    }

    const nameValue = tenant.name || "[Tenant Name]";
    addText("Name: " + nameValue, { indent: true });

    if (tenant.passport && String(tenant.passport).trim()) {
      addText("Passport: " + String(tenant.passport), { indent: true });
    }

    if (tenant.fin && String(tenant.fin).trim()) {
      addText("FIN: " + String(tenant.fin), {
        indent: true,
        spacing: isLastTenant ? 0 : 5,
      });
    } else if (!isLastTenant) {
      addText("", { spacing: 5 });
    }
  }
  addText(
    "(Hereinafter called \"Tenant B\", which expresses together with where the context so admits, shall include all persons having title under ' Tenant B') of the one part.",
    { indent: true, spacing: 10 },
  );

  addText(
    `Payment method: ${formatPaymentMethod(
      contractData.paymentMethod,
    )}`,
    {
      spacing: 10,
    },
  );

  // Agreement terms
  addText("NOW IT IS HEREBY AGREED AS FOLLOWS:", {
    bold: true,
    spacing: 8,
  });

  // Contract details as simple text
  addText(`Lease Period: ${leasePeriodText(contractData)}`, {
    bold: true,
    spacing: 8,
  });
  addText(`Tenancy Period: ${formatTenancyPeriod(contractData)}`, {
    bold: true,
    spacing: 8,
  });
  addText("Moving Time: Move in after 15:00, Move out before 11:00", {
    bold: true,
    spacing: 8,
  });

  addText(
    `Monthly Rental: $${
      contractData.monthlyRental || "[Monthly Rental]"
    }`,
    { bold: true, spacing: 5 },
  );
  addText("*Room rental rate is strictly confidential", {
    fontSize: 9,
    indent: true,
  });
  addText(
    "*Renewal contract is subject to mutual agreement by Tenant A and Tenant B",
    { fontSize: 9, indent: true },
  );
  addText('*Payable by the 1st Day of each calendar month to "Tenant A"', {
    fontSize: 9,
    indent: true,
    spacing: contractData.fullPaymentReceived ? 0 : 8,
  });

  // Add full payment confirmation note if checked
  if (contractData.fullPaymentReceived) {
    addText(
      `*Tenant A hereby confirms receipt of full rental payment for the entire tenancy period (S$${calculateTotalRental(contractData).toFixed(
        2,
      )})`,
      { fontSize: 12, bold: true, indent: true, spacing: 8 },
    );
  }

  addText(
    `Security Deposit: $${
      contractData.securityDeposit ||
      contractData.monthlyRental ||
      "[Security Deposit]"
    }${
      contractData.partialDepositReceived &&
      contractData.partialDepositAmount
        ? ` (Partial deposit received: $${contractData.partialDepositAmount})`
        : ""
    }`,
    { bold: true, spacing: 5 },
  );
  addText(
    "*This deposit shall not be utilised to set off rent due and payable during the currency of this Agreement",
    { fontSize: 9, indent: true, spacing: 10 },
  );

  addText(
    "Monthly rentals include Wi-Fi, utilities, gas, usage of condominium facilities such as swimming pool, barbequepit and multi-purpose hall.",
    { fontSize: 9, spacing: 10 },
  );

  // Section 1
  addText("1. TENANT B(S) HEREBY AGREE(S) WITH TENANT A AS FOLLOWS:", {
    bold: true,
    fontSize: 12,
    spacing: 10,
  });

  const section1Clauses = [];

  // Conditionally add rent payment clauses
  if (!contractData.fullPaymentReceived) {
    const depositText = formatMonthsText(
      contractData.depositMonths || 1,
    );
    const advanceText = formatMonthsText(
      contractData.advanceMonths || 1,
    );
    const agreementDate = contractData.agreementDate
      ? formatDate(contractData.agreementDate)
      : "[Agreement Date]";
    const moveInDate = contractData.moveInDate
      ? formatDate(contractData.moveInDate)
      : "[Move-in Date]";

    section1Clauses.push(
      `a) To pay the equivalent of ${depositText}'s rent as a deposit on the agreement date (${agreementDate}) and ${advanceText}'s rent as an advance on the move-in date (${moveInDate}). The deposit is to be held by TenantA as security for the due performance and observance by TenantB of all covenants, conditions, and stipulations on the part of Tenant B herein contained, failing which TenantB shall forfeit to TenantA the said deposit or such part thereof as may be necessary to remedy such default.`,
      "b) In addition, and without prejudice to any other right power or remedy of Tenant A if the rent hereby reserved or any part thereof shall remain unpaid for 7 (SEVEN) days after the same shall have become due then, Tenant A shall forfeit the security deposit and at anytime thereafter, repossess The Room and remove all Tenant B's belongings from The Room without being liable for any loss or damage of such removal.",
    );
  }

  // Add remaining clauses with appropriate letters
  const baseClauseTexts = getSection1BaseClauseTexts(contractData);

  // Add remaining clauses with proper letter sequence, skipping air-conditioner clause if no aircon
  let clauseOffset = 0;
  baseClauseTexts.forEach((clauseText, index) => {
    // Check if this is the air-conditioner clause
    const isAirconClause = clauseText.includes("air-conditioner servicing");

    // Skip air-conditioner clause if room has no aircon, or if forfeited
    if (isAirconClause && !acClauseVisible(contractData)) {
      clauseOffset = 1; // Adjust offset for subsequent clauses
      return;
    }

    const letterIndex = contractData.fullPaymentReceived
      ? index - clauseOffset
      : index + 2 - clauseOffset;
    const letter = String.fromCharCode(97 + letterIndex); // a, b, c, etc.
    section1Clauses.push(`${letter}) ${clauseText}`);
  });

  section1Clauses.forEach((clause) => {
    addText(clause, { indent: true, spacing: 3 });
  });

  // Add additional clauses if any
  additionalClauses.forEach((clause, index) => {
    const letter = String.fromCharCode(97 + index + 21); // Start from 'v'
    if (clause.text.trim()) {
      addText(`${letter}) ${clause.text}`, { indent: true, spacing: 3 });
    }
  });

  currentY += 15;

  // Section 2
  addText("2) AND PROVIDED ALWAYS AS IT IS HEREBY AGREED AS FOLLOWS:", {
    bold: true,
    fontSize: 12,
    spacing: 10,
  });

  const section2Clauses = buildSection2Clauses(contractData);

  section2Clauses.forEach((clause) => {
    addText(clause, { indent: true, spacing: 5 });
  });

  // Section 3: Early termination
  currentY += 15;
  addText(EARLY_TERMINATION_TITLE, { bold: true, fontSize: 12, spacing: 10 });
  getEarlyTerminationLines().forEach((line) => {
    addText(formatEarlyTerminationLine(line), {
      indent: true,
      bold: line.kind === "heading",
      spacing: 3,
    });
  });

  currentY += 20;

  // Signature section
  const signatureHeight = 20;

  // Check if we need a new page for the entire signature section (text + signatures)
  // Only create new page if we're very close to the bottom (less than 80 units remaining)
  if (currentY + 80 > pageHeight - margin) {
    pdf.addPage();
    currentY = margin;
  }

  addText(
    "By signing below, both parties agree to abide by all the above terms and conditions",
    { bold: true, center: true, spacing: 15 },
  );

  try {
    // Add Tenant A signature
    if (signatures.tenantA) {
      console.log(
        "📝 Adding Tenant A signature to PDF:",
        signatures.tenantA,
      );
      await addImage(
        pdf,
        signatures.tenantA,
        30,
        currentY,
        60,
        signatureHeight,
      );
    }

    // Add Tenant B signature
    if (signatures.tenantB) {
      console.log(
        "📝 Adding Tenant B signature to PDF:",
        signatures.tenantB,
      );
      await addImage(
        pdf,
        signatures.tenantB,
        120,
        currentY,
        60,
        signatureHeight,
      );
    }
  } catch (error) {
    console.warn("⚠️ Error adding signatures to PDF:", error);
  }

  currentY += signatureHeight + 15;

  // Add signature labels and names
  pdf.setFontSize(12);
  pdf.text("Tenant A", 30, currentY);
  pdf.text("Tenant B", 120, currentY);

  currentY += 10;
  pdf.setFontSize(10);
  pdf.text(tenantAInfo.name || "[Tenant A]", 30, currentY);

  // Handle multiple Tenant B names - show each on a separate line
  const tenantBX = 120; // X position for Tenant B
  let tenantBY = currentY; // Starting Y position

  tenantBInfo.forEach((tenant, index) => {
    const tenantName = tenant.name || "[Tenant B]";
    pdf.text(tenantName, tenantBX, tenantBY);
    tenantBY += 5; // Move to next line for next tenant
  });

  // Add page numbers to all pages
  addPageNumbers();
}

async function drawVietnamese(pdf, {
  contractData,
  tenantA = null,
  tenantB = [],
  address,
  additionalClauses = [],
  signatures = {},
  settlement = null,
  addImage,
}) {
  const pageWidth = 210;
  const pageHeight = 297;
  const margin = 20;
  const contentWidth = pageWidth - margin * 2;

  let currentY = margin;
  const lineHeight = 5;

  const addPageNumbers = () => {
    const totalPages = pdf.internal.getNumberOfPages();
    const currentFontSize = pdf.internal.getFontSize();
    const currentFont = pdf.internal.getFont();
    for (let i = 1; i <= totalPages; i++) {
      pdf.setPage(i);
      pdf.setFontSize(10);
      pdf.setFont("NotoSerif", "normal");
      const pageText = `${i}`;
      const textWidth = pdf.getTextWidth(pageText);
      const x = (pageWidth - textWidth) / 2;
      const y = pageHeight - 10;
      pdf.text(pageText, x, y);
    }
    pdf.setFontSize(currentFontSize);
    pdf.setFont(currentFont.fontName, currentFont.fontStyle);
  };

  const addText = (text, options = {}) => {
    if (!text || String(text).trim() === "") {
      currentY += options.spacing || 0;
      return;
    }
    const fontSize = options.fontSize || 10;
    const isBold = options.bold || false;
    const isCenter = options.center || false;
    const leftMargin = options.indent ? margin + 10 : margin;

    pdf.setFontSize(fontSize);
    pdf.setFont("NotoSerif", isBold ? "bold" : "normal");

    if (currentY > pageHeight - margin - 20) {
      pdf.addPage();
      currentY = margin;
    }

    const maxWidth = contentWidth - (options.indent ? 10 : 0);
    const lines = pdf.splitTextToSize(String(text), maxWidth);

    for (let i = 0; i < lines.length; i++) {
      if (currentY > pageHeight - margin - 20) {
        pdf.addPage();
        currentY = margin;
      }
      if (isCenter) {
        const textWidth = pdf.getTextWidth(lines[i]);
        pdf.text(lines[i], (pageWidth - textWidth) / 2, currentY);
      } else {
        pdf.text(lines[i], leftMargin, currentY);
      }
      currentY += lineHeight;
    }
    currentY += options.spacing || 0;
  };

  const tenantAInfo = tenantA
    ? {
        name: tenantA.name,
        passport: tenantA.passportNumber || tenantA.passport || "",
        fin: tenantA.finNumber || tenantA.fin || "",
        email: tenantA.email || "",
      }
    : {
          name: "[Tên Bên A]",
          passport: "[Số hộ chiếu Bên A]",
          fin: "[Số FIN Bên A]",
          email: "[Email]",
        };

  let tenantBInfo;
  if (
    Array.isArray(tenantB) &&
    tenantB.length > 0
  ) {
    tenantBInfo = tenantB.map((tenant) => ({
      name: tenant.name,
      passport: tenant.passportNumber || tenant.passport || "",
      fin: tenant.finNumber || tenant.fin || "",
    }));
  } else {
    tenantBInfo = [{ name: "[Tên Bên B]", passport: "[Số hộ chiếu Bên B]", fin: "[Số FIN Bên B]" }];
  }

  const unit = contractData.unit || "";
  const rawAddr = address || "[Địa chỉ căn hộ]";
  let cleanAddr = rawAddr;
  if (unit) {
    const suffix = `, ${unit}`;
    if (cleanAddr.endsWith(suffix)) {
      cleanAddr = cleanAddr.slice(0, -suffix.length).trim();
    }
  }
  const propertyAddressForPDF = unit ? `${unit}, ${cleanAddr}` : cleanAddr;

  // Header
  addText("HỢP ĐỒNG THUÊ PHÒNG Ở GHÉP", {
    fontSize: 16,
    bold: true,
    center: true,
    spacing: 10,
  });
  addText(`Địa chỉ đầy đủ: ${propertyAddressForPDF}`, { center: true });
  addText(`Phòng: ${formatRoomTypeVi(contractData.room)}`, { center: true });
  addText(
    `HỢP ĐỒNG NÀY được lập vào ngày: ${formatDateVi(
      contractData.agreementDate ||
        new Date().toISOString().split("T")[0],
    )}`,
    { center: true, spacing: 15 },
  );

  // Parties
  addText("GIỮA", { bold: true, spacing: 5 });
  addText(`Người thuê chính (Bên A): ${tenantAInfo.name}`, { indent: true });
  if (tenantAInfo.passport) {
    addText(`Số hộ chiếu: ${tenantAInfo.passport}`, { indent: true });
  }
  if (tenantAInfo.fin) {
    addText(`Số FIN: ${tenantAInfo.fin}`, { indent: true });
  }
  addText(`Email: ${tenantAInfo.email}`, { indent: true });
  {
    const sa = settlement;
    if (sa) {
      addText("Tài khoản thanh toán:", { indent: true, bold: true });
      if (sa.hasSgd) {
        const parts = [];
        if (sa.sgd.bankName) parts.push(`Ngân hàng: ${sa.sgd.bankName}`);
        if (sa.sgd.accountHolderName)
          parts.push(`Chủ tài khoản: ${sa.sgd.accountHolderName}`);
        if (sa.sgd.accountNumber)
          parts.push(`Số tài khoản: ${sa.sgd.accountNumber}`);
        addText(`SGD — ${parts.join(", ")}`, { indent: true });
      }
      if (sa.hasVnd) {
        const parts = [];
        if (sa.vnd.bankName) parts.push(`Ngân hàng: ${sa.vnd.bankName}`);
        if (sa.vnd.accountHolderName)
          parts.push(`Chủ tài khoản: ${sa.vnd.accountHolderName}`);
        if (sa.vnd.accountNumber)
          parts.push(`Số tài khoản: ${sa.vnd.accountNumber}`);
        addText(`VND — ${parts.join(", ")}`, { indent: true });
      }
    }
  }
  addText(
    "(Sau đây gọi là \"Bên A\"; trong trường hợp ngữ cảnh cho phép, thuật ngữ này bao gồm tất cả những người có quyền lợi hợp pháp thông qua \"Bên A\") là một bên của Hợp đồng này.",
    { indent: true, spacing: 10 },
  );

  addText("VÀ", { bold: true, spacing: 5 });
  for (let index = 0; index < tenantBInfo.length; index++) {
    const tenant = tenantBInfo[index];
    const isLastTenant = index === tenantBInfo.length - 1;
    if (tenantBInfo.length > 1) {
      addText(`Bên B${index + 1}:`, { indent: true, bold: true, spacing: 2 });
    }
    const nameValue = tenant.name || "[Họ tên]";
    addText("Họ và tên: " + nameValue, { indent: true });
    if (tenant.passport && String(tenant.passport).trim()) {
      addText("Số hộ chiếu: " + String(tenant.passport), { indent: true });
    }
    if (tenant.fin && String(tenant.fin).trim()) {
      addText("Số FIN: " + String(tenant.fin), {
        indent: true,
        spacing: isLastTenant ? 0 : 5,
      });
    } else if (!isLastTenant) {
      addText("", { spacing: 5 });
    }
  }
  addText(
    "(Sau đây gọi là \"Bên B\"; trong trường hợp ngữ cảnh cho phép, thuật ngữ này bao gồm tất cả những người có quyền lợi hợp pháp thông qua \"Bên B\") là một bên của Hợp đồng này.",
    { indent: true, spacing: 10 },
  );

  addText(
    `Hình thức thanh toán: ${formatPaymentMethodVi(contractData.paymentMethod)}`,
    { spacing: 10 },
  );

  // Agreement terms
  addText("CÁC BÊN NAY THỎA THUẬN NHƯ SAU:", { bold: true, spacing: 8 });
  addText(`Thời hạn thuê: ${formatLeasePeriodVi(contractData)}`, {
    bold: true,
    spacing: 8,
  });
  addText(`Thời gian thuê: ${formatTenancyPeriodVi(contractData)}`, {
    bold: true,
    spacing: 8,
  });
  addText("Thời gian nhận/trả phòng: Nhận phòng sau 15:00, trả phòng trước 11:00", {
    bold: true,
    spacing: 8,
  });

  addText(
    `Tiền thuê hàng tháng: $${
      contractData.monthlyRental || "[Tiền thuê hàng tháng]"
    }`,
    { bold: true, spacing: 5 },
  );
  addText("*Mức giá thuê phòng được bảo mật tuyệt đối", {
    fontSize: 9,
    indent: true,
  });
  addText("*Việc gia hạn hợp đồng phải được cả Bên A và Bên B đồng ý", {
    fontSize: 9,
    indent: true,
  });
  addText('*Thanh toán vào ngày 1 hàng tháng cho "Bên A"', {
    fontSize: 9,
    indent: true,
    spacing: contractData.fullPaymentReceived ? 0 : 8,
  });

  if (contractData.fullPaymentReceived) {
    addText(
      `*Bên A xác nhận đã nhận đủ toàn bộ tiền thuê cho toàn bộ thời gian thuê (S$${calculateTotalRental(contractData).toFixed(
        2,
      )})`,
      { fontSize: 12, bold: true, indent: true, spacing: 8 },
    );
  }

  addText(
    `Tiền đặt cọc: $${
      contractData.securityDeposit ||
      contractData.monthlyRental ||
      "[Tiền đặt cọc]"
    }${
      contractData.partialDepositReceived &&
      contractData.partialDepositAmount
        ? ` (Đã nhận cọc một phần: $${contractData.partialDepositAmount})`
        : ""
    }`,
    { bold: true, spacing: 5 },
  );
  addText(
    "*Khoản tiền đặt cọc này không được dùng để khấu trừ vào tiền thuê nhà phải trả trong suốt thời hạn của Hợp đồng này",
    { fontSize: 9, indent: true, spacing: 10 },
  );

  addText(
    "Tiền thuê hàng tháng đã bao gồm Wi-Fi, tiện ích (điện, nước), gas, và việc sử dụng các tiện ích chung của khu chung cư như hồ bơi, khu vực nướng BBQ và phòng sinh hoạt đa năng.",
    { fontSize: 9, spacing: 10 },
  );

  // Section 1
  addText("1. BÊN B (CÁC BÊN B) CAM KẾT VỚI BÊN A NHƯ SAU:", {
    bold: true,
    fontSize: 12,
    spacing: 10,
  });

  const section1Clauses = [];

  if (!contractData.fullPaymentReceived) {
    const depositText = formatMonthsTextVi(contractData.depositMonths || 1);
    const advanceText = formatMonthsTextVi(contractData.advanceMonths || 1);
    const agreementDate = contractData.agreementDate
      ? formatDateVi(contractData.agreementDate)
      : "[Ngày ký]";
    const moveInDate = contractData.moveInDate
      ? formatDateVi(contractData.moveInDate)
      : "[Ngày dọn vào]";

    section1Clauses.push(
      `a) Thanh toán khoản tiền tương đương ${depositText} tiền thuê nhà làm tiền đặt cọc vào ngày ký hợp đồng (${agreementDate}), và khoản tiền tương đương ${advanceText} tiền thuê nhà làm tiền tạm ứng vào ngày dọn vào (${moveInDate}). Khoản tiền đặt cọc này sẽ do Bên A giữ để bảo đảm cho việc Bên B thực hiện đầy đủ và nghiêm túc tất cả các cam kết, điều kiện và điều khoản quy định đối với Bên B trong Hợp đồng này; nếu vi phạm, Bên B sẽ bị mất toàn bộ hoặc một phần khoản tiền đặt cọc nêu trên tương ứng với mức cần thiết để khắc phục hậu quả vi phạm đó.`,
      "b) Ngoài ra, và không ảnh hưởng đến bất kỳ quyền, thẩm quyền hoặc biện pháp khắc phục nào khác của Bên A, nếu tiền thuê nhà theo Hợp đồng này hoặc bất kỳ phần nào của khoản tiền đó không được thanh toán trong vòng 7 (BẢY) ngày kể từ ngày đến hạn, Bên A có quyền tịch thu tiền đặt cọc và, vào bất kỳ thời điểm nào sau đó, thu hồi lại Phòng và di dời toàn bộ tài sản của Bên B ra khỏi Phòng mà không phải chịu trách nhiệm về bất kỳ tổn thất hoặc thiệt hại nào phát sinh từ việc di dời đó.",
    );
  }

  const baseClauseTextsVi = getSection1BaseClauseTextsVi(contractData);
  const airconIdx = getAirconClauseIndexInSection1(contractData);

  let clauseOffset = 0;
  baseClauseTextsVi.forEach((clauseText, index) => {
    if (index === airconIdx && !acClauseVisible(contractData)) {
      clauseOffset = 1;
      return;
    }
    const letterIndex = contractData.fullPaymentReceived
      ? index - clauseOffset
      : index + 2 - clauseOffset;
    const letter = String.fromCharCode(97 + letterIndex);
    section1Clauses.push(`${letter}) ${clauseText}`);
  });

  section1Clauses.forEach((clause) => {
    addText(clause, { indent: true, spacing: 3 });
  });

  // Additional (custom) clauses are free text entered by the admin —
  // kept as-authored since there is no reliable canonical translation.
  additionalClauses.forEach((clause, index) => {
    const letter = String.fromCharCode(97 + index + 21);
    if (clause.text.trim()) {
      addText(`${letter}) ${clause.text}`, { indent: true, spacing: 3 });
    }
  });

  currentY += 15;

  // Section 2
  addText("2) VÀ CÁC BÊN THỎA THUẬN THÊM NHƯ SAU:", {
    bold: true,
    fontSize: 12,
    spacing: 10,
  });

  const section2ClausesVi = buildSection2ClausesVi(contractData);
  section2ClausesVi.forEach((clause) => {
    addText(clause, { indent: true, spacing: 5 });
  });

  // Section 3: Early termination
  currentY += 15;
  addText(EARLY_TERMINATION_TITLE_VI, { bold: true, fontSize: 12, spacing: 10 });
  getEarlyTerminationLinesVi().forEach((line) => {
    addText(formatEarlyTerminationLine(line), {
      indent: true,
      bold: line.kind === "heading",
      spacing: 3,
    });
  });

  currentY += 20;

  // Signature section
  const signatureHeight = 20;
  if (currentY + 80 > pageHeight - margin) {
    pdf.addPage();
    currentY = margin;
  }

  addText(
    "Bằng việc ký tên dưới đây, cả hai bên đồng ý tuân thủ đầy đủ các điều khoản và điều kiện nêu trên",
    { bold: true, center: true, spacing: 15 },
  );

  try {
    if (signatures.tenantA) {
      await addImage(pdf, signatures.tenantA, 30, currentY, 60, signatureHeight);
    }
    if (signatures.tenantB) {
      await addImage(pdf, signatures.tenantB, 120, currentY, 60, signatureHeight);
    }
  } catch (error) {
    console.warn("⚠️ Error adding signatures to PDF:", error);
  }

  currentY += signatureHeight + 15;

  pdf.setFontSize(12);
  pdf.text("Bên A", 30, currentY);
  pdf.text("Bên B", 120, currentY);

  currentY += 10;
  pdf.setFontSize(10);
  pdf.text(tenantAInfo.name || "[Bên A]", 30, currentY);

  const tenantBX = 120;
  let tenantBY = currentY;
  tenantBInfo.forEach((tenant) => {
    pdf.text(tenant.name || "[Bên B]", tenantBX, tenantBY);
    tenantBY += 5;
  });

  addPageNumbers();
}
