# Orbit · Enterprise Knowledge Intelligence

The static app uses synthetic roles, browser-local uploads and cited extractive responses. Optional authenticated local mode enforces tenant and role scope server-side and persists versioned sources in SQLite.

[Live application](https://purvaa-parekh-ai-engineer.jammytrillium4.chatgpt.site/orbit.html)

## Run locally

Use Node 24 for tests. Serve the frontend with Python or another static server.

```sh
python3 -m http.server 8000 --directory dist
node --test
```

Set ORBIT_ACCOUNTS to a JSON object keyed by account ID. An account needs a tenant, a staff or admin role, and a password with at least 16 characters. Keep credentials outside source control. Run node server/orbit.mjs and open http://127.0.0.1:8080. The loopback server uses HTTP Basic authentication with optional ORBIT_DB for its SQLite path.
