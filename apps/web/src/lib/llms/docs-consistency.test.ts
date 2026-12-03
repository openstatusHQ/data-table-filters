import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  AGENT_START_PROMPT,
  blockRef,
  CREATE_PROJECT_COMMAND,
  CREATE_PROJECT_DIR,
  CREATE_PROJECT_NOTE,
  EXAMPLE_BLOCK,
  PREREQUISITE,
  QUICK_START_BLOCKS,
  RADIX_INIT_COMMAND,
  RECIPES,
  registryItems,
  SKILL_INSTALL_COMMAND,
} from "./blocks";

// The install commands, block lists, and counts an agent reads are written by
// hand in half a dozen files — README, AGENTS.md, the Cursor rule, the skill,
// and the docs pages. `registry.json` is the only source of truth for any of
// it, so these tests pin the prose to the manifest: a renamed block or a new
// file fails here instead of sending an agent after a 404.

const repoRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../..",
);

function read(relativePath: string): string {
  return readFileSync(join(repoRoot, relativePath), "utf8");
}

/** Prose an agent reads to decide what to install and what it gets. */
const AGENT_FACING_FILES = [
  "README.md",
  "AGENTS.md",
  ".cursor/rules/data-table-filters.mdc",
  "skills/data-table-filters/SKILL.md",
  "skills/data-table-filters/references/component-catalog.md",
  "apps/web/src/content/docs/01-quick-start.mdx",
  "apps/web/src/content/docs/04-ui-components.mdx",
  "apps/web/src/content/docs/13-agents.mdx",
] as const;

/** The subset that hands out install URLs. */
const INSTALL_DOC_FILES = AGENT_FACING_FILES.filter(
  (file) => file !== "apps/web/src/content/docs/04-ui-components.mdx",
);

/** Served from `/r/` alongside the blocks, but not a block. */
const NOT_A_BLOCK = new Set(["registry", "index"]);

/**
 * Every block a piece of prose names, by either spelling the CLI accepts:
 * `@data-table-filters/<block>` (the directory namespace) or `/r/<block>.json`.
 */
const BLOCK_REF = /(?:@data-table-filters\/|\/r\/(?=[\w-]+\.json\b))([\w-]+)/g;

const blockNames = new Set(registryItems.map((item) => item.name));

const filesByBlock = new Map(
  registryItems.map((item) => [item.name, item.files?.length ?? 0]),
);

/** `DataTableCellBar` … as exported by the cell block's barrel file. */
const cellRenderers = Array.from(
  read(
    "packages/registry/src/components/data-table/data-table-cell/index.tsx",
  ).matchAll(/export \{ (DataTableCell\w+) \}/g),
).map((match) => match[1]);

/** `bar`, `status-code` … the renderer names prose uses, from the file names. */
const cellRendererSlugs = new Set(
  Array.from(
    read(
      "packages/registry/src/components/data-table/data-table-cell/index.tsx",
    ).matchAll(/from "\.\/data-table-cell-([\w-]+)"/g),
  ).map((match) => match[1]),
);

