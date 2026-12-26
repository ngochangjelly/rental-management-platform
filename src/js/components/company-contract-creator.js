/**
 * /company-create-contract — the public contract form with a company as
 * landlord. Form behaviour comes from PublicContractCreator; this adds the
 * company fields and swaps in the company contract template.
 */

import { buildFilename, PublicContractCreator, showToast } from "./public-contract-creator.js";
import { createCompanyContractPDF } from "./company-contract-pdf.js";
import { renderCompanyContractPreview } from "./company-contract-preview.js";

// state.company key → input id. The rest of the form uses the shared fields:
// tenantA is the company, tenantsB the tenants, settlementSgd its bank account.
const COMPANY_DETAILS = {
  uen: "ccCompanyUen",
  representative: "ccCompanyRep",
  bankSwift: "ccBankSwift",
  bankCode: "ccBankCode",
};
const CONTRACT_AMOUNTS = {
  acMonthlyFee: "ccAcMonthlyFee",
  lateFeePerDay: "ccLateFee",
  minorRepairCap: "ccMinorRepairCap",
  moveOutCleaningFee: "ccMoveOutCleaning",
  marketingFee: "ccMarketingFee",
};
const COMPANY_FIELDS = { ...COMPANY_DETAILS, ...CONTRACT_AMOUNTS };

// The same for every contract, so "Tạo mới" keeps them
const KEPT_ON_RESET = ["ccTenantAName", "ccSgdBank", "ccSgdHolder", "ccSgdAccNo", ...Object.values(COMPANY_DETAILS)];

const field = (id) => document.getElementById(id);

// URA: private homes may not be let for less than 3 consecutive months.
// https://www.ura.gov.sg/guidelines/property-and-business-owners/property/renting-property/
const MINIMUM_STAY_MONTHS = 3;

// The last day counts, so 2 Jan to 1 Apr is 3 months
function isMinimumStay(moveIn, moveOut) {
  const [year, month, day] = moveIn.split("-").map(Number);
  const lastOfMonth = new Date(Date.UTC(year, month - 1 + MINIMUM_STAY_MONTHS + 1, 0)).getUTCDate();
  const earliestEnd = Date.UTC(year, month - 1 + MINIMUM_STAY_MONTHS, Math.min(day, lastOfMonth) - 1);
  return Date.parse(moveOut) >= earliestEnd;
}

export class CompanyContractCreator extends PublicContractCreator {
  get storage() {
    return {
      draftKey: "companyContractDraft",
      draftsKey: "companyContractDrafts",
      nameIncludesPartyA: false, // always the same company
    };
  }

  get tenantLabel() {
    return "Người thuê ";
  }

  get tenantIdLabel() {
    return "NRIC / FIN";
  }

  get requiredFields() {
    return [
      { id: "ccAddress", label: "Địa chỉ" },
      { id: "ccUnit", label: "Số phòng / Unit" },
      { id: "ccRoom", label: "Loại phòng" },
      { id: "ccAgreementDate", label: "Ngày ký" },
      { id: "ccMoveIn", label: "Ngày vào ở" },
      { id: "ccMoveOut", label: "Ngày kết thúc" },
      { id: "ccRental", label: "Tiền thuê" },
      { id: "ccTenantAName", label: "Tên công ty" },
      { id: "ccCompanyUen", label: "UEN" },
      { id: "ccCompanyRep", label: "Người đại diện ký" },
      { id: "ccSgdBank", label: "Ngân hàng" },
      { id: "ccSgdAccNo", label: "Số tài khoản" },
      { id: "ccElecBudget", label: "Tiện ích tối đa" },
      { id: "ccMinorRepairCap", label: "Sửa chữa nhỏ tối đa" },
    ];
  }

  _validateForExport() {
    // Fields under "Tùy Chọn Thêm" can be the ones missing
    if (!field("ccMinorRepairCap").value.trim()) field("additionalOptions").classList.add("show");
    if (!super._validateForExport()) return false;
    if (isMinimumStay(field("ccMoveIn").value, field("ccMoveOut").value)) return true;

    const message = `Thời hạn thuê tối thiểu ${MINIMUM_STAY_MONTHS} tháng (quy định URA)`;
    this._showFieldError(field("ccMoveOut"), message);
    field("ccMoveOut").scrollIntoView({ behavior: "smooth", block: "center" });
    showToast(message, "error", 5000);
    return false;
  }

  _createPDF(state) {
    return createCompanyContractPDF(state);
  }

  _filename(state) {
    return `TA-${buildFilename(state)}`;
  }

  _buildPreviewHTML(state) {
    return renderCompanyContractPreview(state);
  }

  _collectState() {
    const company = { idChecked: field("ccIdChecked").checked };
    for (const [key, id] of Object.entries(COMPANY_FIELDS)) company[key] = field(id).value;
    return { ...super._collectState(), company };
  }

  _restoreState(state, sessionId) {
    // Before super, which renders the preview from the form
    const company = state.company || {};
    for (const [key, id] of Object.entries(COMPANY_FIELDS)) {
      field(id).value = company[key] ?? field(id).defaultValue;
    }
    field("ccIdChecked").checked = Boolean(company.idChecked);
    super._restoreState(state, sessionId);
  }

  _resetContract() {
    const kept = KEPT_ON_RESET.map((id) => [id, field(id).value]);
    if (!super._resetContract()) return false;
    kept.forEach(([id, value]) => { field(id).value = value; });
    Object.values(CONTRACT_AMOUNTS).forEach((id) => { field(id).value = field(id).defaultValue; });
    field("ccIdChecked").checked = false;
    // Lets the base class save the draft and refresh everything that depends on the form
    field("ccTenantAName").dispatchEvent(new Event("input", { bubbles: true }));
    this._syncToggleRowsFromState();
    return true;
  }
}
