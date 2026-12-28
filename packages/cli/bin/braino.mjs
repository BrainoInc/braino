#!/usr/bin/env node
// `braino connect <workspace> [--host <url>]`: see ../src/connect.mjs.
import { main } from "../src/connect.mjs";
import { allowSlowConnections } from "../src/hook.mjs";

allowSlowConnections();
process.exitCode = await main(process.argv.slice(2));
