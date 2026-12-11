import * as XLSX from "xlsx";
import {
  getRoomTypeDisplayName,
  getRoomTypeOptions,
  getRoomTypeBadgeStyle,
} from "../utils/room-type-mapper.js";
import { renderTenantSocialBadges, getGroupLinkMeta } from "../utils/social-links.js";
import {
  fetchInvestorsForAvatarStack,
  renderPropertyImageAvatarBadge,
} from "../utils/investor-avatar-stack.js";
import { renderStabilityBannerBadge, renderStabilityCardBadge } from "../utils/property-stability.js";
import { SignaturePad } from "../utils/signature-pad.js";
import {
  isMobileViewport,
  mobileLayers,
  createSectionNav,
  openActionSheet,
  applyMobileInputHints,
} from "../utils/mobile-ux.js";
import i18next, { onLanguageChange } from "../i18n.js";

// `t` escapes interpolated values, for HTML templates. `tText` doesn't — use
// it for alert/confirm/textContent, where escaping would show up as &amp;.
const t = (key, options) => i18next.t(`tenants.${key}`, options);
const tText = (key, options) =>
  i18next.t(`tenants.${key}`, { ...options, interpolation: { escapeValue: false } });
const tc = (key, options) => i18next.t(`common.${key}`, options);

/**
 * Returns the effective rent for a tenant derived from their room assignments.
 * Priority: active assignment (no moveoutDate) > most recent historical assignment > legacy tenant.rent field.
 * Exposed globally so contract-management.js and dashboard.js can call it.
 */
export function getEffectiveTenantRent(tenant) {
  const props = (tenant?.properties || []).filter(p => typeof p === "object" && p.propertyId);
  // First pass: return active assignment rent immediately
  for (const prop of props) {
    const active = (prop.roomAssignments || []).find(ra => !ra.moveoutDate);
    if (active?.rent != null) return active.rent;
  }
  // Second pass: find most recent historical assignment by moveinDate
  let bestRent = null;
  let bestDate = -Infinity;
  for (const prop of props) {
    for (const ra of (prop.roomAssignments || [])) {
      if (ra.rent != null) {
        const d = ra.moveinDate ? new Date(ra.moveinDate).getTime() : 0;
        if (d > bestDate) { bestDate = d; bestRent = ra.rent; }
      }
    }
  }
  return bestRent ?? tenant?.rent ?? null;
}
// Make available to non-module scripts
if (typeof window !== "undefined") window.getEffectiveTenantRent = getEffectiveTenantRent;

/**
 * Tenant Management Component (v2 - fixed update endpoint)
 * Handles tenant CRUD operations
 */
class TenantManagementComponent {
  constructor() {
    this.tenants = [];
    this.selectedProperty = null; // Currently selected property for filtering tenants
    this.properties = []; // List of all properties for navigation
    this.selectedProperties = [];
    this.selectedPropertiesDetails = []; // Initialize property details array
    this.originalPropertiesDetails = []; // Store original properties for edit mode fallback
    this.propertiesCache = null; // Cache for properties
    this.propertiesCacheTime = null;
    this.cacheTimeout = 30000; // Cache for 30 seconds
    this.passportPics = []; // Array of passport image URLs
    this.visaPics = []; // Array of visa image URLs
    this.avatar = ""; // Single avatar image URL
    this.signature = ""; // Signature image URL
    this.originalTenantData = null; // Store original tenant data for change detection
    this.todos = []; // Array of todo items
    this._avatarInvestors = []; // Investors list (with linked properties) for the card image avatar badge
    this.selectedTenantIds = new Set(); // Tenant IDs currently checked for PDF/ZIP export
    this.selectedTenantId = null; // Tenant currently shown in the right-hand detail panel

    this.init();
  }

  init() {
    this.setupEventListeners();
    this.setupAdminControls();
    this.setupMobileUx();
    this.updateRegisteredTenantsBadge(); // header counts in the current language
    onLanguageChange(() => this.handleLanguageChange());
    // Load properties to display property cards
    this.loadProperties();
    fetchInvestorsForAvatarStack().then((investors) => {
      this._avatarInvestors = investors;
      this.renderPropertyCards(this.properties);
    });
  }

  // Call this when section becomes visible to ensure listeners are attached
  ensureEventListeners() {
    this.setupEventListeners();
  }

  // Language switched: redraw what this module built in JS from the data it
  // already holds (static markup is re-translated by i18n.js). An open
  // add/edit modal is left alone so nothing typed is lost.
  handleLanguageChange() {
    if (this._propertiesLoaded) this.renderPropertyCards(this.properties);
    this.updateRegisteredTenantsBadge();
    if (this._searchBanner) {
      this._showSearchBanner(this._searchBanner.term, this._searchBanner.count);
    }
    const state = this._listState;
    if (state?.type === "message") {
      this.showEmptyState(state.key, state.options);
    } else if (state?.type === "table") {
      this.renderTenantsTable();
    }
    document
      .querySelectorAll("#tenantModal [data-clipboard-enabled]")
      .forEach((field) => this._applyPasteHint(field));
  }

  setupAdminControls() {
    // Hide/disable upload button for non-admin users
    const uploadBtn = document.querySelector(
      'button[onclick*="tenantExcelUpload"]',
    );
    if (uploadBtn && !isAdmin()) {
      uploadBtn.style.display = "none";
    }
  }

  async loadProperties() {
    try {
      // Fetch all properties with pagination
      let allProperties = [];
      let currentPage = 1;
      const itemsPerPage = 50;
      let hasMorePages = true;

      while (hasMorePages) {
        const response = await API.get(`${API_CONFIG.ENDPOINTS.PROPERTIES}?page=${currentPage}&limit=${itemsPerPage}`);
        const result = await response.json();

        if (result.success) {
          allProperties = allProperties.concat(result.properties || []);
          hasMorePages = result.pagination && currentPage < result.pagination.totalPages;
          currentPage++;
        } else {
          console.error("Failed to load properties:", result.error);
          hasMorePages = false;
        }
      }

      this.properties = allProperties;

      // Filter properties if current user is an investor
      await this.filterPropertiesByInvestor();

      this._propertiesLoaded = true;
      this.renderPropertyCards(this.properties);
    } catch (error) {
      console.error("Error loading properties:", error);
      this._propertiesLoaded = true;
      this.renderPropertyCards([]);
    }
  }

  async filterPropertiesByInvestor() {
    try {
      console.log("🔄 [Tenants] Starting property filter check...");
      const investorPropertyIds = await getInvestorPropertyIds();
      console.log(
        "📋 [Tenants] Investor property IDs result:",
        investorPropertyIds,
      );

      // If null, user is not an investor - show all properties
      if (investorPropertyIds === null) {
        console.log(
          "ℹ️ [Tenants] User is not an investor, showing all properties",
        );
        return;
      }

      // Filter to show only investor's properties
      console.log(
        "🔍 [Tenants] Filtering properties for investor:",
        investorPropertyIds,
      );
      const originalCount = this.properties.length;
      console.log(
        "📦 [Tenants] Properties before filter:",
        this.properties.map((p) => p.propertyId),
      );
      this.properties = this.properties.filter((property) =>
        investorPropertyIds.includes(property.propertyId),
      );
      console.log(
        `📊 [Tenants] Filtered properties: ${originalCount} → ${this.properties.length}`,
      );
      console.log(
        "📦 [Tenants] Properties after filter:",
        this.properties.map((p) => p.propertyId),
      );
    } catch (error) {
      console.error(
        "❌ [Tenants] Error filtering properties by investor:",
        error,
      );
      // Don't throw - just log and continue with all properties
    }
  }

  renderPropertyCards(properties) {
    const container = document.getElementById("tenantPropertyCards");
    if (!container) {
      console.warn("tenantPropertyCards container not found");
      return;
    }

    // Set container to use CSS Grid — compact cards, ~10 per row on wide screens
    container.style.display = "grid";
    container.style.gridTemplateColumns =
      "repeat(auto-fill, minmax(120px, 1fr))";
    container.style.gap = "0.5rem";
    container.style.maxWidth = "100%";

    // Clear existing cards
    container.innerHTML = "";

    // Sort properties by propertyId numerically ascending
    const sortedProperties = properties
      ? [...properties].sort((a, b) => {
          const aId = parseInt(a.propertyId) || 0;
          const bId = parseInt(b.propertyId) || 0;
          return bId - aId;
        })
      : [];

    if (!properties || properties.length === 0) {
      container.innerHTML = `
                <div style="grid-column: 1 / -1; text-align: center;" class="text-muted py-4">
                    <i class="bi bi-building-slash me-2"></i>
                    ${t("cards.noProperties")}
                </div>
            `;
      return;
    }

    // Add special card for unassigned tenants
    const isUnassignedSelected = this.selectedProperty === "UNASSIGNED";
    const unassignedCardHtml = `
            <div class="card property-grid-card property-card-compact ${isUnassignedSelected ? "border-warning selected-card" : "border-secondary"} overflow-hidden"
                 style="cursor: pointer; transition: all 0.2s ease;"
                 data-property-id="UNASSIGNED"
                 onclick="tenantManager.selectUnassignedTenants()">
                <div class="d-flex flex-column align-items-center justify-content-center p-2 bg-light" style="min-height: 80px; gap: 4px;">
                    <div class="rounded-circle bg-secondary d-flex align-items-center justify-content-center text-white"
                         style="width: 32px; height: 32px; font-size: 13px; flex-shrink: 0;">
                        <i class="bi bi-question-circle"></i>
                    </div>
                    <div class="text-center" style="line-height: 1.2;">
                        <div class="fw-bold" style="font-size: 11px;">${t("cards.unassigned")}</div>
                        <div class="text-muted" style="font-size: 10px;">${t("cards.noProperty")}</div>
                    </div>
                    <i data-role="unassigned-check" class="bi bi-check-circle-fill text-warning" style="font-size: 0.85rem; display: ${isUnassignedSelected ? "inline" : "none"};"></i>
                </div>
            </div>
        `;
    container.innerHTML += unassignedCardHtml;

    // Generate property cards
    sortedProperties.forEach((property) => {
      const isSelected = this.selectedProperty === property.propertyId;
      const cardHtml = `
                <div class="card property-grid-card property-card-compact ${isSelected ? "selected-card" : ""} overflow-hidden"
                     style="cursor: pointer; transition: all 0.2s ease;"
                     data-property-id="${property.propertyId}"
                     onclick="tenantManager.selectProperty('${property.propertyId}')">
                    ${property.propertyImage
          ? `<div data-role="property-image" style="height: 55px; background-image: url('${property.propertyImage}'); background-size: cover; background-position: center; position: relative;">
                            <div class="rounded-circle bg-primary d-flex align-items-center justify-content-center text-white fw-bold"
                     style="position: absolute; top: 3px; left: 3px; width: 20px; height: 20px; font-size: 9px; box-shadow: 0 1px 3px rgba(0,0,0,0.5); z-index: 2;">
                  ${this.escapeHtml(property.propertyId.toString().substring(0, 3))}
                </div>
                            ${renderPropertyImageAvatarBadge(this._avatarInvestors, property.propertyId, { size: 22, overlap: 9, max: 3 })}
                            ${renderStabilityBannerBadge(property, "bottom-0 start-0")}
                            <div data-role="selected-overlay" style="position: absolute; inset: 0; background: rgba(13,110,253,0.5); display: ${isSelected ? "flex" : "none"}; align-items: center; justify-content: center;"><i class="bi bi-check-circle-fill text-white" style="font-size: 1.4rem;"></i></div>
                          </div>`
          : ""
        }
                    <div data-role="card-body" class="d-flex flex-column align-items-center py-2 px-0" style="gap: 3px; background: ${isSelected ? "rgba(13,110,253,0.07)" : "#fff"};">
                        ${!property.propertyImage
          ? `<div class="rounded-circle bg-primary d-flex align-items-center justify-content-center text-white fw-bold"
                             style="width: 28px; height: 28px; font-size: 11px; flex-shrink: 0;">
                            ${this.escapeHtml(property.propertyId.toString().substring(0, 3))}
                        </div>`
          : ""
        }
                        <div class="text-center px-2" style="line-height: 1.2; width: 100%;">
                            <div class="fw-semibold text-truncate" style="font-size: 10px;" title="${this.escapeHtml(property.address)}">${this.escapeHtml(property.address)}</div>
                            <div class="text-muted text-truncate" style="font-size: 10px;">${this.escapeHtml(property.unit)}</div>
                        </div>
                        ${renderStabilityCardBadge(property)}
                        ${!property.propertyImage ? `<i data-role="no-image-check" class="bi bi-check-circle-fill text-primary" style="font-size: 0.9rem; display: ${isSelected ? "inline" : "none"};"></i>` : ""}
                    </div>
                </div>
            `;
      container.innerHTML += cardHtml;
    });

    // Phone strip: keep the selected property visible after a re-render.
    this.scrollSelectedPropertyCardIntoView({ smooth: false });
  }

  async selectProperty(propertyId) {
    // Don't reload if already selected
    if (this.selectedProperty === propertyId) {
      return;
    }

    this.selectedProperty = propertyId;

    // Only update the visual selection state without full re-render
    this.updatePropertyCardSelection(propertyId);
    this.afterMobilePropertyPick();

    // Sync URL — use resolved property object if available (from router deep-link)
    const property =
      this._slugResolvedProperty ||
      this.properties.find((p) => p.propertyId === propertyId);
    if (property) {
      const slug = window.SlugUtils.propertySlug(property);
      window.appRouter?.replace(`/tenants/${slug}`);
    }

    // Load tenants for this property
    await this.loadTenantsForProperty(propertyId);
  }

  async selectUnassignedTenants() {
    // Don't reload if already selected
    if (this.selectedProperty === "UNASSIGNED") {
      return;
    }

    this.selectedProperty = "UNASSIGNED";

    // Update visual selection
    this.updatePropertyCardSelection("UNASSIGNED");
    this.afterMobilePropertyPick();

    // Load unassigned tenants
    await this.loadUnassignedTenants();
  }

  updatePropertyCardSelection(propertyId) {
    const allCards = document.querySelectorAll(".property-card-compact");
    allCards.forEach((card) => {
      const cardPropId = card.dataset.propertyId || "";
      const isSelected = cardPropId === String(this.selectedProperty);

      if (cardPropId === "UNASSIGNED") {
        card.classList.toggle("border-warning", isSelected);
        card.classList.toggle("selected-card", isSelected);
        card.classList.toggle("border-secondary", !isSelected);
        const check = card.querySelector('[data-role="unassigned-check"]');
        if (check) check.style.display = isSelected ? "inline" : "none";
        return;
      }

      card.classList.toggle("selected-card", isSelected);

      const overlay = card.querySelector('[data-role="selected-overlay"]');
      if (overlay) overlay.style.display = isSelected ? "flex" : "none";

      const body = card.querySelector('[data-role="card-body"]');
      if (body) body.style.background = isSelected ? "rgba(13,110,253,0.07)" : "#fff";

      const check = card.querySelector('[data-role="no-image-check"]');
      if (check) check.style.display = isSelected ? "inline" : "none";
    });
  }

  async loadTenantsForProperty(propertyId) {
    try {
      console.log(`🔄 Loading tenants for property: ${propertyId}`);

      // Selection is scoped to the currently displayed property list
      this.selectedTenantIds.clear();

      // Show loading skeleton while fetching data
      this.showLoadingSkeleton();

      // Use the property-specific endpoint to load only tenants for this property
      const response = await API.get(
        API_CONFIG.ENDPOINTS.PROPERTY_TENANTS(propertyId),
      );
      const result = await response.json();

      // Handle different response formats
      if (result.success && result.data) {
        this.tenants = result.data;
      } else if (result.tenants && Array.isArray(result.tenants)) {
        this.tenants = result.tenants;
      } else if (Array.isArray(result)) {
        this.tenants = result;
      } else {
        console.error("Unexpected API response format:", result);
        this.tenants = [];
      }

      console.log(
        `✅ Loaded ${this.tenants.length} tenants for property ${propertyId}`,
      );

      // Ensure properties cache is loaded once
      if (!this.propertiesCache) {
        await this.loadPropertiesCache();
      }

      await this.renderTenantsTable();

      // Load tenants into calendar view
      if (window.tenantCalendar) {
        window.tenantCalendar.loadTenants(propertyId, this.tenants);
      }

      // Update sidebar badges
      if (window.updateSidebarBadges) {
        window.updateSidebarBadges();
      }
    } catch (error) {
      console.error("Error loading tenants for property:", error);
      this.showEmptyState("list.loadError");
    }
  }

  async loadUnassignedTenants() {
    try {
      console.log("🔄 Loading unassigned tenants...");

      // Selection is scoped to the currently displayed property list
      this.selectedTenantIds.clear();

      // Show loading skeleton while fetching data
      this.showLoadingSkeleton();

      // Use server-side filter for unassigned tenants (much faster)
      const response = await API.get(
        `${API_CONFIG.ENDPOINTS.TENANTS}?unassigned=true&limit=10000`,
      );
      const result = await response.json();

      // Handle different response formats
      if (result.success && result.tenants) {
        this.tenants = result.tenants;
      } else if (result.tenants && Array.isArray(result.tenants)) {
        this.tenants = result.tenants;
      } else if (Array.isArray(result)) {
        this.tenants = result;
      } else {
        this.tenants = [];
      }

      console.log(`✅ Found ${this.tenants.length} unassigned tenants`);

      // Ensure properties cache is loaded once
      if (!this.propertiesCache) {
        await this.loadPropertiesCache();
      }

      await this.renderTenantsTable();

      // Clear calendar view for unassigned tenants (they have no occupancy)
      if (window.tenantCalendar) {
        window.tenantCalendar.loadTenants("UNASSIGNED", []);
      }

      // Update sidebar badges
      if (window.updateSidebarBadges) {
        window.updateSidebarBadges();
      }
    } catch (error) {
      console.error("Error loading unassigned tenants:", error);
      this.showEmptyState("list.loadError");
    }
  }

  // Helper method to get correct colspan based on screen size
  getTableColspan() {
    // Check if we're on mobile where 2 columns are hidden
    if (window.innerWidth <= 767.98) {
      return "5"; // 7 total columns - 2 hidden columns = 5 visible columns
    }
    return "7"; // Desktop: all columns visible
  }

  setupEventListeners() {
    // Add tenant button - use window.tenantManager to ensure correct instance
    const addTenantBtn = document.getElementById("addTenantBtn");
    if (addTenantBtn && !addTenantBtn._tenantListenerAttached) {
      addTenantBtn.addEventListener("click", () => {
        window.tenantManager?.showAddTenantModal();
      });
      addTenantBtn._tenantListenerAttached = true;
    }

    // Reload button - re-fetch the currently displayed list from the backend
    const reloadBtn = document.getElementById("reloadTenantsBtn");
    if (reloadBtn && !reloadBtn._tenantListenerAttached) {
      reloadBtn.addEventListener("click", () => {
        window.tenantManager?.reloadTenantList();
      });
      reloadBtn._tenantListenerAttached = true;
    }

    // Tenant form submission (add/edit)
    const tenantForm = document.getElementById("tenantForm");
    if (tenantForm && !tenantForm._tenantListenerAttached) {
      tenantForm.addEventListener("submit", (e) => {
        e.preventDefault();
        window.tenantManager?.handleTenantSubmit(e);
      });
      tenantForm._tenantListenerAttached = true;
    }

    // Search functionality
    const searchInput = document.getElementById("tenantSearchInput");
    if (searchInput && !searchInput._tenantListenerAttached) {
      let _searchTimer = null;
      searchInput.addEventListener("input", (e) => {
        clearTimeout(_searchTimer);
        _searchTimer = setTimeout(() => {
          window.tenantManager?.filterTenants(e.target.value);
        }, 300);
      });
      // Clear button
      const clearBtn = document.getElementById("tenantSearchClearBtn");
      if (clearBtn) {
        clearBtn.addEventListener("click", () => {
          searchInput.value = "";
          window.tenantManager?.filterTenants("");
          searchInput.focus();
        });
      }
      searchInput._tenantListenerAttached = true;
    }

    // Set up clipboard paste functionality for image URL fields
    this.setupClipboardPasteListeners();

    // Set up change detection for edit mode
    this.setupChangeDetection();

    // Mobile "back to list" button (only visible <768px, see dashboard.html media query)
    const backBtn = document.getElementById("tmBackToListBtn");
    if (backBtn && !backBtn._tenantListenerAttached) {
      backBtn.addEventListener("click", () => this.exitMobileTenantDetailView());
      backBtn._tenantListenerAttached = true;
    }
  }

  // Re-fetch whatever list is currently shown (search results, unassigned,
  // or the selected property's tenants) from the backend.
  async reloadTenantList() {
    if (this._reloadingTenants) return;
    this._reloadingTenants = true;

    const btn = document.getElementById("reloadTenantsBtn");
    const icon = btn?.querySelector("i");
    if (btn) btn.disabled = true;
    icon?.classList.replace("bi-arrow-clockwise", "spinner-border");
    icon?.classList.add("spinner-border-sm");

    try {
      const searchTerm =
        document.getElementById("tenantSearchInput")?.value.trim() || "";
      if (searchTerm) {
        await this.filterTenants(searchTerm);
      } else if (this.selectedProperty === "UNASSIGNED") {
        await this.loadUnassignedTenants();
      } else if (this.selectedProperty) {
        await this.loadTenantsForProperty(this.selectedProperty);
      } else {
        await this.loadProperties();
      }
    } finally {
      icon?.classList.remove("spinner-border-sm");
      icon?.classList.replace("spinner-border", "bi-arrow-clockwise");
      if (btn) btn.disabled = false;
      this._reloadingTenants = false;
    }
  }

  // Legacy method - now redirects to property-based loading
  async loadTenants() {
    console.warn("loadTenants() called - please use selectProperty() instead");
    // If a property is selected, reload it
    if (this.selectedProperty) {
      await this.loadTenantsForProperty(this.selectedProperty);
    } else {
      // Show message to select a property
      const container = document.getElementById("tenantsContainer");
      if (container) {
        this._listState = null;
        container.innerHTML = `
                    <div class="text-center text-muted py-5">
                        <i class="bi bi-building fs-1 d-block mb-3"></i>
                        <p class="fs-5" data-i18n="tenants.page.selectPropertyPrompt">${t("page.selectPropertyPrompt")}</p>
                    </div>
                `;
      }
    }
  }

  showLoadingSkeleton() {
    const container = document.getElementById("tenantsContainer");
    if (!container) return;
    this._listState = { type: "loading" };

    // Add shimmer animation styles if not already present
    if (!document.getElementById("tenant-skeleton-styles")) {
      const style = document.createElement("style");
      style.id = "tenant-skeleton-styles";
      style.textContent = `
        @keyframes shimmer {
          0% { background-position: -200% 0; }
          100% { background-position: 200% 0; }
        }
        .skeleton-shimmer {
          background: linear-gradient(90deg, #f0f0f0 25%, #e0e0e0 50%, #f0f0f0 75%);
          background-size: 200% 100%;
          animation: shimmer 1.5s infinite;
          border-radius: 4px;
        }
        .tm-row-skeleton {
          cursor: default;
          background: white;
        }
      `;
      document.head.appendChild(style);
    }

    // Create skeleton rows matching the compact tenant row layout
    const row = `
      <div class="tm-row tm-row-skeleton">
        <div class="tm-row-top">
          <div class="tm-row-thumb skeleton-shimmer"></div>
          <div class="flex-grow-1" style="min-width: 0;">
            <div class="skeleton-shimmer" style="width: 55%; height: 13px; margin-bottom: 8px;"></div>
            <div class="skeleton-shimmer" style="width: 40%; height: 11px;"></div>
          </div>
        </div>
        <div class="d-flex gap-1" style="margin-top: 8px;">
          <div class="skeleton-shimmer" style="width: 64px; height: 16px;"></div>
          <div class="skeleton-shimmer" style="width: 56px; height: 16px;"></div>
        </div>
        <div class="d-flex gap-2" style="margin-top: 8px; padding-top: 8px; border-top: 1px dashed #edf0f3;">
          <div class="skeleton-shimmer" style="flex: 1; height: 24px;"></div>
          <div class="skeleton-shimmer" style="flex: 1; height: 24px;"></div>
          <div class="skeleton-shimmer" style="flex: 1; height: 24px;"></div>
        </div>
        <div class="d-flex gap-1" style="margin-top: 8px;">
          <div class="skeleton-shimmer" style="flex: 1; height: 52px;"></div>
          <div class="skeleton-shimmer" style="flex: 1; height: 52px;"></div>
        </div>
      </div>`;

    container.innerHTML = row.repeat(6);
  }

  async renderTenantsTable() {
    const container = document.getElementById("tenantsContainer");
    if (!container) {
      console.error("tenantsContainer element not found!");
      return;
    }

    if (!this.selectedProperty && !this._globalSearchActive) {
      this._listState = null;
      container.innerHTML = `
                <div class="text-center text-muted py-5">
                    <i class="bi bi-building fs-1 d-block mb-3"></i>
                    <p class="fs-5" data-i18n="tenants.page.selectPropertyPrompt">${t("page.selectPropertyPrompt")}</p>
                </div>
            `;
      this.showTenantDetailPanel(null);
      return;
    }

    if (this.tenants.length === 0) {
      if (this.selectedProperty === "UNASSIGNED") {
        this.showEmptyState("list.noUnassigned");
      } else {
        this.showEmptyState("list.noTenantsForProperty", { property: this.selectedProperty });
      }
      return;
    }

    // Properties cache is already loaded in loadTenantsForProperty
    // Helper: get room key for a tenant in the selected property
    const getRoomKey = (tenant) => {
      if (this.selectedProperty === "UNASSIGNED") return "";
      const prop = (tenant.properties || []).find((p) => {
        const id = typeof p === "object" ? p.propertyId : p;
        return id === this.selectedProperty;
      });
      return (prop && typeof prop === "object" && prop.room) ? prop.room : "";
    };

    // Sort: active-with-room (grouped by room) → active-no-room → outdated-with-room (grouped by room) → outdated-no-room
    const sortedTenants = [...this.tenants].sort((a, b) => {
      const aIsOutdated = this.isTenantOutdated(a, this.selectedProperty);
      const bIsOutdated = this.isTenantOutdated(b, this.selectedProperty);
      const aRoom = getRoomKey(a);
      const bRoom = getRoomKey(b);

      if (aIsOutdated !== bIsOutdated) return aIsOutdated ? 1 : -1;
      if (!!aRoom !== !!bRoom) return aRoom ? -1 : 1;
      return aRoom.localeCompare(bRoom);
    });

    // Group tenants by roommate relationships
    const tenantGroups = this.groupTenantsByRoommates(sortedTenants);

    let html = "";
    tenantGroups.forEach((group) => {
      if (group.length > 1) {
        // Render roommate pair grouped together in the list
        html += this.renderRoommateRowGroup(group);
      } else {
        html += this.renderTenantRow(group[0]);
      }
    });

    container.innerHTML = html;
    this._listState = { type: "table" };

    // Update registered tenants badge
    this.updateRegisteredTenantsBadge();

    // Add row/detail panel styles if not already present
    this.addTenantRowStyles();

    // Setup todo badge hover listeners
    this.setupTodoBadgeListeners();

    // Keep whichever tenant is currently open in the detail panel selected
    // (e.g. after an edit/save refresh); fall back to the first tenant in
    // the list so the panel is never left showing stale/removed data.
    const stillPresent = sortedTenants.find((t) => t._id === this.selectedTenantId);
    const tenantToShow = stillPresent || sortedTenants[0];
    this.showTenantDetailPanel(tenantToShow);
    // Keep the URL in sync with whichever tenant actually ends up shown —
    // otherwise a fresh property selection (or a /tenants/<property-slug>
    // deep-link with no tenant segment) leaves the address bar pointing at
    // the property root even though a specific tenant is visible on screen.
    // On phones the list is what's on screen until a tenant is tapped, and a
    // tenant URL would reopen that tenant's edit form on refresh.
    if (tenantToShow && (!isMobileViewport() || this.isMobileTenantDetailOpen())) {
      this.syncTenantUrl(tenantToShow);
    }
  }

  groupTenantsByRoommates(tenants) {
    const groups = [];
    const processed = new Set();

    tenants.forEach((tenant) => {
      if (processed.has(tenant._id)) return;

      const group = [
        tenant,
        ...this.getCurrentRoommates(tenant, tenants).filter(
          (roommate) => !processed.has(roommate._id),
        ),
      ];
      group.forEach((member) => processed.add(member._id));
      groups.push(group);
    });

    return groups;
  }

  // Tenants in `tenants` who room with `tenant`: the one their profile
  // links to, plus anyone whose profile links to them. A link between a
  // tenant who has moved out and one who still lives there doesn't count:
  // they stopped being roommates when one left (the backend also removes
  // such links when either tenant is saved).
  getCurrentRoommates(tenant, tenants = this.tenants) {
    const idOf = (ref) => String(ref?._id || ref || "");
    const linkedId = idOf(tenant.roommateId);
    return tenants.filter(
      (other) =>
        other._id !== tenant._id &&
        (other._id === linkedId || idOf(other.roommateId) === tenant._id) &&
        this.isRoommateLinkCurrent(tenant, other),
    );
  }

  // False when exactly one of the two has moved out of the property they
  // share (or, sharing none, out of everywhere they stay). Mirrors
  // isStaleRoommateLink() in the backend's utils/roommates.ts.
  isRoommateLinkCurrent(a, b) {
    const propertyIds = (tenant) =>
      (tenant.properties || []).map((p) => (typeof p === "object" ? p.propertyId : p));
    const bIds = new Set(propertyIds(b));
    const shared = propertyIds(a).filter((id) => bIds.has(id));
    const movedOut = (tenant) => {
      const ids = shared.length > 0 ? shared : propertyIds(tenant);
      return ids.length > 0 ? ids.every((id) => this.isTenantOutdated(tenant, id)) : null;
    };
    const aOut = movedOut(a);
    const bOut = movedOut(b);
    return aOut === null || bOut === null || aOut === bOut;
  }

