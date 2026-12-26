/**
 * PDF layout of the company tenancy agreement. Wording comes from
 * company-contract-template.js; this file only places it on the page.
 */

import { jsPDF } from "jspdf";
import { buildCompanyContract, parseRuns, qrModules, VALIDITY_CHECKS } from "./company-contract-template.js";

const FONT = "BeVietnamPro";
const PAGE = { width: 210, height: 297 };
const LEFT = 22;
const RIGHT = PAGE.width - 22;
const WIDTH = RIGHT - LEFT;
const TOP = 22;
const BOTTOM = 262; // the initials box sits below this on every page
const SIZE = 9;
const LINE = 4.4;
const PT = 0.3528; // one point in mm

async function loadFont(path) {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`Font ${path}: ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

/** Any image the browser can read, as a PNG that keeps its proportions. */
function loadSignature(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, 800 / img.width);
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
      resolve({ data: canvas.toDataURL("image/png"), ratio: canvas.width / canvas.height });
    };
    img.onerror = () => reject(new Error("Không đọc được ảnh chữ ký"));
    img.src = src;
  });
}

export async function createCompanyContractPDF(state) {
  const contract = buildCompanyContract(state);
  const [regular, boldFont, signature] = await Promise.all([
    loadFont("/fonts/BeVietnamPro-Regular.ttf"),
    loadFont("/fonts/BeVietnamPro-Bold.ttf"),
    state.signatureA ? loadSignature(state.signatureA) : null,
  ]);

  const pdf = new jsPDF({ unit: "mm", format: "a4", compress: true });
  pdf.addFileToVFS("BeVietnamPro-Regular.ttf", regular);
  pdf.addFont("BeVietnamPro-Regular.ttf", FONT, "normal");
  pdf.addFileToVFS("BeVietnamPro-Bold.ttf", boldFont);
  pdf.addFont("BeVietnamPro-Bold.ttf", FONT, "bold");
  pdf.setLineWidth(0.2);

  let y = TOP;

  // ── Text ───────────────────────────────────────────────────────────────────

  const setStyle = (run, size) => {
    pdf.setFont(FONT, run.bold ? "bold" : "normal");
    pdf.setFontSize(run.sup ? size * 0.65 : size);
  };

  const measure = (run, size) => {
    setStyle(run, size);
    return pdf.getTextWidth(run.text);
  };

  /** Breaks marked text into lines of words. A word is a list of styled pieces. */
  const layout = (text, width, { size = SIZE, bold = false } = {}) => {
    const words = [];
    let open = false; // whether the next piece continues the current word
    for (const run of parseRuns(text)) {
      const style = { ...run, bold: run.bold || bold };
      for (const part of run.text.split(/(\s+)/)) {
        if (!part) continue;
        if (/^\s+$/.test(part)) {
          open = false;
          if (words.length) words[words.length - 1].underlineAfter = run.underline;
          continue;
        }
        const piece = { ...style, text: part, width: measure({ ...style, text: part }, size) };
        if (!open) words.push({ pieces: [], width: 0 });
        const word = words[words.length - 1];
        word.pieces.push(piece);
        word.width += piece.width;
        open = true;
      }
    }
    const space = measure({ text: " " }, size);
    const lines = [];
    let line = null;
    for (const word of words) {
      if (!line || line.width + space + word.width > width) {
        line = { words: [word], width: word.width };
        lines.push(line);
      } else {
        line.words.push(word);
        line.width += space + word.width;
      }
    }
    return { lines, space, size, width };
  };

  const drawLine = ({ lines, space, size, width }, index, x, baseline, align) => {
    const line = lines[index];
    const last = index === lines.length - 1;
    const gap = align === "justify" && !last && line.words.length > 1
      ? space + (width - line.width) / (line.words.length - 1)
      : space;
    let cursor = align === "center" ? x + (width - line.width) / 2 : x;
    line.words.forEach((word, i) => {
      word.pieces.forEach((piece) => {
        setStyle(piece, size);
        pdf.text(piece.text, cursor, piece.sup ? baseline - size * PT * 0.35 : baseline);
        const joined = piece === word.pieces[word.pieces.length - 1] && word.underlineAfter && i < line.words.length - 1;
        if (piece.underline) pdf.line(cursor, baseline + 0.6, cursor + piece.width + (joined ? gap : 0), baseline + 0.6);
        cursor += piece.width;
      });
      cursor += gap;
    });
  };

  const newPage = () => {
    pdf.addPage();
    y = TOP;
  };

  const ensure = (height) => {
    if (y + height > BOTTOM) newPage();
  };

  const paragraph = (text, { x = LEFT, width = RIGHT - x, align = "justify", after = 3, label = null, labelX = x, ...style } = {}) => {
    const block = layout(text, width, style);
    ensure(Math.min(block.lines.length, 2) * LINE); // no single line left at the foot of a page
    block.lines.forEach((_, i) => {
      ensure(LINE);
      const baseline = y + LINE * 0.75;
      if (i === 0 && label) {
        setStyle({}, SIZE);
        pdf.text(label, labelX, baseline);
      }
      drawLine(block, i, x, baseline, align);
      y += LINE;
    });
    y += after;
  };

  // ── Tables ─────────────────────────────────────────────────────────────────

  /** rows: arrays of { text, align, bold } or plain strings. */
  const table = (widths, rows, { padding = 1.4 } = {}) => {
    rows.forEach((row) => {
      const cells = row.map((cell, i) => {
        const options = typeof cell === "string" ? { text: cell } : cell;
        return { align: "left", ...options, block: layout(options.text, widths[i] - padding * 2, options) };
      });
      const height = Math.max(1, ...cells.map((c) => c.block.lines.length)) * LINE + padding * 2;
      ensure(height);
      let x = LEFT;
      cells.forEach((cell, i) => {
        pdf.rect(x, y, widths[i], height);
        cell.block.lines.forEach((_, n) => drawLine(cell.block, n, x + padding, y + padding + LINE * (n + 0.75), cell.align));
        x += widths[i];
      });
      y += height;
    });
  };

  const drawQr = (qr, x, top, size) => {
    const modules = qrModules(qr);
    const unit = size / modules.length;
    pdf.setFillColor(0, 0, 0);
    modules.forEach((row, r) => {
      for (let c = 0; c < row.length; c++) {
        if (!row[c]) continue;
        let end = c;
        while (row[end + 1]) end++;
        pdf.rect(x + c * unit, top + r * unit, (end - c + 1) * unit, unit, "F");
        c = end;
      }
    });
  };

  // ── Signatures ─────────────────────────────────────────────────────────────

  const drawSignature = (x, top, maxWidth, maxHeight) => {
    if (!signature) return;
    const width = Math.min(maxWidth, maxHeight * signature.ratio);
    const height = width / signature.ratio;
    pdf.addImage(signature.data, "PNG", x + (maxWidth - width) / 2, top + (maxHeight - height) / 2, width, height, "landlord-signature", "FAST");
  };

  const COLUMN = 74;
  const SECOND = RIGHT - COLUMN;

  /** Height of the longest column of labels, to keep a signature block on one page. */
  const labelsHeight = (...columns) => Math.max(...columns.filter(Boolean).map((labels) =>
    labels.reduce((sum, label) => sum + layout(label, COLUMN).lines.length * LINE, 1)));

  /** One or two signature lines side by side with labels under each. */
  const signatureLines = (left, right) => {
    const columns = [[left, LEFT], [right, SECOND]].filter(([labels]) => labels);
    columns.forEach(([, x]) => pdf.line(x, y, x + COLUMN, y));
    y += 1;
    const start = y;
    let end = y;
    columns.forEach(([labels, x]) => {
      y = start;
      labels.forEach((label) => paragraph(label, { x, width: COLUMN, align: "left", after: 0 }));
      end = Math.max(end, y);
    });
    y = end;
  };

  // ── Agreement ──────────────────────────────────────────────────────────────

  paragraph(contract.title, { size: 11, bold: true, align: "center", after: 0.5 });
  paragraph(contract.address, { align: "center", after: 4 });
  contract.intro.forEach((text) => paragraph(text));
  contract.bank.forEach(([label, value]) =>
    paragraph(value, { x: LEFT + 42, align: "left", after: 0, label, labelX: LEFT }),
  );
  y += 3;
  paragraph(contract.agrees);

  const LEVELS = [
    { labelX: LEFT, x: LEFT + 8 },
    { labelX: LEFT + 8, x: LEFT + 14 },
    { labelX: LEFT + 14, x: LEFT + 20 },
  ];
  contract.clauses.forEach(({ level, label, text }) => paragraph(text, { ...LEVELS[level], label, after: 2.4 }));

  const { signatures } = contract;
  ensure(2 + LINE + 2 + 21 + labelsHeight(signatures.landlord, signatures.tenants[0]));
  y += 2;
  paragraph(contract.closing, { after: 2 });
  drawSignature(LEFT, y, 60, 20);
  y += 21;
  signatureLines(signatures.landlord, signatures.tenants[0]);
  // Any further tenants sign below, two to a row
  for (let i = 1; i < signatures.tenants.length; i += 2) {
    ensure(22 + labelsHeight(signatures.tenants[i], signatures.tenants[i + 1]));
    y += 22;
    signatureLines(signatures.tenants[i], signatures.tenants[i + 1]);
  }

  // ── Appendix A ─────────────────────────────────────────────────────────────

  newPage();
  paragraph(contract.appendix.title, { size: 10, bold: true });
  paragraph(`\u0001${contract.appendix.subtitle}\u0002`);
  table([62, 42], [["Item", "Replacement Cost"], ...contract.appendix.items], { padding: 0.7 });
  y += 4;
  paragraph(contract.appendix.note);

  // ── Annex A ────────────────────────────────────────────────────────────────

  const { annex } = contract;
  const head = (text) => ({ text, bold: true, align: "center" });
  const centred = (text) => ({ text, align: "center" });

  newPage();
  paragraph(annex.title, { size: 10, bold: true, align: "center", after: 0 });
  paragraph(annex.subtitle, { bold: true, align: "center" });
  paragraph(`Property Address: ${contract.address}`, { align: "left" });
  table([12, 56, 38, 28, 32], [
    ["S/N", "NAME", "NRIC / FIN / PASSPORT NO", "STATUS", "REMARKS"].map(head),
    ...contract.tenants.map((t, i) => [centred(String(i + 1)), t.name, t.id, centred("TENANT"), ""]),
  ]);
  y += 3;
  paragraph(annex.occupants);
  table([52, 58, 22, 34], [
    ["Tenant and Occupier: Singaporean or PR", "Tenant and Occupier: Foreigner", "Checked (Yes/No)", "Remarks"].map(head),
    ...annex.idChecks.map(([local, foreigner]) => [local, foreigner, centred(annex.idChecked ? "YES" : ""), ""]),
  ]);
  y += 4;
  ensure(42);
  paragraph("\u0001ACKNOWLEDGEMENT\u0002", { bold: true, after: 1 });
  paragraph(annex.acknowledgement, { after: 1 });
  if (annex.idChecked) drawSignature(LEFT + 40, y, 34, 13);
  y += 9;
  paragraph(contract.landlord.representative || "\u00a0", { width: 40, align: "left", after: 0.5 });
  signatureLines(["Name and Signature of Landlord:", "Date:"], ["Name and Signature of Main Tenant:", "Date:"]);
  y += 4;
  const salesperson = ["Name:", "Registration No:", "Estate Agent:", "Date:"];
  const salespeople = ["Landlord", "Tenant"].map((party) => [`Signature of Salesperson Representing ${party}`, ...salesperson]);
  ensure(LINE * 3 + 15 + labelsHeight(...salespeople));
  paragraph("\u0001DECLARATION\u0002", { bold: true, after: 1 });
  paragraph(annex.declaration, { after: 1 });
  y += 13;
  signatureLines(...salespeople);

  // ── Notes ──────────────────────────────────────────────────────────────────

  const { notes } = contract;
  newPage();
  paragraph("\u0001Important note to Tenants:\u0002", { after: 1.5 });
  paragraph(notes.tenants, { after: 4 });
  paragraph("\u0001Explanatory Notes:\u0002", { after: 1.5 });
  notes.explanatory.forEach((text, i) => paragraph(text, { x: LEFT + 8, label: `${i + 1}.`, labelX: LEFT }));
  y += 2;
  paragraph(`\u0001${notes.checksTitle}\u0002`, { bold: true });

  const [snWidth, descriptionWidth, qrWidth] = [12, 118, 36];
  table([snWidth, descriptionWidth, qrWidth], [["S/N", "Description", "QR Code"].map(centred)]);
  let sn = 0;
  VALIDITY_CHECKS.forEach(({ descriptions, url, qr }) => {
    const height = 23;
    const rowHeight = height / descriptions.length;
    const top = y;
    descriptions.forEach((description, i) => {
      y = top + i * rowHeight;
      pdf.rect(LEFT, y, snWidth, rowHeight);
      pdf.rect(LEFT + snWidth, y, descriptionWidth, rowHeight);
      y += 1.4;
      const textTop = y;
      paragraph(String(++sn), { width: snWidth, align: "center" });
      y = textTop;
      paragraph(description, { x: LEFT + snWidth + 2, width: descriptionWidth - 4, align: "left" });
    });
    const qrX = LEFT + snWidth + descriptionWidth;
    pdf.rect(qrX, top, qrWidth, height);
    drawQr(qr, qrX + (qrWidth - 18) / 2, top + 2.5, 18);
    pdf.link(qrX, top, qrWidth, height, { url });
    y = top + height;
  });
  y += 6;
  pdf.line(LEFT, y, LEFT + 45, y);
  y += 2;
  notes.footnotes.forEach((text) => paragraph(text, { size: 8, after: 1.5 }));
  notes.records.forEach((text) => paragraph(text, { x: LEFT + 12, label: "•", labelX: LEFT + 8, size: 8, after: 0 }));

  // ── Initials box and page number on every page ─────────────────────────────

  const pages = pdf.getNumberOfPages();
  for (let page = 1; page <= pages; page++) {
    pdf.setPage(page);
    const several = contract.tenants.length > 1;
    const labels = ["Landlord", ...contract.tenants.map((_, i) => (several ? `Tenant ${i + 1}` : "Tenant"))];
    const cell = Math.min(21, (WIDTH - 24) / labels.length);
    const x = RIGHT - cell * labels.length;
    const top = 267;
    labels.forEach((label, i) => {
      const cellX = x + cell * i;
      pdf.rect(cellX, top, cell, 5);
      pdf.rect(cellX, top + 5, cell, 11);
      setStyle({}, 7);
      pdf.text(label, cellX + cell / 2, top + 3.4, { align: "center" });
    });
    drawSignature(x + 1, top + 5.5, cell - 2, 10);
    pdf.line(LEFT, top + 17.5, RIGHT, top + 17.5);
    setStyle({}, 7);
    pdf.text(`Page ${page} of ${pages}`, LEFT, top + 21.5);
  }

  return pdf;
}
