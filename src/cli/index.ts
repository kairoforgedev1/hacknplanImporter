import { config } from "dotenv";

import { runCli } from "./main.js";

config({ quiet: true });

const argv = process.argv.slice(2);
// npm consumes its option separator while some pnpm versions forward it.
// Accept both invocation styles without treating the separator as an argument.
if (argv[0] === "--") argv.shift();
process.exitCode = await runCli(argv);