  // Resolves room/move-in/move-out/rent for `tenant` within the selected
  // property. Shared by the compact row and the detail panel so the two
  // views can never disagree on what "room info" means.
  computeTenantDisplayInfo(tenant) {
    let roomInfo = t("list.noProperty");
    let roomRaw = "";
    let moveInDate = "N/A";
    let moveOutDate = "N/A";
    const rentAmount = this.getEffectiveRent(tenant) || "N/A";

    if (this.selectedProperty !== "UNASSIGNED") {
      const propertyInfo = tenant.properties?.find((prop) => {
        const propId = typeof prop === "object" ? prop.propertyId : prop;
        return propId === this.selectedProperty;
      });
      if (propertyInfo && typeof propertyInfo === "object") {
        // Sync legacy flat fields from roomAssignments if needed
        if (propertyInfo.roomAssignments?.length > 0) {
          this.syncLegacyFieldsFromRoomAssignments(propertyInfo);
        }
        roomRaw = propertyInfo.room || "";
        roomInfo = propertyInfo.room
          ? getRoomTypeDisplayName(propertyInfo.room)
          : t("list.noRoom");
        if (propertyInfo.moveinDate) {
          const date = new Date(propertyInfo.moveinDate);
          moveInDate = `${date.getDate().toString().padStart(2, "0")}/${(
            date.getMonth() + 1
          )
            .toString()
            .padStart(2, "0")}/${date.getFullYear()}`;
        }
        if (propertyInfo.moveoutDate) {
          const date = new Date(propertyInfo.moveoutDate);
          moveOutDate = `${date.getDate().toString().padStart(2, "0")}/${(
            date.getMonth() + 1
          )
            .toString()
            .padStart(2, "0")}/${date.getFullYear()}`;
        }
      } else {
        roomInfo = t("list.noRoom");
      }
    }

    return { roomInfo, roomRaw, moveInDate, moveOutDate, rentAmount };
  }

  // Compact list row for the master-detail left panel. Full tenant detail
  // (doc thumbnails, FIN/passport/DOB/etc., notes) is intentionally NOT
  // duplicated here — same tenant object, shown in the right-hand detail
  // panel once the row is selected (see renderTenantDetailContent()).
  renderTenantRow(tenant) {
    const registrationStatus =
      tenant.registrationStatus ||
      (tenant.isRegistered ? "registered" : "unregistered");
    const isMainTenant = this.hasMainTenantProperty(tenant);
    const isOutdated = this.isTenantOutdated(tenant, this.selectedProperty);
    const isSelected = tenant._id === this.selectedTenantId;
    const isExportChecked = this.selectedTenantIds.has(tenant._id);
    const isExportEligible =
      registrationStatus === "registered" || registrationStatus === "pending";
    const { roomInfo, roomRaw, moveInDate, moveOutDate, rentAmount } =
      this.computeTenantDisplayInfo(tenant);

    let propertyChip = "";
    if (this._globalSearchActive) {
      const firstProp = (tenant.properties || [])[0];
      const propId = typeof firstProp === "object" ? firstProp?.propertyId : firstProp;
      if (propId) {
        propertyChip = `<span class="badge bg-light text-dark border" style="font-size:0.6rem;">${this.escapeHtml(propId)}</span>`;
      }
    }

    const avatarHtml = tenant.avatar
      ? `<img src="${this.getOptimizedAvatarUrl(tenant.avatar, "small")}" alt="${this.escapeHtml(tenant.name)}" class="tm-row-thumb" style="object-fit: cover;">`
      : `<div class="tm-row-thumb bg-secondary d-flex align-items-center justify-content-center text-white fw-bold">${this.escapeHtml(tenant.name.charAt(0).toUpperCase())}</div>`;

    // Compact "label over value" cell used for Rent / Move-in / Move-out.
    // Always rendered, even with no data, so every card keeps the same
    // shape — missing data shows a muted dash instead of hiding the field.
    const statCell = (label, value) => `
              <div class="tm-row-stat">
                <div class="tm-row-stat-label">${label}</div>
                <div class="tm-row-stat-value${value ? "" : " tm-row-stat-empty"}">${value ? value : "–"}</div>
              </div>`;

    // Same idea for the two subsidy flags: always show both fields, with an
    // explicit "Standard" state rather than omitting the field when unset.
    const subsidyCell = (icon, label, active) => `
              <div class="tm-row-stat">
                <div class="tm-row-stat-label"><i class="bi ${icon}"></i> ${label}</div>
                <div class="tm-row-stat-value${active ? " tm-row-stat-positive" : " tm-row-stat-empty"}">${active ? t("row.subsidized") : t("row.standard")}</div>
              </div>`;

    const rentDisplay = typeof rentAmount === "number" ? `$${rentAmount.toFixed(2)}` : null;
    const isCleaningSubsidized = tenant.cleaningFee === 0;
    const isUtilitySubsidized = !!tenant.isUtilitySubsidized;

    return `
      <div class="tm-row tenant-detail-card${isSelected ? " tm-row-selected" : ""}${isOutdated ? " tm-row-outdated" : ""}${isExportChecked ? " tenant-card-selected" : ""}"
           data-tenant-id="${tenant._id}"
           onclick="tenantManager.selectTenantForDetail('${tenant._id}')">
        <div class="tenant-select-check${isExportEligible ? "" : " disabled"}${isExportChecked ? " checked" : ""}"
            title="${isExportEligible ? t("row.selectForExport") : t("row.notEligibleExport")}"
            onclick="event.stopPropagation();${isExportEligible ? ` tenantManager.toggleTenantSelection('${tenant._id}', this.closest('.tenant-detail-card'));` : ""}">
          <i class="bi bi-check-lg"></i>
        </div>

        <div class="tm-row-top">
          ${avatarHtml}
          <div class="flex-grow-1" style="min-width: 0;">
            <div class="d-flex align-items-center justify-content-between gap-1">
              <div class="d-flex align-items-center gap-1" style="min-width: 0;">
                <span class="fw-semibold small text-truncate">${this.escapeHtml(tenant.name)}</span>
                ${tenant.nickname ? `<small class="text-muted text-truncate">（${this.escapeHtml(tenant.nickname)}）</small>` : ""}
              </div>
              <div class="d-flex gap-1 align-items-center flex-shrink-0">
                ${isMainTenant ? `<span class="badge bg-primary" style="font-size:0.6rem;">${t("row.main")}</span>` : ""}
                ${isOutdated ? `<span class="badge bg-secondary" style="font-size:0.6rem;">${t("row.movedOut")}</span>` : ""}
              </div>
            </div>
            <div class="small text-muted text-truncate">${this.escapeHtml(tenant.phoneNumber || t("row.noPhone"))}</div>
          </div>
          <button type="button" class="btn btn-sm btn-link text-secondary p-0 tm-row-edit-btn" title="${t("row.editTenant")}"
                  onclick="event.stopPropagation(); tenantManager.editTenant('${tenant._id}')">
            <i class="bi bi-pencil"></i>
          </button>
        </div>

        <div class="d-flex flex-wrap gap-1 align-items-center tm-row-badges">
          ${this.getRegistrationStatusBadge(registrationStatus)}
          ${roomRaw ? `<span class="badge" style="font-size:0.6rem;${getRoomTypeBadgeStyle(roomRaw)}">${this.escapeHtml(roomInfo)}</span>` : ""}
          ${propertyChip}
          ${this.renderTenantTodoBadge(tenant)}
        </div>

        <div class="tm-row-stats">
          ${statCell(t("row.rent"), rentDisplay)}
          ${statCell(t("row.moveIn"), moveInDate !== "N/A" ? this.escapeHtml(moveInDate) : null)}
          ${statCell(t("row.moveOut"), moveOutDate !== "N/A" ? this.escapeHtml(moveOutDate) : null)}
        </div>
        <div class="tm-row-stats tm-row-stats-2">
          ${subsidyCell("bi-brush", t("row.cleaning"), isCleaningSubsidized)}
          ${subsidyCell("bi-lightning-charge", t("row.utility"), isUtilitySubsidized)}
        </div>

        <div class="d-flex gap-1 tm-row-docs">
          ${this.renderDocThumb(tenant.passportPics, "passport", "bi-passport", t("row.passport"), "sm")}
          ${this.renderDocThumb(tenant.visaPics, "visa", "bi-credit-card", t("row.pass"), "sm")}
        </div>
      </div>`;
  }

  // Wraps a roommate pair's rows in a lightweight grouping container so
  // they stay visually together in the list.
  renderRoommateRowGroup(group) {
    const isOutdated = group.every((t) =>
      this.isTenantOutdated(t, this.selectedProperty),
    );

    let html = `
      <div class="tm-roommate-group${isOutdated ? " tm-roommate-group-outdated" : ""}">
        <div class="tm-roommate-group-label"><i class="bi bi-people-fill me-1"></i>${t("row.roommates")}</div>
    `;

    group.forEach((tenant) => {
      html += this.renderTenantRow(tenant);
    });

    html += `</div>`;

    return html;
  }

  // Full rich preview for the right-hand detail panel — shows every tenant
  // field, grouped into sections (contact, identity, tenancy, financial,
  // property/room history, tasks, notes, signature). Empty fields render a
  // muted dash rather than being hidden, so every tenant has the same shape.
  // Panel header (avatar/name/Edit/Copy/Delete) is set separately by
  // showTenantDetailPanel().
  renderTenantDetailContent(tenant) {
    const registrationStatus =
      tenant.registrationStatus ||
      (tenant.isRegistered ? "registered" : "unregistered");
    const isMainTenant = this.hasMainTenantProperty(tenant);
    const isOutdated = this.isTenantOutdated(tenant, this.selectedProperty);
    const { roomInfo, moveInDate, moveOutDate, rentAmount } = this.computeTenantDisplayInfo(tenant);

    const roommates = this.getCurrentRoommates(tenant);
    // A linked roommate outside this list can't be checked for move-out,
    // so fall back to the name the API sent with the link
    const linkedId = String(tenant.roommateId?._id || tenant.roommateId || "");
    const linkedInList = this.tenants.some((t) => t._id === linkedId);
    const roommateName = roommates.length
      ? roommates.map((r) => r.name).join(", ")
      : (!linkedInList && tenant.roommateId?.name) || null;

    const currentProp = (tenant.properties || []).find((p) => {
      const id = typeof p === "object" ? p.propertyId : p;
      return id === this.selectedProperty;
    });

    const money = (v) => (typeof v === "number" ? `$${v.toFixed(2)}` : null);
    const yesNo = (v) => (v ? tc("yes") : tc("no"));

    const field = (label, value, copyVal) => {
      if (value === undefined || value === null || value === "") {
        return `<div class="tm-detail-field"><div class="tm-detail-label">${label}</div><div class="tm-detail-value text-muted">-</div></div>`;
      }
      const copy = copyVal !== undefined ? copyVal : value;
      return `<div class="tm-detail-field"><div class="tm-detail-label">${label}</div><div class="tm-detail-value prop-copy-val" data-copy="${this.escapeHtml(String(copy))}" title="${tc("clickToCopy")}" onclick="event.stopPropagation();copyToClipboardInline(this)">${value}</div></div>`;
    };

    const section = (icon, title, body) => `
        <div class="tm-detail-section">
          <div class="tm-detail-section-title"><i class="bi ${icon} me-1"></i>${title}</div>
          ${body}
        </div>`;

    let age = null;
    if (tenant.dateOfBirth) {
      const dob = new Date(tenant.dateOfBirth);
      if (!isNaN(dob.getTime())) {
        const now = new Date();
        age = now.getFullYear() - dob.getFullYear();
        if (now < new Date(now.getFullYear(), dob.getMonth(), dob.getDate())) age--;
      }
    }

    // Deposit receiver is stored as an investorId — show "ID - Name" once the
    // investor list has been fetched (see ensureInvestorsCache()).
    let depositReceiverDisplay = null;
    if (tenant.depositReceiver) {
      const inv = (this.investorsCache || []).find((i) => i.investorId === tenant.depositReceiver);
      depositReceiverDisplay = this.escapeHtml(inv ? `${inv.investorId} - ${inv.name}` : tenant.depositReceiver);
    }

    const utilities = [
      ["usesElectricity", t("detail.electricity"), "bi-lightning-charge"],
      ["usesWater", t("detail.water"), "bi-droplet"],
      ["usesGas", t("detail.gas"), "bi-fire"],
    ]
      .map(([key, label, icon]) => {
        const uses = tenant[key] !== false; // schema default is true
        return `<span class="badge ${uses ? "bg-success-subtle text-success-emphasis" : "bg-light text-muted text-decoration-line-through"} border"><i class="bi ${icon} me-1"></i>${label}</span>`;
      })
      .join(" ");

    // Every property association with its full room-assignment history and
    // leave plans — the compact row only shows the selected property.
    const propertiesHtml = (tenant.properties || [])
      .map((p) => {
        if (typeof p !== "object") {
          return `<div class="tm-detail-prop"><div class="fw-semibold">${this.escapeHtml(p)}</div></div>`;
        }
        const info = this.getPropertyInfo(p.propertyId);
        const title = info
          ? `${p.propertyId} - ${info.address || ""}${info.unit ? `, ${info.unit}` : ""}`
          : p.propertyId;
        let assignments = p.roomAssignments || [];
        if (assignments.length === 0 && p.room) {
          assignments = [{ room: p.room, moveinDate: p.moveinDate, moveoutDate: p.moveoutDate, noAircon: p.noAircon }];
        }
        const assignmentsHtml = assignments.length
          ? `<table class="table table-sm mb-0 tm-detail-table">
              <thead><tr><th>${t("detail.room")}</th><th>${t("detail.moveIn")}</th><th>${t("detail.moveOut")}</th><th>${t("detail.rent")}</th><th>${t("detail.aircon")}</th></tr></thead>
              <tbody>${assignments
                .map((ra) => `
                <tr class="${ra.moveoutDate ? "" : "table-success"}">
                  <td>${ra.room ? this.escapeHtml(getRoomTypeDisplayName(ra.room)) : "-"}</td>
                  <td>${this.formatDate(ra.moveinDate) || "-"}</td>
                  <td>${this.formatDate(ra.moveoutDate) || `<span class="text-muted">${t("detail.ongoing")}</span>`}</td>
                  <td>${money(ra.rent) || "-"}</td>
                  <td>${ra.noAircon ? `<span class="text-danger">${tc("no")}</span>` : tc("yes")}</td>
                </tr>`)
                .join("")}</tbody>
            </table>`
          : `<div class="text-muted small">${t("detail.noRoomAssignment")}</div>`;
        const leaves = p.leavePlans || [];
        const leavesHtml = leaves.length
          ? `<div class="small mt-2"><span class="tm-detail-label d-block">${t("detail.leavePlans")}</span>${leaves
              .map((lp) => `<div><i class="bi bi-airplane me-1"></i>${this.formatDate(lp.startDate)} → ${this.formatDate(lp.endDate)}${lp.reason ? ` <span class="text-muted">(${this.escapeHtml(lp.reason)})</span>` : ""}</div>`)
              .join("")}</div>`
          : "";
        return `
          <div class="tm-detail-prop${p.propertyId === this.selectedProperty ? " tm-detail-prop-current" : ""}">
            <div class="d-flex align-items-center gap-2 mb-2 flex-wrap">
              <span class="fw-semibold">${this.escapeHtml(title)}</span>
              ${p.isMainTenant ? `<span class="badge bg-primary">${t("detail.mainTenant")}</span>` : ""}
              ${p.propertyId === this.selectedProperty ? `<span class="badge bg-light text-dark border">${t("detail.currentView")}</span>` : ""}
            </div>
            <div class="table-responsive">${assignmentsHtml}</div>
            ${leavesHtml}
          </div>`;
      })
      .join("");

    const todos = tenant.todos || [];
    const todosHtml = todos.length
      ? `<ul class="list-unstyled mb-0">${todos
          .map((todo) => `
            <li class="d-flex gap-2 mb-1">
              <i class="bi ${todo.completed ? "bi-check-square-fill text-success" : "bi-square text-muted"}"></i>
              <div>
                <span class="${todo.completed ? "text-decoration-line-through text-muted" : ""}">${this.escapeHtml(todo.text)}</span>
                ${todo.completed && (todo.completedBy || todo.completedAt) ? `<div class="text-muted" style="font-size:0.75rem;">${t("detail.completed")}${todo.completedBy ? t("detail.completedBy", { name: todo.completedBy }) : ""}${todo.completedAt ? t("detail.completedOn", { date: this.formatDate(todo.completedAt) }) : ""}</div>` : ""}
              </div>
            </li>`)
          .join("")}</ul>`
      : `<div class="text-muted small">${t("detail.noTasks")}</div>`;

    return `
      <div class="p-4">
        <div class="d-flex gap-1 align-items-center mb-3 flex-wrap">
          ${isMainTenant ? `<span class="badge bg-primary">${t("detail.mainTenant")}</span>` : ""}
          ${isOutdated ? `<span class="badge bg-secondary"><i class="bi bi-box-arrow-right me-1"></i>${t("row.movedOut")}</span>` : ""}
          ${this.getRegistrationStatusBadge(registrationStatus)}
          ${tenant.cleaningFee === 0 ? `<span class="badge bg-warning text-dark"><i class="bi bi-brush me-1"></i>${t("detail.subsidizedCleaning")}</span>` : ""}
          ${tenant.isUtilitySubsidized ? `<span class="badge bg-warning text-dark"><i class="bi bi-lightning-charge me-1"></i>${t("detail.utilitySubsidized")}</span>` : ""}
          ${tenant.isHouseCleaner ? `<span class="badge bg-info"><i class="bi bi-brush me-1"></i>${t("detail.houseCleaner")}</span>` : ""}
          ${tenant.properties && tenant.properties.length > 1 ? `<span class="badge bg-info">${t("detail.propertyCount", { count: tenant.properties.length })}</span>` : ""}
          ${renderTenantSocialBadges(tenant)}
          ${roommates.map((roommate) => `<button type="button" class="badge bg-light text-dark border" style="cursor:pointer;" onclick="event.stopPropagation();tenantManager.selectTenantForDetail('${roommate._id}')" title="${t("detail.viewRoommate")}"><i class="bi bi-arrow-left-right me-1"></i>${t("detail.roommateBadge", { name: roommate.name })}</button>`).join("")}
        </div>

        ${section("bi-person-lines-fill", t("detail.contact"), `
          <div class="tm-detail-grid">
            ${field(t("detail.phone"), tenant.phoneNumber ? this.escapeHtml(tenant.phoneNumber) : null)}
            ${field(t("detail.email"), tenant.email ? this.escapeHtml(tenant.email) : null)}
            ${field(t("detail.nickname"), tenant.nickname ? this.escapeHtml(tenant.nickname) : null)}
            ${field(t("detail.facebook"), tenant.facebookUrl ? `<span class="text-break">${this.escapeHtml(tenant.facebookUrl)}</span>` : null, tenant.facebookUrl)}
          </div>`)}

        ${section("bi-images", t("detail.documents"), `
          <div class="d-flex gap-2 tenant-doc-thumbs" style="max-width: 260px;">
            ${this.renderDocThumb(tenant.passportPics, "passport", "bi-passport", t("row.passport"))}
            ${this.renderDocThumb(tenant.visaPics, "visa", "bi-credit-card", t("row.pass"))}
          </div>`)}

        ${section("bi-person-vcard", t("detail.identity"), `
          <div class="tm-detail-grid">
            ${field(t("detail.fin"), tenant.fin ? this.escapeHtml(tenant.fin) : null)}
            ${field(t("detail.passport"), tenant.passportNumber ? this.escapeHtml(tenant.passportNumber) : null)}
            ${field(t("detail.dob"), tenant.dateOfBirth ? `${this.formatDate(tenant.dateOfBirth)}${age !== null ? ` <small class="text-muted">${t("detail.age", { age })}</small>` : ""}` : null, this.formatDate(tenant.dateOfBirth))}
            ${field(t("detail.gender"), tenant.gender ? this.escapeHtml(this.genderLabel(tenant.gender)) : null)}
            ${field(t("detail.passType"), tenant.passType ? this.escapeHtml(tenant.passType) : null)}
            ${field(t("detail.passIssueDate"), tenant.passIssueDate ? this.formatDate(tenant.passIssueDate) : null)}
            ${field(t("detail.visaIssueDate"), tenant.visaIssueDate ? this.formatDate(tenant.visaIssueDate) : null)}
            ${field(t("detail.industry"), tenant.industry ? this.escapeHtml(tenant.industry) : null)}
            ${field(t("detail.university"), tenant.university ? this.escapeHtml(tenant.university) : null)}
          </div>`)}

        ${section("bi-door-open", t("detail.tenancy"), `
          <div class="tm-detail-grid">
            ${field(t("detail.room"), this.escapeHtml(roomInfo))}
            ${field(t("detail.rent"), money(rentAmount) || rentAmount, typeof rentAmount === "number" ? rentAmount : undefined)}
            ${field(t("detail.moveIn"), moveInDate !== "N/A" ? this.escapeHtml(moveInDate) : null)}
            ${field(t("detail.moveOut"), moveOutDate !== "N/A" ? this.escapeHtml(moveOutDate) : null)}
            ${field(t("detail.aircon"), currentProp && typeof currentProp === "object" ? (currentProp.noAircon ? t("detail.noAircon") : tc("yes")) : null)}
            ${field(t("detail.mainTenant"), yesNo(isMainTenant))}
            ${field(t("detail.roommate"), roommateName ? this.escapeHtml(roommateName) : null)}
            ${field(t("detail.houseCleaner"), yesNo(tenant.isHouseCleaner))}
          </div>`)}

        ${section("bi-cash-coin", t("detail.financial"), `
          <div class="tm-detail-grid mb-2">
            ${field(t("detail.deposit"), money(tenant.deposit), tenant.deposit)}
            ${field(t("detail.depositReceiver"), depositReceiverDisplay, tenant.depositReceiver)}
            ${field(t("detail.cleaningFee"), money(tenant.cleaningFee), tenant.cleaningFee)}
            ${field(t("detail.utilitySubsidized"), yesNo(tenant.isUtilitySubsidized))}
          </div>
          <div class="tm-detail-label">${t("detail.utilitiesUsed")}</div>
          <div class="d-flex gap-1 flex-wrap">${utilities}</div>`)}

        ${section("bi-building", t("detail.propertiesHistory", { count: (tenant.properties || []).length }),
          propertiesHtml || `<div class="text-muted small">${t("detail.notAssigned")}</div>`)}

        ${section("bi-list-task", t("detail.tasks", { pending: todos.filter((todo) => !todo.completed).length, total: todos.length }), todosHtml)}

        ${section("bi-sticky", t("detail.notes"),
          tenant.notes && tenant.notes.trim()
            ? `<div class="text-muted" style="white-space: pre-wrap; font-size:0.9em;">${this.escapeHtml(tenant.notes.trim())}</div>`
            : `<div class="text-muted small">${t("detail.noNotes")}</div>`)}

        ${isMainTenant || tenant.signature
          ? section("bi-pen", t("detail.signature"),
            tenant.signature
              ? `<img src="${this.normalizeImageUrl(tenant.signature)}" alt="${t("detail.signature")}" class="tm-detail-signature" loading="lazy" onclick="event.stopPropagation();window.open(this.src, '_blank')">`
              : `<div class="text-muted small">${t("detail.noSignature")}</div>`)
          : ""}

        <div class="text-muted pt-2 border-top" style="font-size:0.75rem;">
          ${tenant.createdAt ? t("detail.created", { date: this.formatDate(tenant.createdAt) }) : ""}${tenant.updatedAt ? t("detail.updated", { date: this.formatDate(tenant.updatedAt) }) : ""}
        </div>
      </div>`;
  }

  // Populates the always-mounted right-hand detail panel with `tenant`'s
  // data (or an empty-state placeholder when called with null/undefined),
  // and syncs the list panel's row highlight to match. Pure render — no
  // mobile-nav side effects, so CRUD refreshes can call this without
  // yanking a mobile view that's currently showing the list.
  showTenantDetailPanel(tenant) {
    this.selectedTenantId = tenant?._id || null;
    this.highlightSelectedTenantRow();

    const headerContent = document.getElementById("tenantDetailHeaderContent");
    const headerActions = document.getElementById("tenantDetailHeaderActions");
    const body = document.getElementById("tenantDetailBody");
    if (!body) return;

    const footer = document.getElementById("tenantDetailFooter");

    if (!tenant) {
      if (headerContent) {
        headerContent.innerHTML = `<i class="bi bi-people"></i><h5 class="mb-0 fw-bold text-truncate">${t("page.listTitle")}</h5>`;
      }
      if (headerActions) headerActions.innerHTML = "";
      if (footer) footer.innerHTML = "";
      body.innerHTML = `
        <div class="text-center text-muted py-5">
          <i class="bi bi-person-lines-fill fs-1 d-block mb-3"></i>
          <p class="fs-5">${t("list.noTenants")}</p>
        </div>`;
      return;
    }

    if (headerContent) {
      const avatarHtml = tenant.avatar
        ? `<img src="${this.getOptimizedAvatarUrl(tenant.avatar, "small")}" alt="${this.escapeHtml(tenant.name)}" class="rounded-circle" style="width: 32px; height: 32px; object-fit: cover; flex-shrink: 0;">`
        : `<div class="rounded-circle bg-white bg-opacity-25 d-flex align-items-center justify-content-center fw-bold flex-shrink-0" style="width: 32px; height: 32px; font-size: 14px;">${this.escapeHtml(tenant.name.charAt(0).toUpperCase())}</div>`;
      headerContent.innerHTML = `
        ${avatarHtml}
        <h5 class="mb-0 fw-bold text-truncate">${this.escapeHtml(tenant.name)}${tenant.nickname ? ` <small class="fw-normal opacity-75">（${this.escapeHtml(tenant.nickname)}）</small>` : ""}</h5>`;
    }
    if (headerActions) {
      headerActions.innerHTML = `
        <button type="button" class="btn btn-sm btn-light" title="${t("detail.editTenant")}" onclick="tenantManager.editTenant('${tenant._id}')"><i class="bi bi-pencil"></i></button>
        <button type="button" class="btn btn-sm btn-light" title="${t("detail.copyDetails")}" onclick="tenantManager.copyTenantDetails('${tenant._id}', this)"><i class="bi bi-clipboard"></i></button>
        <button type="button" class="btn btn-sm btn-outline-light" title="${t("detail.deleteTenant")}" onclick="tenantManager.deleteTenant('${tenant._id}')"><i class="bi bi-trash"></i></button>`;
    }
    // Phone bottom bar (hidden on desktop): same actions, within thumb reach.
    if (footer) {
      footer.innerHTML = `
        <button type="button" class="btn btn-light border tm-footer-icon" title="${t("detail.copyDetails")}" aria-label="${t("detail.copyDetails")}" onclick="tenantManager.copyTenantDetails('${tenant._id}', this)"><i class="bi bi-clipboard"></i></button>
        <button type="button" class="btn btn-light border text-danger tm-footer-icon" title="${t("detail.deleteTenant")}" aria-label="${t("detail.deleteTenant")}" onclick="tenantManager.deleteTenant('${tenant._id}')"><i class="bi bi-trash"></i></button>
        <button type="button" class="btn btn-primary tm-footer-main" onclick="tenantManager.editTenant('${tenant._id}')"><i class="bi bi-pencil-square me-1"></i>${t("detail.editTenant")}</button>`;
    }

    // A different tenant starts at the top on phones (desktop keeps its scroll).
    if (isMobileViewport() && this._detailShownTenantId !== tenant._id) body.scrollTop = 0;
    this._detailShownTenantId = tenant._id;

    body.innerHTML = this.renderTenantDetailContent(tenant);

    // Deposit receiver is an investorId; fetch investors once so the panel
    // can show their name, then re-render if this tenant is still selected.
    if (tenant.depositReceiver && !this.investorsCache) {
      this.ensureInvestorsCache().then(() => {
        if (this.selectedTenantId === tenant._id) {
          body.innerHTML = this.renderTenantDetailContent(tenant);
        }
      });
    }
  }

  async ensureInvestorsCache() {
    if (this.investorsCache) return this.investorsCache;
    if (!this._investorsCachePromise) {
      this._investorsCachePromise = API.get(API_CONFIG.ENDPOINTS.INVESTORS)
        .then((r) => r.json())
        .then((result) => {
          this.investorsCache = result.success && result.data ? result.data : [];
          return this.investorsCache;
        })
        .catch((error) => {
          console.error("Error loading investors for detail panel:", error);
          this.investorsCache = [];
          return this.investorsCache;
        })
        .finally(() => {
          this._investorsCachePromise = null;
        });
    }
    return this._investorsCachePromise;
  }

  // Row-click entry point: selects `tenantId` into the detail panel and, on
  // mobile, switches the stacked layout from list-view to detail-view.
  selectTenantForDetail(tenantId) {
    const tenant = this.tenants.find((t) => t._id === tenantId);
    if (!tenant) return;
    this.syncTenantUrl(tenant);
    this.showTenantDetailPanel(tenant);
    this.enterMobileTenantDetailView();
  }

  highlightSelectedTenantRow() {
    document.querySelectorAll(".tm-row").forEach((row) => {
      row.classList.toggle("tm-row-selected", row.dataset.tenantId === this.selectedTenantId);
    });
  }

  // ─── Phone layout ─────────────────────────────────────────────────────────
  // Below 768px the tenant list fills the page, a tenant opens full-screen
  // on top, and the add/edit modal goes full-screen (see the #tmLayout and
  // #tenantModal media queries in dashboard.html). Wired on every screen
  // size but only visible on phones.
  setupMobileUx() {
    document.getElementById("tmMobileAddBtn")?.addEventListener("click", () => window.tenantManager?.showAddTenantModal());
    document.getElementById("tmMobileMenuBtn")?.addEventListener("click", () => this.openMobileListMenu());
    document.getElementById("tmPickerToggleBtn")?.addEventListener("click", () => this.togglePropertyPickerGrid());

    const modalEl = document.getElementById("tenantModal");
    const form = document.getElementById("tenantForm");
    const body = modalEl?.querySelector(".modal-body");
    if (!modalEl || !form || !body) return;

    this._modalSecNav = createSectionNav({ mount: body, scrollEl: body, root: form });
    applyMobileInputHints(form);

    // Right before the first interaction the form still shows the tenant as
    // loaded: that's the reference "no changes" is measured against
    const markTouched = () => {
      if (this._tenantFormTouched) return;
      this._tenantSavedSignature = this.tenantFormSignature();
      this._tenantFormTouched = true;
    };
    ["pointerdown", "keydown"].forEach((type) => modalEl.addEventListener(type, markTouched, true));

    // Some fields change without an input event (pickers, photos, room
    // assignments), so also re-check after any interaction in the modal,
    // once the page's own handlers have run
    let queued = false;
    ["input", "change", "click", "keyup"].forEach((type) =>
      modalEl.addEventListener(type, () => {
        if (queued) return;
        queued = true;
        setTimeout(() => {
          queued = false;
          this.checkForChanges();
        }, 0);
      }, true),
    );

    modalEl.addEventListener("show.bs.modal", () => {
      this._tenantFormTouched = false;
      this._tenantSavedSignature = null;
      this.checkForChanges();
      if (isMobileViewport()) {
        mobileLayers.open("tm-modal", () => this.handleTenantModalBack());
      }
    });
    modalEl.addEventListener("shown.bs.modal", () => this._modalSecNav?.reset());
    modalEl.addEventListener("hidden.bs.modal", () => mobileLayers.close("tm-modal"));
  }

  // Whether the form differs from the tenant as loaded
  hasUnsavedTenantChanges() {
    const signature = this.tenantFormSignature();
    return signature === null || signature !== this._tenantSavedSignature;
  }

