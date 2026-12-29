<!-- LOVABLE:BEGIN -->
> [!IMPORTANT]
> This project is connected to [Lovable](https://lovable.dev). Avoid rewriting
> published git history — force pushing, or rebasing/amending/squashing commits
> that are already pushed — as it rewrites history on Lovable's side and the
> user will likely lose their project history.
>
> Commits you push to the connected branch sync back to Lovable and show up in
> the editor, so keep the branch in a working state.

## What Lovable manages

Rules outside this block are the project's own. Change the pieces below in
Lovable, not by hand. With the [Lovable MCP](https://mcp.lovable.dev)
connected, `send_message` asks Lovable to do it; otherwise ask the user to
use the editor.

- **Database.** Do not add or edit `supabase/migrations/` or `drizzle/`.
  Ask Lovable to change the schema.
- **Generated files.** Do not edit a file whose header says it is automatically
  generated.
- **AI gateway.** Keep model calls on Lovable's gateway, and keep
  `LOVABLE_API_KEY` out of browser code.
- **Connectors.** Lovable provides native connectors. `list_connectors` shows
  which are enabled; `get_connector_setup_url` only returns the dashboard link. When a
  connector is enabled, calls go through the connector gateway and need
  `LOVABLE_API_KEY`. When Lovable does not provide one, users can bring their
  own key and store it in Secrets.
- **Secrets.** Lovable manages them. Do not put secret values in the repo.
<!-- LOVABLE:END -->

## Project rules

- Market data is fetched in the browser straight from Binance's public hosts through `src/lib/binance/http.ts` (throttle, budgets, backoff, status store); no server proxy, keys or accounts. Why: both hosts allow browser calls, and a proxy would hide the user's real connection state and region.
- Every Binance call goes through `binanceGet`; never call `fetch` on a Binance URL elsewhere. Why: one place enforces rate budgets and records errors for the status bar.
- Parsing and metric maths stay pure in `src/lib/binance/parse.ts`, `calc.ts`, `radar.ts` (momentum radar and signal history) and `strength.ts` (altcoin strength comparison), with tests in `src/test/`. A missing or failed metric is `null` plus a reason and renders as N/A; never substitute sample values.
- Canvas chart colours are hex constants in the chart component because the chart library cannot read oklch tokens; everything else uses tokens from `src/styles.css`.