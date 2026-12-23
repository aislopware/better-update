import { CopyButton } from "../lib/copy-button";

/**
 * Copy-paste-ready CLI commands for empty states (Vercel/Expo first-run
 * pattern): the empty state's job is to teach the exact next command, not to
 * decorate. Rendered as a terminal panel — inverted chrome in both themes via
 * the dedicated `terminal` tokens.
 */
export const CliCommandBlock = ({ commands }: { commands: readonly string[] }) => (
  // A ring rather than a border, because the panel also casts a shadow: a
  // border drawn under one softens the edge instead of defining it, which is
  // why Kumo's own shadowed surfaces ring themselves.
  <div className="bg-terminal text-terminal-foreground dark:ring-kumo-line flex flex-col gap-1 rounded-lg p-3 text-left shadow-2xs ring ring-transparent">
    {commands.map((command) => (
      <div key={command} className="group/cli flex items-center justify-between gap-2">
        <code className="min-w-0 font-mono text-xs wrap-anywhere">
          <span aria-hidden className="text-terminal-foreground/50 select-none">
            ${" "}
          </span>
          {command}
        </code>
        <CopyButton
          value={command}
          label="Command"
          // Hidden at rest only where a pointer can hover to bring it back.
          className="text-terminal-foreground/60 hover:bg-terminal-foreground/10 hover:text-terminal-foreground shrink-0 pointer-fine:opacity-0 pointer-fine:group-hover/cli:opacity-100 pointer-fine:focus-visible:opacity-100"
        />
      </div>
    ))}
  </div>
);
