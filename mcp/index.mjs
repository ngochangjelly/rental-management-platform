/**
 * Contract MCP server (stdio). See mcp/README.md.
 * stdout is the protocol — log to stderr only.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { API_URL, listProperties, listTenants } from "./api.mjs";
import { association, createContract, propertyAddress } from "./contract.mjs";

// Shared web-app modules log with console.log, which would corrupt stdout
console.log = console.error;

const server = new McpServer({ name: "rental-contracts", version: "1.0.0" });

const register = (name, description, inputSchema, handler, readOnlyHint = true) =>
  server.registerTool(
    name,
    { description, inputSchema, annotations: { readOnlyHint, destructiveHint: false } },
    async (args) => {
      try {
        return { content: [{ type: "text", text: JSON.stringify(await handler(args)) }] };
      } catch (error) {
        return { content: [{ type: "text", text: error.message }], isError: true };
      }
    },
  );

const propertyId = z.string().describe("Property ID from list_properties");
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
const person = z.object({
  name: z.string(),
  passport: z.string().optional(),
  fin: z.string().optional(),
  email: z.string().optional(),
});

register("list_properties", "List properties with their IDs and addresses.", {}, async () =>
  (await listProperties()).map((p) => ({ propertyId: p.propertyId, address: propertyAddress(p) })),
);

register(
  "list_property_tenants",
  "Tenants of a property with room, rent, deposit, move dates and who the main tenant is.",
  { propertyId },
  async (args) =>
    (await listTenants(args.propertyId)).map((t) => {
      const a = association(t, args.propertyId) || {};
      return {
        id: t._id,
        name: t.name,
        isMainTenant: !!a.isMainTenant,
        room: a.room,
        rent: t.rent,
        deposit: t.deposit,
        moveinDate: a.moveinDate?.slice(0, 10),
        moveoutDate: a.moveoutDate?.slice(0, 10),
      };
    }),
);

register(
  "create_contract",
  "Create a House Sharing Agreement PDF, identical to the web app's Create Contract export, and save it locally. " +
    "Room, dates, rent and deposit are filled from Tenant B's record unless given; Tenant A defaults to the property's main tenant. " +
    "Run with dryRun=true first and confirm the terms with the user, then create. " +
    "Never invent tenant details or terms: ask the user.",
  {
    propertyId,
    tenantB: z.array(z.string()).optional().describe("Existing tenants of this property: names or ids"),
    newTenantB: z.array(person).optional().describe("Tenants not yet in the system"),
    tenantA: z.string().optional().describe("Tenant or investor name/id; default: main tenant"),
    tenantADetails: person.optional(),
    language: z.enum(["en", "vi", "both"]).optional().describe("Default en"),
    dryRun: z.boolean().optional().describe("Return the resolved terms without writing a file"),
    room: z.string().optional().describe("RoomType, e.g. MASTER, COMMON_1, BIG_SINGLE_1"),
    noAircon: z.boolean().optional(),
    agreementDate: date.optional().describe("Default today"),
    moveInDate: date.optional(),
    moveOutDate: date.optional(),
    leasePeriod: z.string().optional().describe("e.g. '6 months'; default is worked out from the dates"),
    monthlyRental: z.number().positive().optional().describe("SGD, total for all Tenant B"),
    securityDeposit: z.number().nonnegative().optional(),
    partialDepositAmount: z.number().positive().optional().describe("Deposit already received"),
    depositMonths: z.number().nonnegative().optional().describe("Default 1"),
    advanceMonths: z.number().nonnegative().optional().describe("Default 1"),
    electricityBudget: z.number().int().positive().optional().describe("Default 400"),
    electricityFree: z.boolean().optional(),
    cleaningFee: z.number().nonnegative().optional().describe("Default: tenant's record, else 20"),
    paymentMethod: z.enum(["BANK_TRANSFER", "CASH", "CHECK"]).optional(),
    fullPaymentReceived: z.boolean().optional().describe("Tenant paid the whole tenancy upfront"),
    pestControlClause: z.boolean().optional(),
    airconFreeOfCharge: z.boolean().optional(),
    forfeitAcCleanFee: z.boolean().optional(),
    acDeduction6Month: z.number().nonnegative().optional().describe("Default 100"),
    acDeduction1Year: z.number().nonnegative().optional().describe("Default 200"),
    additionalClauses: z.array(z.string()).optional(),
    showSettlementAccounts: z.boolean().optional(),
    includeSignatures: z.boolean().optional().describe("Apply saved main-tenant signatures (default true)"),
  },
  createContract,
  false,
);

await server.connect(new StdioServerTransport());
console.error(`[rental-contracts] ready → ${API_URL}`);
