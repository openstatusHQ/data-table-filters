#!/usr/bin/env bash
# Seeds the empty workspace with a minimal Next.js + shadcn/ui (base-nova) app,
# the same shape as packages/registry/e2e/fixtures/next-src-base, plus 300 rows
# of request logs. Files only: the agent installs dependencies itself, because
# a scaffold script is capped at 120 seconds.
set -euo pipefail

mkdir -p src/app src/lib src/data scripts

# The graders can read one file at an exact path, the trace, or the reply -
# never a glob of source files. So the prompt asks the agent to run this as its
# last step: it copies what the agent wrote under src/app (plus the dependency
# list and the src file listing) into eval-snapshot.txt. It holds no rubric.
cat > scripts/snapshot.mjs <<'JS'
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const FILE_CAP = 24_000;
const TOTAL_CAP = 80_000;

function walk(dir) {
  let out = [];
  for (const name of readdirSync(dir).sort()) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out = out.concat(walk(path));
    else out.push(path);
  }
  return out;
}

const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const files = walk("src").filter((f) => !f.startsWith("src/data/"));
const authored = files.filter(
  (f) => f.startsWith("src/app/") && /\.(ts|tsx|js|jsx|mjs)$/.test(f),
);

let out = "# eval-snapshot (written by scripts/snapshot.mjs)\n\n";
out += "## dependencies\n";
out += Object.keys({ ...pkg.dependencies, ...pkg.devDependencies })
  .sort()
  .join(", ");
out += "\n\n## files under src (paths only; src/data left out)\n";
out += files.slice(0, 400).join("\n");
if (files.length > 400) out += `\n... and ${files.length - 400} more`;
out += "\n\n## source of every file under src/app\n";
for (const f of authored) {
  let text = readFileSync(f, "utf8");
  if (text.length > FILE_CAP)
    text = text.slice(0, FILE_CAP) + "\n/* ...file cut here by the snapshot... */";
  if (out.length + text.length > TOTAL_CAP) {
    out += `\n===== ${f} =====\n/* left out: the snapshot is full */\n`;
    continue;
  }
  out += `\n===== ${f} =====\n${text}\n`;
}
writeFileSync("eval-snapshot.txt", out);
console.log(`eval-snapshot.txt: ${authored.length} files, ${out.length} chars`);
JS

cat > package.json <<'JSON'
{
  "name": "logs-app",
  "version": "0.0.0",
  "private": true,
  "scripts": {
    "dev": "next dev",
    "build": "next build",
    "typecheck": "tsc --noEmit"
  },
  "dependencies": {
    "clsx": "^2.1.1",
    "tailwind-merge": "^2.6.0",
    "next": "16.2.12",
    "react": "19.2.3",
    "react-dom": "19.2.3"
  },
  "devDependencies": {
    "@tailwindcss/postcss": "^4.2.1",
    "@types/node": "^22.20.1",
    "@types/react": "19.2.7",
    "@types/react-dom": "19.2.3",
    "tailwindcss": "^4.2.1",
    "typescript": "^5.9.3"
  }
}
JSON

cat > components.json <<'JSON'
{
  "$schema": "https://ui.shadcn.com/schema.json",
  "style": "base-nova",
  "rsc": true,
  "tsx": true,
  "tailwind": {
    "config": "",
    "css": "src/app/globals.css",
    "baseColor": "slate",
    "cssVariables": true,
    "prefix": ""
  },
  "aliases": {
    "components": "@/components",
    "utils": "@/lib/utils",
    "ui": "@/components/ui",
    "lib": "@/lib",
    "hooks": "@/hooks"
  },
  "iconLibrary": "lucide"
}
JSON

cat > tsconfig.json <<'JSON'
{
  "compilerOptions": {
    "lib": ["dom", "dom.iterable", "esnext"],
    "allowJs": true,
    "skipLibCheck": true,
    "strict": true,
    "noEmit": true,
    "esModuleInterop": true,
    "module": "esnext",
    "moduleResolution": "bundler",
    "resolveJsonModule": true,
    "isolatedModules": true,
    "jsx": "preserve",
    "incremental": true,
    "target": "ES2017",
    "plugins": [{ "name": "next" }],
    "paths": { "@/*": ["./src/*"] }
  },
  "include": ["next-env.d.ts", "**/*.ts", "**/*.tsx", ".next/types/**/*.ts"],
  "exclude": ["node_modules"]
}
JSON

cat > next.config.mjs <<'JS'
/** @type {import('next').NextConfig} */
const nextConfig = {};
export default nextConfig;
JS

cat > postcss.config.mjs <<'JS'
const config = { plugins: { "@tailwindcss/postcss": {} } };
export default config;
JS

cat > src/app/layout.tsx <<'TSX'
import "./globals.css";

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
TSX

cat > src/app/page.tsx <<'TSX'
export default function Page() {
  return <main>Home</main>;
}
TSX

cat > src/app/globals.css <<'CSS'
@import "tailwindcss";

:root {
  --background: oklch(1 0 0);
  --foreground: oklch(0.145 0 0);
}
CSS

cat > src/lib/utils.ts <<'TS'
import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
TS

# Deterministic rows: the same file on every run and in both arms.
node -e '
const levels = ["info", "info", "info", "warn", "error", "debug"];
const methods = ["GET", "GET", "POST", "PUT", "DELETE"];
const hosts = ["api.acme.dev", "app.acme.dev", "cdn.acme.dev"];
const paths = ["/v1/users", "/v1/orders", "/v1/checkout", "/health", "/v1/search"];
const regions = ["ams", "iad", "gru", "hkg", "syd"];
let seed = 42;
const rand = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
const pick = (xs) => xs[Math.floor(rand() * xs.length)];
const start = Date.parse("2026-12-01T00:00:00Z");
const rows = Array.from({ length: 300 }, (_, i) => {
  const level = pick(levels);
  const status = level === "error" ? pick([500, 502, 503]) : level === "warn" ? pick([400, 404, 429]) : pick([200, 200, 201, 204]);
  return {
    id: "req_" + String(i + 1).padStart(4, "0"),
    timestamp: new Date(start + i * 7 * 60 * 1000 + Math.floor(rand() * 60000)).toISOString(),
    level,
    method: pick(methods),
    host: pick(hosts),
    pathname: pick(paths),
    status,
    latency: Math.round(20 + rand() * rand() * 2400),
    region: pick(regions),
  };
});
require("fs").writeFileSync("src/data/logs.json", JSON.stringify(rows, null, 2) + "\n");
'
