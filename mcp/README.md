# Contract MCP server

Lets Claude Desktop create tenancy contract PDFs, using the same layout and
clauses as the web app (`src/js/components/contract-pdf.js`, `contract-clauses.js`).
It only reads from the backend. No computer use is needed.

Tools: `list_properties`, `list_property_tenants`, `create_contract`.

## Claude Desktop setup

Add to `~/Library/Application Support/Claude/claude_desktop_config.json`, then
quit and reopen Claude. Needs Node 24 (older versions can't import the web app's
modules).

```json
"rental-contracts": {
  "command": "/path/to/node-24/bin/node",
  "args": ["/path/to/rental-management-platform/mcp/index.mjs"]
}
```

## Settings (all optional, via `env`)

| Variable | Default |
| --- | --- |
| `RENTAL_API_URL` | the production backend |
| `RENTAL_USERNAME` / `RENTAL_PASSWORD` | read from `RENTAL_ENV_FILE` |
| `RENTAL_ENV_FILE` | `../rental-management-backend/.env` (`MCP_*`, else `APP_*`) |
| `CONTRACT_OUTPUT_DIR` | `~/Downloads/contracts` |

## Example

> Create a contract for Nguyen Van A at property 19, English and Vietnamese.
