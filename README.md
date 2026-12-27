# DataPilot — Excel & CSV AI Chatbot

DataPilot is a full-stack Angular and Express application for uploading spreadsheet data and querying it through a chat interface. It supports Excel workbooks, CSV files, grounded record search, and optional LLM-powered answer phrasing.

## Features

- Upload `.xlsx`, `.xls`, and `.csv` files from the chat composer
- Ask natural-language questions about uploaded records
- Search and filter workbook data
- View matching records with worksheet and row source information
- Remove the active dataset from the UI
- In-memory dataset indexing for fast exact-value lookups
- Optional Gemini or Groq answer generation
- Responsive Angular interface
- Memory-only storage; uploaded data is cleared when the backend restarts

## Technology Stack

### Frontend

- Angular 19
- TypeScript
- RxJS
- Angular Standalone Components
- Plain CSS

### Backend

- Node.js
- Express
- Multer
- SheetJS (`xlsx`)
- Helmet and CORS
- Optional Gemini or Groq integration

## Project Structure

```text
excel-ai-chatbot/
├── package.json                 # Root scripts
├── README.md
├── backend/
│   ├── package.json
│   ├── server.js                # Express application entry point
│   ├── .env                     # Local environment configuration
│   ├── config/
│   │   └── llm.config.js
│   ├── controllers/
│   │   └── upload.controller.js
│   ├── routes/
│   │   ├── chat.routes.js
│   │   ├── search.routes.js
│   │   └── upload.routes.js
│   ├── scripts/
│   │   └── create-sample.js
│   ├── services/
│   │   ├── excel.service.js
│   │   ├── indexing.service.js
│   │   ├── llm.service.js
│   │   ├── question.service.js
│   │   ├── rag.service.js
│   │   └── search.service.js
│   └── test/
│       └── services.test.js
└── frontend/
    ├── package.json
    ├── angular.json
    ├── proxy.conf.json
    └── src/
        ├── index.html
        ├── main.ts
        ├── styles.css
        ├── attachment.css
        └── app/
            ├── app.component.html
            ├── app.component.ts
            ├── app.config.ts
            ├── models/
            │   └── chat.models.ts
            └── services/
                ├── chatbot.service.ts
                └── excel.service.ts
```

## Requirements

- Node.js 20.19+ or Node.js 22.12+
- npm
- Modern browser
- Optional Gemini or Groq API key

## Installation

From the project root:

```bash
npm install
npm run install:all
```

This installs both root and application dependencies.

## Environment Configuration

Create or update `backend/.env`:

```env
PORT=3000
LLM_PROVIDER=none
LLM_FALLBACK_PROVIDER=none
GEMINI_API_KEY=
GEMINI_MODEL=gemini-2.0-flash
GROQ_API_KEY=
GROQ_MODEL=llama-3.3-70b-versatile
LLM_TIMEOUT_MS=12000
MAX_UPLOAD_MB=25
CORS_ORIGIN=http://localhost:4200
```

Supported LLM providers:

- `none` — deterministic search answers
- `gemini` — Google Gemini
- `groq` — Groq-hosted models

Store provider keys only in the backend environment file. Do not expose them in Angular code or browser requests.

## Running the Application

### Start frontend and backend together

```bash
npm run dev
```

If dependencies are already installed, this starts:

- Angular frontend: <http://localhost:4200>
- Express backend: <http://localhost:3000>

### Start separately

Backend:

```bash
npm run dev --prefix backend
```

Frontend:

```bash
npm start --prefix frontend
```

Angular development mode forwards `/api` requests to the backend through `frontend/proxy.conf.json`.

## Using the Application

1. Open <http://localhost:4200>.
2. Select the `+` button in the chat composer.
3. Choose **Upload Excel or CSV**.
4. Select an `.xlsx`, `.xls`, or `.csv` file.
5. Wait for the active dataset status and record count.
6. Ask a question in the chat input.
7. Use the dataset chip to remove the active data.

## Upload and Data Behavior

- Maximum upload size defaults to 25 MiB.
- CSV files are converted into spreadsheet records.
- Excel worksheet headers become column names.
- Empty rows are ignored.
- Each result includes its source worksheet and row number.
- Uploading a new file replaces the current in-memory dataset.
- Data is not stored permanently.
- Restarting the backend clears the active dataset.

## API Endpoints

### Status

