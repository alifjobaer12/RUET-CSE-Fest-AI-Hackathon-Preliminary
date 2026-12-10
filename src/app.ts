import express from "express";
import healthRoute from "./routes/health.route";
import decideRoute from "./routes/decide.route";
import { jsonErrorMiddleware } from "./middlewares/jsonError.middleware";
import { openApiSpec, swaggerHtml } from "./config/swagger.config";

const app = express();

app.use(express.json({ limit: "2mb" }));
app.use(jsonErrorMiddleware);

app.use("/health", healthRoute);
app.use("/decide", decideRoute);
app.get("/openapi.json", (_req, res) => res.json(openApiSpec));
app.get("/docs", (_req, res) => res.type("html").send(swaggerHtml));

export default app;
