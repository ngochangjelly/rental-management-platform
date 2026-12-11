import {
  getRoomTypeDisplayName,
  getRoomTypeBadgeStyle,
} from "../utils/room-type-mapper.js";
import {
  getGroupLinkMeta,
  facebookToMessengerUrl,
  buildWhatsAppSignContractUrl,
} from "../utils/social-links.js";
import {
  fetchInvestorsForAvatarStack,
  renderPropertyImageAvatarBadge,
} from "../utils/investor-avatar-stack.js";
import { renderStabilityBannerBadge, renderStabilityCardBadge } from "../utils/property-stability.js";
import i18next, { onLanguageChange } from "../i18n.js";
import { isMobileViewport } from "../utils/mobile-ux.js";

const t = (key, opts) => i18next.t(`billManagement.${key}`, opts);
const monthName = (idx, short = false) => {
  if (i18next.language === "vi")
    return short ? `T${idx + 1}` : `Tháng ${idx + 1}`;
  const full = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
  ];
  const sh = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
  ];
  return short ? sh[idx] : full[idx];
};

// Money that gets added up is rounded to cents per amount first, so a total
// always equals the sum of the rounded figures printed next to it. Rounds
// via toFixed(2) — the same as the bill tables and single-tenant cards — so
// a half-cent amount (e.g. 690.005) shows the same cent everywhere;
// Math.round(v * 100) and toLocaleString can round those the other way.
const roundCents = (v) => Number((Number(v) || 0).toFixed(2));
const sumCents = (values) =>
  roundCents(values.reduce((s, v) => s + roundCents(v), 0));