```http
GET /api/status
```

Returns whether a dataset is loaded and its summary.

### Upload File

```http
POST /api/upload
Content-Type: multipart/form-data
```

Multipart field:

```text
file
```

### Remove Dataset

```http
DELETE /api/dataset
```

### Chat

```http
POST /api/chat
Content-Type: application/json
```

```json
{
  "question": "Find locomotive 12345",
  "history": []
}
```

### Search

```http
GET /api/search?q=locomotive&page=1&pageSize=20
```

Optional JSON filters:

```json
[
  {
    "column": "Status",
    "operator": "eq",
    "value": "Active"
  }
]
```

Supported filter operators:

- `eq`
- `contains`
- `gt`
- `gte`
- `lt`
- `lte`

### Record Lookup

```http
GET /api/records/:id
```

### Compare Records

```http
POST /api/compare
Content-Type: application/json
```

```json
{
  "firstId": "12345",
  "secondId": "67890"
}
```

## Build and Test

Build the frontend:

```bash
npm run build
```

Run backend tests:

```bash
npm test
```

Create sample workbook data:

```bash
npm run sample
```

Package-specific commands:

```bash
npm run build --prefix frontend
npm test --prefix backend
npm run sample --prefix backend
```

## Deploy to Render

The included `render.yaml` deploys the Angular frontend and Express API together as one web service.

1. Revoke and replace any API keys that were ever committed or shared, then create new Gemini and/or Groq keys.
2. Push the latest source to GitHub. Do not commit `backend/.env`; `.gitignore` already excludes it.
3. In Render, choose **New > Blueprint** and select this repository.
4. Render creates `excel-ai-chatbot`. Open **Environment** and set `GEMINI_API_KEY` and/or `GROQ_API_KEY`. Leave unused provider keys empty.
5. Deploy and use the generated `https://...onrender.com` URL.

Render runs:

```bash
npm install
npm run install:all
npm run build
npm start
```

The service health check is `GET /api/status`.

For a custom domain, add it in Render and set `CORS_ORIGIN=https://your-domain.example`. The app uses same-origin `/api` requests, so CORS is usually unnecessary for a single Render service.

The free plan may sleep when idle and can replace the process instance, so uploaded datasets are not guaranteed to survive inactivity or restarts. This application uses memory-only dataset storage.

## Production Limitations

This project is suitable as a deployment-ready prototype, not as a complete multi-user SaaS application:

- There is no authentication or authorization.
- Uploaded datasets are memory-only and disappear on restart or when Render creates a new instance.
- The free plan is not a reliable persistent or horizontally scalable data store.
- Add database/object storage and dataset isolation before uploading confidential or shared business data.
- Add upload malware scanning, authentication, rate limiting, and access controls before exposing it publicly.
- Keep API keys only in Render environment variables and never in Angular source code.

## License

Add your preferred license and copyright information before distributing this project.

---

## Results grid, exact headers and Google Sheets export

Every search now opens a spreadsheet-style grid instead of record cards.

- **Exact headers.** Each worksheet's real header row is detected automatically (banner/title rows above it are skipped; numeric rows are never treated as headers). Names and order are preserved; blank headers become `Column C` (the Excel column letter) without shifting data; duplicate names get ` (2)`. Every worksheet keeps its own columns, shown as tabs.
- **Every match.** The backend keeps the complete list of matching rows per search (a *result set*, integer row positions only). The grid pages, sorts, filters and exports from that set, so "828 matches" always means 828 reachable rows. Page sizes: 25 / 50 / 100 / 250 / All; rows are virtual-scrolled so the DOM stays small.
- **Grid features.** Sticky header, resizable columns, per-column filters, sorting, search within results, match highlighting, row selection (shift-click ranges), copy cell / row / selected rows (TSV that pastes into Sheets or Excel), full cell value bar for long text, Wrap toggle.
- **Export.** *Export to Excel* needs no setup. *Export to Google Sheets* creates a new spreadsheet in the user's own Drive.

### New API

| Endpoint | Purpose |
|---|---|
| `POST /api/chat` | unchanged, now also returns `resultSetId` and `highlightTerms` |
| `GET /api/results/:id` | one page: `sheet, page, pageSize (25..1000 or all), sort, dir, q, filters` |
| `GET /api/results/:id/export?scope=all\|view` | `.xlsx` download |
| `GET /api/google/status`, `/auth-url`, `/callback`; `POST /api/google/disconnect`, `/export` | optional Google integration |

