/**
 * Check any list endpoint, in any language, against the data-table contract.
 *
 *   pnpm --filter @dtf/registry conformance <manifest-url> \
 *     [--data-url <url>] [--header "Name: value"]... [--json]
 *
 * The logic lives in `conformance-cli.ts`; this file only wires it to the
 * process.
 */
import { EXIT, main, unexpectedErrorMessage } from "./conformance-cli";

const argv = process.argv.slice(2);

// Not top-level await: the package is CommonJS as far as tsx is concerned.
void main(argv, {
  stdout: (text) => process.stdout.write(`${text}\n`),
  stderr: (text) => process.stderr.write(`${text}\n`),
}).then(
  (code) => {
    process.exitCode = code;
  },
  (cause: unknown) => {
    // One line, no stack, header values blanked: they are usually secrets.
    process.stderr.write(`${unexpectedErrorMessage(cause, argv)}\n`);
    process.exitCode = EXIT.failed;
  },
);