// "$1,234.50" — thousands separators, since a total across several tenants
// easily runs into four digits.
const fmtMoney = (v) =>
  `$${roundCents(v).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

/**
 * Bill Management Component
 * Manages monthly bills for properties with tenant bill tracking and upload management
 */
class BillManagementComponent {
  constructor() {
    this.selectedProperty = null;
    this.currentDate = new Date();
    this.properties = [];
    this.currentBill = null;
    this.currentUtilityBill = null; // from Utility Bill Tracker
    this.selectedTenants = new Set();
    this._slugResolvedProperty = null; // set transiently by router for deep-link resolution
    this.propertySubsidy = 0;
    this._billChart = null;
    this._allUtilityBills = [];
    this._utilityBillsAll = []; // all tracked utility bills for the selected property (for cycle picker)
    this._selectedCycleIds = null; // Set of utility-bill _id's chosen for the dynamic preview; null = not yet defaulted
    this._avatarInvestors = []; // Investors list (with linked properties) for the card image avatar badge
    this._depositOffsetKeys = new Set(); // move-out tenants whose bill nets last rent against the deposit (see _isDepositOffset)
    this.init();
  }

  init() {
    this.updateMonthDisplay();
    this.bindEvents();
    onLanguageChange(() => this.handleLanguageChange());
    this.loadProperties();
    fetchInvestorsForAvatarStack().then((investors) => {
      this._avatarInvestors = investors;
      this.renderPropertyCards(this.properties);
    });
  }

  // Language switched: redraw from the data already loaded
  handleLanguageChange() {
    this.updateMonthDisplay();
    this._updatePickerToggleLabel();
    if (this.properties.length) this.renderPropertyCards(this.properties);
    if (this.selectedProperty) this.renderBillTable();
  }

  bindEvents() {
    // Month navigation
    const prevMonthBtn = document.getElementById("billPrevMonth");
    const nextMonthBtn = document.getElementById("billNextMonth");

    if (prevMonthBtn) {
      prevMonthBtn.addEventListener("click", () => this.changeMonth(-1));
    }

    if (nextMonthBtn) {
      nextMonthBtn.addEventListener("click", () => this.changeMonth(1));
    }

    // Generate bill button
    const generateBillBtn = document.getElementById("generateBillBtn");
    if (generateBillBtn) {
      generateBillBtn.addEventListener("click", () =>
        this.showGenerateBillModal(),
      );
    }

    // Update fees button
    const updateFeesBtn = document.getElementById("updateFeesBtn");
    if (updateFeesBtn) {
      updateFeesBtn.addEventListener("click", () => this.showUpdateFeesModal());
    }

    // Bulk delete button
    const bulkDeleteBtn = document.getElementById("bulkDeleteUploadsBtn");
    if (bulkDeleteBtn) {
      bulkDeleteBtn.addEventListener("click", () => this.bulkDeleteUploads());
    }

    // Download / copy bill(s) for selected tenants
    const downloadBtn = document.getElementById("billDownloadSelectedBtn");
    if (downloadBtn) {
      downloadBtn.addEventListener("click", () => this.downloadSelectedBills());
    }
    const combinedBtn = document.getElementById("billDownloadCombinedBtn");
    if (combinedBtn) {
      combinedBtn.addEventListener("click", () => this.downloadCombinedBill());
    }
    const copyBtn = document.getElementById("billCopySelectedBtn");
    if (copyBtn) {
      copyBtn.addEventListener("click", () => this.copySelectedBillBreakdown());
    }

    // Select all checkbox
    const selectAllCheckbox = document.getElementById("selectAllTenants");
    if (selectAllCheckbox) {
      selectAllCheckbox.addEventListener("change", (e) =>
        this.toggleSelectAll(e.target.checked),
      );
    }

    // Hotkeys: Cmd/Ctrl+K → download selected bill(s), Cmd/Ctrl+Shift+K →
    // one combined bill, Cmd/Ctrl+C (no text selection) → copy breakdown.
    // Shift+C is left alone — that's the browser's DevTools inspector.
    document.addEventListener("keydown", (e) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      const section = document.getElementById("bills-section");
      if (!section || section.style.display === "none") return;
      if (this.selectedTenants.size === 0) return;

      const key = e.key.toLowerCase();
      if (key === "k") {
        e.preventDefault();
        if (e.shiftKey) this.downloadCombinedBill();
        else this.downloadSelectedBills();
      } else if (
        key === "c" &&
        !e.shiftKey &&
        !window.getSelection()?.toString()
      ) {
        e.preventDefault();
        this.copySelectedBillBreakdown();
      }
    });

    this._initToolbarTooltips();
  }

  // Bootstrap tooltips for the action toolbar buttons — patches the
  // Download/Copy hints with the OS-appropriate hotkey symbol, then
  // initializes bootstrap.Tooltip on every [data-bs-toggle="tooltip"] button.
  _initToolbarTooltips() {
    const isMac =
      /Mac|iPhone|iPad|iPod/.test(navigator.platform) ||
      navigator.userAgentData?.platform === "macOS";
    const mod = isMac ? "⌘" : "Ctrl+";
    const shiftMod = isMac ? "⌘⇧" : "Ctrl+Shift+";

    document
      .getElementById("billDownloadSelectedBtn")
      ?.setAttribute(
        "data-bs-title",
        `Download bill image(s) for the selected tenant(s) (${mod}K)`,
      );
    document
      .getElementById("billDownloadCombinedBtn")
      ?.setAttribute(
        "data-bs-title",
        `Download ONE bill image for all selected tenants, with their grand total — select 2 or more (${shiftMod}K)`,
      );
    document
      .getElementById("billCopySelectedBtn")
      ?.setAttribute(
        "data-bs-title",
        `Copy the bill breakdown as text for the selected tenant(s) (${mod}C)`,
      );

    document
      .querySelectorAll('#billActionToolbar [data-bs-toggle="tooltip"]')
      .forEach((el) => {
        bootstrap.Tooltip.getInstance(el)?.dispose();
        new bootstrap.Tooltip(el, { placement: "top" });
      });
  }

  async loadProperties() {
    try {
      // Fetch all properties with pagination
      let allProperties = [];
      let currentPage = 1;
      const itemsPerPage = 50;
      let hasMorePages = true;

      while (hasMorePages) {
        const response = await API.get(
          `${API_CONFIG.ENDPOINTS.PROPERTIES}?page=${currentPage}&limit=${itemsPerPage}`,
        );
        const result = await response.json();

        if (result.success) {
          allProperties = allProperties.concat(result.properties || []);
          hasMorePages =
            result.pagination && currentPage < result.pagination.totalPages;
          currentPage++;
        } else {
          console.error("Failed to load properties:", result.error);
          hasMorePages = false;
        }
      }

      this.properties = allProperties;
      this.renderPropertyCards(allProperties);
    } catch (error) {
      console.error("Error loading properties:", error);
      this.renderPropertyCards([]);
    }
  }

  renderPropertyCards(properties) {
    const container = document.getElementById("billPropertyCards");
    if (!container) return;

    container.innerHTML = "";

    if (!properties || properties.length === 0) {
      container.innerHTML = `
        <div class="col-12 text-center text-muted py-4">
          <i class="bi bi-building-slash me-2"></i>
          ${t("noPropertiesAvailable")}
        </div>
      `;
      return;
    }

    // CSS Grid — compact cards, ~10 per row on wide screens
    container.style.display = "grid";
    container.style.gridTemplateColumns =
      "repeat(auto-fill, minmax(120px, 1fr))";
    container.style.gap = "0.5rem";

    const sortedProperties = [...properties].sort(
      (a, b) => (parseInt(b.propertyId) || 0) - (parseInt(a.propertyId) || 0),
    );
    sortedProperties.forEach((property) => {
      const isSelected = this.selectedProperty === property.propertyId;
      const cardHtml = `
        <div class="card property-grid-card bill-property-card ${isSelected ? "selected-card" : ""} overflow-hidden"
             style="cursor: pointer; transition: all 0.2s ease;"
             data-property-id="${property.propertyId}"
             onclick="billManager.selectProperty('${property.propertyId}')">
          ${
            property.propertyImage
              ? `<div data-role="property-image" style="height: 55px; background-image: url('${property.propertyImage}'); background-size: cover; background-position: center; position: relative;">
                <div class="rounded-circle bg-primary d-flex align-items-center justify-content-center text-white fw-bold"
                     style="position: absolute; top: 3px; left: 3px; width: 20px; height: 20px; font-size: 9px; box-shadow: 0 1px 3px rgba(0,0,0,0.5); z-index: 2;">
                  ${escapeHtml(property.propertyId.toString().substring(0, 3))}
                </div>
                ${renderPropertyImageAvatarBadge(this._avatarInvestors, property.propertyId, { size: 22, overlap: 9, max: 3 })}
                ${renderStabilityBannerBadge(property, "bottom-0 start-0")}
                <div data-role="selected-overlay" style="position: absolute; inset: 0; background: rgba(13,110,253,0.5); display: ${isSelected ? "flex" : "none"}; align-items: center; justify-content: center;"><i class="bi bi-check-circle-fill text-white" style="font-size: 1.4rem;"></i></div>
              </div>`
              : ""
          }
          <div data-role="card-body" class="d-flex flex-column align-items-center p-2" style="gap: 3px; background: ${isSelected ? "rgba(13,110,253,0.07)" : "#fff"};">
            ${
              !property.propertyImage
                ? `<div class="rounded-circle bg-primary d-flex align-items-center justify-content-center text-white fw-bold"
                 style="width: 28px; height: 28px; font-size: 11px; flex-shrink: 0;">
              ${escapeHtml(property.propertyId.toString().substring(0, 3))}
            </div>`
                : ""
            }
            <div class="text-center" style="line-height: 1.2; width: 100%;">
              <div class="fw-semibold text-truncate" style="font-size: 10px;" title="${escapeHtml(property.address || "")}">${escapeHtml(property.address || property.propertyId)}</div>
              <div class="text-muted text-truncate" style="font-size: 10px;">${escapeHtml(property.unit || "")}</div>
            </div>
            ${renderStabilityCardBadge(property)}
            ${!property.propertyImage ? `<i data-role="no-image-check" class="bi bi-check-circle-fill text-primary" style="font-size: 0.9rem; display: ${isSelected ? "inline" : "none"};"></i>` : ""}
          </div>
        </div>
      `;
      container.innerHTML += cardHtml;
    });
    this._updatePickerToggleLabel();
    requestAnimationFrame(() =>
      this.scrollSelectedPropertyCardIntoView({ smooth: false }),
    );
  }

  // Phone: switch the property picker between the one-row strip and the full grid.
  togglePropertyPickerGrid(expand) {
    const section = document.getElementById("billPropertySection");
    if (!section) return;
    const expanded = section.classList.toggle("bill-picker-expanded", expand);
    this._updatePickerToggleLabel();
    if (!expanded) this.scrollSelectedPropertyCardIntoView();
  }

  _updatePickerToggleLabel() {
    const section = document.getElementById("billPropertySection");
    const btn = document.getElementById("billPickerToggleBtn");
    if (!section || !btn) return;
    const expanded = section.classList.contains("bill-picker-expanded");
    btn.setAttribute("aria-expanded", String(expanded));
    btn.innerHTML = expanded
      ? `<i class="bi bi-chevron-up me-1"></i>${t("pickerCollapse")}`
      : `<i class="bi bi-grid-3x3-gap me-1"></i>${t("pickerViewAll")}`;
  }

  // Centers the selected property in the phone strip (scrolls the strip only, not the page).
  scrollSelectedPropertyCardIntoView({ smooth = true } = {}) {
    if (!isMobileViewport() || !this.selectedProperty) return;
    const strip = document.getElementById("billPropertyCards");
    const card = strip?.querySelector(
      `.bill-property-card[data-property-id="${CSS.escape(String(this.selectedProperty))}"]`,
    );
    if (!strip || !card || strip.scrollWidth <= strip.clientWidth) return;
    const left =
      card.offsetLeft -
      strip.offsetLeft -
      (strip.clientWidth - card.offsetWidth) / 2;
    strip.scrollTo({
      left: Math.max(0, left),
      behavior: smooth ? "smooth" : "auto",
    });
  }

  async selectProperty(propertyId) {
    if (this.selectedProperty === propertyId) return;
    this.selectedProperty = propertyId;
    this._allUtilityBills = [];
    this._utilityBillsAll = [];
    this._selectedCycleIds = null;
    this._dynamicPreviewCache = null;
    this._tenantProfileCache = null;
    this.selectedTenants.clear();
    this.updateSelectionButtons();
    this.propertySubsidy = 0;
    this.updatePropertyCardSelection(propertyId);
    // Phone: fold the grid back into the strip so the bills sit right below
    const section = document.getElementById("billPropertySection");
    if (isMobileViewport() && section?.classList.contains("bill-picker-expanded")) {
      this.togglePropertyPickerGrid(false);
    } else {
      this.scrollSelectedPropertyCardIntoView();
    }
    await this._loadPropertyDetails();
    await this.loadBillForCurrentMonth();
    this._syncUrl();
  }

  _syncUrl() {
    if (!this.selectedProperty || !window.appRouter) return;
    const _propData =
      this.properties.find((p) => p.propertyId === this.selectedProperty) ||
      this._slugResolvedProperty;
    const _slug = _propData
      ? window.SlugUtils.propertySlug(_propData)
      : this.selectedProperty;
    const _y = this.currentDate.getFullYear();
    const _m = this.currentDate.getMonth() + 1;
    window.appRouter.replace(`/bills/${_slug}/${_y}/${_m}`);
  }

  updatePropertyCardSelection(propertyId) {
    const allCards = document.querySelectorAll(".bill-property-card");
    allCards.forEach((card) => {
      const isSelected =
        card.dataset.propertyId === String(this.selectedProperty);
      card.classList.toggle("selected-card", isSelected);

      const overlay = card.querySelector('[data-role="selected-overlay"]');
      if (overlay) overlay.style.display = isSelected ? "flex" : "none";

      const body = card.querySelector('[data-role="card-body"]');
      if (body)
        body.style.background = isSelected ? "rgba(13,110,253,0.07)" : "#fff";

      const check = card.querySelector('[data-role="no-image-check"]');
      if (check) check.style.display = isSelected ? "inline" : "none";
    });
  }

  changeMonth(delta) {
    this.currentDate.setMonth(this.currentDate.getMonth() + delta);
    this.updateMonthDisplay();
    this._selectedCycleIds = null;
    this._dynamicPreviewCache = null;
    this.selectedTenants.clear();
    this.updateSelectionButtons();
    if (this.selectedProperty) {
      this.loadBillForCurrentMonth();
      this._syncUrl();
    }
  }

  updateMonthDisplay() {
    const monthYearElement = document.getElementById("currentMonthYear");
    if (monthYearElement) {
      monthYearElement.textContent = `${monthName(this.currentDate.getMonth())} ${this.currentDate.getFullYear()}`;
    }
  }

  async loadUtilityBillForMonth() {
    if (!this.selectedProperty) {
      this.currentUtilityBill = null;
      return;
    }
    try {
      const year = this.currentDate.getFullYear();
      const month = this.currentDate.getMonth() + 1;
      const res = await API.get(
        API_CONFIG.ENDPOINTS.UTILITY_BILLS_BY_PROPERTY(this.selectedProperty),
      );
      const data = await res.json();
      if (data.success) {
        this._utilityBillsAll = data.bills || [];
        this.currentUtilityBill =
          this._utilityBillsAll.find(
            (b) => b.year === year && b.month === month,
          ) || null;
      } else {
        this._utilityBillsAll = [];
        this.currentUtilityBill = null;
      }
    } catch {
      this._utilityBillsAll = [];
      this.currentUtilityBill = null;
    }
  }

  async loadBillForCurrentMonth() {
    if (!this.selectedProperty) {
      this.showEmptyState("Please select a property");
      return;
    }

    // Load utility bill tracker data and monthly bill in parallel
    const [, billResponse] = await Promise.all([
      this.loadUtilityBillForMonth(),
      API.get(
        API_CONFIG.ENDPOINTS.BILL_BY_PROPERTY_MONTH(
          this.selectedProperty,
          this.currentDate.getFullYear(),
          this.currentDate.getMonth() + 1,
        ),
      ).catch(() => ({ status: 503 })),
    ]);
    this._loadAllUtilityBillsForChart();

    try {
      if (billResponse.status === 404) {
        // Bill not generated yet
        this.currentBill = null;
        this.showGenerateBillPrompt();
        return;
      }

      const result = await billResponse.json();

      if (result.success) {
        this.currentBill = result.bill;
        this.renderBillTable();
      } else {
        console.error("Failed to load bill:", result.error);
        this.showEmptyState(t("failedToLoadBill"));
      }
    } catch (error) {
      console.error("Error loading bill:", error);
      this.currentBill = null;
      this.showGenerateBillPrompt();
    }
  }

  showGenerateBillPrompt() {
    const container = document.getElementById("billTableContainer");
    if (!container) return;
    this._detachActionToolbar();

    const mn = monthName(this.currentDate.getMonth());
    const year = this.currentDate.getFullYear();

    const ub = this.currentUtilityBill;
    let utilityHtml = "";
    if (ub) {
      const exceeded =
        this.propertySubsidy > 0 &&
        (ub.totalAmount || 0) > this.propertySubsidy;
      const excess = exceeded
        ? (ub.totalAmount || 0) - this.propertySubsidy
        : 0;
      const fmtDate = (v) =>
        v
          ? new Date(v).toLocaleDateString("en-SG", {
              day: "2-digit",
              month: "short",
              year: "numeric",
            })
          : null;
      const period =
        ub.billingPeriodStart || ub.billingPeriodEnd
          ? `${fmtDate(ub.billingPeriodStart) || "?"} – ${fmtDate(ub.billingPeriodEnd) || "?"}`
          : null;
      const gasOther =
        (ub.gasAmount || 0) + (ub.refuseAmount || 0) + (ub.otherAmount || 0);
      const cardStyle = exceeded
        ? "border:2px solid #dc3545!important;background:#fff5f5;"
        : "background:#f8f9fa;";
      const isPdf =
        ub.billImageUrl &&
        (ub.billImageUrl.includes("raw-proxy") ||
          ub.billImageUrl.toLowerCase().includes(".pdf"));
      utilityHtml = `
        <div class="col-md-4 mx-auto mb-3">
          <h6 class="d-flex align-items-center gap-2">
            ${t("spGroupUtilityBill")}
            ${this.propertySubsidy > 0 ? `<span class="badge bg-secondary" style="font-size:0.7rem;font-weight:500;">Max: $${this.propertySubsidy.toFixed(2)}</span>` : ""}
          </h6>
          <div class="border rounded p-2" style="font-size:0.82rem;${cardStyle}">
            <div class="d-flex align-items-center justify-content-between mb-1">
              <span class="fw-semibold text-primary">${monthName((ub.month || 1) - 1, true)} ${ub.year}</span>
              ${exceeded ? `<span class="badge bg-danger" style="font-size:0.7rem;">⚠ +$${excess.toFixed(2)} over limit</span>` : ""}
            </div>
            ${period ? `<div class="text-muted mb-1" style="font-size:0.75rem;">${period}</div>` : ""}
            <div class="d-flex justify-content-between"><span><i class="bi bi-lightning-charge-fill text-warning me-1"></i>${t("electricity")}</span><span>$${(ub.electricityAmount || 0).toFixed(2)}</span></div>
            <div class="d-flex justify-content-between"><span><i class="bi bi-droplet-fill text-info me-1"></i>${t("water")}</span><span>$${(ub.waterAmount || 0).toFixed(2)}</span></div>
            ${gasOther > 0 ? `<div class="d-flex justify-content-between"><span><i class="bi bi-fire text-secondary me-1"></i>${t("gasAndOthers")}</span><span>$${gasOther.toFixed(2)}</span></div>` : ""}
            <div class="d-flex justify-content-between fw-bold border-top mt-1 pt-1">
              <span>${t("total")}</span>
              <span style="color:${exceeded ? "#dc3545" : "#0d6efd"};">$${(ub.totalAmount || 0).toFixed(2)}</span>
            </div>
            ${this.propertySubsidy > 0 ? `<div class="d-flex justify-content-between border-top mt-1 pt-1" style="font-size:0.75rem;color:#6c757d;"><span>Max covered</span><span>$${this.propertySubsidy.toFixed(2)}</span></div>` : ""}
            ${ub.billImageUrl ? `<a href="${ub.billImageUrl}" target="_blank" class="btn btn-sm btn-outline-secondary mt-2 w-100 py-0" style="font-size:0.75rem;"><i class="bi bi-${isPdf ? "file-earmark-pdf" : "image"} me-1"></i>${t("viewBill")}</a>` : ""}
          </div>
          <div id="utilityBillDropZoneInline"
               class="border rounded p-2 text-center mt-2"
               style="border-style:dashed!important;cursor:pointer;transition:background 0.15s;"
               onclick="document.getElementById('utilityBillFileInputInline').click()">
            <input type="file" id="utilityBillFileInputInline" accept="application/pdf,.pdf,image/jpeg,image/png,image/heic" style="display:none">
            <i class="bi bi-file-earmark-arrow-up text-secondary" style="font-size:1.4rem;"></i>
            <div class="small text-muted mt-1">${t("dropPdfHere")}</div>
            <div id="utilityDropStatus" class="small mt-1"></div>
          </div>
        </div>`;
    } else {
      utilityHtml = `
        <div class="col-md-4 mx-auto mb-3">
          <h6>${t("spGroupUtilityBill")}</h6>
          <div id="utilityBillDropZoneInline"
               class="border rounded p-2 text-center"
               style="border-style:dashed!important;cursor:pointer;transition:background 0.15s;"
               onclick="document.getElementById('utilityBillFileInputInline').click()">
            <input type="file" id="utilityBillFileInputInline" accept="application/pdf,.pdf,image/jpeg,image/png,image/heic" style="display:none">
            <i class="bi bi-file-earmark-arrow-up text-secondary" style="font-size:1.4rem;"></i>
            <div class="small text-muted mt-1">${t("dropPdfHere")}</div>
            <div id="utilityDropStatus" class="small mt-1"></div>
          </div>
        </div>`;
    }

    container.innerHTML = `
      <div class="row justify-content-center">
        ${utilityHtml}
      </div>
      <div class="card mb-3">
        <div class="card-header py-2 d-flex align-items-center justify-content-between flex-wrap gap-2">
          <h6 class="mb-0"><i class="bi bi-calculator me-2 text-primary"></i>${t("dynamicPreviewTitle")}</h6>
          <div id="billActionToolbarSlot"></div>
        </div>
        <div class="card-body p-2">
          <div id="dynamicBillCyclesBody" class="mb-3">
            <div class="text-center text-muted py-2">
              <span class="spinner-border spinner-border-sm me-2"></span>${t("loadingTenantData")}
            </div>
          </div>
          <div id="dynamicBillPreviewBody">
            <div class="text-center text-muted py-3">
              <span class="spinner-border spinner-border-sm me-2"></span>${t("loadingTenantData")}
            </div>
          </div>
        </div>
      </div>
      <div class="text-center text-muted py-3">
        <i class="bi bi-file-earmark-plus fs-1 d-block mb-3"></i>
        <h5>${t("noBillGenerated", { month: mn, year })}</h5>
        <p>${t("clickToGenerate")}</p>
        <button class="btn btn-primary mt-3" onclick="billManager.showGenerateBillModal()">
          <i class="bi bi-plus-circle me-2"></i>${t("generateBill")}
        </button>
      </div>
    `;

    this.bindUtilityDropZone();
    this._loadDynamicPreview();
    this._relocateActionToolbar();
  }

  // ── Dynamic payable preview (rent + cleaning + utility, prorated by days) ──
  // Purely a read-only estimate for admin reference; does not touch the
  // persisted Bill / payment-upload flow (generateBill / renderBillTable).
  //
  // SP Group bill cycles rarely line up with calendar months, so one month's
  // rent run can legitimately span two tracked utility bills. We surface both
  // the current and previous month's tracked bills as selectable "cycles" and
  // sum each tenant's prorated share across whichever ones are selected.

  // Resolves a utility bill's own billing period; falls back to that bill's
  // recorded (year, month) calendar bounds if no explicit dates were entered.
  _billPeriodBounds(bill) {
    if (bill.billingPeriodStart && bill.billingPeriodEnd) {
      const s = new Date(bill.billingPeriodStart);
      s.setHours(0, 0, 0, 0);
      const e = new Date(bill.billingPeriodEnd);
      e.setHours(0, 0, 0, 0);
      const days = Math.round((e - s) / 864e5) + 1;
      return { start: s, end: e, days };
    }
    const dim = new Date(bill.year, bill.month, 0).getDate();
    const s = new Date(bill.year, bill.month - 1, 1);
    s.setHours(0, 0, 0, 0);
    const e = new Date(bill.year, bill.month - 1, dim);
    e.setHours(0, 0, 0, 0);
    return { start: s, end: e, days: dim };
  }

  // Current month + the previous BILL_CYCLE_LOOKBACK_MONTHS months' tracked
  // utility bills — wide enough to cover cycles that lag behind the calendar
  // month, and to catch up on a past cycle's PUB top-up that was never
  // collected (billed together with this month's rent + cleaning).
  static get BILL_CYCLE_LOOKBACK_MONTHS() {
    return 5;
  }

  _getBillCycleWindow() {
    const year = this.currentDate.getFullYear();
    const month = this.currentDate.getMonth() + 1;
    const wanted = new Set([`${year}-${month}`]);
    const lookback = BillManagementComponent.BILL_CYCLE_LOOKBACK_MONTHS;
    for (let back = 1; back <= lookback; back++) {
      const d = new Date(year, month - 1 - back, 1);
      wanted.add(`${d.getFullYear()}-${d.getMonth() + 1}`);
    }
    return (this._utilityBillsAll || [])
      .filter((b) => wanted.has(`${b.year}-${b.month}`))
      .sort((a, b) => a.year - b.year || a.month - b.month);
  }

  // Whichever cycles actually overlap this calendar month, regardless of
  // which ones the admin currently has ticked in the picker.
  _cyclesOverlappingCurrentMonth(bills) {
    const year = this.currentDate.getFullYear();
    const monthIdx = this.currentDate.getMonth();
    const daysInMonth = new Date(year, monthIdx + 1, 0).getDate();
    const monthStart = new Date(year, monthIdx, 1);
    monthStart.setHours(0, 0, 0, 0);
    const monthEnd = new Date(year, monthIdx, daysInMonth);
    monthEnd.setHours(0, 0, 0, 0);
    return bills.filter((b) => {
      const { start, end } = this._billPeriodBounds(b);
      return +start <= +monthEnd && +end >= +monthStart;
    });
  }

  // Auto-select whichever cycles actually overlap this calendar month.
  _defaultSelectedCycleIds(bills) {
    return this._cyclesOverlappingCurrentMonth(bills).map((b) => b._id);
  }

  // A bill recorded under an earlier (year, month) than the one being viewed
  // — i.e. a past cycle whose PUB top-up is being caught up on this month.
  _isPastCycle(bill) {
    const year = this.currentDate.getFullYear();
    const month = this.currentDate.getMonth() + 1;
    return bill.year < year || (bill.year === year && bill.month < month);
  }

  // Quick-select presets for the cycle picker: this month's bill only, the
  // most recent past month's bill only (forgot to collect its top-up and
  // this month's bill isn't in yet), or both together.
  _cyclePresets(bills) {
    const current = bills.filter((b) => !this._isPastCycle(b));
    const past = bills.filter((b) => this._isPastCycle(b));
    const lastPast = past.length ? past[past.length - 1] : null;
    const lastMonth = lastPast
      ? past.filter(
          (b) => b.year === lastPast.year && b.month === lastPast.month,
        )
      : [];
    const ids = (list) => list.map((b) => b._id);
    return [
      { key: "current", label: t("cyclePresetCurrent"), ids: ids(current) },
      { key: "last", label: t("cyclePresetLast"), ids: ids(lastMonth) },
      {
        key: "lastAndCurrent",
        label: t("cyclePresetLastAndCurrent"),
        ids: ids([...lastMonth, ...current]),
        // Only meaningful when both halves actually exist
        disabled: lastMonth.length === 0 || current.length === 0,
      },
      {
        key: "allPast",
        label: t("cyclePresetAllPast"),
        ids: ids(past),
        disabled: past.length < 2,
      },
    ];
  }

  async _loadDynamicPreview() {
    const propertyAtStart = this.selectedProperty;
    // Rapid cycle/preset toggles each kick off a fetch; only the latest may render.
    const seq = (this._previewSeq = (this._previewSeq || 0) + 1);
    try {
      const bills = this._getBillCycleWindow();
      if (this._selectedCycleIds === null) {
        this._selectedCycleIds = new Set(this._defaultSelectedCycleIds(bills));
      }

      const cyclesContainer = document.getElementById("dynamicBillCyclesBody");
      if (cyclesContainer) this._renderBillCyclesPicker(cyclesContainer, bills);

      const selectedBills = bills.filter((b) =>
        this._selectedCycleIds.has(b._id),
      );
      const preview = await this._computeDynamicPreview(selectedBills);
      if (this.selectedProperty !== propertyAtStart) return; // property/month changed mid-fetch
      if (seq !== this._previewSeq) return; // superseded by a newer selection

      this._dynamicPreviewCache = preview; // used by downloadSelectedBills/copySelectedBillBreakdown

      const previewContainer = document.getElementById(
        "dynamicBillPreviewBody",
      );
      if (previewContainer) {
        this._renderDynamicPreview(previewContainer, preview);
        this.bindCheckboxEvents();
        this.updateSelectionButtons();
      }
    } catch (err) {
      console.error("[BillManagement] dynamic preview error:", err);
      const previewContainer = document.getElementById(
        "dynamicBillPreviewBody",
      );
      if (previewContainer)
        previewContainer.innerHTML = `<div class="text-danger small">${t("failedToLoadBill")}</div>`;
    }
  }

  _renderBillCyclesPicker(container, bills) {
    if (!bills || bills.length === 0) {
      container.innerHTML = `<div class="text-muted small">${t("noCyclesFound")}</div>`;
      return;
    }

    const fmtDate = (d) =>
      d.toLocaleDateString("en-SG", { day: "2-digit", month: "short" });
    const cardsHtml = bills
      .map((b) => {
        const isSel = this._selectedCycleIds.has(b._id);
        const isPast = this._isPastCycle(b);
        const { start, end, days } = this._billPeriodBounds(b);
        return `
        <label class="cycle-card ${isSel ? "cycle-selected" : ""}">
          <input type="checkbox" class="form-check-input cycle-checkbox" data-bill-id="${b._id}" ${isSel ? "checked" : ""}>
          <div>
            <div class="cycle-card-month">
              ${monthName(b.month - 1, true)} ${b.year}
              <span class="badge ${isPast ? "bg-warning text-dark" : "bg-primary"} ms-1" style="font-size:0.6rem;vertical-align:middle;">${isPast ? t("cyclePastBadge") : t("cycleCurrentBadge")}</span>
            </div>
            <div class="cycle-card-period">${fmtDate(start)}–${fmtDate(end)} · ${days}d</div>
            <div class="cycle-card-amount">$${(b.totalAmount || 0).toFixed(2)}</div>
          </div>
        </label>`;
      })
      .join("");

    // A preset is "active" when the current selection is exactly its set.
    const sel = this._selectedCycleIds;
    const presetsHtml = this._cyclePresets(bills)
      .map((p) => {
        const disabled = p.disabled || p.ids.length === 0;
        const active =
          !disabled &&
          p.ids.length === sel.size &&
          p.ids.every((id) => sel.has(id));
        return `<button type="button" class="btn btn-sm ${active ? "btn-primary" : "btn-outline-primary"} py-0 cycle-preset-btn" data-preset="${p.key}" ${disabled ? "disabled" : ""} style="font-size:0.78rem;">${p.label}</button>`;
      })
      .join("");

    const selectedBills = bills.filter((b) => sel.has(b._id));
    const selectedTotal = selectedBills.reduce(
      (s, b) => s + (b.totalAmount || 0),
      0,
    );
    const pastSelected = selectedBills.filter((b) => this._isPastCycle(b));
    const summaryHtml =
      selectedBills.length > 0
        ? `<div class="small mt-2">
            <i class="bi bi-check2-square text-primary me-1"></i>${t("cyclesSelectedSummary", { count: selectedBills.length, amount: `$${selectedTotal.toFixed(2)}` })}
            ${
              pastSelected.length > 0
                ? `<span class="text-warning-emphasis ms-1"><i class="bi bi-clock-history me-1"></i>${t("cyclesIncludesPast", { months: pastSelected.map((b) => `${monthName(b.month - 1, true)} ${b.year}`).join(", ") })}</span>`
                : ""
            }
          </div>`
        : `<div class="small text-muted mt-2">${t("cyclesNoneSelected")}</div>`;

    container.innerHTML = `
      <div class="d-flex align-items-center gap-2 mb-1">
        <i class="bi bi-collection text-primary"></i>
        <strong style="font-size:0.88rem;">${t("billCyclesTitle")}</strong>
      </div>
      <div class="small text-muted mb-2">${t("billCyclesHint")}</div>
      <div class="d-flex flex-wrap gap-1 mb-2">
        ${presetsHtml}
        <button type="button" class="btn btn-sm btn-outline-secondary py-0 cycle-preset-btn" data-preset="clear" ${sel.size === 0 ? "disabled" : ""} style="font-size:0.78rem;">${t("cyclePresetClear")}</button>
      </div>
      <div class="d-flex flex-wrap gap-2">${cardsHtml}</div>
      ${summaryHtml}
    `;

    container.querySelectorAll(".cycle-checkbox").forEach((cb) => {
      cb.addEventListener("change", (e) => {
        const id = e.target.getAttribute("data-bill-id");
        if (e.target.checked) this._selectedCycleIds.add(id);
        else this._selectedCycleIds.delete(id);
        this._loadDynamicPreview();
      });
    });

    container.querySelectorAll(".cycle-preset-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.getAttribute("data-preset");
        const preset = this._cyclePresets(bills).find((p) => p.key === key);
        this._selectedCycleIds = new Set(preset ? preset.ids : []);
        this._loadDynamicPreview();
      });
    });

    this._addCycleCardStyles();
  }

  _addCycleCardStyles() {
    if (document.getElementById("bill-cycle-card-styles")) return;
    const style = document.createElement("style");
    style.id = "bill-cycle-card-styles";
    style.textContent = `
      .cycle-card {
        display:flex; align-items:flex-start; gap:8px;
        border:2px solid #dee2e6; border-radius:8px; padding:8px 12px;
        min-width:150px; background:#fff; cursor:pointer;
        transition:border-color .15s ease, background .15s ease;
      }
      .cycle-card:hover { border-color:#adb5bd; }
      .cycle-card.cycle-selected { border-color:#0d6efd; background:rgba(13,110,253,0.06); }
      .cycle-card-month { font-weight:600; font-size:0.85rem; }
      .cycle-card-period { font-size:0.72rem; color:#6c757d; margin-top:1px; }
      .cycle-card-amount { font-size:0.9rem; font-weight:700; color:#0d6efd; margin-top:2px; }
    `;
    document.head.appendChild(style);
  }

  // Colored room-type badge — reuses the same family-hue color system as
  // the property management page (getRoomTypeBadgeStyle) so a given room
  // type reads as the same color everywhere in the app, not just here.
  _roomTypeBadgeHtml(room) {
    if (!room) return '<span class="text-muted">-</span>';
    const label = getRoomTypeDisplayName(room);
    return `<span class="badge" style="font-size:0.72rem;${getRoomTypeBadgeStyle(room)}">${escapeHtml(label)}</span>`;
  }

  // Compact Facebook/Messenger/WhatsApp icon chips — only the ones that
  // actually exist for this tenant. Shared by the dynamic preview and the
  // generated bill list so both render tenant contact links identically.
  _tenantSocialIconsHtml(facebookUrl, phoneNumber, tenantName) {
    const chip = (color, icon, title, href) => `
      <a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer" title="${title}"
         style="display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;
                border-radius:50%;background:${color}1f;color:${color};font-size:16px;text-decoration:none;">
        <i class="bi ${icon}"></i>
      </a>`;

    const icons = [];
    if (facebookUrl) {
      icons.push(chip("#1877F2", "bi-facebook", "Facebook", facebookUrl));
      const msgUrl = facebookToMessengerUrl(facebookUrl);
      if (msgUrl)
        icons.push(chip("#0084ff", "bi-messenger", "Messenger", msgUrl));
    }
    if (phoneNumber) {
      const waUrl = buildWhatsAppSignContractUrl(phoneNumber, tenantName);
      if (waUrl) icons.push(chip("#25D366", "bi-whatsapp", "WhatsApp", waUrl));
    }
    return icons.length
      ? `<div style="display:flex;gap:6px;margin-top:4px;">${icons.join("")}</div>`
      : "";
  }

  // Fetches {avatar, facebookUrl, phoneNumber} per tenant for the current
  // property. The Bill document's tenantBills subdocuments only carry what's
  // needed to compute/display the bill itself (see backend ITenantBill) —
  // no avatar/contact fields — so the generated bill list looks them up
  // separately here. Cached per property since renderBillTable() re-runs on
  // every edit/upload.
  async _loadTenantProfileMap() {
    if (this._tenantProfileCache?.property === this.selectedProperty) {
      return this._tenantProfileCache.map;
    }
    const map = new Map();
    try {
      const res = await API.get(
        API_CONFIG.ENDPOINTS.PROPERTY_TENANTS(this.selectedProperty),
      );
      const data = await res.json();
      if (data.success) {
        (data.tenants || []).forEach((tenant) => {
          const id = tenant._id?.toString().toUpperCase();
          if (!id) return;
          const propAssoc = (tenant.properties || []).find(
            (p) =>
              p.propertyId?.toUpperCase() ===
              this.selectedProperty?.toUpperCase(),
          );
          map.set(id, {
            avatar: tenant.avatar || null,
            facebookUrl: tenant.facebookUrl || null,
            phoneNumber: tenant.phoneNumber || null,
            // For the deposit-refund column — moveoutDate isn't month-specific
            // (unlike isMovingOut), so it's safe to cache alongside the rest
            // of this property-scoped profile data; callers derive "moving
            // out this month" themselves against whichever month they render.
            deposit: tenant.deposit != null ? tenant.deposit : null,
            moveoutDate: propAssoc?.moveoutDate || null,
            moveinDate: propAssoc?.moveinDate || null,
          });
        });
      }
    } catch {
      // Non-critical — the bill list still renders fine without avatars/icons.
    }
    this._tenantProfileCache = { property: this.selectedProperty, map };
    return map;
  }

  // Fixed-size circular avatar (falls back to an initials badge, and swaps to
  // it automatically if the image URL 404s). Shared by the dynamic preview
  // table and the exported bill card so both render tenants identically.
  // `avatarUrl` may already be a resolved data: URI (see _avatarDataUri) —
  // in that case it's used as-is, skipping the Cloudinary transform helper.
  _avatarHtml(name, avatarUrl, size = 34, fontSize = 13) {
    const resolvedUrl =
      avatarUrl &&
      !avatarUrl.startsWith("data:") &&
      typeof ImageUtils !== "undefined"
        ? ImageUtils.getOptimizedImageUrl(avatarUrl, "small")
        : avatarUrl;
    const initial = (name || "?").trim().charAt(0).toUpperCase() || "?";
    const fallback = `<div class="rounded-circle bg-secondary d-flex align-items-center justify-content-center text-white fw-bold" style="width:${size}px;height:${size}px;font-size:${fontSize}px;">${escapeHtml(initial)}</div>`;
    if (!resolvedUrl) return fallback;
    return `
      <div style="position:relative;width:${size}px;height:${size}px;">
        <img src="${resolvedUrl}" alt="" class="rounded-circle" crossorigin="anonymous"
             style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;"
             onerror="this.style.display='none';this.nextElementSibling.style.display='flex';">
        <div class="rounded-circle bg-secondary text-white fw-bold" style="display:none;position:absolute;inset:0;align-items:center;justify-content:center;font-size:${fontSize}px;">${escapeHtml(initial)}</div>
      </div>`;
  }

  // Fetches an avatar and inlines it as a base64 data: URI. Used only for
  // the exported bill image — a data: URI can never taint a canvas, whereas
  // a remote <img> (even with crossorigin="anonymous") still throws
  // SecurityError on export whenever the actual source lacks proper CORS
  // headers (e.g. an avatar URL pasted from somewhere other than Cloudinary).
  // Returns null on any failure so the caller falls back to initials.
  async _avatarDataUri(url) {
    if (!url) return null;
    try {
      const res = await fetch(url, { mode: "cors", credentials: "omit" });
      if (!res.ok) return null;
      const blob = await res.blob();
      return await new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => resolve(null);
        reader.readAsDataURL(blob);
      });
    } catch {
      return null;
    }
  }

  // Calendar months between two dates (e.g. 15 Jan -> 20 Jul = 6 months; one
  // day later, 21 Jul, still counts as 6 whole months since the day-of-month
  // hasn't been reached yet). Mirrors contract-management.js's
  // calculateLeasePeriod() month arithmetic.
  _monthsBetween(start, end) {
    let months =
      (end.getFullYear() - start.getFullYear()) * 12 +
      (end.getMonth() - start.getMonth());
    if (end.getDate() < start.getDate()) months--;
    return months;
  }

  // AC servicing/clean fee owed when a tenant checks out of an air-conditioned
  // room this month: SGD$200 per 12 months stayed in that room, pro-rated by
  // the number of whole months stayed. Rooms without aircon (per the room
  // assignment's own noAircon flag, falling back to the property
  // association's legacy flag) never owe this.
  _acCleanFeeForAssignment(ra, propAssoc) {
    const noAircon =
      typeof ra.noAircon === "boolean" ? ra.noAircon : !!propAssoc.noAircon;
    if (noAircon) return 0;
    if (!ra.moveinDate || !ra.moveoutDate) return 0;
    const months = this._monthsBetween(
      new Date(ra.moveinDate),
      new Date(ra.moveoutDate),
    );
    // Contract rate: SGD$100 per 6 months / SGD$200 per year = $200/12 per
    // month, pro-rated by whole months stayed in the room, no 6-month
    // exemption (e.g. 8 months → 200/12 × 8 = $133.33). Same rule as the
    // backend's move-out-refund skill.
    if (months <= 0) return 0;
    return Math.round(((200 / 12) * months) * 100) / 100;
  }

  // Prorates a tenant's rent for the given calendar month using their
  // roomAssignments (falls back to legacy movein/moveout + tenant.rent), by
  // nights actually stayed rather than flat whole-month rent. Also reports
  // any one-off AC clean fee owed from an actual checkout during this month.
  _computeProratedRent(
    propAssoc,
    tenantFallbackRent,
    monthStart,
    monthEnd,
    daysInMonth,
  ) {
    const msDay = 864e5;
    let assignments = propAssoc.roomAssignments || [];
    if (assignments.length === 0) {
      assignments = [
        {
          moveinDate: propAssoc.moveinDate,
          moveoutDate: propAssoc.moveoutDate,
          rent: tenantFallbackRent,
          noAircon: propAssoc.noAircon,
        },
      ];
    }

    let amount = 0;
    let daysStayed = 0;
    let acCleanFee = 0;
    let monthlyRent = 0; // whole-month rate of whichever assignment was actually present this month (last one wins on a room switch)
    const periods = []; // the actual calendar date range(s) present this month, e.g. move-in to checkout — for display only, doesn't affect billing math
    for (const ra of assignments) {
      const raStart = ra.moveinDate ? new Date(ra.moveinDate) : monthStart;
      const raEnd = ra.moveoutDate ? new Date(ra.moveoutDate) : monthEnd;
      raStart.setHours(0, 0, 0, 0);
      raEnd.setHours(0, 0, 0, 0);
      const os = Math.max(+raStart, +monthStart);
      const oe = Math.min(+raEnd, +monthEnd);
      if (oe < os) continue;

      // Checking out is a half-day event — the moveout date itself isn't a
      // billable night (rent per day = monthly rent / days in month, and a
      // tenant who moves out on the 6th only slept there through the 5th).
      // Only exclude it when the overlap's end IS the actual checkout date,
      // not just the calendar month boundary clamping an ongoing stay.
      const isActualCheckout = !!ra.moveoutDate && oe === +raEnd;
      const days = Math.round((oe - os) / msDay) + (isActualCheckout ? 0 : 1);
      if (days <= 0) continue;

      const rent = ra.rent != null ? ra.rent : tenantFallbackRent || 0;
      amount += rent * (days / daysInMonth);
      daysStayed += days;
      monthlyRent = rent;
      periods.push({ start: new Date(os), end: new Date(oe), days });

      if (isActualCheckout) {
        acCleanFee += this._acCleanFeeForAssignment(ra, propAssoc);
      }
    }
    return {
      amount,
      monthlyRent,
      daysStayed: Math.min(daysStayed, daysInMonth),
      acCleanFee,
      periods,
    };
  }

  // Compact "D–D" (day-of-month only, no month/year) rendering of the
  // periods returned by _computeProratedRent — for the dynamic preview
  // table, which is always scoped to a single already-visible calendar
  // month, so restating the month/year on every row would be redundant.
  // A single-day stay renders as just "D". Multiple segments (e.g. a mid-
  // month room switch that briefly gaps) are joined with ", ".
  // Move-in / move-out dates under a tenant's name. A date falling inside
  // the month being viewed is highlighted (green in, red out) since that's
  // what explains a prorated rent / deposit refund on this month's bill.
  _moveDatesHtml(moveinDate, moveoutDate, monthStart, monthEnd) {
    const part = (raw, icon, label, color) => {
      if (!raw) return "";
      const d = new Date(raw);
      if (isNaN(d)) return "";
      d.setHours(0, 0, 0, 0);
      const inMonth = +d >= +monthStart && +d <= +monthEnd;
      const dateStr = d.toLocaleDateString("en-SG", {
        day: "2-digit",
        month: "short",
        year: "numeric",
      });
      return `<span title="${label}" style="white-space:nowrap;${inMonth ? `color:${color};font-weight:600;` : ""}"><i class="bi ${icon} me-1"></i>${dateStr}</span>`;
    };
    const parts = [
      part(moveinDate, "bi-box-arrow-in-right", t("moveInDate"), "#2b8a3e"),
      part(moveoutDate, "bi-box-arrow-right", t("moveOutDate"), "#c92a2a"),
    ].filter(Boolean);
    if (!parts.length) return "";
    return `<div class="text-muted d-flex flex-wrap column-gap-2" style="font-size:0.72rem;margin-top:3px;">${parts.join("")}</div>`;
  }

  _formatStayPeriodShort(periods) {
    return (periods || [])
      .map((p) => {
        const startDay = p.start.getDate();
        const endDay = p.end.getDate();
        return startDay === endDay ? `${startDay}` : `${startDay}–${endDay}`;
      })
      .join(", ");
  }

  // "DD–DD/MM/YYYY" rendering of the periods returned by _computeProratedRent
  // — used in the tenant-facing bill card/text, which isn't necessarily
  // viewed alongside a visible month label, so the date range needs to stand
  // on its own. Only restates the month and/or year on the start date when
  // the range actually crosses that boundary, e.g. "01–06/08/2026" for a
  // same-month stay vs. "28/07–03/08/2026" for one spanning two months.
  _formatStayPeriodFull(periods) {
    const pad = (n) => String(n).padStart(2, "0");
    return (periods || [])
      .map((p) => {
        const { start: s, end: e } = p;
        const sameYear = s.getFullYear() === e.getFullYear();
        const sameMonth = sameYear && s.getMonth() === e.getMonth();
        const endStr = `${pad(e.getDate())}/${pad(e.getMonth() + 1)}/${e.getFullYear()}`;
        if (sameMonth) return `${pad(s.getDate())}–${endStr}`;
        const startStr = sameYear
          ? `${pad(s.getDate())}/${pad(s.getMonth() + 1)}`
          : `${pad(s.getDate())}/${pad(s.getMonth() + 1)}/${s.getFullYear()}`;
        return `${startStr}–${endStr}`;
      })
      .join(", ");
  }

  // A tenant's security deposit (tenant.deposit, set on their profile) and
  // whether this calendar month is the one they actually move out in — i.e.
  // their property association's moveoutDate (kept in sync with their
  // roomAssignments elsewhere, see tenant-management.js) falls inside
  // [monthStart, monthEnd]. Only a genuine move-out month owes a deposit
  // settlement; an ordinary partial month (e.g. just moved in) doesn't.
  // Deliberately independent of which rent figure the caller prorates from
  // (the live dynamic preview vs. an already-generated/persisted bill), so
  // both can share this and just subtract their own rent figure from the
  // deposit themselves.
  _depositRefundInfo(tenant, propAssoc, monthStart, monthEnd) {
    const deposit = tenant?.deposit != null ? tenant.deposit : null;
    let isMovingOut = false;
    if (propAssoc?.moveoutDate) {
      const moveout = new Date(propAssoc.moveoutDate);
      moveout.setHours(0, 0, 0, 0);
      isMovingOut = +moveout >= +monthStart && +moveout <= +monthEnd;
    }
    return { deposit, isMovingOut };
  }

  // Security-deposit settlement for a tenant's final (move-out) month: the
  // deposit refunded back to them once their last partial month's rent is
  // netted out — refund = deposit − rent charged for the days they actually
  // stayed that month. Utilities/cleaning/AC fees are billed separately as
  // usual and don't touch the deposit. Returns null when not applicable (not
  // moving out this month) or unknown (no deposit on file, so it can't be
  // computed) — callers should show a "no deposit on file" note rather than
  // a wrong $0.
  _computeDepositRefund(isMovingOut, deposit, rentAmount) {
    if (!isMovingOut || deposit == null) return null;
    return deposit - rentAmount;
  }

  // How a move-out tenant's last bill treats the deposit. Default (off): a
  // normal bill — rent, cleaning and PUB for the days they stayed, collected
  // at month start like everyone else — with the deposit settled separately
  // after the move-out check. On: the bill also shows the deposit refund
  // (deposit − last month's rent). Chosen per tenant, per property + month,
  // for this session only.
  _depositOffsetKey(tenantId) {
    const y = this.currentDate.getFullYear();
    const m = this.currentDate.getMonth() + 1;
    return `${(this.selectedProperty || "").toUpperCase()}|${y}-${m}|${String(tenantId || "").toUpperCase()}`;
  }

  _isDepositOffset(tenantId) {
    return this._depositOffsetKeys.has(this._depositOffsetKey(tenantId));
  }

  _setDepositOffset(tenantId, on) {
    const key = this._depositOffsetKey(tenantId);
    if (on) this._depositOffsetKeys.add(key);
    else this._depositOffsetKeys.delete(key);
  }

  // Deposit Refund table cell shared by the live preview and the generated
  // bill table: a dash for anyone not moving out this month. A move-out
  // tenant gets a "Deduct rent from deposit" switch. Off (normal bill): the
  // deposit on file, settled after move-out. On: the refund in green — or,
  // when the last month's rent exceeds the deposit, the shortfall in red —
  // or a "no deposit on file" note if it can't be computed. Both views are
  // rendered and the switch just flips which one shows (see
  // bindCheckboxEvents), so toggling doesn't re-render the table.
  _depositRefundCellHtml(tenantId, isMovingOut, deposit, refund, fmt) {
    if (!isMovingOut) return '<span class="text-muted">-</span>';
    const offset = this._isDepositOffset(tenantId);

    const normalHtml =
      deposit == null
        ? `<span class="text-muted" style="font-size:0.72rem;">${t("noDepositOnFile")}</span>`
        : `<div class="fw-semibold text-secondary">${fmt(deposit)}</div>
      <div class="text-muted" style="font-size:0.66rem;">${t("depositSettleAfterMoveOut")}</div>`;

    let offsetHtml;
    if (deposit == null) {
      offsetHtml = `<span class="text-muted" style="font-size:0.72rem;" title="${escapeHtml(t("noDepositOnFile"))}"><i class="bi bi-exclamation-triangle me-1"></i>${t("noDepositOnFile")}</span>`;
    } else {
      const isShortfall = refund < 0;
      const color = isShortfall ? "#c92a2a" : "#2b8a3e";
      const mainLabel = isShortfall
        ? t("depositRefundOwed", { amount: fmt(Math.abs(refund)) })
        : fmt(refund);
      offsetHtml = `<div class="fw-semibold" style="color:${color};">${mainLabel}</div>
      <div class="text-muted" style="font-size:0.66rem;">${t("depositRefundOf", { deposit: fmt(deposit) })}</div>`;
    }

    return `
      <div class="deposit-cell">
        <div class="deposit-mode-normal${offset ? " d-none" : ""}">${normalHtml}</div>
        <div class="deposit-mode-offset${offset ? "" : " d-none"}">${offsetHtml}</div>
        <label class="d-inline-flex align-items-center gap-1 mt-1 mb-0 text-muted" style="font-size:0.68rem;cursor:pointer;line-height:1.2;" title="${escapeHtml(t("depositOffsetToggleHint"))}">
          <span class="form-switch p-0 m-0" style="min-height:0;line-height:1;"><input type="checkbox" role="switch" class="form-check-input deposit-offset-toggle m-0" style="cursor:pointer;" data-tenant-id="${escapeHtml(String(tenantId || ""))}" ${offset ? "checked" : ""}></span>
          <span class="text-start">${t("depositOffsetToggle")}</span>
        </label>
      </div>`;
  }

  // Vietnamese sentence describing how much of the billing month a tenant
  // was actually present, for the bill card/breakdown text sent to tenants.
  // Full-month stays keep the simple "Ở trọn tháng (N ngày)" phrasing since
  // the exact dates are just the calendar month and add no information;
  // partial stays spell out the actual date range so it's clear why the
  // rent charged is less than the room's usual monthly rate.
  _buildTenancyNote(daysStayed, daysInMonth, periods) {
    if (daysStayed >= daysInMonth) {
      return `Ở trọn tháng (${daysInMonth} ngày)`;
    }
    const periodLabel = this._formatStayPeriodFull(periods);
    return periodLabel
      ? `Ở ${daysStayed}/${daysInMonth} ngày (${periodLabel})`
      : `Ở ${daysStayed}/${daysInMonth} ngày trong tháng`;
  }

  async _computeDynamicPreview(selectedBills) {
    const year = this.currentDate.getFullYear();
    const monthIdx = this.currentDate.getMonth();
    const daysInMonth = new Date(year, monthIdx + 1, 0).getDate();
    const monthStart = new Date(year, monthIdx, 1);
    monthStart.setHours(0, 0, 0, 0);
    const monthEnd = new Date(year, monthIdx, daysInMonth);
    monthEnd.setHours(0, 0, 0, 0);

    const res = await API.get(
      API_CONFIG.ENDPOINTS.PROPERTY_TENANTS(this.selectedProperty),
    );
    const data = await res.json();
    if (!data.success) throw new Error(data.error || "Failed to load tenants");
    const fullTenants = data.tenants || [];

    // Rent + cleaning fee: prorated by actual days stayed within the calendar month.
    const entries = [];
    for (const tenant of fullTenants) {
      const propAssoc = (tenant.properties || []).find(
        (p) =>
          p.propertyId?.toUpperCase() === this.selectedProperty?.toUpperCase(),
      );
      if (!propAssoc) continue;
      const room = propAssoc.roomType || propAssoc.room;
      if (!room) continue;

      const rentInfo = this._computeProratedRent(
        propAssoc,
        tenant.rent,
        monthStart,
        monthEnd,
        daysInMonth,
      );
      if (rentInfo.daysStayed <= 0) continue; // not present this month at all

      const { deposit, isMovingOut } = this._depositRefundInfo(
        tenant,
        propAssoc,
        monthStart,
        monthEnd,
      );

      entries.push({
        tenantId: tenant._id?.toString().toUpperCase(),
        tenantName:
          tenant.name || tenant.fullName || tenant.email || tenant._id,
        room,
        daysStayed: rentInfo.daysStayed,
        rentAmount: rentInfo.amount,
        monthlyRent: rentInfo.monthlyRent,
        periods: rentInfo.periods,
        // Cleaning is a monthly service fee, prorated by actual days stayed
        // this billing month — same day/daysInMonth split as rent — rather
        // than an all-or-nothing full-month-only charge. monthlyCleaningFee
        // (the un-prorated rate) is kept alongside so the exported bill can
        // show tenants the "days × rate" math behind the charged amount.
        monthlyCleaningFee: tenant.cleaningFee || 0,
        cleaningFee:
          (tenant.cleaningFee || 0) * (rentInfo.daysStayed / daysInMonth),
        acCleanFee: rentInfo.acCleanFee || 0,
        deposit,
        isMovingOut,
        depositRefund: this._computeDepositRefund(
          isMovingOut,
          deposit,
          rentInfo.amount,
        ),
        notes: (tenant.notes || "").trim(),
        pendingTodos: (tenant.todos || []).filter((td) => !td.completed),
        avatar: tenant.avatar || null,
        facebookUrl: tenant.facebookUrl || null,
        phoneNumber: tenant.phoneNumber || null,
        moveinDate: propAssoc.moveinDate || null,
        moveoutDate: propAssoc.moveoutDate || null,
        cycles: {},
      });
    }
    const entryByTenant = {};
    entries.forEach((e) => {
      entryByTenant[e.tenantId] = e;
    });

    // Utility fee: reuse the same person-day proration used by the breakdown modal
    // (handles move-in/out clamping, leave/away days, and subsidized tenants),
    // once per selected bill cycle, each clipped to its own billing period.
    //
    // The property's fixed landlord subsidy is a per-SP-Group-bill allowance —
    // each cycle gets its own independent "up to $X" cap (min(subsidy, cycle
    // total)), with no splitting/interaction across cycles. A cycle whose
    // total is under the cap is fully covered ($0 owed) regardless of what
    // else is selected; one that exceeds it still needs the excess topped up.
    const tenantBillsForBreakdown = entries.map((e) => ({
      tenantId: e.tenantId,
      tenantName: e.tenantName,
      room: e.room,
    }));

    const fmtCycleDate = (d) =>
      d.toLocaleDateString("en-SG", { day: "2-digit", month: "2-digit" });

    selectedBills.forEach((bill) => {
      const { start, end, days } = this._billPeriodBounds(bill);
      const allocatedSubsidy = Math.min(
        this.propertySubsidy,
        bill.totalAmount || 0,
      );
      const breakdown = this._calcUtilityBreakdown(
        fullTenants,
        tenantBillsForBreakdown,
        bill.totalAmount || 0,
        allocatedSubsidy,
        start,
        end,
        days,
        bill,
      );
      const isPast = this._isPastCycle(bill);
      breakdown.rows.forEach((r) => {
        const e = entryByTenant[r.tenantId];
        if (!e) return;
        e.cycles[bill._id] = {
          label: `${monthName(bill.month - 1, true)} ${bill.year}`,
          month: bill.month,
          year: bill.year,
          // A past cycle's PUB top-up being caught up on this month — the
          // exported bill calls it out so the tenant knows why it's there.
          isPast,
          period: `${fmtCycleDate(start)}–${fmtCycleDate(end)}, ${days} ngày`,
          share: r.utilityShare,
          charged: r.chargedAmount,
          isSubsidized: r.isSubsidized,
          // Move-in/move-out (or leave-plan) note for this specific cycle —
          // the SP Group billing period rarely lines up with the rent month.
          note: r.note || "",
          presentDays: r.presentDays,
          periodDays: r.tenantPeriodDays,
          awayPeriods: r.awayPeriods || [],
        };
      });
    });

    const rows = entries
      .map((e) => {
        const cycleList = Object.values(e.cycles);
        const pubAmount = cycleList.reduce((s, c) => s + c.charged, 0);
        const pubShareRaw = cycleList.reduce((s, c) => s + c.share, 0);
        const isSubsidized = cycleList.length > 0 && cycleList[0].isSubsidized;
        return {
          ...e,
          cycles: cycleList,
          pubAmount,
          pubShareRaw,
          isSubsidized,
          total: e.rentAmount + e.cleaningFee + e.acCleanFee + pubAmount,
        };
      })
      .sort((a, b) => (a.room || "").localeCompare(b.room || ""));

    return {
      rows,
      daysInMonth,
      monthStart,
      monthEnd,
      hasSelectedBills: selectedBills.length > 0,
    };
  }

  _renderDynamicPreview(container, preview) {
    if (!preview || preview.rows.length === 0) {
      container.innerHTML = `<div class="text-muted text-center py-2 small">${t("noTenantsForPreview")}</div>`;
      return;
    }

    const fmt = (v) => `$${v.toFixed(2)}`;

    const cycleLines = (r) =>
      r.cycles
        .map((c) => {
          const amtHtml = r.isSubsidized
            ? `<span class="text-decoration-line-through">${fmt(c.share)}</span>`
            : fmt(c.share);
          const pastIcon = c.isPast
            ? `<i class="bi bi-clock-history text-warning me-1" title="${t("cyclePastBadge")}"></i>`
            : "";
          return `<div style="font-size:0.72rem;color:#6c757d;">${pastIcon}${escapeHtml(c.label)}: ${amtHtml}</div>`;
        })
        .join("");

    // Truncated with an ellipsis (not wrapped) — the full text is still on
    // the native title tooltip. Wrapping long free-text inside a table cell
    // is what broke the column layout before; a single truncated line has a
    // fixed, predictable height/width no matter how long the note is.
    const tenantNotesCell = (r) => {
      const parts = [];
      if (r.notes) {
        parts.push(
          `<div class="text-muted text-truncate" style="font-size:0.72rem;margin-top:3px;max-width:150px;" title="${escapeHtml(r.notes)}"><i class="bi bi-sticky-fill me-1"></i>${escapeHtml(r.notes)}</div>`,
        );
      }
      if (r.pendingTodos && r.pendingTodos.length > 0) {
        const items = r.pendingTodos
          .map((td) => escapeHtml(td.text))
          .join("; ");
        parts.push(
          `<div class="text-truncate" style="font-size:0.72rem;margin-top:3px;max-width:150px;color:#b8860b;" title="${escapeHtml(items)}"><i class="bi bi-list-task me-1"></i>${items}</div>`,
        );
      }
      return parts.join("");
    };

    // Fixed-size circular avatar — always the same size regardless of whether
    // socials are present, so it never shifts the name column.
    const AVATAR_SIZE = 34;
    const tenantAvatarHtml = (r) =>
      this._avatarHtml(r.tenantName, r.avatar, AVATAR_SIZE);

    // Sits inline next to the name, not under the avatar, so a varying icon
    // count never shifts the avatar/name layout.
    const tenantSocialIcons = (r) =>
      this._tenantSocialIconsHtml(r.facebookUrl, r.phoneNumber, r.tenantName);

    // Built as a CSS Grid "table" rather than a native <table>: the header
    // and every row are independent grid containers, but all share the exact
    // same GRID_COLUMNS template, so column alignment is guaranteed by the
    // grid definition itself — there's no browser column-width algorithm
    // left to misbehave, unlike native <table> auto/fixed layout.
    const GRID_COLUMNS =
      "32px minmax(170px,2fr) minmax(100px,1fr) 84px 84px 84px 74px minmax(130px,1.3fr) 96px minmax(110px,1fr)";

    const gridCell = (content, opts = {}) => `
      <div style="${opts.align ? `text-align:${opts.align};` : ""}${opts.style || ""}">${content}</div>`;

    const rowsHtml = preview.rows
      .map(
        (r) => `
      <div class="bill-tenant-row" data-tenant-id="${r.tenantId}" style="display:grid;grid-template-columns:${GRID_COLUMNS};gap:8px;align-items:start;padding:10px 8px;border-bottom:1px solid #f1f3f5;">
        ${gridCell(`<input type="checkbox" class="form-check-input tenant-checkbox" data-tenant-id="${r.tenantId}" ${this.selectedTenants.has(r.tenantId) ? "checked" : ""}>`, { style: "padding-top:2px;" })}
        ${gridCell(`
          <div style="display:flex;align-items:flex-start;gap:10px;">
            <div style="flex:0 0 ${AVATAR_SIZE}px;">${tenantAvatarHtml(r)}</div>
            <div style="min-width:0;">
              <div class="fw-semibold">${escapeHtml(r.tenantName)}</div>
              ${tenantSocialIcons(r)}
              ${this._moveDatesHtml(r.moveinDate, r.moveoutDate, preview.monthStart, preview.monthEnd)}
              ${tenantNotesCell(r)}
            </div>
          </div>`)}
        ${gridCell(this._roomTypeBadgeHtml(r.room))}
        ${gridCell(
          `<div>${r.daysStayed}/${preview.daysInMonth}</div>${
            r.daysStayed < preview.daysInMonth
              ? `<div class="text-muted" style="font-size:0.66rem;">${this._formatStayPeriodShort(r.periods)}</div>`
              : ""
          }`,
          { align: "center" },
        )}
        ${gridCell(
          `${fmt(r.rentAmount)}${
            Math.abs(r.rentAmount - r.monthlyRent) > 0.005
              ? `<div class="text-muted" style="font-size:0.68rem;">/ ${fmt(r.monthlyRent)} mo</div>`
              : ""
          }`,
          { align: "right" },
        )}
        ${gridCell(fmt(r.cleaningFee), { align: "right" })}
        ${gridCell(r.acCleanFee > 0 ? fmt(r.acCleanFee) : '<span class="text-muted">-</span>', { align: "right" })}
        ${gridCell(
          `<div class="fw-semibold${r.isSubsidized ? " text-success" : ""}">${fmt(r.pubAmount)}</div>
          ${cycleLines(r)}
          ${
            r.isSubsidized && r.pubShareRaw > 0.005
              ? `<span class="badge bg-warning text-dark mt-1" style="font-size:0.68rem;">${t("subsidisedSaved", { amount: fmt(r.pubShareRaw) })}</span>`
              : ""
          }`,
          { align: "right" },
        )}
        ${gridCell(`<span class="fw-bold">${fmt(r.total)}</span>`, { align: "right" })}
        ${gridCell(
          this._depositRefundCellHtml(
            r.tenantId,
            r.isMovingOut,
            r.deposit,
            r.depositRefund,
            fmt,
          ),
          { align: "right" },
        )}
      </div>
    `,
      )
      .join("");

    const totalPayable = preview.rows.reduce((s, r) => s + r.total, 0);
    const sumOf = (key) => preview.rows.reduce((s, r) => s + (r[key] || 0), 0);
    const totalsBreakdown = [
      [t("baseRental"), sumOf("rentAmount")],
      [t("cleaningFee"), sumOf("cleaningFee")],
      [t("acCleanFee"), sumOf("acCleanFee")],
      [t("utilityFee"), sumOf("pubAmount")],
    ]
      .filter(([, v]) => v > 0.005)
      .map(([label, v]) => `${label} ${fmt(v)}`)
      .join(" · ");
    const totalSaved = preview.rows
      .filter((r) => r.isSubsidized)
      .reduce((s, r) => s + r.pubShareRaw, 0);
    const allSelected = preview.rows.every((r) =>
      this.selectedTenants.has(r.tenantId),
    );

    container.innerHTML = `
      <div style="overflow-x:auto;">
        <div style="min-width:930px;">
          <div style="display:grid;grid-template-columns:${GRID_COLUMNS};gap:8px;align-items:center;padding:8px;background:#f8f9fa;border-bottom:2px solid #dee2e6;font-weight:600;font-size:0.85rem;">
            ${gridCell(`<input type="checkbox" id="selectAllTenants" class="form-check-input" ${allSelected ? "checked" : ""}>`)}
            ${gridCell(t("tenant"))}
            ${gridCell(t("room"))}
            ${gridCell(t("daysStayed"), { align: "center" })}
            ${gridCell(t("baseRental"), { align: "right" })}
            ${gridCell(t("cleaningFee"), { align: "right" })}
            ${gridCell(t("acCleanFee"), { align: "right" })}
            ${gridCell(t("utilityFee"), { align: "right" })}
            ${gridCell(t("total"), { align: "right" })}
            ${gridCell(t("depositRefund"), { align: "right" })}
          </div>
          ${rowsHtml}
        </div>
      </div>
      <div class="d-flex justify-content-between align-items-center px-1 flex-wrap gap-2 mt-1">
        <small class="text-muted">
          ${!preview.hasSelectedBills ? t("pubNotAddedYetNote") : ""}
          ${totalSaved > 0.005 ? `<span class="ms-1">${t("landlordAbsorbsShort", { amount: fmt(totalSaved) })}</span>` : ""}
        </small>
        <div class="text-end">
          <strong>${t("estimatedTotal")}: ${fmt(totalPayable)}</strong>
          ${totalsBreakdown ? `<div class="text-muted" style="font-size:0.72rem;">${totalsBreakdown}</div>` : ""}
        </div>
      </div>
    `;
  }

  showEmptyState(message) {
    const container = document.getElementById("billTableContainer");
    if (!container) return;
    this._detachActionToolbar();

    container.innerHTML = `
      <div class="text-center text-muted py-5">
        <i class="bi bi-info-circle fs-1 d-block mb-3"></i>
        <p>${message}</p>
      </div>
    `;
  }

  async renderBillTable() {
    if (!this.currentBill) {
      this.showGenerateBillPrompt();
      return;
    }

    const container = document.getElementById("billTableContainer");
    if (!container) return;

    this.selectedTenants.clear();
    this.updateSelectionButtons();

    // Bill subdocuments don't carry tenant avatar/contact info — fetch it
    // separately (cached per property) so the list can show an avatar badge
    // and Facebook/Messenger/WhatsApp chips next to each tenant's name.
    // NOTE: this await opens a gap before the container is actually wiped
    // below, so _detachActionToolbar() must NOT run up here — a re-entrant
    // renderBillTable() (e.g. rapid month/property switching) could relocate
    // the toolbar into the container *during* this gap, and detaching this
    // early would miss that, letting the innerHTML wipe below destroy the
    // toolbar's actual DOM node for the rest of the session. Detach right
    // before the wipe instead (see comment there).
    const bill = this.currentBill;
    const profileMap = await this._loadTenantProfileMap();

    // The bill can change (or become null) during the await above when the
    // user switches month/property — a newer render will handle that state.
    if (this.currentBill !== bill) return;

    const tenantBills = this.currentBill.tenantBills || [];

    // Bounds of the calendar month this bill covers — needed to tell whether
    // a tenant's moveoutDate (cached on their profile above) actually falls
    // within it, for the deposit-refund column below.
    const billYear = this.currentDate.getFullYear();
    const billMonthIdx = this.currentDate.getMonth();
    const billMonthStart = new Date(billYear, billMonthIdx, 1);
    billMonthStart.setHours(0, 0, 0, 0);
    const billMonthEnd = new Date(
      billYear,
      billMonthIdx,
      new Date(billYear, billMonthIdx + 1, 0).getDate(),
    );
    billMonthEnd.setHours(0, 0, 0, 0);

    // Group roommates (same room) adjacent to each other, preserving each
    // room's first-seen position — avoids a full re-sort of the list.
    const roomOrder = [];
    const roomGroups = {};
    tenantBills.forEach((tb) => {
      const key = tb.room || "";
      if (!roomGroups[key]) {
        roomGroups[key] = [];
        roomOrder.push(key);
      }
      roomGroups[key].push(tb);
    });
    const orderedTenantBills = roomOrder.flatMap((key) => roomGroups[key]);

    // Rooms shared by 2+ tenants get a colored left accent bar (cycling
    // through a small palette) so roommates are visually grouped in the list.
    // Uses border-left rather than background: bindCheckboxEvents()'s
    // selection/hover highlight also drives `row.style.background` (see
    // _syncTenantRowHighlight), which would otherwise clobber a background tint.
    const ROOMMATE_COLORS = ["#4dabf7", "#f59f00", "#40c057", "#e64980"];
    const roommateColor = {};
    let roommateColorIdx = 0;
    roomOrder.forEach((key) => {
      if (key && roomGroups[key].length > 1) {
        roommateColor[key] =
          ROOMMATE_COLORS[roommateColorIdx % ROOMMATE_COLORS.length];
        roommateColorIdx++;
      }
    });

    // Same CSS Grid "table" as _renderDynamicPreview: header and every row
    // are independent grid containers sharing one GRID_COLUMNS template, so
    // column alignment comes from the grid definition itself rather than
    // native <table> auto layout. ".bill-tenant-row"/".tenant-checkbox" are
    // plain classes either way, so bindCheckboxEvents() etc. don't care.
    const GRID_COLUMNS =
      "32px minmax(160px,2fr) minmax(90px,1fr) 90px 90px 90px 84px 100px minmax(110px,1fr) minmax(130px,1.2fr) 150px minmax(150px,1fr)";
    const gridCell = (content, opts = {}) => `
      <div style="${opts.align ? `text-align:${opts.align};` : ""}${opts.style || ""}">${content}</div>`;

    let html = `
      <div class="card mb-3">
        <div class="card-header py-2 d-flex align-items-center justify-content-between flex-wrap gap-2">
          <h6 class="mb-0"><i class="bi bi-receipt me-2 text-primary"></i>${t("generatedBillTitle")}</h6>
          <div id="billActionToolbarSlot"></div>
        </div>
      </div>
      <div style="overflow-x:auto;">
        <div style="min-width:1050px;">
          <div style="display:grid;grid-template-columns:${GRID_COLUMNS};gap:8px;align-items:center;padding:8px;background:#f8f9fa;border-bottom:2px solid #dee2e6;border-left:4px solid transparent;font-weight:600;font-size:0.85rem;">
            ${gridCell(`<input type="checkbox" id="selectAllTenants" class="form-check-input">`)}
            ${gridCell(t("tenant"))}
            ${gridCell(t("room"))}
            ${gridCell(t("baseRental"), { align: "right" })}
            ${gridCell(t("utilityFee"), { align: "right" })}
            ${gridCell(t("cleaningFee"), { align: "right" })}
            ${gridCell(t("acCleanFee"), { align: "right" })}
            ${gridCell(t("total"), { align: "right" })}
            ${gridCell(t("depositRefund"), { align: "right" })}
            ${gridCell(t("status"))}
            ${gridCell(t("uploadLink"))}
            ${gridCell(t("actions"))}
          </div>
    `;

    orderedTenantBills.forEach((tenantBill) => {
      const statusBadge = this.getStatusBadge(tenantBill.paymentStatus);
      const uploadInfo = tenantBill.latestUpload
        ? `<small class="text-muted">${t("uploadedOn", { date: new Date(tenantBill.latestUpload.uploadDate).toLocaleString() })}</small>`
        : "";
      const roommateBorder =
        roommateColor[tenantBill.room || ""] || "transparent";

      // Same $0-fee heuristic already used for the "Utility Subsidized" summary
      // count below — no dedicated flag is stored on tenantBills, so a $0 fee
      // is read as subsidized, matching the badges shown on the tenant profile.
      const utilitySubsidyBadge =
        tenantBill.utilityFee === 0
          ? `<span class="badge bg-warning text-dark ms-1" style="font-size:0.62rem;" title="${t("utilitySubsidized")}"><i class="bi bi-lightning-charge"></i></span>`
          : "";
      const cleaningSubsidyBadge =
        tenantBill.cleaningFee === 0
          ? `<span class="badge bg-warning text-dark ms-1" style="font-size:0.62rem;" title="${t("cleaningSubsidized")}"><i class="bi bi-brush"></i></span>`
          : "";
      const profile =
        profileMap.get(tenantBill.tenantId?.toString().toUpperCase()) || {};
      const socialIcons = this._tenantSocialIconsHtml(
        profile.facebookUrl,
        profile.phoneNumber,
        tenantBill.tenantName,
      );
      const NAME_AVATAR_SIZE = 34;
      const avatarHtml = this._avatarHtml(
        tenantBill.tenantName,
        profile.avatar,
        NAME_AVATAR_SIZE,
      );

      let rowIsMovingOut = false;
      if (profile.moveoutDate) {
        const moveout = new Date(profile.moveoutDate);
        moveout.setHours(0, 0, 0, 0);
        rowIsMovingOut =
          +moveout >= +billMonthStart && +moveout <= +billMonthEnd;
      }
      const rowDepositRefund = this._computeDepositRefund(
        rowIsMovingOut,
        profile.deposit,
        tenantBill.baseRental,
      );

      html += `
        <div class="bill-tenant-row" data-tenant-id="${tenantBill.tenantId}" style="display:grid;grid-template-columns:${GRID_COLUMNS};gap:8px;align-items:center;padding:10px 8px;border-bottom:1px solid #f1f3f5;border-left:4px solid ${roommateBorder};">
          ${gridCell(`<input type="checkbox" class="form-check-input tenant-checkbox" data-tenant-id="${tenantBill.tenantId}">`)}
          ${gridCell(`
            <div style="display:flex;align-items:flex-start;gap:10px;">
              <div style="flex:0 0 ${NAME_AVATAR_SIZE}px;">${avatarHtml}</div>
              <div style="min-width:0;">
                <div><strong>${escapeHtml(tenantBill.tenantName)}</strong>${cleaningSubsidyBadge}</div>
                ${socialIcons}
                <small class="text-muted d-block">${escapeHtml(tenantBill.tenantId)}</small>
                ${this._moveDatesHtml(profile.moveinDate, profile.moveoutDate, billMonthStart, billMonthEnd)}
              </div>
            </div>`)}
          ${gridCell(this._roomTypeBadgeHtml(tenantBill.room))}
          ${gridCell(
            `$${tenantBill.baseRental.toFixed(2)}${
              tenantBill.monthlyRent > 0 &&
              Math.abs(tenantBill.baseRental - tenantBill.monthlyRent) > 0.005
                ? `<div class="text-muted" style="font-size:0.68rem;">/ $${tenantBill.monthlyRent.toFixed(2)} mo</div>`
                : ""
            }`,
            { align: "right" },
          )}
          ${gridCell(`$${tenantBill.utilityFee.toFixed(2)}${utilitySubsidyBadge}`, { align: "right" })}
          ${gridCell(`$${tenantBill.cleaningFee.toFixed(2)}`, { align: "right" })}
          ${gridCell(
            (tenantBill.acCleanFee || 0) > 0
              ? `$${tenantBill.acCleanFee.toFixed(2)}`
              : '<span class="text-muted">-</span>',
            { align: "right" },
          )}
          ${gridCell(`<strong>$${tenantBill.totalAmount.toFixed(2)}</strong>`, { align: "right" })}
          ${gridCell(
            this._depositRefundCellHtml(
              tenantBill.tenantId,
              rowIsMovingOut,
              profile.deposit,
              rowDepositRefund,
              (v) => `$${v.toFixed(2)}`,
            ),
            { align: "right" },
          )}
          ${gridCell(`${statusBadge}${uploadInfo}`)}
          ${gridCell(`
            <button class="btn btn-sm btn-outline-secondary" onclick="billManager.copyUploadLink('${tenantBill.uploadLink}')">
              <i class="bi bi-clipboard"></i> ${t("copyLink")}
            </button>`)}
          ${gridCell(`
            <div class="btn-group btn-group-sm">
              <button class="btn btn-outline-primary" onclick="billManager.editTenantBill('${tenantBill.tenantId}')">
                <i class="bi bi-pencil"></i>
              </button>
              ${
                tenantBill.latestUpload
                  ? `
                <button class="btn btn-outline-info" onclick="billManager.viewUpload('${tenantBill.latestUpload.screenshotUrl}')" title="View uploaded screenshot">
                  <i class="bi bi-image"></i>
                </button>
                <button class="btn btn-outline-warning" onclick="billManager.resetTenantPayment('${tenantBill.tenantId}')" title="${t("reset")}">
                  <i class="bi bi-arrow-counterclockwise"></i> ${t("reset")}
                </button>
              `
                  : ""
              }
            </div>`)}
        </div>
      `;
    });

    html += `
        </div>
      </div>

      <div class="card mt-3">
        <div class="card-body">
          <div class="row">
            <div class="col-md-4">
              <h6>${t("billSummary")}</h6>
              <p><strong>${t("totalTenants")}:</strong> ${tenantBills.length}</p>
              <p><strong>${t("paid")}:</strong> ${tenantBills.filter((tb) => tb.paymentStatus === "uploaded" || tb.paymentStatus === "verified").length}</p>
              <p><strong>${t("pendingCount")}:</strong> ${tenantBills.filter((tb) => tb.paymentStatus === "pending").length}</p>
            </div>
            <div class="col-md-4">
              <h6>${t("feeSummary")}</h6>
              <p id="billingPeriodDisplay"><strong>${t("billingPeriod")}:</strong> ${this.currentBill.billingPeriod ? escapeHtml(this.currentBill.billingPeriod) : '<span class="text-muted">-</span>'}</p>
              <p id="utilityFeeDisplay"><strong>${t("totalUtilityFeeShared")}:</strong> $${this.currentBill.utilityFee.toFixed(2)}</p>
              <p><strong>${t("tenantsPayingUtility")}:</strong> ${tenantBills.filter((tb) => tb.utilityFee > 0).length}</p>
              <p><strong>${t("utilitySubsidized")}:</strong> ${tenantBills.filter((tb) => tb.utilityFee === 0).length}</p>
              <button class="btn btn-sm btn-outline-primary mt-1" onclick="billManager.showUtilityBreakdownModal()">
                <i class="bi bi-calculator me-1"></i>${t("viewUtilityBreakdown")}
              </button>
              <div id="ocrReadStatus"></div>
            </div>
            <div class="col-md-4">
              <h6 class="d-flex align-items-center gap-2">
                ${t("spGroupUtilityBill")}
                ${this.propertySubsidy > 0 ? `<span class="badge bg-secondary" style="font-size:0.7rem;font-weight:500;">Max: $${this.propertySubsidy.toFixed(2)}</span>` : ""}
              </h6>
              ${
                this.currentUtilityBill
                  ? (() => {
                      const ub = this.currentUtilityBill;
                      const exceeded =
                        this.propertySubsidy > 0 &&
                        (ub.totalAmount || 0) > this.propertySubsidy;
                      const excess = exceeded
                        ? (ub.totalAmount || 0) - this.propertySubsidy
                        : 0;
                      const fmtDate = (v) =>
                        v
                          ? new Date(v).toLocaleDateString("en-SG", {
                              day: "2-digit",
                              month: "short",
                              year: "numeric",
                            })
                          : null;
                      const period =
                        ub.billingPeriodStart || ub.billingPeriodEnd
                          ? `${fmtDate(ub.billingPeriodStart) || "?"} – ${fmtDate(ub.billingPeriodEnd) || "?"}`
                          : null;
                      const gasOther =
                        (ub.gasAmount || 0) +
                        (ub.refuseAmount || 0) +
                        (ub.otherAmount || 0);
                      const cardStyle = exceeded
                        ? "border:2px solid #dc3545!important;background:#fff5f5;"
                        : "background:#f8f9fa;";
                      return `
                  <div class="border rounded p-2" style="font-size:0.82rem;${cardStyle}">
                    <div class="d-flex align-items-center justify-content-between mb-1">
                      <span class="fw-semibold text-primary">${monthName((ub.month || 1) - 1, true)} ${ub.year}</span>
                      ${exceeded ? `<span class="badge bg-danger" style="font-size:0.7rem;">⚠ +$${excess.toFixed(2)} over limit</span>` : ""}
                    </div>
                    ${period ? `<div class="text-muted mb-1" style="font-size:0.75rem;">${period}</div>` : ""}
                    <div class="d-flex justify-content-between"><span><i class="bi bi-lightning-charge-fill text-warning me-1"></i>${t("electricity")}</span><span>$${(ub.electricityAmount || 0).toFixed(2)}</span></div>
                    <div class="d-flex justify-content-between"><span><i class="bi bi-droplet-fill text-info me-1"></i>${t("water")}</span><span>$${(ub.waterAmount || 0).toFixed(2)}</span></div>
                    ${gasOther > 0 ? `<div class="d-flex justify-content-between"><span><i class="bi bi-fire text-secondary me-1"></i>${t("gasAndOthers")}</span><span>$${gasOther.toFixed(2)}</span></div>` : ""}
                    <div class="d-flex justify-content-between fw-bold border-top mt-1 pt-1">
                      <span>${t("total")}</span>
                      <span style="color:${exceeded ? "#dc3545" : "#0d6efd"};">$${(ub.totalAmount || 0).toFixed(2)}</span>
                    </div>
                    ${
                      this.propertySubsidy > 0
                        ? `
                    <div class="d-flex justify-content-between border-top mt-1 pt-1" style="font-size:0.75rem;color:#6c757d;">
                      <span>Max covered</span>
                      <span>$${this.propertySubsidy.toFixed(2)}</span>
                    </div>`
                        : ""
                    }
                    ${
                      ub.billImageUrl
                        ? (() => {
                            const isPdf =
                              ub.billImageUrl.includes("raw-proxy") ||
                              ub.billImageUrl.toLowerCase().includes(".pdf");
                            return `<a href="${ub.billImageUrl}" target="_blank" class="btn btn-sm btn-outline-secondary mt-2 w-100 py-0" style="font-size:0.75rem;"><i class="bi bi-${isPdf ? "file-earmark-pdf" : "image"} me-1"></i>${t("viewBill")}</a>`;
                          })()
                        : ""
                    }
                  </div>`;
                    })()
                  : ""
              }
              <div id="utilityBillDropZoneInline"
                   class="border rounded p-2 text-center mt-2"
                   style="border-style:dashed!important;cursor:pointer;transition:background 0.15s;"
                   onclick="document.getElementById('utilityBillFileInputInline').click()">
                <input type="file" id="utilityBillFileInputInline" accept="application/pdf,.pdf,image/jpeg,image/png,image/heic" style="display:none">
                <i class="bi bi-file-earmark-arrow-up text-secondary" style="font-size:1.4rem;"></i>
                <div class="small text-muted mt-1">${t("dropPdfHere")}</div>
                <div id="utilityDropStatus" class="small mt-1"></div>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;

    // Detach immediately before the wipe (not earlier — see note above) so
    // it always reflects the toolbar's actual current position, however it
    // got there.
    this._detachActionToolbar();
    container.innerHTML = html;

    // Re-bind checkbox events
    this.bindCheckboxEvents();
    this.bindUtilityDropZone();
    this._relocateActionToolbar();
  }

  // Physically moves the (single, static) #billActionToolbar node into
  // whichever header slot is currently in the DOM — the dynamic preview
  // card's header or the generated bill table's header — so its buttons,
  // listeners and tooltips stay intact rather than being re-created.
  _relocateActionToolbar() {
    const toolbar = document.getElementById("billActionToolbar");
    const slot = document.getElementById("billActionToolbarSlot");
    if (toolbar && slot && toolbar.parentElement !== slot) {
      slot.appendChild(toolbar);
    }
  }

  // Once relocated, the toolbar lives *inside* #billTableContainer (as a
  // child of whichever slot it was moved into). Every render path that
  // does `billTableContainer.innerHTML = ...` must call this first, or that
  // reset destroys the toolbar's actual DOM node along with everything
  // else — after which _relocateActionToolbar() can never find it again and
  // the Download/Copy/Reset buttons disappear for the rest of the session.
  // This pulls it back out to its original static position (a sibling right
  // after the container) before the wipe.
  _detachActionToolbar() {
    const toolbar = document.getElementById("billActionToolbar");
    const container = document.getElementById("billTableContainer");
    if (toolbar && container && container.contains(toolbar)) {
      container.parentElement.insertBefore(toolbar, container.nextSibling);
    }
  }

  bindUtilityDropZone() {
    const dropZone = document.getElementById("utilityBillDropZoneInline");
    const fileInput = document.getElementById("utilityBillFileInputInline");
    if (!dropZone || !fileInput) return;

    fileInput.addEventListener("change", (e) => {
      const file = e.target.files?.[0];
      if (file) this.uploadUtilityBillFromDrop(file);
      fileInput.value = "";
    });

    dropZone.addEventListener("dragover", (e) => {
      e.preventDefault();
      dropZone.style.background = "rgba(13,110,253,0.07)";
    });
    dropZone.addEventListener("dragleave", () => {
      dropZone.style.background = "";
    });
    dropZone.addEventListener("drop", (e) => {
      e.preventDefault();
      dropZone.style.background = "";
      const file = e.dataTransfer?.files?.[0];
      if (file) this.uploadUtilityBillFromDrop(file);
    });
  }

  async uploadUtilityBillFromDrop(file) {
    if (!this.selectedProperty) return;

    const statusEl = document.getElementById("utilityDropStatus");
    const dropZone = document.getElementById("utilityBillDropZoneInline");

    const setStatus = (html) => {
      if (statusEl) statusEl.innerHTML = html;
    };

    setStatus(
      `<span class="spinner-border spinner-border-sm me-1"></span>Reading bill…`,
    );
    if (dropZone) dropZone.style.pointerEvents = "none";

    try {
      // Step 1: OCR / parse
      const ocrForm = new FormData();
      ocrForm.append("billImage", file);
      const ocrRes = await fetch(
        `${API_CONFIG.BASE_URL}${API_CONFIG.ENDPOINTS.UTILITY_BILL_PARSE_OCR}`,
        {
          method: "POST",
          credentials: "include",
          body: ocrForm,
        },
      );
      const ocrData = await ocrRes.json();
      if (!ocrData.success) throw new Error(ocrData.error || "OCR failed");

      const parsed = ocrData.data;
      const year = parsed.billYear || this.currentDate.getFullYear();
      const month = parsed.billMonth || this.currentDate.getMonth() + 1;

      setStatus(
        `<span class="spinner-border spinner-border-sm me-1"></span>Saving…`,
      );

      // Step 2: Save
      const saveForm = new FormData();
      saveForm.append("year", year);
      saveForm.append("month", month);
      saveForm.append("billImage", file);
      if (parsed.accountNumber)
        saveForm.append("accountNumber", parsed.accountNumber);
      if (parsed.billDate) saveForm.append("billDate", parsed.billDate);
      if (parsed.billingPeriodStart)
        saveForm.append("billingPeriodStart", parsed.billingPeriodStart);
      if (parsed.billingPeriodEnd)
        saveForm.append("billingPeriodEnd", parsed.billingPeriodEnd);
      if (parsed.electricityAmount != null)
        saveForm.append("electricityAmount", parsed.electricityAmount);
      if (parsed.waterAmount != null)
        saveForm.append("waterAmount", parsed.waterAmount);
      if (parsed.gasAmount != null)
        saveForm.append("gasAmount", parsed.gasAmount);
      if (parsed.refuseAmount != null)
        saveForm.append("refuseAmount", parsed.refuseAmount);
      if (parsed.gstAmount != null)
        saveForm.append("gstAmount", parsed.gstAmount);
      if (parsed.otherAmount != null)
        saveForm.append("otherAmount", parsed.otherAmount);
      if (parsed.totalAmount != null)
        saveForm.append("totalAmount", parsed.totalAmount);

      const saveRes = await fetch(
        `${API_CONFIG.BASE_URL}${API_CONFIG.ENDPOINTS.UTILITY_BILL_CREATE(this.selectedProperty)}`,
        {
          method: "POST",
          credentials: "include",
          body: saveForm,
        },
      );
      const saveData = await saveRes.json();
      if (!saveData.success) throw new Error(saveData.error || "Save failed");

      setStatus(
        `<i class="bi bi-check-circle-fill text-success me-1"></i>Saved`,
      );
      // Refresh utility bill and re-render
      await this.loadUtilityBillForMonth();
      this._selectedCycleIds = null; // re-default cycle selection to include the newly saved bill
      if (dropZone) dropZone.style.pointerEvents = "";
      if (this.currentBill) {
        this.renderBillTable();
      } else {
        this.showGenerateBillPrompt();
      }
    } catch (err) {
      console.error("[BillManagement] utility drop upload error:", err);
      setStatus(
        `<i class="bi bi-exclamation-triangle text-danger me-1"></i>${err.message}`,
      );
      if (dropZone) dropZone.style.pointerEvents = "";
    }
  }

  async _loadPropertyDetails() {
    if (!this.selectedProperty) return;
    try {
      const res = await API.get(
        API_CONFIG.ENDPOINTS.PROPERTY_BY_ID(this.selectedProperty),
      );
      const data = await res.json();
      if (data.success && data.property) {
        this.propertySubsidy = data.property.subsidizedPub || 0;
        this._renderFbGroups(data.property);
      }
    } catch {
      this.propertySubsidy = 0;
      this._renderFbGroups(null);
    }
  }

  _renderFbGroups(property) {
    const container = document.getElementById("billFbGroups");
    if (!container) return;
    const tenantGroup = property?.tenantFacebookGroup;
    const adminGroup = property?.adminFacebookGroup;
    if (!tenantGroup && !adminGroup) {
      container.style.display = "none";
      return;
    }
    container.style.display = "";
    const tenantMeta = getGroupLinkMeta(tenantGroup);
    container.innerHTML = [
      tenantGroup
        ? `<a href="${escapeHtml(tenantGroup)}" target="_blank" rel="noopener noreferrer" class="btn btn-sm" style="border-color:${tenantMeta.color};color:${tenantMeta.color};"><i class="bi ${tenantMeta.icon} me-1"></i>Tenant Group</a>`
        : "",
      adminGroup
        ? `<a href="${escapeHtml(adminGroup)}"  target="_blank" rel="noopener noreferrer" class="btn btn-sm btn-outline-success"><i class="bi bi-facebook me-1"></i>Admin Group</a>`
        : "",
    ].join("");
  }

  async _loadAllUtilityBillsForChart() {
    if (!this.selectedProperty) return;
    if (this._allUtilityBills.length > 0) {
      this._renderBillTrendChart();
      return;
    }
    try {
      const res = await API.get(
        API_CONFIG.ENDPOINTS.UTILITY_BILLS_BY_PROPERTY(this.selectedProperty),
      );
      const data = await res.json();
      if (data.success) this._allUtilityBills = data.bills || [];
    } catch {
      this._allUtilityBills = [];
    }
    this._renderBillTrendChart();
  }

  _ensureChartContainer() {
    let card = document.getElementById("billTrendChartContainer");
    if (!card) {
      // Insert directly above the bill table/dropzone area; the action
      // toolbar itself lives after billTableContainer, further down.
      const anchor = document.getElementById("billTableContainer");
      if (!anchor) return null;
      card = document.createElement("div");
      card.id = "billTrendChartContainer";
      card.className = "card mb-3 shadow-sm";
      card.innerHTML = `
        <div class="card-header py-2 d-flex align-items-center justify-content-between">
          <h6 class="mb-0">
            <i class="bi bi-bar-chart-line me-2 text-primary"></i>SP Group Bill Trend
          </h6>
          <span id="billTrendSubsidyBadge" class="badge" style="display:none;font-size:0.75rem;"></span>
        </div>
        <div class="card-body py-2" style="position:relative;height:200px;">
          <canvas id="billTrendChart"></canvas>
        </div>
      `;
      anchor.parentNode.insertBefore(card, anchor);
    }
    return card;
  }

  _renderBillTrendChart() {
    if (!this.selectedProperty) return;

    const container = this._ensureChartContainer();
    if (!container) return;

    const sorted = [...this._allUtilityBills].sort((a, b) =>
      a.year !== b.year ? a.year - b.year : a.month - b.month,
    );
    const recent = sorted.slice(-12);

    if (recent.length === 0) {
      container.style.display = "none";
      return;
    }
    container.style.display = "";

    const curYear = this.currentDate.getFullYear();
    const curMonth = this.currentDate.getMonth() + 1;
    const subsidy = this.propertySubsidy;

    const labels = recent.map(
      (b) => `${monthName(b.month - 1, true)} ${b.year}`,
    );
    const amounts = recent.map((b) => b.totalAmount || 0);

    const bgColors = amounts.map((amt, i) => {
      const b = recent[i];
      const isCurrent = b.year === curYear && b.month === curMonth;
      const over = subsidy > 0 && amt > subsidy;
      if (over)
        return isCurrent ? "rgba(220,53,69,0.9)" : "rgba(220,53,69,0.55)";
      return isCurrent ? "rgba(13,110,253,0.9)" : "rgba(13,110,253,0.45)";
    });

    const borderColors = amounts.map((amt, i) => {
      const b = recent[i];
      const isCurrent = b.year === curYear && b.month === curMonth;
      const over = subsidy > 0 && amt > subsidy;
      if (over) return "rgba(220,53,69,1)";
      return isCurrent ? "rgba(13,110,253,1)" : "rgba(13,110,253,0.65)";
    });

    const borderWidths = recent.map((b) =>
      b.year === curYear && b.month === curMonth ? 2.5 : 1,
    );

    const datasets = [
      {
        label: "SP Group Bill",
        data: amounts,
        backgroundColor: bgColors,
        borderColor: borderColors,
        borderWidth: borderWidths,
        borderRadius: 4,
      },
    ];

    if (subsidy > 0) {
      datasets.push({
        label: `Max covered ($${subsidy.toFixed(2)})`,
        data: recent.map(() => subsidy),
        type: "line",
        borderColor: "rgba(220,53,69,0.85)",
        borderWidth: 2,
        borderDash: [6, 4],
        pointRadius: 0,
        fill: false,
        tension: 0,
        order: 0,
      });
    }

    const canvas = document.getElementById("billTrendChart");
    if (!canvas) return;

    if (this._billChart) {
      this._billChart.destroy();
      this._billChart = null;
    }

    this._billChart = new Chart(canvas, {
      type: "bar",
      data: { labels, datasets },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: subsidy > 0, labels: { font: { size: 11 } } },
          tooltip: {
            callbacks: {
              afterLabel: (ctx) => {
                if (subsidy > 0 && ctx.datasetIndex === 0) {
                  const amt = ctx.parsed.y;
                  return amt > subsidy
                    ? `⚠ Exceeds max by $${(amt - subsidy).toFixed(2)}`
                    : `✓ Within max ($${(subsidy - amt).toFixed(2)} under)`;
                }
              },
            },
          },
        },
        scales: {
          y: {
            beginAtZero: true,
            ticks: { callback: (v) => `$${v}`, font: { size: 11 } },
          },
          x: { ticks: { font: { size: 10 } } },
        },
      },
    });

    const badge = document.getElementById("billTrendSubsidyBadge");
    if (badge) {
      if (subsidy > 0) {
        badge.textContent = `Max: $${subsidy.toFixed(2)}`;
        badge.className = "badge bg-danger";
        badge.style.display = "";
      } else {
        badge.style.display = "none";
      }
    }
  }

  bindCheckboxEvents() {
    const selectAllCheckbox = document.getElementById("selectAllTenants");
    if (selectAllCheckbox) {
      selectAllCheckbox.addEventListener("change", (e) =>
        this.toggleSelectAll(e.target.checked),
      );
    }

    const tenantCheckboxes = document.querySelectorAll(".tenant-checkbox");
    tenantCheckboxes.forEach((checkbox) => {
      this._syncTenantRowHighlight(checkbox);
      checkbox.addEventListener("change", (e) => {
        const tenantId = e.target.getAttribute("data-tenant-id");
        if (e.target.checked) {
          this.selectedTenants.add(tenantId);
        } else {
          this.selectedTenants.delete(tenantId);
        }
        this._syncTenantRowHighlight(e.target);
        this.updateSelectionButtons();
      });
    });

    // Move-out "Deduct rent from deposit" switch — remembers the choice for
    // the bill export and flips the cell between its two prerendered views.
    document.querySelectorAll(".deposit-offset-toggle").forEach((input) => {
      input.addEventListener("change", () => {
        this._setDepositOffset(input.dataset.tenantId, input.checked);
        const cell = input.closest(".deposit-cell");
        cell
          ?.querySelector(".deposit-mode-normal")
          ?.classList.toggle("d-none", input.checked);
        cell
          ?.querySelector(".deposit-mode-offset")
          ?.classList.toggle("d-none", !input.checked);
      });
    });

    // Tap/click anywhere on the row to toggle selection — the checkbox alone
    // is a small target that's fiddly on mobile. Clicks on actual controls
    // inside the row (links, buttons, the checkbox itself) still work normally.
    // Styling is applied inline via JS (not a CSS rule) so it can't interact
    // with either grid's layout in any way. ".bill-tenant-row" matches both
    // the generated-bill and dynamic-preview grid rows (both plain <div>s).
    document.querySelectorAll(".bill-tenant-row").forEach((row) => {
      row.style.cursor = "pointer";
      row.addEventListener("mouseenter", () => {
        if (!row.querySelector(".tenant-checkbox")?.checked)
          row.style.background = "rgba(0,0,0,0.03)";
      });
      row.addEventListener("mouseleave", () => {
        if (!row.querySelector(".tenant-checkbox")?.checked)
          row.style.background = "";
      });
      row.addEventListener("click", (e) => {
        if (e.target.closest("input, button, a, label")) return;
        const checkbox = row.querySelector(".tenant-checkbox");
        if (checkbox && !checkbox.disabled) checkbox.click();
      });
    });
  }

  // Highlights a tenant row based on its checkbox's checked state, applied
  // as an inline style directly on the row rather than a CSS rule.
  _syncTenantRowHighlight(checkbox) {
    const row = checkbox.closest(".bill-tenant-row");
    if (row)
      row.style.background = checkbox.checked ? "rgba(13,110,253,0.08)" : "";
  }

  toggleSelectAll(checked) {
    const tenantCheckboxes = document.querySelectorAll(".tenant-checkbox");
    tenantCheckboxes.forEach((checkbox) => {
      checkbox.checked = checked;
      const tenantId = checkbox.getAttribute("data-tenant-id");
      if (checked) {
        this.selectedTenants.add(tenantId);
      } else {
        this.selectedTenants.delete(tenantId);
      }
      this._syncTenantRowHighlight(checkbox);
    });
    this.updateSelectionButtons();
  }

  updateSelectionButtons() {
    const count = this.selectedTenants.size;
    // A button mid-export (see _withBusyButton) stays disabled until it's done.
    const setDisabled = (id, disabled) => {
      const btn = document.getElementById(id);
      if (btn) btn.disabled = disabled || !!btn.dataset.busy;
    };
    setDisabled("bulkDeleteUploadsBtn", count === 0);
    setDisabled("billDownloadSelectedBtn", count === 0);
    setDisabled("billCopySelectedBtn", count === 0);
    // Combining a single tenant is just their normal bill — needs 2+.
    setDisabled("billDownloadCombinedBtn", count < 2);
    this._renderSelectionSummary();
  }

  // Selected tenants' bill totals from whichever table is showing: the
  // generated bill's saved amounts, or the live preview's estimates.
  _selectedTenantTotals() {
    const rows = this.currentBill
      ? (this.currentBill.tenantBills || []).map((tb) => ({
          tenantId: tb.tenantId,
          total: tb.totalAmount,
        }))
      : (this._dynamicPreviewCache?.rows || []).map((r) => ({
          tenantId: r.tenantId,
          total: r.total,
        }));
    const picked = rows.filter((r) => this.selectedTenants.has(r.tenantId));
    return {
      count: picked.length,
      total: sumCents(picked.map((r) => r.total)),
    };
  }

  // "3 selected · $2,150.00" in the toolbar, so the combined amount is
  // visible while picking tenants, before anything is exported.
  _renderSelectionSummary() {
    const el = document.getElementById("billSelectionSummary");
    if (!el) return;
    const { count, total } = this._selectedTenantTotals();
    el.classList.toggle("d-none", count === 0);
    el.innerHTML = count
      ? `<i class="bi bi-check2-square me-1"></i>${escapeHtml(t("selectedCount", { count }))} · <strong class="text-body">${fmtMoney(total)}</strong>`
      : "";
  }

  getStatusBadge(status) {
    const badges = {
      pending: `<span class="badge bg-warning text-dark">${t("statusPending")}</span>`,
      uploaded: `<span class="badge bg-success">${t("statusUploaded")}</span>`,
      verified: `<span class="badge bg-primary">${t("statusVerified")}</span>`,
    };
    return badges[status] || badges["pending"];
  }

  showGenerateBillModal() {
    // Validation: Check if property is selected
    if (!this.selectedProperty) {
      if (typeof showToast !== "undefined") {
        showToast(t("pleaseSelectProperty"), "error");
      } else {
        alert(t("pleaseSelectProperty"));
      }
      return;
    }

    // Utility bills to generate from are picked right here in the modal, so
    // this works both for a first generate and for regenerating an already
    // generated bill against a different set of bills (e.g. add a past
    // month's uncollected PUB top-up, or swap in this month's bill once it
    // arrives). Seeded from the live-preview picker before a bill exists, or
    // from the bills the existing bill was generated against.
    const bills = this._getBillCycleWindow();
    this._generateCycleIds = new Set(
      this.currentBill
        ? this._cycleIdsForExistingBill(bills)
        : this._selectedCycleIds || this._defaultSelectedCycleIds(bills),
    );

    const modalHtml = `
      <div class="modal fade" id="generateBillModal" tabindex="-1">
        <div class="modal-dialog">
          <div class="modal-content">
            <div class="modal-header">
              <h5 class="modal-title">${this.currentBill ? t("regenerateBill") : t("generateBillTitle")}</h5>
              <button type="button" class="btn-close" data-bs-dismiss="modal"></button>
            </div>
            <div class="modal-body">
              <form id="generateBillForm">
                <div class="row g-2 mb-3">
                  <div class="col-6">
                    <label class="form-label">${t("property")}</label>
                    <input type="text" class="form-control" value="${this.selectedProperty || t("noPropertySelected")}" readonly>
                  </div>
                  <div class="col-6">
                    <label class="form-label">${t("monthYear")}</label>
                    <input type="text" class="form-control" value="${monthName(this.currentDate.getMonth())} ${this.currentDate.getFullYear()}" readonly>
                  </div>
                </div>
                <div id="generateCyclesSection" class="mb-3"></div>
                <div class="mb-3">
                  <label for="billingPeriod" class="form-label">${t("billingPeriodLabel")}</label>
                  <input type="text" class="form-control" id="billingPeriod" placeholder="${t("billingPeriodPlaceholder")}">
                </div>
                <div class="mb-3">
                  <label for="totalUtilityFee" class="form-label">${t("totalUtilityFeeToShare")}</label>
                  <div class="input-group">
                    <span class="input-group-text">$</span>
                    <input type="number" class="form-control" id="totalUtilityFee" name="totalUtilityFee" min="0" step="0.01">
                  </div>
                  <div class="form-text" id="totalUtilityFeeHelp"></div>
                </div>
                ${
                  this.currentBill
                    ? `<div class="alert alert-warning py-2 mb-2 small">
                        <i class="bi bi-exclamation-triangle me-1"></i>${t("regenerateWarningInline")}
                      </div>`
                    : ""
                }
                <div class="alert alert-info mb-0">
                  <i class="bi bi-info-circle me-2"></i>
                  <small>${t("generateNoteText")}</small>
                </div>
              </form>
            </div>
            <div class="modal-footer">
              <button type="button" class="btn btn-secondary" data-bs-dismiss="modal">${t("cancel")}</button>
              ${
                this.currentBill
                  ? `<button type="button" class="btn btn-warning" onclick="billManager.generateBill(true)"><i class="bi bi-arrow-repeat me-1"></i>${t("regenerateBill")}</button>`
                  : `<button type="button" class="btn btn-primary" onclick="billManager.generateBill()">${t("generate")}</button>`
              }
            </div>
          </div>
        </div>
      </div>
    `;

    // Remove existing modal
    const existingModal = document.getElementById("generateBillModal");
    if (existingModal) existingModal.remove();

    document.body.insertAdjacentHTML("beforeend", modalHtml);
    this._renderGenerateCycles(bills);

    const modalEl = document.getElementById("generateBillModal");
    modalEl.addEventListener(
      "hidden.bs.modal",
      () => {
        modalEl.remove();
        this._generateCycles = [];
        this._generateCycleIds = null;
      },
      { once: true },
    );
    const modal = new bootstrap.Modal(modalEl);
    modal.show();
  }

  // Bills an already-generated bill was most likely built from: every
  // tracked bill whose own period falls inside the persisted billingPeriod
  // span (a multi-bill generate stores first-start → last-end). Falls back
  // to the usual "overlaps this month" default when nothing matches, e.g.
  // the bill was generated before any SP Group bill was tracked.
  _cycleIdsForExistingBill(bills) {
    const matched = this._cyclesWithinExistingBill(bills);
    if (matched.length) return matched.map((b) => b._id);
    return this._defaultSelectedCycleIds(bills);
  }

  _cyclesWithinExistingBill(bills = this._getBillCycleWindow()) {
    const span = this._parseBillingPeriodSpan(this.currentBill?.billingPeriod);
    if (!span) return [];
    return bills.filter((b) => {
      const { start, end } = this._billPeriodBounds(b);
      return +start >= +span.start && +end <= +span.end;
    });
  }

  _parseBillingPeriodSpan(bp) {
    if (!bp) return null;
    const parts = bp.split(/\s*[-–—]\s*/);
    if (parts.length !== 2) return null;
    const start = new Date(parts[0]);
    const end = new Date(parts[1]);
    if (isNaN(start) || isNaN(end)) return null;
    start.setHours(0, 0, 0, 0);
    end.setHours(0, 0, 0, 0);
    return { start, end };
  }

  // (Re)renders the modal's utility-bill picker and keeps the billing
  // period / total fee fields in sync with what's ticked. With nothing
  // ticked the fields fall back to manual entry (this month's tracked bill
  // prefilled, if any) — the original single-bill behaviour.
  _renderGenerateCycles(bills) {
    const section = document.getElementById("generateCyclesSection");
    if (!section) return;
    const sel = this._generateCycleIds;
    const cycles = bills.filter((b) => sel.has(b._id));
    this._generateCycles = cycles;

    const fmtDate = (v) =>
      v
        ? new Date(v).toLocaleDateString("en-SG", {
            day: "2-digit",
            month: "short",
            year: "numeric",
          })
        : null;
    const cyclesTotal = cycles.reduce((s, b) => s + (b.totalAmount || 0), 0);

    const presetsHtml = this._cyclePresets(bills)
      .map((p) => {
        const disabled = p.disabled || p.ids.length === 0;
        const active =
          !disabled &&
          p.ids.length === sel.size &&
          p.ids.every((id) => sel.has(id));
        return `<button type="button" class="btn btn-sm ${active ? "btn-primary" : "btn-outline-primary"} py-0 gen-cycle-preset" data-preset="${p.key}" ${disabled ? "disabled" : ""} style="font-size:0.75rem;">${p.label}</button>`;
      })
      .join("");

    const listHtml = bills.length
      ? bills
          .map((b) => {
            const { start, end } = this._billPeriodBounds(b);
            const isPast = this._isPastCycle(b);
            return `
          <label class="d-flex align-items-center gap-2 border rounded px-2 py-1 mb-1 ${sel.has(b._id) ? "border-primary bg-primary-subtle" : ""}" style="cursor:pointer;font-size:0.85rem;">
            <input type="checkbox" class="form-check-input mt-0 gen-cycle-cb" data-bill-id="${b._id}" ${sel.has(b._id) ? "checked" : ""}>
            <span class="fw-semibold">${monthName(b.month - 1, true)} ${b.year}</span>
            <span class="badge ${isPast ? "bg-warning text-dark" : "bg-primary"}" style="font-size:0.6rem;">${isPast ? t("cyclePastBadge") : t("cycleCurrentBadge")}</span>
            <span class="text-muted small">${fmtDate(start)} – ${fmtDate(end)}</span>
            <span class="ms-auto fw-bold text-primary">$${(b.totalAmount || 0).toFixed(2)}</span>
          </label>`;
          })
          .join("")
      : `<div class="alert alert-warning py-2 mb-0 small">
          <i class="bi bi-exclamation-triangle me-1"></i>${t("noCyclesFound")}
          <a href="#" class="alert-link ms-1" onclick="event.preventDefault();bootstrap.Modal.getInstance(document.getElementById('generateBillModal'))?.hide();dashboardController.showSection('utility-bills')">${t("addBill")}</a>
        </div>`;

    section.innerHTML = `
      <label class="form-label mb-1"><i class="bi bi-collection text-primary me-1"></i>${t("billCyclesTitle")}</label>
      ${bills.length ? `<div class="d-flex flex-wrap gap-1 mb-2">${presetsHtml}<button type="button" class="btn btn-sm btn-outline-secondary py-0 gen-cycle-preset" data-preset="clear" ${sel.size === 0 ? "disabled" : ""} style="font-size:0.75rem;">${t("cyclePresetClear")}</button></div>` : ""}
      ${listHtml}
      ${
        cycles.length
          ? `<div class="small mt-1">${t("cyclesSelectedSummary", { count: cycles.length, amount: `$${cyclesTotal.toFixed(2)}` })}</div>`
          : bills.length
            ? `<div class="small text-muted mt-1">${t("cyclesNoneSelectedManual")}</div>`
            : ""
      }
    `;

    // Sync the period / fee fields: locked to the ticked bills, or manual.
    const periodEl = document.getElementById("billingPeriod");
    const feeEl = document.getElementById("totalUtilityFee");
    const helpEl = document.getElementById("totalUtilityFeeHelp");
    if (cycles.length) {
      const span = this._cyclesSpan(cycles);
      periodEl.value = `${fmtDate(span.start)} - ${fmtDate(span.end)}`;
      feeEl.value = cyclesTotal.toFixed(2);
      periodEl.readOnly = true;
      feeEl.readOnly = true;
      helpEl.textContent = t("utilityFeeFromCyclesDesc");
    } else {
      // Only reset when coming out of locked mode, so manual edits survive
      // re-renders while nothing is ticked.
      if (feeEl.readOnly || feeEl.value === "") {
        const ub = this.currentUtilityBill;
        periodEl.value =
          ub && (ub.billingPeriodStart || ub.billingPeriodEnd)
            ? `${fmtDate(ub.billingPeriodStart) || "?"} - ${fmtDate(ub.billingPeriodEnd) || "?"}`
            : "";
        feeEl.value = "0";
      }
      periodEl.readOnly = false;
      feeEl.readOnly = false;
      helpEl.textContent = t("utilityFeeDesc");
    }

    section.querySelectorAll(".gen-cycle-cb").forEach((cb) => {
      cb.addEventListener("change", (e) => {
        const id = e.target.getAttribute("data-bill-id");
        if (e.target.checked) sel.add(id);
        else sel.delete(id);
        this._renderGenerateCycles(bills);
      });
    });
    section.querySelectorAll(".gen-cycle-preset").forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.getAttribute("data-preset");
        const preset = this._cyclePresets(bills).find((p) => p.key === key);
        this._generateCycleIds = new Set(preset ? preset.ids : []);
        this._renderGenerateCycles(bills);
      });
    });
  }

  // Earliest start → latest end across the given cycles.
  _cyclesSpan(bills) {
    let start = null;
    let end = null;
    bills.forEach((b) => {
      const bounds = this._billPeriodBounds(b);
      if (!start || +bounds.start < +start) start = bounds.start;
      if (!end || +bounds.end > +end) end = bounds.end;
    });
    return { start, end };
  }

  async generateBill(regenerate = false) {
    try {
      const cycles = this._generateCycles || [];
      const totalUtilityFee =
        parseFloat(document.getElementById("totalUtilityFee").value) || 0;
      const billingPeriod =
        document.getElementById("billingPeriod").value || "";
      const year = this.currentDate.getFullYear();
      const month = this.currentDate.getMonth() + 1;

      if (regenerate) {
        if (!confirm(t("regenerateBillConfirm"))) return;
        const delRes = await API.delete(
          API_CONFIG.ENDPOINTS.BILL_BY_PROPERTY_MONTH(
            this.selectedProperty,
            year,
            month,
          ),
        );
        const delResult = await delRes.json();
        if (!delResult.success) {
          showToast(t("billDeleteFailed") + ": " + delResult.error, "error");
          return;
        }
      }

      const tenantUtilityShares = await this._computeTenantUtilityShares(
        totalUtilityFee,
        billingPeriod,
        year,
        month,
        cycles,
      );

      const formData = new FormData();
      formData.append("propertyId", this.selectedProperty);
      formData.append("year", year);
      formData.append("month", month);
      formData.append("totalUtilityFee", totalUtilityFee);
      formData.append("billingPeriod", billingPeriod);
      formData.append(
        "tenantUtilityShares",
        JSON.stringify(tenantUtilityShares),
      );

      const response = await API.postFormData(
        API_CONFIG.ENDPOINTS.BILL_GENERATE,
        formData,
      );
      const result = await response.json();

      if (result.success) {
        const modal = bootstrap.Modal.getInstance(
          document.getElementById("generateBillModal"),
        );
        if (modal) modal.hide();
        await this.loadBillForCurrentMonth();
        showToast(result.message || t("billGeneratedSuccess"), "success");
      } else {
        showToast(t("billGenerateFailed") + ": " + result.error, "error");
      }
    } catch (error) {
      console.error("Error generating bill:", error);
      showToast(t("billGenerateFailed"), "error");
    }
  }

  // Precomputes each tenant's utility share using the exact same person-day
  // weighted proration as the utility breakdown modal (_calcUtilityBreakdown):
  // nets out the landlord subsidy, excludes personally-subsidized tenants,
  // and prorates by presence days + per-utility-type usage flags. Sent along
  // with the generate request so the persisted bill can't drift from what
  // "Xem chi tiết điện nước" shows — the backend used to reimplement this as
  // a flat totalUtility / tenantCount split, which over-collected because it
  // divided by ALL tenants (not just paying ones) and never applied the
  // landlord subsidy at all.
  //
  // With `cycles` (utility bills ticked in the preview picker), each cycle is
  // prorated over its own billing period / per-type split and the per-tenant
  // results summed — so a past month's uncollected top-up and this month's
  // bill can be billed together on one rent month.
  async _computeTenantUtilityShares(
    totalUtilityFee,
    billingPeriod,
    year,
    month,
    cycles = [],
  ) {
    try {
      const res = await API.get(
        API_CONFIG.ENDPOINTS.PROPERTY_TENANTS(this.selectedProperty),
      );
      const data = await res.json();
      if (!data.success) return {};
      const fullTenants = data.tenants || [];

      const billingMonthStart = new Date(year, month - 1, 1);
      billingMonthStart.setHours(0, 0, 0, 0);
      const billingMonthEnd = new Date(year, month, 0);
      billingMonthEnd.setHours(0, 0, 0, 0);

      // Multi-cycle: eligibility spans all selected cycles (matches the
      // start–end span sent as billingPeriod, which the backend filters on).
      const span = cycles.length ? this._cyclesSpan(cycles) : null;
      const { periodStart, periodEnd, periodDays } = span
        ? {
            periodStart: span.start,
            periodEnd: span.end,
            periodDays: Math.round((span.end - span.start) / 864e5) + 1,
          }
        : this._resolveBillingPeriod(billingPeriod);

      // Mirrors the backend's tenant-eligibility filter for bill generation
      // — the same set of tenants that will actually receive a tenantBills
      // row: either (a) their stay overlaps the rent calendar month (the
      // normal case), or (b) failing that, their stay still overlaps the
      // utility billing period (an SP Group cycle rarely aligned to the rent
      // month) — a tenant who moved out before this rent month started but
      // whose days fall inside that cycle still owes their share of it, even
      // though they won't get a rent/cleaning line this month.
      const eligible = [];
      for (const tenant of fullTenants) {
        const propAssoc = (tenant.properties || []).find(
          (p) =>
            p.propertyId?.toUpperCase() ===
            this.selectedProperty?.toUpperCase(),
        );
        if (!propAssoc || !propAssoc.room) continue;

        const movein = propAssoc.moveinDate
          ? new Date(propAssoc.moveinDate)
          : null;
        const moveout = propAssoc.moveoutDate
          ? new Date(propAssoc.moveoutDate)
          : null;
        movein?.setHours(0, 0, 0, 0);
        moveout?.setHours(0, 0, 0, 0);

        const movedInInTime = !movein || movein <= billingMonthEnd;
        const notMovedOutYet = !moveout || moveout >= billingMonthStart;
        let include = movedInInTime && notMovedOutYet;
        if (!include && periodStart && periodEnd) {
          const s = movein || periodStart;
          const e = moveout || periodEnd;
          include = +e >= +periodStart && +s <= +periodEnd;
        }
        if (!include) continue;

        eligible.push({
          tenantId: tenant._id?.toString().toUpperCase(),
          tenantName: tenant.name,
          room: propAssoc.room,
        });
      }

      const breakdowns = cycles.length
        ? cycles.map((bill) => {
            const { start, end, days } = this._billPeriodBounds(bill);
            return this._calcUtilityBreakdown(
              fullTenants,
              eligible,
              bill.totalAmount || 0,
              this.propertySubsidy,
              start,
              end,
              days,
              bill,
            );
          })
        : [
            this._calcUtilityBreakdown(
              fullTenants,
              eligible,
              totalUtilityFee,
              this.propertySubsidy,
              periodStart,
              periodEnd,
              periodDays,
            ),
          ];

      const shares = {};
      breakdowns.forEach((breakdown) => {
        breakdown.rows.forEach((r) => {
          shares[r.tenantId] = (shares[r.tenantId] || 0) + r.chargedAmount;
        });
      });
      Object.keys(shares).forEach((id) => {
        shares[id] = Math.round(shares[id] * 100) / 100;
      });
      return shares;
    } catch (err) {
      console.error("[BillManagement] tenant utility share calc error:", err);
      return {};
    }
  }

  showUpdateFeesModal() {
    if (!this.currentBill) return;

    const modalHtml = `
      <div class="modal fade" id="updateFeesModal" tabindex="-1">
        <div class="modal-dialog">
          <div class="modal-content">
            <div class="modal-header">
              <h5 class="modal-title">${t("updateFeesTitle")}</h5>
              <button type="button" class="btn-close" data-bs-dismiss="modal"></button>
            </div>
            <div class="modal-body">
              <form id="updateFeesForm">
                <div class="mb-3">
                  <label for="updateUtilityFee" class="form-label">${t("utilityFee")}</label>
                  <input type="number" class="form-control" id="updateUtilityFee" name="utilityFee" min="0" step="0.01" value="${this.currentBill.utilityFee}">
                </div>
                <div class="mb-3">
                  <label for="updateCleaningFee" class="form-label">${t("cleaningFee")}</label>
                  <input type="number" class="form-control" id="updateCleaningFee" name="cleaningFee" min="0" step="0.01" value="${this.currentBill.cleaningFee}">
                </div>
                <div class="alert alert-warning">
                  <i class="bi bi-exclamation-triangle me-2"></i>
                  ${t("updateFeesWarning")}
                </div>
              </form>
            </div>
            <div class="modal-footer">
              <button type="button" class="btn btn-secondary" data-bs-dismiss="modal">${t("cancel")}</button>
              <button type="button" class="btn btn-primary" onclick="billManager.updateFees()">${t("update")}</button>
            </div>
          </div>
        </div>
      </div>
    `;

    const existingModal = document.getElementById("updateFeesModal");
    if (existingModal) existingModal.remove();

    document.body.insertAdjacentHTML("beforeend", modalHtml);

    const modalEl = document.getElementById("updateFeesModal");
    modalEl.addEventListener("hidden.bs.modal", () => modalEl.remove(), {
      once: true,
    });
    const modal = new bootstrap.Modal(modalEl);
    modal.show();
  }

  async updateFees() {
    try {
      const utilityFee =
        parseFloat(document.getElementById("updateUtilityFee").value) || 0;
      const cleaningFee =
        parseFloat(document.getElementById("updateCleaningFee").value) || 0;

      const response = await API.put(
        API_CONFIG.ENDPOINTS.BILL_UPDATE_FEES(
          this.selectedProperty,
          this.currentDate.getFullYear(),
          this.currentDate.getMonth() + 1,
        ),
        { utilityFee, cleaningFee },
      );

      const result = await response.json();

      if (result.success) {
        const modal = bootstrap.Modal.getInstance(
          document.getElementById("updateFeesModal"),
        );
        if (modal) modal.hide();

        await this.loadBillForCurrentMonth();

        showToast(t("feesUpdatedSuccess"), "success");
      } else {
        showToast(t("feesUpdateFailed") + ": " + result.error, "error");
      }
    } catch (error) {
      console.error("Error updating fees:", error);
      showToast(t("feesUpdateFailed"), "error");
    }
  }

  editTenantBill(tenantId) {
    if (!this.currentBill) return;

    const tenantBill = this.currentBill.tenantBills.find(
      (tb) => tb.tenantId === tenantId,
    );
    if (!tenantBill) return;

    const modalHtml = `
      <div class="modal fade" id="editTenantBillModal" tabindex="-1">
        <div class="modal-dialog">
          <div class="modal-content">
            <div class="modal-header">
              <h5 class="modal-title">${t("editBillFor", { name: escapeHtml(tenantBill.tenantName) })}</h5>
              <button type="button" class="btn-close" data-bs-dismiss="modal"></button>
            </div>
            <div class="modal-body">
              <form id="editTenantBillForm">
                <div class="mb-3">
                  <label for="editBaseRental" class="form-label">${t("baseRental")}</label>
                  <input type="number" class="form-control" id="editBaseRental" name="baseRental" min="0" step="0.01" value="${tenantBill.baseRental}">
                </div>
                <div class="mb-3">
                  <label for="editUtilityFee" class="form-label">${t("utilityFee")}</label>
                  <input type="number" class="form-control" id="editUtilityFee" name="utilityFee" min="0" step="0.01" value="${tenantBill.utilityFee}">
                </div>
                <div class="mb-3">
                  <label for="editCleaningFee" class="form-label">${t("cleaningFee")}</label>
                  <input type="number" class="form-control" id="editCleaningFee" name="cleaningFee" min="0" step="0.01" value="${tenantBill.cleaningFee}">
                </div>
                <div class="mb-3">
                  <label for="editAcCleanFee" class="form-label">${t("acCleanFee")}</label>
                  <input type="number" class="form-control" id="editAcCleanFee" name="acCleanFee" min="0" step="0.01" value="${tenantBill.acCleanFee || 0}">
                </div>
              </form>
            </div>
            <div class="modal-footer">
              <button type="button" class="btn btn-secondary" data-bs-dismiss="modal">${t("cancel")}</button>
              <button type="button" class="btn btn-primary" onclick="billManager.saveTenantBill('${tenantId}')">${t("save")}</button>
            </div>
          </div>
        </div>
      </div>
    `;

    const existingModal = document.getElementById("editTenantBillModal");
    if (existingModal) existingModal.remove();

    document.body.insertAdjacentHTML("beforeend", modalHtml);

    const modalEl = document.getElementById("editTenantBillModal");
    modalEl.addEventListener("hidden.bs.modal", () => modalEl.remove(), {
      once: true,
    });
    const modal = new bootstrap.Modal(modalEl);
    modal.show();
  }

  async saveTenantBill(tenantId) {
    try {
      const baseRental =
        parseFloat(document.getElementById("editBaseRental").value) || 0;
      const utilityFee =
        parseFloat(document.getElementById("editUtilityFee").value) || 0;
      const cleaningFee =
        parseFloat(document.getElementById("editCleaningFee").value) || 0;
      const acCleanFee =
        parseFloat(document.getElementById("editAcCleanFee").value) || 0;

      const response = await API.put(
        API_CONFIG.ENDPOINTS.BILL_UPDATE_TENANT(
          this.selectedProperty,
          this.currentDate.getFullYear(),
          this.currentDate.getMonth() + 1,
          tenantId,
        ),
        { baseRental, utilityFee, cleaningFee, acCleanFee },
      );

      const result = await response.json();

      if (result.success) {
        const modal = bootstrap.Modal.getInstance(
          document.getElementById("editTenantBillModal"),
        );
        if (modal) modal.hide();

        await this.loadBillForCurrentMonth();

        showToast(t("tenantBillUpdatedSuccess"), "success");
      } else {
        showToast(t("tenantBillUpdateFailed") + ": " + result.error, "error");
      }
    } catch (error) {
      console.error("Error updating tenant bill:", error);
      showToast(t("tenantBillUpdateFailed"), "error");
    }
  }

  copyUploadLink(link) {
    navigator.clipboard
      .writeText(link)
      .then(() => {
        showToast(t("linkCopied"), "success");
      })
      .catch((err) => {
        console.error("Failed to copy link:", err);
        showToast(t("linkCopyFailed"), "error");
      });
  }

  viewUpload(screenshotUrl) {
    window.open(screenshotUrl, "_blank");
  }

  async resetTenantPayment(tenantId) {
    if (!confirm(t("resetConfirm"))) return;

    try {
      const response = await API.delete(
        API_CONFIG.ENDPOINTS.BILL_DELETE_TENANT_UPLOADS(
          this.selectedProperty,
          this.currentDate.getFullYear(),
          this.currentDate.getMonth() + 1,
          tenantId,
        ),
      );

      const result = await response.json();

      if (result.success) {
        await this.loadBillForCurrentMonth();
        showToast(t("paymentResetSuccess"), "success");
      } else {
        showToast(t("paymentResetFailed") + ": " + result.error, "error");
      }
    } catch (error) {
      console.error("Error resetting payment:", error);
      showToast(t("paymentResetFailed"), "error");
    }
  }

  // Keep old method name for backward compatibility
  async deleteTenantUploads(tenantId) {
    return this.resetTenantPayment(tenantId);
  }

  async bulkDeleteUploads() {
    const count = this.selectedTenants.size;
    if (count === 0) return;

    if (!confirm(t("bulkResetConfirm", { count }))) return;

    try {
      const tenantIds = Array.from(this.selectedTenants);

      const response = await API.delete(
        API_CONFIG.ENDPOINTS.BILL_DELETE_BULK_UPLOADS(
          this.selectedProperty,
          this.currentDate.getFullYear(),
          this.currentDate.getMonth() + 1,
        ),
        {
          body: JSON.stringify({ tenantIds }),
        },
      );

      const result = await response.json();

      if (result.success) {
        this.selectedTenants.clear();
        await this.loadBillForCurrentMonth();
        showToast(
          t("bulkResetSuccess", { count: result.clearedCount }),
          "success",
        );
      } else {
        showToast(t("bulkResetFailed") + ": " + result.error, "error");
      }
    } catch (error) {
      console.error("Error bulk deleting uploads:", error);
      showToast(t("errorDeletingUploads"), "error");
    }
  }

  // ── Per-tenant bill export (download image / copy text) ────────────────
  // Exported content is always Vietnamese regardless of the admin UI language,
  // since these are meant to be sent directly to tenants.

  // Full property record (address, unit, and settlementSgd/settlementVnd bank
  // details) — the cached property list doesn't carry settlement info, so this
  // is fetched dedicated, same as the utility breakdown modal does.
  async _fetchFullProperty() {
    try {
      const res = await API.get(
        API_CONFIG.ENDPOINTS.PROPERTY_BY_ID(this.selectedProperty),
      );
      const data = await res.json();
      return data.success ? data.property : null;
    } catch {
      return null;
    }
  }

  // Latest SGD→VND rate on file, regardless of which month's bill is being
  // viewed — tenants pay in real time, so the VND figure shown/exported
  // should always reflect today's rate rather than whatever was effective
  // back when the bill's billing month started. Returns null on failure/no
  // rate on file so callers simply omit the VND conversion rather than show
  // a stale/wrong figure.
  // Returns both sides: `sell` (tenant pays us in VND) and `buy` (we pay a
  // refund out in VND — the worse side for the tenant). `buy` falls back to
  // `sell` when no buy rate is on file.
  async _fetchExchangeRates() {
    try {
      const res = await API.get(API_CONFIG.ENDPOINTS.EXCHANGE_RATE_CURRENT);
      const data = await res.json().catch(() => null);
      const sell = data?.success ? data?.rate?.rate : null;
      if (!sell) return { sell: null, buy: null };
      return { sell, buy: data.rate.buyRate || sell };
    } catch {
      return { sell: null, buy: null };
    }
  }

  // Bill export works whether or not an official bill has been generated:
  // if one exists, use its persisted (actually-charged) tenantBills; otherwise
  // fall back to the live dynamic preview (already computed while the property/
  // month is selected) so tenants can be selected and exported straight away.
  async _getExportSource() {
    if (this.currentBill) {
      const ctx = await this._computeExportContext();
      return { tenantBills: this.currentBill.tenantBills || [], ctx };
    }

    const preview = this._dynamicPreviewCache;
    const [property, fx] = await Promise.all([
      this._fetchFullProperty(),
      this._fetchExchangeRates(),
    ]);
    const monthLabel = `${this.currentDate.getMonth() + 1}/${this.currentDate.getFullYear()}`;
    const perTenant = {};
    const tenantBills = (preview?.rows || []).map((r) => {
      perTenant[r.tenantId] = {
        tenancyNote: this._buildTenancyNote(
          r.daysStayed,
          preview.daysInMonth,
          r.periods,
        ),
        daysStayed: r.daysStayed,
        daysInMonth: preview.daysInMonth,
        monthlyCleaningFee: r.monthlyCleaningFee,
        cycles: r.cycles,
        isSubsidized: r.isSubsidized,
        avatar: r.avatar,
        isMovingOut: r.isMovingOut,
        depositOffset: this._isDepositOffset(r.tenantId),
        deposit: r.deposit,
        depositRefund: r.depositRefund,
      };
      return {
        tenantId: r.tenantId,
        tenantName: r.tenantName,
        room: r.room,
        baseRental: r.rentAmount,
        monthlyRent: r.monthlyRent,
        utilityFee: r.pubAmount,
        cleaningFee: r.cleaningFee,
        acCleanFee: r.acCleanFee,
        totalAmount: r.total,
      };
    });

    return {
      tenantBills,
      ctx: {
        property,
        monthLabel,
        perTenant,
        exchangeRate: fx.sell,
        exchangeBuyRate: fx.buy,
      },
    };
  }

  // Gathers everything needed to render bill cards/text for the currently
  // selected tenants: property info, a Vietnamese tenancy note (prorated days
  // this month), and a single-cycle utility breakdown matching the official
  // bill's billing period (so subsidised tenants can still be shown what
  // their fair share would have been).
  async _computeExportContext() {
    const year = this.currentDate.getFullYear();
    const monthIdx = this.currentDate.getMonth();
    const daysInMonth = new Date(year, monthIdx + 1, 0).getDate();
    const monthStart = new Date(year, monthIdx, 1);
    monthStart.setHours(0, 0, 0, 0);
    const monthEnd = new Date(year, monthIdx, daysInMonth);
    monthEnd.setHours(0, 0, 0, 0);

    const [property, tenantsRes, fx] = await Promise.all([
      this._fetchFullProperty(),
      API.get(API_CONFIG.ENDPOINTS.PROPERTY_TENANTS(this.selectedProperty)),
      this._fetchExchangeRates(),
    ]);
    const data = await tenantsRes.json();
    const fullTenants = data.success ? data.tenants || [] : [];
    const tenantMap = {};
    fullTenants.forEach((ft) => {
      tenantMap[ft._id?.toString().toUpperCase()] = ft;
    });

    const { periodStart, periodEnd, periodDays } = this._resolveBillingPeriod();
    const grossUtility =
      this.currentUtilityBill?.totalAmount ?? this.currentBill.utilityFee;
    const breakdown = this._calcUtilityBreakdown(
      fullTenants,
      this.currentBill.tenantBills || [],
      grossUtility,
      this.propertySubsidy,
      periodStart || monthStart,
      periodEnd || monthEnd,
      periodDays || daysInMonth,
    );
    const rowByTenant = {};
    breakdown.rows.forEach((r) => {
      rowByTenant[r.tenantId] = r;
    });

    const cycleLabel = `${monthName(monthIdx, true)} ${year}`;
    const cyclePeriod = this.currentBill.billingPeriod || `${daysInMonth} ngày`;

    // A bill generated from several SP Group bills (or a past one) only
    // persists their combined start–end span, so rebuild the per-bill lines
    // from the tracked bills inside that span — same split the generate
    // used — letting the exported card list each month separately.
    const fmtCycleDate = (d) =>
      d.toLocaleDateString("en-SG", { day: "2-digit", month: "2-digit" });
    const matchedCycles = this._cyclesWithinExistingBill();
    let cyclesByTenant = null;
    if (
      matchedCycles.length > 1 ||
      matchedCycles.some((b) => this._isPastCycle(b))
    ) {
      cyclesByTenant = {};
      matchedCycles.forEach((bill) => {
        const { start, end, days } = this._billPeriodBounds(bill);
        const bd = this._calcUtilityBreakdown(
          fullTenants,
          this.currentBill.tenantBills || [],
          bill.totalAmount || 0,
          this.propertySubsidy,
          start,
          end,
          days,
          bill,
        );
        const isPast = this._isPastCycle(bill);
        bd.rows.forEach((r) => {
          if (!cyclesByTenant[r.tenantId]) cyclesByTenant[r.tenantId] = [];
          cyclesByTenant[r.tenantId].push({
            label: `${monthName(bill.month - 1, true)} ${bill.year}`,
            isPast,
            period: `${fmtCycleDate(start)}–${fmtCycleDate(end)}, ${days} ngày`,
            share: r.utilityShare,
            charged: r.chargedAmount,
            isSubsidized: r.isSubsidized,
            note: r.note || "",
            presentDays: r.presentDays,
            periodDays: r.tenantPeriodDays,
            awayPeriods: r.awayPeriods || [],
          });
        });
      });
    }

    const perTenant = {};
    (this.currentBill.tenantBills || []).forEach((tb) => {
      const full = tenantMap[tb.tenantId];
      const propAssoc = full?.properties?.find(
        (p) =>
          p.propertyId?.toUpperCase() === this.selectedProperty?.toUpperCase(),
      );
      let tenancyNote = `Ở trọn tháng (${daysInMonth} ngày)`;
      let daysStayed = daysInMonth;
      if (propAssoc) {
        const info = this._computeProratedRent(
          propAssoc,
          full?.rent,
          monthStart,
          monthEnd,
          daysInMonth,
        );
        daysStayed = info.daysStayed;
        tenancyNote = this._buildTenancyNote(
          info.daysStayed,
          daysInMonth,
          info.periods,
        );
      }
      const row = rowByTenant[tb.tenantId];
      const isSubsidized = row ? row.isSubsidized : tb.utilityFee === 0;
      const { deposit, isMovingOut } = this._depositRefundInfo(
        full,
        propAssoc,
        monthStart,
        monthEnd,
      );
      perTenant[tb.tenantId] = {
        tenancyNote,
        daysStayed,
        daysInMonth,
        monthlyCleaningFee: full?.cleaningFee || 0,
        isSubsidized,
        cycles: cyclesByTenant?.[tb.tenantId] || [
          {
            label: cycleLabel,
            period: cyclePeriod,
            share: row ? row.utilityShare : tb.utilityFee,
            charged: tb.utilityFee,
            isSubsidized,
            // Move-in/move-out (or leave-plan) note for this specific utility
            // cycle — distinct from tenancyNote above, since the SP Group
            // cycle rarely lines up with the rent calendar month.
            note: row?.note || "",
            presentDays: row?.presentDays,
            periodDays: row?.tenantPeriodDays,
            awayPeriods: row?.awayPeriods || [],
          },
        ],
        avatar: full?.avatar || null,
        isMovingOut,
        depositOffset: this._isDepositOffset(tb.tenantId),
        deposit,
        depositRefund: this._computeDepositRefund(
          isMovingOut,
          deposit,
          tb.baseRental,
        ),
      };
    });

    return {
      property,
      monthLabel: `${monthIdx + 1}/${year}`,
      perTenant,
      exchangeRate: fx.sell,
      exchangeBuyRate: fx.buy,
    };
  }

  // Renders the payment/settlement block shared by the card and clipboard text.
  // Returns null when the property has no bank details on file.
  _billSettlementBlocks(property) {
    const sgd = property?.settlementSgd;
    const vnd = property?.settlementVnd;
    if (!sgd?.bankName && !vnd?.bankName) return null;
    return { sgd, vnd };
  }

  static get PAST_CYCLE_NOTE_VI() {
    return "Bao gồm tiền điện nước kỳ trước chưa thu";
  }

  // Normal move-out bill: the deposit isn't used for this month's charges.
  static get DEPOSIT_AFTER_MOVEOUT_NOTE_VI() {
    return "Tiền cọc sẽ được quyết toán sau khi trả phòng và kiểm tra phòng.";
  }

  static get BILL_FOOTER_NOTE_VI() {
    return "Sau khi chuyển khoản xong, vui lòng chụp màn hình ảnh xác nhận chuyển khoản và gửi lại để chủ nhà xác nhận. Cảm ơn bạn!";
  }

  // App's own house logo mark (matches the sidebar brand icon), inlined as
  // SVG in black rather than the bi-house-door-fill webfont glyph, since
  // icon fonts don't rasterize reliably through html2canvas.
  static get BILL_LOGO_SVG() {
    return `
      <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 16 16" fill="#1a1a1a">
        <path d="M6.5 14.5v-3.505c0-.245.25-.495.5-.495h2c.25 0 .5.25.5.5v3.5a.5.5 0 0 0 .5.5h4a.5.5 0 0 0 .5-.5v-7a.5.5 0 0 0-.146-.354L13 5.793V2.5a.5.5 0 0 0-.5-.5h-1a.5.5 0 0 0-.5.5v1.293L8.354 1.146a.5.5 0 0 0-.708 0l-6 6A.5.5 0 0 0 1.5 7.5v7a.5.5 0 0 0 .5.5h4a.5.5 0 0 0 .5-.5"/>
      </svg>`;
  }

  // Card header: logo, "Hóa đơn tháng M/YYYY" and the property line.
  // `extraHtml` sits under that row (the combined card's group label).
  _billCardHeaderHtml(ctx, extraHtml = "") {
    const propLine = ctx.property
      ? [ctx.property.unit, ctx.property.address].filter(Boolean).join(", ")
      : "";
    return `
        <div style="padding:20px 24px 16px;border-bottom:1px solid #f1f3f5;">
          <div style="display:flex;align-items:center;gap:9px;">
            ${BillManagementComponent.BILL_LOGO_SVG}
            <div style="min-width:0;">
              <div style="font-size:11px;letter-spacing:0.6px;color:#868e96;text-transform:uppercase;font-weight:700;">Hóa đơn tháng ${ctx.monthLabel}</div>
              ${propLine ? `<div style="font-size:13px;color:#495057;font-weight:600;margin-top:1px;">${escapeHtml(propLine)}</div>` : ""}
            </div>
          </div>${extraHtml}
        </div>`;
  }

  // The tenant's leave plans inside one utility cycle, clipped to it:
  // { away: "Vắng nhà 10/10–15/10 (6 ngày)", charged: "chỉ tính 25/31 ngày" }.
  // Utilities are split by present days, so this is what explains a
  // smaller-than-usual share. Null when they weren't away during the cycle.
  _awayNoteVi(cycle) {
    const periods = cycle?.awayPeriods || [];
    if (periods.length === 0) return null;
    const fmtD = (d) =>
      d.toLocaleDateString("en-SG", { day: "2-digit", month: "2-digit" });
    const ranges = periods
      .map((p) =>
        +p.start === +p.end ? fmtD(p.start) : `${fmtD(p.start)}–${fmtD(p.end)}`,
      )
      .join(", ");
    const awayDays = periods.reduce((s, p) => s + p.days, 0);
    let charged = "";
    if (cycle.presentDays === 0) charged = "không tính điện nước kỳ này";
    else if (cycle.presentDays != null && cycle.periodDays != null)
      charged = `chỉ tính ${cycle.presentDays}/${cycle.periodDays} ngày`;
    return { away: `Vắng nhà ${ranges} (${awayDays} ngày)`, charged };
  }

  _awayNoteTextVi(cycle) {
    const a = this._awayNoteVi(cycle);
    return a ? [a.away, a.charged].filter(Boolean).join(" · ") : "";
  }

  // Fee lines — rent, utilities, cleaning, AC clean — shared by the
  // single-tenant card and each tenant's block in the combined card.
  // `dense` tightens the rows (several tenants stack in one image) and puts
  // each row's divider above it rather than below, so a block doesn't end
  // on a stray rule.
  _billLineItemsHtml(tenantBill, info, { fmt, dense = false }) {
    const cycles = info.cycles || [];
    const totalRawShare = cycles.reduce((s, c) => s + (c.share || 0), 0);
    const pad = dense ? 8 : 11;
    const fs = dense ? 13 : 14;
    const divider = `${dense ? "border-top" : "border-bottom"}:1px solid #f1f3f5;`;

    // Icon + label as a single inline-flex unit so the emoji and text sit on
    // the same baseline regardless of row content — avoids the icon nudging
    // the label (and therefore the value column) out of alignment.
    const labelIcon = (icon, text) => `
      <span style="display:inline-flex;align-items:center;gap:6px;">
        <span style="font-size:15px;line-height:1;">${icon}</span>${text}
      </span>`;

    const row = (label, value, opts = {}) => `
      <div style="display:flex;align-items:center;justify-content:space-between;padding:${pad}px 0;${opts.noBorder ? "" : divider}">
        <span style="color:#495057;font-size:${fs}px;">${label}</span>
        <span style="font-weight:600;font-size:${fs}px;color:${opts.color || "#1a1a1a"};">${value}</span>
      </div>`;

    // Move-in/move-out note for a cycle whose SP Group dates don't line up
    // with the rent month — spelled out so a tenant sees why their share
    // isn't a plain equal split (e.g. they only moved in mid-cycle).
    const cycleNoteHtml = (c) =>
      c.note
        ? `
        <div style="margin-top:2px;padding-left:10px;font-size:11px;color:#adb5bd;font-style:italic;">${escapeHtml(c.note)}</div>`
        : "";

    // Away dates within the cycle (see _awayNoteVi). Not italic like the
    // note above — the dates are the detail a tenant will check. The icon
    // sits in its own column so a wrapped line lines up under the text, and
    // the "chỉ tính X/Y ngày" part never splits across lines.
    const cycleAwayHtml = (c) => {
      const a = this._awayNoteVi(c);
      if (!a) return "";
      const charged = a.charged
        ? ` · <span style="white-space:nowrap;">${escapeHtml(a.charged)}</span>`
        : "";
      return `
        <div style="display:flex;gap:5px;margin-top:3px;padding-left:10px;font-size:12px;line-height:1.45;color:#868e96;">
          <span style="flex:0 0 auto;">🧳</span><span>${escapeHtml(a.away)}${charged}</span>
        </div>`;
    };

    // A past cycle (uncollected PUB top-up caught up this month) is always
    // listed by its month label, even alone, so the tenant can tell it's not
    // this month's usage.
    const hasPastCycle = cycles.some((c) => c.isPast);
    const cycleLines =
      cycles.length > 1 || hasPastCycle
        ? cycles
            .map(
              (c) => `
        <div style="display:flex;justify-content:space-between;margin-top:5px;padding-left:10px;font-size:12px;color:#868e96;">
          <span>Kỳ ${escapeHtml(c.label)} (${escapeHtml(c.period)})</span>
          <span style="${c.isSubsidized ? "text-decoration:line-through;" : ""}">${fmt(c.share)}</span>
        </div>${cycleNoteHtml(c)}${cycleAwayHtml(c)}`,
            )
            .join("")
        : cycles[0]?.period
          ? `
        <div style="margin-top:5px;padding-left:10px;font-size:12px;color:#868e96;">Kỳ ${escapeHtml(cycles[0].period)}</div>${cycleNoteHtml(cycles[0])}${cycleAwayHtml(cycles[0])}`
          : "";

    const utilitySection = `
      <div style="padding:${pad}px 0;${divider}">
        <div style="display:flex;align-items:center;justify-content:space-between;">
          <span style="color:#495057;font-size:${fs}px;">${labelIcon("⚡", "Tiền điện nước")}</span>
          <span style="font-weight:600;font-size:${fs}px;color:${info.isSubsidized ? "#2b8a3e" : "#1a1a1a"};">${fmt(tenantBill.utilityFee)}</span>
        </div>
        ${cycleLines}
        ${hasPastCycle && !info.isSubsidized ? `<div style="margin-top:5px;padding-left:10px;font-size:12px;color:#e67700;font-style:italic;">${BillManagementComponent.PAST_CYCLE_NOTE_VI}</div>` : ""}
        ${info.isSubsidized ? `<div style="margin-top:5px;padding-left:10px;font-size:12px;color:#2b8a3e;font-style:italic;">Được hỗ trợ 100% — tiết kiệm ${fmt(totalRawShare)}</div>` : ""}
      </div>`;

    // "27/30 ngày × $X/tháng" — the same day-count × monthly-rate math behind
    // any prorated line (rent, cleaning), spelled out so a tenant can see
    // exactly why a partial-month charge is less than the usual full rate,
    // without having to do the division themselves.
    const isPartialMonth =
      info.daysStayed != null &&
      info.daysInMonth != null &&
      info.daysStayed < info.daysInMonth;
    const proratedFormula = (monthlyAmt) =>
      isPartialMonth
        ? `<div style="margin-top:5px;padding-left:10px;font-size:12px;color:#868e96;">${info.daysStayed}/${info.daysInMonth} ngày × ${fmt(monthlyAmt)}/tháng</div>`
        : "";

    // Shows the room's full whole-month rate under the actual charge
    // whenever they differ — i.e. the tenant was only present part of the
    // month, so it's clear the lower figure isn't the room's normal rent.
    const isProratedRent =
      tenantBill.monthlyRent > 0 &&
      Math.abs(tenantBill.baseRental - tenantBill.monthlyRent) > 0.005;
    const rentSection = `
      <div style="padding:${pad}px 0;${divider}">
        <div style="display:flex;align-items:center;justify-content:space-between;">
          <span style="color:#495057;font-size:${fs}px;">Tiền thuê phòng</span>
          <span style="font-weight:600;font-size:${fs}px;color:#1a1a1a;">${fmt(tenantBill.baseRental)}</span>
        </div>
        ${isProratedRent ? proratedFormula(tenantBill.monthlyRent) : ""}
      </div>`;

    const cleaningSection = tenantBill.cleaningFee
      ? `<div style="padding:${pad}px 0;${divider}">
          <div style="display:flex;align-items:center;justify-content:space-between;">
            <span style="color:#495057;font-size:${fs}px;">${labelIcon("🧹", "Tiền vệ sinh")}</span>
            <span style="font-weight:600;font-size:${fs}px;color:#1a1a1a;">${fmt(tenantBill.cleaningFee)}</span>
          </div>
          ${proratedFormula(info.monthlyCleaningFee || tenantBill.cleaningFee)}
        </div>`
      : "";

    const acCleanSection = tenantBill.acCleanFee
      ? row(labelIcon("❄️", "Phí vệ sinh máy lạnh"), fmt(tenantBill.acCleanFee))
      : "";

    return `
          ${rentSection}
          ${utilitySection}
          ${cleaningSection}
          ${acCleanSection}`;
  }

  // Security-deposit settlement — only shown for a tenant's actual move-out
  // month. Rendered as its own callout block (not another line in the fee
  // list) since it's money flowing the other way: back to the tenant,
  // netted against their last partial month's rent, rather than another
  // charge added to the total they owe. A normal move-out bill (the
  // "Deduct rent from deposit" switch off) gets just a one-line note that
  // the deposit is settled after the move-out check.
  _billDepositCalloutHtml(tenantBill, info, { fmt, dense = false, ctx = null }) {
    if (!info.isMovingOut) return "";
    if (!info.depositOffset) {
      return `
      <div style="${dense ? "margin:6px 0 8px;padding:8px 12px;" : "margin-top:14px;padding:10px 14px;"}background:#f8f9fa;border-radius:10px;font-size:12px;color:#868e96;line-height:1.5;">
        🔑 ${BillManagementComponent.DEPOSIT_AFTER_MOVEOUT_NOTE_VI}
      </div>`;
    }
    if (info.deposit == null) {
      return `
      <div style="${dense ? "margin:6px 0 8px;padding:10px 12px;" : "margin-top:14px;padding:12px 16px;"}background:#fff9db;border-radius:10px;font-size:12px;color:#846200;line-height:1.5;">
        ${t("depositMissingNote")}
      </div>`;
    }
    const isShortfall = info.depositRefund < 0;
    const label = isShortfall
      ? t("depositShortfallLabel")
      : t("depositRefundLabel");
    const amount = fmt(Math.abs(info.depositRefund));
    const bg = isShortfall ? "#fff5f5" : "#ebfbee";
    const fg = isShortfall ? "#c92a2a" : "#2b8a3e";
    // A refund paid out in VND uses the BUY SGD rate (worse for the tenant
    // than the sell rate they pay rent at).
    // Shown at the same size as the SGD refund so it isn't overlooked.
    const vndRefund = this._vndRefund(info.depositRefund, ctx);
    const amountSize = dense ? 16 : 20;
    return `
      <div style="${dense ? "margin:6px 0 8px;padding:10px 12px;" : "margin-top:14px;padding:14px 16px;"}background:${bg};border-radius:10px;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;">
          <span style="font-size:13px;font-weight:700;color:${fg};">💰 ${label}</span>
          <span style="font-size:${amountSize}px;font-weight:800;color:${fg};white-space:nowrap;">${amount}</span>
        </div>
        <div style="margin-top:4px;font-size:11px;color:#868e96;">${t("depositRefundFormula", { deposit: fmt(info.deposit), rent: fmt(tenantBill.baseRental) })}</div>
        ${
          vndRefund
            ? `<div style="display:flex;justify-content:space-between;align-items:center;gap:10px;margin-top:8px;padding-top:8px;border-top:1px dashed rgba(0,0,0,0.12);">
          <div style="min-width:0;">
            <div style="font-size:13px;font-weight:700;color:${fg};">Hoặc hoàn bằng VND</div>
            <div style="font-size:11px;color:#868e96;">${escapeHtml(vndRefund.rateLabel)}</div>
          </div>
          <span style="font-size:${amountSize}px;font-weight:800;color:${fg};white-space:nowrap;">${vndRefund.amount.toLocaleString("vi-VN")} VND</span>
        </div>`
            : ""
        }
      </div>`;
  }

  // "Hoàn bằng VND: 23.517.000 VND (tỷ giá mua 1 SGD = 20.100 VND)" for a
  // positive SGD refund, using the BUY SGD rate. Null when nothing is owed
  // back or there's no rate on file.
  _vndRefund(refundSgd, ctx) {
    const buy = ctx?.exchangeBuyRate || ctx?.exchangeRate;
    if (!buy || !(refundSgd > 0)) return null;
    return {
      amount: Math.round(refundSgd * buy),
      rateLabel: `tỷ giá mua 1 SGD = ${Number(buy).toLocaleString("vi-VN")} VND`,
    };
  }

  _vndRefundLine(refundSgd, ctx) {
    const r = this._vndRefund(refundSgd, ctx);
    if (!r) return null;
    return `HOẶC HOÀN BẰNG VND: ${r.amount.toLocaleString("vi-VN")} VND (${r.rateLabel})`;
  }

  // Deliberately understated — bank details are reference info, not the
  // headline of the bill, so this sits small and muted below the total.
  // The VND amount itself is not repeated here: it sits in the total block
  // at the same size as the SGD total (see _billTotalHtml). Empty when the
  // property has no bank details on file.
  _billPaymentSectionHtml(ctx, totalAmount) {
    const settlement = this._billSettlementBlocks(ctx.property);
    if (!settlement) return "";
    const settlementLine = (label, s, extra = "") => `
      <div style="margin-top:3px;">
        <span style="color:#adb5bd;">${label}</span> ·
        ${[s.bankName, s.accountNumber, s.accountHolderName].filter(Boolean).map(escapeHtml).join(" · ")}
        ${extra}
      </div>`;
    // SGD and VND accounts sit side by side (2 columns in 1 row) rather than
    // stacked, so a card with both on file doesn't grow taller than it needs
    // to — each column shrinks to fit, wrapping its bank-detail line if the
    // card is narrow.
    return `
      <div style="background:#f8f9fa;padding:12px 24px;border-top:1px solid #f1f3f5;">
        <div style="font-size:10px;letter-spacing:0.5px;color:#adb5bd;text-transform:uppercase;font-weight:600;margin-bottom:4px;">Thông tin thanh toán</div>
        <div style="display:flex;gap:14px;font-size:12px;color:#868e96;line-height:1.5;">
          ${settlement.sgd?.bankName ? `<div style="flex:1;min-width:0;">${settlementLine("SGD", settlement.sgd)}</div>` : ""}
          ${settlement.vnd?.bankName ? `<div style="flex:1;min-width:0;">${settlementLine("VND", settlement.vnd)}</div>` : ""}
        </div>
      </div>`;
  }

  // VND figure for a bill total. Tenant pays us (total > 0) → SELL SGD rate;
  // we owe them money back (total < 0) → BUY SGD rate, the worse side for
  // them. Null when there's no rate or nothing to transfer.
  _vndSettlement(ctx, totalAmount) {
    if (!totalAmount) return null;
    if (totalAmount > 0) {
      if (!ctx.exchangeRate) return null;
      return {
        label: "Số tiền cần chuyển",
        totalLabel: "Hoặc trả VND",
        amount: Math.round(totalAmount * ctx.exchangeRate),
        rateLabel: `1 SGD ≈ ${Number(ctx.exchangeRate).toLocaleString("vi-VN")} VND`,
      };
    }
    const buy = ctx.exchangeBuyRate || ctx.exchangeRate;
    if (!buy) return null;
    return {
      label: "Số tiền hoàn lại",
      totalLabel: "Hoặc hoàn VND",
      amount: Math.round(Math.abs(totalAmount) * buy),
      rateLabel: `tỷ giá mua 1 SGD = ${Number(buy).toLocaleString("vi-VN")} VND`,
    };
  }

  // "Tổng cộng" block: the SGD total and, when a rate is on file, the VND
  // equivalent right under it at the SAME size and weight — tenants can pay
  // either one, and a small VND line used to get overlooked. The rate sits
  // in small grey text under the VND label.
  _billTotalHtml(ctx, total, { fmt, marginTop = 14, subLabel = "" } = {}) {
    const vnd = this._vndSettlement(ctx, total);
    const labelStyle =
      "font-size:13px;font-weight:700;color:#868e96;text-transform:uppercase;letter-spacing:0.6px;";
    const amountStyle =
      "font-size:28px;font-weight:800;color:#1a1a1a;white-space:nowrap;";
    const row = (label, sub, amount, extra = "") => `
            <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;${extra}">
              <div style="min-width:0;">
                <div style="${labelStyle}">${label}</div>
                ${sub ? `<div style="font-size:12px;color:#adb5bd;margin-top:2px;">${sub}</div>` : ""}
              </div>
              <span style="${amountStyle}">${amount}</span>
            </div>`;
    return `
          <div style="margin-top:${marginTop}px;padding-top:16px;padding-bottom:4px;border-top:3px solid #1a1a1a;">
            ${row("Tổng cộng", escapeHtml(subLabel), fmt(total))}
            ${vnd ? row(escapeHtml(vnd.totalLabel), escapeHtml(vnd.rateLabel), `${vnd.amount.toLocaleString("vi-VN")} VND`, "margin-top:10px;padding-top:10px;border-top:1px dashed #dee2e6;") : ""}
          </div>`;
  }

  _billCardFooterHtml() {
    return `
        <div style="padding:16px 24px 20px;">
          <div style="font-size:12px;color:#868e96;line-height:1.5;">📸 ${BillManagementComponent.BILL_FOOTER_NOTE_VI}</div>
        </div>`;
  }

  // Clean, mobile-first bill card (white background, modeled on a standard
  // invoice layout), fully in Vietnamese. Rendered off-screen and rasterized
  // via html2canvas.
  _buildBillCardHtml(tenantBill, ctx) {
    const info = ctx.perTenant[tenantBill.tenantId] || {};
    const fmt = (v) => `$${(v || 0).toFixed(2)}`;
    const roomLabel = tenantBill.room
      ? getRoomTypeDisplayName(tenantBill.room)
      : "—";

    return `
      <div style="width:380px;font-family:'Segoe UI',Arial,sans-serif;background:#ffffff;border-radius:18px;overflow:hidden;box-shadow:0 4px 20px rgba(0,0,0,0.10);border:1px solid #e9ecef;">
        ${this._billCardHeaderHtml(ctx)}

        <div style="padding:18px 24px 0;display:flex;align-items:flex-start;gap:12px;">
          ${this._avatarHtml(tenantBill.tenantName, info.avatar, 44, 17)}
          <div style="min-width:0;">
            <div style="font-size:21px;font-weight:700;color:#1a1a1a;line-height:1.3;">${escapeHtml(tenantBill.tenantName)}</div>
            <div style="font-size:13px;color:#495057;margin-top:4px;">Phòng: ${escapeHtml(roomLabel)}</div>
            <div style="font-size:13px;color:#868e96;margin-top:2px;">${escapeHtml(info.tenancyNote || "")}</div>
          </div>
        </div>

        <div style="padding:16px 24px 0;">
          ${this._billLineItemsHtml(tenantBill, info, { fmt })}
          ${this._billTotalHtml(ctx, tenantBill.totalAmount, { fmt })}
          ${this._billDepositCalloutHtml(tenantBill, info, { fmt, ctx })}
        </div>

        ${this._billPaymentSectionHtml(ctx, tenantBill.totalAmount)}
        ${this._billCardFooterHtml()}
      </div>`;
  }

  // One bill image for several tenants — a couple sharing a room, or one
  // person paying for a group — so a single transfer settles all of them.
  // Each tenant keeps their own block (the same fee lines as their own card,
  // with their subtotal); then a per-person recap and the grand total the
  // payer transfers, with the VND figure computed on that grand total.
  // Subtotals are rounded to cents before summing, so the grand total always
  // equals the amounts printed above it.
  _buildCombinedBillCardHtml(tenantBills, ctx) {
    const fmt = fmtMoney;
    const count = tenantBills.length;
    const subtotals = tenantBills.map((tb) => roundCents(tb.totalAmount));
    const grandTotal = sumCents(subtotals);

    const groupLabel = `
          <div style="display:inline-block;margin-top:10px;padding:3px 10px;border-radius:999px;background:#e7f5ff;color:#1971c2;font-size:12px;font-weight:600;">👥 Hóa đơn chung · ${count} người thuê</div>`;

    const tenantBlocks = tenantBills
      .map((tb, i) => {
        const info = ctx.perTenant[tb.tenantId] || {};
        const roomLabel = tb.room ? getRoomTypeDisplayName(tb.room) : "—";
        return `
          <div style="border:1px solid #e9ecef;border-radius:12px;padding:12px 14px 4px;">
            <div style="display:flex;align-items:center;gap:10px;padding-bottom:8px;">
              <div style="flex:0 0 36px;">${this._avatarHtml(tb.tenantName, info.avatar, 36, 14)}</div>
              <div style="flex:1;min-width:0;">
                <div style="font-size:16px;font-weight:700;color:#1a1a1a;line-height:1.3;">${escapeHtml(tb.tenantName)}</div>
                <div style="font-size:12px;color:#495057;margin-top:2px;">Phòng: ${escapeHtml(roomLabel)}</div>
                ${info.tenancyNote ? `<div style="font-size:12px;color:#868e96;margin-top:1px;">${escapeHtml(info.tenancyNote)}</div>` : ""}
              </div>
              <div style="font-size:16px;font-weight:800;color:#1a1a1a;white-space:nowrap;">${fmt(subtotals[i])}</div>
            </div>
            ${this._billLineItemsHtml(tb, info, { fmt, dense: true })}
            ${this._billDepositCalloutHtml(tb, info, { fmt, dense: true, ctx })}
          </div>`;
      })
      .join("");

    // Who owes what, right above the total — lets the payer collect each
    // person's share without scrolling back through the blocks.
    const recapRows = tenantBills
      .map(
        (tb, i) => `
          <div style="display:flex;justify-content:space-between;align-items:baseline;gap:12px;padding:3px 0;font-size:13px;">
            <span style="color:#495057;min-width:0;">${escapeHtml(tb.tenantName)}</span>
            <span style="color:#1a1a1a;font-weight:600;white-space:nowrap;">${fmt(subtotals[i])}</span>
          </div>`,
      )
      .join("");

    return `
      <div style="width:400px;font-family:'Segoe UI',Arial,sans-serif;background:#ffffff;border-radius:18px;overflow:hidden;box-shadow:0 4px 20px rgba(0,0,0,0.10);border:1px solid #e9ecef;">
        ${this._billCardHeaderHtml(ctx, groupLabel)}

        <div style="padding:16px 24px 0;display:flex;flex-direction:column;gap:12px;">
          ${tenantBlocks}
        </div>

        <div style="padding:18px 24px 0;">
          ${recapRows}
          ${this._billTotalHtml(ctx, grandTotal, { fmt, marginTop: 10, subLabel: `${count} người thuê` })}
        </div>

        ${this._billPaymentSectionHtml(ctx, grandTotal)}
        ${this._billCardFooterHtml()}
      </div>`;
  }

  // Plain-text equivalent of the bill card, for clipboard copy.
  _buildBillBreakdownTextVi(tenantBill, ctx) {
    const info = ctx.perTenant[tenantBill.tenantId] || {};
    const cycles = info.cycles || [];
    const fmt = (v) => `$${(v || 0).toFixed(2)}`;
    const propLine = ctx.property
      ? [ctx.property.unit, ctx.property.address].filter(Boolean).join(", ")
      : "";
    const roomLabel = tenantBill.room
      ? getRoomTypeDisplayName(tenantBill.room)
      : "—";
    const totalRawShare = cycles.reduce((s, c) => s + (c.share || 0), 0);

    // Same "days × monthly rate" math as the bill card image, spelled out
    // in text so a partial-month charge is self-explanatory here too.
    const isPartialMonth =
      info.daysStayed != null &&
      info.daysInMonth != null &&
      info.daysStayed < info.daysInMonth;
    const proratedFormula = (monthlyAmt) =>
      isPartialMonth
        ? `  ${info.daysStayed}/${info.daysInMonth} ngày × ${fmt(monthlyAmt)}/tháng`
        : null;

    const lines = [
      `HÓA ĐƠN THÁNG ${ctx.monthLabel}`,
      propLine,
      "",
      `Người thuê: ${tenantBill.tenantName}`,
      `Phòng: ${roomLabel}`,
      `Thời gian ở: ${info.tenancyNote || ""}`,
      "",
      `Tiền thuê phòng: ${fmt(tenantBill.baseRental)}`,
    ];
    if (
      tenantBill.monthlyRent > 0 &&
      Math.abs(tenantBill.baseRental - tenantBill.monthlyRent) > 0.005
    ) {
      const line = proratedFormula(tenantBill.monthlyRent);
      lines.push(
        line || `  Giá thuê trọn tháng: ${fmt(tenantBill.monthlyRent)}`,
      );
    }
    lines.push(`Tiền điện nước: ${fmt(tenantBill.utilityFee)}`);
    const hasPastCycle = cycles.some((c) => c.isPast);
    if (cycles.length > 1 || hasPastCycle) {
      cycles.forEach((c) => {
        lines.push(`  Kỳ ${c.label} (${c.period}): ${fmt(c.share)}`);
        if (c.note) lines.push(`    ${c.note}`);
        const away = this._awayNoteTextVi(c);
        if (away) lines.push(`    ${away}`);
      });
    } else if (cycles[0]?.period) {
      lines.push(`  Kỳ ${cycles[0].period}`);
      if (cycles[0].note) lines.push(`    ${cycles[0].note}`);
      const away = this._awayNoteTextVi(cycles[0]);
      if (away) lines.push(`    ${away}`);
    }
    if (hasPastCycle && !info.isSubsidized)
      lines.push(`  (${BillManagementComponent.PAST_CYCLE_NOTE_VI})`);
    if (info.isSubsidized)
      lines.push(`  (Được hỗ trợ 100% — tiết kiệm ${fmt(totalRawShare)})`);
    if (tenantBill.cleaningFee) {
      lines.push(`Tiền vệ sinh: ${fmt(tenantBill.cleaningFee)}`);
      const feeLine = proratedFormula(
        info.monthlyCleaningFee || tenantBill.cleaningFee,
      );
      if (feeLine) lines.push(feeLine);
    }
    if (tenantBill.acCleanFee)
      lines.push(`Phí vệ sinh máy lạnh: ${fmt(tenantBill.acCleanFee)}`);
    lines.push("", `TỔNG CỘNG: ${fmt(tenantBill.totalAmount)}`);
    const vndTotal = this._vndSettlement(ctx, tenantBill.totalAmount);
    if (vndTotal)
      lines.push(
        `${vndTotal.totalLabel.toUpperCase()}: ${vndTotal.amount.toLocaleString("vi-VN")} VND (${vndTotal.rateLabel})`,
      );

    if (info.isMovingOut && !info.depositOffset) {
      lines.push(
        "",
        `🔑 ${BillManagementComponent.DEPOSIT_AFTER_MOVEOUT_NOTE_VI}`,
      );
    } else if (info.isMovingOut) {
      if (info.deposit == null) {
        lines.push("", t("depositMissingNote"));
      } else {
        const isShortfall = info.depositRefund < 0;
        const label = isShortfall
          ? t("depositShortfallLabel")
          : t("depositRefundLabel");
        lines.push(
          "",
          `${label.toUpperCase()}: ${fmt(Math.abs(info.depositRefund))}`,
          `  (${t("depositRefundFormula", { deposit: fmt(info.deposit), rent: fmt(tenantBill.baseRental) })})`,
        );
        const vndRefund = this._vndRefundLine(info.depositRefund, ctx);
        if (vndRefund) lines.push(`  ${vndRefund}`);
      }
    }

    const settlement = this._billSettlementBlocks(ctx.property);
    if (settlement) {
      lines.push("", "THÔNG TIN THANH TOÁN");
      const fmtSettlement = (label, s) =>
        `${label}: ${[s.bankName, s.accountNumber, s.accountHolderName].filter(Boolean).join(" - ")}`;
      if (settlement.sgd?.bankName)
        lines.push(fmtSettlement("SGD", settlement.sgd));
      if (settlement.vnd?.bankName)
        lines.push(fmtSettlement("VND", settlement.vnd));
    }

    lines.push("", `📸 ${BillManagementComponent.BILL_FOOTER_NOTE_VI}`);

    return lines.filter((l) => l !== undefined).join("\n");
  }

  // Builds the download filename for a tenant's exported bill image, e.g.
  // "#08-144 - 56 Havelock Rd S161056 - Ho_Van_Trung - 8-2026.png". Leads
  // with the property's unit/address (not the room) so files sort/identify
  // by property when an admin has many downloads across properties mixed
  // together, with the tenant name kept to avoid collisions within a batch.
  // A combined bill joins names with "+" ("A+B"); past 3 names the rest are
  // counted ("A+B+C+2_more") so a big group doesn't make the name unwieldy.
  _billFileName(tenantBills, ctx) {
    const MAX_NAMES = 3;
    const sanitize = (s) =>
      (s || "")
        .normalize("NFC")
        .replace(/[\\/:*?"<>|]/g, "")
        .trim();
    const unitAddr = ctx.property
      ? [ctx.property.unit, ctx.property.address]
          .filter(Boolean)
          .map(sanitize)
          .join(" - ")
      : "";
    const names = tenantBills.map((tb) =>
      sanitize(tb.tenantName || tb.tenantId)
        .replace(/[^\p{L}\p{N} _-]/gu, "")
        .replace(/\s+/g, "_"),
    );
    const safeNames =
      names.length > MAX_NAMES
        ? `${names.slice(0, MAX_NAMES).join("+")}+${names.length - MAX_NAMES}_more`
        : names.join("+");
    const monthLabel = ctx.monthLabel.replace("/", "-");
    return `${unitAddr ? `#${unitAddr} - ` : ""}${safeNames} - ${monthLabel}.png`;
  }

  // Rasterizes a card's HTML off-screen into a PNG blob via html2canvas.
  async _renderCardToBlob(cardHtml) {
    if (typeof html2canvas === "undefined")
      throw new Error(t("html2canvasNotLoaded"));
    const holder = document.createElement("div");
    holder.style.position = "fixed";
    holder.style.top = "-10000px";
    holder.style.left = "0";
    holder.style.zIndex = "-1";
    // Padding gives the card's drop shadow room to render — html2canvas
    // captures exactly the target element's own box, so shadow bleed beyond
    // it would otherwise get clipped off.
    holder.style.padding = "40px";
    holder.style.background = "#ffffff";
    holder.style.display = "inline-block";
    holder.innerHTML = cardHtml;
    document.body.appendChild(holder);
    try {
      const canvas = await html2canvas(holder, {
        scale: 2,
        backgroundColor: "#ffffff",
        useCORS: true,
      });
      return await new Promise((resolve, reject) => {
        canvas.toBlob(
          (b) => (b ? resolve(b) : reject(new Error("toBlob failed"))),
          "image/png",
        );
      });
    } finally {
      holder.remove();
    }
  }

  // Inlines an avatar as a data: URI before rendering — a remote <img>
  // (even crossorigin="anonymous") still taints the canvas on export
  // whenever its actual source lacks CORS headers. Null → initials fallback.
  async _exportAvatar(avatar) {
    if (!avatar || avatar.startsWith("data:")) return avatar || null;
    const optimized =
      typeof ImageUtils !== "undefined"
        ? ImageUtils.getOptimizedImageUrl(avatar, "small")
        : avatar;
    return this._avatarDataUri(optimized);
  }

  // Starts copying a PNG to the clipboard right away, while the click still
  // counts as a user gesture (Safari rejects clipboard writes made after a
  // long await). The image is handed over later via resolve(blob).
  // Returns null when the browser can't copy images.
  _startClipboardImageCopy() {
    if (typeof ClipboardItem === "undefined" || !navigator.clipboard?.write)
      return null;
    let resolve, reject;
    const blobPromise = new Promise((res, rej) => {
      resolve = res;
      reject = rej;
    });
    blobPromise.catch(() => {}); // a failed render is reported elsewhere
    const done = navigator.clipboard
      .write([new ClipboardItem({ "image/png": blobPromise })])
      .then(() => true)
      .catch((err) => {
        console.warn("[BillManagement] bill image clipboard copy failed:", err);
        return false;
      });
    return { resolve, reject, done };
  }

  _triggerDownload(blob, fileName) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  // Shows a spinner on a toolbar button while `task` runs. The button is
  // flagged busy so updateSelectionButtons() can't re-enable it mid-export,
  // and a second click/hotkey press while busy is ignored.
  async _withBusyButton(btnId, task) {
    const btn = document.getElementById(btnId);
    if (btn?.dataset.busy) return;
    const originalHtml = btn ? btn.innerHTML : null;
    if (btn) {
      btn.dataset.busy = "1";
      // Lock in the current rendered width before swapping to a bare spinner,
      // otherwise the shorter content shrinks the button and shifts the rest
      // of the toolbar.
      btn.style.width = `${btn.getBoundingClientRect().width}px`;
      btn.disabled = true;
      btn.innerHTML = '<span class="spinner-border spinner-border-sm"></span>';
    }
    try {
      await task();
    } finally {
      if (btn) {
        delete btn.dataset.busy;
        btn.innerHTML = originalHtml;
        btn.style.width = "";
      }
      this.updateSelectionButtons();
    }
  }

  // Keeps roommates (same room) next to each other, in each room's
  // first-seen order — the same grouping as the generated bill table.
  _groupByRoom(tenantBills) {
    const groups = new Map();
    tenantBills.forEach((tb) => {
      const key = tb.room || "";
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(tb);
    });
    return [...groups.values()].flat();
  }

  async downloadSelectedBills() {
    if (this.selectedTenants.size === 0) return;

    await this._withBusyButton("billDownloadSelectedBtn", async () => {
      // The clipboard holds one image, so only copy when one bill is picked.
      const clip =
        this.selectedTenants.size === 1 ? this._startClipboardImageCopy() : null;
      try {
        const { tenantBills, ctx } = await this._getExportSource();
        const targets = tenantBills.filter((tb) =>
          this.selectedTenants.has(tb.tenantId),
        );

        // Rendering each tenant's card (avatar fetch + html2canvas) is fully
        // independent of the others, so do it all in parallel rather than one
        // at a time. Only the actual browser download trigger (a.click()) is
        // kept sequential-with-a-small-stagger afterwards, since firing many
        // downloads in the same tick can get blocked by the browser as a
        // "site is trying to download multiple files" popup.
        const renderResults = await Promise.allSettled(
          targets.map(async (tb) => {
            const info = ctx.perTenant[tb.tenantId];
            const avatar = await this._exportAvatar(info?.avatar);
            // Build the card from a per-tenant ctx copy so concurrent renders
            // never share/clobber each other's resolved avatar.
            const tenantCtx = {
              ...ctx,
              perTenant: {
                ...ctx.perTenant,
                [tb.tenantId]: { ...info, avatar },
              },
            };

            const cardHtml = this._buildBillCardHtml(tb, tenantCtx);
            const blob = await this._renderCardToBlob(cardHtml);
            const fileName = this._billFileName([tb], ctx);
            return { tb, blob, fileName };
          }),
        );

        let succeeded = 0;
        for (let i = 0; i < renderResults.length; i++) {
          const result = renderResults[i];
          if (result.status === "rejected") {
            console.error(
              `[BillManagement] failed to render bill for ${targets[i].tenantName}:`,
              result.reason,
            );
            continue;
          }

          const { blob, fileName } = result.value;
          this._triggerDownload(blob, fileName);
          clip?.resolve(blob);
          succeeded++;

          if (i < renderResults.length - 1)
            await new Promise((r) => setTimeout(r, 250));
        }

        if (succeeded === 0) clip?.reject(new Error("no bill rendered"));
        const copied = clip ? await clip.done : false;

        if (succeeded === targets.length) {
          showToast(
            t("billDownloadSuccess", { count: succeeded }) +
              (copied ? t("billImageCopiedSuffix") : ""),
            "success",
          );
        } else if (succeeded > 0) {
          showToast(
            t("billDownloadPartial", { succeeded, total: targets.length }),
            "warning",
          );
        } else {
          showToast(t("billDownloadFailed"), "error");
        }
      } catch (err) {
        clip?.reject(err);
        console.error("[BillManagement] download bills error:", err);
        showToast(t("billDownloadFailed"), "error");
      }
    });
  }

  // ONE bill image covering every selected tenant, ending in their grand
  // total — for when one person pays for several (roommates, a couple, a
  // group renting more than one room). See _buildCombinedBillCardHtml.
  async downloadCombinedBill() {
    if (this.selectedTenants.size < 2) {
      // Only reachable via the hotkey — the button is disabled below 2.
      showToast(t("billCombinedNeedTwo"), "info");
      return;
    }

    await this._withBusyButton("billDownloadCombinedBtn", async () => {
      const clip = this._startClipboardImageCopy();
      try {
        const { tenantBills, ctx } = await this._getExportSource();
        const targets = this._groupByRoom(
          tenantBills.filter((tb) => this.selectedTenants.has(tb.tenantId)),
        );
        if (targets.length === 0) throw new Error("no selected tenant found");

        // A broken avatar just falls back to initials — it shouldn't fail
        // the whole combined bill.
        const avatars = await Promise.all(
          targets.map((tb) =>
            this._exportAvatar(ctx.perTenant[tb.tenantId]?.avatar).catch(
              () => null,
            ),
          ),
        );
        const perTenant = { ...ctx.perTenant };
        targets.forEach((tb, i) => {
          perTenant[tb.tenantId] = {
            ...perTenant[tb.tenantId],
            avatar: avatars[i],
          };
        });

        const cardHtml = this._buildCombinedBillCardHtml(targets, {
          ...ctx,
          perTenant,
        });
        const blob = await this._renderCardToBlob(cardHtml);
        this._triggerDownload(blob, this._billFileName(targets, ctx));
        clip?.resolve(blob);
        const copied = clip ? await clip.done : false;

        const total = sumCents(targets.map((tb) => tb.totalAmount));
        showToast(
          t("billCombinedDownloadSuccess", {
            count: targets.length,
            amount: fmtMoney(total),
          }) + (copied ? t("billImageCopiedSuffix") : ""),
          "success",
        );
      } catch (err) {
        clip?.reject(err);
        console.error("[BillManagement] combined bill download error:", err);
        showToast(t("billCombinedDownloadFailed"), "error");
      }
    });
  }

  async copySelectedBillBreakdown() {
    if (this.selectedTenants.size === 0) return;

    try {
      const { tenantBills, ctx } = await this._getExportSource();
      const targets = tenantBills.filter((tb) =>
        this.selectedTenants.has(tb.tenantId),
      );
      const text = targets
        .map((tb) => this._buildBillBreakdownTextVi(tb, ctx))
        .join("\n\n" + "─".repeat(28) + "\n\n");

      await navigator.clipboard.writeText(text);
      showToast(t("billCopySuccess", { count: targets.length }), "success");
    } catch (err) {
      console.error("[BillManagement] copy breakdown error:", err);
      showToast(t("billCopyFailed"), "error");
    }
  }

  // ── Utility Breakdown ────────────────────────────────────────────────────

  async showUtilityBreakdownModal() {
    if (!this.currentBill) return;

    // Show modal immediately with loading state
    this._renderBreakdownModal(`
      <div class="text-center py-5">
        <span class="spinner-border text-primary mb-3"></span>
        <p class="text-muted">${t("loadingTenantData")}</p>
      </div>`);

    try {
      // Resolve billing period dates
      const { periodStart, periodEnd, periodDays } =
        this._resolveBillingPeriod();

      // Fetch tenant data, property info, and exchange rate in parallel
      const [tenantRes, propRes, fx] = await Promise.all([
        API.get(API_CONFIG.ENDPOINTS.PROPERTY_TENANTS(this.selectedProperty)),
        API.get(API_CONFIG.ENDPOINTS.PROPERTY_BY_ID(this.selectedProperty)),
        this._fetchExchangeRates(),
      ]);
      // Utility breakdown is money tenants pay us → sell SGD rate
      const exchangeRate = fx.sell;
      const data = await tenantRes.json();
      const propData = await propRes.json();
      if (!data.success)
        throw new Error(data.error || "Failed to load tenants");

      const landlordSubsidy = propData.property?.subsidizedPub || 0;
      const grossUtility =
        this.currentUtilityBill?.totalAmount ?? this.currentBill.utilityFee;

      const breakdown = this._calcUtilityBreakdown(
        data.tenants || [],
        this.currentBill.tenantBills || [],
        grossUtility,
        landlordSubsidy,
        periodStart,
        periodEnd,
        periodDays,
      );

      this._renderBreakdownModal(
        this._buildBreakdownHtml(
          breakdown,
          periodStart,
          periodEnd,
          periodDays,
          propData.property,
          exchangeRate,
        ),
      );
    } catch (err) {
      this._renderBreakdownModal(`
        <div class="alert alert-danger m-3">
          <i class="bi bi-x-circle me-2"></i>${escapeHtml(err.message)}
        </div>`);
    }
  }

  _resolveBillingPeriod(billingPeriodOverride) {
    // Priority 1: utility bill tracker dates
    const ub = this.currentUtilityBill;
    if (ub?.billingPeriodStart && ub?.billingPeriodEnd) {
      const s = new Date(ub.billingPeriodStart);
      s.setHours(0, 0, 0, 0);
      const e = new Date(ub.billingPeriodEnd);
      e.setHours(0, 0, 0, 0);
      const d = Math.round((e - s) / 864e5) + 1;
      return { periodStart: s, periodEnd: e, periodDays: d };
    }
    // Priority 2: parse billingPeriod string e.g. "03 Mar 2026 - 02 Apr 2026"
    // (an explicit override — e.g. the Generate Bill form field, read before the
    // bill exists — takes precedence over the persisted currentBill's value)
    const bp = billingPeriodOverride ?? this.currentBill?.billingPeriod;
    if (bp) {
      const parts = bp.split(/\s*[-–—]\s*/);
      if (parts.length === 2) {
        const s = new Date(parts[0]);
        s.setHours(0, 0, 0, 0);
        const e = new Date(parts[1]);
        e.setHours(0, 0, 0, 0);
        if (!isNaN(s) && !isNaN(e)) {
          const d = Math.round((e - s) / 864e5) + 1;
          return { periodStart: s, periodEnd: e, periodDays: d };
        }
      }
    }
    return { periodStart: null, periodEnd: null, periodDays: null };
  }

  // `utilityBill` supplies the electricity/water/gas split for the cycle
  // being calculated — defaults to this month's tracked bill, but a past
  // cycle (multi-cycle preview / generate) must pass its own bill, otherwise
  // it'd be split using a different month's per-type proportions.
  _calcUtilityBreakdown(
    fullTenants,
    tenantBills,
    grossUtility,
    landlordSubsidy,
    periodStart,
    periodEnd,
    periodDays,
    utilityBill = this.currentUtilityBill,
  ) {
    const netUtility = Math.max(0, grossUtility - landlordSubsidy);
    // Build lookup: _id (uppercased) → full tenant object
    // tenantBills[].tenantId is stored uppercase (Bill schema uppercase:true),
    // but t._id.toString() returns lowercase hex — so we must normalise to the same case.
    const tenantMap = {};
    fullTenants.forEach((t) => {
      tenantMap[t._id?.toString().toUpperCase()] = t;
    });

    // Split gross utility into per-type amounts if the SP Group bill has breakdowns.
    // Falls back to treating everything as a single pool when no split is available.
    const ub = utilityBill;
    const hasTypeBreakdown =
      ub &&
      (ub.electricityAmount ||
        ub.waterAmount ||
        ub.gasAmount ||
        ub.refuseAmount ||
        ub.otherAmount);
    // Net-scale each component proportionally so they still sum to netUtility
    const grossElec = hasTypeBreakdown ? ub.electricityAmount || 0 : 0;
    const grossWater = hasTypeBreakdown ? ub.waterAmount || 0 : 0;
    const grossGas = hasTypeBreakdown
      ? (ub.gasAmount || 0) + (ub.refuseAmount || 0) + (ub.otherAmount || 0)
      : 0;
    const grossTyped = grossElec + grossWater + grossGas;
    const scaleFactor =
      grossTyped > 0 && hasTypeBreakdown ? netUtility / grossTyped : 1;
    const netElec = hasTypeBreakdown ? grossElec * scaleFactor : 0;
    const netWater = hasTypeBreakdown ? grossWater * scaleFactor : 0;
    const netGas = hasTypeBreakdown ? grossGas * scaleFactor : 0;
    // Any residual (rounding) stays in the untyped pool
    const netUntyped = hasTypeBreakdown
      ? Math.max(0, netUtility - netElec - netWater - netGas)
      : netUtility;

    const msDay = 864e5;

    const daysOverlap = (s1, e1, s2, e2) => {
      const os = Math.max(+s1, +s2);
      const oe = Math.min(+e1, +e2);
      if (oe < os) return 0;
      return Math.round((oe - os) / msDay) + 1;
    };

    // Leave plans overlapping the tenant's stay [start, end], each clipped to
    // it. `days` is what gets excluded from their present days; `periods`
    // keeps the dates so exported bills can show exactly which days weren't
    // charged.
    const awayWithin = (start, end, leavePlans) => {
      const periods = [];
      for (const lp of leavePlans || []) {
        const lpS = new Date(lp.startDate);
        lpS.setHours(0, 0, 0, 0);
        const lpE = new Date(lp.endDate);
        lpE.setHours(0, 0, 0, 0);
        const days = daysOverlap(start, end, lpS, lpE);
        if (days > 0) {
          periods.push({
            start: new Date(Math.max(+start, +lpS)),
            end: new Date(Math.min(+end, +lpE)),
            days,
          });
        }
      }
      periods.sort((a, b) => a.start - b.start);
      return { days: periods.reduce((s, p) => s + p.days, 0), periods };
    };

    const rows = tenantBills
      .filter((tb) => tb.room)
      .map((tb) => {
        const full = tenantMap[tb.tenantId];

        // Determine subsidized: prefer full tenant flag, fall back to $0 fee
        const isSubsidized = full?.isUtilitySubsidized ?? tb.utilityFee === 0;

        let tenantPeriodDays = periodDays; // days within billing period
        let awayDays = 0;
        let awayPeriods = [];
        let clampStart = periodStart;
        let clampEnd = periodEnd;
        let note = "";

        if (full && periodStart && periodEnd) {
          const propAssoc = full.properties?.find(
            (p) =>
              p.propertyId?.toUpperCase() ===
              this.selectedProperty?.toUpperCase(),
          );

          if (!propAssoc) {
            // Tenant is in the bill but has no property association record in their profile
            // (data may be stale or property ID format differs) — include with full period days
            tenantPeriodDays = periodDays;
          } else {
            // Clamp tenant's stay (movein–moveout) to billing period
            const movein = propAssoc.moveinDate
              ? new Date(propAssoc.moveinDate)
              : periodStart;
            const moveout = propAssoc.moveoutDate
              ? new Date(propAssoc.moveoutDate)
              : periodEnd;
            movein.setHours(0, 0, 0, 0);
            moveout.setHours(0, 0, 0, 0);

            clampStart = new Date(Math.max(+movein, +periodStart));
            clampEnd = new Date(Math.min(+moveout, +periodEnd));

            if (+clampEnd < +clampStart) {
              tenantPeriodDays = 0;
              note = t("notInPropertyPeriod");
            } else {
              tenantPeriodDays =
                Math.round((+clampEnd - +clampStart) / msDay) + 1;

              // Mid-period move-in note
              if (+movein > +periodStart) {
                const d = Math.round((+movein - +periodStart) / msDay);
                const moveinLabel = movein.toLocaleDateString("en-SG", {
                  day: "2-digit",
                  month: "short",
                  year: "numeric",
                });
                note = t("movedInLate", { days: d, date: moveinLabel });
              }
              // Mid-period move-out note
              if (+moveout < +periodEnd) {
                const d = Math.round((+periodEnd - +moveout) / msDay);
                note += (note ? "; " : "") + t("movedOutEarly", { days: d });
              }
            }

            // Sum away-day leave plans overlapping [clampStart, clampEnd]
            if (tenantPeriodDays > 0) {
              ({ days: awayDays, periods: awayPeriods } = awayWithin(
                clampStart,
                clampEnd,
                propAssoc.leavePlans,
              ));
            }
          }
        } else if (!periodStart) {
          // No billing period → equal division, use full period
          tenantPeriodDays = 1; // relative weight: all same
          note = t("equalDivision");
        }

        const presentDays = Math.max(0, tenantPeriodDays - awayDays);

        return {
          tenantId: tb.tenantId,
          tenantName: tb.tenantName,
          room: tb.room,
          isSubsidized,
          usesElectricity: full?.usesElectricity ?? true,
          usesWater: full?.usesWater ?? true,
          usesGas: full?.usesGas ?? true,
          tenantPeriodDays,
          awayDays,
          awayPeriods,
          presentDays,
          note,
          utilityShare: 0,
          chargedAmount: 0,
        };
      });

    // Supplement with tenants who were in the property during the billing period
    // but moved out before the bill was generated (absent from tenantBills entirely).
    if (periodStart && periodEnd) {
      const billedIds = new Set(rows.map((r) => r.tenantId));
      for (const ft of fullTenants) {
        const ftId = ft._id?.toString().toUpperCase();
        if (!ftId || billedIds.has(ftId)) continue;
        const propAssoc = ft.properties?.find(
          (p) =>
            p.propertyId?.toUpperCase() ===
            this.selectedProperty?.toUpperCase(),
        );
        if (!propAssoc) continue;
        const room = propAssoc.roomType || propAssoc.room || null;
        if (!room) continue;
        const movein = propAssoc.moveinDate
          ? new Date(propAssoc.moveinDate)
          : periodStart;
        const moveout = propAssoc.moveoutDate
          ? new Date(propAssoc.moveoutDate)
          : periodEnd;
        movein.setHours(0, 0, 0, 0);
        moveout.setHours(0, 0, 0, 0);
        const cs = new Date(Math.max(+movein, +periodStart));
        const ce = new Date(Math.min(+moveout, +periodEnd));
        if (+ce < +cs) continue; // no overlap with billing period
        const tpd = Math.round((+ce - +cs) / msDay) + 1;
        const away = awayWithin(cs, ce, propAssoc.leavePlans);
        const presentDays = Math.max(0, tpd - away.days);
        let note = t("movedOutNoBill");
        if (+movein > +periodStart) {
          const d = Math.round((+movein - +periodStart) / msDay);
          const moveinLabel = movein.toLocaleDateString("en-SG", {
            day: "2-digit",
            month: "short",
            year: "numeric",
          });
          note = t("movedInLate", { days: d, date: moveinLabel }) + "; " + note;
        }
        rows.push({
          tenantId: ftId,
          tenantName: ft.name || ft.fullName || ft.email || ftId,
          room,
          isSubsidized: ft.isUtilitySubsidized ?? false,
          usesElectricity: ft.usesElectricity ?? true,
          usesWater: ft.usesWater ?? true,
          usesGas: ft.usesGas ?? true,
          tenantPeriodDays: tpd,
          awayDays: away.days,
          awayPeriods: away.periods,
          presentDays,
          note,
          utilityShare: 0,
          chargedAmount: 0,
          notBilled: true,
        });
      }
    }

    // Per-type person-day totals (only among eligible tenants for each type).
    // When no type breakdown is available, everything goes into the untyped pool.
    const totalPD = rows.reduce((s, r) => s + r.presentDays, 0);
    const totalPD_elec = hasTypeBreakdown
      ? rows
          .filter((r) => r.usesElectricity)
          .reduce((s, r) => s + r.presentDays, 0)
      : 0;
    const totalPD_water = hasTypeBreakdown
      ? rows.filter((r) => r.usesWater).reduce((s, r) => s + r.presentDays, 0)
      : 0;
    const totalPD_gas = hasTypeBreakdown
      ? rows.filter((r) => r.usesGas).reduce((s, r) => s + r.presentDays, 0)
      : 0;

    // Overall rate used for the "per day" label in the UI (untyped total / total days)
    const ratePerDay = totalPD > 0 ? netUtility / totalPD : 0;

    rows.forEach((row) => {
      const pd = row.presentDays;
      const shareElec =
        hasTypeBreakdown && row.usesElectricity && totalPD_elec > 0
          ? netElec * (pd / totalPD_elec)
          : 0;
      const shareWater =
        hasTypeBreakdown && row.usesWater && totalPD_water > 0
          ? netWater * (pd / totalPD_water)
          : 0;
      const shareGas =
        hasTypeBreakdown && row.usesGas && totalPD_gas > 0
          ? netGas * (pd / totalPD_gas)
          : 0;
      // Untyped pool (either no breakdown, or residual rounding): divide equally among all tenants
      const shareUntyped = totalPD > 0 ? netUntyped * (pd / totalPD) : 0;
      row.utilityShare = shareElec + shareWater + shareGas + shareUntyped;
      // Store per-type breakdown for display
      row._shareElec = shareElec;
      row._shareWater = shareWater;
      row._shareGas = shareGas;
      // notBilled tenants: show their calculated share but don't count as charged (bill not issued)
      row.chargedAmount =
        row.isSubsidized || row.notBilled ? 0 : row.utilityShare;
    });

    const totalPersonDays = totalPD;
    const totalCharged = rows.reduce((s, r) => s + r.chargedAmount, 0);
    const businessAbsorbs = rows
      .filter((r) => r.isSubsidized)
      .reduce((s, r) => s + r.utilityShare, 0);
    const notBilledAbsorbs = rows
      .filter((r) => r.notBilled && !r.isSubsidized)
      .reduce((s, r) => s + r.utilityShare, 0);

    return {
      rows,
      totalPersonDays,
      ratePerDay,
      totalCharged,
      businessAbsorbs,
      notBilledAbsorbs,
      grossUtility,
      landlordSubsidy,
      netUtility,
      hasTypeBreakdown,
      netElec,
      netWater,
      netGas,
      netUntyped,
    };
  }

  _buildBreakdownHtml(
    bd,
    periodStart,
    periodEnd,
    periodDays,
    propInfo,
    exchangeRate,
  ) {
    const {
      rows,
      totalPersonDays,
      ratePerDay,
      totalCharged,
      businessAbsorbs,
      notBilledAbsorbs,
      grossUtility,
      landlordSubsidy,
      netUtility,
      hasTypeBreakdown,
      netElec,
      netWater,
      netGas,
    } = bd;
    const fmtDate = (v) =>
      v
        ? new Date(v).toLocaleDateString("en-SG", {
            day: "2-digit",
            month: "short",
            year: "numeric",
          })
        : "—";
    const fmtAmt = (v) => `$${v.toFixed(2)}`;

    const year = this.currentDate.getFullYear();
    const month = this.currentDate.getMonth();
    const periodLabel =
      periodStart && periodEnd
        ? `${fmtDate(periodStart)} – ${fmtDate(periodEnd)} (${periodDays} ${t("days")})`
        : t("billingPeriodNotSet");

    const noPeriod = !periodStart;

    // Sort rows so tenants sharing the same room appear together
    const sortedRows = [...rows].sort((a, b) =>
      (a.room || "").localeCompare(b.room || ""),
    );

    // The dates behind a card's "(31d − 6d)" away count, one entry per leave
    // plan clipped to the billing period: "Away 10 Oct – 15 Oct (6d)".
    const fmtDayMonth = (d) =>
      d.toLocaleDateString("en-SG", { day: "2-digit", month: "short" });
    const awayDatesHtml = (r) => {
      if (!r.awayPeriods?.length) return "";
      const dates = r.awayPeriods
        .map((p) =>
          +p.start === +p.end
            ? `${fmtDayMonth(p.start)} (1d)`
            : `${fmtDayMonth(p.start)} – ${fmtDayMonth(p.end)} (${p.days}d)`,
        )
        .join(", ");
      return `<div style="text-align:right;font-size:0.78rem;color:#dc3545;margin-top:1px;">🧳 ${escapeHtml(t("awayDates", { dates }))}</div>`;
    };

    // Per-tenant "cards" laid out 2-per-row (not a wide multi-column table)
    // — this exact markup is what gets rasterised into the exported/
    // clipboard image, an admin-facing summary of every tenant at once, so
    // fitting 2 side by side keeps the image from growing needlessly tall
    // with a long tenant list. Unlike a rigid table, each card still reflows
    // independently (flex-basis, not a fixed column width), so a card with
    // a longer note or an extra badge just grows taller without squeezing
    // its neighbour's text down to fit.
    const cardsHtml = sortedRows
      .map((r, i) => {
        const shareTypeLines = hasTypeBreakdown
          ? [
              r.usesElectricity && r._shareElec > 0.005
                ? `⚡ ${fmtAmt(r._shareElec)}`
                : null,
              r.usesWater && r._shareWater > 0.005
                ? `💧 ${fmtAmt(r._shareWater)}`
                : null,
              r.usesGas && r._shareGas > 0.005
                ? `🔥 ${fmtAmt(r._shareGas)}`
                : null,
            ].filter(Boolean)
          : [];
        const subsidyBadge = r.isSubsidized
          ? `<span style="background:#fff3cd;color:#856404;border-radius:5px;padding:2px 7px;font-size:0.75rem;font-weight:600;">${t("subsidisedBadge")}</span>`
          : "";
        const notBilledBadge = r.notBilled
          ? `<span style="background:#f8d7da;color:#842029;border-radius:5px;padding:2px 7px;font-size:0.75rem;font-weight:600;">${t("notBilledBadge")}</span>`
          : "";
        const chargedStyle = r.isSubsidized
          ? "color:#6c757d;text-decoration:line-through;"
          : r.notBilled
            ? "color:#6c757d;font-style:italic;"
            : "color:#0d6efd;";
        const chargedAmt = r.notBilled ? r.utilityShare : r.chargedAmount;

        return `
        <div style="flex:1 1 calc(50% - 5px);min-width:230px;box-sizing:border-box;border:1px solid #dee2e6;border-radius:10px;padding:12px 14px;background:${r.notBilled ? "#f8f9fa" : "#fff"};${r.notBilled ? "opacity:0.85;" : ""}">
          <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;">
            <div style="font-weight:700;font-size:1rem;">${i + 1}. ${escapeHtml(r.tenantName)}</div>
            ${this._roomTypeBadgeHtml(r.room)}
          </div>
          ${r.note ? `<div style="font-size:0.8rem;color:#6c757d;margin-top:3px;">${escapeHtml(r.note)}</div>` : ""}
          ${
            noPeriod
              ? ""
              : `<div style="display:flex;justify-content:space-between;font-size:0.86rem;color:#495057;margin-top:9px;">
                  <span>${t("presentDaysHeader").replace("\n", " ")}</span>
                  <span><strong>${r.presentDays}d</strong>${r.awayDays > 0 ? ` <span style="color:#dc3545;">(${r.tenantPeriodDays}d − ${r.awayDays}d)</span>` : ""}</span>
                </div>
                ${awayDatesHtml(r)}`
          }
          <div style="display:flex;justify-content:space-between;font-size:0.86rem;color:#495057;margin-top:4px;">
            <span>${t("calcShare")}</span>
            <span>${fmtAmt(r.utilityShare)}${noPeriod ? "" : ` <span style="color:#adb5bd;">(${r.presentDays}d × ${fmtAmt(ratePerDay)}/d)</span>`}</span>
          </div>
          ${shareTypeLines.length ? `<div style="text-align:right;font-size:0.78rem;color:#868e96;margin-top:2px;">${shareTypeLines.join(" · ")}</div>` : ""}
          <div style="display:flex;justify-content:space-between;align-items:center;margin-top:9px;padding-top:9px;border-top:1px dashed #dee2e6;">
            <div style="font-size:0.88rem;color:#495057;display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              ${t("charged")}${subsidyBadge}${notBilledBadge}
            </div>
            <div style="font-size:1.1rem;font-weight:700;${chargedStyle}">${fmtAmt(chargedAmt)}</div>
          </div>
        </div>`;
      })
      .join("");

    const totalsCardHtml = `
      <div style="display:flex;justify-content:space-between;align-items:center;background:#e7f1ff;border:1px solid #b6d4fe;border-radius:10px;padding:12px 14px;">
        <div style="font-weight:700;font-size:0.95rem;color:#0d6efd;">
          ${t("totalRow")}
          ${noPeriod ? "" : `<div style="font-weight:400;color:#6c757d;font-size:0.78rem;margin-top:2px;">${totalPersonDays}d</div>`}
        </div>
        <div style="text-align:right;">
          <div style="font-size:0.78rem;color:#6c757d;">${fmtAmt(netUtility)}</div>
          <div style="font-size:1.2rem;font-weight:800;color:#0d6efd;">${fmtAmt(totalCharged)}</div>
        </div>
      </div>`;

    const subsidizedCount = rows.filter((r) => r.isSubsidized).length;
    const awayCount = rows.filter((r) => r.awayDays > 0).length;

    const typeBreakNote = hasTypeBreakdown
      ? `<p style="margin:4px 0;font-size:0.88rem;">⚡ ${fmtAmt(netElec)} ÷ eligible tenants &nbsp;·&nbsp; 💧 ${fmtAmt(netWater)} ÷ eligible tenants &nbsp;·&nbsp; 🔥 ${fmtAmt(netGas)} ÷ eligible tenants</p>`
      : "";
    const methodNote = noPeriod
      ? `<p style="margin:4px 0;color:#856404;">${t("noBillingPeriodNote")}</p>`
      : `<p style="margin:4px 0;">${t("formula")} <strong>${fmtAmt(netUtility)} ÷ ${totalPersonDays} ${t("personDays")} = ${fmtAmt(ratePerDay)}${t("perPersonDay")}</strong></p>
         ${typeBreakNote}
         ${landlordSubsidy > 0 ? `<p style="margin:4px 0;">${t("landlordSubsidyNote", { amount: fmtAmt(landlordSubsidy) })}</p>` : ""}
         ${subsidizedCount > 0 ? `<p style="margin:4px 0;">${t("subsidisedTenantsNote", { count: subsidizedCount, amount: fmtAmt(businessAbsorbs) })}</p>` : ""}
         ${awayCount > 0 ? `<p style="margin:4px 0;">${t("awayNote")}</p>` : ""}`;

    // Settlement info section (included in print area / export)
    const sgd = propInfo?.settlementSgd;
    const vnd = propInfo?.settlementVnd;
    const settlementHtml =
      sgd?.bankName || vnd?.bankName
        ? `
      <div style="padding:14px 20px;border-top:1px solid #dee2e6;background:#f8f9fa;">
        <div style="font-size:0.95rem;font-weight:700;margin-bottom:10px;color:#495057;">
          <i class="bi bi-bank me-1"></i>${t("settlementInfo")}
        </div>
        <div style="display:flex;gap:16px;flex-wrap:wrap;">
          ${
            sgd?.bankName
              ? `
          <div style="background:#fff;border:1px solid #dee2e6;border-radius:8px;padding:10px 16px;min-width:220px;flex:1;">
            <div style="font-size:0.82rem;color:#6c757d;margin-bottom:4px;">SGD</div>
            <div style="font-size:0.95rem;font-weight:600;">${escapeHtml(sgd.bankName)}</div>
            ${sgd.accountNumber ? `<div style="font-size:0.95rem;">${escapeHtml(sgd.accountNumber)}</div>` : ""}
            ${sgd.accountHolderName ? `<div style="font-size:0.88rem;color:#495057;">${escapeHtml(sgd.accountHolderName)}</div>` : ""}
          </div>`
              : ""
          }
          ${
            vnd?.bankName
              ? `
          <div style="background:#fff;border:1px solid #dee2e6;border-radius:8px;padding:10px 16px;min-width:220px;flex:1;">
            <div style="font-size:0.82rem;color:#6c757d;margin-bottom:4px;">VND
              ${exchangeRate ? `<span style="margin-left:8px;background:#e8f5e9;color:#2e7d32;border-radius:4px;padding:1px 7px;font-size:0.8rem;font-weight:600;">1 SGD = ${Number(exchangeRate).toLocaleString("vi-VN")} VND</span>` : ""}
            </div>
            <div style="font-size:0.95rem;font-weight:600;">${escapeHtml(vnd.bankName)}</div>
            ${vnd.accountNumber ? `<div style="font-size:0.95rem;">${escapeHtml(vnd.accountNumber)}</div>` : ""}
            ${vnd.accountHolderName ? `<div style="font-size:0.88rem;color:#495057;">${escapeHtml(vnd.accountHolderName)}</div>` : ""}
          </div>`
              : ""
          }
        </div>
      </div>`
        : "";

    return `
      <div id="utilityBreakdownPrintArea" style="font-family:'Noto Serif',serif;max-width:640px;margin:0 auto;padding:18px 16px;background:#fff;font-size:15px;line-height:1.5;color:#212529;">

        <!-- Header -->
        <div style="border-bottom:3px solid #0d6efd;padding-bottom:10px;margin-bottom:14px;">
          <h5 style="margin:0;color:#0d6efd;font-size:1.05rem;line-height:1.4;">
            ⚡ ${t("breakdownHeading", { month: monthName(month), year })}
          </h5>
          <div style="color:#495057;font-size:0.88rem;margin-top:6px;">
            ${t("property")}: <strong>${escapeHtml(
              propInfo
                ? [
                    propInfo.unit,
                    propInfo.address,
                    propInfo.postcode ? `S(${propInfo.postcode})` : "",
                  ]
                    .filter(Boolean)
                    .join(", ")
                : this.selectedProperty,
            )}</strong>
          </div>
          <div style="color:#495057;font-size:0.88rem;margin-top:2px;">
            ${t("billingPeriod")}: <strong>${periodLabel}</strong>
          </div>
          <div style="color:#495057;font-size:0.9rem;margin-top:5px;">
            ${t("spGroupBill")}: <strong>${fmtAmt(grossUtility)}</strong>
            ${landlordSubsidy > 0 ? `<br>− ${t("landlordSubsidy")}: <strong>${fmtAmt(landlordSubsidy)}</strong> = <strong style="color:#198754;">${fmtAmt(netUtility)} ${t("toDistribute")}</strong>` : ""}
          </div>
        </div>

        <!-- Method note -->
        <div style="background:#f8f9fa;border-left:4px solid #0d6efd;padding:9px 12px;margin-bottom:14px;font-size:0.85rem;line-height:1.6;border-radius:0 4px 4px 0;">
          <strong>${t("howItsCalculated")}</strong><br>
          ${methodNote}
        </div>

        <!-- Tenant cards, 2 per row -->
        <div style="display:flex;flex-wrap:wrap;align-items:flex-start;gap:10px;">
          ${cardsHtml}
        </div>
        <div style="margin-top:9px;">
          ${totalsCardHtml}
        </div>

        <!-- Footer summary -->
        <div style="margin-top:12px;display:flex;flex-direction:column;gap:8px;font-size:0.85rem;">
          <div style="background:#d1ecf1;border-radius:8px;padding:9px 14px;display:flex;justify-content:space-between;gap:10px;">
            <strong>${t("totalBilledToTenants")}</strong> <span>${fmtAmt(totalCharged)}</span>
          </div>
          ${
            landlordSubsidy > 0 || businessAbsorbs > 0.005
              ? `
          <div style="background:#fff3cd;border-radius:8px;padding:9px 14px;">
            <div style="display:flex;justify-content:space-between;gap:10px;">
              <strong>${t("landlordAbsorbs")}</strong> <span>${fmtAmt(landlordSubsidy + businessAbsorbs)}</span>
            </div>
            <div style="font-size:0.78rem;color:#856404;margin-top:2px;">
              ${
                landlordSubsidy > 0 && businessAbsorbs > 0.005
                  ? `${t("fixedSubsidy")} ${fmtAmt(landlordSubsidy)} + ${t("subsidisedTenantsShare")} ${fmtAmt(businessAbsorbs)}`
                  : landlordSubsidy > 0
                    ? `${t("fixedSubsidy")} ${fmtAmt(landlordSubsidy)}`
                    : `${t("subsidisedTenantsShare")} ${fmtAmt(businessAbsorbs)}`
              }
            </div>
          </div>`
              : ""
          }
          ${
            notBilledAbsorbs > 0.005
              ? `
          <div style="background:#f8d7da;border-radius:8px;padding:9px 14px;">
            <div style="display:flex;justify-content:space-between;gap:10px;">
              <strong>${t("notBilledBadge")}</strong> <span>${fmtAmt(notBilledAbsorbs)}</span>
            </div>
            <div style="font-size:0.78rem;color:#842029;margin-top:2px;">${t("movedOutNoBill")}</div>
          </div>`
              : ""
          }
          ${
            Math.abs(
              grossUtility -
                totalCharged -
                landlordSubsidy -
                businessAbsorbs -
                notBilledAbsorbs,
            ) > 0.02
              ? `
          <div style="background:#f8d7da;border-radius:8px;padding:9px 14px;display:flex;justify-content:space-between;gap:10px;">
            <strong>${t("roundingDiff")}</strong> <span>${fmtAmt(Math.abs(grossUtility - totalCharged - landlordSubsidy - businessAbsorbs - notBilledAbsorbs))}</span>
          </div>`
              : ""
          }
        </div>

        ${settlementHtml}

      </div>`;
  }

  _renderBreakdownModal(bodyHtml) {
    // If modal already exists, just update the body content in-place
    // (avoids removing a live modal element which orphans the Bootstrap backdrop)
    const existingBody = document.getElementById("utilityBreakdownModalBody");
    if (existingBody) {
      existingBody.innerHTML = bodyHtml;
      return;
    }

    const html = `
      <div class="modal fade" id="utilityBreakdownModal" tabindex="-1">
        <div class="modal-dialog modal-dialog-scrollable" style="max-width:min(1100px,96vw);">
          <div class="modal-content">
            <div class="modal-header py-2">
              <h6 class="modal-title mb-0">
                <i class="bi bi-calculator me-2 text-primary"></i>${t("utilityBreakdownTitle")}
              </h6>
              <div class="d-flex align-items-center gap-2 ms-auto me-2">
                <button class="btn btn-sm btn-outline-primary" onclick="billManager.showUtilityBreakdownModal()" title="${t("refresh")}">
                  <i class="bi bi-arrow-clockwise me-1"></i>${t("refresh")}
                </button>
                <button class="btn btn-sm btn-outline-success" onclick="billManager._copyBreakdownToClipboard()" title="${t("copyToClipboard")}">
                  <i class="bi bi-clipboard me-1"></i>${t("copyToClipboard")}
                </button>
                <button class="btn btn-sm btn-outline-secondary" onclick="billManager._downloadBreakdownImage()" title="${t("saveImage")}">
                  <i class="bi bi-download me-1"></i>${t("saveImage")}
                </button>
              </div>
              <button type="button" class="btn-close" data-bs-dismiss="modal"></button>
            </div>
            <div class="modal-body p-0" id="utilityBreakdownModalBody">
              ${bodyHtml}
            </div>
          </div>
        </div>
      </div>`;

    document.body.insertAdjacentHTML("beforeend", html);
    const modalEl = document.getElementById("utilityBreakdownModal");
    // Remove from DOM only after Bootstrap fully hides it (cleans up backdrop)
    modalEl.addEventListener("hidden.bs.modal", () => modalEl.remove(), {
      once: true,
    });
    const modal = new bootstrap.Modal(modalEl);
    modal.show();
  }

  async _renderBreakdownCanvas() {
    const area = document.getElementById("utilityBreakdownPrintArea");
    if (!area) return null;
    if (typeof html2canvas === "undefined") {
      showToast(t("html2canvasNotLoaded"), "warning");
      return null;
    }
    return html2canvas(area, {
      scale: 2,
      backgroundColor: "#ffffff",
      useCORS: true,
    });
  }

  async _copyBreakdownToClipboard() {
    try {
      showToast(t("generatingImage"), "info");
      const canvas = await this._renderBreakdownCanvas();
      if (!canvas) return;
      const blob = await new Promise((resolve) =>
        canvas.toBlob(resolve, "image/png"),
      );
      await navigator.clipboard.write([
        new ClipboardItem({ "image/png": blob }),
      ]);
      showToast(t("imageCopied"), "success");
    } catch (err) {
      console.error("Clipboard error:", err);
      showToast(t("imageCopyFailed"), "error");
    }
  }

  async _downloadBreakdownImage() {
    try {
      showToast(t("generatingImage"), "info");
      const canvas = await this._renderBreakdownCanvas();
      if (!canvas) return;
      const link = document.createElement("a");
      const year = this.currentDate.getFullYear();
      const month = this.currentDate.getMonth() + 1;
      link.download = `utility-breakdown-${this.selectedProperty}-${year}-${String(month).padStart(2, "0")}.png`;
      link.href = canvas.toDataURL("image/png");
      link.click();
      showToast(t("imageSaved"), "success");
    } catch (err) {
      console.error("Download error:", err);
      showToast(t("imageFailed"), "error");
    }
  }
}

// Export for use in other modules
window.BillManagementComponent = BillManagementComponent;
