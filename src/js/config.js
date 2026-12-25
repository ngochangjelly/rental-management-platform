// API Configuration
const API_CONFIG = {
  // Backend API base URL - Update these URLs to point to your backend
  BASE_URL: (() => {
    const h = window.location.hostname;
    // Local dev — use webpack proxy
    if (h === "localhost" || h === "127.0.0.1") return "";
    // VS Code devtunnels: frontend is *-3000.*.devtunnels.ms → backend is *-3001.*.devtunnels.ms
    const tunnel = h.match(/^(.+?)-3000(\..+devtunnels\.ms)$/);
    if (tunnel) return `https://${tunnel[1]}-3001${tunnel[2]}`;
    // Production Vercel backend
    return "https://rental-management-backend-mocha.vercel.app";
  })(),

  // API endpoints
  ENDPOINTS: {
    // Authentication
    LOGIN: "/api/auth/login",
    LOGOUT: "/api/auth/logout",
    STATUS: "/api/auth/status",
    ME: "/api/auth/me",

    // Properties
    PROPERTIES: "/api/properties",
    PROPERTY_BY_ID: (id) => `/api/properties/${id}`,
    PROPERTY_TENANTS: (id) => `/api/properties/${id}/tenants`,
    PROPERTY_STATS: "/api/properties/stats/summary",
    PROPERTY_COUNT: "/api/properties/count",

    // Tenants
    TENANTS: "/api/tenants",
    TENANT_BY_ID: (id) => `/api/tenants/${id}`,
    TENANT_BY_FIN: (fin) => `/api/tenants/fin/${fin}`,
    TENANT_STATS: "/api/tenants/stats/summary",
    TENANT_COUNT: "/api/tenants/count",
    TENANT_ADD_PROPERTY: (id) => `/api/tenants/${id}/properties`,
    TENANT_REMOVE_PROPERTY: (id, propertyId) =>
      `/api/tenants/${id}/properties/${propertyId}`,

    // File Upload
    UPLOAD: "/api/upload",
    UPLOAD_MULTIPLE: "/api/upload/multiple",
    UPLOAD_TENANT_DOCUMENT: "/api/upload/tenant-document",

    // Analytics
    DASHBOARD_ANALYTICS: "/api/analysis/dashboard",
    PROPERTY_PERFORMANCE: "/api/analysis/property-performance",
    TENANT_INSIGHTS: "/api/analysis/tenant-insights",

    // Investors
    INVESTORS: "/api/investors",
    INVESTOR_COUNT: "/api/investors/count",
    INVESTORS_ME: "/api/investors/me",
    INVESTOR_BY_ID: (id) => `/api/investors/${id}`,
    INVESTORS_BY_PROPERTY: (propertyId) => `/api/investors/property/${propertyId}`,
    INVESTOR_ADD_PROPERTY: (investorId) => `/api/investors/${investorId}/properties`,
    INVESTOR_REMOVE_PROPERTY: (investorId, propertyId) => `/api/investors/${investorId}/properties/${propertyId}`,

    // Management fee (amount per 100% ownership, by effective month)
    MANAGEMENT_FEE_RATES: "/api/management-fee-rates",
    MANAGEMENT_FEE_RATE_BY_MONTH: (monthKey) => `/api/management-fee-rates/${monthKey}`,

    // Users
    USERS: "/api/users",
    USER_BY_ID: (id) => `/api/users/${id}`,

    // Financial Reports
    FINANCIAL_REPORTS_BY_PROPERTY: (propertyId) => `/api/financial-reports/property/${propertyId}`,
    FINANCIAL_REPORT: (propertyId, year, month) => `/api/financial-reports/property/${propertyId}/${year}/${month}`,
    FINANCIAL_REPORT_STATUSES: (year, month, propertyIds) => `/api/financial-reports/statuses/${year}/${month}?propertyIds=${propertyIds.map(encodeURIComponent).join(",")}`,
    FINANCIAL_REPORT_INCOME: (propertyId, year, month) => `/api/financial-reports/property/${propertyId}/${year}/${month}/income`,
    FINANCIAL_REPORT_EXPENSES: (propertyId, year, month) => `/api/financial-reports/property/${propertyId}/${year}/${month}/expenses`,
    FINANCIAL_REPORT_CLOSE: (propertyId, year, month) => `/api/financial-reports/property/${propertyId}/${year}/${month}/close`,
    FINANCIAL_REPORT_REOPEN: (propertyId, year, month) => `/api/financial-reports/property/${propertyId}/${year}/${month}/reopen`,
    FINANCIAL_REPORT_SETTLE: (propertyId, year, month) => `/api/financial-reports/property/${propertyId}/${year}/${month}/settle`,
    FINANCIAL_REPORT_UNSETTLE: (propertyId, year, month) => `/api/financial-reports/property/${propertyId}/${year}/${month}/unsettle`,
    FINANCIAL_REPORT_CARRY_FORWARD: (propertyId, year, month) => `/api/financial-reports/property/${propertyId}/${year}/${month}/carry-forward`,
    FINANCIAL_REPORT_INCOME_REORDER: (propertyId, year, month) => `/api/financial-reports/property/${propertyId}/${year}/${month}/income/reorder`,
    FINANCIAL_REPORT_EXPENSES_REORDER: (propertyId, year, month) => `/api/financial-reports/property/${propertyId}/${year}/${month}/expenses/reorder`,
    INVESTOR_PROFIT_REPORT: (investorId, startYear, startMonth, endYear, endMonth) =>
      `/api/financial-reports/investor/${investorId}/profit-report?startYear=${startYear}&startMonth=${startMonth}&endYear=${endYear}&endMonth=${endMonth}`,

    // AC Service Management
    AC_SERVICE_CALENDAR: "/api/ac-service/calendar",
    AC_SERVICE_PROPERTIES: "/api/ac-service/properties",
    AC_SERVICE_STATUS: "/api/ac-service/status",
    AC_SERVICE_PROPERTY_HISTORY: (propertyId) => `/api/ac-service/property/${propertyId}`,

    // AC Service Companies
    AC_SERVICE_COMPANIES: "/api/ac-service-companies",
    AC_SERVICE_COMPANY_BY_ID: (companyId) => `/api/ac-service-companies/${companyId}`,
    AC_SERVICE_COMPANIES_ACTIVE: "/api/ac-service-companies?activeOnly=true",

    // Bill Management
    BILLS_BY_PROPERTY: (propertyId) => `/api/bills/property/${propertyId}`,
    BILL_BY_PROPERTY_MONTH: (propertyId, year, month) => `/api/bills/property/${propertyId}/${year}/${month}`,
    BILL_GENERATE: "/api/bills/generate",
    BILL_UPDATE_FEES: (propertyId, year, month) => `/api/bills/property/${propertyId}/${year}/${month}/fees`,
    BILL_UPDATE_TENANT: (propertyId, year, month, tenantId) => `/api/bills/property/${propertyId}/${year}/${month}/tenant/${tenantId}`,
    BILL_UPLOAD: "/api/bills/upload",
    BILL_UPLOAD_INFO: (token) => `/api/bills/upload-info/${token}`,
    BILL_DELETE_TENANT_UPLOADS: (propertyId, year, month, tenantId) => `/api/bills/property/${propertyId}/${year}/${month}/tenant/${tenantId}/uploads`,
    BILL_DELETE_BULK_UPLOADS: (propertyId, year, month) => `/api/bills/property/${propertyId}/${year}/${month}/uploads/bulk`,
    BILL_DELETE: (propertyId, year, month) => `/api/bills/property/${propertyId}/${year}/${month}`,

    // Exchange Rates
    EXCHANGE_RATES: "/api/exchange-rates",
    EXCHANGE_RATE_CURRENT: "/api/exchange-rates/current",
    EXCHANGE_RATE_AT: (date) => `/api/exchange-rates/at?date=${encodeURIComponent(date)}`,
    EXCHANGE_RATE_BY_ID: (id) => `/api/exchange-rates/${id}`,

    // Health Check
    HEALTH: "/health",

    // Utility Bill Tracker (SP Group bills)
    UTILITY_BILLS_BY_PROPERTY: (propertyId) => `/api/utility-bills/property/${propertyId}`,
    UTILITY_BILL_STATUSES: (year, month, propertyIds) =>
      `/api/utility-bills/statuses/${year}/${month}?propertyIds=${propertyIds.map(encodeURIComponent).join(",")}`,
    UTILITY_BILLS_BULK: (propertyIds, fromYear, fromMonth) =>
      `/api/utility-bills/bulk?propertyIds=${propertyIds.map(encodeURIComponent).join(",")}&fromYear=${fromYear}&fromMonth=${fromMonth}`,
    UTILITY_BILL_CREATE: (propertyId) => `/api/utility-bills/property/${propertyId}`,
    UTILITY_BILL_UPDATE: (billId) => `/api/utility-bills/${billId}`,
    UTILITY_BILL_DELETE: (billId) => `/api/utility-bills/${billId}`,
    UTILITY_BILL_PARSE_OCR: "/api/utility-bills/parse-ocr",

    // House View Specialist
    HOUSE_VIEW_SPECIALIST: "/api/house-view-specialist",
    HOUSE_VIEW_SPECIALIST_BY_ID: (id) => `/api/house-view-specialist/${id}`,
    HOUSE_VIEW_SPECIALIST_CRAWL: "/api/house-view-specialist/crawl",
    HOUSE_VIEW_SPECIALIST_NEARBY: "/api/house-view-specialist/nearby",
    HOUSE_VIEW_SPECIALIST_GEOCODE: "/api/house-view-specialist/geocode",

    // CCTV
    CCTV_CAMERAS: "/api/cctv/cameras",
    CCTV_CAMERA_BY_ID: (id) => `/api/cctv/cameras/${id}`,
    CCTV_CAMERA_TEST: (id) => `/api/cctv/cameras/${id}/test`,
    CCTV_CAMERA_SNAPSHOT: (id) => `/api/cctv/cameras/${id}/snapshot`,
    CCTV_STREAM_START: (id) => `/api/cctv/cameras/${id}/stream/start`,
    CCTV_STREAM_STOP: (id) => `/api/cctv/cameras/${id}/stream/stop`,
    CCTV_STREAM_STATUS: (id) => `/api/cctv/cameras/${id}/stream/status`,
    CCTV_HLS: (id) => `/api/cctv/hls/${id}/stream.m3u8`,
    CCTV_GO2RTC_STATUS: "/api/cctv/go2rtc/status",
    CCTV_GO2RTC_CONFIG: "/api/cctv/go2rtc/config",
    CCTV_GO2RTC_START: "/api/cctv/go2rtc/start",
    CCTV_GO2RTC_STOP: "/api/cctv/go2rtc/stop",
    CCTV_GO2RTC_RELOAD: "/api/cctv/go2rtc/reload",
    CCTV_GO2RTC_APPLY_ALL: "/api/cctv/go2rtc/apply-all",
    CCTV_GATEWAYS: "/api/cctv/gateways",
    CCTV_GATEWAY_BY_ID: (id) => `/api/cctv/gateways/${id}`,
    CCTV_GATEWAY_APPLY: (id) => `/api/cctv/gateways/${id}/apply`,
    CCTV_GATEWAY_CONFIG: (id) => `/api/cctv/gateways/${id}/config`,

    // Sales Map
    SALES_MAP_DATA: "/api/sales/map-data",
    ROOM_STOCK: "/api/room-stock",
    SALES_GEOCODE: (propertyId) => `/api/sales/geocode/${propertyId}`,

    // Room photos + public share links
    ROOM_LISTINGS_BY_PROPERTY: (propertyId) => `/api/room-listings/property/${encodeURIComponent(propertyId)}`,
    ROOM_UPLOAD_SIGNATURE: (propertyId, room) => `/api/room-listings/property/${encodeURIComponent(propertyId)}/rooms/${encodeURIComponent(room)}/upload-signature`,
    ROOM_PHOTOS: (propertyId, room) => `/api/room-listings/property/${encodeURIComponent(propertyId)}/rooms/${encodeURIComponent(room)}/photos`,
    ROOM_PHOTOS_ORDER: (propertyId, room) => `/api/room-listings/property/${encodeURIComponent(propertyId)}/rooms/${encodeURIComponent(room)}/photos/order`,
    ROOM_PHOTO: (propertyId, room, photoId) => `/api/room-listings/property/${encodeURIComponent(propertyId)}/rooms/${encodeURIComponent(room)}/photos/${encodeURIComponent(photoId)}`,
    ROOM_SHARE: (propertyId, room) => `/api/room-listings/property/${encodeURIComponent(propertyId)}/rooms/${encodeURIComponent(room)}/share`,

    // Docs
    DOCS: "/api/docs",
    DOC_BY_ID: (id) => `/api/docs/${id}`,
    DOC_SHARE: (id) => `/api/docs/${id}/share`,
    DOC_PUBLIC: (token) => `/api/docs/public/${token}`,
  },
};