/** Every block a `npx shadcn@latest add` command installs, in order. */
function installCommands(source: string): string[][] {
  // Commands span lines with trailing backslashes, in fences and in prose.
  const normalized = source.replace(/\\\r?\n\s*/g, " ");

  return Array.from(normalized.matchAll(/npx shadcn@latest add ([^\n`]+)/g))
    .map((match) =>
      Array.from(match[1].matchAll(BLOCK_REF)).map((ref) => ref[1]),
    )
    .filter((blocks) => blocks.length > 0);
}

describe("block references in agent-facing docs", () => {
  it.each(INSTALL_DOC_FILES)("only names real blocks in %s", (file) => {
    const referenced = Array.from(read(file).matchAll(BLOCK_REF))
      .map((match) => match[1])
      .filter((name) => !NOT_A_BLOCK.has(name));

    expect(referenced.length).toBeGreaterThan(0);
    for (const name of referenced) {
      expect(blockNames, `${file} names block ${name}`).toContain(name);
    }
  });

  it.each(INSTALL_DOC_FILES)(
    "installs by directory name, not by URL, in %s",
    (file) => {
      // The namespace needs no components.json entry, so it is the one form
      // every install command spells. The URL form is mentioned as a fallback.
      // Both runners: `add` is spelled with npx, the create-project command
      // with `pnpm dlx`, and a runner rename must not quietly empty this scan.
      const normalized = read(file).replace(/\\\r?\n\s*/g, " ");
      const commands = Array.from(
        normalized.matchAll(
          /(?:npx|pnpm dlx) shadcn@latest (?:add|init) ([^\n`]+)/g,
        ),
      );

      expect(commands.length, `${file} has a shadcn command`).toBeGreaterThan(
        0,
      );
      for (const match of commands) {
        expect(match[1], `${file}: ${match[0]}`).not.toContain("/r/");
      }
    },
  );

  it.each(INSTALL_DOC_FILES)(
    "only spells out canonical recipes in %s",
    (file) => {
      const recipes = RECIPES.map((recipe) => recipe.blocks.join(" "));

      for (const blocks of installCommands(read(file))) {
        // A one-block command is just "install this block"; a combination is a
        // recipe, and has to be one an agent can also find in llms.txt.
        if (blocks.length < 2) continue;
        expect(recipes, `${file} installs ${blocks.join(" + ")}`).toContain(
          blocks.join(" "),
        );
      }
    },
  );

  it("documents the whole catalog in README, the skill, and the Quick Start", () => {
    // The block count drifted three ways (10 / 11 / 13) before this pinned it.
    for (const file of [
      "README.md",
      "skills/data-table-filters/SKILL.md",
      "apps/web/src/content/docs/01-quick-start.mdx",
    ]) {
      const source = read(file);
      for (const name of blockNames) {
        expect(source, `${file} lists ${name}`).toContain(blockRef(name));
      }
    }
  });
});

describe("the component library line", () => {
  // Which shadcn libraries the blocks install on is the first thing a stranger
  // needs — human or agent — and it has to arrive before the first install
  // command. It is the one sentence from blocks.ts, verbatim, so that
  // llms.txt, the MCP server, and every hand-written page say the same
  // searchable thing.

  /** The page as a reader meets it: mdx frontmatter (FAQ answers) stripped. */
  function body(file: string): string {
    return read(file).replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "");
  }

  it.each(INSTALL_DOC_FILES)("is stated verbatim in %s", (file) => {
    expect(body(file), `${file} carries PREREQUISITE`).toContain(PREREQUISITE);
  });

  it.each(INSTALL_DOC_FILES)(
    "comes before the first install command in %s",
    (file) => {
      const source = body(file);
      const firstInstall = source.indexOf("npx shadcn@latest add");

      expect(firstInstall, `${file} has an install command`).toBeGreaterThan(
        -1,
      );
      expect(source.indexOf(PREREQUISITE)).toBeLessThan(firstInstall);
    },
  );

  it("is what the skill's detect script tells the user to run", () => {
    expect(read("skills/data-table-filters/scripts/detect-stack.sh")).toContain(
      RADIX_INIT_COMMAND,
    );
  });
});

