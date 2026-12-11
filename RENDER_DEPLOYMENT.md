# Deploy AttriRAG on Render

## 1. Deploy the backend

1. Push this repository to GitHub.
2. In Render, choose **New > Blueprint** and select `render.yaml`.
3. Set `CORS_ORIGINS` to the frontend origin, for example `https://attrirag-frontend.onrender.com`.
4. Set `LLM_API_KEY` to the server-side OpenAI API key.
5. Wait for `https://attrirag-api.onrender.com/api/health` to return `{"status":"ok"}`.

Do not put the API key in `VITE_*` variables or repository files.

## 2. Deploy/configure the frontend

Set `VITE_API_BASE_URL` on the `attrirag-frontend` service to:

```text
https://attrirag-api.onrender.com
```

Build command: `npm ci && npm run build`

Publish directory: `dist`

## 3. Render free-tier behavior

- The backend uses SQLite and local uploads. Render free Web Services have ephemeral storage and spin down after inactivity.
- Uploaded documents and the SQLite index will be lost whenever the service is replaced or redeployed.
- Use an external persistent PostgreSQL service for production metadata and external object storage for original files.
- For a no-cost demo, SQLite and the backend filesystem are suitable but not persistent.

## 4. Optional LLM

Without `LLM_API_KEY`, the app uses complete document grounding and lexical retrieval. With it, the FastAPI backend sends retrieved passages to OpenAI and returns a synthesized answer.