// Helper function to build full API URL
const buildApiUrl = (endpoint) => {
  return `${API_CONFIG.BASE_URL}${endpoint}`;
};

// Default fetch options with credentials for cookies and auth token
const defaultFetchOptions = {
  credentials: "include",
  headers: {
    "Content-Type": "application/json",
  },
};

// Function to get auth token from storage (checks both localStorage and sessionStorage)
const getAuthToken = () => {
  // First check localStorage (persistent storage)
  let token = localStorage.getItem('authToken');
  console.log('Checking auth token - localStorage:', token ? 'Found' : 'Not found');

  // Check if localStorage token is expired (only if expiration is set)
  if (token) {
    const expiration = localStorage.getItem('authExpiration');
    // Only check expiration if it was explicitly set
    if (expiration && expiration !== 'null' && expiration !== 'undefined') {
      const expirationTime = parseInt(expiration);
      if (!isNaN(expirationTime) && Date.now() > expirationTime) {
        // Token expired, clear it
        console.log('Token expired, clearing auth');
        clearAuth();
        token = null;
      } else {
        const daysRemaining = Math.ceil((expirationTime - Date.now()) / (24 * 60 * 60 * 1000));
        console.log(`Token valid for ${daysRemaining} more days`);
      }
    }
  }

  // If no persistent token, check sessionStorage (temporary storage)
  if (!token) {
    token = sessionStorage.getItem('authToken');
    console.log('Checking sessionStorage:', token ? 'Found' : 'Not found');
  }

  return token;
};