Result sets live in server memory (30 most recent, 1 h) and are invalidated when a new workbook is loaded.

### Google Cloud Console setup (only needed for Google Sheets export)

1. Open <https://console.cloud.google.com/>, create or pick a project.
2. **APIs & Services → Library →** enable **Google Sheets API**.
3. **APIs & Services → OAuth consent screen:** choose External (or Internal for Workspace), fill app name/support email, add scopes `openid`, `email`, `.../auth/drive.file` (all non-sensitive, so no Google verification review is required), and add yourself under **Test users** while the app is in *Testing*.
4. **Credentials → Create credentials → OAuth client ID → Web application.** Add **Authorized redirect URIs**: `http://localhost:4200/api/google/callback` (development) and `https://YOUR-DOMAIN/api/google/callback` (production).
5. Put the values in `backend/.env`:

```env
GOOGLE_CLIENT_ID=...apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=...
GOOGLE_REDIRECT_URI=http://localhost:4200/api/google/callback
SESSION_SECRET=<openssl rand -hex 32>
TOKEN_ENCRYPTION_KEY=<openssl rand -hex 32>   # optional: persist tokens encrypted across restarts
```

Security model: the OAuth client secret and all tokens stay on the backend. The browser only holds an opaque, signed, `httpOnly` session cookie; tokens are stored server-side under that id (memory, or AES-256-GCM encrypted in `backend/.data/` when `TOKEN_ENCRYPTION_KEY` is set). The `drive.file` scope lets DataPilot see only spreadsheets it creates itself. Without these variables the app works exactly as before and the export dialog explains Google export isn't configured.

### Running

```bash
npm run install:all
npm run dev          # backend :3000 + Angular :4200 (proxying /api)
npm test             # backend tests
```


---

## Multi-file search, intent-aware queries, aggregation and class colours

### What changed (and what did not)
The results grid, pagination / virtual scrolling and the Google Sheets export are unchanged and still drive every raw-row view. The upload pipeline, store, query engine and API were extended around them.

**1. Exact headers (zero generic labels).** `detectHeaderRow` (`services/excel.service.js`) judges each candidate row against the typical width of the *data rows below it*, so a title banner or metadata row above the table is skipped, and a real header that has a few blank cells is no longer mistaken for data (the old rule required ≥60 % of the widest row and then promoted the first data row to header, shifting every value). Header text, casing, punctuation and order are kept verbatim. A horizontally merged header cell labels every column it covers (`Location`, `Location (2)`); a vertically merged one is read from its top-left cell. A column whose header is truly blank is labelled with its Excel letter (`Column C`, marked blank in the UI) because no real name exists; data is never shifted. Every file and worksheet keeps its own registry (column index, Excel letter, header text, detected role), visible in `GET /api/status` and as a tooltip on each sheet in the sidebar.

**2. Unlimited files.** Uploads are appended (`store.add`), never replaced. The browser sends files one at a time (bounded memory, progress shown); the API also accepts many files per request. Identical content (SHA-1) is skipped with a message; the same name with different content becomes `name (2).xlsx`. Each record keeps file, worksheet and original row. The sidebar lists every file and sheet with checkboxes (All files / specific files / specific sheets) and a delete button. Worksheets with identical headers (across files too) share one grid tab with extra `File Name`, `Worksheet Name`, `Original Row` columns; sheets with different headers get their own tab, so headers are never merged wrongly.

**3. Phrase-aware, field-aware search** (`services/query.service.js`).
1. Word n-grams of the question (longest first) are looked up against the *whole-cell* values in your data. `Kanpur Central` equals a cell `Kanpur Central` and nothing else; `WAP-7`, `WAP7` and `wap 7` are one key. Each hit becomes a filter on the column it was found in; filters on different columns are AND-ed, alternatives in one column (`WAP-7 or WAG-9`) are OR-ed.
2. Filler (`give me`, `who face`, `list of`, `locomotives`, `issue`, …; `config/semantics.config.js`) is stripped. Quote a phrase to keep it verbatim.
3. What remains is split into phrases that really occur in the data and matched as adjacent whole words, stemmed (`braking` = `brake`). Phrases are AND-ed, never OR-ed. Known fault concepts (e.g. *emergency braking*) additionally search their usual wordings in the fault columns; the list is plain data you can extend. If a word occurs nowhere the answer says so and shows how many records each condition matches on its own, instead of guessing.
Column roles (loco number, class, location, shed, zone, fault description/code) are inferred from generic header vocabulary and, for class, from value shape, so different schemas work without configuration. The "Understood as" chips under each answer show exactly how a question was interpreted.

