/**
 * Read-only client for the rental management backend. Contract creation only
 * reads data; the one POST is the login.
 */

import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";

export const API_URL = (
  process.env.RENTAL_API_URL || "https://rental-management-backend-mocha.vercel.app"
).replace(/\/+$/, "");

// Credentials come from the environment, else from the backend repo's .env
function credentials() {
  const envFile =
    process.env.RENTAL_ENV_FILE ||
    fileURLToPath(new URL("../../rental-management-backend/.env", import.meta.url));
  const file = fs.existsSync(envFile) ? parseEnv(fs.readFileSync(envFile, "utf8")) : {};

  const username = process.env.RENTAL_USERNAME || file.MCP_USERNAME || file.APP_USERNAME;
  const password = process.env.RENTAL_PASSWORD || file.MCP_PASSWORD || file.APP_PASSWORD;
  if (!username || !password) {
    throw new Error(`No credentials: set RENTAL_USERNAME/RENTAL_PASSWORD, or add them to ${envFile}`);
  }
  return { username, password };
}

let token = null;

async function login() {
  const response = await fetch(`${API_URL}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...credentials(), rememberMe: true }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || !body.token) {
    throw new Error(`Login to ${API_URL} failed (${response.status}): ${body.error || body.message || "no token"}`);
  }
  return body.token;
}

export async function get(path) {
  const send = async () => {
    token ??= await login();
    return fetch(`${API_URL}${path}`, { headers: { Authorization: `Bearer ${token}` } });
  };

  let response = await send();
  if (response.status === 401) {
    token = null;
    response = await send();
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok || body.success === false) {
    throw new Error(`GET ${path} failed (${response.status}): ${body.error || body.message || "unknown error"}`);
  }
  return body;
}

export const listProperties = async () =>
  (await get("/api/properties?limit=200&fields=summary")).properties;

export const getProperty = async (id) =>
  (await get(`/api/properties/${encodeURIComponent(id)}`)).property;

export const listTenants = async (propertyId) =>
  (await get(`/api/tenants?limit=100&property=${encodeURIComponent(propertyId)}`)).tenants;

export const listInvestors = async () => (await get("/api/investors")).data;
