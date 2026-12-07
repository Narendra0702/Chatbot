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
