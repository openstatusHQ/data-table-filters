import { Link } from "@/components/custom/link";
import { Github } from "@/components/icons/github";
import { ModeToggle } from "@/components/theme/toggle-mode";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  ADAPTER_COOKIE_NAME,
  PREFETCH_COOKIE_NAME,
} from "@dtf/registry/lib/constants/cookies";
import type { AdapterType } from "@dtf/registry/lib/store/adapter/types";
import { Book, Cog, Command, Regex } from "lucide-react";
import NextLink from "next/link";
import { useState } from "react";

export function SocialsFooter({
  showConfigurationDropdown,
  showOperators = false,
  syntaxExamples = syntax,
  prefetchEnabled,
  adapterType,
}: {
  showConfigurationDropdown: boolean;
  /** The table's filter schema has operators enabled. */
  showOperators?: boolean;
  /**
   * The basic syntax, with fields of the page's own table: an example for a
   * field the table does not have filters nothing. Defaults to the logs demo.
   */
  syntaxExamples?: SyntaxExample[];
  prefetchEnabled: boolean;
  adapterType: AdapterType;
}) {
  return (
    <div className="flex flex-col gap-2">
      <div className="grid w-full grid-cols-3 items-center justify-center gap-2 p-1 md:grid-cols-5">
        <Button variant="ghost" size="icon" asChild>
          <NextLink href="https://github.com/openstatusHQ/data-table-filters">
            <Github />
          </NextLink>
        </Button>
        <ModeToggle className="[&>svg]:h-4 [&>svg]:w-4" />
        <HotkeyDropdown />
        <SyntaxDropdown
          examples={syntaxExamples}
          showOperators={showOperators}
        />
        {showConfigurationDropdown ? (
          <ConfigurationDropdown
            prefetchEnabled={prefetchEnabled}
            adapterType={adapterType}
          />
        ) : (
          <Button variant="ghost" size="icon" asChild>
            <NextLink href="/docs/introduction">
              <Book />
            </NextLink>
          </Button>
        )}
      </div>
      <p className="text-muted-foreground text-center text-xs">
        Powered by{" "}
        <Link href="https://openstatus.dev" hideArrow>
          OpenStatus
        </Link>
      </p>
      <p className="text-muted-foreground text-center text-[10px]">
        The project is in active development. For feedback, please{" "}
        <Link
          href="https://github.com/openstatusHQ/data-table-filters/issues/new"
          className="text-muted-foreground"
          hideArrow
        >
          open an issue
        </Link>{" "}
        on GitHub.
      </p>
    </div>
  );
}

const hotkeys = [
  { key: "K", description: "Toggle command input" },
  { key: "B", description: "Toggle sidebar controls" },
  {
    key: "U",
    description: "Reset column (order, visibility, pinning)",
  },
  {
    key: "J",
    description: "Toggle live mode",
  },
  { key: "Esc", description: "Reset table filters" },
  {
    key: ".",
    description: "Reset element focus to start",
  },
];

function HotkeyDropdown() {
  const triggerHotkey = (key: string) => {
    const eventKey = key === "Esc" ? "Escape" : key.toLowerCase();
    const event = new KeyboardEvent("keydown", {
      key: eventKey,
      metaKey: key !== "Esc" && key !== ".",
      bubbles: true,
    });
    document.dispatchEvent(event);
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon">
          <Command />
          <span className="sr-only">Open keyboard shortcuts</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-64" align="start">
        <DropdownMenuLabel>Keyboard Shortcuts</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {hotkeys.map((hotkey) => (
          <DropdownMenuItem
            key={hotkey.key}
            onClick={() => triggerHotkey(hotkey.key)}
          >
            {hotkey.description}
            <DropdownMenuShortcut>⌘{hotkey.key}</DropdownMenuShortcut>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export type SyntaxExample = { description: string; example: string };

const syntax: SyntaxExample[] = [
  { description: "Contains", example: "host:api" },
  { description: "Any of", example: "regions:ams,gru" },
  { description: "Range", example: "latency:100-500" },
  { description: "With spaces", example: 'host:"api server"' },
];

const operators: SyntaxExample[] = [
  { description: "Not", example: "level:!error" },
  { description: "Exactly", example: "host:=api.acme.com" },
  { description: "Not exactly", example: "host:!=api.acme.com" },
  { description: "Greater than", example: "latency:>500" },
  { description: "At least", example: "latency:>=500" },
  { description: "Less than", example: "latency:<500" },
  { description: "At most", example: "latency:<=500" },
  { description: "Literal", example: 'host:"!important"' },
];

/** What the command input reads. Not a menu of actions: nothing is clickable. */
function SyntaxDropdown({
  examples,
  showOperators,
}: {
  examples: SyntaxExample[];
  showOperators: boolean;
}) {
  const row = (item: SyntaxExample) => (
    <div
      key={item.description}
      className="flex items-center justify-between gap-4 px-2 py-1.5 text-sm"
    >
      {item.description}
      <code className="text-muted-foreground font-mono text-xs [font-variant-ligatures:none]">
        {item.example}
      </code>
    </div>
  );

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon">
          <Regex />
          <span className="sr-only">Open filter syntax</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-72" align="start">
        <DropdownMenuLabel>Filter Syntax</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {examples.map(row)}
        {showOperators ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>Operators</DropdownMenuLabel>
            {operators.map(row)}
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ConfigurationDropdown({
  prefetchEnabled: defaultPrefetchEnabled,
  adapterType: defaultAdapterType,
}: {
  prefetchEnabled: boolean;
  adapterType: AdapterType;
}) {
  const [prefetchEnabled, setPrefetchEnabled] = useState(
    defaultPrefetchEnabled,
  );
  const [adapterType, setAdapterType] =
    useState<AdapterType>(defaultAdapterType);

  const handlePrefetchChange = (value: string) => {
    const enabled = value === "true";
    // Set cookie with 1 year expiry
    document.cookie = `${PREFETCH_COOKIE_NAME}=${enabled}; path=/; max-age=31536000`;
    setPrefetchEnabled(enabled);
    // Refresh to apply the change (clear search params to reset state)
    if (typeof window !== "undefined") {
      window.location.href = window.location.pathname;
    }
  };

  const handleAdapterChange = (value: string) => {
    const adapter = value as AdapterType;
    // Set cookie with 1 year expiry
    document.cookie = `${ADAPTER_COOKIE_NAME}=${adapter}; path=/; max-age=31536000`;
    setAdapterType(adapter);
    // Refresh to apply the change (clear search params to reset state)
    if (typeof window !== "undefined") {
      window.location.href = window.location.pathname;
    }
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon">
          <Cog />
          <span className="sr-only">Open configuration dropdown</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-56" align="start">
        <DropdownMenuLabel>Adapter Type</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={adapterType}
          onValueChange={handleAdapterChange}
        >
          <DropdownMenuRadioItem value="nuqs">Nuqs</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="zustand">Zustand</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Prefetch Server Side</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={prefetchEnabled ? "true" : "false"}
          onValueChange={handlePrefetchChange}
        >
          <DropdownMenuRadioItem value="true">Enabled</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="false">Disabled</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
