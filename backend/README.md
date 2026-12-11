# AttriRAG API

1. Copy `.env.example` to `.env`.
2. Replace `LLM_API_KEY` with an OpenAI server-side API key.
3. Start the API:

```powershell
python -m uvicorn backend.main:app --host 127.0.0.1 --port 8000
```

The key is read from server environment variables only. It must not be placed in `src`, browser storage, or committed source.
