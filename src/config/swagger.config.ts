export const openApiSpec = {
  openapi: "3.0.3",
  info: {
    title: "Night Watch Fraud Rule Engine",
    version: "1.0.0",
    description: "Real-time banking fraud rule engine for Byte City AI Hackathon (Mission 01).",
  },
  paths: {
    "/health": {
      get: {
        summary: "Health Check",
        responses: {
          "200": {
            description: "Service is ready",
            content: {
              "application/json": {
                example: { status: "ok" },
              },
            },
          },
        },
      },
    },
    "/decide": {
      post: {
        summary: "Evaluate a banking night event",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["session_id", "seq", "type", "ts", "received_at"],
                properties: {
                  session_id: { type: "string", example: "S-DEMO-1" },
                  seq: { type: "integer", example: 1 },
                  type: {
                    type: "string",
                    enum: [
                      "SESSION_START",
                      "SESSION_END",
                      "RULES_UPDATE",
                      "LOGIN",
                      "DEVICE_CHANGE",
                      "SIM_SWAP",
                      "PASSWORD_RESET",
                      "BENEFICIARY_ADD",
                      "TRANSFER",
                      "MFS_CASHOUT",
                      "CARD_TXN",
                      "BILL_PAY",
                      "SALARY_CREDIT",
                      "REMITTANCE_IN",
                      "ANALYST_VERDICT",
                    ],
                  },
                  ts: { type: "string", example: "2026-12-10T22:30:00+06:00" },
                  received_at: { type: "string", example: "2026-12-10T22:30:00+06:00" },
                },
              },
              examples: {
                sessionStart: {
                  summary: "SESSION_START",
                  value: {
                    session_id: "S-DEMO-1",
                    seq: 1,
                    type: "SESSION_START",
                    ts: "2026-12-10T22:30:00+06:00",
                    received_at: "2026-12-10T22:30:00+06:00",
                    config: {
                      night_start: "2026-12-10T22:30:00+06:00",
                      night_end: "2026-12-11T04:00:00+06:00",
                      hold_capacity_per_hour: 5,
                      gap_timeout_ms: 1500,
                      accounts: [{ account_id: "A-113", customer_id: "C-113", balance: 80000 }],
                      rules: {
                        version: "R-1",
                        default: { decision: "APPROVE", reason: "NONE" },
                        rules: [],
                      },
                    },
                  },
                },
              },
            },
          },
        },
        responses: {
          "200": {
            description: "Synchronous event decision",
            content: {
              "application/json": {
                example: {
                  decision: "ACK",
                  reason_codes: ["NONE"],
                  matched_rules: [],
                  actions: [],
                },
              },
            },
          },
          "400": { description: "Validation error (MALFORMED_JSON, MISSING_FIELD, INVALID_FIELD, UNKNOWN_TYPE, UNKNOWN_SESSION, UNKNOWN_ACCOUNT)" },
          "409": { description: "Conflict (PAYLOAD_MISMATCH, STALE_SEQ)" },
          "422": { description: "Rule compilation failed (COMPILATION_FAILED)" },
        },
      },
    },
  },
};

export const swaggerHtml = `<!DOCTYPE html>
<html>
<head>
  <title>Night Watch API Docs</title>
  <link rel="stylesheet" href="https://unpkg.com/swagger-ui-dist@5/swagger-ui.css" />
</head>
<body>
  <div id="swagger-ui"></div>
  <script src="https://unpkg.com/swagger-ui-dist@5/swagger-ui-bundle.js"></script>
  <script>SwaggerUIBundle({ url: "/openapi.json", dom_id: "#swagger-ui" });</script>
</body>
</html>`;