  // Back gesture while the add/edit modal is open on a phone.
  handleTenantModalBack() {
    if (this.hasUnsavedTenantChanges() && !confirm(tText("msg.discardChanges"))) {
      return false;
    }
    window.bootstrap?.Modal.getInstance(document.getElementById("tenantModal"))?.hide();
    return true;
  }

  isMobileTenantDetailOpen() {
    return !!document.getElementById("tmLayout")?.classList.contains("tm-mobile-detail-active");
  }

  // Swaps the mobile stacked layout from list-view to detail-view. No-op
  // visually at desktop widths, where both columns are always side by side.
  enterMobileTenantDetailView() {
    document.getElementById("tmLayout")?.classList.add("tm-mobile-detail-active");
    if (!isMobileViewport()) return;
    mobileLayers.open("tm-detail", () => {
      this.exitMobileTenantDetailView();
      return true;
    });
  }

  exitMobileTenantDetailView() {
    const layout = document.getElementById("tmLayout");
    if (!layout?.classList.contains("tm-mobile-detail-active")) return Promise.resolve();
    layout.classList.remove("tm-mobile-detail-active");
    if (!isMobileViewport()) return Promise.resolve();
    // Point the URL back at the property (list) once the history entry for
    // the tenant view is gone, so a refresh doesn't open a tenant.
    return mobileLayers.close("tm-detail").then(() => this.syncPropertyUrl());
  }

  syncPropertyUrl() {
    const property = this.properties.find((p) => p.propertyId === this.selectedProperty);
    if (property && window.SlugUtils) {
      window.appRouter?.replace(`/tenants/${window.SlugUtils.propertySlug(property)}`);
    }
  }

  // Phone property picker: one swipeable row by default, full grid on demand.
  togglePropertyPickerGrid(expand) {
    const card = document.getElementById("tmPropertyPickerCard");
    const btn = document.getElementById("tmPickerToggleBtn");
    if (!card) return;
    const expanded = card.classList.toggle("tm-picker-expanded", expand);
    if (btn) {
      btn.setAttribute("aria-expanded", String(expanded));
      btn.innerHTML = expanded
        ? `<i class="bi bi-chevron-up me-1"></i><span data-i18n="tenants.page.showLess">${t("page.showLess")}</span>`
        : `<i class="bi bi-grid-3x3-gap me-1"></i><span data-i18n="tenants.page.seeAll">${t("page.seeAll")}</span>`;
    }
    if (!expanded) this.scrollSelectedPropertyCardIntoView();
  }

  // Centers the selected property in the phone strip (no vertical scroll).
  scrollSelectedPropertyCardIntoView({ smooth = true } = {}) {
    if (!isMobileViewport()) return;
    const strip = document.getElementById("tenantPropertyCards");
    const card = strip?.querySelector(`.property-card-compact[data-property-id="${CSS.escape(String(this.selectedProperty || ""))}"]`);
    if (!strip || !card || strip.scrollWidth <= strip.clientWidth) return;
    const left = card.offsetLeft - strip.offsetLeft - (strip.clientWidth - card.offsetWidth) / 2;
    strip.scrollTo({ left: Math.max(0, left), behavior: smooth ? "smooth" : "auto" });
  }

  // After picking a property on a phone: fold the grid back into the strip
  // and bring the tenant list into view.
  afterMobilePropertyPick() {
    if (!isMobileViewport()) return;
    const card = document.getElementById("tmPropertyPickerCard");
    if (card?.classList.contains("tm-picker-expanded")) {
      this.togglePropertyPickerGrid(false);
      document.getElementById("tmListCard")?.scrollIntoView({ behavior: "smooth", block: "start" });
    } else {
      this.scrollSelectedPropertyCardIntoView();
    }
  }

  // Phone "⋯" sheet for the list: built from the desktop Copy/Excel menus and
  // PDF/ZIP buttons, so it always offers exactly what they offer.
  openMobileListMenu() {
    const isShown = (el) => el && el.style.display !== "none" && el.closest("li")?.style.display !== "none";
    const iconOf = (el) => Array.from(el.querySelector("i.bi")?.classList || []).find((c) => c.startsWith("bi-"));
    const labelOf = (el) => el.textContent.replace(/\s+/g, " ").trim();
    const fromMenu = (buttonId) =>
      Array.from(document.querySelectorAll(`[aria-labelledby="${buttonId}"] .dropdown-item`))
        .filter(isShown)
        .map((el) => ({ icon: iconOf(el), label: labelOf(el), hint: el.title || "", onClick: () => el.click() }));

    const exportButtons = ["generateTenantPdfBtn", "generateTenantPdfNoBriefingBtn", "generateTenantZipBtn"]
      .map((id) => document.getElementById(id))
      .filter(isShown)
      .map((el) => ({ icon: iconOf(el), label: labelOf(el), hint: tText("menu.selectedTenantsHint"), onClick: () => el.click() }));

    const actions = [];
    if (exportButtons.length) {
      actions.push(...exportButtons);
      if (this.selectedTenantIds.size) {
        actions.push({ icon: "bi-x-circle", label: tText("page.clearSelection"), onClick: () => this.clearTenantSelection() });
      }
      actions.push("divider");
    }
    actions.push(...fromMenu("tenantCopyDropdownButton"), "divider", ...fromMenu("tenantExcelDropdownButton"));

    openActionSheet({ title: tText("page.listTitle"), actions });
  }

  renderDocThumb(pics, type, icon, label, size) {
    const hasPics = Array.isArray(pics) && pics.length > 0;
    const count = hasPics ? pics.length : 0;
    const url = hasPics ? this.normalizeImageUrl(pics[0]) : null;
    const sizeClass = size === "sm" ? " tenant-doc-thumb-sm" : "";

    return `
                <div class="tenant-doc-thumb${sizeClass}${hasPics ? "" : " tenant-doc-thumb-empty"}"
                    title="${hasPics ? t("row.docUploaded", { label, count }) : t("row.docNotUploaded", { label })}"
                    ${hasPics ? `onclick="event.stopPropagation();window.open('${url}', '_blank')"` : ""}>
                    ${hasPics
        ? `<img src="${url}" alt="${label}" loading="lazy" onerror="this.closest('.tenant-doc-thumb').classList.add('tenant-doc-thumb-broken')">`
        : `<i class="bi ${icon}"></i>`
      }
                    ${hasPics && count > 1 ? `<span class="tenant-doc-thumb-count">${count}</span>` : ""}
                    <span class="tenant-doc-thumb-label">
                        <i class="bi ${hasPics ? "bi-check-circle-fill text-success" : "bi-x-circle-fill text-danger"}"></i> ${label}
                    </span>
                </div>`;
  }

  addTenantRowStyles() {
    if (!document.getElementById("tenant-row-styles")) {
      const style = document.createElement("style");
      style.id = "tenant-row-styles";
      style.textContent = `
                .tm-row {
                    display: flex;
                    flex-direction: column;
                    position: relative;
                    cursor: pointer;
                    border-radius: 10px;
                    padding: 10px;
                    margin-bottom: 6px;
                    border: 1px solid transparent;
                    background: white;
                    transition: background 0.15s, border-color 0.15s;
                }
                .tm-row-top {
                    display: flex;
                    align-items: flex-start;
                    gap: 10px;
                }
                .tm-row-thumb {
                    width: 44px;
                    height: 44px;
                    border-radius: 50%;
                    flex-shrink: 0;
                }
                .tm-row:hover {
                    background: #eef1ff;
                }
                .tm-row-badges {
                    margin-top: 8px;
                    min-height: 22px;
                    flex-wrap: nowrap;
                    overflow-x: auto;
                    scrollbar-width: none;
                }
                .tm-row-badges::-webkit-scrollbar {
                    display: none;
                }
                .tm-row-badges > * {
                    flex-shrink: 0;
                }
                .tm-row-stats {
                    display: grid;
                    grid-template-columns: repeat(3, 1fr);
                    gap: 2px 6px;
                    margin-top: 8px;
                    padding-top: 8px;
                    border-top: 1px dashed #edf0f3;
                }
                .tm-row-stats-2 {
                    grid-template-columns: repeat(2, 1fr);
                    border-top: none;
                    padding-top: 0;
                    margin-top: 6px;
                }
                .tm-row-stat-label {
                    font-size: 0.58rem;
                    text-transform: uppercase;
                    letter-spacing: 0.02em;
                    color: #9aa0a6;
                    font-weight: 600;
                    white-space: nowrap;
                    overflow: hidden;
                    text-overflow: ellipsis;
                }
                .tm-row-stat-value {
                    font-size: 0.74rem;
                    font-weight: 600;
                    color: #212529;
                    white-space: nowrap;
                    overflow: hidden;
                    text-overflow: ellipsis;
                }
                .tm-row-stat-empty {
                    color: #ced4da;
                    font-weight: 400;
                }
                .tm-row-stat-positive {
                    color: #a86b00;
                }
                .tm-row-docs {
                    margin-top: 8px;
                }
                .tenant-doc-thumb-sm {
                    height: 52px;
                }
                .tenant-doc-thumb-sm.tenant-doc-thumb-empty {
                    font-size: 1.05rem;
                }
                .tenant-doc-thumb-sm .tenant-doc-thumb-label {
                    font-size: 0.55rem;
                }
                .tenant-doc-thumb-sm .tenant-doc-thumb-count {
                    font-size: 0.55rem;
                    padding: 1px 4px;
                }
                .tm-row-selected {
                    background: #e0e7ff;
                    border-color: #667eea;
                }
                .tm-row.tenant-card-selected {
                    border: 2px solid #0d6efd !important;
                    box-shadow: 0 0 0 3px rgba(13,110,253,0.15);
                }
                .tm-row-outdated > *:not(.tenant-select-check),
                .tm-row-outdated .tm-row-top > *:not(.tm-row-edit-btn) {
                    opacity: 0.55;
                }
                .tm-row-outdated .tm-row-top {
                    opacity: 1;
                }
                .tm-row-edit-btn {
                    opacity: 0;
                    transition: opacity 0.15s;
                    align-self: center;
                }
                .tm-row:hover .tm-row-edit-btn,
                .tm-row-edit-btn:focus {
                    opacity: 1;
                }
                .tm-roommate-group {
                    border-left: 3px solid #9C27B0;
                    background: rgba(156, 39, 176, 0.05);
                    border-radius: 8px;
                    padding: 6px 6px 0 8px;
                    margin-bottom: 6px;
                }
                .tm-roommate-group-label {
                    font-size: 0.65rem;
                    font-weight: 700;
                    color: #9C27B0;
                    text-transform: uppercase;
                    letter-spacing: 0.03em;
                    margin-bottom: 4px;
                    padding-left: 2px;
                }
                .tm-roommate-group .tm-row {
                    background: white;
                }
                .tm-roommate-group-outdated {
                    border-left-color: #9e9e9e;
                    background: rgba(158,158,158,0.06);
                }
                .tm-roommate-group-outdated .tm-roommate-group-label {
                    color: #757575;
                }
                .tm-detail-grid {
                    display: grid;
                    grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
                    gap: 0.75rem 1.5rem;
                }
                .tm-detail-label {
                    font-size: 0.72rem;
                    text-transform: uppercase;
                    letter-spacing: 0.03em;
                    color: #6c757d;
                    font-weight: 600;
                    margin-bottom: 2px;
                }
                .tm-detail-value {
                    font-size: 0.95rem;
                }
                .tm-detail-section {
                    margin-bottom: 1.25rem;
                    padding-bottom: 1rem;
                    border-bottom: 1px solid #edf0f3;
                }
                .tm-detail-section:last-of-type {
                    border-bottom: none;
                }
                .tm-detail-section-title {
                    font-size: 0.8rem;
                    font-weight: 700;
                    text-transform: uppercase;
                    letter-spacing: 0.04em;
                    color: #6f42c1;
                    margin-bottom: 0.6rem;
                }
                .tm-detail-prop {
                    border: 1px solid #edf0f3;
                    border-radius: 8px;
                    padding: 10px 12px;
                    margin-bottom: 8px;
                }
                .tm-detail-prop-current {
                    border-color: #b9a6e6;
                    background: rgba(111,66,193,0.03);
                }
                .tm-detail-table {
                    font-size: 0.85rem;
                }
                .tm-detail-table th {
                    font-size: 0.7rem;
                    text-transform: uppercase;
                    color: #6c757d;
                    font-weight: 600;
                }
                .tm-detail-signature {
                    max-width: 240px;
                    max-height: 100px;
                    border: 1px solid #dee2e6;
                    border-radius: 6px;
                    background: white;
                    padding: 4px;
                    cursor: pointer;
                }
                .prop-copy-val {
                    border-radius: 4px;
                    padding: 1px 3px;
                    transition: background 0.15s, color 0.15s;
                    cursor: pointer;
                }
                .prop-copy-val:hover {
                    background: #e9f0ff;
                    color: #0d6efd;
                }
                .tenant-select-check {
                    position: absolute;
                    top: 8px;
                    left: 8px;
                    width: 26px;
                    height: 26px;
                    border-radius: 50%;
                    background: rgba(255,255,255,0.92);
                    border: 2px solid #adb5bd;
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    cursor: pointer;
                    z-index: 5;
                    transition: transform 0.18s cubic-bezier(0.34, 1.56, 0.64, 1), background-color 0.18s ease, border-color 0.18s ease, box-shadow 0.18s ease;
                }
                .tenant-select-check i {
                    font-size: 0.8rem;
                    color: transparent;
                    transition: color 0.15s ease;
                }
                .tenant-select-check:hover {
                    border-color: #0d6efd;
                    transform: scale(1.18);
                    box-shadow: 0 2px 6px rgba(13,110,253,0.35);
                }
                .tenant-select-check.checked {
                    background: #0d6efd;
                    border-color: #0d6efd;
                    transform: scale(1.05);
                }
                .tenant-select-check.checked i {
                    color: #fff;
                }
                .tenant-select-check.disabled {
                    opacity: 0.35;
                    cursor: not-allowed;
                    pointer-events: none;
                }
                @keyframes tenantCardPop {
                    0% { transform: scale(1); }
                    40% { transform: scale(1.045); }
                    100% { transform: scale(1); }
                }
                .tenant-card-pop {
                    animation: tenantCardPop 0.28s ease;
                }
                @keyframes tenantCopyPulse {
                    0% { transform: scale(1); }
                    35% { transform: scale(1.08); }
                    100% { transform: scale(1); }
                }
                .tenant-copy-btn-success {
                    animation: tenantCopyPulse 0.35s ease;
                    color: #fff !important;
                    background-color: #198754 !important;
                    border-color: #198754 !important;
                }
                .tenant-todo-badge {
                    position: relative;
                    display: inline-flex;
                    align-items: center;
                    gap: 0.25rem;
                    font-size: 0.75rem;
                    padding: 0.25rem 0.5rem;
                    border-radius: 0.25rem;
                    transition: all 0.2s ease;
                }
                .tenant-todo-badge:hover {
                    transform: scale(1.05);
                    box-shadow: 0 2px 4px rgba(0,0,0,0.2);
                }
                .tenant-todo-popover {
                    position: absolute;
                    top: calc(100% + 8px);
                    right: 0;
                    background: white;
                    border: 1px solid #dee2e6;
                    border-radius: 0.5rem;
                    box-shadow: 0 4px 12px rgba(0,0,0,0.15);
                    z-index: 1000;
                    min-width: 250px;
                    max-width: 350px;
                    animation: fadeIn 0.2s ease;
                }
                @keyframes fadeIn {
                    from {
                        opacity: 0;
                        transform: translateY(-5px);
                    }
                    to {
                        opacity: 1;
                        transform: translateY(0);
                    }
                }
                .tenant-todo-popover .popover-header {
                    background: #f8f9fa;
                    border-bottom: 1px solid #dee2e6;
                    padding: 0.75rem 1rem;
                    font-weight: 600;
                    font-size: 0.875rem;
                    border-radius: 0.5rem 0.5rem 0 0;
                }
                .tenant-todo-popover .popover-body {
                    padding: 0.75rem 1rem;
                    max-height: 300px;
                    overflow-y: auto;
                }
                .tenant-todo-popover .todo-item {
                    padding: 0.5rem 0;
                    font-size: 0.875rem;
                    line-height: 1.4;
                    color: #212529;
                    border-bottom: 1px solid #f0f0f0;
                }
                .tenant-todo-popover .todo-item:last-child {
                    border-bottom: none;
                    padding-bottom: 0;
                }
                .tenant-todo-popover .todo-completion-info {
                    font-size: 0.75rem;
                    color: #6c757d;
                    margin-top: 0.25rem;
                    font-style: italic;
                }
                .tenant-doc-thumbs {
                    width: 100%;
                }
                .tenant-doc-thumb {
                    position: relative;
                    flex: 1 1 0;
                    height: 64px;
                    border-radius: 6px;
                    border: 1px solid #dee2e6;
                    overflow: hidden;
                    cursor: pointer;
                    background: #f8f9fa;
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    transition: transform 0.15s ease, box-shadow 0.15s ease;
                }
                .tenant-doc-thumb:hover {
                    transform: translateY(-2px);
                    box-shadow: 0 4px 8px rgba(0,0,0,0.15);
                }
                .tenant-doc-thumb img {
                    width: 100%;
                    height: 100%;
                    object-fit: cover;
                }
                .tenant-doc-thumb-broken img {
                    display: none;
                }
                .tenant-doc-thumb-empty {
                    cursor: default;
                    border-style: dashed;
                    color: #ced4da;
                    font-size: 1.4rem;
                }
                .tenant-doc-thumb-empty:hover {
                    transform: none;
                    box-shadow: none;
                }
                .tenant-doc-thumb-count {
                    position: absolute;
                    top: 3px;
                    right: 3px;
                    background: #0d6efd;
                    color: #fff;
                    font-size: 0.6rem;
                    line-height: 1;
                    border-radius: 8px;
                    padding: 2px 5px;
                }
                .tenant-doc-thumb-label {
                    position: absolute;
                    bottom: 0;
                    left: 0;
                    right: 0;
                    font-size: 0.6rem;
                    text-align: center;
                    padding: 1px 0;
                    background: rgba(255,255,255,0.9);
                    white-space: nowrap;
                    overflow: hidden;
                    text-overflow: ellipsis;
                }
            `;
      document.head.appendChild(style);
    }
  }

