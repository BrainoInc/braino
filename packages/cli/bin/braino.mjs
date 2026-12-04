#!/usr/bin/env node
// `braino connect <workspace> [--host <url>]`: see ../src/connect.mjs.
import { main } from "../src/connect.mjs";

process.exitCode = await main(process.argv.slice(2));
