---
name: audit-dependencies-network
description: Audit plotexcel-vscode for unsafe dependencies and outbound network access - manifest, lockfile, source search, openExternal targets, child processes, bundled MuPDF. Use when asked whether the extension is safe, sends data anywhere, relies on risky dependencies, or before a release.
---

# Audit dependencies and network access

Read-only. Report what the code shows; say plainly that this is a static
review and nothing was run or traffic-inspected. CLAUDE.md's "no runtime
dependencies" rule is the baseline being checked.

## 1. Dependencies

- `packages/*/package.json`: any `dependencies` or `peerDependencies`
  at all? Expected: none, `devDependencies` only (esbuild, vsce, typescript,
  types, mupdf). Anything new is a finding.
- Anything the bundle ships besides our code: `tools/copy-mupdf.mjs` and
  `dist/mupdf/` (MuPDF as WebAssembly). Note that it is the one outside
  component and that it parses untrusted PDFs.
- `npm audit` (devtools only) if the user wants the dev tree covered;
  say that dev tools do not ship.

## 2. Network

Search `packages/*/src` (exclude tests, `node_modules`, `dist`) for:

```
node:https?|node:net|node:dgram|node:tls|fetch\(|XMLHttpRequest|WebSocket|telemetry|https?://
```

Ignore XML namespace URLs (w3.org, purl.org, openxmlformats, microsoft.com/office).
Also check `packages/browser` HTML/JS for remote script, style or font loads.

- `vscode.env.openExternal`: read every call site and confirm the target is
  a `Uri.file(...)`, not a web address.
- `child_process` (`packages/tools/src/exec.ts`): list what is spawned
  (Ghostscript, Poppler, LibreOffice, a browser). These are local, but the
  tools themselves may touch the network - outside this extension's code.
- Manifest `capabilities.untrustedWorkspaces`: confirm rendering is
  restricted until the workspace is trusted.

## 3. Report

Two short sections, **Dependencies** and **Network**, each with a verdict
and the evidence (files and lines as links). End with a caveat: static
review only; external converters are separate from the extension's code.
Do not change any files.
