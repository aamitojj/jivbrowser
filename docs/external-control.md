# JIV External Control and AI Token Usage

This first release candidate adds private, opt-in MCP and native automation. It is not a remote desktop, a public debugging port or a replacement for website authentication.

## Start a session

1. In a normal (not Incognito/Tor) JIV window, leave built-in AI in Normal mode.
2. Open Settings → External control & AI usage. Enter the exact origins you want to share (e.g. `https://example.com`, comma-separated, at most 10).
3. Enable clicks/form filling/screenshots only if needed, then approve the native dialog. The pairing credential appears once. Keep it private.
4. Use the authenticated endpoint `http://127.0.0.1:17643/mcp` with `Authorization: Bearer <pairing credential>`. The listener is strictly loopback-only, with browser Origin requests refused. Use a trusted local native MCP client; do not expose the endpoint through a public port/unauthenticated reverse proxy.
5. Stop from Settings or Escape. Sessions expire after 30 minutes. Switching to built-in AI, locking the browser, minimizing/hiding, or closing it revokes control. An already-dispatched browser action cannot always be undone.

The agent can open, list, focus, close, navigate, read and scroll its own tabs. Read returns bounded visible text, non-secret field IDs and button IDs; it does not return input values. With optional interactive permissions, a fresh read reference and a local confirmation are required for each individual fill/click or screenshot action. Screenshots are blocked on known secret-field pages. Final-submit/payment buttons and form submits remain manual. Protected sign-in, challenge pages, cross-origin frames and unsafe sites are not controllable. Only explicitly approved origins are accessible; redirects outside them are blocked for controlled tabs while the session is active. Those tabs share the regular browsing session, so authorize sensitive websites only if their visible page content may be shared with your external client. External control works without any inference API key or a local model. There is no raw script, OS/file access, global mouse/keyboard injection or trading tool.

## Native MCP clients / CLI (Node.js 22+)

The repository includes a stdio adapter that forwards JSON-RPC privately to the running JIV session. Supply the current credential in the process environment using your OS/client's secret handling; never put it in a public config, shell history, or prompt. The adapter runs as:

```
node scripts/jiv-control-stdio.js
```

For a single deterministic action (no AI required):

```
node scripts/jiv-control-stdio.js --call jiv_tabs
```

The HTTP MCP server supports initialize, ping, tools/list and tools/call, with JSON responses (stateless; no SSE subscription).

## ChatGPT connection (separate setup)

ChatGPT's hosted interface cannot access a PC's loopback endpoint by itself. Use a supported private MCP connection, such as OpenAI Secure MCP Tunnel, with the stdio adapter as its local MCP command. Follow the current official setup documentation:

- https://developers.openai.com/api/docs/guides/secure-mcp-tunnels
- https://developers.openai.com/plugins/deploy/connect-chatgpt

A secure tunnel has its own account/workspace authorization and runtime credential; this is separate from an AI inference key inside JIV. Configure a private tunnel profile and run its client where JIV is running; ensure the launched adapter inherits JIV_CONTROL_TOKEN. In ChatGPT, add the authorized tunnel as a custom MCP server and select the installed plugin in a new chat. Renew the JIV session credential and restart the adapter when the session expires. Do not place the JIV bearer credential in the chat. Availability depends on account and workspace support. The tunnel is not automatically provisioned by this change; live ChatGPT connection and Windows packaged tests are required before declaring production readiness.

## AI token dashboard

The settings page aggregates attempts by UTC day, provider, model and feature (browser/trade/provider tests). It retains up to 90 days / 3,000 aggregate rows. Active requests show provisional input/output estimates, replaced by completed usage when the request ends. Counts from returned provider metadata are reported separately from approximations for responses that lack metadata. Input/output split is shown when known; estimates include approximate text, image and tool overhead. A failed call with no returned usage or partial output is marked unknown, not zero billed usage. Offline demo calls are excluded. No prompts, replies, keys, or page content are saved in the token ledger. Existing router daily limits remain enabled. Exact usage inside a separate external ChatGPT conversation is not supplied by MCP, so JIV shows its external tool calls, not fabricated ChatGPT token counts.
