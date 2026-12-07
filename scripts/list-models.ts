/** Lists the Gemini models your API key can use, to pick GEMINI_*_MODEL values. */
import "./env";
import { listModels } from "../lib/gemini";

listModels()
  .then((names) => console.log(names.filter((n) => /gemini|embedding/.test(n)).join("\n")))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