**4. Aggregation.** *"fault frequency of WAP-7 loco no 12345"* groups that locomotive's records by fault with count and share, descending; *"total faults per loco"* / *"aggregate faults by locomotive"* gives one row per locomotive (number, class, shed, zone, total, share, top recurring fault); *"fault frequency"* with no locomotive groups the selected records by fault. `top N`, `ascending`, and class/location filters work (`total faults per loco for WAG-9`). *"this locomotive"* uses the locomotive of the previous answer. Faults group by description when that column repeats (judged over the whole sheet), otherwise by code. Tables are sorted/paged on the server, any row opens its raw Excel rows in the normal grid, and export to Excel / Google Sheets uses the same paths as raw results.

**5. Class colours.** `frontend/src/app/shared/loco-class.ts`. `WAP-7` white (`#FFFFFF` / `#1E293B` / `#CBD5E1`), `WAG-9` green (`#DCFCE7` / `#166534` / `#86EFAC`), explicit colours for `WAP-5`, `WAP-4`, `WAG-12`, `WAG-7`, `WDM-3A`, `WDG-4`, `WDG-3A`, `WDP-4`, `WAM-4`, and a stable palette fallback for any other class. Colour is presentation only: the row data, copy and every export contain plain `WAP-7`.

### New / changed API
| Method | Path | Purpose |
|---|---|---|
| POST | `/api/upload` | multipart field `files` (one or many; legacy `file` still works). **Appends.** Returns status + `added`, `skipped`, `failed` |
| DELETE | `/api/files/:id` | remove one file |
| DELETE | `/api/dataset` | remove all files |
| GET | `/api/status` | now includes `files[] → sheets[] → columns[{index,letter,label,blank,role}]` |
| POST | `/api/chat` | body adds `scope: {fileIds?|sheetKeys?}` and `context`; response adds `interpreted`, `aggregate`, `context`, `detail` |
| GET | `/api/aggregates/:id` | `page,pageSize,sort,dir` – paged/sorted aggregate table |
| POST | `/api/aggregates/:id/drill` | `{row}` → `resultSetId` of the raw rows behind that row |
| GET | `/api/results/:id/export` , POST `/api/google/export` | accept aggregate ids as well as raw-row ids |

### Try it
```bash
cd backend && npm install && npm run sample:faults   # writes backend/samples/*.xlsx|csv (12,500 rows, 3 files, 3 schemas)
npm start                                            # API on :3000 (serves the built frontend if present)
cd ../frontend && npm install && npm start           # UI on :4200
```
Upload the three sample files together, then try: `Kanpur Central` · `give me locomotives who face emergency braking issue` · `Show fault frequency of locomotive WAP-7 loco no 12366` · `What is the fault frequency in this locomotive?` · `Show total faults per loco`.

### Limits worth knowing
* Data lives in server memory (as before); restarting clears it. Measured: 100,000 rows in 5 workbooks ≈ +60 MB heap, cold queries ≤ ~0.4 s, warm ≤ ~0.05 s.
* A header row with fewer than about half of the table's columns labelled is treated as a banner. A column with no header text at all is shown as `Column <letter>`.
* Negation (`not`, `without`) is not interpreted; those words are searched as text.
* Fault concepts are a small editable list (`config/semantics.config.js`); wordings not listed there are matched only as the user typed them (stemmed).
* Removing a file expires result sets created before the removal (HTTP 410 with a clear message); adding files does not.


### Quick start in VS Code
1. `File → Open Folder…` and choose this folder. Requires Node 20.19–22.
2. `Terminal → Run Task… → Install all dependencies` (or run `npm install && npm run install:all`).
3. `Terminal → Run Task… → Create sample multi-file data` (writes `backend/samples/`).
4. `Terminal → Run Task… → Run app`, then open http://localhost:4200 and upload the three sample files together.
Tests: `Run Task… → Run tests`. Debug the API with F5 (“Backend (Node, debug)”), then run `npm start --prefix frontend` separately.
