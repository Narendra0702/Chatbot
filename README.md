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

## Security and Deployment Notes

This project is designed for local or trusted use. It does not include authentication or persistent database storage.

Before deploying publicly:

- Add authentication and authorization
- Configure HTTPS
- Restrict CORS origins
- Add persistent storage if datasets must survive restarts
- Add server-side upload scanning
- Review upload limits
- Restrict external network access if data is confidential
- Never place secret API keys in frontend code

## License

Add your preferred license and copyright information before distributing this project.
