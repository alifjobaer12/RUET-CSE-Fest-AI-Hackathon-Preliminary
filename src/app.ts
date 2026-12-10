import express from "express";
import healthRoute from "./routes/health.route";
import decideRoute from "./routes/decide.route";
import { jsonErrorMiddleware } from "./middlewares/jsonError.middleware";

const app = express();

app.use(express.json({ limit: "2mb" }));
app.use(jsonErrorMiddleware);

app.use("/health", healthRoute);
app.use("/decide", decideRoute);

export default app;
