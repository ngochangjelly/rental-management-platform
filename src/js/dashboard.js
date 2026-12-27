// Dashboard entry point
import "./i18n.js";
import "./config.js";
import "./lib/html2canvas-loader.js"; // Load html2canvas locally
import "./lib/jspdf-loader.js"; // Load jsPDF for PDF export
import "./lib/docx-loader.js"; // Load docx for DOCX export
import "./services/storage-service.js"; // Storage service for contract templates
import "./components/toast/toast.js";
import "./components/contract-analysis.js";
import "./components/year-calendar.js"; // Reusable year calendar component
import "./components/property-management.js";
import "./components/property-moveout-timeline.js";
import "./components/tenant-management.js";
import "./components/tenant-calendar.js"; // Tenant timeline calendar
import "./components/room-stock/room-stock.js"; // Room Availability module (section: tenancy-occupancy)
import "./components/contract-management.js";
import "./components/financial-reports.js";
import "./components/bill-management.js"; // Bill Management component
import "./components/bulk-property-reports.js";
import "./components/investor-management.js";
import "./components/investor-profit-report.js"; // Investor Profit Report component
import "./components/user-management.js"; // User Management component
import "./components/ac-clean-management.js"; // AC Clean Management component (includes AC Service Company management)
import "./components/exchange-rate.js"; // Exchange Rate module
import "./components/common-prompt.js"; // Common Prompt Library component
import "./components/house-view-specialist.js"; // House View Specialist module
import "./components/utility-bill-tracker.js"; // Utility Bill Tracker module
import "./components/cctv-management.js"; // CCTV Monitor module
import "./components/docs-management.js"; // Docs module
import "./components/sales-map.js"; // Sales Map module
import "./components/loi-management.js"; // Letter of Intent module
import "./router.js"; // Hash-based client-side router (must come before controller)
import "./dashboard-controller.js";
import "./utils/interactions.js"; // Hover and press animations (Motion)

// Suppress MetaMask-related errors that don't affect our application
window.addEventListener("unhandledrejection", (event) => {
  if (
    event.reason &&
    event.reason.message &&
    (event.reason.message.includes("MetaMask") ||
      event.reason.message.includes("ethereum") ||
      event.reason.message.includes("Failed to connect to MetaMask"))
  ) {
    console.warn(
      "Suppressed MetaMask error (unrelated to rental management):",
      event.reason.message,
    );
    event.preventDefault();
  }
});

// Also catch regular errors from extensions
window.addEventListener("error", (event) => {
  if (
    event.message &&
    (event.message.includes("MetaMask") ||
      event.message.includes("ethereum") ||
      event.message.includes("Failed to connect to MetaMask") ||
      event.filename?.includes("chrome-extension") ||
      event.filename?.includes("inpage.js"))
  ) {
    console.warn(
      "Suppressed extension error (unrelated to rental management):",
      event.message,
    );
    event.preventDefault();
    return true; // Prevent default error handling
  }
});