// Function to get auth headers including token
const getAuthHeaders = () => {
  const headers = { "Content-Type": "application/json" };
  const token = getAuthToken();
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  return headers;
};

// Helper function to handle auth failures
const handleAuthResponse = async (response) => {
  if (response.status === 401) {
    // Check if response has JSON content indicating auth failure
    try {
      const data = await response.clone().json();
      if (data.authenticated === false || data.error === 'Invalid token') {
        console.log('Authentication failed - clearing auth and redirecting to login');
        clearAuth();
        // Only redirect if we're not already on login page
        if (!window.location.pathname.includes('login')) {
          window.location.href = '/login.html';
          return response;
        }
      }
    } catch (e) {
      // Response might not be JSON, still handle 401
      console.log('401 response without JSON - clearing auth');
      clearAuth();
      if (!window.location.pathname.includes('login')) {
        window.location.href = '/login.html';
        return response;
      }
    }
  }
  return response;
};

// API helper functions
const API = {
  get: async (endpoint, options = {}) => {
    const response = await fetch(buildApiUrl(endpoint), {
      method: "GET",
      credentials: "include",
      headers: { ...getAuthHeaders(), ...(options.headers || {}) },
      ...options,
    });
    return handleAuthResponse(response);
  },

  post: async (endpoint, data = null, options = {}) => {
    const response = await fetch(buildApiUrl(endpoint), {
      method: "POST",
      credentials: "include",
      headers: { ...getAuthHeaders(), ...(options.headers || {}) },
      body: data ? JSON.stringify(data) : null,
      ...options,
    });
    return handleAuthResponse(response);
  },

  put: async (endpoint, data = null, options = {}) => {
    const response = await fetch(buildApiUrl(endpoint), {
      method: "PUT",
      credentials: "include",
      headers: { ...getAuthHeaders(), ...(options.headers || {}) },
      body: data ? JSON.stringify(data) : null,
      ...options,
    });
    return handleAuthResponse(response);
  },

  patch: async (endpoint, data = null, options = {}) => {
    const response = await fetch(buildApiUrl(endpoint), {
      method: "PATCH",
      credentials: "include",
      headers: { ...getAuthHeaders(), ...(options.headers || {}) },
      body: data ? JSON.stringify(data) : null,
      ...options,
    });
    return handleAuthResponse(response);
  },

  delete: async (endpoint, options = {}) => {
    const response = await fetch(buildApiUrl(endpoint), {
      method: "DELETE",
      credentials: "include",
      headers: { ...getAuthHeaders(), ...(options.headers || {}) },
      ...options,
    });
    return handleAuthResponse(response);
  },

  postFormData: async (endpoint, formData, options = {}) => {
    // Get auth headers but remove Content-Type to let browser set it with boundary
    const authHeaders = getAuthHeaders();
    delete authHeaders["Content-Type"];

    const response = await fetch(buildApiUrl(endpoint), {
      method: "POST",
      credentials: "include",
      headers: { ...authHeaders, ...(options.headers || {}) },
      body: formData,
      ...options,
    });
    return handleAuthResponse(response);
  },
};

