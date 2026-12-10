import { env } from "./src/config/env.config";
import app from "./src/app";

app.listen(env.PORT, () => {
  console.log(`Night Watch listening on port ${env.PORT}`);
});