  renderTenantCardItem(tenant) {
    const registrationStatus =
      tenant.registrationStatus ||
      (tenant.isRegistered ? "registered" : "unregistered");
    const isMainTenant = this.hasMainTenantProperty(tenant);

    // Find room info for this tenant
    const roomInfo =
      tenant.properties &&
        tenant.properties.length > 0 &&
        typeof tenant.properties[0] === "object"
        ? tenant.properties[0].room
          ? getRoomTypeDisplayName(tenant.properties[0].room)
          : "No room"
        : "No room";

    return `
            <div class="list-group-item">
                <div class="d-flex align-items-start gap-3">
                    <div class="flex-shrink-0">
                        ${tenant.avatar
        ? `<img src="${this.getOptimizedAvatarUrl(
          tenant.avatar,
          "small",
        )}" alt="${this.escapeHtml(
          tenant.name,
        )}" class="rounded-circle" style="width: 48px; height: 48px; object-fit: cover;">`
        : `<div class="rounded-circle bg-secondary d-flex align-items-center justify-content-center text-white fw-bold" style="width: 48px; height: 48px; font-size: 18px;">${this.escapeHtml(
          tenant.name.charAt(0).toUpperCase(),
        )}</div>`
      }
                    </div>
                    <div class="flex-grow-1 min-w-0">
                        <div class="d-flex justify-content-between align-items-start mb-1">
                            <div>
                                <h6 class="mb-0">${this.escapeHtml(
        tenant.name,
      )}</h6>
                                <small class="text-muted">${this.escapeHtml(
        tenant.phoneNumber || "No phone",
      )}</small>
                            </div>
                            <div class="d-flex gap-1 align-items-center">
                                ${this.renderTenantTodoBadge(tenant)}
                                ${isMainTenant
        ? '<span class="badge bg-primary">Main</span>'
        : ""
      }
                            </div>
                        </div>
                        <div class="small text-muted mb-2">
                            <div><strong>FIN:</strong> ${this.escapeHtml(tenant.fin) || "-"
      }</div>
                            <div><strong>Passport:</strong> ${this.escapeHtml(
        tenant.passportNumber,
      )}</div>
                            <div><strong>Room:</strong> ${this.escapeHtml(
        roomInfo,
      )}</div>
                        </div>
                        <div class="d-flex gap-1 align-items-center mb-2">
                            ${this.getRegistrationStatusBadge(
        registrationStatus,
      )}
                            ${tenant.properties && tenant.properties.length > 1
        ? `<span class="badge bg-info">${tenant.properties.length} properties</span>`
        : ""
      }
                        </div>
                        <div class="btn-group btn-group-sm w-100" role="group">
                            <button class="btn btn-outline-primary" onclick="tenantManager.editTenant('${tenant._id
      }')">
                                <i class="bi bi-pencil"></i> Edit
                            </button>
                            <button class="btn btn-outline-danger" onclick="tenantManager.deleteTenant('${tenant._id
      }')">
                                <i class="bi bi-trash"></i> Delete
                            </button>
                        </div>
                    </div>
                </div>
            </div>
        `;
  }

  addPropertyTenantCardStyles() {
    if (!document.getElementById("property-tenant-card-styles")) {
      const style = document.createElement("style");
      style.id = "property-tenant-card-styles";
      style.textContent = `
                .property-tenant-card {
                    transition: transform 0.2s ease, box-shadow 0.2s ease;
                    border: 1px solid #dee2e6;
                }
                .property-tenant-card:hover {
                    transform: translateY(-4px);
                    box-shadow: 0 8px 16px rgba(0,0,0,0.15) !important;
                }
                .property-tenant-card .list-group-item {
                    border-left: none;
                    border-right: none;
                    transition: background-color 0.2s ease;
                }
                .property-tenant-card .list-group-item:hover {
                    background-color: #f8f9fa;
                }
                .property-tenant-card .list-group-item:first-child {
                    border-top: none;
                }
                .property-tenant-card .list-group-item:last-child {
                    border-bottom: none;
                }
                .tenant-list-body {
                    transition: max-height 0.3s ease, opacity 0.3s ease;
                    overflow: hidden;
                }
            `;
      document.head.appendChild(style);
    }
  }

  togglePropertyCard(propertyId) {
    // Find the card element
    const card = document.querySelector(
      `.property-tenant-card[data-property-id="${propertyId}"]`,
    );
    if (!card) return;

    // Find the tenant list body and footer within this card
    const tenantListBody = card.querySelector(".tenant-list-body");
    const cardFooter = card.querySelector(".tenant-card-footer");
    const chevron = card.querySelector(".tenant-card-chevron");

    if (!tenantListBody || !cardFooter || !chevron) return;

    // Toggle visibility
    const isExpanded = tenantListBody.style.display !== "none";

    if (isExpanded) {
      // Collapse
      tenantListBody.style.display = "none";
      cardFooter.style.display = "none";
      chevron.style.transform = "rotate(0deg)";
    } else {
      // Expand
      tenantListBody.style.display = "block";
      cardFooter.style.display = "block";
      chevron.style.transform = "rotate(180deg)";
    }
  }

  groupTenantsByProperty(tenants) {
    const grouped = {};

    tenants.forEach((tenant) => {
      const tenantProperties = tenant.properties || [];

      if (tenantProperties.length === 0) {
        // Handle tenants with no properties
        if (!grouped["No Property Assigned"]) {
          grouped["No Property Assigned"] = [];
        }
        grouped["No Property Assigned"].push(tenant);
      } else {
        // Group by each property the tenant is assigned to
        tenantProperties.forEach((prop) => {
          let propertyId;

          if (typeof prop === "object" && prop.propertyId) {
            propertyId = prop.propertyId;
          } else if (typeof prop === "string") {
            propertyId = prop;
          } else {
            propertyId = prop._id || "Unknown Property";
          }

          if (!grouped[propertyId]) {
            grouped[propertyId] = [];
          }
          grouped[propertyId].push(tenant);
        });
      }
    });

    return grouped;
  }

  updateRegisteredTenantsBadge() {
    const badge = document.getElementById("registeredTenantsBadge");
    if (!badge) return;

    // Count registered tenants
    const registeredCount = this.tenants.filter((tenant) => {
      const status =
        tenant.registrationStatus ||
        (tenant.isRegistered ? "registered" : "unregistered");
      return status === "registered";
    }).length;

    // Update badge text
    badge.textContent = tText("page.registeredCount", { count: registeredCount });

    // Total + active (not past their move-out date) tenant counts
    const totalCount = this.tenants.length;
    const activeCount = this.tenants.filter(
      (tenant) => !this.isTenantOutdated(tenant, this.selectedProperty),
    ).length;

    const totalBadge = document.getElementById("totalTenantsBadge");
    if (totalBadge) totalBadge.textContent = tText("page.totalCount", { count: totalCount });

    const activeBadge = document.getElementById("activeTenantsBadge");
    if (activeBadge) activeBadge.textContent = tText("page.activeCount", { count: activeCount });

    // Show/hide PDF + ZIP buttons: only when a real property is selected and eligible tenants exist
    const eligibleCount = this.tenants.filter((t) => {
      const s = t.registrationStatus || (t.isRegistered ? "registered" : "unregistered");
      return s === "registered" || s === "pending";
    }).length;
    const showDocBtns = this.selectedProperty && this.selectedProperty !== "UNASSIGNED" && eligibleCount > 0;

    const pdfBtn = document.getElementById("generateTenantPdfBtn");
    if (pdfBtn) {
      pdfBtn.style.display = showDocBtns ? "inline-flex" : "none";
      if (showDocBtns) pdfBtn.title = tText("menu.pdfEligibleTitle", { count: eligibleCount });
    }
    const pdfNoBriefingBtn = document.getElementById("generateTenantPdfNoBriefingBtn");
    if (pdfNoBriefingBtn) {
      pdfNoBriefingBtn.style.display = showDocBtns ? "inline-flex" : "none";
      if (showDocBtns) pdfNoBriefingBtn.title = tText("menu.pdfNoCoverEligibleTitle", { count: eligibleCount });
    }
    const zipBtn = document.getElementById("generateTenantZipBtn");
    if (zipBtn) {
      zipBtn.style.display = showDocBtns ? "inline-flex" : "none";
      if (showDocBtns) zipBtn.title = tText("menu.zipEligibleTitle", { count: eligibleCount });
    }

    const fbBadgesEl = document.getElementById("tenantFbGroupBadges");
    if (fbBadgesEl) {
      const selectedPropertyData =
        this.selectedProperty && this.selectedProperty !== "UNASSIGNED"
          ? this.properties.find((p) => p.propertyId === this.selectedProperty)
          : null;
      const tenantFacebookGroup = selectedPropertyData?.tenantFacebookGroup;
      const adminFacebookGroup = selectedPropertyData?.adminFacebookGroup;
      const tenantGroupMeta = getGroupLinkMeta(tenantFacebookGroup);
      fbBadgesEl.innerHTML = `
        ${tenantFacebookGroup ? `<a href="${this.escapeHtml(tenantFacebookGroup)}" onclick="event.preventDefault(); openTenantFbGroup(this);" data-fb-url="${this.escapeHtml(tenantFacebookGroup)}" class="badge text-decoration-none" style="background-color:${tenantGroupMeta.color};color:#fff;" title="${t("groups.tenantGroupTitle", { brand: tenantGroupMeta.brand })}"><i class="bi ${tenantGroupMeta.icon} me-1"></i>${t("groups.tenantGroup")}</a>` : ""}
        ${adminFacebookGroup ? `<a href="${this.escapeHtml(adminFacebookGroup)}" target="_blank" rel="noopener noreferrer" class="badge bg-dark text-decoration-none" title="${t("groups.adminGroupTitle")}"><i class="bi bi-facebook me-1"></i>${t("groups.adminGroup")}</a>` : ""}
      `;
    }

    this.updateTenantSelectionBar();
  }

  // Toggle a single tenant card's checked/export-selected state, with a small pop animation
  toggleTenantSelection(tenantId, cardEl) {
    const wasSelected = this.selectedTenantIds.has(tenantId);
    if (wasSelected) {
      this.selectedTenantIds.delete(tenantId);
    } else {
      this.selectedTenantIds.add(tenantId);
    }

    if (cardEl) {
      const nowSelected = !wasSelected;
      cardEl.classList.toggle("tenant-card-selected", nowSelected);
      const check = cardEl.querySelector(".tenant-select-check");
      if (check) check.classList.toggle("checked", nowSelected);

      if (nowSelected) {
        cardEl.classList.remove("tenant-card-pop");
        void cardEl.offsetWidth; // restart animation
        cardEl.classList.add("tenant-card-pop");
        setTimeout(() => cardEl.classList.remove("tenant-card-pop"), 300);
      }
    }

    this.updateTenantSelectionBar();
  }

  clearTenantSelection() {
    this.selectedTenantIds.clear();
    document.querySelectorAll(".tenant-detail-card.tenant-card-selected").forEach((el) => {
      el.classList.remove("tenant-card-selected");
      const check = el.querySelector(".tenant-select-check");
      if (check) check.classList.remove("checked");
    });
    this.updateTenantSelectionBar();
  }

  // Reflects the current selection count in the toolbar badge and PDF/ZIP button labels.
  // With 0 selected, PDF/ZIP export ALL eligible tenants (previous behavior); with 1+, only the selection.
  updateTenantSelectionBar() {
    const count = this.selectedTenantIds.size;

    const bar = document.getElementById("tenantSelectionBar");
    if (bar) bar.style.display = count > 0 ? "inline-flex" : "none";
    const countEl = document.getElementById("tenantSelectionCount");
    if (countEl) countEl.textContent = tText("page.selectedCount", { count });

    const suffix = count > 0 ? ` (${count})` : "";

    const pdfBtn = document.getElementById("generateTenantPdfBtn");
    if (pdfBtn && pdfBtn.style.display !== "none") {
      pdfBtn.innerHTML = `<i class="bi bi-file-earmark-pdf me-1"></i> ${t("menu.pdf")}${suffix}`;
      pdfBtn.title = count > 0
        ? tText("menu.pdfSelectedTitle", { count })
        : tText("menu.pdfAllTitle");
    }

    const pdfNoBriefingBtn = document.getElementById("generateTenantPdfNoBriefingBtn");
    if (pdfNoBriefingBtn && pdfNoBriefingBtn.style.display !== "none") {
      pdfNoBriefingBtn.innerHTML = `<i class="bi bi-file-earmark-pdf me-1"></i> ${t("menu.pdfNoCover")}${suffix}`;
      pdfNoBriefingBtn.title = count > 0
        ? tText("menu.pdfNoCoverSelectedTitle", { count })
        : tText("menu.pdfNoCoverAllTitle");
    }

    const zipBtn = document.getElementById("generateTenantZipBtn");
    if (zipBtn && zipBtn.style.display !== "none") {
      zipBtn.innerHTML = `<i class="bi bi-file-earmark-zip me-1"></i> ${t("menu.zip")}${suffix}`;
      zipBtn.title = count > 0
        ? tText("menu.zipSelectedTitle", { count })
        : tText("menu.zipAllTitle");
    }
  }

  async generateTenantListZIP() {
    if (!this.selectedProperty || this.selectedProperty === "UNASSIGNED") {
      alert(tText("msg.selectPropertyFirst"));
      return;
    }

    const btn = document.getElementById("generateTenantZipBtn");
    const originalHtml = btn ? btn.innerHTML : "";
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = `<span class="spinner-border spinner-border-sm me-1"></span> ${t("menu.generating")}`;
    }

    const selectedTenantIds = Array.from(this.selectedTenantIds);

    try {
      const response = await API.post(
        `${API_CONFIG.ENDPOINTS.TENANTS}/generate-zip`,
        {
          propertyId: this.selectedProperty,
          ...(selectedTenantIds.length > 0 ? { tenantIds: selectedTenantIds } : {}),
        },
      );

      if (!response.ok) {
        const err = await response.json().catch(() => ({}));
        throw new Error(err.error || `Server error ${response.status}`);
      }

      const xFilename = response.headers.get("X-ZIP-Filename");
      const disposition = response.headers.get("Content-Disposition") || "";
      let filename = "tenant-list.zip";
      if (xFilename) {
        filename = decodeURIComponent(xFilename);
      } else {
        const match = disposition.match(/filename="?([^"]+)"?/);
        if (match) filename = match[1];
      }

      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      console.error("ZIP generation error:", err);
      alert(tText("msg.zipFailed", { error: err.message }));
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = originalHtml;
      }
    }
  }

  // One-time <style> injection for the full-screen PDF export overlay — the toolbar
  // button's spinner alone is too small/easy to miss during the several-second
  // image-fetching + PDF-render round trip, so a blocking overlay makes it obvious.
  addPdfExportOverlayStyles() {
    if (document.getElementById("pdf-export-overlay-styles")) return;
    const style = document.createElement("style");
    style.id = "pdf-export-overlay-styles";
    style.textContent = `
      .pdf-export-overlay {
        display: none;
        position: fixed;
        inset: 0;
        z-index: 100000;
        background: rgba(15, 23, 42, 0.55);
        backdrop-filter: blur(3px);
        -webkit-backdrop-filter: blur(3px);
        align-items: center;
        justify-content: center;
      }
      .pdf-export-overlay.active {
        display: flex;
      }
      .pdf-export-overlay-card {
        background: #fff;
        border-radius: 14px;
        padding: 28px 40px;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 14px;
        box-shadow: 0 16px 48px rgba(0, 0, 0, 0.3);
        min-width: 260px;
        text-align: center;
        animation: pdf-export-pop 0.18s ease-out;
      }
      .pdf-export-overlay-card .spinner-border {
        width: 2.75rem;
        height: 2.75rem;
        color: #dc3545;
      }
      .pdf-export-overlay-title {
        font-weight: 600;
        font-size: 0.95rem;
        color: #212529;
      }
      .pdf-export-overlay-sub {
        font-size: 0.8rem;
        color: #6c757d;
      }
      @keyframes pdf-export-pop {
        from { transform: scale(0.92); opacity: 0; }
        to { transform: scale(1); opacity: 1; }
      }
    `;
    document.head.appendChild(style);
  }

  showPdfExportOverlay(message = tText("menu.generatingPdf")) {
    this.addPdfExportOverlayStyles();
    let overlay = document.getElementById("pdfExportOverlay");
    if (!overlay) {
      overlay = document.createElement("div");
      overlay.id = "pdfExportOverlay";
      overlay.className = "pdf-export-overlay";
      overlay.innerHTML = `
        <div class="pdf-export-overlay-card">
          <div class="spinner-border" role="status"></div>
          <div class="pdf-export-overlay-title" data-role="pdf-export-title"></div>
          <div class="pdf-export-overlay-sub" data-i18n="tenants.menu.pleaseWait">${t("menu.pleaseWait")}</div>
        </div>
      `;
      document.body.appendChild(overlay);
    }
    const title = overlay.querySelector('[data-role="pdf-export-title"]');
    if (title) title.textContent = message;
    overlay.classList.add("active");
  }

  hidePdfExportOverlay() {
    const overlay = document.getElementById("pdfExportOverlay");
    if (overlay) overlay.classList.remove("active");
  }

  async generateTenantListPDF() {
    if (!this.selectedProperty || this.selectedProperty === "UNASSIGNED") {
      alert(tText("msg.selectPropertyFirst"));
      return;
    }

    // Build default header from property info
    const propertyInfo = this.getPropertyInfo(this.selectedProperty);
    const addressLine = propertyInfo
      ? `${propertyInfo.unit ? propertyInfo.unit + ", " : ""}${propertyInfo.address}${propertyInfo.postcode ? ", Singapore " + propertyInfo.postcode : ""}`
      : this.selectedProperty;

    // Pax count must mirror the backend's eligibility filter (registered/pending),
    // narrowed to the current selection when tenants are checked, so the prompt
    // shows exactly what will be printed on every page.
    const eligibleTenantIds = this.tenants
      .filter((t) => {
        const s = t.registrationStatus || (t.isRegistered ? "registered" : "unregistered");
        return s === "registered" || s === "pending";
      })
      .map((t) => t._id);
    const paxCount = this.selectedTenantIds.size > 0
      ? eligibleTenantIds.filter((id) => this.selectedTenantIds.has(id)).length
      : eligibleTenantIds.length;
    const defaultHeader = `${addressLine} - ${paxCount} pax`;

    const customHeader = window.prompt("PDF header (shown on every page):", defaultHeader);
    if (customHeader === null) return; // user cancelled

    const btn = document.getElementById("generateTenantPdfBtn");
    const originalHtml = btn ? btn.innerHTML : "";
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = `<span class="spinner-border spinner-border-sm me-1"></span> ${t("menu.generating")}`;
    }
    this.showPdfExportOverlay(tText("menu.generatingPdf"));

    const selectedTenantIds = Array.from(this.selectedTenantIds);

    try {
      const response = await API.post(
        `${API_CONFIG.ENDPOINTS.TENANTS}/generate-pdf`,
        {
          propertyId: this.selectedProperty,
          customHeader: customHeader.trim() || defaultHeader,
          ...(selectedTenantIds.length > 0 ? { tenantIds: selectedTenantIds } : {}),
        },
      );

      if (!response.ok) {
        const err = await response.json().catch(() => ({}));
        throw new Error(err.error || `Server error ${response.status}`);
      }

      // Get filename from header or fall back to a default
      const disposition = response.headers.get("Content-Disposition") || "";
      const xFilename = response.headers.get("X-PDF-Filename");
      let filename = "tenant-list.pdf";
      if (xFilename) {
        filename = decodeURIComponent(xFilename);
      } else {
        const match = disposition.match(/filename="?([^"]+)"?/);
        if (match) filename = match[1];
      }

      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      console.error("PDF generation error:", err);
      alert(tText("msg.pdfFailed", { error: err.message }));
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = originalHtml;
      }
      this.hidePdfExportOverlay();
    }
  }

  // Clone of generateTenantListPDF(), but tells the backend to omit the leading
  // briefing/summary page — everything else (header, sorting, selection) is identical.
  async generateTenantListPDFNoBriefing() {
    if (!this.selectedProperty || this.selectedProperty === "UNASSIGNED") {
      alert(tText("msg.selectPropertyFirst"));
      return;
    }

    // Build default header from property info
    const propertyInfo = this.getPropertyInfo(this.selectedProperty);
    const addressLine = propertyInfo
      ? `${propertyInfo.unit ? propertyInfo.unit + ", " : ""}${propertyInfo.address}${propertyInfo.postcode ? ", Singapore " + propertyInfo.postcode : ""}`
      : this.selectedProperty;

    // Pax count must mirror the backend's eligibility filter (registered/pending),
    // narrowed to the current selection when tenants are checked, so the prompt
    // shows exactly what will be printed on every page.
    const eligibleTenantIds = this.tenants
      .filter((t) => {
        const s = t.registrationStatus || (t.isRegistered ? "registered" : "unregistered");
        return s === "registered" || s === "pending";
      })
      .map((t) => t._id);
    const paxCount = this.selectedTenantIds.size > 0
      ? eligibleTenantIds.filter((id) => this.selectedTenantIds.has(id)).length
      : eligibleTenantIds.length;
    const defaultHeader = `${addressLine} - ${paxCount} pax`;

    const customHeader = window.prompt("PDF header (shown on every page):", defaultHeader);
    if (customHeader === null) return; // user cancelled

    const btn = document.getElementById("generateTenantPdfNoBriefingBtn");
    const originalHtml = btn ? btn.innerHTML : "";
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = `<span class="spinner-border spinner-border-sm me-1"></span> ${t("menu.generating")}`;
    }
    this.showPdfExportOverlay(tText("menu.generatingPdf"));

    const selectedTenantIds = Array.from(this.selectedTenantIds);

    try {
      const response = await API.post(
        `${API_CONFIG.ENDPOINTS.TENANTS}/generate-pdf`,
        {
          propertyId: this.selectedProperty,
          customHeader: customHeader.trim() || defaultHeader,
          skipBriefingPage: true,
          ...(selectedTenantIds.length > 0 ? { tenantIds: selectedTenantIds } : {}),
        },
      );

      if (!response.ok) {
        const err = await response.json().catch(() => ({}));
        throw new Error(err.error || `Server error ${response.status}`);
      }

      // Get filename from header or fall back to a default
      const disposition = response.headers.get("Content-Disposition") || "";
      const xFilename = response.headers.get("X-PDF-Filename");
      let filename = "tenant-list.pdf";
      if (xFilename) {
        filename = decodeURIComponent(xFilename);
      } else {
        const match = disposition.match(/filename="?([^"]+)"?/);
        if (match) filename = match[1];
      }

      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      console.error("PDF generation error:", err);
      alert(tText("msg.pdfFailed", { error: err.message }));
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = originalHtml;
      }
      this.hidePdfExportOverlay();
    }
  }

  // `key` is a tenants.* translation key; kept so a language switch can
  // redraw the same message.
  showEmptyState(key = "list.noTenants", options = undefined) {
    const container = document.getElementById("tenantsContainer");
    if (!container) return;
    this._listState = { type: "message", key, options };

    container.innerHTML = `
            <div class="text-center text-muted py-5">
                <i class="bi bi-people fs-1 d-block mb-3"></i>
                <p class="fs-5">${t(key, options)}</p>
            </div>
        `;
    this.showTenantDetailPanel(null);

    // Update badge to show 0 when empty
    this.updateRegisteredTenantsBadge();

    // Hide PDF + ZIP buttons when no tenants
    const pdfBtn = document.getElementById("generateTenantPdfBtn");
    if (pdfBtn) pdfBtn.style.display = "none";
    const pdfNoBriefingBtn = document.getElementById("generateTenantPdfNoBriefingBtn");
    if (pdfNoBriefingBtn) pdfNoBriefingBtn.style.display = "none";
    const zipBtn = document.getElementById("generateTenantZipBtn");
    if (zipBtn) zipBtn.style.display = "none";
  }

  async filterTenants(searchTerm) {
    const clearBtn = document.getElementById("tenantSearchClearBtn");
    if (clearBtn) clearBtn.style.display = searchTerm ? "inline-flex" : "none";

    if (!searchTerm.trim()) {
      this._globalSearchActive = false;
      this._hideSearchBanner();
      this._searchBanner = null;
      // Revert to property view
      if (!this.selectedProperty) return;
      if (this.selectedProperty === "UNASSIGNED") {
        await this.loadUnassignedTenants();
      } else {
        await this.loadTenantsForProperty(this.selectedProperty);
      }
      return;
    }

    // Global backend search across all tenants
    this._globalSearchActive = true;
    const container = document.getElementById("tenantsContainer");
    if (container) {
      this._listState = { type: "loading" };
      container.innerHTML = `
        <div class="d-flex align-items-center justify-content-center py-5 gap-2 text-muted">
          <span class="spinner-border spinner-border-sm"></span>
          <span data-i18n="tenants.list.searching">${t("list.searching")}</span>
        </div>`;
    }

    try {
      const params = new URLSearchParams({ search: searchTerm.trim(), limit: "200" });
      const response = await API.get(`${API_CONFIG.ENDPOINTS.TENANTS}?${params}`);
      const result = await response.json();
      const found = result.tenants || result.data || [];

      this._showSearchBanner(searchTerm.trim(), found.length);

      if (found.length === 0) {
        this.showEmptyState("list.noMatch", { term: searchTerm });
        return;
      }

      // Render results — each row shows a property chip. Deliberately keep
      // this.tenants pointed at the search results (rather than restoring
      // the previous property's list) so Edit/Copy/Delete/select on a
      // result keep working against the tenant actually shown; the next
      // property switch or cleared search reloads the real list anyway.
      this.tenants = found;
      this._globalSearchActive = true; // keep flag for renderTenantsTable
      await this.renderTenantsTable();
    } catch (err) {
      console.error("Global tenant search error:", err);
      if (container) {
        this._listState = null;
        container.innerHTML = `<div class="text-center text-danger py-4" data-i18n="tenants.list.searchFailed">${t("list.searchFailed")}</div>`;
      }
    }
  }

  _showSearchBanner(term, count) {
    this._searchBanner = { term, count };
    let banner = document.getElementById("tenantSearchBanner");
    if (!banner) {
      banner = document.createElement("div");
      banner.id = "tenantSearchBanner";
      banner.style.cssText = "padding:6px 16px 0;";
      const container = document.getElementById("tenantsContainer");
      container?.parentElement?.insertBefore(banner, container);
    }
    banner.innerHTML = `
      <div class="alert alert-info py-2 px-3 mb-2 d-flex align-items-center gap-2" style="font-size:13px;">
        <i class="bi bi-search"></i>
        <span>${t("list.searchBanner", { count, term })}</span>
        <button class="btn btn-sm btn-outline-secondary ms-auto py-0 px-2" style="font-size:11px;"
          onclick="document.getElementById('tenantSearchInput').value='';window.tenantManager?.filterTenants('')">
          ${t("page.clearSearch")}
        </button>
      </div>`;
  }

  _hideSearchBanner() {
    document.getElementById("tenantSearchBanner")?.remove();
  }

  showAddTenantModal() {
    // Check if a property is selected
    if (!this.selectedProperty || this.selectedProperty === "UNASSIGNED") {
      alert(tText("msg.selectPropertyBeforeAdding"));
      return;
    }
    this.showTenantModal();
  }

  async showTenantModal(tenant = null) {
    // Update modal title and button text
    const isEdit = !!tenant;
    document.getElementById("tenantModalTitle").textContent = isEdit
      ? tText("form.editTitle")
      : tText("form.addTitle");
    const submitBtn = document.getElementById("tenantSubmitBtn");
    submitBtn.innerHTML = isEdit
      ? `<i class="bi bi-person-check me-1"></i><span id="tenantSubmitText">${t("form.updateSubmit")}</span>`
      : `<i class="bi bi-person-plus me-1"></i><span id="tenantSubmitText">${t("form.addSubmit")}</span>`;

    // Reset and populate form
    const form = document.getElementById("tenantForm");
    if (form) {
      form.reset();

      // Store the tenant being edited (if any)
      form.setAttribute("data-tenant-id", tenant?._id || "");
      form.setAttribute("data-tenant-passport", tenant?.passportNumber || "");
      form.setAttribute("data-mode", isEdit ? "edit" : "add");

      // Start every open with an empty signature pad on the Draw tab
      this._resetSignaturePad();

      if (isEdit && tenant) {
        // Store original tenant data for change detection
        this.originalTenantData = {
          name: tenant.name || "",
          nickname: tenant.nickname || "",
          fin: tenant.fin || "",
          passIssueDate: tenant.passIssueDate || null,
          passportNumber: tenant.passportNumber || "",
          visaIssueDate: tenant.visaIssueDate || null,
          dateOfBirth: tenant.dateOfBirth || null,
          gender: tenant.gender || "",
          passType: tenant.passType || "",
          industry: tenant.industry || "",
          university: tenant.university || "",
          phoneNumber: tenant.phoneNumber || "",
          email: tenant.email || "",
          facebookUrl: tenant.facebookUrl || "",
          registrationStatus:
            tenant.registrationStatus ||
            (tenant.isRegistered ? "registered" : "unregistered"),
          properties: JSON.parse(JSON.stringify(tenant.properties || [])), // Deep copy
          passportPics: [
            ...(tenant.passportPics ||
              (tenant.passportPic ? [tenant.passportPic] : [])),
          ], // Copy array
          visaPics: [
            ...(tenant.visaPics || (tenant.visaPic ? [tenant.visaPic] : [])),
          ], // Copy array
          avatar: tenant.avatar || "",
          signature: tenant.signature || "",
          // New financial fields
          rent: tenant.rent || null,
          deposit: tenant.deposit || null,
          depositReceiver: tenant.depositReceiver || "",
          cleaningFee: tenant.cleaningFee || null,
          isUtilitySubsidized: tenant.isUtilitySubsidized || false,
          isHouseCleaner: tenant.isHouseCleaner || false,
          usesElectricity: tenant.usesElectricity ?? true,
          usesWater: tenant.usesWater ?? true,
          usesGas: tenant.usesGas ?? true,
          // Roommate relationship
          roommateId:
            typeof tenant.roommateId === "object"
              ? tenant.roommateId?._id || ""
              : tenant.roommateId || "",
          // Notes and todos
          notes: tenant.notes || "",
          todos: JSON.parse(JSON.stringify(tenant.todos || [])), // Deep copy
        };

        // Populate form with existing data
        document.getElementById("tenantName").value = tenant.name || "";
        document.getElementById("tenantNickname").value = tenant.nickname || "";
        document.getElementById("tenantFin").value = tenant.fin || "";
        document.getElementById("tenantPassIssueDate").value =
          tenant.passIssueDate ? new Date(tenant.passIssueDate).toISOString().split("T")[0] : "";
        document.getElementById("tenantPassport").value =
          tenant.passportNumber || "";
        document.getElementById("tenantVisaIssueDate").value =
          tenant.visaIssueDate ? new Date(tenant.visaIssueDate).toISOString().split("T")[0] : "";
        document.getElementById("tenantDateOfBirth").value =
          tenant.dateOfBirth ? new Date(tenant.dateOfBirth).toISOString().split("T")[0] : "";
        document.getElementById("tenantGender").value = tenant.gender || "";
        document.getElementById("tenantPassType").value = tenant.passType || "";
        document.getElementById("tenantIndustry").value = tenant.industry || "";
        document.getElementById("tenantUniversity").value = tenant.university || "";
        document.getElementById("tenantPhoneNumber").value =
          tenant.phoneNumber || "";
        document.getElementById("tenantEmail").value = tenant.email || "";
        document.getElementById("tenantFacebookUrl").value =
          tenant.facebookUrl || "";

        // Populate financial fields (except depositReceiver which is populated after investors are loaded)
        document.getElementById("tenantDeposit").value = tenant.deposit ?? "";
        document.getElementById("tenantCleaningFee").value =
          tenant.cleaningFee ?? "";
        this.updateCleaningFeeSubsidizedBadge();
        document.getElementById("tenantIsUtilitySubsidized").checked =
          tenant.isUtilitySubsidized || false;
        document.getElementById("tenantIsHouseCleaner").checked =
          tenant.isHouseCleaner || false;
        document.getElementById("tenantUsesElectricity").checked =
          tenant.usesElectricity ?? true;
        document.getElementById("tenantUsesWater").checked =
          tenant.usesWater ?? true;
        document.getElementById("tenantUsesGas").checked =
          tenant.usesGas ?? true;

        // Populate notes and todos
        document.getElementById("tenantNotes").value = tenant.notes || "";
        this.todos = tenant.todos || [];
        this.renderTodoList();

        // Set registration status (support backward compatibility)
        const registrationStatus =
          tenant.registrationStatus ||
          (tenant.isRegistered ? "registered" : "unregistered");
        this.setRegistrationStatus(registrationStatus);

        // Handle multiple images (with backward compatibility)
        this.passportPics =
          tenant.passportPics ||
          (tenant.passportPic ? [tenant.passportPic] : []);
        this.visaPics =
          tenant.visaPics || (tenant.visaPic ? [tenant.visaPic] : []);
        this.signature = tenant.signature || "";
        this.updateSignaturePreview();
        console.log("📋 Set passportPics:", this.passportPics);
        console.log("📋 Set visaPics:", this.visaPics);
        console.log("📋 Set signature:", this.signature);
        // Don't update gallery here - wait until modal is shown

        // Handle avatar
        this.avatar = tenant.avatar || "";
        this.updateAvatarPreview();

        // Set up properties - store full property objects with details including roomAssignments
        this.selectedPropertiesDetails = (tenant.properties || []).map(
          (prop) => {
            if (typeof prop === "object" && prop.propertyId) {
              // Handle roomAssignments - migrate from legacy if needed
              let roomAssignments = prop.roomAssignments || [];
              if (roomAssignments.length === 0 && prop.room && prop.moveinDate) {
                // Migrate from legacy single room/date fields
                roomAssignments = [{
                  id: `ra_${Date.now()}_${Math.random().toString(36).substring(2, 11)}`,
                  room: prop.room,
                  moveinDate: prop.moveinDate,
                  moveoutDate: prop.moveoutDate || "",
                  rent: tenant.rent || null,  // Use tenant's rent for legacy migration
                  noAircon: prop.noAircon || false
                }];
              }
              return {
                propertyId: prop.propertyId,
                isMainTenant: prop.isMainTenant || false,
                roomAssignments: roomAssignments,
                // Keep legacy fields for backward compatibility
                room: prop.room || "",
                moveinDate: prop.moveinDate || "",
                moveoutDate: prop.moveoutDate || "",
                noAircon: prop.noAircon || false,
                leavePlans: prop.leavePlans || []
              };
            } else {
              return {
                propertyId:
                  typeof prop === "string" ? prop : prop.propertyId || prop._id,
                isMainTenant: false,
                roomAssignments: [],
                room: "",
                moveinDate: "",
                moveoutDate: "",
                noAircon: false,
                leavePlans: []
              };
            }
          },
        );
        // Store original properties for fallback during save (deep copy)
        this.originalPropertiesDetails = JSON.parse(JSON.stringify(this.selectedPropertiesDetails));
        this.selectedProperties = this.selectedPropertiesDetails.map(
          (p) => p.propertyId,
        );

        // Populate global room/date/main tenant fields from first property (if exists)
        if (this.selectedPropertiesDetails.length > 0) {
          const firstProperty = this.selectedPropertiesDetails[0];
          const roomField = document.getElementById("tenantRoom");
          const moveInField = document.getElementById("tenantMoveInDate");
          const moveOutField = document.getElementById("tenantMoveOutDate");
          const mainTenantField = document.getElementById("tenantIsMainTenant");

          if (roomField && firstProperty.room) {
            // Convert uppercase DB value (e.g., COMMON_1_PAX) to lowercase HTML option value (e.g., common_1_pax)
            roomField.value = firstProperty.room.toLowerCase();
          }
          if (moveInField && firstProperty.moveinDate) {
            // Convert ISO date string to YYYY-MM-DD format for date input
            moveInField.value = firstProperty.moveinDate.split("T")[0];
          }
          if (moveOutField && firstProperty.moveoutDate) {
            // Convert ISO date string to YYYY-MM-DD format for date input
            moveOutField.value = firstProperty.moveoutDate.split("T")[0];
          }
          if (mainTenantField) {
            mainTenantField.checked = firstProperty.isMainTenant || false;
          }
        }
      } else {
        // Reset for add mode
        this.selectedProperties = [];
        this.selectedPropertiesDetails = [];
        this.originalPropertiesDetails = [];
        this.passportPics = [];
        this.visaPics = [];
        this.avatar = "";
        this.signature = "";
        this.todos = [];
        this.updateImageGallery("passport");
        this.updateImageGallery("visa");
        this.updateAvatarPreview();
        this.updateSignaturePreview();
        this.renderTodoList();

        // Reset registration status to unregistered
        this.setRegistrationStatus("unregistered");

        // Reset new profile fields for add mode
        const dobField = document.getElementById("tenantDateOfBirth");
        const genderField = document.getElementById("tenantGender");
        const passTypeField = document.getElementById("tenantPassType");
        const industryField = document.getElementById("tenantIndustry");
        const universityField = document.getElementById("tenantUniversity");
        if (dobField) dobField.value = "";
        if (genderField) genderField.value = "";
        if (passTypeField) passTypeField.value = "";
        if (industryField) industryField.value = "";
        if (universityField) universityField.value = "";

        // Reset room/date/main tenant fields for add mode
        const roomField = document.getElementById("tenantRoom");
        const moveInField = document.getElementById("tenantMoveInDate");
        const moveOutField = document.getElementById("tenantMoveOutDate");
        const mainTenantField = document.getElementById("tenantIsMainTenant");
        if (roomField) roomField.value = "";
        if (moveInField) moveInField.value = "";
        if (moveOutField) moveOutField.value = "";
        if (mainTenantField) mainTenantField.checked = false;

        // Auto-assign the currently selected property (if not UNASSIGNED)
        if (this.selectedProperty && this.selectedProperty !== "UNASSIGNED") {
          this.selectedProperties = [this.selectedProperty];
          this.selectedPropertiesDetails = [{
            propertyId: this.selectedProperty,
            isMainTenant: false,
            room: "",
            moveinDate: "",
            moveoutDate: "",
          }];
        }
      }
    }

    // Add event listeners for image URL inputs
    this.setupImageUrlListeners();

    // Wire up passType → industry/university toggle
    this.setupStudentFieldToggle(tenant);

    // Show modal immediately — don't block on dropdown data loading
    const modalEl = document.getElementById("tenantModal");
    const modal = new bootstrap.Modal(modalEl);

    modalEl.addEventListener(
      "hidden.bs.modal",
      () => {
        this.cleanupModal();
        const property = this.properties.find(
          (p) => p.propertyId === this.selectedProperty,
        );
        if (property && window.SlugUtils) {
          const slug = window.SlugUtils.propertySlug(property);
          window.appRouter?.replace(`/tenants/${slug}`);
        }
      },
      { once: true },
    );

    modalEl.addEventListener(
      "shown.bs.modal",
      () => {
        this.updateImageGallery("passport");
        this.updateImageGallery("visa");
        this.updateAvatarPreview();
        this.updateSignaturePreview();
        this.toggleSignatureSection();
        this.setupModalClipboardListeners();
        this.setupSignatureUrlListener();
      },
      { once: true },
    );

    // Move focus out of modal before Bootstrap sets aria-hidden="true" on close
    modalEl.addEventListener(
      "hide.bs.modal",
      () => {
        if (document.activeElement && modalEl.contains(document.activeElement)) {
          document.activeElement.blur();
        }
      },
      { once: true },
    );

    // Render property list immediately (property names resolve from cache when available)
    this.updateSelectedPropertiesList();

    modal.show();

    // For new tenants enable submit right away
    if (!isEdit) {
      this.originalTenantData = null;
      const submitBtn = document.getElementById("tenantSubmitBtn");
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.classList.remove("btn-secondary");
        submitBtn.classList.add("btn-primary");
      }
    }

    // Load dropdown data in the background while the modal is already visible
    Promise.all([
      this.loadPropertiesForSelect(),
      this.loadInvestorsForSelect(),
      this.loadRoommatesForSelect(tenant?._id),
    ]).then(() => {
      // These values come from the tenant, not the user: if nothing else
      // changed yet, move the "no changes" reference along with them
      const before = this.tenantFormSignature();
      // Populate select values now that options are rendered
      if (isEdit && tenant && tenant.depositReceiver) {
        const el = document.getElementById("tenantDepositReceiver");
        if (el) el.value = tenant.depositReceiver;
      }
      if (isEdit && tenant && tenant.roommateId) {
        const roommateIdValue =
          typeof tenant.roommateId === "object"
            ? tenant.roommateId._id
            : tenant.roommateId;
        // A roommate who isn't offered (one of them has moved out) isn't
        // preselected, so saving clears the stale link
        const el = document.getElementById("tenantRoommateId");
        const offered = el && [...el.options].some((o) => o.value === roommateIdValue);
        if (el) el.value = offered ? roommateIdValue : "";
      }
      // Re-render property list now that cache has property names
      this.updateSelectedPropertiesList();
      if (this._tenantSavedSignature === before) this._tenantSavedSignature = this.tenantFormSignature();
      this.checkForChanges();
    });
  }

  cleanupModal() {
    // Remove any remaining backdrop
    const backdrops = document.querySelectorAll(".modal-backdrop");
    backdrops.forEach((backdrop) => backdrop.remove());

    // Remove modal classes from body
    document.body.classList.remove("modal-open");
    document.body.style.paddingRight = "";
    document.body.style.overflow = "";

    // Reset selected properties and details
    // Note: This is called AFTER the form has been submitted, so it doesn't affect the save
    this.selectedProperties = [];
    this.selectedPropertiesDetails = [];
    this.originalPropertiesDetails = [];
  }

  async loadPropertiesCache() {
    try {
      // Check cache first
      const now = Date.now();
      if (
        this.propertiesCache &&
        this.propertiesCacheTime &&
        now - this.propertiesCacheTime < this.cacheTimeout
      ) {
        console.log("Using cached properties data");
        return;
      }

      // Fetch all properties with pagination
      let allProperties = [];
      let currentPage = 1;
      const itemsPerPage = 50;
      let hasMorePages = true;

      while (hasMorePages) {
        const response = await API.get(`${API_CONFIG.ENDPOINTS.PROPERTIES}?page=${currentPage}&limit=${itemsPerPage}`);
        const result = await response.json();

        if (result.success) {
          allProperties = allProperties.concat(result.properties || []);
          hasMorePages = result.pagination && currentPage < result.pagination.totalPages;
          currentPage++;
        } else {
          hasMorePages = false;
        }
      }

      // Cache the result
      this.propertiesCache = { success: true, properties: allProperties };
      this.propertiesCacheTime = now;
      console.log(
        "✅ Properties cache loaded:",
        allProperties.length,
        "properties",
      );
    } catch (error) {
      console.error("Error loading properties cache:", error);
    }
  }

  async loadPropertiesForSelect() {
    // Load the cache for property name lookups
    await this.loadPropertiesCache();
    // Property dropdown is no longer used - tenant is assigned to currentselected property
  }

  async loadInvestorsForSelect() {
    try {
      const response = await API.get(API_CONFIG.ENDPOINTS.INVESTORS);
      const result = await response.json();

      if (result.success && result.data) {
        this.investorsCache = result.data;
        this.populateInvestorDropdown(result.data);
        console.log(
          "✅ Investors loaded for dropdown:",
          result.data.length,
          "investors",
        );
      } else {
        console.error(
          "Failed to load investors:",
          result.error || "Unknown error",
        );
        this.populateInvestorDropdown([]);
      }
    } catch (error) {
      console.error("Error loading investors:", error);
      this.populateInvestorDropdown([]);
    }
  }

  populateInvestorDropdown(investors) {
    const dropdown = document.getElementById("tenantDepositReceiver");
    if (!dropdown) return;

    // Clear existing options except the first one
    dropdown.innerHTML = `<option value="">${t("form.depositReceiverPlaceholder")}</option>`;

    if (investors.length === 0) {
      const option = document.createElement("option");
      option.value = "";
      option.textContent = tText("form.noInvestors");
      option.disabled = true;
      dropdown.appendChild(option);
      return;
    }

    investors.forEach((investor) => {
      const option = document.createElement("option");
      option.value = investor.investorId;
      option.textContent = `${investor.investorId} - ${investor.name}`;
      dropdown.appendChild(option);
    });
  }

  async loadRoommatesForSelect(currentTenantId = null) {
    try {
      // Get current property from selected properties
      const currentProperties = this.selectedPropertiesDetails.map(
        (p) => p.propertyId,
      );

      if (currentProperties.length === 0) {
        this.populateRoommateDropdown([], currentTenantId);
        return;
      }

      // Fetch all tenants from the same properties in parallel
      const results = await Promise.all(
        currentProperties.map((propertyId) =>
          API.get(`${API_CONFIG.ENDPOINTS.TENANTS}?property=${propertyId}&limit=1000`)
            .then((r) => r.json())
            .catch(() => ({})),
        ),
      );
      const allTenants = results.flatMap((result) =>
        result.success && result.tenants ? result.tenants : [],
      );

      // Remove duplicates based on _id and filter out current tenant. Only
      // offer people in the same situation as this tenant (both living
      // there, or both moved out): no roommates across a move-out.
      const editedTenant = { _id: currentTenantId, properties: this.selectedPropertiesDetails };
      const uniqueTenants = allTenants.filter(
        (tenant, index, self) =>
          index === self.findIndex((t) => t._id === tenant._id) &&
          tenant._id !== currentTenantId &&
          this.isRoommateLinkCurrent(editedTenant, tenant),
      );

      this.populateRoommateDropdown(uniqueTenants, currentTenantId);
      console.log(
        "✅ Roommates loaded for dropdown:",
        uniqueTenants.length,
        "potential roommates",
      );
    } catch (error) {
      console.error("Error loading roommates:", error);
      this.populateRoommateDropdown([], currentTenantId);
    }
  }

  populateRoommateDropdown(tenants, currentTenantId = null) {
    const dropdown = document.getElementById("tenantRoommateId");
    if (!dropdown) return;

    // Clear existing options
    dropdown.innerHTML = `<option value="">${t("form.noRoommate")}</option>`;

    if (tenants.length === 0) {
      // With a property picked, an empty list just means nobody to room with
      if (this.selectedPropertiesDetails.length > 0) return;
      const option = document.createElement("option");
      option.value = "";
      option.textContent = tText("form.assignPropertiesFirst");
      option.disabled = true;
      dropdown.appendChild(option);
      return;
    }

    tenants.forEach((tenant) => {
      const option = document.createElement("option");
      option.value = tenant._id;
      const tenantName = tenant.name || tText("form.unnamedTenant");
      const tenantRoom = tenant.properties?.[0]?.room || tText("list.noRoom");
      option.textContent = `${tenantName} (${tenantRoom})`;
      dropdown.appendChild(option);
    });
  }

  populatePropertyCheckboxes(result) {
    // Property dropdown checkbox list is no longer used
    // Tenant is assigned to single selected property
  }

  async handleCheckboxChange(propertyId, isChecked) {
    // Property dropdown checkbox is no longer used
    // Tenant is assigned to single selected property
  }

  updateDropdownText() {
    // Property dropdown is no longer used - tenant is assigned to single property
  }

  // Keep old function for backward compatibility but redirect to new logic
  addPropertyToTenant() {
    // This function is no longer used with multiselect, but keeping for safety
    console.log(
      "addPropertyToTenant called - now handled by handlePropertySelectionChange",
    );
  }

  removePropertyFromTenant(propertyId) {
    if (!confirm(tText("msg.removePropertyConfirm"))) return;
    this.selectedProperties = this.selectedProperties.filter(id => id !== propertyId);
    this.selectedPropertiesDetails = this.selectedPropertiesDetails.filter(p => p.propertyId !== propertyId);
    this.updateSelectedPropertiesList();
    this.checkForChanges();
  }

  updateSelectedPropertiesList() {
    const listContainer = document.getElementById("selectedPropertiesList");
    const hiddenInput = document.getElementById("tenantProperties");

    // Guard against null elements (modal not yet in DOM)
    if (!listContainer || !hiddenInput) {
      return;
    }

    if (!this.selectedPropertiesDetails) {
      this.selectedPropertiesDetails = [];
    }

    if (this.selectedProperties.length === 0) {
      listContainer.innerHTML = `<div class="text-muted">${t("form.noPropertySelectFirst")}</div>`;
      hiddenInput.value = "";
    } else {
      let html = "";
      this.selectedProperties.forEach((propertyId) => {
        const propertyDetails = this.selectedPropertiesDetails.find(
          (p) => p.propertyId === propertyId,
        ) || {
          propertyId,
          isMainTenant: false,
          roomAssignments: [],
          room: "",
          moveinDate: "",
          moveoutDate: "",
        };

        // Get room assignments (migrate from legacy if needed)
        let roomAssignments = propertyDetails.roomAssignments || [];
        if (roomAssignments.length === 0 && propertyDetails.room && propertyDetails.moveinDate) {
          // Migrate from legacy single room/date fields
          roomAssignments = [{
            id: `ra_legacy_${propertyId}`,
            room: propertyDetails.room,
            moveinDate: propertyDetails.moveinDate,
            moveoutDate: propertyDetails.moveoutDate || "",
            rent: this.originalTenantData?.rent || null,  // Use tenant's rent for legacy migration
            noAircon: propertyDetails.noAircon || false
          }];
          // Update the property details to include the migrated roomAssignments
          propertyDetails.roomAssignments = roomAssignments;
        }

        // Get property info from cache
        const propertyInfo = this.getPropertyInfo(propertyId);
        const propertyTitle = propertyInfo
          ? `${propertyId} - ${propertyInfo.address}, ${propertyInfo.unit}`
          : propertyId;

        // Render room assignments cards
        const roomAssignmentsHtml = roomAssignments.map((ra, index) => {
          const isActive = !ra.moveoutDate;
          const canDelete = roomAssignments.length > 1;
          return `
            <div class="card mb-2 ${isActive ? 'border-success' : 'border-secondary'}" data-assignment-id="${ra.id}">
              <div class="card-body p-2">
                <div class="d-flex justify-content-between align-items-center mb-2">
                  <small class="text-muted">
                    ${isActive ? `<span class="badge bg-success">${t("form.active")}</span>` : `<span class="badge bg-secondary">${t("form.historical")}</span>`}
                  </small>
                  ${canDelete ? `
                    <button type="button" class="btn btn-sm btn-link text-danger p-0"
                            onclick="tenantManager.removeRoomAssignment('${propertyId}', '${ra.id}')"
                            title="${t("form.removeRoomAssignment")}">
                      <i class="bi bi-trash"></i>
                    </button>
                  ` : ''}
                </div>
                <div class="row g-2">
                  <div class="col-6 col-md-3">
                    <label class="form-label small mb-1">${t("form.room")}</label>
                    <select class="form-select form-select-sm"
                            onchange="tenantManager.updateRoomAssignment('${propertyId}', '${ra.id}', 'room', this.value)">
                      ${getRoomTypeOptions(ra.room, propertyInfo?.rooms)}
                    </select>
                  </div>
                  <div class="col-6 col-md-2">
                    <label class="form-label small mb-1">${t("form.rent")}</label>
                    <div class="input-group input-group-sm">
                      <span class="input-group-text">$</span>
                      <input type="number" class="form-control form-control-sm"
                             value="${ra.rent || ''}"
                             min="0" step="0.01"
                             placeholder="0"
                             onchange="tenantManager.updateRoomAssignment('${propertyId}', '${ra.id}', 'rent', this.value ? parseFloat(this.value) : null)">
                    </div>
                  </div>
                  <div class="col-6 col-md-3">
                    <label class="form-label small mb-1">${t("form.moveIn")}</label>
                    <input type="date" class="form-control form-control-sm"
                           value="${ra.moveinDate ? ra.moveinDate.split('T')[0] : ''}"
                           onchange="tenantManager.updateRoomAssignment('${propertyId}', '${ra.id}', 'moveinDate', this.value)">
                  </div>
                  <div class="col-6 col-md-4">
                    <label class="form-label small mb-1">${t("form.moveOut")}</label>
                    <input type="date" class="form-control form-control-sm"
                           value="${ra.moveoutDate ? ra.moveoutDate.split('T')[0] : ''}"
                           onchange="tenantManager.updateRoomAssignment('${propertyId}', '${ra.id}', 'moveoutDate', this.value)">
                  </div>
                  <div class="col-12">
                    <div class="form-check form-switch mb-0">
                      <input class="form-check-input" type="checkbox" role="switch"
                             id="noAircon_${propertyId}_${ra.id}"
                             ${ra.noAircon ? "checked" : ""}
                             onchange="tenantManager.updateRoomAssignment('${propertyId}', '${ra.id}', 'noAircon', this.checked)">
                      <label class="form-check-label small" for="noAircon_${propertyId}_${ra.id}">
                        <i class="bi bi-wind me-1 text-muted"></i>${t("form.withoutAc")}
                      </label>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          `;
        }).join('');

        html += `
                    <div class="card mb-2">
                        <div class="card-body p-3">
                            <div class="d-flex justify-content-between align-items-center mb-2">
                                <h6 class="card-title mb-0">
                                    <i class="bi bi-building me-2"></i>${propertyTitle}
                                </h6>
                                <button type="button" class="btn btn-sm btn-outline-danger"
                                        onclick="tenantManager.removePropertyFromTenant('${propertyId}')"
                                        title="${t("form.removePropertyAssignment")}">
                                    <i class="bi bi-trash"></i> ${t("form.remove")}
                                </button>
                            </div>

                            <!-- Main Tenant Checkbox -->
                            <div class="row g-2 mb-3">
                                <div class="col-12">
                                    <div class="form-check">
                                        <input class="form-check-input" type="checkbox"
                                               id="mainTenant_${propertyId}"
                                               ${propertyDetails.isMainTenant ? "checked" : ""}
                                               onchange="tenantManager.updatePropertyDetail('${propertyId}', 'isMainTenant', this.checked)">
                                        <label class="form-check-label" for="mainTenant_${propertyId}">
                                            ${t("form.mainTenantForProperty")}
                                        </label>
                                    </div>
                                </div>
                            </div>

                            <!-- Room Assignments Section -->
                            <div class="room-assignments-section">
                                <div class="d-flex justify-content-between align-items-center mb-2">
                                    <label class="form-label small mb-0 fw-bold">${t("form.roomAssignments")}</label>
                                    <button type="button" class="btn btn-sm btn-outline-primary"
                                            onclick="tenantManager.addRoomAssignment('${propertyId}')">
                                        <i class="bi bi-plus"></i> ${t("form.addRoom")}
                                    </button>
                                </div>
                                <div id="roomAssignments_${propertyId}">
                                    ${roomAssignmentsHtml || `<div class="text-muted small">${t("form.noRoomAssignments")}</div>`}
                                </div>
                            </div>
                        </div>
                    </div>
                `;
      });
      listContainer.innerHTML = html;
      hiddenInput.value = JSON.stringify(this.selectedPropertiesDetails);
    }

    // Update dropdown text when list changes
    this.updateDropdownText();

    // Adding/removing a property can change main-tenant status
    this.toggleSignatureSection();
  }

  getPropertyInfo(propertyId) {
    if (!this.propertiesCache || !this.propertiesCache.properties) {
      return null;
    }

    return this.propertiesCache.properties.find(
      (prop) => prop.propertyId === propertyId,
    );
  }

  updatePropertyDetail(propertyId, field, value) {
    if (!this.selectedPropertiesDetails) {
      this.selectedPropertiesDetails = [];
    }

    let property = this.selectedPropertiesDetails.find(
      (p) => p.propertyId === propertyId,
    );
    if (!property) {
      // Try to get the original property data to preserve existing values
      const originalProperty = (this.originalPropertiesDetails || []).find(
        (p) => p.propertyId === propertyId,
      );
      property = originalProperty
        ? { ...originalProperty } // Copy from original to preserve all fields
        : {
            propertyId,
            isMainTenant: false,
            room: "",
            moveinDate: "",
            moveoutDate: "",
          };
      this.selectedPropertiesDetails.push(property);
      console.log(`Created new property detail for ${propertyId} from ${originalProperty ? 'original' : 'default'}`);
    }

    property[field] = value;
    console.log(`Updated property ${propertyId} ${field} to:`, value);

    // If main tenant status changed, toggle signature section
    if (field === "isMainTenant") {
      this.toggleSignatureSection();
    }

    // Check for changes to enable/disable submit button
    this.checkForChanges();
  }

  // Add a new room assignment to a property
  addRoomAssignment(propertyId) {
    const propertyDetail = this.selectedPropertiesDetails.find(
      (p) => p.propertyId === propertyId
    );

    if (!propertyDetail) {
      console.warn(`Property ${propertyId} not found in selectedPropertiesDetails`);
      return;
    }

    // Initialize roomAssignments array if needed
    if (!propertyDetail.roomAssignments) {
      // Migrate from legacy single room
      if (propertyDetail.room && propertyDetail.moveinDate) {
        propertyDetail.roomAssignments = [{
          id: `ra_${Date.now()}_${Math.random().toString(36).substring(2, 11)}`,
          room: propertyDetail.room,
          moveinDate: propertyDetail.moveinDate,
          moveoutDate: propertyDetail.moveoutDate || "",
          rent: this.originalTenantData?.rent || null,  // Use tenant's rent for legacy migration
          noAircon: propertyDetail.noAircon || false
        }];
      } else {
        propertyDetail.roomAssignments = [];
      }
    }

    // Get the previous active assignment's rent to carry over (optional)
    const previousActiveAssignment = propertyDetail.roomAssignments.find(ra => !ra.moveoutDate);
    const previousRent = previousActiveAssignment?.rent || null;

    // Close previous active assignment (set moveout date to today)
    const today = new Date().toISOString().split('T')[0];
    propertyDetail.roomAssignments.forEach(ra => {
      if (!ra.moveoutDate) {
        ra.moveoutDate = today;
      }
    });

    // Add new active assignment (rent starts empty - user should enter new rent)
    propertyDetail.roomAssignments.push({
      id: `ra_${Date.now()}_${Math.random().toString(36).substring(2, 11)}`,
      room: "",
      moveinDate: today,
      moveoutDate: "",
      rent: null,  // New room assignment starts with no rent - user should enter it
      noAircon: false
    });

    console.log(`Added new room assignment to property ${propertyId}`);
    this.updateSelectedPropertiesList();
    this.checkForChanges();
  }

  // Update a specific room assignment field
  updateRoomAssignment(propertyId, assignmentId, field, value) {
    const propertyDetail = this.selectedPropertiesDetails.find(
      (p) => p.propertyId === propertyId
    );

    if (!propertyDetail || !propertyDetail.roomAssignments) {
      console.warn(`Property ${propertyId} or roomAssignments not found`);
      return;
    }

    const assignment = propertyDetail.roomAssignments.find(
      (ra) => ra.id === assignmentId
    );

    if (assignment) {
      // Convert room to uppercase for consistency with backend
      if (field === 'room') {
        assignment[field] = value ? value.toUpperCase() : value;
      } else {
        assignment[field] = value;
      }
      console.log(`Updated room assignment ${assignmentId} ${field} to:`, value);

      // Also sync legacy fields from the most recent/active assignment
      this.syncLegacyFieldsFromRoomAssignments(propertyDetail);

      this.checkForChanges();
    }
  }

  // Remove a room assignment (only allowed if more than one exists)
  removeRoomAssignment(propertyId, assignmentId) {
    const propertyDetail = this.selectedPropertiesDetails.find(
      (p) => p.propertyId === propertyId
    );

    if (!propertyDetail || !propertyDetail.roomAssignments) {
      console.warn(`Property ${propertyId} or roomAssignments not found`);
      return;
    }

    // Only allow deletion if more than one assignment exists
    if (propertyDetail.roomAssignments.length <= 1) {
      alert(tText("msg.cannotDeleteOnlyAssignment"));
      return;
    }

    propertyDetail.roomAssignments = propertyDetail.roomAssignments.filter(
      (ra) => ra.id !== assignmentId
    );

    // Sync legacy fields after removal
    this.syncLegacyFieldsFromRoomAssignments(propertyDetail);

    console.log(`Removed room assignment ${assignmentId} from property ${propertyId}`);
    this.updateSelectedPropertiesList();
    this.checkForChanges();
  }

  getEffectiveRent(tenant) { return getEffectiveTenantRent(tenant); }

  // Helper to sync legacy room/moveinDate/moveoutDate/noAircon fields from roomAssignments
  syncLegacyFieldsFromRoomAssignments(propertyDetail) {
    const roomAssignments = propertyDetail.roomAssignments || [];
    if (roomAssignments.length > 0) {
      // Find active assignment (no moveoutDate) or get the most recent one
      const activeAssignment = roomAssignments.find(ra => !ra.moveoutDate);
      const latestAssignment = activeAssignment || roomAssignments[roomAssignments.length - 1];
      const firstAssignment = roomAssignments[0];

      // Sync legacy fields
      propertyDetail.room = latestAssignment?.room || propertyDetail.room;
      propertyDetail.moveinDate = firstAssignment?.moveinDate || propertyDetail.moveinDate;
      propertyDetail.moveoutDate = latestAssignment?.moveoutDate || propertyDetail.moveoutDate;
      propertyDetail.noAircon = latestAssignment?.noAircon ?? propertyDetail.noAircon ?? false;
    }
  }

  // Helper method to get properties for form submission with proper fallback logic
  getPropertiesToSubmit() {
    // Ensure selectedPropertiesDetails is synchronized with selectedProperties
    // This fixes an issue where editing dates could cause properties to be lost
    if (this.selectedProperties && this.selectedProperties.length > 0) {
      // Make sure each selected property has a corresponding detail entry
      const detailsMap = new Map(
        (this.selectedPropertiesDetails || []).map(p => [p.propertyId, p])
      );
      const originalMap = new Map(
        (this.originalPropertiesDetails || []).map(p => [p.propertyId, p])
      );

      const syncedProperties = this.selectedProperties.map(propertyId => {
        // First try selectedPropertiesDetails
        if (detailsMap.has(propertyId)) {
          return detailsMap.get(propertyId);
        }
        // Then try originalPropertiesDetails
        if (originalMap.has(propertyId)) {
          return originalMap.get(propertyId);
        }
        // Fallback to default
        return {
          propertyId,
          isMainTenant: false,
          roomAssignments: [],
          room: "",
          moveinDate: "",
          moveoutDate: "",
        };
      });

      if (syncedProperties.length > 0) {
        // Ensure all properties have synced legacy fields before returning
        syncedProperties.forEach(prop => {
          if (prop.roomAssignments && prop.roomAssignments.length > 0) {
            this.syncLegacyFieldsFromRoomAssignments(prop);
          }
        });
        return syncedProperties;
      }
    }

    // Original fallback logic
    if (this.selectedPropertiesDetails && this.selectedPropertiesDetails.length > 0) {
      // Ensure all properties have synced legacy fields
      this.selectedPropertiesDetails.forEach(prop => {
        if (prop.roomAssignments && prop.roomAssignments.length > 0) {
          this.syncLegacyFieldsFromRoomAssignments(prop);
        }
      });
      return this.selectedPropertiesDetails;
    }

    if (this.originalPropertiesDetails && this.originalPropertiesDetails.length > 0) {
      return this.originalPropertiesDetails;
    }

    // Final fallback - map from selectedProperties
    const mapped = (this.selectedProperties || []).map((propertyId) => ({
      propertyId,
      isMainTenant: false,
      roomAssignments: [],
      room: "",
      moveinDate: "",
      moveoutDate: "",
    }));

    if (mapped.length === 0) {
      console.warn("⚠️ No properties found in primary sources, checking originalPropertiesDetails...");
      console.warn("Debug info:", {
        selectedProperties: this.selectedProperties,
        selectedPropertiesDetails: this.selectedPropertiesDetails,
        originalPropertiesDetails: this.originalPropertiesDetails,
      });

      // CRITICAL: If we have original properties, use them as last resort to prevent data loss
      if (this.originalPropertiesDetails && this.originalPropertiesDetails.length > 0) {
        console.log("📋 Using originalPropertiesDetails as last resort fallback:", this.originalPropertiesDetails);
        return this.originalPropertiesDetails;
      }
    }

    return mapped;
  }

  // What Save would send, read from the form. Also used to tell whether the
  // form differs from the tenant as loaded (see checkForChanges).
  buildTenantData(form) {
    const formData = new FormData(form);
    const tenantData = {
      name: formData.get("name").trim(),
      nickname: formData.get("nickname")?.trim() || null,
      fin: formData.get("fin").trim().toUpperCase() || null,
      passIssueDate: formData.get("passIssueDate") || null,
      passportNumber: formData.get("passportNumber").trim().toUpperCase(),
      visaIssueDate: formData.get("visaIssueDate") || null,
      dateOfBirth: formData.get("dateOfBirth") || null,
      gender: formData.get("gender")?.trim() || null,
      passType: formData.get("passType")?.trim() || null,
      industry: formData.get("industry")?.trim() || null,
      university: formData.get("university")?.trim() || null,
      phoneNumber: formData.get("phoneNumber").trim() || null,
      email: formData.get("email")?.trim() || null,
      facebookUrl: formData.get("facebookUrl")?.trim() || null,
      registrationStatus:
        document.getElementById("tenantRegistrationStatusHidden").value ||
        "unregistered",
      // Keep backward compatibility with isRegistered field
      isRegistered:
        document.getElementById("tenantRegistrationStatusHidden").value ===
        "registered",
      properties: this.getPropertiesToSubmit(),
      passportPics: this.passportPics,
      visaPics: this.visaPics,
      avatar: this.avatar || null,
      signature: this.signature || null, // Send null instead of empty string
      // New financial fields
      deposit: formData.get("deposit")
        ? parseFloat(formData.get("deposit"))
        : null,
      depositReceiver: formData.get("depositReceiver").trim() || null,
      cleaningFee: formData.get("cleaningFee")
        ? parseFloat(formData.get("cleaningFee"))
        : null,
      isUtilitySubsidized:
        document.getElementById("tenantIsUtilitySubsidized")?.checked ||
        false,
      isHouseCleaner:
        document.getElementById("tenantIsHouseCleaner")?.checked || false,
      usesElectricity:
        document.getElementById("tenantUsesElectricity")?.checked ?? true,
      usesWater:
        document.getElementById("tenantUsesWater")?.checked ?? true,
      usesGas:
        document.getElementById("tenantUsesGas")?.checked ?? true,
      // Roommate relationship
      roommateId: formData.get("roommateId")?.trim() || null,
      // Notes and todos
      notes: formData.get("notes")?.trim() || null,
      todos: this.todos || [],
    };
    return tenantData;
  }

  async handleTenantSubmit(event) {
    try {
      const form = event.target;
      const isEdit = form.getAttribute("data-mode") === "edit";
      const tenantId = form.getAttribute("data-tenant-id");
      const originalPassport = form.getAttribute("data-tenant-passport");

      // Enter in a field can still submit; nothing changed = nothing to send
      if (isEdit && !this.hasUnsavedTenantChanges()) {
        this.checkForChanges();
        return;
      }

      const tenantData = this.buildTenantData(form);

      // Debug: log the properties being sent
      console.log("🔄 Tenant update data:", {
        ...tenantData,
        selectedProperties: this.selectedProperties,
        selectedPropertiesDetails: this.selectedPropertiesDetails,
        originalPropertiesDetails: this.originalPropertiesDetails,
        propertiesBeingSent: tenantData.properties,
      });

      // Validate required fields
      if (!tenantData.name) {
        alert(tText("msg.nameRequired"));
        return;
      }

      // Validate property is assigned
      if (!tenantData.properties || tenantData.properties.length === 0) {
        alert(tText("msg.propertyRequired"));
        return;
      }

      // Validate room assignments: each must have a move-in date
      for (const prop of tenantData.properties) {
        const assignments = prop.roomAssignments || [];
        for (const ra of assignments) {
          if (!ra.moveinDate || ra.moveinDate.trim() === '') {
            alert(tText("msg.moveInRequired", { property: prop.propertyId }));
            return;
          }
        }
      }

      // Validate FIN length if provided
      if (tenantData.fin && tenantData.fin.length > 20) {
        alert(tText("msg.finTooLong"));
        return;
      }

      // Validate passport length if provided
      if (
        tenantData.passportNumber &&
        (tenantData.passportNumber.length < 6 ||
          tenantData.passportNumber.length > 15)
      ) {
        alert(tText("msg.passportLength"));
        return;
      }

      // Validate phone number length (only if provided)
      if (
        tenantData.phoneNumber &&
        (tenantData.phoneNumber.length < 8 ||
          tenantData.phoneNumber.length > 20)
      ) {
        alert(tText("msg.phoneLength"));
        return;
      }

      // Validate email format (only if provided)
      if (
        tenantData.email &&
        !/^\w+([.-]?\w+)*@\w+([.-]?\w+)*(\.\w{2,3})+$/.test(tenantData.email)
      ) {
        alert(tText("msg.invalidEmail"));
        return;
      }

      // Validate move-out date is after move-in date (only if both dates are provided)
      if (
        tenantData.moveoutDate &&
        tenantData.moveinDate &&
        new Date(tenantData.moveoutDate) <= new Date(tenantData.moveinDate)
      ) {
        alert(tText("msg.moveOutAfterMoveIn"));
        return;
      }

      // Show loading state
      const submitBtn = event.target.querySelector('button[type="submit"]');
      const originalText = submitBtn.innerHTML;
      this._tenantSaving = true;
      submitBtn.disabled = true;
      submitBtn.innerHTML = isEdit
        ? `<i class="bi bi-hourglass-split me-1"></i>${t("form.updating")}`
        : `<i class="bi bi-hourglass-split me-1"></i>${t("form.adding")}`;

      // A signature drawn on the pad is uploaded now and saved with the
      // tenant. If that fails, stop rather than save without it.
      if (this._hasPendingDrawnSignature()) {
        try {
          const url = await this._uploadDrawnSignature();
          this.signature = url;
          tenantData.signature = url;
          // Uploaded — a retry after a failed save won't upload it again
          this._signaturePad.clear();
          this.updateSignaturePreview();
        } catch (sigError) {
          console.error("Error uploading drawn signature:", sigError);
          alert(tText("msg.signatureSaveFailed", { error: sigError.message }));
          this._tenantSaving = false;
          submitBtn.disabled = false;
          submitBtn.innerHTML = originalText;
          return;
        }
      }

      // Add or update the tenant
      if (isEdit) {
        await this.updateTenant(tenantId, tenantData);
      } else {
        await this.addTenant(tenantData);
      }

      // Close modal on success
      const modal = bootstrap.Modal.getInstance(
        document.getElementById("tenantModal"),
      );
      if (modal) {
        modal.hide();
      }

      // Ensure backdrop is removed
      setTimeout(() => {
        const backdrop = document.querySelector(".modal-backdrop");
        if (backdrop) {
          backdrop.remove();
        }
        document.body.classList.remove("modal-open");
        document.body.style.paddingRight = "";
      }, 300);

      // Reset button state
      this._tenantSaving = false;
      submitBtn.disabled = false;
      submitBtn.innerHTML = originalText;
    } catch (error) {
      this._tenantSaving = false;
      console.error("Error in handleTenantSubmit:", error);
      const isEdit = event.target.getAttribute("data-mode") === "edit";
      alert(tText(isEdit ? "msg.saveErrorUpdate" : "msg.saveErrorAdd"));

      // Reset button state
      const submitBtn = event.target.querySelector('button[type="submit"]');
      if (submitBtn) {
        submitBtn.disabled = false;
        const isEdit = event.target.getAttribute("data-mode") === "edit";
        submitBtn.innerHTML = isEdit
          ? '<i class="bi bi-person-check me-1"></i>Update Tenant'
          : '<i class="bi bi-person-plus me-1"></i>Add Tenant';
      }
    }
  }

  getTenantDataFromUser(existingTenant = null) {
    const name = prompt("Full Name:", existingTenant?.name || "");
    if (!name) return null;

    const fin = prompt("FIN (Singaporean ID):", existingTenant?.fin || "");
    if (!fin) return null;

    const passportNumber = prompt(
      "Passport Number:",
      existingTenant?.passportNumber || "",
    );
    if (!passportNumber) return null;

    const isRegistered = confirm("Is this tenant active/registered?");
    const isMainTenant = confirm("Is this the main tenant?");

    return {
      name,
      fin: fin.toUpperCase(),
      passportNumber: passportNumber.toUpperCase(),
      isRegistered,
      isMainTenant,
      properties: existingTenant?.properties || [],
    };
  }

  async addTenant(tenantData) {
    try {
      const response = await API.post(API_CONFIG.ENDPOINTS.TENANTS, tenantData);

      const result = await response.json();

      if (result.success) {
        // Notify other modules that tenant data has changed
        if (window.dashboardController) {
          window.dashboardController.markTenantDataChanged();
        }
        // Show the newly created tenant in the detail panel once the list reloads
        if (result.tenant?._id) {
          this.selectedTenantId = result.tenant._id;
        }
        // Reload the list
        if (this.selectedProperty === "UNASSIGNED") {
          await this.loadUnassignedTenants();
        } else if (this.selectedProperty) {
          await this.loadTenantsForProperty(this.selectedProperty);
        } else {
          await this.loadTenants();
        }
      } else {
        alert(tText("msg.addFailed", { error: result.error }));
      }
    } catch (error) {
      console.error("Error adding tenant:", error);
      alert(tText("msg.addError"));
    }
  }

  // Sync URL to reflect the specific tenant being viewed, following the
  // same scheme the router dispatches on: /tenants/<property-slug>/<tenant-name-slug>
  // (see router.js's _goTenant / SlugUtils). Silent — uses replace() so it
  // doesn't push a history entry per row click.
  syncTenantUrl(tenant) {
    const property = this.properties.find(
      (p) => p.propertyId === this.selectedProperty,
    );
    if (property && window.SlugUtils) {
      const propSlug = window.SlugUtils.propertySlug(property);
      const nameSlug = window.SlugUtils.toSlug(tenant.name || "");
      window.appRouter?.replace(`/tenants/${propSlug}/${nameSlug}`);
    }
  }

  async editTenant(tenantId) {
    // Find the tenant to edit by ID
    const tenant = this.tenants.find((t) => t._id === tenantId);
    if (!tenant) {
      alert(tText("msg.notFound"));
      return;
    }

    this.syncTenantUrl(tenant);

    // Show the modal with tenant data
    this.showTenantModal(tenant);
  }

  async updateTenant(tenantId, tenantData) {
    try {
      // Validate tenant ID exists
      if (!tenantId) {
        throw new Error("Tenant ID not found");
      }

      const response = await API.put(
        API_CONFIG.ENDPOINTS.TENANT_BY_ID(tenantId),
        tenantData,
      );
      const result = await response.json();

      if (result.success) {
        // Notify other modules that tenant data has changed
        if (window.dashboardController) {
          window.dashboardController.markTenantDataChanged();
        }

        // Optimized update: Update tenant in place instead of reloading entire list
        const updatedTenant = result.tenant;
        if (updatedTenant) {
          // Check if tenant's property assignment changed (requires full reload)
          const oldTenant = this.tenants.find((t) => t._id === tenantId);
          const oldPropertyIds = (oldTenant?.properties || []).map(p => p.propertyId).sort().join(',');
          const newPropertyIds = (updatedTenant.properties || []).map(p => p.propertyId).sort().join(',');
          const propertyChanged = oldPropertyIds !== newPropertyIds;

          if (propertyChanged) {
            // Property assignment changed - need full reload to handle list membership
            console.log("📋 Property assignment changed, reloading list...");
            if (this.selectedProperty === "UNASSIGNED") {
              await this.loadUnassignedTenants();
            } else if (this.selectedProperty) {
              await this.loadTenantsForProperty(this.selectedProperty);
            } else {
              await this.loadTenants();
            }
          } else {
            // Same property - update in place for better performance
            const tenantIndex = this.tenants.findIndex((t) => t._id === tenantId);
            if (tenantIndex !== -1) {
              // Merge sent data first, then server response (server takes precedence)
              // This ensures boolean fields like usesGas that the server may omit are still updated
              this.tenants[tenantIndex] = { ...this.tenants[tenantIndex], ...tenantData, ...updatedTenant };
              console.log("📋 Tenant updated in place, re-rendering table...");
              await this.renderTenantsTable();
            } else {
              // Tenant not in current list - might be viewing different property
              console.log("📋 Tenant not in current view, skipping re-render");
            }
          }
        } else {
          // No tenant data returned - fallback to reload
          if (this.selectedProperty === "UNASSIGNED") {
            await this.loadUnassignedTenants();
          } else if (this.selectedProperty) {
            await this.loadTenantsForProperty(this.selectedProperty);
          } else {
            await this.loadTenants();
          }
        }
      } else {
        alert(tText("msg.updateFailed", { error: result.error }));
      }
    } catch (error) {
      console.error("Error updating tenant:", error);
      alert(tText("msg.updateError", { error: error.message }));
      throw error; // Re-throw to handle in form submission
    }
  }

  async deleteTenant(tenantId) {
    // Find the tenant to get their name for the confirmation message
    const tenant = this.tenants.find((t) => t._id === tenantId);
    if (!tenant) {
      alert(tText("msg.notFound"));
      return;
    }

    if (!confirm(tText("msg.deleteConfirm", { name: tenant.name }))) {
      return;
    }

    try {
      if (!tenant._id) {
        throw new Error("Tenant ID not found");
      }

      const response = await API.delete(
        API_CONFIG.ENDPOINTS.TENANT_BY_ID(tenant._id),
      );

      const result = await response.json();

      if (result.success) {
        // Notify other modules that tenant data has changed
        if (window.dashboardController) {
          window.dashboardController.markTenantDataChanged();
        }
        // On phones, the deleted tenant's full-screen view has nothing left
        // to show — return to the list.
        if (isMobileViewport() && this.selectedTenantId === tenant._id) {
          await this.exitMobileTenantDetailView();
        }
        // Reload the list
        if (this.selectedProperty === "UNASSIGNED") {
          await this.loadUnassignedTenants();
        } else if (this.selectedProperty) {
          await this.loadTenantsForProperty(this.selectedProperty);
        } else {
          await this.loadTenants();
        }
      } else {
        alert(tText("msg.deleteFailed", { error: result.error }));
      }
    } catch (error) {
      console.error("Error deleting tenant:", error);
      alert(tText("msg.deleteError"));
    }
  }

  // Copy a single tenant's key details (name, nickname, DOB, gender, phone,
  // Facebook, FIN, passport, pass type, industry) to the clipboard as text.
  copyTenantDetails(tenantId, btnEl = null) {
    const tenant = this.tenants.find((t) => t._id === tenantId);
    if (!tenant) {
      alert(tText("msg.notFound"));
      return;
    }

    const isMainTenant = this.hasMainTenantProperty(tenant);
    const title = isMainTenant ? "Main Tenant" : "Tenant";

    let copyText = `${title}: ${tenant.name}\n`;
    if (tenant.nickname) copyText += `Nickname: ${tenant.nickname}\n`;
    if (tenant.dateOfBirth) copyText += `DOB: ${this.formatDate(tenant.dateOfBirth)}\n`;
    if (tenant.gender) copyText += `Gender: ${tenant.gender.charAt(0).toUpperCase() + tenant.gender.slice(1)}\n`;
    if (tenant.phoneNumber) copyText += `Phone: ${tenant.phoneNumber}\n`;
    if (tenant.email) copyText += `Email: ${tenant.email}\n`;
    if (tenant.facebookUrl) copyText += `Facebook: ${tenant.facebookUrl}\n`;
    copyText += `FIN: ${tenant.fin || "N/A"}\n`;
    if (tenant.passIssueDate) copyText += `Pass Issue Date: ${this.formatDate(tenant.passIssueDate)}\n`;
    copyText += `Passport: ${tenant.passportNumber || "N/A"}\n`;
    if (tenant.passType) copyText += `Pass Type: ${tenant.passType}\n`;
    if (tenant.industry) copyText += `Industry: ${tenant.industry}\n`;

    navigator.clipboard
      .writeText(copyText)
      .then(() => {
        this.showCopySuccessMessage(1, t("msg.detailsCopied", { name: tenant.name }));

        if (btnEl) {
          const originalHTML = btnEl.innerHTML;
          btnEl.disabled = true;
          btnEl.classList.add("tenant-copy-btn-success");
          btnEl.innerHTML = `<i class="bi bi-check-lg"></i> ${t("detail.copied")}`;
          setTimeout(() => {
            btnEl.classList.remove("tenant-copy-btn-success");
            btnEl.innerHTML = originalHTML;
            btnEl.disabled = false;
          }, 1500);
        }
      })
      .catch((err) => {
        console.error("Failed to copy tenant details:", err);
        alert(`${tc("copyFailedManual")}\n\n${copyText}`);
      });
  }

  // Method to assign tenant to property
  async assignToProperty(fin, propertyId) {
    try {
      const response = await API.post(
        API_CONFIG.ENDPOINTS.TENANT_ADD_PROPERTY(fin),
        { propertyId },
      );

      const result = await response.json();

      if (result.success) {
        // Notify other modules that tenant data has changed
        if (window.dashboardController) {
          window.dashboardController.markTenantDataChanged();
        }
        await this.loadTenants(); // Reload the list
      } else {
        alert("Failed to assign tenant to property: " + result.error);
      }
    } catch (error) {
      console.error("Error assigning tenant to property:", error);
      alert("Error assigning tenant to property. Please try again.");
    }
  }

  // Utility method to escape HTML to prevent XSS
  escapeHtml(text) {
    if (text == null || text === undefined) {
      return "";
    }
    const map = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#039;",
    };
    return String(text).replace(/[&<>"']/g, (m) => map[m]);
  }

  formatDate(dateValue) {
    if (!dateValue) return "";
    const d = new Date(dateValue);
    if (isNaN(d.getTime())) return "";
    const day = String(d.getDate()).padStart(2, "0");
    const month = String(d.getMonth() + 1).padStart(2, "0");
    return `${day}/${month}/${d.getFullYear()}`;
  }

  // Method to get registration status badge
  // "male" → "Male"/"Nam"; unknown values are shown as stored, capitalised.
  genderLabel(gender) {
    const key = String(gender).toLowerCase();
    if (["male", "female", "other"].includes(key)) {
      return tText(`detail.genders.${key}`);
    }
    return gender.charAt(0).toUpperCase() + gender.slice(1);
  }

  getRegistrationStatusBadge(status) {
    switch (status) {
      case "registered":
        return `<span class="badge bg-success">${t("status.registered")}</span>`;
      case "pending":
        return `<span class="badge bg-warning">${t("status.pending")}</span>`;
      case "pending_deregistration":
        return `<span class="badge bg-info">${t("status.pendingDeregistration")}</span>`;
      case "unregistered":
      default:
        return `<span class="badge bg-secondary">${t("status.unregistered")}</span>`;
    }
  }

  // Method to render todo badge with popover
  renderTenantTodoBadge(tenant) {
    if (!tenant.todos || tenant.todos.length === 0) {
      return "";
    }

    const pendingTodos = tenant.todos.filter((todo) => !todo.completed);
    if (pendingTodos.length === 0) {
      return "";
    }

    const todoListHtml = pendingTodos
      .map((todo) => {
        let todoHtml = `<div class="todo-item">• ${this.escapeHtml(todo.text)}`;

        // Add completion info if available (for historical data)
        if (todo.completedBy && todo.completedAt) {
          const completedDate = new Date(todo.completedAt);
          const dateStr = completedDate.toLocaleDateString("en-GB", {
            day: "2-digit",
            month: "2-digit",
            year: "numeric",
          });
          todoHtml += `<div class="todo-completion-info">${t("todo.completedByOn", { name: todo.completedBy, date: dateStr })}</div>`;
        }

        todoHtml += "</div>";
        return todoHtml;
      })
      .join("");

    const badgeId = `todo-badge-${tenant._id}`;
    const popoverId = `todo-popover-${tenant._id}`;

    return `
      <span
        class="badge bg-warning text-dark tenant-todo-badge position-relative"
        id="${badgeId}"
        data-tenant-id="${tenant._id}"
        style="cursor: pointer;"
      >
        <i class="bi bi-list-task"></i> ${pendingTodos.length}
        <div class="tenant-todo-popover" id="${popoverId}" style="display: none;">
          <div class="popover-header">${t("todo.pendingTasks", { count: pendingTodos.length })}</div>
          <div class="popover-body">${todoListHtml}</div>
        </div>
      </span>
    `;
  }

  // Setup event listeners for todo badge hover interactions
  setupTodoBadgeListeners() {
    const badges = document.querySelectorAll(".tenant-todo-badge");
    badges.forEach((badge) => {
      const popover = badge.querySelector(".tenant-todo-popover");
      if (!popover) return;

      badge.addEventListener("mouseenter", () => {
        popover.style.display = "block";
      });

      badge.addEventListener("mouseleave", () => {
        popover.style.display = "none";
      });
    });
  }

  // 3-state toggle button methods
  toggleRegistrationStatus() {
    const button = document.getElementById("tenantRegistrationStatus");
    const hiddenInput = document.getElementById(
      "tenantRegistrationStatusHidden",
    );

    if (!button || !hiddenInput) return;

    const currentStatus = button.getAttribute("data-status");
    let nextStatus;

    // Cycle through states: unregistered → pending → registered → pending_deregistration → unregistered
    switch (currentStatus) {
      case "unregistered":
        nextStatus = "pending";
        break;
      case "pending":
        nextStatus = "registered";
        break;
      case "registered":
        nextStatus = "pending_deregistration";
        break;
      case "pending_deregistration":
        nextStatus = "unregistered";
        break;
      default:
        nextStatus = "unregistered";
    }

    this.setRegistrationStatus(nextStatus);
  }

  setRegistrationStatus(status) {
    const button = document.getElementById("tenantRegistrationStatus");
    const hiddenInput = document.getElementById(
      "tenantRegistrationStatusHidden",
    );
    const statusText = button.querySelector(".status-text");

    if (!button || !hiddenInput || !statusText) return;

    // Update button attributes
    button.setAttribute("data-status", status);
    hiddenInput.value = status;

    // Update button text
    switch (status) {
      case "registered":
        statusText.textContent = tText("status.registered");
        break;
      case "pending":
        statusText.textContent = tText("status.pending");
        break;
      case "pending_deregistration":
        statusText.textContent = tText("status.pendingDeregistration");
        break;
      case "unregistered":
      default:
        statusText.textContent = tText("status.unregistered");
    }

    // Check for changes to update the submit button state
    this.checkForChanges();
  }

  // Use global image utilities
  normalizeImageUrl(url) {
    return ImageUtils.normalizeImageUrl(url);
  }

  getOptimizedAvatarUrl(url, size = "small") {
    return ImageUtils.getOptimizedImageUrl(url, size);
  }

  // Public method to refresh the tenants list
  refresh() {
    // Reload current property if one is selected
    if (this.selectedProperty === "UNASSIGNED") {
      this.loadUnassignedTenants();
    } else if (this.selectedProperty) {
      this.loadTenantsForProperty(this.selectedProperty);
    } else {
      this.loadTenants();
    }
  }

  // Multiple image upload methods
  openImageUpload(type) {
    this.currentUploadType = type;
    const fileInput = document.getElementById("imageUploadInput");
    fileInput.click();

    // Add event listener for file selection (supports multiple files)
    fileInput.onchange = (e) => {
      if (e.target.files.length > 0) {
        this.uploadMultipleImages(Array.from(e.target.files), type);
      }
    };
  }

  async uploadMultipleImages(files, type) {
    const uploadButton = document.querySelector(
      `button[onclick="tenantManager.openImageUpload('${type}')"]`,
    );
    const originalText = uploadButton.innerHTML;

    try {
      // Show loading state
      uploadButton.disabled = true;
      uploadButton.innerHTML = `<i class="bi bi-hourglass-split"></i> ${t("form.uploadingImages", { count: files.length })}`;

      const uploadPromises = files.map((file) => this.uploadSingleImage(file));
      const results = await Promise.all(uploadPromises);

      // Add successful uploads to the image array
      const imageArray =
        type === "passport" ? this.passportPics : this.visaPics;
      results.forEach((result) => {
        if (result.success) {
          console.log("🔗 Received image URL from upload:", result.url);
          console.log("🔧 Original URL from backend:", result.originalUrl);
          console.log("🔧 Public ID from backend:", result.publicId);

          // Ensure URL is properly formatted
          let imageUrl = result.url;
          if (imageUrl && !imageUrl.startsWith("http")) {
            // If it's a relative URL starting with /, prepend the API base URL
            if (imageUrl.startsWith("/")) {
              imageUrl = API_CONFIG.BASE_URL + imageUrl;
            } else {
              // Otherwise assume it needs https:// prefix
              imageUrl = "https://" + imageUrl;
            }
          }

          console.log("🔗 Final image URL to store:", imageUrl);
          imageArray.push(imageUrl);
        }
      });

      // Update gallery display
      this.updateImageGallery(type);
      this.checkForChanges();

      const successCount = results.filter((r) => r.success).length;
      console.log(
        `✅ ${successCount}/${files.length} ${type} images uploaded successfully`,
      );

      if (successCount < files.length) {
        alert(tText("msg.someUploadsFailed", { ok: successCount, total: files.length }));
      }
    } catch (error) {
      console.error(`Error uploading ${type} images:`, error);
      alert(tText("msg.uploadImagesError"));
    } finally {
      // Restore button state
      uploadButton.disabled = false;
      uploadButton.innerHTML = originalText;
    }
  }

  async uploadSingleImage(file) {
    try {
      const formData = new FormData();
      formData.append("image", file);

      const uploadUrl = buildApiUrl(
        API_CONFIG.ENDPOINTS.UPLOAD_TENANT_DOCUMENT,
      );
      console.log("🔧 Upload URL:", uploadUrl);
      console.log("🔧 Base URL:", API_CONFIG.BASE_URL);

      const response = await fetch(uploadUrl, {
        method: "POST",
        credentials: "include", // Important for cookies
        headers: {
          Authorization: `Bearer ${getAuthToken()}`,
        },
        body: formData,
      });

      return await response.json();
    } catch (error) {
      return { success: false, error: error.message };
    }
  }

  addImageFromUrl(type) {
    const urlInput = document.getElementById(
      `tenant${type.charAt(0).toUpperCase() + type.slice(1)}PicUrl`,
    );
    const url = urlInput.value.trim();

    if (!url) {
      alert(tText("msg.invalidImageUrl"));
      return;
    }

    // Add to appropriate array
    const imageArray = type === "passport" ? this.passportPics : this.visaPics;
    if (!imageArray.includes(url)) {
      imageArray.push(url);
      this.updateImageGallery(type);
      urlInput.value = ""; // Clear input after adding
      this.checkForChanges();
    } else {
      alert(tText("msg.imageAlreadyAdded"));
    }
  }

  removeImage(type, index) {
    const imageArray = type === "passport" ? this.passportPics : this.visaPics;
    imageArray.splice(index, 1);
    this.updateImageGallery(type);
    this.checkForChanges();
  }

  handleImageError(imgElement, proxyUrl) {
    console.error("❌ Image failed to load via proxy:", proxyUrl);
    console.error("Image element:", imgElement);
    console.error("Current src attribute:", imgElement.src);
    console.error(
      "Has fallback been attempted?",
      imgElement.hasAttribute("data-fallback-attempted"),
    );

    // Try to extract Cloudinary path from proxy URL and create direct Cloudinary URL
    try {
      // Extract the path after image-proxy/
      const match = proxyUrl.match(/image-proxy\/(.+)$/);
      if (match) {
        const cloudinaryPath = match[1];
        const directUrl = `https://res.cloudinary.com/djye0w3gi/image/upload/${cloudinaryPath}`;
        console.log("🔄 Trying direct Cloudinary URL as fallback:", directUrl);

        // Set a flag to prevent infinite recursion
        if (!imgElement.hasAttribute("data-fallback-attempted")) {
          imgElement.setAttribute("data-fallback-attempted", "true");
          imgElement.src = directUrl;

          // Test if the direct URL is accessible by making a fetch request
          fetch(directUrl, { method: "HEAD" })
            .then((response) => {
              console.log(
                "🧪 Direct URL test result:",
                response.status,
                response.statusText,
              );
              if (!response.ok) {
                console.error("🚨 Direct URL also failed:", response.status);
              }
            })
            .catch((err) => {
              console.error("🚨 Direct URL fetch test failed:", err);
            });

          return;
        }
      }
    } catch (error) {
      console.error("Error creating fallback URL:", error);
    }

    // Final fallback: show error placeholder
    console.log("🚨 All fallback attempts failed, showing error placeholder");
    imgElement.style.objectFit = "cover";
    imgElement.style.backgroundColor = "#e9ecef";
    imgElement.src =
      "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='150' height='150' viewBox='0 0 150 150'><rect width='150' height='150' fill='%23e9ecef'/><text x='75' y='75' text-anchor='middle' dy='.3em' fill='%236c757d'>Image Failed</text></svg>";
  }

  updateImageGallery(type) {
    const gallery = document.getElementById(`${type}Gallery`);
    const imageArray = type === "passport" ? this.passportPics : this.visaPics;
    const hiddenInput = document.getElementById(
      `tenant${type.charAt(0).toUpperCase() + type.slice(1)}Pics`,
    );

    if (!gallery || !hiddenInput) {
      return;
    }

    // Update hidden input
    hiddenInput.value = JSON.stringify(imageArray);

    if (imageArray.length === 0) {
      gallery.innerHTML = `<div class="text-muted small">${t("form.noImagesYet")}</div>`;
      return;
    }

    // Create images with proper loading handling
    let html = '<div class="row g-2">';
    imageArray.forEach((url, index) => {
      const icon = type === "passport" ? "bi-passport" : "bi-credit-card";
      const imageHtml = `
                <div class="col-6 col-md-4 mb-3">
                    <div class="position-relative border rounded overflow-hidden">
                        <img src="${this.normalizeImageUrl(
        url,
      )}" alt="${type} ${index + 1}" 
                             class="img-fluid w-100" 
                             style="height: 150px; object-fit: contain; cursor: pointer; background-color: #f8f9fa;"
                             onclick="window.open('${url}', '_blank')" />
                        <button type="button" 
                                class="btn btn-danger position-absolute top-0 end-0 m-1"
                                onclick="tenantManager.removeImage('${type}', ${index})"
                                style="padding: 2px; font-size: 0.8rem; opacity: 0.9; border-radius: 50%; width: 28px; height: 28px; display: flex !important; align-items: center; justify-content: center; box-shadow: 0 2px 4px rgba(0,0,0,0.2); z-index: 1000; background-color: #dc3545 !important; border: 2px solid white; line-height: 1;"
                                onmouseover="this.style.opacity='1'; this.style.transform='scale(1.1)'"
                                onmouseout="this.style.opacity='0.9'; this.style.transform='scale(1)'"
                                title="${t("form.deleteImage")}">
                            ✕
                        </button>
                        <div class="position-absolute bottom-0 start-0 end-0 bg-primary bg-opacity-90 text-white text-center py-2">
                            <small><i class="bi ${icon} me-1"></i>${t(type === "passport" ? "form.passportImage" : "form.visaImage", { n: index + 1 })}</small>
                        </div>
                    </div>
                </div>
            `;
      html += imageHtml;
    });
    html += "</div>";

    gallery.innerHTML = html;
  }

  setupImageUrlListeners() {
    // These are no longer needed with the new multiple image approach
    // The URL inputs now have dedicated "Add" buttons
  }

  // Avatar upload methods
  openAvatarUpload() {
    const fileInput = document.getElementById("avatarUploadInput");
    fileInput.click();

    // Add event listener for file selection
    fileInput.onchange = (e) => {
      if (e.target.files.length > 0) {
        this.uploadAvatar(e.target.files[0]);
      }
    };
  }

  async uploadAvatar(file) {
    const uploadButton = document.querySelector(
      'button[onclick="tenantManager.openAvatarUpload()"]',
    );
    const originalText = uploadButton.innerHTML;

    try {
      // Show loading state
      uploadButton.disabled = true;
      uploadButton.innerHTML = `<i class="bi bi-hourglass-split"></i> ${t("form.uploadingAvatar")}`;

      const result = await this.uploadSingleImage(file);

      if (result.success) {
        console.log("🔗 Avatar uploaded successfully:", result.url);

        // Ensure URL is properly formatted
        let imageUrl = result.url;
        if (imageUrl && !imageUrl.startsWith("http")) {
          // If it's a relative URL starting with /, prepend the API base URL
          if (imageUrl.startsWith("/")) {
            imageUrl = API_CONFIG.BASE_URL + imageUrl;
          } else {
            // Otherwise assume it needs https:// prefix
            imageUrl = "https://" + imageUrl;
          }
        }

        this.avatar = imageUrl;
        this.updateAvatarPreview();
        this.checkForChanges();

        console.log("✅ Avatar set to:", this.avatar);
      } else {
        alert(tText("msg.avatarUploadFailed", { error: result.error }));
      }
    } catch (error) {
      console.error("Error uploading avatar:", error);
      alert(tText("msg.avatarUploadError"));
    } finally {
      // Restore button state
      uploadButton.disabled = false;
      uploadButton.innerHTML = originalText;
    }
  }

  addAvatarFromUrl() {
    const urlInput = document.getElementById("tenantAvatarUrl");
    const url = urlInput.value.trim();

    if (!url) {
      alert(tText("msg.invalidImageUrl"));
      return;
    }

    this.avatar = url;
    this.updateAvatarPreview();
    urlInput.value = ""; // Clear input after adding
    this.checkForChanges(); // Check for changes to enable submit button

    console.log("✅ Avatar set from URL:", this.avatar);
  }

  removeAvatar() {
    this.avatar = "";
    this.updateAvatarPreview();
    this.checkForChanges(); // Check for changes to enable submit button
    console.log("🗑️ Avatar removed");
  }

  updateCleaningFeeSubsidizedBadge() {
    const input = document.getElementById("tenantCleaningFee");
    const badge = document.getElementById("tenantCleaningFeeSubsidizedBadge");
    if (!input || !badge) return;

    const isSubsidized = input.value !== "" && parseFloat(input.value) === 0;
    badge.style.display = isSubsidized ? "" : "none";
  }

  updateAvatarPreview() {
    const preview = document.getElementById("avatarPreview");
    const hiddenInput = document.getElementById("tenantAvatar");

    if (!preview || !hiddenInput) {
      return;
    }

    // Update hidden input
    hiddenInput.value = this.avatar;

    if (!this.avatar) {
      preview.innerHTML = `<div class="text-muted small">${t("form.noAvatar")}</div>`;
      return;
    }

    preview.innerHTML = `
            <div class="position-relative d-inline-block">
                <img src="${this.getOptimizedAvatarUrl(
      this.avatar,
      "medium",
    )}" alt="Avatar preview" 
                     class="rounded-circle border" 
                     style="width: 80px; height: 80px; object-fit: cover; cursor: pointer;" 
                     onclick="window.open('${this.normalizeImageUrl(
      this.avatar,
    )}', '_blank')" />
                <button type="button" 
                        class="btn btn-danger position-absolute top-0 end-0"
                        onclick="tenantManager.removeAvatar()"
                        style="padding: 2px; font-size: 0.7rem; border-radius: 50%; width: 24px; height: 24px; display: flex !important; align-items: center; justify-content: center; transform: translate(25%, -25%);"
                        title="${t("form.removeAvatar")}">
                    ✕
                </button>
                <div class="text-center mt-2">
                    <small class="text-muted">${t("form.avatarPreview")}</small>
                </div>
            </div>
        `;
  }

  // ==================== SIGNATURE METHODS ====================
  // Only main tenants sign contracts, so the signature section shows only
  // while the tenant is main tenant for an assigned property. Drawing is the
  // first choice: ink on the pad is uploaded when the tenant is saved
  // (Add/Update Tenant) and becomes their signature. Uploading an image or
  // pasting a URL is the second choice and applies straight away. Whichever
  // happened last wins — an upload clears the pad.

  // Main tenant for any property currently assigned in the form (the
  // per-property "Main Tenant for this property" checkboxes).
  _isMainTenantInForm() {
    const assigned = new Set(this.selectedProperties || []);
    return (this.selectedPropertiesDetails || []).some(
      (p) => p.isMainTenant && assigned.has(p.propertyId),
    );
  }

  // One-time setup — the modal markup is static, so the pad, tab and Clear
  // listeners are bound once and reused for every tenant opened.
  _initSignaturePad() {
    if (this._signaturePad) return;
    const canvas = document.getElementById("tenantSignatureCanvas");
    if (!canvas) return;
    this._signaturePad = new SignaturePad(canvas, {
      onEnd: () => this._onSignaturePadChange(),
    });
    document
      .querySelectorAll("#tenantSigTabs [data-sig-tab]")
      .forEach((tab) =>
        tab.addEventListener("click", () =>
          this._switchSignatureTab(tab.dataset.sigTab),
        ),
      );
    document
      .getElementById("tenantSigClearBtn")
      ?.addEventListener("click", () => {
        this._signaturePad.clear();
        this._onSignaturePadChange();
      });
  }

  // Empty pad on the Draw tab every time the tenant modal opens.
  _resetSignaturePad() {
    this._initSignaturePad();
    this._signaturePad?.clear();
    this._switchSignatureTab("draw");
    this._renderSignaturePadState();
  }

  _switchSignatureTab(which) {
    document
      .querySelectorAll("#tenantSigTabs [data-sig-tab]")
      .forEach((tab) => {
        const active = tab.dataset.sigTab === which;
        tab.classList.toggle("active", active);
        tab.setAttribute("aria-pressed", String(active));
      });
    const drawPane = document.getElementById("tenantSigDrawPane");
    const uploadPane = document.getElementById("tenantSigUploadPane");
    if (drawPane) drawPane.style.display = which === "draw" ? "" : "none";
    if (uploadPane) uploadPane.style.display = which === "upload" ? "" : "none";
  }

  _onSignaturePadChange() {
    this._renderSignaturePadState();
    this.checkForChanges();
  }

  // "Sign here" hint, Clear button and the status line under the pad.
  _renderSignaturePadState() {
    const hasInk = !!this._signaturePad && !this._signaturePad.isEmpty();
    document
      .getElementById("tenantSignatureCanvas")
      ?.classList.toggle("has-ink", hasInk);
    document.getElementById("tenantSigHint")?.classList.toggle("hidden", hasInk);
    const clearBtn = document.getElementById("tenantSigClearBtn");
    if (clearBtn) clearBtn.disabled = !hasInk;

    const status = document.getElementById("tenantSigStatus");
    if (!status) return;
    const isEdit =
      document.getElementById("tenantForm")?.getAttribute("data-mode") ===
      "edit";
    const saveLabel = tText(isEdit ? "form.updateSubmit" : "form.addSubmit");
    if (hasInk) {
      status.className = "text-success";
      status.innerHTML = `<i class="bi bi-check-circle-fill me-1"></i>${t("form.sigWhenYouClick", {
        action: tText(this.signature ? "form.sigWillReplace" : "form.sigWillSave"),
        button: saveLabel,
      })}`;
    } else {
      status.className = "text-muted";
      status.textContent = this.signature ? tText("form.sigDrawToReplace") : "";
    }
  }

  // Ink on the pad that hasn't been uploaded yet. Ignored while the tenant
  // isn't a main tenant (the whole section is hidden then).
  _hasPendingDrawnSignature() {
    return (
      !!this._signaturePad &&
      !this._signaturePad.isEmpty() &&
      this._isMainTenantInForm()
    );
  }

  // Uploads the pad's ink — cropped, on white, at 3:1 to fit the contract
  // PDF's signature box — and returns its URL. Throws on failure.
  async _uploadDrawnSignature() {
    const blob = await this._signaturePad.toBlob();
    if (!blob) throw new Error("Nothing drawn on the signature pad");
    const file = new File([blob], `signature-${Date.now()}.png`, {
      type: "image/png",
    });
    const result = await this.uploadSingleImage(file);
    if (!result?.success || !result.url) {
      throw new Error(result?.error || "Upload failed");
    }
    return this._absoluteUploadUrl(result.url);
  }

  // The upload API returns a site-relative proxy path; signatures are
  // stored as absolute URLs.
  _absoluteUploadUrl(url) {
    if (!url || url.startsWith("http")) return url;
    return url.startsWith("/") ? API_CONFIG.BASE_URL + url : "https://" + url;
  }

  openSignatureUpload() {
    let input = document.getElementById("signatureUploadInput");
    if (!input) {
      input = document.createElement("input");
      input.type = "file";
      input.id = "signatureUploadInput";
      input.accept = "image/*";
      input.style.display = "none";
      document.body.appendChild(input);
    }

    input.onchange = (e) => {
      const file = e.target.files[0];
      // Reset so picking the same file again still fires a change
      e.target.value = "";
      if (file) this.uploadSignature(file);
    };
    input.click();
  }

  async uploadSignature(file) {
    const uploadButton = document.querySelector(
      'button[onclick="tenantManager.openSignatureUpload()"]',
    );
    const originalText = uploadButton?.innerHTML;

    try {
      if (uploadButton) {
        uploadButton.disabled = true;
        uploadButton.innerHTML =
          `<i class="bi bi-hourglass-split"></i> ${t("form.uploadingSignature")}`;
      }

      const result = await this.uploadSingleImage(file);

      if (result.success) {
        this.signature = this._absoluteUploadUrl(result.url);
        // The uploaded image is now the choice — drop any drawing in progress
        this._signaturePad?.clear();
        this.updateSignaturePreview();
        this.checkForChanges();
        console.log("✅ Signature set to:", this.signature);
      } else {
        alert(tText("msg.signatureUploadFailed", { error: result.error }));
      }
    } catch (error) {
      console.error("Error uploading signature:", error);
      alert(tText("msg.signatureUploadError"));
    } finally {
      if (uploadButton) {
        uploadButton.disabled = false;
        uploadButton.innerHTML = originalText;
      }
    }
  }

  setSignatureFromUrl() {
    const urlInput = document.getElementById("tenantSignatureUrl");
    const url = urlInput.value.trim();

    if (!url) {
      alert(tText("msg.invalidImageUrl"));
      return;
    }

    this.signature = this.normalizeImageUrl(url);
    this._signaturePad?.clear();
    this.updateSignaturePreview();
    urlInput.value = ""; // Clear input after adding
    this.checkForChanges();

    console.log("✅ Signature set from URL:", this.signature);
  }

  removeSignature() {
    this.signature = "";
    this.updateSignaturePreview();
    this.checkForChanges();
    console.log("🗑️ Signature removed");
  }

  // The tenant's saved (or just-uploaded) signature, above the pad.
  updateSignaturePreview() {
    const preview = document.getElementById("signaturePreview");
    if (preview) {
      preview.innerHTML = this.signature
        ? `
          <div class="tenant-sig-current d-inline-flex align-items-start gap-2">
            <div>
              <div class="small text-muted mb-1">${t("form.currentSignature")}</div>
              <img src="${this.escapeHtml(this.signature)}" alt="${t("form.currentSignature")}"
                   class="img-thumbnail" onclick="window.open(this.src, '_blank')" />
            </div>
            <button type="button" class="btn btn-sm btn-outline-danger mt-4"
                    onclick="tenantManager.removeSignature()" title="${t("form.removeSignature")}">
              <i class="bi bi-trash"></i>
            </button>
          </div>`
        : `<div class="text-muted small fst-italic">${t("form.noSignatureYet")}</div>`;
    }
    // The status line under the pad depends on whether one exists
    this._renderSignaturePadState();
  }

  toggleSignatureSection() {
    const section = document.getElementById("signatureSection");
    if (!section) return;
    section.style.display = this._isMainTenantInForm() ? "" : "none";
    this._modalSecNav?.refresh();
  }

  setupSignatureUrlListener() {
    const urlInput = document.getElementById("tenantSignatureUrl");
    if (urlInput) {
      // Remove existing event listener to avoid duplicates
      urlInput.removeEventListener("keypress", this.signatureUrlHandler);

      this.signatureUrlHandler = (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          this.setSignatureFromUrl();
        }
      };

      urlInput.addEventListener("keypress", this.signatureUrlHandler);
    }
  }

  setupStudentFieldToggle(tenant = null) {
    const passTypeEl = document.getElementById("tenantPassType");
    const industryRow = document.getElementById("tenantIndustryRow");
    const universityRow = document.getElementById("tenantUniversityRow");
    if (!passTypeEl || !industryRow || !universityRow) return;

    const applyToggle = () => {
      const isStudent = /student/i.test(passTypeEl.value);
      industryRow.style.display = isStudent ? "none" : "";
      universityRow.style.display = isStudent ? "" : "none";
    };

    // Apply immediately based on current value
    applyToggle();

    // Update on every change
    passTypeEl.removeEventListener("change", passTypeEl._studentToggleHandler);
    passTypeEl._studentToggleHandler = applyToggle;
    passTypeEl.addEventListener("change", passTypeEl._studentToggleHandler);
  }

  // Helper method to check if tenant has any main tenant properties
  hasMainTenantProperty(tenant) {
    if (!tenant.properties || !Array.isArray(tenant.properties)) {
      return false;
    }
    return tenant.properties.some((prop) => {
      // Handle both new object format and old string format
      return typeof prop === "object" && prop.isMainTenant;
    });
  }

  // Helper method to check if tenant is outdated (moveout date has passed)
  isTenantOutdated(tenant, propertyId) {
    if (!tenant.properties || !Array.isArray(tenant.properties)) {
      return false;
    }

    // If checking for a specific property
    if (propertyId && propertyId !== "UNASSIGNED") {
      const property = tenant.properties.find((prop) => {
        const propId = typeof prop === "object" ? prop.propertyId : prop;
        return propId === propertyId;
      });

      if (property && typeof property === "object" && property.moveoutDate) {
        const moveoutDate = new Date(property.moveoutDate);
        const today = new Date();
        today.setHours(0, 0, 0, 0); // Reset time to start of day
        return moveoutDate < today;
      }
      return false;
    }

    // For unassigned or general check, check if ANY property has passed moveout date
    return tenant.properties.some((prop) => {
      if (typeof prop === "object" && prop.moveoutDate) {
        const moveoutDate = new Date(prop.moveoutDate);
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        return moveoutDate < today;
      }
      return false;
    });
  }

  // Helper method to render property details for each tenant
  renderPropertyDetails(tenant) {
    if (!tenant.properties || tenant.properties.length === 0) {
      return '<div class="text-muted small">No properties assigned</div>';
    }

    let html = "";
    tenant.properties.forEach((prop, index) => {
      if (typeof prop === "object" && prop.propertyId) {
        // New format with detailed property info
        const propertyId = this.escapeHtml(prop.propertyId);
        const room = this.escapeHtml(
          prop.room ? getRoomTypeDisplayName(prop.room) : "N/A",
        );
        const moveinDate = prop.moveinDate
          ? new Date(prop.moveinDate).toLocaleDateString()
          : "N/A";
        const moveoutDate = prop.moveoutDate
          ? new Date(prop.moveoutDate).toLocaleDateString()
          : "Current";
        const isMain = prop.isMainTenant
          ? '<span class="badge bg-primary ms-1" style="font-size: 0.6em;">Main</span>'
          : "";

        html += `
                    <div class="mb-1 ${index > 0 ? "border-top pt-1" : ""}">
                        <div><strong>${propertyId}</strong> ${isMain}</div>
                        <small class="text-muted">Room: ${room} | In: ${moveinDate} | Out: ${moveoutDate}</small>
                    </div>
                `;
      } else {
        // Old format - just property ID string
        const propertyId =
          typeof prop === "string"
            ? prop
            : prop.propertyId || prop._id || "Unknown";
        html += `
                    <div class="mb-1 ${index > 0 ? "border-top pt-1" : ""}">
                        <div><strong>${this.escapeHtml(
          propertyId,
        )}</strong></div>
                        <small class="text-muted">Legacy format - no details</small>
                    </div>
                `;
      }
    });

    return html || '<div class="text-muted small">No properties assigned</div>';
  }

  setupChangeDetection() {
    // Set up event listeners for form fields to detect changes
    const form = document.getElementById("tenantForm");
    if (!form) return;

    const fieldsToWatch = [
      "tenantName",
      "tenantNickname",
      "tenantFin",
      "tenantPassIssueDate",
      "tenantPassport",
      "tenantVisaIssueDate",
      "tenantDateOfBirth",
      "tenantIndustry",
      "tenantUniversity",
      "tenantPhoneNumber",
      "tenantEmail",
      "tenantFacebookUrl",
      "tenantDeposit",
      "tenantDepositReceiver",
      "tenantCleaningFee",
      "tenantNotes",
    ];

    fieldsToWatch.forEach((fieldId) => {
      const field = document.getElementById(fieldId);
      if (field) {
        field.addEventListener("input", () => this.checkForChanges());
      }
    });

    document.getElementById("tenantCleaningFee")?.addEventListener("input", () =>
      this.updateCleaningFeeSubsidizedBadge(),
    );

    // Also listen for registration status changes
    const registrationButtons = form.querySelectorAll(
      'input[name="registrationStatus"]',
    );
    registrationButtons.forEach((button) => {
      button.addEventListener("change", () => this.checkForChanges());
    });

    // Listen for checkbox changes
    const isHouseCleanerCheckbox = document.getElementById(
      "tenantIsHouseCleaner",
    );
    if (isHouseCleanerCheckbox) {
      isHouseCleanerCheckbox.addEventListener("change", () =>
        this.checkForChanges(),
      );
    }
    const isUtilitySubsidizedCheckbox = document.getElementById(
      "tenantIsUtilitySubsidized",
    );
    if (isUtilitySubsidizedCheckbox) {
      isUtilitySubsidizedCheckbox.addEventListener("change", () =>
        this.checkForChanges(),
      );
    }
    ["tenantUsesElectricity", "tenantUsesWater", "tenantUsesGas"].forEach((id) => {
      document.getElementById(id)?.addEventListener("change", () => this.checkForChanges());
    });

    // Listen for select field changes
    document.getElementById("tenantGender")?.addEventListener("change", () => this.checkForChanges());
    document.getElementById("tenantPassType")?.addEventListener("change", () => this.checkForChanges());

    // Listen for roommate dropdown changes
    const roommateDropdown = document.getElementById("tenantRoommateId");
    if (roommateDropdown) {
      roommateDropdown.addEventListener("change", () => this.checkForChanges());
    }

    // Listen for global room/date/main tenant field changes
    const roomField = document.getElementById("tenantRoom");
    const moveInField = document.getElementById("tenantMoveInDate");
    const moveOutField = document.getElementById("tenantMoveOutDate");
    const mainTenantField = document.getElementById("tenantIsMainTenant");

    if (roomField) {
      roomField.addEventListener("change", () => {
        this.syncGlobalFieldToFirstProperty("room", roomField.value.toUpperCase());
      });
    }
    if (moveInField) {
      moveInField.addEventListener("change", () => {
        this.syncGlobalFieldToFirstProperty("moveinDate", moveInField.value);
      });
    }
    if (moveOutField) {
      moveOutField.addEventListener("change", () => {
        this.syncGlobalFieldToFirstProperty("moveoutDate", moveOutField.value);
      });
    }
    if (mainTenantField) {
      mainTenantField.addEventListener("change", () => {
        this.syncGlobalFieldToFirstProperty("isMainTenant", mainTenantField.checked);
      });
    }
  }

  // Sync global form field to first property in selectedPropertiesDetails
  syncGlobalFieldToFirstProperty(field, value) {
    if (this.selectedPropertiesDetails && this.selectedPropertiesDetails.length > 0) {
      this.selectedPropertiesDetails[0][field] = value;
      // Also update the property card UI if it exists
      this.updateSelectedPropertiesList();
    }
    this.checkForChanges();
  }

  // The payload as text (plus a signature drawn but not uploaded yet).
  // Same text as when the modal opened = nothing to update.
  tenantFormSignature() {
    const form = document.getElementById("tenantForm");
    if (!form) return null;
    try {
      return JSON.stringify(this.buildTenantData(form)) + (this._hasPendingDrawnSignature() ? "|drawn" : "");
    } catch {
      return null; // couldn't read the form: treat as changed rather than block saving
    }
  }

  // Update button: disabled while the form matches the tenant as loaded.
  // Until the user first touches the form the reference is re-taken, so
  // values filled in late (dropdowns whose options load afterwards) never
  // count as changes. Called from every place that edits tenant data.
  checkForChanges() {
    const form = document.getElementById("tenantForm");
    const submitBtn = document.getElementById("tenantSubmitBtn");
    if (!form || !submitBtn || this._tenantSaving) return;
    if (!this._tenantFormTouched) this._tenantSavedSignature = this.tenantFormSignature();
    const isEdit = form.getAttribute("data-mode") === "edit";
    const hasChanges = !isEdit || this.hasUnsavedTenantChanges();
    submitBtn.disabled = !hasChanges;
    submitBtn.classList.toggle("btn-primary", hasChanges);
    submitBtn.classList.toggle("btn-secondary", !hasChanges);
    if (hasChanges) submitBtn.removeAttribute("title");
    else submitBtn.title = tText("form.noChanges");
  }

  arraysEqual(arr1, arr2) {
    if (arr1.length !== arr2.length) return false;
    return arr1.every((item, index) => item === arr2[index]);
  }

  todosEqual(todos1, todos2) {
    if (todos1.length !== todos2.length) return false;

    return todos1.every((todo1, index) => {
      const todo2 = todos2[index];
      if (!todo2) return false;

      return (
        todo1.id === todo2.id &&
        todo1.text === todo2.text &&
        todo1.completed === todo2.completed
      );
    });
  }

  propertiesEqual(props1, props2) {
    if (props1.length !== props2.length) return false;

    return props1.every((prop1, index) => {
      const prop2 = props2[index];
      if (!prop2) return false;

      return (
        prop1.propertyId === prop2.propertyId &&
        prop1.isMainTenant === prop2.isMainTenant &&
        (prop1.room || "") === (prop2.room || "") &&
        (prop1.moveinDate || "") === (prop2.moveinDate || "") &&
        (prop1.moveoutDate || "") === (prop2.moveoutDate || "") &&
        !!prop1.noAircon === !!prop2.noAircon
      );
    });
  }

  // Setup clipboard paste functionality for image URL input fields
  setupClipboardPasteListeners() {
    // This will be called during init, but actual setup happens when modal is shown
    console.log("📋 Clipboard paste listeners initialized");
  }

  // Set up clipboard listeners specifically when modal is shown
  setupModalClipboardListeners() {
    const imageUrlFields = [
      "tenantAvatarUrl",
      "tenantPassportPicUrl",
      "tenantVisaPicUrl",
      "tenantSignatureUrl",
    ];

    imageUrlFields.forEach((fieldId) => {
      this.setupPasteListenerForField(fieldId);
    });

    console.log("📋 Modal clipboard listeners set up for tenant dialog");
  }

  setupPasteListenerForField(fieldId) {
    const field = document.getElementById(fieldId);
    if (field && !field.hasAttribute("data-paste-listener-added")) {
      field.setAttribute("data-paste-listener-added", "true");

      // Add paste event listener
      field.addEventListener("paste", async (e) => {
        e.preventDefault();
        await this.handleImagePaste(e, fieldId);
      });

      // Add visual feedback for paste capability
      this._applyPasteHint(field);

      // Add a visual indicator
      field.style.borderLeft = "3px solid #0d6efd";
      field.setAttribute("data-clipboard-enabled", "true");

      console.log(`✅ Clipboard paste listener added to ${fieldId}`);
    }
  }

  // Adds the "(Ctrl+V …)" hint to a paste-enabled field, in the current
  // language. The base text comes from the field's data-i18n-placeholder.
  _applyPasteHint(field) {
    const key = field.getAttribute("data-i18n-placeholder");
    if (!field.dataset.pasteBase) field.dataset.pasteBase = field.placeholder;
    const base = key ? i18next.t(key) : field.dataset.pasteBase;
    field.placeholder = base + tText("form.pasteHintSuffix");
    field.title = tText("form.pasteHintTitle");
  }

  async handleImagePaste(event, fieldId) {
    try {
      const items = (event.clipboardData || event.originalEvent?.clipboardData)
        ?.items;
      if (!items) {
        console.log("No clipboard items found");
        return;
      }

      let imageFound = false;

      // Check all clipboard items for images
      for (let i = 0; i < items.length; i++) {
        const item = items[i];

        if (item.type.indexOf("image") !== -1) {
          imageFound = true;
          const file = item.getAsFile();

          if (file) {
            console.log(
              `📋 Image pasted from clipboard to ${fieldId}:`,
              file.name,
              file.type,
            );
            await this.uploadClipboardImage(file, fieldId);
            break; // Handle only the first image found
          }
        }
      }

      if (!imageFound) {
        // Check if there's text content that might be an image URL
        const text =
          event.clipboardData?.getData("text") ||
          event.originalEvent?.clipboardData?.getData("text");
        if (text && this.isImageUrl(text)) {
          console.log(
            `📋 Image URL pasted from clipboard to ${fieldId}:`,
            text,
          );
          document.getElementById(fieldId).value = text;
        } else {
          console.log("No image found in clipboard");
          // Show a brief message to user
          this.showPasteMessage(fieldId, t("msg.noImageInClipboard"), "warning");
        }
      }
    } catch (error) {
      console.error("Error handling clipboard paste:", error);
      this.showPasteMessage(fieldId, t("msg.pasteError"), "error");
    }
  }

  async uploadClipboardImage(file, fieldId) {
    const field = document.getElementById(fieldId);
    const originalPlaceholder = field.placeholder;

    try {
      // Show uploading state
      field.placeholder = tText("form.uploadingFromClipboard");
      field.disabled = true;

      // Upload the image using existing upload method
      const result = await this.uploadSingleImage(file);

      if (result.success) {
        // Ensure URL is properly formatted
        let imageUrl = result.url;
        if (imageUrl && !imageUrl.startsWith("http")) {
          if (imageUrl.startsWith("/")) {
            imageUrl = API_CONFIG.BASE_URL + imageUrl;
          } else {
            imageUrl = "https://" + imageUrl;
          }
        }

        // Set the URL in the input field
        field.value = imageUrl;

        // Auto-add the image based on the field type
        if (fieldId === "tenantAvatarUrl") {
          this.addAvatarFromUrl();
        } else if (fieldId === "tenantPassportPicUrl") {
          this.addImageFromUrl("passport");
        } else if (fieldId === "tenantVisaPicUrl") {
          this.addImageFromUrl("visa");
        } else if (fieldId === "tenantSignatureUrl") {
          this.setSignatureFromUrl();
        }

        this.showPasteMessage(fieldId, t("msg.pasteUploaded"), "success");
        console.log(
          `✅ Clipboard image uploaded successfully to ${fieldId}:`,
          imageUrl,
        );
      } else {
        this.showPasteMessage(fieldId, t("msg.pasteUploadFailed", { error: result.error }), "error");
      }
    } catch (error) {
      console.error("Error uploading clipboard image:", error);
      this.showPasteMessage(fieldId, t("msg.pasteUploadError"), "error");
    } finally {
      // Restore field state
      field.placeholder = originalPlaceholder;
      field.disabled = false;
    }
  }

  isImageUrl(url) {
    // Simple check for image URL patterns
    return (
      /\.(jpg|jpeg|png|gif|webp|bmp)(\?.*)?$/i.test(url) ||
      url.includes("cloudinary.com") ||
      url.includes("imgur.com") ||
      url.includes("drive.google.com")
    );
  }

  showPasteMessage(fieldId, message, type) {
    // Create a temporary message element
    const field = document.getElementById(fieldId);
    const messageId = `paste-message-${fieldId}`;

    // Remove any existing message
    const existingMessage = document.getElementById(messageId);
    if (existingMessage) {
      existingMessage.remove();
    }

    const messageDiv = document.createElement("div");
    messageDiv.id = messageId;
    messageDiv.className = `alert alert-${type === "success" ? "success" : type === "warning" ? "warning" : "danger"
      } alert-dismissible fade show mt-2`;
    messageDiv.style.fontSize = "0.875rem";
    messageDiv.innerHTML = `
            <i class="bi bi-${type === "success"
        ? "check-circle"
        : type === "warning"
          ? "exclamation-triangle"
          : "x-circle"
      } me-1"></i>
            ${message}
        `;

    // Insert after the field
    field.parentNode.insertBefore(messageDiv, field.nextSibling);

    // Auto-remove after 3 seconds
    setTimeout(() => {
      if (messageDiv.parentNode) {
        messageDiv.remove();
      }
    }, 3000);
  }

  // Helper function to get move-in date for a tenant's specific property
  getTenantMoveInDate(tenant, propertyId) {
    if (!tenant.properties || !Array.isArray(tenant.properties)) {
      return null;
    }

    const property = tenant.properties.find(
      (prop) => typeof prop === "object" && prop.propertyId === propertyId,
    );

    if (property && property.moveinDate) {
      const date = new Date(property.moveinDate);
      const day = String(date.getDate()).padStart(2, "0");
      const month = String(date.getMonth() + 1).padStart(2, "0");
      const year = date.getFullYear();
      return `${day}/${month}/${year}`;
    }

    return null;
  }

  // Helper function to get move-out date for a tenant's specific property
  getTenantMoveOutDate(tenant, propertyId) {
    if (!tenant.properties || !Array.isArray(tenant.properties)) {
      return null;
    }

    const property = tenant.properties.find(
      (prop) => typeof prop === "object" && prop.propertyId === propertyId,
    );

    if (property && property.moveoutDate) {
      const date = new Date(property.moveoutDate);
      const day = String(date.getDate()).padStart(2, "0");
      const month = String(date.getMonth() + 1).padStart(2, "0");
      const year = date.getFullYear();
      return `${day}/${month}/${year}`;
    }

    return null;
  }

  copyTenantList(propertyId) {
    try {
      // Find tenants for this property
      const groupedTenants = this.groupTenantsByProperty(this.tenants);
      const tenantsInProperty = groupedTenants[propertyId];

      if (!tenantsInProperty || tenantsInProperty.length === 0) {
        alert(tText("msg.noTenantsForThisProperty"));
        return;
      }

      // Get property info for display
      const propertyInfo = this.getPropertyInfo(propertyId);
      const propertyDisplay = propertyInfo
        ? `${propertyInfo.address}, ${propertyInfo.unit}`
        : propertyId;

      // Sort: main tenant first
      const sortedTenants = [...tenantsInProperty].sort((a, b) => {
        const aMain = this.hasMainTenantProperty(a) ? 0 : 1;
        const bMain = this.hasMainTenantProperty(b) ? 0 : 1;
        return aMain - bMain;
      });

      // Format tenant list
      let copyText = `Property: ${propertyDisplay}\n\n`;

      sortedTenants.forEach((tenant, index) => {
        const ordinalNumber = index + 1;
        const isMainTenant = this.hasMainTenantProperty(tenant);
        const mainTenantIndicator = isMainTenant ? " ✅ (Main Tenant)" : "";

        copyText += `${ordinalNumber}. ${tenant.name}${mainTenantIndicator}\n`;
        copyText += `   FIN: ${tenant.fin}\n`;
        copyText += `   Passport: ${tenant.passportNumber}\n\n`;
      });

      // Copy to clipboard
      navigator.clipboard
        .writeText(copyText)
        .then(() => {
          // Show success message
          this.showCopySuccessMessage(tenantsInProperty.length);
        })
        .catch((err) => {
          console.error("Failed to copy to clipboard:", err);
          // Fallback: show the text in an alert
          alert(
            `${tc("copyFailedManual")}\n\n${copyText}`,
          );
        });
    } catch (error) {
      console.error("Error copying tenant list:", error);
      alert(tText("msg.copyListError"));
    }
  }

  copyAllTenants() {
    try {
      // Check if a property is selected
      if (!this.selectedProperty) {
        alert(tText("msg.selectPropertyFirst"));
        return;
      }

      // Check if there are tenants to copy
      if (!this.tenants || this.tenants.length === 0) {
        const message =
          this.selectedProperty === "UNASSIGNED"
            ? tText("msg.noUnassignedToCopy")
            : tText("msg.noTenantsForThisProperty");
        alert(message);
        return;
      }

      // Filter out outdated tenants
      const activeTenants = this.tenants.filter(
        (tenant) => !this.isTenantOutdated(tenant, this.selectedProperty),
      );

      if (activeTenants.length === 0) {
        alert(tText("msg.noActiveToCopy"));
        return;
      }

      // Get property info for display
      let propertyDisplay = "";
      if (this.selectedProperty === "UNASSIGNED") {
        propertyDisplay = "Unassigned Tenants";
      } else {
        const propertyInfo = this.getPropertyInfo(this.selectedProperty);
        propertyDisplay = propertyInfo
          ? `${propertyInfo.address}, ${propertyInfo.unit} (${this.selectedProperty})`
          : this.selectedProperty;
      }

      // Sort: main tenant first
      const sortedActiveTenants = [...activeTenants].sort((a, b) => {
        const aMain = this.hasMainTenantProperty(a) ? 0 : 1;
        const bMain = this.hasMainTenantProperty(b) ? 0 : 1;
        return aMain - bMain;
      });

      // Format tenant list with all requested fields
      let copyText = `Property: ${propertyDisplay}\n`;
      copyText += `Total Active Tenants: ${sortedActiveTenants.length}\n`;
      copyText += `Generated on: ${new Date().toLocaleString()}\n`;
      copyText += `${"=".repeat(80)}\n\n`;

      sortedActiveTenants.forEach((tenant, index) => {
        const ordinalNumber = index + 1;
        const isMainTenant = this.hasMainTenantProperty(tenant);
        const mainTenantIndicator = isMainTenant ? " ✅ (Main Tenant)" : "";
        const moveinDate = this.getTenantMoveInDate(
          tenant,
          this.selectedProperty,
        );

        copyText += `${ordinalNumber}. ${tenant.name}${mainTenantIndicator}\n`;
        copyText += `   FIN: ${tenant.fin || "N/A"}\n`;
        copyText += `   Passport: ${tenant.passportNumber || "N/A"}\n`;
        if (tenant.dateOfBirth) copyText += `   DOB: ${this.formatDate(tenant.dateOfBirth)}\n`;
        if (tenant.gender) copyText += `   Gender: ${tenant.gender.charAt(0).toUpperCase() + tenant.gender.slice(1)}\n`;
        if (tenant.passType) copyText += `   Pass Type: ${tenant.passType}\n`;
        if (tenant.industry) copyText += `   Industry: ${tenant.industry}\n`;
        if (tenant.university) copyText += `   University: ${tenant.university}\n`;
        if (moveinDate) {
          copyText += `   Move-in Date: ${moveinDate}\n`;
        }
        copyText += `\n`;
      });

      // Copy to clipboard
      navigator.clipboard
        .writeText(copyText)
        .then(() => {
          // Show success message
          this.showCopySuccessMessage(sortedActiveTenants.length);
        })
        .catch((err) => {
          console.error("Failed to copy to clipboard:", err);
          // Fallback: show the text in an alert
          alert(
            `${tc("copyFailedManual")}\n\n${copyText}`,
          );
        });
    } catch (error) {
      console.error("Error copying tenant list:", error);
      alert(tText("msg.copyListError"));
    }
  }

  copyRegisteredTenants() {
    try {
      // Check if a property is selected
      if (!this.selectedProperty) {
        alert(tText("msg.selectPropertyFirst"));
        return;
      }

      // Check if there are tenants to copy
      if (!this.tenants || this.tenants.length === 0) {
        const message =
          this.selectedProperty === "UNASSIGNED"
            ? tText("msg.noUnassignedToCopy")
            : tText("msg.noTenantsForThisProperty");
        alert(message);
        return;
      }

      // Filter for all registered tenants, regardless of active/outdated status
      const registeredTenants = this.tenants.filter((tenant) => {
        const registrationStatus =
          tenant.registrationStatus ||
          (tenant.isRegistered ? "registered" : "unregistered");
        return registrationStatus === "registered";
      });

      // Check if there are any registered tenants
      if (registeredTenants.length === 0) {
        const message =
          this.selectedProperty === "UNASSIGNED"
            ? tText("msg.noRegisteredUnassigned")
            : tText("msg.noRegisteredForProperty");
        alert(message);
        return;
      }

      // Get property info for display
      let propertyDisplay = "";
      if (this.selectedProperty === "UNASSIGNED") {
        propertyDisplay = "Unassigned Tenants";
      } else {
        const propertyInfo = this.getPropertyInfo(this.selectedProperty);
        propertyDisplay = propertyInfo
          ? `${propertyInfo.address}, ${propertyInfo.unit} (${this.selectedProperty})`
          : this.selectedProperty;
      }

      // Sort: main tenant first
      const sortedRegisteredTenants = [...registeredTenants].sort((a, b) => {
        const aMain = this.hasMainTenantProperty(a) ? 0 : 1;
        const bMain = this.hasMainTenantProperty(b) ? 0 : 1;
        return aMain - bMain;
      });

      // Format tenant list with all requested fields
      let copyText = `Property: ${propertyDisplay}\n`;
      copyText += `Registered Tenants (All): ${sortedRegisteredTenants.length}\n`;
      copyText += `Generated on: ${new Date().toLocaleString()}\n`;
      copyText += `${"=".repeat(80)}\n\n`;

      sortedRegisteredTenants.forEach((tenant, index) => {
        const ordinalNumber = index + 1;
        const isMainTenant = this.hasMainTenantProperty(tenant);
        const mainTenantIndicator = isMainTenant ? " ✅ (Main Tenant)" : "";
        const moveinDate = this.getTenantMoveInDate(
          tenant,
          this.selectedProperty,
        );

        copyText += `${ordinalNumber}. ${tenant.name}${mainTenantIndicator}\n`;
        copyText += `   FIN: ${tenant.fin || "N/A"}\n`;
        copyText += `   Passport: ${tenant.passportNumber || "N/A"}\n`;
        if (tenant.dateOfBirth) copyText += `   DOB: ${this.formatDate(tenant.dateOfBirth)}\n`;
        if (tenant.gender) copyText += `   Gender: ${tenant.gender.charAt(0).toUpperCase() + tenant.gender.slice(1)}\n`;
        if (tenant.passType) copyText += `   Pass Type: ${tenant.passType}\n`;
        if (tenant.industry) copyText += `   Industry: ${tenant.industry}\n`;
        if (tenant.university) copyText += `   University: ${tenant.university}\n`;
        if (moveinDate) {
          copyText += `   Move-in Date: ${moveinDate}\n`;
        }
        copyText += `\n`;
      });

      // Copy to clipboard
      navigator.clipboard
        .writeText(copyText)
        .then(() => {
          // Show success message
          this.showCopySuccessMessage(registeredTenants.length);
        })
        .catch((err) => {
          console.error("Failed to copy to clipboard:", err);
          // Fallback: show the text in an alert
          alert(
            `${tc("copyFailedManual")}\n\n${copyText}`,
          );
        });
    } catch (error) {
      console.error("Error copying registered tenant list:", error);
      alert(tText("msg.copyRegisteredError"));
    }
  }

  copyRegisteredTenantsWithDates() {
    try {
      // Check if a property is selected
      if (!this.selectedProperty) {
        alert(tText("msg.selectPropertyFirst"));
        return;
      }

      // Check if there are tenants to copy
      if (!this.tenants || this.tenants.length === 0) {
        const message =
          this.selectedProperty === "UNASSIGNED"
            ? tText("msg.noUnassignedToCopy")
            : tText("msg.noTenantsForThisProperty");
        alert(message);
        return;
      }

      // Filter for all registered tenants, regardless of active/outdated status
      const registeredTenants = this.tenants.filter((tenant) => {
        const registrationStatus =
          tenant.registrationStatus ||
          (tenant.isRegistered ? "registered" : "unregistered");
        return registrationStatus === "registered";
      });

      // Check if there are any registered tenants
      if (registeredTenants.length === 0) {
        const message =
          this.selectedProperty === "UNASSIGNED"
            ? tText("msg.noRegisteredUnassigned")
            : tText("msg.noRegisteredForProperty");
        alert(message);
        return;
      }

      // Get property info for display
      let propertyDisplay = "";
      if (this.selectedProperty === "UNASSIGNED") {
        propertyDisplay = "Unassigned Tenants";
      } else {
        const propertyInfo = this.getPropertyInfo(this.selectedProperty);
        propertyDisplay = propertyInfo
          ? `${propertyInfo.address}, ${propertyInfo.unit} (${this.selectedProperty})`
          : this.selectedProperty;
      }

      // Sort: main tenant first
      const sortedRegisteredTenants = [...registeredTenants].sort((a, b) => {
        const aMain = this.hasMainTenantProperty(a) ? 0 : 1;
        const bMain = this.hasMainTenantProperty(b) ? 0 : 1;
        return aMain - bMain;
      });

      // Format tenant list with move-in and move-out dates
      let copyText = `Property: ${propertyDisplay}\n`;
      copyText += `Registered Tenants (All) with Move-in/Move-out: ${sortedRegisteredTenants.length}\n`;
      copyText += `Generated on: ${new Date().toLocaleString()}\n`;
      copyText += `${"=".repeat(80)}\n\n`;

      sortedRegisteredTenants.forEach((tenant, index) => {
        const ordinalNumber = index + 1;
        const isMainTenant = this.hasMainTenantProperty(tenant);
        const mainTenantIndicator = isMainTenant ? " ✅ (Main Tenant)" : "";
        const moveinDate = this.getTenantMoveInDate(
          tenant,
          this.selectedProperty,
        );
        const moveoutDate = this.getTenantMoveOutDate(
          tenant,
          this.selectedProperty,
        );

        copyText += `${ordinalNumber}. ${tenant.name}${mainTenantIndicator}\n`;
        copyText += `   FIN: ${tenant.fin || "N/A"}\n`;
        copyText += `   Passport: ${tenant.passportNumber || "N/A"}\n`;
        copyText += `   Move-in Date: ${moveinDate || "N/A"}\n`;
        copyText += `   Move-out Date: ${moveoutDate || "N/A"}\n`;
        if (tenant.dateOfBirth) copyText += `   DOB: ${this.formatDate(tenant.dateOfBirth)}\n`;
        if (tenant.gender) copyText += `   Gender: ${tenant.gender.charAt(0).toUpperCase() + tenant.gender.slice(1)}\n`;
        if (tenant.passType) copyText += `   Pass Type: ${tenant.passType}\n`;
        if (tenant.industry) copyText += `   Industry: ${tenant.industry}\n`;
        if (tenant.university) copyText += `   University: ${tenant.university}\n`;
        copyText += `\n`;
      });

      // Copy to clipboard
      navigator.clipboard
        .writeText(copyText)
        .then(() => {
          // Show success message
          this.showCopySuccessMessage(registeredTenants.length);
        })
        .catch((err) => {
          console.error("Failed to copy to clipboard:", err);
          // Fallback: show the text in an alert
          alert(
            `${tc("copyFailedManual")}\n\n${copyText}`,
          );
        });
    } catch (error) {
      console.error("Error copying registered tenant list:", error);
      alert(tText("msg.copyRegisteredError"));
    }
  }

  copyRegisteredAndPendingTenants(includeMoveIn = true) {
    try {
      // Check if a property is selected
      if (!this.selectedProperty) {
        alert(tText("msg.selectPropertyFirst"));
        return;
      }

      // Check if there are tenants to copy
      if (!this.tenants || this.tenants.length === 0) {
        const message =
          this.selectedProperty === "UNASSIGNED"
            ? tText("msg.noUnassignedToCopy")
            : tText("msg.noTenantsForThisProperty");
        alert(message);
        return;
      }

      // Helper to get registration status
      const getStatus = (tenant) =>
        tenant.registrationStatus ||
        (tenant.isRegistered ? "registered" : "unregistered");

      // Filter for registered tenants, regardless of active/outdated status
      const registeredTenants = this.tenants.filter(
        (tenant) => getStatus(tenant) === "registered",
      );

      // Filter for pending tenants, regardless of active/outdated status
      const pendingTenants = this.tenants.filter(
        (tenant) => getStatus(tenant) === "pending",
      );

      const totalCount = registeredTenants.length + pendingTenants.length;

      // Check if there are any matching tenants
      if (totalCount === 0) {
        const message =
          this.selectedProperty === "UNASSIGNED"
            ? tText("msg.noRegPendingUnassigned")
            : tText("msg.noRegPendingForProperty");
        alert(message);
        return;
      }

      // Get property info for display
      let propertyDisplay = "";
      if (this.selectedProperty === "UNASSIGNED") {
        propertyDisplay = "Unassigned Tenants";
      } else {
        const propertyInfo = this.getPropertyInfo(this.selectedProperty);
        propertyDisplay = propertyInfo
          ? `${propertyInfo.address}, ${propertyInfo.unit}`
          : this.selectedProperty;
      }

      // Merge registered + pending, sort main tenant first
      const allEligibleTenants = [...registeredTenants, ...pendingTenants].sort((a, b) => {
        const aMain = this.hasMainTenantProperty(a) ? 0 : 1;
        const bMain = this.hasMainTenantProperty(b) ? 0 : 1;
        return aMain - bMain;
      });

      // Helper to format a single tenant entry (WhatsApp/Messenger friendly)
      const formatTenant = (tenant, index) => {
        const isMainTenant = this.hasMainTenantProperty(tenant);
        const mainTenantIndicator = isMainTenant ? " (Main)" : "";
        const isOutdated = this.isTenantOutdated(tenant, this.selectedProperty);
        const movedOutIndicator = isOutdated ? " (Moved out)" : "";

        let entry = `${index}. ${tenant.name}${mainTenantIndicator}${movedOutIndicator}`;
        entry += `\nFIN: ${tenant.fin || "-"}`;
        entry += `\nPassport: ${tenant.passportNumber || "-"}`;
        if (tenant.dateOfBirth) entry += `\nDOB: ${this.formatDate(tenant.dateOfBirth)}`;
        if (tenant.gender) entry += `\nGender: ${tenant.gender.charAt(0).toUpperCase() + tenant.gender.slice(1)}`;
        if (tenant.passType) entry += `\nPass Type: ${tenant.passType}`;
        if (tenant.industry) entry += `\nIndustry: ${tenant.industry}`;
        if (tenant.university) entry += `\nUniversity: ${tenant.university}`;
        if (includeMoveIn) {
          const moveinDate = this.getTenantMoveInDate(tenant, this.selectedProperty);
          if (moveinDate) {
            entry += `\nMove-in: ${moveinDate}`;
          }
        }
        return entry;
      };

      // Build the copy text (WhatsApp/Messenger friendly format) — flat list
      let copyText = `📍 ${propertyDisplay}\n\n`;

      allEligibleTenants.forEach((tenant, idx) => {
        copyText += formatTenant(tenant, idx + 1) + "\n\n";
      });

      // Summary
      copyText += `📊 Total: ${totalCount}`;

      // Copy to clipboard
      navigator.clipboard
        .writeText(copyText)
        .then(() => {
          this.showCopySuccessMessage(totalCount);
        })
        .catch((err) => {
          console.error("Failed to copy to clipboard:", err);
          alert(`${tc("copyFailedManual")}\n\n${copyText}`);
        });
    } catch (error) {
      console.error("Error copying registered and pending tenant list:", error);
      alert(tText("msg.copyListError"));
    }
  }

  // Copy tenants marked "pending_deregistration" (WhatsApp/Messenger friendly),
  // with move-in/move-out dates since deregistration follows the move-out.
  copyPendingDeregistrationTenants() {
    try {
      if (!this.selectedProperty) {
        alert(tText("msg.selectPropertyFirst"));
        return;
      }

      const pendingDeregTenants = (this.tenants || []).filter((tenant) => {
        const status =
          tenant.registrationStatus ||
          (tenant.isRegistered ? "registered" : "unregistered");
        return status === "pending_deregistration";
      });

      if (pendingDeregTenants.length === 0) {
        const message =
          this.selectedProperty === "UNASSIGNED"
            ? tText("msg.noPendingDeregUnassigned")
            : tText("msg.noPendingDeregForProperty");
        alert(message);
        return;
      }

      let propertyDisplay = "";
      if (this.selectedProperty === "UNASSIGNED") {
        propertyDisplay = "Unassigned Tenants";
      } else {
        const propertyInfo = this.getPropertyInfo(this.selectedProperty);
        propertyDisplay = propertyInfo
          ? `${propertyInfo.address}, ${propertyInfo.unit}`
          : this.selectedProperty;
      }

      // Main tenant first
      const sortedTenants = [...pendingDeregTenants].sort((a, b) => {
        const aMain = this.hasMainTenantProperty(a) ? 0 : 1;
        const bMain = this.hasMainTenantProperty(b) ? 0 : 1;
        return aMain - bMain;
      });

      let copyText = `📍 ${propertyDisplay}\n`;
      copyText += `🔻 Pending Deregistration\n\n`;

      sortedTenants.forEach((tenant, idx) => {
        const mainTenantIndicator = this.hasMainTenantProperty(tenant) ? " (Main)" : "";
        const moveinDate = this.getTenantMoveInDate(tenant, this.selectedProperty);
        const moveoutDate = this.getTenantMoveOutDate(tenant, this.selectedProperty);

        copyText += `${idx + 1}. ${tenant.name}${mainTenantIndicator}`;
        copyText += `\nFIN: ${tenant.fin || "-"}`;
        copyText += `\nPassport: ${tenant.passportNumber || "-"}`;
        if (tenant.passType) copyText += `\nPass Type: ${tenant.passType}`;
        copyText += `\nMove-in: ${moveinDate || "-"}`;
        copyText += `\nMove-out: ${moveoutDate || "-"}`;
        copyText += "\n\n";
      });

      copyText += `📊 Total: ${sortedTenants.length}`;

      navigator.clipboard
        .writeText(copyText)
        .then(() => {
          this.showCopySuccessMessage(sortedTenants.length);
        })
        .catch((err) => {
          console.error("Failed to copy to clipboard:", err);
          alert(`${tc("copyFailedManual")}\n\n${copyText}`);
        });
    } catch (error) {
      console.error("Error copying pending deregistration tenant list:", error);
      alert(tText("msg.copyListError"));
    }
  }

  copyOutdatedTenants() {
    try {
      // Check if a property is selected
      if (!this.selectedProperty) {
        alert(tText("msg.selectPropertyFirst"));
        return;
      }

      // Check if there are tenants to copy
      if (!this.tenants || this.tenants.length === 0) {
        const message =
          this.selectedProperty === "UNASSIGNED"
            ? tText("msg.noUnassignedToCopy")
            : tText("msg.noTenantsForThisProperty");
        alert(message);
        return;
      }

      // Filter for only outdated tenants
      const outdatedTenants = this.tenants.filter((tenant) =>
        this.isTenantOutdated(tenant, this.selectedProperty),
      );

      // Check if there are any outdated tenants
      if (outdatedTenants.length === 0) {
        const message =
          this.selectedProperty === "UNASSIGNED"
            ? tText("msg.noOutdatedUnassigned")
            : tText("msg.noOutdatedForProperty");
        alert(message);
        return;
      }

      // Get property info for display
      let propertyDisplay = "";
      if (this.selectedProperty === "UNASSIGNED") {
        propertyDisplay = "Unassigned Tenants";
      } else {
        const propertyInfo = this.getPropertyInfo(this.selectedProperty);
        propertyDisplay = propertyInfo
          ? `${propertyInfo.address}, ${propertyInfo.unit} (${this.selectedProperty})`
          : this.selectedProperty;
      }

      // Sort: main tenant first
      const sortedOutdatedTenants = [...outdatedTenants].sort((a, b) => {
        const aMain = this.hasMainTenantProperty(a) ? 0 : 1;
        const bMain = this.hasMainTenantProperty(b) ? 0 : 1;
        return aMain - bMain;
      });

      // Format tenant list with all requested fields
      let copyText = `Property: ${propertyDisplay}\n`;
      copyText += `Outdated Tenants Only: ${sortedOutdatedTenants.length}\n`;
      copyText += `Generated on: ${new Date().toLocaleString()}\n`;
      copyText += `${"=".repeat(80)}\n\n`;

      sortedOutdatedTenants.forEach((tenant, index) => {
        const ordinalNumber = index + 1;
        const isMainTenant = this.hasMainTenantProperty(tenant);
        const mainTenantIndicator = isMainTenant ? " ✅ (Main Tenant)" : "";
        const moveinDate = this.getTenantMoveInDate(
          tenant,
          this.selectedProperty,
        );

        // Get moveout date
        let moveoutDate = "N/A";
        if (tenant.properties && Array.isArray(tenant.properties)) {
          const property = tenant.properties.find((prop) => {
            const propId = typeof prop === "object" ? prop.propertyId : prop;
            return this.selectedProperty !== "UNASSIGNED"
              ? propId === this.selectedProperty
              : true;
          });
          if (
            property &&
            typeof property === "object" &&
            property.moveoutDate
          ) {
            const date = new Date(property.moveoutDate);
            const day = String(date.getDate()).padStart(2, "0");
            const month = String(date.getMonth() + 1).padStart(2, "0");
            const year = date.getFullYear();
            moveoutDate = `${day}/${month}/${year}`;
          }
        }

        copyText += `${ordinalNumber}. ${tenant.name}${mainTenantIndicator}\n`;
        copyText += `   FIN: ${tenant.fin || "N/A"}\n`;
        copyText += `   Passport: ${tenant.passportNumber || "N/A"}\n`;
        if (tenant.dateOfBirth) copyText += `   DOB: ${this.formatDate(tenant.dateOfBirth)}\n`;
        if (tenant.gender) copyText += `   Gender: ${tenant.gender.charAt(0).toUpperCase() + tenant.gender.slice(1)}\n`;
        if (tenant.passType) copyText += `   Pass Type: ${tenant.passType}\n`;
        if (tenant.industry) copyText += `   Industry: ${tenant.industry}\n`;
        if (tenant.university) copyText += `   University: ${tenant.university}\n`;
        if (moveinDate) {
          copyText += `   Move-in Date: ${moveinDate}\n`;
        }
        copyText += `   Move-out Date: ${moveoutDate}\n`;
        copyText += `\n`;
      });

      // Copy to clipboard
      navigator.clipboard
        .writeText(copyText)
        .then(() => {
          // Show success message
          this.showCopySuccessMessage(outdatedTenants.length);
        })
        .catch((err) => {
          console.error("Failed to copy to clipboard:", err);
          // Fallback: show the text in an alert
          alert(
            `${tc("copyFailedManual")}\n\n${copyText}`,
          );
        });
    } catch (error) {
      console.error("Error copying outdated tenant list:", error);
      alert(tText("msg.copyOutdatedError"));
    }
  }

  showCopySuccessMessage(tenantCount, customMessage = null) {
    if (!document.getElementById("tenant-copy-toast-styles")) {
      const style = document.createElement("style");
      style.id = "tenant-copy-toast-styles";
      style.textContent = `
                @keyframes tenantToastSlideIn {
                    from { transform: translateX(120%); opacity: 0; }
                    to { transform: translateX(0); opacity: 1; }
                }
                @keyframes tenantToastSlideOut {
                    from { transform: translateX(0); opacity: 1; }
                    to { transform: translateX(120%); opacity: 0; }
                }
                .tenant-copy-toast {
                    animation: tenantToastSlideIn 0.3s ease-out;
                }
                .tenant-copy-toast.tenant-copy-toast-hide {
                    animation: tenantToastSlideOut 0.25s ease-in forwards;
                }
            `;
      document.head.appendChild(style);
    }

    // Create a temporary success message
    const messageDiv = document.createElement("div");
    messageDiv.className =
      "alert alert-success alert-dismissible fade show position-fixed tenant-copy-toast";
    messageDiv.style.cssText = `
            top: 20px;
            right: 20px;
            z-index: 9999;
            min-width: 300px;
            box-shadow: 0 4px 12px rgba(0,0,0,0.15);
        `;
    const text = customMessage || t("msg.tenantsCopied", { count: tenantCount });
    messageDiv.innerHTML = `
            <i class="bi bi-check-circle me-2"></i>
            ${text}
            <button type="button" class="btn-close" onclick="this.parentElement.remove()"></button>
        `;

    document.body.appendChild(messageDiv);

    const dismiss = () => {
      if (!messageDiv.parentNode) return;
      messageDiv.classList.add("tenant-copy-toast-hide");
      setTimeout(() => messageDiv.remove(), 250);
    };

    // Auto-remove after 3 seconds
    setTimeout(dismiss, 3000);
  }

  // Pagination removed - now using property-based navigation

  /**
   * Download tenants as Excel file
   * Sorts active tenants first, then inactive
   */
  async downloadTenantExcel() {
    if (!this.selectedProperty) {
      alert(tText("msg.selectPropertyFirst"));
      return;
    }

    try {
      // Get current tenants (already loaded and sorted by backend)
      let tenants = this.tenants || [];

      if (tenants.length === 0) {
        alert(tText("msg.noTenantsToDownload"));
        return;
      }

      // Sort tenants: active first, then inactive (moved out)
      const now = new Date();
      tenants = [...tenants].sort((a, b) => {
        const aProp =
          a.properties?.find((p) => p.propertyId === this.selectedProperty) ||
          {};
        const bProp =
          b.properties?.find((p) => p.propertyId === this.selectedProperty) ||
          {};

        const aIsActive =
          !aProp.moveoutDate || new Date(aProp.moveoutDate) > now;
        const bIsActive =
          !bProp.moveoutDate || new Date(bProp.moveoutDate) > now;

        // Active tenants first
        if (aIsActive && !bIsActive) return -1;
        if (!aIsActive && bIsActive) return 1;

        // If both same status, sort by name
        return (a.name || "").localeCompare(b.name || "");
      });

      // Prepare data for Excel
      const excelData = tenants.map((tenant) => {
        // Get property info for this property
        const propertyInfo =
          tenant.properties?.find(
            (p) => p.propertyId === this.selectedProperty,
          ) || {};

        const isActive =
          !propertyInfo.moveoutDate ||
          new Date(propertyInfo.moveoutDate) > new Date();

        return {
          "Tenant ID": tenant._id || "",
          Name: tenant.name || "",
          Nickname: tenant.nickname || "",
          "FIN/NRIC": tenant.fin || "",
          "Passport Number": tenant.passportNumber || "",
          "Phone Number": tenant.phoneNumber || "",
          "Facebook URL": tenant.facebookUrl || "",
          "Registration Status": tenant.registrationStatus || "unregistered",
          "Property ID": this.selectedProperty,
          Room: propertyInfo.room || "",
          "Move-in Date": propertyInfo.moveinDate
            ? new Date(propertyInfo.moveinDate).toISOString().split("T")[0]
            : "",
          "Move-out Date": propertyInfo.moveoutDate
            ? new Date(propertyInfo.moveoutDate).toISOString().split("T")[0]
            : "",
          "Is Main Tenant": propertyInfo.isMainTenant ? "Yes" : "No",
          "Monthly Rent (SGD)": this.getEffectiveRent(tenant) || "",
          "Deposit Amount (SGD)": tenant.deposit || "",
          "Deposit Receiver": tenant.depositReceiver || "",
          "Cleaning Fee (SGD)": tenant.cleaningFee || "",
          "Utility Subsidized": tenant.isUtilitySubsidized ? "Yes" : "No",
          "Is House Cleaner": tenant.isHouseCleaner ? "Yes" : "No",
          "Avatar URL": tenant.avatar || "",
          "Signature URL": tenant.signature || "",
          Status: isActive ? "Active" : "Inactive",
        };
      });

      // Create workbook and worksheet
      const wb = XLSX.utils.book_new();
      const ws = XLSX.utils.json_to_sheet(excelData);

      // Set column widths
      const colWidths = [
        { wch: 25 }, // Tenant ID
        { wch: 20 }, // Name
        { wch: 15 }, // Nickname
        { wch: 15 }, // FIN/NRIC
        { wch: 15 }, // Passport
        { wch: 15 }, // Phone
        { wch: 40 }, // Facebook URL
        { wch: 18 }, // Registration Status
        { wch: 40 }, // Property ID
        { wch: 15 }, // Room
        { wch: 12 }, // Move-in Date
        { wch: 12 }, // Move-out Date
        { wch: 15 }, // Is Main Tenant
        { wch: 18 }, // Monthly Rent
        { wch: 18 }, // Deposit Amount
        { wch: 20 }, // Deposit Receiver
        { wch: 18 }, // Cleaning Fee
        { wch: 18 }, // Is House Cleaner
        { wch: 50 }, // Avatar URL
        { wch: 50 }, // Signature URL
        { wch: 10 }, // Status
      ];
      ws["!cols"] = colWidths;

      XLSX.utils.book_append_sheet(wb, ws, "Tenants");

      // Generate filename with property ID and date
      const propertyName =
        this.selectedProperty === "UNASSIGNED"
          ? "Unassigned"
          : this.selectedProperty.replace(/[^a-zA-Z0-9]/g, "_");
      const dateStr = new Date().toISOString().split("T")[0];
      const filename = `${tenants.length} pax - Tenants_${propertyName}_${dateStr}.xlsx`;

      // Download file
      XLSX.writeFile(wb, filename);

      this.showSuccessMessage(
        t("msg.excelDownloaded", { count: tenants.length, filename }),
      );
    } catch (error) {
      console.error("Error downloading Excel:", error);
      alert(tText("msg.excelDownloadFailed", { error: error.message }));
    }
  }

  /**
   * Handle Excel file upload for bulk tenant update
   */
  async handleExcelUpload(event) {
    // Check admin permission
    if (!isAdmin()) {
      alert(tText("msg.adminOnlyUpload"));
      return;
    }

    const file = event.target.files[0];
    if (!file) return;

    // Reset file input so same file can be uploaded again
    event.target.value = "";

    if (!this.selectedProperty) {
      alert(tText("msg.selectPropertyFirst"));
      return;
    }

    try {
      const reader = new FileReader();

      reader.onload = async (e) => {
        try {
          // Parse Excel file
          const data = new Uint8Array(e.target.result);
          const workbook = XLSX.read(data, { type: "array" });

          // Get first sheet
          const sheetName = workbook.SheetNames[0];
          const worksheet = workbook.Sheets[sheetName];

          // Convert to JSON
          const jsonData = XLSX.utils.sheet_to_json(worksheet);

          if (jsonData.length === 0) {
            alert(tText("msg.excelNoData"));
            return;
          }

          // Validate and prepare tenant updates
          const updates = [];
          const errors = [];

          jsonData.forEach((row, index) => {
            const rowNum = index + 2; // +2 for Excel row (header is row 1)

            // Validate required fields
            if (!row["Tenant ID"]) {
              errors.push(tText("msg.excelRowMissingId", { row: rowNum }));
              return;
            }
            if (!row["Name"]) {
              errors.push(tText("msg.excelRowMissingName", { row: rowNum }));
              return;
            }
            if (!row["Passport Number"]) {
              errors.push(tText("msg.excelRowMissingPassport", { row: rowNum }));
              return;
            }

            // Prepare update object
            const update = {
              tenantId: row["Tenant ID"],
              name: row["Name"],
              nickname: row["Nickname"] || null,
              fin: row["FIN/NRIC"] || null,
              passportNumber: row["Passport Number"],
              phoneNumber: row["Phone Number"] || null,
              facebookUrl: row["Facebook URL"] || null,
              registrationStatus: row["Registration Status"] || "unregistered",
              rent: row["Monthly Rent (SGD)"]
                ? parseFloat(row["Monthly Rent (SGD)"])
                : null,
              deposit: row["Deposit Amount (SGD)"]
                ? parseFloat(row["Deposit Amount (SGD)"])
                : null,
              depositReceiver: row["Deposit Receiver"] || null,
              cleaningFee: row["Cleaning Fee (SGD)"]
                ? parseFloat(row["Cleaning Fee (SGD)"])
                : null,
              isUtilitySubsidized: row["Utility Subsidized"] === "Yes",
              isHouseCleaner: row["Is House Cleaner"] === "Yes",
              avatar: row["Avatar URL"] || null,
              signature: row["Signature URL"] || null,
              // Property assignment info
              propertyId: row["Property ID"] || this.selectedProperty,
              room: row["Room"] || null,
              moveinDate: row["Move-in Date"] || null,
              moveoutDate: row["Move-out Date"] || null,
              isMainTenant: row["Is Main Tenant"] === "Yes",
            };

            updates.push(update);
          });

          if (errors.length > 0) {
            alert(`${tText("msg.excelValidationErrors")}\n\n${errors.join("\n")}`);
            return;
          }

          // Confirm before updating
          const confirmed = confirm(
            tText("msg.excelUploadConfirm", { count: updates.length }),
          );

          if (!confirmed) return;

          // Send bulk update to backend
          await this.bulkUpdateTenants(updates);
        } catch (parseError) {
          console.error("Error parsing Excel:", parseError);
          alert(tText("msg.excelParseFailed", { error: parseError.message }));
        }
      };

      reader.readAsArrayBuffer(file);
    } catch (error) {
      console.error("Error uploading Excel:", error);
      alert(tText("msg.excelUploadFailed", { error: error.message }));
    }
  }

  /**
   * Send bulk tenant updates to backend
   */
  async bulkUpdateTenants(updates) {
    try {
      const response = await API.post(
        API_CONFIG.ENDPOINTS.TENANTS + "/bulk-update",
        {
          updates: updates,
        },
      );

      const result = await response.json();

      if (result.success) {
        // Notify other modules that tenant data has changed
        if (window.dashboardController) {
          window.dashboardController.markTenantDataChanged();
        }
        this.showSuccessMessage(
          t("msg.bulkUpdated", { count: result.updatedCount || updates.length }),
        );

        // Reload tenants for current property
        if (this.selectedProperty === "UNASSIGNED") {
          await this.loadUnassignedTenants();
        } else {
          await this.loadTenantsForProperty(this.selectedProperty);
        }
      } else {
        alert(tText("msg.bulkUpdateFailed", { error: result.error || tText("msg.unknownError") }));
      }
    } catch (error) {
      console.error("Error in bulk update:", error);
      alert(tText("msg.bulkUpdateFailed", { error: error.message }));
    }
  }

  /**
   * Show success message helper
   */
  showSuccessMessage(message) {
    const messageDiv = document.createElement("div");
    messageDiv.className =
      "alert alert-success alert-dismissible fade show position-fixed";
    messageDiv.style.cssText = `
            top: 20px;
            right: 20px;
            z-index: 9999;
            min-width: 300px;
            box-shadow: 0 4px 12px rgba(0,0,0,0.15);
        `;
    messageDiv.innerHTML = `
            <i class="bi bi-check-circle me-2"></i>
            ${message}
            <button type="button" class="btn-close" onclick="this.parentElement.remove()"></button>
        `;

    document.body.appendChild(messageDiv);

    setTimeout(() => {
      if (messageDiv.parentNode) {
        messageDiv.remove();
      }
    }, 5000);
  }

  // Todo list management methods
  addTodoItem() {
    const input = document.getElementById("tenantNewTodoInput");
    const text = input.value.trim();

    if (!text) {
      alert(tText("msg.enterTask"));
      return;
    }

    if (text.length > 500) {
      alert(tText("msg.taskTooLong"));
      return;
    }

    const todo = {
      id: Date.now().toString() + Math.random().toString(36).substr(2, 9),
      text: text,
      completed: false,
      createdAt: new Date().toISOString(),
    };

    this.todos.push(todo);
    this.renderTodoList();
    input.value = "";
    this.checkForChanges(); // Trigger change detection
  }

  removeTodoItem(todoId) {
    this.todos = this.todos.filter((todo) => todo.id !== todoId);
    this.renderTodoList();
    this.checkForChanges(); // Trigger change detection
  }

  toggleTodoItem(todoId) {
    const todo = this.todos.find((t) => t.id === todoId);
    if (todo) {
      todo.completed = !todo.completed;

      // Track completion information
      if (todo.completed) {
        // Task is being marked as completed
        todo.completedAt = new Date();
        const currentUser = window.getCurrentUser
          ? window.getCurrentUser()
          : null;
        todo.completedBy = currentUser ? currentUser.username : "Unknown User";
      } else {
        // Task is being unmarked
        todo.completedAt = null;
        todo.completedBy = null;
      }

      this.renderTodoList();
      this.checkForChanges(); // Trigger change detection
    }
  }

  renderTodoList() {
    const container = document.getElementById("tenantTodoItems");
    if (!container) return;

    if (this.todos.length === 0) {
      container.innerHTML = `<p class="text-muted mb-0">${t("todo.noTasksYet")}</p>`;
      return;
    }

    let html = '<div class="list-group list-group-flush">';

    this.todos.forEach((todo) => {
      // Format completion info
      let completionInfo = "";
      if (todo.completed && todo.completedBy) {
        const completedDate = todo.completedAt
          ? new Date(todo.completedAt)
          : null;
        const dateStr = completedDate
          ? completedDate.toLocaleDateString("en-GB", {
            day: "2-digit",
            month: "2-digit",
            year: "numeric",
          }) +
          " " +
          completedDate.toLocaleTimeString("en-GB", {
            hour: "2-digit",
            minute: "2-digit",
          })
          : "";
        completionInfo = `
          <div class="small text-muted mt-1">
            <i class="bi bi-check-circle-fill text-success me-1"></i>
            ${dateStr
              ? t("todo.completedByOn", { name: todo.completedBy, date: dateStr })
              : t("todo.completedBy", { name: todo.completedBy })}
          </div>
        `;
      }

      html += `
        <div class="list-group-item px-0 d-flex align-items-start gap-2">
          <input
            type="checkbox"
            class="form-check-input mt-1 flex-shrink-0"
            ${todo.completed ? "checked" : ""}
            onchange="tenantManager.toggleTodoItem('${todo.id}')"
          />
          <div class="flex-grow-1">
            <span class="${todo.completed ? "text-decoration-line-through text-muted" : ""}">
              ${this.escapeHtml(todo.text)}
            </span>
            ${completionInfo}
          </div>
          <button
            type="button"
            class="btn btn-sm btn-outline-danger flex-shrink-0"
            onclick="tenantManager.removeTodoItem('${todo.id}')"
          >
            <i class="bi bi-trash"></i>
          </button>
        </div>
      `;
    });

    html += "</div>";
    container.innerHTML = html;

    // Update hidden field for form submission
    const hiddenField = document.getElementById("tenantTodosHidden");
    if (hiddenField) {
      hiddenField.value = JSON.stringify(this.todos);
    }
  }
}

// Export for use in other modules
window.TenantManagementComponent = TenantManagementComponent;