// Helper function to clear authentication
const clearAuth = () => {
  // Clear localStorage
  localStorage.removeItem('authToken');
  localStorage.removeItem('user');
  localStorage.removeItem('rememberMe');
  localStorage.removeItem('loginTime');
  localStorage.removeItem('authExpiration');

  // Clear sessionStorage
  sessionStorage.removeItem('authToken');
  sessionStorage.removeItem('user');
  sessionStorage.removeItem('rememberMe');
};

// Helper function to get current user
const getCurrentUser = () => {
  try {
    const userStr = localStorage.getItem('user') || sessionStorage.getItem('user');
    return userStr ? JSON.parse(userStr) : null;
  } catch (e) {
    console.error('Error parsing user data:', e);
    return null;
  }
};

// Helper function to check if user is admin
const isAdmin = () => {
  const user = getCurrentUser();
  return user && user.role === 'admin';
};

// Dashboard modules a system user can be granted. Keys match the sidebar
// `data-section` values and the backend's MODULE_KEYS. "dashboard" is always
// accessible and is not listed.
const APP_MODULES = [
  { key: "house-view-specialist", label: "Chuyên gia xem nhà", icon: "bi-eyeglasses", group: "Leasing" },
  { key: "sales-map", label: "Sales Map", icon: "bi-map", group: "Leasing" },
  { key: "properties", label: "Properties", icon: "bi-buildings", group: "Leasing" },
  { key: "tenants", label: "Tenants", icon: "bi-people", group: "Leasing" },
  { key: "tenancy-occupancy", label: "Tenancy Occupancy", icon: "bi-calendar-range", group: "Leasing" },
  { key: "analysis", label: "Contract Analysis", icon: "bi-file-text", group: "Contracts" },
  { key: "contracts", label: "Create Contract", icon: "bi-file-text", group: "Contracts" },
  { key: "loi", label: "Letter of Intent", icon: "bi-pen", group: "Contracts" },
  { key: "financial", label: "Financial Reports", icon: "bi-graph-up", group: "Finance" },
  { key: "bills", label: "Bill Management", icon: "icon-tenant-bill", group: "Finance" },
  { key: "utility-bills", label: "Utility Bill Tracker", icon: "bi-lightning-charge-fill", group: "Finance" },
  { key: "bulk-reports", label: "Bulk Property Reports", icon: "bi-bar-chart-fill", group: "Finance" },
  { key: "exchange-rate", label: "Tỷ giá SGD/VND", icon: "bi-currency-exchange", group: "Finance" },
  { key: "ac-clean", label: "AC Clean Management", icon: "bi-snow", group: "Operations" },
  { key: "cctv", label: "CCTV Monitor", icon: "bi-camera-video-fill", group: "Operations" },
  { key: "docs", label: "Docs", icon: "bi-file-richtext-fill", group: "Operations" },
  { key: "common-prompt", label: "Thư viện tin nhắn", icon: "bi-chat-dots", group: "Operations" },
  { key: "investors", label: "Investors", icon: "bi-person-badge", group: "Administration" },
  { key: "investor-profit-report", label: "Investor Profit Report", icon: "bi-graph-up-arrow", group: "Administration" },
  { key: "users", label: "User Management", icon: "bi-people-fill", group: "Administration" },
  // Feature permission (no sidebar section): see each member's earnings
  // inside a group investor in Financial Reports
  { key: "investor-group-breakdown", label: "Investor Group Breakdown", icon: "bi-diagram-3", group: "Finance" },
];

