# Grocery Tracker

A personal weekly grocery dashboard. Receipts go in via Claude OCR each week; data lives in a Google Sheet; the dashboard is a static site you can host on GitHub Pages, Cloudflare Pages, or Netlify.

## Architecture

```
  receipt photo  ─►  Claude (OCR + normalize)  ─►  Apps Script /exec  ─►  Google Sheet
                                                          ▲
                                                          │ Pull (GET)
                                                          │ Flag (POST)
                                                          │
                                                  GitHub Pages dashboard
```

- **Google Sheet** — source of truth. Tabs: `Receipts`, `LineItems`, `ItemAliases`, `Categories`, `FlaggedRows`, `Meta`.
- **Apps Script (`Code.gs`)** — bound to the Sheet, exposes `doGet` (read all) and `doPost` (mutate ops: appendReceipt, flagRow, upsertAlias, etc.) at an HTTPS endpoint.
- **Dashboard (`index.html` + `styles.css` + `app.js`)** — static, vanilla JS, no libraries. Calls the Apps Script endpoint over HTTPS.

## Files

| File | Purpose |
|---|---|
| `Code.gs` | Apps Script backend — paste into the Sheet's bound script |
| `index.html` | Thin dashboard shell |
| `styles.css` | Personal Design System styling |
| `lists.js` | Works out the grocery list from past receipts (no page code) |
| `app.js` | Dashboard logic (state, sync, views, charts) |
| `SETUP.md` | One-time setup instructions |
| `README.md` | This file |

## Setup

See [SETUP.md](./SETUP.md) for the full one-time setup. Roughly:

1. Create a Google Sheet, paste `Code.gs` into its bound Apps Script project, run `setup()`.
2. Deploy the script as a web app — copy the `/exec` URL.
3. Push this repo to GitHub, enable Pages.
4. Open the dashboard, paste the URL into Sync settings.

## Adding receipts

Drop a photo of any receipt into a Claude chat each week — Claude will OCR it, normalize item names, and post it to the Sheet via the `appendReceipt` op. Then click **Refresh** in the dashboard.

## Dashboard views

- **Dashboard** — spend for the last 30 or 90 days against the period before, weekly spend by store, price moves, the next grocery list, categories and stores
- **List** — a checklist per store with usual quantity and expected cost; tick, remove, add and share
- **Stores** — top categories and items per store, plus the same item's price at different stores
- **Categories** — share of spend, with the items behind each category
- **Items** — searchable list with a price history chart per item
- **Receipts** — grouped by month, with line items and a flag button per line

How the numbers work:

- A **price move** compares the last price paid with the median of earlier prices at the same store. It needs three purchase dates, one of them in the last 90 days. BOGO lines and packs priced by weight are left out.
- **Store comparisons** use the median price at each store, converted to a price per pound with the sizes in `pack-sizes.js`. Add a line there for a new item.
- **Weeks with no receipt** are left out of the weekly average.
- The **grocery list** looks at the last 10 trips to each store, with newer trips counting more. An item is listed when it was in at least 40% of them and hasn't just been bought. Items at 25%, and household goods that are due by time, go under "Check at home first". Similar products count as one item (any eggs are "Eggs"); edit `NEEDS` in `lists.js` to change that. Ticks and edits stay in the browser and clear when a newer receipt from that store arrives.
- Spend totals include tax. Category and item totals do not.

## Stack notes

- No build step, no framework.
- Charts are plain HTML and SVG drawn by `app.js`.
- Cormorant Garamond + DM Sans fonts via fontsource CDN.
- Sync URL stored in `localStorage` per browser — does not get committed to the repo.

## Repo

This is a personal project — single user, scoped to my own grocery shopping. Not designed for multi-user collaboration. The Apps Script URL is the only secret; everything else (categories, item aliases, receipts) lives in your Sheet.
