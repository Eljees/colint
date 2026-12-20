import { z } from "zod";
import { writeFileSync } from "node:fs";
import { schema } from "./config.ts";
writeFileSync(
  new URL("../schema.json", import.meta.url),
  JSON.stringify(z.toJSONSchema(schema), null, 2) + "\n",
);
