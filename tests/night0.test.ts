import { describe, it, expect, beforeEach } from "vitest";
import request from "supertest";
import fs from "node:fs";
import path from "node:path";
import app from "../src/app";
import { clearAllSessions } from "../src/services/session.service";

describe("Night Watch", () => {
  beforeEach(() => {
    clearAllSessions();
  });

  it("GET /health returns 200 ok", async () => {
    const res = await request(app).get("/health");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ok" });
  });

  it("replays Night_Watch_Night_0.json with exact field-by-field match (including OOO wave)", async () => {
    const raw = fs.readFileSync(
      path.resolve("problem_set/Night_Watch_Night_0.json"),
      "utf-8"
    );
    const data = JSON.parse(raw);
    const deliveries = data.deliveries as Array<{
      wave: string;
      event: Record<string, unknown>;
      status: number;
      body: Record<string, unknown>;
    }>;

    // Group contiguous OOO deliveries so they are sent concurrently (seq 4 then seq 3)
    let i = 0;
    while (i < deliveries.length) {
      if (deliveries[i].wave === "ooo") {
        const oooBatch: typeof deliveries = [];
        while (i < deliveries.length && deliveries[i].wave === "ooo") {
          oooBatch.push(deliveries[i]);
          i++;
        }
        const promises = oooBatch.map((d, idx) =>
          new Promise<request.Response>((resolve) => {
            setTimeout(() => {
              request(app).post("/decide").send(d.event).then(resolve);
            }, idx * 30);
          })
        );
        const responses = await Promise.all(promises);
        for (let j = 0; j < oooBatch.length; j++) {
          expect(responses[j].status).toBe(oooBatch[j].status);
          expect(responses[j].body).toEqual(oooBatch[j].body);
        }
      } else {
        const d = deliveries[i];
        const res = await request(app).post("/decide").send(d.event);
        expect(res.status).toBe(d.status);
        const expected = { ...d.body };
        const actual = { ...res.body };
        // explanation is required on money events but not scored
        if ("explanation" in expected) {
          expect(typeof actual.explanation).toBe("string");
          expect(actual.explanation.length).toBeGreaterThan(0);
          delete expected.explanation;
          delete actual.explanation;
        }
        expect(actual).toEqual(expected);
        i++;
      }
    }
  }, 20000);
});