// Used when a stored session predates module access (the backend returns
// the same defaults for legacy users and investors).
const ADMIN_ONLY_DEFAULT_MODULES = ["investors", "investor-profit-report", "users", "investor-group-breakdown"];
const DEFAULT_USER_MODULES = APP_MODULES.map((m) => m.key).filter(
  (key) => !ADMIN_ONLY_DEFAULT_MODULES.includes(key),
);

// Effective module keys for a user object (defaults to the current user)
const getModuleAccess = (user = getCurrentUser()) => {
  if (!user) return [];
  if (user.role === "admin") return APP_MODULES.map((m) => m.key);
  return Array.isArray(user.moduleAccess) ? user.moduleAccess : DEFAULT_USER_MODULES;
};

// Whether the current user may open a dashboard section
const canAccessModule = (key) =>
  key === "dashboard" || getModuleAccess().includes(key);

// Merge fresh fields (e.g. moduleAccess from /api/auth/status) into the
// stored user, keeping whichever storage the login used.
const updateStoredUser = (fields) => {
  const storage = localStorage.getItem("user") ? localStorage : sessionStorage;
  const current = getCurrentUser() || {};
  storage.setItem("user", JSON.stringify({ ...current, ...fields }));
};

// Helper function to get investor data for current user
const getCurrentInvestor = async () => {
  try {
    const currentUser = getCurrentUser();
    if (!currentUser || !currentUser.username) {
      return null;
    }

    // Use the /me endpoint which is accessible to all authenticated users
    const response = await API.get(API_CONFIG.ENDPOINTS.INVESTORS_ME);

    // Check if response is ok before parsing JSON
    if (!response.ok) {
      console.warn(`Investor /me API returned ${response.status}. User is not treated as investor.`);
      return null;
    }

    const data = await response.json();

    // The /me endpoint returns { success: true, isInvestor: boolean, data: investor|null }
    if (data.success && data.isInvestor && data.data) {
      console.log('✅ User is an investor:', data.data.name);
      return data.data;
    }

    console.log('ℹ️ User is not an investor');
    return null;
  } catch (error) {
    console.warn('Could not fetch investor data (treating user as non-investor):', error.message);
    return null;
  }
};

