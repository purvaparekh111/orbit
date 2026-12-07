# Orbit · Enterprise Knowledge Intelligence

**Ask a question about your documents and see exactly where the answer came from.** Orbit returns cited passages from the current document version, remembers context for follow-up questions, and respects the active role and department filters.

[Try the live demo](https://purvaa-parekh-ai-engineer.jammytrillium4.chatgpt.site/orbit.html) and ask about backup retention. Switch between administrator and staff to see how access changes the evidence Orbit can use.

## How it works

The public demo uses sample documents and simulated roles. Uploaded text stays in your browser. The optional local server enforces tenant and role access and stores versioned documents in SQLite.

## Run locally

Use Node 24 for tests. Serve the frontend with Python or another static server.

```sh
python3 -m http.server 8000 --directory dist
node --test
```

Set ORBIT_ACCOUNTS to a JSON object keyed by account ID. An account needs a tenant, a staff or admin role, and a password with at least 16 characters. Keep credentials outside source control. Run node server/orbit.mjs and open http://127.0.0.1:8080. The loopback server uses HTTP Basic authentication with optional ORBIT_DB for its SQLite path.
