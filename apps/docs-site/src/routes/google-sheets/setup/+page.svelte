<script lang="ts">
import Code from '#lib/Code.svelte'
import DocsNav from '#lib/DocsNav.svelte'
import { codeHtml } from '#lib/snippets.gen.js'
</script>

<div class="breadcrumbs text-sm">
<ul><li><a href="/">Home</a></li><li>Google Sheets</li><li>Setup tutorial</li></ul>
</div>
<h1 class="text-4xl font-bold mt-2">Google Sheets setup</h1>
<p class="py-4 opacity-80">Create native tables in the Sheets UI, point the provider at the spreadsheet, declare keys, prepare metadata, and run the first query. Spreadsheet (file) holds sheets (tabs); each native table has a stable ID, a display name, typed columns, and a grid range. Keys are your logical identity; metadata IDs are opaque row locators.</p>
<Code snippet={codeHtml['sheets-setup']} />
<h2 class="text-2xl font-bold mt-8">1. Enter headers and data</h2>
<p class="py-2 opacity-80 text-sm">In a fresh sheet, type header names in row 1 (for example <code>id | name | age</code>) and a few data rows below. Leave truly unknown cells blank — blanks decode as <code>null</code>. Repeat for a second table (<code>dept | floor</code>) lower on the same sheet or on another tab.</p>
<h2 class="text-2xl font-bold mt-8">2. Format then Convert to table</h2>
<p class="py-2 opacity-80 text-sm">Select the header-plus-data range, then choose <code>Format &gt; Convert to table</code> (see <a class="link" href="https://support.google.com/docs/answer/14239833?hl=en">Google Sheets Help: Use tables</a>). Name the table <code>Users</code>; set each column type via its column menu (Text, Number, Currency, Percent, Boolean, Dropdown, Date). Native percentages keep their stored numeric value; native date cells keep serial values unless a codec is supplied.</p>
<h2 class="text-2xl font-bold mt-8">3. Spreadsheet identity and access</h2>
<p class="py-2 opacity-80 text-sm">Copy the <code>spreadsheetId</code> from the spreadsheet URL. Enable the Sheets API, then either share the spreadsheet with a service account or use user OAuth. Credentials stay in your secret store — the provider only receives an injected, already-authenticated transport. Browser apps use the <code>@linq.ts/google-sheets/auth-browser</code> subpath (GIS token client, spreadsheets scope only, tokens in memory):</p>
<Code snippet={codeHtml['sheets-browser-auth']} />
<p class="py-2 opacity-80 text-sm">Try it end to end with the workspace-excluded dogfood fixture (<code>fixtures/sheets-fe</code>, fixed origin <code>http://localhost:5274</code> — authorize exactly that origin on the Client ID, and use a disposable spreadsheet). Three levels of coverage: <code>pnpm test:sheets:browser</code> runs the packed build in headless Chromium against synthetic GIS + controlled Sheets responses (no Google access, mocked boundary); <code>pnpm test:sheets:live</code> runs the explicit real-API contract suite against a disposable spreadsheet (operator credentials required); the manual checklist below stays the authority for actual Google login and consent:</p>
<Code snippet={codeHtml['sheets-fixture']} />
<Code snippet={codeHtml['sheets-provider']} />
<h2 class="text-2xl font-bold mt-8">4. Declare keys and prepare metadata</h2>
<p class="py-2 opacity-80 text-sm">Writable tables declare complete logical keys over native column names. Run <code>prepareTable('Users')</code> once per table: it scans records, validates uniqueness, attaches compact table-scoped row metadata, and preserves foreign metadata. Manually added rows stay readable and need preparation before metadata-addressed edits. Reconcile stale metadata through explicit preparation — never by caching row numbers.</p>
<Code snippet={codeHtml['sheets-write']} />
<DocsNav next={{ href: '/google-sheets/provider', label: 'Provider reference' }} related={[{ href: '/idb/provider', label: 'IndexedDB' }, { href: '/knex/provider', label: 'Knex' }]} />