// Helper function to get property IDs for current investor
const getInvestorPropertyIds = async () => {
  const investor = await getCurrentInvestor();
  if (!investor || !investor.properties) {
    return null; // null means user is not an investor (show all)
  }
  return investor.properties.map(p => p.propertyId);
};

// Image utility functions
const ImageUtils = {
  // Normalize image URL to ensure it uses the proxy endpoint
  normalizeImageUrl(url) {
    if (!url) return url;

    // If it's already a full URL (http/https), return as-is
    if (url.startsWith("http://") || url.startsWith("https://")) {
      return url;
    }

    // If it's already a proxy URL, return as-is (Netlify will proxy it)
    if (url.startsWith("/api/upload/image-proxy/")) {
      return url;
    }

    // Build the proxy URL
    let proxyPath;

    // If it looks like just a Cloudinary filename (e.g., "wdhtnp08ugp4nhshmkpf.jpg")
    // or a path without version (e.g., "tenant-documents/wdhtnp08ugp4nhshmkpf.jpg")
    if (url.match(/^[a-zA-Z0-9\-_\/]+\.(jpg|jpeg|png|heic|heif)$/i)) {
      // Check if it already includes the folder path
      if (url.includes("/")) {
        proxyPath = `/api/upload/image-proxy/${url}`;
      } else {
        // Assume it's a tenant document image
        proxyPath = `/api/upload/image-proxy/tenant-documents/${url}`;
      }
    } else if (url.startsWith("/")) {
      // If it starts with / but not our proxy path, assume it's a relative proxy URL
      proxyPath = url;
    } else {
      // Default: assume it needs the proxy prefix
      proxyPath = `/api/upload/image-proxy/${url}`;
    }

    return proxyPath;
  },

  // Get optimized image URL with size transformations
  getOptimizedImageUrl(url, size = "small") {
    if (!url) return url;

    const baseUrl = this.normalizeImageUrl(url);

    // If it's not a Cloudinary URL through our proxy, return as-is
    if (!baseUrl.includes("/api/upload/image-proxy/")) {
      return baseUrl;
    }

    // Define size presets
    const sizePresets = {
      small: "w_80,h_80,c_fill,f_auto,q_auto", // 40px display size, 2x for retina
      medium: "w_160,h_160,c_fill,f_auto,q_auto", // 80px display size, 2x for retina
      large: "w_200,h_200,c_fill,f_auto,q_auto", // Larger preview size
    };

    const transformation = sizePresets[size] || sizePresets.small;

    // Add transformation to Cloudinary URL
    // Replace /image-proxy/ with /image-proxy/w_80,h_80,c_fill,f_auto,q_auto/
    const optimizedUrl = baseUrl.replace(
      "/api/upload/image-proxy/",
      `/api/upload/image-proxy/${transformation}/`
    );

    return optimizedUrl;
  }
};

// Export for use in other files
window.API_CONFIG = API_CONFIG;
window.buildApiUrl = buildApiUrl;
window.API = API;
window.getAuthToken = getAuthToken;
window.getAuthHeaders = getAuthHeaders;
window.clearAuth = clearAuth;
window.getCurrentUser = getCurrentUser;
window.isAdmin = isAdmin;
window.APP_MODULES = APP_MODULES;
window.getModuleAccess = getModuleAccess;
window.canAccessModule = canAccessModule;
window.updateStoredUser = updateStoredUser;
window.getCurrentInvestor = getCurrentInvestor;
window.getInvestorPropertyIds = getInvestorPropertyIds;
window.ImageUtils = ImageUtils;
