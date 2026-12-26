/** On-page preview of the company tenancy agreement, from the same template as the PDF. */

import { buildCompanyContract, parseRuns } from "./company-contract-template.js";

const escapeHtml = (text) =>
  String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function html(marked) {
  return parseRuns(marked)
    .map(({ text, underline, bold, sup }) => {
      let out = escapeHtml(text);
      if (sup) out = `<sup>${out}</sup>`;
      if (bold) out = `<strong>${out}</strong>`;
      if (underline) out = `<u>${out}</u>`;
      return out;
    })
    .join("");
}

const p = (text, style = "") => `<p style="margin:0 0 10px;${style}">${html(text)}</p>`;
const table = (rows) => `
  <table class="table table-sm table-bordered" style="font-size:inherit;">
    ${rows.map((row, i) => `<tr>${row.map((cell) => (i ? `<td>${html(cell)}</td>` : `<th>${html(cell)}</th>`)).join("")}</tr>`).join("")}
  </table>`;
const section = (content) => `<div style="margin-top:24px;border-top:1px solid #d5deec;padding-top:16px;">${content}</div>`;

export function renderCompanyContractPreview(state) {
  const { title, address, landlord, tenants, intro, bank, agrees, clauses, closing, appendix, annex } = buildCompanyContract(state);
  const line = '<div style="height:60px;border-bottom:1px solid #10203f;"></div>';
  // Only ever a data URL made by this page, but it can come back from a saved draft
  const signature = state.signatureA
    ? `<div style="height:60px;border-bottom:1px solid #10203f;"><img src="${escapeHtml(state.signatureA)}" alt="" style="max-height:58px;max-width:100%;" /></div>`
    : line;

  return `
    <h3 style="font-weight:700;font-size:1.1rem;text-align:center;margin-bottom:4px;">${html(title)}</h3>
    ${p(address, "text-align:center;font-style:italic;")}
    ${intro.map((text) => p(text)).join("")}
    <div style="display:grid;grid-template-columns:auto 1fr;gap:2px 16px;margin-bottom:12px;">
      ${bank.map(([label, value]) => `<span>${html(label)}</span><span>${html(value)}</span>`).join("")}
    </div>
    ${p(agrees)}
    ${clauses.map(({ level, label, text }) => `
      <div style="display:flex;gap:8px;margin:0 0 8px ${level * 24}px;">
        <span style="flex:none;min-width:22px;">${label}</span><span>${html(text)}</span>
      </div>`).join("")}
    ${p(closing, "margin-top:16px;")}
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:24px;">
      <div>${signature}Signed by Landlord<br>Name: ${html(landlord.name)}<br>UEN No.: ${html(landlord.uen)}</div>
      <div>${line}Signed by Tenant${tenants.map((t) => `<br>Name: ${html(t.name)}<br>Identification Number: ${html(t.id)}`).join("")}</div>
    </div>
    ${section(`
      <strong>${html(appendix.title)}</strong>
      ${p(appendix.subtitle)}
      ${table([["Item", "Replacement Cost"], ...appendix.items])}
      ${p(appendix.note)}`)}
    ${section(`
      <strong>${html(annex.title)}: ${html(annex.subtitle)}</strong>
      ${p(`Property Address: ${address}`)}
      ${table([["S/N", "Name", "NRIC / FIN / Passport No", "Status"], ...tenants.map((t, i) => [String(i + 1), t.name, t.id, "TENANT"])])}
      ${p(annex.occupants)}
      ${table([["Singaporean or PR", "Foreigner", "Checked (Yes/No)"], ...annex.idChecks.map((row) => [...row, annex.idChecked ? "YES" : ""])])}
      ${p("The PDF also has the acknowledgement, the declaration and the explanatory notes.", "color:#4c5b78;")}`)}
  `;
}