describe("the create-project command", () => {
  // `shadcn init <blocks> --name` is the one-command path from nothing to a
  // rendered table. It is the sentence from blocks.ts, verbatim, on every
  // surface that also carries the two-step path, so a CLI flag change is a
  // one-line fix rather than a hunt.

  const CREATE_DOC_FILES = [
    "README.md",
    "AGENTS.md",
    ".cursor/rules/data-table-filters.mdc",
    "skills/data-table-filters/SKILL.md",
    "apps/web/src/content/docs/01-quick-start.mdx",
  ] as const;

  it.each(CREATE_DOC_FILES)("is stated verbatim in %s", (file) => {
    expect(read(file), `${file} carries CREATE_PROJECT_COMMAND`).toContain(
      CREATE_PROJECT_COMMAND,
    );
  });

  it.each(CREATE_DOC_FILES)("names the pnpm requirement in %s", (file) => {
    // `pnpm dlx` fails with `pnpm: command not found` on a stock npm
    // machine, and it is the first command the from-scratch path runs.
    expect(read(file), `${file} carries CREATE_PROJECT_NOTE`).toContain(
      CREATE_PROJECT_NOTE,
    );
  });

  it.each(CREATE_DOC_FILES)(
    "tells the reader to cd into the app in %s",
    (file) => {
      // `--name` decides the directory; every surface that hands out the
      // command also says where the app landed, from the same constant.
      expect(read(file), `${file} says cd ${CREATE_PROJECT_DIR}`).toContain(
        `cd ${CREATE_PROJECT_DIR}`,
      );
    },
  );

  it("installs the example block, which is a real block and a recipe", () => {
    const blocks = Array.from(CREATE_PROJECT_COMMAND.matchAll(BLOCK_REF)).map(
      (match) => match[1],
    );

    expect(blocks).toEqual([EXAMPLE_BLOCK]);
    expect(blockNames).toContain(EXAMPLE_BLOCK);
    expect(
      RECIPES.some((recipe) => recipe.blocks.includes(EXAMPLE_BLOCK)),
      "a recipe installs the example block",
    ).toBe(true);
  });

  it("brings the Quick Start's two blocks with it", () => {
    // The example depends on the blocks the two-step path installs, so a
    // project created this way can follow the rest of the Quick Start as is.
    const example = registryItems.find((item) => item.name === EXAMPLE_BLOCK);
    const dependencies = (example?.registryDependencies ?? [])
      .map((dep) => dep.match(/\/r\/([\w-]+)\.json$/)?.[1])
      .filter((name): name is string => !!name);

    for (const name of QUICK_START_BLOCKS) {
      expect(dependencies, `${EXAMPLE_BLOCK} depends on ${name}`).toContain(
        name,
      );
    }
    const [firstInstall] = installCommands(
      read("apps/web/src/content/docs/01-quick-start.mdx"),
    );
    expect(firstInstall).toEqual(QUICK_START_BLOCKS);
  });

  it("ships the example as pages under app/example, not into components/", () => {
    // Every file carries a target: without one the CLI files the route by
    // type — `registry:file` into lib/, the page into components/ — and the
    // relative imports between them no longer resolve.
    const example = registryItems.find((item) => item.name === EXAMPLE_BLOCK);
    expect(example?.files?.length).toBeGreaterThan(0);
    for (const file of example?.files ?? []) {
      expect(
        (file as { target?: string }).target,
        `${file.path} has a target`,
      ).toMatch(/^app\/example\//);
    }
  });

  it("has an agent prompt twin on the Quick Start that names the same block", () => {
    expect(read("apps/web/src/content/docs/01-quick-start.mdx")).toContain(
      AGENT_START_PROMPT,
    );
    expect(AGENT_START_PROMPT).toContain(blockRef(EXAMPLE_BLOCK));
    expect(AGENT_START_PROMPT).toContain(CREATE_PROJECT_COMMAND);
    expect(AGENT_START_PROMPT).toContain("/llms.txt");
  });

  it("installs the skill with one line everywhere it is spelled out", () => {
    // The home page's Skill tab reads the constant; the prose copies must
    // match it or a reader gets a different command depending on the page.
    for (const file of [
      "apps/web/src/content/docs/01-quick-start.mdx",
      "apps/web/src/content/docs/13-agents.mdx",
      "README.md",
      "AGENTS.md",
    ]) {
      expect(read(file), `${file} carries the skill install`).toContain(
        SKILL_INSTALL_COMMAND,
      );
    }
  });

  it("opens the Quick Start with the from-scratch path", () => {
    // The first heading after the title, and the first code fence, are the
    // one-command path — not the prerequisite for an existing project.
    const body = read("apps/web/src/content/docs/01-quick-start.mdx").replace(
      /^---[\s\S]*?\n---\n/,
      "",
    );
    const firstHeading = body.match(/^## (.+)$/m)?.[1];
    expect(firstHeading).toBe("Start from scratch");
    const firstFence = body.indexOf("```");
    expect(body.slice(firstFence, firstFence + 400)).toContain(
      CREATE_PROJECT_COMMAND,
    );
  });

  it("scaffolds a Next.js app on a named preset, not with -d", () => {
    // shadcn 4.21.0 with `--name` and `-d` writes the pre-v4 `new-york` style;
    // `--template next -p lyra` writes `base-lyra`.
    expect(CREATE_PROJECT_COMMAND).toMatch(/^pnpm dlx shadcn@latest init /);
    expect(CREATE_PROJECT_COMMAND).toContain("--name logs-viewer");
    expect(CREATE_PROJECT_COMMAND).toContain("--template next");
    expect(CREATE_PROJECT_COMMAND).toContain("-p lyra");
    expect(CREATE_PROJECT_COMMAND).not.toMatch(/\s-d(\s|$)/);
  });
});

describe("counts claimed in prose", () => {
  it.each(AGENT_FACING_FILES)("matches the manifest in %s", (file) => {
    const lines = read(file).split("\n");

    for (const line of lines) {
      const claim = line.match(/(\d+) files/);
      if (!claim) continue;

      const blocks = Array.from(line.matchAll(BLOCK_REF)).map(
        (match) => match[1],
      );
      expect(blocks, `"${claim[0]}" in ${file} names its block`).toHaveLength(
        1,
      );
      expect(Number(claim[1]), `${blocks[0]} file count in ${file}`).toBe(
        filesByBlock.get(blocks[0]),
      );
    }
  });

  it.each(AGENT_FACING_FILES)(
    "counts and names the cell renderers correctly in %s",
    (file) => {
      // Prose enumerates the renderers as `12 cell renderers (text, code, …)`.
      // Both halves are checked: the count against the barrel file, and every
      // listed name against the files — a phantom "custom" renderer shipped in
      // the skill because nothing checked the second half.
      const claims = Array.from(
        read(file).matchAll(
          /(\d+) cell (?:renderers|components) \(([^)]+)\)/gi,
        ),
      );

      for (const [claim, count, list] of claims) {
        expect(Number(count), `"${claim}" in ${file}`).toBe(
          cellRenderers.length,
        );

        const named = list.split(",").map((name) => name.trim());
        expect(named, `the list in ${file} is complete`).toHaveLength(
          cellRenderers.length,
        );
        for (const name of named) {
          expect(
            cellRendererSlugs,
            `${file} names a "${name}" renderer`,
          ).toContain(name);
        }
      }
    },
  );

  it.each(AGENT_FACING_FILES)("counts the blocks correctly in %s", (file) => {
    for (const [claim, count] of read(file).matchAll(
      /(\d+) shadcn registry blocks/gi,
    )) {
      expect(Number(count), `"${claim}" in ${file}`).toBe(registryItems.length);
    }
  });

  it("lists every renderer in the two catalogs", () => {
    for (const file of [
      "skills/data-table-filters/references/component-catalog.md",
      "apps/web/src/content/docs/04-ui-components.mdx",
    ]) {
      const source = read(file);
      for (const renderer of cellRenderers) {
        expect(source, `${file} documents ${renderer}`).toContain(renderer);
      }
    }
  });
});

describe("claude code plugin manifests", () => {
  const plugin = JSON.parse(read(".claude-plugin/plugin.json"));
  const marketplace = JSON.parse(read(".claude-plugin/marketplace.json"));
  const entry = marketplace.plugins.find(
    (item: { name: string }) => item.name === plugin.name,
  );

  it("lists the plugin in the marketplace", () => {
    expect(entry).toBeDefined();
  });

  it("agrees on the fields both files repeat", () => {
    for (const field of [
      "description",
      "version",
      "homepage",
      "license",
      "author",
    ] as const) {
      expect(entry[field], `marketplace ${field}`).toEqual(plugin[field]);
    }
  });

  it("ships the skill the plugin points at", () => {
    const skills = plugin.skills.replace(/^\.\//, "");
    expect(read(`${skills}/data-table-filters/SKILL.md`)).toContain(
      "name: data-table-filters",
    );
  });
});

// The core block installs a short AGENTS.md next to the components, so the
// pitfalls travel with the code into the user's repo. It repeats the list in
// the root AGENTS.md; the two must not drift.
describe("the agent notes the core block installs", () => {
  const INSTALLED = "packages/registry/src/components/data-table/AGENTS.md";

  /** The bullets under "Things that bite", with line wrapping removed. */
  function pitfalls(source: string): string[] {
    const start = source.indexOf("Things that bite");
    expect(start).toBeGreaterThan(-1);
    const rest = source.slice(start).split("\n").slice(1).join("\n");
    const section = rest.split(/\n(?:#{1,6} |---)/)[0]!;
    return section
      .split(/\n- /)
      .slice(1)
      .map((bullet) => bullet.replace(/\s+/g, " ").trim());
  }

  it("lists the same pitfalls as the root AGENTS.md", () => {
    const root = pitfalls(read("AGENTS.md"));
    expect(root.length).toBeGreaterThan(0);
    expect(pitfalls(read(INSTALLED))).toEqual(root);
  });

  it("points at the docs surfaces an agent can read", () => {
    const notes = read(INSTALLED);
    for (const path of [
      "/api/mcp",
      "/llms.txt",
      "/llms-full.txt",
      "/r/index.md",
    ]) {
      expect(notes).toContain(`https://data-table.openstatus.dev${path}`);
    }
  });

  it("stays short", () => {
    expect(read(INSTALLED).split("\n").length).toBeLessThan(60);
  });
});
